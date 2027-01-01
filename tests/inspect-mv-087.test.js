'use strict';
// ============================================================
// 0.87 — расширение MV/MZ-читов для инспектора:
//   1) inspectCode('actor', {id}) — полная карточка Game_Actor:
//      характеристики/nextExp, params с base/plus/buffRate (только если
//      метод есть), skills с usable, states с turns, equips (kind через
//      DataManager), learnable из $dataClasses[classId].learnings;
//   2) inspectCode('mapLive', {mapId}) — живые события текущей карты
//      (pageIndex/erased/selfSwitches A..D, fallback на _data) и
//      isCurrent:false для чужой карты;
//   3) новые act-действия: skill.learn, skill.forget, state.add,
//      state.remove, equip.set, actor.recover — меняют фейковую игру и
//      возвращают фактическое состояние; невалидные аргументы -> {ok:false};
//   4) ACTS/actStatus: новые действия поддерживаются, неизвестный act —
//      как раньше unsupported (и actCode бросает).
// Код исполняется как в hooks/mv/ot_hook.js:
//   new Function('$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp', code)
//     .apply(window, vals)
// без сети и без реальных игр.
// ============================================================
const assert = require('assert');
const vm = require('vm');
const cheat = require('../server/cheatmv');
const { inspectCode, actCode, actStatus, snapshotCode, ACTS } = cheat;

// ------------------------------------------------------------
// Фейковая MV-игра в vm-песочнице
// ------------------------------------------------------------
function makeGame() {
  const dataSkills = [null,
    { id: 1, name: 'Slash', mpCost: 5, tpCost: 0, stypeId: 1 },
    { id: 2, name: 'Fire', mpCost: 10, tpCost: 0, stypeId: 1 },
    { id: 3, name: 'Ultimate', mpCost: 50, tpCost: 0, stypeId: 2 }
  ];
  const dataStates = [null,
    { id: 1, name: 'Poison' },
    { id: 2, name: 'Stun' },
    { id: 3, name: 'Berserk' }
  ];
  const dataWeapons = [null,
    { id: 1, name: 'Sword', etypeId: 1 },
    { id: 2, name: 'Axe', etypeId: 1 }
  ];
  const dataArmors = [null,
    { id: 1, name: 'Shield', etypeId: 2 },
    { id: 2, name: 'Armor', etypeId: 2 }
  ];
  const dataActors = [null,
    { id: 1, name: 'Hero', nickname: 'Герой', profile: 'Описание героя', classId: 1 },
    { id: 2, name: 'Mage', nickname: 'Маг', profile: '', classId: 2 },
    { id: 3, name: 'Rogue', nickname: 'Вор', profile: '', classId: 1 }
  ];
  const dataClasses = [null,
    {
      id: 1, name: 'Warrior',
      learnings: [
        { level: 1, skillId: 1 },
        { level: 5, skillId: 2 },
        { level: 10, skillId: 3 }
      ]
    },
    { id: 2, name: 'Mage', learnings: [{ level: 1, skillId: 2 }] }
  ];

  function makeActor(id, da, opts) {
    const o = opts || {};
    return {
      id: id,
      _name: da.name,
      _nickname: da.nickname,
      _profile: da.profile,
      _classId: da.classId,
      _level: o.level || 5,
      _exp: { [da.classId]: o.exp || 100 },
      hp: o.hp != null ? o.hp : 40,
      mhp: 100,
      mp: o.mp != null ? o.mp : 8,
      mmp: 50,
      tp: 20,
      mtp: 100,
      _skills: (o.skills || []).slice(),
      _states: (o.states || []).slice(),
      _stateTurns: Object.assign({}, o.stateTurns || {}),
      _equips: (o.equips || []).slice(),
      _equipSlots: o.equipSlots || [1, 2],
      name() { return this._name; },
      nickname() { return this._nickname; },
      profile() { return this._profile; },
      actorId() { return this.id; },
      currentClass() { return dataClasses[this._classId] || null; },
      currentExp() { return this._exp[this._classId] || 0; },
      nextLevelExp() { return 250; },
      param(i) { return 10 + i; },
      paramBase(i) { return 8 + i; },
      paramPlus(i) { return 1; },
      paramBuffRate(i) { return 1.5; },
      skills() { return this._skills.map(sid => dataSkills[sid]).filter(Boolean); },
      canUse(skill) { return !!skill && this.mp >= (Number(skill.mpCost) || 0); },
      isLearnedSkill(sid) { return this._skills.indexOf(sid) >= 0; },
      learnSkill(sid) {
        if (this._skills.indexOf(sid) < 0) {
          this._skills.push(sid);
          this._skills.sort((a, b) => a - b);
        }
      },
      forgetSkill(sid) { this._skills = this._skills.filter(x => x !== sid); },
      addState(sid) { if (this._states.indexOf(sid) < 0) this._states.push(sid); },
      removeState(sid) {
        const ix = this._states.indexOf(sid);
        if (ix >= 0) this._states.splice(ix, 1);
        if (this._stateTurns) delete this._stateTurns[sid];
      },
      equips() { return this._equips; },
      equipSlots() { return this._equipSlots; },
      canEquip(item) { return !item || !(item.name === 'Armor' && item.id === 2); },
      changeEquip(slot, item) {
        if (slot < 0 || slot >= this._equips.length) return;
        this._equips[slot] = item || null;
      },
      recoverAll() {
        this.hp = this.mhp;
        this.mp = this.mmp;
        this._states = [];
        this._stateTurns = {};
      },
      setHp(v) { this.hp = v; },
      setMp(v) { this.mp = v; }
    };
  }

  const ctx = {
    $dataSkills: dataSkills,
    $dataStates: dataStates,
    $dataWeapons: dataWeapons,
    $dataArmors: dataArmors,
    $dataActors: dataActors,
    $dataClasses: dataClasses,
    $dataSystem: { switches: [null], variables: [null] },
    $gameActors: {
      _a: {},
      actor(id) {
        if (!dataActors[id]) return null;
        if (!this._a[id]) {
          if (id === 1) {
            this._a[id] = makeActor(1, dataActors[1], {
              level: 5, exp: 100, hp: 40, mp: 8,
              skills: [1, 2], states: [1, 2], stateTurns: { 1: 3 },
              equips: [dataWeapons[1], dataArmors[1]], equipSlots: [1, 2]
            });
          } else if (id === 2) {
            // Актёр без необязательных методов: skills()/nextLevelExp/
            // paramBase/canUse отсутствуют — инспекция обязана честно
            // опустить зависящие от них поля.
            const a2 = makeActor(2, dataActors[2], {
              level: 3, exp: 10, hp: 30, mp: 30,
              skills: [2], states: [], equips: [null, null], equipSlots: [1, 2]
            });
            delete a2.skills;
            delete a2.nextLevelExp;
            delete a2.paramBase;
            delete a2.canUse;
            this._a[id] = a2;
          } else {
            this._a[id] = makeActor(id, dataActors[id], {
              skills: [], states: [], equips: [null, null], equipSlots: [1, 2]
            });
          }
        }
        return this._a[id];
      }
    },
    $gameParty: {
      _actors: [1, 2],
      members() { return this._actors.map(id => ctx.$gameActors.actor(id)).filter(Boolean); },
      leader() { return this.members()[0] || null; }
    },
    $gameMap: {
      _events: [null,
        // событие 1: direction() нет -> fallback на _direction; дробные координаты.
        { eventId() { return 1; }, _x: 2.2, _y: 3.7, _direction: 4, _pageIndex: 0, _erased: false },
        null,
        { eventId() { return 2; }, _x: 5, _y: 6, direction() { return 6; }, _pageIndex: 1, _erased: false },
        // событие 3: id из _eventId; pageIndex -1; стёрто.
        { _eventId: 3, _x: 1, _y: 1, direction() { return 2; }, _pageIndex: -1, _erased: true }
      ],
      mapId() { return 1; },
      event(id) { return this._events[id] || null; }
    },
    $gameSelfSwitches: {
      _ss: { '1,1,A': true, '1,2,B': true },
      value(key) { return !!this._ss[key.join(',')]; },
      setValue(key, v) { this._ss[key.join(',')] = !!v; }
    },
    $gameVariables: { value() { return 0; }, setValue() {} },
    $gamePlayer: {},
    $gameTemp: {},
    DataManager: {
      isWeapon(item) { return !!item && dataWeapons.indexOf(item) >= 0; },
      isArmor(item) { return !!item && dataArmors.indexOf(item) >= 0; }
    },
    Utils: { RPGMAKER_NAME: 'MV' }
  };
  return ctx;
}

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

function inspect(ctx, kind, args) {
  return plain(evalCtx(ctx, inspectCode(kind, args)));
}

function act(ctx, name, args) {
  return plain(evalCtx(ctx, actCode(name, args)));
}

// ------------------------------------------------------------
// 0. Экспорт, ACTS, actStatus, компиляция
// ------------------------------------------------------------
assert.strictEqual(typeof inspectCode, 'function', 'inspectCode экспортирован');
assert.strictEqual(typeof snapshotCode, 'function', 'snapshotCode экспортирован');
assert.strictEqual(typeof actCode, 'function', 'actCode экспортирован');
assert.strictEqual(typeof actStatus, 'function', 'actStatus экспортирован');
assert.ok(Array.isArray(ACTS), 'ACTS — массив');

const NEW_ACTS = ['skill.learn', 'skill.forget', 'state.add', 'state.remove', 'equip.set', 'actor.recover'];
for (const need of NEW_ACTS) {
  assert.ok(ACTS.indexOf(need) >= 0, 'ACTS содержит ' + need);
  assert.strictEqual(new Set(ACTS).size, ACTS.length, 'ACTS без дублей');
  const code = actCode(need, {});
  assert.strictEqual(typeof code, 'string', 'actCode(' + need + ') — строка');
  const fn = new Function('$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp', code);
  assert.strictEqual(typeof fn, 'function', 'actCode(' + need + ') компилируется');
  assert.strictEqual(actStatus(need).status, 'ok', 'actStatus(' + need + ') = ok');
}
assert.strictEqual(actStatus('skill.learn').status, 'ok', 'actStatus(skill.learn).status = ok');
assert.strictEqual(actStatus('state.remove').status, 'ok');
assert.strictEqual(actStatus('equip.set').status, 'ok');
assert.strictEqual(actStatus('actor.recover').status, 'ok');
assert.strictEqual(actStatus('нет-такого').status, 'unsupported', 'неизвестный act -> unsupported');
assert.throws(() => actCode('нет-такого', {}), /unknown act/, 'actCode неизвестного act бросает');

for (const kind of ['actor', 'mapLive']) {
  const code = inspectCode(kind, { id: 1, mapId: 1 });
  assert.strictEqual(typeof code, 'string', 'inspectCode(' + kind + ') — строка');
  const fn = new Function('$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp', code);
  assert.strictEqual(typeof fn, 'function', 'inspectCode(' + kind + ') компилируется как тело new Function');
}
assert.strictEqual(inspectCode('nope', {}), null, 'неизвестный kind -> null');
assert.strictEqual(inspectCode('', {}), null, 'пустой kind -> null');

// ------------------------------------------------------------
// 1. inspectCode('actor') — полная карточка персонажа
// ------------------------------------------------------------
{
  const ctx = makeCtx();
  const r = inspect(ctx, 'actor', { id: 1 });
  JSON.stringify(r); // JSON-safe без циклов

  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.id, 1);
  assert.strictEqual(r.name, 'Hero');
  assert.strictEqual(r.nickname, 'Герой');
  assert.strictEqual(r.profile, 'Описание героя');
  assert.strictEqual(r.classId, 1);
  assert.strictEqual(r.className, 'Warrior');
  assert.strictEqual(r.level, 5);
  assert.strictEqual(r.exp, 100);
  assert.strictEqual(r.nextExp, 250, 'nextExp из nextLevelExp()');
  assert.strictEqual(r.hp, 40);
  assert.strictEqual(r.mhp, 100);
  assert.strictEqual(r.mp, 8);
  assert.strictEqual(r.mmp, 50);
  assert.strictEqual(r.tp, 20);
  assert.strictEqual(r.mtp, 100);
  assert.strictEqual(r.inParty, true);

  // params: 8 штук, value/base/plus/buffRate.
  assert.ok(Array.isArray(r.params) && r.params.length === 8, 'params 0..7');
  assert.deepStrictEqual(r.params[0], { i: 0, value: 10, base: 8, plus: 1, buffRate: 1.5 });
  assert.deepStrictEqual(r.params[7], { i: 7, value: 17, base: 15, plus: 1, buffRate: 1.5 });

  // skills: mp=8 -> Slash (5) usable:true, Fire (10) usable:false.
  assert.deepStrictEqual(r.skills, [
    { id: 1, name: 'Slash', mpCost: 5, tpCost: 0, stypeId: 1, usable: true },
    { id: 2, name: 'Fire', mpCost: 10, tpCost: 0, stypeId: 1, usable: false }
  ]);

  // states: turns из _stateTurns (1 -> 3), для 2 ходов нет -> null.
  assert.deepStrictEqual(r.states, [
    { id: 1, name: 'Poison', turns: 3 },
    { id: 2, name: 'Stun', turns: null }
  ]);

  // equips: kind через DataManager.isWeapon/isArmor.
  assert.deepStrictEqual(r.equips, [
    { slot: 0, kind: 'weapon', equipId: 1, name: 'Sword' },
    { slot: 1, kind: 'armor', equipId: 1, name: 'Shield' }
  ]);

  // learnable: learnings класса 1, learned по actor.isLearnedSkill/_skills [1,2].
  assert.deepStrictEqual(r.learnable, [
    { skillId: 1, level: 1, learned: true },
    { skillId: 2, level: 5, learned: true },
    { skillId: 3, level: 10, learned: false }
  ]);

  // Актёр не найден: id вне данных / 0 / отсутствует.
  assert.deepStrictEqual(inspect(ctx, 'actor', { id: 99 }), { ok: false, error: 'actor not found' });
  assert.deepStrictEqual(inspect(ctx, 'actor', { id: 0 }), { ok: false, error: 'actor not found' });
  assert.deepStrictEqual(inspect(ctx, 'actor', {}), { ok: false, error: 'actor not found' });

  // Актёр 2 без nextLevelExp/paramBase/canUse/skills(): поля, зависящие
  // от отсутствующих методов, не выдумываются.
  const r2 = inspect(ctx, 'actor', { id: 2 });
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.name, 'Mage');
  assert.strictEqual(r2.className, 'Mage');
  assert.strictEqual(r2.nextExp, null, 'без nextLevelExp -> null');
  assert.ok(!Object.prototype.hasOwnProperty.call(r2.params[0], 'base'), 'нет paramBase -> поля base нет');
  assert.ok(Object.prototype.hasOwnProperty.call(r2.params[0], 'plus'), 'paramPlus есть -> plus есть');
  assert.strictEqual(r2.params[0].value, 10);
  // skills() отсутствует -> fallback на actor._skills + $dataSkills.
  assert.deepStrictEqual(r2.skills, [
    { id: 2, name: 'Fire', mpCost: 10, tpCost: 0, stypeId: 1 }
  ]);
  assert.ok(!Object.prototype.hasOwnProperty.call(r2.skills[0], 'usable'), 'нет canUse -> поля usable нет');
  assert.deepStrictEqual(r2.learnable, [{ skillId: 2, level: 1, learned: true }]);
  assert.deepStrictEqual(r2.equips, [
    { slot: 0, kind: '', equipId: 0, name: '' },
    { slot: 1, kind: '', equipId: 0, name: '' }
  ]);
  assert.deepStrictEqual(r2.states, []);
}

// ------------------------------------------------------------
// 2. inspectCode('mapLive') — живые события карты
// ------------------------------------------------------------
{
  const ctx = makeCtx();
  const r = inspect(ctx, 'mapLive', { mapId: 1 });
  JSON.stringify(r);

  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mapId, 1);
  assert.strictEqual(r.currentMapId, 1);
  assert.strictEqual(r.isCurrent, true);
  assert.strictEqual(r.events.length, 3, 'null-слот пропущен, 3 события');

  assert.deepStrictEqual(r.events[0], {
    id: 1, x: 2, y: 4, direction: 4, pageIndex: 0, erased: false,
    selfSwitches: { A: true, B: false, C: false, D: false }
  }, 'событие 1: округление, _direction fallback, self-switch A');
  assert.deepStrictEqual(r.events[1], {
    id: 2, x: 5, y: 6, direction: 6, pageIndex: 1, erased: false,
    selfSwitches: { A: false, B: true, C: false, D: false }
  }, 'событие 2: direction(), страница 1, self-switch B');
  assert.deepStrictEqual(r.events[2], {
    id: 3, x: 1, y: 1, direction: 2, pageIndex: -1, erased: true,
    selfSwitches: { A: false, B: false, C: false, D: false }
  }, 'событие 3: id из _eventId, pageIndex -1, erased');

  // Чужая карта.
  assert.deepStrictEqual(inspect(ctx, 'mapLive', { mapId: 2 }),
    { ok: true, mapId: 2, currentMapId: 1, isCurrent: false, events: [] },
    'не текущая карта -> isCurrent:false, events:[]');
  const noArg = inspect(ctx, 'mapLive', {});
  assert.strictEqual(noArg.ok, true);
  assert.strictEqual(noArg.isCurrent, false);
  assert.deepStrictEqual(noArg.events, []);

  // Fallback selfSwitches на _data, если value() недоступен.
  delete ctx.$gameSelfSwitches.value;
  ctx.$gameSelfSwitches._data = { '1,1,A': true, '1,3,C': true };
  const r2 = inspect(ctx, 'mapLive', { mapId: 1 });
  assert.strictEqual(r2.events[0].selfSwitches.A, true, '_data: A события 1');
  assert.strictEqual(r2.events[0].selfSwitches.B, false, '_data: B события 1 выключен');
  assert.strictEqual(r2.events[1].selfSwitches.B, false, '_data игнорирует старый _ss');
  assert.strictEqual(r2.events[2].selfSwitches.C, true, '_data: C события 3');
  assert.strictEqual(r2.events[2].selfSwitches.D, false);
}

// ------------------------------------------------------------
// 3. skill.learn / skill.forget
// ------------------------------------------------------------
{
  const ctx = makeCtx();

  // learn: навык 3 (Ultimate) добавляется.
  let r = act(ctx, 'skill.learn', { id: 1, skillId: 3 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.skillId, 3);
  assert.strictEqual(r.learned, true);
  assert.deepStrictEqual(r.skills, [1, 2, 3]);
  assert.ok(ctx.$gameActors.actor(1)._skills.indexOf(3) >= 0, 'навык записан в _skills');

  // inspectCode видит изменение.
  let insp = inspect(ctx, 'actor', { id: 1 });
  assert.strictEqual(insp.skills.length, 3);
  assert.strictEqual(insp.learnable.find(x => x.skillId === 3).learned, true);

  // Повторное изучение — без дублей.
  r = act(ctx, 'skill.learn', { id: 1, skillId: 3 });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.skills, [1, 2, 3], 'дубля навыка нет');

  // Невалидные аргументы learn.
  assert.strictEqual(act(ctx, 'skill.learn', { id: 0, skillId: 1 }).ok, false, 'learn id=0');
  assert.strictEqual(act(ctx, 'skill.learn', { id: 99, skillId: 1 }).ok, false, 'learn нет актёра');
  assert.strictEqual(act(ctx, 'skill.learn', { id: 1, skillId: 0 }).ok, false, 'learn skillId=0');
  assert.strictEqual(act(ctx, 'skill.learn', { id: 1, skillId: 999 }).ok, false, 'learn нет навыка');
  assert.strictEqual(act(ctx, 'skill.learn', { id: 1, skillId: 'abc' }).ok, false, 'learn skillId не число');
  assert.strictEqual(act(ctx, 'skill.learn', {}).ok, false, 'learn без аргументов');
  assert.strictEqual(ctx.$gameActors.actor(1)._skills.length, 3, 'невалидные вызовы ничего не изменили');

  // forget: навык 1 удаляется.
  r = act(ctx, 'skill.forget', { id: 1, skillId: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.skillId, 1);
  assert.strictEqual(r.learned, false);
  assert.deepStrictEqual(r.skills, [2, 3]);
  assert.ok(ctx.$gameActors.actor(1)._skills.indexOf(1) < 0, 'навык удалён из _skills');
  insp = inspect(ctx, 'actor', { id: 1 });
  assert.strictEqual(insp.learnable.find(x => x.skillId === 1).learned, false);

  // Невалидные аргументы forget.
  assert.strictEqual(act(ctx, 'skill.forget', { id: 0, skillId: 2 }).ok, false, 'forget id=0');
  assert.strictEqual(act(ctx, 'skill.forget', { id: 99, skillId: 2 }).ok, false, 'forget нет актёра');
  assert.strictEqual(act(ctx, 'skill.forget', { id: 1, skillId: 0 }).ok, false, 'forget skillId=0');
  assert.strictEqual(act(ctx, 'skill.forget', { id: 1, skillId: 999 }).ok, false, 'forget нет навыка');
  assert.deepStrictEqual(ctx.$gameActors.actor(1)._skills, [2, 3], 'невалидный forget ничего не меняет');
}

// ------------------------------------------------------------
// 4. state.add / state.remove
// ------------------------------------------------------------
{
  const ctx = makeCtx();
  const a = ctx.$gameActors.actor(1);

  // add с turns=5.
  let r = act(ctx, 'state.add', { id: 1, stateId: 3, turns: 5 });
  assert.deepStrictEqual(r, { ok: true, stateId: 3, active: true });
  assert.ok(a._states.indexOf(3) >= 0, 'состояние 3 добавлено');
  assert.strictEqual(a._stateTurns[3], 5, 'ходы состояния проставлены');

  // add без turns — ходы не трогаем.
  r = act(ctx, 'state.add', { id: 1, stateId: 2 });
  assert.deepStrictEqual(r, { ok: true, stateId: 2, active: true });
  assert.strictEqual(a._stateTurns[2], undefined, 'turns не задан — не проставляется');

  // inspectCode видит состояние, turns и имя.
  let insp = inspect(ctx, 'actor', { id: 1 });
  const st3 = insp.states.find(s => s.id === 3);
  assert.ok(st3, 'состояние 3 в inspect');
  assert.strictEqual(st3.name, 'Berserk');
  assert.strictEqual(st3.turns, 5);

  // Невалидные аргументы add.
  assert.strictEqual(act(ctx, 'state.add', { id: 0, stateId: 1 }).ok, false, 'add id=0');
  assert.strictEqual(act(ctx, 'state.add', { id: 99, stateId: 1 }).ok, false, 'add нет актёра');
  assert.strictEqual(act(ctx, 'state.add', { id: 1, stateId: 0 }).ok, false, 'add stateId=0');
  assert.strictEqual(act(ctx, 'state.add', { id: 1, stateId: 999 }).ok, false, 'add нет состояния');
  assert.strictEqual(act(ctx, 'state.add', { id: 1, stateId: 1, turns: -1 }).ok, false, 'add turns<0');
  assert.strictEqual(act(ctx, 'state.add', { id: 1, stateId: 1, turns: 'abc' }).ok, false, 'add turns не число');
  assert.strictEqual(act(ctx, 'state.add', { id: 1, stateId: 1, turns: 1.5 }).ok, false, 'add turns дробный');
  assert.ok(a._states.indexOf(1) >= 0 && a._stateTurns[1] === 3, 'невалидный add не изменил состояние 1');

  // remove: состояние 1 снимается вместе с ходами.
  r = act(ctx, 'state.remove', { id: 1, stateId: 1 });
  assert.deepStrictEqual(r, { ok: true, stateId: 1, active: false });
  assert.ok(a._states.indexOf(1) < 0, 'состояние 1 снято');
  assert.strictEqual(a._stateTurns[1], undefined, 'ходы сняты');
  insp = inspect(ctx, 'actor', { id: 1 });
  assert.strictEqual(insp.states.find(s => s.id === 1), undefined, 'inspect больше не видит состояние 1');

  // Повторное снятие — не ошибка, active:false.
  r = act(ctx, 'state.remove', { id: 1, stateId: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.active, false);

  // Невалидные аргументы remove.
  assert.strictEqual(act(ctx, 'state.remove', { id: 0, stateId: 2 }).ok, false, 'remove id=0');
  assert.strictEqual(act(ctx, 'state.remove', { id: 99, stateId: 2 }).ok, false, 'remove нет актёра');
  assert.strictEqual(act(ctx, 'state.remove', { id: 1, stateId: 0 }).ok, false, 'remove stateId=0');
  assert.strictEqual(act(ctx, 'state.remove', { id: 1, stateId: 999 }).ok, false, 'remove нет состояния');
  assert.ok(a._states.indexOf(2) >= 0, 'состояние 2 не тронуто невалидными вызовами');
}

// ------------------------------------------------------------
// 5. equip.set / actor.recover
// ------------------------------------------------------------
{
  const ctx = makeCtx();
  const a = ctx.$gameActors.actor(1);

  // weapon по kind='weapon'.
  let r = act(ctx, 'equip.set', { id: 1, slot: 0, equipId: 2, kind: 'weapon' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.slot, 0);
  assert.strictEqual(r.equipId, 2);
  assert.strictEqual(r.name, 'Axe');
  assert.deepStrictEqual(r.equips, [
    { slot: 0, kind: 'weapon', equipId: 2, name: 'Axe' },
    { slot: 1, kind: 'armor', equipId: 1, name: 'Shield' }
  ]);
  assert.strictEqual(a._equips[0], ctx.$dataWeapons[2], 'changeEquip применил Axe');

  // Снять броню: equipId=0 -> item=null, kind пустой.
  r = act(ctx, 'equip.set', { id: 1, slot: 1, equipId: 0, kind: 'armor' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.equipId, 0);
  assert.strictEqual(r.name, '');
  assert.deepStrictEqual(r.equips, [
    { slot: 0, kind: 'weapon', equipId: 2, name: 'Axe' },
    { slot: 1, kind: '', equipId: 0, name: '' }
  ]);
  assert.strictEqual(a._equips[1], null, 'слот 1 пуст');

  // kind пустой -> авто (слот 0 = оружие).
  r = act(ctx, 'equip.set', { id: 1, slot: 0, equipId: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.name, 'Sword');
  assert.deepStrictEqual(r.equips[0], { slot: 0, kind: 'weapon', equipId: 1, name: 'Sword' });

  // kind пустой -> авто (слот 1 = броня).
  r = act(ctx, 'equip.set', { id: 1, slot: 1, equipId: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.name, 'Shield');
  assert.deepStrictEqual(r.equips[1], { slot: 1, kind: 'armor', equipId: 1, name: 'Shield' });

  // canEquip вернул false -> ошибка-объект, экипировка не изменилась.
  r = act(ctx, 'equip.set', { id: 1, slot: 1, equipId: 2, kind: 'armor' });
  assert.strictEqual(r.ok, false, 'canEquip false -> ok:false');
  assert.ok(/не может экипировать/.test(r.error || ''), 'текст ошибки canEquip: ' + r.error);
  assert.strictEqual(a._equips[1], ctx.$dataArmors[1], 'слот 1 остался Shield');

  // changeEquip ничего не сделал -> ok:false (проверка фактического результата).
  const origChange = a.changeEquip;
  a.changeEquip = function () {};
  r = act(ctx, 'equip.set', { id: 1, slot: 0, equipId: 2, kind: 'weapon' });
  assert.strictEqual(r.ok, false, 'changeEquip не сработал -> ok:false');
  assert.ok(/changeEquip/.test(r.error || ''), 'текст ошибки changeEquip: ' + r.error);
  a.changeEquip = origChange;

  // Невалидные аргументы.
  assert.strictEqual(act(ctx, 'equip.set', { id: 0, slot: 0, equipId: 1, kind: 'weapon' }).ok, false, 'id=0');
  assert.strictEqual(act(ctx, 'equip.set', { id: 99, slot: 0, equipId: 1, kind: 'weapon' }).ok, false, 'нет актёра');
  assert.strictEqual(act(ctx, 'equip.set', { id: 1, slot: -1, equipId: 1, kind: 'weapon' }).ok, false, 'slot<0');
  assert.strictEqual(act(ctx, 'equip.set', { id: 1, slot: 5, equipId: 1, kind: 'weapon' }).ok, false, 'slot вне диапазона');
  assert.strictEqual(act(ctx, 'equip.set', { id: 1, slot: 'abc', equipId: 1, kind: 'weapon' }).ok, false, 'slot не число');
  assert.strictEqual(act(ctx, 'equip.set', { id: 1, slot: 0, equipId: -1, kind: 'weapon' }).ok, false, 'equipId<0');
  assert.strictEqual(act(ctx, 'equip.set', { id: 1, slot: 0, equipId: 1, kind: 'item' }).ok, false, 'kind item');
  assert.strictEqual(act(ctx, 'equip.set', { id: 1, slot: 0, equipId: 999, kind: 'weapon' }).ok, false, 'нет оружия 999');
  assert.strictEqual(act(ctx, 'equip.set', { id: 1, slot: 1, equipId: 999, kind: 'armor' }).ok, false, 'нет брони 999');
  assert.strictEqual(act(ctx, 'equip.set', {}).ok, false, 'без аргументов');
  assert.deepStrictEqual(a._equips, [ctx.$dataWeapons[1], ctx.$dataArmors[1]], 'невалидные вызовы не изменили экипировку');

  // actor.recover: hp/mp на максимум, состояния сняты.
  a.hp = 5;
  a.mp = 1;
  a._states = [1, 2];
  a._stateTurns = { 1: 2 };
  r = act(ctx, 'actor.recover', { id: 1 });
  assert.deepStrictEqual(r, { ok: true, hp: 100, mp: 50, states: [] });
  assert.strictEqual(a.hp, 100, 'recoverAll: hp=mhp');
  assert.strictEqual(a.mp, 50, 'recoverAll: mp=mmp');
  assert.deepStrictEqual(a._states, [], 'recoverAll: состояния сняты');

  const insp = inspect(ctx, 'actor', { id: 1 });
  assert.strictEqual(insp.hp, 100);
  assert.strictEqual(insp.mp, 50);
  assert.deepStrictEqual(insp.states, []);

  // Невалидные аргументы recover.
  assert.strictEqual(act(ctx, 'actor.recover', { id: 0 }).ok, false, 'recover id=0');
  assert.strictEqual(act(ctx, 'actor.recover', { id: 99 }).ok, false, 'recover нет актёра');
  assert.strictEqual(act(ctx, 'actor.recover', {}).ok, false, 'recover без аргументов');
}

console.log('inspect-mv-087.test.js: ok');
