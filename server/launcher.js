// Единый лаунчер приложения (порт НЕ зашит в .bat).
// Порт читается из data/config.json (port; по умолчанию 37883, env PORT имеет приоритет).
// Если сервер уже слушает порт — просто открываем окно приложения (appwindow.js);
// иначе запускаем сервер скрыто (server/index.js --no-browser) и ждём порт.
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const cp = require('child_process');
const ROOT = path.resolve(__dirname, '..');

function configPort() {
  // Приоритет как в server/index.js: env PORT > config.json > 37883.
  const e = parseInt(process.env.PORT || '', 10);
  if (e > 0 && e < 65536) return e;
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'config.json'), 'utf8'));
    const p = Number(c && c.port);
    if (Number.isInteger(p) && p > 0 && p < 65536) return p;
  } catch (err) { /* нет конфига */ }
  return 37883;
}
function isOpen(port) {
  return new Promise(res => {
    const s = net.connect({ host: '127.0.0.1', port });
    const done = ok => { try { s.destroy(); } catch (e) { } res(ok); };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.setTimeout(800, () => done(false));
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const port = configPort();
  const url = 'http://127.0.0.1:' + port + '/';
  const extra = process.argv.slice(2);
  if (await isOpen(port)) {
    const game = extra.find(a => a.startsWith('--launch='));
    if (game) await require('./launch').postLaunch(port, game.slice('--launch='.length));
    require('./appwindow').openAppWindow(url);
    return;
  }
  // сервер стартует без окна консоли и без --port: сам возьмёт порт из config.json
  const child = cp.spawn(process.execPath, ['server/index.js', '--no-browser', ...extra], {
    cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true
  });
  child.on('error', () => { /* ошибка запуска — сработает таймаут ожидания порта */ });
  child.unref();
  let ok = false;
  for (let i = 0; i < 60; i++) { await sleep(500); if (await isOpen(port)) { ok = true; break; } }
  if (ok) require('./appwindow').openAppWindow(url);
  else { console.error('OpenTranslator: сервер не поднялся на порту ' + port); process.exitCode = 1; }
})();
