'use strict';
//  — оверлей + захват окна: проверка эндпоинта /api/overlay/push
// (хранит последнюю строку), статики public/overlay.html, env-флага
// OT_OVERLAY=1 в launchGame и швов в хуках движков.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { OverlayStore } = require('../server/overlay');
const launchLib = require('../server/launch');

const ROOT = path.join(__dirname, '..');

// --- 1. OverlayStore: хранит последнюю строку, перезаписывает, чистит ---
const store = new OverlayStore();
assert.deepStrictEqual(store.get(), { text: null, t: 0, gameExe: '' }, 'до push — пусто');
assert.strictEqual(store.push('Привет, мир', 'C:\\g\\Game.exe'), true);
assert.ok(store.get().text === 'Привет, мир', 'push сохранил строку');
assert.ok(store.get().gameExe === 'C:\\g\\Game.exe', 'push сохранил gameExe');
assert.ok(store.get().t > 0, 'push поставил метку времени');
store.push('Следующая строка');
assert.ok(store.get().text === 'Следующая строка', 'второй push перезаписал первую');
assert.strictEqual(store.push(''), false, 'пустая строка игнорируется');
assert.ok(store.get().text === 'Следующая строка', 'пустой push не затёр строку');
store.clear();
assert.ok(store.get().text === null, 'clear очистил хранилище');

// --- 2. Швы в хуках: все три движка читают OT_OVERLAY и шлют push ---
const mvHook = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
assert.ok(mvHook.includes('OT_OVERLAY'), 'MV-хук читает OT_OVERLAY');
assert.ok(mvHook.includes('/api/overlay/push'), 'MV-хук шлёт /api/overlay/push');
assert.ok(/overlayPush\(dst\)/.test(mvHook), 'MV-хук пушит перевод в translate()');

const rgssHook = fs.readFileSync(path.join(ROOT, 'hooks', 'rgss', 'ot_hook.rb'), 'utf8');
assert.ok(rgssHook.includes('OT_OVERLAY'), 'RGSS-хук читает OT_OVERLAY');
assert.ok(rgssHook.includes('/api/overlay/push'), 'RGSS-хук шлёт /api/overlay/push');
assert.ok(/overlay_push\(cached\)/.test(rgssHook), 'RGSS-хук пушит перевод в translate()');

const renpyHook = fs.readFileSync(path.join(ROOT, 'hooks', 'renpy', 'ot_hook.rpy'), 'utf8');
assert.ok(renpyHook.includes('OT_OVERLAY'), 'Ren\'Py-хук читает OT_OVERLAY');
assert.ok(renpyHook.includes('/api/overlay/push'), 'Ren\'Py-хук шлёт /api/overlay/push');
assert.ok(/ot_overlay_push\(what\)/.test(renpyHook), 'Ren\'Py-хук пушит в _ot_say');

// --- 3. Оверлей-страница exists и помечена title-маркером ---
const overlayHtml = fs.readFileSync(path.join(ROOT, 'public', 'overlay.html'), 'utf8');
assert.ok(overlayHtml.includes('<title>OpenTranslator Overlay</title>'), 'overlay.html: title-маркер для topmost-скрипта');
assert.ok(overlayHtml.includes('/api/overlay/last'), 'overlay.html опрашивает /api/overlay/last');

// --- 4. Статика: /overlay.html отдаётся сервером ---
function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* не JSON — текст */ }
        resolve({ code: res.statusCode, json: json, text: text });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-overlay-'));
  const { createApp } = require('../server/index');
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => { throw new Error('сеть не нужна'); }
  });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    // overlay.html отдаётся статикой (Content-Type text/html)
    const page = await req(port, 'GET', '/overlay.html');
    assert.strictEqual(page.code, 200, 'overlay.html: 200');
    assert.ok(page.text.includes('<title>OpenTranslator Overlay</title>'), 'overlay.html: маркер в ответе');
    assert.ok(page.text.includes('/api/overlay/last'), 'overlay.html: опрос в ответе');

    // 404 на неизвестный путь оверлея
    const nf = await req(port, 'GET', '/api/overlay/nope');
    assert.strictEqual(nf.code, 404);

    // push хранит последнюю строку: два push'а — в last второй
    const p1 = await req(port, 'POST', '/api/overlay/push', { text: 'Первая строка', gameExe: 'C:\\g\\Game.exe' });
    assert.strictEqual(p1.code, 200);
    assert.strictEqual(p1.json.ok, true);
    const p2 = await req(port, 'POST', '/api/overlay/push', { text: 'Вторая строка' });
    assert.strictEqual(p2.json.ok, true);
    const last = await req(port, 'GET', '/api/overlay/last');
    assert.strictEqual(last.code, 200);
    assert.strictEqual(last.json.text, 'Вторая строка', 'last отдаёт ПОСЛЕДНЮЮ строку');
    assert.ok(last.json.t > 0, 'last содержит метку времени');
    assert.strictEqual(last.json.gameExe, '', 'gameExe второго push не просочился из первого');

    // clear сбрасывает
    const clr = await req(port, 'POST', '/api/overlay/clear', {});
    assert.strictEqual(clr.json.ok, true);
    const after = await req(port, 'GET', '/api/overlay/last');
    assert.strictEqual(after.json.text, null, 'после clear строки нет');

    // --- 5. env-флаг OT_OVERLAY=1 доходит до процесса игры ---
    // (stub-перехват launchGame, как в locale.test.js)
    const origLaunch = launchLib.launchGame;
    let capturedEnv = null;
    launchLib.launchGame = function (exe, args, cwdOpt, override, extraEnv) {
      capturedEnv = extraEnv;
      return 424242;
    };
    try {
      // псевдо-MV игра (маркеры rpg_objects.js + index.html + js/main.js)
      const mvDir = path.join(tmp, 'mv-game');
      fs.mkdirSync(path.join(mvDir, 'www', 'js'), { recursive: true });
      fs.writeFileSync(path.join(mvDir, 'www', 'index.html'), '<html><body><script src="js/main.js"></script></body></html>', 'utf8');
      fs.writeFileSync(path.join(mvDir, 'www', 'js', 'main.js'), '// main', 'utf8');
      fs.writeFileSync(path.join(mvDir, 'www', 'js', 'rpg_objects.js'), '// marker', 'utf8');
      const mvExe = path.join(mvDir, 'Game.exe');
      fs.writeFileSync(mvExe, 'x', 'utf8');
      capturedEnv = null;
      const r = await req(port, 'POST', '/api/launch', { exe: mvExe });
      assert.strictEqual(r.code, 200);
      assert.strictEqual(capturedEnv.OT_OVERLAY, '1', '/api/launch ставит OT_OVERLAY=1');
      assert.ok(capturedEnv.OT_BRIDGE, 'OT_BRIDGE не затёрт оверлей-env');
      assert.strictEqual(capturedEnv.OT_FORCE_LOCALE, 'ja', 'locale-env не затёрт');
    } finally {
      launchLib.launchGame = origLaunch;
    }
  } finally {
    app.server.close();
  }

  console.log('overlay.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });