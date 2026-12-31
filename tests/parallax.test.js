'use strict';
// ============================================================
// Тесты  (6b): фоны/параллакс игрового окна.
//  1. config.background: дефолты + нормализация/клампы + персистентность.
//  2. server/background.js: env для хука (OT_BG_CONFIG + OT_BG_IMAGE),
//     data/backgrounds/ (upload/list/read/remove), защита от path traversal.
//  3. API: POST /api/config принимает background; /api/backgrounds* работают.
//  4. Статика: MV-хук (слои под канвасом, backdrop-filter, rAF-параллакс,
//     PIXI-прозрачность, старые швы целы), index.js (3 launch-ветки), UI.
//  5. VM-прогон MV-хука с mock-DOM: слои реально создаются/настраиваются,
//     mousemove+rAF двигает слой, PIXI.Application получает transparent,
//     enabled=false — хук молчит.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { Config, DEFAULTS } = require('../server/config');
const bgLib = require('../server/background');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-bg-'));

// 1x1 PNG (валидные magic-bytes для upload/read).
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_BUF = Buffer.from(PNG_B64, 'base64');

// ---------- 1. Конфиг: дефолты ----------
assert.deepStrictEqual(DEFAULTS.background, {
  enabled: false, image: '', color: '#0b0d12', gradient: '',
  blur: 0, opacity: 60, parallax: true, parallaxStrength: 12
}, 'дефолты config.background');
const cfgFile = path.join(tmp, 'config.json');
const cfg = new Config(cfgFile).load();
assert.deepStrictEqual(cfg.get('background'), DEFAULTS.background, 'Config.load отдаёт дефолты background');

// ---------- 2. normalizeBackground ----------
assert.deepStrictEqual(bgLib.normalizeBackground(null), DEFAULTS.background, 'null -> дефолты');
assert.deepStrictEqual(bgLib.normalizeBackground({
  enabled: 1, image: '../../secret.png', color: 'red', gradient: 'url(javascript:alert(1))',
  blur: 999, opacity: -10, parallax: 0, parallaxStrength: 500
}), {
  enabled: true, image: 'secret.png', color: '#0b0d12', gradient: '',
  blur: 40, opacity: 0, parallax: false, parallaxStrength: 80
}, 'клампы blur/opacity/strength + безопасные image/color/gradient');
assert.deepStrictEqual(bgLib.normalizeBackground({
  enabled: true, image: 'my bg (1).png', color: '#AbC', gradient: 'linear-gradient(135deg, #1e3a8a 0%, #9333ea 55%, #f59e0b 100%)',
  blur: '6', opacity: '75', parallax: true, parallaxStrength: '18'
}), {
  enabled: true, image: 'my bg (1).png', color: '#AbC', gradient: 'linear-gradient(135deg, #1e3a8a 0%, #9333ea 55%, #f59e0b 100%)',
  blur: 6, opacity: 75, parallax: true, parallaxStrength: 18
}, 'валидные значения (градиент с %/#/запятыми) проходят');
assert.strictEqual(bgLib.normalizeBackground({ gradient: 'radial-gradient(circle, #fff 0%, #000 100%)' }).gradient,
  'radial-gradient(circle, #fff 0%, #000 100%)', 'radial-gradient');
assert.strictEqual(bgLib.normalizeBackground({ gradient: 'linear-gradient(red);background:url(x)' }).gradient, '',
  'инъекция в gradient отсекается');
const smallData = 'data:image/png;base64,' + PNG_B64;
assert.strictEqual(bgLib.normalizeBackground({ image: smallData }).image, smallData, 'data URL картинки принимается');
assert.strictEqual(bgLib.normalizeBackground({ image: 'https://example.com/bg.jpg' }).image, 'https://example.com/bg.jpg', 'http URL');
assert.strictEqual(bgLib.safeName('..\\..\\boot.ini'), 'boot.ini', 'safeName — только basename');

// ---------- 3. backgroundEnv + data/backgrounds ----------
const dataRoot = path.join(tmp, 'dataRoot');
fs.mkdirSync(path.join(dataRoot, 'data', 'backgrounds'), { recursive: true });
fs.writeFileSync(path.join(dataRoot, 'data', 'backgrounds', 'bg.png'), PNG_BUF);

const env1 = bgLib.backgroundEnv({ background: {
  enabled: true, image: 'bg.png', color: '#112233',
  gradient: 'linear-gradient(135deg, #1e3a8a 0%, #9333ea 100%)',
  blur: 6, opacity: 75, parallax: true, parallaxStrength: 18
} }, dataRoot, 37942);
const payload = JSON.parse(env1.OT_BG_CONFIG);
assert.strictEqual(payload.enabled, true);
assert.strictEqual(payload.blur, 6);
assert.strictEqual(payload.opacity, 75);
assert.strictEqual(payload.parallaxStrength, 18);
assert.strictEqual(payload.image, 'bg.png');
assert.strictEqual(env1.OT_BG_IMAGE, 'http://127.0.0.1:37942/api/backgrounds/file?name=bg.png', 'имя из data/backgrounds -> URL сервера');
assert.strictEqual(payload.imageUrl, env1.OT_BG_IMAGE);

const envData = bgLib.backgroundEnv({ background: { enabled: true, image: smallData } }, dataRoot, 37942);
assert.strictEqual(envData.OT_BG_IMAGE, smallData, 'data URL проходит в env OT_BG_IMAGE');
assert.strictEqual(JSON.parse(envData.OT_BG_CONFIG).image, '', 'сырой data URL не дублируется в JSON');

const envMissing = bgLib.backgroundEnv({ background: { enabled: true, image: 'nope.png' } }, dataRoot, 37942);
assert.strictEqual(envMissing.OT_BG_IMAGE, '', 'нет файла -> пустой URL (цвет/градиент остаются)');

const envOff = bgLib.backgroundEnv({ background: { enabled: false } }, dataRoot, 37942);
assert.strictEqual(JSON.parse(envOff.OT_BG_CONFIG).enabled, false, 'выключенный фон уходит с enabled:false');

// listBackgrounds / readBackground / removeBackground
assert.deepStrictEqual(bgLib.listBackgrounds(dataRoot).map(x => x.name), ['bg.png'], 'листинг data/backgrounds');
const read1 = bgLib.readBackground(dataRoot, 'bg.png');
assert.ok(read1 && read1.mime === 'image/png' && read1.buf.equals(PNG_BUF), 'readBackground отдаёт байты+ MIME');
assert.strictEqual(bgLib.readBackground(dataRoot, '../config.json'), null, 'path traversal в readBackground отсечён');

// saveBackgroundUpload: data URL / base64 / мусор
const up1 = bgLib.saveBackgroundUpload(dataRoot, 'Мой фон.png', 'data:image/png;base64,' + PNG_B64);
assert.ok(up1 && up1.ok, 'upload data URL');
assert.strictEqual(up1.name, 'Мой фон.png');
assert.ok(fs.existsSync(path.join(dataRoot, 'data', 'backgrounds', 'Мой фон.png')));
assert.ok(bgLib.saveBackgroundUpload(dataRoot, 'raw', PNG_B64).ok, 'upload чистого base64');
assert.strictEqual(bgLib.saveBackgroundUpload(dataRoot, 'x.png', Buffer.from('not an image').toString('base64')).error !== undefined, true, 'не-картинка отклоняется');
assert.ok(bgLib.removeBackground(dataRoot, 'raw.png'), 'removeBackground удаляет');
assert.strictEqual(bgLib.removeBackground(dataRoot, '..\\x'), false, 'remove не выходит из каталога');

// ---------- 4. API createApp: config + /api/backgrounds* ----------
const app = createApp({
  configFile: path.join(tmp, 'api-config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  errorReportDir: path.join(tmp, 'error-reports'),
  dataRoot: dataRoot,
  publicDir: path.join(ROOT, 'public'),
  fetchImpl: async () => { throw new Error('no net'); }
});

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = require('http').request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const out = { code: res.statusCode, headers: res.headers, buf: buf };
        try { out.json = JSON.parse(buf.toString('utf8')); } catch (e) { /* бинарь */ }
        resolve(out);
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
    // config: дефолт + POST background (с клампом) + персистентность на диске
    let r = await req(port, 'GET', '/api/config');
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual(r.json.background, DEFAULTS.background, 'GET /api/config: дефолт background');

    r = await req(port, 'POST', '/api/config', { background: {
      enabled: true, image: 'bg.png', color: '#112233',
      gradient: 'linear-gradient(135deg, #1e3a8a 0%, #9333ea 100%)',
      blur: 6, opacity: 999, parallax: true, parallaxStrength: 999
    } });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual(r.json.background.opacity, 100, 'opacity клампится в ответе');
    assert.strictEqual(r.json.background.parallaxStrength, 80, 'strength клампится в ответе');
    assert.strictEqual(r.json.background.blur, 6);
    assert.strictEqual(r.json.background.gradient, 'linear-gradient(135deg, #1e3a8a 0%, #9333ea 100%)');

    r = await req(port, 'GET', '/api/config');
    assert.strictEqual(r.json.background.enabled, true);
    assert.strictEqual(r.json.background.image, 'bg.png');
    const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'api-config.json'), 'utf8'));
    assert.strictEqual(onDisk.background.enabled, true, 'background в data/config.json');
    assert.strictEqual(onDisk.background.parallaxStrength, 80);

    // partial-патч не затирает соседние поля
    r = await req(port, 'POST', '/api/config', { background: { blur: 12 } });
    assert.strictEqual(r.json.background.blur, 12);
    assert.strictEqual(r.json.background.color, '#112233', 'partial merge сохранил цвет');
    assert.strictEqual(r.json.background.enabled, true, 'partial merge сохранил enabled');

    // каталог: список + upload + file + remove
    r = await req(port, 'GET', '/api/backgrounds');
    assert.strictEqual(r.code, 200);
    assert.ok(Array.isArray(r.json.backgrounds) && r.json.backgrounds.some(x => x.name === 'bg.png'), 'каталог фонов');
    assert.strictEqual(r.json.config.enabled, true, 'каталог отдаёт текущий config.background');

    r = await req(port, 'POST', '/api/backgrounds/upload', { name: 'uploaded.png', data: 'data:image/png;base64,' + PNG_B64 });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual(r.json.name, 'uploaded.png');
    assert.ok(fs.existsSync(path.join(dataRoot, 'data', 'backgrounds', 'uploaded.png')), 'upload лёг в data/backgrounds/');

    r = await req(port, 'POST', '/api/backgrounds/upload', { name: 'bad.png', data: Buffer.from('hello').toString('base64') });
    assert.strictEqual(r.code, 400, 'не-картинка -> 400');

    r = await req(port, 'GET', '/api/backgrounds/file?name=' + encodeURIComponent('uploaded.png'));
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.headers['content-type'], 'image/png');
    assert.strictEqual(r.headers['access-control-allow-origin'], '*', 'CORS для CSS-картинки из игры');
    assert.ok(r.buf.equals(PNG_BUF), 'байты фона совпадают');

    r = await req(port, 'GET', '/api/backgrounds/file?name=' + encodeURIComponent('../../api-config.json'));
    assert.strictEqual(r.code, 404, 'traversal -> 404');

    r = await req(port, 'POST', '/api/backgrounds/remove', { name: 'uploaded.png' });
    assert.strictEqual(r.json.ok, true);
    assert.ok(!fs.existsSync(path.join(dataRoot, 'data', 'backgrounds', 'uploaded.png')));

    // env из конфига приложения (то, что уйдёт в spawn игры)
    app.config.set('background', { enabled: true, image: 'bg.png', color: '#112233', gradient: '', blur: 0, opacity: 60, parallax: true, parallaxStrength: 12 });
    const envApp = bgLib.backgroundEnv(app.config, dataRoot, port);
    assert.strictEqual(envApp.OT_BG_IMAGE, 'http://127.0.0.1:' + port + '/api/backgrounds/file?name=bg.png');

    // ---------- 5. Статика: хуки / index.js / UI ----------
    const hookSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
    [
      'OT_BG_CONFIG', 'OT_BG_IMAGE', '#gameCanvas', '#innerRect', 'ot-bg-root',
      'ot-bg-base', 'ot-bg-image', 'backdropFilter', 'backdrop-filter',
      'requestAnimationFrame', 'mousemove', 'translate3d', 'parallaxStrength',
      'P.Application', 'transparent'
    ].forEach(s => assert.ok(hookSrc.includes(s), 'MV-хук: нет ' + s));
    // старые швы на месте (фон не ломает перевод/читы/маппер/шрифт)
    ['Game_Message', 'wrapWhenReady', 'wrapFontScale', 'OT_CHEAT_FILE', 'mapperLoad', 'OT_OVERLAY', 'forceLocale']
      .forEach(s => assert.ok(hookSrc.includes(s), 'MV-хук: потерян старый шов ' + s));

    const idxSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
    const envHits = (idxSrc.match(/backgroundEnv\(/g) || []).length;
    assert.ok(envHits >= 3, 'backgroundEnv в трёх launch-ветках (нашли ' + envHits + ')');
    ['/api/backgrounds', '/api/backgrounds/upload', '/api/backgrounds/file', '/api/backgrounds/remove']
      .forEach(s => assert.ok(idxSrc.includes("'" + s + "'"), 'index.js: нет роута ' + s));
    assert.ok(idxSrc.includes('normalizeBackground'), 'index.js: нормализация background в POST /api/config');

    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    assert.ok(html.includes('<h2>Фон/параллакс</h2>'), 'index.html: карточка «Фон/параллакс»');
    ['setBgEnabled', 'setBgColor', 'setBgGradient', 'setBgImage', 'bgFileInput', 'btnBgUpload',
      'setBgBlur', 'setBgOpacity', 'setBgParallax', 'setBgStrength', 'bgPreview', 'bgPreviewBase',
      'bgPreviewImage', 'btnBgSave', 'bgMsg'].forEach(id =>
      assert.ok(html.includes('id="' + id + '"'), 'index.html: нет id=' + id));
    assert.ok(/id="setBgBlur"[^>]*max="40"/.test(html) && /id="setBgOpacity"[^>]*max="100"/.test(html), 'слайдеры blur/opacity');
    assert.ok(/id="setBgStrength"[^>]*max="60"/.test(html), 'слайдер силы параллакса');

    const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    ['fillBgForm', 'loadBackgroundCatalog', 'updateBgPreview', 'bgCatalog', '/api/backgrounds/upload',
      'btnBgSave', '/api/config'].forEach(s => assert.ok(appSrc.includes(s), 'app.js: нет ' + s));
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
    assert.ok(cssSrc.includes('.bg-preview') && cssSrc.includes('.bg-preview-layer'), 'style.css: превью фона');
    const rbHook = fs.readFileSync(path.join(ROOT, 'hooks', 'rgss', 'ot_hook.rb'), 'utf8');
    assert.ok(rbHook.includes('ЛИМИТ') && rbHook.includes('OT_BG_CONFIG'), 'RGSS-хук: лимит задокументирован');

    // ---------- 6. VM-прогон MV-хука с mock-DOM ----------
    const logs = [];
    const created = [];
    function makeEl(tag) {
      const el = {
        tagName: String(tag).toUpperCase(), id: '', style: {}, children: [], parentNode: null,
        appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
        insertBefore(c, ref) {
          c.parentNode = this;
          const i = this.children.indexOf(ref);
          if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
          return c;
        }
      };
      created.push(el);
      return el;
    }
    const body = makeEl('body');
    const docEl = makeEl('html');
    const canvas = makeEl('canvas');
    canvas.id = 'gameCanvas';
    body.appendChild(canvas);
    const moveHandlers = [];
    let rafQueue = [];
    const documentMock = {
      title: 'Фон-тест', body: body, documentElement: docEl,
      createElement: makeEl,
      querySelector: (sel) => (sel === '#gameCanvas' ? canvas : null),
      addEventListener: () => {}
    };
    function FakeApplication(opts) { this.opts = opts; this.renderer = {}; }
    function FakeWebGLRenderer(w, h, opts) { this.opts = opts; }
    const PIXI = {
      Application: FakeApplication, WebGLRenderer: FakeWebGLRenderer,
      CanvasRenderer: function (w, h, o) { this.opts = o; },
      autoDetectRenderer: function (w, h, o) { return { opts: o }; }
    };
    const bgConfig = JSON.stringify({
      enabled: true, color: '#112233',
      gradient: 'linear-gradient(135deg, #1e3a8a 0%, #9333ea 100%)',
      blur: 6, opacity: 75, parallax: true, parallaxStrength: 18,
      image: 'bg.png', imageUrl: 'http://127.0.0.1:37942/api/backgrounds/file?name=bg.png'
    });
    const intervals = [];
    const sandbox = {
      PIXI, location: { href: 'file:///g/www/index.html', search: '', pathname: '/www/index.html' },
      navigator: {}, history: { replaceState: () => {} }, document: documentMock,
      innerWidth: 1000, innerHeight: 800,
      addEventListener: (type, fn) => { if (type === 'mousemove') moveHandlers.push(fn); },
      requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
      fetch: () => {},
      XMLHttpRequest: function () { this.open = () => {}; this.setRequestHeader = () => {}; this.send = () => { throw new Error('нет сети'); }; },
      setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
      clearInterval: () => {},
      setTimeout: (fn) => { return 0; },
      console: { log: () => {} },
      require: (name) => {
        if (name === 'process') return { env: {
          OT_GAME_EXE: 'C:\\g\\Game.exe', OT_NODE_EXE: process.execPath,
          OT_BG_CONFIG: bgConfig, OT_BG_IMAGE: 'http://127.0.0.1:37942/api/backgrounds/file?name=bg.png'
        } };
        if (name === 'fs') return { appendFileSync: (p, s) => logs.push(String(s)) };
        if (name === 'child_process') return { execFileSync: () => '' };
        return require(name);
      }
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(hookSrc, sandbox, { filename: 'ot_hook.js' });

    const rootEl = created.find(e => e.id === 'ot-bg-root');
    const baseEl = created.find(e => e.id === 'ot-bg-base');
    const imgEl = created.find(e => e.id === 'ot-bg-image');
    assert.ok(rootEl && baseEl && imgEl, 'VM: созданы слои #ot-bg-root/base/image');
    assert.strictEqual(body.children[0], rootEl, 'VM: слой вставлен ПЕРЕД канвасом');
    assert.strictEqual(body.children[1], canvas, 'VM: канвас остался после слоя');
    assert.strictEqual(baseEl.style.backgroundColor, '#112233', 'VM: цвет слоя');
    assert.ok(String(baseEl.style.backgroundImage).includes('linear-gradient'), 'VM: градиент слоя');
    assert.strictEqual(rootEl.style.opacity, '0.75', 'VM: opacity 75% -> 0.75');
    assert.strictEqual(rootEl.style.pointerEvents, 'none', 'VM: слой не ловит клики');
    assert.strictEqual(imgEl.style.display, 'block');
    assert.ok(String(imgEl.style.backgroundImage).includes('/api/backgrounds/file?name=bg.png'), 'VM: картинка из data/backgrounds');
    assert.strictEqual(imgEl.style.filter, 'blur(6px)', 'VM: blur на слое картинки');
    assert.strictEqual(imgEl.style.backdropFilter, 'blur(6px)', 'VM: backdrop-filter blur');
    assert.strictEqual(documentMock.body.style.background, 'transparent', 'VM: body прозрачный (фон просвечивает)');
    assert.strictEqual(canvas.style.zIndex, '1', 'VM: канвас поверх слоя');
    assert.ok(sandbox.__otBg && sandbox.__otBg.layers === 2, 'VM: window.__otBg.layers=2');
    assert.ok(logs.some(l => l.includes('bg: layers=2')), 'VM: boot-лог bg');

    // PIXI.Application обёрнут: transparent + backgroundAlpha 0
    const fakeApp = new sandbox.PIXI.Application({ view: canvas, autoStart: false });
    assert.strictEqual(fakeApp.opts.transparent, true, 'VM: PIXI transparent:true');
    assert.strictEqual(fakeApp.opts.backgroundAlpha, 0, 'VM: PIXI backgroundAlpha:0');

    // Параллакс: mousemove -> rAF -> сдвиг слоя на strength px
    assert.ok(moveHandlers.length >= 1, 'VM: mousemove-обработчик параллакса зарегистрирован');
    moveHandlers[0]({ clientX: 1000, clientY: 0 });
    assert.ok(rafQueue.length >= 1, 'VM: запрошен requestAnimationFrame');
    let guard = 0;
    while (rafQueue.length && guard++ < 50) { const fn = rafQueue.shift(); fn(); }
    assert.ok(/translate3d\(-?\d/.test(String(imgEl.style.transform)), 'VM: слой сдвинут translate3d (transform=' + imgEl.style.transform + ')');
    const m = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(String(imgEl.style.transform));
    assert.ok(m && Math.abs(parseFloat(m[1])) > 1 && Math.abs(parseFloat(m[1])) <= 18.01, 'VM: сдвиг в пределах strength px');
    assert.ok(parseFloat(m[2]) > 1 && parseFloat(m[2]) <= 18.01, 'VM: сдвиг по Y тоже');

    // enabled=false: хук не создаёт слоёв и не трогает body
    const created2 = [];
    const body2 = { style: {}, children: [], appendChild(c) { this.children.push(c); return c; }, insertBefore(c) { this.children.push(c); return c; } };
    const document2 = { title: 'off', body: body2, documentElement: { style: {} }, createElement: (tag) => { const e = makeEl2(tag); created2.push(e); return e; }, querySelector: () => null, addEventListener: () => {} };
    function makeEl2(tag) { return { tagName: tag, id: '', style: {}, children: [], appendChild(c) { this.children.push(c); return c; } }; }
    const sandbox2 = {
      location: { href: 'file:///g/www/index.html', search: '', pathname: '/www/index.html' },
      navigator: {}, history: { replaceState: () => {} }, document: document2,
      innerWidth: 800, innerHeight: 600, addEventListener: () => {},
      requestAnimationFrame: () => 1, fetch: () => {},
      XMLHttpRequest: function () { this.open = () => {}; this.setRequestHeader = () => {}; this.send = () => { throw new Error('нет сети'); }; },
      setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 0, console: { log: () => {} },
      require: (name) => {
        if (name === 'process') return { env: { OT_GAME_EXE: 'C:\\g\\Game.exe', OT_BG_CONFIG: JSON.stringify({ enabled: false }) } };
        if (name === 'fs') return { appendFileSync: () => {} };
        if (name === 'child_process') return { execFileSync: () => '' };
        return require(name);
      }
    };
    sandbox2.window = sandbox2;
    vm.createContext(sandbox2);
    vm.runInContext(hookSrc, sandbox2, { filename: 'ot_hook.js' });
    assert.ok(!created2.some(e => e.id === 'ot-bg-root'), 'VM: enabled=false — слои не создаются');
    assert.strictEqual(body2.style.background, undefined, 'VM: enabled=false — body не трогаем');

    console.log('parallax.test.js: OK');
    app.server.close();
    process.exit(0);
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});
