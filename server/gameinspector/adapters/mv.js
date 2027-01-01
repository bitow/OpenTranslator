'use strict';
// ============================================================
// OpenTranslator 0.87 — адаптер RPG Maker MV/MZ для инспектора.
//
// Источники: статические JSON (ctx.statics = MvData), живой снимок
// (ctx.snap) и точечные read-only запросы inspectCode(engine, kind, args)
// через ctx.eval (ленивая детализация: actor/skill/state/mapLive/event).
// Любой отказ inspectCode не выдумывает данные: остаются статика+снимок
// и предупреждение в warnings. Ничего не исполняет и не меняет игру.
// ============================================================
const conditionsLib = require('../conditions');
const previewLib = require('../preview');
const entityLib = require('../entity');
const rel = require('../relationships');

const posInt = conditionsLib.posInt;
const MAX_LIST_LIMIT = 500;

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function arr(v) { return Array.isArray(v) ? v : []; }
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
function str(v) { return (v === null || v === undefined) ? '' : String(v); }

function makeMvAdapter(engineName) {
  const engine = engineName === 'mz' ? 'mz' : 'mv';

  const capabilities = {
    canInspect: true,
    canPreview: true,
    canSimulate: true,
    canActivateCondition: true,
    canEdit: true,
    canRestore: true,
    supportedConditionTypes: ['switch', 'variable', 'self_switch', 'item', 'actor', 'gold', 'skill', 'state', 'level'],
    notes: [
      'MV/MZ: статические данные читаются из data/ (или www/data/) JSON; живое состояние — из снимка игры и read-only запросов inspectCode.',
      'inspectCode в игре поддерживает только виды actor и mapLive; детали навыков/состояний/событий берутся из статики и снимка (без ложных предупреждений и лишних запросов).',
      'Предпросмотр не исполняет скрипты (355/655 помечаются «скрипт — не исполняется») и не влияет на игру.',
      'Активация условий и запуск события — только штатными act-действиями движка, с подтверждением, снимком и перепроверкой.',
      engine === 'mz'
        ? 'MZ использует тот же формат JSON-данных и общий JS-хук, что и MV.'
        : 'MV: страницы и условия событий читаются из MapNNN.json; активная страница — из mapLive/условий.'
    ]
  };

  // ------------------------------------------------------------
  // Вспомогательные чтения контекста.
  // ------------------------------------------------------------
  function staticsOf(ctx) {
    const st = ctx && ctx.statics;
    return (st && typeof st.map === 'function') ? st : null;
  }
  function snapshotOf(ctx) {
    const s = ctx && ctx.snap;
    return isObj(s) ? s : null;
  }
  function statArr(ctx, name) {
    const st = staticsOf(ctx);
    if (!st || typeof st[name] !== 'function') return null;
    try {
      const a = st[name]();
      return Array.isArray(a) ? a : null;
    } catch (e) { return null; }
  }
  function statItem(ctx, name, id) {
    const a = statArr(ctx, name);
    const n = posInt(id);
    if (!a || !n) return null;
    const it = a[n];
    return isObj(it) ? it : null;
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
  function liveOf(ctx, opts) {
    return conditionsLib.liveFromSnapshot(snapshotOf(ctx), Object.assign({ engine: engine }, opts || {}));
  }

  function systemOf(ctx) {
    const st = staticsOf(ctx);
    if (!st || typeof st.system !== 'function') return null;
    try { const s = st.system(); return isObj(s) ? s : null; } catch (e) { return null; }
  }
  function termsOf(ctx) {
    const sys = systemOf(ctx);
    if (!sys) return null;
    const terms = isObj(sys.terms) ? sys.terms : {};
    const params = Array.isArray(terms.params) ? terms.params : (Array.isArray(sys.params) ? sys.params : null);
    const skillTypes = Array.isArray(sys.skillTypes) ? sys.skillTypes : (Array.isArray(terms.skillTypes) ? terms.skillTypes : null);
    const equipTypes = Array.isArray(sys.equipTypes) ? sys.equipTypes : (Array.isArray(terms.equipTypes) ? terms.equipTypes : null);
    if (!params && !skillTypes && !equipTypes) return null;
    return { params: params, skillTypes: skillTypes, equipTypes: equipTypes };
  }
  function stypeName(terms, stypeId) {
    const id = Number(stypeId);
    if (!isFinite(id) || id <= 0) return '';
    if (terms && Array.isArray(terms.skillTypes) && terms.skillTypes[id]) return String(terms.skillTypes[id]);
    return '';
  }

  function snapSwitch(ctx, id) {
    const s = snapshotOf(ctx);
    if (!s || !Array.isArray(s.switches)) return null;
    for (const x of s.switches) if (x && posInt(x.id) === id) return x;
    return null;
  }
  function snapVariable(ctx, id) {
    const s = snapshotOf(ctx);
    if (!s || !Array.isArray(s.variables)) return null;
    for (const x of s.variables) if (x && posInt(x.id) === id) return x;
    return null;
  }
  function snapItem(ctx, kind, id) {
    const s = snapshotOf(ctx);
    const key = kind === 'weapon' ? 'weapons' : (kind === 'armor' ? 'armors' : 'items');
    if (!s || !Array.isArray(s[key])) return null;
    for (const x of s[key]) if (x && posInt(x.id) === id) return x;
    return null;
  }
  function snapActor(ctx, id) {
    const s = snapshotOf(ctx);
    if (!s || !Array.isArray(s.actors)) return null;
    for (const a of s.actors) if (a && posInt(a.id) === id) return a;
    return null;
  }
  function snapEvent(ctx, eventId) {
    const s = snapshotOf(ctx);
    if (!s || !Array.isArray(s.mapEvents)) return null;
    for (const e of s.mapEvents) if (e && posInt(e.id) === eventId) return e;
    return null;
  }
  function snapMapId(ctx) {
    const s = snapshotOf(ctx);
    const n = s ? posInt(s.mapId) : 0;
    return n || null;
  }

  function switchName(ctx, id) {
    const sys = systemOf(ctx);
    if (sys && Array.isArray(sys.switches) && sys.switches[id]) return String(sys.switches[id]);
    const e = snapSwitch(ctx, id);
    return e ? String(e.name || '') : '';
  }
  function variableName(ctx, id) {
    const sys = systemOf(ctx);
    if (sys && Array.isArray(sys.variables) && sys.variables[id]) return String(sys.variables[id]);
    const e = snapVariable(ctx, id);
    return e ? String(e.name || '') : '';
  }
  function actorName(ctx, id) {
    const a = statItem(ctx, 'actors', id);
    if (a && a.name) return String(a.name);
    const e = snapActor(ctx, id);
    return e ? String(e.name || '') : '';
  }
  function itemName(ctx, type, id) {
    const table = type === 'weapon' ? 'weapons' : (type === 'armor' ? 'armors' : 'items');
    const it = statItem(ctx, table, id);
    if (it && it.name) return String(it.name);
    const e = snapItem(ctx, type, id);
    return e ? String(e.name || '') : '';
  }
  function skillName(ctx, id) {
    const it = statItem(ctx, 'skills', id);
    return it && it.name ? String(it.name) : '';
  }
  function stateName(ctx, id) {
    const it = statItem(ctx, 'states', id);
    return it && it.name ? String(it.name) : '';
  }
  function className(ctx, id) {
    const it = statItem(ctx, 'classes', id);
    return it && it.name ? String(it.name) : '';
  }
  function commonEventName(ctx, id) {
    const it = statItem(ctx, 'commonEvents', id);
    return it && it.name ? String(it.name) : '';
  }
  function mapName(ctx, id) {
    const infos = statArr(ctx, 'mapInfos');
    if (infos && infos[id] && infos[id].name) return String(infos[id].name);
    const s = snapshotOf(ctx);
    if (s && posInt(s.mapId) === posInt(id) && s.mapName) return String(s.mapName);
    return '';
  }

  // ------------------------------------------------------------
  // Ленивая инспекция через eval-очередь (только чтение).
  // ------------------------------------------------------------
  async function runInspect(ctx, kind, args) {
    const deps = (ctx && ctx.deps) || {};
    if (typeof deps.inspectCode !== 'function') {
      return { ok: false, code: false, status: 'unsupported', error: 'inspectCode недоступен' };
    }
    let code = null;
    try { code = deps.inspectCode(ctx.engine || engine, kind, args || {}); } catch (e) { code = null; }
    if (!code || typeof code !== 'string') {
      return { ok: false, code: false, status: 'unsupported', error: 'inspectCode не поддерживает ' + kind };
    }
    let r = null;
    try { r = await ctx.eval(code, 8000); } catch (e) { r = { ok: false, error: str(e && e.message || e) }; }
    if (!r || !r.ok) {
      return { ok: false, code: true, status: (r && r.status) || 'error', error: str((r && r.error) || 'нет ответа игры') };
    }
    const res = r.result;
    if (typeof res === 'string') {
      // clampResult обрезал ответ — строку с «…» не используем как данные.
      return { ok: false, code: true, status: 'error', error: 'ответ inspectCode не JSON (слишком большой)' };
    }
    if (!isObj(res)) return { ok: false, code: true, status: 'error', error: 'пустой ответ inspectCode' };
    if (res.ok === false) return { ok: false, code: true, status: 'error', error: str(res.error || 'ошибка инспекции'), result: res };
    return { ok: true, result: res };
  }

  async function loadMapLive(ctx) {
    const mid = snapMapId(ctx);
    if (!mid) return null;
    const r = await runInspect(ctx, 'mapLive', { mapId: mid });
    if (r.ok && r.result) return r.result;
    return null;
  }

  // ------------------------------------------------------------
  // Списки (list).
  // ------------------------------------------------------------
  function listItem(ctx, type, id, orig, icon, subtitle, extra) {
    const originalName = str(orig) || (str(subtitle) ? '' : (type + ' #' + id));
    const localizedName = labelOf(ctx, originalName);
    const item = {
      id: id, type: type,
      name: localizedName || originalName,
      originalName: originalName,
      localizedName: localizedName,
      icon: icon === undefined ? null : icon,
      subtitle: str(subtitle),
      supported: true
    };
    if (extra && typeof extra === 'object') {
      for (const k of Object.keys(extra)) if (extra[k] !== undefined) item[k] = extra[k];
    }
    return item;
  }
  function iconIdxOf(data) {
    return data && isFinite(Number(data.iconIndex)) && Number(data.iconIndex) > 0 ? entityLib.iconOf(data.iconIndex) : null;
  }
  function restrictionName(r) {
    switch (Number(r)) {
      case 0: return '';
      case 1: return 'атака врага';
      case 2: return 'атака союзника';
      case 3: return 'атака всех';
      case 4: return 'не может действовать';
      default: return '';
    }
  }
  function ceTriggerName(t) {
    switch (Number(t)) {
      case 1: return 'авто';
      case 2: return 'параллельно';
      default: return 'вызов';
    }
  }

  async function list(ctx, type, opts) {
    const o = opts || {};
    const limit = Math.min(MAX_LIST_LIMIT, Math.max(1, posInt(o.limit) || 300));
    const q = str(o.q).trim().toLowerCase().slice(0, 120);
    let raw = [];
    const t = String(type || '');
    const snap = snapshotOf(ctx);
    if (t === 'switch' || t === 'variable') {
      const sys = systemOf(ctx);
      const names = t === 'switch'
        ? (sys && Array.isArray(sys.switches) ? sys.switches : [])
        : (sys && Array.isArray(sys.variables) ? sys.variables : []);
      const snapArr = (snap && Array.isArray(snap[t === 'switch' ? 'switches' : 'variables'])) ? snap[t === 'switch' ? 'switches' : 'variables'] : [];
      const map = new Map();
      for (let i = 1; i < names.length; i++) {
        const nm = str(names[i]);
        if (!nm) continue;
        map.set(i, { id: i, name: nm });
      }
      for (const e of snapArr) {
        if (!e) continue;
        const id = posInt(e.id);
        if (!id) continue;
        const cur = map.get(id);
        if (cur) { if (!cur.name && e.name) cur.name = String(e.name); cur.v = e.v; }
        else map.set(id, { id: id, name: str(e.name), v: e.v });
      }
      const ids = Array.from(map.keys()).sort((a, b) => a - b);
      for (const id of ids) {
        const e = map.get(id);
        let sub = '';
        if (e.v !== undefined) sub = t === 'switch' ? (e.v ? 'ВКЛ' : 'ВЫКЛ') : ('= ' + str(e.v));
        raw.push(listItem(ctx, t, id, e.name || ((t === 'switch' ? 'Переключатель #' : 'Переменная #') + id), null, sub));
      }
      return finishList(ctx, t, raw, q, limit);
    }
    if (t === 'actor') {
      const st = statArr(ctx, 'actors');
      if (st) {
        for (let i = 1; i < st.length; i++) {
          const a = st[i];
          if (!isObj(a)) continue;
          const sa = snapActor(ctx, i);
          const parts = [];
          const cn = (sa && sa.className) || className(ctx, a.classId);
          if (cn) parts.push(cn);
          const lvl = sa ? intOrNull(sa.level) : null;
          if (lvl !== null) parts.push('ур. ' + lvl);
          let icon = null;
          if (a.characterName) icon = { characterName: String(a.characterName), characterIndex: Number(a.characterIndex) || 0, direction: 2, pattern: 1 };
          raw.push(listItem(ctx, 'actor', i, a.name, icon, parts.join(' · ')));
        }
      } else if (snap && Array.isArray(snap.actors)) {
        for (const sa of snap.actors) {
          if (!sa) continue;
          const id = posInt(sa.id);
          if (!id) continue;
          const parts = [];
          if (sa.className) parts.push(String(sa.className));
          if (sa.level !== undefined && sa.level !== null) parts.push('ур. ' + sa.level);
          raw.push(listItem(ctx, 'actor', id, sa.name, null, parts.join(' · ')));
        }
      }
      return finishList(ctx, t, raw, q, limit);
    }
    if (t === 'skill' || t === 'state' || t === 'item' || t === 'weapon' || t === 'armor' || t === 'class' || t === 'common_event' || t === 'map') {
      const table = { skill: 'skills', state: 'states', item: 'items', weapon: 'weapons', armor: 'armors', class: 'classes', common_event: 'commonEvents', map: 'mapInfos' }[t];
      const terms = termsOf(ctx);
      const st = statArr(ctx, table);
      if (st) {
        for (let i = 1; i < st.length; i++) {
          const d = st[i];
          if (!isObj(d)) continue;
          let sub = '';
          let icon = null;
          let orig = d.name;
          if (t === 'skill') {
            const stn = stypeName(terms, d.stypeId);
            sub = entityLib.skillSubtitle(d.mpCost, d.tpCost, stn);
            icon = iconIdxOf(d);
          } else if (t === 'state') {
            icon = iconIdxOf(d);
            sub = restrictionName(d.restriction);
          } else if (t === 'item' || t === 'weapon' || t === 'armor') {
            icon = iconIdxOf(d);
            const sn = snapItem(ctx, t, i);
            const parts = [];
            if (sn) parts.push('в наличии: ' + (Number(sn.count) || 0));
            else if (d.price !== undefined && d.price !== null) parts.push('цена ' + d.price);
            sub = parts.join(' · ');
          } else if (t === 'class') {
            sub = d.learnings && Array.isArray(d.learnings) ? ('изучает навыков: ' + d.learnings.length) : '';
          } else if (t === 'common_event') {
            sub = ceTriggerName(d.trigger) + (posInt(d.switchId) ? (', переключатель #' + posInt(d.switchId)) : '');
          } else if (t === 'map') {
            const isCur = snap && posInt(snap.mapId) === i;
            sub = isCur ? 'текущая карта' : ('порядок ' + str(d.order === undefined ? '' : d.order));
            orig = d.name || ('Карта #' + i);
          }
          raw.push(listItem(ctx, t, i, orig, icon, sub));
        }
      } else if (snap) {
        if (t === 'map' && Array.isArray(snap.maps)) {
          for (const m of snap.maps) if (m && posInt(m.id)) raw.push(listItem(ctx, 'map', posInt(m.id), m.name, null, posInt(snap.mapId) === posInt(m.id) ? 'текущая карта' : ''));
        } else if (t === 'common_event' && Array.isArray(snap.commonEvents)) {
          for (const ce of snap.commonEvents) if (ce && posInt(ce.id)) raw.push(listItem(ctx, 'common_event', posInt(ce.id), ce.name, null, ''));
        } else if (t === 'class' && Array.isArray(snap.classes)) {
          for (const c of snap.classes) if (c && posInt(c.id)) raw.push(listItem(ctx, 'class', posInt(c.id), c.name, null, ''));
        } else if (t === 'item' || t === 'weapon' || t === 'armor') {
          const key = t === 'weapon' ? 'weapons' : (t === 'armor' ? 'armors' : 'items');
          for (const it of arr(snap[key])) if (it && posInt(it.id)) raw.push(listItem(ctx, t, posInt(it.id), it.name, null, 'в наличии: ' + (Number(it.count) || 0)));
        }
      }
      return finishList(ctx, t, raw, q, limit);
    }
    return { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + t };
  }

  function finishList(ctx, type, raw, q, limit) {
    let filtered = raw;
    if (q) {
      filtered = raw.filter(it => {
        return String(it.name || '').toLowerCase().indexOf(q) >= 0 ||
          String(it.originalName || '').toLowerCase().indexOf(q) >= 0 ||
          String(it.id) === q ||
          String(it.subtitle || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    const total = filtered.length;
    const items = filtered.slice(0, limit);
    return { ok: true, type: type, total: total, items: items, truncated: total > items.length };
  }

  // ------------------------------------------------------------
  // Сущности: персонаж.
  // ------------------------------------------------------------
  function learningsOfClass(classData) {
    const out = [];
    if (!classData || !Array.isArray(classData.learnings)) return out;
    for (const l of classData.learnings) {
      if (!l) continue;
      const sid = posInt(l.skillId);
      const lv = Number(l.level);
      if (!sid || !Number.isInteger(lv) || lv < 1) continue;
      out.push({ level: lv, skillId: sid, note: str(l.note) });
    }
    return out;
  }

  function skillSummary(ctx, id, terms) {
    const d = statItem(ctx, 'skills', id) || {};
    const nm = entityLib.locName(ctx, d.name, 'Навык #' + id);
    const stn = stypeName(terms, d.stypeId);
    return entityLib.childSummary('skill', id, Object.assign({}, nm, {
      icon: iconIdxOf(d),
      subtitle: entityLib.skillSubtitle(d.mpCost, d.tpCost, stn),
      description: str(d.description),
      mpCost: d.mpCost === undefined ? null : d.mpCost,
      tpCost: d.tpCost === undefined ? null : d.tpCost,
      stypeId: d.stypeId === undefined ? null : d.stypeId,
      stypeName: stn || null
    }));
  }

  async function actorEntity(ctx, id) {
    const actorData = statItem(ctx, 'actors', id);
    const snapA = snapActor(ctx, id);
    if (!actorData && !snapA) return null;
    const insRes = await runInspect(ctx, 'actor', { id: id });
    const ins = insRes.ok ? insRes.result : null;
    const warnings = [];
    if (!insRes.ok && insRes.code) warnings.push('inspectCode(actor) не дал данных: ' + insRes.error);
    const terms = termsOf(ctx);

    const classId = posInt((ins && ins.classId) || (snapA && snapA.classId) || (actorData && actorData.classId));
    let learnings = [];
    const insLearn = (ins && Array.isArray(ins.learnings)) ? ins.learnings
      : ((ins && Array.isArray(ins.learnable)) ? ins.learnable : null);
    if (insLearn && insLearn.length) {
      learnings = insLearn.map(l => ({
        level: intOrNull(l.level), skillId: posInt(l.skillId), note: str(l.note), name: l.name
      })).filter(l => l.level && l.skillId);
    }
    if (!learnings.length) {
      const classData = statItem(ctx, 'classes', classId);
      learnings = learningsOfClass(classData);
    }
    const skillsList = statArr(ctx, 'skills');
    return entityLib.buildActorEntity({
      engine: engine, id: id, ctx: ctx,
      actorData: actorData, snapActor: snapA, inspect: ins, terms: terms,
      classId: classId,
      classData: statItem(ctx, 'classes', classId) || null,
      className: className(ctx, classId),
      classLearnings: learnings,
      skillsList: skillsList,
      skillsById: (sid) => statItem(ctx, 'skills', sid),
      statesById: (sid) => statItem(ctx, 'states', sid),
      weaponsById: (wid) => statItem(ctx, 'weapons', wid),
      armorsById: (aid) => statItem(ctx, 'armors', aid),
      warnings: warnings
    });
  }

  // ------------------------------------------------------------
  // Сущности: навык / состояние.
  // ------------------------------------------------------------
  function rawParamsFrom(obj, keys, group) {
    const out = [];
    for (const k of keys) {
      if (obj && obj[k] !== undefined) out.push(entityLib.param(k, k, obj[k], group || 'basic'));
    }
    return out;
  }
  function damageParams(dmg) {
    const out = [];
    if (!isObj(dmg)) return out;
    for (const k of ['type', 'elementId', 'formula', 'variance', 'critical']) {
      if (dmg[k] !== undefined) out.push(entityLib.param('damage.' + k, 'damage.' + k, dmg[k], 'damage'));
    }
    return out;
  }
  function effectsList(effects) {
    const out = [];
    for (const e of arr(effects)) {
      if (!isObj(e)) continue;
      const item = {
        code: e.code,
        dataId: e.dataId,
        value1: e.value1,
        value2: e.value2,
        text: entityLib.effectText(e.code, e.dataId)
      };
      out.push(entityLib.pruneEmpty(item));
    }
    return out;
  }
  function traitsList(traits) {
    const out = [];
    for (const t of arr(traits)) {
      if (!isObj(t)) continue;
      out.push(entityLib.pruneEmpty({
        code: t.code, dataId: t.dataId, value: t.value,
        text: entityLib.traitText(t.code, t.dataId, t.value)
      }));
    }
    return out;
  }
  // Иммунитеты (trait 14 — сопротивление состоянию) из статических traits.
  function immunitiesList(traits, ctx, origin, originId, originName) {
    const out = [];
    for (const t of arr(traits)) {
      if (!isObj(t) || Number(t.code) !== 14) continue;
      const sid = posInt(t.dataId);
      const stName = sid ? (statItem(ctx, 'states', sid) || {}).name : '';
      out.push(entityLib.pruneEmpty({
        kind: 'state', code: 14, stateId: sid || null, dataId: t.dataId,
        stateName: stName ? String(stName) : null,
        text: entityLib.traitText(14, t.dataId, t.value),
        origin: origin || '', originId: originId === undefined ? null : originId,
        originName: originName ? String(originName) : ''
      }));
    }
    return out;
  }
  // originalData: ключевые поля статики без тяжёлых массивов.
  const SKILL_SCALARS = ['id', 'name', 'description', 'iconIndex', 'mpCost', 'tpCost', 'stypeId',
    'scope', 'occasion', 'hitType', 'successRate', 'repeats', 'speed', 'tpGain', 'animationId'];
  const STATE_SCALARS = ['id', 'name', 'description', 'iconIndex', 'restriction', 'priority',
    'minTurns', 'maxTurns', 'autoRemovalTiming', 'removeAtBattleEnd', 'removeByDamage',
    'removeByWalking', 'chanceByDamage', 'stepsToRemove', 'motion'];
  const ITEM_SCALARS = ['id', 'name', 'description', 'iconIndex', 'price', 'consumable',
    'scope', 'occasion', 'hitType', 'successRate', 'repeats', 'speed', 'tpGain', 'animationId',
    'itypeId'];
  const WEAPON_SCALARS = ['id', 'name', 'description', 'iconIndex', 'price', 'wtypeId', 'etypeId',
    'animationId'];
  const ARMOR_SCALARS = ['id', 'name', 'description', 'iconIndex', 'price', 'etypeId', 'atypeId',
    'animationId'];
  const CLASS_SCALARS = ['id', 'name'];
  const CE_SCALARS = ['id', 'name', 'trigger', 'switchId'];
  function originalOfSkill(d) {
    return entityLib.pickOriginal(d, SKILL_SCALARS, [], {
      effectCount: arr(d && d.effects).length,
      traitCount: arr(d && d.traits).length
    });
  }
  function originalOfState(d) {
    return entityLib.pickOriginal(d, STATE_SCALARS, [], {
      effectCount: arr(d && d.effects).length,
      traitCount: arr(d && d.traits).length
    });
  }
  function originalOfItem(type, d) {
    const scalars = type === 'weapon' ? WEAPON_SCALARS : (type === 'armor' ? ARMOR_SCALARS : ITEM_SCALARS);
    return entityLib.pickOriginal(d, scalars, ['params'], {
      effectCount: arr(d && d.effects).length,
      traitCount: arr(d && d.traits).length
    });
  }
  function originalOfClass(d) {
    return entityLib.pickOriginal(d, CLASS_SCALARS, ['expParams'], {
      learningCount: arr(d && d.learnings).length,
      traitCount: arr(d && d.traits).length
    });
  }

  function skillLearnersFromStatics(ctx, skillId) {
    const out = [];
    const classes = statArr(ctx, 'classes');
    if (classes) {
      for (let ci = 1; ci < classes.length; ci++) {
        const c = classes[ci];
        if (!isObj(c)) continue;
        const cn = entityLib.locName(ctx, c.name, 'Класс #' + ci);
        const seenLevels = new Set();
        for (const l of arr(c.learnings)) {
          if (!l || posInt(l.skillId) !== skillId) continue;
          const lv = intOrNull(l.level);
          const key = 'l:' + lv;
          if (seenLevels.has(key)) continue;
          seenLevels.add(key);
          out.push(entityLib.childSummary('class', ci, Object.assign({}, cn, {
            classId: ci, level: lv, via: 'learning',
            subtitle: lv !== null ? ('уровень ' + lv) : ''
          })));
        }
        for (const t of arr(c.traits)) {
          if (!t || Number(t.code) !== 43 || posInt(t.dataId) !== skillId) continue;
          const key = 't';
          if (seenLevels.has(key)) continue;
          seenLevels.add(key);
          out.push(entityLib.childSummary('class', ci, Object.assign({}, cn, {
            classId: ci, level: null, via: 'trait', subtitle: 'особенность «добавить навык»'
          })));
        }
      }
    }
    const actors = statArr(ctx, 'actors');
    if (actors) {
      for (let ai = 1; ai < actors.length; ai++) {
        const a = actors[ai];
        if (!isObj(a)) continue;
        for (const t of arr(a.traits)) {
          if (!t || Number(t.code) !== 43 || posInt(t.dataId) !== skillId) continue;
          const an = entityLib.locName(ctx, a.name, 'Персонаж #' + ai);
          out.push(entityLib.childSummary('actor', ai, Object.assign({}, an, {
            actorId: ai, level: null, via: 'trait', subtitle: 'особенность «добавить навык»'
          })));
          break;
        }
      }
    }
    return out;
  }

  function skillRequirementConditions(ctx, skillId) {
    const out = [];
    const classes = statArr(ctx, 'classes');
    let n = 0;
    const seen = new Set();
    if (classes) {
      for (let ci = 1; ci < classes.length; ci++) {
        const c = classes[ci];
        if (!isObj(c)) continue;
        const cn = className(ctx, ci) || ('Класс #' + ci);
        for (const l of arr(c.learnings)) {
          if (!l || posInt(l.skillId) !== skillId) continue;
          const lv = intOrNull(l.level);
          if (!lv || lv < 1) continue;
          const key = ci + ':' + lv;
          if (seen.has(key)) continue;
          seen.add(key);
          n++;
          const nm = 'Класс «' + cn + '»: уровень ≥ ' + lv;
          out.push(conditionsLib.makeCondition({
            id: 'c' + n, type: 'level', idRef: ci, name: nm, originalName: nm, localizedName: null,
            current: null, required: { min: lv, classId: ci }, operator: 'gte', met: null,
            activatable: false, action: null, reason: 'not_activatable', source: 'calculated',
            raw: { classId: ci, level: lv, skillId: skillId }
          }));
        }
      }
    }
    return out;
  }

  function snapshotActorsWithSkillInfo(ctx, skillId) {
    const out = [];
    const snap = snapshotOf(ctx);
    if (!snap || !Array.isArray(snap.actors)) return out;
    const skillsList = statArr(ctx, 'skills');
    const findByName = (name) => {
      if (!skillsList) return 0;
      for (const s of skillsList) if (s && String(s.name) === name) return posInt(s.id);
      return 0;
    };
    for (const a of snap.actors) {
      if (!a || !Array.isArray(a.skills)) continue;
      const aid = posInt(a.id);
      if (!aid) continue;
      let best = '';
      for (const ref of a.skills) {
        if (typeof ref === 'number') {
          if (posInt(ref) === skillId) { best = 'exact'; break; }
        } else if (typeof ref === 'string') {
          if (/^\d+$/.test(ref)) {
            if (posInt(ref) === skillId) { best = 'exact'; break; }
          } else if (findByName(ref) === skillId) {
            // Сопоставление по имени — эвристика (certainty:'assumed').
            best = 'assumed';
          }
        } else if (isObj(ref)) {
          const rid = posInt(ref.id !== undefined ? ref.id : ref.skillId);
          if (rid) {
            if (rid === skillId) { best = 'exact'; break; }
          } else if (ref.name && findByName(String(ref.name)) === skillId) {
            best = 'assumed';
          }
        }
      }
      if (best) out.push({ actorId: aid, certainty: best });
    }
    return out;
  }
  function snapshotActorsWithSkill(ctx, skillId) {
    return snapshotActorsWithSkillInfo(ctx, skillId).map(x => x.actorId);
  }

  async function skillEntity(ctx, id) {
    const data = statItem(ctx, 'skills', id);
    if (!data) return null;
    const base = data;
    const terms = termsOf(ctx);
    const warnings = [];
    const nm = entityLib.locName(ctx, base.name, 'Навык #' + id, base.description || '');
    const stn = str(stypeName(terms, base.stypeId));

    const parameters = [];
    const basicKeys = ['mpCost', 'tpCost', 'stypeId', 'scope', 'occasion', 'hitType', 'successRate', 'repeats', 'speed', 'tpGain'];
    for (const k of basicKeys) {
      if (base[k] !== undefined) parameters.push(entityLib.param(k, k, base[k], 'basic'));
    }
    if (stn) parameters.push(entityLib.param('stypeName', 'stypeName', stn, 'basic'));
    parameters.push.apply(parameters, damageParams(base.damage && isObj(base.damage) ? base.damage : null));

    const effects = effectsList(base.effects);
    const traits = traitsList(base.traits);
    const children = {};
    if (effects.length) children.effects = effects;
    if (traits.length) children.traits = traits;
    // inspectCode('skill') в игре не поддерживается — учащиеся только из статики.
    const learners = skillLearnersFromStatics(ctx, id);
    if (learners.length) children.learners = learners;
    const imm = immunitiesList(base.traits, ctx, 'skill', id, base.name);
    if (imm.length) children.immunities = imm;

    const conditions = skillRequirementConditions(ctx, id);

    // Текущее состояние: кто знает навык (по снимку — живые данные игры).
    const learnedBy = snapshotActorsWithSkill(ctx, id);
    warnings.push('learnedBy рассчитан по снимку (навыки актёров без inspectCode)');
    let usableBy = null;
    if (learnedBy.length) {
      usableBy = learnedBy.slice();
      warnings.push('usableBy определён по наличию навыка (без проверки условий применения)');
    }
    const currentState = { learnedBy: learnedBy };
    if (usableBy !== null) currentState.usableBy = usableBy;

    return entityLib.makeEntity({
      id: id, type: 'skill', engine: engine,
      originalName: nm.originalName, localizedName: nm.localizedName,
      description: nm.description,
      icon: iconIdxOf(base),
      image: null,
      parameters: parameters,
      children: children,
      conditions: conditions,
      unlockRequirements: conditions,
      currentState: currentState,
      availableActions: [
        { act: 'skill.learn', label: 'Изучить навык у персонажа', argsTemplate: { id: 0, skillId: id }, supported: true },
        { act: 'skill.forget', label: 'Забыть навык у персонажа', argsTemplate: { id: 0, skillId: id }, supported: true }
      ],
      source: {
        static: 'game',
        live: '',
        calculated: conditions.length > 0,
        fields: {
          name: 'game', description: 'game', parameters: 'game', children: 'game',
          conditions: 'calculated', currentState: 'game', originalData: 'game'
        }
      },
      originalData: originalOfSkill(base),
      supported: true,
      warnings: warnings
    });
  }

  function statEntitiesWithEffect(ctx, listName, effectCode, stateId) {
    const out = [];
    const arrData = statArr(ctx, listName);
    if (!arrData) return out;
    for (let i = 1; i < arrData.length; i++) {
      const d = arrData[i];
      if (!isObj(d)) continue;
      const has = arr(d.effects).some(e => e && Number(e.code) === effectCode && posInt(e.dataId) === stateId);
      if (!has) continue;
      const nm = entityLib.locName(ctx, d.name, '#' + i);
      out.push(entityLib.childSummary(listName === 'skills' ? 'skill' : (listName === 'items' ? 'item' : (listName === 'weapons' ? 'weapon' : 'armor')), i,
        Object.assign({}, nm, {
          icon: iconIdxOf(d),
          subtitle: effectCode === 21 ? 'накладывает состояние' : 'снимает состояние',
          description: str(d.description)
        })));
    }
    return out;
  }

  async function stateEntity(ctx, id) {
    const data = statItem(ctx, 'states', id);
    if (!data) return null;
    const base = data;
    const warnings = [];
    const nm = entityLib.locName(ctx, base.name, 'Состояние #' + id, base.description || '');

    const parameters = [];
    const keys = ['restriction', 'priority', 'minTurns', 'maxTurns', 'autoRemovalTiming',
      'removeAtBattleEnd', 'removeByDamage', 'removeByWalking', 'chanceByDamage',
      'stepsToRemove', 'motion'];
    for (const k of keys) {
      if (base[k] !== undefined) parameters.push(entityLib.param(k, k, base[k], 'basic'));
    }

    const traits = traitsList(base.traits || base.features);
    const children = {};
    if (traits.length) children.traits = traits;
    const imm = immunitiesList(base.traits || base.features, ctx, 'state', id, base.name);
    if (imm.length) children.immunities = imm;
    const addSkills = statEntitiesWithEffect(ctx, 'skills', 21, id);
    const addItems = statEntitiesWithEffect(ctx, 'items', 21, id)
      .concat(statEntitiesWithEffect(ctx, 'weapons', 21, id))
      .concat(statEntitiesWithEffect(ctx, 'armors', 21, id));
    const remSkills = statEntitiesWithEffect(ctx, 'skills', 22, id);
    const remItems = statEntitiesWithEffect(ctx, 'items', 22, id)
      .concat(statEntitiesWithEffect(ctx, 'weapons', 22, id))
      .concat(statEntitiesWithEffect(ctx, 'armors', 22, id));
    if (addSkills.length) children.skills = addSkills;
    if (addItems.length) children.items = addItems;
    if (remSkills.length) children.removingSkills = remSkills;
    if (remItems.length) children.removingItems = remItems;

    // inspectCode('state') в игре не поддерживается — активность по снимку.
    const activeOn = [];
    const snap = snapshotOf(ctx);
    if (snap && Array.isArray(snap.actors)) {
      for (const a of snap.actors) {
        if (!a || !Array.isArray(a.states)) continue;
        const aid = posInt(a.id);
        if (!aid) continue;
        const has = a.states.some(s => posInt(s && typeof s === 'object' ? s.id : s) === id);
        if (has) activeOn.push({ actorId: aid });
      }
    }
    if (activeOn.length) warnings.push('activeOn рассчитано по снимку (ходы состояний неизвестны)');
    const currentState = { activeOn: activeOn };

    return entityLib.makeEntity({
      id: id, type: 'state', engine: engine,
      originalName: nm.originalName, localizedName: nm.localizedName,
      description: nm.description,
      icon: iconIdxOf(base),
      image: null,
      parameters: parameters,
      children: children,
      conditions: [],
      unlockRequirements: [],
      currentState: currentState,
      availableActions: [
        { act: 'state.add', label: 'Наложить состояние на персонажа', argsTemplate: { id: 0, stateId: id }, supported: true },
        { act: 'state.remove', label: 'Снять состояние с персонажа', argsTemplate: { id: 0, stateId: id }, supported: true }
      ],
      source: {
        static: 'game', live: '', calculated: false,
        fields: {
          name: 'game', description: 'game', parameters: 'game', children: 'game',
          currentState: 'game', originalData: 'game'
        }
      },
      originalData: originalOfState(base),
      supported: true,
      warnings: warnings
    });
  }

  // ------------------------------------------------------------
  // Сущности: предмет / оружие / броня / класс / общее событие.
  // ------------------------------------------------------------
  function itemEntity(ctx, type, id) {
    const table = type === 'weapon' ? 'weapons' : (type === 'armor' ? 'armors' : 'items');
    const data = statItem(ctx, table, id);
    if (!data) return null;
    const nm = entityLib.locName(ctx, data.name, type + ' #' + id, data.description || '');
    const parameters = [];
    const keys = ['price', 'consumable', 'scope', 'occasion', 'hitType', 'successRate', 'repeats', 'speed', 'tpGain', 'animationId'];
    if (type === 'item') keys.push('itypeId');
    if (type === 'weapon') keys.push('wtypeId');
    if (type === 'armor') keys.push('etypeId');
    for (const k of keys) {
      if (data[k] !== undefined) parameters.push(entityLib.param(k, k, data[k], 'basic'));
    }
    if (type === 'weapon' && data.params) parameters.push(entityLib.param('params', 'params', data.params, 'traits'));
    parameters.push.apply(parameters, damageParams(data.damage));
    const sn = snapItem(ctx, type, id);
    const currentState = {};
    if (sn) {
      const cnt = Math.max(0, Math.floor(Number(sn.count) || 0));
      parameters.push(entityLib.param('count', 'Количество', cnt, 'basic'));
      currentState.count = cnt;
    }
    const children = {};
    const effects = effectsList(data.effects);
    if (effects.length) children.effects = effects;
    const traits = traitsList(data.traits);
    if (traits.length) children.traits = traits;
    const imm = immunitiesList(data.traits, ctx, type, id, data.name);
    if (imm.length) children.immunities = imm;
    return entityLib.makeEntity({
      id: id, type: type, engine: engine,
      originalName: nm.originalName, localizedName: nm.localizedName,
      description: nm.description,
      icon: iconIdxOf(data),
      image: null,
      parameters: parameters,
      children: children,
      conditions: [],
      unlockRequirements: [],
      currentState: currentState,
      availableActions: [
        { act: 'item.set', label: 'Установить количество', argsTemplate: { kind: type, id: id, n: 1 }, supported: true }
      ],
      source: {
        static: 'game', live: sn ? 'game' : '', calculated: false,
        fields: {
          name: 'game', description: 'game', parameters: 'game', children: 'game',
          currentState: sn ? 'game' : 'unknown', originalData: 'game'
        }
      },
      originalData: originalOfItem(type, data),
      supported: true,
      warnings: []
    });
  }

  function classEntity(ctx, id) {
    const data = statItem(ctx, 'classes', id);
    if (!data) return null;
    const nm = entityLib.locName(ctx, data.name, 'Класс #' + id, '');
    const terms = termsOf(ctx);
    const parameters = [];
    if (data.expParams !== undefined) parameters.push(entityLib.param('expParams', 'expParams', data.expParams, 'basic'));
    const children = {};
    const learnings = [];
    for (const l of learningsOfClass(data)) {
      learnings.push({
        level: l.level, skillId: l.skillId, note: l.note,
        skill: skillSummary(ctx, l.skillId, terms)
      });
    }
    if (learnings.length) children.learnings = learnings;
    const traits = traitsList(data.traits);
    if (traits.length) children.traits = traits;
    const imm = immunitiesList(data.traits, ctx, 'class', id, data.name);
    if (imm.length) children.immunities = imm;
    const currentState = {};
    const snap = snapshotOf(ctx);
    if (snap && Array.isArray(snap.actors)) {
      const actors = snap.actors.filter(a => a && posInt(a.classId) === id).map(a => posInt(a.id)).filter(Boolean);
      if (actors.length) currentState.actors = actors;
    }
    return entityLib.makeEntity({
      id: id, type: 'class', engine: engine,
      originalName: nm.originalName, localizedName: nm.localizedName,
      description: '',
      icon: null, image: null,
      parameters: parameters, children: children,
      conditions: [], unlockRequirements: [],
      currentState: currentState,
      availableActions: [],
      source: {
        static: 'game', live: currentState.actors ? 'game' : '', calculated: false,
        fields: {
          name: 'game', parameters: 'game', children: 'game',
          currentState: currentState.actors ? 'game' : 'unknown', originalData: 'game'
        }
      },
      originalData: originalOfClass(data),
      supported: true, warnings: []
    });
  }

  function commonEventEntity(ctx, id) {
    const data = statItem(ctx, 'commonEvents', id);
    if (!data) return null;
    const nm = entityLib.locName(ctx, data.name, 'Общее событие #' + id, '');
    const trigger = Number(data.trigger) || 0;
    const switchId = posInt(data.switchId);
    const parameters = [
      entityLib.param('trigger', 'Триггер', trigger),
      entityLib.param('triggerName', 'Триггер (название)', ceTriggerName(trigger)),
      entityLib.param('commandCount', 'Команд', arr(data.list).length)
    ];
    if (switchId) parameters.push(entityLib.param('switchId', 'Переключатель запуска', switchId));
    if (switchId) parameters.push(entityLib.param('switchName', 'Имя переключателя', switchName(ctx, switchId)));
    const list = arr(data.list);
    const commands = [];
    const MAX_CMD = 500;
    for (let i = 0; i < list.length && i < MAX_CMD; i++) commands.push(previewLib.decodeCommand(list[i], { engine: engine }));
    const children = { commands: commands };
    if (list.length > MAX_CMD) children.commandsTruncated = true;
    const conditions = [];
    if (trigger !== 0 && switchId) {
      const live = liveOf(ctx, {});
      const nmSw = conditionsLib.named({ label: ctx && ctx.label }, switchName(ctx, switchId), 'Переключатель #' + switchId);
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
      id: id, type: 'common_event', engine: engine,
      originalName: nm.originalName, localizedName: nm.localizedName,
      description: '',
      icon: null, image: null,
      parameters: parameters, children: children,
      conditions: conditions, unlockRequirements: conditions,
      currentState: {},
      availableActions: [
        { act: 'common.run', label: 'Запустить общее событие', argsTemplate: { id: id }, supported: true }
      ],
      source: {
        static: 'game', live: conditions.length ? 'game' : '', calculated: false,
        fields: {
          name: 'game', parameters: 'game', children: 'game',
          conditions: conditions.length ? 'calculated' : 'unknown',
          currentState: 'game', originalData: 'game'
        }
      },
      originalData: entityLib.pickOriginal(data, CE_SCALARS, [], {
        commandCount: arr(data.list).length
      }),
      supported: true, warnings: []
    });
  }

  // ------------------------------------------------------------
  // Сущности: переключатель / переменная.
  // ------------------------------------------------------------
  function switchEntity(ctx, type, id) {
    const sys = systemOf(ctx);
    const list = type === 'switch'
      ? (sys && Array.isArray(sys.switches) ? sys.switches : [])
      : (sys && Array.isArray(sys.variables) ? sys.variables : []);
    const sn = type === 'switch' ? snapSwitch(ctx, id) : snapVariable(ctx, id);
    const maxId = Math.max(list.length - 1, sn ? id : 0);
    if (!sn && id > maxId) return null;
    const orig = (list[id] && String(list[id])) || (sn && sn.name ? String(sn.name) : '') ||
      ((type === 'switch' ? 'Переключатель #' : 'Переменная #') + id);
    const nm = entityLib.locName(ctx, orig, orig);
    const parameters = [];
    const currentState = {};
    if (sn) {
      parameters.push(entityLib.param('value', 'Значение', sn.v === undefined ? null : sn.v));
      currentState.value = sn.v === undefined ? null : sn.v;
    }
    parameters.push(entityLib.param('usedIn', 'Источник имени', list[id] ? 'System.json' : (sn ? 'снимок' : '')));
    const act = type === 'switch'
      ? { act: 'switch.set', label: 'Установить переключатель', argsTemplate: { id: id, v: true }, supported: true }
      : { act: 'var.set', label: 'Установить переменную', argsTemplate: { id: id, v: 0 }, supported: true };
    return entityLib.makeEntity({
      id: id, type: type, engine: engine,
      originalName: nm.originalName, localizedName: nm.localizedName,
      description: '',
      icon: null, image: null,
      parameters: parameters, children: {},
      conditions: [], unlockRequirements: [],
      currentState: currentState,
      availableActions: [act],
      source: {
        static: list[id] ? 'game' : '', live: sn ? 'game' : '', calculated: false,
        fields: {
          name: (list[id] || (sn && sn.name)) ? 'game' : 'unknown',
          currentState: sn ? 'game' : 'unknown',
          originalData: list[id] ? 'game' : 'unknown'
        }
      },
      originalData: entityLib.pickOriginal({ id: id, name: orig }, ['id', 'name'], []),
      supported: true,
      warnings: []
    });
  }

  // ------------------------------------------------------------
  // Сущности: карта.
  // ------------------------------------------------------------
  async function mapEntity(ctx, id) {
    const infos = statArr(ctx, 'mapInfos');
    const mi = infos && infos[id] ? infos[id] : null;
    const st = staticsOf(ctx);
    let mapData = null;
    if (st) { try { mapData = st.map(id); } catch (e) { mapData = null; } }
    const snap = snapshotOf(ctx);
    const isCurrent = !!(snap && snapMapId(ctx) === id);
    if (!mi && !mapData && !isCurrent) return null;

    const warnings = [];
    let mapLive = null;
    let idx = null;
    if (isCurrent) {
      mapLive = await loadMapLive(ctx);
      if (mapLive) idx = conditionsLib.mapLiveIndex(mapLive);
      else warnings.push('mapLive недоступен — активные страницы событий рассчитаны по условиям');
    }
    const live = liveOf(ctx, { mapLive: mapLive });
    const origName = (mi && mi.name) || (isCurrent && snap && snap.mapName ? String(snap.mapName) : '') || ('Карта #' + id);
    const nm = entityLib.locName(ctx, origName, origName, '');
    const supported = !!mapData;
    if (!mapData) warnings.push('карта #' + id + ' не читается: Map' + String(id).padStart(3, '0') + '.json не найден или повреждён');

    const parameters = [];
    const width = mapData && mapData.width !== undefined ? mapData.width : (isCurrent && snap ? snap.mapW : null);
    const height = mapData && mapData.height !== undefined ? mapData.height : (isCurrent && snap ? snap.mapH : null);
    if (width !== null && width !== undefined) parameters.push(entityLib.param('width', 'Ширина', width, 'map'));
    if (height !== null && height !== undefined) parameters.push(entityLib.param('height', 'Высота', height, 'map'));
    const tilesetId = mapData && mapData.tilesetId !== undefined ? mapData.tilesetId : null;
    if (tilesetId !== null) parameters.push(entityLib.param('tilesetId', 'Тайлсет', tilesetId, 'map'));
    if (tilesetId !== null) {
      const ts = statArr(ctx, 'tilesets');
      const tsName = ts && ts[tilesetId] && ts[tilesetId].name ? String(ts[tilesetId].name) : '';
      if (tsName) parameters.push(entityLib.param('tilesetName', 'Тайлсет (название)', tsName, 'map'));
    }
    parameters.push(entityLib.param('name', 'Название', origName, 'map'));
    if (mi && mi.order !== undefined) parameters.push(entityLib.param('order', 'Порядок', mi.order, 'map'));
    if (mi && mi.parentId !== undefined) parameters.push(entityLib.param('parentId', 'Родитель', mi.parentId, 'map'));
    parameters.push(entityLib.param('isCurrent', 'Текущая карта', isCurrent, 'map'));
    if (isCurrent && snap && isObj(snap.player)) {
      parameters.push(entityLib.param('player', 'Позиция игрока', { x: snap.player.x, y: snap.player.y }, 'map'));
    }

    const children = {};
    if (mapData) {
      const evs = [];
      const evArr = arr(mapData.events);
      const liveEventsCount = isCurrent
        ? (idx && idx.events && idx.events.size ? idx.events.size : (snap && Array.isArray(snap.mapEvents) ? snap.mapEvents.length : null))
        : null;
      for (let ei = 1; ei < evArr.length; ei++) {
        const ev = evArr[ei];
        if (!isObj(ev)) continue;
        const evId = posInt(ev.id) || ei;
        const pages = arr(ev.pages);
        let activePage = null;
        if (isCurrent) {
          const mlEv = idx ? idx.events.get(evId) : null;
          if (mlEv && mlEv.pageIndex !== null && mlEv.pageIndex !== undefined && mlEv.pageIndex >= 0) {
            activePage = mlEv.pageIndex;
          } else if (pages.length) {
            const sums = pages.map((pg, pi) => ({
              conditions: conditionsLib.parsePageConditions(pg, {
                live: live, mapId: id, eventId: evId, isCurrentMap: true,
                label: ctx && ctx.label, prefix: ''
              })
            }));
            const stt = previewLib.activePageState(sums, live);
            activePage = stt.uncertain ? null : stt.index;
          }
        }
        const evNm = entityLib.locName(ctx, ev.name, 'Событие #' + evId);
        const sum = entityLib.childSummary('event', evId, Object.assign({}, evNm, {
          icon: null,
          subtitle: (ev.x !== undefined ? ev.x : '?') + ', ' + (ev.y !== undefined ? ev.y : '?') + ' · страниц ' + pages.length,
          x: ev.x !== undefined ? ev.x : null,
          y: ev.y !== undefined ? ev.y : null,
          pages: pages.length,
          activePage: isCurrent ? activePage : null
        }));
        evs.push(sum);
      }
      children.events = evs;
      if (isCurrent && liveEventsCount !== null) parameters.push(entityLib.param('liveEvents', 'Живых событий', liveEventsCount, 'map'));
    }

    const currentState = { isCurrentMap: isCurrent };
    if (isCurrent && snap && isObj(snap.player)) currentState.player = { x: snap.player.x, y: snap.player.y };

    return entityLib.makeEntity({
      id: id, type: 'map', engine: engine,
      originalName: nm.originalName, localizedName: nm.localizedName,
      description: '',
      icon: null, image: null,
      parameters: parameters,
      children: children,
      conditions: [], unlockRequirements: [],
      currentState: currentState,
      availableActions: [],
      source: {
        static: (mi || mapData) ? 'game' : '',
        live: isCurrent && (snap || mapLive) ? 'game' : '',
        calculated: false,
        fields: {
          name: (mi && mi.name) ? 'game' : 'unknown',
          parameters: mapData ? 'game' : 'unknown',
          children: mapData ? 'game' : 'unknown',
          currentState: isCurrent ? 'game' : 'unknown',
          originalData: (mi || mapData) ? 'game' : 'unknown'
        }
      },
      originalData: entityLib.pickOriginal(Object.assign({}, mapData || {}, mi || {}, {
        id: id,
        name: origName
      }), ['id', 'name', 'width', 'height', 'tilesetId', 'order', 'parentId'], [], {
        eventCount: mapData ? arr(mapData.events).length : undefined
      }),
      supported: supported,
      warnings: warnings
    });
  }

  // ------------------------------------------------------------
  // Событие (live-координаты/страница — только из mapLive и снимка;
  // inspectCode('event') в игре не поддерживается).
  // ------------------------------------------------------------
  async function eventEntity(ctx, params) {
    const p = params || {};
    const mapId = posInt(p.mapId);
    const eventId = posInt(p.eventId !== undefined ? p.eventId : p.id);
    if (!mapId || !eventId) return null;
    const st = staticsOf(ctx);
    let mapData = null;
    if (st) { try { mapData = st.map(mapId); } catch (e) { mapData = null; } }
    const snap = snapshotOf(ctx);
    const isCurrent = !!(snap && snapMapId(ctx) === mapId);

    if (!mapData) {
      // Карта не читается — честная сущность supported:false без выдумок.
      const warnings = ['карта #' + mapId + ' не читается: Map' + String(mapId).padStart(3, '0') + '.json не найден или повреждён'];
      if (!isCurrent) warnings.push('событие не на текущей карте — живое состояние недоступно');
      const nm = entityLib.locName(ctx, 'Событие #' + eventId, 'Событие #' + eventId, '');
      return entityLib.makeEntity({
        id: eventId, type: 'event', engine: engine,
        originalName: nm.originalName, localizedName: nm.localizedName, description: '',
        icon: null, image: null,
        parameters: [entityLib.param('isCurrentMap', 'Текущая карта', isCurrent)],
        children: { pages: [] },
        conditions: [], unlockRequirements: [],
        currentState: { isCurrentMap: isCurrent },
        availableActions: [],
        source: { static: '', live: '', calculated: false },
        supported: false,
        warnings: warnings
      });
    }
    const evArr = arr(mapData.events);
    const ev = evArr[eventId];
    if (!isObj(ev)) return null;

    let mapLive = null;
    let idx = null;
    let liveEv = null;
    if (isCurrent) {
      mapLive = await loadMapLive(ctx);
      if (mapLive) idx = conditionsLib.mapLiveIndex(mapLive);
      if (idx && idx.events.get(eventId)) liveEv = idx.events.get(eventId);
    }
    const live = liveOf(ctx, { mapLive: mapLive });
    return entityLib.buildEventEntity({
      engine: engine, ctx: ctx, mapId: mapId, eventId: eventId,
      eventData: ev,
      isCurrentMap: isCurrent,
      live: live,
      mapLiveIdx: idx,
      liveEvent: liveEv,
      mapEventSnap: isCurrent ? snapEvent(ctx, eventId) : null,
      warnings: []
    });
  }

  // ------------------------------------------------------------
  // Свежие условия цели (check / activatePlan / activate / savePreset).
  // ------------------------------------------------------------
  function actorLevelConditions(ctx, actorId, level) {
    const actorData = statItem(ctx, 'actors', actorId);
    const snapA = snapActor(ctx, actorId);
    const classId = posInt((snapA && snapA.classId) || (actorData && actorData.classId));
    const classData = statItem(ctx, 'classes', classId);
    const levels = new Map();
    for (const l of learningsOfClass(classData)) {
      if (!levels.has(l.level)) levels.set(l.level, []);
      levels.get(l.level).push(l.skillId);
    }
    const out = [];
    const sorted = Array.from(levels.keys()).sort((a, b) => a - b);
    sorted.forEach((lv, i) => {
      const nm = 'Уровень ≥ ' + lv;
      out.push(conditionsLib.makeCondition({
        id: 'c' + (i + 1), type: 'level', idRef: actorId,
        name: nm, originalName: nm, localizedName: null,
        current: level === null || level === undefined ? null : level,
        required: { min: lv }, operator: 'gte',
        met: (level === null || level === undefined) ? null : (Number(level) >= lv),
        activatable: true,
        action: { act: 'actor.set', args: { id: actorId, field: 'level', v: lv, level: lv } },
        reason: '', source: 'calculated',
        raw: { classId: classId || null, level: lv, skillIds: levels.get(lv) }
      }));
    });
    return out;
  }

  async function conditionsFor(ctx, target) {
    const t = target || {};
    const type = String(t.type || '');
    const id = posInt(t.id);
    if (type === 'event') {
      const mapId = posInt(t.mapId);
      const eventId = posInt(t.eventId !== undefined ? t.eventId : t.id);
      if (!mapId || !eventId) return [];
      const st = staticsOf(ctx);
      let mapData = null;
      if (st) { try { mapData = st.map(mapId); } catch (e) { mapData = null; } }
      if (!mapData) return [];
      const ev = arr(mapData.events)[eventId];
      if (!isObj(ev)) return [];
      const snap = snapshotOf(ctx);
      const isCurrent = !!(snap && snapMapId(ctx) === mapId);
      let mapLive = null;
      if (isCurrent) mapLive = await loadMapLive(ctx);
      const live = liveOf(ctx, { mapLive: mapLive });
      const out = [];
      const pages = arr(ev.pages);
      for (let i = 0; i < pages.length; i++) {
        const conds = conditionsLib.parsePageConditions(pages[i], {
          live: live, mapId: mapId, eventId: eventId, isCurrentMap: isCurrent,
          label: ctx && ctx.label, prefix: 'p' + i + '.'
        });
        for (const c of conds) out.push(c);
      }
      return out;
    }
    if (type === 'actor') {
      if (!id) return [];
      const snapA = snapActor(ctx, id);
      let level = snapA ? intOrNull(snapA.level) : null;
      if (level === null) {
        const insRes = await runInspect(ctx, 'actor', { id: id });
        if (insRes.ok && insRes.result && insRes.result.level !== undefined) level = intOrNull(insRes.result.level);
      }
      return actorLevelConditions(ctx, id, level);
    }
    if (type === 'skill') {
      if (!id) return [];
      return skillRequirementConditions(ctx, id);
    }
    if (type === 'common_event') {
      const data = statItem(ctx, 'commonEvents', id);
      if (!data) return [];
      const trigger = Number(data.trigger) || 0;
      const sw = posInt(data.switchId);
      if (trigger === 0 || !sw) return [];
      const live = liveOf(ctx, {});
      const nm = conditionsLib.named({ label: ctx && ctx.label }, switchName(ctx, sw), 'Переключатель #' + sw);
      const c = conditionsLib.makeCondition(Object.assign({
        id: 'c1', type: 'switch', idRef: sw, operator: 'on', required: { value: true },
        activatable: true, action: { act: 'switch.set', args: { id: sw, v: true } },
        reason: '', source: 'game', raw: { commonEventId: id, trigger: trigger, switchId: sw }
      }, nm));
      const ev = conditionsLib.evalCondition(c, live);
      c.current = ev.current; c.met = ev.met;
      return [c];
    }
    return [];
  }

  // ------------------------------------------------------------
  // Предпросмотр (preview).
  // ------------------------------------------------------------
  async function preview(ctx, params) {
    const p = params || {};
    const mapId = posInt(p.mapId);
    if (!mapId) return { ok: false, status: 'invalid_input', error: 'нужен положительный mapId' };
    const eventId = posInt(p.eventId);
    const st = staticsOf(ctx);
    let mapData = null;
    if (st) { try { mapData = st.map(mapId); } catch (e) { mapData = null; } }
    const infos = statArr(ctx, 'mapInfos');
    const mi = infos && infos[mapId] ? infos[mapId] : null;
    const snap = snapshotOf(ctx);
    const isCurrent = !!(snap && snapMapId(ctx) === mapId);
    if (!mapData && !mi && !isCurrent) {
      return { ok: false, status: 'not_found', error: 'карта #' + mapId + ' не найдена' };
    }
    let mapLive = null;
    let idx = null;
    if (isCurrent) {
      mapLive = await loadMapLive(ctx);
      if (mapLive) idx = conditionsLib.mapLiveIndex(mapLive);
    }
    const live = liveOf(ctx, { mapLive: mapLive });
    const mapNameOrig = (mi && mi.name) || (isCurrent && snap && snap.mapName ? String(snap.mapName) : '') || ('Карта #' + mapId);
    const mapOut = {
      id: mapId,
      name: dispName(ctx, mapNameOrig, 'Карта #' + mapId),
      width: mapData && mapData.width !== undefined ? mapData.width : (isCurrent && snap ? snap.mapW : null),
      height: mapData && mapData.height !== undefined ? mapData.height : (isCurrent && snap ? snap.mapH : null),
      tilesetId: mapData && mapData.tilesetId !== undefined ? mapData.tilesetId : null,
      isCurrent: isCurrent
    };

    const pages = [];
    let activePageIndex = null;
    let activePageUncertain = false; // 0.87-фикс: неизвестное условие (met:null) → индекс не вычисляется
    let liveOut = null;
    let ev = null;
    if (eventId) {
      if (mapData) ev = arr(mapData.events)[eventId];
      if (!isObj(ev)) return { ok: false, status: 'not_found', error: 'событие #' + eventId + ' не найдено на карте #' + mapId };
      const evPages = arr(ev.pages);
      for (let i = 0; i < evPages.length; i++) {
        const sum = previewLib.pageSummary(evPages[i], i, {
          live: live, mapId: mapId, eventId: eventId,
          isCurrentMap: isCurrent, label: ctx && ctx.label, engine: engine
        });
        if (!isCurrent) { sum.conditionsMet = null; sum.isActive = null; }
        pages.push(sum);
      }
      let liveEv = isCurrent ? (idx ? idx.events.get(eventId) || null : null) : null;
      if (isCurrent) {
        const mlEv = idx ? idx.events.get(eventId) : null;
        if (mlEv && mlEv.pageIndex !== null && mlEv.pageIndex !== undefined && mlEv.pageIndex >= 0) {
          activePageIndex = mlEv.pageIndex;
        } else {
          // 0.87-фикс (аудит): activePageIndex молча считал неизвестное условие
          // (met:null) невыполненным → показывал неверную активную страницу.
          // Берём activePageState: при неопределённости индекс = null.
          const stp = pages.length ? previewLib.activePageState(pages, live) : { index: 0, uncertain: false };
          activePageIndex = stp.index;
          activePageUncertain = !!stp.uncertain;
        }
        for (const pg of pages) pg.isActive = (pg.index === activePageIndex);
        const me = snapEvent(ctx, eventId);
        const lx = liveEv && liveEv.x !== null && liveEv.x !== undefined ? liveEv.x
          : (me && me.x !== undefined && me.x !== null ? Number(me.x) : (ev.x !== undefined ? Number(ev.x) : null));
        const ly = liveEv && liveEv.y !== null && liveEv.y !== undefined ? liveEv.y
          : (me && me.y !== undefined && me.y !== null ? Number(me.y) : (ev.y !== undefined ? Number(ev.y) : null));
        liveOut = {
          pageIndex: activePageIndex,
          pageUncertain: activePageUncertain,
          x: lx, y: ly,
          direction: liveEv && liveEv.direction !== undefined ? liveEv.direction : null,
          erased: liveEv && liveEv.erased !== undefined && liveEv.erased !== null ? !!liveEv.erased
            : (me && me.erased !== undefined ? !!me.erased : null)
        };
      }
    }
    const player = (isCurrent && snap && isObj(snap.player)) ? { x: snap.player.x, y: snap.player.y } : null;
    return {
      ok: true,
      mode: 'preview',
      note: 'Предпросмотр: скрипты не исполняются, изменения в игре не вносятся.' +
        (eventId ? '' : ' Событие не выбрано (eventId не указан).'),
      map: mapOut,
      pages: pages,
      activePageIndex: activePageIndex,
      player: player,
      live: liveOut,
      simulation: {
        safeCommandsOnly: true,
        runnable: isCurrent && !!eventId,
        act: 'map.eventStart'
      }
    };
  }

  // ------------------------------------------------------------
  // Связи (relations).
  // ------------------------------------------------------------
  function makeInfo(ctx, extra) {
    const ex = extra || {};
    return (type, id) => {
      const n = posInt(id);
      if (!n) return null;
      switch (type) {
        case 'switch':
          return { key: rel.nodeKey('switch', n), type: 'switch', id: n, name: dispName(ctx, switchName(ctx, n), 'Переключатель #' + n) };
        case 'variable':
          return { key: rel.nodeKey('variable', n), type: 'variable', id: n, name: dispName(ctx, variableName(ctx, n), 'Переменная #' + n) };
        case 'item':
        case 'weapon':
        case 'armor': {
          const cnst = type === 'item' ? 'Предмет' : (type === 'weapon' ? 'Оружие' : 'Броня');
          return { key: rel.nodeKey(type, n), type: type, id: n, name: dispName(ctx, itemName(ctx, type, n), cnst + ' #' + n) };
        }
        case 'actor':
          return { key: rel.nodeKey('actor', n), type: 'actor', id: n, name: dispName(ctx, actorName(ctx, n), 'Персонаж #' + n) };
        case 'skill':
          return { key: rel.nodeKey('skill', n), type: 'skill', id: n, name: dispName(ctx, skillName(ctx, n), 'Навык #' + n) };
        case 'state':
          return { key: rel.nodeKey('state', n), type: 'state', id: n, name: dispName(ctx, stateName(ctx, n), 'Состояние #' + n) };
        case 'class':
          return { key: rel.nodeKey('class', n), type: 'class', id: n, name: dispName(ctx, className(ctx, n), 'Класс #' + n) };
        case 'common_event':
          return { key: rel.nodeKey('common_event', n), type: 'common_event', id: n, name: dispName(ctx, commonEventName(ctx, n), 'Общее событие #' + n) };
        case 'map':
          return { key: rel.nodeKey('map', n), type: 'map', id: n, name: dispName(ctx, mapName(ctx, n), 'Карта #' + n) };
        default:
          return null;
      }
    };
  }

  function eventInfoFor(ctx, mapId, eventId) {
    const st = staticsOf(ctx);
    let md = null;
    if (st) { try { md = st.map(mapId); } catch (e) { md = null; } }
    const ev = md ? arr(md.events)[eventId] : null;
    const orig = (ev && ev.name) ? String(ev.name) : ('Событие #' + eventId);
    const mapOrig = mapName(ctx, mapId);
    const node = {
      key: rel.nodeKey('event', eventId, mapId), type: 'event', id: eventId, mapId: mapId,
      name: dispName(ctx, orig, 'Событие #' + eventId), status: ''
    };
    const mapNode = { key: rel.nodeKey('map', mapId), type: 'map', id: mapId, name: dispName(ctx, mapOrig, 'Карта #' + mapId) };
    return { node: node, mapNode: mapNode };
  }

  function addRefs(ctx, graph, fromKey, refs, info) {
    // ссылки на карты и общие события резолвим тем же info
    rel.addRefEdges(graph, fromKey, refs, info);
  }

  async function relations(ctx, params) {
    const p = params || {};
    const type = String(p.type || '');
    const id = posInt(p.id);
    const st = staticsOf(ctx);
    const snap = snapshotOf(ctx);
    const terms = termsOf(ctx);

    if (type === 'event') {
      const mapId = posInt(p.mapId);
      const eventId = posInt(p.eventId !== undefined ? p.eventId : p.id);
      if (!mapId || !eventId) return { ok: false, status: 'invalid_input', error: 'нужен mapId и eventId' };
      let md = null;
      if (st) { try { md = st.map(mapId); } catch (e) { md = null; } }
      if (!md) return { ok: false, status: 'not_found', error: 'карта #' + mapId + ' не читается' };
      const ev = arr(md.events)[eventId];
      if (!isObj(ev)) return { ok: false, status: 'not_found', error: 'событие #' + eventId + ' не найдено на карте #' + mapId };
      const isCurrent = !!(snap && snapMapId(ctx) === mapId);
      let mapLive = null;
      if (isCurrent) mapLive = await loadMapLive(ctx);
      const live = liveOf(ctx, { mapLive: mapLive });
      const rootKey = rel.nodeKey('event', eventId, mapId);
      const graph = new rel.Graph(rootKey);
      const info = makeInfo(ctx, { mapId: mapId });
      const evInfo = eventInfoFor(ctx, mapId, eventId);
      graph.node(rootKey, Object.assign({}, evInfo.node, { status: isCurrent ? 'active' : '' }));
      graph.node(evInfo.mapNode.key, evInfo.mapNode);
      graph.edge(rootKey, evInfo.mapNode.key, 'on_map', 'exact', 'на карте');
      const pages = arr(ev.pages);
      for (let i = 0; i < pages.length; i++) {
        const pg = pages[i];
        if (!isObj(pg)) continue;
        const conds = conditionsLib.parsePageConditions(pg, {
          live: live, mapId: mapId, eventId: eventId, isCurrentMap: isCurrent,
          label: ctx && ctx.label, prefix: 'p' + i + '.'
        });
        rel.addConditionEdges(graph, rootKey, conds, info);
        const refs = conditionsLib.parseCommands(arr(pg.list), { mapId: mapId, eventId: eventId })
          .filter(r => r.type !== 'self_switch');
        addRefs(ctx, graph, rootKey, refs, info);
        // Явные вызовы общих событий и переходы на карты — реальные ссылки.
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'map') {
      if (!id) return { ok: false, status: 'invalid_input', error: 'нужен id' };
      const rootKey = rel.nodeKey('map', id);
      const graph = new rel.Graph(rootKey);
      const info = makeInfo(ctx);
      graph.node(rootKey, { type: 'map', id: id, name: dispName(ctx, mapName(ctx, id), 'Карта #' + id) });
      let md = null;
      if (st) { try { md = st.map(id); } catch (e) { md = null; } }
      if (md) {
        const isCurrent = !!(snap && snapMapId(ctx) === id);
        const live = liveOf(ctx, { mapLive: isCurrent ? await loadMapLive(ctx) : null });
        const evs = arr(md.events);
        for (let ei = 1; ei < evs.length; ei++) {
          const ev = evs[ei];
          if (!isObj(ev)) continue;
          const evId = posInt(ev.id) || ei;
          const ei2 = eventInfoFor(ctx, id, evId);
          graph.node(ei2.node.key, ei2.node);
          graph.edge(rootKey, ei2.node.key, 'on_map', 'exact', 'событие на карте');
          for (let pi = 0; pi < arr(ev.pages).length; pi++) {
            const pg = arr(ev.pages)[pi];
            if (!isObj(pg)) continue;
            const conds = conditionsLib.parsePageConditions(pg, {
              live: live, mapId: id, eventId: evId, isCurrentMap: isCurrent,
              label: ctx && ctx.label, prefix: 'p' + pi + '.'
            });
            rel.addConditionEdges(graph, ei2.node.key, conds, info);
            const refs = conditionsLib.parseCommands(arr(pg.list), { mapId: id, eventId: evId })
              .filter(r => r.type !== 'self_switch');
            addRefs(ctx, graph, ei2.node.key, refs, info);
          }
        }
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'skill') {
      if (!id) return { ok: false, status: 'invalid_input', error: 'нужен id' };
      const rootKey = rel.nodeKey('skill', id);
      const graph = new rel.Graph(rootKey);
      const info = makeInfo(ctx);
      const d = statItem(ctx, 'skills', id);
      if (!d && !snap) return { ok: false, status: 'not_found', error: 'навык #' + id + ' не найден' };
      graph.node(rootKey, { type: 'skill', id: id, name: dispName(ctx, (d && d.name) || '', 'Навык #' + id) });
      for (const e of arr(d && d.effects)) {
        if (!e || Number(e.code) !== 21) continue;
        const sid = posInt(e.dataId);
        if (!sid) continue;
        const stInfo = info('state', sid);
        if (!stInfo) continue;
        graph.node(stInfo.key, stInfo);
        graph.edge(rootKey, stInfo.key, 'adds_state', 'exact', 'накладывает состояние');
      }
      // Классы, которые учат навык (learnings + traits code 43).
      const classes = statArr(ctx, 'classes');
      if (classes) {
        for (let ci = 1; ci < classes.length; ci++) {
          const c = classes[ci];
          if (!isObj(c)) continue;
          const lvls = [];
          for (const l of arr(c.learnings)) if (l && posInt(l.skillId) === id) {
            const lv = intOrNull(l.level);
            if (lv !== null && lvls.indexOf(lv) < 0) lvls.push(lv);
          }
          let viaTrait = false;
          for (const t of arr(c.traits)) if (t && Number(t.code) === 43 && posInt(t.dataId) === id) viaTrait = true;
          if (!lvls.length && !viaTrait) continue;
          const cInfo = info('class', ci);
          if (!cInfo) continue;
          graph.node(cInfo.key, cInfo);
          const label = lvls.length ? ('учит навыку на уровне ' + lvls.join(', ')) : 'учит навыку (особенность)';
          graph.edge(cInfo.key, rootKey, 'teaches', 'exact', label);
        }
      }
      // Актёры, знающие навык (по снимку). Совпадение по имени — assumed.
      if (snap && Array.isArray(snap.actors)) {
        for (const hit of snapshotActorsWithSkillInfo(ctx, id)) {
          const aInfo = info('actor', hit.actorId);
          if (!aInfo) continue;
          graph.node(aInfo.key, aInfo);
          const cert = hit.certainty === 'assumed' ? 'assumed' : 'exact';
          graph.edge(aInfo.key, rootKey, 'uses_skill', cert,
            cert === 'assumed' ? 'знает навык (сопоставление по имени)' : 'знает навык');
        }
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'state') {
      if (!id) return { ok: false, status: 'invalid_input', error: 'нужен id' };
      const rootKey = rel.nodeKey('state', id);
      const graph = new rel.Graph(rootKey);
      const info = makeInfo(ctx);
      const d = statItem(ctx, 'states', id);
      if (!d && !snap) return { ok: false, status: 'not_found', error: 'состояние #' + id + ' не найдено' };
      graph.node(rootKey, { type: 'state', id: id, name: dispName(ctx, (d && d.name) || '', 'Состояние #' + id) });
      for (const [table, tp] of [['skills', 'skill'], ['items', 'item'], ['weapons', 'weapon'], ['armors', 'armor']]) {
        const listName = table;
        const list = statArr(ctx, listName);
        if (!list) continue;
        for (let i = 1; i < list.length; i++) {
          const it = list[i];
          if (!isObj(it)) continue;
          const has = arr(it.effects).some(e => e && Number(e.code) === 21 && posInt(e.dataId) === id);
          if (!has) continue;
          const ti = info(tp, i);
          if (!ti) continue;
          graph.node(ti.key, ti);
          graph.edge(ti.key, rootKey, 'adds_state', 'exact', 'накладывает состояние');
        }
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'switch' || type === 'variable' || type === 'item' || type === 'weapon' || type === 'armor') {
      if (!id) return { ok: false, status: 'invalid_input', error: 'нужен id' };
      const rootKey = rel.nodeKey(type, id);
      const graph = new rel.Graph(rootKey);
      const info = makeInfo(ctx);
      graph.node(rootKey, Object.assign({ type: type, id: id }, { name: info(type, id).name }));
      // Сам предмет/оружие/броня может накладывать состояние (эффект 21).
      if (type === 'item' || type === 'weapon' || type === 'armor') {
        const table = type === 'weapon' ? 'weapons' : (type === 'armor' ? 'armors' : 'items');
        const d = statItem(ctx, table, id);
        for (const e of arr(d && d.effects)) {
          if (!e || Number(e.code) !== 21) continue;
          const sid = posInt(e.dataId);
          if (!sid) continue;
          const si = info('state', sid);
          if (!si) continue;
          graph.node(si.key, si);
          graph.edge(rootKey, si.key, 'adds_state', 'exact', 'накладывает состояние');
        }
      }
      const usages = st ? st.usages(type, id) : [];
      for (const u of usages) {
        if (!u) continue;
        if (u.commonEventId) {
          const cei = info('common_event', u.commonEventId);
          if (!cei) continue;
          graph.node(cei.key, cei);
          const itemLike = (type === 'item' || type === 'weapon' || type === 'armor');
          const kind = (u.kind === 'command' && itemLike && u.op === 'inc' && Number(u.via) !== 111) ? 'grants_item' : (u.kind === 'page_condition' ? 'page_condition' : 'command');
          graph.edge(cei.key, rootKey, kind, 'exact', refEdgeLabel(u));
          continue;
        }
        if (u.mapId && u.eventId) {
          const ei = eventInfoFor(ctx, u.mapId, u.eventId);
          graph.node(ei.node.key, ei.node);
          const itemLike = (type === 'item' || type === 'weapon' || type === 'armor');
          const kind = (u.kind === 'page_condition') ? 'page_condition'
            : ((itemLike && u.op === 'inc' && Number(u.via) !== 111) ? 'grants_item' : 'command');
          graph.edge(ei.node.key, rootKey, kind, 'exact', refEdgeLabel(u));
        }
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'actor') {
      if (!id) return { ok: false, status: 'invalid_input', error: 'нужен id' };
      const rootKey = rel.nodeKey('actor', id);
      const graph = new rel.Graph(rootKey);
      const info = makeInfo(ctx);
      const actorData = statItem(ctx, 'actors', id);
      const snapA = snapActor(ctx, id);
      if (!actorData && !snapA) return { ok: false, status: 'not_found', error: 'персонаж #' + id + ' не найден' };
      graph.node(rootKey, { type: 'actor', id: id, name: dispName(ctx, (actorData && actorData.name) || (snapA && snapA.name) || '', 'Персонаж #' + id) });
      const classId = posInt((snapA && snapA.classId) || (actorData && actorData.classId));
      const classData = statItem(ctx, 'classes', classId);
      const known = new Map(); // skillId -> 'exact' | 'assumed'
      if (snapA && Array.isArray(snapA.skills)) {
        const skillsList = statArr(ctx, 'skills');
        const findByName = (name) => {
          if (!skillsList) return 0;
          for (const s of skillsList) if (s && String(s.name) === name) return posInt(s.id);
          return 0;
        };
        for (const ref of snapA.skills) {
          let sid = 0;
          let cert = 'exact';
          if (typeof ref === 'number' || (typeof ref === 'string' && /^\d+$/.test(ref))) sid = posInt(ref);
          else if (typeof ref === 'string') {
            sid = findByName(ref);
            // Совпадение имени в снимке — эвристика, не exact.
            if (sid) cert = 'assumed';
          } else if (isObj(ref)) {
            if (ref.id !== undefined) sid = posInt(ref.id);
            else if (ref.skillId !== undefined) sid = posInt(ref.skillId);
            else if (ref.name) {
              sid = findByName(String(ref.name));
              if (sid) cert = 'assumed';
            }
          }
          if (!sid) continue;
          const prev = known.get(sid);
          if (!prev || (prev === 'assumed' && cert === 'exact')) known.set(sid, cert);
        }
      }
      for (const [sid, cert] of known) {
        const si = info('skill', sid);
        if (!si) continue;
        graph.node(si.key, si);
        graph.edge(rootKey, si.key, 'uses_skill', cert === 'assumed' ? 'assumed' : 'exact',
          cert === 'assumed' ? 'знает навык (сопоставление по имени)' : 'знает навык');
      }
      for (const l of learningsOfClass(classData)) {
        if (known.has(l.skillId)) continue;
        const si = info('skill', l.skillId);
        if (!si) continue;
        graph.node(si.key, si);
        graph.edge(rootKey, si.key, 'learn_requires', 'exact', 'изучается классом на уровне ' + l.level);
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'class') {
      if (!id) return { ok: false, status: 'invalid_input', error: 'нужен id' };
      const rootKey = rel.nodeKey('class', id);
      const graph = new rel.Graph(rootKey);
      const info = makeInfo(ctx);
      const c = statItem(ctx, 'classes', id);
      if (!c) return { ok: false, status: 'not_found', error: 'класс #' + id + ' не найден' };
      graph.node(rootKey, { type: 'class', id: id, name: dispName(ctx, c.name, 'Класс #' + id) });
      let n = 0;
      for (const l of learningsOfClass(c)) {
        const si = info('skill', l.skillId);
        if (!si) continue;
        graph.node(si.key, si);
        graph.edge(rootKey, si.key, 'teaches', 'exact', 'уровень ' + l.level);
        n++;
      }
      for (const t of arr(c.traits)) {
        if (!t || Number(t.code) !== 43) continue;
        const sid = posInt(t.dataId);
        if (!sid) continue;
        const si = info('skill', sid);
        if (!si) continue;
        graph.node(si.key, si);
        graph.edge(rootKey, si.key, 'teaches', 'exact', 'особенность «добавить навык»');
        n++;
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    if (type === 'common_event') {
      if (!id) return { ok: false, status: 'invalid_input', error: 'нужен id' };
      const rootKey = rel.nodeKey('common_event', id);
      const graph = new rel.Graph(rootKey);
      const info = makeInfo(ctx);
      const ce = statItem(ctx, 'commonEvents', id);
      if (!ce) return { ok: false, status: 'not_found', error: 'общее событие #' + id + ' не найдено' };
      graph.node(rootKey, { type: 'common_event', id: id, name: dispName(ctx, ce.name, 'Общее событие #' + id) });
      const trigger = Number(ce.trigger) || 0;
      const sw = posInt(ce.switchId);
      if (trigger !== 0 && sw) {
        const si = info('switch', sw);
        if (si) {
          graph.node(si.key, si);
          graph.edge(rootKey, si.key, 'page_condition', 'exact', 'переключатель запуска');
        }
      }
      const refs = conditionsLib.parseCommands(arr(ce.list), {}).filter(r => r.type !== 'self_switch');
      addRefs(ctx, graph, rootKey, refs, info);
      // Кто вызывает общее событие (команда 117).
      const callers = st ? st.usages('common_event', id) : [];
      for (const u of callers) {
        if (!u || !u.mapId || !u.eventId) continue;
        const ei = eventInfoFor(ctx, u.mapId, u.eventId);
        graph.node(ei.node.key, ei.node);
        graph.edge(ei.node.key, rootKey, 'command', 'exact', 'команда #' + (u.via || 117) + ': вызов общего события');
      }
      return Object.assign({ ok: true }, graph.toJSON());
    }
    return { ok: false, status: 'invalid_input', error: 'неизвестный type: ' + type };
  }

  function refEdgeLabel(u) {
    if (u.kind === 'page_condition') return 'условие страницы';
    const via = u.via ? ('#' + u.via) : '';
    const itemLike = (u.op !== undefined && (u.via === 126 || u.via === 127 || u.via === 128));
    if (itemLike) return 'команда ' + via + (u.op === 'dec' ? ': изъятие' : ': выдача предмета');
    if (u.via === 111) return 'команда #111: условие ветвления';
    if (u.via === 121) return 'команда #121: переключатель';
    if (u.via === 122) return 'команда #122: переменная';
    if (u.via === 201) return 'команда #201: переход на карту';
    if (u.via === 313) return 'команда #313: состояние';
    if (u.via === 318) return 'команда #318: навык';
    return 'команда ' + via;
  }

  // ------------------------------------------------------------
  // Живое состояние события для recheck runEvent.
  // ------------------------------------------------------------
  async function liveEvent(ctx, mapId, eventId) {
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
    if (out.pageIndex === null) {
      // inspectCode('event') в игре не поддерживается — только mapLive и снимок.
      const me0 = snapEvent(ctx, eventId);
      if (me0) {
        if (me0.pageIndex !== undefined && me0.pageIndex !== null) out.pageIndex = intOrNull(me0.pageIndex);
        if (out.erased === null && me0.erased !== undefined) out.erased = !!me0.erased;
      }
    }
    const me = snapEvent(ctx, eventId);
    if (me) {
      if (out.x === null && me.x !== undefined && me.x !== null) out.x = numOrNull(me.x);
      if (out.y === null && me.y !== undefined && me.y !== null) out.y = numOrNull(me.y);
    }
    return out;
  }

  return {
    engine: engine,
    capabilities: capabilities,
    list: list,
    entity: async function entity(ctx, params) {
      const p = params || {};
      const type = String(p.type || '');
      const id = posInt(p.id);
      switch (type) {
        case 'actor': return await actorEntity(ctx, id);
        case 'skill': return await skillEntity(ctx, id);
        case 'state': return await stateEntity(ctx, id);
        case 'item': return itemEntity(ctx, 'item', id);
        case 'weapon': return itemEntity(ctx, 'weapon', id);
        case 'armor': return itemEntity(ctx, 'armor', id);
        case 'class': return classEntity(ctx, id);
        case 'common_event': return commonEventEntity(ctx, id);
        case 'switch': return switchEntity(ctx, 'switch', id);
        case 'variable': return switchEntity(ctx, 'variable', id);
        case 'map': return await mapEntity(ctx, posInt(p.mapId) || id);
        case 'event': return await eventEntity(ctx, p);
        default: return null;
      }
    },
    relations: relations,
    preview: preview,
    conditionsFor: conditionsFor,
    liveEvent: liveEvent
  };
}

module.exports = makeMvAdapter('mv');
module.exports.makeMvAdapter = makeMvAdapter;
