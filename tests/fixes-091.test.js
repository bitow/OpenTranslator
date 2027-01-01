'use strict';
// ============================================================
// 0.91: регрессионные тесты критических исправлений.
//  A. Legacy MTool-хук отключается в index.html (MV/MZ/NW), бэкап — оригинал.
//  B. Двойной перевод: готовый перевод не уходит в переводчик повторно
//     (New Game → [RU] New Game → drawText не даёт [RU] [RU] New Game).
//  C. /api/hook/ready: готовность игры отдельно от verified; версия из
//     неподтверждённого hello не подменяет версию хука; без токена — 403.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const { installMvHook, installNwHook, disableLegacyMtoolHtml } = require('../server/launch');
const { createApp } = require('../server/index');

// ---------- A. MTool cleanup ----------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot091-mtool-'));
  const OT = path.join(tmp, 'ot');
  fs.mkdirSync(path.join(OT, 'hooks', 'mv'), { recursive: true });
  fs.mkdirSync(path.join(OT, 'hooks', 'nw'), { recursive: true });
  fs.writeFileSync(path.join(OT, 'hooks', 'mv', 'ot_hook.js'), '/* hook */', 'utf8');
  fs.writeFileSync(path.join(OT, 'hooks', 'nw', 'ot_hook.js'), '/* nw hook */', 'utf8');

  // MZ-раскладка с legacy MTool-хуком
  const g = path.join(tmp, 'mz');
  fs.mkdirSync(path.join(g, 'js'), { recursive: true });
  const idx = path.join(g, 'index.html');
  const orig = '<html><body>\n    <script type="text/javascript" src="js/mtool_hook.js"></script>\n    <script type="text/javascript" src="js/main.js"></script>\n</body></html>';
  fs.writeFileSync(idx, orig, 'utf8');
  fs.writeFileSync(path.join(g, 'js', 'main.js'), '// main', 'utf8');
  fs.writeFileSync(path.join(g, 'js', 'rmmz_objects.js'), '// mz', 'utf8');
  fs.writeFileSync(path.join(g, 'js', 'mtool_hook.js'), '// legacy', 'utf8');
  const exe = path.join(g, 'Game.exe');
  fs.writeFileSync(exe, 'x', 'utf8');

  const h = installMvHook(exe, OT);
  assert.ok(h, 'хук установлен');
  const html = fs.readFileSync(idx, 'utf8');
  assert.ok(!/<script[^>]+mtool_hook\.js/i.test(html), 'тег mtool_hook.js отключён (не активен)');
  assert.ok(html.includes('legacy MTool hook disabled'), 'маркер отключения на месте');
  assert.ok(html.includes('src="js/ot_hook.js"'), 'хук OT вставлен');
  assert.ok(fs.existsSync(path.join(g, 'js', 'mtool_hook.js')), 'файл mtool_hook.js не удалён');
  assert.strictEqual(fs.readFileSync(idx + '.otbak', 'utf8'), orig, 'бэкап .otbak — исходный index.html (восстановим MTool-хук)');

  // повторный вызов идемпотентен и не дублирует тег
  installMvHook(exe, OT);
  const html2 = fs.readFileSync(idx, 'utf8');
  assert.strictEqual(html2.split('src="js/ot_hook.js"').length - 1, 1, 'ровно один тег ot_hook.js');
  assert.strictEqual(html2.split('mtool_hook.js').length - 1, 0, 'mtool-тег не возвращается');

  // helper: несколько тегов mtool (разные кавычки/пути)
  const r = disableLegacyMtoolHtml('<script src="js/mtool_hook.js"></script>\n<script src=\'sub/mtool_hook.js\'></script>\n<script src="js/main.js"></script>');
  assert.strictEqual(r.changed, true);
  assert.ok(!/<script[^>]*mtool_hook\.js/i.test(r.html.replace(/<!--[\s\S]*?-->/g, '')), 'все теги mtool отключены');
  assert.ok(r.html.includes('js/main.js'), 'остальные скрипты не тронуты');

  // NW-раскладка (www/)
  const nw = path.join(tmp, 'nw');
  fs.mkdirSync(path.join(nw, 'www'), { recursive: true });
  const nidx = path.join(nw, 'www', 'index.html');
  const norig = '<html><body>\n<script src="mtool_hook.js"></script>\n<script src="js/main.js"></script>\n</body></html>';
  fs.writeFileSync(nidx, norig, 'utf8');
  const nex = path.join(nw, 'Game.exe');
  fs.writeFileSync(nex, 'x', 'utf8');
  const nh = installNwHook(nex, OT);
  assert.ok(nh, 'NW-хук установлен');
  const nhtml = fs.readFileSync(nidx, 'utf8');
  assert.ok(!/<script[^>]+mtool_hook\.js/i.test(nhtml), 'NW: mtool-тег отключён');
  assert.ok(nhtml.includes('src="ot_hook.js"'), 'NW: ot_hook.js вставлен');
  assert.ok(nhtml.includes('window.__OT_HOOK_CONFIG__'), 'NW: встроенный конфиг (для Tauri/WebView2 без Node)');
  assert.ok(/window\.__OT_HOOK_CONFIG__=\{"bridge":"http:\/\/127\.0\.0\.1:\d+/.test(nhtml), 'NW: bridge в конфиге');
  assert.ok(nhtml.indexOf('__OT_HOOK_CONFIG__') < nhtml.indexOf('src="ot_hook.js"'), 'NW: конфиг идёт до хука');
  assert.strictEqual(fs.readFileSync(nidx + '.otbak', 'utf8'), norig, 'NW: бэкап — оригинал');
}

// ---------- B. Двойной перевод (VM-стенд MV/MZ-хука) ----------
async function testDoubleTranslation() {
  const HOOK_SRC = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
  const pending = {};      // text -> [resolve]
  const requests = [];     // все тексты, ушедшие на перевод
  const readyCalls = [];
  const drawn = [];        // что реально нарисовал Bitmap.drawText

  function Bitmap() {}
  Bitmap.prototype.drawText = function (text) { drawn.push(String(text)); return 0; };
  Bitmap.prototype.textSize = function (t) { return { width: String(t).length * 12, height: 24 }; };

  function Window_Command() { this._list = []; this.refreshes = 0; }
  Window_Command.prototype.addCommand = function (name) { this._list.push({ name: name }); };
  Window_Command.prototype.refresh = function () { this.refreshes++; };

  function Game_Message() { this._texts = []; this._choices = []; }
  Game_Message.prototype.add = function (t) { this._texts.push(t); };
  Game_Message.prototype.refresh = function () {};

  function Window_Message() { this._textState = null; }
  Window_Message.prototype.update = function () {};
  Window_Message.prototype.refresh = function () {};
  Window_Message.prototype.startMessage = function () {};
  Window_Message.prototype.start = function () {};

  function FakeXHR() { this.status = 0; this.responseText = ''; }
  FakeXHR.prototype.open = function () {};
  FakeXHR.prototype.setRequestHeader = function () {};
  FakeXHR.prototype.send = function () {};

  const intervals = [];
  const sandbox = {
    Bitmap: Bitmap,
    Window_Command: Window_Command,
    Game_Message: Game_Message,
    Window_Message: Window_Message,
    $gameMessage: new Game_Message(),
    $gameVariables: { value: function () { return 0; }, setValue: function () {} },
    $gameParty: { gold: function () { return 0; } },
    Utils: { RPGMAKER_NAME: 'MZ' },
    Graphics: { frameCount: 10 },
    SceneManager: { _scene: { constructor: { name: 'Scene_Title' } } },
    location: { href: 'file:///g/index.html', search: '', pathname: '/index.html' },
    navigator: {},
    history: { replaceState: function () {} },
    document: { title: 't' },
    XMLHttpRequest: FakeXHR,
    setInterval: function (fn, ms) { intervals.push({ fn: fn, ms: ms }); return intervals.length; },
    clearInterval: function () {},
    setTimeout: function (fn) { return 1; },
    clearTimeout: function () {},
    console: { log: function () {} },
    fetch: function (url, opts) {
      const u = String(url || '');
      if (u.indexOf('/api/hook/ready') >= 0) {
        let body = {};
        try { body = JSON.parse((opts && opts.body) || '{}'); } catch (e) { body = {}; }
        readyCalls.push(body);
        return Promise.resolve({ json: function () { return Promise.resolve({ ok: true }); } });
      }
      if (u.indexOf('/api/game/translate') >= 0) {
        let body = {};
        try { body = JSON.parse((opts && opts.body) || '{}'); } catch (e) { body = {}; }
        const text = String(body.text == null ? '' : body.text);
        requests.push(text);
        let resolve;
        const p = new Promise(function (res) { resolve = res; });
        if (!pending[text]) pending[text] = [];
        pending[text].push(resolve);
        return p.then(function (translated) {
          return { json: function () { return Promise.resolve({ translated: translated }); } };
        });
      }
      if (u.indexOf('/api/game/font') >= 0) {
        return Promise.resolve({ json: function () { return Promise.resolve({ fontScale: 100, fontFamily: '' }); } });
      }
      if (u.indexOf('/api/game/commands') >= 0) {
        return Promise.resolve({ json: function () { return Promise.resolve({ commands: [] }); } });
      }
      return Promise.resolve({ json: function () { return Promise.resolve({ mappings: {} }); } });
    },
    require: function (name) {
      if (name === 'process') return { env: { OT_GAME_EXE: 'C:\\g\\Game.exe', OT_NODE_EXE: process.execPath, OT_FONT_SCALE: '100' } };
      if (name === 'fs') return { readFileSync: function () { throw new Error('нет файла'); }, appendFileSync: function () {} };
      if (name === 'child_process') return { execFileSync: function () { return ''; } };
      return require(name);
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(HOOK_SRC, sandbox, { filename: 'ot_hook.js' });

  // готовность: есть $gameVariables + сцена, Graphics.frameCount растёт →
  // /api/hook/ready отправлен (первый тик запоминает frameCount, второй — шлёт)
  sandbox.Graphics.frameCount = 25;
  const cmdIv = intervals.filter(x => x.ms === 400);
  assert.ok(cmdIv.length >= 1, 'интервал commandTick зарегистрирован');
  cmdIv[cmdIv.length - 1].fn();
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(readyCalls.length, 1, 'ready-сигнал отправлен один раз');
  assert.strictEqual(readyCalls[0].engine, 'mz', 'ready: engine=mz');
  assert.strictEqual(readyCalls[0].info.scene, 'Scene_Title', 'ready: имя сцены');

  const wc = new Window_Command();
  // 1) первая команда: оригинал уходит в перевод
  wc.addCommand('New Game', 'newGame', true, 0);
  assert.deepStrictEqual(wc._list.map(x => x.name), ['New Game'], 'до перевода в списке оригинал');
  assert.ok(pending['New Game'] && pending['New Game'].length === 1, 'New Game ушёл в перевод');
  // приходит перевод
  pending['New Game'].shift()('[RU] New Game');
  await new Promise(r => setTimeout(r, 10));

  // 2) перерисовка готового перевода: drawText('[RU] New Game') не должен снова
  //    уходить в переводчик и не должен превращаться в '[RU] [RU] New Game'
  const bmp = new Bitmap();
  bmp.drawText('[RU] New Game', 0, 0);
  assert.ok(!pending['[RU] New Game'], 'готовый перевод не ушёл на повторный перевод');
  assert.strictEqual(requests.filter(t => t === '[RU] New Game').length, 0, 'в запросах нет [RU] New Game');
  assert.strictEqual(drawn[drawn.length - 1], '[RU] New Game', 'нарисован готовый перевод без двойного префикса');

  // 3) оригинал теперь берётся из кэша (без нового запроса)
  const before = requests.length;
  bmp.drawText('New Game', 0, 0);
  assert.strictEqual(requests.length, before, 'повторный оригинал не уходит в сеть');
  assert.strictEqual(drawn[drawn.length - 1], '[RU] New Game', 'из кэша нарисован перевод');

  // 4) addCommand с уже переведённой строкой (как после addCommand-подстановки)
  wc.addCommand('[RU] New Game', 'newGame', true, 0);
  assert.strictEqual(wc._list[wc._list.length - 1].name, '[RU] New Game', 'перевод не переводится повторно в addCommand');
  assert.ok(!pending['[RU] New Game'], 'нет запроса на перевод готового перевода');

  // 5) drawTextEx с многострочным готовым переводом не дробит и не переводит
  const WB = function () {}; WB.prototype.drawTextEx = function (text) { drawn.push(String(text)); return 0; };
  // wrapDrawTextEx уже мог отработать при загрузке без Window_Base — патчим
  // через повторный вызов wrapWhenReady-интервала: проще вызвать interval fn 100ms
  // (если Window_Base появился после загрузки хука).
  sandbox.Window_Base = WB;
  const wrapIv = intervals.filter(x => x.ms === 100);
  if (wrapIv.length) { assert.ok(typeof wrapIv[wrapIv.length - 1].fn === 'function'); wrapIv[wrapIv.length - 1].fn(); }
  if (WB.prototype.__otUiWrapped !== undefined || sandbox.Window_Base && WB.prototype.drawTextEx !== undefined) {
    const wb = new WB();
    pending['multi'] = pending['multi'] || [];
    // текст '[RU] Line1\nLine2' — готовый вывод (если Line1 сам не в trOutputs,
    // этого достаточно: целая строка должна остаться без изменений)
    // Используем готовый однострочный перевод, который точно в trOutputs:
    wb.drawTextEx('[RU] New Game', 0, 0, 100);
    assert.ok(!pending['[RU] New Game'], 'drawTextEx не переводит готовый перевод');
  }
}

// ---------- C. /api/hook/ready + hello auth ----------
async function testReadyApi() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot091-ready-'));
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => { throw new Error('сеть не нужна'); }
  });
  await new Promise((res, rej) => { app.server.listen(0, '127.0.0.1', res); app.server.on('error', rej); });
  const port = app.server.address().port;
  const exe = 'C:\\games\\Test Game\\Game.exe';
  const token = app.hookTokenFor(exe);
  let nonceSeq = 0;
  const hookHeaders = (tok) => {
    const h = { 'Content-Type': 'application/json' };
    if (tok) h['X-OT-Hook'] = tok;
    h['X-OT-Ts'] = String(Date.now());
    h['X-OT-Nonce'] = 'n' + (++nonceSeq) + '-' + Math.random().toString(16).slice(2) + '0123456789abcdef';
    return h;
  };
  const req = (method, p, body, tok) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = hookHeaders(tok);
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {} resolve({ code: res.statusCode, json: j }); });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
  try {
    // 1) hello с токеном → verified, ready=false
    let r = await req('POST', '/api/hook/hello', { exe, version: '0.91', info: { version: '0.91', stage: 'boot', via: 'test' } }, token);
    assert.strictEqual(r.code, 200, 'hello с токеном: 200');
    let st = await req('GET', '/api/security/status');
    let hk = st.json.hooks.find(h => h.exe.toLowerCase() === exe.toLowerCase());
    assert.ok(hk && hk.verified === true, 'хук verified');
    assert.strictEqual(hk.version, '0.91', 'версия хука 0.91');
    assert.strictEqual(hk.ready, false, 'после hello ready=false (preload ≠ готовность)');

    // 2) hello без токена с попыткой подменить версию → 403, версия не меняется
    r = await req('POST', '/api/hook/hello', { exe, version: '0.01', info: { version: '0.01' } }, '');
    assert.strictEqual(r.code, 403, 'hello без токена отклонён');
    st = await req('GET', '/api/security/status');
    hk = st.json.hooks.find(h => h.exe.toLowerCase() === exe.toLowerCase());
    assert.strictEqual(hk.version, '0.91', 'версия не подменена запросом без токена');

    // 3) ready без токена → 403
    r = await req('POST', '/api/hook/ready', { exe, version: '0.91', engine: 'rgss', info: { stage: 'patched' } }, '');
    assert.strictEqual(r.code, 403, 'ready без токена отклонён');

    // 4) ready с токеном → 200 и ready=true, readyInfo сохраняется (с whitelist)
    r = await req('POST', '/api/hook/ready', {
      exe, version: '0.91', engine: 'rgss',
      info: { stage: 'patched', labels: 'Game_Message#add+Window_Message#update', rversion: '3.1.3', version: '0.91', secret: 'не сохранять' }
    }, token);
    assert.strictEqual(r.code, 200, 'ready с токеном: 200');
    assert.strictEqual(r.json.ready, true);
    st = await req('GET', '/api/security/status');
    hk = st.json.hooks.find(h => h.exe.toLowerCase() === exe.toLowerCase());
    assert.strictEqual(hk.ready, true, 'ready=true после сигнала');
    assert.ok(hk.readyAt > 0, 'readyAt заполнен');
    assert.strictEqual(hk.readyInfo.stage, 'patched');
    assert.ok(hk.readyInfo.labels.includes('Game_Message'));
    assert.strictEqual(hk.readyInfo.secret, undefined, 'лишние поля readyInfo отброшены');

    // 5) ready без exe → 400
    r = await req('POST', '/api/hook/ready', { version: '0.91' }, '');
    assert.ok(r.code === 400 || r.code === 403, 'ready без exe отклонён');
  } finally {
    app.server.close();
  }
}

(async () => {
  await testDoubleTranslation();
  await testReadyApi();
  console.log('fixes-091.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
