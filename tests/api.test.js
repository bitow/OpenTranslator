'use strict';
// Сквозной тест API: поднимаем createApp на случайном порту с mock-движком
// и проверяем все эндпоинты, которые использует UI и хуки.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-api-'));

// mock-движок: google "переводит" как "[RUS]" + оригинал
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
    // статика
    const idx = await req(port, 'GET', '/');
    assert.strictEqual(idx.code, 200);
    const css = await req(port, 'GET', '/style.css');
    assert.strictEqual(css.code, 200);

    // конфиг
    const cfg = await req(port, 'GET', '/api/config');
    assert.strictEqual(cfg.code, 200);
    assert.strictEqual(cfg.json.engine, 'google');

    // библиотека
    const added = await req(port, 'POST', '/api/library', { name: 'Тест', exe: 'C:\\g\\Game.exe' });
    assert.strictEqual(added.code, 200);
    const id = added.json.id;
    const list = await req(port, 'GET', '/api/library');
    assert.strictEqual(list.json.length, 1);

    // мост: перевод через mock-движок
    const t1 = await req(port, 'POST', '/api/game/translate', { text: 'こんにちは', gameExe: 'C:\\g\\Game.exe' });
    assert.strictEqual(t1.code, 200);
    assert.strictEqual(t1.json.translated, '[RUS]こんにちは');
    assert.strictEqual(t1.json.cached, false);

    // повторный запрос — из кэша
    const t2 = await req(port, 'POST', '/api/game/translate', { text: 'こんにちは', gameExe: 'C:\\g\\Game.exe' });
    assert.strictEqual(t2.json.cached, true);
    assert.strictEqual(t2.json.translated, '[RUS]こんにちは');

    // кэш-файл существует и читаемый
    const trsFiles = fs.readdirSync(path.join(tmp, 'trs'));
    assert.strictEqual(trsFiles.length, 1);

    // сессия: старт, счётчик, стоп
    const s0 = await req(port, 'POST', '/api/session', { action: 'start' });
    assert.strictEqual(s0.json.active, true);
    await req(port, 'POST', '/api/game/translate', { text: 'テスト', gameExe: 'C:\\g\\Game.exe' });
    const s1 = await req(port, 'GET', '/api/session');
    assert.ok(s1.json.calling >= 1, 'calling растёт');
    const s2 = await req(port, 'POST', '/api/session', { action: 'stop' });
    assert.strictEqual(s2.json.active, false);

    // проверка движка
    const tst = await req(port, 'GET', '/api/engines/test');
    assert.strictEqual(tst.json.ok, true);
    assert.ok(tst.json.sample.includes('[RUS]'));

    // launch: exe не найден -> 404; реальный exe -> 200
    const bad = await req(port, 'POST', '/api/launch', { exe: 'C:\\nope\\No.exe' });
    assert.strictEqual(bad.code, 404);
    // «игра» = копия cmd.exe (реальный PE, сразу выходит)
    const exePath = path.join(tmp, 'fake.exe');
    fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), exePath);
    const good = await req(port, 'POST', '/api/launch', { exe: exePath, args: '/c exit 0' });
    assert.strictEqual(good.code, 200);
    assert.ok(typeof good.json.pid === 'number');
    // bat сгенерирован рядом с "игрой"
    assert.ok(fs.existsSync(path.join(tmp, 'StartWithTool.bat')));

    // удаление из библиотеки
    const rem = await req(port, 'POST', '/api/library/remove', { id });
    assert.strictEqual(rem.json.ok, true);

    console.log('api.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});