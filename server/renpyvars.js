'use strict';
// ============================================================
// OpenTranslator — live-редактор переменных Ren'Py.
// Аналог renpyCheat у оригинала: поиск store-переменных, правка,
// inc/dec. REST-очередь «UI -> сервер -> хук игры -> сервер -> UI»:
//
//   POST /api/renpy/vars/set       {gameExe, name, value?|delta?} -> в очередь
//   POST /api/renpy/vars/get       {gameExe, name} -> в очередь (repr значения)
//   GET  /api/renpy/commands       ?gameExe=... — хук забирает команды
//   POST /api/renpy/commands/result {id, ok, value?, error?} — ответ хука
//   POST /api/renpy/vars/snapshot  {gameExe, vars:{name: repr}} — снимок хука
//   GET  /api/renpy/vars           ?gameExe=... — последний снимок + результаты
//
// Всё в памяти процесса (как eval-мост): очередь живёт до ответа хука
// (недоставленная/без ответа команда повторно отдаётся через 10 с и
// протухает через 60 с), снимок перезаписывается хуком раз в ~3 с.
// Имена команд глобально уникальны (id -> {gameExe, cmd}) — результат
// хука приходит без gameExe, как в контракте {id, ok, value}.
// ============================================================

// Идентификатор Python-переменной: [A-Za-z_][A-Za-z0-9_]{0,63}.
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_VARS = 200;         // лимит переменных в снимке
const MAX_VALUE_LEN = 200;    // repr значения в снимке (кратко)
const CMD_TTL_MS = 60000;     // неразобранная команда протухает
const REDELIVER_MS = 10000;   // доставлена, ответа нет — отдать ещё раз
const MAX_QUEUE = 100;        // потолок очереди на игру
const MAX_RESULTS = 50;       // сколько последних результатов храним
// 0.89 QA-раунд 4: служебные переменные, которые хук кладёт в store для себя
// (мост, токен, путь к читам). В UI переменных их показывать нельзя и менять
// тоже — иначе пользователь случайно сломает хук.
const INTERNAL_VARS = new Set(['OT_BRIDGE', 'OT_CHEAT_FILE', 'OT_GAME_EXE', 'OT_HOOK_TOKEN', 'OT_MAPPER', 'OT_TOKEN', 'OT_DIR', 'OT_NODE', '_ot_fs', '_ot_overlay_on', '_OT_CACHE_MAX', '_OT_FAIL_COOLDOWN']);
function isInternalVar(name) {
  const n = String(name || '');
  return INTERNAL_VARS.has(n) || /^_?OT_/.test(n);
}

// Валидация имени: пустые/дундеры/не-идентификаторы отсекаются.
// Возвращает '' (ок) или текст ошибки.
function validateName(name) {
  if (typeof name !== 'string' || !name) return 'нужно имя переменной';
  if (name.slice(0, 2) === '__') return 'имена с __ (dunder) запрещены';
  if (!NAME_RE.test(name)) return 'имя должно быть идентификатором: [A-Za-z_][A-Za-z0-9_]*';
  return '';
}

// Значение-строка снимка: только краткий repr простого типа. Сервер
// повторяет фильтр хука (защита от кривого/чужого клиента): длинные
// строки режем, модули/функции/классы выкидываем (начинаются с «<»).
function sanitizeValue(v) {
  if (v == null) return null;
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return null;
  let s = String(v);
  if (s.length > MAX_VALUE_LEN) s = s.slice(0, MAX_VALUE_LEN - 1) + '…';
  const t = s.trim();
  if (t.charAt(0) === '<' && /^<(module|function|built-in|class|method|bound method|type|wrapper|numpy|cython|renpy)/i.test(t)) {
    return null;
  }
  return s;
}

class RenpyVars {
  constructor() {
    this.games = new Map();   // gameExe -> {queue, results, vars, updatedAt, polledAt}
    this.byId = new Map();    // id команды -> {gameExe, cmd}
    this.seq = 0;
  }

  _game(gameExe, create) {
    const key = String(gameExe || '').trim();
    let g = this.games.get(key);
    if (!g) {
      // Тот же exe с другим регистром/слэшами — одна игра (Windows).
      const norm = s => s.toLowerCase().replace(/\//g, '\\');
      for (const [k, v] of this.games) if (norm(k) === norm(key)) { g = v; break; }
    }
    if (!g) {
      // : GET/опрос незнакомой игры не должен создавать запись и вытеснять
      // чужую очередь; при создании вытесняем сначала игры без очереди.
      if (create === false) return null;
      if (this.games.size >= 64) {
        let victim = null, victimT = Infinity, emptyVictim = null, emptyT = Infinity;
        for (const [k, v] of this.games) {
          const t = Math.max(v.updatedAt || 0, v.polledAt || 0);
          if ((!v.queue || !v.queue.length) && t < emptyT) { emptyT = t; emptyVictim = k; }
          if (t < victimT) { victimT = t; victim = k; }
        }
        const oldestKey = emptyVictim !== null ? emptyVictim : victim;
        if (oldestKey !== null) {
          const old = this.games.get(oldestKey);
          if (old) for (const c of old.queue) this.byId.delete(c.id);
          this.games.delete(oldestKey);
        }
      }
      g = { gameExe: key, queue: [], results: [], vars: {}, updatedAt: 0, polledAt: 0 };
      this.games.set(key, g);
    }
    return g;
  }

  // Служебный id: глобально уникален в пределах инстанса.
  _nextId() {
    this.seq++;
    return 'rv-' + this.seq + '-' + Date.now().toString(36);
  }

  _prune(g) {
    const now = Date.now();
    g.queue = g.queue.filter(c => (now - c.createdAt) < CMD_TTL_MS);
    // сначала обрезка лишних, потом чистка byId — иначе
    // id вытесненных команд навсегда оставались в глобальном индексе.
    if (g.queue.length > MAX_QUEUE) g.queue = g.queue.slice(-MAX_QUEUE);
    // Результаты протухших/вытесненных команд вычищаем из глобального индекса.
    for (const [id, ref] of this.byId) {
      if (ref.gameExe === g.gameExe && !g.queue.some(c => c.id === id)) this.byId.delete(id);
    }
  }

  _enqueue(gameExe, cmd) {
    if (!gameExe) return { ok: false, error: 'нужен gameExe' };
    const g = this._game(gameExe);
    this._prune(g);
    if (g.queue.length >= MAX_QUEUE) return { ok: false, error: 'очередь команд переполнена (' + MAX_QUEUE + ')' };
    const id = this._nextId();
    const full = Object.assign({ id: id, createdAt: Date.now(), deliveredAt: 0 }, cmd);
    g.queue.push(full);
    this.byId.set(id, { gameExe: g.gameExe, cmd: full });
    return { ok: true, command: full };
  }

  // POST /api/renpy/vars/set: value (eval на стороне хука) ИЛИ delta
  // (число: >0 — inc, <0 — dec, 0 — inc 0). Ровно одно из двух.
  set(gameExe, name, payload) {
    if (!gameExe) return { ok: false, error: 'нужен gameExe' };
    if (isInternalVar(name)) return { ok: false, error: 'служебная переменная хука OpenTranslator — менять нельзя' };
    const bad = validateName(name);
    if (bad) return { ok: false, error: bad };
    const p = payload || {};
    if (p.delta !== undefined && p.delta !== null) {
      // : ровно одно из value/delta; '' и boolean — не число.
      if (p.value !== undefined) return { ok: false, error: 'нужно что-то одно: value или delta' };
      if (p.delta === '' || typeof p.delta === 'boolean') return { ok: false, error: 'delta должен быть числом' };
      const d = Number(p.delta);
      if (!isFinite(d)) return { ok: false, error: 'delta должен быть числом' };
      const op = d < 0 ? 'dec' : 'inc';
      return this._enqueue(gameExe, { op: op, name: name, delta: Math.abs(d) });
    }
    if (p.value === undefined) return { ok: false, error: 'нужен value или delta' };
    const v = p.value;
    // value: примитив (number/bool) или строка-выражение python («9999»,
    // «'текст'», «True», «store.x + 1»). Объекты/массивы не принимаем.
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
      return { ok: false, error: 'value должен быть строкой/числом/булевым' };
    }
    if (typeof v === 'string' && v.length > 2000) return { ok: false, error: 'value слишком длинный' };
    return this._enqueue(gameExe, { op: 'set', name: name, value: v });
  }

  // POST /api/renpy/vars/get: прочитать переменную (repr вернёт хук).
  get(gameExe, name) {
    if (!gameExe) return { ok: false, error: 'нужен gameExe' };
    if (isInternalVar(name)) return { ok: false, error: 'служебная переменная хука OpenTranslator' };
    const bad = validateName(name);
    if (bad) return { ok: false, error: bad };
    return this._enqueue(gameExe, { op: 'get', name: name });
  }

  // GET /api/renpy/commands?gameExe=...: забрать команды. Первый раз —
  // pending; повторно — только если прошло REDELIVER_MS без результата.
  takeCommands(gameExe) {
    const g = this._game(gameExe, false);
    if (!g) return [];
    this._prune(g);
    const now = Date.now();
    g.polledAt = now;
    const out = [];
    for (const c of g.queue) {
      if (!c.deliveredAt || (now - c.deliveredAt) >= REDELIVER_MS) {
        c.deliveredAt = now;
        const copy = { id: c.id, op: c.op, name: c.name };
        if (c.value !== undefined) copy.value = c.value;
        if (c.delta !== undefined) copy.delta = c.delta;
        out.push(copy);
      }
    }
    return out;
  }

  // 0.87-фикс: игра по id выданной команды (хук Ren'Py присылает результат
  // без gameExe — по контракту {id, ok, value, error}).
  exeForId(id) {
    const ref = id ? this.byId.get(String(id)) : null;
    return ref ? String(ref.gameExe || '') : '';
  }

  // POST /api/renpy/commands/result {id, ok, value?, error?}. На ok
  // обновляем снимок сразу (repr нового значения от хука) — UI видит
  // результат, не дожидаясь следующего снимка (раз в ~3 с).
  result(payload) {
    const p = payload || {};
    const id = String(p.id || '');
    const ref = id ? this.byId.get(id) : null;
    if (!ref) return { ok: false, found: false, error: 'неизвестный id команды' };
    const g = this._game(ref.gameExe);
    const cmd = ref.cmd;
    g.queue = g.queue.filter(c => c.id !== id);
    this.byId.delete(id);
    const res = {
      id: id,
      name: cmd.name,
      op: cmd.op,
      ok: !!p.ok,
      value: p.value == null ? '' : String(p.value),
      error: p.error ? String(p.error) : '',
      t: Date.now()
    };
    g.results.push(res);
    if (g.results.length > MAX_RESULTS) g.results = g.results.slice(-MAX_RESULTS);
    let snapshotUpdated = false;
    if (res.ok && (cmd.op === 'set' || cmd.op === 'inc' || cmd.op === 'dec')) {
      const val = sanitizeValue(res.value);
      if (val !== null) {
        const isNew = !Object.prototype.hasOwnProperty.call(g.vars, cmd.name);
        if (!isNew || Object.keys(g.vars).length < MAX_VARS) {
          g.vars[cmd.name] = val;
          if (!g.updatedAt) g.updatedAt = res.t;
          snapshotUpdated = true;
        }
      }
    }
    return { ok: true, found: true, id: id, result: res, snapshotUpdated: snapshotUpdated };
  }

  // POST /api/renpy/vars/snapshot {gameExe, vars}: снимок от хука.
  // Фильтр: валидное имя, не dunder, значение — краткий repr простого
  // типа; не больше MAX_VARS (сортировка по имени — детерминированно).
  snapshot(gameExe, varsIn) {
    if (!gameExe) return { ok: false, error: 'нужен gameExe' };
    const g = this._game(gameExe);
    const src = (varsIn && typeof varsIn === 'object' && !Array.isArray(varsIn)) ? varsIn : {};
    const out = {};
    const names = Object.keys(src).sort();
    let total = 0;
    for (const name of names) {
      if (validateName(name)) continue;
      if (isInternalVar(name)) continue;
      const val = sanitizeValue(src[name]);
      if (val === null) continue;
      total++;
      if (Object.keys(out).length >= MAX_VARS) continue;
      out[name] = val;
    }
    g.vars = out;
    g.updatedAt = Date.now();
    return { ok: true, count: Object.keys(out).length, total: total };
  }

  // GET /api/renpy/vars?gameExe=...
  snapshotFor(gameExe) {
    const g = this._game(gameExe, false);
    if (!g) {
      return { ok: true, gameExe: String(gameExe || '').trim(), vars: {}, count: 0, updatedAt: null, ageMs: null, online: false, pending: 0, results: {}, lastResult: null };
    }
    const now = Date.now();
    const results = {};
    for (const r of g.results) results[r.id] = r;
    const has = g.updatedAt > 0;
    const ageMs = has ? (now - g.updatedAt) : null;
    this._prune(g);
    return {
      ok: true,
      gameExe: g.gameExe,
      vars: g.vars,
      count: Object.keys(g.vars).length,
      updatedAt: has ? g.updatedAt : null,
      ageMs: ageMs,
      online: has && ageMs < 5000,        // снимок свежий (хук шлёт раз в ~3 с)
      pending: g.queue.length,            // команд в очереди/в полёте
      results: results,
      lastResult: g.results.length ? g.results[g.results.length - 1] : null
    };
  }
}

module.exports = { RenpyVars, validateName, sanitizeValue, NAME_RE, MAX_VARS, MAX_VALUE_LEN, INTERNAL_VARS, isInternalVar };
