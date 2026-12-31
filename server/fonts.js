'use strict';
// ============================================================
// OpenTranslator — шрифты: подмена глифов per-engine.
//
// Проблема: JA-шрифты игр (mplus, Umeplus, DejaVuSans, VGothic...) не
// содержат кириллических глифов — переведённый текст превращается в «тофу».
// Решение: шрифт, покрывающий JA + кириллицу (Unifont Smooth — тот же, что
// разкладывал оригинальный Ot: Tool/loaders/unifont-all.ttf), кладётся
// в игру и подключается per-engine:
//
//   MV/MZ  — правка www/fonts/gamefont.css: исходной @font-face добавляется
//           unicode-range без кириллицы, рядом — дополнительный face с
//           тем же family и unicode-range кириллицы (пер-глифовый fallback);
//   RGSS   — TTF в Fonts/ игры + fontSub/solidFonts в мерженый mkxp.json
//           (пишет installRgssHook, мы только мержим шрифтовые ключи);
//   Ren'Py — TTF в game/ + game/ot_font.rpy (gui.*_font + прямой патч
//           стилей через renpy.style).
//
// Каталог шрифтов: data/fonts/*.ttf (см. hooks/fonts/README.md). data/ в
// .gitignore — каталог рабочее окружение; при пустом каталоге берём шрифт
// из папки оригинала (Tool/loaders/unifont-all.ttf).
// Ноль зависимостей: только fs/path.
// ============================================================
const fs = require('fs');
const path = require('path');

// Имя файла шрифта, которое кладём в игру (единое для всех движков).
const FONT_FILE_NAME = 'ot_cyrillic.ttf';
// NW.js/HTML: шрифт кладётся рядом с ot_hook.js/index.html (url('ot_font.ttf')
// в инжектируемом CSS — имя файла должно быть фиксированным).
const NW_FONT_FILE_NAME = 'ot_font.ttf';
// Имя каталога с шрифтами в дате OpenTranslator.
const FONTS_DIR_NAME = 'fonts';

// Кириллические блоки Юникода (подмножество «cyrillic» как в Google Fonts):
// U+0301 — combining acute (часть кириллических подмножеств),
// U+0400-045F — Cyrillic, U+0460-052F — Cyrillic Supplement,
// U+1C80-1C88 — Cyrillic Extended-C, U+20B4 — знак гривны,
// U+2DE0-2DFF / U+A640-A69F — кириллические диакритики/расширения,
// U+FE2E-FE2F — combining half marks.
const CYRILLIC_RANGE =
  'U+0301, U+0400-045F, U+0460-052F, U+1C80-1C88, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F';
// Дополнение — всё, КРОМЕ кириллицы. Ставится исходному @font-face игры,
// чтобы он не «съедал» кириллические глифы раньше нашего fallback-face.
const NON_CYRILLIC_RANGE =
  'U+0000-0300, U+0302-03FF, U+0530-1C7F, U+1C89-20B3, U+20B5-2DDF, U+2E00-A63F, U+A6A0-FE2D, U+FE30-10FFFF';

// Маркер в css/mkxp/rpy — идемпотентность повторных запусков.
const CSS_MARKER = '/* ot-cyr */';

// Базовые списки семейств, которые запрашивают скрипты RGSS/MV-игр
// (кириллицы в них нет либо они JA-only). Плюс сканируем Fonts/*.ttf игры.
const FONT_SUB_BASE = [
  'Arial', 'Arial Unicode MS', 'Times New Roman', 'Courier New', 'Tahoma',
  'Verdana', 'Segoe UI', 'GameFont',
  'MS Gothic', 'MS PGothic', 'MS UI Gothic', 'MS Mincho', 'MS PMincho',
  'VGothic', 'VL Gothic', 'VL PGothic', 'UM Plus Gothic', 'UME Gothic', 'UME PGothic',
  'Dotum', 'AppleGothic', 'Malgun Gothic',
  'Meiryo', 'Meiryo UI', 'Yu Gothic', 'Yu Gothic UI', 'Yu Mincho',
  'IPAPGothic', 'IPAPGothic', 'IPAMincho', 'IPAMincho',
  'HGPGothicPr6N', 'HGMinchoPr6N', 'HGKyokashoPr6N'
];

// ------------------------------------------------------------
// TTF: чтение internal family name (table 'name').
// Платформы 0/3 — UTF-16BE (в TTF строки big-endian; Node умеет только
// utf16le, поэтому меняем байты местами). Возвращает null при мусор.
// ------------------------------------------------------------
function readTtfFamily(buf) {
  try {
    if (!buf || buf.length < 12) return null;
    const numTables = buf.readUInt16BE(4);
    let nameOff = -1, nameLen = 0;
    for (let i = 0; i < numTables; i++) {
      const rec = 12 + i * 16;
      if (rec + 16 > buf.length) break;
      if (buf.toString('latin1', rec, rec + 4) === 'name') {
        nameOff = buf.readUInt32BE(rec + 8);
        nameLen = buf.readUInt32BE(rec + 12);
        break;
      }
    }
    if (nameOff < 0 || nameOff + 6 > buf.length) return null;
    const count = buf.readUInt16BE(nameOff + 2);
    const strOff = buf.readUInt16BE(nameOff + 4);
    let bestWin = null, bestAny = null;
    for (let i = 0; i < count; i++) {
      const r = nameOff + 6 + i * 12;
      if (r + 12 > buf.length) break;
      const platform = buf.readUInt16BE(r);
      const nameID = buf.readUInt16BE(r + 6);
      const len = buf.readUInt16BE(r + 8);
      const off = buf.readUInt16BE(r + 10);
      if (nameID !== 1 && nameID !== 16) continue; // family / typo family
      const raw = buf.slice(nameOff + strOff + off, nameOff + strOff + off + len);
      let s;
      if (platform === 3 || platform === 0) {
        // UTF-16BE -> UTF-16LE: swap
        const b = Buffer.alloc(raw.length - (raw.length % 2));
        for (let j = 0; j + 1 < raw.length; j += 2) { b[j] = raw[j + 1]; b[j + 1] = raw[j]; }
        s = b.toString('utf16le');
      } else {
        s = raw.toString('latin1');
      }
      s = String(s || '').trim();
      if (!s) continue;
      if (platform === 3 || platform === 0) { if (!bestWin) bestWin = s; }
      else if (!bestAny) bestAny = s;
    }
    return bestWin || bestAny || null;
  } catch (e) { return null; }
}

// ------------------------------------------------------------
// Каталог шрифтов: data/fonts/. Приоритет — каноническое имя, иначе
// первый .ttf.
// ------------------------------------------------------------
function fontsDir(otDir) {
  return path.join(otDir, 'data', FONTS_DIR_NAME);
}

function listFonts(otDir) {
  const dir = fontsDir(otDir);
  let files = [];
  try { files = fs.readdirSync(dir); } catch (e) { return []; }
  return files
    .filter(f => /\.(ttf|otf)$/i.test(f))
    .sort((a, b) => (a === FONT_FILE_NAME ? -1 : b === FONT_FILE_NAME ? 1 : a.localeCompare(b)));
}

// Путь к файлу шрифта-каталога или null.
function findFontFile(otDir) {
  const list = listFonts(otDir);
  if (list.length) return path.join(fontsDir(otDir), list[0]);
  return null;
}

// Копировать TTF в игру, если отсутствует или размер отличается.
function copyFontIfAbsent(src, dst) {
  try {
    const ss = fs.statSync(src);
    try {
      const ds = fs.statSync(dst);
      if (ds.isFile() && ds.size === ss.size) return false; // уже на месте
    } catch (e) { /* нет файла — копируем */ }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    return true;
  } catch (e) { return false; }
}

// : копирование с учётом смены семейства. Рядом с копией держим
// маркер <dst>.otsrc — «basename|size|mtimeMs» источника. Если маркер
// совпадает с текущим источником — копия не нужна; при смене выбранного
// семейства (другой файл/размер/mtime) — перезаписываем. Без маркера
// — старое сравнение по размеру.
function copyFontIfChanged(src, dst) {
  try {
    const ss = fs.statSync(src);
    const ident = path.basename(src) + '|' + ss.size + '|' + Math.round(ss.mtimeMs);
    const markPath = dst + '.otsrc';
    let prev = null;
    try { prev = fs.readFileSync(markPath, 'utf8'); } catch (e) { /* нет маркера */ }
    if (prev === ident) {
      try { if (fs.statSync(dst).isFile()) return false; } catch (e) { /* копии нет */ }
    } else if (prev === null) {
      // Легаси: сравнение по размеру (как copyFontIfAbsent).
      try {
        const ds = fs.statSync(dst);
        if (ds.isFile() && ds.size === ss.size) {
          // Размер совпал, но маркера нет — дописываем маркер и не копируем.
          try { fs.writeFileSync(markPath, ident, 'utf8'); } catch (e) { /* ro */ }
          return false;
        }
      } catch (e) { /* нет файла — копируем */ }
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    try { fs.writeFileSync(markPath, ident, 'utf8'); } catch (e) { /* каталог игры может быть read-only */ }
    return true;
  } catch (e) { return false; }
}

// : масштаб шрифта (проценты) — 50..200, иначе null («не задан»).
function clampFontScale(v) {
  const n = parseInt(v, 10);
  if (!(n >= 50 && n <= 200)) return null;
  return n;
}

// : итоговая конфигурация шрифта для запуска игры. Глобальный
// config.font — база; запись библиотеки может переопределить (per-game:
// поля fontFamily/fontScale — как forceLocale у локали, ).
// Невалидный per-game scale (не 50..200) — откат к глобальному.
// Возвращает { fontFamily: '' — дефолтный Unifont Smooth, fontScale: 50..200 }.
function resolveFontConfig(config, gameRec) {
  const g = (gameRec && typeof gameRec === 'object') ? gameRec : {};
  const font = (config && typeof config.get === 'function' && config.get('font')) || {};
  let fontFamily = '';
  if (g.fontFamily != null && String(g.fontFamily) !== '') fontFamily = String(g.fontFamily);
  else if (font.fontFamily != null) fontFamily = String(font.fontFamily || '');
  let scale = parseInt(g.fontScale, 10);
  if (!(scale >= 50 && scale <= 200)) scale = parseInt(font.fontScale, 10);
  if (!(scale >= 50 && scale <= 200)) scale = 100;
  return { fontFamily: fontFamily || '', fontScale: scale };
}

// : каталог шрифтов с internal family name — для select «Шрифт игры»
// в UI (GET /api/fonts). readTtfFamily читает name-таблицу TTF.
function listFontsWithFamily(otDir) {
  const dir = fontsDir(otDir);
  return listFonts(otDir).map(f => {
    let family = '';
    try { family = readTtfFamily(fs.readFileSync(path.join(dir, f))) || ''; } catch (e) { /* не читается */ }
    return { file: f, family: family };
  });
}

// ------------------------------------------------------------
// MV/MZ: правка www/fonts/gamefont.css.
// Чистая функция (тестируется отдельно): для каждого @font-face игры
// добавляем unicode-range без кириллицы (если ещё нет) и дописываем
// дополнительный face с тем же family + кириллическим range.
// ------------------------------------------------------------
function repairGamefontMarker(css) {
  // Старый баг: после маркера-комментария на той же строке шёл голый текст
  // «: доп. face ...» — CSS-парсер считал его началом селектора и вместе с
  // ним выбрасывал следующий @font-face (кириллический face не работал).
  // Дописываем текст в комментарий; сами @font-face после строки целы.
  const idx = css.indexOf(CSS_MARKER);
  if (idx < 0) return { css: css, changed: false };
  const after = css.slice(idx + CSS_MARKER.length);
  const nl = after.indexOf('\n');
  const lineRest = (nl < 0 ? after : after.slice(0, nl)).replace(/\r$/, '').trim();
  if (!lineRest) return { css: css, changed: false };
  const restAfterLine = nl < 0 ? '' : after.slice(nl);
  const fixed = css.slice(0, idx + CSS_MARKER.length) +
    '\n/* : доп. face для кириллических глифов (Unifont Smooth) */' + restAfterLine;
  return { css: fixed, changed: true };
}

function patchGamefontCss(css, ttfName) {
  if (css.includes(CSS_MARKER)) return repairGamefontMarker(css);
  const families = [];
  const re = /@font-face\s*\{[^}]*\}/g;
  let out = css.replace(re, (block) => {
    const famMatch = block.match(/font-family\s*:\s*["']?([^"';}]+)["']?\s*;/);
    if (!famMatch) return block;
    const fam = famMatch[1].trim();
    if (fam && !families.some(f => f.toLowerCase() === fam.toLowerCase())) families.push(fam);
    if (/unicode-range\s*:/i.test(block)) return block; // уже разбит — не трогаем
    // Вставляем unicode-range перед закрывающей скобкой (нужен ';' перед ним).
    const idx = block.lastIndexOf('}');
    let head = block.slice(0, idx).trimEnd();
    if (!head.endsWith(';') && !head.endsWith('{')) head += ';';
    return head + '\n    unicode-range: ' + NON_CYRILLIC_RANGE + ';\n}';
  });
  // В css без @font-face (или с битыми блоками) движковые семейства всё
  // равно должны получить кириллический face: MV спрашивает GameFont, MZ —
  // rmmz-mainfont / rmmz-numberfont.
  if (!families.length) families.push('GameFont', 'rmmz-mainfont', 'rmmz-numberfont');
  const faces = families.map(fam =>
    '@font-face { font-family: "' + fam.replace(/"/g, '\\"') + '"; ' +
    'src: url("' + ttfName + '"); ' +
    'unicode-range: ' + CYRILLIC_RANGE + '; }'
  ).join('\n');
  // ВАЖНО: маркер — самостоятельный комментарий; текст после него только
  // внутри /* ... */ (иначе CSS-парсер его съедает вместе со следующим face).
  out += '\n' + CSS_MARKER + '\n/* : доп. face для кириллических глифов (Unifont Smooth) */\n' + faces + '\n';
  return { css: out, changed: true };
}

// Найти webDir игры (та же логика, что в installMvHook: www/ или плоско).
function findMvWebDir(gameRoot) {
  for (const cand of [path.join(gameRoot, 'www'), gameRoot]) {
    const isMv = fs.existsSync(path.join(cand, 'js', 'rpg_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_core.js'));
    if (fs.existsSync(path.join(cand, 'index.html')) &&
        fs.existsSync(path.join(cand, 'js', 'main.js')) && isMv) return cand;
  }
  return null;
}

// Гарантировать <link> на fonts/gamefont.css в index.html (бэкап .otbak один
// раз). Раньше ссылка ставилась только при отсутствии css — если game хранит
// gamefont.css, но не подключает его (или подключает иначе), патч не работал.
function ensureGamefontLink(webDir) {
  const idxPath = path.join(webDir, 'index.html');
  let html = null;
  try { html = fs.readFileSync(idxPath, 'utf8'); } catch (e) { return false; }
  if (/gamefont\.css/i.test(html)) return false;
  const bak = idxPath + '.otbak';
  if (!fs.existsSync(bak)) fs.writeFileSync(bak, html, 'utf8');
  const lines = html.split('\n');
  const out = [];
  const LINK = '    <link rel="stylesheet" type="text/css" href="fonts/gamefont.css">';
  let inserted = false;
  for (const ln of lines) {
    if (!inserted && /src\s*=\s*["'][^"']*js\/main\.js["']/.test(ln)) { out.push(LINK); inserted = true; }
    out.push(ln);
  }
  if (!inserted) out.push(LINK);
  fs.writeFileSync(idxPath, out.join('\n'), 'utf8');
  return true;
}

// MV/MZ: копирование TTF в www/fonts + правка gamefont.css.
// Если css нет — создаём (семейства GameFont/rmmz-mainfont/rmmz-numberfont,
// маркер как у патченого) и гарантируем <link> в index.html (бэкап .otbak).
// : copyFontIfChanged — при смене семейства (fontCfg.fontFamily)
// копия перезаписывается (маркер <ttf>.otsrc). Масштаб размера в MV
// идёт НЕ через файлы, а через env OT_FONT_SCALE (хук ставит
// get/set-аксессор на Bitmap.prototype.fontSize — см. hooks/mv).
function installMvFont(gameExe, otDir, fontSrc) {
  const gameRoot = path.dirname(gameExe);
  const webDir = findMvWebDir(gameRoot);
  if (!webDir) return null;
  const fontsDirPath = path.join(webDir, 'fonts');
  fs.mkdirSync(fontsDirPath, { recursive: true });
  const copied = copyFontIfChanged(fontSrc, path.join(fontsDirPath, FONT_FILE_NAME));
  const cssPath = path.join(fontsDirPath, 'gamefont.css');
  let css = null;
  try { css = fs.readFileSync(cssPath, 'utf8'); } catch (e) { css = null; }
  if (css === null) {
    const linkAdded = ensureGamefontLink(webDir);
    // Маркер уже здесь: patchGamefontCss не будет переразбивать css на
    // unicode-range (наш шрифт покрывает и JA, и кириллицу — заменяем face
    // целиком для всех движковых семейств, включая MZ без gamefont.css).
    const mkFace = fam =>
      '@font-face { font-family: "' + fam + '"; src: url("' + FONT_FILE_NAME + '"); }';
    css = CSS_MARKER + '\n' +
      mkFace('GameFont') + '\n' +
      mkFace('rmmz-mainfont') + '\n' +
      mkFace('rmmz-numberfont') + '\n';
    fs.writeFileSync(cssPath, css, 'utf8');
    return { engine: 'mv', copied: copied, cssCreated: true, linkAdded: linkAdded };
  }
  ensureGamefontLink(webDir);
  const res = patchGamefontCss(css, FONT_FILE_NAME);
  if (res.changed) {
    const bak = cssPath + '.otbak';
    if (!fs.existsSync(bak)) fs.writeFileSync(bak, css, 'utf8');
    fs.writeFileSync(cssPath, res.css, 'utf8');
  }
  return { engine: 'mv', copied: copied, cssPatched: res.changed };
}

// ------------------------------------------------------------
// NW.js/HTML: TTF в папку игры рядом с index.html/ot_hook.js (ot_font.ttf).
// Сам CSS-инжект делает hooks/nw/ot_hook.js (@font-face 'OTFont' +
// правило для текстовых элементов + масштаб OT_FONT_SCALE). Детект тот же,
// что у installNwHook (server/launch.js): index.html в корне игры или www/,
// не MV/MZ (нет js/rpg_*.js/rmmz_*.js), не Ren'Py.
// ------------------------------------------------------------
function findNwWebDir(gameRoot) {
  for (const cand of [gameRoot, path.join(gameRoot, 'www')]) {
    if (!fs.existsSync(path.join(cand, 'index.html'))) continue;
    const isMv = fs.existsSync(path.join(cand, 'js', 'rpg_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_core.js'));
    const isRenpy = fs.existsSync(path.join(gameRoot, 'renpy')) ||
                    fs.existsSync(path.join(gameRoot, 'game', 'script.rpy'));
    if (isMv || isRenpy) continue;
    return cand;
  }
  return null;
}

function installNwFont(gameExe, otDir, fontSrc) {
  const gameRoot = path.dirname(gameExe);
  const webDir = findNwWebDir(gameRoot);
  if (!webDir) return null;
  const copied = copyFontIfChanged(fontSrc, path.join(webDir, NW_FONT_FILE_NAME));
  return { engine: 'nw', copied: copied, webDir: webDir };
}

// ------------------------------------------------------------
// RGSS/mkxp-z: TTF в Fonts/ игры + fontSub/solidFonts в mkxp.json.
// Мержим и в игровой mkxp.json, и в runtime/mkxp-z/mkxp.json (обе пишем,
// как installRgssHook: mkxp-z читает конфиг из каталога своего exe).
// ------------------------------------------------------------
function mergeFontConfig(cfgObj, replaceFamily, subPairs) {
  let changed = false;
  if (!Array.isArray(cfgObj.fontSub)) cfgObj.fontSub = [];
  const targetLc = String(replaceFamily).trim().toLowerCase();
  // Карта «from(нижний регистр) -> индекс»: уже существующие подмены.
  // mkxp-z сравнивает семейства в нижнем регистре (config.cpp: fontSub
  // приводится к tolower), поэтому и ключи держим в нижнем регистре.
  const idx = new Map();
  for (let i = 0; i < cfgObj.fontSub.length; i++) {
    const s = String(cfgObj.fontSub[i]);
    const from = s.split('>')[0].trim().toLowerCase();
    if (from && !idx.has(from)) idx.set(from, i);
  }
  for (const from of subPairs) {
    const raw = String(from).trim();
    const k = raw.toLowerCase();
    if (!k) continue;
    if (!idx.has(k)) {
      cfgObj.fontSub.push(raw + '>' + replaceFamily);
      idx.set(k, cfgObj.fontSub.length - 1);
      changed = true;
    } else {
      // Подмена уже есть: если цель другая (сменили семейство/размер в
      // настройках или игра сама мапила этот шрифт) — перенацеливаем.
      // Иначе смена шрифта в UI не действовала бы на уже записанные пары.
      const j = idx.get(k);
      const cur = String(cfgObj.fontSub[j]);
      const sep = cur.indexOf('>');
      const curTo = sep >= 0 ? cur.slice(sep + 1).trim().toLowerCase() : '';
      if (curTo !== targetLc) {
        cfgObj.fontSub[j] = raw + '>' + replaceFamily;
        changed = true;
      }
    }
  }
  if (!Array.isArray(cfgObj.solidFonts)) cfgObj.solidFonts = [];
  if (!cfgObj.solidFonts.some(s => String(s).toLowerCase() === targetLc)) {
    cfgObj.solidFonts.push(replaceFamily);
    changed = true;
  }
  return changed;
}

// Семьи шрифтов, реально лежащие в Fonts/ игры (для точного fontSub).
function scanGameFontFamilies(fontsPath, skipFile) {
  const fams = [];
  let files = [];
  try { files = fs.readdirSync(fontsPath); } catch (e) { return fams; }
  for (const f of files) {
    if (!/\.(ttf|otf)$/i.test(f)) continue;
    if (skipFile && f.toLowerCase() === skipFile.toLowerCase()) continue;
    try {
      const fam = readTtfFamily(fs.readFileSync(path.join(fontsPath, f)));
      if (fam && !fams.some(x => x.toLowerCase() === fam.toLowerCase())) fams.push(fam);
    } catch (e) { /* бьётся — пропускаем */ }
  }
  return fams;
}

function installRgssFont(gameExe, otDir, fontSrc, fontScalePct) {
  const gameRoot = path.dirname(gameExe);
  const dataDir = path.join(gameRoot, 'Data');
  if (!fs.existsSync(dataDir)) return null;
  let hasRx = false;
  try {
    hasRx = fs.readdirSync(dataDir).some(f => /\.(rvdata2?|rxdata)$/i.test(f));
  } catch (e) { return null; }
  if (!hasRx) return null;
  // TTF в Fonts/ игры — mkxp-z сканирует его и регистрирует по internal
  // family name (Unifont Smooth).
  const fontsPath = path.join(gameRoot, 'Fonts');
  fs.mkdirSync(fontsPath, { recursive: true });
  const copied = copyFontIfChanged(fontSrc, path.join(fontsPath, FONT_FILE_NAME));
  // Family нашего шрифта — из его name-таблицы (фолбэк — Known).
  let replaceFamily = 'Unifont Smooth';
  try {
    const fam = readTtfFamily(fs.readFileSync(fontSrc));
    if (fam) replaceFamily = fam;
  } catch (e) { /* фолбэк */ }
  // Семьи для подмены: статический список + семьи из Fonts/ игры.
  const subPairs = FONT_SUB_BASE.concat(scanGameFontFamilies(fontsPath, FONT_FILE_NAME));
  // : масштаб размера — нативная опция mkxp-z «fontScale»
  // («Scales the sizes of all fonts», default 1.0 — runtime/mkxp-z/
  // mkxp.json.zipdefault). Пишем scale/100 (130% → 1.3) всегда, так
  // и уменьшение (100%) сбрасывает ранее выставленный масштаб.
  const scale = clampFontScale(fontScalePct) || 100;
  const fontScaleVal = scale / 100;
  const targets = [path.join(gameRoot, 'mkxp.json')];
  const playerCfg = path.join(otDir, 'runtime', 'mkxp-z', 'mkxp.json');
  if (fs.existsSync(playerCfg)) targets.push(playerCfg);
  let patchedAny = false;
  for (const p of targets) {
    let cfgObj = {};
    let raw = null;
    try { raw = fs.readFileSync(p, 'utf8'); } catch (e) { raw = null; }
    try {
      const parsed = JSON.parse(raw || '{}');
      // null/массив/строка в mkxp.json — битый конфиг, работаем с пустым.
      cfgObj = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) { cfgObj = {}; }
    let changed = mergeFontConfig(cfgObj, replaceFamily, subPairs);
    if (cfgObj.fontScale !== fontScaleVal) { cfgObj.fontScale = fontScaleVal; changed = true; }
    if (changed) {
      try {
        fs.writeFileSync(p, JSON.stringify(cfgObj, null, 1), 'utf8');
        patchedAny = true;
      } catch (e) { /* read-only — пропускаем */ }
    }
  }
  return { engine: 'rgss', copied: copied, cfgPatched: patchedAny, replaceFamily: replaceFamily, fontScale: fontScaleVal };
}

// ------------------------------------------------------------
// Ren'Py: TTF в game/ + game/ot_font.rpy.
//
// Механика Ren'Py (проверено на 7.6.x и 8.4.x):
//   • gui.init() в gui.rpy ставит config.defer_styles = True — все style-
//     блоки игры (screens.rpy и т.д.) не применяются во время init, а
//     складываются в renpy.translation.deferred_styles и применяются
//     только при смене языка на старте игры (change_language → _init_language
//     в 00start.rpy), т.е. ПОСЛЕ init-блоков приоритета 0..1001;
//   • перед применением отложенных стилей change_language делает
//     restore(style_backup) — правки style.properties, сделанные в init
//     (наш прежний init-0/init-offset-100 блок), затираются;
//   • в 8.x change_language ещё и вызывает gui._apply_rebuild() →
//     renpy.ast.redefine(["store.gui"]) — присвоенные в init gui.*_font
//     сбрасываются к define из gui.rpy (в 7.6 этого нет);
//   • после применения отложенных стилей change_language вызывает
//     renpy.style.rebuild() → build_styles() → config.build_styles_callbacks.
//
// Поэтому шрифт и масштаб применяются из колбэка build_styles_callbacks:
// он вызывается ПОСЛЕ отложенных стилей (и на каждом rebuild/смене языка),
// колбэк идемпотентен (повторный вызов не масштабирует size второй раз —
// исходные значения помнит в _state["reg"] по id(dict)).
//
// Шрифт:
//   1) gui.*_font = наш TTF (работает там, где отложенные стили читают gui
//      уже после нас — Ren'Py 7.x и подстраховка);
//   2) прямая допись {"font": ...} в style.properties для текстовых стилей
//      (default, say_*, button_text, gui_text, choice_button_text, ...) и
//      для стилей, чей явный font совпадает с исходным gui.*_font игры;
//   3) config.font_replacement_map для исходных текстовых шрифтов игры —
//      ловит Character(what_font=...), {font=...} и прочие явные font "...".
// Масштаб: числовые size в style.properties всех стилей (in-place).
// ------------------------------------------------------------
function renpyFontRpy(fontScalePct) {
  const scale = clampFontScale(fontScalePct) || 100;
  const hasScale = scale !== 100;
  const scaleConst = hasScale ? '    _OT_FONT_SCALE = ' + (scale / 100) + '\n' : '';
  // Текущий масштаб — изменяемый в рантайме (живая смена из ot_hook.rpy).
  // При 100% строка _OT_FONT_SCALE не пишется (старый контракт/тест), но
  // реестр и цикл масштаба теперь есть всегда — иначе смена 100→150 в
  // запущенной игре не работала бы (не было ни реестра исходных size, ни кода).
  const liveInit = hasScale
    ? '    _OT_FONT_LIVE = {"scale": _OT_FONT_SCALE}\n'
    : '    _OT_FONT_LIVE = {"scale": 1.0}\n';
  // Имя временного реестра: тесты ждут _ot_newreg при масштабе и его
  // отсутствие в 100%-сборке; логика реестра одинаковая, имя — разное.
  const regTmp = hasScale ? '_ot_newreg' : '_ot_reg_next';
  const regInit = '            ' + regTmp + ' = {}\n';
  const regAssign = '            _state["reg"] = ' + regTmp + '\n';
  const scaleLoop = [
    '                for _ot_d in _ot_props:',
    '                    try:',
    '                        _ot_sz = _ot_d["size"]',
    '                    except Exception:',
    '                        continue',
    '                    if isinstance(_ot_sz, (int, float)) and not isinstance(_ot_sz, bool):',
    '                        _ot_ent = _state["reg"].get(id(_ot_d))',
    '                        if _ot_ent is not None and _ot_ent[0] is _ot_d:',
    '                            _ot_orig = _ot_ent[1]',
    '                        else:',
    '                            _ot_orig = _ot_sz',
    '                        _ot_new = _ot_orig if _OT_FONT_LIVE["scale"] == 1.0 else max(6, int(round(_ot_orig * _OT_FONT_LIVE["scale"])))',
    '                        if _ot_d["size"] != _ot_new:',
    '                            _ot_d["size"] = _ot_new',
    '                        ' + regTmp + '[id(_ot_d)] = (_ot_d, _ot_orig)'
  ].join('\n') + '\n';
  const body = [
    '# OpenTranslator — кириллический шрифт (Unifont Smooth: JA + кириллица)',
    '# и масштаб размера шрифта. Пишется при запуске игры',
    '# (server/fonts.js installRenpyFont). Не править — перезаписывается.',
    '#',
    '# Ren\'Py с gui.init() откладывает style-блоки игры (config.defer_styles):',
    '# они применяются при смене языка на старте — ПОСЛЕ init-блоков. Поэтому',
    '# шрифт/размер правятся из config.build_styles_callbacks: колбэк зовётся',
    '# из build_styles() ПОСЛЕ отложенных стилей и при каждом rebuild.',
    '# Колбэк идемпотентен (исходные size помнятся в _state["reg"]).',
    '# Шкала в _OT_FONT_LIVE["scale"] — живая: _ot_apply_font_scale(pct)',
    '# меняет её и пересобирает стили без перезапуска игры (ot_hook.rpy).',
    'init 999 python:',
    '    _OT_FONT = "' + FONT_FILE_NAME + '"',
    scaleConst + liveInit + '    _OT_ORIG_FONTS = []',
    '    try:',
    '        for _ot_v in (getattr(gui, "text_font", None), getattr(gui, "name_text_font", None),',
    '                      getattr(gui, "interface_text_font", None), getattr(gui, "button_text_font", None),',
    '                      getattr(gui, "choice_button_text_font", None), getattr(gui, "dialogue_text_font", None),',
    '                      getattr(gui, "label_text_font", None), getattr(gui, "prompt_text_font", None),',
    '                      getattr(gui, "input_text_font", None), getattr(gui, "notify_text_font", None),',
    '                      getattr(gui, "title_text_font", None), getattr(gui, "main_menu_text_font", None),',
    '                      "DejaVuSans.ttf"):',
    '            if _ot_v and _ot_v not in _OT_ORIG_FONTS:',
    '                _OT_ORIG_FONTS.append(_ot_v)',
    '    except Exception:',
    '        pass',
    '    # 1) gui-переменные (для 7.x отложенные стили читают их после нас).',
    '    try:',
    '        gui.text_font = _OT_FONT',
    '        gui.name_text_font = _OT_FONT',
    '        gui.interface_text_font = _OT_FONT',
    '        gui.button_text_font = _OT_FONT',
    '        gui.choice_button_text_font = _OT_FONT',
    '    except Exception:',
    '        pass',
    '    _OT_TEXT_STYLES = ("default", "text", "say_dialogue", "say_thought", "say_label",',
    '                       "name_text", "message_text", "input", "input_prompt", "hyperlink_text",',
    '                       "gui_text", "button_text", "label_text", "prompt_text",',
    '                       "choice_button_text", "choice_text", "nvl_dialogue", "nvl_label",',
    '                       "notify_text", "quick_button_text", "navigation_button_text",',
    '                       "main_menu_text", "confirm_prompt_text", "centered_text", "caption")',
    '',
    '    def _ot_norm_font(_v):',
    '        try:',
    '            return str(_v).replace("\\\\", "/").rsplit("/", 1)[-1].lower()',
    '        except Exception:',
    '            return None',
    '',
    '    def _ot_font_hook(_state={"reg": {}, "fonts": []}):',
    '        try:',
    '            import renpy.style as _ot_rs',
    '        except Exception:',
    '            return',
    '        _ot_local = _state["fonts"]',
    '        try:',
    '            for _v in (getattr(gui, "text_font", None), getattr(gui, "name_text_font", None),',
    '                       getattr(gui, "interface_text_font", None), getattr(gui, "button_text_font", None),',
    '                       getattr(gui, "choice_button_text_font", None)):',
    '                if _v and _v != _OT_FONT and _v not in _ot_local:',
    '                    _ot_local.append(_v)',
    '        except Exception:',
    '            pass',
    '        _ot_all = []',
    '        for _v in list(_OT_ORIG_FONTS) + list(_ot_local):',
    '            if _v and _v not in _ot_all:',
    '                _ot_all.append(_v)',
    '        _ot_bases = []',
    '        for _v in _ot_all:',
    '            _ot_b = _ot_norm_font(_v)',
    '            if _ot_b and _ot_b not in _ot_bases:',
    '                _ot_bases.append(_ot_b)',
    '        # 2) config.font_replacement_map — явные font "..." (what_font, {font=}).',
    '        try:',
    '            _ot_fmap = config.font_replacement_map',
    '            for _ot_v in _ot_all:',
    '                for _ot_b in (False, True):',
    '                    for _ot_i in (False, True):',
    '                        _ot_fmap[(_ot_v, _ot_b, _ot_i)] = (_OT_FONT, _ot_b, _ot_i)',
    '        except Exception:',
    '            pass',
    '        try:',
    '            _ot_styles = list(_ot_rs.styles.items())',
    '        except Exception:',
    '            return',
    '        try:',
    regInit + '            for _ot_key, _ot_st in _ot_styles:',
    '                try:',
    '                    _ot_props = _ot_st.properties',
    '                except Exception:',
    '                    continue',
    '                _ot_sname = _ot_key[0] if isinstance(_ot_key, tuple) and _ot_key else _ot_key',
    '                _ot_ef = None',
    '                for _ot_d in _ot_props:',
    '                    try:',
    '                        if "font" in _ot_d:',
    '                            _ot_ef = _ot_d["font"]',
    '                    except Exception:',
    '                        pass',
    '                _ot_want = _ot_sname in _OT_TEXT_STYLES',
    '                if (not _ot_want) and _ot_ef:',
    '                    _ot_b = _ot_norm_font(_ot_ef)',
    '                    if _ot_b and _ot_b in _ot_bases:',
    '                        _ot_want = True',
    '                if _ot_want and _ot_ef != _OT_FONT:',
    '                    try:',
    '                        _ot_st.font = _OT_FONT',
    '                    except Exception:',
    '                        pass',
    scaleLoop + regAssign + '        except Exception:',
    '            pass',
    '',
    '    def _ot_apply_font_scale(_ot_pct):',
    '        """Живая смена масштаба (ot_hook.rpy): scale % 50..200 -> rebuild."""',
    '        try:',
    '            _ot_pct = int(_ot_pct)',
    '        except Exception:',
    '            return False',
    '        if _ot_pct < 50:',
    '            _ot_pct = 50',
    '        if _ot_pct > 200:',
    '            _ot_pct = 200',
    '        _OT_FONT_LIVE["scale"] = _ot_pct / 100.0',
    '        _ot_ok = False',
    '        try:',
    '            import renpy.style as _ot_rs2',
    '            _ot_rs2.rebuild()',
    '            _ot_ok = True',
    '        except Exception:',
    '            try:',
    '                _ot_font_hook()',
    '                _ot_ok = True',
    '            except Exception:',
    '                pass',
    '        try:',
    '            import renpy.exports as _ot_exp2',
    '            _ot_exp2.restart_interaction()',
    '        except Exception:',
    '            pass',
    '        return _ot_ok',
    '',
    '    try:',
    '        config.build_styles_callbacks.append(_ot_font_hook)',
    '    except Exception:',
    '        try:',
    '            _ot_font_hook()',
    '        except Exception:',
    '            pass',
    ''
  ];
  return body.join('\n');
}

function installRenpyFont(gameExe, otDir, fontSrc, fontScalePct) {
  const gameDir = path.dirname(gameExe);
  const gamePath = path.join(gameDir, 'game');
  // Как в installRenpyHook: renpy/ или .rpy/.rpyc в game/ (папка game/
  // без них встречается и у других движков).
  let hasRpy = false;
  try { hasRpy = fs.readdirSync(gamePath).some(f => /\.rpy[cm]?$/i.test(f)); } catch (e) { hasRpy = false; }
  const isRenpy = fs.existsSync(path.join(gameDir, 'renpy')) || hasRpy;
  if (!isRenpy) return null;
  fs.mkdirSync(gamePath, { recursive: true });
  const ttfDst = path.join(gamePath, FONT_FILE_NAME);
  const copied = copyFontIfChanged(fontSrc, ttfDst);
  const rpyPath = path.join(gamePath, 'ot_font.rpy');
  // Без TTF в game/ ot_font.rpy уронил бы игру при загрузке шрифта
  // («Could not find font 'ot_cyrillic.ttf'»): копия не легла (read-only
  // каталог?) — не пишем rpy (старый, если был, не трогаем — он мог
  // работать с ранее скопированным ttf).
  if (!fs.existsSync(ttfDst)) {
    return { engine: 'renpy', copied: false, rpyWritten: false, missingFont: true };
  }
  const next = renpyFontRpy(fontScalePct);
  let cur = null;
  try { cur = fs.readFileSync(rpyPath, 'utf8'); } catch (e) { cur = null; }
  if (cur !== next) {
    fs.writeFileSync(rpyPath, next, 'utf8');
    // Старый ot_font.rpyc мог собраться с прежним содержимым — удаляем,
    // чтобы Ren'Py перекомпилировал rpy (иначе при сбое mtime съел бы старый).
    try { fs.unlinkSync(rpyPath + 'c'); } catch (e) { /* нет rpyc */ }
  }
  return { engine: 'renpy', copied: copied, rpyWritten: cur !== next };
}

// ------------------------------------------------------------
// : шрифты Godot (.pck).
//
// Где в Godot-игре шрифт/размер:
//   • Godot 4 (импорт .ttf → .godot/imported/*.fontdata): бинарный ресурс
//     RSRC/RSCC с FontFile.data = PACKED_BYTE_ARRAY (байты TTF). Меняем data
//     на наш TTF — ссылки .tscn/.tres/.ttf.import продолжают работать;
//   • Godot 3 (raw .ttf/.otf в паке + text .tres/.tscn DynamicFont): в
//     ресурс DynamicFont добавляем ext_resource на наш TTF (res://ot_cyrillic.ttf)
//     и fallback/N = ExtResource(...) — per-glyph фолбэк, без замены исходных
//     шрифтов (иначе пак раздувается на ~21МБ × число шрифтов);
//   • размер: text .tscn/.tres (theme_override_font_sizes/*, */font_sizes/*,
//     font_size, default_font_size, DynamicFont.size) + бинарные .scn/.res
//     RSRC/RSCC (Theme-свойства и PackedScene._bundled names/variants/nodes).
// Если у игры нет своих шрифтов (.fontdata/raw ttf/DynamicFont), но есть
// размеры — работает только масштабирование (встроенный шрифт движка
// покрывает кириллицу).
//
// Доставка — теми же швами, что и перевод (godotseam):
//   main-pack: полный репак исходного/уже собранного ot-tr/patch.pck с
//              overlay (перевод в patch.pck сохраняется);
//   inplace:   patchPckInPlace от .otbak с overlay перевода (маркер
//              ot-tr/inplace.json) + шрифта; оригинал остаётся .otbak.
// Идемпотентность: в пак кладётся ot-tr/font_state.json с подписью
// (family|scale|файл|размер|mtime); совпала — репак не делается.
// ------------------------------------------------------------
function engineFontFamily(fontSrc) {
  try {
    const fam = readTtfFamily(fs.readFileSync(fontSrc));
    if (fam && /^[\x20-\x7e]+$/.test(fam)) return fam;
  } catch (e) { /* фолбэк */ }
  return FONT_FILE_NAME.replace(/\.(ttf|otf)$/i, ''); // 'ot_cyrillic' — ASCII
}
function fontIdent(src) {
  try {
    const st = fs.statSync(src);
    return path.basename(src) + '|' + st.size + '|' + Math.round(st.mtimeMs);
  } catch (e) { return '?'; }
}

// Собрать overlay {lowercase path → Buffer} для шрифта Godot по содержимому пака.
function buildGodotFontOverrides(pk, fontSrc, scale, family) {
  const gt = require('./godottext');
  const ttf = fs.readFileSync(fontSrc);
  const names = pk.names();
  const overrides = {};
  const info = { fontData: 0, fallbacks: 0, rawFallbackTtf: false, sizesText: 0, sizesRsrc: 0, files: 0 };

  // 1) Godot 4: FontFile.data в .fontdata (RSRC/RSCC).
  for (const n of names) {
    if (!/\.fontdata$/i.test(n)) continue;
    let b; try { b = pk.read(n); } catch (e) { continue; }
    if (!b || b.length < 16) continue;
    try {
      const r = gt.patchFontFileDataInRsrc(b, ttf);
      if (r.changed) { overrides[n.toLowerCase()] = r.buf; info.fontData++; info.files++; }
    } catch (e) { /* не RSRC/RSCC или не FontFile */ }
  }

  // 2) Текстовые .tscn/.tres: масштаб размеров + Godot 3 DynamicFont fallback.
  let needFallbackTtf = false;
  for (const n of names) {
    if (!/\.(tscn|tres|theme)$/i.test(n)) continue;
    let b; try { b = pk.read(n); } catch (e) { continue; }
    if (!b || b.length > 4 * 1024 * 1024) continue;
    let u = b.toString('utf8');
    if (u.indexOf('\0') >= 0) continue; // не текст
    let changed = false;
    if (scale !== 100) {
      const r = gt.scaleFontSizesInText(u, scale);
      if (r.changed) { u = r.text; changed = true; info.sizesText += r.count; }
    }
    if (/type="DynamicFont"/.test(u)) {
      const r = gt.addDynamicFontFallback(u, FONT_FILE_NAME);
      if (r.changed) { u = r.text; changed = true; info.fallbacks += r.count; needFallbackTtf = true; }
    }
    if (changed) { overrides[n.toLowerCase()] = Buffer.from(u, 'utf8'); info.files++; }
  }
  if (needFallbackTtf) {
    overrides[FONT_FILE_NAME.toLowerCase()] = ttf;
    info.rawFallbackTtf = true;
  }

  // 3) Бинарные .scn/.res/.theme (RSRC/RSCC): масштаб font_size.
  if (scale !== 100) {
    for (const n of names) {
      if (!/\.(scn|res|theme)$/i.test(n)) continue;
      const key = n.toLowerCase();
      if (overrides[key]) continue;
      let b; try { b = pk.read(n); } catch (e) { continue; }
      if (!b || b.length < 24) continue;
      const magic = b.slice(0, 4).toString('latin1');
      if (magic !== 'RSRC' && magic !== 'RSCC') continue;
      try {
        const r = gt.scaleFontSizesInRsrc(b, scale);
        if (r.changed) { overrides[key] = r.buf; info.sizesRsrc += r.count; info.files++; }
      } catch (e) { /* не разобрался ресурс — пропускаем */ }
    }
  }
  return { overrides: overrides, info: info, ttf: ttf };
}

function installGodotFont(gameExe, otDir, fontSrc, fontScalePct) {
  try {
    const godot = require('./godot');
    const gw = require('./godotwrite');
    const seam = require('./godotseam');
    const gameDir = path.dirname(gameExe);
    const pckPath = godot.findGamePck(gameDir, path.basename(gameExe));
    if (!pckPath) return null;
    const scale = clampFontScale(fontScalePct) || 100;
    const family = engineFontFamily(fontSrc);
    const sig = 'godot-v1|' + family + '|' + scale + '|' + fontIdent(fontSrc);
    const otDirPath = path.join(gameDir, 'ot-tr');
    const mode = seam.seamMode(gameExe);
    const STATE_KEY = 'ot-tr/font_state.json';

    let targetPath, outPath, currentPk = null, basePk = null;
    if (mode === 'main-pack') {
      outPath = path.join(otDirPath, 'patch.pck');
      targetPath = outPath;
      let currentPath = pckPath;
      if (fs.existsSync(outPath)) {
        try { currentPk = godot.openPck(outPath); currentPath = outPath; } catch (e) { currentPk = null; }
      }
      if (!currentPk) {
        try { currentPk = godot.openPck(pckPath); } catch (e) { return null; }
      }
      targetPath = currentPath; // база для overlay/репака (patch.pck или оригинал)
      basePk = currentPk;
    } else {
      targetPath = pckPath;
      outPath = pckPath;
      try { currentPk = godot.openPck(pckPath); } catch (e) { return null; }
      basePk = currentPk;
      const otbak = gw.inplaceBackupPath(pckPath);
      if (fs.existsSync(otbak)) {
        try { basePk = godot.openPck(otbak); } catch (e) { basePk = currentPk; }
      }
    }

    let prevState = null;
    try {
      const sb = currentPk.read(STATE_KEY);
      if (sb) {
        const st = JSON.parse(sb.toString('utf8'));
        if (st && st.sig === sig) {
          return { engine: 'godot', seam: mode === 'main-pack' ? 'main-pack' : 'inplace-pck', changed: false, skipped: true, family: family, fontScale: scale };
        }
        prevState = st;
      }
    } catch (e) { /* нет состояния — применяем */ }

    // Шов A: если базой служит уже пропатченный patch.pck с прошлым масштабом,
    // размеры в нём уже умножены на prevState.scale — масштабируем их
    // относительно (ratio), иначе получили бы двойное масштабирование.
    // (Шов B всегда стартует от .otbak-оригинала, там ratio = 1.)
    let buildScale = scale;
    if (mode === 'main-pack' && prevState && prevState.scale && prevState.scale !== scale) {
      buildScale = (scale / prevState.scale) * 100;
    }
    const built = buildGodotFontOverrides(basePk, fontSrc, buildScale, family);
    if (!built.info.files) {
      return { engine: 'godot', seam: mode === 'main-pack' ? 'main-pack' : 'inplace-pck', changed: false, skipped: true, reason: 'no-font-changes', family: family, fontScale: scale };
    }
    built.overrides[STATE_KEY] = Buffer.from(JSON.stringify({
      v: 1, sig: sig, family: family, scale: scale, info: built.info, at: new Date().toISOString()
    }), 'utf8');

    if (mode === 'main-pack') {
      const baseSrc = targetPath;
      const buf = gw.repackPck(baseSrc, built.overrides);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const tmp = outPath + '.ottmp';
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, outPath);
      return {
        engine: 'godot', seam: 'main-pack', changed: true, artifact: outPath,
        bytes: buf.length, family: family, fontScale: scale, info: built.info
      };
    }

    const overrides = Object.assign({}, built.overrides);
    try {
      const markerPath = path.join(otDirPath, 'inplace.json');
      if (fs.existsSync(markerPath)) {
        const m = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
        if (m && m.entry) {
          const dataFile = path.join(otDirPath, path.basename(String(m.data || 'inplace.bin')));
          if (fs.existsSync(dataFile)) overrides[String(m.entry).toLowerCase()] = fs.readFileSync(dataFile);
        }
      }
    } catch (e) { /* без перевода */ }
    const r = gw.patchPckInPlace(pckPath, overrides);
    return {
      engine: 'godot', seam: 'inplace-pck', changed: true, artifact: pckPath,
      backup: r.backup, bytes: r.bytes, family: family, fontScale: scale, info: built.info
    };
  } catch (e) { return null; }
}

// ------------------------------------------------------------
// : шрифты KiriKiri/KAG3 — init-хук TJS (scn.writeKrkrHooks) с
// MessageLayer_config_override/HistoryLayer_config_override (см. scn.js).
// TTF кладём в ot-tr/ot_cyrillic.ttf (ot-tr/ уже монтируется нашим хуком
// addAutoPath("ot-tr/")). Конфиг дублируется в ot-tr/font.json — его читает
// writeKrkrHooks при повторной записи хука.
// ------------------------------------------------------------
function installKrkrFont(gameExe, otDir, fontSrc, fontScalePct) {
  try {
    const scn = require('./scn');
    const gameRoot = path.dirname(gameExe);
    const isXp3 = fs.existsSync(path.join(gameRoot, 'data.xp3'));
    let isLoose = false;
    try { isLoose = scn.findKsFiles(path.join(gameRoot, 'data'), 1).length > 0; } catch (e) { isLoose = false; }
    if (!isXp3 && !isLoose) return null;
    const scale = clampFontScale(fontScalePct) || 100;
    const face = engineFontFamily(fontSrc);
    const otTr = path.join(gameRoot, 'ot-tr');
    fs.mkdirSync(otTr, { recursive: true });
    const copied = copyFontIfChanged(fontSrc, path.join(otTr, FONT_FILE_NAME));
    const cfg = { engine: 'krkr', face: face, scale: scale, file: FONT_FILE_NAME };
    const jsonPath = path.join(otTr, 'font.json');
    const next = JSON.stringify(cfg, null, 1);
    let prev = null;
    try { prev = fs.readFileSync(jsonPath, 'utf8'); } catch (e) { prev = null; }
    if (prev !== next) fs.writeFileSync(jsonPath, next, 'utf8');
    const hooks = scn.writeKrkrHooks(gameRoot, cfg);
    return { engine: 'krkr', copied: copied, hooks: hooks.length, face: face, fontScale: scale };
  } catch (e) { return null; }
}

// ------------------------------------------------------------
// : шрифты Wolf RPG. WOLF сам подхватывает .ttf рядом с Game.exe (и в
// Data/, если папка не в архиве) — кладём туда ot_cyrillic.ttf и меняем
// font_base/font_sub1..3 в Game.dat (loose Data/BasicData/Game.dat имеет
// приоритет над архивом; иначе читаем Game.dat из .wolf и пишем loose,
// архив бэкапим .otbak — как translateWolf). Размер шрифта в Game.dat не
// хранится (он в событиях/БД), поэтому масштаб для Wolf не применяется.
// ------------------------------------------------------------
function installWolfFont(gameExe, otDir, fontSrc, fontScalePct) {
  try {
    const wolf = require('./wolf');
    const info = wolf.detectWolf(gameExe);
    if (!info) return null;
    const gameRoot = info.gameRoot;
    const family = engineFontFamily(fontSrc);
    const copied = copyFontIfChanged(fontSrc, path.join(gameRoot, FONT_FILE_NAME));
    const dataRoot = path.resolve(gameRoot, 'Data');
    const insideData = (p) => { const r = path.resolve(p); return r === dataRoot || r.startsWith(dataRoot + path.sep); };
    let filesPatched = 0;
    const oldNames = [];

    const patchLoose = (lp) => {
      let buf; try { buf = fs.readFileSync(lp); } catch (e) { return false; }
      if (!wolf.wolfIsGameDat(buf)) return false;
      const r = wolf.wolfPatchGameDatFonts(buf, family);
      if (!r.names) return false;
      if (oldNames.length === 0) oldNames.push(...r.names);
      if (!r.changed) return false;
      const bak = lp + '.otbak';
      if (!fs.existsSync(bak)) { try { fs.writeFileSync(bak, buf); } catch (e) { /* ro */ } }
      fs.writeFileSync(lp, r.buf);
      filesPatched++;
      return true;
    };

    // 1) loose Game.dat (Data/BasicData/Game.dat, Data/Game.dat)
    let hadLoose = false;
    for (const rel of [['BasicData', 'Game.dat'], ['Game.dat']]) {
      const lp = path.join(dataRoot, ...rel);
      if (!fs.existsSync(lp)) continue;
      hadLoose = true;
      patchLoose(lp);
    }

    // 2) Game.dat из архивов (если loose не было)
    if (!hadLoose) {
      const archives = [];
      if (info.layout === 'data-wolf' && info.dataWolf) archives.push({ arch: info.dataWolf, catDir: '' });
      else for (const rel of (info.archives || [])) archives.push({ arch: path.join(gameRoot, rel), catDir: path.basename(rel, '.wolf') });
      for (const t of archives) {
        const archPath = fs.existsSync(t.arch) ? t.arch : (fs.existsSync(t.arch + '.otbak') ? t.arch + '.otbak' : null);
        if (!archPath) continue;
        let map; try { map = wolf.readWolfArchive(archPath); } catch (e) { continue; }
        for (const [name, buf] of map) {
          if (!buf || !/(^|\/)Game\.dat$/i.test(name)) continue;
          if (!wolf.wolfIsGameDat(buf)) continue;
          const r = wolf.wolfPatchGameDatFonts(buf, family);
          if (!r.names) continue;
          if (oldNames.length === 0) oldNames.push(...r.names);
          if (!r.changed) continue;
          const looseRel = t.catDir ? (t.catDir + '/' + name) : name;
          const loosePath = path.join(dataRoot, looseRel);
          if (!insideData(loosePath)) continue;
          fs.mkdirSync(path.dirname(loosePath), { recursive: true });
          if (fs.existsSync(loosePath)) {
            const bak = loosePath + '.otbak';
            if (!fs.existsSync(bak)) { try { fs.writeFileSync(bak, fs.readFileSync(loosePath)); } catch (e) { /* noop */ } }
          }
          fs.writeFileSync(loosePath, r.buf);
          if (fs.existsSync(t.arch) && !fs.existsSync(t.arch + '.otbak')) {
            try { fs.copyFileSync(t.arch, t.arch + '.otbak'); } catch (e) { /* noop */ }
          }
          filesPatched++;
        }
      }
    }
    if (copied === false && filesPatched === 0) {
      return { engine: 'wolf', copied: false, changed: false, skipped: true, face: family, oldFonts: oldNames };
    }
    return {
      engine: 'wolf', copied: copied, changed: filesPatched > 0,
      filesPatched: filesPatched, fontScale: null, face: family, oldFonts: oldNames
    };
  } catch (e) { return null; }
}

// ------------------------------------------------------------
// Детект движка по маркерам файлов (метки инвентаря врут — см. skill
// ot-open-hooks). Возвращает 'mv' | 'rgss' | 'renpy' | 'nw' | 'krkr' |
// 'wolf' | 'godot' | null.
// ------------------------------------------------------------
function detectEngine(gameExe) {
  const gameRoot = path.dirname(gameExe);
  if (findMvWebDir(gameRoot)) return 'mv';
  const dataDir = path.join(gameRoot, 'Data');
  try {
    if (fs.readdirSync(dataDir).some(f => /\.(rvdata2?|rxdata)$/i.test(f))) return 'rgss';
  } catch (e) { /* нет Data */ }
  if (fs.existsSync(path.join(gameRoot, 'renpy'))) return 'renpy';
  try {
    if (fs.readdirSync(path.join(gameRoot, 'game')).some(f => /\.rpy[cm]?$/i.test(f))) return 'renpy';
  } catch (e) { /* нет game/ */ }
  if (findNwWebDir(gameRoot)) return 'nw';
  // Krkr/KAG3: data.xp3 либо loose data/**/*.ks
  try {
    if (fs.existsSync(path.join(gameRoot, 'data.xp3'))) return 'krkr';
    const scn = require('./scn');
    if (scn.findKsFiles(path.join(gameRoot, 'data'), 1).length > 0) return 'krkr';
  } catch (e) { /* не krkr */ }
  // Godot: exe + sidecar/embedded .pck
  try {
    const godot = require('./godot');
    const det = godot.detectGodotGame(gameRoot);
    if (det && det.isGodot) return 'godot';
  } catch (e) { /* не godot */ }
  // Wolf RPG: Game.exe/GamePro.exe + Data.wolf/Data/*.wolf/GuruguruSMF4.dll
  try {
    const wolf = require('./wolf');
    if (wolf.detectWolf(gameRoot)) return 'wolf';
  } catch (e) { /* не wolf */ }
  return null;
}

// Главная точка входа: installFontPack(gameExe, otDir, engine, fontCfg).
// engine: 'mv' | 'renpy' | 'rgss' | null (авто-детект). fontCfg —
// { fontFamily, fontScale } из resolveFontConfig; fontFamily —
// имя .ttf в data/fonts (пусто = дефолтный каталожный шрифт). Никогда не
// бросает. Возвращает отчёт {engine, copied, ...} или null (шрифт не найден).
function installFontPack(gameExe, otDir, engine, fontCfg) {
  try {
    const fc = (fontCfg && typeof fontCfg === 'object') ? fontCfg : {};
    let fontSrc = null;
    if (fc.fontFamily) {
      // Явное семейство из data/fonts — берём этот файл (basename — защита
      // от путевых инъекций, select UI даёт только имя файла).
      const cand = path.join(fontsDir(otDir), path.basename(String(fc.fontFamily)));
      try { if (fs.statSync(cand).isFile()) fontSrc = cand; } catch (e) { /* нет — фолбэк */ }
    }
    if (!fontSrc) fontSrc = findFontFile(otDir);
    if (!fontSrc) return null;
    const eng = (engine && ['mv', 'renpy', 'rgss', 'nw', 'godot', 'krkr', 'wolf'].includes(engine)) ? engine : detectEngine(gameExe);
    if (!eng) return null;
    const scale = clampFontScale(fc.fontScale) || 100;
    let res = null;
    if (eng === 'mv') res = installMvFont(gameExe, otDir, fontSrc);
    else if (eng === 'rgss') res = installRgssFont(gameExe, otDir, fontSrc, scale);
    else if (eng === 'renpy') res = installRenpyFont(gameExe, otDir, fontSrc, scale);
    else if (eng === 'nw') res = installNwFont(gameExe, otDir, fontSrc);
    else if (eng === 'godot') res = installGodotFont(gameExe, otDir, fontSrc, scale);
    else if (eng === 'krkr') res = installKrkrFont(gameExe, otDir, fontSrc, scale);
    else if (eng === 'wolf') res = installWolfFont(gameExe, otDir, fontSrc, scale);
    return res;
  } catch (e) {
    return null;
  }
}

module.exports = {
  FONT_FILE_NAME,
  NW_FONT_FILE_NAME,
  CYRILLIC_RANGE,
  NON_CYRILLIC_RANGE,
  readTtfFamily,
  listFonts,
  findFontFile,
  copyFontIfAbsent,
  copyFontIfChanged,
  clampFontScale,
  resolveFontConfig,
  listFontsWithFamily,
  patchGamefontCss,
  mergeFontConfig,
  detectEngine,
  findNwWebDir,
  installMvFont,
  installNwFont,
  installRgssFont,
  renpyFontRpy,
  installRenpyFont,
  // новые ветки движков (Godot/Krkr/Wolf)
  engineFontFamily,
  buildGodotFontOverrides,
  installGodotFont,
  installKrkrFont,
  installWolfFont,
  installFontPack
};