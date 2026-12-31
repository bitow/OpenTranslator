'use strict';
// ============================================================
// OpenTranslator — кэш переводов по игре.
// Аналог TrsData.bin в папке игры у оригинала, но читаемый JSON:
//   data/trs/<sha1(путь к exe)>.json
//   { "<оригинал>": { from, to, dst, t } }
// Повторный запуск той же игры не переводит одно и то же заново.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

// Атомарная запись JSON (tmp + rename): другой процесс/читатель не увидит
// полузаписанный файл кэша.
function writeJsonAtomic(file, text) {
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
    throw e;
  }
}

// Ключ '__proto__' не присваиваем напрямую: сработает сеттер прототипа,
// и запись потеряется. Для него создаём обычное own-свойство.
function setEntry(map, key, val) {
  if (key === '__proto__') {
    Object.defineProperty(map, key, { value: val, enumerable: true, writable: true, configurable: true });
  } else {
    map[key] = val;
  }
}
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

class TrsCache {
  constructor(dir) {
    this.dir = dir;
  }

  keyFor(exe) {
    return crypto.createHash('sha1').update(normExe(exe)).digest('hex');
  }

  fileFor(exe) {
    return path.join(this.dir, this.keyFor(exe) + '.json');
  }

  get(exe) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.fileFor(exe), 'utf8'));
      // Битый/неожиданный JSON (null, массив, строка) — считаем кэш пустым,
      // иначе put/update/merge падают на записи свойства.
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch (e) {
      return {};
    }
  }

  put(exe, text, from, to, dst) {
    const map = this.get(exe);
    setEntry(map, text, { from: from, to: to, dst: dst, t: Date.now() });
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.fileFor(exe), JSON.stringify(map, null, 1));
    return map;
  }

  // Пакетная запись многих пар за один проход (чтение/запись файла один раз).
  // put() на каждую строку давал O(n^2) по I/O: на игре в 31k строк сервер
  // переставал отвечать на HTTP (ECONNRESET у клиента). entries: [{src,dst}].
  putMany(exe, entries, from, to) {
    const list = Array.isArray(entries) ? entries : [];
    if (!list.length) return;
    const map = this.get(exe);
    const now = Date.now();
    for (const e of list) {
      if (!e || typeof e.src !== 'string' || !e.src) continue;
      setEntry(map, e.src, { from: from, to: to, dst: String(e.dst == null ? '' : e.dst), t: now });
    }
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.fileFor(exe), JSON.stringify(map, null, 1));
  }

  //  (редактор trs-словаря): правка перевода существующей строки
  // кэша. from/to записи сохраняются, dst заменяется, t обновляется.
  // Строки нет в кэше — false (не создаём запись на пустом месте).
  update(exe, text, dst) {
    const map = this.get(exe);
    const e = own(map, text) ? map[text] : undefined;
    // Значение записи обязано быть объектом: битый/правленый вручную JSON
    // кэша со строкой вместо {dst,t} ронял присваивание в strict mode.
    if (!e || typeof e !== 'object') return false;
    e.dst = String(dst == null ? '' : dst);
    e.t = Date.now();
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.fileFor(exe), JSON.stringify(map, null, 1));
    return true;
  }

  //  (коллекции, тип 'trs'): пакетный merge пар «оригинал→перевод».
  // Существующие строки правятся как ручные (та же семантика, что у update:
  // from/to сохраняются, dst заменяется, t обновляется), отсутствующие
  // добавляются новой записью (from/to — языки игры). Файл пишется один раз.
  // Возвращает { applied, changed, added }: applied — пар в коллекции,
  // changed — строк кэша реально изменено (обновления + новые), added — новых.
  merge(exe, entries, from, to) {
    const list = Array.isArray(entries) ? entries : [];
    const map = this.get(exe);
    let changed = 0, added = 0;
    const now = Date.now();
    for (const e of list) {
      if (!e || typeof e.src !== 'string' || !e.src.trim()) continue;
      const dst = String(e.dst == null ? '' : e.dst);
      const cur = own(map, e.src) ? map[e.src] : null;
      if (cur && typeof cur === 'object') {
        if (String(cur.dst == null ? '' : cur.dst) !== dst) {
          cur.dst = dst;
          cur.t = now;
          changed++;
        }
      } else {
        setEntry(map, e.src, { from: from, to: to, dst: dst, t: now });
        changed++;
        added++;
      }
    }
    if (changed) {
      fs.mkdirSync(this.dir, { recursive: true });
      writeJsonAtomic(this.fileFor(exe), JSON.stringify(map, null, 1));
    }
    return { applied: list.length, changed: changed, added: added };
  }

  clear(exe) {
    try { fs.unlinkSync(this.fileFor(exe)); return true; } catch (e) { return false; }
  }
}

module.exports = { TrsCache };