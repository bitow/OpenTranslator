'use strict';
// ============================================================
// OpenTranslator — главный сервер.
//   node server/index.js [--port=N] [--launch="C:\...\игра.exe"] [--no-browser]
//
// Отдаёт UI (public/), API для него и мост «игра <-> программа»
// (POST /api/game/translate — эндпоинт для игровых хуков, см. hooks/README.md).
// ============================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');

const { Config } = require('./config');
const { Library } = require('./library');
const mapperLib = require('./mapper');
const engines = require('./engines');
const { Session } = require('./session');
const { TrsCache } = require('./trs');
const scn = require('./scn');
const launchLib = require('./launch');
const fontsLib = require('./fonts');
const localeLib = require('./locale');
const { OverlayStore } = require('./overlay');
const { BatchRunner } = require('./batch');
const batchExports = require('./batch');
// 0.87: автоперевод всего текста при запуске игры (+ продолжение незавершённого).
const autotrLib = require('./autotr');
const langdetect = require('./langdetect');
const cheatsLib = require('./cheats');
// : локализация названий игровых переменных для интерфейса (data/varloc/).
const varlocLib = require('./varloc');
// : история изменений и снимки состояния читов (data/cheats/*.hist.json).
const cheathistLib = require('./cheathist');
// : пользовательские пресеты читов (data/cheats/presets.json).
const cheatPresetsLib = require('./cheatpresets');
//  (6a): eval-мост MV/MZ — очередь live-команд + каталог mvlang-читов.
const evalMvLib = require('./evalmv');
// Читы живой игры (MCenter по скриншотам MTool): MV/MZ — server/cheatmv.js,
// RGSS — server/cheatrgss.js. Модули подключаются мягко: если файла нет —
// сервер работает, а /api/cheat/* отвечают «не поддерживается».
let cheatMvLib = null; try { cheatMvLib = require('./cheatmv'); } catch (e) { cheatMvLib = null; }
let cheatRgssLib = null; try { cheatRgssLib = require('./cheatrgss'); } catch (e) { cheatRgssLib = null; }
// 0.87: инспектор игровых объектов (MCenter → «Инспектор»). Единая модель
// сущности, условия, связи, предпросмотр и адаптеры движков; модуль
// подключается мягко — без него сервер работает как раньше.
let gameinspectorLib = null; try { gameinspectorLib = require('./gameinspector'); } catch (e) { gameinspectorLib = null; }
const { GlossaryStore } = require('./glossary');
const coversLib = require('./covers');
const bgmLib = require('./bgm');
const errorreport = require('./errorreport');
// : окно приложения (Edge/Chrome --app) вместо вкладки браузера.
const appwindow = require('./appwindow');
const bgLib = require('./background');
const renpyvarsLib = require('./renpyvars');
const assetLib = require('./gameinspector/asset');
//  (6e): коллекции — словари пар «оригинал→перевод» (type trs) и
// правила замены по dst кэша (type replace), аналог coll-функций оригинала.
const collectionsLib = require('./collections');
// 0.90: серверная защита (rate limit, replay, planId, журнал событий/хуков),
// JSON-переменные и единый детектор движков.
const securityLib = require('./security');
const varjsonLib = require('./varjson');
const engineLib = require('./engine');
const fmLib = require('./fm');
const themesLib = require('./themes');
const { CoverStore } = require('./coverstore');
const { Scheduler } = require('./sched');
// 0.92: независимые серверные модули (полный сбор текста, fingerprint,
// редактор сохранений, лог сообщений, совместимость, редактор карт, руты).
const textharvest = require('./textharvest');
const fingerprintLib = require('./fingerprint');
const saveEditorLib = require('./saveeditor');
const msglogLib = require('./msglog');
const compatLib = require('./compat');
const mapeditorLib = require('./mapeditor');
const { EventContext } = require('./eventctx');
const { createRoutes } = require('./routes');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

// PowerShell-скрипт диалога выбора .exe (см. /api/dialog/pick-exe).
const OT_PICK_EXE_PS = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class OtPickWin {',
  '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);',
  '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);',
  '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
  '}',
  '"@',
  '$otTimer = New-Object System.Windows.Forms.Timer',
  '$otTimer.Interval = 250',
  '$otTimer.Add_Tick({',
  '  $h = [OtPickWin]::FindWindow([NullString]::Value, "Выберите .exe игры")',
  '  if ($h -ne [IntPtr]::Zero) {',
  '    $otTimer.Stop()',
  '    [OtPickWin]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040) | Out-Null',
  '    [OtPickWin]::SetForegroundWindow($h) | Out-Null',
  '  }',
  '})',
  '$otTimer.Start()',
  '$d = New-Object System.Windows.Forms.OpenFileDialog',
  '$d.Title = "Выберите .exe игры"',
  '$d.Filter = "Executable (*.exe)|*.exe|All files|*.*"',
  'if ($d.ShowDialog() -eq "OK") { [Console]::Out.Write($d.FileName) }',
  '$otTimer.Stop()'
].join('\n');

function parseArgv(argv) {
  const out = { port: null, launch: null, noBrowser: false };
  for (const a of argv) {
    if (a.startsWith('--port=')) out.port = parseInt(a.slice(7), 10) || null;
    else if (a.startsWith('--launch=')) out.launch = a.slice(9);
    else if (a === '--no-browser') out.noBrowser = true;
  }
  return out;
}

// Порт из env PORT (если задан и валиден) — удобно для тестового сервера
// и запуска из сторонних скриптов без аргументов.
function envPort() {
  const p = parseInt(process.env.PORT || '', 10);
  return (p > 0 && p < 65536) ? p : null;
}

// Положительный конечный лимит из тела запроса (parseInt + range).
// NaN/0/отрицательное значение раньше протекали в slice(0, limit) (отрицательный
// конец отрезает с хвоста = «почти все файлы») и в счётчики translate (NaN →
// безлимит). Возвращаем def для мусора и max как потолок.
// Нормализация названия игры для поиска дубликатов/другой версии:
// нижний регистр, без версий/чисел/языковых тегов/служебных слов.
function normGameTitle(str) {
  let t = String(str || '').toLowerCase();
  t = t.replace(/[^0-9a-zа-яё]+/g, ' ');
  const drop = /^(v|ver|version|rus|ru|en|jp|jpn|eng|repack|final|demo|beta|alpha|patch|fix|pc|win|windows|android|portable|unlocked|included|dlc|edition|new|the|and|of)$/;
  const toks = t.split(/\s+/).map(w => w.replace(/^(version|ver|v)(?=\d)/, '').replace(/\d+/g, ''))
    .filter(w => w.length > 1 && !drop.test(w));
  return toks.join(' ');
}

// Похожи ли названия игр (дубликат/другая версия): точное совпадение
// нормализованных названий, вхождение (от 8 символов) или пересечение
// значимых слов (Жаккар ≥ 0.6; служебные «game», «story» и т.п. не в счёт).
function titleSimilar(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const sh = a.length <= b.length ? a : b;
  if (sh.length >= 8 && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) return true;
  const gen = new Set(['game', 'games', 'игра', 'игры', 'play', 'story', 'стори']);
  const ta = a.split(' ').filter(x => x.length > 1 && !gen.has(x));
  const tb = b.split(' ').filter(x => x.length > 1 && !gen.has(x));
  if (ta.length < 2 || tb.length < 2) return false;
  const sa = new Set(ta), sb = new Set(tb);
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter++;
  const uni = sa.size + sb.size - inter;
  return uni > 0 && inter / uni >= 0.6;
}

function limitOf(v, def, max) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) return def;
  return max && n > max ? max : n;
}

const ownProp = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// __proto__ присваиваем только как own-свойство (иначе срабатывает сеттер
// прототипа и запись кэша теряется / меняет прототип объекта).
function setMapEntry(map, key, val) {
  if (key === '__proto__') {
    Object.defineProperty(map, key, { value: val, enumerable: true, writable: true, configurable: true });
  } else {
    map[key] = val;
  }
}

// Строгая проверка «target внутри root» (path.relative корректно работает и
// для корня диска C:\ — startsWith(root + sep) там давал C:\\ и всё ломалось).
function isInsideDir(root, target) {
  const rel = path.relative(path.resolve(String(root || '')), path.resolve(String(target || '')));
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// Атомарная запись JSON (tmp + rename) для мест, которые пишут файл trs сами.
function writeJsonAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
    throw e;
  }
}

// Запись patch.xp3 для /api/krkr/translate mode='patch'.
// ВАЖНО: если переводить нечего (patchEntries пуст) — файл НЕ создаём и
// существующий НЕ перезаписываем (раньше в папке игры появлялся пустой
// patch.xp3, а существующий с ресурсами игры терял/перепаковывался зря).
function finalizeKrkrPatch(gameDir, patchEntries) {
  const patchFile = path.join(gameDir, 'patch.xp3');
  let exists = false;
  let existing = null;
  try {
    exists = fs.existsSync(patchFile);
    if (exists) existing = fs.readFileSync(patchFile);
  } catch (e) {
    return { patch: exists ? patchFile : null, error: 'не удалось прочитать существующий patch.xp3: ' + String(e && e.message || e) };
  }
  const entries = Array.isArray(patchEntries) ? patchEntries : [];
  if (!entries.length) {
    if (exists) {
      return {
        patch: patchFile, written: false, kept: true,
        note: 'нечего переводить — существующий patch.xp3 сохранён без изменений'
      };
    }
    return {
      patch: null, written: false, kept: false,
      note: 'нечего переводить — patch.xp3 не создан'
    };
  }
  // Существующий архив с ресурсами игры перечитываем сами (не через
  // mergePatchXp3: тот при ошибке чтения ЛЮБОЙ записи молча возвращает только
  // новые и теряет старые). Ошибка → отказ, файл игры не тронут.
  try {
    const { buildXp3 } = require('./xp3write');
    let merged = entries;
    if (existing && existing.length) {
      const { openXp3 } = require('./xp3');
      const arc = openXp3(existing);
      const override = new Set(entries.map(e => String(e.name).toLowerCase()));
      const base = [];
      for (const n of arc.names()) {
        if (override.has(n.toLowerCase())) continue;
        base.push({ name: n, data: arc.read(n) });
      }
      merged = base.concat(entries);
    }
    fs.writeFileSync(patchFile, buildXp3(merged));
  } catch (e) {
    const why = (existing && existing.length) ? ' (существующий patch.xp3 читается не полностью — не перезаписываю)' : '';
    return { patch: exists ? patchFile : null, error: 'не удалось записать patch.xp3' + why + ': ' + String(e && e.message || e) };
  }
  return { patch: patchFile, written: true, kept: false };
}

// opts.strict=true: при переполнении НЕ рвать сокет, а дочитать тело вхолостую
// и отклонить промис ошибкой { code:'too_large', status:413 } — обработчик
// успеет вернуть понятный JSON 413 (иначе клиент видел ECONNRESET).
function readBody(req, maxBytes, opts) {
  const limit = Number(maxBytes) || 4 * 1024 * 1024;
  const strict = !!(opts && opts.strict);
  return new Promise((resolve, reject) => {
    // ВАЖНО: копить Buffers и декодировать ОДИН раз в конце —
    // посимвольная склейка (acc += chunk) рвёт многобайтовые UTF-8 символы
    // на границах чанков, и японский текст превращается в мусор.
    const chunks = [];
    let len = 0;
    let done = false;
    let tooLarge = false;
    const finish = (fn, v) => { if (done) return; done = true; fn(v); };
    const tooLargeErr = () => {
      const err = new Error('тело запроса больше ' + Math.round(limit / (1024 * 1024)) + ' МБ');
      err.code = 'too_large';
      err.status = 413;
      return err;
    };
    req.on('data', c => {
      if (done) return;
      len += c.length;
      if (len > limit) {
        if (!strict) {
          // Старое поведение для обычных эндпоинтов: обрыв + {}.
          // раньше req.destroy() без resolve() оставлял
          // обработчик навсегда висеть в await readBody; теперь resolve({}).
          try { req.destroy(); } catch (e) { /* noop */ }
          finish(resolve, {});
          return;
        }
        if (!tooLarge) { tooLarge = true; chunks.length = 0; }
        // Жёсткий потолок (4× лимита): бесконечный поток не держим вечно.
        if (len > limit * 4) {
          try { req.destroy(); } catch (e) { /* noop */ }
          finish(reject, tooLargeErr());
        }
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      if (tooLarge) { finish(reject, tooLargeErr()); return; }
      let parsed = {};
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (raw) {
          const v = JSON.parse(raw);
          // Тело API — всегда JSON-объект: null/массив/строка не должны давать
          // TypeError в обработчике (b.exe и т.п.) → 500.
          if (v && typeof v === 'object' && !Array.isArray(v)) parsed = v;
        }
      } catch (e) { parsed = {}; }
      finish(resolve, parsed);
    });
    req.on('error', () => {
      if (tooLarge) finish(reject, tooLargeErr());
      else finish(resolve, {});
    });
  });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    // 0.92: базовые защитные заголовки для всех API-ответов.
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    // CORS: bridge-эндпоинтам (их зовут страницы игр на
    // chrome-extension:// и file://) остаётся '*'; «своим» Origin UI
    // отдаём их Origin (res.__acao), чужие Origin блокируются выше.
    'Access-Control-Allow-Origin': res.__acao || '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-OT-Hook, X-OT-Ts, X-OT-Nonce',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
  });
  res.end(body);
}

// --- эндпоинты, которым нужен CORS '*' ---
// Их вызывают страницы игр (хуки): origin = chrome-extension://… / file:// (null) /
// http://localhost — это не «свои» страницы UI, но им нужен доступ к мосту.
// Всё остальное (config, launch, library, fm, trs…) — только со своего Origin
// (http://127.0.0.1:<port> / http://localhost:<port>) или без Origin (curl/node).
const BRIDGE_OPEN_PATHS = [
  '/api/game/translate', '/api/game/commands', '/api/game/commands/result',
  '/api/game/font',
  '/api/hook/hello', '/api/hook/ready', '/api/hook/ping', '/api/mapper', '/api/overlay/push', '/api/overlay/toggle',
  '/api/renpy/commands', '/api/renpy/commands/result', '/api/renpy/vars/snapshot'
];
function isBridgeOpenPath(p) {
  for (const x of BRIDGE_OPEN_PATHS) {
    if (p === x || p.startsWith(x + '/')) return true;
  }
  return false;
}
// Мост нужен хукам по GET /api/mapper, а POST — это запись настроек UI.
// Раньше весь /api/mapper был открыт любому Origin (любая страница могла
// переписать привязки клавиш/геймпада). POST оставляем только своим.
function isBridgeOpenRequest(p, method) {
  if (p === '/api/mapper') return method === 'GET';
  return isBridgeOpenPath(p);
}

// Один process-level exit-хук на все createApp (иначе каждый createApp вешал
// свой слушатель и держал в памяти trsBuf всех инстансов).
const trsExitFns = new Set();
let trsExitHookInstalled = false;
function registerTrsExitFn(fn) {
  trsExitFns.add(fn);
  if (!trsExitHookInstalled) {
    trsExitHookInstalled = true;
    process.on('exit', () => {
      for (const f of Array.from(trsExitFns)) {
        try { f(); } catch (e) { /* noop */ }
      }
    });
  }
}

// --- фабрика приложения (отделяется от main, чтобы тесты поднимали его на случайном порту) ---
function createApp(opts) {
  const o = opts || {};
  const config = new Config(o.configFile || path.join(DATA_DIR, 'config.json')).load();
  const library = new Library(o.libraryFile || path.join(DATA_DIR, 'library.json'),
    { coversDir: o.coversDir || path.join(path.dirname(o.libraryFile || path.join(DATA_DIR, 'library.json')), 'covers') }).load();
  // 0.91 (B7): обложки — файлы data/covers/<id>.<ext>, не base64 в library.json.
  const coverStore = new CoverStore(o.coversDir || path.join(path.dirname(library.file), 'covers'));
  library.attachCoverStore(coverStore);
  try {
    const mig = library.migrateCovers();
    if (mig && mig.covers) {
      console.log('[library] обложки мигрированы: ' + JSON.stringify(mig));
    }
  } catch (eMig) {
    console.error('[library] миграция обложек не удалась (library.json не изменён, бэкап рядом): ' + (eMig && eMig.message || eMig));
  }
  // 0.87/T-05: токен моста X-OT-Hook. Секрет установки — data/hook-secret
  // (32 случайных байта hex, создаётся при первом запуске, 0600). Токен игры
  // = sha256(secret + '\n' + normExe(exe))[0..32]. launch кладёт его хуку в
  // env OT_HOOK_TOKEN; хуки 0.87 шлют заголовок X-OT-Hook во всех запросах
  // к мосту. Мягкая схема (обратная совместимость): пока хук игры не прислал
  // верный токен, запросы этой игры без заголовка разрешены (старые хуки
  // 0.85, NW.js-страница без доступа к env); после первого верного токена
  // запросы без заголовка/с чужим токеном получают 403.
  const hooksStateDir = path.dirname(o.configFile || path.join(DATA_DIR, 'config.json'));
  // 0.90: журнал событий безопасности/ошибок (кольцо + data/logs/events.jsonl).
  const security = securityLib.createSecurity({ logFile: path.join(hooksStateDir, 'logs', 'events.jsonl') });
  const hookSecretFile = path.join(hooksStateDir, 'hook-secret');
  let hookSecret = '';
  try {
    hookSecret = fs.readFileSync(hookSecretFile, 'utf8').trim();
    if (!/^[a-f0-9]{32,}$/.test(hookSecret)) hookSecret = '';
  } catch (e) { hookSecret = ''; }
  if (!hookSecret) {
    hookSecret = crypto.randomBytes(32).toString('hex');
    try {
      fs.mkdirSync(path.dirname(hookSecretFile), { recursive: true });
      fs.writeFileSync(hookSecretFile, hookSecret, { mode: 0o600 });
    } catch (e) { /* без файла секрет живёт до перезапуска */ }
  }
  const hookNormExe = (exe) => String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
  const hookTokenFor = (exe) => {
    const e = hookNormExe(exe);
    if (!e) return '';
    return crypto.createHash('sha256').update(hookSecret + '\n' + e, 'utf8').digest('hex').slice(0, 32);
  };
  const hookVerified = new Set(); // normExe игр, чей хук уже присылал верный токен
  // 0.90: версия хука из hello (для диагностики устаревших хуков и строгой
  // авторизации: хук 0.90 обязан слать X-OT-Hook + X-OT-Nonce/X-OT-Ts).
  const hookVer = new Map();
  const hookHdr = (req, name) => String((req && req.headers && req.headers[name]) || '').trim();
  const sameSecret = (a, b) => {
    try {
      const ba = Buffer.from(String(a || ''), 'utf8');
      const bb = Buffer.from(String(b || ''), 'utf8');
      return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
    } catch (e) { return false; }
  };
  // true — запрос можно пускать; false — 403.
  // 0.90: строгая схема для хуков 0.90 (версия из hello): токен обязателен,
  // плюс проверка повтора (X-OT-Nonce/X-OT-Ts). Устаревшие хуки (версия
  // неизвестна или < 0.90) допускаются в режиме совместимости, но
  // фиксируются в диагностике (/api/security/status) и журнале.
  // Запросы своего UI (Origin = наш порт) токену не подлежат.
  // 0.91: verHint — версия, заявленная в теле первого hello/ready; нужна,
  // чтобы строгий режим 0.90+ применялся ещё до записи версии в hookVer
  // (запись — только после успешной проверки токена, T-SEC5).
  function hookAuth(exe, req, verHint) {
    if (req && req.__otOwnOrigin) return true;
    const strictBridge = !!(req && req.__otRequireHookToken); // 0.93 SEC-01: Origin null/чужой localhost или браузерный cross-site
    const e = hookNormExe(exe);
    if (!e) return strictBridge ? false : true;
    const got = hookHdr(req, 'x-ot-hook');
    const want = hookTokenFor(e);
    const v = hookVer.get(e) || String(verHint || '');
    const isNewHook = !!v && !securityLib.isLegacyVersion(v);
    if (got && sameSecret(got, want)) {
      const nonce = hookHdr(req, 'x-ot-nonce');
      const tsRaw = hookHdr(req, 'x-ot-ts');
      if (nonce || tsRaw) {
        const chk = security.checkReplay(e, nonce, Number(tsRaw));
        if (!chk.ok) {
          security.noteReject(e, 'replay:' + chk.reason);
          return false;
        }
      } else if (isNewHook) {
        security.noteReject(e, 'missing_nonce');
        return false;
      }
      hookVerified.add(e);
      security.noteHook(e, { version: v, verified: true });
      return true;
    }
    if (got) {                       // чужой/испорченный токен
      security.noteReject(e, 'bad_token');
      return false;
    }
    if (hookVerified.has(e)) {       // после верификации — только с токеном
      security.noteReject(e, 'missing_token');
      return false;
    }
    if (strictBridge) {              // 0.93 SEC-01: из браузерного контекста без токена — 403, без legacy
      security.noteReject(e, 'untrusted_origin_token_required');
      return false;
    }
    if (isNewHook) {                 // хук 0.90 без токена не пускаем
      security.noteReject(e, 'missing_token');
      return false;
    }
    security.noteHook(e, { version: v, legacy: true, verified: false });
    return true;                     // старый нативный хук: режим совместимости (диагностика)
  }
  function securitiesEvent(exe, req, msg) {
    try { security.event({ kind: 'hook_reject', exe: exe, route: String(req && req.url || ''), status: 403, msg: msg }); } catch (e) { /* noop */ }
  }
  // 0.87: строгая проверка для body-эндпоинтов моста. Запрос без привязки к
  // игре проходит, только пока ни одна игра не верифицирована.
  function hookAuthFor(exe, req, verHint) {
    if (req && req.__otOwnOrigin) return true;
    const e = hookNormExe(exe);
    if (!e) return (req && req.__otRequireHookToken) ? false : (hookVerified.size === 0);
    return hookAuth(exe, req, verHint);
  }
  // 0.91/T-SEC5+F-1: проверка именно токена (не наличия заголовка и не own-origin).
  function hookTokenOk(exe, req) {
    const e = hookNormExe(exe);
    if (!e) return false;
    return sameSecret(hookHdr(req, 'x-ot-hook'), hookTokenFor(e));
  }
  // 0.91/T-SEC5: hookVer ограничен по размеру (защита памяти от потока
  // неавторизованных hello/версий).
  function setHookVer(exe, ver) {
    const e = hookNormExe(exe);
    const v = String(ver || '').slice(0, 40);
    if (!e || !v) return false;
    if (!hookVer.has(e) && hookVer.size >= 512) {
      const first = hookVer.keys().next().value;
      if (first !== undefined) hookVer.delete(first);
    }
    hookVer.set(e, v);
    return true;
  }
  // 0.90: HTTP-коды отказа авторизации: 403 (совместимо с 0.87).
  const rateRules = Object.assign({
    'bridge/translate': { rate: 200, burst: 600 },
    'game/commands': { rate: 200, burst: 600 },
    'overlay': { rate: 120, burst: 360 },
    'inspector': { rate: 150, burst: 500 },
    'cheat/fm': { rate: 200, burst: 600 },
    'hello/ping': { rate: 30, burst: 90 },
    'api': { rate: 600, burst: 2000 }
  }, (o.rateLimits && typeof o.rateLimits === 'object') ? o.rateLimits : {});
  function rateScopeOf(p) {
    if (p === '/api/game/translate' || p === '/api/krkr/translate' || p === '/api/wolf/translate' || p === '/api/ue/translate') return 'bridge/translate';
    if (p.startsWith('/api/game/commands') || p === '/api/mapper' || p === '/api/renpy/commands' || p === '/api/game/font') return 'game/commands';
    if (p.startsWith('/api/overlay')) return 'overlay';
    if (p.startsWith('/api/inspector')) return 'inspector';
    if (p.startsWith('/api/cheat') || p.startsWith('/api/cheats') || p.startsWith('/api/fm') || p.startsWith('/api/saves') || p.startsWith('/api/maps')) return 'cheat/fm';
    if (p === '/api/hook/hello' || p === '/api/hook/ready' || p === '/api/hook/ping') return 'hello/ping';
    if (p.startsWith('/api/ui/')) return '';   // heartbeat окна не лимитируем
    return 'api';
  }
  // : маппер контроллеров/клавиш — таблица «действие -> клавиша/геймпад»
  // в data/mappings.json (дефолты — server/mapper.js). Опция mapperFile нужна
  // тестам, чтобы не трогать рабочий data/.
  const mapper = new mapperLib.Mapper(o.mapperFile || path.join(DATA_DIR, 'mappings.json')).load();
  const trs = new TrsCache(o.trsDir || path.join(DATA_DIR, 'trs'));
  // : хранилище читов (data/cheats/<sha1(exe)>.json). Путь к файлу
  // игры передаётся env OT_CHEAT_FILE (ставится в launchGame ниже).
  const cheats = new cheatsLib.CheatStore(o.cheatsDir || path.join(DATA_DIR, 'cheats'));
  //  (6a): очередь команд для живой игры (POST /api/mv/eval ->
  // хук опрашивает GET /api/game/commands -> POST /api/game/commands/result).
  // Последние 50 результатов хранятся в памяти (GET /api/mv/result?id=...).
  const mveval = new evalMvLib.EvalMvQueue(o.mvEvalOpts || {});
  // --- Читы живой игры (аналог MCenter): реестр живых игр и Lock-статусы. ---
  // Живые игры = те, чей хук опрашивал /api/game/commands за последние 12 с.
  const cheatLive = cheatMvLib ? new cheatMvLib.LiveRegistry({ pruneMs: 12000 }) : null;
  const cheatLocks = cheatMvLib ? new cheatMvLib.LockStore(o.cheatsDir || path.join(DATA_DIR, 'cheats')) : null;
  // : локализация названий переменных (data/varloc/<sha1(exe)>.json).
  // Опция varlocDir — для тестов, чтобы не трогать рабочий data/.
  const varloc = new varlocLib.VarLocStore(o.varlocDir || path.join(DATA_DIR, 'varloc'));
  // : история/снимки читов (data/cheats/<sha1>.hist.json).
  const cheathist = new cheathistLib.CheatHistoryStore(o.cheatsDir || path.join(DATA_DIR, 'cheats'));
  // : пользовательские пресеты читов (data/cheats/presets.json).
  const cheatPresets = new cheatPresetsLib.CheatPresetStore(path.join(o.cheatsDir || path.join(DATA_DIR, 'cheats'), 'presets.json'));
  // Движок игры для читов: карта data/engine-scan.json (by[engine] = [{exe,name}])
  // + эвристика по файлам игры (MV/MZ, Ren'Py, NW.js, RGSS).
  const cheatEngByExe = new Map();
  try {
    const sc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'engine-scan.json'), 'utf8'));
    for (const eng of Object.keys(sc.by || {})) {
      for (const it of (sc.by[eng] || [])) {
        if (it && it.exe) cheatEngByExe.set(String(it.exe).toLowerCase().replace(/\//g, '\\'), eng);
      }
    }
  } catch (e) { /* нет скана — только эвристика */ }
  function cheatEngineOf(exe) {
    if (!exe || !path.isAbsolute(String(exe))) return '';
    const k = String(exe || '').toLowerCase().replace(/\//g, '\\');
    if (cheatEngByExe.has(k)) return cheatEngByExe.get(k);
    // 0.90: единый детектор движков (server/engine.js). Имена совместимы с
    // прежними значениями ('mv','mz','rgss','renpy','nw'); прочие движки не
    // имеют читов/инспектора и возвращают '' (как и раньше для неизвестных).
    try {
      const e = engineLib.detectEngine(String(exe));
      if (e === 'mv' || e === 'mz' || e === 'rgss' || e === 'renpy' || e === 'nw') return e;
    } catch (e2) { /* fallback ниже */ }
    return '';
  }
  function cheatLibFor(eng) {
    if (eng === 'rgss') return cheatRgssLib;
    if (eng === 'mv' || eng === 'mz') return cheatMvLib;
    return null;
  }
  // --- : очередь машинного перевода неизвестных словарю названий ---
  // Офлайн-словарь (server/varloc.js) отвечает сразу и без сети; сюда
  // попадают только имена, которых в словаре нет. Один запрос — не больше
  // VAR_AUTO_PER_REQ имён; одинаковые имена не отправляются повторно
  // (varlocInflight). При ошибке движка запись не создаётся — интерфейс
  // продолжает показывать оригинальное имя.
  // 0.89 QA: раньше за один /api/varloc/batch в очередь шло не больше 6 имён,
  // а клиент помечал все 500+ как «отправленные» — остальные не переводились
  // никогда (жалоба «переводится 4 пункта из 500»). Теперь в очередь идут все.
  const VAR_AUTO_PER_REQ = 600;
  const VAR_AUTO_MAX_INFLIGHT = 2000;
  const varlocInflight = new Set();   // key: lang|engine|name
  const varlocQueue = [];             // [{exe, lang, engine, name, kind}]
  let varlocDrainBusy = false;
  function varAutoEngineOk(engineId) {
    const cfg = (config.get('engines') || {})[engineId || ''];
    if (!cfg) return false;
    if (engineId === 'openai') return cfg.enabled !== false && !!String(cfg.url || '').trim();
    return cfg.enabled !== false;
  }
  function varAutoPending(exe, lang) {
    let n = 0;
    const k = String(exe || '').toLowerCase().replace(/\//g, '\\');
    for (const x of varlocQueue) if (String(x.exe || '').toLowerCase().replace(/\//g, '\\') === k && x.lang === lang) n++;
    for (const key of varlocInflight) {
      // ключ lang|engine|name (без exe) — считаем по языку.
      // 0.87-фикс (аудит): раньше искали '|'+lang+'|' (с ведущим разделителем),
      // а ключ начинается с lang — счётчик всегда был 0, и UI переставал опрашивать.
      if (String(key).split('|')[0] === String(lang)) n++;
    }
    return n;
  }
  function scheduleVarLocAuto(exe, lang, engine, unknown) {
    if (!Array.isArray(unknown) || !unknown.length) return 0;
    let added = 0;
    for (const it of unknown) {
      if (added >= VAR_AUTO_PER_REQ) break;
      const name = String(it && it.name != null ? it.name : '').trim();
      if (!name) continue;
      const key = lang + '|' + (engine || '') + '|' + name;
      if (varlocInflight.has(key)) continue;
      if (varlocQueue.length + varlocInflight.size >= VAR_AUTO_MAX_INFLIGHT) break;
      varlocInflight.add(key);
      // 0.89 QA: язык-источник: по письменности имени; для имён из одних кандзи
      // (scriptLangOfName даёт 'zh') берём язык игры — японские игры часто пишут
      // имена только иероглифами, и перевод zh->en переводил бы их неверно.
      let from = '';
      try { from = varlocLib.scriptLangOfName ? varlocLib.scriptLangOfName(name) : ''; } catch (e) { from = ''; }
      try {
        const gl = resolveFromLang(exe);
        if (gl && (!from || (from === 'zh' && gl === 'ja'))) from = gl;
      } catch (e) { /* noop */ }
      varlocQueue.push({ exe: exe, lang: lang, engine: engine || '', name: name, kind: (it && it.kind) || '', key: key, from: from });
      added++;
    }
    if (added) varlocDrain();
    return added;
  }
  async function varlocDrain() {
    if (varlocDrainBusy) return;
    varlocDrainBusy = true;
    try {
      // 0.89 QA: 4 параллельных воркера — 500+ имён переводятся за разумное время.
      const worker = async () => {
        while (varlocQueue.length) {
          const job = varlocQueue.shift();
          try {
            if (!varAutoEngineOk(job.engine)) continue;
            const o = { fetch: fetchImpl };
            if (job.from) o.from = job.from;
            const label = await engines.translateVarName(job.name, job.lang, job.engine, config.get('engines'), o);
            const clean = label ? String(label).trim() : '';
            if (clean && clean !== job.name) {
              varloc.putAuto(job.exe, job.lang, job.engine, job.name, clean);
            }
          } catch (e) {
            // Движок недоступен/ошибка — молча оставляем оригинал (без записи).
          } finally {
            varlocInflight.delete(job.key);
          }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    } finally {
      varlocDrainBusy = false;
    }
  }
  // Результат eval-команды с ожиданием (хук опрашивает очередь раз в ~1.5 с).
  // 0.86: getResult()===null означает «id неизвестен» (результат вытеснен или
  // команда не ставилась) — раньше такой ответ ждал до таймаута 20 с и
  // превращался в ложную ошибку «хук не ответил». Теперь — сразу ошибка.
  function waitEvalResult(id, ms) {
    return new Promise((resolve) => {
      const deadline = Date.now() + (ms || 5000);
      const tick = () => {
        let r = null;
        let known = true;
        try { r = mveval.getResult(id); } catch (e) { r = null; }
        if (r === null) known = false;
        if (r && !r.pending) return resolve(r);
        if (!known) return resolve({ ok: false, error: 'результат команды потерян (id ' + id + ' неизвестен)', status: 'lost' });
        if (Date.now() > deadline) return resolve({ ok: false, error: 'таймаут: хук игры не ответил (игра запущена?)', status: 'timeout' });
        setTimeout(tick, 120);
      };
      tick();
    });
  }
  // : живой снимок игры (общий для /api/cheat/state и снимков состояния).
  async function liveSnapshotFor(exe) {
    const eng = cheatEngineOf(exe);
    const cl = cheatLibFor(eng);
    if (!cl) return { ok: false, error: 'читы для движка не поддерживаются: ' + (eng || 'неизвестный') };
    try {
      const entry = mveval.enqueue(exe, cl.snapshotCode());
      const r = await waitEvalResult(entry.id, 5000);
      if (!r.ok) {
        let err = r.error || 'ошибка снимка';
        // 0.91: диагностика при таймауте — если хук на связи, но игру не
        // подтвердила готовность (ready=false), подсказываем причину.
        try {
          const hk = security.hooks().find(h => hookNormExe(h.exe) === hookNormExe(exe));
          if (hk && hk.verified && !hk.ready) {
            err += ' (хук на связи, но игра не подтвердила готовность: возможна ошибка скрипта, модальное окно или незавершённая загрузка)';
          }
        } catch (eHk) { /* noop */ }
        return { ok: false, error: err, status: r.status || 'error' };
      }
      // : обрезанный JSON (слишком большой снимок) приходит строкой —
      // не отдаём его как «снимок», иначе панель читов зависала бы навсегда.
      if (!r.result || typeof r.result !== 'object') return { ok: false, error: 'снимок игры не JSON (слишком большой?)' };
      return { ok: true, engine: eng, snapshot: r.result };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }
  // 0.90: опасные операции — серверное подтверждение, автоснимок «до»,
  // транзакционная проверка planId (см. docs/SECURITY-REPORT-090.md).
  function isLiveHook(exe) {
    try {
      const k = String(exe || '').toLowerCase().replace(/\//g, '\\');
      return !!(cheatLive && cheatLive.list().some(x => String(x.exe || '').toLowerCase().replace(/\//g, '\\') === k));
    } catch (e) { return false; }
  }
  async function savePreSnapshot(exe, label) {
    if (!exe || !isLiveHook(exe)) return null;
    try {
      const live = await liveSnapshotFor(exe);
      if (!live || !live.ok) return null;
      const state = cheathistLib.extractState(live.snapshot);
      const snap = cheathist.saveSnap(exe, label || ('pre-restore ' + new Date().toISOString()), state, { source: 'pre-restore', auto: 1 });
      return { id: snap.id, name: snap.name };
    } catch (e) { return null; }
  }
  function needConfirm(res, b, plan) {
    if (b && b.confirm === true) return false;
    sendJson(res, 400, {
      ok: false, status: 'confirm_required',
      error: 'требуется подтверждение (confirm:true)',
      plan: plan || null
    });
    return true;
  }
  function planHashOf(v) {
    try { return crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex'); } catch (e) { return ''; }
  }
  function issuePlan(op, exe, payload, ttlMs) {
    try { return security.issuePlan(Object.assign({ op: op, exe: hookNormExe(exe) }, payload), { ttlMs: ttlMs || 60000 }); } catch (e) { return null; }
  }
  function checkPlan(b, op, exe, payload) {
    // 0.93 (SEC-03): planId обязателен; пустой/отсутствующий planId больше не
    // пропускает операцию (раньше confirm:true без плана выполнял restore/preset).
    if (!b || !b.planId) {
      try { security.event({ kind: 'plan', exe: hookNormExe(exe), route: op, status: 409, msg: 'missing_plan' }); } catch (e) { /* noop */ }
      return { ok: false, status: 'plan_required', error: 'нужен planId: получите его через dryRun с теми же параметрами' };
    }
    try {
      const r = security.consumePlan(String(b.planId), Object.assign({ op: op, exe: hookNormExe(exe) }, payload));
      if (r && r.ok) return { ok: true };
      security.event({ kind: 'plan', exe: hookNormExe(exe), route: op, status: 409, msg: String(r && r.reason || 'mismatch') });
      return { ok: false, status: 'stale_plan', error: 'план устарел или уже использован (' + String(r && r.reason || 'mismatch') + ')' };
    } catch (e) { return { ok: false, status: 'stale_plan', error: 'план недействителен' }; }
  }
  // : выполнить план штатных act-действий пачками (восстановление снимка).
  // Каждая пачка ставится в очередь сразу и ждётся параллельно — так хук
  // забирает до 20 команд за один опрос (~1.5 с), а не по одной.
  // 0.86: прогресс (onProgress({done,total,applied,failed})), отмена
  // (opts.shouldStop()), пауза при серии ошибок: если игра перестала
  // отвечать (подряд abortedAfter ошибок), план НЕ дожимается до конца —
  // возвращается честный частичный результат с aborted:true.
  // 0.93 (MC-04): единая классификация результата act-команды. RGSS-хук
  // возвращает строки "error: …"/"not supported…", MV/MZ-хук — {ok:false}
  // внутри result; раньше applyActPlan считал такие действия применёнными.
  function classifyActResult(eng, r) {
    const rr = (r && typeof r === 'object') ? r : {};
    let ok = !!rr.ok;
    let actRes = rr.result;
    let err = rr.ok ? '' : (rr.error || 'ошибка');
    let status = ok ? 'ok' : (rr.status === 'timeout' ? 'timeout' : 'execution_error');
    if (ok && eng === 'rgss' && typeof actRes === 'string' && (/^error:/.test(actRes) || /not supported/i.test(actRes))) {
      ok = false;
      status = /not supported/i.test(actRes) ? 'unsupported' : 'execution_error';
      err = actRes;
      actRes = null;
    }
    if (ok && actRes && typeof actRes === 'object' && !Array.isArray(actRes) && actRes.ok === false) {
      ok = false;
      status = 'execution_error';
      err = String(actRes.error || actRes.message || 'действие не выполнено игрой');
      actRes = null;
    }
    return { ok: ok, result: actRes, error: err, status: status };
  }
  async function applyActPlan(exe, plan, opts) {
    const o = opts || {};
    const eng = cheatEngineOf(exe);
    const cl = cheatLibFor(eng);
    if (!cl) return { ok: false, error: 'читы для движка не поддерживаются: ' + (eng || 'неизвестный'), applied: 0, failed: 0, total: Array.isArray(plan) ? plan.length : 0 };
    const list = Array.isArray(plan) ? plan : [];
    let applied = 0;
    let failed = 0;
    let done = 0;
    let consecutiveFail = 0;
    let aborted = false;
    let cancelled = false; // 0.89: остановлено через shouldStop() — отмена, а не сбой
    const abortAfter = Number.isFinite(Number(o.abortAfter)) && Number(o.abortAfter) > 0 ? Number(o.abortAfter) : 20;
    const errors = [];
    const report = () => {
      if (typeof o.onProgress === 'function') {
        try { o.onProgress({ done: done, total: list.length, applied: applied, failed: failed }); } catch (e) { /* noop */ }
      }
    };
    report();
    if (typeof o.shouldStop === 'function' && o.shouldStop()) {
      return { ok: false, applied: 0, failed: 0, total: list.length, errors: [], aborted: true, cancelled: true };
    }
    for (let i = 0; i < list.length; i += cheathistLib.RESTORE_CHUNK) {
      if (typeof o.shouldStop === 'function' && o.shouldStop()) { aborted = true; cancelled = true; break; }
      const chunk = list.slice(i, i + cheathistLib.RESTORE_CHUNK);
      const entries = [];
      for (const item of chunk) {
        try {
          const code = cl.actCode(item.act, item.args || {});
          entries.push({ item: item, entry: mveval.enqueue(exe, code) });
        } catch (e) {
          failed++; done++;
          errors.push(item.act + ': ' + String(e && e.message || e));
        }
      }
      const results = await Promise.all(entries.map(x => waitEvalResult(x.entry.id, 20000)));
      for (let k = 0; k < entries.length; k++) {
        const r = results[k];
        done++;
        const cr = classifyActResult(eng, r);
        if (cr.ok) { applied++; consecutiveFail = 0; }
        else {
          failed++; consecutiveFail++;
          errors.push(entries[k].item.act + ': ' + (cr.error || 'ошибка'));
        }
      }
      report();
      // Игра перестала отвечать (серия ошибок подряд) — дальше не долбим.
      if (consecutiveFail >= abortAfter) { aborted = true; break; }
    }
    const out = { ok: failed === 0 && !aborted, applied: applied, failed: failed, total: list.length, errors: errors.slice(0, 20) };
    if (aborted) out.aborted = true;
    if (cancelled) out.cancelled = true;
    if (errors.length > 20) out.errorsTotal = errors.length;
    return out;
  }

  // 0.86: проверка восстановления — перечитать живой снимок игры и сравнить
  // с целевым состоянием. Возвращает {ok, matched, mismatched:[...], error?}.
  async function verifyRestoreState(exe, targetState) {
    if (targetState && targetState.truncated) {
      return { ok: false, partial: true, error: 'снимок неполный: полная проверка невозможна', total: 1, matched: false, mismatched: [] };
    }
    const live = await liveSnapshotFor(exe);
    if (!live.ok) return { ok: false, error: live.error || 'снимок игры не получен', mismatched: [] };
    const cur = cheathistLib.extractState(live.snapshot);
    const df = cheathistLib.stateDiff(targetState || {}, cur);
    const mism = [];
    for (const v of df.variables.slice(0, 20)) mism.push({ kind: 'variable', id: v.id, target: v.a, actual: v.b });
    for (const v of df.switches.slice(0, 20)) mism.push({ kind: 'switch', id: v.id, target: v.a, actual: v.b });
    for (const v of df.selfSwitches.slice(0, 20)) mism.push({ kind: 'selfSwitch', id: v.id, target: v.a, actual: v.b });
    for (const v of df.items.slice(0, 20)) mism.push({ kind: 'item', id: v.id, target: v.a, actual: v.b });
    for (const v of df.weapons.slice(0, 20)) mism.push({ kind: 'weapon', id: v.id, target: v.a, actual: v.b });
    for (const v of df.armors.slice(0, 20)) mism.push({ kind: 'armor', id: v.id, target: v.a, actual: v.b });
    if (df.gold) mism.push({ kind: 'gold', id: 0, target: df.gold.a, actual: df.gold.b });
    return { ok: df.total === 0, total: df.total, matched: df.total === 0, mismatched: mism.slice(0, 40) };
  }

  // 0.86: фоновые задания восстановления снимка (прогресс для UI).
  // POST /api/cheat/snapshot/restore {async:true} -> {job}; статус:
  // GET /api/cheat/snapshot/restore/status?job=... -> {state, done, total,
  // applied, failed, result?}. Храним последние 10 заданий.
  const restoreJobs = new Map();
  function restoreJobNew(exe, snap, plan, state, extra) {
    const id = 'rs-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const job = { id: id, exe: exe, snap: { id: snap.id, name: snap.name }, state: 'running', done: 0, total: plan.length, applied: 0, failed: 0, t: Date.now(), cancel: false, result: null, truncated: !!(extra && extra.truncated), omitted: (extra && extra.omitted) || null };
    restoreJobs.set(id, job);
    // 0.91 (P-2): вытесняем только завершённые задания, running не трогаем.
    if (restoreJobs.size > 10) {
      for (const [jid, j] of restoreJobs) {
        if (restoreJobs.size <= 10) break;
        if (j.state !== 'running') restoreJobs.delete(jid);
      }
    }
    (async () => {
      try {
        const r = await applyActPlan(exe, plan, {
          shouldStop: () => job.cancel === true,
          onProgress: (p) => { job.done = p.done; job.applied = p.applied; job.failed = p.failed; }
        });
        let verify = null;
        if (r.applied > 0) verify = await verifyRestoreState(exe, state);
        job.result = Object.assign({ id: snap.id, name: snap.name }, r, { verify: verify });
        if (job.truncated) { job.result.truncated = true; job.result.omitted = job.omitted; job.result.ok = false; job.result.partial = true; job.result.warning = 'снимок неполный: часть данных не восстановлена'; }
        job.state = r.cancelled ? 'cancelled' : (r.ok && verify && verify.ok ? 'done' : (r.ok && !verify ? 'done' : 'partial'));
        if (job.truncated) job.state = 'partial';
        if (r.ok && verify && !verify.ok) { job.result.ok = false; job.result.partial = true; }
        try {
          cheathist.add(exe, { act: 'snapshot.restore', args: { id: snap.id, name: snap.name }, ok: !!job.result.ok, status: r.cancelled ? 'cancelled' : (job.result.ok ? 'ok' : 'partial'), result: 'applied ' + r.applied + '/' + r.total });
        } catch (e) { /* noop */ }
      } catch (e) {
        job.state = 'error';
        job.result = { ok: false, error: String(e && e.message || e), applied: job.applied, failed: job.failed, total: job.total };
      }
      job.finishedAt = Date.now();
    })();
    return job;
  }
  // : глоссарий терминов (аналог Noun Correction оригинала) —
  // data/glossary/_global.json + data/glossary/<sha1(exe)>.json.
  // Авто-применение — пост-обработка в translateForGame ниже.
  const glossary = new GlossaryStore(o.glossaryDir || path.join(DATA_DIR, 'glossary'));
  //  (6e): коллекции — data/collections/<slug>.json (опция
  // collectionsDir — для тестов, чтобы не трогать рабочий data/).
  const collections = new collectionsLib.CollectionsStore(o.collectionsDir || path.join(DATA_DIR, 'collections'));
  // : мастер отчётов об ошибках (AI) — каталог data/error-reports/,
  // отчёт на сообщение = <ts>.json. Опция errorReportDir — для тестов.
  const errorReportDir = o.errorReportDir || path.join(DATA_DIR, 'error-reports');
  const publicDir = o.publicDir || PUBLIC_DIR;
  // : корень data/ для фонов (data/backgrounds/) — опция для тестов.
  const dataRoot = o.dataRoot || ROOT;
  // ВАЖНО: dataRoot — это КОРЕНЬ проекта (background.js/themes.js сами
  // добавляют 'data/…'). Поэтому подкаталоги данных здесь тоже через 'data':
  // иначе свои BGM-треки и экспорт текста уезжали в <проект>/bgm и
  // <проект>/exports вместо data/bgm и data/exports (как в документации
  // и в .gitignore, где игнорируется только data/).
  const dataSubDir = (name) => path.join(dataRoot, 'data', name);
  const fetchImpl = o.fetchImpl || ((...a) => fetch(...a));
  const session = new Session();
  // --- Присутствие окна интерфейса -------------------------------------
  // UI шлёт heartbeat: POST /api/ui/hello при открытии и /api/ui/ping каждые
  // 2 с; при закрытии окна — /api/ui/bye (sendBeacon). Когда все окна
  // закрыты (и после bye истёк короткий grace — перезагрузка страницы
  // успевает заново поздороваться), вызываем o.onAllUiClosed: main()
  // останавливает сервер. Без колбэка (тесты, curl) сервер живёт как раньше:
  // «защёлка» срабатывает только после первого hello от UI.
  // Таймаут «пропал heartbeat»: запас на троттлинг таймеров фонового окна.
  // Chromium (Edge/Chrome) в скрытом окне старше 5 минут будит таймеры не чаще
  // раза в минуту; с прежним порогом 7 с heartbeat «замолкал» и сервер выходил,
  // пока окно свёрнуто или закрыто полноэкранной игрой. Явное закрытие окна
  // ловится по bye (sendBeacon) и гасит сервер за grace-паузу.
  const uiIdleMs = Number.isFinite(o.uiIdleMs) ? Math.max(50, o.uiIdleMs) : 120000;
  const uiCloseGraceMs = Number.isFinite(o.uiCloseGraceMs) ? Math.max(0, o.uiCloseGraceMs) : 3000;
  const uiClients = new Map(); // id окна -> метка последнего heartbeat
  let uiSeen = false;
  let uiGoneTimer = null;
  let uiGoneDone = false;
  function uiCancelGone() {
    if (uiGoneTimer) { clearTimeout(uiGoneTimer); uiGoneTimer = null; }
  }
  function uiTouch(id) {
    if (id == null || id === '') return;
    uiClients.set(String(id), Date.now());
    uiSeen = true;
    uiGoneDone = false;
    uiCancelGone();
  }
  function uiScheduleGone() {
    if (!uiSeen || uiGoneTimer || uiGoneDone || uiClients.size) return;
    if (typeof o.onAllUiClosed !== 'function') return;
    uiGoneTimer = setTimeout(() => {
      uiGoneTimer = null;
      if (uiClients.size) return;
      uiGoneDone = true;
      try { o.onAllUiClosed(); } catch (e) { /* noop */ }
    }, uiCloseGraceMs);
  }
  function uiSweep() {
    const now = Date.now();
    for (const [id, ts] of Array.from(uiClients.entries())) {
      if (now - ts > uiIdleMs) uiClients.delete(id);
    }
    if (uiSeen && !uiClients.size) uiScheduleGone();
  }
  const uiSweepMs = Math.max(25, Math.min(500, Math.floor(uiIdleMs / 2)));
  const uiSweepTimer = setInterval(uiSweep, uiSweepMs);
  if (uiSweepTimer.unref) uiSweepTimer.unref();
  // : оверлей-«плашка» — последняя переведённая строка от хуков.
  // Состояние сохраняется рядом с конфигом (data/overlay.json; в тестах
  // configFile во временном каталоге — рабочий data/ не трогается).
  const overlay = new OverlayStore(o.overlayFile !== undefined
    ? o.overlayFile
    : path.join(path.dirname(o.configFile || path.join(DATA_DIR, 'config.json')), 'overlay.json'));
  // Один фоновый процесс закрепления окна оверлея (POST /api/overlay/topmost).
  let overlayTopmost = null;
  //  (6d): live-редактор переменных Ren'Py — REST-очередь команд
  // (set/inc/dec/get) + последний снимок store от хука игры.
  const renpyVars = new renpyvarsLib.RenpyVars();
  //  (6f): файловый менеджер — песочница = папка игры из библиотеки
  // (произвольный корень — только при явном разрешении fmAllowCustomRoot
  // или env OT_FM_ANY_ROOT=1).
  const fmAllowAnyRoot = o.fmAllowCustomRoot !== undefined
    ? !!o.fmAllowCustomRoot
    : process.env.OT_FM_ANY_ROOT === '1';
  const fm = new fmLib.Fm(library, { allowCustomRoot: fmAllowAnyRoot, journalDir: path.join(hooksStateDir, 'fm-journal') });

  // --- 0.87: инспектор игровых объектов (server/gameinspector) ---
  // Фасад получает сервисы приложения: движок игры, живой снимок, eval-очередь
  // (ленивая загрузка деталей), пачку act-действий, снимки/историю и
  // локализацию имён. Никаких новых путей исполнения кода: инспектор умеет
  // только декларативные действия из белого списка движка.
  async function applyInspectorActs(exe, acts) {
    const eng = cheatEngineOf(exe);
    const cl = cheatLibFor(eng);
    const list = Array.isArray(acts) ? acts.slice(0, 200) : [];
    const out = { ok: true, applied: 0, failed: 0, results: [] };
    if (!cl) return { ok: false, applied: 0, failed: 0, results: [], error: 'читы для движка не поддерживаются' };
    // 0.87 (независимые тесты инспектора): игра не подключена (хук не опрашивает
    // очередь 12 с) — сразу контролируемая ошибка game_not_connected, а не
    // 8-секундное ожидание таймаута на каждое действие.
    let inspLive = false;
    try {
      const k = String(exe).toLowerCase().replace(/\//g, '\\');
      inspLive = !!(cheatLive && cheatLive.list().some(x => String(x.exe || '').toLowerCase().replace(/\//g, '\\') === k));
    } catch (e) { inspLive = false; }
    if (!list.length) return out;
    if (!inspLive) {
      return { ok: false, status: 'game_not_connected', applied: 0, failed: list.length, results: [], error: 'игра не подключена: хук не опрашивает очередь (игра запущена?)' };
    }
    const pending = [];
    for (const a of list) {
      const act = String((a && a.act) || '');
      try {
        const stt = (typeof cl.actStatus === 'function') ? cl.actStatus(act) : { status: 'ok' };
        if (stt.status === 'unsupported') {
          out.results.push({ act: act, ok: false, status: 'unsupported', error: stt.reason || ('действие не поддерживается: ' + act) });
          out.failed++;
          continue;
        }
        const code = cl.actCode(act, (a && a.args) || {});
        const entry = mveval.enqueue(exe, code);
        pending.push({ act: act, idx: out.results.length, entry: entry });
        out.results.push(null);
      } catch (e) {
        out.results.push({ act: act, ok: false, status: 'execution_error', error: String(e && e.message || e) });
        out.failed++;
      }
    }
    const rs = await Promise.all(pending.map(x => waitEvalResult(x.entry.id, 8000)));
    for (let i = 0; i < pending.length; i++) {
      const pd = pending[i], r = rs[i] || {};
      const cr = classifyActResult(eng, r);
      out.results[pd.idx] = { act: pd.act, ok: cr.ok, status: cr.status, result: cr.result, error: cr.error };
      if (cr.ok) out.applied++; else out.failed++;
    }
    out.ok = out.failed === 0;
    return out;
  }
  const inspector = gameinspectorLib ? gameinspectorLib.createInspector({
    // MV и MZ используют общий JS-хук (cheatEngineOf → 'mv'), но инспектору
    // нужен честный движок сущности: MZ отличаем по файлам rmmz_core.js.
    engineOf: (exe) => {
      const e = cheatEngineOf(exe);
      if (e !== 'mv') return e;
      try {
        const d = path.dirname(String(exe || ''));
        if (fs.existsSync(path.join(d, 'www', 'js', 'rmmz_core.js')) || fs.existsSync(path.join(d, 'js', 'rmmz_core.js'))) return 'mz';
      } catch (err) { /* остаётся mv */ }
      return 'mv';
    },
    snapshotFor: (exe) => liveSnapshotFor(exe),
    evalCode: async (exe, code, timeoutMs) => {
      try {
        const entry = mveval.enqueue(exe, code);
        const r = await waitEvalResult(entry.id, timeoutMs || 8000);
        return { ok: !!r.ok, result: r.ok ? r.result : undefined, error: r.ok ? '' : (r.error || 'ошибка'), status: r.status || (r.ok ? 'ok' : 'error') };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e), status: 'error' };
      }
    },
    libraryGet: (exe) => {
      const k = String(exe || '').toLowerCase().replace(/\//g, '\\');
      return library.list().find(g => String(g.exe || '').toLowerCase().replace(/\//g, '\\') === k) || null;
    },
    applyActs: (exe, acts) => applyInspectorActs(exe, acts),
    saveSnapshot: (exe, name, state, opts) => cheathist.saveSnap(exe, name, state, opts),
    addHistory: (exe, entry) => cheathist.add(exe, entry),
    actCode: (engine, act, args) => {
      const cl = cheatLibFor(engine === 'mz' ? 'mv' : engine);
      if (!cl || typeof cl.actCode !== 'function') return null;
      try { return cl.actCode(act, args || {}); } catch (e) { return null; }
    },
    // Код ленивой инспекции сущности в игре (cheatmv/cheatrgss.inspectCode).
    inspectCode: (engine, kind, args) => {
      const cl = cheatLibFor(engine === 'mz' ? 'mv' : engine);
      if (!cl || typeof cl.inspectCode !== 'function') return null;
      try { return cl.inspectCode(kind, args || {}); } catch (e) { return null; }
    },
    presetSave: (rec) => cheatPresets.upsert(rec),
    varlocLabel: (exe, name) => {
      try {
        let lang = String(config.get('uiLang') || 'ru');
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        const r = varloc.localize(exe, lang, '', [{ name: String(name || ''), kind: '' }]);
        const en = r && r.entries && r.entries[name];
        return (en && en.label) ? String(en.label) : null;
      } catch (e) { return null; }
    },
    renpySnapshot: (exe) => renpyVars.snapshotFor(exe),
    snapshotState: (snap) => cheathistLib.extractState(snap)
  }) : null;
  // 0.92: независимые сервисы и модульные маршруты.
  const saveEditor = saveEditorLib.createSaveEditor({
    backupDir: path.join(hooksStateDir, 'savebackups')
  });
  const msgLog = msglogLib.createMessageLog({
    dir: path.join(hooksStateDir, 'msglog')
  });
  const eventCtx = new EventContext({
    engineOf: (exe) => {
      try {
        const e = cheatEngineOf(exe);
        if (e === 'mv') {
          const d = path.dirname(String(exe || ''));
          if (fs.existsSync(path.join(d, 'www', 'js', 'rmmz_core.js')) || fs.existsSync(path.join(d, 'js', 'rmmz_core.js'))) return 'mz';
        }
        return e;
      } catch (err) { return ''; }
    },
    trs: trs,
    fromOf: (exe) => resolveFromLang(exe),
    toOf: () => config.get('toLang'),
    translateForGame: (text, from, to, exe, engine, o) => translateForGame(text, from, to, exe, engine, o),
    inspector: inspector,
    varlocLabel: (exe, name) => {
      try {
        let lang = String(config.get('uiLang') || 'ru');
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        const r = varloc.localize(exe, lang, '', [{ name: String(name || ''), kind: '' }]);
        const en = r && r.entries && r.entries[name];
        return (en && en.label) ? String(en.label) : null;
      } catch (e) { return null; }
    }
  });
  const routeCtx = {
    root: ROOT, dataDir: DATA_DIR, config: config, library: library,
    trs: trs, fingerprint: fingerprintLib, security: security,
    compat: compatLib, textharvest: textharvest, saveEditor: saveEditor,
    msgLog: msgLog, mapeditor: mapeditorLib, eventCtx: eventCtx,
    inspector: inspector,
    readBody: readBody, sendJson: sendJson,
    flushBatch: () => { try { trsBufFlushAll(); } catch (e) { /* noop */ } }
  };
  const routes = createRoutes(routeCtx);
  // Ошибки FM -> HTTP: traversal/invalid/unsupported 400, forbidden 403,
  // not_found 404, exists 409, too_large 413.
  function fmFail(res, e) {
    const code = e && e.code;
    // 0.90: corrupt/conflict -> 409, encrypted -> 422 (типизированные ошибки ФМ).
    const status = code === 'not_found' ? 404
      : code === 'forbidden' ? 403
      : code === 'exists' || code === 'corrupt' || code === 'conflict' ? 409
      : code === 'encrypted' ? 422
      : code === 'too_large' ? 413
      : (code === 'traversal' || code === 'invalid' || code === 'unsupported') ? 400
      : 500;
    return sendJson(res, status, { ok: false, code: code || 'error', error: String((e && e.message) || e) });
  }
  // Параметры корня из query: gameExe (библиотека) или root (с разрешения).
  // Список запущенных игр (для контекста ИИ-помощника): {pid, name, exe, at}.
  const launchedGames = [];

  // Язык игры: per-game override record.fromLang. Если выборка строк
  // говорит об ином языке, чем fromLang в настройках, ставим override —
  // перевод идёт «под игру», а не под дефолт. Возвращает эффективный from.
  function ensureGameLang(rec) {
    if (!rec || !rec.exe) return config.get('fromLang');
    const gameDir = path.dirname(rec.exe);
    let sample = [];
    try {
      const eng = batchExports.detectEngine(rec.exe);
      // 0.92: язык игры определяем по всей игре (textharvest), а не только
      // по диалогам — короткие EN/JA метки тоже участвуют.
      const hv = textharvest.harvestText(rec.exe, { engine: eng, maxStrings: 400 });
      if (hv && hv.ok && Array.isArray(hv.strings) && hv.strings.length) sample = hv.strings;
      if (!sample.length) {
        if (eng === 'mv') sample = batchExports.extractMvStrings(gameDir, 400);
        else if (eng === 'renpy') sample = batchExports.extractRenpyStrings(gameDir, 400);
        else if (eng === 'rgss') sample = batchExports.extractRgssStrings(gameDir, 400);
      }
    } catch (e) { sample = []; }
    const det = langdetect.detectLangFromSample(sample);
    const cur = rec.fromLang || config.get('fromLang');
    if (det && det !== cur) {
      try { library.update(rec.id, { fromLang: det }); rec.fromLang = det; } catch (e) { /* нет записи */ }
    }
    return rec.fromLang || config.get('fromLang');
  }

  // Эффективный from для игры: record.fromLang (override) || настройка.
  function resolveFromLang(gameExe) {
    if (!gameExe) return config.get('fromLang');
    const g = library.list().find(x => x.exe === gameExe);
    return (g && g.fromLang) || config.get('fromLang');
  }

  // Авто-обложка для новой записи (фоном, не блокирует POST /api/library):
  // 1) cover.* рядом с exe; 2) Steam Store (публичный поиск, без ключа);
  // 3) расширенный локальный скан (cover/banner/header/... в depth ≤ 2).
  // 0.91 (B7): авто-обложка сохраняется в файловое хранилище (без base64),
  // заглушки (иконки/тонкие полосы/1×1) не считаются обложкой.
  function storeAutoCover(id, buf) {
    if (!id || !buf || !buf.length) return false;
    try {
      const res = coverStore.put(id, buf, { dropStubs: true });
      if (res && res.stub) return false;
      library.setCover(id, res);
      return true;
    } catch (e) { return false; }
  }

  async function autoCoverForGame(id, name, exe) {
    try {
      const g = library.get(id);
      if (!g || g.cover || g.coverFile) return;
      const found = coversLib.findCoverDataUrl(g, ROOT);
      if (found) {
        const m = found.dataUrl.match(/^data:[^,]*;base64,([\s\S]+)$/);
        if (m) { storeAutoCover(id, Buffer.from(m[1], 'base64')); return; }
      }
      if (name) {
        const url = 'https://store.steampowered.com/api/storesearch/?term=' +
          encodeURIComponent(name) + '&l=english&cc=US';
        try {
          const r = await fetchImpl(url);
          if (r.ok) {
            const j = await r.json();
            for (const it of (Array.isArray(j.items) ? j.items : []).slice(0, 5)) {
              const img = /^https:\/\/[a-z0-9.-]+\.steamstatic\.com\//i.test(String(it.tiny_image || '')) ? String(it.tiny_image) : '';
              if (!img) continue;
              const rr = await fetchImpl(img);
              if (!rr.ok) continue;
              const ab = await rr.arrayBuffer();
              if (ab.byteLength > coverStore.maxBytes) continue;
              const buf = Buffer.from(ab);
              if (!coversLib.sniffMime(buf)) continue;
              const g2 = library.get(id);
              if (g2 && !g2.cover && !g2.coverFile) { if (storeAutoCover(id, buf)) return; }
            }
          }
        } catch (e) { /* Steam недоступен — локальный скан */ }
      }
      const g3 = library.get(id);
      if (!g3 || g3.cover || g3.coverFile) return;
      const local = coversLib.scanCoverImage(path.dirname(String(exe || '')));
      if (local) {
        const m2 = local.match(/^data:[^,]*;base64,([\s\S]+)$/);
        if (m2) storeAutoCover(id, Buffer.from(m2[1], 'base64'));
      }
    } catch (e) { /* обложка — опция */ }
  }

  // Установить хуки ВСЕХ движков для игры (без запуска): чтобы игра работала
  // и при запуске напрямую (ярлык/exe), а не только через кнопку «Запустить».
  function installHooksForGame(exe) {
    let hooked = false;
    try { hooked = !!launchLib.installMvHook(exe, ROOT); } catch (e) { /* не mv/mz */ }
    if (!hooked) { try { launchLib.installRenpyHook(exe, ROOT); } catch (e) { /* не renpy */ } }
    if (!hooked) { try { launchLib.installNwHook(exe, ROOT); } catch (e) { /* не nw */ } }
    try { launchLib.installUnityHook(exe, ROOT); } catch (e) { /* не unity mono */ }
    try { launchLib.installIl2CppHook(exe, ROOT); } catch (e) { /* не il2cpp */ }
    try { launchLib.installWolfHook(exe, ROOT); } catch (e) { /* не wolf */ }
    try { launchLib.installKrkrHook(exe, ROOT); } catch (e) { /* не krkr */ }
    try { launchLib.installRgssHook(exe, ROOT); } catch (e) { /* не rgss */ }
    // Godot: шов B (in-place правка .pck) — работает при любом запуске;
    // шов A (--main-pack) требует аргумент лаунчера и при «сыром» старте не активен.
    try { launchLib.godotInplaceSeam(exe); } catch (e) { /* не godot */ }
    // UE: оверлейный .pak в Content/Paks — движок монтирует сам при любом запуске.
    try { launchLib.uePatchArgs(exe); } catch (e) { /* не UE */ }
    return hooked;
  }

  function fmReqFromQuery(u) {
    return {
      gameExe: u.searchParams.get('gameExe') || u.searchParams.get('exe') || '',
      root: u.searchParams.get('root') || ''
    };
  }

  // Перевод строки для игры: кэш по exe, затем движок из настроек.
  // opts.refresh — пропустить чтение
  // кэша: хук просит свежий перевод текущей строки, запись в кэш остаётся.
  // : глоссарий (Noun Correction) накладывается пост-обработкой —
  // в кэше хранится «сырой» перевод движка, поэтому правки glossary
  // видны сразу, без перевода строк и без сброса кэша игры.
  // : перевод с повтором и резервным провайдером.
  // Порядок: основной движок (до 2 попыток на сетевых/5xx/таймауте,
  // 4xx не повторяем — это ключ/лимит/формат), затем fallbackEngine,
  // если он задан в настройках и включён. Ошибка обоих — наверх.
  function abortError() {
    const e = new Error('перевод отменён');
    e.name = 'AbortError';
    return e;
  }
  // Пауза с прерыванием по сигналу отмены (backoff/Retry-After).
  function sleepAbortable(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(abortError()); return; }
      const t = setTimeout(() => {
        if (signal) { try { signal.removeEventListener('abort', onA); } catch (e) { /* noop */ } }
        resolve();
      }, ms);
      const onA = () => { clearTimeout(t); reject(abortError()); };
      if (signal) { try { signal.addEventListener('abort', onA, { once: true }); } catch (e) { /* noop */ } }
    });
  }

  async function translateWithFallback(text, from, to, engineId, opts) {
    const o = opts || {};
    if (o.signal && o.signal.aborted) throw abortError();
    const enginesCfg = config.get('engines') || {};
    const primary = String(engineId || 'google');
    const fb = String(config.get('fallbackEngine') || '').trim();
    const order = [primary];
    if (fb && fb !== primary && enginesCfg[fb] && enginesCfg[fb].enabled !== false) order.push(fb);
    let lastErr = null;
    for (let i = 0; i < order.length; i++) {
      const id = order[i];
      const tries = (i === 0) ? 2 : 1;
      for (let attempt = 0; attempt < tries; attempt++) {
        try {
          if (o.signal && o.signal.aborted) throw abortError();
          const out = await engines.translate(text, from, to, id, enginesCfg, { fetch: fetchImpl, signal: o.signal });
          return { translated: out, engine: id, fallback: i > 0, prevError: lastErr ? String(lastErr && lastErr.message || lastErr) : '' };
        } catch (e) {
          lastErr = e;
          // 0.93 (TR-01): отмена — только по внешнему сигналу/AbortError без
          // тайм-аута; TimeoutError (withTimeout) — повторяемая ошибка, идёт
          // в retry и fallback.
          const externalAbort = !!(o.signal && o.signal.aborted) ||
            !!(e && e.name === 'AbortError' && !e.timeout);
          if (externalAbort) throw e;
          const msg = String(e && e.message || e);
          // 0.91 (B6): retryable из engines.httpError (429/408/425/5xx — да;
          // 4xx — нет). Совместимость: старые Error('... HTTP 4xx') без флага.
          const retryable = (e && typeof e.retryable === 'boolean') ? e.retryable : !/HTTP 4\d\d/.test(msg);
          if (!retryable) break;
          if (attempt + 1 < tries) {
            const ra = Number(e && e.retryAfter);
            const waitMs = Number.isFinite(ra) && ra >= 0 && (ra > 0 || e && e.retryAfter !== undefined)
              ? Math.min(30000, Math.round(ra * 1000))
              : 300 * Math.pow(2, attempt);
            if (waitMs > 0) await sleepAbortable(waitMs, o.signal);
          }
        }
      }
    }
    throw lastErr || new Error('движок недоступен: ' + primary);
  }

  // : дедупликация одновременных одинаковых запросов перевода
  // (sweepWindows/UI/реплика шлют один и тот же текст почти одновременно).
  const translateInflight = new Map(); // eng|from|to|text -> Promise
  // 0.91 (F2-07): планировщик параллельных запросов перевода (движок/игра).
  const trSched = new Scheduler();

  async function translateForGame(text, from, to, gameExe, engineId, opts) {
    const o = opts || {};
    const eng = engineId || config.get('engine');
    // Живой перевод ходит через буфер trs в памяти: trs.get/put на каждую строку
    // читали/писали весь JSON-файл целиком (у больших игр — десятки МБ), из-за
    // чего меню и диалоги «стояли». Запись сбрасывается на диск пачкой.
    if (gameExe && !o.refresh) {
      const map = trsBufFor(gameExe, from, to).map;
      const hit = ownProp(map, text) ? map[text] : null;
      if (hit && hit.from === from && hit.to === to) {
        // : кэш-хиты тоже считаем в сессии (cached:true) — иначе счётчик
        // «Calling count» не растёт после прогрева кэша.
        session.record({ text: text, translated: hit.dst, engine: eng, cached: true });
        return { translated: glossary.apply(hit.dst, glossary.get(gameExe)), cached: true, engine: eng };
      }
      // 0.91 (B2): text — уже выданный перевод другой строки (обратный индекс).
      const bRev = trsBufFor(gameExe, from, to).rev;
      if (bRev && !hit && bRev.has(String(text))) {
        session.record({ text: text, translated: text, engine: eng, cached: true });
        return { translated: text, cached: true, engine: eng, passthrough: true };
      }
    }
    if (o.signal && o.signal.aborted) throw abortError();
    const inflightKey = String(eng) + '|' + from + '|' + to + '|' + String(gameExe || '').toLowerCase().replace(/\//g, '\\') + '|' + String(text);
    if (!o.refresh && translateInflight.has(inflightKey)) {
      return translateInflight.get(inflightKey);
    }
    const job = (async () => {
      // 0.91 (F2-07): серверный планировщик — лимит параллельных запросов к
      // движку и к игре, приоритет live(0) > autotr(1) > batch(2).
      const lims = [{ key: 'engine:' + String(eng), max: Math.max(1, Math.floor(Number(config.get('translateMaxConcurrent')) || 8)) }];
      if (gameExe) lims.push({ key: 'exe:' + String(gameExe).toLowerCase().replace(/\//g, '\\'), max: Math.max(1, Math.floor(Number(config.get('translateMaxPerGame')) || 4)) });
      const tr = await trSched.run(lims,
        () => translateWithFallback(text, from, to, eng, { signal: o.signal }),
        { signal: o.signal, prio: Number(o.prio) || 0 });
      const translated = tr.translated;
      if (gameExe) {
        const b = trsBufFor(gameExe, from, to);
        b.items.push({ src: text, dst: translated });
        setMapEntry(b.map, text, { from: from, to: to, dst: translated, t: Date.now() });
        if (b.rev && translated && translated !== text) b.rev.set(String(translated), String(text));
        b.n = (b.n || 0) + 1;
        // Маленькие кэши пишем сразу (дёшево и предсказуемо), большие — пачкой.
        if (b.items.length >= 200 || b.n <= 150) trsBufFlush(gameExe); else scheduleTrsFlush(gameExe);
      }
      session.record({ text: text, translated: translated, engine: tr.engine, cached: false, fallback: tr.fallback });
      return { translated: glossary.apply(translated, glossary.get(gameExe)), cached: false, engine: tr.engine, fallback: tr.fallback };
    })();
    if (!o.refresh) {
      translateInflight.set(inflightKey, job);
      const cleanup = () => { if (translateInflight.get(inflightKey) === job) translateInflight.delete(inflightKey); };
      job.then(cleanup, cleanup);
    }
    return job;
  }

  // Пакетный перевод строк (для прогрева кэша): google — пачками по 25 строк
  // за один запрос через translate_a/t; остальные движки — поштучно.
  // Записи в trs буферизуются в памяти и сбрасываются на диск пачкой
  // (trs.putMany) — иначе на больших играх кэш писался O(n^2) и сервер вставал.
  const TRS_BUF_MAX = 8;      // одновременно держим в памяти кэши не больше N игр
  const trsBuf = new Map();   // exe -> { from, to, items:[{src,dst}], map } (LRU-порядок)
  const trsFlushTimers = new Map();
  const trsPinned = new Map(); // exe -> счётчик активных translateBatchForGame
  function trsPin(exe) { trsPinned.set(exe, (trsPinned.get(exe) || 0) + 1); }
  function trsUnpin(exe) {
    const n = (trsPinned.get(exe) || 0) - 1;
    if (n > 0) trsPinned.set(exe, n); else trsPinned.delete(exe);
  }
  function trsDropTimer(exe) {
    const tt = trsFlushTimers.get(exe);
    if (tt) { try { clearTimeout(tt); } catch (e) { /* noop */ } trsFlushTimers.delete(exe); }
  }
  function scheduleTrsFlush(exe) {
    if (trsFlushTimers.has(exe)) return;
    const t = setTimeout(() => {
      trsFlushTimers.delete(exe);
      try { trsBufFlush(exe); } catch (e) { /* noop */ }
    }, 600);
    if (t.unref) t.unref();
    trsFlushTimers.set(exe, t);
  }
  // Вытеснение старых буферов: иначе карта каждой переведённой игры висела
  // в памяти до конца процесса (пакет на 700 игр — сотни МБ). Занятые
  // translateBatchForGame буферы (trsPinned) не трогаем.
  function trsEvictIfNeeded(keepExe) {
    if (trsBuf.size <= TRS_BUF_MAX) return;
    for (const exe of Array.from(trsBuf.keys())) {
      if (trsBuf.size <= TRS_BUF_MAX) break;
      if (exe === keepExe || trsPinned.has(exe)) continue;
      trsDropTimer(exe);
      let r = 0;
      try { r = trsBufFlush(exe); } catch (e) { r = -1; }
      if (r < 0) continue; // не смогли сохранить — оставляем буфер
      trsBuf.delete(exe);
    }
  }
  function trsBufFor(exe, from, to) {
    let b = trsBuf.get(exe);
    if (!b || b.from !== from || b.to !== to) {
      if (b && b.items.length) { try { trs.putMany(exe, b.items, b.from, b.to); } catch (e) { /* noop */ } }
      if (b) trsDropTimer(exe);
      b = { from: from, to: to, items: [], map: trsGetOrig(exe), rev: new Map() };
      b.n = Object.keys(b.map).length;
      // 0.91 (B2): обратный индекс dst→src — уже переведённая строка не
      // должна уходить в переводчик повторно (никаких [RU] [RU] ...).
      try {
        for (const k of Object.keys(b.map)) {
          const e = b.map[k];
          if (e && e.dst && e.dst !== k && e.from === from && e.to === to) b.rev.set(String(e.dst), k);
        }
      } catch (eRev) { /* noop */ }
      trsBuf.set(exe, b);
    } else {
      // LRU: отметить буфер как недавно использованный (Map помнит порядок).
      trsBuf.delete(exe);
      trsBuf.set(exe, b);
    }
    trsEvictIfNeeded(exe);
    return b;
  }
  // Чтения (API /api/trs/*, экспорт) видят и буферизованные записи.
  const trsGetOrig = trs.get.bind(trs);
  trs.get = (exe) => { const b = trsBuf.get(exe); if (b) return b.map; return trsGetOrig(exe); };
  // clear: сбросить и буфер в памяти (иначе список кэша покажет старое)
  const trsClearOrig = typeof trs.clear === 'function' ? trs.clear.bind(trs) : null;
  if (trsClearOrig) trs.clear = (exe) => { trsBuf.delete(exe); trsDropTimer(exe); trsPinned.delete(exe); return trsClearOrig(exe); };
  // 0.93 (TR-06): инвалидация через trs.get читает буфер в памяти, поэтому
  // после удаления записей на диске буфер оставался со старыми переводами
  // (trs.get/статистика/перевод продолжали их отдавать). Сначала сбрасываем
  // отложенные записи, после реальной инвалидации сбрасываем буфер целиком.
  const trsInvalidateOrig = typeof trs.invalidate === 'function' ? trs.invalidate.bind(trs) : null;
  if (trsInvalidateOrig) {
    trs.invalidate = (exe, opts) => {
      const b = trsBuf.get(exe);
      if (b && b.items.length) { try { trsBufFlush(exe); } catch (e) { /* noop */ } }
      const res = trsInvalidateOrig(exe, opts);
      if (res && res.ok && !res.dryRun && res.removed > 0) {
        trsDropTimer(exe);
        trsBuf.delete(exe);
      }
      return res;
    };
  }
  // 0.87-фикс (аудит): ручная правка кэша (/api/trs/set → trs.update) и импорт
  // (/api/trs/import → trs.putMany) шли мимо буфера trsBuf: отложенный
  // trsBufFlush перезаписывал правку старым переводом, а trs.get отдавал старое
  // значение из буфера. Теперь буфер правится вместе с диском.
  const trsUpdateOrig = typeof trs.update === 'function' ? trs.update.bind(trs) : null;
  if (trsUpdateOrig) {
    trs.update = (exe, text, dst) => {
      const ok = trsUpdateOrig(exe, text, dst);
      if (ok) {
        const b = trsBuf.get(exe);
        if (b) {
          const s = String(text);
          b.items = b.items.filter(it => it && it.src !== s);
          if (ownProp(b.map, s)) {
            const cur = b.map[s];
            setMapEntry(b.map, s, {
              from: (cur && cur.from) || b.from, to: (cur && cur.to) || b.to,
              dst: String(dst == null ? '' : dst), t: Date.now(),
              v: fingerprintLib.CACHE_VERSION,
              fp: fingerprintLib.textFingerprint(s, (cur && cur.from) || b.from, (cur && cur.to) || b.to)
            });
          }
        }
      }
      return ok;
    };
  }
  const trsPutManyOrig = trs.putMany.bind(trs);
  trs.putMany = (exe, entries, from, to) => {
    const list = Array.isArray(entries) ? entries : [];
    trsPutManyOrig(exe, list, from, to);
    const b = trsBuf.get(exe);
    if (b && list.length) {
      const srcs = new Set(list.map(e => String((e && e.src) || '')));
      b.items = b.items.filter(it => it && !srcs.has(String(it.src)));
      const now = Date.now();
      for (const e of list) {
        if (!e || typeof e.src !== 'string' || !e.src) continue;
        setMapEntry(b.map, e.src, {
          from: from, to: to, dst: String(e.dst == null ? '' : e.dst), t: now,
          v: fingerprintLib.CACHE_VERSION, fp: fingerprintLib.textFingerprint(e.src, from, to)
        });
        if (b.rev && e.dst && String(e.dst) !== e.src) b.rev.set(String(e.dst), e.src);
      }
    }
  };
  const trsMergeOrig = typeof trs.merge === 'function' ? trs.merge.bind(trs) : null;
  if (trsMergeOrig) {
    trs.merge = (exe, entries, from, to) => {
      const res = trsMergeOrig(exe, entries, from, to);
      const list = Array.isArray(entries) ? entries : [];
      const b = trsBuf.get(exe);
      if (b && list.length) {
        const srcs = new Set(list.map(e => String((e && e.src) || '')));
        b.items = b.items.filter(it => it && !srcs.has(String(it.src)));
        try {
          const disk = trsGetOrig(exe);
          for (const s of srcs) {
            if (!s || !ownProp(disk, s)) continue;
            const cur = disk[s];
            if (cur && typeof cur === 'object') {
              setMapEntry(b.map, s, {
                from: cur.from || b.from, to: cur.to || b.to,
                dst: String(cur.dst == null ? '' : cur.dst), t: cur.t || Date.now(),
                v: cur.v || fingerprintLib.CACHE_VERSION,
                fp: cur.fp || fingerprintLib.textFingerprint(s, cur.from || b.from, cur.to || b.to)
              });
            }
          }
        } catch (e) { /* noop */ }
      }
      return res;
    };
  }

  function trsBufFlush(exe) {
    const b = trsBuf.get(exe);
    if (!b || !b.items.length) return 0;
    // 0.87-фикс (аудит): отложенные items не должны перекрывать более поздние
    // прямые правки карты (glossary/batch и replace-коллекции правят b.map на
    // месте): item с устаревшим dst отбрасываем.
    const pending = b.items;
    const items = [];
    for (const it of pending) {
      if (!it) continue;
      const cur = ownProp(b.map, it.src) ? b.map[it.src] : null;
      if (cur && typeof cur === 'object' && String(cur.dst) !== String(it.dst)) continue;
      items.push(it);
    }
    b.items = [];
    if (!items.length) return 0;
    try {
      trs.putMany(exe, items, b.from, b.to);
    } catch (e) {
      // Не теряем записи при ошибке записи: очередь остаётся, повтор позже.
      b.items = items.concat(b.items);
      scheduleTrsFlush(exe);
      return -1;
    }
    for (const it of items) setMapEntry(b.map, it.src, {
      from: b.from, to: b.to, dst: it.dst, t: Date.now(),
      v: fingerprintLib.CACHE_VERSION, fp: fingerprintLib.textFingerprint(it.src, b.from, b.to)
    });
    return items.length;
  }
  function trsBufFlushAll() { for (const exe of Array.from(trsBuf.keys())) trsBufFlush(exe); }
  function trsShutdown() {
    try { trsBufFlushAll(); } catch (e) { /* noop */ }
    for (const t of trsFlushTimers.values()) { try { clearTimeout(t); } catch (e) { /* noop */ } }
    trsFlushTimers.clear();
    trsBuf.clear();
    trsPinned.clear();
  }
  const trsFlushOnExit = () => { try { trsBufFlushAll(); } catch (e) { /* noop */ } };
  registerTrsExitFn(trsFlushOnExit);

  async function translateBatchForGame(texts, from, to, gameExe, opts) {
    const o = opts || {};
    const out = new Array(texts.length);
    const eng = config.get('engine');
    const gl = gameExe ? glossary.get(gameExe) : null;
    const buf = gameExe ? trsBufFor(gameExe, from, to) : null;
    if (gameExe) trsPin(gameExe);
    try {
      const miss = [];
      if (buf) {
        for (let i = 0; i < texts.length; i++) {
          const h = ownProp(buf.map, texts[i]) ? buf.map[texts[i]] : null;
          if (h && h.from === from && h.to === to) out[i] = { translated: glossary.apply(h.dst, gl), cached: true };
          else miss.push(i);
        }
      } else for (let i = 0; i < texts.length; i++) miss.push(i);
      if (!miss.length) return out;
      if (eng !== 'google') {
        for (const i of miss) {
          try { out[i] = await translateForGame(texts[i], from, to, gameExe, null, { prio: 2, signal: o.signal }); }
          catch (e) { out[i] = { translated: texts[i], cached: false, error: String(e && e.message || e) }; }
        }
        return out;
      }
      const CH = 25;
      const gcfg = (config.get('engines') || {}).google || {};
      for (const part of engines.chunkForGoogle(miss.map(i => texts[i]), CH)) {
        const idxs = part.idx.map(n => miss[n]);
        const chunk = idxs.map(i => texts[i]);
        let arr = null;
        // Сверхдлинная строка идёт отдельным POST-запросом (ниже), а не
        // пачкой: там она обрезалась бы и в кэш попал бы неполный перевод.
        if (!part.solo) {
          try { arr = await engines.translateGoogleBatch(chunk, from, to, { engine: gcfg, fetch: fetchImpl, signal: o.signal }); }
          catch (e) { arr = null; }
        }
        for (let j = 0; j < idxs.length; j++) {
          const i = idxs[j];
          let dst = arr && arr[j];
          if (!dst || !String(dst).trim()) {
            try { out[i] = await translateForGame(texts[i], from, to, gameExe, null, { prio: 2, signal: o.signal }); continue; }
            catch (e) { out[i] = { translated: texts[i], cached: false, error: String(e && e.message || e) }; continue; }
          }
          const cur = gameExe ? trsBufFor(gameExe, from, to) : null;
          if (cur) {
            cur.items.push({ src: texts[i], dst: dst });
            setMapEntry(cur.map, texts[i], {
              from: from, to: to, dst: dst, t: Date.now(),
              v: fingerprintLib.CACHE_VERSION, fp: fingerprintLib.textFingerprint(texts[i], from, to)
            });
            cur.n = (cur.n || 0) + 1;
            if (cur.items.length >= 400) trsBufFlush(gameExe);
            else if (cur.n > 150) scheduleTrsFlush(gameExe);
          }
          session.record({ text: texts[i], translated: dst, engine: 'google', cached: false });
          out[i] = { translated: glossary.apply(dst, gl), cached: false };
        }
      }
      return out;
    } finally {
      if (gameExe) trsUnpin(gameExe);
      trsEvictIfNeeded();
    }
  }
  translateBatchForGame.flush = trsBufFlushAll;

  // Фактический порт моста: сервер может слушать другой порт (--port=N
  // или env PORT). Нужен для env-моста хукам и StartWithTool.bat.
  function bridgePort() {
    const a = server.address();
    return (a && a.port) || config.get('port') || 37883;
  }

  // --- Пакетный перевод ---
  // Последовательная очередь: бэкап сейвов → хуки → импорт документа →
  // прогрев кэша (пред-перевод сценария per engine) → запуск с env-мостом
  // → ожидание hook-hello. deps — реальные функции launch.js/кэша.
  const batch = new BatchRunner({
    config,
    translateForGame,
    translateBatch: translateBatchForGame,
    flushBatch: trsBufFlushAll,
    resolveFromLang,
    ensureGameLangForExe: (exe) => { const g = library.list().find(x => x.exe === exe); if (g) ensureGameLang(g); },
    backupSaves: (exe) => launchLib.backupSaves(exe, ROOT),
    installHooks: (exe) => launchLib.installAllHooks(exe, ROOT),
    importTrsDoc: (exe) => launchLib.importTrsDocForGame(exe, trs, resolveFromLang(exe), config.get('toLang')),
    generateBat: (exe) => launchLib.generateBat(exe, ROOT, bridgePort()),
    launchGame: (exe, hooks) => {
      const t = launchLib.resolveLaunchTarget(exe, ROOT, '');
      // : шрифт/размер — per-game override в записи библиотеки,
      // пакет ставится до запуска (идемпотентен), масштаб уходит в env.
      const g = library.list().find(x => x.exe === exe) || null;
      const fontCfg = fontsLib.resolveFontConfig(config, g);
      try { fontsLib.installFontPack(exe, ROOT, null, fontCfg); } catch (e) { /* шрифты — опция */ }
      // env эмуляции локали — как в /api/launch (mv/mz + rgss); без неё
      // игра, запущенная пакетным переводом, шла без OT_FORCE_LOCALE/LANG.
      const engineKind = (hooks && hooks.mv) ? 'mv' : ((hooks && hooks.rgss) ? 'rgss' : '');
      const localeEnv = localeLib.localeEnvForGame(engineKind, g, config);
      // OT_OVERLAY=1 — : хуки шлют последнюю строку в /api/overlay/push.
      // OT_FONT_SCALE — : масштаб шрифта для MV-хука.
      // OT_CHEAT_FILE — : путь к файлу читов этой игры.
      // OT_BG_CONFIG/OT_BG_IMAGE — : фон/параллакс окна (MV/MZ-хук).
      return launchLib.launchGame(t.exe, t.args, t.cwd, t.gameExe, Object.assign({
        OT_BRIDGE: 'http://127.0.0.1:' + bridgePort(),
        OT_HOOK_TOKEN: hookTokenFor(t.gameExe || exe), // 0.87/T-05: токен моста для batch-запуска
        OT_OVERLAY: '1',
        OT_FONT_SCALE: String(fontCfg.fontScale),
        OT_CHEAT_FILE: cheats.fileFor(t.gameExe || exe)
      }, bgLib.backgroundEnv(config, dataRoot, bridgePort()), localeEnv));
    }
  });

  // 0.91: автоперевод всего текста при запуске игры. Фоновая задача:
  // строки игры → кэш trs (те же экстракторы, что у пакетного перевода).
  // Не блокирует запуск; состояние хранится в data/autotr/<sha1>.json,
  // поэтому незавершённый перевод продолжается при следующем запуске.
  const autotr = new autotrLib.AutoTranslate({
    // Каталог состояния — рядом с config.json (в тестах это temp-каталог,
    // рабочий data/ не пачкается); опция autotrDir — для явного пути.
    dir: o.autotrDir || path.join(path.dirname(o.configFile || path.join(DATA_DIR, 'config.json')), 'autotr'),
    engineOf: (exe) => batchExports.detectEngine(exe),
    extract: (exe) => {
      const eng = batchExports.detectEngine(exe);
      // 0.92: полный сбор текста всей игры (textharvest): БД/карты/события/
      // журналы/навыки/статус/сохранения/настройки + скрипты/плагины — для
      // всех движков, а не только диалоги. Это прогревает кэш заранее, и
      // хуки показывают перевод с первого кадра.
      let cap = Math.floor(Number(config.get('autoTranslateMaxStrings')) || 60000);
      if (!Number.isFinite(cap) || cap < 1) cap = 60000;
      if (cap > autotrLib.MAX_STRINGS) cap = autotrLib.MAX_STRINGS;
      try {
        const r = textharvest.harvestText(exe, { engine: eng, maxStrings: cap });
        if (!r || r.ok === false) return { engine: eng, strings: [], error: (r && r.error) || 'harvest failed' };
        return { engine: eng, strings: Array.isArray(r.strings) ? r.strings : [], stats: r.stats || null };
      } catch (e) {
        return { engine: eng, strings: [], error: String(e && e.message || e) };
      }
    },
    translateForGame: (text, from, to, exe, engine, topts) => translateForGame(text, from, to, exe, engine, Object.assign({ prio: 1 }, topts || {})),
    // 0.91 (F2-09): пакетный путь google для автоперевода (25 строк/запрос).
    translateBatch: (texts, from, to, exe) => translateBatchForGame(texts, from, to, exe),
    useBatch: () => String(config.get('engine') || '') === 'google',
    hasCached: (exe, s, from, to) => {
      try {
        const m = trs.get(exe);
        const e = m && m[String(s)];
        return !!(e && e.from === from && e.to === to && e.dst);
      } catch (e) { return false; }
    },
    maxStrings: (() => {
      const n = Math.floor(Number(config.get('autoTranslateMaxStrings')) || 60000);
      return Math.max(1, Math.min(autotrLib.MAX_STRINGS, Number.isFinite(n) ? n : 60000));
    })(),
    ...(o.autotrExitGraceMs !== undefined ? { exitGraceMs: o.autotrExitGraceMs } : {}),
    fromOf: (exe) => resolveFromLang(exe),
    toOf: () => config.get('toLang'),
    isBusy: (exe) => {
      try {
        const k = String(exe || '').toLowerCase().replace(/\//g, '\\');
        return batch.status().items.some(i => (i.status === 'running' || i.status === 'queued') &&
          String(i.exe || '').toLowerCase().replace(/\//g, '\\') === k);
      } catch (e) { return false; }
    },
    concurrency: 4
  });

  const server = http.createServer(async (req, res) => {
    try {
      // ВАЖНО: разбор URL — внутри try. У async-обработчика исключение наружу
      // превращается в unhandledRejection и роняет весь процесс: например,
      // запрос «GET //» даёт ERR_INVALID_URL и убивал сервер вместе с хуками
      // уже запущенных игр.
      let u;
      // 0.89 (API-смоук): «GET //» давал ERR_INVALID_URL → 500. Теперь 400.
      try { u = new URL(req.url, 'http://127.0.0.1'); }
      catch (e) { return sendJson(res, 400, { error: 'bad url' }); }
      const p = u.pathname;
      if (p.startsWith('/api/')) console.log('[req]', req.method, p);
      // --- защита API от чужих страниц/сайтов ---
      // Host обязан быть loopback (защита от DNS rebinding), а Origin —
      // либо свой (http://127.0.0.1|localhost[:port] — UI и окно-приложение),
      // либо без Origin (curl/node-хуки), либо bridge-эндпоинт (страницы игр).
      // Любой другой сайт получает 403 — иначе он мог бы читать /api/config
      // (включая apiKey) и вызывать /api/launch.
      if (p.startsWith('/api/')) {
        const hostName = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
        if (hostName && hostName !== '127.0.0.1' && hostName !== 'localhost' && hostName !== '[::1]') {
          return sendJson(res, 403, { error: 'host не loopback' });
        }
        const origin = req.headers.origin ? String(req.headers.origin) : '';
        const originNull = origin === 'null';
        const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
        const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/i.exec(origin);
        // Другой порт на localhost — это другое приложение, а не наш UI.
        const ownOrigin = !!local && Number(local[2] || 80) === req.socket.localPort;
        // 0.87-фикс: флаг «это наш UI» для hookAuth/hookAuthFor (см. выше).
        req.__otOwnOrigin = ownOrigin;
        // Мост доступен играм (file://, chrome-extension://, локальный сервер
        // игры), но не сайтам из интернета.
        const remoteSite = !local && /^https?:/i.test(origin);
        if (origin && ownOrigin) res.__acao = origin;
        // 0.93 (SEC-01/SEC-05): Origin: null (sandboxed iframe/file://),
        // чужой localhost-порт и браузерный cross-site без Origin больше не
        // считаются доверенной страницей. Bridge-пути для них открыты только
        // с валидным X-OT-Hook (+nonce/ts для хуков 0.90+), без legacy-режима;
        // остальные API-пути для таких запросов закрыты.
        const untrustedBridgeCtx = (origin && !ownOrigin && !/^chrome-extension:\/\//i.test(origin)) || (originNull) || (!origin && (secFetchSite === 'cross-site' || secFetchSite === 'same-site'));
        const bridgePreflight = req.method === 'OPTIONS' && isBridgeOpenPath(p);
        if (origin && !ownOrigin && (remoteSite || !(isBridgeOpenRequest(p, req.method) || bridgePreflight))) {
          return sendJson(res, 403, { error: 'запрещённый Origin' });
        }
        if (!origin && (secFetchSite === 'cross-site' || secFetchSite === 'same-site')) {
          if (!(isBridgeOpenRequest(p, req.method) || bridgePreflight)) {
            return sendJson(res, 403, { error: 'запрещённый Origin' });
          }
        }
        if (untrustedBridgeCtx && !ownOrigin) req.__otRequireHookToken = true;
        // 0.87/T-05: токен хука для bridge-эндпоинтов с gameExe в query
        // (GET /api/game/commands, /api/mapper, /api/renpy/commands).
        // OPTIONS-предпроверка токен не проверяет (заголовков не имеет).
        if (req.method !== 'OPTIONS' && isBridgeOpenRequest(p, req.method)) {
          const qExe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
          if (qExe && !hookAuth(qExe, req)) {
            return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
          }
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': res.__acao || '*',
            'Access-Control-Allow-Headers': 'Content-Type, X-OT-Hook, X-OT-Ts, X-OT-Nonce',
            'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
          });
          return res.end();
        }
        // 0.90: ограничение частоты запросов (token-bucket по scope/key).
        const rlScope = rateScopeOf(p);
        if (rlScope) {
          // 0.91/T-SEC6: ключ лимита — адрес клиента, НЕ query gameExe/exe
        // (смена query больше не создаёт новое ведро и не обходит 429).
        const rlKey = String(req.socket.remoteAddress || 'local');
        const rl = security.rateLimit(rlScope, rlKey, rateRules[rlScope] || rateRules.api);
        if (!rl.ok) {
          // security.rateLimit сам пишет событие rate_limit (autoEvents) —
          // дубль здесь убран (T-SEC3).
          try { res.setHeader('Retry-After', String(rl.retryAfter)); } catch (e) { /* noop */ }
          return sendJson(res, 429, { ok: false, status: 'rate_limit', error: 'слишком много запросов', retryAfter: rl.retryAfter });
        }
        }
      }
      // --- 0.92: модульные маршруты (server/routes/*) ---
      // Подключаются после проверок Host/Origin/rate-limit и до основного
      // обработчика: кэш/fingerprint, совместимость, сохранения, лог
      // сообщений, события, редактор карт.
      if (p.startsWith('/api/')) {
        try { if (await routes(req, res, p, u)) return; }
        catch (eMod) {
          if (!res.headersSent) return sendJson(res, 500, { ok: false, error: String(eMod && eMod.message || eMod) });
          return;
        }
      }
      // --- API ---
      // Присутствие окна программы (см. комментарий в createApp).
      if (p === '/api/ui/hello' && req.method === 'POST') {
        const b = await readBody(req);
        uiTouch(b && b.id);
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/ui/ping' && req.method === 'POST') {
        const b = await readBody(req);
        uiTouch(b && b.id);
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/ui/bye' && req.method === 'POST') {
        const b = await readBody(req);
        if (b && b.id != null) uiClients.delete(String(b.id));
        if (uiSeen && !uiClients.size) uiScheduleGone();
        return sendJson(res, 200, { ok: true });
      }
      // Перезапуск сервера из UI (кнопка «Перезапустить сервер» в Настройках):
      // отвечаем сразу, затем main() поднимает новый процесс и выходит.
      if (p === '/api/server/restart' && req.method === 'POST') {
        const canRestart = typeof o.onRestart === 'function';
        sendJson(res, 200, { ok: true, restarting: canRestart });
        if (canRestart) setTimeout(() => { try { o.onRestart(); } catch (e) { /* noop */ } }, 150);
        return;
      }
      if (p === '/api/config' && req.method === 'GET') return sendJson(res, 200, config.data);
      if (p === '/api/config' && req.method === 'POST') {
        const patch = await readBody(req);
        config.mergePatch(patch);
        try { engines.resetModelCache(); } catch (e) { /* noop */ }
        //  (6b): background нормализуем (клампы blur/opacity/strength,
        // валидация цвета/градиента/имени картинки) — как overlay-настройки.
        if (patch && patch.background !== undefined) {
          config.set('background', bgLib.normalizeBackground(config.get('background')));
        }
        return sendJson(res, 200, { ok: true, background: config.get('background') });
      }
      // --- Маппер контроллеров/клавиш ---
      // GET — таблица «действие -> клавиша/геймпад/оси» + каталог действий
      // + handle-конфиги устройств (devices). POST — запись привязки
      // {action, key?, modifiers?, gamepad?, threshold?, axes?, device?}
      // (частично), {action, remove: true} — удалить, {reset: true} —
      // сбросить привязки к дефолтам, {addDevice: {...}} — upsert устройства,
      // {forgetDevice: handle} — забыть handle-конфиг. Хук игры читает
      // таблицу через GET (hooks/mv/ot_hook.js?gameExe=...).
      // 0.87/T-06: ответ с учётом профиля игры (exe) + список профилей игр.
      function mapperView(exe) {
        const out = {
          actions: mapperLib.ACTIONS,
          mappings: mapper.allFor(exe),
          devices: mapper.devicesList(),
          conflicts: mapper.conflicts(exe),
          profiles: []
        };
        const all = library.list();
        for (const k of mapper.profileKeys()) {
          const g = all.find(x => mapperLib.profileKey(x.exe) === k) || null;
          out.profiles.push({ key: k, name: g ? g.name : '', exe: g ? g.exe : '' });
        }
        if (exe) { out.gameExe = exe; out.profile = mapper.hasProfile(exe) ? 'game' : 'default'; }
        return out;
      }
      if (p === '/api/mapper' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        return sendJson(res, 200, mapperView(exe));
      }
      if (p === '/api/mapper' && req.method === 'POST') {
        const b = await readBody(req);
        // 0.87/T-06: профиль игры (gameExe в теле); без него — общая таблица.
        const exe = typeof b.gameExe === 'string' ? b.gameExe : (typeof b.exe === 'string' ? b.exe : '');
        try {
          if (b && b.reset === true) {
            mapper.reset(exe);
          } else if (b && b.removeProfile === true) {
            if (!exe) return sendJson(res, 400, { error: 'нужен gameExe для удаления профиля' });
            mapper.removeProfile(exe);
          } else if (b && b.import && typeof b.import === 'object') {
            if (!exe) return sendJson(res, 400, { error: 'нужен gameExe для импорта профиля' });
            mapper.importProfile(exe, b.import);
          } else if (b && b.forgetDevice !== undefined && b.forgetDevice !== null) {
            mapper.forgetDevice(String(b.forgetDevice));
          } else if (b && b.addDevice) {
            mapper.addDevice(b.addDevice);
          } else if (b && b.action) {
            if (b.remove === true) mapper.remove(String(b.action), exe);
            else mapper.set(String(b.action), {
              key: b.key, gamepad: b.gamepad, modifiers: b.modifiers,
              axes: b.axes, threshold: b.threshold, device: b.device
            }, exe);
          } else {
            return sendJson(res, 400, { error: 'нужен action (или reset: true, addDevice, forgetDevice)' });
          }
        } catch (e) {
          return sendJson(res, 400, { error: String(e && e.message || e) });
        }
        return sendJson(res, 200, mapperView(exe));
      }
      if (p === '/api/library' && req.method === 'GET') return sendJson(res, 200, library.list());
      if (p === '/api/library' && req.method === 'POST') {
        const b = await readBody(req);
        if (typeof b.exe !== 'string' || !b.exe.trim()) return sendJson(res, 400, { error: 'нужен exe' });
        // Дубликат: тот же exe уже в библиотеке (в т.ч. другой регистр/слэши)
        // или похожее название в другом месте (возможно, другая версия).
        // Молча не добавляем: отвечаем { duplicate:true, kind, existing,
        // matches } — UI покажет окно «уже в библиотеке» с кнопками
        // «Открыть в библиотеке» / «Добавить дубликат». Подтверждённый
        // дубликат приходит с force:true — тогда создаётся новая запись.
        const exeKey = b.exe.trim().toLowerCase().replace(/\//g, '\\');
        const normExe = (x) => String(x || '').trim().toLowerCase().replace(/\//g, '\\');
        const wantName = (typeof b.name === 'string' && b.name.trim()) ? b.name.trim() : '';
        if (!b.force) {
          const same = library.list().find(x => x && typeof x.exe === 'string' && normExe(x.exe) === exeKey) || null;
          if (same) {
            return sendJson(res, 200, { duplicate: true, kind: 'same-exe', existing: same, matches: [same] });
          }
          const nk = normGameTitle(wantName || require('./library').libraryDefaultName(b.exe.trim()));
          const sims = [];
          if (nk) {
            for (const x of library.list()) {
              if (!x || !x.name) continue;
              if (normExe(x.exe) === exeKey) continue;
              if (titleSimilar(nk, normGameTitle(x.name))) sims.push(x);
              if (sims.length >= 8) break;
            }
          }
          if (sims.length) {
            return sendJson(res, 200, { duplicate: true, kind: 'similar', existing: sims[0], matches: sims });
          }
        }
        // force=true и тот же exe уже есть — создаём новую запись-дубликат
        // (старую не трогаем). force=true без дубля — обычное добавление.
        const g = library.add({ name: b.name, exe: b.exe, engine: b.engine, cover: b.cover });
        // Авто-обложка фоном (cover.* → Steam → локальный скан): ответ не ждём.
        if (!g.cover && !g.coverFile) {
          const t = setTimeout(() => { autoCoverForGame(g.id, g.name, g.exe).catch(() => {}); }, 30);
          if (t.unref) t.unref();
        }
        // Файл запуска в папке игры (StartWithTool.bat, как у MTool): запускает
        // сервер с --launch=<exe> → хук/кэш/шрифты/локаль/читы/фон/перевод грузятся
        // автоматически, плюс открывается окно приложения на этой игре (?game=<id>).
        try { launchLib.generateBat(g.exe, ROOT, bridgePort()); } catch (e) { /* папка read-only и т.п. */ }
        // Сразу ставим хуки всех движков — перевод будет работать и при
        // запуске игры напрямую (ярлык/exe), не только через программу.
        try { installHooksForGame(g.exe); } catch (e) { /* не критично */ }
        return sendJson(res, 200, library.project(g));
      }
      // --- drag&drop .exe — найти путь перетащенного файла ---
      // Браузер не отдаёт полный путь File из drop (только name/size/lastModified
      // и содержимое), поэтому сервер сам ищет exe на дисках по отпечатку:
      // имя + размер + SHA-256 первых и последних 64 КБ + дата изменения.
      // Поиск в 3 фазы: папки игр библиотеки → известные корни (libraryRoots,
      // родители папок игр, Загрузки/Рабочий стол/Документы) → обзор всех дисков
      // (BFS, включая C:, с пропуском системных каталогов). Асинхронно: раз в
      // пачку каталогов отдаём event loop, чтобы сервер не замирал.
      function headHashOf(file) {
        try {
          const st = fs.statSync(file);
          if (!st.isFile() || st.size === 0) return '';
          const len = Math.min(65536, st.size);
          const buf = Buffer.alloc(len);
          const fd = fs.openSync(file, 'r');
          try {
            fs.readSync(fd, buf, 0, len, 0);
            return crypto.createHash('sha256').update(buf).digest('hex');
          } finally { fs.closeSync(fd); }
        } catch (e) { return ''; }
      }
      function tailHashOf(file, size) {
        try {
          const st = size || fs.statSync(file).size;
          if (!st) return '';
          const len = Math.min(65536, st);
          const buf = Buffer.alloc(len);
          const fd = fs.openSync(file, 'r');
          try {
            fs.readSync(fd, buf, 0, len, st - len);
            return crypto.createHash('sha256').update(buf).digest('hex');
          } finally { fs.closeSync(fd); }
        } catch (e) { return ''; }
      }
      if (p === '/api/library/locate' && req.method === 'POST') {
        const b = await readBody(req, 1024 * 1024);
        const base = path.basename(String(b.name || '').replace(/\\/g, '/'));
        const size = Number(b.size) || 0;
        const headHash = String(b.headHash || '').toLowerCase();
        const tailHash = String(b.tailHash || '').toLowerCase();
        const lastMod = Number(b.lastModified) || 0;
        if (!/\.exe$/i.test(base)) return sendJson(res, 400, { error: 'нужен .exe' });
        const lbase = base.toLowerCase();
        const stem = lbase.replace(/\.exe$/, '');       // «похожие» ищем по корню имени
        // Системные/служебные каталоги — не обходим (иначе обзор диска
        // утонет в Windows/Program Files и т.п.).
        const SKIP = new Set(['$recycle.bin', 'system volume information', 'windows', 'windows.old',
          'program files', 'program files (x86)', 'programdata', 'appdata', 'perflogs', 'recovery',
          'msocache', 'node_modules', '.git', '$windows.~bt', '$windows.~ws', 'config.msi']);
        // Приоритет совпадений: точный отпечаток → head-hash → размер+дата →
        // размер → имя → похожее имя (MyGame_v2.exe и т.п.).
        const ORDER = { perfect: 0, hash: 1, 'size+time': 2, size: 3, name: 4, similar: 5 };
        const found = new Map();     // путь (lower) -> { path, kind }
        const libExeSet = new Set(library.list().map(g => String(g.exe || '').toLowerCase()).filter(Boolean));
        const consider = (full, forceKind) => {
          const k = full.toLowerCase();
          if (found.has(k)) return;
          if (forceKind) { found.set(k, { path: full, kind: forceKind, inLib: libExeSet.has(k) }); return; }
          let st; try { st = fs.statSync(full); } catch (e) { return; }
          if (!st.isFile()) return;
          let kind = 'name';
          if (size && st.size === size) {
            if (headHash && headHashOf(full) === headHash) {
              const tailOk = !tailHash || tailHashOf(full, st.size) === tailHash;
              const timeOk = !!lastMod && Math.abs(st.mtimeMs - lastMod) <= 2000;
              kind = tailOk ? (timeOk ? 'perfect' : 'hash') : 'size';
            } else {
              kind = (lastMod && Math.abs(st.mtimeMs - lastMod) <= 2000) ? 'size+time' : 'size';
            }
          }
          found.set(k, { path: full, kind, mtime: st.mtimeMs, inLib: libExeSet.has(k) });
        };
        const bestKind = () => {
          let best = null;
          for (const it of found.values()) if (best === null || ORDER[it.kind] < ORDER[best]) best = it.kind;
          return best;
        };
        // Останавливаем поиск только на «perfect» (имя+размер+хэши головы/хвоста+
        // дата изменения). Одного совпадения head/tail-хэша мало: у RPG Maker MV
        // Game.exe одинаков у всех игр — такие «hash»-находки из фазы 1 не должны
        // прекращать обзор дисков (иначе настоящий файл так и не найдётся).
        // Сильная находка — ТОЛЬКО perfect-файл НЕ из библиотеки: если совпал
        // файл, уже лежащий в библиотеке, поиск продолжается — пользователь
        // мог перетащить копию из другого места, и приоритет должен быть у
        // его файла (сортировка matches: сначала не-библиотечные).
        const strongHit = () => {
          for (const it of found.values()) if (it.kind === 'perfect' && !it.inLib) return true;
          return false;
        };
        // BFS по каталогам с лимитами (глубина/время/записи); периодически
        // отдаём event loop, чтобы сервер не замирал на время поиска.
        const runBfs = async (roots, maxDepth, deadline, budget, similar) => {
          let queue = roots.map(r => [r, 0]);
          let i = 0;
          while (queue.length) {
            if (Date.now() > deadline || budget.left <= 0 || strongHit()) return;
            const next = [];
            for (const item of queue) {
              const dir = item[0], depth = item[1];
              if (Date.now() > deadline || budget.left <= 0 || strongHit()) return;
              let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
              for (const e of ents) {
                if (--budget.left <= 0) return;
                const en = e.name.toLowerCase();
                if (e.isDirectory()) {
                  if (depth < maxDepth && !SKIP.has(en)) next.push([path.join(dir, e.name), depth + 1]);
                  continue;
                }
                if (en === lbase) { consider(path.join(dir, e.name)); if (strongHit()) return; continue; }
                // «Похожие по реальному названию»: то же имя с суффиксом/версией
                // (MyGame.exe → MyGame_v1.2.exe) или наоборот.
                if (similar && stem.length >= 3 && /\.exe$/i.test(en) && en.includes(stem)) {
                  if (found.size < 400) consider(path.join(dir, e.name), 'similar');
                }
              }
              if ((++i % 40) === 0) await new Promise(r => setImmediate(r));
            }
            queue = next;
            await new Promise(r => setImmediate(r));
          }
        };
        // Фаза 1 — папки игр библиотеки (точечно: только сам exe, без обхода).
        for (const g of library.list()) {
          if (!g.exe) continue;
          try {
            const cand = path.join(path.dirname(g.exe), base);
            if (fs.existsSync(cand)) consider(cand);
          } catch (e) { /* skip */ }
        }
        // --- известные корни: 2a (libraryRoots — глубоко) + 2b (прочие) ---
        const runRootsDeep = async () => {
          const roots0 = [];
          const extra0 = config.get('libraryRoots');
          if (Array.isArray(extra0)) for (const r of extra0) if (r) roots0.push(String(r));
          const seen0 = new Set();
          const uniq0 = roots0
            .filter(r => { const k = String(r).toLowerCase(); if (!r || seen0.has(k)) return false; seen0.add(k); return true; })
            .filter(r => { try { return fs.existsSync(r); } catch (e) { return false; } });
          if (uniq0.length) await runBfs(uniq0, 14, Date.now() + 12000, { left: 3000000 }, true);
        };
        // Фаза 2b — прочие известные корни (папки над играми библиотеки,
        // Downloads/Desktop/Documents) — быстро, неглубоко.
        const runKnownRoots = async () => {
          const roots = [];
          const parents = new Set();
          for (const g of library.list()) { if (g.exe) parents.add(path.dirname(path.dirname(g.exe))); }
          roots.push(...parents);
          const home = process.env.USERPROFILE || '';
          for (const sub of ['Downloads', 'Desktop', 'Documents']) if (home) roots.push(path.join(home, sub));
          const seenRoot = new Set();
          const uniq = roots.filter(r => { const k = String(r).toLowerCase(); if (!r || seenRoot.has(k)) return false; seenRoot.add(k); return true; })
            .filter(r => { try { return fs.existsSync(r); } catch (e) { return false; } });
          await runBfs(uniq, 4, Date.now() + 3000, { left: 150000 }, false);
        };
        // Если в фазе 1 совпал файл ИЗ библиотеки (пользователь тащит копию) —
        // сначала быстрый обход типовых мест (Desktop/Downloads/родители), и
        // только потом глубокий обход libraryRoots; иначе — наоборот.
        const hasInLibPerfect = () => {
          for (const it of found.values()) if (it.kind === 'perfect' && it.inLib) return true;
          return false;
        };
        const inlibFirst = hasInLibPerfect();
        if (!strongHit() && inlibFirst) await runKnownRoots();
        if (!strongHit()) await runRootsDeep();
        if (!strongHit() && !inlibFirst) await runKnownRoots();
        // Фаза 3 — обзор дисков (включая C:). Сначала диски, где уже лежат игры
        // библиотеки (там вероятнее всего и новая игра), затем остальные.
        if (!strongHit()) {
          const drives = [];
          for (let c = 65; c <= 90; c++) {
            const dd = String.fromCharCode(c) + ':/';
            try { if (fs.existsSync(dd)) drives.push(dd); } catch (e) { /* skip */ }
          }
          const libDrives = new Set();
          for (const g of library.list()) {
            if (g.exe) libDrives.add(String(g.exe).slice(0, 3).toUpperCase().replace('\\', '/'));
          }
          const first = drives.filter(dd => libDrives.has(dd));
          const rest = drives.filter(dd => !libDrives.has(dd));
          await runBfs(first, 10, Date.now() + 16000, { left: 1500000 }, true);
          if (!strongHit() && rest.length) await runBfs(rest, 10, Date.now() + 12000, { left: 1000000 }, true);
          // Доп. проход: файл мог оказаться глубже/на медленном диске — идём
          // ещё раз с большей глубиной, пока не нашли точное совпадение.
          if (!strongHit()) {
            await runBfs(first.concat(rest), 12, Date.now() + 15000, { left: 1500000 }, true);
          }
        }
        // Лучшая группа совпадений → до 20 штук (с признаком «уже в библиотеке»).
        const all = Array.from(found.values());
        const best = bestKind();
        const sel = all.filter(it => it.kind === best);
        sel.sort((x, y) => {
          const ax = x.inLib ? 1 : 0, ay = y.inLib ? 1 : 0;
          if (ax !== ay) return ax - ay;           // сначала файлы НЕ из библиотеки
          const dx = Math.abs((x.mtime || 0) - lastMod), dy = Math.abs((y.mtime || 0) - lastMod);
          if (dx !== dy) return dx - dy;
          return x.path.localeCompare(y.path);
        });
        const matches = sel.slice(0, 20).map(it => ({
          path: it.path,
          game: path.basename(path.dirname(it.path)),
          kind: it.kind,
          inLibrary: libExeSet.has(it.path.toLowerCase())
        }));
        return sendJson(res, 200, { ok: true, name: base, size: size, kind: best, matches: matches });
      }
      // --- : нативный диалог выбора .exe (фолбэк для drag&drop) ---
      // Браузер не знает путь файла — открываем OpenFileDialog через PowerShell
      // (STA), возвращаем выбранный путь.
      if (p === '/api/dialog/pick-exe' && req.method === 'POST') {
        if (process.platform !== 'win32') return sendJson(res, 400, { error: 'только Windows' });
        // Скрипт PowerShell: нативный диалог выбора .exe. Окно диалога
        // поднимаем ПОВЕРХ всех окон (таймер → FindWindow → SetWindowPos
        // TOPMOST); при вызове из фонового процесса Windows не даёт диалогу
        // фокус, и он оказывается ПОД окном приложения — казалось, что кнопка
        // «Выбрать .exe…» не работает. Файл пишем в temp с BOM (PS 5.1 читает
        // -File как ANSI, без BOM кириллица в заголовке ломается).
        const psPath = path.join(require('os').tmpdir(), 'ot-pick-exe.ps1');
        try { fs.writeFileSync(psPath, '\ufeff' + OT_PICK_EXE_PS, 'utf8'); } catch (e) { /* используем старый */ }
        const r = await new Promise((resolve) => {
          try {
            const ch = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', psPath], { windowsHide: true });
            let out = '';
            // Таймер-страховка снимается при завершении процесса: иначе он
            // висит 180 с, держит дочерний процесс и не даёт event loop закрыться.
            let timer = null;
            const done = (v) => { if (timer) { clearTimeout(timer); timer = null; } resolve(v); };
            ch.stdout.on('data', c => { out += c.toString('utf8'); });
            ch.on('close', () => done(out.trim()));
            ch.on('error', () => done(''));
            timer = setTimeout(() => { try { ch.kill(); } catch (e) { /* noop */ } done(''); }, 180000);
            if (timer.unref) timer.unref();
          } catch (e) { resolve(''); }
        });
        const picked = String(r || '').trim();
        if (!picked) return sendJson(res, 200, { ok: false, cancelled: true });
        return sendJson(res, 200, { ok: true, path: picked });
      }
      if (p === '/api/library/remove' && req.method === 'POST') {
        const b = await readBody(req);
        return sendJson(res, 200, { ok: library.remove(b.id) });
      }
      // POST /api/library/update {id, patch:{...}} — правка записи игры:
      // name/args/engine, per-game шрифт (fontFamily/fontScale 50..200),
      // локаль (forceLocale: 'ja' | 'off' | 'default' = глобальная настройка).
      if (p === '/api/library/update' && req.method === 'POST') {
        const b = await readBody(req);
        const g = library.get(String(b.id || ''));
        if (!g) return sendJson(res, 404, { error: 'игра не найдена' });
        const f = (b.patch && typeof b.patch === 'object') ? b.patch : {};
        // ВАЖНО: сначала проверяем значения, потом применяем. Иначе при 400
        // (неверный fontScale/forceLocale) часть полей (name/args/engine/…)
        // уже изменена в памяти и уедет в библиотеку при следующем save().
        let scaleVal;
        if ('fontScale' in f) {
          if (f.fontScale === '' || f.fontScale === null) scaleVal = null;
          else {
            const n = parseInt(f.fontScale, 10);
            if (!(n >= 50 && n <= 200)) return sendJson(res, 400, { error: 'fontScale должен быть 50..200' });
            scaleVal = n;
          }
        }
        let localeVal;
        if ('forceLocale' in f) {
          if (f.forceLocale === null || f.forceLocale === undefined || f.forceLocale === 'default') localeVal = undefined;
          else if (f.forceLocale === 'ja') localeVal = 'ja';
          else if (f.forceLocale === 'off' || f.forceLocale === '') localeVal = '';
          else return sendJson(res, 400, { error: 'forceLocale: ja | off | default' });
        }
        for (const k of ['name', 'args', 'engine']) {
          if (typeof f[k] === 'string') g[k] = f[k].trim();
        }
        if ('fontFamily' in f) {
          const v = String(f.fontFamily || '').trim();
          if (v) g.fontFamily = v; else delete g.fontFamily;
        }
        if ('fontScale' in f) {
          if (scaleVal === null) delete g.fontScale; else g.fontScale = scaleVal;
        }
        if ('forceLocale' in f) {
          if (localeVal === undefined) delete g.forceLocale; else g.forceLocale = localeVal;
        }
        library.update(g.id, {}); // запись уже изменена — update() сохраняет файл
        return sendJson(res, 200, { ok: true, game: library.project(g) });
      }
      // --- Обложки игр ---
      // 0.91 (B7): GET /api/library/cover/<id> — отдача файла обложки
      // (data/covers/<id>.<ext>), ?meta=1 — JSON без байтов для UI.
      {
        const mcov = /^\/api\/library\/cover\/([a-f0-9]{16})$/i.exec(p);
        if (mcov && req.method === 'GET') {
          const rec = library.get(mcov[1]);
          if (!rec) return sendJson(res, 404, { error: 'игра не найдена' });
          if (u.searchParams.get('meta') === '1') {
            const has = !!(rec.coverFile || rec.cover);
            return sendJson(res, 200, { ok: true, id: rec.id, hasCover: has, coverUrl: library.project(rec).coverUrl || null });
          }
          const got = coverStore.readSync(rec, { autoFind: true, root: ROOT });
          if (!got) return sendJson(res, 404, { error: 'обложка не найдена' });
          const etag = '"' + (rec.coverRev || got.size) + '-' + got.size + '-' + got.mime.replace(/[^a-z0-9]/gi, '') + '"';
          if (req.headers && req.headers['if-none-match'] === etag) {
            res.writeHead(304, { 'ETag': etag, 'Cache-Control': 'private, no-cache' });
            return res.end();
          }
          const v = u.searchParams.get('v');
          res.writeHead(200, {
            'Content-Type': got.mime,
            'Content-Length': got.buf.length,
            'X-Content-Type-Options': 'nosniff',
            'ETag': etag,
            'Cache-Control': v ? 'private, max-age=86400, immutable' : 'private, no-cache'
          });
          return res.end(got.buf);
        }
      }
      // POST /api/library/cover {id, cover} — сохранить обложку в файловое
      // хранилище data/covers/<id>.<ext> (0.91/B7; раньше — base64 в записи).
      if (p === '/api/library/cover' && req.method === 'POST') {
        // Обложка из браузера — base64 data URL: 3 МБ картинки = ~4 МБ JSON,
        // дефолтный лимит readBody (4 МБ) рвал запрос. Для cover — 16 МБ и
        // понятный 413 при переполнении (остальные API не трогаем).
        let b;
        try {
          b = await readBody(req, 16 * 1024 * 1024, { strict: true });
        } catch (e) {
          if (e && e.code === 'too_large') {
            return sendJson(res, 413, { error: 'обложка слишком большая: тело запроса больше 16 МБ (уменьшите файл)' });
          }
          throw e;
        }
        if (!b.id || !b.cover) return sendJson(res, 400, { error: 'нужны id и cover' });
        const g = library.get(String(b.id));
        if (!g) return sendJson(res, 404, { error: 'игра не найдена' });
        const cov = String(b.cover);
        const m = cov.match(/^data:image\/[a-z0-9.+-]+[^;]*;base64,([\s\S]+)$/i);
        if (!m) return sendJson(res, 400, { error: 'cover должен быть data:image/...;base64' });
        let buf;
        try { buf = Buffer.from(m[1], 'base64'); } catch (e) { buf = null; }
        if (!buf || !buf.length) return sendJson(res, 400, { error: 'пустые байты обложки' });
        try {
          if (buf.length > coverStore.maxBytes) return sendJson(res, 413, { error: 'обложка больше ' + coverStore.maxBytes + ' байт' });
          const resC = coverStore.put(g.id, buf, {});
          library.setCover(g.id, resC);
          const pr = library.project(library.get(g.id));
          return sendJson(res, 200, { ok: true, id: g.id, coverUrl: pr.coverUrl || null });
        } catch (e) {
          return sendJson(res, 400, { error: String(e && e.message || e) });
        }
      }
      // GET /api/cover/search?q=... — поиск обложек в Steam Store (публичный
      // JSON-поиск без ключа): [{id, name, img}], img — только steamstatic.
      if (p === '/api/cover/search' && req.method === 'GET') {
        const q = String(u.searchParams.get('q') || '').trim();
        if (!q) return sendJson(res, 400, { error: 'нужен запрос q' });
        const url = 'https://store.steampowered.com/api/storesearch/?term=' +
          encodeURIComponent(q) + '&l=english&cc=US';
        try {
          const r = await fetchImpl(url);
          if (!r.ok) return sendJson(res, 502, { error: 'steam: HTTP ' + r.status, items: [] });
          const j = await r.json();
          const items = (Array.isArray(j.items) ? j.items : []).slice(0, 12).map(it => ({
            id: it.id,
            name: String(it.name || ''),
            img: /^https:\/\/[a-z0-9.-]+\.steamstatic\.com\//i.test(String(it.tiny_image || '')) ? String(it.tiny_image) : ''
          })).filter(x => x.img);
          return sendJson(res, 200, { ok: true, items: items });
        } catch (e) {
          return sendJson(res, 502, { error: 'поиск обложек недоступен: ' + String(e && e.message || e), items: [] });
        }
      }
      // POST /api/library/cover-url {id, url} — скачать обложку по ссылке
      // (только https и домены Steam CDN), проверить magic bytes и сохранить
      // как data URL в записи игры.
      if (p === '/api/library/cover-url' && req.method === 'POST') {
        const b = await readBody(req);
        const g = library.get(String(b.id || ''));
        if (!g) return sendJson(res, 404, { error: 'игра не найдена' });
        const src = String(b.url || '');
        let host = '';
        try {
          const pu = new URL(src);
          if (pu.protocol !== 'https:') return sendJson(res, 400, { error: 'только https-ссылка' });
          host = pu.hostname.toLowerCase();
        } catch (e) { return sendJson(res, 400, { error: 'некорректный URL' }); }
        if (!/(^|\.)steamstatic\.com$/.test(host) && !/(^|\.)akamaihd\.net$/.test(host)) {
          return sendJson(res, 400, { error: 'хост не разрешён' });
        }
        try {
          // 0.93 (SEC-14): не следовать редиректам — иначе проверка хоста
          // обходится через 3xx на произвольный (в т.ч. loopback) адрес.
          const fr = await fetchImpl(src, { redirect: 'error' });
          if (!fr.ok) return sendJson(res, 502, { error: 'HTTP ' + fr.status });
          const ab = await fr.arrayBuffer();
          if (ab.byteLength > 3 * 1024 * 1024) return sendJson(res, 400, { error: 'картинка больше 3 МБ' });
          const buf = Buffer.from(ab);
          const mime = coversLib.sniffMime ? coversLib.sniffMime(buf) : null;
          if (!mime) return sendJson(res, 400, { error: 'не изображение' });
          // 0.91 (B7): байты в data/covers/<id>.<ext>, запись — coverFile.
          const resC = coverStore.put(g.id, buf, {});
          library.setCover(g.id, resC);
          return sendJson(res, 200, { ok: true, id: g.id, coverUrl: library.project(library.get(g.id)).coverUrl || null });
        } catch (e) {
          return sendJson(res, 502, { error: 'скачать не удалось: ' + String(e && e.message || e) });
        }
      }
      // GET /api/cover?id=... (или ?gameExe=...) — байты обложки для
      // <img> в таблице Библиотеки (совместимый алиас 0.90; новый путь —
      // /api/library/cover/<id>). 0.91 (B7): резолв из data/covers/<id>.<ext>
      // + fallback на legacy cover/авто-поиск cover.* в папке игры.
      if (p === '/api/cover' && req.method === 'GET') {
        let rec = library.get(u.searchParams.get('id') || '');
        if (!rec) {
          const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
          if (exe) rec = library.rawList().find(g => g.exe === exe) || null;
        }
        if (!rec) return sendJson(res, 404, { error: 'игра не найдена' });
        const got = coverStore.readSync(rec, { autoFind: true, root: ROOT });
        if (!got || !got.buf || !got.buf.length) return sendJson(res, 404, { error: 'обложка не найдена' });
        // MIME — только по magic bytes: data:text/html или svg из
        // data-URL не исполнятся на origin приложения (stored XSS).
        res.writeHead(200, {
          'Content-Type': got.mime,
          'Content-Length': got.buf.length,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-cache' // обложку обновили — показываем сразу
        });
        return res.end(got.buf);
      }
      // --- BGM-плеер ---
      // GET /api/bgm/list?gameExe=... — скан папки игры на ogg/mp3/wav.
      if (p === '/api/bgm/list' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        // сканируем только игры из библиотеки — иначе любой
        // путь на диске превращался в «плейлист» (утечка имён файлов).
        if (!library.list().some(g => g.exe === exe)) return sendJson(res, 404, { error: 'игра не в библиотеке' });
        const tracks = bgmLib.scanGameAudio(exe).map(t => ({
          name: t.name, rel: t.rel, size: t.size, mime: t.mime,
          url: '/api/bgm/file?gameExe=' + encodeURIComponent(exe) + '&rel=' + encodeURIComponent(t.rel)
        }));
        // Пользовательские треки (data/bgm/, POST /api/bgm/upload) — в конец
        // плейлиста любой игры.
        try {
          const userDir = dataSubDir('bgm');
          const userTracks = [];
          for (const f of fs.readdirSync(userDir)) {
            const mime = bgmLib.AUDIO_EXT[path.extname(f).toLowerCase()];
            if (!mime) continue;
            let size = 0;
            try { size = fs.statSync(path.join(userDir, f)).size; } catch (e) { continue; }
            userTracks.push({
              name: f, rel: 'user:' + f, size: size, mime: mime, user: true,
              url: '/api/bgm/user?name=' + encodeURIComponent(f)
            });
          }
          userTracks.sort((a, b) => a.name.localeCompare(b.name));
          for (const t of userTracks) tracks.push(t);
        } catch (e) { /* каталога data/bgm ещё нет */ }
        return sendJson(res, 200, { gameExe: exe, count: tracks.length, tracks });
      }
      // GET /api/bgm/file?gameExe=...&rel=... — стрим трека в <audio>.
      // Поддерживает Range (перемотка в плеере).
      if (p === '/api/bgm/file' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        const rel = u.searchParams.get('rel') || u.searchParams.get('f') || '';
        // только игры из библиотеки (плюс resolveTrack ниже
        // проверяет расширение и границы папки игры).
        if (!exe || !library.list().some(g => g.exe === exe)) return sendJson(res, 404, { error: 'игра не в библиотеке' });
        const full = (exe && rel) ? bgmLib.resolveTrack(exe, rel) : null;
        if (!full) return sendJson(res, 404, { error: 'трек не найден' });
        // Файл мог исчезнуть/быть заменён каталогом между resolveTrack и stat —
        // не 500, а честный 404.
        let stat = null;
        try { stat = fs.statSync(full); } catch (e) { stat = null; }
        if (!stat || !stat.isFile()) return sendJson(res, 404, { error: 'трек не найден' });
        const mime = bgmLib.AUDIO_EXT[path.extname(full).toLowerCase()] || 'application/octet-stream';
        const range = req.headers.range;
        const m = range && /^bytes=(\d*)-(\d*)$/.exec(String(range));
        // Стрим с обработчиком ошибок: файл мог исчезнуть/быть
        // заблокирован между statSync и открытием — иначе unhandled 'error'
        // роняет весь Node-процесс (вместе с хуками запущенных игр).
        const streamOut = (opts, status, headers) => {
          const st = fs.createReadStream(full, opts);
          st.on('error', () => { try { res.destroy(); } catch (e) { /* noop */ } });
          res.on('close', () => { try { st.destroy(); } catch (e) { /* noop */ } });
          res.writeHead(status, headers);
          return st.pipe(res);
        };
        if (m) {
          let start = m[1] === '' ? null : parseInt(m[1], 10);
          let end = m[2] === '' ? null : parseInt(m[2], 10);
          if (start === null) { start = Math.max(0, stat.size - (end || 0)); end = stat.size - 1; } // suffix-range
          else if (end === null || end >= stat.size) end = stat.size - 1;
          if (start <= end && start < stat.size) {
            return streamOut({ start: start, end: end }, 206, {
              'Content-Type': mime,
              'Content-Length': end - start + 1,
              'Content-Range': 'bytes ' + start + '-' + end + '/' + stat.size,
              'Accept-Ranges': 'bytes'
            });
          }
          res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size });
          return res.end();
        }
        return streamOut({}, 200, { 'Content-Type': mime, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
      }
      // POST /api/bgm/upload {name, data} — загрузить свой трек в data/bgm/
      // (ogg/mp3/wav, ≤ 25 МБ; data URL или чистый base64). Трек попадает в
      // плейлист любой игры.
      if (p === '/api/bgm/upload' && req.method === 'POST') {
        const b = await readBody(req, 36 * 1024 * 1024);
        const rawName = path.basename(String(b.name || 'track.bin'));
        const ext = path.extname(rawName).toLowerCase();
        if (!bgmLib.AUDIO_EXT[ext]) return sendJson(res, 400, { error: 'поддерживаются ogg, mp3, wav' });
        const data = String(b.data || '');
        const m = data.match(/^data:[^;]+;base64,([\s\S]+)$/);
        let buf = null;
        try { buf = Buffer.from(m ? m[1] : data, 'base64'); } catch (e) { buf = null; }
        if (!buf || !buf.length) return sendJson(res, 400, { error: 'пустой файл' });
        if (buf.length > 25 * 1024 * 1024) return sendJson(res, 400, { error: 'файл больше 25 МБ' });
        const head4 = buf.slice(0, 4).toString('latin1');
        const okMagic = (ext === '.ogg' && head4 === 'OggS') ||
          (ext === '.wav' && head4 === 'RIFF') ||
          (ext === '.mp3' && (buf.slice(0, 3).toString('latin1') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)));
        if (!okMagic) return sendJson(res, 400, { error: 'файл не похож на ' + ext.slice(1) + '-аудио' });
        const safe = (rawName.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120)) || ('track' + ext);
        const dir = dataSubDir('bgm');
        fs.mkdirSync(dir, { recursive: true });
        let finalName = safe;
        for (let n = 2; fs.existsSync(path.join(dir, finalName)); n++) {
          finalName = safe.slice(0, safe.length - ext.length) + ' (' + n + ')' + ext;
        }
        fs.writeFileSync(path.join(dir, finalName), buf);
        return sendJson(res, 200, { ok: true, name: finalName, size: buf.length, url: '/api/bgm/user?name=' + encodeURIComponent(finalName) });
      }
      // GET /api/bgm/user?name= — стрим пользовательского трека из data/bgm/
      // (Range поддерживается; из параметра берётся только basename).
      if (p === '/api/bgm/user' && req.method === 'GET') {
        const nm = path.basename(String(u.searchParams.get('name') || ''));
        const ext = path.extname(nm).toLowerCase();
        const mime = bgmLib.AUDIO_EXT[ext];
        const full = (nm && mime) ? path.join(dataSubDir('bgm'), nm) : '';
        if (!full) return sendJson(res, 404, { error: 'трек не найден' });
        let stat = null;
        try { stat = fs.statSync(full); } catch (e) { stat = null; }
        if (!stat || !stat.isFile()) return sendJson(res, 404, { error: 'трек не найден' });
        const range = req.headers.range;
        const rm = range && /^bytes=(\d*)-(\d*)$/.exec(String(range));
        const streamOut = (o2, status, headers) => {
          const st = fs.createReadStream(full, o2);
          st.on('error', () => { try { res.destroy(); } catch (e) { /* noop */ } });
          res.on('close', () => { try { st.destroy(); } catch (e) { /* noop */ } });
          res.writeHead(status, headers);
          return st.pipe(res);
        };
        if (rm) {
          let start = rm[1] === '' ? null : parseInt(rm[1], 10);
          let end = rm[2] === '' ? null : parseInt(rm[2], 10);
          if (start === null) { start = Math.max(0, stat.size - (end || 0)); end = stat.size - 1; }
          else if (end === null || end >= stat.size) end = stat.size - 1;
          if (start <= end && start < stat.size) {
            return streamOut({ start: start, end: end }, 206, {
              'Content-Type': mime, 'Content-Length': end - start + 1,
              'Content-Range': 'bytes ' + start + '-' + end + '/' + stat.size,
              'Accept-Ranges': 'bytes'
            });
          }
          res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size });
          return res.end();
        }
        return streamOut({}, 200, { 'Content-Type': mime, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
      }
      // POST /api/godot/build {id|gameExe, entry, limit?, from?, to?} —
      // сборка ot-tr/patch.pck (tools/godot-patch-build.js) из UI: полный
      // репак пака игры с переведённым текстовым ресурсом. /api/launch сам
      // добавит --main-pack, когда patch.pck существует.
      if (p === '/api/godot/build' && req.method === 'POST') {
        const b = await readBody(req);
        let exe = String(b.gameExe || b.exe || '');
        if (!exe && b.id) { const g = library.get(String(b.id)); if (g) exe = g.exe; }
        if (!exe) return sendJson(res, 400, { error: 'нужен exe или id' });
        if (!fs.existsSync(exe)) return sendJson(res, 404, { error: 'exe не найден: ' + exe });
        const entry = String(b.entry || '').trim();
        if (!entry) return sendJson(res, 400, { error: 'нужен ресурс перевода (entry), например InternalTranslations/ja.po' });
        const limit = Math.max(1, Math.min(5000, parseInt(b.limit, 10) || 200));
        const args = [path.join(ROOT, 'tools', 'godot-patch-build.js'),
          '--exe', exe, '--entry', entry, '--limit', String(limit)];
        if (b.from) args.push('--from', String(b.from));
        if (b.to) args.push('--to', String(b.to));
        const r = await new Promise((resolve) => {
          try {
            const ch = spawn(process.execPath, args, { windowsHide: true, cwd: ROOT });
            let out = '', err = '';
            // Таймер-страховка снимается при завершении сборки: иначе висит
            // 180 с после ответа и держит event loop (сервер/тесты не выходят).
            let timer = null;
            const done = (v) => { if (timer) { clearTimeout(timer); timer = null; } resolve(v); };
            ch.stdout.on('data', c => { out += c.toString('utf8'); if (out.length > 60000) out = out.slice(-60000); });
            ch.stderr.on('data', c => { err += c.toString('utf8'); if (err.length > 20000) err = err.slice(-20000); });
            ch.on('error', (e) => done({ code: -1, out: out, err: String(e && e.message || e) }));
            ch.on('close', (code) => done({ code: code, out: out, err: err }));
            timer = setTimeout(() => { try { ch.kill(); } catch (e) { /* noop */ } done({ code: -2, out: out, err: err + '\nтаймаут сборки (180 с)' }); }, 180000);
            if (timer.unref) timer.unref();
          } catch (e) { resolve({ code: -1, out: '', err: String(e && e.message || e) }); }
        });
        const ok = r.code === 0;
        return sendJson(res, 200, { ok: ok, code: r.code, out: String(r.out || '').slice(-4000), err: String(r.err || '').slice(-2000) });
      }
      if (p === '/api/launch' && req.method === 'POST') {
        const b = await readBody(req);
        let exe = typeof b.exe === 'string' ? b.exe : '';
        if (!exe && b.id) { const g = library.get(String(b.id)); if (g) exe = g.exe; }
        if (!exe) return sendJson(res, 400, { error: 'нужен exe или id' });
        if (!fs.existsSync(exe)) return sendJson(res, 404, { error: 'exe не найден: ' + exe });
        // 0.91: новый запуск — старый маркер готовности хука больше не актуален
        // до прихода /api/hook/ready от нового процесса.
        try { security.resetReady(hookNormExe(exe)); } catch (e) { /* noop */ }
        // Фактический порт прослушивания (сервер может жить не на 37883).
        const port = bridgePort();
        // Обратная совместимость: хуки Ren'Py / MV-MZ / NW.js + авто-импорт документа
        let hooked = false;
        try { hooked = !!launchLib.installMvHook(exe, ROOT); } catch (e) { /* не MV/MZ */ }
        let fontEngine = hooked ? 'mv' : null;
        if (!hooked) { try { if (launchLib.installRenpyHook(exe, ROOT)) fontEngine = 'renpy'; } catch (e) { /* не renpy */ } }
        if (!hooked) { try { launchLib.installNwHook(exe, ROOT); } catch (e) { /* не nw */ } }
        // ВАЖНО: не перезаписываем `hooked` результатом Unity-хука — ниже
        // `engineKind = hooked ? 'mv' : ''`, и Unity Mono получал метку 'mv'
        // (в env процесса игры уходили чужие OT_FORCE_LOCALE/LANG).
        if (!hooked) { try { launchLib.installUnityHook(exe, ROOT); } catch (e) { /* не unity mono */ } }
        // Unity IL2CPP: MelonLoader-рантайм + прокси + мод + диагностика.
        // Вызывается после unity-хука (обе ветки launch).
        let il2cppHook = null;
        try { il2cppHook = launchLib.installIl2CppHook(exe, ROOT); } catch (e) { /* не unity il2cpp */ }
        // Wolf RPG: серверный хук (рабочий каталог ot-tr/wolf/ + маркер).
        try { launchLib.installWolfHook(exe, ROOT); } catch (e) { /* не wolf */ }
        // KiriKiri/KAG3: init-хуки addAutoPath("ot-tr/") — loose-перевод
        // (ot-tr/scenario/*.ks из xp3-архивов) монтируется при запуске.
        try { launchLib.installKrkrHook(exe, ROOT); } catch (e) { /* не krkr */ }
        // Язык игры (per-game override fromLang) определяем ДО импорта документа:
        // иначе записи кэша из ManualTransFile получают дефолтный from, а живой
        // перевод идёт с record.fromLang и промахивается мимо кэша (hit.from!==from).
        const gameRec = (b.id ? library.get(String(b.id)) : null) || library.list().find(g => g.exe === exe) || null;
        if (gameRec) { try { ensureGameLang(gameRec); } catch (e) { /* не критично */ } }
        try { launchLib.importTrsDocForGame(exe, trs, resolveFromLang(exe), config.get('toLang')); } catch (e) { /* без документа */ }
        try { launchLib.backupSaves(exe, ROOT); } catch (e) { /* без сейвов */ }
        try { launchLib.generateBat(exe, ROOT, port); } catch (e) { /* папка игры может быть на read-only диске */ }
        // RGSS-игры запускаются через плеер mkxp-z с нашим postload-хуком
        let launchExe = exe;
        let launchArgs = typeof b.args === 'string' ? b.args : '';
        let launchCwd = null;
        let launchGameExe = null;
        // : тип движка для env локали ('mv' покрывает и MZ —
        // installMvHook понимает обе раскладки).
        let engineKind = hooked ? 'mv' : '';
        try {
          const rgss = launchLib.installRgssHook(exe, ROOT);
          if (rgss) {
            fontEngine = 'rgss';
            engineKind = 'rgss';
            const mk = launchLib.findMkxp(ROOT);
            // mkxp-z берёт конфиг из каталога своего exe (мерженый конфиг
            // пишет installRgssHook) — позиционный аргумент не нужен.
            // gameExeOverride — путь к игровому Game.exe (ключ кэша).
            if (mk) { launchExe = mk; launchArgs = ''; launchCwd = rgss.gameRoot; launchGameExe = exe; }
          }
        } catch (e) { /* не RGSS */ }
        // : env эмуляции локали (OT_FORCE_LOCALE + LANG) —
        // per-engine, per-game override forceLocale в библиотеке.
        // (gameRec и ensureGameLang уже выполнены выше — до импорта документа.)
        const localeEnv = localeLib.localeEnvForGame(engineKind, gameRec, config);
        // : шрифты per-engine (кириллические глифы в JA-играх)
        // + размер/семейство. После хуков: для RGSS мержим
        // fontSub/solidFonts/fontScale в уже написанный installRgssHook
        // mkxp.json. Семейство/размер — resolveFontConfig (глобальный
        // config.font + per-game override в записи библиотеки).
        // Никогда не бросает.
        const fontCfg = fontsLib.resolveFontConfig(config, gameRec);
        try { fontsLib.installFontPack(exe, ROOT, fontEngine, fontCfg); } catch (e) { /* шрифты — опция */ }
        // Godot: patch-pck overlay — если в папке игры
        // лежит ot-tr/patch.pck, добавляем --main-pack к аргументам
        // запуска (только для godot-игр: launchExe не подменён mkxp-z).
        if (launchExe === exe) {
          try { launchArgs += launchLib.godotMainPackArgs(exe); } catch (e) { /* не godot */ }
          // 0.87-фикс (аудит): шов B (in-place .pck для бинарей без
          // path overrides) применялся только в resolveLaunchTarget и
          // installHooksForGame — /api/launch его не звал. Идемпотентен.
          try { launchLib.godotInplaceSeam(exe); } catch (e) { /* не godot / нет маркера */ }
          // UE: patch-pak overlay — копия ot-tr/ue/patch.pak
          // в Content/Paks как OpenTranslator_1_P.pak (side-effect, аргументы '').
          try { launchArgs += launchLib.uePatchArgs(exe); } catch (e) { /* не UE */ }
        }
        // Конфликт стороннего плагина перевода (аналог conflictTrsPlugin*):
        // MV/NW-игры содержат js/plugins/mtool_translator.js, MToolTranslator,
        // JtJsonTranslationManager или www/translations.json — такой текст
        // подменяется поверх перевода OpenTranslator. Сообщаем в UI.
        const launchWarnings = [];
        try {
          const webDirs = [path.join(path.dirname(exe), 'www'), path.dirname(exe)];
          for (const wd of webDirs) {
            let ents = [];
            try { ents = fs.readdirSync(path.join(wd, 'js', 'plugins')); } catch (e) { ents = []; }
            for (const f of ents) {
              if (/\.js$/i.test(f) && /mtool.?translator|jtjsontranslationmanager/i.test(f)) {
                launchWarnings.push('Сторонний плагин перевода «' + f + '» в js/plugins — он заменяет текст поверх OpenTranslator.');
              }
            }
            try {
              if (fs.existsSync(path.join(wd, 'translations.json'))) {
                launchWarnings.push('В игре есть www/translations.json (плагин JtJsonTranslationManager) — текст подменяется до нашего хука.');
              }
            } catch (e) { /* нет файла */ }
          }
        } catch (e) { /* папок нет */ }
        // 0.91 (B5): Tauri/WebView2 — веб-ассеты встроены в exe, файловый
        // HTML-хук не применяется (честное предупреждение вместо ложного hook).
        try {
          if (launchLib.isTauriWebviewExe && launchLib.isTauriWebviewExe(exe)) {
            launchWarnings.push('Tauri/WebView2-приложение: веб-ассеты встроены в exe, файловый HTML-хук не применяется — live-перевод и инспектор для этой игры не поддерживаются (запуск игры работает).');
          }
        } catch (eTauri) { /* noop */ }
        // Unity IL2CPP: диагностика установки MelonLoader-хука в ответе API
        // (UI показывает предупреждения; /api/launch вызывают и живые тесты).
        if (il2cppHook) {
          if (il2cppHook.proxyBlocked) {
            launchWarnings.push('Unity IL2CPP: winhttp.dll и version.dll уже заняты чужими файлами — прокси MelonLoader не установлен, хук не загрузится.');
          } else if (!il2cppHook.proxy) {
            launchWarnings.push('Unity IL2CPP: прокси winhttp.dll отсутствует в hooks/unity/melonloader — хук не загрузится.');
          }
          if (!il2cppHook.mlRuntimeOk) launchWarnings.push('Unity IL2CPP: рантайм MelonLoader (MelonLoader/net6/MelonLoader.dll) отсутствует в hooks/unity/melonloader.');
          if (!il2cppHook.modInstalled) launchWarnings.push('Unity IL2CPP: мод Mods/OtHook.dll отсутствует в hooks/unity/melonloader.');
          if (!il2cppHook.dotnet6) launchWarnings.push('Unity IL2CPP: не найден .NET 6 Runtime (нужен для CoreCLR-хоста MelonLoader).');
          // 0.91 (B4): первый запуск с Cpp2IL — долгий (генерация Il2CppAssemblies);
          // это не ошибка хука, а ожидаемая первая инициализация.
          if (!il2cppHook.assembliesCached) {
            launchWarnings.push('Unity IL2CPP: первый запуск этой игры — Cpp2IL генерирует Il2CppAssemblies (обычно 20–120 с); хук и hello появятся после этого, не закрывайте игру.');
          }
        }
        const pid = launchLib.launchGame(launchExe, launchArgs, launchCwd, launchGameExe,
          Object.assign({
            OT_BRIDGE: 'http://127.0.0.1:' + port,
            OT_HOOK_TOKEN: hookTokenFor(exe), // 0.87/T-05: токен моста (заголовок X-OT-Hook)
            OT_OVERLAY: '1',
            // : масштаб шрифта (%) — MV-хук масштабирует
            // Bitmap.prototype.fontSize (hooks/mv/ot_hook.js); RGSS/Ren'Py
            // получают масштаб через файлы шва (mkxp.json / ot_font.rpy).
            OT_FONT_SCALE: String(fontCfg.fontScale),
            // : путь к файлу читов (data/cheats/<sha1(exe)>.json) — хук
            // игры читает его при boot и перепроверяет раз в 2 с.
            OT_CHEAT_FILE: cheats.fileFor(exe)
          }, bgLib.backgroundEnv(config, dataRoot, port), localeEnv),
          // 0.91 (B6): закрытие игры → останов автоперевода (autotr.onGameExit)
          { onExit: () => { try { autotr.onGameExit(exe); } catch (eOn) { /* noop */ } } });
        launchedGames.push({ pid: pid, name: (gameRec && gameRec.name) || '', exe: exe, at: Date.now() });
        while (launchedGames.length > 20) launchedGames.shift();
        // Диагностика IL2CPP-хука для UI/тестов: первый запуск игры с хуком
        // генерирует Il2CppAssemblies (20–120 с), только потом идёт hello.
        const il2cppResp = il2cppHook ? {
          proxy: il2cppHook.proxyKind || null,
          proxyBlocked: il2cppHook.proxyBlocked || null,
          modInstalled: !!il2cppHook.modInstalled,
          assembliesCached: !!il2cppHook.assembliesCached,
          firstRun: !il2cppHook.assembliesCached,
          cpp2il: !!il2cppHook.cpp2ilPresent,
          dotnet6: !!il2cppHook.dotnet6,
        } : null;
        // История запусков: отметка времени для сортировки «По недавним запускам».
        if (gameRec) { try { library.update(gameRec.id, { lastLaunch: Date.now() }); } catch (e) { /* noop */ } }
        // 0.87: автоперевод всего текста игры в фоне (config.autoTranslateOnLaunch,
        // по умолчанию включён). Незавершённый прошлый запуск продолжается.
        let autoTr = null;
        try {
          // Только для игр библиотеки (запуск «через приложение»): тестовые
          // фикстуры и чужие exe без записи в библиотеке не трогаем.
          if (gameRec && config.get('autoTranslateOnLaunch') !== false) autoTr = autotr.start(exe);
        } catch (e) { autoTr = { ok: false, error: String(e && e.message || e) }; }
        return sendJson(res, 200, { ok: true, pid: pid, exe: exe, warnings: launchWarnings, il2cpp: il2cppResp, autotr: autoTr });
      }
      // --- Пакетный перевод: очередь + статус ---
      if (p === '/api/batch/start' && req.method === 'POST') {
        const b = await readBody(req);
        const games = Array.isArray(b.games) ? b.games : [];
        if (!games.length) return sendJson(res, 400, { error: 'нужен список games: [exe...]' });
        const opts = {};
        if (b.launch !== undefined) opts.launch = !!b.launch;
        // Числовые опции: NaN/отрицательные не должны уходить в BatchRunner
        // (limit=-5 резал slice с хвоста, NaN отключал потолок строк).
        const numOpt = (v, min, max) => {
          const n = Math.floor(Number(v));
          if (!Number.isFinite(n) || n < min) return undefined;
          return max != null && n > max ? max : n;
        };
        if (b.limit !== undefined) { const n = numOpt(b.limit, 1, 100000); if (n !== undefined) opts.limit = n; }
        if (b.maxStrings !== undefined) { const n = numOpt(b.maxStrings, 1, 1000000); if (n !== undefined) opts.maxStrings = n; }
        if (b.helloTimeoutMs !== undefined) { const n = numOpt(b.helloTimeoutMs, 0, 600000); if (n !== undefined) opts.helloTimeoutMs = n; }
        if (b.concurrency !== undefined) { const n = numOpt(b.concurrency, 1, 64); if (n !== undefined) opts.concurrency = n; }
        return sendJson(res, 200, batch.enqueue(games, opts));
      }
      if (p === '/api/batch/status' && req.method === 'GET') {
        return sendJson(res, 200, batch.status());
      }
      // : отмена очереди (текущая игра — до границы шага, ждущие —
      // cancelled) и очистка завершённых позиций статуса.
      if (p === '/api/batch/stop' && req.method === 'POST') {
        return sendJson(res, 200, batch.stop());
      }
      if (p === '/api/batch/clear' && req.method === 'POST') {
        return sendJson(res, 200, batch.clear());
      }
      // --- 0.87: автоперевод всего текста при запуске ---
      // GET /api/autotr/status?gameExe= — прогресс фоновой задачи игры.
      if (p === '/api/autotr/status' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        return sendJson(res, 200, autotr.status(exe));
      }
      // POST /api/autotr/stop {gameExe} — остановить фоновый автоперевод
      // (состояние сохраняется: следующий запуск игры продолжит).
      if (p === '/api/autotr/stop' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        return sendJson(res, 200, autotr.stop(exe));
      }
      // POST /api/autotr/start {gameExe} — запустить/продолжить вручную.
      if (p === '/api/autotr/start' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        return sendJson(res, 200, autotr.start(exe));
      }
      if (p === '/api/session' && req.method === 'GET') return sendJson(res, 200, session.status());
      if (p === '/api/session' && req.method === 'POST') {
        const b = await readBody(req);
        return sendJson(res, 200, b.action === 'stop' ? session.stop() : session.start());
      }
      // --- Оверлей-«плашка» ---
      // Хук игры шлёт последнюю переведённую строку сюда (env OT_OVERLAY=1),
      // оверлей-окно public/overlay.html опрашивает /api/overlay/last.
      // См. hooks/overlay/README.md — стратегия выбора вариантов A/B.
      if (p === '/api/overlay/push' && req.method === 'POST') {
        const b = await readBody(req);
        if (!hookAuthFor(b.gameExe, req)) return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
        const ok = overlay.push(b.text, b.gameExe);
        return sendJson(res, 200, { ok: ok, count: overlay.count });
      }
      if (p === '/api/overlay/last' && req.method === 'GET') {
        return sendJson(res, 200, overlay.get());
      }
      if (p === '/api/overlay/clear' && req.method === 'POST') {
        overlay.clear();
        return sendJson(res, 200, { ok: true });
      }
      // : видимость плашки — действие маппера overlay-toggle
      // (хук MV шлёт POST /api/overlay/toggle); overlay.html опрашивает
      // состояние и прячет/показывает плашку.
      if (p === '/api/overlay/toggle' && req.method === 'POST') {
        // 0.90: bridge-путь — проверяем токен хука (раньше любая file://-
        // страница могла переключить плашку). Свой UI проходит без токена.
        const tb = await readBody(req);
        const tExe = tb.gameExe || tb.exe || u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!hookAuthFor(tExe, req)) return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
        return sendJson(res, 200, { ok: true, visible: overlay.toggle() });
      }
      if (p === '/api/overlay/state' && req.method === 'GET') {
        return sendJson(res, 200, { visible: overlay.visible !== false });
      }
      // 0.86: геометрия окна-плашки (позиция/размер) — сохраняется в
      // data/overlay.json (поле geo) и восстанавливается при следующем
      // открытии оверлея (UI передаёт её в window.open features).
      if (p === '/api/overlay/geometry' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, geo: overlay.getGeo ? overlay.getGeo() : null });
      }
      if (p === '/api/overlay/geometry' && req.method === 'POST') {
        const b = await readBody(req);
        const g = overlay.setGeo ? overlay.setGeo({ x: b.x, y: b.y, w: b.w, h: b.h }) : null;
        if (!g) return sendJson(res, 400, { ok: false, error: 'нужны x, y, w, h в допустимых пределах' });
        return sendJson(res, 200, { ok: true, geo: g });
      }
      // : настройки оверлея (позиция/прозрачность/шрифт) — overlay.html
      // читает их и применяет на лету; UI-карточка «Оверлей» в Настройках
      // пишет их через POST /api/config {overlay:{...}}.
      if (p === '/api/overlay/settings' && req.method === 'GET') {
        const o = config.get('overlay') || {};
        return sendJson(res, 200, {
          position: o.position === 'top' || o.position === 'center' ? o.position : 'bottom',
          opacity: Math.max(0, Math.min(100, parseInt(o.opacity, 10) || 0)),
          fontSize: Math.max(8, Math.min(72, parseInt(o.fontSize, 10) || 16))
        });
      }
      // POST /api/overlay/topmost — закрепить окно-оверлей поверх всех окон
      // (tools/overlay-topmost.ps1: SetWindowPos TOPMOST по точному тайтлу
      // «OpenTranslator Overlay»). UI зовёт при открытии оверлея.
      // Скрипт работает постоянно (сам повторяет SetWindowPos каждые 2 с),
      // поэтому держим ОДИН фоновый процесс: повторный вызов не плодит
      // процессы, а сообщает, что закрепление уже работает.
      if (p === '/api/overlay/topmost' && req.method === 'POST') {
        if (process.platform !== 'win32') return sendJson(res, 400, { error: 'только Windows' });
        const ps1 = path.join(ROOT, 'tools', 'overlay-topmost.ps1');
        if (!fs.existsSync(ps1)) return sendJson(res, 404, { error: 'скрипт overlay-topmost.ps1 не найден' });
        if (overlayTopmost && overlayTopmost.exitCode === null && !overlayTopmost.killed) {
          return sendJson(res, 200, { ok: true, running: true, already: true });
        }
        try {
          overlayTopmost = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-IntervalSec', '2'],
            { windowsHide: true, stdio: 'ignore' });
          try { overlayTopmost.unref(); } catch (e) { /* noop */ }
          overlayTopmost.on('error', () => { overlayTopmost = null; });
          overlayTopmost.on('exit', () => { /* процесс завершился — следующий вызов перезапустит */ });
          return sendJson(res, 200, { ok: true, running: true, already: false });
        } catch (e) {
          overlayTopmost = null;
          return sendJson(res, 200, { ok: false, error: String(e && e.message || e) });
        }
      }
      // Мост для игровых хуков: {text, from?, to?, gameExe?} -> {translated, cached, active}
      if (p === '/api/krkr/translate' && req.method === 'POST') {
        // Перевод сценариев KAG3 (Krkr/Z): .ks-файлы data/ на месте, с бэкапами.
        // mode='patch' — альтернативная доставка: patch.xp3 в каталоге игры
        // (монтируется KAG3 выше data.xp3, later wins) вместо loose+hook.
        const b = await readBody(req);
        const gameDir = String(b.gameDir || '');
        if (!gameDir || !fs.existsSync(gameDir)) return sendJson(res, 404, { error: 'gameDir не найден' });
        const patchMode = String(b.mode || '') === 'patch';
        const dataDir = path.join(gameDir, 'data');
        const all = scn.findKsFiles(dataDir, 500);
        // Сценарии диалогов — в data/scenario/: их в приоритете.
        all.sort((a, b2) => (a.toLowerCase().includes('scenario') ? -1 : 0) - (b2.toLowerCase().includes('scenario') ? -1 : 0));
        const limit = limitOf(b.limit, 40, 2000);
        const files = all.slice(0, limit);
        const rawGameExe = b.gameExe ? String(b.gameExe) : '';
        const exeKey = rawGameExe || gameDir;
        // Языки — как у живого перевода: per-game override fromLang
        // (record.fromLang) приоритетнее настройки, иначе записи кэша
        // помечаются дефолтным from и живой перевод их не находит.
        const from = resolveFromLang(rawGameExe || null);
        const to = config.get('toLang');
        // Архивные игры (.ks внутри xp3): читаем ВСЕ архивы каталога игры
        // (data.xp3, scenario.xp3, patch.xp3, src.xp3, Kansen5_patch.xp3 …) —
        // у части игр сценарии лежат не в data.xp3, а в отдельном
        // scenario.xp3/patch.xp3 и в корне архива, а не в scenario/.
        if (files.length === 0) {
          const arkKs = scn.collectXp3Ks(gameDir, limit);
          if (arkKs.length) {
            const results = [];
            const patchEntries = []; // для mode='patch': [{name, data}]
            try {
              for (const k of arkKs) {
                const n = k.name;
                try {
                  const raw = k.arc.read(n);
                  if (!raw) { results.push({ file: n, error: 'не читается из ' + k.file }); continue; }
                  const { text } = scn.decodeKs(raw);
                  const { text: outText, changed } = await scn.translateText(text, async (t) => {
                    const rr = await translateForGame(t, from, to, exeKey, null);
                    return rr.translated;
                  });
                  if (changed > 0) {
                    if (patchMode) {
                      // В patch.xp3: путь в архиве сохраняется.
                      patchEntries.push({ name: n, data: scn.encodeKsUtf16(outText) });
                      results.push({ file: n, changed });
                    } else {
                      // Loose в отдельном каталоге ot-tr/ (не в data/ — иначе
                      // конфликт с игровым data/); приоритет даёт хук addAutoPath.
                      const loose = scn.krkrLoosePath(gameDir, n);
                      fs.mkdirSync(path.dirname(loose), { recursive: true });
                      fs.writeFileSync(loose, scn.encodeKsUtf16(outText));
                      results.push({ file: loose, changed });
                    }
                  } else results.push({ file: n, changed: 0 });
                } catch (e) {
                  results.push({ file: n, error: String(e && e.message || e) });
                }
              }
            } finally { scn.closeXp3Arcs(arkKs); }
            if (patchMode) {
              // Пишем patch.xp3 в каталог игры — второй путь доставки перевода.
              // Merge с существующим patch.xp3: игра может ставить свой
              // (Leane 2: event CG + scrollback.png — без них KAG3 падает).
              const scanned = arkKs.length;
              const changed = results.filter(r => r.changed > 0).length;
              const saved = finalizeKrkrPatch(gameDir, patchEntries);
              if (saved.error) {
                return sendJson(res, 500, { ok: false, via: 'patch', patch: saved.patch, scanned, changed, results, error: saved.error });
              }
              const resp = {
                ok: true, via: 'patch', patch: saved.patch,
                written: !!saved.written, kept: !!saved.kept,
                scanned, changed, results
              };
              if (saved.note) resp.note = saved.note;
              return sendJson(res, 200, resp);
            }
            // Хуки приоритета (init-входы билдов): addAutoPath("ot-tr/") —
            // хвостовой '/' обязателен (иначе KAG3 бросает и ot-tr не
            // монтируется; см. scn.writeKrkrHooks).
            scn.writeKrkrHooks(gameDir);
            return sendJson(res, 200, { ok: true, via: 'xp3', scanned: arkKs.length, changed: results.filter(r => r.changed > 0).length, results });
          }
        }
        const results = [];
        if (patchMode) {
          // Loose-игра + mode='patch': переводим .ks и пакуем в patch.xp3,
          // не трогая оригиналы (оригинал остаётся в data.xp3/data/).
          const patchEntries = [];
          for (const f of files) {
            try {
              const raw = fs.readFileSync(f);
              const { text } = scn.decodeKs(raw);
              const { text: outText, changed } = await scn.translateText(text, async (t) => {
                const rr = await translateForGame(t, from, to, exeKey, null);
                return rr.translated;
              });
              if (changed > 0) {
                const rel = path.relative(dataDir, f).split(path.sep).join('/');
                patchEntries.push({ name: rel, data: scn.encodeKsUtf16(outText) });
                results.push({ file: f, changed });
              } else results.push({ file: f, changed: 0 });
            } catch (e) {
              results.push({ file: f, error: String(e && e.message || e) });
            }
          }
          const scanned = files.length;
          const changed = results.filter(r => r.changed > 0).length;
          const saved = finalizeKrkrPatch(gameDir, patchEntries);
          if (saved.error) {
            return sendJson(res, 500, { ok: false, via: 'patch', patch: saved.patch, scanned, changed, results, error: saved.error });
          }
          const resp = {
            ok: true, via: 'patch', patch: saved.patch,
            written: !!saved.written, kept: !!saved.kept,
            scanned, changed, results
          };
          if (saved.note) resp.note = saved.note;
          return sendJson(res, 200, resp);
        }
        for (const f of files) {
          try {
            const r = await scn.translateKsFile(f, async (t) => {
              const rr = await translateForGame(t, from, to, exeKey, null);
              return rr.translated;
            });
            results.push(r);
          } catch (e) {
            results.push({ file: f, error: String(e && e.message || e) });
          }
        }
        return sendJson(res, 200, { ok: true, scanned: files.length, changed: results.filter(r => r.changed > 0).length, results });
      }
      // Wolf RPG Maker: data-level перевод.
      // Распаковка архива (DXArchive) -> loose Data/ + перевод текстовых
      // записей .dat -> rename архива в .otbak (движок читает loose,
      // когда архива нет — см. hooks/wolf/README.md, RuneTranslate).
      if (p === '/api/wolf/translate' && req.method === 'POST') {
        const b = await readBody(req);
        const wolfLib = require('./wolf');
        let exe = String(b.gameExe || '');
        if (!exe && b.id) { const g = library.get(b.id); if (g) exe = g.exe; }
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe или id' });
        const info = wolfLib.detectWolf(exe);
        if (!info) return sendJson(res, 404, { error: 'не Wolf-игра: ' + exe });
        const gameRoot = info.gameRoot;
        const limit = limitOf(b.limit, 300, 100000);
        const from = String(b.from || resolveFromLang(exe) || 'ja');
        const to = String(b.to || config.get('toLang') || 'ru');
        // Без явного files переводим ВСЁ (диалоги/выборы CommonEvent, DataBase —
        // предметы/меню, CDataBase — команды, Game/SysDatabase — системные
        // строки, карты .mps): иначе пункты меню и выборы оставались японскими.
        if (!Array.isArray(b.files) || !b.files.length) {
          let used = 0;
          const trAll = async (text) => {
            if (used >= limit) return null;
            const rr = await translateForGame(text, from, to, exe, null);
            used++;
            return rr.translated;
          };
          try {
            const out = await wolfLib.translateWolf(exe, trAll);
            return sendJson(res, 200, { ok: true, translated: used,
              scanned: out && out.scanned, results: (out && out.results) || [] });
          } catch (e) {
            return sendJson(res, 500, { error: 'Wolf-перевод: ' + (e && e.message || e) });
          }
        }
        // Маска переводимых .dat (если files заданы явно).
        const fileNames = b.files.map(s => String(s));
        const fileRe = new RegExp('^(' + fileNames.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\.dat$', 'i');
        // Перевод одной строки через мост (кэш trs по exe); limit — потолок строк.
        let translatedCount = 0;
        const trFn = async (text) => {
          if (translatedCount >= limit) return null;
          const rr = await translateForGame(text, from, to, exe, null);
          translatedCount++;
          return rr.translated;
        };
        // Целевые архивы: data-wolf -> Data.wolf (всё loose); data-dir ->
        // архив категории BasicData (диалоги), остальные архивы не трогаем.
        const targets = [];
        if (info.layout === 'data-wolf' && info.dataWolf) {
          targets.push({ arch: info.dataWolf, catDir: '' });
        } else {
          const basic = info.archives.find(a => /BasicData/i.test(a));
          const list = basic ? [basic] : info.archives;
          for (const rel of list) targets.push({ arch: path.join(gameRoot, rel), catDir: path.basename(rel, '.wolf') });
        }
        const results = [];
        for (const t of targets) {
          // Архив мог уже быть переименован предыдущим прогоном.
          let archPath = fs.existsSync(t.arch) ? t.arch
            : (fs.existsSync(t.arch + '.otbak') ? t.arch + '.otbak' : null);
          if (!archPath) { results.push({ archive: t.arch, error: 'архив не найден' }); continue; }
          let map;
          try { map = wolfLib.readWolfArchive(archPath); }
          catch (e) { results.push({ archive: path.relative(gameRoot, t.arch), error: String(e && e.message || e) }); continue; }
          let written = 0, changed = 0;
          for (const [name, buf] of map) {
            if (!buf) continue;
            const base = path.posix.basename(name);
            const looseRel = t.catDir ? t.catDir + '/' + name : name;
            const loosePath = path.join(gameRoot, 'Data', looseRel);
            // имена записей архива могут содержать '..' —
            // не даём им выйти за <gameRoot>/Data (иначе запись вне игры).
            const dataRoot = path.resolve(gameRoot, 'Data');
            if (!isInsideDir(dataRoot, loosePath)) continue;
            let outBuf = buf;
            if (fileRe.test(base)) {
              try { outBuf = await wolfLib.wolfTranslateDatBuffer(buf, trFn); changed++; }
              catch (e) { /* ошибка перевода — пишем оригинал */ }
            }
            fs.mkdirSync(path.dirname(loosePath), { recursive: true });
            fs.writeFileSync(loosePath, outBuf);
            written++;
          }
          // Бэкап архива в .otbak (копия) — архив остаётся на месте: игре
          // нужен Data.wolf (rename -> .otbak вешает её на loading), а loose
          // Data/<cat>/ переопределяют файлы поверх архива.
          if (fs.existsSync(t.arch) && !fs.existsSync(t.arch + '.otbak')) {
            try { fs.copyFileSync(t.arch, t.arch + '.otbak'); } catch (e) { /* no-op */ }
          }
          results.push({ archive: path.relative(gameRoot, t.arch).split(path.sep).join('/'), written: written, changed: changed, translatedStrings: translatedCount });
        }
        return sendJson(res, 200, { ok: true, translated: translatedCount, results: results });
      }
      // --- Unreal Engine 4/5: перевод через patch-pak overlay ---
      // POST /api/ue/translate {gameExe|id, limit?, from?, to?}:
      //   1. detectUnreal => paksDir + список пэков (size desc — базовый первый);
      //   2. читаем *.locres из пэков (stored/zlib; Oodle/шифрованные — с пометкой);
      //   3. translateLocres через мост (кэш trs по exe; limit — потолок строк);
      //   4. packPak (версия/мOUNT как у базового пака) => <gameDir>/ot-tr/ue/patch.pak.
      // Доставка: launch-шов uePatchArgs копирует patch.pak в Content/Paks как
      // OpenTranslator_1_P.pak («_P» => PakOrder += 100*ChunkVersion — выше базового
      // пака; см. hooks/ue/README.md). См. server/uepakwrite.js + server/uelocres.js.
      if (p === '/api/ue/translate' && req.method === 'POST') {
        const b = await readBody(req);
        const ueLib = require('./ue');
        const ueWrite = require('./uepakwrite');
        const ueLocres = require('./uelocres');
        let exe = String(b.gameExe || '');
        if (!exe && b.id) { const g = library.get(b.id); if (g) exe = g.exe; }
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe или id' });
        const det = ueLib.detectUnreal(exe);
        if (!det) return sendJson(res, 404, { error: 'не UE-игра (нет Content/Paks): ' + exe });
        const limit = limitOf(b.limit, 200, 100000);
        const from = String(b.from || resolveFromLang(exe) || 'ja');
        const to = String(b.to || config.get('toLang') || 'ru');
        // Потолок переводов через мост (кэш trs по exe); limit reached => оригинал.
        let translatedCount = 0;
        const trFn = async (text) => {
          if (translatedCount >= limit) return null;
          const rr = await translateForGame(text, from, to, exe, null);
          translatedCount++;
          return rr.translated;
        };
        const results = [];
        const bestByPath = new Map(); // path => {data, changed} — дедуп одинаковых locres между паками
        let baseInfo = null;     // версия/мOUNT первого прочитанного пака
        for (const pk of det.paks) {
          // Наш собственный оверлей предыдущего запуска (OpenTranslator_1_P.pak) пропускаем —
          // иначе его переведённые locres станут «второй» записью в патче (дубли имени).
          if (/^OpenTranslator.*_P\.pak$/i.test(pk.name)) { results.push({ pak: pk.name, skipped: 'own overlay' }); continue; }
          let arch;
          try { arch = ueLib.readPak(pk.path); }
          catch (e) { results.push({ pak: pk.name, error: String(e && e.message || e) }); continue; }
          try {
            // Игровые лочели (не Engine/*): их текст и есть переводимый UI/диалоги.
            const locresNames = arch.names().filter(n => /\.locres$/i.test(n) && !/^Engine\//i.test(n));
            if (!baseInfo) baseInfo = { version: arch.version, mountPoint: arch.mountPoint, isV8A: arch.isV8A };
            for (const name of locresNames) {
              const entry = arch.get(name);
              if (!entry || entry.deleted) continue;
              if (entry.compression && !/^(zlib|gzip)$/i.test(entry.compression)) {
                results.push({ locres: name, skipped: entry.compression + '' });
                continue;
              }
              let raw;
              try { raw = arch.readEntry(name); }
              catch (e) { results.push({ locres: name, error: String(e && e.message || e) }); continue; }
              if (!raw) continue;
              try {
                const r = await ueLocres.translateLocres(raw, trFn, {});
                const prev = bestByPath.get(name);
                // Первый пак с changed>0 побеждает (базовый пак первый — size desc);
                // changed=0 не затирает уже готовый перевод.
                if (r.changed > 0 && (!prev || prev.changed === 0)) bestByPath.set(name, { data: r.buf, changed: r.changed });
                else if (!prev) bestByPath.set(name, { data: null, changed: r.changed });
                results.push({ locres: name, changed: r.changed, pak: pk.name });
              } catch (e) { results.push({ locres: name, error: String(e && e.message || e) }); }
            }
          } catch (e) {
            results.push({ pak: pk.name, error: String(e && e.message || e) });
          } finally {
            // fd пака закрываем всегда, даже если индекс/запись бросили.
            try { if (arch && typeof arch.close === 'function') arch.close(); } catch (e) { /* noop */ }
          }
        }
        // Собираем оверлей из лучших записей (только с реальным переводом).
        const patchEntries = [...bestByPath.entries()].filter(([, v]) => v.data).map(([path, v]) => ({ path, data: v.data }));
        if (!patchEntries.length) {
          return sendJson(res, 200, { ok: true, translated: 0, note: 'читаемых .locres нет', results });
        }
        // Оверлей: stored-записи (locres малы), версия/мOUNT как у базового пака.
        const buf = ueWrite.packPak({
          version: baseInfo.version, mountPoint: baseInfo.mountPoint, isV8A: baseInfo.isV8A, entries: patchEntries
        });
        const gameDir = path.dirname(exe);
        const patchFile = path.join(gameDir, 'ot-tr', 'ue', 'patch.pak');
        fs.mkdirSync(path.dirname(patchFile), { recursive: true });
        fs.writeFileSync(patchFile, buf);
        return sendJson(res, 200, {
          ok: true, patch: patchFile, entries: patchEntries.map(e => e.path),
          translated: translatedCount, results
        });
      }
      // Живая смена шрифта в запущенной игре: хуки периодически опрашивают
      // этот эндпоинт и применяют новые размер/семейство без перезапуска.
      if (p === '/api/game/font' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        const rec = library.list().find(g => g.exe === exe) || null;
        const fcfg = fontsLib.resolveFontConfig(config, rec);
        return sendJson(res, 200, { fontScale: fcfg.fontScale, fontFamily: fcfg.fontFamily || '' });
      }
      if (p === '/api/game/translate' && req.method === 'POST') {
        const b = await readBody(req);
        // 0.87/T-05: токен хука (мягкая проверка, см. hookAuth в createApp).
        // 0.87: алиас exe учитывается везде (раньше только в hookAuth —
        // перевод без кэша и без per-game fromLang).
        const gexe = b.gameExe || b.exe || null;
        if (!hookAuthFor(gexe, req)) return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
        // Перевод «под игру»: per-game override (record.fromLang), иначе
        // настройка. Если override ещё нет — детектим язык по первой строке.
        let from = b.from || resolveFromLang(gexe);
        const to = b.to || config.get('toLang');
        if (!b.from && gexe) {
          const g = library.list().find(x => x.exe === gexe);
          if (g && !g.fromLang) {
            // 0.93 (TR-03): язык игры НЕ сохраняем по одной реплике — короткие
            // EN-меню («New Game») навсегда ставили fromLang='en' японской
            // игре. Для строки используем детект только при явном письме
            // (ja/ko/zh/ru), запись библиотеки меняет только ensureGameLang
            // по выборке из всей игры.
            const det = langdetect.detectLangFromSample([String(b.text || '')]);
            if (det && det !== 'en') from = det;
          }
        }
        try {
          // refresh: true — минуть кэш (действие translate-retry маппера).
          const r = await translateForGame(String(b.text || ''), from, to, gexe, b.engine || null, { refresh: !!b.refresh });
          // 0.92: лог сообщений игры — оригинал + перевод (пополняется по
          // мере получения строк в игре; контекст события дополняется при
          // просмотре через /api/msglog/context).
          if (gexe && b.log !== false) {
            try {
              const s = String(b.text || '').trim();
              if (s && r && r.translated) {
                msgLog.append(gexe, {
                  src: s, dst: String(r.translated), engine: r.engine || config.get('engine'),
                  kind: b.kind || 'game', from: from, to: to,
                  mapId: b.mapId, eventId: b.eventId, page: b.page, cmdIndex: b.cmdIndex,
                  meta: b.meta && typeof b.meta === 'object' ? b.meta : undefined
                });
              }
            } catch (eLog) { /* лог не должен ломать перевод */ }
          }
          return sendJson(res, 200, { translated: r.translated, cached: r.cached, engine: r.engine, fallback: !!r.fallback, active: session.active });
        } catch (e) {
          // Движок недоступен — отдаём оригинал, чтобы игра не ломалась.
          session.record({ text: b.text, translated: null, engine: config.get('engine'), error: String(e && e.message || e) });
          if (gexe && b.log !== false) {
            try {
              const s = String(b.text || '').trim();
              if (s) msgLog.append(gexe, {
                src: s, dst: s, engine: config.get('engine'), kind: b.kind || 'game',
                from: from, to: to, mapId: b.mapId, eventId: b.eventId, page: b.page, cmdIndex: b.cmdIndex,
                meta: { error: String(e && e.message || e) }
              });
            } catch (eLog2) { /* noop */ }
          }
          return sendJson(res, 200, { translated: String(b.text || ''), cached: false, error: String(e && e.message || e), active: session.active });
        }
      }
      // Хук-«hello»: сервер пишет маркер-файл в папку игры сам
      // (запись из процесса игры может блокироваться AV/launcher'ом —
      // node-процесс пишет надёжно) и логирует диагностику хука.
      // Пинг моста: хуки при прямом запуске игры проверяют, жив ли сервер,
      // и если нет — поднимают его сами (node server/index.js --port=… --no-browser).
      // Версия статики интерфейса (app.js/index.html/i18n.js): страница
      // опрашивает её и сама перезагружается, когда файлы обновились —
      // окно приложения не застревает на старом JS после обновления.
      // ---- встроенный файловый выбор .exe (в окне приложения) ----
      // Системный OpenFileDialog (PowerShell) на Windows открывался за окном
      // приложения — заменён собственным диалогом: список дисков, переход по
      // каталогам, выбор .exe (только чтение, Origin-защита как у /api/*).
      if (p === '/api/fs/drives' && req.method === 'GET') {
        const drives = [];
        for (let c = 65; c <= 90; c++) {
          const L = String.fromCharCode(c);
          const d = L + ':/';
          try { if (fs.existsSync(d)) drives.push({ label: L + ':', path: L + ':' + String.fromCharCode(92) }); } catch (e) { /* skip */ }
        }
        return sendJson(res, 200, { drives });
      }
      if (p === '/api/fs/list' && req.method === 'GET') {
        let qdir = '';
        try { qdir = new URL(req.url, 'http://127.0.0.1').searchParams.get('path') || ''; } catch (e) { qdir = ''; }
        const dir = String(qdir).trim();
        if (!dir) return sendJson(res, 400, { error: 'нужен path' });
        let st; try { st = fs.statSync(dir); } catch (e) { return sendJson(res, 404, { error: 'нет каталога' }); }
        if (!st.isDirectory()) return sendJson(res, 400, { error: 'не каталог' });
        let ents = [];
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return sendJson(res, 403, { error: 'нет доступа' }); }
        const dirs = [], exes = [];
        for (const e of ents) {
          try {
            if (e.isDirectory()) dirs.push(e.name);
            else if (e.isFile() && /\.exe$/i.test(e.name)) exes.push(e.name);
          } catch (e2) { /* skip */ }
        }
        dirs.sort((a, b) => a.localeCompare(b));
        exes.sort((a, b) => a.localeCompare(b));
        const parent = path.dirname(dir);
        return sendJson(res, 200, { path: dir, parent: parent && parent !== dir ? parent : '', dirs, exes });
      }
      if (p === '/api/ui-version' && req.method === 'GET') {
        let v = '';
        try {
          for (const f of ['app.js', 'index.html', 'i18n.js']) {
            const st = fs.statSync(path.join(ROOT, 'public', f));
            v += f + ':' + Math.round(st.mtimeMs) + ':' + st.size + ';';
          }
        } catch (e) { v = 'err'; }
        // 0.92: версия приложения для бейджа в интерфейсе (единый источник —
        // package.json, а не захардкоженная строка в public/).
        let appVersion = '';
        try { appVersion = String(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || ''); } catch (e) { appVersion = ''; }
        return sendJson(res, 200, { v, version: appVersion });
      }
      if (p === '/api/hook/ping') {
        return sendJson(res, 200, { ok: true, app: 'OpenTranslator' });
      }
      // 0.91: хук сообщает, что игра действительно загрузилась (скрипты
      // исполняются, целевые классы/сцена найдены). В отличие от hello из
      // preload это нельзя получить до реальной инициализации игры.
      if (p === '/api/hook/ready' && req.method === 'POST') {
        const b = await readBody(req);
        const readyRaw = b.exe || b.gameExe || '';
        const readyExe = hookNormExe(readyRaw);
        if (!hookAuthFor(readyRaw, req, String((b.info && b.info.version) || b.version || '').slice(0, 40))) {
          if (readyExe) security.noteReject(readyExe, 'ready_without_token');
          return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
        }
        if (!readyExe) return sendJson(res, 400, { ok: false, error: 'нужен exe' });
        const rVer = String((b.info && b.info.version) || b.version || '').slice(0, 40);
        // 0.93 (SEC-06): запись версии через setHookVer (лимит 512) и
        // verified только по проверенному токену, а не по наличию заголовка.
        if (rVer) setHookVer(readyExe, rVer);
        const rInfo = (b.info && typeof b.info === 'object' && !Array.isArray(b.info)) ? b.info : {};
        if (!rInfo.engine && b.engine) rInfo.engine = String(b.engine).slice(0, 40);
        security.noteHook(readyExe, { version: rVer, verified: hookTokenOk(readyRaw, req), ready: true, readyInfo: rInfo });
        try { security.event({ kind: 'hook_ready', exe: readyExe, route: '/api/hook/ready', status: 200, msg: (rInfo.engine || '') + ':' + (rInfo.stage || '') }); } catch (e) { /* noop */ }
        console.log('[hook-ready]', readyExe, JSON.stringify(rInfo).slice(0, 300));
        return sendJson(res, 200, { ok: true, ready: true });
      }
      if (p === '/api/hook/hello' && req.method === 'POST') {
        const b = await readBody(req);
        // 0.90: версия хука из hello — строгая авторизация новых хуков (0.90
        // обязан слать токен+nonce) и диагностика устаревших хуков.
        const helloExe = hookNormExe(b.exe || b.gameExe || '');
        const helloVer = String((b.info && b.info.version) || b.version || '').slice(0, 40);
        // 0.91/T-SEC5: версию записываем ТОЛЬКО после проверки токена (и
        // только при совпавшем X-OT-Hook); F-1: verified — это проверенный
        // токен, а не наличие заголовка/own-origin.
        const helloTokenOk = hookTokenOk(b.exe || b.gameExe, req);
        if (!hookAuthFor(b.exe || b.gameExe, req, helloVer)) {
          return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
        }
        if (helloExe && helloVer && helloTokenOk) setHookVer(helloExe, helloVer);
        if (helloExe) {
          const hInfo = { version: helloVer };
          if (helloTokenOk) hInfo.verified = true;
          security.noteHook(helloExe, hInfo);
        }
        console.log('[hook-hello]', JSON.stringify(b.info || {}));
        if (b.exe) {
          // Реестр для ожидания batch-очереди (шаг «hello»): игра жива.
          batch.hello(b.exe);
          // 0.86: маркер ot_hook_ok.json пишем ТОЛЬКО рядом с существующим
          // .exe (абсолютный путь, файл на диске). Раньше bridge-эндпоинт
          // (открыт для Origin null / chrome-extension://) позволял создать
          // файл с произвольным JSON в любой доступной на запись папке.
          const exeStr = String(b.exe);
          let exeOk = false;
          if (path.isAbsolute(exeStr) && /\.exe$/i.test(exeStr)) {
            try { exeOk = fs.statSync(exeStr).isFile(); } catch (e) { exeOk = false; }
          }
          if (exeOk) {
            try {
              const gamedir = path.dirname(exeStr);
              let info = {};
              if (b.info && typeof b.info === 'object' && !Array.isArray(b.info)) {
                let s = '';
                try { s = JSON.stringify(b.info); } catch (e) { s = ''; }
                if (s && s.length <= 8000) info = b.info;
              }
              fs.writeFileSync(path.join(gamedir, 'ot_hook_ok.json'),
                JSON.stringify(Object.assign({}, info, { t: Date.now(), serverWritten: true }), null, 1), 'utf8');
            } catch (e) { /* папка может быть недоступна */ }
          }
        }
        return sendJson(res, 200, { ok: true });
      }
      // Документы перевода: импорт/экспорт JSON-словаря {оригинал: перевод}.
      // Открытый формат оригинала (ManualTransFile*.json в папке игры) —
      // миграция уже переведённых игр без взлома шифра TrsData.bin.
      //  (UI-кнопки документов):
      //   - exe ИЛИ gameExe (алиас из контракта UI-кнопок);
      //   - file ИЛИ как путь на диске (старый контракт), ИЛИ как base64 —
      //     браузерный file-input не умеет отдавать путь, шлёт содержимое.
      if (p === '/api/trs/import' && req.method === 'POST') {
        // Лимит тела — 32 МБ: документ перевода большой игры в base64
        // не влезал в дефолтные 4 МБ (readBody на переполнении рвёт сокет, и
        // клиент получал ECONNRESET вместо понятной ошибки).
        const b = await readBody(req, 32 * 1024 * 1024);
        const exe = b.gameExe || b.exe;
        if (!exe || !b.file) return sendJson(res, 400, { error: 'нужны exe и file' });
        if (needConfirm(res, b, { exe: exe, consequences: 'словарь будет влит в кэш переводов игры' })) return;
        let doc = null;
        // Путь — короткий (реальные пути < 4К; base64 документа длиннее).
        // existsSync на base64-строке просто вернёт false — без рисков.
        if (typeof b.file === 'string' && b.file.length < 4096 && fs.existsSync(b.file)) {
          try { doc = JSON.parse(fs.readFileSync(b.file, 'utf8')); }
          catch (e) { return sendJson(res, 400, { error: 'файл не читается: ' + e.message }); }
        } else {
          try { doc = JSON.parse(Buffer.from(String(b.file), 'base64').toString('utf8')); }
          catch (e) { return sendJson(res, 400, { error: 'файл не читается: ' + e.message }); }
        }
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return sendJson(res, 400, { error: 'документ — не словарь' });
        const from = b.from || resolveFromLang(exe);
        const to = b.to || config.get('toLang');
        // ОДНИМ putMany: trs.put() на каждую строку читал и перезаписывал весь
        // файл кэша — импорт 4000 строк занимал 25 с и вешал сервер (O(n^2) I/O).
        const items = [];
        for (const k of Object.keys(doc)) {
          if (!k) continue;
          const dst = doc[k];
          if (typeof dst === 'string' && dst) items.push({ src: k, dst: dst });
        }
        if (items.length) trs.putMany(exe, items, from, to);
        return sendJson(res, 200, { ok: true, imported: items.length });
      }
      if (p === '/api/trs/export' && req.method === 'GET') {
        const exe = u.searchParams.get('exe') || u.searchParams.get('gameExe');
        if (!exe) return sendJson(res, 400, { error: 'нужен exe' });
        const map = trs.get(exe);
        // null-прототип: ключ «__proto__» — обычное own-свойство словаря.
        const out = Object.create(null);
        for (const k of Object.keys(map)) {
          const e = map[k];
          out[k] = (e && e.dst != null) ? e.dst : '';
        }
        return sendJson(res, 200, out);
      }
      // --- Редактор trs-словаря ---
      // GET /api/trs/list?gameExe=&q= — записи кэша игры для UI-редактора.
      // q — поиск подстрокой в оригинале ИЛИ в переводе (аналог фильтра
      // «Noun/Translation» у оригинала). Лимит 500 записей на ответ.
      if (p === '/api/trs/list' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe');
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        const q = (u.searchParams.get('q') || '').trim().toLowerCase();
        const map = trs.get(exe);
        const out = [];
        for (const k of Object.keys(map)) {
          const e = map[k];
          if (q && String(k).toLowerCase().indexOf(q) < 0 && String((e && e.dst) || '').toLowerCase().indexOf(q) < 0) continue;
          out.push({ text: k, dst: (e && e.dst) || '', from: (e && e.from) || '', to: (e && e.to) || '', t: (e && e.t) || 0 });
          if (out.length >= 500) break;
        }
        return sendJson(res, 200, { total: Object.keys(map).length, shown: out.length, entries: out });
      }
      // POST /api/trs/set {gameExe, text, dst} — правка перевода строки.
      if (p === '/api/trs/set' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe;
        if (!exe || !b.text) return sendJson(res, 400, { error: 'нужны gameExe и text' });
        const ok = trs.update(exe, String(b.text), b.dst);
        return sendJson(res, 200, { ok: ok });
      }
      // POST /api/trs/clear {gameExe} — «восстановить оригинал» (аналог
      // restoreOriTrsN): кэш игры удаляется, хуки переведут строки заново.
      if (p === '/api/trs/clear' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe;
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        return sendJson(res, 200, { ok: trs.clear(exe) });
      }
      // POST /api/game/export-text {id|gameExe, withTranslations?, cap?} —
      // «экспорт текста для внешнего перевода» (аналог exportManualTransFile):
      // экстрактор движка собирает строки диалогов → JSON-пары {оригинал: ""}
      // (или с текущим переводом кэша). Копия пишется в data/exports/,
      // документ возвращается клиенту для скачивания.
      if (p === '/api/game/export-text' && req.method === 'POST') {
        const b = await readBody(req);
        let exe = String(b.gameExe || b.exe || '');
        if (!exe && b.id) {
          const g = library.get(String(b.id));
          if (!g) return sendJson(res, 404, { error: 'игра не найдена' });
          exe = g.exe;
        }
        if (!exe) return sendJson(res, 400, { error: 'нужен exe или id' });
        const gameDir = path.dirname(exe);
        const eng = batchExports.detectEngine(exe);
        const cap = Math.max(100, Math.min(200000, parseInt(b.cap, 10) || 20000));
        let lines = [];
        const seen = new Set();
        if (eng === 'mv') lines = batchExports.extractMvStrings(gameDir, cap);
        else if (eng === 'renpy') lines = batchExports.extractRenpyStrings(gameDir, cap);
        else if (eng === 'rgss') lines = batchExports.extractRgssStrings(gameDir, cap);
        else if (eng === 'krkr') {
          for (const f of scn.findKsFiles(path.join(gameDir, 'data'), 300)) {
            if (lines.length >= cap) break;
            try {
              const dec = scn.decodeKs(fs.readFileSync(f));
              for (const ln of dec.text.split(/\r?\n/)) {
                if (!scn.isDialogueLine(ln)) continue;
                for (const c of scn.splitInline(ln)) {
                  if (!c || c.charAt(0) === '[') continue;
                  const t = c.trim();
                  if (t.length < 2 || !/[぀-ヿ㐀-䶿一-鿿豈-﫿]/.test(t)) continue;
                  if (/[Ѐ-ӿ]/.test(t) || seen.has(t)) continue;
                  seen.add(t); lines.push(t);
                  if (lines.length >= cap) break;
                }
              }
            } catch (e) { /* битый файл — пропускаем */ }
          }
          // Архивные игры (сценарии внутри data.xp3) — читаем из архива.
          if (!lines.length) {
            const xpPath = path.join(gameDir, 'data.xp3');
            if (fs.existsSync(xpPath)) {
              try {
                const { openXp3 } = require('./xp3');
                const arc = openXp3(fs.readFileSync(xpPath));
                for (const n of arc.names().filter(x => /^scenario\/.+\.ks$/i.test(x))) {
                  if (lines.length >= cap) break;
                  try {
                    const dec = scn.decodeKs(arc.read(n));
                    for (const ln of dec.text.split(/\r?\n/)) {
                      if (!scn.isDialogueLine(ln)) continue;
                      for (const c of scn.splitInline(ln)) {
                        if (!c || c.charAt(0) === '[') continue;
                        const t = c.trim();
                        if (t.length < 2 || !/[぀-ヿ㐀-䶿一-鿿]/.test(t)) continue;
                        if (/[Ѐ-ӿ]/.test(t) || seen.has(t)) continue;
                        seen.add(t); lines.push(t);
                        if (lines.length >= cap) break;
                      }
                    }
                  } catch (e) { /* битая запись */ }
                }
              } catch (e) { /* xp3 не читается */ }
            }
          }
        }
        else if (eng === 'wolf') {
          // Wolf RPG: архивы Data/*.wolf / data-wolf → текстовые записи .dat.
          try {
            const wolfLib = require('./wolf');
            const info = wolfLib.detectWolf(exe);
            if (info) {
              const targets = [];
              if (info.layout === 'data-wolf' && info.dataWolf) targets.push(info.dataWolf);
              else {
                const basic = info.archives.find(a => /BasicData/i.test(a));
                for (const rel of (basic ? [basic] : info.archives)) targets.push(path.join(info.gameRoot, rel));
              }
              for (const arch of targets) {
                if (lines.length >= cap) break;
                let map = null;
                try { map = wolfLib.readWolfArchive(arch); } catch (e) { map = null; }
                if (!map) continue;
                // readWolfArchive отдаёт Map (имя -> Buffer).
                for (const [name, buf] of map.entries()) {
                  if (lines.length >= cap) break;
                  if (!/\.dat$/i.test(name)) continue;
                  if (!buf || !wolfLib.wolfIsDat || !wolfLib.wolfIsDat(buf)) continue;
                  for (const rec of wolfLib.wolfScanTextRecords(buf)) {
                    const t = String(rec.text || '').trim();
                    if (t.length < 2 || !/[぀-ヿ㐀-䶿一-鿿]/.test(t)) continue;
                    if (seen.has(t)) continue;
                    seen.add(t); lines.push(t);
                  }
                }
              }
            }
          } catch (e) { /* Wolf не читается */ }
        }
        // Запасной путь для движков без экстрактора (Tyrano/NW-игры и прочее):
        // .ks-сценарии где угодно в папке игры + www/data/*.json.
        if (!lines.length && eng !== 'renpy' && eng !== 'mv' && eng !== 'rgss' && eng !== 'krkr' && eng !== 'wolf') {
          for (const f of scn.findKsFiles(gameDir, 300)) {
            if (lines.length >= cap) break;
            try {
              const dec = scn.decodeKs(fs.readFileSync(f));
              for (const ln of dec.text.split(/\r?\n/)) {
                if (!scn.isDialogueLine(ln)) continue;
                for (const c of scn.splitInline(ln)) {
                  if (!c || c.charAt(0) === '[') continue;
                  const t = c.trim();
                  if (t.length < 2 || !/[぀-ヿ㐀-䶿一-鿿]/.test(t)) continue;
                  if (/[Ѐ-ӿ]/.test(t) || seen.has(t)) continue;
                  seen.add(t); lines.push(t);
                  if (lines.length >= cap) break;
                }
              }
            } catch (e) { /* битый файл */ }
          }
          if (!lines.length) {
            try { lines = batchExports.extractMvStrings(gameDir, cap); } catch (e) { /* нет www/data */ }
          }
        }
        // 0.92: полный сбор текста всей игры (textharvest) — ко всему, что
        // нашли старые экстракторы, добавляем БД/карты/события/меню/скрипты,
        // чтобы экспорт и прогрев охватывали квесты/навыки/статус/сохранения.
        try {
          const hv = textharvest.harvestText(exe, { engine: eng, maxStrings: Math.min(120000, Math.max(cap, 1000)) });
          if (hv && hv.ok && Array.isArray(hv.strings)) {
            for (const raw of hv.strings) {
              const t = String(raw == null ? '' : raw);
              if (!t || seen.has(t)) continue;
              seen.add(t); lines.push(t);
              if (lines.length >= cap) break;
            }
          }
        } catch (eHv) { /* фолбэк старых экстракторов */ }
        const cacheMap = trs.get(exe) || {};
        // null-прототип: ключ «__proto__» из текста игры становится обычным
        // own-свойством словаря, а не меняет прототип объекта.
        const doc = Object.create(null);
        for (const t of lines) {
          const e = ownProp(cacheMap, t) ? cacheMap[t] : null;
          doc[t] = (b.withTranslations && e && e.dst != null) ? e.dst : '';
        }
        const gname = ((library.list().find(g => g.exe === exe) || {}).name) || path.basename(path.dirname(exe)) || 'game';
        const slug = String(gname).replace(/[^\w.-]+/g, '_').slice(0, 60) || 'game';
        const dir = dataSubDir('exports');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, slug + '_' + Date.now() + '.json');
        fs.writeFileSync(file, JSON.stringify(doc, null, 1), 'utf8');
        return sendJson(res, 200, {
          ok: true, engine: eng || 'other', count: lines.length,
          doc: doc, file: file,
          note: lines.length ? '' : 'для движка «' + (eng || 'other') + '» нет экстрактора строк (есть: renpy, mv, rgss, krkr, wolf) — текст соберётся по ходу реплик'
        });
      }
      // --- Глоссарий терминов ---
      // GET — термины игры: { global, game, merged }. Без gameExe — только global.
      if (p === '/api/glossary' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        const global = glossary.getOwn('');
        const game = exe ? glossary.getOwn(exe) : {};
        return sendJson(res, 200, { global: global, game: game, merged: glossary.get(exe) });
      }
      // POST — добавить/изменить термин: { gameExe?, term, replacement }.
      // Без gameExe — глобальный термин (действует на все игры).
      if (p === '/api/glossary' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        const term = String(b.term == null ? '' : b.term).trim();
        if (!term) return sendJson(res, 400, { error: 'нужен term' });
        // 0.91 (B11): term триммится; пустой replacement — явная ошибка 400,
        // а не тихое создание термина с пустой заменой (удаление — /remove).
        if (b.replacement == null || !String(b.replacement).trim()) {
          return sendJson(res, 400, { error: 'нужна непустая замена replacement (для удаления — /api/glossary/remove)' });
        }
        glossary.set(exe, term, String(b.replacement));
        return sendJson(res, 200, { ok: true });
      }
      // Удалить термин: { gameExe?, term }.
      if (p === '/api/glossary/remove' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        const ok = glossary.remove(exe, b.term);
        return sendJson(res, 200, { ok: ok });
      }
      // Пакетная замена в кэше игры (аналог nounOverrideBatchReplace*:
      // «пакетная замена в результатах фильтра (перевод)»). Ищем find в
      // сохранённых переводах (dst) и заменяем на replace. Возвращаем
      // число изменённых записей.
      if (p === '/api/glossary/batch' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe;
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        const find = String(b.find == null ? '' : b.find);
        if (!find) return sendJson(res, 400, { error: 'поисковый запрос не может быть пустым' });
        const replace = String(b.replace == null ? '' : b.replace);
        const map = trs.get(exe);
        let changed = 0;
        for (const k of Object.keys(map)) {
          const e = map[k];
          if (e && typeof e.dst === 'string' && e.dst.indexOf(find) >= 0) {
            e.dst = e.dst.split(find).join(replace);
            e.t = Date.now();
            changed++;
          }
        }
        if (changed) {
          // Атомарно (tmp + rename), как TrsCache: прямой writeFileSync мог
          // оставить полузаписанный data/trs/<hash>.json при сбое/краше.
          writeJsonAtomic(trs.fileFor(exe), JSON.stringify(map, null, 1));
          // 0.87-фикс (аудит): в буфере могли остаться отложенные items с
          // прежним dst — их сброс перезаписал бы замену (см. trsBufFlush).
          const bf = trsBuf.get(exe);
          if (bf && Array.isArray(bf.items) && bf.items.length) {
            bf.items = bf.items.filter(it => !(it && it.src && map[it.src] && String(it.dst) !== String(map[it.src].dst)));
          }
        }
        return sendJson(res, 200, { ok: true, changed: changed });
      }
      // : экспорт/импорт глоссария (JSON). scope: без gameExe — глобальный
      // словарь, с gameExe — словарь игры. Импорт мержит термины в scope.
      if (p === '/api/glossary/export' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        return sendJson(res, 200, glossary.exportDoc(exe));
      }
      if (p === '/api/glossary/import' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        const data = (b.data && typeof b.data === 'object') ? b.data : (b.terms && typeof b.terms === 'object' ? b : null);
        if (!data) return sendJson(res, 400, { ok: false, error: 'нет terms' });
        if (needConfirm(res, b, { consequences: 'термины будут добавлены в глоссарий (глобальный или игры)' })) return;
        const r = glossary.importDoc(exe, data);
        if (!r.ok) return sendJson(res, 400, r);
        return sendJson(res, 200, Object.assign({ global: glossary.getOwn(''), game: exe ? glossary.getOwn(exe) : {} }, r));
      }
      // --- Коллекции ( / 6e, аналог coll оригинала: collTypes,
      // collReplaceDetails, collReplaceAnalysis) ---
      // Хранилище: data/collections/<slug>.json. Типы: 'trs' — словарь пар
      // «оригинал→перевод» (entries: src/dst/tag), 'replace' — правила
      // замены по dst кэша (rules: find/replace/regex/flags/note).
      // GET /api/collections — сводки списка (без массивов).
      if (p === '/api/collections' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, collections: collections.list() });
      }
      // POST /api/collections — создать/обновить. Тело: {id?, name, desc?,
      // type, entries|rules|text?}. Без id — создание (id = slug из name);
      // id существующей коллекции — обновление.
      if (p === '/api/collections' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const doc = collections.upsert(b);
          return sendJson(res, 200, { ok: true, id: doc.id, collection: doc, text: collectionsLib.serializeText(doc) });
        } catch (e) {
          return sendJson(res, 400, { error: String(e && e.message || e) });
        }
      }
      // POST /api/collections/import — импорт коллекции из JSON: {file}
      // (base64 или путь на диске, как /api/trs/import), {collection: doc}
      // или сам документ коллекции {name, type, entries|rules|text}.
      if (p === '/api/collections/import' && req.method === 'POST') {
        // Лимит тела 16 МБ: коллекция из файла в base64 может не влезать в
        // дефолтные 4 МБ (readBody на переполнении рвёт сокет → ECONNRESET).
        const b = await readBody(req, 16 * 1024 * 1024);
        try {
          let doc = null;
          if (b && b.collection && typeof b.collection === 'object') doc = b.collection;
          else if (b && b.file) {
            if (typeof b.file === 'string' && b.file.length < 4096 && fs.existsSync(b.file)) {
              doc = JSON.parse(fs.readFileSync(b.file, 'utf8'));
            } else {
              doc = JSON.parse(Buffer.from(String(b.file), 'base64').toString('utf8'));
            }
          } else if (b && typeof b === 'object' && !Array.isArray(b) && (b.name || b.type || b.entries || b.rules || b.text)) {
            doc = b;
          }
          if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return sendJson(res, 400, { error: 'файл коллекции — не JSON-объект' });
          const saved = collections.upsert(doc);
          return sendJson(res, 200, { ok: true, id: saved.id, collection: saved, text: collectionsLib.serializeText(saved) });
        } catch (e) {
          return sendJson(res, 400, { error: 'импорт не удался: ' + String(e && e.message || e) });
        }
      }
      // GET /api/collections/export?id= — выгрузить коллекцию JSON-файлом.
      if (p === '/api/collections/export' && req.method === 'GET') {
        const id = u.searchParams.get('id') || '';
        if (!id) return sendJson(res, 400, { error: 'нужен id' });
        const doc = collections.get(id);
        if (!doc) return sendJson(res, 404, { error: 'коллекция не найдена' });
        return sendJson(res, 200, doc);
      }
      // POST /api/collections/apply {id, gameExe} — применить к trs-кэшу
      // игры: trs — merge пар (существующие правятся как ручные, новые
      // добавляются), replace — замены по dst. Возвращает {applied, changed}.
      if (p === '/api/collections/apply' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe;
        const id = String(b.id || '');
        if (!id || !exe) return sendJson(res, 400, { error: 'нужны id и gameExe' });
        const doc = collections.get(id);
        if (!doc) return sendJson(res, 404, { error: 'коллекция не найдена: ' + id });
        if (needConfirm(res, b, { id: doc.id, type: doc.type, consequences: 'правила коллекции будут применены к кэшу переводов игры' })) return;
        try {
          const r = collectionsLib.applyCollection(doc, trs, exe, {
            // from — per-game override (record.fromLang), иначе настройка
            from: b.from || resolveFromLang(exe),
            to: b.to || config.get('toLang')
          });
          return sendJson(res, 200, {
            ok: true, id: doc.id, type: doc.type,
            applied: r.applied, changed: r.changed, added: r.added,
            total: Object.keys(trs.get(exe)).length
          });
        } catch (e) {
          return sendJson(res, 400, { error: String(e && e.message || e) });
        }
      }
      // POST /api/collections/analyze {id, gameExe} — dry-run (аналог
      // collReplaceAnalysis): сколько строк кэша затронет коллекция.
      if (p === '/api/collections/analyze' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe;
        const id = String(b.id || '');
        if (!id || !exe) return sendJson(res, 400, { error: 'нужны id и gameExe' });
        const doc = collections.get(id);
        if (!doc) return sendJson(res, 404, { error: 'коллекция не найдена: ' + id });
        const r = collectionsLib.analyzeCollection(doc, trs.get(exe));
        return sendJson(res, 200, {
          ok: true, id: doc.id, type: doc.type,
          total: r.total, affected: r.affected, changes: r.changes, added: r.added, preview: r.preview
        });
      }
      // GET /api/collections/:id — полная коллекция + текст для редактора;
      // DELETE /api/collections/:id — удалить файл коллекции.
      if (p.startsWith('/api/collections/') && (req.method === 'GET' || req.method === 'DELETE')) {
        let id = p.slice('/api/collections/'.length);
        try { id = decodeURIComponent(id); } catch (e) { return sendJson(res, 400, { error: 'битый id' }); }
        if (!id || id.indexOf('/') >= 0 || !collectionsLib.validId(id)) return sendJson(res, 404, { error: 'коллекция не найдена' });
        if (req.method === 'GET') {
          const doc = collections.get(id);
          if (!doc) return sendJson(res, 404, { error: 'коллекция не найдена' });
          return sendJson(res, 200, { ok: true, id: doc.id, collection: doc, text: collectionsLib.serializeText(doc) });
        }
        const ok = collections.remove(id);
        if (!ok) return sendJson(res, 404, { error: 'коллекция не найдена' });
        return sendJson(res, 200, { ok: true, id: id });
      }
      // Проверка движка из настроек (кнопка «Проверить» в UI).
      if (p === '/api/engines/test' && req.method === 'GET') {
        const eng = u.searchParams.get('engine') || config.get('engine');
        const from = config.get('fromLang'), to = config.get('toLang');
        const t0 = Date.now();
        try {
          const out = await engines.translate('Это проверка перевода. Сегодня хорошая погода.', from, to, eng, config.get('engines'), { fetch: fetchImpl });
          return sendJson(res, 200, { ok: true, engine: eng, sample: out, ms: Date.now() - t0 });
        } catch (e) {
          return sendJson(res, 200, { ok: false, engine: eng, error: String(e && e.message || e), ms: Date.now() - t0 });
        }
      }
      // --- Читы ---
      // Каталог пресетов — для UI-карточки «Читы».
      if (p === '/api/cheats/presets' && req.method === 'GET') {
        return sendJson(res, 200, { presets: cheatsLib.PRESETS });
      }
      // Применить чит: { gameExe, preset } или { gameExe, commands: [...] }.
      // Пишем data/cheats/<sha1(exe)>.json; хук игры подхватит файл (boot +
      // перепроверка раз в 2 с) и исполнит команды через свой движковый шов.
      if (p === '/api/cheats/apply' && req.method === 'POST') {
        const b = await readBody(req, 512 * 1024, { strict: true });
        const exe = b.gameExe || b.exe;
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        let doc = null;
        if (b.preset) {
          const pr = cheatsLib.findPreset(b.preset);
          if (!pr) return sendJson(res, 400, { error: 'неизвестный пресет: ' + b.preset });
          // : пресет чужого движка не применяем (команды не того языка
          // исполнялись в игре с ошибкой, а UI рапортовал успех).
          const gEng = cheatEngineOf(String(exe));
          if (gEng && pr.engine && pr.engine !== gEng && !(pr.engine === 'mv' && (gEng === 'mv' || gEng === 'mz'))) {
            return sendJson(res, 400, { error: 'пресет для движка ' + pr.engine + ' не подходит игре (' + gEng + ')' });
          }
          doc = { preset: pr.id, engine: pr.engine, commands: pr.commands.slice(), t: Date.now() };
        } else if (Array.isArray(b.commands) && b.commands.length) {
          // 0.87/аудит F-05: лимиты как у пресетов — 200 команд × 2000 симв.
          if (b.commands.length > 200) return sendJson(res, 400, { error: 'не больше 200 команд' });
          const cmds = b.commands.map(x => String(x == null ? '' : x));
          if (cmds.some(c => c.length > 2000)) return sendJson(res, 400, { error: 'команда длиннее 2000 символов' });
          doc = { preset: '', engine: b.engine || 'custom', commands: cmds, t: Date.now() };
        } else {
          return sendJson(res, 400, { error: 'нужен preset или список commands' });
        }
        if (needConfirm(res, b, { commands: doc.commands.slice(0, 20), count: doc.commands.length, consequences: 'команды будут записаны в файл читов игры и выполнены хуком' })) return;
        const preSnap = await savePreSnapshot(exe, 'pre-cheats-apply');
        cheats.put(exe, doc);
        return sendJson(res, 200, { ok: true, file: cheats.fileFor(exe), commands: doc.commands, snapshot: preSnap });
      }
      // Снять читы с игры (удаляем файл — хук перестанет применять).
      if (p === '/api/cheats/clear' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe;
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        if (needConfirm(res, b, { gameExe: exe, consequences: 'файл читов игры будет удалён, активные читы перестанут применяться' })) return;
        return sendJson(res, 200, { ok: true, cleared: cheats.clear(exe) });
      }
      // Активные читы игры (для UI): null, если файла нет.
      if (p === '/api/cheats/active' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        return sendJson(res, 200, { active: exe ? cheats.get(exe) : null });
      }
      // --- : пользовательские пресеты читов (data/cheats/presets.json) ---
      // GET /api/cheat/presets?gameExe= — список с флагом compatible
      // (для gameExe проверяется движок игры; без gameExe compatible=true).
      if (p === '/api/cheat/presets' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        const gEng = exe ? cheatEngineOf(exe) : '';
        const presets = cheatPresets.list().map(pr => Object.assign({}, pr, {
          compatible: exe ? cheatPresetsLib.compatEngine(pr.engine, gEng) : true
        }));
        return sendJson(res, 200, { ok: true, presets: presets, engine: gEng });
      }
      // POST /api/cheat/presets — создать/обновить (id — обновление).
      if (p === '/api/cheat/presets' && req.method === 'POST') {
        const b = await readBody(req, 512 * 1024, { strict: true });
        try {
          const preset = cheatPresets.upsert(b);
          return sendJson(res, 200, { ok: true, preset: preset });
        } catch (e) {
          return sendJson(res, 400, { ok: false, error: String(e && e.message || e) });
        }
      }
      if (p === '/api/cheat/presets/delete' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.id) return sendJson(res, 400, { ok: false, error: 'нужен id' });
        return sendJson(res, 200, { ok: true, deleted: cheatPresets.remove(String(b.id)) });
      }
      // 0.86: копия пресета (новый id, имя «(копия)», включена).
      if (p === '/api/cheat/presets/copy' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.id) return sendJson(res, 400, { ok: false, error: 'нужен id' });
        try {
          const preset = cheatPresets.copy(String(b.id), b.name);
          return sendJson(res, 200, { ok: true, preset: preset, presets: cheatPresets.list() });
        } catch (e) { return sendJson(res, 400, { ok: false, error: String(e && e.message || e) }); }
      }
      if (p === '/api/cheat/presets/export' && req.method === 'GET') {
        return sendJson(res, 200, cheatPresets.exportDoc());
      }
      if (p === '/api/cheat/presets/import' && req.method === 'POST') {
        const b = await readBody(req, 4 * 1024 * 1024, { strict: true });
        const data = (b.data && typeof b.data === 'object') ? b.data : (b.presets ? { presets: b.presets } : null);
        if (!data) return sendJson(res, 400, { ok: false, error: 'нет presets' });
        if (needConfirm(res, b, { consequences: 'импорт добавит пресеты (выключенными, source=import)' })) return;
        const r = cheatPresets.importDoc(data);
        if (!r.ok) return sendJson(res, 400, r);
        return sendJson(res, 200, Object.assign({ presets: cheatPresets.list() }, r));
      }
      // Применить пользовательский пресет: проверка движка/привязки к игре
      // до записи файла читов (data/cheats/<sha1>.json).
      // 0.86: dryRun:true — только показать пользователю название, описание,
      // движок, привязку и список команд (ничего не пишется и не выполняется).
      if (p === '/api/cheat/presets/apply' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe || !b.id) return sendJson(res, 400, { ok: false, error: 'нужен gameExe и id' });
        const pr = cheatPresets.get(String(b.id));
        if (!pr) return sendJson(res, 404, { ok: false, error: 'пресет не найден' });
        const gEng = cheatEngineOf(String(exe));
        const compat = cheatPresetsLib.compatEngine(pr.engine, gEng);
        const boundToGame = !pr.gameExe || cheatPresetsLib.normExe(pr.gameExe) === cheatPresetsLib.normExe(exe);
        // 0.87-фикс (аудит): декларативный пресет (kind:'actions', actions:[{act,args}])
        // раньше применялся с пустыми commands — действия молча терялись.
        // Собираем команды из действий через actCode движка (только разрешённые act).
        let applyCmds = pr.commands.slice();
        if (!applyCmds.length && Array.isArray(pr.actions) && pr.actions.length) {
          const cl = cheatLibFor(pr.engine);
          if (!cl || typeof cl.actCode !== 'function' || !Array.isArray(cl.ACTS)) {
            return sendJson(res, 400, { ok: false, error: 'декларативные действия не поддерживаются движком ' + pr.engine });
          }
          const built = [];
          for (const a of pr.actions) {
            const act = String((a && a.act) || '');
            if (cl.ACTS.indexOf(act) < 0) {
              return sendJson(res, 400, { ok: false, error: 'действие пресета не поддержано движком: ' + act });
            }
            let code = null;
            try { code = cl.actCode(act, (a && a.args) || {}); } catch (e) { code = null; }
            if (typeof code !== 'string' || !code.trim()) {
              return sendJson(res, 400, { ok: false, error: 'не удалось собрать команду для действия: ' + act });
            }
            built.push(code);
          }
          applyCmds = built;
        }
        const presetPlan = { id: pr.id, commands: applyCmds, engine: pr.engine };
        if (b.dryRun === true) {
          const pt = issuePlan('preset.apply', exe, presetPlan);
          return sendJson(res, 200, {
            ok: true, dryRun: true, id: pr.id, name: pr.name, desc: pr.desc || '', engine: pr.engine,
            category: pr.category || '', commands: applyCmds, compatible: compat,
            game: gEng || '', bound: boundToGame, gameExe: pr.gameExe || '',
            enabled: !!pr.enabled, source: pr.source || 'user',
            planId: pt && pt.planId, expiresAt: pt && pt.expiresAt
          });
        }
        if (!pr.enabled) return sendJson(res, 400, { ok: false, error: 'пресет отключён' });
        if (!compat) {
          return sendJson(res, 400, { ok: false, error: 'пресет для движка ' + pr.engine + ' не подходит игре (' + (gEng || 'неизвестный движок') + ')' });
        }
        if (!boundToGame) {
          return sendJson(res, 400, { ok: false, error: 'пресет привязан к другой игре' });
        }
        if (needConfirm(res, b, { preset: pr.name, commands: applyCmds.slice(0, 20), count: applyCmds.length, consequences: 'пресет будет записан в файл читов и применён хуком игры' })) return;
        // 0.91/T-SEC1: план расходуется ТОЛЬКО после confirm (иначе 400
        // confirm_required сжигал planId, и повтор с confirm получал stale_plan).
        const pc = checkPlan(b, 'preset.apply', exe, presetPlan);
        if (!pc.ok) return sendJson(res, 409, { ok: false, status: pc.status, error: pc.error });
        const preSnap = await savePreSnapshot(exe, 'pre-preset-apply');
        const doc = { preset: 'user:' + pr.id, engine: pr.engine, commands: applyCmds, t: Date.now() };
        cheats.put(exe, doc);
        return sendJson(res, 200, { ok: true, file: cheats.fileFor(exe), commands: doc.commands, snapshot: preSnap });
      }
      // --- Читы живой игры: аналог MCenter (по скриншотам MTool) ---
      // GET /api/cheat/live — какие игры сейчас запущены (хук опрашивает очередь).
      if (p === '/api/cheat/live' && req.method === 'GET') {
        const now = Date.now();
        const games = [];
        let live = [];
        try { live = cheatLive ? cheatLive.list(now) : []; } catch (e) { live = []; }
        const all = library.list();
        for (const it of live) {
          const k = String(it.exe || '').toLowerCase();
          const g = all.find(x => String(x.exe || '').toLowerCase() === k) || null;
          games.push({ exe: it.exe, name: g ? g.name : path.basename(path.dirname(it.exe)), engine: cheatEngineOf(it.exe), lastSeen: now - (it.lastSeen || now) });
        }
        return sendJson(res, 200, { ok: true, games });
      }
      // GET /api/cheat/state?gameExe=... — снимок живой игры (items/switches/vars/actors/map...).
      if (p === '/api/cheat/state' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        const r = await liveSnapshotFor(exe);
        return sendJson(res, 200, r.ok ? { ok: true, engine: r.engine, snapshot: r.snapshot } : { ok: false, error: r.error });
      }
      // POST /api/cheat/act {gameExe, act, ...args} — действие в живой игре.
      // 0.86: единый статус ответа (status): ok | unsupported | invalid_input |
      // game_not_connected | timeout | execution_error. Поле ok сохранено для
      // старого UI. Неподдерживаемое действие НЕ ставится в очередь хука.
      function cheatArgError(act, b) {
        const needId = ['switch.set', 'var.set', 'var.json', 'item.set', 'item.gain', 'actor.set', 'actor.party',
          'map.tpEvent', 'map.eventStart', 'map.eventSelfSwitch', 'map.eventErase', 'map.eventMove', 'common.run',
          'skill.learn', 'skill.forget', 'state.add', 'state.remove', 'equip.set', 'actor.recover'];
        if (needId.indexOf(act) >= 0) {
          const n = Math.floor(Number(b.id));
          if (!isFinite(n) || n <= 0) return 'нужен положительный id (получено: ' + String(b.id) + ')';
        }
        const posInt = (v) => v !== undefined && v !== null && v !== '' && typeof v !== 'boolean' && Number.isInteger(Number(v)) && Number(v) > 0;
        const nonNegInt = (v) => v !== undefined && v !== null && v !== '' && typeof v !== 'boolean' && Number.isInteger(Number(v)) && Number(v) >= 0;
        if (act === 'skill.learn' || act === 'skill.forget') {
          if (!posInt(b.skillId)) return 'нужен положительный skillId';
        }
        if (act === 'state.add' || act === 'state.remove') {
          if (!posInt(b.stateId)) return 'нужен положительный stateId';
          if (b.turns !== undefined && b.turns !== null && b.turns !== '' && !(nonNegInt(b.turns))) return 'turns: нужно целое ≥ 0';
        }
        if (act === 'equip.set') {
          if (!nonNegInt(b.slot)) return 'нужен слот экипировки (slot ≥ 0)';
          if (!nonNegInt(b.equipId)) return 'нужен equipId (0 = снять)';
          const k = String(b.kind == null ? '' : b.kind).toLowerCase();
          if (k && k !== 'weapon' && k !== 'armor') return 'kind должен быть weapon, armor или пустым';
        }
        // 0.86: числовой аргумент — не null/''/boolean: Number(null)===0 и
        // Number(true)===1 проходили isFinite и map.tp с x:null уводил игрока
        // в (0,0) вместо invalid_input (найдено живым прогоном 0.86, RGSS).
        const numArg = (v) => v !== undefined && v !== null && v !== '' && typeof v !== 'boolean' && isFinite(Number(v));
        // 0.87/аудит F-05: полные проверки аргументов (раньше часть значений
        // молча искажалась: item.gain без n → 0, actor.set level:null → 1,
        // switch.set v:'false' → true, var.set — объект/строка 50 КБ).
        if (act === 'switch.set') {
          const sv = b.v;
          const okv = (typeof sv === 'boolean') || sv === 0 || sv === 1 || sv === '0' || sv === '1' || sv === 'true' || sv === 'false';
          if (!okv) return 'переключатель: v должно быть true/false (0/1)';
        }
        if (act === 'var.set') {
          const vv = b.v;
          if (vv !== undefined && vv !== null && typeof vv === 'object') return 'переменная: значение — только число, строка или true/false';
          if (typeof vv === 'string' && vv.length > 4000) return 'переменная: строка длиннее 4000 символов';
        }
        if (act === 'var.json') {
          if (typeof b.v !== 'string') return 'var.json: v должен быть JSON-строкой';
          const vj = varjsonLib.validateJsonText(b.v);
          if (!vj || !vj.ok) {
            const e0 = vj && vj.errors && vj.errors[0];
            return 'var.json: ' + (e0 ? (e0.path + ': ' + e0.message) : 'некорректный JSON');
          }
        }
        if (act === 'gold.set') {
          if (!numArg(b.v) || Number(b.v) < 0) return 'золото: нужно число ≥ 0';
          if (Number(b.v) > 1e9) return 'золото: максимум 1000000000';
        }
        if (act === 'item.set') {
          if (!numArg(b.n) || Number(b.n) < 0) return 'количество: нужно число ≥ 0';
          if (Number(b.n) > 9999) return 'количество: максимум 9999';
        }
        if (act === 'item.gain') {
          if (!numArg(b.n) || Number(b.n) === 0) return 'item.gain: нужно ненулевое число n';
          if (Math.abs(Number(b.n)) > 9999) return 'item.gain: |n| максимум 9999';
        }
        if (act === 'map.tp') {
          if (!numArg(b.x) || !numArg(b.y)) return 'нужны числовые координаты x и y';
          if (b.mapId !== undefined && b.mapId !== null && b.mapId !== '') {
            if (!numArg(b.mapId) || !Number.isInteger(Number(b.mapId)) || Number(b.mapId) < 1 || Number(b.mapId) > 9999) return 'mapId: целое 1..9999';
          }
        }
        if (act === 'map.eventSelfSwitch') {
          const ch = String(b.ch == null ? '' : b.ch).toUpperCase();
          if (['A', 'B', 'C', 'D'].indexOf(ch) < 0) return 'канал self-switch: A..D';
        }
        if (act === 'actor.set') {
          const fields = ['name', 'nickname', 'desc', 'profile', 'classId', 'level', 'exp', 'hp', 'mp', 'tp'];
          const f = String(b.field == null ? '' : b.field);
          if (fields.indexOf(f) < 0) return 'actor.set: неизвестное поле "' + f + '"';
          if (f === 'level') {
            if (!numArg(b.v) || !Number.isInteger(Number(b.v)) || Number(b.v) < 1 || Number(b.v) > 9999) return 'уровень: целое 1..9999';
          } else if (f === 'exp') {
            if (!numArg(b.v) || Number(b.v) < 0 || Number(b.v) > 1e12) return 'опыт: число ≥ 0';
          } else if (f === 'classId') {
            if (!numArg(b.v) || !Number.isInteger(Number(b.v)) || Number(b.v) < 1 || Number(b.v) > 9999) return 'classId: целое 1..9999';
          } else if (f === 'hp' || f === 'mp' || f === 'tp') {
            if (!numArg(b.v) || Number(b.v) < 0 || Number(b.v) > 1e7) return f + ': число ≥ 0';
          } else {
            if (b.v === undefined || b.v === null || typeof b.v === 'object') return f + ': нужна строка';
            if (String(b.v).length > 400) return f + ': строка длиннее 400 символов';
          }
        }
        return '';
      }
      if (p === '/api/cheat/act' && req.method === 'POST') {
        const b = await readBody(req, 256 * 1024, { strict: true });
        const exe = b.gameExe || b.exe || '';
        if (!exe) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен gameExe' });
        const act = String(b.act == null ? '' : b.act).trim();
        if (!act) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен act' });
        const eng = cheatEngineOf(exe);
        const cl = cheatLibFor(eng);
        if (!cl) return sendJson(res, 200, { ok: false, status: 'unsupported', act: act, error: 'читы для движка не поддерживаются: ' + (eng || 'неизвестный') });
        const histAdd = (okFlag, statusStr, resultVal, errStr) => {
          if (!cheathistLib.isMutatingAct(act)) return;
          try {
            const args = Object.assign({}, b); delete args.gameExe; delete args.exe; delete args.act;
            cheathist.add(exe, { act: act, args: args, ok: okFlag, status: statusStr, result: okFlag ? resultVal : undefined, error: okFlag ? '' : (errStr || '') });
          } catch (e) { /* история не должна ломать действие */ }
        };
        // 0.86: неподдерживаемое действие — честный статус и никакой
        // фиктивной команды в очередь хука (ни ok, ни «выполнено» в UI).
        const stt = (typeof cl.actStatus === 'function') ? cl.actStatus(act) : { status: 'ok' };
        if (stt.status === 'unsupported') {
          const why = stt.reason || ('действие не поддерживается: ' + act);
          histAdd(false, 'unsupported', null, why);
          return sendJson(res, 200, { ok: false, status: 'unsupported', act: act, error: why });
        }
        // 0.86: валидация аргументов до очереди (invalid_input).
        const argErr = cheatArgError(act, b);
        if (argErr) {
          histAdd(false, 'invalid_input', null, argErr);
          return sendJson(res, 200, { ok: false, status: 'invalid_input', act: act, error: argErr });
        }
        // 0.90: серверное подтверждение мутирующих действий.
        if (cheathistLib.isMutatingAct(act) && b.confirm !== true) {
          return sendJson(res, 400, {
            ok: false, status: 'confirm_required', act: act,
            error: 'требуется подтверждение (confirm:true)',
            plan: { act: act, count: 1, consequences: 'изменение состояния игры штатным действием движка' }
          });
        }
        // 0.90: снимок «до» для массовых действий карты.
        let preActSnap = null;
        if (act === 'map.toggleAllSelfSwitch' || act === 'map.toggleAllConditions') {
          preActSnap = await savePreSnapshot(exe, 'pre-' + act);
        }
        // 0.86: игра не подключена (хук не опрашивал очередь 12 с) — сразу
        // game_not_connected вместо 5-секундного ожидания таймаута.
        let liveNow = false;
        try {
          const k = String(exe).toLowerCase().replace(/\//g, '\\');
          liveNow = !!(cheatLive && cheatLive.list().some(x => String(x.exe || '').toLowerCase().replace(/\//g, '\\') === k));
        } catch (e) { liveNow = false; }
        if (!liveNow) {
          return sendJson(res, 200, { ok: false, status: 'game_not_connected', act: act, error: 'игра не подключена: хук не опрашивает очередь (игра запущена?)' });
        }
        try {
          const code = cl.actCode(act, b);
          const entry = mveval.enqueue(exe, code);
          const r = await waitEvalResult(entry.id, 5000);
          // : RGSS-хук возвращает строку; 'error: ...' и 'not supported'
          // раньше приходили с ok:true и UI рапортовал «выполнено».
          let ok = !!r.ok;
          let actRes = r.result;
          let err = r.ok ? '' : (r.error || 'ошибка');
          let status = ok ? 'ok' : (r.status === 'timeout' ? 'timeout' : 'execution_error');
          if (ok && eng === 'rgss' && typeof actRes === 'string' && (/^error:/.test(actRes) || /not supported/i.test(actRes))) {
            ok = false;
            err = actRes;
            status = /not supported/i.test(actRes) ? 'unsupported' : 'execution_error';
            actRes = null;
          }
          // 0.87 (B3 независимых тестов и живого прогона MZ): настоящий MV/MZ-хук
          // шлёт ok:true, а ошибку действия кладёт в result:{ok:false,error}
          // (например «changeEquip не применён»). Это ошибка выполнения —
          // в историю не писать ok:true и не отвечать ok:true.
          if (ok && actRes && typeof actRes === 'object' && !Array.isArray(actRes) && actRes.ok === false) {
            ok = false;
            status = 'execution_error';
            err = String(actRes.error || actRes.message || 'действие не выполнено игрой');
            actRes = null;
          }
          histAdd(ok, status, actRes, err);
          const actOut = ok ? { ok: true, status: 'ok', result: actRes === undefined ? null : actRes } : { ok: false, status: status, error: err };
          if (preActSnap) actOut.snapshot = preActSnap;
          return sendJson(res, 200, actOut);
        } catch (e) { return sendJson(res, 200, { ok: false, status: 'execution_error', error: String(e && e.message || e) }); }
      }
      // Lock-статусы (Save/Load Lock Status переключателей/переменных/предметов).
      if (p === '/api/cheat/locks' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        let locks = {};
        try { locks = (exe && cheatLocks) ? cheatLocks.all(exe) : {}; } catch (e) { locks = {}; }
        return sendJson(res, 200, { ok: true, locks });
      }
      if (p === '/api/cheat/locks/save' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        if (!cheatLocks) return sendJson(res, 200, { ok: false, error: 'LockStore недоступен (нет server/cheatmv.js)' });
        try {
          cheatLocks.save(exe, b.kind, b.values || {});
          return sendJson(res, 200, { ok: true, locks: cheatLocks.all(exe) });
        } catch (e) { return sendJson(res, 400, { ok: false, error: String(e && e.message || e) }); }
      }
      // --- : история изменений и снимки состояния читов ---
      // История пишется автоматически при каждом /api/cheat/act (кроме
      // read-only). Снимки — только безопасно восстанавливаемые значения
      // (переменные/переключатели/золото/предметы), восстановление идёт
      // штатными act-действиями движка.
      if (p === '/api/cheat/history' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        const h = cheathist.list(exe);
        return sendJson(res, 200, { ok: true, entries: h.entries, snaps: h.snaps });
      }
      if (p === '/api/cheat/history/clear' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        return sendJson(res, 200, { ok: true, cleared: cheathist.clear(exe) });
      }
      if (p === '/api/cheat/snapshot' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        const live = await liveSnapshotFor(exe);
        if (!live.ok) return sendJson(res, 200, { ok: false, error: live.error });
        const state = cheathistLib.extractState(live.snapshot);
        const snap = cheathist.saveSnap(exe, b.name, state);
        return sendJson(res, 200, {
          ok: true, id: snap.id, name: snap.name, t: snap.t, truncated: !!state.truncated,
          counts: { variables: Object.keys(state.variables).length, switches: Object.keys(state.switches).length, items: Object.keys(state.items).length, weapons: Object.keys(state.weapons).length, armors: Object.keys(state.armors).length }
        });
      }
      if (p === '/api/cheat/snapshot/get' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        const id = u.searchParams.get('id') || '';
        const snap = exe && id ? cheathist.getSnap(exe, id) : null;
        if (!snap) return sendJson(res, 404, { ok: false, error: 'снимок не найден' });
        return sendJson(res, 200, { ok: true, snap: snap });
      }
      if (p === '/api/cheat/snapshot/delete' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe || !b.id) return sendJson(res, 400, { ok: false, error: 'нужен gameExe и id' });
        return sendJson(res, 200, { ok: true, deleted: cheathist.delSnap(exe, String(b.id)) });
      }
      if (p === '/api/cheat/snapshot/restore' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe || !b.id) return sendJson(res, 400, { ok: false, error: 'нужен gameExe и id' });
        const snap = cheathist.getSnap(exe, String(b.id));
        if (!snap) return sendJson(res, 404, { ok: false, error: 'снимок не найден' });
        const eng = cheatEngineOf(exe);
        // Совместимость: снимок другого движка к этой игре не применяем.
        if (snap.state && snap.state.engine && eng && snap.state.engine !== eng &&
            !(snap.state.engine === 'mv' && eng === 'mz') && !(snap.state.engine === 'mz' && eng === 'mv')) {
          return sendJson(res, 200, { ok: false, error: 'снимок от другого движка: ' + snap.state.engine + ' ≠ ' + eng });
        }
        // 0.86: полный план без молчаливого .slice — количество изменений
        // видно до восстановления (dryRun), исполнение пачками с прогрессом,
        // после — проверка перечитыванием состояния игры.
        const info = cheathistLib.restorePlanInfo(snap.state);
        const plan = cheathistLib.restorePlan(snap.state);
        const planPayload = { id: snap.id, engine: (snap.state && snap.state.engine) || '', total: plan.length, planHash: planHashOf(plan) };
        const snapPartial = { truncated: !!info.truncated, omitted: info.omitted || null };
        if (b.dryRun === true) {
          const pt = issuePlan('restore', exe, planPayload);
          return sendJson(res, 200, {
            ok: true, dryRun: true, id: snap.id, name: snap.name,
            total: plan.length, fullTotal: info.fullTotal, capped: info.capped,
            kinds: info.kinds, batches: info.batches,
            truncated: snapPartial.truncated, omitted: snapPartial.omitted,
            warning: snapPartial.truncated ? 'снимок неполный: часть переменных/предметов не сохранилась и не будет восстановлена' : '',
            needsConfirm: plan.length > 0,
            planId: pt && pt.planId, expiresAt: pt && pt.expiresAt,
            preview: plan.slice(0, 40).map(x => ({ act: x.act, args: x.args }))
          });
        }
        if (!plan.length) return sendJson(res, 200, { ok: false, error: 'в снимке нет значений для восстановления' });
        if (info.capped) {
          return sendJson(res, 200, {
            ok: false, error: 'план восстановления больше ' + cheathistLib.RESTORE_HARD_LIMIT + ' команд (снимок повреждён или слишком велик)',
            total: info.fullTotal, kinds: info.kinds
          });
        }
        if (needConfirm(res, b, {
          id: snap.id, name: snap.name, total: plan.length, fullTotal: info.fullTotal,
          kinds: info.kinds, batches: info.batches,
          truncated: snapPartial.truncated, omitted: snapPartial.omitted,
          preview: plan.slice(0, 20).map(x => ({ act: x.act, args: x.args })),
          consequences: 'текущие значения переменных, переключателей, золота и предметов будут перезаписаны значениями снимка' +
            (snapPartial.truncated ? '; ВНИМАНИЕ: снимок неполный — часть данных не сохранилась' : '')
        })) return;
        // 0.91/T-SEC1: сначала confirm, потом расход плана.
        const pc = checkPlan(b, 'restore', exe, planPayload);
        if (!pc.ok) return sendJson(res, 409, { ok: false, status: pc.status, error: pc.error });
        // 0.90: снимок «до» массового изменения (если игра на связи).
        const preSnap = await savePreSnapshot(exe, 'pre-restore: ' + (snap.name || snap.id));
        // Фоновое задание с прогрессом (UI опрашивает restore/status).
        if (b.async === true) {
          const job = restoreJobNew(exe, snap, plan, snap.state, snapPartial);
          try { job.preSnapshot = preSnap; } catch (e0) { /* noop */ }
          return sendJson(res, 200, { ok: true, job: job.id, state: job.state, total: job.total, applied: 0, failed: 0, kinds: info.kinds, batches: info.batches, truncated: snapPartial.truncated, omitted: snapPartial.omitted, snapshot: preSnap });
        }
        const r = await applyActPlan(exe, plan);
        let verify = null;
        if (r.applied > 0) verify = await verifyRestoreState(exe, snap.state);
        const out = Object.assign({ id: snap.id, name: snap.name, kinds: info.kinds, batches: info.batches, snapshot: preSnap }, r, { verify: verify });
        // Частичный результат честно помечается: ok:false + partial:true.
        if (r.ok && verify && !verify.ok) { out.ok = false; out.partial = true; }
        if (!r.ok && r.applied > 0) out.partial = true;
        // 0.93 (MC-01): неполный снимок не может считаться полным успехом.
        if (snapPartial.truncated) {
          out.ok = false; out.partial = true; out.truncated = true; out.omitted = snapPartial.omitted;
          out.warning = 'снимок неполный: часть переменных/предметов не сохранилась и не восстановлена';
        }
        try {
          cheathist.add(exe, {
            act: 'snapshot.restore', args: { id: snap.id, name: snap.name },
            ok: !!out.ok, status: out.ok ? 'ok' : 'partial', result: 'applied ' + r.applied + '/' + r.total
          });
        } catch (e) { /* noop */ }
        return sendJson(res, 200, out);
      }
      // 0.86: статус фонового восстановления снимка.
      if (p === '/api/cheat/snapshot/restore/status' && req.method === 'GET') {
        const id = u.searchParams.get('job') || u.searchParams.get('id') || '';
        const job = restoreJobs.get(String(id));
        if (!job) return sendJson(res, 404, { ok: false, error: 'задание не найдено' });
        // 0.91 (P-2): если передан gameExe — он должен совпасть с владельцем.
        const reqExe = String(u.searchParams.get('gameExe') || u.searchParams.get('exe') || '');
        if (reqExe && hookNormExe(reqExe) !== hookNormExe(job.exe)) {
          return sendJson(res, 403, { ok: false, error: 'задание принадлежит другой игре' });
        }
        return sendJson(res, 200, {
          ok: true, job: job.id, state: job.state, running: job.state === 'running',
          done: job.done, total: job.total, applied: job.applied, failed: job.failed,
          snap: job.snap, result: job.result
        });
      }
      // 0.86: отмена фонового восстановления (после текущей пачки).
      if (p === '/api/cheat/snapshot/restore/cancel' && req.method === 'POST') {
        const b = await readBody(req);
        const job = restoreJobs.get(String(b.job || b.id || ''));
        if (!job) return sendJson(res, 404, { ok: false, error: 'задание не найдено' });
        const reqExe = String(b.gameExe || b.exe || '');
        if (reqExe && hookNormExe(reqExe) !== hookNormExe(job.exe)) {
          return sendJson(res, 403, { ok: false, error: 'задание принадлежит другой игре' });
        }
        job.cancel = true;
        return sendJson(res, 200, { ok: true, job: job.id, state: job.state, cancelling: job.state === 'running' });
      }
      if (p === '/api/cheat/snapshot/export' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        return sendJson(res, 200, cheathist.exportSnaps(exe));
      }
      if (p === '/api/cheat/snapshot/import' && req.method === 'POST') {
        const b = await readBody(req, 4 * 1024 * 1024, { strict: true });
        const exe = b.gameExe || b.exe || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        const data = (b.data && typeof b.data === 'object') ? b.data : (Array.isArray(b.snaps) ? { snaps: b.snaps } : null);
        if (!data) return sendJson(res, 400, { ok: false, error: 'нет snaps' });
        const r = cheathist.importSnaps(exe, data);
        if (!r.ok) return sendJson(res, 400, r);
        return sendJson(res, 200, Object.assign({ snaps: cheathist.list(exe).snaps }, r));
      }
      // : сравнение снимка с другим снимком (id2) или с текущим
      // состоянием живой игры (без id2). Возвращает только различия.
      if (p === '/api/cheat/snapshot/diff' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = b.gameExe || b.exe || '';
        if (!exe || !b.id) return sendJson(res, 400, { ok: false, error: 'нужен gameExe и id' });
        const snapA = cheathist.getSnap(exe, String(b.id));
        if (!snapA) return sendJson(res, 404, { ok: false, error: 'снимок не найден' });
        let stateB = null;
        let metaB = null;
        if (b.id2) {
          const snapB = cheathist.getSnap(exe, String(b.id2));
          if (!snapB) return sendJson(res, 404, { ok: false, error: 'второй снимок не найден' });
          stateB = snapB.state || {};
          metaB = { id: snapB.id, name: snapB.name };
        } else {
          const live = await liveSnapshotFor(exe);
          if (!live.ok) return sendJson(res, 200, { ok: false, error: live.error });
          stateB = cheathistLib.extractState(live.snapshot);
          metaB = { id: 'current', name: '' };
        }
        const diff = cheathistLib.stateDiff(snapA.state, stateB);
        return sendJson(res, 200, { ok: true, a: { id: snapA.id, name: snapA.name }, b: metaB, diff: diff });
      }
      // --- 0.87: инспектор игровых объектов (MCenter → «Инспектор») ---
      // Только чтение и декларативные действия из белого списка движка.
      // Предпросмотр ничего не исполняет в игре; активация условий и запуск
      // события — только с confirm:true (снимок + перепроверка результата).
      if (p.indexOf('/api/inspector/') === 0) {
        const inspUnavailable = () => sendJson(res, 503, { ok: false, status: 'unsupported', error: 'Инспектор недоступен (нет server/gameinspector)' });
        if (!inspector) return inspUnavailable();
        const inspNum = (v) => {
          if (v === undefined || v === null || v === '' || typeof v === 'boolean') return 0;
          const n = Number(v);
          // 0.87: допустимый диапазон id игры — 1..9999 (как у аргументов читов);
          // больше — не «не найдено», а некорректный ввод.
          return (Number.isInteger(n) && n > 0 && n <= 9999) ? n : 0;
        };
        const inspTarget = (b) => {
          const t = (b && b.target && typeof b.target === 'object') ? b.target : {};
          return { type: String(t.type || ''), id: inspNum(t.id), mapId: inspNum(t.mapId), eventId: inspNum(t.eventId), page: inspNum(t.page) };
        };
        const inspFail = (e) => {
          const st = (e && e.code === 'too_large') ? 413 : (e && e.status >= 400 && e.status < 500 ? e.status : 200);
          return sendJson(res, st, { ok: false, status: (e && e.code) || 'error', error: String(e && e.message || e) });
        };
        const inspBody = () => readBody(req, 256 * 1024, { strict: true });
        const inspExe = (b) => String((b && (b.gameExe || b.exe)) || u.searchParams.get('gameExe') || u.searchParams.get('exe') || '').trim();
        const inspTypes = ['actor', 'skill', 'state', 'item', 'weapon', 'armor', 'map', 'class', 'common_event', 'switch', 'variable'];
        // entity/relations/target принимают ещё и событие (id = eventId + mapId).
        const inspEntityTypes = inspTypes.concat(['event']);
        try {
          if (p === '/api/inspector/caps' && req.method === 'GET') {
            const exe = inspExe(null);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            return sendJson(res, 200, await inspector.caps(exe));
          }
          if (p === '/api/inspector/list' && req.method === 'GET') {
            const exe = inspExe(null);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const type = String(u.searchParams.get('type') || '').trim();
            if (inspTypes.indexOf(type) < 0) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + type });
            const limit = Math.min(500, Math.max(1, inspNum(u.searchParams.get('limit')) || 300));
            return sendJson(res, 200, await inspector.list(exe, type, { q: String(u.searchParams.get('q') || ''), limit: limit }));
          }
          if (p === '/api/inspector/entity' && req.method === 'GET') {
            const exe = inspExe(null);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const type = String(u.searchParams.get('type') || '').trim();
            if (inspEntityTypes.indexOf(type) < 0) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + type });
            // 0.87 (живой прогон Ren'Py): переменная store адресуется ИМЕНЕМ
            // ('default_energy_cost'), а не числом — для Ren'Py id-строку
            // пропускаем дальше (имя проверяет адаптер), у остальных движков id числовой.
            const idRaw = String(u.searchParams.get('id') === null ? '' : u.searchParams.get('id')).trim();
            const id = inspNum(idRaw);
            const mapId = inspNum(u.searchParams.get('mapId'));
            const eventId = inspNum(u.searchParams.get('eventId'));
            let renpyVar = false;
            if (type === 'variable' && !id && idRaw) {
              try { renpyVar = (cheatEngineOf(exe) === 'renpy'); } catch (e0) { renpyVar = false; }
            }
            if (type === 'event') {
              // 0.87: событие адресуется ТОЛЬКО парой mapId + eventId; без mapId —
              // некорректный ввод (раньше падало глубже как ok:false с HTTP 200).
              if (!mapId) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен mapId (событие адресуется mapId + eventId)' });
              if (!eventId && !id) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен eventId' });
            } else if (type === 'map') {
              if (!id && !mapId) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен положительный id карты' });
            } else if (!id && !renpyVar) {
              return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен положительный id' });
            }
            return sendJson(res, 200, await inspector.entity(exe, { type: type, id: renpyVar ? idRaw : id, mapId: mapId, eventId: eventId || (type === 'event' ? id : 0) }));
          }
          if (p === '/api/inspector/relations' && req.method === 'GET') {
            const exe = inspExe(null);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const type = String(u.searchParams.get('type') || '').trim();
            const idRaw = String(u.searchParams.get('id') === null ? '' : u.searchParams.get('id')).trim();
            const id = inspNum(idRaw);
            const mapId = inspNum(u.searchParams.get('mapId'));
            const eventId = inspNum(u.searchParams.get('eventId'));
            if (inspEntityTypes.indexOf(type) < 0) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + type });
            if (type === 'event' && !mapId) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен mapId (событие адресуется mapId + eventId)' });
            let renpyVar = false;
            if (type === 'variable' && !id && idRaw) {
              try { renpyVar = (cheatEngineOf(exe) === 'renpy'); } catch (e0) { renpyVar = false; }
            }
            return sendJson(res, 200, await inspector.relations(exe, { type: type, id: renpyVar ? idRaw : id, mapId: mapId, eventId: eventId || (type === 'event' ? id : 0) }));
          }
          if (p === '/api/inspector/graph' && req.method === 'GET') {
            const exe = inspExe(null);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const type = String(u.searchParams.get('type') || '').trim();
            const idRaw = String(u.searchParams.get('id') === null ? '' : u.searchParams.get('id')).trim();
            const id = inspNum(idRaw);
            const mapId = inspNum(u.searchParams.get('mapId'));
            const eventId = inspNum(u.searchParams.get('eventId'));
            if (type && inspEntityTypes.indexOf(type) < 0) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + type });
            if (type === 'event' && !mapId) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен mapId (событие адресуется mapId + eventId)' });
            let renpyVar = false;
            if (type === 'variable' && !id && idRaw) {
              try { renpyVar = (cheatEngineOf(exe) === 'renpy'); } catch (e0) { renpyVar = false; }
            }
            return sendJson(res, 200, await inspector.graph(exe, {
              type: type, id: renpyVar ? idRaw : id, mapId: mapId, eventId: eventId || (type === 'event' ? id : 0),
              depth: u.searchParams.get('depth'), direction: u.searchParams.get('direction'),
              kinds: u.searchParams.get('kinds'), types: u.searchParams.get('types'),
              certainty: u.searchParams.get('certainty'), q: u.searchParams.get('q'),
              limit: u.searchParams.get('limit')
            }));
          }
          if (p === '/api/inspector/why' && req.method === 'GET') {
            const exe = inspExe(null);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const mapId = inspNum(u.searchParams.get('mapId'));
            if (!mapId) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен mapId' });
            const evId = inspNum(u.searchParams.get('eventId'));
            const pgRaw = u.searchParams.get('page');
            return sendJson(res, 200, await inspector.why(exe, {
              mapId: mapId, eventId: evId || undefined,
              page: pgRaw === null || pgRaw === '' ? undefined : pgRaw
            }));
          }
          if (p === '/api/inspector/why-map' && req.method === 'GET') {
            const exe = inspExe(null);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const mapId = inspNum(u.searchParams.get('mapId'));
            if (!mapId) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен mapId' });
            return sendJson(res, 200, await inspector.whyMap(exe, {
              mapId: mapId, only: u.searchParams.get('only') || undefined,
              limit: inspNum(u.searchParams.get('limit')) || undefined, offset: inspNum(u.searchParams.get('offset')) || undefined
            }));
          }
          if (p === '/api/inspector/preview' && req.method === 'GET') {
            const exe = inspExe(null);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const mapId = inspNum(u.searchParams.get('mapId'));
            const eventId = inspNum(u.searchParams.get('eventId'));
            if (!mapId) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен mapId' });
            return sendJson(res, 200, await inspector.preview(exe, { mapId: mapId, eventId: eventId }));
          }
          if (p === '/api/inspector/check' && req.method === 'POST') {
            const b = await inspBody();
            const exe = inspExe(b);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const target = inspTarget(b);
            if (!target.type || inspEntityTypes.indexOf(target.type) < 0) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен корректный target.type' });
            const conds = Array.isArray(b.conditions) ? b.conditions.slice(0, 50) : undefined;
            return sendJson(res, 200, await inspector.check(exe, { target: target, conditions: conds }));
          }
          if (p === '/api/inspector/activate' && req.method === 'POST') {
            const b = await inspBody();
            const exe = inspExe(b);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const target = inspTarget(b);
            if (!target.type || inspEntityTypes.indexOf(target.type) < 0) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен корректный target.type' });
            const ids = Array.isArray(b.conditionIds) ? b.conditionIds.map(x => String(x).slice(0, 64)).filter(Boolean).slice(0, 50) : [];
            if (!ids.length) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен conditionIds (непустой список)' });
            if (b.confirm !== true) {
              // План без изменений: что именно будет изменено (from → to).
              return sendJson(res, 200, await inspector.activatePlan(exe, { target: target, conditionIds: ids }));
            }
            if (!b.planId) {
              // 0.93 (SEC-03): без planId активация не выполняется — отдаём
              // свежий план (как dryRun), клиент подтверждает его и повторяет.
              const pl = await inspector.activatePlan(exe, { target: target, conditionIds: ids });
              return sendJson(res, 409, Object.assign({ ok: false, status: 'plan_required', error: 'нужен planId (получите план через activatePlan)' }, pl));
            }
            // 0.87/аудит F-11: снимок перед активацией — всегда (клиент не отключает).
            return sendJson(res, 200, await inspector.activate(exe, { target: target, conditionIds: ids, snapshot: true, planId: String(b.planId).slice(0, 128) }));
          }
          if (p === '/api/inspector/run-event' && req.method === 'POST') {
            const b = await inspBody();
            const exe = inspExe(b);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const mapId = inspNum(b.mapId);
            const eventId = inspNum(b.eventId);
            if (!mapId || !eventId) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужны mapId и eventId' });
            // 0.89 QA: можно запустить конкретную страницу события (page, 0-based),
            // даже если её условия не выполнены — «разные ивенты при разных условиях».
            const pageN = (b.page === undefined || b.page === null || b.page === '') ? null : Number(b.page);
            const pageIdx = (pageN !== null && Number.isFinite(pageN) && pageN >= 0) ? Math.floor(pageN) : null;
            if (b.confirm !== true) {
              const planArgs = { id: eventId }; if (pageIdx !== null) planArgs.page = pageIdx;
              return sendJson(res, 200, {
                ok: false, status: 'confirm_required', dryRun: true,
                plan: [{ act: 'map.eventStart', args: planArgs, label: 'Запустить событие ' + eventId + ' на карте ' + mapId + (pageIdx !== null ? (' (страница ' + (pageIdx + 1) + ')') : '') }],
                note: 'Реальный запуск события в игре — только с подтверждением (confirm:true).'
              });
            }
            return sendJson(res, 200, await inspector.runEvent(exe, { mapId: mapId, eventId: eventId, page: pageIdx, snapshot: true }));
          }
          if (p === '/api/inspector/preset' && req.method === 'POST') {
            const b = await inspBody();
            const exe = inspExe(b);
            if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
            const target = inspTarget(b);
            if (!target.type || inspEntityTypes.indexOf(target.type) < 0) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен корректный target.type' });
            const name = String(b.name == null ? '' : b.name).trim();
            if (!name) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен name' });
            if (name.length > 80) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'name длиннее 80 символов' });
            const ids = Array.isArray(b.conditionIds) ? b.conditionIds.map(x => String(x).slice(0, 64)).filter(Boolean).slice(0, 50) : [];
            if (!ids.length) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен conditionIds' });
            return sendJson(res, 200, await inspector.savePreset(exe, {
              name: name, desc: String(b.desc == null ? '' : b.desc), target: target,
              conditionIds: ids, gameBind: b.gameBind === true
            }));
          }
          // --- 0.90: редактор сложных (JSON) значений переменных ---
          const ivarOf = (snap, id) => {
            try {
              const arr = (snap && Array.isArray(snap.variables)) ? snap.variables : [];
              const it = arr.find(x => Number(x && x.id) === Number(id));
              return it ? it.v : 0;
            } catch (e) { return 0; }
          };
          const ivarName = (snap, id) => {
            try {
              const arr = (snap && Array.isArray(snap.variables)) ? snap.variables : [];
              const it = arr.find(x => Number(x && x.id) === Number(id));
              return (it && it.name) ? String(it.name) : '';
            } catch (e) { return ''; }
          };
          const ivarParse = (b, cur) => {
            if (typeof b.json !== 'string') return { ok: false, error: 'json должен быть строкой' };
            const op = String(b.op || 'set').toLowerCase();
            if (op !== 'set' && op !== 'patch') return { ok: false, error: 'op должен быть set или patch' };
            const vr = varjsonLib.validateJsonText(b.json);
            if (!vr.ok) {
              const e0 = vr.errors && vr.errors[0];
              return { ok: false, errors: vr.errors, error: 'некорректный JSON: ' + (e0 ? (e0.path + ': ' + e0.message) : 'ошибка') };
            }
            let nv = vr.value;
            if (op === 'patch') {
              if (varjsonLib.valueType(cur) !== 'object' || varjsonLib.valueType(nv) !== 'object') {
                return { ok: false, errors: [{ path: '$', message: 'patch требует объект и текущее значение-объект' }], error: 'patch требует объект' };
              }
              nv = Object.assign({}, cur, nv);
            }
            const vv = varjsonLib.validateValue(nv);
            if (!vv.ok) {
              const e1 = vv.errors && vv.errors[0];
              return { ok: false, errors: vv.errors, error: 'значение вне лимитов: ' + (e1 ? (e1.path + ': ' + e1.message) : 'ошибка') };
            }
            return { ok: true, op: op, value: nv, normalized: varjsonLib.normalize(nv), depth: vv.depth };
          };
          if (p === '/api/inspector/var-json' && req.method === 'GET') {
            const exe = inspExe(null);
            const id = inspNum(u.searchParams.get('id'));
            if (!exe || !id) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен gameExe и id' });
            const live = await liveSnapshotFor(exe);
            if (!live.ok) return sendJson(res, 200, { ok: false, status: 'no_live_state', error: live.error });
            const val = ivarOf(live.snapshot, id);
            const vv = varjsonLib.validateValue(val);
            const norm = varjsonLib.normalize(val);
            return sendJson(res, 200, {
              ok: true, id: id, name: ivarName(live.snapshot, id), value: val,
              valueType: varjsonLib.valueType(val), bytes: Buffer.byteLength(norm || '', 'utf8'),
              depth: vv.depth || 0, truncated: !vv.ok, limits: varjsonLib.DEFAULT_LIMITS
            });
          }
          if (p === '/api/inspector/var-json/preview' && req.method === 'POST') {
            const b = await inspBody();
            const exe = inspExe(b);
            const id = inspNum(b.id);
            if (!exe || !id) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен gameExe и id' });
            const live = await liveSnapshotFor(exe);
            if (!live.ok) return sendJson(res, 200, { ok: false, status: 'no_live_state', error: live.error });
            const cur = ivarOf(live.snapshot, id);
            const pv = ivarParse(b, cur);
            if (!pv.ok) return sendJson(res, 200, { ok: true, valid: false, errors: pv.errors || [], error: pv.error, normalized: null, bytes: 0, depth: 0, diff: [] });
            return sendJson(res, 200, {
              ok: true, valid: true, errors: [], normalized: pv.normalized,
              bytes: Buffer.byteLength(pv.normalized, 'utf8'), depth: pv.depth,
              diff: varjsonLib.diffJson(cur, pv.value).slice(0, 200)
            });
          }
          if (p === '/api/inspector/var-json/apply' && req.method === 'POST') {
            const b = await inspBody();
            const exe = inspExe(b);
            const id = inspNum(b.id);
            if (!exe || !id) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен gameExe и id' });
            if (needConfirm(res, b, { variable: id, op: String(b.op || 'set'), consequences: 'значение переменной будет заменено JSON-значением; перед изменением создаётся снимок' })) return;
            const eng = cheatEngineOf(exe);
            const cl = cheatLibFor(eng);
            if (!cl || !Array.isArray(cl.ACTS) || cl.ACTS.indexOf('var.json') < 0) {
              return sendJson(res, 200, { ok: false, status: 'unsupported', error: 'JSON-переменные поддерживаются только для MV/MZ' });
            }
            const live = await liveSnapshotFor(exe);
            if (!live.ok) return sendJson(res, 200, { ok: false, status: 'no_live_state', error: live.error });
            const cur = ivarOf(live.snapshot, id);
            const pv = ivarParse(b, cur);
            if (!pv.ok) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: pv.error });
            const state = cheathistLib.extractState(live.snapshot);
            let snap = null;
            try {
              snap = cheathist.saveSnap(exe, 'pre-var-json: ' + id, state, { source: 'pre-restore', auto: 1 });
              if (!snap && cheathistLib && cheathistLib.saveSnap) snap = cheathistLib.saveSnap(exe, 'pre-var-json: ' + id, state, { source: 'pre-restore', auto: 1 });
            } catch (e) { snap = null; }
            let r = null;
            try {
              const code = cl.actCode('var.json', { id: id, v: pv.normalized });
              const entry = mveval.enqueue(exe, code);
              r = await waitEvalResult(entry.id, 5000);
            } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
            const live2 = await liveSnapshotFor(exe);
            const rb = live2.ok ? ivarOf(live2.snapshot, id) : null;
            const equal = live2.ok ? (varjsonLib.normalize(rb) === pv.normalized) : null;
            return sendJson(res, 200, {
              ok: !!(r && r.ok), dryRun: false,
              snapshot: snap ? { id: snap.id, name: snap.name } : null,
              readback: { value: rb, equal: equal },
              recheck: { bytes: Buffer.byteLength(pv.normalized, 'utf8'), depth: pv.depth },
              undo: snap ? { snapshotId: snap.id } : null,
              error: (r && !r.ok) ? String(r.error || 'действие не выполнено игрой') : undefined
            });
          }
          if (p === '/api/inspector/var-json/rollback' && req.method === 'POST') {
            const b = await inspBody();
            const exe = inspExe(b);
            const id = inspNum(b.id);
            if (!exe || !id) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'нужен gameExe и id' });
            const snap = cheathist.getSnap(exe, String(b.snapshotId || ''));
            if (!snap) return sendJson(res, 404, { ok: false, status: 'not_found', error: 'снимок не найден' });
            // 0.93 (SEC-02): откат значения переменной — мутирующее действие
            // живой игры, требует подтверждения (как var-json/apply).
            if (needConfirm(res, b, { variable: id, snapshotId: String(b.snapshotId || ''), consequences: 'значение переменной будет восстановлено из снимка' })) return;
            const plan = cheathistLib.restorePlan(snap.state).filter(x => (x.act === 'var.set' || x.act === 'var.json') && x.args && Number(x.args.id) === id);
            if (!plan.length) return sendJson(res, 200, { ok: false, status: 'not_found', error: 'в снимке нет значения этой переменной' });
            const r = await applyActPlan(exe, plan);
            const live2 = await liveSnapshotFor(exe);
            const rb = live2.ok ? ivarOf(live2.snapshot, id) : null;
            return sendJson(res, 200, { ok: !!r.ok, restored: !!r.ok, applied: r.applied, failed: r.failed, readback: { value: rb } });
          }
          // GET /api/inspector/asset?gameExe=&file=img/... — картинка из папки
          // игры (иконки/спрайты) для карточки инспектора. Песочница — та же,
          // что у ФМ (игра из библиотеки, путь внутри её папки), MIME — только
          // по magic bytes (никакого svg/html), размер ≤ 8 МБ.
          if (p === '/api/inspector/asset' && req.method === 'GET') {
            const exe = inspExe(null);
            const file = String(u.searchParams.get('file') || '');
            if (!exe || !file) return sendJson(res, 400, { ok: false, error: 'нужен gameExe и file' });
            if (!/\.(png|jpe?g|webp|gif)$/i.test(file)) return sendJson(res, 400, { ok: false, status: 'invalid_input', error: 'только изображения png/jpg/webp/gif' });
            try {
              let f0 = null, missing = null;
              // Каждый вариант проходит ту же песочницу ФМ.
              for (const cand of assetLib.candidates(file)) {
                try { f0 = fm.resolveFile({ gameExe: exe }, cand); break; }
                catch (e) { if (e.code !== 'not_found') throw e; missing = missing || e; }
              }
              if (!f0) throw missing;
              if (f0.size > 8 * 1024 * 1024) return sendJson(res, 413, { ok: false, error: 'файл больше 8 МБ' });
              let buf = fs.readFileSync(f0.abs);
              if (/\.(rpgmvp|png_)$/i.test(f0.rel)) buf = assetLib.decrypt(buf) || buf;
              const mime = coversLib.sniffMime ? coversLib.sniffMime(buf) : null;
              if (!mime) return sendJson(res, 404, { ok: false, error: 'не изображение' });
              res.writeHead(200, {
                'Content-Type': mime,
                'Content-Length': buf.length,
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'private, max-age=300'
              });
              return res.end(buf);
            } catch (e) { return fmFail(res, e); }
          }
          return sendJson(res, 404, { ok: false, error: 'неизвестный маршрут инспектора: ' + p });
        } catch (e) { return inspFail(e); }
      }
      // --- : локализация названий переменных (язык интерфейса) ---
      // Оригинальные имена/ID/значения не меняются: здесь только подписи
      // для отображения. Словарь — офлайн; неизвестные имена при
      // включённом движке переводятся фоном (очередь выше).
      if (p === '/api/varloc' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        let lang = u.searchParams.get('lang') || config.get('uiLang') || 'ru';
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        return sendJson(res, 200, { ok: true, lang: lang, entries: varloc.getMap(exe, lang), pending: exe ? varAutoPending(exe, lang) : 0 });
      }
      if (p === '/api/varloc/batch' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = String(b.gameExe || b.exe || '');
        let lang = String(b.lang || config.get('uiLang') || 'ru');
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        const engine = String(b.engine || config.get('engine') || 'google');
        const names = Array.isArray(b.names) ? b.names.slice(0, 3000) : [];
        let out;
        try {
          out = varloc.localize(exe, lang, engine, names);
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e && e.message || e) });
        }
        let queued = 0;
        if (b.auto !== false && out.unknown.length && varAutoEngineOk(engine)) {
          queued = scheduleVarLocAuto(exe, lang, engine, out.unknown);
        }
        return sendJson(res, 200, { ok: true, lang: lang, entries: out.entries, unknown: out.unknown.length, pending: exe ? varAutoPending(exe, lang) : 0, queued: queued });
      }
      // Явный перевод имён через выбранный движок (синхронно, до 8 имён).
      if (p === '/api/varloc/translate' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = String(b.gameExe || b.exe || '');
        let lang = String(b.lang || config.get('uiLang') || 'ru');
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        const engine = String(b.engine || config.get('engine') || 'google');
        if (!varAutoEngineOk(engine)) return sendJson(res, 200, { ok: false, error: 'движок недоступен: ' + engine });
        const list = Array.isArray(b.names) ? b.names.slice(0, 8) : [];
        const done = [];
        const errors = [];
        for (const it of list) {
          const name = String(it && it.name != null ? it.name : (typeof it === 'string' ? it : '')).trim();
          if (!name) continue;
          try {
            const label = await engines.translateVarName(name, lang, engine, config.get('engines'), { fetch: fetchImpl });
            if (label && String(label).trim()) {
              const e = varloc.putAuto(exe, lang, engine, name, String(label).trim());
              if (e) done.push({ orig: name, entry: e });
            }
          } catch (e) { errors.push(name + ': ' + String(e && e.message || e)); }
        }
        return sendJson(res, 200, { ok: true, done: done, errors: errors, entries: varloc.getMap(exe, lang) });
      }
      // Ручная правка подписи (высший приоритет); label='' — сброс на оригинал.
      if (p === '/api/varloc/set' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = String(b.gameExe || b.exe || '');
        let lang = String(b.lang || config.get('uiLang') || 'ru');
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        const orig = String(b.orig == null ? '' : b.orig).trim();
        if (!orig) return sendJson(res, 400, { ok: false, error: 'нужен orig' });
        try {
          const r = varloc.setUser(exe, lang, orig, b.label, b.desc);
          // 0.87/F-07: отказ setUser (лимит длины/записей, недопустимый ключ) —
          // честный ok:false, а не ok:true с пустой записью.
          if (r && r.ok === false) return sendJson(res, 200, { ok: false, error: r.error || 'не удалось сохранить' });
          return sendJson(res, 200, { ok: true, lang: lang, orig: orig, entry: r.entry || null, removed: !!r.removed, entries: varloc.getMap(exe, lang) });
        } catch (e) { return sendJson(res, 200, { ok: false, error: String(e && e.message || e) }); }
      }
      if (p === '/api/varloc/reset' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = String(b.gameExe || b.exe || '');
        let lang = String(b.lang || config.get('uiLang') || 'ru');
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        const orig = String(b.orig == null ? '' : b.orig).trim();
        if (!orig) return sendJson(res, 400, { ok: false, error: 'нужен orig' });
        varloc.reset(exe, lang, orig);
        return sendJson(res, 200, { ok: true, entries: varloc.getMap(exe, lang) });
      }
      if (p === '/api/varloc/export' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        let lang = u.searchParams.get('lang') || config.get('uiLang') || 'ru';
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        return sendJson(res, 200, varloc.exportDoc(exe, lang));
      }
      if (p === '/api/varloc/import' && req.method === 'POST') {
        const b = await readBody(req, 4 * 1024 * 1024, { strict: true });
        const exe = String(b.gameExe || b.exe || '');
        let lang = String(b.lang || config.get('uiLang') || 'ru');
        if (varlocLib.UI_LANGS.indexOf(lang) < 0) lang = 'ru';
        const data = (b.data && typeof b.data === 'object' && !Array.isArray(b.data)) ? b.data
          : (b.entries && typeof b.entries === 'object' && !Array.isArray(b.entries) ? { entries: b.entries } : null);
        if (!data) return sendJson(res, 400, { ok: false, error: 'нет entries' });
        try {
          const r = varloc.importDoc(exe, lang, data);
          if (!r.ok) return sendJson(res, 400, Object.assign({ lang: lang }, r));
          return sendJson(res, 200, Object.assign({ lang: lang, entries: varloc.getMap(exe, lang) }, r));
        } catch (e) { return sendJson(res, 200, { ok: false, error: String(e && e.message || e) }); }
      }
      // --- Eval-мост MV/MZ ---
      // Каталог mvlang-пресетов (noclip/alwaysDash/godMode/...).
      if (p === '/api/mv/presets' && req.method === 'GET') {
        return sendJson(res, 200, { presets: evalMvLib.MV_PRESETS });
      }
      // Поставить JS-команду в очередь живой игры: {gameExe, code} -> {id}.
      if (p === '/api/mv/eval' && req.method === 'POST') {
        const b = await readBody(req, 512 * 1024, { strict: true });
        // 0.93 (SEC-07): Eval Bridge — только при явно включённом Developer
        // Mode (config.devMode === true), с журналированием каждой попытки.
        // Это НЕ sandbox: код исполняется в контексте игры с полными правами
        // страницы; предупреждение показывается в UI.
        if (config.get('devMode') !== true) {
          try { security.event({ kind: 'eval', exe: hookNormExe(b.gameExe || b.exe), route: '/api/mv/eval', status: 403, msg: 'developer_mode_disabled' }); } catch (e) { /* noop */ }
          return sendJson(res, 403, { ok: false, status: 'dev_disabled', error: 'Developer Mode выключен: включите его в разделе «Читы MV» (произвольный JS в игре)' });
        }
        try { security.event({ kind: 'eval', exe: hookNormExe(b.gameExe || b.exe), route: '/api/mv/eval', status: 200, msg: 'enqueue code_len=' + String(b.code == null ? '' : b.code).length }); } catch (e) { /* noop */ }
        if (needConfirm(res, b, { code: String(b.code == null ? '' : b.code).slice(0, 200), consequences: 'произвольный JS выполнится в запущенной игре (без sandbox)' })) return;
        try {
          const entry = mveval.enqueue(b.gameExe || b.exe, b.code);
          return sendJson(res, 200, { ok: true, id: entry.id });
        } catch (e) {
          return sendJson(res, e.status || 400, { error: String(e && e.message || e) });
        }
      }
      // Хук игры опрашивает очередь (раз в ~1.5 с): {commands:[{id, code}]}.
      if (p === '/api/game/commands' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (exe && cheatLive) { try { cheatLive.touch(exe); } catch (e) { /* noop */ } }
        return sendJson(res, 200, { commands: mveval.poll(exe) });
      }
      // Результат выполнения команды от хука: {id, ok, result?|error?}.
      if (p === '/api/game/commands/result' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b || !b.id) return sendJson(res, 400, { error: 'нужен id' });
        // 0.87/T-05: токен хука (payload.gameExe шлёт хук).
        let hExe = b.gameExe || b.exe || '';
        if (!hExe) { try { const s0 = mveval.sent.get(String(b.id)); hExe = (s0 && s0.gameExe) || ''; } catch (e0) { hExe = ''; } }
        if (!hookAuthFor(hExe, req)) return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
        try {
          const rec = mveval.setResult(b);
          return sendJson(res, 200, { ok: true, stored: rec.id });
        } catch (e) {
          return sendJson(res, e.status || 400, { error: String(e && e.message || e) });
        }
      }
      // Результат по id: {id, ok, result|error} | {pending:true} | 404.
      if (p === '/api/mv/result' && req.method === 'GET') {
        const id = u.searchParams.get('id') || '';
        if (!id) return sendJson(res, 400, { error: 'нужен id' });
        const r = mveval.getResult(id);
        if (!r) return sendJson(res, 404, { error: 'нет такого id', found: false });
        return sendJson(res, 200, r);
      }
      // --- AI-помощник ---
      // Чат-панель UI -> openai-совместимый движок из config (engines.js).
      // history — массив {role, content} из localStorage клиента (сервер
      // stateless, шлём последние сообщения как контекст).
      if (p === '/api/ai/ask' && req.method === 'POST') {
        const b = await readBody(req);
        const text = String(b.text || '').trim();
        if (!text) return sendJson(res, 400, { error: 'нужен text' });
        // Контекст приложения для помощника: игры библиотеки, сессия,
        // пакетный перевод, запущенные процессы, настройки перевода.
        let ctx = '';
        try {
          const games = library.list().map(g => g.name + ' (' + (g.engine || '?') + ')');
          const sess = session.status();
          const bat = batch.status();
          ctx = '\n\nСостояние приложения OpenTranslator (для orientира):\n' +
            '- Игры в библиотеке: ' + (games.length ? games.join(', ') : 'нет') + '\n' +
            '- Живая сессия перевода: ' + (sess && sess.active ? 'активна' : 'нет') +
            (sess && sess.calling != null ? ' (строк: ' + sess.calling + ')' : '') + '\n' +
            '- Пакетный перевод: ' + (bat && bat.running ? 'идёт (' +
              (bat.current ? bat.current.name + ', шаг ' + bat.current.step : '') + ')' : 'не идёт') + '\n' +
            '- Запущенные игры: ' + (launchedGames.length
              ? launchedGames.map(x => x.name + ' pid=' + x.pid).join(', ') : 'нет') + '\n' +
            '- Настройки перевода: ' + config.get('fromLang') + '→' + config.get('toLang') +
            ', движок ' + config.get('engine');
        } catch (e) { ctx = ''; }
        try {
          const reply = await engines.aiAsk(text, b.history, config.get('engines'),
            { fetch: fetchImpl, contextSuffix: ctx, timeoutMs: Number(config.get('aiTimeoutMs')) || 300000 });
          return sendJson(res, 200, { ok: true, reply: reply });
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e && e.message || e) });
        }
      }
      // --- Галерея тем и ИИ-дизайнер скинов ---
      // Каталог пользовательских тем: data/themes/<id>.json (variables whitelist
      // + hex-валидация — server/themes.js). GET /api/themes — список + каталог
      // переменных/дефолтов для UI; POST — сохранить/обновить; GET/DELETE
      // /api/themes/:id — одна тема / удалить.
      if (p === '/api/themes' && req.method === 'GET') {
        return sendJson(res, 200, {
          themes: themesLib.listThemes(dataRoot),
          catalog: themesLib.catalog()
        });
      }
      if (p === '/api/themes' && req.method === 'POST') {
        const b = await readBody(req);
        const r = themesLib.saveTheme(dataRoot, b);
        if (r.error) return sendJson(res, 400, { error: r.error });
        return sendJson(res, 200, { ok: true, theme: r.theme, updated: r.updated });
      }
      if (p.startsWith('/api/themes/') && req.method === 'GET') {
        let id = '';
        try { id = decodeURIComponent(p.slice('/api/themes/'.length)); } catch (e) { return sendJson(res, 400, { error: 'битый id' }); }
        const th = themesLib.loadTheme(dataRoot, id);
        if (!th) return sendJson(res, 404, { error: 'тема не найдена' });
        return sendJson(res, 200, th);
      }
      if (p.startsWith('/api/themes/') && req.method === 'DELETE') {
        let id = '';
        try { id = decodeURIComponent(p.slice('/api/themes/'.length)); } catch (e) { return sendJson(res, 400, { error: 'битый id' }); }
        if (!themesLib.deleteTheme(dataRoot, id)) return sendJson(res, 404, { error: 'тема не найдена' });
        return sendJson(res, 200, { ok: true, id: id });
      }
      // POST /api/ai/palette {prompt, save?} — ИИ-дизайнер: engines.aiAsk со
      // строгим системным промптом (JSON {name, base, vars}), парсинг с
      // фолбэком ```json```, валидация hex/whitelist, сохранение темой
      // (save:false — только вернуть палитру для превью в UI).
      if (p === '/api/ai/palette' && req.method === 'POST') {
        const b = await readBody(req);
        const prompt = String(b.prompt || '').trim();
        if (!prompt) return sendJson(res, 400, { error: 'нужен prompt' });
        try {
          const r = await themesLib.generatePalette(dataRoot, prompt, config.get('engines'), {
            fetch: fetchImpl, save: b.save !== false
          });
          if (r.theme) return sendJson(res, 200, { ok: true, theme: r.theme, saved: true });
          return sendJson(res, 200, { ok: true, palette: r.palette, saved: false });
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: String(e && e.message || e) });
        }
      }
      // --- Мастер отчётов об ошибках ---
      // Каталог шрифтов для select «Шрифт игры» (data/fonts/*.ttf +
      // internal family name из name-таблицы).
      if (p === '/api/fonts' && req.method === 'GET') {
        return sendJson(res, 200, { fonts: fontsLib.listFontsWithFamily(ROOT) });
      }
      // --- Фоны/параллакс игрового окна ---
      // GET /api/backgrounds — каталог data/backgrounds/ + текущий config.background
      // для UI-карточки «Фон/параллакс».
      if (p === '/api/backgrounds' && req.method === 'GET') {
        return sendJson(res, 200, {
          backgrounds: bgLib.listBackgrounds(dataRoot),
          config: bgLib.normalizeBackground(config.get('background'))
        });
      }
      // POST /api/backgrounds/upload {name, data} — upload картинки фона
      // (data URL/base64 из браузера) в data/backgrounds/ (по образцу обложек).
      if (p === '/api/backgrounds/upload' && req.method === 'POST') {
        // Лимит тела чуть выше 4 МБ: картинка 2.5–3 МБ в base64 иначе молча
        // превращалась в 400 «нужны name и data» вместо проверки bgLib
        // (там свой предел 2.5 МБ и внятная ошибка).
        let b;
        try {
          b = await readBody(req, 8 * 1024 * 1024, { strict: true });
        } catch (e) {
          if (e && e.code === 'too_large') {
            return sendJson(res, 413, { error: 'фон слишком большой: тело запроса больше 8 МБ' });
          }
          throw e;
        }
        if (!b || !b.data) return sendJson(res, 400, { error: 'нужны name и data (data URL или base64)' });
        const r = bgLib.saveBackgroundUpload(dataRoot, b.name, b.data);
        if (r.error) return sendJson(res, 400, { error: r.error });
        return sendJson(res, 200, r);
      }
      // POST /api/backgrounds/remove {name} — удалить картинку фона.
      if (p === '/api/backgrounds/remove' && req.method === 'POST') {
        const b = await readBody(req);
        return sendJson(res, 200, { ok: bgLib.removeBackground(dataRoot, b && b.name) });
      }
      // GET /api/backgrounds/file?name=... — байты картинки фона для хука
      // (CSS background-image из страницы игры; CORS '*' обязателен).
      if (p === '/api/backgrounds/file' && req.method === 'GET') {
        const r = bgLib.readBackground(dataRoot, u.searchParams.get('name') || '');
        if (!r) return sendJson(res, 404, { error: 'фон не найден' });
        res.writeHead(200, {
          'Content-Type': r.mime,
          'Content-Length': r.buf.length,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store'
        });
        return res.end(r.buf);
      }
      // Компиляция промпта отчёта: сервер знает имя игры по exe (библиотека)
      // и хвост строк сессии перевода (attachSession). Клиент затем шлёт
      // промпт в /api/ai/ask, а ответ — в /api/error-report/save.
      if (p === '/api/error-report/compile' && req.method === 'POST') {
        const b = await readBody(req);
        const gameExe = String(b.gameExe || '');
        let gameName = '';
        if (gameExe) {
          const g = library.list().find(x => x.exe === gameExe);
          if (g) gameName = g.name || '';
        }
        let sessionLines = [];
        if (b.attachSession) {
          try {
            const st = session.status();
            sessionLines = (st.logTail || []).map(e => ({
              text: e.text, translated: e.translated, engine: e.engine, cached: e.cached
            }));
          } catch (e) { /* сессия недоступна — без строк */ }
        }
        const prompt = errorreport.compilePrompt({
          type: b.type, gameExe: gameExe, gameName: gameName,
          description: b.description, sessionLines: sessionLines, hasShot: !!b.hasShot
        });
        return sendJson(res, 200, { ok: true, prompt: prompt, gameName: gameName });
      }
      // Сохранение отчёта в data/error-reports/<ts>.json (пишется после
      // ответа AI; reply может отсутствовать, если движок ошибся).
      if (p === '/api/error-report/save' && req.method === 'POST') {
        const b = await readBody(req, 14 * 1024 * 1024);
        const file = errorreport.saveReport(errorReportDir, {
          type: String(b.type || ''),
          gameExe: String(b.gameExe || ''),
          gameName: String(b.gameName || ''),
          description: String(b.description || ''),
          prompt: String(b.prompt || ''),
          reply: b.reply == null ? '' : String(b.reply),
          error: b.error == null ? '' : String(b.error),
          shotDataUrl: b.shot ? String(b.shot) : ''
        });
        if (!file) return sendJson(res, 200, { ok: false, error: 'не удалось записать отчёт' });
        // Имя сохранённого скриншота (если он был приложен).
        let shot = '';
        const base = path.basename(file, '.json');
        for (const ex of ['.png', '.jpg', '.webp']) {
          if (fs.existsSync(path.join(errorReportDir, base + ex))) { shot = base + ex; break; }
        }
        return sendJson(res, 200, { ok: true, file: file, shot: shot });
      }
      // --- Live-редактор переменных Ren'Py ---
      // POST /api/renpy/vars/set {gameExe, name, value?|delta?} — команда в
      // очередь; хук игры забирает её через GET /api/renpy/commands и
      // возвращает результат POST /api/renpy/commands/result.
      if (p === '/api/renpy/vars/set' && req.method === 'POST') {
        const b = await readBody(req);
        if (needConfirm(res, b, { name: String(b.name || ''), value: b.value, delta: b.delta, consequences: 'переменная store будет изменена в запущенной игре' })) return;
        const exe = String(b.gameExe || b.exe || '');
        const r = renpyVars.set(exe, b.name, b);
        if (!r.ok) return sendJson(res, 400, { error: r.error });
        const cmd = r.command;
        return sendJson(res, 200, {
          ok: true, id: cmd.id, command: {
            id: cmd.id, op: cmd.op, name: cmd.name,
            value: cmd.value, delta: cmd.delta
          }
        });
      }
      // POST /api/renpy/vars/get {gameExe, name} — прочитать переменную
      // (хук вернёт repr значения через результат команды).
      if (p === '/api/renpy/vars/get' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = String(b.gameExe || b.exe || '');
        const r = renpyVars.get(exe, b.name);
        if (!r.ok) return sendJson(res, 400, { error: r.error });
        return sendJson(res, 200, { ok: true, id: r.command.id, command: { id: r.command.id, op: 'get', name: r.command.name } });
      }
      // POST /api/renpy/vars/snapshot {gameExe, vars} — хук шлёт снимок
      // store (только простые типы, name -> repr).
      if (p === '/api/renpy/vars/snapshot' && req.method === 'POST') {
        const b = await readBody(req);
        const exe = String(b.gameExe || b.exe || '');
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        if (!hookAuthFor(exe, req)) return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
        const r = renpyVars.snapshot(exe, b.vars);
        return sendJson(res, 200, { ok: true, count: r.count, total: r.total });
      }
      // GET /api/renpy/vars?gameExe=... — последний снимок переменных.
      if (p === '/api/renpy/vars' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        return sendJson(res, 200, renpyVars.snapshotFor(exe));
      }
      // GET /api/renpy/commands?gameExe=... — хук забирает очередь команд.
      if (p === '/api/renpy/commands' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { error: 'нужен gameExe' });
        return sendJson(res, 200, { ok: true, commands: renpyVars.takeCommands(exe) });
      }
      // POST /api/renpy/commands/result {id, ok, value?, error?} — ответ хука.
      if (p === '/api/renpy/commands/result' && req.method === 'POST') {
        const b = await readBody(req);
        // 0.87-фикс: хук Ren'Py по контракту шлёт результат БЕЗ gameExe
        // ({id, ok, value, error}) — игру берём из выданной команды (byId),
        // иначе после верификации токена любой ответ получал 403 и команды
        // переотдавались каждые 10 с (set/inc/dec исполнялись повторно).
        const resExe = String(b.gameExe || b.exe || '') || ((typeof renpyVars.exeForId === 'function') ? renpyVars.exeForId(b.id) : '');
        if (!hookAuthFor(resExe, req)) return sendJson(res, 403, { ok: false, error: 'нужен токен хука (X-OT-Hook)' });
        const r = renpyVars.result(b);
        if (!r.found) return sendJson(res, 404, { error: r.error });
        return sendJson(res, 200, { ok: true, id: r.id, snapshotUpdated: r.snapshotUpdated, result: r.result });
      }
      // --- Файловый менеджер ---
      // GET /api/fm/list?gameExe=&dir= — файлы/папки каталога (hideBackups
      // по умолчанию; hideBackups=0 — показать .otbak/.trash).
      if (p === '/api/fm/list' && req.method === 'GET') {
        try {
          return sendJson(res, 200, fm.list(fmReqFromQuery(u), u.searchParams.get('dir') || '',
            { hideBackups: u.searchParams.get('hideBackups') !== '0' }));
        } catch (e) { return fmFail(res, e); }
      }
      // GET /api/fm/read?gameExe=&file=[&mode=base64] — текст или base64
      // (лимит 2 МБ; бинарные: binary:true, text:null).
      if (p === '/api/fm/read' && req.method === 'GET') {
        try {
          const req0 = fmReqFromQuery(u);
          const file = u.searchParams.get('file') || '';
          const mode = u.searchParams.get('mode') || 'text';
          return sendJson(res, 200, mode === 'base64'
            ? fm.readBase64(req0, file)
            : fm.readText(req0, file));
        } catch (e) { return fmFail(res, e); }
      }
      // GET /api/fm/download?gameExe=&file= — скачать файл игры целиком
      // (стрим; 0.91/T-SEC8d: лимит 64 МБ и fstat по открытому fd вместо
      // stat до открытия — без TOCTOU по Content-Length).
      if (p === '/api/fm/download' && req.method === 'GET') {
        let fd = null;
        try {
          const req0 = fmReqFromQuery(u);
          const f0 = fm.resolveFile(req0, u.searchParams.get('file') || '');
          fd = fs.openSync(f0.abs, 'r');
          const st0 = fs.fstatSync(fd);
          const MAX_DOWNLOAD = 64 * 1024 * 1024;
          if (!st0.isFile()) { fs.closeSync(fd); fd = null; return sendJson(res, 400, { error: 'не файл' }); }
          if (st0.size > MAX_DOWNLOAD) {
            fs.closeSync(fd); fd = null;
            return sendJson(res, 413, { ok: false, status: 'too_large', error: 'файл больше лимита скачивания 64 МБ' });
          }
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': st0.size,
            'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(f0.rel)),
            'X-Content-Type-Options': 'nosniff'
          });
          const stream = fs.createReadStream(f0.abs, { fd: fd, autoClose: true, start: 0, end: Math.max(0, st0.size - 1) });
          fd = null;
          let sent = 0;
          stream.on('data', (ch) => { sent += ch.length; if (sent > st0.size) { try { stream.destroy(); } catch (e) { /* noop */ } try { res.destroy(); } catch (e) { /* noop */ } } });
          stream.on('error', () => { try { res.destroy(); } catch (e) { /* noop */ } });
          res.on('close', () => { try { stream.destroy(); } catch (e) { /* noop */ } });
          return stream.pipe(res);
        } catch (e) {
          if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { /* noop */ } }
          return fmFail(res, e);
        }
      }
      // POST /api/fm/write {gameExe|root, file, content, encoding?} —
      // запись с авто-бэкапом <file>.otbak при перезаписи.
      if (p === '/api/fm/write' && req.method === 'POST') {
        const b = await readBody(req, 6 * 1024 * 1024, { strict: true });
        if (needConfirm(res, b, { file: b.file, consequences: 'файл в папке игры будет перезаписан (с авто-бэкапом оригинала)' })) return;
        try {
          return sendJson(res, 200, fm.write(
            { gameExe: b.gameExe || b.exe || '', root: b.root || '' },
            b.file, b.content, { encoding: b.encoding || 'utf8' }));
        } catch (e) { return fmFail(res, e); }
      }
      // POST /api/fm/rename {gameExe|root, from, to}
      if (p === '/api/fm/rename' && req.method === 'POST') {
        const b = await readBody(req);
        if (needConfirm(res, b, { file: b.from, to: b.to, consequences: 'файл в папке игры будет переименован' })) return;
        try {
          return sendJson(res, 200, fm.rename(
            { gameExe: b.gameExe || b.exe || '', root: b.root || '' }, b.from, b.to));
        } catch (e) { return fmFail(res, e); }
      }
      // POST /api/fm/mkdir {gameExe|root, dir}
      if (p === '/api/fm/mkdir' && req.method === 'POST') {
        const b = await readBody(req);
        if (needConfirm(res, b, { dir: b.dir, consequences: 'в папке игры будет создан каталог' })) return;
        try {
          return sendJson(res, 200, fm.mkdir(
            { gameExe: b.gameExe || b.exe || '', root: b.root || '' }, b.dir));
        } catch (e) { return fmFail(res, e); }
      }
      // POST /api/fm/delete {gameExe|root, file} — перенос в .trash/ под корнем.
      if (p === '/api/fm/delete' && req.method === 'POST') {
        const b = await readBody(req);
        if (needConfirm(res, b, { file: b.file, consequences: 'файл будет перенесён в корзину .trash (восстановим из ФМ)' })) return;
        try {
          return sendJson(res, 200, fm.remove(
            { gameExe: b.gameExe || b.exe || '', root: b.root || '' }, b.file));
        } catch (e) { return fmFail(res, e); }
      }
      // : копирование файла и восстановление (из .otbak / из .trash).
      if (p === '/api/fm/copy' && req.method === 'POST') {
        const b = await readBody(req);
        if (needConfirm(res, b, { file: b.from, to: b.to, consequences: 'в папке игры будет создана копия файла' })) return;
        try {
          return sendJson(res, 200, fm.copy(
            { gameExe: b.gameExe || b.exe || '', root: b.root || '' }, b.from, b.to));
        } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/restore-backup' && req.method === 'POST') {
        const b = await readBody(req);
        if (needConfirm(res, b, { file: b.file, consequences: 'текущий файл будет заменён проверенной резервной копией .otbak' })) return;
        try {
          return sendJson(res, 200, fm.restoreBackup(
            { gameExe: b.gameExe || b.exe || '', root: b.root || '' }, b.file));
        } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/restore-trash' && req.method === 'POST') {
        const b = await readBody(req);
        if (needConfirm(res, b, { file: b.file, consequences: 'файл будет возвращён из корзины .trash' })) return;
        try {
          return sendJson(res, 200, fm.restoreTrash(
            { gameExe: b.gameExe || b.exe || '', root: b.root || '' }, b.file));
        } catch (e) { return fmFail(res, e); }
      }
      // 0.86: список восстановимого (бэкапы .otbak в каталоге + корзина).
      if (p === '/api/fm/backups' && req.method === 'GET') {
        try {
          return sendJson(res, 200, fm.backups(fmReqFromQuery(u), u.searchParams.get('dir') || ''));
        } catch (e) { return fmFail(res, e); }
      }
      // GET /api/fm/search?gameExe=&q=&limit= — поиск по имени (рекурсивно).
      if (p === '/api/fm/search' && req.method === 'GET') {
        try {
          const limit = parseInt(u.searchParams.get('limit') || '', 10) || undefined;
          return sendJson(res, 200, fm.search(fmReqFromQuery(u), u.searchParams.get('q') || '', { limit: limit }));
        } catch (e) { return fmFail(res, e); }
      }
      // GET /api/fm/archives?gameExe= — какие архивы есть в папке игры.
      if (p === '/api/fm/archives' && req.method === 'GET') {
        try {
          return sendJson(res, 200, fm.archives(fmReqFromQuery(u)));
        } catch (e) { return fmFail(res, e); }
      }
      // GET /api/fm/archive/list?gameExe=&archive= — записи архива (xp3/pak/pck/wolf).
      if (p === '/api/fm/archive/list' && req.method === 'GET') {
        try {
          return sendJson(res, 200, fm.archiveList(fmReqFromQuery(u), u.searchParams.get('archive') || '', {
            offset: u.searchParams.get('offset'), limit: u.searchParams.get('limit'), q: u.searchParams.get('q') || ''
          }));
        } catch (e) { return fmFail(res, e); }
      }
      // GET /api/fm/archive/read?gameExe=&archive=&entry=[&mode=base64] —
      // чтение записи архива (только чтение, лимит 2 МБ).
      if (p === '/api/fm/archive/read' && req.method === 'GET') {
        try {
          return sendJson(res, 200, fm.archiveRead(
            fmReqFromQuery(u), u.searchParams.get('archive') || '',
            u.searchParams.get('entry') || '',
            { base64: u.searchParams.get('mode') === 'base64', encoding: u.searchParams.get('encoding') || '' }));
        } catch (e) { return fmFail(res, e); }
      }
      // --- 0.90: новые маршруты ФМ (хэши, проверка, сравнение, журнал, пакетное восстановление, архивы) ---
      if (p === '/api/fm/hash' && req.method === 'GET') {
        try { return sendJson(res, 200, fm.hash(fmReqFromQuery(u), u.searchParams.get('file') || '')); } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/verify' && req.method === 'POST') {
        const b = await readBody(req, 64 * 1024, { strict: true });
        try {
          const req0 = { gameExe: b.gameExe || b.exe || '', root: b.root || '' };
          return sendJson(res, 200, fm.verify(req0, b.file, b.expect || null));
        } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/compare' && req.method === 'GET') {
        try {
          return sendJson(res, 200, fm.compare(fmReqFromQuery(u), u.searchParams.get('file') || '', u.searchParams.get('against') || 'otbak', parseInt(u.searchParams.get('max') || '', 10) || undefined));
        } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/journal' && req.method === 'GET') {
        try {
          return sendJson(res, 200, fm.journal(fmReqFromQuery(u), { limit: u.searchParams.get('limit'), since: u.searchParams.get('since') }));
        } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/restore-batch' && req.method === 'POST') {
        const b = await readBody(req, 512 * 1024, { strict: true });
        try {
          const req0 = { gameExe: b.gameExe || b.exe || '', root: b.root || '' };
          if (b.dryRun !== true && needConfirm(res, b, { count: Array.isArray(b.items) ? b.items.length : 0, consequences: 'файлы игры будут восстановлены из .otbak/.trash (с проверкой целостности)' })) return;
          return sendJson(res, 200, fm.restoreBatch(req0, b.items, { dryRun: b.dryRun === true, keepBackup: b.keepBackup !== false, batchId: b.batchId }));
        } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/archive/search' && req.method === 'GET') {
        try {
          return sendJson(res, 200, fm.archiveSearch(fmReqFromQuery(u), u.searchParams.get('q') || '', {
            archive: u.searchParams.get('archive') || '', content: u.searchParams.get('content') === '1',
            limit: parseInt(u.searchParams.get('limit') || '', 10) || undefined,
            max: parseInt(u.searchParams.get('max') || '', 10) || undefined
          }));
        } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/archive/diag' && req.method === 'GET') {
        try { return sendJson(res, 200, fm.archiveDiag(fmReqFromQuery(u), u.searchParams.get('archive') || '')); } catch (e) { return fmFail(res, e); }
      }
      if (p === '/api/fm/archive/verify' && req.method === 'POST') {
        const b = await readBody(req, 64 * 1024, { strict: true });
        try {
          const req0 = { gameExe: b.gameExe || b.exe || '', root: b.root || '' };
          return sendJson(res, 200, fm.archiveVerify(req0, b.archive, { deep: b.deep === true, maxEntries: b.maxEntries }));
        } catch (e) { return fmFail(res, e); }
      }
      // --- 0.90: безопасность (диагностика хуков, журнал событий) ---
      if (p === '/api/security/status' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true, auth: 'strict-0.90+legacy-grace', hooks: security.hooks(), legacy: security.legacy(),
          stats: security.stats(), limits: security.limits,
          // 0.91/T-SEC2: фактические правила лимитов (с override из createApp),
          // а не только дефолты security.limits.
          rateRules: rateRules,
          events: security.events(50)
        });
      }
      if (p === '/api/security/events' && req.method === 'GET') {
        const limit = Math.max(1, Math.min(500, parseInt(u.searchParams.get('limit') || '', 10) || 100));
        return sendJson(res, 200, { ok: true, events: security.events(limit) });
      }
      // --- 0.90: статус/удаление хуков игры ---
      if (p === '/api/hooks/status' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        let manifest = null;
        try { manifest = launchLib.hookManifest(exe); } catch (e) { manifest = null; }
        const hk = security.hooks().filter(h => hookNormExe(h.exe) === hookNormExe(exe));
        return sendJson(res, 200, { ok: true, gameExe: exe, manifest: manifest, hook: hk[0] || null, hooks: hk });
      }
      if (p === '/api/hooks/remove' && req.method === 'POST') {
        const b = await readBody(req, 64 * 1024, { strict: true });
        const exe = b.gameExe || b.exe || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        if (b.dryRun !== true && needConfirm(res, b, { gameExe: exe, consequences: 'файлы хуков OpenTranslator будут удалены, оригиналы восстановлены из .otbak с проверкой' })) return;
        try {
          const rr = launchLib.removeHooks(exe, ROOT, { dryRun: b.dryRun === true });
          return sendJson(res, 200, Object.assign({ ok: true }, rr));
        } catch (e) { return sendJson(res, 400, { ok: false, error: String(e && e.message || e) }); }
      }
      // --- 0.90: единый детектор движков (диагностика) ---
      if (p === '/api/engine/detect' && req.method === 'GET') {
        const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
        if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' });
        try { return sendJson(res, 200, Object.assign({ ok: true }, engineLib.detectEngineInfo(exe))); }
        catch (e) { return sendJson(res, 200, { ok: false, error: String(e && e.message || e) }); }
      }
      // --- статика UI ---
      if (!p.startsWith('/api/')) {
        let file = p === '/' ? '/index.html' : p;
        const pub = path.normalize(publicDir);
        const full = path.normalize(path.join(pub, file));
        // Границу каталога сверяем с разделителем: иначе префикс «.../public»
        // пропустил бы соседний каталог «.../public-old/...».
        const inside = full.startsWith(pub.endsWith(path.sep) ? pub : pub + path.sep);
        if (inside && fs.existsSync(full) && fs.statSync(full).isFile()) {
          const ext = path.extname(full).toLowerCase();
          // Файл читаем ДО writeHead: иначе ошибка чтения (файл удалили между
          // проверкой и чтением) уходила в catch уже после отправленных
          // заголовков → ERR_HTTP_HEADERS_SENT и падение процесса.
          const buf = fs.readFileSync(full);
          const hdr = {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            // : статику UI не кэшируем — окно приложения живёт в
            // постоянном профиле (data/ui-profile), и без no-store Edge
            // после обновления показывал старые index.html/style.css из кэша.
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'X-Frame-Options': 'DENY',
            'Permissions-Policy': 'geolocation=(), microphone=(), camera=()'
          };
          // 0.92: CSP для HTML-оболочки (скрипты/стили только свои;
          // inline разрешён — ранняя установка темы и style-атрибуты UI).
          if (ext === '.html') hdr['Content-Security-Policy'] = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.steamstatic.com https://*.steamusercontent.com; media-src 'self' blob:; connect-src 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
          res.writeHead(200, hdr);
          return res.end(buf);
        }
        return sendJson(res, 404, { error: 'not found' });
      }
      return sendJson(res, 404, { error: 'unknown api' });
    } catch (e) {
      // Если ответ уже начат (стрим скачивания/статика), sendJson() внутри
      // catch бросил бы ERR_HTTP_HEADERS_SENT → снова rejected promise у
      // async-обработчика и падение процесса. Просто закрываем ответ.
      // Сам catch тоже не должен бросать (сокет мог быть уже уничтожен).
      try {
        if (res.headersSent) {
          try { res.end(); } catch (e2) { /* сокет уже закрыт */ }
          return;
        }
        const st413 = (e && (e.code === 'too_large' || e.status === 413)) ? 413 : 500;
        return sendJson(res, st413, { error: String(e && e.message || e) });
      } catch (e2) {
        try { res.destroy(); } catch (e3) { /* noop */ }
      }
    }
  });
  // Закрытие сервера (тесты/перезапуск): сбросить буферы на диск, снять
  // таймеры и отписать exit-хук — иначе createApp в одном процессе копил
  // слушатели и карты trsBuf.
  server.on('close', () => {
    trsExitFns.delete(trsFlushOnExit);
    trsShutdown();
    clearInterval(uiSweepTimer);
    uiCancelGone();
    // 0.91 (P-1..P-4): гасим фоновые дочерние процессы/задачи при закрытии
    // сервера — process-overlay PowerShell, batch, autotr, restore-задания.
    try {
      if (overlayTopmost && overlayTopmost.exitCode === null && !overlayTopmost.killed) overlayTopmost.kill();
    } catch (e) { /* noop */ }
    overlayTopmost = null;
    try { batch.stop(); } catch (e) { /* noop */ }
    try { autotr.stopAll(); } catch (e) { /* noop */ }
    try {
      for (const j of restoreJobs.values()) {
        if (j && j.state === 'running') j.cancel = true;
      }
    } catch (e) { /* noop */ }
  });

  return { server, config, library, session, trs, translateForGame, batch, overlay, mapper, cheats, mveval, glossary, renpyVars, collections, fm, inspector, autotr, ensureGameLang, resolveFromLang, hookTokenFor };
}

function openBrowser(url, mode) {
  // : интерфейс по умолчанию открывается отдельным окном
  // приложения (Edge/Chrome --app — без вкладок и адресной строки),
  // а не вкладкой браузера. Фолбэк — системный браузер.
  // Принудительно вкладка: config.uiMode='browser' или OT_UI_MODE=browser.
  const m = mode || process.env.OT_UI_MODE || 'window';
  if (m !== 'browser') {
    try {
      if (appwindow.openAppWindow(url)) return;
    } catch (e) { /* фолбэк ниже */ }
  }
  try {
    let ch = null;
    if (process.platform === 'win32') {
      ch = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      ch = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else {
      ch = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    // Ошибка запуска приходит событием 'error' — без обработчика она роняет
    // процесс сервера (как в appwindow.js).
    if (ch) { ch.on('error', () => { /* браузер не запустился */ }); ch.unref(); }
  } catch (e) { /* не критично */ }
}

// Обновить уже установленные файлы хуков в папках игр библиотеки (MV/MZ/NW):
// игра, запущенная напрямую (двойной клик по exe в проводнике), тоже должна
// получать свежий хук — иначе новые возможности (меню/выборы/drawText) в ней
// не работают до первого запуска через OpenTranslator.
function refreshInstalledHooks(app) {
  let n = 0;
  try {
    const readSrc = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel)); } catch (e) { return null; } };
    const mvSrc = readSrc('hooks/mv/ot_hook.js');
    const nwSrc = readSrc('hooks/nw/ot_hook.js');
    const rgssSrc = readSrc('hooks/rgss/ot_hook.rb');
    const renpySrc = readSrc('hooks/renpy/ot_hook.rpy');
    if (!mvSrc && !nwSrc && !rgssSrc && !renpySrc) return 0;
    for (const g of app.library.list()) {
      if (!g.exe) continue;
      const dir = path.dirname(g.exe);
      // Файл запуска StartWithTool.bat — если его нет у игры библиотеки, создаём
      // (раньше он делался только при добавлении/запуске через программу).
      try {
        const batMissing = !fs.existsSync(path.join(dir, 'StartWithTool.bat')) ||
          !fs.existsSync(path.join(dir, 'RemoveOpenTranslator.bat'));
        // Только если инструмент в игре есть: иначе после RemoveOpenTranslator.bat
        // эти файлы появлялись бы снова в течение минуты.
        const installed = ['', 'www/js', 'js', 'www', '_OtScripts', 'game']
          .some(d => fs.existsSync(path.join(dir, d, 'ot_hook_config.json'))) ||
          fs.existsSync(path.join(dir, 'ot-tr')) || fs.existsSync(path.join(dir, 'StartWithTool.bat'));
        if (batMissing && installed && fs.existsSync(g.exe)) {
          launchLib.generateBat(g.exe, ROOT, 0);
          n++;
        }
      } catch (e) { /* папка read-only и т.п. */ }
      // Все движки с файловым хуком (MV/MZ/NW — в web-каталоге, RGSS — ruby
      // в _OtScripts, Ren'Py — ot_hook.rpy в game): обновляем установленные.
      const pairs = [];
      for (const web of [path.join(dir, 'www'), dir]) {
        pairs.push([mvSrc, path.join(web, 'js', 'ot_hook.js')], [nwSrc, path.join(web, 'ot_hook.js')]);
      }
      pairs.push([rgssSrc, path.join(dir, '_OtScripts', 'ot_hook.rb')], [renpySrc, path.join(dir, 'game', 'ot_hook.rpy')]);
      {
        for (const [src, dst] of pairs) {
          if (!src) continue;
          try {
            if (!fs.existsSync(dst)) continue;
            const cur = fs.readFileSync(dst);
            if (cur.length !== src.length || !cur.equals(src)) { fs.writeFileSync(dst, src); n++; }
            // Конфиг автозапуска моста рядом с хуком (otDir + nodeExe).
            launchLib.writeHookConfig(path.dirname(dst), ROOT, g.exe);
          } catch (e) { /* пропускаем игру */ }
        }
      }
    }
  } catch (e) { /* не критично */ }
  return n;
}

// Перезапуск сервера из UI: поднимаем новый процесс с теми же аргументами,
// кроме --launch (перезапуск сервера не должен заново запускать игру) и с
// --no-browser (окно программы уже открыто). Новый процесс ждёт
// OT_RESTART_DELAY мс перед listen — старый успевает освободить порт.
function restartServerProcess() {
  const args = process.argv.slice(1).filter(a => !/^--launch=/.test(a));
  if (!args.includes('--no-browser')) args.push('--no-browser');
  try {
    const ch = spawn(process.execPath, args, {
      cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
      env: Object.assign({}, process.env, { OT_RESTART_DELAY: '800' })
    });
    ch.on('error', () => { /* не поднялся — UI покажет недоступность */ });
    ch.unref();
  } catch (e) { /* noop */ }
}

function main() {
  // Отложенный старт после перезапуска сервера (см. restartServerProcess).
  const restartDelay = parseInt(process.env.OT_RESTART_DELAY || '', 10);
  if (restartDelay > 0) {
    delete process.env.OT_RESTART_DELAY;
    setTimeout(main, Math.min(restartDelay, 10000));
    return;
  }
  const args = parseArgv(process.argv.slice(2));
  let app = null;
  // Остановка сервера при закрытии окна программы (последний UI-клиент ушёл).
  function stopServer() {
    try { if (app && app.server.close) app.server.close(); } catch (e) { /* noop */ }
    try { if (app && app.server.closeAllConnections) app.server.closeAllConnections(); } catch (e) { /* noop */ }
    setTimeout(() => process.exit(0), 150);
  }
  app = createApp({
    onAllUiClosed: stopServer,
    onRestart: () => {
      // Ответ /api/server/restart уже отправлен: поднимаем новый процесс и выходим.
      restartServerProcess();
      try { if (app.server.close) app.server.close(); } catch (e) { /* noop */ }
      setTimeout(() => process.exit(0), 120);
    }
  });
  const port = args.port || envPort() || app.config.get('port') || 37883;
  // 0.91 (P-3): корректный выход по SIGINT/SIGTERM — закрыть сервер (сброс
  // TRS-буфера в server.on('close')), погасить фоновые задачи, выйти.
  for (const sig of ['SIGINT', 'SIGTERM']) {
    try {
      process.once(sig, () => {
        console.log('[server] получен ' + sig + ' — завершение');
        try { app.server.close(); } catch (e) { /* noop */ }
        try { if (app.server.closeAllConnections) app.server.closeAllConnections(); } catch (e) { /* noop */ }
        setTimeout(() => process.exit(0), 150);
      });
    } catch (e) { /* noop */ }
  }

  app.server.on('error', e => {
    if (e.code === 'EADDRINUSE' && args.launch) {
      // Сервер уже работает (или порт держит оригинал Ot) —
      // делегируем запуск работающему серверу и выходим.
      launchLib.postLaunch(port, args.launch).then(ok => {
        if (ok) {
          console.log('OpenTranslator: запуск делегирован работающему серверу на порту ' + port);
          // Сервер уже был запущен — игру он запустил, но окно интерфейса в
          // этом пути никто не открывал (StartWithTool.bat → запуск игры без
          // окна программы). Открываем окно (или активируем уже открытое).
          let waiting = false;
          if (!args.noBrowser && app.config.get('autoOpenBrowser') !== false) {
            try { openBrowser('http://127.0.0.1:' + port, app.config.get('uiMode') || 'window'); waiting = true; } catch (e) { /* ignore */ }
          }
          // openAppWindow() запускает окно асинхронно (сначала HTTP-проверка
          // уже открытого окна на CDP-порту, потом spawn). Немедленный
          // process.exit() убил бы этот путь — даём ему 2.5 с.
          if (waiting) setTimeout(() => process.exit(0), 2500); else process.exit(0);
          return;   // не проваливаемся в ветку «/api/launch не ответил»
        }
        console.error('Порт ' + port + ' занят, но /api/launch не ответил. Возможно, это оригинал Ot — запустите с --port=38000.');
        process.exit(1);
      });
      return;
    }
    console.error('Ошибка сервера:', e.message);
    process.exit(1);
  });

  app.server.listen(port, '127.0.0.1', () => {
    console.log('OpenTranslator: http://127.0.0.1:' + port);
    // 0.89 QA-раунд 4: хуки получают фактический порт сервера (даже при --port=N).
    try { launchLib.setBridgePort(port); } catch (e) { /* noop */ }
    // Свежие хуки — во все игры библиотеки, где они уже стоят (запуск напрямую
    // из проводника тоже должен видеть новые переводы меню/выборов).
    try { const n = refreshInstalledHooks(app); if (n) console.log('Обновлены хуки в папках игр: ' + n); } catch (e) { /* noop */ }
    // Периодическая досинхронизация: хук в папке игры всегда актуален, даже
    // если игру запускают напрямую (двойной клик по exe), а не из приложения.
    const hookSyncTimer = setInterval(() => { try { refreshInstalledHooks(app); } catch (e) { /* noop */ } }, 60000);
    if (hookSyncTimer.unref) hookSyncTimer.unref();
    if (args.launch) {
      if (!fs.existsSync(args.launch)) {
        console.error('Игра не найдена: ' + args.launch);
        process.exit(1);
      }
      let hooked = false;
      try { hooked = !!launchLib.installMvHook(args.launch, ROOT); } catch (e) { /* не MV/MZ */ }
      let fontEngine = hooked ? 'mv' : null;
      if (!hooked) { try { if (launchLib.installRenpyHook(args.launch, ROOT)) fontEngine = 'renpy'; } catch (e) { /* не renpy */ } }
      if (!hooked) { try { launchLib.installNwHook(args.launch, ROOT); } catch (e) { /* не nw */ } }
      // ВАЖНО: не перезаписываем `hooked` результатом Unity-хука — ниже
      // `engineKind = hooked ? 'mv' : ''` (см. /api/launch).
      if (!hooked) { try { launchLib.installUnityHook(args.launch, ROOT); } catch (e) { /* не unity mono */ } }
      // Unity IL2CPP: MelonLoader-рантайм + прокси + мод + диагностика.
      // Вызывается после unity-хука (обе ветки launch).
      let il2cppHookCli = null;
      try { il2cppHookCli = launchLib.installIl2CppHook(args.launch, ROOT); } catch (e) { /* не unity il2cpp */ }
      if (il2cppHookCli) {
        console.log('Unity IL2CPP-хук: MelonLoader ' + (il2cppHookCli.mlRuntimeOk ? 'на месте' : 'НЕ найден') +
          ', прокси=' + (il2cppHookCli.proxyKind || (il2cppHookCli.proxyBlocked ? 'ЗАБЛОКИРОВАН (winhttp+version заняты)' : 'нет')) +
          ', мод=' + (il2cppHookCli.modInstalled ? 'да' : 'НЕТ') +
          ', Il2CppAssemblies=' + (il2cppHookCli.assembliesCached ? 'кэш' : 'первый запуск (генерация 20-120 с)'));
      }
      // Wolf RPG: серверный хук (рабочий каталог ot-tr/wolf/ + маркер).
      try { launchLib.installWolfHook(args.launch, ROOT); } catch (e) { /* не wolf */ }
      // KiriKiri/KAG3: init-хуки addAutoPath("ot-tr/") (loose-перевод из xp3).
      try { launchLib.installKrkrHook(args.launch, ROOT); } catch (e) { /* не krkr */ }
      // Язык игры (per-game override) и запись библиотеки — ДО импорта
      // документа: иначе записи кэша из ManualTransFile получат дефолтный
      // from и живой перевод (с record.fromLang) их не найдёт (см. /api/launch).
      const gameRec = app.library.list().find(g => g.exe === args.launch) || null;
      if (gameRec) { try { app.ensureGameLang(gameRec); } catch (e) { /* не критично */ } }
      try { launchLib.importTrsDocForGame(args.launch, app.trs, app.resolveFromLang(args.launch), app.config.get('toLang')); } catch (e) { /* без документа */ }
      try { launchLib.backupSaves(args.launch, ROOT); } catch (e) { /* без сейвов */ }
      try { launchLib.generateBat(args.launch, ROOT, port); } catch (e) { /* ignore */ }
      let launchExe = args.launch;
      let launchArgs = '';
      let launchCwd = null;
      let launchGameExe = null;
      // : тип движка для env локали ('mv' покрывает и MZ).
      let engineKind = hooked ? 'mv' : '';
      try {
        const rgss = launchLib.installRgssHook(args.launch, ROOT);
        if (rgss) {
          fontEngine = 'rgss';
          engineKind = 'rgss';
          const mk = launchLib.findMkxp(ROOT);
          if (mk) { launchExe = mk; launchArgs = ''; launchCwd = rgss.gameRoot; launchGameExe = args.launch; }
        }
      } catch (e) { /* не RGSS */ }
      // : env эмуляции локали (OT_FORCE_LOCALE + LANG).
      // (gameRec и ensureGameLang уже выполнены выше — до импорта документа.)
      const localeEnv = localeLib.localeEnvForGame(engineKind, gameRec, app.config);
      // : шрифты per-engine + размер/семейство (StartWithTool.bat
      // ходит сюда): resolveFontConfig — глобальный config.font + per-game
      // override в записи библиотеки. Никогда не бросает.
      const fontCfg = fontsLib.resolveFontConfig(app.config, gameRec);
      try { fontsLib.installFontPack(args.launch, ROOT, fontEngine, fontCfg); } catch (e) { /* шрифты — опция */ }
      // Godot: patch-pck overlay — ot-tr/patch.pck
      // => --main-pack в аргументах запуска (StartWithTool.bat ходит сюда).
      if (launchExe === args.launch) {
        try { launchArgs += launchLib.godotMainPackArgs(args.launch); } catch (e) { /* не godot */ }
        // 0.87-фикс (аудит): Godot шов B (in-place .pck) и в CLI-запуске.
        try { launchLib.godotInplaceSeam(args.launch); } catch (e) { /* не godot / нет маркера */ }
        // UE: patch-pak overlay — копия ot-tr/ue/patch.pak
        // в Content/Paks как OpenTranslator_1_P.pak (StartWithTool.bat ходит сюда).
        try { launchArgs += launchLib.uePatchArgs(args.launch); } catch (e) { /* не UE */ }
      }
      const pid = launchLib.launchGame(launchExe, launchArgs, launchCwd, launchGameExe,
        Object.assign({
          OT_BRIDGE: 'http://127.0.0.1:' + port,
          OT_HOOK_TOKEN: app.hookTokenFor(args.launch), // 0.87/T-05: токен моста (заголовок X-OT-Hook)
          OT_OVERLAY: '1',
          // : масштаб шрифта (%) — MV-хук масштабирует
          // Bitmap.prototype.fontSize (hooks/mv/ot_hook.js).
          OT_FONT_SCALE: String(fontCfg.fontScale),
          // : путь к файлу читов (StartWithTool.bat ходит сюда).
          OT_CHEAT_FILE: app.cheats.fileFor(args.launch)
        }, bgLib.backgroundEnv(app.config, ROOT, port), localeEnv),
        // 0.91 (B6): закрытие игры (в т.ч. запущенной через StartWithTool.bat) →
        // останов автоперевода.
        { onExit: () => { try { app.autotr.onGameExit(args.launch); } catch (eOn) { /* noop */ } } });
      console.log('Игра запущена, pid=' + pid);
      // 0.87: автоперевод всего текста при запуске (в т.ч. через StartWithTool.bat).
      try { if (app.config.get('autoTranslateOnLaunch') !== false) app.autotr.start(args.launch); } catch (e) { /* noop */ }
      // История запусков (сортировка «По недавним запускам»): в /api/launch
      // lastLaunch пишется, а тут (StartWithTool.bat → --launch) его не было,
      // и запуски через bat в истории не отмечались.
      if (gameRec) { try { app.library.update(gameRec.id, { lastLaunch: Date.now() }); } catch (e) { /* noop */ } }
      // Файл запуска (StartWithTool.bat) — заодно открываем окно приложения
      // на этой игре: ?game=<id> выбирает её в библиотеке и грузит её словарь.
      if (!args.noBrowser && app.config.get('autoOpenBrowser') !== false) {
        try {
          openBrowser('http://127.0.0.1:' + port + (gameRec ? '/?game=' + encodeURIComponent(gameRec.id) : ''),
            app.config.get('uiMode') || 'window');
        } catch (e) { /* ignore */ }
      }
    } else if (!args.noBrowser && app.config.get('autoOpenBrowser') !== false) {
      // : окно приложения (uiMode: 'window' — дефолт; 'browser' — вкладка).
      openBrowser('http://127.0.0.1:' + port, app.config.get('uiMode') || 'window');
    }
  });
}

if (require.main === module) main();

module.exports = { createApp, parseArgv };