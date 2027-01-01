'use strict';
// ============================================================
// OpenTranslator — eval-мост живой игры для RPG Maker MV/MZ.
//
// Зачем: пресеты читов  пишут файл data/cheats/<hash>.json,
// который хук читает при boot/перепроверке, но не возвращает результат
// выполнения. Здесь — очередь команд «на лету»:
//   POST /api/mv/eval {gameExe, code}          -> {id}
//   GET  /api/game/commands?gameExe=...        -> {commands:[{id, code}]}
//   POST /api/game/commands/result {id, ok, result|error}
//   GET  /api/mv/result?id=...                 -> {ok, result|error} | {pending:true}
//   GET  /api/mv/presets                       -> {presets:[...]}
// Хук игры (hooks/mv/ot_hook.js) опрашивает очередь раз в ~1.5 с,
// исполняет code в контексте страницы (new Function с явными аргументами
// $gameVariables/$gamePlayer/$gameParty/$gameMap/$gameTemp) и шлёт
// JSON-результат. Сервер хранит последние 50 результатов (анти-рост
// памяти), длина result/error/кода ограничена (анти-шторм).
// ============================================================

// Та же нормализация, что в cheats.js/trs.js: exe одной игры = один ключ
// очереди независимо от регистра и формата слэшей.
function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

const DEFAULTS = {
  // 0.86: 50 -> 200. Восстановление снимка ставит пачку из RESTORE_CHUNK (80)
  // команд сразу; при потолке 50 первые результаты вытеснялись до того, как
  // их прочитают, и восстановление ложно падало по таймауту.
  maxResults: 200,     // храним последние 200 результатов
  maxQueue: 100,       // максимум команд в очереди на игру
  maxCodeLen: 200000,  // максимум символов кода одной команды (снимки читов большие)
  maxResultLen: 2000000, // 0.87/T-07: максимум символов JSON-результата (снимок MCenter большой игры: 4000 перем. ≈ 275 КБ, 20000 ≈ 0,9 МБ; прежние 400000 рвали снимок игры на 5000 перем.+перекл.)
  maxErrorLen: 2000,   // максимум символов текста ошибки
  maxPoll: 20,         // максимум команд за один опрос хука
  ttlMs: 60000,        // : неотданная команда старше TTL выбрасывается
  // 0.87: общий бюджет памяти под результаты (JSON-длина), см. setResult.
  maxResultsBytes: 16000000
};

function clampResult(v, maxLen) {
  if (v === undefined) return null;
  if (typeof v === 'string') {
    return v.length > maxLen ? v.slice(0, maxLen) + '…' : v;
  }
  let s;
  try { s = JSON.stringify(v); } catch (e) { s = String(v); }
  if (s === undefined) return null;
  if (s.length > maxLen) return s.slice(0, maxLen) + '…';
  try { return JSON.parse(s); } catch (e) { return s; }
}

class EvalMvQueue {
  constructor(opts) {
    const o = opts || {};
    this.maxResults = o.maxResults > 0 ? o.maxResults : DEFAULTS.maxResults;
    this.maxQueue = o.maxQueue > 0 ? o.maxQueue : DEFAULTS.maxQueue;
    this.maxCodeLen = o.maxCodeLen > 0 ? o.maxCodeLen : DEFAULTS.maxCodeLen;
    this.maxResultLen = o.maxResultLen > 0 ? o.maxResultLen : DEFAULTS.maxResultLen;
    this.maxErrorLen = o.maxErrorLen > 0 ? o.maxErrorLen : DEFAULTS.maxErrorLen;
    this.maxPoll = o.maxPoll > 0 ? o.maxPoll : DEFAULTS.maxPoll;
    this.ttlMs = o.ttlMs > 0 ? o.ttlMs : DEFAULTS.ttlMs;
    // 0.87: общий бюджет памяти под результаты (200 записей × 2 МБ = до 400 МБ
    // при прежнем коде). При превышении вытесняются самые старые записи.
    this.maxResultsBytes = o.maxResultsBytes > 0 ? o.maxResultsBytes : DEFAULTS.maxResultsBytes;
    this.seq = 0;
    this.queues = new Map();  // key -> [{id, code, t}]
    this.sent = new Map();    // id -> {gameExe, t} (отдано хуку, ждём результат)
    this.results = new Map(); // id -> {id, gameExe, ok, result|error, t, _bytes}
    this.resultsBytes = 0;
  }

  // Поставить команду в очередь. Бросает Error со свойством status (400/429).
  enqueue(gameExe, code) {
    if (!gameExe || !String(gameExe).trim()) {
      const e = new Error('нужен gameExe'); e.status = 400; throw e;
    }
    if (typeof code !== 'string' || !code.trim()) {
      const e = new Error('нужен code'); e.status = 400; throw e;
    }
    if (code.length > this.maxCodeLen) {
      const e = new Error('code длиннее ' + this.maxCodeLen + ' символов'); e.status = 400; throw e;
    }
    const key = normExe(gameExe);
    let q = this.queues.get(key);
    if (!q) {
      // : пустые/протухшие очереди не копим; не больше 200 игр в памяти.
      if (this.queues.size >= 200) {
        const nw = Date.now();
        for (const [k2, q2] of this.queues) {
          if (!q2.length || q2.every(c => (nw - c.t) > this.ttlMs)) this.queues.delete(k2);
        }
        while (this.queues.size >= 200) { this.queues.delete(this.queues.keys().next().value); }
      }
      q = []; this.queues.set(key, q);
    }
    // : протухшие команды (хук не отвечал) не должны забивать очередь.
    {
      const now = Date.now();
      while (q.length && (now - q[0].t) > this.ttlMs) q.shift();
    }
    if (q.length >= this.maxQueue) {
      const e = new Error('очередь команд переполнена (' + this.maxQueue + ')'); e.status = 429; throw e;
    }
    this.seq += 1;
    const entry = { id: 'ev-' + Date.now().toString(36) + '-' + this.seq, code: code, t: Date.now() };
    q.push(entry);
    return entry;
  }

  // Хук забирает накопившиеся команды своей игры; они переезжают в sent.
  poll(gameExe) {
    const key = normExe(gameExe);
    const q = this.queues.get(key);
    // sent без ответа (хук не запущен/умер) не должен расти
    // вечно — чистим записи старше 120 с и держим не больше 500.
    {
      const now = Date.now();
      for (const [id, v] of this.sent) { if (now - v.t > 120000) this.sent.delete(id); }
      while (this.sent.size > 500) { const f = this.sent.keys().next().value; this.sent.delete(f); }
    }
    if (!q || !q.length) return [];
    // : неотданные команды старше TTL выбрасываем и при опросе (раньше
    // протухшая команда исполнялась в игре после таймаута ожидания).
    const nowP = Date.now();
    const live = q.filter(c => (nowP - c.t) <= this.ttlMs);
    if (!live.length) { this.queues.delete(key); return []; }
    const take = live.slice(0, this.maxPoll);
    const rest = live.slice(this.maxPoll);
    for (const c of take) this.sent.set(c.id, { gameExe: gameExe, t: nowP });
    if (rest.length) this.queues.set(key, rest); else this.queues.delete(key);
    return take.map(c => ({ id: c.id, code: c.code }));
  }

  // Результат выполнения от хука. ok=false -> error, ok=true -> result.
  // 0.87: результат принимается ТОЛЬКО для id, реально выданного хуку
  // (poll → sent). Раньше можно было записать/подменить результат любого
  // id без токена (подделка результата + бесконечное заполнение памяти).
  setResult(msg) {
    const m = msg || {};
    const id = String(m.id || '');
    if (!id) { const e = new Error('нужен id'); e.status = 400; throw e; }
    const prev = this.sent.get(id);
    if (!prev) {
      const e = new Error('результат для неизвестного id (команда не выдавалась хуку): ' + id);
      e.status = 404;
      throw e;
    }
    const prevExe = normExe(prev.gameExe);
    if (m.gameExe && prevExe && normExe(m.gameExe) !== prevExe) {
      const e = new Error('id результата принадлежит другой игре');
      e.status = 409;
      throw e;
    }
    const ok = !!m.ok;
    const rec = { id: id, gameExe: prev.gameExe || m.gameExe || '', ok: ok, t: Date.now() };
    if (ok) rec.result = clampResult(m.result, this.maxResultLen);
    else rec.error = String(m.error == null ? 'ошибка выполнения' : m.error).slice(0, this.maxErrorLen);
    try { rec._bytes = JSON.stringify(rec.result !== undefined ? rec.result : rec.error || '').length + 64; } catch (e2) { rec._bytes = 64; }
    this.sent.delete(id);
    if (this.results.has(id)) {
      const old = this.results.get(id);
      this.resultsBytes -= (old && old._bytes) || 0;
      this.results.delete(id); // переставляем в конец
    }
    this.results.set(id, rec);
    this.resultsBytes += rec._bytes || 0;
    while (this.results.size > this.maxResults || (this.resultsBytes > this.maxResultsBytes && this.results.size > 1)) {
      const first = this.results.keys().next().value;
      const old2 = this.results.get(first);
      this.resultsBytes -= (old2 && old2._bytes) || 0;
      this.results.delete(first);
    }
    if (this.resultsBytes < 0) this.resultsBytes = 0;
    return rec;
  }

  // Результат по id; null — id неизвестен; {pending:true} — ещё ждём хук.
  getResult(id) {
    const key = String(id || '');
    if (this.results.has(key)) return this.results.get(key);
    if (this.sent.has(key)) return { id: key, pending: true };
    for (const q of this.queues.values()) {
      if (q.some(c => c.id === key)) return { id: key, pending: true };
    }
    return null;
  }

  pendingCount(gameExe) {
    const key = normExe(gameExe);
    const q = this.queues.get(key) || [];
    let sent = 0;
    for (const s of this.sent.values()) if (normExe(s.gameExe) === key) sent++;
    return { queued: q.length, sent: sent };
  }
}

// ============================================================
// Каталог читов MV/MZ (mvlang-меню). Поля сверены с реальными
// rpg_objects.js (MV) и rmmz_objects.js (MZ) (номера строк сверены с живыми играми):
//   _through / setThrough      — Game_CharacterBase (MV 6276/6771, MZ 6967/7475)
//   ConfigManager.alwaysDash   — rpg_managers.js 468 / rmmz_managers.js 431
//   _moveSpeed (база 4)        — Game_CharacterBase.initialize
//   distancePerFrame           — 2^realMoveSpeed()/256 (MV 6368, MZ 7062)
//   setHp/setMp/_hp/_mp/mhp/mmp— Game_BattlerBase (MV 2591/2596, MZ 3033/3038)
//   gainGold/gold              — Game_Party (MV 4939/4935, MZ 5594/5590)
//   changeExp/changeClass      — Game_Actor (MV 3877/3972, MZ 4512/4603)
//   canvasToMapX/Y,reserveTransfer,locate — Game_Map/Game_Player (both)
//
// toggle: { off: '<JS>' } — код выключения переключателя; code = включение.
// ВАЖНО: code/off — это ТЕЛО функции (new Function в хуке), поэтому
// результат возвращается через `return ...` (пресеты: return (function(){...})()).
// Честные ограничения:
//   * alwaysDash — поля _dash у Game_Player НЕТ: в MV/MZ есть _dashing
//     (пересчитывается каждый кадр в updateDashing) и ConfigManager.alwaysDash,
//     который читает isDashButtonPressed().
//   * godMode — это полное восстановление HP/MP (setHp(mhp)/setMp(mmp)),
//     а не неуязвимость: последующий урон снова снижает HP.
//   * speed ×5 — точное значение 4+log2(5); формула степени двойки проверена.
//   * job — экспериментальный: в MV changeClass(..., false) сбрасывает _level
//     и пересчитывает опыт заново (в MZ уровень пересчитывается по _exp).
// ============================================================
const MV_PRESETS = [
  {
    id: 'noclip',
    title: 'Noclip (сквозь стены)',
    desc: 'Проход сквозь тайлы и события: Game_CharacterBase.setThrough(true) -> _through = true (проверено в MV/MZ).',
    code: "return (function(){ $gamePlayer.setThrough(true); return 'through=' + $gamePlayer._through; })()",
    toggle: {
      off: "return (function(){ $gamePlayer.setThrough(false); return 'through=' + $gamePlayer._through; })()"
    }
  },
  {
    id: 'alwaysDash',
    title: 'Always Dash (бег без Shift)',
    desc: 'ConfigManager.alwaysDash = true — Game_Player.isDashButtonPressed() читает этот флаг (rpg_managers/rmmz_managers). Поля _dash нет, есть _dashing.',
    code: "return (function(){ ConfigManager.alwaysDash = true; return 'alwaysDash=' + ConfigManager.alwaysDash; })()",
    toggle: {
      off: "return (function(){ ConfigManager.alwaysDash = false; return 'alwaysDash=' + ConfigManager.alwaysDash; })()"
    }
  },
  {
    id: 'godMode',
    title: 'God Mode (полное HP/MP)',
    desc: 'Всем участникам партии: setHp(mhp)/setMp(mmp) (Game_BattlerBase, поля _hp/_mp). Это хил до максимума, не неуязвимость.',
    code: "return (function(){ $gameParty.members().forEach(function(a){ a.setHp(a.mhp); a.setMp(a.mmp); }); return $gameParty.members().map(function(a){ return a.name() + ':' + a.hp + '/' + a.mhp; }).join(', '); })()"
  },
  {
    id: 'gold999999',
    title: 'Золото +999999',
    desc: 'Game_Party.gainGold(999999); возвращает текущее золото ($gameParty.gold()) — проверено в MV/MZ.',
    code: "return (function(){ $gameParty.gainGold(999999); return $gameParty.gold(); })()"
  },
  {
    id: 'speed',
    title: 'Скорость ×5',
    desc: 'Скорость передвижения ×5: _moveSpeed = 4 + log2(5) ≈ 6.32 (база 4; distancePerFrame = 2^realMoveSpeed()/256 — проверено в MV/MZ).',
    code: "return (function(){ $gamePlayer._moveSpeed = 4 + Math.log(5) / Math.LN2; return 'moveSpeed=' + $gamePlayer._moveSpeed.toFixed(2); })()",
    toggle: {
      off: "return (function(){ $gamePlayer._moveSpeed = 4; return 'moveSpeed=' + $gamePlayer._moveSpeed; })()"
    }
  },
  {
    id: 'exp',
    title: 'Опыт: макс. уровень',
    desc: 'Всем участникам changeExp(99999999, false) — Game_Actor поднимает уровень до isMaxLevel() (проверено в MV/MZ).',
    code: "return (function(){ $gameParty.members().forEach(function(a){ a.changeExp(99999999, false); }); return $gameParty.members().map(function(a){ return a.name() + ' Lv' + a._level; }).join(', '); })()"
  },
  {
    id: 'job',
    title: 'Профессия: следующая',
    desc: 'Экспериментально: сменить класс на следующий из $dataClasses через Game_Actor.changeClass(id, false) (проверено в MV/MZ; в MV сбрасывает уровень).',
    code: "return (function(){ var out = []; $gameParty.members().forEach(function(a){ var n = $dataClasses.length - 1; var next = (a._classId % n) + 1; a.changeClass(next, false); out.push(a.name() + ':' + ($dataClasses[next] && $dataClasses[next].name)); }); return out.join(', '); })()"
  },
  {
    id: 'teleportOnClick',
    title: 'Телепорт по клику',
    desc: 'Клик мышью по карте -> перенос: Graphics.pageToCanvasX/Y -> $gameMap.canvasToMapX/Y -> $gamePlayer.reserveTransfer(mapId, x, y, dir, 0). Методы проверены в MV/MZ.',
    code: "return (function(){ if (window.__otTeleportClick) return 'уже включено'; var h = function(ev){ try { var x = Graphics.pageToCanvasX(ev.pageX); var y = Graphics.pageToCanvasY(ev.pageY); var mx = $gameMap.canvasToMapX(x); var my = $gameMap.canvasToMapY(y); $gamePlayer.reserveTransfer($gameMap.mapId(), mx, my, $gamePlayer.direction(), 0); } catch (e) {} }; window.__otTeleportClick = h; document.addEventListener('mousedown', h); return 'клик по карте = телепорт'; })()",
    toggle: {
      off: "return (function(){ if (window.__otTeleportClick) { document.removeEventListener('mousedown', window.__otTeleportClick); delete window.__otTeleportClick; } return 'выключено'; })()"
    }
  }
];

function findPreset(id) {
  for (const p of MV_PRESETS) if (p.id === id) return p;
  return null;
}

module.exports = { EvalMvQueue, MV_PRESETS, findPreset, normExe, DEFAULTS };
