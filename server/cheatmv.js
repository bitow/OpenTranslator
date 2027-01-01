'use strict';
// ============================================================
// OpenTranslator — «Читы» (MCenter) для живой игры RPG Maker MV/MZ.
//
// Модуль НЕ трогает сеть/HTTP: он готовит JS-код для существующего
// eval-моста (server/evalmv.js + hooks/mv/ot_hook.js) и хранит
// служебное состояние сервера:
//   snapshotCode()      -> тело функции для new Function: возвращает
//                          JSON-safe снимок игры (единый контракт для
//                          MV/MZ/RGSS, см. docs/CHEATS-PLAN.md);
//   actCode(act, args)  -> тело функции для new Function: выполняет
//                          одно действие панели читов и возвращает
//                          результат (объект/строку, не бросает);
//   inspectCode(kind, args) -> тело функции для new Function: ленивая
//                          инспекция одного объекта игры (0.87);
//   LiveRegistry        -> кто из игр недавно опрашивал очередь (exe->lastSeen);
//   LockStore           -> data/cheats/<sha1(exe)>.locks.json (Lock-статусы).
//
// ВАЖНО про исполнение кода хуком: ot_hook.js делает
//   new Function('$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp', code)
//     .apply(window, vals)
// То есть тело выполняется в ГЛОБАЛЬНОМ scope страницы игры: свободные
// имена ($dataItems, $gameSwitches, $gameActors, SceneManager, ConfigManager…)
// видны как глобалы. Параметры-аргументы НЕ используем (они лишь
// затеняют часть имён) — читаем глобалы через хелпер G('имя') на
// основе непрямого eval. Каждый код самодостаточен: не зависит от
// предыдущих вызовов, кроме состояния window.__ot* (флаги/патчи).
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const varjson = require('./varjson');

// Та же нормализация, что в cheats.js/evalmv.js: exe одной игры = один
// ключ независимо от регистра и формата слэшей.
function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

// sha1(normExe) — как server/cheats.js keyFor (имена файлов кэша/чит-файлов).
function keyFor(exe) {
  return crypto.createHash('sha1').update(normExe(exe)).digest('hex');
}

// ============================================================
// LiveRegistry — реестр живых игр (exe -> lastSeen).
// Хук опрашивает GET /api/game/commands раз в ~1.5 с; маршрут зовёт
// touch(gameExe), а GET /api/cheat/live — list(). Старые записи
// (хук умер / игру закрыли) отсекаются по pruneMs (default 12000).
// ============================================================
class LiveRegistry {
  constructor(opts) {
    const o = opts || {};
    this.pruneMs = (o.pruneMs > 0) ? Number(o.pruneMs) : 12000;
    this.games = new Map(); // normExe -> { exe, lastSeen }
  }

  // Отметить активность игры. nowMs — необязательный (для тестов).
  touch(exe, nowMs) {
    const key = normExe(exe);
    if (!key) return null;
    const t = (typeof nowMs === 'number' && isFinite(nowMs)) ? nowMs : Date.now();
    const orig = String(exe == null ? '' : exe).trim();
    const rec = { exe: orig, lastSeen: t };
    // : не копим мёртвые записи (трогаем произвольные exe в GET /api/game/commands)
    if (this.games.size > 64) {
      try { this.prune(t); } catch (e) { /* noop */ }
      if (this.games.size >= 1000 && !this.games.has(key)) {
        let oldK = null, oldT = Infinity;
        for (const [k, g] of this.games) { if (g.lastSeen < oldT) { oldT = g.lastSeen; oldK = k; } }
        if (oldK != null) this.games.delete(oldK);
      }
    }
    this.games.set(key, rec);
    return rec;
  }

  // Живые записи: [{exe, lastSeen}] свежее pruneMs (по убыванию свежести).
  list(nowMs) {
    const now = (typeof nowMs === 'number' && isFinite(nowMs)) ? nowMs : Date.now();
    const out = [];
    for (const g of this.games.values()) {
      if (now - g.lastSeen <= this.pruneMs) out.push({ exe: g.exe, lastSeen: g.lastSeen });
    }
    out.sort((a, b) => b.lastSeen - a.lastSeen);
    return out;
  }

  // Удалить протухшие записи; возвращает число удалённых.
  prune(nowMs) {
    const now = (typeof nowMs === 'number' && isFinite(nowMs)) ? nowMs : Date.now();
    let removed = 0;
    for (const [key, g] of this.games) {
      if (now - g.lastSeen > this.pruneMs) {
        this.games.delete(key);
        removed++;
      }
    }
    return removed;
  }
}

// ============================================================
// LockStore — сохранённые Lock-статусы панели читов.
// Файл: <dir>/<sha1(normExe(exe))>.locks.json (dir = data/cheats).
// Формат: { switches:{}, variables:{}, items:{}, god:{} }
// Всё чтение/запись устойчивы к отсутствию файла и битому JSON;
// запись атомарная (tmp + rename), как в CheatStore.
// ============================================================
const LOCK_KINDS = ['switches', 'variables', 'items', 'god'];

function emptyLocks() {
  return { switches: {}, variables: {}, items: {}, god: {} };
}

class LockStore {
  constructor(dir) {
    this.dir = dir;
  }

  fileFor(exe) {
    return path.join(this.dir, keyFor(exe) + '.locks.json');
  }

  // Прочитать документ целиком (с дефолтами для всех видов).
  _read(exe) {
    const doc = emptyLocks();
    let raw = null;
    try { raw = fs.readFileSync(this.fileFor(exe), 'utf8'); } catch (e) { return doc; }
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) { return doc; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return doc;
    for (const k of LOCK_KINDS) {
      const v = parsed[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) doc[k] = v;
    }
    return doc;
  }

  _write(exe, doc) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.fileFor(exe);
    const tmp = file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return doc;
  }

  all(exe) {
    return this._read(exe);
  }

  get(exe, kind) {
    const doc = this._read(exe);
    const k = String(kind || '');
    const v = doc[k];
    return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
  }

  save(exe, kind, values) {
    const k = String(kind || '');
    if (LOCK_KINDS.indexOf(k) < 0) throw new Error('неизвестный вид блокировки: ' + k);
    const doc = this._read(exe);
    doc[k] = (values && typeof values === 'object' && !Array.isArray(values)) ? values : {};
    this._write(exe, doc);
    return doc;
  }

  // Снять блокировку вида; файл переписывается без этого вида.
  // true — снято/нечего снимать, false — ошибка записи.
  clear(exe, kind) {
    const k = String(kind || '');
    const file = this.fileFor(exe);
    if (!fs.existsSync(file)) return true;
    const doc = this._read(exe);
    delete doc[k];
    const full = emptyLocks();
    for (const kk of LOCK_KINDS) if (doc[kk]) full[kk] = doc[kk];
    try {
      this._write(exe, full);
      return true;
    } catch (e) {
      return false;
    }
  }
}

// ============================================================
// Генерация JS-кода для eval-очереди (snapshotCode / actCode).
// ============================================================

// JSON-литерал для вставки в генерируемый код (экранируем U+2028/2029 —
// в старых движках они ломают строковые литералы).
function jsLit(v) {
  const s = JSON.stringify(v === undefined ? null : v);
  return String(s)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

// Общий прелюд генерируемого кода:
//   G(name) — доступ к глобалу игры: сначала непрямой eval (как в
//             hooks/mv/ot_hook.js: (0,eval)(...)), затем window[name];
//             отсутствующее имя даёт undefined (без ReferenceError).
//   W       — window (или {} в тестовой песочнице без window).
const PRELUDE = `var G = function (n) {
  try { var v = (0, eval)(n); if (v !== undefined) return v; } catch (e) {}
  try { if (typeof window !== 'undefined' && window) { var w = window[n]; if (w !== undefined) return w; } } catch (e) {}
  return undefined;
};
var W = (typeof window !== 'undefined') ? window : {};
// : булев аргумент (true/1/'1'/'true'/'on'/'yes'); строка "false" — это false.
var OT_B = function (v) {
  if (v === true || v === 1) return true;
  if (v === false || v === 0 || v == null) return false;
  var s = String(v).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'on' || s === 'yes' || s === 'y';
};`;

// Обёртка тела действия: прелюд + аргументы (A) + try/catch, чтобы
// ошибка не всплывала в очередь eval, а возвращалась объектом.
function wrapAct(args, body) {
  const a = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};
  return PRELUDE + '\nvar A = ' + jsLit(a) + ';\n' +
    'try {\n' + body + '\n} catch (e) {\n' +
    '  return { ok: false, error: String(e && e.message || e) };\n' +
    '}\n';
}

// ============================================================
// snapshotCode() — тело функции для new Function: возвращает объект
// снимка по контракту docs/CHEATS-PLAN.md (раздел «Контракт API»).
// Каждый блок в собственном try/catch: одна ошибка не ломает снимок,
// при исключении поле = [] / null. Только примитивы/массивы/объекты
// строк — результат обязан проходить JSON.stringify без циклов.
// ============================================================
function snapshotCode() {
  return `var G = function (n) {
  try { var v = (0, eval)(n); if (v !== undefined) return v; } catch (e) {}
  try { if (typeof window !== 'undefined' && window) { var w = window[n]; if (w !== undefined) return w; } } catch (e) {}
  return undefined;
};
var W = (typeof window !== 'undefined') ? window : {};
var S = function (fn, d) { try { var v = fn(); return v === undefined ? d : v; } catch (e) { return d; } };
var N = function (v, d) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (v === null || v === undefined || v === '') return (d === undefined ? null : d);
  var n = Number(v);
  return isFinite(n) ? n : (d === undefined ? null : d);
};
var T = function (v) { return (v === null || v === undefined) ? '' : String(v); };

var out = {
  engine: 'mv',
  gold: null,
  playtime: null,
  mapId: null,
  mapName: '',
  player: { x: null, y: null },
  mapW: null,
  mapH: null,
  pass: [],
  items: [],
  weapons: [],
  armors: [],
  switches: [],
  variables: [],
  actors: [],
  classes: [],
  commonEvents: [],
  maps: [],
  mapEvents: [],
  flags: {},
  speed: {},
  god: null,
  autosave: null,
  selfSwitches: null
};

// --- включённые self switch ("mapId,eventId,A") --------------
out.selfSwitches = (function () {
  try {
    var ss = G('$gameSelfSwitches');
    var d = ss && ss._data;
    if (!d) return null;
    var keys = [];
    for (var k in d) {
      if (Object.prototype.hasOwnProperty.call(d, k) && d[k]) keys.push(String(k));
    }
    return keys;
  } catch (e) { return null; }
})();

// --- движок ('mv' | 'mz') -----------------------------------
try {
  var U = G('Utils');
  var rn = (U && U.RPGMAKER_NAME) ? String(U.RPGMAKER_NAME).toLowerCase() : 'mv';
  out.engine = (rn === 'mz') ? 'mz' : 'mv';
} catch (e) { out.engine = 'mv'; }

// --- золото / время игры ------------------------------------
out.gold = (function () {
  try {
    var p = G('$gameParty');
    if (!p) return null;
    var v = (typeof p.gold === 'function') ? p.gold() : p._gold;
    return N(v, null);
  } catch (e) { return null; }
})();

out.playtime = (function () {
  try {
    var gs = G('$gameSystem');
    if (!gs) return null;
    var v = (typeof gs.playtime === 'function') ? gs.playtime() : gs._playtime;
    if (typeof v === 'string') return v;
    return N(v, null);
  } catch (e) { return null; }
})();

// --- карта / игрок ------------------------------------------
out.mapId = (function () {
  try {
    var m = G('$gameMap');
    if (!m) return null;
    var v = (typeof m.mapId === 'function') ? m.mapId() : m._mapId;
    return N(v, null);
  } catch (e) { return null; }
})();

out.mapName = (function () {
  try {
    var m = G('$gameMap');
    var id = null;
    try { id = (m && typeof m.mapId === 'function') ? m.mapId() : (m && m._mapId); } catch (e2) { id = null; }
    var infos = G('$dataMapInfos');
    var nm = '';
    if (infos && id != null && infos[id] && infos[id].name) nm = String(infos[id].name);
    if (!nm) {
      try { if (m && typeof m.displayName === 'function') nm = String(m.displayName() || ''); } catch (e3) {}
    }
    return nm;
  } catch (e) { return ''; }
})();

out.player = (function () {
  try {
    var p = G('$gamePlayer');
    if (!p) return { x: null, y: null };
    var x = (typeof p.x === 'number') ? p.x : ((typeof p._x === 'number') ? Math.round(p._x) : null);
    var y = (typeof p.y === 'number') ? p.y : ((typeof p._y === 'number') ? Math.round(p._y) : null);
    return { x: N(x, null), y: N(y, null) };
  } catch (e) { return { x: null, y: null }; }
})();

out.mapW = (function () {
  try {
    var m = G('$gameMap');
    if (!m) return null;
    var v = (typeof m.width === 'function') ? m.width() : m._mapWidth;
    if (v == null) { try { var dm = G('$dataMap'); if (dm && dm.width != null) v = dm.width; } catch (e2) {} }
    return N(v, null);
  } catch (e) { return null; }
})();

out.mapH = (function () {
  try {
    var m = G('$gameMap');
    if (!m) return null;
    var v = (typeof m.height === 'function') ? m.height() : m._mapHeight;
    if (v == null) { try { var dm = G('$dataMap'); if (dm && dm.height != null) v = dm.height; } catch (e2) {} }
    return N(v, null);
  } catch (e) { return null; }
})();

// --- матрица проходимости -----------------------------------
// Массив строк (по строке на y), символ на тайл — hex-маска
// направлений: 1=вниз(d=2), 2=влево(d=4), 4=вправо(d=6), 8=вверх(d=8).
// Размер ограничен 500x500, чтобы снимок не раздувал результат eval.
out.pass = (function () {
  try {
    var m = G('$gameMap');
    if (!m) return [];
    var w = (typeof m.width === 'function') ? m.width() : m._mapWidth;
    var h = (typeof m.height === 'function') ? m.height() : m._mapHeight;
    if (w == null || h == null) {
      try {
        var dm = G('$dataMap') || {};
        if (w == null && dm.width != null) w = dm.width;
        if (h == null && dm.height != null) h = dm.height;
      } catch (e2) {}
    }
    w = N(w, 0) || 0;
    h = N(h, 0) || 0;
    if (w <= 0 || h <= 0) return [];
    var cw = Math.min(w, 500);
    var ch = Math.min(h, 500);
    var passable = function (x, y, d) {
      try { return !!m.isPassable(x, y, d); } catch (e) { return false; }
    };
    var rows = [];
    for (var y = 0; y < ch; y++) {
      var row = '';
      for (var x = 0; x < cw; x++) {
        var mask = 0;
        if (passable(x, y, 2)) mask |= 1;
        if (passable(x, y, 4)) mask |= 2;
        if (passable(x, y, 6)) mask |= 4;
        if (passable(x, y, 8)) mask |= 8;
        row += mask.toString(16);
      }
      rows.push(row);
    }
    return rows;
  } catch (e) { return []; }
})();

// --- предметы / оружие / броня ------------------------------
var collectItems = function (dataName, container) {
  try {
    var data = G(dataName) || [];
    var party = G('$gameParty');
    var arr = [];
    for (var i = 1; i < data.length; i++) {
      var it = data[i];
      if (!it) continue;
      var id = (it.id != null) ? it.id : i;
      var cnt = null;
      try {
        if (party) {
          if (typeof party.numItems === 'function') cnt = party.numItems(it);
          else if (party[container] && party[container][id] != null) cnt = party[container][id];
        }
      } catch (e) { cnt = null; }
      if (cnt == null) {
        try { cnt = (party && party[container]) ? (party[container][id] || 0) : 0; } catch (e2) { cnt = 0; }
      }
      arr.push({
        id: N(id, i),
        name: T(it.name),
        desc: T(it.description),
        count: Math.max(0, N(cnt, 0) || 0)
      });
    }
    return arr;
  } catch (e) { return []; }
};
out.items = collectItems('$dataItems', '_items');
out.weapons = collectItems('$dataWeapons', '_weapons');
out.armors = collectItems('$dataArmors', '_armors');

// --- переключатели ------------------------------------------
out.switches = (function () {
  try {
    var sys = G('$dataSystem') || {};
    var names = sys.switches || G('$dataSwitches') || [];
    var gs = G('$gameSwitches');
    var arr = [];
    for (var i = 1; i < names.length; i++) {
      var v = false;
      try { if (gs && typeof gs.value === 'function') v = !!gs.value(i); } catch (e) { v = false; }
      arr.push({ id: i, name: T(names[i]), v: v });
    }
    return arr;
  } catch (e) { return []; }
})();

// --- переменные ---------------------------------------------
out.variables = (function () {
  try {
    var sys = G('$dataSystem') || {};
    var names = sys.variables || G('$dataVariables') || [];
    var gv = G('$gameVariables');
    var arr = [];
    for (var i = 1; i < names.length; i++) {
      var v = 0;
      try { if (gv && typeof gv.value === 'function') v = gv.value(i); } catch (e) { v = 0; }
      if (v === undefined) v = 0;
      else if (typeof v === 'number' && !isFinite(v)) v = String(v);
      else if (typeof v === 'function' || typeof v === 'symbol') v = null;
      else if (typeof v === 'bigint') v = String(v);
      else if (typeof v === 'object' && v !== null) {
        // 0.90: объекты/массивы переменных попадают в снимок целиком (без
        // потери в "[object Object]"); цикл/не-JSON типы безопасно заменяются.
        try {
          var seenObj = new WeakSet();
          var jsonObj = JSON.stringify(v, function (k, x) {
            if (typeof x === 'function' || typeof x === 'symbol') return undefined;
            if (typeof x === 'bigint') return String(x);
            if (typeof x === 'number' && !isFinite(x)) return String(x);
            if (x && typeof x === 'object') {
              if (seenObj.has(x)) return '[circular]';
              seenObj.add(x);
            }
            return x;
          });
          v = (jsonObj === undefined) ? null : JSON.parse(jsonObj);
        } catch (e2) { v = null; }
      }
      arr.push({ id: i, name: T(names[i]), v: v });
    }
    return arr;
  } catch (e) { return []; }
})();

// --- персонажи ----------------------------------------------
out.actors = (function () {
  try {
    var data = G('$dataActors') || [];
    var mgr = G('$gameActors');
    var party = G('$gameParty');
    var classes = G('$dataClasses') || [];
    var arr = [];
    for (var i = 1; i < data.length; i++) {
      var da = data[i];
      if (!da) continue;
      var actor = null;
      try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(i); } catch (e) { actor = null; }

      var name = T(da.name);
      var nickname = T(da.nickname);
      var desc = T(da.profile);
      if (actor) {
        try {
          if (typeof actor.name === 'function') { var nm = actor.name(); if (nm != null) name = String(nm); }
          else if (actor._name != null) name = String(actor._name);
        } catch (e) {}
        try {
          if (typeof actor.nickname === 'function') { var nk = actor.nickname(); if (nk != null) nickname = String(nk); }
          else if (actor._nickname != null) nickname = String(actor._nickname);
        } catch (e) {}
        try {
          if (typeof actor.profile === 'function') { var pf = actor.profile(); if (pf != null) desc = String(pf); }
          else if (actor._profile != null) desc = String(actor._profile);
        } catch (e) {}
      }

      var classId = (da.classId != null) ? da.classId : ((actor && actor._classId != null) ? actor._classId : null);
      try {
        if (actor && typeof actor.currentClass === 'function') {
          var cc = actor.currentClass();
          if (cc && cc.id != null) classId = cc.id;
        }
      } catch (e) {}
      if (classId == null && actor && actor._classId != null) classId = actor._classId;

      var className = '';
      try { if (classId != null && classes[classId]) className = T(classes[classId].name); } catch (e) {}

      var inParty = false;
      try {
        if (party && party._actors && typeof party._actors.indexOf === 'function') {
          inParty = party._actors.indexOf(i) >= 0;
        }
      } catch (e) { inParty = false; }
      if (!inParty) {
        try {
          if (party && typeof party.members === 'function') {
            var ms = party.members() || [];
            for (var mi = 0; mi < ms.length; mi++) {
              var ma = ms[mi];
              if (ma && typeof ma.actorId === 'function' && ma.actorId() === i) { inParty = true; break; }
            }
          }
        } catch (e) {}
      }

      var level = null, exp = null, hp = null, mhp = null, mp = null, mmp = null, tp = null, mtp = null;
      var params = null, states = null, skills = null;
      if (actor) {
        level = S(function () {
          if (actor._level != null) return actor._level;
          if (typeof actor.level === 'number') return actor.level;
          return null;
        }, null);
        exp = S(function () {
          if (typeof actor.currentExp === 'function') return actor.currentExp();
          if (actor._exp) {
            var cid = (actor._classId != null) ? actor._classId : classId;
            if (cid != null && actor._exp[cid] != null) return actor._exp[cid];
          }
          if (actor.exp != null) return actor.exp;
          return null;
        }, null);
        hp = S(function () { return (actor.hp != null) ? actor.hp : ((actor._hp != null) ? actor._hp : null); }, null);
        mhp = S(function () { return (actor.mhp != null) ? actor.mhp : ((actor._mhp != null) ? actor._mhp : null); }, null);
        mp = S(function () { return (actor.mp != null) ? actor.mp : ((actor._mp != null) ? actor._mp : null); }, null);
        mmp = S(function () { return (actor.mmp != null) ? actor.mmp : ((actor._mmp != null) ? actor._mmp : null); }, null);
        tp = S(function () { return (actor.tp != null) ? actor.tp : ((actor._tp != null) ? actor._tp : null); }, null);
        mtp = S(function () { return (actor.mtp != null) ? actor.mtp : null; }, null);
        // : параметры/состояния/навыки для кнопок Param/State/Skill.
        params = S(function () {
          var ps = [];
          for (var pi = 0; pi < 8; pi++) ps.push(N((typeof actor.param === 'function') ? actor.param(pi) : null, null));
          return ps;
        }, null);
        states = S(function () {
          var ids = (actor._states && actor._states.length != null) ? actor._states : [];
          var ds = G('$dataStates') || [];
          var arr = [];
          for (var si = 0; si < ids.length; si++) {
            var st = ds[ids[si]];
            arr.push({ id: ids[si], name: st ? T(st.name) : String(ids[si]) });
          }
          return arr;
        }, null);
        skills = S(function () {
          var arr = [];
          var sk = (typeof actor.skills === 'function') ? actor.skills() : null;
          if (sk && sk.length != null) {
            for (var ki = 0; ki < sk.length; ki++) {
              var s2 = sk[ki];
              if (s2 && s2.name != null) arr.push(T(s2.name));
              else if (s2 != null) arr.push(String(s2));
            }
          } else if (actor._skills && actor._skills.length != null) {
            var ds2 = G('$dataSkills') || [];
            for (var kj = 0; kj < actor._skills.length; kj++) {
              var s3 = ds2[actor._skills[kj]];
              arr.push(s3 ? T(s3.name) : String(actor._skills[kj]));
            }
          }
          return arr;
        }, null);
      }

      arr.push({
        id: i,
        name: name,
        nickname: nickname,
        desc: desc,
        classId: N(classId, null),
        className: className,
        level: N(level, null),
        exp: N(exp, null),
        hp: N(hp, null),
        mhp: N(mhp, null),
        mp: N(mp, null),
        mmp: N(mmp, null),
        tp: N(tp, null),
        mtp: N(mtp, null),
        params: params,
        states: states,
        skills: skills,
        inParty: !!inParty
      });
    }
    return arr;
  } catch (e) { return []; }
})();

// --- классы -------------------------------------------------
out.classes = (function () {
  try {
    var data = G('$dataClasses') || [];
    var arr = [];
    for (var i = 1; i < data.length; i++) {
      var c = data[i];
      if (!c) continue;
      arr.push({ id: (c.id != null ? c.id : i), name: T(c.name) });
    }
    return arr;
  } catch (e) { return []; }
})();

// --- общие события ------------------------------------------
out.commonEvents = (function () {
  try {
    var data = G('$dataCommonEvents') || [];
    var arr = [];
    for (var i = 1; i < data.length; i++) {
      var ev = data[i];
      if (!ev) continue;
      var list = ev.list || [];
      var len = 0;
      try { len = Array.isArray(list) ? list.length : (typeof list.length === 'number' ? list.length : 0); } catch (e) { len = 0; }
      arr.push({ id: (ev.id != null ? ev.id : i), name: T(ev.name), len: len });
    }
    return arr;
  } catch (e) { return []; }
})();

// --- карты --------------------------------------------------
out.maps = (function () {
  try {
    var data = G('$dataMapInfos') || [];
    var arr = [];
    for (var i = 1; i < data.length; i++) {
      var mi = data[i];
      if (!mi) continue;
      var nm = T(mi.name);
      if (!nm) continue;
      arr.push({ id: i, name: nm });
    }
    return arr;
  } catch (e) { return []; }
})();

// --- события текущей карты ----------------------------------
// Живые события из $gameMap._events; если их нет — $dataMap.events.
out.mapEvents = (function () {
  try {
    var m = G('$gameMap');
    var evs = [];
    var list = (m && m._events) || [];
    if (list && list.length) {
      for (var i = 0; i < list.length; i++) {
        var ev = list[i];
        if (!ev) continue;
        var id = null, nm = '', ex = null, ey = null;
        try {
          if (typeof ev.eventId === 'function') id = ev.eventId();
          else if (ev._eventId != null) id = ev._eventId;
          else if (ev.id != null) id = ev.id;
          else id = i;
        } catch (e) { id = i; }
        try {
          var ed = (typeof ev.event === 'function') ? ev.event() : ev.event;
          if (ed && ed.name != null) nm = String(ed.name);
        } catch (e) {}
        try {
          ex = (ev._x != null) ? Math.round(ev._x) : ((typeof ev.x === 'number') ? ev.x : null);
        } catch (e) {}
        try {
          ey = (ev._y != null) ? Math.round(ev._y) : ((typeof ev.y === 'number') ? ev.y : null);
        } catch (e) {}
        evs.push({ id: (id != null ? id : i), name: nm, x: N(ex, null), y: N(ey, null) });
      }
    }
    if (!evs.length) {
      var dm = G('$dataMap');
      var devs = (dm && dm.events) || [];
      for (var j = 1; j < devs.length; j++) {
        var d = devs[j];
        if (!d) continue;
        evs.push({
          id: (d.id != null ? d.id : j),
          name: T(d.name),
          x: N(d.x, null),
          y: N(d.y, null)
        });
      }
    }
    return evs;
  } catch (e) { return []; }
})();

// --- флажки MCenter -----------------------------------------
out.flags = (function () {
  var f = {
    noclip: false, alwaysDash: false,
    encounter: true, menu: true, save: true, formation: true,
    followers: false, unlockEquip: true, unlockChoice: true,
    clickToMove: false, mouseTeleport: false
  };
  try {
    var p = G('$gamePlayer');
    if (p) {
      if (typeof p.isThrough === 'function') f.noclip = !!p.isThrough();
      else if (typeof p._through === 'boolean') f.noclip = p._through;
    }
  } catch (e) {}
  try {
    var cm = G('ConfigManager');
    if (cm) f.alwaysDash = !!cm.alwaysDash;
  } catch (e) {}
  try {
    var sys = G('$gameSystem');
    if (sys) {
      f.encounter = !(sys._encounterDisabled || false);
      f.menu = !(sys._menuDisabled || false);
      f.save = !(sys._saveDisabled || false);
      f.formation = !(sys._formationDisabled || false);
      f.unlockEquip = !(sys._equipDisabled || false);
      f.unlockChoice = !(sys._choiceDisabled || false);
    }
  } catch (e) {}
  try { f.followers = !!(W.__otEnable && W.__otEnable.followers); } catch (e) {}
  try { f.clickToMove = !!W.__otClickMove; } catch (e) {}
  try { f.mouseTeleport = !!W.__otMouseTp; } catch (e) {}
  return f;
})();

// --- скорость / множители -----------------------------------
out.speed = (function () {
  var s = { mult: 1, moveSpeedAdd: 0, expMult: 1, fontSize: 0, alwaysSpeedUp: false };
  try { var m = Number(W.__otSpeedMult); s.mult = (isFinite(m) && m > 0) ? m : 1; } catch (e) {}
  try { var a = Number(W.__otMoveSpeedAdd); s.moveSpeedAdd = isFinite(a) ? a : 0; } catch (e) {}
  try { var e = Number(W.__otExpMult); s.expMult = (isFinite(e) && e >= 0) ? e : 1; } catch (e) {}
  try { var f = Number(W.__otFontSizeDelta); s.fontSize = isFinite(f) ? f : 0; } catch (e) {}
  try { s.alwaysSpeedUp = !!W.__otAlwaysSpeedUp; } catch (e) {}
  return s;
})();

// : активные GodMode и AutoSave (чтобы UI восстанавливал состояние после
// перезагрузки страницы, а не показывал «выключено» при живых таймерах).
out.god = (function () {
  try {
    var g = W.__otGod;
    if (!g || typeof g !== 'object') return null;
    var o = {};
    for (var k in g) {
      if (Object.prototype.hasOwnProperty.call(g, k) && g[k] && typeof g[k] === 'object') {
        o[k] = { on: !!g[k].on, value: N(g[k].value, 0), max: !!g[k].max };
      }
    }
    return o;
  } catch (e) { return null; }
})();
out.autosave = (function () {
  try {
    var a = W.__otAutoSave;
    if (!a || typeof a !== 'object') return null;
    return { enable: !!a.enable, min: N(a.min, 5) };
  } catch (e) { return null; }
})();

// --- сканер значений (Data Lock): залоченные записи -----------
out.scanLocks = (function () {
  var r = [];
  try {
    var L = W.__otLocks;
    if (L && L.scan && L.scan.length) {
      for (var i = 0; i < L.scan.length; i++) {
        var it = L.scan[i];
        if (it) r.push({ k: String(it.k), id: Number(it.id) || 0, v: it.v });
      }
    }
  } catch (e) {}
  return r;
})();

return out`;;
}

// ============================================================
// inspectCode(kind, args) — тело функции для new Function: ленивая
// инспекция одного объекта игры (0.87, инспектор). Тот же приём
// доступа к глобалам G('имя') через непрямой eval, что в snapshotCode.
//   kind 'actor'   args {id}     — карточка персонажа (Game_Actor):
//                                  характеристики, параметры с
//                                  base/plus/buffRate, навыки (usable),
//                                  состояния (turns), экипировка,
//                                  изучаемые навыки класса (learnable);
//   kind 'mapLive' args {mapId}  — живые события карты (Game_Map):
//                                  координаты/направление/страница/
//                                  стирание/self-switch A..D.
// Неизвестный kind -> null. Ошибки не бросаются наружу (ловятся внутри).
// ============================================================
const INSPECT_HELPERS = `var S = function (fn, d) { try { var v = fn(); return v === undefined ? d : v; } catch (e) { return d; } };
var N = function (v, d) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (v === null || v === undefined || v === '') return (d === undefined ? null : d);
  var n = Number(v);
  return isFinite(n) ? n : (d === undefined ? null : d);
};
var T = function (v) { return (v === null || v === undefined) ? '' : String(v); };
`;

function inspectCode(kind, args) {
  const name = String(kind == null ? '' : kind);
  const a = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};

  switch (name) {
    // --- персонаж: полная карточка живого Game_Actor ------------
    case 'actor':
      return wrapAct(a, INSPECT_HELPERS + `
var aid = Math.floor(Number(A.id) || 0);
if (aid <= 0) return { ok: false, error: 'actor not found' };
var mgr = G('$gameActors');
var actor = null;
try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(aid); } catch (e) { actor = null; }
if (!actor) return { ok: false, error: 'actor not found' };
var dataActors = G('$dataActors') || [];
var da = dataActors[aid] || null;
var dataClasses = G('$dataClasses') || [];
var dataSkills = G('$dataSkills') || [];
var dataStates = G('$dataStates') || [];
var vName = T(S(function () {
  if (typeof actor.name === 'function') return actor.name();
  if (actor._name != null) return actor._name;
  return da ? da.name : '';
}, da ? da.name : ''));
var vNick = T(S(function () {
  if (typeof actor.nickname === 'function') return actor.nickname();
  if (actor._nickname != null) return actor._nickname;
  return da ? da.nickname : '';
}, da ? da.nickname : ''));
var vProfile = T(S(function () {
  if (typeof actor.profile === 'function') return actor.profile();
  if (actor._profile != null) return actor._profile;
  return da ? da.profile : '';
}, da ? da.profile : ''));
var classId = null;
try {
  if (typeof actor.currentClass === 'function') {
    var cc = actor.currentClass();
    if (cc && cc.id != null) classId = cc.id;
  }
} catch (e) {}
if (classId == null && actor._classId != null) classId = actor._classId;
if (classId == null && da && da.classId != null) classId = da.classId;
classId = N(classId, null);
var className = '';
try { if (classId != null && dataClasses[classId]) className = T(dataClasses[classId].name); } catch (e) {}
var level = S(function () {
  if (actor._level != null) return actor._level;
  if (typeof actor.level === 'number') return actor.level;
  return null;
}, null);
var exp = S(function () {
  if (typeof actor.currentExp === 'function') return actor.currentExp();
  if (actor._exp) {
    var cid = (actor._classId != null) ? actor._classId : classId;
    if (cid != null && actor._exp[cid] != null) return actor._exp[cid];
  }
  if (actor.exp != null) return actor.exp;
  return null;
}, null);
var nextExp = S(function () {
  if (typeof actor.nextLevelExp === 'function') return actor.nextLevelExp();
  return null;
}, null);
var hp = S(function () { return (actor.hp != null) ? actor.hp : ((actor._hp != null) ? actor._hp : null); }, null);
var mhp = S(function () { return (actor.mhp != null) ? actor.mhp : ((actor._mhp != null) ? actor._mhp : null); }, null);
var mp = S(function () { return (actor.mp != null) ? actor.mp : ((actor._mp != null) ? actor._mp : null); }, null);
var mmp = S(function () { return (actor.mmp != null) ? actor.mmp : ((actor._mmp != null) ? actor._mmp : null); }, null);
var tp = S(function () { return (actor.tp != null) ? actor.tp : ((actor._tp != null) ? actor._tp : null); }, null);
var mtp = S(function () { return (actor.mtp != null) ? actor.mtp : null; }, null);
var inParty = false;
try {
  var party = G('$gameParty');
  if (party && party._actors && typeof party._actors.indexOf === 'function') {
    inParty = party._actors.indexOf(aid) >= 0;
  }
  if (!inParty && party && typeof party.members === 'function') {
    var ms = party.members() || [];
    for (var mi = 0; mi < ms.length; mi++) {
      var ma = ms[mi];
      if (ma && typeof ma.actorId === 'function' && ma.actorId() === aid) { inParty = true; break; }
    }
  }
} catch (e) { inParty = false; }
var params = [];
for (var pi = 0; pi < 8; pi++) {
  var po = { i: pi };
  if (typeof actor.param === 'function') po.value = N(S(function () { return actor.param(pi); }, null), null);
  if (typeof actor.paramBase === 'function') po.base = N(S(function () { return actor.paramBase(pi); }, null), null);
  if (typeof actor.paramPlus === 'function') po.plus = N(S(function () { return actor.paramPlus(pi); }, null), null);
  if (typeof actor.paramBuffRate === 'function') po.buffRate = N(S(function () { return actor.paramBuffRate(pi); }, null), null);
  params.push(po);
}
var skillsOut = [];
var pushSkill = function (sid, src) {
  var sd = null;
  try { if (sid != null && dataSkills[sid]) sd = dataSkills[sid]; } catch (e) {}
  var s2 = src || sd || {};
  var so = {
    id: N(sid != null ? sid : s2.id, null),
    name: T(s2.name != null ? s2.name : (sd ? sd.name : '')),
    mpCost: N(s2.mpCost, null),
    tpCost: N(s2.tpCost, null),
    stypeId: N(s2.stypeId, null)
  };
  if (typeof actor.canUse === 'function') {
    so.usable = !!S(function () { return actor.canUse(sd || s2); }, false);
  }
  skillsOut.push(so);
};
var skillList = S(function () { return (typeof actor.skills === 'function') ? actor.skills() : null; }, null);
if (skillList && typeof skillList.length === 'number') {
  for (var si = 0; si < skillList.length; si++) {
    var raw = skillList[si];
    if (raw && typeof raw === 'object') pushSkill(raw.id != null ? raw.id : null, raw);
    else pushSkill(raw, null);
  }
} else if (actor._skills && typeof actor._skills.length === 'number') {
  for (var sj = 0; sj < actor._skills.length; sj++) pushSkill(actor._skills[sj], null);
}
var statesOut = [];
var stIds = (actor._states && typeof actor._states.length === 'number') ? actor._states : [];
for (var ti = 0; ti < stIds.length; ti++) {
  var stId = stIds[ti];
  var stData = null;
  try { if (stId != null && dataStates[stId]) stData = dataStates[stId]; } catch (e) {}
  var turns = null;
  try { if (actor._stateTurns && actor._stateTurns[stId] != null) turns = N(actor._stateTurns[stId], null); } catch (e) {}
  statesOut.push({ id: N(stId, null), name: stData ? T(stData.name) : '', turns: turns });
}
var slotTypes = null;
try { if (typeof actor.equipSlots === 'function') slotTypes = actor.equipSlots(); } catch (e) { slotTypes = null; }
var dmgr = null;
try { dmgr = G('DataManager'); } catch (e) { dmgr = null; }
var dwList = G('$dataWeapons') || [];
var daList = G('$dataArmors') || [];
var kindOfItem = function (it, idx) {
  if (!it) return '';
  if (dmgr && (typeof dmgr.isWeapon === 'function' || typeof dmgr.isArmor === 'function')) {
    var w = false, arm = false;
    try { if (typeof dmgr.isWeapon === 'function') w = !!dmgr.isWeapon(it); } catch (e) {}
    try { if (typeof dmgr.isArmor === 'function') arm = !!dmgr.isArmor(it); } catch (e) {}
    return w ? 'weapon' : (arm ? 'armor' : '');
  }
  try {
    if (it.id != null) {
      if (dwList[it.id] === it) return 'weapon';
      if (daList[it.id] === it) return 'armor';
    }
  } catch (e) {}
  if (slotTypes && slotTypes[idx] === 1) return 'weapon';
  if (slotTypes && typeof slotTypes[idx] === 'number' && slotTypes[idx] > 1) return 'armor';
  if (it.etypeId === 1) return 'weapon';
  if (typeof it.etypeId === 'number' && it.etypeId > 1) return 'armor';
  return '';
};
var equipsOut = [];
var eqList = S(function () { return (typeof actor.equips === 'function') ? actor.equips() : null; }, null);
if (eqList && typeof eqList.length === 'number') {
  for (var ei = 0; ei < eqList.length; ei++) {
    var eitem = eqList[ei];
    equipsOut.push({
      slot: ei,
      kind: kindOfItem(eitem, ei),
      equipId: (eitem && eitem.id != null) ? N(eitem.id, 0) : 0,
      name: eitem ? T(eitem.name) : ''
    });
  }
}
var learnable = [];
try {
  var cls = (classId != null && dataClasses[classId]) ? dataClasses[classId] : null;
  var lr = (cls && cls.learnings && typeof cls.learnings.length === 'number') ? cls.learnings : [];
  for (var li = 0; li < lr.length; li++) {
    var l = lr[li] || {};
    var lsid = Math.floor(Number(l.skillId) || 0);
    if (lsid <= 0) continue;
    var learned = false;
    try {
      if (typeof actor.isLearnedSkill === 'function') learned = !!actor.isLearnedSkill(lsid);
      else if (typeof actor.hasSkill === 'function') learned = !!actor.hasSkill(lsid);
      else if (actor._skills && typeof actor._skills.indexOf === 'function') learned = actor._skills.indexOf(lsid) >= 0;
    } catch (e2) { learned = false; }
    learnable.push({ skillId: lsid, level: N(l.level, null), learned: learned });
  }
} catch (e) {}
return {
  ok: true,
  id: aid,
  name: vName,
  nickname: vNick,
  profile: vProfile,
  classId: classId,
  className: className,
  level: N(level, null),
  exp: N(exp, null),
  nextExp: N(nextExp, null),
  hp: N(hp, null),
  mhp: N(mhp, null),
  mp: N(mp, null),
  mmp: N(mmp, null),
  tp: N(tp, null),
  mtp: N(mtp, null),
  inParty: !!inParty,
  params: params,
  skills: skillsOut,
  states: statesOut,
  equips: equipsOut,
  learnable: learnable
};`);

    // --- карта: живые события (координаты/страница/self-switch) ---
    case 'mapLive':
      return wrapAct(a, INSPECT_HELPERS + `
var want = N(A.mapId, null);
var gm = G('$gameMap');
var cur = null;
try { cur = gm ? ((typeof gm.mapId === 'function') ? gm.mapId() : gm._mapId) : null; } catch (e) { cur = null; }
cur = N(cur, null);
if (want === null || cur === null || Number(want) !== Number(cur)) {
  return { ok: true, mapId: want, currentMapId: cur, isCurrent: false, events: [] };
}
var ssVal = function (mid, eid, ch) {
  var key = [mid, eid, ch];
  try {
    var gss = G('$gameSelfSwitches');
    if (!gss) return false;
    if (typeof gss.value === 'function') {
      try { return !!gss.value(key); } catch (e1) {}
    }
    var d = gss._data;
    if (d) {
      var k = key.join(',');
      if (Object.prototype.hasOwnProperty.call(d, k)) return !!d[k];
      try { if (d[key] !== undefined) return !!d[key]; } catch (e2) {}
    }
  } catch (e) {}
  return false;
};
var eventsOut = [];
var list = (gm && gm._events) || [];
if (list && typeof list.length === 'number') {
  for (var i = 0; i < list.length; i++) {
    var ev = list[i];
    if (!ev) continue;
    var eid = null;
    try {
      if (typeof ev.eventId === 'function') eid = ev.eventId();
      else if (ev._eventId != null) eid = ev._eventId;
      else if (ev.id != null) eid = ev.id;
      else eid = i;
    } catch (e) { eid = i; }
    eid = N(eid, i);
    if (eid === null) eid = i;
    var ex = S(function () {
      if (typeof ev._x === 'number') return Math.round(ev._x);
      if (typeof ev.x === 'number') return Math.round(ev.x);
      return null;
    }, null);
    var ey = S(function () {
      if (typeof ev._y === 'number') return Math.round(ev._y);
      if (typeof ev.y === 'number') return Math.round(ev.y);
      return null;
    }, null);
    var dir = S(function () {
      if (typeof ev.direction === 'function') return ev.direction();
      return ev._direction;
    }, null);
    var pageIndex = S(function () { return ev._pageIndex; }, null);
    var erased = false;
    try { erased = !!ev._erased; } catch (e) { erased = false; }
    eventsOut.push({
      id: eid,
      x: N(ex, null),
      y: N(ey, null),
      direction: N(dir, null),
      pageIndex: N(pageIndex, null),
      erased: erased,
      selfSwitches: {
        A: ssVal(cur, eid, 'A'),
        B: ssVal(cur, eid, 'B'),
        C: ssVal(cur, eid, 'C'),
        D: ssVal(cur, eid, 'D')
      }
    });
  }
}
return { ok: true, mapId: want, currentMapId: cur, isCurrent: true, events: eventsOut };`);

    default:
      return null;
  }
}

// ============================================================
// actCode(act, args) — тело функции для new Function: одно действие.
// Все ветки возвращают результат (объект/строку), ошибки не бросают
// наружу (ловятся внутри). Неизвестный act — исключение (ошибка
// программиста/роута, а не игры).
// ============================================================

// Карта which -> имя глобала (doc.get / doc.apply).
const DOC_TARGETS = {
  system: '$gameSystem',
  screen: '$gameScreen',
  party: '$gameParty',
  player: '$gamePlayer',
  map: '$gameMap',
  temp: '$gameTemp',
  message: '$gameMessage',
  variables: '$gameVariables',
  switches: '$gameSwitches'
};

// Общий кусок для lock.apply: применение всех блокировок и god.
const LOCK_APPLIER = `var applyGodTo = function (g) {
  if (!g || typeof g !== 'object') return 0;
  var p = G('$gameParty');
  if (!p || typeof p.members !== 'function') return 0;
  var ms = p.members() || [];
  var n = 0;
  for (var i = 0; i < ms.length; i++) {
    var a = ms[i];
    if (!a) continue;
    try {
      if (g.hp && g.hp.on && typeof a.setHp === 'function') a.setHp(g.hp.max ? a.mhp : (Number(g.hp.value) || 0));
      if (g.mp && g.mp.on && typeof a.setMp === 'function') a.setMp(g.mp.max ? a.mmp : (Number(g.mp.value) || 0));
      if (g.tp && g.tp.on && typeof a.setTp === 'function') a.setTp(g.tp.max ? (a.mtp != null ? a.mtp : 100) : (Number(g.tp.value) || 0));
      n++;
    } catch (e) {}
  }
  return n;
};
var applyLocksNow = function () {
  try {
    var L = W.__otLocks || {};
    var gs = G('$gameSwitches'), gv = G('$gameVariables'), p = G('$gameParty');
    if (L.switches && gs && typeof gs.setValue === 'function') {
      for (var k in L.switches) {
        if (!Object.prototype.hasOwnProperty.call(L.switches, k)) continue;
        try { gs.setValue(Number(k), !!L.switches[k]); } catch (e) {}
      }
    }
    if (L.variables && gv && typeof gv.setValue === 'function') {
      for (var k2 in L.variables) {
        if (!Object.prototype.hasOwnProperty.call(L.variables, k2)) continue;
        try { gv.setValue(Number(k2), L.variables[k2]); } catch (e) {}
      }
    }
    if (L.items && p) {
      var nested = !!(L.items.item || L.items.weapon || L.items.armor);
      if (nested) {
        var kmap = { item: '_items', weapon: '_weapons', armor: '_armors' };
        for (var kk in kmap) {
          var src = L.items[kk];
          if (!src || typeof src !== 'object') continue;
          var field = kmap[kk];
          if (!p[field] || typeof p[field] !== 'object') p[field] = {};
          for (var id in src) {
            if (!Object.prototype.hasOwnProperty.call(src, id)) continue;
            var n = Math.floor(Number(src[id]) || 0);
            if (n < 0) n = 0;
            if (n <= 0) delete p[field][id]; else p[field][id] = n;
          }
        }
      } else {
        if (!p._items || typeof p._items !== 'object') p._items = {};
        for (var id2 in L.items) {
          if (!Object.prototype.hasOwnProperty.call(L.items, id2)) continue;
          var n2 = Math.floor(Number(L.items[id2]) || 0);
          if (n2 < 0) n2 = 0;
          if (n2 <= 0) delete p._items[id2]; else p._items[id2] = n2;
        }
      }
    }
    if (L.scan && L.scan.length) {
      var gs3 = G('$gameSwitches'), gv3 = G('$gameVariables'), p3 = G('$gameParty'), pl3 = G('$gamePlayer'), ga3 = G('$gameActors');
      for (var si = 0; si < L.scan.length; si++) {
        var it = L.scan[si];
        if (!it || !it.k) continue;
        var vv = it.v;
        var iid = Number(it.id) || 0;
        try {
          if (it.k === 'var' && gv3 && typeof gv3.setValue === 'function') gv3.setValue(iid, vv);
          else if (it.k === 'sw' && gs3 && typeof gs3.setValue === 'function') gs3.setValue(iid, !!vv);
          else if (it.k === 'gold' && p3) p3._gold = Number(vv) || 0;
          else if (it.k === 'item' && p3) { if (!p3._items) p3._items = {}; if ((Number(vv) || 0) <= 0) delete p3._items[iid]; else p3._items[iid] = Math.floor(Number(vv)); }
          else if (it.k === 'weapon' && p3) { if (!p3._weapons) p3._weapons = {}; if ((Number(vv) || 0) <= 0) delete p3._weapons[iid]; else p3._weapons[iid] = Math.floor(Number(vv)); }
          else if (it.k === 'armor' && p3) { if (!p3._armors) p3._armors = {}; if ((Number(vv) || 0) <= 0) delete p3._armors[iid]; else p3._armors[iid] = Math.floor(Number(vv)); }
          else if (it.k.indexOf('actor_') === 0 && ga3 && typeof ga3.actor === 'function') {
            var ac = ga3.actor(iid);
            if (ac) {
              if (it.k === 'actor_hp' && typeof ac.setHp === 'function') ac.setHp(Number(vv) || 0);
              else if (it.k === 'actor_mp' && typeof ac.setMp === 'function') ac.setMp(Number(vv) || 0);
              else if (it.k === 'actor_tp' && typeof ac.setTp === 'function') ac.setTp(Number(vv) || 0);
              else if (it.k === 'actor_level' && typeof ac.changeLevel === 'function') ac.changeLevel(Math.max(1, Math.floor(Number(vv) || 1)), false);
              else if (it.k === 'actor_exp' && typeof ac.changeExp === 'function') ac.changeExp(Math.max(0, Math.floor(Number(vv) || 0)), false);
            }
          }
          else if (it.k === 'px' && pl3 && typeof pl3.locate === 'function') pl3.locate(Math.floor(Number(vv) || 0), pl3.y);
          else if (it.k === 'py' && pl3 && typeof pl3.locate === 'function') pl3.locate(pl3.x, Math.floor(Number(vv) || 0));
        } catch (e) {}
      }
    }
    if (L.god && typeof L.god === 'object') applyGodTo(L.god);
    if (W.__otGod && typeof W.__otGod === 'object') applyGodTo(W.__otGod);
  } catch (e) {}
};
applyLocksNow();
if (typeof setInterval === 'function' && typeof clearInterval === 'function' && !W.__otLockTimer) {
  W.__otLockTimer = setInterval(applyLocksNow, 300);
}`;

function actCode(act, args) {
  const name = String(act == null ? '' : act);
  const a = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};

  switch (name) {
    // --- переключатели / переменные -------------------------
    case 'selfswitch.restore': {
      const keys = (Array.isArray(a.keys) ? a.keys : []).map(String).filter(k => /^\d+,\d+,[A-D]$/.test(k));
      return `
var G = function (n) {
  try { var v = (0, eval)(n); if (v !== undefined) return v; } catch (e) {}
  try { if (typeof window !== 'undefined' && window) return window[n]; } catch (e) {}
  return undefined;
};
var ss = G('$gameSelfSwitches');
if (!ss || typeof ss.setValue !== 'function') return { ok: false, error: '$gameSelfSwitches недоступен' };
var want = ${JSON.stringify(keys)};
var on = {};
for (var i = 0; i < want.length; i++) on[want[i]] = true;
var set = function (k, v) { var p = k.split(','); ss.setValue([Number(p[0]), Number(p[1]), p[2]], v); };
var off = 0;
var cur = Object.keys(ss._data || {});
for (var j = 0; j < cur.length; j++) {
  if (ss._data[cur[j]] && !on[cur[j]]) { set(cur[j], false); off++; }
}
for (var n = 0; n < want.length; n++) set(want[n], true);
return { ok: true, on: want.length, off: off };`;
    }

    case 'switch.set':
      return wrapAct(a, `
var gs = G('$gameSwitches');
if (!gs || typeof gs.setValue !== 'function') return { ok: false, error: '$gameSwitches недоступен' };
var id = Math.floor(Number(A.id) || 0);
// 0.87-фикс: OT_B — строка 'false'/'0' это false (раньше !!A.v включал переключатель)
var v = OT_B(A.v);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
gs.setValue(id, v);
return { ok: true, id: id, v: v };`);

    case 'var.set':
      return wrapAct(a, `
var gv = G('$gameVariables');
if (!gv || typeof gv.setValue !== 'function') return { ok: false, error: '$gameVariables недоступен' };
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var v = (A.v === undefined) ? 0 : A.v;
gv.setValue(id, v);
return { ok: true, id: id, v: v };`);

    // 0.90: JSON-переменная { id, v } — v валидированная JSON-строка (объект/
    // массив/примитив). Валидация (parse/лимиты/прототипы) — на сервере здесь,
    // в игру уходит только безопасный JSON-литерал (jsLit экранирует всё,
    // включая U+2028/2029) — инъекция через v невозможна.
    case 'var.json': {
      const idNum = Math.floor(Number(a.id) || 0);
      const idOk = Number.isFinite(idNum) && idNum > 0;
      const vText = a.v;
      const vres = (typeof vText === 'string')
        ? varjson.validateJsonText(vText)
        : { ok: false, errors: [{ path: '$', message: 'v должно быть строкой JSON' }] };
      let errText = '';
      if (!idOk) errText = 'неверный id: ' + String(a.id);
      else if (!vres.ok) {
        const first = (vres.errors && vres.errors[0]) || { path: '$', message: 'некорректный JSON' };
        errText = 'JSON: ' + first.path + ': ' + first.message;
      }
      if (errText) {
        // Ошибка валидации — код-заглушка, возвращающая { ok:false, error }
        // как остальные act (actCode не бросает, игра/очередь не ломаются).
        return wrapAct({}, `return { ok: false, error: ${jsLit(errText)} };`);
      }
      const idLit = jsLit(idNum);
      const jsonLit = jsLit(vres.normalized);
      return wrapAct({ id: idNum }, `
var gv = G('$gameVariables');
if (!gv || typeof gv.setValue !== 'function') return { ok: false, error: '$gameVariables недоступен' };
var id = ${idLit};
var parsed = JSON.parse(${jsonLit});
gv.setValue(id, parsed);
return { ok: true, id: id, v: parsed, valueType: ${jsLit(vres.valueType)} };`);
    }

    // --- предметы / оружие / броня --------------------------
    case 'item.set':
      return wrapAct(a, `
var kind = (A.kind === 'weapon' || A.kind === 'armor') ? A.kind : 'item';
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var n = Math.floor(Number(A.n) || 0);
if (n < 0) n = 0;
var party = G('$gameParty');
if (!party) return { ok: false, error: '$gameParty недоступен' };
var field = kind === 'weapon' ? '_weapons' : (kind === 'armor' ? '_armors' : '_items');
if (!party[field] || typeof party[field] !== 'object') party[field] = {};
if (n <= 0) delete party[field][id];
else party[field][id] = n;
return { ok: true, kind: kind, id: id, n: n };`);

    case 'item.gain':
      return wrapAct(a, `
var kind = (A.kind === 'weapon' || A.kind === 'armor') ? A.kind : 'item';
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var n = Math.floor(Number(A.n) || 0);
var dataName = kind === 'weapon' ? '$dataWeapons' : (kind === 'armor' ? '$dataArmors' : '$dataItems');
var data = G(dataName) || [];
var item = data[id];
if (!item) return { ok: false, error: 'нет записи ' + kind + ' #' + id };
var party = G('$gameParty');
if (!party) return { ok: false, error: '$gameParty недоступен' };
if (typeof party.gainItem === 'function') {
  party.gainItem(item, n);
  return { ok: true, kind: kind, id: id, n: n };
}
var field = kind === 'weapon' ? '_weapons' : (kind === 'armor' ? '_armors' : '_items');
if (!party[field] || typeof party[field] !== 'object') party[field] = {};
var cur = Number(party[field][id]) || 0;
var nn = Math.max(0, cur + n);
if (nn <= 0) delete party[field][id];
else party[field][id] = nn;
return { ok: true, kind: kind, id: id, n: n, fallback: true };`);

    // --- персонажи ------------------------------------------
    case 'actor.set':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
var field = String(A.field == null ? '' : A.field);
var v = A.v;
var dataActors = G('$dataActors') || [];
var mgr = G('$gameActors');
var actor = null;
try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(id); } catch (e) { actor = null; }
if (!actor) return { ok: false, error: 'актёр #' + id + ' не найден' };
var out = { ok: true, id: id, field: field, v: v };
if (field === 'name') {
  try { if (typeof actor.setName === 'function') actor.setName(String(v)); } catch (e) {}
  try { actor._name = String(v); } catch (e) {}
  try { if (dataActors[id]) dataActors[id].name = String(v); } catch (e) {}
} else if (field === 'nickname') {
  try { if (typeof actor.setNickname === 'function') actor.setNickname(String(v)); } catch (e) {}
  try { actor._nickname = String(v); } catch (e) {}
  try { if (dataActors[id]) dataActors[id].nickname = String(v); } catch (e) {}
} else if (field === 'desc' || field === 'profile') {
  v = String(v == null ? '' : v);
  out.v = v;
  try { if (dataActors[id]) dataActors[id].profile = v; } catch (e) {}
  try { if (typeof actor.setProfile === 'function') actor.setProfile(v); } catch (e) {}
  try { actor._profile = v; } catch (e) {}
} else if (field === 'classId') {
  var cid = Math.max(1, Math.floor(Number(v) || 1));
  out.v = cid;
  var okC = false;
  try { if (typeof actor.changeClass === 'function') { actor.changeClass(cid, true); okC = true; } } catch (e) { okC = false; }
  if (!okC) { try { actor._classId = cid; } catch (e) {} }
} else if (field === 'level') {
  var lv = Math.max(1, Math.floor(Number(v) || 1));
  out.v = lv;
  var okL = false;
  try { if (typeof actor.changeLevel === 'function') { actor.changeLevel(lv, false); okL = true; } } catch (e) { okL = false; }
  if (!okL) { try { actor._level = lv; } catch (e) {} }
} else if (field === 'exp') {
  var ex = Math.max(0, Number(v) || 0);
  out.v = ex;
  var okE = false;
  try { if (typeof actor.changeExp === 'function') { actor.changeExp(ex, false); okE = true; } } catch (e) { okE = false; }
  if (!okE) {
    try {
      if (!actor._exp) actor._exp = {};
      var cid2 = (actor._classId != null) ? actor._classId : (dataActors[id] ? dataActors[id].classId : 1);
      actor._exp[cid2] = ex;
    } catch (e) {}
  }
} else if (field === 'hp' || field === 'mp' || field === 'tp') {
  if (v == null || v === '' || typeof v === 'boolean' || !isFinite(Number(v))) return { ok: false, error: 'нужно число для ' + field };
  var val = Math.floor(Number(v));
  if (!isFinite(val) || val < 0) val = 0;
  out.v = val;
  var setter = field === 'hp' ? 'setHp' : (field === 'mp' ? 'setMp' : 'setTp');
  var okS = false;
  try { if (typeof actor[setter] === 'function') { actor[setter](val); okS = true; } } catch (e) { okS = false; }
  if (!okS) { try { actor[field === 'hp' ? '_hp' : (field === 'mp' ? '_mp' : '_tp')] = val; } catch (e) {} }
} else {
  return { ok: false, error: 'неизвестное поле актёра: ' + field };
}
return out;`);

    case 'actor.party':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
var inTeam = OT_B(A.inTeam);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var party = G('$gameParty');
if (!party) return { ok: false, error: '$gameParty недоступен' };
var hasList = false, cur = false;
try {
  hasList = !!(party._actors && typeof party._actors.indexOf === 'function');
  if (hasList) cur = party._actors.indexOf(id) >= 0;
} catch (e) { hasList = false; }
if (inTeam) {
  if (hasList && cur) { /* уже в партии */ }
  else if (typeof party.addActor === 'function') party.addActor(id);
  else {
    if (!party._actors) party._actors = [];
    if (party._actors.indexOf(id) < 0) party._actors.push(id);
  }
} else {
  if (hasList && !cur) { /* уже вне партии */ }
  else if (typeof party.removeActor === 'function') party.removeActor(id);
  else if (party._actors && typeof party._actors.indexOf === 'function') {
    var ix = party._actors.indexOf(id);
    if (ix >= 0) party._actors.splice(ix, 1);
  }
}
return { ok: true, id: id, inTeam: inTeam };`);

    // --- навыки / состояния / экипировка (0.87, инспектор) ---
    case 'skill.learn':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var skillId = Math.floor(Number(A.skillId) || 0);
if (skillId <= 0) return { ok: false, error: 'неверный skillId: ' + A.skillId };
var mgr = G('$gameActors');
var actor = null;
try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(id); } catch (e) { actor = null; }
if (!actor) return { ok: false, error: 'актёр #' + id + ' не найден' };
var ds = G('$dataSkills') || [];
if (!ds[skillId]) return { ok: false, error: 'нет навыка #' + skillId };
if (typeof actor.learnSkill === 'function') actor.learnSkill(skillId);
else {
  if (!actor._skills) actor._skills = [];
  if (actor._skills.indexOf(skillId) < 0) actor._skills.push(skillId);
}
var learned = false;
try {
  if (typeof actor.isLearnedSkill === 'function') learned = !!actor.isLearnedSkill(skillId);
  else if (actor._skills && typeof actor._skills.indexOf === 'function') learned = actor._skills.indexOf(skillId) >= 0;
} catch (e) { learned = false; }
var list = [];
try {
  if (typeof actor.skills === 'function') {
    var sk = actor.skills() || [];
    for (var i = 0; i < sk.length; i++) {
      var s = sk[i];
      if (s && s.id != null) list.push(Number(s.id));
      else if (typeof s === 'number') list.push(s);
    }
  } else if (actor._skills && typeof actor._skills.length === 'number') {
    for (var j = 0; j < actor._skills.length; j++) list.push(Number(actor._skills[j]));
  }
} catch (e) {}
return { ok: true, skillId: skillId, learned: learned, skills: list };`);

    case 'skill.forget':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var skillId = Math.floor(Number(A.skillId) || 0);
if (skillId <= 0) return { ok: false, error: 'неверный skillId: ' + A.skillId };
var mgr = G('$gameActors');
var actor = null;
try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(id); } catch (e) { actor = null; }
if (!actor) return { ok: false, error: 'актёр #' + id + ' не найден' };
var ds = G('$dataSkills') || [];
if (!ds[skillId]) return { ok: false, error: 'нет навыка #' + skillId };
if (typeof actor.forgetSkill === 'function') actor.forgetSkill(skillId);
else if (actor._skills && typeof actor._skills.filter === 'function') {
  actor._skills = actor._skills.filter(function (x) { return Number(x) !== skillId; });
}
var learned = false;
try {
  if (typeof actor.isLearnedSkill === 'function') learned = !!actor.isLearnedSkill(skillId);
  else if (actor._skills && typeof actor._skills.indexOf === 'function') learned = actor._skills.indexOf(skillId) >= 0;
} catch (e) { learned = false; }
var list = [];
try {
  if (typeof actor.skills === 'function') {
    var sk = actor.skills() || [];
    for (var i = 0; i < sk.length; i++) {
      var s = sk[i];
      if (s && s.id != null) list.push(Number(s.id));
      else if (typeof s === 'number') list.push(s);
    }
  } else if (actor._skills && typeof actor._skills.length === 'number') {
    for (var j = 0; j < actor._skills.length; j++) list.push(Number(actor._skills[j]));
  }
} catch (e) {}
return { ok: true, skillId: skillId, learned: learned, skills: list };`);

    case 'state.add':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var stateId = Math.floor(Number(A.stateId) || 0);
if (stateId <= 0) return { ok: false, error: 'неверный stateId: ' + A.stateId };
var turns = null;
if (A.turns !== undefined && A.turns !== null && A.turns !== '') {
  var tn = Number(A.turns);
  if (!isFinite(tn) || Math.floor(tn) !== tn || tn < 0) return { ok: false, error: 'turns: нужно целое ≥ 0' };
  turns = tn;
}
var mgr = G('$gameActors');
var actor = null;
try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(id); } catch (e) { actor = null; }
if (!actor) return { ok: false, error: 'актёр #' + id + ' не найден' };
var ds = G('$dataStates') || [];
if (!ds[stateId]) return { ok: false, error: 'нет состояния #' + stateId };
if (typeof actor.addState === 'function') actor.addState(stateId);
else {
  if (!actor._states) actor._states = [];
  if (actor._states.indexOf(stateId) < 0) actor._states.push(stateId);
}
if (turns != null && turns > 0) {
  try { if (actor._stateTurns && typeof actor._stateTurns === 'object') actor._stateTurns[stateId] = turns; } catch (e) {}
}
var active = false;
try { active = !!(actor._states && actor._states.indexOf(stateId) >= 0); } catch (e) { active = false; }
return { ok: true, stateId: stateId, active: active };`);

    case 'state.remove':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var stateId = Math.floor(Number(A.stateId) || 0);
if (stateId <= 0) return { ok: false, error: 'неверный stateId: ' + A.stateId };
var mgr = G('$gameActors');
var actor = null;
try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(id); } catch (e) { actor = null; }
if (!actor) return { ok: false, error: 'актёр #' + id + ' не найден' };
var ds = G('$dataStates') || [];
if (!ds[stateId]) return { ok: false, error: 'нет состояния #' + stateId };
if (typeof actor.removeState === 'function') actor.removeState(stateId);
else if (actor._states && typeof actor._states.indexOf === 'function') {
  var ix = actor._states.indexOf(stateId);
  if (ix >= 0) actor._states.splice(ix, 1);
  try { if (actor._stateTurns) delete actor._stateTurns[stateId]; } catch (e) {}
}
var active = false;
try { active = !!(actor._states && actor._states.indexOf(stateId) >= 0); } catch (e) { active = false; }
return { ok: true, stateId: stateId, active: active };`);

    case 'equip.set':
      return wrapAct(a, `
${INSPECT_HELPERS}
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
if (A.slot === undefined || A.slot === null || A.slot === '' || typeof A.slot === 'boolean') return { ok: false, error: 'неверный слот: ' + A.slot };
var slot = Number(A.slot);
if (!isFinite(slot) || Math.floor(slot) !== slot || slot < 0) return { ok: false, error: 'неверный слот: ' + A.slot };
if (A.equipId === undefined || A.equipId === null || A.equipId === '' || typeof A.equipId === 'boolean') return { ok: false, error: 'неверный equipId: ' + A.equipId };
var equipId = Number(A.equipId);
if (!isFinite(equipId) || Math.floor(equipId) !== equipId || equipId < 0) return { ok: false, error: 'неверный equipId: ' + A.equipId };
var kind = String(A.kind == null ? '' : A.kind).toLowerCase();
if (kind !== '' && kind !== 'weapon' && kind !== 'armor') return { ok: false, error: 'kind должен быть weapon, armor или пустым' };
var mgr = G('$gameActors');
var actor = null;
try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(id); } catch (e) { actor = null; }
if (!actor) return { ok: false, error: 'актёр #' + id + ' не найден' };
if (typeof actor.equips !== 'function' || typeof actor.changeEquip !== 'function') return { ok: false, error: 'смена экипировки недоступна (changeEquip)' };
var eqBefore = [];
try { eqBefore = actor.equips() || []; } catch (e) { eqBefore = []; }
if (slot >= eqBefore.length) return { ok: false, error: 'слот #' + slot + ' вне диапазона' };
var dw = G('$dataWeapons') || [];
var darm = G('$dataArmors') || [];
var slotTypes = null;
try { if (typeof actor.equipSlots === 'function') slotTypes = actor.equipSlots(); } catch (e) { slotTypes = null; }
var item = null;
if (equipId > 0) {
  if (!kind) {
    var st = (slotTypes && slotTypes[slot] != null) ? Number(slotTypes[slot]) : 0;
    if (st === 1 && dw[equipId]) kind = 'weapon';
    else if (st >= 2 && darm[equipId]) kind = 'armor';
    else if (dw[equipId]) kind = 'weapon';
    else if (darm[equipId]) kind = 'armor';
  }
  if (kind === 'weapon') item = dw[equipId] || null;
  else if (kind === 'armor') item = darm[equipId] || null;
  if (!item) return { ok: false, error: 'нет записи ' + (kind || 'equip') + ' #' + equipId };
}
if (item && typeof actor.canEquip === 'function') {
  var can = false;
  try { can = !!actor.canEquip(item); } catch (e) { can = false; }
  if (!can) return { ok: false, error: 'актёр #' + id + ' не может экипировать ' + (item.name != null ? String(item.name) : ('#' + equipId)) };
}
try { actor.changeEquip(slot, item); } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
var after = [];
try { after = actor.equips() || []; } catch (e) { after = []; }
var curItem = (slot < after.length) ? after[slot] : undefined;
var applied = false;
if (equipId === 0) applied = (curItem === null || curItem === undefined);
else applied = !!(curItem && (curItem === item || (curItem.id != null && Number(curItem.id) === equipId)));
if (!applied) return { ok: false, error: 'changeEquip не применён (слот #' + slot + ')' };
var dm = null;
try { dm = G('DataManager'); } catch (e) { dm = null; }
var kindOfItem = function (it, idx) {
  if (!it) return '';
  if (dm && (typeof dm.isWeapon === 'function' || typeof dm.isArmor === 'function')) {
    var w = false, arm = false;
    try { if (typeof dm.isWeapon === 'function') w = !!dm.isWeapon(it); } catch (e) {}
    try { if (typeof dm.isArmor === 'function') arm = !!dm.isArmor(it); } catch (e) {}
    return w ? 'weapon' : (arm ? 'armor' : '');
  }
  if (it.id != null) {
    if (dw[it.id] === it) return 'weapon';
    if (darm[it.id] === it) return 'armor';
  }
  if (slotTypes && slotTypes[idx] === 1) return 'weapon';
  if (slotTypes && typeof slotTypes[idx] === 'number' && slotTypes[idx] > 1) return 'armor';
  if (it.etypeId === 1) return 'weapon';
  if (typeof it.etypeId === 'number' && it.etypeId > 1) return 'armor';
  return '';
};
var eqOut = [];
for (var ei = 0; ei < after.length; ei++) {
  var eitem = after[ei];
  eqOut.push({
    slot: ei,
    kind: kindOfItem(eitem, ei),
    equipId: (eitem && eitem.id != null) ? Number(eitem.id) : 0,
    name: eitem ? T(eitem.name) : ''
  });
}
return { ok: true, slot: slot, equipId: equipId, name: item ? T(item.name) : '', equips: eqOut };`);

    case 'actor.recover':
      return wrapAct(a, `
${INSPECT_HELPERS}
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var mgr = G('$gameActors');
var actor = null;
try { if (mgr && typeof mgr.actor === 'function') actor = mgr.actor(id); } catch (e) { actor = null; }
if (!actor) return { ok: false, error: 'актёр #' + id + ' не найден' };
if (typeof actor.recoverAll === 'function') actor.recoverAll();
else {
  var did = false;
  try { if (typeof actor.setHp === 'function') { actor.setHp(actor.mhp); did = true; } } catch (e) {}
  try { if (typeof actor.setMp === 'function') { actor.setMp(actor.mmp); did = true; } } catch (e) {}
  try { if (typeof actor.clearStates === 'function') { actor.clearStates(); did = true; } } catch (e) {}
  if (!did) return { ok: false, error: 'recoverAll недоступен' };
}
var hp = S(function () { return (actor.hp != null) ? actor.hp : ((actor._hp != null) ? actor._hp : null); }, null);
var mp = S(function () { return (actor.mp != null) ? actor.mp : ((actor._mp != null) ? actor._mp : null); }, null);
var states = [];
try {
  var st = actor._states || [];
  for (var i = 0; i < st.length; i++) states.push(Number(st[i]));
} catch (e) {}
return { ok: true, hp: N(hp, null), mp: N(mp, null), states: states };`);

    // --- золото ---------------------------------------------
    case 'gold.set':
      return wrapAct(a, `
var party = G('$gameParty');
if (!party) return { ok: false, error: '$gameParty недоступен' };
var v = Math.floor(Number(A.v));
if (!isFinite(v) || v < 0) v = 0;
party._gold = v;
return { ok: true, v: v };`);

    case 'gold.gain':
      return wrapAct(a, `
var party = G('$gameParty');
if (!party) return { ok: false, error: '$gameParty недоступен' };
var n = Math.floor(Number(A.n));
if (!isFinite(n)) n = 0;
if (typeof party.gainGold === 'function') party.gainGold(n);
else party._gold = Math.max(0, (Number(party._gold) || 0) + n);
var g = null;
try { g = (typeof party.gold === 'function') ? party.gold() : party._gold; } catch (e) { g = party._gold; }
return { ok: true, gold: (typeof g === 'number' && isFinite(g)) ? g : null };`);

    // --- карта / телепорт -----------------------------------
    case 'map.tp':
      return wrapAct(a, `
var player = G('$gamePlayer');
var map = G('$gameMap');
if (!player || typeof player.reserveTransfer !== 'function') return { ok: false, error: 'reserveTransfer недоступен' };
var x = Math.floor(Number(A.x));
var y = Math.floor(Number(A.y));
if (!isFinite(x)) x = 0;
if (!isFinite(y)) y = 0;
try {
  var dm = G('$dataMap') || {};
  var w = (map && typeof map.width === 'function') ? map.width() : (map && map._mapWidth);
  var h = (map && typeof map.height === 'function') ? map.height() : (map && map._mapHeight);
  if (w == null && dm.width != null) w = dm.width;
  if (h == null && dm.height != null) h = dm.height;
  if (w > 0) x = Math.max(0, Math.min(w - 1, x));
  if (h > 0) y = Math.max(0, Math.min(h - 1, y));
} catch (e) {}
var mapId = 0;
try { mapId = (map && typeof map.mapId === 'function') ? map.mapId() : 0; } catch (e) { mapId = 0; }
// : выбор карты из списка (A.mapId) — телепорт на выбранную карту.
if (A.mapId != null && isFinite(Number(A.mapId)) && Number(A.mapId) > 0) mapId = Math.floor(Number(A.mapId));
player.reserveTransfer(mapId, x, y, 0, 0);
return 'ok';`);

    case 'map.tpEvent':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id события: ' + A.id };
var map = G('$gameMap');
var player = G('$gamePlayer');
if (!player || typeof player.reserveTransfer !== 'function') return { ok: false, error: 'reserveTransfer недоступен' };
var x = null, y = null, mapId = null;
try {
  var ev = (map && typeof map.event === 'function') ? map.event(id) : null;
  if (ev) {
    x = (ev._x != null) ? Math.round(ev._x) : ((typeof ev.x === 'number') ? ev.x : null);
    y = (ev._y != null) ? Math.round(ev._y) : ((typeof ev.y === 'number') ? ev.y : null);
    if (map && typeof map.mapId === 'function') mapId = map.mapId();
  }
} catch (e) {}
if (x == null || y == null) {
  try {
    var dm = G('$dataMap') || {};
    var dev = (dm.events && dm.events[id]) ? dm.events[id] : null;
    if (dev) {
      x = dev.x;
      y = dev.y;
      mapId = (map && typeof map.mapId === 'function') ? map.mapId() : (dm.mapId != null ? dm.mapId : 0);
    }
  } catch (e) {}
}
if (x == null || y == null) return { ok: false, error: 'событие #' + id + ' не найдено' };
if (mapId == null) {
  try { mapId = (map && typeof map.mapId === 'function') ? map.mapId() : 0; } catch (e) { mapId = 0; }
}
// : выбор карты из списка (A.mapId) имеет приоритет.
if (A.mapId != null && isFinite(Number(A.mapId)) && Number(A.mapId) > 0) mapId = Math.floor(Number(A.mapId));
player.reserveTransfer(mapId, Math.round(Number(x) || 0), Math.round(Number(y) || 0), 0, 0);
return 'ok';`);

    case 'map.toggleAllSelfSwitch':
      return wrapAct(a, `
var chans = ['A', 'B', 'C', 'D'];
var dm = G('$dataMap') || {};
var ss = G('$gameSelfSwitches');
var map = G('$gameMap');
if (!ss || typeof ss.setValue !== 'function' || typeof ss.value !== 'function') return { ok: false, error: '$gameSelfSwitches недоступен' };
var mapId = 0;
try { mapId = (map && typeof map.mapId === 'function') ? map.mapId() : (dm.mapId != null ? dm.mapId : 0); } catch (e) { mapId = 0; }
var events = dm.events || [];
var toggled = 0;
for (var i = 1; i < events.length; i++) {
  if (!events[i]) continue;
  for (var c = 0; c < chans.length; c++) {
    var key = [mapId, i, chans[c]];
    try {
      var cur = !!ss.value(key);
      ss.setValue(key, !cur);
      toggled++;
    } catch (e) {}
  }
}
return { ok: true, toggled: toggled };`);

    case 'map.toggleAllConditions':
      return wrapAct(a, `
var chans = ['A'];
var dm = G('$dataMap') || {};
var ss = G('$gameSelfSwitches');
var map = G('$gameMap');
if (!ss || typeof ss.setValue !== 'function' || typeof ss.value !== 'function') return { ok: false, error: '$gameSelfSwitches недоступен' };
var mapId = 0;
try { mapId = (map && typeof map.mapId === 'function') ? map.mapId() : (dm.mapId != null ? dm.mapId : 0); } catch (e) { mapId = 0; }
var events = dm.events || [];
var toggled = 0;
for (var i = 1; i < events.length; i++) {
  if (!events[i]) continue;
  for (var c = 0; c < chans.length; c++) {
    var key = [mapId, i, chans[c]];
    try {
      var cur = !!ss.value(key);
      ss.setValue(key, !cur);
      toggled++;
    } catch (e) {}
  }
}
return { ok: true, toggled: toggled };`);

    // --- общие события --------------------------------------
    // --- событие карты: страницы, условия, команды (действия) ---
    case 'map.event':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id события: ' + A.id };
var dm = G('$dataMap') || {};
var evs = dm.events || {};
var ev = (evs[id] !== undefined) ? evs[id] : null;
if (!ev) {
  try {
    var ge = G('$gameMap') && typeof G('$gameMap').event === 'function' ? G('$gameMap').event(id) : null;
    if (ge && typeof ge.event === 'function') ev = ge.event();
  } catch (e) {}
}
if (!ev) return { ok: false, error: 'событие #' + id + ' не найдено на этой карте' };
var mapId = 0;
try { mapId = G('$gameMap').mapId(); } catch (e) {}
var pages = [];
var plist = Array.isArray(ev.pages) ? ev.pages : [];
for (var pi = 0; pi < plist.length; pi++) {
  var pg = plist[pi] || {};
  var list = [];
  var llist = Array.isArray(pg.list) ? pg.list : [];
  for (var li = 0; li < llist.length; li++) {
    var c = llist[li] || {};
    var pr = (c.parameters && typeof c.parameters.length === 'number') ? Array.prototype.slice.call(c.parameters) : [];
    list.push({ c: c.code, i: c.indent, p: pr });
  }
  var ss = {};
  try {
    var gss = G('$gameSelfSwitches');
    var chs = ['A', 'B', 'C', 'D'];
    for (var chi = 0; chi < 4; chi++) {
      try { ss[chs[chi]] = !!gss.value([mapId, id, chs[chi]]); } catch (e2) { ss[chs[chi]] = false; }
    }
  } catch (e) {}
  pages.push({ trigger: pg.trigger, cond: pg.conditions || {}, list: list, selfSwitches: ss, image: (pg.image && pg.image.characterName) || '', moveType: pg.moveType });
}
var pageIndex = null, erased = false, rx = null, ry = null;
try {
  var ge0 = (G('$gameMap') && typeof G('$gameMap').event === 'function') ? G('$gameMap').event(id) : null;
  if (ge0) {
    if (typeof ge0._pageIndex === 'number') pageIndex = ge0._pageIndex;
    erased = !!ge0._erased;
    if (typeof ge0._x === 'number') { rx = Math.round(ge0._x); ry = Math.round(ge0._y); }
  }
} catch (e) {}
return { ok: true, id: id, name: ev.name || '', x: (rx != null ? rx : ev.x), y: (ry != null ? ry : ev.y), pageIndex: pageIndex, erased: erased, note: ev.note || '', pages: pages, mapId: mapId };`);

    // --- взаимодействие с событием карты ---
    case 'map.eventStart':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id события: ' + A.id };
var gm = G('$gameMap');
var ev = (gm && typeof gm.event === 'function') ? gm.event(id) : null;
if (!ev) return { ok: false, error: 'событие #' + id + ' не найдено на этой карте' };
var list = null;
// 0.89 QA: A.page (0-based) — запустить конкретную страницу события, даже если
// её условия не выполнены (у клетки могут быть разные страницы/ивенты).
var pageIdx = -1;
if (A.page !== undefined && A.page !== null && A.page !== '' && isFinite(Number(A.page)) && Number(A.page) >= 0) pageIdx = Math.floor(Number(A.page));
if (pageIdx >= 0) {
  // ВАЖНО: Game_Event.page() в MV/MZ аргумент НЕ принимает (возвращает
  // текущую активную страницу) — берём страницу напрямую из ev.event().pages.
  var pgd = null;
  try {
    var edata = (typeof ev.event === 'function') ? ev.event() : ev.event;
    if (edata && edata.pages && edata.pages[pageIdx]) pgd = edata.pages[pageIdx];
  } catch (e) {}
  if (!pgd) return { ok: false, error: 'у события #' + id + ' нет страницы ' + (pageIdx + 1) };
  list = Array.isArray(pgd.list) ? pgd.list : [];
  if (!list.length) return { ok: false, error: 'у страницы ' + (pageIdx + 1) + ' события #' + id + ' нет команд' };
} else {
  try { if (typeof ev.list === 'function') list = ev.list(); } catch (e) {}
  if (!list || !list.length) return { ok: false, error: 'у активной страницы события нет команд' };
}
var interp = gm._interpreter || null;
if (!interp || typeof interp.setup !== 'function') return { ok: false, error: 'интерпретатор карты недоступен' };
try { if (typeof interp.clear === 'function') interp.clear(); } catch (e) {}
interp.setup(list, id);
return { ok: true, started: true, cmds: list.length, page: pageIdx };`);

    case 'map.eventSelfSwitch':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
var ch = String(A.ch == null ? '' : A.ch).toUpperCase();
if (ch !== 'A' && ch !== 'B' && ch !== 'C' && ch !== 'D') return { ok: false, error: 'канал self-switch: A..D' };
var gm = G('$gameMap');
var gss = G('$gameSelfSwitches');
if (!gss || typeof gss.setValue !== 'function') return { ok: false, error: '$gameSelfSwitches недоступен' };
var mapId = 0; try { mapId = gm.mapId(); } catch (e) {}
var v = OT_B(A.v); // 0.87-фикс: 'false'/'0' — false
gss.setValue([mapId, id, ch], v);
try { if (gm && typeof gm.requestRefresh === 'function') gm.requestRefresh(); } catch (e) {}
return { ok: true, id: id, ch: ch, v: v };`);

    case 'map.eventErase':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
var gm = G('$gameMap');
var ev = (gm && typeof gm.event === 'function') ? gm.event(id) : null;
if (!ev) return { ok: false, error: 'событие #' + id + ' не найдено' };
var er = (A.erased === undefined) ? true : OT_B(A.erased); // 0.87-фикс: 'false' не стирает
if (er) {
  if (typeof ev.erase === 'function') ev.erase(); else ev._erased = true;
} else {
  ev._erased = false;
  try { if (typeof ev.refresh === 'function') ev.refresh(); } catch (e) {}
  try { if (typeof gm.requestRefresh === 'function') gm.requestRefresh(); } catch (e) {}
}
return { ok: true, id: id, erased: er };`);

    case 'map.eventMove':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (A.x == null || A.y == null || A.x === '' || A.y === '' || typeof A.x === 'boolean' || typeof A.y === 'boolean') return { ok: false, error: 'нужны координаты x,y' };
var x = Math.floor(Number(A.x));
var y = Math.floor(Number(A.y));
if (!isFinite(x) || !isFinite(y)) return { ok: false, error: 'нужны координаты x,y' };
var gm = G('$gameMap');
var ev = (gm && typeof gm.event === 'function') ? gm.event(id) : null;
if (!ev) return { ok: false, error: 'событие #' + id + ' не найдено' };
var okMove = false;
try { if (typeof ev.locate === 'function') { ev.locate(x, y); okMove = true; } } catch (e) {}
if (!okMove) { try { ev._x = x; ev._y = y; okMove = true; } catch (e) {} }
try { if (typeof ev.refresh === 'function') ev.refresh(); } catch (e) {}
return { ok: true, id: id, x: x, y: y };`);

    case 'common.run':
      return wrapAct(a, `
var id = Math.floor(Number(A.id) || 0);
if (id <= 0) return { ok: false, error: 'неверный id: ' + A.id };
var gt = G('$gameTemp');
if (!gt || typeof gt.reserveCommonEvent !== 'function') return { ok: false, error: 'reserveCommonEvent недоступен' };
gt.reserveCommonEvent(id);
return { ok: true, id: id };`);

    // --- сцены ----------------------------------------------
    case 'scene.push':
      return wrapAct(a, `
var want = String(A.name == null ? '' : A.name).trim();
var map = {
  status: 'Scene_Status', equip: 'Scene_Equip', skill: 'Scene_Skill', item: 'Scene_Item',
  menu: 'Scene_Menu', load: 'Scene_Load', save: 'Scene_Save', options: 'Scene_Options', debug: 'Scene_Debug'
};
var cls = Object.prototype.hasOwnProperty.call(map, want.toLowerCase()) ? map[want.toLowerCase()] : null;
if (!cls && /^Scene_[A-Za-z0-9_]+$/.test(want)) cls = want;
if (!cls) return { ok: false, error: 'неизвестная сцена: ' + want };
var C = null;
try { C = (0, eval)(cls); } catch (e) { C = null; }
if (typeof C !== 'function') {
  try { if (typeof window !== 'undefined' && window && typeof window[cls] === 'function') C = window[cls]; } catch (e) {}
}
if (typeof C !== 'function') return 'сцена недоступна';
var sm = G('SceneManager');
if (!sm || typeof sm.push !== 'function') return { ok: false, error: 'SceneManager.push недоступен' };
sm.push(C);
return { ok: true, scene: cls };`);

    case 'scene.pop':
      return wrapAct(a, `
var sm = G('SceneManager');
if (!sm || typeof sm.pop !== 'function') return { ok: false, error: 'SceneManager.pop недоступен' };
sm.pop();
return { ok: true };`);

    // --- починка / фиксы ------------------------------------
    case 'fix':
      return wrapAct(a, `
var name = String(A.name == null ? '' : A.name);
if (name === 'erasePicture') {
  var scr = G('$gameScreen');
  if (!scr) return { ok: false, error: '$gameScreen недоступен' };
  var cleared = false;
  try { if (typeof scr.clearPictures === 'function') { scr.clearPictures(); cleared = true; } } catch (e) {}
  try { scr._pictures = []; cleared = true; } catch (e) { try { scr._pictures = {}; cleared = true; } catch (e2) {} }
  return { ok: true, fix: name, cleared: cleared };
}
if (name === 'clearEvent') {
  var map = G('$gameMap');
  var cl = false;
  try {
    if (map && map._interpreter && typeof map._interpreter.clear === 'function') {
      map._interpreter.clear();
      cl = true;
    }
  } catch (e) {}
  return { ok: true, fix: name, cleared: cl };
}
if (name === 'clearMoveRoute') {
  var pl = G('$gamePlayer');
  if (!pl) return { ok: false, error: '$gamePlayer недоступен' };
  pl._moveRoute = { list: [], repeat: false, skippable: false, wait: false, _forced: false };
  pl._moveRouteIndex = 0;
  pl._moveRouteForcing = false;
  return { ok: true, fix: name };
}
if (name === 'closeWindow') {
  var gm = G('$gameMessage');
  if (gm && typeof gm.clear === 'function') { try { gm.clear(); } catch (e) {} }
  var smw = G('SceneManager');
  var sc = smw && smw._scene;
  var win = null;
  try {
    if (sc) {
      if (sc._messageWindow) win = sc._messageWindow;
      if (!win) {
        var kids = sc._children || sc.children || [];
        for (var i = 0; i < kids.length; i++) {
          if (kids[i] && kids[i].constructor && kids[i].constructor.name === 'Window_Message') { win = kids[i]; break; }
        }
      }
    }
  } catch (e) {}
  if (win) {
    try { if (typeof win.terminateMessage === 'function') win.terminateMessage(); } catch (e) {}
    try { if (typeof win.close === 'function') win.close(); } catch (e) {}
    try { if (typeof win.hide === 'function') win.hide(); } catch (e) {}
    try { win.openness = 0; } catch (e) {}
  }
  return { ok: true, fix: name, window: !!win };
}
if (name === 'gotoTitle') {
  var smt = G('SceneManager');
  var ST = null;
  try { ST = (0, eval)('Scene_Title'); } catch (e) { ST = null; }
  if (typeof ST !== 'function') return { ok: false, error: 'Scene_Title недоступен' };
  if (!smt || typeof smt.goto !== 'function') return { ok: false, error: 'SceneManager.goto недоступен' };
  smt.goto(ST);
  return { ok: true, fix: name };
}
if (name === 'gotoMap') {
  var smg = G('SceneManager');
  var SMap = null;
  try { SMap = (0, eval)('Scene_Map'); } catch (e) { SMap = null; }
  if (typeof SMap !== 'function') return { ok: false, error: 'Scene_Map недоступен' };
  if (!smg || typeof smg.goto !== 'function') return { ok: false, error: 'SceneManager.goto недоступен' };
  smg.goto(SMap);
  return { ok: true, fix: name };
}
if (name === 'fadeInScreen') {
  var fok = false;
  try {
    var Gfx = G('Graphics');
    if (Gfx && typeof Gfx.startFadeIn === 'function') { Gfx.startFadeIn(30); fok = true; }
  } catch (e) {}
  if (!fok) {
    try {
      var scr2 = G('$gameScreen');
      if (scr2 && typeof scr2.startFadeIn === 'function') { scr2.startFadeIn(30); fok = true; }
    } catch (e) {}
  }
  return fok ? { ok: true, fix: name } : { ok: false, error: 'fadeIn недоступен' };
}
if (name === 'fixCrash') {
  var warns = [];
  try {
    var fm = G('$gameMap');
    if (fm) {
      if (typeof fm.refresh === 'function') fm.refresh();
      if (typeof fm.requestRefresh === 'function') fm.requestRefresh();
    }
  } catch (e) { warns.push(String(e && e.message || e)); }
  try {
    var fp = G('$gamePlayer');
    if (fp && typeof fp.refresh === 'function') fp.refresh();
  } catch (e) { warns.push(String(e && e.message || e)); }
  try { var fmsg = G('$gameMessage'); if (fmsg && typeof fmsg.clear === 'function') fmsg.clear(); } catch (e) {}
  try {
    var fscr = G('$gameScreen');
    if (fscr && typeof fscr.erase === 'function') fscr.erase();
    else if (fscr && typeof fscr.clearPictures === 'function') fscr.clearPictures();
  } catch (e) {}
  return { ok: true, fix: name, warnings: warns };
}
return { ok: false, error: 'неизвестный fix: ' + name };`);

    // --- флажки Enable --------------------------------------
    case 'enable':
      return wrapAct(a, `
var name = String(A.name == null ? '' : A.name);
var on = OT_B(A.on);
if (name === 'noclip') {
  var pl = G('$gamePlayer');
  if (!pl) return { ok: false, error: '$gamePlayer недоступен' };
  if (typeof pl.setThrough === 'function') pl.setThrough(on);
  else pl._through = on;
  try { if (typeof pl.refresh === 'function') pl.refresh(); } catch (e) {}
  return { ok: true, name: name, on: on };
}
if (name === 'alwaysDash') {
  var cm = G('ConfigManager');
  if (!cm) return { ok: false, error: 'ConfigManager недоступен' };
  cm.alwaysDash = on;
  return { ok: true, name: name, on: on };
}
if (name === 'encounter' || name === 'menu' || name === 'save' || name === 'formation') {
  var sys = G('$gameSystem');
  if (!sys) return { ok: false, error: '$gameSystem недоступен' };
  var flags = { encounter: '_encounterDisabled', menu: '_menuDisabled', save: '_saveDisabled', formation: '_formationDisabled' };
  var methods = {
    encounter: ['enableEncounter', 'disableEncounter'],
    menu: ['enableMenu', 'disableMenu'],
    save: ['enableSave', 'disableSave'],
    formation: ['enableFormation', 'disableFormation']
  };
  var used = false;
  try {
    var mn = methods[name][on ? 0 : 1];
    if (typeof sys[mn] === 'function') { sys[mn](); used = true; }
  } catch (e) { used = false; }
  if (!used) sys[flags[name]] = !on;
  return { ok: true, name: name, on: on, method: used };
}
if (name === 'unlockEquip') {
  var sys2 = G('$gameSystem');
  if (!sys2) return { ok: false, error: '$gameSystem недоступен' };
  var used2 = false;
  try {
    var m2 = on ? 'enableEquip' : 'disableEquip';
    if (typeof sys2[m2] === 'function') { sys2[m2](); used2 = true; }
  } catch (e) { used2 = false; }
  if (!used2) sys2._equipDisabled = !on;
  return { ok: true, name: name, on: on, method: used2 };
}
if (name === 'unlockChoice') {
  var sys3 = G('$gameSystem');
  if (!sys3) return { ok: false, error: '$gameSystem недоступен' };
  var used3 = false;
  try {
    var m3 = on ? 'enableChoice' : 'disableChoice';
    if (typeof sys3[m3] === 'function') { sys3[m3](); used3 = true; }
  } catch (e) { used3 = false; }
  if (!used3) sys3._choiceDisabled = !on;
  return { ok: true, name: name, on: on, method: used3 };
}
if (name === 'followers') {
  if (!W.__otEnable || typeof W.__otEnable !== 'object') W.__otEnable = {};
  W.__otEnable.followers = on;
  var applied = false;
  var warn = '';
  try {
    var plf = G('$gamePlayer');
    var fol = plf && plf._followers;
    if (fol) {
      if (on) {
        if (typeof fol.show === 'function') { fol.show(); applied = true; }
      } else {
        if (typeof fol.hide === 'function') { fol.hide(); applied = true; }
      }
      if (typeof fol._visible === 'boolean') { fol._visible = on; applied = true; }
      try { if (typeof fol.refresh === 'function') fol.refresh(); } catch (e) {}
      try { if (typeof fol.synchronize === 'function') fol.synchronize(); } catch (e) {}
    } else {
      warn = 'followers: $gamePlayer._followers недоступен';
    }
  } catch (e) { warn = String(e && e.message || e); }
  if (!applied && !warn) warn = 'followers не поддерживаются движком';
  return { ok: true, name: name, on: on, applied: applied, warning: warn };
}
if (name === 'mouseTeleport') {
  W.__otMouseTp = on;
  if (W.__otMouseTpHandler) {
    try {
      if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('click', W.__otMouseTpHandler);
    } catch (e) {}
    W.__otMouseTpHandler = null;
  }
  if (on && typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
    var hTp = function (ev) {
      try {
        if (!W.__otMouseTp) return;
        if (ev && ev.button != null && ev.button !== 0) return;
        var Gfx = G('Graphics'), map = G('$gameMap'), pl = G('$gamePlayer');
        if (!Gfx || !map || !pl) return;
        if (typeof Gfx.pageToCanvasX !== 'function' || typeof Gfx.pageToCanvasY !== 'function') return;
        var cx = Gfx.pageToCanvasX(ev.pageX);
        var cy = Gfx.pageToCanvasY(ev.pageY);
        var mx, my;
        if (typeof map.canvasToMapX === 'function' && typeof map.canvasToMapY === 'function') {
          mx = map.canvasToMapX(cx);
          my = map.canvasToMapY(cy);
        } else {
          var tw = (typeof map.tileWidth === 'function') ? map.tileWidth() : (map._tileWidth || 48);
          var th = (typeof map.tileHeight === 'function') ? map.tileHeight() : (map._tileHeight || tw);
          mx = Math.floor(cx / tw) + ((typeof map.displayX === 'function') ? map.displayX() : 0);
          my = Math.floor(cy / th) + ((typeof map.displayY === 'function') ? map.displayY() : 0);
        }
        mx = Math.round(mx);
        my = Math.round(my);
        if (typeof pl.locate === 'function') pl.locate(mx, my);
      } catch (e) {}
    };
    try { document.addEventListener('click', hTp); W.__otMouseTpHandler = hTp; } catch (e) {}
  }
  return { ok: true, name: name, on: on };
}
if (name === 'clickToMove') {
  W.__otClickMove = on;
  if (W.__otClickMoveHandler) {
    try {
      if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('click', W.__otClickMoveHandler);
    } catch (e) {}
    W.__otClickMoveHandler = null;
  }
  if (on && typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
    var hCm = function (ev) {
      try {
        if (!W.__otClickMove) return;
        if (ev && ev.button != null && ev.button !== 0) return;
        var Gfx = G('Graphics'), map = G('$gameMap'), pl = G('$gamePlayer'), gt = G('$gameTemp');
        if (!Gfx || !map || !pl) return;
        if (typeof Gfx.pageToCanvasX !== 'function' || typeof Gfx.pageToCanvasY !== 'function') return;
        var cx = Gfx.pageToCanvasX(ev.pageX);
        var cy = Gfx.pageToCanvasY(ev.pageY);
        var mx, my;
        if (typeof map.canvasToMapX === 'function' && typeof map.canvasToMapY === 'function') {
          mx = map.canvasToMapX(cx);
          my = map.canvasToMapY(cy);
        } else {
          var tw = (typeof map.tileWidth === 'function') ? map.tileWidth() : (map._tileWidth || 48);
          var th = (typeof map.tileHeight === 'function') ? map.tileHeight() : (map._tileHeight || tw);
          mx = Math.floor(cx / tw) + ((typeof map.displayX === 'function') ? map.displayX() : 0);
          my = Math.floor(cy / th) + ((typeof map.displayY === 'function') ? map.displayY() : 0);
        }
        mx = Math.round(mx);
        my = Math.round(my);
        if (gt && typeof gt.setDestination === 'function') {
          gt.setDestination(mx, my);
          return;
        }
        var px = (typeof pl.x === 'number') ? pl.x : Math.round(pl._x || 0);
        var py = (typeof pl.y === 'number') ? pl.y : Math.round(pl._y || 0);
        var steps = [];
        var dx = mx - px, dy = my - py;
        var i;
        for (i = 0; i < Math.abs(dx); i++) steps.push({ code: dx > 0 ? 6 : 4, indent: 0 });
        for (i = 0; i < Math.abs(dy); i++) steps.push({ code: dy > 0 ? 2 : 8, indent: 0 });
        if (steps.length && typeof pl.setMoveRoute === 'function') {
          pl.setMoveRoute({ list: steps, repeat: false, skippable: true, wait: false });
          pl._moveRouteIndex = 0;
          pl._moveRouteForcing = true;
        } else if (typeof pl.locate === 'function') {
          pl.locate(mx, my);
        }
      } catch (e) {}
    };
    try { document.addEventListener('click', hCm); W.__otClickMoveHandler = hCm; } catch (e) {}
  }
  return { ok: true, name: name, on: on };
}
return { ok: false, error: 'неизвестный enable: ' + name };`);

    // --- GodMode ---------------------------------------------
    case 'god':
      return wrapAct(a, `
var mode = String(A.mode == null ? 'hp' : A.mode).toLowerCase();
if (mode !== 'hp' && mode !== 'mp' && mode !== 'tp') return { ok: false, error: 'неизвестный god mode: ' + mode };
if (!W.__otGod || typeof W.__otGod !== 'object') W.__otGod = {};
var cur = W.__otGod[mode] || { on: false, value: 1, max: true };
var cfg = {
  on: OT_B(A.on),
  value: (A.value != null) ? Number(A.value) : cur.value,
  max: (A.max != null) ? OT_B(A.max) : cur.max
};
if (!isFinite(cfg.value)) cfg.value = cur.value;
W.__otGod[mode] = cfg;
var appliedCount = 0;
var party = G('$gameParty');
if (cfg.on && party && typeof party.members === 'function') {
  var mem = party.members() || [];
  var setter = mode === 'hp' ? 'setHp' : (mode === 'mp' ? 'setMp' : 'setTp');
  var maxProp = mode === 'hp' ? 'mhp' : (mode === 'mp' ? 'mmp' : 'mtp');
  for (var i = 0; i < mem.length; i++) {
    var act = mem[i];
    if (!act) continue;
    try {
      if (typeof act[setter] === 'function') {
        var val = cfg.max ? act[maxProp] : Number(cfg.value);
        if (val == null || !isFinite(Number(val))) val = (mode === 'tp' ? 100 : 1);
        act[setter](val);
        appliedCount++;
      }
    } catch (e) {}
  }
}
var anyOn = false;
for (var k in W.__otGod) {
  if (Object.prototype.hasOwnProperty.call(W.__otGod, k) && W.__otGod[k] && W.__otGod[k].on) anyOn = true;
}
if (anyOn) {
  if (typeof setInterval === 'function' && !W.__otGodTimer) {
    W.__otGodTimer = setInterval(function () {
      try {
        var g = W.__otGod;
        if (!g || typeof g !== 'object') return;
        var p = G('$gameParty');
        if (!p || typeof p.members !== 'function') return;
        var ms = p.members() || [];
        for (var mi = 0; mi < ms.length; mi++) {
          var m = ms[mi];
          if (!m) continue;
          try {
            if (g.hp && g.hp.on && typeof m.setHp === 'function') m.setHp(g.hp.max ? m.mhp : (Number(g.hp.value) || 0));
            if (g.mp && g.mp.on && typeof m.setMp === 'function') m.setMp(g.mp.max ? m.mmp : (Number(g.mp.value) || 0));
            if (g.tp && g.tp.on && typeof m.setTp === 'function') m.setTp(g.tp.max ? (m.mtp != null ? m.mtp : 100) : (Number(g.tp.value) || 0));
          } catch (e) {}
        }
      } catch (e) {}
    }, 800);
  }
} else if (W.__otGodTimer) {
  try { clearInterval(W.__otGodTimer); } catch (e) {}
  W.__otGodTimer = null;
}
return { ok: true, mode: mode, on: cfg.on, value: cfg.value, max: cfg.max, applied: appliedCount };`);

    // --- быстрые действия -----------------------------------
    case 'quick':
      return wrapAct(a, `
var name = String(A.name == null ? '' : A.name);
var sm = G('SceneManager');
var bm = G('BattleManager');
var sc = sm && sm._scene;
var inBattle = false;
try {
  if (sc && sc.constructor && /Battle/i.test(String(sc.constructor.name || ''))) inBattle = true;
} catch (e) {}
try {
  var SB = (0, eval)('Scene_Battle');
  if (typeof SB === 'function' && sc && sc instanceof SB) inBattle = true;
} catch (e) {}
try {
  var gp = G('$gameParty');
  if (gp && typeof gp.inBattle === 'function' && gp.inBattle()) inBattle = true;
} catch (e) {}

if (name === 'win') {
  if (!inBattle) return { ok: false, error: 'не в бою' };
  if (!bm || typeof bm.processVictory !== 'function') return { ok: false, error: 'BattleManager.processVictory недоступен' };
  bm.processVictory();
  return { ok: true, quick: name };
}
if (name === 'escape') {
  if (!inBattle) return { ok: false, error: 'не в бою' };
  if (!bm || typeof bm.processEscape !== 'function') return { ok: false, error: 'BattleManager.processEscape недоступен' };
  bm.processEscape();
  return { ok: true, quick: name };
}
if (name === 'enemyHp1' || name === 'enemyHpMax') {
  var troop = G('$gameTroop');
  if (!troop || typeof troop.members !== 'function') return { ok: false, error: '$gameTroop недоступен' };
  var em = troop.members() || [];
  var ec = 0;
  for (var i = 0; i < em.length; i++) {
    var e = em[i];
    if (!e) continue;
    try {
      if (typeof e.setHp === 'function') {
        var hpv = (name === 'enemyHp1') ? 1 : ((e.mhp != null) ? e.mhp : e.hp);
        e.setHp(hpv);
        ec++;
      }
    } catch (err) {}
  }
  return { ok: true, quick: name, count: ec };
}
if (name === 'recoverParty') {
  var party = G('$gameParty');
  if (!party || typeof party.members !== 'function') return { ok: false, error: '$gameParty недоступен' };
  var mem = party.members() || [];
  var rc = 0;
  for (var j = 0; j < mem.length; j++) {
    var act = mem[j];
    if (!act) continue;
    try {
      if (typeof act.setHp === 'function') act.setHp((act.mhp != null) ? act.mhp : act.hp);
      if (typeof act.setMp === 'function') act.setMp((act.mmp != null) ? act.mmp : act.mp);
      if (typeof act.clearStates === 'function') act.clearStates();
      rc++;
    } catch (err) {}
  }
  return { ok: true, quick: name, count: rc };
}
if (name === 'partyHp1' || name === 'partyHp0') {
  var party2 = G('$gameParty');
  if (!party2) return { ok: false, error: '$gameParty недоступен' };
  var lead = null;
  try { lead = (typeof party2.leader === 'function') ? party2.leader() : null; } catch (e) {}
  if (!lead) {
    try {
      var ms = (typeof party2.members === 'function') ? party2.members() : [];
      lead = (ms && ms[0]) ? ms[0] : null;
    } catch (e) {}
  }
  if (!lead) return { ok: false, error: 'нет лидера партии' };
  var hp2 = (name === 'partyHp1') ? 1 : 0;
  if (typeof lead.setHp === 'function') lead.setHp(hp2);
  return { ok: true, quick: name, hp: hp2 };
}
if (name === 'lose') {
  var party3 = G('$gameParty');
  if (!party3 || typeof party3.members !== 'function') return { ok: false, error: '$gameParty недоступен' };
  var mem3 = party3.members() || [];
  var dc = 0;
  for (var k3 = 0; k3 < mem3.length; k3++) {
    var a3 = mem3[k3];
    if (!a3) continue;
    try {
      if (typeof a3.die === 'function') { a3.die(); dc++; }
      else if (typeof a3.setHp === 'function') { a3.setHp(0); dc++; }
    } catch (e) {}
  }
  return { ok: true, quick: name, count: dc };
}
return { ok: false, error: 'неизвестный quick: ' + name };`);

    // --- скорость / EXP / шрифт -----------------------------
    case 'speed':
      return wrapAct(a, `
var m = Number(A.mult);
if (!isFinite(m) || m <= 0) m = 1;
W.__otSpeedMult = m;
var patched = false;
try {
  var GCB = (0, eval)('Game_CharacterBase');
  if (GCB && GCB.prototype && typeof GCB.prototype.distancePerFrame === 'function') {
    if (!W.__otOrigDPF) W.__otOrigDPF = GCB.prototype.distancePerFrame;
    GCB.prototype.distancePerFrame = function () {
      var base = W.__otOrigDPF.call(this);
      var mm = Number(W.__otSpeedMult);
      if (!isFinite(mm) || mm <= 0) mm = 1;
      return base * mm;
    };
    patched = true;
  }
} catch (e) {}
return { ok: true, mult: m, patched: patched };`);

    case 'moveSpeedAdd':
      return wrapAct(a, `
var n = Number(A.n);
if (!isFinite(n)) n = 0;
W.__otMoveSpeedAdd = n;
var pl = G('$gamePlayer');
if (pl) { try { pl._moveSpeed = 4 + n; } catch (e) {} }
return { ok: true, moveSpeedAdd: n, moveSpeed: pl ? pl._moveSpeed : null };`);

    case 'expMult':
      return wrapAct(a, `
if (A.n == null || A.n === '' || typeof A.n === 'boolean' || !isFinite(Number(A.n)) || Number(A.n) <= 0) return { ok: false, error: 'нужно число > 0' };
var n = Number(A.n);
W.__otExpMult = n;
var patched = false;
try {
  var GA = (0, eval)('Game_Actor');
  if (GA && GA.prototype && typeof GA.prototype.gainExp === 'function') {
    if (!W.__otOrigGainExp) W.__otOrigGainExp = GA.prototype.gainExp;
    GA.prototype.gainExp = function () {
      var args = Array.prototype.slice.call(arguments);
      var mm = Number(W.__otExpMult);
      if (!isFinite(mm) || mm < 0) mm = 1;
      if (args.length) args[0] = Math.round(Number(args[0]) * mm);
      return W.__otOrigGainExp.apply(this, args);
    };
    patched = true;
  }
} catch (e) {}
return { ok: true, expMult: n, patched: patched };`);

    case 'fontSize':
      return wrapAct(a, `
var n = Number(A.n);
if (!isFinite(n)) n = 0;
W.__otFontSizeDelta = n;
return 'ok';`);

    case 'alwaysSpeedUp':
      return wrapAct(a, `
var on = OT_B(A.on);
W.__otAlwaysSpeedUp = on;
return { ok: true, on: on };`);

    // --- автосохранение / сейвы -----------------------------
    case 'autosave':
      return wrapAct(a, `
var enable = OT_B(A.enable);
var min = Number(A.min);
if (!isFinite(min) || min < 1) min = 5;
if (min > 1440) min = 1440; // : > 24 ч даёт задержку > 2^31 мс и setInterval крутится ~каждый мс
W.__otAutoSave = { enable: enable, min: min };
if (W.__otAutoSaveTimer) {
  try { clearInterval(W.__otAutoSaveTimer); } catch (e) {}
  W.__otAutoSaveTimer = null;
}
if (enable && typeof setInterval === 'function') {
  W.__otAutoSaveTimer = setInterval(function () {
    try {
      if (!W.__otAutoSave || !W.__otAutoSave.enable) return;
      var DM = G('DataManager');
      if (!DM || typeof DM.saveGame !== 'function') return;
      var gs = G('$gameSystem');
      try { if (gs && typeof gs.onBeforeSave === 'function') gs.onBeforeSave(); } catch (e) {}
      var okS = false;
      try { okS = !!DM.saveGame(1); } catch (e) {}
      try { if (okS && gs && typeof gs.onAfterSave === 'function') gs.onAfterSave(); } catch (e) {}
    } catch (e) {}
  }, Math.round(min * 60 * 1000));
}
return { ok: true, enable: enable, min: min, timer: !!W.__otAutoSaveTimer };`);

    case 'saveNow':
      return wrapAct(a, `
var DM = G('DataManager');
if (!DM || typeof DM.saveGame !== 'function') return { ok: false, error: 'DataManager.saveGame недоступен' };
try {
  var gs = G('$gameSystem');
  if (gs && typeof gs.onBeforeSave === 'function') gs.onBeforeSave();
} catch (e) {}
var res = false;
try { res = !!DM.saveGame(1); } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
return { ok: true, saved: res };`);

    case 'saveRaw':
      return wrapAct(a, `
var DM = G('DataManager');
if (!DM || typeof DM.saveGame !== 'function') return { ok: false, error: 'DataManager.saveGame недоступен' };
var res = false;
try { res = !!DM.saveGame(1); } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
return { ok: true, saved: res };`);

    case 'loadRaw':
      return wrapAct(a, `
var DM = G('DataManager');
if (!DM || typeof DM.loadGame !== 'function') return { ok: false, error: 'DataManager.loadGame недоступен' };
var SL = null;
try { SL = (0, eval)('Scene_Load'); } catch (e) { SL = null; }
if (typeof SL !== 'function') return { ok: false, error: 'Scene_Load недоступен' };
var res = false;
try { res = !!DM.loadGame(1); } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
if (!res) return { ok: false, error: 'сейв №1 не загружен' };
try {
  var gs = G('$gameSystem');
  if (gs && typeof gs.onAfterLoad === 'function') gs.onAfterLoad();
} catch (e) {}
try {
  var SM = G('SceneManager');
  var SMap = (0, eval)('Scene_Map');
  if (SM && typeof SM.goto === 'function' && typeof SMap === 'function') SM.goto(SMap);
} catch (e) {}
return { ok: true, loaded: true };`);

    // --- Lock-статусы (живое удержание значений) -------------
    case 'lock.apply':
      return wrapAct(a, `
var kind = String(A.kind == null ? '' : A.kind);
if (kind !== 'switches' && kind !== 'variables' && kind !== 'items' && kind !== 'god') {
  return { ok: false, error: 'неизвестный kind: ' + kind };
}
var vals = (A.values && typeof A.values === 'object' && !Array.isArray(A.values)) ? A.values : {};
if (!W.__otLocks || typeof W.__otLocks !== 'object') W.__otLocks = {};
W.__otLocks[kind] = vals;
${LOCK_APPLIER}
return { ok: true, kind: kind, count: Object.keys(vals).length };`);

    case 'lock.release':
      return wrapAct(a, `
var kind = String(A.kind == null ? '' : A.kind);
if (!W.__otLocks || typeof W.__otLocks !== 'object') W.__otLocks = {};
var had = Object.prototype.hasOwnProperty.call(W.__otLocks, kind);
if (had) delete W.__otLocks[kind];
if (kind === 'god') {
  try { delete W.__otGod; } catch (e) {}
  if (W.__otGod) W.__otGod = null;
}
var anyLeft = false;
for (var k in W.__otLocks) {
  if (Object.prototype.hasOwnProperty.call(W.__otLocks, k)) { anyLeft = true; break; }
}
// : таймеры снимаем каждый по своему условию (раньше при снятии god с
// оставшимися блокировками __otGodTimer продолжал тикать).
if (!anyLeft && W.__otLockTimer) { try { clearInterval(W.__otLockTimer); } catch (e) {} W.__otLockTimer = null; }
if (!W.__otGod && W.__otGodTimer) { try { clearInterval(W.__otGodTimer); } catch (e) {} W.__otGodTimer = null; }
return { ok: true, kind: kind, released: had };`);

    // --- сканер значений (Data Lock, аналог панели DataLock MTool) ---
    case 'scan.search':
      return wrapAct(a, `
var raw = A.value;
if (raw === undefined || raw === null || raw === '') return { ok: false, error: 'укажите значение' };
var want = raw;
if (typeof raw === 'string') {
  var t = raw.trim();
  if (t === 'true') want = true; else if (t === 'false') want = false;
  else if (t !== '' && isFinite(Number(t))) want = Number(t);
  else want = raw;
}
var isNum = (typeof want === 'number');
var isBool = (typeof want === 'boolean');
var isStr = (typeof want === 'string');
var MAX = 300;
var out = [];
function push(k, id, label, v) { if (out.length >= MAX) return; out.push({ k: k, id: id, label: label, v: v }); }
function eq(v) {
  if (isNum) return typeof v === 'number' && v === want;
  if (isBool) return v === want;
  if (isStr) return typeof v === 'string' && v === want;
  return v === want;
}
try {
  var gv = G('$gameVariables');
  if (gv && gv._data) {
    var names = (G('$dataSystem') || {}).variables || [];
    for (var i = 1; i < gv._data.length; i++) { var v = gv._data[i]; if (eq(v)) push('var', i, 'Переменная ' + i + (names[i] ? ': ' + names[i] : ''), v); }
  }
} catch (e) {}
try {
  if (isBool) {
    var gs = G('$gameSwitches');
    if (gs && gs._data) {
      var snames = (G('$dataSystem') || {}).switches || [];
      for (var j = 1; j < gs._data.length; j++) { var sv = !!gs._data[j]; if (sv === want) push('sw', j, 'Переключатель ' + j + (snames[j] ? ': ' + snames[j] : ''), sv); }
    }
  }
} catch (e) {}
try { var gp = G('$gameParty'); if (gp && isNum && Number(gp._gold) === want) push('gold', 0, 'Золото', gp._gold); } catch (e) {}
try {
  var p = G('$gameParty'), di = G('$dataItems'), dw = G('$dataWeapons'), da = G('$dataArmors');
  if (p && isNum) {
    var ks = [['item', '_items', di], ['weapon', '_weapons', dw], ['armor', '_armors', da]];
    for (var q = 0; q < ks.length; q++) {
      var map = p[ks[q][1]] || {};
      for (var id in map) {
        if (!Object.prototype.hasOwnProperty.call(map, id)) continue;
        var cnt = map[id];
        if (Number(cnt) === want) { var dd = ks[q][2] && ks[q][2][id]; push(ks[q][0], Number(id), (dd && dd.name ? dd.name : ks[q][0] + ' ' + id) + ' ×', cnt); }
      }
    }
  }
} catch (e) {}
try {
  var ga = G('$gameActors'), da2 = G('$dataActors') || [];
  if (ga && typeof ga.actor === 'function') {
    for (var aid = 1; aid < da2.length; aid++) {
      var ac = ga.actor(aid); if (!ac) continue;
      var nm = (da2[aid] && da2[aid].name) || ('Актор ' + aid);
      if (isNum) {
        if (Number(ac.hp) === want) push('actor_hp', aid, nm + ': HP', ac.hp);
        if (Number(ac.mp) === want) push('actor_mp', aid, nm + ': MP', ac.mp);
        if (Number(ac.tp) === want) push('actor_tp', aid, nm + ': TP', ac.tp);
        if (Number(ac._level) === want) push('actor_level', aid, nm + ': уровень', ac._level);
        try { if (Number(ac.currentExp()) === want) push('actor_exp', aid, nm + ': опыт', ac.currentExp()); } catch (e2) {}
      }
    }
  }
} catch (e) {}
try { var pl = G('$gamePlayer'); if (pl && isNum) { if (Number(pl._x) === want) push('px', 0, 'Игрок X', pl._x); if (Number(pl._y) === want) push('py', 0, 'Игрок Y', pl._y); } } catch (e) {}
return { ok: true, count: out.length, matches: out };`);

    case 'lock.scan':
      return wrapAct(a, `
var list = Array.isArray(A.list) ? A.list : [];
var clean = [];
for (var i = 0; i < list.length && clean.length < 200; i++) {
  var it = list[i];
  if (!it || typeof it !== 'object' || !it.k) continue;
  clean.push({ k: String(it.k), id: Number(it.id) || 0, v: it.v });
}
if (!W.__otLocks || typeof W.__otLocks !== 'object') W.__otLocks = {};
W.__otLocks.scan = clean;
${LOCK_APPLIER}
return { ok: true, count: clean.length };`);

    case 'lock.scanRelease':
      return wrapAct(a, `
if (W.__otLocks && typeof W.__otLocks === 'object') delete W.__otLocks.scan;
var leftScan = false;
if (W.__otLocks && typeof W.__otLocks === 'object') for (var kq in W.__otLocks) { if (Object.prototype.hasOwnProperty.call(W.__otLocks, kq)) { leftScan = true; break; } }
if (!leftScan && W.__otLockTimer) { try { clearInterval(W.__otLockTimer); } catch (e) {} W.__otLockTimer = null; }
return { ok: true };`);

    // --- DataEdit -------------------------------------------
    case 'doc.get':
      return wrapAct(a, `
var targets = ${jsLit(DOC_TARGETS)};
var which = String(A.which == null ? '' : A.which);
var gname = Object.prototype.hasOwnProperty.call(targets, which) ? targets[which] : '';
if (!gname) return { ok: false, error: 'неизвестный which: ' + which };
var obj = G(gname);
if (!obj) return { ok: false, error: gname + ' недоступен' };
var json = '';
try {
  var seen = new WeakSet();
  json = JSON.stringify(obj, function (k, v) {
    if (typeof v === 'function' || typeof v === 'symbol') return undefined;
    if (typeof v === 'bigint') return String(v);
    if (typeof v === 'number' && !isFinite(v)) return String(v);
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '[circular]';
      seen.add(v);
    }
    return v;
  });
  if (json === undefined) json = 'null';
} catch (e) { return { ok: false, error: 'сериализация: ' + String(e && e.message || e) }; }
return { ok: true, which: which, json: json };`);

    case 'doc.apply':
      return wrapAct(a, `
var targets = ${jsLit(DOC_TARGETS)};
var which = String(A.which == null ? '' : A.which);
var gname = Object.prototype.hasOwnProperty.call(targets, which) ? targets[which] : '';
if (!gname) return { ok: false, error: 'неизвестный which: ' + which };
var target = G(gname);
if (!target || typeof target !== 'object') return { ok: false, error: gname + ' недоступен' };
var json = (typeof A.json === 'string') ? A.json : ((A.json == null) ? '' : String(A.json));
var parsed = null;
try { parsed = JSON.parse(json); } catch (e) { return { ok: false, error: 'JSON: ' + String(e && e.message || e) }; }
if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'ожидался JSON-объект' };
var applied = 0;
var mergeDeep = function (t, sr, depth) {
  if (depth > 8 || !sr || typeof sr !== 'object') return;
  var ks = Object.keys(sr);
  for (var i = 0; i < ks.length; i++) {
    var k = ks[i];
    if (!Object.prototype.hasOwnProperty.call(sr, k)) continue;
    // : __proto__/constructor/prototype из JSON — не поля объекта игры.
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    var sv = sr[k];
    if (sv === '[circular]') continue;
    var tv = null;
    try { tv = t[k]; } catch (e) { tv = null; }
    if (sv && typeof sv === 'object' && !Array.isArray(sv) && tv && typeof tv === 'object' && !Array.isArray(tv)) {
      mergeDeep(tv, sv, depth + 1);
    } else {
      try { t[k] = sv; applied++; } catch (e) {}
    }
  }
};
mergeDeep(target, parsed, 0);
return 'applied ' + applied + ' fields';`);

    default:
      throw new Error('unknown act: ' + name);
  }
}

// Список всех действий (для валидации роута/UI).
const ACTS = [
  'switch.set',
  'var.set',
  'var.json',
  'item.set',
  'item.gain',
  'actor.set',
  'actor.party',
  'actor.recover',
  'skill.learn',
  'skill.forget',
  'state.add',
  'state.remove',
  'equip.set',
  'gold.set',
  'selfswitch.restore',
  'gold.gain',
  'map.tp',
  'map.tpEvent',
  'map.toggleAllSelfSwitch',
  'map.toggleAllConditions',
  'common.run',
  'scene.push',
  'scene.pop',
  'fix',
  'enable',
  'god',
  'quick',
  'speed',
  'moveSpeedAdd',
  'expMult',
  'fontSize',
  'alwaysSpeedUp',
  'autosave',
  'saveNow',
  'saveRaw',
  'loadRaw',
  'lock.apply',
  'lock.release',
  'doc.get',
  'doc.apply',
  'scan.search',
  'lock.scan',
  'lock.scanRelease',
  'map.event',
  'map.eventStart',
  'map.eventSelfSwitch',
  'map.eventErase',
  'map.eventMove'
];

// 0.86: статус действия для API (MV/MZ): всё из ACTS поддерживается,
// неизвестное имя — честный 'unsupported' (раньше actCode бросал Error,
// и роут отвечал 500-подобной ошибкой без статуса).
function actStatus(act) {
  const k = String(act == null ? '' : act);
  if (ACTS.indexOf(k) < 0) return { status: 'unsupported', reason: 'действие не поддерживается MV/MZ-хуком: ' + k };
  return { status: 'ok' };
}

module.exports = { LiveRegistry, LockStore, snapshotCode, inspectCode, actCode, actStatus, ACTS, normExe, keyFor };
