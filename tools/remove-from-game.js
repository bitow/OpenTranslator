'use strict';
// ============================================================
// OpenTranslator — удаление инструмента из конкретной игры.
// Запускается файлом RemoveOpenTranslator.bat (лежит рядом с
// StartWithTool.bat в папке игры):
//    node tools/remove-from-game.js <otDir> <gameExe>
// Откатывает изменения игры (см. launch.uninstallTool): *.otbak → оригинал,
// удаляет хуки/конфиги/маркеры/ot-tr, возвращает оригинальный exe RGSS.
// ============================================================
const fs = require('fs');
const path = require('path');

const otDir = process.argv[2] || path.join(__dirname, '..');
const gameExe = process.argv[3] || '';
if (!gameExe || !fs.existsSync(gameExe)) {
  console.error('Игра не найдена: ' + (gameExe || '(не указан .exe)'));
  process.exit(1);
}
let launch;
try {
  launch = require(path.join(otDir, 'server', 'launch.js'));
} catch (e) {
  console.error('Не найден server/launch.js в ' + otDir + ': ' + (e && e.message || e));
  process.exit(2);
}
if (typeof launch.uninstallTool !== 'function') {
  console.error('В этой версии OpenTranslator нет uninstallTool (server/launch.js).');
  process.exit(2);
}
const r = launch.uninstallTool(gameExe, otDir, { keepRemoveBat: true });
const nameOf = (x) => typeof x === 'string' ? x : (x && x.file ? x.file : String(x));
const reasonOf = (x) => (x && x.reason ? ' (' + x.reason + ')' : '');
console.log('OpenTranslator удалён из игры: ' + path.dirname(gameExe));
console.log('Восстановлено из .otbak: ' + r.restored.length + (r.restored.length ? ' (' + r.restored.slice(0, 8).map(nameOf).join(', ') + ')' : ''));
console.log('Удалено файлов/папок: ' + r.removed.length);
if (r.skipped && r.skipped.length) {
  console.log('Пропущено (файл новее бэкапа или чужой): ' + r.skipped.slice(0, 8).map(x => nameOf(x) + reasonOf(x)).join(', '));
}
if (r.failed.length) console.log('Не удалось (файл занят?): ' + r.failed.slice(0, 8).map(x => nameOf(x) + reasonOf(x)).join(', '));
process.exit(r.failed.length ? 1 : 0);
