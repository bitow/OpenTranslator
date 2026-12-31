'use strict';
// ============================================================
// OpenTranslator — коллекции (аналог coll-функций оригинала:
// collTypes, collReplaceDetails, collReplaceAnalysis).
//
// Коллекция — JSON-файл data/collections/<slug>.json:
//   {
//     id, name, desc,
//     type: 'trs' | 'replace',
//     entries: [{ src, dst, tag }],                    // type 'trs'
//     rules:   [{ find, replace, regex, flags, note }], // type 'replace'
//     created, updated
//   }
//
// type 'trs'     — словарь пар «оригинал → перевод» с тегами/категориями.
//                  apply мержит пары в trs-кэш игры: существующие строки
//                  правятся как ручные (from/to сохраняются, dst/t
//                  обновляются — семантика TrsCache.update), новые строки
//                  добавляются записью put-формата.
// type 'replace' — правила замены по dst-значениям кэша (аналог
//                  collReplace*): find/replace, regex-флаги, заметка.
//
// analyze — dry-run: сколько строк кэша затронет коллекция (без записи).
// ============================================================
const fs = require('fs');
const path = require('path');

const MAX_NAME = 120;
const MAX_DESC = 500;
const MAX_ENTRIES = 20000;
const MAX_RULES = 2000;
const MAX_TAG = 60;
const MAX_NOTE = 300;
// лимиты для regex-правил (защита от ReDoS — правила
// применяются синхронно ко всему кэшу, катастрофический backtracking
// вешает event loop сервера вместе с мостом для запущенных игр).
const MAX_FIND = 300;
const MAX_REPLACE = 500;
const PREVIEW_LIMIT = 10;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// Транслитерация кириллицы для slug'а id: имя файла — только [a-z0-9_-],
// поэтому «Коллекция для Impurities» превращается в 'kollekciya-dlya-impurities'.
const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  і: 'i', ї: 'yi', є: 'ye', ґ: 'g'
};

function slugify(text) {
  const s = String(text == null ? '' : text).toLowerCase();
  let out = '';
  for (const ch of s) {
    if (ch >= 'a' && ch <= 'z') out += ch;
    else if (ch >= '0' && ch <= '9') out += ch;
    else if (Object.prototype.hasOwnProperty.call(TRANSLIT, ch)) out += TRANSLIT[ch];
    else out += '-';
  }
  out = out.replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/g, '');
  return out || 'coll';
}

function validId(id) {
  return ID_RE.test(String(id == null ? '' : id));
}

// ---- разбор текстового представления (textarea в UI) ----

// type 'trs': строки «оригинал<TAB>перевод[<TAB>тег]».
// type 'replace': строки «найти → заменить» (стрелка: →, -> или =>).
//   Regex-правило: «/шаблон/флаги → замена» (флаги по умолчанию g).
// Пустые строки пропускаются; ошибка — с номером строки.
function parseText(type, text) {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  const errors = [];
  if (type === 'trs') {
    const entries = [];
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      const parts = line.split('\t');
      if (parts.length < 2) {
        errors.push('строка ' + (i + 1) + ': нужен TAB между оригиналом и переводом');
        return;
      }
      if (!parts[0].trim()) {
        errors.push('строка ' + (i + 1) + ': пустой оригинал');
        return;
      }
      entries.push({ src: parts[0], dst: parts[1], tag: parts[2] ? parts[2].trim() : '' });
    });
    if (errors.length) throw new Error(errors.slice(0, 3).join('; '));
    return { entries: entries };
  }
  if (type === 'replace') {
    const rules = [];
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      // Разделитель ищем по приоритету: «→», затем «->», затем «=>».
      let idx = line.indexOf('→');
      let sepLen = 1;
      if (idx < 0) { idx = line.indexOf('->'); sepLen = 2; }
      if (idx < 0) { idx = line.indexOf('=>'); sepLen = 2; }
      if (idx < 0) {
        errors.push('строка ' + (i + 1) + ': нужна стрелка «→» между «найти» и «заменить»');
        return;
      }
      const left = line.slice(0, idx).trim();
      const right = line.slice(idx + sepLen).trim();
      if (!left) { errors.push('строка ' + (i + 1) + ': пустой шаблон поиска'); return; }
      let find = left, regex = false, flags = '';
      const m = left.match(/^\/(.+)\/([a-z]*)$/);
      if (m) { find = m[1]; regex = true; flags = m[2] || 'g'; }
      rules.push({ find: find, replace: right, regex: regex, flags: flags, note: '' });
    });
    if (errors.length) throw new Error(errors.slice(0, 3).join('; '));
    return { rules: rules };
  }
  throw new Error('тип коллекции: trs | replace');
}

// Обратное преобразование документа в текст для textarea.
function serializeText(doc) {
  if (!doc || typeof doc !== 'object') return '';
  if (doc.type === 'replace') {
    return (doc.rules || []).map(r => {
      const left = r.regex
        ? '/' + r.find + '/' + ((r.flags && r.flags !== 'g') ? r.flags : '')
        : r.find;
      return left + ' → ' + (r.replace == null ? '' : r.replace);
    }).join('\n');
  }
  return (doc.entries || []).map(e =>
    e.src + '\t' + (e.dst == null ? '' : e.dst) + (e.tag ? '\t' + e.tag : '')
  ).join('\n');
}

// ---- нормализация/валидация документа ----

function normalizeEntries(arr) {
  if (!Array.isArray(arr)) throw new Error('entries — массив пар {src, dst, tag?}');
  if (arr.length > MAX_ENTRIES) throw new Error('слишком много пар (макс. ' + MAX_ENTRIES + ')');
  return arr.map((e, i) => {
    let x = e;
    if (Array.isArray(x)) x = { src: x[0], dst: x[1], tag: x[2] };
    else if (typeof x === 'string') { const p = x.split('\t'); x = { src: p[0], dst: p[1], tag: p[2] }; }
    if (!x || typeof x !== 'object') throw new Error('пара #' + (i + 1) + ': нужен объект {src, dst}');
    const src = String(x.src == null ? '' : x.src);
    if (!src.trim()) throw new Error('пара #' + (i + 1) + ': пустой оригинал');
    return {
      src: src,
      dst: String(x.dst == null ? '' : x.dst),
      tag: String(x.tag == null ? '' : x.tag).trim().slice(0, MAX_TAG)
    };
  });
}

function normalizeRules(arr) {
  if (!Array.isArray(arr)) throw new Error('rules — массив правил {find, replace, regex?, flags?, note?}');
  if (arr.length > MAX_RULES) throw new Error('слишком много правил (макс. ' + MAX_RULES + ')');
  return arr.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('правило #' + (i + 1) + ': нужен объект {find, replace}');
    const find = String(r.find == null ? '' : r.find);
    if (!find) throw new Error('правило #' + (i + 1) + ': пустой find');
    if (find.length > MAX_FIND) throw new Error('правило #' + (i + 1) + ': find длиннее ' + MAX_FIND + ' символов');
    const replace = String(r.replace == null ? '' : r.replace);
    if (replace.length > MAX_REPLACE) throw new Error('правило #' + (i + 1) + ': replace длиннее ' + MAX_REPLACE + ' символов');
    const regex = !!r.regex;
    let flags = '';
    if (regex) {
      const f = String(r.flags == null ? '' : r.flags).replace(/[^gimsuy]/g, '');
      flags = f.indexOf('g') >= 0 ? f : 'g' + f;
      // ReDoS-эвристика — запрещаем вложенные квантификаторы
      // вида (a+)+, (.*)*, (x|y+)+ и повторы квантификаторов (++/**): они
      // дают экспоненциальный backtracking на длинных строках кэша.
      if (/\((?:[^()\\]|\\.)*[+*][^()]*\)\s*[+*{]/.test(find) || /[+*]\s*[+*{]/.test(find)) {
        throw new Error('правило #' + (i + 1) + ': regex с вложенным квантификатором опасен (ReDoS)');
      }
      try { new RegExp(find, flags); }
      catch (e) { throw new Error('правило #' + (i + 1) + ': регулярка не компилируется — ' + e.message); }
    }
    return {
      find: find,
      replace: replace,
      regex: regex,
      flags: flags,
      note: String(r.note == null ? '' : r.note).trim().slice(0, MAX_NOTE)
    };
  });
}

// Собрать канонический документ из тела запроса/файла. opts.prev — прежняя
// версия (для обновления: created сохраняется, а отсутствующие поля
// наследуются). Бросает Error с понятным текстом — API отдаёт 400.
function normalizeDoc(raw, opts) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const prev = (opts && opts.prev) || null;
  const name = String(src.name == null ? (prev && prev.name) || '' : src.name).trim();
  if (!name) throw new Error('нужно название коллекции');
  if (name.length > MAX_NAME) throw new Error('название слишком длинное (макс. ' + MAX_NAME + ')');
  const type = String(src.type == null ? (prev && prev.type) || '' : src.type).trim().toLowerCase();
  if (type !== 'trs' && type !== 'replace') throw new Error('тип коллекции: trs | replace');
  const id = String(src.id == null ? (prev && prev.id) || '' : src.id).trim();
  if (id && !validId(id)) throw new Error('недопустимый id (a-z, 0-9, -, _; до 64)');
  const desc = String(src.desc == null ? (prev && prev.desc) || '' : src.desc).trim();
  if (desc.length > MAX_DESC) throw new Error('описание слишком длинное (макс. ' + MAX_DESC + ')');

  let entries = [];
  let rules = [];
  if (type === 'trs') {
    let arr = src.entries;
    if (arr === undefined && typeof src.text === 'string') arr = parseText('trs', src.text).entries;
    if (arr === undefined && prev && prev.type === 'trs') arr = prev.entries;
    if (arr === undefined) arr = [];
    entries = normalizeEntries(arr);
  } else {
    let arr = src.rules;
    if (arr === undefined && typeof src.text === 'string') arr = parseText('replace', src.text).rules;
    if (arr === undefined && prev && prev.type === 'replace') arr = prev.rules;
    if (arr === undefined) arr = [];
    rules = normalizeRules(arr);
  }
  const now = Date.now();
  return {
    id: id,
    name: name,
    desc: desc,
    type: type,
    entries: entries,
    rules: rules,
    created: (prev && prev.created) || (Number(src.created) || now),
    updated: now
  };
}

// ---- применение к кэшу (общая логика для analyze и apply) ----

// Одно правило замены по строке. Возвращает { dst, changed }.
function applyRule(text, rule) {
  let out = String(text == null ? '' : text);
  if (!rule || !rule.find) return { dst: out, changed: false };
  let next;
  if (rule.regex) {
    let re;
    try { re = new RegExp(rule.find, rule.flags || 'g'); }
    catch (e) { return { dst: out, changed: false }; }
    next = out.replace(re, rule.replace);
  } else {
    next = out.split(rule.find).join(rule.replace);
  }
  return { dst: next, changed: next !== out };
}

// Все правила по строке последовательно (каждое видит результат предыдущего).
// ops — сколько правил реально изменило строку (это и есть «замены»).
function applyRulesToText(text, rules) {
  let out = String(text == null ? '' : text);
  let ops = 0;
  for (const r of (rules || [])) {
    const res = applyRule(out, r);
    if (res.changed) { out = res.dst; ops++; }
  }
  return { dst: out, ops: ops };
}

function previewItem(text, before, after, kind) {
  return { text: text, before: before, after: after, kind: kind };
}

// Dry-run: сколько строк кэша (map = trs.get(exe)) затронет коллекция.
//   total    — строк в кэше;
//   affected — строк изменится (trs: обновления + новые; replace: правки dst);
//   changes  — операций: trs — пар с совпадением/добавлением, replace —
//              применений правил, изменивших строку;
//   added    — trs: новых строк будет добавлено (replace: 0);
//   preview  — до 10 примеров { text, before, after, kind }.
function analyzeCollection(doc, map) {
  const m = map && typeof map === 'object' ? map : {};
  const keys = Object.keys(m);
  let affected = 0, changes = 0, added = 0;
  const preview = [];
  if (doc && doc.type === 'replace') {
    for (const k of keys) {
      const e = m[k];
      if (!e || typeof e.dst !== 'string') continue;
      const r = applyRulesToText(e.dst, doc.rules);
      if (r.ops > 0) {
        affected++;
        changes += r.ops;
        if (preview.length < PREVIEW_LIMIT) preview.push(previewItem(k, e.dst, r.dst, 'replace'));
      }
    }
  } else {
    for (const e of ((doc && doc.entries) || [])) {
      // Только own-свойство: термин '__proto__' иначе находил бы прототип m.
      const cur = Object.prototype.hasOwnProperty.call(m, e.src) ? m[e.src] : null;
      if (cur && typeof cur === 'object') {
        if (String(cur.dst == null ? '' : cur.dst) !== e.dst) {
          affected++;
          changes++;
          if (preview.length < PREVIEW_LIMIT) preview.push(previewItem(e.src, String(cur.dst == null ? '' : cur.dst), e.dst, 'update'));
        }
      } else {
        added++;
        affected++;
        changes++;
        if (preview.length < PREVIEW_LIMIT) preview.push(previewItem(e.src, '', e.dst, 'add'));
      }
    }
  }
  return { total: keys.length, affected: affected, changes: changes, added: added, preview: preview };
}

// Применить коллекцию к кэшу игры (trs — экземпляр TrsCache).
//   trs:     trs.merge(exe, entries, from, to) — обновляет существующие
//            строки (from/to сохраняются, dst/t обновляются) и добавляет
//            отсутствующие; applied = пар в коллекции, changed = строк
//            кэша реально изменено (обновления + новые).
//   replace: правила по dst каждой строки; applied = применений правил,
//            changed = строк изменено.
// Возвращает { applied, changed, added }.
function applyCollection(doc, trs, exe, opts) {
  const o = opts || {};
  if (!doc) throw new Error('коллекция не найдена');
  if (doc.type === 'replace') {
    const map = trs.get(exe);
    let applied = 0, changed = 0;
    for (const k of Object.keys(map)) {
      const e = map[k];
      if (!e || typeof e.dst !== 'string') continue;
      const r = applyRulesToText(e.dst, doc.rules);
      if (r.ops > 0) {
        e.dst = r.dst;
        e.t = Date.now();
        applied += r.ops;
        changed++;
      }
    }
    if (changed) {
      // Атомарная запись (tmp + rename), как в TrsCache writeJsonAtomic:
      // читатель кэша не должен увидеть полузаписанный JSON.
      fs.mkdirSync(trs.dir, { recursive: true });
      const file = trs.fileFor(exe);
      const tmp = file + '.' + process.pid + '.tmp';
      try {
        fs.writeFileSync(tmp, JSON.stringify(map, null, 1), 'utf8');
        fs.renameSync(tmp, file);
      } catch (e) {
        try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
        throw e;
      }
    }
    return { applied: applied, changed: changed, added: 0 };
  }
  const res = trs.merge(exe, doc.entries || [], o.from || 'ja', o.to || 'ru');
  return { applied: res.applied, changed: res.changed, added: res.added };
}

function summary(doc) {
  return {
    id: doc.id,
    name: doc.name,
    desc: doc.desc || '',
    type: doc.type,
    count: doc.type === 'replace' ? (doc.rules || []).length : (doc.entries || []).length,
    created: doc.created || 0,
    updated: doc.updated || 0
  };
}

// ---- хранилище: data/collections/*.json ----
class CollectionsStore {
  constructor(dir) {
    this.dir = dir;
  }

  fileFor(id) {
    if (!validId(id)) return null;
    return path.join(this.dir, id + '.json');
  }

  read(file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    } catch (e) {
      return null;
    }
  }

  write(doc) {
    // Атомарная запись (tmp + rename): файл коллекции не бывает полузаписан.
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.fileFor(doc.id);
    const tmp = file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
  }

  // Свободный id из slug'а имени: base, base-2, base-3…
  uniqueId(base) {
    const b = base || 'coll';
    let id = b;
    let n = 2;
    while (fs.existsSync(path.join(this.dir, id + '.json'))) {
      id = b.slice(0, 56).replace(/-+$/g, '') + '-' + n;
      n++;
    }
    return id;
  }

  // Список коллекций (сводки без массивов пар/правил), новые сверху.
  list() {
    let files = [];
    try { files = fs.readdirSync(this.dir); } catch (e) { return []; }
    const out = [];
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const doc = this.read(path.join(this.dir, f));
      if (!doc || !doc.id) continue;
      out.push(summary(doc));
    }
    out.sort((a, b) => (b.updated || 0) - (a.updated || 0));
    return out;
  }

  get(id) {
    const f = this.fileFor(id);
    return f ? this.read(f) : null;
  }

  has(id) {
    const f = this.fileFor(id);
    return !!f && fs.existsSync(f);
  }

  // Создать или обновить. Явный id + файл существует — обновление
  // (created сохраняется, отсутствующие поля наследуются от прежней версии);
  // без id — создание со slug'ом из имени (уникализируется).
  upsert(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    let id = String(src.id == null ? '' : src.id).trim();
    if (id && !validId(id)) throw new Error('недопустимый id (a-z, 0-9, -, _; до 64)');
    const prev = id ? this.get(id) : null;
    const doc = normalizeDoc(Object.assign({}, src, { id: id }), { prev: prev });
    if (!id) doc.id = this.uniqueId(slugify(doc.name));
    this.write(doc);
    return doc;
  }

  remove(id) {
    const f = this.fileFor(id);
    if (!f || !fs.existsSync(f)) return false;
    try { fs.unlinkSync(f); return true; } catch (e) { return false; }
  }
}

module.exports = {
  CollectionsStore,
  normalizeDoc,
  normalizeEntries,
  normalizeRules,
  parseText,
  serializeText,
  slugify,
  validId,
  applyRule,
  applyRulesToText,
  analyzeCollection,
  applyCollection,
  summary,
  ID_RE
};
