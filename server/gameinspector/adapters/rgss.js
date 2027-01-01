'use strict';
// ============================================================
// OpenTranslator 0.87 — адаптер RGSS (XP / VX / VX Ace, mkxp-z).
//
// Данные берутся из игры запросами inspectCode(engine='rgss', kind, args):
//   catalog — сводные таблицы $data_* (акторы/навыки/состояния/предметы/
//             классы/карты/общие события/имена переключателей и переменных);
//   actor   — карточка персонажа (живые параметры/навыки/состояния/экипировка);
//   map     — карта и страницы событий (текущая — live, другие — статически);
//   mapLive — активные страницы/самопереключатели/erased текущей карты.
// Допустимы и виды list/entity (фолбэк, см. аудит RGSS §4.1).
// Версии XP/VX/VX Ace различаются (нет TP/param(i) в XP/VX и т.п.) —
// адаптер честно пропускает отсутствующие поля и пишет notes/warnings.
// ============================================================
const conditionsLib = require('../conditions');
const previewLib = require('../preview');
const entityLib = require('../entity');
const rel = require('../relationships');

const posInt = conditionsLib.posInt;

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function arr(v) { return Array.isArray(v) ? v : []; }
function str(v) { return (v === null || v === undefined) ? '' : String(v); }
function intOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}
function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}
function labelOf(ctx, name) {
  if (!ctx || typeof ctx.label !== 'function' || !name) return null;
  try {
    const l = ctx.label(String(name));
    if (l !== null && l !== undefined && String(l) !== '') return String(l);
  } catch (e) { /* нет перевода */ }
  return null;
}
function dispName(ctx, orig, fallback) {
  const o = (orig === undefined || orig === null || String(orig) === '') ? str(fallback) : String(orig);
  const l = labelOf(ctx, o);
  return l || o;
}
function snapshotOf(ctx) {
  const s = ctx && ctx.snap;
  return (isObj(s) && !('vars' in s)) ? s : null;
}
function snapArr(ctx, key) {
  const s = snapshotOf(ctx);
  return (s && Array.isArray(s[key])) ? s[key] : [];
}
function liveOf(ctx, opts) {
  return conditionsLib.liveFromSnapshot(snapshotOf(ctx), Object.assign({ engine: 'rgss' }, opts || {}));
}

async function runInspect(ctx, kind, args) {
  const deps = (ctx && ctx.deps) || {};
  if (typeof deps.inspectCode !== 'function') {
    return { ok: false, code: false, status: 'unsupported', error: 'inspectCode недоступен' };
  }
  let code = null;
  try { code = deps.inspectCode(ctx.engine || 'rgss', kind, args || {}); } catch (e) { code = null; }
  if (!code || typeof code !== 'string') {
    return { ok: false, code: false, status: 'unsupported', error: 'inspectCode не поддерживает ' + kind };
  }
  let r = null;
  try { r = await ctx.eval(code, 8000); } catch (e) { r = { ok: false, error: str(e && e.message || e) }; }
  if (!r || !r.ok) {
    return { ok: false, code: true, status: (r && r.status) || 'error', error: str((r && r.error) || 'нет ответа игры') };
  }
  let res = r.result;
  if (typeof res === 'string') {
    const s = res.trim();
    if (s && (s[0] === '{' || s[0] === '[')) {
      try { res = JSON.parse(s); } catch (e) { /* оставим строкой */ }
    }
  }
  if (typeof res === 'string') {
    return { ok: false, code: true, status: 'error', error: 'ответ inspectCode: ' + res.slice(0, 200) };
  }
  if (!isObj(res)) return { ok: false, code: true, status: 'error', error: 'пустой ответ inspectCode' };
  if (res.ok === false) {
    const errS = str(res.error || 'ошибка инспекции');
    const unknownKind = /неизвестный вид инспекции|unknown inspect/i.test(errS);
    return { ok: false, code: true, status: unknownKind ? 'unsupported' : 'error', error: errS, result: res, unknownKind: unknownKind };
  }
  return { ok: true, result: res };
}

// ------------------------------------------------------------
// Каталог $data_* из игры.
// ------------------------------------------------------------
function normalizeCatalog(res) {
  const c = isObj(res) ? res : null;
  if (!c) return null;
  const pick = (...keys) => {
    for (const k of keys) if (Array.isArray(c[k])) return c[k];
    return [];
  };
  return {
    system: isObj(c.system) ? c.system : null,
    actors: pick('actors'),
    skills: pick('skills'),
    states: pick('states'),
    items: pick('items'),
    weapons: pick('weapons'),
    armors: pick('armors'),
    classes: pick('classes'),
    maps: pick('maps', 'mapInfos'),
    commonEvents: pick('commonEvents', 'common_events'),
    switches: pick('switches'),
    variables: pick('variables')
  };
}
async function loadCatalog(ctx) {
  if (ctx && ctx._rgssCatalog !== undefined) return ctx._rgssCatalog;
  let cat = null;
  const r = await runInspect(ctx, 'catalog', {});
  if (r.ok && r.result) cat = normalizeCatalog(r.result);
  if (!cat && (!r.code || r.unknownKind)) {
    const r2 = await runInspect(ctx, 'list', {});
    if (r2.ok && r2.result) {
      const c = normalizeCatalog(r2.result);
      if (c && (c.actors.length || c.skills.length || c.maps.length || c.items.length || c.classes.length)) cat = c;
    }
  }
  if (ctx) ctx._rgssCatalog = cat;
  return cat;
}
function findIn(list, id) {
  if (!Array.isArray(list)) return null;
  const n = posInt(id);
  if (!n) return null;
  for (const it of list) if (isObj(it) && posInt(it.id) === n) return it;
  const at = list[n];
  if (isObj(at) && (at.id === undefined || posInt(at.id) === n)) return at;
  return null;
}
// 0.87-фикс (аудит): RGSS-снимок хранит навыки/состояния актёра ИМЕНАМИ
// (строки, cheatrgss.js _names_of), а не id — раньше posInt(x) === id не
// срабатывало, и связи «изучен кем / активно на ком» терялись. Сравниваем id,
// а для строк — имя из каталога.
function refMatchesIdOrName(x, id, cat, listKey) {
  if (isObj(x)) {
    const xi = posInt(x.id !== undefined ? x.id : (x.skillId !== undefined ? x.skillId : x.stateId));
    if (xi) return xi === id;
    x = x.name;
  }
  const n = posInt(x);
  if (n) return n === id;
  if (typeof x === 'string' && x.trim()) {
    const nm = nameFromList(cat && cat[listKey], id);
    return !!nm && nm === x.trim();
  }
  return false;
}

function nameFromList(list, id) {
  if (!Array.isArray(list)) return '';
  const n = posInt(id);
  if (!n) return '';
  for (const it of list) {
    if (!isObj(it)) continue;
    if (posInt(it.id) === n) return str(it.name);
  }
  const at = list[n];
  if (typeof at === 'string') return at;
  if (isObj(at) && at.name !== undefined) return str(at.name);
  return '';
}

// Имя навыка/элемента каталога по имени (для сопоставления снимка RGSS,
// где навыки хранятся именами).
function idByNameInList(list, name) {
  const nm = str(name).trim();
  if (!nm || !Array.isArray(list)) return 0;
  for (const it of list) {
    if (!isObj(it)) continue;
    if (str(it.name).trim() === nm) return posInt(it.id);
  }
  return 0;
}

// Особенности (traits/features) RGSS-объектов (VX Ace features).
function rgssTraits(d) {
  if (!isObj(d)) return [];
  const a = Array.isArray(d.features) ? d.features : (Array.isArray(d.traits) ? d.traits : []);
  return entityLib.traitsOfData({ traits: a });
}
function rgssTraitRows(d, origin, originName) {
  const src = rgssTraits(d);
  if (!src.length) return [];
  return src.map(t => {
    const dataId = t.dataId !== undefined ? t.dataId : t.data_id;
    return entityLib.pruneEmpty({
      code: t.code, dataId: dataId, value: t.value,
      text: entityLib.traitText(t.code, dataId, t.value),
      origin: origin || '', originName: originName ? String(originName) : undefined
    });
  });
}
function rgssImmunities(d, cat, origin, originId, originName) {
  const src = rgssTraits(d);
  if (!src.length) return [];
  const nameOf = (sid) => nameFromList(cat && cat.states, sid);
  const out = [];
  for (const t of src) {
    if (Number(t.code) !== 14) continue;
    out.push.apply(out, entityLib.immunitiesOfTraits([t], origin, originId, originName, nameOf));
  }
  return out;
}
const RGSS_SKILL_SCALARS = ['id', 'name', 'description', 'iconIndex', 'mpCost', 'mp_cost', 'sp_cost',
  'tpCost', 'tp_cost', 'stypeId', 'stype_id', 'scope', 'occasion', 'hitType', 'hit_type',
  'successRate', 'success_rate', 'repeats', 'speed', 'tpGain', 'tp_gain'];
const RGSS_STATE_SCALARS = ['id', 'name', 'description', 'iconIndex', 'restriction', 'priority',
  'minTurns', 'min_turns', 'maxTurns', 'max_turns', 'autoRemovalTiming', 'auto_removal_timing',
  'removeAtBattleEnd', 'remove_at_battle_end', 'removeByDamage', 'remove_by_damage',
  'chanceByDamage', 'chance_by_damage', 'removeByWalking', 'remove_by_walking',
  'stepsToRemove', 'steps_to_remove', 'motion'];
const RGSS_ITEM_SCALARS = ['id', 'name', 'description', 'iconIndex', 'price', 'scope', 'occasion',
  'hitType', 'hit_type', 'successRate', 'success_rate', 'repeats', 'speed', 'tpGain', 'tp_gain',
  'etype_id', 'etypeId', 'atype_id', 'atypeId', 'wtype_id', 'wtypeId', 'kind', 'consumable',
  'animation_id', 'animationId', 'price'];
const RGSS_CLASS_SCALARS = ['id', 'name', 'description', 'iconIndex', 'expParams'];
const RGSS_CE_SCALARS = ['id', 'name', 'trigger', 'switchId', 'switch_id'];

function makeNames(ctx, cat) {
  const snap = snapshotOf(ctx);
  return {
    actorName(id) { return nameFromList(cat && cat.actors, id) || nameFromList(snap && snap.actors, id); },
    skillName(id) { return nameFromList(cat && cat.skills, id); },
    stateName(id) { return nameFromList(cat && cat.states, id); },
    itemName(type, id) {
      const key = type === 'weapon' ? 'weapons' : (type === 'armor' ? 'armors' : 'items');
      return nameFromList(cat && cat[key], id) || nameFromList(snap && snap[key], id);
    },
    className(id) { return nameFromList(cat && cat.classes, id) || nameFromList(snap && snap.classes, id); },
    commonEventName(id) { return nameFromList(cat && cat.commonEvents, id) || nameFromList(snap && snap.commonEvents, id); },
    mapName(id) { return nameFromList(cat && cat.maps, id) || nameFromList(snap && snap.maps, id); },
    switchName(id) { return nameFromList(cat && cat.switches, id) || nameFromList(snap && snap.switches, id); },
    variableName(id) { return nameFromList(cat && cat.variables, id) || nameFromList(snap && snap.variables, id); }
  };
}

// ------------------------------------------------------------
// Карта и mapLive.
// ------------------------------------------------------------
function normalizeCommand(c) {
  if (!isObj(c)) return c;
  if (!Array.isArray(c.parameters) && Array.isArray(c.params)) {
    return Object.assign({}, c, { parameters: c.params });
  }
  return c;
}
function normalizePages(pages) {
  if (!Array.isArray(pages)) return [];
  return pages.filter(isObj).slice(0, 100).map(pg => {
    const out = Object.assign({}, pg);
    let list = Array.isArray(pg.list) ? pg.list : (Array.isArray(pg.commands) ? pg.commands : []);
    out.list = list.map(normalizeCommand);
    if (!out.image && isObj(pg.graphic)) out.image = pg.graphic;
    if (out.moveType === undefined) out.moveType = pg.move_type !== undefined ? pg.move_type : 0;
    if (out.priorityType === undefined) {
      out.priorityType = pg.priority_type !== undefined ? pg.priority_type
        : (pg.alwaysOnTop !== undefined ? (pg.alwaysOnTop ? 2 : 0) : 0);
    }
    if (!out.conditions && isObj(pg.condition)) out.conditions = pg.condition;
    return out;
  });
}
function normalizeEventObj(e, fallbackId) {
  if (!isObj(e)) return null;
  const id = posInt(e.eventId !== undefined ? e.eventId : (e.id !== undefined ? e.id : fallbackId));
  if (!id) return null;
  return {
    id: id,
    name: str(e.name),
    x: numOrNull(e.x), y: numOrNull(e.y),
    pages: normalizePages(e.pages)
  };
}
function normalizeMapRes(res, mapId) {
  if (!isObj(res) || res.ok === false) return null;
  const src = isObj(res.map) ? Object.assign({}, res.map, res) : res;
  const evMap = new Map();
  if (Array.isArray(src.events)) {
    for (let i = 0; i < src.events.length; i++) {
      const e = src.events[i];
      if (!isObj(e)) continue;
      const id = posInt(e.id !== undefined ? e.id : e.eventId);
      if (!id) continue;
      evMap.set(id, normalizeEventObj(e, id));
    }
  } else if (isObj(src.events)) {
    for (const k of Object.keys(src.events)) {
      const e = src.events[k];
      if (!isObj(e)) continue;
      const id = posInt(e.id !== undefined ? e.id : k);
      if (!id) continue;
      evMap.set(id, normalizeEventObj(Object.assign({ id: id }, e), id));
    }
  }
  const events = Array.from(evMap.values()).filter(Boolean).sort((a, b) => a.id - b.id);
  return {
    id: posInt(src.id !== undefined ? src.id : (src.mapId !== undefined ? src.mapId : mapId)) || posInt(mapId),
    name: str(src.name),
    width: numOrNull(src.width), height: numOrNull(src.height),
    tilesetId: numOrNull(src.tilesetId !== undefined ? src.tilesetId : src.tileset_id),
    events: events
  };
}
async function loadMap(ctx, mapId) {
  const mid = posInt(mapId);
  if (!mid || !ctx) return null;
  if (!ctx._rgssMapCache) ctx._rgssMapCache = new Map();
  if (ctx._rgssMapCache.has(mid)) return ctx._rgssMapCache.get(mid);
  let map = null;
  const r = await runInspect(ctx, 'map', { mapId: mid });
  if (r.ok && r.result) map = normalizeMapRes(r.result, mid);
  if (!map && (!r.code || r.unknownKind)) {
    const r2 = await runInspect(ctx, 'entity', { type: 'map', id: mid, mapId: mid });
    if (r2.ok && r2.result) map = normalizeMapRes(r2.result, mid);
  }
  ctx._rgssMapCache.set(mid, map);
  return map;
}
async function loadMapLive(ctx) {
  const snap = snapshotOf(ctx);
  const mid = snap ? posInt(snap.mapId) : 0;
  if (!mid) return null;
  const r = await runInspect(ctx, 'mapLive', { mapId: mid });
  if (r.ok && r.result) return r.result;
  return null;
}

// ------------------------------------------------------------
// Нормализация ответа inspectCode('actor') / entity actor.
// ------------------------------------------------------------
function normalizeActorInspect(res) {
  if (!isObj(res) || res.ok === false) return null;
  const src = isObj(res.actor) ? Object.assign({}, res.actor, res) : res;
  const out = Object.assign({}, src, { ok: true, live: src.live !== false });
  if (Array.isArray(src.params)) {
    out.params = src.params.map(p => {
      if (!isObj(p)) return p;
      return {
        i: p.i !== undefined ? p.i : (p.id !== undefined ? p.id : p.index),
        value: p.value,
        base: p.base, plus: p.plus,
        buffRate: p.buffRate !== undefined ? p.buffRate : p.buff_rate
      };
    });
  }
  if (Array.isArray(src.skills)) {
    out.skills = src.skills.map(s => {
      if (!isObj(s)) return s;
      return {
        id: posInt(s.id !== undefined ? s.id : s.skillId),
        name: s.name,
        iconIndex: s.iconIndex !== undefined ? s.iconIndex : s.icon_index,
        mpCost: s.mpCost !== undefined ? s.mpCost : (s.mp_cost !== undefined ? s.mp_cost : s.sp_cost),
        tpCost: s.tpCost !== undefined ? s.tpCost : s.tp_cost,
        stypeId: s.stypeId !== undefined ? s.stypeId : s.stype_id,
        stypeName: s.stypeName,
        learned: s.learned !== undefined ? !!s.learned : true,
        usable: s.usable
      };
    });
  }
  if (Array.isArray(src.states)) {
    out.states = src.states.map(s => {
      if (!isObj(s)) return s;
      return {
        id: posInt(s.id !== undefined ? s.id : s.stateId),
        name: s.name,
        iconIndex: s.iconIndex !== undefined ? s.iconIndex : s.icon_index,
        turns: s.turns,
        active: s.active !== undefined ? !!s.active : true
      };
    });
  }
  if (Array.isArray(src.equips)) {
    out.equips = src.equips.map(e => {
      if (!isObj(e)) return e;
      return {
        slot: e.slot !== undefined ? e.slot : 0,
        slotName: str(e.slotName),
        kind: (e.kind === 'weapon' || e.kind === 'armor') ? e.kind : '',
        equipId: posInt(e.equipId !== undefined ? e.equipId : (e.id !== undefined ? e.id : e.itemId)),
        name: str(e.name),
        iconIndex: e.iconIndex !== undefined ? e.iconIndex : e.icon_index
      };
    });
  }
  if (Array.isArray(src.learnings)) {
    out.learnings = src.learnings.map(l => isObj(l) ? {
      level: intOrNull(l.level), skillId: posInt(l.skillId !== undefined ? l.skillId : l.skill_id),
      note: str(l.note), name: l.name
    } : l);
  } else if (Array.isArray(src.learnable)) {
    // реальный RGSS inspectCode('actor') отдаёт learnable:[{skillId,level,learned,note?}]
    out.learnings = src.learnable.map(l => isObj(l) ? {
      level: intOrNull(l.level), skillId: posInt(l.skillId !== undefined ? l.skillId : l.skill_id),
      note: str(l.note), name: l.name, learned: l.learned
    } : l);
  }
  if (out.nextExp === undefined && src.nextLevelExp !== undefined) out.nextExp = src.nextLevelExp;
  return out;
}
function learningsOfClass(c) {
  const out = [];
  if (!c || !Array.isArray(c.learnings)) return out;
  for (const l of c.learnings) {
    if (!isObj(l)) continue;
    const sid = posInt(l.skillId !== undefined ? l.skillId : l.skill_id);
    const lv = intOrNull(l.level);
    if (!sid || lv === null || lv < 1) continue;
    out.push({ level: lv, skillId: sid, note: str(l.note) });
  }
  return out;
}

// ============================================================
// Адаптер.
// ============================================================
const rgssAdapter = {
  engine: 'rgss',
  capabilities: {
    canInspect: true,
    canPreview: true,
    canSimulate: true,
    canActivateCondition: true,
    canEdit: true,
    canRestore: true,
    supportedConditionTypes: ['switch', 'variable', 'self_switch', 'item', 'gold', 'actor', 'skill', 'state', 'level'],
    notes: [
      'RGSS (XP/VX/VX Ace, mkxp-z): данные читаются read-only запросами inspectCode к запущенной игре; вне игры недоступны.',
      'Предпросмотр и активная страница — для текущей карты; события других карт читаются статически через inspectCode(map).',
      'XP/VX: нет TP и параметров param(i) — доступны только базовые значения; VX Ace даёт полные параметры и экипировку.',
      'Полная поддержка (параметры с base/plus, экипировка, TP, особенности) подтверждена только для VX Ace; для XP/VX адаптер пропускает отсутствующие поля и пишет предупреждения, живой прогон XP/VX не выполнялся — считайте поддержку XP/VX частичной.',
      'Скрипты (355/655) не исполняются; активация условий и запуск события — только штатными act-действиями, с подтверждением и снимком.',
      'Переопределение страниц: активная страница — последняя, все условия которой выполнены; самопереключатели — только текущая карта.'
    ]
  },

  async list(ctx, type, opts) {
    const o = opts || {};
    const limit = Math.min(500, Math.max(1, posInt(o.limit) || 300));
    const q = str(o.q).trim().toLowerCase().slice(0, 120);
    const t = String(type || '');
    const cat = await loadCatalog(ctx);
    const snap = snapshotOf(ctx);
    const names = makeNames(ctx, cat);
    const raw = [];
    const mk = (id, orig, icon, subtitle) => {
      const originalName = str(orig) || (t + ' #' + id);
      const loc = labelOf(ctx, originalName);
      raw.push({
        id: id, type: t, name: loc || originalName,
        originalName: originalName, localizedName: loc,
        icon: icon || null, subtitle: str(subtitle), supported: true
      });
    };
    const iconIdx = (d) => (d && isFinite(Number(d.iconIndex)) && Number(d.iconIndex) > 0) ? entityLib.iconOf(d.iconIndex) : null;
    if (t === 'switch' || t === 'variable') {
      const list = t === 'switch' ? (cat && cat.switches) : (cat && cat.variables);
      const snapList = t === 'switch' ? snapArr(ctx, 'switches') : snapArr(ctx, 'variables');
      const map = new Map();
      if (Array.isArray(list)) {
        for (let i = 1; i < list.length; i++) {
          const it = list[i];
          const nm = typeof it === 'string' ? it : (isObj(it) ? str(it.name) : '');
          if (nm) map.set(i, { id: i, name: nm });
        }
        for (const it of list) {
          if (!isObj(it)) continue;
          const id = posInt(it.id);
          if (id) map.set(id, { id: id, name: str(it.name) });
        }
      }
      for (const e of snapList) {
        if (!e) continue;
        const id = posInt(e.id);
        if (!id) continue;
        const cur = map.get(id) || { id: id, name: str(e.name) };
        cur.name = cur.name || str(e.name);
        cur.v = e.v;
        map.set(id, cur);
      }
      const ids = Array.from(map.keys()).sort((a, b) => a - b);
      for (const id of ids) {
        const e = map.get(id);
        let sub = '';
        if (e.v !== undefined) sub = t === 'switch' ? (e.v ? 'ВКЛ' : 'ВЫКЛ') : ('= ' + str(e.v));
        if (!e.name && !sub) continue;
        mk(id, e.name || ((t === 'switch' ? 'Переключатель #' : 'Переменная #') + id), null, sub);
      }
      return finishList(t, raw, q, limit);
    }
    const fromList = (list, subFn, iconFn) => {
      if (!Array.isArray(list)) return;
      for (const d of list) {
        if (!isObj(d)) continue;
        const id = posInt(d.id);
        if (!id) continue;
        mk(id, d.name, iconFn ? iconFn(d) : iconIdx(d), subFn ? subFn(d) : '');
      }
      // массив с индексом = id и без поля id
      if (!raw.length) {
        for (let i = 1; i < list.length; i++) {
          const d = list[i];
          if (!isObj(d)) continue;
          mk(i, d.name, iconFn ? iconFn(d) : iconIdx(d), subFn ? subFn(d) : '');
        }
      }
    };
    if (t === 'actor') {
      if (cat && cat.actors.length) fromList(cat.actors, (d) => {
        const sa = findIn(snapArr(ctx, 'actors'), posInt(d.id));
        const parts = [];
        const cn = (sa && sa.className) || names.className(d.classId);
        if (cn) parts.push(cn);
        const lv = sa ? intOrNull(sa.level) : null;
        if (lv !== null) parts.push('ур. ' + lv);
        return parts.join(' · ');
      });
      else fromList(snapArr(ctx, 'actors'), (d) => {
        const parts = [];
        if (d.className) parts.push(str(d.className));
        if (d.level !== undefined && d.level !== null) parts.push('ур. ' + d.level);
        return parts.join(' · ');
      });
    } else if (t === 'skill') fromList(cat && cat.skills, (d) => {
      const mp = d.mpCost !== undefined ? d.mpCost : (d.mp_cost !== undefined ? d.mp_cost : d.sp_cost);
      const parts = [];
      if (mp !== undefined && mp !== null && Number(mp) !== 0) parts.push('MP ' + mp);
      if (d.tpCost !== undefined && d.tpCost !== null && Number(d.tpCost) !== 0) parts.push('TP ' + d.tpCost);
      return parts.join(' · ');
    });
    else if (t === 'state') fromList(cat && cat.states, (d) => (d.restriction ? ('ограничение ' + d.restriction) : ''));
    else if (t === 'item' || t === 'weapon' || t === 'armor') {
      const key = t === 'weapon' ? 'weapons' : (t === 'armor' ? 'armors' : 'items');
      const cntOf = (id) => {
        const sn = snapArr(ctx, key).find(x => x && posInt(x.id) === id);
        return sn ? Math.max(0, Number(sn.count) || 0) : null;
      };
      if (cat && cat[key].length) fromList(cat[key], (d) => {
        const c = cntOf(posInt(d.id));
        return c !== null ? ('в наличии: ' + c) : (d.price !== undefined ? ('цена ' + d.price) : '');
      });
      else fromList(snapArr(ctx, key), (d) => 'в наличии: ' + (Number(d.count) || 0));
    } else if (t === 'class') {
      if (cat && cat.classes.length) fromList(cat.classes, (d) => (Array.isArray(d.learnings) ? ('изучает навыков: ' + d.learnings.length) : ''));
      else fromList(snapArr(ctx, 'classes'), () => '');
    } else if (t === 'common_event') {
      if (cat && cat.commonEvents.length) fromList(cat.commonEvents, (d) => (Number(d.trigger) === 1 ? 'авто' : (Number(d.trigger) === 2 ? 'параллельно' : 'вызов')));
      else fromList(snapArr(ctx, 'commonEvents'), () => '');
    } else if (t === 'map') {
      if (cat && cat.maps.length) fromList(cat.maps, (d) => (snap && posInt(snap.mapId) === posInt(d.id) ? 'текущая карта' : ''));
      else fromList(snapArr(ctx, 'maps'), (d) => (snap && posInt(snap.mapId) === posInt(d.id) ? 'текущая карта' : ''));
    } else {
      return { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + t };
    }
    if (!raw.length && !cat && !snap) {
      return {
        ok: true, type: t, total: 0, items: [], truncated: false,
        warning: 'каталог RGSS недоступен (игра не запущена?)'
      };
    }
    return finishList(t, raw, q, limit);
  },

  async entity(ctx, params) {
    const p = params || {};
    const type = String(p.type || '');
    const id = posInt(p.id);
    const cat = await loadCatalog(ctx);
    const snap = snapshotOf(ctx);
    const names = makeNames(ctx, cat);

    if (type === 'actor') {
      if (!id) return null;
      const catActor = cat ? findIn(cat.actors, id) : null;
      const snapActor = findIn(snapArr(ctx, 'actors'), id);
      let ins = null;
      let errMsg = '';
      const r = await runInspect(ctx, 'actor', { id: id });
      if (r.ok && r.result) ins = normalizeActorInspect(r.result);
      else if (r.code) errMsg = r.error;
      if (!ins && (!r.code || r.unknownKind)) {
        const r2 = await runInspect(ctx, 'entity', { type: 'actor', id: id });
        if (r2.ok && r2.result) ins = normalizeActorInspect(r2.result);
        else if (r2.code && !errMsg) errMsg = r2.error;
      }
      if (!catActor && !snapActor && !ins) return null;
      const warnings = [];
      if (!ins && errMsg) warnings.push('inspectCode(actor) не дал данных: ' + errMsg);
      const classId = posInt((ins && ins.classId) || (snapActor && snapActor.classId) || (catActor && catActor.classId));
      const catClass = cat ? findIn(cat.classes, classId) : null;
      let learnings = [];
      if (ins && Array.isArray(ins.learnings) && ins.learnings.length) {
        learnings = ins.learnings.filter(l => l && l.level && l.skillId);
      } else {
        learnings = learningsOfClass(catClass);
      }
      const terms = (cat && isObj(cat.system)) ? {
        params: (isObj(cat.system.terms) && Array.isArray(cat.system.terms.params)) ? cat.system.terms.params : null,
        skillTypes: Array.isArray(cat.system.skillTypes) ? cat.system.skillTypes : null,
        equipTypes: Array.isArray(cat.system.equipTypes) ? cat.system.equipTypes : null
      } : null;
      const ent = entityLib.buildActorEntity({
        engine: 'rgss', id: id, ctx: ctx,
        actorData: catActor || null,
        snapActor: snapActor || null,
        inspect: ins,
        terms: terms,
        classId: classId,
        classData: catClass || null,
        className: (catClass && catClass.name) || (snapActor && snapActor.className) || '',
        classLearnings: learnings,
        skillsList: cat ? cat.skills : null,
        skillsById: (sid) => cat ? findIn(cat.skills, sid) : null,
        statesById: (sid) => cat ? findIn(cat.states, sid) : null,
        weaponsById: (wid) => cat ? findIn(cat.weapons, wid) : null,
        armorsById: (aid) => cat ? findIn(cat.armors, aid) : null,
        warnings: warnings
      });
      return ent;
    }

    if (type === 'map') {
      const mapId = posInt(p.mapId) || id;
      if (!mapId) return null;
      const mapRes = await loadMap(ctx, mapId);
      const catMap = cat ? findIn(cat.maps, mapId) : null;
      const isCurrent = !!(snap && posInt(snap.mapId) === mapId);
      if (!mapRes && !catMap && !isCurrent) return null;
      const warnings = [];
      let idx = null;
      let mapLive = null;
      if (isCurrent) {
        mapLive = await loadMapLive(ctx);
        if (mapLive) idx = conditionsLib.mapLiveIndex(mapLive);
        else warnings.push('mapLive недоступен — активные страницы событий рассчитаны по условиям');
      }
      if (!mapRes) warnings.push('данные карты #' + mapId + ' недоступны (inspectCode(map) не ответил)');
      const live = liveOf(ctx, { mapLive: mapLive });
      const origName = (mapRes && mapRes.name) || (catMap && catMap.name) ||
        (isCurrent && snap && snap.mapName ? String(snap.mapName) : '') || ('Карта #' + mapId);
      const nm = entityLib.locName(ctx, origName, origName, '');
      const parameters = [];
      const width = mapRes && mapRes.width !== null ? mapRes.width : (isCurrent && snap ? snap.mapW : null);
      const height = mapRes && mapRes.height !== null ? mapRes.height : (isCurrent && snap ? snap.mapH : null);
      if (width !== null && width !== undefined) parameters.push(entityLib.param('width', 'Ширина', width, 'map'));
      if (height !== null && height !== undefined) parameters.push(entityLib.param('height', 'Высота', height, 'map'));
      if (mapRes && mapRes.tilesetId !== null) parameters.push(entityLib.param('tilesetId', 'Тайлсет', mapRes.tilesetId, 'map'));
      parameters.push(entityLib.param('name', 'Название', origName, 'map'));
      if (catMap && catMap.parentId !== undefined) parameters.push(entityLib.param('parentId', 'Родитель', catMap.parentId, 'map'));
      if (catMap && catMap.order !== undefined) parameters.push(entityLib.param('order', 'Порядок', catMap.order, 'map'));
      parameters.push(entityLib.param('isCurrent', 'Текущая карта', isCurrent, 'map'));
      if (isCurrent && snap && isObj(snap.player)) {
        parameters.push(entityLib.param('player', 'Позиция игрока', { x: snap.player.x, y: snap.player.y }, 'map'));
      }
      const children = {};
      if (mapRes) {
        const evs = [];
        for (const ev of mapRes.events) {
          let activePage = null;
          if (isCurrent) {
            const mlEv = idx ? idx.events.get(ev.id) : null;
            if (mlEv && mlEv.pageIndex !== null && mlEv.pageIndex !== undefined && mlEv.pageIndex >= 0) {
              activePage = mlEv.pageIndex;
            } else if (ev.pages.length) {
              const sums = ev.pages.map((pg) => ({
                conditions: conditionsLib.parsePageConditions(pg, {
                  live: live, mapId: mapId, eventId: ev.id, isCurrentMap: true,
                  label: ctx && ctx.label, prefix: ''
                })
              }));
              const stt = previewLib.activePageState(sums, live);
              activePage = stt.uncertain ? null : stt.index;
            }
          }
          const evNm = entityLib.locName(ctx, ev.name, 'Событие #' + ev.id);
          evs.push(entityLib.childSummary('event', ev.id, Object.assign({}, evNm, {
            icon: null,
            subtitle: (ev.x === null ? '?' : ev.x) + ', ' + (ev.y === null ? '?' : ev.y) + ' · страниц ' + ev.pages.length,
            x: ev.x, y: ev.y, pages: ev.pages.length,
            activePage: isCurrent ? activePage : null
          })));
        }
        children.events = evs;
      }
      const currentState = { isCurrentMap: isCurrent };
      if (isCurrent && snap && isObj(snap.player)) currentState.player = { x: snap.player.x, y: snap.player.y };
      return entityLib.makeEntity({
        id: mapId, type: 'map', engine: 'rgss',
        originalName: nm.originalName, localizedName: nm.localizedName, description: '',
        icon: null, image: null,
        parameters: parameters, children: children,
        conditions: [], unlockRequirements: [],
        currentState: currentState, availableActions: [],
        source: {
          static: (mapRes || catMap) ? 'game' : '',
          live: isCurrent && (snap || mapLive) ? 'game' : '',
          calculated: false,
          fields: {
            name: ((mapRes && mapRes.name) || (catMap && catMap.name)) ? 'game' : 'unknown',
            parameters: mapRes ? 'game' : 'unknown',
            children: mapRes ? 'game' : 'unknown',
            currentState: isCurrent ? 'game' : 'unknown',
            originalData: (mapRes || catMap) ? 'game' : 'unknown'
          }
        },
        originalData: entityLib.pickOriginal(Object.assign({}, mapRes || {}, catMap || {}, {
          id: mapId,
          name: origName
        }), ['id', 'name', 'width', 'height', 'tilesetId', 'order', 'parentId'], [], {
          eventCount: mapRes ? mapRes.events.length : undefined
        }),
        supported: !!mapRes || isCurrent,
        warnings: warnings
      });
    }

    if (type === 'event') {
      const mapId = posInt(p.mapId);
      const eventId = posInt(p.eventId !== undefined ? p.eventId : p.id);
      if (!mapId || !eventId) return null;
      const isCurrent = !!(snap && posInt(snap.mapId) === mapId);
      const mapRes = await loadMap(ctx, mapId);
      let ev = mapRes ? mapRes.events.find(e => e.id === eventId) : null;
      if (!ev) {
        const r = await runInspect(ctx, 'event', { mapId: mapId, eventId: eventId });
        if (r.ok && r.result) ev = normalizeEventObj(r.result, eventId);
        if (!ev && (!r.code || r.unknownKind && r.code)) {
          const r2 = await runInspect(ctx, 'entity', { type: 'event', mapId: mapId, eventId: eventId, id: eventId });
          if (r2.ok && r2.result) ev = normalizeEventObj(r2.result, eventId);
        }
      }
      if (!ev) {
        const catMap = cat ? findIn(cat.maps, mapId) : null;
        if (catMap || mapRes || isCurrent) return null;
        const warnings = ['данные карты #' + mapId + ' недоступны (inspectCode(map) не ответил)'];
        const nm = entityLib.locName(ctx, 'Событие #' + eventId, 'Событие #' + eventId, '');
        return entityLib.makeEntity({
          id: eventId, type: 'event', engine: 'rgss',
          originalName: nm.originalName, localizedName: nm.localizedName, description: '',
          icon: null, image: null,
          parameters: [entityLib.param('isCurrentMap', 'Текущая карта', isCurrent)],
          children: { pages: [] }, conditions: [], unlockRequirements: [],
          currentState: { isCurrentMap: isCurrent }, availableActions: [],
          source: { static: '', live: '', calculated: false },
          supported: false, warnings: warnings
        });
      }
      let mapLive = null;
      let idx = null;
      let liveEv = null;
      if (isCurrent) {
        mapLive = await loadMapLive(ctx);
        if (mapLive) idx = conditionsLib.mapLiveIndex(mapLive);
        if (idx && idx.events.get(eventId)) liveEv = idx.events.get(eventId);
      }
      const live = liveOf(ctx, { mapLive: mapLive });
      const snapEv = isCurrent ? snapArr(ctx, 'mapEvents').find(e => e && posInt(e.id) === eventId) : null;
      return entityLib.buildEventEntity({
        engine: 'rgss', ctx: ctx, mapId: mapId, eventId: eventId,
        eventData: ev,
        isCurrentMap: isCurrent,
        live: live,
        mapLiveIdx: idx,
        liveEvent: liveEv,
        mapEventSnap: snapEv || null,
        warnings: []
      });
    }

    if (type === 'skill' || type === 'state' || type === 'item' || type === 'weapon' || type === 'armor' || type === 'class' || type === 'common_event' || type === 'switch' || type === 'variable') {
      return await shallowEntity(ctx, cat, snap, names, type, id);
    }
    return null;
  },

  async relations(ctx, params) {
    const p = params || {};
    const type = String(p.type || '');
    const cat = await loadCatalog(ctx);
    const snap = snapshotOf(ctx);
    const names = makeNames(ctx, cat);
    const id = posInt(p.id);
    const info = (tp, nid) => {
      const n = posInt(nid);
      if (!n) return null;
      switch (tp) {
        case 'switch': return { key: rel.nodeKey('switch', n), type: 'switch', id: n, name: dispName(ctx, names.switchName(n), 'Переключатель #' + n) };
        case 'variable': return { key: rel.nodeKey('variable', n), type: 'variable', id: n, name: dispName(ctx, names.variableName(n), 'Переменная #' + n) };
        case 'item': case 'weapon': case 'armor':
          return { key: rel.nodeKey(tp, n), type: tp, id: n, name: dispName(ctx, names.itemName(tp, n), tp + ' #' + n) };
        case 'actor': return { key: rel.nodeKey('actor', n), type: 'actor', id: n, name: dispName(ctx, names.actorName(n), 'Персонаж #' + n) };
        case 'skill': return { key: rel.nodeKey('skill', n), type: 'skill', id: n, name: dispName(ctx, names.skillName(n), 'Навык #' + n) };
        case 'state': return { key: rel.nodeKey('state', n), type: 'state', id: n, name: dispName(ctx, names.stateName(n), 'Состояние #' + n) };
        case 'class': return { key: rel.nodeKey('class', n), type: 'class', id: n, name: dispName(ctx, names.className(n), 'Класс #' + n) };
        case 'common_event': return { key: rel.nodeKey('common_event', n), type: 'common_event', id: n, name: dispName(ctx, names.commonEventName(n), 'Общее событие #' + n) };
        case 'map': return { key: rel.nodeKey('map', n), type: 'map', id: n, name: dispName(ctx, names.mapName(n), 'Карта #' + n) };
        default: return null;
      }
    };
    if (type === 'event') {
      const mapId = posInt(p.mapId);
      const eventId = posInt(p.eventId !== undefined ? p.eventId : p.id);
      if (!mapId || !eventId) return { ok: false, status: 'invalid_input', error: 'нужен mapId и eventId' };
      const mapRes = await loadMap(ctx, mapId);
      const ev = mapRes ? mapRes.events.find(e => e.id === eventId) : null;
      if (!ev) return { ok: false, status: 'not_found', error: 'событие #' + eventId + ' не найдено на карте #' + mapId };
      const isCurrent = !!(snap && posInt(snap.mapId) === mapId);
      let mapLive = null;
      if (isCurrent) mapLive = await loadMapLive(ctx);
      const live = liveOf(ctx, { mapLive: mapLive });
      const rootKey = rel.nodeKey('event', eventId, mapId);
      const graph = new rel.Graph(rootKey);
      const orig = ev.name || ('Событие #' + eventId);
      graph.node(rootKey, { type: 'event', id: eventId, mapId: mapId, name: dispName(ctx, orig, orig), status: isCurrent ? 'active' : '' });
      const mapInfo = info('map', mapId);
      if (mapInfo) { graph.node(mapInfo.key, mapInfo); graph.edge(rootKey, mapInfo.key, 'on_map', 'exact', 'на карте'); }
      for (let i = 0; i < ev.pages.length; i++) {
        const pg = ev.pages[i];
        const conds = conditionsLib.parsePageConditions(pg, {
          live: live, mapId: mapId, eventId: eventId, isCurrentMap: isCurrent,
          label: ctx && ctx.label, prefix: 'p' + i + '.'
        });
        rel.addConditionEdges(graph, rootKey, conds, info);
        const refs = conditionsLib.parseCommands(arr(pg.list), { mapId: mapId, eventId: eventId })
          .filter(r => r.type !== 'self_switch');
        rel.addRefEdges(graph, rootKey, refs, info);
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'map') {
      if (!id) return { ok: false, status: 'invalid_input', error: 'нужен id' };
      const mapRes = await loadMap(ctx, id);
      if (!mapRes) return { ok: false, status: 'not_found', error: 'карта #' + id + ' недоступна' };
      const rootKey = rel.nodeKey('map', id);
      const graph = new rel.Graph(rootKey);
      graph.node(rootKey, { type: 'map', id: id, name: dispName(ctx, names.mapName(id), 'Карта #' + id) });
      const isCurrent = !!(snap && posInt(snap.mapId) === id);
      const live = liveOf(ctx, { mapLive: isCurrent ? await loadMapLive(ctx) : null });
      for (const ev of mapRes.events) {
        const evKey = rel.nodeKey('event', ev.id, id);
        graph.node(evKey, { type: 'event', id: ev.id, mapId: id, name: dispName(ctx, ev.name, 'Событие #' + ev.id), status: isCurrent ? 'active' : '' });
        graph.edge(rootKey, evKey, 'on_map', 'exact', 'событие на карте');
        for (let i = 0; i < ev.pages.length; i++) {
          const pg = ev.pages[i];
          const conds = conditionsLib.parsePageConditions(pg, { live: live, mapId: id, eventId: ev.id, isCurrentMap: isCurrent, label: ctx && ctx.label, prefix: 'p' + i + '.' });
          rel.addConditionEdges(graph, evKey, conds, info);
          const refs = conditionsLib.parseCommands(arr(pg.list), { mapId: id, eventId: ev.id }).filter(r => r.type !== 'self_switch');
          rel.addRefEdges(graph, evKey, refs, info);
        }
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'skill' || type === 'state' || type === 'item' || type === 'weapon' || type === 'armor' || type === 'actor' || type === 'class' || type === 'common_event' || type === 'switch' || type === 'variable') {
      if (type !== 'skill' && type !== 'actor' && type !== 'class' && type !== 'state' && type !== 'map' && !id) {
        return { ok: false, status: 'invalid_input', error: 'нужен id' };
      }
      const rootKey = rel.nodeKey(type, id);
      const graph = new rel.Graph(rootKey);
      const self = info(type, id);
      if (!self) return { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + type };
      graph.node(rootKey, { type: type, id: id, name: self.name });
      if (type === 'skill' && cat) {
        const d = findIn(cat.skills, id);
        for (const sid of stateIdsOfSkill(d)) {
          const si = info('state', sid);
          if (si) { graph.node(si.key, si); graph.edge(rootKey, si.key, 'adds_state', 'exact', 'накладывает состояние'); }
        }
        for (const c of cat.classes) {
          if (!isObj(c)) continue;
          const lvls = learningsOfClass(c).filter(l => l.skillId === id).map(l => l.level);
          if (!lvls.length) continue;
          const ci = info('class', c.id);
          if (ci) { graph.node(ci.key, ci); graph.edge(ci.key, rootKey, 'teaches', 'exact', 'учит навыку на уровне ' + lvls.join(', ')); }
        }
      }
      if (type === 'actor') {
        const sa = findIn(snapArr(ctx, 'actors'), id);
        if (sa && Array.isArray(sa.skills)) {
          // 0.90-фикс (P1-10): снимок RGSS хранит навыки ИМЕНАМИ — резолвим
          // id по каталогу (refMatchesIdOrName), а не posInt(ref).
          // Совпадение по имени — эвристика (certainty:'assumed').
          const seen = new Set();
          for (const ref of sa.skills) {
            let sid = 0;
            let cert = 'exact';
            if (isObj(ref)) {
              const rid = posInt(ref.id !== undefined ? ref.id : ref.skillId);
              if (rid) sid = rid;
              else if (ref.name) {
                sid = idByNameInList(cat && cat.skills, ref.name);
                if (sid) cert = 'assumed';
              }
            } else if (typeof ref === 'number' || (typeof ref === 'string' && /^\d+$/.test(ref))) {
              sid = posInt(ref);
            } else if (typeof ref === 'string') {
              sid = idByNameInList(cat && cat.skills, ref);
              if (!sid && cat && Array.isArray(cat.skills)) {
                // резерв: сверка через refMatchesIdOrName по каждому навыку
                for (const sk of cat.skills) {
                  const cid = posInt(sk && sk.id);
                  if (cid && refMatchesIdOrName(ref, cid, cat, 'skills')) { sid = cid; break; }
                }
              }
              if (sid) cert = 'assumed';
            }
            if (!sid || seen.has(sid)) continue;
            seen.add(sid);
            const si = info('skill', sid);
            if (si) {
              graph.node(si.key, si);
              graph.edge(rootKey, si.key, 'uses_skill', cert,
                cert === 'assumed' ? 'знает навык (сопоставление по имени)' : 'знает навык');
            }
          }
        }
      }
      if (type === 'class' && cat) {
        const c = findIn(cat.classes, id);
        for (const l of learningsOfClass(c)) {
          const si = info('skill', l.skillId);
          if (si) { graph.node(si.key, si); graph.edge(rootKey, si.key, 'teaches', 'exact', 'уровень ' + l.level); }
        }
      }
      if (type === 'state' && cat) {
        for (const [table, tp] of [['skills', 'skill'], ['items', 'item'], ['weapons', 'weapon'], ['armors', 'armor']]) {
          for (const d of cat[table]) {
            if (!isObj(d)) continue;
            if (stateIdsOfSkill(d).indexOf(id) < 0) continue;
            const ti = info(tp, posInt(d.id));
            if (ti) { graph.node(ti.key, ti); graph.edge(ti.key, rootKey, 'adds_state', 'exact', 'накладывает состояние'); }
          }
        }
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    return { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + type };
  },

  async preview(ctx, params) {
    const p = params || {};
    const mapId = posInt(p.mapId);
    if (!mapId) return { ok: false, status: 'invalid_input', error: 'нужен положительный mapId' };
    const eventId = posInt(p.eventId);
    const cat = await loadCatalog(ctx);
    const snap = snapshotOf(ctx);
    const isCurrent = !!(snap && posInt(snap.mapId) === mapId);
    const mapRes = await loadMap(ctx, mapId);
    if (!mapRes) {
      if (!isCurrent) return { ok: false, status: 'not_found', error: 'карта #' + mapId + ' недоступна' };
      return { ok: false, status: 'unsupported', error: 'данные карты #' + mapId + ' недоступны (inspectCode(map) не ответил)' };
    }
    let mapLive = null;
    let idx = null;
    if (isCurrent) {
      mapLive = await loadMapLive(ctx);
      if (mapLive) idx = conditionsLib.mapLiveIndex(mapLive);
    }
    const live = liveOf(ctx, { mapLive: mapLive });
    const names = makeNames(ctx, cat);
    const mapOut = {
      id: mapId,
      name: dispName(ctx, mapRes.name || names.mapName(mapId), 'Карта #' + mapId),
      width: mapRes.width !== null ? mapRes.width : (isCurrent && snap ? snap.mapW : null),
      height: mapRes.height !== null ? mapRes.height : (isCurrent && snap ? snap.mapH : null),
      tilesetId: mapRes.tilesetId,
      isCurrent: isCurrent
    };
    const pages = [];
    let activePageIndex = null;
    let activePageUncertain = false; // 0.90-фикс (P2-24): честная неопределённость
    let liveOut = null;
    let ev = null;
    if (eventId) {
      ev = mapRes.events.find(e => e.id === eventId);
      if (!ev) return { ok: false, status: 'not_found', error: 'событие #' + eventId + ' не найдено на карте #' + mapId };
      for (let i = 0; i < ev.pages.length; i++) {
        const sum = previewLib.pageSummary(ev.pages[i], i, {
          live: live, mapId: mapId, eventId: eventId,
          isCurrentMap: isCurrent, label: ctx && ctx.label, engine: 'rgss'
        });
        if (!isCurrent) { sum.conditionsMet = null; sum.isActive = null; }
        pages.push(sum);
      }
      let liveEv = isCurrent && idx ? (idx.events.get(eventId) || null) : null;
      if (isCurrent) {
        const mlEv = idx ? idx.events.get(eventId) : null;
        if (mlEv && mlEv.pageIndex !== null && mlEv.pageIndex !== undefined && mlEv.pageIndex >= 0) {
          activePageIndex = mlEv.pageIndex;
        } else if (pages.length) {
          const stp = previewLib.activePageState(pages, live);
          activePageIndex = stp.index;
          activePageUncertain = !!stp.uncertain;
        } else {
          activePageIndex = 0;
        }
        for (const pg of pages) pg.isActive = pg.index === activePageIndex;
        const snapEv = snapArr(ctx, 'mapEvents').find(e => e && posInt(e.id) === eventId);
        const lx = liveEv && liveEv.x !== null && liveEv.x !== undefined ? liveEv.x : (snapEv && snapEv.x !== undefined ? numOrNull(snapEv.x) : ev.x);
        const ly = liveEv && liveEv.y !== null && liveEv.y !== undefined ? liveEv.y : (snapEv && snapEv.y !== undefined ? numOrNull(snapEv.y) : ev.y);
        liveOut = {
          pageIndex: activePageIndex,
          pageUncertain: activePageUncertain,
          x: lx, y: ly,
          direction: liveEv && liveEv.direction !== undefined ? liveEv.direction : null,
          erased: liveEv && liveEv.erased !== undefined && liveEv.erased !== null ? !!liveEv.erased
            : (snapEv && snapEv.erased !== undefined ? !!snapEv.erased : null)
        };
      }
    }
    return {
      ok: true,
      mode: 'preview',
      note: 'Предпросмотр: скрипты не исполняются, изменения в игре не вносятся.' + (eventId ? '' : ' Событие не выбрано (eventId не указан).'),
      map: mapOut,
      pages: pages,
      activePageIndex: activePageIndex,
      player: isCurrent && snap && isObj(snap.player) ? { x: snap.player.x, y: snap.player.y } : null,
      live: liveOut,
      simulation: { safeCommandsOnly: true, runnable: isCurrent && !!eventId, act: 'map.eventStart' }
    };
  },

  async conditionsFor(ctx, target) {
    const t = target || {};
    const type = String(t.type || '');
    if (type === 'event') {
      const mapId = posInt(t.mapId);
      const eventId = posInt(t.eventId !== undefined ? t.eventId : t.id);
      if (!mapId || !eventId) return [];
      const mapRes = await loadMap(ctx, mapId);
      const ev = mapRes ? mapRes.events.find(e => e.id === eventId) : null;
      if (!ev) return [];
      const snap = snapshotOf(ctx);
      const isCurrent = !!(snap && posInt(snap.mapId) === mapId);
      let mapLive = null;
      if (isCurrent) mapLive = await loadMapLive(ctx);
      const live = liveOf(ctx, { mapLive: mapLive });
      const out = [];
      for (let i = 0; i < ev.pages.length; i++) {
        const conds = conditionsLib.parsePageConditions(ev.pages[i], {
          live: live, mapId: mapId, eventId: eventId, isCurrentMap: isCurrent,
          label: ctx && ctx.label, prefix: 'p' + i + '.'
        });
        for (const c of conds) out.push(c);
      }
      return out;
    }
    if (type === 'actor') {
      const id = posInt(t.id);
      if (!id) return [];
      const cat = await loadCatalog(ctx);
      const snapActor = findIn(snapArr(ctx, 'actors'), id);
      const catActor = cat ? findIn(cat.actors, id) : null;
      const classId = posInt((snapActor && snapActor.classId) || (catActor && catActor.classId));
      const catClass = cat ? findIn(cat.classes, classId) : null;
      const level = snapActor ? intOrNull(snapActor.level) : null;
      const levels = new Map();
      for (const l of learningsOfClass(catClass)) {
        if (!levels.has(l.level)) levels.set(l.level, []);
        levels.get(l.level).push(l.skillId);
      }
      const out = [];
      let n = 0;
      for (const lv of Array.from(levels.keys()).sort((a, b) => a - b)) {
        n++;
        const nm = 'Уровень ≥ ' + lv;
        out.push(conditionsLib.makeCondition({
          id: 'c' + n, type: 'level', idRef: id, name: nm, originalName: nm, localizedName: null,
          current: level, required: { min: lv }, operator: 'gte',
          met: level === null ? null : level >= lv,
          activatable: true,
          action: { act: 'actor.set', args: { id: id, field: 'level', v: lv, level: lv } },
          reason: '', source: 'calculated',
          raw: { classId: classId || null, level: lv, skillIds: levels.get(lv) }
        }));
      }
      return out;
    }
    return [];
  },

  async liveEvent(ctx, mapId, eventId) {
    const out = { pageIndex: null, x: null, y: null, erased: null, direction: null };
    const ml = await loadMapLive(ctx);
    if (ml) {
      const idx = conditionsLib.mapLiveIndex(ml);
      const ev = idx.events.get(eventId);
      if (ev) {
        if (ev.pageIndex !== null && ev.pageIndex !== undefined) out.pageIndex = ev.pageIndex;
        if (ev.x !== null && ev.x !== undefined) out.x = ev.x;
        if (ev.y !== null && ev.y !== undefined) out.y = ev.y;
        if (ev.erased !== undefined && ev.erased !== null) out.erased = !!ev.erased;
        if (ev.direction !== undefined && ev.direction !== null) out.direction = ev.direction;
      }
    }
    const snapEv = snapArr(ctx, 'mapEvents').find(e => e && posInt(e.id) === posInt(eventId));
    if (snapEv) {
      if (out.x === null && snapEv.x !== undefined) out.x = numOrNull(snapEv.x);
      if (out.y === null && snapEv.y !== undefined) out.y = numOrNull(snapEv.y);
    }
    return out;
  }
};

function finishList(type, raw, q, limit) {
  let filtered = raw;
  if (q) {
    filtered = raw.filter(it =>
      String(it.name || '').toLowerCase().indexOf(q) >= 0 ||
      String(it.originalName || '').toLowerCase().indexOf(q) >= 0 ||
      String(it.id) === q ||
      String(it.subtitle || '').toLowerCase().indexOf(q) >= 0);
  }
  const total = filtered.length;
  const items = filtered.slice(0, limit);
  return { ok: true, type: type, total: total, items: items, truncated: total > items.length };
}

function stateIdsOfSkill(d) {
  const out = [];
  if (!isObj(d)) return out;
  for (const key of ['plus_state_set', 'plusStateSet']) {
    const a = d[key];
    if (Array.isArray(a)) for (const x of a) { const id = posInt(x); if (id && out.indexOf(id) < 0) out.push(id); }
  }
  for (const e of arr(d.effects)) {
    if (e && Number(e.code) === 21 && posInt(e.data_id !== undefined ? e.data_id : e.dataId)) {
      const id = posInt(e.data_id !== undefined ? e.data_id : e.dataId);
      if (out.indexOf(id) < 0) out.push(id);
    }
  }
  return out;
}

// Shallow-сущности RGSS (навык/состояние/предмет/класс/общее событие/
// переключатель/переменная) — по каталогу и снимку, без выдумок.
async function shallowEntity(ctx, cat, snap, names, type, id) {
  const terms = (cat && isObj(cat.system)) ? {
    skillTypes: Array.isArray(cat.system.skillTypes) ? cat.system.skillTypes : null
  } : null;
  const stypeNm = (sid) => {
    const n = Number(sid);
    if (terms && Array.isArray(terms.skillTypes) && terms.skillTypes[n]) return String(terms.skillTypes[n]);
    return '';
  };
  if (type === 'switch' || type === 'variable') {
    if (!id) return null;
    const list = type === 'switch' ? (cat && cat.switches) : (cat && cat.variables);
    const sn = type === 'switch'
      ? snapArr(ctx, 'switches').find(x => x && posInt(x.id) === id)
      : snapArr(ctx, 'variables').find(x => x && posInt(x.id) === id);
    const orig = names[type === 'switch' ? 'switchName' : 'variableName'](id) ||
      (sn && sn.name ? String(sn.name) : '') ||
      ((type === 'switch' ? 'Переключатель #' : 'Переменная #') + id);
    if (!sn && !nameFromList(list, id) && nameFromList(list, id) === '') {
      if (!sn && !(Array.isArray(list) && list.length)) {
        // нет ни каталога, ни снимка — не выдумываем
        return null;
      }
    }
    const nm = entityLib.locName(ctx, orig, orig, '');
    const parameters = [];
    const currentState = {};
    if (sn) {
      parameters.push(entityLib.param('value', 'Значение', sn.v === undefined ? null : sn.v));
      currentState.value = sn.v === undefined ? null : sn.v;
    }
    return entityLib.makeEntity({
      id: id, type: type, engine: 'rgss',
      originalName: nm.originalName, localizedName: nm.localizedName, description: '',
      icon: null, image: null, parameters: parameters, children: {},
      conditions: [], unlockRequirements: [], currentState: currentState,
      availableActions: [type === 'switch'
        ? { act: 'switch.set', label: 'Установить переключатель', argsTemplate: { id: id, v: true }, supported: true }
        : { act: 'var.set', label: 'Установить переменную', argsTemplate: { id: id, v: 0 }, supported: true }],
      source: {
        static: nameFromList(list, id) ? 'game' : '', live: sn ? 'game' : '', calculated: false,
        fields: {
          name: nameFromList(list, id) || (sn && sn.name) ? 'game' : 'unknown',
          currentState: sn ? 'game' : 'unknown',
          originalData: nameFromList(list, id) ? 'game' : 'unknown'
        }
      },
      originalData: entityLib.pickOriginal({ id: id, name: orig }, ['id', 'name'], []),
      supported: true, warnings: []
    });
  }
  if (type === 'skill') {
    const d = cat ? findIn(cat.skills, id) : null;
    if (!d) return null;
    const nm = entityLib.locName(ctx, d.name, 'Навык #' + id, d.description || '');
    const parameters = [];
    const keys = ['mpCost', 'mp_cost', 'sp_cost', 'tpCost', 'tp_cost', 'stypeId', 'stype_id', 'scope', 'occasion', 'hitType', 'hit_type', 'successRate', 'success_rate', 'repeats', 'speed', 'tpGain', 'tp_gain'];
    for (const k of keys) if (d[k] !== undefined) parameters.push(entityLib.param(k, k, d[k], 'basic'));
    const children = {};
    if (Array.isArray(d.effects) && d.effects.length) {
      children.effects = d.effects.filter(isObj).map(e => ({
        code: e.code, dataId: e.dataId !== undefined ? e.dataId : e.data_id,
        value1: e.value1, value2: e.value2, text: entityLib.effectText(e.code, e.dataId !== undefined ? e.dataId : e.data_id)
      }));
    }
    const trSkill = rgssTraitRows(d, 'skill', d.name);
    if (trSkill.length) children.traits = trSkill;
    const immSkill = rgssImmunities(d, cat, 'skill', id, d.name);
    if (immSkill.length) children.immunities = immSkill;
    const learners = [];
    if (cat) {
      for (const c of cat.classes) {
        if (!isObj(c)) continue;
        for (const l of learningsOfClass(c)) {
          if (l.skillId !== id) continue;
          const cn = entityLib.locName(ctx, c.name, 'Класс #' + c.id);
          learners.push(entityLib.childSummary('class', posInt(c.id), Object.assign({}, cn, {
            classId: posInt(c.id), level: l.level, via: 'learning', subtitle: 'уровень ' + l.level
          })));
        }
      }
    }
    if (learners.length) children.learners = learners;
    const conditions = [];
    let n = 0;
    const seen = new Set();
    if (cat) {
      for (const c of cat.classes) {
        if (!isObj(c)) continue;
        for (const l of learningsOfClass(c)) {
          if (l.skillId !== id) continue;
          const key = posInt(c.id) + ':' + l.level;
          if (seen.has(key)) continue;
          seen.add(key);
          n++;
          const cn = str(c.name) || ('Класс #' + c.id);
          const nmc = 'Класс «' + cn + '»: уровень ≥ ' + l.level;
          conditions.push(conditionsLib.makeCondition({
            id: 'c' + n, type: 'level', idRef: posInt(c.id), name: nmc, originalName: nmc, localizedName: null,
            current: null, required: { min: l.level, classId: posInt(c.id) }, operator: 'gte', met: null,
            activatable: false, action: null, reason: 'not_activatable', source: 'calculated',
            raw: { classId: posInt(c.id), level: l.level, skillId: id }
          }));
        }
      }
    }
    const learnedBy = [];
    for (const a of snapArr(ctx, 'actors')) {
      if (!a || !Array.isArray(a.skills)) continue;
      const aid = posInt(a.id);
      if (!aid) continue;
      if (a.skills.some(x => refMatchesIdOrName(x, id, cat, 'skills'))) learnedBy.push(aid);
    }
    return entityLib.makeEntity({
      id: id, type: 'skill', engine: 'rgss',
      originalName: nm.originalName, localizedName: nm.localizedName, description: nm.description,
      icon: (isFinite(Number(d.iconIndex)) && Number(d.iconIndex) > 0) ? entityLib.iconOf(d.iconIndex) : null,
      image: null, parameters: parameters, children: children,
      conditions: conditions, unlockRequirements: conditions,
      currentState: { learnedBy: learnedBy },
      availableActions: [
        { act: 'skill.learn', label: 'Изучить навык у персонажа', argsTemplate: { id: 0, skillId: id }, supported: true },
        { act: 'skill.forget', label: 'Забыть навык у персонажа', argsTemplate: { id: 0, skillId: id }, supported: true }
      ],
      source: {
        static: 'game', live: '', calculated: conditions.length > 0,
        fields: {
          name: 'game', description: 'game', parameters: 'game', children: 'game',
          conditions: 'calculated', currentState: 'game', originalData: 'game'
        }
      },
      originalData: entityLib.pickOriginal(d, RGSS_SKILL_SCALARS, [], {
        effectCount: arr(d.effects).length,
        traitCount: rgssTraits(d).length
      }),
      supported: true, warnings: []
    });
  }
  if (type === 'state') {
    const d = cat ? findIn(cat.states, id) : null;
    if (!d) return null;
    const nm = entityLib.locName(ctx, d.name, 'Состояние #' + id, d.description || '');
    const parameters = [];
    const keys = ['restriction', 'priority', 'minTurns', 'min_turns', 'maxTurns', 'max_turns', 'autoRemovalTiming', 'auto_removal_timing', 'removeAtBattleEnd', 'remove_by_damage', 'chanceByDamage', 'removeByWalking', 'stepsToRemove', 'motion'];
    for (const k of keys) if (d[k] !== undefined) parameters.push(entityLib.param(k, k, d[k], 'basic'));
    const children = {};
    const stateTraits = rgssTraitRows(d, 'state', d.name);
    if (stateTraits.length) children.traits = stateTraits;
    const immState = rgssImmunities(d, cat, 'state', id, d.name);
    if (immState.length) children.immunities = immState;
    const activeOn = [];
    for (const a of snapArr(ctx, 'actors')) {
      if (!a || !Array.isArray(a.states)) continue;
      const aid = posInt(a.id);
      if (!aid) continue;
      if (a.states.some(s => refMatchesIdOrName(s, id, cat, 'states'))) activeOn.push({ actorId: aid });
    }
    return entityLib.makeEntity({
      id: id, type: 'state', engine: 'rgss',
      originalName: nm.originalName, localizedName: nm.localizedName, description: nm.description,
      icon: (isFinite(Number(d.iconIndex)) && Number(d.iconIndex) > 0) ? entityLib.iconOf(d.iconIndex) : null,
      image: null, parameters: parameters, children: children,
      conditions: [], unlockRequirements: [],
      currentState: { activeOn: activeOn },
      availableActions: [
        { act: 'state.add', label: 'Наложить состояние на персонажа', argsTemplate: { id: 0, stateId: id }, supported: true },
        { act: 'state.remove', label: 'Снять состояние с персонажа', argsTemplate: { id: 0, stateId: id }, supported: true }
      ],
      source: {
        static: 'game', live: snapArr(ctx, 'actors').length ? 'game' : '', calculated: false,
        fields: {
          name: 'game', description: 'game', parameters: 'game', children: 'game',
          currentState: snapArr(ctx, 'actors').length ? 'game' : 'unknown', originalData: 'game'
        }
      },
      originalData: entityLib.pickOriginal(d, RGSS_STATE_SCALARS, [], {
        traitCount: rgssTraits(d).length
      }),
      supported: true, warnings: []
    });
  }
  if (type === 'item' || type === 'weapon' || type === 'armor') {
    const key = type === 'weapon' ? 'weapons' : (type === 'armor' ? 'armors' : 'items');
    const d = cat ? findIn(cat[key], id) : null;
    if (!d) return null;
    const nm = entityLib.locName(ctx, d.name, type + ' #' + id, d.description || '');
    const parameters = [];
    for (const k of ['price', 'scope', 'occasion', 'hitType', 'hit_type', 'successRate', 'success_rate', 'repeats', 'speed', 'tpGain', 'etype_id', 'atype_id', 'wtype_id', 'kind']) {
      if (d[k] !== undefined) parameters.push(entityLib.param(k, k, d[k], 'basic'));
    }
    const sn = snapArr(ctx, key).find(x => x && posInt(x.id) === id);
    const currentState = {};
    if (sn) {
      const cnt = Math.max(0, Math.floor(Number(sn.count) || 0));
      parameters.push(entityLib.param('count', 'Количество', cnt, 'basic'));
      currentState.count = cnt;
    }
    const children = {};
    if (Array.isArray(d.effects) && d.effects.length) {
      children.effects = d.effects.filter(isObj).map(e => ({
        code: e.code, dataId: e.dataId !== undefined ? e.dataId : e.data_id,
        value1: e.value1, value2: e.value2, text: entityLib.effectText(e.code, e.dataId !== undefined ? e.dataId : e.data_id)
      }));
    }
    const trItem = rgssTraitRows(d, type, d.name);
    if (trItem.length) children.traits = trItem;
    const immItem = rgssImmunities(d, cat, type, id, d.name);
    if (immItem.length) children.immunities = immItem;
    return entityLib.makeEntity({
      id: id, type: type, engine: 'rgss',
      originalName: nm.originalName, localizedName: nm.localizedName, description: nm.description,
      icon: (isFinite(Number(d.iconIndex)) && Number(d.iconIndex) > 0) ? entityLib.iconOf(d.iconIndex) : null,
      image: null, parameters: parameters, children: children,
      conditions: [], unlockRequirements: [],
      currentState: currentState,
      availableActions: [{ act: 'item.set', label: 'Установить количество', argsTemplate: { kind: type, id: id, n: 1 }, supported: true }],
      source: {
        static: 'game', live: sn ? 'game' : '', calculated: false,
        fields: {
          name: 'game', description: 'game', parameters: 'game', children: 'game',
          currentState: sn ? 'game' : 'unknown', originalData: 'game'
        }
      },
      originalData: entityLib.pickOriginal(d, RGSS_ITEM_SCALARS, [], {
        effectCount: arr(d.effects).length,
        traitCount: rgssTraits(d).length
      }),
      supported: true, warnings: []
    });
  }
  if (type === 'class') {
    const d = cat ? findIn(cat.classes, id) : null;
    if (!d) return null;
    const nm = entityLib.locName(ctx, d.name, 'Класс #' + id, '');
    const children = {};
    const learnings = [];
    for (const l of learningsOfClass(d)) {
      const sk = cat ? findIn(cat.skills, l.skillId) : null;
      const snm = entityLib.locName(ctx, sk ? sk.name : '', 'Навык #' + l.skillId);
      learnings.push({
        level: l.level, skillId: l.skillId, note: l.note,
        skill: entityLib.childSummary('skill', l.skillId, Object.assign({}, snm, {
          icon: sk && isFinite(Number(sk.iconIndex)) && Number(sk.iconIndex) > 0 ? entityLib.iconOf(sk.iconIndex) : null,
          subtitle: sk ? ('MP ' + str(sk.mp_cost !== undefined ? sk.mp_cost : sk.mpCost)) : ''
        }))
      });
    }
    if (learnings.length) children.learnings = learnings;
    const trClass = rgssTraitRows(d, 'class', d.name);
    if (trClass.length) children.traits = trClass;
    const immClass = rgssImmunities(d, cat, 'class', id, d.name);
    if (immClass.length) children.immunities = immClass;
    return entityLib.makeEntity({
      id: id, type: 'class', engine: 'rgss',
      originalName: nm.originalName, localizedName: nm.localizedName, description: '',
      icon: null, image: null, parameters: [], children: children,
      conditions: [], unlockRequirements: [], currentState: {},
      availableActions: [],
      source: {
        static: 'game', live: '', calculated: false,
        fields: { name: 'game', children: 'game', originalData: 'game' }
      },
      originalData: entityLib.pickOriginal(d, RGSS_CLASS_SCALARS, ['expParams'], {
        learningCount: arr(d.learnings).length,
        traitCount: rgssTraits(d).length
      }),
      supported: true, warnings: []
    });
  }
  if (type === 'common_event') {
    const d = cat ? findIn(cat.commonEvents, id) : null;
    const snapCe = snapArr(ctx, 'commonEvents').find(x => x && posInt(x.id) === id);
    if (!d && !snapCe) return null;
    const base = d || snapCe;
    const nm = entityLib.locName(ctx, base.name, 'Общее событие #' + id, '');
    const trigger = Number(base.trigger) || 0;
    const switchId = posInt(base.switchId !== undefined ? base.switchId : base.switch_id);
    const parameters = [entityLib.param('trigger', 'Триггер', trigger), entityLib.param('commandCount', 'Команд', arr(base.list || base.commands).length)];
    if (switchId) parameters.push(entityLib.param('switchId', 'Переключатель запуска', switchId));
    const list = arr(base.list || base.commands);
    const commands = list.slice(0, 500).map(c => previewLib.decodeCommand(normalizeCommand(c), { engine: 'rgss' }));
    const children = { commands: commands };
    if (list.length > 500) children.commandsTruncated = true;
    // 0.90-фикс (P2-24): условия запуска общего события (как в MV).
    const conditions = [];
    if (trigger !== 0 && switchId) {
      const live = liveOf(ctx, {});
      const nmSw = conditionsLib.named({ label: ctx && ctx.label }, names.switchName(switchId), 'Переключатель #' + switchId);
      const c = conditionsLib.makeCondition(Object.assign({
        id: 'c1', type: 'switch', idRef: switchId, operator: 'on', required: { value: true },
        activatable: true, action: { act: 'switch.set', args: { id: switchId, v: true } },
        reason: '', source: 'game', raw: { commonEventId: id, trigger: trigger, switchId: switchId }
      }, nmSw));
      const ev = conditionsLib.evalCondition(c, live);
      c.current = ev.current; c.met = ev.met;
      conditions.push(c);
    }
    return entityLib.makeEntity({
      id: id, type: 'common_event', engine: 'rgss',
      originalName: nm.originalName, localizedName: nm.localizedName, description: '',
      icon: null, image: null, parameters: parameters, children: children,
      conditions: conditions, unlockRequirements: conditions, currentState: {},
      availableActions: [{ act: 'common.run', label: 'Запустить общее событие', argsTemplate: { id: id }, supported: true }],
      source: {
        static: d ? 'game' : '', live: snapCe ? 'game' : '', calculated: false,
        fields: {
          name: 'game', parameters: 'game', children: 'game',
          conditions: conditions.length ? 'calculated' : 'unknown',
          currentState: 'game', originalData: (d || snapCe) ? 'game' : 'unknown'
        }
      },
      originalData: entityLib.pickOriginal(base, RGSS_CE_SCALARS, [], {
        commandCount: list.length
      }),
      supported: true, warnings: []
    });
  }
  return null;
}

module.exports = rgssAdapter;
module.exports.normalizePages = normalizePages;
module.exports.normalizeMapRes = normalizeMapRes;
