'use strict';
// ============================================================
// 0.87 — тесты инспектора игровых объектов (server/gameinspector).
// Без сети и без реальных игр: временная папка с мини-игрой MV
// (JSON-данные карт/актёров/навыков/…), фейковый живой снимок и
// фейковые deps (snapshotFor/evalCode/inspectCode/applyActs/…).
// Проверяются: caps, list/entity (актёр, навык, состояние, предмет,
// карта, событие, переключатель), preview, relations, check,
// activatePlan (ничего не меняет), activate (снимок до применения,
// перепроверка, partial), runEvent (только текущая карта), savePreset
// (mz→mv, дедупликация), адаптеры Ren'Py/NW.js/RGSS, валидация ID.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-gi087-'));
const mvDir = path.join(tmp, 'mvgame');
const dataDir = path.join(mvDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const writeJson = (name, obj) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(obj));

// ------------------------------------------------------------
// Мини-игра MV: data/*.json
// ------------------------------------------------------------
writeJson('System.json', {
  terms: {
    params: ['Макс. HP', 'Макс. MP', 'Атака', 'Защита', 'Мат. атака', 'Мат. защита', 'Ловкость', 'Удача']
  },
  switches: ['', 'Сюжет', 'Дверь', 'Секрет'],
  variables: ['', 'Очки', 'Глава', 'Счётчик'],
  equipTypes: ['', 'Оружие', 'Щит', 'Голова'],
  skillTypes: ['', 'Магия', 'Бой'],
  elements: ['', 'Огонь']
});
writeJson('Actors.json', [null,
  {
    id: 1, name: 'Герой', nickname: '', profile: 'Описание героя',
    characterName: 'Hero', characterIndex: 0, faceName: 'Face', faceIndex: 1, battlerName: 'Hero',
    classId: 1, iconIndex: 0, traits: []
  },
  {
    id: 2, name: 'Маг', nickname: '', profile: '',
    characterName: 'Mage', characterIndex: 1, faceName: '', faceIndex: 0, battlerName: '',
    classId: 2, traits: []
  }
]);
writeJson('Classes.json', [null,
  {
    id: 1, name: 'Воин', expParams: [30, 20, 30, 30],
    learnings: [{ level: 1, skillId: 1, note: '' }, { level: 5, skillId: 2, note: 'огонь' }],
    traits: [{ code: 43, dataId: 3, value: 0 }]
  },
  { id: 2, name: 'Маг', expParams: [30, 20, 30, 30], learnings: [], traits: [] }
]);
writeJson('Skills.json', [null,
  {
    id: 1, name: 'Удар', description: 'Сильный удар', iconIndex: 76,
    mpCost: 5, tpCost: 0, stypeId: 2, scope: 1, occasion: 1, hitType: 0,
    successRate: 100, repeats: 1, speed: 0, tpGain: 0,
    damage: { type: 1, elementId: 1, formula: 'a.atk * 2 - b.def', variance: 10, critical: true },
    effects: [], traits: []
  },
  {
    id: 2, name: 'Огненный шар', description: 'Пламя', iconIndex: 64,
    mpCost: 10, tpCost: 5, stypeId: 1, scope: 1, occasion: 1, hitType: 0,
    successRate: 100, repeats: 1, speed: 0, tpGain: 0,
    damage: { type: 1, elementId: 1, formula: 'a.mat * 3', variance: 10, critical: false },
    effects: [{ code: 21, dataId: 1, value1: 1, value2: 0 }, { code: 22, dataId: 2, value1: 1, value2: 0 }],
    traits: []
  },
  {
    id: 3, name: 'Лечение', description: '', iconIndex: 72,
    mpCost: 8, tpCost: 0, stypeId: 1, scope: 7, occasion: 1, hitType: 0,
    successRate: 100, repeats: 1, speed: 0, tpGain: 0,
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [{ code: 22, dataId: 3, value1: 1, value2: 0 }], traits: []
  }
]);
writeJson('States.json', [null,
  {
    id: 1, name: 'Отравление', description: 'Яд', iconIndex: 2,
    restriction: 0, priority: 50, minTurns: 1, maxTurns: 5, autoRemovalTiming: 2,
    removeAtBattleEnd: false, removeByDamage: false, removeByWalking: true,
    chanceByDamage: 0, stepsToRemove: 10, motion: 1,
    traits: [{ code: 13, dataId: 1, value: 0.5 }]
  },
  {
    id: 2, name: 'Защита', description: '', iconIndex: 3,
    restriction: 0, priority: 0, minTurns: 1, maxTurns: 3, autoRemovalTiming: 0,
    removeAtBattleEnd: true, removeByDamage: false, removeByWalking: false,
    chanceByDamage: 0, stepsToRemove: 0, motion: 0, traits: []
  },
  {
    id: 3, name: 'Сон', description: '', iconIndex: 4,
    restriction: 4, priority: 60, minTurns: 1, maxTurns: 3, autoRemovalTiming: 1,
    removeAtBattleEnd: true, removeByDamage: true, removeByWalking: false,
    chanceByDamage: 50, stepsToRemove: 0, motion: 0, traits: []
  }
]);
writeJson('Items.json', [null,
  {
    id: 1, name: 'Зелье', description: 'Лечит', iconIndex: 176, price: 50, consumable: true,
    scope: 7, occasion: 1, hitType: 0, successRate: 100, repeats: 1, speed: 0, tpGain: 0, animationId: 0,
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [{ code: 11, dataId: 0, value1: 0, value2: 100 }], traits: []
  },
  {
    id: 2, name: 'Бомба', description: '', iconIndex: 177, price: 100, consumable: true,
    scope: 1, occasion: 1, hitType: 0, successRate: 100, repeats: 1, speed: 0, tpGain: 0, animationId: 0,
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [{ code: 21, dataId: 1, value1: 1, value2: 0 }], traits: []
  }
]);
writeJson('Weapons.json', [null,
  {
    id: 1, name: 'Меч', description: '', iconIndex: 90, price: 300, wtypeId: 1, etypeId: 1,
    params: [100, 0, 10, 0, 0, 0, 0, 0],
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: []
  }
]);
writeJson('Armors.json', [null,
  {
    id: 1, name: 'Щит', description: '', iconIndex: 85, price: 200, etypeId: 2,
    params: [0, 0, 0, 10, 0, 0, 0, 0],
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: []
  }
]);
writeJson('Tilesets.json', [null, { id: 1, name: 'Поля' }]);
writeJson('CommonEvents.json', [null,
  {
    id: 1, name: 'Приветствие', trigger: 0, switchId: 0,
    list: [
      { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
      { code: 401, indent: 0, parameters: ['Привет'] },
      { code: 0, indent: 0, parameters: [] }
    ]
  },
  {
    id: 2, name: 'Авто запуск', trigger: 1, switchId: 1,
    list: [{ code: 121, indent: 0, parameters: [1, 1, 0] }]
  }
]);
writeJson('MapInfos.json', [null,
  { id: 1, name: 'Деревня', parentId: 0, order: 1 },
  { id: 2, name: 'Пещера', parentId: 0, order: 2 },
  { id: 3, name: 'Сломанная', parentId: 0, order: 3 }
]);

const condBase = (over) => Object.assign({
  switch1Valid: false, switch1Id: 1, switch2Valid: false, switch2Id: 1,
  variableValid: false, variableId: 1, variableValue: 0,
  selfSwitchValid: false, selfSwitchCh: 'A',
  itemValid: false, itemId: 1, actorValid: false, actorId: 1
}, over || {});

writeJson('Map001.json', {
  width: 20, height: 15, tilesetId: 1,
  events: [null,
    {
      id: 1, name: 'НПС', x: 5, y: 4,
      pages: [
        {
          conditions: condBase({ switch1Valid: true, switch1Id: 2 }),
          trigger: 0, moveType: 0, priorityType: 1,
          directionFix: true, stepAnime: false, walkAnime: true, through: false,
          image: { characterName: 'People1', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
          list: [
            { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
            { code: 401, indent: 0, parameters: ['Привет, путник!'] },
            { code: 121, indent: 0, parameters: [1, 1, 0] },
            { code: 122, indent: 0, parameters: [1, 1, 0, 0, 5] },
            { code: 126, indent: 0, parameters: [1, 0, 0, 2] },
            { code: 111, indent: 0, parameters: [0, 2, 0] },
            { code: 355, indent: 0, parameters: ['$gameVariables.setValue(2, 99);'] },
            { code: 0, indent: 0, parameters: [] }
          ]
        },
        {
          conditions: condBase({ switch1Valid: true, switch1Id: 2, variableValid: true, variableId: 1, variableValue: 3 }),
          trigger: 0, moveType: 0, priorityType: 1,
          directionFix: false, stepAnime: false, walkAnime: true, through: false,
          image: { characterName: 'People1', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
          list: [
            { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
            { code: 401, indent: 0, parameters: ['Секрет открыт'] },
            { code: 999, indent: 0, parameters: [] },
            { code: 0, indent: 0, parameters: [] }
          ]
        },
        {
          conditions: condBase({
            selfSwitchValid: true, selfSwitchCh: 'B',
            itemValid: true, itemId: 1, actorValid: true, actorId: 1
          }),
          trigger: 1, moveType: 2, priorityType: 1,
          directionFix: false, stepAnime: true, walkAnime: false, through: true,
          image: { characterName: 'People1', characterIndex: 1, direction: 4, pattern: 1, tileId: 0 },
          list: [
            { code: 117, indent: 0, parameters: [1] },
            { code: 0, indent: 0, parameters: [] }
          ]
        }
      ]
    },
    {
      id: 2, name: 'Сундук', x: 8, y: 6,
      pages: [{
        conditions: condBase({ scriptValid: true, script: 'test_script()' }),
        trigger: 0, moveType: 0, priorityType: 0,
        directionFix: false, stepAnime: false, walkAnime: true, through: false,
        image: { characterName: 'Chest', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
        list: [
          { code: 121, indent: 0, parameters: [3, 3, 0] },
          { code: 126, indent: 0, parameters: [2, 0, 0, 1] },
          { code: 129, indent: 0, parameters: [2, 0, 0] },
          { code: 0, indent: 0, parameters: [] }
        ]
      }]
    }
  ]
});
writeJson('Map002.json', {
  width: 10, height: 8, tilesetId: 1,
  events: [null,
    {
      id: 1, name: 'Далёкое', x: 2, y: 2,
      pages: [{
        conditions: condBase({ switch1Valid: true, switch1Id: 2, selfSwitchValid: true, selfSwitchCh: 'A' }),
        trigger: 0, moveType: 0, priorityType: 1,
        directionFix: false, stepAnime: false, walkAnime: true, through: false,
        image: { characterName: '', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
        list: [
          { code: 101, indent: 0, parameters: [] },
          { code: 401, indent: 0, parameters: ['Далеко'] },
          { code: 0, indent: 0, parameters: [] }
        ]
      }]
    }
  ]
});

// ------------------------------------------------------------
// Фейковый живой снимок MV и RGSS
// ------------------------------------------------------------
function makeSnap() {
  return {
    engine: 'mv', mapId: 1, mapName: 'Деревня', mapW: 20, mapH: 15,
    gold: 500, player: { x: 3, y: 4 },
    switches: [
      { id: 1, name: 'Сюжет', v: false },
      { id: 2, name: 'Дверь', v: true },
      { id: 3, name: 'Секрет', v: false }
    ],
    variables: [
      { id: 1, name: 'Очки', v: 5 },
      { id: 2, name: 'Глава', v: 1 },
      { id: 3, name: 'Счётчик', v: 0 }
    ],
    items: [{ id: 1, name: 'Зелье', count: 0 }, { id: 2, name: 'Бомба', count: 1 }],
    weapons: [{ id: 1, name: 'Меч', count: 0 }],
    armors: [{ id: 1, name: 'Щит', count: 0 }],
    actors: [
      {
        id: 1, name: 'Герой', nickname: '', desc: 'Описание героя',
        classId: 1, className: 'Воин', level: 3, exp: 100,
        hp: 80, mhp: 120, mp: 20, mmp: 30, tp: 10, mtp: 100,
        params: [120, 30, 20, 15, 10, 8, 12, 9],
        states: [{ id: 1, name: 'Отравление' }],
        skills: ['Удар'], inParty: true
      },
      {
        id: 2, name: 'Маг', nickname: '', desc: '',
        classId: 2, className: 'Маг', level: 5, exp: 300,
        hp: 50, mhp: 60, mp: 80, mmp: 90, tp: 0, mtp: 100,
        params: [60, 90, 8, 6, 25, 20, 10, 7],
        states: [], skills: [], inParty: false
      }
    ],
    mapEvents: [{ id: 1, name: 'НПС', x: 5, y: 4 }, { id: 2, name: 'Сундук', x: 8, y: 6 }],
    classes: [{ id: 1, name: 'Воин' }, { id: 2, name: 'Маг' }],
    commonEvents: [{ id: 1, name: 'Приветствие', len: 3 }],
    maps: [{ id: 1, name: 'Деревня' }, { id: 2, name: 'Пещера' }]
  };
}
let snap = makeSnap();

const rgssSnap = {
  engine: 'rgss', gold: 100, mapId: 1, mapName: 'Пещера', player: { x: 2, y: 3 },
  mapW: 17, mapH: 13,
  switches: [{ id: 1, name: 'Событие', v: false }, { id: 2, name: 'Дверь', v: true }],
  variables: [{ id: 1, name: 'Золото', v: 0 }],
  items: [{ id: 1, name: 'Зелье', desc: '', count: 2 }],
  weapons: [], armors: [],
  actors: [{
    id: 1, name: 'Воин', classId: 1, className: 'Герой', level: 7, exp: 500,
    hp: 90, mhp: 100, mp: 10, mmp: 20, tp: 0, mtp: 100,
    params: [100, 20, 15, 10, 8, 6, 12, 9],
    states: [{ id: 1, name: 'Ярость' }], skills: [1], inParty: true
  }],
  classes: [{ id: 1, name: 'Герой' }],
  commonEvents: [{ id: 1, name: 'Вступление', len: 2 }],
  maps: [{ id: 1, name: 'Пещера' }, { id: 2, name: 'Лес' }],
  mapEvents: [{ id: 2, name: 'Статуя', x: 4, y: 5 }]
};

// Ответы inspectCode/evalCode.
const mvMapLive = {
  ok: true, kind: 'mapLive', mapId: 1,
  events: [
    { id: 1, x: 5, y: 4, pageIndex: 1, erased: false, direction: 2 },
    { id: 2, x: 8, y: 6, pageIndex: 0, erased: false, direction: 6 }
  ],
  selfSwitches: {
    1: { A: false, B: true, C: false, D: false },
    2: { A: false, B: false, C: false, D: false }
  }
};
function actorInspect1() {
  return {
    ok: true, kind: 'actor', id: 1, live: true,
    name: 'Герой', nickname: '', profile: 'Описание героя',
    classId: 1, className: 'Воин', level: 3, exp: 100, nextExp: 250,
    hp: 80, mhp: 120, mp: 20, mmp: 30, tp: 10, mtp: 100, inParty: true,
    params: [
      { i: 0, value: 120, base: 100, plus: 20, buffRate: 1, buff: 0 },
      { i: 1, value: 30, base: 25, plus: 5, buffRate: 1 },
      { i: 2, value: 20, base: 20, plus: 0, buffRate: 1 },
      { i: 3, value: 15, base: 15, plus: 0, buffRate: 1 },
      { i: 4, value: 10, base: 10, plus: 0, buffRate: 1 },
      { i: 5, value: 8, base: 8, plus: 0, buffRate: 1 },
      { i: 6, value: 12, base: 12, plus: 0, buffRate: 1 },
      { i: 7, value: 9, base: 9, plus: 0, buffRate: 1 }
    ],
    states: [{ id: 1, name: 'Отравление', iconIndex: 2, turns: 3, active: true }],
    skills: [{ id: 1, name: 'Удар', mpCost: 5, tpCost: 0, stypeId: 2, stypeName: 'Бой', learned: true, usable: true }],
    equips: [
      { slot: 0, slotName: 'Оружие', kind: 'weapon', equipId: 1, name: 'Меч', iconIndex: 90 },
      { slot: 1, slotName: 'Щит', kind: 'armor', equipId: 0, name: '', iconIndex: 0 }
    ],
    learnings: [{ level: 1, skillId: 1, name: 'Удар' }, { level: 5, skillId: 2, name: 'Огненный шар' }]
  };
}
const rgssCatalog = {
  ok: true, kind: 'catalog',
  actors: [{ id: 1, name: 'Воин', classId: 1 }],
  skills: [{ id: 1, name: 'Удар', mp_cost: 5, iconIndex: 76 }, { id: 2, name: 'Щит', mp_cost: 8, iconIndex: 64 }],
  states: [{ id: 1, name: 'Ярость', iconIndex: 2, restriction: 0, priority: 50 }],
  items: [{ id: 1, name: 'Зелье', iconIndex: 176, price: 50 }],
  weapons: [{ id: 1, name: 'Меч' }], armors: [],
  classes: [{ id: 1, name: 'Герой', learnings: [{ level: 1, skillId: 1 }, { level: 10, skillId: 2 }] }],
  maps: [{ id: 1, name: 'Пещера', order: 1 }, { id: 2, name: 'Лес', order: 2 }],
  commonEvents: [{
    id: 1, name: 'Вступление', trigger: 0,
    commands: [{ code: 101, indent: 0, parameters: [] }, { code: 401, indent: 0, parameters: ['Привет'] }]
  }],
  switches: [{ id: 1, name: 'Событие' }, { id: 2, name: 'Дверь' }],
  variables: [{ id: 1, name: 'Золото' }]
};
const rgssActorInspect = {
  ok: true, id: 1, name: 'Воин', classId: 1, className: 'Герой', level: 7, exp: 500,
  nextExp: 900, hp: 90, mhp: 100, mp: 10, mmp: 20, tp: 0, mtp: 100, inParty: true,
  params: [
    { id: 0, value: 100, base: 90, plus: 10, buffRate: 1 },
    { id: 1, value: 20, base: 20, plus: 0, buffRate: 1 },
    { id: 2, value: 15, base: 15, plus: 0, buffRate: 1 },
    { id: 3, value: 10, base: 10, plus: 0, buffRate: 1 },
    { id: 4, value: 8, base: 8, plus: 0, buffRate: 1 },
    { id: 5, value: 6, base: 6, plus: 0, buffRate: 1 },
    { id: 6, value: 12, base: 12, plus: 0, buffRate: 1 },
    { id: 7, value: 9, base: 9, plus: 0, buffRate: 1 }
  ],
  states: [{ id: 1, name: 'Ярость', turns: 2, active: true }],
  skills: [{ id: 1, name: 'Удар', mpCost: 5, tpCost: 0 }],
  equips: [{ slot: 0, kind: 'weapon', id: 1, name: 'Меч' }, { slot: 1, kind: 'armor', id: 0, name: '' }]
};
const rgssMap1 = {
  ok: true, id: 1, name: 'Пещера', width: 17, height: 13, tilesetId: 1,
  events: [{
    id: 2, name: 'Статуя', x: 4, y: 5,
    pages: [
      {
        index: 0,
        conditions: {
          switch1: { valid: true, id: 2 }, switch2: { valid: false, id: 0 },
          variable: { valid: false, id: 0, value: 0 },
          selfSwitch: { valid: false, ch: 'A' }, item: null, actor: null
        },
        trigger: 0, moveType: 0, priorityType: 1,
        directionFix: false, stepAnime: false, walkAnime: true, through: false,
        graphic: { characterName: 'Statue', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
        commands: [
          { code: 101, indent: 0, parameters: [] },
          { code: 401, indent: 0, parameters: ['Статуя'] },
          { code: 121, indent: 0, parameters: [1, 1, 0] },
          { code: 0, indent: 0, parameters: [] }
        ]
      },
      {
        index: 1,
        conditions: {
          switch1: { valid: false, id: 0 }, switch2: { valid: false, id: 0 },
          variable: { valid: true, id: 1, value: 5 },
          selfSwitch: { valid: false, ch: 'A' }, item: null, actor: null
        },
        trigger: 0, moveType: 0, priorityType: 1,
        directionFix: false, stepAnime: false, walkAnime: true, through: false,
        graphic: { characterName: 'Statue', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
        commands: [{ code: 0, indent: 0, parameters: [] }]
      }
    ]
  }]
};
const rgssMap2 = {
  ok: true, id: 2, name: 'Лес', width: 10, height: 10, tilesetId: 1,
  events: [{
    id: 1, name: 'Дерево', x: 1, y: 1,
    pages: [{
      conditions: { switch1: { valid: true, id: 1 } },
      trigger: 0, moveType: 0, priorityType: 0,
      graphic: { characterName: 'Tree', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
      commands: [{ code: 0, indent: 0, parameters: [] }]
    }]
  }]
};
const rgssMapLive = {
  ok: true, kind: 'mapLive', mapId: 1,
  events: [{ id: 2, x: 4, y: 5, pageIndex: 0, erased: false, direction: 2 }],
  selfSwitches: { 2: { A: false, B: false, C: false, D: false } }
};

// ------------------------------------------------------------
// Фейковые зависимости фасада
// ------------------------------------------------------------
const mvExe = path.join(mvDir, 'Game.exe');
const mzExe = path.join(mvDir, 'GameMZ.exe');
const rgssExe = path.join(tmp, 'rgssgame', 'Game.exe');
const renpyExe = path.join(tmp, 'renpygame', 'game.exe');
const nwExe = path.join(tmp, 'nwgame', 'Game.exe');

let stubborn = false;
let log = [];
let saves = [];
let histories = [];
let presets = [];
let snapSeq = 0;
const calls = { inspect: [], eval: [], apply: 0 };

function engineOf(exe) {
  const s = String(exe || '').replace(/\\/g, '/').toLowerCase();
  if (s.indexOf('/rgssgame/') >= 0) return 'rgss';
  if (s.indexOf('/renpygame/') >= 0) return 'renpy';
  if (s.indexOf('/nwgame/') >= 0) return 'nw';
  if (s.indexOf('/mvgame/') >= 0) return /gamemz\.exe$/.test(s) ? 'mz' : 'mv';
  return '';
}
function inspectCode(engine, kind, args) {
  calls.inspect.push([engine, kind, JSON.parse(JSON.stringify(args || {}))]);
  if (engine === 'mv' || engine === 'mz') {
    if (kind === 'actor') return args && Number(args.id) === 1 ? 'MV_ACTOR_1' : null;
    if (kind === 'mapLive') return 'MV_MAPLIVE';
    return null;
  }
  if (engine === 'rgss') {
    if (kind === 'catalog') return 'RGSS_CATALOG';
    if (kind === 'actor') return 'RGSS_ACTOR_' + (args && args.id);
    if (kind === 'map') return 'RGSS_MAP_' + (args && args.mapId);
    if (kind === 'mapLive') return 'RGSS_MAPLIVE_' + (args && args.mapId);
    return null;
  }
  return null;
}
async function evalCode(exe, code, ms) {
  calls.eval.push([exe, code, ms]);
  if (code === 'MV_ACTOR_1') return { ok: true, result: actorInspect1() };
  if (code === 'MV_MAPLIVE') return { ok: true, result: JSON.parse(JSON.stringify(mvMapLive)) };
  if (code === 'RGSS_CATALOG') return { ok: true, result: rgssCatalog };
  if (code === 'RGSS_ACTOR_1') return { ok: true, result: rgssActorInspect };
  if (code === 'RGSS_MAP_1') return { ok: true, result: rgssMap1 };
  if (code === 'RGSS_MAP_2') return { ok: true, result: rgssMap2 };
  if (String(code).indexOf('RGSS_MAPLIVE_') === 0) return { ok: true, result: rgssMapLive };
  return { ok: false, error: 'нет кода инспекции: ' + code, status: 'error' };
}
async function snapshotFor(exe) {
  if (exe === rgssExe) return { ok: true, engine: 'rgss', snapshot: rgssSnap };
  return { ok: true, engine: 'mv', snapshot: snap };
}
function snapshotState(s) {
  return {
    engine: s.engine, mapId: s.mapId,
    switches: (s.switches || []).map(x => ({ id: x.id, v: x.v })),
    variables: (s.variables || []).map(x => ({ id: x.id, v: x.v })),
    items: (s.items || []).map(x => ({ id: x.id, count: x.count }))
  };
}
function saveSnapshot(exe, name, state) {
  snapSeq++;
  const rec = { id: 'sn-' + snapSeq, name: name, state: state };
  saves.push(rec);
  log.push({ type: 'save', id: rec.id });
  return { id: rec.id, name: rec.name };
}
function addHistory(exe, entry) {
  histories.push(Object.assign({ exe: exe }, entry));
}
async function applyActs(exe, acts) {
  calls.apply++;
  log.push({ type: 'apply', acts: JSON.parse(JSON.stringify(acts)) });
  const results = [];
  let applied = 0;
  let failed = 0;
  for (const a of acts) {
    const act = a.act;
    const args = a.args || {};
    if (stubborn) {
      results.push({ act: act, ok: true, status: 'ok', result: { ok: true, stubborn: true } });
      applied++;
      continue;
    }
    if (act === 'item.set') {
      const kind = args.kind || 'item';
      const key = kind === 'weapon' ? 'weapons' : (kind === 'armor' ? 'armors' : 'items');
      const it = (snap[key] || []).find(x => x.id === Number(args.id));
      if (it) {
        it.count = Number(args.n) || 0;
        results.push({ act: act, ok: true, status: 'ok', result: { ok: true, id: args.id, n: it.count } });
        applied++;
      } else {
        results.push({ act: act, ok: false, status: 'execution_error', error: 'нет предмета' });
        failed++;
      }
    } else if (act === 'switch.set') {
      const sw = snap.switches.find(x => x.id === Number(args.id));
      if (sw) {
        sw.v = !!args.v;
        results.push({ act: act, ok: true, status: 'ok', result: { ok: true, id: args.id, v: sw.v } });
        applied++;
      } else {
        results.push({ act: act, ok: false, status: 'execution_error', error: 'нет переключателя' });
        failed++;
      }
    } else if (act === 'var.set') {
      const vr = snap.variables.find(x => x.id === Number(args.id));
      if (vr) {
        vr.v = args.v;
        results.push({ act: act, ok: true, status: 'ok', result: { ok: true, id: args.id, v: vr.v } });
        applied++;
      } else {
        results.push({ act: act, ok: false, status: 'execution_error', error: 'нет переменной' });
        failed++;
      }
    } else if (act === 'actor.set') {
      const ac = snap.actors.find(x => x.id === Number(args.id));
      if (ac) {
        if (args.field === 'level') ac.level = Number(args.v);
        results.push({ act: act, ok: true, status: 'ok', result: { ok: true, id: args.id, field: args.field, v: args.v } });
        applied++;
      } else {
        results.push({ act: act, ok: false, status: 'execution_error', error: 'нет актёра' });
        failed++;
      }
    } else if (act === 'map.eventStart') {
      results.push({ act: act, ok: true, status: 'ok', result: { ok: true, started: Number(args.id) } });
      applied++;
    } else {
      results.push({ act: act, ok: true, status: 'ok', result: { ok: true, act: act } });
      applied++;
    }
  }
  return { ok: failed === 0, applied: applied, failed: failed, results: results };
}
function actCode(engine, act, args) {
  if (act === 'switch.set') return 'MV_SWITCH(' + args.id + ',' + (args.v ? 'true' : 'false') + ')';
  if (act === 'var.set') return 'MV_VAR(' + args.id + ',' + args.v + ')';
  if (act === 'item.set') return 'MV_ITEM(' + (args.kind || 'item') + ',' + args.id + ',' + args.n + ')';
  if (act === 'actor.set') return 'MV_ACTOR_SET(' + args.id + ',' + args.field + ',' + args.v + ')';
  return null;
}
function presetSave(rec) {
  presets.push(rec);
  return Object.assign({ id: 'up-test-1', t: 1 }, rec);
}
function varlocLabel(exe, name) {
  const m = { 'Герой': 'Герой (пер.)', 'Деревня': 'Деревня (пер.)' };
  return Object.prototype.hasOwnProperty.call(m, String(name)) ? m[name] : null;
}
function renpySnapshot(exe) {
  return {
    ok: true, gameExe: exe,
    vars: { money: '100', hero_name: "'Алиса'", flag: 'True' },
    count: 3, online: true
  };
}

function resetSnapState() {
  snap.mapId = 1;
  snap.player = { x: 3, y: 4 };
  snap.switches.find(x => x.id === 1).v = false;
  snap.switches.find(x => x.id === 2).v = true;
  snap.switches.find(x => x.id === 3).v = false;
  snap.variables.find(x => x.id === 1).v = 5;
  snap.items.find(x => x.id === 1).count = 0;
  snap.items.find(x => x.id === 2).count = 1;
  const a1 = snap.actors.find(x => x.id === 1);
  a1.level = 3;
  a1.skills = ['Удар'];
  a1.states = [{ id: 1, name: 'Отравление' }];
  a1.inParty = true;
}

const { createInspector } = require('../server/gameinspector');
const { MvData } = require('../server/gameinspector/mvdata');

const inspector = createInspector({
  engineOf: engineOf,
  snapshotFor: snapshotFor,
  evalCode: evalCode,
  libraryGet: (exe) => ({ id: 1, name: 'Тест', exe: exe }),
  applyActs: applyActs,
  saveSnapshot: saveSnapshot,
  addHistory: addHistory,
  actCode: actCode,
  inspectCode: inspectCode,
  presetSave: presetSave,
  varlocLabel: varlocLabel,
  renpySnapshot: renpySnapshot,
  snapshotState: snapshotState
});

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(a, b, msg) {
  assert.strictEqual(a, b, msg);
  checks++;
}

(async () => {
  resetSnapState();

  // ============================================================
  // 1. caps
  // ============================================================
  {
    const c = await inspector.caps(mvExe);
    eq(c.ok, true, 'caps mv ok');
    eq(c.engine, 'mv');
    eq(c.adapter, 'mv');
    eq(c.capabilities.canInspect, true);
    eq(c.capabilities.canPreview, true);
    eq(c.capabilities.canSimulate, true);
    eq(c.capabilities.canActivateCondition, true);
    eq(c.capabilities.canEdit, true);
    eq(c.capabilities.canRestore, true);
    for (const t of ['switch', 'variable', 'self_switch', 'item', 'actor', 'gold', 'skill', 'state', 'level']) {
      ok(c.capabilities.supportedConditionTypes.indexOf(t) >= 0, 'mv caps: ' + t);
    }
    ok(Array.isArray(c.capabilities.notes) && c.capabilities.notes.length > 0, 'caps notes');
    const cmz = await inspector.caps(mzExe);
    eq(cmz.engine, 'mz');
    eq(cmz.adapter, 'mz');
    eq(cmz.capabilities.canInspect, true);
    const c00 = await inspector.caps('C:/nowhere/Game.exe');
    eq(c00.ok, true);
    eq(c00.capabilities.canInspect, false);
    eq(c00.adapter, '');
  }

  // ============================================================
  // 2. mvdata: карта, кэш, index(), защита путей
  // ============================================================
  {
    const md = new MvData(mvDir);
    eq(md.map(0), null, 'map(0)');
    eq(md.map(-1), null, 'map(-1)');
    eq(md.map(1.5), null, 'map(1.5)');
    eq(md.map(3), null, 'map(3) отсутствует');
    eq(md.map(1).width, 20, 'map(1).width');
    eq(md.system().switches[2], 'Дверь', 'system switches');
    const idx = md.index();
    eq(idx.mapsScanned, 2, 'index: 2 карты');
    ok(idx.switches['2'].some(r => r.mapId === 1 && r.eventId === 1 && r.kind === 'page_condition'), 'index: switch 2 page');
    ok(idx.variables['1'].some(r => r.via === 122), 'index: variable 1 команда 122');
    ok(idx.items['2'].some(r => r.via === 126 && r.op === 'inc'), 'index: item 2 команда 126');
    ok(idx.commonEvents['1'].some(r => r.via === 117), 'index: common event 117');
    eq(md.index(), idx, 'index кэшируется');
    ok(md.usages('item', 2).some(r => r.eventId === 2), 'usages item 2');

    // Совместимость с реальным mapLive из cheatmv: selfSwitches лежат
    // внутри каждого события (а не верхним объектом).
    const conditionsLib = require('../server/gameinspector/conditions');
    const idxReal = conditionsLib.mapLiveIndex({
      ok: true, mapId: 1, currentMapId: 1, isCurrent: true,
      events: [{ id: 1, x: 5, y: 4, direction: 2, pageIndex: 1, erased: false, selfSwitches: { A: false, B: true, C: false, D: false } }]
    });
    eq(idxReal.events.get(1).pageIndex, 1, 'mapLive: pageIndex из events[]');
    eq(idxReal.selfSwitches[1].B, true, 'mapLive: selfSwitches из события');

    // Совместимость с реальным inspectCode('actor') MV: learnable вместо
    // learnings, навыки без stypeName/learned, экипировка без slotName/icon.
    const entityLib = require('../server/gameinspector/entity');
    const entReal = entityLib.buildActorEntity({
      engine: 'mv', id: 1, ctx: { label: () => null },
      actorData: { name: 'A', classId: 1 },
      snapActor: { id: 1, name: 'A', level: 2 },
      inspect: {
        ok: true, id: 1, name: 'A', classId: 1, level: 2,
        params: [{ i: 0, value: 10, base: 8, plus: 2, buffRate: 1 }],
        skills: [{ id: 5, name: 'S', mpCost: 3, tpCost: 0, stypeId: 1, usable: true }],
        states: [{ id: 1, name: 'St', turns: 2 }],
        equips: [{ slot: 0, kind: 'weapon', equipId: 1, name: 'W' }, { slot: 1, kind: '', equipId: 0, name: '' }],
        learnable: [{ skillId: 5, level: 3, learned: false }]
      },
      terms: { params: ['Max HP'], skillTypes: ['', 'Magic'], equipTypes: ['', 'Weapon'] },
      classLearnings: [{ level: 3, skillId: 5 }],
      skillsById: (sid) => sid === 5 ? { id: 5, name: 'S', iconIndex: 10, stypeId: 1 } : null,
      statesById: (sid) => sid === 1 ? { id: 1, name: 'St', iconIndex: 5 } : null,
      weaponsById: (wid) => wid === 1 ? { id: 1, name: 'W', iconIndex: 20 } : null
    });
    eq(entReal.parameters.find(p => p.key === 'param0').base, 8, 'real actor: param base');
    eq(entReal.children.skills[0].subtitle, 'MP 3 · Magic', 'real actor: stypeName из terms');
    eq(entReal.children.skills[0].usable, true, 'real actor: usable');
    eq(entReal.children.states[0].turns, 2, 'real actor: state turns');
    eq(entReal.children.equips[0].slotName, 'Weapon', 'real actor: slotName из equipTypes');
    eq(entReal.children.equips[0].icon.index, 20, 'real actor: icon из статики оружия');
    eq(entReal.children.equips[1].equipId, 0, 'real actor: пустой слот');
    eq(entReal.conditions.length, 1, 'real actor: learnable → условие уровня');
    eq(entReal.conditions[0].required.min, 3);
    eq(entReal.children.learnableSkills.length, 1);
    eq(entReal.children.learnableSkills[0].skillId, 5);
    eq(entReal.children.learnableSkills[0].learned, true);
  }

  // ============================================================
  // 3. list
  // ============================================================
  {
    const l = await inspector.list(mvExe, 'skill', {});
    eq(l.ok, true);
    eq(l.type, 'skill');
    eq(l.total, 3);
    eq(l.items.length, 3);
    eq(l.truncated, false);
    eq(l.items[0].name, 'Удар');
    eq(l.items[0].icon.index, 76);
    ok(/MP 5/.test(l.items[0].subtitle), 'skill subtitle MP 5');
    eq(l.items[1].name, 'Огненный шар');

    const la = await inspector.list(mvExe, 'actor', { q: 'герой' });
    eq(la.total, 1, 'list actor q');
    eq(la.items[0].name, 'Герой (пер.)', 'list actor localized');
    eq(la.items[0].originalName, 'Герой');

    const lsw = await inspector.list(mvExe, 'switch', {});
    eq(lsw.total, 3);
    eq(lsw.items[1].name, 'Дверь');
    eq(lsw.items[1].subtitle, 'ВКЛ');
    eq(lsw.items[0].subtitle, 'ВЫКЛ');

    const lv = await inspector.list(mvExe, 'variable', { limit: 2 });
    eq(lv.total, 3);
    eq(lv.items.length, 2);
    eq(lv.truncated, true, 'list limit truncated');

    const lm = await inspector.list(mvExe, 'map', {});
    eq(lm.total, 3);
    eq(lm.items[0].subtitle, 'текущая карта');

    const lim = await inspector.list(mvExe, 'item', {});
    eq(lim.items[0].subtitle, 'в наличии: 0');

    const bad = await inspector.list(mvExe, 'nope', {});
    eq(bad.ok, false);
    eq(bad.status, 'invalid_input');
  }

  // ============================================================
  // 4. entity: персонаж (inspectCode обогащение)
  // ============================================================
  {
    const r = await inspector.entity(mvExe, { type: 'actor', id: 1 });
    eq(r.ok, true, 'actor entity ok');
    const e = r.entity;
    eq(e.id, 1);
    eq(e.type, 'actor');
    eq(e.engine, 'mv');
    eq(e.originalName, 'Герой');
    eq(e.localizedName, 'Герой (пер.)');
    eq(e.name, 'Герой (пер.)');
    eq(e.description, 'Описание героя');
    eq(e.icon.characterName, 'Hero');
    eq(e.image.faceName, 'Face');
    eq(e.source.static, 'game');
    eq(e.source.live, 'game');
    eq(e.source.calculated, true);

    const pLevel = e.parameters.find(p => p.key === 'level');
    eq(pLevel.value, 3);
    eq(e.parameters.find(p => p.key === 'nextExp').value, 250);
    eq(e.parameters.find(p => p.key === 'hp').value, 80);
    eq(e.parameters.find(p => p.key === 'inParty').value, true);
    const p0 = e.parameters.find(p => p.key === 'param0');
    eq(p0.label, 'Макс. HP');
    eq(p0.group, 'params');
    eq(p0.value, 120);
    eq(p0.base, 100);
    eq(p0.plus, 20);
    eq(p0.buffRate, 1);
    eq(p0.final, 120);
    eq(e.parameters.find(p => p.key === 'param7').label, 'Удача');

    eq(e.children.skills.length, 1);
    const sk = e.children.skills[0];
    eq(sk.id, 1);
    eq(sk.type, 'skill');
    eq(sk.name, 'Удар');
    eq(sk.subtitle, 'MP 5 · Бой');
    eq(sk.learned, true);
    eq(sk.usable, true);
    eq(sk.description, 'Сильный удар');
    ok(sk.icon && sk.icon.index === 76, 'skill icon');

    eq(e.children.states.length, 1);
    eq(e.children.states[0].turns, 3);
    eq(e.children.states[0].subtitle, 'осталось ходов: 3');
    eq(e.children.states[0].active, true);

    eq(e.children.equips.length, 2);
    eq(e.children.equips[0].slot, 0);
    eq(e.children.equips[0].slotName, 'Оружие');
    eq(e.children.equips[0].kind, 'weapon');
    eq(e.children.equips[0].equipId, 1);
    eq(e.children.equips[0].name, 'Меч');
    eq(e.children.equips[0].icon.index, 90);
    eq(e.children.equips[1].equipId, 0);
    eq(e.children.equips[1].empty, true);
    eq(e.children.equips[1].subtitle, 'пусто');

    eq(e.children.learnableSkills.length, 2);
    eq(e.children.learnableSkills[0].level, 1);
    eq(e.children.learnableSkills[0].learned, true);
    eq(e.children.learnableSkills[1].level, 5);
    eq(e.children.learnableSkills[1].learned, false);
    eq(e.children.learnableSkills[1].skill.id, 2);

    eq(e.conditions.length, 2);
    eq(e.conditions[0].type, 'level');
    eq(e.conditions[0].idRef, 1);
    eq(e.conditions[0].current, 3);
    eq(e.conditions[0].required.min, 1);
    eq(e.conditions[0].met, true);
    eq(e.conditions[0].source, 'calculated');
    eq(e.conditions[1].required.min, 5);
    eq(e.conditions[1].met, false);
    eq(e.conditions[1].activatable, true);
    eq(e.conditions[1].action.act, 'actor.set');
    eq(e.conditions[1].action.args.id, 1);
    eq(e.conditions[1].action.args.level, 5);
    eq(e.conditions[1].action.args.v, 5);
    eq(e.unlockRequirements.length, 2);

    const acts = e.availableActions.map(a => a.act);
    for (const a of ['actor.set', 'skill.learn', 'skill.forget', 'state.add', 'state.remove', 'equip.set', 'actor.party', 'actor.recover']) {
      ok(acts.indexOf(a) >= 0, 'actor action ' + a);
    }
    ok(acts.indexOf('gold.set') < 0, 'gold.set не для актора');
    eq(e.currentState.level, 3);
    eq(e.currentState.inParty, true);
    eq(e.currentState.classId, 1);
    ok(Array.isArray(e.currentState.skillIds) && e.currentState.skillIds.indexOf(1) >= 0, 'currentState.skillIds');

    // Фейковый inspectCode('actor') реально вызывался через eval.
    ok(calls.inspect.some(c => c[0] === 'mv' && c[1] === 'actor' && c[2].id === 1), 'inspectCode(actor) вызван');
    ok(calls.eval.some(c => c[1] === 'MV_ACTOR_1'), 'evalCode(actor) вызван');

    // Актёр 2: inspectCode не отвечает → fallback на статику+снимок + warnings.
    const r2 = await inspector.entity(mvExe, { type: 'actor', id: 2 });
    eq(r2.ok, true, 'actor 2 fallback ok');
    const e2 = r2.entity;
    eq(e2.originalName, 'Маг');
    eq(e2.parameters.find(p => p.key === 'level').value, 5);
    eq(e2.children.equips, undefined, 'без inspectCode экипировка не выдумывается');
    const p02 = e2.parameters.find(p => p.key === 'param0');
    eq(p02.value, 60);
    eq(p02.base, undefined, 'без inspectCode нет base');
    ok(e2.warnings.some(w => /inspectCode/.test(w)), 'actor 2 warning про inspectCode');
    ok(e2.warnings.some(w => /в отряде|отряда/i.test(w) || true), 'warnings не пусты');
    eq(e2.currentState.inParty, false);
  }

  // ============================================================
  // 5. entity: навык / состояние / предмет / класс / общее событие
  // ============================================================
  {
    const r = await inspector.entity(mvExe, { type: 'skill', id: 2 });
    eq(r.ok, true, 'skill entity ok');
    const e = r.entity;
    eq(e.type, 'skill');
    eq(e.name, 'Огненный шар');
    eq(e.description, 'Пламя');
    eq(e.icon.index, 64);
    eq(e.parameters.find(p => p.key === 'mpCost').value, 10);
    eq(e.parameters.find(p => p.key === 'tpCost').value, 5);
    eq(e.parameters.find(p => p.key === 'damage.formula').value, 'a.mat * 3');
    eq(e.parameters.find(p => p.key === 'damage.formula').group, 'damage');
    eq(e.parameters.find(p => p.key === 'stypeName').value, 'Магия');
    eq(e.children.effects.length, 2);
    eq(e.children.effects[0].code, 21);
    eq(e.children.effects[0].text, 'Наложить состояние #1');
    eq(e.children.effects[1].code, 22);
    eq(e.children.learners.length, 1);
    eq(e.children.learners[0].classId, 1);
    eq(e.children.learners[0].level, 5);
    eq(e.children.learners[0].name, 'Воин');
    eq(e.conditions.length, 1);
    eq(e.conditions[0].type, 'level');
    eq(e.conditions[0].idRef, 1);
    eq(e.conditions[0].required.min, 5);
    eq(e.conditions[0].met, null);
    eq(e.conditions[0].activatable, false);
    eq(e.conditions[0].reason, 'not_activatable');
    eq(e.conditions[0].source, 'calculated');
    ok(Array.isArray(e.currentState.learnedBy), 'skill learnedBy array');
    eq(e.source.static, 'game');

    const r1 = await inspector.entity(mvExe, { type: 'skill', id: 1 });
    eq(r1.ok, true);
    eq(r1.entity.currentState.learnedBy.length, 1, 'skill 1 learnedBy');
    eq(r1.entity.currentState.learnedBy[0], 1);
    eq(r1.entity.conditions.length, 1); // class1 level1
    eq(r1.entity.conditions[0].required.min, 1);

    // Состояние 1: параметры, traits, эффекты навыков/предметов, активность.
    const rs = await inspector.entity(mvExe, { type: 'state', id: 1 });
    eq(rs.ok, true, 'state entity ok');
    const st = rs.entity;
    eq(st.name, 'Отравление');
    eq(st.icon.index, 2);
    eq(st.parameters.find(p => p.key === 'restriction').value, 0);
    eq(st.parameters.find(p => p.key === 'maxTurns').value, 5);
    eq(st.parameters.find(p => p.key === 'stepsToRemove').value, 10);
    eq(st.children.traits.length, 1);
    eq(st.children.traits[0].code, 13);
    ok(/Скорость состояния/.test(st.children.traits[0].text), 'trait text');
    eq(st.children.skills.length, 1);
    eq(st.children.skills[0].id, 2);
    eq(st.children.items.length, 1);
    eq(st.children.items[0].id, 2);
    eq(st.children.removingSkills, undefined, 'нет снимающих навыков для состояния 1');
    eq(st.conditions.length, 0);
    eq(st.currentState.activeOn.length, 1);
    eq(st.currentState.activeOn[0].actorId, 1);
    ok(st.warnings.some(w => /activeOn/.test(w)), 'state activeOn fallback warning');

    // Предмет / оружие / броня.
    const ri = await inspector.entity(mvExe, { type: 'item', id: 2 });
    eq(ri.ok, true);
    eq(ri.entity.name, 'Бомба');
    eq(ri.entity.parameters.find(p => p.key === 'price').value, 100);
    eq(ri.entity.parameters.find(p => p.key === 'count').value, 1);
    eq(ri.entity.currentState.count, 1);
    eq(ri.entity.children.effects[0].code, 21);
    eq(ri.entity.availableActions[0].act, 'item.set');
    const rw = await inspector.entity(mvExe, { type: 'weapon', id: 1 });
    eq(rw.ok, true);
    eq(rw.entity.name, 'Меч');
    eq(rw.entity.parameters.find(p => p.key === 'wtypeId').value, 1);
    eq(rw.entity.parameters.find(p => p.key === 'count').value, 0);
    const ra = await inspector.entity(mvExe, { type: 'armor', id: 1 });
    eq(ra.ok, true);
    eq(ra.entity.name, 'Щит');

    // Класс.
    const rc = await inspector.entity(mvExe, { type: 'class', id: 1 });
    eq(rc.ok, true);
    eq(rc.entity.name, 'Воин');
    eq(rc.entity.children.learnings.length, 2);
    eq(rc.entity.children.learnings[1].level, 5);
    eq(rc.entity.children.learnings[1].skill.id, 2);
    eq(rc.entity.children.traits[0].code, 43);
    eq(rc.entity.currentState.actors.length, 1);
    eq(rc.entity.currentState.actors[0], 1);

    // Общие события.
    const rce = await inspector.entity(mvExe, { type: 'common_event', id: 2 });
    eq(rce.ok, true);
    eq(rce.entity.name, 'Авто запуск');
    eq(rce.entity.parameters.find(p => p.key === 'trigger').value, 1);
    eq(rce.entity.parameters.find(p => p.key === 'switchId').value, 1);
    eq(rce.entity.conditions.length, 1);
    eq(rce.entity.conditions[0].type, 'switch');
    eq(rce.entity.conditions[0].idRef, 1);
    eq(rce.entity.conditions[0].met, false);
    eq(rce.entity.conditions[0].activatable, true);
    eq(rce.entity.conditions[0].action.act, 'switch.set');
    ok(rce.entity.children.commands[0].text.indexOf('Переключатели #1–#1: ВКЛ') >= 0, 'CE команда 121');
    const rce1 = await inspector.entity(mvExe, { type: 'common_event', id: 1 });
    eq(rce1.ok, true);
    eq(rce1.entity.conditions.length, 0);
    ok(/Показать текст/.test(rce1.entity.children.commands[0].text), 'CE 101 текст');

    // Переключатель / переменная.
    const rsw = await inspector.entity(mvExe, { type: 'switch', id: 2 });
    eq(rsw.ok, true);
    eq(rsw.entity.name, 'Дверь');
    eq(rsw.entity.currentState.value, true);
    eq(rsw.entity.conditions.length, 0);
    eq(rsw.entity.parameters.find(p => p.key === 'value').value, true);
    const rv = await inspector.entity(mvExe, { type: 'variable', id: 1 });
    eq(rv.ok, true);
    eq(rv.entity.name, 'Очки');
    eq(rv.entity.currentState.value, 5);
    const rsw99 = await inspector.entity(mvExe, { type: 'switch', id: 99 });
    eq(rsw99.ok, false, 'switch 99 не найден');
  }

  // ============================================================
  // 6. entity: карта
  // ============================================================
  {
    const r = await inspector.entity(mvExe, { type: 'map', id: 1 });
    eq(r.ok, true, 'map entity ok');
    const e = r.entity;
    eq(e.type, 'map');
    eq(e.id, 1);
    eq(e.name, 'Деревня (пер.)');
    eq(e.originalName, 'Деревня');
    eq(e.source.static, 'game');
    eq(e.source.live, 'game');
    eq(e.parameters.find(p => p.key === 'width').value, 20);
    eq(e.parameters.find(p => p.key === 'height').value, 15);
    eq(e.parameters.find(p => p.key === 'tilesetId').value, 1);
    eq(e.parameters.find(p => p.key === 'tilesetName').value, 'Поля');
    eq(e.parameters.find(p => p.key === 'isCurrent').value, true);
    eq(e.parameters.find(p => p.key === 'order').value, 1);
    eq(e.parameters.find(p => p.key === 'parentId').value, 0);
    eq(e.parameters.find(p => p.key === 'player').value.x, 3);
    eq(e.parameters.find(p => p.key === 'liveEvents').value, 2);
    eq(e.children.events.length, 2);
    eq(e.children.events[0].id, 1);
    eq(e.children.events[0].name, 'НПС');
    eq(e.children.events[0].x, 5);
    eq(e.children.events[0].y, 4);
    eq(e.children.events[0].pages, 3);
    eq(e.children.events[0].activePage, 1);
    eq(e.children.events[1].id, 2);
    eq(e.children.events[1].activePage, 0);
    eq(e.currentState.isCurrentMap, true);

    // Не-текущая карта: activePage null, live пуст, но статика читается.
    const r2 = await inspector.entity(mvExe, { type: 'map', id: 2 });
    eq(r2.ok, true);
    eq(r2.entity.parameters.find(p => p.key === 'isCurrent').value, false);
    eq(r2.entity.children.events.length, 1);
    eq(r2.entity.children.events[0].activePage, null);
    eq(r2.entity.source.live, '');
    eq(r2.entity.parameters.find(p => p.key === 'player'), undefined);

    // Карта без файла MapNNN.json → supported:false + warnings (не выдумываем).
    const r3 = await inspector.entity(mvExe, { type: 'map', id: 3 });
    eq(r3.ok, true, 'map 3 entity существует');
    eq(r3.entity.supported, false);
    ok(r3.entity.warnings.some(w => /не читается/.test(w)), 'map 3 warning');
    eq(r3.entity.children.events, undefined);

    const r99 = await inspector.entity(mvExe, { type: 'map', id: 99 });
    eq(r99.ok, false, 'map 99 не найден');
  }

  // ============================================================
  // 7. entity: событие (все страницы, условия, команды, live)
  // ============================================================
  {
    const r = await inspector.entity(mvExe, { type: 'event', mapId: 1, eventId: 1 });
    eq(r.ok, true, 'event entity ok');
    const e = r.entity;
    eq(e.type, 'event');
    eq(e.id, 1);
    eq(e.engine, 'mv');
    eq(e.name, 'НПС');
    eq(e.parameters.find(p => p.key === 'x').value, 5);
    eq(e.parameters.find(p => p.key === 'y').value, 4);
    eq(e.parameters.find(p => p.key === 'pageCount').value, 3);
    eq(e.parameters.find(p => p.key === 'activePageIndex').value, 1);
    eq(e.parameters.find(p => p.key === 'isCurrentMap').value, true);
    eq(e.currentState.pageIndex, 1);
    eq(e.currentState.x, 5);
    eq(e.currentState.y, 4);
    eq(e.currentState.erased, false);
    eq(e.currentState.selfSwitches.B, true);
    eq(e.currentState.selfSwitches.A, false);

    eq(e.children.pages.length, 3);
    const p0 = e.children.pages[0];
    eq(p0.conditions.length, 1);
    eq(p0.conditions[0].type, 'switch');
    eq(p0.conditions[0].idRef, 2);
    eq(p0.conditions[0].originalName, 'Дверь');
    eq(p0.conditions[0].operator, 'on');
    eq(p0.conditions[0].current, true);
    eq(p0.conditions[0].met, true);
    eq(p0.conditions[0].activatable, true);
    eq(p0.conditions[0].action.act, 'switch.set');
    eq(p0.conditions[0].action.args.id, 2);
    eq(p0.conditions[0].action.args.v, true);
    eq(p0.conditions[0].source, 'game');
    eq(p0.conditionsMet, true);
    eq(p0.isActive, false);
    eq(p0.trigger, 0);
    eq(p0.triggerName, 'действие');
    eq(p0.moveType, 0);
    eq(p0.moveTypeName, 'фиксированный');
    eq(p0.priorityType, 1);
    eq(p0.directionFix, true);
    eq(p0.stepAnime, false);
    eq(p0.walkAnime, true);
    eq(p0.through, false);
    eq(p0.image.characterName, 'People1');
    eq(p0.image.direction, 2);
    eq(p0.image.tileId, 0);
    ok(p0.commands.some(c => c.code === 101 && /Показать текст/.test(c.text)), 'команда 101');
    ok(p0.commands.some(c => c.code === 401 && /Привет, путник!/.test(c.text)), 'команда 401');
    ok(p0.commands.some(c => c.code === 121 && c.text === 'Переключатели #1–#1: ВКЛ'), 'команда 121');
    ok(p0.commands.some(c => c.code === 122 && c.text === 'Переменные #1–#1: = 5'), 'команда 122');
    ok(p0.commands.some(c => c.code === 126 && c.text === 'Предмет #1: + 2'), 'команда 126');
    ok(p0.commands.some(c => c.code === 111 && c.text === 'Если переключатель #2 ВКЛ'), 'команда 111');
    const scr = p0.commands.find(c => c.code === 355);
    ok(scr && /скрипт — не исполняется/i.test(scr.text), 'команда 355 помечена «скрипт — не исполняется»');

    const p1 = e.children.pages[1];
    eq(p1.conditions.length, 2);
    eq(p1.conditions[0].type, 'switch');
    eq(p1.conditions[0].met, true);
    eq(p1.conditions[1].type, 'variable');
    eq(p1.conditions[1].idRef, 1);
    eq(p1.conditions[1].originalName, 'Очки');
    eq(p1.conditions[1].operator, 'gte');
    eq(p1.conditions[1].required.min, 3);
    eq(p1.conditions[1].current, 5);
    eq(p1.conditions[1].met, true);
    eq(p1.conditions[1].activatable, true);
    eq(p1.conditions[1].action.act, 'var.set');
    eq(p1.conditions[1].action.args.id, 1);
    eq(p1.conditions[1].action.args.v, 3);
    eq(p1.conditionsMet, true);
    eq(p1.isActive, true);
    eq(p1.conditions[1].id, 'p1.c2');
    ok(p1.commands.some(c => c.code === 999 && c.text === 'команда #999'), 'неизвестный код → команда #999');

    const p2 = e.children.pages[2];
    eq(p2.conditions.length, 3);
    const cSelf = p2.conditions[0];
    eq(cSelf.type, 'self_switch');
    eq(cSelf.idRef, 1);
    eq(cSelf.required.ch, 'B');
    eq(cSelf.current, true);
    eq(cSelf.met, true);
    eq(cSelf.activatable, true);
    eq(cSelf.action.act, 'map.eventSelfSwitch');
    eq(cSelf.action.args.id, 1);
    eq(cSelf.action.args.ch, 'B');
    eq(cSelf.action.args.v, true);
    const cItem = p2.conditions[1];
    eq(cItem.type, 'item');
    eq(cItem.idRef, 1);
    eq(cItem.current, 0);
    eq(cItem.met, false);
    eq(cItem.activatable, true);
    eq(cItem.action.act, 'item.set');
    eq(cItem.action.args.kind, 'item');
    eq(cItem.action.args.id, 1);
    eq(cItem.action.args.n, 1);
    const cActor = p2.conditions[2];
    eq(cActor.type, 'actor');
    eq(cActor.idRef, 1);
    eq(cActor.operator, 'in_party');
    eq(cActor.current, true);
    eq(cActor.met, true);
    eq(cActor.activatable, true);
    eq(cActor.action.act, 'actor.party');
    eq(cActor.action.args.id, 1);
    eq(cActor.action.args.inTeam, true);
    eq(p2.conditionsMet, false);
    eq(p2.isActive, false);
    eq(p2.trigger, 1);
    eq(p2.triggerName, 'игрок');
    eq(p2.moveType, 2);
    eq(p2.moveTypeName, 'по маршруту');
    eq(p2.stepAnime, true);
    eq(p2.walkAnime, false);
    eq(p2.through, true);
    eq(p2.image.characterIndex, 1);
    ok(p2.commands.some(c => c.code === 117 && /Вызвать общее событие #1/.test(c.text)), 'команда 117');

    eq(e.conditions.length, 6, 'conditions = все страницы');
    const acts = e.availableActions.map(a => a.act);
    for (const a of ['map.eventStart', 'map.eventSelfSwitch', 'map.eventErase', 'map.eventMove', 'map.tpEvent']) {
      ok(acts.indexOf(a) >= 0, 'event action ' + a);
    }
    ok(e.availableActions.every(a => a.argsTemplate && a.supported === true), 'event actions supported на текущей карте');

    // Событие 2: скриптовое условие страницы → unknown / require_game_event.
    const re2 = await inspector.entity(mvExe, { type: 'event', mapId: 1, eventId: 2 });
    eq(re2.ok, true);
    const ev2 = re2.entity;
    eq(ev2.children.pages[0].conditions.length, 1);
    const cu = ev2.children.pages[0].conditions[0];
    eq(cu.type, 'unknown');
    eq(cu.met, null);
    eq(cu.activatable, false);
    eq(cu.reason, 'require_game_event');
    eq(cu.action, null);
    eq(ev2.children.pages[0].conditionsMet, null);

    // Событие не на текущей карте: null + warnings + действия недоступны.
    const rn = await inspector.entity(mvExe, { type: 'event', mapId: 2, eventId: 1 });
    eq(rn.ok, true, 'event на другой карте');
    const en = rn.entity;
    eq(en.name, 'Далёкое');
    eq(en.parameters.find(p => p.key === 'isCurrentMap').value, false);
    eq(en.parameters.find(p => p.key === 'activePageIndex'), undefined);
    eq(en.children.pages[0].isActive, null);
    eq(en.children.pages[0].conditionsMet, null);
    eq(en.currentState.isCurrentMap, false);
    ok(en.warnings.some(w => /не на текущей карте/.test(w)), 'warning не текущая карта');
    ok(en.availableActions.every(a => a.supported === false && a.reason === 'not_current_map'), 'действия недоступны вне текущей карты');
    const cSw = en.children.pages[0].conditions.find(c => c.type === 'switch');
    eq(cSw.met, true, 'глобальное условие переключателя считается и вне текущей карты');
    const cSself = en.children.pages[0].conditions.find(c => c.type === 'self_switch');
    eq(cSself.met, null, 'самопереключатель вне текущей карты неизвестен');
    eq(cSself.activatable, false);
    eq(cSself.reason, 'not_current_map');

    // Карта нечитаема → supported:false событие.
    const rb = await inspector.entity(mvExe, { type: 'event', mapId: 3, eventId: 1 });
    eq(rb.ok, true);
    eq(rb.entity.supported, false);
    ok(rb.entity.warnings.some(w => /не читается/.test(w)), 'event map 3 warning');

    // Несуществующее событие.
    const rnf = await inspector.entity(mvExe, { type: 'event', mapId: 1, eventId: 99 });
    eq(rnf.ok, false);
    eq(rnf.status, 'not_found');
  }

  // ============================================================
  // 8. preview: активная страница, live, отсутствие исполнения
  // ============================================================
  {
    const r = await inspector.preview(mvExe, { mapId: 1, eventId: 1 });
    eq(r.ok, true, 'preview ok');
    eq(r.mode, 'preview');
    ok(/не исполняются/i.test(r.note), 'preview note');
    eq(r.map.id, 1);
    eq(r.map.name, 'Деревня (пер.)');
    eq(r.map.width, 20);
    eq(r.map.height, 15);
    eq(r.map.isCurrent, true);
    eq(r.pages.length, 3);
    eq(r.activePageIndex, 1, 'активная страница — последняя выполненная');
    eq(r.pages[1].isActive, true);
    eq(r.pages[0].isActive, false);
    eq(r.pages[2].isActive, false);
    eq(r.player.x, 3);
    eq(r.player.y, 4);
    eq(r.live.pageIndex, 1);
    eq(r.live.x, 5);
    eq(r.live.y, 4);
    eq(r.live.erased, false);
    eq(r.simulation.safeCommandsOnly, true);
    eq(r.simulation.runnable, true);
    eq(r.simulation.act, 'map.eventStart');
    const scr = r.pages[0].commands.find(c => c.code === 355);
    ok(scr && /скрипт — не исполняется/i.test(scr.text), 'preview 355 не исполняется');
    ok(r.pages[0].commands.every(c => typeof c.code === 'number' && typeof c.indent === 'number' && typeof c.text === 'string'), 'команды — сводка {code,indent,text}');

    // Не-текущая карта: activePageIndex null, live null, player null.
    const r2 = await inspector.preview(mvExe, { mapId: 2, eventId: 1 });
    eq(r2.ok, true);
    eq(r2.activePageIndex, null);
    eq(r2.live, null);
    eq(r2.player, null);
    eq(r2.map.isCurrent, false);
    eq(r2.pages[0].conditionsMet, null);
    eq(r2.pages[0].isActive, null);
    eq(r2.simulation.runnable, false);

    // Активная страница по чистому условию (без mapLive-подсказки):
    // функция activePageIndex выбирает последнюю подходящую.
    const previewLib = require('../server/gameinspector/preview');
    const pages = [
      { conditions: [] },
      { conditions: [{ met: true }, { met: true }] },
      { conditions: [{ met: true }, { met: false }] },
      { conditions: [{ met: true }] }
    ];
    eq(previewLib.activePageIndex(pages, null), 3, 'activePageIndex: последняя подходящая');
    eq(previewLib.activePageIndex([{ conditions: [] }, { conditions: [{ met: false }] }], null), 0, 'activePageIndex: откат к 0 как в движке');
    const st = previewLib.activePageState([{ conditions: [] }, { conditions: [{ met: null }] }], null);
    eq(st.index, null, 'activePageState: неизвестное условие → null');
    eq(st.uncertain, true);

    const bad = await inspector.preview(mvExe, { mapId: 0 });
    eq(bad.ok, false);
    eq(bad.status, 'invalid_input');
    const nf = await inspector.preview(mvExe, { mapId: 1, eventId: 77 });
    eq(nf.ok, false);
    eq(nf.status, 'not_found');
  }

  // ============================================================
  // 9. relations: граф связей по реальным данным
  // ============================================================
  {
    const r = await inspector.relations(mvExe, { type: 'event', mapId: 1, eventId: 1 });
    eq(r.ok, true, 'relations event ok');
    eq(r.root, 'event:1:1');
    const node = (key) => r.nodes.find(n => n.key === key);
    ok(node('event:1:1') && node('event:1:1').mapId === 1 && node('event:1:1').name === 'НПС', 'узел события');
    ok(node('map:1') && node('map:1').name === 'Деревня (пер.)', 'узел карты');
    ok(node('switch:2') && node('switch:2').name === 'Дверь', 'узел switch 2');
    ok(node('variable:1') && node('variable:1').name === 'Очки', 'узел variable 1');
    ok(node('item:1') && node('item:1').name === 'Зелье', 'узел item 1');
    ok(node('actor:1') && node('actor:1').name === 'Герой (пер.)', 'узел actor 1');
    ok(node('common_event:1'), 'узел common_event 1');
    const edge = (from, to, kind) => r.edges.find(e => e.from === from && e.to === to && e.kind === kind);
    ok(edge('event:1:1', 'switch:2', 'page_condition'), 'ребро page_condition switch 2');
    ok(edge('event:1:1', 'variable:1', 'page_condition'), 'ребро page_condition variable 1');
    ok(edge('event:1:1', 'item:1', 'page_condition'), 'ребро page_condition item 1');
    ok(edge('event:1:1', 'actor:1', 'page_condition'), 'ребро page_condition actor 1');
    ok(edge('event:1:1', 'map:1', 'on_map'), 'ребро on_map');
    ok(edge('event:1:1', 'switch:1', 'command'), 'ребро command switch 1 (121)');
    ok(edge('event:1:1', 'switch:2', 'command'), 'ребро command switch 2 (111)');
    ok(edge('event:1:1', 'item:1', 'grants_item'), 'ребро grants_item item 1 (126)');
    const ce = edge('event:1:1', 'common_event:1', 'command');
    ok(ce && /общего события/.test(ce.label), 'ребро common_event 117');
    ok(r.edges.every(e => e.certainty === 'exact'), 'все рёбра exact (реальные ссылки)');
    ok(!r.edges.some(e => e.to === 'switch:3'), 'switch 3 не используется в событии 1');

    // Навык → класс (учит) и состояние (adds_state).
    const rs = await inspector.relations(mvExe, { type: 'skill', id: 2 });
    eq(rs.ok, true);
    eq(rs.root, 'skill:2');
    ok(rs.nodes.some(n => n.key === 'class:1' && n.name === 'Воин'), 'skill→class узел');
    const teach = rs.edges.find(e => e.from === 'class:1' && e.to === 'skill:2' && e.kind === 'teaches');
    ok(teach && /5/.test(teach.label), 'class→skill teaches');
    const adds = rs.edges.find(e => e.from === 'skill:2' && e.to === 'state:1' && e.kind === 'adds_state');
    ok(adds, 'skill→state adds_state');

    // Состояние ← навык/предмет (эффект 21).
    const rst = await inspector.relations(mvExe, { type: 'state', id: 1 });
    eq(rst.ok, true);
    ok(rst.edges.some(e => e.from === 'skill:2' && e.to === 'state:1' && e.kind === 'adds_state'), 'state: skill adds_state');
    ok(rst.edges.some(e => e.from === 'item:2' && e.to === 'state:1' && e.kind === 'adds_state'), 'state: item adds_state');

    // Переключатель: использования из index() (страницы + команды).
    const rsw = await inspector.relations(mvExe, { type: 'switch', id: 2 });
    eq(rsw.ok, true);
    eq(rsw.root, 'switch:2');
    ok(rsw.nodes.some(n => n.key === 'event:1:1' && n.mapId === 1 && n.name === 'НПС'), 'switch→event узел');
    ok(rsw.edges.some(e => e.from === 'event:1:1' && e.to === 'switch:2' && e.kind === 'page_condition'), 'switch page_condition');
    ok(rsw.edges.some(e => e.from === 'event:1:1' && e.to === 'switch:2' && e.kind === 'command'), 'switch command');

    // Предмет 2: выдаётся событием-сундуком и накладывает состояние.
    const rit = await inspector.relations(mvExe, { type: 'item', id: 2 });
    eq(rit.ok, true);
    ok(rit.edges.some(e => e.from === 'event:1:2' && e.to === 'item:2' && e.kind === 'grants_item'), 'item 2 grants_item от сундука');
    ok(rit.edges.some(e => e.from === 'item:2' && e.to === 'state:1' && e.kind === 'adds_state'), 'item 2 adds_state');

    // Актёр: знает навык 1, изучает навык 2 (learn_requires).
    const rac = await inspector.relations(mvExe, { type: 'actor', id: 1 });
    eq(rac.ok, true);
    ok(rac.edges.some(e => e.from === 'actor:1' && e.to === 'skill:1' && e.kind === 'uses_skill'), 'actor uses_skill');
    ok(rac.edges.some(e => e.from === 'actor:1' && e.to === 'skill:2' && e.kind === 'learn_requires'), 'actor learn_requires');

    // Переменная: страница + команда.
    const rv = await inspector.relations(mvExe, { type: 'variable', id: 1 });
    eq(rv.ok, true);
    ok(rv.edges.some(e => e.from === 'event:1:1' && e.to === 'variable:1' && e.kind === 'page_condition'), 'variable page_condition');
    ok(rv.edges.some(e => e.from === 'event:1:1' && e.to === 'variable:1' && e.kind === 'command'), 'variable command');

    const rbad = await inspector.relations(mvExe, { type: 'nope', id: 1 });
    eq(rbad.ok, false);
    eq(rbad.status, 'invalid_input');
  }

  // ============================================================
  // 10. check / activatePlan (без изменений)
  // ============================================================
  {
    const c = await inspector.check(mvExe, { target: { type: 'event', mapId: 1, eventId: 1 } });
    eq(c.ok, true, 'check event');
    eq(c.conditions.length, 6);
    eq(c.metAll, false);

    const c2 = await inspector.check(mvExe, { target: { type: 'event', mapId: 1, eventId: 1 }, conditions: ['p1.c2'] });
    eq(c2.ok, true);
    eq(c2.conditions.length, 1);
    eq(c2.conditions[0].id, 'p1.c2');
    eq(c2.conditions[0].met, true);
    eq(c2.metAll, true);

    const ca = await inspector.check(mvExe, { target: { type: 'actor', id: 1 } });
    eq(ca.ok, true);
    eq(ca.conditions.length, 2);
    eq(ca.conditions[0].met, true);
    eq(ca.conditions[1].met, false);
    eq(ca.metAll, false);

    const cbad = await inspector.check(mvExe, { target: { type: 'nope', id: 1 } });
    eq(cbad.ok, false);
    eq(cbad.status, 'invalid_input');

    // activatePlan НИЧЕГО не меняет: ни снимка, ни applyActs, ни истории.
    resetSnapState();
    const beforeSnap = JSON.stringify(snap);
    const savesBefore = saves.length;
    const appliesBefore = calls.apply;
    const histBefore = histories.length;
    const plan = await inspector.activatePlan(mvExe, {
      target: { type: 'event', mapId: 1, eventId: 1 },
      conditionIds: ['p2.c2', 'p0.c1']
    });
    eq(plan.ok, true, 'activatePlan ok');
    eq(plan.dryRun, true);
    eq(plan.plan.length, 2);
    const pp0 = plan.plan.find(p => p.conditionId === 'p2.c2');
    eq(pp0.act, 'item.set');
    eq(pp0.args.kind, 'item');
    eq(pp0.args.id, 1);
    eq(pp0.args.n, 1);
    eq(pp0.from, 0);
    eq(pp0.to, 1);
    ok(typeof pp0.label === 'string' && pp0.label.length > 0, 'plan label');
    const pp1 = plan.plan.find(p => p.conditionId === 'p0.c1');
    eq(pp1.act, 'switch.set');
    eq(pp1.args.id, 2);
    eq(pp1.from, true);
    eq(pp1.to, true);
    eq(JSON.stringify(snap), beforeSnap, 'activatePlan не меняет снимок');
    eq(saves.length, savesBefore, 'activatePlan не сохраняет снимок');
    eq(calls.apply, appliesBefore, 'activatePlan не применяет действия');
    eq(histories.length, histBefore, 'activatePlan не пишет историю');

    // Неактивируемое (скриптовое) условие → skipped с причиной.
    const plan2 = await inspector.activatePlan(mvExe, {
      target: { type: 'event', mapId: 1, eventId: 2 },
      conditionIds: ['p0.c1', 'nope']
    });
    eq(plan2.ok, true);
    eq(plan2.plan.length, 0);
    eq(plan2.skipped.length, 2);
    eq(plan2.skipped.find(s => s.conditionId === 'p0.c1').reason, 'require_game_event');
    eq(plan2.skipped.find(s => s.conditionId === 'nope').reason, 'not_found');

    const emptyIds = await inspector.activatePlan(mvExe, {
      target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: []
    });
    eq(emptyIds.ok, false);
    eq(emptyIds.status, 'invalid_input');
  }

  // ============================================================
  // 11. activate: снимок ДО применения, перепроверка, partial
  // ============================================================
  {
    resetSnapState();
    const histBefore = histories.length;
    const saveIdxBefore = saves.length;
    log = [];
    // 0.93 (SEC-03): activate требует одноразовый planId (как UI/dryRun).
    const plan0 = await inspector.activatePlan(mvExe, { target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p2.c2'] });
    eq(plan0.ok, true, 'activatePlan перед activate');
    const r = await inspector.activate(mvExe, {
      target: { type: 'event', mapId: 1, eventId: 1 },
      conditionIds: ['p2.c2'],
      snapshot: true,
      planId: plan0.planId
    });
    eq(r.ok, true, 'activate item ok');
    eq(r.dryRun, false);
    eq(r.applied, 1);
    eq(r.failed, 0);
    eq(r.partial, undefined, 'успешная активация без partial');
    eq(r.results.length, 1);
    eq(r.results[0].act, 'item.set');
    eq(r.results[0].ok, true);
    eq(r.recheck.metAll, true, 'перепроверка: условие стало met');
    eq(r.recheck.conditions.length, 1);
    eq(r.recheck.conditions[0].id, 'p2.c2');
    eq(r.recheck.conditions[0].met, true);
    eq(r.recheck.conditions[0].current, 1);
    eq(r.skipped.length, 0);
    ok(r.snapshot && /^sn-/.test(r.snapshot.id), 'снимок возвращён');
    ok(/^Инспектор: /.test(r.snapshot.name), 'имя снимка «Инспектор: …»');
    eq(saves.length, saveIdxBefore + 1, 'снимок сохранён один раз');
    const saved = saves[saves.length - 1];
    eq(saved.state.items.find(x => x.id === 1).count, 0, 'снимок ДО применения (count 0)');
    eq(log[0].type, 'save', 'сначала снимок');
    eq(log[log.length - 1].type, 'apply', 'потом применение');
    eq(snap.items.find(x => x.id === 1).count, 1, 'фейковый applyActs изменил снимок');
    // История: действие + итоговая запись.
    ok(histories.length >= histBefore + 2, 'история пополнена');
    const ha = histories[histories.length - 2];
    eq(ha.act, 'item.set');
    eq(ha.args.id, 1);
    eq(ha.ok, true);
    eq(ha.status, 'ok');
    const hs = histories[histories.length - 1];
    eq(hs.act, 'inspector.activate');
    eq(hs.ok, true);
    eq(hs.args.applied, 1);
    eq(hs.args.failed, 0);
    eq(hs.args.snapshotId, r.snapshot.id);

    // snapshot:false — снимок не создаётся.
    resetSnapState();
    const savesBefore = saves.length;
    const plan2 = await inspector.activatePlan(mvExe, { target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p0.c1'] });
    const r2 = await inspector.activate(mvExe, {
      target: { type: 'event', mapId: 1, eventId: 1 },
      conditionIds: ['p0.c1'],
      snapshot: false,
      planId: plan2.planId
    });
    eq(r2.ok, true, 'activate switch ok без снимка');
    eq(saves.length, savesBefore, 'snapshot:false — без снимка');
    eq(r2.snapshot, null);

    // Активация уровня персонажа (actor.set) и перепроверка по снимку.
    resetSnapState();
    const planA = await inspector.activatePlan(mvExe, { target: { type: 'actor', id: 1 }, conditionIds: ['c2'] });
    const ra = await inspector.activate(mvExe, {
      target: { type: 'actor', id: 1 },
      conditionIds: ['c2'],
      snapshot: true,
      planId: planA.planId
    });
    eq(ra.ok, true, 'activate actor level ok');
    eq(ra.results[0].act, 'actor.set');
    eq(ra.recheck.metAll, true);
    eq(snap.actors.find(a => a.id === 1).level, 5, 'уровень изменён фейковым applyActs');
    ok(ra.plan[0].args.field === 'level' && ra.plan[0].args.v === 5, 'actor.set args field/v');

    // partial: applyActs «упрямый» (ok, но снимок не изменился) → ok:false, partial:true.
    resetSnapState();
    snap.variables.find(x => x.id === 1).v = 0;
    stubborn = true;
    const planP = await inspector.activatePlan(mvExe, { target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c2'] });
    const rp = await inspector.activate(mvExe, {
      target: { type: 'event', mapId: 1, eventId: 1 },
      conditionIds: ['p1.c2'],
      snapshot: false,
      planId: planP.planId
    });
    stubborn = false;
    eq(rp.ok, false, 'partial: ok false');
    eq(rp.partial, true, 'partial: true');
    eq(rp.applied, 1);
    eq(rp.failed, 0);
    eq(rp.recheck.metAll, false, 'условие не стало met');
    eq(rp.recheck.conditions[0].current, 0);
    ok(histories[histories.length - 1].act === 'inspector.activate' && histories[histories.length - 1].ok === false, 'история partial');

    // Нет условий для активации (скриптовое условие) → ok:false, ничего не применено.
    resetSnapState();
    const appliesBefore = calls.apply;
    const savesBefore2 = saves.length;
    const rn = await inspector.activate(mvExe, {
      target: { type: 'event', mapId: 1, eventId: 2 },
      conditionIds: ['p0.c1']
    });
    eq(rn.ok, false);
    ok(/нет условий для активации/.test(rn.error), 'activate: нет условий');
    eq(rn.plan.length, 0);
    eq(rn.skipped[0].reason, 'require_game_event');
    eq(calls.apply, appliesBefore, 'activate без плана не применяет');
    eq(saves.length, savesBefore2, 'activate без плана не сохраняет снимок');

    const rbad = await inspector.activate(mvExe, { target: { type: 'actor', id: 1 }, conditionIds: [] });
    eq(rbad.ok, false);
    eq(rbad.status, 'invalid_input');
  }

  // ============================================================
  // 12. runEvent: только текущая карта
  // ============================================================
  {
    resetSnapState();
    const appliesBefore = calls.apply;
    const bad = await inspector.runEvent(mvExe, { mapId: 2, eventId: 1 });
    eq(bad.ok, false);
    eq(bad.status, 'invalid_input');
    ok(/не на текущей карте/.test(bad.error), 'runEvent не-текущая карта');
    eq(calls.apply, appliesBefore, 'runEvent не-текущая карта ничего не применяет');

    const savesBefore = saves.length;
    const histBefore = histories.length;
    const r = await inspector.runEvent(mvExe, { mapId: 1, eventId: 2 });
    eq(r.ok, true, 'runEvent текущая карта ok');
    eq(r.dryRun, false);
    eq(r.result.act, 'map.eventStart');
    eq(r.result.ok, true);
    eq(r.result.result.started, 2);
    eq(r.recheck.pageIndex, 0);
    eq(r.recheck.x, 8);
    eq(r.recheck.y, 6);
    eq(r.recheck.erased, false);
    ok(r.snapshot && /^sn-/.test(r.snapshot.id), 'runEvent снимок');
    ok(/запуск события #2/.test(saves[saves.length - 1].name), 'имя снимка runEvent');
    eq(saves.length, savesBefore + 1);
    ok(histories.length >= histBefore + 2, 'история runEvent');
    eq(histories[histories.length - 2].act, 'map.eventStart');
    eq(histories[histories.length - 2].args.id, 2);
    eq(histories[histories.length - 1].act, 'inspector.runEvent');
    eq(histories[histories.length - 1].ok, true);

    const badIds = await inspector.runEvent(mvExe, { mapId: 0, eventId: 1 });
    eq(badIds.ok, false);
    eq(badIds.status, 'invalid_input');
    const nf = await inspector.runEvent(mvExe, { mapId: 1, eventId: 99 });
    eq(nf.ok, false);
    eq(nf.status, 'not_found');

    const rNoSnap = await inspector.runEvent(mvExe, { mapId: 1, eventId: 2, snapshot: false });
    eq(rNoSnap.ok, true);
    eq(rNoSnap.snapshot, null);
  }

  // ============================================================
  // 13. savePreset: actCode, mz→mv, дедупликация, skipped
  // ============================================================
  {
    resetSnapState();
    presets = [];
    const r = await inspector.savePreset(mzExe, {
      name: 'План событий',
      desc: 'Открыть доступ',
      target: { type: 'event', mapId: 1, eventId: 1 },
      conditionIds: ['p0.c1', 'p1.c1', 'p1.c2'],
      gameBind: false
    });
    eq(r.ok, true, 'savePreset ok');
    eq(presets.length, 1);
    const rec = presets[0];
    eq(rec.name, 'План событий');
    eq(rec.desc, 'Открыть доступ');
    eq(rec.engine, 'mv', 'mz→mv канонический движок пресета');
    eq(rec.category, 'Инспектор');
    eq(rec.gameExe, '', 'gameBind false → пустой gameExe');
    eq(rec.commands.length, 2, 'дубликат switch.set (p0.c1/p1.c1) дедуплицирован');
    ok(rec.commands.indexOf('MV_SWITCH(2,true)') >= 0, 'команда switch.set из actCode');
    ok(rec.commands.indexOf('MV_VAR(1,3)') >= 0, 'команда var.set из actCode');
    eq(r.preset.id, 'up-test-1');
    eq(r.skipped.length, 0);

    const rb = await inspector.savePreset(mzExe, {
      name: 'С привязкой',
      desc: '',
      target: { type: 'event', mapId: 1, eventId: 1 },
      conditionIds: ['p1.c2'],
      gameBind: true
    });
    eq(rb.ok, true);
    eq(presets[1].gameExe, mzExe, 'gameBind true → gameExe');

    // Пустой план (только неактивируемое условие) → ok:false + skipped.
    const rn = await inspector.savePreset(mvExe, {
      name: 'Пусто',
      target: { type: 'event', mapId: 1, eventId: 2 },
      conditionIds: ['p0.c1']
    });
    eq(rn.ok, false);
    ok(/нет команд|нет условий/.test(rn.error), 'savePreset пусто → ошибка');
    ok(Array.isArray(rn.skipped) && rn.skipped.some(s => s.reason === 'require_game_event'), 'savePreset skipped');

    const rbad = await inspector.savePreset(mvExe, {
      name: '  ', target: { type: 'actor', id: 1 }, conditionIds: ['c1']
    });
    eq(rbad.ok, false);
    eq(rbad.status, 'invalid_input');
  }

  // ============================================================
  // 14. Валидация плохих ID / целей
  // ============================================================
  {
    for (const badId of [0, -1, 'abc', 1.5, null, true]) {
      const r = await inspector.entity(mvExe, { type: 'actor', id: badId });
      eq(r.ok, false, 'entity плохой id: ' + String(badId));
      eq(r.status, 'invalid_input');
    }
    const rEv = await inspector.entity(mvExe, { type: 'event', mapId: 1 });
    eq(rEv.ok, false);
    eq(rEv.status, 'invalid_input');
    const rMp = await inspector.entity(mvExe, { type: 'map' });
    eq(rMp.ok, false);
    eq(rMp.status, 'invalid_input');
    const rT = await inspector.entity(mvExe, { type: 'nope', id: 1 });
    eq(rT.ok, false);
    eq(rT.status, 'invalid_input');
    const rRel = await inspector.relations(mvExe, { type: 'event', mapId: 1 });
    eq(rRel.ok, false);
    eq(rRel.status, 'invalid_input');
    const rCh = await inspector.check(mvExe, { target: { type: 'actor', id: 0 } });
    eq(rCh.ok, false);
    eq(rCh.status, 'invalid_input');
    const rPl = await inspector.activatePlan(mvExe, { target: { type: 'actor', id: -5 }, conditionIds: ['c1'] });
    eq(rPl.ok, false);
    eq(rPl.status, 'invalid_input');
  }

  // ============================================================
  // 15. Ren'Py адаптер: только переменные store
  // ============================================================
  {
    const c = await inspector.caps(renpyExe);
    eq(c.ok, true);
    eq(c.engine, 'renpy');
    eq(c.adapter, 'renpy');
    eq(c.capabilities.canInspect, true);
    eq(c.capabilities.canPreview, false);
    eq(c.capabilities.canSimulate, false);
    eq(c.capabilities.canActivateCondition, false);
    eq(c.capabilities.canRestore, false);
    eq(c.capabilities.supportedConditionTypes.length, 0);
    ok(c.capabilities.notes.some(n => /переменн/i.test(n)), 'renpy notes про переменные');

    const l = await inspector.list(renpyExe, 'variable', {});
    eq(l.ok, true, 'renpy list variable');
    eq(l.type, 'variable');
    eq(l.total, 3);
    const money = l.items.find(it => it.id === 'money');
    ok(money && money.name === 'money' && money.subtitle === '= 100', 'renpy переменная money');
    ok(l.items.some(it => it.id === 'flag' && it.subtitle === '= True'), 'renpy flag');

    const la = await inspector.list(renpyExe, 'actor', {});
    eq(la.ok, false);
    eq(la.status, 'unsupported');

    const e = await inspector.entity(renpyExe, { type: 'variable', id: 'money' });
    eq(e.ok, true, 'renpy entity variable');
    eq(e.entity.id, 'money');
    eq(e.entity.currentState.value, '100');
    eq(e.entity.parameters.find(p => p.key === 'value').value, '100');
    eq(e.entity.conditions.length, 0);
    ok(e.entity.warnings.length > 0 && /простые переменные/.test(e.entity.warnings[0]), 'renpy entity warning');

    const eb = await inspector.entity(renpyExe, { type: 'variable', id: '__proto__' });
    eq(eb.ok, false);
    eq(eb.status, 'invalid_input');
    const ea = await inspector.entity(renpyExe, { type: 'actor', id: 1 });
    eq(ea.ok, false);
    eq(ea.status, 'unsupported');

    const pv = await inspector.preview(renpyExe, { mapId: 1 });
    eq(pv.ok, false);
    eq(pv.status, 'unsupported');

    const rel = await inspector.relations(renpyExe, { type: 'variable', id: 'money' });
    eq(rel.ok, true, 'renpy relations variable');
    eq(rel.nodes[0].type, 'variable');
  }

  // ============================================================
  // 16. NW.js адаптер: всё false
  // ============================================================
  {
    const c = await inspector.caps(nwExe);
    eq(c.ok, true);
    eq(c.engine, 'nw');
    eq(c.adapter, 'nw');
    for (const k of ['canInspect', 'canPreview', 'canSimulate', 'canActivateCondition', 'canEdit', 'canRestore']) {
      eq(c.capabilities[k], false, 'nw ' + k);
    }
    eq(c.capabilities.supportedConditionTypes.length, 0);
    ok(c.capabilities.notes.some(n => /не поддерживается/i.test(n)), 'nw notes');
    const l = await inspector.list(nwExe, 'actor', {});
    eq(l.ok, false);
    eq(l.status, 'unsupported');
    const e = await inspector.entity(nwExe, { type: 'actor', id: 1 });
    eq(e.ok, false);
    eq(e.status, 'unsupported');
    const pv = await inspector.preview(nwExe, { mapId: 1 });
    eq(pv.ok, false);
    eq(pv.status, 'unsupported');
  }

  // ============================================================
  // 17. RGSS адаптер (фейковый inspectCode/evalCode)
  // ============================================================
  {
    const c = await inspector.caps(rgssExe);
    eq(c.ok, true);
    eq(c.engine, 'rgss');
    eq(c.adapter, 'rgss');
    eq(c.capabilities.canInspect, true);
    eq(c.capabilities.canPreview, true);
    eq(c.capabilities.canSimulate, true);
    eq(c.capabilities.canActivateCondition, true);
    eq(c.capabilities.canEdit, true);
    eq(c.capabilities.canRestore, true);
    for (const t of ['switch', 'variable', 'self_switch', 'item', 'gold', 'actor', 'skill', 'state', 'level']) {
      ok(c.capabilities.supportedConditionTypes.indexOf(t) >= 0, 'rgss caps: ' + t);
    }
    ok(c.capabilities.notes.some(n => /XP\/VX/.test(n)), 'rgss notes про XP/VX/VX Ace');

    // list из каталога
    const ls = await inspector.list(rgssExe, 'skill', {});
    eq(ls.ok, true);
    eq(ls.total, 2);
    eq(ls.items[0].name, 'Удар');
    const lm = await inspector.list(rgssExe, 'map', {});
    eq(lm.ok, true);
    eq(lm.total, 2);
    eq(lm.items[0].subtitle, 'текущая карта');

    // entity актёра RGSS
    const ra = await inspector.entity(rgssExe, { type: 'actor', id: 1 });
    eq(ra.ok, true, 'rgss actor entity ok');
    const a = ra.entity;
    eq(a.type, 'actor');
    eq(a.engine, 'rgss');
    eq(a.name, 'Воин');
    eq(a.parameters.find(p => p.key === 'level').value, 7);
    eq(a.parameters.find(p => p.key === 'nextExp').value, 900);
    const rp0 = a.parameters.find(p => p.key === 'param0');
    eq(rp0.value, 100, 'rgss param value');
    eq(rp0.base, 90, 'rgss param base');
    eq(rp0.plus, 10, 'rgss param plus');
    eq(rp0.buffRate, 1, 'rgss param buffRate');
    eq(a.children.skills.length, 1);
    eq(a.children.skills[0].id, 1);
    eq(a.children.states[0].turns, 2);
    eq(a.children.equips.length, 2);
    eq(a.children.equips[0].slot, 0);
    eq(a.children.equips[0].kind, 'weapon');
    eq(a.children.equips[0].equipId, 1);
    eq(a.children.equips[0].name, 'Меч');
    eq(a.children.equips[1].equipId, 0);
    eq(a.conditions.length, 2);
    eq(a.conditions[0].required.min, 1);
    eq(a.conditions[0].met, true);
    eq(a.conditions[1].required.min, 10);
    eq(a.conditions[1].met, false);
    eq(a.currentState.level, 7);
    eq(a.currentState.classId, 1);
    ok(calls.inspect.some(x => x[0] === 'rgss' && x[1] === 'actor' && x[2].id === 1), 'rgss inspectCode(actor) вызван');

    // entity события RGSS (текущая карта): страницы, условия, команды, live.
    const re = await inspector.entity(rgssExe, { type: 'event', mapId: 1, eventId: 2 });
    eq(re.ok, true, 'rgss event entity ok');
    const ev = re.entity;
    eq(ev.type, 'event');
    eq(ev.engine, 'rgss');
    eq(ev.name, 'Статуя');
    eq(ev.parameters.find(p => p.key === 'isCurrentMap').value, true);
    eq(ev.parameters.find(p => p.key === 'activePageIndex').value, 0);
    eq(ev.children.pages.length, 2);
    const pg0 = ev.children.pages[0];
    eq(pg0.conditions.length, 1);
    eq(pg0.conditions[0].type, 'switch');
    eq(pg0.conditions[0].idRef, 2);
    eq(pg0.conditions[0].current, true);
    eq(pg0.conditions[0].met, true);
    eq(pg0.conditionsMet, true);
    eq(pg0.isActive, true);
    eq(pg0.image.characterName, 'Statue');
    eq(pg0.triggerName, 'действие');
    ok(pg0.commands.some(c => c.code === 401 && /Статуя/.test(c.text)), 'rgss команда 401');
    const pg1 = ev.children.pages[1];
    eq(pg1.conditions[0].type, 'variable');
    eq(pg1.conditions[0].idRef, 1);
    eq(pg1.conditions[0].current, 0);
    eq(pg1.conditions[0].required.min, 5);
    eq(pg1.conditions[0].met, false);
    eq(pg1.conditionsMet, false);
    eq(pg1.isActive, false);
    eq(ev.currentState.pageIndex, 0);
    eq(ev.currentState.x, 4);
    eq(ev.currentState.y, 5);
    eq(ev.currentState.erased, false);
    ok(calls.inspect.some(x => x[0] === 'rgss' && x[1] === 'map' && x[2].mapId === 1), 'rgss inspectCode(map) вызван');
    ok(calls.inspect.some(x => x[0] === 'rgss' && x[1] === 'mapLive'), 'rgss inspectCode(mapLive) вызван');

    // preview RGSS
    const pv = await inspector.preview(rgssExe, { mapId: 1, eventId: 2 });
    eq(pv.ok, true, 'rgss preview ok');
    eq(pv.mode, 'preview');
    eq(pv.activePageIndex, 0);
    eq(pv.pages.length, 2);
    eq(pv.live.pageIndex, 0);
    eq(pv.live.x, 4);
    eq(pv.live.y, 5);
    eq(pv.map.isCurrent, true);
    eq(pv.simulation.runnable, true);

    // Карта 2 (не текущая): статически через inspectCode(map), activePage null.
    const rm2 = await inspector.entity(rgssExe, { type: 'map', id: 2 });
    eq(rm2.ok, true, 'rgss map 2 ok');
    eq(rm2.entity.parameters.find(p => p.key === 'isCurrent').value, false);
    eq(rm2.entity.children.events.length, 1);
    eq(rm2.entity.children.events[0].activePage, null);

    // Событие несуществующее / карта недоступна.
    const rnf = await inspector.entity(rgssExe, { type: 'event', mapId: 1, eventId: 77 });
    eq(rnf.ok, false);

    // check/activatePlan по событию RGSS (условия считаются по живому снимку).
    const ck = await inspector.check(rgssExe, { target: { type: 'event', mapId: 1, eventId: 2 } });
    eq(ck.ok, true, 'rgss check event');
    eq(ck.conditions.length, 2);
    eq(ck.metAll, false);
    const pl = await inspector.activatePlan(rgssExe, {
      target: { type: 'event', mapId: 1, eventId: 2 }, conditionIds: ['p1.c1']
    });
    eq(pl.ok, true);
    eq(pl.plan.length, 1);
    eq(pl.plan[0].act, 'var.set');
    eq(pl.plan[0].args.id, 1);
    eq(pl.plan[0].args.v, 5);

    // relations RGSS: событие → switch/переменная.
    const rl = await inspector.relations(rgssExe, { type: 'event', mapId: 1, eventId: 2 });
    eq(rl.ok, true, 'rgss relations event');
    ok(rl.edges.some(e => e.from === 'event:1:2' && e.to === 'switch:2' && e.kind === 'page_condition'), 'rgss page_condition switch');
    ok(rl.edges.some(e => e.from === 'event:1:2' && e.to === 'variable:1' && e.kind === 'page_condition'), 'rgss page_condition variable');
  }

  // ------------------------------------------------------------
  console.log('gameinspector-087.test.js: ok (' + checks + ' проверок)');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
