'use strict';
// ============================================================
// OpenTranslator 0.91 (B1-VX) — совместимость Ruby 1.8-скриптов
// RGSS2 (VX) с Ruby 3.1 в mkxp-z.
//
// Data/Scripts.rvdata — Marshal 4.8 массив записей [id, name, zlib(код)].
// В Ruby 1.8 была допустима грамматика `Foo.new (a, b)` / `def f (a, b)`,
// в Ruby 3.1 это SyntaxError. Модуль читает Marshal, распаковывает zlib-код
// каждой записи, убирает пробел между именем метода и `(` (вне строк и
// комментариев, не для управляющих ключевых слов) и пишет копию
// Data/Scripts.ot.rvdata; оригинальный файл не изменяется.
// Формат Marshal поддерживает только нужное подмножество: header, Array,
// Fixnum, String, Symbol, nil/true/false, ivar-обёртка.
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function fail(msg) { const e = new Error('rgssscripts: ' + msg); e.code = 'rgssscripts'; return e; }

function readInt(buf, pos) {
  if (pos >= buf.length) throw fail('EOF int');
  const b = buf[pos];
  if (b === 0) return { v: 0, pos: pos + 1 };
  if (b >= 1 && b <= 4) {
    if (pos + 1 + b > buf.length) throw fail('EOF long');
    let v = 0;
    for (let i = 0; i < b; i++) v += buf[pos + 1 + i] * Math.pow(256, i);
    return { v: v, pos: pos + 1 + b };
  }
  if (b >= 5 && b <= 127) return { v: b - 5, pos: pos + 1 };
  // отрицательные: 0x80..0xff (кроме маркеров) — Ruby Marshal: value = b - 256?
  if (b >= 128 && b <= 255) {
    // 0xff..0x80: отрицательные fixnum: -1 = 0xff, -123 = 0x85?
    return { v: b - 256, pos: pos + 1 };
  }
  throw fail('bad int byte 0x' + b.toString(16));
}

function writeInt(v) {
  if (v === 0) return Buffer.from([0]);
  if (v > 0 && v <= 122) return Buffer.from([v + 5]);
  if (v > 122) {
    const bytes = [];
    let x = v;
    while (x > 0) { bytes.push(x & 0xff); x = Math.floor(x / 256); }
    if (bytes.length > 4) throw fail('int too big');
    return Buffer.from([bytes.length].concat(bytes));
  }
  // отрицательные (в скриптах почти не встречаются, кроме -1)
  if (v >= -123) return Buffer.from([256 + v]);
  throw fail('negative int unsupported');
}

function readObj(buf, pos, syms) {
  if (pos >= buf.length) throw fail('EOF obj');
  const t = String.fromCharCode(buf[pos]);
  pos++;
  switch (t) {
    case '0': return { o: { t: 'nil' }, pos: pos };
    case 'T': return { o: { t: 'bool', v: true }, pos: pos };
    case 'F': return { o: { t: 'bool', v: false }, pos: pos };
    case 'n': return { o: { t: 'nil' }, pos: pos };
    case 'i': { const r = readInt(buf, pos); return { o: { t: 'int', v: r.v }, pos: r.pos }; }
    case '"': {
      const r = readInt(buf, pos); pos = r.pos;
      if (r.v < 0 || pos + r.v > buf.length) throw fail('bad string len');
      const b = buf.slice(pos, pos + r.v);
      return { o: { t: 'str', b: Buffer.from(b) }, pos: pos + r.v };
    }
    case ':': {
      const r = readInt(buf, pos); pos = r.pos;
      const name = buf.slice(pos, pos + r.v).toString('latin1');
      syms.push(name);
      return { o: { t: 'sym', s: name }, pos: pos + r.v };
    }
    case ';': {
      const r = readInt(buf, pos); pos = r.pos;
      return { o: { t: 'sym', s: syms[r.v] !== undefined ? syms[r.v] : ('sym' + r.v) }, pos: r.pos };
    }
    case '[': {
      const r = readInt(buf, pos); pos = r.pos;
      const arr = [];
      for (let i = 0; i < r.v; i++) {
        const el = readObj(buf, pos, syms);
        arr.push(el.o); pos = el.pos;
      }
      return { o: { t: 'arr', a: arr }, pos: pos };
    }
    case 'I': {
      const inner = readObj(buf, pos, syms); pos = inner.pos;
      const n = readInt(buf, pos); pos = n.pos;
      const iv = [];
      for (let i = 0; i < n.v; i++) {
        const k = readObj(buf, pos, syms); pos = k.pos;
        const v = readObj(buf, pos, syms); pos = v.pos;
        iv.push([k.o, v.o]);
      }
      return { o: { t: 'ivar', inner: inner.o, iv: iv }, pos: pos };
    }
    default:
      throw fail('unsupported Marshal type "' + t + '" at ' + (pos - 1));
  }
}

function encodeObj(o, syms) {
  switch (o.t) {
    case 'nil': return Buffer.from([0x30]);
    case 'bool': return Buffer.from([o.v ? 0x54 : 0x46]);
    case 'int': return Buffer.concat([Buffer.from([0x69]), writeInt(o.v)]);
    case 'str': return Buffer.concat([Buffer.from([0x22]), writeInt(o.b.length), o.b]);
    case 'sym': {
      let idx = syms.indexOf(o.s);
      if (idx < 0) { syms.push(o.s); idx = syms.length - 1; return Buffer.concat([Buffer.from([0x3a]), writeInt(o.s.length), Buffer.from(o.s, 'latin1')]); }
      return Buffer.concat([Buffer.from([0x3b]), writeInt(idx)]);
    }
    case 'arr': {
      const parts = [Buffer.from([0x5b]), writeInt(o.a.length)];
      for (const el of o.a) parts.push(encodeObj(el, syms));
      return Buffer.concat(parts);
    }
    case 'ivar': {
      const parts = [Buffer.from([0x49]), encodeObj(o.inner, syms), writeInt(o.iv.length)];
      for (const [k, v] of o.iv) parts.push(encodeObj(k, syms), encodeObj(v, syms));
      return Buffer.concat(parts);
    }
    default: throw fail('encode unsupported ' + o.t);
  }
}

function decodeMarshal(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 2 || buf[0] !== 4 || buf[1] !== 8) throw fail('не Marshal 4.8');
  const syms = [];
  const r = readObj(buf, 2, syms);
  return { root: r.o, syms: syms, tail: buf.slice(r.pos) };
}

function encodeMarshal(root) {
  const syms = [];
  const body = encodeObj(root, syms);
  return Buffer.concat([Buffer.from([4, 8]), body]);
}

// 0.91 (B1-VX): в Ruby 1.8 пробел перед '(' у вызова метода был допустим
// (`rand (2*n).floor`, `Rect.new (0,0,0,0)`, `def f (a,b)`), в Ruby 3.1 —
// SyntaxError. Убираем пробел между именем метода и '(' вне строк/комментариев/
// regex-литералов; управляющие ключевые слова (if/while/return/...) не трогаем.
const SKIP_KEYWORDS = new Set(['if', 'unless', 'while', 'until', 'elsif', 'else', 'then', 'case', 'when', 'do', 'begin', 'rescue', 'ensure', 'class', 'module', 'for', 'in', 'not', 'and', 'or', 'defined?', 'alias', 'undef', 'return']);

function fixLegacyRubyCalls(src) {
  let changed = 0;
  const lines = String(src).split('\n');
  const outLines = [];
  for (let li = 0; li < lines.length; li++) {
    let line = lines[li];
    // Ruby 1.8-совместимость классов: в теле класса `self.class.constants`
    // давало не те константы (Class вместо Game_ATS) — game-скрипты вроде
    // Advanced Text System перебирают так свои константы; заменяем на
    // `constants` (в теле класса self == сам класс).
    if (/\bfor\s+[A-Za-z_][A-Za-z0-9_]*\s+in\s+self\.class\.constants\b/.test(line)) {
      const next = line.replace(/(\bfor\s+[A-Za-z_][A-Za-z0-9_]*\s+in\s+)self\.class\.constants\b/, '$1constants');
      if (next !== line) { line = next; changed++; }
    }
    // Строки с eval("...код...") содержат Ruby-код внутри строкового литерала:
    // применяем ту же правку к содержимому (пробел перед '(' у вызова/сеттера).
    if (/\beval\s*[("']/.test(line)) {
      const reEval = /([A-Za-z_][A-Za-z0-9_!?]*=?)([ \t]+)\(/g;
      line = line.replace(reEval, function (all, name, sp) {
        if (SKIP_KEYWORDS.has(name.replace(/=$/, ''))) return all;
        changed++;
        return name + '(';
      });
    }
    let out = '';
    let i = 0;
    let inS = null; // ' " `
    let inRe = false; // /regex/
    while (i < line.length) {
      const ch = line[i];
      if (inS) {
        out += ch; i++;
        if (ch === '\\' && i < line.length) { out += line[i]; i++; continue; }
        if (ch === inS) inS = null;
        continue;
      }
      if (inRe) {
        out += ch; i++;
        if (ch === '\\' && i < line.length) { out += line[i]; i++; continue; }
        if (ch === '/') inRe = false;
        continue;
      }
      if (ch === '#') { out += line.slice(i); break; }
      if (ch === '"' || ch === "'" || ch === '`') { inS = ch; out += ch; i++; continue; }
      // Начало regex-литерала: '/' после оператора/открывающей скобки/начала строки.
      if (ch === '/') {
        let p = out.length - 1;
        while (p >= 0 && (out[p] === ' ' || out[p] === '\t')) p--;
        const prev = p >= 0 ? out[p] : '';
        if (p < 0 || '=(~,!,[{|&;'.indexOf(prev) >= 0) { inRe = true; out += ch; i++; continue; }
      }
      if (ch === '(') {
        const m = /([A-Za-z_][A-Za-z0-9_]*[!?]?=?)([ \t]+)$/.exec(out);
        if (m) {
          const name = m[1];
          if (!SKIP_KEYWORDS.has(name.replace(/=$/, ''))) {
            out = out.slice(0, out.length - m[2].length);
            out += '(';
            changed++;
            i++;
            continue;
          }
        }
      }
      out += ch; i++;
    }
    outLines.push(out);
  }
  return { src: outLines.join('\n'), changed: changed };
}

// ---- Публичные функции -----------------------------------------------------
function loadScripts(file) {
  const buf = fs.readFileSync(file);
  const dec = decodeMarshal(buf);
  if (!dec.root || dec.root.t !== 'arr') throw fail('корневой объект не массив');
  return dec;
}

function patchScriptsTree(root, opts) {
  const o = opts || {};
  const stats = { scripts: 0, patchedScripts: 0, replacements: 0, changed: false };
  if (!root || root.t !== 'arr') return stats;
  for (const entry of root.a) {
    if (!entry || entry.t !== 'arr' || entry.a.length < 3) continue;
    const code = entry.a[2];
    if (!code || code.t !== 'str') continue;
    stats.scripts++;
    let src;
    try { src = zlib.inflateSync(code.b).toString('utf8'); } catch (e) { continue; }
    const fixed = fixLegacyRubyCalls(src);
    if (fixed.changed > 0) {
      stats.patchedScripts++;
      stats.replacements += fixed.changed;
      stats.changed = true;
      code.b = zlib.deflateSync(Buffer.from(fixed.src, 'utf8'));
    }
  }
  return stats;
}

function patchScriptsFile(srcFile, dstFile, opts) {
  const dec = loadScripts(srcFile);
  const stats = patchScriptsTree(dec.root, opts);
  const out = encodeMarshal(dec.root);
  const tmp = dstFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, dstFile);
  stats.dst = dstFile;
  stats.bytes = out.length;
  return stats;
}

// Установка для классических RGSS (1=XP Scripts.rxdata, 2=VX Scripts.rvdata):
// пишем исправленную копию Data/Scripts.ot.<ext>; оригинал не трогаем.
function prepareClassicScripts(gameRoot, ver) {
  try {
    const ext = ver === 1 ? 'rxdata' : 'rvdata';
    const dataDir = path.join(gameRoot, 'Data');
    const src = path.join(dataDir, 'Scripts.' + ext);
    if (!fs.existsSync(src)) return null;
    const dst = path.join(dataDir, 'Scripts.ot.' + ext);
    const rel = 'Data/Scripts.ot.' + ext;
    let upToDate = false;
    try {
      const ss = fs.statSync(src), ds = fs.statSync(dst);
      upToDate = ds.mtimeMs >= ss.mtimeMs && ds.size > 0;
    } catch (e) { upToDate = false; }
    if (upToDate) return { patched: false, dst: dst, rel: rel, cached: true, stats: null };
    const stats = patchScriptsFile(src, dst, {});
    return { patched: stats.changed, dst: dst, rel: rel, cached: false, stats: stats };
  } catch (e) {
    return { patched: false, error: String(e && e.message || e) };
  }
}

function prepareRgss2Scripts(gameRoot) {
  return prepareClassicScripts(gameRoot, 2);
}

module.exports = { decodeMarshal, encodeMarshal, fixLegacyRubyCalls, patchScriptsTree, patchScriptsFile, prepareClassicScripts, prepareRgss2Scripts, loadScripts };
