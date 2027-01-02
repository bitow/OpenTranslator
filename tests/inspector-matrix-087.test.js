'use strict';
// ============================================================
// 0.87 — независимая матрица возможностей инспектора (§17.1–17.4).
//
// Реальный сервер createApp на эфемерном порту, временные каталоги,
// фейковый MV-хук (poll → result, как настоящий hooks/mv/ot_hook.js:
// snapshot/inspectCode отвечают фикстурами, штатные act-коды меняют
// фейковое состояние игры).
//
// Фикстуры статических данных MV:
//   System.json, Actors.json (3 персонажа), Classes.json (learnings),
//   Skills.json (3 навыка: эффекты, MP/TP-стоимость), States.json
//   (2 состояния, traits), Items.json, Weapons.json, Armors.json,
//   CommonEvents.json, Tilesets.json, MapInfos.json, Map001.json
//   (многостраничное событие с условиями switch/variable/self_switch/
//   item/actor, команда 355/655, ветвление 111-скрипт; сундук; скриптовое
//   событие), Map002.json (не текущая карта, self_switch на ней).
//
// Разделы:
//   §17.1 персонаж: list → entity (base/plus/buff/final, навыки, состояния,
//          экипировка) → skill.learn → перечитать → skill.forget;
//          state.add → state.remove; equip.set → перечитать;
//          actor.set level/hp → перечитать; валидация действий.
//   §17.2 карта: entity map (размер/события/игрок) → entity event (страницы,
//          активная, графика, координаты) → preview (переключение страниц,
//          пометка «не изменяет игру», 355 не исполняется) → run-event
//          (только текущая карта, confirm) → activate (план → confirm →
//          recheck, частичная ошибка → ok:false).
//   §17.3 условия: switch, variable (≥/≤/=), self_switch, item, actor;
//          несколько условий (AND); скрипт → activatable:false
//          require_game_event; self_switch не на текущей карте →
//          not_current_map; несработавшая активация → ok:false.
//   §17.4 связи: персонаж→навык, навык→условия изучения, событие→
//          переключатель/переменная, карта→событие, условие→чит (план).
//
// Только stdlib Node; без сети и без реальных игр.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const condLib = require('../server/gameinspector/conditions');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-inspmat087-'));

// ------------------------------------------------------------
// Фикстуры статических данных MV.
// ------------------------------------------------------------
const gameDir = path.join(tmp, 'GameMV');
const dataDir = path.join(gameDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(path.join(gameDir, 'www', 'js'), { recursive: true });
fs.writeFileSync(path.join(gameDir, 'www', 'js', 'rpg_objects.js'), '// mv marker');
  try { fs.writeFileSync(path.join(gameDir, 'www', 'index.html'), '<html><body></body></html>'); } catch (e) {}
const exe = path.join(gameDir, 'Game.exe');
fs.writeFileSync(exe, 'x');
const wj = (name, obj) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(obj));

wj('System.json', {
  terms: { params: ['Макс. HP', 'Макс. MP', 'Атака', 'Защита', 'Мат. атака', 'Мат. защита', 'Ловкость', 'Удача'] },
  switches: ['', 'Сюжет', 'Дверь', 'Секрет', 'Квест'],
  variables: ['', 'Очки', 'Глава', 'Счётчик'],
  equipTypes: ['', 'Оружие', 'Щит', 'Голова'],
  skillTypes: ['', 'Магия', 'Бой'],
  elements: ['', 'Огонь']
});
wj('Tilesets.json', [null, { id: 1, name: 'Поля' }]);
wj('Actors.json', [null,
  {
    id: 1, name: 'Герой', nickname: '', profile: 'Описание героя',
    characterName: 'Hero', characterIndex: 0, faceName: 'Face', faceIndex: 1, battlerName: 'Hero',
    classId: 1, iconIndex: 0, traits: []
  },
  {
    id: 2, name: 'Маг', nickname: '', profile: '',
    characterName: 'Mage', characterIndex: 1, faceName: '', faceIndex: 0, battlerName: '',
    classId: 2, iconIndex: 0, traits: []
  },
  {
    id: 3, name: 'Вор', nickname: '', profile: '',
    characterName: 'Rogue', characterIndex: 2, faceName: '', faceIndex: 0, battlerName: '',
    classId: 1, iconIndex: 0, traits: []
  }
]);
wj('Classes.json', [null,
  {
    id: 1, name: 'Воин', expParams: [30, 20, 30, 30],
    learnings: [
      { level: 1, skillId: 1, note: '' },
      { level: 5, skillId: 2, note: 'огонь' },
      { level: 10, skillId: 3, note: '' }
    ],
    traits: [{ code: 43, dataId: 3, value: 0 }]
  },
  {
    id: 2, name: 'Маг', expParams: [30, 20, 30, 30],
    learnings: [{ level: 1, skillId: 2, note: '' }, { level: 3, skillId: 3, note: '' }],
    traits: []
  }
]);
wj('Skills.json', [null,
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
    effects: [
      { code: 21, dataId: 1, value1: 1, value2: 0 },
      { code: 22, dataId: 2, value1: 1, value2: 0 }
    ],
    traits: []
  },
  {
    id: 3, name: 'Лечение', description: '', iconIndex: 72,
    mpCost: 8, tpCost: 0, stypeId: 1, scope: 7, occasion: 1, hitType: 0,
    successRate: 100, repeats: 1, speed: 0, tpGain: 0,
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [{ code: 22, dataId: 1, value1: 1, value2: 0 }], traits: []
  }
]);
wj('States.json', [null,
  {
    id: 1, name: 'Отравление', description: 'Яд', iconIndex: 2,
    restriction: 0, priority: 50, minTurns: 1, maxTurns: 5, autoRemovalTiming: 2,
    removeAtBattleEnd: false, removeByDamage: false, removeByWalking: true,
    chanceByDamage: 0, stepsToRemove: 10, motion: 1,
    traits: [{ code: 13, dataId: 1, value: 0.5 }, { code: 31, dataId: 1, value: 0.5 }]
  },
  {
    id: 2, name: 'Защита', description: '', iconIndex: 3,
    restriction: 0, priority: 0, minTurns: 1, maxTurns: 3, autoRemovalTiming: 0,
    removeAtBattleEnd: true, removeByDamage: false, removeByWalking: false,
    chanceByDamage: 0, stepsToRemove: 0, motion: 0,
    traits: [{ code: 14, dataId: 1, value: 0 }]
  }
]);
wj('Items.json', [null,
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
  },
  {
    id: 3, name: 'Антидот', description: '', iconIndex: 178, price: 30, consumable: true,
    scope: 7, occasion: 1, hitType: 0, successRate: 100, repeats: 1, speed: 0, tpGain: 0, animationId: 0,
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [{ code: 22, dataId: 1, value1: 1, value2: 0 }], traits: []
  }
]);
wj('Weapons.json', [null,
  {
    id: 1, name: 'Меч', description: '', iconIndex: 90, price: 300, wtypeId: 1, etypeId: 1,
    params: [100, 0, 10, 0, 0, 0, 0, 0],
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: []
  },
  {
    id: 2, name: 'Топор', description: '', iconIndex: 91, price: 500, wtypeId: 1, etypeId: 1,
    params: [120, 0, 8, 0, 0, 0, 0, 0],
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: []
  }
]);
wj('Armors.json', [null,
  {
    id: 1, name: 'Щит', description: '', iconIndex: 85, price: 200, etypeId: 2,
    params: [0, 0, 0, 10, 0, 0, 0, 0],
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: []
  },
  {
    id: 2, name: 'Броня', description: '', iconIndex: 86, price: 400, etypeId: 3,
    params: [0, 0, 0, 15, 0, 0, 0, 0],
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [], traits: []
  }
]);
wj('CommonEvents.json', [null,
  {
    id: 1, name: 'Приветствие', trigger: 0, switchId: 0,
    list: [
      { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
      { code: 401, indent: 0, parameters: ['Привет'] },
      { code: 0, indent: 0, parameters: [] }
    ]
  },
  {
    id: 2, name: 'Автозапуск', trigger: 1, switchId: 1,
    list: [{ code: 121, indent: 0, parameters: [1, 1, 0] }, { code: 0, indent: 0, parameters: [] }]
  }
]);
wj('MapInfos.json', [null,
  { id: 1, name: 'Деревня', parentId: 0, order: 1 },
  { id: 2, name: 'Пещера', parentId: 0, order: 2 },
  { id: 3, name: 'Лес', parentId: 0, order: 3 }
]);

const condBase = (over) => Object.assign({
  switch1Valid: false, switch1Id: 1, switch2Valid: false, switch2Id: 1,
  variableValid: false, variableId: 1, variableValue: 0,
  selfSwitchValid: false, selfSwitchCh: 'A',
  itemValid: false, itemId: 1, actorValid: false, actorId: 1
}, over || {});

wj('Map001.json', {
  width: 20, height: 15, tilesetId: 1,
  events: [null,
    {
      id: 1, name: 'НПС', x: 5, y: 4,
      pages: [
        {
          conditions: condBase(),
          trigger: 0, moveType: 0, priorityType: 1,
          directionFix: true, stepAnime: false, walkAnime: true, through: false,
          image: { characterName: 'People1', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
          list: [
            { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
            { code: 401, indent: 0, parameters: ['Привет, путник!'] },
            { code: 355, indent: 0, parameters: ['$gameVariables.setValue(2, 99);'] },
            { code: 655, indent: 0, parameters: ['$gameVariables.setValue(3, 123);'] },
            { code: 111, indent: 0, parameters: [12, 0, 0, 0, 0] },
            { code: 121, indent: 0, parameters: [1, 1, 0] },
            { code: 122, indent: 0, parameters: [1, 1, 0, 0, 5] },
            { code: 126, indent: 0, parameters: [1, 0, 0, 2] },
            { code: 117, indent: 0, parameters: [1] },
            { code: 999, indent: 0, parameters: [] },
            { code: 0, indent: 0, parameters: [] }
          ]
        },
        {
          conditions: condBase({ switch1Valid: true, switch1Id: 2, variableValid: true, variableId: 1, variableValue: 3 }),
          trigger: 1, moveType: 2, priorityType: 1,
          directionFix: false, stepAnime: true, walkAnime: true, through: false,
          image: { characterName: 'People1', characterIndex: 1, direction: 4, pattern: 1, tileId: 0 },
          list: [
            { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
            { code: 401, indent: 0, parameters: ['Секрет открыт'] },
            { code: 123, indent: 0, parameters: ['B', 0] },
            { code: 0, indent: 0, parameters: [] }
          ]
        },
        {
          conditions: condBase({
            selfSwitchValid: true, selfSwitchCh: 'B',
            itemValid: true, itemId: 1, actorValid: true, actorId: 1
          }),
          trigger: 0, moveType: 0, priorityType: 1,
          directionFix: false, stepAnime: true, walkAnime: false, through: true,
          image: { characterName: 'People1', characterIndex: 2, direction: 6, pattern: 2, tileId: 0 },
          list: [{ code: 117, indent: 0, parameters: [1] }, { code: 0, indent: 0, parameters: [] }]
        }
      ]
    },
    {
      id: 2, name: 'Сундук', x: 8, y: 6,
      pages: [{
        conditions: condBase({ itemValid: true, itemId: 2 }),
        trigger: 0, moveType: 0, priorityType: 0,
        directionFix: false, stepAnime: false, walkAnime: true, through: false,
        image: { characterName: 'Chest', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
        list: [
          { code: 121, indent: 0, parameters: [3, 3, 0] },
          { code: 126, indent: 0, parameters: [2, 0, 0, 1] },
          { code: 129, indent: 0, parameters: [2, 0, 0] },
          { code: 318, indent: 0, parameters: [0, 1, 0, 3] }, // MV: [mode, actorId, op(0 learn), skillId]
          { code: 117, indent: 0, parameters: [1] },
          { code: 201, indent: 0, parameters: [0, 2, 2, 2, 0] },
          { code: 0, indent: 0, parameters: [] }
        ]
      }]
    },
    {
      id: 3, name: 'Скрипт', x: 2, y: 2,
      pages: [{
        conditions: condBase({ scriptValid: true, script: 'test_script()' }),
        trigger: 0, moveType: 0, priorityType: 0,
        directionFix: false, stepAnime: false, walkAnime: true, through: false,
        image: { characterName: '', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
        list: [{ code: 355, indent: 0, parameters: ['evil()'] }, { code: 0, indent: 0, parameters: [] }]
      }]
    }
  ]
});
wj('Map002.json', {
  width: 10, height: 8, tilesetId: 1,
  events: [null,
    {
      id: 1, name: 'Далёкое', x: 2, y: 2,
      pages: [
        {
          conditions: condBase({ selfSwitchValid: true, selfSwitchCh: 'A' }),
          trigger: 0, moveType: 0, priorityType: 1,
          directionFix: false, stepAnime: false, walkAnime: true, through: false,
          image: { characterName: '', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
          list: [
            { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
            { code: 401, indent: 0, parameters: ['Далеко'] },
            { code: 0, indent: 0, parameters: [] }
          ]
        },
        {
          conditions: condBase({ switch1Valid: true, switch1Id: 3 }),
          trigger: 0, moveType: 0, priorityType: 1,
          directionFix: false, stepAnime: false, walkAnime: true, through: false,
          image: { characterName: '', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
          list: [{ code: 0, indent: 0, parameters: [] }]
        }
      ]
    }
  ]
});

// ------------------------------------------------------------
// Фикстуры фейкового MV-состояния.
// ------------------------------------------------------------
const SKILLS = {
  1: { name: 'Удар', mpCost: 5, tpCost: 0, stypeId: 2, stypeName: 'Бой' },
  2: { name: 'Огненный шар', mpCost: 10, tpCost: 5, stypeId: 1, stypeName: 'Магия' },
  3: { name: 'Лечение', mpCost: 8, tpCost: 0, stypeId: 1, stypeName: 'Магия' }
};
const STATES = { 1: { name: 'Отравление', iconIndex: 2 }, 2: { name: 'Защита', iconIndex: 3 } };
const CLASS_LEARNINGS = {
  1: [{ level: 1, skillId: 1 }, { level: 5, skillId: 2 }, { level: 10, skillId: 3 }],
  2: [{ level: 1, skillId: 2 }, { level: 3, skillId: 3 }]
};
function makeActor(id, extra) {
  const base = {
    1: {
      name: 'Герой', classId: 1, className: 'Воин', level: 3, exp: 100,
      hp: 80, mhp: 120, mp: 20, mmp: 30, tp: 10, mtp: 100, inParty: true,
      params: [
        { i: 0, value: 120, base: 100, plus: 20, buffRate: 1.25 },
        { i: 1, value: 30, base: 25, plus: 5, buffRate: 1 },
        { i: 2, value: 20, base: 20, plus: 0, buffRate: 1 },
        { i: 3, value: 15, base: 15, plus: 0, buffRate: 1 },
        { i: 4, value: 10, base: 10, plus: 0, buffRate: 1 },
        { i: 5, value: 8, base: 8, plus: 0, buffRate: 1 },
        { i: 6, value: 12, base: 12, plus: 0, buffRate: 1 },
        { i: 7, value: 9, base: 9, plus: 0, buffRate: 1 }
      ],
      skills: [{ id: 1, name: 'Удар' }, { id: 2, name: 'Огненный шар' }],
      states: [{ id: 1, name: 'Отравление', turns: 3 }],
      equips: [
        { slot: 0, slotName: 'Оружие', kind: 'weapon', equipId: 1, name: 'Меч' },
        { slot: 1, slotName: 'Щит', kind: 'armor', equipId: 1, name: 'Щит' }
      ]
    },
    2: {
      name: 'Маг', classId: 2, className: 'Маг', level: 5, exp: 300,
      hp: 50, mhp: 60, mp: 80, mmp: 90, tp: 0, mtp: 100, inParty: false,
      params: [
        { i: 0, value: 60, base: 50, plus: 0, buffRate: 1 },
        { i: 1, value: 90, base: 80, plus: 0, buffRate: 1 },
        { i: 2, value: 8, base: 8, plus: 0, buffRate: 1 },
        { i: 3, value: 6, base: 6, plus: 0, buffRate: 1 },
        { i: 4, value: 25, base: 25, plus: 0, buffRate: 1 },
        { i: 5, value: 20, base: 20, plus: 0, buffRate: 1 },
        { i: 6, value: 10, base: 10, plus: 0, buffRate: 1 },
        { i: 7, value: 7, base: 7, plus: 0, buffRate: 1 }
      ],
      skills: [{ id: 2, name: 'Огненный шар' }],
      states: [],
      equips: [
        { slot: 0, slotName: 'Оружие', kind: '', equipId: 0, name: '' },
        { slot: 1, slotName: 'Щит', kind: '', equipId: 0, name: '' }
      ]
    },
    3: {
      name: 'Вор', classId: 1, className: 'Воин', level: 2, exp: 20,
      hp: 40, mhp: 70, mp: 10, mmp: 20, tp: 0, mtp: 100, inParty: false,
      params: [
        { i: 0, value: 70, base: 65, plus: 5, buffRate: 1 },
        { i: 1, value: 20, base: 20, plus: 0, buffRate: 1 },
        { i: 2, value: 14, base: 14, plus: 0, buffRate: 1 },
        { i: 3, value: 10, base: 10, plus: 0, buffRate: 1 },
        { i: 4, value: 6, base: 6, plus: 0, buffRate: 1 },
        { i: 5, value: 5, base: 5, plus: 0, buffRate: 1 },
        { i: 6, value: 15, base: 15, plus: 0, buffRate: 1 },
        { i: 7, value: 10, base: 10, plus: 0, buffRate: 1 }
      ],
      skills: [{ id: 1, name: 'Удар' }],
      states: [],
      equips: [
        { slot: 0, slotName: 'Оружие', kind: '', equipId: 0, name: '' },
        { slot: 1, slotName: 'Щит', kind: '', equipId: 0, name: '' }
      ]
    }
  }[id];
  const a = Object.assign({ id: id }, JSON.parse(JSON.stringify(base)), extra || {});
  return a;
}
let game;
function resetGame() {
  game = {
    mapId: 1, mapName: 'Деревня', mapW: 20, mapH: 15, gold: 500, player: { x: 3, y: 4 },
    switches: [
      { id: 1, name: 'Сюжет', v: false },
      { id: 2, name: 'Дверь', v: false },
      { id: 3, name: 'Секрет', v: false },
      { id: 4, name: 'Квест', v: true }
    ],
    variables: [
      { id: 1, name: 'Очки', v: 2 },
      { id: 2, name: 'Глава', v: 1 },
      { id: 3, name: 'Счётчик', v: 5 }
    ],
    items: [{ id: 1, name: 'Зелье', count: 0 }, { id: 2, name: 'Бомба', count: 1 }, { id: 3, name: 'Антидот', count: 2 }],
    weapons: [{ id: 1, name: 'Меч', count: 1 }, { id: 2, name: 'Топор', count: 1 }],
    armors: [{ id: 1, name: 'Щит', count: 1 }, { id: 2, name: 'Броня', count: 0 }],
    actors: [makeActor(1), makeActor(2), makeActor(3)],
    selfSwitches: {
      1: { A: false, B: false, C: false, D: false },
      2: { A: false, B: false, C: false, D: false },
      3: { A: false, B: false, C: false, D: false }
    },
    events: [
      { id: 1, name: 'НПС', x: 5, y: 4, direction: 2, erased: false },
      { id: 2, name: 'Сундук', x: 8, y: 6, direction: 2, erased: false },
      { id: 3, name: 'Скрипт', x: 2, y: 2, direction: 2, erased: false }
    ]
  };
}
resetGame();

function sw(id) { const x = game.switches.find(s => s.id === id); return x ? x.v : false; }
function vr(id) { const x = game.variables.find(v => v.id === id); return x ? x.v : 0; }
function itemCount(id) { const x = game.items.find(i => i.id === id); return x ? Number(x.count) || 0 : 0; }
function actorOf(id) { return game.actors.find(a => a.id === Number(id)); }
function skillOf(id) { return SKILLS[Number(id)] || null; }
function equipName(kind, id) {
  const table = kind === 'weapon' ? game.weapons : game.armors;
  const it = table.find(x => x.id === Number(id));
  return it ? it.name : '';
}
function pageIndexOf(eventId) {
  if (Number(eventId) !== 1) return 0;
  const ss = game.selfSwitches[1] || {};
  const a1 = actorOf(1);
  if (ss.B && itemCount(1) >= 1 && a1 && a1.inParty) return 2;
  if (sw(2) && Number(vr(1)) >= 3) return 1;
  return 0;
}
function snapshotObj() {
  return {
    engine: 'mv', gold: game.gold, playtime: null,
    mapId: game.mapId, mapName: game.mapName, mapW: game.mapW, mapH: game.mapH,
    player: { x: game.player.x, y: game.player.y },
    items: game.items.map(x => ({ id: x.id, name: x.name, count: x.count })),
    weapons: game.weapons.map(x => ({ id: x.id, name: x.name, count: x.count })),
    armors: game.armors.map(x => ({ id: x.id, name: x.name, count: x.count })),
    switches: game.switches.map(x => ({ id: x.id, name: x.name, v: x.v })),
    variables: game.variables.map(x => ({ id: x.id, name: x.name, v: x.v })),
    actors: game.actors.map(a => ({
      id: a.id, name: a.name, classId: a.classId, className: a.className,
      level: a.level, exp: a.exp, hp: a.hp, mhp: a.mhp, mp: a.mp, mmp: a.mmp,
      tp: a.tp, mtp: a.mtp, params: a.params.map(p => p.value),
      states: a.states.map(s => ({ id: s.id, name: s.name })),
      skills: a.skills.map(s => ({ id: s.id, name: s.name })),
      inParty: a.inParty
    })),
    mapEvents: game.events.map(e => ({ id: e.id, name: e.name, x: e.x, y: e.y })),
    classes: [{ id: 1, name: 'Воин' }, { id: 2, name: 'Маг' }],
    commonEvents: [{ id: 1, name: 'Приветствие', len: 3 }, { id: 2, name: 'Автозапуск', len: 2 }],
    maps: [{ id: 1, name: 'Деревня' }, { id: 2, name: 'Пещера' }, { id: 3, name: 'Лес' }]
  };
}
function mapLiveObj(args) {
  const want = Number((args && args.mapId) || 0);
  const cur = game.mapId;
  if (want !== cur) return { ok: true, mapId: want, currentMapId: cur, isCurrent: false, events: [] };
  return {
    ok: true, mapId: want, currentMapId: cur, isCurrent: true,
    events: game.events.map(e => ({
      id: e.id, x: e.x, y: e.y, direction: e.direction,
      pageIndex: pageIndexOf(e.id), erased: e.erased,
      selfSwitches: Object.assign({}, game.selfSwitches[e.id] || { A: false, B: false, C: false, D: false })
    }))
  };
}
function actorInspectObj(id) {
  const a = actorOf(id);
  if (!a) return { ok: false, error: 'actor not found' };
  return {
    ok: true, id: a.id, name: a.name, nickname: '', profile: a.id === 1 ? 'Описание героя' : '',
    classId: a.classId, className: a.className, level: a.level, exp: a.exp, nextExp: 250,
    hp: a.hp, mhp: a.mhp, mp: a.mp, mmp: a.mmp, tp: a.tp, mtp: a.mtp, inParty: a.inParty,
    params: a.params.map(p => ({ i: p.i, value: p.value, base: p.base, plus: p.plus, buffRate: p.buffRate })),
    skills: a.skills.map(s => {
      const d = skillOf(s.id) || {};
      return {
        id: s.id, name: s.name, mpCost: d.mpCost, tpCost: d.tpCost,
        stypeId: d.stypeId, stypeName: d.stypeName, learned: true, usable: true
      };
    }),
    states: a.states.map(s => ({
      id: s.id, name: s.name,
      iconIndex: (STATES[s.id] || {}).iconIndex || 0,
      turns: s.turns === undefined ? null : s.turns, active: true
    })),
    equips: a.equips.map(e => ({
      slot: e.slot, slotName: e.slotName, kind: e.kind,
      equipId: e.equipId, name: e.name
    })),
    learnable: (CLASS_LEARNINGS[a.classId] || []).map(l => ({
      skillId: l.skillId, level: l.level, learned: a.skills.some(x => x.id === l.skillId)
    }))
  };
}

// ------------------------------------------------------------
// HTTP helper + мягкие проверки + фейковый хук.
// ------------------------------------------------------------
function _origReq(port, method, p, body, headers) {
  return new Promise((resolve, reject) => {
    let data = null;
    if (body !== undefined && body !== null) {
      data = (typeof body === 'string' || Buffer.isBuffer(body)) ? body : JSON.stringify(body);
    }
    const h = Object.assign({}, headers || {});
    if (data !== null) {
      if (!h['Content-Type']) h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(data);
    }
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, headers: res.headers, json: JSON.parse(acc), text: acc }); }
        catch (e) { resolve({ code: res.statusCode, headers: res.headers, text: acc }); }
      });
    });
    r.on('error', reject);
    if (data !== null) r.write(data);
    r.end();
  });
}
// 0.93 (SEC-03): тестовый helper сам получает одноразовый planId (dryRun),
// затем отправляет confirm:true с планом — как это делает UI.
async function req(port, method, p, body, headers) {
  if (method === 'POST' && body && typeof body === 'object' && body.confirm === true && !body.planId) {
    const isR = p === '/api/cheat/snapshot/restore' || p === '/api/cheat/presets/apply';
    const isA = p === '/api/inspector/activate';
    if (isR || isA) {
      const pb = Object.assign({}, body);
      delete pb.confirm; delete pb.planId;
      if (isR) pb.dryRun = true; else delete pb.snapshot;
      let pr = null;
      try { pr = await _origReq(port, 'POST', p, pb, headers); } catch (e) { pr = null; }
      const pid = pr && pr.json && (pr.json.planId || (pr.json.plan && pr.json.plan.planId));
      if (!pid) return pr;
      body = Object.assign({}, body, { planId: pid });
    }
  }
  return _origReq(port, method, p, body, headers);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let checks = 0;
const failures = [];
const fmt = (v) => {
  try { return JSON.stringify(v); } catch (e) { return String(v); }
};
function ok(cond, msg) {
  checks++;
  try { assert.ok(cond, msg); } catch (e) { failures.push(msg); }
}
function eq(actual, expected, msg) {
  checks++;
  try { assert.strictEqual(actual, expected, msg); }
  catch (e) { failures.push(msg + ' (ожидалось ' + fmt(expected) + ', получено ' + fmt(actual) + ')'); }
}
function deepEq(actual, expected, msg) {
  checks++;
  try { assert.deepStrictEqual(actual, expected, msg); }
  catch (e) { failures.push(msg + ': ' + String(e && e.message || e)); }
}
const param = (ent, key) => ((ent && ent.parameters) || []).find(p => p && p.key === key) || null;
const pv = (ent, key) => { const p = param(ent, key); return p ? p.value : undefined; };

function classify(code) {
  const s = String(code || '');
  if (/var out = \{/.test(s) && /mapEvents/.test(s)) return { kind: 'snapshot' };
  if (/var learnable = \[\];/.test(s)) return { kind: 'inspect-actor', args: parseArgs(s) };
  if (/var eventsOut = \[\];/.test(s)) return { kind: 'inspect-maplive', args: parseArgs(s) };
  const args = parseArgs(s) || {};
  if (/gs\.setValue\(id, v\)/.test(s)) return { kind: 'act', act: 'switch.set', args: args };
  if (/gv\.setValue\(id, v\)/.test(s)) return { kind: 'act', act: 'var.set', args: args };
  if (/party\[field\]\[id\] = n/.test(s)) return { kind: 'act', act: 'item.set', args: args };
  if (/field === 'level'/.test(s) && /actor\.changeLevel|actor\._level/.test(s)) return { kind: 'act', act: 'actor.set', args: args };
  if (/actor\.learnSkill\(skillId\)/.test(s)) return { kind: 'act', act: 'skill.learn', args: args };
  if (/actor\.forgetSkill\(skillId\)/.test(s)) return { kind: 'act', act: 'skill.forget', args: args };
  if (/actor\.addState\(stateId\)/.test(s)) return { kind: 'act', act: 'state.add', args: args };
  if (/actor\.removeState\(stateId\)/.test(s)) return { kind: 'act', act: 'state.remove', args: args };
  if (/actor\.changeEquip\(slot, item\)/.test(s)) return { kind: 'act', act: 'equip.set', args: args };
  if (/actor\.recoverAll\(\)/.test(s)) return { kind: 'act', act: 'actor.recover', args: args };
  if (/party\.addActor\(id\)|party\.removeActor\(id\)/.test(s)) return { kind: 'act', act: 'actor.party', args: args };
  if (/gss\.setValue\(\[mapId, id, ch\], v\)/.test(s)) return { kind: 'act', act: 'map.eventSelfSwitch', args: args };
  if (/interp\.setup\(list, id\)/.test(s)) return { kind: 'act', act: 'map.eventStart', args: args };
  return { kind: 'unknown', args: args };
}
function parseArgs(code) {
  const m = /\nvar A = (\{.*?\});\n/.exec(String(code || ''));
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (e) { return null; }
}
const toBool = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

const hook = { reads: { snapshot: 0, actor: 0, maplive: 0 }, acts: [], failResult: {} };
function applyAct(act, args) {
  const a = args || {};
  if (hook.failResult[act]) {
    // Настоящий MV-хук шлёт ok:true, а ошибку действия — в result.ok:false.
    return { ok: false, error: 'act failed: ' + act };
  }
  if (act === 'switch.set') {
    const s = game.switches.find(x => x.id === Number(a.id));
    if (!s) return { ok: false, error: 'нет переключателя' };
    s.v = toBool(a.v);
    return { ok: true, id: s.id, v: s.v };
  }
  if (act === 'var.set') {
    const v = game.variables.find(x => x.id === Number(a.id));
    if (!v) return { ok: false, error: 'нет переменной' };
    v.v = a.v;
    return { ok: true, id: v.id, v: v.v };
  }
  if (act === 'item.set') {
    const kind = a.kind === 'weapon' ? 'weapon' : (a.kind === 'armor' ? 'armor' : 'item');
    const key = kind === 'weapon' ? 'weapons' : (kind === 'armor' ? 'armors' : 'items');
    const it = game[key].find(x => x.id === Number(a.id));
    if (!it) return { ok: false, error: 'нет предмета' };
    it.count = Math.max(0, Math.floor(Number(a.n) || 0));
    return { ok: true, kind: kind, id: it.id, n: it.count };
  }
  if (act === 'actor.set') {
    const ac = actorOf(a.id);
    if (!ac) return { ok: false, error: 'нет актёра' };
    const f = String(a.field || '');
    if (f === 'level') ac.level = Math.max(1, Math.floor(Number(a.v) || 1));
    else if (f === 'exp') ac.exp = Math.max(0, Number(a.v) || 0);
    else if (f === 'hp') ac.hp = Math.max(0, Math.floor(Number(a.v) || 0));
    else if (f === 'mp') ac.mp = Math.max(0, Math.floor(Number(a.v) || 0));
    else if (f === 'tp') ac.tp = Math.max(0, Math.floor(Number(a.v) || 0));
    else return { ok: false, error: 'неизвестное поле' };
    return { ok: true, id: ac.id, field: f, v: a.v };
  }
  if (act === 'skill.learn') {
    const ac = actorOf(a.id);
    const d = skillOf(a.skillId);
    if (!ac) return { ok: false, error: 'нет актёра' };
    if (!d) return { ok: false, error: 'нет навыка' };
    if (!ac.skills.some(s => s.id === Number(a.skillId))) ac.skills.push({ id: Number(a.skillId), name: d.name });
    return { ok: true, skillId: Number(a.skillId), learned: true, skills: ac.skills.map(s => s.id) };
  }
  if (act === 'skill.forget') {
    const ac = actorOf(a.id);
    if (!ac) return { ok: false, error: 'нет актёра' };
    ac.skills = ac.skills.filter(s => s.id !== Number(a.skillId));
    return { ok: true, skillId: Number(a.skillId), learned: false, skills: ac.skills.map(s => s.id) };
  }
  if (act === 'state.add') {
    const ac = actorOf(a.id);
    const d = STATES[Number(a.stateId)];
    if (!ac) return { ok: false, error: 'нет актёра' };
    if (!d) return { ok: false, error: 'нет состояния' };
    if (!ac.states.some(s => s.id === Number(a.stateId))) {
      const entry = { id: Number(a.stateId), name: d.name };
      if (a.turns !== undefined && a.turns !== null && Number(a.turns) > 0) entry.turns = Number(a.turns);
      ac.states.push(entry);
    }
    return { ok: true, stateId: Number(a.stateId), active: true };
  }
  if (act === 'state.remove') {
    const ac = actorOf(a.id);
    if (!ac) return { ok: false, error: 'нет актёра' };
    ac.states = ac.states.filter(s => s.id !== Number(a.stateId));
    return { ok: true, stateId: Number(a.stateId), active: false };
  }
  if (act === 'equip.set') {
    const ac = actorOf(a.id);
    if (!ac) return { ok: false, error: 'нет актёра' };
    const slot = Number(a.slot);
    if (!Number.isInteger(slot) || slot < 0 || slot >= ac.equips.length) return { ok: false, error: 'слот вне диапазона' };
    const equipId = Number(a.equipId) || 0;
    let kind = a.kind === 'weapon' ? 'weapon' : (a.kind === 'armor' ? 'armor' : (slot === 0 ? 'weapon' : 'armor'));
    if (equipId === 0) {
      ac.equips[slot] = { slot: slot, slotName: slot === 0 ? 'Оружие' : 'Щит', kind: '', equipId: 0, name: '' };
      return { ok: true, slot: slot, equipId: 0, name: '', equips: ac.equips };
    }
    const name = equipName(kind, equipId);
    if (!name) return { ok: false, error: 'нет записи ' + kind + ' #' + equipId };
    ac.equips[slot] = { slot: slot, slotName: kind === 'weapon' ? 'Оружие' : 'Щит', kind: kind, equipId: equipId, name: name };
    return { ok: true, slot: slot, equipId: equipId, name: name, equips: ac.equips };
  }
  if (act === 'actor.party') {
    const ac = actorOf(a.id);
    if (!ac) return { ok: false, error: 'нет актёра' };
    ac.inParty = toBool(a.inTeam);
    return { ok: true, id: ac.id, inTeam: ac.inParty };
  }
  if (act === 'actor.recover') {
    const ac = actorOf(a.id);
    if (!ac) return { ok: false, error: 'нет актёра' };
    ac.hp = ac.mhp; ac.mp = ac.mmp; ac.states = [];
    return { ok: true, hp: ac.hp, mp: ac.mp, states: [] };
  }
  if (act === 'map.eventSelfSwitch') {
    const eid = Number(a.id);
    if (!game.selfSwitches[eid]) return { ok: false, error: 'нет события' };
    const ch = String(a.ch || '').toUpperCase();
    if (['A', 'B', 'C', 'D'].indexOf(ch) < 0) return { ok: false, error: 'канал self-switch' };
    game.selfSwitches[eid][ch] = toBool(a.v);
    return { ok: true, id: eid, ch: ch, v: game.selfSwitches[eid][ch] };
  }
  if (act === 'map.eventStart') {
    return { ok: true, started: true, cmds: 3 };
  }
  return { ok: false, error: 'неизвестный акт: ' + act };
}

(async () => {
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    varlocDir: path.join(tmp, 'varloc'),
    mapperFile: path.join(tmp, 'mappings.json'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  const encExe = encodeURIComponent(exe);

  let stop = false;
  const hookLoop = (async () => {
    while (!stop) {
      try {
        const r = await req(port, 'GET', '/api/game/commands?gameExe=' + encExe);
        const cmds = (r.json && Array.isArray(r.json.commands)) ? r.json.commands : [];
        for (const c of cmds) {
          const cls = classify(c.code);
          let result;
          if (cls.kind === 'snapshot') {
            hook.reads.snapshot++;
            result = snapshotObj();
          } else if (cls.kind === 'inspect-actor') {
            hook.reads.actor++;
            result = actorInspectObj(cls.args && cls.args.id);
          } else if (cls.kind === 'inspect-maplive') {
            hook.reads.maplive++;
            result = mapLiveObj(cls.args || {});
          } else if (cls.kind === 'act') {
            hook.acts.push({ act: cls.act, args: cls.args || {} });
            result = applyAct(cls.act, cls.args || {});
          } else {
            result = { ok: false, error: 'unknown command' };
          }
          await req(port, 'POST', '/api/game/commands/result', {
            id: c.id, ok: true, result: result, gameExe: exe
          });
        }
      } catch (e) { /* сервер закрыт */ }
      await sleep(stop ? 0 : 6);
    }
  })();
  await sleep(40);

  const get = (p, body, headers) => req(port, 'GET', p, body || null, headers);
  const post = (p, body, headers) => req(port, 'POST', p, body, headers);
  const insp = (route, qs) => get('/api/inspector/' + route + '?' + qs);
  const E = 'gameExe=' + encExe;
  const ent = (type, extra) => insp('entity', E + '&type=' + type + (extra ? '&' + extra : ''));
  const rel = (type, extra) => insp('relations', E + '&type=' + type + (extra ? '&' + extra : ''));
  const act = (name, body) => post('/api/cheat/act', Object.assign({ gameExe: exe, act: name, confirm: true }, body || {}));

  try {
    // ============================================================
    // §17.1 Персонаж
    // ============================================================
    {
      resetGame();
      // list
      let r = await insp('list', E + '&type=actor');
      eq(r.code, 200, '§17.1 list actor 200');
      eq(r.json.ok, true, '§17.1 list actor ok');
      eq(r.json.total, 3, '§17.1 list actor total 3');
      eq(r.json.items.length, 3, '§17.1 list actor items 3');
      eq(r.json.items[0].id, 1, '§17.1 list actor[0].id 1');
      eq(r.json.items[0].name, 'Герой', '§17.1 list actor[0].name');
      eq(r.json.items[0].subtitle, 'Воин · ур. 3', '§17.1 list actor[0].subtitle класс/уровень');
      eq(r.json.items[0].icon && r.json.items[0].icon.characterName, 'Hero', '§17.1 list actor[0].icon');
      eq(r.json.items[1].name, 'Маг', '§17.1 list actor[1].name');
      eq(r.json.items[2].name, 'Вор', '§17.1 list actor[2].name');

      // entity персонажа: параметры base/plus/buff/final, навыки, состояния, экипировка
      r = await ent('actor', 'id=1');
      eq(r.code, 200, '§17.1 entity actor 200');
      eq(r.json.ok, true, '§17.1 entity actor ok');
      const e = r.json.entity;
      eq(e.id, 1, '§17.1 актёр id 1');
      eq(e.type, 'actor', '§17.1 актёр type');
      eq(e.engine, 'mv', '§17.1 актёр engine mv');
      eq(e.originalName, 'Герой', '§17.1 актёр originalName');
      eq(e.name, 'Герой', '§17.1 актёр name');
      eq(e.description, 'Описание героя', '§17.1 актёр description');
      ok(e.icon && e.icon.characterName === 'Hero' && e.icon.characterIndex === 0, '§17.1 актёр icon');
      ok(e.image && e.image.faceName === 'Face' && e.image.faceIndex === 1 && e.image.battlerName === 'Hero', '§17.1 актёр image');
      eq(e.source.static, 'game', '§17.1 актёр source.static');
      eq(e.source.live, 'game', '§17.1 актёр source.live');

      eq(pv(e, 'level'), 3, '§17.1 параметр level 3');
      eq(pv(e, 'exp'), 100, '§17.1 параметр exp 100');
      eq(pv(e, 'nextExp'), 250, '§17.1 параметр nextExp 250');
      eq(pv(e, 'hp'), 80, '§17.1 параметр hp 80');
      eq(pv(e, 'mhp'), 120, '§17.1 параметр mhp 120');
      eq(pv(e, 'mp'), 20, '§17.1 параметр mp 20');
      eq(pv(e, 'mmp'), 30, '§17.1 параметр mmp 30');
      eq(pv(e, 'tp'), 10, '§17.1 параметр tp 10');
      eq(pv(e, 'mtp'), 100, '§17.1 параметр mtp 100');
      eq(pv(e, 'inParty'), true, '§17.1 параметр inParty true');
      eq(pv(e, 'classId'), 1, '§17.1 параметр classId 1');
      eq(pv(e, 'className'), 'Воин', '§17.1 параметр className');
      const p0 = param(e, 'param0');
      ok(!!p0, '§17.1 param0 присутствует');
      eq(p0.label, 'Макс. HP', '§17.1 param0.label из System.terms.params');
      eq(p0.group, 'params', '§17.1 param0.group params');
      eq(p0.value, 120, '§17.1 param0.value 120');
      eq(p0.base, 100, '§17.1 param0.base 100');
      eq(p0.plus, 20, '§17.1 param0.plus 20');
      eq(p0.buffRate, 1.25, '§17.1 param0.buffRate 1.25');
      eq(p0.final, 120, '§17.1 param0.final 120');
      const p1 = param(e, 'param1');
      eq(p1.value, 30, '§17.1 param1.value 30');
      eq(p1.base, 25, '§17.1 param1.base 25');
      eq(p1.plus, 5, '§17.1 param1.plus 5');
      eq(param(e, 'param7').label, 'Удача', '§17.1 param7.label Удача');
      const paramsEntries = e.parameters.filter(p => p.group === 'params');
      eq(paramsEntries.length, 8, '§17.1 группа params: 8 параметров');

      // навыки
      eq(e.children.skills.length, 2, '§17.1 у актёра 2 навыка');
      const sk0 = e.children.skills[0];
      eq(sk0.id, 1, '§17.1 навык 1 id');
      eq(sk0.name, 'Удар', '§17.1 навык 1 имя');
      eq(sk0.type, 'skill', '§17.1 навык 1 type');
      eq(sk0.subtitle, 'MP 5 · Бой', '§17.1 навык 1 subtitle');
      eq(sk0.learned, true, '§17.1 навык 1 learned');
      eq(sk0.usable, true, '§17.1 навык 1 usable');
      eq(sk0.mpCost, 5, '§17.1 навык 1 mpCost');
      eq(sk0.tpCost, 0, '§17.1 навык 1 tpCost');
      eq(sk0.stypeId, 2, '§17.1 навык 1 stypeId');
      eq(sk0.stypeName, 'Бой', '§17.1 навык 1 stypeName');
      ok(sk0.icon && sk0.icon.index === 76, '§17.1 навык 1 icon 76');
      eq(e.children.skills[1].subtitle, 'MP 10 · TP 5 · Магия', '§17.1 навык 2 subtitle');

      // состояния
      eq(e.children.states.length, 1, '§17.1 у актёра 1 состояние');
      const st0 = e.children.states[0];
      eq(st0.id, 1, '§17.1 состояние 1 id');
      eq(st0.name, 'Отравление', '§17.1 состояние 1 имя');
      eq(st0.turns, 3, '§17.1 состояние 1 turns 3');
      eq(st0.active, true, '§17.1 состояние 1 active');
      eq(st0.subtitle, 'осталось ходов: 3', '§17.1 состояние 1 subtitle');
      ok(st0.icon && st0.icon.index === 2, '§17.1 состояние 1 icon 2');

      // экипировка
      eq(e.children.equips.length, 2, '§17.1 у актёра 2 слота экипировки');
      const eq0 = e.children.equips[0];
      eq(eq0.slot, 0, '§17.1 слот 0');
      eq(eq0.slotName, 'Оружие', '§17.1 слот 0 имя слота');
      eq(eq0.kind, 'weapon', '§17.1 слот 0 kind weapon');
      eq(eq0.equipId, 1, '§17.1 слот 0 equipId 1');
      eq(eq0.name, 'Меч', '§17.1 слот 0 Меч');
      ok(eq0.icon && eq0.icon.index === 90, '§17.1 слот 0 icon 90');
      const eq1 = e.children.equips[1];
      eq(eq1.slot, 1, '§17.1 слот 1');
      eq(eq1.kind, 'armor', '§17.1 слот 1 kind armor');
      eq(eq1.equipId, 1, '§17.1 слот 1 equipId 1');
      eq(eq1.name, 'Щит', '§17.1 слот 1 Щит');
      ok(eq1.icon && eq1.icon.index === 85, '§17.1 слот 1 icon 85');

      // изучаемые навыки класса (learnings)
      eq(e.children.learnableSkills.length, 3, '§17.1 learnableSkills 3');
      deepEq(e.children.learnableSkills.map(l => [l.level, l.skillId, l.learned]),
        [[1, 1, true], [5, 2, true], [10, 3, false]], '§17.1 learnableSkills: level/skillId/learned');
      eq(e.children.learnableSkills[2].skill.name, 'Лечение', '§17.1 learnableSkills[2].skill.name');

      // условия уровня (calculated) и доступные действия
      eq(e.conditions.length, 3, '§17.1 у актёра 3 условия уровня');
      eq(e.conditions[0].type, 'level', '§17.1 условие c1 type level');
      eq(e.conditions[0].met, true, '§17.1 условие c1 met true');
      eq(e.conditions[2].required.min, 10, '§17.1 условие c3 required.min 10');
      eq(e.conditions[2].met, false, '§17.1 условие c3 met false');
      eq(e.conditions[2].activatable, true, '§17.1 условие c3 activatable');
      eq(e.conditions[2].action.act, 'actor.set', '§17.1 условие c3 action actor.set');
      eq(e.conditions[2].action.args.v, 10, '§17.1 условие c3 action.args.v 10');
      eq(e.conditions[2].action.args.field, 'level', '§17.1 условие c3 action.args.field level');
      eq(e.unlockRequirements.length, 3, '§17.1 unlockRequirements 3');
      const acts = e.availableActions.map(a => a.act);
      for (const need of ['actor.set', 'skill.learn', 'skill.forget', 'state.add', 'state.remove', 'equip.set', 'actor.party', 'actor.recover']) {
        ok(acts.indexOf(need) >= 0, '§17.1 availableActions содержит ' + need);
      }
      ok(acts.indexOf('gold.set') < 0, '§17.1 gold.set не для актёра');
      eq(e.currentState.level, 3, '§17.1 currentState.level 3');
      eq(e.currentState.hp, 80, '§17.1 currentState.hp 80');
      eq(e.currentState.inParty, true, '§17.1 currentState.inParty true');
      eq(e.currentState.classId, 1, '§17.1 currentState.classId 1');
      ok(Array.isArray(e.currentState.skillIds) && e.currentState.skillIds.indexOf(1) >= 0 && e.currentState.skillIds.indexOf(2) >= 0, '§17.1 currentState.skillIds [1,2]');
      ok(Array.isArray(e.currentState.stateIds) && e.currentState.stateIds.indexOf(1) >= 0, '§17.1 currentState.stateIds [1]');

      // skill.learn → перечитывание (изучен)
      r = await act('skill.learn', { id: 1, skillId: 3 });
      eq(r.code, 200, '§17.1 skill.learn HTTP 200');
      eq(r.json.ok, true, '§17.1 skill.learn ok');
      eq(r.json.status, 'ok', '§17.1 skill.learn status ok');
      eq(r.json.result && r.json.result.ok, true, '§17.1 skill.learn result.ok');
      eq(r.json.result.learned, true, '§17.1 skill.learn learned true');
      ok(Array.isArray(r.json.result.skills) && r.json.result.skills.indexOf(3) >= 0, '§17.1 skill.learn skills содержит 3');
      r = await ent('actor', 'id=1');
      let e2 = r.json.entity;
      eq(e2.children.skills.length, 3, '§17.1 после skill.learn навыков 3');
      ok(e2.children.skills.some(s => s.id === 3 && s.name === 'Лечение'), '§17.1 после skill.learn есть Лечение');
      eq(e2.children.learnableSkills.find(l => l.skillId === 3).learned, true, '§17.1 после skill.learn learnableSkills[3].learned true');
      ok(e2.currentState.skillIds.indexOf(3) >= 0, '§17.1 после skill.learn currentState.skillIds содержит 3');

      // skill.forget → перечитывание (забыт)
      r = await act('skill.forget', { id: 1, skillId: 3 });
      eq(r.json.ok, true, '§17.1 skill.forget ok');
      eq(r.json.result.learned, false, '§17.1 skill.forget learned false');
      r = await ent('actor', 'id=1');
      e2 = r.json.entity;
      eq(e2.children.skills.length, 2, '§17.1 после skill.forget навыков 2');
      eq(e2.children.learnableSkills.find(l => l.skillId === 3).learned, false, '§17.1 после skill.forget skill3 не изучен');
      ok(e2.currentState.skillIds.indexOf(3) < 0, '§17.1 после skill.forget skillIds без 3');

      // state.add → state.remove
      r = await act('state.add', { id: 1, stateId: 2, turns: 4 });
      eq(r.json.ok, true, '§17.1 state.add ok');
      eq(r.json.result && r.json.result.ok, true, '§17.1 state.add result.ok');
      eq(r.json.result.active, true, '§17.1 state.add active true');
      r = await ent('actor', 'id=1');
      e2 = r.json.entity;
      eq(e2.children.states.length, 2, '§17.1 после state.add состояний 2');
      const stAdd = e2.children.states.find(s => s.id === 2);
      ok(!!stAdd, '§17.1 state.add: состояние 2 в карточке');
      eq(stAdd.turns, 4, '§17.1 state.add: turns 4');
      eq(stAdd.subtitle, 'осталось ходов: 4', '§17.1 state.add: subtitle ходов');
      r = await act('state.remove', { id: 1, stateId: 2 });
      eq(r.json.ok, true, '§17.1 state.remove ok');
      eq(r.json.result.active, false, '§17.1 state.remove active false');
      r = await ent('actor', 'id=1');
      e2 = r.json.entity;
      eq(e2.children.states.length, 1, '§17.1 после state.remove состояний 1');
      eq(e2.children.states[0].id, 1, '§17.1 после state.remove осталось состояние 1');

      // equip.set (ведущий слот 0) → перечитывание
      r = await act('equip.set', { id: 1, slot: 0, equipId: 2, kind: 'weapon' });
      eq(r.json.ok, true, '§17.1 equip.set ok');
      eq(r.json.result && r.json.result.ok, true, '§17.1 equip.set result.ok');
      eq(r.json.result.slot, 0, '§17.1 equip.set slot 0');
      eq(r.json.result.equipId, 2, '§17.1 equip.set equipId 2');
      eq(r.json.result.name, 'Топор', '§17.1 equip.set name Топор');
      r = await ent('actor', 'id=1');
      e2 = r.json.entity;
      eq(e2.children.equips[0].equipId, 2, '§17.1 после equip.set слот 0 equipId 2');
      eq(e2.children.equips[0].name, 'Топор', '§17.1 после equip.set слот 0 Топор');
      ok(e2.children.equips[0].icon && e2.children.equips[0].icon.index === 91, '§17.1 после equip.set иконка 91');
      // вернуть Меч
      r = await act('equip.set', { id: 1, slot: 0, equipId: 1, kind: 'weapon' });
      eq(r.json.ok, true, '§17.1 equip.set назад ok');
      r = await ent('actor', 'id=1');
      eq(r.json.entity.children.equips[0].equipId, 1, '§17.1 equip.set назад: Меч в слоте 0');

      // actor.set level / hp → перечитывание
      r = await act('actor.set', { id: 1, field: 'level', v: 7 });
      eq(r.json.ok, true, '§17.1 actor.set level ok');
      eq(r.json.result && r.json.result.field, 'level', '§17.1 actor.set field level');
      eq(r.json.result.v, 7, '§17.1 actor.set v 7');
      r = await ent('actor', 'id=1');
      e2 = r.json.entity;
      eq(pv(e2, 'level'), 7, '§17.1 после actor.set level = 7');
      eq(e2.currentState.level, 7, '§17.1 после actor.set currentState.level 7');
      eq(e2.conditions.find(c => c.required.min === 5).met, true, '§17.1 после level 7 условие ≥5 выполнено');
      eq(e2.conditions.find(c => c.required.min === 10).met, false, '§17.1 после level 7 условие ≥10 не выполнено');

      r = await act('actor.set', { id: 1, field: 'hp', v: 55 });
      eq(r.json.ok, true, '§17.1 actor.set hp ok');
      r = await ent('actor', 'id=1');
      e2 = r.json.entity;
      eq(pv(e2, 'hp'), 55, '§17.1 после actor.set hp = 55');
      eq(e2.currentState.hp, 55, '§17.1 после actor.set currentState.hp 55');

      // Валидация действий: неверный слот / equipId → invalid_input, в очередь не ставится
      const actsBefore = hook.acts.length;
      const badActArgs = [
        { act: 'equip.set', id: 1, slot: -1, equipId: 1, kind: 'weapon' },
        { act: 'equip.set', id: 1, slot: 1.5, equipId: 1, kind: 'weapon' },
        { act: 'equip.set', id: 1, slot: 'abc', equipId: 1, kind: 'weapon' },
        { act: 'equip.set', id: 1, slot: 0, equipId: -1, kind: 'weapon' },
        { act: 'equip.set', id: 1, slot: 0, equipId: 1.5, kind: 'weapon' },
        { act: 'equip.set', id: 1, slot: 0, equipId: 1, kind: 'item' },
        { act: 'skill.learn', id: 1, skillId: 0 },
        { act: 'state.add', id: 1, stateId: 0 }
      ];
      for (const ba of badActArgs) {
        r = await post('/api/cheat/act', Object.assign({ gameExe: exe, confirm: true }, ba));
        eq(r.json.ok, false, '§17.1 валидация ' + ba.act + ' ' + JSON.stringify(ba) + ' ok:false');
        eq(r.json.status, 'invalid_input', '§17.1 валидация ' + ba.act + ' ' + JSON.stringify(ba) + ' → invalid_input');
      }
      eq(hook.acts.length, actsBefore, '§17.1 невалидные действия не попали в очередь хука');
    }

    // ============================================================
    // §17.2 Карта и событие
    // ============================================================
    {
      resetGame();
      // entity map: размер, события, позиция игрока
      let r = await ent('map', 'id=1');
      eq(r.code, 200, '§17.2 entity map 200');
      eq(r.json.ok, true, '§17.2 entity map ok');
      const m = r.json.entity;
      eq(m.id, 1, '§17.2 map id 1');
      eq(m.type, 'map', '§17.2 map type');
      eq(m.name, 'Деревня', '§17.2 map name');
      eq(pv(m, 'width'), 20, '§17.2 map width 20');
      eq(pv(m, 'height'), 15, '§17.2 map height 15');
      eq(pv(m, 'tilesetId'), 1, '§17.2 map tilesetId 1');
      eq(pv(m, 'tilesetName'), 'Поля', '§17.2 map tilesetName Поля');
      eq(pv(m, 'isCurrent'), true, '§17.2 map isCurrent true');
      eq(pv(m, 'order'), 1, '§17.2 map order 1');
      eq(pv(m, 'parentId'), 0, '§17.2 map parentId 0');
      eq(pv(m, 'liveEvents'), 3, '§17.2 map liveEvents 3');
      const player = pv(m, 'player');
      ok(!!player && player.x === 3 && player.y === 4, '§17.2 map player {3,4}');
      eq(m.children.events.length, 3, '§17.2 map children.events 3');
      const me1 = m.children.events.find(ev => ev.id === 1);
      ok(!!me1, '§17.2 map event 1 в списке');
      eq(me1.name, 'НПС', '§17.2 map event 1 name');
      eq(me1.x, 5, '§17.2 map event 1 x 5');
      eq(me1.y, 4, '§17.2 map event 1 y 4');
      eq(me1.pages, 3, '§17.2 map event 1 pages 3');
      eq(me1.activePage, 0, '§17.2 map event 1 activePage 0');
      eq(m.source.static, 'game', '§17.2 map source.static game');
      eq(m.source.live, 'game', '§17.2 map source.live game');
      eq(m.currentState.isCurrentMap, true, '§17.2 map currentState.isCurrentMap');

      // entity event: страницы, активная страница, графика, координаты
      r = await ent('event', 'mapId=1&eventId=1');
      eq(r.code, 200, '§17.2 entity event 200');
      eq(r.json.ok, true, '§17.2 entity event ok');
      const ev = r.json.entity;
      eq(ev.id, 1, '§17.2 event id 1');
      eq(ev.type, 'event', '§17.2 event type');
      eq(ev.name, 'НПС', '§17.2 event name');
      eq(pv(ev, 'x'), 5, '§17.2 event x 5');
      eq(pv(ev, 'y'), 4, '§17.2 event y 4');
      eq(pv(ev, 'pageCount'), 3, '§17.2 event pageCount 3');
      eq(pv(ev, 'activePageIndex'), 0, '§17.2 event activePageIndex 0');
      eq(pv(ev, 'isCurrentMap'), true, '§17.2 event isCurrentMap true');
      eq(ev.currentState.pageIndex, 0, '§17.2 event currentState.pageIndex 0');
      eq(ev.currentState.x, 5, '§17.2 event currentState.x 5');
      eq(ev.currentState.y, 4, '§17.2 event currentState.y 4');
      eq(ev.currentState.erased, false, '§17.2 event currentState.erased false');
      deepEq(ev.currentState.selfSwitches, { A: false, B: false, C: false, D: false }, '§17.2 event currentState.selfSwitches');
      eq(ev.children.pages.length, 3, '§17.2 event pages 3');

      const pg0 = ev.children.pages[0];
      eq(pg0.index, 0, '§17.2 page0 index 0');
      eq(pg0.isActive, true, '§17.2 page0 isActive true');
      eq(pg0.conditionsMet, true, '§17.2 page0 conditionsMet true');
      eq(pg0.conditions.length, 0, '§17.2 page0 conditions пусто');
      eq(pg0.trigger, 0, '§17.2 page0 trigger 0');
      eq(pg0.triggerName, 'действие', '§17.2 page0 triggerName действие');
      eq(pg0.moveType, 0, '§17.2 page0 moveType 0');
      eq(pg0.moveTypeName, 'фиксированный', '§17.2 page0 moveTypeName');
      eq(pg0.priorityType, 1, '§17.2 page0 priorityType 1');
      eq(pg0.directionFix, true, '§17.2 page0 directionFix');
      eq(pg0.stepAnime, false, '§17.2 page0 stepAnime');
      eq(pg0.walkAnime, true, '§17.2 page0 walkAnime');
      eq(pg0.through, false, '§17.2 page0 through');
      eq(pg0.image.characterName, 'People1', '§17.2 page0 графика People1');
      eq(pg0.image.characterIndex, 0, '§17.2 page0 characterIndex 0');
      eq(pg0.image.direction, 2, '§17.2 page0 direction 2');
      eq(pg0.image.pattern, 0, '§17.2 page0 pattern 0');
      ok(pg0.commands.some(c => c.code === 101 && /Показать текст/.test(c.text)), '§17.2 page0 команда 101');
      ok(pg0.commands.some(c => c.code === 401 && /Привет, путник!/.test(c.text)), '§17.2 page0 команда 401');
      ok(pg0.commands.some(c => c.code === 355 && /скрипт — не исполняется/i.test(c.text)), '§17.2 page0 команда 355 не исполняется');
      ok(pg0.commands.some(c => c.code === 655 && /скрипт — не исполняется/i.test(c.text)), '§17.2 page0 команда 655 не исполняется');
      ok(pg0.commands.some(c => c.code === 111 && /Если скрипт — не исполняется/i.test(c.text)), '§17.2 page0 ветвление 111 (скрипт) не исполняется');
      ok(pg0.commands.some(c => c.code === 121 && c.text === 'Переключатели #1–#1: ВКЛ'), '§17.2 page0 команда 121');
      ok(pg0.commands.some(c => c.code === 122 && c.text === 'Переменные #1–#1: = 5'), '§17.2 page0 команда 122');
      ok(pg0.commands.some(c => c.code === 126 && c.text === 'Предмет #1: + 2'), '§17.2 page0 команда 126');
      ok(pg0.commands.some(c => c.code === 117 && /Вызвать общее событие #1/.test(c.text)), '§17.2 page0 команда 117');
      ok(pg0.commands.some(c => c.code === 999 && c.text === 'команда #999'), '§17.2 page0 неизвестный код → команда #999');

      const pg1 = ev.children.pages[1];
      eq(pg1.index, 1, '§17.2 page1 index 1');
      eq(pg1.isActive, false, '§17.2 page1 isActive false');
      eq(pg1.conditionsMet, false, '§17.2 page1 conditionsMet false');
      eq(pg1.conditions.length, 2, '§17.2 page1 условий 2 (AND)');
      eq(pg1.conditions[0].type, 'switch', '§17.2 page1 c1 type switch');
      eq(pg1.conditions[0].idRef, 2, '§17.2 page1 c1 idRef 2');
      eq(pg1.conditions[0].name, 'Дверь', '§17.2 page1 c1 name Дверь');
      eq(pg1.conditions[0].operator, 'on', '§17.2 page1 c1 operator on');
      eq(pg1.conditions[0].current, false, '§17.2 page1 c1 current false');
      eq(pg1.conditions[0].met, false, '§17.2 page1 c1 met false');
      eq(pg1.conditions[0].activatable, true, '§17.2 page1 c1 activatable');
      eq(pg1.conditions[0].action.act, 'switch.set', '§17.2 page1 c1 action switch.set');
      eq(pg1.conditions[0].action.args.id, 2, '§17.2 page1 c1 action id 2');
      eq(pg1.conditions[0].action.args.v, true, '§17.2 page1 c1 action v true');
      eq(pg1.conditions[1].type, 'variable', '§17.2 page1 c2 type variable');
      eq(pg1.conditions[1].idRef, 1, '§17.2 page1 c2 idRef 1');
      eq(pg1.conditions[1].name, 'Очки', '§17.2 page1 c2 name Очки');
      eq(pg1.conditions[1].operator, 'gte', '§17.2 page1 c2 operator gte');
      deepEq(pg1.conditions[1].required, { min: 3 }, '§17.2 page1 c2 required.min 3');
      eq(pg1.conditions[1].current, 2, '§17.2 page1 c2 current 2');
      eq(pg1.conditions[1].met, false, '§17.2 page1 c2 met false');
      eq(pg1.conditions[1].activatable, true, '§17.2 page1 c2 activatable');
      eq(pg1.conditions[1].action.act, 'var.set', '§17.2 page1 c2 action var.set');
      eq(pg1.conditions[1].action.args.id, 1, '§17.2 page1 c2 action id 1');
      eq(pg1.conditions[1].action.args.v, 3, '§17.2 page1 c2 action v 3');
      eq(pg1.trigger, 1, '§17.2 page1 trigger 1');
      eq(pg1.triggerName, 'игрок', '§17.2 page1 triggerName игрок');
      eq(pg1.moveType, 2, '§17.2 page1 moveType 2');
      eq(pg1.moveTypeName, 'по маршруту', '§17.2 page1 moveTypeName');
      eq(pg1.image.characterIndex, 1, '§17.2 page1 characterIndex 1');
      eq(pg1.image.direction, 4, '§17.2 page1 direction 4');
      ok(pg1.commands.some(c => c.code === 123 && c.text === 'Самопереключатель B: ВКЛ'), '§17.2 page1 команда 123');

      const pg2 = ev.children.pages[2];
      eq(pg2.index, 2, '§17.2 page2 index 2');
      eq(pg2.isActive, false, '§17.2 page2 isActive false');
      eq(pg2.conditionsMet, false, '§17.2 page2 conditionsMet false');
      eq(pg2.conditions.length, 3, '§17.2 page2 условий 3 (AND)');
      const sc1 = pg2.conditions[0];
      eq(sc1.type, 'self_switch', '§17.2 page2 c1 type self_switch');
      eq(sc1.idRef, 1, '§17.2 page2 c1 idRef 1');
      eq(sc1.operator, 'on', '§17.2 page2 c1 operator on');
      deepEq(sc1.required, { value: true, ch: 'B' }, '§17.2 page2 c1 required ch B');
      eq(sc1.current, false, '§17.2 page2 c1 current false');
      eq(sc1.met, false, '§17.2 page2 c1 met false');
      eq(sc1.activatable, true, '§17.2 page2 c1 activatable');
      eq(sc1.action.act, 'map.eventSelfSwitch', '§17.2 page2 c1 action map.eventSelfSwitch');
      eq(sc1.action.args.id, 1, '§17.2 page2 c1 action id 1');
      eq(sc1.action.args.ch, 'B', '§17.2 page2 c1 action ch B');
      eq(sc1.action.args.v, true, '§17.2 page2 c1 action v true');
      const sc2 = pg2.conditions[1];
      eq(sc2.type, 'item', '§17.2 page2 c2 type item');
      eq(sc2.idRef, 1, '§17.2 page2 c2 idRef 1');
      eq(sc2.name, 'Зелье', '§17.2 page2 c2 name Зелье');
      eq(sc2.operator, 'has', '§17.2 page2 c2 operator has');
      deepEq(sc2.required, { min: 1 }, '§17.2 page2 c2 required.min 1');
      eq(sc2.current, 0, '§17.2 page2 c2 current 0');
      eq(sc2.met, false, '§17.2 page2 c2 met false');
      eq(sc2.action.act, 'item.set', '§17.2 page2 c2 action item.set');
      deepEq(sc2.action.args, { kind: 'item', id: 1, n: 1 }, '§17.2 page2 c2 action args');
      const sc3 = pg2.conditions[2];
      eq(sc3.type, 'actor', '§17.2 page2 c3 type actor');
      eq(sc3.idRef, 1, '§17.2 page2 c3 idRef 1');
      eq(sc3.name, 'Герой', '§17.2 page2 c3 name Герой');
      eq(sc3.operator, 'in_party', '§17.2 page2 c3 operator in_party');
      eq(sc3.current, true, '§17.2 page2 c3 current true');
      eq(sc3.met, true, '§17.2 page2 c3 met true');
      eq(sc3.activatable, true, '§17.2 page2 c3 activatable');
      eq(sc3.action.act, 'actor.party', '§17.2 page2 c3 action actor.party');
      eq(sc3.action.args.id, 1, '§17.2 page2 c3 action args id 1');
      eq(sc3.action.args.inTeam, true, '§17.2 page2 c3 action args inTeam true');
      eq(pg2.triggerName, 'действие', '§17.2 page2 triggerName');
      eq(pg2.stepAnime, true, '§17.2 page2 stepAnime');
      eq(pg2.walkAnime, false, '§17.2 page2 walkAnime');
      eq(pg2.through, true, '§17.2 page2 through');
      eq(pg2.image.characterIndex, 2, '§17.2 page2 characterIndex 2');
      eq(pg2.image.direction, 6, '§17.2 page2 direction 6');
      eq(ev.conditions.length, 5, '§17.2 event conditions = все страницы (5)');
      const evActs = ev.availableActions.map(a => a.act);
      for (const need of ['map.eventStart', 'map.eventSelfSwitch', 'map.eventErase', 'map.eventMove', 'map.tpEvent']) {
        ok(evActs.indexOf(need) >= 0, '§17.2 event availableActions содержит ' + need);
      }
      ok(ev.availableActions.every(a => a.supported === true), '§17.2 действия события на текущей карте supported');

      // Скриптовое событие: условие unknown + require_game_event
      r = await ent('event', 'mapId=1&eventId=3');
      eq(r.json.ok, true, '§17.2 скриптовое событие ok');
      const ev3 = r.json.entity;
      eq(ev3.children.pages[0].conditions.length, 1, '§17.2 скриптовое событие: 1 условие');
      const uc = ev3.children.pages[0].conditions[0];
      eq(uc.type, 'unknown', '§17.2 скриптовое условие type unknown');
      eq(uc.met, null, '§17.2 скриптовое условие met null');
      eq(ev3.children.pages[0].conditionsMet, null, '§17.2 скриптовое событие conditionsMet null');
      eq(uc.activatable, false, '§17.2 скриптовое условие activatable false');
      eq(uc.reason, 'require_game_event', '§17.2 скриптовое условие reason require_game_event');
      eq(uc.action, null, '§17.2 скриптовое условие action null');

      // Событие не на текущей карте: null-состояние, действия недоступны
      r = await ent('event', 'mapId=2&eventId=1');
      eq(r.json.ok, true, '§17.2 событие на другой карте ok');
      const evOff = r.json.entity;
      eq(evOff.name, 'Далёкое', '§17.2 событие map2 name');
      eq(pv(evOff, 'isCurrentMap'), false, '§17.2 событие map2 isCurrentMap false');
      eq(param(evOff, 'activePageIndex'), null, '§17.2 событие map2: activePageIndex отсутствует');
      eq(evOff.children.pages[0].conditionsMet, null, '§17.2 событие map2 page0 conditionsMet null');
      eq(evOff.children.pages[0].isActive, null, '§17.2 событие map2 page0 isActive null');
      eq(evOff.children.pages[1].conditions[0].idRef, 3, '§17.2 событие map2 page1 switch 3');
      eq(evOff.children.pages[1].conditions[0].met, false, '§17.2 событие map2 page1 глобальный switch met false');
      ok(Array.isArray(evOff.warnings) && evOff.warnings.some(w => /не на текущей карте/.test(w)), '§17.2 событие map2 warning не на текущей карте');
      ok(evOff.availableActions.every(a => a.supported === false && a.reason === 'not_current_map'), '§17.2 событие map2 действия недоступны (not_current_map)');

      // preview: пометка «не изменяет игру», 355 не исполняется, активная страница
      r = await insp('preview', E + '&mapId=1&eventId=1');
      eq(r.code, 200, '§17.2 preview 200');
      eq(r.json.ok, true, '§17.2 preview ok');
      eq(r.json.mode, 'preview', '§17.2 preview mode');
      ok(/скрипты не исполняются/i.test(String(r.json.note || '')), '§17.2 preview: скрипты не исполняются');
      ok(/не вносятся|не изменяет/i.test(String(r.json.note || '')), '§17.2 preview: пометка «не изменяет игру»');
      eq(r.json.map.id, 1, '§17.2 preview map.id 1');
      eq(r.json.map.width, 20, '§17.2 preview map.width 20');
      eq(r.json.map.height, 15, '§17.2 preview map.height 15');
      eq(r.json.map.isCurrent, true, '§17.2 preview map.isCurrent true');
      eq(r.json.pages.length, 3, '§17.2 preview pages 3');
      eq(r.json.activePageIndex, 0, '§17.2 preview activePageIndex 0');
      eq(r.json.pages[0].isActive, true, '§17.2 preview pages[0].isActive');
      eq(r.json.pages[1].isActive, false, '§17.2 preview pages[1].isActive');
      eq(r.json.pages[2].isActive, false, '§17.2 preview pages[2].isActive');
      ok(r.json.player && r.json.player.x === 3 && r.json.player.y === 4, '§17.2 preview player {3,4}');
      ok(r.json.live && r.json.live.pageIndex === 0 && r.json.live.x === 5 && r.json.live.y === 4, '§17.2 preview live {page0,x5,y4}');
      eq(r.json.simulation.safeCommandsOnly, true, '§17.2 preview simulation.safeCommandsOnly');
      eq(r.json.simulation.runnable, true, '§17.2 preview simulation.runnable');
      eq(r.json.simulation.act, 'map.eventStart', '§17.2 preview simulation.act');
      ok(r.json.pages[0].commands.some(c => c.code === 355 && /скрипт — не исполняется/i.test(c.text)), '§17.2 preview 355 не исполняется');
      ok(r.json.pages[0].commands.some(c => c.code === 655 && /скрипт — не исполняется/i.test(c.text)), '§17.2 preview 655 не исполняется');

      // Переключение страниц: условия страницы 1 (switch 2 + variable 1 ≥ 3) → активна страница 1
      let a = await act('switch.set', { id: 2, v: true });
      eq(a.json.ok, true, '§17.2 switch.set id2 ok');
      a = await act('var.set', { id: 1, v: 5 });
      eq(a.json.ok, true, '§17.2 var.set id1=5 ok');
      r = await insp('preview', E + '&mapId=1&eventId=1');
      eq(r.json.activePageIndex, 1, '§17.2 preview переключение страниц: activePageIndex 1');
      eq(r.json.pages[1].isActive, true, '§17.2 preview pages[1].isActive true');
      eq(r.json.pages[0].isActive, false, '§17.2 preview pages[0].isActive false');
      eq(r.json.pages[1].conditionsMet, true, '§17.2 preview page1 conditionsMet true');
      r = await ent('event', 'mapId=1&eventId=1');
      eq(r.json.entity.currentState.pageIndex, 1, '§17.2 entity event после условий: pageIndex 1');
      eq(r.json.entity.children.pages[1].isActive, true, '§17.2 entity event page1 isActive true');
      r = await ent('map', 'id=1');
      eq(r.json.entity.children.events.find(x => x.id === 1).activePage, 1, '§17.2 entity map event1 activePage 1');

      // preview не-текущей карты: activePageIndex/live/player null
      resetGame();
      r = await insp('preview', E + '&mapId=2&eventId=1');
      eq(r.json.ok, true, '§17.2 preview map2 ok');
      eq(r.json.activePageIndex, null, '§17.2 preview map2 activePageIndex null');
      eq(r.json.live, null, '§17.2 preview map2 live null');
      eq(r.json.player, null, '§17.2 preview map2 player null');
      eq(r.json.map.isCurrent, false, '§17.2 preview map2 map.isCurrent false');
      eq(r.json.pages[0].conditionsMet, null, '§17.2 preview map2 page0 conditionsMet null');
      eq(r.json.pages[0].isActive, null, '§17.2 preview map2 page0 isActive null');
      eq(r.json.simulation.runnable, false, '§17.2 preview map2 simulation.runnable false');

      // run-event: без confirm — только план; с confirm — только текущая карта
      resetGame();
      const sb = (await get('/api/cheat/history?gameExe=' + encExe)).json.snaps.length;
      hook.acts.length = 0;
      r = await post('/api/inspector/run-event', { gameExe: exe, mapId: 1, eventId: 1 });
      eq(r.json.ok, false, '§17.2 run-event без confirm ok:false');
      eq(r.json.status, 'confirm_required', '§17.2 run-event без confirm confirm_required');
      eq(r.json.dryRun, true, '§17.2 run-event dryRun true');
      ok(Array.isArray(r.json.plan) && r.json.plan.some(p => p.act === 'map.eventStart' && p.args && p.args.id === 1), '§17.2 run-event план map.eventStart id 1');
      eq(hook.acts.length, 0, '§17.2 run-event без confirm не ставит act');
      eq((await get('/api/cheat/history?gameExe=' + encExe)).json.snaps.length, sb, '§17.2 run-event без confirm без снимка');
      r = await post('/api/inspector/run-event', { gameExe: exe, mapId: 2, eventId: 1, confirm: true });
      eq(r.json.ok, false, '§17.2 run-event не текущая карта ok:false');
      eq(r.json.status, 'invalid_input', '§17.2 run-event не текущая карта invalid_input');
      eq(hook.acts.length, 0, '§17.2 run-event не текущая карта без act');
      r = await post('/api/inspector/run-event', { gameExe: exe, mapId: 1, eventId: 2, confirm: true });
      eq(r.code, 200, '§17.2 run-event confirm 200');
      eq(r.json.ok, true, '§17.2 run-event confirm ok');
      eq(r.json.dryRun, false, '§17.2 run-event confirm dryRun false');
      eq(r.json.result.act, 'map.eventStart', '§17.2 run-event result.act');
      eq(r.json.result.ok, true, '§17.2 run-event result.ok');
      eq(r.json.result.result && r.json.result.result.ok, true, '§17.2 run-event result.result.ok');
      eq(r.json.recheck.pageIndex, 0, '§17.2 run-event recheck.pageIndex 0');
      eq(r.json.recheck.x, 8, '§17.2 run-event recheck.x 8');
      eq(r.json.recheck.y, 6, '§17.2 run-event recheck.y 6');
      eq(r.json.recheck.erased, false, '§17.2 run-event recheck.erased false');
      ok(r.json.snapshot && /^sn-/.test(String(r.json.snapshot.id || '')), '§17.2 run-event снимок создан');
      ok(/запуск события #2/.test(String(r.json.snapshot.name || '')), '§17.2 run-event имя снимка');
      ok(hook.acts.some(x => x.act === 'map.eventStart' && x.args.id === 2), '§17.2 хук получил map.eventStart id 2');
      eq((await get('/api/cheat/history?gameExe=' + encExe)).json.snaps.length, sb + 1, '§17.2 run-event создал снимок');
      r = await post('/api/inspector/run-event', { gameExe: exe, mapId: 1, eventId: 99, confirm: true });
      eq(r.json.ok, false, '§17.2 run-event event 99 ok:false');
      eq(r.json.status, 'not_found', '§17.2 run-event event 99 not_found');

      // activate: план → confirm → recheck
      resetGame();
      hook.acts.length = 0;
      const sb2 = (await get('/api/cheat/history?gameExe=' + encExe)).json.snaps.length;
      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c1', 'p1.c2']
      });
      eq(r.json.ok, true, '§17.2 activate план ok');
      eq(r.json.dryRun, true, '§17.2 activate план dryRun true');
      eq(r.json.plan.length, 2, '§17.2 activate план 2');
      eq(r.json.skipped.length, 0, '§17.2 activate план skipped 0');
      const pl1 = r.json.plan.find(x => x.conditionId === 'p1.c1');
      const pl2 = r.json.plan.find(x => x.conditionId === 'p1.c2');
      eq(pl1.act, 'switch.set', '§17.2 plan p1.c1 switch.set');
      deepEq(pl1.args, { id: 2, v: true }, '§17.2 plan p1.c1 args');
      eq(pl1.from, false, '§17.2 plan p1.c1 from false');
      eq(pl1.to, true, '§17.2 plan p1.c1 to true');
      eq(pl2.act, 'var.set', '§17.2 plan p1.c2 var.set');
      deepEq(pl2.args, { id: 1, v: 3 }, '§17.2 plan p1.c2 args');
      eq(pl2.from, 2, '§17.2 plan p1.c2 from 2');
      eq(pl2.to, 3, '§17.2 plan p1.c2 to 3');
      ok(typeof pl1.label === 'string' && pl1.label.length > 0, '§17.2 plan label непустой');
      eq(hook.acts.length, 0, '§17.2 activate план не ставит act');
      eq((await get('/api/cheat/history?gameExe=' + encExe)).json.snaps.length, sb2, '§17.2 activate план без снимка');

      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c1'], confirm: true
      });
      eq(r.json.ok, true, '§17.2 activate confirm p1.c1 ok');
      eq(r.json.dryRun, false, '§17.2 activate confirm dryRun false');
      eq(r.json.applied, 1, '§17.2 activate confirm applied 1');
      eq(r.json.failed, 0, '§17.2 activate confirm failed 0');
      eq(r.json.results[0].act, 'switch.set', '§17.2 activate confirm act switch.set');
      eq(r.json.recheck.metAll, true, '§17.2 activate confirm recheck metAll true');
      eq(r.json.recheck.conditions[0].id, 'p1.c1', '§17.2 activate confirm recheck id');
      eq(r.json.recheck.conditions[0].current, true, '§17.2 activate confirm recheck current true');
      ok(r.json.snapshot && /^Инспектор: /.test(String(r.json.snapshot.name || '')), '§17.2 activate confirm снимок «Инспектор: …»');
      eq(sw(2), true, '§17.2 activate confirm изменил переключатель 2');
      eq((await get('/api/cheat/history?gameExe=' + encExe)).json.snaps.length, sb2 + 1, '§17.2 activate confirm создал снимок');

      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c2'], confirm: true
      });
      eq(r.json.ok, true, '§17.2 activate confirm p1.c2 ok');
      eq(r.json.recheck.metAll, true, '§17.2 activate confirm p1.c2 recheck metAll true');
      eq(vr(1), 3, '§17.2 activate confirm p1.c2 изменил переменную 1');
      r = await ent('event', 'mapId=1&eventId=1');
      eq(r.json.entity.currentState.pageIndex, 1, '§17.2 после обеих активаций активная страница 1');

      // Несработавшая активация (акт вернул {ok:false}, состояние не изменилось) → ok:false
      resetGame();
      hook.failResult = { 'var.set': true };
      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c2'], confirm: true
      });
      hook.failResult = {};
      eq(r.json.ok, false, '§17.2 несработавшая активация ok:false');
      eq(r.json.partial, true, '§17.2 несработавшая активация partial:true');
      eq(r.json.recheck.metAll, false, '§17.2 несработавшая активация recheck.metAll false');
      eq(r.json.recheck.conditions[0].met, false, '§17.2 несработавшая активация recheck met false');
      eq(vr(1), 2, '§17.2 несработавшая активация не изменила переменную');
      ok(r.json.snapshot && /^Инспектор: /.test(String(r.json.snapshot.name || '')), '§17.2 несработавшая активация: снимок создан до изменений');

      // План для self_switch на не-текущей карте → skipped not_current_map
      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'event', mapId: 2, eventId: 1 }, conditionIds: ['p0.c1'], confirm: false
      });
      eq(r.json.ok, true, '§17.2 план map2 ok');
      eq(r.json.plan.length, 0, '§17.2 план map2: self_switch не активируется');
      ok(r.json.skipped.some(s => s.conditionId === 'p0.c1' && s.reason === 'not_current_map'), '§17.2 план map2 skipped not_current_map');
    }

    // ============================================================
    // §17.3 Условия: met true/false, AND, скрипт, не-текущая карта
    // ============================================================
    {
      resetGame();
      // Все условия страниц по текущему состоянию
      let r = await ent('event', 'mapId=1&eventId=1');
      let ev = r.json.entity;
      let pg1 = ev.children.pages[1];
      let pg2 = ev.children.pages[2];
      eq(pg1.conditions[0].met, false, '§17.3 switch 2 выкл → met false');
      eq(pg1.conditions[1].met, false, '§17.3 variable 1=2 < 3 → met false');
      eq(pg1.conditionsMet, false, '§17.3 page1 AND: false && false → false');
      eq(pg2.conditions[0].met, false, '§17.3 self_switch B выкл → met false');
      eq(pg2.conditions[1].met, false, '§17.3 item 1 (0 шт.) → met false');
      eq(pg2.conditions[2].met, true, '§17.3 actor 1 в отряде → met true');
      eq(pg2.conditionsMet, false, '§17.3 page2 AND: false && false && true → false');

      // check: то же через POST /api/inspector/check
      r = await post('/api/inspector/check', {
        gameExe: exe, target: { type: 'event', mapId: 1, eventId: 1 }, conditions: ['p1.c1', 'p2.c3']
      });
      eq(r.json.ok, true, '§17.3 check ok');
      eq(r.json.conditions.length, 2, '§17.3 check вернул 2 условия');
      eq(r.json.metAll, false, '§17.3 check metAll false (AND: false && true)');

      // switch true, variable всё ещё false → AND остаётся false
      await act('switch.set', { id: 2, v: true });
      r = await ent('event', 'mapId=1&eventId=1');
      pg1 = r.json.entity.children.pages[1];
      eq(pg1.conditions[0].met, true, '§17.3 после switch.set switch 2 → met true');
      eq(pg1.conditions[1].met, false, '§17.3 variable ещё false');
      eq(pg1.conditionsMet, false, '§17.3 AND: true && false → false');
      eq(r.json.entity.currentState.pageIndex, 0, '§17.3 активная страница ещё 0');

      // variable 1 = 5 ≥ 3 → оба true (AND), активная страница 1
      await act('var.set', { id: 1, v: 5 });
      r = await ent('event', 'mapId=1&eventId=1');
      ev = r.json.entity;
      pg1 = ev.children.pages[1];
      eq(pg1.conditions[1].current, 5, '§17.3 variable current 5');
      eq(pg1.conditions[1].met, true, '§17.3 variable 5 ≥ 3 → met true');
      eq(pg1.conditionsMet, true, '§17.3 AND: true && true → true');
      eq(pg1.isActive, true, '§17.3 page1 стала активной');
      eq(pv(ev, 'activePageIndex'), 1, '§17.3 activePageIndex 1');

      // actor condition: убрать/вернуть из отряда
      await act('actor.party', { id: 1, inTeam: false });
      r = await ent('event', 'mapId=1&eventId=1');
      pg2 = r.json.entity.children.pages[2];
      eq(pg2.conditions[2].current, false, '§17.3 actor вне отряда → current false');
      eq(pg2.conditions[2].met, false, '§17.3 actor вне отряда → met false');
      eq(pg2.conditionsMet, false, '§17.3 page2 AND с actor false');
      await act('actor.party', { id: 1, inTeam: true });
      r = await ent('event', 'mapId=1&eventId=1');
      eq(r.json.entity.children.pages[2].conditions[2].met, true, '§17.3 actor снова в отряде → met true');

      // self_switch B → met true, но item ещё 0 → AND false; item 1 → все true, страница 2
      await act('map.eventSelfSwitch', { id: 1, ch: 'B', v: true });
      r = await ent('event', 'mapId=1&eventId=1');
      pg2 = r.json.entity.children.pages[2];
      eq(pg2.conditions[0].current, true, '§17.3 self_switch B → current true');
      eq(pg2.conditions[0].met, true, '§17.3 self_switch B → met true');
      eq(pg2.conditions[1].met, false, '§17.3 item ещё 0 → met false');
      eq(pg2.conditionsMet, false, '§17.3 AND: true && false && true → false');
      eq(r.json.entity.currentState.selfSwitches.B, true, '§17.3 currentState.selfSwitches.B true');

      await act('item.set', { kind: 'item', id: 1, n: 1 });
      r = await ent('event', 'mapId=1&eventId=1');
      ev = r.json.entity;
      pg2 = ev.children.pages[2];
      eq(pg2.conditions[1].current, 1, '§17.3 item current 1');
      eq(pg2.conditions[1].met, true, '§17.3 item 1 → met true');
      eq(pg2.conditionsMet, true, '§17.3 page2 AND все true');
      eq(pg2.isActive, true, '§17.3 page2 активна');
      eq(pv(ev, 'activePageIndex'), 2, '§17.3 activePageIndex 2');
      r = await insp('preview', E + '&mapId=1&eventId=1');
      eq(r.json.activePageIndex, 2, '§17.3 preview activePageIndex 2');
      eq(r.json.pages[2].isActive, true, '§17.3 preview page2 isActive');

      // self_switch на НЕтекущей карте → met:null, activatable:false, reason not_current_map
      r = await ent('event', 'mapId=2&eventId=1');
      const offEv = r.json.entity;
      const offSelf = offEv.children.pages[0].conditions[0];
      eq(offSelf.type, 'self_switch', '§17.3 off-map self_switch type');
      eq(offSelf.met, null, '§17.3 off-map self_switch met null');
      eq(offSelf.current, null, '§17.3 off-map self_switch current null');
      eq(offSelf.activatable, false, '§17.3 off-map self_switch activatable false');
      eq(offSelf.reason, 'not_current_map', '§17.3 off-map self_switch reason not_current_map');
      eq(offSelf.action, null, '§17.3 off-map self_switch action null');
      eq(offEv.children.pages[0].conditionsMet, null, '§17.3 off-map page0 conditionsMet null');
      r = await post('/api/inspector/check', { gameExe: exe, target: { type: 'event', mapId: 2, eventId: 1 } });
      eq(r.json.ok, true, '§17.3 check map2 ok');
      eq(r.json.metAll, false, '§17.3 check map2 metAll false');
      ok(r.json.conditions.some(c => c.type === 'self_switch' && c.reason === 'not_current_map'), '§17.3 check map2: self_switch not_current_map');
      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'event', mapId: 2, eventId: 1 }, conditionIds: ['p0.c1']
      });
      eq(r.json.ok, true, '§17.3 activatePlan map2 ok');
      eq(r.json.plan.length, 0, '§17.3 activatePlan map2 plan пуст');
      ok(r.json.skipped.some(s => s.conditionId === 'p0.c1' && s.reason === 'not_current_map'), '§17.3 activatePlan map2 skipped not_current_map');

      // Скриптовое/динамическое условие → activatable:false + reason про игровое событие
      r = await ent('event', 'mapId=1&eventId=3');
      const scriptCond = r.json.entity.children.pages[0].conditions[0];
      eq(scriptCond.type, 'unknown', '§17.3 скрипт type unknown');
      eq(scriptCond.met, null, '§17.3 скрипт met null');
      eq(scriptCond.activatable, false, '§17.3 скрипт activatable false');
      eq(scriptCond.reason, 'require_game_event', '§17.3 скрипт reason require_game_event');
      eq(scriptCond.action, null, '§17.3 скрипт action null');
      eq(r.json.entity.children.pages[0].conditionsMet, null, '§17.3 скрипт conditionsMet null');
      r = await post('/api/inspector/check', { gameExe: exe, target: { type: 'event', mapId: 1, eventId: 3 } });
      eq(r.json.ok, true, '§17.3 check скрипт ok');
      eq(r.json.metAll, false, '§17.3 check скрипт metAll false');
      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'event', mapId: 1, eventId: 3 }, conditionIds: ['p0.c1']
      });
      eq(r.json.plan.length, 0, '§17.3 скриптовое условие не попадает в план');
      ok(r.json.skipped.some(s => s.conditionId === 'p0.c1' && s.reason === 'require_game_event'), '§17.3 скрипт skipped require_game_event');

      // Чистые функции условий: variable ≥/≤/=, switch on/off, self_switch, item, actor, AND
      resetGame();
      const snapLive = snapshotObj();
      snapLive.variables.find(v => v.id === 1).v = 5;
      snapLive.items.find(i => i.id === 1).count = 2;
      snapLive.items.find(i => i.id === 2).count = 0;
      const mapLive = {
        ok: true, mapId: 1, currentMapId: 1, isCurrent: true,
        events: [{ id: 1, x: 5, y: 4, direction: 2, pageIndex: 0, erased: false, selfSwitches: { A: false, B: true, C: false, D: false } }]
      };
      const live = condLib.liveFromSnapshot(snapLive, { mapLive: mapLive });
      const evC = (cond) => condLib.evalCondition(cond, live);
      let c = evC({ type: 'variable', idRef: 1, operator: 'gte', required: { min: 3 } });
      deepEq(c, { current: 5, met: true }, '§17.3 variable 5 ≥ 3 → met true');
      c = evC({ type: 'variable', idRef: 1, operator: 'gte', required: { min: 7 } });
      eq(c.met, false, '§17.3 variable 5 ≥ 7 → met false');
      c = evC({ type: 'variable', idRef: 1, operator: 'lte', required: { value: 5 } });
      eq(c.met, true, '§17.3 variable 5 ≤ 5 → met true');
      c = evC({ type: 'variable', idRef: 1, operator: 'lte', required: { value: 4 } });
      eq(c.met, false, '§17.3 variable 5 ≤ 4 → met false');
      c = evC({ type: 'variable', idRef: 1, operator: 'eq', required: { value: 5 } });
      eq(c.met, true, '§17.3 variable 5 = 5 → met true');
      c = evC({ type: 'variable', idRef: 1, operator: 'eq', required: { value: 4 } });
      eq(c.met, false, '§17.3 variable 5 = 4 → met false');
      c = evC({ type: 'switch', idRef: 4, operator: 'on', required: { value: true } });
      deepEq(c, { current: true, met: true }, '§17.3 switch 4 ВКЛ → met true');
      c = evC({ type: 'switch', idRef: 2, operator: 'on', required: { value: true } });
      deepEq(c, { current: false, met: false }, '§17.3 switch 2 ВКЛ → met false');
      c = evC({ type: 'switch', idRef: 2, operator: 'off', required: { value: false } });
      eq(c.met, true, '§17.3 switch 2 ВЫКЛ → met true');
      c = evC({ type: 'self_switch', idRef: 1, operator: 'on', required: { value: true, ch: 'B' }, raw: { eventId: 1, ch: 'B' } });
      deepEq(c, { current: true, met: true }, '§17.3 self_switch B ВКЛ → met true');
      c = evC({ type: 'self_switch', idRef: 1, operator: 'on', required: { value: true, ch: 'A' }, raw: { eventId: 1, ch: 'A' } });
      deepEq(c, { current: false, met: false }, '§17.3 self_switch A ВЫКЛ → met false');
      c = evC({ type: 'item', idRef: 1, operator: 'has', required: { min: 1 } });
      deepEq(c, { current: 2, met: true }, '§17.3 item 1 (2 шт.) → met true');
      c = evC({ type: 'item', idRef: 2, operator: 'has', required: { min: 1 } });
      deepEq(c, { current: 0, met: false }, '§17.3 item 2 (0 шт.) → met false');
      c = evC({ type: 'actor', idRef: 1, operator: 'in_party', required: { actorId: 1, inParty: true } });
      deepEq(c, { current: true, met: true }, '§17.3 actor 1 в отряде → met true');
      c = evC({ type: 'actor', idRef: 2, operator: 'in_party', required: { actorId: 2, inParty: true } });
      deepEq(c, { current: false, met: false }, '§17.3 actor 2 не в отряде → met false');
      eq(condLib.conditionsMetValue([{ met: true }, { met: false }]), false, '§17.3 conditionsMetValue: true && false → false');
      eq(condLib.conditionsMetValue([{ met: true }, { met: true }]), true, '§17.3 conditionsMetValue: true && true → true');
      eq(condLib.conditionsMetValue([{ met: true }, { met: null }]), null, '§17.3 conditionsMetValue: неизвестное → null');
      eq(condLib.conditionsAllMet([{ met: true }, { met: null }]), false, '§17.3 conditionsAllMet: неизвестное считается невыполненным');
    }

    // ============================================================
    // §17.4 Связи и план активации → чит-действия
    // ============================================================
    {
      resetGame();
      const hasEdge = (g, from, to, kind) => (g.edges || []).some(x => x.from === from && x.to === to && x.kind === kind);
      const nodeOf = (g, key) => (g.nodes || []).find(n => n.key === key) || null;

      // персонаж → навык (uses_skill / learn_requires)
      let r = await rel('actor', 'id=1');
      eq(r.code, 200, '§17.4 relations actor 200');
      eq(r.json.ok, true, '§17.4 relations actor ok');
      eq(r.json.root, 'actor:1', '§17.4 relations actor root');
      ok(nodeOf(r.json, 'actor:1') && nodeOf(r.json, 'actor:1').name === 'Герой', '§17.4 узел actor:1 Герой');
      ok(hasEdge(r.json, 'actor:1', 'skill:1', 'uses_skill'), '§17.4 actor 1 → skill 1 uses_skill');
      ok(hasEdge(r.json, 'actor:1', 'skill:2', 'uses_skill'), '§17.4 actor 1 → skill 2 uses_skill');
      ok(hasEdge(r.json, 'actor:1', 'skill:3', 'learn_requires'), '§17.4 actor 1 → skill 3 learn_requires (класс учит)');
      const lr = r.json.edges.find(e => e.from === 'actor:1' && e.to === 'skill:3' && e.kind === 'learn_requires');
      ok(lr && /10/.test(lr.label), '§17.4 actor→skill learn_requires label с уровнем 10');
      ok(r.json.edges.every(e => e.certainty === 'exact'), '§17.4 actor relations: все рёбра exact');

      // навык → условия изучения (level/learn_requires) + эффекты/учащиеся
      r = await ent('skill', 'id=2');
      eq(r.json.ok, true, '§17.4 entity skill 2 ok');
      const sk2 = r.json.entity;
      eq(sk2.id, 2, '§17.4 skill 2 id');
      eq(sk2.name, 'Огненный шар', '§17.4 skill 2 name');
      eq(sk2.description, 'Пламя', '§17.4 skill 2 description');
      ok(sk2.icon && sk2.icon.index === 64, '§17.4 skill 2 icon 64');
      eq(pv(sk2, 'mpCost'), 10, '§17.4 skill 2 mpCost 10');
      eq(pv(sk2, 'tpCost'), 5, '§17.4 skill 2 tpCost 5');
      eq(pv(sk2, 'stypeName'), 'Магия', '§17.4 skill 2 stypeName Магия');
      eq(pv(sk2, 'damage.formula'), 'a.mat * 3', '§17.4 skill 2 damage.formula');
      eq(pv(sk2, 'damage.critical'), false, '§17.4 skill 2 damage.critical false');
      eq(sk2.children.effects.length, 2, '§17.4 skill 2 effects 2');
      eq(sk2.children.effects[0].code, 21, '§17.4 skill 2 effect[0] code 21');
      eq(sk2.children.effects[0].text, 'Наложить состояние #1', '§17.4 skill 2 effect[0] text');
      eq(sk2.children.effects[1].code, 22, '§17.4 skill 2 effect[1] code 22');
      eq(sk2.children.effects[1].text, 'Снять состояние #2', '§17.4 skill 2 effect[1] text');
      eq(sk2.children.learners.length, 2, '§17.4 skill 2 learners 2 (классы)');
      const lc1 = sk2.children.learners.find(l => l.classId === 1);
      const lc2 = sk2.children.learners.find(l => l.classId === 2);
      ok(lc1 && lc1.level === 5 && lc1.via === 'learning' && lc1.name === 'Воин', '§17.4 skill 2 learners: класс 1 уровень 5');
      ok(lc2 && lc2.level === 1 && lc2.via === 'learning' && lc2.name === 'Маг', '§17.4 skill 2 learners: класс 2 уровень 1');
      eq(sk2.conditions.length, 2, '§17.4 skill 2 conditions 2 (уровни классов)');
      eq(sk2.conditions[0].type, 'level', '§17.4 skill 2 condition type level');
      eq(sk2.conditions[0].idRef, 1, '§17.4 skill 2 condition idRef класс 1');
      eq(sk2.conditions[0].required.min, 5, '§17.4 skill 2 condition min 5');
      eq(sk2.conditions[0].met, null, '§17.4 skill 2 condition met null');
      eq(sk2.conditions[0].activatable, false, '§17.4 skill 2 condition activatable false');
      eq(sk2.conditions[0].reason, 'not_activatable', '§17.4 skill 2 condition reason not_activatable');
      eq(sk2.conditions[0].source, 'calculated', '§17.4 skill 2 condition source calculated');
      eq(sk2.conditions[1].required.min, 1, '§17.4 skill 2 condition 2 min 1');
      eq(sk2.conditions[1].idRef, 2, '§17.4 skill 2 condition 2 idRef класс 2');
      ok(Array.isArray(sk2.currentState.learnedBy) && sk2.currentState.learnedBy.indexOf(1) >= 0 && sk2.currentState.learnedBy.indexOf(2) >= 0, '§17.4 skill 2 learnedBy [1,2]');
      eq(sk2.source.static, 'game', '§17.4 skill 2 source.static game');
      const sk2Acts = sk2.availableActions.map(a => a.act);
      ok(sk2Acts.indexOf('skill.learn') >= 0 && sk2Acts.indexOf('skill.forget') >= 0, '§17.4 skill 2 availableActions learn/forget');

      r = await ent('skill', 'id=1');
      eq(r.json.ok, true, '§17.4 entity skill 1 ok');
      const sk1 = r.json.entity;
      eq(sk1.conditions.length, 1, '§17.4 skill 1 conditions 1');
      eq(sk1.conditions[0].idRef, 1, '§17.4 skill 1 condition idRef класс 1');
      eq(sk1.conditions[0].required.min, 1, '§17.4 skill 1 condition min 1');
      eq(sk1.conditions[0].activatable, false, '§17.4 skill 1 condition activatable false');
      eq(sk1.conditions[0].reason, 'not_activatable', '§17.4 skill 1 condition reason');
      eq(sk1.children.learners.length, 1, '§17.4 skill 1 learners 1');
      eq(sk1.children.learners[0].classId, 1, '§17.4 skill 1 learner класс 1');
      ok(Array.isArray(sk1.currentState.learnedBy) && sk1.currentState.learnedBy.indexOf(1) >= 0, '§17.4 skill 1 learnedBy содержит 1');

      r = await rel('skill', 'id=2');
      eq(r.json.ok, true, '§17.4 relations skill 2 ok');
      eq(r.json.root, 'skill:2', '§17.4 relations skill 2 root');
      ok(hasEdge(r.json, 'class:1', 'skill:2', 'teaches'), '§17.4 class 1 → skill 2 teaches');
      ok(hasEdge(r.json, 'class:2', 'skill:2', 'teaches'), '§17.4 class 2 → skill 2 teaches');
      ok(hasEdge(r.json, 'skill:2', 'state:1', 'adds_state'), '§17.4 skill 2 → state 1 adds_state');
      ok(hasEdge(r.json, 'actor:1', 'skill:2', 'uses_skill'), '§17.4 actor 1 → skill 2 uses_skill (relations)');
      ok(hasEdge(r.json, 'actor:2', 'skill:2', 'uses_skill'), '§17.4 actor 2 → skill 2 uses_skill (relations)');
      const teach1 = r.json.edges.find(e => e.from === 'class:1' && e.to === 'skill:2' && e.kind === 'teaches');
      ok(teach1 && /5/.test(teach1.label), '§17.4 teaches label уровень 5');
      eq(nodeOf(r.json, 'class:1') && nodeOf(r.json, 'class:1').name, 'Воин', '§17.4 узел class:1 Воин');

      r = await rel('skill', 'id=1');
      eq(r.json.ok, true, '§17.4 relations skill 1 ok');
      ok(hasEdge(r.json, 'class:1', 'skill:1', 'teaches'), '§17.4 class 1 → skill 1 teaches');
      ok(hasEdge(r.json, 'actor:1', 'skill:1', 'uses_skill'), '§17.4 actor 1 → skill 1 uses_skill');

      // класс → навыки (learnings / traits)
      r = await rel('class', 'id=1');
      eq(r.json.ok, true, '§17.4 relations class 1 ok');
      eq(r.json.root, 'class:1', '§17.4 relations class 1 root');
      ok(hasEdge(r.json, 'class:1', 'skill:1', 'teaches'), '§17.4 class 1 → skill 1 teaches');
      ok(hasEdge(r.json, 'class:1', 'skill:2', 'teaches'), '§17.4 class 1 → skill 2 teaches');
      ok(hasEdge(r.json, 'class:1', 'skill:3', 'teaches'), '§17.4 class 1 → skill 3 teaches (learning/trait)');
      const t3 = r.json.edges.find(e => e.from === 'class:1' && e.to === 'skill:3' && e.kind === 'teaches');
      ok(t3 && /10|особенност/.test(t3.label), '§17.4 class 1 → skill 3 teaches label уровень/особенность');
      eq(nodeOf(r.json, 'skill:1') && nodeOf(r.json, 'skill:1').name, 'Удар', '§17.4 узел skill:1 Удар');

      // событие → переключатель / переменная / предмет / персонаж / общее событие / карта
      r = await rel('event', 'mapId=1&eventId=1');
      eq(r.code, 200, '§17.4 relations event 1 200');
      eq(r.json.ok, true, '§17.4 relations event 1 ok');
      eq(r.json.root, 'event:1:1', '§17.4 relations event 1 root');
      ok(nodeOf(r.json, 'event:1:1') && nodeOf(r.json, 'event:1:1').name === 'НПС' && nodeOf(r.json, 'event:1:1').status === 'active', '§17.4 узел event:1:1 НПС active');
      ok(nodeOf(r.json, 'map:1') && nodeOf(r.json, 'map:1').name === 'Деревня', '§17.4 узел map:1 Деревня');
      ok(nodeOf(r.json, 'switch:2') && nodeOf(r.json, 'switch:2').name === 'Дверь', '§17.4 узел switch:2 Дверь');
      ok(nodeOf(r.json, 'variable:1') && nodeOf(r.json, 'variable:1').name === 'Очки', '§17.4 узел variable:1 Очки');
      ok(nodeOf(r.json, 'item:1') && nodeOf(r.json, 'item:1').name === 'Зелье', '§17.4 узел item:1 Зелье');
      ok(nodeOf(r.json, 'actor:1') && nodeOf(r.json, 'actor:1').name === 'Герой', '§17.4 узел actor:1 Герой');
      ok(nodeOf(r.json, 'common_event:1'), '§17.4 узел common_event:1');
      ok(hasEdge(r.json, 'event:1:1', 'switch:2', 'page_condition'), '§17.4 event → switch 2 page_condition');
      ok(hasEdge(r.json, 'event:1:1', 'switch:1', 'command'), '§17.4 event → switch 1 command (121/111)');
      ok(hasEdge(r.json, 'event:1:1', 'variable:1', 'page_condition'), '§17.4 event → variable 1 page_condition');
      ok(hasEdge(r.json, 'event:1:1', 'variable:1', 'command'), '§17.4 event → variable 1 command (122)');
      ok(hasEdge(r.json, 'event:1:1', 'item:1', 'page_condition'), '§17.4 event → item 1 page_condition');
      ok(hasEdge(r.json, 'event:1:1', 'item:1', 'grants_item'), '§17.4 event → item 1 grants_item (126)');
      ok(hasEdge(r.json, 'event:1:1', 'actor:1', 'page_condition'), '§17.4 event → actor 1 page_condition');
      ok(hasEdge(r.json, 'event:1:1', 'map:1', 'on_map'), '§17.4 event → map 1 on_map');
      const ceEdge = r.json.edges.find(e => e.from === 'event:1:1' && e.to === 'common_event:1' && e.kind === 'command');
      ok(ceEdge && /общего события/.test(ceEdge.label), '§17.4 event → common_event 1 command (117)');
      ok(r.json.edges.every(e => e.certainty === 'exact'), '§17.4 event relations: все рёбра exact');

      r = await rel('event', 'mapId=1&eventId=2');
      eq(r.json.ok, true, '§17.4 relations event 2 ok');
      ok(hasEdge(r.json, 'event:1:2', 'switch:3', 'command'), '§17.4 event 2 → switch 3 command (121)');
      ok(hasEdge(r.json, 'event:1:2', 'item:2', 'grants_item'), '§17.4 event 2 → item 2 grants_item (126)');
      ok(hasEdge(r.json, 'event:1:2', 'item:2', 'page_condition'), '§17.4 event 2 → item 2 page_condition');
      ok(hasEdge(r.json, 'event:1:2', 'actor:2', 'command'), '§17.4 event 2 → actor 2 command (129)');
      ok(hasEdge(r.json, 'event:1:2', 'skill:3', 'command'), '§17.4 event 2 → skill 3 command (318)');
      ok(hasEdge(r.json, 'event:1:2', 'map:2', 'command'), '§17.4 event 2 → map 2 command (201)');
      ok(hasEdge(r.json, 'event:1:2', 'map:1', 'on_map'), '§17.4 event 2 → map 1 on_map');
      eq(nodeOf(r.json, 'event:1:2') && nodeOf(r.json, 'event:1:2').name, 'Сундук', '§17.4 узел event:1:2 Сундук');

      // карта → события
      r = await rel('map', 'id=1');
      eq(r.json.ok, true, '§17.4 relations map 1 ok');
      eq(r.json.root, 'map:1', '§17.4 relations map 1 root');
      for (const eid of [1, 2, 3]) {
        ok(hasEdge(r.json, 'map:1', 'event:1:' + eid, 'on_map'), '§17.4 map 1 → event:1:' + eid + ' on_map');
      }
      eq(nodeOf(r.json, 'event:1:2') && nodeOf(r.json, 'event:1:2').name, 'Сундук', '§17.4 map relations: узел event:1:2');
      eq(nodeOf(r.json, 'event:1:3') && nodeOf(r.json, 'event:1:3').name, 'Скрипт', '§17.4 map relations: узел event:1:3');

      // переключатель/переменная ↔ события (обратный индекс)
      r = await rel('switch', 'id=2');
      eq(r.json.ok, true, '§17.4 relations switch 2 ok');
      eq(r.json.root, 'switch:2', '§17.4 relations switch 2 root');
      ok(nodeOf(r.json, 'switch:2') && nodeOf(r.json, 'switch:2').name === 'Дверь', '§17.4 switch 2 node');
      ok(hasEdge(r.json, 'event:1:1', 'switch:2', 'page_condition'), '§17.4 switch 2 ← event 1:1 page_condition');
      eq(nodeOf(r.json, 'event:1:1') && nodeOf(r.json, 'event:1:1').name, 'НПС', '§17.4 switch 2 → узел event:1:1');

      r = await rel('switch', 'id=3');
      eq(r.json.ok, true, '§17.4 relations switch 3 ok');
      ok(hasEdge(r.json, 'event:1:2', 'switch:3', 'command'), '§17.4 switch 3 ← event 1:2 command');
      ok(hasEdge(r.json, 'event:2:1', 'switch:3', 'page_condition'), '§17.4 switch 3 ← event 2:1 page_condition (не текущая карта)');
      const offEventNode = nodeOf(r.json, 'event:2:1');
      ok(offEventNode && offEventNode.mapId === 2 && offEventNode.name === 'Далёкое', '§17.4 узел event:2:1 с mapId 2');
      const sw3cmd = r.json.edges.find(e => e.from === 'event:1:2' && e.to === 'switch:3' && e.kind === 'command');
      ok(sw3cmd && /121/.test(sw3cmd.label), '§17.4 switch 3 command label #121');

      r = await rel('variable', 'id=1');
      eq(r.json.ok, true, '§17.4 relations variable 1 ok');
      eq(r.json.root, 'variable:1', '§17.4 relations variable 1 root');
      ok(nodeOf(r.json, 'variable:1') && nodeOf(r.json, 'variable:1').name === 'Очки', '§17.4 variable 1 node');
      ok(hasEdge(r.json, 'event:1:1', 'variable:1', 'page_condition'), '§17.4 variable 1 ← page_condition');
      ok(hasEdge(r.json, 'event:1:1', 'variable:1', 'command'), '§17.4 variable 1 ← command');

      // условие → чит-действие: план активации event 1 (switch/var/self_switch/item/actor)
      r = await post('/api/inspector/activate', {
        gameExe: exe,
        target: { type: 'event', mapId: 1, eventId: 1 },
        conditionIds: ['p1.c1', 'p1.c2', 'p2.c1', 'p2.c2', 'p2.c3']
      });
      eq(r.json.ok, true, '§17.4 plan event1 ok');
      eq(r.json.dryRun, true, '§17.4 plan event1 dryRun');
      eq(r.json.plan.length, 5, '§17.4 plan event1: 5 действий');
      eq(r.json.skipped.length, 0, '§17.4 plan event1 skipped 0');
      const planBy = (id) => r.json.plan.find(x => x.conditionId === id);
      let p = planBy('p1.c1');
      eq(p && p.act, 'switch.set', '§17.4 plan p1.c1 act switch.set');
      deepEq(p && p.args, { id: 2, v: true }, '§17.4 plan p1.c1 args switch.set {id:2,v:true}');
      p = planBy('p1.c2');
      eq(p && p.act, 'var.set', '§17.4 plan p1.c2 act var.set');
      deepEq(p && p.args, { id: 1, v: 3 }, '§17.4 plan p1.c2 args var.set {id:1,v:3}');
      p = planBy('p2.c1');
      eq(p && p.act, 'map.eventSelfSwitch', '§17.4 plan p2.c1 act map.eventSelfSwitch');
      deepEq(p && p.args, { id: 1, ch: 'B', v: true }, '§17.4 plan p2.c1 args map.eventSelfSwitch {id:1,ch:B,v:true}');
      p = planBy('p2.c2');
      eq(p && p.act, 'item.set', '§17.4 plan p2.c2 act item.set');
      deepEq(p && p.args, { kind: 'item', id: 1, n: 1 }, '§17.4 plan p2.c2 args item.set {kind:item,id:1,n:1}');
      p = planBy('p2.c3');
      eq(p && p.act, 'actor.party', '§17.4 plan p2.c3 act actor.party');
      deepEq(p && p.args, { id: 1, inTeam: true }, '§17.4 plan p2.c3 args actor.party {id:1,inTeam:true}');
      ok(r.json.plan.every(x => typeof x.label === 'string' && x.label.length > 0), '§17.4 plan event1: у всех действий есть label');

      // условие уровня персонажа → actor.set
      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'actor', id: 1 }, conditionIds: ['c3']
      });
      eq(r.json.ok, true, '§17.4 plan actor ok');
      eq(r.json.plan.length, 1, '§17.4 plan actor: 1 действие');
      eq(r.json.plan[0].act, 'actor.set', '§17.4 plan actor c3 act actor.set');
      deepEq(r.json.plan[0].args, { id: 1, field: 'level', v: 10, level: 10 }, '§17.4 plan actor c3 args');
      eq(r.json.plan[0].from, 3, '§17.4 plan actor c3 from 3');
      eq(r.json.plan[0].to, 10, '§17.4 plan actor c3 to 10');

      // общее событие с авто-триггером по переключателю → switch.set
      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'common_event', id: 2 }, conditionIds: ['c1']
      });
      eq(r.json.ok, true, '§17.4 plan common_event ok');
      eq(r.json.plan.length, 1, '§17.4 plan common_event: 1 действие');
      eq(r.json.plan[0].act, 'switch.set', '§17.4 plan common_event act switch.set');
      deepEq(r.json.plan[0].args, { id: 1, v: true }, '§17.4 plan common_event args {id:1,v:true}');
      eq(r.json.plan[0].from, false, '§17.4 plan common_event from false');

      // навык: условие изучения не активируется (not_activatable) — в skipped
      r = await post('/api/inspector/activate', {
        gameExe: exe, target: { type: 'skill', id: 1 }, conditionIds: ['c1']
      });
      eq(r.json.ok, true, '§17.4 plan skill ok');
      eq(r.json.plan.length, 0, '§17.4 plan skill: условие не активируется');
      ok(r.json.skipped.some(s => s.conditionId === 'c1' && s.reason === 'not_activatable'), '§17.4 plan skill skipped not_activatable');
    }
  } finally {
    stop = true;
    try { await hookLoop; } catch (e) { /* noop */ }
    await new Promise(res => { try { app.server.close(res); } catch (e) { res(); } });
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
  }

  if (failures.length) {
    console.error('inspector-matrix-087.test.js: FAIL (' + failures.length + ' из ' + checks + ' проверок)');
    for (const f of failures) console.error('  - ' + f);
    process.exit(1);
  }
  console.log('inspector-matrix-087.test.js: ok (' + checks + ' проверок)');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
