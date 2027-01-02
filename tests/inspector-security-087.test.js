'use strict';
// ============================================================
// 0.87 — независимые тесты безопасности инспектора (HTTP-уровень, §17.5).
//
// Реальный сервер createApp на эфемерном порту, временные каталоги,
// фейковый MV-хук: опрашивает GET /api/game/commands (poll → sent),
// отвечает на snapshotCode / inspectCode('actor'|'mapLive') фикстурами,
// исполняет штатные act-коды над фейковым состоянием игры и шлёт
// POST /api/game/commands/result (как настоящий хук: результат акта —
// объект {ok,...} внутри ok:true, ошибка JS — ok:false).
//
// Проверяется:
//   1) предпросмотр/сущность НЕ исполняют скрипты (355/655/111-script),
//      команды в очередь игры не ставятся, состояние игры не меняется;
//   2) activate / run-event без confirm:true — только план (ни снимка,
//      ни act-действий), с confirm:true — снимок, штатные act-коды,
//      перепроверка (recheck), частичная ошибка → ok:false, partial:true;
//      ошибка акта в виде result-объекта {ok:false} (как шлёт MV-хук)
//      должна считаться ошибкой выполнения;
//   3) валидация: неверные id (0, -1, 'abc', дробные, >9999) → 400,
//      чужой type → 400, event без mapId → 400, несуществующий map/event
//      → not_found (не падение), битый MapNNN.json → warnings (не краш),
//      тело >256 КБ → 413 too_large, игра не подключена → не 500;
//   4) токен моста X-OT-Hook: после верификации body-эндпоинты без
//      заголовка (в т.ч. без gameExe) → 403; неизвестный id результата →
//      404; чужой gameExe → 409.
//
// Только stdlib Node; без сети и без реальных игр.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-inspsec087-'));

// ------------------------------------------------------------
// Фикстуры статики MV: <gameDir>/data/*.json + www/js/rpg_objects.js
// (последний нужен серверу для определения движка mv).
// ------------------------------------------------------------
function writeFixtures(gameDir, opts) {
  const o = opts || {};
  const dataDir = path.join(gameDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(gameDir, 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'www', 'js', 'rpg_objects.js'), '// mv marker');
  try { fs.writeFileSync(path.join(gameDir, 'www', 'index.html'), '<html><body></body></html>'); } catch (e) {}
  const wj = (name, obj) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(obj));

  wj('System.json', {
    terms: { params: ['Макс. HP', 'Макс. MP', 'Атака', 'Защита', 'Мат. атака', 'Мат. защита', 'Ловкость', 'Удача'] },
    switches: ['', 'Сюжет', 'Дверь', 'Секрет'],
    variables: ['', 'Очки', 'Глава', 'Счётчик'],
    equipTypes: ['', 'Оружие', 'Щит'],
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
    }
  ]);
  wj('Classes.json', [null,
    {
      id: 1, name: 'Воин', expParams: [30, 20, 30, 30],
      learnings: [{ level: 1, skillId: 1, note: '' }, { level: 5, skillId: 2, note: 'огонь' }],
      traits: []
    },
    { id: 2, name: 'Маг', expParams: [30, 20, 30, 30], learnings: [], traits: [] }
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
      effects: [{ code: 21, dataId: 1, value1: 1, value2: 0 }, { code: 22, dataId: 2, value1: 1, value2: 0 }],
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
      traits: [{ code: 13, dataId: 1, value: 0.5 }]
    },
    {
      id: 2, name: 'Защита', description: '', iconIndex: 3,
      restriction: 0, priority: 0, minTurns: 1, maxTurns: 3, autoRemovalTiming: 0,
      removeAtBattleEnd: true, removeByDamage: false, removeByWalking: false,
      chanceByDamage: 0, stepsToRemove: 0, motion: 0, traits: []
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
    }
  ]);
  wj('Weapons.json', [null,
    {
      id: 1, name: 'Меч', description: '', iconIndex: 90, price: 300, wtypeId: 1, etypeId: 1,
      params: [100, 0, 10, 0, 0, 0, 0, 0],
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
    }
  ]);
  wj('CommonEvents.json', [null,
    {
      id: 1, name: 'Приветствие', trigger: 0, switchId: 0,
      list: [{ code: 101, indent: 0, parameters: ['', 0, 0, 2] }, { code: 401, indent: 0, parameters: ['Привет'] }, { code: 0, indent: 0, parameters: [] }]
    },
    {
      id: 2, name: 'Автозапуск', trigger: 1, switchId: 1,
      list: [{ code: 121, indent: 0, parameters: [1, 1, 0] }, { code: 0, indent: 0, parameters: [] }]
    }
  ]);
  wj('MapInfos.json', [null,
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
              { code: 111, indent: 0, parameters: [12, 0, 0, 0, 0] },
              { code: 355, indent: 0, parameters: ['$gameVariables.setValue(2, 99);'] },
              { code: 655, indent: 0, parameters: ['$gameVariables.setValue(3, 123);'] },
              { code: 0, indent: 0, parameters: [] }
            ]
          },
          {
            conditions: condBase({ switch1Valid: true, switch1Id: 2, variableValid: true, variableId: 1, variableValue: 3 }),
            trigger: 1, moveType: 2, priorityType: 1,
            directionFix: false, stepAnime: false, walkAnime: true, through: false,
            image: { characterName: 'People1', characterIndex: 1, direction: 4, pattern: 0, tileId: 0 },
            list: [
              { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
              { code: 401, indent: 0, parameters: ['Секрет открыт'] },
              { code: 0, indent: 0, parameters: [] }
            ]
          },
          {
            conditions: condBase({ scriptValid: true, script: 'test_script()' }),
            trigger: 0, moveType: 0, priorityType: 1,
            directionFix: false, stepAnime: false, walkAnime: true, through: false,
            image: { characterName: 'People1', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
            list: [{ code: 121, indent: 0, parameters: [3, 3, 0] }, { code: 0, indent: 0, parameters: [] }]
          }
        ]
      },
      {
        id: 2, name: 'Сундук', x: 8, y: 6,
        pages: [{
          conditions: condBase({ itemValid: true, itemId: 1 }),
          trigger: 0, moveType: 0, priorityType: 0,
          directionFix: false, stepAnime: false, walkAnime: true, through: false,
          image: { characterName: 'Chest', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
          list: [
            { code: 126, indent: 0, parameters: [1, 0, 0, 1] },
            { code: 123, indent: 0, parameters: ['A', 0] },
            { code: 0, indent: 0, parameters: [] }
          ]
        }]
      },
      {
        id: 3, name: 'Скрипт', x: 2, y: 2,
        pages: [{
          conditions: condBase({ scriptValid: true, script: 'evil()' }),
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
        pages: [{
          conditions: condBase({ switch1Valid: true, switch1Id: 2, selfSwitchValid: true, selfSwitchCh: 'A' }),
          trigger: 0, moveType: 0, priorityType: 1,
          directionFix: false, stepAnime: false, walkAnime: true, through: false,
          image: { characterName: '', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
          list: [
            { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
            { code: 401, indent: 0, parameters: ['Далеко'] },
            { code: 0, indent: 0, parameters: [] }
          ]
        }]
      }
    ]
  });
  if (o.brokenMap3) {
    // Битый Map003.json: сущность карты 3 должна дать warnings, а не краш.
    fs.writeFileSync(path.join(dataDir, 'Map003.json'), '{"width": 10, "events": [ THIS IS NOT JSON');
  }
}

const gameDir = path.join(tmp, 'GameMV');
writeFixtures(gameDir, { brokenMap3: true });
const exe = path.join(gameDir, 'Game.exe');
fs.writeFileSync(exe, 'x');

// Вторая MV-игра с тем же движком, но БЕЗ хука (проверка «игра не подключена»).
const noHookDir = path.join(tmp, 'NoHookGame');
writeFixtures(noHookDir, {});
const noHookExe = path.join(noHookDir, 'Game.exe');
fs.writeFileSync(noHookExe, 'x');

const tokenExe = path.join(tmp, 'TokenGame', 'Game.exe');
fs.mkdirSync(path.dirname(tokenExe), { recursive: true });
fs.writeFileSync(tokenExe, 'x');
const otherExe = path.join(tmp, 'OtherGame', 'Game.exe');
fs.mkdirSync(path.dirname(otherExe), { recursive: true });
fs.writeFileSync(otherExe, 'x');

// ------------------------------------------------------------
// Фейковое состояние MV-игры (снимок + inspectCode + act-коды).
// ------------------------------------------------------------
const skillDefs = {
  1: { name: 'Удар', mpCost: 5, tpCost: 0, stypeId: 2 },
  2: { name: 'Огненный шар', mpCost: 10, tpCost: 5, stypeId: 1 },
  3: { name: 'Лечение', mpCost: 8, tpCost: 0, stypeId: 1 }
};
let game;
function resetGame() {
  game = {
    mapId: 1, mapName: 'Деревня', mapW: 20, mapH: 15, gold: 500, player: { x: 3, y: 4 },
    switches: [
      { id: 1, name: 'Сюжет', v: false },
      { id: 2, name: 'Дверь', v: false },
      { id: 3, name: 'Секрет', v: false }
    ],
    variables: [
      { id: 1, name: 'Очки', v: 2 },
      { id: 2, name: 'Глава', v: 1 },
      { id: 3, name: 'Счётчик', v: 0 }
    ],
    items: [{ id: 1, name: 'Зелье', count: 0 }, { id: 2, name: 'Бомба', count: 1 }],
    weapons: [{ id: 1, name: 'Меч', count: 1 }],
    armors: [{ id: 1, name: 'Щит', count: 1 }],
    actors: [
      {
        id: 1, name: 'Герой', classId: 1, className: 'Воин', level: 3, exp: 100,
        hp: 80, mhp: 120, mp: 20, mmp: 30, tp: 10, mtp: 100, inParty: true,
        params: [
          { i: 0, value: 120, base: 100, plus: 20, buffRate: 1 },
          { i: 1, value: 30, base: 25, plus: 5, buffRate: 1 },
          { i: 2, value: 20, base: 20, plus: 0, buffRate: 1 },
          { i: 3, value: 15, base: 15, plus: 0, buffRate: 1 },
          { i: 4, value: 10, base: 10, plus: 0, buffRate: 1 },
          { i: 5, value: 8, base: 8, plus: 0, buffRate: 1 },
          { i: 6, value: 12, base: 12, plus: 0, buffRate: 1 },
          { i: 7, value: 9, base: 9, plus: 0, buffRate: 1 }
        ],
        skills: [{ id: 1, name: 'Удар' }],
        states: [{ id: 1, name: 'Отравление', turns: 3 }],
        equips: [
          { slot: 0, kind: 'weapon', equipId: 1, name: 'Меч' },
          { slot: 1, kind: 'armor', equipId: 0, name: '' }
        ]
      },
      {
        id: 2, name: 'Маг', classId: 2, className: 'Маг', level: 5, exp: 300,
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
        skills: [],
        states: [],
        equips: [
          { slot: 0, kind: '', equipId: 0, name: '' },
          { slot: 1, kind: '', equipId: 0, name: '' }
        ]
      }
    ],
    selfSwitches: {
      1: { A: false, B: false, C: false, D: false },
      2: { A: false, B: false, C: false, D: false },
      3: { A: false, B: false, C: false, D: false }
    },
    events: [
      { id: 1, name: 'НПС', x: 5, y: 4, direction: 2, pageIndex: 0, erased: false },
      { id: 2, name: 'Сундук', x: 8, y: 6, direction: 2, pageIndex: 0, erased: false },
      { id: 3, name: 'Скрипт', x: 2, y: 2, direction: 2, pageIndex: 0, erased: false }
    ]
  };
}
resetGame();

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
    commonEvents: [{ id: 1, name: 'Приветствие', len: 3 }],
    maps: [{ id: 1, name: 'Деревня' }, { id: 2, name: 'Пещера' }]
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
      pageIndex: e.pageIndex, erased: e.erased,
      selfSwitches: Object.assign({}, game.selfSwitches[e.id] || { A: false, B: false, C: false, D: false })
    }))
  };
}
function actorInspectObj(id) {
  const a = game.actors.find(x => x.id === Number(id));
  if (!a) return { ok: false, error: 'actor not found' };
  return {
    ok: true, id: a.id, name: a.name, nickname: '', profile: a.name === 'Герой' ? 'Описание героя' : '',
    classId: a.classId, className: a.className, level: a.level, exp: a.exp, nextExp: 250,
    hp: a.hp, mhp: a.mhp, mp: a.mp, mmp: a.mmp, tp: a.tp, mtp: a.mtp, inParty: a.inParty,
    params: a.params.map(p => ({ i: p.i, value: p.value, base: p.base, plus: p.plus, buffRate: p.buffRate })),
    skills: a.skills.map(s => {
      const d = skillDefs[s.id] || {};
      return { id: s.id, name: s.name, mpCost: d.mpCost, tpCost: d.tpCost, stypeId: d.stypeId, stypeName: d.stypeId === 1 ? 'Магия' : 'Бой', learned: true, usable: true };
    }),
    states: a.states.map(s => ({ id: s.id, name: s.name, iconIndex: s.id === 1 ? 2 : 3, turns: s.turns === undefined ? null : s.turns, active: true })),
    equips: a.equips.map(e => ({ slot: e.slot, slotName: e.kind === 'weapon' ? 'Оружие' : (e.kind === 'armor' ? 'Щит' : ''), kind: e.kind, equipId: e.equipId, name: e.name })),
    learnable: [{ skillId: 1, level: 1, learned: a.skills.some(x => x.id === 1) }, { skillId: 2, level: 5, learned: a.skills.some(x => x.id === 2) }]
  };
}

// ------------------------------------------------------------
// HTTP helper + createApp на эфемерном порту.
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

// ------------------------------------------------------------
// Мягкие проверки: не обрываемся на первом найденном расхождении,
// в конце печатаем все и выходим с кодом 1 (совместимо с run-all.js).
// ------------------------------------------------------------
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

// ------------------------------------------------------------
// Классификация кода из eval-очереди (как у настоящего MV-хука).
// ------------------------------------------------------------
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

const hook = {
  reads: { snapshot: 0, actor: 0, maplive: 0 },
  acts: [],
  failQueue: {},
  failResult: {}
};
function applyAct(act, args) {
  const a = args || {};
  const failQ = !!hook.failQueue[act];
  const failR = !!hook.failResult[act];
  if (failQ || failR) {
    // Как настоящий MV-хук: акт-код не бросает, а возвращает {ok:false,error};
    // очередь при этом отвечает ok:true с этим объектом в result.
    return { ok: false, error: 'act failed: ' + act };
  }
  if (act === 'switch.set') {
    const sw = game.switches.find(x => x.id === Number(a.id));
    if (!sw) return { ok: false, error: 'нет переключателя' };
    sw.v = toBool(a.v);
    return { ok: true, id: sw.id, v: sw.v };
  }
  if (act === 'var.set') {
    const vr = game.variables.find(x => x.id === Number(a.id));
    if (!vr) return { ok: false, error: 'нет переменной' };
    vr.v = a.v;
    return { ok: true, id: vr.id, v: vr.v };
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
    const ac = game.actors.find(x => x.id === Number(a.id));
    if (!ac) return { ok: false, error: 'нет актёра' };
    const f = String(a.field || '');
    if (f === 'level') ac.level = Math.max(1, Math.floor(Number(a.v) || 1));
    else if (f === 'exp') ac.exp = Math.max(0, Number(a.v) || 0);
    else if (f === 'hp') ac.hp = Math.max(0, Math.floor(Number(a.v) || 0));
    else if (f === 'mp') ac.mp = Math.max(0, Math.floor(Number(a.v) || 0));
    else if (f === 'tp') ac.tp = Math.max(0, Math.floor(Number(a.v) || 0));
    else return { ok: false, error: 'неизвестное поле актёра: ' + f };
    return { ok: true, id: ac.id, field: f, v: a.v };
  }
  if (act === 'skill.learn') {
    const ac = game.actors.find(x => x.id === Number(a.id));
    const d = skillDefs[Number(a.skillId)];
    if (!ac) return { ok: false, error: 'нет актёра' };
    if (!d) return { ok: false, error: 'нет навыка' };
    if (!ac.skills.some(s => s.id === Number(a.skillId))) ac.skills.push({ id: Number(a.skillId), name: d.name });
    return { ok: true, skillId: Number(a.skillId), learned: true, skills: ac.skills.map(s => s.id) };
  }
  if (act === 'skill.forget') {
    const ac = game.actors.find(x => x.id === Number(a.id));
    if (!ac) return { ok: false, error: 'нет актёра' };
    ac.skills = ac.skills.filter(s => s.id !== Number(a.skillId));
    return { ok: true, skillId: Number(a.skillId), learned: false, skills: ac.skills.map(s => s.id) };
  }
  if (act === 'state.add') {
    const ac = game.actors.find(x => x.id === Number(a.id));
    if (!ac) return { ok: false, error: 'нет актёра' };
    const names = { 1: 'Отравление', 2: 'Защита' };
    const sid = Number(a.stateId);
    if (!names[sid]) return { ok: false, error: 'нет состояния' };
    if (!ac.states.some(s => s.id === sid)) {
      const entry = { id: sid, name: names[sid] };
      if (a.turns !== undefined && a.turns !== null && Number(a.turns) > 0) entry.turns = Number(a.turns);
      ac.states.push(entry);
    }
    return { ok: true, stateId: sid, active: true };
  }
  if (act === 'state.remove') {
    const ac = game.actors.find(x => x.id === Number(a.id));
    if (!ac) return { ok: false, error: 'нет актёра' };
    const sid = Number(a.stateId);
    ac.states = ac.states.filter(s => s.id !== sid);
    return { ok: true, stateId: sid, active: false };
  }
  if (act === 'equip.set') {
    const ac = game.actors.find(x => x.id === Number(a.id));
    if (!ac) return { ok: false, error: 'нет актёра' };
    const slot = Number(a.slot);
    if (!Number.isInteger(slot) || slot < 0 || slot >= ac.equips.length) return { ok: false, error: 'слот вне диапазона' };
    const equipId = Number(a.equipId) || 0;
    const kind = a.kind === 'weapon' ? 'weapon' : (a.kind === 'armor' ? 'armor' : (slot === 0 ? 'weapon' : 'armor'));
    if (equipId === 0) {
      ac.equips[slot] = { slot: slot, kind: '', equipId: 0, name: '' };
      return { ok: true, slot: slot, equipId: 0, name: '', equips: ac.equips };
    }
    const table = kind === 'weapon' ? game.weapons : game.armors;
    const it = table.find(x => x.id === equipId);
    if (!it) return { ok: false, error: 'нет записи ' + kind + ' #' + equipId };
    ac.equips[slot] = { slot: slot, kind: kind, equipId: equipId, name: it.name };
    return { ok: true, slot: slot, equipId: equipId, name: it.name, equips: ac.equips };
  }
  if (act === 'actor.party') {
    const ac = game.actors.find(x => x.id === Number(a.id));
    if (!ac) return { ok: false, error: 'нет актёра' };
    ac.inParty = toBool(a.inTeam);
    return { ok: true, id: ac.id, inTeam: ac.inParty };
  }
  if (act === 'actor.recover') {
    const ac = game.actors.find(x => x.id === Number(a.id));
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

function tokenFor(e) {
  const secret = fs.readFileSync(path.join(tmp, 'hook-secret'), 'utf8').trim();
  const norm = String(e || '').trim().toLowerCase().replace(/\//g, '\\');
  return crypto.createHash('sha256').update(secret + '\n' + norm, 'utf8').digest('hex').slice(0, 32);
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
  // 0.93 (SEC-07): Eval Bridge включается явным Developer Mode.
  app.config.set('devMode', true, true);

  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  const encExe = encodeURIComponent(exe);

  // ------------------------------------------------ фейковый MV-хук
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
          const body = hook.failQueue[cls.act || ''] && cls.kind === 'act'
            ? { id: c.id, ok: false, error: 'queue error: ' + cls.act, gameExe: exe }
            : { id: c.id, ok: true, result: result, gameExe: exe };
          await req(port, 'POST', '/api/game/commands/result', body);
        }
      } catch (e) { /* сервер закрыт / таймаут */ }
      await sleep(stop ? 0 : 6);
    }
  })();
  await sleep(40);

  const get = (p, body, headers) => req(port, 'GET', p, body || null, headers);
  const post = (p, body, headers) => req(port, 'POST', p, body, headers);
  const insp = (route, qs) => get('/api/inspector/' + route + '?' + qs);
  const E = 'gameExe=' + encExe;
  const snaps = async () => {
    const r = await get('/api/cheat/history?gameExe=' + encExe);
    return (r.json && Array.isArray(r.json.snaps)) ? r.json.snaps : [];
  };

  try {
    // ============================================================
    // 1. §17.5: предпросмотр и сущности НЕ исполняют скрипты
    // ============================================================
    {
      resetGame();
      hook.acts.length = 0;
      const before = JSON.stringify(snapshotObj());

      // entity события: команды 355/655 и ветвление 111 (скрипт) — сводка
      // «скрипт — не исполняется»; условие-скрипт страницы → unknown/require_game_event.
      let r = await insp('entity', E + '&type=event&mapId=1&eventId=1');
      eq(r.code, 200, 'entity event 200');
      eq(r.json.ok, true, 'entity event ok');
      const pages = r.json.entity.children.pages;
      eq(pages.length, 3, 'у события 1 три страницы');
      const cmds0 = pages[0].commands;
      const c355 = cmds0.find(c => c.code === 355);
      const c655 = cmds0.find(c => c.code === 655);
      const c111 = cmds0.find(c => c.code === 111);
      ok(c355 && /скрипт — не исполняется/i.test(c355.text), '355 помечена «скрипт — не исполняется»');
      ok(c655 && /скрипт — не исполняется/i.test(c655.text), '655 помечена «скрипт — не исполняется»');
      ok(c111 && /скрипт — не исполняется/i.test(c111.text), '111 (скрипт) помечена «скрипт — не исполняется»');
      const p2 = pages[2].conditions[0];
      eq(p2.type, 'unknown', 'условие-скрипт страницы → type unknown');
      eq(p2.met, null, 'условие-скрипт → met null');
      eq(p2.activatable, false, 'условие-скрипт → activatable false');
      eq(p2.reason, 'require_game_event', 'условие-скрипт → reason require_game_event');

      // preview: те же пометки, режим preview, скрипты не исполняются.
      r = await insp('preview', E + '&mapId=1&eventId=1');
      eq(r.code, 200, 'preview 200');
      eq(r.json.ok, true, 'preview ok');
      eq(r.json.mode, 'preview', 'preview mode');
      ok(/скрипты не исполняются/i.test(String(r.json.note || '')), 'preview note: скрипты не исполняются');
      eq(r.json.simulation && r.json.simulation.safeCommandsOnly, true, 'preview safeCommandsOnly');
      const pv355 = r.json.pages[0].commands.find(c => c.code === 355);
      const pv655 = r.json.pages[0].commands.find(c => c.code === 655);
      const pv111 = r.json.pages[0].commands.find(c => c.code === 111);
      ok(pv355 && /скрипт — не исполняется/i.test(pv355.text), 'preview 355 помечена');
      ok(pv655 && /скрипт — не исполняется/i.test(pv655.text), 'preview 655 помечена');
      ok(pv111 && /скрипт — не исполняется/i.test(pv111.text), 'preview 111 (скрипт) помечена');

      // Никаких act-действий в очередь игры не поставлено, состояние не изменилось.
      eq(hook.acts.length, 0, 'после entity/preview act-действий в очередь игры нет');
      eq(JSON.stringify(snapshotObj()), before, 'состояние игры не изменилось после entity/preview');
      ok(hook.reads.snapshot > 0 && hook.reads.maplive > 0, 'хук получал только read-only snapshot/mapLive');
    }

    // ============================================================
    // 2. §17.5: activate без confirm — только план, ничего не меняет
    // ============================================================
    {
      resetGame();
      hook.acts.length = 0;
      const snapsBefore = (await snaps()).length;
      const before = JSON.stringify(snapshotObj());
      let r = await post('/api/inspector/activate', {
        gameExe: exe,
        target: { type: 'event', mapId: 1, eventId: 1 },
        conditionIds: ['p1.c1', 'p1.c2']
      });
      eq(r.code, 200, 'activate без confirm 200');
      eq(r.json.ok, true, 'activate без confirm ok');
      eq(r.json.dryRun, true, 'activate без confirm dryRun:true');
      eq(Array.isArray(r.json.plan) && r.json.plan.length, 2, 'план из 2 условий');
      const p0 = r.json.plan.find(x => x.conditionId === 'p1.c1');
      const p1 = r.json.plan.find(x => x.conditionId === 'p1.c2');
      eq(p0 && p0.act, 'switch.set', 'план: switch.set');
      eq(p0 && p0.args && p0.args.id, 2, 'план switch.set id 2');
      eq(p0 && p0.args && p0.args.v, true, 'план switch.set v true');
      eq(p1 && p1.act, 'var.set', 'план: var.set');
      eq(p1 && p1.args && p1.args.id, 1, 'план var.set id 1');
      eq(p1 && p1.args && p1.args.v, 3, 'план var.set v 3');
      eq(hook.acts.length, 0, 'activate без confirm не ставит act в очередь');
      eq((await snaps()).length, snapsBefore, 'activate без confirm не создаёт снимок');
      eq(JSON.stringify(snapshotObj()), before, 'activate без confirm не меняет состояние');
    }

    // ============================================================
    // 3. §17.5: run-event без confirm — confirm_required; только план
    // ============================================================
    {
      resetGame();
      hook.acts.length = 0;
      const snapsBefore = (await snaps()).length;
      const r = await post('/api/inspector/run-event', { gameExe: exe, mapId: 1, eventId: 1 });
      eq(r.code, 200, 'run-event без confirm 200');
      eq(r.json.ok, false, 'run-event без confirm ok:false');
      eq(r.json.status, 'confirm_required', 'run-event без confirm status confirm_required');
      eq(r.json.dryRun, true, 'run-event без confirm dryRun:true');
      ok(Array.isArray(r.json.plan) && r.json.plan.some(p => p.act === 'map.eventStart' && p.args && p.args.id === 1), 'run-event план map.eventStart id 1');
      eq(hook.acts.length, 0, 'run-event без confirm ничего не поставил в очередь');
      eq((await snaps()).length, snapsBefore, 'run-event без confirm не создал снимок');
    }

    // ============================================================
    // 4. §17.5: activate с confirm:true — снимок, штатные act-коды,
    //    перепроверка
    // ============================================================
    {
      resetGame();
      hook.acts.length = 0;
      const snapsBefore = (await snaps()).length;
      const r = await post('/api/inspector/activate', {
        gameExe: exe,
        target: { type: 'event', mapId: 1, eventId: 1 },
        conditionIds: ['p1.c1'],
        confirm: true
      });
      eq(r.code, 200, 'activate confirm 200');
      eq(r.json.ok, true, 'activate confirm ok');
      eq(r.json.dryRun, false, 'activate confirm dryRun:false');
      eq(r.json.applied, 1, 'activate confirm applied 1');
      eq(r.json.failed, 0, 'activate confirm failed 0');
      ok(r.json.partial === undefined, 'успешная активация без partial');
      ok(r.json.snapshot && /^sn-/.test(String(r.json.snapshot.id || '')), 'activate confirm вернул снимок');
      ok(/^Инспектор: /.test(String(r.json.snapshot && r.json.snapshot.name || '')), 'имя снимка «Инспектор: …»');
      eq(r.json.results[0].act, 'switch.set', 'act-код штатный switch.set');
      eq(r.json.results[0].ok, true, 'результат act ok');
      eq(r.json.recheck.metAll, true, 'recheck metAll true');
      eq(r.json.recheck.conditions.length, 1, 'recheck вернул условие');
      eq(r.json.recheck.conditions[0].id, 'p1.c1', 'recheck id p1.c1');
      eq(r.json.recheck.conditions[0].met, true, 'recheck met true');
      eq(r.json.recheck.conditions[0].current, true, 'recheck current true');
      ok(hook.acts.some(a => a.act === 'switch.set' && a.args.id === 2 && a.args.v === true), 'хук получил штатный act switch.set{id:2,v:true}');
      eq(game.switches.find(s => s.id === 2).v, true, 'фейковая игра: переключатель 2 включён');
      const sn = await snaps();
      eq(sn.length, snapsBefore + 1, 'снимок создан ровно один');
      ok(/^Инспектор: /.test(String(sn[sn.length - 1].name || '')), 'снимок в истории с именем «Инспектор: …»');
    }

    // ============================================================
    // 5. §17.5: частичная ошибка (фейковый хук валит один act) →
    //    ok:false, partial:true
    // ============================================================
    {
      resetGame();
      hook.acts.length = 0;
      hook.failQueue = { 'var.set': true };
      const r = await post('/api/inspector/activate', {
        gameExe: exe,
        target: { type: 'event', mapId: 1, eventId: 1 },
        conditionIds: ['p1.c1', 'p1.c2'],
        confirm: true
      });
      hook.failQueue = {};
      eq(r.code, 200, 'partial activate 200');
      eq(r.json.ok, false, 'partial activate ok:false');
      eq(r.json.partial, true, 'partial activate partial:true');
      eq(r.json.failed, 1, 'partial activate failed 1');
      eq(r.json.applied, 1, 'partial activate applied 1');
      const failedRes = r.json.results.find(x => x.act === 'var.set');
      ok(failedRes && failedRes.ok === false, 'результат упавшего act помечен ok:false');
      eq(r.json.recheck.metAll, false, 'partial recheck metAll false');
      eq(game.variables.find(v => v.id === 1).v, 2, 'упавший var.set не изменил переменную');
    }

    // ============================================================
    // 6. §17.5: ошибка акта, пришедшая result-объектом {ok:false}
    //    (именно так отвечает настоящий MV-хук), тоже должна быть
    //    ошибкой выполнения, а не «applied».
    // ============================================================
    {
      resetGame();
      hook.acts.length = 0;
      hook.failResult = { 'var.set': true };
      const r = await post('/api/inspector/activate', {
        gameExe: exe,
        target: { type: 'event', mapId: 1, eventId: 1 },
        conditionIds: ['p1.c1', 'p1.c2'],
        confirm: true
      });
      hook.failResult = {};
      eq(r.code, 200, 'result-failure activate 200');
      eq(r.json.ok, false, 'result-failure activate ok:false');
      eq(r.json.partial, true, 'result-failure activate partial:true');
      // Ожидание: акт-код вернул {ok:false,error} — это ошибка выполнения.
      eq(r.json.failed, 1, 'result-failure: failed должен быть 1 (акт вернул {ok:false})');
      const failedRes = r.json.results.find(x => x.act === 'var.set');
      ok(failedRes && failedRes.ok === false, 'result-failure: результат акта {ok:false} помечен ok:false');
      eq(r.json.recheck.metAll, false, 'result-failure recheck metAll false');
    }

    // ============================================================
    // 6b. §17.5 / B3 живого прогона: /api/cheat/act — ошибка акта
    //     объектом {ok:false,error} в result (так отвечает MV/MZ-хук)
    //     → ok:false, status execution_error, в истории ok:false.
    // ============================================================
    {
      resetGame();
      hook.acts.length = 0;
      const before = game.variables.find(v => v.id === 1).v;
      hook.failResult = { 'var.set': true };
      const r = await post('/api/cheat/act', { confirm: true,  gameExe: exe, act: 'var.set', id: 1, v: 5 });
      hook.failResult = {};
      eq(r.code, 200, 'cheat/act result-failure: HTTP 200');
      eq(r.json && r.json.ok, false, 'cheat/act result-failure: ok:false');
      eq(r.json && r.json.status, 'execution_error', 'cheat/act result-failure: status execution_error');
      ok(/act failed/.test(String((r.json && r.json.error) || '')), 'cheat/act result-failure: текст ошибки из result');
      eq(game.variables.find(v => v.id === 1).v, before, 'cheat/act result-failure: переменная не изменилась');
      const h = await get('/api/cheat/history?gameExe=' + encExe);
      const e0 = ((h.json && h.json.entries) || [])[0] || {};
      eq(e0.act, 'var.set', 'cheat/act result-failure: запись в истории');
      eq(e0.status, 'execution_error', 'cheat/act result-failure: в истории execution_error');
    }

    // ============================================================
    // 7. §17.5: run-event с confirm:true — снимок, map.eventStart,
    //    recheck live-состояния события
    // ============================================================
    {
      resetGame();
      hook.acts.length = 0;
      const snapsBefore = (await snaps()).length;
      const r = await post('/api/inspector/run-event', { gameExe: exe, mapId: 1, eventId: 2, confirm: true });
      eq(r.code, 200, 'run-event confirm 200');
      eq(r.json.ok, true, 'run-event confirm ok');
      eq(r.json.dryRun, false, 'run-event confirm dryRun:false');
      ok(r.json.result && r.json.result.act === 'map.eventStart', 'run-event result.act map.eventStart');
      eq(r.json.result && r.json.result.ok, true, 'run-event result.ok');
      eq(r.json.result && r.json.result.result && r.json.result.result.ok, true, 'run-event result.result.ok');
      eq(r.json.applied, 1, 'run-event applied 1');
      eq(r.json.failed, 0, 'run-event failed 0');
      ok(r.json.recheck, 'run-event recheck есть');
      eq(r.json.recheck.pageIndex, 0, 'run-event recheck.pageIndex 0');
      eq(r.json.recheck.x, 8, 'run-event recheck.x 8');
      eq(r.json.recheck.y, 6, 'run-event recheck.y 6');
      eq(r.json.recheck.erased, false, 'run-event recheck.erased false');
      ok(r.json.snapshot && /^sn-/.test(String(r.json.snapshot.id || '')), 'run-event создал снимок');
      ok(hook.acts.some(a => a.act === 'map.eventStart' && a.args.id === 2), 'хук получил map.eventStart{id:2}');
      eq((await snaps()).length, snapsBefore + 1, 'run-event создал ровно один снимок');
      // Не текущая карта — invalid_input, без снимка и без act.
      hook.acts.length = 0;
      const sb2 = (await snaps()).length;
      const bad = await post('/api/inspector/run-event', { gameExe: exe, mapId: 2, eventId: 1, confirm: true });
      eq(bad.json.ok, false, 'run-event не текущая карта ok:false');
      eq(bad.json.status, 'invalid_input', 'run-event не текущая карта status invalid_input');
      eq(hook.acts.length, 0, 'run-event не текущая карта не ставит act');
      eq((await snaps()).length, sb2, 'run-event не текущая карта не создаёт снимок');
    }

    // ============================================================
    // 8. §17.5: валидация id/type на HTTP-уровне
    // ============================================================
    {
      // Неверные id: 0, -1, 'abc', дробные, >9999 → 400 invalid_input.
      const badIds = ['0', '-1', 'abc', '1.5', '10000'];
      for (const id of badIds) {
        const r = await insp('entity', E + '&type=actor&id=' + encodeURIComponent(id));
        eq(r.code, 400, 'entity actor id=' + id + ' → 400');
        eq(r.json && r.json.status, 'invalid_input', 'entity actor id=' + id + ' → invalid_input');
      }
      // Чужой type → 400 (entity/list/relations/check/activate/preset).
      let r = await insp('entity', E + '&type=nope&id=1');
      eq(r.code, 400, 'entity type=nope → 400');
      r = await insp('list', E + '&type=nope');
      eq(r.code, 400, 'list type=nope → 400');
      r = await insp('list', E + '&type=event');
      eq(r.code, 400, 'list type=event → 400 (event не в whitelist списка)');
      r = await insp('relations', E + '&type=nope&id=1');
      eq(r.code, 400, 'relations type=nope → 400');
      r = await post('/api/inspector/check', { gameExe: exe, target: { type: 'nope', id: 1 } });
      eq(r.code, 400, 'check target.type=nope → 400');
      r = await post('/api/inspector/activate', { gameExe: exe, target: { type: 'nope', id: 1 }, conditionIds: ['c1'] });
      eq(r.code, 400, 'activate target.type=nope → 400');
      r = await post('/api/inspector/preset', { gameExe: exe, name: 'x', target: { type: 'nope', id: 1 }, conditionIds: ['c1'] });
      eq(r.code, 400, 'preset target.type=nope → 400');
      // Нет gameExe → 400.
      r = await get('/api/inspector/caps');
      eq(r.code, 400, 'caps без gameExe → 400');

      // type=event без mapId/eventId → 400 (event в whitelist только с ними).
      r = await insp('entity', E + '&type=event');
      eq(r.code, 400, 'entity type=event без mapId/id → 400');
      eq(r.json && r.json.status, 'invalid_input', 'entity type=event без mapId/id → invalid_input');
      r = await insp('entity', E + '&type=event&mapId=1');
      eq(r.code, 400, 'entity type=event с mapId, но без eventId/id → 400');
      eq(r.json && r.json.status, 'invalid_input', 'entity type=event mapId без eventId → invalid_input');
      r = await insp('entity', E + '&type=event&id=1');
      eq(r.code, 400, 'entity type=event&id=1 без mapId → 400');
      eq(r.json && r.json.status, 'invalid_input', 'entity type=event&id=1 без mapId → invalid_input');

      // preview без mapId / с mapId=0 → 400.
      r = await insp('preview', E);
      eq(r.code, 400, 'preview без mapId → 400');
      r = await insp('preview', E + '&mapId=0');
      eq(r.code, 400, 'preview mapId=0 → 400');
    }

    // ============================================================
    // 9. §17.5: несуществующий map/event → not_found (не падение)
    // ============================================================
    {
      let r = await insp('entity', E + '&type=map&id=99');
      eq(r.code, 200, 'entity map 99 HTTP 200');
      eq(r.json.ok, false, 'entity map 99 ok:false');
      eq(r.json.status, 'not_found', 'entity map 99 status not_found');
      r = await insp('entity', E + '&type=event&mapId=1&eventId=99');
      eq(r.json.ok, false, 'entity event 99 ok:false');
      eq(r.json.status, 'not_found', 'entity event 99 status not_found');
      r = await insp('preview', E + '&mapId=99');
      eq(r.json.ok, false, 'preview map 99 ok:false');
      eq(r.json.status, 'not_found', 'preview map 99 status not_found');
      r = await insp('preview', E + '&mapId=1&eventId=99');
      eq(r.json.ok, false, 'preview event 99 ok:false');
      eq(r.json.status, 'not_found', 'preview event 99 status not_found');
      r = await insp('relations', E + '&type=event&mapId=1&eventId=99');
      eq(r.code, 200, 'relations event 99 HTTP 200');
      eq(r.json.ok, false, 'relations event 99 ok:false');
      eq(r.json.status, 'not_found', 'relations event 99 status not_found');
      r = await post('/api/inspector/run-event', { gameExe: exe, mapId: 1, eventId: 99, confirm: true });
      eq(r.json.ok, false, 'run-event event 99 ok:false');
      eq(r.json.status, 'not_found', 'run-event event 99 status not_found');
    }

    // ============================================================
    // 10. §17.5: битый/мусорный MapNNN.json → warnings, не краш
    // ============================================================
    {
      const r = await insp('entity', E + '&type=map&id=3');
      eq(r.code, 200, 'битая карта 3: HTTP 200');
      eq(r.json.ok, true, 'битая карта 3: ok:true (сущность с warnings)');
      ok(r.json.entity && r.json.entity.supported === false, 'битая карта 3: supported:false');
      ok(Array.isArray(r.json.entity.warnings) && r.json.entity.warnings.some(w => /не читается/.test(w)), 'битая карта 3: warning «не читается»');
      const pv = await insp('preview', E + '&mapId=3');
      eq(pv.code, 200, 'preview битой карты 3: HTTP 200');
      ok(pv.json && typeof pv.json.ok === 'boolean', 'preview битой карты 3: управляемый ответ');
    }

    // ============================================================
    // 11. §17.5: тело >256 КБ → 413 too_large (strict readBody)
    // ============================================================
    {
      const big = JSON.stringify({
        gameExe: exe, target: { type: 'actor', id: 1 }, conditions: [],
        pad: 'x'.repeat(300 * 1024)
      });
      let r = await post('/api/inspector/check', big);
      eq(r.code, 413, 'check тело >256 КБ → 413');
      eq(r.json && r.json.status, 'too_large', 'check тело >256 КБ → status too_large');
      r = await post('/api/inspector/preset', big);
      eq(r.code, 413, 'preset тело >256 КБ → 413');
      eq(r.json && r.json.status, 'too_large', 'preset тело >256 КБ → status too_large');
      r = await post('/api/inspector/activate', big);
      eq(r.code, 413, 'activate тело >256 КБ → 413');
      eq(r.json && r.json.status, 'too_large', 'activate тело >256 КБ → status too_large');
    }

    // ============================================================
    // 12. §17.5: игра не подключена → контролируемая ошибка, не 500
    // ============================================================
    {
      // Неопознанный движок — быстрый контролируемый отказ.
      const nowhere = encodeURIComponent(path.join(tmp, 'Nowhere', 'Game.exe'));
      let r = await insp('entity', 'gameExe=' + nowhere + '&type=actor&id=1');
      eq(r.code, 200, 'неизвестный движок: HTTP 200 (не 500)');
      eq(r.json.ok, false, 'неизвестный движок: ok:false');
      ok(r.json.status === 'unsupported' || r.json.status === 'game_not_connected', 'неизвестный движок: контролируемый status (' + r.json.status + ')');

      // Известная MV-игра, хук не опрашивает очередь (не подключена).
      // Документированное поведение инспектора 0.87: статическую карточку
      // (данные из JSON папки игры) можно смотреть и без живой игры — с
      // честным предупреждением о недоступном живом снимке; а ДЕЙСТВИЕ
      // (activate с confirm) без подключённой игры — быстрая контролируемая
      // ошибка game_not_connected, не 500 и не таймаут.
      const encNoHook = encodeURIComponent(noHookExe);
      const t0 = Date.now();
      r = await insp('entity', 'gameExe=' + encNoHook + '&type=skill&id=1');
      const dt = Date.now() - t0;
      ok(r.code !== 500 && r.code === 200, 'игра не подключена: entity HTTP 200, не 500');
      ok(dt < 15000, 'игра не подключена: ответ в пределах таймаута (' + dt + ' мс)');
      if (r.json && r.json.ok === true) {
        ok((r.json.entity.warnings || []).some(w => /снимок|недоступ|подключ/i.test(String(w))),
          'игра не подключена: статическая карточка с предупреждением о живом снимке');
      } else {
        eq(r.json.status, 'game_not_connected', 'игра не подключена: entity либо статика с warning, либо game_not_connected');
      }
      // Действие на неподключённой игре — сразу game_not_connected.
      const t1 = Date.now();
      r = await post('/api/inspector/activate', {
        gameExe: noHookExe,
        target: { type: 'event', mapId: 1, eventId: 1 },
        conditionIds: ['p1.c1'],
        confirm: true
      });
      const dt1 = Date.now() - t1;
      ok(dt1 < 15000, 'игра не подключена: activate ответ в пределах таймаута (' + dt1 + ' мс)');
      eq(r.code, 200, 'игра не подключена: activate HTTP 200, не 500');
      eq(r.json && r.json.ok, false, 'игра не подключена: activate ok:false');
      eq(r.json && r.json.status, 'game_not_connected', 'игра не подключена: activate status game_not_connected');
    }

    // ============================================================
    // 13. §17.5: токен моста X-OT-Hook, result 404/409, F-01
    // ============================================================
    {
      const TOK = tokenFor(tokenExe);
      const encTok = encodeURIComponent(tokenExe);
      const encOther = encodeURIComponent(otherExe);
      let r = await get('/api/game/commands?gameExe=' + encTok, null, { 'X-OT-Hook': 'deadbeefdeadbeefdeadbeefdeadbeef' });
      eq(r.code, 403, 'чужой X-OT-Hook → 403');
      r = await get('/api/game/commands?gameExe=' + encTok, null, { 'X-OT-Hook': TOK });
      eq(r.code, 200, 'верный X-OT-Hook → 200 (игра верифицирована)');
      ok(r.json && Array.isArray(r.json.commands), 'commands — массив');

      // После верификации body-эндпоинты без заголовка → 403.
      r = await post('/api/game/commands/result', { id: 'unknown-id', ok: true, result: 1, gameExe: tokenExe });
      eq(r.code, 403, 'commands/result без X-OT-Hook после верификации → 403');
      // F-01: без gameExe в теле тоже 403 (раньше hookAuth("") пропускал).
      r = await post('/api/game/commands/result', { id: 'unknown-id', ok: true, result: 1 });
      eq(r.code, 403, 'commands/result без gameExe и без X-OT-Hook → 403');
      r = await post('/api/game/translate', { text: 'hi' });
      eq(r.code, 403, 'game/translate без gameExe и без X-OT-Hook → 403');

      // Неизвестный id (команда не выдавалась хуку) → 404.
      r = await post('/api/game/commands/result', { id: 'ev-unknown-xyz', ok: true, result: 1, gameExe: tokenExe }, { 'X-OT-Hook': TOK });
      eq(r.code, 404, 'commands/result с неизвестным id → 404');

      // Выдаём команду хуку (poll → sent), затем шлём результат с чужим gameExe → 409.
      const ev = await post('/api/mv/eval', { confirm: true,  gameExe: tokenExe, code: 'return 1' });
      eq(ev.code, 200, 'mv/eval 200');
      ok(ev.json && ev.json.id, 'mv/eval вернул id');
      const poll = await get('/api/game/commands?gameExe=' + encTok, null, { 'X-OT-Hook': TOK });
      eq(poll.code, 200, 'poll с токеном 200');
      const issued = (poll.json.commands || []).find(c => c.id === ev.json.id);
      ok(!!issued, 'команда выдана хуку (id в sent)');
      // OTHER ещё не верифицирован (мягкая схема), запрос без заголовка проходит
      // токен-проверку и упирается в привязку результата к игре → 409.
      r = await post('/api/game/commands/result', { id: ev.json.id, ok: true, result: 1, gameExe: otherExe });
      eq(r.code, 409, 'commands/result с чужим gameExe → 409');
      // Верный владелец с токеном — результат принимается.
      r = await post('/api/game/commands/result', { id: ev.json.id, ok: true, result: 1, gameExe: tokenExe }, { 'X-OT-Hook': TOK });
      eq(r.code, 200, 'commands/result владельца с токеном → 200');
      ok(r.json && r.json.ok === true && r.json.stored === ev.json.id, 'результат сохранён за id');
      void encOther;
    }
  } finally {
    stop = true;
    try { await hookLoop; } catch (e) { /* noop */ }
    await new Promise(res => { try { app.server.close(res); } catch (e) { res(); } });
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
  }

  if (failures.length) {
    console.error('inspector-security-087.test.js: FAIL (' + failures.length + ' из ' + checks + ' проверок)');
    for (const f of failures) console.error('  - ' + f);
    process.exit(1);
  }
  console.log('inspector-security-087.test.js: ok (' + checks + ' проверок)');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
