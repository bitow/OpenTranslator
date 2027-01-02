'use strict';
// ============================================================
// OpenTranslator — журнал показанных сообщений игры (0.92).
//
// Назначение: сервер хранит пары «оригинал → перевод» (src/dst)
// вместе с контекстом показа (карта/событие/страница/команда),
// чтобы UI мог показать историю сообщений и обогатить её данными
// игры (события, переменные, переключатели).
//
// Файл на игру: <dir>/<sha1(normExe)>.json (по умолчанию data/msglog).
// Формат: { v:1, exe, entries:[...], nextId }.
// Запись:
//   { id:'m<seq>', ts, src, dst, engine, kind, from, to,
//     mapId, eventId, page, cmdIndex, count, meta?, contextData?, enrichError? }
//   src — оригинал строки, dst — перевод; хранятся ОБА всегда.
//   ctx (mapId/eventId/page/cmdIndex) — целое >= 0 или null.
//
// API фабрики createMessageLog({dir, now?, maxEntries=5000,
// maxTextLen=4000, enrich?, dedupMs=1500}):
//   append(gameExe, entry) -> {ok:true, entry} | {ok:false, error}
//     (если enrich вернул Promise — Promise<{ok:true, entry}>)
//   list(gameExe, {limit=200, since?, cursor?, search?})
//     -> {ok, total, matched, count, entries, hasMore, nextCursor}
//   get(gameExe, id) -> entry|null
//   clear(gameExe) -> {ok, cleared}
//   stats(gameExe) -> {total, firstTs, lastTs}
//   enrichEntry(entry) -> entry|Promise<entry> (sync/async enrich)
//
// Хранение: ленивая загрузка + кэш в памяти, атомарная запись
// (tmp + rename), ключ — sha1(normExe) (только hex, вне dir выйти
// нельзя). Битый/слишком большой файл читается как пустой журнал.
// Кольцо: не более maxEntries записей и не более maxFileBytes байт
// (maxEntries*4KB, но не меньше 128KB) — старые записи вытесняются.
//
// Дедупликация: подряд идущие идентичные src+dst+ctx в пределах
// dedupMs (1500 мс) склеиваются в одну запись: count++, ts — время
// последнего показа. Разные показы (другая строка/ctx/пауза > окна)
// не склеиваются.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_DIR = path.join(__dirname, '..', 'data', 'msglog');
const MAX_ENTRIES = 5000;
const MAX_TEXT_LEN = 4000;
const DEDUP_MS = 1500;
// Минимальный бюджет файла: даже при маленьком maxEntries (тесты/кастом)
// одна запись с длинным текстом должна помещаться целиком.
const MIN_FILE_BYTES = 128 * 1024;
// Запрещённые ключи (prototype pollution) — не попадают в meta/contextData.
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CTX_FIELDS = ['mapId', 'eventId', 'page', 'cmdIndex'];
const MAX_CTX_INT = 2147483647;

// Лимиты безопасной JSON-копии для meta и contextData.
const META_LIMITS = { maxDepth: 4, maxKeys: 32, maxArray: 64, maxString: 300, maxBytes: 2048 };
const CTX_LIMITS = { maxDepth: 6, maxKeys: 64, maxArray: 256, maxString: 1000, maxBytes: 16384 };

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function normExe(exe) {
  return String(exe == null ? '' : exe).trim().toLowerCase().replace(/\//g, '\\');
}

// Ключ файла журнала — sha1 от нормализованного пути exe (40 hex).
function keyFor(exe) {
  return crypto.createHash('sha1').update(normExe(exe)).digest('hex');
}

function isPlainObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function errMsg(e) {
  return String((e && e.message) || e || 'ошибка').slice(0, 200);
}

// Безопасная JSON-копия значения: только примитивы/массивы/объекты,
// без прототипных ключей, с ограничением глубины/ширины/строк и общего
// бюджета. undefined = поле отбрасывается.
function sanitizeValue(v, lim, budget, depth, seen) {
  if (v === null) return null;
  const t = typeof v;
  if (t === 'string') {
    const s = v.length > lim.maxString ? v.slice(0, lim.maxString) : v;
    const cost = Buffer.byteLength(s, 'utf8') + 2;
    if (budget.used + cost > lim.maxBytes) return undefined;
    budget.used += cost;
    return s;
  }
  if (t === 'number') {
    if (!Number.isFinite(v)) return undefined;
    if (budget.used + 8 > lim.maxBytes) return undefined;
    budget.used += 8;
    return v;
  }
  if (t === 'boolean') {
    if (budget.used + 5 > lim.maxBytes) return undefined;
    budget.used += 5;
    return v;
  }
  if (t !== 'object') return undefined; // функции/symbol/bigint/undefined
  if (depth >= lim.maxDepth) return undefined;
  if (seen.has(v)) return undefined; // цикл
  seen.add(v);
  try {
    if (Array.isArray(v)) {
      const out = [];
      const n = Math.min(v.length, lim.maxArray);
      for (let i = 0; i < n; i++) {
        if (budget.used >= lim.maxBytes) break;
        const x = sanitizeValue(v[i], lim, budget, depth + 1, seen);
        if (x !== undefined) out.push(x);
      }
      return out;
    }
    const out = {};
    let n = 0;
    for (const rawKey of Object.keys(v)) {
      if (BAD_KEYS.has(rawKey)) continue;
      if (n >= lim.maxKeys) break;
      if (budget.used >= lim.maxBytes) break;
      const key = String(rawKey).slice(0, 80);
      if (BAD_KEYS.has(key)) continue;
      const x = sanitizeValue(v[rawKey], lim, budget, depth + 1, seen);
      if (x === undefined) continue;
      // ключ проверен на BAD_KEYS — присваивание не меняет прототип
      out[key] = x;
      n++;
    }
    return out;
  } finally {
    seen.delete(v);
  }
}

// meta записи: только плоский объект (мусор/массивы/строки отбрасываются).
function sanitizeMeta(raw) {
  if (!isPlainObj(raw)) return null;
  const out = sanitizeValue(raw, META_LIMITS, { used: 0 }, 0, new WeakSet());
  if (!isPlainObj(out)) return null;
  return Object.keys(out).length ? out : null;
}

// contextData результата enrich: любой JSON-значение, но безопасно и с лимитами.
function sanitizeContextData(raw) {
  if (raw === undefined || raw === null) return null;
  const out = sanitizeValue(raw, CTX_LIMITS, { used: 0 }, 0, new WeakSet());
  return out === undefined ? null : out;
}

// ctx-поле: целое >= 0 или null. Принимаем число или строку из цифр.
function toCtxInt(v) {
  let n;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string') {
    const s = v.trim();
    if (!/^\d+$/.test(s)) return null;
    n = Number(s);
  } else return null;
  if (!Number.isFinite(n)) return null;
  n = Math.trunc(n);
  if (n < 0 || n > MAX_CTX_INT) return null;
  return n;
}

function cleanShortStr(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

function resolveTs(raw, cfg) {
  if (hasOwn(raw, 'ts') && typeof raw.ts === 'number' && Number.isFinite(raw.ts) && raw.ts > 0) {
    return Math.floor(raw.ts);
  }
  let t = Number(cfg.now());
  if (!Number.isFinite(t) || t <= 0) t = Date.now();
  return Math.floor(t);
}

// Строгая валидация новой записи (append).
function validateEntry(raw, cfg) {
  if (!isPlainObj(raw)) return { ok: false, error: 'запись должна быть объектом' };
  if (!hasOwn(raw, 'src') || typeof raw.src !== 'string') return { ok: false, error: 'src должен быть строкой' };
  const src = raw.src;
  if (!src.trim()) return { ok: false, error: 'пустой src' };
  if (src.length > cfg.maxTextLen) return { ok: false, error: 'src длиннее ' + cfg.maxTextLen };
  let dst = hasOwn(raw, 'dst') ? raw.dst : '';
  if (dst === null || dst === undefined) dst = '';
  if (typeof dst !== 'string') return { ok: false, error: 'dst должен быть строкой' };
  if (dst.length > cfg.maxTextLen) return { ok: false, error: 'dst длиннее ' + cfg.maxTextLen };

  // ctx можно передать и плоско (mapId/...), и вложенно (ctx:{...}).
  const nested = (hasOwn(raw, 'ctx') && isPlainObj(raw.ctx)) ? raw.ctx : {};
  const pick = (k) => {
    if (hasOwn(raw, k)) return raw[k];
    if (hasOwn(nested, k)) return nested[k];
    return null;
  };
  const entry = {
    id: '',
    ts: resolveTs(raw, cfg),
    src: src,
    dst: dst,
    engine: cleanShortStr(hasOwn(raw, 'engine') ? raw.engine : null, 32),
    kind: cleanShortStr(hasOwn(raw, 'kind') ? raw.kind : null, 32),
    from: cleanShortStr(hasOwn(raw, 'from') ? raw.from : null, 32),
    to: cleanShortStr(hasOwn(raw, 'to') ? raw.to : null, 32),
    mapId: toCtxInt(pick('mapId')),
    eventId: toCtxInt(pick('eventId')),
    page: toCtxInt(pick('page')),
    cmdIndex: toCtxInt(pick('cmdIndex')),
    count: 1
  };
  const meta = hasOwn(raw, 'meta') ? sanitizeMeta(raw.meta) : null;
  if (meta) entry.meta = meta;
  return { ok: true, entry: entry };
}

// Мягкая нормализация записи из файла (битые/чужие поля отбрасываются).
function normalizeStored(r, cfg) {
  if (!isPlainObj(r)) return null;
  const id = (typeof r.id === 'string' && r.id.trim()) ? r.id.trim().slice(0, 64) : null;
  if (!id) return null;
  if (typeof r.ts !== 'number' || !Number.isFinite(r.ts) || r.ts <= 0) return null;
  if (typeof r.src !== 'string' || !r.src.trim()) return null;
  const src = r.src.length > cfg.maxTextLen ? r.src.slice(0, cfg.maxTextLen) : r.src;
  const dstRaw = typeof r.dst === 'string' ? r.dst : '';
  const dst = dstRaw.length > cfg.maxTextLen ? dstRaw.slice(0, cfg.maxTextLen) : dstRaw;
  const e = {
    id: id,
    ts: Math.floor(r.ts),
    src: src,
    dst: dst,
    engine: cleanShortStr(r.engine, 32),
    kind: cleanShortStr(r.kind, 32),
    from: cleanShortStr(r.from, 32),
    to: cleanShortStr(r.to, 32),
    mapId: toCtxInt(r.mapId),
    eventId: toCtxInt(r.eventId),
    page: toCtxInt(r.page),
    cmdIndex: toCtxInt(r.cmdIndex),
    count: (Number.isInteger(r.count) && r.count >= 1) ? r.count : 1
  };
  const meta = sanitizeMeta(r.meta);
  if (meta) e.meta = meta;
  if (hasOwn(r, 'contextData') && r.contextData !== undefined) {
    e.contextData = sanitizeContextData(r.contextData);
  }
  if (typeof r.enrichError === 'string' && r.enrichError) e.enrichError = r.enrichError.slice(0, 200);
  return e;
}

function seqOfId(id) {
  const m = /^m(\d+)$/.exec(String(id == null ? '' : id));
  return m ? Number(m[1]) : null;
}

function seqOfCursor(c) {
  if (typeof c === 'number' && Number.isFinite(c)) return Math.trunc(c);
  const s = String(c == null ? '' : c).trim();
  const m = /^m(\d+)$/.exec(s);
  if (m) return Number(m[1]);
  if (/^\d+$/.test(s)) return Number(s);
  return null;
}

function cloneEntry(e) {
  if (!e) return e;
  return JSON.parse(JSON.stringify(e));
}

function sameCtx(a, b) {
  for (const k of CTX_FIELDS) if (a[k] !== b[k]) return false;
  return true;
}

// Подряд идущие идентичные src+dst+ctx в пределах окна дедуплицируются.
function canMerge(last, next, dedupMs) {
  if (!last) return false;
  if (last.src !== next.src || last.dst !== next.dst) return false;
  if (!sameCtx(last, next)) return false;
  const d = next.ts - last.ts;
  return d >= 0 && d <= dedupMs;
}

function attachContext(entry, val) {
  if (val === undefined) return; // enrich ничего не вернул — поле не трогаем
  entry.contextData = sanitizeContextData(val);
  delete entry.enrichError;
}

function applyEnrichError(entry, err) {
  entry.contextData = null;
  entry.enrichError = errMsg(err);
}

// ============================================================
// Фабрика журнала.
// ============================================================
function createMessageLog(opts) {
  const o = isPlainObj(opts) ? opts : {};
  const dir = path.resolve(o.dir ? String(o.dir) : DEFAULT_DIR);
  const maxEntriesRaw = parseInt(o.maxEntries, 10);
  const maxEntries = Number.isFinite(maxEntriesRaw) && maxEntriesRaw > 0 ? maxEntriesRaw : MAX_ENTRIES;
  const maxTextRaw = parseInt(o.maxTextLen, 10);
  const maxTextLen = Number.isFinite(maxTextRaw) && maxTextRaw > 0 ? maxTextRaw : MAX_TEXT_LEN;
  const dedupRaw = Number(o.dedupMs);
  const dedupMs = Number.isFinite(dedupRaw) && dedupRaw >= 0 ? Math.floor(dedupRaw) : DEDUP_MS;
  const nowFn = typeof o.now === 'function' ? o.now : () => Date.now();
  const enrichFn = typeof o.enrich === 'function' ? o.enrich : null;
  const maxFileBytes = Math.max(MIN_FILE_BYTES, maxEntries * 4096);
  const maxReadBytes = maxFileBytes * 2;
  const cfg = { maxTextLen: maxTextLen, now: nowFn };

  const cache = new Map(); // key -> doc {v, exe, entries, nextId}
  let tmpSeq = 0;

  // Путь файла по ключу: key — только hex sha1, поэтому выйти за dir нельзя;
  // дополнительно проверяем, что родительский каталог ровно dir.
  function fileByKey(key) {
    if (!/^[0-9a-f]{40}$/.test(String(key))) throw new Error('некорректный ключ журнала');
    const file = path.resolve(dir, key + '.json');
    if (path.dirname(file) !== dir) throw new Error('путь журнала вне каталога');
    return file;
  }

  function fileFor(gameExe) {
    return fileByKey(keyFor(gameExe));
  }

  function checkExe(gameExe) {
    if (typeof gameExe !== 'string') return null;
    const s = gameExe.trim();
    if (!s || s.length > 1024) return null;
    return s;
  }

  function emptyDoc(exe) {
    return { v: 1, exe: exe, entries: [], nextId: 1 };
  }

  // Ленивая загрузка: кэш в памяти; битый/гигантский файл → пустой журнал.
  function load(exe) {
    const key = keyFor(exe);
    const hit = cache.get(key);
    if (hit) return hit;
    let doc = emptyDoc(exe);
    let file = null;
    try { file = fileByKey(key); } catch (e) { file = null; }
    if (file) {
      let st = null;
      try { st = fs.statSync(file); } catch (e) { st = null; }
      if (st && st.isFile() && st.size > 0 && st.size <= maxReadBytes) {
        try {
          const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (isPlainObj(raw) && Array.isArray(raw.entries)) {
            const list = [];
            for (const r of raw.entries) {
              const e = normalizeStored(r, cfg);
              if (e) list.push(e);
            }
            const entries = list.length > maxEntries ? list.slice(-maxEntries) : list;
            let nextId = (Number.isInteger(raw.nextId) && raw.nextId > 0) ? raw.nextId : 1;
            for (const e of entries) {
              const seq = seqOfId(e.id);
              if (seq !== null && seq >= nextId) nextId = seq + 1;
            }
            doc = {
              v: 1,
              exe: (typeof raw.exe === 'string' && raw.exe.trim()) ? raw.exe.trim().slice(0, 1024) : exe,
              entries: entries,
              nextId: nextId
            };
          }
        } catch (e) {
          // битый JSON / ошибка чтения — начинаем с пустого журнала
          doc = emptyDoc(exe);
        }
      }
    }
    cache.set(key, doc);
    return doc;
  }

  // Кольцо + бюджет файла: старые записи вытесняются; последнюю не удаляем.
  function trimDoc(doc) {
    if (doc.entries.length > maxEntries) doc.entries.splice(0, doc.entries.length - maxEntries);
    let json = JSON.stringify(doc);
    while (doc.entries.length > 1 && Buffer.byteLength(json, 'utf8') > maxFileBytes) {
      const drop = Math.max(1, Math.floor(doc.entries.length / 4));
      doc.entries.splice(0, Math.min(drop, doc.entries.length - 1));
      json = JSON.stringify(doc);
    }
    return json;
  }

  // Атомарная запись (tmp + rename). Бросает исключение при ошибке диска.
  function persist(key, doc) {
    fs.mkdirSync(dir, { recursive: true });
    const file = fileByKey(key);
    const tmp = file + '.' + process.pid + '.' + (++tmpSeq) + '.tmp';
    const json = trimDoc(doc);
    try {
      fs.writeFileSync(tmp, json, 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
  }

  function persistQuiet(key, doc) {
    try { persist(key, doc); } catch (e) { /* ошибка журнала не ломает вызывающего */ }
  }

  function persistIfPresent(key, entry) {
    const cur = cache.get(key);
    if (!cur || cur.entries.indexOf(entry) < 0) return;
    persistQuiet(key, cur);
  }

  function rollbackAppend(doc, entry, prevNextId) {
    const idx = doc.entries.lastIndexOf(entry);
    if (idx >= 0) doc.entries.splice(idx, 1);
    doc.nextId = prevNextId;
  }

  // ------------------------------------------------------------
  // append(gameExe, entry) -> {ok:true, entry} | {ok:false, error}
  // Если enrich асинхронный — возвращается Promise<{ok:true, entry}>.
  // ------------------------------------------------------------
  function append(gameExe, rawEntry) {
    const exe = checkExe(gameExe);
    if (!exe) return { ok: false, error: 'некорректный gameExe' };
    const v = validateEntry(rawEntry, cfg);
    if (!v.ok) return { ok: false, error: v.error };
    const candidate = v.entry;
    const key = keyFor(exe);
    const doc = load(exe);

    // Дедупликация подряд идущих идентичных показов.
    const last = doc.entries[doc.entries.length - 1];
    if (last && canMerge(last, candidate, dedupMs)) {
      const prevCount = last.count;
      const prevTs = last.ts;
      last.count = (Number(last.count) || 1) + 1;
      last.ts = candidate.ts;
      try {
        persist(key, doc);
      } catch (e) {
        last.count = prevCount;
        last.ts = prevTs;
        return { ok: false, error: 'ошибка записи журнала: ' + errMsg(e) };
      }
      return { ok: true, entry: cloneEntry(last) };
    }

    const prevNextId = doc.nextId;
    candidate.id = 'm' + prevNextId;
    doc.nextId = prevNextId + 1;
    doc.entries.push(candidate);

    // enrich: sync-результат прикрепляем до записи (одна запись на диск);
    // Promise — запись сразу, contextData дописываем по готовности.
    let asyncResult = null;
    if (enrichFn) {
      let res;
      let threw = null;
      try {
        res = enrichFn(cloneEntry(candidate));
      } catch (e) {
        threw = e;
      }
      if (threw) {
        applyEnrichError(candidate, threw);
      } else if (res && typeof res.then === 'function') {
        asyncResult = res;
      } else {
        attachContext(candidate, res);
      }
    }

    try {
      persist(key, doc);
    } catch (e) {
      rollbackAppend(doc, candidate, prevNextId);
      return { ok: false, error: 'ошибка записи журнала: ' + errMsg(e) };
    }

    if (asyncResult) {
      return Promise.resolve(asyncResult).then(
        val => {
          attachContext(candidate, val);
          persistIfPresent(key, candidate);
          return { ok: true, entry: cloneEntry(candidate) };
        },
        err => {
          // ошибка enrich не ломает append — запись остаётся, contextData:null
          applyEnrichError(candidate, err);
          persistIfPresent(key, candidate);
          return { ok: true, entry: cloneEntry(candidate) };
        }
      );
    }
    return { ok: true, entry: cloneEntry(candidate) };
  }

  // ------------------------------------------------------------
  // enrichEntry(entry) — ручное обогащение записи (sync или async enrich).
  // Ошибки enrich не бросаются: contextData:null + enrichError.
  // ------------------------------------------------------------
  function enrichEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    if (!enrichFn) return entry;
    let res;
    try {
      res = enrichFn(cloneEntry(entry));
    } catch (e) {
      applyEnrichError(entry, e);
      return entry;
    }
    if (res && typeof res.then === 'function') {
      return Promise.resolve(res).then(
        val => { attachContext(entry, val); return entry; },
        err => { applyEnrichError(entry, err); return entry; }
      );
    }
    attachContext(entry, res);
    return entry;
  }

  // ------------------------------------------------------------
  // list(gameExe, {limit=200, since, sinceTs, cursor, search})
  // Хронологический порядок (старые → новые), последние limit.
  // total — всего записей в хранилище; matched — под фильтр;
  // count — сколько возвращено.
  // since — ts (строго больше); cursor — id ('m12') или номер seq.
  // ------------------------------------------------------------
  function list(gameExe, opts) {
    const exe = checkExe(gameExe);
    if (!exe) {
      return { ok: false, error: 'некорректный gameExe', total: 0, matched: 0, count: 0, entries: [], hasMore: false, nextCursor: null };
    }
    const lo = isPlainObj(opts) ? opts : {};
    const doc = load(exe);
    const total = doc.entries.length;
    let limit = parseInt(lo.limit, 10);
    if (!Number.isFinite(limit) || limit <= 0) limit = 200;
    if (limit > maxEntries) limit = maxEntries;

    let since = null;
    const sinceRaw = lo.since !== undefined ? lo.since : lo.sinceTs;
    if (sinceRaw !== undefined && sinceRaw !== null && sinceRaw !== '') {
      const n = Number(sinceRaw);
      if (Number.isFinite(n)) since = n;
    }
    let cursorSeq = null;
    if (lo.cursor !== undefined && lo.cursor !== null && lo.cursor !== '') {
      cursorSeq = seqOfCursor(lo.cursor);
    }
    const q = (typeof lo.search === 'string' && lo.search.trim())
      ? lo.search.trim().toLowerCase().slice(0, 200) : '';

    const filtered = [];
    for (const e of doc.entries) {
      if (since !== null && !(e.ts > since)) continue;
      if (cursorSeq !== null) {
        const s = seqOfId(e.id);
        if (s === null || s <= cursorSeq) continue;
      }
      if (q) {
        const a = e.src.toLowerCase();
        const b = e.dst.toLowerCase();
        if (a.indexOf(q) < 0 && b.indexOf(q) < 0) continue;
      }
      filtered.push(e);
    }
    const matched = filtered.length;
    // Без курсора — последние limit (хвост журнала); с курсором — следующие limit.
    const out = cursorSeq !== null
      ? filtered.slice(0, limit)
      : (filtered.length > limit ? filtered.slice(-limit) : filtered);
    const lastOut = out.length ? out[out.length - 1] : null;
    return {
      ok: true,
      total: total,
      matched: matched,
      count: out.length,
      entries: out.map(cloneEntry),
      hasMore: matched > out.length,
      nextCursor: lastOut ? lastOut.id : null
    };
  }

  function get(gameExe, id) {
    const exe = checkExe(gameExe);
    if (!exe || id === undefined || id === null) return null;
    const sid = String(id).trim();
    if (!sid) return null;
    const doc = load(exe);
    for (let i = doc.entries.length - 1; i >= 0; i--) {
      if (doc.entries[i].id === sid) return cloneEntry(doc.entries[i]);
    }
    // числовой id трактуем как номер последовательности ('m<id>')
    if (/^\d+$/.test(sid)) {
      const want = 'm' + sid;
      for (let i = doc.entries.length - 1; i >= 0; i--) {
        if (doc.entries[i].id === want) return cloneEntry(doc.entries[i]);
      }
    }
    return null;
  }

  function clear(gameExe) {
    const exe = checkExe(gameExe);
    if (!exe) return { ok: false, error: 'некорректный gameExe', cleared: 0 };
    const key = keyFor(exe);
    const doc = load(exe);
    const cleared = doc.entries.length;
    try {
      fs.unlinkSync(fileByKey(key));
    } catch (e) {
      if (e && e.code !== 'ENOENT') return { ok: false, error: 'не удалось удалить журнал: ' + errMsg(e), cleared: 0 };
    }
    cache.delete(key);
    return { ok: true, cleared: cleared };
  }

  // Сводка: { total, firstTs, lastTs } (firstTs/lastTs — null для пустого).
  function stats(gameExe) {
    const exe = checkExe(gameExe);
    if (!exe) return { total: 0, firstTs: null, lastTs: null };
    const doc = load(exe);
    let first = null;
    let last = null;
    for (const e of doc.entries) {
      if (first === null || e.ts < first) first = e.ts;
      if (last === null || e.ts > last) last = e.ts;
    }
    return { total: doc.entries.length, firstTs: first, lastTs: last };
  }

  return {
    dir: dir,
    maxEntries: maxEntries,
    maxTextLen: maxTextLen,
    dedupMs: dedupMs,
    maxFileBytes: maxFileBytes,
    keyFor: keyFor,
    fileFor: fileFor,
    append: append,
    list: list,
    get: get,
    clear: clear,
    stats: stats,
    enrichEntry: enrichEntry
  };
}

module.exports = {
  createMessageLog,
  keyFor,
  normExe,
  DEFAULT_DIR,
  MAX_ENTRIES,
  MAX_TEXT_LEN,
  DEDUP_MS
};
