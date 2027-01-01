'use strict';
// ============================================================
// OpenTranslator — Unreal Engine 4/5: writer .pak — reverse readPak
// (server/ue.js). Собирает patch-оверлей («_P.pak») с переведёнными .locres:
// формат зеркалит ридер FPakFile v2..v11 (легационный индекс и новый индекс
// с FullDirectoryIndex + бит-упакованными encoded-записями).
//
// Раскладка (сверено с исходниками UE4.27 IPlatformFilePak.cpp и живым UE5
// паком TestGame pakchunk0-Windows.pak — см. hooks/ue/README.md):
//   [данные: локальный заголовок записи + payload] [индекс] [FDI (v10+)] [футер]
//
//   Футер: [v7+ EncryptionKeyGuid 16B=0] [v4+ bEncryptedIndex] magic(0x5A6F12E1)
//          version, indexOffset, indexSize, IndexHash=SHA1(индекс), [v9 frozen],
//          [v8+ CompressionMethods: слоты по 32 байта].
//   Индекс legacy (v2-9): FString mount; u32 count; [FString path + запись].
//   Индекс новый (v10-11): FString mount; u32 count; u64 PathHashSeed;
//          u32 bHasPathHashIndex(0); u32 bHasFullDirectoryIndex(1);
//          [i64 fdiOffset, i64 fdiSize, SHA1(fdi)]; u32 encSize; encodedBlob;
//          u32 NumNonEncodedFiles(0).
//   Запись FPakEntry: i64 Offset; i64 Size(на диске); i64 UncompressedSize;
//          u32/u8 CompressionMethodIndex (0=stored, n=>слот n-1); [V1 ts];
//          SHA1(20B) = SHA1(payload на диске!); [V3+ сжато: u32 BlockCount +
//          (i64 Start,i64 End) абсолютные от начала записи]; u8 Flags; u32 BlockSize.
//   Encoded-запись (v10-11): u32 flags (биты 29/30/31 => 32-битные поля Offset/
//          USize/Size; биты 23-28 => compression index; 22 => encrypted;
//          6-21 => BlockCount; 0-5 => BlockSize>>11, 0x3F => escape u32);
//          затем поля. Одиночный нешифрованный блок: размеры не пишутся
//          (UE синтезирует — DecodePakEntry).
//   FDI: u32 DirCount; [FString DirName + u32 FileCount + [FString FileName +
//          i32 Location]] (Location>=0 — оффсет в encodedBlob; i32::MIN — удалён).
//
// Хэши — настоящие SHA1 (проверено на живом паке: IndexHash и FDI-hash
// сходятся; хэш записи == SHA1 payload на диске). UE валидирует IndexHash при
// маунте (DecryptAndValidateIndex => «Corrupt pak index detected» => Fatal),
// поэтому нули здесь не годятся.
//
// Приоритет оверлея: имя «*_N_P.pak» => PakOrder += 100*(N+1) (Mount(),
// UE4.27 IPlatformFilePak.cpp @7239-7264) — выше базового пака (порядок 3/4).
//
// Ноль зависимостей: fs/path/zlib/crypto.
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { entryHeaderSize } = require('./ue');

function sha1(b) { return crypto.createHash('sha1').update(b).digest(); }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; }

// ANSI FString: i32 Len (включая NUL) + байты + NUL.
function fstrAnsi(s) {
  const b = Buffer.from(String(s), 'latin1');
  const out = Buffer.alloc(4 + b.length + 1);
  out.writeInt32LE(b.length + 1, 0);
  b.copy(out, 4);
  return out;
}
// UTF-16 FString: i32 -Len (+NUL) + юниты LE + NUL.
function fstrUtf16(s) {
  const units = [];
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    if (cp > 0xffff) { const v = cp - 0x10000; units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff)); }
    else units.push(cp);
  }
  const out = Buffer.alloc(4 + units.length * 2 + 2);
  out.writeInt32LE(-(units.length + 1), 0);
  units.forEach((u, i) => out.writeUInt16LE(u, 4 + i * 2));
  return out;
}

// Запись FPakEntry (индексная — с абсолютным Offset; локальный заголовок — Offset=0).
// opts: { offset, compSize, usize, slot, isV8A, version, blocks, flags, blockSize, hash }
function entryRecord(o) {
  const parts = [];
  parts.push(u64(o.offset || 0));
  parts.push(u64(o.compSize));
  parts.push(u64(o.usize));
  const ci = (o.slot === null || o.slot === undefined) ? 0 : o.slot + 1;
  if (o.isV8A) { const b = Buffer.alloc(1); b.writeUInt8(ci, 0); parts.push(b); }
  else parts.push(u32(ci));
  parts.push(o.hash || Buffer.alloc(20)); // SHA1 payload на диске (или нули)
  if (o.version >= 3 && o.slot !== null && o.slot !== undefined) {
    const blocks = o.blocks || [];
    parts.push(u32(blocks.length));
    for (const bl of blocks) { parts.push(u64(bl.start)); parts.push(u64(bl.end)); }
  }
  if (o.version >= 3) {
    const b = Buffer.alloc(1); b.writeUInt8(o.flags || 0, 0); parts.push(b);
    parts.push(u32(o.blockSize || 0));
  }
  return Buffer.concat(parts);
}

// Бит-упакованная encoded-запись (V10-V11). Все числовые поля — 32-битные
// (биты 29/30/31 установлены): оверлей заведомо < 4 ГБ.
function encodedRecord(o) {
  const parts = [];
  const compField = (o.slot === null || o.slot === undefined) ? 0 : o.slot + 1;
  let blockSizeField = (o.blockSize || 0) >> 11;
  let escape = false;
  if (blockSizeField > 0x3f) { blockSizeField = 0x3f; escape = true; }
  const flags = (blockSizeField & 0x3f)
    | ((o.blockCount || 0) << 6)
    | ((o.encrypted ? 1 : 0) << 22)
    | (compField << 23)
    | (1 << 29) | (1 << 30) | (1 << 31);
  parts.push(u32(flags));
  if (escape) parts.push(u32(o.blockSize));
  parts.push(u32(o.offset));
  parts.push(u32(o.usize));
  if (o.slot !== null && o.slot !== undefined) parts.push(u32(o.compSize));
  // 0.87-фикс (аудит): после compSize идут размеры блоков (u32 каждый) —
  // ровно как их читает decodeEncodedRecord (server/ue.js): для одиночного
  // нешифрованного блока размеры НЕ пишутся (UE синтезирует), для остальных
  // blockCount>0 — пишутся. Раньше не писалось ничего: запись > 64 КБ (несколько
  // zlib-блоков) читалась со сдвигом и ломала индекс/данные.
  const bc = o.blockCount || 0;
  if (bc > 0 && !(bc === 1 && !o.encrypted)) {
    const sizes = o.blockSizes || [];
    for (let i = 0; i < bc; i++) parts.push(u32(sizes[i] || 0));
  }
  return Buffer.concat(parts);
}

// Собирает .pak в Buffer. opts:
//   version (2..11; дефолт 11), isV8A, slots, frozen, encryptedIndex,
//   mountPoint (дефолт '../../../'), pathHashSeed, compressionMethods (имена),
//   entries: [{ path, data, compress:'zlib'|null, utf16, deleted }]
// 0.90: удалённые записи (deleted:true).
//   - v3..v9: флаг flags bit1 (DeleteRecords) в записи индекса — корректно;
//   - v10..v11: FDI Location = i32::MIN (запись удалена) — корректно;
//   - v2: поля flags в FPakEntry ещё НЕТ (появилось в v3), поэтому пометить
//     удаление в записи нечем. Раньше такой пак попадал в индекс как валидная
//     пустая запись (offset/size=0). Теперь для v2 удалённые записи просто не
//     попадают в индекс (и в NumEntries), т.е. пак не содержит их вовсе —
//     для оверлея это безопасно, но «могилы» (delete record) v2 не выражает.
//     Ограничение зафиксировано в docs/audit-сводке исполнителя.
function packPak(opts) {
  const version = opts.version || 11;
  const isV8A = !!opts.isV8A;
  const slots = opts.slots !== undefined ? opts.slots : (version >= 8 ? (isV8A ? 4 : 5) : 0);
  const mountPoint = opts.mountPoint !== undefined ? opts.mountPoint : '../../../';
  // v2 не умеет флаг deleted — такие записи отбрасываем (см. шапку).
  const entries = (opts.entries || []).filter((e) => !(e && e.deleted && version < 3));
  const dataParts = [];
  let dataEnd = 0;
  const indexRecords = []; // { pathBuf, recBuf, encoded, hash }

  for (const e of entries) {
    const pathBuf = e.utf16 ? fstrUtf16(e.path) : fstrAnsi(e.path);
    if (e.deleted) {
      // удалённая запись: flags bit1, offset/size=0, данных нет
      indexRecords.push({
        pathBuf,
        recBuf: entryRecord({ offset: 0, compSize: 0, usize: 0, slot: null, isV8A, version, flags: 2, hash: Buffer.alloc(20) }),
        encoded: null
      });
      continue;
    }
    let payload = Buffer.from(e.data);
    let slot = null;
    let compSize = payload.length;
    let blockSize = 0;
    let blocks = null;
    if (e.compress === 'zlib') {
      // : UE сжимает блоками по 64 КБ (каждый — отдельный zlib-поток);
      // один поток на запись > 64 КБ читался с неверным размером блока.
      const BS = 65536;
      const pieces = [];
      for (let i = 0; i < payload.length; i += BS) pieces.push(zlib.deflateSync(payload.slice(i, i + BS)));
      if (!pieces.length) pieces.push(zlib.deflateSync(Buffer.alloc(0)));
      slot = 0; // слот 0 футера = 'Zlib'
      blockSize = BS;
      const hs = entryHeaderSize(version, isV8A, slot, pieces.length);
      blocks = [];
      let boff = hs;
      for (const piece of pieces) { blocks.push({ start: boff, end: boff + piece.length }); boff += piece.length; }
      payload = Buffer.concat(pieces);
      compSize = payload.length;
    }
    const hash = sha1(payload); // хэш записи == SHA1 payload на диске (живые паки)
    const headerSize = entryHeaderSize(version, isV8A, slot, blocks ? blocks.length : 0);
    // локальный заголовок (Offset=0) + payload
    const local = entryRecord({
      offset: 0, compSize, usize: e.data.length, slot, isV8A, version,
      blocks, flags: 0, blockSize, hash
    });
    if (local.length !== headerSize) throw new Error('uepakwrite: локальный заголовок != entryHeaderSize');
    dataParts.push(local, payload);
    const recOffset = dataEnd; // абсолютный оффсет записи (до локального заголовка)
    dataEnd += local.length + payload.length;
    indexRecords.push({
      pathBuf,
      recBuf: entryRecord({
        offset: recOffset, compSize, usize: e.data.length, slot, isV8A, version,
        blocks, flags: 0, blockSize, hash
      }),
      encoded: slot === null
        ? encodedRecord({ offset: recOffset, compSize: 0, usize: e.data.length, slot: null, blockCount: 0, blockSize: 0 })
        : encodedRecord({
            offset: recOffset, compSize, usize: e.data.length, slot,
            blockCount: blocks ? blocks.length : 0, blockSize,
            blockSizes: blocks ? blocks.map(bl => bl.end - bl.start) : []
          }),
      hash
    });
  }

  // --- индекс ---
  const indexParts = [];
  indexParts.push(mountPoint.codePointAt(0) > 0x7f || /[^\x20-\x7e]/.test(mountPoint) ? fstrUtf16(mountPoint) : fstrAnsi(mountPoint));
  indexParts.push(u32(entries.length));
  let encodedBlob = null;
  let fdiBuf = null;
  if (version >= 10) {
    indexParts.push(u64(opts.pathHashSeed !== undefined ? opts.pathHashSeed : 0x9c4dd25a));
    indexParts.push(u32(0)); // bHasPathHashIndex = 0 (FDI-достаточно: UE4.27 это поддерживает)
    indexParts.push(u32(1)); // bHasFullDirectoryIndex = 1
    indexParts.push(u64(0)); // fdiOffset (плейсхолдер — патчим)
    indexParts.push(u64(0)); // fdiSize (плейсхолдер)
    indexParts.push(Buffer.alloc(20)); // fdiHash (плейсхолдер — патчим)
    const encParts = [];
    const locs = [];
    for (const ir of indexRecords) {
      if (ir.encoded) {
        locs.push(encParts.reduce((s, b) => s + b.length, 0));
        encParts.push(ir.encoded);
      } else {
        locs.push(-2147483648); // i32::MIN — удалён
      }
    }
    encodedBlob = Buffer.concat(encParts);
    indexParts.push(u32(encodedBlob.length));
    indexParts.push(encodedBlob);
    indexParts.push(u32(0)); // NumNonEncodedFiles = 0
    // FDI: каталоги группируются по dirname (как в реальном UE5)
    const byDir = new Map();
    entries.forEach((e, i) => {
      const norm = String(e.path).replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      const dir = slash >= 0 ? norm.slice(0, slash + 1) : '/';
      const file = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir).push({ file, loc: locs[i], utf16: e.utf16 });
    });
    const fdiParts = [];
    fdiParts.push(u32(byDir.size)); // DirCount
    for (const [dir, files] of byDir) {
      // dir — префикс пути; не-ASCII имя каталога пишем UTF-16 (как и file).
      fdiParts.push(/[^\x20-\x7e]/.test(dir) ? fstrUtf16(dir) : fstrAnsi(dir));
      fdiParts.push(u32(files.length));
      for (const f of files) {
        fdiParts.push(f.utf16 ? fstrUtf16(f.file) : fstrAnsi(f.file));
        const lb = Buffer.alloc(4);
        lb.writeInt32LE(f.loc, 0); // >=0 — оффсет в encodedBlob; i32::MIN — удалён
        fdiParts.push(lb);
      }
    }
    fdiBuf = Buffer.concat(fdiParts);
    // патчим fdiOffset/fdiSize/fdiHash в основном индексе (позиции 5,6,7)
    const primaryLen = indexParts.reduce((s, b) => s + b.length, 0);
    indexParts[5] = u64(dataEnd + primaryLen); // FDI сразу после индекса
    indexParts[6] = u64(fdiBuf.length);
    indexParts[7] = sha1(fdiBuf);
  } else {
    for (const ir of indexRecords) {
      indexParts.push(ir.pathBuf);
      indexParts.push(ir.recBuf);
    }
  }
  const indexBuf = Buffer.concat(indexParts);
  const indexOffset = dataEnd;
  const indexHash = sha1(indexBuf); // UE валидирует при маунте — настоящий SHA1

  // --- футер ---
  const footerParts = [];
  if (version >= 7) footerParts.push(Buffer.alloc(16)); // EncryptionKeyGuid = 0 (не валиден => маунт без ключа)
  if (version >= 4) footerParts.push(opts.encryptedIndex ? Buffer.from([1]) : Buffer.alloc(1));
  footerParts.push(Buffer.from([0xe1, 0x12, 0x6f, 0x5a])); // magic 0x5A6F12E1
  footerParts.push(u32(version));
  footerParts.push(u64(indexOffset));
  footerParts.push(u64(indexBuf.length));
  footerParts.push(indexHash);
  if (version === 9) footerParts.push(Buffer.alloc(1)); // frozen = 0
  const names = opts.compressionMethods || ['Zlib', 'Gzip', 'Oodle', 'Lz4', 'Zstd'];
  for (let s = 0; s < slots; s++) {
    const b = Buffer.alloc(32);
    b.write(names[s] || '', 0, 32, 'ascii');
    footerParts.push(b);
  }
  const footer = Buffer.concat(footerParts);
  return Buffer.concat([...dataParts, indexBuf, ...(version >= 10 ? [fdiBuf] : []), footer]);
}

// Собирает и пишет .pak на диск. Возвращает размер.
function writePak(file, opts) {
  const buf = packPak(opts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return buf.length;
}

module.exports = { packPak, writePak, entryRecord, encodedRecord, fstrAnsi, fstrUtf16 };