'use strict';
// Тесты  (часть 2): мастер отчётов об ошибках (AI).
// compilePrompt/saveReport — юнит; роуты /api/error-report/* и полная
// цепочка compile → /api/ai/ask (mock-движок) → save — на createApp.
// Образец моков — tests/ai.test.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const errorreport = require('../server/errorreport');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-errrep-'));
const reportDir = path.join(tmp, 'error-reports');

// 1. compilePrompt: содержимое промпта.
const prompt = errorreport.compilePrompt({
  type: 'crash',
  gameExe: 'C:\\games\\Test\\Game.exe',
  gameName: 'Тест-игра',
  description: 'Вылет при открытии меню',
  sessionLines: [{ text: 'こんにちは', translated: 'Привет', engine: 'google', cached: false }]
});
assert.ok(prompt.includes('краш'), 'тип ошибки в промпте');
assert.ok(prompt.includes('Тест-игра') && prompt.includes('Game.exe'), 'игра в промпте');
assert.ok(prompt.includes('Вылет при открытии меню'), 'описание в промпте');
assert.ok(prompt.includes('こんにちは') && prompt.includes('Привет'), 'строки сессии в промпте');
assert.ok(prompt.includes('google'), 'движок в теге строки');
// Без строк сессии — секции нет.
const prompt2 = errorreport.compilePrompt({ type: 'font', description: 'кракозябры' });
assert.ok(!prompt2.includes('Последние строки'), 'без сессии — без секции');
assert.ok(prompt2.includes('шрифт'), 'тип «шрифт»');
// Неизвестный тип — без падения.
assert.ok(errorreport.compilePrompt({ type: 'whatever', description: 'х' }).length > 0);

// 2. saveReport: <ts>.json в каталоге, создаёт каталог.
const file = errorreport.saveReport(reportDir, { type: 'crash', description: 'д', prompt: 'п', reply: 'р' });
assert.ok(file && fs.existsSync(file), 'файл отчёта written');
assert.ok(/^\d+\.json$/.test(path.basename(file)), 'имя <ts>.json');
const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.strictEqual(saved.reply, 'р');
assert.ok(saved.ts && saved.iso, 'метки времени');

// 3. Роуты на createApp + полная цепочка через mock-движок.
function mockEngine() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'mock-model' }] }) };
    if (u.endsWith('/chat/completions')) {
      return { ok: true, json: async () => ({ choices: [{ message: { content: '  ответ AI  ' } }] }) };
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
  errorReportDir: reportDir,
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: mock.fetchImpl
});

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // Игра в библиотеке + mock-движок в конфиге (для /api/ai/ask).
    const game = app.library.add({ name: 'Игра для отчёта', exe: 'C:\\games\\X\\Game.exe' });
    app.config.mergePatch({ engines: { openai: { url: 'http://mock.local/v1', apiKey: '***', model: 'mock-model' } } });
    // Сессия перевода с последними строками.
    app.session.start();
    app.session.record({ text: 'こんにちは', translated: 'Привет', engine: 'google', cached: false });
    app.session.record({ text: '世界', translated: 'мир', engine: 'google', cached: true });

    // 3a. compile: промпт содержит описание + строки сессии; gameName из библиотеки.
    const c = await req(port, 'POST', '/api/error-report/compile', {
      type: 'translation', gameExe: 'C:\\games\\X\\Game.exe',
      description: 'Перевод сломался после обновления', attachSession: true
    });
    assert.strictEqual(c.code, 200);
    assert.ok(c.json.ok && c.json.prompt.includes('Перевод сломался'), 'промпт скомпилирован');
    assert.strictEqual(c.json.gameName, 'Игра для отчёта', 'имя игры из библиотеки');
    assert.ok(c.json.prompt.includes('こんにちは') && c.json.prompt.includes('мир'), 'строки сессии приложены');
    // Без attachSession — без строк сессии.
    const c2 = await req(port, 'POST', '/api/error-report/compile', {
      type: 'hook', gameExe: '', description: 'хук не подхватился', attachSession: false
    });
    assert.ok(c2.json.ok && !c2.json.prompt.includes('こんにちは'), 'attachSession=false — без строк');

    // 3b. Полная цепочка: compile → /api/ai/ask (mock) → save → файл отчёта.
    const ask = await req(port, 'POST', '/api/ai/ask', { text: c.json.prompt });
    assert.strictEqual(ask.json.ok, true);
    assert.strictEqual(ask.json.reply, 'ответ AI', 'ответ mock-движка (тримится)');
    const s = await req(port, 'POST', '/api/error-report/save', {
      type: 'translation', gameExe: 'C:\\games\\X\\Game.exe', gameName: 'Игра для отчёта',
      description: 'Перевод сломался после обновления', prompt: c.json.prompt, reply: ask.json.reply
    });
    assert.strictEqual(s.json.ok, true);
    assert.ok(fs.existsSync(s.json.file), 'отчёт сохранён на диске');
    const rep = JSON.parse(fs.readFileSync(s.json.file, 'utf8'));
    assert.strictEqual(rep.reply, 'ответ AI');
    assert.strictEqual(rep.gameName, 'Игра для отчёта');
    assert.ok(rep.prompt.includes('Перевод сломался'));

    // 3c. save при ошибке AI — отчёт всё равно пишется (error вместо reply).
    const s2 = await req(port, 'POST', '/api/error-report/save', {
      type: 'crash', description: 'краш', prompt: 'п', reply: '', error: 'ECONNREFUSED'
    });
    assert.strictEqual(s2.json.ok, true);
    const rep2 = JSON.parse(fs.readFileSync(s2.json.file, 'utf8'));
    assert.strictEqual(rep2.error, 'ECONNREFUSED');

    // 3d. GET /api/fonts — каталог шрифтов (data/fonts репозитория).
    const f = await req(port, 'GET', '/api/fonts');
    assert.strictEqual(f.code, 200);
    assert.ok(Array.isArray(f.json.fonts), 'массив шрифтов');

    // 4. UI-статика: карточка «Сообщить об ошибке» + обработчики.
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(html.includes('Сообщить об ошибке'), 'заголовок карточки');
    for (const id of ['errType', 'errGame', 'errDesc', 'errAttachSession', 'btnErrReport', 'errReply']) {
      assert.ok(html.includes('id="' + id + '"'), 'элемент ' + id);
    }
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(appSrc.includes('errReportSend') && appSrc.includes("'/api/error-report/compile'"), 'клиент шлёт compile');
    assert.ok(appSrc.includes("'/api/ai/ask'"), 'клиент использует /api/ai/ask');
    assert.ok(appSrc.includes("'/api/error-report/save'"), 'клиент сохраняет отчёт');
    assert.ok(appSrc.includes('fillErrGames'), 'select игр наполняется');

    console.log('error-report: OK');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});