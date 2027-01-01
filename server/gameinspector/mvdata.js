'use strict';
// ============================================================
// OpenTranslator 0.87 — статические данные RPG Maker MV/MZ.
//
// Чтение JSON из <gameDir>/data или <gameDir>/www/data:
//   • только белый список имён файлов (System.json, Actors.json, …,
//     MapNNN.json) — вне каталога данных ничего не читается;
//   • лимит файла 40 МБ, кэш по (путь, mtimeMs, size);
//   • map(id) — только целые id 1..9999, имя файла строится нами;
//   • index() — обратный индекс использований переключателей/переменных/
//     предметов/навыков/состояний/актёров/общих событий в страницах и
//     командах карт (не более 2000 карт, кэш по подписи каталога).
// Битые/отсутствующие файлы → null (без исключений, без выдумок).
// ============================================================
const fs = require('fs');
const path = require('path');
const conditionsLib = require('./conditions');

const MAX_FILE_BYTES = 40 * 1024 * 1024;
const MAX_MAPS_INDEX = 2000;
const MAX_FILE_CACHE = 128;
const MAX_REFS_PER_ID = 200;

const WHITE_FILES = new Set([
  'System.json', 'Actors.json', 'Classes.json', 'Skills.json', 'States.json',
  'Items.json', 'Weapons.json', 'Armors.json', 'CommonEvents.json',
  'MapInfos.json', 'Tilesets.json'
]);
const MAP_FILE_RE = /^Map(\d{3,4})\.json$/;

function mapFileName(id, width) {
  return 'Map' + String(id).padStart(width || 3, '0') + '.json';
}
function posInt(v) {
  const n = Number(v);
  return (Number.isInteger(n) && n > 0) ? n : 0;
}

class MvData {
  constructor(gameDir) {
    this.gameDir = String(gameDir || '');
    this._dir = null;
    this._cache = new Map();   // absPath -> {mtimeMs, size, data}
    this._indexCache = null;   // {sig, data}
  }

  // Каталог данных: <gameDir>/data или <gameDir>/www/data.
  // 0.90-фикс (P2-28): выбор не кэшируется навсегда — если рядом с data
  // появился www/data (или наоборот), следующий вызов увидит его.
  dataDir() {
    const gd = this.gameDir;
    if (!gd) { this._dir = null; return null; }
    const cands = [path.join(gd, 'data'), path.join(gd, 'www', 'data')];
    for (const d of cands) {
      try {
        if (fs.existsSync(path.join(d, 'System.json')) || fs.existsSync(path.join(d, 'MapInfos.json'))) {
          this._dir = d;
          return d;
        }
      } catch (e) { /* нет доступа */ }
    }
    for (const d of cands) {
      try {
        if (fs.existsSync(d) && fs.statSync(d).isDirectory()) { this._dir = d; return d; }
      } catch (e) { /* нет доступа */ }
    }
    this._dir = cands[0];
    return this._dir;
  }

  hasData() {
    const d = this.dataDir();
    if (!d) return false;
    try {
      return fs.existsSync(path.join(d, 'System.json')) || fs.existsSync(path.join(d, 'MapInfos.json'));
    } catch (e) { return false; }
  }

  // Чтение JSON по имени из белого списка с кэшем (mtimeMs + size).
  _read(name) {
    if (!WHITE_FILES.has(name) && !MAP_FILE_RE.test(name)) return null;
    const dir = this.dataDir();
    if (!dir) return null;
    const abs = path.join(dir, name);
    let st;
    try { st = fs.statSync(abs); } catch (e) { return null; }
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    const hit = this._cache.get(abs);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.data;
    let data = null;
    try {
      const raw = fs.readFileSync(abs, 'utf8');
      data = JSON.parse(raw);
    } catch (e) { data = null; }
    if (this._cache.size >= MAX_FILE_CACHE) this._cache.clear();
    this._cache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, data: data });
    return data;
  }

  _arr(name) {
    const d = this._read(name);
    return Array.isArray(d) ? d : null;
  }
  _obj(name) {
    const d = this._read(name);
    return (d && typeof d === 'object' && !Array.isArray(d)) ? d : null;
  }

  system() { return this._obj('System.json'); }
  actors() { return this._arr('Actors.json'); }
  classes() { return this._arr('Classes.json'); }
  skills() { return this._arr('Skills.json'); }
  states() { return this._arr('States.json'); }
  items() { return this._arr('Items.json'); }
  weapons() { return this._arr('Weapons.json'); }
  armors() { return this._arr('Armors.json'); }
  commonEvents() { return this._arr('CommonEvents.json'); }
  mapInfos() { return this._arr('MapInfos.json'); }
  tilesets() { return this._arr('Tilesets.json'); }

  // Запись по id из массива-справочника (индексация RPG Maker: [0] — null).
  byId(name, id) {
    const arr = this._arr(name);
    const n = posInt(id);
    if (!arr || !n) return null;
    const it = arr[n];
    return (it && typeof it === 'object') ? it : null;
  }

  // Карта MapNNN.json (или MapNNNN.json). Только положительный целый id.
  map(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0 || n > 9999) return null;
    let d = this._read(mapFileName(n, 3));
    if (d === null) d = this._read(mapFileName(n, 4));
    return (d && typeof d === 'object' && !Array.isArray(d)) ? d : null;
  }

  _mapIds(infos) {
    const ids = [];
    const seen = new Set();
    if (Array.isArray(infos)) {
      for (let i = 1; i < infos.length; i++) {
        if (infos[i]) { ids.push(i); seen.add(i); }
      }
    }
    if (!ids.length) {
      // MapInfos нет/пуст — смотрим только имена MapNNN.json в каталоге данных.
      const dir = this.dataDir();
      if (!dir) return ids;
      try {
        for (const f of fs.readdirSync(dir)) {
          const m = MAP_FILE_RE.exec(f);
          if (!m) continue;
          const n = Number(m[1]);
          if (n > 0 && !seen.has(n)) { ids.push(n); seen.add(n); }
        }
      } catch (e) { /* нет доступа */ }
      ids.sort((a, b) => a - b);
    }
    return ids;
  }

  // Обратный индекс использований. Структура:
  // { mapsScanned, truncated, switches:{id:[ref]}, variables, items, weapons,
  //   armors, skills, states, actors, commonEvents, maps }
  // ref: {mapId, mapName, eventId, eventName, page, kind, via?, op?, role?}
  //      либо {commonEventId, commonEventName, kind:'command', via}
  index() {
    const dir = this.dataDir();
    if (!dir) return emptyIndex(false, 0);
    const infos = this.mapInfos();
    const sigParts = [dir];
    try {
      const st = fs.statSync(path.join(dir, 'MapInfos.json'));
      sigParts.push(String(st.mtimeMs), String(st.size));
    } catch (e) { sigParts.push('-'); }
    try {
      const st = fs.statSync(path.join(dir, 'CommonEvents.json'));
      sigParts.push(String(st.mtimeMs), String(st.size));
    } catch (e) { sigParts.push('-'); }
    try {
      const st = fs.statSync(dir);
      sigParts.push(String(st.mtimeMs));
    } catch (e) { sigParts.push('-'); }
    // 0.90-фикс (P1-11): правка MapNNN.json должна сбрасывать индекс —
    // включаем (имя, mtime, size) всех файлов карт в подпись кэша.
    try {
      const mapFiles = fs.readdirSync(dir).filter(f => MAP_FILE_RE.test(f)).sort();
      const parts = [];
      for (const f of mapFiles) {
        try {
          const st = fs.statSync(path.join(dir, f));
          parts.push(f + ':' + st.mtimeMs + ':' + st.size);
        } catch (e) { parts.push(f + ':-'); }
      }
      sigParts.push(parts.join(','));
    } catch (e) { sigParts.push('-'); }
    const sig = sigParts.join('|');
    if (this._indexCache && this._indexCache.sig === sig) return this._indexCache.data;

    const data = emptyIndex(false, 0);
    const add = (bucket, id, ref) => {
      if (!posInt(id)) return;
      if (!data[bucket]) return;
      const k = String(id);
      const arr = data[bucket][k] || (data[bucket][k] = []);
      if (arr.length < MAX_REFS_PER_ID) arr.push(ref);
    };

    let ids = this._mapIds(infos);
    if (ids.length > MAX_MAPS_INDEX) { ids = ids.slice(0, MAX_MAPS_INDEX); data.truncated = true; }
    for (const mid of ids) {
      const mapData = this.map(mid);
      if (!mapData) continue;
      data.mapsScanned++;
      const mi = Array.isArray(infos) ? infos[mid] : null;
      const mapName = (mi && mi.name) ? String(mi.name) : '';
      const events = Array.isArray(mapData.events) ? mapData.events : [];
      for (let ei = 1; ei < events.length; ei++) {
        const ev = events[ei];
        if (!ev || typeof ev !== 'object') continue;
        const evId = posInt(ev.id) || ei;
        const evName = String(ev.name === undefined ? '' : ev.name);
        const pages = Array.isArray(ev.pages) ? ev.pages : [];
        for (let pi = 0; pi < pages.length; pi++) {
          const pg = pages[pi];
          if (!pg || typeof pg !== 'object') continue;
          const base = { mapId: mid, mapName: mapName, eventId: evId, eventName: evName, page: pi };
          const raw = (pg.conditions && typeof pg.conditions === 'object') ? pg.conditions : {};
          const cc = conditionsLib.canonConditions(raw).canon;
          const pageRef = (type, id) => {
            const b = bucketFor(type);
            if (b) add(b, id, Object.assign({}, base, { kind: 'page_condition' }));
          };
          if (cc.switch1Valid && cc.switch1Id > 0) pageRef('switch', cc.switch1Id);
          if (cc.switch2Valid && cc.switch2Id > 0) pageRef('switch', cc.switch2Id);
          if (cc.variableValid && cc.variableId > 0) pageRef('variable', cc.variableId);
          if (cc.itemValid && cc.itemId > 0) pageRef('item', cc.itemId);
          if (cc.actorValid && cc.actorId > 0) pageRef('actor', cc.actorId);
          const list = Array.isArray(pg.list) ? pg.list : [];
          const refs = conditionsLib.parseCommands(list, { mapId: mid, eventId: evId });
          for (const r of refs) {
            const bucket = bucketFor(r.type);
            if (!bucket) continue;
            add(bucket, r.idRef, Object.assign({}, base, {
              kind: r.kind || 'command', via: r.via, op: r.op, role: r.role
            }));
          }
        }
      }
    }

    // Общие события: команды, которые читают/меняют переключатели/переменные/…
    const ces = this.commonEvents();
    if (Array.isArray(ces)) {
      for (let ci = 1; ci < ces.length && ci <= 2000; ci++) {
        const ce = ces[ci];
        if (!ce || typeof ce !== 'object') continue;
        const ceName = String(ce.name === undefined ? '' : ce.name);
        const refs = conditionsLib.parseCommands(Array.isArray(ce.list) ? ce.list : [], {});
        for (const r of refs) {
          const bucket = bucketFor(r.type);
          if (!bucket) continue;
          add(bucket, r.idRef, {
            commonEventId: ci, commonEventName: ceName,
            kind: 'command', via: r.via, op: r.op, role: r.role
          });
        }
      }
    }

    this._indexCache = { sig: sig, data: data };
    return data;
  }

  // Использования сущности (type: switch|variable|item|weapon|armor|skill|
  // state|actor|common_event|map) → массив ссылок из index().
  usages(type, id) {
    const bucket = bucketFor(type);
    if (!bucket) return [];
    const idx = this.index();
    const k = String(posInt(id));
    return (idx[bucket] && idx[bucket][k]) ? idx[bucket][k] : [];
  }
}

function bucketFor(type) {
  switch (type) {
    case 'switch': return 'switches';
    case 'variable': return 'variables';
    case 'item': return 'items';
    case 'weapon': return 'weapons';
    case 'armor': return 'armors';
    case 'skill': return 'skills';
    case 'state': return 'states';
    case 'actor': return 'actors';
    case 'common_event': return 'commonEvents';
    case 'map': return 'maps';
    default: return '';
  }
}
function emptyIndex(truncated, scanned) {
  return {
    mapsScanned: scanned || 0,
    truncated: !!truncated,
    switches: {}, variables: {}, items: {}, weapons: {}, armors: {},
    skills: {}, states: {}, actors: {}, commonEvents: {}, maps: {}
  };
}

module.exports = {
  MvData: MvData,
  MAX_FILE_BYTES: MAX_FILE_BYTES,
  MAX_MAPS_INDEX: MAX_MAPS_INDEX,
  WHITE_FILES: WHITE_FILES,
  bucketFor: bucketFor,
  mapFileName: mapFileName
};
