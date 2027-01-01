'use strict';
// Чтение текста Ren'Py-игр из archive.rpa (*.rpa) и скомпилированных .rpyc.
// RPA-3.0/3.1/3.2/2.0: заголовок "RPA-3.x <hex offset> <hex key>\n",
// индекс — zlib(pickle(dict)), данные XOR-ятся ключом (4 байта LE по кругу).
// RPA-4.0 явно не поддерживается (типизированная ошибка 'unsupported').
// .rpyc: "RENPY RPC2" + таблица слотов (slot, offset, len) → zlib(pickle AST).
// Строки достаём из pickle-потока минимальным VM (BINUNICODE/...), без классов.
//
// 0.90-защита (аудит 090-fm P1-5):
//   - ленивое чтение: в память грузится только индекс; данные записей —
//     чтение по fd по требованию (файл 1–2 ГБ не читается целиком);
//   - проверка границ: offset/length индекса сверяются с размером файла,
//     длина данных — с заявленной; выход за файл → ошибка 'corrupt';
//   - pickle-словарь — Object.create(null) + defineProperty (ключ __proto__
//     не меняет прототип), лимиты глубины/стека/memo/строк;
//   - ошибки типизированы: code='corrupt' | 'unsupported' | 'too_large'.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MARK = { mark: true };
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]/;

// RPA-3.2/3.1 — тот же формат, что 3.0 (offset/len XOR key + start-префикс);
// 2.0 — без ключа (key=0). 4.0 — отдельный формат, не поддерживаем.
const RPA_HDR_RE = /^RPA-(3\.[0-2]|2\.0) ([0-9a-fA-F]+)(?: ([0-9a-fA-F]+))?/;

function rpaError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Прочитать ровно len байт по абсолютной позиции (fd уже открыт).
function readFull(fd, buf, off, len, pos) {
  let got = 0;
  while (got < len) {
    const n = fs.readSync(fd, buf, off + got, len - got, pos + got);
    if (n <= 0) break;
    got += n;
  }
  if (got !== len) throw rpaError('corrupt', 'RPA: неожиданный конец файла (нужно ' + len + ', прочитано ' + got + ')');
}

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
  const u32 = () => { if (i + 4 > n) throw new Error('pickle: конец буфера'); const v = buf.readUInt32LE(i); i += 4; return v; };
  const take = (len) => { if (!Number.isFinite(len) || len < 0 || i + len > n) throw new Error('pickle: конец буфера'); const b = buf.slice(i, i + len); i += len; return b; };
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
      case 0x58: { const len = u32(); push(str(take(len))); break; }
      case 0x8c: { const len = buf[i++]; push(str(take(len))); break; }
      case 0x8d: { if (i + 8 > n) throw new Error('pickle: конец буфера'); const len = Number(buf.readBigUInt64LE(i)); i += 8; push(str(take(len))); break; }
      case 0x43: { const len = buf[i++]; push(take(len)); break; }  // SHORT_BINBYTES
      case 0x42: { const len = u32(); push(take(len)); break; }     // BINBYTES
      case 0x55: { const len = buf[i++]; push(str(take(len))); break; } // SHORT_BINSTRING
      case 0x54: { const len = u32(); push(str(take(len))); break; }     // BINSTRING
      case 0x53: { while (i < n && buf[i++] !== 0x0a) { } push(0); break; } // INT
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

// RPA: индекс → {имя: [[offset, length, prefix], ...]}.
// Ленивое чтение: индекс в памяти, данные — по fd на каждый read().
function readRpa(file, opts) {
  const o = opts || {};
  const maxIndexBytes = o.maxIndexBytes || 64 * 1024 * 1024;
  const maxIndexRaw = o.maxIndexRaw || 64 * 1024 * 1024;
  let fd = null, fileSize = 0;
  try {
    fd = fs.openSync(file, 'r');
    fileSize = fs.fstatSync(fd).size;
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { /* noop */ } }
    return null;
  }
  try {
    if (fileSize < 8) return null;
    const hlen = Math.min(1024, fileSize);
    const head = Buffer.allocUnsafe(hlen);
    let got = 0;
    while (got < hlen) {
      const n = fs.readSync(fd, head, got, hlen - got, got);
      if (n <= 0) break;
      got += n;
    }
    const headBuf = head.slice(0, got);
    const nl = headBuf.indexOf(0x0a);
    if (nl < 0) return null;
    const hdr = headBuf.slice(0, nl).toString('latin1');
    // RPA-4.0 — отдельный формат (другая раскладка индекса): честный отказ.
    if (/^RPA-4\.0/.test(hdr)) throw rpaError('unsupported', 'RPA-4.0 не поддерживается (только 3.0–3.2 и 2.0)');
    const m = RPA_HDR_RE.exec(hdr);
    if (!m) return null;
    const version = m[1];
    const idxOff = parseInt(m[2], 16);
    const key = m[3] ? parseInt(m[3], 16) : 0;
    if (!Number.isFinite(idxOff) || idxOff < 0 || idxOff >= fileSize) {
      throw rpaError('corrupt', 'RPA: смещение индекса вне файла');
    }
    const compLen = fileSize - idxOff;
    if (compLen > maxIndexBytes) throw rpaError('too_large', 'RPA: индекс больше лимита ' + maxIndexBytes);
    const comp = Buffer.allocUnsafe(compLen);
    readFull(fd, comp, 0, compLen, idxOff);
    let raw;
    try {
      raw = zlib.inflateSync(comp, { maxOutputLength: Math.max(1, maxIndexRaw) });
    } catch (e) {
      throw rpaError('corrupt', 'RPA: индекс не распаковывается: ' + (e && e.message || e));
    }
    let idx;
    try {
      idx = pickleIndex(raw, o.limits);
    } catch (e) {
      throw rpaError('corrupt', 'RPA: битый индекс: ' + (e && e.message || e));
    }
    if (!idx || typeof idx !== 'object' || Array.isArray(idx)) {
      throw rpaError('corrupt', 'RPA: индекс не является словарём');
    }
    const nameList = () => Object.keys(idx);

    // Размер записи по индексу (без чтения данных) — для лимитов ФМ.
    function entries() {
      const out = [];
      for (const name of Object.keys(idx)) {
        const list = idx[name];
        if (!Array.isArray(list)) continue;
        let size = 0;
        for (const d of list) {
          if (!Array.isArray(d) || typeof d[0] !== 'number' || typeof d[1] !== 'number') continue;
          size += ((d[1] ^ key) >>> 0);
        }
        out.push({ name: name, size: size });
      }
      return out;
    }

    return {
      version: version,
      fileSize: fileSize,
      names: nameList,
      entries: entries,
      read(name) {
        const nm = String(name);
        const list = Object.prototype.hasOwnProperty.call(idx, nm) ? idx[nm] : null;
        if (!Array.isArray(list)) return null;
        let rfd = null;
        try {
          try { rfd = fs.openSync(file, 'r'); } catch (e) { throw rpaError('corrupt', 'RPA: файл недоступен'); }
          const chunks = [];
          for (const d of list) {
            if (!Array.isArray(d) || d.length < 2 || typeof d[0] !== 'number' || typeof d[1] !== 'number' ||
              !Number.isFinite(d[0]) || !Number.isFinite(d[1])) {
              throw rpaError('corrupt', 'RPA: битая запись индекса: ' + nm);
            }
            const off = (d[0] ^ key) >>> 0;
            const len = (d[1] ^ key) >>> 0;
            let prefix = null;
            if (d.length > 2 && d[2] != null) {
              if (Buffer.isBuffer(d[2])) prefix = d[2];
              else if (typeof d[2] === 'string') prefix = Buffer.from(d[2], 'latin1');
              else throw rpaError('corrupt', 'RPA: недопустимый start-префикс: ' + nm);
            }
            // RPA-3.x: start — первые байты файла (prefix), которых нет в архиве
            // по offset; в архиве лежит data[len(prefix):] длиной len-len(prefix).
            const plen = prefix ? prefix.length : 0;
            if (len < plen) throw rpaError('corrupt', 'RPA: длина записи меньше префикса: ' + nm);
            const restLen = len - plen;
            if (off + restLen > fileSize) throw rpaError('corrupt', 'RPA: запись вне файла: ' + nm);
            let data;
            if (restLen > 0) {
              const b = Buffer.allocUnsafe(restLen);
              readFull(rfd, b, 0, restLen, off);
              data = prefix ? Buffer.concat([prefix, b], len) : b;
            } else {
              data = prefix || Buffer.alloc(0);
            }
            if (data.length !== len) throw rpaError('corrupt', 'RPA: длина данных не совпала с индексом: ' + nm);
            chunks.push(data);
          }
          return chunks.length ? Buffer.concat(chunks) : null;
        } finally {
          if (rfd !== null) { try { fs.closeSync(rfd); } catch (e) { /* noop */ } }
        }
      },
      close() { /* fd открывается на каждый read — закрывать нечего */ }
    };
  } finally {
    try { fs.closeSync(fd); } catch (e) { /* noop */ }
  }
}

// Индекс RPA — pickle-dict {name(str): [(offset,len,prefix), ...]}.
// Разбираем стековым проходом с восстановлением структур. Словари —
// Object.create(null), присваивание через defineProperty (ключ __proto__ не
// меняет прототип). Лимиты защищают от враждебного/битого pickle.
function pickleIndex(buf, limits) {
  const L = limits || {};
  const maxStack = L.maxStack || 200000;
  const maxMemo = L.maxMemo || 200000;
  const maxMarks = L.maxMarks || 128;
  const maxString = L.maxString || 16 * 1024 * 1024;
  const maxOps = L.maxOps || 5000000;
  const stack = [];
  const memo = Object.create(null);
  let memoCount = 0;
  let marks = 0;
  let i = 0;
  let ops = 0;
  const n = buf.length;
  const need = (k) => { if (i + k > n) throw new Error('pickle: конец буфера'); };
  const push = (v) => { if (stack.length >= maxStack) throw new Error('pickle: переполнение стека'); stack.push(v); };
  const pop = () => { if (!stack.length) throw new Error('pickle: пустой стек'); return stack.pop(); };
  const popMark = () => {
    const k = stack.lastIndexOf(MARK);
    const items = k < 0 ? stack.splice(0) : stack.splice(k + 1);
    if (k >= 0) { stack.length = k; if (marks > 0) marks--; }
    return items;
  };
  const u32 = () => { need(4); const v = buf.readUInt32LE(i); i += 4; return v; };
  const readLine = () => { const st = i; while (i < n && buf[i] !== 0x0a) i++; const s = buf.slice(st, i); if (i < n) i++; return s; };
  const str = (b, latin) => latin ? b.toString('latin1') : b.toString('utf8');
  const take = (len, what) => {
    if (!Number.isFinite(len) || len < 0) throw new Error('pickle: неверная длина ' + what);
    if (len > maxString) throw new Error('pickle: слишком длинная строка');
    need(len);
    const b = buf.slice(i, i + len);
    i += len;
    return b;
  };
  const setProp = (d, k, v) => {
    Object.defineProperty(d, String(k), { value: v, writable: true, enumerable: true, configurable: true });
  };
  const memoSet = (k, v) => {
    if (!Object.prototype.hasOwnProperty.call(memo, k)) {
      if (memoCount >= maxMemo) throw new Error('pickle: переполнение memo');
      memoCount++;
    }
    memo[k] = v;
  };
  const memoGet = (k) => (Object.prototype.hasOwnProperty.call(memo, k) ? memo[k] : undefined);

  while (i < n) {
    ops++;
    if (ops > maxOps) throw new Error('pickle: слишком много операций');
    const op = buf[i++];
    switch (op) {
      case 0x80: need(1); i += 1; break;           // PROTO
      case 0x95: need(8); i += 8; break;           // FRAME
      case 0x28: marks++; if (marks > maxMarks) throw new Error('pickle: слишком глубокая вложенность'); push(MARK); break;
      case 0x7d: push(Object.create(null)); break; // EMPTY_DICT
      case 0x5d: push([]); break;                  // EMPTY_LIST
      case 0x74: push(popMark()); break;           // TUPLE
      case 0x85: push([pop()]); break;
      case 0x86: { const a = pop(), b = pop(); push([b, a]); break; }
      case 0x87: { const a = pop(), b = pop(), c = pop(); push([c, b, a]); break; }
      case 0x94: memoSet(memoCount, stack.length ? stack[stack.length - 1] : undefined); break; // MEMOIZE
      case 0x71: { need(1); const k = buf[i++]; memoSet(k, stack.length ? stack[stack.length - 1] : undefined); break; } // BINPUT
      case 0x72: { const k = u32(); memoSet(k, stack.length ? stack[stack.length - 1] : undefined); break; } // LONG_BINPUT
      case 0x70: { const k = parseInt(readLine().toString(), 10); memoSet(k, stack.length ? stack[stack.length - 1] : undefined); break; } // PUT
      case 0x68: { need(1); push(memoGet(buf[i++])); break; } // BINGET
      case 0x6a: { const k = u32(); push(memoGet(k)); break; } // LONG_BINGET
      case 0x67: { const k = parseInt(readLine().toString(), 10); push(memoGet(k)); break; } // GET
      case 0x58: { const len = u32(); push(str(take(len, 'BINUNICODE'))); break; }
      case 0x8c: { need(1); const len = buf[i++]; push(str(take(len, 'SHORT_BINUNICODE'))); break; }
      case 0x8d: {
        need(8);
        const lenBig = buf.readBigUInt64LE(i); i += 8;
        if (lenBig > BigInt(maxString)) throw new Error('pickle: слишком длинная строка');
        push(str(take(Number(lenBig), 'BINUNICODE8')));
        break;
      }
      case 0x43: { need(1); const len = buf[i++]; push(take(len, 'SHORT_BINBYTES')); break; }
      case 0x42: { const len = u32(); push(take(len, 'BINBYTES')); break; }
      case 0x55: { need(1); const len = buf[i++]; push(str(take(len, 'SHORT_BINSTRING'), true)); break; }
      case 0x54: { const len = u32(); push(str(take(len, 'BINSTRING'), true)); break; }
      case 0x53: push(parseInt(readLine().toString(), 10)); break; // INT
      case 0x4b: need(1); push(buf[i]); i += 1; break;             // BININT1
      case 0x4d: need(2); push(buf.readUInt16LE(i)); i += 2; break; // BININT2
      case 0x4a: need(4); push(buf.readInt32LE(i)); i += 4; break;  // BININT
      case 0x8a: { need(1); const len = buf[i++]; if (len > 32) throw new Error('pickle: длинное целое'); const b = take(len, 'LONG1'); let v = 0; for (let k = 0; k < b.length; k++) v += b[k] * Math.pow(256, k); push(v); break; }
      case 0x8b: { const len = u32(); if (len > 32) throw new Error('pickle: длинное целое'); const b = take(len, 'LONG4'); let v = 0; for (let k = 0; k < Math.min(b.length, 6); k++) v += b[k] * Math.pow(256, k); push(v); break; }
      case 0x4e: push(null); break;                // NONE
      case 0x88: push(true); break;                // NEWTRUE
      case 0x89: push(false); break;               // NEWFALSE
      case 0x75: { // SETITEMS
        const it = popMark(); const d = pop();
        if (d && typeof d === 'object') for (let k = 0; k + 1 < it.length; k += 2) setProp(d, it[k], it[k + 1]);
        push(d);
        break;
      }
      case 0x73: { // SETITEM
        const v = pop(), k = pop(), d = pop();
        if (d && typeof d === 'object') setProp(d, k, v);
        push(d);
        break;
      }
      case 0x65: { // APPENDS
        const it = popMark(); const l = pop();
        if (Array.isArray(l)) for (let k = 0; k < it.length; k++) l.push(it[k]);
        push(l);
        break;
      }
      case 0x61: { const v = pop(), l = pop(); if (Array.isArray(l)) l.push(v); push(l); break; } // APPEND
      case 0x64: popMark(); push(Object.create(null)); break; // DICT
      case 0x6c: push(popMark()); break;           // LIST
      case 0x30: pop(); break;                     // POP
      case 0x31: popMark(); break;                 // POP_MARK
      case 0x63: { readLine(); readLine(); push({ cls: 1 }); break; } // GLOBAL
      case 0x52: push({ obj: pop() }); break;      // REDUCE
      case 0x81: { pop(); push(Object.create(null)); break; } // NEWOBJ
      case 0x62: { pop(); push(pop()); break; }    // BUILD
      case 0x6f: popMark(); push(Object.create(null)); break; // OBJ
      case 0x69: { readLine(); readLine(); popMark(); push(Object.create(null)); break; } // INST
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
    : (v.length >= 2 && v.length <= 2000 && CJK.test(v) && !/^[\w\s.\/\\:-]+$/.test(v));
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
    try {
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
    } finally {
      if (arc.close) { try { arc.close(); } catch (e) { /* noop */ } }
    }
  }
  return out;
}

module.exports = { readRpa, rpycStrings, rpaDialogueStrings, pickleStrings, pickleIndex, rpaError, RPA_HDR_RE };
