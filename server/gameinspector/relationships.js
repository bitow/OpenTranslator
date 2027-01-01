'use strict';
// ============================================================
// OpenTranslator 0.87 — граф связей инспектора (§6 контракта).
//
// Только реальные ссылки из данных игры (условия страниц, команды
// событий, learnings классов, эффекты навыков/предметов, снимок).
// certainty:'exact' — ссылка есть в данных; 'assumed' — только эвристика
// по совпадению имён (используется адаптерами явно и всегда помечается).
// Никаких выдуманных связей: нет данных — нет узла/ребра.
// ============================================================

const MAX_NODES = 400;
const MAX_EDGES = 600;

function posInt(v) {
  const n = Number(v);
  return (Number.isInteger(n) && n > 0) ? n : 0;
}

function eventKey(mapId, eventId) {
  return 'event:' + posInt(mapId) + ':' + posInt(eventId);
}
function nodeKey(type, id, mapId) {
  if (type === 'event') return eventKey(mapId, id);
  return String(type) + ':' + posInt(id);
}

class Graph {
  constructor(rootKey) {
    this.root = String(rootKey || '');
    this.nodes = [];
    this.edges = [];
    this.truncated = false;
    this._nodes = new Map();
    this._edges = new Set();
  }

  node(key, fields) {
    if (!key) return null;
    if (this._nodes.has(key)) {
      const cur = this._nodes.get(key);
      // уточняем пустые поля, не перетирая уже известные
      if (fields) {
        for (const k of ['name', 'mapId', 'status']) {
          if ((cur[k] === undefined || cur[k] === '' || cur[k] === null) && fields[k] !== undefined && fields[k] !== '') cur[k] = fields[k];
        }
      }
      return cur;
    }
    if (this.nodes.length >= MAX_NODES) { this.truncated = true; return null; }
    const f = fields || {};
    const n = {
      key: key,
      type: String(f.type || key.split(':')[0] || ''),
      id: Number.isInteger(Number(f.id)) ? Number(f.id) : posInt(f.id),
      name: String(f.name === undefined || f.name === null ? '' : f.name),
      status: String(f.status || '')
    };
    if (f.mapId !== undefined && f.mapId !== null && posInt(f.mapId)) n.mapId = posInt(f.mapId);
    for (const k of Object.keys(f)) {
      if (k === 'key' || k === 'type' || k === 'id' || k === 'name' || k === 'status' || k === 'mapId') continue;
      if (f[k] !== undefined) n[k] = f[k];
    }
    this._nodes.set(key, n);
    this.nodes.push(n);
    return n;
  }

  edge(from, to, kind, certainty, label) {
    if (!from || !to) return null;
    const cert = certainty === 'assumed' ? 'assumed' : 'exact';
    const k = String(kind || '');
    const eid = from + '>' + to + '>' + k + '>' + cert;
    if (this._edges.has(eid)) return null;
    if (this.edges.length >= MAX_EDGES) { this.truncated = true; return null; }
    this._edges.add(eid);
    const e = {
      from: from, to: to,
      kind: k,
      certainty: cert,
      label: String(label || '')
    };
    this.edges.push(e);
    return e;
  }

  toJSON() {
    const out = { root: this.root, nodes: this.nodes, edges: this.edges };
    if (this.truncated) out.truncated = true;
    return out;
  }
}

// Ребро «условие страницы/требование»: from → сущность условия.
// infoFor(type, id) → {key, type, id, mapId?, name} | null (адаптер).
function addConditionEdges(graph, fromKey, conditions, infoFor) {
  const arr = Array.isArray(conditions) ? conditions : [];
  for (const c of arr) {
    if (!c || !c.type) continue;
    if (c.type === 'unknown' || c.type === 'self_switch' || c.type === 'gold') continue;
    const id = posInt(c.idRef);
    if (!id) continue;
    const info = (typeof infoFor === 'function') ? infoFor(c.type, id) : null;
    if (!info || !info.key) continue;
    graph.node(info.key, info);
    const kind = (c.type === 'skill' || c.type === 'state' || c.type === 'level') ? 'learn_requires' : 'page_condition';
    const label = c.name ? String(c.name) : ('условие: ' + c.type);
    graph.edge(fromKey, info.key, kind, 'exact', label);
  }
}

function refLabel(r) {
  const via = r.via ? ('#' + r.via) : '';
  let extra = '';
  switch (Number(r.via)) {
    case 111: extra = 'условие ветвления'; break;
    case 117: extra = 'вызов общего события'; break;
    case 121: extra = (r.op === 'off') ? 'выключает переключатель' : 'включает переключатель'; break;
    case 122: extra = 'изменение переменной'; break;
    case 125: extra = 'изменение золота'; break;
    case 126: extra = (r.op === 'dec') ? 'изъятие предмета' : 'выдача предмета'; break;
    case 127: extra = (r.op === 'dec') ? 'изъятие оружия' : 'выдача оружия'; break;
    case 128: extra = (r.op === 'dec') ? 'изъятие брони' : 'выдача брони'; break;
    case 129: extra = (r.op === 'remove') ? 'удаление из отряда' : 'добавление в отряд'; break;
    case 201: extra = 'переход на карту'; break;
    case 313: extra = 'изменение состояния'; break;
    case 318: extra = 'изменение навыка'; break;
    default: extra = 'команда события'; break;
  }
  return 'команда ' + via + ': ' + extra;
}

// Рёбра «команда события»: from → сущность, на которую ссылается команда.
// refs — результат conditions.parseCommands ([{type, idRef, kind, via, op}]).
function addRefEdges(graph, fromKey, refs, infoFor) {
  const arr = Array.isArray(refs) ? refs : [];
  for (const r of arr) {
    if (!r || !r.type) continue;
    if (r.type === 'self_switch' || r.type === 'gold' || r.type === 'unknown') continue;
    const id = posInt(r.idRef);
    if (!id) continue;
    const info = (typeof infoFor === 'function') ? infoFor(r.type, id) : null;
    if (!info || !info.key) continue;
    graph.node(info.key, info);
    const itemLike = (r.type === 'item' || r.type === 'weapon' || r.type === 'armor');
    const kind = (itemLike && r.op === 'inc' && Number(r.via) !== 111) ? 'grants_item' : 'command';
    graph.edge(fromKey, info.key, kind, 'exact', refLabel(r));
  }
}

module.exports = {
  Graph, nodeKey, eventKey, addConditionEdges, addRefEdges, refLabel,
  MAX_NODES, MAX_EDGES
};
