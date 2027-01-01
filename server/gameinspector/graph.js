'use strict';
// ============================================================
// OpenTranslator 0.90 — граф зависимостей инспектора (§4.1, §5.1).
//
// BFS по рёбрам adapter.relations с защитой от циклов (visited) и
// детерминированным порядком (глубина → тип → id → ключ).
// Обратный поиск (direction=in|both) дополняется индексом
// использований MvData.usages (MV/MZ) и обратными рёбрами, которые
// следуют из данных (карта → событие). Никаких выдуманных связей:
// certainty:'exact' только для реальных ссылок из данных игры.
// Лимиты 400 узлов / 600 рёбер прозрачны (truncated/truncatedAt).
// Граф ничего не исполняет и не меняет игру.
// ============================================================
const conditionsLib = require('./conditions');
const rel = require('./relationships');

const MAX_DEPTH = 4;
const MAX_NODES = rel.MAX_NODES || 400;
const MAX_EDGES = rel.MAX_EDGES || 600;
const DEFAULT_LIMIT = 200;
const CERTAINTIES = ['exact', 'assumed', 'unknown'];

function posInt(v) {
  const n = Number(v);
  return (Number.isInteger(n) && n > 0) ? n : 0;
}
function msgOf(e) { return String(e && e.message ? e.message : e); }
function str(v) { return (v === null || v === undefined) ? '' : String(v); }

// Ключ узла → {key, type, id, mapId}. Формат event:<mapId>:<eventId>.
function parseKey(key) {
  const k = String(key || '');
  const parts = k.split(':');
  const type = parts[0] || '';
  if (type === 'event') {
    const mapId = posInt(parts[1]);
    const eventId = posInt(parts[2]);
    return { key: k, type: 'event', id: eventId, mapId: mapId };
  }
  const rawId = parts.slice(1).join(':');
  const id = /^\d+$/.test(rawId) ? Number(rawId) : rawId;
  return { key: k, type: type, id: id, mapId: 0 };
}

function parseList(v, lower) {
  const arr = Array.isArray(v) ? v : (v === undefined || v === null || v === '' ? [] : String(v).split(','));
  const out = [];
  for (const x of arr) {
    if (x === undefined || x === null) continue;
    let s = String(x).trim();
    if (!s) continue;
    if (lower) s = s.toLowerCase();
    if (out.indexOf(s) < 0) out.push(s);
  }
  return out;
}

// Разбор параметров запроса графа/связей: depth 0..4, direction, фильтры.
// defaults: {depth, direction}. Возвращает {error} при некорректном вводе.
function parseOpts(params, defaults) {
  const p = (params && typeof params === 'object') ? params : {};
  const d = defaults || {};
  const out = {};
  let depth = (d.depth !== undefined) ? d.depth : 1;
  if (p.depth !== undefined && p.depth !== null && p.depth !== '') {
    const n = Number(p.depth);
    if (!Number.isInteger(n) || n < 0 || n > MAX_DEPTH) {
      return { error: 'depth должен быть целым числом 0..' + MAX_DEPTH };
    }
    depth = n;
  }
  out.depth = depth;
  let direction = d.direction || 'both';
  if (p.direction !== undefined && p.direction !== null && p.direction !== '') {
    const s = String(p.direction).trim().toLowerCase();
    if (['out', 'in', 'both'].indexOf(s) < 0) return { error: 'direction должен быть out|in|both' };
    direction = s;
  }
  out.direction = direction;
  out.kinds = parseList(p.kinds, true);
  out.types = parseList(p.types, true);
  const cert = parseList(p.certainty, true);
  for (const c of cert) {
    if (CERTAINTIES.indexOf(c) < 0) return { error: 'certainty должен быть exact|assumed|unknown' };
  }
  out.certainty = cert;
  out.q = str(p.q).trim().slice(0, 120);
  let limit = DEFAULT_LIMIT;
  if (p.limit !== undefined && p.limit !== null && p.limit !== '') {
    const n = Number(p.limit);
    if (Number.isInteger(n) && n > 0) limit = Math.min(MAX_NODES, n);
  }
  out.limit = limit;
  return out;
}

// Ключ корня для цели {type,id,mapId,eventId}.
function rootKeyOf(target) {
  const t = target || {};
  if (t.type === 'event') return rel.nodeKey('event', t.eventId !== undefined ? t.eventId : t.id, t.mapId);
  const id = t.id;
  if (typeof id === 'string' && !/^\d+$/.test(id)) return String(t.type) + ':' + id;
  return rel.nodeKey(t.type, posInt(id));
}

// ------------------------------------------------------------
// Информация об именах узлов из статики MV/MZ (для обратного
// индекса и для originalName/localizedName).
// ------------------------------------------------------------
function makeStaticInfo(ctx, engine) {
  if (engine !== 'mv' && engine !== 'mz') return null;
  const st = ctx && ctx.statics;
  if (!st || typeof st.map !== 'function') return null;
  const safeArr = (name) => {
    if (typeof st[name] !== 'function') return null;
    try { const a = st[name](); return Array.isArray(a) ? a : null; } catch (e) { return null; }
  };
  const safeMap = (id) => {
    try { const m = st.map(id); return (m && typeof m === 'object') ? m : null; } catch (e) { return null; }
  };
  let sys = null;
  try { sys = (typeof st.system === 'function') ? st.system() : null; } catch (e) { sys = null; }
  const sysArr = (key) => ((sys && Array.isArray(sys[key])) ? sys[key] : null);
  const tableName = (table, id) => {
    const a = safeArr(table);
    return (a && a[id] && typeof a[id] === 'object' && a[id].name) ? String(a[id].name) : '';
  };
  const LABELS = {
    switch: 'Переключатель', variable: 'Переменная', item: 'Предмет', weapon: 'Оружие',
    armor: 'Броня', actor: 'Персонаж', skill: 'Навык', state: 'Состояние',
    class: 'Класс', common_event: 'Общее событие', map: 'Карта', event: 'Событие'
  };
  const origNameOf = (type, id, mapId) => {
    const n = posInt(id);
    switch (type) {
      case 'switch': { const a = sysArr('switches'); return (a && a[n]) ? String(a[n]) : ''; }
      case 'variable': { const a = sysArr('variables'); return (a && a[n]) ? String(a[n]) : ''; }
      case 'item': return tableName('items', n);
      case 'weapon': return tableName('weapons', n);
      case 'armor': return tableName('armors', n);
      case 'actor': return tableName('actors', n);
      case 'skill': return tableName('skills', n);
      case 'state': return tableName('states', n);
      case 'class': return tableName('classes', n);
      case 'common_event': return tableName('commonEvents', n);
      case 'map': {
        const infos = safeArr('mapInfos');
        return (infos && infos[n] && infos[n].name) ? String(infos[n].name) : '';
      }
      case 'event': {
        const md = safeMap(posInt(mapId));
        const ev = md && Array.isArray(md.events) ? md.events[n] : null;
        return (ev && ev.name) ? String(ev.name) : '';
      }
      default: return '';
    }
  };
  const fallbackOf = (type, id) => (LABELS[type] || type || 'Узел') + ' #' + str(id);
  return function infoOf(type, id, mapId) {
    const fallback = fallbackOf(type, id);
    const orig = origNameOf(type, id, mapId) || fallback;
    const nm = conditionsLib.named(ctx, orig, fallback);
    const numId = Number(id);
    return {
      type: type, id: Number.isInteger(numId) ? numId : id,
      name: nm.name, originalName: nm.originalName, localizedName: nm.localizedName
    };
  };
}

function nodeSort(a, b) {
  const ta = String(a.type || ''), tb = String(b.type || '');
  if (ta !== tb) return ta < tb ? -1 : 1;
  const na = Number(a.id), nb = Number(b.id);
  const aNum = isFinite(na) && a.id !== '' && a.id !== null && a.id !== undefined;
  const bNum = isFinite(nb) && b.id !== '' && b.id !== null && b.id !== undefined;
  if (aNum && bNum && na !== nb) return na - nb;
  const sa = String(a.id), sb = String(b.id);
  if (sa !== sb) return sa < sb ? -1 : 1;
  const ka = String(a.key || ''), kb = String(b.key || '');
  if (ka !== kb) return ka < kb ? -1 : 1;
  return 0;
}

function makeNodeFields(infoOf, raw, depth, certainty) {
  const key = String(raw.key || '');
  const parsed = parseKey(key);
  const type = String(raw.type || parsed.type || '');
  const id = (raw.id !== undefined && raw.id !== null) ? raw.id : parsed.id;
  const mapId = (raw.mapId !== undefined && raw.mapId !== null) ? posInt(raw.mapId) : posInt(parsed.mapId);
  let name = str(raw.name);
  let originalName = str(raw.originalName);
  let localizedName = (raw.localizedName !== undefined && raw.localizedName !== null && String(raw.localizedName) !== '')
    ? String(raw.localizedName) : null;
  if (infoOf) {
    const inf = infoOf(type, id, mapId);
    if (inf) {
      if (!originalName) originalName = inf.originalName;
      if (!name) name = inf.name;
      if (!localizedName) localizedName = inf.localizedName;
    }
  }
  if (!originalName) originalName = name || (type + ' #' + str(id));
  if (!name) name = localizedName || originalName;
  const out = {
    key: key, type: type, id: (Number.isInteger(Number(id)) && /^\d+$/.test(String(id))) ? Number(id) : id,
    name: name, originalName: originalName, localizedName: localizedName,
    source: 'game', depth: depth, certainty: certainty || 'exact'
  };
  if (mapId > 0) out.mapId = mapId;
  if (raw.status !== undefined && raw.status !== '') out.status = String(raw.status);
  return out;
}

// ------------------------------------------------------------
// vias для рёбер события (условия страниц и номера команд) MV/MZ.
// key: '<type>:<id>' → {cond:[via], cmd:[via]}.
// ------------------------------------------------------------
function eventViasOf(ctx, engine, mapId, eventId) {
  const out = new Map();
  if (engine !== 'mv' && engine !== 'mz') return out;
  const st = ctx && ctx.statics;
  if (!st || typeof st.map !== 'function') return out;
  let md = null;
  try { md = st.map(posInt(mapId)); } catch (e) { md = null; }
  const ev = md && Array.isArray(md.events) ? md.events[posInt(eventId)] : null;
  if (!ev || !Array.isArray(ev.pages)) return out;
  const push = (key, cls, via) => {
    if (!key) return;
    let rec = out.get(key);
    if (!rec) { rec = { cond: [], cmd: [] }; out.set(key, rec); }
    const arr = rec[cls];
    if (!arr.some(x => x.page === via.page && x.code === via.code)) arr.push(via);
  };
  for (let pi = 0; pi < ev.pages.length; pi++) {
    const pg = ev.pages[pi];
    if (!pg || typeof pg !== 'object') continue;
    const raw = (pg.conditions && typeof pg.conditions === 'object') ? pg.conditions : {};
    const cc = conditionsLib.canonConditions(raw).canon;
    const addCond = (type, id) => {
      const n = posInt(id);
      if (!n) return;
      push(type + ':' + n, 'cond', { mapId: posInt(mapId), eventId: posInt(eventId), page: pi, code: null });
    };
    if (cc.switch1Valid) addCond('switch', cc.switch1Id);
    if (cc.switch2Valid) addCond('switch', cc.switch2Id);
    if (cc.variableValid) addCond('variable', cc.variableId);
    if (cc.itemValid) addCond('item', cc.itemId);
    if (cc.actorValid) addCond('actor', cc.actorId);
    const refs = conditionsLib.parseCommands(Array.isArray(pg.list) ? pg.list : [], { mapId: posInt(mapId), eventId: posInt(eventId) });
    for (const r of refs) {
      if (!r || !r.type) continue;
      if (r.type === 'self_switch' || r.type === 'gold' || r.type === 'unknown') continue;
      const n = posInt(r.idRef);
      if (!n) continue;
      push(r.type + ':' + n, 'cmd', {
        mapId: posInt(mapId), eventId: posInt(eventId), page: pi,
        code: (r.via === undefined || r.via === null) ? null : Number(r.via)
      });
    }
  }
  return out;
}

function reasonOf(kind, label, vias) {
  const k = String(kind || '');
  if (k === 'page_condition') return 'условие страницы';
  if (k === 'grants_item') return 'выдача предмета';
  if (k === 'command') {
    const v = (Array.isArray(vias) ? vias : []).find(x => x && x.code !== null && x.code !== undefined);
    if (v) return 'команда #' + v.code;
    return label || 'команда события';
  }
  if (k === 'on_map') return 'связь с картой';
  if (k === 'adds_state') return 'накладывает состояние';
  if (k === 'teaches') return 'обучает';
  if (k === 'learn_requires') return 'условие изучения';
  if (k === 'uses_skill') return 'использует навык';
  return label || k;
}

// ------------------------------------------------------------
// buildGraph({ctx, adapter, engine, target, depth, direction,
//             kinds, types, certainty, q, limit})
// ------------------------------------------------------------
async function buildGraph(opts) {
  const o = opts || {};
  const ctx = o.ctx;
  const adapter = o.adapter;
  const engine = String(o.engine || '');
  const target = o.target || {};
  const maxDepth = (Number.isInteger(o.depth) ? o.depth : 1);
  const direction = (['out', 'in', 'both'].indexOf(o.direction) >= 0) ? o.direction : 'both';
  const kindFilter = new Set(Array.isArray(o.kinds) ? o.kinds : []);
  const typeFilter = new Set(Array.isArray(o.types) ? o.types : []);
  const certFilter = new Set(Array.isArray(o.certainty) ? o.certainty : []);
  const q = str(o.q).trim().toLowerCase();
  const nodeLimit = Math.min(MAX_NODES, Math.max(1, Number(o.limit) || DEFAULT_LIMIT));

  if (!adapter || typeof adapter.relations !== 'function') {
    return { ok: false, status: 'unsupported', error: 'связи не поддерживаются движком' };
  }
  const infoOf = makeStaticInfo(ctx, engine);
  const rootKey = String(o.rootKey || rootKeyOf(target));
  const stars = new Map();
  const viasCache = new Map();

  async function starOf(node) {
    if (stars.has(node.key)) return stars.get(node.key);
    let p;
    if (node.type === 'event') {
      p = { type: 'event', id: posInt(node.id), mapId: posInt(node.mapId), eventId: posInt(node.id) };
    } else {
      p = { type: node.type, id: node.id, mapId: posInt(node.mapId), eventId: 0 };
    }
    let r = null;
    try { r = await adapter.relations(ctx, p); }
    catch (e) { r = { ok: false, status: 'error', error: msgOf(e) }; }
    stars.set(node.key, r);
    return r;
  }

  // Собрать рёбра-кандидаты вокруг узла с учётом direction и vias.
  async function collect(node) {
    const key = node.key;
    const star = await starOf(node);
    if (!star || star.ok === false) {
      return { err: star || { ok: false, status: 'not_found', error: 'узел не найден' }, edges: [], nodes: new Map() };
    }
    const srcNodes = new Map();
    for (const n of (Array.isArray(star.nodes) ? star.nodes : [])) {
      if (n && n.key) srcNodes.set(String(n.key), n);
    }
    const edges = [];
    const edgeMap = new Map();
    const addEdge = (from, to, kind, certainty, label, neighborKey, vias) => {
      const k = String(kind || '');
      const cert = (certainty === 'assumed' || certainty === 'unknown') ? certainty : 'exact';
      if (kindFilter.size && !kindFilter.has(k)) return;
      if (certFilter.size && !certFilter.has(cert)) return;
      const id = from + '>' + to + '>' + k + '>' + cert;
      const cur = edgeMap.get(id);
      if (cur) {
        for (const v of (Array.isArray(vias) ? vias : [])) {
          if (!cur.vias.some(x => JSON.stringify(x) === JSON.stringify(v))) cur.vias.push(v);
        }
        return;
      }
      const rec = {
        id: id, from: from, to: to, kind: k, certainty: cert,
        label: str(label), neighborKey: neighborKey, vias: Array.isArray(vias) ? vias.slice() : []
      };
      edgeMap.set(id, rec);
      edges.push(rec);
    };

    const starEdges = Array.isArray(star.edges) ? star.edges : [];
    const eventVias = (node.type === 'event') ? (() => {
      if (!viasCache.has(key)) viasCache.set(key, eventViasOf(ctx, engine, node.mapId, node.id));
      return viasCache.get(key);
    })() : null;

    for (const e of starEdges) {
      if (!e || !e.from || !e.to) continue;
      let neighborKey = null;
      if (direction === 'out') {
        if (e.from === key) neighborKey = e.to;
      } else if (direction === 'in') {
        if (e.to === key) neighborKey = e.from;
      } else {
        if (e.from === key) neighborKey = e.to;
        else if (e.to === key) neighborKey = e.from;
      }
      if (!neighborKey || neighborKey === key) continue;
      let vias = [];
      if (eventVias) {
        const rec = eventVias.get(neighborKey);
        if (rec) {
          const isCond = (e.kind === 'page_condition' || e.kind === 'learn_requires');
          vias = (isCond ? rec.cond : rec.cmd).slice();
        }
      }
      addEdge(e.from, e.to, e.kind, e.certainty, e.label, neighborKey, vias);
    }

    // Обратный поиск через индекс использований MV/MZ (для всех типов,
    // которые индексирует MvData; адаптер уже отдал часть рёбер сам —
    // дубликаты сольются по id ребра, а vias добавятся).
    const sourceNodes = new Map();
    if ((direction === 'in' || direction === 'both') && (engine === 'mv' || engine === 'mz') &&
        ctx && ctx.statics && typeof ctx.statics.usages === 'function') {
      let usages = [];
      try { usages = ctx.statics.usages(node.type, node.id) || []; } catch (e) { usages = []; }
      const itemLike = (node.type === 'item' || node.type === 'weapon' || node.type === 'armor');
      for (const u of usages) {
        if (!u || typeof u !== 'object') continue;
        let srcKey = '';
        let srcType = '';
        let srcId = 0;
        let srcMapId = 0;
        if (u.commonEventId) {
          srcType = 'common_event'; srcId = posInt(u.commonEventId); srcKey = 'common_event:' + srcId;
        } else if (u.mapId && u.eventId) {
          srcType = 'event'; srcId = posInt(u.eventId); srcMapId = posInt(u.mapId);
          srcKey = rel.nodeKey('event', srcId, srcMapId);
        }
        if (!srcKey || srcKey === key) continue;
        const kind = (u.kind === 'page_condition') ? 'page_condition'
          : ((itemLike && u.kind === 'command' && u.op === 'inc' && Number(u.via) !== 111) ? 'grants_item' : 'command');
        const label = (u.kind === 'page_condition') ? 'условие страницы' : rel.refLabel({ via: u.via, op: u.op });
        const via = {
          mapId: srcMapId || null,
          eventId: srcId && srcType === 'event' ? srcId : null,
          page: (u.page === undefined || u.page === null) ? null : Number(u.page),
          code: (u.via === undefined || u.via === null) ? null : Number(u.via)
        };
        if (srcType === 'common_event') via.commonEventId = srcId;
        addEdge(srcKey, key, kind, 'exact', label, srcKey, [via]);
        if (!sourceNodes.has(srcKey)) sourceNodes.set(srcKey, { key: srcKey, type: srcType, id: srcId, mapId: srcMapId });
      }
    }

    // Обратное ребро карты: событие лежит на карте (map → event, on_map).
    if (node.type === 'event' && posInt(node.mapId) && (direction === 'in' || direction === 'both')) {
      const srcKey = rel.nodeKey('map', posInt(node.mapId));
      if (srcKey !== key) {
        addEdge(srcKey, key, 'on_map', 'exact', 'событие на карте', srcKey,
          [{ mapId: posInt(node.mapId), eventId: posInt(node.id), page: null, code: null }]);
        if (!sourceNodes.has(srcKey)) sourceNodes.set(srcKey, { key: srcKey, type: 'map', id: posInt(node.mapId), mapId: 0 });
      }
    }

    const nodes = new Map();
    for (const e of edges) {
      const nk = e.neighborKey;
      if (!nk || nk === key || nodes.has(nk)) continue;
      const src = srcNodes.get(nk) || sourceNodes.get(nk) || parseKey(nk);
      const raw = Object.assign({ key: nk }, src);
      if (!raw.type) raw.type = parseKey(nk).type;
      if (raw.id === undefined || raw.id === null) raw.id = parseKey(nk).id;
      nodes.set(nk, raw);
    }
    return { err: null, edges: edges, nodes: nodes };
  }

  const graph = new rel.Graph(rootKey);
  const seen = new Map();       // key -> depth
  const queue = [];
  let truncated = false;
  let truncatedAt = null;
  let edgeCount = 0;
  const edgeSeen = new Set();

  // Корень: имя/тип из звезды связей адаптера (если есть).
  const rootStar = await starOf(Object.assign({ key: rootKey }, parseKey(rootKey)));
  if (!rootStar || rootStar.ok === false) {
    const st = (rootStar && rootStar.status) ? String(rootStar.status) : 'not_found';
    if (st === 'unsupported' || st === 'invalid_input' || st === 'error') {
      return Object.assign({ ok: false }, rootStar || { status: st, error: 'связи недоступны' });
    }
    if (st === 'not_found') {
      return { ok: false, status: 'not_found', error: String((rootStar && rootStar.error) || 'узел не найден') };
    }
    return { ok: false, status: st, error: String((rootStar && rootStar.error) || 'узел не найден') };
  }
  let rootRaw = null;
  for (const n of (Array.isArray(rootStar.nodes) ? rootStar.nodes : [])) {
    if (n && String(n.key) === rootKey) { rootRaw = n; break; }
  }
  if (!rootRaw && rootStar.root && String(rootStar.root) === rootKey) {
    for (const n of (Array.isArray(rootStar.nodes) ? rootStar.nodes : [])) {
      if (n && String(n.key) === String(rootStar.root)) { rootRaw = n; break; }
    }
  }
  if (!rootRaw) rootRaw = Object.assign({ key: rootKey }, parseKey(rootKey));
  const rootFields = makeNodeFields(infoOf, rootRaw, 0, 'exact');
  graph.node(rootKey, rootFields);
  seen.set(rootKey, 0);
  queue.push({ node: parseKey(rootKey), depth: 0 });

  let stop = false;
  while (queue.length && !stop) {
    const cur = queue.shift();
    if (cur.depth >= maxDepth) continue;
    const nb = await collect(cur.node);
    if (nb.err) {
      if (cur.depth === 0) {
        const st = String(nb.err.status || 'not_found');
        return { ok: false, status: st, error: String(nb.err.error || 'узел не найден') };
      }
      continue;
    }
    const entries = nb.edges.slice().sort((a, b) => {
      const na = nb.nodes.get(a.neighborKey) || parseKey(a.neighborKey);
      const nbb = nb.nodes.get(b.neighborKey) || parseKey(b.neighborKey);
      const c = nodeSort(na, nbb);
      if (c !== 0) return c;
      if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
      if (a.id !== b.id) return a.id < b.id ? -1 : 1;
      return 0;
    });
    for (const e of entries) {
      if (stop) break;
      const nk = e.neighborKey;
      const raw = nb.nodes.get(nk) || parseKey(nk);
      const parsed = parseKey(nk);
      const ntype = String(raw.type || parsed.type || '');
      const mapId = (raw.mapId !== undefined && raw.mapId !== null) ? posInt(raw.mapId) : posInt(parsed.mapId);
      if (typeFilter.size && !typeFilter.has(ntype) && nk !== rootKey) continue;

      if (!seen.has(nk)) {
        if (seen.size >= nodeLimit) {
          truncated = true;
          if (!truncatedAt) truncatedAt = 'nodes';
          stop = true;
          break;
        }
        const nd = cur.depth + 1;
        const fields = makeNodeFields(infoOf, Object.assign({}, raw, { key: nk, type: ntype, mapId: mapId }), nd, e.certainty);
        const added = graph.node(nk, fields);
        if (!added) {
          truncated = true;
          if (!truncatedAt) truncatedAt = (graph.nodes.length >= MAX_NODES) ? 'nodes' : 'edges';
          stop = true;
          break;
        }
        seen.set(nk, nd);
        queue.push({ node: { key: nk, type: ntype, id: fields.id, mapId: mapId }, depth: nd });
      }

      if (edgeSeen.has(e.id)) continue;
      if (edgeCount >= MAX_EDGES) {
        truncated = true;
        if (!truncatedAt) truncatedAt = 'edges';
        stop = true;
        break;
      }
      const ge = graph.edge(e.from, e.to, e.kind, e.certainty, e.label);
      if (!ge) {
        // Graph отклонил ребро (свой лимит) — фиксируем причину.
        truncated = true;
        if (!truncatedAt) truncatedAt = 'edges';
        stop = true;
        break;
      }
      edgeSeen.add(e.id);
      edgeCount++;
      ge.reason = reasonOf(e.kind, e.label, e.vias);
      ge.vias = e.vias.slice();
    }
  }

  // Пост-фильтр q: узлы, чьё имя/ключ содержит подстроку; корень остаётся.
  let nodesOut = graph.nodes.slice();
  let edgesOut = graph.edges.slice();
  if (q) {
    const match = (n) => {
      if (String(n.key) === rootKey) return true;
      const hay = [n.key, n.name, n.originalName, n.localizedName].map(x => str(x).toLowerCase()).join(' ');
      return hay.indexOf(q) >= 0;
    };
    const kept = new Set();
    nodesOut = nodesOut.filter(n => { const m = match(n); if (m) kept.add(n.key); return m; });
    edgesOut = edgesOut.filter(e => kept.has(e.from) && kept.has(e.to));
  }
  // Детерминированный порядок: глубина → тип → id → ключ.
  nodesOut.sort((a, b) => {
    const da = Number(a.depth) || 0, db = Number(b.depth) || 0;
    if (da !== db) return da - db;
    return nodeSort(a, b);
  });
  edgesOut.sort((a, b) => {
    if (a.from !== b.from) return a.from < b.from ? -1 : 1;
    if (a.to !== b.to) return a.to < b.to ? -1 : 1;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    return 0;
  });
  const byKind = {};
  for (const e of edgesOut) byKind[e.kind] = (byKind[e.kind] || 0) + 1;

  const warnings = [];
  if ((direction === 'in' || direction === 'both') && engine && engine !== 'mv' && engine !== 'mz') {
    warnings.push('обратный поиск (direction=' + direction + ') ограничен связями адаптера: статического индекса использований для движка ' + engine + ' нет');
  }
  if ((engine === 'mv' || engine === 'mz') && (direction === 'in' || direction === 'both')) {
    const hasClass = nodesOut.some(n => n.type === 'class');
    if (hasClass) warnings.push('обратный поиск для class ограничен: индекс использований MV/MZ не индексирует классы');
  }

  const out = {
    ok: true,
    root: rootKey,
    depth: maxDepth,
    direction: direction,
    nodes: nodesOut,
    edges: edgesOut,
    truncated: !!truncated,
    truncatedAt: truncated ? (truncatedAt || 'nodes') : null,
    stats: { nodes: nodesOut.length, edges: edgesOut.length, byKind: byKind },
    cycles: false
  };
  if (warnings.length) out.warnings = warnings;
  return out;
}

module.exports = {
  buildGraph: buildGraph,
  parseOpts: parseOpts,
  parseList: parseList,
  parseKey: parseKey,
  rootKeyOf: rootKeyOf,
  MAX_DEPTH: MAX_DEPTH,
  MAX_NODES: MAX_NODES,
  MAX_EDGES: MAX_EDGES
};
