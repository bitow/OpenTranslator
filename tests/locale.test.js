'use strict';
//  — эмуляция локали: проверка швов в файлах хуков и env-логики.
// (1) хук-файлы содержат шов (флаг OT_FORCE_LOCALE + подмена локали),
// (2) localeEnvFor даёт правильный env per-engine,
// (3) resolveLocale учитывает per-game override и глобальный конфиг,
// (4) launchGame мёржит extraEnv в окружение процесса.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const locale = require('../server/locale');
const launchLib = require('../server/launch');
const { launchGame } = launchLib;

const ROOT = path.join(__dirname, '..');

// --- 1. Шов в MV/MZ-хуке: флаг + подмена navigator + replaceState ---
const mvHook = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
assert.ok(mvHook.includes('OT_FORCE_LOCALE'), 'MV-хук читает OT_FORCE_LOCALE');
assert.ok(/Object\.defineProperty\(navigator, 'language'/.test(mvHook), 'MV-хук подменяет navigator.language');
assert.ok(mvHook.includes('history.replaceState'), 'MV-хук дописывает locale в URL через replaceState');
assert.ok(mvHook.includes('locale=' + 'ja') || /'locale=' \+ locale/.test(mvHook), 'MV-хук ставит locale= в query');
assert.ok(mvHook.includes('window.__otLocale'), 'MV-хук выставляет отладочную ручку window.__otLocale');

// --- 2. Шов в RGSS-хуке: флаг + LANG ---
const rgssHook = fs.readFileSync(path.join(ROOT, 'hooks', 'rgss', 'ot_hook.rb'), 'utf8');
assert.ok(rgssHook.includes('OT_FORCE_LOCALE'), 'RGSS-хук читает OT_FORCE_LOCALE');
assert.ok(/ENV\['LANG'\]\s*=\s*'ja_JP\.UTF-8'/.test(rgssHook), 'RGSS-хук ставит LANG=ja_JP.UTF-8');
assert.ok(rgssHook.includes('FORCE_LOCALE'), 'RGSS-хук хранит FORCE_LOCALE');

// --- 3. localeEnvFor: per-engine env ---
assert.deepStrictEqual(locale.localeEnvFor('mv', 'ja'), { OT_FORCE_LOCALE: 'ja', LANG: 'ja_JP.UTF-8' });
assert.deepStrictEqual(locale.localeEnvFor('mz', 'ja'), { OT_FORCE_LOCALE: 'ja', LANG: 'ja_JP.UTF-8' });
assert.deepStrictEqual(locale.localeEnvFor('rgss', 'ja'), { OT_FORCE_LOCALE: 'ja', LANG: 'ja_JP.UTF-8' });
// Движок без шова / выключенная локаль — пустой env (хук не видит флаг)
assert.deepStrictEqual(locale.localeEnvFor('renpy', 'ja'), {});
assert.deepStrictEqual(locale.localeEnvFor('nw', 'ja'), {});
assert.deepStrictEqual(locale.localeEnvFor('mv', ''), {});
assert.deepStrictEqual(locale.localeEnvFor('', 'ja'), {});

// --- 4. resolveLocale: per-game override приоритетнее конфига ---
const cfgOn = { get: (k) => (k === 'forceLocaleJa' ? true : undefined) };
const cfgOff = { get: (k) => (k === 'forceLocaleJa' ? false : undefined) };
assert.strictEqual(locale.resolveLocale(null, cfgOn), 'ja', 'конфиг forceLocaleJa=true → ja');
assert.strictEqual(locale.resolveLocale(null, cfgOff), '', 'конфиг forceLocaleJa=false → пусто');
assert.strictEqual(locale.resolveLocale({ forceLocale: 'ja' }, cfgOff), 'ja', 'per-game override включает даже при выключенном конфиге');
assert.strictEqual(locale.resolveLocale({ forceLocale: '' }, cfgOn), '', 'per-game override выключает для игры');
assert.deepStrictEqual(locale.localeEnvForGame('mv', { forceLocale: 'ja' }, cfgOff), { OT_FORCE_LOCALE: 'ja', LANG: 'ja_JP.UTF-8' });
assert.deepStrictEqual(locale.localeEnvForGame('renpy', null, cfgOn), {});

// --- 5. launchGame мёржит extraEnv в окружение процесса ---
// Псевдо-игра: node-скрипт печатает своё окружение в файл и выходит.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-locale-'));
const envFile = path.join(tmp, 'env.txt');
const script = path.join(tmp, 'dump-env.js');
fs.writeFileSync(script,
  // ВАЖНО: argv[0]=node, argv[1]=скрипт, argv[2]=первый аргумент (off-byт —
  // молчаливый провал: писал бы в путь самого скрипта).
  "require('fs').writeFileSync(process.argv[2], Object.entries(process.env).filter(([k]) => k.startsWith('OT_') || k === 'LANG').map(([k, v]) => k + '=' + v).join('\\n'));",
  'utf8');
const fakeExe = process.execPath; // node сам себе "игра"
const pid = launchGame(fakeExe, '"' + script + '" "' + envFile + '"', tmp, 'C:\\games\\Fake.exe',
  locale.localeEnvFor('mv', 'ja'));
assert.ok(typeof pid === 'number' && pid > 0, 'launchGame вернул pid');

// Ждём, пока псевдо-игра запишет окружение (спавн асинхронный), затем
// проверяем проводку /api/launch через stub-перехват launchGame.
function waitFile(file, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      if (fs.existsSync(file)) return resolve(fs.readFileSync(file, 'utf8'));
      if (Date.now() - t0 > timeoutMs) return reject(new Error('файл не появился: ' + file));
      setTimeout(poll, 100);
    })();
  });
}

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { try { resolve({ code: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); } catch (e) { resolve({ code: res.statusCode }); } });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  const env = await waitFile(envFile, 15000);
  assert.ok(env.includes('OT_FORCE_LOCALE=ja'), 'процесс игры получил OT_FORCE_LOCALE=ja');
  assert.ok(env.includes('LANG=ja_JP.UTF-8'), 'процесс игры получил LANG=ja_JP.UTF-8');
  assert.ok(env.includes('OT_GAME_EXE='), 'базовый env (OT_GAME_EXE) сохранён');
  assert.ok(env.includes('OT_NODE_EXE='), 'базовый env (OT_NODE_EXE) сохранён');

  // --- 6. /api/launch прокидывает localeEnv в launchGame (stub-перехват) ---
  const origLaunch = launchLib.launchGame;
  let capturedEnv = null;
  launchLib.launchGame = function (exe, args, cwdOpt, override, extraEnv) {
    capturedEnv = extraEnv;
    return 424242; // фиктивный pid — реальный спавн не нужен
  };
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
    // псевдо-MV игра (маркеры rpg_objects.js + index.html + js/main.js)
    const mvDir = path.join(tmp, 'mv-game');
    fs.mkdirSync(path.join(mvDir, 'www', 'js'), { recursive: true });
    fs.writeFileSync(path.join(mvDir, 'www', 'index.html'), '<html><body><script src="js/main.js"></script></body></html>', 'utf8');
    fs.writeFileSync(path.join(mvDir, 'www', 'js', 'main.js'), '// main', 'utf8');
    fs.writeFileSync(path.join(mvDir, 'www', 'js', 'rpg_objects.js'), '// marker', 'utf8');
    const mvExe = path.join(mvDir, 'Game.exe');
    fs.writeFileSync(mvExe, 'x', 'utf8');

    // MV-игра при forceLocaleJa=true (дефолт) → locale-env в launchGame
    capturedEnv = null;
    let r = await req(port, 'POST', '/api/launch', { exe: mvExe });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(capturedEnv.OT_FORCE_LOCALE, 'ja', 'MV: /api/launch ставит locale-env');
    assert.strictEqual(capturedEnv.LANG, 'ja_JP.UTF-8');
    assert.ok(capturedEnv.OT_BRIDGE, 'OT_BRIDGE тоже в env');

    // per-game override forceLocale='' → пустой env (локаль выключена)
    const g = app.library.add({ name: 'no-locale', exe: mvExe, forceLocale: '' });
    capturedEnv = null;
    r = await req(port, 'POST', '/api/launch', { id: g.id });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(capturedEnv.OT_FORCE_LOCALE, undefined, 'per-game forceLocale="" → locale выключен');
    assert.ok(capturedEnv.OT_BRIDGE);

    // не-MV игра (plain) → engineKind '' → пустой env даже при forceLocaleJa=true
    const plainDir = path.join(tmp, 'plain');
    fs.mkdirSync(plainDir, { recursive: true });
    const pExe = path.join(plainDir, 'Game.exe');
    fs.writeFileSync(pExe, 'x', 'utf8');
    capturedEnv = null;
    r = await req(port, 'POST', '/api/launch', { exe: pExe });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(capturedEnv.OT_FORCE_LOCALE, undefined, 'не-MV/RGSS: locale-env пуст');
    assert.strictEqual(capturedEnv.LANG, undefined);
    assert.ok(capturedEnv.OT_BRIDGE, 'OT_BRIDGE ставится всегда');
  } finally {
    launchLib.launchGame = origLaunch;
    app.server.close();
  }

  console.log('locale.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });