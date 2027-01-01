'use strict';
// ============================================================
// Тесты «Читов» RGSS (mkxp-z):
//   1) server/cheatrgss.js — экспорт, генераторы Ruby-кода snapshot/act:
//      непустые строки, ключевые маркеры ($game_switches/$game_variables/
//      $game_party/...), баланс begin/end и скобок (свой мини-сканер Ruby
//      без строк/комментариев), отсутствие падений на пустых/битых args;
//   2) hooks/rgss/ot_hook.rb — читается как текст, содержит маркеры
//      eval-потока (ot_eval_thread, /api/game/commands, commands/result,
//      TOPLEVEL_BINDING), блок между маркерами сбалансирован, старый
//      функционал (OT_CHEAT_FILE, eval(cmd), мост/перевод) на месте.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cheat = require('../server/cheatrgss');

const ROOT = path.join(__dirname, '..');

// --- мини-сканер Ruby: баланс begin/end и скобок -----------
// Вырезает строки ('...'/"...") и комментарии (# до конца строки), затем
// считает открывающие ключевые слова (begin/case/do/def/module/class —
// всегда; if/unless/while/until/for — только в начале оператора: модификатор
// `x if y` блок не открывает) против end. `.class`/`:class` — не ключевое
// слово (вызов метода/символ), пропускаем.
function stripRuby(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < n) {
        const c = src[i];
        if (c === '\\') { i += 2; continue; }
        if (q === '"' && c === '#' && src[i + 1] === '{') {
          let d = 1; i += 2;
          while (i < n && d > 0) {
            if (src[i] === '{') d++;
            else if (src[i] === '}') d--;
            i++;
          }
          continue;
        }
        if (c === q) { i++; break; }
        i++;
      }
      out += ' ';
      continue;
    }
    if (ch === '#') { while (i < n && src[i] !== '\n') i++; continue; }
    out += ch;
    i++;
  }
  return out;
}

function rubyBalance(src) {
  const s = stripRuby(src);
  const re = /[A-Za-z_][A-Za-z0-9_]*/g;
  const OPEN_ALWAYS = new Set(['begin', 'case', 'do', 'def', 'module', 'class']);
  const OPEN_STMT = new Set(['if', 'unless', 'while', 'until', 'for']);
  let depth = 0, min = 0, m;
  while ((m = re.exec(s)) !== null) {
    const w = m[0];
    let j = m.index - 1;
    while (j >= 0 && (s[j] === ' ' || s[j] === '\t' || s[j] === '\r')) j--;
    const prev = j >= 0 ? s[j] : '\n';
    if (prev === '.' || prev === ':') continue;      // .class / :class
    const stmt = prev === '\n' || prev === ';';
    if (OPEN_ALWAYS.has(w) || (OPEN_STMT.has(w) && stmt)) depth++;
    else if (w === 'end') { depth--; if (depth < min) min = depth; }
  }
  const br = { '(': 0, '[': 0, '{': 0 };
  const cl = { ')': '(', ']': '[', '}': '{' };
  for (const c of s) {
    if (br[c] !== undefined) br[c]++;
    else if (cl[c]) br[cl[c]]--;
  }
  return { depth: depth, min: min, br: br };
}

function assertRubyBalanced(name, code) {
  const r = rubyBalance(code);
  assert.strictEqual(r.depth, 0, name + ': begin/end не сбалансированы (depth=' + r.depth + ')');
  assert.ok(r.min >= 0, name + ': лишний end (min=' + r.min + ')');
  assert.strictEqual(r.br['('], 0, name + ': несбалансированные ( )');
  assert.strictEqual(r.br['['], 0, name + ': несбалансированные [ ]');
  assert.strictEqual(r.br['{'], 0, name + ': несбалансированные { }');
}

// ============================================================
// 1. Экспорт модуля
// ============================================================
assert.strictEqual(typeof cheat.snapshotCode, 'function', 'экспорт snapshotCode — функция');
assert.strictEqual(typeof cheat.actCode, 'function', 'экспорт actCode — функция');
assert.ok(Array.isArray(cheat.ACTS), 'экспорт ACTS — массив');
assert.ok(cheat.ACTS.length >= 20, 'ACTS: действий не меньше 20 (сейчас ' + cheat.ACTS.length + ')');
cheat.ACTS.forEach(a => assert.strictEqual(typeof a, 'string', 'ACTS: имя действия — строка: ' + a));
assert.strictEqual(new Set(cheat.ACTS).size, cheat.ACTS.length, 'ACTS: без дублей');

// Все act из контракта docs/CHEATS-PLAN.md (подмножество для RGSS).
const CONTRACT_ACTS = [
  'switch.set', 'var.set', 'item.set', 'item.gain', 'actor.set', 'actor.party',
  'gold.set', 'gold.gain', 'map.tp', 'map.tpEvent', 'map.toggleAllSelfSwitch',
  'map.toggleAllConditions', 'common.run', 'scene.push', 'scene.pop', 'fix',
  'enable', 'god', 'quick', 'speed', 'moveSpeedAdd', 'expMult', 'fontSize',
  'alwaysSpeedUp', 'autosave', 'saveNow', 'lock.apply', 'lock.release',
  'doc.get', 'doc.apply'
];
for (const a of CONTRACT_ACTS) {
  assert.ok(cheat.ACTS.includes(a), 'ACTS: нет действия контракта ' + a);
}
// Неизвестный act не роняет и честно говорит not supported.
{
  const c = cheat.actCode('nope.unknown', {});
  assert.strictEqual(typeof c, 'string', 'неизвестный act: строка');
  assert.ok(c.includes('not supported'), 'неизвестный act: сообщение not supported');
  assertRubyBalanced('неизвестный act', c);
  assert.strictEqual(typeof cheat.actCode('switch.set', null), 'string', 'args=null не роняет');
  assert.strictEqual(typeof cheat.actCode('switch.set'), 'string', 'args=undefined не роняет');
  assert.strictEqual(typeof cheat.actCode(null, null), 'string', 'act=null не роняет');
}

// ============================================================
// 2. snapshotCode: маркеры и баланс
// ============================================================
{
  const snap = cheat.snapshotCode();
  assert.strictEqual(typeof snap, 'string', 'snapshotCode() — строка');
  assert.ok(snap.length > 1000, 'snapshotCode(): непустая (' + snap.length + ' символов)');
  assert.ok(snap.length < 20000, 'snapshotCode(): короче maxCodeLen очереди (20000), сейчас ' + snap.length);
  assert.ok(!snap.includes('TOPLEVEL_BINDING'), 'snapshot: binding задаёт хук, не код');
  assert.ok(/^\(lambda do/.test(snap), 'snapshot: (lambda do ... end).call — изоляция локальных переменных');
  assert.ok(snap.trim().endsWith(').call'), 'snapshot: заканчивается .call');

  // Ключевые маркеры RGSS-объектов.
  const markers = [
    '$game_party', '$game_switches', '$game_variables', '$game_map', '$game_player',
    '$game_actors', '$data_items', '$data_weapons', '$data_armors', '$data_classes',
    '$data_actors', '$data_common_events', '$data_mapinfos', '$data_system',
    "'rgss'", "'gold'", "'playtime'", "'mapId'", "'mapName'", "'player'", "'mapW'", "'mapH'",
    "'items'", "'weapons'", "'armors'", "'switches'", "'variables'", "'actors'",
    "'classes'", "'commonEvents'", "'maps'", "'mapEvents'", "'flags'", "'speed'",
    "'id'", "'name'", "'desc'", "'count'", "'nickname'", "'classId'", "'className'",
    "'level'", "'exp'", "'hp'", "'mhp'", "'mp'", "'mmp'", "'tp'", "'mtp'", "'inParty'",
    "'noclip'", "'mult'", "'moveSpeedAdd'", "'expMult'", "'fontSize'", "'alwaysSpeedUp'",
    "'len'", "'x'", "'y'", "'v'"
  ];
  for (const mk of markers) {
    assert.ok(snap.includes(mk), 'snapshot: нет маркера ' + mk);
  }
  // Методы-источники данных (XP/VX/Ace-варианты).
  for (const mth of ['.gold', '.item_number', '.map_id', '.width', '.height',
    '.through', 'respond_to?', 'instance_variable_get(:@event)', 'max_tp', '.item_number']) {
    assert.ok(snap.includes(mth), 'snapshot: нет обращения ' + mth);
  }
  // Всё в защите: каждое поле — в begin/rescue, внешний rescue возвращает engine.
  assert.ok(snap.includes('rescue Exception'), 'snapshot: есть rescue Exception');
  assert.ok(/rescue Exception => e\n\s+\{ 'engine' => 'rgss', 'error' =>/.test(snap),
    'snapshot: внешний rescue возвращает { engine: rgss, error }');
  // Ограничители размера: гигантские наборы данных не рвут лимит результата.
  for (const cap of ['_pack.call($data_items, 1500)', '_pack.call($data_weapons, 800)',
    '_pack.call($data_armors, 800)', '_i <= 1500', 'break if _arr.size >= maxn']) {
    assert.ok(snap.includes(cap), 'snapshot: нет ограничителя ' + cap);
  }
  assertRubyBalanced('snapshotCode', snap);
  // Повторный вызов возвращает тот же текст (константа, не пересборка).
  assert.strictEqual(cheat.snapshotCode(), snap, 'snapshotCode(): стабильный результат');
}

// ============================================================
// 3. Все act из ACTS: строка, маркеры, баланс
// ============================================================
for (const act of cheat.ACTS) {
  const code = cheat.actCode(act, {});
  assert.strictEqual(typeof code, 'string', act + ': actCode — строка');
  assert.ok(code.length > 40, act + ': код не пустой');
  assert.ok(code.length < 20000, act + ': короче maxCodeLen (20000)');
  assert.ok(/^\(lambda do/.test(code), act + ': (lambda do ... end).call');
  assert.ok(code.trim().endsWith(').call'), act + ': заканчивается .call');
  assert.ok(code.includes('begin'), act + ': есть begin');
  assert.ok(code.includes('rescue Exception'), act + ': есть rescue Exception');
  assertRubyBalanced(act, code);
}

// ============================================================
// 4. Семантика конкретных действий (маркеры Ruby-кода)
// ============================================================
function has(act, args, ...subs) {
  const code = cheat.actCode(act, args);
  assertRubyBalanced(act + ' ' + JSON.stringify(args), code);
  for (const s of subs) assert.ok(code.includes(s), act + ': нет ' + s + ' в коде');
  return code;
}

// switch.set: присваивание по id, true/false.
{
  const c = has('switch.set', { id: 7, v: true }, '$game_switches[7] = true');
  assert.ok(c.includes('switch[7]'), 'switch.set: сообщение с id');
  has('switch.set', { id: 7, v: false }, '$game_switches[7] = false');
  has('switch.set', { id: '5', v: '1' }, '$game_switches[5] = true');
  has('switch.set', {}, '$game_switches[1] = false');
}
// var.set: значение + приведение строки к числу по текущему типу.
{
  has('var.set', { id: 3, v: 123 }, '$game_variables[3] = _nv', '_nv = 123');
  has('var.set', { id: 3, v: 'hello' }, "_nv = 'hello'");
  has('var.set', { id: 3, v: true }, '_nv = true');
  has('var.set', { id: 3, v: null }, '_nv = nil');
  has('var.set', { id: 3, v: 1.5 }, '_nv = 1.5');
  // приведение только если переменная уже числовая
  const c = cheat.actCode('var.set', { id: 3, v: '42' });
  assert.ok(c.includes('Integer(_nv)') && c.includes('Float(_nv)'), 'var.set: приведение строки к числу');
  // экранирование апострофа и обратного слэша в строке Ruby
  const q = cheat.actCode('var.set', { id: 3, v: "a'b\\c" });
  assert.ok(q.includes("'a\\'b\\\\c'"), 'var.set: экранирование кавычки/бэкслэша');
  assertRubyBalanced('var.set (escape)', q);
}
// item.set / item.gain: вид -> $data_items/$data_weapons/$data_armors.
{
  has('item.set', { kind: 'item', id: 4, n: 99 }, '$data_items', '_n = 99', '$game_party.item_number', '$game_party.gain_item(_it, _n - _cur)');
  has('item.set', { kind: 'weapon', id: 5, n: 2 }, '$data_weapons', '_n = 2');
  has('item.set', { kind: 'armor', id: 9, n: 0 }, '$data_armors', '_n = 0');
  has('item.gain', { kind: 'item', id: 1, n: 10 }, '$data_items', '$game_party.gain_item(_it, _n)');
  has('item.gain', { kind: 'weapon', id: 2, n: -1 }, '$data_weapons', '_n = -1');
  // отрицательное количество для set клампится к 0
  has('item.set', { kind: 'item', id: 1, n: -5 }, '_n = 0');
}
// actor.set: поля.
{
  has('actor.set', { id: 2, field: 'name', v: 'Герой' }, '$game_actors[2]', '$data_actors[2]', 'instance_variable_set(:@name', "actor[2].name = ");
  has('actor.set', { id: 2, field: 'nickname', v: 'Н' }, 'instance_variable_set(:@nickname', 'actor[2].nickname');
  has('actor.set', { id: 2, field: 'desc', v: 'd' }, 'instance_variable_set(:@description', '.description = _nv', 'actor[2].desc');
  has('actor.set', { id: 2, field: 'classId', v: 4 }, 'change_class(_cid', '@class_id', 'actor[2].classId');
  has('actor.set', { id: 2, field: 'level', v: 50 }, '_lv = 50', 'change_level', '@level', 'actor[2].level');
  has('actor.set', { id: 2, field: 'level', v: 0 }, '_lv = 1', '_lv = 1 if _lv < 1');
  has('actor.set', { id: 2, field: 'exp', v: 1000 }, '_ex = 1000', 'change_exp(_ex', '@exp', 'actor[2].exp');
  has('actor.set', { id: 2, field: 'exp', v: -1 }, '_ex = 0');
  has('actor.set', { id: 2, field: 'hp', v: 9999 }, '_val = 9999', '.mhp', '_a.hp = _val', 'instance_variable_set(:@hp');
  has('actor.set', { id: 2, field: 'mp', v: 30 }, '.mmp', '_a.mp = _val', 'instance_variable_set(:@mp');
  has('actor.set', { id: 2, field: 'tp', v: 100 }, 'max_tp', '_a.tp = _val');
  has('actor.set', { id: 2, field: 'hp', v: -7 }, '_val = 0', '_val = 0 if _val < 0');
  // неизвестное поле — честное сообщение, не исключение генератора
  const unk = cheat.actCode('actor.set', { id: 2, field: 'zzz', v: 1 });
  assert.ok(unk.includes('неизвестное поле'), 'actor.set: неизвестное поле -> сообщение');
  assertRubyBalanced('actor.set unknown', unk);
}
// actor.party: add_actor/remove_actor + проверка состава.
{
  has('actor.party', { id: 4, inTeam: true }, '_in = true', '$game_party.add_actor(_id)', '$game_party.members.map', 'inParty=');
  has('actor.party', { id: 4, inTeam: false }, '_in = false', '$game_party.remove_actor(_id)');
  has('actor.party', { id: 4, inTeam: true }, '$game_party.actors', 'instance_variable_get(:@actors)');
}
// gold.set / gold.gain.
{
  has('gold.set', { v: 500 }, '_v = 500', '$game_party.gold = _v', 'gain_gold(_v - _cur)', 'instance_variable_set(:@gold, _v)');
  has('gold.set', { v: -10 }, '_v = 0');
  has('gold.gain', { n: 100 }, '$game_party.gain_gold(_n)', '_n = 100');
  has('gold.gain', { n: -100 }, '_n = -100');
}
// map.tp / map.tpEvent: reserve_transfer (4 и 3 аргумента) + moveto.
{
  has('map.tp', { x: 12, y: 34 }, '_x = 12', '_y = 34', '$game_player.reserve_transfer(_m0, _tx, _ty, 0)',
    '$game_player.reserve_transfer(_m0, _tx, _ty)', '$game_player.moveto(_tx, _ty)', '$game_map.map_id');
  has('map.tp', { x: 1, y: 2, mapId: 3 }, '_m = 3');
  has('map.tpEvent', { id: 6 }, '_eid = 6', '$game_map.events', '_ev = _evs[_eid]', 'reserve_transfer');
}
// map.toggleAllSelfSwitch / toggleAllConditions: self-switch'и всех событий.
{
  has('map.toggleAllSelfSwitch', {}, '$game_self_switches', '_key = [_mid, _eid, _ch]',
    "_chans = ['A', 'B', 'C', 'D']", 'need_refresh = true');
  has('map.toggleAllConditions', {}, '_chans = [' + "'A'" + ']', '$game_self_switches', '_gs[_key] = !_cur');
  const c = cheat.actCode('map.toggleAllConditions', {});
  assert.ok(!c.includes("'B'") && !c.includes("'C'") && !c.includes("'D'"), 'toggleAllConditions: только канал A');
  const all = cheat.actCode('map.toggleAllSelfSwitch', {});
  assert.ok(all.includes("'A'") && all.includes("'B'") && all.includes("'C'") && all.includes("'D'"), 'toggleAllSelfSwitch: каналы A-D');
}
// common.run.
{
  has('common.run', { id: 8 }, '$game_temp.reserve_common_event(_id)', '$game_temp.common_event_id = _id', '_id = 8');
}
// scene.push: имена -> классы; SceneManager.call (Ace) + $scene= (XP/VX).
{
  has('scene.push', { name: 'Status' }, "_cands = ['Scene_Status']", 'SceneManager.call', '$scene = _k.new(*_av)', 'Object.const_defined?');
  has('scene.push', { name: 'Equip' }, "_cands = ['Scene_Equip']");
  has('scene.push', { name: 'Skill' }, "_cands = ['Scene_Skill']", '_argvs = [[], [0], [0, 0]]');
  has('scene.push', { name: 'Item' }, "_cands = ['Scene_Item']");
  has('scene.push', { name: 'Menu' }, "_cands = ['Scene_Menu']");
  has('scene.push', { name: 'Save' }, "_cands = ['Scene_Save', 'Scene_File']", '[true]', '[false, true, false]');
  has('scene.push', { name: 'Load' }, "_cands = ['Scene_Load', 'Scene_File']", '[false]', '[true, false, false]');
  has('scene.push', { name: 'Options' }, "_cands = ['Scene_Options']");
  has('scene.push', { name: 'Debug' }, "_cands = ['Scene_Debug']");
  // неизвестное имя: fallback на Scene_<Name> и честное «нет класса»
  has('scene.push', { name: 'Shop' }, "_cands = ['Scene_Shop']", 'нет класса');
  const c = cheat.actCode('scene.push', { name: 'Status' });
  assert.ok(c.includes('нет класса'), 'scene.push: есть фолбэк «нет класса»');
  assert.ok(c.includes('rescue Exception'), 'scene.push: конструктор в rescue (разные аргументы движков)');
}
// scene.pop -> Scene_Map (goto для Ace / $scene= для XP/VX).
{
  has('scene.pop', {}, "Object.const_defined?(:Scene_Map)", 'SceneManager.goto(_k)', '$scene = _k.new', "'scene = Scene_Map'");
}
// fix: все имена контракта.
{
  has('fix', { name: 'erasePicture' }, '$game_screen.clear_pictures', '.erase', 'erasePicture');
  has('fix', { name: 'clearEvent' }, '$game_map.interpreter', '_ip.clear', 'instance_variable_set(:@list, [])');
  has('fix', { name: 'clearMoveRoute' }, 'force_move_route', 'RPG::MoveRoute.new', 'move_route_forcing');
  has('fix', { name: 'closeWindow' }, '$game_message.clear', 'message_window_showing = false');
  has('fix', { name: 'gotoTitle' }, "_cands = ['Scene_Title']");
  has('fix', { name: 'gotoMap' }, "_cands = ['Scene_Map']");
  has('fix', { name: 'fadeInScreen' }, 'start_fadein(30)', 'Graphics.fadein(30)');
  has('fix', { name: 'fixCrash' }, '$game_message.clear', '$game_player.refresh', 'Graphics.frame_reset');
  const unk = cheat.actCode('fix', { name: 'zzz' });
  assert.ok(unk.includes('неизвестное действие'), 'fix: неизвестное имя -> сообщение');
  assertRubyBalanced('fix unknown', unk);
}
// enable: noclip (through) поддержан, остальное — честно not supported.
{
  has('enable', { name: 'noclip', on: true }, '_v = true', '$game_player.through = _v', 'instance_variable_set(:@through, _v)', 'noclip = ');
  has('enable', { name: 'noclip', on: false }, '_v = false');
  for (const nm of ['alwaysDash', 'encounter', 'menu', 'save', 'formation', 'followers']) {
    const c = cheat.actCode('enable', { name: nm, on: true });
    assert.ok(c.includes('not supported'), 'enable.' + nm + ': not supported');
    assertRubyBalanced('enable ' + nm, c);
  }
}
// god: hp/mp/tp по участникам партии, max/value, одноразовый.
{
  has('god', { mode: 'hp', on: true, value: 0, max: true }, "'hp'", '_a.mhp.to_i', '_a.hp = _t', 'instance_variable_set(:@hp, _t)', '$game_party.members', '$game_party.actors');
  has('god', { mode: 'hp', on: true, value: 500, max: false }, '_val = 500', '_max = false');
  has('god', { mode: 'mp', on: true, value: 10, max: false }, "'mp'", '_a.mmp.to_i', '_a.mp = _t');
  has('god', { mode: 'tp', on: true, value: 100, max: true }, "'tp'", '_a.max_tp.to_i', '_a.tp = _t');
  has('god', { mode: 'hp', on: false }, "'god: off");
}
// quick: все имена контракта.
{
  has('quick', { name: 'recoverParty' }, '_a.mhp.to_i', '_a.mmp.to_i', '_a.max_tp.to_i', 'recoverParty: ');
  has('quick', { name: 'partyHp1' }, "_set.call(_a, 'hp', 1)");
  has('quick', { name: 'partyHp0' }, "_set.call(_a, 'hp', 0)");
  has('quick', { name: 'lose' }, "_set.call(_a, 'hp', 0)", 'battle_result = 2');
  has('quick', { name: 'enemyHp1' }, "_set.call(_e, 'hp', 1)", '$game_troop.members', '$game_troop.enemies', 'enemyHp1: ');
  has('quick', { name: 'enemyHpMax' }, "_set.call(_e, 'hp', _e.mhp.to_i)");
  has('quick', { name: 'win' }, "_set.call(_e, 'hp', 0)", 'battle_result = 0');
  has('quick', { name: 'escape' }, 'battle_result = 1', 'BattleManager.process_escape');
  const unk = cheat.actCode('quick', { name: 'zzz' });
  assert.ok(unk.includes('неизвестное действие'), 'quick: неизвестное имя -> сообщение');
}
// speed/moveSpeedAdd/expMult/fontSize/alwaysSpeedUp: $ot_speed + move_speed.
{
  has('speed', { mult: 2 }, '$ot_speed', "'mult'", 'move_speed = _ns', '_ns = 4.0 + Math.log(_m)', 'instance_variable_set(:@move_speed, _ns)');
  has('speed', { mult: 0 }, '_m = 1.0');
  has('speed', {}, '_m = 1');
  has('moveSpeedAdd', { n: 2 }, "'moveSpeedAdd'", '_ns = 4 + _add', '_add = 2', 'move_speed = _ns');
  has('expMult', { n: 3 }, "'expMult'", 'Game_Actor', 'gain_exp', 'alias_method :__ot_orig_gain_exp, :gain_exp');
  has('expMult', {}, '_em = 1');
  has('fontSize', { n: 120 }, "'fontSize'", 'OpenTranslatorLiveFont.set_pct(_fs)');
  has('alwaysSpeedUp', { on: true }, "'alwaysSpeedUp'", 'not supported');
}
// doc.get / doc.apply / lock / autosave / saveNow: честные ответы.
{
  for (const wh of ['system', 'screen', 'party', 'player', 'map', 'temp', 'message']) {
    const c = has('doc.get', { which: wh }, '$game_' + wh,
      "when '" + wh + "' then _obj = $game_" + wh, 'JSON.generate', '_dump');
    assert.ok(c.includes('_dump.call(_obj'), 'doc.get ' + wh + ': рекурсивный дамп');
    assert.ok(c.includes("'{}'"), 'doc.get ' + wh + ': фолбэк {}');
  }
  has('doc.get', {}, 'else _obj = nil', "'null'");
  assert.ok(cheat.actCode('doc.apply', { which: 'party', json: '{}' }).includes('not supported'), 'doc.apply: not supported');
  assert.ok(cheat.actCode('lock.apply', { kind: 'switches', values: {} }).includes('not supported'), 'lock.apply: not supported');
  assert.ok(cheat.actCode('lock.release', { kind: 'switches' }).includes('not supported'), 'lock.release: not supported');
  assert.ok(cheat.actCode('autosave', { enable: true, min: 5 }).includes('not supported'), 'autosave: not supported');
  assert.ok(cheat.actCode('saveNow', {}).includes('not supported'), 'saveNow: not supported');
}
// args может прийти вложенным: {act, args:{id,v}}.
{
  const c = cheat.actCode('switch.set', { gameExe: 'C:/g/Game.exe', act: 'switch.set', args: { id: 9, v: true } });
  assert.ok(c.includes('$game_switches[9] = true'), 'вложенный args: id/v подхвачены');
}

// ============================================================
// 5. hooks/rgss/ot_hook.rb: маркеры eval-потока и баланс блока
// ============================================================
{
  const hookPath = path.join(ROOT, 'hooks', 'rgss', 'ot_hook.rb');
  const rb = fs.readFileSync(hookPath, 'utf8');
  assert.ok(rb.length > 35000, 'ot_hook.rb: файл читается целиком (' + rb.length + ' символов)');

  // Новый eval-поток.
  const hookMarkers = [
    'ot_eval_thread',                 // маркер блока (задача)
    'OpenTranslatorEval',             // модуль очереди
    'OpenTranslatorEval.start',       // запуск потока
    'OpenTranslatorBridge.bridge_request', // переиспользование моста
    'def self.bridge_request',        // универсальный GET/POST к мосту (Net::HTTP)
    '/api/game/commands',             // опрос очереди
    '/api/game/commands/result',      // отправка результата
    'TOPLEVEL_BINDING',               // eval в top-level игре
    'URI.encode_www_form_component',
    "'commands'",
    "'result'",
    'Thread.new do',
    'sleep 0.4',
    'poll_once',
    'run_code',
    'json_safe'
  ];
  for (const mk of hookMarkers) {
    assert.ok(rb.includes(mk), 'ot_hook.rb: нет маркера eval-потока ' + mk);
  }
  // Команды: id/gameExe/ok/result|error в payload.
  assert.ok(rb.includes("'id' => c['id'].to_s"), 'ot_hook.rb: id команды в payload');
  assert.ok(rb.includes("'gameExe' => OpenTranslatorBridge::GAME_EXE"), 'ot_hook.rb: gameExe в payload');
  assert.ok(rb.includes("payload['ok'] = true"), 'ot_hook.rb: ok:true в payload');
  assert.ok(rb.includes("payload['error'] = val.to_s"), 'ot_hook.rb: error в payload');

  // Старый функционал не сломан.
  for (const mk of ['OT_CHEAT_FILE', 'OpenTranslatorCheats.start', 'CHEAT_FILE', 'eval(cmd)',
    '/api/game/translate', 'ensure_bridge', 'ping_bridge', 'OpenTranslatorKeys',
    'OpenTranslatorPatch', 'OpenTranslatorLiveFont', 'OT_OVERLAY', '/api/overlay/push',
    'mapper_run', '/api/mapper', 'hello']) {
    assert.ok(rb.includes(mk), 'ot_hook.rb: утерян старый маркер ' + mk);
  }
  assert.ok(/eval\(cmd\)/.test(rb), 'ot_hook.rb: Cheats по-прежнему через eval(cmd)');
  assert.ok(/eval\(code\.to_s, bnd\)/.test(rb), 'ot_hook.rb: очередь исполняет код через eval(code, binding)');

  // Поток запускается после старта наблюдения CHEAT_FILE и до автозапуска моста.
  const iCheat = rb.indexOf('OpenTranslatorCheats.start');
  const iEval = rb.indexOf('OpenTranslatorEval.start');
  const iBridge = rb.indexOf('def self.ensure_bridge');
  assert.ok(iCheat > 0 && iEval > iCheat, 'ot_hook.rb: eval-поток стартует после OpenTranslatorCheats.start');
  assert.ok(iBridge > iEval, 'ot_hook.rb: запуск eval-потока встроен рядом с CHEAT_FILE, до ensure_bridge');
  // Запуск обёрнут в begin/rescue (ошибка Ruby-метода не роняет загрузку хука).
  const startChunk = rb.slice(iEval - 80, iEval + 60);
  assert.ok(/begin\s+OpenTranslatorEval\.start\s+rescue StandardError\s+end/.test(startChunk),
    'ot_hook.rb: OpenTranslatorEval.start обёрнут в begin/rescue (фрагмент: ' + JSON.stringify(startChunk) + ')');

  // Блок между маркерами сбалансирован по begin/end и скобкам.
  const START_M = '# --- eval-мост (ot_eval_thread): начало ---';
  const END_M = '# --- eval-мост (ot_eval_thread): конец ---';
  const a = rb.indexOf(START_M);
  const b = rb.indexOf(END_M);
  assert.ok(a > 0 && b > a, 'ot_hook.rb: маркеры блока eval-моста на месте');
  const block = rb.slice(a, b);
  assert.ok(block.length > 2000, 'ot_hook.rb: блок eval-моста не пустой (' + block.length + ')');
  assertRubyBalanced('ot_hook.rb: блок eval-моста', block);
  // В блоке: модуль очереди, поток, rescue Exception (ловит SyntaxError).
  assert.ok(/module OpenTranslatorEval/.test(block), 'блок: module OpenTranslatorEval');
  assert.ok(/Thread\.new do/.test(block), 'блок: Thread.new do');
  assert.ok(/loop do/.test(block), 'блок: loop do');
  assert.ok(/rescue Exception => e/.test(block), 'блок: rescue Exception (SyntaxError не валит поток)');
  assert.ok(/rescue StandardError/.test(block), 'блок: rescue StandardError у HTTP-вызовов');
  assert.ok(/http\.open_timeout = 2/.test(block) && /http\.read_timeout = 2/.test(block),
    'блок: короткие таймауты HTTP (2 с) — GVL не блокируется надолго');
  // eval-поток стартует один раз (@started).
  assert.ok(/@started = false/.test(block) && /return false if @started/.test(block), 'блок: защита от повторного запуска');
  // Никаких новых require (net/http, json, uri уже подключены в хуке).
  const requiresInBlock = block.match(/^\s*require\s+/gm) || [];
  assert.strictEqual(requiresInBlock.length, 0, 'блок: без новых require (зависимостей не добавляем)');
}

console.log('cheatrgss.test.js: юнит-проверки OK');

// ============================================================
// 6. HTTP-интеграция /api/cheat/state и /api/cheat/act через
//    eval-очередь с фейковым RGSS-хуком: Ruby не запускаем, но
//    проверяем, что сервер кладёт в очередь именно наши коды
//    (snapshotCode/actCode), а ответ хука возвращает клиенту.
// ============================================================
const os = require('os');
const http = require('http');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-cheatrgss-'));
// exe «rgss»-игры: эвристика cheatEngineOf смотрит Data/Scripts.rvdata2
const gameDir = path.join(tmp, 'GameRGSS');
fs.mkdirSync(path.join(gameDir, 'Data'), { recursive: true });
fs.writeFileSync(path.join(gameDir, 'Data', 'Scripts.rvdata2'), 'x');
const exePath = path.join(gameDir, 'Game.exe');
fs.writeFileSync(exePath, '');

const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  cheatsDir: path.join(tmp, 'cheats'),
  publicDir: path.join(ROOT, 'public'),
  fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
});

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, json: JSON.parse(acc) }); }
        catch (e) { resolve({ code: res.statusCode, text: acc }); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

// Забрать команды из очереди так, как это делает RGSS-хук (GET раз в ~1.5 с).
async function hookPoll(port, exe, tries) {
  for (let i = 0; i < (tries || 60); i++) {
    const r = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(exe));
    const cmds = (r.json && r.json.commands) || [];
    if (cmds.length) return cmds;
    await new Promise(res => setTimeout(res, 50));
  }
  return [];
}

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  let exitCode = 1;
  try {
    // --- 6.1 /api/cheat/state: сервер ставит snapshotCode в очередь ---
    const stateP = req(port, 'GET', '/api/cheat/state?gameExe=' + encodeURIComponent(exePath));
    const cmds = await hookPoll(port, exePath);
    assert.strictEqual(cmds.length, 1, 'state: сервер поставил ровно одну команду снимка');
    assert.strictEqual(cmds[0].code, cheat.snapshotCode(), 'state: в очередь ушёл snapshotCode()');
    assertRubyBalanced('очередь: snapshot', cmds[0].code);
    const fakeSnap = {
      engine: 'rgss', gold: 123, playtime: 60, mapId: 1, mapName: 'Test', player: { x: 2, y: 3 },
      mapW: 20, mapH: 15,
      items: [{ id: 1, name: 'Potion', desc: '', count: 3 }],
      weapons: [], armors: [],
      switches: [{ id: 1, name: 'S1', v: true }], variables: [{ id: 1, name: 'V1', v: 5 }],
      actors: [{ id: 1, name: 'Hero', nickname: '', desc: '', classId: 1, className: 'Fighter',
        level: 1, exp: 0, hp: 10, mhp: 10, mp: 5, mmp: 5, tp: 0, mtp: 0, inParty: true }],
      classes: [{ id: 1, name: 'Fighter' }], commonEvents: [], maps: [{ id: 1, name: 'Test' }],
      mapEvents: [{ id: 1, name: 'EV001', x: 1, y: 1 }],
      flags: { noclip: false, alwaysDash: false, encounter: false, menu: false, save: false,
        formation: false, followers: false, unlockEquip: false, unlockChoice: false, clickToMove: false, mouseTeleport: false },
      speed: { mult: 1, moveSpeedAdd: 0, expMult: 1, fontSize: 100, alwaysSpeedUp: false }, pass: []
    };
    const resPost = await req(port, 'POST', '/api/game/commands/result',
      { id: cmds[0].id, gameExe: exePath, ok: true, result: fakeSnap });
    assert.strictEqual(resPost.code, 200, 'state: результат хука принят');
    const st = await stateP;
    assert.strictEqual(st.code, 200, 'state: HTTP 200');
    assert.strictEqual(st.json.ok, true, 'state: ok:true');
    assert.strictEqual(st.json.engine, 'rgss', 'state: engine=rgss');
    assert.deepStrictEqual(st.json.snapshot, fakeSnap, 'state: snapshot дошёл до клиента без искажений');

    // --- 6.2 /api/cheat/act: switch.set -> в очередь уходит наш Ruby-код ---
    const actP = req(port, 'POST', '/api/cheat/act',
      { confirm: true,  gameExe: exePath, act: 'switch.set', id: 7, v: true });
    const cmds2 = await hookPoll(port, exePath);
    assert.strictEqual(cmds2.length, 1, 'act: одна команда в очереди');
    assert.strictEqual(cmds2[0].code, cheat.actCode('switch.set', { id: 7, v: true }),
      'act: в очередь ушёл actCode(switch.set)');
    assert.ok(cmds2[0].code.includes('$game_switches[7] = true'), 'act: код содержит присваивание переключателя');
    await req(port, 'POST', '/api/game/commands/result',
      { id: cmds2[0].id, gameExe: exePath, ok: true, result: 'switch[7] = true' });
    const act = await actP;
    assert.strictEqual(act.json.ok, true, 'act: ok:true');
    assert.strictEqual(act.json.result, 'switch[7] = true', 'act: сообщение хука вернулось клиенту');

    // --- 6.3 ошибка исполнения от хука -> ok:false + error ---
    const badP = req(port, 'POST', '/api/cheat/act',
      { confirm: true,  gameExe: exePath, act: 'gold.set', v: 100 });
    const cmds3 = await hookPoll(port, exePath);
    assert.strictEqual(cmds3.length, 1, 'act(ошибка): одна команда в очереди');
    assert.ok(cmds3[0].code.includes('$game_party.gold = _v'), 'act: gold.set генерирует присваивание золота');
    await req(port, 'POST', '/api/game/commands/result',
      { id: cmds3[0].id, gameExe: exePath, ok: false, error: 'NoMethodError: undefined method gold=' });
    const bad = await badP;
    assert.strictEqual(bad.json.ok, false, 'act: ошибка хука -> ok:false');
    assert.ok(String(bad.json.error).includes('NoMethodError'), 'act: текст ошибки дошёл до клиента');

    // --- 6.4 /api/cheat/live: после опроса очередь видит игру как живую ---
    const live = await req(port, 'GET', '/api/cheat/live');
    assert.strictEqual(live.code, 200, 'live: HTTP 200');
    assert.strictEqual(live.json.ok, true, 'live: ok:true');
    const found = (live.json.games || []).find(g => String(g.exe).toLowerCase() === String(exePath).toLowerCase());
    assert.ok(found, 'live: игра в списке живых (хук опрашивал /api/game/commands)');
    assert.strictEqual(found.engine, 'rgss', 'live: engine=rgss (эвристика по Data/Scripts.rvdata2)');

    console.log('cheatrgss.test.js: OK');
    exitCode = 0;
  } catch (e) {
    console.error(e);
    exitCode = 1;
  } finally {
    try { app.server.close(); } catch (e) { /* noop */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
    process.exit(exitCode);
  }
});

