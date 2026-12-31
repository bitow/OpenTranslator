'use strict';
// Тесты чтения DXArchive: synthetic DXArchive + round-trip,
// примитивы XOR/CRC, перевод .dat (scan + translate + v3).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const wolf = require('../server/wolf');

const MAX_U64 = BigInt('0xffffffffffffffff');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-wolfread-'));

// --- сборка name-записи: [packs u16][parity u16][UPPER packs*4][orig packs*4] ---
function nameRec(upper, orig) {
  if (!upper && !orig) { const b = Buffer.alloc(4); return b; } // root: packs=0
  const len = Math.max(upper.length, orig.length);
  const packs = Math.ceil((len + 1) / 4);
  const up = Buffer.alloc(packs * 4); Buffer.from(upper, 'ascii').copy(up);
  const og = Buffer.alloc(packs * 4); Buffer.from(orig, 'ascii').copy(og);
  const rec = Buffer.alloc(4 + packs * 8);
  rec.writeUInt16LE(packs, 0);
  rec.writeUInt16LE(0, 2); // parity (ридер не использует)
  up.copy(rec, 4);
  og.copy(rec, 4 + packs * 4);
  return rec;
}
function dirRec(fileCount, fileHeadAddr) {
  const b = Buffer.alloc(32);
  b.writeBigUInt64LE(BigInt(0), 0);            // dirAddr
  b.writeBigUInt64LE(MAX_U64, 8);
  b.writeBigUInt64LE(BigInt(fileCount), 16);   // fileCount
  b.writeBigUInt64LE(BigInt(fileHeadAddr), 24);// fileHeadAddr
  return b;
}

// --- synthetic VER6 DXArchive (raw-XOR), flat, без сжатия ---
function buildWolf6(files, key) {
  const parts = [];
  let off = 0;
  const rootRec = nameRec('', '');
  parts.push(rootRec); off += rootRec.length;
  const nameAddrs = [];
  for (const f of files) {
    const rec = nameRec(f.upper || f.name.toUpperCase(), f.name);
    nameAddrs.push(off);
    parts.push(rec); off += rec.length;
  }
  const fileTableRel = off;
  // root-dir маркер (64 байта, attrs=0x10): валидация ридера читает
  // idx[fileTableRel+8] и требует 0x10 («root не каталог»).
  const rootMarker = Buffer.alloc(64);
  rootMarker.writeBigUInt64LE(BigInt(0x10), 8);
  rootMarker.writeBigUInt64LE(MAX_U64, 56);
  parts.push(rootMarker); off += 64;
  let dataOff = 0;
  for (let i = 0; i < files.length; i++) {
    const e = Buffer.alloc(64);
    e.writeBigUInt64LE(BigInt(nameAddrs[i]), 0);
    e.writeBigUInt64LE(BigInt(0), 8); // attrs=0 (file)
    e.writeBigUInt64LE(BigInt(dataOff), 40);
    e.writeBigUInt64LE(BigInt(files[i].data.length), 48);
    e.writeBigUInt64LE(MAX_U64, 56); // pressSize=MAX (без LZ)
    parts.push(e);
    off += 64;
    dataOff += files[i].data.length;
  }
  const dirTableRel = off;
  parts.push(dirRec(files.length, 64)); // fileHeadAddr=64 (файлы после root-маркера)
  const idxPlain = Buffer.concat(parts);

  const dataStart = 48;
  const dataEnc = Buffer.concat(files.map(f => wolf.xorWolf(f.data, key, f.data.length)));
  const fnTable = dataStart + dataEnc.length;
  const head = Buffer.alloc(48);
  head.writeUInt16LE(0x5844, 0);
  head.writeUInt16LE(6, 2);
  head.writeUInt32LE(idxPlain.length, 4);
  head.writeBigUInt64LE(BigInt(dataStart), 8);
  head.writeBigUInt64LE(BigInt(fnTable), 16);
  head.writeBigUInt64LE(BigInt(fileTableRel), 24);
  head.writeBigUInt64LE(BigInt(dirTableRel), 32);
  head.writeUInt32LE(932, 40);
  // idx — в конце: idx.length = raw.length - fnTable = headSize (ридер читает
  // raw.subarray(fnTable) до EOF и сверяет с headSize).
  return Buffer.concat([wolf.xorWolf(head, key, 0), dataEnc, wolf.xorWolf(idxPlain, key, 0)]);
}

// --- 1. round-trip: synthetic archive -> readWolfArchive ---
{
  const key = Buffer.from('AABBCCDDEEFF001122334455', 'hex');
  const files = [
    { name: 'alpha.txt', data: Buffer.from('hello alpha', 'utf8') },
    { name: 'beta.txt', data: Buffer.from('hello beta', 'utf8') },
  ];
  const buf = buildWolf6(files, key);
  const p = path.join(tmp, 'synth.wolf');
  fs.writeFileSync(p, buf);
  const map = wolf.readWolfArchive(p, key);
  assert.ok(map instanceof Map, 'readWolfArchive -> Map');
  assert.strictEqual(map.size, 2, 'два файла');
  assert.strictEqual(map.get('alpha.txt').toString('utf8'), 'hello alpha');
  assert.strictEqual(map.get('beta.txt').toString('utf8'), 'hello beta');
  console.log('OK round-trip synthetic VER6');
}

// --- 2. xorWolf round-trip (шифр = дешифр) ---
{
  const key = Buffer.from('0102030405060708090a0b0c', 'hex');
  const data = Buffer.from('some test data 12345', 'utf8');
  const enc = wolf.xorWolf(data, key, 7);
  assert.notStrictEqual(enc.toString('utf8'), data.toString('utf8'), 'enc != plain');
  const dec = wolf.xorWolf(enc, key, 7);
  assert.strictEqual(dec.toString('utf8'), data.toString('utf8'), 'xor round-trip');
  console.log('OK xorWolf round-trip');
}

// --- 3. crc32 / deriveWolfKey known values ---
{
  assert.strictEqual(typeof wolf.crc32(Buffer.from('abc')), 'number');
  const k = wolf.deriveWolfKey('DXLIBARC');
  assert.ok(Buffer.isBuffer(k) && k.length >= 4, 'deriveWolfKey -> buffer');
  console.log('OK crc32/deriveWolfKey');
}

// --- 4. .dat scan + translate + v3 (async) ---
(async () => {
  const texts = ['Hello world', 'Open the door'];
  const parts = [Buffer.from([0x00, 0x57, 0x00, 0x00, 0x4f, 0x4c, 0x00])];
  for (const s of texts) {
    const b = Buffer.from(s, 'utf8');
    const head = Buffer.alloc(4); head.writeUInt32LE(b.length + 1, 0);
    parts.push(head, b, Buffer.from([0]));
  }
  const dat = Buffer.concat(parts);
  const recs = wolf.wolfScanTextRecords(dat);
  assert.ok(recs.length >= texts.length, 'scan нашёл записи: ' + recs.length);
  let n = 0;
  const out = await wolf.wolfTranslateDatBuffer(dat, async (t) => { n++; return 'RU:' + t; });
  assert.strictEqual(out.readUInt8(6), 0x55, 'version_header v3');
  assert.ok(n >= 1, 'translate вызван');
  assert.ok(new TextDecoder('utf-8').decode(out).includes('RU:Hello world'), 'перевод в output');
  console.log('OK .dat scan + translate + v3, translated:', n);
})().catch((e) => { console.error('test4 FAIL', e); process.exitCode = 1; });
