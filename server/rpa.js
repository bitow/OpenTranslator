'use strict';
// Чтение текста Ren'Py-игр из archive.rpa (*.rpa) и скомпилированных .rpyc.
// RPA-3.0: заголовок "RPA-3.0 <hex offset> <hex key>\n", индекс — zlib(pickle(dict)),
// данные XOR-ятся ключом (4 байта LE по кругу). .rpyc: "RENPY RPC2" + таблица
// слотов (slot, offset, len) → zlib(pickle AST). Строки достаём из pickle-потока
// минимальным VM (BINUNICODE/SHORT_BINUNICODE/...), без классов Ren'Py.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MARK = { mark: true };
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]/;

// Минимальный pickle-интерпретатор: собирает все строки (unicode/bytes) и не падает
// на незнакомых объектах (GLOBAL/REDUCE/BUILD → заглушки).
function pickleStrings(buf) {
  const out = [];
  let s = [];
  const stack = [];
  const push = v => stack.push(v);
  const pop = () => stack.pop();
  const popMark = () => { const k = stack.lastIndexOf(MARK); const items = k < 0 ? stack.splice(0) : stack.splice(k + 1); if (k >= 0) stack.length = k; return items; };
  const str = (b) => { const t = b.toString('utf8'); s.push(t); return t; };
  let i = 0;
  const n = buf.length;
  const u32 = () => { const v = buf.readUInt32LE(i); i += 4; return v; };
  outer: while (i < n) {
    const op = buf[i++];
    switch (op) {
      case 0x80: i += 1; break;                    // PROTO
      case 0x95: i += 8; break;                    // FRAME
      case 0x28: push(MARK); break;                // MARK
      case 0x7d: push({}); break;                  // EMPTY_DICT
      case 0x5d: push([]); break;                  // EMPTY_LIST
      case 0x74: { const it = popMark(); push(it); break; }  // TUPLE
      case 0x85: push([pop()]); break;
      case 0x86: { const a = pop(), b = pop(); push([b, a]); break; }
      case 0x87: { const a = pop(), b = pop(), c = pop(); push([c, b, a]); break; }
      case 0x71: i += 1; break;                    // BINPUT
      case 0x72: i += 4; break;                    // LONG_BINPUT
      case 0x70: while (i < n && buf[i++] !== 0x0a) { } break; // PUT (py2)
      case 0x94: break;                            // MEMOIZE
      case 0x67: i += 1; break;                    // GET (py2)
      case 0x68: i += 1; break;                    // BINGET
      case 0x6a: i += 4; break;                    // LONG_BINGET
      case 0x58: { const len = u32(); push(str(buf.slice(i, i + len))); i += len; break; }
      case 0x8c: { const len = buf[i++]; push(str(buf.slice(i, i + len))); i += len; break; }
      case 0x8d: { const len = Number(buf.readBigUInt64LE(i)); i += 8; push(str(buf.slice(i, i + len))); i += len; break; }
      case 0x43: { const len = buf[i++]; push(buf.slice(i, i + len)); i += len; break; }  // SHORT_BINBYTES
      case 0x42: { const len = u32(); push(buf.slice(i, i + len)); i += len; break; }       // BINBYTES
      case 0x55: { const len = buf[i++]; push(str(buf.slice(i, i + len))); i += len; break; } // SHORT_BINSTRING
      case 0x54: { const len = u32(); push(str(buf.slice(i, i + len))); i += len; break; }     // BINSTRING
      case 0x53: { while (i < n && buf[i++] !== 0x0a) { } push(0); break; }                    // INT
      case 0x4b: push(buf[i]); i += 1; break;
      case 0x4d: push(buf.readUInt16LE(i)); i += 2; break;
      case 0x4a: push(buf.readInt32LE(i)); i += 4; break;
      case 0x8a: { const len = buf[i++]; i += len; push(0); break; }
      case 0x8b: { const len = u32(); i += len; push(0); break; }
      case 0x4e: push(null); break;
      case 0x88: case 0x89: push(op === 0x88); break;
      case 0x75: { const it = popMark(); const d = pop(); if (d && typeof d === 'object') for (let k = 0; k + 1 < it.length; k += 2) d[it[k]] = it[k + 1]; break; } // SETITEMS
      case 0x73: { const v = pop(), k = pop(), d = pop(); if (d && typeof d === 'object') d[k] = v; push(d); break; }
      case 0x61: { const v = pop(), l = pop(); if (Array.isArray(l)) l.push(v); push(l); break; }
      case 0x65: { const it = popMark(); const l = pop(); if (Array.isArray(l)) l.push(...it); push(l); break; }
      case 0x64: popMark(); push({}); break;       // DICT
      case 0x6c: { const it = popMark(); push(it); break; } // LIST
      case 0x30: pop(); break;                     // POP
      case 0x31: popMark(); break;                 // POP_MARK
      case 0x63: { while (i < n && buf[i++] !== 0x0a) { } while (i < n && buf[i++] !== 0x0a) { } push({ cls: 1 }); break; } // GLOBAL
      case 0x52: push({ obj: pop() }); break;      // REDUCE
      case 0x81: { pop(); push({}); break; }       // NEWOBJ
      case 0x62: { pop(); push(pop()); break; }    // BUILD
      case 0x6f: popMark(); push({}); break;       // OBJ
      case 0x69: { while (i < n && buf[i++] !== 0x0a) { } while (i < n && buf[i++] !== 0x0a) { } popMark(); push({}); break; } // INST
      case 0x2e: break outer;                      // STOP
      default: break;                              // неизвестный — пропускаем байт
    }
  }
  return s;
}

// RPA: индекс → {имя: [[offset, length, prefix], ...]}
function readRpa(file) {
  const buf = fs.readFileSync(file);
  const nl = buf.indexOf(0x0a);
  if (nl < 0) return null;
  const hdr = buf.slice(0, nl).toString('latin1');
  const m = /^RPA-(3\.0|2\.0) ([0-9a-fA-F]+)(?: ([0-9a-fA-F]+))?/.exec(hdr);
  if (!m) return null;
  const idxOff = parseInt(m[2], 16);
  const key = m[3] ? parseInt(m[3], 16) : 0;
  let raw;
  try { raw = zlib.inflateSync(buf.slice(idxOff)); } catch (e) { return null; }
  // Битый pickle-индекс может бросить RangeError на чтении за границей —
  // это «не RPA», а не падение вызывающего кода. И индекс обязан быть объектом.
  let idx = null;
  try { idx = pickleIndex(raw); } catch (e) { idx = null; }
  if (!idx || typeof idx !== 'object' || Array.isArray(idx)) return null;
  const keyBytes = [key & 0xff, (key >> 8) & 0xff, (key >> 16) & 0xff, (key >>> 24) & 0xff];
  return {
    names: () => Object.keys(idx),
    read(name) {
      const list = idx[name];
      if (!Array.isArray(list)) return null;
      const chunks = [];
      for (const d of list) {
        let off = d[0], len = d[1];
        // : d[2] — bytes (Buffer) из pickle; не гоняем через String().
        const prefix = d.length > 2 && d[2] ? (Buffer.isBuffer(d[2]) ? d[2] : Buffer.from(String(d[2]), 'latin1')) : null;
        off = (off ^ key) >>> 0; len = (len ^ key) >>> 0;
        // : RPA-3.0: start — первые байты файла (prefix), которых нет в архиве
        // по offset; в архиве лежит data[len(prefix):] длиной dlen-len(prefix)
        // (dlen — полная длина). Раньше первые байты читаемого куска просто
        // заменялись префиксом — файл терял байты после префикса.
        const plen = prefix ? prefix.length : 0;
        let data;
        if (plen) {
          const restLen = Math.max(0, len - plen);
          data = Buffer.concat([prefix, buf.slice(off, off + restLen)]);
        } else {
          data = buf.slice(off, off + len);
        }
        chunks.push(data);
      }
      return chunks.length ? Buffer.concat(chunks) : null;
    }
  };
}

// Индекс RPA — pickle-dict {name(str): [(offset,len,prefix), ...]}.
// Разбираем тем же стековым проходом, но с восстановлением структур.
function pickleIndex(buf) {
  const stack = []; let memo = {}; let i = 0; const n = buf.length;
  const push = v => stack.push(v), pop = () => stack.pop();
  const popMark = () => { const k = stack.lastIndexOf(MARK); const items = k < 0 ? stack.splice(0) : stack.splice(k + 1); if (k >= 0) stack.length = k; return items; };
  const str = (b, latin) => latin ? b.toString('latin1') : b.toString('utf8');
  const u32 = () => { const v = buf.readUInt32LE(i); i += 4; return v; };
  const readLine = () => { const st = i; while (i < n && buf[i] !== 0x0a) i++; const s = buf.slice(st, i); i++; return s; };
  while (i < n) {
    const op = buf[i++];
    switch (op) {
      case 0x80: i += 1; break;
      case 0x95: i += 8; break;
      case 0x28: push(MARK); break;
      case 0x7d: push({}); break;
      case 0x5d: push([]); break;
      case 0x74: push(popMark()); break;
      case 0x85: push([pop()]); break;
      case 0x86: { const a = pop(), b = pop(); push([b, a]); break; }
      case 0x87: { const a = pop(), b = pop(), c = pop(); push([c, b, a]); break; }
      case 0x94: memo[Object.keys(memo).length] = stack[stack.length - 1]; break;
      case 0x71: { const k = buf[i++]; memo[k] = stack[stack.length - 1]; break; }
      case 0x72: { const k = u32(); memo[k] = stack[stack.length - 1]; break; }
      case 0x68: push(memo[buf[i++]]); break;
      case 0x6a: push(memo[u32()]); break;
      case 0x67: { const k = parseInt(readLine().toString(), 10); push(memo[k]); break; }
      case 0x58: { const len = u32(); push(str(buf.slice(i, i + len))); i += len; break; }
      case 0x8c: { const len = buf[i++]; push(str(buf.slice(i, i + len))); i += len; break; }
      case 0x8d: { const len = Number(buf.readBigUInt64LE(i)); i += 8; push(str(buf.slice(i, i + len))); i += len; break; }
      case 0x43: { const len = buf[i++]; push(buf.slice(i, i + len)); i += len; break; }
      case 0x42: { const len = u32(); push(buf.slice(i, i + len)); i += len; break; }
      case 0x55: { const len = buf[i++]; push(str(buf.slice(i, i + len), true)); i += len; break; }
      case 0x54: { const len = u32(); push(str(buf.slice(i, i + len), true)); i += len; break; }
      case 0x53: push(parseInt(readLine().toString(), 10)); break;
      case 0x4b: push(buf[i]); i += 1; break;
      case 0x4d: push(buf.readUInt16LE(i)); i += 2; break;
      case 0x4a: push(buf.readInt32LE(i)); i += 4; break;
      case 0x8a: { const len = buf[i++]; let v = 0; for (let k = 0; k < len; k++) v += buf[i + k] * Math.pow(256, k); i += len; push(v); break; }
      case 0x8b: { const len = u32(); let v = 0; for (let k = 0; k < Math.min(len, 6); k++) v += buf[i + k] * Math.pow(256, k); i += len; push(v); break; }
      case 0x4e: push(null); break;
      case 0x75: { const it = popMark(); const d = pop(); if (d && typeof d === 'object') for (let k = 0; k + 1 < it.length; k += 2) d[it[k]] = it[k + 1]; push(d); break; }
      case 0x73: { const v = pop(), k = pop(), d = pop(); if (d && typeof d === 'object') d[k] = v; push(d); break; }
      case 0x65: { const it = popMark(); const l = pop(); if (Array.isArray(l)) l.push(...it); push(l); break; }
      case 0x61: { const v = pop(), l = pop(); if (Array.isArray(l)) l.push(v); push(l); break; }
      case 0x64: popMark(); push({}); break;
      case 0x30: pop(); break;
      case 0x31: popMark(); break;
      case 0x2e: return (stack.length ? stack[stack.length - 1] : null);
      default: break;
    }
  }
  return stack.length ? stack[stack.length - 1] : null;
}

// .rpyc → строки (zlib-слоты → pickleStrings)
function rpycStrings(buf) {
  const res = [];
  const HDR = Buffer.from('RENPY RPC2');
  if (buf.length < 16 || buf.indexOf(HDR) !== 0) return res;
  let pos = 10;
  const slots = [];
  while (pos + 12 <= buf.length) {
    const slot = buf.readUInt32LE(pos), start = buf.readUInt32LE(pos + 4), len = buf.readUInt32LE(pos + 8);
    pos += 12;
    if (slot === 0) break;
    slots.push([start, len]);
  }
  for (const [start, len] of slots) {
    try {
      const raw = zlib.inflateSync(buf.slice(start, start + len));
      for (const s of pickleStrings(raw)) res.push(s);
    } catch (e) { /* слот не zlib/pickle — пропускаем */ }
  }
  return res;
}

// Текст для перевода из всех *.rpa в папке game/ (или рядом с exe): CJK-строки
// диалогов, отфильтрованные от технических идентификаторов.
function rpaDialogueStrings(gameDir, cap, mode) {
  const out = [];
  const seen = new Set();
  const limit = cap || 200000;
  const isEn = mode === 'en';
  const okStr = (v) => isEn
    ? (v.length >= 4 && v.length <= 600 && !CJK.test(v) && !/[\u0400-\u04ff]/.test(v) && /[A-Za-z]{2,}/.test(v) && /\s/.test(v) && !/^[a-z0-9_\/.\\-]+$/i.test(v)
      // отсекаем код/выражения из .rpyc (persistent.x = ..., im.MatrixColor(...), условия)
      && !/[(){};=]/.test(v) && !/^(persistent|renpy|store|config|im|gui|audio|ui|preferences)\b/.test(v))
    : (v.length >= 2 && v.length <= 2000 && CJK.test(v) && !/^[\w\s\.\/\\:-]+$/.test(v));
  const dirs = [path.join(gameDir, 'game'), gameDir];
  const files = [];
  for (const d of dirs) {
    let ents = [];
    try { ents = fs.readdirSync(d); } catch (e) { continue; }
    for (const f of ents) if (/\.rpa$/i.test(f)) files.push(path.join(d, f));
  }
  if (!files.length) return out;
  for (const f of files) {
    if (out.length >= limit) break;
    let arc = null;
    try { arc = readRpa(f); } catch (e) { arc = null; }
    if (!arc) continue;
    for (const nm of arc.names()) {
      if (out.length >= limit) break;
      if (!/\.rpyc$/i.test(nm)) continue;
      let data = null;
      try { data = arc.read(nm); } catch (e) { data = null; }
      if (!data) continue;
      for (const t of rpycStrings(data)) {
        if (out.length >= limit) break;
        const v = String(t || '').trim();
        if (!okStr(v)) continue;
        if (seen.has(v)) continue;
        seen.add(v); out.push(v);
      }
    }
  }
  return out;
}

module.exports = { readRpa, rpycStrings, rpaDialogueStrings, pickleStrings, pickleIndex };
