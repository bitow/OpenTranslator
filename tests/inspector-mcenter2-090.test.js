'use strict';
// ============================================================
// 0.90 — модель сущности и адаптеры инспектора (роль E/F):
//   • makeEntity: originalData, source.fields/origins, dataClasses;
//   • buildActorEntity: breakdown параметров (base/equip/state/buff/final,
//     source:'calculated'), children.traits (актёр+класс+экипировка),
//     children.immunities (trait 14), TP, classId/class, имена слотов
//     из equipSlots/slotType, usable:false;
//   • адаптер MV/MZ: originalData skill/state/item/weapon/armor/class/map/
//     common_event, отсутствие мёртвых inspectCode('skill'|'state'|'event'),
//     relation certainty:'assumed' при сопоставлении по имени;
//   • адаптер RGSS: relations персонаж→навык по именам снимка,
//     live.pageUncertain в preview, conditions у common_event;
//   • mvdata: инвалидация index() по MapNNN.json, dataDir() без вечного кэша.
// Без сети и реальных игр: временные папки-фикстуры MV/MZ/RGSS.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const entityLib = require('../server/gameinspector/entity');
const { MvData } = require('../server/gameinspector/mvdata');
const { makeMvAdapter } = require('../server/gameinspector/adapters/mv');
const rgssAdapter = require('../server/gameinspector/adapters/rgss');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-mcenter2-090-'));
const writeJson = (dir, name, obj) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(obj));
};

// ------------------------------------------------------------
// 1. MV-фикстура: data/*.json
// ------------------------------------------------------------
const mvDir = path.join(tmp, 'mvgame');
const mvDataDir = path.join(mvDir, 'data');

writeJson(mvDataDir, 'System.json', {
  terms: { params: ['Макс. HP', 'Макс. MP', 'Атака', 'Защита', 'Мат. атака', 'Мат. защита', 'Ловкость', 'Удача'] },
  switches: ['', 'Сюжет', 'Дверь'],
  variables: ['', 'Очки'],
  equipTypes: ['', 'Оружие', 'Щит'],
  skillTypes: ['', 'Бой']
});
writeJson(mvDataDir, 'Actors.json', [null, {
  id: 1, name: 'Герой', nickname: '', profile: 'Описание героя',
  characterName: 'Hero', characterIndex: 0, faceName: 'Face', faceIndex: 1, battlerName: 'Hero',
  classId: 1, iconIndex: 0,
  // иммунитет актёра к состоянию #2 («Яд»)
  traits: [{ code: 14, dataId: 2, value: 0 }]
}]);
writeJson(mvDataDir, 'Classes.json', [null, {
  id: 1, name: 'Воин', expParams: [30, 20, 30, 30],
  learnings: [{ level: 1, skillId: 1, note: '' }, { level: 5, skillId: 2, note: '' }],
  traits: [
    { code: 43, dataId: 1, value: 0 },
    { code: 21, dataId: 2, value: 3 },
    { code: 14, dataId: 3, value: 0 }
  ]
}]);
writeJson(mvDataDir, 'Skills.json', [null,
  {
    id: 1, name: 'Удар', description: 'Сильный удар', iconIndex: 76,
    mpCost: 5, tpCost: 0, stypeId: 1, scope: 1, occasion: 1, hitType: 0,
    successRate: 100, repeats: 1, speed: 0, tpGain: 0,
    damage: { type: 1, elementId: 1, formula: 'a.atk * 2 - b.def', variance: 10, critical: true },
    effects: [{ code: 21, dataId: 2, value1: 1, value2: 0 }], traits: []
  },
  {
    id: 2, name: 'Огненный шар', description: '', iconIndex: 64,
    mpCost: 10, tpCost: 5, stypeId: 1, scope: 1, occasion: 1, hitType: 0,
    successRate: 100, repeats: 1, speed: 0, tpGain: 0,
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: []
  }
]);
writeJson(mvDataDir, 'States.json', [null,
  {
    id: 1, name: 'Отравление', description: 'Яд', iconIndex: 2,
    restriction: 0, priority: 50, minTurns: 1, maxTurns: 5, autoRemovalTiming: 2,
    removeAtBattleEnd: false, removeByDamage: false, removeByWalking: true,
    chanceByDamage: 0, stepsToRemove: 10, motion: 1,
    // +5 к атаке (paramPlus, code 21, dataId 2) и иммунитет к состоянию #5
    traits: [{ code: 21, dataId: 2, value: 5 }, { code: 14, dataId: 5, value: 0 }]
  },
  { id: 2, name: 'Яд', description: '', iconIndex: 3, restriction: 0, priority: 0, traits: [] },
  { id: 3, name: 'Страх', description: '', iconIndex: 4, restriction: 0, priority: 0, traits: [] },
  { id: 4, name: 'Ожог', description: '', iconIndex: 5, restriction: 0, priority: 0, traits: [] },
  { id: 5, name: 'Печать', description: '', iconIndex: 6, restriction: 0, priority: 0, traits: [] }
]);
writeJson(mvDataDir, 'Items.json', [null, {
  id: 1, name: 'Зелье', description: 'Лечит', iconIndex: 176, price: 50, consumable: true,
  scope: 7, occasion: 1, hitType: 0, successRate: 100, repeats: 1, speed: 0, tpGain: 0, animationId: 0,
  damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
  effects: [{ code: 11, dataId: 0, value1: 0, value2: 100 }], traits: []
}]);
writeJson(mvDataDir, 'Weapons.json', [null,
  {
    id: 1, name: 'Меч', description: '', iconIndex: 90, price: 300, wtypeId: 1, etypeId: 1,
    params: [0, 0, 10, 0, 0, 0, 0, 0],
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: [{ code: 31, dataId: 1, value: 0 }]
  },
  {
    id: 2, name: 'Кинжал', description: '', iconIndex: 91, price: 150, wtypeId: 1, etypeId: 1,
    params: [0, 0, 5, 0, 0, 0, 0, 0],
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: [{ code: 14, dataId: 4, value: 0 }]
  }
]);
writeJson(mvDataDir, 'Armors.json', [null, {
  id: 1, name: 'Щит', description: '', iconIndex: 85, price: 200, etypeId: 2,
  params: [0, 0, 0, 20, 0, 0, 0, 0],
  damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
  effects: [], traits: [{ code: 22, dataId: 0, value: 0 }]
}]);
writeJson(mvDataDir, 'CommonEvents.json', [null, {
  id: 1, name: 'Приветствие', trigger: 1, switchId: 2,
  list: [{ code: 121, indent: 0, parameters: [2, 2, 0] }, { code: 0, indent: 0, parameters: [] }]
}]);
writeJson(mvDataDir, 'MapInfos.json', [null, { id: 1, name: 'Деревня', parentId: 0, order: 1 }]);
writeJson(mvDataDir, 'Map001.json', {
  width: 20, height: 15, tilesetId: 1,
  events: [null, { id: 1, name: 'НПС', x: 5, y: 4, pages: [] }]
});

function mvSnap() {
  return {
    engine: 'mv', mapId: 1, mapName: 'Деревня', mapW: 20, mapH: 15, player: { x: 3, y: 4 },
    switches: [{ id: 1, name: 'Сюжет', v: false }, { id: 2, name: 'Дверь', v: true }],
    variables: [{ id: 1, name: 'Очки', v: 5 }],
    items: [{ id: 1, name: 'Зелье', count: 2 }],
    weapons: [{ id: 1, name: 'Меч', count: 1 }],
    armors: [{ id: 1, name: 'Щит', count: 1 }],
    actors: [{
      id: 1, name: 'Герой', classId: 1, className: 'Воин', level: 5, exp: 100,
      hp: 80, mhp: 120, mp: 20, mmp: 30, tp: 40, mtp: 100, inParty: true,
      params: [120, 30, 50, 40, 10, 8, 12, 9],
      skills: ['Удар'], states: [{ id: 1, name: 'Отравление' }]
    }],
    mapEvents: [{ id: 1, name: 'НПС', x: 5, y: 4 }],
    classes: [{ id: 1, name: 'Воин' }],
    commonEvents: [{ id: 1, name: 'Приветствие', len: 2 }],
    maps: [{ id: 1, name: 'Деревня' }]
  };
}
function mvActorInspect() {
  return {
    ok: true, id: 1, name: 'Герой', nickname: '', profile: 'Описание героя',
    classId: 1, className: 'Воин', level: 5, exp: 100, nextExp: 250,
    hp: 80, mhp: 120, mp: 20, mmp: 30, tp: 40, mtp: 100, inParty: true,
    // param0: base 100, plus 0; param2 (Атака): base 30 + (15 экипировка + 5 состояние + 0 прочее) = 50
    params: [
      { i: 0, value: 100, base: 100, plus: 0, buffRate: 1 },
      { i: 1, value: 30, base: 25, plus: 5, buffRate: 1 },
      { i: 2, value: 50, base: 30, plus: 20, buffRate: 1 },
      { i: 3, value: 40, base: 20, plus: 20, buffRate: 1 },
      { i: 4, value: 10, base: 10, plus: 0, buffRate: 1 },
      { i: 5, value: 8, base: 8, plus: 0, buffRate: 1 },
      { i: 6, value: 12, base: 12, plus: 0, buffRate: 1 },
      { i: 7, value: 9, base: 9, plus: 0, buffRate: 1 }
    ],
    skills: [
      { id: 1, name: 'Удар', mpCost: 5, tpCost: 0, stypeId: 1, learned: true, usable: false }
    ],
    states: [{ id: 1, name: 'Отравление', iconIndex: 2, turns: 2, active: true }],
    // cheatmv не отдаёт slotName/slotType, но actor.equipSlots() доступен:
    // двойное оружие: слот 1 тоже тип 1 («Оружие»), а не эвристический slot+1.
    equipSlots: [1, 1, 2],
    equips: [
      { slot: 0, kind: 'weapon', equipId: 1, name: 'Меч' },
      { slot: 1, kind: 'weapon', equipId: 2, name: 'Кинжал' },
      { slot: 2, kind: 'armor', equipId: 1, name: 'Щит' }
    ],
    learnable: [
      { skillId: 1, level: 1, learned: true },
      { skillId: 2, level: 5, learned: false }
    ]
  };
}
function makeMvCtx(dir, engineName) {
  const calls = [];
  const snap = mvSnap();
  const ctx = {
    engine: engineName || 'mv',
    statics: new MvData(dir),
    snap: snap,
    label: () => null,
    deps: {
      inspectCode: (eng, kind, args) => {
        calls.push([kind, args]);
        if (kind === 'actor') return 'CODE_ACTOR_' + (args && args.id);
        if (kind === 'mapLive') return 'CODE_MAPLIVE';
        // cheatmv умеет только actor/mapLive — skill/state/event возвращают null
        return null;
      }
    },
    eval: async (code) => {
      if (code === 'CODE_ACTOR_1') return { ok: true, result: mvActorInspect() };
      if (code === 'CODE_MAPLIVE') {
        return { ok: true, result: { ok: true, mapId: 1, isCurrent: true, events: [] } };
      }
      return { ok: false, error: 'нет кода' };
    },
    calls: calls
  };
  return ctx;
}
const mvAdapter = makeMvAdapter('mv');
const mzAdapter = makeMvAdapter('mz');

function ok(cond, msg) { assert.ok(cond, msg); }
function eq(a, b, msg) { assert.strictEqual(a, b, msg); }

function findParam(ent, key) {
  return (ent.parameters || []).find(p => p && p.key === key) || null;
}

(async () => {
  // ============================================================
  // 1. makeEntity: originalData, source.fields/origins, dataClasses
  // ============================================================
  {
    const e = entityLib.makeEntity({
      id: 7, type: 'skill', engine: 'mv', originalName: 'Тест',
      source: {
        static: 'game', calculated: true,
        fields: { name: 'game', parameters: 'calculated', strange: 'выдумка' }
      },
      originalData: { id: 7, name: 'Тест', mpCost: 5, effects: undefined }
    });
    ok(e.originalData && e.originalData.name === 'Тест' && e.originalData.mpCost === 5, 'makeEntity: originalData сохранён');
    ok(!('effects' in e.originalData), 'makeEntity: undefined в originalData отброшен');
    eq(e.source.fields.name, 'game', 'makeEntity: source.fields.name');
    eq(e.source.fields.parameters, 'calculated', 'makeEntity: source.fields.parameters');
    eq(e.source.fields.strange, 'unknown', 'makeEntity: неизвестный класс -> unknown');
    eq(e.origins.parameters, 'calculated', 'makeEntity: origins — копия source.fields');
    ok(Array.isArray(e.dataClasses) && e.dataClasses.indexOf('game') >= 0 && e.dataClasses.indexOf('calculated') >= 0,
      'makeEntity: dataClasses содержит game/calculated');
    eq(e.source.static, 'game', 'makeEntity: старые поля source не сломаны');
    eq(e.source.calculated, true, 'makeEntity: source.calculated сохранён');
  }

  // ============================================================
  // 2. MV: персонаж — breakdown, traits, иммунитеты, TP, слоты, class, originalData
  // ============================================================
  {
    const ctx = makeMvCtx(mvDir, 'mv');
    const ent = await mvAdapter.entity(ctx, { type: 'actor', id: 1 });
    ok(ent && ent.type === 'actor', 'MV actor: сущность построена');

    // TP в параметрах и currentState
    eq(findParam(ent, 'tp').value, 40, 'MV actor: параметр tp');
    eq(findParam(ent, 'mtp').value, 100, 'MV actor: параметр mtp');
    eq(ent.currentState.tp, 40, 'MV actor: currentState.tp');
    eq(ent.currentState.mtp, 100, 'MV actor: currentState.mtp');

    // classId без смешения значения и подписи + children.class
    const pClass = findParam(ent, 'classId');
    eq(pClass.value, 1, 'MV actor: classId = 1');
    eq(pClass.final, undefined, 'MV actor: classId не подменяется названием в final');
    ok(ent.children.class && ent.children.class.id === 1 && ent.children.class.name === 'Воин',
      'MV actor: children.class с именем класса');

    // breakdown параметров: base/equip/state/buff/final + source:'calculated'
    const p0 = findParam(ent, 'param0');
    ok(p0.breakdown, 'MV actor: param0.breakdown есть');
    eq(p0.breakdown.base, 100, 'breakdown param0: base');
    eq(p0.breakdown.equip, 0, 'breakdown param0: equip');
    eq(p0.breakdown.state, 0, 'breakdown param0: state');
    eq(p0.breakdown.buff, 1, 'breakdown param0: buff (buffRate)');
    eq(p0.breakdown.final, 100, 'breakdown param0: final');
    eq(p0.breakdown.source, 'calculated', 'breakdown param0: source calculated');

    const p2 = findParam(ent, 'param2');
    ok(p2.breakdown, 'MV actor: param2.breakdown есть');
    eq(p2.breakdown.base, 30, 'breakdown param2: base 30');
    eq(p2.breakdown.equip, 15, 'breakdown param2: equip 10+5+0 (Меч+Кинжал)');
    eq(p2.breakdown.state, 5, 'breakdown param2: state +5 (trait 21 состояния)');
    eq(p2.breakdown.other, 0, 'breakdown param2: прочие traits (класс) = 20-15-5 = 0');
    eq(p2.breakdown.final, 50, 'breakdown param2: final 50');
    eq(p2.breakdown.source, 'calculated', 'breakdown param2: source');

    const p3 = findParam(ent, 'param3');
    eq(p3.breakdown.equip, 20, 'breakdown param3: equip 20 (Щит)');
    eq(p3.breakdown.final, 40, 'breakdown param3: final 40');

    // children.traits: актёр + класс + экипировка
    const tr = ent.children.traits;
    ok(Array.isArray(tr) && tr.length === 7, 'MV actor: children.traits = 1 актёр + 3 класс + 3 экипировка');
    ok(tr.some(t => t.origin === 'actor' && t.code === 14 && t.dataId === 2), 'traits: иммунитет актёра (14/2)');
    const cls43 = tr.find(t => t.origin === 'class' && t.code === 43 && t.dataId === 1);
    ok(cls43 && /Добавить навык/.test(cls43.text), 'traits: особенность класса 43 с текстом');
    ok(tr.some(t => t.origin === 'equip' && t.code === 31 && t.dataId === 1 && t.originName === 'Меч'), 'traits: особенность оружия с originName');

    // children.immunities: trait 14 у актёра/класса/экипировки/состояния
    const im = ent.children.immunities;
    ok(Array.isArray(im) && im.length === 4, 'MV actor: children.immunities = 4 источника (актёр/класс/экипировка/состояние)');
    const byOrigin = (o) => im.find(x => x.origin === o);
    eq(byOrigin('actor').stateId, 2, 'immunities: актёр -> состояние 2');
    eq(byOrigin('actor').stateName, 'Яд', 'immunities: имя состояния 2 из статики');
    eq(byOrigin('class').stateId, 3, 'immunities: класс -> состояние 3');
    eq(byOrigin('equip').stateId, 4, 'immunities: экипировка -> состояние 4');
    eq(byOrigin('equip').originName, 'Кинжал', 'immunities: originName экипировки');
    eq(byOrigin('state').stateId, 5, 'immunities: состояние -> иммунитет к состоянию 5');
    eq(byOrigin('state').stateName, 'Печать', 'immunities: имя состояния 5');

    // экипировка: имена слотов из equipSlots (slot 1 = оружие, не «Щит»)
    const eqs = ent.children.equips;
    eq(eqs.length, 3, 'MV actor: 3 слота экипировки');
    eq(eqs[0].slotName, 'Оружие', 'equips[0]: Оружие');
    eq(eqs[0].slotType, 1, 'equips[0]: slotType 1 из equipSlots');
    eq(eqs[1].slotName, 'Оружие', 'equips[1]: двойное оружие -> Оружие (не эвристика slot+1=Щит)');
    eq(eqs[1].slotType, 1, 'equips[1]: slotType 1');
    eq(eqs[2].slotName, 'Щит', 'equips[2]: Щит');
    eq(eqs[2].slotType, 2, 'equips[2]: slotType 2');

    // доступные навыки: usable:false показывается
    eq(ent.children.skills[0].usable, false, 'MV actor: usable:false сохранён');

    // originalData/fields персонажа
    eq(ent.originalData.name, 'Герой', 'MV actor: originalData.name');
    eq(ent.originalData.classId, 1, 'MV actor: originalData.classId');
    eq(ent.source.fields.parameters, 'game', 'MV actor: fields.parameters = game');
    eq(ent.source.fields.paramBreakdown, 'calculated', 'MV actor: fields.paramBreakdown = calculated');
    eq(ent.origins.paramBreakdown, 'calculated', 'MV actor: origins.paramBreakdown');
    eq(ent.source.fields.originalData, 'game', 'MV actor: fields.originalData = game');
    ok(ent.dataClasses.indexOf('calculated') >= 0 && ent.dataClasses.indexOf('game') >= 0, 'MV actor: dataClasses');

    // inspectCode вызывался только для actor (без мёртвых skill/state/event)
    ok(ctx.calls.every(c => c[0] === 'actor' || c[0] === 'mapLive'), 'MV actor: только actor/mapLive в inspectCode');

    // Без inspect.equipSlots имя слота 1 берётся из статики: двойное оружие
    // (trait 55 value 1) -> «Оружие», а не эвристика slot+1 = «Щит».
    const dw = entityLib.buildActorEntity({
      engine: 'mv', id: 2, ctx: { label: () => null },
      actorData: { id: 2, name: 'Дуэлянт', classId: 1 },
      classData: { id: 1, name: 'Воин', traits: [{ code: 55, dataId: 0, value: 1 }], learnings: [] },
      inspect: {
        ok: true, id: 2, classId: 1, level: 1,
        params: [{ i: 0, value: 10, base: 10, plus: 0, buffRate: 1 }],
        equips: [
          { slot: 0, kind: 'weapon', equipId: 1, name: 'Меч' },
          { slot: 1, kind: 'weapon', equipId: 1, name: 'Меч' }
        ],
        states: [], skills: []
      },
      terms: { equipTypes: ['', 'Оружие', 'Щит'] },
      weaponsById: (wid) => wid === 1 ? { id: 1, name: 'Меч', params: [0, 0, 0, 0, 0, 0, 0, 0], traits: [] } : null
    });
    eq(dw.children.equips[1].slotName, 'Оружие', 'слот 1 при двойном оружии (trait 55) -> Оружие');
  }

  // ============================================================
  // 3. MV: originalData навыка/состояния/предмета/класса/карты/CE,
  //    отсутствие мёртвых inspectCode('skill'|'state')
  // ============================================================
  {
    const ctx = makeMvCtx(mvDir, 'mv');
    const sk = await mvAdapter.entity(ctx, { type: 'skill', id: 1 });
    ok(sk, 'MV skill 1');
    eq(sk.originalData.id, 1, 'skill originalData.id');
    eq(sk.originalData.name, 'Удар', 'skill originalData.name');
    eq(sk.originalData.mpCost, 5, 'skill originalData.mpCost');
    eq(sk.originalData.stypeId, 1, 'skill originalData.stypeId');
    eq(sk.originalData.effectCount, 1, 'skill originalData.effectCount (без тяжёлого массива)');
    ok(!('effects' in sk.originalData), 'skill originalData: массив effects не тащится');
    eq(sk.source.fields.originalData, 'game', 'skill fields.originalData');
    eq(sk.source.fields.conditions, 'calculated', 'skill fields.conditions');
    ok(sk.dataClasses.indexOf('game') >= 0, 'skill dataClasses');

    const st = await mvAdapter.entity(ctx, { type: 'state', id: 1 });
    ok(st, 'MV state 1');
    eq(st.originalData.name, 'Отравление', 'state originalData.name');
    eq(st.originalData.maxTurns, 5, 'state originalData.maxTurns');
    ok(st.children.immunities && st.children.immunities.length === 1 &&
      st.children.immunities[0].stateId === 5, 'state: trait 14 -> children.immunities');

    const it = await mvAdapter.entity(ctx, { type: 'item', id: 1 });
    eq(it.originalData.price, 50, 'item originalData.price');
    eq(it.originalData.name, 'Зелье', 'item originalData.name');

    const wp = await mvAdapter.entity(ctx, { type: 'weapon', id: 1 });
    eq(wp.originalData.wtypeId, 1, 'weapon originalData.wtypeId');
    ok(Array.isArray(wp.originalData.params) && wp.originalData.params.length === 8, 'weapon originalData.params (8 чисел)');
    eq(wp.originalData.params[2], 10, 'weapon originalData.params[2]');

    const ar = await mvAdapter.entity(ctx, { type: 'armor', id: 1 });
    eq(ar.originalData.etypeId, 2, 'armor originalData.etypeId');

    const cl = await mvAdapter.entity(ctx, { type: 'class', id: 1 });
    eq(cl.originalData.name, 'Воин', 'class originalData.name');
    eq(cl.originalData.learningCount, 2, 'class originalData.learningCount');
    ok(Array.isArray(cl.originalData.expParams), 'class originalData.expParams');

    const mp = await mvAdapter.entity(ctx, { type: 'map', id: 1 });
    eq(mp.originalData.name, 'Деревня', 'map originalData.name');
    eq(mp.originalData.width, 20, 'map originalData.width');
    eq(mp.originalData.height, 15, 'map originalData.height');

    const ce = await mvAdapter.entity(ctx, { type: 'common_event', id: 1 });
    eq(ce.originalData.trigger, 1, 'common_event originalData.trigger');
    eq(ce.originalData.switchId, 2, 'common_event originalData.switchId');
    eq(ce.originalData.commandCount, 2, 'common_event originalData.commandCount');
    eq(ce.source.fields.originalData, 'game', 'common_event fields.originalData');

    // cheatmv не умеет skill/state/event — адаптер не должен их дёргать
    ok(!ctx.calls.some(c => c[0] === 'skill' || c[0] === 'state' || c[0] === 'event'),
      'MV: мёртвых вызовов inspectCode(skill/state/event) нет');
    ok(mvAdapter.capabilities.notes.some(n => /inspectCode/.test(n) && /actor/.test(n) && /mapLive/.test(n)),
      'MV capabilities.notes: ограничение inspectCode указано честно');
  }

  // ============================================================
  // 4. MV: relations certainty:'assumed' при сопоставлении по имени
  // ============================================================
  {
    const ctx = makeMvCtx(mvDir, 'mv'); // skills в снимке: ['Удар'] — имя
    const r = await mvAdapter.relations(ctx, { type: 'actor', id: 1 });
    ok(r.ok, 'MV relations actor ok');
    const e = (r.edges || []).find(x => x.from === 'actor:1' && x.to === 'skill:1' && x.kind === 'uses_skill');
    ok(e, 'MV relations actor: ребро uses_skill skill:1 есть');
    eq(e.certainty, 'assumed', 'MV relations actor: связь по имени -> assumed');
    ok(/имени/.test(e.label || ''), 'MV relations actor: label помечает сопоставление по имени');
    ok(r.edges.every(x => x.certainty === 'exact' || x.certainty === 'assumed'), 'MV relations actor: certainty только exact/assumed');

    const rs = await mvAdapter.relations(ctx, { type: 'skill', id: 1 });
    ok(rs.ok, 'MV relations skill ok');
    const es = (rs.edges || []).find(x => x.from === 'actor:1' && x.to === 'skill:1' && x.kind === 'uses_skill');
    ok(es && es.certainty === 'assumed', 'MV relations skill: actor→skill по имени -> assumed');

    // Числовой id в снимке остаётся exact
    ctx.snap.actors[0].skills = [1];
    const r2 = await mvAdapter.relations(ctx, { type: 'actor', id: 1 });
    const e2 = (r2.edges || []).find(x => x.from === 'actor:1' && x.to === 'skill:1' && x.kind === 'uses_skill');
    ok(e2 && e2.certainty === 'exact', 'MV relations actor: числовой id -> exact');
  }

  // ============================================================
  // 5. MZ / www/data: данные читаются из www/data, originalData на месте
  // ============================================================
  {
    const mzDir = path.join(tmp, 'mzgame');
    const wwwData = path.join(mzDir, 'www', 'data');
    writeJson(wwwData, 'System.json', {
      terms: { params: ['Max HP'] }, equipTypes: ['', 'Weapon'], skillTypes: ['']
    });
    writeJson(wwwData, 'Actors.json', [null, { id: 1, name: 'MZ Герой', classId: 1, traits: [] }]);
    writeJson(wwwData, 'Classes.json', [null, { id: 1, name: 'MZ Класс', learnings: [], traits: [] }]);
    writeJson(wwwData, 'Skills.json', [null, { id: 1, name: 'MZ Навык', mpCost: 3, stypeId: 0, effects: [], traits: [] }]);
    writeJson(wwwData, 'States.json', [null, { id: 1, name: 'MZ Состояние', traits: [] }]);
    const md = new MvData(mzDir);
    eq(md.dataDir(), wwwData, 'MvData: dataDir находит www/data');
    ok(md.hasData(), 'MvData: hasData из www/data');
    const ctx = {
      engine: 'mz',
      statics: md,
      snap: { engine: 'mz', mapId: 0, actors: [{ id: 1, name: 'MZ Герой', classId: 1, level: 1 }] },
      label: () => null,
      deps: { inspectCode: () => null },
      eval: async () => ({ ok: false, error: 'нет' })
    };
    const sk = await mzAdapter.entity(ctx, { type: 'skill', id: 1 });
    ok(sk && sk.engine === 'mz', 'MZ skill из www/data');
    eq(sk.originalData.name, 'MZ Навык', 'MZ skill originalData.name');
    eq(sk.originalData.mpCost, 3, 'MZ skill originalData.mpCost');
  }

  // ============================================================
  // 6. mvdata.dataDir(): не кэшируется навсегда (появился www/data)
  // ============================================================
  {
    const gd = path.join(tmp, 'wwwlater');
    fs.mkdirSync(path.join(gd, 'data'), { recursive: true });
    const md = new MvData(gd);
    eq(md.dataDir(), path.join(gd, 'data'), 'dataDir: сначала пустой data (фолбэк по каталогу)');
    writeJson(path.join(gd, 'www', 'data'), 'System.json', { switches: [], variables: [] });
    eq(md.dataDir(), path.join(gd, 'www', 'data'), 'dataDir: после появления www/data выбирается он');
    ok(md.hasData(), 'dataDir: hasData видит новый каталог');
  }

  // ============================================================
  // 7. mvdata.index(): инвалидация при изменении MapNNN.json
  // ============================================================
  {
    const gd = path.join(tmp, 'idxgame');
    const dd = path.join(gd, 'data');
    writeJson(dd, 'System.json', { switches: ['', '', '', 'Тайный'], variables: [''] });
    writeJson(dd, 'MapInfos.json', [null, { id: 1, name: 'Карта', parentId: 0, order: 1 }]);
    writeJson(dd, 'CommonEvents.json', [null]);
    writeJson(dd, 'Map001.json', { width: 5, height: 5, tilesetId: 1, events: [null] });
    const md = new MvData(gd);
    const idx1 = md.index();
    ok(!(idx1.switches['3'] && idx1.switches['3'].length), 'index: до правки switch 3 не используется');
    eq(md.index(), idx1, 'index: кэш возвращает тот же объект без изменений');

    // Правим Map001.json: добавляем событие с условием страницы «переключатель 3».
    const condBase = {
      switch1Valid: true, switch1Id: 3, switch2Valid: false, switch2Id: 0,
      variableValid: false, variableId: 0, variableValue: 0,
      selfSwitchValid: false, selfSwitchCh: 'A', itemValid: false, itemId: 0,
      actorValid: false, actorId: 0
    };
    writeJson(dd, 'Map001.json', {
      width: 5, height: 5, tilesetId: 1,
      events: [null, {
        id: 1, name: 'Секрет', x: 1, y: 1,
        pages: [{ conditions: condBase, trigger: 0, moveType: 0, priorityType: 1, list: [{ code: 0, indent: 0, parameters: [] }] }]
      }]
    });
    // Дополнительно сдвигаем mtime, чтобы проверка не зависела от размера файла.
    const now = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(dd, 'Map001.json'), now, now);
    const idx2 = md.index();
    ok(idx2 !== idx1, 'index: после правки Map001.json кэш сброшен (новый объект)');
    ok(idx2.switches['3'] && idx2.switches['3'].some(r => r.mapId === 1 && r.eventId === 1 && r.kind === 'page_condition'),
      'index: новое использование switch 3 из Map001.json найдено');
    ok(md.usages('switch', 3).some(r => r.mapId === 1 && r.eventId === 1), 'usages: switch 3 после инвалидации');
    eq(md.index(), idx2, 'index: новый результат снова кэшируется');
  }

  // ============================================================
  // 8. RGSS: relations персонаж→навык по именам снимка
  // ============================================================
  {
    const cat = {
      ok: true, kind: 'catalog',
      actors: [{ id: 1, name: 'Воин', classId: 1 }],
      skills: [
        { id: 1, name: 'Удар', mp_cost: 5, iconIndex: 76, description: 'Сила' },
        { id: 2, name: 'Огненный шар', mp_cost: 10, iconIndex: 64 }
      ],
      states: [{ id: 1, name: 'Ярость', iconIndex: 2, restriction: 0, priority: 50 }],
      items: [{ id: 1, name: 'Зелье', iconIndex: 176, price: 50 }],
      weapons: [{ id: 1, name: 'Меч' }], armors: [],
      classes: [{
        id: 1, name: 'Герой',
        learnings: [{ level: 1, skillId: 1 }, { level: 10, skillId: 2 }],
        features: [{ code: 14, data_id: 1, value: 0 }]
      }],
      maps: [{ id: 1, name: 'Пещера', order: 1 }],
      commonEvents: [{ id: 2, name: 'Авто', trigger: 1, switchId: 1 }],
      switches: [{ id: 1, name: 'Триггер' }],
      variables: []
    };
    const rgssSnap = {
      engine: 'rgss', gold: 10, mapId: 1, mapName: 'Пещера', player: { x: 1, y: 1 },
      mapW: 10, mapH: 8,
      switches: [{ id: 1, name: 'Триггер', v: false }],
      variables: [],
      items: [], weapons: [], armors: [],
      actors: [{
        id: 1, name: 'Воин', classId: 1, className: 'Герой', level: 3, exp: 10,
        hp: 50, mhp: 60, mp: 10, mmp: 20, tp: 0, mtp: 100,
        // Снимок RGSS хранит навыки ИМЕНАМИ; проверим и числовой id.
        params: [60, 20, 15, 10, 8, 6, 12, 9],
        states: [], skills: [1, 'Огненный шар'], inParty: true
      }],
      classes: [{ id: 1, name: 'Герой' }],
      commonEvents: [{ id: 2, name: 'Авто', len: 1 }],
      maps: [{ id: 1, name: 'Пещера' }],
      mapEvents: [{ id: 2, name: 'Статуя', x: 3, y: 4 }]
    };
    const mkCtx = () => ({
      engine: 'rgss',
      snap: rgssSnap,
      label: () => null,
      deps: {
        inspectCode: (eng, kind) => {
          if (kind === 'catalog') return 'RGSS_CATALOG';
          return null;
        }
      },
      eval: async (code) => {
        if (code === 'RGSS_CATALOG') return { ok: true, result: cat };
        return { ok: false, error: 'нет кода' };
      }
    });
    const r = await rgssAdapter.relations(mkCtx(), { type: 'actor', id: 1 });
    ok(r.ok, 'RGSS relations actor ok');
    const bySkill = (sid) => (r.edges || []).find(e => e.from === 'actor:1' && e.to === 'skill:' + sid && e.kind === 'uses_skill');
    const e1 = bySkill(1);
    ok(e1, 'RGSS relations actor: навык 1 (числовой id) найден');
    eq(e1.certainty, 'exact', 'RGSS relations actor: числовой id -> exact');
    const e2 = bySkill(2);
    ok(e2, 'RGSS relations actor: навык 2 по ИМЕНИ снимка найден (P1-10)');
    eq(e2.certainty, 'assumed', 'RGSS relations actor: сопоставление по имени -> assumed');
    ok(/имени/.test(e2.label || ''), 'RGSS relations actor: label помечает сопоставление по имени');
    ok(r.nodes.some(n => n.key === 'skill:2' && n.name === 'Огненный шар'), 'RGSS relations actor: узел skill:2 с именем');

    // originalData и traits/иммунитеты по статике RGSS
    const ctx2 = mkCtx();
    const sk = await rgssAdapter.entity(ctx2, { type: 'skill', id: 1 });
    ok(sk && sk.originalData && sk.originalData.name === 'Удар', 'RGSS skill: originalData.name');
    eq(sk.originalData.mp_cost, 5, 'RGSS skill: originalData.mp_cost');
    eq(sk.originalData.effectCount, 0, 'RGSS skill: originalData.effectCount');
    eq(sk.source.fields.originalData, 'game', 'RGSS skill: fields.originalData');
    const cl = await rgssAdapter.entity(ctx2, { type: 'class', id: 1 });
    ok(cl.children.traits && cl.children.traits.some(t => t.code === 14), 'RGSS class: traits из features');
    ok(cl.children.immunities && cl.children.immunities[0].stateId === 1, 'RGSS class: trait 14 -> immunities');
    eq(cl.children.immunities[0].text.indexOf('Иммунитет'), 0, 'RGSS class: текст иммунитета');
    const ce = await rgssAdapter.entity(ctx2, { type: 'common_event', id: 2 });
    ok(ce, 'RGSS common_event 2');
    eq(ce.originalData.trigger, 1, 'RGSS common_event: originalData.trigger');
    eq(ce.originalData.switchId, 1, 'RGSS common_event: originalData.switchId');
    eq(ce.conditions.length, 1, 'RGSS common_event: conditions заполнены (P2-24)');
    eq(ce.conditions[0].type, 'switch', 'RGSS common_event: условие switch');
    eq(ce.conditions[0].idRef, 1, 'RGSS common_event: idRef переключателя');
    eq(ce.conditions[0].current, false, 'RGSS common_event: current из снимка');
    eq(ce.conditions[0].met, false, 'RGSS common_event: met false');
    ok(ce.conditions[0].activatable === true && ce.conditions[0].action.act === 'switch.set',
      'RGSS common_event: условие активируемо switch.set');
    eq(ce.source.fields.conditions, 'calculated', 'RGSS common_event: fields.conditions');

    // RGSS capabilities: честные notes про XP/VX
    ok(rgssAdapter.capabilities.notes.some(n => /XP\/VX/.test(n) && /частичн/i.test(n)),
      'RGSS capabilities.notes: честная оговорка про XP/VX');
    eq(rgssAdapter.capabilities.canInspect, true, 'RGSS capabilities.canInspect сохранён');
  }

  // ============================================================
  // 9. RGSS: preview live.pageUncertain и breakdown только по реальным данным
  // ============================================================
  {
    const cat = {
      ok: true, kind: 'catalog',
      actors: [{ id: 1, name: 'Воин', classId: 1 }],
      skills: [{ id: 1, name: 'Удар' }],
      states: [{ id: 1, name: 'Ярость' }],
      items: [], weapons: [{ id: 1, name: 'Меч' }], armors: [],
      classes: [{ id: 1, name: 'Герой', learnings: [] }],
      maps: [{ id: 1, name: 'Пещера' }], commonEvents: [], switches: [], variables: []
    };
    const map1 = {
      ok: true, id: 1, name: 'Пещера', width: 10, height: 8, tilesetId: 1,
      events: [
        {
          id: 2, name: 'Неизвестный', x: 3, y: 4,
          pages: [
            {
              index: 0,
              conditions: { switch1: { valid: true, id: 1 } },
              trigger: 0, moveType: 0, priorityType: 1,
              commands: [{ code: 0, indent: 0, parameters: [] }]
            },
            {
              index: 1,
              // скриптовое/неизвестное условие -> активная страница неопределённа
              conditions: { scriptValid: true, script: 'x' },
              trigger: 0, moveType: 0, priorityType: 1,
              commands: [{ code: 0, indent: 0, parameters: [] }]
            }
          ]
        }
      ]
    };
    const mapLiveNoIdx = { ok: true, mapId: 1, currentMapId: 1, isCurrent: true, events: [] };
    const mkPvCtx = () => ({
      engine: 'rgss',
      snap: {
        engine: 'rgss', mapId: 1, mapName: 'Пещера', player: { x: 1, y: 1 },
        switches: [{ id: 1, name: 'Св', v: true }], variables: [],
        mapEvents: [{ id: 2, name: 'Неизвестный', x: 3, y: 4 }]
      },
      label: () => null,
      deps: {
        inspectCode: (eng, kind) => {
          if (kind === 'catalog') return 'C';
          if (kind === 'map') return 'M';
          if (kind === 'mapLive') return 'L';
          return null;
        }
      },
      eval: async (code) => {
        if (code === 'C') return { ok: true, result: cat };
        if (code === 'M') return { ok: true, result: map1 };
        if (code === 'L') return { ok: true, result: mapLiveNoIdx };
        return { ok: false, error: 'нет' };
      }
    });
    const pv = await rgssAdapter.preview(mkPvCtx(), { mapId: 1, eventId: 2 });
    ok(pv && pv.ok, 'RGSS preview ok');
    eq(pv.activePageIndex, null, 'RGSS preview: активная страница не определена');
    ok(pv.live && pv.live.pageUncertain === true, 'RGSS preview: live.pageUncertain = true (P2-24)');
    ok(pv.pages[1].conditions.some(c => c.type === 'unknown' && c.met === null),
      'RGSS preview: неизвестное условие помечено met:null');

    // Без неизвестных условий pageUncertain = false, страница 0.
    map1.events[0].pages.pop();
    const pv2 = await rgssAdapter.preview(mkPvCtx(), { mapId: 1, eventId: 2 });
    eq(pv2.activePageIndex, 0, 'RGSS preview: активная страница 0 без неизвестных условий');
    eq(pv2.live.pageUncertain, false, 'RGSS preview: live.pageUncertain = false');

    // RGSS actor: экипировка из каталога без params -> breakdown не выдумывается.
    const ctx2 = {
      engine: 'rgss',
      snap: {
        engine: 'rgss', mapId: 1,
        actors: [{ id: 1, name: 'Воин', classId: 1, level: 3 }],
        switches: [], variables: [], items: [], weapons: [{ id: 1, name: 'Меч', count: 1 }], armors: []
      },
      label: () => null,
      deps: {
        inspectCode: (eng, kind) => (kind === 'catalog' ? 'C' : (kind === 'actor' ? 'A' : null))
      },
      eval: async (code) => {
        if (code === 'C') return { ok: true, result: cat };
        if (code === 'A') {
          return {
            ok: true, result: {
              ok: true, id: 1, name: 'Воин', classId: 1, className: 'Герой', level: 3,
              params: [{ i: 0, value: 60, base: 50, plus: 10, buffRate: 1 }],
              states: [], skills: [], equips: [{ slot: 0, kind: 'weapon', id: 1, name: 'Меч' }],
              learnable: []
            }
          };
        }
        return { ok: false, error: 'нет' };
      }
    };
    const actor = await rgssAdapter.entity(ctx2, { type: 'actor', id: 1 });
    const p0 = findParam(actor, 'param0');
    eq(p0.base, 50, 'RGSS actor: base сохранён');
    eq(p0.plus, 10, 'RGSS actor: plus сохранён');
    ok(!p0.breakdown, 'RGSS actor: breakdown не выдумывается (в каталоге нет params/traits)');
    ok(actor.children.equips && actor.children.equips[0].slotName === '', 'RGSS actor: slotName пуст (нет terms.equipTypes)');
  }

  console.log('inspector-mcenter2-090.test.js: ok');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
