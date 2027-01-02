'use strict';
// ============================================================
// OpenTranslator — кэш переводов по игре.
// Аналог TrsData.bin в папке игры у оригинала, но читаемый JSON:
//   data/trs/<sha1(путь к exe)>.json
//   { "<оригинал>": { from, to, dst, t } }
// Повторный запуск той же игры не переводит одно и то же заново.
// 0.92: каждая запись несёт v:2 и fp (fingerprint текста и языков) —
// по ним устаревший кэш (legacy/смена языков) находится и инвалидируется.
// ============================================================
const fs = require('fs');
const path = require('path');
const {
  CACHE_VERSION, textFingerprint, entryFingerprint, gameFingerprint,
  isLegacyEntry, isFreshEntry
} = require('./fingerprint');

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

// Битый/неожиданный JSON (null, массив, строка) — считаем кэш пустым,
// иначе put/update/merge падают на записи свойства.
function readMapFile(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch (e) {
    return {};
  }
}

// Бэкап файла кэша перед изменением: <file>.otbak-<Date.now()>,
// при коллизии имени — суффикс -1, -2, ... (COPYFILE_EXCL не даёт
// перезаписать уже существующий бэкап). Возвращает путь бэкапа.
function backupFile(file) {
  const ts = Date.now();
  const base = file + '.otbak-' + ts;
  let bak = base;
  let n = 0;
  for (;;) {
    try {
      fs.copyFileSync(file, bak, fs.constants.COPYFILE_EXCL);
      return bak;
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        n++;
        bak = base + '-' + n;
        continue;
      }
      throw e;
    }
  }
}

class TrsCache {
  constructor(dir) {
    this.dir = dir;
  }

  keyFor(exe) {
    return gameFingerprint(exe);
  }

  fileFor(exe) {
    return path.join(this.dir, this.keyFor(exe) + '.json');
  }

  get(exe) {
    return readMapFile(this.fileFor(exe));
  }

  // Отпечаток текста строки кэша (для сверки/инвалидации).
  fingerprintOf(text, from, to) {
    return textFingerprint(text, from, to);
  }

  put(exe, text, from, to, dst) {
    const map = this.get(exe);
    setEntry(map, text, {
      from: from, to: to, dst: dst, t: Date.now(),
      v: CACHE_VERSION, fp: textFingerprint(text, from, to)
    });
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
      setEntry(map, e.src, {
        from: from, to: to, dst: String(e.dst == null ? '' : e.dst), t: now,
        v: CACHE_VERSION, fp: entryFingerprint(e, from, to)
      });
    }
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.fileFor(exe), JSON.stringify(map, null, 1));
  }

  //  (редактор trs-словаря): правка перевода существующей строки
  // кэша. from/to записи сохраняются, dst заменяется, t обновляется.
  // Строки нет в кэше — false (не создаём запись на пустом месте).
  // 0.92: fp пересчитывается по тексту и from/to записи, v=2.
  update(exe, text, dst) {
    const map = this.get(exe);
    const e = own(map, text) ? map[text] : undefined;
    // Значение записи обязано быть объектом: битый/правленый вручную JSON
    // кэша со строкой вместо {dst,t} ронял присваивание в strict mode.
    if (!e || typeof e !== 'object') return false;
    e.dst = String(dst == null ? '' : dst);
    e.t = Date.now();
    e.v = CACHE_VERSION;
    e.fp = textFingerprint(text, e.from, e.to);
    fs.mkdirSync(this.dir, { recursive: true });
    writeJsonAtomic(this.fileFor(exe), JSON.stringify(map, null, 1));
    return true;
  }

  //  (коллекции, тип 'trs'): пакетный merge пар «оригинал→перевод».
  // Существующие строки правятся как ручные (та же семантика, что у update:
  // from/to сохраняются, dst заменяется, t обновляется), отсутствующие
  // добавляются новой записью (from/to — языки игры). Файл пишется один раз.
  // 0.92: существующие получают актуальные fp/v (в т.ч. миграция legacy),
  // новые — сразу с fp/v.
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
        // from/to существующей записи сохраняются; fp — по её же языкам.
        const fp = entryFingerprint({ src: e.src }, cur.from, cur.to);
        if (String(cur.dst == null ? '' : cur.dst) !== dst ||
            cur.v !== CACHE_VERSION || cur.fp !== fp) {
          cur.dst = dst;
          cur.t = now;
          cur.v = CACHE_VERSION;
          cur.fp = fp;
          changed++;
        }
      } else {
        setEntry(map, e.src, {
          from: from, to: to, dst: dst, t: now,
          v: CACHE_VERSION, fp: entryFingerprint(e, from, to)
        });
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

  // Проверка состояния записи для (text, from, to):
  //   нет записи        -> { exists:false, fresh:false, legacy:false, mismatch:false, entry:null }
  //   запись без v2/fp  -> legacy:true, fresh:false
  //   v2 и fp совпал    -> fresh:true
  //   v2 и fp не совпал -> mismatch:true, fresh:false
  check(exe, text, from, to) {
    const map = this.get(exe);
    if (!own(map, text)) {
      return { exists: false, fresh: false, legacy: false, mismatch: false, entry: null };
    }
    const entry = map[text];
    if (isLegacyEntry(entry)) {
      return { exists: true, fresh: false, legacy: true, mismatch: false, entry: entry };
    }
    const f = from === undefined ? entry.from : from;
    const t = to === undefined ? entry.to : to;
    const fresh = isFreshEntry(entry, text, f, t);
    return { exists: true, fresh: fresh, legacy: false, mismatch: !fresh, entry: entry };
  }

  // Сводка по файлу кэша: { total, fresh, legacy, mismatch }.
  // from/to — если не заданы, берутся из каждой записи.
  stats(exe, from, to) {
    const map = this.get(exe);
    const out = { total: 0, fresh: 0, legacy: 0, mismatch: 0 };
    for (const key of Object.keys(map)) {
      out.total++;
      const entry = map[key];
      if (isLegacyEntry(entry)) {
        out.legacy++;
        continue;
      }
      const f = (from === undefined || from === '') ? (entry.from || '') : from;
      const t = (to === undefined || to === '') ? (entry.to || '') : to;
      if (isFreshEntry(entry, key, f, t)) out.fresh++;
      else out.mismatch++;
    }
    return out;
  }

  // Инвалидация записей кэша по режиму:
  //   stale    — всё не fresh (legacy + mismatch), режим по умолчанию;
  //   legacy   — только записи без v2/fp;
  //   mismatch — только v2 с несовпадающим fp;
  //   all      — все записи.
  // opts: { mode, from, to, dryRun }. dryRun — только подсчёт (файл не
  // меняется, бэкап не создаётся). При реальном удалении: бэкап существующего
  // файла <file>.otbak-<timestamp>; если записи остались — атомарная запись
  // (tmp+rename), если ничего не осталось — файл удаляется. matched=0 —
  // файл не трогаем и бэкап не нужен.
  // Возвращает { ok, total, fresh, legacy, mismatch, matched, removed, kept,
  //              dryRun, backup? }.
  invalidate(exe, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const dryRun = !!o.dryRun;
    const modes = ['stale', 'legacy', 'mismatch', 'all'];
    const mode = modes.indexOf(o.mode) >= 0 ? o.mode : 'stale';
    const map = this.get(exe);
    const keys = Object.keys(map);
    let fresh = 0, legacy = 0, mismatch = 0;
    const matchedKeys = [];
    for (const key of keys) {
      const entry = map[key];
      let kind;
      if (isLegacyEntry(entry)) {
        legacy++;
        kind = 'legacy';
      } else {
        const f = (o.from === undefined || o.from === '') ? (entry.from || '') : o.from;
        const t = (o.to === undefined || o.to === '') ? (entry.to || '') : o.to;
        if (isFreshEntry(entry, key, f, t)) {
          fresh++;
          kind = 'fresh';
        } else {
          mismatch++;
          kind = 'mismatch';
        }
      }
      if (mode === 'all' || kind === mode || (mode === 'stale' && kind !== 'fresh')) {
        matchedKeys.push(key);
      }
    }
    const total = keys.length;
    const matched = matchedKeys.length;
    const out = {
      ok: true, total: total, fresh: fresh, legacy: legacy, mismatch: mismatch,
      matched: matched, removed: 0, kept: total, dryRun: dryRun
    };
    if (dryRun || !matched) return out;
    const file = this.fileFor(exe);
    const backup = fs.existsSync(file) ? backupFile(file) : null;
    if (backup) out.backup = backup;
    const drop = new Set(matchedKeys);
    const remaining = {};
    let kept = 0;
    for (const key of keys) {
      if (drop.has(key)) continue;
      setEntry(remaining, key, map[key]);
      kept++;
    }
    if (kept > 0) {
      fs.mkdirSync(this.dir, { recursive: true });
      writeJsonAtomic(file, JSON.stringify(remaining, null, 1));
    } else {
      try { fs.unlinkSync(file); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    }
    out.removed = matched;
    out.kept = kept;
    return out;
  }

  clear(exe) {
    try { fs.unlinkSync(this.fileFor(exe)); return true; } catch (e) { return false; }
  }
}

module.exports = { TrsCache };
