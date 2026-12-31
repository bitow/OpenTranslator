'use strict';
// ============================================================
// OpenTranslator — writer patch.xp3 для Krkr/KAG3 (Kirikiri).
//
// Формат (по спеке и GARbro ArcXP3.cs, Create()):
//   Заголовок v2 с cushion:
//     0x00  magic 'XP3\x0D\x0A\x20\x0A\x1A\x8B\x67\x01' (11 байт)
//     0x0B  int64 0x17 (cushion-смещение до индекса)
//     0x13  int32 1 (версия)
//     0x17  byte 0x80 (маркер KiriKiri Z)
//     0x18  int64 0 (padding)
//     0x20  int64 <index_pos> — позиция индекса (заполняется после данных)
//   Данные: сегменты (zlib или raw), каждый запись в индексе ссылается на них.
//   Индекс — цепочка чанков File/info/segm/adlr (см. server/xp3.js ридер).
//
// Patch.xp3 монтируется KAG3 выше data.xp3 (later wins) — второй путь
// доставки перевода (вместо loose+hook).
// ============================================================
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const MAGIC = Buffer.from([0x58, 0x50, 0x33, 0x0d, 0x0a, 0x20, 0x0a, 0x1a, 0x8b, 0x67, 0x01]);

// Adler32 чексумма содержимого (секция 'adlr' в индексе).
// Формула стандартная: a=1,b=0; для каждого байта a=(a+byte)%65521, b=(b+a)%65521.
function adler32(buf) {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// Собрать patch.xp3 из списка записей.
// entries: [{name, data?} | {name, filePath?}] — name с прямыми слэшами ('scenario/x.ks').
// opts.compress (по умолчанию true) — zlib для сегментов.
// opts.compressIndex (по умолчанию false) — zlib для индекса.
function buildXp3(entries, opts) {
  const o = opts || {};
  const compress = o.compress !== false;
  const compressIndex = o.compressIndex === true;

  const parts = [];       // части будущего файла
  const indexEntries = []; // записи для индексной таблицы
  let pos = 0x28;          // текущая позиция (после заголовка)

  // --- Заголовок (0x28 байт) ---
  const header = Buffer.alloc(0x28);
  MAGIC.copy(header, 0);
  header.writeBigInt64LE(0x17n, 0x0B);   // cushion: int64 0x17
  header.writeInt32LE(1, 0x13);          // версия
  header.writeUInt8(0x80, 0x17);         // маркер KiriKiri Z
  // 0x18-0x1F: int64 0 (padding, уже нули)
  // 0x20-0x27: int64 <index_pos> — заполним после данных
  parts.push(header);

  // --- Данные файлов ---
  for (const entry of entries) {
    let data = entry.data;
    if (!data && entry.filePath) data = fs.readFileSync(entry.filePath);
    if (!data) throw new Error('xp3write: запись без data/filePath: ' + entry.name);

    const unpackedSize = data.length;
    let segData, packedSize, compressed;

    if (compress && unpackedSize > 0) {
      segData = zlib.deflateSync(data);
      packedSize = segData.length;
      compressed = 1;
    } else {
      segData = data;
      packedSize = unpackedSize;
      compressed = 0;
    }

    indexEntries.push({
      name: entry.name,
      compressed,
      offset: pos,
      size: unpackedSize,
      packedSize,
      hash: adler32(data)
    });

    parts.push(segData);
    pos += packedSize;
  }

  // --- Записать позицию индекса в заголовок ---
  const indexPos = pos;
  header.writeBigInt64LE(BigInt(indexPos), 0x20);

  // --- Индексная таблица: чанки File/info/segm/adlr ---
  const tableParts = [];
  for (const e of indexEntries) {
    const nameBuf = Buffer.from(e.name, 'utf16le');
    const nameLenBytes = nameBuf.length;
    const nameLenChars = nameLenBytes / 2;

    // Секция 'info': tag(4) + size(8) + flags(4) + uSize(8) + pSize(8) + nameLen(2) + name
    const infoContent = Buffer.alloc(4 + 8 + 8 + 2 + nameLenBytes);
    let ip = 0;
    infoContent.writeUInt32LE(0, ip); ip += 4;  // flags (0 = без шифра)
    infoContent.writeBigInt64LE(BigInt(e.size), ip); ip += 8;
    infoContent.writeBigInt64LE(BigInt(e.packedSize), ip); ip += 8;
    infoContent.writeInt16LE(nameLenChars, ip); ip += 2;
    nameBuf.copy(infoContent, ip);

    const infoSection = Buffer.alloc(12 + infoContent.length);
    infoSection.writeUInt32LE(0x6f666e69, 0);   // 'info'
    infoSection.writeBigInt64LE(BigInt(infoContent.length), 4);
    infoContent.copy(infoSection, 12);

    // Секция 'segm': tag(4) + size(8) + segment(28)
    // segment: compressed(4) + offset(8) + size(8) + packedSize(8)
    const segmContent = Buffer.alloc(28);
    segmContent.writeInt32LE(e.compressed, 0);
    segmContent.writeBigInt64LE(BigInt(e.offset), 4);
    segmContent.writeBigInt64LE(BigInt(e.size), 12);
    segmContent.writeBigInt64LE(BigInt(e.packedSize), 20);

    const segmSection = Buffer.alloc(12 + 28);
    segmSection.writeUInt32LE(0x6d676573, 0);   // 'segm'
    segmSection.writeBigInt64LE(28n, 4);
    segmContent.copy(segmSection, 12);

    // Секция 'adlr': tag(4) + size(8) + hash(4)
    const adlrContent = Buffer.alloc(4);
    adlrContent.writeUInt32LE(e.hash, 0);

    const adlrSection = Buffer.alloc(12 + 4);
    adlrSection.writeUInt32LE(0x726c6461, 0);   // 'adlr'
    adlrSection.writeBigInt64LE(4n, 4);
    adlrContent.copy(adlrSection, 12);

    // Чанк 'File': tag(4) + size(8) + секции
    const sections = Buffer.concat([infoSection, segmSection, adlrSection]);
    const fileChunk = Buffer.alloc(12 + sections.length);
    fileChunk.writeUInt32LE(0x656c6946, 0);     // 'File'
    fileChunk.writeBigInt64LE(BigInt(sections.length), 4);
    sections.copy(fileChunk, 12);

    tableParts.push(fileChunk);
  }

  const tableBuf = Buffer.concat(tableParts);

  // --- Индексная таблица: [type][size/packedSize][unpackedSize][data] ---
  let indexTableBuf;
  if (compressIndex) {
    const compressedTable = zlib.deflateSync(tableBuf);
    indexTableBuf = Buffer.alloc(1 + 8 + 8 + compressedTable.length);
    indexTableBuf.writeUInt8(1, 0);             // type = 1 (compressed)
    indexTableBuf.writeBigInt64LE(BigInt(compressedTable.length), 1);
    indexTableBuf.writeBigInt64LE(BigInt(tableBuf.length), 9);
    compressedTable.copy(indexTableBuf, 17);
  } else {
    indexTableBuf = Buffer.alloc(1 + 8 + tableBuf.length);
    indexTableBuf.writeUInt8(0, 0);             // type = 0 (uncompressed)
    indexTableBuf.writeBigInt64LE(BigInt(tableBuf.length), 1);
    tableBuf.copy(indexTableBuf, 9);
  }

  parts.push(indexTableBuf);

  return Buffer.concat(parts);
}

// Слить записи нового patch.xp3 с существующим игровым patch.xp3.
// Грабли (живой прогон, Leane 2): игра может ПОСТАВЛЯТЬ свой patch.xp3
// (здесь — event CG + scrollback.png); слепая запись поверх теряет эти
// файлы, и KAG3 падает на старте (loadImages("scrollback") -> exception
// в script-блоке mirror.ks). Merge: базовые записи существующего архива
// сохраняются, переведённые записи своих имён перезаписывают (их нет в
// базе — дублей имён в итоге не возникает).
// existingBuf — буфер существующего patch.xp3 или null/undefined.
function mergePatchXp3(existingBuf, entries) {
  const base = [];
  let arc = null;
  if (existingBuf && existingBuf.length) {
    try {
      const { openXp3 } = require('./xp3');
      arc = openXp3(existingBuf);
    } catch (e) {
      arc = null; // архив не читается (не XP3/битый) — пишем только новые записи
    }
  }
  if (arc) {
    const override = new Set(entries.map(e => String(e.name).toLowerCase()));
    for (const n of arc.names()) {
      if (override.has(n.toLowerCase())) continue;
      // : ошибку чтения базовой записи не глотаем — иначе в patch.xp3
      // попадёт часть файлов игры и игра сломается молча.
      base.push({ name: n, data: arc.read(n) });
    }
  }
  return base.concat(entries);
}

// Записать patch.xp3 из каталога дерева файлов (рекурсивно).
// Имена в архиве — относительные пути с прямыми слэшами.
function writePatchFromDir(outPath, dir, opts) {
  const entries = [];
  (function walk(d, prefix) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, prefix + e.name + '/');
      else entries.push({ name: prefix + e.name, filePath: full });
    }
  })(dir, '');
  const buf = buildXp3(entries, opts);
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

module.exports = { buildXp3, writePatchFromDir, adler32, mergePatchXp3 };