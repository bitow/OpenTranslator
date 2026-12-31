'use strict';
// Тест : глоссарий терминов (аналог Noun Correction).
// Поднимаем createApp с mock-движком и временным glossaryDir:
//  1. GlossaryStore: set/get/remove, per-game перекрывает глобальный.
//  2. API: POST /api/glossary, GET, /remove, /batch.
//  3. Авто-применение: translateForGame накладывает термины на результат
//     (и на кэш-хит — правка glossary видна сразу, кэш не сбрасывается).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');
const { GlossaryStore } = require('../server/glossary');

// --- 1. Юнит GlossaryStore ---
const tmpG = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-gl-'));
const store = new GlossaryStore(tmpG);
assert.strictEqual(store.set('', 'Аня', 'Анна'), true, 'глобальный термин записан');
assert.deepStrictEqual(store.get('C:\\g\\Game.exe'), { Аня: 'Анна' }, 'get без игрового файла = global');
assert.strictEqual(store.set('C:\\g\\Game.exe', 'Аня', 'Анечка'), true, 'игровой термин записан');
assert.deepStrictEqual(store.get('C:\\g\\Game.exe'), { Аня: 'Анечка' }, 'per-game перекрывает global');
assert.deepStrictEqual(store.apply('Привет, Аня! Аня input.', store.get('')), 'Привет, Анна! Анна input.', 'apply заменяет все вхождения');
assert.strictEqual(store.apply('без терминов', store.get('')), 'без терминов', 'apply без совпадений — оригинал');
assert.strictEqual(store.remove('', 'Аня'), true, 'remove глобального');
assert.strictEqual(store.remove('', 'Аня'), false, 'повторный remove — false');
assert.deepStrictEqual(store.get(''), {}, 'global пуст');
// Длинные термины первыми: «Аня» не съест «Аня input»
const store2 = new GlossaryStore(fs.mkdtempSync(path.join(os.tmpdir(), 'mto-gl2-')));
store2.set('', 'Аня', 'X');
store2.set('', 'Аня input', 'Y');
assert.strictEqual(store2.apply('Аня input', store2.get('')), 'Y', 'длинный термин приоритетнее');

// --- 2-3. API + авто-применение в translateForGame ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-gl-api-'));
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
    const exe = 'C:\\g\\Game.exe';
    // Глоссарий пуст
    let r = await req(port, 'GET', '/api/glossary');
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual(r.json.global, {});

    // Добавляем глобальный термин
    r = await req(port, 'POST', '/api/glossary', { term: 'テスト', replacement: 'тест' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.ok, true);
    r = await req(port, 'GET', '/api/glossary');
    assert.deepStrictEqual(r.json.global, { テスト: 'тест' });

    // Авто-применение: перевод проходит через mock («[RUS]…»), глоссарий
    // заменяет «テスト» → «тест» в RESULTATE (кэш хранит сырой вывод).
    r = await req(port, 'POST', '/api/game/translate', { text: 'テストです', gameExe: exe });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.translated, '[RUS]тестです', 'глоссарий применён к переводу');
    assert.strictEqual(r.json.cached, false);

    // Кэш-хит: повторный запрос — cached:true, но глоссарий всё равно наложен
    r = await req(port, 'POST', '/api/game/translate', { text: 'テストです', gameExe: exe });
    assert.strictEqual(r.json.cached, true);
    assert.strictEqual(r.json.translated, '[RUS]тестです', 'глоссарий применён и к кэш-хиту');

    // Пер-game термин перекрывает глобальный для этой игры
    r = await req(port, 'POST', '/api/glossary', { gameExe: exe, term: 'テスト', replacement: 'ТЕСТ!' });
    assert.strictEqual(r.json.ok, true);
    r = await req(port, 'POST', '/api/game/translate', { text: 'テストです', gameExe: exe });
    assert.strictEqual(r.json.translated, '[RUS]ТЕСТ!です', 'per-game перекрывает global');
    // Другая игра — глобальный термин
    r = await req(port, 'POST', '/api/game/translate', { text: 'テストです', gameExe: 'C:\\g\\Other.exe' });
    assert.strictEqual(r.json.translated, '[RUS]тестです', 'другая игра — global');

    // Удаление термина
    r = await req(port, 'POST', '/api/glossary/remove', { gameExe: exe, term: 'テスト' });
    assert.strictEqual(r.json.ok, true);
    r = await req(port, 'GET', '/api/glossary?gameExe=' + encodeURIComponent(exe));
    assert.deepStrictEqual(r.json.game, {});
    assert.deepStrictEqual(r.json.global, { テスト: 'тест' }, 'global не тронут');

    // Пакетная замена в кэше (аналог nounOverrideBatchReplace). Кэш хранит
    // СЫРОЙ вывод движка («[RUS]テストです») — ищем в нём, а не в
    // glossary-обработанном ответе.
    r = await req(port, 'POST', '/api/glossary/batch', { gameExe: exe, find: 'テスト', replace: 'TEST' });
    assert.strictEqual(r.code, 200);
    assert.ok(r.json.changed >= 1, 'замена прошла: ' + JSON.stringify(r.json));
    r = await req(port, 'GET', '/api/trs/export?gameExe=' + encodeURIComponent(exe));
    assert.strictEqual(r.json['テストです'], '[RUS]TESTです', 'кэш исправлен пакетной заменой');
    // Пустой find — ошибка
    r = await req(port, 'POST', '/api/glossary/batch', { gameExe: exe, find: '' });
    assert.strictEqual(r.code, 400);

    console.log('glossary.test.js: ok');
    app.server.close();
    process.exit(0);
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});