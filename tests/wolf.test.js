'use strict';
// Тесты Wolf RPG: детект по структуре каталога (фикстуры),
// примитивы DXArchive (заголовок, ключи, XOR) и скелет хука.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const wolf = require('../server/wolf');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-wolf-'));

// Вспомогатель: создать псевдо-wolf игру в фикстуре.
function mkWolf(dir, opts) {
  opts = opts || {};
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, opts.exe || 'Game.exe'), 'MZ-fake', 'utf8');
  fs.writeFileSync(path.join(dir, 'Game.ini'), '[Game]\r\nWidth=1280\r\n', 'utf8');
  if (opts.guruguru !== false) fs.writeFileSync(path.join(dir, 'GuruguruSMF4.dll'), 'fake-dll', 'utf8');
  if (opts.dataWolf) {
    // синтетический DX8-заголовок (64 байта) — для проверки, что файл есть
    const b = Buffer.alloc(64);
    b.writeUInt16LE(0x5844, 0);
    b.writeUInt16LE(8, 2);
    b.writeUInt32LE(1024, 4);
    b.writeBigUInt64LE(BigInt(64), 8);
    b.writeBigUInt64LE(BigInt(2048), 16);
    b.writeBigUInt64LE(BigInt(100), 24);
    b.writeBigUInt64LE(BigInt(200), 32);
    b.writeUInt32LE(932, 40);
    fs.writeFileSync(path.join(dir, 'Data.wolf'), b);
  }
  if (opts.dataDir) {
    fs.mkdirSync(path.join(dir, 'Data'), { recursive: true });
    for (const n of opts.dataDir) fs.writeFileSync(path.join(dir, 'Data', n), 'fake-wolf', 'utf8');
  }
  return dir;
}

// --- 1. Детект: единый Data.wolf ---
{
  const dir = mkWolf(path.join(tmp, 'g1'), { dataWolf: true });
  const r = wolf.detectWolf(dir);
  assert.ok(r, 'data-wolf игра обнаружена');
  assert.strictEqual(r.gameRoot, dir);
  assert.strictEqual(r.exe, 'Game.exe');
  assert.strictEqual(r.layout, 'data-wolf');
  assert.ok(r.guruguru, 'GuruguruSMF4.dll — маркер');
  assert.strictEqual(r.dataWolf, path.join(dir, 'Data.wolf'));
}

// --- 2. Детект: Data/*.wolf (по-категорийные архивы) ---
{
  const dir = mkWolf(path.join(tmp, 'g2'), { dataDir: ['BasicData.wolf', 'MapData.wolf', 'SystemFile.wolf'] });
  const r = wolf.detectWolf(dir);
  assert.ok(r, 'data-dir игра обнаружена');
  assert.strictEqual(r.layout, 'data-dir');
  assert.strictEqual(r.archives.length, 3, 'архивы перечислены');
  assert.ok(r.archives.every(a => a.endsWith('.wolf')));
}

// --- 3. Детект: вложенный каталог (nested-раскладка релиза) ---
{
  const parent = path.join(tmp, 'g3-release');
  const inner = mkWolf(path.join(parent, 'Inner Game'), { dataWolf: true });
  const r = wolf.detectWolf(parent);
  assert.ok(r, 'nested-игра обнаружена через подпапку');
  assert.strictEqual(r.gameRoot, inner);
  // и через путь к exe — тоже
  const r2 = wolf.detectWolf(path.join(inner, 'Game.exe'));
  assert.ok(r2 && r2.gameRoot === inner, 'детект от пути к exe');
}

// --- 4. Детект: WolfPro (GamePro.exe) ---
{
  const dir = mkWolf(path.join(tmp, 'g4'), { exe: 'GamePro.exe', dataDir: ['BasicData.wolf'] });
  const r = wolf.detectWolf(dir);
  assert.ok(r && r.exe === 'GamePro.exe', 'GamePro.exe — wolf-рантайм');
}

// --- 5. Негативы: не Wolf ---
{
  // RPG Maker MV: Game.exe + www/js/rpg_objects.js, без wolf-маркеров
  const mv = path.join(tmp, 'neg-mv');
  fs.mkdirSync(path.join(mv, 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(mv, 'Game.exe'), 'x', 'utf8');
  fs.writeFileSync(path.join(mv, 'www', 'js', 'rpg_objects.js'), '//', 'utf8');
  assert.strictEqual(wolf.detectWolf(mv), null, 'MV-игра не Wolf');
  // Ren'Py
  const rp = path.join(tmp, 'neg-renpy');
  fs.mkdirSync(path.join(rp, 'renpy'), { recursive: true });
  fs.writeFileSync(path.join(rp, 'Game.exe'), 'x', 'utf8');
  assert.strictEqual(wolf.detectWolf(rp), null, 'Ren\'Py не Wolf');
  // просто Game.exe
  const plain = path.join(tmp, 'neg-plain');
  fs.mkdirSync(plain, { recursive: true });
  fs.writeFileSync(path.join(plain, 'Game.exe'), 'x', 'utf8');
  assert.strictEqual(wolf.detectWolf(plain), null, 'голый exe не Wolf');
  // несуществующий путь
  assert.strictEqual(wolf.detectWolf(path.join(tmp, 'no-such')), null);
}

// --- 6. listWolfArchives ---
{
  const dir = mkWolf(path.join(tmp, 'g6'), { dataDir: ['BasicData.wolf', 'MapData.wolf'] });
  const list = wolf.listWolfArchives(dir);
  assert.strictEqual(list.length, 2);
  assert.ok(list.every(p => fs.existsSync(p)), 'пути абсолютные и валидные');
  assert.strictEqual(wolf.listWolfArchives(path.join(tmp, 'neg-plain')).length, 0, 'не-Wolf → пусто');
}

// --- 7. readWolfHeader: синтетический DX8-заголовок ---
{
  const b = Buffer.alloc(64);
  b.writeUInt16LE(0x5844, 0);          // "DX"
  b.writeUInt16LE(8, 2);               // version
  b.writeUInt32LE(4096, 4);            // headSize
  b.writeBigUInt64LE(BigInt(64), 8);   // dataStart
  b.writeBigUInt64LE(BigInt(8192), 16);// fnTable
  b.writeBigUInt64LE(BigInt(512), 24); // fileTable (rel)
  b.writeBigUInt64LE(BigInt(1024), 32);// dirTable (rel)
  b.writeUInt32LE(932, 40);            // codePage
  b.writeUInt32LE(0, 44);              // flags
  b[48] = 0x0c;                        // huffKB
  const h = wolf.readWolfHeader(b);
  assert.strictEqual(h.version, 8);
  assert.strictEqual(h.headSize, 4096);
  assert.strictEqual(h.dataStart, 64);
  assert.strictEqual(h.fnTable, 8192);
  assert.strictEqual(h.fileTable, 512);
  assert.strictEqual(h.dirTable, 1024);
  assert.strictEqual(h.codePage, 932);
  // не-DX буфер → исключение
  assert.throws(() => wolf.readWolfHeader(Buffer.from('XXXX' + '0'.repeat(60))), /DX/);
}

// --- 8. deriveWolfKey: известная пара (xentax) ---
{
  const k = wolf.deriveWolfKey('WLFRPrO!p(;s5((8P@((UFWlu$#5(=');
  assert.strictEqual(k.toString('hex').toUpperCase(), '56F06CA787CF0E', 'ключ v2.255+ (VER8)');
  assert.strictEqual(k.length, 7, 'ключ DXA_KEY_BYTES=7');
  // короткий ключ (<4 байт) допадает дефолтом — как в оригинале
  const k2 = wolf.deriveWolfKey('ab');
  assert.strictEqual(k2.length, 7);
}

// --- 9. xorWolf: round-trip + фаза позиции ---
{
  const key = wolf.WOLF_KEYS.raw_v220; // C705CA7D8DE3DEF1D90C85F4
  const data = Buffer.from('Wolf RPG Maker data-level seam', 'utf8');
  const enc = wolf.xorWolf(data, key, 0);
  assert.notStrictEqual(enc.equals(data), true, 'шифрование меняет байты');
  assert.ok(wolf.xorWolf(enc, key, 0).equals(data), 'round-trip XOR');
  // позиция сдвигает фазу: шифр с pos=1 != шифр с pos=0
  const enc1 = wolf.xorWolf(data, key, 1);
  assert.ok(!enc1.equals(enc), ' фаза позиции влияет');
  assert.ok(wolf.xorWolf(enc1, key, 1).equals(data), 'round-trip с позицией');
  // VER6-шифровка заголовка: magic "DX" после расшифровки raw-ключом
  const hdr = Buffer.alloc(64);
  hdr.writeUInt16LE(0x5844, 0);
  hdr.writeUInt16LE(6, 2); // VER6
  const encHdr = Buffer.alloc(64);
  for (let i = 0; i < 64; i++) encHdr[i] = hdr[i] ^ key[i % 12];
  const decHdr = wolf.xorWolf(encHdr, key, 0);
  assert.strictEqual(decHdr.readUInt16LE(0), 0x5844, 'магия "DX" восстанавливается');
  assert.strictEqual(decHdr.readUInt16LE(2), 6);
  // первый байт зашифрованного VER6-заголовка = 0x83 (как у DQM/Celianna)
  assert.strictEqual(encHdr[0], 0x83, 'первый байт совпадает с реальными архивами');
}

// --- 10. installWolfHook: рабочий каталог + маркер; не-Wolf → null ---
{
  const dir = mkWolf(path.join(tmp, 'g10'), { dataWolf: true });
  const otDir = path.join(tmp, 'ot10');
  fs.mkdirSync(otDir, { recursive: true });
  const exe = path.join(dir, 'Game.exe');
  const r = wolf.installWolfHook(exe, otDir);
  assert.ok(r, 'хук установлен для wolf-игры');
  assert.strictEqual(r.gameRoot, dir);
  const ws = path.join(dir, 'ot-tr', 'wolf');
  assert.ok(fs.existsSync(ws), 'рабочий каталог ot-tr/wolf/ создан');
  const marker = JSON.parse(fs.readFileSync(path.join(ws, 'ot_wolf.json'), 'utf8'));
  assert.strictEqual(marker.engine, 'wolf');
  assert.strictEqual(marker.exe, exe);
  assert.ok(marker.seam.includes('Data.wolf'), 'маркер документирует шов');
  assert.ok(Array.isArray(marker.archives));
  // не-Wolf → null, без Side effects
  const plain = path.join(tmp, 'neg-plain2');
  fs.mkdirSync(plain, { recursive: true });
  fs.writeFileSync(path.join(plain, 'Game.exe'), 'x', 'utf8');
  assert.strictEqual(wolf.installWolfHook(path.join(plain, 'Game.exe'), otDir), null);
  assert.ok(!fs.existsSync(path.join(plain, 'ot-tr')), 'у не-Wolf нет каталога');
  // повторный вызов идемпотентен
  const r2 = wolf.installWolfHook(exe, otDir);
  assert.ok(r2 && fs.existsSync(path.join(ws, 'ot_wolf.json')));
}

// --- 11. Детект от имени Ot_Game.exe (артефакт оригинала) ---
{
  const dir = mkWolf(path.join(tmp, 'g11'), { dataDir: ['BasicData.wolf'] });
  // оригинальный Ot кладёт рядом Ot_Game.exe — exe-путь может быть им
  fs.writeFileSync(path.join(dir, 'Ot_Game.exe'), 'MZ-fake', 'utf8');
  // detectWolf от каталога работает (Game.exe есть); от Ot_Game.exe —
  // dirname тот же, маркеры те же:
  const r = wolf.detectWolf(path.join(dir, 'Ot_Game.exe'));
  assert.ok(r && r.gameRoot === dir, 'детект от Ot_Game.exe');
}

console.log('wolf.test.js: ok');