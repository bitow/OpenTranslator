'use strict';
// ============================================================
// OpenTranslator 0.90 — серверный модуль защиты (server/security.js).
// Закрывает P1-1 (rate limit), P1-3 (replay), P1-6 (планы с TTL и
// одноразовостью), P1-8 (кольцевой журнал событий + файл), P1-9
// (учёт хуков: версия/legacy/verified/отказы).
//
// Контракт 0.90 (docs/SECURITY-REPORT-090.md, docs/ARCHITECTURE.md):
//   createSecurity({ now, secret, logFile, ... })
//   rateLimit(scope, key, { rate, burst }) -> { ok, retryAfter }
//   checkReplay(exe, nonce, ts, { ttlMs, skewMs }) -> { ok, reason }
//   issuePlan(payload, { ttlMs }) -> { planId, expiresAt }
//   consumePlan(planId, payload) -> { ok, reason }
//   event({ kind, exe, route, status, msg })
//   events(limit) -> [...]
//   stats() -> { buckets, nonces, plans, events, legacyHooks }
//   noteHook(exe, { version, token, legacy, verified }) / noteReject(exe, reason)
//   hooks() / legacy() -> [{ exe, version, verified, legacy, lastSeen, requests, rejected }]
//
// Только встроенные модули Node (crypto/fs/path), без npm-зависимостей.
// Все методы устойчивы к мусорному входу: не бросают исключений,
// используют Map (а не объекты) для ключей извне и не доверяют
// прототипу (`__proto__`/`constructor`/`prototype`).
// ============================================================

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ---------- Константы и лимиты по умолчанию ----------

const RING_MAX = 500;                    // событий в кольце журнала
const LOG_ROTATE_BYTES = 256 * 1024;     // порог ротации файла журнала
const PLAN_TTL_DEFAULT = 60 * 1000;      // TTL плана по умолчанию — 60 с
const PLAN_TTL_MAX = 10 * 60 * 1000;     // верхняя граница TTL плана
const NONCE_TTL_DEFAULT = 120 * 1000;    // сколько помним принятый nonce
const NONCE_SKEW_DEFAULT = 60 * 1000;    // допуск расхождения часов, мс
const MAX_CANON_BYTES = 512 * 1024;      // предел канонического JSON плана
const MAX_CANON_DEPTH = 64;              // предел вложенности плана
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Лимиты по умолчанию из контракта §2. Будут полезны и index.js.
const DEFAULT_LIMITS = Object.freeze({
  'bridge/translate': Object.freeze({ rate: 60, burst: 120 }),
  'game/commands': Object.freeze({ rate: 25, burst: 50 }),
  'overlay': Object.freeze({ rate: 30, burst: 60 }),
  'inspector': Object.freeze({ rate: 40, burst: 80 }),
  'cheat/fm': Object.freeze({ rate: 60, burst: 120 }),
  'hello/ping': Object.freeze({ rate: 10, burst: 20 })
});
const FALLBACK_LIMIT = Object.freeze({ rate: 60, burst: 120 });

// ---------- Мелкие безопасные преобразования ----------

// Строка из чего угодно, но без [object Object], исключений и управляющих
// символов; обрезка по длине. Объекты/массивы/функции дают пустую строку —
// так мусорный вход не превращается в осмысленный ключ.
function toStr(v, max) {
  let s = '';
  try {
    if (typeof v === 'string') s = v;
    else if (v === null || v === undefined) s = '';
    else if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') s = String(v);
    else s = '';
  } catch (e) {
    s = '';
  }
  try {
    s = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  } catch (e) {
    s = '';
  }
  if (s.length > max) s = s.slice(0, max);
  return s;
}

// Число из number/числовой строки; иначе null (без исключений).
function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Числовая опция: не число/<=0 → значение по умолчанию; иначе зажим в [min, max].
function numOpt(v, def, min, max) {
  const n = toNum(v);
  if (n === null || n <= 0) return def;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

// Целый положительный лимит коллекции.
function posInt(v, def) {
  const n = toNum(v);
  if (n === null || n < 1) return def;
  return Math.min(1000000, Math.floor(n));
}

function sha256hex(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

// Сравнение хэшей без утечки по времени.
function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch (e) {
    return false;
  }
}

// Версия хука «устаревшая» (нет версии, мусор или < 0.90).
function isLegacyVersion(version) {
  const v = toStr(version, 40);
  const m = /^v?(\d+)\.(\d+)(?:\.\d+)?/.exec(v);
  if (!m) return true;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return true;
  if (major > 0) return false;
  return minor < 90;
}

// ---------- Канонический JSON ----------
// Детерминированная сериализация: ключи объектов сортируются, массивы
// сохраняют порядок, undefined/function/symbol в объектах пропускаются
// (как в JSON.stringify), в массивах — null. Нечисловые number (NaN/Infinity),
// bigint, циклы, опасные ключи, слишком большие/глубокие значения — отказ.
// Возвращает { ok:true, json, bytes } либо { ok:false, reason }.
function canonicalJson(value, options) {
  const o = (options && typeof options === 'object') ? options : {};
  const maxBytes = numOpt(o.maxBytes, MAX_CANON_BYTES, 1, 16 * 1024 * 1024);
  const maxDepth = numOpt(o.maxDepth, MAX_CANON_DEPTH, 1, 1024);
  const parts = [];
  const stack = new Set();
  const STOP = {};
  let size = 0;
  let fail = null;

  const add = (s) => {
    size += Buffer.byteLength(s, 'utf8');
    if (size > maxBytes) { fail = 'too_large'; throw STOP; }
    parts.push(s);
  };

  const walk = (v, depth) => {
    if (depth > maxDepth) { fail = 'too_deep'; throw STOP; }
    if (v === null) { add('null'); return; }
    const t = typeof v;
    if (t === 'undefined' || t === 'function' || t === 'symbol') { fail = 'unsupported'; throw STOP; }
    if (t === 'boolean') { add(v ? 'true' : 'false'); return; }
    if (t === 'number') {
      if (!Number.isFinite(v)) { fail = 'invalid_number'; throw STOP; }
      add(JSON.stringify(v));
      return;
    }
    if (t === 'bigint') { fail = 'unsupported'; throw STOP; }
    if (t === 'string') { add(JSON.stringify(v)); return; }

    // Объект/массив: защита от циклов.
    if (stack.has(v)) { fail = 'cycle'; throw STOP; }
    stack.add(v);
    try {
      if (v instanceof Date) {
        const tm = v.getTime();
        if (!Number.isFinite(tm)) { fail = 'invalid_number'; throw STOP; }
        add(JSON.stringify(v.toISOString()));
        return;
      }
      if (Array.isArray(v)) {
        add('[');
        for (let i = 0; i < v.length; i++) {
          if (i > 0) add(',');
          const item = v[i];
          const it = typeof item;
          if (it === 'undefined' || it === 'function' || it === 'symbol') add('null');
          else walk(item, depth + 1);
        }
        add(']');
        return;
      }
      const keys = Object.keys(v).sort();
      add('{');
      let first = true;
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        if (DANGEROUS_KEYS.has(key)) { fail = 'dangerous_key'; throw STOP; }
        let val;
        try {
          val = v[key];
        } catch (e) {
          fail = 'unreadable';
          throw STOP;
        }
        const vt = typeof val;
        if (vt === 'undefined' || vt === 'function' || vt === 'symbol') continue;
        if (!first) add(',');
        first = false;
        add(JSON.stringify(key));
        add(':');
        walk(val, depth + 1);
      }
      add('}');
    } finally {
      stack.delete(v);
    }
  };

  try {
    walk(value, 0);
  } catch (e) {
    if (e !== STOP) return { ok: false, reason: 'bad_payload' };
  }
  if (fail) return { ok: false, reason: fail };
  return { ok: true, json: parts.join(''), bytes: size };
}

// ---------- Фабрика ----------

function createSecurity(opts) {
  const o = (opts && typeof opts === 'object') ? opts : {};

  const nowFn = typeof o.now === 'function' ? o.now : null;

  // Ключ для HMAC planId: opts.secret (строка/Buffer) либо случайные 32 байта.
  // Наружу секрет не отдаётся; используется производный ключ.
  let keyMat;
  if (typeof o.secret === 'string' && o.secret.length > 0) keyMat = Buffer.from(o.secret, 'utf8');
  else if (Buffer.isBuffer(o.secret) && o.secret.length > 0) keyMat = Buffer.from(o.secret);
  else keyMat = crypto.randomBytes(32);
  const hmacKey = crypto.createHmac('sha256', keyMat).update('opentranslator-090-plan').digest();

  const maxBuckets = posInt(o.maxBuckets, 5000);
  const maxNonces = posInt(o.maxNonces, 10000);
  const maxPlans = posInt(o.maxPlans, 2000);
  const maxHooks = posInt(o.maxHooks, 1000);
  const autoEvents = o.autoEvents !== false;

  let logFile = '';
  if (typeof o.logFile === 'string') {
    const lf = o.logFile.trim();
    if (lf && lf.length <= 1024) logFile = lf;
  }

  // Хранилища. Только Map: ключи извне не могут задеть прототип.
  const buckets = new Map(); // scope\0key -> { tokens, last, rate, burst }
  const nonces = new Map();  // nonce -> { exe, exp }
  const plans = new Map();   // planId -> { hash, exp, used }
  const hooks = new Map();   // exe -> { exe, version, verified, legacy, lastSeen, requests, rejected }
  const ring = [];           // кольцо событий (последние RING_MAX)
  let nonceOps = 0;          // для периодической чистки nonce-кэша
  let logDirReady = false;

  // Виртуальное время: opts.now может вернуть что угодно — подстраховка.
  function now() {
    let t = NaN;
    if (nowFn) {
      try { t = nowFn(); } catch (e) { t = NaN; }
    } else {
      t = Date.now();
    }
    if (typeof t !== 'number' || !Number.isFinite(t)) t = Date.now();
    return t;
  }

  // ---------- Журнал событий ----------

  function writeLog(rec) {
    if (!logFile) return;
    try {
      if (!logDirReady) {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        logDirReady = true;
      }
      const line = JSON.stringify(rec) + '\n';
      const bytes = Buffer.byteLength(line, 'utf8');
      let size = 0;
      try { size = fs.statSync(logFile).size; } catch (e) { size = 0; }
      // Ротация: не даём файлу перевалить за 256 КБ, оставляем один .1.
      if (size > 0 && size + bytes > LOG_ROTATE_BYTES) {
        const rot = logFile + '.1';
        try { fs.unlinkSync(rot); } catch (e) { /* старого .1 нет — нормально */ }
        try { fs.renameSync(logFile, rot); } catch (e) { /* не смогли — допишем в тот же файл */ }
      }
      fs.appendFileSync(logFile, line, 'utf8');
    } catch (e) {
      // Журнал не должен ронять сервер: ошибка записи проглатывается.
    }
  }

  function event(ev) {
    const src = (ev && typeof ev === 'object') ? ev : {};
    const read = (k) => {
      try { return src[k]; } catch (e) { return undefined; }
    };
    const st = toNum(read('status'));
    const rec = {
      t: now(),
      kind: toStr(read('kind'), 40) || 'event',
      exe: toStr(read('exe'), 512),
      route: toStr(read('route'), 300),
      status: st === null ? 0 : Math.trunc(st),
      msg: toStr(read('msg'), 500)
    };
    ring.push(rec);
    if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
    writeLog(rec);
    return Object.assign({}, rec);
  }

  // Последние limit событий в хронологическом порядке (копии).
  function events(limit) {
    let n = 100;
    if (limit !== undefined && limit !== null) {
      const num = toNum(limit);
      if (num !== null) n = Math.floor(num);
    }
    if (n < 0) n = 0;
    if (n > RING_MAX) n = RING_MAX;
    if (n === 0) return [];
    return ring.slice(-n).map((r) => Object.assign({}, r));
  }

  // ---------- Rate limit (token bucket, виртуальное время) ----------

  function normalizeScope(scope) {
    return toStr(scope, 80).toLowerCase() || 'default';
  }

  function limitsFor(scope) {
    const s = normalizeScope(scope);
    if (Object.prototype.hasOwnProperty.call(DEFAULT_LIMITS, s)) return DEFAULT_LIMITS[s];
    const tokens = s.split(/[^a-z0-9]+/).filter(Boolean);
    const has = (name) => tokens.includes(name) || s.includes(name);
    if (has('hello') || has('ping')) return DEFAULT_LIMITS['hello/ping'];
    if (has('commands')) return DEFAULT_LIMITS['game/commands'];
    if (has('overlay')) return DEFAULT_LIMITS['overlay'];
    if (has('inspector')) return DEFAULT_LIMITS['inspector'];
    if (tokens.includes('cheat') || tokens.includes('fm') || tokens.includes('file') || tokens.includes('files')) {
      return DEFAULT_LIMITS['cheat/fm'];
    }
    if (has('translate') || has('bridge')) return DEFAULT_LIMITS['bridge/translate'];
    return FALLBACK_LIMIT;
  }

  // Чистка ведер: сначала полностью восстановившиеся (простой >= burst/rate),
  // затем, если всё ещё переполнено, самые давние.
  function sweepBuckets(t) {
    for (const [k, b] of buckets) {
      const needMs = b.rate > 0 ? (b.burst / b.rate) * 1000 : 0;
      if (t - b.last >= needMs) buckets.delete(k);
    }
    if (buckets.size < maxBuckets) return;
    const list = Array.from(buckets.entries()).sort((a, b) => a[1].last - b[1].last);
    while (buckets.size >= maxBuckets && list.length) {
      const k = list.shift()[0];
      buckets.delete(k);
    }
  }

  // rateLimit(scope, key, { rate, burst }) -> { ok, retryAfter (сек) }.
  // Токен тратится только при успехе; при отказе возвращается целое
  // число секунд до появления следующего токена (для Retry-After).
  function rateLimit(scope, key, lim) {
    const sc = normalizeScope(scope);
    const k = toStr(key, 300) || '_';
    const def = limitsFor(sc);
    let rate = def.rate;
    let burst = def.burst;
    if (lim && typeof lim === 'object') {
      const r = toNum(lim.rate);
      const b = toNum(lim.burst);
      if (r !== null && r > 0) rate = Math.min(r, 100000);
      if (b !== null && b > 0) burst = Math.min(Math.floor(b), 1000000);
      else if (r !== null && r > 0) burst = Math.max(1, Math.ceil(rate));
    }
    if (!(burst >= 1)) burst = 1;
    if (!(rate > 0)) rate = def.rate;

    const t = now();
    const bkey = sc + '\u0000' + k;
    let b = buckets.get(bkey);
    if (!b) {
      if (buckets.size >= maxBuckets) sweepBuckets(t);
      b = { tokens: burst, last: t, rate, burst };
      buckets.set(bkey, b);
    } else {
      // Лимит для scope мог измениться — обновляем параметры, не превышая burst.
      b.rate = rate;
      b.burst = burst;
      if (b.tokens > burst) b.tokens = burst;
    }

    // Пополнение по виртуальному времени; ход часов назад токенов не даёт.
    if (t > b.last) {
      const dt = (t - b.last) / 1000;
      b.tokens = Math.min(burst, b.tokens + dt * rate);
      b.last = t;
    }

    if (b.tokens >= 1 - 1e-9) {
      b.tokens = Math.max(0, b.tokens - 1);
      return { ok: true, retryAfter: 0 };
    }
    const ra = Math.max(1, Math.ceil((1 - b.tokens) / rate));
    if (autoEvents) {
      event({
        kind: 'rate_limit',
        exe: k,
        route: sc,
        status: 429,
        msg: 'rate ' + rate + '/s burst ' + burst + ', retryAfter ' + ra + 's'
      });
    }
    return { ok: false, retryAfter: ra };
  }

  // ---------- Защита от повтора (replay) ----------

  function sweepNonces(t) {
    for (const [k, rec] of nonces) {
      if (!(rec.exp > t)) nonces.delete(k);
    }
  }

  // checkReplay(exe, nonce, ts, { ttlMs, skewMs }) -> { ok, reason }.
  // nonce уникален глобально: тот же nonce от другого exe — тоже отказ.
  // Причины отказа: bad_exe | bad_nonce | bad_ts | stale_ts | replay | exe_mismatch.
  function checkReplay(exe, nonce, ts, o2) {
    const cfg = (o2 && typeof o2 === 'object') ? o2 : {};
    const exeS = toStr(exe, 1024);
    if (!exeS) return { ok: false, reason: 'bad_exe' };
    if (typeof nonce !== 'string' || !/^[\x21-\x7e]{8,128}$/.test(nonce)) {
      return { ok: false, reason: 'bad_nonce' };
    }
    let tsN = NaN;
    if (typeof ts === 'number') {
      tsN = ts;
    } else if (typeof ts === 'string') {
      const s = ts.trim();
      if (/^\d{1,16}(\.\d+)?$/.test(s)) tsN = Number(s);
    }
    if (!Number.isFinite(tsN) || tsN < 0) return { ok: false, reason: 'bad_ts' };

    const ttlMs = numOpt(cfg.ttlMs, NONCE_TTL_DEFAULT, 1, 3600000);
    const skewMs = numOpt(cfg.skewMs, NONCE_SKEW_DEFAULT, 1, 600000);
    const t = now();

    if (Math.abs(t - tsN) > skewMs) {
      if (autoEvents) event({ kind: 'replay', exe: exeS, route: '', status: 403, msg: 'stale_ts' });
      return { ok: false, reason: 'stale_ts' };
    }

    nonceOps += 1;
    if ((nonceOps & 511) === 0 || nonces.size >= maxNonces) sweepNonces(t);
    const prev = nonces.get(nonce);
    if (prev && prev.exp > t) {
      if (prev.exe !== exeS) {
        if (autoEvents) event({ kind: 'replay', exe: exeS, route: '', status: 403, msg: 'exe_mismatch' });
        return { ok: false, reason: 'exe_mismatch' };
      }
      if (autoEvents) event({ kind: 'replay', exe: exeS, route: '', status: 403, msg: 'replay' });
      return { ok: false, reason: 'replay' };
    }
    if (prev) nonces.delete(nonce); // истёк — перезапишем

    // 0.91/T-SEC4: вытеснение только истёкшей записи с минимальным exp;
    // если все живые — fail-closed (cache_full), чтобы вытесненный живой
    // nonce нельзя было принять повторно (replay).
    if (nonces.size >= maxNonces) {
      let minKey = null;
      let minExp = Infinity;
      for (const [k, rec] of nonces) {
        if (rec && rec.exp < minExp) { minExp = rec.exp; minKey = k; }
      }
      if (minKey === null || minExp > t) {
        if (autoEvents) event({ kind: 'replay', exe: exeS, route: '', status: 403, msg: 'cache_full' });
        return { ok: false, reason: 'cache_full' };
      }
      nonces.delete(minKey);
    }
    nonces.set(nonce, { exe: exeS, exp: t + ttlMs });
    return { ok: true, reason: 'ok' };
  }

  // ---------- Одноразовые планы (planId) ----------

  function sweepPlans(t) {
    for (const [id, p] of plans) {
      if (!(p.exp > t)) plans.delete(id);
    }
  }

  function planEvent(status, msg) {
    if (autoEvents) event({ kind: 'plan', exe: '', route: '', status, msg });
  }

  // issuePlan(payload, { ttlMs }) -> { planId, expiresAt }.
  // planId = HMAC-SHA256(secret, sha256(канонический JSON) + соль): привязка
  // к содержимому плана + уникальность каждого выпуска. Мусорный payload
  // не бросает исключение, а даёт { ok:false, planId:null, expiresAt:0, reason }.
  function issuePlan(payload, o2) {
    const cfg = (o2 && typeof o2 === 'object') ? o2 : {};
    const c = canonicalJson(payload);
    if (!c.ok) {
      planEvent(400, 'issue: ' + c.reason);
      return { ok: false, planId: null, expiresAt: 0, reason: c.reason };
    }
    const ttlMs = numOpt(cfg.ttlMs, PLAN_TTL_DEFAULT, 1, PLAN_TTL_MAX);
    const t = now();
    sweepPlans(t);
    // Лимит активных планов: сначала вытесняем использованные, затем старейший.
    while (plans.size >= maxPlans) {
      let victim = null;
      for (const [id, p] of plans) {
        if (p.used) { victim = id; break; }
      }
      if (victim === null) {
        const first = plans.keys().next().value;
        if (first === undefined) break;
        victim = first;
      }
      plans.delete(victim);
    }
    const payloadHash = sha256hex(c.json);
    const salt = crypto.randomBytes(16).toString('hex');
    const planId = crypto.createHmac('sha256', hmacKey)
      .update(payloadHash + '\n' + salt).digest('hex');
    const expiresAt = t + ttlMs;
    plans.set(planId, { hash: payloadHash, exp: expiresAt, used: false });
    return { planId, expiresAt };
  }

  // consumePlan(planId, payload) -> { ok, reason }.
  // Причины отказа: bad_plan | unknown | used | expired | bad_payload | mismatch.
  // Несовпадение payload план НЕ расходует (клиент может повторить с верными данными).
  function consumePlan(planId, payload) {
    let id = '';
    if (typeof planId === 'string') id = planId.trim();
    if (!id || id.length > 256) {
      planEvent(400, 'bad_plan');
      return { ok: false, reason: 'bad_plan' };
    }
    const rec = plans.get(id);
    const t = now();
    if (!rec) {
      planEvent(404, 'unknown');
      return { ok: false, reason: 'unknown' };
    }
    if (rec.used) {
      planEvent(409, 'used');
      return { ok: false, reason: 'used' };
    }
    if (t >= rec.exp) {
      plans.delete(id);
      planEvent(409, 'expired');
      return { ok: false, reason: 'expired' };
    }
    const c = canonicalJson(payload);
    if (!c.ok) {
      planEvent(400, 'bad_payload: ' + c.reason);
      return { ok: false, reason: 'bad_payload' };
    }
    const h = sha256hex(c.json);
    if (!sameHash(h, rec.hash)) {
      planEvent(409, 'mismatch');
      return { ok: false, reason: 'mismatch' };
    }
    rec.used = true;
    return { ok: true, reason: 'ok' };
  }

  // ---------- Учёт хуков ----------

  function ensureHook(exeS) {
    let rec = hooks.get(exeS);
    if (rec) return rec;
    if (hooks.size >= maxHooks) {
      let oldestKey = null;
      let oldestSeen = Infinity;
      for (const [k, h] of hooks) {
        if (h.lastSeen < oldestSeen) { oldestSeen = h.lastSeen; oldestKey = k; }
      }
      if (oldestKey !== null) hooks.delete(oldestKey);
    }
    rec = {
      exe: exeS,
      version: '',
      verified: false,
      legacy: true,
      ready: false,
      readyAt: 0,
      readyInfo: null,
      lastSeen: now(),
      requests: 0,
      rejected: 0
    };
    hooks.set(exeS, rec);
    return rec;
  }

  // noteHook(exe, { version, token, legacy, verified }) — hello/запрос хука.
  // Каждый вызов учитывается в requests; token НЕ хранится (это секрет).
  // legacy по умолчанию выводится из версии: нет версии или < 0.90 → legacy.
  function noteHook(exe, info) {
    const exeS = toStr(exe, 1024);
    if (!exeS) return null;
    const src = (info && typeof info === 'object') ? info : {};
    const read = (k) => {
      try { return src[k]; } catch (e) { return undefined; }
    };
    const rec = ensureHook(exeS);

    const ver = read('version');
    if (typeof ver === 'string' || typeof ver === 'number') {
      const vs = toStr(ver, 40);
      if (vs) rec.version = vs;
    }
    const leg = read('legacy');
    if (typeof leg === 'boolean') rec.legacy = leg;
    else rec.legacy = rec.version ? isLegacyVersion(rec.version) : true;
    const verified = read('verified');
    if (typeof verified === 'boolean') rec.verified = verified;
    const rej = read('rejected');
    if (rej === true) rec.rejected += 1;
    else if (typeof rej === 'number' && Number.isFinite(rej) && rej > 0) rec.rejected += Math.floor(rej);
    // 0.91: готовность игры (после загрузки скриптов/сцены), отдельно от
    // verified (подлинность хука). ready=false сбрасывает прошлый маркер
    // (например, при новом запуске игры).
    const ready = read('ready');
    if (typeof ready === 'boolean') {
      rec.ready = ready;
      if (ready) {
        rec.readyAt = now();
        const info = read('readyInfo');
        if (info && typeof info === 'object' && !Array.isArray(info)) {
          try {
            const clean = {};
            const allow = ['stage', 'engine', 'labels', 'rversion', 'scene', 'version', 'via', 'patch'];
            for (const k of allow) {
              if (typeof info[k] === 'string' || typeof info[k] === 'number' || typeof info[k] === 'boolean') {
                clean[k] = String(info[k]).slice(0, 500);
              }
            }
            rec.readyInfo = clean;
          } catch (e) { rec.readyInfo = null; }
        }
      } else {
        rec.readyAt = 0;
        rec.readyInfo = null;
      }
    }
    rec.requests += 1;
    rec.lastSeen = now();
    return Object.assign({}, rec);
  }

  // 0.91: сбросить готовность перед новым запуском игры (старый процесс
  // мог завершиться; ready=false до нового сигнала /api/hook/ready).
  function resetReady(exe) {
    const exeS = toStr(exe, 1024);
    if (!exeS) return null;
    const rec = hooks.get(exeS) || hooks.get(toStr(exe, 1024));
    if (!rec) return null;
    rec.ready = false;
    rec.readyAt = 0;
    rec.readyInfo = null;
    return Object.assign({}, rec);
  }

  // Учёт отказа авторизации хука (403) + запись в журнал.
  function noteReject(exe, reason) {
    const exeS = toStr(exe, 1024);
    if (!exeS) return null;
    const rec = ensureHook(exeS);
    rec.rejected += 1;
    rec.lastSeen = now();
    if (autoEvents) {
      event({ kind: 'hook_reject', exe: exeS, route: '', status: 403, msg: toStr(reason, 200) || 'rejected' });
    }
    return Object.assign({}, rec);
  }

  function listHooks() {
    const arr = [];
    for (const h of hooks.values()) {
      arr.push({
        exe: h.exe,
        version: h.version,
        verified: !!h.verified,
        legacy: !!h.legacy,
        ready: !!h.ready,
        readyAt: h.readyAt || 0,
        readyInfo: h.readyInfo || null,
        lastSeen: h.lastSeen,
        requests: h.requests,
        rejected: h.rejected
      });
    }
    arr.sort((a, b) => (b.lastSeen - a.lastSeen) || (a.exe < b.exe ? -1 : a.exe > b.exe ? 1 : 0));
    return arr;
  }

  function legacyList() {
    return listHooks().filter((h) => h.legacy);
  }

  // ---------- Статистика ----------

  function stats() {
    const t = now();
    sweepNonces(t);
    sweepPlans(t);
    let plansActive = 0;
    for (const p of plans.values()) {
      if (!p.used && p.exp > t) plansActive += 1;
    }
    let legacyCount = 0;
    for (const h of hooks.values()) {
      if (h.legacy) legacyCount += 1;
    }
    return {
      buckets: buckets.size,
      nonces: nonces.size,
      plans: plansActive,
      events: ring.length,
      legacyHooks: legacyCount
    };
  }

  return {
    rateLimit,
    checkReplay,
    issuePlan,
    consumePlan,
    event,
    events,
    stats,
    noteHook,
    noteReject,
    resetReady,
    hooks: listHooks,
    legacy: legacyList,
    limits: DEFAULT_LIMITS
  };
}

module.exports = {
  createSecurity,
  canonicalJson,
  isLegacyVersion,
  DEFAULT_LIMITS,
  RING_MAX,
  LOG_ROTATE_BYTES,
  PLAN_TTL_DEFAULT,
  PLAN_TTL_MAX,
  NONCE_TTL_DEFAULT,
  NONCE_SKEW_DEFAULT
};
