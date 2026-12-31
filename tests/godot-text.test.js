'use strict';
// Тест текстовых ресурсов Godot (server/godottext.js) и швов доставки
// (server/godotseam.js + godotwrite: v3/v4 паки, in-place с .otbak).
// Фикстуры синтетические: .po/.tscn/.gd — текст; .gdc/.translation — бинарь
// собирается по формату Godot (GDSC+zstd; RSRC OptimizedTranslation).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const gt = require('../server/godottext');
const gw = require('../server/godotwrite');
const godot = require('../server/godot');
const godotseam = require('../server/godotseam');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-godottext-'));

// ------------------------------------------------------------ эвристики
assert.strictEqual(gt.looksLikeText('Hello there, traveler!'), true, 'фраза — текст');
assert.strictEqual(gt.looksLikeText('res://assets/x.po'), false, 'ресурсный путь — не текст');
assert.strictEqual(gt.looksLikeText('https://example.com/x'), false, 'URL — не текст');
assert.strictEqual(gt.looksLikeText('short'), false, 'короткое слово — не текст');
assert.strictEqual(gt.looksLikeText('Привет, мир!'), false, 'уже по-русски — не кандидат');
assert.strictEqual(gt.looksLikeText('言語'), true, 'японское с 2 знаков — кандидат');
assert.strictEqual(gt.looksLikeText('idioma'), false, 'латиница без пробела — не фраза');

// ------------------------------------------------------------ smaz
// "the"=1, " "=0, "e"=2 в обратном словаре smaz.
assert.strictEqual(gt.smazDecompress(Buffer.from([1, 0, 2])).toString('utf8'), 'the e', 'smaz: кодбук');
assert.strictEqual(gt.smazDecompress(Buffer.from([255, 1, 0x41, 0x42])).toString('utf8'), 'AB', 'smaz: verbatim-строка');
assert.strictEqual(gt.smazDecompress(Buffer.from([254, 0x51])).toString('utf8'), 'Q', 'smaz: verbatim-байт');

// ------------------------------------------------------------ PO
{
  const PO = ['msgid ""', 'msgstr ""', '"Language: ja\\n"', '',
    'msgid "start"', 'msgstr "はじめます、よろしくお願いします"', '',
    'msgid "end"', 'msgstr "短い"', ''].join('\n');
  const ex = gt.poExtract(Buffer.from(PO, 'utf8'));
  assert.strictEqual(ex.lang, 'ja', 'po: язык исходника ja');
  assert.strictEqual(ex.items.length, 2, 'po: 2 кандидата (2-знаковый ja тоже кандидат)');
  const out = gt.poApply(Buffer.from(PO, 'utf8'), [{ id: ex.items[0].id, text: 'Начинаем, спасибо' }]);
  assert.ok(out.toString('utf8').includes('msgstr "Начинаем, спасибо"'), 'po: msgstr заменён');
  assert.ok(out.toString('utf8').includes('msgstr "短い"'), 'po: соседняя запись не тронута');
  // не-ja .po (английский msgstr) — тоже переводимый ресурс
  const EN = 'msgid "k1"\nmsgstr "The alarm goes off. Seven in the morning."\n';
  const en = gt.poExtract(Buffer.from(EN, 'utf8'));
  assert.strictEqual(en.lang, 'en', 'po: английский исходник определён');
  assert.strictEqual(en.items.length, 1);
}

// ------------------------------------------------------------ TSCN
{
  const T = ['[gd_scene load_steps=2]', '', '[node name="Label" type="Label"]',
    'text = "End of the current update. Thanks for playing!"', 'tooltip_text = "Hint here for you"', ''].join('\n');
  const ex = gt.tscnExtract(Buffer.from(T, 'utf8'));
  assert.strictEqual(ex.items.length, 2, 'tscn: text + tooltip_text');
  const out = gt.tscnApply(Buffer.from(T, 'utf8'), [{ id: ex.items[0].id, text: 'Конец обновления. Спасибо за игру!' }]);
  const s = out.toString('utf8');
  assert.ok(s.includes('text = "Конец обновления. Спасибо за игру!"'), 'tscn: text заменён');
  assert.ok(s.includes('tooltip_text = "Hint here for you"'), 'tscn: прочее не тронуто');
  assert.ok(gt.tscnApply(Buffer.from(T, 'utf8'), [{ id: ex.items[0].id, text: 'a "b" c' }]).toString('utf8')
    .includes('text = "a \\"b\\" c"'), 'tscn: кавычки экранируются');
}

// ------------------------------------------------------------ GD (текстовый GDScript)
{
  const G = ['extends Node', '# комментарий "не трогать, пожалуйста"', 'func _ready():',
    '\tvar a = "Hello there, welcome to the game!"', "\tvar b = 'res://Code/Main.tscn'",
    '\tvar c = "short"', '\tvar d = "Use %s items"', '\tvar e = "Привет, это уже русский"', ''].join('\n');
  const ex = gt.gdExtract(Buffer.from(G, 'utf8'));
  assert.strictEqual(ex.items.length, 1, 'gd: только фраза (комментарии/пути/формат/русский отсеяны)');
  const out = gt.gdApply(Buffer.from(G, 'utf8'), [{ id: ex.items[0].id, text: 'Привет, добро пожаловать в игру!' }]);
  const s = out.toString('utf8');
  assert.ok(s.includes('var a = "Привет, добро пожаловать в игру!"'), 'gd: литерал заменён');
  assert.ok(s.includes("# комментарий \"не трогать, пожалуйста\""), 'gd: комментарий не тронут');
  assert.ok(s.includes("var b = 'res://Code/Main.tscn'"), 'gd: путь не тронут');
}

// ------------------------------------------------------------ GDC (GDSC + zstd)
// Собираем минимальный GDScriptTokenizerBuffer: 20-байт шапка + 0 идентификаторов
// + N вариантов-констант (marshall: header u32 тип, STRING=4 + u32 len + bytes + pad)
// + 0 строк/колонок + 0 токенов.
function marshString(s) {
  const b = Buffer.from(s, 'utf8');
  const pad = (4 - (b.length % 4)) % 4;
  const out = Buffer.alloc(8 + b.length + pad);
  out.writeUInt32LE(4, 0);            // Variant::STRING
  out.writeInt32LE(b.length, 4);
  b.copy(out, 8);
  return out;
}
function makeGdc(strings) {
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0, 0);            // identifiers
  head.writeUInt32LE(strings.length, 4);
  head.writeUInt32LE(0, 8);            // token_lines
  head.writeUInt32LE(0, 12);
  head.writeUInt32LE(0, 16);           // tokens
  const content = Buffer.concat([head].concat(strings.map(marshString)));
  const z = zlib.zstdCompressSync(content);
  const h = Buffer.alloc(12);
  h.write('GDSC', 0, 'latin1');
  h.writeUInt32LE(100, 4);
  h.writeUInt32LE(content.length, 8);
  return Buffer.concat([h, z]);
}
if (typeof zlib.zstdCompressSync !== 'function') {
  console.log('godot-text.test.js: GDC-тесты пропущены (в Node ' + process.version + ' нет zstd)');
} else {
  const gdc = makeGdc(['Hello, welcome to the bar! I will show you the ropes.', 'short', 'res://x.png']);
  const ex = gt.gdcExtract(gdc);
  assert.strictEqual(ex.lang, 'en', 'gdc: язык en');
  assert.strictEqual(ex.items.length, 1, 'gdc: найден 1 фразовый STRING-констант');
  const out = gt.gdcApply(gdc, [{ id: ex.items[0].id, text: 'Привет, добро пожаловать в бар!' }]);
  const ex2 = gt.gdcExtract(out);
  assert.strictEqual(ex2.items.length, 0, 'gdc: после перевода японских/латинских фраз не осталось');
  const g = gt.gdcDecompress(out);
  const strs = gt.gdcConstants(g.content).filter(c => c.str).map(c => g.content.slice(c.str.start, c.str.end).toString('utf8'));
  assert.ok(strs.includes('Привет, добро пожаловать в бар!'), 'gdc: строковая константа заменена');
  assert.ok(strs.includes('short') && strs.includes('res://x.png'), 'gdc: прочие константы целы');
  assert.strictEqual(g.version, 100, 'gdc: версия токенайзера сохранена');
}

// ------------------------------------------------------------ .translation (OptimizedTranslation, RSRC)
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; }
function rsrcStr(s) { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length + 1), b, Buffer.from([0])]); }
function makeTranslation(strings) {   // strings: массив переведённых msgstr
  const names = ['resource_local_to_scene', 'resource_name', 'locale', 'hash_table', 'bucket_table', 'strings'];
  // strings-blob: каждая строка как сырой utf-8 (comp == uncomp)
  const blob = Buffer.concat(strings.map(s => Buffer.from(s, 'utf8')));
  const offsets = [];
  let cur = 0;
  for (const s of strings) { offsets.push(cur); cur += Buffer.byteLength(s, 'utf8'); }
  // hash_table: 1 слот, если строк нет — 0xffffffff
  const hashTable = strings.length ? [0] : [0xffffffff];
  const bt = [];
  if (strings.length) {
    bt.push(strings.length, 1);                    // [size][func]
    for (let i = 0; i < strings.length; i++) {
      bt.push(0x1000 + i, offsets[i], Buffer.byteLength(strings[i], 'utf8'), Buffer.byteLength(strings[i], 'utf8'));
    }
  }
  const props = [
    ['resource_local_to_scene', concat([u32(2), u32(0)])],
    ['resource_name', concat([u32(5), rsrcStr('')])],
    ['locale', concat([u32(5), rsrcStr('x')])],
    ['hash_table', concat([u32(32), u32(hashTable.length), int32buf(hashTable)])],
    ['bucket_table', concat([u32(32), u32(bt.length), int32buf(bt)])],
    ['strings', concat([u32(31), u32(blob.length), blob, Buffer.alloc((4 - (blob.length % 4)) % 4)])]
  ];
  let body = Buffer.concat([rsrcStr('OptimizedTranslation'), u32(props.length),
    ...props.map(([n, v]) => concat([u32(names.indexOf(n)), v]))]);
  // шапка
  const head = concat([
    Buffer.from('RSRC', 'latin1'), u32(0), u32(0), u32(4), u32(7), u32(6),
    rsrcStr('OptimizedTranslation'), u64(0), u32(3 /* NAMED_IDS|UIDS */), u64(1),
    Buffer.alloc(11 * 4),
    u32(names.length), ...names.map(rsrcStr),
    u32(0),                       // ext resources
    u32(1), rsrcStr('local://x')  // int resources
  ]);
  const ofsFieldPos = head.length;          // позиция u64 offset ресурса
  const headWithOfs = concat([head, u64(0)]);
  const resOffset = headWithOfs.length;
  const res = concat([body, Buffer.from('RSRC', 'latin1')]);
  const buf = Buffer.from(concat([headWithOfs, res]));
  buf.writeBigUInt64LE(BigInt(resOffset), ofsFieldPos);
  return buf;
}
function concat(arr) { return Buffer.concat(arr); }
function int32buf(arr) { const b = Buffer.alloc(arr.length * 4); for (let i = 0; i < arr.length; i++) b.writeInt32LE(arr[i] | 0, i * 4); return b; }
{
  const tr = makeTranslation(['はじめます、よろしくお願いします', 'おわりです、またあした', 'plain latin']);
  const parsed = gt.optTranslationParse(tr);
  const ent = gt.optTranslationEntries(parsed);
  assert.strictEqual(ent.length, 3, 'translation: 3 записи словаря');
  assert.strictEqual(ent[0].text, 'はじめます、よろしくお願いします', 'translation: smaz/raw декод');
  const out = gt.optTranslationApply(tr, [{ id: ent[0].id, text: 'Начинаем, спасибо большое' }]);
  const ent2 = gt.optTranslationEntries(gt.optTranslationParse(out));
  assert.strictEqual(ent2.length, 3, 'translation: число записей сохранено');
  assert.strictEqual(ent2[0].text, 'Начинаем, спасибо большое', 'translation: строка заменена');
  assert.strictEqual(ent2[1].text, 'おわりです、またあした', 'translation: соседняя строка цела');
  // Кандидаты: ja-строки длиннее 2 знаков
  const cand = gt.extractCandidates('translation', tr);
  assert.strictEqual(cand.lang, 'ja', 'translation: язык ja');
  assert.ok(cand.items.length >= 2, 'translation: ja-кандидаты найдены');
}

// ------------------------------------------------------------ findTextEntry: приоритет форматов
{
  const pck = gw.buildPck([
    { path: 'project.binary', data: Buffer.from('PBIN') },
    { path: 'Code/Main.gd', data: Buffer.from('var a = "Hello there, welcome to the game!"\n') },
    { path: 'addons/dialogic/l10n/fr.po', data: Buffer.from('msgid "x"\nmsgstr "Bonjour tout le monde, ça va bien?"\n') }
  ], { engine: [4, 2, 0], version: 2 });
  const f = path.join(tmp, 'prio.pck');
  fs.writeFileSync(f, pck);
  const pk = godot.openPck(f);
  const found = gt.findTextEntry(pk);
  assert.ok(found, 'findTextEntry нашёл ресурс');
  // addons/* (чужие строки плагинов) идут ВТОРЫМ проходом: своя .gd важнее
  assert.strictEqual(found.kind, 'gd', 'findTextEntry: своя .gd приоритетнее addons-.po');
  assert.strictEqual(found.name, 'Code/Main.gd', 'найден свой ресурс');
  // свой .po — приоритетнее своей .gd (порядок видов: po → translation → tscn → gd → gdc → scn)
  const pckPo = gw.buildPck([
    { path: 'project.binary', data: Buffer.from('PBIN') },
    { path: 'Code/Main.gd', data: Buffer.from('var a = "Hello there, welcome to the game!"\n') },
    { path: 'assets/ui_en.po', data: Buffer.from('msgid "k"\nmsgstr "The alarm goes off. Seven in the morning."\n') }
  ], { engine: [4, 2, 0], version: 2 });
  const fPo = path.join(tmp, 'prio-po.pck');
  fs.writeFileSync(fPo, pckPo);
  assert.strictEqual(gt.findTextEntry(godot.openPck(fPo)).kind, 'po', 'findTextEntry: .po раньше .gd');
  // без addons-по — выигрывает .gd
  const pck2 = gw.buildPck([
    { path: 'project.binary', data: Buffer.from('PBIN') },
    { path: 'Code/Main.gd', data: Buffer.from('var a = "Hello there, welcome to the game!"\n') }
  ], { engine: [4, 2, 0], version: 2 });
  const f2 = path.join(tmp, 'prio2.pck');
  fs.writeFileSync(f2, pck2);
  const found2 = gt.findTextEntry(godot.openPck(f2));
  assert.strictEqual(found2.kind, 'gd', 'findTextEntry: .gd, когда .po нет');
  // пустой пак — null (verify-artifacts отдаст reason 'no-ja-po')
  const pck3 = gw.buildPck([{ path: 'project.binary', data: Buffer.from('PBIN') }], { engine: [4, 2, 2] });
  const f3 = path.join(tmp, 'prio3.pck');
  fs.writeFileSync(f3, pck3);
  assert.strictEqual(gt.findTextEntry(godot.openPck(f3)), null, 'findTextEntry: пусто → null');
}

// ------------------------------------------------------------ pck v3/v4 writer + in-place шов
{
  const entries = [
    { path: 'project.binary', data: Buffer.from('PROJECTBIN') },
    { path: 'assets/ja.po', data: Buffer.from('msgid "a"\nmsgstr "はじめます、よろしくお願いします"\n') },
    { path: 'data/keep.txt', data: Buffer.from('untouched') }
  ];
  const v4 = gw.buildPck(entries, { engine: [4, 7, 2], version: 4 });
  const f4 = path.join(tmp, 'v4.pck');
  fs.writeFileSync(f4, v4);
  const h = godot.parseHeader(v4, 0);
  assert.strictEqual(h.version, 4, 'v4: версия в заголовке');
  assert.strictEqual(h.flags & 2, 2, 'v4: PACK_REL_FILEBASE');
  assert.ok(h.fileBase === 112, 'v4: fileBase = 112 (align(104,16))');
  assert.ok(h.dirOffset > h.fileBase, 'v4: каталог в конце (dirOffset)');
  const pk4 = godot.openPck(f4);
  assert.strictEqual(pk4.entries.length, 3, 'v4: 3 записи');
  assert.ok(pk4.read('assets/ja.po').toString('utf8').includes('はじめます'), 'v4: чтение контента');
  // имена каталога без res:// (как pck_packer 4.4+)
  assert.ok(pk4.entries.every(e => !/^res:\/\//i.test(e.path)), 'v4: пути без res://');
  // repack v4 сохраняет версию и применяет overlay
  const re = gw.repackPck(v4, { 'assets/ja.po': Buffer.from('msgid "a"\nmsgstr "Начинаем"\n') });
  const rf = path.join(tmp, 'v4-re.pck');
  fs.writeFileSync(rf, re);
  const pk4b = godot.openPck(rf);
  assert.strictEqual(pk4b.version, 4, 'v4 repack: версия сохранена');
  assert.strictEqual(pk4b.engine, '4.7.2', 'v4 repack: engine сохранён');
  assert.ok(pk4b.read('assets/ja.po').toString('utf8').includes('Начинаем'), 'v4 repack: overlay применён');
  assert.ok(pk4b.read('data/keep.txt').equals(Buffer.from('untouched')), 'v4 repack: прочее цело');
}

// ------------------------------------------------------------ in-place шов + откат
{
  const dir = path.join(tmp, 'inplace-game');
  fs.mkdirSync(dir, { recursive: true });
  const pck = gw.buildPck([
    { path: 'project.binary', data: Buffer.from('PROJECTBIN') },
    { path: 'assets/ja.po', data: Buffer.from('msgid "a"\nmsgstr "はじめます、よろしくお願いします"\n') },
    { path: 'data/keep.txt', data: Buffer.from('untouched') }
  ], { engine: [4, 7, 2], version: 4 });
  const pckPath = path.join(dir, 'Game.pck');
  fs.writeFileSync(pckPath, pck);
  const newPo = Buffer.from('msgid "a"\nmsgstr "Начинаем, спасибо большое"\n');
  const r = gw.patchPckInPlace(pckPath, { 'assets/ja.po': newPo });
  assert.ok(fs.existsSync(pckPath + '.otbak'), 'in-place: бэкап .otbak создан');
  assert.ok(fs.readFileSync(pckPath + '.otbak').equals(pck), 'in-place: .otbak = оригинал');
  const patched = godot.openPck(pckPath);
  assert.strictEqual(patched.version, 4, 'in-place: версия пака сохранена');
  assert.ok(patched.read('assets/ja.po').equals(newPo), 'in-place: переведённый ресурс внутри пака');
  assert.ok(patched.read('data/keep.txt').equals(Buffer.from('untouched')), 'in-place: прочее цело');
  // идемпотентность: повторный вызов базируется на .otbak, не на пропатченном паке
  const r2 = gw.patchPckInPlace(pckPath, { 'assets/ja.po': newPo });
  assert.ok(godot.openPck(pckPath).read('assets/ja.po').equals(newPo), 'in-place: повтор идемпотентен');
  assert.strictEqual(r2.backup, r.backup);
  // откат
  assert.strictEqual(gw.restorePckInPlace(pckPath), true, 'in-place: restore вернул оригинал');
  assert.ok(fs.readFileSync(pckPath).equals(pck), 'in-place: байты пака восстановлены');
  assert.ok(!fs.existsSync(pckPath + '.otbak'), 'in-place: .otbak убран после отката');
  assert.strictEqual(gw.restorePckInPlace(pckPath), false, 'откат без .otbak — false');
}

// ------------------------------------------------------------ seam: выбор шва по бинарю
{
  // «Обычный» exe (без строки-запрета) → шов A (--main-pack).
  const dirA = path.join(tmp, 'seam-a');
  fs.mkdirSync(dirA, { recursive: true });
  fs.writeFileSync(path.join(dirA, 'Game.exe'), 'MZ fake godot');
  fs.writeFileSync(path.join(dirA, 'Game.pck'), gw.buildPck([
    { path: 'project.binary', data: Buffer.from('PROJECTBIN') },
    { path: 'ja.po', data: Buffer.from('msgid "a"\nmsgstr "はじめます、よろしくお願いします"\n') }
  ], { engine: [4, 1, 4], version: 2 }));
  const exeA = path.join(dirA, 'Game.exe');
  assert.strictEqual(godotseam.seamMode(exeA), 'inplace', 'seamMode: единый шов inplace (прямой запуск)');
  const instA = godotseam.install(exeA, { entry: 'ja.po', kind: 'po', lang: 'ja', data: Buffer.from('msgid "a"\nmsgstr "Начинаем"\n') });
  assert.strictEqual(instA.seam, 'inplace-pck', 'install: шов B (inplace)');
  assert.ok(fs.existsSync(path.join(dirA, 'ot-tr', 'inplace.bin')), 'install: ot-tr/inplace.bin создан');
  assert.ok(godot.openPck(path.join(dirA, 'Game.pck')).read('ja.po').toString('utf8').includes('Начинаем'), 'inplace: overlay в паке игры');
  assert.ok(fs.existsSync(path.join(dirA, 'ot-tr', 'inplace.json')), 'inplace: маркер inplace.json');
  assert.ok(!fs.existsSync(path.join(dirA, 'ot-tr', 'patch.pck')), 'inplace: patch.pck (шов A) не создаётся');

  // exe со строкой «compiled without support for path overrides» → шов B (in-place).
  const dirB = path.join(tmp, 'seam-b');
  fs.mkdirSync(dirB, { recursive: true });
  fs.writeFileSync(path.join(dirB, 'Game.exe'), 'MZ ... compiled without support for path overrides ...');
  const origB = gw.buildPck([
    { path: 'project.binary', data: Buffer.from('PROJECTBIN') },
    { path: 'ja.po', data: Buffer.from('msgid "a"\nmsgstr "はじめます、よろしくお願いします"\n') },
    { path: 'keep.txt', data: Buffer.from('untouched') }
  ], { engine: [4, 7, 0], version: 4 });
  fs.writeFileSync(path.join(dirB, 'Game.pck'), origB);
  const exeB = path.join(dirB, 'Game.exe');
  assert.strictEqual(godotseam.seamMode(exeB), 'inplace', 'seamMode: disable_path_overrides → inplace');
  const dataB = Buffer.from('msgid "a"\nmsgstr "Начинаем, спасибо большое"\n');
  const instB = godotseam.install(exeB, { entry: 'ja.po', kind: 'po', lang: 'ja', translated: 1, data: dataB });
  assert.strictEqual(instB.seam, 'inplace-pck', 'install: шов B');
  assert.ok(fs.existsSync(path.join(dirB, 'ot-tr', 'inplace.json')), 'шов B: маркер inplace.json');
  assert.ok(fs.existsSync(path.join(dirB, 'ot-tr', 'inplace.bin')), 'шов B: ресурс inplace.bin');
  assert.ok(fs.existsSync(path.join(dirB, 'Game.pck.otbak')), 'шов B: .otbak создан');
  assert.ok(godot.openPck(path.join(dirB, 'Game.pck')).read('ja.po').equals(dataB), 'шов B: пак переписан in-place');
  assert.ok(!fs.existsSync(path.join(dirB, 'ot-tr', 'patch.pck')), 'шов B: patch.pck не создаётся');
  // откат (как после restore) → applyInplace возвращает патч на место
  godotseam.restore(exeB);
  assert.ok(fs.readFileSync(path.join(dirB, 'Game.pck')).equals(origB), 'шов B: restore вернул оригинал');
  // восстановим маркер+bin (restore их удалил) и проверим re-apply при запуске
  fs.mkdirSync(path.join(dirB, 'ot-tr'), { recursive: true });
  fs.writeFileSync(path.join(dirB, 'ot-tr', 'inplace.bin'), dataB);
  fs.writeFileSync(path.join(dirB, 'ot-tr', 'inplace.json'), JSON.stringify({
    seam: 'inplace-pck', pck: 'Game.pck', backup: 'Game.pck.otbak', entry: 'ja.po', data: 'inplace.bin'
  }));
  assert.strictEqual(godotseam.applyInplace(exeB), true, 'applyInplace: переприменил шов B');
  assert.ok(godot.openPck(path.join(dirB, 'Game.pck')).read('ja.po').equals(dataB), 'applyInplace: ресурс заменён');
  assert.strictEqual(godotseam.applyInplace(exeB), true, 'applyInplace: идемпотентен');
  // launch.godotInplaceSeam (вызывается из resolveLaunchTarget) — тот же re-apply
  const launch = require('../server/launch');
  const dirC = path.join(tmp, 'seam-c');
  fs.mkdirSync(dirC, { recursive: true });
  fs.writeFileSync(path.join(dirC, 'Game.exe'), 'MZ no marker');
  assert.strictEqual(launch.godotInplaceSeam(path.join(dirC, 'Game.exe')), false, 'launch.godotInplaceSeam: без маркера — false');
  assert.strictEqual(launch.godotInplaceSeam(exeA), true, 'launch.godotInplaceSeam: маркер шва B есть — true');
  assert.strictEqual(launch.godotInplaceSeam(exeB), true, 'launch.godotInplaceSeam: маркер есть — патч на месте');
  assert.strictEqual(launch.godotMainPackArgs(exeB), '', 'godotMainPackArgs: бинарь с disable_path_overrides → пусто (шов B)');
}

console.log('godot-text.test.js: OK');
