'use strict';
// ============================================================
// 0.92 — редактор карт (server/mapeditor.js):
//   1) MV: findMaps/readMap/patchMap (события x/y/условия/триггер/
//      графика, addEvents/removeEvents, tiles, note/displayName);
//   2) бэкап обязателен и содержит исходный файл; dryRun не пишет;
//   3) ошибки: id/traversal/выход за карту/неизвестные поля/бэкап;
//   4) MZ-раскладка data/Map001.json;
//   5) liveActs: массив действий cheatmv для живой карты;
//   6) eventCommandsSummary/listTextCommands: тексты 401/405/102+402/101/105;
//   7) RGSS: без файлов не падает; синтетическая карта только для чтения.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const me = require('../server/mapeditor');
const rgssscripts = require('../server/rgssscripts');
const cheatmv = require('../server/cheatmv');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot092-map-'));
const cleanup = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ } };

function mkdirp(p) { fs.mkdirSync(p, { recursive: true }); }
function writeJson(p, obj) { fs.writeFileSync(p, JSON.stringify(obj)); }
function evId(list) { return list.map(x => x.id); }

// ------------------------------------------------------------
// Фикстуры
// ------------------------------------------------------------
function baseConditions(over) {
  return Object.assign({
    actorId: 1, actorValid: false,
    itemId: 1, itemValid: false,
    selfSwitchCh: 'A', selfSwitchValid: false,
    switch1Id: 1, switch1Valid: false,
    switch2Id: 1, switch2Valid: false,
    variableId: 1, variableValid: false, variableValue: 0
  }, over || {});
}
function basePage(over) {
  return Object.assign({
    conditions: baseConditions(),
    direction: 2,
    pattern: 0,
    image: { characterName: '', characterIndex: 0, direction: 2, pattern: 0 },
    moveType: 0,
    moveSpeed: 3,
    moveFrequency: 3,
    moveRoute: { list: [{ code: 0, parameters: [] }], repeat: true, skippable: false, wait: false },
    priorityType: 0,
    through: false,
    walkAnime: true,
    stepAnime: false,
    directionFix: false,
    trigger: 0,
    list: [{ code: 0, indent: 0, parameters: [] }]
  }, over || {});
}

const dialogList = [
  { code: 101, indent: 0, parameters: ['Actor1', 0, 0, 2, 'Guide'] },
  { code: 401, indent: 0, parameters: ['Hello traveler!'] },
  { code: 401, indent: 0, parameters: ['Welcome to the village.'] },
  { code: 102, indent: 0, parameters: [['Yes', 'No'], 1, 0, 2, 0] },
  { code: 402, indent: 1, parameters: [0, 'Yes'] },
  { code: 401, indent: 1, parameters: ['Great!'] },
  { code: 0, indent: 1, parameters: [] },
  { code: 402, indent: 1, parameters: [1, 'No'] },
  { code: 105, indent: 1, parameters: [2, false] },
  { code: 405, indent: 1, parameters: ['Maybe later...'] },
  { code: 0, indent: 1, parameters: [] },
  { code: 0, indent: 0, parameters: [] }
];

function map001() {
  return {
    width: 10, height: 8, tilesetId: 1,
    data: Array.from({ length: 10 * 8 * 6 }, (_, i) => i % 5),
    events: [
      null,
      {
        id: 1, name: 'NPC', x: 2, y: 3, note: '',
        pages: [
          basePage({
            trigger: 0, priorityType: 1,
            image: { characterName: 'Actor1', characterIndex: 1, direction: 2, pattern: 0 },
            list: dialogList
          }),
          basePage({
            trigger: 1,
            conditions: baseConditions({ switch1Valid: true, switch1Id: 3 }),
            list: [{ code: 0, indent: 0, parameters: [] }]
          })
        ]
      },
      {
        id: 2, name: 'Chest', x: 5, y: 5, note: '',
        pages: [basePage({ trigger: 0, priorityType: 2, list: [{ code: 0, indent: 0, parameters: [] }] })]
      }
    ],
    note: ''
  };
}

function map002() {
  return {
    width: 6, height: 6, tilesetId: 1,
    data: Array.from({ length: 6 * 6 * 6 }, () => 0),
    events: [
      null,
      { id: 1, name: 'A', x: 1, y: 1, pages: [basePage()] },
      { id: 2, name: 'B', x: 2, y: 2, pages: [basePage()] },
      null
    ],
    note: ''
  };
}

// ------------------------------------------------------------
// 1. MV: findMaps + readMap
// ------------------------------------------------------------
const mvDir = path.join(tmp, 'GameMV');
mkdirp(path.join(mvDir, 'www', 'js'));
mkdirp(path.join(mvDir, 'www', 'data'));
fs.writeFileSync(path.join(mvDir, 'www', 'index.html'), '<html></html>');
fs.writeFileSync(path.join(mvDir, 'www', 'js', 'rpg_objects.js'), '// mv marker');
fs.writeFileSync(path.join(mvDir, 'Game.exe'), 'x');
const mvExe = path.join(mvDir, 'Game.exe');
const mvMap1 = path.join(mvDir, 'www', 'data', 'Map001.json');
writeJson(mvMap1, map001());
writeJson(path.join(mvDir, 'www', 'data', 'Map002.json'), map002());
writeJson(path.join(mvDir, 'www', 'data', 'Map010.json'), {
  width: 5, height: 5, tilesetId: 1, data: Array(5 * 5 * 6).fill(0), events: [null], note: ''
});
writeJson(path.join(mvDir, 'www', 'data', 'MapInfos.json'), [
  null,
  { id: 1, name: 'Village', order: 1 },
  { id: 2, name: 'Cave', order: 2 },
  { id: 10, name: 'Secret', order: 3 }
]);

{
  const r = me.findMaps(mvExe);
  assert.strictEqual(r.ok, true, 'findMaps ok');
  assert.strictEqual(r.engine, 'mv', 'findMaps engine mv');
  assert.deepStrictEqual(evId(r.maps), [1, 2, 10], 'findMaps: сортировка по id, MapInfos не карта');
  assert.deepStrictEqual(r.maps.map(x => x.rel), [
    'www/data/Map001.json', 'www/data/Map002.json', 'www/data/Map010.json'
  ], 'findMaps: rel пути');
  assert.strictEqual(r.maps[0].name, 'Village', 'findMaps: имя из MapInfos');
  assert.strictEqual(r.maps[1].name, 'Cave');
  assert.ok(r.maps.every(x => typeof x.id === 'number'), 'id — число');
  // Путь к каталогу игры вместо exe тоже принимается.
  const rd = me.findMaps(mvDir);
  assert.strictEqual(rd.ok, true);
  assert.deepStrictEqual(evId(rd.maps), [1, 2, 10]);
}

{
  const r = me.readMap(mvExe, 1);
  assert.strictEqual(r.ok, true, 'readMap ok');
  assert.strictEqual(r.engine, 'mv');
  assert.strictEqual(r.mapId, 1);
  assert.strictEqual(r.rel, 'www/data/Map001.json');
  assert.strictEqual(r.width, 10);
  assert.strictEqual(r.height, 8);
  assert.strictEqual(r.tilesetId, 1);
  assert.strictEqual(r.editable, true, 'MV editable:true');
  assert.strictEqual(r.note, '');
  assert.strictEqual(r.events.length, 2, 'два события (null пропущен)');
  const e1 = r.events[0];
  assert.strictEqual(e1.id, 1);
  assert.strictEqual(e1.name, 'NPC');
  assert.strictEqual(e1.x, 2);
  assert.strictEqual(e1.y, 3);
  assert.strictEqual(e1.pages.length, 2);
  const p0 = e1.pages[0];
  assert.strictEqual(p0.index, 0);
  assert.strictEqual(p0.trigger, 0);
  assert.strictEqual(p0.priorityType, 1);
  assert.strictEqual(p0.through, false);
  assert.strictEqual(p0.direction, 2);
  assert.strictEqual(p0.graphic.characterName, 'Actor1');
  assert.strictEqual(p0.graphic.characterIndex, 1);
  assert.strictEqual(p0.listLen, dialogList.length);
  assert.strictEqual(p0.commands.length, dialogList.length);
  assert.strictEqual(p0.commands[1].code, 401);
  assert.deepStrictEqual(p0.commands[1].params, ['Hello traveler!']);
  assert.ok(Array.isArray(p0.textCommands) && p0.textCommands.length > 0, 'textCommands на странице');
  assert.strictEqual(e1.pages[1].conditions.switch1Valid, true);
  assert.strictEqual(e1.pages[1].conditions.switch1Id, 3);
  assert.strictEqual(r.events[1].id, 2);
  assert.ok(r.raw && r.raw.width === 10 && Array.isArray(r.raw.data), 'raw присутствует');
  // mapId строкой из цифр — допустим.
  const rs = me.readMap(mvExe, '1');
  assert.strictEqual(rs.ok, true);
  assert.strictEqual(rs.mapId, 1);

  // Без raw по opts.includeRaw:false — сводка та же.
  const nr = me.readMap(mvExe, 1, { includeRaw: false });
  assert.strictEqual(nr.ok, true);
  assert.strictEqual(nr.raw, undefined);
  assert.strictEqual(nr.events.length, 2);
}

// ------------------------------------------------------------
// 2. listTextCommands + eventCommandsSummary
// ------------------------------------------------------------
{
  const r = me.readMap(mvExe, 1);
  const cmds = r.events[0].pages[0].commands;
  const t = me.listTextCommands(cmds);
  assert.ok(Array.isArray(t));
  const hdr = t.find(x => x.code === 101);
  assert.ok(hdr && hdr.kind === 'textHeader' && hdr.text === 'Guide', '101: имя говорящего');
  assert.ok(Array.isArray(hdr.params) && hdr.params[0] === 'Actor1', '101: параметры сохранены');
  assert.ok(t.some(x => x.code === 105 && x.kind === 'scrollHeader' && Array.isArray(x.params)), '105: параметры заголовка');
  assert.deepStrictEqual(t.filter(x => x.code === 401).map(x => x.text),
    ['Hello traveler!', 'Welcome to the village.', 'Great!'], '401: строки текста');
  assert.deepStrictEqual(t.filter(x => x.code === 102).map(x => x.text), ['Yes', 'No'], '102: варианты выбора');
  assert.deepStrictEqual(t.filter(x => x.code === 102).map(x => x.choiceIndex), [0, 1], '102: индексы выбора');
  assert.deepStrictEqual(t.filter(x => x.code === 402).map(x => x.text), ['Yes', 'No'], '402: ветки выбора');
  assert.deepStrictEqual(t.filter(x => x.code === 405).map(x => x.text), ['Maybe later...'], '405: прокрутка');
  assert.deepStrictEqual(me.listTextCommands(null), [], 'listTextCommands(null) -> []');

  const rawMap = JSON.parse(fs.readFileSync(mvMap1, 'utf8'));
  const s1 = me.eventCommandsSummary(rawMap);
  assert.strictEqual(s1.ok, true);
  assert.strictEqual(s1.width, 10);
  assert.strictEqual(s1.events, 2);
  assert.strictEqual(s1.pages, 3);
  assert.ok(s1.textCommands.some(x => x.eventId === 1 && x.text === 'Hello traveler!' && x.code === 401));
  assert.ok(s1.textCommands.some(x => x.eventId === 1 && x.text === 'Yes' && x.code === 102));
  assert.ok(s1.textCommands.some(x => x.eventId === 1 && x.text === 'Maybe later...' && x.code === 405));
  const s2 = me.eventCommandsSummary(r);
  assert.strictEqual(s2.ok, true);
  assert.strictEqual(s2.events, 2);
  assert.ok(s2.textCommands.some(x => x.kind === 'speaker' || (x.code === 101 && x.text === 'Guide')));
  const s3 = me.eventCommandsSummary(nrNoRaw(r));
  assert.strictEqual(s3.ok, true, 'сводка по readMap без raw');
  assert.ok(s3.textCommands.some(x => x.text === 'Great!'));
}
function nrNoRaw(r) {
  const c = JSON.parse(JSON.stringify(r));
  delete c.raw;
  return c;
}

// ------------------------------------------------------------
// 3. patchMap: dryRun, события (x/y/условия/триггер/графика), note/displayName, бэкап
// ------------------------------------------------------------
{
  const origBuf = fs.readFileSync(mvMap1);
  const patch = {
    events: {
      1: {
        x: 4, y: 5, name: 'Greeter',
        pages: [{
          index: 0,
          trigger: 3,
          priorityType: 2,
          through: true,
          conditions: { switch1Valid: true, switch1Id: 5, variableValid: true, variableId: 2, variableValue: 7 },
          graphic: { characterName: 'People1', characterIndex: 2, direction: 4, pattern: 1 }
        }]
      }
    },
    note: 'hello note',
    displayName: 'Village Square'
  };

  const dry = me.patchMap(mvExe, 1, patch, { dryRun: true });
  assert.strictEqual(dry.ok, true, 'dryRun ok');
  assert.strictEqual(dry.dryRun, true);
  assert.strictEqual(dry.backup, null, 'dryRun: бэкап не создаётся');
  assert.strictEqual(dry.changed.events, 1);
  assert.strictEqual(dry.changed.note, true);
  assert.strictEqual(dry.changed.displayName, true);
  assert.ok(fs.readFileSync(mvMap1).equals(origBuf), 'dryRun не пишет файл');
  assert.strictEqual(fs.existsSync(path.join(mvDir, '.ot-backups')), false, 'dryRun не создаёт .ot-backups');

  const r = me.patchMap(mvExe, 1, patch);
  assert.strictEqual(r.ok, true, 'patchMap ok');
  assert.strictEqual(r.mapId, 1);
  assert.strictEqual(r.engine, 'mv');
  assert.strictEqual(r.editable, true);
  assert.strictEqual(typeof r.backup, 'string');
  assert.ok(fs.existsSync(r.backup), 'бэкап создан');
  assert.ok(fs.readFileSync(r.backup).equals(origBuf), 'бэкап содержит исходный файл байт-в-байт');
  assert.strictEqual(path.basename(r.backup), 'Map001.json', 'имя файла бэкапа сохранено');
  assert.ok(r.backup.indexOf(path.join('.ot-backups', 'map-')) >= 0, 'бэкап в .ot-backups/map-<ts>-...');
  assert.ok(typeof r.backupRel === 'string' && r.backupRel.startsWith('.ot-backups/'), 'backupRel');
  assert.deepStrictEqual(r.changed, {
    events: 1, added: [], removed: [], tiles: 0, note: true, displayName: true
  });
  assert.ok(r.bytes > 0);

  const parsed = JSON.parse(fs.readFileSync(mvMap1, 'utf8'));
  assert.strictEqual(typeof parsed.width, 'number');
  assert.strictEqual(parsed.width, 10);
  assert.ok(Array.isArray(parsed.events) && parsed.events[0] === null, 'events — массив с null на 0');
  const ev = parsed.events[1];
  assert.strictEqual(ev.x, 4);
  assert.strictEqual(ev.y, 5);
  assert.strictEqual(ev.name, 'Greeter');
  const pg = ev.pages[0];
  assert.strictEqual(pg.trigger, 3);
  assert.strictEqual(pg.priorityType, 2);
  assert.strictEqual(pg.through, true);
  assert.strictEqual(pg.conditions.switch1Valid, true);
  assert.strictEqual(pg.conditions.switch1Id, 5);
  assert.strictEqual(pg.conditions.variableValid, true);
  assert.strictEqual(pg.conditions.variableId, 2);
  assert.strictEqual(pg.conditions.variableValue, 7);
  assert.strictEqual(pg.conditions.selfSwitchValid, false, 'незаданные условия сохранены');
  assert.strictEqual(pg.conditions.actorValid, false);
  assert.strictEqual(pg.image.characterName, 'People1');
  assert.strictEqual(pg.image.characterIndex, 2);
  assert.strictEqual(pg.image.direction, 4);
  assert.strictEqual(pg.image.pattern, 1);
  assert.strictEqual(ev.pages.length, 2, 'вторая страница не тронута');
  assert.strictEqual(ev.pages[1].conditions.switch1Id, 3);
  assert.ok(Array.isArray(pg.list) && pg.list.length === dialogList.length, 'список команд сохранён');
  assert.strictEqual(parsed.note, 'hello note');
  assert.strictEqual(parsed.displayName, 'Village Square');
  assert.strictEqual(parsed.events[2].id, 2, 'событие 2 не тронуто');
  assert.strictEqual(parsed.data.length, 10 * 8 * 6);
}

// ------------------------------------------------------------
// 4. addEvents/removeEvents/tiles + ошибки валидации (Map002)
// ------------------------------------------------------------
{
  const map2 = path.join(mvDir, 'www', 'data', 'Map002.json');
  const o1 = me.patchMap(mvExe, 2, { removeEvents: [1] });
  assert.strictEqual(o1.ok, true);
  assert.deepStrictEqual(o1.changed.removed, [1]);
  assert.ok(typeof o1.backup === 'string' && fs.existsSync(o1.backup));
  let parsed = JSON.parse(fs.readFileSync(map2, 'utf8'));
  assert.strictEqual(parsed.events[1], null, 'null на месте удалённого');
  assert.strictEqual(parsed.events[2].id, 2);
  assert.deepStrictEqual(o1.changed.added, []);

  const add = {
    addEvents: [{
      x: 3, y: 4, name: 'NewOne',
      pages: [{
        trigger: 1, priorityType: 2, through: true,
        conditions: { selfSwitchValid: true, selfSwitchCh: 'B' },
        graphic: { characterName: 'People2', characterIndex: 3 },
        list: [
          { code: 401, indent: 0, parameters: ['New event text'] },
          { code: 0, indent: 0, parameters: [] }
        ]
      }]
    }]
  };
  const o2 = me.patchMap(mvExe, 2, add);
  assert.strictEqual(o2.ok, true, 'addEvents ok');
  assert.deepStrictEqual(o2.changed.added, [3], 'new id = max+1 = 3');
  parsed = JSON.parse(fs.readFileSync(map2, 'utf8'));
  assert.strictEqual(parsed.events[1], null);
  assert.strictEqual(parsed.events[3].id, 3);
  assert.strictEqual(parsed.events[3].name, 'NewOne');
  assert.strictEqual(parsed.events[3].x, 3);
  assert.strictEqual(parsed.events[3].y, 4);
  const np = parsed.events[3].pages[0];
  assert.strictEqual(np.trigger, 1);
  assert.strictEqual(np.priorityType, 2);
  assert.strictEqual(np.through, true);
  assert.strictEqual(np.conditions.selfSwitchValid, true);
  assert.strictEqual(np.conditions.selfSwitchCh, 'B');
  assert.strictEqual(np.conditions.switch1Valid, false);
  assert.strictEqual(np.image.characterName, 'People2');
  assert.strictEqual(np.image.characterIndex, 3);
  assert.strictEqual(np.image.direction, 2);
  assert.strictEqual(np.list.length, 2);
  assert.strictEqual(np.list[0].code, 401);

  // Явный id 7: массив растягивается null-ами, id не совпадает с существующими.
  const o3 = me.patchMap(mvExe, 2, { addEvents: [{ id: 7, x: 5, y: 5, name: 'Seven' }] });
  assert.strictEqual(o3.ok, true);
  assert.deepStrictEqual(o3.changed.added, [7]);
  parsed = JSON.parse(fs.readFileSync(map2, 'utf8'));
  assert.strictEqual(parsed.events.length, 8);
  assert.strictEqual(parsed.events[4], null);
  assert.strictEqual(parsed.events[7].id, 7);
  assert.strictEqual(parsed.events[7].name, 'Seven');
  assert.strictEqual(parsed.events[7].pages.length, 1, 'страница по умолчанию');
  assert.strictEqual(parsed.events[7].pages[0].trigger, 0);

  // Явный существующий id — отказ, файл не меняется.
  let before = fs.readFileSync(map2);
  let e = me.patchMap(mvExe, 2, { addEvents: [{ id: 2, x: 0, y: 0 }] });
  assert.strictEqual(e.ok, false, 'addEvents не перезаписывает существующее');
  assert.strictEqual(e.status, 'invalid_input');
  assert.ok(fs.readFileSync(map2).equals(before), 'файл не изменён при ошибке');

  // Дубликат id внутри addEvents.
  e = me.patchMap(mvExe, 2, { addEvents: [{ id: 9, x: 0, y: 0 }, { id: 9, x: 1, y: 1 }] });
  assert.strictEqual(e.ok, false);
  assert.strictEqual(e.status, 'invalid_input');

  // Выход за карту при добавлении.
  e = me.patchMap(mvExe, 2, { addEvents: [{ x: 6, y: 0 }] });
  assert.strictEqual(e.ok, false);
  assert.strictEqual(e.status, 'invalid_input');
  e = me.patchMap(mvExe, 2, { addEvents: [{ x: 0, y: -1 }] });
  assert.strictEqual(e.ok, false);
  e = me.patchMap(mvExe, 2, { addEvents: [{ x: '1', y: 0 }] });
  assert.strictEqual(e.ok, false);

  // tiles
  const t = me.patchMap(mvExe, 2, { tiles: [{ start: 0, data: [1, 2, 3] }, { start: 100, data: [7, 8] }] });
  assert.strictEqual(t.ok, true, 'tiles ok');
  assert.strictEqual(t.changed.tiles, 2);
  parsed = JSON.parse(fs.readFileSync(map2, 'utf8'));
  assert.deepStrictEqual(parsed.data.slice(0, 3), [1, 2, 3]);
  assert.deepStrictEqual(parsed.data.slice(100, 102), [7, 8]);
  assert.strictEqual(parsed.data.length, 6 * 6 * 6);

  before = fs.readFileSync(map2);
  e = me.patchMap(mvExe, 2, { tiles: [{ start: 214, data: [1, 2, 3] }] });
  assert.strictEqual(e.ok, false, 'tiles: выход за карту');
  assert.strictEqual(e.status, 'invalid_input');
  e = me.patchMap(mvExe, 2, { tiles: [{ start: 0, data: [1, 'x'] }] });
  assert.strictEqual(e.ok, false);
  e = me.patchMap(mvExe, 2, { tiles: [{ start: -1, data: [1] }] });
  assert.strictEqual(e.ok, false);
  e = me.patchMap(mvExe, 2, { tiles: [{ start: 0, data: [1], extra: 1 }] });
  assert.strictEqual(e.ok, false);
  assert.ok(fs.readFileSync(map2).equals(before), 'ошибочные патчи не пишут файл');

  // note
  const n = me.patchMap(mvExe, 2, { note: 'line1\nline2' });
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.changed.note, true);
  parsed = JSON.parse(fs.readFileSync(map2, 'utf8'));
  assert.strictEqual(parsed.note, 'line1\nline2');

  // Пустой патч — без записи и без бэкапа.
  before = fs.readFileSync(map2);
  const noop = me.patchMap(mvExe, 2, {});
  assert.strictEqual(noop.ok, true);
  assert.strictEqual(noop.unchanged, true);
  assert.strictEqual(noop.backup, null);
  assert.ok(fs.readFileSync(map2).equals(before));
}

// ------------------------------------------------------------
// 5. Ошибки: id/traversal/поля/события/условия/бэкап
// ------------------------------------------------------------
{
  const map2 = path.join(mvDir, 'www', 'data', 'Map002.json');
  const before = fs.readFileSync(map2);

  // Некорректные mapId (в т.ч. traversal).
  for (const bad of [0, 10000, -1, 1.5, null, undefined, '', '0', '10000', '..', '../Map001', '1/../2', '1.json', 'abc', ' 1', '1e2']) {
    for (const fn of ['readMap', 'patchMap']) {
      const r = fn === 'readMap' ? me.readMap(mvExe, bad) : me.patchMap(mvExe, bad, { note: 'x' });
      assert.strictEqual(r.ok, false, fn + ': плохой id должен отклоняться: ' + String(bad));
      assert.strictEqual(r.status, 'invalid_input', fn + ': статус invalid_input для ' + String(bad));
    }
  }
  // Файл-ловушка вне каталога игры не должен быть затронут traversal-попыткой.
  const sentinel = path.join(tmp, 'Map001.json');
  fs.writeFileSync(sentinel, 'SENTINEL');
  const eTr = me.patchMap(mvExe, '../Map001', { note: 'hack' });
  assert.strictEqual(eTr.ok, false);
  assert.strictEqual(fs.readFileSync(sentinel, 'utf8'), 'SENTINEL', 'файл вне игры не изменён');
  const rTr = me.readMap(mvExe, '../Map001');
  assert.strictEqual(rTr.ok, false);
  assert.strictEqual(rTr.status, 'invalid_input');

  // Несуществующая карта/событие.
  let r = me.readMap(mvExe, 999);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.status, 'not_found');
  r = me.patchMap(mvExe, 999, { note: 'x' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.status, 'not_found');
  r = me.patchMap(mvExe, 2, { events: { 99: { x: 1 } } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.status, 'not_found');
  r = me.patchMap(mvExe, 2, { removeEvents: [99] });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.status, 'not_found');

  // Неизвестные поля (400 / invalid_input).
  for (const badPatch of [
    { foo: 1 },
    { events: { 2: { z: 1 } } },
    { events: { 2: { x: 1, bad: true } } },
    { events: { 2: { pages: [{ index: 0, foo: 1 }] } } },
    { events: { 2: { pages: [{ index: 0, conditions: { nope: 1 } }] } } },
    { events: { 2: { pages: [{ index: 0, graphic: { foo: 1 } }] } } },
    { addEvents: [{ x: 0, y: 0, bad: 1 }] },
    { tiles: [{ start: 0, data: [1], bad: 1 }] },
    { note: 123 },
    { displayName: 42 },
    { events: { 'abc': { x: 1 } } }
  ]) {
    const rr = me.patchMap(mvExe, 2, badPatch);
    assert.strictEqual(rr.ok, false, 'неизвестное поле отклонено: ' + JSON.stringify(badPatch));
    assert.strictEqual(rr.status, 'invalid_input', 'статус invalid_input: ' + JSON.stringify(badPatch));
  }
  // Не объект patch.
  for (const bad of [null, [], 'x', 5]) {
    const rr = me.patchMap(mvExe, 2, bad);
    assert.strictEqual(rr.ok, false);
    assert.strictEqual(rr.status, 'invalid_input');
  }

  // Выход за карту/типы.
  const bads = [
    { events: { 2: { x: 6 } } },        // width 6 -> x 0..5
    { events: { 2: { x: -1 } } },
    { events: { 2: { y: 6 } } },
    { events: { 2: { x: 1.5 } } },
    { events: { 2: { name: 42 } } },
    { events: { 2: { pages: [{ index: 0, trigger: 9 }] } } },
    { events: { 2: { pages: [{ index: 0, trigger: '0' }] } } },
    { events: { 2: { pages: [{ index: 0, priorityType: 3 }] } } },
    { events: { 2: { pages: [{ index: 0, through: 'yes' }] } } },
    { events: { 2: { pages: [{ index: 0, conditions: { switch1Valid: 'true' } }] } } },
    { events: { 2: { pages: [{ index: 0, conditions: { switch1Id: 0 } }] } } },
    { events: { 2: { pages: [{ index: 0, conditions: { variableValue: 1.5 } }] } } },
    { events: { 2: { pages: [{ index: 0, conditions: { selfSwitchCh: 'E' } }] } } },
    { events: { 2: { pages: [{ index: 0, graphic: { direction: 5 } }] } } },
    { events: { 2: { pages: [{ index: 0, graphic: { characterIndex: 8 } }] } } },
    { events: { 2: { pages: [{ index: 0, graphic: { characterName: '../secret' } }] } } },
    { events: { 2: { pages: [{ index: 5, trigger: 0 }] } } },
    { events: { 2: { pages: [{ trigger: 0 }] } } },
    { events: { 2: { pages: [{ index: 0 }, { index: 0 }] } } },
    { removeEvents: [2, 2] },
    { events: { 2: { x: 1 } }, removeEvents: [2] },
    { addEvents: [{ id: 2, x: 0, y: 0 }], removeEvents: [2] }
  ];
  for (const bp of bads) {
    const rr = me.patchMap(mvExe, 2, bp);
    assert.strictEqual(rr.ok, false, 'должно отклоняться: ' + JSON.stringify(bp));
    assert.strictEqual(rr.status, 'invalid_input', 'статус: ' + JSON.stringify(bp));
  }
  assert.ok(fs.readFileSync(map2).equals(before), 'после всех ошибок файл не изменён');

  // backupDir: успешный пользовательский каталог (структура rel сохраняется).
  const customBak = path.join(tmp, 'my-backups');
  const okB = me.patchMap(mvExe, 2, { displayName: 'Custom Backups' }, { backupDir: customBak });
  assert.strictEqual(okB.ok, true);
  const customFile = path.join(customBak, 'www', 'data', 'Map002.json');
  assert.ok(fs.existsSync(customFile), 'бэкап в opts.backupDir с сохранением rel/имени');
  assert.ok(fs.readFileSync(customFile).equals(before), 'содержимое пользовательского бэкапа — исходник');

  // Отказ создать бэкап → patchMap отказывает и НЕ пишет карту.
  const blocker = path.join(tmp, 'not-a-dir');
  fs.writeFileSync(blocker, 'x');
  const afterOkB = fs.readFileSync(map2);
  const failBak = me.patchMap(mvExe, 2, { note: 'MUST NOT WRITE' }, { backupDir: path.join(blocker, 'sub') });
  assert.strictEqual(failBak.ok, false, 'без бэкапа записи нет');
  assert.strictEqual(failBak.status, 'backup_failed');
  assert.strictEqual(failBak.backup, null);
  assert.ok(fs.readFileSync(map2).equals(afterOkB), 'карта не изменена при отказе бэкапа');

  // .otbak-режим (резервная копия рядом с файлом).
  const ot = me.patchMap(mvExe, 2, { note: 'otbak note' }, { backupMode: 'otbak' });
  assert.strictEqual(ot.ok, true);
  assert.ok(ot.backup.endsWith('Map002.json.otbak'), 'бэкап .otbak: ' + ot.backup);
  assert.ok(fs.readFileSync(ot.backup).equals(afterOkB), '.otbak содержит исходник');
  const ot2 = me.patchMap(mvExe, 2, { note: 'otbak note 2' }, { backupMode: 'otbak' });
  assert.strictEqual(ot2.ok, true);
  assert.ok(ot2.backup !== ot.backup, 'существующий .otbak не перезаписывается');
  assert.ok(fs.readFileSync(ot.backup).equals(afterOkB), 'первый .otbak не тронут');
}

// ------------------------------------------------------------
// 6. MZ-раскладка data/Map001.json
// ------------------------------------------------------------
{
  const mzDir = path.join(tmp, 'GameMZ');
  mkdirp(path.join(mzDir, 'js'));
  mkdirp(path.join(mzDir, 'data'));
  fs.writeFileSync(path.join(mzDir, 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(mzDir, 'js', 'rmmz_core.js'), '// mz core');
  fs.writeFileSync(path.join(mzDir, 'js', 'rmmz_objects.js'), '// mz objects');
  fs.writeFileSync(path.join(mzDir, 'Game.exe'), 'x');
  const mzExe = path.join(mzDir, 'Game.exe');
  const mzMap1 = path.join(mzDir, 'data', 'Map001.json');
  writeJson(mzMap1, {
    width: 7, height: 9, tilesetId: 2,
    data: Array(7 * 9 * 6).fill(0),
    events: [null, { id: 1, name: 'MZ Event', x: 0, y: 0, pages: [basePage()] }],
    note: ''
  });

  const fm = me.findMaps(mzExe);
  assert.strictEqual(fm.ok, true);
  assert.strictEqual(fm.engine, 'mz');
  assert.deepStrictEqual(fm.maps, [{ id: 1, rel: 'data/Map001.json' }]);

  const rm = me.readMap(mzExe, 1);
  assert.strictEqual(rm.ok, true);
  assert.strictEqual(rm.engine, 'mz');
  assert.strictEqual(rm.editable, true);
  assert.strictEqual(rm.rel, 'data/Map001.json');
  assert.strictEqual(rm.width, 7);
  assert.strictEqual(rm.height, 9);
  assert.strictEqual(rm.tilesetId, 2);
  assert.strictEqual(rm.events.length, 1);

  const pm = me.patchMap(mzExe, 1, { events: { 1: { x: 2, y: 3 } }, note: 'mz note' });
  assert.strictEqual(pm.ok, true, 'MZ patchMap ok');
  assert.ok(fs.existsSync(pm.backup));
  assert.strictEqual(path.basename(pm.backup), 'Map001.json');
  assert.ok(pm.backupRel.startsWith('.ot-backups/map-'), 'MZ бэкап в .ot-backups/map-...: ' + pm.backupRel);
  const mzParsed = JSON.parse(fs.readFileSync(mzMap1, 'utf8'));
  assert.strictEqual(mzParsed.events[1].x, 2);
  assert.strictEqual(mzParsed.events[1].y, 3);
  assert.strictEqual(mzParsed.note, 'mz note');

  // Битый JSON: readMap/patchMap — parse_error, файл не меняется.
  const brokenPath = path.join(mzDir, 'data', 'Map002.json');
  fs.writeFileSync(brokenPath, '{oops');
  const rb = me.readMap(mzExe, 2);
  assert.strictEqual(rb.ok, false);
  assert.strictEqual(rb.status, 'parse_error');
  const pb = me.patchMap(mzExe, 2, { note: 'x' });
  assert.strictEqual(pb.ok, false);
  assert.strictEqual(pb.status, 'parse_error');
  assert.strictEqual(fs.readFileSync(brokenPath, 'utf8'), '{oops');
}

// ------------------------------------------------------------
// 7. liveActs — действия applyActs для живой карты
// ------------------------------------------------------------
{
  const livePatch = {
    events: {
      1: {
        x: 4, y: 5,
        pages: [{
          index: 0, trigger: 3, priorityType: 1, through: true,
          graphic: { characterName: 'Actor1' },
          conditions: {
            switch1Valid: true, switch1Id: 5,
            switch2Valid: true, switch2Id: 6,
            variableValid: true, variableId: 2, variableValue: 7,
            selfSwitchValid: true, selfSwitchCh: 'B'
          }
        }]
      }
    },
    player: { x: 2, y: 3 },
    eventStart: { id: 1, page: 1 }
  };
  const acts = me.liveActs('mv', livePatch);
  assert.strictEqual(Array.isArray(acts), true, 'liveActs: массив');
  assert.ok(Array.isArray(acts.notes), 'liveActs: notes-массив');
  const has = (act, args) => acts.some(a => a.act === act && JSON.stringify(a.args) === JSON.stringify(args));
  assert.ok(has('map.eventMove', { id: 1, x: 4, y: 5 }), 'map.eventMove');
  assert.ok(has('switch.set', { id: 5, v: true }), 'switch.set #5');
  assert.ok(has('switch.set', { id: 6, v: true }), 'switch.set #6');
  assert.ok(has('var.set', { id: 2, v: 7 }), 'var.set');
  assert.ok(has('map.eventSelfSwitch', { id: 1, ch: 'B', v: true }), 'map.eventSelfSwitch');
  assert.ok(has('map.tp', { x: 2, y: 3 }), 'map.tp (игрок)');
  assert.ok(has('map.eventStart', { id: 1, page: 1 }), 'map.eventStart');
  assert.ok(acts.notes.some(n => /trigger|priorityType|through|graphic/.test(n)), 'заметка о неподдерживаемых live полях');
  // Все действия реально поддерживаются cheatmv и дают код.
  for (const a of acts) {
    assert.ok(cheatmv.ACTS.indexOf(a.act) >= 0, 'act есть в cheatmv.ACTS: ' + a.act);
    assert.strictEqual(cheatmv.actStatus(a.act).status, 'ok', 'actStatus ok: ' + a.act);
    assert.strictEqual(typeof cheatmv.actCode(a.act, a.args), 'string', 'actCode строит код: ' + a.act);
  }

  // MZ — тот же набор действий (общий хук cheatmv).
  const mzActs = me.liveActs('mz', { events: { 2: { x: 1, y: 1 } } });
  assert.strictEqual(Array.isArray(mzActs), true);
  assert.ok(mzActs.some(a => a.act === 'map.eventMove' && a.args.id === 2));

  // Дополнительные live-поля.
  const extra = me.liveActs('mv', {
    removeEvents: [2],
    selfSwitch: { id: 1, ch: 'c', v: false },
    player: { mapId: 3, x: 1, y: 2, toEvent: 5 },
    eventErase: { id: 4, erased: false }
  });
  assert.ok(extra.some(a => a.act === 'map.eventErase' && a.args.id === 2 && a.args.erased === true), 'removeEvents -> map.eventErase');
  assert.ok(extra.some(a => a.act === 'map.eventSelfSwitch' && a.args.ch === 'C' && a.args.v === false), 'selfSwitch');
  assert.ok(extra.some(a => a.act === 'map.tp' && a.args.mapId === 3 && a.args.x === 1 && a.args.y === 2), 'map.tp с mapId');
  assert.ok(extra.some(a => a.act === 'map.tpEvent' && a.args.id === 5), 'map.tpEvent');
  assert.ok(extra.some(a => a.act === 'map.eventErase' && a.args.id === 4 && a.args.erased === false), 'снятие стирания');

  // Неизвестное → пустой массив + notes.
  const unk = me.liveActs('mv', { foo: 1, bar: 2 });
  assert.strictEqual(Array.isArray(unk), true);
  assert.strictEqual(unk.length, 0, 'неизвестный patch -> пустой массив');
  assert.ok(unk.notes.length > 0, 'неизвестный patch -> notes');
  const unk2 = me.liveActs('mv', { events: { 1: { magic: 1 } } });
  assert.strictEqual(unk2.length, 0);
  assert.ok(unk2.notes.some(n => n.indexOf('magic') >= 0));

  // Другие движки / мусор.
  const rg = me.liveActs('rgss', { events: { 1: { x: 1, y: 1 } } });
  assert.strictEqual(rg.length, 0);
  assert.ok(rg.notes.some(n => /RGSS/.test(n)));
  const bad = me.liveActs('mv', null);
  assert.strictEqual(Array.isArray(bad), true);
  assert.strictEqual(bad.length, 0);
  assert.ok(bad.notes.length > 0);
  const empty = me.liveActs('mv', {});
  assert.strictEqual(empty.length, 0);
  assert.ok(empty.notes.length > 0);
}

// ------------------------------------------------------------
// 8. RGSS: без файлов не падает; синтетическая карта — только чтение
// ------------------------------------------------------------
{
  const rgssDir = path.join(tmp, 'GameRGSSEmpty');
  mkdirp(path.join(rgssDir, 'Data'));
  fs.writeFileSync(path.join(rgssDir, 'Game.exe'), 'x');
  const rgssExe = path.join(rgssDir, 'Game.exe');

  let f = me.findMaps(rgssExe);
  assert.strictEqual(f.ok, true, 'RGSS без файлов: findMaps не падает');
  assert.ok(Array.isArray(f.maps) && f.maps.length === 0, 'RGSS без файлов: maps []');
  assert.ok(typeof f.note === 'string' && f.note.length > 0, 'RGSS без файлов: note');

  const r = me.readMap(rgssExe, 1);
  assert.strictEqual(r.ok, false, 'RGSS без карты: readMap не падает');
  assert.strictEqual(r.editable, false, 'RGSS: editable:false');
  assert.ok(r.status === 'not_found' || r.status === 'unsupported');

  const p = me.patchMap(rgssExe, 1, { note: 'x' });
  assert.strictEqual(p.ok, false, 'RGSS: patchMap запрещён');
  assert.strictEqual(p.status, 'unsupported');
  assert.strictEqual(p.editable, false);
  assert.ok(/RGSS/.test(p.error), 'пояснение про RGSS');
}

// Синтетическая RGSS-карта (Marshal-подмножество, которое умеет decodeMarshal).
{
  const sym = (s) => ({ t: 'sym', s: s });
  const int = (v) => ({ t: 'int', v: v });
  const str = (s) => ({ t: 'str', b: Buffer.from(s, 'utf8') });
  const bool = (v) => ({ t: 'bool', v: v });
  const arr = (a) => ({ t: 'arr', a: a });
  const nil = { t: 'nil' };
  const iv = (pairs) => ({ t: 'ivar', inner: nil, iv: pairs.map(([k, v]) => [sym('@' + k), v]) });

  const root = iv([
    ['width', int(20)],
    ['height', int(15)],
    ['tileset_id', int(2)],
    ['display_name', str('VX Map')],
    ['events', arr([
      nil,
      iv([
        ['id', int(1)],
        ['name', str('Elder')],
        ['x', int(3)],
        ['y', int(4)],
        ['pages', arr([
          iv([
            ['trigger', int(0)],
            ['priority_type', int(1)],
            ['through', bool(true)],
            ['direction', int(2)],
            ['conditions', iv([['switch1Valid', bool(true)], ['switch1Id', int(4)]])],
            ['list', arr([
              iv([['code', int(401)], ['indent', int(0)], ['parameters', arr([str('RGSS text')])]]),
              iv([['code', int(0)], ['indent', int(0)], ['parameters', arr([])]])
            ])]
          ])
        ])]
      ])
    ])]
  ]);

  const rgssDir = path.join(tmp, 'GameRGSS');
  mkdirp(path.join(rgssDir, 'Data'));
  fs.writeFileSync(path.join(rgssDir, 'Game.exe'), 'x');
  const mapPath = path.join(rgssDir, 'Data', 'Map001.rvdata');
  fs.writeFileSync(mapPath, rgssscripts.encodeMarshal(root));
  const rgssExe = path.join(rgssDir, 'Game.exe');

  const f = me.findMaps(rgssExe);
  assert.strictEqual(f.ok, true);
  assert.strictEqual(f.engine, 'rgss');
  assert.deepStrictEqual(f.maps, [{ id: 1, rel: 'Data/Map001.rvdata', name: 'VX Map' }], 'RGSS findMaps: id/rel/name');

  const r = me.readMap(rgssExe, 1);
  assert.strictEqual(r.ok, true, 'синтетическая RGSS-карта читается');
  assert.strictEqual(r.engine, 'rgss');
  assert.strictEqual(r.editable, false, 'RGSS editable:false');
  assert.strictEqual(r.rel, 'Data/Map001.rvdata');
  assert.strictEqual(r.width, 20);
  assert.strictEqual(r.height, 15);
  assert.strictEqual(r.tilesetId, 2);
  assert.ok(typeof r.note === 'string' && /RGSS/.test(r.note), 'RGSS: пояснение о live-правке');
  assert.strictEqual(r.events.length, 1);
  const ev = r.events[0];
  assert.strictEqual(ev.id, 1);
  assert.strictEqual(ev.name, 'Elder');
  assert.strictEqual(ev.x, 3);
  assert.strictEqual(ev.y, 4);
  assert.strictEqual(ev.pages.length, 1);
  assert.strictEqual(ev.pages[0].trigger, 0);
  assert.strictEqual(ev.pages[0].priorityType, 1);
  assert.strictEqual(ev.pages[0].through, true);
  assert.strictEqual(ev.pages[0].conditions.switch1Valid, true);
  assert.strictEqual(ev.pages[0].commands[0].code, 401);
  assert.strictEqual(ev.pages[0].textCommands[0].text, 'RGSS text');

  const snap = fs.readFileSync(mapPath);
  const p = me.patchMap(rgssExe, 1, { note: 'nope' });
  assert.strictEqual(p.ok, false);
  assert.strictEqual(p.status, 'unsupported');
  assert.ok(fs.readFileSync(mapPath).equals(snap), 'RGSS-файл не изменён');

  // Недекодируемый файл рядом: findMaps не падает, readMap -> ok:false.
  const badPath = path.join(rgssDir, 'Data', 'Map002.rvdata');
  fs.writeFileSync(badPath, 'not-a-marshal');
  const f2 = me.findMaps(rgssExe);
  assert.strictEqual(f2.ok, true);
  assert.deepStrictEqual(evId(f2.maps), [1], 'недекодируемая карта пропущена');
  assert.ok(typeof f2.note === 'string' && f2.note.length > 0);
  const r2 = me.readMap(rgssExe, 2);
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(r2.editable, false);
  assert.ok(r2.status === 'unsupported' || r2.status === 'not_found');
}

cleanup();
console.log('mapeditor-092.test.js: ok');
