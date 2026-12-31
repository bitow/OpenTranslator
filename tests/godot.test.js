'use strict';
// Тест ридера .pck (server/godot.js): синтетический пак v2 собирается вручную
// по спеке (godot PR #105757): заголовок 'GDPC' + version + engine + flags +
// fileBase + reserved, затем каталог (count + записи), затем данные.
// Параллельно проверяются v3 (каталог в конце, dirOffset) и embedded-трейлер.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const godot = require('../server/godot');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-godot-'));

// --- сборка синтетического pck v2 -------------------------------------------
// items: [{ path, data }] — данные лежат после каталога, выровненные по 16.
function buildPckV2(items, opts) {
  opts = opts || {};
  const ALIGN = 16; // выравнивание данных (у Godot по умолчанию 32; для теста хватает 16)
  const pad4 = (n) => (4 - (n % 4)) % 4; // паддинг имени до кратности 4 (Godot: _get_pad(4, len))
  const padA = (n) => (ALIGN - (n % ALIGN)) % ALIGN; // выравнивание данных
  // Каталог считаем дважды: сначала длина (для fileBase), потом байты.
  const dirLen = (files) => {
    let len = 4; // fileCount
    for (const f of files) {
      const name = Buffer.from(f.path, 'utf8');
      len += 4 + name.length + pad4(name.length) + 8 + 8 + 16 + 4;
    }
    return len;
  };
  const headerLen = 96; // GDPC(4)+ver(4)+engine(12)+flags(4)+fileBase(8)+reserved(64)
  let fileBase = headerLen + dirLen(items);
  fileBase += padA(fileBase); // данные выравниваем
  const flags = opts.flags || 0;
  const head = Buffer.alloc(headerLen);
  head.write('GDPC', 0, 'ascii');
  head.writeUInt32LE(2, 4);                       // версия формата = 2
  head.writeUInt32LE(4, 8); head.writeUInt32LE(3, 12); head.writeUInt32LE(0, 16); // engine 4.3.0
  head.writeUInt32LE(flags, 20);                  // flags
  head.writeBigUInt64LE(BigInt(fileBase), 24);    // fileBase
  // reserved (64 байта после fileBase) уже нули
  const dirParts = [Buffer.alloc(4)];
  dirParts[0].writeUInt32LE(items.length, 0);
  let off = 0;
  const offsets = [];
  for (const it of items) {
    const name = Buffer.from(it.path, 'utf8');
    // Godot-стиль (pck_packer.cpp): nameLen ВКЛЮЧАЕТ паддинг — store_32(string_len + pad)
    const nm = Buffer.alloc(name.length + pad4(name.length));
    name.copy(nm);
    const data = it.data;
    const rec = Buffer.alloc(4 + nm.length + 8 + 8 + 16 + 4);
    let p = 0;
    rec.writeUInt32LE(nm.length, p); p += 4;
    nm.copy(rec, p); p += nm.length;
    rec.writeBigUInt64LE(BigInt(off), p); p += 8;
    rec.writeBigUInt64LE(BigInt(data.length), p); p += 8;
    crypto.createHash('md5').update(data).digest().copy(rec, p); p += 16;
    rec.writeUInt32LE(it.fileFlags || 0, p); p += 4;
    dirParts.push(rec);
    offsets.push(off);
    off += data.length + padA(data.length);
  }
  const dir = Buffer.concat(dirParts);
  // Данные лежат по offset'ам из каталога (offset'ы — от fileBase).
  const out = [head, dir];
  const total = fileBase + Math.max(...items.map((it, i) => offsets[i] + it.data.length));
  const body = Buffer.alloc(total - fileBase);
  items.forEach((it, i) => { it.data.copy(body, offsets[i]); });
  out.push(Buffer.alloc(fileBase - headerLen - dir.length)); // reserved-падинг до fileBase
  out.push(body);
  return Buffer.concat(out);
}

// --- тесты --------------------------------------------------------------------
{
  // Синтетический пак v2: два файла, один с длинным именем (проверка pad4).
  const text = Buffer.from('привет, мир', 'utf8');
  const bin = Buffer.from([1, 2, 3, 250, 255]);
  const pck = buildPckV2([
    { path: 'scenes/main.tscn', data: text },
    { path: 'scripts/длинное_имя_файла.gdc', data: bin }
  ]);
  const f = path.join(tmp, 'game.pck');
  fs.writeFileSync(f, pck);

  const p = godot.openPck(f);
  assert.strictEqual(p.version, 2, 'версия пака v2');
  assert.strictEqual(p.engine, '4.3.0', 'engine из заголовка');
  assert.deepStrictEqual(p.names(), ['scenes/main.tscn', 'scripts/длинное_имя_файла.gdc'], 'список путей');
  assert.ok(p.has('scenes/main.tscn'), 'has() по полному пути');
  assert.ok(p.has('main.tscn'), 'has() по basename');
  assert.ok(p.read('scenes/main.tscn').equals(text), 'read() по полному пути');
  assert.ok(p.read('длинное_имя_файла.gdc').equals(bin), 'read() utf8-имя + pad4');
  assert.strictEqual(p.read('нет-такого'), null, 'read() неизвестного => null');

  // list(): метаданные
  const list = p.list();
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list[0].size, text.length, 'size из каталога');
  assert.strictEqual(list[0].md5, crypto.createHash('md5').update(text).digest('hex'), 'md5 совпадает');

  // extractAll(): структура каталогов восстанавливается
  const dst = path.join(tmp, 'extracted');
  const n = p.extractAll(dst);
  assert.strictEqual(n, 2, 'извлечено 2 файла');
  assert.ok(fs.readFileSync(path.join(dst, 'scenes', 'main.tscn')).equals(text), 'extracted content');
  assert.ok(fs.existsSync(path.join(dst, 'scripts', 'длинное_имя_файла.gdc')), 'вложенный каталог создан');

  // Ошибки: не тот magic / чужая версия / короткий буфер
  assert.throws(() => godot.openPck(Buffer.from('XGPC' + 'x'.repeat(200))), /bad magic/, 'bad magic');
  assert.throws(() => godot.openPck(Buffer.from('GDPC' + 'x'.repeat(200))), /неподдерживаемая версия/, 'version > 4');
  assert.throws(() => godot.openPck(Buffer.alloc(50)), /bad magic/, 'короткий нулевой буфер');
}

{
  // v3: каталог в конце файла (dirOffset), данные между заголовком и каталогом.
  const data = Buffer.from('godot 4.5+ pck', 'utf8');
  const ALIGN = 16;
  const pad4 = (n) => (ALIGN - (n % ALIGN)) % ALIGN;
  const headerLen = 104; // +dirOffset(8) против v2
  const name = Buffer.from('a/b.txt', 'utf8');
  const nm = Buffer.alloc(name.length + pad4(name.length));
  name.copy(nm);
  const rec = Buffer.concat([
    (() => { const b = Buffer.alloc(4); b.writeUInt32LE(nm.length, 0); return b; })(),
    nm,
    (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(0), 0); return b; })(), // offset от fileBase
    (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(data.length), 0); return b; })(),
    crypto.createHash('md5').update(data).digest(),
    (() => { const b = Buffer.alloc(4); b.writeUInt32LE(0, 0); return b; })() // fileFlags
  ]);
  // fileBase — база offset'ов; данные кладём сразу за заголовком, align по 16.
  const fb = ALIGN * Math.ceil((headerLen + 8) / ALIGN);
  const dirAt = fb + data.length + pad4(data.length);
  const head = Buffer.alloc(headerLen);
  head.write('GDPC', 0, 'ascii');
  head.writeUInt32LE(3, 4);
  head.writeUInt32LE(4, 8); head.writeUInt32LE(5, 12); head.writeUInt32LE(0, 16);
  head.writeUInt32LE(godot.PACK_REL_FILEBASE, 20); // flags: REL_FILEBASE
  head.writeBigUInt64LE(BigInt(fb), 24);           // fileBase
  head.writeBigUInt64LE(BigInt(dirAt), 32);        // dirOffset (от начала пака)
  const body = Buffer.alloc(dirAt - headerLen);
  data.copy(body, fb - headerLen);
  const dir = Buffer.concat([
    (() => { const b = Buffer.alloc(4); b.writeUInt32LE(1, 0); return b; })(),
    rec
  ]);
  const pck = Buffer.concat([head.slice(0, headerLen), body, dir]);
  const p = godot.openPck(pck);
  assert.strictEqual(p.version, 3, 'v3 читается');
  assert.strictEqual(p.dirOffset, dirAt, 'dirOffset из заголовка');
  assert.deepStrictEqual(p.names(), ['a/b.txt'], 'v3: каталог в конце найден');
  assert.ok(p.read('a/b.txt').equals(data), 'v3: read() через REL_FILEBASE');
}

{
  // Embedded-трейлер: пак в конце exe = [pck][u64 size]['GDPC'].
  // Вложенный пак пишется с REL_FILEBASE (fileBase относительно начала пака) —
  // так делает Godot при экспорте в exe; читатель добавляет packStart.
  const text = Buffer.from('embedded payload', 'utf8');
  const pck = buildPckV2([{ path: 'res.txt', data: text }], { flags: godot.PACK_REL_FILEBASE });
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(pck.length), 0);
  const trailer = Buffer.concat([size, Buffer.from('GDPC', 'ascii')]);
  const exe = Buffer.concat([Buffer.from('MZfake-header'), pck, trailer]);
  const start = godot.findEmbeddedPck(exe);
  assert.ok(start >= 0, 'embedded найден');
  assert.ok(exe.slice(start, start + 4).equals(Buffer.from('GDPC', 'ascii')), 'начало пака = GDPC');
  const p = godot.openPck(exe, { packStart: start });
  assert.ok(p.read('res.txt').equals(text), 'read() из embedded');
  // Не-pck хвост => -1
  assert.strictEqual(godot.findEmbeddedPck(Buffer.from('no pck here at all')), -1, 'без трейлера => -1');
}

{
  // Детект: каталог с exe + .pck рядом (sidecar) и с embedded-трейлером.
  const gdir = path.join(tmp, 'gamedir');
  fs.mkdirSync(gdir, { recursive: true });
  fs.writeFileSync(path.join(gdir, 'Game.exe'), 'MZ' + 'x'.repeat(100));
  const pck = buildPckV2([{ path: 'a.txt', data: Buffer.from('data') }]);
  fs.writeFileSync(path.join(gdir, 'Game.pck'), pck);
  const det = godot.detectGodotGame(gdir);
  assert.ok(det && det.isGodot, 'sidecar-детект');
  assert.strictEqual(det.mode, 'sidecar', 'mode=sidecar');
  assert.deepStrictEqual(det.pcks, ['Game.pck'], 'список .pck');
  assert.strictEqual(godot.findGamePck(gdir, 'Game.exe'), path.join(gdir, 'Game.pck'), 'findGamePck по имени exe');

  // Вложенный пак в exe, .pck рядом нет.
  const edir = path.join(tmp, 'embeddedir');
  fs.mkdirSync(edir, { recursive: true });
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(pck.length), 0);
  fs.writeFileSync(path.join(edir, 'Emb.exe'),
    Buffer.concat([Buffer.from('MZheader'), pck, size, Buffer.from('GDPC', 'ascii')]));
  const det2 = godot.detectGodotGame(edir);
  assert.ok(det2 && det2.isGodot && det2.mode === 'embedded', 'embedded-детект');
  assert.strictEqual(godot.findGamePck(edir, 'Emb.exe'), null, 'без .pck рядом => null');

  // Не godot: только exe без пака и без трейлера.
  const ndir = path.join(tmp, 'nodir');
  fs.mkdirSync(ndir, { recursive:true });
  fs.writeFileSync(path.join(ndir, 'Game.exe'), 'MZplain');
  assert.strictEqual(godot.detectGodotGame(ndir).isGodot, false, 'exe без пака => не godot');
  // Пустой каталог => null
  assert.strictEqual(godot.detectGodotGame(path.join(tmp, 'empty-missing')), null, 'нет каталога => null');
}

{
  // scanGodotLibrary: инвентарь с godot-записями (path с бэкслэшами как в inventory.json).
  const inv = path.join(tmp, 'inventory.json');
  const gdir = path.join(tmp, 'lib', 'godot-game').replace(/\\/g, '/');
  fs.mkdirSync(path.join(tmp, 'lib', 'godot-game'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'lib', 'godot-game', 'Game.exe'), 'MZ');
  fs.writeFileSync(path.join(tmp, 'lib', 'godot-game', 'Game.pck'),
    buildPckV2([{ path: 'x.txt', data: Buffer.from('x') }]));
  const items = [
    { name: 'GodotGame', path: gdir.replace(/\//g, '\\'), exes: ['Game.exe'], engine: 'godot' },
    { name: 'NotGodot', path: 'C:/Games/other', exes: ['Other.exe'], engine: 'renpy' },
    { name: 'GodotMissing', path: (tmp + '/lib/missing').replace(/\\/g, '/'), exes: ['M.exe'], engine: 'godot' }
  ];
  fs.writeFileSync(inv, JSON.stringify(items));
  const rows = godot.scanGodotLibrary(inv);
  assert.strictEqual(rows.length, 2, 'только godot-записи');
  const found = rows.find(r => r.name === 'GodotGame');
  assert.ok(found && found.pckFound, 'pck найден');
  assert.ok(found.pck.endsWith('Game.pck'), 'путь к .pck');
  const missing = rows.find(r => r.name === 'GodotMissing');
  assert.ok(missing && !missing.pckFound, 'нет пака => pckFound=false');
}

{
  // Флаги: зашифрованный каталог => ошибка; fileFlags REMOVAL => read()=null.
  const text = Buffer.from('secret', 'utf8');
  const pck = buildPckV2([{ path: 'a.txt', data: text }], { flags: godot.PACK_DIR_ENCRYPTED });
  assert.throws(() => godot.openPck(pck), /зашифрован/, 'encrypted dir => ошибка');

  const pck2 = buildPckV2([
    { path: 'keep.txt', data: text },
    { path: 'removed.txt', data: text, fileFlags: godot.FILE_REMOVAL }
  ]);
  const p2 = godot.openPck(pck2);
  assert.ok(p2.read('keep.txt').equals(text), 'обычный файл читается');
  assert.strictEqual(p2.read('removed.txt'), null, 'REMOVAL => null');
  assert.ok(p2.list()[1].removed, 'list(): removed=true');
}

console.log('godot.test.js: OK');
