'use strict';
// ============================================================
// OpenTranslator — Unreal Engine 4/5: ридер .pak-архивов + детект UE-игр.
//
// Формат FPakFile (сверено по исходникам UE4/UE5 — PakFile.cpp /
// IPlatformFilePak.h — и открытым ридерам: repak (trumank/repak),
// CUE4Parse (FabianFG/CUE4Parse), go-unrealpak (DonovanMods), PakReader
// (WorkingRobot)). Живые pak'и из inventory проверены: магия и версии сходятся.
//
//   .pak = [данные записей][индекс][футер в самом конце файла].
//   Магия пака = 0x5A6F12E1 (на диске LE: E1 12 6F 5A) — НЕ 0x5A6F6F70.
//   Футер ищется сканированием назад от EOF (его размер плавает по версиям:
//   44..222 байта), поэтому фиксированный оффсет-from-end не используется.
//
//   Футер (от начала футера до EOF):
//     [v7+] EncryptionKeyGuid    16 байт
//     [v4+] bEncryptedIndex       1 байт
//     Magic                       4 байта = 0x5A6F12E1
//     Version                     4 байта (int32; поддерживаются 2..11)
//     IndexOffset                 8 байт (абсолютный оффсет индекса)
//     IndexSize                   8 байт
//     IndexHash                  20 байт (SHA1 индекса)
//     [v9]  bIndexIsFrozen        1 байт
//     [v8A] CompressionMethods    4 x 32 байта (имена, NUL-добитые)
//     [v8B+]CompressionMethods    5 x 32 байта
//     (до v8 таблицы нет => дефолтные слоты [Zlib, Gzip, Oodle])
//
//   Версии (VersionMajor пишется в футер; 8A/8B — обе пишут "8"):
//     2=NoTimestamps(4.0-4.2)       3=CompressionEncryption(4.3-4.15)
//     4=IndexEncryption(4.16-4.19)  5=RelativeChunkOffsets(4.20)
//     6=DeleteRecords               7=EncryptionKeyGuid(4.21)
//     8A=FNameBasedCompression(4.22, 4 слота, compression-index=u8)
//     8B=FNameBasedCompression(4.23-4.24, 5 слотов, u32)
//     9=FrozenIndex(4.25)          10=PathHashIndex   11=Fnv64BugFix(4.26-5.3+)
//   8A и 8B различаются только размером футера (189 vs 221) и шириной
//   compression-index в записи (u8 vs u32) — ридер выводит это по числу
//   оставшихся байт после хэша (128 => 8A, 160 => 8B+).
//
//   Индекс, legacy (V2-V9):
//     FString MountPoint; u32 NumEntries;
//     затем NumEntries x [ FString Путь + запись FPakEntry ].
//   Индекс, новый (V10-V11):
//     FString MountPoint; u32 NumEntries; u64 PathHashSeed;
//     u32 bHasPathHashIndex [i64 off, i64 size, 20 hash];
//     u32 bHasFullDirectoryIndex [i64 off, i64 size, 20 hash];
//     u32 EncodedPakEntriesSize; u8[] EncodedPakEntries (бит-упакованные);
//     u32 NumNonEncodedFiles; [FPakEntry]...
//     Имена даёт FullDirectoryIndex (отдельная область, абсолютный оффсет):
//     u32 DirCount; на каталог: [FString DirName][u32 FileCount];
//     на файл: [FString FileName][i32 Location] (Location>=0 — оффсет в
//     EncodedPakEntries; <0 — индекс в non-encoded; i32::MIN — удалён).
//
//   Запись FPakEntry (в индексе — с абсолютным Offset; во встроенном
//   заголовке перед данными — Offset=0):
//     i64 Offset; i64 Size(сжатый, на диске); i64 UncompressedSize;
//     CompressionMethodIndex (u8 для 8A, иначе u32; 0=stored, n => слот n-1);
//     [V1: i64 Timestamp];
//     [20] Hash(SHA1);
//     [V3+ и сжато: u32 BlockCount + BlockCount x (i64 Start, i64 End)];
//     [V3+: u8 Flags] (bit0=encrypted, bit1=deleted);
//     [V3+: u32 CompressionBlockSize].
//
//   Закодированная запись (V10-V11, бит-упаковка): u32 Flags:
//     bit31/30/29 => Offset/UncompressedSize/Size в 32 битах (иначе 64);
//     bits28-23 => CompressionMethodIndex (6 бит, 0=stored, n => слот n-1);
//     bit22 => encrypted; bits21-6 => BlockCount (16 бит);
//     bits5-0 => CompressionBlockSize>>11 (0x3F => escape: ещё u32).
//     затем: [escape u32 BlockSize]; Offset; UncompressedSize;
//     [Size если сжато]; [BlockCount x u32 если BlockCount>1 или encrypted].
//
//   FString: i32 Len; Len>0 => Len байт ANSI (включая терминающий NUL);
//          Len<0 => -Len кодовых юнитов UTF-16LE (включая терминающий NUL).
//          Путь записи = DirName (без ведущего '/') + FileName.
//
//   Сжатие: имена слотов из футера => метод. Zlib/Gzip/Zstd解压 через node:zlib
//   (zero-dep). Oodle/Lz4 => ошибка.
//   Encrypted index/data => ошибка.
//
// Ноль зависимостей: только fs/path/zlib.
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PAK_MAGIC = 0x5a6f12e1;
const TAIL_WINDOW = 8192; // окно хвоста для поиска магии (футер <= 222 байта)

// --- примитивы ---------------------------------------------------------------

// u64 -> Number: игровые паки заведомо < 2^53 байт, точность не теряем.
function readU64(buf, pos) { return Number(buf.readBigUInt64LE(pos)); }

// UE FString: i32 Len; Len>0 => Len байт ANSI (с терминающим NUL);
// Len<0 => -Len юнитов UTF-16LE (с терминающим NUL). Возвращает {value, pos}.
function readFString(buf, pos) {
  const len = buf.readInt32LE(pos);
  pos += 4;
  if (len === 0) return { value: '', pos };
  if (len > 0) {
    const raw = buf.slice(pos, pos + len);
    const nul = raw.indexOf(0);
    const end = nul >= 0 ? nul : raw.length;
    return { value: raw.slice(0, end).toString('utf8'), pos: pos + len };
  }
  const n = -len;
  const raw = buf.slice(pos, pos + n * 2);
  let value = raw.toString('utf16le');
  const nul = value.indexOf('\0');
  if (nul >= 0) value = value.slice(0, nul);
  return { value, pos: pos + n * 2 };
}

// Размер встроенного заголовка FPakEntry перед данными (для пропуска).
// version/isV8A — формат записи; compressionSlot/blockCount — из индекса.
function entryHeaderSize(version, isV8A, compressionSlot, blockCount) {
  let size = 8 + 8 + 8 + (isV8A ? 1 : 4); // offset + size + usize + compression-index
  if (version === 1) size += 8;           // timestamp (V1)
  size += 20;                             // hash (SHA1)
  if (version >= 3) {
    if (compressionSlot !== null && compressionSlot !== undefined) {
      size += 4 + 16 * (blockCount || 0); // BlockCount + блоки (start,end)
    }
    size += 1 + 4;                        // flags + compressionBlockSize
  }
  return size;
}

// Чтение записи FPakEntry из buf с pos (индексная запись или встроенный
// заголовок). Возвращает запись + pos (следующая позиция).
function readEntryRecord(buf, pos, version, isV8A) {
  const offset = readU64(buf, pos); pos += 8;
  const compressedSize = readU64(buf, pos); pos += 8;
  const uncompressedSize = readU64(buf, pos); pos += 8;
  let compressionSlot = null;
  let ci;
  if (isV8A) { ci = buf.readUInt8(pos); pos += 1; }
  else { ci = buf.readUInt32LE(pos); pos += 4; }
  if (ci !== 0) compressionSlot = ci - 1;
  if (version === 1) pos += 8; // timestamp (V1)
  pos += 20;                   // hash (SHA1) — пропускаем
  let blocks = null;
  let flags = 0;
  let compressionBlockSize = 0;
  if (version >= 3) {
    if (compressionSlot !== null) {
      const count = buf.readUInt32LE(pos); pos += 4;
      blocks = [];
      for (let i = 0; i < count; i++) {
        const s = readU64(buf, pos); pos += 8;
        const e = readU64(buf, pos); pos += 8;
        blocks.push({ start: s, end: e });
      }
    }
    flags = buf.readUInt8(pos); pos += 1;
    compressionBlockSize = buf.readUInt32LE(pos); pos += 4;
  }
  return {
    offset, compressedSize, uncompressedSize, compressionSlot, blocks, flags,
    compressionBlockSize,
    encrypted: (flags & 1) !== 0,
    deleted: ((flags >> 1) & 1) !== 0,
    pos
  };
}

// Декодирование бит-упакованной записи (V10-V11) из encodedBlob с pos.
function decodeEncodedRecord(blob, pos, version, isV8A) {
  const bits = blob.readUInt32LE(pos); pos += 4;
  const compField = (bits >>> 23) & 0x3f;            // bits 23-28
  const compressionSlot = compField === 0 ? null : compField - 1;
  const encrypted = ((bits >>> 22) & 1) !== 0;       // bit22
  const blockCount = (bits >>> 6) & 0xffff;          // bits 6-21
  const blockSizeField = bits & 0x3f;                // bits 0-5
  let compressionBlockSize;
  if (blockSizeField === 0x3f) { compressionBlockSize = blob.readUInt32LE(pos); pos += 4; }
  else { compressionBlockSize = blockSizeField << 11; }
  // var-int: бит установлен => 32-битное поле, иначе 64-битное.
  const varInt = (bit) => {
    if (((bits >>> bit) & 1) !== 0) { const v = blob.readUInt32LE(pos); pos += 4; return v; }
    const v = readU64(blob, pos); pos += 8; return v;
  };
  const offset = varInt(31);
  const uncompressedSize = varInt(30);
  const compressedSize = compressionSlot === null ? uncompressedSize : varInt(29);
  const headerSize = entryHeaderSize(version, isV8A, compressionSlot, blockCount);
  let blocks = null;
  if (blockCount === 1 && !encrypted) {
    blocks = [{ start: headerSize, end: headerSize + compressedSize }];
  } else if (blockCount > 0) {
    blocks = [];
    let idx = headerSize;
    for (let i = 0; i < blockCount; i++) {
      const sz = blob.readUInt32LE(pos); pos += 4;
      blocks.push({ start: idx, end: idx + sz });
      idx += encrypted ? ((sz + 15) & ~15) : sz; // encrypted-блоки выровнены по 16
    }
  }
  return {
    offset, compressedSize, uncompressedSize, compressionSlot, blocks,
    compressionBlockSize, encrypted, deleted: false, pos
  };
}

// --- футер --------------------------------------------------------------------

// Ищет магию пака, сканируя tail назад от EOF, и парсит футер.
// Возвращает null, если магия не найдена/невалидна.
function readFooter(tail, window, fileSize) {
  for (let i = window - 4; i >= 0; i--) {
    // В окне должно хватать байт на весь хвост футера до хэша включительно,
    // иначе readInt32LE/readU64 у конца буфера бросают RangeError.
    if (i + 44 > window) continue;
    if (tail[i] !== 0xe1 || tail[i + 1] !== 0x12 || tail[i + 2] !== 0x6f || tail[i + 3] !== 0x5a) continue;
    const version = tail.readInt32LE(i + 4);
    if (version < 1 || version > 15) continue;
    const indexOffset = readU64(tail, i + 8);
    const indexSize = readU64(tail, i + 16);
    if (indexSize <= 0 || indexOffset + indexSize > fileSize) continue;
    const magicAbs = fileSize - window + i;
    const indexHash = tail.slice(i + 24, i + 44);
    let encryptedIndex = false;
    if (version >= 4 && i >= 1) encryptedIndex = tail[i - 1] !== 0;
    let encryptionKeyGuid = null;
    if (version >= 7 && i >= 17) encryptionKeyGuid = tail.slice(i - 17, i - 1);
    let pos = i + 44;
    let frozen = false;
    if (version === 9 && pos < window) { frozen = tail[pos] !== 0; pos += 1; }
    const afterHashAbs = magicAbs + 44;
    const frozenLen = version === 9 ? 1 : 0;
    const remaining = fileSize - afterHashAbs - frozenLen;
    let slots = 0;
    if (remaining >= 160) slots = 5;
    else if (remaining >= 128) slots = 4;
    const compressionMethods = [];
    if (version >= 8 && slots > 0) {
      const namesStart = (afterHashAbs + frozenLen) - (fileSize - window);
      for (let s = 0; s < slots; s++) {
        const chunk = tail.slice(namesStart + s * 32, namesStart + s * 32 + 32);
        const name = chunk.toString('ascii').replace(/\0+$/, '').trim();
        compressionMethods.push(name === '' ? null : name);
      }
    } else if (version < 8) {
      compressionMethods.push('Zlib', 'Gzip', 'Oodle'); // дефолт до v8 (как repak)
    }
    const isV8A = version === 8 && slots === 4;
    return {
      magicAbs, version, indexOffset, indexSize, indexHash,
      encryptedIndex, encryptionKeyGuid, frozen, compressionMethods, slots, isV8A
    };
  }
  return null;
}

// --- индексы ------------------------------------------------------------------

// Legacy-индекс (V2-V9): MountPoint + NumEntries + [FString путь + запись].
function parseLegacyIndex(buf, version, isV8A) {
  let pos = 0;
  const mp = readFString(buf, pos); pos = mp.pos;
  const numEntries = buf.readUInt32LE(pos); pos += 4;
  const entries = new Map();
  for (let i = 0; i < numEntries; i++) {
    const name = readFString(buf, pos); pos = name.pos;
    const rec = readEntryRecord(buf, pos, version, isV8A); pos = rec.pos;
    entries.set(name.value, rec);
  }
  return { mountPoint: mp.value, entries };
}

// Новый индекс (V10-V11): бит-упакованные записи + FullDirectoryIndex.
// fd — открытый дескриптор пака (для чтения области FDI по абсолютному оффсету).
function parseNewIndex(buf, fd, version, isV8A) {
  let pos = 0;
  const mp = readFString(buf, pos); pos = mp.pos;
  const numEntries = buf.readUInt32LE(pos); pos += 4;
  const pathHashSeed = readU64(buf, pos); pos += 8;
  // PathHashIndex (опциональный; для имён не нужен — FDI достаточен).
  // ВАЖНО: флаг потребляется (pos += 4) в обоих случаях, иначе при hasPhi=0
  // следующее чтение попадёт на сам флаг, а не на bHasFullDirectoryIndex.
  const hasPhi = buf.readUInt32LE(pos) !== 0; pos += 4;
  if (hasPhi) { pos += 8 + 8 + 20; } // offset + size + hash области PathHashIndex
  const hasFdi = buf.readUInt32LE(pos) !== 0; pos += 4;
  let fdiOffset = -1, fdiSize = 0;
  if (hasFdi) {
    fdiOffset = readU64(buf, pos); pos += 8;
    fdiSize = readU64(buf, pos); pos += 8;
    pos += 20; // hash
  }
  const encodedSize = buf.readUInt32LE(pos); pos += 4;
  const encodedBlob = buf.slice(pos, pos + encodedSize); pos += encodedSize;
  const nonEncodedCount = buf.readUInt32LE(pos); pos += 4;
  const nonEncoded = [];
  for (let i = 0; i < nonEncodedCount; i++) {
    const rec = readEntryRecord(buf, pos, version, isV8A); pos = rec.pos;
    nonEncoded.push(rec);
  }
  if (!hasFdi) {
    throw new Error('ue pak: новый индекс без FullDirectoryIndex (имена недоступны)');
  }
  if (fdiOffset < 0 || fdiSize < 4) throw new Error('ue pak: битый FullDirectoryIndex');
  if (fdiOffset + fdiSize > fs.fstatSync(fd).size) throw new Error('ue pak: FullDirectoryIndex вне файла');
  const fdiBuf = Buffer.alloc(fdiSize);
  const got = fs.readSync(fd, fdiBuf, 0, fdiSize, fdiOffset);
  if (got < fdiSize) throw new Error('ue pak: FullDirectoryIndex обрезан');
  const entries = new Map();
  let fpos = 0;
  const dirCount = fdiBuf.readUInt32LE(fpos); fpos += 4;
  for (let d = 0; d < dirCount; d++) {
    const dirName = readFString(fdiBuf, fpos); fpos = dirName.pos;
    const fileCount = fdiBuf.readUInt32LE(fpos); fpos += 4;
    const prefix = dirName.value.startsWith('/') ? dirName.value.slice(1) : dirName.value;
    for (let f = 0; f < fileCount; f++) {
      const fileName = readFString(fdiBuf, fpos); fpos = fileName.pos;
      const loc = fdiBuf.readInt32LE(fpos); fpos += 4;
      if (loc === -2147483648) continue; // i32::MIN — удалён/вычищен
      let rec;
      if (loc >= 0) {
        rec = decodeEncodedRecord(encodedBlob, loc, version, isV8A);
      } else {
        rec = nonEncoded[-loc - 1];
        if (!rec) throw new Error('ue pak: битая ссылка на non-encoded запись');
      }
      entries.set(prefix + fileName.value, rec);
    }
  }
  return { mountPoint: mp.value, entries, pathHashSeed };
}

// --- Pak ----------------------------------------------------------------------

function decompressFn(methodName) {
  switch (String(methodName || '').toLowerCase()) {
    case 'zlib': return (b) => zlib.inflateSync(b);
    case 'gzip': return (b) => zlib.gunzipSync(b);
    case 'zstd':
      if (typeof zlib.zstdDecompressSync !== 'function') {
        throw new Error('Zstd-сжатие требует Node 22+ (zlib.zstdDecompressSync)');
      }
      return (b) => zlib.zstdDecompressSync(b);
    case 'oodle': throw new Error('Oodle-сжатие — нужен oo2core DLL или рантайм-хук');
    case 'lz4': throw new Error('LZ4-сжатие не поддерживается ридером (нужен рантайм-хук)');
    default: throw new Error('неизвестный метод сжатия: ' + methodName);
  }
}

// Открывает .pak и возвращает объект-архив:
//   { path, version, versionLabel, mountPoint, encryptedIndex, compressionMethods,
//     entries[], get(name), has(name), names(), list(), readEntry(name), read(name),
//     extractAll(dir), close() }
// readEntry(name) => Buffer (декодированный) или null (удалённая запись).
function readPak(pakPath) {
  const fd = fs.openSync(pakPath, 'r');
  let fileSize;
  try { fileSize = fs.fstatSync(fd).size; } catch (e) { fs.closeSync(fd); throw e; }
  const window = Math.min(fileSize, TAIL_WINDOW);
  const tail = Buffer.alloc(window);
  fs.readSync(fd, tail, 0, window, fileSize - window);
  const footer = readFooter(tail, window, fileSize);
  if (!footer) {
    fs.closeSync(fd);
    throw new Error('ue pak: магия пака не найдена (не .pak или битый футер): ' + pakPath);
  }
  if (footer.version < 2 || footer.version > 11) {
    fs.closeSync(fd);
    throw new Error('ue pak: неподдерживаемая версия ' + footer.version + ' (нужна 2..11)');
  }
  if (footer.encryptedIndex) {
    fs.closeSync(fd);
    throw new Error('ue pak: индекс зашифрован — нужен AES-ключ');
  }
  // Разбор индекса может бросить на битом/чужом паке — закрываем fd,
  // иначе дескриптор утекает.
  let parsed;
  try {
    const indexBuf = Buffer.alloc(footer.indexSize);
    fs.readSync(fd, indexBuf, 0, footer.indexSize, footer.indexOffset);
    parsed = footer.version >= 10
      ? parseNewIndex(indexBuf, fd, footer.version, footer.isV8A)
      : parseLegacyIndex(indexBuf, footer.version, footer.isV8A);
  } catch (e) {
    try { fs.closeSync(fd); } catch (e2) { /* уже закрыт */ }
    throw e;
  }

  const entryMap = new Map();
  const lowerMap = new Map();
  const entriesList = [];
  for (const [name, rec] of parsed.entries) {
    const entry = {
      name,
      offset: rec.offset,
      size: rec.compressedSize,
      uncompressedSize: rec.uncompressedSize,
      compression: rec.compressionSlot === null ? null
        : (footer.compressionMethods[rec.compressionSlot] || null),
      compressionSlot: rec.compressionSlot,
      encrypted: !!rec.encrypted,
      deleted: !!rec.deleted,
      blocks: rec.blocks,
      compressionBlockSize: rec.compressionBlockSize
    };
    entriesList.push(entry);
    entryMap.set(name, entry);
    lowerMap.set(name.toLowerCase(), entry);
  }
  entriesList.sort((a, b) => a.name.localeCompare(b.name));

  const pak = {
    path: pakPath,
    fd,
    fileSize,
    version: footer.version,
    versionLabel: footer.version === 8 ? (footer.isV8A ? '8A' : '8B') : String(footer.version),
    mountPoint: parsed.mountPoint,
    encryptedIndex: footer.encryptedIndex,
    encryptionKeyGuid: footer.encryptionKeyGuid ? footer.encryptionKeyGuid.toString('hex') : null,
    compressionMethods: footer.compressionMethods,
    isV8A: footer.isV8A,
    entries: entriesList,
    get(name) {
      return entryMap.get(name) || lowerMap.get(String(name).toLowerCase()) || null;
    },
    has(name) { return !!this.get(name); },
    names() { return entriesList.map((e) => e.name); },
    list() {
      return entriesList.map((e) => ({
        name: e.name, offset: e.offset, size: e.size,
        uncompressedSize: e.uncompressedSize, compression: e.compression,
        encrypted: e.encrypted, deleted: e.deleted
      }));
    },
    readEntry(name) {
      const e = this.get(name);
      if (!e) throw new Error('ue pak: запись не найдена: ' + name);
      if (e.deleted) return null;
      if (e.encrypted) {
        throw new Error('ue pak: запись зашифрована: ' + name + ' — нужен AES-ключ');
      }
      const headerSize = entryHeaderSize(this.version, this.isV8A, e.compressionSlot,
        e.blocks ? e.blocks.length : 0);
      const buf = Buffer.alloc(e.size);
      fs.readSync(this.fd, buf, 0, e.size, e.offset + headerSize);
      if (e.compressionSlot === null) {
        return buf.slice(0, e.uncompressedSize); // stored: size == uncompressedSize
      }
      const fn = decompressFn(e.compression);
      const ranges = (e.blocks && e.blocks.length)
        ? e.blocks.map((b) => [b.start - headerSize, b.end - headerSize])
        : [[0, buf.length]];
      const parts = [];
      for (const [s, en] of ranges) {
        parts.push(fn(buf.slice(Math.max(0, s), Math.min(buf.length, en))));
      }
      return Buffer.concat(parts);
    },
    read(name) { return this.readEntry(name); }, // алиас
    extractAll(dir) {
      fs.mkdirSync(dir, { recursive: true });
      const root = path.resolve(dir);
      let n = 0;
      for (const e of entriesList) {
        if (e.deleted) continue;
        let data;
        try { data = this.readEntry(e.name); } catch (err) { continue; } // нечитаемые (oodle ипр.) — пропуск
        if (!data) continue;
        // Защита от path traversal: имя из индекса пака не должно вывести
        // запись за пределы dir.
        const dst = path.resolve(root, String(e.name).replace(/^[\\/]+/, '').replace(/[\\/]/g, path.sep));
        const rel = path.relative(root, dst);
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, data);
        n++;
      }
      return n;
    },
    close() { try { fs.closeSync(this.fd); } catch (e) { /* уже закрыт */ } this.fd = -1; }
  };
  return pak;
}

// --- детект UE-игр ------------------------------------------------------------

// BFS от root (глубина <= 4) в поисках каталога Paks,	parent которого Content.
function findPaksDir(root) {
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (e.name.toLowerCase() === 'paks' && path.basename(dir).toLowerCase() === 'content') {
        let paks = [];
        try { paks = fs.readdirSync(full).filter((f) => f.toLowerCase().endsWith('.pak')); }
        catch (err) { paks = []; }
        if (paks.length) return { dir: full, paks };
      }
      if (depth < 4) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return null;
}

// Детект Unreal-игры по полному пути к exe. Маркер: Content/Paks с *.pak.
// BFS от exeDir покрывает вложенные раскладки релизов (exe в корне +
// <Project>/Content/Paks, либо exe глубже — как Iragon-TENOKE с вложенным
// «1/Iragon/...»). Предки добавляются ТОЛЬКО для классической UE-раскладки
// <Game>/<Project>/Binaries/Win64/<Game>.exe (exe в Win64, пэки в соседнем
// Project) — иначе соседи по секции давали бы ложные срабатывания.
// Возвращает info или null.
function detectUnreal(gameExe) {
  if (!gameExe || typeof gameExe !== 'string') return null;
  const exeDir = path.dirname(gameExe);
  if (!exeDir || !fs.existsSync(exeDir)) return null;
  const roots = [exeDir];
  if (/binaries[\\/](win64|wingadget|epic|linux|mac)$/i.test(exeDir)) {
    const up1 = path.dirname(exeDir); // <Game>/Proj
    const up2 = path.dirname(up1);    // <Game>
    if (up1 && up1 !== exeDir) roots.push(up1);
    if (up2 && up2 !== up1) roots.push(up2);
  }
  for (const root of roots) {
    const found = findPaksDir(root);
    if (found) {
      const paks = found.paks
        .map((f) => {
          const full = path.join(found.dir, f);
          let size = 0;
          try { size = fs.statSync(full).size; } catch (e) { /* нет доступа */ }
          return { name: f, path: full, size };
        })
        .sort((a, b) => b.size - a.size);
      let utoc = [], ucas = [];
      try {
        const all = fs.readdirSync(found.dir);
        utoc = all.filter((f) => f.toLowerCase().endsWith('.utoc'));
        ucas = all.filter((f) => f.toLowerCase().endsWith('.ucas'));
      } catch (e) { /* нет доступа */ }
      return {
        isUnreal: true,
        gameRoot: root,
        paksDir: found.dir,
        paks,
        ioStore: utoc.length > 0 || ucas.length > 0,
        utoc, ucas,
        exes: [path.basename(gameExe)]
      };
    }
  }
  return null;
}

// Инвентарь Ot-Translate (lists/inventory.json): оставить engine==='unreal'
// и проверить диск (exe => Content/Paks). Как scanGodotLibrary в server/godot.js.
function scanUnrealLibrary(inventoryFile) {
  const raw = JSON.parse(fs.readFileSync(inventoryFile, 'utf8'));
  const list = Array.isArray(raw) ? raw : ((raw && raw.games) || []);
  const out = [];
  for (const g of list) {
    if (!g || String(g.engine || '').toLowerCase() !== 'unreal') continue;
    const dir = String(g.path || '').replace(/\\/g, '/');
    const exes = Array.isArray(g.exes) ? g.exes : [];
    let det = null;
    for (const ex of exes) {
      det = detectUnreal(path.join(dir, ex));
      if (det) break;
    }
    out.push({
      name: g.name || '',
      dir,
      exes: exes.slice(),
      unreal: det,
      paksDir: det ? det.paksDir : null,
      ioStore: det ? det.ioStore : false
    });
  }
  return out;
}

// --- CLI (отладка/живые прогоны, живой сервер не трогает) ----------------------
if (require.main === module) {
  const [cmd, arg1, arg2, arg3] = process.argv.slice(2);
  try {
    if (cmd === 'list') {
      const pak = readPak(arg1);
      console.log('pak v' + pak.versionLabel + ' (mount ' + pak.mountPoint + '), записей: ' + pak.entries.length);
      for (const e of pak.list()) {
        console.log('  ' + e.name + '  offset=' + e.offset + ' size=' + e.size +
          (e.compression ? '  [' + e.compression + ']' : '') +
          (e.encrypted ? '  [encrypted]' : '') + (e.deleted ? '  [deleted]' : ''));
      }
      pak.close();
    } else if (cmd === 'get') {
      const pak = readPak(arg1);
      const data = pak.readEntry(arg2);
      if (!data) { console.error('запись удалена или пуста'); process.exit(1); }
      if (arg3) { fs.writeFileSync(arg3, data); console.log('записано: ' + arg3 + ' (' + data.length + ' байт)'); }
      else { process.stdout.write(data); }
      pak.close();
    } else if (cmd === 'detect') {
      console.log(JSON.stringify(detectUnreal(arg1), null, 2));
    } else if (cmd === 'scan') {
      const rows = scanUnrealLibrary(arg1);
      for (const r of rows) {
        console.log((r.unreal ? '[ok] ' : '[--] ') + r.name +
          (r.paksDir ? '  ' + r.paksDir : '  (нет Content/Paks)'));
      }
    } else {
      console.log('использование: node server/ue.js list|get|detect|scan …');
    }
  } catch (e) {
    console.error('ue.js: ' + e.message);
    process.exit(1);
  }
}

module.exports = {
  PAK_MAGIC,
  readPak,
  detectUnreal,
  scanUnrealLibrary,
  entryHeaderSize,
  readFString
};
