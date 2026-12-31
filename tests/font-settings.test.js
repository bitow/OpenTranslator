'use strict';
// Тесты  (часть 1): конфиг шрифта (config.font + per-game override
// в библиотеке) и швы per-engine (статика хука/MV + функционал RGSS/Ren'Py
// через installFontPack с fontCfg). Образцы — tests/fonts.test.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fonts = require('../server/fonts');
const { Config } = require('../server/config');
const { Library } = require('../server/library');

const ROOT = path.join(__dirname, '..');

// Минимальный валидный TTF с name-таблицей (family) — как в fonts.test.js.
function makeTestTtf(family) {
  const strBE = Buffer.alloc(family.length * 2);
  for (let i = 0; i < family.length; i++) {
    const c = family.charCodeAt(i);
    strBE[i * 2] = (c >> 8) & 0xff;   // UTF-16BE
    strBE[i * 2 + 1] = c & 0xff;
  }
  const rec = Buffer.alloc(12);
  rec.writeUInt16BE(3, 0);        // platform: Windows
  rec.writeUInt16BE(1, 2);        // encoding: Unicode BMP
  rec.writeUInt16BE(0x0409, 4);   // language: en-US
  rec.writeUInt16BE(1, 6);        // nameID 1: family
  rec.writeUInt16BE(strBE.length, 8);
  rec.writeUInt16BE(0, 10);       // offset в string storage
  const nameTable = Buffer.concat([
    (() => { const b = Buffer.alloc(6); b.writeUInt16BE(0, 0); b.writeUInt16BE(1, 2); b.writeUInt16BE(18, 4); return b; })(),
    rec, strBE
  ]);
  const header = Buffer.alloc(12);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(1, 4);     // numTables
  header.writeUInt16BE(16, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);
  const tableRec = Buffer.alloc(16);
  tableRec.write('name', 0, 'latin1');
  tableRec.writeUInt32BE(0, 4);
  tableRec.writeUInt32BE(28, 8);  // offset таблицы (12 + 16)
  tableRec.writeUInt32BE(nameTable.length, 12);
  return Buffer.concat([header, tableRec, nameTable]);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-fontset-'));
const otDir = path.join(tmp, 'ot');
const fontsDir = path.join(otDir, 'data', 'fonts');
fs.mkdirSync(fontsDir, { recursive: true });
const catalogTtf = path.join(fontsDir, fonts.FONT_FILE_NAME);
fs.writeFileSync(catalogTtf, makeTestTtf('Unifont Smooth'));
const customTtf = path.join(fontsDir, 'custom.ttf');
fs.writeFileSync(customTtf, makeTestTtf('Custom Family'));

// 1. Конфиг: дефолт config.font + mergePatch + персистентность.
const cfgFile = path.join(tmp, 'config.json');
const cfg = new Config(cfgFile).load();
assert.deepStrictEqual(cfg.get('font'), { fontFamily: '', fontScale: 100 }, 'дефолт font');
cfg.mergePatch({ font: { fontFamily: 'custom.ttf', fontScale: 130 } });
assert.strictEqual(cfg.get('font.fontScale'), 130);
assert.strictEqual(cfg.get('font.fontFamily'), 'custom.ttf');
const cfg2 = new Config(cfgFile).load();
assert.strictEqual(cfg2.get('font.fontScale'), 130, 'персистентность после reload');

// 2. resolveFontConfig: глобальный конфиг, per-game override, валидация.
assert.deepStrictEqual(
  fonts.resolveFontConfig(cfg2, null),
  { fontFamily: 'custom.ttf', fontScale: 130 },
  'без записи библиотеки — глобальный config.font'
);
assert.deepStrictEqual(
  fonts.resolveFontConfig(cfg2, { fontFamily: '', fontScale: 80 }),
  { fontFamily: 'custom.ttf', fontScale: 80 },
  'per-game fontScale перекрывает глобальный, пустое fontFamily — глобальное'
);
assert.deepStrictEqual(
  fonts.resolveFontConfig(cfg2, { fontFamily: 'other.ttf', fontScale: 50 }),
  { fontFamily: 'other.ttf', fontScale: 50 },
  'per-game fontFamily перекрывает глобальный'
);
assert.deepStrictEqual(
  fonts.resolveFontConfig(cfg2, { fontScale: 500 }),
  { fontFamily: 'custom.ttf', fontScale: 130 },
  'пер-game scale вне 50..200 — откат к глобальному'
);
assert.deepStrictEqual(
  fonts.resolveFontConfig(new Config(path.join(tmp, 'empty.json')).load(), null),
  { fontFamily: '', fontScale: 100 },
  'пустой конфиг — дефолты'
);

// 3. clampFontScale.
assert.strictEqual(fonts.clampFontScale(130), 130);
assert.strictEqual(fonts.clampFontScale('150'), 150);
assert.strictEqual(fonts.clampFontScale(300), null, 'выше 200 — null');
assert.strictEqual(fonts.clampFontScale(49), null, 'ниже 50 — null');
assert.strictEqual(fonts.clampFontScale('abc'), null);

// 4. listFontsWithFamily: каталог data/fonts → [{file, family}].
const list = fonts.listFontsWithFamily(otDir);
assert.ok(Array.isArray(list) && list.length >= 2, 'нашли оба ttf');
const byFile = Object.fromEntries(list.map(x => [x.file, x.family]));
assert.strictEqual(byFile[fonts.FONT_FILE_NAME], 'Unifont Smooth');
assert.strictEqual(byFile['custom.ttf'], 'Custom Family');

// 5. copyFontIfChanged: маркер + перезапись при смене семейства.
const dst = path.join(tmp, 'dst.ttf');
assert.strictEqual(fonts.copyFontIfChanged(catalogTtf, dst), true, 'первая копия');
assert.ok(fs.existsSync(dst + '.otsrc'), 'маркер <dst>.otsrc');
assert.strictEqual(fonts.copyFontIfChanged(catalogTtf, dst), false, 'повтор — без изменений');
assert.strictEqual(fonts.copyFontIfChanged(customTtf, dst), true, 'смена семейства — перезапись');
assert.strictEqual(fonts.readTtfFamily(fs.readFileSync(dst)), 'Custom Family', 'копия = новый ttf');

// 6. Библиотека: per-game поля fontFamily/fontScale проходят add/update.
const libFile = path.join(tmp, 'library.json');
const lib = new Library(libFile).load();
const g = lib.add({ name: 'Тест', exe: path.join(tmp, 'game', 'Game.exe') });
lib.update(g.id, { fontFamily: 'custom.ttf', fontScale: 120 });
const g2 = lib.get(g.id);
assert.strictEqual(g2.fontFamily, 'custom.ttf');
assert.strictEqual(g2.fontScale, 120);
const lib2 = new Library(libFile).load();
assert.strictEqual(lib2.get(g.id).fontScale, 120, 'персистентность per-game полей');

// 7. MV: installFontPack('mv', fontCfg) — выбранное семейство копируется
//    как ot_cyrillic.ttf + css пропатчен; масштаб идёт через env (хук).
const mvRoot = path.join(tmp, 'mv-game');
fs.mkdirSync(path.join(mvRoot, 'www', 'js'), { recursive: true });
fs.mkdirSync(path.join(mvRoot, 'www', 'fonts'), { recursive: true });
fs.writeFileSync(path.join(mvRoot, 'www', 'index.html'),
  '<html><head></head><body>\n<script type="text/javascript" src="js/main.js"></script>\n</body></html>');
fs.writeFileSync(path.join(mvRoot, 'www', 'js', 'main.js'), '// MV main');
fs.writeFileSync(path.join(mvRoot, 'www', 'js', 'rpg_objects.js'), '// MV marker');
fs.writeFileSync(path.join(mvRoot, 'www', 'fonts', 'gamefont.css'),
  '@font-face {\n    font-family: GameFont;\n    src: url("mplus-1m-regular.ttf");\n}\n');
const mvExe = path.join(mvRoot, 'Game.exe');
fs.writeFileSync(mvExe, 'exe');
const mvRes = fonts.installFontPack(mvExe, otDir, 'mv', { fontFamily: 'custom.ttf', fontScale: 130 });
assert.ok(mvRes && mvRes.engine === 'mv' && mvRes.copied === true);
const mvTtf = fs.readFileSync(path.join(mvRoot, 'www', 'fonts', 'ot_cyrillic.ttf'));
assert.strictEqual(fonts.readTtfFamily(mvTtf), 'Custom Family', 'в игру скопировано выбранное семейство');
const cssOut = fs.readFileSync(path.join(mvRoot, 'www', 'fonts', 'gamefont.css'), 'utf8');
assert.ok(cssOut.includes('/* ot-cyr */'), 'css пропатчен');
// Смена семейства перезаписывает копию (маркер .otsrc).
fonts.installFontPack(mvExe, otDir, 'mv', { fontFamily: '', fontScale: 100 });
assert.strictEqual(fonts.readTtfFamily(fs.readFileSync(path.join(mvRoot, 'www', 'fonts', 'ot_cyrillic.ttf'))),
  'Unifont Smooth', 'возврат к дефолту перезаписал копию');

// 8. MV-хук: статика шва масштаба (env + prototype-аксессор fontSize).
const hookSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
assert.ok(hookSrc.includes('OT_FONT_SCALE'), 'хук читает env OT_FONT_SCALE');
assert.ok(hookSrc.includes('Bitmap.prototype'), 'хук трогает Bitmap.prototype');
assert.ok(/fontSize/.test(hookSrc) && /__otFontScaled/.test(hookSrc), 'аксессор fontSize + маркер');
assert.ok(hookSrc.includes('wrapFontScale'), 'шов вызывается из boot-цикла');

// 9. RGSS: fontScale в игровой и runtime mkxp.json (нативная опция mkxp-z).
const rgssRoot = path.join(tmp, 'rgss-game');
fs.mkdirSync(path.join(rgssRoot, 'Data'), { recursive: true });
fs.writeFileSync(path.join(rgssRoot, 'Data', 'Scripts.rvdata2'), 'x');
fs.writeFileSync(path.join(rgssRoot, 'mkxp.json'), JSON.stringify({ RTP: [], midiSoundFont: '' }));
const playerDir = path.join(otDir, 'runtime', 'mkxp-z');
fs.mkdirSync(playerDir, { recursive: true });
fs.writeFileSync(path.join(playerDir, 'mkxp.json'), JSON.stringify({ RTP: [] }));
const rgssExe = path.join(rgssRoot, 'Game.exe');
fs.writeFileSync(rgssExe, 'exe');
const rgssRes = fonts.installFontPack(rgssExe, otDir, 'rgss', { fontScale: 130 });
assert.ok(rgssRes && rgssRes.engine === 'rgss');
const rgssCfg = JSON.parse(fs.readFileSync(path.join(rgssRoot, 'mkxp.json'), 'utf8'));
assert.strictEqual(rgssCfg.fontScale, 1.3, '130% → fontScale 1.3');
const plCfg = JSON.parse(fs.readFileSync(path.join(playerDir, 'mkxp.json'), 'utf8'));
assert.strictEqual(plCfg.fontScale, 1.3, 'runtime-конфиг тоже');
// 100% сбрасывает Previously выставленный масштаб.
fonts.installFontPack(rgssExe, otDir, 'rgss', { fontScale: 100 });
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(rgssRoot, 'mkxp.json'), 'utf8')).fontScale, 1);

// 10. Ren'Py: rpy с init-offset-блоком масштаба (150% → 1.5).
const renpyRoot = path.join(tmp, 'renpy-game');
fs.mkdirSync(path.join(renpyRoot, 'game'), { recursive: true });
fs.mkdirSync(path.join(renpyRoot, 'renpy'), { recursive: true });
fs.writeFileSync(path.join(renpyRoot, 'game', 'script.rpy'), '# game\n');
const renpyExe = path.join(renpyRoot, 'Game.exe');
fs.writeFileSync(renpyExe, 'exe');
const renpyRes = fonts.installFontPack(renpyExe, otDir, 'renpy', { fontScale: 150 });
assert.ok(renpyRes && renpyRes.engine === 'renpy');
const rpy = fs.readFileSync(path.join(renpyRoot, 'game', 'ot_font.rpy'), 'utf8');
assert.ok(rpy.includes('init 999 python:'), 'поздний init-блок (после init игры)');
assert.ok(rpy.includes('_OT_FONT_SCALE = 1.5'), 'масштаб 150% → 1.5');
assert.ok(rpy.includes('gui.text_font = _OT_FONT'), 'family-шов на месте');
assert.ok(rpy.includes('config.build_styles_callbacks.append(_ot_font_hook)'), 'патч из build_styles_callbacks (после deferred-стилей)');
assert.ok(rpy.includes('_state["reg"]') && rpy.includes('_ot_newreg'), 'идемпотентный масштаб (реестр исходных size)');
// 100% — блок масштаба не пишется.
fonts.installFontPack(renpyExe, otDir, 'renpy', { fontScale: 100 });
const rpy100 = fs.readFileSync(path.join(renpyRoot, 'game', 'ot_font.rpy'), 'utf8');
assert.ok(!rpy100.includes('_OT_FONT_SCALE'), '100% — без блока масштаба');
assert.ok(!rpy100.includes('_ot_newreg'), '100% — без кода масштаба');
assert.ok(rpy100.includes('init 999 python:'), 'базовый rpy на месте');
assert.ok(rpy100.includes('_OT_FONT = "' + fonts.FONT_FILE_NAME + '"'), 'шрифт на месте');
// Без TTF в game/ ot_font.rpy не пишется (иначе Ren'Py упал бы на загрузке шрифта);
// при перезаписи rpy старый ot_font.rpyc удаляется (форс перекомпиляции).
{
  const ttf = path.join(renpyRoot, 'game', fonts.FONT_FILE_NAME);
  const rpyc = path.join(renpyRoot, 'game', 'ot_font.rpyc');
  fs.writeFileSync(rpyc, 'stale');
  fonts.installFontPack(renpyExe, otDir, 'renpy', { fontScale: 120 });
  assert.ok(!fs.existsSync(rpyc), 'старый rpyc удалён при перезаписи rpy');
  const noFontGame = path.join(tmp, 'renpy-nofont');
  fs.mkdirSync(path.join(noFontGame, 'game'), { recursive: true });
  fs.mkdirSync(path.join(noFontGame, 'renpy'), { recursive: true });
  fs.writeFileSync(path.join(noFontGame, 'game', 'script.rpy'), '#');
  fs.writeFileSync(path.join(noFontGame, 'Game.exe'), 'exe');
  const r2 = fonts.installRenpyFont(path.join(noFontGame, 'Game.exe'), otDir, path.join(tmp, 'no-such-font.ttf'), 100);
  assert.ok(r2 && r2.missingFont === true, 'нет TTF — missingFont');
  assert.ok(!fs.existsSync(path.join(noFontGame, 'game', 'ot_font.rpy')), 'rpy не записан без TTF');
  assert.ok(fs.existsSync(ttf), 'ttf на месте');
}

// 11. index.js: все три launch-ветки несут OT_FONT_SCALE + роуты.
const idxSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
const scaleHits = (idxSrc.match(/OT_FONT_SCALE/g) || []).length;
assert.ok(scaleHits >= 3, 'env OT_FONT_SCALE в batch/HTTP/CLI ветках (нашли ' + scaleHits + ')');
assert.ok(idxSrc.includes("'/api/fonts'"), 'роут GET /api/fonts');
assert.ok(idxSrc.includes("'/api/error-report/compile'"), 'роут compile');
assert.ok(idxSrc.includes("'/api/error-report/save'"), 'роут save');
assert.ok(idxSrc.includes('resolveFontConfig'), 'resolveFontConfig в launch-ветках');

// 12. UI-статика: карточка «Шрифт игры» + обработчики.
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
assert.ok(html.includes('id="setFontFamily"') && html.includes('id="setFontScale"'), 'select + slider');
assert.ok(html.includes('id="btnFontSave"') && html.includes('Шрифт игры'), 'карточка «Шрифт игры»');
assert.ok(html.includes('min="50" max="200"'), 'слайдер 50–200%');
const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
assert.ok(appSrc.includes('fillFontForm') && appSrc.includes('loadFontCatalog'), 'заполнение формы');
assert.ok(appSrc.includes("'/api/fonts'"), 'клиент тянет каталог шрифтов');
assert.ok(appSrc.includes('btnFontSave'), 'кнопка сохранения');

// 13. MV-хук в vm: OT_FONT_SCALE масштабирует Bitmap.fontSize (и измерение
//     ширины тем же шрифтом), а lineHeight — пропорционально (иначе строки
//     накладываются: 28*1.5=42 > 36).
{
  const vm = require('vm');
  const hookSrc2 = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
  function runMv(scaleEnv, lineHeightSrc) {
    const intervals = [];
    function Bitmap(w, h) { this.initialize(w, h); }
    Bitmap.prototype.initialize = function (w, h) {
      this._w = w; this.fontFace = 'GameFont'; this.fontSize = 28;
      this._lastFont = '';
    };
    Bitmap.prototype._makeFontNameText = function () { return this.fontSize + 'px ' + this.fontFace; };
    Bitmap.prototype.measureTextWidth = function (text) {
      this._lastFont = this._makeFontNameText();
      return String(text || '').length * this.fontSize; // «ширина» пропорциональна размеру
    };
    function Window_Base() {}
    if (lineHeightSrc) Window_Base.prototype.lineHeight = lineHeightSrc;
    else Window_Base.prototype.lineHeight = function () { return 36; };
    const sb = {
      Bitmap: Bitmap, Window_Base: Window_Base,
      $gameVariables: null,
      location: { href: 'file:///g/www/index.html', search: '', pathname: '/www/index.html' },
      navigator: {}, history: { replaceState: function () {} },
      document: { title: 't' },
      fetch: function () {},
      XMLHttpRequest: function () { this.open = function () {}; this.setRequestHeader = function () {}; this.send = function () { throw new Error('no net'); }; },
      setInterval: function (fn) { intervals.push(fn); return intervals.length; },
      clearInterval: function () {},
      console: { log: function () {} },
      require: function (name) {
        if (name === 'process') return { env: { OT_GAME_EXE: 'C:\\g\\Game.exe', OT_NODE_EXE: process.execPath, OT_FONT_SCALE: scaleEnv } };
        if (name === 'fs') return { readFileSync: function () { return ''; }, appendFileSync: function () {} };
        if (name === 'child_process') return { execFileSync: function () { return ''; } };
        return require(name);
      }
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(hookSrc2, sb, { filename: 'ot_hook.js' });
    return { sb: sb, Bitmap: Bitmap, Window_Base: Window_Base, intervals: intervals };
  }
  // 150%: fontSize 28 → 42; setter пересчитывает базу (20 → 30).
  const r150 = runMv('150');
  const b = new r150.Bitmap(100, 100);
  assert.strictEqual(b.fontSize, 42, 'fontSize 28 × 1.5 = 42');
  assert.strictEqual(b._makeFontNameText(), '42px GameFont', 'drawText-шрифт масштабирован');
  b.fontSize = 20;
  assert.strictEqual(b.fontSize, 30, 'сеттер: 20 × 1.5 = 30');
  // Измерение ширины идёт тем же (масштабированным) шрифтом.
  const w = b.measureTextWidth('абв');
  assert.strictEqual(b._lastFont, '30px GameFont', 'measureTextWidth тем же шрифтом');
  assert.strictEqual(w, 3 * 30, 'ширина пропорциональна масштабированному размеру');
  const wb = new r150.Window_Base();
  assert.strictEqual(wb.lineHeight(), 54, 'lineHeight 36 × 1.5 = 54 (строки не наложатся)');
  // Плагинный lineHeight, уже зависящий от fontSize, не масштабируется дважды.
  const rPlug = runMv('150', function () { return this.contents.fontSize + 8; });
  const wb2 = new rPlug.Window_Base();
  wb2.contents = new rPlug.Bitmap(10, 10); // 28 → 42 (геттер)
  assert.strictEqual(wb2.lineHeight(), 50, 'lineHeight от fontSize не удваивает масштаб (42+8)');
  // 100%: аксессор не ставится, поведение движка не меняется.
  const r100 = runMv('100');
  const b100 = new r100.Bitmap(10, 10);
  assert.strictEqual(b100.fontSize, 28, '100% — исходный размер');
  assert.ok(!Object.prototype.hasOwnProperty.call(b100, '__otFontScaled'), '100% — без обёртки');
  assert.strictEqual(new r100.Window_Base().lineHeight(), 36, '100% — lineHeight исходный');
}

// 14. NW-хук: статика CSS-инжекта (OTFont/ot_font.ttf/zoom) — VM-прогон в nw-hook.test.js.
{
  const nwHookSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'nw', 'ot_hook.js'), 'utf8');
  assert.ok(nwHookSrc.includes('OT_FONT_SCALE'), 'NW-хук читает OT_FONT_SCALE');
  assert.ok(nwHookSrc.includes("font-family: 'OTFont'") && nwHookSrc.includes('ot_font.ttf'), 'NW: @font-face OTFont');
  assert.ok(nwHookSrc.includes('style.zoom'), 'NW: масштаб через zoom');
  assert.ok(nwHookSrc.includes('data-ot-icon'), 'NW: защита иконочных шрифтов');
}

// 15. MV-хук: живая смена размера без перезапуска (poll /api/game/font):
//     100% → 150% → 100% — Bitmap.fontSize/lineHeight и окна сцены
//     обновляются на лету (без перезапуска игры).
{
  const vm = require('vm');
  const hookSrc3 = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
  const intervals = [];
  const fontResp = { fontScale: 100, fontFamily: '' };
  function Bitmap(w, h) { this.initialize(w, h); }
  Bitmap.prototype.initialize = function (w, h) {
    this._w = w; this.fontFace = 'GameFont'; this.fontSize = 28;
  };
  Bitmap.prototype._makeFontNameText = function () { return this.fontSize + 'px ' + this.fontFace; };
  function Window_Base() {}
  Window_Base.prototype.lineHeight = function () { return 36; };
  Window_Base.prototype.resetFontSettings = function () { this._reset = (this._reset || 0) + 1; };
  Window_Base.prototype.refresh = function () { this._refreshed = (this._refreshed || 0) + 1; };
  function Window_Message() { this._textState = { index: 0 }; }
  Window_Message.prototype.startMessage = function () {
    this._started = (this._started || 0) + 1; this._textState = { index: 0 };
  };
  const statusWin = new Window_Base();
  const msgWin = new Window_Message();
  const scene = { children: [statusWin, msgWin] };
  const sb = {
    Bitmap: Bitmap, Window_Base: Window_Base,
    $gameVariables: null,
    $gameMessage: { _texts: ['реплика'] },
    SceneManager: { _scene: scene },
    location: { href: 'file:///g/www/index.html', search: '', pathname: '/www/index.html' },
    navigator: {}, history: { replaceState: function () {} },
    document: { title: 't' },
    fetch: function () {
      return Promise.resolve({ json: function () { return Promise.resolve(fontResp); } });
    },
    XMLHttpRequest: function () { this.open = function () {}; this.setRequestHeader = function () {}; this.send = function () { throw new Error('no net'); }; },
    setInterval: function (fn) { intervals.push(fn); return intervals.length; },
    clearInterval: function () {},
    console: { log: function () {} },
    require: function (name) {
      if (name === 'process') return { env: { OT_GAME_EXE: 'C:\\g\\Game.exe', OT_NODE_EXE: process.execPath, OT_FONT_SCALE: '100' } };
      if (name === 'fs') return { readFileSync: function () { return ''; }, appendFileSync: function () {} };
      if (name === 'child_process') return { execFileSync: function () { return ''; } };
      return require(name);
    }
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(hookSrc3, sb, { filename: 'ot_hook.js' });
  const tickWait = () => new Promise((r) => setTimeout(r, 0));
  (async () => {
    await tickWait(); // первый poll (100%): база, перерисовки нет
    const b = new sb.Bitmap(100, 100);
    assert.strictEqual(b.fontSize, 28, 'старт 100% — 28');
    assert.strictEqual(statusWin._refreshed || 0, 0, 'на старте окна не перерисовываются');
    // На сервере выставили 150% — следующий poll применяет без перезапуска.
    fontResp.fontScale = 150;
    intervals.forEach(function (fn) { try { fn(); } catch (e) { /* прочие тики */ } });
    await tickWait();
    assert.strictEqual(b.fontSize, 42, 'живой 150%: уже созданный Bitmap 28→42');
    assert.strictEqual(b._makeFontNameText(), '42px GameFont', 'drawText-шрифт обновлён');
    assert.strictEqual(new sb.Bitmap(10, 10).fontSize, 42, 'новые Bitmap тоже 42');
    assert.strictEqual(new sb.Window_Base().lineHeight(), 54, 'lineHeight живой 36→54');
    assert.ok(statusWin._refreshed >= 1, 'окна сцены перерисованы (refresh)');
    assert.ok(statusWin._reset >= 1, 'resetFontSettings вызван');
    assert.ok(msgWin._started >= 1 && msgWin._textState, 'Window_Message перезапущен (startMessage, _textState сброшен)');
    // Возврат на 100% — размеры возвращаются.
    fontResp.fontScale = 100;
    intervals.forEach(function (fn) { try { fn(); } catch (e) { /* прочие тики */ } });
    await tickWait();
    assert.strictEqual(b.fontSize, 28, 'обратно 100%: 42→28');
    assert.strictEqual(new sb.Window_Base().lineHeight(), 36, 'lineHeight обратно 36');
    console.log('font-settings: OK');
  })().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
  });
}