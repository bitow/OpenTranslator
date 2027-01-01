'use strict';
// ============================================================
// OpenTranslator — ридер xp3-архивов Kirikiri (Krkr/Z).
//
// Формат (по спеке и GARbro ArcXP3.cs):
//   0x00  magic 'XP3\x0D\x0A\x20\x0A\x1A\x8B\x67\x01' (11 байт; возможен MZ-префикс)
//   0x0B  int64 info_offset
//   0x13  int32 version (v2) — если presente
//   info_offset: байт 0x80 => переход по int64 (+9); иначе compressed-флаг + zlib
//   Индекс — цепочка чанков: 'File'(0x656C6946) + int64 size + секции:
//     'info'(0x6f666e69): flags u32, fileSize i64, packedSize i64, nameLen i16, name utf16le
//     'segm'(0x6d676573): сегменты по 28 байт: compressed i32, offset i64, size i64, packedSize i64
//     'adlr'(0x726c6461): hash u32 (adler32 распакованных данных)
//   Данные сегментов: zlib, если compressed.
//
// 0.90-защита (аудит 090-fm P1-3/P1-4):
//   - запись с флагом 0x80000000 (encrypted) не распаковывается: read()
//     бросает типизированную ошибку code='encrypted' (а не мусор/500);
//   - зашифрованный индекс (type=2) — тоже code='encrypted';
//   - все zlib.inflateSync — с maxOutputLength (размер из индекса): zip-бомба
//     не выделяет гигабайты; размеры/смещения из индекса проверяются ДО чтения;
//   - ошибки парсера типизированы: code='corrupt' (битый/обрезанный архив).
//
// Источник — Buffer ИЛИ путь к файлу. Для пути чтение ленивое: заголовок +
// индекс (десятки-сотни КБ), сегменты — по требованию (read(name)); 1–2ГБ
// архив не грузится в память целиком (у Krkr-игр data.xp3 часто ~1.8ГБ, а
// .ks лежат в scenario.xp3/patch.xp3).
// ============================================================
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const MAGIC = Buffer.from([0x58, 0x50, 0x33, 0x0d, 0x0a, 0x20, 0x0a, 0x1a, 0x8b, 0x67, 0x01]);
const MAX_INDEX_BYTES = 128 * 1024 * 1024; // предел области индекса/таблицы
const FLAG_ENCRYPTED = 0x80000000;

function xp3Error(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Adler32 (секция adlr в индексе) — для verify-режима ФМ.
function adler32(buf) {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function openXp3(src) {
  const lazy = typeof src === 'string';
  let fd = null, buf = null, size = 0;
  if (lazy) {
    try { fd = fs.openSync(src, 'r'); size = fs.fstatSync(fd).size; } catch (e) {
      if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { /* noop */ } }
      throw xp3Error('corrupt', 'xp3: файл недоступен: ' + (e && e.message || e));
    }
  }
  else { buf = src; size = buf.length; }
  const close = () => { if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* noop */ } fd = null; } };
  const readAt = (pos, len) => {
    if (!Number.isFinite(pos) || !Number.isFinite(len) || pos < 0 || len <= 0) return Buffer.alloc(0);
    if (pos >= size) return Buffer.alloc(0);
    if (pos + len > size) len = Math.max(0, size - pos);
    if (!lazy) return buf.slice(pos, pos + len);
    const b = Buffer.allocUnsafe(len);
    let got = 0;
    while (got < len) {
      const n = fs.readSync(fd, b, got, len - got, pos + got);
      if (n <= 0) break;
      got += n;
    }
    return got === len ? b : b.slice(0, got);
  };
  // Прочитать ровно len байт по pos, иначе corrupt (индекс/сегмент обрезан).
  const readExact = (pos, len, what, maxLen) => {
    if (!Number.isFinite(pos) || !Number.isFinite(len) || pos < 0 || len < 0) {
      throw xp3Error('corrupt', 'xp3: недопустимые границы ' + what);
    }
    const cap = maxLen === undefined ? MAX_INDEX_BYTES : maxLen;
    if (cap > 0 && len > cap) throw xp3Error('corrupt', 'xp3: слишком большой блок ' + what + ': ' + len);
    if (pos + len > size) throw xp3Error('corrupt', 'xp3: ' + what + ' выходит за пределы файла');
    const b = readAt(pos, len);
    if (b.length !== len) throw xp3Error('corrupt', 'xp3: ' + what + ' обрезан');
    return b;
  };

  try {
    let base = 0;
    if (size < 11) throw xp3Error('corrupt', 'xp3: файл слишком короткий');
    const head = readAt(0, Math.min(4096, size));
    if (head.length > 2 && head.readUInt16LE(0) === 0x5a4d) {
      // exe-вложение: ищем magic после PE-заголовка (упрощённо: скан в первых 4К)
      const i = head.indexOf(MAGIC);
      if (i < 0) throw xp3Error('corrupt', 'xp3: magic not found after MZ');
      base = i;
    } else if (!head.slice(base, base + 11).equals(MAGIC)) {
      throw xp3Error('corrupt', 'xp3: bad magic');
    }
    // : смещения внутри XP3 (info и cushion-переход) отсчитываются от начала
    // архива (base): для MZ-вложения это base + offset, как и у сегментов.
    const infoRel = readExact(base + 0x0b, 8, 'info_offset').readBigInt64LE(0);
    if (infoRel < 0n || infoRel > BigInt(size)) throw xp3Error('corrupt', 'xp3: info_offset вне файла');
    let infoOffset = base + Number(infoRel);
    if (infoOffset < 0 || infoOffset >= size) throw xp3Error('corrupt', 'xp3: info_offset вне файла');
    // v2-кэф: если по infoOffset лежит 0x80 — двойной переход
    if (infoOffset + 4 <= size && readAt(infoOffset, 4).readUInt32LE(0) === 0x80) {
      const next = readExact(infoOffset + 9, 8, 'cushion').readBigInt64LE(0);
      if (next < 0n || next > BigInt(size)) throw xp3Error('corrupt', 'xp3: cushion-смещение вне файла');
      infoOffset = base + Number(next);
      if (infoOffset < 0 || infoOffset >= size) throw xp3Error('corrupt', 'xp3: cushion-смещение вне файла');
    }
    const type = readExact(infoOffset, 1, 'table type').readUInt8(0);
    let table;
    if (type === 0) {
      const tsize = Number(readExact(infoOffset + 1, 8, 'table size').readBigInt64LE(0));
      if (!Number.isFinite(tsize) || tsize < 0) throw xp3Error('corrupt', 'xp3: отрицательный размер индекса');
      if (tsize > MAX_INDEX_BYTES) throw xp3Error('corrupt', 'xp3: индекс слишком большой: ' + tsize);
      table = readExact(infoOffset + 9, tsize, 'index table');
    } else if (type === 1) {
      const packed = Number(readExact(infoOffset + 1, 8, 'packed index size').readBigInt64LE(0));
      const unpacked = Number(readExact(infoOffset + 9, 8, 'unpacked index size').readBigInt64LE(0));
      if (!Number.isFinite(packed) || packed < 0 || packed > MAX_INDEX_BYTES) {
        throw xp3Error('corrupt', 'xp3: недопустимый размер сжатого индекса');
      }
      if (!Number.isFinite(unpacked) || unpacked < 0 || unpacked > MAX_INDEX_BYTES) {
        throw xp3Error('corrupt', 'xp3: недопустимый размер распакованного индекса');
      }
      const raw = readExact(infoOffset + 17, packed, 'packed index');
      try {
        // maxOutputLength: сжатый индекс-бомба не развернётся больше заявленного.
        table = zlib.inflateSync(raw, { maxOutputLength: Math.max(1, unpacked) });
      } catch (e) {
        throw xp3Error('corrupt', 'xp3: битый сжатый индекс: ' + (e && e.message || e));
      }
      if (table.length !== unpacked) throw xp3Error('corrupt', 'xp3: размер индекса не совпал с заголовком');
    } else if (type === 2) {
      // type=2 — зашифрованный индекс (ключ игры), распаковать нечем.
      throw xp3Error('encrypted', 'xp3: индекс зашифрован (type=2) — нужен ключ игры');
    } else {
      throw xp3Error('corrupt', 'xp3: bad table type ' + type);
    }

    const version = (base + 0x17 <= size) ? readAt(base + 0x13, 4).readInt32LE(0) : null;

    const entries = [];
    let pos = 0;
    while (pos + 12 <= table.length) {
      const tag = table.readUInt32LE(pos);
      const size = Number(table.readBigInt64LE(pos + 4));
      // Битый/враждебный индекс: отрицательный размер уводит pos назад —
      // бесконечный цикл на сервере. Обрываем разбор.
      if (!Number.isFinite(size) || size < 0 || pos + 12 + size > table.length) {
        throw xp3Error('corrupt', 'xp3: битый индекс (размер чанка)');
      }
      if (tag !== 0x656c6946) { pos += 12 + size; continue; } // не File-чанк
      let cpos = pos + 12;
      const end = cpos + size;
      let enc = false, uSize = 0, pSize = 0, name = null, hash = null;
      const segs = [];
      while (cpos + 12 <= end) {
        const sec = table.readUInt32LE(cpos);
        const ssize = Number(table.readBigInt64LE(cpos + 4));
        if (!Number.isFinite(ssize) || ssize < 0 || cpos + 12 + ssize > end) {
          throw xp3Error('corrupt', 'xp3: битая секция записи');
        }
        const sp = cpos + 12;
        const sEnd = sp + ssize;
        if (sec === 0x6f666e69) { // info
          if (sp + 22 > sEnd) throw xp3Error('corrupt', 'xp3: обрезана секция info');
          const flags = table.readUInt32LE(sp);
          enc = (flags & FLAG_ENCRYPTED) !== 0;
          uSize = Number(table.readBigInt64LE(sp + 4));
          pSize = Number(table.readBigInt64LE(sp + 12));
          if (!Number.isFinite(uSize) || uSize < 0 || !Number.isFinite(pSize) || pSize < 0) {
            throw xp3Error('corrupt', 'xp3: отрицательный размер записи');
          }
          const nameLen = table.readInt16LE(sp + 20);
          if (nameLen < 0 || sp + 22 + nameLen * 2 > sEnd) throw xp3Error('corrupt', 'xp3: обрезано имя записи');
          name = table.slice(sp + 22, sp + 22 + nameLen * 2).toString('utf16le');
        } else if (sec === 0x6d676573) { // segm
          const n = Math.floor(ssize / 28);
          for (let i = 0; i < n; i++) {
            const q = sp + i * 28;
            const seg = {
              compressed: table.readInt32LE(q) !== 0,
              offset: Number(table.readBigInt64LE(q + 4)),
              size: Number(table.readBigInt64LE(q + 12)),
              packedSize: Number(table.readBigInt64LE(q + 20))
            };
            if (!Number.isFinite(seg.offset) || !Number.isFinite(seg.size) || !Number.isFinite(seg.packedSize) ||
              seg.offset < 0 || seg.size < 0 || seg.packedSize < 0) {
              throw xp3Error('corrupt', 'xp3: недопустимые размеры/смещения сегмента');
            }
            segs.push(seg);
          }
        } else if (sec === 0x726c6461) { // adlr — adler32 распакованных данных
          if (ssize >= 4 && sp + 4 <= sEnd) hash = table.readUInt32LE(sp);
        }
        cpos = sEnd;
      }
      if (name && segs.length) entries.push({ name, encrypted: enc, uSize, pSize, segs, hash });
      pos = end;
    }

    const byName = new Map();
    for (const e of entries) byName.set(e.name.toLowerCase(), e);

    function read(name, opts) {
      const e = byName.get(String(name).toLowerCase());
      if (!e) return null;
      if (e.encrypted) throw xp3Error('encrypted', 'xp3: запись зашифрована: ' + e.name);
      const max = opts && opts.max;
      if (max && e.uSize > max) {
        throw xp3Error('too_large', 'запись ' + e.uSize + ' байт больше лимита ' + max);
      }
      const parts = [];
      let total = 0;
      for (const s of e.segs) {
        if (s.size > e.uSize) throw xp3Error('corrupt', 'xp3: размер сегмента больше размера записи: ' + e.name);
        // Сегменты крупных файлов могут быть больше лимита индекса — границей
        // служит размер файла (readExact) и вызывающий max.
        const raw = readExact(base + s.offset, s.packedSize, 'сегмент', 0);
        if (!s.compressed) {
          parts.push(raw);
          total += raw.length;
          continue;
        }
        let out;
        try {
          // maxOutputLength ограничивает распаковку заявленным размером сегмента:
          // zip-бомба (маленький вход → гигабайты) падает с corrupt, не съев память.
          out = zlib.inflateSync(raw, { maxOutputLength: Math.max(1, s.size) });
        } catch (err) {
          throw xp3Error('corrupt', 'xp3: сегмент не распаковывается (' + e.name + '): ' + (err && err.message || err));
        }
        if (out.length !== s.size) throw xp3Error('corrupt', 'xp3: размер сегмента не совпал с индексом: ' + e.name);
        parts.push(out);
        total += out.length;
      }
      if (total !== e.uSize) throw xp3Error('corrupt', 'xp3: размер записи не совпал с индексом: ' + e.name);
      return Buffer.concat(parts, total);
    }
    return {
      names: () => entries.map(e => e.name),
      has: (n) => byName.has(String(n).toLowerCase()),
      entry: (n) => byName.get(String(n).toLowerCase()) || null,
      read,
      entries,
      size,
      version,
      lazy,
      close
    };
  } catch (e) {
    close();
    if (e && e.code) throw e;
    throw xp3Error('corrupt', 'xp3: ' + (e && e.message || e));
  }
}

// Все xp3-архивы каталога игры по приоритету: data.xp3 → прочие → patch*/update*
// (patch-архивы в KiriKiri монтируются поверх, их записи перекрывают базовые).
// Нечитаемые/не-xp3 архивы — пропускаются. Возвращает [{ file, path, arc }].
// Вызывающий ОБЯЗАН закрыть arc.close() (ленивые файловые дескрипторы).
function openXp3Dir(gameDir) {
  let names = [];
  try { names = fs.readdirSync(gameDir).filter(f => /\.xp3$/i.test(f)); } catch (e) { return []; }
  const rank = (f) => {
    const n = String(f).toLowerCase();
    if (n === 'data.xp3') return 0;
    if (/(patch|update)/.test(n)) return 2;
    return 1;
  };
  names.sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b));
  const out = [];
  for (const f of names) {
    const p = path.join(gameDir, f);
    try {
      if (!fs.statSync(p).isFile()) continue;
      out.push({ file: f, path: p, arc: openXp3(p) });
    } catch (e) { /* не xp3 / зашифрован / обрезан — пропускаем */ }
  }
  return out;
}

module.exports = { openXp3, openXp3Dir, adler32, xp3Error, FLAG_ENCRYPTED };
