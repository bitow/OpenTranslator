'use strict';
// Тесты  (6e): коллекции (аналог coll оригинала: collTypes,
// collReplaceDetails, collReplaceAnalysis).
//  1. Unit: slugify/валидация/parseText/serializeText, CRUD хранилища,
//     apply/analyze на TrsCache (оба типа: trs и replace).
//  2. HTTP: GET/POST/DELETE /api/collections, import/export, apply/analyze,
//     валидация (400/404).
//  3. Статика: UI-карточка «Коллекции» в index.html + app.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');
const { TrsCache } = require('../server/trs');
const coll = require('../server/collections');

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-coll-'));

// --- 1. unit: slugify / id / parseText / serializeText ---
assert.strictEqual(coll.slugify('Привет Мир'), 'privet-mir');
assert.strictEqual(coll.slugify('DemoGame: fix v2'), 'demogame-fix-v2');
assert.strictEqual(coll.slugify('!!!'), 'coll', 'пустой slug → coll');
assert.strictEqual(coll.slugify('Аня и ёж'), 'anya-i-ezh');
assert.strictEqual(coll.validId('my-coll_1'), true);
assert.strictEqual(coll.validId('../evil'), false);
assert.strictEqual(coll.validId('a/b'), false);
assert.strictEqual(coll.validId(''), false);
assert.strictEqual(coll.validId('кириллица'), false);

// parseText trs: 「оригинал<TAB>перевод[<TAB>тег]」 + ошибки
{
  const p = coll.parseText('trs', 'こんにちは\tПривет\n\n始める\tначинать\tглагол\n');
  assert.strictEqual(p.entries.length, 2);
  assert.deepStrictEqual(p.entries[0], { src: 'こんにちは', dst: 'Привет', tag: '' });
  assert.deepStrictEqual(p.entries[1], { src: '始める', dst: 'начинать', tag: 'глагол' });
  assert.throws(() => coll.parseText('trs', 'без таба'), /строка 1.*TAB/);
  assert.throws(() => coll.parseText('trs', '\tПривет'), /пустой оригинал/);
}

// parseText replace: «найти → заменить», стрелки -> и =>, regex /шаблон/флаги
{
  const p = coll.parseText('replace', 'начинать → стартовать\nfoo -> bar\nx => y\n/(\\d+)%/gi → $1 проц.');
  assert.strictEqual(p.rules.length, 4);
  assert.deepStrictEqual(p.rules[0], { find: 'начинать', replace: 'стартовать', regex: false, flags: '', note: '' });
  assert.strictEqual(p.rules[1].find, 'foo'); assert.strictEqual(p.rules[1].replace, 'bar');
  assert.strictEqual(p.rules[2].replace, 'y');
  assert.strictEqual(p.rules[3].regex, true);
  assert.strictEqual(p.rules[3].find, '(\\d+)%');
  assert.strictEqual(p.rules[3].flags, 'gi');
  assert.strictEqual(p.rules[3].replace, '$1 проц.');
  assert.throws(() => coll.parseText('replace', 'без стрелки'), /строка 1.*стрелк/);
  assert.throws(() => coll.parseText('replace', '→ замена'), /пустой шаблон/);
}

// serializeText: обратное преобразование
{
  const dT = coll.normalizeDoc({ name: 'T', type: 'trs', entries: [{ src: 'a', dst: 'b', tag: 't' }, { src: 'c', dst: '' }] });
  assert.strictEqual(coll.serializeText(dT), 'a\tb\tt\nc\t');
  const dR = coll.normalizeDoc({ name: 'R', type: 'replace', rules: [
    { find: 'a', replace: 'b' },
    { find: '(\\d+)', replace: '#', regex: true, flags: 'gi', note: 'числа' }
  ] });
  assert.strictEqual(coll.serializeText(dR), 'a → b\n/(\\d+)/gi → #');
  // round-trip текста
  const rt = coll.parseText('trs', coll.serializeText(dT));
  assert.deepStrictEqual(rt.entries, dT.entries);
  const rt2 = coll.parseText('replace', coll.serializeText(dR));
  assert.deepStrictEqual(rt2.rules.map(r => [r.find, r.replace, r.regex, r.flags]),
    dR.rules.map(r => [r.find, r.replace, r.regex, r.flags]));
}

// normalizeDoc: валидация
{
  assert.throws(() => coll.normalizeDoc({ type: 'trs', entries: [] }), /название/);
  assert.throws(() => coll.normalizeDoc({ name: 'X', type: 'bogus' }), /тип коллекции/);
  assert.throws(() => coll.normalizeDoc({ name: 'X', type: 'trs', id: '../evil' }), /недопустимый id/);
  assert.throws(() => coll.normalizeDoc({ name: 'X', type: 'trs', entries: [{ src: '  ', dst: 'y' }] }), /пустой оригинал/);
  assert.throws(() => coll.normalizeDoc({ name: 'X', type: 'trs', entries: 'nope' }), /entries/);
  assert.throws(() => coll.normalizeDoc({ name: 'X', type: 'replace', rules: [{ find: '', replace: 'y' }] }), /пустой find/);
  assert.throws(() => coll.normalizeDoc({ name: 'X', type: 'replace', rules: [{ find: '(', replace: 'y', regex: true }] }), /регулярка/);
  // флаг g добавляется к regex; regex-флаги чистятся от мусора (x/z не флаги JS)
  const d = coll.normalizeDoc({ name: 'X', type: 'replace', rules: [{ find: 'a', replace: 'b', regex: true, flags: 'ixz' }] });
  assert.strictEqual(d.rules[0].flags, 'gi');
  // текст вместо массивов
  const d2 = coll.normalizeDoc({ name: 'X', type: 'trs', text: 'a\tb\nc\td\ttag' });
  assert.strictEqual(d2.entries.length, 2);
  assert.strictEqual(d2.entries[1].tag, 'tag');
  // лишнее поле note обрезается до MAX_NOTE
  const d3 = coll.normalizeDoc({ name: 'X', type: 'replace', rules: [{ find: 'a', replace: 'b', note: 'n'.repeat(1000) }] });
  assert.strictEqual(d3.rules[0].note.length, 300);
}

// --- 1b. unit: CollectionsStore CRUD ---
{
  const dir = path.join(tmpBase, 'store');
  const st = new coll.CollectionsStore(dir);
  assert.deepStrictEqual(st.list(), [], 'пустое хранилище');
  const c1 = st.upsert({ name: 'Моя коллекция', desc: 'тест', type: 'trs', entries: [{ src: 'a', dst: 'b' }] });
  assert.strictEqual(c1.id, 'moya-kollekciya', 'id = slug из имени');
  assert.ok(fs.existsSync(path.join(dir, 'moya-kollekciya.json')), 'файл коллекции создан');
  assert.strictEqual(c1.entries.length, 1);
  assert.strictEqual(st.get('moya-kollekciya').name, 'Моя коллекция');
  const created = c1.created;
  // коллизия имени без id — уникальный суффикс -2
  const c2 = st.upsert({ name: 'Моя коллекция', type: 'replace', rules: [{ find: 'x', replace: 'y' }] });
  assert.strictEqual(c2.id, 'moya-kollekciya-2');
  // обновление по id: created сохраняется, entries наследуются при отсутствии
  const c3 = st.upsert({ id: 'moya-kollekciya', name: 'Моя коллекция v2' });
  assert.strictEqual(c3.created, created, 'created сохранён');
  assert.strictEqual(c3.name, 'Моя коллекция v2');
  assert.strictEqual(c3.entries.length, 1, 'entries унаследованы от прежней версии');
  assert.strictEqual(st.get('moya-kollekciya').entries[0].dst, 'b');
  // список — сводки без массивов
  const list = st.list();
  assert.strictEqual(list.length, 2);
  const s1 = list.find(x => x.id === 'moya-kollekciya');
  assert.strictEqual(s1.count, 1);
  assert.strictEqual(s1.entries, undefined, 'в сводке нет массивов');
  // удаление
  assert.strictEqual(st.remove('moya-kollekciya-2'), true);
  assert.strictEqual(st.remove('moya-kollekciya-2'), false, 'повторное удаление — false');
  assert.strictEqual(st.get('moya-kollekciya-2'), null);
  assert.strictEqual(st.remove('../evil'), false, 'traversal id — false');
  assert.strictEqual(st.get('../evil'), null);
}

// --- 1c. unit: apply/analyze на TrsCache (без HTTP) ---
{
  const tdir = path.join(tmpBase, 'trs-unit');
  const trs = new TrsCache(tdir);
  const exe = 'C:\\g\\Unit.exe';
  trs.put(exe, 'こんにちは', 'ja', 'ru', 'Привет');
  trs.put(exe, '始める', 'ja', 'ru', 'начинать');
  const before = JSON.parse(JSON.stringify(trs.get(exe)));
  const docT = coll.normalizeDoc({ name: 'T', type: 'trs', entries: [
    { src: '始める', dst: 'стартовать' },   // существующая — обновится
    { src: 'こんにちは', dst: 'Привет' },   // существующая — без изменений
    { src: '新しい', dst: 'новый' }          // новая — добавится
  ] });
  // analyze dry-run: карта не меняется
  const mapCopy = JSON.parse(JSON.stringify(trs.get(exe)));
  const a1 = coll.analyzeCollection(docT, mapCopy);
  assert.deepStrictEqual(mapCopy, before, 'analyze не мутирует кэш');
  assert.strictEqual(a1.total, 2);
  assert.strictEqual(a1.affected, 2, 'обновление + добавление');
  assert.strictEqual(a1.changes, 2);
  assert.strictEqual(a1.added, 1);
  assert.strictEqual(a1.preview.length, 2);
  // apply trs
  const r1 = coll.applyCollection(docT, trs, exe, { from: 'ja', to: 'ru' });
  assert.strictEqual(r1.applied, 3);
  assert.strictEqual(r1.changed, 2);
  assert.strictEqual(r1.added, 1);
  const m1 = trs.get(exe);
  assert.strictEqual(m1['始める'].dst, 'стартовать');
  assert.strictEqual(m1['始める'].from, 'ja', 'from сохранился (семантика update)');
  assert.strictEqual(m1['始める'].to, 'ru', 'to сохранился');
  assert.ok(m1['始める'].t > before['始める'].t - 1);
  assert.strictEqual(m1['こんにちは'].dst, 'Привет');
  assert.strictEqual(m1['新しい'].dst, 'новый');
  assert.strictEqual(m1['新しい'].from, 'ja');
  // повторный apply — изменений нет
  const r2 = coll.applyCollection(docT, trs, exe, { from: 'ja', to: 'ru' });
  assert.strictEqual(r2.changed, 0, 'повторный apply идемпотентен');
  assert.strictEqual(r2.applied, 3);

  // replace: правила по dst (plain + regex)
  const docR = coll.normalizeDoc({ name: 'R', type: 'replace', rules: [
    { find: 'начин', replace: 'старт', note: 'перевод' },
    { find: '^(\\w+)', replace: '[$1]', regex: true }
  ] });
  // До apply: «начинать» уже стал «стартовать», латинских слов в dst нет
  // (JS \w без флага u не матчит кириллицу) → изменений нет.
  const mapBeforeR = JSON.parse(JSON.stringify(trs.get(exe)));
  const a2 = coll.analyzeCollection(docR, mapBeforeR);
  assert.strictEqual(a2.affected, 0, 'analyze replace: совпадений нет');
  assert.strictEqual(a2.changes, 0);
  const r3 = coll.applyCollection(docR, trs, exe, {});
  assert.strictEqual(r3.changed, 0, 'apply replace: без изменений');
  // Точечные проверки replace: regex ^(\w+) по латинице + plain-правило
  trs.put(exe, 'abc', 'ja', 'ru', 'hello world');
  trs.put(exe, 'тест', 'ja', 'ru', 'начинать');
  const a2real = coll.analyzeCollection(docR, trs.get(exe));
  assert.strictEqual(a2real.affected, 2, '«hello world» (regex) + «начинать» (plain)');
  assert.strictEqual(trs.get(exe)['abc'].dst, 'hello world', 'analyze dry-run не пишет');
  const r4 = coll.applyCollection(docR, trs, exe, {});
  assert.strictEqual(r4.changed, 2);
  assert.strictEqual(r4.applied, 2, 'по одному правилу на строку');
  const m4 = trs.get(exe);
  assert.strictEqual(m4['тест'].dst, 'стартать', 'plain-замена «начин»→«старт»');
  assert.strictEqual(m4['abc'].dst, '[hello] world', 'regex ^(\\w+) → [$1]');
}

// --- 2. HTTP: createApp + API ---
const tmp = path.join(tmpBase, 'api');
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  cheatsDir: path.join(tmp, 'cheats'),
  collectionsDir: path.join(tmp, 'collections'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
});

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = require('http').request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, json: JSON.parse(acc) }); }
        catch (e) { resolve({ code: res.statusCode, text: acc }); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  const exe = 'C:\\games\\CollGame\\Game.exe';
  const q = '?gameExe=' + encodeURIComponent(exe);
  try {
    // пустой список
    let r = await req(port, 'GET', '/api/collections');
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual(r.json.collections, []);

    // создание trs-коллекции из текста
    r = await req(port, 'POST', '/api/collections', {
      name: 'Фиксы перевода', desc: 'ручные пары', type: 'trs',
      text: 'こんにちは\tПривет!\tприветствие\n始める\tстартовать'
    });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.ok, true);
    const trsId = r.json.id;
    assert.strictEqual(trsId, 'fiksy-perevoda');
    assert.strictEqual(r.json.collection.entries.length, 2);
    assert.ok(fs.existsSync(path.join(tmp, 'collections', trsId + '.json')), 'файл в data/collections');
    const trsCreated = r.json.collection.created;

    // GET списка подтверждает
    r = await req(port, 'GET', '/api/collections');
    assert.strictEqual(r.json.collections.length, 1);
    assert.strictEqual(r.json.collections[0].id, trsId);
    assert.strictEqual(r.json.collections[0].count, 2);
    assert.strictEqual(r.json.collections[0].type, 'trs');

    // GET одной — полная + текст
    r = await req(port, 'GET', '/api/collections/' + trsId);
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.collection.entries[0].src, 'こんにちは');
    assert.strictEqual(r.json.collection.entries[0].tag, 'приветствие');
    assert.ok(r.json.text.includes('こんにちは\tПривет!\tприветствие'));

    // обновление (POST с id): имя/содержимое меняются, created сохраняется
    r = await req(port, 'POST', '/api/collections', {
      id: trsId, name: 'Фиксы перевода v2', desc: 'обновлено', type: 'trs',
      text: 'こんにちは\tПривет!\n始める\tстартовать\n新しい\tновый'
    });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.collection.name, 'Фиксы перевода v2');
    assert.strictEqual(r.json.collection.entries.length, 3);
    assert.strictEqual(r.json.collection.created, trsCreated, 'created сохранён при обновлении');

    // создание replace-коллекции из текста (plain + regex)
    r = await req(port, 'POST', '/api/collections', {
      name: 'Замены по кэшу', type: 'replace',
      text: 'начинать → стартовать\n/(\\d+)%/g → $1 проц.'
    });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    const repId = r.json.id;
    assert.strictEqual(r.json.collection.rules.length, 2);
    assert.strictEqual(r.json.collection.rules[1].regex, true);
    assert.strictEqual(r.json.collection.rules[1].flags, 'g');

    // --- валидация ---
    r = await req(port, 'POST', '/api/collections', { type: 'trs', text: 'a\tb' });
    assert.strictEqual(r.code, 400, 'без названия — 400');
    r = await req(port, 'POST', '/api/collections', { name: 'X', type: 'bad' });
    assert.strictEqual(r.code, 400, 'плохой тип — 400');
    r = await req(port, 'POST', '/api/collections', { name: 'X', type: 'trs', text: 'без таба' });
    assert.strictEqual(r.code, 400, 'trs без TAB — 400');
    r = await req(port, 'POST', '/api/collections', { name: 'X', type: 'replace', text: '/(/g → x' });
    assert.strictEqual(r.code, 400, 'битая регулярка — 400');
    r = await req(port, 'POST', '/api/collections', { name: 'X', type: 'trs', id: '../evil', text: 'a\tb' });
    assert.strictEqual(r.code, 400, 'traversal id — 400');
    r = await req(port, 'GET', '/api/collections/nope');
    assert.strictEqual(r.code, 404);
    r = await req(port, 'GET', '/api/collections/..%2Fevil');
    assert.strictEqual(r.code, 404, 'traversal GET — 404');
    r = await req(port, 'DELETE', '/api/collections/nope');
    assert.strictEqual(r.code, 404);
    r = await req(port, 'GET', '/api/collections/export');
    assert.strictEqual(r.code, 400, 'export без id — 400');
    r = await req(port, 'GET', '/api/collections/export?id=nope');
    assert.strictEqual(r.code, 404);
    r = await req(port, 'POST', '/api/collections/apply', { confirm: true,  id: trsId });
    assert.strictEqual(r.code, 400, 'apply без gameExe — 400');
    r = await req(port, 'POST', '/api/collections/apply', { confirm: true,  id: 'nope', gameExe: exe });
    assert.strictEqual(r.code, 404, 'apply неизвестной — 404');
    r = await req(port, 'POST', '/api/collections/analyze', { id: 'nope', gameExe: exe });
    assert.strictEqual(r.code, 404);
    r = await req(port, 'POST', '/api/collections/analyze', { id: trsId });
    assert.strictEqual(r.code, 400);

    // --- экспорт/импорт ---
    r = await req(port, 'GET', '/api/collections/export?id=' + trsId);
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.id, trsId);
    assert.strictEqual(r.json.entries.length, 3);
    const exported = r.json;

    // импорт из base64-файла: id новый → создаётся
    const impDoc = { name: 'Импорт тест', desc: 'из файла', type: 'trs', entries: [{ src: 'импорт', dst: 'импорт-перевод', tag: 'x' }] };
    const b64 = Buffer.from(JSON.stringify(impDoc), 'utf8').toString('base64');
    r = await req(port, 'POST', '/api/collections/import', { file: b64 });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    const impId = r.json.id;
    assert.strictEqual(impId, 'import-test');
    assert.strictEqual(r.json.collection.entries[0].dst, 'импорт-перевод');
    // импорт {collection: doc} с существующим id → обновление
    r = await req(port, 'POST', '/api/collections/import', { collection: Object.assign({}, exported, { desc: 'reimport' }) });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.id, trsId);
    assert.strictEqual(r.json.collection.desc, 'reimport');
    r = await req(port, 'POST', '/api/collections/import', { file: 'not-base64!!!' });
    assert.strictEqual(r.code, 400, 'битый импорт — 400');
    r = await req(port, 'POST', '/api/collections/import', { file: path.join(tmp, 'collections', trsId + '.json') });
    assert.strictEqual(r.code, 200, 'импорт по пути на диске');

    // --- apply/analyze к trs-кэшу игры ---
    app.trs.put(exe, 'こんにちは', 'ja', 'ru', 'Привет');
    app.trs.put(exe, '始める', 'ja', 'ru', 'начинать');
    app.trs.put(exe, 'прогресс', 'ja', 'ru', '100% готово');

    // analyze trs (dry-run)
    r = await req(port, 'POST', '/api/collections/analyze', { id: trsId, gameExe: exe });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.type, 'trs');
    assert.strictEqual(r.json.total, 3, 'в кэше 3 строки');
    // こんにちは: dst «Привет» → «Привет!» (update), 始める: «начинать» → «стартовать»
    // (update), 新しい: нет в кэше → add. Итого affected=3, changes=3, added=1
    assert.strictEqual(r.json.affected, 3);
    assert.strictEqual(r.json.changes, 3);
    assert.strictEqual(r.json.added, 1);
    assert.strictEqual(r.json.preview.length, 3);
    // dry-run: кэш не изменился
    assert.strictEqual(app.trs.get(exe)['始める'].dst, 'начинать', 'analyze не пишет кэш');
    assert.ok(!app.trs.get(exe)['新しい'], 'новая строка не добавлена dry-run-ом');

    // apply trs
    r = await req(port, 'POST', '/api/collections/apply', { confirm: true,  id: trsId, gameExe: exe });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.applied, 3);
    assert.strictEqual(r.json.changed, 3);
    assert.strictEqual(r.json.added, 1);
    assert.strictEqual(r.json.total, 4);
    let exp = (await req(port, 'GET', '/api/trs/export?gameExe=' + encodeURIComponent(exe))).json;
    assert.strictEqual(exp['こんにちは'], 'Привет!', 'существующая строка обновлена');
    assert.strictEqual(exp['始める'], 'стартовать', 'существующая строка обновлена (2)');
    assert.strictEqual(exp['新しい'], 'новый', 'новая строка добавлена');
    // from/to существующей строки сохранились (семантика TrsCache.update)
    const cache = app.trs.get(exe);
    assert.strictEqual(cache['始める'].from, 'ja');
    assert.strictEqual(cache['始める'].to, 'ru');
    assert.strictEqual(cache['新しい'].from, 'ja', 'новая строка получила языки из конфига');
    // повторный apply: changed=0
    r = await req(port, 'POST', '/api/collections/apply', { confirm: true,  id: trsId, gameExe: exe });
    assert.strictEqual(r.json.changed, 0, 'повторный apply — без изменений');
    assert.strictEqual(r.json.applied, 3);

    // analyze/apply replace: правило «начинать → стартовать» уже не совпадает,
    // «100% готово» подходит под regex /(\d+)%/g → «$1 проц.»
    r = await req(port, 'POST', '/api/collections/analyze', { id: repId, gameExe: exe });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.type, 'replace');
    assert.strictEqual(r.json.total, 4);
    assert.strictEqual(r.json.affected, 1, 'строка «100% готово» затронута regex-правилом');
    assert.strictEqual(r.json.changes, 1);
    assert.ok(r.json.preview[0].after.includes('100 проц. готово'), JSON.stringify(r.json.preview));
    assert.strictEqual(app.trs.get(exe)['прогресс'].dst, '100% готово', 'analyze replace не пишет');
    r = await req(port, 'POST', '/api/collections/apply', { confirm: true,  id: repId, gameExe: exe });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.applied, 1);
    assert.strictEqual(r.json.changed, 1);
    exp = (await req(port, 'GET', '/api/trs/export?gameExe=' + encodeURIComponent(exe))).json;
    assert.strictEqual(exp['прогресс'], '100 проц. готово', 'regex-замена применена к dst кэша');

    // plain-правило replace по dst
    r = await req(port, 'POST', '/api/collections', { name: 'Правка термина', type: 'replace', text: 'стартовать → начинать' });
    const rep2 = r.json.id;
    r = await req(port, 'POST', '/api/collections/analyze', { id: rep2, gameExe: exe });
    assert.strictEqual(r.json.affected, 1, 'строка «стартовать» будет изменена');
    r = await req(port, 'POST', '/api/collections/apply', { confirm: true,  id: rep2, gameExe: exe });
    assert.strictEqual(r.json.changed, 1);
    assert.strictEqual(app.trs.get(exe)['始める'].dst, 'начинать');

    // DELETE
    r = await req(port, 'DELETE', '/api/collections/' + impId);
    assert.strictEqual(r.code, 200);
    assert.strictEqual(fs.existsSync(path.join(tmp, 'collections', impId + '.json')), false, 'файл удалён');
    r = await req(port, 'GET', '/api/collections');
    assert.ok(!r.json.collections.some(c => c.id === impId));

    // --- 3. статика: UI-карточка «Коллекции» ---
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    for (const needle of ['Коллекции', 'id="collCard"', 'id="collList"', 'id="collType"', 'id="collText"',
      'id="btnCollNew"', 'id="btnCollSave"', 'id="btnCollDelete"', 'id="btnCollImport"',
      'id="btnCollExport"', 'id="btnCollAnalyze"', 'id="btnCollApply"', 'id="collLog"']) {
      assert.ok(html.includes(needle), 'index.html содержит ' + needle);
    }
    const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    for (const needle of ['/api/collections', '/api/collections/analyze', '/api/collections/apply',
      '/api/collections/import', '/api/collections/export?id=', 'function collSave', 'function collAnalyze',
      'function collApply', 'function collLoadList']) {
      assert.ok(js.includes(needle), 'app.js содержит ' + needle);
    }

    console.log('collections.test.js: ok');
    app.server.close();
    process.exit(0);
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});
