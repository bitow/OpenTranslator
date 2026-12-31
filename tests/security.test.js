'use strict';
// ============================================================
// тесты защиты API от чужих страниц.
//  - Origin/Host-гвард: чужой Origin -> 403 на /api/config и т.п.;
//    свой Origin (http://127.0.0.1|localhost:<port>) -> доступ + ACAO эхо;
//    bridge-эндпоинты (страницы игр: chrome-extension://, file://) — открыты;
//    Host не loopback -> 403.
//  - Обложки: data:text/html не отдаётся (sniff), только настоящие PNG/JPEG;
//    путь вне папки игры не читается; X-Content-Type-Options: nosniff.
//  - BGM: неизвестный (не из библиотеки) gameExe -> 404.
//  - Темы: битый %-id -> 400 (не 500).
//  - Коллекции: regex с вложенным квантификатором (ReDoS) -> ошибка.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-sec-'));
const gameDir = path.join(tmp, 'Game');
fs.mkdirSync(gameDir, { recursive: true });
const exe = path.join(gameDir, 'Game.exe');
fs.writeFileSync(exe, 'exe');
const secretFile = path.join(tmp, 'secret.txt');
fs.writeFileSync(secretFile, 'TOP-SECRET');
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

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
  publicDir: path.join(__dirname, '..', 'public')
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
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  const ownOrigin = 'http://127.0.0.1:' + port;
  try {
    // --- 1. Origin-гвард ---
    let r = await req(port, 'GET', '/api/config', { Origin: 'https://evil.example' });
    assert.strictEqual(r.code, 403, 'чужой Origin -> 403 на /api/config');
    assert.ok(!/"engines"/.test(r.body), 'тело конфига не утекло');

    r = await req(port, 'GET', '/api/library', { Origin: 'https://evil.example' });
    assert.strictEqual(r.code, 403, 'чужой Origin -> 403 на /api/library');

    r = await req(port, 'POST', '/api/launch', { Origin: 'https://evil.example' }, { exe: 'C:/Windows/system32/cmd.exe' });
    assert.strictEqual(r.code, 403, 'чужой Origin -> 403 на /api/launch');

    r = await req(port, 'GET', '/api/config', { Origin: ownOrigin });
    assert.strictEqual(r.code, 200, 'свой Origin -> 200');
    assert.strictEqual(r.headers['access-control-allow-origin'], ownOrigin, 'ACAO эхо своего Origin');

    r = await req(port, 'GET', '/api/config', { Origin: 'http://localhost:12345' });
    assert.strictEqual(r.code, 403, 'localhost с чужим портом — другое приложение');

    r = await req(port, 'GET', '/api/config', { Origin: 'http://localhost:' + port });
    assert.strictEqual(r.code, 200, 'localhost на нашем порту — свой');

    r = await req(port, 'POST', '/api/game/translate', { Origin: 'https://evil.example' }, { text: 'x' });
    assert.strictEqual(r.code, 403, 'мост закрыт для сайтов из интернета');

    r = await req(port, 'GET', '/api/config');
    assert.strictEqual(r.code, 200, 'без Origin (curl/node) -> 200');

    // bridge-эндпоинты открыты для страниц игр (chrome-extension:// / null)
    r = await req(port, 'POST', '/api/game/translate', { Origin: 'chrome-extension://abcdef' }, { text: 'x', gameExe: exe });
    assert.ok(r.code !== 403, 'bridge /api/game/translate открыт для chrome-extension Origin (code=' + r.code + ')');
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(exe), { Origin: 'null' });
    assert.ok(r.code !== 403, 'bridge /api/game/commands открыт для file:// (Origin null)');
    r = await req(port, 'GET', '/api/mv/result?id=nope', { Origin: 'https://evil.example' });
    assert.strictEqual(r.code, 403, 'не-bridge эндпоинт /api/mv/result чужому Origin -> 403');

    // Host-гвард (DNS rebinding)
    r = await req(port, 'GET', '/api/config', { Host: 'evil.example:' + port });
    assert.strictEqual(r.code, 403, 'Host не loopback -> 403');

    // OPTIONS-префлайт
    r = await req(port, 'OPTIONS', '/api/config', { Origin: ownOrigin, 'Access-Control-Request-Method': 'POST' });
    assert.strictEqual(r.code, 204, 'OPTIONS -> 204');

    // --- 2. Обложки ---
    app.library.add({ name: 'SecGame', exe: exe, cover: 'data:text/html;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64') });
    const g1 = app.library.list().find(g => g.exe === exe);
    r = await req(port, 'GET', '/api/cover?id=' + g1.id);
    assert.strictEqual(r.code, 404, 'data:text/html не отдаётся как обложка');

    app.library.update(g1.id, { cover: 'data:image/png;base64,' + png.toString('base64') });
    r = await req(port, 'GET', '/api/cover?id=' + g1.id);
    assert.strictEqual(r.code, 200, 'настоящий PNG отдаётся');
    assert.strictEqual(r.headers['content-type'], 'image/png', 'Content-Type по magic bytes');
    assert.strictEqual(r.headers['x-content-type-options'], 'nosniff', 'nosniff');

    app.library.update(g1.id, { cover: secretFile });
    r = await req(port, 'GET', '/api/cover?id=' + g1.id);
    assert.strictEqual(r.code, 404, 'путь вне папки игры не читается (secret.txt)');
    assert.ok(!/TOP-SECRET/.test(r.body), 'содержимое файла не утекло');

    const coverInGame = path.join(gameDir, 'cover.png');
    fs.writeFileSync(coverInGame, png);
    app.library.update(g1.id, { cover: coverInGame });
    r = await req(port, 'GET', '/api/cover?id=' + g1.id);
    assert.strictEqual(r.code, 200, 'обложка внутри папки игры читается');

    // --- 3. BGM: не из библиотеки -> 404 ---
    r = await req(port, 'GET', '/api/bgm/list?gameExe=' + encodeURIComponent('C:/Windows/win.exe'));
    assert.strictEqual(r.code, 404, 'bgm/list: чужая папка -> 404');
    r = await req(port, 'GET', '/api/bgm/file?gameExe=' + encodeURIComponent('C:/Windows/win.exe') + '&rel=win.ini');
    assert.strictEqual(r.code, 404, 'bgm/file: чужая папка -> 404');

    // --- 4. Темы: битый id -> 400 ---
    r = await req(port, 'GET', '/api/themes/%E0%A4%A');
    assert.strictEqual(r.code, 400, 'битый %-id темы -> 400');

    // --- 5. Коллекции: ReDoS-правило отклоняется ---
    r = await req(port, 'POST', '/api/collections', {}, { name: 'ReDoS', type: 'replace', rules: [{ find: '(a+)+$', replace: 'x', regex: true }] });
    assert.strictEqual(r.code, 400, 'вложенный квантификатор (a+)+ -> 400');
    r = await req(port, 'POST', '/api/collections', {}, { name: 'OkRegex', type: 'replace', rules: [{ find: 'x+', replace: 'y', regex: true }] });
    assert.strictEqual(r.code, 200, 'обычная регулярка x+ проходит');

    // --- 6. Статика UI: no-store ( — окно приложения в постоянном
    // профиле иначе показывает старые index.html/style.css из кэша) ---
    r = await req(port, 'GET', '/');
    assert.strictEqual(r.code, 200, 'GET / -> 200');
    assert.ok(/no-store/.test(r.headers['cache-control'] || ''), 'index.html: Cache-Control: no-store');
    r = await req(port, 'GET', '/style.css');
    assert.ok(/no-store/.test(r.headers['cache-control'] || ''), 'style.css: Cache-Control: no-store');

    console.log('security.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});
