'use strict';
// Тесты IoStore-ридера: synthetic .utoc/.ucas round-trip.
// Собираем контейнер вручную (формат по CUE4Parse — см. server/ueiostore.js),
// читаем обратно parseToc + readChunk, сверяем байты и directory index.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseToc, buildFileMap, readChunk } = require('../server/ueiostore');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-iostore-'));

function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; }
// 5-байтное BE-число
function b5(v) {
  const b = Buffer.alloc(5);
  b.writeUIntBE(v, 0, 5);
  return b;
}
// FString (ANSI + NUL)
function fstr(s) {
  const body = Buffer.from(s + '\0', 'utf8');
  return Buffer.concat([u32(body.length), body]);
}
// запись CompressionBlock: u64 [40b offset | 24b csize] + u32 [24b usize | 8b method]
function blockEntry(offset, csize, usize, method) {
  const packed = BigInt(offset) | (BigInt(csize) << 40n);
  const second = BigInt(usize) | (BigInt(method) << 24n);
  const b1 = Buffer.alloc(8); b1.writeBigUInt64LE(packed, 0);
  const b2 = Buffer.alloc(4); b2.writeUInt32LE(Number(second & 0xffffffffn), 0);
  return Buffer.concat([b1, b2]);
}

// Собирает synthetic .utoc: 1 чанк (stored), directory index с одним файлом.
function buildToc(opts) {
  const o = opts || {};
  const blockSize = o.blockSize || 65536;
  const data = o.data || Buffer.from('HELLO IOSTORE');
  const chunks = [{ id: 0x112233445566n, index: 0, type: 1 }]; // ExportBundleData
  const offsets = [{ offset: 0, length: data.length }];
  const blocks = [{ offset: 0, compressedSize: data.length, uncompressedSize: data.length, methodIndex: 0 }];
  const methods = ['Zlib']; // метод под index 1; блок 0 — stored (index 0)
  // directory index: mount + дерево (root -> 'Localization' -> файл) + строки
  const mount = fstr('../../../');
  const rootEntry = Buffer.concat([u32(0xffffffff), u32(1), u32(0xffffffff), u32(0xffffffff)]);
  const locEntry = Buffer.concat([u32(0), u32(0xffffffff), u32(0xffffffff), u32(0)]);
  const fileEntry = Buffer.concat([u32(1), u32(0xffffffff), u32(0)]);
  const strTable = Buffer.concat([u32(2), fstr('Localization'), fstr('Game.locres')]);
  const dirIndex = Buffer.concat([
    mount,
    u32(2), rootEntry, locEntry,
    u32(1), fileEntry,
    strTable
  ]);
  const parts = [
    Buffer.from('-==--==--==--==-', 'ascii'),
    Buffer.from([5, 0, 0, 0]), // version=5 + reserved
    u32(144),                  // TocHeaderSize
    u32(chunks.length),        // TocEntryCount
    u32(blocks.length),        // TocCompressedBlockEntryCount
    u32(12),                   // TocCompressedBlockEntrySize
    u32(methods.length),       // CompressionMethodNameCount
    u32(32),                   // CompressionMethodNameLength
    u32(blockSize),            // CompressionBlockSize
    u32(dirIndex.length),      // DirectoryIndexSize
    u32(1),                    // PartitionCount
    u64(o.containerId || 0x81e4dd3d9595e800), // ContainerId
    Buffer.alloc(16),          // EncryptionKeyGuid
    Buffer.from([0x09, 0x00, 0, 0]), // flags=Compressed|Indexed + reserved
    u32(0),                    // TocChunkPerfectHashSeedsCount
    u64(0),                    // PartitionSize
    u32(0),                    // TocChunksWithoutPerfectHashCount
    Buffer.alloc(44),          // reserved до 144 (0x64..0x90)
    // --- тело ---
    ...chunks.map((c) => Buffer.concat([u64(Number(c.id)),
      (() => { const b = Buffer.alloc(2); b.writeUInt16BE(c.index, 0); return b; })(),
      Buffer.from([0, c.type])])),
    ...offsets.map((ol) => Buffer.concat([b5(ol.offset), b5(ol.length)])),
    ...blocks.map((b) => blockEntry(b.offset, b.compressedSize, b.uncompressedSize, b.methodIndex)),
    ...methods.map((m) => { const b = Buffer.alloc(32); b.write(m, 0, 32, 'ascii'); return b; }),
    dirIndex
  ];
  return Buffer.concat(parts);
}

function main() {
  // 1. Синтетический контейнер: parseToc + readChunk round-trip
  const data = Buffer.from('OT IOSTORE TEST PAYLOAD 1234567890');
  const utocPath = path.join(tmp, 'synth.utoc');
  const ucasPath = path.join(tmp, 'synth.ucas');
  fs.writeFileSync(utocPath, buildToc({ data }));
  fs.writeFileSync(ucasPath, data); // stored: физ. offset 0 => байт-в-байт

  const toc = parseToc(utocPath);
  assert.strictEqual(toc.version, 5, 'version');
  assert.strictEqual(toc.header.tocEntryCount, 1, 'TocEntryCount');
  assert.strictEqual(toc.header.tocCompressedBlockEntryCount, 1, 'BlockEntryCount');
  assert.strictEqual(toc.compressionBlocks[0].offset, 0, 'block offset');
  assert.strictEqual(toc.compressionBlocks[0].compressedSize, data.length, 'block csize');
  assert.strictEqual(toc.compressionBlocks[0].methodIndex, 0, 'method stored');
  assert.deepStrictEqual(toc.compressionMethods, [null, 'Zlib'], 'methods');
  assert.strictEqual(toc.chunkIds[0].type, 1, 'chunk type ExportBundleData');

  const back = readChunk(toc, 0);
  assert.ok(back.equals(data), 'readChunk round-trip байт-в-байт');

  // 2. Directory index: имя файла => chunkIndex
  const files = buildFileMap(toc);
  assert.ok(files, 'fileMap построен');
  assert.strictEqual(files.get('../../../Localization/Game.locres'), 0,
    'путь из dir index => chunk 0');

  // 3. readEntry по имени
  const viaName = require('../server/ueiostore').readEntry(toc, '../../../Localization/Game.locres');
  assert.ok(viaName.equals(data), 'readEntry по имени работает');

  // 4. Ошибка при отсутствии чанка
  assert.throws(() => readChunk(toc, 99), /нет чанка/, 'readChunk(нет чанка) бросает');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ue-iostore.test.js: OK');
}

main();
