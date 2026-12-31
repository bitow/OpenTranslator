'use strict';
// ============================================================
// OpenTranslator — UE5 IoStore: ридер .utoc/.ucas.
// Формат сверен по исходникам CUE4Parse (FabianFG/CUE4Parse,
// UE4/IO/Objects/FIoStoreTocResource.cs + IoStoreReader.cs) и живым
// контейнерам TestGame (TOC v5, магия "-==--==--==--==-").
//
// Раскладка .utoc (little-endian):
//   [0x00] Magic 16B = "-==--==--==--==- (2D 3D 3D 2D ...)
//   [0x10] Version u8 (+ reserved u8 + reserved u16)
//   [0x14] TocHeaderSize u32 (=144)
//   [0x18] TocEntryCount u32 (число чанков)
//   [0x1C] TocCompressedBlockEntryCount u32
//   [0x20] TocCompressedBlockEntrySize u32 (=12)
//   [0x24] CompressionMethodNameCount u32
//   [0x28] CompressionMethodNameLength u32 (=32)
//   [0x2C] CompressionBlockSize u32 (обычно 0x10000)
//   [0x30] DirectoryIndexSize u32
//   [0x34] PartitionCount u32
//   [0x38] ContainerId u64
//   [0x40] EncryptionKeyGuid 16B
//   [0x50] ContainerFlags u8 (1=Compressed 2=Encrypted 4=Signed 8=Indexed)
//          + EncryptionMethod u8 + reserved u16
//   [0x54] TocChunkPerfectHashSeedsCount u32
//   [0x58] PartitionSize u64
//   [0x60] TocChunksWithoutPerfectHashCount u32
//   [0x64..0x90] reserved
//   Дальше в порядке файла:
//   1) ChunkIds: TocEntryCount x 12B (u64 id LE + u16 index BE + u8 pad + u8 type)
//   2) ChunkOffsetLengths: TocEntryCount x 10B (offset 5B BE + length 5B BE)
//   3) [v4+] PerfectHashSeeds i32 x count; [v5+] IndicesWithoutPerfectHash i32 x count
//   4) CompressionBlocks: count x 12B:
//        u64 LE: [40b offset | 24b compressedSize]
//        u32 LE: [24b uncompressedSize | 8b methodIndex]
//   5) [шифрование] IV
//   6) CompressionMethods: count x 32B (имена, NUL-пэд)
//   7) [Signed] сигнатуры
//   8) DirectoryIndex (если флаг Indexed): FString mountPoint +
//        u32 dirCount + dirCount x 16B (Name,FirstChild,NextSibling,FirstFile) +
//        u32 fileCount + fileCount x 12B (Name,NextFile,UserData=chunkIndex) +
//        u32 strCount + strCount x FString
//
// Чтение чанка (IoStoreReader.Read): offset/length чанка — в логическом
// (распакованном) потоке; blockIndex = offset / CompressionBlockSize;
// для каждого блока: physical offset из CompressionBlocks -> read из .ucas
// -> decompress (method 0 = stored) -> срезать диапазон.
//
// Ноль зависимостей: fs/path/zlib (+ readFString из server/ue.js).
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readFString } = require('./ue');

const TOC_MAGIC = Buffer.from('-==--==--==--==-', 'ascii'); // 2D 3D 3D 2D ...
const U40 = (1n << 40n) - 1n; // маска 40 бит (offset блока)
const U24 = (1n << 24n) - 1n; // маска 24 бит (размеры)

// --- примитивы ----------------------------------------------------------------

function readU64(buf, pos) { return Number(buf.readBigUInt64LE(pos)); }

// 5-байтное BE-число (offset/length в TOC). Осторожно: <<32 в JS = <<0,
// поэтому старший байт через умножение.
function read5BE(buf, pos) {
  return buf[pos] * 0x100000000 + buf[pos + 1] * 0x1000000 +
    buf[pos + 2] * 0x10000 + buf[pos + 3] * 0x100 + buf[pos + 4];
}

// FString из строки: ASCII => ANSI (+NUL), иначе UTF-16LE (+NUL)
function writeFString(s) {
  if (/^[\x20-\x7e]*$/.test(String(s))) {
    const b = Buffer.from(String(s), 'latin1');
    const out = Buffer.alloc(4 + b.length + 1);
    out.writeInt32LE(b.length + 1, 0);
    b.copy(out, 4);
    return out;
  }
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

// --- парсинг TOC ----------------------------------------------------------------

// Парсит .utoc. Возвращает { header, chunkIds[], chunkOffsetLengths[],
// compressionBlocks[], compressionMethods[], directoryIndex|null, ucasPath }.
function parseToc(utocPath) {
  const buf = fs.readFileSync(utocPath);
  if (buf.length < 144 || !buf.slice(0, 16).equals(TOC_MAGIC)) {
    throw new Error('utoc: невалидная магия ' + utocPath);
  }
  let pos = 16;
  const version = buf[pos]; pos += 1; pos += 3; // reserved
  const headerSize = buf.readUInt32LE(pos); pos += 4;
  if (headerSize !== 144) throw new Error('utoc: TocHeaderSize=' + headerSize);
  const header = { version };
  // перечитываем поля по фиксированным смещениям (надёжнее последовательного счёта)
  header.tocEntryCount = buf.readUInt32LE(0x18);
  header.tocCompressedBlockEntryCount = buf.readUInt32LE(0x1c);
  header.tocCompressedBlockEntrySize = buf.readUInt32LE(0x20);
  header.compressionMethodNameCount = buf.readUInt32LE(0x24);
  header.compressionMethodNameLength = buf.readUInt32LE(0x28);
  header.compressionBlockSize = buf.readUInt32LE(0x2c);
  header.directoryIndexSize = buf.readUInt32LE(0x30);
  header.partitionCount = buf.readUInt32LE(0x34);
  header.containerId = readU64(buf, 0x38);
  header.encryptionKeyGuid = Buffer.from(buf.slice(0x40, 0x50));
  header.containerFlags = buf[0x50];
  header.encryptionMethod = buf[0x51];
  header.tocChunkPerfectHashSeedsCount = buf.readUInt32LE(0x54);
  header.partitionSize = readU64(buf, 0x58);
  header.tocChunksWithoutPerfectHashCount = buf.readUInt32LE(0x60);

  pos = 144;
  const n = header.tocEntryCount;
  // 1) ChunkIds: 12B each
  const chunkIds = [];
  for (let i = 0; i < n; i++) {
    const id = readU64(buf, pos); pos += 8;
    const idxRaw = buf.readUInt16LE(pos); pos += 2;
    // index хранится в network-order (BE): меняем байты locally
    const idx = ((idxRaw & 0xff) << 8) | ((idxRaw >> 8) & 0xff);
    pos += 1; // padding
    const type = buf[pos]; pos += 1;
    chunkIds.push({ id, index: idx, type });
  }
  // 2) ChunkOffsetLengths: 10B each (5B BE offset + 5B BE length)
  const chunkOffsetLengths = [];
  for (let i = 0; i < n; i++) {
    const off = read5BE(buf, pos); pos += 5;
    const len = read5BE(buf, pos); pos += 5;
    chunkOffsetLengths.push({ offset: off, length: len });
  }
  // 3) perfect hash (v4+/v5+) — пропускаем (читаем по индексу чанка)
  if (version >= 4 && header.tocChunkPerfectHashSeedsCount > 0) {
    pos += header.tocChunkPerfectHashSeedsCount * 4;
  }
  if (version >= 5 && header.tocChunksWithoutPerfectHashCount > 0) {
    pos += header.tocChunksWithoutPerfectHashCount * 4;
  }
  // 4) CompressionBlocks: 12B each
  //    u64 LE: [40b offset | 24b compressedSize]; u32 LE: [24b usize | 8b method]
  const compressionBlocks = [];
  for (let i = 0; i < header.tocCompressedBlockEntryCount; i++) {
    const oc = buf.readBigUInt64LE(pos); pos += 8;
    const u = buf.readUInt32LE(pos); pos += 4;
    compressionBlocks.push({
      offset: Number(oc & U40), // 40 бит — физ. оффсет в .ucas
      compressedSize: Number((oc >> 40n) & U24),
      uncompressedSize: u & 0xffffff,
      methodIndex: (u >>> 24) & 0xff
    });
  }
  // 5) IV (шифрование) — пропускаем (наш контейнер не шифрован)
  // 6) CompressionMethods: count x 32B
  const compressionMethods = [null];
  for (let i = 0; i < header.compressionMethodNameCount; i++) {
    const chunk = buf.slice(pos, pos + header.compressionMethodNameLength); pos += header.compressionMethodNameLength;
    const name = chunk.toString('ascii').replace(/\0+$/, '').trim();
    compressionMethods.push(name === '' ? null : name);
  }
  // 7) Signed-сигнатуры — пропускаем (не ставим флаг)
  if ((header.containerFlags & 4) !== 0) {
    const hashSize = buf.readInt32LE(pos); pos += 4;
    pos += hashSize * 2; // toc + block signatures
    pos += 20 * header.tocCompressedBlockEntryCount; // per-block SHA1
  }
  // 8) DirectoryIndex
  let directoryIndex = null;
  if ((header.containerFlags & 8) !== 0 && header.directoryIndexSize > 0) {
    directoryIndex = parseDirectoryIndex(buf, pos);
    pos += header.directoryIndexSize;
  }
  const ucasPath = utocPath.replace(/\.utoc$/i, '') + '.ucas';
  return { utocPath, ucasPath, version, header, chunkIds, chunkOffsetLengths,
    compressionBlocks, compressionMethods, directoryIndex };
}

// Парсит buffer directory index: mountPoint + деревья + файловая строка.
function parseDirectoryIndex(buf, pos) {
  const mp = readFString(buf, pos); pos = mp.pos;
  const dirCount = buf.readUInt32LE(pos); pos += 4;
  const dirEntries = [];
  for (let i = 0; i < dirCount; i++) {
    dirEntries.push({
      name: buf.readUInt32LE(pos), firstChild: buf.readUInt32LE(pos + 4),
      nextSibling: buf.readUInt32LE(pos + 8), firstFile: buf.readUInt32LE(pos + 12)
    });
    pos += 16;
  }
  const fileCount = buf.readUInt32LE(pos); pos += 4;
  const fileEntries = [];
  for (let i = 0; i < fileCount; i++) {
    fileEntries.push({
      name: buf.readUInt32LE(pos), nextFile: buf.readUInt32LE(pos + 4),
      userData: buf.readUInt32LE(pos + 8)
    });
    pos += 12;
  }
  const strCount = buf.readUInt32LE(pos); pos += 4;
  const stringTable = [];
  for (let i = 0; i < strCount; i++) {
    const s = readFString(buf, pos); pos = s.pos;
    stringTable.push(s.value);
  }
  return { mountPoint: mp.value, dirEntries, fileEntries, stringTable };
}

// Строит Map<путь, chunkIndex> обхода дерева directory index.
// Путь = mountPoint + каталоги через '/' + имя файла (как в CUE4Parse).
function buildFileMap(toc) {
  const di = toc.directoryIndex;
  if (!di) return null;
  const files = new Map();
  const INVALID = 0xffffffff;
  // base — путь родительского каталога (с ведущим mountPoint); у корня
  // base = mountPoint, у ребёнка — dirPath родителя + имя + '/'.
  const stack = [{ dir: 0, base: di.mountPoint }];
  const seenDirs = new Set(); // : цикл в NextSibling/FirstChild = вечный цикл
  while (stack.length) {
    const { dir, base } = stack.pop();
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    const e = di.dirEntries[dir];
    if (!e) continue;
    let dirPath = base;
    if (e.name !== INVALID) {
      const nm = di.stringTable[e.name];
      if (nm) dirPath += nm + '/';
    }
    if (e.nextSibling !== INVALID) stack.push({ dir: e.nextSibling, base: base });
    if (e.firstChild !== INVALID) stack.push({ dir: e.firstChild, base: dirPath });
    let file = e.firstFile;
    const seenFiles = new Set();
    while (file !== INVALID) {
      if (seenFiles.has(file)) break; // : цикл в цепочке файлов
      seenFiles.add(file);
      const fe = di.fileEntries[file];
      if (!fe) break; // : битый индекс файла — не падаем
      const nm = di.stringTable[fe.name] || '';
      files.set(dirPath + nm, fe.userData);
      file = fe.nextFile;
    }
  }
  return files;
}

// --- чтение чанка ----------------------------------------------------------------

// Распаковка блока по методу. methodIndex 0 = stored (без сжатия).
function decompressBlock(data, methodIndex, methods, uncompressedSize) {
  if (methodIndex === 0) return data; // stored
  const method = methods[methodIndex];
  if (method === 'Zlib') return zlib.inflateSync(data);
  if (method === 'Gzip') return zlib.gunzipSync(data);
  throw new Error('IoStore: метод сжатия "' + method + '" не поддерживается ридером');
}

// Читает чанк из .ucas по индексу чанка (chunkIndex в ChunkIds).
// Возвращает Buffer (полные байты чанка).
function readChunk(toc, chunkIndex, ucasPath) {
  const casPath = ucasPath || toc.ucasPath;
  const fd = fs.openSync(casPath, 'r');
  try {
    const ol = toc.chunkOffsetLengths[chunkIndex];
    if (!ol) throw new Error('readChunk: нет чанка #' + chunkIndex);
    const cbs = toc.header.compressionBlockSize;
    // Деление на 0 из битого заголовка (blockSize=0) дало бы Infinity/NaN
    // и мусорные индексы блоков вместо честной ошибки.
    if (!cbs) throw new Error('readChunk: compressionBlockSize = 0');
    const firstBlock = Math.floor(ol.offset / cbs);
    const lastBlock = Math.floor((ol.offset + ol.length + cbs - 1) / cbs) - 1;
    let offsetInBlock = ol.offset % cbs;
    let remaining = ol.length;
    const out = [];
    for (let b = firstBlock; b <= lastBlock; b++) {
      const blk = toc.compressionBlocks[b];
      if (!blk) throw new Error('readChunk: нет блока #' + b);
      const buf = Buffer.alloc(blk.compressedSize);
      fs.readSync(fd, buf, 0, blk.compressedSize, blk.offset);
      let blockData;
      if (blk.methodIndex === 0) {
        blockData = buf.slice(offsetInBlock, offsetInBlock + Math.min(cbs - offsetInBlock, remaining));
      } else {
        const uncompressed = decompressBlock(buf.slice(0, blk.compressedSize), blk.methodIndex, toc.compressionMethods, blk.uncompressedSize);
        blockData = uncompressed.slice(offsetInBlock, offsetInBlock + Math.min(cbs - offsetInBlock, remaining));
      }
      out.push(blockData);
      offsetInBlock = 0;
      remaining -= blockData.length;
    }
    return Buffer.concat(out);
  } finally { fs.closeSync(fd); }
}

// Найти чанк по имени файла (через directory index) и прочитать его.
function readEntry(toc, fileName) {
  const files = buildFileMap(toc);
  if (!files) throw new Error('readEntry: контейнер без directory index');
  const ci = files.get(fileName);
  if (ci === undefined) throw new Error('readEntry: файл не найден: ' + fileName);
  return readChunk(toc, ci);
}

module.exports = { TOC_MAGIC, parseToc, buildFileMap, readChunk, readEntry, decompressBlock, writeFString };
