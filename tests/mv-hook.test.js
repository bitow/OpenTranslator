'use strict';
// Инъектор MV/MZ-хука: файл скопирован, index.html пропатчен, бэкап есть.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installMvHook } = require('../server/launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-mv-'));
const OT = path.join(tmp, 'ot');
fs.mkdirSync(path.join(OT, 'hooks', 'mv'), { recursive: true });
fs.writeFileSync(path.join(OT, 'hooks', 'mv', 'ot_hook.js'), '/* hook */', 'utf8');

// раскладка MV: www/index.html + www/js/main.js
const mvRoot = path.join(tmp, 'mv-game');
fs.mkdirSync(path.join(mvRoot, 'www', 'js'), { recursive: true });
const mvIdx = path.join(mvRoot, 'www', 'index.html');
fs.writeFileSync(mvIdx, '<html><body>\n    <script type="text/javascript" src="js/main.js"></script>\n</body></html>', 'utf8');
fs.writeFileSync(path.join(mvRoot, 'www', 'js', 'main.js'), '// main', 'utf8');
fs.writeFileSync(path.join(mvRoot, 'www', 'js', 'rpg_objects.js'), '// mv marker', 'utf8');
const mvExe = path.join(mvRoot, 'Game.exe');
fs.writeFileSync(mvExe, 'x', 'utf8');

const hookPath = installMvHook(mvExe, OT);
assert.ok(hookPath && fs.existsSync(hookPath), 'хук скопирован');
const html = fs.readFileSync(mvIdx, 'utf8');
assert.ok(html.includes('src="js/ot_hook.js"'), 'script-строка добавлена');
const iTags = html.split('\n').filter(l => l.includes('script'));
assert.ok(iTags[0].includes('ot_hook.js') && iTags[1].includes('main.js'), 'хук идёт ПЕРЕД main.js');
assert.ok(fs.existsSync(mvIdx + '.otbak'), 'бэкап создан');
assert.ok(!fs.readFileSync(mvIdx + '.otbak', 'utf8').includes('ot_hook.js'), 'в бэкапе нет хука');

// повторный вызов не дублирует строку
installMvHook(mvExe, OT);
assert.strictEqual(html.split('ot_hook.js').length, fs.readFileSync(mvIdx, 'utf8').split('ot_hook.js').length);
const again = fs.readFileSync(mvIdx, 'utf8').split('src="js/ot_hook.js"').length - 1;
assert.strictEqual(again, 1, 'один script-тег после повторного вызова');

// раскладка MZ: плоская (index.html + js/main.js в корне игры)
const mzRoot = path.join(tmp, 'mz-game');
fs.mkdirSync(path.join(mzRoot, 'js'), { recursive: true });
fs.writeFileSync(path.join(mzRoot, 'index.html'), '<html><body><script src="js/main.js"></script></body></html>', 'utf8');
fs.writeFileSync(path.join(mzRoot, 'js', 'main.js'), '// main', 'utf8');
fs.writeFileSync(path.join(mzRoot, 'js', 'rmmz_objects.js'), '// mz marker', 'utf8');
const mzExe = path.join(mzRoot, 'Game.exe');
fs.writeFileSync(mzExe, 'x', 'utf8');
installMvHook(mzExe, OT);
assert.ok(fs.readFileSync(path.join(mzRoot, 'index.html'), 'utf8').includes('ot_hook.js'), 'MZ-раскладка пропатчена');
assert.ok(fs.existsSync(path.join(mzRoot, 'js', 'ot_hook.js')), 'MZ: хук скопирован');

// не-игра: хук не ставится
const plain = path.join(tmp, 'plain');
fs.mkdirSync(plain, { recursive: true });
fs.writeFileSync(path.join(plain, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(installMvHook(path.join(plain, 'Game.exe'), OT), null);

console.log('mv-hook.test.js: ok');