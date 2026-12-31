'use strict';
// ============================================================
// OpenTranslator — глоссарий терминов (аналог Noun Correction
// оригинала: ключи nounOverride* в LangTL.json).
//
// Хранилище: data/glossary/_global.json (глобальные термины)
// + data/glossary/<sha1(exe)>.json (термины конкретной игры).
// Формат файла: { "<термин>": "<замена>" }.
//
// Авто-применение: пост-обработка результата перевода
// (translateForGame в server/index.js) — правки glossary
// видны сразу, без перевода строк из кэша: в кэше хранится
// «сырой» перевод движка, глоссарий накладывается на ответ.
//
// Защита терминов от ложных срабатываний: для словесных терминов
// (буквы/цифры/пробелы, не CJK) замена идёт по границам слова —
// термин «тест» не трогает «тестовый». Термины с CJK/пунктуацией
// заменяются как подстроки (в CJK границ слов нет).
// Чтение файлов кэшируется по mtime/size (apply вызывается на
// каждую строку перевода — диск не читаем зря).
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

function cloneMap(map) {
  const out = {};
  for (const k of Object.keys(map || {})) {
    if (k === '__proto__') {
      Object.defineProperty(out, k, { value: map[k], enumerable: true, writable: true, configurable: true });
    } else {
      out[k] = map[k];
    }
  }
  return out;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const WORDLIKE_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_ '\u2019-]*$/u;
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/;
const termCache = new Map();

// Скомпилированный матчер термина: {re} для словесных, null — подстрока.
function matcherFor(term) {
  const cached = termCache.get(term);
  if (cached !== undefined) return cached;
  let m = null;
  if (WORDLIKE_RE.test(term) && !CJK_RE.test(term) && !REGEX_META_RE.test(term) &&
      !/\s{2,}/.test(term)) {
    try {
      m = { re: new RegExp('(?<![\\p{L}\\p{N}_])' + escapeRe(term) + '(?![\\p{L}\\p{N}_])', 'gu') };
    } catch (e) { m = null; }
  }
  if (termCache.size > 4000) termCache.clear();
  termCache.set(term, m);
  return m;
}

class GlossaryStore {
  constructor(dir) {
    this.dir = dir;
    this.cache = new Map(); // file -> { mtimeMs, size, map }
  }

  fileFor(exe) {
    // Пустой exe — глобальный файл.
    if (!exe || !String(exe).trim()) return path.join(this.dir, '_global.json');
    return path.join(this.dir, crypto.createHash('sha1').update(normExe(exe)).digest('hex') + '.json');
  }

  read(file) {
    let st = null;
    try { st = fs.statSync(file); } catch (e) { st = null; }
    if (!st) {
      this.cache.delete(file);
      return {};
    }
    const c = this.cache.get(file);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return cloneMap(c.map);
    let map = {};
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      map = raw && typeof raw === 'object' && !Array.isArray(raw) ? cloneMap(raw) : {};
    } catch (e) {
      map = {};
    }
    this.cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, map: cloneMap(map) });
    return map;
  }

  write(file, map) {
    // Атомарная запись (tmp + rename): словарь не бывает полузаписан.
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(map, null, 1), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    try {
      const st = fs.statSync(file);
      this.cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, map: cloneMap(map) });
    } catch (e) { this.cache.delete(file); }
  }

  // Terms для игры: глобальные + per-game (per-game перекрывают глобальные).
  get(exe) {
    // : Object.assign теряет термин '__proto__' (сеттер прототипа) — кладём
    // own-свойством, чтобы он был виден apply()/Object.keys.
    const out = {};
    const add = (m) => {
      for (const k of Object.keys(m || {})) {
        if (k === '__proto__') Object.defineProperty(out, k, { value: m[k], enumerable: true, writable: true, configurable: true });
        else out[k] = m[k];
      }
    };
    add(this.read(this.fileFor('')));
    if (exe) add(this.read(this.fileFor(exe)));
    return out;
  }

  // Только own-термины файла (для UI-таблицы «глобальные/игровые»).
  getOwn(exe) {
    return this.read(this.fileFor(exe || ''));
  }

  // Добавить/изменить термин. Пустой term — игнор (false).
  set(exe, term, replacement) {
    const t = String(term == null ? '' : term);
    if (!t) return false;
    const file = this.fileFor(exe);
    const map = this.read(file);
    const val = String(replacement == null ? '' : replacement);
    // '__proto__' не присваиваем напрямую — иначе термин потеряется
    // (сработает сеттер прототипа, а не создастся своё свойство).
    if (t === '__proto__') {
      Object.defineProperty(map, t, { value: val, enumerable: true, writable: true, configurable: true });
    } else {
      map[t] = val;
    }
    this.write(file, map);
    return true;
  }

  // Удалить термин из файла (не из merger-а). Возвращает, был ли он.
  remove(exe, term) {
    const t = String(term == null ? '' : term);
    if (!t) return false;
    const file = this.fileFor(exe);
    const map = this.read(file);
    // hasOwnProperty, а не `in`: иначе имена из прототипа (toString и т.п.)
    // считались бы существующим термином.
    if (!Object.prototype.hasOwnProperty.call(map, t)) return false;
    delete map[t];
    this.write(file, map);
    return true;
  }

  // Apply: заменить вхождения term→replacement в тексте.
  // Длинные термины первыми (иначе короткий «Аня» съест «Аня input»).
  // Словесные термины — только по границам слова (защита от «тест»→
  // «тестовый»); CJK/пунктуация — подстрокой; opts.whole === false
  // отключает границы слов (режим «как раньше»).
  apply(text, terms, opts) {
    let out = String(text == null ? '' : text);
    const whole = !(opts && opts.whole === false);
    const entries = Object.keys(terms || {})
      .filter(t => t)
      .sort((a, b) => b.length - a.length);
    for (const t of entries) {
      const repl = String(terms[t] == null ? '' : terms[t]);
      if (!repl || repl === t) continue;
      if (out.indexOf(t) < 0) continue;
      const m = whole ? matcherFor(t) : null;
      if (m) out = out.replace(m.re, () => repl);
      else out = out.split(t).join(repl);
    }
    return out;
  }

  // Экспорт словаря (scope: '' — глобальный, exe — игровой).
  exportDoc(exe) {
    return { version: 1, scope: exe ? String(exe) : '', terms: this.getOwn(exe || '') };
  }

  // Импорт: {terms:{термин:замена}} или плоская карта; мерж в scope.
  importDoc(exe, data) {
    let terms = null;
    if (data && typeof data === 'object') {
      if (data.terms && typeof data.terms === 'object' && !Array.isArray(data.terms)) terms = data.terms;
      else if (!Array.isArray(data)) terms = data;
    }
    if (!terms) return { ok: false, error: 'нет terms' };
    let imported = 0, skipped = 0;
    const src = (terms.terms && typeof terms.terms === 'object' && !Array.isArray(terms.terms)) ? terms.terms : terms;
    // : читаем и пишем файл один раз (раньше set() на каждый термин — O(n²) I/O).
    const file = this.fileFor(exe);
    const map = this.read(file);
    for (const k of Object.keys(src)) {
      const term = String(k == null ? '' : k).trim();
      const val = src[k];
      if (!term || term.length > 300 || (typeof val !== 'string' && typeof val !== 'number')) { skipped++; continue; }
      if (imported >= 5000) { skipped++; continue; }
      const v = String(val);
      if (term === '__proto__') Object.defineProperty(map, term, { value: v, enumerable: true, writable: true, configurable: true });
      else map[term] = v;
      imported++;
    }
    if (imported) this.write(file, map);
    return imported ? { ok: true, imported: imported, skipped: skipped } : { ok: false, error: 'нет корректных терминов' };
  }
}

module.exports = { GlossaryStore, normExe };
