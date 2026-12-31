'use strict';
// Удаление инструмента из игры: ничего не теряется и ничего нашего не остаётся.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const launch = require('../server/launch');

const root = path.join(__dirname, '..');
const game = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-uninstall-'));
const at = (p) => path.join(game, p);
const put = (p, v) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), v); };

try {
  put('Game.exe', 'MZ');
  // Оригинал переименован в бэкап (так делает Unity-хук с 0Harmony.dll).
  put('Game_Data/Managed/0Harmony.dll.otbak', 'original');
  put('_OtScripts/ot_hook.rb', '# hook');
  put('mkxp.json', '{"preloadScript":["_OtScripts/ot_hook.rb"]}');
  put('tools/Plugin.cs', '// чужой файл игры');
  put('RemoveOpenTranslator.bat', 'x');
  // Маркеры .otsrc от наших шрифтов (RGSS/Ren'Py/NW) тоже должны убираться.
  put('Fonts/ot_cyrillic.ttf', 'font');
  put('Fonts/ot_cyrillic.ttf.otsrc', 'mark');
  put('www/ot_font.ttf', 'font');
  put('www/ot_font.ttf.otsrc', 'mark');

  const r = launch.uninstallTool(at('Game.exe'), root, { keepRemoveBat: true });

  assert.strictEqual(fs.readFileSync(at('Game_Data/Managed/0Harmony.dll'), 'utf8'), 'original');
  assert.ok(!fs.existsSync(at('_OtScripts')), '_OtScripts удалён');
  assert.ok(!fs.existsSync(at('mkxp.json')), 'созданный нами mkxp.json удалён');
  assert.ok(!fs.existsSync(at('Fonts/ot_cyrillic.ttf')) && !fs.existsSync(at('Fonts/ot_cyrillic.ttf.otsrc')),
    'шрифт RGSS и его .otsrc удалены');
  assert.ok(!fs.existsSync(at('Fonts')), 'пустой каталог Fonts убран');
  assert.ok(!fs.existsSync(at('www/ot_font.ttf')) && !fs.existsSync(at('www/ot_font.ttf.otsrc')),
    'шрифт NW и его .otsrc удалены');
  assert.ok(fs.existsSync(at('tools/Plugin.cs')), 'чужой Plugin.cs сохранён');
  assert.ok(fs.existsSync(at('RemoveOpenTranslator.bat')), 'bat не удаляет сам себя во время работы');
  assert.deepStrictEqual(r.failed, []);

  // Наш BepInEx без чужих плагинов удаляется целиком.
  const proxy = path.join(root, 'hooks', 'unity', 'bepinex', 'winhttp.dll');
  if (fs.existsSync(proxy)) {
    fs.copyFileSync(proxy, at('winhttp.dll'));
    put('BepInEx/plugins/OtHook.dll', 'x');
    launch.uninstallTool(at('Game.exe'), root);
    assert.ok(!fs.existsSync(at('winhttp.dll')) && !fs.existsSync(at('BepInEx')), 'BepInEx убран');
    // Чужой плагин — загрузчик остаётся.
    fs.copyFileSync(proxy, at('winhttp.dll'));
    put('BepInEx/plugins/Other.dll', 'x');
    launch.uninstallTool(at('Game.exe'), root);
    assert.ok(fs.existsSync(at('winhttp.dll')) && fs.existsSync(at('BepInEx/plugins/Other.dll')));
  }
  console.log('uninstall: ok');
} finally {
  fs.rmSync(game, { recursive: true, force: true });
}
