'use strict';
// ============================================================
// Тесты перевода с резервным провайдером (: fallbackEngine):
//   * основной движок упал 4xx -> сразу резервный (без повтора);
//   * основной упал 5xx -> 1 повтор, затем резервный;
//   * оба недоступны -> маршрут отдаёт оригинал и ошибку (игра не ломается);
//   * кэш trs хранит перевод, полученный резервным движком;
//   * без fallbackEngine поведение прежнее.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-engfb-'));

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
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

(async () => {
  const calls = [];
  let googleMode = 'ok';   // ok | 429 | 500
  let openaiMode = 'ok';   // ok | 500
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    calls.push(u);
    if (u.indexOf('translate.googleapis.com') >= 0) {
      if (googleMode === '429') return { ok: false, status: 429, text: async () => 'rate limit', json: async () => ({}) };
      if (googleMode === '500') return { ok: false, status: 500, text: async () => 'err', json: async () => ({}) };
      return { ok: true, status: 200, json: async () => [[['Перевод Google', 'text']]] };
    }
    if (u.indexOf('/chat/completions') >= 0) {
      if (openaiMode === '500') return { ok: false, status: 500, text: async () => 'ошибка сервера', json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Перевод OpenAI' } }] }) };
    }
    if (u.indexOf('/models') >= 0) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: 'test-model' }] }) };
    }
    return { ok: false, status: 404, text: async () => 'nf', json: async () => ({}) };
  };

  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    varlocDir: path.join(tmp, 'varloc'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: fetchImpl
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;

  try {
    // Настройки: openai основной, google резервный.
    let r = await req(port, 'POST', '/api/config', {
      engine: 'openai', fallbackEngine: 'google',
      engines: { openai: { enabled: true, url: 'http://127.0.0.1:9/v1', apiKey: '', model: 'test-model' }, google: { enabled: true, url: 'https://translate.googleapis.com/translate_a/single' } }
    });
    assert.strictEqual(r.code, 200);

    // 1. openai 500 (2 попытки) -> google ok.
    calls.length = 0; googleMode = 'ok'; openaiMode = '500';
    r = await req(port, 'POST', '/api/game/translate', { text: 'Привет мир', gameExe: 'D:/Games/FbTest/Game.exe', from: 'ru', to: 'en' });
    assert.strictEqual(r.json.translated, 'Перевод Google', 'резервный движок перевёл');
    assert.strictEqual(r.json.engine, 'google', 'в ответе движок-резерв');
    assert.strictEqual(r.json.fallback, true);
    assert.strictEqual(calls.filter(u => u.indexOf('/chat/completions') >= 0).length, 2, 'основной движок: 2 попытки на 5xx');
    assert.strictEqual(calls.filter(u => u.indexOf('translate.googleapis.com') >= 0).length, 1, 'резервный: 1 запрос');

    // 2. Кэш сохранил перевод резервного движка (повтор из кэша, сети нет).
    calls.length = 0;
    r = await req(port, 'POST', '/api/game/translate', { text: 'Привет мир', gameExe: 'D:/Games/FbTest/Game.exe', from: 'ru', to: 'en' });
    assert.strictEqual(r.json.cached, true, 'второй запрос из кэша');
    assert.strictEqual(r.json.translated, 'Перевод Google');
    assert.strictEqual(calls.length, 0, 'кэш не ходит в сеть');

    // 3. google 429 — 0.91/B6: повтор с паузой (Retry-After/backoff), затем fallback.
    r = await req(port, 'POST', '/api/config', { engine: 'google', fallbackEngine: 'openai' });
    calls.length = 0; googleMode = '429'; openaiMode = 'ok';
    r = await req(port, 'POST', '/api/game/translate', { text: 'Другая строка', gameExe: 'D:/Games/FbTest/Game.exe', from: 'ru', to: 'en' });
    assert.strictEqual(r.json.translated, 'Перевод OpenAI');
    assert.strictEqual(r.json.engine, 'openai');
    assert.strictEqual(calls.filter(u => u.indexOf('translate.googleapis.com') >= 0).length, 2, '0.91: 429 повторяется (пауза+повтор)');
    assert.strictEqual(calls.filter(u => u.indexOf('/chat/completions') >= 0).length, 1, 'резервный вызван один раз');

    // 4. Оба недоступны -> оригинал и ошибка (кэш не портится).
    googleMode = '500'; openaiMode = '500';
    r = await req(port, 'POST', '/api/game/translate', { text: 'Третья строка', gameExe: 'D:/Games/FbTest/Game.exe', from: 'ru', to: 'en' });
    assert.strictEqual(r.json.translated, 'Третья строка', 'при полном отказе возвращается оригинал');
    assert.ok(r.json.error, 'ошибка прокинута');
    assert.strictEqual(r.json.cached, false);

    // 5. Без резервного движка поведение прежнее: ошибка -> оригинал.
    await req(port, 'POST', '/api/config', { engine: 'google', fallbackEngine: '' });
    googleMode = '500';
    r = await req(port, 'POST', '/api/game/translate', { text: 'Четвёртая строка', gameExe: 'D:/Games/FbTest/Game.exe', from: 'ru', to: 'en' });
    assert.strictEqual(r.json.translated, 'Четвёртая строка');
    assert.ok(r.json.error);

    // 6. config.js: дефолт fallbackEngine = '' (обратная совместимость).
    const cfgSrc = fs.readFileSync(path.join(ROOT, 'server', 'config.js'), 'utf8');
    assert.ok(/fallbackEngine:\s*''/.test(cfgSrc), 'config.DEFAULTS.fallbackEngine = пусто');
    // 7. UI: селектор резервного движка в настройках и сохранение в app.js.
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    assert.ok(html.includes('id="setFallbackEngine"'), 'index.html: селектор резервного движка');
    const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    assert.ok(appSrc.includes("fallbackEngine: $('#setFallbackEngine')"), 'app.js: сохранение fallbackEngine');
  } finally {
    await new Promise(res => app.server.close(res));
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
  console.log('engines-fallback.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
