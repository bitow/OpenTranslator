'use strict';
// ============================================================
// OpenTranslator 0.90 — «Почему недоступно?» инспектора (§4.2, §5.2).
//
// Объясняет условия страниц событий карты: met только true/false/null,
// класс данных game/calculated/unknown, блокеры (switch/variable/
// self_switch/item/actor/gold) с декларативным действием, неизвестные
// поля (скрипты и непроверяемые значения) — НЕ угадываются. Активная
// страница берётся из mapLive (приоритетнее расчёта), вердикт события —
// по активной странице. Ничего не исполняет и не меняет игру.
// ============================================================
const posInt = require('./conditions').posInt;

function str(v) { return (v === null || v === undefined) ? '' : String(v); }

function unknownText(c, rawConds) {
  const f = (c && c.raw && c.raw.field) ? String(c.raw.field) : 'script';
  let text = '';
  if (rawConds && typeof rawConds === 'object') {
    if (f === 'script' || f === 'scriptValid') {
      const s = rawConds.script;
      if (typeof s === 'string' && s) text = s;
      else if (s && typeof s === 'object') {
        try { text = JSON.stringify(s); } catch (e) { text = ''; }
      }
      if (!text && rawConds.scriptValid && !rawConds.script) text = 'скриптовое условие страницы (текст недоступен)';
    }
    if (!text && rawConds[f] !== undefined && rawConds[f] !== null) {
      const v = rawConds[f];
      text = (v && typeof v === 'object') ? '[object]' : String(v);
    }
  }
  if (!text && c && c.raw && c.raw.value !== undefined && c.raw.value !== null) text = String(c.raw.value);
  if (!text) text = f;
  return text.slice(0, 200);
}

function unavailableText(c, snapMissing) {
  if (c.type === 'self_switch' && c.reason === 'not_current_map') {
    return 'самопереключатель недоступен: событие не на текущей карте';
  }
  if (c.reason === 'require_game_event') return 'условие требует выполнения в игре';
  if (snapMissing) return 'нет живого снимка игры — значение не проверено';
  return 'значение недоступно в живом состоянии';
}

// Сырые условия страниц MV/MZ (для текста скриптов).
function rawPagesOf(ctx, engine, mapId, eventId) {
  if (engine !== 'mv' && engine !== 'mz') return null;
  const st = ctx && ctx.statics;
  if (!st || typeof st.map !== 'function') return null;
  try {
    const md = st.map(posInt(mapId));
    const ev = md && Array.isArray(md.events) ? md.events[posInt(eventId)] : null;
    return (ev && Array.isArray(ev.pages)) ? ev.pages : null;
  } catch (e) { return null; }
}

function rawCondOf(page) {
  if (!page || typeof page !== 'object') return null;
  if (page.conditions && typeof page.conditions === 'object') return page.conditions;
  if (page.condition && typeof page.condition === 'object') return page.condition;
  return null;
}

function blockerBrief(b) {
  return {
    kind: b.kind, id: b.id, name: b.name,
    current: b.current, required: b.required,
    activatable: !!b.activatable, action: b.action || null
  };
}

function summarize(w) {
  const pages = Array.isArray(w.pages) ? w.pages : [];
  let blockers = [];
  let unknownCount = 0;
  const cur = (w.currentPage !== null && w.currentPage !== undefined && pages[w.currentPage])
    ? pages[w.currentPage] : null;
  if (cur) {
    blockers = cur.blockers.map(blockerBrief);
    unknownCount = cur.unknown.length;
  } else {
    const seen = new Set();
    for (const pg of pages) {
      for (const b of pg.blockers) {
        const k = b.kind + '|' + b.id + '|' + JSON.stringify(b.required);
        if (seen.has(k)) continue;
        seen.add(k);
        blockers.push(blockerBrief(b));
      }
      unknownCount += pg.unknown.length;
    }
  }
  return { blockers: blockers, unknownCount: unknownCount };
}

// Разбор условий одной страницы предпросмотра в модель why (§4.2).
function explainPage(pp, index, rawPage, snapMissing) {
  const condsRaw = Array.isArray(pp && pp.conditions) ? pp.conditions : [];
  const rawConds = rawCondOf(rawPage);
  const conditions = [];
  const blockers = [];
  const unknown = [];
  for (const c of condsRaw) {
    if (!c) continue;
    const cls = (c.type === 'unknown') ? 'unknown' : ((c.source === 'calculated') ? 'calculated' : 'game');
    const met = (c.met === true || c.met === false) ? c.met : null;
    let reason = '';
    if (cls === 'unknown') reason = 'script_not_evaluated';
    else if (met === null) reason = str(c.reason) || (snapMissing ? 'no_live_state' : 'value_unavailable');
    else reason = str(c.reason);
    const action = (c.action && typeof c.action === 'object' && c.action.act) ? c.action : null;
    const condOut = {
      id: str(c.id),
      type: str(c.type || 'unknown'),
      idRef: (c.idRef === undefined) ? null : c.idRef,
      name: str(c.name),
      originalName: str(c.originalName !== undefined ? c.originalName : c.name),
      localizedName: (c.localizedName === undefined) ? null : c.localizedName,
      current: (c.current === undefined) ? null : c.current,
      required: (c.required === undefined) ? null : c.required,
      operator: str(c.operator),
      met: met,
      class: cls,
      blocking: met === false,
      reason: reason,
      activatable: !!c.activatable,
      action: action
    };
    conditions.push(condOut);
    if (met === false) {
      blockers.push({
        kind: (c.type === 'weapon' || c.type === 'armor') ? 'item' : str(c.type || 'unknown'),
        id: (c.idRef === undefined) ? null : c.idRef,
        name: str(c.name),
        current: (c.current === undefined) ? null : c.current,
        required: (c.required === undefined) ? null : c.required,
        operator: str(c.operator),
        activatable: !!c.activatable,
        action: action,
        conditionId: condOut.id
      });
    }
    if (cls === 'unknown') {
      const field0 = (c.raw && c.raw.field) ? String(c.raw.field) : 'script';
      unknown.push({
        field: field0 === 'scriptValid' ? 'script' : field0,
        text: unknownText(c, rawConds)
      });
    } else if (met === null) {
      unknown.push({ field: str(c.type || 'unknown'), text: unavailableText(c, snapMissing) });
    }
  }
  const verdict = blockers.length ? 'blocked' : (unknown.length ? 'unknown' : 'available');
  return {
    index: index, verdict: verdict, active: null,
    conditions: conditions, blockers: blockers, unknown: unknown
  };
}

// Объяснение одного события: {ctx, adapter, engine, mapId, eventId, page?}.
async function explainEvent(o) {
  const opt = o || {};
  const ctx = opt.ctx;
  const adapter = opt.adapter;
  const engine = str(opt.engine);
  const mapId = posInt(opt.mapId);
  const eventId = posInt(opt.eventId);
  if (!mapId || !eventId) return { ok: false, status: 'invalid_input', error: 'нужны mapId и eventId' };
  if (!adapter || typeof adapter.preview !== 'function') {
    return { ok: false, status: 'unsupported', error: 'предпросмотр не поддерживается движком' };
  }
  let prev = null;
  try { prev = await adapter.preview(ctx, { mapId: mapId, eventId: eventId }); }
  catch (e) { return { ok: false, status: 'error', error: str(e && e.message ? e.message : e) }; }
  if (!prev || prev.ok === false) {
    return prev || { ok: false, status: 'error', error: 'предпросмотр недоступен' };
  }
  const isCurrentMap = !!(prev.map && prev.map.isCurrent);
  const snapMissing = !(ctx && ctx.snap);
  const rawPages = rawPagesOf(ctx, engine, mapId, eventId);
  const prevPages = Array.isArray(prev.pages) ? prev.pages : [];
  const pages = [];
  for (let i = 0; i < prevPages.length; i++) {
    pages.push(explainPage(prevPages[i], i, rawPages ? rawPages[i] : null, snapMissing));
  }
  let currentPage = null;
  let pageUncertain = false;
  if (isCurrentMap) {
    if (pages.length) {
      if (typeof prev.activePageIndex === 'number' && prev.activePageIndex >= 0 && prev.activePageIndex < pages.length) {
        currentPage = prev.activePageIndex;
      } else {
        currentPage = null;
        pageUncertain = true;
      }
    }
  }
  if (prev.live && prev.live.pageUncertain) pageUncertain = true;
  for (const pg of pages) pg.active = (currentPage === null) ? null : (pg.index === currentPage);

  let verdict;
  if (!pages.length) verdict = 'available';
  else if (currentPage !== null && pages[currentPage]) verdict = pages[currentPage].verdict;
  else if (pages.some(p => p.verdict === 'available')) verdict = 'available';
  else if (pages.every(p => p.verdict === 'blocked')) verdict = 'blocked';
  else verdict = 'unknown';

  let pageIdx = null;
  if (opt.page !== undefined && opt.page !== null && opt.page !== '') {
    const pn = Number(opt.page);
    if (!Number.isInteger(pn) || pn < 0 || pn >= pages.length) {
      return { ok: false, status: 'invalid_input', error: 'page вне диапазона страниц события' };
    }
    pageIdx = pn;
    verdict = pages[pageIdx].verdict;
  }

  const out = {
    ok: true, mapId: mapId, eventId: eventId, verdict: verdict,
    currentPage: currentPage, pages: pages, isCurrentMap: isCurrentMap
  };
  if (pageUncertain) out.pageUncertain = true;
  if (pageIdx !== null) out.page = pageIdx;
  return out;
}

// Список событий карты: [{eventId, name, originalName, x, y, activePage}].
async function listMapEvents(ctx, adapter, engine, mapId) {
  const mid = posInt(mapId);
  if (adapter && typeof adapter.entity === 'function') {
    let ent = null;
    try { ent = await adapter.entity(ctx, { type: 'map', id: mid, mapId: mid }); } catch (e) { ent = null; }
    const evs = ent && ent.children && Array.isArray(ent.children.events) ? ent.children.events : null;
    if (evs) {
      const out = [];
      for (const e of evs) {
        if (!e) continue;
        const id = posInt(e.id);
        if (!id) continue;
        out.push({
          eventId: id,
          name: str(e.name || e.originalName || ('Событие #' + id)),
          originalName: str(e.originalName || e.name),
          x: (e.x === undefined) ? null : e.x,
          y: (e.y === undefined) ? null : e.y,
          activePage: (e.activePage === undefined) ? null : e.activePage
        });
      }
      out.sort((a, b) => a.eventId - b.eventId);
      return { ok: true, events: out };
    }
  }
  // Запасной путь: статика MV/MZ.
  const st = ctx && ctx.statics;
  let md = null;
  if (st && typeof st.map === 'function') {
    try { md = st.map(mid); } catch (e) { md = null; }
  }
  if (md && Array.isArray(md.events)) {
    const out = [];
    for (let i = 1; i < md.events.length; i++) {
      const ev = md.events[i];
      if (!ev || typeof ev !== 'object') continue;
      const id = posInt(ev.id) || i;
      out.push({
        eventId: id, name: str(ev.name || ('Событие #' + id)), originalName: str(ev.name),
        x: (ev.x === undefined) ? null : ev.x, y: (ev.y === undefined) ? null : ev.y,
        activePage: null
      });
    }
    out.sort((a, b) => a.eventId - b.eventId);
    return { ok: true, events: out };
  }
  return { ok: false, status: 'not_found', error: 'карта #' + mid + ' не найдена или события недоступны' };
}

// why: одно событие (eventId) или все события карты.
async function why(o) {
  const opt = o || {};
  const mapId = posInt(opt.mapId);
  if (!mapId) return { ok: false, status: 'invalid_input', error: 'нужен положительный целый mapId' };
  if (!opt.adapter || typeof opt.adapter.preview !== 'function') {
    return { ok: false, status: 'unsupported', error: 'предпросмотр не поддерживается движком' };
  }
  const eventId = posInt(opt.eventId);
  if (eventId) return explainEvent(opt);
  const listRes = await listMapEvents(opt.ctx, opt.adapter, opt.engine, mapId);
  if (!listRes.ok) return listRes;
  const events = [];
  for (const ev of listRes.events) {
    const w = await explainEvent({
      ctx: opt.ctx, adapter: opt.adapter, engine: opt.engine,
      mapId: mapId, eventId: ev.eventId, page: opt.page
    });
    if (w && w.ok) {
      w.name = ev.name;
      w.x = ev.x;
      w.y = ev.y;
      events.push(w);
    } else if (w && w.status === 'unsupported') {
      return w;
    }
  }
  let verdict = 'unknown';
  if (events.length && events.every(e => e.verdict === 'available')) verdict = 'available';
  else if (events.length && events.every(e => e.verdict === 'blocked')) verdict = 'blocked';
  else if (events.some(e => e.verdict === 'available')) verdict = 'available';
  return {
    ok: true, mapId: mapId, eventId: null, verdict: verdict,
    currentPage: null, pages: [], events: events
  };
}

// why-map: сводка по событиям карты с only/limit/offset.
async function whyMap(o) {
  const opt = o || {};
  const mapId = posInt(opt.mapId);
  if (!mapId) return { ok: false, status: 'invalid_input', error: 'нужен положительный целый mapId' };
  const onlyRaw = (opt.only === undefined || opt.only === null || opt.only === '')
    ? 'all' : String(opt.only).trim().toLowerCase();
  if (['all', 'blocked', 'unknown'].indexOf(onlyRaw) < 0) {
    return { ok: false, status: 'invalid_input', error: 'only должен быть blocked|unknown|all' };
  }
  let limit = 200;
  if (opt.limit !== undefined && opt.limit !== null && opt.limit !== '') {
    const n = Number(opt.limit);
    if (Number.isInteger(n) && n > 0) limit = Math.min(500, n);
  }
  let offset = 0;
  if (opt.offset !== undefined && opt.offset !== null && opt.offset !== '') {
    const n = Number(opt.offset);
    if (Number.isInteger(n) && n >= 0) offset = n;
  }
  if (!opt.adapter || typeof opt.adapter.preview !== 'function') {
    return { ok: false, status: 'unsupported', error: 'предпросмотр не поддерживается движком' };
  }
  const listRes = await listMapEvents(opt.ctx, opt.adapter, opt.engine, mapId);
  if (!listRes.ok) return listRes;
  const all = [];
  for (const ev of listRes.events) {
    const w = await explainEvent({
      ctx: opt.ctx, adapter: opt.adapter, engine: opt.engine,
      mapId: mapId, eventId: ev.eventId
    });
    if (!w || !w.ok) continue;
    const sum = summarize(w);
    all.push({
      eventId: ev.eventId, name: ev.name, x: ev.x, y: ev.y,
      activePage: w.currentPage, verdict: w.verdict,
      blockers: sum.blockers, unknownCount: sum.unknownCount
    });
  }
  const filtered = (onlyRaw === 'all') ? all : all.filter(it => it.verdict === onlyRaw);
  const total = filtered.length;
  const items = filtered.slice(offset, offset + limit);
  return {
    ok: true, mapId: mapId, total: total, offset: offset, limit: limit,
    items: items, truncated: (offset + items.length) < total
  };
}

module.exports = {
  explainEvent: explainEvent,
  listMapEvents: listMapEvents,
  why: why,
  whyMap: whyMap,
  explainPage: explainPage,
  summarize: summarize
};
