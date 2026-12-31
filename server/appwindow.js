'use strict';
// ============================================================
// OpenTranslator — окно приложения вместо вкладки браузера.
//
// Интерфейс должен открываться в отдельном окне-приложении, а не во
// вкладке браузера. Без сторонних зависимостей это делается режимом
// --app у установленного Edge/Chrome: собственное окно без вкладок,
// панели адреса и закладок, со своим профилем (data/ui-profile) —
// по поведению ближе всего к окну оригинального Ot (NW.js).
// Если Edge/Chrome не найдены — фолбэк на системный браузер (как раньше).
//
// CLI: node server/appwindow.js [url] — открыть интерфейс (для bat/скриптов).
// ============================================================
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');

const ROOT = path.join(__dirname, '..');

// Стандартные пути установки Chromium-браузеров на Windows.
const BROWSER_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
];

// Первый существующий exe из списка (или null).
function findBrowserExe(candidates) {
  const list = candidates || BROWSER_CANDIDATES;
  for (const p of list) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch (e) { /* пропускаем битый путь */ }
  }
  return null;
}

// Аргументы окна-приложения: --app=URL + отдельный профиль (чтобы окно
// не смешивалось с вкладками обычного браузера и имело свой процесс).
function appWindowArgs(url, profileDir, size, cdpPort) {
  const w = (size && size.width) || 1300;
  const h = (size && size.height) || 880;
  const args = [
    '--app=' + url,
    '--user-data-dir=' + profileDir,
    '--window-size=' + w + ',' + h,
    '--no-first-run',
    '--no-default-browser-check'
  ];
  // CDP-порт: по нему узнаём, что окно приложения уже открыто, и просто
  // активируем его вместо открытия второго окна.
  if (cdpPort) args.push('--remote-debugging-port=' + cdpPort);
  return args;
}

// Уже открытое окно приложения? Спрашиваем CDP-порт этого профиля:
// есть target-страница нашего сервера → активируем её (/json/activate) и true.
function activateExistingWindow(cdpPort) {
  return new Promise(resolve => {
    if (!cdpPort) return resolve(false);
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const req = http.get({ host: '127.0.0.1', port: cdpPort, path: '/json/list', timeout: 800 }, res => {
      let buf = '';
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        try {
          const list = JSON.parse(buf || '[]');
          const t = (Array.isArray(list) ? list : []).find(x => x && x.type === 'page' && /127\.0\.0\.1:\d+/.test(String(x.url || '')));
          if (!t) return finish(false);
          const rq = http.get({ host: '127.0.0.1', port: cdpPort, path: '/json/activate/' + encodeURIComponent(t.id), timeout: 800 }, r2 => { r2.resume(); r2.on('end', () => finish(true)); });
          rq.on('error', () => finish(true));
          rq.on('timeout', () => { rq.destroy(); finish(true); });
        } catch (e) { finish(false); }
      });
    });
    req.on('error', () => finish(false));
    req.on('timeout', () => { req.destroy(); finish(false); });
  });
}

// Открыть окно-приложение. true — окно запущено; false — не нашли браузер/ошибка.
function openAppWindow(url, opts) {
  const o = opts || {};
  const exe = findBrowserExe(o.candidates);
  if (!exe) return false;
  const profileDir = o.profileDir || path.join(ROOT, 'data', 'ui-profile');
  try { fs.mkdirSync(profileDir, { recursive: true }); } catch (e) { /* не критично */ }
  const rawCdp = Number(o.cdpPort || process.env.OT_UI_CDP || 37892);
  const cdpPort = (Number.isInteger(rawCdp) && rawCdp > 0 && rawCdp < 65536) ? rawCdp : 37892;
  // Окно уже открыто (тот же профиль, CDP-порт живой) → активируем его и
  // не открываем второе. Иначе запускаем окно-приложение с CDP-портом.
  activateExistingWindow(cdpPort).then(found => {
    if (found) return;
    try {
      const ch = spawn(exe, appWindowArgs(url, profileDir, o.size, cdpPort), { detached: true, stdio: 'ignore' });
      // Ошибка запуска приходит событием 'error' — без обработчика она
      // роняет процесс сервера.
      ch.on('error', () => { /* не запустилось */ });
      ch.unref();
    } catch (e) { /* не запустилось */ }
  }).catch(() => { /* noop */ });
  return true;
}

// Старое поведение: системный браузер (вкладка по умолчанию).
function openInDefaultBrowser(url) {
  try {
    let ch;
    if (process.platform === 'win32') {
      ch = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      ch = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else {
      ch = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    ch.on('error', () => { /* браузер не запустился */ });
    ch.unref();
    return true;
  } catch (e) { return false; }
}

// Главная точка: mode='window' — окно-приложение (фолбэк браузер),
// mode='browser' — принудительно вкладка браузера.
function openUI(url, opts) {
  const o = opts || {};
  const mode = o.mode || process.env.OT_UI_MODE || 'window';
  if (mode !== 'browser') {
    if (openAppWindow(url, o)) return 'window';
  }
  return openInDefaultBrowser(url) ? 'browser' : '';
}

if (require.main === module) {
  const url = process.argv[2] || 'http://127.0.0.1:37883/';
  const r = openUI(url, { mode: process.env.OT_UI_MODE || 'window' });
  // Не process.exit(): openAppWindow спавнит окно асинхронно (после проверки
  // CDP-порта), немедленный exit убивал бы спавн до его выполнения.
  // exitCode + свободный event loop дают дождаться спавна и выйти самим.
  process.exitCode = r ? 0 : 1;
}

module.exports = {
  ROOT, BROWSER_CANDIDATES,
  findBrowserExe, appWindowArgs, openAppWindow,
  openInDefaultBrowser, openUI
};
