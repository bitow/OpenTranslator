'use strict';
// ============================================================
// OpenTranslator 0.91 — хранилище обложек (B7).
// Раньше обложки лежали в library.json как base64 data URL (~49 МБ
// на 598 обложек, файл 65 МБ, /api/library отдавал всё это в UI).
// Теперь байты — в data/covers/<id>.<ext>, в записи только
// coverFile + coverRev; GET /api/library отдаёт проекцию с coverUrl.
// Путь к файлу всегда строится из hex-id записи и sniffed MIME —
// пользовательский ввод в имя файла не попадает (path traversal невозможен).
// ============================================================
const fs = require('fs');
const path = require('path');
const covers = require('./covers');
const MAX_BYTES = covers.MAX_COVER_BYTES; // 2.5 МиБ
const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const ID_RE = /^[a-f0-9]{16}$/;
const FILE_RE = /^([a-f0-9]{16})\.(png|jpe?g|webp|gif)$/i;

function coverError(code, message) {
  const e = new Error(message || code);
  e.code = 'cover_' + code;
  return e;
}

// Размеры изображения из заголовка (нужны, чтобы отсечь заглушки-полоски/иконки).
function imageSize(buf) {
  if (!buf || buf.length < 10) return null;
  // PNG: IHDR сразу после сигнатуры
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') {
    if (buf.length >= 24) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    return null;
  }
  // GIF8
  if (buf.slice(0, 4).toString('latin1') === 'GIF8') {
    if (buf.length >= 10) return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    return null;
  }
  // JPEG: ищем SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2;
    while (p + 9 < buf.length) {
      if (buf[p] !== 0xff) { p++; continue; }
      const m = buf[p + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { p += (m === 0xff ? 1 : 2); continue; }
      if (p + 3 >= buf.length) break;
      if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
        if (p + 9 <= buf.length) return { h: buf.readUInt16BE(p + 5), w: buf.readUInt16BE(p + 7) };
        return null;
      }
      const len = buf.readUInt16BE(p + 2);
      if (len < 2) break;
      p += 2 + len;
    }
    return null;
  }
  // WebP: RIFF....WEBP (VP8X / VP8 / VP8L)
  if (buf.length >= 30 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') {
    const fmt = buf.slice(12, 16).toString('latin1');
    try {
      if (fmt === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (fmt === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (fmt === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        return { w: 1 + (bits & 0x3fff), h: 1 + ((bits >>> 14) & 0x3fff) };
      }
    } catch (e) { return null; }
  }
  return null;
}

// Заглушка ли это: иконка/1×1/тонкая титульная полоса (450×54 и т.п.).
function isStubCover(buf) {
  const dim = imageSize(buf);
  if (!dim || !dim.w || !dim.h) return buf.length < 512;
  if (dim.w < 64 || dim.h < 64) return true;
  if (dim.w / dim.h > 6 && dim.h < 120) return true;
  return false;
}

class CoverStore {
  constructor(dir, opts) {
    this.dir = dir;
    this.maxBytes = (opts && opts.maxBytes) || MAX_BYTES;
  }

  ensureDir() {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  _id(id) {
    return (typeof id === 'string' && ID_RE.test(id)) ? id : null;
  }

  // Путь к файлу обложки записи: только <id>.<ext> внутри this.dir.
  _safePath(id, coverFile) {
    const sid = this._id(id);
    if (!sid || !coverFile) return null;
    const base = path.basename(String(coverFile));
    const m = FILE_RE.exec(base);
    if (!m || m[1].toLowerCase() !== sid) return null;
    const resolved = path.resolve(this.dir, base);
    if (path.dirname(resolved) !== path.resolve(this.dir)) return null;
    return { path: resolved, file: base, ext: m[2].toLowerCase() };
  }

  _removeOther(id) {
    let names;
    try { names = fs.readdirSync(this.dir); } catch (e) { return; }
    for (const n of names) {
      const m = FILE_RE.exec(n);
      if (m && m[1].toLowerCase() === id) {
        if (n.endsWith('.tmp')) continue;
        // текущий файл будет заменён позже; удаляем прочие расширения
        try { fs.unlinkSync(path.join(this.dir, n)); } catch (e) { /* noop */ }
      }
    }
  }

  // Синхронно положить байты: атомарно (tmp+rename). Возвращает
  // {file, ext, rev, mime, size} или {stub:true} (если dropStubs и заглушка).
  put(id, buf, opts) {
    const sid = this._id(id);
    if (!sid) throw coverError('invalid', 'некорректный id обложки');
    if (!Buffer.isBuffer(buf) || !buf.length) throw coverError('invalid', 'пустые байты обложки');
    if (buf.length > this.maxBytes) throw coverError('too_large', 'обложка больше ' + this.maxBytes + ' байт');
    const mime = covers.sniffMime(buf);
    if (!mime || !MIME_EXT[mime]) throw coverError('invalid', 'не изображение (png/jpeg/webp/gif)');
    if (opts && opts.dropStubs && isStubCover(buf)) return { stub: true };
    const ext = MIME_EXT[mime];
    this.ensureDir();
    const file = sid + '.' + ext;
    const target = path.join(this.dir, file);
    // удаляем прежние файлы этого id с другими расширениями
    let existing;
    try { existing = fs.readdirSync(this.dir); } catch (e) { existing = []; }
    for (const n of existing) {
      const m = FILE_RE.exec(n);
      if (m && m[1].toLowerCase() === sid && n !== file) {
        try { fs.unlinkSync(path.join(this.dir, n)); } catch (e) { /* noop */ }
      }
    }
    const tmp = path.join(this.dir, file + '.' + process.pid + '.tmp');
    try {
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return { file: file, ext: ext, rev: Date.now(), mime: mime, size: buf.length };
  }

  remove(id) {
    const sid = this._id(id);
    if (!sid) return false;
    let names;
    try { names = fs.readdirSync(this.dir); } catch (e) { return false; }
    let removed = false;
    for (const n of names) {
      const m = FILE_RE.exec(n);
      if (m && m[1].toLowerCase() === sid) {
        try { fs.unlinkSync(path.join(this.dir, n)); removed = true; } catch (e) { /* noop */ }
      }
    }
    return removed;
  }

  // Прочитать обложку записи (coverFile / legacy cover data URL или путь
  // внутри папки игры). Синхронно; вызывается из HTTP-ответа/миграции.
  readSync(rec, opts) {
    if (!rec) return null;
    const o = opts || {};
    const id = this._id(rec.id);
    if (id && rec.coverFile) {
      const s = this._safePath(id, rec.coverFile);
      if (s) {
        try {
          const st = fs.statSync(s.path);
          if (st.isFile() && st.size > 0 && st.size <= this.maxBytes) {
            const buf = fs.readFileSync(s.path);
            const mime = covers.sniffMime(buf);
            if (mime) return { buf: buf, mime: mime, size: buf.length, source: 'file', file: s.file, rev: rec.coverRev || Math.round(st.mtimeMs) };
          }
        } catch (e) { /* файла нет — пробуем legacy */ }
      }
    }
    const cov = rec.cover ? String(rec.cover) : '';
    if (cov) {
      if (cov.indexOf('data:') === 0) {
        const m = cov.match(/^data:(image\/[a-z0-9.+-]+)?[^;]*;base64,([\s\S]+)$/i);
        if (m) {
          try {
            const buf = Buffer.from(m[2], 'base64');
            if (buf.length > 0 && buf.length <= this.maxBytes) {
              const mime = covers.sniffMime(buf);
              if (mime) return { buf: buf, mime: mime, size: buf.length, source: 'legacy-data' };
            }
          } catch (e) { /* noop */ }
        }
      } else {
        try {
          const root = path.resolve(path.dirname(String(rec.exe || '')));
          const resolved = path.resolve(cov);
          const rel = path.relative(root, resolved);
          const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
          if (inside) {
            const st = fs.statSync(resolved);
            if (st.isFile() && st.size > 0 && st.size <= this.maxBytes) {
              const buf = fs.readFileSync(resolved);
              const mime = covers.sniffMime(buf);
              if (mime) return { buf: buf, mime: mime, size: buf.length, source: 'legacy-path' };
            }
          }
        } catch (e) { /* noop */ }
      }
    }
    if (o.autoFind && rec.exe) {
      const found = covers.findCoverDataUrl(rec, o.root || path.dirname(path.dirname(String(rec.exe || ''))));
      if (found && found.dataUrl) {
        const m2 = found.dataUrl.match(/^data:[^,]*;base64,([\s\S]+)$/);
        if (m2) {
          try {
            const buf = Buffer.from(m2[1], 'base64');
            const mime = covers.sniffMime(buf);
            if (mime) return { buf: buf, mime: mime, size: buf.length, source: 'auto' };
          } catch (e) { /* noop */ }
        }
      }
    }
    return null;
  }

  // async-чтение готово к использованию в новых эндпоинтах (не блокирует loop
  // на больших файлах; на практике файлы ≤2.5 МиБ).
  async readAsync(rec, opts) {
    return this.readSync(rec, opts);
  }
}

module.exports = { CoverStore, coverError, imageSize, isStubCover, MIME_EXT, EXT_MIME, FILE_RE, ID_RE };
