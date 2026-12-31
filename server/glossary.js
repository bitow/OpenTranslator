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
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

class GlossaryStore {
  constructor(dir) {
    this.dir = dir;
  }

  fileFor(exe) {
    // Пустой exe — глобальный файл.
    if (!exe || !String(exe).trim()) return path.join(this.dir, '_global.json');
    return path.join(this.dir, crypto.createHash('sha1').update(normExe(exe)).digest('hex') + '.json');
  }

  read(file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch (e) {
      return {};
    }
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
  }

  // Terms для игры: глобальные + per-game (per-game перекрывают глобальные).
  get(exe) {
    return Object.assign({}, this.read(this.fileFor('')), exe ? this.read(this.fileFor(exe)) : {});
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

  // Apply: заменить все вхождения term→replacement в тексте.
  // Длинные термины первыми (иначе короткий «Аня» съест «Аня input»).
  apply(text, terms) {
    let out = String(text == null ? '' : text);
    const entries = Object.keys(terms || {})
      .filter(t => t)
      .sort((a, b) => b.length - a.length);
    for (const t of entries) {
      const repl = String(terms[t] == null ? '' : terms[t]);
      if (!repl || repl === t) continue;
      out = out.split(t).join(repl);
    }
    return out;
  }
}

module.exports = { GlossaryStore, normExe };