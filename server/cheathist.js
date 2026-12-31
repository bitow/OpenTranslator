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
// Восстановление идёт через штатные act-действия движка
// (var.set/switch.set/gold.set/item.set), в файлы сохранений игры
// напрямую ничего не пишется.
//
// Запись атомарная (tmp + rename); битый JSON читается как пустая
// история; оригинальные имена/ID игры не изменяются.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
const MAX_STATE_ITEMS = 2000;   // на каждый вид: items/weapons/armors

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
  for (const k of ['id', 'kind', 'field', 'name', 'which', 'mode', 'v', 'n', 'x', 'y', 'on', 'inTeam', 'value', 'erased', 'ch']) {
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

// Вытащить восстанавливаемое состояние из снимка игры.
// full:1 — сохраняются все значения (включая 0/false/пустые строки),
// чтобы восстановление возвращало состояние целиком. Объекты/массивы
// не сохраняются (не восстанавливаются штатными var.set).
function extractState(snap) {
  const s = (snap && typeof snap === 'object') ? snap : {};
  const st = {
    engine: String(s.engine || ''),
    full: 1,
    variables: {}, switches: {}, gold: null,
    items: {}, weapons: {}, armors: {}
  };
  let truncated = false;
  if (typeof s.gold === 'number' && isFinite(s.gold)) st.gold = s.gold;
  const prim = (v) => (v === null || v === undefined) ? false
    : (typeof v === 'number' && isFinite(v)) || typeof v === 'string' || typeof v === 'boolean';
  let nv = 0;
  for (const v of (Array.isArray(s.variables) ? s.variables : [])) {
    if (!v || v.id == null) continue;
    if (!prim(v.v)) continue;
    const id = Number(v.id);
    // : только целые id (иначе снимок с id:1.5 восстанавливался в переменную 1)
    if (!Number.isFinite(id) || id <= 0 || !Number.isInteger(id)) continue;
    if (nv >= MAX_STATE_VARS) { truncated = true; break; }
    st.variables[String(id)] = v.v;
    nv++;
  }
  let ns = 0;
  for (const sw of (Array.isArray(s.switches) ? s.switches : [])) {
    if (!sw || sw.id == null) continue;
    const id = Number(sw.id);
    if (!Number.isFinite(id) || id <= 0 || !Number.isInteger(id)) continue;
    if (ns >= MAX_STATE_SWITCHES) { truncated = true; break; }
    st.switches[String(id)] = sw.v ? 1 : 0;
    ns++;
  }
  for (const [key, arr] of [['items', s.items], ['weapons', s.weapons], ['armors', s.armors]]) {
    let n = 0;
    for (const it of (Array.isArray(arr) ? arr : [])) {
      if (!it || it.id == null) continue;
      const id = Number(it.id);
      if (!Number.isFinite(id) || id <= 0) continue;
      if (n >= MAX_STATE_ITEMS) { truncated = true; break; }
      const cnt = Math.max(0, Math.floor(Number(it.count) || 0));
      st[key][String(id)] = cnt;
      n++;
    }
  }
  if (truncated) st.truncated = 1;
  return st;
}

// Сравнение двух состояний (снимок ↔ снимок или снимок ↔ текущее
// состояние игры). Отсутствие ключа = значение по умолчанию игры
// (переменная/счётчик 0, переключатель выкл), поэтому сравниваем с 0/false.
function stateDiff(a, b) {
  const A = (a && typeof a === 'object') ? a : {};
  const B = (b && typeof b === 'object') ? b : {};
  const out = { variables: [], switches: [], items: [], weapons: [], armors: [], gold: null };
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
  diffMap('variables', 'variables', 0, (v) => (typeof v === 'number' ? v : (typeof v === 'boolean' ? (v ? 1 : 0) : String(v))), 'variables');
  diffMap('switches', 'switches', 0, sw, 'switches');
  diffMap('items', 'items', 0, num, 'items');
  diffMap('weapons', 'weapons', 0, num, 'weapons');
  diffMap('armors', 'armors', 0, num, 'armors');
  const ga = (typeof A.gold === 'number' && isFinite(A.gold)) ? A.gold : 0;
  const gb = (typeof B.gold === 'number' && isFinite(B.gold)) ? B.gold : 0;
  if (ga !== gb) out.gold = { a: ga, b: gb };
  out.total = out.variables.length + out.switches.length + out.items.length +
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
    const n = Math.floor(Number(id));
    if (n > 0) plan.push({ act: 'switch.set', args: { id: n, v: !!sw[id] } });
  }
  const vv = state.variables && typeof state.variables === 'object' ? state.variables : {};
  for (const id of Object.keys(vv)) {
    const n = Math.floor(Number(id));
    // Только примитивы: объект/массив в переменной штатным var.set не восстановить.
    const val = vv[id];
    const prim = val === null ? null
      : ((typeof val === 'number' && isFinite(val)) || typeof val === 'string' || typeof val === 'boolean') ? val : undefined;
    if (n > 0 && prim !== undefined) plan.push({ act: 'var.set', args: { id: n, v: prim } });
  }
  if (typeof state.gold === 'number' && isFinite(state.gold) && state.gold >= 0) {
    plan.push({ act: 'gold.set', args: { v: Math.floor(state.gold) } });
  }
  for (const [kind, key] of [['item', 'items'], ['weapon', 'weapons'], ['armor', 'armors']]) {
    const map = state[key] && typeof state[key] === 'object' ? state[key] : {};
    for (const id of Object.keys(map)) {
      const n = Math.floor(Number(id));
      const cnt = Math.max(0, Math.floor(Number(map[id]) || 0));
      if (n > 0) plan.push({ act: 'item.set', args: { kind: kind, id: n, n: cnt } });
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
    if (p.act === 'switch.set') kinds.switches++;
    else if (p.act === 'var.set') kinds.variables++;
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
    batches: Math.ceil(Math.min(total, max) / RESTORE_CHUNK)
  };
}

// Очистка импортируемого состояния снимка: типы, пределы, без объектов и
// прототипных ключей. Используется при импорте файла снимков (недоверенные
// данные) — защита от гигантских/вредоносных структур.
function sanitizeState(st) {
  const s = (st && typeof st === 'object' && !Array.isArray(st)) ? st : {};
  const out = extractState(s);
  if (String(s.engine || '').length > 16) out.engine = String(s.engine).slice(0, 16);
  out.engine = String(s.engine || '').slice(0, 16).toLowerCase();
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

  saveSnap(exe, name, state) {
    const doc = this.read(exe);
    const cleanName = String(name == null ? '' : name).trim().slice(0, 80) || ('Снимок ' + new Date().toLocaleString());
    const snap = {
      id: 'sn-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
      name: cleanName,
      t: Date.now(),
      state: state && typeof state === 'object' ? state : {}
    };
    doc.snaps.push(snap);
    if (doc.snaps.length > MAX_SNAPS) doc.snaps = doc.snaps.slice(-MAX_SNAPS);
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
    return { version: 1, game: String(exe || ''), snaps: doc.snaps };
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
      // 0.86: импорт — недоверенные данные: чистим состояние (типы, пределы,
      // только примитивы; объекты/массивы/прототипные ключи отбрасываются).
      const clean = {
        id: 'sn-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
        name: String(s.name || 'Импорт').slice(0, 80),
        t: Number(s.t) || Date.now(),
        state: sanitizeState(st)
      };
      doc.snaps.push(clean);
      imported++;
    }
    if (doc.snaps.length > MAX_SNAPS) doc.snaps = doc.snaps.slice(-MAX_SNAPS);
    if (imported) this.write(exe, doc);
    return imported ? { ok: true, imported: imported } : { ok: false, error: 'нет корректных снимков' };
  }
}

module.exports = {
  CheatHistoryStore, isMutatingAct, sanitizeArgs, extractState, restorePlan, restorePlanInfo,
  sanitizeState, stateDiff,
  MAX_ENTRIES, MAX_SNAPS, MAX_RESTORE, RESTORE_CHUNK, RESTORE_HARD_LIMIT, maxStateCaps: () => ({
    vars: MAX_STATE_VARS, switches: MAX_STATE_SWITCHES, items: MAX_STATE_ITEMS
  }), normExe, keyFor
};
