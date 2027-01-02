'use strict';
// ============================================================
// OpenTranslator — история изменений и снимки состояния читов.
//
// Файл: data/cheats/<sha1(exe)>.hist.json
// {
//   v: 1,
//   entries: [{ t, act, args, ok, result }],   // последние 500 действий
//   snaps:   [{ id, name, t, state }]           // до 20 снимков состояния
// }
//
// state снимка — безопасно восстановимые данные:
//   { engine, full:1, variables:{id:val}, switches:{id:1|0}, gold,
//     items:{id:n}, weapons:{id:n}, armors:{id:n}, truncated? }
// Новый формат (full:1) хранит ВСЕ переменные/переключатели/предметы,
// включая нули и выключенные переключатели, чтобы восстановление снимка
// возвращало состояние целиком, а не только ненулевые значения
// (старые снимки без full читаются и восстанавливаются как раньше).
// 0.90: значения переменных-объектов/массивов сохраняются как JSON и
// восстанавливаются act'ом var.json (примитивы — как раньше var.set).
// Восстановление идёт через штатные act-действия движка
// (var.set/var.json/switch.set/gold.set/item.set), в файлы сохранений игры
// напрямую ничего не пишется.
//
// Запись атомарная (tmp + rename); битый JSON читается как пустая
// история; оригинальные имена/ID игры не изменяются.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const varjson = require('./varjson');

function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}
function keyFor(exe) {
  return crypto.createHash('sha1').update(normExe(exe)).digest('hex');
}

const MAX_ENTRIES = 500;
const MAX_SNAPS = 20;
// 0.86: MAX_RESTORE больше НЕ обрезает план восстановления молча.
// Раньше restorePlan() делал .slice(0, MAX_RESTORE) — снимок восстанавливался
// частично, а API/UI сообщали об успехе. Теперь план возвращается целиком
// и исполняется пачками (RESTORE_CHUNK) с прогрессом и проверкой результата.
// Константа осталась для совместимости: это «мягкий порог», выше которого
// API включает пакетный режим с прогрессом и предупреждением в ответе.
const MAX_RESTORE = 1200;
const RESTORE_CHUNK = 80;       // команд в одной пачке очереди хука
const RESTORE_HARD_LIMIT = 20000; // абсолютный потолок плана (защита от бесконечности)
// Потолки полного снимка (защита от гигантских игр/зависаний).
const MAX_STATE_VARS = 4000;
const MAX_STATE_SWITCHES = 4000;
const MAX_STATE_SELF = 5000;    // включённых self switch в снимке
const SELF_KEY_RE = /^\d+,\d+,[A-D]$/;
const MAX_STATE_ITEMS = 2000;   // на каждый вид: items/weapons/armors
// 0.87/F-03: лимиты значений и бюджета снимка.
// Строковое значение переменной длиннее MAX_STATE_STR НЕ сохраняется
// (отбрасывается, снимок помечается truncated:1) — восстановление не должно
// ставить в игру обрезанную строку.
const MAX_STATE_STR = 4000;
// Суммарный бюджет состояния одного снимка (≈1.5 МБ): лишние записи
// отбрасываются, снимок помечается truncated:1.
const MAX_STATE_BYTES = Math.floor(1.5 * 1024 * 1024);
// 0.90: объектные/массивные значения переменных (JSON) сохраняются в снимке
// и восстанавливаются act'ом var.json. Слишком большое/невалидное значение
// отбрасывается целиком (не режется), снимок помечается truncated:1.
// Предел JSON-значения — как у var.json (65536 байт), плюс общий бюджет.
const MAX_STATE_OBJ = varjson.DEFAULT_LIMITS.maxBytes;
const BAD_STATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// 0.93 (MC-05/MC-06/MC-09): строгие границы игровых ID и чисел. Раньше
// 1e21/999999999 попадали в план, дробные ID округлялись Math.floor, а
// NaN/Infinity/null/true превращались в 0/1 и удаляли предметы.
const MAX_GAME_ID = 1000000;
function safeGameId(v) {
  if (typeof v === 'number') {
    return (Number.isSafeInteger(v) && v > 0 && v <= MAX_GAME_ID) ? v : null;
  }
  if (typeof v === 'string') {
    if (!/^[1-9]\d{0,6}$/.test(v)) return null;
    const n = Number(v);
    return (Number.isSafeInteger(n) && n > 0 && n <= MAX_GAME_ID) ? n : null;
  }
  return null;
}
function strictCount(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) return null;
    const n = Math.floor(v);
    return n <= 99999999 ? n : null;
  }
  if (typeof v === 'string' && /^\d{1,8}$/.test(v)) return Number(v);
  return null;
}
function boolVal(v) {
  if (v === true || v === 1) return 1;
  if (v === false || v === 0 || v === null || v === undefined) return 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'on' || s === 'yes') return 1;
    if (s === 'false' || s === '0' || s === 'off' || s === 'no' || s === '') return 0;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return v ? 1 : 0;
  return null;
}
// Допустимые источники снимка (saveSnap opts.source).
const SNAP_SOURCES = ['user', 'pre-restore', 'inspector', 'auto', 'import'];

// Действия, которые ничего не меняют (в историю не пишем).
const READ_ONLY_ACTS = new Set(['doc.get', 'map.event', 'scan.search', 'lock.scanRelease']);
function isMutatingAct(act) {
  const a = String(act || '');
  if (!a) return false;
  return !READ_ONLY_ACTS.has(a);
}

// Безопасное представление аргументов для истории (без огромных JSON).
function sanitizeArgs(args) {
  const out = {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return out;
  for (const k of ['id', 'kind', 'field', 'name', 'which', 'mode', 'v', 'n', 'x', 'y', 'on', 'inTeam', 'value', 'erased', 'ch', 'target', 'applied', 'failed', 'snapshotId', 'planId', 'page', 'status', 'source']) {
    if (args[k] === undefined) continue;
    let v = args[k];
    if (typeof v === 'string' && v.length > 120) v = v.slice(0, 120) + '…';
    if (v !== null && typeof v === 'object') {
      try {
        const s = JSON.stringify(v);
        v = s.length > 200 ? s.slice(0, 200) + '…' : JSON.parse(s);
      } catch (e) { v = String(v).slice(0, 120); }
    }
    out[k] = v;
  }
  if (args.json !== undefined) out.json = String(args.json).slice(0, 120) + (String(args.json).length > 120 ? '…' : '');
  if (Array.isArray(args.values)) out.values = args.values.length;
  if (Array.isArray(args.list)) out.list = args.list.length;
  if (args.tx !== undefined) out.tx = args.tx;
  if (args.ty !== undefined) out.ty = args.ty;
  return out;
}

function isPlainMap(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// Приблизительный размер записи состояния в JSON (ключ + значение + разделители).
function stateEntryBytes(id, val) {
  let s = '';
  try { s = JSON.stringify(val); } catch (e) { s = ''; }
  return String(id).length + 8 + String(s === undefined ? 0 : s).length;
}

// Метаданные target снимка (только примитивы, без прототипных ключей).
function sanitizeSnapTarget(t) {
  if (t === undefined || t === null) return null;
  if (typeof t === 'string') return t.slice(0, 200);
  if (typeof t === 'number') return isFinite(t) ? t : null;
  if (typeof t === 'boolean') return t;
  if (typeof t !== 'object' || Array.isArray(t)) return null;
  const out = {};
  let n = 0;
  for (const k of Object.keys(t)) {
    if (BAD_STATE_KEYS.has(k)) continue;
    if (n >= 16) break;
    const v = t[k];
    if (typeof v === 'string') out[k] = v.slice(0, 120);
    else if (typeof v === 'number' && isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else continue;
    n++;
  }
  return n ? out : null;
}

// Ограничить число снимков: первыми вытесняются авто/инспектор-снимки
// (auto:1), ручные — в последнюю очередь (старые первыми).
function trimSnaps(doc, max) {
  const limit = (Number.isFinite(Number(max)) && Number(max) > 0) ? Math.floor(Number(max)) : MAX_SNAPS;
  while (doc.snaps.length > limit) {
    let idx = doc.snaps.findIndex(s => s && s.auto);
    if (idx < 0) idx = 0;
    doc.snaps.splice(idx, 1);
  }
  return doc.snaps;
}

// 0.90: проверка/очистка объектного (или массивного) значения переменной
// для снимка. Возвращает { ok, value, json, tooBig }:
//   value  — чистый JSON-клон (ключи отсортированы, без прототипных ключей);
//   json   — нормализованная JSON-строка (для var.json/подсчёта размера);
//   tooBig — значение превысило лимиты (глубина/ключи/массив/строки/байты):
//            вызывающий отбрасывает его целиком и ставит truncated:1.
function cleanStateObjectValue(val) {
  const lim = varjson.DEFAULT_LIMITS;
  const vres = varjson.validateValue(val, {
    maxDepth: lim.maxDepth, maxKeys: lim.maxKeys,
    maxArray: lim.maxArray, maxString: lim.maxString, maxBytes: MAX_STATE_OBJ
  });
  if (!vres.ok) {
    const tooBig = vres.errors.some(e => /глубина|ключей|массив|строк|байт/.test(String(e && e.message || '')));
    return { ok: false, value: undefined, json: '', tooBig: tooBig };
  }
  let json = '';
  try { json = varjson.normalize(val); } catch (e) { return { ok: false, value: undefined, json: '', tooBig: false }; }
  if (json.length > MAX_STATE_OBJ) return { ok: false, value: undefined, json: '', tooBig: true };
  let value;
  try { value = JSON.parse(json); } catch (e) { return { ok: false, value: undefined, json: '', tooBig: false }; }
  return { ok: true, value: value, json: json, tooBig: false };
}

// Нормализация состояния снимка из ЛЮБОГО из двух форматов:
//   map:   variables:{ "1": 5 }, switches:{ "1": 1 }, items:{ "3": 2 }
//          (формат exportSnaps/saveSnap, результат extractState);
//   array: variables:[{ id:1, v:5 }], switches:[{ id:1, v:true }],
//          items:[{ id:3, count:2 }] (формат живого снимка игры).
// Примитивы сохраняются как раньше; объекты/массивы в значениях переменных
// сохраняются как JSON (в пределах лимитов var.json и бюджета снимка).
// Строки длиннее MAX_STATE_STR и слишком большие объекты отбрасываются
// (не режутся), при превышении лимитов/бюджета ставится truncated:1.
// full:1 — сохраняются все значения (включая 0/false).
function normalizeStateInput(snap) {
  const s = (snap && typeof snap === 'object' && !Array.isArray(snap)) ? snap : {};
  const engRaw = String(s.engine || '').trim().toLowerCase().slice(0, 32);
  const engAlias = { rpgmv: 'mv', rpgmmv: 'mv', rpgmz: 'mz', rpgmmz: 'mz', rgss1: 'rgss', rgss2: 'rgss', rgss3: 'rgss', vxace: 'rgss', nwjs: 'nw' };
  const st = {
    engine: engAlias[engRaw] || engRaw,
    full: 1,
    variables: {}, switches: {}, gold: null,
    items: {}, weapons: {}, armors: {}
  };
  let truncated = !!s.truncated;
  const omitted = { variables: 0, switches: 0, items: 0, weapons: 0, armors: 0, selfSwitches: 0, strings: 0 };
  const mark = (k) => { omitted[k] = (omitted[k] || 0) + 1; truncated = true; };
  if (typeof s.gold === 'number' && Number.isFinite(s.gold) && s.gold >= 0 && s.gold <= 999999999) {
    st.gold = Math.floor(s.gold);
  } else if (s.gold !== undefined && s.gold !== null) {
    mark('strings');
  }
  let bytes = 128;
  const fits = (extra) => {
    if (bytes + extra > MAX_STATE_BYTES) { truncated = true; return false; }
    bytes += extra;
    return true;
  };
  const prim = (v) => (v === null) ? true
    : ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string' || typeof v === 'boolean');
  const varEntry = (raw) => {
    if (raw !== null && typeof raw === 'object') {
      const c = cleanStateObjectValue(raw);
      if (!c.ok) return { kind: c.tooBig ? 'tooBig' : 'skip', value: undefined };
      return { kind: 'obj', value: c.value };
    }
    if (!prim(raw)) return { kind: 'skip', value: undefined };
    if (typeof raw === 'string' && raw.length > MAX_STATE_STR) return { kind: 'tooBig', value: undefined };
    return { kind: 'prim', value: raw };
  };

  // variables: только положительные целые ID <= MAX_GAME_ID; null сохраняется
  // (0.93/MC-07), дробные/отрицательные/NaN/1e21 отбрасываются с truncated.
  let nv = 0;
  const vars = s.variables;
  if (Array.isArray(vars)) {
    for (const v of vars) {
      if (!v || v.id == null) continue;
      const id = safeGameId(v.id);
      if (id === null) { mark('variables'); continue; }
      if (nv >= MAX_STATE_VARS) { truncated = true; omitted.variables++; break; }
      const ent = varEntry(v.v);
      if (ent.kind === 'tooBig') { mark('strings'); continue; }
      if (ent.kind === 'skip') { mark('variables'); continue; }
      if (!fits(stateEntryBytes(id, ent.value))) { omitted.variables++; break; }
      st.variables[String(id)] = ent.value;
      nv++;
    }
  } else if (isPlainMap(vars)) {
    for (const key of Object.keys(vars)) {
      if (BAD_STATE_KEYS.has(key)) { mark('variables'); continue; }
      const id = safeGameId(key);
      if (id === null) { mark('variables'); continue; }
      if (nv >= MAX_STATE_VARS) { truncated = true; omitted.variables++; break; }
      const ent = varEntry(vars[key]);
      if (ent.kind === 'tooBig') { mark('strings'); continue; }
      if (ent.kind === 'skip') { mark('variables'); continue; }
      if (!fits(stateEntryBytes(id, ent.value))) { omitted.variables++; break; }
      st.variables[String(id)] = ent.value;
      nv++;
    }
  }

  // switches: строки "false"/"0" — выключено, а не true (MC-08).
  let ns = 0;
  const sws = s.switches;
  if (Array.isArray(sws)) {
    for (const sw of sws) {
      if (!sw || sw.id == null) continue;
      const id = safeGameId(sw.id);
      if (id === null) { mark('switches'); continue; }
      if (ns >= MAX_STATE_SWITCHES) { truncated = true; omitted.switches++; break; }
      const val = boolVal(sw.v);
      if (val === null) { mark('switches'); continue; }
      if (!fits(stateEntryBytes(id, val))) { omitted.switches++; break; }
      st.switches[String(id)] = val;
      ns++;
    }
  } else if (isPlainMap(sws)) {
    for (const key of Object.keys(sws)) {
      if (BAD_STATE_KEYS.has(key)) { mark('switches'); continue; }
      const id = safeGameId(key);
      if (id === null) { mark('switches'); continue; }
      if (ns >= MAX_STATE_SWITCHES) { truncated = true; omitted.switches++; break; }
      const val = boolVal(sws[key]);
      if (val === null) { mark('switches'); continue; }
      if (!fits(stateEntryBytes(id, val))) { omitted.switches++; break; }
      st.switches[String(id)] = val;
      ns++;
    }
  }

  // items / weapons / armors: целые ID и строгие количества (MC-05/MC-06).
  for (const [key, arr] of [['items', s.items], ['weapons', s.weapons], ['armors', s.armors]]) {
    let n = 0;
    if (Array.isArray(arr)) {
      for (const it of arr) {
        if (!it || it.id == null) continue;
        const id = safeGameId(it.id);
        if (id === null) { mark(key); continue; }
        if (n >= MAX_STATE_ITEMS) { truncated = true; omitted[key]++; break; }
        const cnt = strictCount(it.count);
        if (cnt === null) { mark(key); continue; }
        if (!fits(stateEntryBytes(id, cnt))) { omitted[key]++; break; }
        st[key][String(id)] = cnt;
        n++;
      }
    } else if (isPlainMap(arr)) {
      for (const kk of Object.keys(arr)) {
        if (BAD_STATE_KEYS.has(kk)) { mark(key); continue; }
        const id = safeGameId(kk);
        if (id === null) { mark(key); continue; }
        if (n >= MAX_STATE_ITEMS) { truncated = true; omitted[key]++; break; }
        const cnt = strictCount(arr[kk]);
        if (cnt === null) { mark(key); continue; }
        if (!fits(stateEntryBytes(id, cnt))) { omitted[key]++; break; }
        st[key][String(id)] = cnt;
        n++;
      }
    }
  }

  // self switch (MC-02): форма "1": {A:true} или мусорные ключи не должны
  // превращаться в пустой объект (он выключал бы ВСЕ self-switch в игре).
  // Поле отсутствует — не трогаем; пустой массив/пустая карта — явное «нет
  // включённых» (restorePlan выключит все); нераспознанная форма — truncated
  // без поля selfSwitches.
  const ss = s.selfSwitches;
  if (Array.isArray(ss)) {
    if (ss.length === 0) {
      st.selfSwitches = {};
    } else {
      const keys = [];
      let bad = 0;
      for (const k of ss) {
        const ks = String(k);
        if (SELF_KEY_RE.test(ks)) keys.push(ks); else bad++;
      }
      if (bad) { mark('selfSwitches'); truncated = true; }
      if (keys.length) {
        const map = {};
        let size = 0;
        for (const k of keys) { map[k] = 1; size += k.length + 6; }
        if (keys.length <= MAX_STATE_SELF && fits(size)) st.selfSwitches = map;
        else { truncated = true; omitted.selfSwitches += keys.length; }
      }
    }
  } else if (isPlainMap(ss)) {
    const all = Object.keys(ss);
    if (all.length === 0) {
      st.selfSwitches = {};
    } else {
      const keys = [];
      let valid = 0, bad = 0;
      for (const k of all) {
        if (BAD_STATE_KEYS.has(k)) { bad++; continue; }
        const b = boolVal(ss[k]);
        if (SELF_KEY_RE.test(k) && b !== null) {
          valid++;
          if (b) keys.push(k);
        } else {
          bad++;
        }
      }
      if (bad) { mark('selfSwitches'); truncated = true; }
      if (valid > 0) {
        const map = {};
        let size = 0;
        for (const k of keys) { map[k] = 1; size += k.length + 6; }
        if (keys.length <= MAX_STATE_SELF && fits(size)) st.selfSwitches = map;
        else { truncated = true; omitted.selfSwitches += keys.length; }
      }
    }
  }
  if (truncated) {
    st.truncated = 1;
    const o2 = {};
    for (const k of Object.keys(omitted)) if (omitted[k] > 0) o2[k] = omitted[k];
    if (Object.keys(o2).length) st.omitted = o2;
  }
  return st;
}

// Вытащить восстанавливаемое состояние из снимка игры (или из уже
// сохранённого состояния в map-формате).
function extractState(snap) {
  return normalizeStateInput(snap);
}

// Сравнение двух состояний (снимок ↔ снимок или снимок ↔ текущее
// состояние игры). Отсутствие ключа = значение по умолчанию игры
// (переменная/счётчик 0, переключатель выкл), поэтому сравниваем с 0/false.
function stateDiff(a, b) {
  const A = (a && typeof a === 'object') ? a : {};
  const B = (b && typeof b === 'object') ? b : {};
  const out = { variables: [], switches: [], selfSwitches: [], items: [], weapons: [], armors: [], gold: null };
  const diffMap = (ka, kb, def, fn, kind) => {
    const ma = (A[ka] && typeof A[ka] === 'object') ? A[ka] : {};
    const mb = (B[kb] && typeof B[kb] === 'object') ? B[kb] : {};
    const ids = new Set(Object.keys(ma).concat(Object.keys(mb)));
    for (const id of Array.from(ids).sort((x, y) => Number(x) - Number(y))) {
      const va = Object.prototype.hasOwnProperty.call(ma, id) ? fn(ma[id]) : def;
      const vb = Object.prototype.hasOwnProperty.call(mb, id) ? fn(mb[id]) : def;
      if (va !== vb) out[kind].push({ id: Number(id), a: va, b: vb });
    }
  };
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const sw = (v) => (v ? 1 : 0);
  // 0.90: переменные сравниваются с учётом объектов/массивов (канонический
  // JSON), чтобы откат объекта проверялся по содержимому, а не по
  // "[object Object]"; примитивы — как раньше.
  const varCmp = (v) => {
    if (typeof v === 'number') return 'n:' + v;
    if (typeof v === 'boolean') return 'n:' + (v ? 1 : 0);
    if (typeof v === 'string') return 's:' + v;
    if (v && typeof v === 'object') {
      let j = '';
      try { j = varjson.normalize(v); } catch (e) { j = String(v); }
      return 'o:' + j;
    }
    return 'x:' + String(v);
  };
  const showVar = (v) => (typeof v === 'number') ? v
    : (typeof v === 'boolean' ? (v ? 1 : 0)
      : ((v && typeof v === 'object') ? v : String(v)));
  {
    const ma = (A.variables && typeof A.variables === 'object') ? A.variables : {};
    const mb = (B.variables && typeof B.variables === 'object') ? B.variables : {};
    const ids = new Set(Object.keys(ma).concat(Object.keys(mb)));
    for (const id of Array.from(ids).sort((x, y) => Number(x) - Number(y))) {
      const va = Object.prototype.hasOwnProperty.call(ma, id) ? ma[id] : 0;
      const vb = Object.prototype.hasOwnProperty.call(mb, id) ? mb[id] : 0;
      if (varCmp(va) !== varCmp(vb)) out.variables.push({ id: Number(id), a: showVar(va), b: showVar(vb) });
    }
  }
  diffMap('switches', 'switches', 0, sw, 'switches');
  diffMap('items', 'items', 0, num, 'items');
  // self switch сравниваются, только если они есть в обоих состояниях.
  if (A.selfSwitches && B.selfSwitches) {
    for (const k of Array.from(new Set(Object.keys(A.selfSwitches).concat(Object.keys(B.selfSwitches)))).sort()) {
      const va = A.selfSwitches[k] ? 1 : 0;
      const vb = B.selfSwitches[k] ? 1 : 0;
      if (va !== vb) out.selfSwitches.push({ id: k, a: va, b: vb });
    }
  }
  diffMap('weapons', 'weapons', 0, num, 'weapons');
  diffMap('armors', 'armors', 0, num, 'armors');
  // 0.93 (MC-17): если в снимке нет золота (gold:null) — не сравниваем его
  // с 0, иначе восстановление без золота давало фантомное расхождение.
  const hasGa = typeof A.gold === 'number' && isFinite(A.gold);
  const hasGb = typeof B.gold === 'number' && isFinite(B.gold);
  if (hasGa && hasGb && A.gold !== B.gold) out.gold = { a: A.gold, b: B.gold };
  out.total = out.variables.length + out.switches.length + out.selfSwitches.length + out.items.length +
    out.weapons.length + out.armors.length + (out.gold ? 1 : 0);
  return out;
}

// План восстановления: список штатных act-действий (в безопасном порядке).
// 0.86: план возвращается ЦЕЛИКОМ (без .slice(0, MAX_RESTORE)) — частичное
// восстановление больше не маскируется под успешное: вызывающая сторона
// получает полный список, показывает количество изменений и исполняет его
// пачками (applyActPlan). opts.max — явный потолок (по умолчанию
// RESTORE_HARD_LIMIT), о превышении сообщает restorePlanInfo().capped.
function restorePlan(state, opts) {
  const o = opts || {};
  const max = Number.isFinite(Number(o.max)) && Number(o.max) > 0 ? Math.floor(Number(o.max)) : RESTORE_HARD_LIMIT;
  const plan = [];
  if (!state || typeof state !== 'object') return plan;
  const sw = state.switches && typeof state.switches === 'object' ? state.switches : {};
  for (const id of Object.keys(sw)) {
    const n = safeGameId(id);
    if (n !== null) plan.push({ act: 'switch.set', args: { id: n, v: !!sw[id] } });
  }
  if (state.selfSwitches && typeof state.selfSwitches === 'object' && !Array.isArray(state.selfSwitches)) {
    const keys = Object.keys(state.selfSwitches).filter(k => state.selfSwitches[k] && SELF_KEY_RE.test(k));
    // 0.93 (MC-02): selfswitch.restore с пустым списком выключает ВСЕ
    // self-switch в игре; генерируем его только для явного объекта (в т.ч.
    // пустого — явное «нет включённых»), но не для мусорной формы.
    plan.push({ act: 'selfswitch.restore', args: { keys: keys } });
  }
  const vv = state.variables && typeof state.variables === 'object' ? state.variables : {};
  for (const id of Object.keys(vv)) {
    const n = safeGameId(id);
    if (n === null) continue;
    if (!Object.prototype.hasOwnProperty.call(vv, id)) continue;
    const val = vv[id];
    // Примитивы — штатным var.set (как раньше).
    if (val === null) { plan.push({ act: 'var.set', args: { id: n, v: null } }); continue; }
    const tv = typeof val;
    if ((tv === 'number' && isFinite(val)) || tv === 'string' || tv === 'boolean') {
      plan.push({ act: 'var.set', args: { id: n, v: val } });
      continue;
    }
    // 0.90: объект/массив — act var.json с JSON-строкой (проверяем лимиты,
    // невалидное/слишком большое значение в план не попадает).
    if (val && tv === 'object') {
      const clean = cleanStateObjectValue(val);
      if (clean.ok) plan.push({ act: 'var.json', args: { id: n, v: clean.json } });
    }
  }
  if (typeof state.gold === 'number' && isFinite(state.gold) && state.gold >= 0) {
    plan.push({ act: 'gold.set', args: { v: Math.floor(state.gold) } });
  }
  for (const [kind, key] of [['item', 'items'], ['weapon', 'weapons'], ['armor', 'armors']]) {
    const map = state[key] && typeof state[key] === 'object' ? state[key] : {};
    for (const id of Object.keys(map)) {
      const n = safeGameId(id);
      if (n === null) continue;
      const cnt = strictCount(map[id]);
      if (cnt === null) continue;
      plan.push({ act: 'item.set', args: { kind: kind, id: n, n: cnt } });
    }
  }
  if (plan.length > max) return plan.slice(0, max);
  return plan;
}

// Сводка плана восстановления для API: сколько команд и каких типов, есть ли
// обрезка по жёсткому лимиту. Ничего не исполняет.
function restorePlanInfo(state, opts) {
  const o = opts || {};
  const max = Number.isFinite(Number(o.max)) && Number(o.max) > 0 ? Math.floor(Number(o.max)) : RESTORE_HARD_LIMIT;
  const full = restorePlan(state, { max: RESTORE_HARD_LIMIT + 1 });
  const kinds = { switches: 0, variables: 0, gold: 0, items: 0, weapons: 0, armors: 0 };
  for (const p of full) {
    if (p.act === 'selfswitch.restore') kinds.selfSwitches = 1;
    else if (p.act === 'switch.set') kinds.switches++;
    else if (p.act === 'var.set' || p.act === 'var.json') kinds.variables++;
    else if (p.act === 'gold.set') kinds.gold++;
    else if (p.act === 'item.set') {
      if (p.args.kind === 'weapon') kinds.weapons++;
      else if (p.args.kind === 'armor') kinds.armors++;
      else kinds.items++;
    }
  }
  const total = full.length;
  return {
    total: Math.min(total, max),
    fullTotal: total,
    capped: total > max,
    kinds: kinds,
    batches: Math.ceil(Math.min(total, max) / RESTORE_CHUNK),
    // 0.93 (MC-01): API/UI должны видеть, что снимок неполный.
    truncated: !!state.truncated,
    omitted: (state.omitted && typeof state.omitted === 'object') ? state.omitted : null
  };
}

// Очистка импортируемого состояния снимка: типы, пределы, без объектов и
// прототипных ключей. Используется при импорте файла снимков (недоверенные
// данные) — защита от гигантских/вредоносных структур.
function sanitizeState(st) {
  const s = (st && typeof st === 'object' && !Array.isArray(st)) ? st : {};
  const out = extractState(s);
  // 0.93 (MC-13): нормализуем движок как normalizeStateInput ("  mv  ",
  // "rpgmv" → "mv"), пустой движок остаётся пустым.
  out.engine = String(out.engine || '').trim().toLowerCase().slice(0, 32);
  out.full = 1;
  return out;
}

class CheatHistoryStore {
  constructor(dir) {
    this.dir = dir;
  }

  fileFor(exe) {
    return path.join(this.dir, keyFor(exe) + '.hist.json');
  }

  read(exe) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.fileFor(exe), 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { v: 1, entries: [], snaps: [] };
      if (!Array.isArray(raw.entries)) raw.entries = [];
      if (!Array.isArray(raw.snaps)) raw.snaps = [];
      return raw;
    } catch (e) {
      return { v: 1, entries: [], snaps: [] };
    }
  }

  write(exe, doc) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.fileFor(exe);
    const tmp = file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return doc;
  }

  // Записать действие в историю (маленькая запись; результат усечён).
  add(exe, rec) {
    if (!exe) return null;
    const doc = this.read(exe);
    const r = rec || {};
    let result = '';
    if (r.result !== undefined && r.result !== null) {
      if (typeof r.result === 'string') result = r.result.slice(0, 200);
      else if (typeof r.result === 'number' || typeof r.result === 'boolean') result = String(r.result);
      else { try { const s = JSON.stringify(r.result); result = s.length > 200 ? s.slice(0, 200) + '…' : s; } catch (e) { result = ''; } }
    }
    const entry = {
      t: Date.now(),
      act: String(r.act || '').slice(0, 60),
      args: sanitizeArgs(r.args),
      ok: r.ok !== false,
      // 0.86: статус выполнения строкой — ok | failed | unsupported | partial.
      // Неуспешная команда никогда не пишется как успешно применённый чит.
      status: r.status ? String(r.status).slice(0, 20) : ((r.ok !== false) ? 'ok' : 'failed'),
      result: result,
      error: r.error ? String(r.error).slice(0, 200) : ''
    };
    doc.entries.push(entry);
    if (doc.entries.length > MAX_ENTRIES) doc.entries = doc.entries.slice(-MAX_ENTRIES);
    this.write(exe, doc);
    return entry;
  }

  list(exe) {
    const doc = this.read(exe);
    return {
      entries: doc.entries.slice().reverse(), // свежие первыми
      snaps: doc.snaps.map(s => ({
        id: s.id, name: s.name, t: s.t,
        source: s.source || 'user',
        auto: s.auto ? 1 : 0,
        engine: (s.state && s.state.engine) || '',
        truncated: !!(s.state && s.state.truncated),
        full: (s.state && s.state.full) ? 1 : 0,
        stateId: s.stateId || '',
        target: s.target === undefined ? null : s.target,
        counts: {
          variables: Object.keys((s.state && s.state.variables) || {}).length,
          switches: Object.keys((s.state && s.state.switches) || {}).length,
          items: Object.keys((s.state && s.state.items) || {}).length,
          weapons: Object.keys((s.state && s.state.weapons) || {}).length,
          armors: Object.keys((s.state && s.state.armors) || {}).length
        }
      }))
    };
  }

  clear(exe) {
    try { fs.unlinkSync(this.fileFor(exe)); return true; } catch (e) { return false; }
  }

  clearSnaps(exe) {
    const doc = this.read(exe);
    const n = doc.snaps.length;
    doc.snaps = [];
    this.write(exe, doc);
    return n;
  }

  saveSnap(exe, name, state, opts) {
    const doc = this.read(exe);
    const o = (opts && typeof opts === 'object' && !Array.isArray(opts)) ? opts : {};
    const cleanName = String(name == null ? '' : name).trim().slice(0, 80) || ('Снимок ' + new Date().toLocaleString());
    const srcRaw = String(o.source || '');
    const source = SNAP_SOURCES.indexOf(srcRaw) >= 0 ? srcRaw : 'user';
    let auto;
    if (o.auto === 1 || o.auto === true) auto = 1;
    else if (o.auto === 0 || o.auto === false) auto = 0;
    else auto = (source === 'auto' || source === 'pre-restore' || source === 'inspector') ? 1 : 0;
    const snap = {
      id: 'sn-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      name: cleanName,
      t: Date.now(),
      state: sanitizeState(state),
      source: source,
      auto: auto,
      stateId: o.stateId != null ? String(o.stateId).slice(0, 64) : '',
      target: sanitizeSnapTarget(o.target)
    };
    doc.snaps.push(snap);
    trimSnaps(doc);
    this.write(exe, doc);
    return snap;
  }

  getSnap(exe, id) {
    const doc = this.read(exe);
    for (const s of doc.snaps) if (s.id === id) return s;
    return null;
  }

  delSnap(exe, id) {
    const doc = this.read(exe);
    const before = doc.snaps.length;
    doc.snaps = doc.snaps.filter(s => s.id !== id);
    if (doc.snaps.length === before) return false;
    this.write(exe, doc);
    return true;
  }

  exportSnaps(exe) {
    const doc = this.read(exe);
    return { version: 1, format: 'map', game: String(exe || ''), snaps: doc.snaps };
  }

  importSnaps(exe, data) {
    const list = Array.isArray(data && data.snaps) ? data.snaps
      : (Array.isArray(data) ? data : null);
    if (!list) return { ok: false, error: 'нет snaps' };
    const doc = this.read(exe);
    let imported = 0;
    for (const s of list.slice(0, MAX_SNAPS)) {
      if (!s || typeof s !== 'object') continue;
      const st = (s.state && typeof s.state === 'object' && !Array.isArray(s.state)) ? s.state : null;
      if (!st) continue;
      // Снимок без привязки к движку не применяем к чужому движку:
      // проверка движка — на стороне восстановления (engineState).
      // 0.86/0.87: импорт — недоверенные данные: чистим состояние (типы,
      // пределы, только примитивы; объекты/массивы/прототипные ключи
      // отбрасываются). Понимает и map-формат ({id:val}), и массивы [{id,v}].
      const clean = {
        id: 'sn-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
        name: String(s.name || 'Импорт').slice(0, 80),
        t: Number(s.t) || Date.now(),
        state: sanitizeState(st),
        source: 'import',
        auto: (s.auto === 1 || s.auto === true) ? 1 : 0,
        stateId: s.stateId != null ? String(s.stateId).slice(0, 64) : '',
        target: sanitizeSnapTarget(s.target)
      };
      doc.snaps.push(clean);
      imported++;
    }
    trimSnaps(doc);
    if (imported) this.write(exe, doc);
    return imported ? { ok: true, imported: imported } : { ok: false, error: 'нет корректных снимков' };
  }
}

module.exports = {
  CheatHistoryStore, isMutatingAct, sanitizeArgs, extractState, normalizeStateInput, restorePlan, restorePlanInfo,
  sanitizeState, stateDiff,
  MAX_ENTRIES, MAX_SNAPS, MAX_RESTORE, RESTORE_CHUNK, RESTORE_HARD_LIMIT, MAX_STATE_STR, MAX_STATE_BYTES, MAX_STATE_OBJ,
  maxStateCaps: () => ({
    vars: MAX_STATE_VARS, switches: MAX_STATE_SWITCHES, items: MAX_STATE_ITEMS
  }), normExe, keyFor
};
