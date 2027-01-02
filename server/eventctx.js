'use strict';
// ============================================================
// OpenTranslator 0.92 — контекст событий и просмотр кода.
//
// Назначение:
//   * eventCode(gameExe, mapId, eventId) — код/содержимое события
//     (страницы, команды, расшифровка preview.decodeCommand, переводы
//     из кэша trs и опционально через translateForGame);
//   * messageContext(gameExe, entry) — по строке лога находит события,
//     где она встречается, и отдаёт связанные переменные, переключатели,
//     варианты (страницы) события и условия их появления;
//   * findTextEvents — поиск строки в командах карт/общих событий MV/MZ.
//
// Полнота: MV/MZ — статические MapXXX.json/CommonEvents.json (MvData),
// RGSS — через preview инспектора (если у адаптера есть команды),
// Ren'Py/NW/Unity/UE — событийной модели нет (честно пустой контекст).
// Никаких записей в файлы игры; только чтение.
// ============================================================
const path = require('path');
const conditionsLib = require('./gameinspector/conditions');
const previewLib = require('./gameinspector/preview');
const { MvData } = require('./gameinspector/mvdata');

const TEXT_CODES = new Set([401, 405, 102, 402, 101]);
const MAX_MAPS_SCAN = 2000;
const SCAN_CACHE_MS = 5000;

function posInt(v) {
  const n = Number(v);
  return (Number.isInteger(n) && n > 0) ? n : 0;
}
function str(v) { return (v === null || v === undefined) ? '' : String(v); }
function normText(v) { return str(v).replace(/\s+/g, ' ').trim(); }

function commandText(cmd) {
  if (!cmd || typeof cmd !== 'object') return '';
  const code = Number(cmd.code) || 0;
  const p = Array.isArray(cmd.parameters) ? cmd.parameters : [];
  if (code === 401 || code === 405) return str(p[0]);
  if (code === 102) {
    const arr = Array.isArray(p[0]) ? p[0] : p.filter(x => typeof x === 'string');
    return arr.map(str).filter(Boolean).join(' / ');
  }
  if (code === 402) return str(p[1]);
  if (code === 101) return p.length > 4 ? str(p[4]) : '';
  return '';
}

// Ссылки страницы/команд на переключатели и переменные.
function refsOfPage(ev, pageIndex) {
  const out = { switches: [], variables: [], selfSwitches: [] };
  const pg = ev && Array.isArray(ev.pages) ? ev.pages[pageIndex] : null;
  if (!pg) return out;
  const c = (pg.conditions && typeof pg.conditions === 'object') ? pg.conditions : {};
  if (c.switch1Valid && posInt(c.switch1Id)) out.switches.push({ id: posInt(c.switch1Id), on: true, via: 'page' });
  if (c.switch2Valid && posInt(c.switch2Id)) out.switches.push({ id: posInt(c.switch2Id), on: true, via: 'page' });
  if (c.variableValid && posInt(c.variableId)) out.variables.push({ id: posInt(c.variableId), via: 'page' });
  if (c.selfSwitchValid) out.selfSwitches.push({ ch: String(c.selfSwitchCh || 'A').toUpperCase(), on: true, via: 'page' });
  const list = Array.isArray(pg.list) ? pg.list : [];
  for (let i = 0; i < list.length; i++) {
    const cmd = list[i];
    const code = Number(cmd && cmd.code) || 0;
    const p = Array.isArray(cmd && cmd.parameters) ? cmd.parameters : [];
    if (code === 121) {
      const a = posInt(p[0]), b = posInt(p[1]) || a;
      if (a && b && b - a <= 200) for (let id = a; id <= b; id++) out.switches.push({ id: id, on: Number(p[2]) === 0, via: 'command', cmdIndex: i });
    } else if (code === 122) {
      const a = posInt(p[0]), b = posInt(p[1]) || a;
      if (a && b && b - a <= 200) for (let id = a; id <= b; id++) out.variables.push({ id: id, via: 'command', op: Number(p[2]) || 0, cmdIndex: i });
    } else if (code === 111) {
      const type = Number(p[0]);
      if (type === 0 && posInt(p[1])) out.switches.push({ id: posInt(p[1]), on: Number(p[2]) === 0, via: 'condition', cmdIndex: i });
      else if (type === 1 && posInt(p[1])) out.variables.push({ id: posInt(p[1]), via: 'condition', cmdIndex: i });
    } else if (code === 123 && p[0]) {
      out.selfSwitches.push({ ch: String(p[0]).toUpperCase(), on: Number(p[1]) === 0, via: 'command', cmdIndex: i });
    }
  }
  return out;
}

function mergeRefs(event) {
  const switches = new Map();
  const variables = new Map();
  const pages = Array.isArray(event && event.pages) ? event.pages : [];
  for (let pi = 0; pi < pages.length; pi++) {
    const r = refsOfPage(event, pi);
    for (const s of r.switches) {
      const cur = switches.get(s.id) || { id: s.id, on: [], off: [], via: new Set(), pages: new Set() };
      (s.on ? cur.on : cur.off).push(pi);
      cur.via.add(s.via);
      cur.pages.add(pi);
      switches.set(s.id, cur);
    }
    for (const v of r.variables) {
      const cur = variables.get(v.id) || { id: v.id, via: new Set(), pages: new Set(), cmds: [] };
      cur.via.add(v.via);
      cur.pages.add(pi);
      if (v.via === 'command') cur.cmds.push({ page: pi, cmdIndex: v.cmdIndex, op: v.op });
      variables.set(v.id, cur);
    }
  }
  function finish(map) {
    const arr = [];
    for (const x of map.values()) {
      const o = { id: x.id };
      if (x.on) o.on = Array.from(new Set(x.on));
      if (x.off) o.off = Array.from(new Set(x.off));
      o.via = Array.from(x.via);
      o.pages = Array.from(x.pages).sort((a, b) => a - b);
      if (x.cmds && x.cmds.length) o.commands = x.cmds.slice(0, 50);
      arr.push(o);
    }
    arr.sort((a, b) => a.id - b.id);
    return arr;
  }
  return { switches: finish(switches), variables: finish(variables) };
}

function pageSummary(page, index) {
  const c = (page && page.conditions && typeof page.conditions === 'object') ? page.conditions : {};
  const conds = [];
  if (c.switch1Valid && posInt(c.switch1Id)) conds.push({ type: 'switch', id: posInt(c.switch1Id), on: true, label: 'переключатель #' + c.switch1Id + ' ВКЛ' });
  if (c.switch2Valid && posInt(c.switch2Id)) conds.push({ type: 'switch', id: posInt(c.switch2Id), on: true, label: 'переключатель #' + c.switch2Id + ' ВКЛ' });
  if (c.variableValid && posInt(c.variableId)) conds.push({ type: 'variable', id: posInt(c.variableId), value: c.variableValue, label: 'переменная #' + c.variableId + ' ≥ ' + str(c.variableValue) });
  if (c.selfSwitchValid) conds.push({ type: 'self_switch', ch: String(c.selfSwitchCh || 'A').toUpperCase(), on: true, label: 'самопереключатель ' + String(c.selfSwitchCh || 'A').toUpperCase() });
  if (c.itemValid && posInt(c.itemId)) conds.push({ type: 'item', id: posInt(c.itemId), label: 'предмет #' + c.itemId });
  if (c.actorValid && posInt(c.actorId)) conds.push({ type: 'actor', id: posInt(c.actorId), label: 'персонаж #' + c.actorId });
  return {
    index: index,
    trigger: Number(page && page.trigger) || 0,
    triggerName: previewLib.triggerName(page && page.trigger),
    priorityType: Number(page && page.priorityType) || 0,
    through: !!(page && page.through),
    conditions: conds
  };
}

class EventContext {
  constructor(deps) {
    this.deps = deps || {};
    this._mv = new Map();        // gameDir -> MvData
    this._scan = new Map();      // exe -> {ts, maps:[...], common:[...]}
    this._labels = new Map();    // exe -> {switches, variables}
  }

  _mvData(exe) {
    const dir = path.dirname(String(exe || ''));
    const key = dir.toLowerCase();
    let d = this._mv.get(key);
    if (!d) {
      d = new MvData(dir);
      if (this._mv.size >= 12) this._mv.clear();
      this._mv.set(key, d);
    }
    return d;
  }

  _engine(exe) {
    try {
      if (typeof this.deps.engineOf === 'function') return String(this.deps.engineOf(exe) || '');
      const e = require('./engine');
      return String(e.detectEngine(exe) || '');
    } catch (e) { return ''; }
  }

  _names(exe) {
    const key = String(exe || '').toLowerCase();
    let rec = this._labels.get(key);
    if (rec) return rec;
    rec = { switches: {}, variables: {} };
    if (this._engine(exe) === 'mv' || this._engine(exe) === 'mz') {
      try {
        const sys = this._mvData(exe).system() || {};
        const add = (dst, src) => {
          if (!Array.isArray(src)) return;
          for (let i = 1; i < src.length; i++) if (src[i]) dst[i] = String(src[i]);
        };
        add(rec.switches, sys.switches);
        add(rec.variables, sys.variables);
      } catch (e) { /* нет System.json */ }
    }
    if (this._labels.size >= 20) this._labels.clear();
    this._labels.set(key, rec);
    return rec;
  }

  _label(exe, kind, id) {
    const names = this._names(exe);
    const orig = (kind === 'switch' ? names.switches[id] : names.variables[id]) || '';
    let loc = '';
    try {
      if (typeof this.deps.varlocLabel === 'function' && orig) loc = String(this.deps.varlocLabel(exe, orig) || '');
    } catch (e) { loc = ''; }
    return { name: loc || orig, originalName: orig };
  }

  // ---- MV/MZ: карты и общие события в лёгкий индекс текстов ----
  _scanMv(exe) {
    const key = String(exe || '').toLowerCase();
    const hit = this._scan.get(key);
    if (hit && Date.now() - hit.ts < SCAN_CACHE_MS) return hit;
    const md = this._mvData(exe);
    const maps = [];
    const common = [];
    const infos = (() => { try { return md.mapInfos(); } catch (e) { return null; } })();
    let ids = [];
    if (Array.isArray(infos)) {
      for (let i = 1; i < infos.length; i++) if (infos[i]) ids.push(i);
    }
    if (!ids.length) {
      try {
        const fs = require('fs');
        const dir = md.dataDir();
        if (dir) for (const f of fs.readdirSync(dir)) {
          const m = /^Map(\d{3,4})\.json$/.exec(f);
          if (m && Number(m[1]) > 0) ids.push(Number(m[1]));
        }
      } catch (e) { /* noop */ }
      ids = Array.from(new Set(ids)).sort((a, b) => a - b);
    }
    if (ids.length > MAX_MAPS_SCAN) ids = ids.slice(0, MAX_MAPS_SCAN);
    for (const mid of ids) {
      let mapData = null;
      try { mapData = md.map(mid); } catch (e) { mapData = null; }
      if (!mapData) continue;
      const mi = Array.isArray(infos) ? infos[mid] : null;
      const mapName = mi && mi.name ? String(mi.name) : '';
      const events = Array.isArray(mapData.events) ? mapData.events : [];
      for (let ei = 1; ei < events.length; ei++) {
        const ev = events[ei];
        if (!ev || typeof ev !== 'object') continue;
        const pages = Array.isArray(ev.pages) ? ev.pages : [];
        const texts = [];
        for (let pi = 0; pi < pages.length; pi++) {
          const list = Array.isArray(pages[pi] && pages[pi].list) ? pages[pi].list : [];
          for (let ci = 0; ci < list.length; ci++) {
            const t = normText(commandText(list[ci]));
            if (t) texts.push({ t: t, page: pi, cmdIndex: ci, code: Number(list[ci].code) || 0 });
          }
        }
        if (texts.length) maps.push({ mapId: mid, mapName: mapName, eventId: posInt(ev.id) || ei, name: str(ev.name), x: Number(ev.x) || 0, y: Number(ev.y) || 0, pages: pages, texts: texts });
      }
    }
    try {
      const ces = md.commonEvents();
      if (Array.isArray(ces)) {
        for (let ci2 = 1; ci2 < ces.length && ci2 <= 2000; ci2++) {
          const ce = ces[ci2];
          if (!ce || typeof ce !== 'object') continue;
          const list = Array.isArray(ce.list) ? ce.list : [];
          const texts = [];
          for (let k = 0; k < list.length; k++) {
            const t = normText(commandText(list[k]));
            if (t) texts.push({ t: t, page: 0, cmdIndex: k, code: Number(list[k].code) || 0 });
          }
          if (texts.length) common.push({ commonEventId: ci2, name: str(ce.name), trigger: Number(ce.trigger) || 0, switchId: posInt(ce.switchId), list: list, texts: texts });
        }
      }
    } catch (e) { /* нет CommonEvents */ }
    const rec = { ts: Date.now(), maps: maps, common: common };
    if (this._scan.size >= 8) this._scan.clear();
    this._scan.set(key, rec);
    return rec;
  }

  // Поиск строки в событиях MV/MZ. Возвращает совпадения без тяжёлых данных.
  findTextEvents(exe, text, opts) {
    const o = opts || {};
    const eng = this._engine(exe);
    if (eng !== 'mv' && eng !== 'mz') return [];
    const q = normText(text);
    if (!q) return [];
    const scan = this._scanMv(exe);
    const out = [];
    const max = Math.max(1, Math.min(50, Number(o.limit) || 12));
    const eq = (t) => t === q;
    for (const ev of scan.maps) {
      for (const tx of ev.texts) {
        if (!eq(tx.t)) continue;
        out.push({
          mapId: ev.mapId, mapName: ev.mapName, eventId: ev.eventId,
          name: ev.name, x: ev.x, y: ev.y, page: tx.page, cmdIndex: tx.cmdIndex, code: tx.code
        });
        break;
      }
      if (out.length >= max) break;
    }
    for (const ce of scan.common) {
      if (out.length >= max) break;
      for (const tx of ce.texts) {
        if (!eq(tx.t)) continue;
        out.push({ mapId: 0, commonEvent: true, commonEventId: ce.commonEventId, name: ce.name, trigger: ce.trigger, switchId: ce.switchId, page: 0, cmdIndex: tx.cmdIndex, code: tx.code });
        break;
      }
    }
    return out;
  }

  // Код/содержимое события MV/MZ: страницы, команды, расшифровка, переводы.
  async eventCode(exe, mapId, eventId, opts) {
    const o = opts || {};
    const eng = this._engine(exe);
    if (eng !== 'mv' && eng !== 'mz') {
      return await this._eventCodeOther(exe, mapId, eventId, o);
    }
    const mid = posInt(mapId), eid = posInt(eventId);
    if (!mid || !eid) return { ok: false, status: 'invalid_input', error: 'нужны mapId и eventId' };
    const md = this._mvData(exe);
    const mapData = md.map(mid);
    if (!mapData) return { ok: false, status: 'not_found', error: 'карта #' + mid + ' не найдена' };
    const ev = Array.isArray(mapData.events) ? mapData.events[eid] : null;
    if (!ev || typeof ev !== 'object') return { ok: false, status: 'not_found', error: 'событие #' + eid + ' на карте #' + mid + ' не найдено' };
    const infos = md.mapInfos();
    const mapName = (Array.isArray(infos) && infos[mid] && infos[mid].name) ? String(infos[mid].name) : '';
    const trs = (() => { try { return this.deps.trs && typeof this.deps.trs.get === 'function' ? this.deps.trs.get(exe) : {}; } catch (e) { return {}; } })();
    const from = (() => { try { return this.deps.fromOf ? this.deps.fromOf(exe) : ''; } catch (e) { return ''; } })();
    const to = (() => { try { return this.deps.toOf ? this.deps.toOf() : ''; } catch (e) { return ''; } })();
    const pages = [];
    for (let pi = 0; pi < (Array.isArray(ev.pages) ? ev.pages.length : 0); pi++) {
      const pg = ev.pages[pi];
      const list = Array.isArray(pg && pg.list) ? pg.list : [];
      const sum = pageSummary(pg, pi);
      const commands = [];
      for (let ci = 0; ci < list.length; ci++) {
        const cmd = list[ci];
        const dec = previewLib.decodeCommand(cmd, { engine: 'mv' });
        const rawText = commandText(cmd);
        const item = { index: ci, code: Number(cmd && cmd.code) || 0, indent: Number(cmd && cmd.indent) || 0, text: rawText || dec.text, desc: dec.text };
        if (rawText) {
          const cached = trs[rawText];
          if (cached && cached.dst) item.translated = String(cached.dst);
          else if (o.translate && typeof this.deps.translateForGame === 'function' && from && to) {
            try {
              const r = await this.deps.translateForGame(rawText, from, to, exe, null);
              if (r && r.translated) item.translated = String(r.translated);
            } catch (e) { /* перевод не обязателен */ }
          }
        }
        commands.push(item);
      }
      pages.push(Object.assign(sum, { design: (pg && pg.design) || '', commands: commands }));
    }
    return {
      ok: true, engine: eng, mapId: mid, mapName: mapName, eventId: eid,
      name: str(ev.name), x: Number(ev.x) || 0, y: Number(ev.y) || 0,
      pages: pages, refs: mergeRefs({ pages: ev.pages || [] })
    };
  }

  // RGSS и прочие движки: пробуем preview инспектора (страницы/команды).
  async _eventCodeOther(exe, mapId, eventId, o) {
    const mid = posInt(mapId), eid = posInt(eventId);
    if (!mid || !eid) return { ok: false, status: 'invalid_input', error: 'нужны mapId и eventId' };
    const insp = this.deps.inspector;
    if (!insp || typeof insp.preview !== 'function') {
      return { ok: false, status: 'unsupported', error: 'код событий этого движка недоступен' };
    }
    try {
      const pv = await insp.preview(exe, { mapId: mid, eventId: eid });
      if (!pv || pv.ok === false) return { ok: false, status: (pv && pv.status) || 'not_found', error: String((pv && pv.error) || 'предпросмотр недоступен') };
      const trs = (() => { try { return this.deps.trs ? this.deps.trs.get(exe) : {}; } catch (e) { return {}; } })();
      const pages = (Array.isArray(pv.pages) ? pv.pages : []).map((pg, i) => {
        const cmds = (Array.isArray(pg.commands) ? pg.commands : []).map((c, ci) => {
          const t = String(c && c.text !== undefined ? c.text : '');
          const item = { index: ci, code: Number(c && c.code) || 0, indent: Number(c && c.indent) || 0, text: t, desc: t };
          // raw-строка команды (401/405) не всегда отдаётся адаптером — берём из text после «Текст: «…»».
          const m = /Текст[^:]*: «(.*)»$/.exec(t);
          if (m) { item.text = m[1]; if (trs[m[1]] && trs[m[1]].dst) item.translated = String(trs[m[1]].dst); }
          return item;
        });
        return Object.assign({ index: i }, pageSummary({ trigger: pg.trigger, conditions: {} }, i), { commands: cmds });
      });
      return { ok: true, engine: this._engine(exe), mapId: mid, eventId: eid, name: str(pv.event && pv.event.name) || str(pv.name), x: Number(pv.event && pv.event.x) || 0, y: Number(pv.event && pv.event.y) || 0, pages: pages, refs: { switches: [], variables: [] }, note: 'код события получен через предпросмотр инспектора' };
    } catch (e) {
      return { ok: false, status: 'error', error: String(e && e.message || e) };
    }
  }

  // Контекст строки лога: где встречается, какие переменные/переключатели,
  // какие варианты (страницы) есть у события.
  async messageContext(exe, entry) {
    const e = entry || {};
    const src = str(e.src);
    const out = {
      ok: true, text: src, engine: this._engine(exe),
      matches: [], events: [], switches: [], variables: [],
      note: ''
    };
    const matches = this.findTextEvents(exe, src, { limit: 12 });
    out.matches = matches;
    // Если хук прислал точный контекст mapId/eventId — добавляем его даже
    // без совпадения по тексту (например, текст собран из переменных).
    const ctxMap = posInt(e.mapId), ctxEv = posInt(e.eventId);
    if (ctxMap && ctxEv && !matches.some(m => m.mapId === ctxMap && m.eventId === ctxEv)) {
      matches.unshift({ mapId: ctxMap, eventId: ctxEv, page: Number.isInteger(Number(e.page)) ? Number(e.page) : 0, cmdIndex: Number.isInteger(Number(e.cmdIndex)) ? Number(e.cmdIndex) : -1, fromHook: true });
    }
    if (!matches.length && this._engine(exe) !== 'mv' && this._engine(exe) !== 'mz') {
      out.note = 'событийная модель этого движка недоступна (только строка перевода)';
    }
    if ((this._engine(exe) === 'mv' || this._engine(exe) === 'mz') && ctxMap && ctxEv) {
      try {
        const det = await this.eventCode(exe, ctxMap, ctxEv, { translate: false });
        if (det && det.ok) {
          out.events.push(det);
          if (!out.matches.length) out.matches.push({ mapId: ctxMap, eventId: ctxEv, page: 0, cmdIndex: -1, fromHook: true });
        }
      } catch (err) { /* контекст не критичен */ }
    }
    for (const m of matches) {
      if (m.commonEvent) {
        // Общее событие: разбираем его список через MvData.
        try {
          const md = this._mvData(exe);
          const ces = md.commonEvents();
          const ce = Array.isArray(ces) ? ces[m.commonEventId] : null;
          if (ce) {
            const evLike = { pages: [{ conditions: {}, list: ce.list || [] }] };
            const refs = mergeRefs(evLike);
            out.events.push({ commonEvent: true, commonEventId: m.commonEventId, name: m.name, trigger: m.trigger, switchId: m.switchId, refs: refs });
            for (const s of refs.switches) out.switches.push(s);
            for (const v of refs.variables) out.variables.push(v);
          }
        } catch (err) { /* noop */ }
        continue;
      }
      if (m.fromHook && !m.mapName && (this._engine(exe) === 'mv' || this._engine(exe) === 'mz')) {
        // будет добавлен через out.events ниже
      }
      try {
        const det = await this.eventCode(exe, m.mapId, m.eventId, { translate: false });
        if (!det || !det.ok) continue;
        out.events.push({
          mapId: m.mapId, mapName: m.mapName || det.mapName, eventId: m.eventId,
          name: det.name, x: det.x, y: det.y,
          matched: { page: m.page, cmdIndex: m.cmdIndex, code: m.code },
          variants: det.pages.map(pg => ({
            index: pg.index, trigger: pg.trigger, triggerName: pg.triggerName,
            conditions: pg.conditions, commandsCount: pg.commands.length
          })),
          refs: det.refs
        });
        for (const s of det.refs.switches) out.switches.push(s);
        for (const v of det.refs.variables) out.variables.push(v);
      } catch (err) { /* noop */ }
    }
    // Дедупликация переменных/переключателей по id и подписи.
    const names = this._names(exe);
    const sw = new Map(), vr = new Map();
    for (const s of out.switches) {
      const cur = sw.get(s.id) || Object.assign({ id: s.id }, this._label(exe, 'switch', s.id), { on: [], off: [], via: [], pages: [], events: [] });
      if (s.on && s.on.length) cur.on = Array.from(new Set(cur.on.concat(s.on)));
      if (s.off && s.off.length) cur.off = Array.from(new Set(cur.off.concat(s.off)));
      cur.via = Array.from(new Set(cur.via.concat(s.via || [])));
      cur.pages = Array.from(new Set(cur.pages.concat(s.pages || []))).sort((a, b) => a - b);
      sw.set(s.id, cur);
    }
    for (const v of out.variables) {
      const cur = vr.get(v.id) || Object.assign({ id: v.id }, this._label(exe, 'variable', v.id), { via: [], pages: [], cmds: [] });
      cur.via = Array.from(new Set(cur.via.concat(v.via || [])));
      cur.pages = Array.from(new Set(cur.pages.concat(v.pages || []))).sort((a, b) => a - b);
      if (v.commands) cur.cmds = (cur.cmds || []).concat(v.commands.slice(0, 20));
      vr.set(v.id, cur);
    }
    out.switches = Array.from(sw.values()).sort((a, b) => a.id - b.id);
    out.variables = Array.from(vr.values()).sort((a, b) => a.id - b.id);
    // Неиспользованные имена из System — пригодятся UI для подписи.
    out.names = { switches: names.switches, variables: names.variables };
    return out;
  }
}

module.exports = { EventContext, commandText, refsOfPage, mergeRefs, pageSummary };
