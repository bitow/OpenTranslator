// Запуск сервера OpenTranslator с --launch=<exe> БЕЗ окна консоли.
// Вызывается из StartWithTool.bat: сервер отвязывается (detached) и стартует
// с windowsHide (CREATE_NO_WINDOW) — консоль закрывается сразу после запуска.
'use strict';
const cp = require('child_process');
const path = require('path');
const idx = process.argv[2];
const gameExe = process.argv[3];
if (!idx || !gameExe) { console.error('usage: launch-hidden.js <server/index.js> <game.exe>'); process.exit(2); }
const child = cp.spawn(process.execPath, [idx, '--launch=' + gameExe], {
  cwd: path.dirname(idx),
  detached: true,
  stdio: 'ignore',
  windowsHide: true
});
// Без обработчика асинхронный сбой спавна (ENOENT/EACCES) роняет процесс
// необработанным 'error' — сообщаем понятно и отдаём ненулевой код (bat: pause).
child.on('error', (e) => {
  console.error('launch-hidden: не запустить сервер: ' + (e && e.message || e));
  process.exit(1);
});
child.unref();
