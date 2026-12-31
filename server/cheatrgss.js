'use strict';
// ============================================================
// OpenTranslator — «Читы» живой панели (MCenter) для RGSS: RPG Maker
// XP (RGSS1) / VX (RGSS2) / VX Ace (RGSS3, mkxp-z).
//
// Модуль — только генераторы Ruby-кода (строки). Код уходит в eval-очередь
// (server/evalmv.js: POST -> GET /api/game/commands -> POST
// /api/game/commands/result), а Ruby-хук hooks/rgss/ot_hook.rb исполняет
// его в TOPLEVEL_BINDING игры через eval и шлёт JSON-результат.
//
//   snapshotCode()      -> Ruby-строка; результат — Hash, который
//                          JSON.generate превращает в snapshot-объект
//                          контракта docs/CHEATS-PLAN.md (engine:'rgss',
//                          gold, mapId/mapName, player, items/weapons/armors,
//                          switches, variables, actors, classes, commonEvents,
//                          maps, mapEvents, flags, speed)
//   actCode(act, args)  -> Ruby-строка одного действия; результат — строка
//                          (сообщение) либо 'error: ...'
//   ACTS                -> список поддерживаемых act (имена контракта)
//
// Принципы:
//   * каждый фрагмент самодостаточен: (lambda do ... end).call ->
//     локальные переменные изолированы (не пачкаем TOPLEVEL_BINDING игры),
//     begin/rescue Exception ловит всё (NameError/SyntaxError/ArgumentError);
//   * имена методов/объектов различаются по движкам (XP: $game_party.actors,
//     $game_troop.enemies; VX/Ace: members; XP reserve_transfer без
//     направления; Ace — SceneManager вместо $scene) — пробуем варианты
//     по очереди, надёжность важнее полноты;
//   * нереализуемое честно отвечает 'not supported' (lock.apply, autosave,
//     saveNow, doc.apply, alwaysSpeedUp, часть enable).
// ============================================================

// --- Ruby-литералы и обёртки --------------------------------

// Строка в одинарных кавычках Ruby: экранируем только \ и ' (интерполяции
// #{...} в одинарных кавычках нет — безопасно).
function rbStr(s) {
  const esc = String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  // : перенос строки — через двойные кавычки "\n", иначе rbCode добавляет
  // отступы к продолжению литерала и значение искажается.
  return "'" + esc.split(/\r?\n/).join("' + \"\\n\" + '") + "'";
}

// Целое (или дефолт, если не число).
function rbInt(v, def) {
  // : null/''/boolean — это «значение не задано» → def (а не 0 из Number(null)).
  const bad = v == null || typeof v === 'boolean' || v === '';
  const n = bad ? NaN : Math.trunc(Number(v));
  if (!isFinite(n)) return String(def == null ? 0 : Math.trunc(Number(def)) || 0);
  return String(n);
}

// Число (int/float).
function rbNum(v, def) {
  const bad = v == null || typeof v === 'boolean' || v === '';
  const n = bad ? NaN : Number(v);
  if (!isFinite(n)) return String(def == null ? 0 : def);
  return String(n);
}

// Произвольный JSON-скаляр/массив/объект -> Ruby-литерал.
function rbLit(v) {
  if (v === null || v === undefined) return 'nil';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'number') return isFinite(v) ? String(v) : 'nil';
  if (typeof v === 'string') return rbStr(v);
  if (Array.isArray(v)) return '[' + v.map(rbLit).join(', ') + ']';
  if (typeof v === 'object') {
    return '{' + Object.keys(v).map(k => rbStr(k) + ' => ' + rbLit(v[k])).join(', ') + '}';
  }
  return rbStr(String(v));
}

// «Включено» из UI: true/1/'1'/'true'/'on'/'yes'...
function rbTruthy(v) {
  if (v === true || v === 1) return true;
  if (v === false || v === 0 || v == null) return false;
  const s = String(v).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'on' || s === 'yes' || s === 'y' || s === 'вкл' || s === 'да';
}

// Обернуть тело Ruby-кода в изолированную lambda с begin/rescue:
//   (lambda do
//     begin
//       <body indent 4>
//     rescue Exception => e
//       'error: ' + e.class.to_s + ': ' + e.message.to_s
//     end
//   end).call
function rbCode(body) {
  const ind = String(body == null ? '' : body)
    .split('\n')
    .map(l => (l.trim() ? '    ' + l : l))
    .join('\n');
  return '(lambda do\n  begin\n' + ind + '\n' +
    "  rescue Exception => e\n    'error: ' + e.class.to_s + ': ' + e.message.to_s\n  end\nend).call";
}

// Код, который просто возвращает строку-сообщение (для 'not supported').
function msgCode(msg) {
  return rbCode(rbStr(msg));
}

function rbArrOfStr(arr) {
  return '[' + arr.map(rbStr).join(', ') + ']';
}

// --- snapshot ------------------------------------------------
// Ruby-код снимка. Все поля собираются независимо (begin/rescue на каждое):
// ошибка в одном поле -> [] / nil, остальные остаются. Внешний rescue
// возвращает { engine:'rgss', error: ... }, чтобы клиент увидел причину.
function buildSnapshot() {
  const body = `
h = {}
h['engine'] = 'rgss'
_safe = lambda do |v|
  begin
    if v.nil? || v == true || v == false || v.is_a?(String) || v.is_a?(Integer)
      v
    elsif v.is_a?(Numeric)
      (v.respond_to?(:finite?) && !v.finite?) ? v.to_s : v
    else
      v.to_s
    end
  rescue Exception
    nil
  end
end
_num = lambda do |o, m|
  begin
    (o && o.respond_to?(m)) ? o.send(m).to_i : 0
  rescue Exception
    0
  end
end
_str = lambda do |o, m|
  begin
    (o && o.respond_to?(m)) ? o.send(m).to_s : ''
  rescue Exception
    ''
  end
end
# : параметры/состояния/навыки актёра (кнопки Param/State/Skill в MCenter).
_params = lambda do |a|
  begin
    arr = []
    (0..7).each do |pi|
      v = nil
      begin
        v = a.param(pi) if a.respond_to?(:param)
      rescue Exception
        v = nil
      end
      arr << v
    end
    arr
  rescue Exception
    []
  end
end
_names_of = lambda do |list|
  begin
    (list || []).map { |x| x.respond_to?(:name) ? x.name.to_s : x.to_s }
  rescue Exception
    []
  end
end
h['gold'] = begin
  ($game_party && $game_party.respond_to?(:gold)) ? $game_party.gold.to_i : 0
rescue Exception
  0
end
h['playtime'] = begin
  _secs = nil
  begin
    if defined?(Graphics) && Graphics.respond_to?(:frame_count) && Graphics.respond_to?(:frame_rate) && Graphics.frame_rate.to_i > 0
      _secs = (Graphics.frame_count.to_f / Graphics.frame_rate.to_f).to_i
    end
  rescue Exception
    _secs = nil
  end
  if _secs.nil?
    begin
      _secs = $game_system.playtime.to_i
    rescue Exception
      _secs = 0
    end
  end
  _secs || 0
rescue Exception
  0
end
_mid = 0
begin
  _mid = $game_map.map_id.to_i
rescue Exception
  _mid = 0
end
h['mapId'] = _mid
h['mapName'] = begin
  _mi = nil
  begin
    _mi = $data_mapinfos[_mid]
  rescue Exception
    _mi = nil
  end
  (_mi && _mi.respond_to?(:name)) ? _mi.name.to_s : ''
rescue Exception
  ''
end
h['player'] = begin
  { 'x' => $game_player.x.to_i, 'y' => $game_player.y.to_i }
rescue Exception
  { 'x' => 0, 'y' => 0 }
end
h['mapW'] = begin
  $game_map.width.to_i
rescue Exception
  0
end
h['mapH'] = begin
  $game_map.height.to_i
rescue Exception
  0
end
_cnt = lambda do |it|
  begin
    ($game_party && $game_party.respond_to?(:item_number)) ? $game_party.item_number(it).to_i : 0
  rescue Exception
    0
  end
end
_pack = lambda do |data, maxn|
  _arr = []
  begin
    if data.is_a?(Array)
      data.each do |it|
        next if it.nil?
        break if _arr.size >= maxn
        begin
          _nm = _str.call(it, :name)
          _ds = _str.call(it, :description)
          _arr << { 'id' => _num.call(it, :id), 'name' => _nm, 'desc' => _ds, 'count' => _cnt.call(it) }
        rescue Exception
        end
      end
    end
  rescue Exception
  end
  _arr
end
h['items'] = begin
  _pack.call($data_items, 1500)
rescue Exception
  []
end
h['weapons'] = begin
  _pack.call($data_weapons, 800)
rescue Exception
  []
end
h['armors'] = begin
  _pack.call($data_armors, 800)
rescue Exception
  []
end
h['switches'] = begin
  _arr = []
  _names = $data_system ? $data_system.switches : nil
  if _names.is_a?(Array)
    _i = 1
    while _i < _names.size && _i <= 1500
      _v = false
      begin
        _v = $game_switches[_i] ? true : false
      rescue Exception
        _v = false
      end
      _arr << { 'id' => _i, 'name' => _names[_i].to_s, 'v' => _v }
      _i += 1
    end
  end
  _arr
rescue Exception
  []
end
h['variables'] = begin
  _arr = []
  _names = $data_system ? $data_system.variables : nil
  if _names.is_a?(Array)
    _i = 1
    while _i < _names.size && _i <= 1500
      _v = nil
      begin
        _v = _safe.call($game_variables[_i])
      rescue Exception
        _v = nil
      end
      _arr << { 'id' => _i, 'name' => _names[_i].to_s, 'v' => _v }
      _i += 1
    end
  end
  _arr
rescue Exception
  []
end
h['actors'] = begin
  _arr = []
  _plist = []
  begin
    _plist = $game_party.members.map { |m| m.id.to_i } if $game_party.respond_to?(:members)
    _plist = $game_party.actors.map { |m| m.id.to_i } if _plist.empty? && $game_party.respond_to?(:actors)
  rescue Exception
    _plist = []
  end
  if $data_actors.is_a?(Array)
    $data_actors.each do |da|
      next if da.nil?
      _aid = _num.call(da, :id)
      _a = nil
      begin
        _a = $game_actors[_aid]
      rescue Exception
        _a = nil
      end
      next if _a.nil?
      _cid = _num.call(_a, :class_id)
      _cid = _num.call(da, :class_id) if _cid <= 0
      _cn = $data_classes ? $data_classes[_cid] : nil
      _anm = _str.call(_a, :name)
      _anm = _str.call(da, :name) if _anm.empty?
      _dsc = _str.call(da, :description)
      _dsc = _str.call(_a, :description) if _dsc.empty?
      _arr << { 'id' => _aid, 'name' => _anm, 'nickname' => _str.call(_a, :nickname), 'desc' => _dsc,
                'classId' => _cid, 'className' => _str.call(_cn, :name), 'level' => _num.call(_a, :level),
                'exp' => _num.call(_a, :exp), 'hp' => _num.call(_a, :hp), 'mhp' => _num.call(_a, :mhp),
                'mp' => _num.call(_a, :mp), 'mmp' => _num.call(_a, :mmp),
                'tp' => _num.call(_a, :tp), 'mtp' => _num.call(_a, :max_tp),
                'params' => _params.call(_a),
                'states' => _names_of.call((_a.respond_to?(:states) ? (_a.states rescue []) : [])),
                'skills' => _names_of.call((_a.respond_to?(:skills) ? (_a.skills rescue []) : [])),
                'inParty' => _plist.include?(_aid) ? true : false }
    end
  end
  _arr
rescue Exception
  []
end
h['classes'] = begin
  _arr = []
  if $data_classes.is_a?(Array)
    $data_classes.each do |c|
      next if c.nil?
      begin
        _arr << { 'id' => _num.call(c, :id), 'name' => _str.call(c, :name) }
      rescue Exception
      end
    end
  end
  _arr
rescue Exception
  []
end
h['commonEvents'] = begin
  _arr = []
  if $data_common_events.is_a?(Array)
    $data_common_events.each do |ce|
      next if ce.nil?
      begin
        _len = 0
        begin
          _len = ce.list.size if ce.list
        rescue Exception
          _len = 0
        end
        _arr << { 'id' => _num.call(ce, :id), 'name' => _str.call(ce, :name), 'len' => _len }
      rescue Exception
      end
    end
  end
  _arr
rescue Exception
  []
end
h['maps'] = begin
  _arr = []
  if $data_mapinfos.is_a?(Hash)
    _keys = []
    $data_mapinfos.each_key { |k| _keys << k }
    _keys.sort! { |a, b| a.to_i <=> b.to_i }
    _keys.each do |k|
      _m = $data_mapinfos[k]
      next if _m.nil?
      begin
        _arr << { 'id' => k.to_i, 'name' => _str.call(_m, :name) }
      rescue Exception
      end
    end
  end
  _arr
rescue Exception
  []
end
h['mapEvents'] = begin
  _arr = []
  _evs = ($game_map && $game_map.respond_to?(:events)) ? $game_map.events : nil
  _pairs = []
  if _evs.is_a?(Hash)
    _evs.each { |k, e| _pairs << [k, e] }
  elsif _evs.is_a?(Array)
    _evs.each_with_index { |e, i| _pairs << [i, e] }
  end
  _pairs.each do |pr|
    _k = pr[0]
    _e = pr[1]
    next if _e.nil?
    begin
      _en = ''
      begin
        if _e.respond_to?(:name)
          _en = _e.name.to_s
        elsif _e.respond_to?(:event) && _e.event && _e.event.respond_to?(:name)
          _en = _e.event.name.to_s
        else
          _ev0 = _e.instance_variable_get(:@event)
          _en = (_ev0 && _ev0.respond_to?(:name)) ? _ev0.name.to_s : ''
        end
      rescue Exception
        _en = ''
      end
      _eid = _num.call(_e, :id)
      _eid = _k.to_i if _eid <= 0
      _arr << { 'id' => _eid, 'name' => _en, 'x' => _num.call(_e, :x), 'y' => _num.call(_e, :y) }
    rescue Exception
    end
  end
  _arr
rescue Exception
  []
end
h['flags'] = begin
  _np = false
  begin
    _np = ($game_player && $game_player.respond_to?(:through) && $game_player.through) ? true : false
  rescue Exception
    _np = false
  end
  { 'noclip' => _np, 'alwaysDash' => false, 'encounter' => false, 'menu' => false,
    'save' => false, 'formation' => false, 'followers' => false, 'unlockEquip' => false,
    'unlockChoice' => false, 'clickToMove' => false, 'mouseTeleport' => false }
rescue Exception
  {}
end
h['speed'] = begin
  _sp = $ot_speed.is_a?(Hash) ? $ot_speed : {}
  _fsz = 0
  begin
    if defined?(OpenTranslatorLiveFont) && OpenTranslatorLiveFont.respond_to?(:base_pct) && OpenTranslatorLiveFont.respond_to?(:factor)
      _fsz = (OpenTranslatorLiveFont.base_pct.to_f * OpenTranslatorLiveFont.factor.to_f).round
    end
  rescue Exception
    _fsz = 0
  end
  { 'mult' => (_sp['mult'] || 1), 'moveSpeedAdd' => (_sp['moveSpeedAdd'] || 0),
    'expMult' => (_sp['expMult'] || 1), 'fontSize' => (_sp['fontSize'] || _fsz),
    'alwaysSpeedUp' => (_sp['alwaysSpeedUp'] ? true : false) }
rescue Exception
  { 'mult' => 1, 'moveSpeedAdd' => 0, 'expMult' => 1, 'fontSize' => 0, 'alwaysSpeedUp' => false }
end
h['pass'] = []
h`;
  const ind = body.split('\n').map(l => (l.trim() ? '    ' + l : l)).join('\n');
  return '(lambda do\n  begin\n' + ind +
    "\n  rescue Exception => e\n    { 'engine' => 'rgss', 'error' => e.class.to_s + ': ' + e.message.to_s }\n  end\nend).call";
}

const SNAPSHOT_CODE = buildSnapshot();

// --- act: switch/var/item/gold ------------------------------

function rbSwitchSet(p) {
  const id = rbInt(p.id, 1);
  const v = rbTruthy(p.v);
  return rbCode([
    '$game_switches[' + id + '] = ' + (v ? 'true' : 'false'),
    rbStr('switch[' + id + '] = ' + (v ? 'true' : 'false'))
  ].join('\n'));
}

function rbVarSet(p) {
  const id = rbInt(p.id, 1);
  // Значение переменной: если текущее целое/дробное, а пришла строка-число —
  // приводим (UI вводит текст). Иначе кладём как есть.
  return rbCode([
    '_nv = ' + rbLit(p.v),
    'begin',
    '  _cur = $game_variables[' + id + ']',
    '  if _cur.is_a?(Integer) && _nv.is_a?(String)',
    '    begin; _nv = Integer(_nv); rescue Exception; end',
    '  elsif _cur.is_a?(Float) && _nv.is_a?(String)',
    '    begin; _nv = Float(_nv); rescue Exception; end',
    '  end',
    'rescue Exception',
    'end',
    '$game_variables[' + id + '] = _nv',
    "'var[" + id + "] = ' + $game_variables[" + id + "].to_s"
  ].join('\n'));
}

// kind: item|weapon|armor -> $data_items/$data_weapons/$data_armors
function rbItemKind(p) {
  const kind = String(p.kind == null ? 'item' : p.kind).toLowerCase();
  const k = kind === 'weapon' || kind === 'weapons' ? 'weapon' : (kind === 'armor' || kind === 'armors' ? 'armor' : 'item');
  const dataVar = k === 'weapon' ? '$data_weapons' : (k === 'armor' ? '$data_armors' : '$data_items');
  return { kind: k, dataVar: dataVar };
}

function rbItemSet(p) {
  const k = rbItemKind(p);
  const id = rbInt(p.id, 1);
  const n = Math.max(0, Number(rbInt(p.n, 0)));
  return rbCode([
    '_id = ' + id,
    '_n = ' + n,
    '_data = ' + k.dataVar,
    '_it = _data ? _data[_id] : nil',
    'if _it.nil?',
    '  ' + rbStr('нет предмета ' + k.kind + '[' + id + ']'),
    'else',
    '  _cur = 0',
    '  begin',
    '    _cur = $game_party.item_number(_it).to_i',
    '  rescue Exception',
    '    _cur = 0',
    '  end',
    '  $game_party.gain_item(_it, _n - _cur)',
    "  'item " + k.kind + "[" + id + "]: ' + _cur.to_s + ' -> ' + _n.to_s",
    'end'
  ].join('\n'));
}

function rbItemGain(p) {
  const k = rbItemKind(p);
  const id = rbInt(p.id, 1);
  const n = Number(rbInt(p.n, 0));
  return rbCode([
    '_id = ' + id,
    '_n = ' + String(n),
    '_data = ' + k.dataVar,
    '_it = _data ? _data[_id] : nil',
    'if _it.nil?',
    '  ' + rbStr('нет предмета ' + k.kind + '[' + id + ']'),
    'else',
    '  $game_party.gain_item(_it, _n)',
    '  _cur = 0',
    '  begin',
    '    _cur = $game_party.item_number(_it).to_i',
    '  rescue Exception',
    '    _cur = 0',
    '  end',
    "  'item " + k.kind + "[" + id + "]: ' + _n.to_s + ' -> ' + _cur.to_s",
    'end'
  ].join('\n'));
}

function rbGoldSet(p) {
  const v = Math.max(0, Number(rbInt(p.v, 0)));
  return rbCode([
    '_v = ' + v,
    '_done = false',
    'begin',
    '  $game_party.gold = _v',
    '  _done = true',
    'rescue Exception',
    '  _done = false',
    'end',
    'if !_done',
    '  begin',
    '    _cur = $game_party.gold.to_i',
    '    $game_party.gain_gold(_v - _cur)',
    '    _done = true',
    '  rescue Exception',
    '    _done = false',
    '  end',
    'end',
    'if !_done',
    '  begin',
    '    $game_party.instance_variable_set(:@gold, _v)',
    '    _done = true',
    '  rescue Exception',
    '  end',
    'end',
    '_gold = 0',
    'begin; _gold = $game_party.gold.to_i; rescue Exception; _gold = _v; end',
    "'gold = ' + _gold.to_s"
  ].join('\n'));
}

function rbGoldGain(p) {
  const n = Number(rbInt(p.n, 0));
  return rbCode([
    '_n = ' + String(n),
    '$game_party.gain_gold(_n)',
    '_gold = 0',
    'begin; _gold = $game_party.gold.to_i; rescue Exception; _gold = 0; end',
    "'gold = ' + _gold.to_s"
  ].join('\n'));
}

// --- act: actor ---------------------------------------------

function rbActorSet(p) {
  const id = rbInt(p.id, 1);
  const field = String(p.field == null ? '' : p.field);
  const vRaw = p.v;
  const prelude = [
    '_a = nil',
    'begin',
    '  _a = $game_actors[' + id + ']',
    'rescue Exception',
    '  _a = nil',
    'end',
    '_da = nil',
    'begin',
    '  _da = $data_actors ? $data_actors[' + id + '] : nil',
    'rescue Exception',
    '  _da = nil',
    'end'
  ];
  let body;
  if (field === 'name' || field === 'nickname' || field === 'desc') {
    const isDesc = field === 'desc';
    const isNick = field === 'nickname';
    const setter = isDesc ? 'description' : (isNick ? 'nickname' : 'name');
    const ivar = '@' + setter;
    body = [
      '_nv = ' + rbLit(vRaw == null ? '' : String(vRaw)),
      'if _a.nil?',
      '  ' + rbStr('нет актёра ' + id),
      'else'
    ];
    if (!isDesc) {
      body.push('  begin; _a.set_' + setter + '(_nv); rescue Exception; end');
      body.push('  begin; _a.' + setter + ' = _nv; rescue Exception; end');
    }
    body.push('  begin; _a.instance_variable_set(:' + ivar + ', _nv) if _a.respond_to?(:' + setter + '); rescue Exception; end');
    body.push('  begin; _da.' + setter + ' = _nv if _da && _da.respond_to?(:' + setter + '=); rescue Exception; end');
    body.push('  ' + rbStr('actor[' + id + '].' + field + ' = ') + ' + _nv');
    body.push('end');
  } else if (field === 'classId') {
    const cid = rbInt(vRaw, 1);
    body = [
      '_cid = ' + cid,
      'if _a.nil?',
      '  ' + rbStr('нет актёра ' + id),
      'else',
      '  begin',
      '    _a.change_class(_cid, true)',
      '  rescue Exception',
      '    begin',
      '      _a.change_class(_cid)',
      '    rescue Exception',
      '    end',
      '  end',
      '  begin; _a.instance_variable_set(:@class_id, _cid); rescue Exception; end',
      '  begin; _da.class_id = _cid if _da && _da.respond_to?(:class_id=); rescue Exception; end',
      '  begin; _a.refresh if _a.respond_to?(:refresh); rescue Exception; end',
      "  'actor[" + id + "].classId = ' + _cid.to_s",
      'end'
    ];
  } else if (field === 'level') {
    const lv = Math.max(1, Number(rbInt(vRaw, 1)));
    body = [
      '_lv = ' + lv,
      '_lv = 1 if _lv < 1',
      'if _a.nil?',
      '  ' + rbStr('нет актёра ' + id),
      'else',
      '  _set = false',
      '  begin',
      '    if _a.respond_to?(:change_level)',
      '      _a.change_level(_lv)',
      '      _set = true',
      '    end',
      '  rescue Exception',
      '    _set = false',
      '  end',
      '  if !_set',
      '    begin; _a.level = _lv; _set = true; rescue Exception; end',
      '  end',
      '  if !_set',
      '    begin; _a.instance_variable_set(:@level, _lv); _set = true; rescue Exception; end',
      '  end',
      '  begin; _a.refresh if _a.respond_to?(:refresh); rescue Exception; end',
      "  'actor[" + id + "].level = ' + (_a.respond_to?(:level) ? _a.level.to_s : _lv.to_s)",
      'end'
    ];
  } else if (field === 'exp') {
    const ex = Math.max(0, Number(rbInt(vRaw, 0)));
    body = [
      '_ex = ' + ex,
      'if _a.nil?',
      '  ' + rbStr('нет актёра ' + id),
      'else',
      '  _set = false',
      '  begin',
      '    if _a.respond_to?(:change_exp)',
      '      _a.change_exp(_ex, false)',
      '      _set = true',
      '    end',
      '  rescue Exception',
      '    _set = false',
      '  end',
      '  if !_set',
      '    begin; _a.exp = _ex; _set = true; rescue Exception; end',
      '  end',
      '  if !_set',
      '    begin; _a.instance_variable_set(:@exp, _ex); _set = true; rescue Exception; end',
      '  end',
      "  'actor[" + id + "].exp = ' + _ex.to_s",
      'end'
    ];
  } else if (field === 'hp' || field === 'mp' || field === 'tp') {
    const maxMethod = field === 'hp' ? 'mhp' : (field === 'mp' ? 'mmp' : 'max_tp');
    const val = Number(rbInt(vRaw, 0));
    body = [
      '_val = ' + String(val),
      '_val = 0 if _val < 0',
      'if _a.nil?',
      '  ' + rbStr('нет актёра ' + id),
      'else',
      '  if _a.respond_to?(:' + field + ')',
      '    begin',
      '      _mx = _a.' + maxMethod + '.to_i',
      '      _val = _mx if _mx > 0 && _val > _mx',
      '    rescue Exception',
      '    end',
      '    _set = false',
      '    begin; _a.' + field + ' = _val; _set = true; rescue Exception; end',
      '    if !_set',
      '      begin; _a.instance_variable_set(:@' + field + ', _val); _set = true; rescue Exception; end',
      '    end',
      '    ' + rbStr('actor[' + id + '].' + field + ' = ') + ' + _val.to_s',
      '  else',
      '    ' + rbStr('actor[' + id + '].' + field + ': не поддерживается движком'),
      '  end',
      'end'
    ];
  } else {
    return msgCode('неизвестное поле актёра: ' + field);
  }
  return rbCode(prelude.concat(body).join('\n'));
}

function rbActorParty(p) {
  const id = rbInt(p.id, 1);
  const inTeam = rbTruthy(p.inTeam == null ? p.in : p.inTeam);
  return rbCode([
    '_id = ' + id,
    '_in = ' + (inTeam ? 'true' : 'false'),
    'if _in',
    '  begin; $game_party.add_actor(_id); rescue Exception; end',
    'else',
    '  begin; $game_party.remove_actor(_id); rescue Exception; end',
    'end',
    '_plist = []',
    'begin',
    '  _plist = $game_party.members.map { |m| m.id.to_i } if $game_party.respond_to?(:members)',
    '  _plist = $game_party.actors.map { |m| m.id.to_i } if _plist.empty? && $game_party.respond_to?(:actors)',
    'rescue Exception',
    '  _plist = []',
    'end',
    'if _in && !_plist.include?(_id)',
    '  begin',
    '    _arr = $game_party.instance_variable_get(:@actors)',
    '    _act = $game_actors[_id]',
    '    _arr.push(_act) if _arr.is_a?(Array) && _act && !_arr.include?(_act)',
    '  rescue Exception',
    '  end',
    'end',
    "'actor " + id + " inParty=' + (_plist.include?(_id) ? 'true' : 'false')"
  ].join('\n'));
}

// --- act: map ------------------------------------------------

// Телепорт: reserve_transfer(map, x, y, dir) (VX/Ace) -> reserve_transfer(map, x, y)
// (XP) -> moveto(x, y) (мгновенно, без затемнения).
function rbTransfer(xExpr, yExpr, mExpr) {
  return [
    '_ok = false',
    'begin',
    '  _m0 = (' + mExpr + ').to_i',
    '  _m0 = (($game_map && $game_map.respond_to?(:map_id)) ? $game_map.map_id.to_i : 0) if _m0 <= 0',
    '  _tx = (' + xExpr + ').to_i',
    '  _ty = (' + yExpr + ').to_i',
    '  begin',
    '    $game_player.reserve_transfer(_m0, _tx, _ty, 0)',
    '    _ok = true',
    '  rescue Exception',
    '    _ok = false',
    '  end',
    '  if !_ok',
    '    begin',
    '      $game_player.reserve_transfer(_m0, _tx, _ty)',
    '      _ok = true',
    '    rescue Exception',
    '      _ok = false',
    '    end',
    '  end',
    '  if !_ok',
    '    begin',
    '      $game_player.moveto(_tx, _ty)',
    '      _ok = true',
    '    rescue Exception',
    '      _ok = false',
    '    end',
    '  end',
    'rescue Exception',
    '  _ok = false',
    'end'
  ].join('\n');
}

function rbMapTp(p) {
  const x = rbInt(p.x, 0);
  const y = rbInt(p.y, 0);
  const m = rbInt(p.mapId == null ? p.map_id : p.mapId, 0);
  return rbCode([
    '_x = ' + x,
    '_y = ' + y,
    '_m = ' + m,
    rbTransfer('_x', '_y', '_m'),
    "_ok ? ('tp ' + _m0.to_s + ' ' + _tx.to_s + ',' + _ty.to_s) : 'tp: не удалось'"
  ].join('\n'));
}

function rbMapTpEvent(p) {
  const eid = rbInt(p.id, 1);
  return rbCode([
    '_eid = ' + eid,
    '_ev = nil',
    'begin',
    '  _evs = ($game_map && $game_map.respond_to?(:events)) ? $game_map.events : nil',
    '  if _evs.is_a?(Hash)',
    '    _ev = _evs[_eid]',
    '    _ev = _evs[_eid.to_s] if _ev.nil?',
    '  elsif _evs.is_a?(Array)',
    '    _ev = _evs[_eid]',
    '  end',
    'rescue Exception',
    '  _ev = nil',
    'end',
    'if _ev.nil?',
    '  ' + rbStr('нет события ' + eid),
    'else',
    '  _x = _ev.x.to_i',
    '  _y = _ev.y.to_i',
    '  _m = 0',
    rbTransfer('_x', '_y', '_m'),
    "  _ok ? ('tpEvent " + eid + " -> ' + _tx.to_s + ',' + _ty.to_s) : 'tpEvent: не удалось'",
    'end'
  ].join('\n'));
}

// Переключение self-switch'ей всех событий текущей карты.
// RGSS3 (Ace): $game_self_switches[[map, ev, 'A']] (Game_SelfSwitches#[]=).
// RGSS1/2: $game_self_switches[[map, ev, 'A']] = true (хэш-таблица в Game_SelfSwitches).
function rbToggleSelfSwitch(chans) {
  return [
    '_gs = $game_self_switches',
    '_mid = ($game_map && $game_map.respond_to?(:map_id)) ? $game_map.map_id.to_i : 0',
    '_evs = ($game_map && $game_map.respond_to?(:events)) ? $game_map.events : nil',
    '_keys = []',
    'if _evs.is_a?(Hash)',
    '  _evs.each_key { |k| _keys << k }',
    'elsif _evs.is_a?(Array)',
    '  _evs.each_with_index { |e, i| _keys << i }',
    'end',
    '_chans = ' + rbArrOfStr(chans),
    '_cnt = 0',
    '_keys.each do |_eid|',
    '  _chans.each do |_ch|',
    '    begin',
    '      _key = [_mid, _eid, _ch]',
    '      _cur = false',
    '      begin',
    '        _cur = (_gs[_key] == true)',
    '      rescue Exception',
    '        _cur = false',
    '      end',
    '      _gs[_key] = !_cur',
    '      _cnt += 1',
    '    rescue Exception',
    '    end',
    '  end',
    'end',
    'begin; $game_map.need_refresh = true if $game_map && $game_map.respond_to?(:need_refresh=); rescue Exception; end',
    "'self-switch переключено: ' + _cnt.to_s"
  ].join('\n');
}

function rbMapToggleAllSelfSwitch() {
  return rbCode(rbToggleSelfSwitch(['A', 'B', 'C', 'D']));
}

function rbMapToggleAllConditions() {
  return rbCode(rbToggleSelfSwitch(['A']));
}

// --- act: common event ---------------------------------------

function rbCommonRun(p) {
  const id = rbInt(p.id, 1);
  return rbCode([
    '_id = ' + id,
    '_ok = false',
    'begin',
    '  if $game_temp.respond_to?(:reserve_common_event)',
    '    $game_temp.reserve_common_event(_id)',
    '    _ok = true',
    '  end',
    'rescue Exception',
    '  _ok = false',
    'end',
    'if !_ok',
    '  begin',
    '    $game_temp.common_event_id = _id',
    '    _ok = true',
    '  rescue Exception',
    '    _ok = false',
    '  end',
    'end',
    '_ok ? (' + rbStr('common event ') + ' + _id.to_s) : ' + rbStr('не удалось запустить общее событие')
  ].join('\n'));
}

// --- act: scene ----------------------------------------------

// Кандидаты классов сцены и варианты аргументов конструктора.
// RGSS3 (Ace): SceneManager.call(Scene_X) — $scene там нет;
// RGSS1/2 (XP/VX): $scene = Scene_X.new(...).
const SCENE_TABLE = {
  status: { cands: ['Scene_Status'], argvs: '[[], [0]]' },
  equip: { cands: ['Scene_Equip'], argvs: '[[], [0]]' },
  skill: { cands: ['Scene_Skill'], argvs: '[[], [0], [0, 0]]' },
  item: { cands: ['Scene_Item'], argvs: '[[], [0]]' },
  menu: { cands: ['Scene_Menu'], argvs: '[[], [0]]' },
  save: { cands: ['Scene_Save', 'Scene_File'], argvs: '[[], [true], [false, true, false], [true, false, false]]' },
  load: { cands: ['Scene_Load', 'Scene_File'], argvs: '[[], [false], [true, false, false], [false, true, false]]' },
  options: { cands: ['Scene_Options'], argvs: '[[], [0]]' },
  debug: { cands: ['Scene_Debug'], argvs: '[[], [0]]' },
  title: { cands: ['Scene_Title'], argvs: '[[]]' },
  map: { cands: ['Scene_Map'], argvs: '[[]]' },
  end: { cands: ['Scene_End', 'Scene_Gameover'], argvs: '[[]]' },
  gameover: { cands: ['Scene_Gameover', 'Scene_End'], argvs: '[[]]' }
};

function sceneEntry(name) {
  const raw = String(name == null ? '' : name).trim();
  const low = raw.toLowerCase().replace(/[^a-z]/g, '');
  if (SCENE_TABLE[low]) return SCENE_TABLE[low];
  if (/^Scene_/.test(raw)) return { cands: [raw], argvs: '[[], [0]]' };
  // Scene_Status / status / Status -> Scene_Status
  if (raw) {
    const cl = raw.replace(/^scene_/i, '');
    const cap = cl.charAt(0).toUpperCase() + cl.slice(1);
    return { cands: ['Scene_' + cap], argvs: '[[], [0]]' };
  }
  return SCENE_TABLE.menu;
}

function rbScenePush(p) {
  const e = sceneEntry(p.name);
  return rbCode([
    '_cands = ' + rbArrOfStr(e.cands),
    '_argvs = ' + e.argvs,
    '_done = nil',
    'begin',
    '  if defined?(SceneManager) && SceneManager.respond_to?(:call)',
    '    _cands.each do |_cn|',
    '      next unless Object.const_defined?(_cn)',
    '      begin',
    '        SceneManager.call(Object.const_get(_cn))',
    '        _done = _cn',
    '        break',
    '      rescue Exception',
    '        _done = nil',
    '      end',
    '    end',
    '  end',
    'rescue Exception',
    '  _done = nil',
    'end',
    'if _done.nil?',
    '  _cands.each do |_cn|',
    '    next unless Object.const_defined?(_cn)',
    '    _k = nil',
    '    begin',
    '      _k = Object.const_get(_cn)',
    '    rescue Exception',
    '      _k = nil',
    '    end',
    '    next if _k.nil?',
    '    _argvs.each do |_av|',
    '      begin',
    '        $scene = _k.new(*_av)',
    '        _done = _cn',
    '        break',
    '      rescue Exception',
    '      end',
    '    end',
    '    break if _done',
    '  end',
    'end',
    "_done ? ('scene = ' + _done.to_s) : ('нет класса ' + _cands.join('/'))"
  ].join('\n'));
}

function rbScenePop() {
  return rbCode([
    '_done = false',
    'if Object.const_defined?(:Scene_Map)',
    '  _k = Object.const_get(:Scene_Map)',
    '  if defined?(SceneManager) && SceneManager.respond_to?(:goto)',
    '    begin',
    '      SceneManager.goto(_k)',
    '      _done = true',
    '    rescue Exception',
    '      _done = false',
    '    end',
    '  end',
    '  if !_done',
    '    begin',
    '      $scene = _k.new',
    '      _done = true',
    '    rescue Exception',
    '      _done = false',
    '    end',
    '  end',
    'end',
    "_done ? 'scene = Scene_Map' : 'нет класса Scene_Map'"
  ].join('\n'));
}

// --- act: fix ------------------------------------------------

function rbFix(p) {
  const name = String(p.name == null ? '' : p.name);
  if (name === 'erasePicture') {
    return rbCode([
      '_done = false',
      'begin',
      '  if $game_screen.respond_to?(:clear_pictures)',
      '    $game_screen.clear_pictures',
      '    _done = true',
      '  end',
      'rescue Exception',
      '  _done = false',
      'end',
      'if !_done',
      '  begin',
      '    _pics = $game_screen.pictures',
      '    if _pics.is_a?(Hash)',
      '      _pics.each_value { |_p| _p.erase if _p.respond_to?(:erase) }',
      '      _done = true',
      '    elsif _pics.respond_to?(:each)',
      '      _pics.each { |_p| _p.erase if _p.respond_to?(:erase) }',
      '      _done = true',
      '    end',
      '  rescue Exception',
      '    _done = false',
      '  end',
      'end',
      "_done ? 'erasePicture: ok' : 'erasePicture: не удалось'"
    ].join('\n'));
  }
  if (name === 'clearEvent') {
    return rbCode([
      '_done = false',
      'begin',
      '  if $game_map.respond_to?(:interpreter) && $game_map.interpreter',
      '    _ip = $game_map.interpreter',
      '    begin',
      '      _ip.clear',
      '      _done = true',
      '    rescue Exception',
      '      _done = false',
      '    end',
      '    if !_done',
      '      begin',
      '        _ip.instance_variable_set(:@list, [])',
      '        _ip.instance_variable_set(:@index, 0)',
      '        _done = true',
      '      rescue Exception',
      '        _done = false',
      '      end',
      '    end',
      '  end',
      'rescue Exception',
      '  _done = false',
      'end',
      "_done ? 'clearEvent: ok' : 'clearEvent: не удалось'"
    ].join('\n'));
  }
  if (name === 'clearMoveRoute') {
    return rbCode([
      '_done = false',
      'begin',
      '  if $game_player.respond_to?(:force_move_route) && defined?(RPG::MoveRoute)',
      '    _mr = RPG::MoveRoute.new',
      '    _mr.list = [] if _mr.respond_to?(:list=)',
      '    _mr.repeat = false if _mr.respond_to?(:repeat=)',
      '    $game_player.force_move_route(_mr)',
      '    _done = true',
      '  end',
      'rescue Exception',
      '  _done = false',
      'end',
      'if !_done',
      '  begin',
      '    if $game_player.respond_to?(:move_route) && $game_player.move_route && $game_player.move_route.respond_to?(:list) && $game_player.move_route.list.is_a?(Array)',
      '      $game_player.move_route.list.clear',
      '      _done = true',
      '    end',
      '  rescue Exception',
      '    _done = false',
      '  end',
      'end',
      'if !_done',
      '  begin',
      '    $game_player.instance_variable_set(:@move_route_forcing, false)',
      '    _done = true',
      '  rescue Exception',
      '    _done = false',
      '  end',
      'end',
      "_done ? 'clearMoveRoute: ok' : 'clearMoveRoute: не удалось'"
    ].join('\n'));
  }
  if (name === 'closeWindow') {
    return rbCode([
      '_done = false',
      'begin',
      '  if $game_message.respond_to?(:clear)',
      '    $game_message.clear',
      '    _done = true',
      '  end',
      'rescue Exception',
      '  _done = false',
      'end',
      'if !_done',
      '  begin',
      '    $game_temp.message_window_showing = false',
      '    _done = true',
      '  rescue Exception',
      '    _done = false',
      '  end',
      'end',
      "_done ? 'closeWindow: ok' : 'closeWindow: не удалось'"
    ].join('\n'));
  }
  if (name === 'gotoTitle') return rbScenePush({ name: 'title' });
  if (name === 'gotoMap') return rbScenePush({ name: 'map' });
  if (name === 'fadeInScreen') {
    return rbCode([
      '_done = false',
      'begin',
      '  if $game_screen && $game_screen.respond_to?(:start_fadein)',
      '    $game_screen.start_fadein(30)',
      '    _done = true',
      '  end',
      'rescue Exception',
      '  _done = false',
      'end',
      'if !_done',
      '  begin',
      '    Graphics.fadein(30)',
      '    _done = true',
      '  rescue Exception',
      '    _done = false',
      '  end',
      'end',
      "_done ? 'fadeInScreen: ok' : 'fadeInScreen: не удалось'"
    ].join('\n'));
  }
  if (name === 'fixCrash') {
    return rbCode([
      'begin',
      '  $game_message.clear if $game_message && $game_message.respond_to?(:clear)',
      'rescue Exception',
      'end',
      'begin',
      '  $game_player.refresh if $game_player && $game_player.respond_to?(:refresh)',
      'rescue Exception',
      'end',
      'begin',
      '  Graphics.frame_reset if defined?(Graphics) && Graphics.respond_to?(:frame_reset)',
      'rescue Exception',
      'end',
      'begin',
      '  $game_map.need_refresh = true if $game_map && $game_map.respond_to?(:need_refresh=)',
      'rescue Exception',
      'end',
      "'fixCrash: ok'"
    ].join('\n'));
  }
  return msgCode('fix: неизвестное действие ' + name);
}

// --- act: enable ---------------------------------------------

function rbEnable(p) {
  const name = String(p.name == null ? '' : p.name).toLowerCase();
  const on = rbTruthy(p.on);
  if (name === 'noclip' || name === 'through') {
    return rbCode([
      '_v = ' + (on ? 'true' : 'false'),
      '_done = false',
      'begin',
      '  $game_player.through = _v',
      '  _done = true',
      'rescue Exception',
      '  _done = false',
      'end',
      'if !_done',
      '  begin',
      '    $game_player.instance_variable_set(:@through, _v)',
      '    _done = true',
      '  rescue Exception',
      '    _done = false',
      '  end',
      'end',
      "_done ? ('noclip = ' + _v.to_s) : 'noclip: не удалось'"
    ].join('\n'));
  }
  return msgCode('enable.' + name + ': not supported (RGSS-хук: только noclip)');
}

// --- act: god ------------------------------------------------

function rbGod(p) {
  const mode = String(p.mode == null ? 'hp' : p.mode).toLowerCase();
  const on = rbTruthy(p.on == null ? true : p.on);
  const value = Number(rbInt(p.value, 0));
  const max = rbTruthy(p.max == null ? true : p.max);
  return rbCode([
    '_mode = ' + rbStr(mode),
    '_on = ' + (on ? 'true' : 'false'),
    '_val = ' + String(value),
    '_max = ' + (max ? 'true' : 'false'),
    'if !_on',
    "  'god: off (эффект одноразовый — снимать нечего)'",
    'else',
    '  _ms = []',
    '  begin',
    '    _ms = $game_party.members if $game_party.respond_to?(:members)',
    '    _ms = $game_party.actors if (_ms.nil? || _ms.empty?) && $game_party.respond_to?(:actors)',
    '  rescue Exception',
    '    _ms = []',
    '  end',
    '  _ms = [] if _ms.nil?',
    '  _cnt = 0',
    '  _ms.each do |_a|',
    '    begin',
    '      case _mode',
    "      when 'hp'",
    '        _t = _max ? _a.mhp.to_i : _val',
    '        _t = 0 if _t < 0',
    '        _ok2 = false',
    '        begin; _a.hp = _t; _ok2 = true; rescue Exception; _ok2 = false; end',
    '        if !_ok2',
    '          begin; _a.instance_variable_set(:@hp, _t); _ok2 = true; rescue Exception; _ok2 = false; end',
    '        end',
    '        _cnt += 1 if _ok2',
    "      when 'mp'",
    '        _t = _max ? _a.mmp.to_i : _val',
    '        _t = 0 if _t < 0',
    '        _ok2 = false',
    '        begin; _a.mp = _t; _ok2 = true; rescue Exception; _ok2 = false; end',
    '        if !_ok2',
    '          begin; _a.instance_variable_set(:@mp, _t); _ok2 = true; rescue Exception; _ok2 = false; end',
    '        end',
    '        _cnt += 1 if _ok2',
    "      when 'tp'",
    '        if _a.respond_to?(:tp)',
    '          _mx = 100',
    '          begin; _mx = _a.max_tp.to_i; rescue Exception; _mx = 100; end',
    '          _t = _max ? _mx : _val',
    '          _t = 0 if _t < 0',
    '          _t = _mx if _t > _mx',
    '          _ok2 = false',
    '          begin; _a.tp = _t; _ok2 = true; rescue Exception; _ok2 = false; end',
    '          if !_ok2',
    '            begin; _a.instance_variable_set(:@tp, _t); _ok2 = true; rescue Exception; _ok2 = false; end',
    '          end',
    '          _cnt += 1 if _ok2',
    '        end',
    '      end',
    '    rescue Exception',
    '    end',
    '  end',
    "  'god ' + _mode + ': ' + _cnt.to_s + ' (' + (_max ? 'max' : _val.to_s) + ')'",
    'end'
  ].join('\n'));
}

// --- act: quick ----------------------------------------------

// Общие Ruby-хелперы: _set (hp/mp/tp с фолбэком на instance_variable_set),
// _party (XP: actors, VX/Ace: members), _enemies (XP: enemies, VX/Ace: members).
function rbQuickHelpers() {
  return [
    '_set = lambda do |_a, _k, _t|',
    '  _ok = false',
    '  begin',
    "    if _k == 'hp'",
    '      _a.hp = _t',
    "    elsif _k == 'mp'",
    '      _a.mp = _t',
    "    elsif _k == 'tp'",
    '      _a.tp = _t',
    '    end',
    '    _ok = true',
    '  rescue Exception',
    '    _ok = false',
    '  end',
    '  if !_ok',
    '    begin',
    "      _a.instance_variable_set(('@' + _k).to_sym, _t)",
    '      _ok = true',
    '    rescue Exception',
    '      _ok = false',
    '    end',
    '  end',
    '  _ok',
    'end',
    '_party = lambda do',
    '  _ms = []',
    '  begin',
    '    _ms = $game_party.members if $game_party.respond_to?(:members)',
    '    _ms = $game_party.actors if (_ms.nil? || _ms.empty?) && $game_party.respond_to?(:actors)',
    '  rescue Exception',
    '    _ms = []',
    '  end',
    '  _ms.is_a?(Array) ? _ms : []',
    'end',
    '_enemies = lambda do',
    '  _es = []',
    '  begin',
    '    _es = $game_troop.members if $game_troop.respond_to?(:members)',
    '    _es = $game_troop.enemies if (_es.nil? || _es.empty?) && $game_troop.respond_to?(:enemies)',
    '  rescue Exception',
    '    _es = []',
    '  end',
    '  _es.is_a?(Array) ? _es : []',
    'end'
  ];
}

function rbQuick(p) {
  const name = String(p.name == null ? '' : p.name);
  const H = rbQuickHelpers();

  if (name === 'recoverParty') {
    return rbCode(H.concat([
      '_cnt = 0',
      '_party.call.each do |_a|',
      '  begin',
      "    _set.call(_a, 'hp', _a.mhp.to_i)",
      "    _set.call(_a, 'mp', _a.mmp.to_i)",
      '    if _a.respond_to?(:tp) && _a.respond_to?(:max_tp)',
      "      _set.call(_a, 'tp', _a.max_tp.to_i)",
      '    end',
      '    _cnt += 1',
      '  rescue Exception',
      '  end',
      'end',
      "'recoverParty: ' + _cnt.to_s"
    ]).join('\n'));
  }
  if (name === 'partyHp1' || name === 'partyHp0' || name === 'lose') {
    const hp = name === 'partyHp1' ? '1' : '0';
    const lines = H.concat([
      '_cnt = 0',
      '_party.call.each do |_a|',
      '  begin',
      "    _set.call(_a, 'hp', " + hp + ')',
      '    _cnt += 1',
      '  rescue Exception',
      '  end',
      'end'
    ]);
    if (name === 'lose') {
      lines.push('begin');
      lines.push('  $game_temp.battle_result = 2 if $game_temp.respond_to?(:battle_result=)');
      lines.push('rescue Exception');
      lines.push('end');
    }
    lines.push("'" + name + ": ' + _cnt.to_s");
    return rbCode(lines.join('\n'));
  }
  if (name === 'enemyHp1' || name === 'enemyHpMax' || name === 'win') {
    const lines = H.concat([
      '_cnt = 0',
      '_enemies.call.each do |_e|',
      '  begin',
      name === 'enemyHp1' ? "    _set.call(_e, 'hp', 1)" : (name === 'enemyHpMax' ? "    _set.call(_e, 'hp', _e.mhp.to_i)" : "    _set.call(_e, 'hp', 0)"),
      '    _cnt += 1',
      '  rescue Exception',
      '  end',
      'end'
    ]);
    if (name === 'win') {
      lines.push('if _cnt <= 0');
      lines.push('  begin');
      lines.push('    $game_temp.battle_result = 0 if $game_temp.respond_to?(:battle_result=)');
      lines.push('    _cnt = 1');
      lines.push('  rescue Exception');
      lines.push('  end');
      lines.push('end');
    }
    lines.push("'" + name + ": ' + _cnt.to_s");
    return rbCode(lines.join('\n'));
  }
  if (name === 'escape') {
    return rbCode(H.concat([
      '_done = false',
      'begin',
      '  if $game_temp.respond_to?(:battle_result=)',
      '    $game_temp.battle_result = 1',
      '    _done = true',
      '  end',
      'rescue Exception',
      '  _done = false',
      'end',
      'if !_done',
      '  begin',
      '    if defined?(BattleManager) && BattleManager.respond_to?(:process_escape)',
      '      BattleManager.process_escape',
      '      _done = true',
      '    end',
      '  rescue Exception',
      '    _done = false',
      '  end',
      'end',
      "_done ? 'escape: ok' : 'escape: не в бою или не поддерживается'"
    ]).join('\n'));
  }
  return msgCode('quick: неизвестное действие ' + name);
}

// --- act: speed / exp / font ---------------------------------

function rbSpeed(p) {
  const mult = rbNum(p.mult, 1);
  return rbCode([
    '$ot_speed = {} unless $ot_speed.is_a?(Hash)',
    '_m = ' + mult + '.to_f',
    '_m = 1.0 if _m <= 0',
    "$ot_speed['mult'] = _m",
    '_ns = 4.0 + Math.log(_m) / Math.log(2.0)',
    '_ns = 1.0 if _ns < 1.0',
    '_ns = 12.0 if _ns > 12.0',
    '_ns = (_ns * 10).round / 10.0',
    '_done = false',
    'begin; $game_player.move_speed = _ns; _done = true; rescue Exception; _done = false; end',
    'if !_done',
    '  begin; $game_player.instance_variable_set(:@move_speed, _ns); _done = true; rescue Exception; _done = false; end',
    'end',
    "'speed x' + _m.to_s + ' -> move_speed ' + _ns.to_s"
  ].join('\n'));
}

function rbMoveSpeedAdd(p) {
  const n = Number(rbInt(p.n, 0));
  return rbCode([
    '$ot_speed = {} unless $ot_speed.is_a?(Hash)',
    '_add = ' + String(n),
    "$ot_speed['moveSpeedAdd'] = _add",
    '_ns = 4 + _add',
    '_ns = 1 if _ns < 1',
    '_ns = 12 if _ns > 12',
    '_done = false',
    'begin; $game_player.move_speed = _ns; _done = true; rescue Exception; _done = false; end',
    'if !_done',
    '  begin; $game_player.instance_variable_set(:@move_speed, _ns); _done = true; rescue Exception; _done = false; end',
    'end',
    "'move_speed = ' + _ns.to_s"
  ].join('\n'));
}

function rbExpMult(p) {
  const em = rbNum(p.n == null ? p.mult : p.n, 1);
  return rbCode([
    '$ot_speed = {} unless $ot_speed.is_a?(Hash)',
    '_em = ' + em + '.to_f',
    '_em = 1.0 if _em <= 0',
    "$ot_speed['expMult'] = _em",
    'begin',
    "  if !$ot_exp_patched && Object.const_defined?('Game_Actor')",
    "    _ga = Object.const_get('Game_Actor')",
    '    if _ga.method_defined?(:gain_exp) || _ga.private_method_defined?(:gain_exp)',
    '      _ga.class_eval do',
    '        unless method_defined?(:__ot_orig_gain_exp) || private_method_defined?(:__ot_orig_gain_exp)',
    '          alias_method :__ot_orig_gain_exp, :gain_exp',
    '          # : VX Ace зовёт gain_exp(exp), VX (RGSS2) — gain_exp(exp, show):',
    '          # обёртка с |*a| принимает любую арность и пробрасывает остаток.',
    '          define_method(:gain_exp) do |*a|',
    '            _mm = 1.0',
    '            begin',
    "              _mm = $ot_speed['expMult'].to_f if $ot_speed.is_a?(Hash) && $ot_speed['expMult']",
    '            rescue Exception',
    '              _mm = 1.0',
    '            end',
    '            _mm = 1.0 if _mm.nil? || _mm <= 0',
    '            __ot_orig_gain_exp((a[0].to_f * _mm).to_i, *a[1..-1])',
    '          end',
    '        end',
    '      end',
    '      $ot_exp_patched = true',
    '    end',
    '  end',
    'rescue Exception',
    'end',
    "'expMult = ' + _em.to_s + ($ot_exp_patched ? ' (gain_exp перехвачен)' : ' (сохранён; gain_exp не найден)')"
  ].join('\n'));
}

function rbFontSize(p) {
  const n = Number(rbInt(p.n == null ? p.fontSize : p.n, 100));
  return rbCode([
    '$ot_speed = {} unless $ot_speed.is_a?(Hash)',
    '_fs = ' + String(n),
    "$ot_speed['fontSize'] = _fs",
    '_ok = false',
    'begin',
    '  if defined?(OpenTranslatorLiveFont) && OpenTranslatorLiveFont.respond_to?(:set_pct)',
    '    _ok = OpenTranslatorLiveFont.set_pct(_fs) ? true : false',
    '  end',
    'rescue Exception',
    '  _ok = false',
    'end',
    "_ok ? ('fontSize = ' + _fs.to_s + '%') : ('fontSize: не удалось (' + _fs.to_s + '; допустимо 50..200)')"
  ].join('\n'));
}

function rbAlwaysSpeedUp(p) {
  const on = rbTruthy(p.on);
  return rbCode([
    '$ot_speed = {} unless $ot_speed.is_a?(Hash)',
    "$ot_speed['alwaysSpeedUp'] = " + (on ? 'true' : 'false'),
    "'alwaysSpeedUp: not supported в RGSS (значение сохранено)'"
  ].join('\n'));
}

// --- act: doc.get / doc.apply --------------------------------

function rbDocGet(p) {
  const which = String(p.which == null ? '' : p.which).toLowerCase();
  return rbCode([
    '_obj = nil',
    'case ' + rbStr(which),
    "when 'system' then _obj = $game_system",
    "when 'screen' then _obj = $game_screen",
    "when 'party' then _obj = $game_party",
    "when 'player' then _obj = $game_player",
    "when 'map' then _obj = $game_map",
    "when 'temp' then _obj = $game_temp",
    "when 'message' then _obj = $game_message",
    "when 'variables' then _obj = $game_variables",
    "when 'switches' then _obj = $game_switches",
    'else _obj = nil',
    'end',
    'if _obj.nil?',
    "  'null'",
    'else',
    '  _dump = nil',
    '  _dump = lambda do |_o, _d|',
    '    begin',
    '      if _o.nil? || _o == true || _o == false',
    '        _o',
    '      elsif _o.is_a?(Integer) || _o.is_a?(String)',
    '        _o',
    '      elsif _o.is_a?(Symbol)',
    '        _o.to_s',
    '      elsif _o.is_a?(Numeric)',
    '        (_o.respond_to?(:finite?) && !_o.finite?) ? _o.to_s : _o',
    '      elsif _d <= 0',
    "        (_o.respond_to?(:id) ? ('#' + _o.class.to_s + ' id=' + _o.id.to_s) : _o.class.to_s)",
    '      elsif _o.is_a?(Array)',
    '        _o[0, 200].map { |_e| _dump.call(_e, _d - 1) }',
    '      elsif _o.is_a?(Hash)',
    '        _hh = {}',
    '        _o.each do |_k, _v|',
    '          break if _hh.size >= 200',
    '          _hh[_k.to_s] = _dump.call(_v, _d - 1)',
    '        end',
    '        _hh',
    '      elsif _o.respond_to?(:instance_variables) && !_o.instance_variables.empty?',
    "        _hh = { '__class' => _o.class.to_s }",
    '        _o.instance_variables.each do |_iv|',
    '          begin',
    '            _hh[_iv.to_s] = _dump.call(_o.instance_variable_get(_iv), _d - 1)',
    '          rescue Exception',
    "            _hh[_iv.to_s] = '<ошибка>'",
    '          end',
    '        end',
    '        _hh',
    '      else',
    '        _o.to_s',
    '      end',
    '    rescue Exception',
    "      '<ошибка>'",
    '    end',
    '  end',
    '  _out = nil',
    '  begin',
    '    _out = JSON.generate(_dump.call(_obj, 2))',
    '  rescue Exception',
    "    _out = '{}'",
    '  end',
    '  _out',
    'end'
  ].join('\n'));
}

// --- реестр действий ----------------------------------------

// --- сканер значений (Data Lock) для RGSS ---------------------
// Ищет точное совпадение среди: переменных, переключателей (bool),
// золота, количеств предметов/оружия/брони, HP/MP/TP/уровня акторов.
// Результат: { ok, count, matches: [{k,id,label,v}] }.
function rbScanSearch(p) {
  const want = rbLit(p.value);
  return rbCode(`
_want = ${want}
_want = true if _want == 'true'
_want = false if _want == 'false'
if _want.is_a?(String) && _want =~ /\\A-?\\d+\\z/
  _want = _want.to_i
end
_is_num = _want.is_a?(Numeric)
_out = []
_add = lambda { |k, id, label, val| _out << { 'k' => k, 'id' => id, 'label' => label, 'v' => val } if _out.length < 300 }
begin
  _vd = $game_variables ? $game_variables.instance_variable_get(:@data) : nil
  if _vd
    nm = ($data_system && $data_system.variables) || []
    (1..._vd.size).each do |i|
      val = _vd[i]
      ok = false
      if _is_num
        ok = (val.is_a?(Numeric) && val == _want)
      else
        ok = (val == _want)
      end
      if ok
        n = nm[i].to_s
        _add.call('var', i, 'Переменная ' + i.to_s + (n.empty? ? '' : ': ' + n), val)
      end
    end
  end
rescue Exception
end
begin
  if _want == true || _want == false
    _sd = $game_switches ? $game_switches.instance_variable_get(:@data) : nil
    if _sd
      sn = ($data_system && $data_system.switches) || []
      (1..._sd.size).each do |i|
        val = (_sd[i] ? true : false)
        if val == _want
          n = sn[i].to_s
          _add.call('sw', i, 'Переключатель ' + i.to_s + (n.empty? ? '' : ': ' + n), val)
        end
      end
    end
  end
rescue Exception
end
begin
  if _is_num && $game_party && $game_party.gold == _want
    _add.call('gold', 0, 'Золото', $game_party.gold)
  end
rescue Exception
end
begin
  if _is_num && $game_party && $data_items
    (1...$data_items.size).each do |i|
      it = $data_items[i]
      next unless it
      cnt = ($game_party.item_number(it) rescue nil)
      _add.call('item', i, it.name.to_s + ' ×', cnt) if cnt && cnt == _want
    end
  end
rescue Exception
end
begin
  if _is_num && $game_party && $data_weapons
    (1...$data_weapons.size).each do |i|
      it = $data_weapons[i]
      next unless it
      cnt = ($game_party.item_number(it) rescue nil)
      _add.call('weapon', i, it.name.to_s + ' ×', cnt) if cnt && cnt == _want
    end
  end
rescue Exception
end
begin
  if _is_num && $game_party && $data_armors
    (1...$data_armors.size).each do |i|
      it = $data_armors[i]
      next unless it
      cnt = ($game_party.item_number(it) rescue nil)
      _add.call('armor', i, it.name.to_s + ' ×', cnt) if cnt && cnt == _want
    end
  end
rescue Exception
end
begin
  if _is_num && $game_actors && $data_actors
    (1...$data_actors.size).each do |aid|
      a = ($game_actors[aid] rescue nil)
      next unless a
      nm = ($data_actors[aid] && $data_actors[aid].name).to_s
      arr = [['actor_hp', 'HP', (a.hp rescue nil)], ['actor_mp', 'MP', (a.mp rescue nil)], ['actor_tp', 'TP', (a.respond_to?(:tp) ? (a.tp rescue nil) : nil)], ['actor_level', 'уровень', (a.level rescue nil)]]
      arr.each do |q|
        if !q[2].nil? && q[2] == _want
          _add.call(q[0], aid, nm + ': ' + q[1], q[2])
        end
      end
    end
  end
rescue Exception
end
{ 'ok' => true, 'count' => _out.length, 'matches' => _out }
`);
}

// Поставить блокировки сканера (Ruby-поток-$ot_scan_thread переприменяет
// значения каждые 0.4 с).
function rbLockScan(p) {
  const list = Array.isArray(p.list) ? p.list : [];
  const clean = [];
  for (let i = 0; i < list.length && clean.length < 200; i++) {
    const it = list[i];
    if (!it || typeof it !== 'object' || !it.k) continue;
    clean.push({ k: String(it.k), id: Number(it.id) || 0, v: it.v });
  }
  return rbCode(`
$ot_scan_locks = ${rbLit(clean)}
if ${clean.length} > 0 && (!$ot_scan_thread || (!$ot_scan_thread.alive? rescue true))
  $ot_scan_thread = Thread.new do
    loop do
      begin
        ls = $ot_scan_locks
        if ls.is_a?(Array) && !ls.empty?
          ls.each do |it|
            begin
              k = it['k'].to_s
              id = it['id'].to_i
              vv = it['v']
              if k == 'var'
                $game_variables[id] = vv if $game_variables
              elsif k == 'sw'
                $game_switches[id] = (vv ? true : false) if $game_switches
              elsif k == 'gold'
                if $game_party
                  cur = ($game_party.gold rescue 0).to_i
                  $game_party.gain_gold(vv.to_i - cur)
                end
              elsif k == 'item' || k == 'weapon' || k == 'armor'
                arr = k == 'item' ? $data_items : (k == 'weapon' ? $data_weapons : $data_armors)
                if $game_party && arr && arr[id]
                  itm = arr[id]
                  cur = ($game_party.item_number(itm) rescue 0).to_i
                  $game_party.gain_item(itm, vv.to_i - cur)
                end
              elsif k == 'actor_hp' || k == 'actor_mp' || k == 'actor_tp'
                a = ($game_actors[id] rescue nil)
                if a
                  n = vv.to_i
                  if k == 'actor_hp'
                    if a.respond_to?(:hp=)
                      a.hp = n
                    else
                      a.instance_variable_set(:@hp, [[n, 0].max, (a.mhp.to_i rescue n)].min)
                    end
                  elsif k == 'actor_mp'
                    if a.respond_to?(:mp=)
                      a.mp = n
                    else
                      a.instance_variable_set(:@mp, [[n, 0].max, (a.mmp.to_i rescue n)].min)
                    end
                  else
                    if a.respond_to?(:tp=)
                      a.tp = n
                    else
                      a.instance_variable_set(:@tp, n)
                    end
                  end
                end
              elsif k == 'actor_level'
                a = ($game_actors[id] rescue nil)
                if a
                  if a.respond_to?(:change_level)
                    a.change_level(vv.to_i)
                  elsif a.respond_to?(:level=)
                    a.level = vv.to_i
                  else
                    a.instance_variable_set(:@level, vv.to_i)
                  end
                end
              end
            rescue Exception
            end
          end
        end
      rescue Exception
      end
      sleep 0.4
    end
  end
end
'lock.scan: ' + ${clean.length}.to_s
`);
}

function rbLockScanRelease() {
  // : поток сканирования блокировок завершаем, иначе он вечно спит/просыпается.
  return rbCode("$ot_scan_locks = nil\nbegin\n  $ot_scan_thread.kill if $ot_scan_thread && $ot_scan_thread.alive?\nrescue Exception\nend\n$ot_scan_thread = nil\n'lock.scanRelease: ok'");
}

// --- событие карты: страницы и команды (действия) для RGSS -------
function rbMapEvent(p) {
  const id = rbInt(p.id, 1);
  return rbCode(`
_id = ${id}
ge = ($game_map && $game_map.events) ? $game_map.events[_id] : nil
if ge.nil?
  { 'ok' => false, 'error' => 'событие #' + _id.to_s + ' не найдено на этой карте' }
else
  data = (ge.instance_variable_get(:@event) rescue nil)
  data = ge if data.nil?
  pages = []
  pl = (data.respond_to?(:pages) ? (data.pages rescue nil) : nil) || []
  pl.each do |pg|
    lst = []
    raw = (pg.respond_to?(:list) ? (pg.list rescue nil) : nil) || []
    raw.each do |cm|
      begin
        pars = []
        cps = (cm.respond_to?(:parameters) ? cm.parameters : [])
        cps.each { |q| pars << ((q.is_a?(Numeric) || q.is_a?(String) || q == true || q == false || q.nil?) ? q : q.to_s) } if cps
        lst << { 'c' => (cm.respond_to?(:code) ? cm.code : 0), 'i' => (cm.respond_to?(:indent) ? cm.indent : 0), 'p' => pars }
      rescue Exception
      end
    end
    cond = {}
    begin
      cond['switch1Valid'] = pg.respond_to?(:condition) ? (pg.condition.switch1_valid rescue nil) : nil
    rescue Exception
    end
    pages << { 'trigger' => (pg.respond_to?(:trigger) ? (pg.trigger rescue nil) : nil), 'list' => lst, 'cond' => cond }
  end
  nm = (data.respond_to?(:name) ? (data.name rescue nil) : (ge.name rescue nil)).to_s
  { 'ok' => true, 'id' => _id, 'name' => nm, 'x' => (ge.x rescue 0), 'y' => (ge.y rescue 0), 'pages' => pages }
end
`);
}

// --- взаимодействие с событием карты (RGSS) ---------------------
function rbMapEventStart(p) {
  const id = rbInt(p.id, 1);
  return rbCode(`
_id = ${id}
ge = ($game_map && $game_map.events) ? $game_map.events[_id] : nil
if ge.nil?
  { 'ok' => false, 'error' => 'событие #' + _id.to_s + ' не найдено на этой карте' }
else
  lst = nil
  begin
    lst = ge.list if ge.respond_to?(:list)
  rescue Exception
    lst = nil
  end
  interp = nil
  begin
    interp = $game_map.interpreter if ($game_map && $game_map.respond_to?(:interpreter))
  rescue Exception
    interp = nil
  end
  begin
    interp = $game_map.instance_variable_get(:@interpreter) if interp.nil? && $game_map
  rescue Exception
  end
  if interp.nil?
    begin
      interp = $game_system.map_interpreter
    rescue Exception
      interp = nil
    end
  end
  if lst && !lst.empty? && interp && interp.respond_to?(:setup)
    begin
      interp.clear if interp.respond_to?(:clear)
    rescue Exception
    end
    begin
      interp.setup(lst, _id)
      { 'ok' => true, 'started' => true, 'cmds' => lst.size }
    rescue Exception
      begin
        interp.setup(lst)
        { 'ok' => true, 'started' => true, 'cmds' => lst.size }
      rescue Exception => e2
        { 'ok' => false, 'error' => 'setup: ' + e2.message.to_s }
      end
    end
  else
    { 'ok' => false, 'error' => 'интерпретатор или список команд недоступны' }
  end
end
`);
}

function rbMapEventSelfSwitch(p) {
  const id = rbInt(p.id, 1);
  const ch = rbStr(String(p.ch == null ? 'A' : p.ch).toUpperCase());
  const v = rbTruthy(p.v);
  return rbCode(`
_id = ${id}
_ch = ${ch}
_v = ${v ? 'true' : 'false'}
if _ch != 'A' && _ch != 'B' && _ch != 'C' && _ch != 'D'
  { 'ok' => false, 'error' => 'канал self-switch: A..D' }
else
  mid = ($game_map ? ($game_map.map_id rescue 0) : 0)
  $game_self_switches[[mid, _id, _ch]] = _v
  begin
    $game_map.refresh
  rescue Exception
  end
  { 'ok' => true, 'id' => _id, 'ch' => _ch, 'v' => _v }
end
`);
}

function rbMapEventErase(p) {
  const id = rbInt(p.id, 1);
  const erased = !(p.erased === false || p.erased === 0 || p.erased === '0' || p.erased === 'false');
  return rbCode(`
_id = ${id}
ge = ($game_map && $game_map.events) ? $game_map.events[_id] : nil
if ge.nil?
  { 'ok' => false, 'error' => 'событие #' + _id.to_s + ' не найдено' }
else
  ${erased ? "begin; ge.erase; rescue Exception; end" : "begin; ge.instance_variable_set(:@erased, false); ge.refresh if ge.respond_to?(:refresh); rescue Exception; end"}
  { 'ok' => true, 'id' => _id, 'erased' => ${erased ? 'true' : 'false'} }
end
`);
}

function rbMapEventMove(p) {
  const id = rbInt(p.id, 1);
  const x = rbInt(p.x, 0);
  const y = rbInt(p.y, 0);
  return rbCode(`
_id = ${id}
ge = ($game_map && $game_map.events) ? $game_map.events[_id] : nil
if ge.nil?
  { 'ok' => false, 'error' => 'событие #' + _id.to_s + ' не найдено' }
else
  _ok = false
  begin
    ge.moveto(${x}, ${y})
    _ok = true
  rescue Exception
  end
  if !_ok
    begin
      ge.instance_variable_set(:@x, ${x})
      ge.instance_variable_set(:@y, ${y})
      _ok = true
    rescue Exception
    end
  end
  { 'ok' => _ok, 'id' => _id, 'x' => ${x}, 'y' => ${y} }
end
`);
}

const GENERATORS = {
  'switch.set': rbSwitchSet,
  'var.set': rbVarSet,
  'item.set': rbItemSet,
  'item.gain': rbItemGain,
  'actor.set': rbActorSet,
  'actor.party': rbActorParty,
  'gold.set': rbGoldSet,
  'gold.gain': rbGoldGain,
  'map.tp': rbMapTp,
  'map.tpEvent': rbMapTpEvent,
  'map.toggleAllSelfSwitch': rbMapToggleAllSelfSwitch,
  'map.toggleAllConditions': rbMapToggleAllConditions,
  'common.run': rbCommonRun,
  'scene.push': rbScenePush,
  'scene.pop': rbScenePop,
  'fix': rbFix,
  'enable': rbEnable,
  'god': rbGod,
  'quick': rbQuick,
  'speed': rbSpeed,
  'moveSpeedAdd': rbMoveSpeedAdd,
  'expMult': rbExpMult,
  'fontSize': rbFontSize,
  'alwaysSpeedUp': rbAlwaysSpeedUp,
  'autosave': function () { return msgCode('autosave: not supported в RGSS-хуке'); },
  'saveNow': function () { return msgCode('saveNow: not supported (нет Scene_File-сейва из хука)'); },
  'lock.apply': function () { return msgCode('lock.apply: not supported в RGSS-хуке'); },
  'lock.release': function () { return msgCode('lock.release: not supported в RGSS-хуке'); },
  'doc.get': rbDocGet,
  'doc.apply': function () { return msgCode('doc.apply: not supported в RGSS-хуке'); },
  'scan.search': rbScanSearch,
  'lock.scan': rbLockScan,
  'lock.scanRelease': rbLockScanRelease,
  'map.event': rbMapEvent,
  'map.eventStart': rbMapEventStart,
  'map.eventSelfSwitch': rbMapEventSelfSwitch,
  'map.eventErase': rbMapEventErase,
  'map.eventMove': rbMapEventMove
};

const ACTS = Object.keys(GENERATORS);

// 0.86: честная карта неподдерживаемых в RGSS действий (XP/VX/VX Ace).
// API /api/cheat/act отвечает на них status:'unsupported' и НЕ ставит
// фиктивную команду в очередь хука (раньше в очередь уходил код-заглушка,
// а UI/история могли счесть это выполненной операцией).
// Причина и версии — для отчёта и UI (подсказка у кнопки).
const UNSUPPORTED = {
  autosave: 'автосохранение: в RGSS-хуке нет доступа к Scene_File/слоту сохранения; используйте штатное сохранение игры',
  saveNow: 'Backup SaveData Now: сцена сохранения (Scene_File) из хука не вызывается',
  saveRaw: 'SaveRaw: дамп сырых данных игры (Marshal) в RGSS-хуке не реализован',
  loadRaw: 'LoadRaw: загрузка сырых данных в RGSS-хуке не реализована',
  'lock.apply': 'Data Lock: удержание значений в RGSS-хуке не реализовано (нет фонового таймера записи)',
  'lock.release': 'Data Lock: снятие удержания в RGSS-хуке не реализовано',
  'doc.apply': 'DataEdit (запись данных): в RGSS-хуке не реализовано',
  alwaysSpeedUp: 'AlwaysSpeedUp: постоянное ускорение в RGSS-хуке не реализовано (значение только сохраняется)',
  'dataedit.write': 'DataEdit write: в RGSS-хуке не реализовано',
  mapEx: 'MapEx (вспомогательные данные карты): в RGSS-хуке не реализовано',
  scanLocks: 'сканер блокировок (scanLocks): в RGSS-хуке не реализован'
};

function unsupportedReason(act) {
  const k = String(act == null ? '' : act);
  if (Object.prototype.hasOwnProperty.call(UNSUPPORTED, k)) return UNSUPPORTED[k];
  if (!Object.prototype.hasOwnProperty.call(GENERATORS, k)) return 'действие не поддерживается RGSS-хуком: ' + k;
  return '';
}

// Статус действия для API: { status: 'ok'|'unsupported', reason? }.
function actStatus(act) {
  const why = unsupportedReason(act);
  return why ? { status: 'unsupported', reason: why } : { status: 'ok' };
}

// Аргументы приходят плоско ({gameExe, act, id, v, ...}) — как шлёт
// POST /api/cheat/act. Дополнительно понимаем вложенный args: {...}.
function normalizeArgs(args) {
  const a = (args && typeof args === 'object') ? args : {};
  if (a.args && typeof a.args === 'object' && !Array.isArray(a.args)) {
    return Object.assign({}, a, a.args);
  }
  return a;
}

function snapshotCode() {
  return SNAPSHOT_CODE;
}

function actCode(act, args) {
  const key = String(act == null ? '' : act);
  const gen = GENERATORS[key];
  const p = normalizeArgs(args);
  if (!gen) return msgCode('not supported: ' + key);
  try {
    return gen(p);
  } catch (e) {
    return msgCode('error: генератор ' + key + ': ' + String(e && e.message || e));
  }
}

module.exports = { snapshotCode, actCode, ACTS, UNSUPPORTED, unsupportedReason, actStatus };
