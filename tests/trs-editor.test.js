'use strict';
// Тест : редактор trs-словаря (аналог «Исправления перевода»
// оригинала — collTypes.trs, фильтр Noun/Translation, restoreOriTrsN).
//  1. TrsCache.update: правка существующей записи, false на отсутствующей.
//  2. API /api/trs/list: поиск по оригиналу и по переводу, лимит, 400 без exe.
//  3. API /api/trs/set: правка видна через экспорт и через кэш-хит перевода.
//  4. API /api/trs/clear: кэш очищен (аналог restoreOriTrsN).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');
const { TrsCache } = require('../server/trs');

// --- 1. Юнит TrsCache.update ---
const tmpT = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-trsu-'));
const cache = new TrsCache(tmpT);
const exe = 'C:\\g\\Game.exe';
cache.put(exe, 'こんにちは', 'ja', 'ru', 'Привет');
assert.strictEqual(cache.update(exe, 'こんにちは', 'Здравствуй'), true, 'правка существующей записи');
assert.strictEqual(cache.get(exe)['こんにちは'].dst, 'Здравствуй', 'dst обновлён');
assert.strictEqual(cache.get(exe)['こんにちは'].from, 'ja', 'from сохранён');
assert.strictEqual(cache.update(exe, 'нет такой строки', 'x'), false, 'нет записи — false');
assert.strictEqual(cache.update(exe, '', 'x'), false, 'пустая строка — false');

// --- 2-4. API ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-trsapi-'));
const mockFetch = async (url) => {
  if (String(url).includes('translate_a/single')) {
    const q = decodeURIComponent(String(url).split('q=')[1] || '');
    return { ok: true, json: async () => [[['[RUS]' + q, q]]] };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: mockFetch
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
  try {
    // Наполняем кэш игры через мост (mock-движок).
    let r = await req(port, 'POST', '/api/game/translate', { text: 'こんにちは', gameExe: exe });
    assert.strictEqual(r.json.translated, '[RUS]こんにちは');
    r = await req(port, 'POST', '/api/game/translate', { text: 'さようなら', gameExe: exe });
    assert.strictEqual(r.json.translated, '[RUS]さようなら');

    // list: без exe — 400
    r = await req(port, 'GET', '/api/trs/list');
    assert.strictEqual(r.code, 400);

    // list: все записи
    r = await req(port, 'GET', '/api/trs/list?gameExe=' + encodeURIComponent(exe));
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.total, 2);
    assert.strictEqual(r.json.entries.length, 2);
    assert.ok(r.json.entries.some(e => e.text === 'こんにちは' && e.dst === '[RUS]こんにちは'));

    // list: поиск по оригиналу
    r = await req(port, 'GET', '/api/trs/list?gameExe=' + encodeURIComponent(exe) + '&q=' + encodeURIComponent('さよう'));
    assert.strictEqual(r.json.entries.length, 1);
    assert.strictEqual(r.json.entries[0].text, 'さようなら');

    // list: поиск по ПЕРЕВОДУ (аналог фильтра Noun/Translation)
    r = await req(port, 'GET', '/api/trs/list?gameExe=' + encodeURIComponent(exe) + '&q=' + encodeURIComponent('RUS'));
    assert.strictEqual(r.json.entries.length, 2, 'поиск по переводу находит обе');

    // set: правка перевода
    r = await req(port, 'POST', '/api/trs/set', { gameExe: exe, text: 'こんにちは', dst: 'Привет, мир!' });
    assert.strictEqual(r.json.ok, true);
    // Правка видна через экспорт
    r = await req(port, 'GET', '/api/trs/export?gameExe=' + encodeURIComponent(exe));
    assert.strictEqual(r.json['こんにちは'], 'Привет, мир!', 'экспорт отдаёт исправленный перевод');
    // Правка видна через кэш-хит моста (игра подхватит сразу)
    r = await req(port, 'POST', '/api/game/translate', { text: 'こんにちは', gameExe: exe });
    assert.strictEqual(r.json.cached, true);
    assert.strictEqual(r.json.translated, 'Привет, мир!', 'кэш-хит отдаёт исправленный перевод');
    // set на отсутствующую строку — ok:false
    r = await req(port, 'POST', '/api/trs/set', { gameExe: exe, text: 'нет такой', dst: 'x' });
    assert.strictEqual(r.json.ok, false);
    // set без exe/text — 400
    r = await req(port, 'POST', '/api/trs/set', { text: 'x' });
    assert.strictEqual(r.code, 400);

    // clear: «восстановить оригинал» — кэш очищен
    r = await req(port, 'POST', '/api/trs/clear', { gameExe: exe });
    assert.strictEqual(r.json.ok, true);
    r = await req(port, 'GET', '/api/trs/list?gameExe=' + encodeURIComponent(exe));
    assert.strictEqual(r.json.total, 0, 'кэш пуст');
    // После clear мост переводит заново (cached:false)
    r = await req(port, 'POST', '/api/game/translate', { text: 'こんにちは', gameExe: exe });
    assert.strictEqual(r.json.cached, false);
    assert.strictEqual(r.json.translated, '[RUS]こんにちは', 'перевод заново через движок');

    console.log('trs-editor.test.js: ok');
    app.server.close();
    process.exit(0);
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});