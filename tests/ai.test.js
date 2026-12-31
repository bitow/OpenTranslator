'use strict';
// Тесты AI-помощника: engines.aiAsk (системный промпт
// «переводчик-советник», история, user-сообщение последним) и API-роут
// /api/ai/ask через createApp с mock-движком (openai chat/completions).
// Плюс статическая проверка UI-карточки «AI» в index.html/app.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engines = require('../server/engines');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-ai-'));

// mock-движок: /models (резолв пустой модели) + /chat/completions.
function mockEngine(opts) {
  const o = opts || {};
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.endsWith('/models')) {
      return { ok: true, json: async () => ({ data: [{ id: 'mock-model' }] }) };
    }
    if (u.endsWith('/chat/completions')) {
      if (o.httpError) return { ok: false, status: o.httpError.status, text: async () => o.httpError.body };
      return { ok: true, json: async () => ({ choices: [{ message: { content: o.reply || '  ответ модели  ' } }] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { calls, fetchImpl };
}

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

const mock = mockEngine();
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: mock.fetchImpl
});

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // 1. engines.aiAsk: промпт/история/порядок сообщений, тримминг ответа.
    const cfg = { openai: { url: 'http://mock.local/v1/', apiKey: '***', model: 'mock-model' } };
    const reply = await engines.aiAsk('Как перевести строк?', [
      { role: 'user', content: 'предыдущий вопрос' },
      { role: 'assistant', content: 'предыдущий ответ' }
    ], cfg, { fetch: mock.fetchImpl });
    assert.strictEqual(reply, 'ответ модели', 'контент тримится');
    const call = mock.calls[mock.calls.length - 1];
    assert.strictEqual(call.url, 'http://mock.local/v1/chat/completions', 'хвостовой слэш нормализуется');
    assert.strictEqual(call.init.headers.Authorization, 'Bearer ***');
    const body = JSON.parse(call.init.body);
    assert.strictEqual(body.model, 'mock-model');
    assert.strictEqual(body.messages[0].role, 'system');
    assert.ok(body.messages[0].content.includes('переводчик-советник'), 'системный промпт «переводчик-советник»');
    assert.strictEqual(body.messages.length, 4, 'system + 2 history + user');
    assert.deepStrictEqual(body.messages[1], { role: 'user', content: 'предыдущий вопрос' }, 'история передаётся');
    assert.deepStrictEqual(body.messages[3], { role: 'user', content: 'Как перевести строк?' }, 'user — последним');

    // 2. Пустая модель -> резолв через /models.
    mock.calls.length = 0;
    await engines.aiAsk('т', [], { openai: { url: 'http://mock.local/v1', model: '' } }, { fetch: mock.fetchImpl });
    assert.ok(mock.calls[0].url.endsWith('/models'), 'сначала /models');
    assert.ok(mock.calls[1].url.endsWith('/chat/completions'), 'потом чат');
    assert.strictEqual(JSON.parse(mock.calls[1].init.body).model, 'mock-model');

    // 3. API /api/ai/ask: конфиг берётся из настроек сервера (engines.openai).
    //    Ставим url/ключ через /api/config — роут должен их использовать.
    const cfgSet = await req(port, 'POST', '/api/config', {
      engines: { openai: { url: 'http://mock.local/v1', apiKey: '***', model: 'mock-model' } }
    });
    assert.strictEqual(cfgSet.code, 200);
    mock.calls.length = 0;
    const asked = await req(port, 'POST', '/api/ai/ask', { text: 'Привет!' });
    assert.strictEqual(asked.code, 200);
    assert.strictEqual(asked.json.ok, true);
    assert.strictEqual(asked.json.reply, 'ответ модели');
    assert.strictEqual(mock.calls.length, 1, 'один запрос к движку');
    assert.ok(String(mock.calls[0].url).startsWith('http://mock.local/v1'), 'движок из конфига');

    // 4. Ошибки движка -> ok:false + текст (не 500).
    const bad = mockEngine({ httpError: { status: 500, body: 'boom' } });
    await req(port, 'POST', '/api/config', { engines: { openai: { url: 'http://mock.local/v1', apiKey: '***', model: 'mock-model' } } });
    // Подменяем fetchImpl у работающего приложения нельзя — проверяем через
    // отдельное приложение с httpError-моком.
    const app2 = createApp({
      configFile: path.join(tmp, 'config2.json'),
      libraryFile: path.join(tmp, 'library2.json'),
      trsDir: path.join(tmp, 'trs2'),
      glossaryDir: path.join(tmp, 'glossary2'),
      publicDir: path.join(__dirname, '..', 'public'),
      fetchImpl: bad.fetchImpl
    });
    await new Promise(r => app2.server.listen(0, '127.0.0.1', r));
    const p2 = app2.server.address().port;
    await req(p2, 'POST', '/api/config', { engines: { openai: { url: 'http://mock.local/v1', apiKey: '***', model: 'mock-model' } } });
    const err = await req(p2, 'POST', '/api/ai/ask', { text: 'т' });
    assert.strictEqual(err.code, 200);
    assert.strictEqual(err.json.ok, false);
    assert.ok(/HTTP 500|boom/.test(err.json.error), 'текст ошибки в ответе');
    app2.server.close();

    // 5. Пустой text -> 400.
    assert.strictEqual((await req(port, 'POST', '/api/ai/ask', {})).code, 400);

    // 6. UI-карточка «AI» (статика): index.html + app.js + style.css.
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(html.includes('id="aiChat"') && html.includes('id="aiInput"') && html.includes('id="btnAiSend"'), 'карточка AI в index.html');
    const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(js.includes('/api/ai/ask'), 'app.js зовёт /api/ai/ask');
    assert.ok(js.includes('ot.aiChat'), 'история чата в localStorage');
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
    assert.ok(css.includes('.ai-chat'), 'css для чат-панели');

    console.log('ai.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});