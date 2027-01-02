'use strict';
// ============================================================
// OpenTranslator 0.92 — редактор сохранений для всех движков.
//
// server/saveeditor.js — единый слой:
//   createSaveEditor({ backupDir, now, maxFileBytes, maxEntries })
//     .list(gameExe, opts)   -> { ok, engine, gameDir, dirs, saves }
//     .read(gameExe, id)     -> { ok, save, format, editable, reason?, json?, text?, meta }
//     .write(gameExe, id, payload) -> { ok, backup, backupPath, size, format }
//     .listBackups(gameExe)  -> { ok, key, backups }
//     .restoreBackup(gameExe, backupRef) -> { ok, restored, backup, ... }
//
// Поддерживаемые форматы:
//   * mv/mz  — .rpgsave/.rmmzsave: обычный JSON или LZString(JSON) (base64);
//   * rgss   — Save*.rxdata/.rvdata/.rvdata2: Ruby Marshal 4.8 (свой кодек
//              в этом файле, дерево в тегированном JSON-виде {__ruby:...});
//   * renpy  — game/saves/*.save: zip (json / log / screenshot.png / ...);
//              редактируется только запись 'json', zip пересобирается store-методом;
//   * прочие — типовые папки (save/, saves/, SaveData, ...) и *.sav/*.json.
//
// Безопасность:
//   * id = 'save:' + base64url(relative path); read/write принимают ТОЛЬКО id
//     из результата list() — путь из id никогда не собирается;
//   * запись только после обязательного бэкапа в
//     backupDir/<sha1(gameExe)>/<ts>/<rel> (бэкап не удался — файл не трогаем);
//   * атомарная запись tmp + rename; лимиты размера файла и числа записей;
//   * restoreBackup — только внутри backupDir/<sha1>/ и только разрешённые
//     для движка относительные пути (isAllowedRel), с бэкапом текущего файла;
//   * никаких сетевых вызовов, только fs/path/crypto/zlib.
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { detectEngineInfo } = require('./engine');
const lzstring = require('./lzstring');

const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 500;
const MARSHAL_MAX_DEPTH = 512;
const ZIP_MAX_ENTRY_BYTES = 64 * 1024 * 1024;

// ============================================================
// 1. Мелкие утилиты
// ============================================================
function toPosix(p) {
  return String(p == null ? '' : p).replace(/\\/g, '/');
}

function lowerPath(p) {
  return process.platform === 'win32' ? String(p).toLowerCase() : String(p);
}

// child внутри root (или равен ему). Оба пути должны быть абсолютными.
function isInsideDir(root, child) {
  try {
    const r = lowerPath(path.resolve(root));
    const c = lowerPath(path.resolve(child));
    if (r === c) return true;
    return c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  } catch (e) {
    return false;
  }
}

function safeStat(p) {
  try { return fs.statSync(p); } catch (e) { return null; }
}

function isDir(p) {
  const st = safeStat(p);
  return !!(st && st.isDirectory());
}

function sha1Hex(data) {
  return crypto.createHash('sha1').update(data).digest('hex');
}

function sha1File(p) {
  return sha1Hex(fs.readFileSync(p));
}

// Ключ: sha1 от нормализованного абсолютного пути exe (на Windows без учёта
// регистра), как требует структура backupDir/<sha1(exe)>/...
function exeKey(gameExe) {
  const abs = path.resolve(String(gameExe || '').trim());
  const norm = lowerPath(abs).replace(/\\/g, '/');
  return sha1Hex(Buffer.from(norm, 'utf8'));
}

// Безопасная установка ключа в обычный объект (защита от __proto__).
function setKey(obj, key, value) {
  if (key === '__proto__') {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    obj[key] = value;
  }
}

function makeId(rel) {
  return 'save:' + Buffer.from(String(rel), 'utf8').toString('base64url');
}

function utf8OrNull(bytes) {
  const s = bytes.toString('utf8');
  return Buffer.from(s, 'utf8').equals(bytes) ? s : null;
}

// ============================================================
// 2. Ruby Marshal 4.8 — декодер/энкодер
//
// Дерево в тегированном JSON-виде (всё, что неоднозначно, помечено __ruby):
//   nil/true/false          -> null / true / false
//   Fixnum                  -> число (целое)
//   Float                   -> { __ruby:'float', value: number|'nan'|'inf'|'-inf'|'-0' }
//   Bignum                  -> { __ruby:'bignum', value:'десятичная строка' }
//   String (UTF-8, без ivar)-> обычная JS-строка
//   String (ivar/не UTF-8)  -> { __ruby:'str', value?|b64?, ivars? }
//   Symbol                  -> { __ruby:'sym', name }   (повторы пишутся как ';' link)
//   Array                   -> обычный JS-массив (ivar-вариант: { __ruby:'array', items, ivars? })
//   Hash                    -> { __ruby:'hash', entries:[[k,v],...], default?, ivars? }
//   Object                  -> { __ruby:'object', class, ivars:{...} }
//   Struct                  -> { __ruby:'struct', class, members:{...} }
//   Regexp                  -> { __ruby:'regexp', source?|b64?, options }
//   UserDef  ('u', _dump)   -> { __ruby:'userdef', class, b64, ivars? }
//   UserMarshal ('U', mdump)-> { __ruby:'usermarshal', class, value }
//   Data ('d')              -> { __ruby:'data', class, value }
//   Extended ('e')          -> { __ruby:'extended', module, value, ivars? }
//   Subclass ('C')          -> { __ruby:'subclass', class, value, ivars? }
//   Class/Module/Ref        -> { __ruby:'class'|'module'|'classref', name }
//   Object link '@'         -> { __ruby:'link', index }  (индексы 0-based)
//
// Энкодер сохраняет таблицы символов и объектов в порядке обхода, поэтому
// decode -> encode для типового файла даёт байт-в-байт тот же Marshal.
// ============================================================
class MarshalError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MarshalError';
  }
}

const BYTE_BUF = [];
for (let i = 0; i < 256; i++) BYTE_BUF.push(Buffer.from([i]));

// ---- длинный integer (формат "long" Marshal) ----
function readLong(st) {
  const c = (mByte(st) << 24) >> 24; // знаковый байт
  if (c === 0) return 0;
  if (c > 0) {
    if (c > 4 && c < 128) return c - 5;
    if (c > 4) throw new MarshalError('Marshal: слишком длинный long');
    let x = 0;
    for (let i = 0; i < c; i++) x |= mByte(st) << (8 * i);
    return x;
  }
  if (c > -129 && c < -4) return c + 5; // -128..-5 -> -123..0
  const n = -c;
  if (n > 4) throw new MarshalError('Marshal: слишком длинный long');
  let x = -1;
  for (let i = 0; i < n; i++) {
    x &= ~(0xff << (8 * i));
    x |= mByte(st) << (8 * i);
  }
  return x;
}

function writeLongBuf(x) {
  if (!Number.isInteger(x)) throw new MarshalError('Marshal: long должен быть целым');
  if (x === 0) return BYTE_BUF[0];
  if (x > 0 && x < 123) return BYTE_BUF[x + 5];
  if (x < 0 && x > -124) return BYTE_BUF[(x - 5) & 0xff];
  const bytes = [];
  if (x > 0) {
    let v = x;
    while (v > 0) {
      bytes.push(v & 0xff);
      v = Math.floor(v / 256);
    }
    if (bytes.length > 4) throw new MarshalError('Marshal: long вне 32 бит');
    return Buffer.from([bytes.length].concat(bytes));
  }
  let v = x;
  let n = 0;
  for (;;) {
    bytes.push(v & 0xff);
    v = v >> 8;
    n++;
    if (v === -1) break;
    if (n >= 4) throw new MarshalError('Marshal: long вне 32 бит');
  }
  return Buffer.from([(256 - n) & 0xff].concat(bytes));
}

// ---- низкоуровневое чтение ----
function mByte(st) {
  if (st.pos >= st.buf.length) throw new MarshalError('Marshal: неожиданный конец данных');
  return st.buf[st.pos++];
}

function mRaw(st, n) {
  if (!Number.isInteger(n) || n < 0 || st.pos + n > st.buf.length) {
    throw new MarshalError('Marshal: неожиданный конец данных');
  }
  const out = st.buf.subarray(st.pos, st.pos + n);
  st.pos += n;
  return out;
}

function mBytesSeq(st) {
  const len = readLong(st);
  if (len < 0 || len > st.buf.length - st.pos) throw new MarshalError('Marshal: некорректная длина');
  return mRaw(st, len);
}

function mReadIvars(st) {
  const n = readLong(st);
  if (n < 0 || n > 1000000) throw new MarshalError('Marshal: некорректное число ivar');
  const obj = {};
  for (let i = 0; i < n; i++) {
    const name = mSymbolName(st);
    const val = decodeValue(st, false);
    setKey(obj, name, val);
  }
  return obj;
}

// Имя символа для classname / ivar (с учётом I-обёртки кодировки).
function mSymbolName(st) {
  let wrapped = false;
  for (;;) {
    const t = mByte(st);
    if (t === 0x49) { wrapped = true; continue; } // 'I'
    if (t === 0x3A) { // ':'
      const bytes = mBytesSeq(st);
      const name = bytes.toString('utf8');
      if (!Buffer.from(name, 'utf8').equals(bytes)) throw new MarshalError('Marshal: символ не в UTF-8');
      st.symbols.push(name);
      if (wrapped) mReadIvars(st); // ivar-таблица символа (кодировка) — сдвигаем поток
      return name;
    }
    if (t === 0x3B) { // ';'
      const idx = readLong(st);
      if (idx < 0 || idx >= st.symbols.length) throw new MarshalError('Marshal: битая ссылка на символ');
      return st.symbols[idx];
    }
    throw new MarshalError('Marshal: ожидался символ (байт 0x' + t.toString(16) + ')');
  }
}

function attachIvars(tree, ivars) {
  const keys = ivars ? Object.keys(ivars) : [];
  if (!keys.length) return tree;
  if (typeof tree === 'string') return { __ruby: 'str', value: tree, ivars };
  if (Array.isArray(tree)) return { __ruby: 'array', items: tree, ivars };
  if (tree && typeof tree === 'object' && typeof tree.__ruby === 'string') {
    if (tree.__ruby === 'extended' || tree.__ruby === 'subclass' || tree.__ruby === 'userdef') {
      const copy = Object.assign({}, tree);
      copy.ivars = Object.assign({}, tree.ivars || {}, ivars);
      return copy;
    }
    const copy = Object.assign({}, tree);
    copy.ivars = Object.assign({}, tree.ivars || {}, ivars);
    return copy;
  }
  throw new MarshalError('Marshal: ivar у примитива не поддерживается');
}

function floatTagFromText(text) {
  const t = String(text).trim();
  if (t === 'nan') return { __ruby: 'float', value: 'nan' };
  if (t === 'inf' || t === '+inf') return { __ruby: 'float', value: 'inf' };
  if (t === '-inf') return { __ruby: 'float', value: '-inf' };
  if (t === '-0' || t === '-0.0') return { __ruby: 'float', value: '-0' };
  // Ruby 1.8 мог дописывать бинарную мантиссу после '\0' — отбрасываем.
  const clean = t.split('\0')[0];
  const n = Number(clean);
  if (!Number.isFinite(n)) throw new MarshalError('Marshal: некорректный float "' + t.slice(0, 24) + '"');
  return { __ruby: 'float', value: n };
}

function decodeValue(st, ivarWrapped) {
  st.depth++;
  if (st.depth > MARSHAL_MAX_DEPTH) throw new MarshalError('Marshal: слишком большая вложенность');
  try {
    const t = mByte(st);
    return decodeFor(st, t, !!ivarWrapped);
  } finally {
    st.depth--;
  }
}

function decodeFor(st, t, ivarWrapped) {
  switch (t) {
    case 0x30: return null; // '0'
    case 0x54: return true; // 'T'
    case 0x46: return false; // 'F'
    case 0x69: return readLong(st); // 'i'

    case 0x49: { // 'I' — ivar-обёртка
      const inner = decodeValue(st, true);
      const ivars = mReadIvars(st);
      if (inner && typeof inner === 'object' && inner.__ruby === 'userdef' && !st.counted.has(inner)) {
        // userdef регистрируется после своей ivar-таблицы (как в MRI)
        st.counted.add(inner);
        st.objCount++;
      }
      return attachIvars(inner, ivars);
    }

    case 0x66: { // 'f' float
      const s = mBytesSeq(st).toString('latin1');
      st.objCount++;
      return floatTagFromText(s);
    }

    case 0x6C: { // 'l' bignum
      const sign = mByte(st);
      if (sign !== 0x2B && sign !== 0x2D) throw new MarshalError('Marshal: битый bignum');
      const words = readLong(st);
      if (words < 0 || words > 1000000) throw new MarshalError('Marshal: битый bignum');
      const data = mRaw(st, words * 2);
      let v = 0n;
      for (let i = data.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(data[i]);
      if (sign === 0x2D) v = -v;
      st.objCount++;
      return { __ruby: 'bignum', value: v.toString() };
    }

    case 0x22: { // '"' string
      const bytes = mBytesSeq(st);
      st.objCount++;
      const s = utf8OrNull(bytes);
      if (s !== null) return s;
      return { __ruby: 'str', b64: bytes.toString('base64') };
    }

    case 0x2F: { // '/' regexp
      st.objCount++;
      const bytes = mBytesSeq(st);
      const options = mByte(st);
      const tag = { __ruby: 'regexp', options };
      const s = utf8OrNull(bytes);
      if (s !== null) tag.source = s; else tag.b64 = bytes.toString('base64');
      return tag;
    }

    case 0x5B: { // '[' array
      const len = readLong(st);
      if (len < 0 || len > st.buf.length - st.pos) throw new MarshalError('Marshal: некорректная длина массива');
      st.objCount++;
      const arr = [];
      for (let i = 0; i < len; i++) arr.push(decodeValue(st, false));
      return arr;
    }

    case 0x7B: // '{' hash
    case 0x7D: { // '}' hash with default
      const len = readLong(st);
      if (len < 0 || len > st.buf.length - st.pos) throw new MarshalError('Marshal: некорректная длина хэша');
      st.objCount++;
      const entries = [];
      for (let i = 0; i < len; i++) {
        const k = decodeValue(st, false);
        const v = decodeValue(st, false);
        entries.push([k, v]);
      }
      const tag = { __ruby: 'hash', entries };
      if (t === 0x7D) tag.default = decodeValue(st, false);
      return tag;
    }

    case 0x6F: { // 'o' object
      st.objCount++;
      const cls = mSymbolName(st);
      const n = readLong(st);
      if (n < 0 || n > 1000000) throw new MarshalError('Marshal: некорректное число ivar');
      const ivars = {};
      for (let i = 0; i < n; i++) {
        const name = mSymbolName(st);
        const val = decodeValue(st, false);
        setKey(ivars, name, val);
      }
      return { __ruby: 'object', class: cls, ivars };
    }

    case 0x53: { // 'S' struct
      st.objCount++;
      const cls = mSymbolName(st);
      const n = readLong(st);
      if (n < 0 || n > 1000000) throw new MarshalError('Marshal: некорректное число членов struct');
      const members = {};
      for (let i = 0; i < n; i++) {
        const name = mSymbolName(st);
        const val = decodeValue(st, false);
        setKey(members, name, val);
      }
      return { __ruby: 'struct', class: cls, members };
    }

    case 0x75: { // 'u' userdef (_dump)
      const cls = mSymbolName(st);
      const bytes = mBytesSeq(st);
      if (!ivarWrapped) st.objCount++;
      return { __ruby: 'userdef', class: cls, b64: bytes.toString('base64') };
    }

    case 0x55: { // 'U' usermarshal (marshal_dump)
      const cls = mSymbolName(st);
      st.objCount++;
      const value = decodeValue(st, false);
      return { __ruby: 'usermarshal', class: cls, value };
    }

    case 0x64: { // 'd' data
      const cls = mSymbolName(st);
      st.objCount++;
      const value = decodeValue(st, false);
      return { __ruby: 'data', class: cls, value };
    }

    case 0x65: { // 'e' extended
      const mod = mSymbolName(st);
      const value = decodeValue(st, false);
      return { __ruby: 'extended', module: mod, value };
    }

    case 0x43: { // 'C' subclass of String/Array/Hash/Regexp
      const cls = mSymbolName(st);
      const value = decodeValue(st, false);
      return { __ruby: 'subclass', class: cls, value };
    }

    case 0x63: { // 'c' class
      const bytes = mBytesSeq(st);
      st.objCount++;
      return { __ruby: 'class', name: bytes.toString('utf8') };
    }

    case 0x6D: { // 'm' module
      const bytes = mBytesSeq(st);
      st.objCount++;
      return { __ruby: 'module', name: bytes.toString('utf8') };
    }

    case 0x4D: { // 'M' old class/module reference
      const bytes = mBytesSeq(st);
      st.objCount++;
      return { __ruby: 'classref', name: bytes.toString('utf8') };
    }

    case 0x3A: { // ':' symbol
      const bytes = mBytesSeq(st);
      const name = bytes.toString('utf8');
      if (!Buffer.from(name, 'utf8').equals(bytes)) throw new MarshalError('Marshal: символ не в UTF-8');
      st.symbols.push(name);
      return { __ruby: 'sym', name };
    }

    case 0x3B: { // ';' symlink
      const idx = readLong(st);
      if (idx < 0 || idx >= st.symbols.length) throw new MarshalError('Marshal: битая ссылка на символ');
      return { __ruby: 'sym', name: st.symbols[idx] };
    }

    case 0x40: { // '@' object link
      const idx = readLong(st);
      if (idx < 0 || idx >= st.objCount) throw new MarshalError('Marshal: битая ссылка на объект');
      return { __ruby: 'link', index: idx };
    }

    default:
      throw new MarshalError('Marshal: неподдерживаемый тип 0x' + Number(t).toString(16));
  }
}

function marshalDecode(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf || []);
  if (buf.length < 2 || buf[0] !== 4 || buf[1] !== 8) throw new MarshalError('не Marshal 4.8 (сигнатура 04 08)');
  const st = {
    buf, pos: 2, symbols: [], objCount: 0, depth: 0,
    counted: new WeakSet()
  };
  const v = decodeValue(st, false);
  return v;
}

// ---- энкодер ----
class Writer {
  constructor() { this.chunks = []; }
  byte(n) { this.chunks.push(BYTE_BUF[n & 0xff]); }
  bytes(b) { this.chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(b)); }
  long(x) { this.chunks.push(writeLongBuf(x)); }
  text(s) { this.chunks.push(Buffer.from(s, 'utf8')); }
  buffer() { return Buffer.concat(this.chunks); }
}

function wSymbol(w, st, name) {
  const key = String(name == null ? '' : name);
  if (st.symbols.has(key)) {
    w.byte(0x3B);
    w.long(st.symbols.get(key));
  } else {
    st.symbols.set(key, st.symbols.size);
    const b = Buffer.from(key, 'utf8');
    w.byte(0x3A);
    w.long(b.length);
    w.bytes(b);
  }
}

function wNameBytes(w, name) {
  const b = Buffer.from(String(name == null ? '' : name), 'utf8');
  w.long(b.length);
  w.bytes(b);
}

function hasIvars(v) {
  return !!(v && v.ivars && typeof v.ivars === 'object' && Object.keys(v.ivars).length > 0);
}

function wIvars(w, st, ivars, depth) {
  const keys = ivars && typeof ivars === 'object' ? Object.keys(ivars) : [];
  w.long(keys.length);
  for (const k of keys) {
    wSymbol(w, st, k);
    writeValue(ivars[k], w, st, depth + 1);
  }
}

function formatFloat(n) {
  if (typeof n !== 'number' || Number.isNaN(n)) return 'nan';
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  if (Object.is(n, -0)) return '-0';
  return String(n);
}

function writeBignumValue(w, st, big) {
  const neg = big < 0n;
  let mag = neg ? -big : big;
  w.byte(0x6C);
  w.byte(neg ? 0x2D : 0x2B);
  if (mag === 0n) {
    w.long(0);
    st.objCount++;
    return;
  }
  const bytes = [];
  while (mag > 0n) {
    bytes.push(Number(mag & 0xffn));
    mag >>= 8n;
  }
  if (bytes.length % 2) bytes.push(0);
  w.long(bytes.length / 2);
  w.bytes(Buffer.from(bytes));
  st.objCount++;
}

function writeValue(v, w, st, depth) {
  if (depth > MARSHAL_MAX_DEPTH) throw new MarshalError('Marshal: слишком большая вложенность');
  if (v === null || v === undefined) { w.byte(0x30); return; } // '0'
  if (v === true) { w.byte(0x54); return; } // 'T'
  if (v === false) { w.byte(0x46); return; } // 'F'

  if (typeof v === 'number') {
    if (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) {
      w.byte(0x69); w.long(v); // 'i'
      return;
    }
    if (Number.isInteger(v) && Number.isSafeInteger(v)) {
      writeBignumValue(w, st, BigInt(v));
      return;
    }
    w.byte(0x66); // 'f'
    const b = Buffer.from(formatFloat(v), 'latin1');
    w.long(b.length);
    w.bytes(b);
    st.objCount++;
    return;
  }

  if (typeof v === 'bigint') { writeBignumValue(w, st, v); return; }

  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    w.byte(0x22); // '"'
    w.long(b.length);
    w.bytes(b);
    st.objCount++;
    return;
  }

  if (Array.isArray(v)) {
    w.byte(0x5B); // '['
    w.long(v.length);
    st.objCount++;
    for (const it of v) writeValue(it, w, st, depth + 1);
    return;
  }

  if (typeof v !== 'object') throw new MarshalError('Marshal: неподдерживаемый тип значения ' + typeof v);

  const tag = typeof v.__ruby === 'string' ? v.__ruby : null;
  if (!tag) {
    // Обычный JSON-объект (например, добавленный пользователем) — Ruby Hash
    // со строковыми ключами.
    const keys = Object.keys(v);
    w.byte(0x7B); // '{'
    w.long(keys.length);
    st.objCount++;
    for (const k of keys) {
      writeValue(k, w, st, depth + 1);
      writeValue(v[k], w, st, depth + 1);
    }
    return;
  }

  switch (tag) {
    case 'float': {
      w.byte(0x66);
      const raw = typeof v.value === 'string' ? v.value : formatFloat(v.value);
      const b = Buffer.from(raw, 'latin1');
      w.long(b.length);
      w.bytes(b);
      st.objCount++;
      return;
    }
    case 'bignum': {
      let big;
      try { big = BigInt(v.value); } catch (e) { throw new MarshalError('Marshal: bignum.value не целое'); }
      writeBignumValue(w, st, big);
      return;
    }
    case 'str': {
      const iv = hasIvars(v);
      if (iv) w.byte(0x49); // 'I'
      let b;
      if (typeof v.b64 === 'string') b = Buffer.from(v.b64, 'base64');
      else b = Buffer.from(String(v.value == null ? '' : v.value), 'utf8');
      w.byte(0x22);
      w.long(b.length);
      w.bytes(b);
      st.objCount++;
      if (iv) wIvars(w, st, v.ivars, depth);
      return;
    }
    case 'sym': {
      const name = String(v.name == null ? '' : v.name);
      if (hasIvars(v)) {
        w.byte(0x49);
        const b = Buffer.from(name, 'utf8');
        w.byte(0x3A);
        w.long(b.length);
        w.bytes(b);
        if (!st.symbols.has(name)) st.symbols.set(name, st.symbols.size);
        wIvars(w, st, v.ivars, depth);
      } else {
        wSymbol(w, st, name);
      }
      return;
    }
    case 'array': {
      const items = Array.isArray(v.items) ? v.items : [];
      const iv = hasIvars(v);
      if (iv) w.byte(0x49);
      w.byte(0x5B);
      w.long(items.length);
      st.objCount++;
      for (const it of items) writeValue(it, w, st, depth + 1);
      if (iv) wIvars(w, st, v.ivars, depth);
      return;
    }
    case 'hash': {
      const entries = Array.isArray(v.entries) ? v.entries : [];
      const hasDef = Object.prototype.hasOwnProperty.call(v, 'default');
      const iv = hasIvars(v);
      if (iv) w.byte(0x49);
      w.byte(hasDef ? 0x7D : 0x7B);
      w.long(entries.length);
      st.objCount++;
      for (const e of entries) {
        if (!Array.isArray(e) || e.length < 2) throw new MarshalError('Marshal: hash.entries должны быть парами [key, value]');
        writeValue(e[0], w, st, depth + 1);
        writeValue(e[1], w, st, depth + 1);
      }
      if (hasDef) writeValue(v.default, w, st, depth + 1);
      if (iv) wIvars(w, st, v.ivars, depth);
      return;
    }
    case 'object': {
      w.byte(0x6F);
      st.objCount++;
      wSymbol(w, st, v.class || 'Object');
      wIvars(w, st, v.ivars || {}, depth);
      return;
    }
    case 'struct': {
      const members = v.members && typeof v.members === 'object' ? v.members : {};
      const keys = Object.keys(members);
      w.byte(0x53);
      st.objCount++;
      wSymbol(w, st, v.class || 'Struct');
      w.long(keys.length);
      for (const k of keys) {
        wSymbol(w, st, k);
        writeValue(members[k], w, st, depth + 1);
      }
      return;
    }
    case 'regexp': {
      const iv = hasIvars(v);
      if (iv) w.byte(0x49);
      w.byte(0x2F);
      let b;
      if (typeof v.b64 === 'string') b = Buffer.from(v.b64, 'base64');
      else b = Buffer.from(String(v.source == null ? '' : v.source), 'utf8');
      w.long(b.length);
      w.bytes(b);
      w.byte(Number(v.options) & 0xff);
      st.objCount++;
      if (iv) wIvars(w, st, v.ivars, depth);
      return;
    }
    case 'userdef': {
      const iv = hasIvars(v);
      if (iv) w.byte(0x49);
      w.byte(0x75); // 'u'
      wSymbol(w, st, v.class || 'Object');
      const b = typeof v.b64 === 'string' ? Buffer.from(v.b64, 'base64') : Buffer.alloc(0);
      w.long(b.length);
      w.bytes(b);
      if (iv) wIvars(w, st, v.ivars, depth);
      st.objCount++;
      return;
    }
    case 'usermarshal': {
      w.byte(0x55); // 'U'
      st.objCount++;
      wSymbol(w, st, v.class || 'Object');
      writeValue(v.value === undefined ? null : v.value, w, st, depth + 1);
      return;
    }
    case 'data': {
      w.byte(0x64); // 'd'
      st.objCount++;
      wSymbol(w, st, v.class || 'Object');
      writeValue(v.value === undefined ? null : v.value, w, st, depth + 1);
      return;
    }
    case 'extended': {
      const iv = hasIvars(v);
      if (iv) w.byte(0x49);
      w.byte(0x65); // 'e'
      wSymbol(w, st, v.module || 'Kernel');
      writeValue(v.value, w, st, depth + 1);
      if (iv) wIvars(w, st, v.ivars, depth);
      return;
    }
    case 'subclass': {
      const iv = hasIvars(v);
      if (iv) w.byte(0x49);
      w.byte(0x43); // 'C'
      wSymbol(w, st, v.class || 'Object');
      writeValue(v.value, w, st, depth + 1);
      if (iv) wIvars(w, st, v.ivars, depth);
      return;
    }
    case 'class': {
      w.byte(0x63);
      wNameBytes(w, v.name);
      st.objCount++;
      return;
    }
    case 'module': {
      w.byte(0x6D);
      wNameBytes(w, v.name);
      st.objCount++;
      return;
    }
    case 'classref': {
      w.byte(0x4D);
      wNameBytes(w, v.name);
      st.objCount++;
      return;
    }
    case 'link': {
      const idx = v.index;
      if (!Number.isInteger(idx) || idx < 0 || idx >= st.objCount) {
        throw new MarshalError('Marshal: ссылка на объект #' + idx + ' ещё не определена');
      }
      w.byte(0x40);
      w.long(idx);
      return;
    }
    default:
      throw new MarshalError('Marshal: неизвестный тег __ruby="' + tag + '"');
  }
}

function marshalEncode(tree) {
  const w = new Writer();
  w.byte(4);
  w.byte(8);
  const st = { symbols: new Map(), objCount: 0 };
  writeValue(tree, w, st, 0);
  return w.buffer();
}

// ============================================================
// 3. ZIP: чтение (central directory) и запись (store, method 0)
//    для Ren'Py .save (json / log / screenshot.png / extra_info).
// ============================================================
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function zipRead(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf || []);
  if (buf.length < 22) throw new Error('zip: файл слишком мал');
  // EOCD ищем с конца (комментарий до 65535 байт).
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: не найден конец центрального каталога (EOCD)');
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new Error('zip: ZIP64 не поддерживается');
  if (cdOffset + cdSize > buf.length) throw new Error('zip: центральный каталог вне файла');

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip: битый central directory');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen > buf.length) throw new Error('zip: битое имя записи');
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (size > ZIP_MAX_ENTRY_BYTES) throw new Error('zip: запись слишком большая: ' + name);
    if (flags & 0x0001) throw new Error('zip: зашифрованные записи не поддерживаются');
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('zip: битый local header: ' + name);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) throw new Error('zip: данные записи вне файла: ' + name);
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      data = Buffer.from(comp);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(comp, { maxOutputLength: ZIP_MAX_ENTRY_BYTES });
      } catch (e) {
        throw new Error('zip: не удалось распаковать запись ' + name + ': ' + (e.message || e));
      }
    } else {
      throw new Error('zip: метод сжатия ' + method + ' не поддерживается (' + name + ')');
    }
    entries.push({ name, flags, method, crc, compSize, size, localOffset, data });
  }
  return { entries };
}

// Пересборка zip в store-режиме (method 0): остальные записи сохраняются
// байт-в-байт по содержимому, порядок записей — исходный.
function zipWrite(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(String(e.name), 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data == null ? '' : e.data), 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);       // version needed
    lh.writeUInt16LE(0x0800, 6);   // flags: UTF-8 имена
    lh.writeUInt16LE(0, 8);        // method: store
    lh.writeUInt16LE(0, 10);       // time
    lh.writeUInt16LE(0x21, 12);    // date: 1980-01-01
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localChunks.push(lh, nameBuf, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);       // version made by
    ch.writeUInt16LE(20, 6);       // version needed
    ch.writeUInt16LE(0x0800, 8);   // flags
    ch.writeUInt16LE(0, 10);       // method: store
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralChunks.push(ch, nameBuf);

    offset += 30 + nameBuf.length + data.length;
  }
  const cdSize = centralChunks.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat(localChunks.concat(centralChunks, [eocd]));
}

// ============================================================
// 4. Извлечение info (эвристики для UI)
// ============================================================
function capFirst(s) {
  s = String(s);
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function isoFrom(v) {
  if (v == null) return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v > 1e12 ? v : v * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof v === 'string' && v.trim()) {
    const s = v.trim();
    if (/^\d+$/.test(s)) return isoFrom(Number(s));
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return s;
    return s.includes('T') ? s : d.toISOString();
  }
  return null;
}

function pickDataArray(obj) {
  if (Array.isArray(obj)) return obj;
  if (obj && typeof obj === 'object') {
    if (Array.isArray(obj._data)) return obj._data;
    if (Array.isArray(obj.data)) return obj.data;
  }
  return null;
}

function isNonZeroVar(v) {
  return v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
}

function extractMvInfo(json, stat) {
  const info = {
    mapId: null, gold: 0,
    party: [], partySize: 0,
    switchesOn: 0, switches: [],
    variablesNonZero: 0, variables: {},
    actors: [], actorsCount: 0,
    playtime: null, savedAt: null, saveCount: null, title: null
  };
  if (!json || typeof json !== 'object' || Array.isArray(json)) return info;
  const root = json;
  const data = (root.data && typeof root.data === 'object' && !Array.isArray(root.data)) ? root.data : root;

  // Ищем поле в data/корне, в т.ч. в $game-префиксном виде ($gameParty и т.п.).
  const G = (name) => {
    const g = '$game' + capFirst(name);
    for (const c of [data, root]) {
      if (!c || typeof c !== 'object') continue;
      if (c[name] !== undefined && c[name] !== null) return c[name];
      if (c[g] !== undefined && c[g] !== null) return c[g];
    }
    return null;
  };

  const party = G('party');
  const map = G('map');
  const switches = G('switches');
  const variables = G('variables');
  const actors = G('actors');
  const system = G('system') || {};

  if (party && typeof party === 'object') {
    const g = party._gold !== undefined ? party._gold : party.gold;
    if (g != null && Number.isFinite(Number(g))) info.gold = Number(g);
    const pa = Array.isArray(party._actors) ? party._actors : (Array.isArray(party.actors) ? party.actors : []);
    info.partySize = pa.length;
    info.party = pa.slice(0, 100).map(v => (v && typeof v === 'object') ? (v.id !== undefined ? v.id : (v._actorId !== undefined ? v._actorId : null)) : v);
  }

  if (map && typeof map === 'object') {
    const mid = map.mapId !== undefined ? map.mapId : (map._mapId !== undefined ? map._mapId : (map._map_id !== undefined ? map._map_id : map.id));
    if (mid != null) info.mapId = mid;
  }
  if (info.mapId == null) {
    const mid = root.mapId !== undefined ? root.mapId : (root._mapId !== undefined ? root._mapId : null);
    if (mid != null) info.mapId = mid;
  }

  const swRaw = switches != null ? switches : (system && (system.switches !== undefined ? system.switches : system._switches));
  const swArr = pickDataArray(swRaw);
  if (swArr) {
    let on = 0;
    const ids = [];
    for (let i = 0; i < swArr.length; i++) {
      const v = swArr[i];
      if (v === true || (typeof v === 'number' && v !== 0)) {
        on++;
        if (ids.length < 100) ids.push(i);
      }
    }
    info.switchesOn = on;
    info.switches = ids;
  } else if (swRaw && typeof swRaw === 'object') {
    let on = 0;
    const ids = [];
    for (const k of Object.keys(swRaw)) {
      const v = swRaw[k];
      if (v === true || (typeof v === 'number' && v !== 0)) {
        on++;
        if (ids.length < 100) ids.push(/^\d+$/.test(k) ? Number(k) : k);
      }
    }
    info.switchesOn = on;
    info.switches = ids;
  }

  const varRaw = variables != null ? variables : (system && (system.variables !== undefined ? system.variables : system._variables));
  const varArr = pickDataArray(varRaw);
  const nz = [];
  if (varArr) {
    for (let i = 0; i < varArr.length; i++) {
      if (isNonZeroVar(varArr[i])) nz.push([i, varArr[i]]);
    }
  } else if (varRaw && typeof varRaw === 'object') {
    for (const k of Object.keys(varRaw)) {
      if (isNonZeroVar(varRaw[k])) nz.push([/^\d+$/.test(k) ? Number(k) : k, varRaw[k]]);
    }
  }
  info.variablesNonZero = nz.length;
  for (const pair of nz.slice(0, 50)) info.variables[pair[0]] = pair[1];

  const actRaw = actors != null ? actors : (system && (system.actors !== undefined ? system.actors : system._actors));
  let actArr = pickDataArray(actRaw);
  if (!actArr && actRaw && typeof actRaw === 'object') actArr = Object.values(actRaw);
  if (actArr) {
    for (const a of actArr) {
      if (a == null) continue;
      info.actorsCount++;
      if (info.actors.length < 50) {
        if (typeof a === 'object') {
          info.actors.push({
            id: a._actorId !== undefined ? a._actorId : (a.actorId !== undefined ? a.actorId : (a.id !== undefined ? a.id : null)),
            name: a._name !== undefined ? a._name : (a.name !== undefined ? a.name : null),
            level: a._level !== undefined ? a._level : (a.level !== undefined ? a.level : null)
          });
        } else {
          info.actors.push(a);
        }
      }
    }
  }

  const sys = (system && typeof system === 'object' && !Array.isArray(system)) ? system : {};
  const sc = sys._saveCount !== undefined ? sys._saveCount : (sys.saveCount !== undefined ? sys.saveCount : root.saveCount);
  if (sc != null && Number.isFinite(Number(sc))) info.saveCount = Number(sc);

  let pt = sys._playtime !== undefined ? sys._playtime
    : (sys.playtime !== undefined ? sys.playtime
      : (sys._playtimeText !== undefined ? sys._playtimeText : root.playtime));
  if (pt == null && typeof sys._framesOnSave === 'number') pt = Math.floor(sys._framesOnSave / 60);
  if (pt != null) info.playtime = pt;

  const sa = sys._savedAt !== undefined ? sys._savedAt
    : (sys.savedAt !== undefined ? sys.savedAt
      : (sys.timestamp !== undefined ? sys.timestamp
        : (root.savedAt !== undefined ? root.savedAt : root.timestamp)));
  info.savedAt = sa != null ? isoFrom(sa) : (stat ? stat.mtime.toISOString() : null);

  const title = sys._title !== undefined ? sys._title : (sys.title !== undefined ? sys.title : root.title);
  if (title != null) info.title = String(title);

  return info;
}

function rgssInfo(tree, bytes) {
  const classCounts = new Map();
  let objectCount = 0;
  let nodes = 0;
  const OBJECT_TAGS = {
    object: true, struct: true, userdef: true, usermarshal: true, subclass: true, data: true
  };
  const stack = [tree];
  while (stack.length) {
    const v = stack.pop();
    nodes++;
    if (nodes > 200000) break;
    if (Array.isArray(v)) {
      for (const it of v) stack.push(it);
      continue;
    }
    if (!v || typeof v !== 'object') continue;
    const tag = typeof v.__ruby === 'string' ? v.__ruby : null;
    if (tag) {
      if (OBJECT_TAGS[tag]) {
        objectCount++;
        if (v.class) classCounts.set(String(v.class), (classCounts.get(String(v.class)) || 0) + 1);
      }
      if (tag === 'link') continue;
      if (tag === 'str' || tag === 'sym' || tag === 'regexp' || tag === 'userdef' || tag === 'bignum' || tag === 'float' || tag === 'class' || tag === 'module' || tag === 'classref') {
        if (v.ivars && typeof v.ivars === 'object') {
          for (const k of Object.keys(v.ivars)) stack.push(v.ivars[k]);
        }
        continue;
      }
      for (const k of Object.keys(v)) {
        if (k === '__ruby') continue;
        const val = v[k];
        if (k === 'class' || k === 'module' || k === 'options' || k === 'index' || k === 'name' || k === 'source' || k === 'b64' || k === 'value' && (tag === 'float' || tag === 'bignum')) continue;
        stack.push(val);
      }
    } else {
      for (const k of Object.keys(v)) stack.push(v[k]);
    }
  }
  const classNames = Array.from(classCounts.entries())
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
    .map(e => e[0])
    .slice(0, 50);
  let root = typeof tree;
  if (Array.isArray(tree)) root = 'array';
  else if (tree === null) root = 'nil';
  else if (tree && typeof tree === 'object' && typeof tree.__ruby === 'string') {
    root = (tree.__ruby === 'object' || tree.__ruby === 'struct') && tree.class ? tree.class : tree.__ruby;
  }
  return { bytes, root, classNames, objectCount };
}

function genericInfo(json, bytes) {
  const info = { bytes };
  if (Array.isArray(json)) {
    info.kind = 'array';
    info.count = json.length;
  } else {
    info.kind = 'object';
    info.keys = Object.keys(json).slice(0, 20);
  }
  return info;
}

// ============================================================
// 5. Инспекция файлов сохранений (list/read)
// ============================================================
function inspectMvSave(engine, abs, rel, st) {
  const mtime = st.mtime.toISOString();
  const baseMeta = { engine, size: st.size, mtime, rel };
  let raw;
  try { raw = fs.readFileSync(abs); } catch (e) {
    return { format: 'raw', editable: false, reason: 'не удалось прочитать файл: ' + (e.message || e), info: {}, meta: baseMeta };
  }
  const text = raw.toString('utf8').replace(/^\uFEFF/, '').trim();
  let json = null;
  let format = null;
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const j = JSON.parse(text);
      if (j && typeof j === 'object') { json = j; format = 'json'; }
    } catch (e) { /* возможно, LZString */ }
  }
  if (json === null) {
    try {
      const dec = lzstring.decompressFromBase64(text);
      if (typeof dec === 'string' && dec) {
        const d = dec.trim();
        if (d.startsWith('{') || d.startsWith('[')) {
          const j = JSON.parse(d);
          if (j && typeof j === 'object') { json = j; format = 'lzjson'; }
        }
      }
    } catch (e) { /* не LZString-JSON */ }
  }
  if (json === null) {
    return {
      format: 'raw', editable: false,
      reason: 'не JSON и не LZString-сжатый JSON',
      note: 'файл повреждён или имеет неизвестный формат',
      info: { bytes: st.size }, meta: baseMeta
    };
  }
  const info = extractMvInfo(json, st);
  return {
    format, editable: true, json,
    text: JSON.stringify(json, null, 2),
    info,
    meta: Object.assign({}, baseMeta, { format, mapId: info.mapId, gold: info.gold })
  };
}

function inspectGenericSave(engine, abs, rel, st) {
  const mtime = st.mtime.toISOString();
  const baseMeta = { engine, size: st.size, mtime, rel };
  let raw;
  try { raw = fs.readFileSync(abs); } catch (e) {
    return { format: 'binary', editable: false, reason: 'не удалось прочитать файл: ' + (e.message || e), info: {}, meta: baseMeta };
  }
  const text = raw.toString('utf8').replace(/^\uFEFF/, '');
  const trimmed = text.trim();
  let json = null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const j = JSON.parse(trimmed);
      if (j && typeof j === 'object') json = j;
    } catch (e) { /* не JSON */ }
  }
  if (json === null) {
    const binaryish = raw.includes(0);
    return {
      format: 'binary', editable: false,
      reason: binaryish ? 'бинарный формат (редактирование не поддерживается)' : 'не JSON (редактирование не поддерживается)',
      info: { bytes: st.size }, meta: baseMeta
    };
  }
  const info = genericInfo(json, st.size);
  return {
    format: 'json', editable: true, json,
    text: JSON.stringify(json, null, 2),
    info,
    meta: Object.assign({}, baseMeta, { format: 'json' })
  };
}

function inspectRgssSave(engine, abs, rel, st) {
  const mtime = st.mtime.toISOString();
  const baseMeta = { engine, size: st.size, mtime, rel };
  let raw;
  try { raw = fs.readFileSync(abs); } catch (e) {
    return { format: 'binary', editable: false, reason: 'не удалось прочитать файл: ' + (e.message || e), info: {}, meta: baseMeta };
  }
  if (raw.length < 2 || raw[0] !== 4 || raw[1] !== 8) {
    return { format: 'binary', editable: false, reason: 'не Marshal 4.8 (нет сигнатуры 04 08)', info: { bytes: st.size }, meta: baseMeta };
  }
  try {
    const tree = marshalDecode(raw);
    const info = rgssInfo(tree, raw.length);
    return {
      format: 'rgssmarshal', editable: true, json: tree,
      text: JSON.stringify(tree, null, 2),
      info,
      meta: Object.assign({}, baseMeta, {
        format: 'rgssmarshal', root: info.root, objectCount: info.objectCount, classNames: info.classNames
      })
    };
  } catch (e) {
    return {
      format: 'rgssmarshal', editable: false,
      reason: 'Marshal не декодируется: ' + (e && e.message ? e.message : String(e)),
      note: 'декодирование недоступно (неподдерживаемый тип или битый файл); доступны бэкап/восстановление',
      info: { bytes: st.size }, meta: baseMeta
    };
  }
}

const RENPY_NOTE = 'переменные в pickle не редактируются; доступны просмотр метаданных/бэкап/восстановление';

function inspectRenpySave(engine, abs, rel, st) {
  const mtime = st.mtime.toISOString();
  const baseMeta = { engine, size: st.size, mtime, rel };
  let raw;
  try { raw = fs.readFileSync(abs); } catch (e) {
    return { format: 'binary', editable: false, reason: 'не удалось прочитать файл: ' + (e.message || e), info: {}, meta: baseMeta };
  }
  let zip;
  try {
    zip = zipRead(raw);
  } catch (e) {
    return {
      format: 'binary', editable: false,
      reason: 'не zip-архив Ren\'Py: ' + (e.message || e),
      note: 'файл повреждён или не является .save',
      info: { bytes: st.size }, meta: baseMeta
    };
  }
  const byName = new Map();
  for (const e of zip.entries) byName.set(e.name, e);
  const entriesMeta = zip.entries.map(e => ({ name: e.name, size: e.size, compressedSize: e.compSize, method: e.method }));
  const meta = Object.assign({}, baseMeta, { format: 'renpyzip', entries: entriesMeta });
  const jsonEntry = byName.get('json');
  const logEntry = byName.get('log');
  const extraEntry = byName.get('extra_info');
  if (logEntry) meta.log = { size: logEntry.size, compressedSize: logEntry.compSize, method: logEntry.method };
  if (extraEntry) {
    const s = extraEntry.data.toString('utf8');
    try {
      const j = JSON.parse(s);
      meta.extra = j;
    } catch (e) {
      meta.extraText = s.slice(0, 4000);
    }
  }
  const info = {
    entries: zip.entries.map(e => e.name),
    hasJson: !!jsonEntry,
    hasLog: !!logEntry,
    hasScreenshot: byName.has('screenshot.png')
  };
  if (!jsonEntry) {
    return {
      format: 'renpyzip', editable: false,
      reason: 'в архиве нет записи json',
      note: RENPY_NOTE,
      info, meta, raw
    };
  }
  let json;
  try {
    json = JSON.parse(jsonEntry.data.toString('utf8'));
    if (json === null || typeof json !== 'object') throw new Error('ожидался объект или массив');
  } catch (e) {
    return {
      format: 'renpyzip', editable: false,
      reason: 'запись json не парсится: ' + (e.message || e),
      note: RENPY_NOTE,
      info, meta, raw
    };
  }
  meta.json = json;
  if (!Array.isArray(json)) {
    info.keys = Object.keys(json).slice(0, 30);
    info.saveName = json._save_name !== undefined ? json._save_name
      : (json.save_name !== undefined ? json.save_name
        : (json.saveName !== undefined ? json.saveName : (json.name !== undefined ? json.name : null)));
    info.time = json._time !== undefined ? json._time : (json.time !== undefined ? json.time : null);
  }
  return {
    format: 'renpyzip', editable: true, json,
    text: JSON.stringify(json, null, 2),
    info, meta, raw
  };
}

function inspectSave(engine, abs, rel, st) {
  if (engine === 'mv' || engine === 'mz') return inspectMvSave(engine, abs, rel, st);
  if (engine === 'rgss') return inspectRgssSave(engine, abs, rel, st);
  if (engine === 'renpy') return inspectRenpySave(engine, abs, rel, st);
  return inspectGenericSave(engine, abs, rel, st);
}

// ============================================================
// 6. Обход папок сохранений
// ============================================================
function dirsForEngine(engine) {
  switch (engine) {
    case 'mv':
    case 'mz':
      return [{ rel: 'save' }, { rel: 'www/save' }];
    case 'rgss':
      return [{ rel: '.' }, { rel: 'Data' }];
    case 'renpy':
      return [{ rel: 'game/saves' }];
    case 'wolf':
      return [{ rel: 'save' }, { rel: 'SaveData' }];
    case 'krkr':
      return [{ rel: 'savedata' }, { rel: 'save' }];
    case 'godot':
      return [{ rel: 'save' }, { rel: 'saves' }, { rel: 'userdata' }];
    case 'unity_mono':
    case 'unity_il2cpp':
      return [{ rel: 'save' }, { rel: 'saves' }, { rel: 'SaveData' }];
    case 'nw':
      return [{ rel: 'save' }, { rel: 'saves' }, { rel: 'SaveData' }];
    default:
      return [{ rel: 'save' }, { rel: 'saves' }, { rel: 'SaveData' }];
  }
}

function makeFilePredicate(engine) {
  if (engine === 'mv' || engine === 'mz') return (name) => /\.(rpgsave|rmmzsave)$/i.test(name);
  if (engine === 'rgss') return (name) => /^Save.*\.(rxdata|rvdata|rvdata2)$/i.test(name);
  if (engine === 'renpy') return (name) => /\.save$/i.test(name);
  return (name) => /\.(sav|save|json|dat|ksd|kdt|kep|lsd|lcd|asd|es3)$/i.test(name);
}

function makeRootPredicate(engine) {
  if (engine === 'mv' || engine === 'mz') return (name) => /\.(rpgsave|rmmzsave)$/i.test(name);
  if (engine === 'rgss') return (name) => /^Save.*\.(rxdata|rvdata|rvdata2)$/i.test(name);
  if (engine === 'renpy') return null;
  return (name) => /\.(sav|save|json|lsd|lcd)$/i.test(name);
}

function walkCollect(rootAbs, predicate, opts) {
  const out = [];
  const limit = Math.max(0, opts.limit | 0);
  if (!limit) return out;
  const seenDirs = new Set();
  function rec(dir, depth) {
    if (out.length >= limit) return;
    const dk = lowerPath(path.resolve(dir));
    if (seenDirs.has(dk)) return;
    seenDirs.add(dk);
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of ents) {
      if (out.length >= limit) return;
      if (d.isSymbolicLink()) continue;
      const abs = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (depth < opts.maxDepth) rec(abs, depth + 1);
      } else if (d.isFile()) {
        if (!predicate(d.name, abs, depth)) continue;
        if (!isInsideDir(opts.gameDir, abs)) continue;
        out.push({ abs, rel: toPosix(path.relative(opts.gameDir, abs)) });
      }
    }
  }
  rec(rootAbs, 0);
  return out;
}

function parseSlot(engine, rel) {
  const file = path.basename(rel);
  let m = /^file(\d+)\.(rpgsave|rmmzsave)$/i.exec(file);
  if (m) return Number(m[1]);
  m = /^Save[^0-9]*(\d+)/i.exec(file);
  if (m) return Number(m[1]);
  if (/^config\.(rpgsave|rmmzsave)$/i.test(file)) return 'config';
  if (/^global\.(rpgsave|rmmzsave)$/i.test(file)) return 'global';
  if (engine === 'renpy') return file.replace(/\.save$/i, '');
  m = /(\d+)/.exec(file);
  return m ? Number(m[1]) : null;
}

// Разрешённый относительный путь сохранения для движка (для restoreBackup).
function isAllowedRel(engine, rel) {
  if (typeof rel !== 'string' || !rel) return false;
  if (rel.indexOf('\0') >= 0 || rel.indexOf('\\') >= 0) return false;
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return false;
  const segs = rel.split('/');
  if (segs.some(s => !s || s === '.' || s === '..')) return false;

  if (engine === 'mv' || engine === 'mz') {
    if (segs.length === 1) return /\.(rpgsave|rmmzsave)$/i.test(segs[0]);
    if (segs.length === 2 && /^save$/i.test(segs[0])) return /\.(rpgsave|rmmzsave)$/i.test(segs[1]);
    if (segs.length === 3 && /^www$/i.test(segs[0]) && /^save$/i.test(segs[1])) return /\.(rpgsave|rmmzsave)$/i.test(segs[2]);
    return false;
  }
  if (engine === 'rgss') {
    if (segs.length === 1) return /^Save.*\.(rxdata|rvdata|rvdata2)$/i.test(segs[0]);
    if (segs.length === 2 && /^Data$/i.test(segs[0])) return /^Save.*\.(rxdata|rvdata|rvdata2)$/i.test(segs[1]);
    return false;
  }
  if (engine === 'renpy') {
    return segs.length === 3 && /^game$/i.test(segs[0]) && /^saves$/i.test(segs[1]) && /\.save$/i.test(segs[2]);
  }
  if (segs.length === 1) return /\.(sav|save|json|lsd|lcd)$/i.test(segs[0]);
  if (segs.length <= 3 && /^(save|saves|SaveData|savedata|SaveGames|userdata)$/i.test(segs[0])) {
    return /\.(sav|save|json|dat|ksd|kdt|kep|lsd|lcd|asd|es3)$/i.test(segs[segs.length - 1]);
  }
  return false;
}

// ============================================================
// 7. Сборка нового содержимого при записи
// ============================================================
function normalizePayloadJson(payload) {
  if (payload.json !== undefined) return payload.json;
  if (typeof payload.text === 'string') {
    try {
      return JSON.parse(payload.text.replace(/^\uFEFF/, ''));
    } catch (e) {
      throw new Error('payload.text — невалидный JSON: ' + (e.message || e));
    }
  }
  throw new Error('нужен payload.json или payload.text');
}

function encodePayload(engine, format, cur, payload) {
  const json = normalizePayloadJson(payload);
  const requireContainer = () => {
    if (json === null || typeof json !== 'object') throw new Error('payload.json должен быть объектом или массивом');
  };
  switch (format) {
    case 'json': {
      requireContainer();
      const isMv = (engine === 'mv' || engine === 'mz');
      const text = isMv ? JSON.stringify(json) : JSON.stringify(json, null, 2);
      return { bytes: Buffer.from(text, 'utf8'), format };
    }
    case 'lzjson': {
      requireContainer();
      const text = lzstring.compressToBase64(JSON.stringify(json));
      if (!text) throw new Error('LZString: не удалось сжать JSON');
      return { bytes: Buffer.from(text, 'utf8'), format };
    }
    case 'rgssmarshal': {
      return { bytes: marshalEncode(json), format };
    }
    case 'renpyzip': {
      requireContainer();
      if (!cur || !Buffer.isBuffer(cur.raw)) throw new Error('нет исходного zip для пересборки');
      const zip = zipRead(cur.raw);
      let replaced = false;
      const entries = zip.entries.map(e => {
        if (e.name === 'json') {
          replaced = true;
          return { name: e.name, data: Buffer.from(JSON.stringify(json), 'utf8') };
        }
        return { name: e.name, data: e.data };
      });
      if (!replaced) throw new Error('в архиве нет записи json');
      return { bytes: zipWrite(entries), format };
    }
    default:
      throw new Error('формат "' + format + '" не поддерживает запись');
  }
}

// ============================================================
// 8. Редактор
// ============================================================
function resolveGameDirs(gameExe) {
  if (typeof gameExe !== 'string' || !gameExe.trim()) return null;
  const abs = path.resolve(gameExe.trim());
  const st = safeStat(abs);
  if (st && st.isDirectory()) return { exe: abs, gameDir: abs };
  const gameDir = path.dirname(abs);
  if (!isDir(gameDir)) return null;
  return { exe: abs, gameDir };
}

function defaultBackupDir() {
  return path.join(__dirname, '..', 'data', 'savebackups');
}

class SaveEditor {
  constructor(opts) {
    opts = opts || {};
    this.backupDir = path.resolve(String(opts.backupDir || defaultBackupDir()));
    this.now = typeof opts.now === 'function' ? opts.now
      : (typeof opts.now === 'number' ? () => opts.now : Date.now);
    const mf = Number(opts.maxFileBytes);
    this.maxFileBytes = (Number.isFinite(mf) && mf > 0) ? Math.floor(mf) : DEFAULT_MAX_FILE_BYTES;
    const me = Number(opts.maxEntries);
    this.maxEntries = (Number.isFinite(me) && me > 0) ? Math.floor(me) : DEFAULT_MAX_ENTRIES;
  }

  // ---- список сохранений ----
  list(gameExe, opts) {
    opts = opts || {};
    const det = detectEngineInfo(gameExe);
    const engine = det.engine;
    const gd = resolveGameDirs(gameExe);
    if (!gd) {
      return { ok: false, error: 'каталог игры не найден', engine, gameDir: null, dirs: [], saves: [] };
    }
    const gameDir = gd.gameDir;
    const optMax = Number(opts.maxEntries);
    const limit = (Number.isFinite(optMax) && optMax > 0) ? Math.floor(optMax) : this.maxEntries;
    const seen = new Set();
    const saves = [];
    const dirs = [];
    let truncated = false;

    const addFile = (abs, rel) => {
      if (saves.length >= limit) { truncated = true; return false; }
      const key = lowerPath(abs);
      if (seen.has(key)) return false;
      seen.add(key);
      const st = safeStat(abs);
      if (!st || !st.isFile()) return false;
      if (!isInsideDir(gameDir, abs)) return false;
      const relPosix = toPosix(rel);
      if (!isAllowedRel(engine, relPosix)) return false;
      if (st.size > this.maxFileBytes) {
        saves.push({
          id: makeId(relPosix),
          slot: parseSlot(engine, relPosix),
          file: path.basename(relPosix),
          rel: relPosix,
          size: st.size,
          mtime: st.mtime.toISOString(),
          format: 'binary',
          editable: false,
          info: { bytes: st.size },
          note: 'файл больше лимита ' + this.maxFileBytes + ' байт'
        });
        return true;
      }
      const insp = inspectSave(engine, abs, relPosix, st);
      const entry = {
        id: makeId(relPosix),
        slot: parseSlot(engine, relPosix),
        file: path.basename(relPosix),
        rel: relPosix,
        size: st.size,
        mtime: st.mtime.toISOString(),
        format: insp.format,
        editable: !!insp.editable,
        info: insp.info || {}
      };
      if (insp.note || insp.reason) entry.note = insp.note || insp.reason;
      saves.push(entry);
      return true;
    };

    for (const spec of dirsForEngine(engine)) {
      const dirAbs = spec.rel === '.' ? gameDir : path.join(gameDir, spec.rel);
      const exists = isDir(dirAbs);
      let count = 0;
      if (exists) {
        const maxDepth = (engine === 'mv' || engine === 'mz' || engine === 'rgss' || engine === 'renpy') ? 0 : 2;
        const pred = makeFilePredicate(engine);
        const found = walkCollect(dirAbs, pred, { maxDepth, limit: Math.max(0, limit - saves.length), gameDir });
        for (const f of found) {
          if (addFile(f.abs, f.rel)) count++;
        }
      }
      dirs.push({ rel: spec.rel, path: dirAbs, exists, count });
    }

    // Файлы в корне игры (плоские раскладки / типовые для движка).
    const rootPred = makeRootPredicate(engine);
    if (rootPred) {
      let ents = [];
      try { ents = fs.readdirSync(gameDir, { withFileTypes: true }); } catch (e) { ents = []; }
      ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const d of ents) {
        if (saves.length >= limit) { truncated = true; break; }
        if (!d.isFile() || d.isSymbolicLink()) continue;
        if (!rootPred(d.name)) continue;
        addFile(path.join(gameDir, d.name), d.name);
      }
    }

    saves.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const res = { ok: true, engine, rgssVersion: det.rgssVersion, gameDir, dirs, saves };
    if (truncated) res.truncated = true;
    return res;
  }

  // ---- чтение сохранения ----
  read(gameExe, id, opts) {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'нужен id сохранения' };
    const listed = this.list(gameExe);
    if (!listed.ok) return listed;
    const save = listed.saves.find(s => s.id === id);
    if (!save) return { ok: false, error: 'сохранение не найдено (id не из списка)', code: 'not_found' };
    const gd = resolveGameDirs(gameExe);
    if (!gd) return { ok: false, error: 'каталог игры не найден' };
    const abs = path.resolve(gd.gameDir, save.rel);
    if (!isInsideDir(gd.gameDir, abs) || !isAllowedRel(listed.engine, save.rel)) {
      return { ok: false, error: 'путь вне каталога игры' };
    }
    const st = safeStat(abs);
    if (!st || !st.isFile()) return { ok: false, error: 'файл сохранения не найден' };
    if (st.size > this.maxFileBytes) {
      return { ok: false, error: 'файл больше лимита', size: st.size, limit: this.maxFileBytes };
    }
    const insp = inspectSave(listed.engine, abs, save.rel, st);
    const meta = Object.assign({}, insp.meta, {
      engine: listed.engine,
      format: insp.format,
      size: st.size,
      mtime: st.mtime.toISOString(),
      rel: save.rel,
      info: insp.info || {}
    });
    const result = {
      ok: true,
      save: Object.assign({}, save, { size: st.size, mtime: st.mtime.toISOString() }),
      format: insp.format,
      editable: !!insp.editable,
      meta
    };
    if (insp.reason) result.reason = insp.reason;
    if (insp.note) result.note = insp.note;
    if (insp.json !== undefined) result.json = insp.json;
    if (insp.text !== undefined) result.text = insp.text;
    return result;
  }

  // ---- запись сохранения ----
  write(gameExe, id, payload, opts) {
    if (typeof id !== 'string' || !id) return { ok: false, error: 'нужен id сохранения' };
    if (!payload || typeof payload !== 'object') return { ok: false, error: 'нужен payload {json|text}' };
    const listed = this.list(gameExe);
    if (!listed.ok) return listed;
    const save = listed.saves.find(s => s.id === id);
    if (!save) return { ok: false, error: 'сохранение не найдено (id не из списка)', code: 'not_found' };
    const gd = resolveGameDirs(gameExe);
    if (!gd) return { ok: false, error: 'каталог игры не найден' };
    const abs = path.resolve(gd.gameDir, save.rel);
    if (!isInsideDir(gd.gameDir, abs) || !isAllowedRel(listed.engine, save.rel)) {
      return { ok: false, error: 'путь вне разрешённых файлов игры' };
    }
    const st = safeStat(abs);
    if (!st || !st.isFile()) return { ok: false, error: 'файл сохранения не найден' };
    if (st.size > this.maxFileBytes) return { ok: false, error: 'файл больше лимита', size: st.size, limit: this.maxFileBytes };

    // 1. Текущий файл должен быть редактируемым (формат определяется по содержимому).
    const cur = inspectSave(listed.engine, abs, save.rel, st);
    if (!cur.editable) {
      return {
        ok: false,
        error: 'формат не поддерживает редактирование',
        format: cur.format,
        reason: cur.reason || cur.note || 'not editable'
      };
    }

    // 2. Собираем новое содержимое и проверяем лимит до бэкапа/записи.
    let out;
    try {
      out = encodePayload(listed.engine, cur.format, cur, payload);
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e), format: cur.format };
    }
    if (!out || !Buffer.isBuffer(out.bytes)) return { ok: false, error: 'внутренняя ошибка: нет данных для записи' };
    if (out.bytes.length > this.maxFileBytes) {
      return { ok: false, error: 'новый файл больше лимита', size: out.bytes.length, limit: this.maxFileBytes };
    }

    // 3. Обязательный бэкап текущего файла. Не удался — оригинал не трогаем.
    const bak = this._backupFile(gameExe, save.rel, abs);
    if (!bak.ok) {
      return { ok: false, error: 'не удалось создать бэкап: ' + (bak.error || ''), code: 'backup_failed' };
    }

    // 4. Атомарная запись tmp + rename.
    try {
      this._atomicWrite(abs, out.bytes);
    } catch (e) {
      return { ok: false, error: 'ошибка записи: ' + (e.message || e), backup: bak.rel, backupPath: bak.abs };
    }

    const st2 = safeStat(abs);
    return {
      ok: true,
      id: save.id,
      rel: save.rel,
      backup: bak.rel,
      backupPath: bak.abs,
      size: st2 ? st2.size : out.bytes.length,
      format: out.format || cur.format
    };
  }

  // ---- список бэкапов игры ----
  listBackups(gameExe) {
    const key = exeKey(gameExe);
    const keyRoot = path.join(this.backupDir, key);
    const backups = [];
    if (!isDir(keyRoot)) return { ok: true, key, backups };
    let tsNames = [];
    try {
      tsNames = fs.readdirSync(keyRoot, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.isSymbolicLink())
        .map(d => d.name)
        .sort()
        .reverse();
    } catch (e) {
      return { ok: true, key, backups };
    }
    for (const ts of tsNames) {
      if (backups.length >= 500) break;
      const tsAbs = path.join(keyRoot, ts);
      const files = [];
      const rec = (dir, relPrefix, depth) => {
        if (depth > 8 || files.length >= 500) return;
        let ents;
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
        ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const d of ents) {
          if (d.isSymbolicLink()) continue;
          const abs = path.join(dir, d.name);
          const rel = relPrefix ? relPrefix + '/' + d.name : d.name;
          if (d.isDirectory()) rec(abs, rel, depth + 1);
          else if (d.isFile()) {
            if (rel === '_meta.json') continue;
            files.push({ abs, rel });
          }
        }
      };
      rec(tsAbs, '', 0);
      for (const f of files) {
        if (backups.length >= 500) break;
        const st = safeStat(f.abs);
        backups.push({
          rel: key + '/' + ts + '/' + f.rel,
          ts,
          file: path.basename(f.rel),
          relPath: f.rel,
          size: st ? st.size : 0,
          mtime: st ? st.mtime.toISOString() : null
        });
      }
    }
    return { ok: true, key, backups };
  }

  // ---- восстановление из бэкапа ----
  restoreBackup(gameExe, backupRef, opts) {
    const gd = resolveGameDirs(gameExe);
    if (!gd) return { ok: false, error: 'каталог игры не найден' };
    let ref = backupRef;
    if (ref && typeof ref === 'object') ref = ref.rel || ref.backup || ref.path || '';
    if (typeof ref !== 'string' || !ref.trim()) return { ok: false, error: 'нужен путь бэкапа' };
    ref = ref.trim();

    const det = detectEngineInfo(gameExe);
    const key = exeKey(gameExe);
    const keyRoot = path.resolve(this.backupDir, key);
    let candidate;
    let relInsideKey;

    if (path.isAbsolute(ref)) {
      candidate = path.resolve(ref);
      if (!isInsideDir(this.backupDir, candidate) || !isInsideDir(keyRoot, candidate)) {
        return { ok: false, error: 'бэкап вне каталога бэкапов игры' };
      }
      relInsideKey = toPosix(path.relative(keyRoot, candidate));
    } else {
      let r = toPosix(ref).replace(/^\/+/, '');
      if (r.startsWith(key + '/')) r = r.slice(key.length + 1);
      const segs = r.split('/');
      if (!r || segs.some(s => !s || s === '.' || s === '..')) {
        return { ok: false, error: 'некорректный путь бэкапа' };
      }
      candidate = path.resolve(keyRoot, r);
      if (!isInsideDir(keyRoot, candidate) || !isInsideDir(this.backupDir, candidate)) {
        return { ok: false, error: 'бэкап вне каталога бэкапов игры' };
      }
      relInsideKey = toPosix(path.relative(keyRoot, candidate));
    }

    const parts = relInsideKey.split('/');
    if (parts.length < 2) return { ok: false, error: 'путь бэкапа должен быть <ts>/<rel>' };
    const rel = parts.slice(1).join('/');
    if (!isAllowedRel(det.engine, rel)) {
      return { ok: false, error: 'файл не входит в разрешённые сохранения для движка ' + det.engine };
    }
    const stSrc = safeStat(candidate);
    if (!stSrc || !stSrc.isFile()) return { ok: false, error: 'файл бэкапа не найден' };
    if (stSrc.size > this.maxFileBytes) return { ok: false, error: 'бэкап больше лимита' };

    const targetAbs = path.resolve(gd.gameDir, rel);
    if (!isInsideDir(gd.gameDir, targetAbs)) return { ok: false, error: 'цель вне каталога игры' };

    // Бэкап текущего файла (второй бэкап) перед восстановлением.
    let backup2 = null;
    const stT = safeStat(targetAbs);
    if (stT && stT.isFile()) {
      const b = this._backupFile(gameExe, rel, targetAbs);
      if (!b.ok) return { ok: false, error: 'не удалось создать бэкап текущего файла: ' + (b.error || '') };
      backup2 = b.rel;
    }

    let data;
    try { data = fs.readFileSync(candidate); } catch (e) {
      return { ok: false, error: 'не удалось прочитать бэкап: ' + (e.message || e) };
    }
    try {
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      this._atomicWrite(targetAbs, data);
    } catch (e) {
      return { ok: false, error: 'ошибка восстановления: ' + (e.message || e), backup: backup2 };
    }
    return {
      ok: true,
      restored: rel,
      from: toPosix(path.relative(this.backupDir, candidate)),
      backup: backup2,
      size: data.length
    };
  }

  // ---- внутренние помощники ----
  _limits() { return { maxFileBytes: this.maxFileBytes, maxEntries: this.maxEntries }; }

  _newTs(keyRoot) {
    let d;
    try { d = new Date(this.now()); } catch (e) { d = new Date(); }
    if (Number.isNaN(d.getTime())) d = new Date();
    const base = d.toISOString().replace(/[:.]/g, '-'); // 2027-01-02T10-00-00-000Z
    let ts = base;
    let n = 1;
    while (safeStat(path.join(keyRoot, ts))) {
      n++;
      ts = base + '-' + n;
      if (n > 1000) { ts = base + '-' + Date.now(); break; }
    }
    return ts;
  }

  _backupFile(gameExe, rel, abs) {
    try {
      const key = exeKey(gameExe);
      const keyRoot = path.join(this.backupDir, key);
      if (!isInsideDir(this.backupDir, keyRoot)) return { ok: false, error: 'backupDir недоступен' };
      fs.mkdirSync(keyRoot, { recursive: true });
      const ts = this._newTs(keyRoot);
      const tsDir = path.join(keyRoot, ts);
      // rel всегда относительный posix-путь разрешённого файла (.. запрещены).
      const segs = toPosix(rel).split('/');
      if (!segs.length || segs.some(s => !s || s === '.' || s === '..')) return { ok: false, error: 'некорректный rel' };
      const dst = path.join(tsDir, ...segs);
      if (!isInsideDir(keyRoot, dst)) return { ok: false, error: 'путь бэкапа вне каталога' };
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(abs, dst);
      // Проверяем, что копия действительно создана и совпадает по содержимому.
      const s1 = safeStat(abs);
      const s2 = safeStat(dst);
      if (!s1 || !s2 || !s2.isFile() || s1.size !== s2.size) {
        return { ok: false, error: 'копия бэкапа не создана или неполная' };
      }
      if (sha1File(abs) !== sha1File(dst)) {
        return { ok: false, error: 'бэкап повреждён (хеш не совпал)' };
      }
      try {
        fs.writeFileSync(path.join(tsDir, '_meta.json'), JSON.stringify({
          gameExe: String(gameExe), rel: toPosix(rel), size: s1.size,
          createdAt: new Date(this.now()).toISOString(),
          mtime: s1.mtime.toISOString()
        }, null, 2));
      } catch (e) { /* метаданные не критичны */ }
      return { ok: true, rel: toPosix(path.relative(this.backupDir, dst)), abs: dst, ts };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  _atomicWrite(abs, buf) {
    const dir = path.dirname(abs);
    const tmp = path.join(dir, '.' + path.basename(abs) + '.ot-tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'));
    try {
      fs.writeFileSync(tmp, buf, { flag: 'wx' });
      fs.renameSync(tmp, abs);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* нет временного файла */ }
      throw e;
    }
  }
}

function createSaveEditor(opts) {
  return new SaveEditor(opts);
}

// ---- синглтон по умолчанию (backupDir = <repo>/data/savebackups) ----
let defaultEditor = null;
function getDefaultEditor() {
  if (!defaultEditor) defaultEditor = createSaveEditor({ backupDir: defaultBackupDir() });
  return defaultEditor;
}

const api = {
  createSaveEditor,
  SaveEditor,
  marshalDecode,
  marshalEncode,
  MarshalError,
  // функции-синглтоны
  list: (gameExe, opts) => getDefaultEditor().list(gameExe, opts),
  read: (gameExe, id, opts) => getDefaultEditor().read(gameExe, id, opts),
  write: (gameExe, id, payload, opts) => getDefaultEditor().write(gameExe, id, payload, opts),
  listBackups: (gameExe) => getDefaultEditor().listBackups(gameExe),
  restoreBackup: (gameExe, ref, opts) => getDefaultEditor().restoreBackup(gameExe, ref, opts),
  // для тестов/родителя
  _internal: {
    zipRead, zipWrite, crc32,
    isAllowedRel, parseSlot, makeId, exeKey,
    extractMvInfo, inspectSave, encodePayload, resolveGameDirs
  }
};

module.exports = api;
