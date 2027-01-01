'use strict';
// ============================================================
// OpenTranslator — журнал файловых операций ФМ (append-only JSONL).
//
// Файл на игру: <dir>/<sha1(gameExe|root)[0..12]>.jsonl.
// По умолчанию <repo>/data/fm-journal (задаётся opts.dir/Fm({journalDir})).
// Формат строки (одна JSON-запись на строку):
//   { ts, op, gameExe, root, file, size, sha256Before, sha256After,
//     backup, result, error, …доп. поля (to/archive/entry) }
// Ротация: не более maxLines (по умолчанию 2000) строк — при переполнении
// самые старые строки отбрасываются (tmp+rename, файл не растёт бесконечно).
// Запись — append с fsync; ошибка журнала не должна ломать файловую операцию
// (вызывающий Fm ловит исключения записи).
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_LINES = 2000;
const DEFAULT_DIR = path.join(__dirname, '..', 'data', 'fm-journal');

// Ключ файла журнала: первые 12 hex sha1 от id игры (exe или корень).
function journalKey(id) {
  return crypto.createHash('sha1').update(String(id == null ? '' : id)).digest('hex').slice(0, 12);
}

class FmJournal {
  constructor(opts) {
    const o = opts || {};
    this.dir = o.dir || DEFAULT_DIR;
    this.maxLines = Math.max(1, parseInt(o.maxLines, 10) || MAX_LINES);
    this._counts = new Map(); // file -> число строк (лениво при первом обращении)
  }

  fileFor(id) {
    return path.join(this.dir, journalKey(id) + '.jsonl');
  }

  _ensureDir() {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  // Точное число непустых строк в файле (null, если файла нет).
  _countLines(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return 0; }
    let n = 0;
    for (const line of text.split('\n')) if (line.trim()) n++;
    return n;
  }

  _lines(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return []; }
    return text.split('\n').filter(l => l.trim());
  }

  // Ротация: оставить последние (maxLines - 1) строк, чтобы после добавления
  // новой строки файл снова укладывался в лимит.
  _rotate(file) {
    const lines = this._lines(file);
    const keep = this.maxLines > 1 ? lines.slice(-(this.maxLines - 1)) : [];
    const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
    fs.writeFileSync(tmp, keep.length ? keep.join('\n') + '\n' : '', 'utf8');
    fs.renameSync(tmp, file);
    this._counts.set(file, keep.length);
  }

  // Дописать запись. entry — объект с полями ts/op/…; возвращает true/false.
  append(id, entry) {
    this._ensureDir();
    const file = this.fileFor(id);
    let count = this._counts.has(file) ? this._counts.get(file) : this._countLines(file);
    if (count >= this.maxLines) {
      this._rotate(file);
      count = this._counts.get(file);
    }
    const line = JSON.stringify(entry) + '\n';
    const fd = fs.openSync(file, 'a');
    try {
      fs.writeSync(fd, line);
      try { fs.fsyncSync(fd); } catch (e) { /* fsync может не поддерживаться */ }
    } finally {
      try { fs.closeSync(fd); } catch (e) { /* noop */ }
    }
    this._counts.set(file, count + 1);
    return true;
  }

  // Прочитать журнал: {entries, total, truncated}.
  // since — только записи с ts > since; limit — сколько последних отдать
  // (хронологический порядок внутри выборки).
  read(id, opts) {
    const o = opts || {};
    const file = this.fileFor(id);
    const limit = Math.max(1, parseInt(o.limit, 10) || 100);
    const since = (typeof o.since === 'number' && Number.isFinite(o.since)) ? o.since : null;
    const entries = [];
    for (const line of this._lines(file)) {
      let rec;
      try { rec = JSON.parse(line); } catch (e) { continue; }
      if (!rec || typeof rec !== 'object') continue;
      if (since !== null && !(Number(rec.ts) > since)) continue;
      entries.push(rec);
    }
    const total = entries.length;
    if (total > limit) {
      return { entries: entries.slice(-limit), total, truncated: true };
    }
    return { entries, total, truncated: false };
  }

  // Сброс журнала (ротация в пустой файл).
  clear(id) {
    const file = this.fileFor(id);
    try { fs.unlinkSync(file); } catch (e) { /* нет файла — ок */ }
    this._counts.delete(file);
    return true;
  }
}

module.exports = { FmJournal, journalKey, MAX_LINES, DEFAULT_DIR };
