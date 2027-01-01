'use strict';
// ============================================================
// OpenTranslator 0.87 — условия инспектора (чистые функции).
//
// Разбор условий страниц событий MV/MZ (и нормализованных объектов
// RGSS-адаптера), проверка по живому снимку, активируемость (декларативное
// действие из белого списка движка) и разбор команд событий для графа
// связей. Ничего не исполняет и не меняет игру; неизвестные/скриптовые
// условия честно помечаются (met:null, activatable:false,
// reason:'require_game_event').
// ============================================================

const CONDITION_TYPES = [
  'switch', 'variable', 'self_switch', 'item', 'weapon', 'armor',
  'actor', 'gold', 'skill', 'state', 'level', 'unknown'
];

function posInt(v) {
  const n = Number(v);
  return (Number.isInteger(n) && n > 0) ? n : 0;
}
function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}
function intOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

// Локализация имени через ctx.label (varlocLabel); оригинал не меняется.
function localize(ctx, name) {
  if (!ctx || typeof ctx.label !== 'function' || !name) return null;
  try {
    const l = ctx.label(String(name));
    if (l !== null && l !== undefined && String(l) !== '') return String(l);
  } catch (e) { /* нет перевода */ }
  return null;
}
function named(ctx, originalName, fallback) {
  const orig = (originalName !== undefined && originalName !== null && String(originalName) !== '')
    ? String(originalName)
    : String(fallback === undefined ? '' : fallback);
  const localizedName = localize(ctx, orig);
  return { name: localizedName || orig, originalName: orig, localizedName: localizedName };
}

// Универсальная модель условия (§5 контракта).
function makeCondition(fields) {
  const f = (fields && typeof fields === 'object') ? fields : {};
  const c = {
    id: String(f.id !== undefined ? f.id : ''),
    type: CONDITION_TYPES.indexOf(f.type) >= 0 ? f.type : 'unknown',
    idRef: f.idRef === undefined ? null : f.idRef,
    name: String(f.name !== undefined ? f.name : ''),
    originalName: String(f.originalName !== undefined ? f.originalName : (f.name !== undefined ? f.name : '')),
    localizedName: f.localizedName === undefined ? null : f.localizedName,
    current: f.current === undefined ? null : f.current,
    required: f.required === undefined ? null : f.required,
    operator: String(f.operator || ''),
    met: (f.met === true || f.met === false) ? f.met : null,
    activatable: f.activatable === true,
    action: (f.action && typeof f.action === 'object' && f.action.act) ? f.action : null,
    reason: String(f.reason || ''),
    source: (f.source === 'calculated') ? 'calculated' : 'game',
    raw: (f.raw && typeof f.raw === 'object') ? f.raw : {}
  };
  return c;
}

// ============================================================
// Живой контекст из снимка игры.
// ============================================================

// Индекс mapLive (inspectCode('mapLive') / adapter): события текущей карты
// (pageIndex/erased/x/y/direction) и самопереключатели. Терпим к разным
// формам ответа: events[], pageIndex{}, erased{}, selfSwitches{}|[].
function mapLiveIndex(res) {
  const out = { events: new Map(), selfSwitches: null };
  const r = (res && typeof res === 'object' && res.ok !== false) ? res : null;
  if (!r) return out;
  const put = (id, patch) => {
    const cur = out.events.get(id) || { id: id, pageIndex: null, erased: null, x: null, y: null, direction: null };
    for (const k of Object.keys(patch)) if (patch[k] !== undefined) cur[k] = patch[k];
    out.events.set(id, cur);
  };
  if (Array.isArray(r.events)) {
    for (const e of r.events) {
      if (!e || typeof e !== 'object') continue;
      const id = posInt(e.id !== undefined ? e.id : e.eventId);
      if (!id) continue;
      put(id, {
        pageIndex: intOrNull(e.pageIndex !== undefined ? e.pageIndex : (e.page !== undefined ? e.page : e.page_index)),
        erased: e.erased === undefined ? undefined : !!e.erased,
        x: numOrNull(e.x), y: numOrNull(e.y), direction: numOrNull(e.direction)
      });
    }
  }
  if (r.pageIndex && typeof r.pageIndex === 'object' && !Array.isArray(r.pageIndex)) {
    for (const k of Object.keys(r.pageIndex)) {
      const id = posInt(k);
      if (id) put(id, { pageIndex: intOrNull(r.pageIndex[k]) });
    }
  }
  if (r.erased && typeof r.erased === 'object' && !Array.isArray(r.erased)) {
    for (const k of Object.keys(r.erased)) {
      const id = posInt(k);
      if (id) put(id, { erased: !!r.erased[k] });
    }
  }
  if (Array.isArray(r.erasedEvents)) {
    for (const id0 of r.erasedEvents) {
      const id = posInt(id0);
      if (id) put(id, { erased: true });
    }
  }
  const normSs = (ss) => {
    const norm = {};
    if (Array.isArray(ss)) {
      for (const it of ss) {
        if (!it || typeof it !== 'object') continue;
        const eid = posInt(it.eventId !== undefined ? it.eventId : it.id);
        const ch = String(it.ch !== undefined ? it.ch : (it.channel || '')).toUpperCase();
        if (!eid || ['A', 'B', 'C', 'D'].indexOf(ch) < 0) continue;
        if (!norm[eid]) norm[eid] = {};
        norm[eid][ch] = it.v !== undefined ? !!it.v : !!it.value;
      }
      return norm;
    }
    if (ss && typeof ss === 'object') {
      for (const k of Object.keys(ss)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        const v = ss[k];
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const eid = posInt(k);
          if (!eid) continue;
          if (!norm[eid]) norm[eid] = {};
          for (const ch of ['A', 'B', 'C', 'D']) if (v[ch] !== undefined) norm[eid][ch] = !!v[ch];
        } else if (typeof v === 'boolean') {
          const parts = String(k).split(':');
          let eid = 0, ch = '';
          if (parts.length >= 3) { eid = posInt(parts[1]); ch = String(parts[2] || '').toUpperCase(); }
          else if (parts.length === 2) { eid = posInt(parts[0]); ch = String(parts[1] || '').toUpperCase(); }
          if (eid && ['A', 'B', 'C', 'D'].indexOf(ch) >= 0) {
            if (!norm[eid]) norm[eid] = {};
            norm[eid][ch] = !!v;
          }
        }
      }
      return norm;
    }
    return null;
  };
  const ssRaw = (r.selfSwitches !== undefined) ? r.selfSwitches : r.self_switches;
  if (ssRaw !== undefined && ssRaw !== null) {
    out.selfSwitches = normSs(ssRaw);
  } else if (Array.isArray(r.events)) {
    let any = false;
    const norm = {};
    for (const e of r.events) {
      if (!e || !e.selfSwitches || typeof e.selfSwitches !== 'object') continue;
      const id = posInt(e.id);
      if (!id) continue;
      any = true;
      norm[id] = norm[id] || {};
      for (const ch of ['A', 'B', 'C', 'D']) if (e.selfSwitches[ch] !== undefined) norm[id][ch] = !!e.selfSwitches[ch];
    }
    if (any) out.selfSwitches = norm;
  }
  return out;
}

// Построить живой контекст по снимку (/api/cheat/state) и mapLive.
// Отсутствующие массивы снимка не считаются «нулём»: значение = null.
function liveFromSnapshot(snap, opts) {
  const s = (snap && typeof snap === 'object') ? snap : null;
  const o = opts || {};
  const live = {
    hasSnapshot: !!s,
    engine: String((s && s.engine) || o.engine || ''),
    mapId: s ? posInt(s.mapId) || null : null,
    mapW: s ? numOrNull(s.mapW) : null,
    mapH: s ? numOrNull(s.mapH) : null,
    player: null,
    gold: (s && typeof s.gold === 'number' && isFinite(s.gold)) ? s.gold : null,
    switches: new Map(), hasSwitches: !!(s && Array.isArray(s.switches)),
    variables: new Map(), hasVariables: !!(s && Array.isArray(s.variables)),
    items: new Map(), hasItems: !!(s && Array.isArray(s.items)),
    weapons: new Map(), hasWeapons: !!(s && Array.isArray(s.weapons)),
    armors: new Map(), hasArmors: !!(s && Array.isArray(s.armors)),
    actors: new Map(),
    selfSwitches: null,
    mapLive: null
  };
  if (s && s.player && typeof s.player === 'object') {
    live.player = { x: numOrNull(s.player.x), y: numOrNull(s.player.y) };
  }
  if (s) {
    for (const sw of (Array.isArray(s.switches) ? s.switches : [])) {
      if (!sw) continue;
      const id = posInt(sw.id);
      if (!id) continue;
      live.switches.set(id, { id: id, name: String(sw.name === undefined ? '' : sw.name), v: !!sw.v });
    }
    for (const vr of (Array.isArray(s.variables) ? s.variables : [])) {
      if (!vr) continue;
      const id = posInt(vr.id);
      if (!id) continue;
      live.variables.set(id, { id: id, name: String(vr.name === undefined ? '' : vr.name), v: vr.v === undefined ? null : vr.v });
    }
    for (const [kind, arr] of [['items', s.items], ['weapons', s.weapons], ['armors', s.armors]]) {
      for (const it of (Array.isArray(arr) ? arr : [])) {
        if (!it) continue;
        const id = posInt(it.id);
        if (!id) continue;
        live[kind].set(id, {
          id: id, name: String(it.name === undefined ? '' : it.name),
          count: Math.max(0, Math.floor(Number(it.count) || 0))
        });
      }
    }
    for (const a of (Array.isArray(s.actors) ? s.actors : [])) {
      if (!a) continue;
      const id = posInt(a.id);
      if (!id) continue;
      live.actors.set(id, {
        id: id,
        name: String(a.name === undefined ? '' : a.name),
        className: String(a.className || ''),
        classId: posInt(a.classId) || null,
        level: intOrNull(a.level),
        exp: numOrNull(a.exp),
        hp: numOrNull(a.hp), mhp: numOrNull(a.mhp),
        mp: numOrNull(a.mp), mmp: numOrNull(a.mmp),
        tp: numOrNull(a.tp), mtp: numOrNull(a.mtp),
        inParty: a.inParty === undefined ? null : !!a.inParty,
        params: Array.isArray(a.params) ? a.params : null,
        skills: Array.isArray(a.skills) ? a.skills : null,
        states: Array.isArray(a.states) ? a.states : null
      });
    }
  }
  if (o.mapLive) {
    const idx = mapLiveIndex(o.mapLive);
    live.mapLive = idx;
    live.selfSwitches = idx.selfSwitches;
  }
  return live;
}

// ============================================================
// Сравнение значений.
// ============================================================
function compare(op, cur, required) {
  const r = (required && typeof required === 'object') ? required : {};
  const hasVal = r.value !== undefined && r.value !== null;
  const hasMin = r.min !== undefined && r.min !== null;
  const hasMax = r.max !== undefined && r.max !== null;
  const target = hasVal ? r.value : (hasMin ? r.min : null);
  const nc = Number(cur), nt = Number(target);
  const bothNum = cur !== null && cur !== undefined && target !== null && isFinite(nc) && isFinite(nt);
  switch (String(op || '')) {
    case 'on': return !!cur;
    case 'off': return !cur;
    case 'has': return (cur !== null && cur !== undefined) ? Number(cur) >= (hasMin ? Number(r.min) : 1) : null;
    case 'eq':
      if (target === null) return null;
      if (typeof target === 'boolean' || typeof cur === 'boolean') return !!cur === !!target;
      return bothNum ? nc === nt : String(cur) === String(target);
    case 'neq':
      if (target === null) return null;
      if (typeof target === 'boolean' || typeof cur === 'boolean') return !!cur !== !!target;
      return bothNum ? nc !== nt : String(cur) !== String(target);
    case 'gte': return (hasMin || hasVal) && cur !== null ? (bothNum ? nc >= nt : null) : null;
    case 'lte': return (hasMax || hasVal) && cur !== null ? (bothNum ? nc <= nt : null) : null;
    case 'gt': return hasVal && cur !== null ? (bothNum ? nc > nt : null) : null;
    case 'lt': return hasVal && cur !== null ? (bothNum ? nc < nt : null) : null;
    default: return null;
  }
}

function evalSelfSwitch(c, live) {
  const idRef = posInt(c.idRef);
  let eventId = posInt(c.raw && (c.raw.eventId !== undefined ? c.raw.eventId : c.raw.event_id));
  if (!eventId) eventId = idRef;
  const ch = String((c.raw && (c.raw.ch || c.raw.selfSwitchCh || c.raw.self_switch_ch)) || (c.required && c.required.ch) || 'A').toUpperCase();
  if (!live || !live.selfSwitches || !eventId) return { current: null, met: null };
  const ev = live.selfSwitches[eventId];
  const cur = (ev && ev[ch] !== undefined) ? !!ev[ch] : false;
  const reqVal = c.operator === 'off' ? false
    : (c.required && c.required.value !== undefined ? !!c.required.value : true);
  return { current: cur, met: cur === reqVal };
}

function evalCount(kind, c, live) {
  const id = posInt(c.idRef);
  const map = live && live[kind];
  if (!map || typeof map.get !== 'function') return { current: null, met: null };
  const hasFlag = live['has' + kind.charAt(0).toUpperCase() + kind.slice(1)];
  const ent = map.get(id);
  let cur = null;
  if (ent) cur = ent.count;
  else if (hasFlag) cur = 0;
  if (cur === null) return { current: null, met: null };
  const op = c.operator || 'has';
  const met = op === 'has' ? cur >= (c.required && c.required.min !== undefined ? Number(c.required.min) : 1)
    : compare(op, cur, c.required);
  return { current: cur, met: met };
}

// Проверка условия по живому контексту → {current, met}.
function evalCondition(cond, live) {
  const c = cond || {};
  if (!c.type) return { current: null, met: null };
  if (c.type === 'unknown') return { current: null, met: null };
  if (c.type === 'self_switch') return evalSelfSwitch(c, live);
  if (!live) return { current: null, met: null };
  const id = posInt(c.idRef);
  switch (c.type) {
    case 'switch': {
      const ent = live.switches && live.switches.get ? live.switches.get(id) : null;
      let cur = null;
      if (ent) cur = !!ent.v;
      else if (live.hasSwitches) cur = false;
      if (cur === null) return { current: null, met: null };
      const wantsOn = c.operator === 'off' ? false
        : (c.operator === 'on' ? true : (c.required && c.required.value !== undefined ? !!c.required.value : true));
      return { current: cur, met: cur === wantsOn };
    }
    case 'variable': {
      const ent = live.variables && live.variables.get ? live.variables.get(id) : null;
      const cur = ent ? ent.v : (live.hasVariables ? 0 : null);
      if (cur === null || cur === undefined) return { current: cur === undefined ? null : cur, met: null };
      return { current: cur, met: compare(c.operator || 'gte', cur, c.required) };
    }
    case 'item': return evalCount('items', c, live);
    case 'weapon': return evalCount('weapons', c, live);
    case 'armor': return evalCount('armors', c, live);
    case 'actor': {
      const ent = live.actors && live.actors.get ? live.actors.get(id) : null;
      if (!ent || ent.inParty === null || ent.inParty === undefined) return { current: null, met: null };
      const cur = !!ent.inParty;
      const reqIn = (c.required && c.required.inParty !== undefined) ? !!c.required.inParty : true;
      const met = c.operator === 'not_in_party' ? cur !== reqIn : cur === reqIn;
      return { current: cur, met: met };
    }
    case 'gold': {
      if (live.gold === null || live.gold === undefined) return { current: null, met: null };
      return { current: live.gold, met: compare(c.operator || 'gte', live.gold, c.required) };
    }
    case 'level': {
      const actorId = posInt(c.required && c.required.actorId) || id;
      const ent = live.actors && live.actors.get ? live.actors.get(actorId) : null;
      const cur = ent ? ent.level : null;
      if (cur === null || cur === undefined) return { current: null, met: null };
      return { current: cur, met: compare(c.operator || 'gte', cur, c.required) };
    }
    case 'skill': {
      const actorId = posInt(c.required && c.required.actorId) || id;
      const skillId = posInt((c.required && c.required.skillId) || c.raw && c.raw.skillId) || id;
      const ent = live.actors && live.actors.get ? live.actors.get(actorId) : null;
      if (!ent || !Array.isArray(ent.skills)) return { current: null, met: null };
      let has = null;
      const ids = ent.skills.map(x => (x && typeof x === 'object') ? posInt(x.id) : posInt(x));
      if (ids.some(x => x > 0)) has = ids.indexOf(skillId) >= 0;
      if (has === null) return { current: null, met: null };
      const want = (c.required && c.required.learned !== undefined) ? !!c.required.learned : true;
      return { current: has, met: has === want };
    }
    case 'state': {
      const actorId = posInt(c.required && c.required.actorId) || id;
      const stateId = posInt((c.required && c.required.stateId) || (c.raw && c.raw.stateId)) || id;
      const ent = live.actors && live.actors.get ? live.actors.get(actorId) : null;
      if (!ent || !Array.isArray(ent.states)) return { current: null, met: null };
      const ids = ent.states.map(x => (x && typeof x === 'object') ? posInt(x.id) : posInt(x));
      if (!ids.some(x => x > 0)) return { current: null, met: null };
      const has = ids.indexOf(stateId) >= 0;
      const want = (c.required && c.required.active !== undefined) ? !!c.required.active : true;
      return { current: has, met: has === want };
    }
    default:
      return { current: null, met: null };
  }
}

// Пересчитать условие по свежему живому контексту (копия объекта).
function refreshCondition(cond, live) {
  const c = Object.assign({}, cond || {});
  const r = evalCondition(c, live);
  c.current = r.current;
  c.met = r.met;
  return c;
}

// Все условия выполнены? true/false; null — есть неизвестные.
function conditionsMetValue(list) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return true;
  let unknown = false;
  for (const c of arr) {
    if (!c || c.met === null || c.met === undefined) unknown = true;
    else if (c.met !== true) return false;
  }
  return unknown ? null : true;
}

// Строгий вариант для ответов API: metAll === true только если всё известное
// и выполнено (неизвестное считается невыполненным).
function conditionsAllMet(list) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return true;
  return arr.every(c => !!c && c.met === true);
}

// ============================================================
// Условия страниц MV/MZ + нормализованные условия RGSS.
// ============================================================

// Канонические имена полей условий страницы (MV/MZ и RGSS-снейк).
const KNOWN_COND_KEYS = new Set([
  'switch1Valid', 'switch1Id', 'switch2Valid', 'switch2Id',
  'variableValid', 'variableId', 'variableValue',
  'selfSwitchValid', 'selfSwitchCh', 'itemValid', 'itemId', 'actorValid', 'actorId',
  'switch1_valid', 'switch1_id', 'switch2_valid', 'switch2_id',
  'variable_valid', 'variable_id', 'variable_value',
  'self_switch_valid', 'self_switch_ch', 'item_valid', 'item_id', 'actor_valid', 'actor_id',
  'switch1', 'switch2', 'variable', 'selfSwitch', 'self_switch', 'item', 'actor'
]);

// Привести условия страницы к единому виду (MV/MZ camelCase ← RGSS snake/nested).
function canonConditions(raw) {
  const c = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const out = {
    switch1Valid: false, switch1Id: 0, switch2Valid: false, switch2Id: 0,
    variableValid: false, variableId: 0, variableValue: 0,
    selfSwitchValid: false, selfSwitchCh: 'A',
    itemValid: false, itemId: 0, actorValid: false, actorId: 0
  };
  const pick = (camel, snake) => (c[camel] !== undefined ? c[camel] : (snake ? c[snake] : undefined));
  const sw1V = pick('switch1Valid', 'switch1_valid');
  if (sw1V !== undefined) { out.switch1Valid = !!sw1V; out.switch1Id = posInt(pick('switch1Id', 'switch1_id')); }
  const sw2V = pick('switch2Valid', 'switch2_valid');
  if (sw2V !== undefined) { out.switch2Valid = !!sw2V; out.switch2Id = posInt(pick('switch2Id', 'switch2_id')); }
  const varV = pick('variableValid', 'variable_valid');
  if (varV !== undefined) {
    out.variableValid = !!varV;
    out.variableId = posInt(pick('variableId', 'variable_id'));
    const vv = pick('variableValue', 'variable_value');
    out.variableValue = isFinite(Number(vv)) ? Number(vv) : 0;
  }
  const ssV = pick('selfSwitchValid', 'self_switch_valid');
  if (ssV !== undefined) {
    out.selfSwitchValid = !!ssV;
    const ch = String(pick('selfSwitchCh', 'self_switch_ch') || 'A').toUpperCase();
    out.selfSwitchCh = ['A', 'B', 'C', 'D'].indexOf(ch) >= 0 ? ch : 'A';
  }
  const itV = pick('itemValid', 'item_valid');
  if (itV !== undefined) { out.itemValid = !!itV; out.itemId = posInt(pick('itemId', 'item_id')); }
  const acV = pick('actorValid', 'actor_valid');
  if (acV !== undefined) { out.actorValid = !!acV; out.actorId = posInt(pick('actorId', 'actor_id')); }
  // Вложенная форма (аудит RGSS): switch1:{valid,id}, variable:{valid,id,value}, ...
  const nest = (key, snakeKey) => (c[key] && typeof c[key] === 'object' && !Array.isArray(c[key])) ? c[key]
    : ((c[snakeKey] && typeof c[snakeKey] === 'object') ? c[snakeKey] : null);
  const n1 = nest('switch1', null);
  if (n1 && n1.valid !== undefined) { out.switch1Valid = !!n1.valid; out.switch1Id = posInt(n1.id); }
  const n2 = nest('switch2', null);
  if (n2 && n2.valid !== undefined) { out.switch2Valid = !!n2.valid; out.switch2Id = posInt(n2.id); }
  const nv = nest('variable', null);
  if (nv && nv.valid !== undefined) {
    out.variableValid = !!nv.valid;
    out.variableId = posInt(nv.id);
    out.variableValue = isFinite(Number(nv.value)) ? Number(nv.value) : 0;
  }
  const ns = nest('selfSwitch', 'self_switch');
  if (ns && ns.valid !== undefined) {
    out.selfSwitchValid = !!ns.valid;
    const ch = String(ns.ch || ns.channel || 'A').toUpperCase();
    out.selfSwitchCh = ['A', 'B', 'C', 'D'].indexOf(ch) >= 0 ? ch : 'A';
  }
  const ni = nest('item', null);
  if (ni && ni.valid !== undefined) { out.itemValid = !!ni.valid; out.itemId = posInt(ni.id); }
  const na = nest('actor', null);
  if (na && na.valid !== undefined) { out.actorValid = !!na.valid; out.actorId = posInt(na.id); }

  // Неизвестные/скриптовые условия — честно помечаем (одно условие
  // на скрипт: scriptValid + текст script не дублируются).
  const unknown = [];
  for (const k of Object.keys(c)) {
    if (KNOWN_COND_KEYS.has(k)) continue;
    if (k === 'script') continue; // учитывается вместе с scriptValid ниже
    const v = c[k];
    if (v === undefined || v === null || v === false || v === '' || v === 0) continue;
    if (/valid$/i.test(k) || /script/i.test(k)) unknown.push({ field: k, value: (typeof v === 'object') ? '[object]' : v });
  }
  if (c.scriptValid) {
    if (!unknown.some(u => u.field === 'scriptValid')) unknown.push({ field: 'scriptValid', value: true });
  } else if (c.script !== undefined && c.script !== null && c.script !== '' && c.script !== false) {
    unknown.push({ field: 'script', value: (typeof c.script === 'object') ? '[object]' : String(c.script).slice(0, 80) });
  }
  return { canon: out, unknown: unknown };
}

function lookupSwitchName(live, id) {
  const ent = live && live.switches && live.switches.get ? live.switches.get(id) : null;
  return ent ? ent.name : '';
}
function lookupVarName(live, id) {
  const ent = live && live.variables && live.variables.get ? live.variables.get(id) : null;
  return ent ? ent.name : '';
}
function lookupItemName(live, id, kind) {
  const map = live && live[kind || 'items'];
  const ent = map && map.get ? map.get(id) : null;
  return ent ? ent.name : '';
}
function lookupActorName(live, id) {
  const ent = live && live.actors && live.actors.get ? live.actors.get(id) : null;
  return ent ? ent.name : '';
}

// Условия одной страницы события (MV/MZ page.conditions или нормализованный
// объект RGSS). ctx: {live, mapId, eventId, isCurrentMap, label, prefix}.
// Возвращает массив [condition §5] в порядке switch1, switch2, variable,
// self_switch, item, actor, неизвестные.
function parsePageConditions(page, ctx) {
  const o = ctx || {};
  const live = o.live || null;
  const rawPage = (page && typeof page === 'object') ? page : {};
  const rawCond = (rawPage.conditions !== undefined) ? rawPage.conditions
    : (rawPage.condition !== undefined ? rawPage.condition : rawPage);
  const { canon, unknown } = canonConditions(rawCond);
  const mapId = posInt(o.mapId);
  const eventId = posInt(o.eventId !== undefined ? o.eventId : (rawPage.eventId || rawPage.event_id));
  const isCurrent = (o.isCurrentMap !== undefined) ? !!o.isCurrentMap
    : !!(live && mapId && live.mapId === mapId);
  const prefix = String(o.prefix || '');
  const out = [];
  let n = 0;
  const add = (fields, evalFn) => {
    n++;
    const c = makeCondition(Object.assign({
      id: prefix + 'c' + n, source: 'game', raw: (rawCond && typeof rawCond === 'object') ? rawCond : {}
    }, fields));
    if (typeof evalFn === 'function') {
      const r = evalFn(c);
      c.current = r.current;
      c.met = r.met;
    } else {
      const r = evalCondition(c, live);
      c.current = r.current;
      c.met = r.met;
    }
    out.push(c);
    return c;
  };

  if (canon.switch1Valid && canon.switch1Id > 0) {
    const id = canon.switch1Id;
    const nm = named(o, lookupSwitchName(live, id), 'Переключатель #' + id);
    add(Object.assign({
      type: 'switch', idRef: id, operator: 'on', required: { value: true },
      activatable: true, action: { act: 'switch.set', args: { id: id, v: true } }, reason: ''
    }, nm));
  }
  if (canon.switch2Valid && canon.switch2Id > 0) {
    const id = canon.switch2Id;
    const nm = named(o, lookupSwitchName(live, id), 'Переключатель #' + id);
    add(Object.assign({
      type: 'switch', idRef: id, operator: 'on', required: { value: true },
      activatable: true, action: { act: 'switch.set', args: { id: id, v: true } }, reason: ''
    }, nm));
  }
  if (canon.variableValid && canon.variableId > 0) {
    const id = canon.variableId;
    const need = canon.variableValue;
    const nm = named(o, lookupVarName(live, id), 'Переменная #' + id);
    add(Object.assign({
      type: 'variable', idRef: id, operator: 'gte', required: { min: need },
      activatable: true, action: { act: 'var.set', args: { id: id, v: need } }, reason: ''
    }, nm));
  }
  if (canon.selfSwitchValid) {
    const ch = canon.selfSwitchCh;
    const nm = named(o, 'Self Switch ' + ch, 'Самопереключатель ' + ch);
    add(Object.assign({
      type: 'self_switch', idRef: eventId || null, operator: 'on',
      required: { value: true, ch: ch },
      activatable: isCurrent,
      action: isCurrent && eventId ? { act: 'map.eventSelfSwitch', args: { id: eventId, ch: ch, v: true } } : null,
      reason: isCurrent ? '' : 'not_current_map',
      raw: { field: 'selfSwitch', ch: ch, mapId: mapId || null, eventId: eventId || null, page: rawCond }
    }, nm));
  }
  if (canon.itemValid && canon.itemId > 0) {
    const id = canon.itemId;
    const nm = named(o, lookupItemName(live, id, 'items'), 'Предмет #' + id);
    add(Object.assign({
      type: 'item', idRef: id, operator: 'has', required: { min: 1 },
      activatable: true, action: { act: 'item.set', args: { kind: 'item', id: id, n: 1 } }, reason: ''
    }, nm));
  }
  if (canon.actorValid && canon.actorId > 0) {
    const id = canon.actorId;
    const nm = named(o, lookupActorName(live, id), 'Персонаж #' + id);
    add(Object.assign({
      type: 'actor', idRef: id, operator: 'in_party', required: { actorId: id, inParty: true },
      activatable: true, action: { act: 'actor.party', args: { id: id, inTeam: true } }, reason: ''
    }, nm));
  }
  for (const u of unknown) {
    add({
      type: 'unknown', idRef: null, name: 'Скрипт/особое условие (' + u.field + ')',
      originalName: 'Скрипт/особое условие (' + u.field + ')', localizedName: null,
      operator: '', required: null, current: null, met: null,
      activatable: false, action: null, reason: 'require_game_event',
      raw: { field: u.field, value: u.value }
    });
  }
  return out;
}

// Нормализованные условия адаптера RGSS: массив описаний
// [{type, idRef, on?, ch?, value?}] → [condition §5]. Если элемент уже
// похож на объект условий страницы — разбираем как условия страницы.
function parseNormalizedConditions(list, ctx) {
  const o = ctx || {};
  const arr = Array.isArray(list) ? list : (list && typeof list === 'object' ? [list] : []);
  const out = [];
  let n = 0;
  const prefix = String(o.prefix || '');
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    if (item.type && CONDITION_TYPES.indexOf(item.type) >= 0 && item.type !== 'unknown') {
      n++;
      const c = makeCondition(Object.assign({ id: prefix + 'c' + n, source: 'game' }, item));
      if (!c.action) {
        // декларативные действия по типу (для RGSS-нормализации)
        addDefaultAction(c, o);
      }
      const r = evalCondition(c, o.live || null);
      c.current = item.current !== undefined ? item.current : r.current;
      c.met = item.met !== undefined ? item.met : r.met;
      out.push(c);
    } else {
      // объект в стиле page.conditions (в т.ч. RGSS snake_case)
      const part = parsePageConditions({ conditions: item, eventId: o.eventId }, Object.assign({}, o, { prefix: prefix }));
      for (const c of part) {
        n++;
        c.id = prefix + 'c' + n;
        out.push(c);
      }
    }
  }
  return out;
}

function addDefaultAction(c, o) {
  const isCurrent = !!o.isCurrentMap;
  switch (c.type) {
    case 'switch':
      c.operator = c.operator || 'on';
      c.required = c.required || { value: true };
      c.action = { act: 'switch.set', args: { id: posInt(c.idRef), v: c.operator === 'off' ? false : true } };
      c.activatable = true;
      break;
    case 'variable':
      c.operator = c.operator || 'gte';
      c.required = c.required || { min: 0 };
      c.action = { act: 'var.set', args: { id: posInt(c.idRef), v: Number(c.required.min !== undefined ? c.required.min : c.required.value) || 0 } };
      c.activatable = true;
      break;
    case 'self_switch':
      c.operator = c.operator || 'on';
      c.required = c.required || { value: true, ch: 'A' };
      c.activatable = isCurrent;
      c.action = isCurrent ? { act: 'map.eventSelfSwitch', args: { id: posInt(o.eventId), ch: (c.required && c.required.ch) || 'A', v: true } } : null;
      c.reason = isCurrent ? '' : 'not_current_map';
      break;
    case 'item':
      c.operator = c.operator || 'has';
      c.required = c.required || { min: 1 };
      c.action = { act: 'item.set', args: { kind: 'item', id: posInt(c.idRef), n: 1 } };
      c.activatable = true;
      break;
    case 'actor':
      c.operator = c.operator || 'in_party';
      c.required = c.required || { actorId: posInt(c.idRef), inParty: true };
      c.action = { act: 'actor.party', args: { id: posInt(c.idRef), inTeam: true } };
      c.activatable = true;
      break;
    case 'gold':
      c.operator = c.operator || 'gte';
      c.required = c.required || { min: 0 };
      c.action = { act: 'gold.set', args: { v: Number(c.required.min !== undefined ? c.required.min : 0) || 0 } };
      c.activatable = true;
      break;
    default:
      if (!c.activatable) { c.activatable = false; c.reason = c.reason || 'require_game_event'; }
  }
}

// ============================================================
// Разбор команд события для графа связей и обратного индекса.
// Возвращает [{type, idRef, kind, via, ...}] — только реальные ссылки.
// ============================================================
function parseCommands(list, opts) {
  const o = opts || {};
  const arr = Array.isArray(list) ? list : [];
  const out = [];
  const cap = 12000;
  const eventId = posInt(o.eventId);
  const push = (e) => { if (out.length < cap) out.push(e); };
  const range = (a, b) => {
    const s = Math.max(1, posInt(a));
    let e = posInt(b);
    if (!s) return [];
    if (!e || e < s) e = s;
    if (e - s > 200) e = s + 200;
    const r = [];
    for (let id = s; id <= e; id++) r.push(id);
    return r;
  };
  for (const cmd of arr) {
    if (!cmd || typeof cmd !== 'object') continue;
    const code = Number(cmd.code);
    const p = Array.isArray(cmd.parameters) ? cmd.parameters : [];
    switch (code) {
      case 121: // управление переключателями: [start, end, value]
        for (const id of range(p[0], p[1])) push({ type: 'switch', idRef: id, kind: 'command', via: 121, op: (p[2] === 0 || p[2] === true) ? 'on' : 'off' });
        break;
      case 122: // управление переменными: [start, end, op, operandType, operand]
        for (const id of range(p[0], p[1])) push({ type: 'variable', idRef: id, kind: 'command', via: 122, op: Number(p[2]) || 0 });
        // 0.87-фикс (аудит): переменная-операнд (operandType=1) тоже ссылка.
        if (Number(p[3]) === 1) {
          const ov = posInt(p[4]);
          if (ov) push({ type: 'variable', idRef: ov, kind: 'command', via: 122, role: 'operand', op: 0 });
        }
        break;
      case 123: { // самопереключатель: [ch, value(0 on/1 off)]
        const ch = String(p[0] || 'A').toUpperCase();
        push({ type: 'self_switch', idRef: eventId || null, kind: 'command', via: 123, ch: ch, op: (p[1] === 0 || p[1] === true) ? 'on' : 'off' });
        break;
      }
      case 111: { // условное ветвление
        const t = Number(p[0]);
        if (t === 0) {
          const id = posInt(p[1]);
          if (id) push({ type: 'switch', idRef: id, kind: 'command', via: 111, op: (p[2] === 0 || p[2] === true) ? 'on' : 'off' });
        } else if (t === 1) {
          const id = posInt(p[1]);
          if (id) push({ type: 'variable', idRef: id, kind: 'command', via: 111, op: Number(p[4]) || 0 });
          if (Number(p[2]) === 1) {
            const id2 = posInt(p[3]);
            if (id2) push({ type: 'variable', idRef: id2, kind: 'command', via: 111, role: 'operand', op: Number(p[4]) || 0 });
          }
        } else if (t === 2) {
          const ch = String(p[1] || 'A').toUpperCase();
          push({ type: 'self_switch', idRef: eventId || null, kind: 'command', via: 111, ch: ch, op: (p[2] === 0 || p[2] === true) ? 'on' : 'off' });
        } else if (t === 4) {
          // Актор: [4, actorId, подусловие, значение] — MV/MZ/VX Ace.
          // подусловие: 0 в отряде, 1 имя, 2 класс, 3 навык, 4 оружие, 5 броня, 6 состояние.
          const id = posInt(p[1]);
          if (id) push({ type: 'actor', idRef: id, kind: 'command', via: 111, role: 'condition' });
          const sub = Number(p[2]);
          const sv = posInt(p[3]);
          if (sv) {
            const subType = sub === 2 ? 'class' : (sub === 3 ? 'skill' : (sub === 4 ? 'weapon' : (sub === 5 ? 'armor' : (sub === 6 ? 'state' : ''))));
            if (subType) push({ type: subType, idRef: sv, kind: 'command', via: 111, role: 'condition' });
          }
        } else if (t === 7) {
          push({ type: 'gold', idRef: null, kind: 'command', via: 111, role: 'condition' });
        } else if (t === 8) {
          const id = posInt(p[1]);
          if (id) push({ type: 'item', idRef: id, kind: 'command', via: 111, role: 'condition' });
        } else if (t === 9) {
          const id = posInt(p[1]);
          if (id) push({ type: 'weapon', idRef: id, kind: 'command', via: 111, role: 'condition' });
        } else if (t === 10) {
          const id = posInt(p[1]);
          if (id) push({ type: 'armor', idRef: id, kind: 'command', via: 111, role: 'condition' });
        }
        break;
      }
      case 117: { // вызов общего события
        const id = posInt(p[0]);
        if (id) push({ type: 'common_event', idRef: id, kind: 'command', via: 117 });
        break;
      }
      case 125: // изменение золота
        push({ type: 'gold', idRef: null, kind: 'command', via: 125, op: Number(p[0]) === 0 ? 'inc' : 'dec' });
        break;
      case 126: {
        const id = posInt(p[0]);
        if (id) push({ type: 'item', idRef: id, kind: 'command', via: 126, op: Number(p[1]) === 0 ? 'inc' : 'dec' });
        break;
      }
      case 127: {
        const id = posInt(p[0]);
        if (id) push({ type: 'weapon', idRef: id, kind: 'command', via: 127, op: Number(p[1]) === 0 ? 'inc' : 'dec' });
        break;
      }
      case 128: {
        const id = posInt(p[0]);
        if (id) push({ type: 'armor', idRef: id, kind: 'command', via: 128, op: Number(p[1]) === 0 ? 'inc' : 'dec' });
        break;
      }
      case 129: { // изменение участника отряда
        const id = posInt(p[0]);
        if (id) push({ type: 'actor', idRef: id, kind: 'command', via: 129, op: Number(p[1]) === 0 ? 'add' : 'remove' });
        break;
      }
      case 313: { // изменение состояния: MV/MZ/VX Ace [mode, actorId, op, stateId]
        // 0.87-фикс (аудит): в реальных данных 313 = [mode(0 фикс.), actorId, op, stateId]
        // (раньше читали [actorId, stateId, op] — рёбра вели не к тем сущностям).
        const aid = posInt(p[1]);
        const sid = posInt(p[3]);
        if (sid) push({ type: 'state', idRef: sid, kind: 'command', via: 313, actorId: aid || null, op: Number(p[2]) === 0 ? 'add' : 'remove' });
        if (aid) push({ type: 'actor', idRef: aid, kind: 'command', via: 313 });
        break;
      }
      case 318: { // изменение навыков: [mode, actorId, op, skillId]
        const aid = posInt(p[1]);
        const sk = posInt(p[3]);
        if (sk) push({ type: 'skill', idRef: sk, kind: 'command', via: 318, actorId: aid || null, op: Number(p[2]) === 0 ? 'learn' : 'forget' });
        if (aid) push({ type: 'actor', idRef: aid, kind: 'command', via: 318 });
        break;
      }
      case 311: case 312: case 314: case 315: case 316: case 317: case 326: {
        // iterateActorEx(mode, actorId): актёр — во ВТОРОМ параметре (MV/MZ/VX Ace).
        const aid = posInt(p[1]);
        if (aid) push({ type: 'actor', idRef: aid, kind: 'command', via: code });
        break;
      }
      case 319: { // экипировка: [actorId, etypeId, itemId]
        const aid = posInt(p[0]);
        if (aid) push({ type: 'actor', idRef: aid, kind: 'command', via: 319 });
        const eqId = posInt(p[2]);
        if (eqId) push({ type: Number(p[1]) === 1 ? 'weapon' : 'armor', idRef: eqId, kind: 'command', via: 319 });
        break;
      }
      case 321: { // класс: [actorId, classId, keepExp]
        const aid = posInt(p[0]);
        if (aid) push({ type: 'actor', idRef: aid, kind: 'command', via: 321 });
        const cid = posInt(p[1]);
        if (cid) push({ type: 'class', idRef: cid, kind: 'command', via: 321 });
        break;
      }
      case 320: case 324: case 325: {
        const aid = posInt(p[0]);
        if (aid) push({ type: 'actor', idRef: aid, kind: 'command', via: code });
        break;
      }
      case 201: { // перемещение игрока (только прямая карта, не через переменную)
        if (Number(p[0]) === 0) {
          const mid = posInt(p[1]);
          if (mid) push({ type: 'map', idRef: mid, kind: 'command', via: 201 });
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

module.exports = {
  CONDITION_TYPES, makeCondition, localize, named,
  liveFromSnapshot, mapLiveIndex,
  evalCondition, refreshCondition, compare,
  conditionsMetValue, conditionsAllMet,
  canonConditions, parsePageConditions, parseNormalizedConditions,
  parseCommands, posInt
};
