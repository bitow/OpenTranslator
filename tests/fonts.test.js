'use strict';
// Тесты : каталог шрифтов data/fonts/ + подмена per-engine.
// Запуск: node tests/fonts.test.js (или tests/run-all.js).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fonts = require('../server/fonts');

// --- Минимальный валидный TTF с name-таблицей (family) ------------
// sfnt-заголовок + одна таблица 'name' (format 0, 1 запись, platform 3).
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
  tableRec.writeUInt32BE(28, 8);  // offset таблицы
  tableRec.writeUInt32BE(nameTable.length, 12);
  return Buffer.concat([header, tableRec, nameTable]);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-fonts-'));
const otDir = path.join(tmp, 'ot');
const fontsDir = path.join(otDir, 'data', 'fonts');
fs.mkdirSync(fontsDir, { recursive: true });
const catalogTtf = path.join(fontsDir, fonts.FONT_FILE_NAME);
fs.writeFileSync(catalogTtf, makeTestTtf('Unifont Smooth'));

// 1. readTtfFamily: имя семьи из name-таблицы.
assert.strictEqual(fonts.readTtfFamily(fs.readFileSync(catalogTtf)), 'Unifont Smooth');
assert.strictEqual(fonts.readTtfFamily(Buffer.from('мусор')), null);

// 2. Каталог: listFonts находит канонический файл.
assert.deepStrictEqual(fonts.listFonts(otDir), [fonts.FONT_FILE_NAME]);
assert.strictEqual(fonts.findFontFile(otDir), catalogTtf);
// Фолбэк на оригинальный Ot — когда каталог пуст.
const emptyDir = path.join(tmp, 'empty-ot');
fs.mkdirSync(emptyDir, { recursive: true });
// (в тестах ../Ot может не быть — findFontFile вернёт null или путь)
fonts.findFontFile(emptyDir); // не бросает

// 3. patchGamefontCss: unicode-range + доп. face, идемпотентно.
const cssIn = [
  '@font-face {',
  '    font-family: GameFont;',
  '    src: url("mplus-1m-regular.ttf");',
  '}'
].join('\n');
const patched = fonts.patchGamefontCss(cssIn, 'ot_cyrillic.ttf');
assert.strictEqual(patched.changed, true);
assert.ok(patched.css.includes('unicode-range: ' + fonts.NON_CYRILLIC_RANGE), 'range исходному face');
assert.ok(patched.css.includes('font-family: "GameFont"'), 'доп. face с тем же family');
assert.ok(patched.css.includes('src: url("ot_cyrillic.ttf")'), 'src на наш ttf');
assert.ok(patched.css.includes('unicode-range: ' + fonts.CYRILLIC_RANGE), 'кириллический range');
assert.deepStrictEqual(fonts.patchGamefontCss(patched.css, 'ot_cyrillic.ttf'), { css: patched.css, changed: false }, 'идемпотентность');

// 4. MV: installFontPack('mv') — копия TTF + пропатченный css.
const mvRoot = path.join(tmp, 'mv-game');
fs.mkdirSync(path.join(mvRoot, 'www', 'js'), { recursive: true });
fs.mkdirSync(path.join(mvRoot, 'www', 'fonts'), { recursive: true });
fs.writeFileSync(path.join(mvRoot, 'www', 'index.html'),
  '<html><head></head><body>\n<script type="text/javascript" src="js/main.js"></script>\n</body></html>');
fs.writeFileSync(path.join(mvRoot, 'www', 'js', 'main.js'), '// MV main');
fs.writeFileSync(path.join(mvRoot, 'www', 'js', 'rpg_objects.js'), '// MV marker');
fs.writeFileSync(path.join(mvRoot, 'www', 'fonts', 'gamefont.css'), cssIn + '\n');
const mvExe = path.join(mvRoot, 'Game.exe');
fs.writeFileSync(mvExe, 'exe');
assert.strictEqual(fonts.detectEngine(mvExe), 'mv');
const mvRes = fonts.installFontPack(mvExe, otDir, 'mv');
assert.ok(mvRes && mvRes.engine === 'mv' && mvRes.copied === true);
assert.ok(fs.existsSync(path.join(mvRoot, 'www', 'fonts', 'ot_cyrillic.ttf')), 'ttf в www/fonts');
const cssOut = fs.readFileSync(path.join(mvRoot, 'www', 'fonts', 'gamefont.css'), 'utf8');
assert.ok(cssOut.includes('/* ot-cyr */'));
assert.ok(fs.existsSync(path.join(mvRoot, 'www', 'fonts', 'gamefont.css.otbak')), 'бэкап css');
// Повторный запуск — без изменений.
const cssSnap = cssOut;
fonts.installFontPack(mvExe, otDir, 'mv');
assert.strictEqual(fs.readFileSync(path.join(mvRoot, 'www', 'fonts', 'gamefont.css'), 'utf8'), cssSnap);
assert.strictEqual(fs.statSync(path.join(mvRoot, 'www', 'fonts', 'ot_cyrillic.ttf')).size,
  fs.statSync(catalogTtf).size, 'копия не дублируется');

// 5. RGSS: installFontPack('rgss') — Fonts/ + fontSub/solidFonts в mkxp.json.
const rgssRoot = path.join(tmp, 'rgss-game');
fs.mkdirSync(path.join(rgssRoot, 'Data'), { recursive: true });
fs.writeFileSync(path.join(rgssRoot, 'Data', 'Scripts.rvdata2'), 'x');
fs.writeFileSync(path.join(rgssRoot, 'mkxp.json'), JSON.stringify({ RTP: [], midiSoundFont: '' }));
const playerDir = path.join(otDir, 'runtime', 'mkxp-z');
fs.mkdirSync(playerDir, { recursive: true });
fs.writeFileSync(path.join(playerDir, 'mkxp.json'), JSON.stringify({ RTP: [] }));
const rgssExe = path.join(rgssRoot, 'Game.exe');
fs.writeFileSync(rgssExe, 'exe');
assert.strictEqual(fonts.detectEngine(rgssExe), 'rgss');
const rgssRes = fonts.installFontPack(rgssExe, otDir, 'rgss');
assert.ok(rgssRes && rgssRes.engine === 'rgss');
assert.ok(fs.existsSync(path.join(rgssRoot, 'Fonts', 'ot_cyrillic.ttf')), 'ttf в Fonts/');
const cfg = JSON.parse(fs.readFileSync(path.join(rgssRoot, 'mkxp.json'), 'utf8'));
assert.ok(Array.isArray(cfg.fontSub) && cfg.fontSub.length > 0, 'fontSub не пуст');
assert.ok(cfg.fontSub.some(s => s.endsWith('>Unifont Smooth')), 'подмена на Unifont Smooth');
assert.ok(cfg.fontSub.some(s => /^Arial>/.test(s)), 'статическое семейство в fontSub');
assert.deepStrictEqual(cfg.solidFonts, ['Unifont Smooth'], 'solidFonts');
// Игровой mkxp.json не потерял ключи хука.
assert.deepStrictEqual(cfg.RTP, []);
// Runtime-конфиг тоже пропатчен.
const pcfg = JSON.parse(fs.readFileSync(path.join(playerDir, 'mkxp.json'), 'utf8'));
assert.ok(pcfg.fontSub && pcfg.fontSub.length > 0);
// Семьи из Fonts/ игры попадают в fontSub.
fs.writeFileSync(path.join(rgssRoot, 'Fonts', 'umeplus.ttf'), makeTestTtf('UM Plus Gothic'));
fonts.installFontPack(rgssExe, otDir, 'rgss');
const cfg2 = JSON.parse(fs.readFileSync(path.join(rgssRoot, 'mkxp.json'), 'utf8'));
assert.ok(cfg2.fontSub.some(s => /^UM Plus Gothic>/.test(s)), 'семья из Fonts/ в fontSub');
// Идемпотентность: второй прогон не дублирует записи.
const nSub = cfg2.fontSub.length;
fonts.installFontPack(rgssExe, otDir, 'rgss');
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(rgssRoot, 'mkxp.json'), 'utf8')).fontSub.length, nSub);

// 6. Ren'Py: installFontPack('renpy') — game/ ttf + ot_font.rpy.
const renpyRoot = path.join(tmp, 'renpy-game');
fs.mkdirSync(path.join(renpyRoot, 'game'), { recursive: true });
fs.mkdirSync(path.join(renpyRoot, 'renpy'), { recursive: true });
fs.writeFileSync(path.join(renpyRoot, 'game', 'script.rpy'), '# game\n');
const renpyExe = path.join(renpyRoot, 'Game.exe');
fs.writeFileSync(renpyExe, 'exe');
assert.strictEqual(fonts.detectEngine(renpyExe), 'renpy');
const renpyRes = fonts.installFontPack(renpyExe, otDir, 'renpy');
assert.ok(renpyRes && renpyRes.engine === 'renpy');
assert.ok(fs.existsSync(path.join(renpyRoot, 'game', 'ot_cyrillic.ttf')), 'ttf в game/');
const rpy = fs.readFileSync(path.join(renpyRoot, 'game', 'ot_font.rpy'), 'utf8');
assert.ok(rpy.includes('init 999 python:'), 'поздний init-блок (раньше deferred-стилей не применить)');
assert.ok(rpy.includes('gui.text_font = _OT_FONT'));
assert.ok(rpy.includes('renpy.style'), 'прямой патч стилей');
assert.ok(rpy.includes('config.build_styles_callbacks'), 'патч через build_styles_callbacks (после deferred-стилей)');
assert.ok(rpy.includes('font_replacement_map'), 'замена явных font "..." (what_font/{font=})');
assert.ok(rpy.includes('_OT_FONT = "' + fonts.FONT_FILE_NAME + '"'));
// Идемпотентность: rpy не перезаписывается лишнего.
const rpySnap = rpy;
fonts.installFontPack(renpyExe, otDir, 'renpy');
assert.strictEqual(fs.readFileSync(path.join(renpyRoot, 'game', 'ot_font.rpy'), 'utf8'), rpySnap);

// 7. Авто-детект движка (engine=null).
assert.ok(fonts.installFontPack(renpyExe, otDir, null));
assert.ok(fonts.installFontPack(mvExe, otDir));
// Не-игра (нет маркеров) — null, без исключения.
const plainRoot = path.join(tmp, 'plain');
fs.mkdirSync(plainRoot, { recursive: true });
const plainExe = path.join(plainRoot, 'Game.exe');
fs.writeFileSync(plainExe, 'exe');
assert.strictEqual(fonts.detectEngine(plainExe), null);
assert.strictEqual(fonts.installFontPack(plainExe, otDir, null), null);
// Нет шрифта в каталоге — null (без ../Ot в тестах).
const noFontDir = path.join(tmp, 'no-font');
fs.mkdirSync(noFontDir, { recursive: true });
assert.strictEqual(fonts.installFontPack(mvExe, noFontDir, 'mv'), null);

// 8. mergeFontConfig — чистая функция.
const cfgObj = { fontSub: ['Arial>Other'] };
assert.strictEqual(fonts.mergeFontConfig(cfgObj, 'Unifont Smooth', ['Arial', 'MS Gothic']), true);
assert.ok(cfgObj.fontSub.includes('MS Gothic>Unifont Smooth'));
assert.strictEqual(cfgObj.fontSub.filter(s => s.startsWith('Arial>')).length, 1, 'дедуп по from-семейству');
// Сменили шрифт: цель существующей пары перенацеливается на новое семейство
// (иначе смена шрифта в UI не действовала бы на уже записанные fontSub).
assert.ok(cfgObj.fontSub.includes('Arial>Unifont Smooth'), 'цель Arial перенацелена');
assert.strictEqual(fonts.mergeFontConfig(cfgObj, 'Unifont Smooth', ['MS Gothic']), false, 'повтор — без изменений');
assert.strictEqual(fonts.mergeFontConfig(cfgObj, 'Custom Family', ['Arial']), true, 'смена семейства — changed');
assert.ok(cfgObj.fontSub.includes('Arial>Custom Family'), 'новая цель подмены');
assert.strictEqual(cfgObj.fontSub.filter(s => s.startsWith('Arial>')).length, 1, 'дубля Arial нет');
assert.ok(cfgObj.solidFonts.includes('Custom Family'), 'новое семейство в solidFonts');

// 9. CSS-комментарий маркера: после /* ot-cyr */ не должно быть голого
//    текста (парсер считал его селектором и съедал следующий @font-face).
{
  const p = fonts.patchGamefontCss(cssIn, 'ot_cyrillic.ttf');
  const idx = p.css.indexOf('/* ot-cyr */');
  const line = p.css.slice(idx).split('\n')[0].trim();
  assert.strictEqual(line, '/* ot-cyr */', 'маркер — самостоятельный комментарий');
  assert.ok(!/\/\*\s*ot-cyr\s*\*\/\s*:/.test(p.css), 'нет текста-селектора после маркера');
  // Миграция старого битого патча: маркер + «: доп. face ...» в строке.
  const broken = p.css.replace('\n/* : доп. face для кириллических глифов (Unifont Smooth) */', ' : доп. face для кириллических глифов (Unifont Smooth)');
  assert.ok(broken.includes('/* ot-cyr */ :'));
  const rep = fonts.patchGamefontCss(broken, 'ot_cyrillic.ttf');
  assert.strictEqual(rep.changed, true, 'старый битый маркер чинится');
  assert.ok(!/\/\*\s*ot-cyr\s*\*\/\s*:/.test(rep.css), 'мусор после маркера убран');
  assert.ok(rep.css.includes('src: url("ot_cyrillic.ttf")'), 'кириллический face на месте');
  assert.deepStrictEqual(fonts.patchGamefontCss(rep.css, 'ot_cyrillic.ttf'), { css: rep.css, changed: false }, 'после починки — идемпотентно');
}

// 10. MZ без gamefont.css: создаём css с rmmz-семействами и <link> в index.html.
{
  const mzRoot = path.join(tmp, 'mz-nofont');
  fs.mkdirSync(path.join(mzRoot, 'js'), { recursive: true });
  fs.writeFileSync(path.join(mzRoot, 'index.html'),
    '<html><body>\\n<script type="text/javascript" src="js/main.js"></script>\\n</body></html>');
  fs.writeFileSync(path.join(mzRoot, 'js', 'main.js'), '// mz main');
  fs.writeFileSync(path.join(mzRoot, 'js', 'rmmz_core.js'), '// mz marker');
  const mzExe = path.join(mzRoot, 'Game.exe');
  fs.writeFileSync(mzExe, 'exe');
  assert.strictEqual(fonts.detectEngine(mzExe), 'mv', 'MZ — движок mv');
  const r = fonts.installFontPack(mzExe, otDir, null);
  assert.ok(r && r.engine === 'mv' && r.cssCreated === true, 'css создан');
  const css = fs.readFileSync(path.join(mzRoot, 'fonts', 'gamefont.css'), 'utf8');
  assert.ok(css.includes('"GameFont"') && css.includes('"rmmz-mainfont"') && css.includes('"rmmz-numberfont"'), 'все семейства MV/MZ');
  assert.ok(css.includes('url("ot_cyrillic.ttf")'));
  const htmlM = fs.readFileSync(path.join(mzRoot, 'index.html'), 'utf8');
  assert.ok(/href="fonts\/gamefont\.css"/.test(htmlM), '<link> на gamefont.css добавлен');
  assert.ok(fs.existsSync(path.join(mzRoot, 'index.html.otbak')), 'бэкап index.html');
  // повтор: css не переписывается (маркер), лицо остаётся цельным
  const snap = css;
  fonts.installFontPack(mzExe, otDir, null);
  assert.strictEqual(fs.readFileSync(path.join(mzRoot, 'fonts', 'gamefont.css'), 'utf8'), snap, 'повтор идемпотентен');
}

// 11. gamefont.css есть, но index.html его не подключает — link добавляется.
{
  const root = path.join(tmp, 'mv-nolink');
  fs.mkdirSync(path.join(root, 'www', 'js'), { recursive: true });
  fs.mkdirSync(path.join(root, 'www', 'fonts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'www', 'index.html'), '<html><body>\\n<script src="js/main.js"></script>\\n</body></html>');
  fs.writeFileSync(path.join(root, 'www', 'js', 'main.js'), '//');
  fs.writeFileSync(path.join(root, 'www', 'js', 'rpg_objects.js'), '//');
  fs.writeFileSync(path.join(root, 'www', 'fonts', 'gamefont.css'), cssIn + '\\n');
  const exe = path.join(root, 'Game.exe');
  fs.writeFileSync(exe, 'exe');
  fonts.installFontPack(exe, otDir, 'mv');
  assert.ok(/href="fonts\/gamefont\.css"/.test(fs.readFileSync(path.join(root, 'www', 'index.html'), 'utf8')), 'link добавлен существующему css');
}

// 12. NW.js/HTML: installNwFont + detectEngine('nw') + per-game семейство.
{
  fs.writeFileSync(path.join(fontsDir, 'custom.ttf'), makeTestTtf('Custom Family'));
  const nwRoot = path.join(tmp, 'nw-game');
  fs.mkdirSync(nwRoot, { recursive: true });
  fs.writeFileSync(path.join(nwRoot, 'index.html'), '<html><body><div id="app"></div></body></html>');
  fs.writeFileSync(path.join(nwRoot, 'package.json'), '{"name":"nw","main":"index.html"}');
  const nwExe = path.join(nwRoot, 'Game.exe');
  fs.writeFileSync(nwExe, 'exe');
  assert.strictEqual(fonts.detectEngine(nwExe), 'nw', 'detectEngine -> nw');
  const r = fonts.installFontPack(nwExe, otDir, null, { fontFamily: 'custom.ttf', fontScale: 150 });
  assert.ok(r && r.engine === 'nw' && r.copied === true, 'installFontPack nw');
  const copied = path.join(nwRoot, fonts.NW_FONT_FILE_NAME);
  assert.ok(fs.existsSync(copied), 'ot_font.ttf рядом с index.html');
  assert.strictEqual(fonts.readTtfFamily(fs.readFileSync(copied)), 'Custom Family', 'выбранное семейство');
  assert.ok(fs.existsSync(copied + '.otsrc'), 'маркер источника');
  // смена семейства — перезапись
  const r2 = fonts.installFontPack(nwExe, otDir, 'nw', { fontFamily: '', fontScale: 100 });
  assert.ok(r2 && r2.copied === true, 'смена семейства перезаписала ot_font.ttf');
  assert.strictEqual(fonts.readTtfFamily(fs.readFileSync(copied)), 'Unifont Smooth');
  // MV-игра NW-движком не считается
  assert.strictEqual(fonts.detectEngine(mvExe), 'mv', 'MV не перехвачен как nw');
}

console.log('fonts.test.js: OK (' + fs.readdirSync(tmp).length + ' временных каталогов создано)');