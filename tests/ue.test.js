'use strict';
// Тесты UE-ридера: синтетические .pak собираются вручную
// по спеке FPakFile (сверено с repak/CUE4Parse/go-unrealpak и живыми паками из
// inventory: v5/v11, Oodle/Zlib, _P-патчи). Round-trip: write -> readPak -> readEntry.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const ue = require('../server/ue');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-ue-'));
const OT = path.join(__dirname, '..');

// --- helpers сборки синтетического pak ---------------------------------------

// ANSI FString: i32 Len (включая NUL) + байты + NUL.
function fstrAnsi(s) {
  const b = Buffer.from(s, 'latin1'); // ANSI ~ single-byte; для теста ASCII достаточно
  const out = Buffer.alloc(4 + b.length + 1);
  out.writeInt32LE(b.length + 1, 0);
  b.copy(out, 4);
  return out;
}
// UTF-16 FString: i32 -Len (+NUL) + кодовые юниты LE + NUL.
function fstrUtf16(s) {
  const units = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp > 0xffff) { // суррогатная пара
      const v = cp - 0x10000;
      units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
    } else units.push(cp);
  }
  const out = Buffer.alloc(4 + units.length * 2 + 2);
  out.writeInt32LE(-(units.length + 1), 0);
  units.forEach((u, i) => out.writeUInt16LE(u, 4 + i * 2));
  return out;
}

function u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }

// Запись FPakEntry (одинакова для индексной и встроенной, различается только Offset).
// opts: { offset, compSize, usize, slot (0-based или null), isV8A, version, blocks, flags, blockSize }
function entryRecord(o) {
  const parts = [];
  parts.push(u64(o.offset || 0));
  parts.push(u64(o.compSize));
  parts.push(u64(o.usize));
  const ci = o.slot === null || o.slot === undefined ? 0 : o.slot + 1;
  if (o.isV8A) { const b = Buffer.alloc(1); b.writeUInt8(ci, 0); parts.push(b); }
  else parts.push(u32(ci));
  parts.push(Buffer.alloc(20)); // hash (SHA1) — нули, ридер не verifies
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

// Бит-упакованная запись для V10/V11 encoded-индекса.
// encoded: { offset, compSize, usize, slot, blockCount, blockSize }
function encodedRecord(o) {
  const parts = [];
  const compField = o.slot === null || o.slot === undefined ? 0 : o.slot + 1;
  let blockSizeField = (o.blockSize || 0) >> 11;
  let escape = false;
  if (blockSizeField > 0x3f) { blockSizeField = 0x3f; escape = true; }
  let flags = (blockSizeField & 0x3f)
    | ((o.blockCount || 0) << 6)
    | ((o.encrypted ? 1 : 0) << 22)
    | (compField << 23)
    | (1 << 29) | (1 << 30) | (1 << 31); // всё в 32-бит
  parts.push(u32(flags));
  if (escape) parts.push(u32(o.blockSize));
  parts.push(u32(o.offset));
  parts.push(u32(o.usize));
  if (o.slot !== null && o.slot !== undefined) parts.push(u32(o.compSize));
  // одиночный нешифрованный блок — размеры не пишутся (синтеизируются ридером)
  return Buffer.concat(parts);
}

// Сборка pak'а. opts:
//   version (2..11), isV8A (для 8), frozen, slots (число слотов сжатия),
//   mountPoint, entries: [{ path, data, compress:'zlib'|null, utf16, deleted }],
//   encryptedIndex (bool)
// Возвращает Buffer — готовый .pak.
function buildPak(opts) {
  const version = opts.version;
  const isV8A = !!opts.isV8A;
  const slots = opts.slots !== undefined ? opts.slots : (version >= 8 ? (isV8A ? 4 : 5) : 0);
  const mountPoint = opts.mountPoint !== undefined ? opts.mountPoint : '../../../';
  const entries = opts.entries || [];
  const dataParts = [];
  let dataEnd = 0;
  const indexRecords = []; // { pathBuf, recBuf } для legacy или encoded для v10+

  for (const e of entries) {
    const pathBuf = e.utf16 ? fstrUtf16(e.path) : fstrAnsi(e.path);
    if (e.deleted) {
      // удалённая запись: flags bit1, offset/size = 0, данных нет
      indexRecords.push({
        pathBuf,
        recBuf: entryRecord({ offset: 0, compSize: 0, usize: 0, slot: null, isV8A, version, flags: 2 }),
        encoded: null
      });
      continue;
    }
    let payload = e.data;
    let slot = null;
    let compSize = payload.length;
    let blockSize = 0;
    let blocks = null;
    if (e.compress === 'zlib') {
      payload = zlib.deflateSync(e.data);
      slot = 0; // слот 0 футера = 'Zlib'
      compSize = payload.length;
      blockSize = 65536;
      const headerSize = ue.entryHeaderSize(version, isV8A, slot, 1);
      blocks = [{ start: headerSize, end: headerSize + compSize }];
    }
    const headerSize = ue.entryHeaderSize(version, isV8A, slot, blocks ? blocks.length : 0);
    // встроенный заголовок (Offset=0) + payload
    const local = entryRecord({
      offset: 0, compSize, usize: e.data.length, slot, isV8A, version,
      blocks, flags: 0, blockSize
    });
    assert.strictEqual(local.length, headerSize, 'локальный заголовок == entryHeaderSize');
    dataParts.push(local, payload);
    dataEnd += local.length + payload.length;
    indexRecords.push({
      pathBuf,
      recBuf: entryRecord({
        offset: dataEnd - payload.length - local.length, // абсолютный оффсет записи
        compSize, usize: e.data.length, slot, isV8A, version,
        blocks, flags: 0, blockSize
      }),
      encoded: slot === null
        ? encodedRecord({ offset: dataEnd - payload.length - local.length, compSize: 0, usize: e.data.length, slot: null, blockCount: 0, blockSize: 0 })
        : encodedRecord({
            offset: dataEnd - payload.length - local.length,
            compSize, usize: e.data.length, slot,
            blockCount: blocks ? blocks.length : 0, blockSize
          })
    });
  }

  // --- индекс ---
  const indexParts = [];
  indexParts.push(fstrAnsi(mountPoint));
  indexParts.push(u32(entries.length));
  let encodedBlob = null;
  let fdiBuf = null;
  if (version >= 10) {
    // новый индекс: PathHashSeed + закладки на FDI + encoded-записи
    indexParts.push(u64(0x9c4dd25a)); // PathHashSeed ( произвольный)
    indexParts.push(u32(0));          // bHasPathHashIndex = 0
    // FDI будет после основного индекса; offset/size/hash — плейсхолдеры (патчим)
    const fdiOffsetPos = dataEnd + indexParts.reduce((s, b) => s + b.length, 0) + 4 + 8 + 8;
    indexParts.push(u32(1));          // bHasFullDirectoryIndex = 1
    indexParts.push(u64(0));          // fdiOffset (плейсхолдер)
    indexParts.push(u64(0));          // fdiSize (плейсхолдер)
    indexParts.push(Buffer.alloc(20));// fdiHash
    // encoded-записи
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
    // FDI: каталоги группируются по dirname (как в реальном UE5: каждый
    // каталог — отдельная запись DirName + список файлов со своими именами).
    const byDir = new Map();
    entries.forEach((e, i) => {
      const norm = e.path.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      const dir = slash >= 0 ? norm.slice(0, slash + 1) : '/';
      const file = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir).push({ file, loc: locs[i], utf16: e.utf16 });
    });
    const fdiParts = [];
    fdiParts.push(u32(byDir.size)); // DirCount
    for (const [dir, files] of byDir) {
      fdiParts.push(fstrAnsi(dir));
      fdiParts.push(u32(files.length));
      for (const f of files) {
        fdiParts.push(f.utf16 ? fstrUtf16(f.file) : fstrAnsi(f.file));
        // loc — знаковый int32: >=0 оффсет в encodedBlob, <0 индекс в
        // non-encoded, i32::MIN — удалён/вычищен.
        const lb = Buffer.alloc(4);
        lb.writeInt32LE(f.loc, 0);
        fdiParts.push(lb);
      }
    }
    fdiBuf = Buffer.concat(fdiParts);
    // патчим fdiOffset/fdiSize в основном индексе
    const primaryLen = indexParts.reduce((s, b) => s + b.length, 0);
    // position of fdiOffset field within the concatenated index:
    //   indexParts: [mount, count, seed, hasPhi, hasFdi, fdiOffset, fdiSize, hash, encSize, encBlob, nonEncCount]
    // offset of fdiOffset field = sum of lengths before it
    let posBefore = 0;
    for (let i = 0; i < 5; i++) posBefore += indexParts[i].length; // mount,count,seed,hasPhi(0),hasFdi(1)
    const idxAbs = dataEnd; // основной индекс начнётся сразу после данных
    const fdiOffsetVal = idxAbs + primaryLen;
    indexParts[5] = u64(fdiOffsetVal);
    indexParts[6] = u64(fdiBuf.length);
    void posBefore; void fdiOffsetPos;
  } else {
    // legacy-индекс (V2-V9): path + запись с абсолютным offset
    for (const ir of indexRecords) {
      indexParts.push(ir.pathBuf);
      indexParts.push(ir.recBuf);
    }
  }
  const indexBuf = Buffer.concat(indexParts);
  const indexOffset = dataEnd;

  // --- футер ---
  const footerParts = [];
  if (version >= 7) footerParts.push(Buffer.alloc(16));       // EncryptionKeyGuid = 0
  if (version >= 4) {                                          // bEncryptedIndex
    footerParts.push(opts.encryptedIndex ? Buffer.from([1]) : Buffer.alloc(1));
  }
  footerParts.push(Buffer.from([0xe1, 0x12, 0x6f, 0x5a]));    // magic 0x5A6F12E1
  footerParts.push(u32(version));
  footerParts.push(u64(indexOffset));
  footerParts.push(u64(indexBuf.length));
  footerParts.push(Buffer.alloc(20));                         // IndexHash
  if (version === 9) footerParts.push(Buffer.alloc(1));       // frozen = 0
  const names = ['Zlib', 'Gzip', 'Oodle', 'Lz4', 'Zstd'];
  for (let s = 0; s < slots; s++) {
    const b = Buffer.alloc(32);
    b.write(names[s] || '', 0, 32, 'ascii');
    footerParts.push(b);
  }
  const footer = Buffer.concat(footerParts);
  return Buffer.concat([...dataParts, indexBuf, ...(version >= 10 ? [fdiBuf] : []), footer]);
}

function writeTmp(name, buf) {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, buf);
  return p;
}

// --- 1. v9 (legacy-индекс, frozen-флаг): round-trip stored + zlib -------------
{
  const text = Buffer.from('Привет, UE!dialogue line', 'utf8');
  const bin = Buffer.from([1, 2, 3, 4, 5]);
  const pak = buildPak({
    version: 9,
    entries: [
      { path: 'Game/Content/Text/a.txt', data: text },
      { path: 'Game/Content/Text/b.bin', data: bin, compress: 'zlib' }
    ]
  });
  const p = writeTmp('v9.pak', pak);
  const arch = ue.readPak(p);
  assert.strictEqual(arch.version, 9);
  assert.strictEqual(arch.mountPoint, '../../../');
  assert.strictEqual(arch.entries.length, 2);
  const a = arch.get('Game/Content/Text/a.txt');
  assert.ok(a, 'stored-запись найдена');
  assert.strictEqual(a.size, text.length);
  assert.strictEqual(a.uncompressedSize, text.length);
  assert.strictEqual(a.compression, null);
  assert.ok(arch.readEntry('Game/Content/Text/a.txt').equals(text), 'stored round-trip');
  const b = arch.get('Game/Content/Text/b.bin');
  assert.strictEqual(b.compression, 'Zlib');
  assert.ok(b.size < text.length + 100); // сжатый меньше
  assert.ok(arch.readEntry('Game/Content/Text/b.bin').equals(bin), 'zlib round-trip');
  assert.deepStrictEqual(arch.names().sort(), ['Game/Content/Text/a.txt', 'Game/Content/Text/b.bin']);
  assert.ok(arch.has('Game/Content/Text/a.txt'));
  arch.close();
}

// --- 2. v9: UTF-16 имя записи + удалённая запись ------------------------------
{
  const text = Buffer.from('utf16 name test', 'utf8');
  const pak = buildPak({
    version: 9,
    entries: [
      { path: 'Game/Content/JP/台詞.txt', data: text, utf16: true },
      { path: 'Game/Content/Removed.txt', data: Buffer.from('x'), deleted: true }
    ]
  });
  const arch = ue.readPak(writeTmp('v9-utf16.pak', pak));
  const e = arch.get('Game/Content/JP/台詞.txt');
  assert.ok(e, 'UTF-16 имя декодировано');
  assert.ok(arch.readEntry('Game/Content/JP/台詞.txt').equals(text));
  const del = arch.get('Game/Content/Removed.txt');
  assert.ok(del && del.deleted, 'deleted-запись помечена');
  assert.strictEqual(arch.readEntry('Game/Content/Removed.txt'), null, 'deleted => null');
  arch.close();
}

// --- 3. v5 (RelativeChunkOffsets, как NudeSpace в inventory): round-trip -------
{
  const text = Buffer.from('v5 legacy pak', 'utf8');
  const pak = buildPak({
    version: 5,
    entries: [
      { path: 'Game/Content/x.txt', data: text },
      { path: 'Game/Content/y.z', data: text, compress: 'zlib' }
    ]
  });
  const arch = ue.readPak(writeTmp('v5.pak', pak));
  assert.strictEqual(arch.version, 5);
  assert.ok(arch.readEntry('Game/Content/x.txt').equals(text));
  assert.ok(arch.readEntry('Game/Content/y.z').equals(text), 'v5 zlib round-trip');
  arch.close();
}

// --- 4. v8A (4 слота, u8 compression-index) и v8B (5 слотов, u32) -------------
{
  const text = Buffer.from('v8A pak', 'utf8');
  const pak8a = buildPak({ version: 8, isV8A: true, slots: 4, entries: [{ path: 'Game/a.txt', data: text }] });
  const a8 = ue.readPak(writeTmp('v8a.pak', pak8a));
  assert.strictEqual(a8.versionLabel, '8A');
  assert.ok(a8.isV8A);
  assert.ok(a8.readEntry('Game/a.txt').equals(text), 'v8A round-trip');
  a8.close();

  const pak8b = buildPak({ version: 8, isV8A: false, slots: 5, entries: [{ path: 'Game/b.txt', data: text, compress: 'zlib' }] });
  const a8b = ue.readPak(writeTmp('v8b.pak', pak8b));
  assert.strictEqual(a8b.versionLabel, '8B');
  assert.ok(!a8b.isV8A);
  assert.ok(a8b.readEntry('Game/b.txt').equals(text), 'v8B zlib round-trip');
  a8b.close();
}

// --- 5. v11 (новый индекс: FDI + encoded-записи): round-trip ------------------
{
  const text = Buffer.from('v11 IoStore-era pak', 'utf8');
  const big = Buffer.alloc(200000, 7);
  const pak = buildPak({
    version: 11,
    mountPoint: '../../../',
    entries: [
      { path: 'Game/Content/Localization/Game/Game.locres', data: text },
      { path: 'Game/Content/Movies/intro.bin', data: big, compress: 'zlib' }
    ]
  });
  const arch = ue.readPak(writeTmp('v11.pak', pak));
  assert.strictEqual(arch.version, 11);
  assert.strictEqual(arch.entries.length, 2);
  const loc = arch.get('Game/Content/Localization/Game/Game.locres');
  assert.ok(loc, 'запись из FDI найдена по пути DirName+FileName');
  assert.ok(arch.readEntry('Game/Content/Localization/Game/Game.locres').equals(text));
  const mov = arch.get('Game/Content/Movies/intro.bin');
  assert.ok(mov && mov.compression === 'Zlib');
  assert.ok(arch.readEntry('Game/Content/Movies/intro.bin').equals(big), 'v11 zlib round-trip (200KB)');
  // регистронезависимый поиск
  assert.ok(arch.get('game/content/localization/game/game.locres'), 'case-insensitive get');
  arch.close();
}

// --- 6. v10 (тот же формат индекса, что v11) ----------------------------------
{
  const text = Buffer.from('v10 pak', 'utf8');
  const pak = buildPak({ version: 10, entries: [{ path: 'Game/a.txt', data: text }] });
  const arch = ue.readPak(writeTmp('v10.pak', pak));
  assert.strictEqual(arch.version, 10);
  assert.ok(arch.readEntry('Game/a.txt').equals(text));
  arch.close();
}

// --- 7. ошибки: зашифрованный индекс, битая магия, нет записи -----------------
{
  const text = Buffer.from('encrypted idx', 'utf8');
  const pak = buildPak({ version: 11, encryptedIndex: true, entries: [{ path: 'Game/a.txt', data: text }] });
  const p = writeTmp('v11-encidx.pak', pak);
  // проверяем, что футер действительно помечен
  assert.throws(() => ue.readPak(p), /зашифрован/, 'encrypted index => ошибка');

  const bad = buildPak({ version: 9, entries: [{ path: 'Game/a.txt', data: text }] });
  const badP = writeTmp('bad.pak', bad);
  // портим магию в футере: находим её байты обратным сканом от EOF
  const buf = fs.readFileSync(badP);
  let magicPos = -1;
  for (let i = buf.length - 4; i >= 0; i--) {
    if (buf[i] === 0xe1 && buf[i + 1] === 0x12 && buf[i + 2] === 0x6f && buf[i + 3] === 0x5a) { magicPos = i; break; }
  }
  assert.ok(magicPos >= 0, 'магия найдена в синтетическом паке');
  buf[magicPos] = 0x00;
  fs.writeFileSync(badP, buf);
  assert.throws(() => ue.readPak(badP), /магия/, 'битая магия => ошибка');

  const arch = ue.readPak(writeTmp('v9b.pak', buildPak({ version: 9, entries: [{ path: 'Game/a.txt', data: text }] })));
  assert.throws(() => arch.readEntry('Game/nope.txt'), /не найдена/);
  arch.close();
}

// --- 8. detectUnreal: вложенные раскладки + IoStore-маркеры -------------------
{
  // (а) классическая: <Game>/<Project>/Content/Paks (как Waifu Dreams City)
  const gameA = path.join(tmp, 'gameA');
  fs.mkdirSync(path.join(gameA, 'MyProject', 'Content', 'Paks'), { recursive: true });
  fs.writeFileSync(path.join(gameA, 'Game.exe'), 'MZ');
  fs.writeFileSync(path.join(gameA, 'MyProject', 'Content', 'Paks', 'pakchunk0-Windows.pak'), 'x');
  fs.writeFileSync(path.join(gameA, 'MyProject', 'Content', 'Paks', 'global.utoc'), 'x');
  fs.writeFileSync(path.join(gameA, 'MyProject', 'Content', 'Paks', 'global.ucas'), 'x');
  const detA = ue.detectUnreal(path.join(gameA, 'Game.exe'));
  assert.ok(detA && detA.isUnreal, 'детект по Content/Paks');
  assert.ok(detA.paksDir.endsWith(path.join('MyProject', 'Content', 'Paks')));
  assert.strictEqual(detA.paks.length, 1);
  assert.ok(detA.ioStore, 'utoc/ucas => ioStore=true');

  // (б) exe в Binaries/Win64 (blueprint-only): пэки выше по дереву
  const gameB = path.join(tmp, 'gameB');
  fs.mkdirSync(path.join(gameB, 'Proj', 'Content', 'Paks'), { recursive: true });
  fs.mkdirSync(path.join(gameB, 'Proj', 'Binaries', 'Win64'), { recursive: true });
  fs.writeFileSync(path.join(gameB, 'Proj', 'Binaries', 'Win64', 'Game.exe'), 'MZ');
  fs.writeFileSync(path.join(gameB, 'Proj', 'Content', 'Paks', 'Game-WindowsNoEditor.pak'), 'x');
  const detB = ue.detectUnreal(path.join(gameB, 'Proj', 'Binaries', 'Win64', 'Game.exe'));
  assert.ok(detB && detB.isUnreal, 'детект через предка (Binaries/Win64)');

  // (в) не-Unreal каталог => null
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain, { recursive: true });
  fs.writeFileSync(path.join(plain, 'Game.exe'), 'MZ');
  assert.strictEqual(ue.detectUnreal(path.join(plain, 'Game.exe')), null);
  assert.strictEqual(ue.detectUnreal(null), null);
}

// --- 9. scanUnrealLibrary: фильтр inventory + проверка диска -------------------
{
  const gameDir = path.join(tmp, 'scanGame');
  fs.mkdirSync(path.join(gameDir, 'Proj', 'Content', 'Paks'), { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'Game.exe'), 'MZ');
  fs.writeFileSync(path.join(gameDir, 'Proj', 'Content', 'Paks', 'Game-Windows.pak'), 'x');
  const inv = path.join(tmp, 'inventory.json');
  fs.writeFileSync(inv, JSON.stringify([
    { name: 'UEGame', path: gameDir, engine: 'unreal', exes: ['Game.exe'] },
    { name: 'UnityGame', path: gameDir, engine: 'unity_mono', exes: ['Game.exe'] },
    { name: 'MissingUE', path: path.join(tmp, 'nope'), engine: 'unreal', exes: ['Game.exe'] }
  ]));
  const rows = ue.scanUnrealLibrary(inv);
  assert.strictEqual(rows.length, 2, 'только unreal-записи');
  const ok = rows.find((r) => r.name === 'UEGame');
  assert.ok(ok && ok.unreal && ok.paksDir, 'paksDir найден');
  const miss = rows.find((r) => r.name === 'MissingUE');
  assert.ok(miss && !miss.unreal, 'нет каталога => unreal=null');
}

// --- 10. CLI smoke: list/detect через spawn -----------------------------------
{
  const text = Buffer.from('cli smoke', 'utf8');
  const p = writeTmp('cli.pak', buildPak({ version: 9, entries: [{ path: 'Game/a.txt', data: text }] }));
  const r = spawnSync(process.execPath, [path.join(OT, 'server', 'ue.js'), 'list', p], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'CLI list exit 0: ' + (r.stderr || ''));
  assert.ok(/pak v9/.test(r.stdout), 'CLI печатает версию');
  assert.ok(/Game\/a\.txt/.test(r.stdout), 'CLI печатает запись');
  const r2 = spawnSync(process.execPath, [path.join(OT, 'server', 'ue.js'), 'get', p, 'Game/a.txt'], { encoding: 'utf8' });
  assert.strictEqual(r2.status, 0);
  assert.strictEqual(r2.stdout, text.toString('utf8'), 'CLI get отдаёт байты');
}

console.log('ue.test.js: OK');
