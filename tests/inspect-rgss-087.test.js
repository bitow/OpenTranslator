'use strict';
// ============================================================
// 0.87 — инспектор RGSS (server/cheatrgss.js):
//   1) 6 новых act-действий: skill.learn / skill.forget / state.add /
//      state.remove / equip.set / actor.recover — есть в ACTS, actStatus -> ok,
//      не в UNSUPPORTED, генерируют Ruby-Hash с 'ok' и фактическим состоянием;
//   2) inspectCode(kind, args): actor | catalog | map | mapLive — непустая
//      Ruby-строка (lambda do ... end).call, ключевые маркеры, баланс
//      begin/end/скобок (мини-сканер без строк/комментариев), < maxCodeLen;
//   3) экранирование аргументов (rbStr) и защита от инъекции: в код попадают
//      только числа/экранированные строки, неизвестный вид не бросает;
//   4) обратная совместимость: snapshotCode/старые генераторы/msgCode целы.
// Ruby-рантайм не нужен: проверяется сгенерированный текст.
// ============================================================
const assert = require('assert');
const cheat = require('../server/cheatrgss');

// --- мини-сканер Ruby: баланс begin/end и скобок (как в cheatrgss.test.js) ---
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
    if (prev === '.' || prev === ':') continue;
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
  return { depth, min, br };
}

function assertRubyBalanced(name, code) {
  const r = rubyBalance(code);
  assert.strictEqual(r.depth, 0, name + ': begin/end не сбалансированы (depth=' + r.depth + ')');
  assert.ok(r.min >= 0, name + ': лишний end (min=' + r.min + ')');
  assert.strictEqual(r.br['('], 0, name + ': несбалансированные ( )');
  assert.strictEqual(r.br['['], 0, name + ': несбалансированные [ ]');
  assert.strictEqual(r.br['{'], 0, name + ': несбалансированные { }');
}

// Сгенерированный код — lambda-обёртка с rescue Exception и разумным размером.
function assertRubyEnvelope(name, code) {
  assert.strictEqual(typeof code, 'string', name + ': код — строка');
  assert.ok(code.length > 100, name + ': код не пустой (' + code.length + ')');
  assert.ok(code.length < 20000, name + ': короче maxCodeLen очереди (20000), сейчас ' + code.length);
  assert.ok(/^\(lambda do/.test(code), name + ': (lambda do ... end).call — изоляция переменных');
  assert.ok(code.trim().endsWith(').call'), name + ': заканчивается .call');
  assert.ok(code.includes('begin'), name + ': есть begin');
  assert.ok(code.includes('rescue Exception'), name + ': есть rescue Exception');
  assertRubyBalanced(name, code);
}

// ============================================================
// 1. Экспорт и реестры
// ============================================================
assert.strictEqual(typeof cheat.inspectCode, 'function', 'экспорт inspectCode — функция');
assert.strictEqual(typeof cheat.snapshotCode, 'function', 'экспорт snapshotCode — функция');
assert.strictEqual(typeof cheat.actCode, 'function', 'экспорт actCode — функция');
assert.strictEqual(typeof cheat.actStatus, 'function', 'экспорт actStatus — функция');
assert.ok(Array.isArray(cheat.ACTS), 'ACTS — массив');
assert.strictEqual(new Set(cheat.ACTS).size, cheat.ACTS.length, 'ACTS: без дублей');

// Все старые действия контракта на месте + 6 новых.
const OLD_ACTS = [
  'switch.set', 'var.set', 'item.set', 'item.gain', 'actor.set', 'actor.party',
  'gold.set', 'gold.gain', 'map.tp', 'map.tpEvent', 'map.toggleAllSelfSwitch',
  'map.toggleAllConditions', 'common.run', 'scene.push', 'scene.pop', 'fix',
  'enable', 'god', 'quick', 'speed', 'moveSpeedAdd', 'expMult', 'fontSize',
  'alwaysSpeedUp', 'autosave', 'saveNow', 'lock.apply', 'lock.release',
  'doc.get', 'doc.apply', 'doc.get', 'scan.search', 'lock.scan',
  'map.event', 'map.eventStart', 'map.eventSelfSwitch', 'map.eventErase', 'map.eventMove'
];
for (const a of OLD_ACTS) assert.ok(cheat.ACTS.includes(a), 'ACTS: нет старого действия ' + a);

const NEW_ACTS = ['skill.learn', 'skill.forget', 'state.add', 'state.remove', 'equip.set', 'actor.recover'];
for (const a of NEW_ACTS) {
  assert.ok(cheat.ACTS.includes(a), 'ACTS: нет нового действия ' + a);
  assert.strictEqual(cheat.actStatus(a).status, 'ok', a + ': actStatus -> ok');
  assert.ok(!Object.prototype.hasOwnProperty.call(cheat.UNSUPPORTED, a), a + ': не должен быть в UNSUPPORTED');
  assert.ok(!cheat.unsupportedReason(a), a + ': unsupportedReason пуст');
  const c = cheat.actCode(a, {});
  assertRubyEnvelope('act ' + a + ' {}', c);
  assert.ok(c.includes("'ok' =>"), a + ': возвращает Hash с ключом ok');
  assertRubyEnvelope('act ' + a + ' null', cheat.actCode(a, null));
  assertRubyEnvelope('act ' + a + ' args=undefined', cheat.actCode(a));
  // вложенный args {act, args:{...}} тоже понимается
  const nested = cheat.actCode(a, { args: { id: 2, skillId: 5, stateId: 3, slot: 1, equipId: 4 } });
  assertRubyEnvelope('act ' + a + ' nested', nested);
  assert.ok(nested.includes('_id = 2'), a + ': вложенный args -> id=2');
}

// Все ACTS (включая новые) — валидная обёртка и баланс.
for (const a of cheat.ACTS) {
  const c = cheat.actCode(a, {});
  assert.strictEqual(typeof c, 'string', a + ': actCode — строка');
  assert.ok(/^\(lambda do/.test(c), a + ': (lambda do ... end).call');
  assert.ok(c.trim().endsWith(').call'), a + ': заканчивается .call');
  assert.ok(c.includes('rescue Exception'), a + ': есть rescue Exception');
  assert.ok(c.length < 20000, a + ': короче 20000 (' + c.length + ')');
  assertRubyBalanced('ACTS ' + a, c);
}

// ============================================================
// 2. Семантика новых act-действий (маркеры Ruby-кода)
// ============================================================
function hasAct(act, args, ...subs) {
  const code = cheat.actCode(act, args);
  assertRubyEnvelope(act + ' ' + JSON.stringify(args), code);
  for (const s of subs) assert.ok(code.includes(s), act + ': нет ' + s + ' в коде');
  return code;
}

// skill.learn: learn_skill / skills << skillId, ответ learned + skills.
{
  const c = hasAct('skill.learn', { id: 2, skillId: 5 },
    '_id = 2', '_sid = 5', '$game_actors[_id]', 'learn_skill(_sid)',
    '_a.respond_to?(:skills)', '_sk << _sid', "'learned' =>", "'skills' =>", "'skillId' => _sid");
  assert.ok(c.includes('_ids.include?(_sid)'), 'skill.learn: фактические навыки актёра в ответе');
  assert.ok(c.includes('instance_variable_get(:@skills)'), 'skill.learn: фолбэк мутирует @skills (VX/Ace skills — новый массив)');
  assert.ok(c.includes("'ok' => false"), 'skill.learn: ошибка -> ok:false');
  assert.ok(c.includes('некорректные id/skillId'), 'skill.learn: валидация аргументов в Ruby');
  // snake_case skill_id тоже понимается
  hasAct('skill.learn', { id: 2, skill_id: 9 }, '_sid = 9');
  // строка-число приводится rbInt
  hasAct('skill.learn', { id: '4', skillId: '7' }, '_id = 4', '_sid = 7');
  // невалидные аргументы не ломают генерацию
  hasAct('skill.learn', { id: 0, skillId: 0 }, '_id = 0', '_sid = 0');
  hasAct('skill.learn', {}, '_id = 0', '_sid = 0');
}

// skill.forget: forget_skill / delete, learned=false в ответе.
{
  const c = hasAct('skill.forget', { id: 3, skillId: 8 },
    '_id = 3', '_sid = 8', '$game_actors[_id]', 'forget_skill(_sid)',
    '_sk.delete(_sid)', "'learned' =>", "'skills' =>");
  assert.ok(c.includes('reject!'), 'skill.forget: фолбэк для массива объектов-навыков');
  assert.ok(c.includes('instance_variable_get(:@skills)'), 'skill.forget: фолбэк мутирует @skills');
}

// state.add: add_state(_stid), опциональные turns -> @state_turns, active.
{
  const c = hasAct('state.add', { id: 2, stateId: 6, turns: 3 },
    '_id = 2', '_stid = 6', '_turns = 3', '_has_turns = true', 'add_state(_stid)',
    "'active' =>", "'stateId' => _stid", '@state_turns');
  assert.ok(c.includes('add_state(_stid, true)'), 'state.add: фолбэк force-аргумента (XP/VX)');
  assert.ok(c.includes('@states_turn'), 'state.add: turns также в @states_turn (XP)');
  hasAct('state.add', { id: 2, stateId: 6 }, '_turns = 0', '_has_turns = false');
  hasAct('state.add', { id: 2, stateId: 6, turns: 0 }, '_has_turns = true', '_turns = 0',
    '_has_turns && _turns <= 0');
  hasAct('state.add', { id: 2, stateId: 6, turns: -1 }, '_turns = -1');
}

// state.remove: remove_state(_stid), active.
{
  hasAct('state.remove', { id: 2, stateId: 6 },
    '_id = 2', '_stid = 6', 'remove_state(_stid)', "'active' =>", "'stateId' => _stid");
}

// equip.set: слот/предмет/kind, change_equip(slot, item), equips в ответе.
{
  const c = hasAct('equip.set', { id: 2, slot: 1, equipId: 4, kind: 'weapon' },
    '_id = 2', '_slot = 1', '_eid = 4', "_kind = 'weapon'",
    '$data_weapons[_eid]', '$data_armors[_eid]', 'change_equip(_slot, _item)',
    "'slot' => _slot", "'equipId' => _eid", "'name' => _name", "'equips' =>");
  assert.ok(c.includes('_item = _w'), 'equip.set: kind weapon -> только $data_weapons');
  assert.ok(c.includes('change_equip(_slot, _item)'), 'equip.set: штатный change_equip');
  assert.ok(c.includes('_a.equip(_slot, _item_id)'), 'equip.set: XP-фолбэк equip(slot, id)');
  assert.ok(c.includes('weapon_id') && c.includes('armor1_id'), 'equip.set: XP-слоты в списке equips');
  assert.ok(c.includes('RPG::Weapon') && c.includes('RPG::Armor'), 'equip.set: kind по классу объекта');
  // 0.87 (B2 живого прогона VX Ace): change_equip молча не применяется без
  // предмета у отряда — фактический слот сверяется с запрошенным.
  assert.ok(c.includes('_got = nil') && c.includes('_got != _eid'), 'equip.set: проверка фактического слота');
  assert.ok(c.includes('экипировка не применена'), 'equip.set: честная ошибка, если слот не изменился');
  hasAct('equip.set', { id: 2, slot: 0, equipId: 0, kind: '' }, '_kind = \'\'', '_slot = 0', '_eid = 0');
  hasAct('equip.set', { id: 2, slot: 4, equipId: 3, kind: 'armor' }, "_kind = 'armor'", '_item = _ar');
  hasAct('equip.set', { id: 2, slot: 2, equipId: 3 }, '_kind = \'\'', '_item = _w ? _w : _ar');
  // kind с кавычками/инъекцией экранируется rbStr и отклоняется в Ruby
  const inj = cheat.actCode('equip.set', { id: 2, slot: 0, equipId: 1, kind: "weapon'); system('x'); #" });
  assertRubyEnvelope('equip.set kind-inj', inj);
  assert.ok(inj.includes("weapon\\'); system(\\'x\\'); #"), 'equip.set: kind экранирован rbStr');
  assert.ok(/if _id <= 0 \|\| _slot < 0 \|\| _eid < 0 \|\| \(_kind != '' && _kind != 'weapon' && _kind != 'armor'\)/.test(inj),
    'equip.set: kind валидируется в Ruby (белый список)');
}

// actor.recover: recover_all, ответ hp/mp.
{
  hasAct('actor.recover', { id: 5 }, '_id = 5', '$game_actors[_id]', 'recover_all',
    "'hp' => _hp", "'mp' => _mp", "'ok' => true");
  hasAct('actor.recover', { id: 5 }, ':maxhp', ':maxsp', 'clear_states', '@states_turn',
    '_a.respond_to?(:hp=)', '_a.respond_to?(:sp=)');
  hasAct('actor.recover', { id: 0 }, '_id = 0', 'некорректный id');
}

// ============================================================
// 3. inspectCode: actor
// ============================================================
{
  const c = cheat.inspectCode('actor', { id: 3 });
  assertRubyEnvelope('inspect actor id=3', c);
  assert.ok(c.includes('_id = 3'), 'actor: id в коде');
  for (const mk of ['$game_actors', '$data_actors', '$data_classes', '$data_skills', '$data_states',
    '$game_party', 'param', 'class_id', 'className', 'learnings', 'learned',
    'next_level_exp', 'max_tp', 'skills', 'states', 'equips', 'inParty',
    'nickname', 'profile', 'description', '_n.call(_a, :level)', '_n.call(_a, :exp)',
    '_n.call(_a, :hp)', '_n.call(_a, :mhp)', '_n.call(_a, :mp)', '_n.call(_a, :mmp)',
    ':mp_cost', ':sp_cost', ':tp_cost', ':stype_id', 'RPG::Weapon', 'RPG::Armor',
    ':maxhp', ':maxmp', ':maxsp', ':sp', 'weapon_id', 'armor1_id', 'all_members']) {
    assert.ok(c.includes(mk), 'actor: нет маркера ' + mk);
  }
  assert.ok(c.includes('(0..7).each do |pi|'), 'actor: params 0..7 через actor.param(i)');
  assert.ok(c.includes("'i' => pi, 'value' => _pv"), 'actor: params [{i, value}]');
  assert.ok(c.includes("'skillId' => _lsid") && c.includes("'level' => _lvl"),
    'actor: learnable {skillId, level}');
  assert.ok(c.includes('_a.respond_to?(:tp)'), 'actor: tp только если respond_to?');
  assert.ok(c.includes('_a.respond_to?(:max_tp)'), 'actor: mtp/max_tp с проверкой respond_to?');
  assert.ok(c.includes('$game_party.members.include?(_a)') &&
    c.includes('_acts.include?(_a)') && c.includes('_acts.include?(_id)'),
    'actor: inParty (VX-Ace members объекты / XP actors объекты / VX-Ace actors ID)');
  assert.ok(c.includes('$game_party.all_members.include?(_a)'), 'actor: inParty учитывает all_members');
  assert.ok(c.includes('актёр #') && c.includes('не найден'), 'actor: актёр не найден -> ok:false');
  // id не задан/строкой — не бросает, id валидируется в Ruby
  assertRubyEnvelope('inspect actor {}', cheat.inspectCode('actor', {}));
  assert.ok(cheat.inspectCode('actor', {}).includes('_id = 0'), 'actor {}: _id = 0 -> ошибка в Ruby');
  assert.ok(cheat.inspectCode('actor', { id: 'abc' }).includes('_id = 0'), 'actor id=abc: _id = 0 (без инъекции)');
  assert.ok(cheat.inspectCode('actor', { id: "3; system('x')" }).includes('_id = 0'),
    'actor id-инъекция: только число (0), выражение не попало в код');
  assert.ok(!cheat.inspectCode('actor', { id: "3; system('x')" }).includes('system('),
    'actor id-инъекция: system( отсутствует');
  assert.strictEqual(cheat.inspectCode('actor', { id: 3 }), c, 'actor: стабильный результат');
}

// ============================================================
// 4. inspectCode: catalog
// ============================================================
{
  const c = cheat.inspectCode('catalog', {});
  assertRubyEnvelope('inspect catalog', c);
  for (const mk of ['$data_actors', '$data_classes', '$data_skills', '$data_states',
    '$data_items', '$data_weapons', '$data_armors',
    'Data/MapInfos.rvdata2', 'Data/MapInfos.rvdata', 'Data/MapInfos.rxdata', 'load_data',
    'icon_index', 'description', '[0, 200]', "'iconIndex'", "'description'",
    "'actors' =>", "'classes' =>", "'skills' =>", "'states' =>", "'items' =>",
    "'weapons' =>", "'armors' =>", "'maps' =>", "'ok' => true"]) {
    assert.ok(c.includes(mk), 'catalog: нет маркера ' + mk);
  }
  assert.ok(c.includes('$data_mapinfos'), 'catalog: фолбэк карт на $data_mapinfos');
  assert.ok(c.includes('_mi.is_a?(Hash)') && c.includes('_mi.is_a?(Array)'),
    'catalog: MapInfos как Hash или Array');
  assert.ok(c.includes('rescue Exception'), 'catalog: отсутствие MapInfos -> maps: []');
  assert.strictEqual(cheat.inspectCode('catalog'), c, 'catalog: args не обязателен, результат стабилен');
  assertRubyEnvelope('inspect catalog null', cheat.inspectCode('catalog', null));
}

// ============================================================
// 5. inspectCode: map
// ============================================================
{
  const c = cheat.inspectCode('map', { id: 12 });
  assertRubyEnvelope('inspect map id=12', c);
  assert.ok(c.includes('_id = 12'), 'map: id в коде');
  for (const mk of ['Data/Map%03d.rvdata2', 'Data/Map%03d.rvdata', 'Data/Map%03d.rxdata',
    'load_data', "'map load failed'", 'instance_variable_get',
    ':@events', ':@pages', ':@condition', ':@graphic', ':@list', ':@parameters',
    ':@switch1_valid', ':@switch1_id', ':@switch2_valid', ':@switch2_id',
    ':@variable_valid', ':@variable_id', ':@variable_value',
    ':@self_switch_valid', ':@self_switch_ch', ':@item_valid', ':@item_id',
    ':@actor_valid', ':@actor_id', ':@character_name', ':@character_index',
    ':@direction', ':@pattern', ':@tile_id', ':@trigger', ':@move_type', ':@priority_type',
    ':@code', ':@indent', ':@width', ':@height', ':@tileset_id',
    "'switch1_valid'", "'switch2_id'", "'variable_value'", "'self_switch_ch'",
    "'item_valid'", "'item_id'", "'actor_valid'", "'actor_id'",
    "'character_name'", "'tile_id'", "'trigger'", "'move_type'", "'priority_type'",
    "'code'", "'indent'", "'parameters'", "'width'", "'height'", "'tilesetId'",
    "'events'", "'pages'", "'conditions'", "'image'", "'list'", "'ok' => true"]) {
    assert.ok(c.includes(mk), 'map: нет маркера ' + mk);
  }
  // рекурсивный JSON-безопасный конвертер параметров: глубина и лимит строк 500.
  assert.ok(c.includes("'Data/Map%03d.rvdata2' % _id"), 'map: путь через %03d');
  assert.ok(c.includes('[0, 500]') && c.includes('_str2.length > 500'), 'map: обрезка строк до 500');
  assert.ok(c.includes('d <= 0') && c.includes('d - 1'), 'map: ограничение глубины вложенности');
  assert.ok(c.includes('v.size > 200'), 'map: лимит элементов массива в параметрах');
  assert.ok(c.includes('v.is_a?(Hash)') && c.includes('v.is_a?(Array)'), 'map: массивы/хэши в параметрах');
  // id обязателен и положителен; алиас mapId; строки-числа.
  assert.ok(cheat.inspectCode('map', { mapId: 5 }).includes('_id = 5'), 'map: алиас mapId');
  assert.ok(cheat.inspectCode('map', { id: '7' }).includes('_id = 7'), 'map: строка-число -> 7');
  for (const bad of [{}, { id: 0 }, { id: -3 }, { id: 'abc' }, { id: "1; system('x')" }]) {
    const bc = cheat.inspectCode('map', bad);
    assertRubyEnvelope('inspect map bad ' + JSON.stringify(bad), bc);
    assert.ok(bc.includes("'map load failed'"), 'map: невалидный id -> map load failed');
    assert.ok(!bc.includes('system('), 'map: инъекция id не попала в код');
  }
  assert.ok(c.includes("'error' => 'map load failed'"), 'map: карта не загрузилась -> {ok:false,error}');
}

// ============================================================
// 6. inspectCode: mapLive
// ============================================================
{
  const c = cheat.inspectCode('mapLive', { mapId: 7 });
  assertRubyEnvelope('inspect mapLive 7', c);
  for (const mk of ['_mid = 7', '$game_map', 'map_id', '$game_self_switches',
    ':@event', ':@page', ':@erased', '.pages.index(_pg0)', "'isCurrent'", "'currentMapId'",
    "'events' =>", "'pageIndex' => _pi", "'erased' => _er", "'direction' => _dir",
    "'selfSwitches' => _ss", "['A', 'B', 'C', 'D']", '_e.respond_to?(:direction)',
    'instance_variable_get(:@direction)', "'ok' => true", "'x' => _ex", "'y' => _ey"]) {
    assert.ok(c.includes(mk), 'mapLive: нет маркера ' + mk);
  }
  assert.ok(c.includes('_cur != _mid'), 'mapLive: проверка текущей карты');
  assert.ok(c.includes("'isCurrent' => false, 'events' => []"), 'mapLive: не текущая -> isCurrent:false, events:[]');
  assert.ok(c.includes("'currentMapId' => _cur"), 'mapLive: currentMapId');
  assert.ok(c.includes('_chans.each do |ch|'), 'mapLive: selfSwitches по каналам A-D');
  assert.ok(cheat.inspectCode('mapLive', { id: 7 }).includes('_mid = 7'), 'mapLive: алиас id');
  assert.ok(cheat.inspectCode('mapLive', {}).includes('_mid = 0'), 'mapLive {}: _mid = 0');
  assert.ok(cheat.inspectCode('mapLive', { mapId: "1; system('x')" }).includes('_mid = 0'),
    'mapLive: инъекция mapId -> 0');
  assert.ok(!cheat.inspectCode('mapLive', { mapId: "1; system('x')" }).includes('system('),
    'mapLive: system( не попал в код');
  assertRubyEnvelope('inspect mapLive bad', cheat.inspectCode('mapLive', { mapId: -1 }));
}

// ============================================================
// 7. inspectCode: неизвестный вид и экранирование rbStr
// ============================================================
{
  const c = cheat.inspectCode('nope', { id: 1 });
  assertRubyEnvelope('inspect unknown', c);
  assert.ok(c.includes("'ok' => false"), 'неизвестный вид -> ok:false в Ruby');
  assert.ok(c.includes('неизвестный вид инспекции: nope'), 'неизвестный вид: причина в error');
  assertRubyEnvelope('inspect null kind', cheat.inspectCode(null, null));
  assertRubyEnvelope('inspect undefined kind', cheat.inspectCode());
  assertRubyEnvelope('inspect object kind', cheat.inspectCode({}, {}));
  // Имена из прототипа не считаются видом инспекции/действием.
  for (const proto of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const pc = cheat.inspectCode(proto, {});
    assertRubyEnvelope('inspect proto ' + proto, pc);
    assert.ok(pc.includes("'ok' => false"), 'inspect proto ' + proto + ': -> ok:false');
    assert.ok(cheat.actCode(proto, {}).includes('not supported'), 'act proto ' + proto + ': not supported');
  }
  // rbStr: кавычка/бэкслэш/перенос строки в kind экранируются, баланс не ломается.
  const weird = cheat.inspectCode("x'y\\z\nend; system('boom')", {});
  assertRubyEnvelope('inspect weird kind', weird);
  assert.ok(weird.includes("x\\'y\\\\z"), 'rbStr: кавычка и бэкслэш экранированы');
  assert.ok(weird.includes("' + \"\\n\" + '"), 'rbStr: перенос строки -> конкатенация "\\n"');
  assert.ok(weird.includes("system(\\'boom\\')"), 'rbStr: строка осталась внутри литерала');
  assert.ok(/^\s*\{ 'ok' => false, 'error' => 'неизвестный вид инспекции:/.test(
    weird.split('\n').slice(2).join('\n')), 'инъекция не вышла за пределы строкового литерала');
}

// ============================================================
// 8. Обратная совместимость: snapshot/msgCode/старые генераторы
// ============================================================
{
  const snap = cheat.snapshotCode();
  assert.strictEqual(typeof snap, 'string', 'snapshotCode() — строка');
  assert.ok(snap.length > 1000 && snap.length < 20000, 'snapshotCode(): размер в пределах лимита');
  assert.ok(/^\(lambda do/.test(snap) && snap.trim().endsWith(').call'), 'snapshot: lambda-обёртка');
  for (const mk of ["'engine' => 'rgss'", '$game_party', '$game_switches', '$game_variables',
    '$game_actors', '$data_actors', '$data_mapinfos', "'actors'"]) {
    assert.ok(snap.includes(mk), 'snapshot: утерян маркер ' + mk);
  }
  assertRubyBalanced('snapshotCode', snap);
  assert.strictEqual(cheat.snapshotCode(), snap, 'snapshotCode(): стабилен');

  // Неизвестный act: not supported строкой, без исключения.
  const unk = cheat.actCode('nope.unknown', {});
  assert.ok(unk.includes('not supported'), 'неизвестный act -> not supported');
  assertRubyEnvelope('act unknown', unk);
  // msgCode-заглушки старых неподдерживаемых действий целы.
  for (const a of ['autosave', 'saveNow', 'lock.apply', 'lock.release', 'doc.apply', 'alwaysSpeedUp']) {
    const c = cheat.actCode(a, {});
    assert.ok(c.includes('not supported'), a + ': not supported сохранён');
    assertRubyEnvelope('act ' + a, c);
  }
  // Старые генераторы: строковые ответы и маркеры на месте.
  assert.ok(cheat.actCode('switch.set', { id: 7, v: true }).includes('$game_switches[7] = true'), 'switch.set жив');
  assert.ok(cheat.actCode('var.set', { id: 3, v: 42 }).includes('$game_variables[3] = _nv'), 'var.set жив');
  assert.ok(cheat.actCode('item.set', { kind: 'item', id: 1, n: 2 }).includes('$data_items'), 'item.set жив');
  assert.ok(cheat.actCode('gold.set', { v: 10 }).includes('$game_party.gold = _v'), 'gold.set жив');
  assert.ok(cheat.actCode('map.event', { id: 1 }).includes('$game_map.events[_id]'), 'map.event жив');
  assert.ok(cheat.actCode('doc.get', { which: 'party' }).includes('JSON.generate'), 'doc.get жив');
  assert.ok(cheat.actCode('fix', { name: 'erasePicture' }).includes('clear_pictures'), 'fix жив');
  assertRubyEnvelope('old switch.set', cheat.actCode('switch.set', { id: 1, v: false }));
}

console.log('inspect-rgss-087.test.js: ok');
