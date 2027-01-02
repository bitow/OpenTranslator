// ============================================================
// OpenTranslator — хук для NW.js HTML-игр (и любой web-страницы под NW.js).
//
// Инъекция: тег <script src="ot_hook.js"> после <body> в index.html
// игры (installNwHook в server/launch.js), бэкап index.html.otbak.
//
// Шов общий, движко-зависимый: MutationObserver по текстовым нодам DOM.
// Любой CJK-текст, который показывает игра (титульник, меню, диалоги),
// уходит в мост и заменяется на месте. Канал — обычный fetch:
// node-интеграция не нужна вообще (origin страницы — chrome-extension://
// или file://, мост шлёт Access-Control-Allow-Origin: *).
// ============================================================
(function () {
  // 0.91: конфиг может быть встроен установщиком в index.html
  // (window.__OT_HOOK_CONFIG__) — работает и в окружениях без Node
  // (Tauri/WebView2, Electron с contextIsolation, обычный браузер).
  var OT_INJ = (typeof window !== 'undefined' && window.__OT_HOOK_CONFIG__ && typeof window.__OT_HOOK_CONFIG__ === 'object') ? window.__OT_HOOK_CONFIG__ : null;
  // Мост: env OT_BRIDGE (ставит launch.js — сервер может жить на
  // другом порту), иначе дефолт оригинала 37883.
  var BRIDGE = 'http://127.0.0.1:37883';
  if (OT_INJ && OT_INJ.bridge && /^http:\/\/127\.0\.0\.1:\d+$/.test(String(OT_INJ.bridge))) BRIDGE = String(OT_INJ.bridge);
  try { var _mb = require('process').env.OT_BRIDGE; if (_mb) BRIDGE = _mb; } catch (e) { /* нет env */ }
  var GAME_EXE = (OT_INJ && OT_INJ.gameExe) ? String(OT_INJ.gameExe) : '';
  try { if (!GAME_EXE) GAME_EXE = (require('process').env.OT_GAME_EXE) || ''; } catch (e) { /* нет env */ }
  // Прямой запуск без лаунчера: OT_GAME_EXE нет — в NW.js exe игры это
  // process.execPath (нужен как ключ кэша и для per-game настроек).
  if (!GAME_EXE) { try { var _otEp2 = require('process').execPath || ''; if (/\.exe$/i.test(_otEp2)) GAME_EXE = _otEp2; } catch (e) { /* noop */ } }
  // 0.87/T-05: токен моста (env OT_HOOK_TOKEN от launch) — заголовок X-OT-Hook
  // во всех запросах к мосту. NW.js-страница имеет доступ к env через
  // require('process').env, поэтому в отличие от старого предположения
  // «NW.js-хук токен не умеет» — умеет; пусто (старый запуск) — не шлём.
  var OT_HOOK_TOKEN = (OT_INJ && OT_INJ.hookToken) ? String(OT_INJ.hookToken) : '';
  try { if (!OT_HOOK_TOKEN) OT_HOOK_TOKEN = String(require('process').env.OT_HOOK_TOKEN || ''); } catch (e) { /* нет env */ }
  // 0.87-фикс (аудит): прямой запуск без env — адрес моста и токен из
  // ot_hook_config.json (пишет установщик): иначе при нестандартном порте хук
  // стучался в 37883, а после верификации хука сервер отвечал 403.
  (function () {
    try {
      var fsC = require('fs'), pathC = require('path');
      var gdC = GAME_EXE ? pathC.dirname(GAME_EXE) : '';
      if (!gdC) { try { gdC = require('process').cwd() || ''; } catch (eC) { gdC = ''; } }
      var candsC = [pathC.join(gdC, 'ot_hook_config.json'), pathC.join(gdC, 'www', 'ot_hook_config.json')];
      var cfgC = null;
      for (var iC = 0; iC < candsC.length; iC++) {
        if (fsC.existsSync(candsC[iC])) { cfgC = JSON.parse(fsC.readFileSync(candsC[iC], 'utf8')); break; }
      }
      if (!cfgC) return;
      var envBC = '';
      try { envBC = require('process').env.OT_BRIDGE || ''; } catch (eBC) { envBC = ''; }
      if (!envBC && cfgC.bridge && /^http:\/\/127\.0\.0\.1:\d+$/.test(String(cfgC.bridge))) BRIDGE = String(cfgC.bridge);
      if (!OT_HOOK_TOKEN && cfgC.hookToken) OT_HOOK_TOKEN = String(cfgC.hookToken);
    } catch (eCfg) { /* noop */ }
  })();
  // 0.90: случайный hex ≥16 символов для X-OT-Nonce.
  var NW_NONCE_SEQ = 0;
  function nwNonce() {
    try {
      var crN = require('crypto');
      if (crN && typeof crN.randomBytes === 'function') return crN.randomBytes(16).toString('hex');
    } catch (eN) { /* нет node crypto */ }
    var sN = '';
    while (sN.length < 32) sN += Math.floor(Math.random() * 16).toString(16);
    NW_NONCE_SEQ++;
    return sN + ('00000000' + NW_NONCE_SEQ.toString(16)).slice(-8);
  }
  function nwHookHeaders(base) {
    var h = base || {};
    if (OT_HOOK_TOKEN) h['X-OT-Hook'] = OT_HOOK_TOKEN;
    h['X-OT-Ts'] = String(Date.now());
    h['X-OT-Nonce'] = nwNonce();
    return h;
  }

  // ============================================================
  // Автозапуск моста при прямом запуске игры (ярлык/exe, без программы):
  // если 127.0.0.1:37883 не отвечает — поднимаем сервер OpenTranslator
  // (ot_hook_config.json рядом с хуком: otDir + nodeExe).
  // 0.90: НЕ блокируем страницу — отложенный setTimeout(0), ping через
  // async fetch + AbortController 1.2 с, опрос до 6 с без execFileSync.
  // ============================================================
  (function () {
    var cpM, fsM, pathM;
    try { cpM = require('child_process'); fsM = require('fs'); pathM = require('path'); } catch (e) { return; }
    var envB = '';
    try { envB = require('process').env.OT_BRIDGE || ''; } catch (e2) { envB = ''; }
    if (envB) return; // через программу — сервер уже есть
    var gd = '';
    try { gd = GAME_EXE ? pathM.dirname(GAME_EXE) : ''; } catch (eG) { gd = ''; }
    if (!gd) { try { gd = require('process').cwd() || ''; } catch (eCwd) { gd = ''; } }
    function nwDbg(m) { try { if (gd) fsM.appendFileSync(pathM.join(gd, 'ot_hook_autostart.log'), m + '\n'); } catch (eD) { /* noop */ } }
    function asyncPing(cb) {
      var done = false;
      var ctrl = null, timer = null;
      function finish(ok) {
        if (done) return;
        done = true;
        if (timer !== null) { try { clearTimeout(timer); } catch (eT) { timer = null; } }
        try { cb(!!ok); } catch (eCb) { /* noop */ }
      }
      try {
        var opts = { method: 'GET', headers: nwHookHeaders() };
        if (typeof AbortController === 'function') {
          try {
            ctrl = new AbortController();
            opts.signal = ctrl.signal;
            timer = setTimeout(function () { try { ctrl.abort(); } catch (eA) { /* noop */ } finish(false); }, 1200);
          } catch (eAc) { ctrl = null; timer = null; }
        }
        var p = fetch(BRIDGE + '/api/hook/ping?version=0.92', opts);
        if (!p || typeof p.then !== 'function') { finish(false); return; }
        p.then(function (r) { return r && typeof r.text === 'function' ? r.text() : 'ok'; })
          .then(function (t) { finish(/ok/.test(String(t || ''))); })
          .catch(function () { finish(false); });
      } catch (e) { finish(false); }
    }
    setTimeout(function () {
      nwDbg('enter: gd=' + gd + ' bridge=' + BRIDGE);
      var cfg = null;
      try {
        var cands = [pathM.join(gd, 'ot_hook_config.json'), pathM.join(gd, 'www', 'ot_hook_config.json')];
        for (var i = 0; i < cands.length; i++) { if (cands[i] && fsM.existsSync(cands[i])) { cfg = JSON.parse(fsM.readFileSync(cands[i], 'utf8')); break; } }
      } catch (e3) { cfg = null; }
      nwDbg('cfg=' + JSON.stringify(cfg));
      var nodeBin = (cfg && cfg.nodeExe) || 'node';
      asyncPing(function (alive) {
        if (alive) { nwDbg('bridge alive'); return; }
        nwDbg('ping fail');
        if (!cfg || !cfg.otDir) { nwDbg('no cfg — exit'); return; }
        try {
          var idx = pathM.join(cfg.otDir, 'server', 'index.js');
          if (!fsM.existsSync(idx)) return;
          var mm = /:(\d+)/.exec(BRIDGE); var ps = mm ? mm[1] : '37883';
          var ch = cpM.spawn(nodeBin, [idx, '--port=' + ps, '--no-browser'], { cwd: cfg.otDir, detached: true, stdio: 'ignore', windowsHide: true });
          ch.unref();
        } catch (e5) { return; }
        var t0 = Date.now();
        function poll() {
          if (Date.now() - t0 >= 6000) { nwDbg('autostart timeout 6000'); return; }
          asyncPing(function (ok) {
            if (ok) { nwDbg('bridge started'); return; }
            setTimeout(poll, 400);
          });
        }
        setTimeout(poll, 400);
      });
    }, 0);
  })();

  // ============================================================
  // : шрифт и масштаб размера для NW.js/HTML-игр.
  // Сервер (server/fonts.js installNwFont) кладёт выбранный .ttf в папку
  // игры рядом с index.html/этим хуком как ot_font.ttf; launch.js ставит
  // env OT_FONT=ot_font.ttf (только если файл реально есть) и OT_FONT_SCALE
  // (50..200, %). Хук инжектит CSS:
  //   @font-face { font-family: 'OTFont'; src: url('ot_font.ttf'); }
  //   *:not(i):not([class*="icon"]):not([class*="glyph"])... {
  //       font-family: 'OTFont', sans-serif !important; }
  // Иконочные шрифты (i, .fa-*, .glyphicon, .material-icons, [data-icon]...)
  // исключены из правила — их глифы рисуются своим шрифтом.
  // Масштаб — CSS zoom на documentElement: пересчитывает layout целиком
  // (в отличие от transform: scale — без наложения строк/обрезки соседей;
  // font-size на html не работает для px-вёрстки игр).
  // ============================================================
  var FONT_SCALE = 1;
  try {
    var _mfs = parseInt(require('process').env.OT_FONT_SCALE, 10);
    if (_mfs >= 50 && _mfs <= 200) FONT_SCALE = _mfs / 100;
  } catch (e) { /* нет env — масштаб 100% */ }
  var OT_FONT_FILE = '';
  try { OT_FONT_FILE = String(require('process').env.OT_FONT || ''); } catch (e) { OT_FONT_FILE = ''; }
  var OT_FONT_URL = 'ot_font.ttf';

  // Селектор текстовых элементов: всё, кроме иконочных (теги <i>, классы
  // icon/glyph/symbol/fa-*/material-icons/emoji/icomoon/fontello/awesome,
  // data-icon). Спрайты (img/svg/canvas) font-family не затрагивает.
  function nwFontCss() {
    return "@font-face { font-family: 'OTFont'; src: url('" + OT_FONT_URL + "'); }\n" +
      '*:not(i):not([class*="icon"]):not([class*="glyph"]):not([class*="symbol"])' +
      ':not([class*="fa-"]):not(.fa):not([class*="awesome"])' +
      ':not([class*="material-icons"]):not([class*="emoji"])' +
      ':not([class*="icomoon"]):not([class*="fontello"])' +
      ':not([data-icon]):not([data-ot-icon])' +
      " { font-family: 'OTFont', sans-serif !important; }";
  }

  function applyNwFontScale() {
    try {
      var root = document && document.documentElement;
      if (!root || !root.style) return false;
      // 100%: снимаем zoom (живой возврат к исходному размеру), иначе ставим.
      if (FONT_SCALE === 1) {
        root.style.zoom = '';
        try { window.__otFontScale = 1; } catch (e) { /* noop */ }
        return false;
      }
      root.style.zoom = String(FONT_SCALE);
      try { window.__otFontScale = FONT_SCALE; } catch (e) { /* noop */ }
      return true;
    } catch (e) { return false; }
  }

  // Иконочные семейства (FontAwesome, Glyphicons, icomoon, material-icons,
  // ...): такому элементу наш шрифт не навязываем — его глифы (PUA/ligature)
  // в OTFont отсутствуют. «Segoe UI Symbol»/«sans-serif» сюда НЕ попадают.
  function isIconFontFamily(ff) {
    if (!ff) return false;
    var parts = String(ff).split(',');
    for (var i = 0; i < parts.length; i++) {
      var n = parts[i].trim().replace(/^["']|["']$/g, '').toLowerCase();
      if (!n) continue;
      if (/awesome|glyphicons?|icomoon|fontello|entypo|themify|dashicons|ionicons|octicons|boxicons|material[-_ ]?icons?|material[-_ ]?symbols|segoe mdl2|emoji|font-?icons?|iconfont/.test(n)) return true;
      if (/(^|[-_ ])icons?($|[-_ ])/.test(n)) return true;
      if (/^fa([-_ ]|$)/.test(n)) return true;
    }
    return false;
  }

  // Пометить элементы с иконочным шрифтом (data-ot-icon) ДО инжекта нашего
  // CSS: тогда computed font-family ещё оригинальный. Для динамически
  // добавленных элементов проверяем inline style (computed уже перекрыт).
  // WeakSet — каждый элемент проверяем один раз за жизнь страницы.
  var fontCheckedEls = (typeof WeakSet === 'function') ? new WeakSet() : null;
  function guardIconElement(el) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    if (fontCheckedEls && fontCheckedEls.has(el)) return;
    if (fontCheckedEls) fontCheckedEls.add(el);
    try {
      var tag = String(el.tagName || '').toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
      var inlineFf = (el.style && el.style.fontFamily) || el.getAttribute('style') || '';
      var computedFf = '';
      if (window.getComputedStyle) {
        try { computedFf = window.getComputedStyle(el).fontFamily || ''; } catch (e) { computedFf = ''; }
      }
      // computed, перекрытый нашим правилом (OTFont), не показатель —
      // проверяем inline и (до инжекта) computed.
      if (isIconFontFamily(inlineFf) || (isIconFontFamily(computedFf) && !/OTFont/.test(computedFf))) {
        el.setAttribute('data-ot-icon', '1');
      }
    } catch (e) { /* noop */ }
  }
  function guardIconFonts(root) {
    if (!root) return;
    if (root.nodeType === 1) guardIconElement(root);
    var stack = root.childNodes ? [root] : [];
    while (stack.length) {
      var n = stack.pop();
      if (!n) continue;
      var kids = n.childNodes || [];
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (k.nodeType === 1) { guardIconElement(k); stack.push(k); }
      }
    }
  }

  function applyNwFont() {
    if (!OT_FONT_FILE) return false;
    var doc = document;
    if (!doc) return false;
    try {
      var css = nwFontCss();
      // Стиль уже инжектирован — живое обновление содержимого (смена
      // семейства меняет url @font-face; zoom обновляется отдельно).
      var st = (typeof doc.getElementById === 'function') ? doc.getElementById('ot-font-style') : null;
      if (st) {
        if (st.styleSheet) st.styleSheet.cssText = css; // старый IE/Trident-путь
        else st.textContent = css;
        try { window.__otFont = { file: OT_FONT_URL, scale: FONT_SCALE }; } catch (e) { /* noop */ }
        return true;
      }
      var host = doc.head || doc.documentElement || doc.body;
      if (!host || typeof doc.createElement !== 'function') return false;
      st = doc.createElement('style');
      st.id = 'ot-font-style';
      st.type = 'text/css';
      if (st.styleSheet) st.styleSheet.cssText = css;
      else st.textContent = css;
      if (typeof host.appendChild === 'function') host.appendChild(st);
      try { window.__otFont = { file: OT_FONT_URL, scale: FONT_SCALE }; } catch (e) { /* noop */ }
      return true;
    } catch (e) { return false; }
  }

  // ============================================================
  //  — живая смена шрифта/масштаба без перезапуска: poll /api/game/font.
  // ============================================================
  var fontLive = { polled: false, family: '', reloads: 0 };

  function applyNwFontConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    var pct = parseInt(cfg.fontScale, 10);
    if (!(pct >= 50 && pct <= 200)) pct = 100;
    var newScale = pct / 100;
    var family = String(cfg.fontFamily || '');
    var changed = false;
    if (newScale !== FONT_SCALE) {
      FONT_SCALE = newScale;
      applyNwFontScale();
      changed = true;
    }
    if (!fontLive.polled) {
      // При запуске семейство уже применено (installNwFont + env OT_FONT).
      fontLive.polled = true;
      fontLive.family = family;
    } else if (family !== fontLive.family) {
      fontLive.family = family;
      if (OT_FONT_FILE) {
        // Файл ot_font.ttf обновляет installFontPack при запуске; если он
        // уже обновлён — cache-buster в url @font-face перечитает его live,
        // иначе смена семейства применится при следующем запуске игры.
        fontLive.reloads++;
        OT_FONT_URL = 'ot_font.ttf?ot=' +
          (family ? encodeURIComponent(family) : 'default') + '-' + fontLive.reloads;
        applyNwFont();
        try {
          if (document && document.fonts && typeof document.fonts.forEach === 'function') {
            document.fonts.forEach(function (face) {
              try { if (face && face.status === 'unloaded' && typeof face.load === 'function') face.load(); } catch (e) { /* noop */ }
            });
          }
        } catch (e) { /* старый Chromium — не критично */ }
      }
      changed = true;
    }
    try {
      window.__otFont = { file: OT_FONT_URL, scale: FONT_SCALE };
      if (changed) window.__otFontLive = { scale: FONT_SCALE, family: family };
    } catch (e) { /* noop */ }
  }

  function nwFontTick() {
    try {
      var p = fetch(BRIDGE + '/api/game/font?gameExe=' + encodeURIComponent(GAME_EXE || ''), { method: 'GET', headers: nwHookHeaders() });
      if (!p || typeof p.then !== 'function') return; // нет fetch/тестовая песочница
      p.then(function (r) { return (r && typeof r.json === 'function') ? r.json() : null; })
        .then(function (j) { if (j) applyNwFontConfig(j); })
        .catch(function () { /* мост недоступен — следующий тик */ });
    } catch (e) { /* молчим */ }
  }

  function initFontAndScale() {
    applyNwFontScale();
    applyNwFont();
  }
  // Масштаб — сразу (без риска для иконок); CSS-инжект шрифта — в start(),
  // после предварительной разметки иконочных элементов.
  applyNwFontScale();

  var CJK = /[\u3040-\u30ff\u4e00-\u9fff\u3400-\u4dbf]/;
  var cache = {};    // текст -> перевод (в памяти страницы)
  var pending = {};  // текст -> массив resolve (не дублируем запросы)
  // 0.90: кэп кэша 5000 FIFO, пул fetch ≤ 4, негативный TTL 3 с.
  var CACHE_MAX = 5000;
  var cacheKeys = [];
  var failUntil = {};
  var FAIL_TTL = 3000;
  var TR_POOL_MAX = 4;
  var trQueue = [];
  var trQueued = {};
  var trActive = 0;
  function cacheSet(key, val) {
    if (!Object.prototype.hasOwnProperty.call(cache, key)) {
      cacheKeys.push(key);
      while (cacheKeys.length > CACHE_MAX) {
        var old = cacheKeys.shift();
        if (old !== undefined) delete cache[old];
      }
    }
    cache[key] = val;
  }
  function nwFailActive(text) {
    var t = failUntil[text];
    if (!t) return false;
    if (t > Date.now()) return true;
    delete failUntil[text];
    return false;
  }

  // Атрибуты, видимые в UI (подсказки/кнопки/картинки). value — только у
  // input[type=button|submit|reset] (см. ниже), textarea — пользовательский
  // ввод, его не трогаем.
  var ATTR_NAMES = ['title', 'placeholder', 'alt', 'aria-label', 'label'];
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1 };

  function tr(text) {
    return new Promise(function (resolve) {
      if (cache[text] !== undefined) { resolve(cache[text]); return; }
      if (pending[text]) { pending[text].push(resolve); return; }
      if (nwFailActive(text)) { resolve(text); return; }
      pending[text] = [resolve];
      if (trQueued[text]) return;
      // 0.90: пул ≤ 4–6 параллельных fetch (очередь trQueue), тайм-аут 15 с,
      // ошибка → негативный TTL (не кэшируем оригинал навсегда).
      trQueued[text] = true;
      trQueue.push(text);
      nwTrPump();
    });
  }
  function nwTrPump() {
    while (trActive < TR_POOL_MAX && trQueue.length) {
      var t = trQueue.shift();
      if (!trQueued[t]) continue;
      delete trQueued[t];
      if (cache[t] !== undefined) { nwTrResolve(t, cache[t]); continue; }
      nwTrStart(t);
    }
  }
  function nwTrResolve(text, dst) {
    var waiters = pending[text];
    if (waiters) delete pending[text];
    if (waiters) {
      for (var i = 0; i < waiters.length; i++) { try { waiters[i](dst); } catch (eR) { /* noop */ } }
    }
  }
  function nwTrStart(text) {
    trActive++;
    var finished = false;
    var ctrl = null;
    var timer = null;
    // 0.87 (N-02): тайм-аут fetch ~15 с через AbortController (feature-detect;
    // старый Chromium без AbortController — как раньше, без тайм-аута).
    var clearTrTimer = function () {
      if (timer !== null) {
        try { if (typeof clearTimeout === 'function') clearTimeout(timer); } catch (eT) { /* noop */ }
        timer = null;
      }
    };
    var finish = function (dst, failed) {
      if (finished) return;
      finished = true;
      clearTrTimer();
      if (failed) {
        failUntil[text] = Date.now() + FAIL_TTL;
        var n = 0;
        for (var k in failUntil) { if (++n > 1000) { failUntil = {}; break; } }
      }
      delete pending[text];
      if (typeof dst === 'string') cacheSet(text, dst);
      // резолвим всех ожидающих (delete pending[text] уже сделан выше)
      var waiters = textWaiters[text];
      delete textWaiters[text];
      if (waiters) {
        for (var i = 0; i < waiters.length; i++) { try { waiters[i](typeof dst === 'string' ? dst : text); } catch (eR) { /* noop */ } }
      }
      trActive--; if (trActive < 0) trActive = 0;
      nwTrPump();
    };
    var textWaiters = {};
    try {
      var waiters = pending[text];
      if (waiters) textWaiters[text] = waiters;
    } catch (eW) { /* noop */ }
    var opts = {
      method: 'POST',
      headers: nwHookHeaders({ 'Content-Type': 'text/plain' }),
      body: JSON.stringify({ text: text, gameExe: GAME_EXE })
    };
    if (typeof AbortController === 'function') {
      try {
        ctrl = new AbortController();
        opts.signal = ctrl.signal;
      } catch (eAc) { ctrl = null; }
    }
    try {
      timer = setTimeout(function () {
        if (ctrl) { try { ctrl.abort(); } catch (eA) { /* noop */ } }
        finish(null, true);
      }, 15000);
    } catch (eTm) { timer = null; }
    try {
      var p = fetch(BRIDGE + '/api/game/translate', opts);
      if (!p || typeof p.then !== 'function') { finish(null, true); return; }
      p.then(function (r) { return r.json(); })
        .then(function (j) {
          // : не кэшируем оригинал при сбое/ошибке движка — строка повторится
          if (j && !j.error && j.translated) { finish(j.translated, false); return; }
          finish(null, true);
        })
        .catch(function () { finish(null, true); });
    } catch (e) { finish(null, true); }
  }

  // Текстовый узел: переводим и подменяем nodeValue. Guard от рекурсии —
  // pending-маркер по исходной строке + кэш tr(); когда игра сама
  // переустановит тот же японский текст, кэш отдаст перевод мгновенно.
  function trTextNode(n) {
    var t = n.nodeValue;
    if (!t || !CJK.test(t)) return;
    if (n.__otPending === t) return;
    n.__otPending = t;
    tr(t).then(function (dst) {
      if (n.__otPending === t) n.__otPending = null;
      if (dst && dst !== t && n.nodeValue === t) n.nodeValue = dst;
    });
  }

  // Атрибут элемента (placeholder/title/alt/...): setAttribute только если
  // там всё ещё исходная строка (игру не перетираем). pending per-attr —
  // MutationObserver от наших же setAttribute не зациклится (перевод без CJK).
  function trAttr(el, attr, src) {
    if (typeof src !== 'string' || !src || !CJK.test(src)) return;
    var pend = el.__otAttrPending || (el.__otAttrPending = {});
    if (pend[attr] === src) return;
    pend[attr] = src;
    tr(src).then(function (dst) {
      if (pend[attr] === src) delete pend[attr];
      if (!dst || dst === src) return;
      try {
        if (el.getAttribute(attr) === src) el.setAttribute(attr, dst);
      } catch (e) { /* noop */ }
    });
  }

  // <input type="button|submit|reset" value="…"> — подпись кнопки в свойстве
  // value (в DOM это не текстовый узел; у части страниц value не отражён в
  // атрибуте). Меняем и свойство, и атрибут, если они ещё оригинальны.
  function trInputValue(el, src) {
    if (typeof src !== 'string' || !src || !CJK.test(src)) return;
    if (el.__otValuePending === src) return;
    el.__otValuePending = src;
    tr(src).then(function (dst) {
      if (el.__otValuePending === src) el.__otValuePending = '';
      if (!dst || dst === src) return;
      try {
        if (el.value === src) el.value = dst;
        if (el.getAttribute && el.getAttribute('value') === src) el.setAttribute('value', dst);
      } catch (e) { /* noop */ }
    });
  }

  function walk(root) {
    if (!root || !root.childNodes) return;
    var stack = [root];
    while (stack.length) {
      var n = stack.shift();
      if (n.nodeType === 3) {              // текстовый узел
        var t = n.nodeValue;
        if (t && CJK.test(t)) trTextNode(n);
      }
      // В <script>/<style>/<noscript>/<textarea> лежит код, стили или ввод
      // пользователя, а не текст UI — их не трогаем (иначе ломаются
      // инлайн-скрипты/стили и переводится то, что игрок сам напечатал).
      if (n.nodeType === 1) {
        var tag = String(n.tagName || '').toUpperCase();
        if (SKIP_TAGS[tag]) continue;
        // Новые элементы: доразметить иконочные шрифты (inline style) —
        // computed уже перекрыт нашим правилом, поэтому проверка внутри.
        guardIconElement(n);
        if (n.getAttribute) {
          for (var a = 0; a < ATTR_NAMES.length; a++) {
            var av = n.getAttribute(ATTR_NAMES[a]);
            if (av) trAttr(n, ATTR_NAMES[a], av);
          }
          if (tag === 'INPUT') {
            var type = String(n.getAttribute('type') || 'text').toLowerCase();
            if (type === 'button' || type === 'submit' || type === 'reset') {
              // свойство value может отличаться от атрибута (скрипт игры)
              var val = (typeof n.value === 'string' && n.value) ? n.value : n.getAttribute('value');
              if (val) trInputValue(n, val);
            }
          }
        }
      }
      var kids = n.childNodes || [];
      for (var i = 0; i < kids.length; i++) stack.push(kids[i]);
    }
  }

  var scheduled = false;
  function scheduleScan() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(function () { scheduled = false; walk(document.body); }, 120);
  }

  function start() {
    window.__otNwHookLoaded = true;
    try {
      var hp = fetch(BRIDGE + '/api/hook/hello', {
        method: 'POST',
        headers: nwHookHeaders({ 'Content-Type': 'text/plain' }),
        body: JSON.stringify({ exe: GAME_EXE, version: '0.92', info: { stage: 'boot', via: 'nw-dom-hook', href: location.href, version: '0.92' } })
      });
      if (hp && typeof hp.catch === 'function') hp.catch(function () { /* мост недоступен */ });
    } catch (e) { /* молчим */ }
    if (!document.body) { setTimeout(start, 200); return; }
    // Сначала размечаем иконочные элементы по исходному computed font-family,
    // потом инжектим CSS шрифта (иначе computed уже был бы 'OTFont' у всех).
    guardIconFonts(document.body);
    initFontAndScale();
    walk(document.body);
    // : живая смена шрифта/размера без перезапуска — poll /api/game/font.
    nwFontTick();
    if (typeof setInterval === 'function') setInterval(nwFontTick, 2000);
    try {
      var mo = new MutationObserver(scheduleScan);
      try {
        mo.observe(document.body, {
          childList: true, subtree: true, characterData: true,
          attributes: true, attributeFilter: ATTR_NAMES.concat(['value'])
        });
      } catch (e2) {
        // старый Chromium без attributeFilter — следим хотя бы за деревом
        mo.observe(document.body, { childList: true, subtree: true, characterData: true });
      }
    } catch (e) { /* нет MutationObserver — разовый проход */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  // Отладочные ручки (безвредны в бою): вызов из консоли/CDP.
  window.__otDebug = {
    tr: tr, walk: walk, cache: cache, fontCss: nwFontCss,
    fontScale: function () { return FONT_SCALE; },
    fontFamily: function () { return fontLive.family; },
    applyFontConfig: applyNwFontConfig
  };
})();