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
//     'adlr'(0x726c6461): hash u32
//   Данные сегментов: zlib, если compressed.
// Шифрованные записи (flags & 0x80000000) помечаются encrypted=true (без дешифра).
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

function openXp3(src) {
  const lazy = typeof src === 'string';
  let fd = null, buf = null, size = 0;
  if (lazy) { fd = fs.openSync(src, 'r'); size = fs.fstatSync(fd).size; }
  else { buf = src; size = buf.length; }
  const close = () => { if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* noop */ } fd = null; } };
  const readAt = (pos, len) => {
    if (pos < 0 || len <= 0) return Buffer.alloc(0);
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

  try {
    let base = 0;
    const head = readAt(0, Math.min(4096, size));
    if (head.length > 2 && head.readUInt16LE(0) === 0x5a4d) {
      // exe-вложение: ищем magic после PE-заголовка (упрощённо: скан в первых 4К)
      const i = head.indexOf(MAGIC);
      if (i < 0) throw new Error('xp3: magic not found after MZ');
      base = i;
    } else if (!head.slice(base, base + 11).equals(MAGIC)) {
      throw new Error('xp3: bad magic');
    }
    // : смещения внутри XP3 (info и cushion-переход) отсчитываются от начала
    // архива (base): для MZ-вложения это base + offset, как и у сегментов.
    let infoOffset = base + Number(readAt(base + 0x0b, 8).readBigInt64LE(0));
    // v2-кэф: если по infoOffset лежит 0x80 — двойной переход
    if (readAt(infoOffset, 4).readUInt32LE(0) === 0x80) {
      infoOffset = base + Number(readAt(infoOffset + 9, 8).readBigInt64LE(0));
    }
    const type = readAt(infoOffset, 1).readUInt8(0);
    let table;
    if (type === 0) {
      const tsize = Number(readAt(infoOffset + 1, 8).readBigInt64LE(0));
      table = readAt(infoOffset + 9, tsize);
    } else if (type === 1) {
      const packed = Number(readAt(infoOffset + 1, 8).readBigInt64LE(0));
      const raw = readAt(infoOffset + 17, packed);
      table = zlib.inflateSync(raw);
    } else {
      throw new Error('xp3: bad table type ' + type);
    }

  const entries = [];
  let pos = 0;
  while (pos + 12 <= table.length) {
    const tag = table.readUInt32LE(pos);
    const size = Number(table.readBigInt64LE(pos + 4));
    // Битый/враждебный индекс: отрицательный размер уводит pos назад —
    // бесконечный цикл на сервере. Обрываем разбор.
    if (!Number.isFinite(size) || size < 0) break;
    if (tag !== 0x656c6946) { pos += 12 + size; continue; } // не File-чанк
    let cpos = pos + 12;
    const end = Math.min(table.length, cpos + size);
    let enc = false, uSize = 0, pSize = 0, name = null;
    const segs = [];
    while (cpos + 12 <= end) {
      const sec = table.readUInt32LE(cpos);
      const ssize = Number(table.readBigInt64LE(cpos + 4));
      if (!Number.isFinite(ssize) || ssize < 0) break;
      let sp = cpos + 12;
      if (sec === 0x6f666e69) { // info
        const flags = table.readUInt32LE(sp);
        enc = (flags & 0x80000000) !== 0;
        uSize = Number(table.readBigInt64LE(sp + 4));
        pSize = Number(table.readBigInt64LE(sp + 12));
        const nameLen = table.readInt16LE(sp + 20);
        name = table.slice(sp + 22, sp + 22 + nameLen * 2).toString('utf16le');
      } else if (sec === 0x6d676573) { // segm
        const n = Math.floor(ssize / 28);
        for (let i = 0; i < n; i++) {
          const q = sp + i * 28;
          segs.push({
            compressed: table.readInt32LE(q) !== 0,
            offset: Number(table.readBigInt64LE(q + 4)),
            size: Number(table.readBigInt64LE(q + 12)),
            packedSize: Number(table.readBigInt64LE(q + 20))
          });
        }
      }
      cpos = sp + ssize;
    }
    if (name && segs.length) entries.push({ name, encrypted: enc, uSize, pSize, segs });
    pos = end;
  }

  const byName = new Map();
  for (const e of entries) byName.set(e.name.toLowerCase(), e);

  function read(name) {
    const e = byName.get(String(name).toLowerCase());
    if (!e) return null;
    const parts = [];
    for (const s of e.segs) {
      const raw = readAt(base + s.offset, s.packedSize);
      parts.push(s.compressed ? zlib.inflateSync(raw) : raw);
    }
    return Buffer.concat(parts);
  }
  return {
    names: () => entries.map(e => e.name),
    has: (n) => byName.has(String(n).toLowerCase()),
    read,
    entries,
    size,
    lazy,
    close
  };
  } catch (e) {
    close();
    throw e;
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

module.exports = { openXp3, openXp3Dir };