'use strict';
// ============================================================
// OpenTranslator — запуск игр и launcher-файлы.
// У оригинала запуск идёт через сгенерированный StartWithTool.bat
// в папке игры, который дёргает Ot.exe --launch=<exe>.
// Здесь то же самое, но bat зовёт node + наш index.js --launch=<exe>:
//   - если сервер уже работает (порт занят) — bat отправляет ему
//     POST /api/launch и выходит;
//   - если нет — поднимает сервер сам и запускает игру.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const wolfLib = require('./wolf');
const fontsLib = require('./fonts');

// Установить хук RPG Maker MV/MZ: скопировать hooks/mv/ot_hook.js
// в js/ игры и добавить script-строку в index.html (бэкап .otbak).
// Понимает обе раскладки: MV (www/...) и MZ (плоская, index.html в корне).
function installMvHook(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  let webDir = null;
  for (const cand of [path.join(gameRoot, 'www'), gameRoot]) {
    // Маркеры MV/MZ: core-скрипты движка. js/main.js сам по себе есть и у
    // NW.js HTML-игр — без маркеров MV/MZ хук не ставим (иначе ложное срабатывание).
    const isMv = fs.existsSync(path.join(cand, 'js', 'rpg_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_core.js'));
    if (fs.existsSync(path.join(cand, 'index.html')) &&
        fs.existsSync(path.join(cand, 'js', 'main.js')) && isMv) { webDir = cand; break; }
  }
  if (!webDir) return null;
  const src = path.join(otDir, 'hooks', 'mv', 'ot_hook.js');
  if (!fs.existsSync(src)) return null;
  fs.copyFileSync(src, path.join(webDir, 'js', 'ot_hook.js'));
  writeHookConfig(path.join(webDir, 'js'), otDir, gameExe);
  const idxPath = path.join(webDir, 'index.html');
  let html = fs.readFileSync(idxPath, 'utf8');
  if (!html.includes('ot_hook.js')) {
    const bak = idxPath + '.otbak';
    // Тега хука нет — это чистый файл игры (в т.ч. после обновления):
    // бэкап обновляем, иначе удаление вернуло бы старую версию.
    fs.writeFileSync(bak, html, 'utf8');
    const lines = html.split('\n');
    const out = [];
    const HOOK_TAG = '    <script type="text/javascript" src="js/ot_hook.js"></script>';
    let inserted = false;
    for (const ln of lines) {
      if (!inserted && /src\s*=\s*["']js\/main\.js["']/.test(ln)) {
        out.push(HOOK_TAG);          // перед main.js (MV-загрузчик)
        out.push(ln);
        inserted = true;
      } else {
        out.push(ln);
        if (!inserted && /^<body[^>]*>\s*$/i.test(ln.trim())) {
          out.push(HOOK_TAG);        // либо сразу после <body ...>
          inserted = true;
        }
      }
    }
    if (!inserted) out.push('    <script type="text/javascript" src="js/ot_hook.js"></script>');
    fs.writeFileSync(idxPath, out.join('\n'), 'utf8');
  }
  return path.join(webDir, 'js', 'ot_hook.js');
}

// Хук RGSS (XP/VX/VXAce): Ruby-скрипт в _OtScripts/ + конфиг mkxp
// с postloadScript (как preload-механизм оригинального Ot).
// Возвращает {config, gameRoot} или null (не RGSS-игра).
// --- RGSS: лаунчер вместо оригинального exe --------------------------------
// Прямой запуск (ярлык/двойной клик по Game.exe) запускает родной RGSS
// Player — хук mkxp-z при этом не грузится. Ставим вместо exe заглушку
// ot_rgss_launcher.exe (оригинал → <exe>.otorig): она читает
// _OtScripts/ot_launch.txt и запускает mkxp-z в каталоге игры с OT_GAME_EXE.
// Так перевод работает и при запуске без программы/лаунчера.
function isOtRgssLauncher(exe) {
  try {
    const b = fs.readFileSync(exe);
    if (b.length > 20000000) return false;
    return b.indexOf(Buffer.from('OTRGSSLAUNCHER-OT', 'utf16le')) >= 0 ||
           b.indexOf(Buffer.from('OTRGSSLAUNCHER-OT', 'latin1')) >= 0;
  } catch (e) { return false; }
}

function installRgssLauncher(gameExe, otDir) {
  try {
    const mk = findMkxp(otDir);
    if (!mk) return false;
    const src = path.join(otDir, 'runtime', 'rgss-launcher', 'ot_rgss_launcher.exe');
    if (!fs.existsSync(src)) return false;
    const orig = gameExe + '.otorig';
    if (!fs.existsSync(orig) && !isOtRgssLauncher(gameExe)) {
      fs.renameSync(gameExe, orig);
      try { fs.copyFileSync(src, gameExe); }
      catch (e) { try { fs.renameSync(orig, gameExe); } catch (e2) { /* noop */ } return false; }
    }
    const dir = path.join(path.dirname(gameExe), '_OtScripts');
    fs.mkdirSync(dir, { recursive: true });
    const txt = 'mkxp=' + mk + '\ncwd=' + path.dirname(gameExe) + '\ngameexe=' + gameExe + '\n';
    fs.writeFileSync(path.join(dir, 'ot_launch.txt'), txt, 'utf8');
    return true;
  } catch (e) { return false; }
}

// 0.87-фикс (аудит): mkxp.json игры может содержать комментарии (mkxp-z их
// допускает) — строгий JSON.parse падал, и настройки игры в mkxp.json терялись
// при перезаписи. Снимаем // и /* */ вне строк, затем хвостовые запятые;
// при неудаче — null (вызывающий берёт {}).
function parseJsonLoose(text) {
  const src = String(text == null ? '' : text);
  try { return JSON.parse(src); } catch (e) { /* пробуем мягче */ }
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') {
        if (i + 1 < src.length) { out += src[i + 1]; i += 2; continue; }
      } else if (c === '"') { inStr = false; }
      i++;
      continue;
    }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  out = out.replace(/,\s*([}\]])/g, '$1');
  try { return JSON.parse(out); } catch (e2) { return null; }
}

// Пути RTP для mkxp-z: валидные из конфига игры + установленный на Windows
// RTP (Common Files\Enterbrain\RGSS*). Несуществующие и мобильные пути отбрасываются.
function rgssRtpPaths(rgssVer, origCfg) {
  const out = [];
  const add = (p) => {
    const str = String(p == null ? '' : p).trim();
    if (!str) return;
    if (/^\/(storage|data)\//.test(str)) return; // Android-пути MTool
    let ok = false;
    try { ok = fs.existsSync(str) && fs.statSync(str).isDirectory(); } catch (e) { ok = false; }
    if (!ok) return;
    const norm = str.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!out.includes(norm)) out.push(norm);
  };
  const origRtp = (origCfg && Array.isArray(origCfg.RTP)) ? origCfg.RTP : [];
  for (const p of origRtp) add(p);
  const roots = [];
  for (const env of ['ProgramFiles(x86)', 'ProgramFiles']) {
    try { if (process.env[env]) roots.push(path.join(process.env[env], 'Common Files', 'Enterbrain')); } catch (e) { /* noop */ }
  }
  const SUB = { 1: ['RGSS', 'Standard'], 2: ['RGSS2', 'RPGVX'], 3: ['RGSS3', 'RPGVXAce'] };
  const sub = SUB[rgssVer] || SUB[3];
  for (const r of roots) add(path.join(r, sub[0], sub[1]));
  return out;
}
function installRgssHook(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  const dataDir = path.join(gameRoot, 'Data');
  if (!fs.existsSync(dataDir)) return null;
  let hasRx = false;
  let hasRxVdata2 = false;
  let rgssVer = 3;
  try {
    const files = fs.readdirSync(dataDir);
    hasRx = files.some(f => /\.(rvdata2?|rxdata)$/i.test(f));
    hasRxVdata2 = files.some(f => /\.rvdata2$/i.test(f));
    // версия RGSS по типам данных: rxdata — XP (1), rvdata — VX (2), rvdata2 — VX Ace (3)
    if (files.some(f => /\.rvdata2$/i.test(f))) rgssVer = 3;
    else if (files.some(f => /\.rvdata$/i.test(f))) rgssVer = 2;
    else if (files.some(f => /\.rxdata$/i.test(f))) rgssVer = 1;
  } catch (e) { return null; }
  if (!hasRx) return null;
  const src = path.join(otDir, 'hooks', 'rgss', 'ot_hook.rb');
  if (!fs.existsSync(src)) return null;
  const dir = path.join(gameRoot, '_OtScripts');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, path.join(dir, 'ot_hook.rb'));
  writeHookConfig(dir, otDir, gameExe);
  // mkxp-z читает конфиг mkxp.json из cwd (каталога игры) — позиционный
  // аргумент игнорируется. Поэтому мержим наш хук в postloadScript игры
  // (бэкап оригинала — mkxp.json.otbak), а путь отдаём и аргументом.
  const HOOK_REL = '_OtScripts/ot_hook.rb';
  const mkxpCfgPath = path.join(gameRoot, 'mkxp.json');
  let raw = null;
  try { raw = fs.readFileSync(mkxpCfgPath, 'utf8'); } catch (e) { raw = null; }
  let cfgObj = {};
  try {
    const parsed = parseJsonLoose(raw || '{}');
    // mkxp.json может содержать не объект (null/массив/строка) — битый
    // конфиг не должен ронять установку хука.
    cfgObj = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  } catch (e) { cfgObj = {}; }
  if (!Array.isArray(cfgObj.preloadScript)) cfgObj.preloadScript = [];
  if (!Array.isArray(cfgObj.postloadScript)) cfgObj.postloadScript = [];
  // rgssVersion: 0 (авто-определение) у mkxp-z иногда ошибается (RGSS3-игра
  // под RGSS1-биндингами виснет, скрипты не исполняются). rvdata2 = VX Ace = 3.
  cfgObj.rgssVersion = rgssVer;   // 1 = XP, 2 = VX, 3 = VX Ace (см. данные выше)
  // 0.89 QA-раунд 4: RTP. Мобильный mkxp.json указывает на /storage/emulated/0/…
  // (на Windows такого пути нет), но игры, которым нужен установленный RTP
  // (VX Ace: Graphics/Tilesets/World_A1 и т.п.), без него падают в Scene_Map.
  // Оставляем существующие валидные пути и добавляем RTP из Common Files\Enterbrain.
  {
    let origCfg = cfgObj;
    try {
      const bakP = mkxpCfgPath + '.otbak';
      if (fs.existsSync(bakP)) {
        const pj = parseJsonLoose(fs.readFileSync(bakP, 'utf8'));
        if (pj && typeof pj === 'object' && !Array.isArray(pj)) origCfg = pj;
      }
    } catch (e) { /* используем текущий конфиг */ }
    cfgObj.RTP = rgssRtpPaths(rgssVer, origCfg);
    cfgObj.midiSoundFont = '';
    try {
      const origFont = String((origCfg && origCfg.midiSoundFont) || '');
      if (origFont && !/^\/storage\//.test(origFont) && fs.existsSync(origFont)) cfgObj.midiSoundFont = origFont;
    } catch (e) { /* noop */ }
  }
  // Хук в preload: поток-ожидалка патчит Game_Message, когда он появится.
  // Наследованный preload-список оригинала (win32ext-*-wrap.rb и пр.)
  // рассчитан на мобильный mkxp и роняет игру (libtktk_bitmap.so) —
  // заменяем список только нашим хуком.
  cfgObj.preloadScript = [HOOK_REL];
  cfgObj.postloadScript = [];
  if (raw !== null) {
    const bak = mkxpCfgPath + '.otbak';
    // Конфиг без нашего хука — оригинал (возможно, после обновления игры).
    if (!fs.existsSync(bak) || !raw.includes('_OtScripts/ot_hook.rb')) fs.writeFileSync(bak, raw, 'utf8');
  }
  cfgObj.execName = 'OtGame';
  // stdlib mkxp-z (net/http и пр.) не в дефолтном load path — добавляем
  // абсолютным путём из rubyLoadpath, иначе require падает LoadError.
  const stdlibDir = path.join(otDir, 'runtime', 'mkxp-z', 'stdlib');
  if (fs.existsSync(stdlibDir)) {
    if (!Array.isArray(cfgObj.rubyLoadpath)) cfgObj.rubyLoadpath = [];
    const sp = stdlibDir.replace(/\\/g, '/');
    // Пути от прежних расположений программы не копим.
    cfgObj.rubyLoadpath = cfgObj.rubyLoadpath.filter(p => p === sp || !/runtime\/mkxp-z\/stdlib$/.test(String(p)));
    if (!cfgObj.rubyLoadpath.includes(sp)) cfgObj.rubyLoadpath.push(sp);
  }
  // Game.ini игры — UTF-16LE, а INI-парсер mkxp-z его не читает
  // (game.scripts пуст → RGSS-поток виснет, preload не исполняется).
  // Пишем отдельный OtGame.ini (ASCII) для mkxp-z; нативный Game.exe
  // продолжает читать свой Game.ini.
  const iniPath = path.join(gameRoot, 'OtGame.ini');
  const INI_BY_VER = {
    1: { scripts: 'Data/Scripts.rxdata', lib: 'System/RGSS104E.dll' },
    2: { scripts: 'Data/Scripts.rvdata', lib: 'System/RGSS202E.dll' },
    3: { scripts: 'Data/Scripts.rvdata2', lib: 'System/RGSS301.dll' }
  };
  const iv = INI_BY_VER[rgssVer] || INI_BY_VER[3];
  const iniBody = '[Game]\r\nTitle=Ot\r\nScripts=' + iv.scripts + '\r\nRTP=\r\nLibrary=' + iv.lib + '\r\n';
  fs.writeFileSync(iniPath, iniBody, 'utf8');
  fs.writeFileSync(mkxpCfgPath, JSON.stringify(cfgObj, null, 1), 'utf8');
  // mkxp-z читает конфиг из каталога своего exe (не cwd): пишем мерженый
  // конфиг и туда, с явным gameFolder на игру. Бэкап зип-дефолта — один раз.
  const playerDir = path.join(otDir, 'runtime', 'mkxp-z');
  const playerCfg = path.join(playerDir, 'mkxp.json');
  if (fs.existsSync(playerDir)) {
    try {
      // Бэкап зип-дефолта — только если файл реально есть: иначе copyFileSync
      // бросал ENOENT и мерженый конфиг в runtime не записывался вовсе.
      if (fs.existsSync(playerCfg) && !fs.existsSync(playerCfg + '.zipdefault')) {
        fs.copyFileSync(playerCfg, playerCfg + '.zipdefault');
      }
      const pCfg = Object.assign({}, cfgObj, { gameFolder: gameRoot.replace(/\\/g, '/') });
      fs.writeFileSync(playerCfg, JSON.stringify(pCfg, null, 1), 'utf8');
    } catch (e) { /* runtime не установлен — не страшно */ }
  }
  // Лаунчер вместо exe: прямой запуск Game.exe → mkxp-z + хук.
  try { installRgssLauncher(gameExe, otDir); } catch (e) { /* лаунчер — опция */ }
  const cfgPath = mkxpCfgPath;
  return { config: cfgPath, gameRoot: gameRoot };
}

// Путь к плееру mkxp-z (runtime/mkxp-z/Game.x86_64.exe), если он установлен.
function findMkxp(otDir) {
  const p = path.join(otDir, 'runtime', 'mkxp-z', 'Game.x86_64.exe');
  return fs.existsSync(p) ? p : null;
}

// Хук NW.js/HTML-игр: тег после <body> в index.html + копия hook-файла.
// Детект: index.html в корне игры или в www/; не MV/MZ (нет js/rpg_objects.js,
// rmmz_objects.js, rmmz_core.js), не Ren'Py (нет renpy/ и game/*.rpy).
// package.json НЕ требуется — хук покрывает и html5/electron-сборки.
function installNwHook(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  let webDir = null;
  for (const cand of [gameRoot, path.join(gameRoot, 'www')]) {
    if (!fs.existsSync(path.join(cand, 'index.html'))) continue;
    const isMv = fs.existsSync(path.join(cand, 'js', 'rpg_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_core.js'));
    const isRenpy = fs.existsSync(path.join(gameRoot, 'renpy')) ||
                    fs.existsSync(path.join(gameRoot, 'game', 'script.rpy'));
    if (isMv || isRenpy) continue;
    webDir = cand;
    break;
  }
  if (!webDir) return null;
  const src = path.join(otDir, 'hooks', 'nw', 'ot_hook.js');
  if (!fs.existsSync(src)) return null;
  const dst = path.join(webDir, 'ot_hook.js');
  fs.copyFileSync(src, dst);
  writeHookConfig(webDir, otDir, gameExe);
  const idxPath = path.join(webDir, 'index.html');
  let html = fs.readFileSync(idxPath, 'utf8');
  if (!html.includes('ot_hook.js')) {
    const bak = idxPath + '.otbak';
    // Тега хука нет — это чистый файл игры (в т.ч. после обновления):
    // бэкап обновляем, иначе удаление вернуло бы старую версию.
    fs.writeFileSync(bak, html, 'utf8');
    const lines = html.split('\n');
    const out = [];
    let inserted = false;
    for (const ln of lines) {
      out.push(ln);
      if (!inserted && /^<body[^>]*>\s*$/i.test(ln.trim())) {
        out.push('    <script type="text/javascript" src="ot_hook.js"></script>');
        inserted = true;
      }
    }
    if (!inserted) out.push('    <script type="text/javascript" src="ot_hook.js"></script>');
    fs.writeFileSync(idxPath, out.join('\n'), 'utf8');
  }
  return dst;
}

// Бэкап сохранений перед запуском: каталоги Save/saves/savedata и
// файлы Save*.{rxdata,rvdata,rvdata2}, *.lsd, *.lcd, *.sav, *.ksd, *.kdt, *.kep
// копируются в data/backups/<key>/<timestamp>/; хранится 5 последних снапшотов.
function backupSaves(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  const key = crypto.createHash('sha1').update(gameExe.toLowerCase()).digest('hex').slice(0, 12);
  const dstRoot = path.join(otDir, 'data', 'backups', key);
  const found = [];
  for (const d of ['Save', 'saves', 'savedata', 'SaveData']) {
    const p = path.join(gameRoot, d);
    try { if (fs.statSync(p).isDirectory()) found.push(p); } catch (e) { /* нет */ }
  }
  let ents = [];
  try { ents = fs.readdirSync(gameRoot); } catch (e) { return null; }
  const res = [/^Save\d+\.(rxdata|rvdata|rvdata2)$/i, /\.lsd$/i, /\.lcd$/i, /\.sav$/i, /\.ksd$/i, /\.kdt$/i, /\.kep$/i];
  for (const f of ents) if (res.some(re => re.test(f))) found.push(path.join(gameRoot, f));
  if (!found.length) return null;
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  // Два бэкапа в одну миллисекунду не должны сливаться в один снапшот.
  let dst = path.join(dstRoot, ts);
  for (let i = 1; fs.existsSync(dst); i++) dst = path.join(dstRoot, ts + '-' + i);
  fs.mkdirSync(dst, { recursive: true });
  for (const p of found) {
    try {
      if (fs.statSync(p).isDirectory()) fs.cpSync(p, path.join(dst, path.basename(p)), { recursive: true });
      else fs.copyFileSync(p, path.join(dst, path.basename(p)));
    } catch (e) { /* пропускаем недочитаемые */ }
  }
  const snaps = fs.readdirSync(dstRoot).sort();
  for (const s of snaps.slice(0, Math.max(0, snaps.length - 5))) {
    fs.rmSync(path.join(dstRoot, s), { recursive: true, force: true });
  }
  return dst;
}

// Установить хук Ren'Py в папку игры (аналог patch.rpy у оригинала).
// Копируется, если отсутствует или отличается от нашего.
// Конфиг автозапуска моста: хук при прямом запуске игры (ярлык/exe, без
// программы) сам поднимает сервер: node <otDir>/server/index.js --port=… 
// --no-browser. Пишется рядом с хуком при каждой установке (путь node.exe —
// текущий процесс). Никогда не бросает.
// 0.87-фикс (аудит): параметры моста для прямого запуска игры (ярлык/exe, без
// программы). Хук читает их из ot_hook_config.json: bridge — адрес сервера
// (нестандартный порт), hookToken — токен X-OT-Hook этой игры (иначе после
// того, как сервер уже верифицировал хук при запуске через программу, прямой
// запуск без заголовка получал 403 и перевод не работал).
// 0.89 QA-раунд 4: фактический порт работающего сервера (важно при запуске с
// --port=N: config.json может хранить другой порт, и хуки RGSS/Ren'Py/NW писали
// себе неверный bridge и не находили сервер).
let runtimeBridgePort = 0;
function setBridgePort(p) {
  const n = Number(p) || 0;
  if (n > 0) runtimeBridgePort = n;
}
function hookRuntimeInfo(gameExe) {
  const out = {};
  try {
    const root = path.join(__dirname, '..');
    const dataDir = path.join(root, 'data');
    let port = runtimeBridgePort || 37883;
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
      if (!runtimeBridgePort) port = Number(cfg && cfg.port) || 37883;
    } catch (e) { /* нет конфига — дефолтный порт 37883 */ }
    out.bridge = 'http://127.0.0.1:' + port;
    if (gameExe) {
      try {
        const sec = String(fs.readFileSync(path.join(dataDir, 'hook-secret'), 'utf8')).trim();
        if (/^[a-f0-9]{32,}$/.test(sec)) {
          const norm = String(gameExe).trim().toLowerCase().replace(/\//g, '\\');
          out.hookToken = require('crypto').createHash('sha256').update(sec + '\n' + norm, 'utf8').digest('hex').slice(0, 32);
        }
      } catch (e) { /* секрета ещё нет (сервер не запускался) */ }
    }
  } catch (e) { /* noop */ }
  return out;
}

function writeHookConfig(dir, otDir, gameExe) {
  try {
    const cfg = { otDir: otDir, nodeExe: process.execPath, v: 1 };
    try {
      const rt = hookRuntimeInfo(gameExe);
      if (rt.bridge) cfg.bridge = rt.bridge;
      if (rt.hookToken) cfg.hookToken = rt.hookToken;
    } catch (eRt) { /* без доп-полей */ }
    fs.writeFileSync(path.join(dir, 'ot_hook_config.json'), JSON.stringify(cfg, null, 1), 'utf8');
  } catch (e) { /* папка read-only и т.п. */ }
}

function installRenpyHook(gameExe, otDir) {
  const gameDir = path.dirname(gameExe);
  const gamePath = path.join(gameDir, 'game');
  // Ren'Py: renpy/ рядом или .rpy/.rpyc в game/. Одного существования
  // папки game/ мало — она бывает у игр других движков (ложный хук).
  let hasRpy = false;
  try { hasRpy = fs.readdirSync(gamePath).some(f => /\.rpy[cm]?$/i.test(f)); } catch (e) { hasRpy = false; }
  const isRenpy = fs.existsSync(path.join(gameDir, 'renpy')) || hasRpy;
  if (!isRenpy) return null;
  const src = path.join(otDir, 'hooks', 'renpy', 'ot_hook.rpy');
  const dst = path.join(gameDir, 'game', 'ot_hook.rpy');
  if (!fs.existsSync(src)) return null;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  writeHookConfig(path.dirname(dst), otDir, gameExe);
  const cur = fs.existsSync(dst) ? fs.readFileSync(dst, 'utf8') : null;
  const next = fs.readFileSync(src, 'utf8');
  if (cur === next) return dst;
  fs.writeFileSync(dst, next, 'utf8');
  return dst;
}

// Авто-импорт документа перевода: lastLoadedTrsFile из папки игры
// (открытый формат ManualTransFile*.json — см. FEATURES.md).
function importTrsDocForGame(gameExe, trsCache, from, to) {
  const gameDir = path.dirname(gameExe);
  const lf = path.join(gameDir, 'lastLoadedTrsFile');
  if (!fs.existsSync(lf)) return 0;
  let name = '';
  try { name = fs.readFileSync(lf, 'utf8').trim(); } catch (e) { return 0; }
  if (!name) return 0;
  // Имя документа берётся из файла в папке игры — не даём ему вывести
  // чтение за пределы папки игры ('..', абсолютный путь, чужой диск).
  const inside = (base, rel) => {
    const full = path.resolve(base, rel);
    const r = path.relative(path.resolve(base), full);
    return r && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r) ? full : null;
  };
  let docPath = inside(gameDir, name);
  if (!docPath || !fs.existsSync(docPath)) docPath = inside(path.join(gameDir, 'game'), name);
  if (!docPath || !fs.existsSync(docPath)) return 0;
  let doc;
  try { doc = JSON.parse(fs.readFileSync(docPath, 'utf8')); } catch (e) { return 0; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 0;
  // putMany одним проходом (а не put() на каждую строку — это O(n^2) I/O).
  const entries = [];
  for (const k of Object.keys(doc)) {
    const dst = doc[k];
    if (typeof dst === 'string' && dst) entries.push({ src: k, dst: dst });
  }
  if (!entries.length) return 0;
  trsCache.putMany(gameExe, entries, from, to);
  return entries.length;
}

// Сгенерировать StartWithTool.bat в папке игры. Возвращает путь к bat.
function generateBat(gameExe, otDir, port) {
  const gameDir = path.dirname(gameExe);
  const nodeExe = process.execPath; // абсолютный путь к node.exe этой машины
  const idx = path.join(otDir, 'server', 'index.js');
  // Порт НЕ зашиваем в файл: сервер берёт его из настроек (data/config.json,
  // поле port; по умолчанию 37883). Если порт поменяют в приложении —
  // файл запуска продолжит работать; если сервер уже запущен на этом порту,
  // новый процесс делегирует запуск работающему (EADDRINUSE → postLaunch).
  const helper = path.join(otDir, 'tools', 'launch-hidden.js');
  // Экранирование путей для bat: символ % в литерале set "..." cmd съел бы
  // как переменную (папка «C 100%» → «C 100», игра не находится) → %%.
  const batLit = (v) => String(v).replace(/"/g, '').replace(/%/g, '%%');
  const content = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    'rem Сгенерировано OpenTranslator. Запуск игры через мост перевода.',
    'rem Повторный запуск: просто двойной клик по этому файлу.',
    'set \"NODE_EXE=' + batLit(nodeExe) + '\"',
    'set \"OT_IDX=' + batLit(idx) + '\"',
    'set \"GAME_EXE=' + batLit(gameExe) + '\"',
    'set \"OT_GAME_EXE=%GAME_EXE%\"',
    'rem Сервер стартует скрыто (detached + windowsHide) — окно консоли не остаётся.',
    '\"%NODE_EXE%\" \"' + batLit(helper) + '\" \"%OT_IDX%\" \"%GAME_EXE%\"',
    'if errorlevel 1 pause',
    ''
  ].join('\r\n');
  const batPath = path.join(gameDir, 'StartWithTool.bat');
  fs.writeFileSync(batPath, content, 'utf8');
  // Рядом — файл удаления инструмента из этой игры: откатывает все изменения
  // (хуки/конфиги/перевод: *.otbak → оригинал, ot-tr, лаунчер RGSS и пр.).
  try {
    const rmContent = [
      '@echo off',
      'chcp 65001 >nul',
      'setlocal',
      'rem Сгенерировано OpenTranslator. Удаляет инструмент из этой игры:',
      'rem восстанавливает оригиналы (*.otbak), убирает хуки, конфиги и ot-tr.',
      'set \"NODE_EXE=' + batLit(nodeExe) + '\"',
      'set \"OT_DIR=' + batLit(otDir) + '\"',
      '\"%NODE_EXE%\" \"%OT_DIR%\\tools\\remove-from-game.js\" \"%OT_DIR%\" \"%~dp0' + batLit(path.basename(gameExe)) + '\"',
      // Ошибка (файл занят) — bat остаётся, чтобы повторить.
      'if errorlevel 1 (pause & exit /b 1)',
      'echo.',
      'pause',
      'del \"%~f0\" >nul 2>&1',
      ''
    ].join('\r\n');
    fs.writeFileSync(path.join(gameDir, 'RemoveOpenTranslator.bat'), rmContent, 'utf8');
  } catch (e) { /* папка read-only и т.п. */ }
  return batPath;
}

// ============================================================
// Удаление OpenTranslator из конкретной игры (RemoveOpenTranslator.bat):
//   1) все файлы *.otbak в папке игры возвращаются на место оригинала
//      (index.html, gamefont.css, mkxp.json, .pck Godot, Data Wolf и т.п.);
//   2) удаляются наши файлы: хуки (ot_hook.*), конфиги (ot_hook_config.json),
//      маркеры (ot_hook_ok.json/ot_hook_boot.txt/ot_hook_init.txt), шрифты
//      (OtFont.ttf, ot_cyrillic.ttf), плагины Unity (OtHook.dll, Plugin.cs,
//      OtAutoPlay.dll, OtMonoBoot.dll), ot-il2cpp-hook.md, melonloader_config.ini,
//      оверлейный pak UE (OpenTranslator_1_P.pak), StartWithTool.bat и этот bat;
//   3) удаляются каталоги ot-tr (перевод/маркеры), _OtScripts (если опустел);
//   4) RGSS-лаунчер: Game.exe.otorig возвращается на место Game.exe.
// Возвращает { restored: [...], removed: [...], failed: [...] } (пути от корня игры).
// ============================================================
function uninstallTool(gameExe, otDir, opts) {
  const out = { restored: [], removed: [], failed: [] };
  const gameRoot = path.dirname(String(gameExe || ''));
  if (!gameExe || !fs.existsSync(gameRoot)) return out;
  const rel = (p) => path.relative(gameRoot, p);

  // 1) .otbak → оригинал.
  const restoreBaks = (dir, depth) => {
    if (depth > 6) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { restoreBaks(full, depth + 1); continue; }
      if (!/\.otbak$/i.test(e.name)) continue;
      try {
        const orig = full.slice(0, -6);
        // Игру обновили поверх: в index.html уже нет нашего тега — он свежее
        // бэкапа, старую копию просто убираем.
        if (/^index\.html$/i.test(path.basename(orig)) && fs.existsSync(orig) &&
            !fs.readFileSync(orig, 'utf8').includes('ot_hook.js')) {
          fs.unlinkSync(full);
          continue;
        }
        // То же для mkxp.json (RGSS): конфиг игры обновился — нашего хука в нём
        // уже нет, и старый бэкап новее не станет.
        if (/^mkxp\.json$/i.test(path.basename(orig)) && fs.existsSync(orig) &&
            !fs.readFileSync(orig, 'utf8').includes('_OtScripts/ot_hook.rb')) {
          fs.unlinkSync(full);
          continue;
        }
        // Оригинала может не быть (0Harmony.dll мы переименовываем в .otbak):
        // copyFile создаст его заново, и только после этого бэкап удаляется.
        fs.copyFileSync(full, orig);
        fs.unlinkSync(full);
        out.restored.push(rel(orig));
      } catch (err) { out.failed.push(rel(full)); }
    }
  };
  restoreBaks(gameRoot, 0);

  // 2) наши файлы.

  const NAMES = new Set([
    'ot_hook.js', 'ot_hook.rpy', 'ot_hook.rpyc', 'ot_hook.rb', 'ot_hook_config.json',
    'ot_hook_boot.txt', 'ot_hook_ok.json', 'ot_hook_init.txt', 'ot_hook_autostart.log',
    'ot_launch.txt', 'ot_font.ttf', 'otfont.ttf', 'otfont.ttf.otsrc',
    'ot_font.ttf.otsrc', 'ot_cyrillic.ttf.otsrc',
    'othook.dll', 'otautoplay.dll', 'plugin.cs', 'otmonoboot.dll',
    'ot-il2cpp-hook.md', 'melonloader_config.ini', 'ot_cyrillic.ttf',
    'opentranslator_1_p.pak', 'startwithtool.bat', 'removeopentranslator.bat', 'otgame.ini'
  ]);
  const sweep = (dir, depth) => {
    if (depth > 5) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 4 && e.name.toLowerCase() === 'ot-tr') {
          try { fs.rmSync(full, { recursive: true, force: true }); out.removed.push(rel(full) + '/'); }
          catch (err) { out.failed.push(rel(full)); }
          continue;
        }
        sweep(full, depth + 1);
        continue;
      }
      const low = e.name.toLowerCase();
      // bat удаления не трогаем, пока он выполняется: cmd читает его с диска.
      if (opts && opts.keepRemoveBat && low === 'removeopentranslator.bat') continue;
      // Plugin.cs — распространённое имя: удаляем только наш файл.
      if (low === 'plugin.cs') {
        try { if (!fs.readFileSync(full, 'utf8').includes('OtHook')) continue; } catch (err) { continue; }
      }
      if (NAMES.has(low)) {
        try { fs.unlinkSync(full); out.removed.push(rel(full)); }
        catch (err) { out.failed.push(rel(full)); }
      }
    }
    // _OtScripts (RGSS) и Fonts (наши шрифты): удаляем каталог, если после чистки он пуст.
    const bname = path.basename(dir).toLowerCase();
    if (bname === '_otscripts' || bname === 'fonts') {
      try { if (fs.readdirSync(dir).length === 0) { fs.rmdirSync(dir); out.removed.push(rel(dir) + '/'); } } catch (e) { /* noop */ }
    }
  };
  sweep(gameRoot, 0);

  // 3) RGSS: вернуть оригинальный exe вместо лаунчера-заглушки.
  try {
    const orig = String(gameExe) + '.otorig';
    if (fs.existsSync(orig)) {
      try { fs.unlinkSync(gameExe); } catch (e) { /* запущена игра — файл занят */ }
      fs.renameSync(orig, gameExe);
      out.restored.push(path.basename(gameExe));
    }
  } catch (e2) { out.failed.push(path.basename(String(gameExe)) + '.otorig'); }

  // 4) mkxp.json, созданный нами с нуля (без бэкапа), ссылается на удалённый хук.
  try {
    const cfg = path.join(gameRoot, 'mkxp.json');
    if (fs.existsSync(cfg) && fs.readFileSync(cfg, 'utf8').includes('_OtScripts/ot_hook.rb')) {
      fs.unlinkSync(cfg); out.removed.push('mkxp.json');
    }
  } catch (e) { out.failed.push('mkxp.json'); }

  // 5) наши загрузчики (BepInEx / MelonLoader / UE4SS).
  try { removeLoaders(gameRoot, otDir || path.join(__dirname, '..'), out); }
  catch (e) { out.failed.push('mod loader'); }
  return out;
}

// Убирает загрузчик модов, только если это наша копия (прокси-DLL побайтно
// совпадает) и пользователь не держит в нём чужие плагины.
function removeLoaders(gameRoot, otDir, out) {
  const rel = (p) => path.relative(gameRoot, p) || path.basename(p);
  const list = (d) => { try { return fs.readdirSync(d); } catch (e) { return []; } };
  const rm = (p) => {
    if (!fs.existsSync(p)) return;
    try { fs.rmSync(p, { recursive: true, force: true }); out.removed.push(rel(p)); }
    catch (e) { out.failed.push(rel(p)); }
  };
  const rmIfEmpty = (d) => { try { fs.rmdirSync(d); } catch (e) { /* не пуст / нет */ } };
  const hasDll = (d) => list(d).some(f => /\.dll$/i.test(f));
  const hooks = path.join(otDir, 'hooks');
  const unityDir = path.join(hooks, 'unity');

  // BepInEx
  const wh = path.join(gameRoot, 'winhttp.dll');
  const bep = path.join(gameRoot, 'BepInEx');
  const bepOurs = ['winhttp.dll', 'winhttp_x86.dll']
    .some(n => sameFileContent(wh, path.join(unityDir, 'bepinex', n)));
  if (bepOurs && !hasDll(path.join(bep, 'plugins')) && !hasDll(path.join(bep, 'patchers'))) {
    rm(wh); rm(path.join(gameRoot, 'doorstop_config.ini')); rm(bep);
  }

  // MelonLoader
  const mlProxy = path.join(unityDir, 'melonloader', 'winhttp.dll');
  const ours = ['winhttp.dll', 'version.dll']
    .map(n => path.join(gameRoot, n)).filter(p => sameFileContent(p, mlProxy));
  const mods = path.join(gameRoot, 'Mods');
  if (ours.length && !hasDll(mods)) {
    ours.forEach(rm);
    rm(path.join(gameRoot, 'MelonLoader'));
    const readme = path.join(mods, 'README.md');
    if (sameFileContent(readme, path.join(unityDir, 'melonloader', 'Mods', 'README.md'))) rm(readme);
    ['Mods', 'Plugins', 'UserData', 'UserLibs'].forEach(n => rmIfEmpty(path.join(gameRoot, n)));
  }

  // UE4SS лежит рядом с shipping-exe (…/Binaries/Win64).
  const vendor = path.join(hooks, 'ue', 'ue4ss');
  const known = new Set(list(path.join(vendor, 'ue4ss', 'Mods')));
  const walk = (dir, depth) => {
    const proxy = path.join(dir, 'dwmapi.dll');
    if (sameFileContent(proxy, path.join(vendor, 'dwmapi.dll'))) {
      const foreign = list(path.join(dir, 'ue4ss', 'Mods')).some(m => !known.has(m));
      if (!foreign) { rm(proxy); rm(path.join(dir, 'ue4ss')); }
    }
    if (depth >= 4) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) if (e.isDirectory()) walk(path.join(dir, e.name), depth + 1);
  };
  walk(gameRoot, 0);
}

// Запустить процесс игры (отдельно от сервера, как оригинал).
// OT_GAME_EXE в окружении — хуки (Ren'Py и др.) так узнают свой exe:
// sys.executable внутри Ren'Py указывает на интерпретатор, не на игру.
// extraEnv — дополнительные переменные окружения (например OT_BRIDGE
// с адресом моста: хуки читают его, чтобы работать на любом порту).
// cwdOpt — рабочий каталог (для RGSS это каталог игры: mkxp ищет Data/
// и resolves относительные пути конфига от cwd).
// extraEnv — env-частки эмуляции локали из server/locale.js
// (OT_FORCE_LOCALE + LANG), мёржатся поверх базового окружения.
// : OT_MAPPER=1 — env-флаг маппера контроллеров/клавиш;
// скелеты Ren'Py/RGSS-хуков по нему включают загрузку таблицы привязок
// с моста (MV-хук слушает keydown всегда — таблица сама по себе фильтр).
function launchGame(exe, args, cwdOpt, gameExeOverride, extraEnv) {
  // UE5: рантайм-перевод через UE4SS. Ставим вендор-дерево
  // (dwmapi.dll + ue4ss/ + Lua-мод OtHook) в каталог shipping-exe и
  // прокидываем env OT_UE4SS_DIR (каталог file-IPC) в процесс игры.
  // Для не-UE игр ue4ssEnv вернёт {} — шов молча отключается.
  const ueGameExe = gameExeOverride || exe;
  let ue4ssEnvAdd = {};
  try {
    ue4ssEnvAdd = require('./ue4ss').ue4ssEnv(ueGameExe) || {};
  } catch (e) { /* не UE */ }
  // : NW.js/HTML — если installNwFont положил в папку игры ot_font.ttf,
  // включаем CSS-инжект шрифта в hooks/nw/ot_hook.js (env OT_FONT). Без
  // файла env не ставим: хук не должен подменять шрифт на отсутствующий.
  let nwFontEnvAdd = {};
  try {
    const nwWeb = fontsLib.findNwWebDir(path.dirname(ueGameExe));
    if (nwWeb && fs.existsSync(path.join(nwWeb, fontsLib.NW_FONT_FILE_NAME))) {
      nwFontEnvAdd = { OT_FONT: fontsLib.NW_FONT_FILE_NAME };
    }
  } catch (e) { /* не nw */ }
  // NW.js/Chromium (MV/MZ/NW/HTML-игры): отключаем фоновый троттлинг —
  // окно игры, перекрытое окном OpenTranslator, продолжает идти (rAF не
  // встаёт на паузу) и читы работают LIVE. Проверено на MZ-игре:
  // с флагами Graphics.frameCount растёт и при перекрытом окне.
  let nwLiveArgs = [];
  try {
    const gd = path.dirname(gameExeOverride || exe);
    if (fs.existsSync(path.join(gd, 'nw.dll')) || fs.existsSync(path.join(gd, 'nw_100_percent.pak'))) {
      nwLiveArgs = [
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--disable-features=CalculateNativeWinOcclusion'
      ];
    }
  } catch (e) { /* не NW — без флагов */ }
  const child = spawn(exe, parseArgs(args).concat(nwLiveArgs), {
    cwd: cwdOpt || path.dirname(exe),
    // detached:false — на Windows не-detached потомок не убивается с родителем,
    // а Game.exe (Wolf) стартует и живёт дольше (живой прогон: процесс жив 40с+).
    // stdio:'ignore' — окно игры не привязано к консоли сервера.
    detached: false,
    stdio: 'ignore',
    env: Object.assign({}, process.env, { OT_GAME_EXE: gameExeOverride || exe, OT_NODE_EXE: process.execPath, OT_MAPPER: '1' }, nwFontEnvAdd, ue4ssEnvAdd, extraEnv || {})
  });
  // Асинхронный сбой спавна (ENOENT и т.п.) не должен ронять сервер.
  child.on('error', () => {});
  child.unref();
  // Мост-вотчер UE4SS: читает to_bridge.txt (TR/HELLO от Lua-мода),
  // переводит через собственный /api/game/translate и пишет RES в to_game.txt.
  // Останавливается, когда игрок умрёт (process.kill(pid,0) — existence-check).
  if (ue4ssEnvAdd && ue4ssEnvAdd.OT_UE4SS_DIR) {
    try {
      const m = /:(\d{2,5})/.exec((extraEnv && extraEnv.OT_BRIDGE) || '');
      const port = m ? parseInt(m[1], 10) : 37883;
      require('./ue4ss').startUe4ssBridge(ueGameExe, port, child.pid);
    } catch (e) { /* мост не запущен — мод будет слать запросы впустую */ }
  }
  return child.pid;
}

// UE4SS-шов: установка рантайма в каталог игры. По образцу
// uePatchArgs — side-effect, возвращает '' (пригоден для launchArgs +=).
// Сам env (OT_UE4SS_DIR) и мост-вотчер ставит launchGame централизованно.
function ue4ssArgs(gameExe) {
  try { require('./ue4ss').installUe4ssHook(gameExe); return ''; } catch (e) { return ''; }
}

// env-частка для запуска UE5-игры: {OT_UE4SS_DIR: <ipcDir>} | {}.
function ue4ssEnv(gameExe) {
  try { return require('./ue4ss').ue4ssEnv(gameExe) || {}; } catch (e) { return {}; }
}

// Хук Godot: если в папке игры лежит
// ot-tr/patch.pck (полный репак оригинального пака с переведёнными
// файлами — см. server/godotwrite.js repackPck), добавляем аргумент
// --main-pack=<путь> к запуску: Godot 4.x (4.0–4.4; --main-pack принят
// без guard'ов вплоть до 4.6) грузит его ВМЕСТО своего .pck — файлы игры
// не трогаются, откат = убрать patch.pck. Возвращает аргументы запуска
// ('' если не godot / нет patch.pck). Вызывается до resolveLaunchTarget —
// тот лишь пробрасывает args дальше в launchGame.
//
// Godot 4.5+ export-шаблоны собраны с disable_path_overrides=yes: main.cpp
// на --main-pack печатает «compiled without support for path overrides»
// и АБОРТИТ запуск — с таким бинарём patch.pck не переводит игру, а ЛОМАЕТ
// её запуск. Поэтому перед возвратом аргументов проверяем поддержку
// (mainPackSupported) и для неподдерживающих бинарей аргумент не даём.
function exeContains(gameExe, needle) {
  let fd = null;
  try {
    const size = fs.statSync(gameExe).size;
    fd = fs.openSync(gameExe, 'r');
    const need = Buffer.from(needle, 'latin1');
    const CH = 8 * 1024 * 1024;         // читаем окнами, без загрузки всего exe
    const buf = Buffer.allocUnsafe(CH + need.length);
    let pos = 0, carry = 0;
    while (pos < size) {
      const n = fs.readSync(fd, buf, carry, CH, pos);
      if (n <= 0) break;
      const view = buf.subarray(0, carry + n);
      if (view.indexOf(need) >= 0) return true;
      carry = Math.min(need.length - 1, view.length);
      if (carry > 0) view.copy(buf, 0, view.length - carry, view.length);
      pos += n;
    }
    return false;
  } catch (e) { return false; } finally { if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* noop */ } } }
}

// Поддерживает ли бинарь игры --main-pack. Кэш по exe.
//   • в exe нет строки-ошибки «without support for path overrides» — билд
//     старше 4.5, ограничение поддерживает (проверено: TestGame 4.1.4,
//     queens_brothel 3.x, NTR Phone и др. — строки нет, --main-pack работает);
//   • строка есть — билд новый: спрашиваем `exe --help` (опция --main-pack
//     печатается только когда path overrides включены; диагностика без
//     запуска игры и без окна).
const _mainPackSupport = new Map();
function mainPackSupported(gameExe) {
  const key = String(gameExe || '');
  if (!key) return false;
  if (_mainPackSupport.has(key)) return _mainPackSupport.get(key);
  let ok = false;
  try {
    if (!exeContains(key, 'without support for path overrides')) {
      ok = true;
    } else {
      const r = spawnSync(key, ['--help'], { timeout: 8000, windowsHide: true, encoding: 'utf8' });
      const out = String((r && r.stdout) || '') + String((r && r.stderr) || '');
      ok = /--main-pack/.test(out);
    }
  } catch (e) { ok = false; }
  _mainPackSupport.set(key, ok);
  return ok;
}

function godotMainPackArgs(gameExe) {
  try {
    const godotLib = require('./godot');
    const gameDir = path.dirname(gameExe);
    const det = godotLib.detectGodotGame(gameDir);
    if (!det || !det.isGodot) return '';
    const patch = path.join(gameDir, 'ot-tr', 'patch.pck');
    if (!fs.existsSync(patch)) return '';
    // Пак должен открываться читателем (иначе игра упадёт на --main-pack).
    const pk = godotLib.openPck(patch);
    if (!pk || !pk.entries.length) return '';
    // project.godot/project.binary внутри пака обязателен: Godot грузит
    // настройки из main-пака (--main-pack их не дублирует).
    if (!pk.has('project.godot') && !pk.has('project.binary')) return '';
    // Бинарь без path overrides абортит запуск на --main-pack (см. выше).
    if (!mainPackSupported(gameExe)) return '';
    // Godot (main.cpp) матчит токен ровно == "--main-pack", затем берёт
    // СЛЕДУЮЩИЙ argv как путь => два отдельных токена (пробел, не '=').
    // Путь в кавычках: parseArgs снимет их, Spaces в пути безопасны.
    return ' --main-pack "' + patch.replace(/"/g, '') + '"';
  } catch (e) { return ''; }
}

// Шов B для Godot-бинарей без path overrides (экспорт 4.5+ с
// disable_path_overrides=yes): --main-pack такой бинарь не принимает (см.
// mainPackSupported), поэтому перевод доставляется in-place — оригинальный
// .pck игры переписывается полным репаком с переведённым ресурсом, оригинал
// лежит рядом как <pck>.otbak (server/godotseam.js → godotwrite.patchPckInPlace).
// Сборка кладёт в ot-tr/ маркер inplace.json + переведённый ресурс inplace.bin;
// при запуске, если пак откатан (нет .otbak), шов применяется заново.
// Аргументов запуска не добавляет. Возвращает true, если in-place патч на месте.
function godotInplaceSeam(gameExe) {
  try {
    const seam = require('./godotseam');
    return seam.applyInplace(gameExe) ? true : false;
  } catch (e) { return false; }
}

// Хук Unreal Engine 4/5. UE монтирует
// все *.pak из <Project>/Content/Paks при старте, а «_N_P.pak» получает
// PakOrder += 100*(N+1) (Mount(), UE4.27 IPlatformFilePak.cpp @7239-7264:
// StableSort по убыванию ReadOrder => первый в списке = высший приоритет).
// Если в папке игры лежит ot-tr/ue/patch.pak (переведённые .locres,
// собраны server/uepakwrite.js packPak) — копируем его в Content/Paks как
// OpenTranslator_1_P.pak: оверлей (+200) перекрывает базовый пак (+0/100 фанатские).
// Аргументы запуска не нужны (в отличие от Godot --main-pack) — доставка
// = копия; шов вызывается до launchGame и возвращает ''. Откат = удалить
// patch.pak — тогда шов снимает ранее положенный оверлей.
function uePatchArgs(gameExe) {
  try {
    const ueLib = require('./ue');
    const det = ueLib.detectUnreal(gameExe);
    if (!det) return '';
    const gameDir = path.dirname(gameExe);
    // patch.pak может лежать в каталоге игры или выше: shipping-exe живёт
    // в <proj>/Binaries/Win64 — ищем до 3 уровней вверх от gameDir.
    let patch = null;
    {
      let dir = gameDir;
      for (let i = 0; i < 3; i++) {
        const cand = path.join(dir, 'ot-tr', 'ue', 'patch.pak');
        if (fs.existsSync(cand)) { patch = cand; break; }
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
      }
    }
    const overlay = path.join(det.paksDir, 'OpenTranslator_1_P.pak');
    if (patch) {
      // Пак должен открываться читателем (иначе игра упадёт на маунте).
      const arch = ueLib.readPak(patch);
      const ok = !!(arch && arch.entries.length);
      try { arch.close(); } catch (e) { /* уже закрыт */ }
      if (!ok) return '';
      fs.copyFileSync(patch, overlay);
    } else if (fs.existsSync(overlay)) {
      // Откат: patch.pak удалён — снимаем наш оверлей (чужие _P.pak не трогаем).
      try { fs.unlinkSync(overlay); } catch (e) { /* нет доступа */ }
    }
    return '';
  } catch (e) { return ''; }
}

// Хук KiriKiri/KAG3 (Krkr/Z): loose-перевод в ot-tr/ монтируется хуками
// addAutoPath("ot-tr/") (init-входы билдов AfterInit2.tjs / xAfterInit2.tjs /
// xAfterInit.tjs). Ставим их при запуске krkr-игры, чтобы ранее собранный
// перевод (ot-tr/scenario/*.ks из xp3, или ot-tr/<путь> для scenario.xp3/
// patch.xp3/…) подхватывался и без повторного вызова перевода.
// Детект: data.xp3 (архивная игра) ИЛИ data/**/*.ks (loose-сценарии).
// Возвращает { gameRoot, via: 'xp3'|'loose', hooks:[пути] } или null.
function installKrkrHook(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  const isXp3 = fs.existsSync(path.join(gameRoot, 'data.xp3'));
  let isLoose = false;
  try { isLoose = require('./scn').findKsFiles(path.join(gameRoot, 'data'), 1).length > 0; } catch (e) { isLoose = false; }
  if (!isXp3 && !isLoose) return null;
  let hooks = [];
  try { hooks = require('./scn').writeKrkrHooks(gameRoot); } catch (e) { hooks = []; }
  return { gameRoot: gameRoot, via: isXp3 ? 'xp3' : 'loose', hooks: hooks };
}

// Установить все подходящие хуки игры (порядок как в /api/launch:
// MV/MZ → Ren'Py → NW.js; RGSS — отдельно, через mkxp-z).
// Возвращает {mv, renpy, nw, rgss, rgssGameRoot, krkr} — что установилось.
function installAllHooks(gameExe, otDir) {
  const info = { mv: null, renpy: null, nw: null, rgss: null, rgssGameRoot: null, krkr: null,
    unity: null, il2cpp: null, wolf: null };
  try { info.mv = installMvHook(gameExe, otDir); } catch (e) { /* не MV/MZ */ }
  if (!info.mv) { try { info.renpy = installRenpyHook(gameExe, otDir); } catch (e) { /* не renpy */ } }
  if (!info.mv && !info.renpy) { try { info.nw = installNwHook(gameExe, otDir); } catch (e) { /* не nw */ } }
  try {
    const rgss = installRgssHook(gameExe, otDir);
    if (rgss) { info.rgss = rgss.config; info.rgssGameRoot = rgss.gameRoot; }
  } catch (e) { /* не RGSS */ }
  try { info.krkr = installKrkrHook(gameExe, otDir); } catch (e) { /* не krkr */ }
  // Те же движки, что и при обычном запуске: пакетный режим их пропускал.
  try { info.unity = installUnityHook(gameExe, otDir); } catch (e) { /* не unity mono */ }
  try { info.il2cpp = installIl2CppHook(gameExe, otDir); } catch (e) { /* не unity il2cpp */ }
  try { info.wolf = installWolfHook(gameExe, otDir); } catch (e) { /* не wolf */ }
  return info;
}

// Разрешить фактический запуск: для RGSS — через плеер mkxp-z
// (пост-хук грузится из mkxp.json), cwd = каталог игры, ключ кэша — exe.
// Возвращает {exe, args, cwd, gameExe} для launchGame.
function resolveLaunchTarget(gameExe, otDir, args) {
  let launchExe = gameExe;
  let launchArgs = args || '';
  let cwd = null;
  let gameExeOverride = null;
  try {
    const rgss = installRgssHook(gameExe, otDir);
    if (rgss) {
      const mk = findMkxp(otDir);
      // mkxp-z берёт конфиг из каталога своего exe (мерженый конфиг
      // пишет installRgssHook) — позиционный аргумент не нужен.
      if (mk) { launchExe = mk; launchArgs = ''; cwd = rgss.gameRoot; gameExeOverride = gameExe; }
    }
  } catch (e) { /* не RGSS */ }
  // Godot: patch-pck overlay через --main-pack (шов A). Не
  // применяется к RGSS (те уже через mkxp-z, cwd задан) — только к
  // godot-играм с ot-tr/patch.pck.
  if (!cwd) {
    try { launchArgs += godotMainPackArgs(gameExe); } catch (e) { /* не godot */ }
    // Godot seam B: для бинарей с disable_path_overrides — in-place патч
    // оригинального .pck (если маркер сборки на месте, а пак откатан).
    try { godotInplaceSeam(gameExe); } catch (e) { /* не godot / нет маркера */ }
    // UE: patch-pak overlay — копирует ot-tr/ue/patch.pak
    // в Content/Paks как OpenTranslator_1_P.pak (аргументы не нужны, side-effect).
    try { launchArgs += uePatchArgs(gameExe); } catch (e) { /* не UE */ }
  }
  return { exe: launchExe, args: launchArgs, cwd, gameExe: gameExeOverride };
}

// Простейший разбор строки аргументов с учётом кавычек.
function parseArgs(s) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(s || ''))) !== null) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

// Отправить работающему серверу POST /api/launch. resolve(true) если принял.
function postLaunch(port, exe, timeoutMs) {
  return new Promise(resolve => {
    const body = JSON.stringify({ exe: exe });
    const req = http.request({
      host: '127.0.0.1', port: port, path: '/api/launch', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => resolve(res.statusCode === 200));
    });
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs || 5000, () => { req.destroy(); resolve(false); });
    req.end(body);
  });
}

// Проверка: слушает ли уже кто-то порт.
function portOpen(port, timeoutMs) {
  return new Promise(resolve => {
    const net = require('net');
    const sock = net.connect({ host: '127.0.0.1', port: port });
    const done = ok => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs || 1500);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

// Хук Unity Mono.
// Детект — server/unity.js (Managed/*.dll рядом с exe). Что делаем:
//   0. Выбор лоадера (см. блок 0 ниже): обычные игры — BepInEx 5.4.23.6,
//      очень старые Unity (<= 5.2, <Exe>_Data/mainData) — минимальный
//      загрузчик OtMonoBoot.dll (BepInEx-прелоадер на них падает в mono.dll).
//   1. Копируем заготовку doorstop_config.ini в корень игры — только
//      если конфига ещё нет (у уже моднутых игр свой, не затираем).
//      Формат — Doorstop 4.x ([General]/target_assembly), см. hooks/unity/.
//   2. Кладём рантайм BepInEx: hooks/unity/bepinex/core/*.dll ->
//      <game>/BepInEx/core/, winhttp.dll (прокси Doorstop) -> корень игры.
//      Copy-if-missing — не затираем BepInEx уже моднутых игр.
//   3. Компилированный плагин hooks/unity/bin/OtHook.dll ->
//      <game>/BepInEx/plugins/ (всегда свежий) + исходник Plugin.cs.
//   3b. Патчер авто-клика «Play!» hooks/unity/bin/OtAutoPlay.dll ->
//      <game>/BepInEx/patchers/ (всегда свежий).
// Возвращает { config, pluginsDir, patchersDir, gameRoot, bepinexDir,
//   winhttp, loader } или null (не Unity).
function installUnityHook(gameExe, otDir) {
  const unity = require('./unity');
  const info = unity.detectUnityMono(gameExe);
  if (!info) return null;
  const gameRoot = info.gameRoot;

  // 0. Выбор лоадера. Обычные Unity Mono игры — BepInEx 5.4.23.6
  //    (Doorstop 4.6 -> BepInEx.Preloader). Очень старые Unity (<= 5.2;
  //    признак — <Exe>_Data/mainData; в инвентаре 199 unity_mono такая
  //    одна: TestGame, Unity 5.1.2): BepInEx-прелоадер (и
  //    5.4.23.6, и 5.4.0, и 5.3 — проверено) падает нативно в mono.dll
  //    (mono_class_is_subclass_of(NULL), окно «Oops!»), а на 5.3.8 тот же
  //    BepInEx работает — порог 5.3. Для mainData-игр вместо прелоадера
  //    ставим минимальный загрузчик OtMonoBoot.dll: тот же OtHookCore
  //    (hello, Harmony-патчи text), свой авто-клик «Play!» и резолвер
  //    сборок из BepInEx/core (hooks/unity/legacy/OtMonoBoot.cs).
  const legacyPlayer = fs.existsSync(path.join(info.dataDir, 'mainData'));
  const targetRel = legacyPlayer
    ? 'BepInEx\\core\\OtMonoBoot.dll'
    : 'BepInEx\\core\\BepInEx.Preloader.dll';

  // 1. doorstop_config.ini — заготовка из hooks/unity/, идемпотентно:
  //    нет конфига — пишем (target_assembly под выбранный лоадер);
  //    свой прошлый (target_assembly = наш Preloader/OtMonoBoot) —
  //    переключаем на нужный лоадер; чужой конфиг моднутых игр не трогаем.
  const cfgSrc = path.join(otDir, 'hooks', 'unity', 'doorstop_config.ini');
  const cfgDst = path.join(gameRoot, 'doorstop_config.ini');
  if (fs.existsSync(cfgSrc)) {
    let tpl = null;
    try { tpl = fs.readFileSync(cfgSrc, 'utf8'); } catch (e) { tpl = null; }
    if (tpl !== null) {
      const cfgText = tpl.replace(/(target_assembly\s*=\s*)[^\r\n]*/, '$1' + targetRel);
      let cur = null;
      try { cur = fs.readFileSync(cfgDst, 'utf8'); } catch (e) { cur = null; }
      if (cur === null) {
        fs.writeFileSync(cfgDst, cfgText, 'utf8');
      } else if (cur !== cfgText &&
        /^\s*target_assembly\s*=\s*BepInEx\\core\\(BepInEx\.Preloader|OtMonoBoot)\.dll\s*$/mi.test(cur)) {
        fs.writeFileSync(cfgDst, cfgText, 'utf8');
      }
    }
  }

  // 2. Рантайм BepInEx (hooks/unity/bepinex/): core/*.dll + прокси winhttp.dll.
  //    Copy-if-missing: у моднутых игр свой BepInEx — не затираем его core.
  const bepSrc = path.join(otDir, 'hooks', 'unity', 'bepinex');
  const bepinexDir = path.join(gameRoot, 'BepInEx');
  const coreSrc = path.join(bepSrc, 'core');
  const coreDst = path.join(bepinexDir, 'core');
  if (fs.existsSync(coreSrc)) {
    fs.mkdirSync(coreDst, { recursive: true });
    for (const f of fs.readdirSync(coreSrc)) {
      if (!/\.dll$/i.test(f)) continue;
      const dst = path.join(coreDst, f);
      if (!fs.existsSync(dst)) fs.copyFileSync(path.join(coreSrc, f), dst);
    }
  }

  // 2a. Legacy-загрузчик OtMonoBoot.dll — в BepInEx/core (только для
  //     mainData-игр; target_assembly уже указывает на него в конфиге).
  if (legacyPlayer) {
    const bootSrc = path.join(otDir, 'hooks', 'unity', 'bin', 'OtMonoBoot.dll');
    if (fs.existsSync(bootSrc)) {
      fs.mkdirSync(coreDst, { recursive: true });
      fs.copyFileSync(bootSrc, path.join(coreDst, 'OtMonoBoot.dll'));
    }
  }
  // winhttp.dll — нативный прокси Doorstop 4.6 (перехватывает импорт
  // WINHTTP.dll у UnityPlayer.dll и стартует target_assembly).
  // Архитектура прокси должна совпадать с архитектурой exe игры: в
  // 32-битный процесс x64-прокси не загрузится вообще (и наоборот).
  // winhttp.dll — официальный x64 из BepInEx_win_x64_5.4.23.6.zip,
  // winhttp_x86.dll — x86 из BepInEx_win_x86_5.4.23.6.zip (тот же
  // UnityDoorstop 4.6). Для не-PE/неизвестной архитектуры — x64.
  const proxySrc = info.arch === 'x86'
    ? path.join(bepSrc, 'winhttp_x86.dll')
    : path.join(bepSrc, 'winhttp.dll');
  const whDst = path.join(gameRoot, 'winhttp.dll');
  const ourProxies = [path.join(bepSrc, 'winhttp.dll'), path.join(bepSrc, 'winhttp_x86.dll')];
  if (fs.existsSync(proxySrc)) {
    if (!fs.existsSync(whDst)) {
      fs.copyFileSync(proxySrc, whDst);
    } else {
      // Лечит прошлую установку, которая всегда клала x64-прокси (в т.ч.
      // в x86-игры): если в корне лежит НАШ прокси, но не той
      // архитектуры — перезаписываем. Чужие прокси не трогаем.
      let same = false, ours = false;
      try {
        const cur = fs.readFileSync(whDst);
        same = cur.equals(fs.readFileSync(proxySrc));
        for (const p of ourProxies) {
          if (fs.existsSync(p) && cur.equals(fs.readFileSync(p))) { ours = true; break; }
        }
      } catch (e) { /* нет доступа — не трогаем */ }
      if (ours && !same) fs.copyFileSync(proxySrc, whDst);
    }
  }

  // 2b. Конфликт Managed/MonoMod.Utils.dll. Часть репаков уже моднута
  //     XUnity.AutoTranslator standalone (ReiPatcher + SetupReiPatcher...):
  //     она кладёт СТАРУЮ MonoMod.Utils 19.11.5.1 в <Exe>_Data/Managed.
  //     Unity-Mono при старте BepInEx.Preloader резолвит MonoMod.Utils из
  //     Managed раньше, чем из BepInEx/core, и BepInEx 5.4 падает на
  //     PlatformHelper.set_Current (в 19.x сеттер private):
  //     MethodAccessException в preloader_*.log -> плагин не грузится.
  //     Лечим: если Managed-копия старше нашей (22.1.29.1 из core) —
  //     сохраняем её как MonoMod.Utils.dll.otbak и кладём нашу. XUnity 5.3
  //     с 22.1.29.1 работает (проверено на живых играх).
  //     Заодно убираем из Managed легаси 0Harmony 1.2.0.1 и
  //     MonoMod.RuntimeDetour 19.11.5.1 (тот же репак): BepInEx Preloader
  //     вешает HarmonyInteropFix на Assembly.LoadFile/LoadFrom ради таких
  //     старых Harmony-модов, и с ними ловит случайные нативные краши
  //     (0xC0000005 в HarmonyXInterop.HarmonyInterop.Initialize /
  //     Chainloader.Start, ~1-5 с после старта, не каждый запуск).
  //     Без них XUnity 5.3 и наш плагин оба работают на HarmonyX 2.9 из
  //     BepInEx/core (проверено: 10/10 запусков без крашей).
  let managedFixed = false;
  const mmSrc = path.join(coreSrc, 'MonoMod.Utils.dll');
  const mmDst = info.managedDir ? path.join(info.managedDir, 'MonoMod.Utils.dll') : null;
  if (mmDst && fs.existsSync(mmDst) && fs.existsSync(mmSrc)) {
    try {
      const cur = fs.readFileSync(mmDst);
      const core = fs.readFileSync(mmSrc);
      let legacyBundle = false;
      if (!cur.equals(core)) {
        const curVer = readDottedVersion(cur);
        const coreVer = readDottedVersion(core);
        if (!curVer || (coreVer && cmpVer(curVer, coreVer) < 0)) {
          const bak = mmDst + '.otbak';
          if (!fs.existsSync(bak)) fs.copyFileSync(mmDst, bak);
          fs.copyFileSync(mmSrc, mmDst);
          managedFixed = true;
          legacyBundle = true;
        }
      } else if (fs.existsSync(path.join(info.managedDir, '0Harmony.dll'))) {
        // Utils уже наш (прошлый запуск), а легаси-бандл репака ещё лежит.
        legacyBundle = true;
      }
      if (legacyBundle) {
        // Легаси Harmony/MonoMod репака (0Harmony 1.x, RuntimeDetour 19.x)
        // — в бэкап, из Managed убрать (иначе HarmonyInteropFix крашит).
        for (const legacy of ['0Harmony.dll', 'MonoMod.RuntimeDetour.dll']) {
          const lp = path.join(info.managedDir, legacy);
          if (!fs.existsSync(lp)) continue;
          const lbak = lp + '.otbak';
          if (!fs.existsSync(lbak)) fs.renameSync(lp, lbak);
          else fs.unlinkSync(lp); // бэкап уже есть с прошлого запуска
          managedFixed = true;
        }
      }
    } catch (e) { /* нет доступа — preloader сам разберётся (или упадёт) */ }
  }

  // 3. Плагины: собранный OtHook.dll (всегда свежий) + исходник Plugin.cs.
  const pluginsDir = path.join(bepinexDir, 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  const dllSrc = path.join(otDir, 'hooks', 'unity', 'bin', 'OtHook.dll');
  if (fs.existsSync(dllSrc)) {
    fs.copyFileSync(dllSrc, path.join(pluginsDir, 'OtHook.dll'));
  }
  // Конфиг автозапуска моста (хук при прямом запуске поднимет сервер).
  writeHookConfig(pluginsDir, otDir, gameExe);
  writeHookConfig(gameRoot, otDir, gameExe);
  const pluginSrc = path.join(otDir, 'hooks', 'unity', 'Plugin.cs');
  if (fs.existsSync(pluginSrc)) {
    // Копия при каждом запуске (как mv/nw-хуки): файл хука всегда свежий.
    fs.copyFileSync(pluginSrc, path.join(pluginsDir, 'Plugin.cs'));
  }

  // 3a. Шрифт для TMP-подмены (необязательно): каталог data/fonts
  //     (findFontFile: ot_cyrillic.ttf или первый .ttf; фолбэк — шрифт
  //     оригинала) -> BepInEx/plugins/OtFont.ttf. OtHookCore берёт
  //     OT_FONT_FILE из env, иначе <plugins>/OtFont.ttf, и создаёт из файла
  //     TMP_FontAsset (TMP 2.1+/3.x). Файла нет — шрифт остаётся игровым
  //     (масштаб размера всё равно работает через OT_FONT_SCALE).
  let fontFile = null;
  try {
    const fontSrc = fontsLib.findFontFile(otDir);
    if (fontSrc) {
      const fontDst = path.join(pluginsDir, 'OtFont.ttf');
      fontsLib.copyFontIfChanged(fontSrc, fontDst);
      if (fs.existsSync(fontDst)) fontFile = fontDst;
    }
  } catch (e) { /* шрифт — опция */ }

  // 3b. Патчер авто-клика «Play!» (BepInEx/patchers/OtAutoPlay.dll).
  //     Часть игр собрана с PlayerSetting «Display Resolution Dialog» =
  //     Enabled: при каждом запуске игра показывает нативное окно
  //     «<Игра> Configuration» (Play!/Quit) и не исполняет managed-код,
  //     пока в нём не нажмут Play!. BepInEx-прелоадер к этому моменту уже
  //     отработал, но Chainloader стартует из Application..cctor, до
  //     которого дело не доходит — плагин не грузится (проверено: TestGame,
  //     TestGame, TestGame, TestGame). Патчер
  //     исполняется прелоадером ДО окна (AssemblyPatcher.InitializePatchers)
  //     и сам ищет окно своего процесса, шлёт BM_CLICK. Всегда свежий.
  const patchersDir = path.join(bepinexDir, 'patchers');
  const autoPlaySrc = path.join(otDir, 'hooks', 'unity', 'bin', 'OtAutoPlay.dll');
  if (fs.existsSync(autoPlaySrc)) {
    fs.mkdirSync(patchersDir, { recursive: true });
    fs.copyFileSync(autoPlaySrc, path.join(patchersDir, 'OtAutoPlay.dll'));
  }

  return {
    config: cfgDst, pluginsDir: pluginsDir, patchersDir: patchersDir,
    gameRoot: gameRoot, bepinexDir: bepinexDir, winhttp: whDst,
    arch: info.arch || null, managedFixed: managedFixed,
    fontFile: fontFile,
    loader: legacyPlayer ? 'monoboot' : 'bepinex',
  };
}

// Версия вида N.N.N.N из метаданных .NET-сборки (строка AssemblyFileVersion
// в блобе кастомных атрибутов) -> [N,N,N,N] или null. Мажор двузначный
// (19.x, 22.x) — так отсеиваются номера ссылок вида 4.0.0.0 (mscorlib).
function readDottedVersion(buf) {
  try {
    const m = buf.toString('latin1')
      .match(/(?:^|[^\d])(\d{2,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:[^\d]|$)/);
    return m ? m.slice(1, 5).map(Number) : null;
  } catch (e) { return null; }
}

// Сравнение версий [a,b,c,d]: >0 если a > b.
function cmpVer(a, b) {
  for (let i = 0; i < 4; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

// --- Вспомогательные для живого IL2CPP-хука ---

// Парсинг INI в {секция: {ключ: значение}}; комментарии (# / ;) и пустые
// строки пропускаются. Значения — как есть (trim).
function parseIni(text) {
  // Null-прототип: секция [__proto__] из INI игры не должна попадать в
  // сеттер прототипа (иначе ключи секции пишутся в Object.prototype).
  const out = Object.create(null);
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      cur = sec[1].trim();
      if (!out[cur]) out[cur] = Object.create(null);
      continue;
    }
    const kv = line.match(/^([^=]+)=(.*)$/);
    if (kv && cur) out[cur][kv[1].trim()] = kv[2].trim();
  }
  return out;
}

// Мерж конфиг-модов: дописывает в dst отсутствующие секции/ключи из src
// (существующие значения dst приоритетны — чужие правки не затираем).
// Идемпотентен: повторный вызов ничего не добавляет.
function mergeIni(dstPath, srcPath) {
  if (!fs.existsSync(srcPath)) return false;
  const src = parseIni(fs.readFileSync(srcPath, 'utf8'));
  let dstText = '';
  if (fs.existsSync(dstPath)) dstText = fs.readFileSync(dstPath, 'utf8');
  const dst = parseIni(dstText);
  const missing = Object.create(null); // секция -> [строки ключ=значение] (null-proto: см. parseIni)
  for (const sec of Object.keys(src)) {
    for (const key of Object.keys(src[sec])) {
      if (!dst[sec] || !(key in dst[sec])) {
        (missing[sec] = missing[sec] || []).push(key + ' = ' + src[sec][key]);
      }
    }
  }
  const sections = Object.keys(missing);
  if (!sections.length) return false;
  let append = '\n# --- OpenTranslator: авто-мердж недостающих ключей ---\n';
  for (const sec of sections) {
    append += '[' + sec + ']\n' + missing[sec].join('\n') + '\n';
  }
  fs.appendFileSync(dstPath, append, 'utf8');
  return true;
}

// Рекурсивное копирование дерева copy-if-missing: файлы-цели не затираются
// (у уже моднутых игр свои рантайм-файлы). Возвращает число скопированных.
function copyTreeIfMissing(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return 0;
  let n = 0;
  const walk = (src, dst) => {
    for (const name of fs.readdirSync(src)) {
      const s = path.join(src, name);
      const d = path.join(dst, name);
      const st = fs.statSync(s);
      if (st.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        walk(s, d);
      } else if (!fs.existsSync(d)) {
        fs.copyFileSync(s, d);
        n++;
      }
    }
  };
  fs.mkdirSync(dstDir, { recursive: true });
  walk(srcDir, dstDir);
  return n;
}

// Содержимое двух файлов совпадает (размер + байты). Нужно, чтобы отличить
// НАШ прокси-DLL от чужого winhttp.dll/version.dll (BepInEx/Doorstop, моды игры).
function sameFileContent(a, b) {
  try {
    const sa = fs.statSync(a), sb = fs.statSync(b);
    if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch (e) { return false; }
}

// Непустой каталог (есть хотя бы один файл/подкаталог).
function dirHasEntries(p) {
  try { return fs.readdirSync(p).length > 0; } catch (e) { return false; }
}

// .NET 6 runtime для CoreCLR-хоста MelonLoader IL2CPP (Windows: ставится
// заранее — MelonLoader v0.7.5 сам его не скачивает). Проверяем каталоги
// shared/Microsoft.NETCore.App на версию 6.x (MelonLoader.runtimeconfig.json:
// tfm net6.0, rollForward LatestMinor — остаётся в мажоре 6).
function hasNet6Runtime() {
  try {
    const roots = [process.env.DOTNET_ROOT,
      process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'dotnet') : null,
      'C:\\Program Files\\dotnet'].filter(Boolean);
    for (const r of roots) {
      let vers = [];
      try { vers = fs.readdirSync(path.join(r, 'shared', 'Microsoft.NETCore.App')); } catch (e) { continue; }
      if (vers.some(v => /^6\./.test(v))) return true;
    }
  } catch (e) { /* нет доступа */ }
  return false;
}

// Точечная копия Cpp2IL (только Cpp2IL.exe + Plugins/) между игрой и общим
// кэшем data/il2cpp-cache/Cpp2IL. Не копируем cpp2il_out/Il2CppInterop —
// это гигабайты дампов. Возвращает число скопированных файлов.
function copyCpp2ilFiles(srcDir, dstDir) {
  let n = 0;
  try {
    const exe = path.join(srcDir, 'Cpp2IL.exe');
    if (fs.existsSync(exe)) {
      fs.mkdirSync(dstDir, { recursive: true });
      const d = path.join(dstDir, 'Cpp2IL.exe');
      if (!fs.existsSync(d)) { fs.copyFileSync(exe, d); n++; }
    }
    const plSrc = path.join(srcDir, 'Plugins');
    let pl = [];
    try { pl = fs.readdirSync(plSrc); } catch (e) { pl = []; }
    for (const f of pl) {
      const s = path.join(plSrc, f);
      try { if (!fs.statSync(s).isFile()) continue; } catch (e) { continue; }
      const d = path.join(dstDir, 'Plugins', f);
      if (fs.existsSync(d)) continue;
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d); n++;
    }
  } catch (e) { /* кэш — не критичен */ }
  return n;
}

// Свежий лог MelonLoader игры (null, если логов ещё нет).
function newestMelonLog(melonloaderDir) {
  try {
    const d = path.join(melonloaderDir, 'Logs');
    const list = fs.readdirSync(d).filter(f => /\.log$/i.test(f))
      .map(f => ({ f: f, m: fs.statSync(path.join(d, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    return list.length ? path.join(d, list[0].f) : null;
  } catch (e) { return null; }
}

// Хук Unity IL2CPP. Детект —
// server/unity-il2cpp.js (GameAssembly.dll + IL2CPP-каталог с
// global-metadata.dat; Mono-исключение автоматическое). Стратегия —
// hooks/unity/IL2CPP-README.md (MelonLoader Apache-2.0 + Il2CppInterop).
// Что делаем:
//   1. melonloader_config.ini: копия заготовки (copy-if-missing) + МЕРЖ —
//      недостающие секции/ключи дописываются в существующий конфиг
//      (значения игры приоритетны).
//   2. README-маркер стратегии в <game>/ot-il2cpp-hook.md
//      (copy-if-missing — не затираем изменённый вручную).
//   3. Рабочий каталог ot-tr/il2cpp/ (дампы, словари, install-status.json).
//   4. (19b) Vendored-рантайм MelonLoader (hooks/unity/melonloader/):
//      дерево MelonLoader/** (net6 + Dependencies + Documentation) ->
//      <game>/MelonLoader/**, прокси winhttp.dll -> корень игры
//      (copy-if-missing; если у игры свой winhttp.dll — кладём прокси как
//      version.dll: UnityPlayer.dll импортирует и WINHTTP, и VERSION;
//      если оба заняты чужими DLL — прокси не ставим, пишем diagnostics).
//   5. (19b) Мод: melonloader/Mods/OtHook.dll -> <game>/Mods/
//      (всегда свежий — как OtHook.dll Mono-хука) + Mods/README.md.
//   6. Общий кэш Cpp2IL (data/il2cpp-cache/Cpp2IL): MelonLoader качает
//      Cpp2IL.exe (~15 МБ) в каждую игру при первом запуске — кэш снимает
//      зависимость от сети и ускоряет холодный старт.
//   7. Диагностика: ot-tr/il2cpp/install-status.json (прокси/мод/кэш
//      Il2CppAssemblies/.NET 6/последний лог MelonLoader). Первый запуск
//      игры с хуком генерирует Il2CppAssemblies (Cpp2IL + Il2CppInterop,
//      20–120 с в зависимости от размера GameAssembly) — только после этого
//      грузится мод и уходит /api/hook/hello.
// Возвращает { config, readme, gameRoot, workspace, melonloaderDir, proxy,
// proxyKind, proxyBlocked, modsDir, modInstalled, mlRuntimeOk, assembliesCached,
// cpp2ilPresent, dotnet6, statusFile, ...info } или null.
function installIl2CppHook(gameExe, otDir) {
  const il2cppLib = require('./unity-il2cpp');
  const info = il2cppLib.detectUnityIl2Cpp(gameExe);
  if (!info) return null;
  const gameRoot = info.gameRoot;

  // 1. Конфиг: заготовка (copy-if-missing) + мерж недостающих ключей.
  const cfgSrc = path.join(otDir, 'hooks', 'unity', 'il2cpp', 'melonloader_config.ini');
  const cfgDst = path.join(gameRoot, 'melonloader_config.ini');
  if (fs.existsSync(cfgSrc)) {
    if (!fs.existsSync(cfgDst)) fs.copyFileSync(cfgSrc, cfgDst);
    else mergeIni(cfgDst, cfgSrc);
  }

  // 2. README-маркер стратегии рядом с игрой (copy-if-missing).
  const readmeSrc = path.join(otDir, 'hooks', 'unity', 'IL2CPP-README.md');
  const readmeDst = path.join(gameRoot, 'ot-il2cpp-hook.md');
  if (fs.existsSync(readmeSrc) && !fs.existsSync(readmeDst)) {
    fs.copyFileSync(readmeSrc, readmeDst);
  }

  // 3. Рабочий каталог (read-only диск не роняет запуск).
  const workspace = path.join(gameRoot, 'ot-tr', 'il2cpp');
  try { fs.mkdirSync(workspace, { recursive: true }); } catch (e) { /* read-only */ }

  // 4. Vendored-рантайм MelonLoader: hooks/unity/melonloader/.
  const mlSrc = path.join(otDir, 'hooks', 'unity', 'melonloader');
  const melonloaderDir = path.join(gameRoot, 'MelonLoader');
  const mlTreeCopied = copyTreeIfMissing(path.join(mlSrc, 'MelonLoader'), melonloaderDir);
  const mlRuntimeOk = fs.existsSync(path.join(melonloaderDir, 'net6', 'MelonLoader.dll'));

  // 4a. Общий кэш Cpp2IL (data/il2cpp-cache/Cpp2IL): из кэша в игру и
  //     обратно (первая игра, где Cpp2IL уже скачан, наполняет кэш).
  const genDir = path.join(melonloaderDir, 'Dependencies', 'Il2CppAssemblyGenerator');
  const gameCpp2il = path.join(genDir, 'Cpp2IL');
  const cacheCpp2il = path.join(otDir, 'data', 'il2cpp-cache', 'Cpp2IL');
  try {
    if (fs.existsSync(path.join(cacheCpp2il, 'Cpp2IL.exe'))) {
      if (!fs.existsSync(path.join(gameCpp2il, 'Cpp2IL.exe'))) copyCpp2ilFiles(cacheCpp2il, gameCpp2il);
    } else if (fs.existsSync(path.join(gameCpp2il, 'Cpp2IL.exe'))) {
      copyCpp2ilFiles(gameCpp2il, cacheCpp2il);
    }
  } catch (e) { /* кэш — не критичен */ }
  const cpp2ilPresent = fs.existsSync(path.join(gameCpp2il, 'Cpp2IL.exe'));

  // 4b. Прокси-DLL: UnityPlayer.dll импортирует WINHTTP.dll/VERSION.dll — DLL
  //     search order поднимает наш прокси из каталога игры. Свой winhttp.dll у
  //     игры (BepInEx/Doorstop и т.п.) — прокси встаёт как version.dll
  //     (универсальный: форвардит оба). Оба заняты чужими файлами — прокси не
  //     поставить (proxyBlocked, хук не загрузится; честно сообщаем).
  let proxy = null, proxyKind = null, proxyBlocked = null;
  const whSrc = path.join(mlSrc, 'winhttp.dll');
  const whDst = path.join(gameRoot, 'winhttp.dll');
  const verDst = path.join(gameRoot, 'version.dll');
  if (fs.existsSync(whSrc)) {
    if (sameFileContent(whDst, whSrc)) { proxy = whDst; proxyKind = 'winhttp.dll'; }
    else if (sameFileContent(verDst, whSrc)) { proxy = verDst; proxyKind = 'version.dll'; }
    else if (!fs.existsSync(whDst)) { fs.copyFileSync(whSrc, whDst); proxy = whDst; proxyKind = 'winhttp.dll'; }
    else if (!fs.existsSync(verDst)) { fs.copyFileSync(whSrc, verDst); proxy = verDst; proxyKind = 'version.dll'; }
    else { proxyBlocked = ['winhttp.dll', 'version.dll']; }
  }

  // 5. Мод (всегда свежий) + заготовка Mods/README.md (copy-if-missing).
  const modsSrc = path.join(mlSrc, 'Mods');
  const modsDir = path.join(gameRoot, 'Mods');
  const modDllSrc = path.join(modsSrc, 'OtHook.dll');
  let modInstalled = false;
  if (fs.existsSync(modDllSrc)) {
    fs.mkdirSync(modsDir, { recursive: true });
    fs.copyFileSync(modDllSrc, path.join(modsDir, 'OtHook.dll'));
    modInstalled = true;
  }
  // Конфиг автозапуска моста (хук при прямом запуске поднимет сервер).
  writeHookConfig(modsDir, otDir, gameExe);
  writeHookConfig(gameRoot, otDir, gameExe);
  const modsReadmeSrc = path.join(modsSrc, 'README.md');
  const modsReadmeDst = path.join(modsDir, 'README.md');
  if (fs.existsSync(modsReadmeSrc) && !fs.existsSync(modsReadmeDst)) {
    fs.mkdirSync(modsDir, { recursive: true });
    fs.copyFileSync(modsReadmeSrc, modsReadmeDst);
  }

  // 6. Диагностика установки: ot-tr/il2cpp/install-status.json.
  const assembliesDir = path.join(melonloaderDir, 'Il2CppAssemblies');
  const assembliesCached = dirHasEntries(assembliesDir);
  const dotnet6 = hasNet6Runtime();
  const status = {
    t: Date.now(),
    exe: gameExe,
    gameRoot: gameRoot,
    arch: info.arch,
    packed: info.packed,
    metadataOk: info.metadataOk,
    metadataVersion: info.metadataVersion,
    melonloader: '0.7.5',
    runtimeOk: mlRuntimeOk,
    treeCopied: mlTreeCopied,
    proxy: proxyKind,
    proxyBlocked: proxyBlocked,
    modInstalled: modInstalled,
    cpp2il: cpp2ilPresent,
    assembliesCached: assembliesCached,
    dotnet6: dotnet6,
    logFile: newestMelonLog(melonloaderDir),
    note: assembliesCached ? '' : 'первый запуск: MelonLoader генерирует Il2CppAssemblies (обычно 20-120 с)',
  };
  const statusFile = path.join(workspace, 'install-status.json');
  try {
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(statusFile, JSON.stringify(status, null, 1), 'utf8');
  } catch (e) { /* read-only */ }

  return Object.assign({
    config: cfgDst, readme: readmeDst, gameRoot: gameRoot, workspace: workspace,
    melonloaderDir: melonloaderDir, mlTreeCopied: mlTreeCopied, proxy: proxy, modsDir: modsDir,
    proxyKind: proxyKind, proxyBlocked: proxyBlocked, modInstalled: modInstalled,
    mlRuntimeOk: mlRuntimeOk, assembliesCached: assembliesCached, cpp2ilPresent: cpp2ilPresent,
    dotnet6: dotnet6, statusFile: statusFile,
  }, info);
}

module.exports = { writeHookConfig, setBridgePort, rgssRtpPaths, uninstallTool, generateBat, launchGame, parseArgs, postLaunch, portOpen, installRenpyHook, installMvHook, installNwHook, installRgssHook, installUnityHook, installIl2CppHook, installWolfHook: wolfLib.installWolfHook, installKrkrHook, installAllHooks, resolveLaunchTarget, godotMainPackArgs, godotInplaceSeam, mainPackSupported, uePatchArgs, ue4ssArgs, ue4ssEnv, findMkxp, backupSaves, importTrsDocForGame };
