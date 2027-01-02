'use strict';
// ============================================================
// 0.90 — тесты графа зависимостей, «почему недоступно?» и planId
// (server/gameinspector: graph.js, why.js, index.js).
//
// Без сети и реальных игр: временный каталог с мини-игрой MV/MZ
// (статические JSON), фейковый живой снимок и фейковые deps
// (snapshotFor/evalCode/applyActs/saveSnapshot/addHistory/…).
// Проверяются: graph (глубина, циклы, фильтры, лимиты, depth>4),
// why/why-map (switch/variable/self-switch/item, скрипт → unknown,
// вердикты, mapLive приоритетнее расчёта, отсутствие снимка),
// planId (dryRun→confirm, подмена состояния → stale_plan, повтор
// planId, истечение TTL, no_live_state, легаси-режим без planId),
// расширенные relations(depth/kinds/types/direction).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-gi090-gw-'));
const mvDir = path.join(tmp, 'mvgame');
const dataDir = path.join(mvDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const writeJson = (name, obj) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(obj));

// ------------------------------------------------------------
// Мини-игра MV: data/*.json
// ------------------------------------------------------------
writeJson('System.json', {
  terms: { params: ['Макс. HP', 'Макс. MP', 'Атака', 'Защита', 'Мат. атака', 'Мат. защита', 'Ловкость', 'Удача'] },
  switches: ['', 'Сюжет', 'Дверь', 'Секрет', 'Квест', 'S5', 'S6', 'S7', 'S8'],
  variables: ['', 'Очки', 'Глава', 'Счётчик'],
  equipTypes: ['', 'Оружие', 'Щит', 'Голова'],
  skillTypes: ['', 'Магия', 'Бой'],
  elements: ['', 'Огонь']
});
writeJson('Actors.json', [null,
  { id: 1, name: 'Герой', nickname: '', profile: 'Описание героя', classId: 1, traits: [] },
  { id: 2, name: 'Маг', nickname: '', profile: '', classId: 2, traits: [] }
]);
writeJson('Classes.json', [null,
  {
    id: 1, name: 'Воин',
    learnings: [{ level: 1, skillId: 1, note: '' }, { level: 5, skillId: 2, note: '' }],
    traits: []
  },
  { id: 2, name: 'Маг', learnings: [], traits: [] }
]);
writeJson('Skills.json', [null,
  { id: 1, name: 'Удар', description: 'Сильный удар', iconIndex: 76, mpCost: 5, tpCost: 0, stypeId: 2, effects: [], traits: [] },
  { id: 2, name: 'Огненный шар', description: 'Пламя', iconIndex: 64, mpCost: 10, tpCost: 5, stypeId: 1, effects: [], traits: [] }
]);
writeJson('States.json', [null,
  { id: 1, name: 'Отравление', description: 'Яд', iconIndex: 2, traits: [] },
  { id: 2, name: 'Защита', description: '', iconIndex: 3, traits: [] }
]);
writeJson('Items.json', [null,
  { id: 1, name: 'Зелье', description: 'Лечит', iconIndex: 176, effects: [], traits: [] },
  { id: 2, name: 'Бомба', description: '', iconIndex: 177, effects: [], traits: [] }
]);
writeJson('Weapons.json', [null, { id: 1, name: 'Меч', description: '', effects: [], traits: [] }]);
writeJson('Armors.json', [null, { id: 1, name: 'Щит', description: '', effects: [], traits: [] }]);
writeJson('Tilesets.json', [null, { id: 1, name: 'Поля' }]);
writeJson('CommonEvents.json', [null,
  {
    id: 1, name: 'Приветствие', trigger: 0, switchId: 0,
    list: [
      { code: 121, indent: 0, parameters: [1, 1, 0] },
      { code: 0, indent: 0, parameters: [] }
    ]
  }
]);
writeJson('MapInfos.json', [null,
  { id: 1, name: 'Деревня', parentId: 0, order: 1 },
  { id: 2, name: 'Пещера', parentId: 0, order: 2 },
  { id: 3, name: 'Большая', parentId: 0, order: 3 }
]);

const condBase = (over) => Object.assign({
  switch1Valid: false, switch1Id: 1, switch2Valid: false, switch2Id: 1,
  variableValid: false, variableId: 1, variableValue: 0,
  selfSwitchValid: false, selfSwitchCh: 'A',
  itemValid: false, itemId: 1, actorValid: false, actorId: 1
}, over || {});

const pageOf = (conditions, list) => ({
  conditions: conditions, trigger: 0, moveType: 0, priorityType: 1,
  directionFix: false, stepAnime: false, walkAnime: true, through: false,
  image: { characterName: 'People1', characterIndex: 0, direction: 2, pattern: 0, tileId: 0 },
  list: (list || []).concat([{ code: 0, indent: 0, parameters: [] }])
});

writeJson('Map001.json', {
  width: 20, height: 15, tilesetId: 1,
  events: [null,
    {
      id: 1, name: 'НПС', x: 5, y: 4,
      pages: [
        // p0: switch 2 (ВКЛ); команды: switch1, variable1, item1, ветвление
        // switch2, общее событие 1, actor2, state1+actor1, переход на map1.
        pageOf(condBase({ switch1Valid: true, switch1Id: 2 }), [
          { code: 101, indent: 0, parameters: ['', 0, 0, 2] },
          { code: 401, indent: 0, parameters: ['Привет, путник!'] },
          { code: 121, indent: 0, parameters: [1, 1, 0] },
          { code: 122, indent: 0, parameters: [1, 1, 0, 0, 5] },
          { code: 126, indent: 0, parameters: [1, 0, 0, 2] },
          { code: 111, indent: 0, parameters: [0, 2, 0] },
          { code: 117, indent: 0, parameters: [1] },
          { code: 129, indent: 0, parameters: [2, 0, 0] },
          { code: 313, indent: 0, parameters: [0, 1, 0, 1] },
          { code: 201, indent: 0, parameters: [0, 1, 0, 0] }
        ]),
        // p1: switch 2 + variable 1 ≥ 3 — активная по mapLive (pageIndex 1).
        pageOf(condBase({ switch1Valid: true, switch1Id: 2, variableValid: true, variableId: 1, variableValue: 3 }), []),
        // p2: self_switch B (выкл), item 1 (0 шт.), actor 1 (в отряде).
        pageOf(condBase({
          selfSwitchValid: true, selfSwitchCh: 'B',
          itemValid: true, itemId: 1, actorValid: true, actorId: 1
        }), [])
      ]
    },
    {
      id: 2, name: 'Скрипт', x: 8, y: 6,
      pages: [pageOf(condBase({ scriptValid: true, script: 'test_script()' }), [])]
    },
    {
      id: 3, name: 'Закрыто', x: 2, y: 2,
      pages: [pageOf(condBase({
        switch1Valid: true, switch1Id: 3,
        variableValid: true, variableId: 1, variableValue: 7
      }), [])]
    },
    {
      id: 4, name: 'Открыто', x: 3, y: 3,
      pages: [pageOf(condBase(), [])]
    }
  ]
});

writeJson('Map002.json', {
  width: 10, height: 8, tilesetId: 1,
  events: [null,
    {
      id: 1, name: 'Далёкое', x: 2, y: 2,
      pages: [pageOf(condBase({ switch1Valid: true, switch1Id: 2, selfSwitchValid: true, selfSwitchCh: 'A' }), [])]
    },
    {
      id: 2, name: 'Лесной блок', x: 1, y: 1,
      pages: [pageOf(condBase({ switch1Valid: true, switch1Id: 3 }), [])]
    }
  ]
});

// Карта для проверки лимита рёбер (600): 70 событий × 8 переключателей.
const bigEvents = [null];
for (let i = 1; i <= 70; i++) {
  bigEvents.push({
    id: i, name: 'Событие ' + i, x: i % 10, y: 1,
    pages: [pageOf(condBase(), [{ code: 121, indent: 0, parameters: [1, 8, 0] }])]
  });
}
writeJson('Map003.json', { width: 20, height: 15, tilesetId: 1, events: bigEvents });

// ------------------------------------------------------------
// Фейковое живое состояние и зависимости фасада
// ------------------------------------------------------------
function makeSnap() {
  return {
    engine: 'mv', mapId: 1, mapName: 'Деревня', mapW: 20, mapH: 15,
    gold: 500, player: { x: 3, y: 4 },
    switches: [
      { id: 1, name: 'Сюжет', v: false },
      { id: 2, name: 'Дверь', v: true },
      { id: 3, name: 'Секрет', v: false },
      { id: 4, name: 'Квест', v: false },
      { id: 5, name: 'S5', v: false },
      { id: 6, name: 'S6', v: false },
      { id: 7, name: 'S7', v: false },
      { id: 8, name: 'S8', v: false }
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
        id: 1, name: 'Герой', classId: 1, className: 'Воин', level: 3,
        skills: [1], states: [], inParty: true
      },
      {
        id: 2, name: 'Маг', classId: 2, className: 'Маг', level: 5,
        skills: [], states: [], inParty: false
      }
    ],
    mapEvents: [
      { id: 1, name: 'НПС', x: 5, y: 4 }, { id: 2, name: 'Скрипт', x: 8, y: 6 },
      { id: 3, name: 'Закрыто', x: 2, y: 2 }, { id: 4, name: 'Открыто', x: 3, y: 3 }
    ],
    classes: [{ id: 1, name: 'Воин' }, { id: 2, name: 'Маг' }],
    commonEvents: [{ id: 1, name: 'Приветствие', len: 3 }],
    maps: [{ id: 1, name: 'Деревня' }, { id: 2, name: 'Пещера' }, { id: 3, name: 'Большая' }]
  };
}
let snap = makeSnap();
let snapshotMode = 'on'; // on | none | timeout

const mvMapLive = {
  ok: true, kind: 'mapLive', mapId: 1,
  events: [
    { id: 1, x: 5, y: 4, pageIndex: 1, erased: false, direction: 2 },
    { id: 2, x: 8, y: 6, pageIndex: 0, erased: false, direction: 6 },
    { id: 3, x: 2, y: 2, pageIndex: 0, erased: false, direction: 2 },
    { id: 4, x: 3, y: 3, pageIndex: 0, erased: false, direction: 2 }
  ],
  selfSwitches: {
    1: { A: false, B: false, C: false, D: false },
    2: { A: false, B: false, C: false, D: false },
    3: { A: false, B: false, C: false, D: false },
    4: { A: false, B: false, C: false, D: false }
  }
};

const mvExe = path.join(mvDir, 'Game.exe');
const mzExe = path.join(mvDir, 'GameMZ.exe');
const otherExe = path.join(mvDir, 'Other.exe');
const nwExe = path.join(tmp, 'nwgame', 'Game.exe');

function engineOf(exe) {
  const s = String(exe || '').replace(/\\/g, '/').toLowerCase();
  if (s.indexOf('/nwgame/') >= 0) return 'nw';
  if (s.indexOf('/mvgame/') >= 0) return /gamemz\.exe$/.test(s) ? 'mz' : 'mv';
  return '';
}
function inspectCode(engine, kind, args) {
  if (engine === 'mv' || engine === 'mz') {
    if (kind === 'mapLive') return 'MV_MAPLIVE';
    return null;
  }
  return null;
}
async function evalCode(exe, code, ms) {
  if (code === 'MV_MAPLIVE') return { ok: true, result: JSON.parse(JSON.stringify(mvMapLive)) };
  return { ok: false, error: 'нет кода инспекции: ' + code, status: 'error' };
}
async function snapshotFor(exe) {
  if (snapshotMode === 'none') return { ok: false, error: 'живой снимок недоступен (тест)' };
  if (snapshotMode === 'timeout') return { ok: false, error: 'таймаут: хук игры не ответил' };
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
let snapSeq = 0;
const saves = [];
const histories = [];
const calls = { apply: 0, acts: [] };
function saveSnapshot(exe, name, state) {
  snapSeq++;
  const rec = { id: 'sn-' + snapSeq, name: name, state: state };
  saves.push(rec);
  return { id: rec.id, name: rec.name };
}
function addHistory(exe, entry) {
  histories.push(Object.assign({ exe: exe }, entry));
}
async function applyActs(exe, acts) {
  calls.apply++;
  const results = [];
  let applied = 0;
  let failed = 0;
  for (const a of acts) {
    const act = a.act;
    const args = a.args || {};
    calls.acts.push({ act: act, args: JSON.parse(JSON.stringify(args)) });
    if (act === 'switch.set') {
      const sw = snap.switches.find(x => x.id === Number(args.id));
      if (sw) { sw.v = !!args.v; results.push({ act: act, ok: true, status: 'ok' }); applied++; }
      else { results.push({ act: act, ok: false, status: 'execution_error', error: 'нет переключателя' }); failed++; }
    } else if (act === 'var.set') {
      const vr = snap.variables.find(x => x.id === Number(args.id));
      if (vr) { vr.v = args.v; results.push({ act: act, ok: true, status: 'ok' }); applied++; }
      else { results.push({ act: act, ok: false, status: 'execution_error', error: 'нет переменной' }); failed++; }
    } else if (act === 'item.set') {
      const it = snap.items.find(x => x.id === Number(args.id));
      if (it) { it.count = Number(args.n) || 0; results.push({ act: act, ok: true, status: 'ok' }); applied++; }
      else { results.push({ act: act, ok: false, status: 'execution_error', error: 'нет предмета' }); failed++; }
    } else if (act === 'map.eventSelfSwitch') {
      results.push({ act: act, ok: true, status: 'ok' }); applied++;
    } else {
      results.push({ act: act, ok: true, status: 'ok' }); applied++;
    }
  }
  return { ok: failed === 0, applied: applied, failed: failed, results: results };
}
function varlocLabel(exe, name) {
  const m = { 'Герой': 'Герой (пер.)', 'Деревня': 'Деревня (пер.)' };
  return Object.prototype.hasOwnProperty.call(m, String(name)) ? m[name] : null;
}

const { createInspector } = require('../server/gameinspector');

function baseDeps(extra) {
  return Object.assign({
    engineOf: engineOf,
    snapshotFor: snapshotFor,
    evalCode: evalCode,
    libraryGet: (exe) => ({ id: 1, name: 'Тест', exe: exe }),
    applyActs: applyActs,
    saveSnapshot: saveSnapshot,
    addHistory: addHistory,
    inspectCode: inspectCode,
    varlocLabel: varlocLabel,
    snapshotState: snapshotState
  }, extra || {});
}
const inspector = createInspector(baseDeps());

function resetSnapState() {
  snap = makeSnap();
  snapshotMode = 'on';
}
function swVal(id) { const x = snap.switches.find(s => s.id === id); return x ? x.v : null; }

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(a, b, msg) {
  assert.strictEqual(a, b, msg);
  checks++;
}
function deepEq(a, b, msg) {
  assert.deepStrictEqual(a, b, msg);
  checks++;
}

(async () => {
  try {
    resetSnapState();

    // ============================================================
    // 1. Граф: структура, глубина, фильтры, циклы, лимиты
    // ============================================================
    {
      // Корень actor:1, глубина 1, direction=both (по умолчанию):
      // исходящие actor→навыки + обратные event:1:1→actor (индекс MV).
      const g = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: 1 });
      eq(g.ok, true, 'graph actor ok');
      eq(g.root, 'actor:1', 'graph root');
      eq(g.depth, 1, 'graph depth 1');
      eq(g.direction, 'both', 'graph direction default both');
      eq(g.truncated, false, 'graph not truncated');
      eq(g.truncatedAt, null, 'graph truncatedAt null');
      eq(g.cycles, false, 'graph cycles false');
      const node = (key) => g.nodes.find(n => n.key === key) || null;
      const edge = (from, to, kind) => g.edges.find(e => e.from === from && e.to === to && e.kind === kind) || null;
      ok(node('actor:1') && node('actor:1').depth === 0 && node('actor:1').type === 'actor', 'узел actor:1 depth 0');
      ok(node('actor:1').name === 'Герой (пер.)' && node('actor:1').originalName === 'Герой', 'имена узла actor:1');
      ok(node('skill:1') && node('skill:1').depth === 1 && node('skill:1').originalName === 'Удар', 'узел skill:1 depth 1');
      ok(node('skill:2') && node('skill:2').name === 'Огненный шар', 'узел skill:2');
      ok(node('event:1:1') && node('event:1:1').mapId === 1 && node('event:1:1').depth === 1, 'узел event:1:1 depth 1 mapId 1');
      const eUse = edge('actor:1', 'skill:1', 'uses_skill');
      ok(eUse && eUse.certainty === 'exact' && typeof eUse.label === 'string' && Array.isArray(eUse.vias), 'ребро uses_skill exact+vias');
      ok(edge('actor:1', 'skill:2', 'learn_requires'), 'ребро learn_requires');
      const eIn = edge('event:1:1', 'actor:1', 'command');
      ok(eIn && Array.isArray(eIn.vias) && eIn.vias.some(v => v.mapId === 1 && v.eventId === 1 && v.code === 313), 'обратное ребро event→actor (313) с via');
      ok(edge('event:1:1', 'actor:1', 'page_condition'), 'обратное ребро event→actor page_condition');
      ok(g.edges.every(e => e.certainty === 'exact'), 'все рёбра exact');
      eq(g.stats.nodes, g.nodes.length, 'stats.nodes');
      eq(g.stats.edges, g.edges.length, 'stats.edges');
      eq(g.stats.byKind.uses_skill, 1, 'stats.byKind.uses_skill');
      // Детерминированный порядок: повторный вызов даёт тот же JSON.
      const g2 = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: 1 });
      eq(JSON.stringify(g), JSON.stringify(g2), 'граф детерминирован');

      // depth=0 — только корень.
      const g0 = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: 0 });
      eq(g0.ok, true, 'depth 0 ok');
      eq(g0.nodes.length, 1, 'depth 0: только корень');
      eq(g0.edges.length, 0, 'depth 0: без рёбер');

      // depth > 4 / отрицательный / нечисловой → invalid_input.
      for (const bad of [5, 9, -1, 'abc', 1.5]) {
        const r = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: bad });
        eq(r.ok, false, 'depth=' + bad + ' ok:false');
        eq(r.status, 'invalid_input', 'depth=' + bad + ' invalid_input');
      }
      const badDir = await inspector.graph(mvExe, { type: 'actor', id: 1, direction: 'sideways' });
      eq(badDir.status, 'invalid_input', 'direction=sideways invalid_input');

      // Глубина 2 от карты: цикл map1→event1→map1 не зацикливается (visited).
      const gm = await inspector.graph(mvExe, { type: 'map', id: 1, depth: 2, direction: 'out' });
      eq(gm.ok, true, 'graph map 1 ok');
      eq(gm.root, 'map:1', 'graph map root');
      const keys = gm.nodes.map(n => n.key);
      eq(new Set(keys).size, keys.length, 'узлы без дублей (visited)');
      eq(keys.filter(k => k === 'map:1').length, 1, 'цикл map:1→event1→map:1: map:1 один раз');
      ok(gm.nodes.every(n => n.depth <= 2), 'глубина не превышает 2');
      ok(gm.nodes.some(n => n.key === 'map:1' && n.depth === 0), 'map:1 depth 0');
      ok(gm.nodes.some(n => n.key === 'event:1:1' && n.depth === 1), 'event:1:1 depth 1');
      ok(gm.nodes.some(n => n.key === 'switch:2' && n.depth === 2), 'switch:2 depth 2');
      eq(gm.cycles, false, 'cycles false при цикле в данных');

      // Корень-событие (mapId + eventId) и vias.
      const ge = await inspector.graph(mvExe, { type: 'event', mapId: 1, eventId: 1, depth: 1, direction: 'out' });
      eq(ge.ok, true, 'graph event ok');
      eq(ge.root, 'event:1:1', 'graph event root');
      const gp = ge.edges.find(e => e.to === 'switch:2' && e.kind === 'page_condition');
      ok(gp && gp.vias.some(v => v.mapId === 1 && v.eventId === 1 && v.page === 1 && v.code === null), 'page_condition via page 1');
      const gc = ge.edges.find(e => e.to === 'switch:1' && e.kind === 'command');
      ok(gc && gc.vias.some(v => v.code === 121 && v.page === 0), 'command via code 121 page 0');
      const gi = ge.edges.find(e => e.to === 'item:1' && e.kind === 'grants_item');
      ok(gi && gi.vias.some(v => v.page === 0 && v.code === 126), 'grants_item via code 126');
      ok(typeof gp.reason === 'string' && gp.reason.length > 0, 'reason ребра непустой');

      // Фильтр kinds.
      const gk = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: 1, direction: 'out', kinds: 'uses_skill' });
      eq(gk.ok, true, 'kinds filter ok');
      eq(gk.edges.length, 1, 'kinds: только uses_skill');
      eq(gk.edges[0].kind, 'uses_skill', 'kinds edge kind');
      ok(!gk.nodes.some(n => n.key === 'skill:2'), 'kinds: learn_requires отфильтрован');
      eq(gk.stats.byKind.learn_requires, undefined, 'byKind без learn_requires');

      // Фильтр types (корень остаётся).
      const gt = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: 1, direction: 'out', types: 'skill' });
      eq(gt.ok, true, 'types filter ok');
      ok(gt.nodes.every(n => n.key === 'actor:1' || n.type === 'skill'), 'types: только skill + корень');
      eq(gt.nodes.length, 3, 'types: корень + 2 навыка');
      eq(gt.edges.length, 2, 'types: 2 ребра');

      // Фильтр q (поиск по имени узла).
      const gq = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: 1, direction: 'out', q: 'Огненный' });
      eq(gq.ok, true, 'q filter ok');
      ok(gq.nodes.some(n => n.key === 'skill:2'), 'q: skill:2 найден');
      ok(!gq.nodes.some(n => n.key === 'skill:1'), 'q: skill:1 отфильтрован');
      ok(gq.nodes.some(n => n.key === 'actor:1'), 'q: корень остаётся');
      eq(gq.edges.length, 1, 'q: одно ребро к skill:2');

      // Фильтр certainty: assumed рёбер нет (все связи точные).
      const gcert = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: 1, direction: 'out', certainty: 'assumed' });
      eq(gcert.ok, true, 'certainty filter ok');
      eq(gcert.edges.length, 0, 'certainty=assumed: рёбер нет');
      const gcertBad = await inspector.graph(mvExe, { type: 'actor', id: 1, certainty: 'maybe' });
      eq(gcertBad.status, 'invalid_input', 'certainty=maybe invalid_input');

      // Обратный поиск: direction=in для switch:2 (условия + команды).
      const gin = await inspector.graph(mvExe, { type: 'switch', id: 2, depth: 1, direction: 'in' });
      eq(gin.ok, true, 'direction in switch ok');
      eq(gin.root, 'switch:2', 'in root switch:2');
      ok(gin.nodes.some(n => n.key === 'event:1:1'), 'in: event:1:1 использует switch:2');
      ok(gin.nodes.some(n => n.key === 'event:2:1'), 'in: event:2:1 (не текущая карта) использует switch:2');
      ok(gin.edges.every(e => e.to === 'switch:2'), 'in: все рёбра входят в корень');
      ok(gin.edges.some(e => e.kind === 'page_condition'), 'in: page_condition');
      ok(gin.edges.some(e => e.kind === 'command'), 'in: command');
      // direction=out у switch:2 — исходящих рёбер в данных нет.
      const gout = await inspector.graph(mvExe, { type: 'switch', id: 2, depth: 1, direction: 'out' });
      eq(gout.ok, true, 'direction out switch ok');
      eq(gout.edges.length, 0, 'out switch:2: исходящих нет');
      eq(gout.nodes.length, 1, 'out switch:2: только корень');

      // Лимит узлов: limit=1 → корень + truncatedAt:'nodes'.
      const glim = await inspector.graph(mvExe, { type: 'actor', id: 1, depth: 1, direction: 'out', limit: 1 });
      eq(glim.ok, true, 'limit nodes ok');
      eq(glim.truncated, true, 'limit=1 truncated');
      eq(glim.truncatedAt, 'nodes', 'truncatedAt nodes');
      eq(glim.nodes.length, 1, 'limit=1: только корень');

      // Лимит рёбер 600 на большой карте (70 событий × 8 переключателей).
      const gbig = await inspector.graph(mvExe, { type: 'map', id: 3, depth: 2, direction: 'out' });
      eq(gbig.ok, true, 'big graph ok');
      eq(gbig.truncated, true, 'big graph truncated');
      eq(gbig.truncatedAt, 'edges', 'big graph truncatedAt edges');
      eq(gbig.edges.length, 600, 'big graph: ровно 600 рёбер');
      ok(gbig.nodes.length < 400, 'big graph: узлов меньше 400');
      eq(gbig.stats.edges, 600, 'big graph stats.edges');

      // Ошибки корня.
      const nf = await inspector.graph(mvExe, { type: 'event', mapId: 1, eventId: 99 });
      eq(nf.ok, false, 'graph несуществующего события ok:false');
      eq(nf.status, 'not_found', 'graph несуществующее событие not_found');
      const bad = await inspector.graph(mvExe, { type: 'nope', id: 1 });
      eq(bad.status, 'invalid_input', 'graph type=nope invalid_input');
      const nw = await inspector.graph(nwExe, { type: 'actor', id: 1 });
      eq(nw.ok, false, 'graph nw ok:false');
      eq(nw.status, 'unsupported', 'graph nw unsupported');
      const noExe = await inspector.graph('', { type: 'actor', id: 1 });
      eq(noExe.status, 'invalid_input', 'graph без exe invalid_input');

      // MZ использует тот же формат данных.
      const gmz = await inspector.graph(mzExe, { type: 'actor', id: 1, depth: 1, direction: 'out' });
      eq(gmz.ok, true, 'graph mz ok');
      ok(gmz.nodes.some(n => n.key === 'skill:1'), 'graph mz: skill:1');

      // Расширенные relations: старые вызовы не изменились, новые принимают параметры.
      const rOld = await inspector.relations(mvExe, { type: 'actor', id: 1 });
      eq(rOld.ok, true, 'relations old ok');
      ok(rOld.edges.some(e => e.from === 'actor:1' && e.to === 'skill:1' && e.kind === 'uses_skill'), 'relations old edge');
      ok(rOld.edges.every(e => e.vias === undefined), 'relations old без vias (форма 0.87)');
      const rExt = await inspector.relations(mvExe, { type: 'actor', id: 1, depth: 1, direction: 'out', kinds: 'uses_skill' });
      eq(rExt.ok, true, 'relations extended ok');
      eq(rExt.root, 'actor:1', 'relations extended root');
      eq(rExt.edges.length, 1, 'relations extended фильтр kinds');
      eq(rExt.edges[0].kind, 'uses_skill', 'relations extended kind');
      eq(rExt.depth, 1, 'relations extended depth');
      eq(rExt.direction, 'out', 'relations extended direction');
      const rBad = await inspector.relations(mvExe, { type: 'actor', id: 1, depth: 8 });
      eq(rBad.status, 'invalid_input', 'relations depth=8 invalid_input');
    }

    // ============================================================
    // 2. why: условия, вердикты, блокеры, unknown
    // ============================================================
    {
      resetSnapState();

      // Событие 1: mapLive pageIndex=1 — активная страница 1 (условия выполнены).
      const w1 = await inspector.why(mvExe, { mapId: 1, eventId: 1 });
      eq(w1.ok, true, 'why event1 ok');
      eq(w1.mapId, 1, 'why mapId');
      eq(w1.eventId, 1, 'why eventId');
      eq(w1.currentPage, 1, 'why currentPage из mapLive (1)');
      eq(w1.verdict, 'available', 'why event1 available');
      eq(w1.pages.length, 3, 'why event1: 3 страницы');
      eq(w1.pages[1].active, true, 'page1 active true');
      eq(w1.pages[0].active, false, 'page0 active false');
      eq(w1.pages[2].active, false, 'page2 active false');
      eq(w1.pages[1].verdict, 'available', 'page1 verdict available');
      ok(w1.pages[1].conditions.every(c => c.met === true && c.class === 'game'), 'page1 условия met true, class game');
      eq(w1.pages[2].verdict, 'blocked', 'page2 verdict blocked');

      // Страница 2: self_switch B (выкл) и item 1 (0 шт.) — блокеры;
      // actor 1 в отряде — met true, не блокер.
      const p2 = w1.pages[2];
      eq(p2.blockers.length, 3 - 1, 'page2: 2 блокера');
      const bSelf = p2.blockers.find(b => b.kind === 'self_switch');
      const bItem = p2.blockers.find(b => b.kind === 'item');
      ok(bSelf && bSelf.id === 1 && bSelf.current === false && bSelf.activatable === true, 'блокер self_switch');
      deepEq(bSelf.required, { value: true, ch: 'B' }, 'self_switch required');
      ok(bSelf.action && bSelf.action.act === 'map.eventSelfSwitch' && bSelf.action.args.ch === 'B' && bSelf.action.args.v === true, 'self_switch action');
      ok(bItem && bItem.id === 1 && bItem.current === 0 && bItem.activatable === true, 'блокер item');
      deepEq(bItem.action.args, { kind: 'item', id: 1, n: 1 }, 'item action args');
      ok(!p2.blockers.some(b => b.kind === 'actor'), 'actor в отряде не блокер');
      const cActor = p2.conditions.find(c => c.type === 'actor');
      ok(cActor && cActor.met === true && cActor.blocking === false, 'actor условие met true');
      ok(p2.conditions.every(c => c.met === true || c.met === false), 'met только true/false/null');
      eq(p2.unknown.length, 0, 'page2 unknown пуст');

      // page= параметр: объяснение конкретной страницы.
      const w1p2 = await inspector.why(mvExe, { mapId: 1, eventId: 1, page: 2 });
      eq(w1p2.ok, true, 'why page=2 ok');
      eq(w1p2.verdict, 'blocked', 'why page=2 verdict blocked');
      eq(w1p2.page, 2, 'why page=2 echo');
      const wBadPage = await inspector.why(mvExe, { mapId: 1, eventId: 1, page: 9 });
      eq(wBadPage.status, 'invalid_input', 'why page=9 invalid_input');

      // Скриптовое условие → class unknown, met null, причина script_not_evaluated.
      const w2 = await inspector.why(mvExe, { mapId: 1, eventId: 2 });
      eq(w2.ok, true, 'why event2 ok');
      eq(w2.verdict, 'unknown', 'why event2 unknown');
      eq(w2.pages[0].verdict, 'unknown', 'event2 page unknown');
      const sc = w2.pages[0].conditions[0];
      eq(sc.type, 'unknown', 'скрипт type unknown');
      eq(sc.class, 'unknown', 'скрипт class unknown');
      eq(sc.met, null, 'скрипт met null');
      eq(sc.reason, 'script_not_evaluated', 'скрипт reason');
      eq(sc.activatable, false, 'скрипт activatable false');
      eq(sc.blocking, false, 'скрипт blocking false');
      eq(w2.pages[0].blockers.length, 0, 'скрипт не блокер');
      eq(w2.pages[0].unknown.length, 1, 'один unknown');
      eq(w2.pages[0].unknown[0].field, 'script', 'unknown.field script');
      ok(/test_script\(\)/.test(w2.pages[0].unknown[0].text), 'unknown.text содержит скрипт');

      // Блокеры switch и variable.
      const w3 = await inspector.why(mvExe, { mapId: 1, eventId: 3 });
      eq(w3.ok, true, 'why event3 ok');
      eq(w3.verdict, 'blocked', 'why event3 blocked');
      eq(w3.pages[0].blockers.length, 2, 'event3: 2 блокера');
      const bSw = w3.pages[0].blockers.find(b => b.kind === 'switch');
      const bVar = w3.pages[0].blockers.find(b => b.kind === 'variable');
      ok(bSw && bSw.id === 3 && bSw.current === false && bSw.activatable === true, 'блокер switch 3');
      deepEq(bSw.action, { act: 'switch.set', args: { id: 3, v: true } }, 'switch action');
      ok(bVar && bVar.id === 1 && bVar.current === 5, 'блокер variable 1 current 5');
      deepEq(bVar.required, { min: 7 }, 'variable required min 7');
      ok(bVar.action && bVar.action.act === 'var.set' && bVar.action.args.v === 7, 'variable action var.set v=7');
      eq(bSw.conditionId, 'p0.c1', 'blocker conditionId');
      eq(w3.pages[0].conditions[0].class, 'game', 'class game');

      // Событие без условий — available.
      const w4 = await inspector.why(mvExe, { mapId: 1, eventId: 4 });
      eq(w4.ok, true, 'why event4 ok');
      eq(w4.verdict, 'available', 'why event4 available');
      eq(w4.pages[0].blockers.length, 0, 'event4 без блокеров');
      eq(w4.pages[0].unknown.length, 0, 'event4 без unknown');

      // Не текущая карта: self_switch не проверяем (met null → unknown), switch проверяем.
      const wOff1 = await inspector.why(mvExe, { mapId: 2, eventId: 1 });
      eq(wOff1.ok, true, 'why map2 event1 ok');
      eq(wOff1.currentPage, null, 'не текущая карта: currentPage null');
      eq(wOff1.pages[0].active, null, 'не текущая карта: active null');
      eq(wOff1.verdict, 'unknown', 'не текущая карта + self_switch → unknown');
      eq(wOff1.pages[0].verdict, 'unknown', 'страница unknown');
      eq(wOff1.pages[0].blockers.length, 0, 'self_switch не блокер (неизвестно)');
      ok(wOff1.pages[0].unknown.some(u => u.field === 'self_switch' && /не на текущей карте|недоступен/.test(u.text)), 'unknown про self_switch');
      const swCond = wOff1.pages[0].conditions.find(c => c.type === 'switch');
      ok(swCond && swCond.met === true, 'switch 2 мет true и на не текущей карте');
      const ssCond = wOff1.pages[0].conditions.find(c => c.type === 'self_switch');
      ok(ssCond && ssCond.met === null, 'self_switch met null');
      const wOff2 = await inspector.why(mvExe, { mapId: 2, eventId: 2 });
      eq(wOff2.verdict, 'blocked', 'не текущая карта: switch 3 выкл → blocked');
      ok(wOff2.pages[0].blockers.some(b => b.kind === 'switch' && b.id === 3), 'блокер switch 3 off-map');

      // why без eventId — все события карты.
      const wAll = await inspector.why(mvExe, { mapId: 1 });
      eq(wAll.ok, true, 'why all events ok');
      eq(wAll.eventId, null, 'why all: eventId null');
      eq(wAll.events.length, 4, 'why all: 4 события');
      deepEq(wAll.events.map(e => e.eventId), [1, 2, 3, 4], 'why all: порядок событий');
      deepEq(wAll.events.map(e => e.verdict), ['available', 'unknown', 'blocked', 'available'], 'why all: вердикты');

      // why без живого снимка: не угадывать, met null → unknown.
      snapshotMode = 'none';
      const wNo = await inspector.why(mvExe, { mapId: 1, eventId: 1 });
      eq(wNo.ok, true, 'why без снимка ok');
      eq(wNo.verdict, 'unknown', 'без снимка verdict unknown');
      ok(wNo.pages[0].conditions[0].met === null, 'без снимка met null');
      eq(wNo.pages[0].blockers.length, 0, 'без снимка блокеров нет');
      ok(wNo.pages[0].unknown.length > 0, 'без снимка unknown заполнен');
      snapshotMode = 'on';

      // Ошибки why.
      const whyNoMap = await inspector.why(mvExe, { eventId: 1 });
      eq(whyNoMap.status, 'invalid_input', 'why без mapId invalid_input');
      const whyNf = await inspector.why(mvExe, { mapId: 99, eventId: 1 });
      eq(whyNf.ok, false, 'why map 99 ok:false');
      eq(whyNf.status, 'not_found', 'why map 99 not_found');
      const whyMz = await inspector.why(mzExe, { mapId: 1, eventId: 1 });
      eq(whyMz.ok, true, 'why mz ok');
      eq(whyMz.verdict, 'available', 'why mz available');
    }

    // ============================================================
    // 3. why-map: сводка, фильтры, пагинация
    // ============================================================
    {
      resetSnapState();
      const wm = await inspector.whyMap(mvExe, { mapId: 1 });
      eq(wm.ok, true, 'why-map ok');
      eq(wm.mapId, 1, 'why-map mapId');
      eq(wm.total, 4, 'why-map total 4');
      eq(wm.offset, 0, 'why-map offset 0');
      eq(wm.limit, 200, 'why-map limit 200');
      eq(wm.truncated, false, 'why-map not truncated');
      eq(wm.items.length, 4, 'why-map items 4');
      deepEq(wm.items.map(i => i.eventId), [1, 2, 3, 4], 'why-map порядок по eventId');
      const i1 = wm.items[0];
      eq(i1.name, 'НПС', 'why-map item1 name');
      eq(i1.x, 5, 'why-map item1 x');
      eq(i1.y, 4, 'why-map item1 y');
      eq(i1.activePage, 1, 'why-map item1 activePage из mapLive');
      eq(i1.verdict, 'available', 'why-map item1 verdict');
      eq(i1.blockers.length, 0, 'why-map item1 blockers 0');
      eq(i1.unknownCount, 0, 'why-map item1 unknownCount 0');
      const i2 = wm.items[1];
      eq(i2.verdict, 'unknown', 'why-map item2 unknown');
      eq(i2.unknownCount, 1, 'why-map item2 unknownCount 1');
      const i3 = wm.items[2];
      eq(i3.verdict, 'blocked', 'why-map item3 blocked');
      eq(i3.blockers.length, 2, 'why-map item3 blockers 2');
      ok(i3.blockers.some(b => b.kind === 'switch' && b.id === 3 && b.required && b.required.value === true), 'why-map item3 blocker switch 3 required');
      ok(i3.blockers.some(b => b.kind === 'variable' && b.id === 1 && b.required && b.required.min === 7), 'why-map item3 blocker variable 1 required');

      const wb = await inspector.whyMap(mvExe, { mapId: 1, only: 'blocked' });
      eq(wb.ok, true, 'why-map only=blocked ok');
      eq(wb.total, 1, 'only=blocked total 1');
      eq(wb.items.length, 1, 'only=blocked items 1');
      eq(wb.items[0].eventId, 3, 'only=blocked: event 3');
      const wu = await inspector.whyMap(mvExe, { mapId: 1, only: 'unknown' });
      eq(wu.total, 1, 'only=unknown total 1');
      eq(wu.items[0].eventId, 2, 'only=unknown: event 2');
      eq(wu.items[0].unknownCount, 1, 'only=unknown unknownCount 1');
      const wBadOnly = await inspector.whyMap(mvExe, { mapId: 1, only: 'weird' });
      eq(wBadOnly.status, 'invalid_input', 'why-map only=weird invalid_input');

      // Пагинация: limit/offset/total/truncated.
      const wp1 = await inspector.whyMap(mvExe, { mapId: 1, limit: 2, offset: 0 });
      eq(wp1.total, 4, 'пагинация: total 4');
      eq(wp1.items.length, 2, 'пагинация: 2 элемента');
      eq(wp1.truncated, true, 'пагинация: truncated true');
      deepEq(wp1.items.map(i => i.eventId), [1, 2], 'пагинация: [1,2]');
      const wp2 = await inspector.whyMap(mvExe, { mapId: 1, limit: 2, offset: 2 });
      deepEq(wp2.items.map(i => i.eventId), [3, 4], 'пагинация: [3,4]');
      eq(wp2.truncated, false, 'пагинация: вторая страница не обрезана');
      const wp3 = await inspector.whyMap(mvExe, { mapId: 1, limit: 2, offset: 10 });
      eq(wp3.items.length, 0, 'пагинация: offset за пределами');
      eq(wp3.truncated, false, 'пагинация: offset 10 не truncated');

      // why-map не текущей карты: self_switch → unknown, switch 3 → blocked.
      const wm2 = await inspector.whyMap(mvExe, { mapId: 2 });
      eq(wm2.ok, true, 'why-map map2 ok');
      eq(wm2.total, 2, 'why-map map2 total 2');
      deepEq(wm2.items.map(i => i.verdict), ['unknown', 'blocked'], 'why-map map2 вердикты');
      eq(wm2.items[0].activePage, null, 'why-map map2 activePage null');

      const wmNf = await inspector.whyMap(mvExe, { mapId: 99 });
      eq(wmNf.ok, false, 'why-map map 99 ok:false');
      eq(wmNf.status, 'not_found', 'why-map map 99 not_found');
      const wmNoMap = await inspector.whyMap(mvExe, {});
      eq(wmNoMap.status, 'invalid_input', 'why-map без mapId invalid_input');
    }

    // ============================================================
    // 4. planId: dryRun → confirm, stale_plan, повтор, TTL, no_live_state
    // ============================================================
    {
      resetSnapState();
      const target3 = { type: 'event', mapId: 1, eventId: 3 };

      // dryRun: planId (sha256), expiresAt, consequences, snapshot.available.
      const dry = await inspector.activatePlan(mvExe, { target: target3, conditionIds: ['p0.c1'] });
      eq(dry.ok, true, 'plan dryRun ok');
      eq(dry.dryRun, true, 'plan dryRun true');
      ok(/^[0-9a-f]{64}$/.test(String(dry.planId || '')), 'planId — sha256 hex (64)');
      ok(typeof dry.expiresAt === 'number' && dry.expiresAt > Date.now(), 'expiresAt в будущем (epoch ms)');
      ok(dry.expiresAt - Date.now() <= 61000, 'expiresAt в пределах TTL 60 с');
      eq(dry.snapshot.available, true, 'dryRun snapshot.available true');
      eq(dry.snapshot.reason, '', 'dryRun snapshot.reason пуст');
      eq(dry.plan.length, 1, 'dryRun plan 1');
      const pl = dry.plan[0];
      eq(pl.conditionId, 'p0.c1', 'plan conditionId');
      eq(pl.act, 'switch.set', 'plan act switch.set');
      deepEq(pl.args, { id: 3, v: true }, 'plan args');
      eq(pl.from, false, 'plan from false');
      eq(pl.to, true, 'plan to true');
      ok(Array.isArray(pl.consequences) && pl.consequences.length > 0, 'plan consequences непусты');
      ok(/Переключатель/.test(pl.consequences[0]) && /ВЫКЛ/.test(pl.consequences[0]), 'consequences описывают изменение');

      // confirm с planId: применяет, создаёт снимок, пишет planId в историю.
      const savesBefore = saves.length;
      const applyBefore = calls.apply;
      const r = await inspector.activate(mvExe, {
        target: target3, conditionIds: ['p0.c1'], planId: dry.planId, snapshot: true
      });
      eq(r.ok, true, 'confirm+planId ok');
      eq(r.dryRun, false, 'confirm dryRun false');
      eq(r.applied, 1, 'confirm applied 1');
      eq(r.failed, 0, 'confirm failed 0');
      eq(r.results[0].act, 'switch.set', 'confirm result act');
      eq(r.recheck.metAll, true, 'confirm recheck metAll true');
      eq(r.recheck.conditions[0].current, true, 'confirm recheck current true');
      ok(r.snapshot && /^sn-/.test(r.snapshot.id), 'confirm создал снимок');
      eq(saves.length, savesBefore + 1, 'снимок сохранён один раз');
      eq(calls.apply, applyBefore + 1, 'applyActs вызван один раз');
      eq(swVal(3), true, 'переключатель 3 включён');
      eq(r.planId, dry.planId, 'ответ содержит planId');
      const lastHist = histories[histories.length - 1];
      eq(lastHist.act, 'inspector.activate', 'история: inspector.activate');
      eq(lastHist.args.planId, dry.planId, 'история: planId записан');
      eq(lastHist.args.confirm, true, 'история: confirm записан');
      ok(histories.some(h => h.planId === dry.planId), 'история действий: planId записан');

      // Повтор planId → stale_plan, без снимка и действий.
      const s2 = saves.length;
      const a2 = calls.apply;
      const rep = await inspector.activate(mvExe, {
        target: target3, conditionIds: ['p0.c1'], planId: dry.planId, snapshot: true
      });
      eq(rep.ok, false, 'повтор planId ok:false');
      eq(rep.status, 'stale_plan', 'повтор planId → stale_plan');
      ok(typeof rep.error === 'string' && rep.error.length > 0, 'stale_plan error непуст');
      eq(saves.length, s2, 'повтор planId: снимок не создан');
      eq(calls.apply, a2, 'повтор planId: действия не применены');

      // Подмена состояния между dryRun и confirm → stale_plan (from изменился).
      resetSnapState();
      const dry2 = await inspector.activatePlan(mvExe, { target: target3, conditionIds: ['p0.c1'] });
      eq(dry2.plan[0].from, false, 'dry2 from false');
      snap.switches.find(x => x.id === 3).v = true; // состояние изменили извне
      const s3 = saves.length;
      const a3 = calls.apply;
      const stale = await inspector.activate(mvExe, {
        target: target3, conditionIds: ['p0.c1'], planId: dry2.planId, snapshot: true
      });
      eq(stale.ok, false, 'подмена состояния ok:false');
      eq(stale.status, 'stale_plan', 'подмена состояния → stale_plan');
      ok(/устарел/.test(String(stale.error || '')), 'stale_plan error про устаревший план');
      eq(saves.length, s3, 'stale_plan: снимок не создан');
      eq(calls.apply, a3, 'stale_plan: действия не применены');
      eq(swVal(3), true, 'stale_plan: состояние не откатывалось и не менялось');

      // planId привязан к цели: другой target → stale_plan.
      resetSnapState();
      const dry3 = await inspector.activatePlan(mvExe, { target: target3, conditionIds: ['p0.c1'] });
      const wrongTarget = await inspector.activate(mvExe, {
        target: { type: 'event', mapId: 1, eventId: 4 }, conditionIds: ['p0.c1'], planId: dry3.planId, snapshot: true
      });
      eq(wrongTarget.ok, false, 'чужой target ok:false');
      eq(wrongTarget.status, 'stale_plan', 'чужой target → stale_plan');

      // planId привязан к exe: другая игра (тот же каталог данных) → stale_plan.
      resetSnapState();
      const dry4 = await inspector.activatePlan(mvExe, { target: target3, conditionIds: ['p0.c1'] });
      const wrongExe = await inspector.activate(otherExe, {
        target: target3, conditionIds: ['p0.c1'], planId: dry4.planId, snapshot: true
      });
      eq(wrongExe.ok, false, 'чужой exe ok:false');
      eq(wrongExe.status, 'stale_plan', 'чужой exe → stale_plan');

      // TTL 60 с: по истечении confirm → stale_plan.
      resetSnapState();
      let fakeNow = 1000000;
      const inspTtl = createInspector(baseDeps({ now: () => fakeNow, planTtlMs: 60000 }));
      const dryTtl = await inspTtl.activatePlan(mvExe, { target: target3, conditionIds: ['p0.c1'] });
      eq(dryTtl.expiresAt, 1060000, 'TTL: expiresAt = now + 60000');
      fakeNow += 59999;
      const sTtl = saves.length;
      const okBefore = await inspTtl.activate(mvExe, { target: target3, conditionIds: ['p0.c1'], planId: dryTtl.planId, snapshot: false });
      eq(okBefore.ok, true, 'TTL: до истечения confirm проходит');
      // План израсходован; второй dryRun и проверка истечения.
      resetSnapState();
      const dryTtl2 = await inspTtl.activatePlan(mvExe, { target: target3, conditionIds: ['p0.c1'] });
      fakeNow += 61000;
      const aTtl = calls.apply;
      const exp = await inspTtl.activate(mvExe, { target: target3, conditionIds: ['p0.c1'], planId: dryTtl2.planId, snapshot: true });
      eq(exp.ok, false, 'TTL: истёкший planId ok:false');
      eq(exp.status, 'stale_plan', 'TTL: истёкший planId → stale_plan');
      ok(/истёк/.test(String(exp.error || '')), 'TTL: error про истечение');
      eq(calls.apply, aTtl, 'TTL: действия не применены');
      ok(saves.length >= sTtl, 'TTL: счётчик снимков согласован');

      // 0.93 (SEC-03): легаси-режим без planId удалён — активация отклоняется.
      resetSnapState();
      const aLeg0 = calls.apply;
      const legacy = await inspector.activate(mvExe, {
        target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c2'], snapshot: true
      });
      eq(legacy.ok, false, 'без planId: ok false');
      eq(legacy.status, 'stale_plan', 'без planId: stale_plan');
      eq(calls.apply, aLeg0, 'без planId: действия не применены');
      eq(snap.variables.find(v => v.id === 1).v, 5, 'без planId: значение не изменено (5)');

      // Без живого снимка: no_live_state, пустой снимок не создаётся.
      resetSnapState();
      snapshotMode = 'none';
      const sNo = saves.length;
      const aNo = calls.apply;
      const dryNo = await inspector.activatePlan(mvExe, {
        target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c1']
      });
      eq(dryNo.ok, true, 'no_live dryRun ok');
      eq(dryNo.snapshot.available, false, 'no_live dryRun snapshot.available false');
      ok(typeof dryNo.snapshot.reason === 'string' && dryNo.snapshot.reason.length > 0, 'no_live dryRun snapshot.reason');
      ok(/^[0-9a-f]{64}$/.test(String(dryNo.planId || '')), 'no_live dryRun planId есть');
      const noLive = await inspector.activate(mvExe, {
        target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c1'], planId: dryNo.planId, snapshot: true
      });
      eq(noLive.ok, false, 'no_live confirm ok:false');
      eq(noLive.status, 'no_live_state', 'no_live confirm → no_live_state');
      eq(saves.length, sNo, 'no_live: пустой снимок не создан');
      eq(calls.apply, aNo, 'no_live: действия не применены');
      const noLive2 = await inspector.activate(mvExe, {
        target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c1'], snapshot: true
      });
      eq(noLive2.ok, false, 'no_live без planId ok:false');
      eq(noLive2.status, 'no_live_state', 'no_live без planId → no_live_state');
      eq(saves.length, sNo, 'no_live без planId: снимок не создан');
      eq(calls.apply, aNo, 'no_live без planId: действия не применены');
      // Совместимость 0.87: неподключённая игра (таймаут хука) → game_not_connected.
      snapshotMode = 'timeout';
      const noConn = await inspector.activate(mvExe, {
        target: { type: 'event', mapId: 1, eventId: 1 }, conditionIds: ['p1.c1'], snapshot: true
      });
      eq(noConn.ok, false, 'timeout confirm ok:false');
      eq(noConn.status, 'game_not_connected', 'timeout confirm → game_not_connected (совместимость)');
      eq(saves.length, sNo, 'timeout: снимок не создан');
      eq(calls.apply, aNo, 'timeout: действия не применены');
      snapshotMode = 'on';
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
  }

  console.log('inspector-graph-why-090.test.js: ok (' + checks + ' проверок)');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error('inspector-graph-why-090.test.js: FAIL');
  console.error(e && e.stack || e);
  process.exit(1);
});
