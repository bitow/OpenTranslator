'use strict';
// ============================================================
// OpenTranslator 0.92 — сбор текста ВСЕЙ игры (text harvest).
//
// Модуль не зависит от хуков и запуска игры: синхронно обходит файлы
// движка и собирает пользовательские строки для пред-перевода:
//   mv/mz        — www/data и data: все JSON (System/Actors/.../Map*.json),
//                  события (401/405/102/402/101 — имена), plugins.js,
//                  js/plugins/*.js и js/*.js (строковые литералы);
//   rgss         — Data/*.rxdata|.rvdata|.rvdata2 (Marshal-строки, UTF-8/SJIS),
//                  Scripts.* — распакованный код и строковые константы;
//   renpy        — game/**/*.rpy (+ .rpyc и .rpa через ./rpa), реплики, menu,
//                  screen text/textbutton/label, strings:, options/gui;
//   nw           — *.html (текстовые узлы/атрибуты), *.js (литералы),
//                  lang/locale JSON;
//   krkr         — .ks (реплики/выборы/имена), .tjs/.csv/.txt локализации;
//   wolf         — Data/*.dat (записи [u32 len][текст+0], UTF-8/Shift-JIS);
//   godot        — *.csv/json/translation/tres/tscn/po в папке + .pck через
//                  ./godot (openPck) и ./godottext (extractCandidates);
//   unity_mono / unity_il2cpp / ue / other — best-effort текстовые ассеты
//                  (json/csv/txt/xml/locres/strings/resx/po) в StreamAssets,
//                  Resources, Data, локализациях; без дизассемблирования.
//
// Публичный API:
//   harvestText(gameExe, opts) -> {ok:true, engine, strings, stats, sources}
//       (никогда не бросает: на битом/отсутствующем пути -> {ok:false,error})
//   harvestTextForEngine(engine, gameDir, opts)
//   filterStrings(list, opts) -> string[]   (фильтр строк по правилам игры)
//   normalizeStrings(list, opts) -> string[] (trim + дедуп + cap, порядок)
//
// opts: { maxStrings=60000 (не больше 120000), maxLen=1000, engine? }
// stats: { files, raw, kept, dropped, byKind:{...}, mode:'cjk'|'en' }
//
// Режим: если среди отфильтрованных кандидатов >= 5 CJK-строк
// (японский/китайский/корейский), возвращаются только они (включая
// смешанные с CJK); иначе — EN/латиница, причём для UI/БД контекстов
// допускаются короткие одиночные метки (Save, Load, Options, Skills,
// Status), а для data-JSON — любые строки с 2+ буквами без признаков кода.
// ============================================================
const fs = require('fs');
const path = require('path');
const { TextDecoder } = require('util');

const DEFAULT_MAX_STRINGS = 60000;
const HARD_MAX_STRINGS = 120000;
const DEFAULT_MAX_LEN = 1000;
const SAFETY_RAW = 400000;          // предохранитель от гигантских игр (память)
const MAX_TEXT_FILE = 64 * 1024 * 1024;
const MAX_BINARY_FILE = 192 * 1024 * 1024;
const MAX_SOURCES = 6000;

// CJK: хирагана/катакана, кандзи (вкл. ext A/совместимые), хангыль.
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/;
const CYR_RE = /[\u0400-\u04ff]/;
const LAT_RE = /[A-Za-z\u00c0-\u024f]/;
const CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd\t]/;
const JPISH_RE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff01-\uff60\uffe0-\uffe6]/;

// Расширения файлов-ассетов: строку с таким хвостом без пробелов не берём.
const ASSET_EXT_RE = /\.(?:png|jpe?g|gif|bmp|webp|svg|ico|tga|dds|wav|ogg|mp3|m4a|flac|mid|midi|mps|mp4|webm|avi|mkv|mov|ttf|otf|woff2?|eot|dll|exe|so|dylib|json|xml|csv|tsv|txt|ini|cfg|conf|log|js|mjs|cjs|ts|tsx|css|scss|less|html?|php|py|rb|ks|tjs|rpy|rpyc|rvdata2?|rxdata|dat|pck|rpa|xp3|asset|unity|prefab|mat|shader|gd|gdshader|tscn|tres|translation|po|pot|locres|resx|strings|yaml|yml|toml|md|bat|cmd|sh|lnk|zip|7z|rar|pak|uasset|umap|bank|fsb|bnk|wem|atlas|fnt|anim|controller|overridecontroller|res|scn|gdc|plist)(?:[?#].*)?$/i;

// Служебные слова, которые не являются UI-текстом даже в data/UI-контексте.
const TECH_WORDS = new Set([
  'true', 'false', 'null', 'undefined', 'nil', 'none', 'void',
  'self', 'this', 'super', 'typeof', 'instanceof', 'const', 'let', 'var',
  'function', 'return', 'async', 'await', 'import', 'export', 'require'
]);

const ENGINE_ALIASES = {
  mv: 'mv', rpgmv: 'mv', 'rpg_mv': 'mv',
  mz: 'mz', rpgmz: 'mz', 'rpg_mz': 'mz',
  rgss: 'rgss', rpgmxp: 'rgss', rpgvx: 'rgss', rpgvxa: 'rgss', rpgmvxa: 'rgss',
  xp: 'rgss', vx: 'rgss', vxace: 'rgss',
  renpy: 'renpy', "ren'py": 'renpy',
  nw: 'nw', nwjs: 'nw', 'nw.js': 'nw', node_webkit: 'nw',
  krkr: 'krkr', krkrz: 'krkr', kag3: 'krkr', kirikiri: 'krkr',
  wolf: 'wolf', wolfrpg: 'wolf',
  godot: 'godot',
  unity_mono: 'unity_mono', unitymono: 'unity_mono', unity: 'unity_mono',
  unity_il2cpp: 'unity_il2cpp', unityil2cpp: 'unity_il2cpp', il2cpp: 'unity_il2cpp',
  ue: 'ue', unreal: 'ue', ue4: 'ue', ue5: 'ue',
  other: 'other'
};

const DEFAULT_SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'ot-tr', '.godot', '.import',
  '__pycache__', 'cache', '.cache'
]);

let UTF8_STRICT = null;
try { UTF8_STRICT = new TextDecoder('utf-8', { fatal: true }); } catch (e) { UTF8_STRICT = null; }
let SJIS_DECODER = null;
try { SJIS_DECODER = new TextDecoder('shift_jis', { fatal: false }); } catch (e) { SJIS_DECODER = null; }

// ------------------------------------------------------------
// 1. Мелкие ФС/строковые хелперы
// ------------------------------------------------------------
function statSafe(p) { try { return fs.statSync(p); } catch (e) { return null; } }
function isFile(p) { const st = statSafe(p); return !!(st && st.isFile()); }
function isDir(p) { const st = statSafe(p); return !!(st && st.isDirectory()); }
function readdirSafe(dir) { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; } }
function toRel(root, abs) {
  try { return path.relative(root, abs).split(path.sep).join('/'); } catch (e) { return String(abs || ''); }
}
function readFileSafe(file, maxBytes) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    if (maxBytes && st.size > maxBytes) return null;
    return fs.readFileSync(file);
  } catch (e) { return null; }
}
function stripBom(s) { return String(s || '').replace(/^\uFEFF/, ''); }

// Декодирование текста: BOM (UTF-8/UTF-16LE/BE) -> строгий UTF-8 -> Shift-JIS.
function readTextAuto(buf) {
  if (!Buffer.isBuffer(buf)) return String(buf == null ? '' : buf);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString('utf8');
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let b = Buffer.from(buf.slice(2));
    if (b.length % 2) b = b.slice(0, b.length - 1);
    for (let i = 0; i + 1 < b.length; i += 2) { const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t; }
    return b.toString('utf16le');
  }
  if (UTF8_STRICT) {
    try { return UTF8_STRICT.decode(buf); } catch (e) { /* не UTF-8 */ }
  } else {
    const s = buf.toString('utf8');
    if (s.indexOf('\uFFFD') < 0) return s;
  }
  if (SJIS_DECODER) {
    try { return SJIS_DECODER.decode(buf); } catch (e) { /* нет SJIS */ }
  }
  return buf.toString('utf8');
}

// Строгое UTF-8, иначе Shift-JIS; для бинарных записей (RGSS/Wolf).
function decodeBytesAuto(buf) {
  if (!buf || !buf.length) return '';
  if (UTF8_STRICT) {
    try { return UTF8_STRICT.decode(buf); } catch (e) { /* пробуем SJIS */ }
  } else {
    const s = buf.toString('utf8');
    if (s.indexOf('\uFFFD') < 0) return s;
  }
  if (SJIS_DECODER) {
    try { return SJIS_DECODER.decode(buf); } catch (e) { return ''; }
  }
  return '';
}

// Похоже ли декодированное (в т.ч. из бинарника) на человеческий текст.
function isLikelyText(s) {
  if (typeof s !== 'string') return false;
  const t = s.trim();
  if (t.length < 2) return false;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/.test(t)) return false;
  if (/[\ud800-\udfff]/.test(t.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''))) return false;
  if (!/[\p{L}\p{N}]/u.test(t)) return false;
  return true;
}

function isLikelyTextSjis(s) {
  if (!isLikelyText(s)) return false;
  let jp = 0, letters = 0, shortKana = 0, total = 0;
  for (const ch of s) {
    if (/\s/.test(ch)) continue;
    total++;
    const code = ch.codePointAt(0);
    if (JPISH_RE.test(ch)) jp++;
    if (/\p{L}/u.test(ch)) letters++;
    if (code >= 0xff61 && code <= 0xff9f) shortKana++;
  }
  if (!total || letters < 2) return false;
  if (!CJK_RE.test(s)) return false;
  if (jp / total < 0.45) return false;
  if (shortKana / total > 0.5) return false;
  return true;
}

function walkFiles(root, opts) {
  const o = opts || {};
  const extRe = o.ext || null;
  const maxDepth = o.maxDepth == null ? 10 : o.maxDepth;
  const maxFiles = o.maxFiles == null ? 5000 : o.maxFiles;
  const maxEntries = o.maxEntries == null ? 120000 : o.maxEntries;
  const skip = o.skipDirs || DEFAULT_SKIP_DIRS;
  const out = [];
  let visited = 0;
  (function walk(d, depth) {
    if (depth > maxDepth || out.length >= maxFiles || visited >= maxEntries) return;
    const ents = readdirSafe(d);
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      if (out.length >= maxFiles || visited >= maxEntries) return;
      visited++;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (skip.has(e.name)) continue;
        walk(p, depth + 1);
      } else if (e.isFile()) {
        if (!extRe || extRe.test(e.name)) out.push(p);
      }
    }
  })(root, 0);
  out.sort();
  return out;
}

function decodeHtmlEntities(s) {
  return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (all, ent) => {
    const e = String(ent).toLowerCase();
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    if (e === 'nbsp') return ' ';
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch (err) { /* noop */ }
      }
    }
    return all;
  });
}
const decodeXmlEntities = decodeHtmlEntities;

// Разэкранирование строковых литералов (JS/Ren'Py/Ruby).
function decodeEscapes(raw, mode) {
  const s = String(raw == null ? '' : raw);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    if (i + 1 >= s.length) break;
    const n = s[++i];
    if (n === 'n') out += '\n';
    else if (n === 'r') out += '\n';
    else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b';
    else if (n === 'f') out += '\f';
    else if (n === 'v') out += '\v';
    else if (n === '0') out += '\0';
    else if (n === '\n') { /* перенос строки в литерале */ }
    else if (n === '\r') { if (s[i + 1] === '\n') i++; }
    else if (n === 'x' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 1, i + 3))) {
      out += String.fromCharCode(parseInt(s.slice(i + 1, i + 3), 16)); i += 2;
    } else if (n === 'u') {
      if (s[i + 1] === '{') {
        const m = /^\{([0-9a-fA-F]+)\}/.exec(s.slice(i + 1));
        if (m) {
          const cp = parseInt(m[1], 16);
          if (cp <= 0x10ffff) { try { out += String.fromCodePoint(cp); } catch (e) { /* noop */ } }
          i += m[0].length;
          continue;
        }
      }
      const hex = s.slice(i + 1, i + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 4; continue; }
      out += n;
    } else out += n;
  }
  return out;
}

// ------------------------------------------------------------
// 2. Фильтр строк и нормализация
// ------------------------------------------------------------
function normalizeOne(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  s = s.trim();
  return s;
}

function looksLikePath(s) {
  if (/^[A-Za-z]:[\\/]/.test(s)) return true;
  if (/^(?:\\\\|\/\/)/.test(s)) return true;
  if (/^\.{1,2}[\\/]/.test(s)) return true;
  if (/^[\\/]/.test(s)) return true;
  if (/^[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+$/.test(s)) return true;
  if (ASSET_EXT_RE.test(s) && !/\s/.test(s)) return true;
  if (ASSET_EXT_RE.test(s) && /[\\/]/.test(s)) return true;
  return false;
}

function looksLikeTechnical(s) {
  const t = s.trim();
  if (/(?:https?|ftp|file):\/\/|^www\./i.test(t)) return true;
  if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(t)) return true;
  if (/^(?:#|0x)[0-9a-f]{3,8}$/i.test(t)) return true;
  if (/^[0-9a-f]{8,}$/i.test(t)) return true;
  if (/^[0-9a-f]{6,}$/i.test(t) && /\d/.test(t)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) return true;
  if (/^[A-Za-z0-9+/]{24,}={0,2}$/.test(t) && /[A-Z]/.test(t) && /[a-z]/.test(t) && /\d/.test(t)) return true;
  return false;
}

function looksLikeIdentifier(s) {
  if (/\s/.test(s)) return false;
  const core = s.replace(/^[^\p{L}\p{N}_$]+/u, '').replace(/[^\p{L}\p{N}_$]+$/u, '');
  if (!core) return false;
  if (/^[A-Za-z_$][\w$]*(?:_[A-Za-z0-9$]+)+$/.test(core)) return true;
  if (/^[A-Za-z0-9]+_[A-Za-z0-9_]+$/.test(core)) return true;
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(core)) return true;
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(core)) return true;
  if (/^[a-z]+(?:[A-Z][A-Za-z0-9]*)+$/.test(core)) return true;
  if (/^[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+$/.test(core)) return true;
  if (/^[A-Za-z][A-Za-z0-9]*\d[A-Za-z0-9]*$/.test(core)) return true;
  if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(core)) return true;
  return false;
}

const CSS_PROP_RE = /(?:color|background|background-color|margin|padding|font-size|font-family|font-weight|display|width|height|border|position|z-index|text-align|line-height|opacity|flex|grid|overflow)\s*:/i;

function looksLikeCode(s) {
  if (/=>/.test(s)) return true;
  if (/#\{[^}]*\}/.test(s)) return true;
  if (/\$\{[^}]*\}/.test(s)) return true;
  if (/\{\{[^{}]*\}\}/.test(s)) return true;
  if (/\b(?:var|let|const)\s+[A-Za-z_$][\w$]*\s*=/.test(s)) return true;
  if (/\bfunction\s*[A-Za-z_$]*\s*\(/.test(s)) return true;
  if (/^\s*(?:async\s+function|function|class|def|import|export)\b/.test(s)) return true;
  if (/^[A-Za-z_$][\w$]*\s*=\s*[^=]/.test(s)) return true;
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\([^)]*\)\s*;?$/.test(s)) return true;
  if (/<\/?[A-Za-z!][^>]*>/.test(s)) return true;
  if (/<!DOCTYPE|<!\[CDATA\[|<\?xml/i.test(s)) return true;
  if (/^\s*(?:\{|\[)[\s\S]*["'{}[\]]\s*:\s*[\s\S]*[}\]]\s*$/.test(s)) return true;
  if (/\/\*[\s\S]*?\*\/|^\s*\/\//.test(s)) return true;
  if (/^\s*#(?:include|define)\b/.test(s)) return true;
  if (CSS_PROP_RE.test(s) && /[;{}]/.test(s)) return true;
  if (/^\s*(?:color|background|margin|padding|font-size|display|width|height|border)\s*:\s*\S+\s*;?\s*$/i.test(s)) return true;
  if (/!important\b|@media\b|@import\b|@font-face\b/i.test(s)) return true;
  if (/\b(?:rgba?|hsla?|calc|url)\s*\(/i.test(s)) return true;
  if (/;\s*$/.test(s) && /[=(){}]/.test(s)) return true;
  if (/[{}]/.test(s)) {
    // {i}/{w}/{color=...} — текстовые теги Ren'Py; остальные скобки — код.
    const stripped = s.replace(/\{[^{}\n]{0,48}\}/g, '');
    if (stripped.includes('{') || stripped.includes('}')) return true;
    if (/\{\s*["']?[A-Za-z_$][\w$]*\s*[:=]/.test(s)) return true;
  }
  return false;
}

function isGoodString(raw, mode, broad, maxLen) {
  const s = normalizeOne(raw);
  if (s.length < 2 || s.length > maxLen) return false;
  if (CTRL_RE.test(s)) return false;
  if (CYR_RE.test(s)) return false;
  if (looksLikePath(s)) return false;
  if (looksLikeTechnical(s)) return false;
  if (looksLikeCode(s)) return false;

  if (mode === 'cjk') {
    if (!CJK_RE.test(s)) return false;
    return true;
  }
  // EN / латиница
  if (CJK_RE.test(s)) return false;
  if (looksLikeIdentifier(s)) return false;
  const letters = (s.match(/[A-Za-z\u00c0-\u024f]/g) || []).length;
  if (letters < 2) return false;
  if (!/\s/.test(s)) {
    const core = s.replace(/^[^\p{L}]+/u, '').replace(/[^\p{L}]+$/u, '');
    if (!core) return false;
    if (TECH_WORDS.has(core.toLowerCase())) return false;
    if (!/^[A-Za-z\u00c0-\u024f][A-Za-z\u00c0-\u024f'’\-]*$/.test(core)) return false;
    if (core.length < 1) return false;
    if (!broad) {
      // В коде/прозе одиночные слова берём только с заглавной (Save/Options/OK).
      if (!/^[A-Z\u00c0-\u00de]/.test(core)) return false;
    }
    return true;
  }
  return true;
}

// filterStrings(list, opts) -> string[]
// opts: { maxLen=1000, mode:'auto'|'cjk'|'en', context:'data'|'ui'|'script'|'prose',
//         broad?:boolean, maxStrings? }
function filterStrings(list, opts) {
  const o = opts || {};
  const maxLen = clampMaxLen(o.maxLen);
  const mode = (o.mode === 'cjk' || o.mode === 'en') ? o.mode : 'auto';
  const ctxName = o.context || (o.broad === false ? 'script' : 'data');
  const broad = o.broad === true || ctxName === 'data' || ctxName === 'ui';
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const s = normalizeOne(raw);
    if (!s) continue;
    let ok = false;
    if (mode === 'cjk') ok = isGoodString(s, 'cjk', broad, maxLen);
    else if (mode === 'en') ok = isGoodString(s, 'en', broad, maxLen);
    else ok = isGoodString(s, 'cjk', broad, maxLen) || isGoodString(s, 'en', broad, maxLen);
    if (ok) out.push(s);
  }
  return normalizeStrings(out, { maxStrings: o.maxStrings });
}

// normalizeStrings(list, opts) -> string[]: trim, дедуп с сохранением порядка, cap.
function normalizeStrings(list, opts) {
  const o = (typeof opts === 'number') ? { maxStrings: opts } : (opts || {});
  const rawCap = Number(o.maxStrings);
  const cap = Number.isFinite(rawCap) && rawCap > 0 ? Math.floor(rawCap) : Infinity;
  const out = [];
  const seen = new Set();
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const s = normalizeOne(raw);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= cap) break;
  }
  return out;
}

function clampMaxStrings(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_STRINGS;
  return Math.min(HARD_MAX_STRINGS, Math.max(1, Math.floor(n)));
}
function clampMaxLen(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_LEN;
  return Math.max(2, Math.min(20000, Math.floor(n)));
}

// ------------------------------------------------------------
// 3. Контекст сбора (сырые строки + источники)
// ------------------------------------------------------------
function isBroadContext(c) { return c === 'data' || c === 'ui'; }

function createContext() {
  return {
    entries: [],
    map: new Map(),
    raw: 0,
    files: 0,
    sources: [],
    sourceSet: new Set(),
    maxLen: DEFAULT_MAX_LEN
  };
}

function ctxAdd(ctx, text, kind, context) {
  if (typeof text !== 'string') return;
  const t = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
  if (!t) return;
  ctx.raw++;
  if (ctx.entries.length >= SAFETY_RAW) return;
  const broad = isBroadContext(context);
  const prev = ctx.map.get(t);
  if (prev) {
    if (broad && !prev.broad) prev.broad = true;
    return;
  }
  const entry = { text: t, kind: kind || 'data', broad: broad };
  ctx.map.set(t, entry);
  ctx.entries.push(entry);
}

function ctxMarkFile(ctx, root, abs) {
  ctx.files++;
  if (ctx.sources.length >= MAX_SOURCES) return;
  const rel = toRel(root, abs);
  if (!rel || rel.startsWith('..')) return;
  if (ctx.sourceSet.has(rel)) return;
  ctx.sourceSet.add(rel);
  ctx.sources.push(rel);
}

// ------------------------------------------------------------
// 4. Общие ридеры форматов
// ------------------------------------------------------------
function walkPlainJson(v, visit, depth) {
  const d = depth || 0;
  if (d > 80) return;
  if (typeof v === 'string') { visit(v); return; }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) walkPlainJson(v[i], visit, d + 1);
    return;
  }
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) walkPlainJson(v[keys[i]], visit, d + 1);
  }
}

function looksLikeCommandList(arr) {
  if (!Array.isArray(arr) || !arr.length) return false;
  for (let i = 0; i < arr.length; i++) {
    const x = arr[i];
    if (x && typeof x === 'object' && typeof x.code === 'number') return true;
  }
  return false;
}

// Команды события RPG Maker: только пользовательский текст.
// 401 show text, 405 scrolling text, 102 choices (+ 402 labels),
// 101 — имя говорящего (без faceName), 320/324/325 — смена имени/ника/профиля.
// 108/408 комментарии, 355/655 скрипт, 356/357 плагин-команды — пропускаем.
const SKIP_EVENT_CODES = new Set([108, 408, 355, 655, 356, 357]);

function eventCommandStrings(list, visit) {
  if (!Array.isArray(list)) return;
  for (let i = 0; i < list.length; i++) {
    const cmd = list[i];
    if (!cmd || typeof cmd !== 'object') continue;
    const code = Number(cmd.code);
    if (SKIP_EVENT_CODES.has(code)) continue;
    const p = Array.isArray(cmd.parameters) ? cmd.parameters : [];
    if (code === 102) {
      const choices = p[0];
      if (Array.isArray(choices)) {
        for (const c of choices) if (typeof c === 'string') visit(c);
      }
      continue;
    }
    if (code === 101) {
      // Первый строковый параметр — faceName (имя файла), его не берём.
      let firstStr = true;
      for (const x of p) {
        if (typeof x !== 'string') continue;
        if (firstStr) { firstStr = false; continue; }
        const t = x.trim();
        if (!t) continue;
        if (/^(?:Actor|People|Evil|Monster|Animal|Vehicle|SF_|Face|Icon)/i.test(t)) continue;
        if (/\.(?:png|jpe?g|webp|bmp|gif)$/i.test(t)) continue;
        if (/^[A-Za-z]+\d+$/.test(t)) continue;
        visit(t);
      }
      continue;
    }
    if (code === 401 || code === 405 || code === 402) {
      if (typeof p[0] === 'string') visit(p[0]);
      continue;
    }
    if (code === 320 || code === 324 || code === 325) {
      for (const x of p) if (typeof x === 'string') visit(x);
      continue;
    }
  }
}

function walkDataJson(v, visit, depth) {
  const d = depth || 0;
  if (d > 80) return;
  if (typeof v === 'string') { visit(v); return; }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) walkDataJson(v[i], visit, d + 1);
    return;
  }
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const val = v[k];
      if (k === 'list' && Array.isArray(val) && looksLikeCommandList(val)) {
        eventCommandStrings(val, visit);
      } else {
        walkDataJson(val, visit, d + 1);
      }
    }
  }
}

function harvestMapJson(doc, visit) {
  if (!doc || typeof doc !== 'object') return;
  const keys = Object.keys(doc);
  for (const k of keys) {
    if (k === 'events' || k === 'data') continue;
    walkPlainJson(doc[k], visit, 0);
  }
  if (!Array.isArray(doc.events)) return;
  for (const ev of doc.events) {
    if (!ev || typeof ev !== 'object') continue;
    if (typeof ev.name === 'string') visit(ev.name);
    if (typeof ev.note === 'string') visit(ev.note);
    if (!Array.isArray(ev.pages)) continue;
    for (const pg of ev.pages) {
      if (!pg || typeof pg !== 'object') continue;
      if (Array.isArray(pg.list)) eventCommandStrings(pg.list, visit);
    }
  }
}

// JS-литералы: пропускаем комментарии и regex, берём '...', "...", `...`
// (шаблоны с ${...} пропускаем — это код/интерполяция).
function scanJsLiterals(src, visit) {
  const s = String(src || '');
  const n = s.length;
  let i = 0;
  let lastSig = '';
  let lastWord = '';
  const canStartRegex = () => {
    if (lastSig === '') return true;
    if ('([{,;:=!?&|+-*%^~<>'.indexOf(lastSig) >= 0) return true;
    return /^(?:return|typeof|instanceof|case|do|else|in|of|new|delete|void|throw|yield|await)$/.test(lastWord);
  };
  while (i < n) {
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') {
      i += 2;
      while (i < n && s[i] !== '\n' && s[i] !== '\r') i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      i += 2;
      while (i < n && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      let j = i + 1;
      let raw = '';
      let closed = false;
      while (j < n) {
        const ch = s[j];
        if (ch === '\\') {
          if (j + 1 < n) {
            const nx = s[j + 1];
            if (nx === '\n') { j += 2; continue; }
            if (nx === '\r') { j += (s[j + 2] === '\n') ? 3 : 2; continue; }
            raw += '\\' + nx;
            j += 2;
            continue;
          }
          j++;
          continue;
        }
        if (ch === quote) { closed = true; j++; break; }
        if (ch === '\n' || ch === '\r') break;
        raw += ch;
        j++;
      }
      if (closed) {
        const val = decodeEscapes(raw, 'js');
        if (val) visit(val);
        i = j;
        lastSig = '"';
        lastWord = '';
        continue;
      }
      i = j;
      lastSig = '';
      lastWord = '';
      continue;
    }
    if (c === '`') {
      let j = i + 1;
      let raw = '';
      let closed = false;
      let interp = false;
      while (j < n) {
        const ch = s[j];
        if (ch === '\\') {
          if (j + 1 < n) { raw += '\\' + s[j + 1]; j += 2; continue; }
          j++;
          continue;
        }
        if (ch === '$' && s[j + 1] === '{') {
          interp = true;
          j += 2;
          let depth = 1;
          while (j < n && depth > 0) {
            const q = s[j];
            if (q === '\\') { j += 2; continue; }
            if (q === '"' || q === "'" || q === '`') {
              const qq = q;
              j++;
              while (j < n) {
                if (s[j] === '\\') { j += 2; continue; }
                if (s[j] === qq) { j++; break; }
                j++;
              }
              continue;
            }
            if (q === '{') depth++;
            else if (q === '}') depth--;
            j++;
          }
          continue;
        }
        if (ch === '`') { closed = true; j++; break; }
        raw += ch;
        j++;
      }
      if (closed && !interp) {
        const val = decodeEscapes(raw, 'js');
        if (val) visit(val);
      }
      i = j;
      lastSig = '`';
      lastWord = '';
      continue;
    }
    if (c === '/') {
      if (canStartRegex()) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n) {
          const ch = s[j];
          if (ch === '\\') { j += 2; continue; }
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) { closed = true; j++; break; }
          else if (ch === '\n' || ch === '\r') break;
          j++;
        }
        if (closed) {
          while (j < n && /[A-Za-z]/.test(s[j])) j++;
          i = j;
          lastSig = 'x';
          lastWord = '';
          continue;
        }
      }
      lastSig = '/';
      lastWord = '';
      i++;
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(s[j])) j++;
      lastWord = s.slice(i, j);
      lastSig = lastWord[lastWord.length - 1] || 'x';
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(s[j])) j++;
      lastWord = '';
      lastSig = '0';
      i = j;
      continue;
    }
    lastSig = c;
    lastWord = '';
    i++;
  }
}

// HTML: текстовые узлы, <title>, placeholder/aria-label/title/alt,
// value у кнопок/полей ввода. script/style/комментарии пропускаем.
function parseHtmlAttrs(attrSrc) {
  const attrs = Object.create(null);
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = re.exec(attrSrc)) !== null) {
    const name = m[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
  }
  return attrs;
}

function scanHtml(src, visit) {
  let s = String(src || '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  const n = s.length;
  let i = 0;
  let textBuf = '';
  const flushText = () => {
    if (!textBuf) return;
    const t = decodeHtmlEntities(textBuf).replace(/\s+/g, ' ').trim();
    textBuf = '';
    if (t) visit(t);
  };
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { textBuf += s.slice(i); break; }
    if (lt > i) textBuf += s.slice(i, lt);
    flushText();
    let j = lt + 1;
    let q = null;
    while (j < n) {
      const ch = s[j];
      if (q) { if (ch === q) q = null; }
      else if (ch === '"' || ch === "'") q = ch;
      else if (ch === '>') break;
      j++;
    }
    const tagBody = s.slice(lt + 1, j);
    const tm = /^([A-Za-z][\w:-]*)/.exec(tagBody);
    if (tm) {
      const name = tm[1].toLowerCase();
      const attrs = parseHtmlAttrs(tagBody.slice(tm[1].length));
      for (const key of ['title', 'placeholder', 'aria-label', 'alt']) {
        if (attrs[key]) {
          const v = decodeHtmlEntities(attrs[key]).trim();
          if (v) visit(v);
        }
      }
      if (attrs.value && (name === 'button' || name === 'input')) {
        const v = decodeHtmlEntities(attrs.value).trim();
        if (v) visit(v);
      }
    }
    i = j < n ? j + 1 : n;
  }
  flushText();
}

// CSV/TSV: парсер с кавычками; для Godot CSV translation первая строка
// "keys,..." и первый столбец — ключи (их не берём).
function parseCsv(text, delim) {
  const s = String(text || '');
  let d = delim || null;
  if (!d) {
    const firstLine = s.split(/\r?\n/)[0] || '';
    d = ',';
    if (firstLine.indexOf(',') < 0) {
      if (firstLine.indexOf('\t') >= 0) d = '\t';
      else if (firstLine.indexOf(';') >= 0) d = ';';
    }
  }
  const rows = [];
  let row = [];
  let cell = '';
  let inQ = false;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === '') { inQ = true; i++; continue; }
    if (c === d) { row.push(cell); cell = ''; i++; continue; }
    if (c === '\r') {
      if (s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = ''; i++;
      continue;
    }
    if (c === '\n') {
      row.push(cell); rows.push(row); row = []; cell = ''; i++;
      continue;
    }
    cell += c; i++;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function collectCsv(text, visit, delim) {
  const rows = parseCsv(text, delim);
  if (!rows.length) return;
  const first = rows[0].map(x => String(x || '').trim().toLowerCase());
  let keysColumn = false;
  let startRow = 0;
  if (rows.length > 1 && /^(?:keys?|ids?)$/.test(first[0] || '') && first.length >= 2) {
    keysColumn = true;
    startRow = 1;
  }
  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r];
    for (let c = keysColumn ? 1 : 0; c < row.length; c++) {
      let cell = row[c];
      if (typeof cell !== 'string') continue;
      cell = cell.replace(/\\n/g, '\n');
      if (cell.trim()) visit(cell);
    }
  }
}

// Текстовые строки из .txt/локальных файлов (в т.ч. key=value и TSV).
function collectPlainLines(text, visit) {
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (/^(?:#|\/\/|;)/.test(t)) continue;
    const m = /^([A-Za-z_][\w.-]*)\s*=\s*(.+)$/.exec(t);
    if (m) {
      visit(m[2]);
      continue;
    }
    if (t.indexOf('\t') >= 0) {
      for (const cell of t.split('\t')) if (cell.trim()) visit(cell);
      continue;
    }
    visit(t);
  }
}

// XML/strings/resx: текстовые узлы, кроме <key>/<data> (ключи/бинарные данные).
const XML_SKIP_TAGS = new Set(['key', 'data', 'script', 'style']);
function scanXmlText(src, visit) {
  let s = String(src || '');
  s = s.replace(/<\?xml[^>]*\?>/gi, ' ');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  const n = s.length;
  let i = 0;
  let lastTag = '';
  let buf = '';
  const flush = () => {
    if (!buf) return;
    const t = decodeXmlEntities(buf).trim();
    buf = '';
    if (!t) return;
    if (XML_SKIP_TAGS.has(lastTag)) return;
    visit(t);
  };
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { buf += s.slice(i); break; }
    if (lt > i) buf += s.slice(i, lt);
    flush();
    let j = lt + 1;
    let q = null;
    while (j < n) {
      const ch = s[j];
      if (q) { if (ch === q) q = null; }
      else if (ch === '"' || ch === "'") q = ch;
      else if (ch === '>') break;
      j++;
    }
    const tagBody = s.slice(lt + 1, j);
    const tm = /^(?:\/?)\s*([A-Za-z_][\w:.-]*)/.exec(tagBody);
    if (tm) lastTag = tm[1].toLowerCase();
    else lastTag = '';
    i = j < n ? j + 1 : n;
  }
  flush();
}

const PO_ESCAPE_MAP = { n: '\n', r: '\n', t: '\t', '"': '"', '\\': '\\' };
function collectPoFallback(text, visit) {
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*msgstr\s+"((?:[^"\\]|\\.)*)"\s*$/.exec(line);
    if (!m) continue;
    const s = m[1].replace(/\\(["\\nrt])/g, (all, c) => (Object.prototype.hasOwnProperty.call(PO_ESCAPE_MAP, c) ? PO_ESCAPE_MAP[c] : c));
    if (s.trim()) visit(s);
  }
}

// TSCN/TRES: свойства text/title/tooltip_text и т.п.
const TSCN_PROP_RE = /(?:^|\s)(?:text|title|tooltip_text|placeholder_text|label_text|caption|description|name_text)\s*=\s*"((?:[^"\\]|\\.)*)"/g;
function scanTscnText(src, visit) {
  const s = String(src || '');
  TSCN_PROP_RE.lastIndex = 0;
  let m;
  while ((m = TSCN_PROP_RE.exec(s)) !== null) {
    const val = decodeEscapes(m[1], 'tscn');
    if (val.trim()) visit(val);
  }
}

// ------------------------------------------------------------
// 5. MV / MZ
// ------------------------------------------------------------
function harvestMvMz(engine, dir, ctx, opts) {
  const roots = [];
  for (const cand of [path.join(dir, 'www'), dir]) {
    if (!isDir(cand)) continue;
    const r = path.resolve(cand);
    if (roots.indexOf(r) < 0) roots.push(r);
  }
  const seen = new Set();
  const claim = (abs) => {
    const r = path.resolve(abs);
    if (seen.has(r)) return false;
    seen.add(r);
    return true;
  };

  // --- data/*.json: www/data и data
  const dataDirs = [];
  for (const root of roots) {
    const dd = path.join(root, 'data');
    if (!isDir(dd)) continue;
    const r = path.resolve(dd);
    if (dataDirs.indexOf(r) < 0) dataDirs.push(r);
  }
  for (const dd of dataDirs) {
    const names = readdirSafe(dd)
      .filter(e => e.isFile() && /\.json$/i.test(e.name))
      .map(e => e.name)
      .sort();
    for (const name of names) {
      const abs = path.join(dd, name);
      if (!claim(abs)) continue;
      const buf = readFileSafe(abs, MAX_TEXT_FILE);
      if (!buf) continue;
      ctxMarkFile(ctx, dir, abs);
      let doc;
      try { doc = JSON.parse(stripBom(buf.toString('utf8'))); } catch (e) { continue; }
      const isMapData = /^Map\d+\.json$/i.test(name);
      const kind = /^Map/i.test(name) ? 'maps' : 'database';
      const visit = (s) => ctxAdd(ctx, s, kind, 'data');
      if (isMapData) harvestMapJson(doc, visit);
      else walkDataJson(doc, visit, 0);
    }
  }

  // --- js/plugins.js, js/plugins/*.js, js/*.js
  const scanJsFile = (abs, kind) => {
    if (!claim(abs)) return;
    const buf = readFileSafe(abs, MAX_TEXT_FILE);
    if (!buf) return;
    ctxMarkFile(ctx, dir, abs);
    scanJsLiterals(buf.toString('utf8'), (s) => ctxAdd(ctx, s, kind, 'script'));
  };
  for (const root of roots) {
    const jsDir = path.join(root, 'js');
    if (!isDir(jsDir)) continue;
    const pj = path.join(jsDir, 'plugins.js');
    if (isFile(pj) && claim(pj)) {
      const buf = readFileSafe(pj, MAX_TEXT_FILE);
      if (buf) {
        ctxMarkFile(ctx, dir, pj);
        scanJsLiterals(buf.toString('utf8'), (s) => ctxAdd(ctx, s, 'plugins', 'script'));
      }
    }
    const top = readdirSafe(jsDir)
      .filter(e => e.isFile() && /\.js$/i.test(e.name) && e.name.toLowerCase() !== 'plugins.js' && !/^ot_hook/i.test(e.name))
      .map(e => e.name)
      .sort();
    for (const name of top) scanJsFile(path.join(jsDir, name), 'scripts');
    const pd = path.join(jsDir, 'plugins');
    if (isDir(pd)) {
      const pl = readdirSafe(pd)
        .filter(e => e.isFile() && /\.js$/i.test(e.name) && !/^ot_hook/i.test(e.name))
        .map(e => e.name)
        .sort();
      for (const name of pl) scanJsFile(path.join(pd, name), 'plugins');
    }
  }
}

// ------------------------------------------------------------
// 6. RGSS (XP/VX/VX Ace)
// ------------------------------------------------------------
function readMarshalLen(buf, pos) {
  if (pos >= buf.length) return null;
  const b = buf[pos];
  if (b === 0) return { v: 0, pos: pos + 1 };
  if (b >= 1 && b <= 4) {
    if (pos + 1 + b > buf.length) return null;
    let v = 0;
    for (let i = 0; i < b; i++) v += buf[pos + 1 + i] * Math.pow(256, i);
    return { v: v, pos: pos + 1 + b };
  }
  if (b >= 5 && b <= 127) return { v: b - 5, pos: pos + 1 };
  return null;
}

function decodeMarshalBody(body) {
  if (!body || body.length < 2) return '';
  for (let i = 0; i < body.length; i++) if (body[i] === 0) return '';
  let s = '';
  let usedSjis = false;
  if (UTF8_STRICT) {
    try { s = UTF8_STRICT.decode(body); } catch (e) {
      if (!SJIS_DECODER) return '';
      try { s = SJIS_DECODER.decode(body); usedSjis = true; } catch (e2) { return ''; }
    }
  } else {
    s = body.toString('utf8');
    if (s.indexOf('\uFFFD') >= 0) {
      if (!SJIS_DECODER) return '';
      try { s = SJIS_DECODER.decode(body); usedSjis = true; } catch (e2) { return ''; }
    }
  }
  s = s.replace(/\r\n?/g, '\n').trim();
  if (!s) return '';
  if (usedSjis) {
    if (!isLikelyTextSjis(s)) return '';
    return s;
  }
  if (!isLikelyText(s)) return '';
  return s;
}

// Линейный скан строк Marshal: тег 0x22 '"' + длина (Marshal int) + байты.
// Не требует полного парсинга объектов (RGSS-классы 'o' и т.п.), поэтому
// ловит ВСЕ строки: БД, карты, события, System.
function harvestMarshalStrings(buf, visit) {
  if (!buf || buf.length < 3) return;
  const n = buf.length;
  for (let i = 0; i + 2 < n; i++) {
    if (buf[i] !== 0x22) continue;
    const r = readMarshalLen(buf, i + 1);
    if (!r) continue;
    if (r.v < 2 || r.v > 200000) continue;
    const start = r.pos;
    const end = start + r.v;
    if (end > n) continue;
    const s = decodeMarshalBody(buf.subarray(start, end));
    if (s) {
      visit(s);
      i = end - 1;
    }
  }
}

// Ruby-литералы из распакованного кода Scripts.* (UI-константы и реплики).
function scanRubyLiterals(src, visit) {
  const s = String(src || '');
  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (c === '#') {
      while (i < n && s[i] !== '\n') i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      let j = i + 1;
      let raw = '';
      let closed = false;
      while (j < n) {
        const ch = s[j];
        if (ch === '\\') {
          if (j + 1 < n) { raw += '\\' + s[j + 1]; j += 2; continue; }
          j++;
          continue;
        }
        if (ch === quote) { closed = true; j++; break; }
        if (ch === '\n') break;
        raw += ch;
        j++;
      }
      if (closed) {
        const val = decodeEscapes(raw, 'ruby');
        if (val) visit(val);
        i = j;
        continue;
      }
      i = j;
      continue;
    }
    i++;
  }
}

function harvestRgssScripts(buf, ctx) {
  let zlib = null;
  try { zlib = require('zlib'); } catch (e) { zlib = null; }
  if (!zlib) return false;
  let rgss = null;
  try { rgss = require('./rgssscripts'); } catch (e) { rgss = null; }
  if (!rgss || typeof rgss.decodeMarshal !== 'function') return false;
  let dec = null;
  try { dec = rgss.decodeMarshal(buf); } catch (e) { return false; }
  const root = dec && dec.root;
  if (!root || root.t !== 'arr') return false;
  for (const entry of root.a) {
    if (!entry || entry.t !== 'arr' || !Array.isArray(entry.a) || entry.a.length < 3) continue;
    const code = entry.a[2];
    if (!code || code.t !== 'str' || !code.b) continue;
    let src = '';
    try { src = zlib.inflateSync(code.b).toString('utf8'); } catch (e) { continue; }
    if (!src) continue;
    scanRubyLiterals(src, (s) => ctxAdd(ctx, s, 'scripts', 'script'));
  }
  return true;
}

function harvestRgss(engine, dir, ctx, opts) {
  const dataDir = findDirCI(dir, 'Data');
  if (!dataDir) return;
  const names = readdirSafe(dataDir)
    .filter(e => e.isFile() && /\.(?:rxdata|rvdata2?)$/i.test(e.name))
    .map(e => e.name)
    .sort();
  for (const name of names) {
    const abs = path.join(dataDir, name);
    const buf = readFileSafe(abs, MAX_BINARY_FILE);
    if (!buf) continue;
    ctxMarkFile(ctx, dir, abs);
    const isMap = /^Map/i.test(name);
    const isScripts = /^Scripts\./i.test(name);
    const kind = isMap ? 'maps' : (isScripts ? 'scripts' : 'database');
    if (isScripts) {
      const decoded = harvestRgssScripts(buf, ctx);
      if (decoded) continue;
    }
    harvestMarshalStrings(buf, (s) => ctxAdd(ctx, s, kind, 'data'));
  }
}

// ------------------------------------------------------------
// 7. Ren'Py
// ------------------------------------------------------------
function rpyContextForLine(line, fileBase) {
  const t = String(line || '').trim();
  const fb = String(fileBase || '').toLowerCase();
  if (/(?:options|gui|screens|strings)\.rpy$/.test(fb)) return 'ui';
  if (/^(?:text|textbutton|label|menu|prompt|strings|old|new)\b/.test(t)) return 'ui';
  if (/^["'].*["']\s*(?:if\s+.+)?:\s*$/.test(t)) return 'ui'; // пункт menu
  if (/\b(?:textbutton|text|label|tooltip)\b/.test(t) && /\b(?:screen|style|transform|define|default|init|vbox|hbox|frame|window|grid|box)\b/.test(t)) return 'ui';
  if (/\b(?:config|gui|save_name)\s*\./.test(t) || /_\(/.test(t)) return 'ui';
  if (/^(?:define|default)\b/.test(t)) return 'ui';
  return 'prose';
}

function scanRpyLiterals(src, fileBase, visit) {
  const s = String(src || '');
  const n = s.length;
  let i = 0;
  let lineStart = 0;
  while (i < n) {
    const c = s[i];
    if (c === '\n') { lineStart = i + 1; i++; continue; }
    if (c === '#') {
      while (i < n && s[i] !== '\n') i++;
      continue;
    }
    if (c === '"' || c === "'") {
      let lineEnd = s.indexOf('\n', i);
      if (lineEnd < 0) lineEnd = n;
      const lineText = s.slice(lineStart, lineEnd);
      const ctxName = rpyContextForLine(lineText, fileBase);
      const isTriple = s[i + 1] === c && s[i + 2] === c;
      if (isTriple) {
        const close = c + c + c;
        let j = i + 3;
        let raw = '';
        let found = -1;
        while (j < n) {
          if (s[j] === '\\' && j + 1 < n) { raw += s[j] + s[j + 1]; j += 2; continue; }
          if (s.startsWith(close, j)) { found = j; break; }
          raw += s[j];
          j++;
        }
        if (found >= 0) {
          const val = decodeEscapes(raw, 'rpy');
          if (val && val.trim()) visit(val, 'prose');
          i = found + 3;
          const nl = s.lastIndexOf('\n', i - 1);
          if (nl >= 0) lineStart = nl + 1;
          continue;
        }
        break;
      }
      let j = i + 1;
      let raw = '';
      let closed = false;
      while (j < n) {
        const ch = s[j];
        if (ch === '\\') {
          if (j + 1 < n) { raw += '\\' + s[j + 1]; j += 2; continue; }
          j++;
          continue;
        }
        if (ch === c) { closed = true; j++; break; }
        if (ch === '\n') break;
        raw += ch;
        j++;
      }
      if (closed) {
        const val = decodeEscapes(raw, 'rpy');
        if (val) visit(val, ctxName);
        i = j;
        continue;
      }
      i = j;
      continue;
    }
    i++;
  }
}

function harvestRenpy(engine, dir, ctx, opts) {
  const gameSub = path.join(dir, 'game');
  const root = isDir(gameSub) ? gameSub : dir;
  const files = walkFiles(root, {
    ext: /\.(?:rpy|rpyc)$/i,
    maxDepth: 14,
    maxFiles: 6000,
    maxEntries: 150000,
    skipDirs: DEFAULT_SKIP_DIRS
  });
  const rpyFiles = [];
  const rpycFiles = [];
  for (const f of files) {
    const base = path.basename(f);
    if (/^ot_hook/i.test(base)) continue;
    if (/\.rpy$/i.test(base)) rpyFiles.push(f);
    else if (/\.rpyc$/i.test(base)) rpycFiles.push(f);
  }
  for (const f of rpyFiles) {
    const buf = readFileSafe(f, MAX_TEXT_FILE);
    if (!buf) continue;
    ctxMarkFile(ctx, dir, f);
    const text = readTextAuto(buf);
    const fileBase = path.basename(f);
    scanRpyLiterals(text, fileBase, (s, c) => ctxAdd(ctx, s, 'rpy', c === 'ui' ? 'ui' : 'prose'));
  }
  let rpa0 = null;
  try { rpa0 = require('./rpa'); } catch (e) { rpa0 = null; }
  if (rpa0 && typeof rpa0.rpycStrings === 'function') {
    for (const f of rpycFiles) {
      const buf = readFileSafe(f, MAX_BINARY_FILE);
      if (!buf) continue;
      ctxMarkFile(ctx, dir, f);
      let strs = [];
      try { strs = rpa0.rpycStrings(buf) || []; } catch (e) { strs = []; }
      for (const s of strs) {
        if (typeof s === 'string') ctxAdd(ctx, s, 'rpyc', 'script');
      }
    }
  }
  // Архивы .rpa (game/*.rpa и рядом с exe) — через rpaDialogueStrings.
  if (rpa0 && typeof rpa0.rpaDialogueStrings === 'function') {
    const rpaFiles = [];
    for (const d of [path.join(dir, 'game'), dir]) {
      if (!isDir(d)) continue;
      for (const e of readdirSafe(d)) {
        if (e.isFile() && /\.rpa$/i.test(e.name)) {
          const p = path.resolve(path.join(d, e.name));
          if (rpaFiles.indexOf(p) < 0) rpaFiles.push(p);
        }
      }
    }
    if (rpaFiles.length) {
      for (const f of rpaFiles) ctxMarkFile(ctx, dir, f);
      const cap = 20000;
      for (const mode of ['cjk', 'en']) {
        let strs = [];
        try { strs = rpa0.rpaDialogueStrings(dir, cap, mode) || []; } catch (e) { strs = []; }
        for (const s of strs) if (typeof s === 'string') ctxAdd(ctx, s, 'rpa', 'ui');
      }
    }
  }
}

// ------------------------------------------------------------
// 8. NW.js
// ------------------------------------------------------------
function harvestNw(engine, dir, ctx, opts) {
  const skip = new Set(DEFAULT_SKIP_DIRS);
  skip.add('node_modules');
  const files = walkFiles(dir, {
    ext: /\.(?:html?|js|json)$/i,
    maxDepth: 9,
    maxFiles: 8000,
    maxEntries: 150000,
    skipDirs: skip
  });
  for (const f of files) {
    const base = path.basename(f).toLowerCase();
    if (/^ot_hook/i.test(base)) continue;
    if (/\.html?$/i.test(f)) {
      const buf = readFileSafe(f, MAX_TEXT_FILE);
      if (!buf) continue;
      ctxMarkFile(ctx, dir, f);
      scanHtml(buf.toString('utf8'), (s) => ctxAdd(ctx, s, 'html', 'ui'));
    } else if (/\.js$/i.test(f)) {
      const buf = readFileSafe(f, MAX_TEXT_FILE);
      if (!buf) continue;
      ctxMarkFile(ctx, dir, f);
      scanJsLiterals(buf.toString('utf8'), (s) => ctxAdd(ctx, s, 'js', 'script'));
    }
  }
  // lang/locale/i18n JSON
  const jsonFiles = files.filter(f => /\.json$/i.test(f));
  for (const f of jsonFiles) {
    const base = path.basename(f);
    if (/^(?:package|package-lock|tsconfig|jsconfig)\.json$/i.test(base)) continue;
    const rel = toRel(dir, f).toLowerCase();
    const isLocale = /(?:^|\/)(?:lang|langs|locale|locales|i18n|translations?|languages?|l10n)(?:\/|$)/.test(rel) ||
      /(?:lang|locale|i18n|strings?|translation)/i.test(base);
    if (!isLocale) continue;
    const buf = readFileSafe(f, MAX_TEXT_FILE);
    if (!buf) continue;
    ctxMarkFile(ctx, dir, f);
    let doc;
    try { doc = JSON.parse(stripBom(buf.toString('utf8'))); } catch (e) { continue; }
    walkPlainJson(doc, (s) => ctxAdd(ctx, s, 'data', 'data'), 0);
  }
}
// ------------------------------------------------------------
// 9. KiriKiri (KAG3/TJS)
// ------------------------------------------------------------
const KAG_TAG_RE = /\[\/?(?:link|button|ruby|emb|img|image|graph|bg|se|bgm|voice|chara|position|locate|wait|hold|release|autowait|hidemes|showmes|clear|n|p|r|l|s|f|i|b|u|cm|er|tb|ptext|end|jump|call|return|notify|config|record|save|load|trip|quip|mouse|key|font|size|color|shadow|outline|reset|deal|pet|sleep|flash|quake|trans|store|move|fade|ct|btn|g|g2|cm2|ch|layer|page|message|msgoff|msgon|macro|erasemacro|next|break|start|stop|title|system|exit|close|show|hide|hideall|clearsysvar|setsysvar|eval|anim|music|sound|select|text|name|storage|target|to)(?:\s+[^\]]*)?\]/g;

function scanKag(text, visitText, visitAttr) {
  const lines = String(text || '').split(/\r?\n/);
  let pendingSelect = false;
  for (let li = 0; li < lines.length; li++) {
    const rawLine = lines[li];
    const t = rawLine.trim();
    if (!t) continue;
    if (/^(?:;|\/\/)/.test(t)) continue;
    if (t[0] === '@') {
      pendingSelect = /^@select\b/i.test(t);
      // Атрибуты команды: name="...", text="...", caption="..." и т.п.
      const re = /([A-Za-z_][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
      let m;
      while ((m = re.exec(t)) !== null) {
        const val = decodeEscapes(m[2] !== undefined ? m[2] : m[3], 'kag');
        if (val && val.trim() && !/^&/.test(val.trim())) visitAttr(val);
      }
      continue;
    }
    if (t[0] === '*') { pendingSelect = false; continue; }
    let line = t;
    if (pendingSelect) {
      const m = /^(.*?)\s*,\s*(?:\*[\w.$-]+|[A-Za-z_][\w.$-]*|\d+)\s*$/.exec(line);
      if (m) {
        line = m[1];
      } else {
        pendingSelect = false;
      }
    }
    line = line.replace(KAG_TAG_RE, '');
    line = decodeHtmlEntities(line);
    line = line.replace(/\s+/g, ' ').trim();
    if (line) visitText(line);
  }
}

function harvestKrkr(engine, dir, ctx, opts) {
  const files = walkFiles(dir, {
    ext: /\.(?:ks|tjs|csv|txt)$/i,
    maxDepth: 10,
    maxFiles: 6000,
    maxEntries: 150000,
    skipDirs: DEFAULT_SKIP_DIRS
  });
  for (const f of files) {
    const base = path.basename(f).toLowerCase();
    if (/\.txt$/i.test(base) && /^(?:readme|license|licence|changelog|history|copying|notice|third)/i.test(base)) continue;
    const buf = readFileSafe(f, MAX_TEXT_FILE);
    if (!buf) continue;
    ctxMarkFile(ctx, dir, f);
    if (/\.ks$/i.test(base)) {
      scanKag(readTextAuto(buf),
        (s) => ctxAdd(ctx, s, 'ks', 'prose'),
        (s) => ctxAdd(ctx, s, 'ks', 'ui'));
    } else if (/\.tjs$/i.test(base)) {
      scanJsLiterals(readTextAuto(buf), (s) => ctxAdd(ctx, s, 'scripts', 'script'));
    } else if (/\.csv$/i.test(base)) {
      collectCsv(readTextAuto(buf), (s) => ctxAdd(ctx, s, 'data', 'data'));
    } else if (/\.txt$/i.test(base)) {
      collectPlainLines(readTextAuto(buf), (s) => ctxAdd(ctx, s, 'data', 'data'));
    }
  }
}

// ------------------------------------------------------------
// 10. Wolf RPG
// ------------------------------------------------------------
function findDirCI(root, name) {
  const want = String(name).toLowerCase();
  const direct = path.join(root, name);
  if (isDir(direct)) return direct;
  for (const e of readdirSafe(root)) {
    if (e.isDirectory() && e.name.toLowerCase() === want) return path.join(root, e.name);
  }
  return null;
}

function scanWolfRecordsOwn(buf) {
  const out = [];
  let off = 0;
  while (off + 4 <= buf.length) {
    const len = buf.readUInt32LE(off);
    if (len >= 2 && len <= 8192 && off + 4 + len <= buf.length) {
      let body = buf.subarray(off + 4, off + 4 + len);
      if (body.length && body[body.length - 1] === 0) body = body.subarray(0, body.length - 1);
      if (body.length) {
        const text = decodeBytesAuto(body);
        if (text && !text.includes('\uFFFD') && !text.includes('\u0000')) {
          const t = text.replace(/\r\n?/g, '\n').trim();
          if (isLikelyText(t)) {
            out.push(t);
            off += 4 + len;
            continue;
          }
        }
      }
    }
    off++;
  }
  return out;
}

function looksLikePlainBuffer(txt) {
  const s = String(txt || '');
  if (!s || s.length < 2) return false;
  if (s.indexOf('\u0000') >= 0) return false;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/.test(s)) return false;
  let printable = 0, total = 0;
  for (const ch of s) {
    if (/\s/.test(ch)) continue;
    total++;
    if (/[\p{L}\p{N}\p{P}\p{S}]/u.test(ch)) printable++;
  }
  if (!total) return false;
  return printable / total >= 0.85 && /[\p{L}]/u.test(s);
}

function harvestWolf(engine, dir, ctx, opts) {
  const dataDir = findDirCI(dir, 'Data');
  if (!dataDir) return;
  let wolf = null;
  try { wolf = require('./wolf'); } catch (e) { wolf = null; }
  const names = readdirSafe(dataDir)
    .filter(e => e.isFile() && /\.dat$/i.test(e.name))
    .map(e => e.name)
    .sort();
  for (const name of names) {
    const abs = path.join(dataDir, name);
    const buf = readFileSafe(abs, MAX_BINARY_FILE);
    if (!buf) continue;
    ctxMarkFile(ctx, dir, abs);
    let texts = [];
    if (wolf && typeof wolf.wolfScanTextRecords === 'function') {
      try {
        const recs = wolf.wolfScanTextRecords(buf) || [];
        for (const r of recs) if (r && typeof r.text === 'string' && r.text.trim()) texts.push(r.text);
      } catch (e) { texts = []; }
    }
    if (!texts.length) texts = scanWolfRecordsOwn(buf);
    if (!texts.length) {
      const txt = readTextAuto(buf);
      if (looksLikePlainBuffer(txt)) {
        for (const line of txt.split(/\r?\n/)) {
          const t = line.trim();
          if (t) texts.push(t);
        }
      }
    }
    for (const t of texts) ctxAdd(ctx, t, 'data', 'data');
  }
}

// ------------------------------------------------------------
// 11. Godot
// ------------------------------------------------------------
function harvestGodotPck(dir, ctx) {
  let godot = null;
  let gt = null;
  try { godot = require('./godot'); } catch (e) { godot = null; }
  try { gt = require('./godottext'); } catch (e) { gt = null; }
  if (!godot || typeof godot.openPck !== 'function' || !gt || typeof gt.extractCandidates !== 'function') return;
  let pcks = [];
  try {
    pcks = fs.readdirSync(dir).filter(f => /\.pck$/i.test(f)).sort();
  } catch (e) { return; }
  for (const name of pcks.slice(0, 6)) {
    const abs = path.join(dir, name);
    let pk = null;
    try { pk = godot.openPck(abs); } catch (e) { continue; }
    ctxMarkFile(ctx, dir, abs);
    let names = [];
    try { names = pk.names() || []; } catch (e) { names = []; }
    const KEXT = /\.(?:po|translation|tscn|tres|gd|gdc|scn|res|csv|json)$/i;
    // Сначала ресурсы самой игры (не addons), потом addons — если хватит лимита.
    const cand = names.filter(n => KEXT.test(n))
      .sort((a, b) => {
        const aa = /(^|\/)addons\//i.test(a) ? 1 : 0;
        const bb = /(^|\/)addons\//i.test(b) ? 1 : 0;
        if (aa !== bb) return aa - bb;
        return a < b ? -1 : a > b ? 1 : 0;
      });
    let scanned = 0;
    let bytes = 0;
    const addItems = (info) => {
      if (!info || !Array.isArray(info.items)) return;
      for (const it of info.items) {
        if (it && typeof it.text === 'string') ctxAdd(ctx, it.text, 'pck', 'ui');
      }
    };
    for (const n of cand) {
      if (scanned >= 300 || bytes > 96 * 1024 * 1024) break;
      let raw = null;
      try { raw = pk.read(n); } catch (e) { continue; }
      if (!raw || !raw.length) continue;
      scanned++;
      bytes += raw.length;
      const ext = path.extname(n).toLowerCase();
      try {
        if (ext === '.po') addItems(gt.extractCandidates('po', raw));
        else if (ext === '.translation') addItems(gt.extractCandidates('translation', raw));
        else if (ext === '.tscn' || ext === '.tres') addItems(gt.extractCandidates('tscn', raw));
        else if (ext === '.gd') addItems(gt.extractCandidates('gd', raw));
        else if (ext === '.gdc') addItems(gt.extractCandidates('gdc', raw));
        else if (ext === '.scn' || ext === '.res') addItems(gt.extractCandidates('scn', raw));
        else if (ext === '.csv') collectCsv(readTextAuto(raw), (s) => ctxAdd(ctx, s, 'pck', 'data'));
        else if (ext === '.json') {
          try { walkPlainJson(JSON.parse(stripBom(readTextAuto(raw))), (s) => ctxAdd(ctx, s, 'pck', 'data'), 0); } catch (e) { /* битый json */ }
        }
      } catch (e) { /* битый/неподдерживаемый ресурс пака — пропускаем */ }
    }
  }
}

function harvestGodot(engine, dir, ctx, opts) {
  let gt = null;
  try { gt = require('./godottext'); } catch (e) { gt = null; }
  const skip = new Set(DEFAULT_SKIP_DIRS);
  skip.add('.godot');
  const files = walkFiles(dir, {
    ext: /\.(?:csv|json|translation|tres|tscn|po)$/i,
    maxDepth: 10,
    maxFiles: 6000,
    maxEntries: 150000,
    skipDirs: skip
  });
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    const buf = readFileSafe(f, ext === '.translation' ? MAX_BINARY_FILE : MAX_TEXT_FILE);
    if (!buf) continue;
    ctxMarkFile(ctx, dir, f);
    try {
      if (ext === '.json') {
        let doc;
        try { doc = JSON.parse(stripBom(readTextAuto(buf))); } catch (e) { continue; }
        walkPlainJson(doc, (s) => ctxAdd(ctx, s, 'data', 'data'), 0);
      } else if (ext === '.csv') {
        collectCsv(readTextAuto(buf), (s) => ctxAdd(ctx, s, 'data', 'data'));
      } else if (ext === '.po') {
        if (gt && typeof gt.extractCandidates === 'function') {
          try {
            const info = gt.extractCandidates('po', buf);
            if (info && Array.isArray(info.items)) {
              for (const it of info.items) if (it && typeof it.text === 'string') ctxAdd(ctx, it.text, 'data', 'ui');
              continue;
            }
          } catch (e) { /* fallback */ }
        }
        collectPoFallback(readTextAuto(buf), (s) => ctxAdd(ctx, s, 'data', 'ui'));
      } else if (ext === '.translation') {
        if (gt && typeof gt.extractCandidates === 'function') {
          try {
            const info = gt.extractCandidates('translation', buf);
            if (info && Array.isArray(info.items)) {
              for (const it of info.items) if (it && typeof it.text === 'string') ctxAdd(ctx, it.text, 'data', 'ui');
            }
          } catch (e) { /* битый translation */ }
        }
      } else if (ext === '.tscn' || ext === '.tres') {
        scanTscnText(readTextAuto(buf), (s) => ctxAdd(ctx, s, 'data', 'ui'));
      }
    } catch (e) { /* один битый файл не валит сбор */ }
  }
  harvestGodotPck(dir, ctx);
}

// ------------------------------------------------------------
// 12. Unity / Unreal / other — best-effort текстовые ассеты
// ------------------------------------------------------------
function processGenericTextAsset(buf, ext, ctx, kind) {
  const k = kind || 'data';
  if (ext === '.json') {
    let doc;
    try { doc = JSON.parse(stripBom(readTextAuto(buf))); } catch (e) { return; }
    walkPlainJson(doc, (s) => ctxAdd(ctx, s, k, 'data'), 0);
    return;
  }
  if (ext === '.csv' || ext === '.tsv') {
    collectCsv(readTextAuto(buf), (s) => ctxAdd(ctx, s, k, 'data'), ext === '.tsv' ? '\t' : null);
    return;
  }
  if (ext === '.txt') {
    collectPlainLines(readTextAuto(buf), (s) => ctxAdd(ctx, s, k, 'data'));
    return;
  }
  if (ext === '.xml' || ext === '.resx' || ext === '.strings') {
    scanXmlText(readTextAuto(buf), (s) => ctxAdd(ctx, s, k, 'data'));
    return;
  }
  if (ext === '.po') {
    collectPoFallback(readTextAuto(buf), (s) => ctxAdd(ctx, s, k, 'ui'));
    return;
  }
  if (ext === '.locres') {
    let ueloc = null;
    try { ueloc = require('./uelocres'); } catch (e) { ueloc = null; }
    if (!ueloc || typeof ueloc.parseLocres !== 'function') return;
    try {
      const doc = ueloc.parseLocres(buf);
      const namespaces = (doc && Array.isArray(doc.namespaces)) ? doc.namespaces : [];
      for (const ns of namespaces) {
        const keys = (ns && Array.isArray(ns.keys)) ? ns.keys : [];
        for (const key of keys) {
          if (key && typeof key.value === 'string') ctxAdd(ctx, key.value, k, 'ui');
        }
      }
    } catch (e) { /* битый locres */ }
  }
}

function harvestGenericAssets(engine, dir, ctx, opts) {
  const skip = new Set(DEFAULT_SKIP_DIRS);
  for (const d of ['Managed', 'MonoBleedingEdge', 'il2cpp_data', 'IL2CPP', 'Plugins', 'obj', 'Library', 'Temp', 'Logs', 'Build']) skip.add(d);
  const cand = [];
  const add = (p) => { if (isDir(p)) cand.push(path.resolve(p)); };
  if (engine === 'unity_mono' || engine === 'unity_il2cpp') {
    for (const e of readdirSafe(dir)) {
      if (e.isDirectory() && /_Data$/i.test(e.name)) add(path.join(dir, e.name));
    }
    for (const n of ['StreamingAssets', 'Resources', 'Data', 'Localization', 'Localizations', 'locales', 'lang', 'langs', 'languages', 'i18n']) {
      add(path.join(dir, n));
    }
  } else if (engine === 'ue') {
    for (const n of ['Content/Localization', 'Content/Localization', 'Content/Data', 'Content/Text', 'Content', 'Data', 'StreamingAssets', 'Resources', 'Localization', 'Localizations', 'locales', 'lang', 'languages', 'i18n']) {
      add(path.join(dir, n));
    }
  } else {
    add(dir);
  }
  // Убираем вложенные корни, если уже выбран родитель.
  const uniq = [];
  for (const p of cand) if (uniq.indexOf(p) < 0) uniq.push(p);
  uniq.sort((a, b) => a.length - b.length);
  const roots = [];
  for (const p of uniq) {
    if (roots.some(r => p === r || p.startsWith(r + path.sep))) continue;
    roots.push(p);
  }
  if (!roots.length) return;
  const files = [];
  const seen = new Set();
  for (const root of roots) {
    const list = walkFiles(root, {
      ext: /\.(?:json|csv|tsv|txt|xml|locres|strings|resx|po)$/i,
      maxDepth: 9,
      maxFiles: 4000,
      maxEntries: 100000,
      skipDirs: skip
    });
    for (const f of list) {
      const abs = path.resolve(f);
      if (seen.has(abs)) continue;
      seen.add(abs);
      files.push(abs);
    }
  }
  files.sort();
  for (const f of files) {
    const base = path.basename(f).toLowerCase();
    if (/\.txt$/i.test(base) && /^(?:readme|license|licence|changelog|history|copying|notice|third)/i.test(base)) continue;
    const buf = readFileSafe(f, MAX_TEXT_FILE);
    if (!buf) continue;
    ctxMarkFile(ctx, dir, f);
    try {
      processGenericTextAsset(buf, path.extname(f).toLowerCase(), ctx, 'data');
    } catch (e) { /* один файл не валит сбор */ }
  }
}

// ------------------------------------------------------------
// 13. Диспетчер и публичные функции
// ------------------------------------------------------------
const HANDLERS = {
  mv: harvestMvMz,
  mz: harvestMvMz,
  rgss: harvestRgss,
  renpy: harvestRenpy,
  nw: harvestNw,
  krkr: harvestKrkr,
  wolf: harvestWolf,
  godot: harvestGodot,
  unity_mono: harvestGenericAssets,
  unity_il2cpp: harvestGenericAssets,
  ue: harvestGenericAssets,
  other: harvestGenericAssets
};

function normalizeEngine(engine) {
  const raw = String(engine == null ? '' : engine).trim().toLowerCase();
  if (!raw || raw === 'auto') return '';
  if (Object.prototype.hasOwnProperty.call(ENGINE_ALIASES, raw)) return ENGINE_ALIASES[raw];
  if (raw.indexOf('unity') >= 0) return raw.indexOf('il2cpp') >= 0 ? 'unity_il2cpp' : 'unity_mono';
  if (raw.indexOf('unreal') >= 0 || /^ue[45]?$/.test(raw)) return 'ue';
  if (raw.indexOf('renpy') >= 0) return 'renpy';
  return 'other';
}

function failResult(engine, message) {
  return {
    ok: false,
    engine: engine || '',
    error: String(message || 'ошибка сбора текста'),
    strings: [],
    stats: { files: 0, raw: 0, kept: 0, dropped: 0, byKind: {}, mode: '' },
    sources: []
  };
}

function harvestCore(engine, dir, opts) {
  const o = opts || {};
  const maxStrings = clampMaxStrings(o.maxStrings);
  const maxLen = clampMaxLen(o.maxLen);
  const ctx = createContext();
  ctx.maxLen = maxLen;
  const handler = HANDLERS[engine] || harvestGenericAssets;
  handler(engine, dir, ctx, o);

  const cjkEntries = [];
  const enEntries = [];
  for (const e of ctx.entries) {
    if (isGoodString(e.text, 'cjk', e.broad, maxLen)) cjkEntries.push(e);
    else if (isGoodString(e.text, 'en', e.broad, maxLen)) enEntries.push(e);
  }
  let mode = 'en';
  let selected = enEntries;
  if (cjkEntries.length >= 5) {
    mode = 'cjk';
    selected = cjkEntries;
  }
  const strings = [];
  const byKind = {};
  const seen = new Set();
  for (const e of selected) {
    if (strings.length >= maxStrings) break;
    const s = normalizeOne(e.text);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    strings.push(s);
    byKind[e.kind] = (byKind[e.kind] || 0) + 1;
  }
  const stats = {
    files: ctx.files,
    raw: ctx.raw,
    kept: strings.length,
    dropped: Math.max(0, ctx.raw - strings.length),
    byKind: byKind,
    mode: mode
  };
  return { ok: true, engine: engine, strings: strings, stats: stats, sources: ctx.sources.slice() };
}

// harvestTextForEngine(engine, gameDir, opts)
function harvestTextForEngine(engine, gameDir, opts) {
  let eng = normalizeEngine(engine) || normalizeEngine((opts || {}).engine);
  try {
    if (typeof gameDir !== 'string' || !gameDir.trim()) return failResult(eng, 'не указан путь к игре');
    const resolved = path.resolve(gameDir.trim());
    const st = statSafe(resolved);
    if (!st) return failResult(eng, 'путь не найден: ' + resolved);
    let dir = resolved;
    if (st.isFile()) dir = path.dirname(resolved);
    else if (!st.isDirectory()) return failResult(eng, 'путь не является каталогом: ' + resolved);
    if (!eng) {
      try {
        const engineLib = require('./engine');
        const info = engineLib.detectEngineInfo(dir);
        eng = normalizeEngine(info && info.engine) || 'other';
      } catch (e) { eng = 'other'; }
    }
    return harvestCore(eng, dir, opts || {});
  } catch (e) {
    return failResult(eng || 'other', String(e && e.message || e));
  }
}

// harvestText(gameExe, opts)
function harvestText(gameExe, opts) {
  let eng = '';
  try {
    const o = opts || {};
    if (typeof gameExe !== 'string' || !gameExe.trim()) return failResult('', 'не указан путь к игре');
    const resolved = path.resolve(gameExe.trim());
    const st = statSafe(resolved);
    if (!st) return failResult('', 'путь не найден: ' + resolved);
    let dir = resolved;
    if (st.isFile()) dir = path.dirname(resolved);
    else if (!st.isDirectory()) return failResult('', 'путь не является файлом или каталогом: ' + resolved);
    const override = normalizeEngine(o.engine);
    if (override) {
      eng = override;
    } else {
      try {
        const engineLib = require('./engine');
        const info = engineLib.detectEngineInfo(resolved);
        eng = normalizeEngine(info && info.engine) || 'other';
      } catch (e) { eng = 'other'; }
    }
    return harvestCore(eng || 'other', dir, o);
  } catch (e) {
    return failResult(eng || 'other', String(e && e.message || e));
  }
}

module.exports = { harvestText, harvestTextForEngine, filterStrings, normalizeStrings };
