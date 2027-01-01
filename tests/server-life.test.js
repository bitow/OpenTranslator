'use strict';
// ============================================================
// Жизненный цикл сервера:
//  - кнопка «Перезапустить сервер» в Настройках и POST /api/server/restart;
//  - присутствие окна программы: /api/ui/hello|ping|bye, сервер вызывает
//    onAllUiClosed, когда закрыто последнее окно (перезагрузка страницы
//    успевает заново поздороваться за grace-паузу);
//  - чужие Origin на эти эндпоинты получают 403.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server/index');

const pub = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const appjs = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const overlay = fs.readFileSync(path.join(pub, 'overlay.html'), 'utf8');

// --- 1. Разметка и клиент UI ---
assert.ok(/id="btnRestartServer"/.test(html), 'index.html: нет кнопки перезапуска сервера');
assert.ok(html.indexOf('id="btnRestartServer"') > html.indexOf('id="grp-s-server"'),
  'кнопка перезапуска должна быть в разделе «Сервер»');
assert.ok(/\/api\/server\/restart/.test(appjs), 'app.js: не вызывает /api/server/restart');
assert.ok(/\/api\/ui\/hello/.test(appjs) && /\/api\/ui\/ping/.test(appjs) && /\/api\/ui\/bye/.test(appjs),
  'app.js: нет heartbeat присутствия окна');
assert.ok(/sendBeacon\('\/api\/ui\/bye'/.test(appjs), 'app.js: bye не отправляется через sendBeacon');
assert.ok(/\/api\/ui\/hello/.test(overlay) && /\/api\/ui\/ping/.test(overlay),
  'overlay.html: оверлей не шлёт heartbeat окна');
// Перезапуск на другом порту: окно не должно оставаться на старом адресе.
assert.ok(/mode:\s*'no-cors'/.test(appjs), 'app.js: нет пробы нового порта после перезапуска');
assert.ok(/Сервер перезапущен на порту/.test(appjs) && /location\.href\s*=\s*uiOriginForPort/.test(appjs),
  'app.js: нет перехода на новый порт после перезапуска');
assert.ok(/Сервер не отвечает \(порт/.test(appjs), 'app.js: нет понятного сообщения, когда сервер не отвечает');
assert.ok(/visibilitychange/.test(appjs) && /visibilitychange/.test(overlay),
  'app.js/overlay.html: нет ping при возврате фонового окна');
// Порог «пропал heartbeat» должен переживать троттлинг таймеров скрытого окна
// (Chromium будит их не чаще раза в минуту).
{
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');
  const mm = srv.match(/uiIdleMs\s*=\s*Number\.isFinite\(o\.uiIdleMs\)\s*\?\s*Math\.max\(50,\s*o\.uiIdleMs\)\s*:\s*(\d+)/);
  assert.ok(mm && Number(mm[1]) >= 90000, 'server/index.js: uiIdleMs по умолчанию меньше 90 с (умрёт на троттлинге)');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-life-'));
const state = { restarts: 0, closed: 0 };
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  mapperFile: path.join(tmp, 'mappings.json'),
  cheatsDir: path.join(tmp, 'cheats'),
  glossaryDir: path.join(tmp, 'glossary'),
  collectionsDir: path.join(tmp, 'collections'),
  errorReportDir: path.join(tmp, 'errrep'),
  dataRoot: tmp,
  publicDir: pub,
  uiIdleMs: 300,
  uiCloseGraceMs: 200,
  onRestart: () => { state.restarts++; },
  onAllUiClosed: () => { state.closed++; }
});

function req(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const h = Object.assign({}, headers || {});
    let data = null;
    if (body !== undefined) {
      data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      if (!h['Content-Type']) h['Content-Type'] = 'application/json';
      h['Content-Length'] = data.length;
    }
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ code: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  const own = 'http://127.0.0.1:' + port;
  try {
    // --- 2. Origin-гвард ---
    let r = await req(port, 'POST', '/api/ui/hello', { Origin: 'https://evil.example' }, { id: 'x' });
    assert.strictEqual(r.code, 403, 'чужой Origin на /api/ui/hello -> 403');
    r = await req(port, 'POST', '/api/server/restart', { Origin: 'https://evil.example' });
    assert.strictEqual(r.code, 403, 'чужой Origin на /api/server/restart -> 403');
    r = await req(port, 'POST', '/api/ui/hello', { Origin: own }, { id: 'x' });
    assert.strictEqual(r.code, 200, 'свой Origin на /api/ui/hello -> 200');

    // --- 3. Перезапуск по кнопке ---
    r = await req(port, 'POST', '/api/server/restart', { Origin: own });
    assert.strictEqual(r.code, 200, '/api/server/restart -> 200');
    assert.ok(/"restarting":true/.test(r.body), 'ответ помечен restarting:true');
    await sleep(350);
    assert.strictEqual(state.restarts, 1, 'onRestart вызван один раз');

    // --- 4. Пока окно живо (ping) — сервер не останавливается ---
    await req(port, 'POST', '/api/ui/hello', { Origin: own }, { id: 'win-a' });
    await sleep(150);
    await req(port, 'POST', '/api/ui/ping', { Origin: own }, { id: 'win-a' });
    await sleep(150);
    await req(port, 'POST', '/api/ui/ping', { Origin: own }, { id: 'win-a' });
    await sleep(100);
    assert.strictEqual(state.closed, 0, 'живое окно (ping) держит сервер');

    // --- 5. bye закрывает окно; повторный hello в пределах grace (перезагрузка) отменяет остановку ---
    await req(port, 'POST', '/api/ui/bye', { Origin: own }, { id: 'win-a' });
    await sleep(50);
    await req(port, 'POST', '/api/ui/hello', { Origin: own }, { id: 'win-a' });
    await sleep(150);
    await req(port, 'POST', '/api/ui/ping', { Origin: own }, { id: 'win-a' });
    await sleep(100);
    assert.strictEqual(state.closed, 0, 'перезагрузка страницы (hello после bye) не гасит сервер');

    // --- 6. Окно закрыто и не вернулось — onAllUiClosed ---
    await req(port, 'POST', '/api/ui/bye', { Origin: own }, { id: 'win-a' });
    await sleep(450);
    assert.strictEqual(state.closed, 1, 'после bye сервер остановился (onAllUiClosed)');

    // --- 7. Пропавший heartbeat (окно убито без bye) тоже гасит сервер ---
    await req(port, 'POST', '/api/ui/hello', { Origin: own }, { id: 'win-b' });
    await sleep(1000);
    assert.strictEqual(state.closed, 2, 'без heartbeat сервер остановился по таймауту');

    console.log('server-life.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exitCode = 1;
  }
});
