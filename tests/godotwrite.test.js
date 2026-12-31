'use strict';
// Тесты writer'а .pck (server/godotwrite.js): round-trip через openPck,
// корректность заголовки v2/v1, padding имён, repackPck (overlay шва A),
// сборка из дерева файлов. Параллельно с tests/godot.test.js (ридер).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const gw = require('../server/godotwrite');
const godot = require('../server/godot');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-godotwrite-'));

// --- round-trip v2 через openPck ---------------------------------------------
{
  const text = Buffer.from('привет, мир', 'utf8');
  const bin = Buffer.from([1, 2, 3, 250, 255]);
  const entries = [
    { path: 'scenes/main.tscn', data: text },
    { path: 'scripts/длинное_имя_файла.gdc', data: bin }, // utf8-имя + pad4
    { path: 'project.binary', data: Buffer.from('BINARYCFG\u0000data') },
  ];
  const buf = gw.buildPckV2(entries, { engine: [4, 1, 4], version: 2 });
  const f = path.join(tmp, 'rt2.pck');
  fs.writeFileSync(f, buf);

  // Заголовок v2: magic, version, engine, flags, fileBase.
  assert.strictEqual(buf.slice(0, 4).toString('ascii'), 'GDPC', 'magic GDPC');
  assert.strictEqual(buf.readUInt32LE(4), 2, 'version=2');
  assert.deepStrictEqual([buf.readUInt32LE(8), buf.readUInt32LE(12), buf.readUInt32LE(16)], [4, 1, 4], 'engine в заголовке');
  assert.strictEqual(buf.readUInt32LE(20), 0, 'flags=0');
  const fileBase = Number(buf.readBigUInt64LE(24));
  assert.ok(fileBase > 96 && fileBase % 32 === 0, 'fileBase выровнен (>96, кратно 32)');

  const pk = godot.openPck(f);
  assert.strictEqual(pk.version, 2, 'openPck видит v2');
  assert.strictEqual(pk.engine, '4.1.4', 'engine из заголовка');
  assert.deepStrictEqual(pk.names(), ['scenes/main.tscn', 'scripts/длинное_имя_файла.gdc', 'project.binary'], 'список путей (порядок сохранён)');
  assert.ok(pk.read('scenes/main.tscn').equals(text), 'read() по полному пути');
  assert.ok(pk.read('длинное_имя_файла.gdc').equals(bin), 'read() utf8-имя + pad4');
  assert.ok(pk.has('project.binary'), 'has() по пути');
  assert.ok(pk.has('main.tscn'), 'has() по basename');

  // list(): md5/size совпадают с содержимым.
  const list = pk.list();
  assert.strictEqual(list.length, 3);
  assert.strictEqual(list[0].size, text.length, 'size');
  assert.strictEqual(list[0].md5, crypto.createHash('md5').update(text).digest('hex'), 'md5 совпадает');

  // extractAll(): структура каталогов восстанавливается.
  const dst = path.join(tmp, 'ext2');
  assert.strictEqual(pk.extractAll(dst), 3, 'извлечено 3 файла');
  assert.ok(fs.readFileSync(path.join(dst, 'scenes', 'main.tscn')).equals(text), 'extracted content');
  assert.ok(fs.existsSync(path.join(dst, 'scripts', 'длинное_имя_файла.gdc')), 'вложенный каталог');
}

// --- round-trip v1 (Godot 3.x): абсолютные offset'ы, без fileFlags -----------
{
  const text = Buffer.from('godot 3.x pck', 'utf8');
  const entries = [
    { path: 'a.txt', data: text },
    { path: 'sub/b.bin', data: Buffer.from([9, 8, 7]) },
  ];
  const buf = gw.buildPck(entries, { engine: [3, 5, 1], version: 1 });
  const f = path.join(tmp, 'rt1.pck');
  fs.writeFileSync(f, buf);

  // Заголовок v1: 84 байта, без flags/fileBase (offset'ы абсолютные).
  assert.strictEqual(buf.readUInt32LE(4), 1, 'version=1');
  assert.strictEqual(buf.length >= 84, true, 'длина >= 84');

  const pk = godot.openPck(f);
  assert.strictEqual(pk.version, 1, 'openPck видит v1');
  assert.strictEqual(pk.engine, '3.5.1', 'engine v1');
  assert.deepStrictEqual(pk.names(), ['a.txt', 'sub/b.bin'], 'пути v1');
  assert.ok(pk.read('a.txt').equals(text), 'read() v1');
  assert.ok(pk.read('sub/b.bin').equals(Buffer.from([9, 8, 7])), 'read() v1 вложенный');
}

// --- padding имён до кратности 4 (nameLen включает pad) ----------------------
{
  // Имена разной длины (в т.ч. не кратные 4) — должны читаться без ошибок.
  const entries = [
    { path: 'a', data: Buffer.from('1') },
    { path: 'ab', data: Buffer.from('2') },
    { path: 'abc', data: Buffer.from('3') },
    { path: 'abcd', data: Buffer.from('4') },
    { path: 'я/файл.txt', data: Buffer.from('5') }, // utf8-имя в подкаталоге
  ];
  const buf = gw.buildPckV2(entries, { engine: [4, 2, 0] });
  const f = path.join(tmp, 'pad.pck');
  fs.writeFileSync(f, buf);
  const pk = godot.openPck(f);
  assert.strictEqual(pk.entries.length, 5, 'все 5 записей');
  for (let i = 0; i < entries.length; i++) {
    assert.ok(pk.read(entries[i].path).equals(entries[i].data), 'read после pad: ' + entries[i].path);
  }
}

// --- repackPck: полный репак с overlay (шов A) -------------------------------
{
  // Оригинал: buildPckV2 с несколькими файлами (включая project.binary).
  const orig = [
    { path: 'project.binary', data: Buffer.from('PROJECTBIN') },
    { path: 'InternalTranslations/ja.po', data: Buffer.from('msgid "x"\nmsgstr "яп"\n', 'utf8') },
    { path: 'data/keep.txt', data: Buffer.from('untouched') },
  ];
  const origBuf = gw.buildPckV2(orig, { engine: [4, 1, 4], version: 2 });
  const origFile = path.join(tmp, 'orig.pck');
  fs.writeFileSync(origFile, origBuf);

  // Overlay: переводим ja.po, добавляем новый файл.
  const overrides = {
    'internaltranslations/ja.po': Buffer.from('msgid "x"\nmsgstr "ru"\n', 'utf8'), // lower-key
    'assets/new.txt': Buffer.from('added'),
  };
  const patched = gw.repackPck(origFile, overrides, { alignment: 16 });
  const pf = path.join(tmp, 'patched.pck');
  fs.writeFileSync(pf, patched);

  const pk = godot.openPck(pf);
  // engine/version скопированы из оригинала (иначе Godot отвергнет).
  assert.strictEqual(pk.version, 2, 'repack version=2');
  assert.strictEqual(pk.engine, '4.1.4', 'repack engine скопирован');
  assert.ok(pk.has('project.binary'), 'project.binary на месте (нужен для --main-pack)');
  assert.ok(pk.read('project.binary').equals(Buffer.from('PROJECTBIN')), 'project.binary контент');
  // override применился (key регистронезависимый).
  assert.ok(pk.read('InternalTranslations/ja.po').toString().includes('msgstr "ru"'), 'override ja.po применён');
  // нетронутый файл сохранён.
  assert.ok(pk.read('data/keep.txt').equals(Buffer.from('untouched')), 'keep.txt без изменений');
  // новый файл из overrides добавлен.
  assert.ok(pk.read('assets/new.txt').equals(Buffer.from('added')), 'новый файл добавлен');
  // всего: 3 оригинальных + 1 новый = 4.
  assert.strictEqual(pk.entries.length, 4, 'count 3 orig + 1 new');
}

// --- repackPck читает Buffer-оригинал (не только путь) -----------------------
{
  const origBuf = gw.buildPckV2([{ path: 'a.txt', data: Buffer.from('old') }], { engine: [4, 3, 0] });
  const patched = gw.repackPck(origBuf, { 'a.txt': Buffer.from('new') });
  const f = path.join(tmp, 'bufrep.pck');
  fs.writeFileSync(f, patched);
  const pk = godot.openPck(f);
  assert.strictEqual(pk.engine, '4.3.0', 'engine из Buffer-оригинала');
  assert.ok(pk.read('a.txt').equals(Buffer.from('new')), 'overlay из Buffer');
}

// --- collectTree + writePckFromTree (из дерева файлов) -----------------------
{
  const tree = path.join(tmp, 'tree');
  fs.mkdirSync(path.join(tree, 'scenes'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'assets', 'японский'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'project.binary'), 'PBIN');
  fs.writeFileSync(path.join(tree, 'scenes', 'main.tscn'), '[gd_scene]');
  fs.writeFileSync(path.join(tree, 'assets', 'японский', 'текст.txt'), 'こんにちは');
  // лишний файл, который пропускаем через skips.
  fs.writeFileSync(path.join(tree, 'skipme.tmp'), 'x');

  const out = path.join(tmp, 'fromtree.pck');
  gw.writePckFromTree(out, tree, { engine: [4, 2, 0], skips: ['.tmp'] });
  assert.ok(fs.existsSync(out), 'pck создан из дерева');
  const pk = godot.openPck(out);
  const names = pk.names();
  assert.ok(names.includes('project.binary'), 'project.binary в дереве');
  assert.ok(names.includes('scenes/main.tscn'), 'вложенный путь scenes/');
  assert.ok(names.includes('assets/японский/текст.txt'), 'utf8-путь в дереве');
  assert.ok(!names.some(n => n.endsWith('.tmp')), 'skips сработал (.tmp исключён)');
  assert.ok(pk.read('scenes/main.tscn').toString() === '[gd_scene]', 'контент из дерева');
  assert.ok(pk.read('assets/японский/текст.txt').toString() === 'こんにちは', 'utf8 контент из дерева');
}

// --- writePck из массива entries ---------------------------------------------
{
  const out = path.join(tmp, 'fromarr.pck');
  gw.writePck(out, [{ path: 'x/y.txt', data: Buffer.from('y') }], { engine: [4, 0, 0] });
  const pk = godot.openPck(out);
  assert.ok(pk.read('x/y.txt').equals(Buffer.from('y')), 'writePck из массива');
}

// --- normEntryPath: res:// и бэкслеши ----------------------------------------
{
  assert.strictEqual(gw.normEntryPath('res://a/b.txt'), 'a/b.txt', 'res:// снимается');
  assert.strictEqual(gw.normEntryPath('a\\b\\c.txt'), 'a/b/c.txt', 'бэкслеши -> слеши');
  assert.strictEqual(gw.normEntryPath('RES://x'), 'x', 'res:// регистронезависимо');
}

// --- empty / binary edge cases -----------------------------------------------
{
  // Пустой пак (0 файлов) — валиден, каталог с count=0.
  const empty = gw.buildPckV2([], { engine: [4, 1, 0] });
  const ef = path.join(tmp, 'empty.pck');
  fs.writeFileSync(ef, empty);
  const pk = godot.openPck(ef);
  assert.strictEqual(pk.entries.length, 0, 'пустой пак: 0 записей');
  assert.deepStrictEqual(pk.names(), [], 'пустой пак: нет имён');

  // Бинарные данные с нулями и высокими байтами — round-trip.
  const bin = Buffer.from([0, 255, 128, 0, 1, 254, 0, 0, 65, 66]);
  const b = gw.buildPckV2([{ path: 'bin.dat', data: bin }], { engine: [4, 1, 0] });
  const bf = path.join(tmp, 'bin.pck');
  fs.writeFileSync(bf, b);
  assert.ok(godot.openPck(bf).read('bin.dat').equals(bin), 'binary round-trip');
}

// --- большой файл (> alignment) ------------------------------------------------
{
  const big = crypto.randomBytes(200000); // случайные данные
  const buf = gw.buildPckV2([{ path: 'big.bin', data: big }], { engine: [4, 1, 0], alignment: 32 });
  const f = path.join(tmp, 'big.pck');
  fs.writeFileSync(f, buf);
  assert.ok(godot.openPck(f).read('big.bin').equals(big), 'большой файл round-trip');
}

// --- имя записи каталога имеет префикс res:// ( BOTH v1 и v2 ) ----------------
// Godot (PackedData) ищет res://project.binary и т.п.; без префикса игра
// падает с "Couldn't load project data at path". Проверка сырых байтов
// каталога: v2 — fileCount@96, nameLen@100, имя@104; v1 — fileCount@84.
{
  const entries = [{ path: 'project.binary', data: Buffer.from('X') }];
  const v2 = gw.buildPckV2(entries, { engine: [4, 1, 4], version: 2 });
  const nl2 = v2.readUInt32LE(100);
  const nm2 = v2.subarray(104, 104 + nl2).toString('utf8');
  assert.ok(nm2.startsWith('res://'), 'v2: имя записи с res:// префиксом, получено: ' + nm2);
  assert.ok(godot.openPck(v2).has('project.binary'), 'v2: round-trip после префикса');

  const v1 = gw.buildPck(entries, { engine: [3, 5, 2], version: 1 });
  const nl1 = v1.readUInt32LE(88);
  const nm1 = v1.subarray(92, 92 + nl1).toString('utf8');
  assert.ok(nm1.startsWith('res://'), 'v1: имя записи с res:// префиксом, получено: ' + nm1);
  assert.ok(godot.openPck(v1).has('project.binary'), 'v1: round-trip после префикса');
}

console.log('godotwrite.test.js: OK');