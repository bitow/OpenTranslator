'use strict';
// ============================================================
// OpenTranslator 0.92 — редактор карт RPG Maker MV/MZ (+ чтение RGSS).
//
// API (все функции возвращают объект, исключения наружу не бросают):
//   findMaps(gameExe, opts)  -> {ok, engine, maps:[{id, rel, name?}], note?}
//   readMap(gameExe, mapId, opts)
//                            -> {ok, engine, mapId, rel, width, height,
//                                tilesetId, events:[...], editable, note?, raw?}
//   patchMap(gameExe, mapId, patch, opts)
//                            -> {ok, mapId, backup, changed, ...}
//   liveActs(engine, patch)  -> Array<{act, args}> (+ .notes: string[])
//   eventCommandsSummary(map) -> сводка текстовых команд карты
//   listTextCommands(commands) -> [{index, code, kind, text, ...}]
//
// Безопасность:
//   • mapId — только целое 1..9999 (число или строка из цифр); имя файла
//     строится самим модулем, путь проверяется на выход за gameDir
//     (включая realpath — symlink-побег отклоняется);
//   • чтение файла карты — не больше MAX_MAP_FILE_BYTES;
//   • patchMap никогда не перезаписывает карту без резервной копии:
//     бэкап создаётся и сверяется побайтно, при отказе запись отменяется;
//   • запись атомарная (tmp + rename), после записи JSON перечитывается;
//   • RGSS: только чтение (best-effort через decodeMarshal из
//     rgssscripts.js); правка файла не поддерживается — live-действия.
//
// Формат карты MV/MZ: www/data/MapNNN.json (MV) или data/MapNNN.json (MZ).
// ============================================================
const fs = require('fs');
const path = require('path');
const engineLib = require('./engine');
const rgssscripts = require('./rgssscripts');

const MAX_MAP_FILE_BYTES = 40 * 1024 * 1024;
const MAX_COMMANDS_JSON_BYTES = 5 * 1024 * 1024;
const MAX_COMMANDS_PER_PAGE = 20000;
const MAX_NOTE_LEN = 100000;
const MAX_NAME_LEN = 256;
const MAX_DISPLAY_NAME_LEN = 200;
const MAX_CHAR_NAME_LEN = 255;
const MAX_PAGES_PER_EVENT = 100;
const MAX_ADD_EVENTS = 500;
const MAX_REMOVE_EVENTS = 5000;
const MAX_TILE_SEGMENTS = 1000;
const MAX_TILE_NUMBERS = 6000000;
const MAX_TILE_ID = 1000000;
const MAX_VAR_VALUE = 1000000000;
const MAX_DIM = 100000;

const COND_BOOL_KEYS = ['actorValid', 'itemValid', 'selfSwitchValid', 'switch1Valid', 'switch2Valid', 'variableValid'];
const COND_ID_KEYS = ['actorId', 'itemId', 'switch1Id', 'switch2Id', 'variableId'];
const COND_ALL = new Set(COND_BOOL_KEYS.concat(COND_ID_KEYS, ['variableValue', 'selfSwitchCh']));
const GRAPHIC_KEYS = new Set(['characterName', 'characterIndex', 'direction', 'pattern']);
const PATCH_KEYS = new Set(['events', 'addEvents', 'removeEvents', 'tiles', 'note', 'displayName', 'dryRun']);
const EVENT_PATCH_KEYS = new Set(['x', 'y', 'name', 'pages']);
const EVENT_ADD_KEYS = new Set(['id', 'x', 'y', 'name', 'pages']);
const PAGE_PATCH_KEYS = new Set(['index', 'trigger', 'priorityType', 'through', 'conditions', 'graphic']);
const PAGE_ADD_KEYS = new Set(['trigger', 'priorityType', 'through', 'conditions', 'graphic', 'direction', 'pattern', 'list']);
const TILE_SEG_KEYS = new Set(['start', 'data']);
// Действия, реально существующие в server/cheatmv.js (ACTS).
const LIVE_ACTS = new Set([
  'switch.set', 'var.set',
  'map.tp', 'map.tpEvent',
  'map.eventStart', 'map.eventSelfSwitch', 'map.eventErase', 'map.eventMove'
]);

// ------------------------------------------------------------
// Мелкие хелперы.
// ------------------------------------------------------------
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
function isInt(v) { return typeof v === 'number' && Number.isInteger(v); }
function strictInt(v, min, max) { return isInt(v) && v >= min && v <= max; }
function fail(status, error, extra) {
  const out = { ok: false, status: status || 'error', error: String(error || 'ошибка') };
  if (extra && typeof extra === 'object') {
    for (const k of Object.keys(extra)) if (extra[k] !== undefined) out[k] = extra[k];
  }
  return out;
}

// mapId: только целое 1..9999 (число или строка из 1..4 цифр).
function parseMapId(v) {
  if (isInt(v)) return (v >= 1 && v <= 9999) ? v : 0;
  if (typeof v === 'string' && /^\d{1,4}$/.test(v)) {
    const n = Number(v);
    return (n >= 1 && n <= 9999) ? n : 0;
  }
  return 0;
}

function insideDir(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function safeRealInside(base, target) {
  try {
    const rb = fs.realpathSync(base);
    const rt = fs.realpathSync(target);
    return insideDir(rb, rt);
  } catch (e) { return false; }
}
function relFromRoot(root, p) {
  try { return path.relative(root, p).split(path.sep).join('/'); } catch (e) { return String(p || ''); }
}

// gameExe — путь к exe или к каталогу игры. Возвращает {dir, exe} или {error}.
function resolveGameRoot(gameExe) {
  if (typeof gameExe !== 'string' || !gameExe.trim()) return { error: 'нужен путь к игре (gameExe)' };
  const abs = path.resolve(gameExe.trim());
  let st = null;
  try { st = fs.statSync(abs); } catch (e) { st = null; }
  const dir = (st && st.isDirectory()) ? abs : path.dirname(abs);
  let dst = null;
  try { dst = fs.statSync(dir); } catch (e) { dst = null; }
  if (!dst || !dst.isDirectory()) return { error: 'каталог игры не найден: ' + dir };
  const exe = (st && st.isFile()) ? abs : path.join(dir, 'Game.exe');
  return { dir: dir, exe: exe };
}
function detectEngineSafe(rootDir) {
  try {
    const info = engineLib.detectEngineInfo(rootDir);
    return isObj(info) ? info : { engine: 'other', rgssVersion: null };
  } catch (e) { return { engine: 'other', rgssVersion: null }; }
}

// ------------------------------------------------------------
// Каталоги данных MV/MZ и RGSS.
// ------------------------------------------------------------
const JSON_MAP_RE = /^Map(\d{1,4})\.json$/i;
const RGSS_MAP_RE = /^Map(\d{1,4})\.(rxdata|rvdata2|rvdata)$/i;

function listJsonMaps(dir) {
  try { return fs.readdirSync(dir).filter(f => JSON_MAP_RE.test(f)); } catch (e) { return []; }
}

// Выбор каталога данных MV/MZ: www/data (MV) или data (MZ).
// Если движок ещё не определён, движок выводится из раскладки.
function pickDataLayout(rootDir, detectedEngine) {
  const known = (detectedEngine === 'mv' || detectedEngine === 'mz') ? detectedEngine : null;
  const cands = known === 'mz' ? ['data', 'www/data'] : ['www/data', 'data'];
  for (const relDir of cands) {
    const abs = path.join(rootDir, ...relDir.split('/'));
    let st = null;
    try { st = fs.statSync(abs); } catch (e) { st = null; }
    if (!st || !st.isDirectory()) continue;
    const files = listJsonMaps(abs);
    if (files.length) {
      const engine = known || (relDir === 'www/data' ? 'mv' : 'mz');
      return { engine: engine, dataDir: abs, relDir: relDir, count: files.length };
    }
  }
  if (known) {
    for (const relDir of cands) {
      const abs = path.join(rootDir, ...relDir.split('/'));
      let st = null;
      try { st = fs.statSync(abs); } catch (e) { st = null; }
      if (st && st.isDirectory()) return { engine: known, dataDir: abs, relDir: relDir, count: 0 };
    }
  }
  return null;
}

function findRgssDataDir(rootDir) {
  // На Windows 'Data' и 'data' — один каталог; на регистрозависимой ФС
  // проверяем оба варианта (стандарт RGSS — Data).
  for (const name of ['Data', 'data']) {
    const abs = path.join(rootDir, name);
    let st = null;
    try { st = fs.statSync(abs); } catch (e) { st = null; }
    if (st && st.isDirectory()) return abs;
  }
  return null;
}

// Файл карты MV/MZ по id: имя строим сами (никаких пользовательских
// сегментов пути); поддерживаем Map001.json и Map0001.json.
function findJsonMapFile(dataDir, id) {
  let names = [];
  try { names = fs.readdirSync(dataDir); } catch (e) { return null; }
  let best = null;
  for (const f of names) {
    const m = JSON_MAP_RE.exec(f);
    if (!m) continue;
    if (Number(m[1]) !== id) continue;
    if (best === null || f.length < best.length || (f.length === best.length && f < best)) best = f;
  }
  if (!best) return null;
  const abs = path.resolve(dataDir, best);
  if (!insideDir(dataDir, abs)) return null;
  let st = null;
  try { st = fs.statSync(abs); } catch (e) { return null; }
  if (!st.isFile()) return null;
  return { file: best, abs: abs, size: st.size };
}

// Список RGSS-карт по файлам Data/MapNNN.(rxdata|rvdata|rvdata2),
// по одному файлу на id с учётом версии RGSS.
function listRgssMapFiles(dataDir, rgssVersion) {
  let names = [];
  try { names = fs.readdirSync(dataDir); } catch (e) { return []; }
  const priority = rgssVersion === 3 ? ['rvdata2', 'rvdata', 'rxdata']
    : rgssVersion === 2 ? ['rvdata', 'rvdata2', 'rxdata']
      : rgssVersion === 1 ? ['rxdata', 'rvdata2', 'rvdata']
        : ['rvdata2', 'rvdata', 'rxdata'];
  const byId = new Map();
  for (const f of names) {
    const m = RGSS_MAP_RE.exec(f);
    if (!m) continue;
    const id = Number(m[1]);
    if (!(id >= 1 && id <= 9999)) continue;
    const ext = m[2].toLowerCase();
    let rank = priority.indexOf(ext);
    if (rank < 0) rank = 99;
    const cur = byId.get(id);
    if (!cur || rank < cur.rank || (rank === cur.rank && f < cur.file)) {
      byId.set(id, { id: id, file: f, ext: ext, rank: rank });
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.id - b.id);
}

// Имена карт из MapInfos.json — только для подписи (список карт строится
// по файлам Map*.json, MapInfos не является источником списка).
function readMapInfosNames(dataDir) {
  try {
    const abs = path.join(dataDir, 'MapInfos.json');
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > 10 * 1024 * 1024) return null;
    const arr = JSON.parse(fs.readFileSync(abs, 'utf8'));
    if (!Array.isArray(arr)) return null;
    const names = {};
    for (let i = 1; i < arr.length; i++) {
      const it = arr[i];
      if (!isObj(it)) continue;
      const id = parseMapId(it.id) || i;
      const nm = it.name === null || it.name === undefined ? '' : String(it.name);
      if (id && nm) names[id] = nm;
    }
    return names;
  } catch (e) { return null; }
}

// ------------------------------------------------------------
// RGSS Marshal → JS (только типы, которые понимает rgssscripts).
// Реальные карты RGSS содержат Table/RPG::Map (Marshal 'u'/'o') —
// декодер их не поддерживает, ошибка обрабатывается вызывающим кодом.
// ------------------------------------------------------------
function marshalToJs(o, depth) {
  const d = depth || 0;
  if (d > 64 || !o || typeof o !== 'object') return null;
  switch (o.t) {
    case 'nil': return null;
    case 'bool': return !!o.v;
    case 'int': return o.v;
    case 'str': return Buffer.isBuffer(o.b) ? o.b.toString('utf8') : String(o.b || '');
    case 'sym': return String(o.s);
    case 'arr': return (Array.isArray(o.a) ? o.a : []).map(x => marshalToJs(x, d + 1));
    case 'ivar': {
      const inner = marshalToJs(o.inner, d + 1);
      const obj = {};
      const ivs = Array.isArray(o.iv) ? o.iv : [];
      for (const pair of ivs) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const k = pair[0];
        let key = '';
        if (k && k.t === 'sym') key = String(k.s || '').replace(/^@/, '');
        else if (k && k.t === 'str') key = (Buffer.isBuffer(k.b) ? k.b.toString('utf8') : String(k.b || '')).replace(/^@/, '');
        if (!key) continue;
        obj[key] = marshalToJs(pair[1], d + 1);
      }
      if (inner !== null && typeof inner === 'object' && !Array.isArray(inner)) return Object.assign(inner, obj);
      if (Object.keys(obj).length || inner === null) return obj;
      return inner;
    }
    default:
      return null;
  }
}

function summarizeRgssMap(js) {
  const rawW = isObj(js) ? (js.width !== undefined ? js.width : js.map_width) : undefined;
  const rawH = isObj(js) ? (js.height !== undefined ? js.height : js.map_height) : undefined;
  const width = rawW === undefined || rawW === null ? null : Number(rawW);
  const height = rawH === undefined || rawH === null ? null : Number(rawH);
  const tsRaw = isObj(js) ? (js.tilesetId !== undefined ? js.tilesetId : js.tileset_id) : undefined;
  const tilesetId = tsRaw === undefined || tsRaw === null ? null : Number(tsRaw);
  const eventsOut = [];
  const src = isObj(js) ? js.events : null;
  const entries = [];
  if (Array.isArray(src)) {
    src.forEach((ev, idx) => { if (isObj(ev)) entries.push({ idx: idx, ev: ev }); });
  } else if (isObj(src)) {
    for (const k of Object.keys(src)) {
      if (isObj(src[k])) entries.push({ idx: Number(k) || 0, ev: src[k] });
    }
  }
  for (const ent of entries) {
    const ev = ent.ev;
    const id = parseMapId(ev.id) || parseMapId(ent.idx) || (eventsOut.length + 1);
    const pages = Array.isArray(ev.pages) ? ev.pages.map((pg, pi) => summarizePage(pg, pi)) : [];
    eventsOut.push({
      id: id,
      x: ev.x === undefined ? null : ev.x,
      y: ev.y === undefined ? null : ev.y,
      name: ev.name === null || ev.name === undefined ? '' : String(ev.name),
      pages: pages
    });
  }
  eventsOut.sort((a, b) => a.id - b.id);
  return { width: width, height: height, tilesetId: tilesetId, events: eventsOut };
}

// ------------------------------------------------------------
// Команды событий: компактный вид и извлечение текста.
// ------------------------------------------------------------
function commandParams(c) {
  if (!c || typeof c !== 'object') return [];
  if (Array.isArray(c.parameters)) return c.parameters;
  if (Array.isArray(c.params)) return c.params;
  return [];
}
function cmdToCompact(c) {
  const code = c && Number.isFinite(Number(c.code)) ? Number(c.code) : 0;
  const indent = c && Number.isFinite(Number(c.indent)) ? Number(c.indent) : 0;
  return { code: code, indent: indent, params: commandParams(c).slice() };
}

// Текстовые команды MV/MZ (и RGSS): 401/405 — строки текста, 101/105 —
// заголовки (101: имя говорящего в parameters[4], 105: скорость/без пропуска),
// 102 — варианты выбора (parameters[0] — массив строк), 402 — ветка выбора.
// Возвращает [{index, code, kind, text, choiceIndex?, params?}].
function listTextCommands(commands) {
  const out = [];
  const list = Array.isArray(commands) ? commands : [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (!c || typeof c !== 'object') continue;
    const code = Number(c.code) || 0;
    const p = commandParams(c);
    if (code === 101) {
      const speaker = p.length > 4 && p[4] !== null && p[4] !== undefined ? String(p[4]) : '';
      out.push({ index: i, code: 101, kind: 'textHeader', text: speaker, params: p.slice() });
    } else if (code === 401) {
      const t = p[0] === null || p[0] === undefined ? '' : String(p[0]);
      if (t !== '') out.push({ index: i, code: 401, kind: 'text', text: t });
    } else if (code === 405) {
      const t = p[0] === null || p[0] === undefined ? '' : String(p[0]);
      if (t !== '') out.push({ index: i, code: 405, kind: 'scrollText', text: t });
    } else if (code === 105) {
      out.push({ index: i, code: 105, kind: 'scrollHeader', text: '', params: p.slice() });
    } else if (code === 102) {
      const choices = Array.isArray(p[0]) ? p[0] : [];
      for (let ci = 0; ci < choices.length; ci++) {
        const t = choices[ci] === null || choices[ci] === undefined ? '' : String(choices[ci]);
        if (t !== '') out.push({ index: i, code: 102, kind: 'choice', choiceIndex: ci, text: t });
      }
    } else if (code === 402) {
      const t = p[1] === null || p[1] === undefined ? '' : String(p[1]);
      if (t !== '') out.push({ index: i, code: 402, kind: 'choiceBranch', choiceIndex: Number(p[0]) || 0, text: t });
    }
  }
  return out;
}

// Сводка страницы (для readMap и RGSS-чтения).
function summarizePage(page, idx) {
  const pg = isObj(page) ? page : {};
  const list = Array.isArray(pg.list) ? pg.list : [];
  const commands = list.map(cmdToCompact);
  let graphic = { characterName: '', characterIndex: 0, direction: 2, pattern: 0 };
  if (isObj(pg.image)) graphic = pg.image;
  else if (isObj(pg.graphic)) graphic = pg.graphic;
  const cond = isObj(pg.conditions) ? pg.conditions : (isObj(pg.condition) ? pg.condition : {});
  const pt = pg.priorityType !== undefined ? pg.priorityType : pg.priority_type;
  return {
    index: idx,
    trigger: pg.trigger === undefined ? 0 : pg.trigger,
    priorityType: pt === undefined ? 0 : pt,
    through: !!pg.through,
    conditions: cond,
    direction: pg.direction === undefined ? 2 : pg.direction,
    graphic: graphic,
    listLen: list.length,
    commands: commands,
    textCommands: listTextCommands(commands)
  };
}

function collectMapPages(src) {
  // Понимает сырую карту (events[] с list) и результат readMap (events[]
  // со страницами, где готовые commands).
  const out = [];
  const evs = Array.isArray(src.events) ? src.events : [];
  for (let i = 0; i < evs.length; i++) {
    const ev = evs[i];
    if (!isObj(ev)) continue;
    const evId = parseMapId(ev.id) || (i || 1);
    const pages = Array.isArray(ev.pages) ? ev.pages : [];
    for (let pi = 0; pi < pages.length; pi++) {
      const pg = pages[pi];
      if (!isObj(pg)) continue;
      let cmds = null;
      if (Array.isArray(pg.commands)) cmds = pg.commands;
      else if (Array.isArray(pg.list)) cmds = pg.list;
      if (!cmds) continue;
      const norm = cmds.map(cmdToCompact);
      out.push({
        eventId: evId,
        eventName: ev.name === null || ev.name === undefined ? '' : String(ev.name),
        x: ev.x === undefined ? null : ev.x,
        y: ev.y === undefined ? null : ev.y,
        pageIndex: Number.isInteger(pg.index) ? pg.index : pi,
        commands: norm
      });
    }
  }
  return out;
}

// Сводка всех текстовых команд карты: принимает сырую карту, результат
// readMap (с raw или без) — возвращает события/страницы/команды и тексты.
function eventCommandsSummary(map) {
  let res = map;
  if (isObj(map) && map.ok === true && isObj(map.raw)) res = map.raw;
  if (!isObj(res)) return fail('invalid_input', 'eventCommandsSummary: нужен объект карты');
  const pages = collectMapPages(res);
  const texts = [];
  const eventIds = new Set();
  let commandCount = 0;
  for (const p of pages) {
    commandCount += p.commands.length;
    eventIds.add(p.eventId);
    const list = listTextCommands(p.commands);
    for (const x of list) {
      const item = {
        eventId: p.eventId,
        eventName: p.eventName,
        pageIndex: p.pageIndex,
        index: x.index,
        code: x.code,
        kind: x.kind,
        text: x.text
      };
      if (x.choiceIndex !== undefined) item.choiceIndex = x.choiceIndex;
      if (x.params !== undefined) item.params = x.params;
      texts.push(item);
    }
  }
  return {
    ok: true,
    mapId: isObj(map) && map.mapId !== undefined ? map.mapId : null,
    width: res.width !== undefined ? res.width : null,
    height: res.height !== undefined ? res.height : null,
    tilesetId: res.tilesetId !== undefined ? res.tilesetId : null,
    events: eventIds.size,
    pages: pages.length,
    commands: commandCount,
    textCommands: texts
  };
}

// ------------------------------------------------------------
// findMaps
// ------------------------------------------------------------
function findRgssMaps(rootDir, dataDir, rgssVersion, detectedEngine) {
  const entries = listRgssMapFiles(dataDir, rgssVersion);
  const relDir = relFromRoot(rootDir, dataDir);
  if (!entries.length) {
    const eng = detectedEngine === 'rgss' ? 'rgss' : (detectedEngine || 'other');
    return { ok: true, engine: eng, maps: [], note: 'RGSS: файлы карт Data/MapNNN.rxdata|rvdata|rvdata2 не найдены' };
  }
  const maps = [];
  const errors = [];
  let failed = 0;
  for (const ent of entries) {
    const abs = path.join(dataDir, ent.file);
    try {
      const buf = fs.readFileSync(abs);
      if (buf.length > MAX_MAP_FILE_BYTES) { failed++; continue; }
      const dec = rgssscripts.decodeMarshal(buf);
      const js = marshalToJs(dec.root);
      const mapLike = isObj(js) && (js.width !== undefined || js.height !== undefined || js.events !== undefined || js.data !== undefined);
      if (!mapLike) { failed++; continue; }
      const item = { id: ent.id, rel: relDir + '/' + ent.file };
      const nm = js.displayName !== undefined ? js.displayName : js.display_name;
      if (nm !== undefined && nm !== null && String(nm) !== '') item.name = String(nm);
      maps.push(item);
    } catch (e) {
      failed++;
      if (errors.length < 3) errors.push(ent.file + ': ' + String(e && e.message || e));
    }
  }
  maps.sort((a, b) => a.id - b.id);
  const out = { ok: true, engine: 'rgss', maps: maps };
  if (!maps.length) {
    out.note = 'RGSS: карты не декодированы встроенным Marshal-декодером (Table/RPG::Map не поддерживаются)' +
      (errors.length ? ': ' + errors.join('; ') : '') + '; доступно только live-чтение запущенной игры';
  } else if (failed) {
    out.note = 'RGSS: прочитано карт ' + maps.length + ', не декодировано файлов: ' + failed;
  }
  return out;
}

function findMaps(gameExe, opts) {
  const g = resolveGameRoot(gameExe);
  if (g.error) return fail('invalid_input', g.error, { engine: 'other', maps: [] });
  const rootDir = g.dir;
  const info = detectEngineSafe(rootDir);
  const detected = info.engine || 'other';

  const layout = pickDataLayout(rootDir, detected);
  if (layout) {
    const files = [];
    for (const f of listJsonMaps(layout.dataDir)) {
      const m = JSON_MAP_RE.exec(f);
      if (!m) continue;
      const id = Number(m[1]);
      if (!(id >= 1 && id <= 9999)) continue;
      files.push({ id: id, file: f });
    }
    files.sort((a, b) => a.id - b.id || a.file.length - b.file.length || (a.file < b.file ? -1 : 1));
    const names = readMapInfosNames(layout.dataDir);
    const maps = [];
    const seen = new Set();
    for (const it of files) {
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      const item = { id: it.id, rel: layout.relDir + '/' + it.file };
      if (names && names[it.id]) item.name = names[it.id];
      maps.push(item);
    }
    const out = { ok: true, engine: layout.engine, maps: maps };
    if (!maps.length) out.note = 'карты Map*.json не найдены в ' + layout.relDir;
    return out;
  }

  const rgssData = findRgssDataDir(rootDir);
  if (rgssData) return findRgssMaps(rootDir, rgssData, info.rgssVersion || null, detected);

  return { ok: true, engine: detected, maps: [], note: 'карты не найдены: нет каталога данных (www/data, data или Data)' };
}

// ------------------------------------------------------------
// readMap
// ------------------------------------------------------------
function readRgssMap(rootDir, dataDir, id, info, opts) {
  const entries = listRgssMapFiles(dataDir, info.rgssVersion || null);
  const ent = entries.find(x => x.id === id);
  if (!ent) {
    return fail('not_found', 'карта #' + id + ' не найдена в ' + relFromRoot(rootDir, dataDir), { engine: 'rgss', mapId: id, editable: false });
  }
  const abs = path.join(dataDir, ent.file);
  const rel = relFromRoot(rootDir, abs);
  if (!insideDir(rootDir, abs) || !insideDir(dataDir, abs)) {
    return fail('invalid_input', 'путь карты вне каталога игры', { engine: 'rgss', mapId: id, editable: false });
  }
  const note = 'RGSS: файл карты только для чтения; правка файла не поддерживается, доступны live-действия (liveActs) для запущенной игры';
  let js = null;
  let decodeErr = '';
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new Error('не файл');
    if (st.size > MAX_MAP_FILE_BYTES) throw new Error('файл больше ' + MAX_MAP_FILE_BYTES + ' байт');
    const dec = rgssscripts.decodeMarshal(fs.readFileSync(abs));
    js = marshalToJs(dec.root);
  } catch (e) {
    decodeErr = String(e && e.message || e);
  }
  if (!isObj(js)) {
    return fail('unsupported',
      'RGSS: карта #' + id + ' не декодируется встроенным Marshal-декодером' + (decodeErr ? ' (' + decodeErr + ')' : ''),
      { engine: 'rgss', mapId: id, rel: rel, editable: false, note: note });
  }
  const sum = summarizeRgssMap(js);
  const out = {
    ok: true,
    engine: 'rgss',
    mapId: id,
    rel: rel,
    width: sum.width,
    height: sum.height,
    tilesetId: sum.tilesetId,
    events: sum.events,
    editable: false,
    note: note
  };
  const includeRaw = !(opts && (opts.includeRaw === false || opts.raw === false));
  if (includeRaw) out.raw = js;
  return out;
}

function readMvMap(rootDir, layout, found, id, opts) {
  const rel = layout.relDir + '/' + found.file;
  if (!insideDir(rootDir, found.abs) || !insideDir(layout.dataDir, found.abs) || !safeRealInside(rootDir, found.abs)) {
    return fail('invalid_input', 'путь карты вне каталога игры', { engine: layout.engine, mapId: id, editable: true });
  }
  let st = null;
  try { st = fs.statSync(found.abs); } catch (e) { st = null; }
  if (!st || !st.isFile()) {
    return fail('not_found', 'карта #' + id + ' не найдена (' + rel + ')', { engine: layout.engine, mapId: id, editable: true });
  }
  if (st.size > MAX_MAP_FILE_BYTES) {
    return fail('invalid_input', 'файл карты больше ' + MAX_MAP_FILE_BYTES + ' байт', { engine: layout.engine, mapId: id, rel: rel, editable: true });
  }
  let map = null;
  try {
    const text = fs.readFileSync(found.abs, 'utf8').replace(/^\uFEFF/, '');
    map = JSON.parse(text);
  } catch (e) {
    return fail('parse_error', 'карта #' + id + ' повреждена (JSON): ' + String(e && e.message || e), { engine: layout.engine, mapId: id, rel: rel, editable: true });
  }
  if (!isObj(map)) {
    return fail('parse_error', 'карта #' + id + ': ожидался JSON-объект', { engine: layout.engine, mapId: id, rel: rel, editable: true });
  }
  const events = [];
  const evArr = Array.isArray(map.events) ? map.events : [];
  for (let i = 0; i < evArr.length; i++) {
    const ev = evArr[i];
    if (!isObj(ev)) continue;
    const evId = parseMapId(ev.id) || (i || (events.length + 1));
    const pages = Array.isArray(ev.pages) ? ev.pages.map((pg, pi) => summarizePage(pg, pi)) : [];
    events.push({
      id: evId,
      x: ev.x === undefined ? 0 : ev.x,
      y: ev.y === undefined ? 0 : ev.y,
      name: ev.name === null || ev.name === undefined ? '' : String(ev.name),
      pages: pages
    });
  }
  const out = {
    ok: true,
    engine: layout.engine,
    mapId: id,
    rel: rel,
    width: map.width !== undefined ? map.width : null,
    height: map.height !== undefined ? map.height : null,
    tilesetId: map.tilesetId !== undefined ? map.tilesetId : null,
    events: events,
    editable: true,
    note: map.note === null || map.note === undefined ? '' : String(map.note)
  };
  if (map.displayName !== undefined && map.displayName !== null && String(map.displayName) !== '') out.displayName = String(map.displayName);
  const includeRaw = !(opts && (opts.includeRaw === false || opts.raw === false));
  if (includeRaw) out.raw = map;
  return out;
}

function readMap(gameExe, mapId, opts) {
  const id = parseMapId(mapId);
  if (!id) return fail('invalid_input', 'mapId должен быть целым числом 1..9999');
  const g = resolveGameRoot(gameExe);
  if (g.error) return fail('invalid_input', g.error);
  const rootDir = g.dir;
  const info = detectEngineSafe(rootDir);
  const detected = info.engine || 'other';

  const layout = pickDataLayout(rootDir, detected);
  if (layout) {
    if (!layout.count) {
      return fail('not_found', 'карта #' + id + ' не найдена: в ' + layout.relDir + ' нет Map*.json', { engine: layout.engine, mapId: id, editable: true });
    }
    const found = findJsonMapFile(layout.dataDir, id);
    if (!found) {
      return fail('not_found', 'карта #' + id + ' не найдена (' + layout.relDir + '/Map' + String(id).padStart(3, '0') + '.json)', { engine: layout.engine, mapId: id, editable: true });
    }
    return readMvMap(rootDir, layout, found, id, opts);
  }

  const rgssData = findRgssDataDir(rootDir);
  if (rgssData) return readRgssMap(rootDir, rgssData, id, info, opts);

  return fail('not_found', 'карта #' + id + ' не найдена: каталог данных (www/data, data, Data) отсутствует', { engine: detected, mapId: id });
}

// ------------------------------------------------------------
// Валидация patchMap.
// ------------------------------------------------------------
function defaultConditions() {
  return {
    actorId: 1, actorValid: false,
    itemId: 1, itemValid: false,
    selfSwitchCh: 'A', selfSwitchValid: false,
    switch1Id: 1, switch1Valid: false,
    switch2Id: 1, switch2Valid: false,
    variableId: 1, variableValid: false, variableValue: 0
  };
}

function defaultPage() {
  return {
    conditions: defaultConditions(),
    direction: 2,
    pattern: 0,
    image: { characterName: '', characterIndex: 0, direction: 2, pattern: 0 },
    moveType: 0,
    moveSpeed: 3,
    moveFrequency: 3,
    moveRoute: { list: [{ code: 0, parameters: [] }], repeat: true, skippable: false, wait: false },
    priorityType: 0,
    through: false,
    walkAnime: true,
    stepAnime: false,
    directionFix: false,
    trigger: 0,
    list: [{ code: 0, indent: 0, parameters: [] }]
  };
}

function validateConditionsSpec(c, label) {
  if (!isObj(c)) return label + ': conditions должен быть объектом';
  for (const k of Object.keys(c)) {
    if (!COND_ALL.has(k)) return label + ': неизвестное поле conditions «' + k + '»';
  }
  for (const k of COND_BOOL_KEYS) {
    if (hasOwn(c, k) && typeof c[k] !== 'boolean') return label + ': conditions.' + k + ' должен быть boolean';
  }
  for (const k of COND_ID_KEYS) {
    if (hasOwn(c, k) && !strictInt(c[k], 1, 9999)) return label + ': conditions.' + k + ' должен быть целым 1..9999';
  }
  if (hasOwn(c, 'variableValue') && !strictInt(c.variableValue, -MAX_VAR_VALUE, MAX_VAR_VALUE)) {
    return label + ': conditions.variableValue должен быть целым в пределах ±' + MAX_VAR_VALUE;
  }
  if (hasOwn(c, 'selfSwitchCh') && !(typeof c.selfSwitchCh === 'string' && /^[A-D]$/.test(c.selfSwitchCh))) {
    return label + ': conditions.selfSwitchCh должен быть строкой A..D';
  }
  return null;
}

function applyConditions(page, spec) {
  if (!isObj(page.conditions)) page.conditions = defaultConditions();
  for (const k of Object.keys(spec)) page.conditions[k] = spec[k];
}

function validateGraphicSpec(g, label) {
  if (!isObj(g)) return label + ': graphic должен быть объектом';
  for (const k of Object.keys(g)) {
    if (!GRAPHIC_KEYS.has(k)) return label + ': неизвестное поле graphic «' + k + '»';
  }
  if (hasOwn(g, 'characterName')) {
    if (typeof g.characterName !== 'string') return label + ': graphic.characterName должен быть строкой';
    if (g.characterName.length > MAX_CHAR_NAME_LEN) return label + ': graphic.characterName длиннее ' + MAX_CHAR_NAME_LEN;
    if (/[\\/\0\r\n]/.test(g.characterName)) return label + ': graphic.characterName содержит недопустимые символы';
  }
  if (hasOwn(g, 'characterIndex') && !strictInt(g.characterIndex, 0, 7)) return label + ': graphic.characterIndex должен быть целым 0..7';
  if (hasOwn(g, 'direction') && !(isInt(g.direction) && (g.direction === 2 || g.direction === 4 || g.direction === 6 || g.direction === 8))) {
    return label + ': graphic.direction должен быть 2|4|6|8';
  }
  if (hasOwn(g, 'pattern') && !strictInt(g.pattern, 0, 2)) return label + ': graphic.pattern должен быть целым 0..2';
  return null;
}

function applyGraphic(page, g) {
  const targets = [];
  if (isObj(page.image)) targets.push(page.image);
  if (isObj(page.graphic)) targets.push(page.graphic);
  if (!targets.length) {
    page.image = { characterName: '', characterIndex: 0, direction: 2, pattern: 0 };
    targets.push(page.image);
  }
  for (const t of targets) {
    for (const k of Object.keys(g)) t[k] = g[k];
  }
}

function validParamValue(v, depth) {
  if (depth > 16) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(x => validParamValue(x, depth + 1));
  if (isObj(v)) {
    for (const k of Object.keys(v)) if (!validParamValue(v[k], depth + 1)) return false;
    return true;
  }
  return false;
}

function validateCommandList(list, label) {
  if (!Array.isArray(list)) return label + ': list должен быть массивом команд';
  if (list.length > MAX_COMMANDS_PER_PAGE) return label + ': слишком много команд (лимит ' + MAX_COMMANDS_PER_PAGE + ')';
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const cl = label + '.list[' + i + ']';
    if (!isObj(c)) return cl + ': ожидался объект команды';
    for (const k of Object.keys(c)) {
      if (k !== 'code' && k !== 'indent' && k !== 'parameters') return cl + ': неизвестное поле команды «' + k + '»';
    }
    if (!strictInt(c.code, 0, 9999)) return cl + ': code должен быть целым 0..9999';
    if (hasOwn(c, 'indent') && !strictInt(c.indent, 0, 20)) return cl + ': indent должен быть целым 0..20';
    if (hasOwn(c, 'parameters')) {
      if (!Array.isArray(c.parameters)) return cl + ': parameters должен быть массивом';
      if (!validParamValue(c.parameters, 0)) return cl + ': parameters содержит недопустимые значения';
    }
  }
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(list), 'utf8'); } catch (e) { return label + ': list не сериализуется в JSON'; }
  if (size > MAX_COMMANDS_JSON_BYTES) return label + ': список команд слишком большой (' + size + ' байт)';
  return null;
}

function normalizeCommandList(list) {
  const out = list.map(c => ({
    code: c.code,
    indent: hasOwn(c, 'indent') ? c.indent : 0,
    parameters: hasOwn(c, 'parameters') ? JSON.parse(JSON.stringify(c.parameters)) : []
  }));
  // Как в редакторе RPG Maker: список всегда завершается командой 0.
  if (!out.length || out[out.length - 1].code !== 0) out.push({ code: 0, indent: 0, parameters: [] });
  return out;
}

// Применяет поля страницы к объекту page. isNew=true — новая страница
// (допустимы direction/pattern/list, index не нужен).
function applyPageSpec(page, spec, label, isNew) {
  if (!isObj(spec)) return label + ': ожидался объект';
  const allowed = isNew ? PAGE_ADD_KEYS : PAGE_PATCH_KEYS;
  for (const k of Object.keys(spec)) {
    if (!allowed.has(k)) return label + ': неизвестное поле страницы «' + k + '»';
  }
  if (hasOwn(spec, 'trigger')) {
    if (!strictInt(spec.trigger, 0, 4)) return label + ': trigger должен быть целым 0..4';
    page.trigger = spec.trigger;
  }
  if (hasOwn(spec, 'priorityType')) {
    if (!strictInt(spec.priorityType, 0, 2)) return label + ': priorityType должен быть целым 0..2';
    page.priorityType = spec.priorityType;
  }
  if (hasOwn(spec, 'through')) {
    if (typeof spec.through !== 'boolean') return label + ': through должен быть boolean';
    page.through = spec.through;
  }
  if (hasOwn(spec, 'conditions')) {
    const err = validateConditionsSpec(spec.conditions, label);
    if (err) return err;
    applyConditions(page, spec.conditions);
  }
  if (hasOwn(spec, 'graphic')) {
    const err = validateGraphicSpec(spec.graphic, label);
    if (err) return err;
    applyGraphic(page, spec.graphic);
  }
  if (isNew) {
    if (hasOwn(spec, 'direction')) {
      if (!(isInt(spec.direction) && (spec.direction === 2 || spec.direction === 4 || spec.direction === 6 || spec.direction === 8))) {
        return label + ': direction должен быть 2|4|6|8';
      }
      page.direction = spec.direction;
    }
    if (hasOwn(spec, 'pattern')) {
      if (!strictInt(spec.pattern, 0, 2)) return label + ': pattern должен быть целым 0..2';
      page.pattern = spec.pattern;
    }
    if (hasOwn(spec, 'list')) {
      const lerr = validateCommandList(spec.list, label);
      if (lerr) return lerr;
      page.list = normalizeCommandList(spec.list);
    }
  }
  return null;
}

function findEventIndex(events, id) {
  if (!Array.isArray(events)) return -1;
  for (let i = 1; i < events.length; i++) {
    const ev = events[i];
    if (isObj(ev) && Number(ev.id) === id) return i;
  }
  if (isObj(events[id]) && (events[id].id === undefined || Number(events[id].id) === id)) return id;
  return -1;
}

function maxEventId(events) {
  let mx = 0;
  if (!Array.isArray(events)) return 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!isObj(ev)) continue;
    const id = parseMapId(ev.id) || i;
    if (id > mx) mx = id;
    if (i > mx) mx = i;
  }
  return mx;
}

function usedEventIds(events) {
  const set = new Set();
  if (!Array.isArray(events)) return set;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!isObj(ev)) continue;
    const id = parseMapId(ev.id) || i;
    if (id) set.add(id);
  }
  return set;
}

function applyEventPatch(working, id, spec, label) {
  if (!isObj(spec)) return { error: label + ': ожидался объект' };
  for (const k of Object.keys(spec)) {
    if (!EVENT_PATCH_KEYS.has(k)) return { error: label + ': неизвестное поле события «' + k + '»' };
  }
  const events = working.events;
  const idx = findEventIndex(events, id);
  if (idx < 0) return { error: label + ': событие #' + id + ' не найдено', notFound: true };
  const ev = events[idx];
  const w = strictInt(working.width, 1, MAX_DIM) ? working.width : 0;
  const h = strictInt(working.height, 1, MAX_DIM) ? working.height : 0;
  if (hasOwn(spec, 'x')) {
    if (!strictInt(spec.x, 0, w - 1)) return { error: label + ': x должен быть целым 0..' + (w - 1) + ' (в пределах карты)' };
    ev.x = spec.x;
  }
  if (hasOwn(spec, 'y')) {
    if (!strictInt(spec.y, 0, h - 1)) return { error: label + ': y должен быть целым 0..' + (h - 1) + ' (в пределах карты)' };
    ev.y = spec.y;
  }
  if (hasOwn(spec, 'name')) {
    if (typeof spec.name !== 'string') return { error: label + ': name должен быть строкой' };
    if (spec.name.length > MAX_NAME_LEN) return { error: label + ': name длиннее ' + MAX_NAME_LEN };
    ev.name = spec.name;
  }
  if (hasOwn(spec, 'pages')) {
    if (!Array.isArray(spec.pages)) return { error: label + ': pages должен быть массивом' };
    if (spec.pages.length > MAX_PAGES_PER_EVENT) return { error: label + ': слишком много страниц в патче (лимит ' + MAX_PAGES_PER_EVENT + ')' };
    const pages = Array.isArray(ev.pages) ? ev.pages : null;
    if (!pages) return { error: label + ': у события #' + id + ' нет массива pages' };
    const seen = new Set();
    for (let i = 0; i < spec.pages.length; i++) {
      const ps = spec.pages[i];
      const pl = label + '.pages[' + i + ']';
      if (!isObj(ps)) return { error: pl + ': ожидался объект' };
      if (!hasOwn(ps, 'index')) return { error: pl + ': нужен index страницы' };
      if (!strictInt(ps.index, 0, pages.length - 1)) return { error: pl + ': index вне диапазона страниц (0..' + (pages.length - 1) + ')' };
      if (seen.has(ps.index)) return { error: pl + ': страница ' + ps.index + ' указана дважды' };
      seen.add(ps.index);
      if (!isObj(pages[ps.index])) return { error: pl + ': страница ' + ps.index + ' повреждена' };
      const err = applyPageSpec(pages[ps.index], ps, pl, false);
      if (err) return { error: err };
    }
  }
  return { error: null, index: idx };
}

function applyAddEvent(working, spec, label, id) {
  if (!isObj(spec)) return { error: label + ': ожидался объект' };
  for (const k of Object.keys(spec)) {
    if (!EVENT_ADD_KEYS.has(k)) return { error: label + ': неизвестное поле нового события «' + k + '»' };
  }
  const w = strictInt(working.width, 1, MAX_DIM) ? working.width : 0;
  const h = strictInt(working.height, 1, MAX_DIM) ? working.height : 0;
  if (!hasOwn(spec, 'x') || !strictInt(spec.x, 0, w - 1)) return { error: label + ': x обязателен и должен быть целым 0..' + (w - 1) };
  if (!hasOwn(spec, 'y') || !strictInt(spec.y, 0, h - 1)) return { error: label + ': y обязателен и должен быть целым 0..' + (h - 1) };
  let name = '';
  if (hasOwn(spec, 'name')) {
    if (typeof spec.name !== 'string') return { error: label + ': name должен быть строкой' };
    if (spec.name.length > MAX_NAME_LEN) return { error: label + ': name длиннее ' + MAX_NAME_LEN };
    name = spec.name;
  }
  const pages = [];
  if (hasOwn(spec, 'pages')) {
    if (!Array.isArray(spec.pages)) return { error: label + ': pages должен быть массивом' };
    if (spec.pages.length > MAX_PAGES_PER_EVENT) return { error: label + ': слишком много страниц (лимит ' + MAX_PAGES_PER_EVENT + ')' };
    for (let i = 0; i < spec.pages.length; i++) {
      const pg = defaultPage();
      const err = applyPageSpec(pg, spec.pages[i], label + '.pages[' + i + ']', true);
      if (err) return { error: err };
      pages.push(pg);
    }
  }
  if (!pages.length) pages.push(defaultPage());

  const events = working.events;
  const used = usedEventIds(events);
  if (used.has(id)) return { error: label + ': событие #' + id + ' уже существует' };
  while (events.length <= id) events.push(null);
  if (events[id] !== null && events[id] !== undefined) return { error: label + ': ячейка события #' + id + ' занята' };
  const ev = { id: id, name: name, note: '', pages: pages, x: spec.x, y: spec.y };
  events[id] = ev;
  return { error: null, id: id };
}

function applyTileSegments(working, tiles) {
  if (!Array.isArray(tiles)) return { error: 'tiles должен быть массивом сегментов [{start,data}]' };
  if (tiles.length > MAX_TILE_SEGMENTS) return { error: 'tiles: слишком много сегментов (лимит ' + MAX_TILE_SEGMENTS + ')' };
  if (!Array.isArray(working.data)) return { error: 'tiles: у карты нет массива data' };
  const data = working.data;
  let total = 0;
  const segs = [];
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const tl = 'tiles[' + i + ']';
    if (!isObj(t)) return { error: tl + ': ожидался объект' };
    for (const k of Object.keys(t)) {
      if (!TILE_SEG_KEYS.has(k)) return { error: tl + ': неизвестное поле сегмента «' + k + '»' };
    }
    if (!strictInt(t.start, 0, data.length)) return { error: tl + ': start должен быть целым 0..' + data.length };
    if (!Array.isArray(t.data)) return { error: tl + ': data должен быть массивом чисел' };
    total += t.data.length;
    if (total > MAX_TILE_NUMBERS) return { error: tl + ': слишком много чисел тайлов (лимит ' + MAX_TILE_NUMBERS + ')' };
    if (t.start + t.data.length > data.length) {
      return { error: tl + ': выход за карту (start ' + t.start + ' + ' + t.data.length + ' > data.length ' + data.length + ')' };
    }
    for (let j = 0; j < t.data.length; j++) {
      if (!strictInt(t.data[j], 0, MAX_TILE_ID)) return { error: tl + '.data[' + j + ']: id тайла должен быть целым 0..' + MAX_TILE_ID };
    }
    segs.push({ start: t.start, data: t.data });
  }
  for (const s of segs) {
    for (let j = 0; j < s.data.length; j++) data[s.start + j] = s.data[j];
  }
  return { error: null, segments: segs.length, cells: total };
}

// Формат JSON — как у исходного файла: отступы, если они были, иначе
// компактно; завершающий перевод строки сохраняется.
function formatJsonLike(originalText, obj) {
  const src = String(originalText || '');
  let indent = null;
  const m = /\n([ \t]+)[\[{"\d\-tfn]/.exec(src);
  if (m) indent = m[1].slice(0, 10);
  else if (/^[ \t]*[\[{][ \t]*\r?\n/.test(src)) indent = 2;
  let out;
  if (indent !== null) out = JSON.stringify(obj, null, indent);
  else out = JSON.stringify(obj);
  if (/\r?\n$/.test(src) && !/\n$/.test(out)) out += '\n';
  return out;
}

// ------------------------------------------------------------
// Бэкап и атомарная запись.
// ------------------------------------------------------------
function otbakTarget(filePath, ts) {
  const base = filePath + '.otbak';
  if (!fs.existsSync(base)) return base;
  let p = base + '.' + ts;
  let n = 1;
  while (fs.existsSync(p)) { p = base + '.' + ts + '.' + n; n++; }
  return p;
}

// Создать и ПРОВЕРИТЬ резервную копию. Возвращает {ok, path} | {ok:false, error}.
// backupDir задан явно — только туда (без молчаливых фолбэков); иначе
// <gameDir>/.ot-backups/map-<ts>-<relDir>/<file>, при неудаче — <file>.otbak.
function createBackup(rootDir, filePath, rel, originalBuf, opts) {
  const o = isObj(opts) ? opts : {};
  const ts = Date.now();
  const parts = String(rel).split('/');
  const baseName = parts[parts.length - 1];
  const relDir = parts.slice(0, -1).join('/');
  const attempts = [];
  if (o.backupMode === 'otbak') {
    attempts.push(otbakTarget(filePath, ts));
  } else if (typeof o.backupDir === 'string' && o.backupDir.trim()) {
    let bdir = o.backupDir.trim();
    if (!path.isAbsolute(bdir)) bdir = path.resolve(rootDir, bdir);
    bdir = path.resolve(bdir);
    const target = path.resolve(bdir, ...parts);
    if (!insideDir(bdir, target)) return { ok: false, error: 'backupDir: путь бэкапа вне каталога бэкапов' };
    attempts.push(target);
  } else {
    let folder = 'map-' + ts + '-' + (relDir || 'root');
    let target = path.join(rootDir, '.ot-backups', folder, baseName);
    let n = 1;
    while (fs.existsSync(target)) {
      folder = 'map-' + ts + '-' + (relDir || 'root') + '-' + n;
      target = path.join(rootDir, '.ot-backups', folder, baseName);
      n++;
    }
    attempts.push(target);
    attempts.push(otbakTarget(filePath, ts));
  }
  let lastErr = 'нет попыток';
  for (const target of attempts) {
    try {
      if (path.resolve(target) === path.resolve(filePath)) throw new Error('бэкап совпадает с исходным файлом');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, originalBuf);
      const check = fs.readFileSync(target);
      if (!check.equals(originalBuf)) throw new Error('бэкап не совпадает с оригиналом побайтно');
      return { ok: true, path: target };
    } catch (e) {
      lastErr = String(e && e.message || e);
    }
  }
  return { ok: false, error: lastErr };
}

function atomicWrite(filePath, text) {
  const tmp = filePath + '.ot-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.tmp';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, filePath);
    return { ok: true };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* уже нет */ }
    return { ok: false, error: String(e && e.message || e) };
  }
}

// ------------------------------------------------------------
// patchMap
// ------------------------------------------------------------
function patchMap(gameExe, mapId, patch, opts) {
  const id = parseMapId(mapId);
  if (!id) return fail('invalid_input', 'mapId должен быть целым числом 1..9999');
  if (!isObj(patch)) return fail('invalid_input', 'patch должен быть объектом');
  for (const k of Object.keys(patch)) {
    if (!PATCH_KEYS.has(k)) return fail('invalid_input', 'неизвестное поле patch: ' + k);
  }
  const g = resolveGameRoot(gameExe);
  if (g.error) return fail('invalid_input', g.error);
  const rootDir = g.dir;
  const info = detectEngineSafe(rootDir);
  const detected = info.engine || 'other';

  const layout = pickDataLayout(rootDir, detected);
  if (!layout) {
    const rgssData = findRgssDataDir(rootDir);
    if (rgssData || detected === 'rgss') {
      return fail('unsupported', 'RGSS: правка файла карты не поддерживается; доступно только чтение и live-действия (liveActs)', {
        engine: 'rgss', mapId: id, editable: false,
        note: 'RGSS: редактируйте состояние запущенной игры действиями (map.eventMove, map.eventSelfSwitch, map.eventStart и т. п.)'
      });
    }
    return fail('unsupported', 'движок «' + detected + '» не поддерживается редактором карт (только MV/MZ)', { engine: detected, mapId: id, editable: false });
  }
  const engine = layout.engine;
  if (!layout.count) {
    return fail('not_found', 'карта #' + id + ' не найдена: в ' + layout.relDir + ' нет Map*.json', { engine: engine, mapId: id, editable: true });
  }
  const found = findJsonMapFile(layout.dataDir, id);
  if (!found) {
    return fail('not_found', 'карта #' + id + ' не найдена (' + layout.relDir + '/Map' + String(id).padStart(3, '0') + '.json)', { engine: engine, mapId: id, editable: true });
  }
  const rel = layout.relDir + '/' + found.file;
  const meta = { engine: engine, mapId: id, rel: rel, editable: true };
  if (!insideDir(rootDir, found.abs) || !insideDir(layout.dataDir, found.abs) || !safeRealInside(rootDir, found.abs)) {
    return fail('invalid_input', 'путь карты вне каталога игры', meta);
  }
  let st = null;
  try { st = fs.statSync(found.abs); } catch (e) { st = null; }
  if (!st || !st.isFile()) return fail('not_found', 'карта #' + id + ' не найдена (' + rel + ')', meta);
  if (st.size > MAX_MAP_FILE_BYTES) return fail('invalid_input', 'файл карты больше ' + MAX_MAP_FILE_BYTES + ' байт', meta);

  let originalBuf = null;
  let originalText = '';
  let original = null;
  try {
    originalBuf = fs.readFileSync(found.abs);
    originalText = originalBuf.toString('utf8').replace(/^\uFEFF/, '');
    original = JSON.parse(originalText);
  } catch (e) {
    return fail('parse_error', 'карта #' + id + ' повреждена (JSON): ' + String(e && e.message || e), meta);
  }
  if (!isObj(original)) return fail('parse_error', 'карта #' + id + ': ожидался JSON-объект', meta);

  // Рабочая копия: при любой ошибке валидации оригинал не трогаем.
  const working = JSON.parse(originalText);
  const w = working.width;
  const h = working.height;
  if (!strictInt(w, 1, MAX_DIM) || !strictInt(h, 1, MAX_DIM)) {
    return fail('invalid_input', 'карта #' + id + ': width/height должны быть целыми 1..' + MAX_DIM, meta);
  }
  if (!Array.isArray(working.events)) {
    return fail('invalid_input', 'карта #' + id + ': events должен быть массивом', meta);
  }

  const dryRun = !!(opts && opts.dryRun) || patch.dryRun === true;
  const changed = { events: 0, added: [], removed: [], tiles: 0, note: false, displayName: false };
  const touchedEvents = []; // id'ы, изменённых patch.events

  // ---- удаление событий (валидируем до мутаций) ----
  const removeIds = [];
  if (hasOwn(patch, 'removeEvents')) {
    if (!Array.isArray(patch.removeEvents)) return fail('invalid_input', 'removeEvents должен быть массивом id', meta);
    if (patch.removeEvents.length > MAX_REMOVE_EVENTS) return fail('invalid_input', 'removeEvents: слишком много id (лимит ' + MAX_REMOVE_EVENTS + ')', meta);
    const remSeen = new Set();
    for (let i = 0; i < patch.removeEvents.length; i++) {
      const rid = parseMapId(patch.removeEvents[i]);
      if (!rid) return fail('invalid_input', 'removeEvents[' + i + ']: id должен быть целым 1..9999', meta);
      if (remSeen.has(rid)) return fail('invalid_input', 'removeEvents: id ' + rid + ' указан дважды', meta);
      remSeen.add(rid);
      const idx = findEventIndex(working.events, rid);
      if (idx < 0) return fail('not_found', 'removeEvents: событие #' + rid + ' не найдено', meta);
      removeIds.push({ id: rid, idx: idx });
    }
  }
  const removeSet = new Set(removeIds.map(x => x.id));

  // ---- патч существующих событий: проверяем ключи/конфликты ----
  const patchEventsKeys = [];
  if (hasOwn(patch, 'events')) {
    if (!isObj(patch.events)) return fail('invalid_input', 'events должен быть объектом {id: {...}}', meta);
    for (const key of Object.keys(patch.events)) {
      const eid = parseMapId(key);
      if (!eid) return fail('invalid_input', 'events: неверный id события «' + key + '» (нужно целое 1..9999)', meta);
      if (removeSet.has(eid)) return fail('invalid_input', 'событие #' + eid + ' одновременно в events и removeEvents', meta);
      patchEventsKeys.push({ key: key, id: eid, spec: patch.events[key] });
    }
  }

  // ---- новые события: проверяем спеки до мутаций ----
  const addSpecs = [];
  if (hasOwn(patch, 'addEvents')) {
    if (!Array.isArray(patch.addEvents)) return fail('invalid_input', 'addEvents должен быть массивом', meta);
    if (patch.addEvents.length > MAX_ADD_EVENTS) return fail('invalid_input', 'addEvents: слишком много событий (лимит ' + MAX_ADD_EVENTS + ')', meta);
    for (let i = 0; i < patch.addEvents.length; i++) {
      const sp = patch.addEvents[i];
      const label = 'addEvents[' + i + ']';
      if (!isObj(sp)) return fail('invalid_input', label + ': ожидался объект', meta);
      for (const k of Object.keys(sp)) {
        if (!EVENT_ADD_KEYS.has(k)) return fail('invalid_input', label + ': неизвестное поле «' + k + '»', meta);
      }
      let eid = null;
      if (hasOwn(sp, 'id')) {
        eid = parseMapId(sp.id);
        if (!eid) return fail('invalid_input', label + ': id должен быть целым 1..9999', meta);
        if (removeSet.has(eid)) return fail('invalid_input', label + ': id ' + eid + ' в removeEvents', meta);
        if (usedEventIds(working.events).has(eid)) return fail('invalid_input', label + ': событие #' + eid + ' уже существует (addEvents не перезаписывает)', meta);
        if (addSpecs.some(x => x.id === eid)) return fail('invalid_input', label + ': id ' + eid + ' указан в addEvents дважды', meta);
      }
      addSpecs.push({ index: i, id: eid, spec: sp });
    }
  }

  // ---- применение: удаление ----
  for (const r of removeIds) {
    working.events[r.idx] = null;
    changed.removed.push(r.id);
  }

  // ---- применение: патч событий ----
  for (const item of patchEventsKeys) {
    const res = applyEventPatch(working, item.id, item.spec, 'events.' + item.id);
    if (res.error) {
      return fail(res.notFound ? 'not_found' : 'invalid_input', res.error, meta);
    }
    changed.events++;
    touchedEvents.push(item.id);
  }

  // ---- применение: новые события ----
  for (const item of addSpecs) {
    const label = 'addEvents[' + item.index + ']';
    let eid = item.id;
    if (eid === null) {
      eid = maxEventId(working.events) + 1;
      if (eid > 9999) return fail('invalid_input', label + ': нет свободного id (max 9999)', meta);
    }
    const res = applyAddEvent(working, item.spec, label, eid);
    if (res.error) return fail('invalid_input', res.error, meta);
    changed.added.push(res.id);
  }

  // ---- тайлы ----
  if (hasOwn(patch, 'tiles')) {
    const res = applyTileSegments(working, patch.tiles);
    if (res.error) return fail('invalid_input', res.error, meta);
    changed.tiles = res.segments;
    changed.tileCells = res.cells;
  }

  // ---- note / displayName ----
  if (hasOwn(patch, 'note')) {
    if (typeof patch.note !== 'string') return fail('invalid_input', 'note должен быть строкой', meta);
    if (patch.note.length > MAX_NOTE_LEN) return fail('invalid_input', 'note длиннее ' + MAX_NOTE_LEN, meta);
    working.note = patch.note;
    changed.note = true;
  }
  if (hasOwn(patch, 'displayName')) {
    if (typeof patch.displayName !== 'string') return fail('invalid_input', 'displayName должен быть строкой', meta);
    if (patch.displayName.length > MAX_DISPLAY_NAME_LEN) return fail('invalid_input', 'displayName длиннее ' + MAX_DISPLAY_NAME_LEN, meta);
    working.displayName = patch.displayName;
    changed.displayName = true;
  }

  // ---- сериализация и лимит размера ----
  let outText = '';
  try { outText = formatJsonLike(originalText, working); JSON.parse(outText); } catch (e) {
    return fail('invalid_input', 'не удалось сериализовать карту: ' + String(e && e.message || e), meta);
  }
  const outBytes = Buffer.byteLength(outText, 'utf8');
  if (outBytes > MAX_MAP_FILE_BYTES) {
    return fail('invalid_input', 'результат слишком большой: ' + outBytes + ' байт (лимит ' + MAX_MAP_FILE_BYTES + ')', meta);
  }

  const noChanges = changed.events === 0 && !changed.added.length && !changed.removed.length &&
    changed.tiles === 0 && !changed.note && !changed.displayName;
  if (dryRun) {
    const out = {
      ok: true, dryRun: true, engine: engine, mapId: id, rel: rel, editable: true,
      backup: null, changed: changed, bytes: outBytes
    };
    if (noChanges) out.unchanged = true;
    return out;
  }
  if (noChanges) {
    return { ok: true, dryRun: false, unchanged: true, engine: engine, mapId: id, rel: rel, editable: true, backup: null, changed: changed, bytes: outBytes };
  }

  // ---- обязательный бэкап (без него записи нет) ----
  const backup = createBackup(rootDir, found.abs, rel, originalBuf, opts);
  if (!backup.ok) {
    return fail('backup_failed', 'резервная копия не создана, запись отменена: ' + backup.error, Object.assign({ backup: null, changed: changed }, meta));
  }

  // ---- атомарная запись tmp + rename ----
  const wr = atomicWrite(found.abs, outText);
  if (!wr.ok) {
    return fail('write_failed', 'не удалось записать карту (оригинал не изменён): ' + wr.error, Object.assign({ backup: backup.path, changed: changed }, meta));
  }
  // ---- проверка: файл читается как валидный JSON ----
  let checkOk = false;
  try {
    const back = JSON.parse(fs.readFileSync(found.abs, 'utf8').replace(/^\uFEFF/, ''));
    checkOk = isObj(back) && Array.isArray(back.events);
  } catch (e) { checkOk = false; }
  if (!checkOk) {
    // Крайне маловероятно; возвращаем оригинал из памяти.
    try { atomicWrite(found.abs, originalText); } catch (e) { /* бэкап остался */ }
    return fail('write_failed', 'после записи карта не прошла проверку JSON — оригинал восстановлен', Object.assign({ backup: backup.path, changed: changed }, meta));
  }

  const out = {
    ok: true, dryRun: false, engine: engine, mapId: id, rel: rel, editable: true,
    backup: backup.path, changed: changed, bytes: outBytes
  };
  if (insideDir(rootDir, backup.path)) out.backupRel = relFromRoot(rootDir, backup.path);
  return out;
}

// ------------------------------------------------------------
// liveActs — действия для applyActs (server/cheatmv.js) на живой карте.
// Поддерживает: перемещение события/игрока, self-switch, запуск/стирание
// события, применение переключателей/переменных из условий страниц.
// Возвращает массив (Array.isArray === true) с полем .notes (string[]).
// Неизвестные поля/движки → пустой массив + пояснения в .notes.
// ------------------------------------------------------------
function attachNotes(acts, notes) {
  const uniq = [];
  const seen = new Set();
  for (const n of notes) {
    const s = String(n);
    if (seen.has(s)) continue;
    seen.add(s);
    uniq.push(s);
  }
  acts.notes = uniq;
  return acts;
}

function liveActs(engine, patch) {
  const eng = String(engine || '').toLowerCase();
  const acts = [];
  const notes = [];
  const seen = new Set();
  const push = (act, args) => {
    if (!LIVE_ACTS.has(act)) {
      notes.push('liveActs: действие «' + act + '» отсутствует в cheatmv — пропущено');
      return;
    }
    let key = act;
    try { key = act + ':' + JSON.stringify(args || {}); } catch (e) { key = act + ':' + String(Math.random()); }
    if (seen.has(key)) return;
    seen.add(key);
    acts.push({ act: act, args: args || {} });
  };

  if (eng !== 'mv' && eng !== 'mz') {
    notes.push(eng === 'rgss'
      ? 'liveActs: RGSS — live-действия карты этим модулем не поддерживаются (только чтение)'
      : 'liveActs: движок «' + (eng || '?') + '» не поддерживается (ожидается mv или mz)');
    return attachNotes(acts, notes);
  }
  if (!isObj(patch)) {
    notes.push('liveActs: patch должен быть объектом');
    return attachNotes(acts, notes);
  }

  const one = (v) => Array.isArray(v) ? v : [v];
  const condNotes = (label, c) => {
    for (const k of Object.keys(c)) if (!COND_ALL.has(k)) notes.push('liveActs: ' + label + ' — неизвестное поле conditions «' + k + '»');
  };
  let condActs = 0;

  // Условия страницы → глобальные переключатели/переменные/self-switch.
  const applyCond = (eventId, c, label) => {
    if (!isObj(c)) { notes.push('liveActs: ' + label + ': conditions не объект'); return; }
    condNotes(label, c);
    if (c.switch1Valid === true) {
      if (parseMapId(c.switch1Id)) { push('switch.set', { id: parseMapId(c.switch1Id), v: true }); condActs++; }
      else notes.push('liveActs: ' + label + ': switch1Valid без корректного switch1Id');
    }
    if (c.switch2Valid === true) {
      if (parseMapId(c.switch2Id)) { push('switch.set', { id: parseMapId(c.switch2Id), v: true }); condActs++; }
      else notes.push('liveActs: ' + label + ': switch2Valid без корректного switch2Id');
    }
    if (c.variableValid === true) {
      const vid = parseMapId(c.variableId);
      const vv = strictInt(c.variableValue, -MAX_VAR_VALUE, MAX_VAR_VALUE) ? c.variableValue : 0;
      if (vid) { push('var.set', { id: vid, v: vv }); condActs++; }
      else notes.push('liveActs: ' + label + ': variableValid без корректного variableId');
    }
    if (c.selfSwitchValid === true) {
      const ch = typeof c.selfSwitchCh === 'string' ? c.selfSwitchCh.toUpperCase() : 'A';
      if (/^[A-D]$/.test(ch) && parseMapId(eventId)) { push('map.eventSelfSwitch', { id: parseMapId(eventId), ch: ch, v: true }); condActs++; }
      else notes.push('liveActs: ' + label + ': некорректный self-switch');
    }
  };

  const LIVE_EVENT_KEYS = new Set(['x', 'y', 'name', 'pages', 'conditions', 'start', 'page', 'erase', 'erased', 'selfSwitch']);

  if (hasOwn(patch, 'events')) {
    if (!isObj(patch.events)) notes.push('liveActs: events должен быть объектом');
    else {
      for (const key of Object.keys(patch.events)) {
        const id = parseMapId(key);
        if (!id) { notes.push('liveActs: неверный id события «' + key + '»'); continue; }
        const spec = patch.events[key];
        if (!isObj(spec)) { notes.push('liveActs: events.' + key + ' не объект'); continue; }
        for (const k of Object.keys(spec)) {
          if (!LIVE_EVENT_KEYS.has(k)) notes.push('liveActs: поле события #' + id + ' «' + k + '» не поддерживается живыми действиями');
        }
        if (spec.x !== undefined || spec.y !== undefined) {
          if (strictInt(spec.x, 0, MAX_DIM) && strictInt(spec.y, 0, MAX_DIM)) push('map.eventMove', { id: id, x: spec.x, y: spec.y });
          else notes.push('liveActs: map.eventMove для события #' + id + ' требует целые x и y');
        }
        if (spec.name !== undefined) notes.push('liveActs: name события #' + id + ' меняется только в файле карты');
        if (isObj(spec.conditions)) applyCond(id, spec.conditions, 'events.' + key);
        if (Array.isArray(spec.pages)) {
          for (let pi = 0; pi < spec.pages.length; pi++) {
            const pg = spec.pages[pi];
            const pl = 'events.' + key + '.pages[' + pi + ']';
            if (!isObj(pg)) continue;
            if (isObj(pg.conditions)) applyCond(id, pg.conditions, pl);
            if (pg.trigger !== undefined || pg.priorityType !== undefined || pg.through !== undefined || pg.graphic !== undefined) {
              notes.push('liveActs: trigger/priorityType/through/graphic события #' + id + ' меняются только в файле карты, не live-действием');
            }
          }
        }
        if (isObj(spec.selfSwitch)) {
          const ch = typeof spec.selfSwitch.ch === 'string' ? spec.selfSwitch.ch.toUpperCase() : 'A';
          if (/^[A-D]$/.test(ch)) push('map.eventSelfSwitch', { id: id, ch: ch, v: spec.selfSwitch.v === undefined ? true : !!spec.selfSwitch.v });
          else notes.push('liveActs: selfSwitch.ch должен быть A..D');
        }
        if (spec.start !== undefined && spec.start !== false) {
          const args = { id: id };
          if (isObj(spec.start) && strictInt(spec.start.page, 0, 999)) args.page = spec.start.page;
          else if (isInt(spec.start) && spec.start >= 0) args.page = spec.start;
          else if (strictInt(spec.page, 0, 999)) args.page = spec.page;
          push('map.eventStart', args);
        } else if (spec.page !== undefined) {
          if (strictInt(spec.page, 0, 999)) push('map.eventStart', { id: id, page: spec.page });
          else notes.push('liveActs: page должен быть целым >= 0');
        }
        if (hasOwn(spec, 'erase') || hasOwn(spec, 'erased')) {
          const er = hasOwn(spec, 'erased') ? !!spec.erased : (spec.erase === undefined ? true : !!spec.erase);
          push('map.eventErase', { id: id, erased: er });
        }
      }
    }
  }

  if (hasOwn(patch, 'eventStart')) {
    for (const it of one(patch.eventStart)) {
      if (isInt(it) && it >= 1) { push('map.eventStart', { id: it }); continue; }
      if (isObj(it) && parseMapId(it.id)) {
        const args = { id: parseMapId(it.id) };
        if (strictInt(it.page, 0, 999)) args.page = it.page;
        else if (it.page !== undefined) notes.push('liveActs: eventStart.page должен быть целым >= 0');
        push('map.eventStart', args);
        continue;
      }
      notes.push('liveActs: неверный элемент eventStart (нужен id или {id, page})');
    }
  }

  if (hasOwn(patch, 'selfSwitch')) {
    for (const it of one(patch.selfSwitch)) {
      if (!isObj(it) || !parseMapId(it.id)) { notes.push('liveActs: неверный элемент selfSwitch (нужен {id, ch, v})'); continue; }
      const ch = typeof it.ch === 'string' ? it.ch.toUpperCase() : 'A';
      if (!/^[A-D]$/.test(ch)) { notes.push('liveActs: selfSwitch.ch должен быть A..D'); continue; }
      push('map.eventSelfSwitch', { id: parseMapId(it.id), ch: ch, v: it.v === undefined ? true : !!it.v });
    }
  }

  if (hasOwn(patch, 'eventErase') || hasOwn(patch, 'erase')) {
    const src = hasOwn(patch, 'eventErase') ? patch.eventErase : patch.erase;
    for (const it of one(src)) {
      if (isInt(it) && it >= 1) { push('map.eventErase', { id: it, erased: true }); continue; }
      if (isObj(it) && parseMapId(it.id)) {
        push('map.eventErase', { id: parseMapId(it.id), erased: it.erased === undefined ? true : !!it.erased });
        continue;
      }
      notes.push('liveActs: неверный элемент eventErase (нужен id или {id, erased})');
    }
  }

  if (hasOwn(patch, 'player')) {
    const pl = patch.player;
    if (!isObj(pl)) notes.push('liveActs: player должен быть объектом {x, y, mapId?}');
    else {
      const args = {};
      if (pl.mapId !== undefined) {
        if (parseMapId(pl.mapId)) args.mapId = parseMapId(pl.mapId);
        else notes.push('liveActs: player.mapId должен быть целым 1..9999');
      }
      if (strictInt(pl.x, 0, MAX_DIM) && strictInt(pl.y, 0, MAX_DIM)) {
        args.x = pl.x; args.y = pl.y;
        push('map.tp', args);
      } else {
        notes.push('liveActs: player требует целые x и y (>= 0)');
      }
      if (pl.toEvent !== undefined) {
        if (parseMapId(pl.toEvent)) {
          const a = { id: parseMapId(pl.toEvent) };
          if (args.mapId) a.mapId = args.mapId;
          push('map.tpEvent', a);
        } else notes.push('liveActs: player.toEvent должен быть целым 1..9999');
      }
    }
  }
  if (hasOwn(patch, 'tpEvent')) {
    for (const it of one(patch.tpEvent)) {
      const id = isObj(it) ? parseMapId(it.id) : parseMapId(it);
      if (!id) { notes.push('liveActs: неверный tpEvent (нужен id события)'); continue; }
      const a = { id: id };
      if (isObj(it) && parseMapId(it.mapId)) a.mapId = parseMapId(it.mapId);
      push('map.tpEvent', a);
    }
  }

  // removeEvents на живой карте = стирание события (файл не меняется).
  if (hasOwn(patch, 'removeEvents') && Array.isArray(patch.removeEvents)) {
    let n = 0;
    for (const it of patch.removeEvents) {
      const id = parseMapId(it);
      if (!id) continue;
      push('map.eventErase', { id: id, erased: true });
      n++;
    }
    if (n) notes.push('liveActs: removeEvents применён как map.eventErase (живое стирание; файл карты не меняется)');
  }
  if (hasOwn(patch, 'addEvents')) notes.push('liveActs: addEvents нельзя применить к живой карте (только патч файла)');
  if (hasOwn(patch, 'tiles')) notes.push('liveActs: tiles меняются только в файле карты (патч), не live-действием');
  if (hasOwn(patch, 'note')) notes.push('liveActs: note меняется только в файле карты (патч)');
  if (hasOwn(patch, 'displayName')) notes.push('liveActs: displayName меняется только в файле карты (патч)');

  const KNOWN = new Set(['events', 'addEvents', 'removeEvents', 'tiles', 'note', 'displayName', 'dryRun',
    'player', 'eventStart', 'selfSwitch', 'eventErase', 'erase', 'tpEvent']);
  for (const k of Object.keys(patch)) {
    if (!KNOWN.has(k)) notes.push('liveActs: поле patch «' + k + '» не поддерживается живыми действиями');
  }
  if (condActs > 0) {
    notes.push('liveActs: условия страниц применены как switch.set/var.set/map.eventSelfSwitch (действуют на игру целиком)');
  }
  if (!acts.length && !notes.length) notes.push('liveActs: нет применимых действий');
  return attachNotes(acts, notes);
}

module.exports = {
  findMaps: findMaps,
  readMap: readMap,
  patchMap: patchMap,
  liveActs: liveActs,
  eventCommandsSummary: eventCommandsSummary,
  listTextCommands: listTextCommands,
  // Константы/хелперы для тестов и маршрутов.
  parseMapId: parseMapId,
  MAX_MAP_FILE_BYTES: MAX_MAP_FILE_BYTES
};
