// ============================================================
// OpenTranslator — хук для RPG Maker MV/MZ (страница NW.js).
//
// Инъекция: сервер при запуске игры добавляет в index.html строку
//   <script type="text/javascript" src="js/ot_hook.js"></script>
// (перед main.js, с бэкапом index.html.otbak) и копирует этот файл
// в js/ — см. server/launch.js installMvHook.
//
// Шов: Game_Message.prototype.add / addChoice (rmmz_objects.js) —
// через add() идут все реплики диалогов MV и MZ. Перехват ставится,
// как только класс появился (main.js грузит скрипты асинхронно),
// поэтому хук опрашивает window каждые 100 мс.
//
// Синхронный перевод: страница NW.js имеет node-интеграцию, поэтому
// хук блокирующе зовёт node-помощника (execFileSync) с POST'ом в мост.
// Путь к node — из env OT_NODE_EXE (ставит launch.js), иначе 'node'.
// exe игры — из env OT_GAME_EXE (ключ кэша переводов).
//
//  — эмуляция локали: сервер ставит env OT_FORCE_LOCALE=ja
// при запуске игры (server/locale.js → launchGame extraEnv). Хук
// работает до main.js (тег вставляется ПЕРЕД ним), поэтому подменяет
// navigator.language/userLanguage/languages — region-гейты и
// locale-плагины видят японскую локаль. location.search не
// переописываем (нередафилируемое свойство) — дописываем в URL
// ?locale=ja через history.replaceState, если параметра ещё нет.
// ============================================================
(function () {
  window.__otHookLoaded = true;
  // Мост: env OT_BRIDGE (ставит launch.js при запуске — сервер может
  // жить на другом порту), иначе дефолт оригинала 37883.
  var BRIDGE = 'http://127.0.0.1:37883';
  try { var _mb = require('process').env.OT_BRIDGE; if (_mb) BRIDGE = _mb; } catch (e) { /* нет env */ }
  // 0.87-фикс (аудит): прямой запуск (ярлык/exe, без программы) — адрес моста
  // из ot_hook_config.json (пишет установщик): иначе при нестандартном порте
  // хук стучался в 37883 и поднимал второй сервер.
  try {
    if (!envOf('OT_BRIDGE')) {
      var _otc0 = otHookConfig();
      if (_otc0 && _otc0.bridge && /^http:\/\/127\.0\.0\.1:\d+$/.test(String(_otc0.bridge))) BRIDGE = String(_otc0.bridge);
    }
  } catch (eB0) { /* noop */ }
  var cache = {};
  // 0.87: кэп кэша хука (M-07) — FIFO-вытеснение старых ключей.
  var CACHE_MAX = 5000;
  var cacheKeys = [];
  // 0.91 (B2): множество уже выданных переводов. Нужно, чтобы готовый
  // перевод (например, имя пункта меню, подставленное Window_Command
  // .addCommand) не уходил в переводчик повторно: иначе New Game →
  // «[RU] New Game» → Bitmap.drawText видит незнакомую строку и получает
  // «[RU] [RU] New Game», кэш наполняется цепочками переводов.
  var trOutputs = {};
  var TR_OUT_MAX = 20000;
  var trOutKeys = [];
  function trOutputSet(src, dst) {
    if (typeof dst !== 'string' || !dst || dst === src) return;
    if (Object.prototype.hasOwnProperty.call(trOutputs, dst)) return;
    trOutputs[dst] = src;
    trOutKeys.push(dst);
    while (trOutKeys.length > TR_OUT_MAX) {
      var oldO = trOutKeys.shift();
      if (oldO !== undefined) delete trOutputs[oldO];
    }
  }
  function trOutputGet(text) {
    return (typeof text === 'string' && text && Object.prototype.hasOwnProperty.call(trOutputs, text)) ? trOutputs[text] : '';
  }
  function cacheSet(key, val) {
    if (!Object.prototype.hasOwnProperty.call(cache, key)) {
      cacheKeys.push(key);
      while (cacheKeys.length > CACHE_MAX) {
        var old = cacheKeys.shift();
        if (old !== undefined) delete cache[old];
      }
    }
    cache[key] = val;
    trOutputSet(key, val);
  }

  // ============================================================
  // Эмуляция JA-локали. Флаг OT_FORCE_LOCALE ставит
  // сервер в env процесса игры; без него функция молчит (noop),
  // поэтому хук остаётся совместимым со всеми остальными играми.
  // ============================================================
  function forceLocale() {
    var locale = '';
    try { locale = String((require('process').env.OT_FORCE_LOCALE || '')).toLowerCase(); } catch (e) { locale = ''; }
    if (!locale) return;
    var tag = locale === 'ja' ? 'ja-JP' : locale;
    // navigator.* — геттеры на prototype не перекрываются own-свойством
    // инстанса, но defineProperty с геттером работает (проверено в Chromium).
    try {
      Object.defineProperty(navigator, 'language', { configurable: true, get: function () { return tag; } });
      Object.defineProperty(navigator, 'userLanguage', { configurable: true, get: function () { return tag; } });
      Object.defineProperty(navigator, 'browserLanguage', { configurable: true, get: function () { return tag; } });
      Object.defineProperty(navigator, 'systemLanguage', { configurable: true, get: function () { return tag; } });
      Object.defineProperty(navigator, 'languages', { configurable: true, get: function () { return [tag]; } });
      window.__otLocale = tag; // ручка для отладки/плагинов
    } catch (e) { /* нет node-интеграции или navigator не патчится — молчим */ }
    try {
      // region-гейты иногда читают locale из query-строки.
      // location.search — не-конфигурируемое свойство, поэтому
      // подмена через history.replaceState (без перезагрузки).
      var qs = location.search || '';
      if (!/(^|[?&])locale=/.test(qs)) {
        history.replaceState(null, '', location.pathname + (qs ? qs + '&' : '?') + 'locale=' + locale);
      }
    } catch (e) { /* replaceState недоступен — молчим */ }
    // Доказательство шва в boot-логе: live-прогон видит, что локаль подменена.
    try { bootLog('locale: forced=' + locale + ' navigator.language=' + navigator.language + ' search=' + location.search); } catch (e) { /* молчим */ }
  }

  // Beacons: fire-and-forget async fetch — диагностика без node-интеграции.
  function beacon(obj) {
    try {
      if (obj && obj.info && typeof obj.info === 'object' && !obj.info.version) obj.info.version = '0.93';
      fetch(BRIDGE + '/api/hook/hello', {
        method: 'POST',
        headers: hookHeaders({ 'Content-Type': 'text/plain' }),
        body: JSON.stringify(obj)
      });
    } catch (e) { /* молчим */ }
  }

  // ДИАГНОСТИКА: пишем boot-маркер в папку игры с самой первой строки.
  // Путь игры вычисляем из location.href (file:///.../www/index.html).
  function gameDirFromHref() {
    // Приоритет — env OT_GAME_EXE (origin страницы может быть
    // chrome-extension://, и из href путь не вычислить).
    try {
      if (GAME_EXE) {
        var g = GAME_EXE.replace(/\//g, '\\');
        return g.slice(0, g.lastIndexOf('\\'));
      }
    } catch (e) { /* fallthrough */ }
    try {
      var p = decodeURIComponent(location.href).replace(/^file:\/\//, '');
      if (/^file:/.test(location.href)) {
        p = p.replace(/\//g, '\\');
        var parts = p.split('\\');           // ...<root>\www\index.html
        return parts.slice(0, parts.length - 2).join('\\');
      }
    } catch (e) { /* ignore */ }
    return '';
  }
  function bootLog(msg) {
    try {
      if (typeof require === 'function') {
        var fs = require('fs');
        var d = gameDirFromHref();
        if (d) fs.appendFileSync(d + '\\ot_hook_boot.txt', msg + '\n');
      }
    } catch (e) { /* нет node-интеграции — молчим */ }
  }
  // Глобальные JS-ошибки игры — в boot-лог (диагностика: из-за хука ли
  // не стартует сцена). Сами ошибки не прерываем.
  try {
    window.addEventListener('error', function (ev) {
      try { bootLog('window.onerror: ' + (ev && (ev.message || ev.error) || '') + ' @ ' + (ev && ev.filename || '') + ':' + (ev && ev.lineno || 0)); } catch (e) { /* noop */ }
    });
  } catch (e) { /* noop */ }

  // node-помощник: синхронно для вызывающего — POST в мост, печатает ответ.
  // ВАЖНО: при node -e аргументы лежат в argv[1], argv[2] (argv[0] = node).
  // 0.90: шлём X-OT-Ts/X-OT-Nonce (как и остальные запросы к мосту).
  var HELPER_SRC = 'const http=require("http"),crypto=require("crypto");const u=new URL(process.argv[1]);' +
    'const body=process.argv[2]||"";const req=http.request({hostname:u.hostname,' +
    'port:u.port,path:u.pathname+u.search,method:"POST",headers:{"Content-Type":"application/json",' +
    '"X-OT-Hook":process.argv[3]||"",' +
    '"X-OT-Ts":String(Date.now()),' +
    '"X-OT-Nonce":crypto.randomBytes(16).toString("hex"),' +
    '"Content-Length":Buffer.byteLength(body)}},res=>{let a="";res.on("data",c=>a+=c);' +
    'res.on("end",()=>{process.stdout.write(a)})});req.on("error",()=>{process.stdout.write("")});' +
    'req.write(body);req.end();';

  function envOf(name) {
    try { return (require('process').env[name]) || ''; } catch (e) { return ''; }
  }
  var GAME_EXE = envOf('OT_GAME_EXE') || '';
  // Прямой запуск (ярлык/двойной клик по exe, не через лаунчер): OT_GAME_EXE
  // не задан. В NW.js process.execPath — это сам exe игры → берём его
  // (ключ кэша переводов, per-game настройки, boot-лог).
  if (!GAME_EXE) {
    try { var _otEp = require('process').execPath || ''; if (/\.exe$/i.test(_otEp)) GAME_EXE = _otEp; } catch (e) { /* нет node */ }
  }
  var NODE_EXE = envOf('OT_NODE_EXE') || 'node';
  var hasNode = typeof require === 'function' && !!require('process');
  // 0.87/T-05: токен моста (env OT_HOOK_TOKEN от launch) — шлётся заголовком
  // X-OT-Hook во всех запросах к мосту; сервер после первого верного токена
  // отклоняет запросы этой игры без него. Пусто (старый запуск/без env) —
  // заголовок не шлём, сервер работает по мягкой схеме.
  var HOOK_TOKEN = envOf('OT_HOOK_TOKEN') || '';
  // 0.87-фикс (аудит): прямой запуск без env — токен из ot_hook_config.json
  // (per-game, пишет установщик): иначе после верификации хука сервер отвечал
  // прямому запуску 403 на все запросы.
  if (!HOOK_TOKEN) {
    try { var _otc1 = otHookConfig(); if (_otc1 && _otc1.hookToken) HOOK_TOKEN = String(_otc1.hookToken); } catch (eT1) { /* noop */ }
  }
  // 0.90: случайный hex ≥16 символов для X-OT-Nonce (crypto, если есть).
  var OT_NONCE_SEQ = 0;
  function otNonce() {
    try {
      var crN = require('crypto');
      if (crN && typeof crN.randomBytes === 'function') return crN.randomBytes(16).toString('hex');
    } catch (eN) { /* нет node crypto — fallback */ }
    var sN = '';
    while (sN.length < 32) sN += Math.floor(Math.random() * 16).toString(16);
    OT_NONCE_SEQ++;
    return sN + ('00000000' + OT_NONCE_SEQ.toString(16)).slice(-8);
  }
  function hookHeader(x) {
    try {
      if (HOOK_TOKEN) x.setRequestHeader('X-OT-Hook', HOOK_TOKEN);
      x.setRequestHeader('X-OT-Ts', String(Date.now()));
      x.setRequestHeader('X-OT-Nonce', otNonce());
    } catch (e) { /* noop */ }
  }
  function hookHeaders(base) {
    var h = base || {};
    if (HOOK_TOKEN) h['X-OT-Hook'] = HOOK_TOKEN;
    h['X-OT-Ts'] = String(Date.now());
    h['X-OT-Nonce'] = otNonce();
    return h;
  }

  // ============================================================
  // Автозапуск моста при прямом запуске игры (ярлык/exe, без программы):
  // мост 127.0.0.1:37883 может быть не поднят. Поднимаем сервер сами:
  // ot_hook_config.json (рядом с хуком, пишется установщиком) даёт otDir и
  // nodeExe; запускаем detached node server/index.js --port=<порт> --no-browser
  // и ждём до 6 с (0.87: было 20 с), пока /api/hook/ping не ответит. Только
  // когда лаунчер не задал OT_BRIDGE (через программу сервер уже есть).
  // ============================================================
  var OT_PING_SRC = 'const http=require("http"),crypto=require("crypto");const u=new URL(process.argv[1]);' +
    'const r=http.get({hostname:u.hostname,port:u.port,path:u.pathname,timeout:1200,headers:{"X-OT-Ts":String(Date.now()),' +
    '"X-OT-Nonce":crypto.randomBytes(16).toString("hex")}},res=>{let a="";res.on("data",c=>a+=c);' +
    'res.on("end",()=>{process.stdout.write(/ok/.test(a)?"1":"0")})});r.on("error",()=>process.stdout.write("0"));' +
    'r.on("timeout",()=>{try{r.destroy()}catch(e){}process.stdout.write("0")});';
  function otHookConfig() {
    try {
      var fsC = require('fs'), pathC = require('path');
      var dC = gameDirFromHref();
      if (!dC) return null;
      var cands = [pathC.join(dC, 'www', 'js', 'ot_hook_config.json'), pathC.join(dC, 'js', 'ot_hook_config.json'),
                   pathC.join(dC, 'www', 'ot_hook_config.json'), pathC.join(dC, 'ot_hook_config.json')];
      for (var iC = 0; iC < cands.length; iC++) {
        if (fsC.existsSync(cands[iC])) return JSON.parse(fsC.readFileSync(cands[iC], 'utf8'));
      }
    } catch (eC) { /* нет конфига */ }
    return null;
  }
  function otEnsureBridge() {
    if (!hasNode) return;
    var cfg = otHookConfig();
    var nodeBin = (cfg && cfg.nodeExe) || NODE_EXE;
    var cpM = null;
    try { cpM = require('child_process'); } catch (eCp) { return; }
    function pingOnce() {
      try {
        var out = cpM.execFileSync(nodeBin, ['-e', OT_PING_SRC, BRIDGE + '/api/hook/ping'],
          { encoding: 'utf8', timeout: 1500, windowsHide: true });
        return String(out || '').trim() === '1';
      } catch (eP) { return false; }
    }
    if (pingOnce()) return;
    if (!cfg || !cfg.otDir) { bootLog('bridge: не отвечает и нет ot_hook_config.json — автозапуск невозможен'); return; }
    try {
      var idxJs = require('path').join(cfg.otDir, 'server', 'index.js');
      if (!require('fs').existsSync(idxJs)) { bootLog('bridge: нет ' + idxJs); return; }
      var mPort = /:(\d+)/.exec(BRIDGE);
      var portStr = mPort ? mPort[1] : '37883';
      bootLog('bridge: не отвечает — поднимаю сервер ' + nodeBin + ' ' + idxJs);
      var ch = cpM.spawn(nodeBin, [idxJs, '--port=' + portStr, '--no-browser'],
        { cwd: cfg.otDir, detached: true, stdio: 'ignore', windowsHide: true });
      ch.unref();
    } catch (eS) { bootLog('bridge: автозапуск не удался: ' + eS); return; }
    var t0 = Date.now();
    while (Date.now() - t0 < 6000) {
      if (pingOnce()) { bootLog('bridge: сервер поднят (' + Math.round((Date.now() - t0) / 100) / 10 + ' с)'); return; }
      try { cpM.execFileSync(nodeBin, ['-e', 'setTimeout(function(){},400)'], { timeout: 2000, windowsHide: true }); } catch (eW) { break; }
    }
    bootLog('bridge: сервер не поднялся за 6 с');
  }
  if (hasNode && !envOf('OT_BRIDGE')) { try { otEnsureBridge(); } catch (eEB) { /* noop */ } }

  // ============================================================
  //  (6b) — фоны/параллакс игрового окна (MV/MZ).
  // Сервер при запуске игры ставит env OT_BG_CONFIG (JSON:
  // enabled/color/gradient/blur/opacity/parallax/parallaxStrength/imageUrl)
  // и OT_BG_IMAGE (URL картинки из data/backgrounds/ или data URL).
  // Слои создаются ПОД канвасом игры (#gameCanvas / #GameCanvas / #innerRect):
  //   #ot-bg-root  (fixed, z-index 0, pointer-events:none, opacity)
  //     #ot-bg-base  — цвет + CSS-градиент;
  //     #ot-bg-image — картинка (cover), filter/backdrop-filter blur,
  //                       параллакс: translate3d по mousemove (rAF, strength px).
  // Канвас переводим в прозрачный режим: оборачиваем PIXI-рендерер
  // (transparent:true / backgroundAlpha:0) ДО его создания + body/html
  // background:transparent — фон виден в «пустых» зонах канваса (загрузка,
  // пустоты карты, меню) и по краям окна. При enabled=false хук молчит.
  // ============================================================
  var BG_CFG = null;
  try {
    var _bgRaw = envOf('OT_BG_CONFIG');
    if (_bgRaw) BG_CFG = JSON.parse(_bgRaw);
  } catch (e) { BG_CFG = null; }
  var BG_IMAGE = envOf('OT_BG_IMAGE') || '';
  if (!BG_IMAGE && BG_CFG && BG_CFG.imageUrl) BG_IMAGE = String(BG_CFG.imageUrl);
  var bgState = {
    root: null, base: null, image: null, patched: false, layers: 0,
    parallax: false, strength: 0, bound: false, logged: false, raf: 0,
    tx: 0, ty: 0, cx: 0, cy: 0
  };

  function bgNum(v, min, max, dflt) {
    var n = parseFloat(v);
    if (!isFinite(n)) n = dflt;
    return Math.max(min, Math.min(max, n));
  }
  function bgActive() { return !!(BG_CFG && BG_CFG.enabled); }

  // Прозрачность PIXI-рендерера (v4 и v5): оборачиваем конструкторы до
  // Graphics.initialize. MV: PIXI уже загружен (rpg_core.js идёт до хука);
  // MZ: main.js грузит pixi.js асинхронно — ловим быстрым опросом.
  function bgPatchPixi() {
    if (bgState.patched) return true;
    var P = window.PIXI;
    if (!P) return false;
    function withTransparent(opts) {
      opts = opts || {};
      if (opts.transparent === undefined) opts.transparent = true;
      if (opts.backgroundAlpha === undefined) opts.backgroundAlpha = 0;
      if (opts.backgroundColor === undefined) opts.backgroundColor = 0x000000;
      return opts;
    }
    function wrapCtor(Ctor) {
      if (typeof Ctor !== 'function' || Ctor.__otBg) return Ctor;
      var W = function (a, b, c) { return new Ctor(a, b, withTransparent(c)); };
      W.prototype = Ctor.prototype;
      W.__otBg = true;
      return W;
    }
    try {
      if (P.WebGLRenderer) P.WebGLRenderer = wrapCtor(P.WebGLRenderer);
      if (P.CanvasRenderer) P.CanvasRenderer = wrapCtor(P.CanvasRenderer);
      if (typeof P.autoDetectRenderer === 'function' && !P.autoDetectRenderer.__otBg) {
        var origAuto = P.autoDetectRenderer;
        var wAuto = function (w, h, opts) { return origAuto.call(P, w, h, withTransparent(opts)); };
        wAuto.__otBg = true;
        P.autoDetectRenderer = wAuto;
      }
      if (typeof P.Application === 'function' && !P.Application.__otBg) {
        var OrigApp = P.Application;
        var WApp = function (opts) { return new OrigApp(withTransparent(opts)); };
        WApp.prototype = OrigApp.prototype;
        WApp.__otBg = true;
        P.Application = WApp;
      }
      bgState.patched = true;
    } catch (e) { /* другая версия PIXI — не критично */ }
    return bgState.patched;
  }

  // Если рендерер уже создан (хук опоздал к PIXI) — пробуем включить
  // прозрачность на живом объекте (v5 читает backgroundAlpha при clear).
  function bgMakeRendererTransparent() {
    try {
      var G = window.Graphics;
      if (!G) return;
      var r = (G._app && G._app.renderer) || G._renderer;
      if (!r) return;
      if (typeof r.backgroundAlpha === 'number') r.backgroundAlpha = 0;
      if ('transparent' in r) r.transparent = true;
      if (Array.isArray(r._backgroundColorRgba)) r._backgroundColorRgba[3] = 0;
    } catch (e) { /* молчим */ }
  }

  function bgEnsureLayers() {
    if (!bgActive()) return true;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return true;
    var body = document.body || document.documentElement;
    if (!body) return false;
    var canvas = null;
    try {
      canvas = document.querySelector('#gameCanvas') || document.querySelector('#GameCanvas') ||
        document.querySelector('#innerRect');
    } catch (e) { canvas = null; }
    // Страница и канвас прозрачные — фон за канвасом просвечивает.
    try {
      document.documentElement.style.background = 'transparent';
      document.body.style.background = 'transparent';
      if (canvas && canvas.style) {
        canvas.style.background = 'transparent';
        if (!canvas.style.zIndex) canvas.style.zIndex = '1';
      }
    } catch (e) { /* молчим */ }

    if (!bgState.root) {
      var root = document.createElement('div');
      root.id = 'ot-bg-root';
      var rs = root.style;
      rs.position = 'fixed'; rs.top = '0'; rs.left = '0'; rs.right = '0'; rs.bottom = '0';
      rs.zIndex = '0'; rs.pointerEvents = 'none'; rs.overflow = 'hidden';
      rs.background = 'transparent';
      var base = document.createElement('div');
      base.id = 'ot-bg-base';
      base.style.position = 'absolute'; base.style.top = '0'; base.style.left = '0';
      base.style.right = '0'; base.style.bottom = '0';
      root.appendChild(base);
      var img = document.createElement('div');
      img.id = 'ot-bg-image';
      img.style.position = 'absolute';
      img.style.backgroundRepeat = 'no-repeat';
      img.style.backgroundPosition = 'center center';
      img.style.backgroundSize = 'cover';
      img.style.willChange = 'transform';
      root.appendChild(img);
      bgState.root = root; bgState.base = base; bgState.image = img;
      // В DOM — ПЕРЕД канвасом (канвас рисуется поверх; z-index добит).
      try {
        if (canvas && canvas.parentNode) canvas.parentNode.insertBefore(root, canvas);
        else body.appendChild(root);
      } catch (e2) { try { body.appendChild(root); } catch (e3) { /* молчим */ } }
    }

    // Применяем конфиг (идемпотентно — безопасно звать на каждом тике).
    var c = BG_CFG || {};
    var color = String(c.color || '#0b0d12');
    var gradient = String(c.gradient || '');
    var blur = bgNum(c.blur, 0, 40, 0);
    var opacity = bgNum(c.opacity, 0, 100, 60);
    var strength = bgNum(c.parallaxStrength, 0, 80, 12);
    var parallax = c.parallax !== false && strength > 0;

    var bs = bgState.base.style;
    bs.backgroundColor = color;
    bs.backgroundImage = gradient || 'none';
    bgState.root.style.opacity = String(opacity / 100);

    var is = bgState.image.style;
    var margin = Math.ceil(strength + blur * 2 + 4);
    is.top = '-' + margin + 'px'; is.left = '-' + margin + 'px';
    is.right = '-' + margin + 'px'; is.bottom = '-' + margin + 'px';
    if (BG_IMAGE) {
      is.display = 'block';
      is.backgroundImage = 'url("' + String(BG_IMAGE).replace(/"/g, '%22') + '")';
    } else {
      is.display = 'none';
      is.backgroundImage = 'none';
    }
    is.filter = blur > 0 ? 'blur(' + blur + 'px)' : 'none';
    try {
      is.webkitBackdropFilter = blur > 0 ? 'blur(' + blur + 'px)' : 'none';
      is.backdropFilter = blur > 0 ? 'blur(' + blur + 'px)' : 'none';
    } catch (e) { /* старый движок */ }

    bgState.parallax = !!parallax;
    bgState.strength = strength;
    bgState.layers = 2;
    bgBindParallax();
    if (!bgState.parallax) {
      bgState.tx = 0; bgState.ty = 0; bgState.cx = 0; bgState.cy = 0;
      bgState.image.style.transform = 'none';
    }
    if (!bgState.logged) {
      bgState.logged = true;
      window.__otBg = {
        enabled: true, layers: 2, color: color, gradient: gradient,
        hasImage: !!BG_IMAGE, blur: blur, opacity: opacity,
        parallax: !!parallax, strength: strength
      };
      try {
        bootLog('bg: layers=2 color=' + color + ' gradient=' + (gradient ? 'yes' : 'no') +
          ' image=' + (BG_IMAGE ? String(BG_IMAGE).slice(0, 80) : 'no') +
          ' blur=' + blur + ' opacity=' + opacity + ' parallax=' + (parallax ? strength : 0));
      } catch (e) { /* молчим */ }
    }
    return true;
  }

  // Параллакс: mousemove -> цель (-1..1), rAF-шаг сглаживает и двигает
  // слой картинки на strength px (в сторону, обратную курсору).
  function bgStep() {
    bgState.raf = 0;
    if (!bgActive() || !bgState.parallax || !bgState.image) return;
    var k = 0.18;
    bgState.cx += (bgState.tx - bgState.cx) * k;
    bgState.cy += (bgState.ty - bgState.cy) * k;
    var s = bgState.strength || 0;
    var x = -bgState.cx * s, y = -bgState.cy * s;
    bgState.image.style.transform = 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0)';
    if (Math.abs(bgState.tx - bgState.cx) > 0.002 || Math.abs(bgState.ty - bgState.cy) > 0.002) {
      if (typeof window.requestAnimationFrame === 'function') {
        bgState.raf = window.requestAnimationFrame(bgStep);
      }
    }
  }
  function bgBindParallax() {
    if (bgState.bound) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    bgState.bound = true;
    window.addEventListener('mousemove', function (ev) {
      if (!bgActive() || !bgState.parallax) return;
      var w = window.innerWidth || 1, h = window.innerHeight || 1;
      bgState.tx = ((ev && ev.clientX) || 0) / w * 2 - 1;
      bgState.ty = ((ev && ev.clientY) || 0) / h * 2 - 1;
      if (!bgState.raf && typeof window.requestAnimationFrame === 'function') {
        bgState.raf = window.requestAnimationFrame(bgStep);
      }
    });
  }
  function bgInit() {
    if (!bgActive()) return true;
    bgPatchPixi();
    var ok = bgEnsureLayers();
    if (ok) bgMakeRendererTransparent();
    return ok;
  }
  // MV: PIXI грузится до хука — патчим сразу. MZ: ждём pixi.js быстрым
  // опросом (50 мс, до 30 с) и заодно перекладываем слои под канвас.
  if (bgActive()) {
    bgInit();
    var bgTries = 0;
    var bgIv = setInterval(function () {
      bgPatchPixi();
      if (typeof document !== 'undefined' && document.body) bgEnsureLayers();
      bgMakeRendererTransparent();
      if ((bgState.patched && bgState.layers) || ++bgTries > 600) clearInterval(bgIv);
    }, 50);
  }
  //  — оверлей-«плашка»: env-флаг OT_OVERLAY=1 ставит сервер
  // при запуске игры (server/index.js → launchGame extraEnv). Хук шлёт
  // последнюю переведённую строку fire-and-forget fetch'ем на
  // /api/overlay/push; окно public/overlay.html опрашивает /api/overlay/last.
  // Стратегия и протокол — hooks/overlay/README.md.
  var OVERLAY = false;
  try { OVERLAY = ((require('process').env.OT_OVERLAY || '') === '1'); } catch (e) { /* нет env */ }
  // 0.87: коалесценция overlayPush (M-04) — один запрос в полёте, последний
  // текст ждёт в overlayQueued, одинаковые подряд не шлём, unhandled rejections гасим.
  var overlayBusy = false;
  var overlayQueued = null;   // последний текст, пришедший во время запроса
  var overlayLast = null;     // последний отправленный текст (дедуп)
  // 0.90: поколение показанной реплики — поздний перевод старой строки не
  // перезаписывает оверлей свежей (F-13).
  var overlayGen = 0;
  var overlayReqGen = {};     // текст -> поколение показа (translate())
  function overlayPush(text) {
    if (!OVERLAY || !text) return;
    if (overlayBusy) { overlayQueued = text; return; }
    if (text === overlayLast) return;
    overlayBusy = true;
    overlayLast = text;
    var overlayDone = function () {
      overlayBusy = false;
      var next = overlayQueued;
      overlayQueued = null;
      if (next !== null && next !== overlayLast) overlayPush(next);
    };
    try {
      var p = fetch(BRIDGE + '/api/overlay/push', {
        method: 'POST',
        headers: hookHeaders({ 'Content-Type': 'text/plain' }), // text/plain evitaет CORS-preflight
        body: JSON.stringify({ text: text, gameExe: GAME_EXE })
      });
      if (p && typeof p.catch === 'function') p.catch(function () { /* оверлей не критичен */ }).then(overlayDone, overlayDone);
      else overlayDone();
    } catch (e) { overlayDone(); /* молчим — оверлей не критичен для диалога */ }
  }
  // : подмена локали — после env-констант (bootLog пишет в папку
  // игры через GAME_EXE) но всё ещё до main.js (весь IIFE синхронен).
  forceLocale();
  beacon({ exe: GAME_EXE, info: { stage: 'boot', req: typeof require, href: location.href, node: hasNode, locale: window.__otLocale || '' } });
  bootLog('boot href=' + location.href + ' gameExe=' + GAME_EXE);

  // ============================================================
  //  — масштаб шрифта игры. Env OT_FONT_SCALE (проценты
  // 50..200) ставит сервер при запуске (server/index.js → launchGame
  // extraEnv). Разведка: CSS zoom на body/#innerRect ОТВЕРГНУТ — MV
  // рисует текст в <canvas>, zoom растянул бы растри (мыло) и рассинхронизировал
  // бы координаты мыши. Шов: RMMZ задаёт this.fontSize как own-свойство
  // в Bitmap.prototype.initialize, поэтому после оригинального initialize
  // подменяем fontSize на instance-аксессор: setter запоминает «сырой»
  // размер, getter отдаёт масштабированный. Все читатели (drawTextEx,
  // _makeFontNameText, resetFontSettings → contents.fontSize =
  // mainFontSize()) получают уже масштабированное значение — текст
  // перерисовывается чётко, координаты не плывут.
  // ============================================================
  var FONT_SCALE = 1;
  try {
    var _mfs = parseInt(require('process').env.OT_FONT_SCALE, 10);
    if (_mfs >= 50 && _mfs <= 200) FONT_SCALE = _mfs / 100;
  } catch (e) { /* нет env или нет node-интеграции — масштаб 100% */ }
  // : живая смена размера/семейства без перезапуска. Хук опрашивает
  // GET /api/game/font?gameExe=... (server/index.js) раз в 2 с. Изменение
  // fontScale обновляет FONT_SCALE (аксессоры fontSize/lineHeight читают
  // переменную на каждом обращении) и перерисовывает окна сцены. Семейство
  // в MV/MZ — это gamefont.css + ot_cyrillic.ttf (их готовит installFontPack
  // при запуске), поэтому смена семейства применяется со следующего запуска
  // (live — best-effort перечитывание CSS-линка, если файл уже обновлён).
  var fontLive = { polled: false, family: '' };

  // Прогрев @font-face игры (gamefont.css): canvas-текст берёт шрифт из
  // document.fonts, но Chromium грузит face лениво (при первом использовании
  // в DOM). Без прогрева первые окна рисуются оригинальным/фолбэк-шрифтом,
  // пока face не догрузится. face.load() запускает загрузку всех объявленных
  // face, включая наш кириллический unicode-range.
  function preloadGameFonts() {
    try {
      if (typeof document === 'undefined') return;
      var fs = document.fonts;
      if (!fs) return;
      if (typeof fs.forEach === 'function') {
        fs.forEach(function (face) {
          try { if (face && face.status === 'unloaded' && typeof face.load === 'function') face.load(); } catch (e) { /* noop */ }
        });
      }
    } catch (e) { /* старый Chromium — не критично */ }
  }

  function wrapFontScale() {
    // Аксессор ставится ВСЕГДА (даже при старте 100%): масштаб может
    // прийти live через /api/game/font, и уже созданные Bitmap должны
    // подхватить его без перезапуска (getter читает FONT_SCALE динамически).
    var B = window.Bitmap;
    if (!B || !B.prototype) return false; // класс ещё не загружен — ждём
    if (B.prototype.__otFontScaled) return true; // уже обёрнут
    var origInit = B.prototype.initialize;
    if (typeof origInit !== 'function') return false;
    B.prototype.initialize = function (width, height) {
      origInit.call(this, width, height);
      // __otFontScaled на прототипе — проверяем именно own-свойство инстанса,
      // иначе наследуемый маркер прототипа отключал бы аксессор вообще везде.
      if (Object.prototype.hasOwnProperty.call(this, '__otFontAcc')) return;
      var raw = Number(this.fontSize); // own-свойство из оригинального initialize
      if (!isFinite(raw)) raw = 0;
      Object.defineProperty(this, 'fontSize', {
        configurable: true,
        get: function () { return raw > 0 ? Math.max(1, Math.round(raw * FONT_SCALE)) : raw; },
        set: function (v) { var n = Number(v); raw = isFinite(n) ? n : 0; }
      });
      this.__otFontAcc = true;
      if (FONT_SCALE !== 1) this.__otFontScaled = true; // 100% — без маркера масштаба
    };
    B.prototype.__otFontScaled = true;
    if (FONT_SCALE !== 1) bootLog('font: scale=' + FONT_SCALE + ' (Bitmap.prototype.fontSize accessor)');
    return true;
  }

  // Высота строки: в MV/MZ Window_Base.prototype.lineHeight по умолчанию
  // константа 36px (не зависит от fontSize). При масштабе >100% строки
  // накладываются (28px*1.5=42 > 36). Масштабируем lineHeight тем же
  // коэффициентом, если оригинал не привязан к fontSize (иначе двойной
  // масштаб: fontSize-геттер уже масштабирован).
  function wrapLineHeight() {
    // Ставится всегда (как и fontSize-аксессор): масштаб может измениться
    // live, обёртка умножает на текущий FONT_SCALE при каждом вызове.
    var WB = window.Window_Base;
    if (!WB || !WB.prototype || typeof WB.prototype.lineHeight !== 'function') return false;
    if (WB.prototype.__otLineHeightScaled) return true;
    var orig = WB.prototype.lineHeight;
    var src = '';
    try { src = Function.prototype.toString.call(orig); } catch (e) { src = ''; }
    if (/fontSize/.test(src)) {
      // Плагин уже считает lineHeight от fontSize — он масштабируется сам.
      WB.prototype.__otLineHeightScaled = true;
      return true;
    }
    WB.prototype.lineHeight = function () {
      var lh = orig.apply(this, arguments);
      if (typeof lh !== 'number' || !isFinite(lh)) return lh;
      return Math.max(1, Math.round(lh * FONT_SCALE));
    };
    WB.prototype.__otLineHeightScaled = true;
    if (FONT_SCALE !== 1) bootLog('font: lineHeight x' + FONT_SCALE + ' (Window_Base.prototype.lineHeight)');
    return true;
  }

  // ============================================================
  //  — живая смена шрифта: опрос /api/game/font + перерисовка окон.
  // ============================================================
  // Окна текущей сцены: дерево children/_children (окна лежат в
  // WindowLayer) + запасные ссылки сцены на окно сообщений/прокрутки.
  function fontSceneWindows() {
    var out = [];
    try {
      var sc = window.SceneManager && window.SceneManager._scene;
      if (!sc) return out;
      function add(w) { if (w && out.indexOf(w) < 0) out.push(w); }
      (function collect(node, depth) {
        if (!node || depth > 4) return;
        var ch = node.children || node._children || [];
        for (var i = 0; i < ch.length; i++) {
          var c = ch[i];
          if (!c) continue;
          add(c);
          if ((c.children && c.children.length) || (c._children && c._children.length)) collect(c, depth + 1);
        }
      })(sc, 0);
      if (sc._messageWindow) add(sc._messageWindow);
      if (sc._scrollTextWindow) add(sc._scrollTextWindow);
    } catch (e) { /* сцена не готова */ }
    return out;
  }

  // Перерисовка окон после смены масштаба: Window_Message сбрасывает
  // _textState и перезапускает показ текущей реплики (startMessage),
  // остальные — resetFontSettings + refresh (текст перерисовывается
  // новым fontSize/lineHeight из динамических аксессоров).
  function fontRedrawWindows() {
    var wins = fontSceneWindows();
    var msgActive = false;
    try {
      var gm = window.$gameMessage;
      msgActive = !!(gm && gm._texts && gm._texts.length);
    } catch (e) { msgActive = false; }
    for (var i = 0; i < wins.length; i++) {
      var w = wins[i];
      if (!w) continue;
      try {
        if (typeof w.startMessage === 'function' && w._textState) {
          w._textState = null;
          if (msgActive) w.startMessage();
          continue;
        }
        if (typeof w.resetFontSettings === 'function') {
          try { w.resetFontSettings(); } catch (e) { /* noop */ }
        }
        if (typeof w.refresh === 'function') w.refresh();
      } catch (e) { /* окно закрыто/не готово */ }
    }
  }

  // Best-effort live-смена семейства: gamefont.css и ot_cyrillic.ttf
  // обновляет installFontPack при запуске. Если файл на диске уже новый,
  // перечитываем CSS-линк с cache-buster'ом и догружаем faces; иначе
  // смена семейства применится при следующем запуске игры.
  function reloadMvGamefont() {
    try {
      var doc = document;
      if (!doc || typeof doc.getElementsByTagName !== 'function') return false;
      var links = doc.getElementsByTagName('link') || [];
      var hit = false;
      for (var i = 0; i < links.length; i++) {
        var ln = links[i];
        var href = '';
        try { href = (ln && ln.getAttribute) ? (ln.getAttribute('href') || '') : ''; } catch (e) { href = ''; }
        if (!href || !/gamefont\.css/i.test(href)) continue;
        var base = href.replace(/[?&]ot=\d+/, '');
        ln.setAttribute('href', base + (base.indexOf('?') >= 0 ? '&' : '?') + 'ot=' + Date.now());
        hit = true;
      }
      if (hit) preloadGameFonts();
      return hit;
    } catch (e) { return false; }
  }

  function applyFontSettings(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    var pct = parseInt(cfg.fontScale, 10);
    if (!(pct >= 50 && pct <= 200)) pct = 100;
    var newScale = pct / 100;
    var family = String(cfg.fontFamily || '');
    var changed = false;
    if (newScale !== FONT_SCALE) {
      FONT_SCALE = newScale;
      changed = true;
      bootLog('font: live scale=' + pct + '%');
    }
    if (!fontLive.polled) {
      // При запуске семейство уже применил installFontPack — это база.
      fontLive.polled = true;
      fontLive.family = family;
    } else if (family !== fontLive.family) {
      fontLive.family = family;
      reloadMvGamefont();
      changed = true;
      bootLog('font: family -> ' + (family || '(default)') +
        ' (gamefont.css; live — если файл уже обновлён, иначе со след. запуска)');
    }
    try {
      window.__otFont = { scale: FONT_SCALE, scalePct: pct, family: fontLive.family, live: true };
    } catch (e) { /* noop */ }
    if (changed) fontRedrawWindows();
  }

  function fontTick() {
    try {
      var p = fetch(BRIDGE + '/api/game/font?gameExe=' + encodeURIComponent(GAME_EXE || ''), { method: 'GET', headers: hookHeaders() });
      if (!p || typeof p.then !== 'function') return; // нет fetch/тестовая песочница
      p.then(function (r) { return (r && typeof r.json === 'function') ? r.json() : null; })
        .then(function (j) { if (j) applyFontSettings(j); })
        .catch(function () { /* мост недоступен — следующий тик */ });
    } catch (e) { /* молчим */ }
  }

  // ============================================================
  //  — читы. Сервер пишет data/cheats/<sha1(exe)>.json
  // (POST /api/cheats/apply), а launch.js кладёт путь к нему в env
  // OT_CHEAT_FILE процесса игры. Хук читает файл при boot и
  // перепроверяет раз в 2 секунды: файл изменился ИЛИ появился новый
  // $gameVariables (новая игра/загрузка сейва) — исполняет команды
  // через eval в странице ($gameVariables.setValue(...),
  // $gameParty.gainGold(...) и т.п.).
  // ============================================================
  var CHEAT_FILE = envOf('OT_CHEAT_FILE') || '';
  var cheatLastRaw = null;  // сырое содержимое последнего применения
  var cheatGV = null;       // инстанс $gameVariables, на который применяли
  function cheatTick() {
    if (!CHEAT_FILE || !hasNode) return;
    var raw = null;
    try { raw = require('fs').readFileSync(CHEAT_FILE, 'utf8'); } catch (e) { raw = null; }
    if (raw == null) { cheatLastRaw = null; return; }   // файла нет — ждём появления
    var gv = window.$gameVariables;
    if (!gv) return;                                    // игра ещё не создала переменные
    if (raw === cheatLastRaw && gv === cheatGV) return; // ничего не изменилось
    var doc = null;
    try { doc = JSON.parse(raw); } catch (e) { return; }
    var cmds = (doc && Array.isArray(doc.commands)) ? doc.commands : [];
    var ok = 0;
    for (var i = 0; i < cmds.length; i++) {
      try { (0, eval)(cmds[i]); ok++; } catch (e) { bootLog('cheat cmd error: ' + cmds[i] + ' -> ' + e); }
    }
    cheatLastRaw = raw;
    cheatGV = gv;
    bootLog('cheat: applied ' + ok + '/' + cmds.length + ' commands (preset: ' + ((doc && doc.preset) || '') + ')');
  }
  if (CHEAT_FILE) {
    bootLog('cheat: watching ' + CHEAT_FILE);
    cheatTick();
    setInterval(cheatTick, 2000);
  }

  // ============================================================
  //  (6a) — eval-мост живой игры (server/evalmv.js).
  // Раз в ~1.5 с хук опрашивает GET /api/game/commands?gameExe=...
  // (синхронный XHR, как mapperLoad), исполняет пришедший JS-код в
  // контексте страницы (new Function с явными аргументами
  // $gameVariables/$gamePlayer/$gameParty/$gameMap/$gameTemp) и шлёт
  // JSON-результат POST /api/game/commands/result {id, ok, result|error}.
  // ============================================================
  var EVAL_NAMES = ['$gameVariables', '$gamePlayer', '$gameParty', '$gameMap', '$gameTemp'];
  function evalGlobalVar(name) {
    try { return (0, eval)(name); } catch (e) { return undefined; }
  }
  function evalJsonSafe(v) {
    if (v === undefined) return null;
    if (typeof v === 'function') return '[function]';
    if (typeof v === 'number' && !isFinite(v)) return String(v);
    try {
      var s = JSON.stringify(v);
      if (s !== undefined) return JSON.parse(s);
    } catch (e) { /* циклы/BigInt — отдаём строкой */ }
    return String(v);
  }
  function runEvalCode(code) {
    try {
      var vals = [];
      for (var i = 0; i < EVAL_NAMES.length; i++) vals.push(evalGlobalVar(EVAL_NAMES[i]));
      // new Function: тело функции — код может использовать return.
      var fn = new Function(EVAL_NAMES.join(','), String(code == null ? '' : code));
      var res = fn.apply(window, vals);
      return { ok: true, result: evalJsonSafe(res) };
    } catch (e) {
      return { ok: false, error: String(e && e.stack ? e.stack : e).slice(0, 2000) };
    }
  }
  var evalGuardLogged = false;
  var cmdBusy = false;
  // 0.91: сигнал готовности игры для сервера (/api/hook/ready) — уходит, когда
  // движок уже создал игровые объекты и активную сцену. Отличает настоящий
  // запуск от preload-hello (например, при ошибке скриптов/модалке).
  var OTH_READY_SENT = false;
  var othReadyFc0 = null;
  var othReadyT0 = 0;
  function otSendReady() {
    if (OTH_READY_SENT) return;
    try {
      if (!(window.$gameVariables || window.$gameParty || window.$gamePlayer)) return;
      if (!window.SceneManager || !SceneManager._scene) return;
      // 0.91: готовность — только когда реально идёт главный цикл (frameCount
      // растёт), а не просто созданы объекты (модалка/ошибка скрипта).
      var fcNow = (window.Graphics && typeof Graphics.frameCount === 'number') ? Graphics.frameCount : -1;
      if (fcNow < 0) return;
      if (othReadyFc0 === null) { othReadyFc0 = fcNow; othReadyT0 = Date.now(); return; }
      if (fcNow <= othReadyFc0) return;
      OTH_READY_SENT = true;
      var eng = 'mv';
      try { if (window.Utils && Utils.RPGMAKER_NAME) eng = String(Utils.RPGMAKER_NAME).toLowerCase(); } catch (eEn) { /* noop */ }
      var scn = '';
      try { scn = (SceneManager._scene.constructor && SceneManager._scene.constructor.name) || ''; } catch (eSc) { /* noop */ }
      bridgePostAsync('/api/hook/ready', {
        exe: GAME_EXE, version: '0.93', engine: eng,
        info: { stage: 'scene', scene: scn, engine: eng, version: '0.93', via: 'mv-hook' }
      }, true);
      try { bootLog('ready: scene ' + scn + ' engine ' + eng); } catch (eBg) { /* noop */ }
    } catch (e) { /* noop */ }
  }
  // 0.90: асинхронный опрос очереди eval-моста (без sync XHR). В окружениях
  // без рабочего fetch — легаси-путь на асинхронном XMLHttpRequest.
  function commandTick() {
    try { otSendReady(); } catch (eR) { /* noop */ }
    // Объекты игры ($gameVariables и пр.) появляются после Scene_Boot —
    // на ранних экранах их может не быть. Не блокируем опрос: пусть команда
    // попадёт в очередь и вернёт честную ошибку выполнения (клиент увидит
    // её в логе), иначе команда молча «зависает» в pending.
    if (!evalGuardLogged && !window.$gameVariables && !window.$gameParty && !window.$gamePlayer) {
      evalGuardLogged = true;
      try { bootLog('eval: игровые объекты ещё не созданы (ждём Scene_Boot)'); } catch (e) { /* нет bootLog */ }
    }
    if (cmdBusy) return;
    cmdBusy = true;
    var url = BRIDGE + '/api/game/commands?gameExe=' + encodeURIComponent(GAME_EXE || '');
    var done = function () { cmdBusy = false; };
    var guardTimer = null;
    var clearGuard = function () {
      if (guardTimer !== null) { try { if (typeof clearTimeout === 'function') clearTimeout(guardTimer); } catch (eG) { /* noop */ } guardTimer = null; }
    };
    try { guardTimer = setTimeout(function () { clearGuard(); done(); }, 3500); } catch (eGt) { guardTimer = null; }

    function handleDoc(doc) {
      var cmds = (doc && Array.isArray(doc.commands)) ? doc.commands : [];
      for (var i = 0; i < cmds.length; i++) {
        var c = cmds[i];
        if (!c || !c.id) continue;
        var out = runEvalCode(c.code);
        var payload = { id: String(c.id), gameExe: GAME_EXE, ok: !!out.ok };
        if (out.ok) payload.result = out.result;
        else payload.error = out.error;
        try { bridgePostAsync('/api/game/commands/result', payload, true); } catch (e) { /* молчим */ }
      }
    }

    var p = null;
    var opts = { method: 'GET', headers: hookHeaders() };
    var ctrl = null, timer = null;
    if (typeof AbortController === 'function') {
      try {
        ctrl = new AbortController();
        opts.signal = ctrl.signal;
        timer = setTimeout(function () { try { ctrl.abort(); } catch (eA) { /* noop */ } }, 3000);
      } catch (eAc) { ctrl = null; timer = null; }
    }
    var clearTimer = function () {
      if (timer !== null) { try { if (typeof clearTimeout === 'function') clearTimeout(timer); } catch (eT) { /* noop */ } timer = null; }
    };
    try { p = fetch(url, opts); } catch (e) { p = null; }
    if (!p || typeof p.then !== 'function') {
      clearTimer(); clearGuard(); done();
      xhrGetJson(url, function (doc) { handleDoc(doc); });
      return;
    }
    p.then(function (r) { return (r && typeof r.json === 'function') ? r.json() : null; })
      .then(function (doc) { handleDoc(doc); })
      .catch(function () { /* мост недоступен — следующий тик */ })
      .then(function () { clearTimer(); clearGuard(); done(); }, function () { clearTimer(); clearGuard(); done(); });
  }
  // Легаси-фолбэк GET (старый Chromium/тестовые заглушки без Promise-fetch):
  // XMLHttpRequest в АСИНХРОННОМ режиме (третий аргумент open не false),
  // главный поток не блокируется; результат — в onload (или сразу, если
  // заглушка заполнила responseText синхронно).
  function xhrGetJson(url, cb) {
    try {
      var x = new XMLHttpRequest();
      x.open('GET', url);
      try { hookHeader(x); } catch (eH) { /* noop */ }
      var handled = false;
      function take() {
        if (handled) return;
        try {
          if (x.status === 200) {
            handled = true;
            var d = JSON.parse(x.responseText || '{}');
            if (cb) cb(d);
          }
        } catch (eP) { /* битый JSON — молчим */ }
      }
      try {
        x.onload = function () { take(); };
        x.onerror = function () { handled = true; };
      } catch (eL) { /* старый XHR */ }
      x.send();
      take();
    } catch (e) { /* мост недоступен */ }
  }

  function bridgePost(pathName, payloadObj, quiet) {
    var body = JSON.stringify(payloadObj);
    if (!quiet) bootLog('bridgePost ' + pathName + ' hasNode=' + hasNode + ' nodeExe=' + NODE_EXE + ' gameExe=' + GAME_EXE);
    // 0.90: легаси-транспорт только для окружений без рабочего fetch
    // (старый Chromium). execFileSync — для небольших тел (< 6000, лимит
    // argv Windows ~32 КБ); крупные тела шлёт bridgePostAsync через fetch.
    if (hasNode && body.length < 6000) {
      try {
        var out = require('child_process').execFileSync(
          NODE_EXE, ['-e', HELPER_SRC, BRIDGE + pathName, body, HOOK_TOKEN],
          { encoding: 'utf8', timeout: 3000, windowsHide: true });
        return out ? JSON.parse(out) : null;
      } catch (e) {
        beacon({ exe: GAME_EXE, info: { stage: 'node-fail', err: String(e), via: pathName } });
        return null;
      }
    }
    return null;
  }

  // 0.90: асинхронный POST в мост (fetch + AbortController 3 с), ошибки
  // гасим; cb(doc|null) вызывается всегда. Если fetch недоступен/заглушён —
  // легаси-фолбэк bridgePost (только мелкие тела).
  function bridgePostAsync(pathName, payloadObj, quiet, cb) {
    var body = JSON.stringify(payloadObj || {});
    if (!quiet) bootLog('bridgePostAsync ' + pathName);
    var finished = false;
    function finish(doc) {
      if (finished) return;
      finished = true;
      try { if (cb) cb(doc); } catch (eCb) { /* noop */ }
    }
    var ctrl = null, timer = null;
    var clearT = function () {
      if (timer !== null) { try { if (typeof clearTimeout === 'function') clearTimeout(timer); } catch (eT) { /* noop */ } timer = null; }
    };
    var opts = { method: 'POST', headers: hookHeaders({ 'Content-Type': 'text/plain' }), body: body };
    if (typeof AbortController === 'function') {
      try {
        ctrl = new AbortController();
        opts.signal = ctrl.signal;
        timer = setTimeout(function () { try { ctrl.abort(); } catch (eA) { /* noop */ } }, 3000);
      } catch (eAc) { ctrl = null; timer = null; }
    }
    var p = null;
    try { p = fetch(BRIDGE + pathName, opts); } catch (e) { p = null; }
    if (!p || typeof p.then !== 'function') {
      clearT();
      finish(bridgePost(pathName, payloadObj, quiet));
      return;
    }
    p.then(function (r) { return (r && typeof r.json === 'function') ? r.json() : null; })
      .then(function (doc) { clearT(); finish(doc); })
      .catch(function () { clearT(); finish(null); });
  }

  var pendingTr = {};   // текст -> true (идёт фоновый перевод)
  var failUntil = {};   // 0.90: негативный TTL (текст -> время, мс)
  var FAIL_TTL = 3000;  // 2–3 с: ошибка не кэшируется навсегда
  var TR_POOL = 4;      // 0.90: не более 4–6 параллельных fetch перевода
  var TR_TIMEOUT = 12000; // 10–15 с
  var trQueue = [];
  var trQueued = {};
  var trActive = 0;

  function otNow() { try { return Date.now(); } catch (e) { return (new Date()).getTime(); } }
  function failUntilActive(text) {
    var t = failUntil[text];
    if (!t) return false;
    if (t > otNow()) return true;
    delete failUntil[text];
    return false;
  }
  function failUntilSet(text) {
    failUntil[text] = otNow() + FAIL_TTL;
    var n = 0;
    for (var k in failUntil) { if (++n > 1000) { failUntil = {}; break; } }
  }
  function trEnqueue(text, prio) {
    if (!text || typeof text !== 'string') return;
    if (cache[text] !== undefined) return;
    if (trOutputGet(text)) return; // 0.91 (B2): это уже готовый перевод — не переводим повторно
    if (pendingTr[text] || trQueued[text]) return;
    if (failUntilActive(text)) return;
    trQueued[text] = true;
    if (prio) trQueue.unshift(text); else trQueue.push(text);
    trPump();
  }
  function trPump() {
    while (trActive < TR_POOL && trQueue.length > 0) {
      var t = trQueue.shift();
      if (!trQueued[t]) continue;
      delete trQueued[t];
      if (cache[t] !== undefined) continue;
      trStart(t);
    }
  }

  // Перевод строки. Попадание кэша — мгновенно; промах НЕ блокирует игру:
  // оригинал уходит в сообщение сразу, перевод приходит фоном и подменяет
  // текущую строку (mapperRerender / refreshMessageWindow).
  function translate(text) {
    if (!text) return text;
    // 0.91 (B2): строка — уже выданный перевод (например, из addCommand) —
    // возвращаем как есть, без повторного запроса к переводчику.
    if (trOutputGet(text)) return text;
    // 0.90: поколение показа — запоминаем, в какой «реплике» запрошен текст.
    overlayGen++;
    if (typeof text === 'string') overlayReqGen[text] = overlayGen;
    var dst = cache[text];
    if (dst) {
      overlayPush(dst); // : последняя строка в оверлей (и при попадании в кэш)
      return dst;
    }
    scheduleTranslate(text);
    return text;
  }

  // 0.90: перевод строки, которую рисуют прямо сейчас (drawText/drawTextEx).
  // Только кэш + негативный TTL; промах → фоновая очередь (оригинал в кадр).
  // Синхронного XHR здесь больше нет — игровой поток не блокируется (F-02).
  function syncTranslate(text) {
    if (!text || typeof text !== 'string') return text;
    if (trOutputGet(text)) return text; // 0.91 (B2): готовый перевод не переводим снова
    var c = cache[text];
    if (c !== undefined) return c === text ? text : c;
    if (!uiWant(text)) return text;
    if (failUntilActive(text)) return text;
    trEnqueue(text, true);
    return text;
  }

  function otApplyTranslation(text, dst) {
    // 0.90: оверлей обновляем только если эта строка всё ещё актуальна —
    // поздний ответ старой реплики не перезаписывает свежую (F-13).
    if (overlayReqGen[text] !== undefined && overlayReqGen[text] === overlayGen) overlayPush(dst);
    // 0.90: UI-callbacks забираем и чистим uiPending/uiSeen всегда (успех),
    // даже если перевод совпал с оригиналом.
    var cbs = uiPending[text];
    delete uiPending[text];
    delete uiSeen[text];
    if (dst === text) return;
    try {
      // copy-line должен копировать свежий перевод, а не оригинал из add().
      if (lastRaw === text) lastDst = dst;
      // Подмена на лету: MV-сообщение из нескольких строк собирается
      // отдельными add() — заменяем ВСЕ вхождения этой строки в _texts и
      // перерисовываем окно сообщения (раньше обновлялась только последняя).
      var replaced = false;
      try {
        var gm = window.$gameMessage;
        if (gm && gm._texts && gm._texts.length) {
          for (var i = 0; i < gm._texts.length; i++) {
            if (gm._texts[i] === text) { gm._texts[i] = dst; replaced = true; }
          }
        }
      } catch (e) { /* нет доступа */ }
      if (replaced) {
        try {
          // Обновляем окно НА МЕСТЕ (без startMessage): перерисовка
          // сохраняет позицию печати/паузу и не оставляет окно пустым.
          var win = mapperFindWindow();
          if (win) refreshMessageWindow(win);
        } catch (eW) { /* noop */ }
        // Катсцены «Show Scrolling Text» (Window_ScrollText) читают
        // $gameMessage.allText() один раз в startMessage — если окно уже
        // показывает эту строку, перерисовываем его с переводом.
        try {
          var sc = window.SceneManager && window.SceneManager._scene;
          var sw = sc && sc._scrollTextWindow;
          if (sw && sw._text && typeof sw.refresh === 'function' && String(sw._text).indexOf(text) >= 0) {
            var gm2 = window.$gameMessage;
            var all = (gm2 && typeof gm2.allText === 'function') ? gm2.allText() : ((gm2 && gm2._texts) || []).join('\n');
            if (all) { sw._text = all; sw.refresh(); }
          }
        } catch (eS) { /* нет окна прокрутки */ }
      } else if (lastRaw === text) {
        mapperRerender(dst);
      }
    } catch (e2) { /* noop */ }

    // 0.90: UI-callbacks (выборы/команды/подсказки) — по приходу перевода.
    if (cbs) {
      for (var c = 0; c < cbs.length; c++) { try { cbs[c](dst); } catch (eCb) { /* noop */ } }
    }
    try { refreshChoiceWindows(text); } catch (eRc) { /* noop */ }
    // 0.90: перерисовать окна, чьи списки ещё содержат оригинал (кэш уже
    // обновлён — sweepWindows подставит перевод и вызовет refresh).
    try { sweepWindows(); } catch (eSw) { /* noop */ }
    // 0.92: перерисовать окна без refresh (квесты/навыки/статус/сохранение/
    // настройки), которые рисуют текст напрямую через Bitmap.drawText:
    // перевод кэшируется, после debounce окна сцены получают refresh().
    try { scheduleSceneRefresh(); } catch (eSr) { /* noop */ }
  }

  function trStart(text) {
    trActive++;
    pendingTr[text] = true;
    var finished = false;
    var ctrl = null, timer = null;
    var clearTimer = function () {
      if (timer !== null) { try { if (typeof clearTimeout === 'function') clearTimeout(timer); } catch (eT) { /* noop */ } timer = null; }
    };
    function finish() {
      if (finished) return;
      finished = true;
      clearTimer();
      delete pendingTr[text];
      trActive--; if (trActive < 0) trActive = 0;
      trPump();
    }
    function fail() {
      if (finished) return;
      // 0.90: ошибка/тайм-аут — только негативный TTL (не кэшируем навсегда).
      failUntilSet(text);
      delete uiPending[text];
      delete uiSeen[text];
      finish();
    }
    try {
      var opts = {
        method: 'POST',
        headers: hookHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ text: text, gameExe: GAME_EXE })
      };
      if (typeof AbortController === 'function') {
        try {
          ctrl = new AbortController();
          opts.signal = ctrl.signal;
        } catch (eAc) { ctrl = null; }
      }
      // Тайм-аут 12 с: даже без AbortController строка не залипает в pending.
      try {
        timer = setTimeout(function () {
          if (ctrl) { try { ctrl.abort(); } catch (eA) { /* noop */ } }
          fail();
        }, TR_TIMEOUT);
      } catch (eTm) { timer = null; }
      var p = fetch(BRIDGE + '/api/game/translate', opts);
      if (!p || typeof p.then !== 'function') { fail(); return; }
      p.then(function (r) { return r.json(); }).then(function (j) {
        if (finished) return;
        // : ошибка движка (j.error) — не кэшируем оригинал как перевод.
        if (!j || j.error || !j.translated) { fail(); return; }
        var dst = j.translated;
        cacheSet(text, dst);
        delete failUntil[text];
        delete uiSeen[text];
        otApplyTranslation(text, dst);
        finish();
      }).catch(function () { fail(); });
    } catch (e) { fail(); }
  }

  // ============================================================
  //  — обновление окна сообщения НА МЕСТЕ при приходе перевода.
  // Перевод приходит асинхронно, когда окно уже печатает реплику или
  // ждёт ввода. Раньше здесь был `win._textState = null; win.startMessage()`:
  // startMessage → newPage → contents.clear() стирал нарисованное и
  // перезапускал печать с нуля, а при активной паузе (pause=true)
  // окно оставалось ПУСТЫМ до лишнего нажатия (updateInput ждёт триггер
  // раньше, чем updateMessage успевает что-то нарисовать). Теперь
  // перерисовываем содержимое синхронно (за один тик — без пустого
  // кадра), сохраняя позицию печати и состояние ожидания ввода.
  // ============================================================
  function otAllMessageText(gm) {
    try {
      if (gm && typeof gm.allText === 'function') return String(gm.allText() == null ? '' : gm.allText());
    } catch (e) { /* нет allText — fallback на _texts */ }
    var arr = (gm && gm._texts) || [];
    return arr.join('\n');
  }

  // Индекс в старом (оригинальном/частично переведённом) тексте → тот же
  // логический участок в новом тексте: по номеру строки (_texts) и доле
  // внутри строки. Переводы идут построчно, поэтому строки совпадают; если
  // строк стало меньше (перевод добавил \n) — пропорционально длине.
  function otMapMessageIndex(oldText, oldIndex, newText) {
    oldText = String(oldText == null ? '' : oldText);
    newText = String(newText == null ? '' : newText);
    if (oldIndex >= oldText.length) return newText.length;
    if (oldIndex <= 0) return 0;
    var before = oldText.slice(0, oldIndex);
    var parts = before.split('\n');
    var lineNo = parts.length - 1;
    var used = parts[lineNo].length;
    var lineStart = oldIndex - used;
    var oldLine = oldText.slice(lineStart).split('\n')[0] || '';
    var frac = oldLine.length ? used / oldLine.length : 0;
    var newLines = newText.split('\n');
    if (lineNo < newLines.length) {
      var idx = 0;
      for (var i = 0; i < lineNo; i++) idx += newLines[i].length + 1;
      idx += Math.round(Math.max(0, Math.min(1, frac)) * newLines[lineNo].length);
      return Math.min(idx, newText.length);
    }
    return Math.min(newText.length, Math.round((oldIndex / oldText.length) * newText.length));
  }

  // textState как в Window_Message.startMessage: MZ — createTextState,
  // MV — поле text через convertEscapeCharacters (вызывается на win).
  function otNewMessageTextState(win, text) {
    if (typeof win.createTextState === 'function') {
      var ts = win.createTextState(text, 0, 0, 0);
      try {
        if (typeof win.newLineX === 'function') ts.x = win.newLineX(ts);
      } catch (e) { /* плагин без newLineX */ }
      ts.startX = ts.x;
      return ts;
    }
    var mvTs = { index: 0 };
    mvTs.text = (typeof win.convertEscapeCharacters === 'function')
      ? win.convertEscapeCharacters(text)
      : String(text == null ? '' : text);
    return mvTs;
  }

  // Синхронно дорисовывает текст до stopIndex (страницы листаются как в
  // updateMessage: needsNewPage → newPage). Побочные startPause/startWait
  // от escape-символов не важны — итоговое состояние выставим после.
  function otPaintMessageTo(win, ts, stopIndex) {
    var guard = 0;
    while (ts.index < stopIndex && ts.index < ts.text.length) {
      if (typeof win.needsNewPage === 'function' && win.needsNewPage(ts)) {
        win.newPage(ts);
      }
      win.processCharacter(ts);
      if (++guard > 200000) break;
    }
    if (typeof win.flushTextState === 'function') {
      try { win.flushTextState(ts); } catch (e) { /* нет буфера */ }
    }
  }

  // Перерисовка открытого окна сообщения после подмены $gameMessage._texts.
  // false — окно не показывает сообщение (ещё не стартовало / уже закрыто);
  // движок сам прочитает обновлённый allText() в startMessage.
  function refreshMessageWindow(win) {
    try {
      var gm = window.$gameMessage;
      if (!gm || !gm._texts || !gm._texts.length) return false; // сообщение уже закрыто
      if (!win || !win.contents) return false;
      if (typeof win.isClosing === 'function' && win.isClosing()) return false;
      var oldTs = win._textState || null;
      var oldPause = !!win.pause;
      var subActive = false;
      try {
        subActive = typeof win.isAnySubWindowActive === 'function' && !!win.isAnySubWindowActive();
      } catch (e) { subActive = false; }
      // Окно ещё не начало показ или уже не показывает текст — не трогаем
      // и не перезапускаем (иначе закрытое сообщение переоткрылось бы).
      if (!oldTs && !oldPause && !subActive) return false;
      if (!oldTs && typeof win.openness === 'number' && win.openness <= 0) return false;
      if (typeof win.newPage !== 'function' || typeof win.processCharacter !== 'function') return false;

      var oldText = oldTs ? String(oldTs.text == null ? '' : oldTs.text) : '';
      var oldIndex = oldTs ? (oldTs.index || 0) : 0;
      var wasEnd = !oldTs; // ждёт ввода в конце (pause=true, _textState=null)

      var savedShowFast = !!win._showFast;
      var savedLineShowFast = !!win._lineShowFast;
      var savedWait = win._waitCount || 0;

      var prevTs = win._textState;
      var ts = otNewMessageTextState(win, otAllMessageText(gm));
      win._textState = ts;
      try {
        win.newPage(ts); // как движок: чистит contents, ставит лицо/имя
      } catch (e) {
        win._textState = prevTs;
        return false;
      }

      var target = wasEnd ? ts.text.length : otMapMessageIndex(oldText, oldIndex, ts.text);
      otPaintMessageTo(win, ts, target);

      // Лицо: newPage запускает асинхронную загрузку; если битмап уже в
      // кэше — рисуем сразу, чтобы не моргнуло на кадр.
      try {
        if (win._faceBitmap && typeof win._faceBitmap.isReady === 'function' &&
            win._faceBitmap.isReady() && typeof win.drawMessageFace === 'function') {
          win.drawMessageFace();
          win._faceBitmap = null;
        }
      } catch (e) { /* noop */ }

      win._showFast = savedShowFast;
      win._lineShowFast = savedLineShowFast;

      var atEnd = ts.index >= ts.text.length;
      if (atEnd) {
        win._textState = null;
        if (win._pauseSkip && !subActive) {
          // escape ^ — сообщение закрывается само (как в onEndOfText;
          // при активном подокне выбора startInput побеждает pauseSkip).
          win.pause = false;
          try { if (typeof win.terminateMessage === 'function') win.terminateMessage(); } catch (e) { /* noop */ }
          return true;
        }
        // Как onEndOfText: остаёмся в ожидании ввода (индикатор
        // продолжения Window рисует по this.pause). Игрок видит готовый
        // перевод и закрывает сообщение тем же нажатием, что и обычно.
        win.pause = (subActive && !oldPause) ? false : true;
        win._waitCount = savedWait;
      } else {
        // Середина сообщения: та же точка печати/паузы, что была до подмены.
        win.pause = oldPause;
        win._waitCount = savedWait;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function scheduleTranslate(text) {
    if (!text || typeof text !== 'string') return;
    // 0.90: единая фоновая очередь (дедуп, пул ≤4, AbortController 12 с,
    // негативный TTL 3 с). Результат применяет otApplyTranslation().
    trEnqueue(text, true);
  }

  // ============================================================
  //  — маппер контроллеров/клавиш.
  // Таблица «действие -> клавиша/геймпад/оси» живёт на сервере
  // (data/mappings.json; GET/POST /api/mapper). Хук тянет её при
  // загрузке и обновляет раз в 3 секунды, чтобы изменения привязок
  // из UI вступали в силу без перезапуска игры. Клавиши сверяются
  // по KeyboardEvent.code — он не зависит от раскладки («F2»,
  // «KeyA», «Space» одинаковы в RU и JA); комбинации — ещё и по
  // модификаторам (Ctrl/Alt/Shift/Meta совпадают с b.modifiers).
  // Геймпад — индекс кнопки 0..17 (строкой) + порог threshold;
  // оси — { index, sign, threshold } (|значение| >= threshold, фронт
  // с гистерезисом 0.2: отпускание при |значение| < threshold-0.2).
  // Опрос геймпадов каждые 200 мс.
  //
  // Действия:
  //   translate-toggle — перевод вкл/выкл; при включении перерисовывает
  //                      текущую строку через мост;
  //   translate-retry  — перевести текущую строку заново (refresh —
  //                      в обход кэша сервера);
  //   next-line        — следующая строка: симуляция Enter
  //                      (keyCode 13 -> Input 'ok', игра сама
  //                      двигает диалог);
  //   copy-line        — скопировать текущую строку в буфер обмена;
  //   overlay-toggle   — показать/скрыть оверлей-плашку (POST
  //                      /api/overlay/toggle; overlay.html опрашивает
  //                      /api/overlay/state).
  // Действие var-inc не добавлено (небезопасно — см. server/mapper.js).
  // ============================================================
  var mapperTable = null;   // действие -> { key, modifiers?, gamepad?, axes?, ... }
  var mapperOn = true;      // флаг перевода (translate-toggle)
  var mapperBusy = false;   // 0.90: busy-guard async mapperLoad
  var mapperGuardTimer = null;
  var lastRaw = '';         // оригинал последней строки (для перерисовки)
  var lastDst = '';         // её перевод (для copy-line)
  var padPrev = {};         // запаздывание кнопок: pad:button -> активное действие
  var axisPrev = {};        // запаздывание осей: pad:axis:sign:action -> bool

  function mapperLoad() {
    if (mapperBusy) return;
    mapperBusy = true;
    var url = BRIDGE + '/api/mapper?gameExe=' + encodeURIComponent(GAME_EXE || ''); // 0.87/T-06: профиль игры
    var clearGuard = function () {
      if (mapperGuardTimer !== null) { try { if (typeof clearTimeout === 'function') clearTimeout(mapperGuardTimer); } catch (eG) { /* noop */ } mapperGuardTimer = null; }
    };
    var done = function () { mapperBusy = false; clearGuard(); };
    try { mapperGuardTimer = setTimeout(function () { clearGuard(); mapperBusy = false; }, 3500); } catch (eGt) { mapperGuardTimer = null; }
    var apply = function (d) { if (d && d.mappings) mapperTable = d.mappings; };
    var opts = { method: 'GET', headers: hookHeaders() };
    var ctrl = null, timer = null;
    if (typeof AbortController === 'function') {
      try {
        ctrl = new AbortController();
        opts.signal = ctrl.signal;
        timer = setTimeout(function () { try { ctrl.abort(); } catch (eA) { /* noop */ } }, 3000);
      } catch (eAc) { ctrl = null; timer = null; }
    }
    var clearTimer = function () {
      if (timer !== null) { try { if (typeof clearTimeout === 'function') clearTimeout(timer); } catch (eT) { /* noop */ } timer = null; }
    };
    var p = null;
    try { p = fetch(url, opts); } catch (e) { p = null; }
    if (!p || typeof p.then !== 'function') {
      // легаси-фолбэк: асинхронный XHR (главный поток не блокируется)
      clearTimer(); clearGuard(); mapperBusy = false;
      xhrGetJson(url, function (d) { apply(d); });
      return;
    }
    p.then(function (r) { return (r && typeof r.json === 'function') ? r.json() : null; })
      .then(function (d) { apply(d); })
      .catch(function () { /* мост ещё не поднялся — повторим на следующем тике */ })
      .then(function () { clearTimer(); done(); }, function () { clearTimer(); done(); });
  }

  // Модификаторы события в каноническом порядке сервера (Ctrl/Alt/Shift/Meta).
  function mapperModsOf(ev) {
    var out = [];
    if (!ev) return out;
    if (ev.ctrlKey) out.push('Ctrl');
    if (ev.altKey) out.push('Alt');
    if (ev.shiftKey) out.push('Shift');
    if (ev.metaKey) out.push('Meta');
    return out;
  }

  function mapperSameMods(a, b) {
    a = a || []; b = b || [];
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // Клавиша/комбинация: код + точный набор зажатых модификаторов.
  function mapperActionForKey(code, ev) {
    if (!mapperTable || !code) return '';
    var mods = mapperModsOf(ev);
    for (var id in mapperTable) {
      var b = mapperTable[id];
      if (b && b.key && b.key === code && mapperSameMods(b.modifiers, mods)) return id;
    }
    return '';
  }

  // Кнопка/триггер геймпада: порог threshold (по умолчанию 0.5) —
  // аналоговые триггеры (value 0..1) срабатывают при value >= threshold.
  function mapperActionForPad(idx, value) {
    if (!mapperTable) return '';
    var v = (typeof value === 'number') ? value : 1;
    for (var id in mapperTable) {
      var b = mapperTable[id];
      if (b && b.gamepad != null && String(b.gamepad) !== '' && String(b.gamepad) === String(idx)) {
        var thr = (typeof b.threshold === 'number') ? b.threshold : 0.5;
        if (v >= thr) return id;
      }
    }
    return '';
  }

  // Окно сообщений для перерисовки: Scene_Map/Scene_Battle держат
  // _messageWindow; запасной путь — обход детей сцены.
  function mapperFindWindow() {
    try {
      var sc = window.SceneManager && SceneManager._scene;
      if (!sc) return null;
      if (sc._messageWindow) return sc._messageWindow;
      var kids = sc._children || sc.children || [];
      for (var i = 0; i < kids.length; i++) {
        if (kids[i] && kids[i].constructor && kids[i].constructor.name === 'Window_Message') return kids[i];
      }
    } catch (e) { /* SceneManager ещё неCreated */ }
    return null;
  }

  // Перерисовка текущей строки: подменяем последний текст в
  // $gameMessage и обновляем открытое окно сообщений НА МЕСТЕ (без
  // startMessage — сохраняются позиция печати и ожидание ввода).
  // Если окно ещё не начало показ/уже закрыто — не перезапускаем:
  // следующий startMessage сам прочитает обновлённый _texts.
  function mapperRerender(text) {
    try {
      var gm = window.$gameMessage;
      if (!gm || !gm._texts || !gm._texts.length) return false;
      gm._texts[gm._texts.length - 1] = text;
      lastDst = text; // перерисованная строка — теперь и «последний перевод»
      var win = mapperFindWindow();
      if (win && refreshMessageWindow(win)) return true;
    } catch (e) { /* окно не открыто — флаг сработает на следующей строке */ }
    return false;
  }

  function mapperRun(action) {
    if (action === 'translate-toggle') {
      mapperOn = !mapperOn;
      bootLog('mapper: translate-toggle -> ' + (mapperOn ? 'on' : 'off'));
      if (mapperOn && lastRaw) {
        // Перерисовка текущей строки через мост (кэш — быстрый путь).
        // 0.90: асинхронно, без блокировки кадра.
        var togText = lastRaw;
        bridgePostAsync('/api/game/translate', { text: togText, gameExe: GAME_EXE }, true, function (r) {
          try {
            if (r && r.translated) {
              cacheSet(togText, r.translated);
              mapperRerender(r.translated);
            } else {
              mapperRerender(togText);
            }
          } catch (eTr) { /* noop */ }
        });
      }
    } else if (action === 'translate-retry') {
      if (!lastRaw) return;
      // refresh: true — в обход кэша сервера, свежий перевод (асинхронно).
      var retryText = lastRaw;
      bridgePostAsync('/api/game/translate', { text: retryText, gameExe: GAME_EXE, refresh: true }, true, function (r) {
        try {
          if (r && r.translated) {
            cacheSet(retryText, r.translated);
            delete failUntil[retryText];
            mapperRerender(r.translated);
            if (overlayReqGen[retryText] === overlayGen) overlayPush(r.translated);
          }
        } catch (eRt) { /* noop */ }
      });
    } else if (action === 'next-line') {
      // Симуляция Enter: MV Input мапит keyCode 13 -> 'ok'
      // (Input.keyMapper в rpg_core.js), игра сама двинет диалог.
      try {
        if (window.Input && Input._onKeyDown) {
          Input._onKeyDown.call(Input, { keyCode: 13, preventDefault: function () {} });
          setTimeout(function () {
            try { Input._onKeyUp && Input._onKeyUp.call(Input, { keyCode: 13 }); } catch (e) { /* ок */ }
          }, 120);
        }
      } catch (e) { /* Input ещё не загружен */ }
    } else if (action === 'copy-line') {
      var t = lastDst || lastRaw;
      if (!t) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(t);
        } else {
          var ta = document.createElement('textarea');
          ta.value = t;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        bootLog('mapper: copy-line ok');
      } catch (e) { bootLog('mapper: copy-line fail: ' + e); }
    } else if (action === 'overlay-toggle') {
      // : показать/скрыть оверлей-плашку. Сервер переключает
      // visible, overlay.html прячет/показывает #plate по /api/overlay/state.
      // 0.90: асинхронно (легаси-фолбэк bridgePost, если fetch недоступен).
      bridgePostAsync('/api/overlay/toggle', {}, true, function (ov) {
        bootLog('mapper: overlay-toggle -> ' + ((ov && ov.visible === false) ? 'hidden' : 'shown'));
      });
    }
  }

  // Клавиатура: сверяем ev.code + модификаторы (не зависит от раскладки).
  // Событие не гасим — игра вправе легально использовать ту же клавишу.
  // Guard: vm-песочницы тестов дают document без addEventListener.
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', function (ev) {
      var action = mapperActionForKey(ev.code || '', ev);
      if (!action) return;
      bootLog('mapper: key ' + (ev.code || '') + ' -> ' + action);
      mapperRun(action);
    });
  }

  // Оси геймпада: фронт нажатия с гистерезисом. Для каждой привязки
  // { index, sign, threshold }: проекция val*sign >= threshold — фронт
  // (действие один раз), отпускание при val*sign < threshold-0.2
  // (минимум 0.2) — иначе дребезг на границе порога.
  function mapperAxisTick(p, padIndex) {
    if (!mapperTable || !p || !p.axes) return;
    for (var a = 0; a < p.axes.length; a++) {
      var val = Number(p.axes[a]) || 0;
      for (var id in mapperTable) {
        var b = mapperTable[id];
        if (!b || !b.axes || !b.axes.length) continue;
        for (var n = 0; n < b.axes.length; n++) {
          var ax = b.axes[n];
          if (!ax || Number(ax.index) !== a) continue;
          var sign = Number(ax.sign) < 0 ? -1 : 1;
          var thr = Number(ax.threshold) > 0 ? Number(ax.threshold) : 0.6;
          var rel = Math.max(0.2, thr - 0.2);
          var key = padIndex + ':' + a + ':' + sign + ':' + id;
          var proj = val * sign;
          if (!axisPrev[key]) {
            if (proj >= thr) {
              axisPrev[key] = true;
              bootLog('mapper: axis ' + a + (sign < 0 ? '-' : '+') + ' -> ' + id);
              mapperRun(id);
            }
          } else if (proj < rel) {
            axisPrev[key] = false;
          }
        }
      }
    }
  }

  // Геймпад: кнопки (фронт по активному действию/порогу) + оси, опрос
  // каждые 200 мс — как у JoyCon2Mapper у оригинала, но по таблице.
  setInterval(function () {
    try {
      var pads = (navigator.getGamepads && navigator.getGamepads()) || [];
      for (var i = 0; i < pads.length; i++) {
        var p = pads[i];
        if (!p) continue;
        var pi = p.index || 0;
        if (p.buttons) {
          for (var b = 0; b < p.buttons.length; b++) {
            var btn = p.buttons[b];
            var val = 0;
            if (btn) {
              if (typeof btn.value === 'number' && btn.value > 0) val = btn.value;
              else val = btn.pressed ? 1 : 0;
            }
            var activeKey = pi + ':' + b;
            var action = mapperActionForPad(b, val);
            if (action && padPrev[activeKey] !== action) {
              bootLog('mapper: gamepad button ' + b + ' -> ' + action);
              mapperRun(action);
            }
            padPrev[activeKey] = action || '';
          }
        }
        mapperAxisTick(p, pi);
      }
    } catch (e) { /* нет Gamepad API — молчим */ }
  }, 200);

  // Обновление таблицы: раз в 3 секунды, чтобы изменения привязок
  // из UI вступали в силу без перезапуска игры.
  mapperLoad();
  setInterval(mapperLoad, 3000);

  var helloBusy = false;
  function hello() {
    if (helloBusy) return;
    helloBusy = true;
    // Пробный перевод сквозь тот же канал — доказательство, что мост из
    // страницы игры работает end-to-end (0.90: без sync XHR).
    var probeResult = translate('こんにちは');
    var info = { title: document.title, node: hasNode, href: location.href, probe: probeResult, locale: window.__otLocale || '', version: '0.93' };
    // : отметка фона в hello-маркере (live-доказательство слоёв).
    if (bgActive()) info.bg = (window.__otBg && window.__otBg.layers) ? 'layers:' + window.__otBg.layers : 'on';
    bridgePostAsync('/api/hook/hello', { exe: GAME_EXE, info: info }, true, function () { helloBusy = false; });
  }

  function wrapWhenReady() {
    var GM = window.Game_Message;
    if (!GM || !GM.prototype || !GM.prototype.add) return false;
    // Уже обёрнут — это «готово» (true), иначе boot-цикл 100 мс не остановится
    // и будет крутиться до tries > 1200.
    if (GM.prototype.__otWrapped) return true;
    bootLog('wrap: Game_Message найден, ставлю перехват add/addChoice/setChoices');
    var origAdd = GM.prototype.add;
    GM.prototype.add = function (text, background) {
      // : помним оригинал и перевод последней строки — их
      // используют translate-toggle/translate-retry/copy-line маппера.
      // при mapperOn=false строка идёт в игру как есть (оригинал).
      lastRaw = String(text == null ? '' : text);
      var dst = mapperOn ? translate(text) : text;
      lastDst = dst;
      return origAdd.call(this, dst, background);
    };
    // MV/MZ: выборы приходят через setChoices(choices, default, cancel)
    // (Game_Interpreter.command102 → setupChoices → $gameMessage.setChoices),
    // а НЕ через addChoice. Строки лежат в _choices; окна (Window_ChoiceList)
    // читают их в makeCommandList/refresh — переводим массив асинхронно и
    // перерисовываем уже открытое окно выбора.
    if (GM.prototype.setChoices) {
      var origSetChoices = GM.prototype.setChoices;
      GM.prototype.setChoices = function (choices, defaultType, cancelType) {
        var ret = origSetChoices.call(this, choices, defaultType, cancelType);
        try { translateChoiceArray(choices); } catch (e) { /* noop */ }
        return ret;
      };
    }
    // addChoice есть у части плагинов/старых сборок (и в MZ-совместимых
    // плагинах): синхронный cache-hit + асинхронная подмена в _choices.
    if (GM.prototype.addChoice) {
      var origChoice = GM.prototype.addChoice;
      GM.prototype.addChoice = function (text) {
        var src = text;
        var v = (mapperOn && typeof text === 'string' && cache[text]) ? cache[text] : text;
        var ret = origChoice.call(this, v);
        try {
          if (mapperOn && typeof src === 'string' && !cache[src] && uiWant(src)) {
            var self = this;
            scheduleUiTranslate(src, function (dst) {
              try {
                var arr = self._choices;
                if (arr && arr.length) {
                  for (var i = 0; i < arr.length; i++) if (arr[i] === src) arr[i] = dst;
                }
                refreshChoiceWindows(src);
              } catch (e) { /* noop */ }
            });
          }
        } catch (e) { /* noop */ }
        return ret;
      };
    }
    // YEP MessageCore: своего addChoiceText нет — текст идёт через
    // addText → add (обёрнут выше), выборы — через setChoices → addCommand
    // (Window_ChoiceList.makeCommandList). Если сторонний плагин всё же
    // определил addChoiceText — оборачиваем как addChoice.
    if (GM.prototype.addChoiceText && GM.prototype.addChoiceText !== GM.prototype.addChoice) {
      var origAddChoiceText = GM.prototype.addChoiceText;
      GM.prototype.addChoiceText = function (text) {
        var src = text;
        var v = (mapperOn && typeof text === 'string' && cache[text]) ? cache[text] : text;
        var ret = origAddChoiceText.call(this, v);
        try {
          if (mapperOn && typeof src === 'string' && !cache[src] && uiWant(src)) {
            var self2 = this;
            scheduleUiTranslate(src, function (dst) {
              try {
                var arr = self2._choices;
                if (arr && arr.length) {
                  for (var i = 0; i < arr.length; i++) if (arr[i] === src) arr[i] = dst;
                }
                refreshChoiceWindows(src);
              } catch (e) { /* noop */ }
            });
          }
        } catch (e) { /* noop */ }
        return ret;
      };
    }
    GM.prototype.__otWrapped = true;
    hello();
    return true;
  }

  // ============================================================
  //  UI-текст: меню/команды/подсказки (New Game, Options, Continue…).
  // Game_Message-хук покрывает только реплики; заголовки меню и
  // подсказки идут через Window_Command.addCommand и Window_Help.setText.
  // АСИНХРОННО (как и диалоги): окно рисуется сразу с оригиналом, перевод
  // запрашивается фоном и, когда пришёл, подменяется в списке и окно
  // перерисовывается (refresh). Синхронный bridgePost на каждую строку
  // вешал загрузку игры на десятки секунд.
  // ============================================================
  var uiSeen = {};
  var uiPending = {};
  // 0.90: UI-текст (меню/команды/подсказки) — через ту же фоновую очередь,
  // что и диалоги (дедуп, пул, тайм-аут, негативный TTL). uiSeen/uiPending
  // чистятся и при успехе, и при ошибке.
  function uiWant(text) { return uiWantImpl(text); }
  function uiWantImpl(text) {
    if (typeof text !== 'string') return false;
    if (trOutputGet(text)) return false; // 0.91 (B2): уже переведённая строка
    var v = text;
    if (!v || v.length < 2 || v.length > 400) return false;
    if (/[\u0400-\u04ff]/.test(v)) return false;
    var hasCJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(v);
    // Короткие англ. подписи кнопок/пунктов меню: "Play", "Options",
    // "Yes", "No", "OK" (2 буквы с заглавной — раньше отсеивались как <3).
    var hasLatin = /[A-Za-z]{3,}/.test(v) || /^[A-Z][A-Za-z]$/.test(v.trim());
    return hasCJK || hasLatin;
  }
  function scheduleUiTranslate(text, cb) {
    if (trOutputGet(text)) { return; }
    if (!uiWant(text)) return;
    if (cache[text]) { try { cb(cache[text]); } catch (e) { } return; }
    if (uiPending[text]) { uiPending[text].push(cb); return; }
    if (uiSeen[text]) return;
    if (failUntilActive(text)) return;
    uiSeen[text] = true;
    uiPending[text] = [cb];
    trEnqueue(text, false);
  }

  // Выборы (MV/MZ): $gameMessage._choices читают окна и плагины напрямую
  // (Window_ChoiceList.makeCommandList → addCommand тоже переводит, но
  // кэш/логика выбора должны видеть перевод и без перерисовки списка).
  function translateChoiceArray(arr) {
    if (!mapperOn || !arr || !arr.length) return;
    for (var i = 0; i < arr.length; i++) {
      var src = arr[i];
      if (typeof src !== 'string' || !src) continue;
      if (cache[src]) { if (arr[i] === src) arr[i] = cache[src]; continue; }
      if (!uiWant(src)) continue;
      (function (a, idx, text) {
        scheduleUiTranslate(text, function (dst) {
          try {
            if (a[idx] === text) a[idx] = dst;
            refreshChoiceWindows(text);
          } catch (e) { /* noop */ }
        });
      })(arr, i, src);
    }
  }

  // Окна выбора: MV — Window_Message._choiceWindow (и/или дочернее окно
  // сцены), MZ — Scene._choiceListWindow. Перерисовываем только если
  // в окне уже есть строка-оригинал (иначе окно ещё не строило список —
  // оно само прочитает переведённый _choices при start/refresh).
  function choiceWindows() {
    var out = [];
    try {
      var sc = window.SceneManager && window.SceneManager._scene;
      if (!sc) return out;
      if (sc._choiceListWindow && out.indexOf(sc._choiceListWindow) < 0) out.push(sc._choiceListWindow);
      if (sc._messageWindow && sc._messageWindow._choiceWindow &&
          out.indexOf(sc._messageWindow._choiceWindow) < 0) out.push(sc._messageWindow._choiceWindow);
      var kids = sc._children || sc.children || [];
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (k && k.constructor && k.constructor.name === 'Window_ChoiceList' && out.indexOf(k) < 0) out.push(k);
      }
    } catch (e) { /* сцена ещё не создана */ }
    return out;
  }
  function refreshChoiceWindows(matchText) {
    var ws = choiceWindows();
    for (var i = 0; i < ws.length; i++) {
      var w = ws[i];
      try {
        if (!w || typeof w.refresh !== 'function' || w.visible === false) continue;
        var list = w._list || [];
        var hit = false;
        for (var j = 0; j < list.length; j++) {
          if (list[j] && list[j].name === matchText) { hit = true; break; }
        }
        if (hit) w.refresh();
      } catch (e) { /* окно закрыто/не готово */ }
    }
  }

  var uiCommandWrapped = false;
  function wrapCommandText() {
    var WC = window.Window_Command;
    if (WC && WC.prototype && !WC.prototype.__otUiWrapped && WC.prototype.addCommand) {
      var origAdd = WC.prototype.addCommand;
      WC.prototype.addCommand = function (name, symbol, enabled, ext) {
        var origName = name;
        try { if (mapperOn && typeof name === 'string' && cache[name]) name = cache[name]; } catch (e) { /* noop */ }
        var ret = origAdd.call(this, name, symbol, enabled, ext);
        try {
          if (mapperOn && typeof origName === 'string' && !cache[origName] && uiWant(origName)) {
            var self = this;
            scheduleUiTranslate(origName, function (dst) {
              var list = self._list || [];
              var hit = false;
              for (var i = 0; i < list.length; i++) {
                if (list[i] && list[i].name === origName) { list[i].name = dst; hit = true; }
              }
              // refresh только если строка реально в этом окне (не гоняем
              // чужие/закрытые окна и не плодим лишние перерисовки).
              try { if (hit && typeof self.refresh === 'function') self.refresh(); } catch (e) { /* noop */ }
            });
          }
        } catch (e) { /* noop */ }
        return ret;
      };
      WC.prototype.__otUiWrapped = true;
      uiCommandWrapped = true;
      bootLog('wrap: Window_Command.addCommand — перевод меню (async)');
    }
    var WH = window.Window_Help;
    if (WH && WH.prototype && !WH.prototype.__otUiWrapped && WH.prototype.setText) {
      var origSet = WH.prototype.setText;
      WH.prototype.setText = function (t) {
        var origText = t;
        try { if (mapperOn && typeof t === 'string' && cache[t]) t = cache[t]; } catch (e) { /* noop */ }
        var ret = origSet.call(this, t);
        try {
          if (mapperOn && typeof origText === 'string' && !cache[origText] && uiWant(origText)) {
            var self = this;
            scheduleUiTranslate(origText, function (dst) {
              try {
                // не затираем более свежую подсказку, если setText успели сменить
                if (self._text === origText) {
                  self._text = dst;
                  if (typeof self.refresh === 'function') self.refresh();
                }
              } catch (e) { /* noop */ }
            });
          }
        } catch (e) { /* noop */ }
        return ret;
      };
      WH.prototype.__otUiWrapped = true;
      bootLog('wrap: Window_Help.setText — перевод подсказок (async)');
    }
    return !!(window.Window_Command && window.Window_Command.prototype && window.Window_Command.prototype.__otUiWrapped);
  }

  var drawTextWrapped = false;
  function wrapDrawText() {
    var B = window.Bitmap;
    if (drawTextWrapped || !B || !B.prototype || !B.prototype.drawText) return drawTextWrapped;
    var origDT = B.prototype.drawText;
    B.prototype.drawText = function (text, x, y, maxWidth, lineHeight, align) {
      try {
        if (mapperOn && typeof text === 'string' && text) {
          if (cache[text] !== undefined) {
            if (cache[text] !== text) text = cache[text];
          } else {
            // Незнакомая строка рисуется напрямую (пункты меню-спрайтов,
            // значения настроек, название карты, всплывающий текст) — переводим
            // сразу синхронно, чтобы переведённое попало в первый же кадр
            // (асинхронный ответ такие «одноразовые» надписи уже не догонит).
            var sd = syncTranslate(text);
            if (sd !== text) text = sd;
          }
        }
      } catch (e) { /* noop */ }
      return origDT.call(this, text, x, y, maxWidth, lineHeight, align);
    };
    drawTextWrapped = true;
    bootLog('wrap: Bitmap.drawText — кэш-подмена UI-текста');
    return true;
  }

  // 0.89 QA: произвольные окна (журналы квестов, книги предметов/врагов,
  // всплывающие уведомления плагинов) рисуют текст через Window_Base.drawTextEx
  // целиком, а не через Game_Message.add — переводим строку синхронно из кэша
  // (или запросом к мосту), как это уже сделано для Bitmap.drawText.
  var drawTextExWrapped = false;
  function wrapDrawTextEx() {
    var WB = window.Window_Base;
    if (drawTextExWrapped || !WB || !WB.prototype || typeof WB.prototype.drawTextEx !== 'function') return drawTextExWrapped;
    var origEx = WB.prototype.drawTextEx;
    var ESC = String.fromCharCode(27);
    function trLine(ln) {
      if (!ln) return ln;
      if (trOutputGet(ln)) return ln; // 0.91 (B2)
      if (cache[ln] !== undefined) return cache[ln] === ln ? ln : cache[ln];
      var sd = syncTranslate(ln);
      return (sd && sd !== ln) ? sd : ln;
    }
    WB.prototype.drawTextEx = function (text, x, y, maxWidth) {
      try {
        if (mapperOn && typeof text === 'string' && text) {
          // 0.91 (B2): если это уже готовый перевод целиком — не дробим и
          // не переводим повторно (строки с \n иначе могли уйти в перевод).
          if (trOutputGet(text)) {
            // оставляем text без изменений
          } else if (text.indexOf(ESC) === -1) {
            if (text.indexOf('\n') >= 0) {
              text = text.split('\n').map(trLine).join('\n');
            } else {
              text = trLine(text);
            }
          }
        }
      } catch (e) { /* noop */ }
      return origEx.call(this, text, x, y, maxWidth);
    };
    drawTextExWrapped = true;
    bootLog('wrap: Window_Base.drawTextEx — перевод произвольных окон (журналы/книги/попапы)');
    return true;
  }

  // ============================================================
  // Обход окон текущей сцены (титульное меню и любые уже созданные окна):
  // окна могли построить список команд ДО установки обёрток (скрипты MZ
  // грузятся асинхронно) или текст рисуется напрямую. Подставляет переводы
  // из кэша и запускает фоновый перевод незнакомых строк.
  // ============================================================
  // 0.92: окна квестов/навыков/статуса/сохранения/настроек рисуют текст
  // через Bitmap.drawText/drawTextEx и не имеют списка _list/_commands.
  // После прихода перевода в кэш перерисовываем такие окна сцены (refresh),
  // чтобы новый текст появился без перезахода в меню. Окно сообщений и
  // выборов не трогаем — у них свои обёртки и позиция печати.
  var sceneRefreshTimer = null;
  var SCENE_REFRESH_SKIP = {
    Window_Message: 1, Window_ChoiceList: 1, Window_ScrollText: 1,
    Window_BattleLog: 1, Window_NameInput: 1, Window_NumberInput: 1
  };
  function scheduleSceneRefresh() {
    if (sceneRefreshTimer) return;
    sceneRefreshTimer = setTimeout(function () {
      sceneRefreshTimer = null;
      try {
        if (!mapperOn) return;
        var sc = window.SceneManager && window.SceneManager._scene;
        if (!sc) return;
        var kids = [];
        (function collect(node, depth) {
          var ch = (node && (node.children || node._children)) || [];
          for (var i = 0; i < ch.length; i++) {
            if (!ch[i]) continue;
            kids.push(ch[i]);
            if (depth < 3 && ch[i].children && ch[i].children.length) collect(ch[i], depth + 1);
          }
        })(sc, 0);
        for (var k = 0; k < kids.length; k++) {
          var w = kids[k];
          if (!w || typeof w.refresh !== 'function') continue;
          var cn = (w.constructor && w.constructor.name) || '';
          if (SCENE_REFRESH_SKIP[cn]) continue;
          if (w.visible === false) continue;
          try { w.refresh(); } catch (eR) { /* окно без безопасного refresh */ }
        }
      } catch (eS) { /* noop */ }
    }, 250);
  }

  var sweepBusy = false;
  function sweepWindows() {
    if (sweepBusy || !mapperOn) return;
    sweepBusy = true;
    try {
      var sc = window.SceneManager && window.SceneManager._scene;
      if (!sc) return;
      // MZ держит окна в WindowLayer (sc._windowLayer), MV — в _windowLayer
      // или напрямую в scene; собираем всё дерево (глубина до 4).
      var kids = [];
      (function collect(node, depth) {
        var ch = (node && (node.children || node._children)) || [];
        for (var i = 0; i < ch.length; i++) {
          if (!ch[i]) continue;
          kids.push(ch[i]);
          if (depth < 3 && ch[i].children && ch[i].children.length) collect(ch[i], depth + 1);
        }
      })(sc, 0);
      for (var i = 0; i < kids.length; i++) {
        var w = kids[i];
        if (!w) continue;
        // Command-окна: список пунктов в _list[{name,...}]
        var list = w._list;
        if (list && list.length) {
          var need = false;
          for (var j = 0; j < list.length; j++) {
            var it = list[j];
            if (!it || typeof it.name !== 'string') continue;
            var nm = it.name;
            if (cache[nm] !== undefined) {
              if (cache[nm] !== nm) { it.name = cache[nm]; need = true; }
            } else if (uiWant(nm)) {
              scheduleUiTranslate(nm, (function (win) {
                return function () { try { if (typeof win.refresh === 'function') win.refresh(); } catch (e) { /* noop */ } };
              })(w));
            }
          }
          if (need) { try { if (typeof w.refresh === 'function') w.refresh(); } catch (e) { /* noop */ } }
        }
        // Текстовые окна (Window_Help и т.п.): _text
        if (typeof w._text === 'string' && w._text) {
          var tx = w._text;
          if (cache[tx] !== undefined && cache[tx] !== tx) {
            w._text = cache[tx];
            try { if (typeof w.refresh === 'function') w.refresh(); } catch (e) { /* noop */ }
          } else if (cache[tx] === undefined && uiWant(tx)) {
            scheduleUiTranslate(tx, (function (win, src) {
              return function (dst) {
                try { if (win._text === src) { win._text = dst; if (typeof win.refresh === 'function') win.refresh(); } } catch (e) { /* noop */ }
              };
            })(w, tx));
          }
        }
      }
    } catch (e) { /* сцена не готова */ } finally {
      // 0.87-фикс (аудит): ранний return «сцена ещё не создана» (первый вызов
      // на boot) оставлял sweepBusy=true навсегда — sweep больше не запускался.
      sweepBusy = false;
    }
  }

  wrapFontScale();
  wrapLineHeight();
  preloadGameFonts();
  try {
    if (typeof window.addEventListener === 'function') window.addEventListener('load', preloadGameFonts);
  } catch (e) { /* noop */ }
  wrapWhenReady();
  wrapCommandText();
  wrapDrawText();
  wrapDrawTextEx();
  sweepWindows();
  setInterval(sweepWindows, 1200);
  // : опрос очереди eval-моста (старт + каждые 0.4 с). На boot
  // игровые объекты ещё не созданы — commandTick сам ждёт их появления.
  commandTick();
  setInterval(commandTick, 400);
  // : живая смена шрифта/размера без перезапуска — poll /api/game/font.
  fontTick();
  setInterval(fontTick, 2000);
  var tries = 0;
  var iv = setInterval(function () {
    var okCmd = wrapCommandText();
    wrapDrawText();
    wrapDrawTextEx();
    if ((wrapFontScale() && wrapLineHeight() && wrapWhenReady() && okCmd && drawTextWrapped && drawTextExWrapped) || ++tries > 1200) clearInterval(iv);
  }, 100);
})();