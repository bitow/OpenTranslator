'use strict';
// ============================================================
// OpenTranslator 0.87 — фасад инспектора игровых объектов (§2.1).
//
// createInspector(deps) — асинхронные методы для HTTP-маршрутов
// /api/inspector/*. Никакие методы не бросают наружу: при ошибке
// возвращают {ok:false, error, status?}. Все ID валидируются
// (положительные целые; для переменных Ren'Py — имя store).
// Предпросмотр/check/activatePlan ничего не меняют в игре; activate и
// runEvent применяют только декларативные act-действия из белого списка
// движка (через deps.applyActs), со снимком (deps.saveSnapshot) и
// перепроверкой по свежему снимку.
// ============================================================
const path = require('path');
const crypto = require('crypto');
const conditionsLib = require('./conditions');
const adapters = require('./adapters');
const { MvData } = require('./mvdata');
const graphLib = require('./graph');
const whyLib = require('./why');

const TYPES = ['actor', 'skill', 'state', 'item', 'weapon', 'armor', 'map', 'class', 'common_event', 'switch', 'variable'];
const TARGET_TYPES = TYPES.concat(['event']);
const RENPY_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function posInt(v) {
  if (v === undefined || v === null || v === '' || typeof v === 'boolean') return 0;
  const n = Number(v);
  return (Number.isInteger(n) && n > 0) ? n : 0;
}
function msgOf(e) { return String(e && e.message ? e.message : e); }
function invalid(error) { return { ok: false, status: 'invalid_input', error: String(error) }; }
function fail(e) { return { ok: false, error: msgOf(e), status: 'error' }; }
function isRenpyName(v) {
  const s = String(v || '');
  return RENPY_NAME_RE.test(s) && s.indexOf('__') !== 0;
}
function emptyCaps(notes) {
  return {
    canInspect: false, canPreview: false, canSimulate: false,
    canActivateCondition: false, canEdit: false, canRestore: false,
    supportedConditionTypes: [],
    notes: Array.isArray(notes) ? notes.slice() : []
  };
}
function appendWarning(list, text) {
  const arr = Array.isArray(list) ? list.slice() : [];
  const s = String(text || '');
  if (s && arr.indexOf(s) < 0) arr.push(s);
  return arr;
}
function cloneArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  try { return JSON.parse(JSON.stringify(args)); } catch (e) { return Object.assign({}, args); }
}
function normIds(v) {
  const arr = Array.isArray(v) ? v : (v === undefined || v === null ? [] : [v]);
  const out = [];
  for (const x of arr.slice(0, 50)) {
    const s = (typeof x === 'string' || typeof x === 'number') ? String(x).trim().slice(0, 64) : '';
    if (s && out.indexOf(s) < 0) out.push(s);
  }
  return out;
}
function targetKey(t) {
  if (!t) return '';
  if (t.type === 'event') return 'event:' + t.mapId + ':' + t.eventId;
  return String(t.type) + ':' + String(t.id);
}
function targetLabel(t) {
  if (!t) return '';
  if (t.type === 'event') return 'событие #' + t.eventId + ' (карта #' + t.mapId + ')';
  if (t.type === 'map') return 'карта #' + t.id;
  return String(t.type) + ' #' + String(t.id);
}

// ------------------------------------------------------------
// Декларативный план активации условий.
// ------------------------------------------------------------
function targetValueOf(cond, act, args) {
  const a = args || {};
  if (a.v !== undefined) return a.v;
  if (a.n !== undefined) return a.n;
  if (a.level !== undefined) return a.level;
  if (a.inTeam !== undefined) return a.inTeam;
  if (act === 'skill.learn') return true;
  if (act === 'skill.forget') return false;
  if (act === 'state.add') return true;
  if (act === 'state.remove') return false;
  if (act === 'actor.recover') return true;
  return null;
}
function actionLabel(cond, act, args) {
  const a = args || {};
  const nm = (cond && cond.name) ? cond.name : ('#' + (cond && cond.idRef !== null && cond.idRef !== undefined ? cond.idRef : ''));
  if (act === 'switch.set') return nm + ': ' + (a.v ? 'ВКЛ' : 'ВЫКЛ');
  if (act === 'var.set') return nm + ' = ' + String(a.v);
  if (act === 'map.eventSelfSwitch') return nm + ': самопереключатель ' + String(a.ch || 'A') + ' → ' + (a.v ? 'ВКЛ' : 'ВЫКЛ');
  if (act === 'item.set') return nm + ': количество ' + String(a.n);
  if (act === 'actor.party') return nm + ': ' + (a.inTeam ? 'добавить в отряд' : 'убрать из отряда');
  if (act === 'actor.set') return nm + ' → уровень ' + String(a.v !== undefined ? a.v : (a.level !== undefined ? a.level : ''));
  if (act === 'skill.learn') return nm + ': изучить навык #' + String(a.skillId);
  if (act === 'skill.forget') return nm + ': забыть навык #' + String(a.skillId);
  if (act === 'state.add') return nm + ': наложить состояние #' + String(a.stateId);
  if (act === 'state.remove') return nm + ': снять состояние #' + String(a.stateId);
  if (act === 'actor.recover') return nm + ': восстановить персонажа';
  if (act === 'gold.set') return nm + ': золото ' + String(a.v);
  return nm + ': ' + String(act);
}
// Последствия действия для плана активации (§4.2): честные строки без
// выдуманных зависимостей — что именно изменится в состоянии игры.
function consequencesFor(cond, act, args, from, to, label) {
  const a = args || {};
  const valStr = (v) => (v === null || v === undefined) ? '—' : (typeof v === 'boolean' ? (v ? 'ВКЛ' : 'ВЫКЛ') : String(v));
  const out = [];
  const nm = (cond && cond.name) ? String(cond.name) : ('#' + (cond && cond.idRef !== null && cond.idRef !== undefined ? cond.idRef : ''));
  switch (act) {
    case 'switch.set':
      out.push('Переключатель «' + nm + '»: ' + valStr(from) + ' → ' + valStr(to));
      out.push('Условия страниц и команды, читающие переключатель #' + String(a.id) + ', увидят новое значение');
      break;
    case 'var.set':
      out.push('Переменная «' + nm + '»: ' + valStr(from) + ' → ' + valStr(to));
      out.push('Условия и команды, читающие переменную #' + String(a.id) + ', увидят новое значение');
      break;
    case 'map.eventSelfSwitch':
      out.push('Самопереключатель ' + String(a.ch || 'A') + ' события #' + String(a.id) + ': ' + valStr(from) + ' → ' + valStr(to));
      out.push('Страницы события, зависящие от самопереключателя, могут сменить активную');
      break;
    case 'item.set':
      out.push('Количество «' + nm + '»: ' + valStr(from) + ' → ' + valStr(to));
      out.push('Запас предмета #' + String(a.id) + ' в инвентаре изменится');
      break;
    case 'actor.party':
      out.push('Персонаж «' + nm + '»: ' + (a.inTeam ? 'добавить в отряд' : 'убрать из отряда'));
      out.push('Страницы событий с условием «персонаж в отряде» могут сменить активную');
      break;
    case 'actor.set':
      out.push('Персонаж «' + nm + '»: уровень ' + valStr(from) + ' → ' + valStr(to));
      if (a.field === 'level') out.push('Условия уровня персонажа и изучение навыков пересчитаются по новому уровню');
      break;
    case 'gold.set':
      out.push('Золото: ' + valStr(from) + ' → ' + valStr(to));
      break;
    default:
      out.push(label ? String(label) : ('Действие ' + String(act)));
      break;
  }
  return out.filter(Boolean);
}
function buildPlan(fresh, ids) {
  const map = new Map();
  for (const c of (Array.isArray(fresh) ? fresh : [])) {
    if (c && c.id !== undefined && c.id !== null) map.set(String(c.id), c);
  }
  const plan = [];
  const skipped = [];
  for (const cid of ids) {
    const c = map.get(cid);
    if (!c) { skipped.push({ conditionId: cid, reason: 'not_found' }); continue; }
    if (!c.activatable || !c.action || !c.action.act) {
      skipped.push({ conditionId: cid, reason: c.reason || 'not_activatable' });
      continue;
    }
    const act = String(c.action.act);
    const args = cloneArgs(c.action.args);
    const from = (c.current === undefined) ? null : c.current;
    const to = targetValueOf(c, act, args);
    const label = actionLabel(c, act, args);
    plan.push({
      conditionId: cid,
      act: act,
      args: args,
      from: from,
      to: to,
      label: label,
      consequences: consequencesFor(c, act, args, from, to, label)
    });
  }
  return { plan: plan, skipped: skipped };
}

// Каноническая сериализация (сортировка ключей) для sha256 плана.
function stableValue(v) {
  if (Array.isArray(v)) return v.map(stableValue);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = stableValue(v[k]);
    return out;
  }
  return v;
}
function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}
function targetSig(t) {
  const x = t || {};
  if (x.type === 'event') return 'event:' + posInt(x.mapId) + ':' + (posInt(x.eventId) || posInt(x.id));
  return String(x.type || '') + ':' + String(x.id === undefined || x.id === null ? '' : x.id);
}
// Хеш плана: sha256(exe + цель + состав условий + действия с from/to).
function planDigest(exe, target, ids, plan, skipped) {
  const body = {
    exe: String(exe || ''),
    target: targetSig(target),
    ids: Array.isArray(ids) ? ids.slice() : [],
    plan: (Array.isArray(plan) ? plan : []).map(p => ({
      conditionId: p.conditionId, act: p.act, args: p.args,
      from: p.from, to: p.to, label: p.label
    })),
    skipped: Array.isArray(skipped) ? skipped : []
  };
  return sha256Hex(JSON.stringify(stableValue(body)));
}

// ------------------------------------------------------------
// createInspector(deps)
// ------------------------------------------------------------
function createInspector(deps) {
  const D = (deps && typeof deps === 'object') ? deps : {};
  const mvCache = new Map();   // gameDir.lower -> MvData (внутри — свой кэш файлов)
  // 0.90: одноразовые планы активации (planId = sha256(exe+цель+план), TTL 60 с).
  const planStore = new Map();
  const PLAN_TTL_MS = (Number.isFinite(Number(D.planTtlMs)) && Number(D.planTtlMs) > 0) ? Number(D.planTtlMs) : 60000;
  const PLAN_STORE_MAX = 200;
  function nowMs() {
    try { return (typeof D.now === 'function') ? Number(D.now()) : Date.now(); } catch (e) { return Date.now(); }
  }
  function prunePlans() {
    const t = nowMs();
    for (const [id, rec] of Array.from(planStore.entries())) {
      if (!rec || rec.expiresAt <= t) planStore.delete(id);
    }
    while (planStore.size >= PLAN_STORE_MAX) {
      const first = planStore.keys().next();
      if (first.done) break;
      planStore.delete(first.value);
    }
  }
  function issuePlan(exe, target, ids, plan, skipped) {
    prunePlans();
    const hash = planDigest(exe, target, ids, plan, skipped);
    const expiresAt = nowMs() + PLAN_TTL_MS;
    planStore.set(hash, {
      planId: hash, exe: String(exe || ''), target: targetSig(target),
      ids: Array.isArray(ids) ? ids.slice() : [],
      plan: plan.map(p => ({
        conditionId: p.conditionId, act: p.act, args: cloneArgs(p.args),
        from: p.from, to: p.to, label: p.label
      })),
      skipped: skipped.map(s => ({ conditionId: s.conditionId, reason: s.reason })),
      createdAt: nowMs(), expiresAt: expiresAt
    });
    return { planId: hash, expiresAt: expiresAt };
  }
  function stalePlan(error) {
    return { ok: false, status: 'stale_plan', error: String(error || 'план устарел: состояние игры изменилось') };
  }
  // Без живого снимка: для неподключённой игры сохраняем прежний status
  // game_not_connected (совместимость 0.87), иначе — no_live_state (§4.2).
  function noLiveResult(ctx, plan, skipped, extra) {
    const reason = String((ctx && ctx.snapError) || 'живой снимок недоступен');
    const conn = /таймаут|timeout|не подключ|хук|game_not_connected|не отвечает/i.test(reason);
    const out = {
      ok: false,
      status: conn ? 'game_not_connected' : 'no_live_state',
      error: (conn ? 'игра не подключена: ' : 'нет живого состояния игры: ') + reason,
      plan: plan || [],
      skipped: skipped || []
    };
    if (extra && typeof extra === 'object') {
      for (const k of Object.keys(extra)) out[k] = extra[k];
    }
    return out;
  }
  function snapshotAvailability(ctx) {
    if (ctx && ctx.snap) return { available: true, reason: '' };
    return { available: false, reason: String((ctx && ctx.snapError) || 'живой снимок недоступен') };
  }

  function engineOf(exe) {
    try {
      let e = String(D.engineOf ? D.engineOf(exe) : '').trim().toLowerCase();
      if (e === 'rpgmv' || e === 'js' || e === 'nwjs') e = (e === 'nwjs' ? 'nw' : 'mv');
      return e;
    } catch (e) { return ''; }
  }
  function getMvData(gameDir) {
    const key = String(gameDir || '').toLowerCase();
    let d = mvCache.get(key);
    if (!d) {
      d = new MvData(gameDir);
      if (mvCache.size >= 20) mvCache.clear();
      mvCache.set(key, d);
    }
    return d;
  }
  function labelFor(exe, name) {
    if (typeof D.varlocLabel !== 'function') return null;
    try {
      const l = D.varlocLabel(exe, String(name === undefined || name === null ? '' : name));
      return (l !== null && l !== undefined && String(l) !== '') ? String(l) : null;
    } catch (e) { return null; }
  }

  // Контекст адаптера (§2.2) + свежий живой снимок.
  async function mkCtx(exe) {
    const engine = engineOf(exe);
    const adapter = adapters.get(engine);
    let snap = null;
    let snapError = '';
    if (engine === 'renpy') {
      try {
        const rs = (typeof D.renpySnapshot === 'function') ? D.renpySnapshot(exe) : null;
        if (rs && rs.ok !== false) snap = rs;
        else snapError = (rs && rs.error) || "снимок Ren'Py недоступен";
      } catch (e) { snapError = msgOf(e); }
    } else if (adapter && engine !== 'nw') {
      if (typeof D.snapshotFor === 'function') {
        try {
          const r = await D.snapshotFor(exe);
          if (r && r.ok && r.snapshot && typeof r.snapshot === 'object') snap = r.snapshot;
          else snapError = String((r && r.error) || 'живой снимок недоступен');
        } catch (e) { snapError = msgOf(e); }
      } else {
        snapError = 'snapshotFor не настроен';
      }
    }
    let record = null;
    try { record = D.libraryGet ? D.libraryGet(exe) : null; } catch (e) { record = null; }
    const gameDir = exe ? path.dirname(String(exe)) : '';
    const statics = ((engine === 'mv' || engine === 'mz') && gameDir) ? getMvData(gameDir) : null;
    const ctx = {
      exe: exe, engine: engine, gameDir: gameDir,
      record: record,
      snap: snap,
      snapError: snapError,
      eval: async (code, ms) => {
        if (!code || typeof code !== 'string') return { ok: false, error: 'нет кода инспекции', status: 'unsupported' };
        if (typeof D.evalCode !== 'function') return { ok: false, error: 'evalCode не настроен', status: 'unsupported' };
        try {
          const r = await D.evalCode(exe, code, ms || 8000);
          return (r && typeof r === 'object') ? r : { ok: false, error: 'нет ответа игры', status: 'error' };
        } catch (e) { return { ok: false, error: msgOf(e), status: 'error' }; }
      },
      statics: statics,
      label: (name) => labelFor(exe, name),
      deps: D
    };
    return { ctx: ctx, adapter: adapter, engine: engine, snapError: snapError };
  }

  function normTarget(t, engine) {
    const x = (t && typeof t === 'object') ? t : {};
    const type = String(x.type || '');
    if (TARGET_TYPES.indexOf(type) < 0) return { error: 'неизвестный type: ' + (type || '(пусто)') };
    let id = posInt(x.id);
    let mapId = posInt(x.mapId);
    let eventId = posInt(x.eventId);
    if (type === 'event') {
      mapId = posInt(x.mapId);
      eventId = posInt(x.eventId) || posInt(x.id);
      if (!mapId || !eventId) return { error: 'нужен mapId и eventId (положительные целые)' };
      id = eventId;
    } else if (type === 'map') {
      id = posInt(x.id) || posInt(x.mapId);
      if (!id) return { error: 'нужен положительный id карты' };
    } else if (engine === 'renpy' && type === 'variable') {
      const nm = String(x.id === undefined || x.id === null ? '' : x.id);
      if (!isRenpyName(nm)) return { error: 'недопустимое имя переменной Ren\'Py' };
      id = nm;
    } else if (!id) {
      return { error: 'нужен положительный целый id' };
    }
    return { target: { type: type, id: id, mapId: mapId, eventId: eventId, page: posInt(x.page) } };
  }

  async function freshConditions(ctx, adapter, target) {
    if (!adapter || typeof adapter.conditionsFor !== 'function') {
      return { unsupported: true, error: 'условия не поддерживаются движком' };
    }
    try {
      const r = await adapter.conditionsFor(ctx, target);
      if (r && r.ok === false) return { error: String(r.error || 'условия недоступны'), status: r.status };
      return { conditions: Array.isArray(r) ? r : [] };
    } catch (e) {
      return { error: msgOf(e), status: 'error' };
    }
  }
  function pickConditions(fresh, conditions) {
    const arr = Array.isArray(fresh) ? fresh : [];
    if (conditions === undefined || conditions === null) return arr;
    const src = Array.isArray(conditions) ? conditions : [conditions];
    const ids = [];
    for (const c of src) {
      if (typeof c === 'string' && c) ids.push(c);
      else if (c && typeof c === 'object' && c.id !== undefined && c.id !== null) ids.push(String(c.id));
    }
    if (!ids.length) return [];
    const set = new Set(ids);
    return arr.filter(c => c && set.has(String(c.id)));
  }
  function addHistory(exe, entry) {
    if (typeof D.addHistory !== 'function') return;
    try { D.addHistory(exe, entry); } catch (e) { /* история — не критично */ }
  }
  function saveSnapSafe(exe, name, snap, opts) {
    if (typeof D.saveSnapshot !== 'function') return null;
    const state = (typeof D.snapshotState === 'function') ? D.snapshotState(snap) : null;
    const saved = D.saveSnapshot(exe, name, state, opts);
    if (!saved || typeof saved !== 'object') return null;
    return { id: String(saved.id || ''), name: String(saved.name || '') };
  }

  // ============================================================
  // Публичные методы фасада.
  // ============================================================
  async function caps(exe) {
    try {
      if (!exe) return invalid('нужен gameExe');
      const engine = engineOf(exe);
      const adapter = adapters.get(engine);
      if (!adapter) {
        return {
          ok: true, engine: engine, adapter: '',
          capabilities: emptyCaps(['движок игры не определён или не поддерживается инспектором'])
        };
      }
      const c = adapter.capabilities || {};
      return {
        ok: true,
        engine: engine,
        adapter: adapter.engine,
        capabilities: {
          canInspect: !!c.canInspect,
          canPreview: !!c.canPreview,
          canSimulate: !!c.canSimulate,
          canActivateCondition: !!c.canActivateCondition,
          canEdit: !!c.canEdit,
          canRestore: !!c.canRestore,
          supportedConditionTypes: Array.isArray(c.supportedConditionTypes) ? c.supportedConditionTypes.slice() : [],
          notes: Array.isArray(c.notes) ? c.notes.slice() : []
        }
      };
    } catch (e) { return fail(e); }
  }

  async function list(exe, type, opts) {
    try {
      const t = String(type || '');
      if (TYPES.indexOf(t) < 0) return invalid('неизвестный type: ' + (t || '(пусто)'));
      if (!exe) return invalid('нужен gameExe');
      const { ctx, adapter } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      const o = opts || {};
      const limit = Math.min(500, Math.max(1, posInt(o.limit) || 300));
      const q = String(o.q === undefined || o.q === null ? '' : o.q).trim().slice(0, 120);
      let r;
      try { r = await adapter.list(ctx, t, { q: q, limit: limit }); }
      catch (e) { return fail(e); }
      if (!r || r.ok === false) return r || { ok: false, error: 'ошибка списка' };
      const out = {
        ok: true, type: t,
        total: Number(r.total) || 0,
        items: Array.isArray(r.items) ? r.items : [],
        truncated: !!r.truncated
      };
      if (r.warning) out.warning = String(r.warning);
      return out;
    } catch (e) { return fail(e); }
  }

  async function entity(exe, params) {
    try {
      const p = params || {};
      const type = String(p.type || '');
      if (TARGET_TYPES.indexOf(type) < 0) return invalid('неизвестный type: ' + (type || '(пусто)'));
      if (!exe) return invalid('нужен gameExe');
      const { ctx, adapter, engine, snapError } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      let id = posInt(p.id);
      let mapId = posInt(p.mapId);
      let eventId = posInt(p.eventId);
      if (type === 'event') {
        mapId = posInt(p.mapId);
        eventId = posInt(p.eventId) || posInt(p.id);
        if (!mapId || !eventId) return invalid('нужен mapId и eventId (положительные целые)');
        id = eventId;
      } else if (type === 'map') {
        id = posInt(p.id) || posInt(p.mapId);
        if (!id) return invalid('нужен положительный целый id карты');
      } else if (engine === 'renpy' && type === 'variable') {
        const nm = String(p.id === undefined || p.id === null ? '' : p.id);
        if (!isRenpyName(nm)) return invalid('недопустимое имя переменной Ren\'Py');
        id = nm;
      } else if (!id) {
        return invalid('нужен положительный целый id');
      }
      let ent;
      try { ent = await adapter.entity(ctx, { type: type, id: id, mapId: mapId, eventId: eventId }); }
      catch (e) { return fail(e); }
      if (ent && ent.ok === false) return ent;
      if (!ent) return { ok: false, status: 'not_found', error: targetLabel({ type: type, id: id, mapId: mapId, eventId: eventId }) + ' не найден' };
      if (snapError && adapter.engine !== 'nw' && adapter.engine !== 'renpy') {
        ent.warnings = appendWarning(ent.warnings, 'живой снимок недоступен: ' + snapError);
      }
      const out = { ok: true, entity: ent };
      return out;
    } catch (e) { return fail(e); }
  }

  async function relations(exe, params) {
    try {
      const p = params || {};
      const type = String(p.type || '');
      if (TARGET_TYPES.indexOf(type) < 0) return invalid('неизвестный type: ' + (type || '(пусто)'));
      if (!exe) return invalid('нужен gameExe');
      const hasExt = ['depth', 'direction', 'kinds', 'types', 'certainty', 'q'].some(k => p[k] !== undefined && p[k] !== null && p[k] !== '');
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      let id = posInt(p.id);
      let mapId = posInt(p.mapId);
      let eventId = posInt(p.eventId);
      if (type === 'event') {
        mapId = posInt(p.mapId);
        eventId = posInt(p.eventId) || posInt(p.id);
        if (!mapId || !eventId) return invalid('нужен mapId и eventId (положительные целые)');
        id = eventId;
      } else if (type === 'map') {
        id = posInt(p.id) || posInt(p.mapId);
        if (!id) return invalid('нужен положительный целый id карты');
      } else if (engine === 'renpy' && type === 'variable') {
        const nm = String(p.id === undefined || p.id === null ? '' : p.id);
        if (!isRenpyName(nm)) return invalid('недопустимое имя переменной Ren\'Py');
        id = nm;
      } else if (!id) {
        return invalid('нужен положительный целый id');
      }
      // 0.90: расширенные параметры (depth/kinds/types/direction) — обход
      // графа с фильтрами; без них — прежняя одноуровневая «звезда» (0.87).
      if (hasExt) {
        const parsed = graphLib.parseOpts(p, { depth: 1, direction: 'out' });
        if (parsed.error) return invalid(parsed.error);
        const target = { type: type, id: id, mapId: mapId, eventId: eventId };
        const g = await graphLib.buildGraph({
          ctx: ctx, adapter: adapter, engine: engine, target: target,
          depth: parsed.depth, direction: parsed.direction,
          kinds: parsed.kinds, types: parsed.types, certainty: parsed.certainty,
          q: parsed.q, limit: parsed.limit
        });
        if (!g || g.ok === false) return g || { ok: false, error: 'ошибка связей' };
        const outExt = {
          ok: true, root: String(g.root || ''),
          nodes: Array.isArray(g.nodes) ? g.nodes : [],
          edges: Array.isArray(g.edges) ? g.edges : [],
          depth: g.depth, direction: g.direction,
          truncated: !!g.truncated
        };
        if (g.truncatedAt) outExt.truncatedAt = g.truncatedAt;
        if (g.stats) outExt.stats = g.stats;
        if (Array.isArray(g.warnings) && g.warnings.length) outExt.warnings = g.warnings;
        return outExt;
      }
      let r;
      try { r = await adapter.relations(ctx, { type: type, id: id, mapId: mapId, eventId: eventId }); }
      catch (e) { return fail(e); }
      if (!r || r.ok === false) return r || { ok: false, error: 'ошибка связей' };
      const out = {
        ok: true,
        root: String(r.root || ''),
        nodes: Array.isArray(r.nodes) ? r.nodes : [],
        edges: Array.isArray(r.edges) ? r.edges : []
      };
      if (r.truncated) out.truncated = true;
      return out;
    } catch (e) { return fail(e); }
  }

  // 0.90 (§4.1): граф зависимостей — BFS с visited, depth 0..4,
  // direction out|in|both, фильтры kinds/types/certainty/q, лимиты
  // 400 узлов / 600 рёбер с truncated/truncatedAt.
  async function graph(exe, params) {
    try {
      const p = params || {};
      if (!exe) return invalid('нужен gameExe');
      const mapId0 = posInt(p.mapId);
      const eventId0 = posInt(p.eventId);
      const type = String(p.type || '').trim() || ((mapId0 && eventId0) ? 'event' : '');
      if (TARGET_TYPES.indexOf(type) < 0) return invalid('неизвестный type: ' + (type || '(пусто)'));
      const parsed = graphLib.parseOpts(p, { depth: 1, direction: 'both' });
      if (parsed.error) return invalid(parsed.error);
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      const nt = normTarget({ type: type, id: p.id, mapId: p.mapId, eventId: p.eventId }, engine);
      if (nt.error) return invalid(nt.error);
      const g = await graphLib.buildGraph({
        ctx: ctx, adapter: adapter, engine: engine, target: nt.target,
        depth: parsed.depth, direction: parsed.direction,
        kinds: parsed.kinds, types: parsed.types, certainty: parsed.certainty,
        q: parsed.q, limit: parsed.limit
      });
      return g || { ok: false, error: 'ошибка графа' };
    } catch (e) { return fail(e); }
  }

  // 0.90 (§4.2): «Почему недоступно?» — один eventId или все события карты.
  async function why(exe, params) {
    try {
      const p = params || {};
      if (!exe) return invalid('нужен gameExe');
      const mapId = posInt(p.mapId);
      if (!mapId) return invalid('нужен положительный целый mapId');
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      return await whyLib.why({
        ctx: ctx, adapter: adapter, engine: engine, mapId: mapId,
        eventId: posInt(p.eventId), page: p.page
      });
    } catch (e) { return fail(e); }
  }

  // 0.90 (§4.2): сводка «почему недоступно» по событиям карты.
  async function whyMap(exe, params) {
    try {
      const p = params || {};
      if (!exe) return invalid('нужен gameExe');
      const mapId = posInt(p.mapId);
      if (!mapId) return invalid('нужен положительный целый mapId');
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      return await whyLib.whyMap({
        ctx: ctx, adapter: adapter, engine: engine, mapId: mapId,
        only: p.only, limit: p.limit, offset: p.offset
      });
    } catch (e) { return fail(e); }
  }

  async function preview(exe, params) {
    try {
      const p = params || {};
      const mapId = posInt(p.mapId);
      if (!mapId) return invalid('нужен положительный целый mapId');
      if (!exe) return invalid('нужен gameExe');
      const { ctx, adapter } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      const eventId = posInt(p.eventId);
      let r;
      try { r = await adapter.preview(ctx, { mapId: mapId, eventId: eventId }); }
      catch (e) { return fail(e); }
      if (!r || r.ok === false) return r || { ok: false, error: 'ошибка предпросмотра' };
      return r;
    } catch (e) { return fail(e); }
  }

  async function check(exe, params) {
    try {
      const p = params || {};
      if (!exe) return invalid('нужен gameExe');
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      const nt = normTarget(p.target, engine);
      if (nt.error) return invalid(nt.error);
      const fr = await freshConditions(ctx, adapter, nt.target);
      if (fr.unsupported) return { ok: false, status: 'unsupported', error: fr.error };
      if (fr.error) return { ok: false, error: fr.error, status: fr.status || 'error' };
      const conds = pickConditions(fr.conditions, p.conditions);
      return {
        ok: true,
        conditions: conds,
        metAll: conditionsLib.conditionsAllMet(conds)
      };
    } catch (e) { return fail(e); }
  }

  async function activatePlan(exe, params) {
    try {
      const p = params || {};
      if (!exe) return invalid('нужен gameExe');
      const ids = normIds(p.conditionIds);
      if (!ids.length) return invalid('нужен conditionIds (непустой список)');
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      const nt = normTarget(p.target, engine);
      if (nt.error) return invalid(nt.error);
      const fr = await freshConditions(ctx, adapter, nt.target);
      if (fr.unsupported) return { ok: false, status: 'unsupported', error: fr.error };
      if (fr.error) return { ok: false, error: fr.error, status: fr.status || 'error' };
      const built = buildPlan(fr.conditions, ids);
      // 0.90: одноразовый план с TTL 60 с (sha256 плана + exe + цели).
      const issued = issuePlan(exe, nt.target, ids, built.plan, built.skipped);
      return {
        ok: true,
        dryRun: true,
        planId: issued.planId,
        expiresAt: issued.expiresAt,
        plan: built.plan,
        skipped: built.skipped,
        snapshot: snapshotAvailability(ctx)
      };
    } catch (e) { return fail(e); }
  }

  async function activate(exe, params) {
    try {
      const p = params || {};
      if (!exe) return invalid('нужен gameExe');
      const ids = normIds(p.conditionIds);
      if (!ids.length) return invalid('нужен conditionIds (непустой список)');
      const planId = (p.planId === undefined || p.planId === null)
        ? '' : String(p.planId).trim().slice(0, 128);
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      const nt = normTarget(p.target, engine);
      if (nt.error) return invalid(nt.error);
      const fr = await freshConditions(ctx, adapter, nt.target);
      if (fr.unsupported) return { ok: false, status: 'unsupported', error: fr.error };
      if (fr.error) return { ok: false, error: fr.error, status: fr.status || 'error' };
      const built = buildPlan(fr.conditions, ids);
      const plan = built.plan;
      const skipped = built.skipped;
      // 0.90: транзакционная защита. С planId сверяем sha256 плана и
      // свежесть from-значений (пересчёт по свежему снимку); план
      // одноразовый, расхождение → stale_plan без изменений и снимка.
      // Без planId — прежнее поведение 0.87 (пересчёт + перепроверка).
      if (planId) {
        const rec = planStore.get(planId);
        if (!rec) return stalePlan('план не найден, истёк или уже использован');
        planStore.delete(planId); // одноразовый: повторная попытка → stale_plan
        if (!(rec.expiresAt > nowMs())) return stalePlan('срок действия плана истёк (TTL 60 с)');
        if (String(rec.exe) !== String(exe)) return stalePlan('план выдан для другой игры');
        if (String(rec.target) !== targetSig(nt.target)) return stalePlan('план выдан для другой цели');
        if (JSON.stringify(rec.ids) !== JSON.stringify(ids)) return stalePlan('состав условий не совпадает с планом');
        const freshHash = planDigest(exe, nt.target, ids, plan, skipped);
        if (freshHash !== planId) {
          let why = 'план устарел: состояние игры или условия изменились';
          const oldPlan = Array.isArray(rec.plan) ? rec.plan : [];
          for (let i = 0; i < Math.max(oldPlan.length, plan.length); i++) {
            const a = oldPlan[i];
            const b = plan[i];
            if (!a || !b) {
              why = 'план устарел: состав действий изменился';
              break;
            }
            if (a.conditionId !== b.conditionId || a.act !== b.act ||
                JSON.stringify(a.args) !== JSON.stringify(b.args) ||
                JSON.stringify(a.from) !== JSON.stringify(b.from) ||
                JSON.stringify(a.to) !== JSON.stringify(b.to)) {
              why = 'план устарел: ' + String(a.conditionId) + ' — исходное значение ' +
                JSON.stringify(a.from) + ', сейчас ' + JSON.stringify(b.from);
              break;
            }
          }
          return stalePlan(why);
        }
      }
      if (!plan.length) {
        return { ok: false, error: 'нет условий для активации', plan: plan, skipped: skipped };
      }
      // 0.90: без живого снимка — отказ до снимка/действий (пустой снимок
      // не создаётся). Для неподключённой игры сохраняется status
      // game_not_connected (совместимость inspector-security-087).
      if (!ctx.snap) {
        return noLiveResult(ctx, plan, skipped, planId ? { planId: planId } : null);
      }
      // Снимок состояния ДО изменений (если не отключён явно snapshot:false).
      let saved = null;
      if (p.snapshot !== false) {
        try {
          // 0.87-фикс (аудит): opts терялись в deps.saveSnapshot — снимок
          // инспектора записывался как обычный «user» (auto:0) и не вытеснялся
          // первым; теперь source:'inspector', auto:1 и цель снимка.
          saved = saveSnapSafe(exe, 'Инспектор: ' + targetLabel(nt.target), ctx.snap,
            { source: 'inspector', auto: 1, target: nt.target });
        } catch (e) {
          return { ok: false, error: 'не удалось сохранить снимок: ' + msgOf(e), plan: plan, skipped: skipped };
        }
      }
      const acts = plan.map(x => ({ act: x.act, args: cloneArgs(x.args) }));
      let r = null;
      try { r = await D.applyActs(exe, acts); }
      catch (e) { r = { ok: false, applied: 0, failed: plan.length, results: [], error: msgOf(e) }; }
      const results = (r && Array.isArray(r.results)) ? r.results : [];
      let failed = (r && r.failed !== undefined) ? Number(r.failed) : NaN;
      let applied = (r && r.applied !== undefined) ? Number(r.applied) : NaN;
      if (!isFinite(failed)) {
        failed = results.filter(x => !x || x.ok === false).length;
        applied = results.length - failed;
      }
      if (!isFinite(applied) || applied < 0) applied = Math.max(0, plan.length - failed);
      if (failed < 0) failed = 0;
      // История: каждое действие отдельно.
      for (let i = 0; i < plan.length; i++) {
        const res = results[i] || {};
        const okOne = (res.ok === true) || (res.ok === undefined && res.status === 'ok');
        const histEntry = {
          act: plan[i].act,
          args: plan[i].args,
          ok: okOne,
          status: String(res.status || (okOne ? 'ok' : 'failed')),
          result: (res.result !== undefined && res.result !== null) ? res.result : String(res.error || '')
        };
        if (planId) histEntry.planId = planId;
        addHistory(exe, histEntry);
      }
      // Перепроверка по СВЕЖЕМУ снимку.
      let recheck = { conditions: [], metAll: false };
      try {
        const mk2 = await mkCtx(exe);
        if (mk2.adapter) {
          const fr2 = await freshConditions(mk2.ctx, mk2.adapter, nt.target);
          if (!fr2.error && !fr2.unsupported) {
            const sel = pickConditions(fr2.conditions, ids);
            recheck = { conditions: sel, metAll: conditionsLib.conditionsAllMet(sel) };
          } else {
            recheck = { conditions: [], metAll: false, error: fr2.error || 'перепроверка недоступна' };
          }
        } else {
          recheck = { conditions: [], metAll: false, error: 'движок недоступен для перепроверки' };
        }
      } catch (e) {
        recheck = { conditions: [], metAll: false, error: msgOf(e) };
      }
      const ok = (failed === 0) && (recheck.metAll === true);
      const histArgs = {
        target: { type: nt.target.type, id: nt.target.id, mapId: nt.target.mapId, eventId: nt.target.eventId },
        applied: applied, failed: failed,
        snapshotId: saved ? saved.id : ''
      };
      if (planId) {
        histArgs.planId = planId;
        histArgs.confirm = true;
      }
      addHistory(exe, {
        act: 'inspector.activate',
        args: histArgs,
        ok: ok,
        status: ok ? 'ok' : (failed > 0 ? 'failed' : 'partial'),
        result: 'applied ' + applied + '/' + plan.length
      });
      const out = {
        ok: ok,
        dryRun: false,
        applied: applied,
        failed: failed,
        results: results,
        recheck: recheck,
        snapshot: saved ? { id: saved.id, name: saved.name } : null,
        skipped: skipped,
        plan: plan
      };
      if (planId) out.planId = planId;
      if (!ok) out.partial = true;
      // 0.87: игра не подключена (хук не опрашивает очередь) — пробрасываем
      // контролируемый status наверх, а не только ok:false.
      if (!ok && r && r.status) out.status = String(r.status);
      return out;
    } catch (e) { return fail(e); }
  }

  async function runEvent(exe, params) {
    try {
      const p = params || {};
      if (!exe) return invalid('нужен gameExe');
      const mapId = posInt(p.mapId);
      const eventId = posInt(p.eventId);
      if (!mapId || !eventId) return invalid('нужны mapId и eventId (положительные целые)');
      // 0.89 QA: необязательная страница (0-based) — запуск конкретного варианта
      // события, а не только активной страницы.
      let pageIdx = null;
      if (p.page !== undefined && p.page !== null && p.page !== '' && Number.isFinite(Number(p.page)) && Number(p.page) >= 0) {
        pageIdx = Math.floor(Number(p.page));
      }
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      if (adapter.engine === 'nw' || adapter.engine === 'renpy') {
        return { ok: false, status: 'unsupported', error: 'запуск событий не поддерживается движком: ' + engine };
      }
      const snap = ctx.snap;
      const curMap = snap ? posInt(snap.mapId) : 0;
      if (!snap || curMap !== mapId) {
        return { ok: false, status: 'invalid_input', error: 'событие не на текущей карте' };
      }
      // Если статика MV/MZ доступна — проверим существование события.
      if (ctx.statics && (engine === 'mv' || engine === 'mz')) {
        let mapData = null;
        try { mapData = ctx.statics.map(mapId); } catch (e) { mapData = null; }
        if (mapData) {
          const ev = Array.isArray(mapData.events) ? mapData.events[eventId] : null;
          if (!ev) return { ok: false, status: 'not_found', error: 'событие #' + eventId + ' не найдено на карте #' + mapId };
        }
      }
      let saved = null;
      if (p.snapshot !== false) {
        try {
          saved = saveSnapSafe(exe, 'Инспектор: запуск события #' + eventId + ' (карта #' + mapId + ')', snap,
            { source: 'inspector', auto: 1, target: { type: 'event', mapId: mapId, eventId: eventId } });
        } catch (e) {
          return { ok: false, error: 'не удалось сохранить снимок: ' + msgOf(e) };
        }
      }
      let r = null;
      const startArgs = { id: eventId };
      if (pageIdx !== null) startArgs.page = pageIdx;
      try { r = await D.applyActs(exe, [{ act: 'map.eventStart', args: startArgs }]); }
      catch (e) { r = { ok: false, applied: 0, failed: 1, results: [], error: msgOf(e) }; }
      const result = (r && Array.isArray(r.results) && r.results[0]) ? r.results[0] : null;
      const applied = (r && r.applied !== undefined) ? Number(r.applied) || 0 : 0;
      const failed = (r && r.failed !== undefined) ? Number(r.failed) || 0 : 0;
      const ok = !!(r && r.ok !== false && failed === 0 && (applied > 0 || (result && result.ok === true)));
      // Перепроверка live-состояния события (mapLive через inspectCode).
      let recheck = { pageIndex: null, x: null, y: null, erased: null };
      try {
        const mk2 = await mkCtx(exe);
        if (mk2.adapter && typeof mk2.adapter.liveEvent === 'function') {
          const lv = await mk2.adapter.liveEvent(mk2.ctx, mapId, eventId);
          if (lv && typeof lv === 'object') {
            recheck = {
              pageIndex: lv.pageIndex === undefined ? null : lv.pageIndex,
              x: lv.x === undefined ? null : lv.x,
              y: lv.y === undefined ? null : lv.y,
              erased: lv.erased === undefined ? null : lv.erased
            };
          }
        }
      } catch (e) { recheck = { pageIndex: null, x: null, y: null, erased: null, error: msgOf(e) }; }
      const actOk = !!(result && result.ok !== false && result.ok !== undefined ? result.ok : ok);
      addHistory(exe, {
        act: 'map.eventStart',
        args: { id: eventId },
        ok: actOk,
        status: String((result && result.status) || (actOk ? 'ok' : 'failed')),
        result: (result && result.result !== undefined && result.result !== null) ? result.result : String((result && result.error) || '')
      });
      addHistory(exe, {
        act: 'inspector.runEvent',
        args: { mapId: mapId, eventId: eventId, snapshotId: saved ? saved.id : '' },
        ok: ok,
        status: ok ? 'ok' : 'failed',
        result: 'eventStart #' + eventId
      });
      const outEv = {
        ok: ok,
        dryRun: false,
        result: result,
        recheck: recheck,
        snapshot: saved ? { id: saved.id, name: saved.name } : null,
        applied: applied,
        failed: failed
      };
      if (!ok && r && r.status) outEv.status = String(r.status);
      return outEv;
    } catch (e) { return fail(e); }
  }

  async function savePreset(exe, params) {
    try {
      const p = params || {};
      if (!exe) return invalid('нужен gameExe');
      const name = String(p.name === undefined || p.name === null ? '' : p.name).trim();
      if (!name) return invalid('нужен name');
      const ids = normIds(p.conditionIds);
      if (!ids.length) return invalid('нужен conditionIds (непустой список)');
      const { ctx, adapter, engine } = await mkCtx(exe);
      if (!adapter) return { ok: false, status: 'unsupported', error: 'движок игры не определён' };
      const nt = normTarget(p.target, engine);
      if (nt.error) return invalid(nt.error);
      const fr = await freshConditions(ctx, adapter, nt.target);
      if (fr.unsupported) return { ok: false, status: 'unsupported', error: fr.error };
      if (fr.error) return { ok: false, error: fr.error, status: fr.status || 'error' };
      const built = buildPlan(fr.conditions, ids);
      const skipped = built.skipped.slice();
      const commands = [];
      const seen = new Set();
      for (const pl of built.plan) {
        let code = null;
        if (typeof D.actCode === 'function') {
          try { code = D.actCode(ctx.engine, pl.act, cloneArgs(pl.args)); } catch (e) { code = null; }
        }
        if (!code || typeof code !== 'string' || !code.trim()) {
          skipped.push({ conditionId: pl.conditionId, act: pl.act, reason: 'no_act_code' });
          continue;
        }
        if (seen.has(code)) continue;
        seen.add(code);
        commands.push(code);
      }
      if (!commands.length) {
        return { ok: false, error: 'нет команд для пресета', plan: built.plan, skipped: skipped };
      }
      const presetEngine = (engine === 'mz') ? 'mv' : engine;
      let preset = null;
      try {
        if (typeof D.presetSave !== 'function') return { ok: false, error: 'presetSave не настроен', skipped: skipped };
        preset = D.presetSave({
          name: name,
          engine: presetEngine,
          category: 'Инспектор',
          desc: String(p.desc === undefined || p.desc === null ? '' : p.desc),
          commands: commands,
          gameExe: p.gameBind ? exe : ''
        });
      } catch (e) {
        return { ok: false, error: 'не удалось сохранить пресет: ' + msgOf(e), skipped: skipped };
      }
      return { ok: true, preset: preset, skipped: skipped };
    } catch (e) { return fail(e); }
  }

  return {
    caps: caps,
    list: list,
    entity: entity,
    relations: relations,
    graph: graph,
    why: why,
    whyMap: whyMap,
    preview: preview,
    check: check,
    activatePlan: activatePlan,
    activate: activate,
    runEvent: runEvent,
    savePreset: savePreset,
    // для диагностики/тестов (не часть HTTP API)
    _types: TYPES.slice()
  };
}

module.exports = { createInspector: createInspector, TYPES: TYPES };
