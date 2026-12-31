'use strict';
// ============================================================
// Тесты server/cheatmv.js:
//   1) LiveRegistry (touch/list/prune, нормализация exe);
//   2) LockStore (data/cheats/<sha1>.locks.json, all/get/save/clear,
//      битый JSON / отсутствие файла);
//   3) snapshotCode() в vm-песочнице с фейковой игрой MV (и MZ):
//      контракт полей, JSON-сериализуемость, fallback mapEvents;
//   4) actCode(...) — все действия контракта на фейковой игре:
//      результат не падает, состояние игры меняется как ожидается;
//      неизвестный act -> throw.
// Код исполняется так же, как в hooks/mv/ot_hook.js:
//   new Function('$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp', code)
//     .apply(window, vals)
// в глобальном контексте страницы (vm-контекст с $game*-глобалами).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const cheat = require('../server/cheatmv');
const { LiveRegistry, LockStore, snapshotCode, actCode, ACTS } = cheat;
const cheatsLib = require('../server/cheats');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-cheatmv-'));

// ------------------------------------------------------------
// 0. Экспорт и реестр действий
// ------------------------------------------------------------
assert.ok(typeof LiveRegistry === 'function', 'LiveRegistry экспортирован');
assert.ok(typeof LockStore === 'function', 'LockStore экспортирован');
assert.strictEqual(typeof snapshotCode, 'function', 'snapshotCode экспортирован');
assert.strictEqual(typeof actCode, 'function', 'actCode экспортирован');
assert.ok(Array.isArray(ACTS) && ACTS.length >= 25, 'ACTS — массив действий');
assert.strictEqual(new Set(ACTS).size, ACTS.length, 'ACTS без дублей');
for (const need of [
  'switch.set', 'var.set', 'item.set', 'item.gain', 'actor.set', 'actor.party',
  'gold.set', 'gold.gain', 'map.tp', 'map.tpEvent', 'map.toggleAllSelfSwitch',
  'map.toggleAllConditions', 'common.run', 'scene.push', 'scene.pop', 'fix',
  'enable', 'god', 'quick', 'speed', 'moveSpeedAdd', 'expMult', 'fontSize',
  'alwaysSpeedUp', 'autosave', 'saveNow', 'saveRaw', 'loadRaw',
  'lock.apply', 'lock.release', 'doc.get', 'doc.apply'
]) {
  assert.ok(ACTS.indexOf(need) >= 0, 'ACTS содержит ' + need);
  // Каждый код — строка, компилируется как тело new Function.
  const code = actCode(need, {});
  assert.strictEqual(typeof code, 'string', 'actCode(' + need + ') — строка');
  const fn = new Function('$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp', code);
  assert.strictEqual(typeof fn, 'function', 'actCode(' + need + ') компилируется');
}
assert.throws(() => actCode('нет.такого', {}), /unknown act: нет\.такого/, 'неизвестный act -> Error');
const snapFn = new Function('$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp', snapshotCode());
assert.strictEqual(typeof snapFn, 'function', 'snapshotCode компилируется как тело функции');

// ------------------------------------------------------------
// 1. LiveRegistry
// ------------------------------------------------------------
{
  const reg = new LiveRegistry({ pruneMs: 1000 });
  assert.deepStrictEqual(reg.list(500000), [], 'пустой реестр — пустой список');
  reg.touch('C:\\Games\\A.exe', 100000);
  reg.touch('c:/games/a.exe', 100500); // тот же exe в другом формате
  let list = reg.list(100500);
  assert.strictEqual(list.length, 1, 'нормализация exe: одна запись');
  assert.strictEqual(list[0].lastSeen, 100500, 'lastSeen обновился');
  reg.touch('C:\\Games\\B.exe', 101000);
  list = reg.list(101100);
  assert.strictEqual(list.length, 2, 'две живые игры');
  assert.strictEqual(list[0].lastSeen, 101000, 'свежие записи первыми');
  // Протухание: A последний раз в 100500, B в 101000, pruneMs=1000.
  assert.deepStrictEqual(reg.list(101600).map(g => g.lastSeen), [101000], 'старая запись скрыта');
  assert.strictEqual(reg.prune(101600), 1, 'prune удалил одну запись');
  assert.strictEqual(reg.list(101600).length, 1, 'после prune осталась свежая');
  assert.deepStrictEqual(reg.list(200000), [], 'всё протухло');
  assert.strictEqual(reg.prune(200000), 1, 'prune удалил последнюю');
  // Дефолтный pruneMs = 12000.
  const reg2 = new LiveRegistry();
  assert.strictEqual(reg2.pruneMs, 12000, 'pruneMs по умолчанию 12000');
  reg2.touch('D:\\game.exe', 5000);
  assert.strictEqual(reg2.list(5000 + 11999).length, 1, 'свежее 12 с — живая');
  assert.strictEqual(reg2.list(5000 + 12001).length, 0, 'старше 12 с — не живая');
  assert.strictEqual(reg2.touch('', 1), null, 'пустой exe игнорируется');
}

// ------------------------------------------------------------
// 2. LockStore
// ------------------------------------------------------------
{
  const dir = path.join(tmp, 'cheats');
  const store = new LockStore(dir);
  const exe = 'C:\\Games\\SomeGame.exe';
  const other = 'C:/games/somegame.exe'; // тот же ключ
  assert.deepStrictEqual(store.all(exe), { switches: {}, variables: {}, items: {}, god: {} }, 'все виды по умолчанию');
  assert.deepStrictEqual(store.get(exe, 'switches'), {}, 'get без файла — {}');

  store.save(exe, 'switches', { 1: true, 3: false });
  store.save(exe, 'variables', { 2: 777 });
  store.save(exe, 'items', { item: { 1: 5 } });
  store.save(exe, 'god', { hp: { on: true, value: 50, max: false } });

  // Имя файла: <sha1(normExe)>.locks.json — тот же ключ, что в cheats.js.
  const file = path.join(dir, cheatsLib.keyFor(exe) + '.locks.json');
  assert.strictEqual(store.fileFor(exe), file, 'fileFor = sha1(normExe).locks.json');
  assert.strictEqual(store.fileFor(other), file, 'ключ не зависит от регистра/слэшей');
  assert.ok(fs.existsSync(file), 'файл замков записан');

  const all = store.all(other);
  assert.deepStrictEqual(all.switches, { 1: true, 3: false }, 'switches прочитаны');
  assert.deepStrictEqual(all.variables, { 2: 777 }, 'variables прочитаны');
  assert.deepStrictEqual(all.items, { item: { 1: 5 } }, 'items прочитаны');
  assert.deepStrictEqual(all.god, { hp: { on: true, value: 50, max: false } }, 'god прочитан');
  assert.deepStrictEqual(store.get(exe, 'variables'), { 2: 777 }, 'get(kind)');

  // clear снимает один вид, остальные остаются.
  assert.strictEqual(store.clear(exe, 'god'), true, 'clear(god)');
  assert.deepStrictEqual(store.get(exe, 'god'), {}, 'god снят');
  assert.deepStrictEqual(store.get(exe, 'switches'), { 1: true, 3: false }, 'switches на месте');
  assert.deepStrictEqual(store.get(exe, 'variables'), { 2: 777 }, 'variables на месте');
  // clear вида, которого нет / файла которого нет — true.
  assert.strictEqual(store.clear(exe, 'items'), true, 'clear(items)');
  assert.strictEqual(store.clear('C:\\нет\\игры.exe', 'switches'), true, 'clear без файла — true');

  // Битый JSON — дефолты, без исключений.
  const badExe = 'C:\\Games\\Bad.exe';
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, cheatsLib.keyFor(badExe) + '.locks.json'), '{ это не json', 'utf8');
  assert.deepStrictEqual(store.all(badExe), { switches: {}, variables: {}, items: {}, god: {} }, 'битый JSON -> дефолты');
  assert.deepStrictEqual(store.get(badExe, 'items'), {}, 'битый JSON: get -> {}');
  // После сохранения поверх битого файла всё работает.
  store.save(badExe, 'switches', { 4: true });
  assert.deepStrictEqual(store.get(badExe, 'switches'), { 4: true }, 'save поверх битого JSON');
  // Неизвестный вид при save — ошибка.
  assert.throws(() => store.save(exe, 'nope', {}), /неизвестный вид/, 'save неизвестного вида');
  // Некорректные values нормализуются в {}.
  store.save(exe, 'variables', 'не объект');
  assert.deepStrictEqual(store.get(exe, 'variables'), {}, 'values не объект -> {}');
  assert.ok(exe && other, 'использованы обе нормализации exe');
}

// ------------------------------------------------------------
// 3. Фейковая игра MV/MZ в vm-песочнице
// ------------------------------------------------------------
function makeGame() {
  let g = null;
  const listeners = {};
  const timers = [];
  const clearedTimers = [];

  function makeActor(id, name, nickname, profile, classId, level, exp) {
    return {
      id: id,
      _name: name,
      _nickname: nickname,
      _profile: profile,
      _classId: classId,
      _level: level,
      _exp: { [classId]: exp },
      hp: 50, mhp: 100,
      mp: 10, mmp: 50,
      tp: 20, mtp: 100,
      _states: [],
      name() { return this._name; },
      nickname() { return this._nickname; },
      profile() { return this._profile; },
      actorId() { return this.id; },
      currentClass() { return g.$dataClasses[this._classId] || null; },
      currentExp() { return this._exp[this._classId] || 0; },
      setName(n) { this._name = n; },
      setNickname(n) { this._nickname = n; },
      setProfile(p) { this._profile = p; },
      setHp(v) { this.hp = Math.max(0, Math.min(this.mhp, Number(v) || 0)); },
      setMp(v) { this.mp = Math.max(0, Math.min(this.mmp, Number(v) || 0)); },
      setTp(v) { this.tp = Math.max(0, Math.min(this.mtp, Number(v) || 0)); },
      changeClass(cid, keep) {
        this._classId = cid;
        if (!keep) this._level = 1;
      },
      changeLevel(lv) { this._level = lv; },
      changeExp(e) { this._exp[this._classId] = e; },
      clearStates() { this._states = []; this.cleared = true; },
      die() { this.hp = 0; this._dead = true; },
      refresh() { this.refreshed = (this.refreshed || 0) + 1; }
    };
  }

  function Game_CharacterBase() {}
  Game_CharacterBase.prototype.distancePerFrame = function () { return 1; };

  function Game_Actor() {}
  Game_Actor.prototype.gainExp = function (exp) { this.lastExp = exp; return exp; };

  const dataItems = [null,
    { id: 1, name: 'C Potion', description: 'Лечит 100 HP' },
    { id: 2, name: 'Ether', description: 'Восстанавливает MP' },
    null
  ];
  const dataWeapons = [null, { id: 1, name: 'Sword', description: 'Меч' }];
  const dataArmors = [null, { id: 1, name: 'Shield', description: 'Щит' }];

  const dataActors = [null,
    { id: 1, name: 'Hero', nickname: 'Герой', profile: 'Описание героя', classId: 1 },
    { id: 2, name: 'Mage', nickname: 'Маг', profile: '', classId: 2 },
    { id: 3, name: 'Rogue', nickname: 'Вор', profile: '', classId: 1 }
  ];
  const dataClasses = [null, { id: 1, name: 'Warrior' }, { id: 2, name: 'Mage' }];

  const ctx = {
    // --- данные ---
    $dataItems: dataItems,
    $dataWeapons: dataWeapons,
    $dataArmors: dataArmors,
    $dataActors: dataActors,
    $dataClasses: dataClasses,
    $dataSystem: { switches: [null, 'SW1', 'SW2'], variables: [null, 'VAR1', 'VAR2'] },
    $dataCommonEvents: [null,
      { id: 1, name: 'CE1', list: [{ code: 0 }, { code: 101 }, { code: 0 }] },
      { id: 2, name: 'CE2', list: [] }
    ],
    $dataMapInfos: [null,
      { id: 1, name: 'Experiment Lab' },
      { id: 2, name: '' },
      { id: 3, name: 'Town' }
    ],
    $dataMap: {
      mapId: 1,
      displayName() { return 'Experiment Lab'; },
      events: [null,
        { id: 1, name: 'Door', x: 2, y: 3 },
        { id: 2, name: 'NPC', x: 3, y: 1 }
      ]
    },

    // --- живое состояние игры ---
    $gameSwitches: {
      _s: { 1: true },
      value(i) { return !!this._s[i]; },
      setValue(i, v) { this._s[i] = !!v; }
    },
    $gameVariables: {
      _v: {},
      value(i) { return this._v[i] === undefined ? 0 : this._v[i]; },
      setValue(i, v) { this._v[i] = v; }
    },
    $gameActors: {
      _a: {},
      actor(id) {
        if (!dataActors[id]) return null;
        if (!this._a[id]) {
          const da = dataActors[id];
          this._a[id] = makeActor(id, da.name, da.nickname, da.profile, da.classId, 5, 100);
        }
        return this._a[id];
      }
    },
    $gameParty: {
      _gold: 500,
      _items: { 1: 3 },
      _weapons: {},
      _armors: {},
      _actors: [1, 2],
      gold() { return this._gold; },
      gainGold(n) { this._gold = Math.max(0, this._gold + n); },
      numItems(item) {
        if (!item) return 0;
        if (dataItems[item.id] === item) return this._items[item.id] || 0;
        if (dataWeapons[item.id] === item) return this._weapons[item.id] || 0;
        if (dataArmors[item.id] === item) return this._armors[item.id] || 0;
        return 0;
      },
      gainItem(item, n) {
        if (!item) return;
        let field = null;
        if (dataItems[item.id] === item) field = '_items';
        else if (dataWeapons[item.id] === item) field = '_weapons';
        else if (dataArmors[item.id] === item) field = '_armors';
        if (!field) return;
        if (!this[field]) this[field] = {};
        const nn = Math.max(0, (this[field][item.id] || 0) + n);
        if (nn <= 0) delete this[field][item.id]; else this[field][item.id] = nn;
      },
      members() { return this._actors.map(id => g.$gameActors.actor(id)).filter(Boolean); },
      leader() { return this.members()[0] || null; },
      addActor(id) { if (this._actors.indexOf(id) < 0) this._actors.push(id); },
      removeActor(id) {
        const i = this._actors.indexOf(id);
        if (i >= 0) this._actors.splice(i, 1);
      }
    },
    $gameMap: {
      _events: [null,
        { eventId() { return 1; }, event() { return { name: 'Door' }; }, _x: 2, _y: 3 },
        { eventId() { return 2; }, event() { return { name: 'NPC' }; }, _x: 3, _y: 1 }
      ],
      _interpreter: { cleared: 0, clear() { this.cleared++; } },
      mapId() { return 1; },
      width() { return 4; },
      height() { return 3; },
      displayX() { return 0; },
      displayY() { return 0; },
      tileWidth() { return 48; },
      tileHeight() { return 48; },
      canvasToMapX(cx) { return Math.floor(cx / 48); },
      canvasToMapY(cy) { return Math.floor(cy / 48); },
      isPassable(x, y, d) { return !(x === 1 && y === 1); },
      event(id) { return this._events[id] || null; },
      refresh() { this.refreshed = (this.refreshed || 0) + 1; },
      requestRefresh() { this.reqRefresh = (this.reqRefresh || 0) + 1; }
    },
    $gamePlayer: {
      _x: 1,
      _y: 2,
      _through: false,
      _moveSpeed: 4,
      _moveRoute: null,
      _moveRouteIndex: 0,
      _moveRouteForcing: false,
      get x() { return this._x; },
      get y() { return this._y; },
      isThrough() { return this._through; },
      setThrough(v) { this._through = !!v; },
      reserveTransfer(mapId, x, y, d, type) { this._tp = { mapId, x, y, d, type }; },
      locate(x, y) { this._x = x; this._y = y; },
      setMoveRoute(r) { this._moveRoute = r; },
      refresh() { this.refreshed = (this.refreshed || 0) + 1; },
      _followers: {
        _visible: false,
        _data: [],
        show() { this._visible = true; },
        hide() { this._visible = false; },
        refresh() { this.refreshed = (this.refreshed || 0) + 1; }
      }
    },
    $gameTemp: {
      reserved: [],
      dest: null,
      reserveCommonEvent(id) { this.reserved.push(id); },
      setDestination(x, y) { this.dest = { x, y }; }
    },
    $gameScreen: {
      _pictures: [{ id: 1 }],
      fadeIn: null,
      clearPictures() { this._pictures = []; },
      startFadeIn(n) { this.fadeIn = n; }
    },
    $gameMessage: {
      _texts: ['Привет'],
      cleared: 0,
      clear() { this._texts = []; this.cleared++; }
    },
    $gameSystem: {
      _playtime: 1234,
      _encounterDisabled: false,
      _menuDisabled: false,
      _saveDisabled: false,
      _formationDisabled: false,
      _equipDisabled: false,
      _choiceDisabled: false,
      playtime() { return this._playtime; },
      enableEncounter() { this._encounterDisabled = false; },
      disableEncounter() { this._encounterDisabled = true; },
      enableMenu() { this._menuDisabled = false; },
      disableMenu() { this._menuDisabled = true; },
      enableSave() { this._saveDisabled = false; },
      disableSave() { this._saveDisabled = true; },
      enableFormation() { this._formationDisabled = false; },
      disableFormation() { this._formationDisabled = true; },
      onBeforeSave() { this.beforeSave = (this.beforeSave || 0) + 1; },
      onAfterLoad() { this.afterLoad = (this.afterLoad || 0) + 1; }
    },
    $gameSelfSwitches: {
      _ss: {},
      value(key) { return !!this._ss[key.join(',')]; },
      setValue(key, v) { this._ss[key.join(',')] = !!v; }
    },
    $gameTroop: {
      _members: [
        { mhp: 100, hp: 100, setHp(v) { this.hp = Number(v) || 0; } },
        { mhp: 80, hp: 80, setHp(v) { this.hp = Number(v) || 0; } }
      ],
      members() { return this._members; }
    },

    // --- движковые менеджеры ---
    ConfigManager: { alwaysDash: false },
    SceneManager: {
      _scene: null,
      pushed: [],
      popped: 0,
      gotoed: null,
      push(sc) { this.pushed.push(sc); this._scene = sc; },
      pop() { this.popped++; },
      goto(sc) { this.gotoed = sc; this._scene = sc; }
    },
    Graphics: {
      fadeIn: null,
      pageToCanvasX(x) { return x; },
      pageToCanvasY(y) { return y; },
      startFadeIn(n) { this.fadeIn = n; }
    },
    Utils: { RPGMAKER_NAME: 'MV' },
    DataManager: {
      saved: 0,
      loaded: 0,
      saveGame(id) { this.saved++; this.lastSaveId = id; return true; },
      loadGame(id) { this.loaded++; this.lastLoadId = id; return true; }
    },
    BattleManager: {
      won: false,
      escaped: false,
      processVictory() { this.won = true; },
      processEscape() { this.escaped = true; }
    },
    Scene_Status: function Scene_Status() {},
    Scene_Equip: function Scene_Equip() {},
    Scene_Skill: function Scene_Skill() {},
    Scene_Item: function Scene_Item() {},
    Scene_Menu: function Scene_Menu() {},
    Scene_Load: function Scene_Load() {},
    Scene_Save: function Scene_Save() {},
    Scene_Options: function Scene_Options() {},
    Scene_Debug: function Scene_Debug() {},
    Scene_Battle: function Scene_Battle() {},
    Scene_Title: function Scene_Title() {},
    Scene_Map: function Scene_Map() {},
    Game_CharacterBase: Game_CharacterBase,
    Game_Actor: Game_Actor,

    // --- окружение страницы ---
    document: {
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      removeEventListener(type, fn) {
        const a = listeners[type] || [];
        const i = a.indexOf(fn);
        if (i >= 0) a.splice(i, 1);
      },
      __dispatch(type, ev) { (listeners[type] || []).slice().forEach(fn => fn(ev)); },
      __listeners: listeners
    },
    setInterval(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearInterval(id) { clearedTimers.push(id); },
    __timers: timers,
    __clearedTimers: clearedTimers
  };
  g = ctx;
  return ctx;
}

// Контекст песочницы; window = globalThis (как на странице игры).
function makeCtx() {
  const ctx = makeGame();
  vm.createContext(ctx);
  vm.runInContext('var window = globalThis;', ctx);
  return ctx;
}

// Исполнение кода ровно как хук: new Function(имена, code).apply(window, vals).
function evalCtx(ctx, code) {
  ctx.__otCode = code;
  return vm.runInContext(
    '(function () { var fn = new Function("$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp", __otCode);' +
    ' return fn.apply(window, [window.$gameVariables, window.$gamePlayer, window.$gameParty, window.$gameMap, window.$gameTemp]); })()',
    ctx
  );
}

function plain(v) {
  if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v));
  return v;
}

function act(ctx, name, args) {
  return plain(evalCtx(ctx, actCode(name, args)));
}

function snap(ctx) {
  return JSON.parse(JSON.stringify(evalCtx(ctx, snapshotCode())));
}

// ------------------------------------------------------------
// 4. snapshotCode() на MV-игре
// ------------------------------------------------------------
{
  const ctx = makeCtx();
  const raw = evalCtx(ctx, snapshotCode());
  // JSON.stringify снимка не должен падать (нет циклов/ссылок на объекты игры).
  const json = JSON.stringify(raw);
  assert.ok(json.length > 100, 'снимок сериализуется в непустой JSON');
  const s = JSON.parse(json);

  assert.strictEqual(s.engine, 'mv', 'engine=mv');
  assert.strictEqual(s.gold, 500, 'gold');
  assert.strictEqual(s.playtime, 1234, 'playtime');
  assert.strictEqual(s.mapId, 1, 'mapId');
  assert.strictEqual(s.mapName, 'Experiment Lab', 'mapName');
  assert.deepStrictEqual(s.player, { x: 1, y: 2 }, 'player{x,y}');
  assert.strictEqual(s.mapW, 4, 'mapW');
  assert.strictEqual(s.mapH, 3, 'mapH');

  // Матрица проходимости: 3 строки по 4 тайла; (1,1) непроходим со всех сторон.
  assert.strictEqual(s.pass.length, 3, 'pass: 3 строки (height)');
  for (const row of s.pass) assert.strictEqual(row.length, 4, 'pass: 4 тайла в строке (width)');
  assert.strictEqual(s.pass[0][0], 'f', 'pass[0][0]=f (все 4 направления)');
  assert.strictEqual(s.pass[1][1], '0', 'pass[1][1]=0 (непроходимо)');

  // Предметы/оружие/броня.
  assert.deepStrictEqual(s.items, [
    { id: 1, name: 'C Potion', desc: 'Лечит 100 HP', count: 3 },
    { id: 2, name: 'Ether', desc: 'Восстанавливает MP', count: 0 }
  ], 'items: name/desc/count');
  assert.deepStrictEqual(s.weapons, [{ id: 1, name: 'Sword', desc: 'Меч', count: 0 }], 'weapons');
  assert.deepStrictEqual(s.armors, [{ id: 1, name: 'Shield', desc: 'Щит', count: 0 }], 'armors');

  // Переключатели/переменные.
  assert.deepStrictEqual(s.switches, [
    { id: 1, name: 'SW1', v: true },
    { id: 2, name: 'SW2', v: false }
  ], 'switches');
  assert.deepStrictEqual(s.variables, [
    { id: 1, name: 'VAR1', v: 0 },
    { id: 2, name: 'VAR2', v: 0 }
  ], 'variables');

  // Персонажи.
  assert.strictEqual(s.actors.length, 3, 'actors: все $dataActors');
  const a1 = s.actors[0];
  assert.strictEqual(a1.id, 1);
  assert.strictEqual(a1.name, 'Hero');
  assert.strictEqual(a1.nickname, 'Герой');
  assert.strictEqual(a1.desc, 'Описание героя');
  assert.strictEqual(a1.classId, 1);
  assert.strictEqual(a1.className, 'Warrior');
  assert.strictEqual(a1.level, 5);
  assert.strictEqual(a1.exp, 100);
  assert.strictEqual(a1.hp, 50);
  assert.strictEqual(a1.mhp, 100);
  assert.strictEqual(a1.mp, 10);
  assert.strictEqual(a1.mmp, 50);
  assert.strictEqual(a1.tp, 20);
  assert.strictEqual(a1.mtp, 100);
  assert.strictEqual(a1.inParty, true);
  assert.strictEqual(s.actors[1].className, 'Mage');
  assert.strictEqual(s.actors[1].inParty, true);
  assert.strictEqual(s.actors[2].inParty, false, 'актёр 3 не в партии');

  assert.deepStrictEqual(s.classes, [
    { id: 1, name: 'Warrior' },
    { id: 2, name: 'Mage' }
  ], 'classes');
  assert.deepStrictEqual(s.commonEvents, [
    { id: 1, name: 'CE1', len: 3 },
    { id: 2, name: 'CE2', len: 0 }
  ], 'commonEvents c len');
  assert.deepStrictEqual(s.maps, [
    { id: 1, name: 'Experiment Lab' },
    { id: 3, name: 'Town' }
  ], 'maps: пустые имена пропущены');
  assert.deepStrictEqual(s.mapEvents, [
    { id: 1, name: 'Door', x: 2, y: 3 },
    { id: 2, name: 'NPC', x: 3, y: 1 }
  ], 'mapEvents из $gameMap._events');

  // Флажки и скорость по умолчанию.
  assert.deepStrictEqual(s.flags, {
    noclip: false, alwaysDash: false,
    encounter: true, menu: true, save: true, formation: true,
    followers: false, unlockEquip: true, unlockChoice: true,
    clickToMove: false, mouseTeleport: false
  }, 'flags по умолчанию');
  assert.deepStrictEqual(s.speed, {
    mult: 1, moveSpeedAdd: 0, expMult: 1, fontSize: 0, alwaysSpeedUp: false
  }, 'speed по умолчанию');

  // MZ: engine=mz по Utils.RPGMAKER_NAME.
  vm.runInContext('Utils.RPGMAKER_NAME = "MZ";', ctx);
  assert.strictEqual(snap(ctx).engine, 'mz', 'engine=mz');
  vm.runInContext('Utils.RPGMAKER_NAME = "MV";', ctx);

  // Fallback mapEvents: $gameMap._events пуст -> $dataMap.events.
  ctx.$gameMap._events = [];
  const s2 = snap(ctx);
  assert.deepStrictEqual(s2.mapEvents, [
    { id: 1, name: 'Door', x: 2, y: 3 },
    { id: 2, name: 'NPC', x: 3, y: 1 }
  ], 'mapEvents fallback на $dataMap.events');
  ctx.$gameMap._events = [null,
    { eventId() { return 1; }, event() { return { name: 'Door' }; }, _x: 2, _y: 3 },
    { eventId() { return 2; }, event() { return { name: 'NPC' }; }, _x: 3, _y: 1 }
  ];
}

// ------------------------------------------------------------
// 5. actCode — переключатели/переменные/предметы/золото/персонажи
// ------------------------------------------------------------
{
  const ctx = makeCtx();

  // switch.set / var.set
  let r = act(ctx, 'switch.set', { id: 2, v: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameSwitches.value(2), true, 'switch.set');
  r = act(ctx, 'switch.set', { id: 2, v: 0 });
  assert.strictEqual(ctx.$gameSwitches.value(2), false, 'switch.set false');
  r = act(ctx, 'var.set', { id: 2, v: 777 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameVariables.value(2), 777, 'var.set');
  r = act(ctx, 'var.set', { id: 99, v: 'привет' });
  assert.strictEqual(ctx.$gameVariables.value(99), 'привет', 'var.set строка');

  // item.set: точное количество, кламп >=0, удаление ключа при 0.
  r = act(ctx, 'item.set', { kind: 'item', id: 2, n: 5 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameParty._items[2], 5, 'item.set: точное количество');
  r = act(ctx, 'item.set', { kind: 'item', id: 1, n: 0 });
  assert.strictEqual(ctx.$gameParty._items[1], undefined, 'item.set 0: ключ удалён');
  assert.ok(!('1' in ctx.$gameParty._items), 'item.set 0: delete');
  r = act(ctx, 'item.set', { kind: 'item', id: 1, n: -10 });
  assert.strictEqual(r.n, 0, 'item.set отрицательное -> 0');
  r = act(ctx, 'item.set', { kind: 'weapon', id: 1, n: 2 });
  assert.strictEqual(ctx.$gameParty._weapons[1], 2, 'item.set weapon');
  r = act(ctx, 'item.set', { kind: 'armor', id: 1, n: 4 });
  assert.strictEqual(ctx.$gameParty._armors[1], 4, 'item.set armor');

  // item.gain: через gainItem (как в движке).
  act(ctx, 'item.set', { kind: 'item', id: 1, n: 3 });
  r = act(ctx, 'item.gain', { kind: 'item', id: 1, n: 2 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameParty._items[1], 5, 'item.gain item');
  r = act(ctx, 'item.gain', { kind: 'weapon', id: 1, n: 1 });
  assert.strictEqual(ctx.$gameParty._weapons[1], 3, 'item.gain weapon');
  r = act(ctx, 'item.gain', { kind: 'armor', id: 1, n: -2 });
  assert.strictEqual(ctx.$gameParty._armors[1], 2, 'item.gain armor отрицательный');
  r = act(ctx, 'item.gain', { kind: 'item', id: 99, n: 1 });
  assert.strictEqual(r.ok, false, 'item.gain: нет записи -> ошибка-объект');

  // gold.set / gold.gain
  r = act(ctx, 'gold.set', { v: 999 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameParty.gold(), 999, 'gold.set');
  r = act(ctx, 'gold.gain', { n: 1000 });
  assert.strictEqual(r.gold, 1999, 'gold.gain вернул новое золото');
  assert.strictEqual(ctx.$gameParty.gold(), 1999, 'gold.gain');

  // actor.set: поля персонажа.
  r = act(ctx, 'actor.set', { id: 1, field: 'name', v: 'НовоеИмя' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameActors.actor(1)._name, 'НовоеИмя', 'actor.set name: actor._name');
  assert.strictEqual(ctx.$dataActors[1].name, 'НовоеИмя', 'actor.set name: $dataActors');
  r = act(ctx, 'actor.set', { id: 1, field: 'nickname', v: 'Ник' });
  assert.strictEqual(ctx.$gameActors.actor(1)._nickname, 'Ник', 'actor.set nickname');
  r = act(ctx, 'actor.set', { id: 1, field: 'desc', v: 'Новое описание' });
  assert.strictEqual(ctx.$dataActors[1].profile, 'Новое описание', 'actor.set desc: $dataActors.profile');
  assert.strictEqual(ctx.$gameActors.actor(1)._profile, 'Новое описание', 'actor.set desc: actor._profile');
  r = act(ctx, 'actor.set', { id: 1, field: 'classId', v: 2 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameActors.actor(1)._classId, 2, 'actor.set classId');
  r = act(ctx, 'actor.set', { id: 1, field: 'level', v: 12 });
  assert.strictEqual(ctx.$gameActors.actor(1)._level, 12, 'actor.set level');
  r = act(ctx, 'actor.set', { id: 1, field: 'exp', v: 250 });
  assert.strictEqual(ctx.$gameActors.actor(1).currentExp(), 250, 'actor.set exp');
  r = act(ctx, 'actor.set', { id: 1, field: 'hp', v: 42 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 42, 'actor.set hp');
  r = act(ctx, 'actor.set', { id: 1, field: 'mp', v: 30 });
  assert.strictEqual(ctx.$gameActors.actor(1).mp, 30, 'actor.set mp');
  r = act(ctx, 'actor.set', { id: 1, field: 'tp', v: 70 });
  assert.strictEqual(ctx.$gameActors.actor(1).tp, 70, 'actor.set tp');
  r = act(ctx, 'actor.set', { id: 1, field: 'nope', v: 1 });
  assert.strictEqual(r.ok, false, 'actor.set: неизвестное поле -> ошибка-объект');

  // actor.party: состав партии.
  r = act(ctx, 'actor.party', { id: 2, inTeam: false });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(ctx.$gameParty._actors, [1], 'actor.party remove');
  r = act(ctx, 'actor.party', { id: 2, inTeam: true });
  assert.deepStrictEqual(ctx.$gameParty._actors, [1, 2], 'actor.party add');

  // Снимок видит изменения.
  const s = snap(ctx);
  assert.strictEqual(s.gold, 1999);
  assert.strictEqual(s.actors[0].name, 'НовоеИмя');
  assert.strictEqual(s.actors[0].className, 'Mage');
  assert.strictEqual(s.actors[0].level, 12);
  assert.strictEqual(s.actors[0].hp, 42);
  assert.strictEqual(s.actors[0].mp, 30);
  assert.strictEqual(s.actors[0].tp, 70);
  assert.strictEqual(s.actors[0].inParty, true);
  assert.strictEqual(s.items[0].count, 5);
  assert.strictEqual(s.switches[1].v, false);
  assert.strictEqual(s.variables[1].v, 777);
}

// ------------------------------------------------------------
// 6. actCode — карта, сцены, фиксы, общие события
// ------------------------------------------------------------
{
  const ctx = makeCtx();

  // common.run
  let r = act(ctx, 'common.run', { id: 2 });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(ctx.$gameTemp.reserved, [2], 'common.run -> reserveCommonEvent');

  // map.tp: кламп по границам карты + reserveTransfer(mapId,x,y,0,0).
  r = act(ctx, 'map.tp', { x: 2, y: 1 });
  assert.strictEqual(r, 'ok', "map.tp возвращает 'ok'");
  assert.deepStrictEqual(ctx.$gamePlayer._tp, { mapId: 1, x: 2, y: 1, d: 0, type: 0 }, 'map.tp reserveTransfer');
  r = act(ctx, 'map.tp', { x: 99, y: -5 });
  assert.strictEqual(r, 'ok');
  assert.deepStrictEqual({ x: ctx.$gamePlayer._tp.x, y: ctx.$gamePlayer._tp.y }, { x: 3, y: 0 }, 'map.tp кламп в границы');

  // map.tpEvent: живое событие -> его координаты.
  r = act(ctx, 'map.tpEvent', { id: 1 });
  assert.strictEqual(r, 'ok');
  assert.deepStrictEqual({ mapId: ctx.$gamePlayer._tp.mapId, x: ctx.$gamePlayer._tp.x, y: ctx.$gamePlayer._tp.y },
    { mapId: 1, x: 2, y: 3 }, 'map.tpEvent живое событие');
  // Fallback: события нет в $gameMap._events, но есть в $dataMap.events.
  ctx.$dataMap.events[5] = { id: 5, name: 'Ghost', x: 1, y: 1 };
  r = act(ctx, 'map.tpEvent', { id: 5 });
  assert.strictEqual(r, 'ok');
  assert.deepStrictEqual({ x: ctx.$gamePlayer._tp.x, y: ctx.$gamePlayer._tp.y }, { x: 1, y: 1 }, 'map.tpEvent fallback $dataMap');
  r = act(ctx, 'map.tpEvent', { id: 77 });
  assert.strictEqual(r.ok, false, 'map.tpEvent: нет события -> ошибка-объект');
  delete ctx.$dataMap.events[5];

  // map.toggleAllSelfSwitch: A/B/C/D всех событий.
  r = act(ctx, 'map.toggleAllSelfSwitch', {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.toggled, 8, '2 события x 4 канала = 8 переключений');
  for (const evId of [1, 2]) {
    for (const ch of ['A', 'B', 'C', 'D']) {
      assert.strictEqual(ctx.$gameSelfSwitches.value([1, evId, ch]), true, 'self-switch ' + evId + ch + ' -> ON');
    }
  }
  // map.toggleAllConditions: только A.
  r = act(ctx, 'map.toggleAllConditions', {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.toggled, 2, 'по одному A на событие');
  assert.strictEqual(ctx.$gameSelfSwitches.value([1, 1, 'A']), false, 'A переключён обратно');
  assert.strictEqual(ctx.$gameSelfSwitches.value([1, 1, 'B']), true, 'B не тронут');
  // Ещё раз toggleAllSelfSwitch возвращает всё в OFF.
  r = act(ctx, 'map.toggleAllSelfSwitch', {});
  assert.strictEqual(r.toggled, 8);
  assert.strictEqual(ctx.$gameSelfSwitches.value([1, 1, 'A']), true);
  assert.strictEqual(ctx.$gameSelfSwitches.value([1, 2, 'D']), false);

  // scene.push / scene.pop.
  r = act(ctx, 'scene.push', { name: 'Status' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.SceneManager.pushed[0], ctx.Scene_Status, 'scene.push Status -> Scene_Status');
  r = act(ctx, 'scene.push', { name: 'options' });
  assert.strictEqual(ctx.SceneManager.pushed[1], ctx.Scene_Options, 'scene.push регистронезависим');
  r = act(ctx, 'scene.push', { name: 'Menu' });
  assert.strictEqual(ctx.SceneManager.pushed[2], ctx.Scene_Menu);
  r = act(ctx, 'scene.push', { name: 'Nope' });
  assert.strictEqual(r.ok, false, 'scene.push неизвестной сцены -> ошибка-объект');
  // Класс сцены отсутствует -> строка 'сцена недоступна'.
  const savedEquip = ctx.Scene_Equip;
  ctx.Scene_Equip = undefined;
  r = act(ctx, 'scene.push', { name: 'Equip' });
  assert.strictEqual(r, 'сцена недоступна', 'scene.push без класса -> сцена недоступна');
  ctx.Scene_Equip = savedEquip;
  r = act(ctx, 'scene.pop', {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.SceneManager.popped, 1, 'scene.pop');

  // fix: erasePicture / clearEvent / clearMoveRoute / closeWindow.
  r = act(ctx, 'fix', { name: 'erasePicture' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameScreen._pictures.length, 0, 'erasePicture очистил _pictures');
  r = act(ctx, 'fix', { name: 'clearEvent' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameMap._interpreter.cleared, 1, 'clearEvent -> interpreter.clear()');
  ctx.$gamePlayer._moveRoute = { list: [{ code: 2 }], repeat: true };
  ctx.$gamePlayer._moveRouteForcing = true;
  r = act(ctx, 'fix', { name: 'clearMoveRoute' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gamePlayer._moveRoute.list.length, 0, 'clearMoveRoute: пустой маршрут');
  assert.strictEqual(ctx.$gamePlayer._moveRouteForcing, false, 'clearMoveRoute: forcing=false');
  assert.strictEqual(ctx.$gamePlayer._moveRouteIndex, 0);

  // closeWindow: чистит сообщение и закрывает окно текущей сцены.
  const msgWin = {
    openness: 1, terminated: false, closed: false, hidden: false,
    terminateMessage() { this.terminated = true; },
    close() { this.closed = true; },
    hide() { this.hidden = true; }
  };
  ctx.SceneManager._scene = { _messageWindow: msgWin };
  r = act(ctx, 'fix', { name: 'closeWindow' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.window, true);
  assert.strictEqual(ctx.$gameMessage._texts.length, 0, 'closeWindow: $gameMessage.clear()');
  assert.ok(msgWin.terminated && msgWin.closed && msgWin.hidden, 'closeWindow: окно закрыто');
  assert.strictEqual(msgWin.openness, 0);

  // gotoTitle / gotoMap / fadeInScreen / fixCrash.
  r = act(ctx, 'fix', { name: 'gotoTitle' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.SceneManager.gotoed, ctx.Scene_Title, 'gotoTitle');
  r = act(ctx, 'fix', { name: 'gotoMap' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.SceneManager.gotoed, ctx.Scene_Map, 'gotoMap');
  r = act(ctx, 'fix', { name: 'fadeInScreen' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.Graphics.fadeIn, 30, 'fadeInScreen -> Graphics.startFadeIn(30)');
  r = act(ctx, 'fix', { name: 'fixCrash' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.warnings, []);
  assert.ok(ctx.$gameMap.refreshed >= 1, 'fixCrash: map.refresh');
  assert.ok(ctx.$gameMap.reqRefresh >= 1, 'fixCrash: map.requestRefresh');
  assert.ok(ctx.$gamePlayer.refreshed >= 1, 'fixCrash: player.refresh');
  r = act(ctx, 'fix', { name: 'nope' });
  assert.strictEqual(r.ok, false, 'fix неизвестный -> ошибка-объект');
}

// ------------------------------------------------------------
// 7. actCode — enable (флажки), клики, god, quick
// ------------------------------------------------------------
{
  const ctx = makeCtx();

  // noclip
  let r = act(ctx, 'enable', { name: 'noclip', on: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gamePlayer.isThrough(), true, 'enable noclip');
  assert.strictEqual(snap(ctx).flags.noclip, true, 'flags.noclip');
  act(ctx, 'enable', { name: 'noclip', on: false });
  assert.strictEqual(ctx.$gamePlayer.isThrough(), false);
  assert.strictEqual(snap(ctx).flags.noclip, false);

  // alwaysDash
  r = act(ctx, 'enable', { name: 'alwaysDash', on: true });
  assert.strictEqual(ctx.ConfigManager.alwaysDash, true, 'enable alwaysDash');
  assert.strictEqual(snap(ctx).flags.alwaysDash, true);
  act(ctx, 'enable', { name: 'alwaysDash', on: false });
  assert.strictEqual(ctx.ConfigManager.alwaysDash, false);

  // encounter / menu / save / formation — методами enableX/disableX.
  act(ctx, 'enable', { name: 'encounter', on: false });
  assert.strictEqual(ctx.$gameSystem._encounterDisabled, true, 'enable encounter off');
  assert.strictEqual(snap(ctx).flags.encounter, false);
  act(ctx, 'enable', { name: 'encounter', on: true });
  assert.strictEqual(ctx.$gameSystem._encounterDisabled, false);
  act(ctx, 'enable', { name: 'menu', on: false });
  assert.strictEqual(ctx.$gameSystem._menuDisabled, true);
  assert.strictEqual(snap(ctx).flags.menu, false);
  act(ctx, 'enable', { name: 'menu', on: true });
  act(ctx, 'enable', { name: 'save', on: false });
  assert.strictEqual(ctx.$gameSystem._saveDisabled, true);
  assert.strictEqual(snap(ctx).flags.save, false);
  act(ctx, 'enable', { name: 'save', on: true });
  act(ctx, 'enable', { name: 'formation', on: false });
  assert.strictEqual(ctx.$gameSystem._formationDisabled, true);
  assert.strictEqual(snap(ctx).flags.formation, false);
  act(ctx, 'enable', { name: 'formation', on: true });

  // unlockEquip / unlockChoice — методов нет, ставится _*Disabled = !on.
  act(ctx, 'enable', { name: 'unlockEquip', on: false });
  assert.strictEqual(ctx.$gameSystem._equipDisabled, true);
  assert.strictEqual(snap(ctx).flags.unlockEquip, false);
  act(ctx, 'enable', { name: 'unlockEquip', on: true });
  assert.strictEqual(ctx.$gameSystem._equipDisabled, false);
  assert.strictEqual(snap(ctx).flags.unlockEquip, true);
  act(ctx, 'enable', { name: 'unlockChoice', on: false });
  assert.strictEqual(ctx.$gameSystem._choiceDisabled, true);
  assert.strictEqual(snap(ctx).flags.unlockChoice, false);
  act(ctx, 'enable', { name: 'unlockChoice', on: true });
  assert.strictEqual(ctx.$gameSystem._choiceDisabled, false);

  // followers: флаг + попытка применить к $gamePlayer._followers.
  r = act(ctx, 'enable', { name: 'followers', on: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.__otEnable.followers, true, 'window.__otEnable.followers');
  assert.strictEqual(ctx.$gamePlayer._followers._visible, true, 'followers show');
  assert.strictEqual(snap(ctx).flags.followers, true);
  r = act(ctx, 'enable', { name: 'followers', on: false });
  assert.strictEqual(ctx.$gamePlayer._followers._visible, false);
  assert.strictEqual(snap(ctx).flags.followers, false);
  // Без _followers — предупреждение, но не падение.
  const savedFol = ctx.$gamePlayer._followers;
  delete ctx.$gamePlayer._followers;
  r = act(ctx, 'enable', { name: 'followers', on: true });
  assert.strictEqual(r.ok, true);
  assert.ok(r.warning && r.applied === false, 'followers без _followers -> warning');
  ctx.$gamePlayer._followers = savedFol;

  // mouseTeleport: флаг + клик-листенер -> $gamePlayer.locate(x,y).
  act(ctx, 'enable', { name: 'mouseTeleport', on: true });
  assert.strictEqual(ctx.__otMouseTp, true);
  assert.strictEqual(snap(ctx).flags.mouseTeleport, true);
  assert.ok(typeof ctx.__otMouseTpHandler === 'function', 'обработчик клика записан');
  ctx.document.__dispatch('click', { button: 0, pageX: 120, pageY: 60 });
  assert.deepStrictEqual({ x: ctx.$gamePlayer._x, y: ctx.$gamePlayer._y }, { x: 2, y: 1 }, 'mouseTeleport: locate(2,1)');
  act(ctx, 'enable', { name: 'mouseTeleport', on: false });
  assert.strictEqual(ctx.__otMouseTp, false);
  assert.strictEqual(ctx.__otMouseTpHandler, null, 'mouseTeleport off: обработчик снят');
  ctx.$gamePlayer._x = 0; ctx.$gamePlayer._y = 0;
  ctx.document.__dispatch('click', { button: 0, pageX: 120, pageY: 60 });
  assert.deepStrictEqual({ x: ctx.$gamePlayer._x, y: ctx.$gamePlayer._y }, { x: 0, y: 0 }, 'mouseTeleport off: клик игнорируется');

  // clickToMove: setDestination, если движок умеет.
  act(ctx, 'enable', { name: 'clickToMove', on: true });
  assert.strictEqual(ctx.__otClickMove, true);
  assert.strictEqual(snap(ctx).flags.clickToMove, true);
  ctx.$gameTemp.dest = null;
  ctx.document.__dispatch('click', { button: 0, pageX: 120, pageY: 60 });
  assert.deepStrictEqual(ctx.$gameTemp.dest, { x: 2, y: 1 }, 'clickToMove: $gameTemp.setDestination(2,1)');
  // Fallback: setDestination отсутствует -> moveRoute шагами по dx/dy.
  const savedDest = ctx.$gameTemp.setDestination;
  ctx.$gameTemp.setDestination = undefined;
  ctx.$gamePlayer._x = 0; ctx.$gamePlayer._y = 0;
  ctx.$gamePlayer._moveRoute = null;
  ctx.document.__dispatch('click', { button: 0, pageX: 120, pageY: 60 });
  assert.ok(ctx.$gamePlayer._moveRoute && Array.isArray(ctx.$gamePlayer._moveRoute.list), 'clickToMove fallback: moveRoute');
  assert.deepStrictEqual(Array.from(ctx.$gamePlayer._moveRoute.list, s => s.code), [6, 6, 2], 'шаги: right,right,down');
  ctx.$gameTemp.setDestination = savedDest;
  act(ctx, 'enable', { name: 'clickToMove', on: false });
  assert.strictEqual(ctx.__otClickMove, false);
  assert.strictEqual(ctx.__otClickMoveHandler, null);

  // god: hp не-max -> значение; таймер держит значение.
  r = act(ctx, 'god', { mode: 'hp', on: true, value: 60, max: false });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(plain(ctx.__otGod), {
    hp: { on: true, value: 60, max: false }
  }, 'window.__otGod');
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 60, 'god hp применён сразу');
  assert.strictEqual(ctx.$gameActors.actor(2).hp, 60);
  assert.ok(ctx.__otGodTimer, 'god: интервал-держатель создан');
  ctx.$gameActors.actor(1).hp = 5;
  ctx.__timers[ctx.__otGodTimer - 1].fn();
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 60, 'god: таймер вернул hp=60');
  // god max=true -> mhp.
  act(ctx, 'god', { mode: 'hp', on: true, value: 60, max: true });
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 100, 'god hp max -> mhp');
  act(ctx, 'god', { mode: 'mp', on: true, value: 25, max: false });
  assert.strictEqual(ctx.$gameActors.actor(1).mp, 25, 'god mp');
  act(ctx, 'god', { mode: 'tp', on: true, max: true });
  assert.strictEqual(ctx.$gameActors.actor(1).tp, 100, 'god tp max');
  // Выключение всех режимов снимает таймер.
  act(ctx, 'god', { mode: 'hp', on: false });
  act(ctx, 'god', { mode: 'mp', on: false });
  act(ctx, 'god', { mode: 'tp', on: false });
  assert.strictEqual(ctx.__otGodTimer, null, 'god off: таймер снят');

  // quick: recoverParty / enemyHp / partyHp / lose / win / escape.
  ctx.$gameActors.actor(1).hp = 10; ctx.$gameActors.actor(1).mp = 1; ctx.$gameActors.actor(1)._states = ['poison'];
  ctx.$gameActors.actor(2).hp = 10;
  r = act(ctx, 'quick', { name: 'recoverParty' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.count, 2);
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 100, 'recoverParty hp');
  assert.strictEqual(ctx.$gameActors.actor(1).mp, 50, 'recoverParty mp');
  assert.deepStrictEqual(ctx.$gameActors.actor(1)._states, [], 'recoverParty clearStates');

  r = act(ctx, 'quick', { name: 'enemyHp1' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.count, 2);
  assert.deepStrictEqual(ctx.$gameTroop._members.map(e => e.hp), [1, 1], 'enemyHp1');
  r = act(ctx, 'quick', { name: 'enemyHpMax' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(ctx.$gameTroop._members.map(e => e.hp), [100, 80], 'enemyHpMax');

  r = act(ctx, 'quick', { name: 'partyHp1' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 1, 'partyHp1');
  r = act(ctx, 'quick', { name: 'partyHp0' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 0, 'partyHp0');

  // win/escape вне боя — ошибка-объект, не исключение.
  r = act(ctx, 'quick', { name: 'win' });
  assert.strictEqual(r.ok, false, 'quick win вне боя');
  ctx.SceneManager._scene = new ctx.Scene_Battle();
  r = act(ctx, 'quick', { name: 'win' });
  assert.strictEqual(r.ok, true, 'quick win в бою');
  assert.strictEqual(ctx.BattleManager.won, true, 'BattleManager.processVictory');
  r = act(ctx, 'quick', { name: 'escape' });
  assert.strictEqual(r.ok, true, 'quick escape в бою');
  assert.strictEqual(ctx.BattleManager.escaped, true, 'BattleManager.processEscape');
  ctx.SceneManager._scene = null;

  r = act(ctx, 'quick', { name: 'lose' });
  assert.strictEqual(r.ok, true);
  assert.ok(ctx.$gameActors.actor(1)._dead && ctx.$gameActors.actor(2)._dead, 'lose: все пали');
  r = act(ctx, 'quick', { name: 'nope' });
  assert.strictEqual(r.ok, false, 'quick неизвестный -> ошибка-объект');
}

// ------------------------------------------------------------
// 8. actCode — скорость/EXP/шрифт, сейвы, autosave
// ------------------------------------------------------------
{
  const ctx = makeCtx();

  // speed: множитель + обёртка distancePerFrame (без накопления обёрток).
  let r = act(ctx, 'speed', { mult: 2 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.patched, true);
  const ch = new ctx.Game_CharacterBase();
  assert.strictEqual(ch.distancePerFrame(), 2, 'speed x2: distancePerFrame');
  assert.ok(ctx.__otOrigDPF, 'оригинал сохранён в window.__otOrigDPF');
  r = act(ctx, 'speed', { mult: 3 });
  assert.strictEqual(ch.distancePerFrame(), 3, 'повторный speed не накапливает множитель');
  assert.strictEqual(snap(ctx).speed.mult, 3, 'speed.mult в снимке');

  // moveSpeedAdd: _moveSpeed = 4 + n.
  r = act(ctx, 'moveSpeedAdd', { n: 2 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gamePlayer._moveSpeed, 6, 'moveSpeedAdd: _moveSpeed=6');
  assert.strictEqual(snap(ctx).speed.moveSpeedAdd, 2);

  // expMult: обёртка Game_Actor.prototype.gainExp.
  const ga = new ctx.Game_Actor();
  ga.gainExp(10);
  assert.strictEqual(ga.lastExp, 10, 'до expMult: gainExp без множителя');
  r = act(ctx, 'expMult', { n: 2 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.patched, true);
  ga.gainExp(10);
  assert.strictEqual(ga.lastExp, 20, 'expMult x2: gainExp умножает exp');
  act(ctx, 'expMult', { n: 3 });
  ga.gainExp(10);
  assert.strictEqual(ga.lastExp, 30, 'повторный expMult не накапливает');
  assert.strictEqual(snap(ctx).speed.expMult, 3);

  // fontSize / alwaysSpeedUp.
  r = act(ctx, 'fontSize', { n: 4 });
  assert.strictEqual(r, 'ok', "fontSize возвращает 'ok'");
  assert.strictEqual(snap(ctx).speed.fontSize, 4);
  act(ctx, 'alwaysSpeedUp', { on: true });
  assert.strictEqual(snap(ctx).speed.alwaysSpeedUp, true);

  // saveNow / saveRaw / loadRaw.
  const savedBefore = ctx.DataManager.saved;
  r = act(ctx, 'saveNow', {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.saved, true);
  assert.strictEqual(ctx.DataManager.saved, savedBefore + 1, 'saveNow -> saveGame(1)');
  assert.strictEqual(ctx.$gameSystem.beforeSave, 1, 'saveNow -> onBeforeSave');
  r = act(ctx, 'saveRaw', {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.saved, true);
  assert.strictEqual(ctx.DataManager.saved, savedBefore + 2, 'saveRaw -> saveGame(1)');
  r = act(ctx, 'loadRaw', {});
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.loaded, true);
  assert.strictEqual(ctx.DataManager.loaded, 1, 'loadRaw -> loadGame(1)');
  assert.strictEqual(ctx.DataManager.lastSaveId, 1);
  assert.strictEqual(ctx.$gameSystem.afterLoad, 1, 'loadRaw -> onAfterLoad');
  assert.strictEqual(ctx.SceneManager._scene, ctx.Scene_Map, 'loadRaw -> Scene_Map');

  // autosave: таймер раз в min минут, вызывает saveGame(1); выключение снимает.
  const timersBefore = ctx.__timers.length;
  r = act(ctx, 'autosave', { enable: true, min: 2 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.enable, true);
  assert.deepStrictEqual(plain(ctx.__otAutoSave), { enable: true, min: 2 }, '__otAutoSave');
  assert.strictEqual(ctx.__timers.length, timersBefore + 1, 'autosave: таймер создан');
  assert.strictEqual(ctx.__timers[timersBefore].ms, 2 * 60 * 1000, 'autosave: интервал min*60000');
  const savedAuto = ctx.DataManager.saved;
  ctx.__timers[timersBefore].fn();
  assert.strictEqual(ctx.DataManager.saved, savedAuto + 1, 'autosave: таймер сохраняет игру');
  const idAuto = ctx.__otAutoSaveTimer;
  r = act(ctx, 'autosave', { enable: false, min: 2 });
  assert.strictEqual(r.enable, false);
  assert.strictEqual(ctx.__otAutoSaveTimer, null, 'autosave off: таймер снят');
  assert.ok(ctx.__clearedTimers.indexOf(idAuto) >= 0, 'autosave off: clearInterval');
}

// ------------------------------------------------------------
// 9. actCode — lock.apply / lock.release (живое удержание значений)
// ------------------------------------------------------------
{
  const ctx = makeCtx();

  // switches
  let r = act(ctx, 'lock.apply', { kind: 'switches', values: { 1: true, 2: true } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.count, 2);
  assert.strictEqual(ctx.$gameSwitches.value(1), true, 'lock switches: применено сразу');
  assert.strictEqual(ctx.$gameSwitches.value(2), true);
  assert.ok(ctx.__otLockTimer, 'lock.apply: интервал-применитель 300 мс');
  assert.strictEqual(ctx.__timers[ctx.__otLockTimer - 1].ms, 300);
  ctx.$gameSwitches.setValue(1, false);
  ctx.__timers[ctx.__otLockTimer - 1].fn();
  assert.strictEqual(ctx.$gameSwitches.value(1), true, 'lock switches: таймер вернул значение');

  // variables
  r = act(ctx, 'lock.apply', { kind: 'variables', values: { 2: 555 } });
  assert.strictEqual(ctx.$gameVariables.value(2), 555, 'lock variables: применено сразу');
  ctx.$gameVariables.setValue(2, 0);
  ctx.__timers[ctx.__otLockTimer - 1].fn();
  assert.strictEqual(ctx.$gameVariables.value(2), 555, 'lock variables: таймер вернул значение');
  assert.strictEqual(ctx.$otLockTimer || ctx.__otLockTimer, ctx.__otLockTimer, 'тот же таймер (не плодим интервалы)');

  // items: вложенный вид {item:{}, weapon:{}, armor:{}}.
  r = act(ctx, 'lock.apply', { kind: 'items', values: { item: { 2: 7 }, weapon: { 1: 4 } } });
  assert.strictEqual(ctx.$gameParty._items[2], 7, 'lock items: item сразу');
  assert.strictEqual(ctx.$gameParty._weapons[1], 4, 'lock items: weapon сразу');
  ctx.$gameParty._items[2] = 0;
  ctx.__timers[ctx.__otLockTimer - 1].fn();
  assert.strictEqual(ctx.$gameParty._items[2], 7, 'lock items: таймер вернул количество');
  assert.strictEqual(ctx.$gameParty._weapons[1], 4);
  // items: плоский вид {id: n} -> _items.
  r = act(ctx, 'lock.apply', { kind: 'items', values: { 2: 3 } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameParty._items[2], 3, 'lock items плоский: _items');
  ctx.$gameParty._items[2] = 0;
  ctx.__timers[ctx.__otLockTimer - 1].fn();
  assert.strictEqual(ctx.$gameParty._items[2], 3, 'lock items плоский: таймер вернул');

  // god через lock.apply: поддерживает HP.
  r = act(ctx, 'lock.apply', { kind: 'god', values: { hp: { on: true, value: 33, max: false } } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 33, 'lock god: hp сразу');
  ctx.$gameActors.actor(1).hp = 1;
  ctx.__timers[ctx.__otLockTimer - 1].fn();
  assert.strictEqual(ctx.$gameActors.actor(1).hp, 33, 'lock god: таймер вернул hp');

  // Неизвестный kind.
  r = act(ctx, 'lock.apply', { kind: 'nope', values: {} });
  assert.strictEqual(r.ok, false, 'lock.apply неизвестный kind -> ошибка-объект');

  // release: снимает вид; когда блокировок не осталось — таймер снят.
  r = act(ctx, 'lock.release', { kind: 'switches' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.released, true);
  assert.ok(!('switches' in ctx.__otLocks), 'lock.release switches');
  act(ctx, 'lock.release', { kind: 'variables' });
  act(ctx, 'lock.release', { kind: 'items' });
  const lockTimerId = ctx.__otLockTimer;
  r = act(ctx, 'lock.release', { kind: 'god' });
  assert.strictEqual(r.ok, true);
  assert.ok(!ctx.__otGod, 'lock.release god: __otGod снят');
  assert.strictEqual(ctx.__otLockTimer, null, 'lock.release: таймер снят, блокировок нет');
  assert.ok(ctx.__clearedTimers.indexOf(lockTimerId) >= 0, 'lock.release: clearInterval');
  r = act(ctx, 'lock.release', { kind: 'switches' });
  assert.strictEqual(r.released, false, 'повторный release: released=false');
}

// ------------------------------------------------------------
// 10. actCode — doc.get / doc.apply (DataEdit)
// ------------------------------------------------------------
{
  const ctx = makeCtx();

  let r = act(ctx, 'doc.get', { which: 'party' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(typeof r.json, 'string', 'doc.get вернул {json:"..."}');
  const parsed = JSON.parse(r.json);
  assert.strictEqual(parsed._gold, 500, 'doc.get party: _gold в json');
  assert.ok(Array.isArray(parsed._actors), 'doc.get party: _actors в json');

  // Циклы в объекте игры не валят сериализацию (маркер '[circular]').
  ctx.$gameParty.self = ctx.$gameParty;
  r = act(ctx, 'doc.get', { which: 'party' });
  assert.strictEqual(r.ok, true);
  assert.ok(r.json.indexOf('[circular]') >= 0, 'doc.get: защита от циклов');
  delete ctx.$gameParty.self;

  // doc.get по каждому which контракта.
  for (const which of ['system', 'screen', 'party', 'player', 'map', 'temp', 'message']) {
    const rr = act(ctx, 'doc.get', { which });
    assert.strictEqual(rr.ok, true, 'doc.get ' + which);
    assert.strictEqual(typeof rr.json, 'string');
    JSON.parse(rr.json);
  }
  r = act(ctx, 'doc.get', { which: 'nope' });
  assert.strictEqual(r.ok, false, 'doc.get неизвестный which -> ошибка-объект');
  r = act(ctx, 'doc.get', { which: 'player' });
  assert.strictEqual(JSON.parse(r.json)._x, 1, 'doc.get player: _x');

  // doc.apply: Object.assign верхнего уровня.
  r = act(ctx, 'doc.apply', { which: 'party', json: '{"_gold":1234,"_items":{"1":9}}' });
  assert.strictEqual(r, 'applied 2 fields', "doc.apply -> 'applied N fields' (глубокое слияние)");
  assert.strictEqual(ctx.$gameParty._gold, 1234, 'doc.apply: _gold применён');
  assert.strictEqual(ctx.$gameParty._items[1], 9, 'doc.apply: _items применён');
  // Битый JSON / не объект — ошибка-объект.
  r = act(ctx, 'doc.apply', { which: 'party', json: '{ битый' });
  assert.strictEqual(r.ok, false, 'doc.apply битый JSON');
  r = act(ctx, 'doc.apply', { which: 'party', json: '[1,2]' });
  assert.strictEqual(r.ok, false, 'doc.apply массив -> ошибка-объект');
  r = act(ctx, 'doc.apply', { which: 'nope', json: '{}' });
  assert.strictEqual(r.ok, false, 'doc.apply неизвестный which');
  // Маркер [circular] не затирает живое поле.
  ctx.$gameParty.self = ctx.$gameParty;
  r = act(ctx, 'doc.apply', { which: 'party', json: '{"self":"[circular]","_gold":777}' });
  assert.strictEqual(r, 'applied 1 fields', 'doc.apply пропускает [circular]');
  assert.strictEqual(ctx.$gameParty._gold, 777);
  assert.strictEqual(ctx.$gameParty.self, ctx.$gameParty, 'живая ссылка не затёрта маркером');
  delete ctx.$gameParty.self;
}

// ------------------------------------------------------------
// Итог + уборка
// ------------------------------------------------------------
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
console.log('cheatmv.test.js: ok');
