'use strict';
// ============================================================
// 0.87/T-05 — токен моста X-OT-Hook (мягкая схема):
//   1) до первого верного токена запросы игры без заголовка разрешены
//      (старые хуки 0.85, NW.js-страница);
//   2) верный токен (sha256(secret+exe)[0..32]) принимается и включает
//      проверку для игры: дальше без заголовка/с чужим — 403;
//   3) другие игры не затронуты; секрет переживает перезапуск (data/hook-secret);
//   4) body-эндпоинты (commands/result, translate, hello, overlay/push,
//      renpy/*) тоже проверяют токен, если он уже засветился для игры;
//   5) хуки шлют X-OT-Hook (MV/RGSS/Ren'Py), CORS разрешает заголовок.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');

function req(port, method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const h = Object.assign({}, headers || {});
    if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, headers: res.headers, json: JSON.parse(acc), raw: acc }); }
        catch (e) { resolve({ code: res.statusCode, headers: res.headers, text: acc }); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
function makeApp(tmp) {
  return createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    varlocDir: path.join(tmp, 'varloc'),
    mapperFile: path.join(tmp, 'mappings.json'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
}
function tokenFor(tmp, exe) {
  const secret = fs.readFileSync(path.join(tmp, 'hook-secret'), 'utf8').trim();
  return crypto.createHash('sha256').update(secret + '\n' + exe.trim().toLowerCase().replace(/\//g, '\\'), 'utf8').digest('hex').slice(0, 32);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-hooktok-'));
  const EXE = 'C:\\Games\\Token\\Game.exe';
  const OTHER = 'C:\\Games\\Other\\Game.exe';
  let app = makeApp(tmp);
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  let port = app.server.address().port;
  try {
    // Секрет установки создан, 64 hex-символа.
    const sec = fs.readFileSync(path.join(tmp, 'hook-secret'), 'utf8').trim();
    assert.ok(/^[a-f0-9]{64}$/.test(sec), 'data/hook-secret — 32 случайных байта hex');
    const TOK = tokenFor(tmp, EXE);
    const enc = encodeURIComponent(EXE);
    const encOther = encodeURIComponent(OTHER);

    // --- 1. Без токена (старый хук) — можно.
    let r = await req(port, 'GET', '/api/game/commands?gameExe=' + enc, null, { Origin: 'null' });
    assert.strictEqual(r.code, 403, '0.93: Origin null без токена → 403: ' + JSON.stringify(r.json));
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + enc, null);
    assert.strictEqual(r.code, 200, 'нативный хук без Origin (legacy) → 200');
    // --- 2. Чужой токен — 403 сразу.
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + enc, null, { 'X-OT-Hook': 'deadbeefdeadbeefdeadbeefdeadbeef' });
    assert.strictEqual(r.code, 403, 'неверный токен → 403');
    // --- 3. Верный токен — 200 и включает проверку для игры.
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + enc, null, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 200, 'верный токен → 200');
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + enc, null, { Origin: 'null' });
    assert.strictEqual(r.code, 403, 'после верификации: без заголовка → 403');
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + enc, null, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 200, 'с токеном — по-прежнему 200');
    // --- 4. Другая игра не затронута.
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + encOther, null);
    assert.strictEqual(r.code, 200, 'другая игра (нативный хук без Origin) без токена — 200');
    // mapper GET тоже под токеном (bridge-путь с gameExe в query).
    r = await req(port, 'GET', '/api/mapper?gameExe=' + enc, null, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 200, 'GET /api/mapper?gameExe= с токеном — 200');
    r = await req(port, 'GET', '/api/mapper?gameExe=' + enc);
    assert.strictEqual(r.code, 403, 'GET /api/mapper?gameExe= без токена после верификации — 403');
    // Общий /api/mapper (UI, без exe) — работает как раньше.
    r = await req(port, 'GET', '/api/mapper', null, { Origin: 'http://127.0.0.1:' + port });
    assert.strictEqual(r.code, 200, 'UI GET /api/mapper без exe — 200');

    // --- 5. Body-эндпоинты: после верификации без токена — 403, с токеном — ок.
    r = await req(port, 'POST', '/api/game/commands/result', { id: 'nope', ok: true, result: 1, gameExe: EXE });
    assert.strictEqual(r.code, 403, 'commands/result без токена → 403');
    r = await req(port, 'POST', '/api/game/commands/result', { id: 'nope', ok: true, result: 1, gameExe: EXE }, { 'X-OT-Hook': TOK });
    assert.ok(r.code !== 403, 'commands/result с токеном пропущен (не 403): ' + r.code);
    r = await req(port, 'POST', '/api/game/translate', { text: 'hi', gameExe: EXE });
    assert.strictEqual(r.code, 403, 'translate без токена → 403');
    r = await req(port, 'POST', '/api/game/translate', { text: 'hi', gameExe: EXE }, { 'X-OT-Hook': TOK });
    assert.ok(r.code !== 403, 'translate с токеном пропущен: ' + r.code);
    r = await req(port, 'POST', '/api/hook/hello', { exe: EXE, info: { stage: 'test' } });
    assert.strictEqual(r.code, 403, 'hook/hello без токена → 403');
    r = await req(port, 'POST', '/api/hook/hello', { exe: EXE, info: { stage: 'test' } }, { 'X-OT-Hook': TOK });
    assert.ok(r.code !== 403, 'hook/hello с токеном пропущен: ' + r.code);
    r = await req(port, 'POST', '/api/overlay/push', { text: 'x', gameExe: EXE });
    assert.strictEqual(r.code, 403, 'overlay/push без токена → 403');
    r = await req(port, 'POST', '/api/overlay/push', { text: 'x', gameExe: EXE }, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 200, 'overlay/push с токеном → 200');
    // Другая игра (не верифицирована) — body-эндпоинты без токена работают.
    r = await req(port, 'POST', '/api/game/translate', { text: 'hi', gameExe: OTHER });
    assert.notStrictEqual(r.code, 403, 'другая игра без токена — не 403');
    // Ren'Py body-эндпоинты.
    r = await req(port, 'POST', '/api/renpy/vars/snapshot', { gameExe: EXE, vars: { a: '1' } });
    assert.strictEqual(r.code, 403, 'renpy/vars/snapshot без токена → 403');
    r = await req(port, 'POST', '/api/renpy/vars/snapshot', { gameExe: EXE, vars: { a: '1' } }, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 200, 'renpy/vars/snapshot с токеном → 200');
    r = await req(port, 'POST', '/api/renpy/commands/result', { id: 'x', ok: true, gameExe: EXE });
    assert.strictEqual(r.code, 403, 'renpy/commands/result без токена → 403');

    // --- 6. Preflight OPTIONS: после верификации не требует токена и не
    // отбивается Origin-проверкой (браузер шлёт OPTIONS без заголовков).
    r = await req(port, 'OPTIONS', '/api/game/commands?gameExe=' + enc, null,
      { Origin: 'chrome-extension://abc', 'Access-Control-Request-Headers': 'x-ot-hook' });
    assert.strictEqual(r.code, 204, 'OPTIONS /api/game/commands после верификации → 204, не 403');
    assert.ok(/X-OT-Hook/.test(String(r.headers['access-control-allow-headers'] || '')), 'preflight: X-OT-Hook разрешён');
    r = await req(port, 'OPTIONS', '/api/mapper?gameExe=' + enc, null,
      { Origin: 'null', 'Access-Control-Request-Headers': 'x-ot-hook' });
    assert.strictEqual(r.code, 204, 'OPTIONS /api/mapper?gameExe= (хук с токеном) → 204');
    r = await req(port, 'OPTIONS', '/api/game/font?gameExe=' + enc, null, { Origin: 'null' });
    assert.strictEqual(r.code, 204, 'OPTIONS /api/game/font?gameExe= → 204');
    // /api/game/font — bridge-путь: живая смена шрифта из страницы игры.
    r = await req(port, 'GET', '/api/game/font?gameExe=' + enc, null, { Origin: 'null', 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 200, 'GET /api/game/font с токеном → 200');
    r = await req(port, 'GET', '/api/game/font?gameExe=' + enc, null, { Origin: 'null' });
    assert.strictEqual(r.code, 403, 'GET /api/game/font после верификации без токена → 403');
    // POST /api/mapper с чужого Origin по-прежнему закрыт (запись — только UI).
    r = await req(port, 'POST', '/api/mapper', { gameExe: EXE, action: 'next-line', key: 'Space' }, { Origin: 'null' });
    assert.strictEqual(r.code, 403, 'POST /api/mapper с Origin null → 403');

    // --- 7. Секрет переживает перезапуск: новый экземпляр на том же data-каталоге
    // видит тот же токен и тот же хеш.
    app.server.close();
    app = makeApp(tmp);
    await new Promise(res => app.server.listen(0, '127.0.0.1', res));
    port = app.server.address().port;
    assert.strictEqual(tokenFor(tmp, EXE), TOK, 'секрет из файла → тот же токен');
    // В новом процессе запоминание «верифицирована» сбрасывается (мягкая схема):
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + enc, null, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 200, 'после перезапуска токен по-прежнему принимается');
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + enc);
    assert.strictEqual(r.code, 403, 'после перезапуска хук с токеном снова верифицировал игру');
  } finally {
    try { app.server.close(); } catch (e) { /* noop */ }
  }

  // --- 8. Статика: сервер и хуки шлют/принимают токен.
  const idx = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
  assert.ok(/OT_HOOK_TOKEN: hookTokenFor\(exe\)/.test(idx), 'launch: OT_HOOK_TOKEN в env игры');
  assert.ok(/OT_HOOK_TOKEN: app\.hookTokenFor\(args\.launch\)/.test(idx), '--launch: OT_HOOK_TOKEN в env игры (app.hookTokenFor)');
  assert.ok(/OT_HOOK_TOKEN: hookTokenFor\(t\.gameExe \|\| exe\)/.test(idx), 'batch-запуск: OT_HOOK_TOKEN в env игры');
  assert.ok(/resolveFromLang, hookTokenFor \}/.test(idx), 'createApp отдаёт hookTokenFor для main()');
  assert.ok(/X-OT-Hook/.test(idx) && /Content-Type, X-OT-Hook/.test(idx), 'CORS: X-OT-Hook разрешён');
  const mv = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
  const rb = fs.readFileSync(path.join(ROOT, 'hooks', 'rgss', 'ot_hook.rb'), 'utf8');
  const rpy = fs.readFileSync(path.join(ROOT, 'hooks', 'renpy', 'ot_hook.rpy'), 'utf8');
  assert.ok(/OT_HOOK_TOKEN/.test(mv) && /X-OT-Hook/.test(mv) && /hookHeader\(x\)/.test(mv), 'MV-хук: токен и заголовок X-OT-Hook');
  assert.ok(/OT_HOOK_TOKEN/.test(rb) && /X-OT-Hook/.test(rb), 'RGSS-хук: токен и заголовок X-OT-Hook');
  assert.ok(/OT_HOOK_TOKEN/.test(rpy) && /X-OT-Hook/.test(rpy), "Ren'Py-хук: токен и заголовок X-OT-Hook");
  assert.ok(/_B\.dict\(base or \{\}\)/.test(rpy), "Ren'Py-хук: ot_hook_headers через _B.dict (не store-имя dict)");
  const nw = fs.readFileSync(path.join(ROOT, 'hooks', 'nw', 'ot_hook.js'), 'utf8');
  assert.ok(/OT_HOOK_TOKEN/.test(nw) && /nwHookHeaders\(/.test(nw), 'NW.js-хук: токен и заголовок X-OT-Hook');
  assert.ok(/BRIDGE_OPEN_PATHS = \[[\s\S]*?'\/api\/game\/font'/.test(idx), '/api/game/font в BRIDGE_OPEN_PATHS');

  console.log('hook-token-087.test.js: ok');
})();
