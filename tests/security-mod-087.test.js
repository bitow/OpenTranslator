'use strict';
// ============================================================
// 0.87 — безопасность/целостность модулей (F-03, F-07, F-08):
//   1) cheathist: round-trip export→import снимков (map и array форматы),
//      лимит строки 4000 (отбрасывание, не обрезка), бюджет снимка ~1.5 МБ,
//      метаданные saveSnap/list, вытеснение авто-снимков первыми;
//   2) varloc: опасные ключи (__proto__/constructor/prototype), orig ≤ 200,
//      лимит записей на язык 20000, stats()/removeUnused();
//   3) cheatpresets: gameExe ≤ 260, бюджет файла 4 МБ, декларативные actions
//      (валидация), kind, copy импортного сохраняет source:'import', enabled:0.
// Только юнит-тесты модулей (без HTTP/живой игры).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('../server/cheathist');
const varloc = require('../server/varloc');
const { CheatPresetStore } = require('../server/cheatpresets');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-secmod087-'));

(async () => {
  const exe = 'D:\\Games\\SecMod\\Game.exe';

  // ================= 1. F-03: round-trip export → import =================
  const gameSnap = {
    engine: 'mv', gold: 1234,
    variables: [{ id: 1, v: 500 }, { id: 2, v: 0 }, { id: 3, v: 'txt' }, { id: 4, v: { obj: 1 } }],
    switches: [{ id: 1, v: true }, { id: 2, v: false }],
    items: [{ id: 1, count: 3 }, { id: 2, count: 0 }],
    weapons: [{ id: 5, count: 1 }],
    armors: [{ id: 7, count: 2 }]
  };
  const extracted = h.extractState(gameSnap);
  const storeA = new h.CheatHistoryStore(path.join(tmp, 'hA'));
  const saved = storeA.saveSnap(exe, 'Round-trip', extracted);
  assert.strictEqual(saved.source, 'user');
  assert.strictEqual(saved.auto, 0);
  const ex = storeA.exportSnaps(exe);
  assert.strictEqual(ex.version, 1, 'версия экспорта не сломана');
  assert.strictEqual(ex.snaps.length, 1);
  const storeB = new h.CheatHistoryStore(path.join(tmp, 'hB'));
  const im = storeB.importSnaps(exe, ex);
  assert.strictEqual(im.ok, true);
  assert.strictEqual(im.imported, 1);
  const imSnap = storeB.getSnap(exe, storeB.list(exe).snaps[0].id);
  assert.deepStrictEqual(imSnap.state, saved.state, 'map-формат export→import не теряет state');
  assert.deepStrictEqual(imSnap.state.variables, { 1: 500, 2: 0, 3: 'txt', 4: { obj: 1 } });
  assert.deepStrictEqual(imSnap.state.switches, { 1: 1, 2: 0 });
  assert.deepStrictEqual(imSnap.state.items, { 1: 3, 2: 0 });
  assert.deepStrictEqual(imSnap.state.weapons, { 5: 1 });
  assert.deepStrictEqual(imSnap.state.armors, { 7: 2 });
  assert.strictEqual(imSnap.state.gold, 1234);
  assert.strictEqual(imSnap.state.engine, 'mv');
  assert.strictEqual(imSnap.source, 'import');

  // Массивный формат [{id,v}] тоже понимается.
  const cleanArr = h.sanitizeState(gameSnap);
  assert.deepStrictEqual(cleanArr, saved.state, 'array-формат даёт то же состояние');
  const storeC = new h.CheatHistoryStore(path.join(tmp, 'hC'));
  const imArr = storeC.importSnaps(exe, { snaps: [{ name: 'Arr', state: gameSnap }] });
  assert.strictEqual(imArr.ok, true);
  const arrSnap = storeC.getSnap(exe, storeC.list(exe).snaps[0].id);
  assert.deepStrictEqual(arrSnap.state.variables, { 1: 500, 2: 0, 3: 'txt', 4: { obj: 1 } });
  assert.deepStrictEqual(arrSnap.state.switches, { 1: 1, 2: 0 });
  assert.deepStrictEqual(arrSnap.state.items, { 1: 3, 2: 0 });
  assert.strictEqual(arrSnap.state.gold, 1234);

  // Map-формат напрямую (как отдаёт exportSnaps).
  const cleanMap = h.sanitizeState({
    engine: 'mv', gold: 77,
    variables: { 1: 5, 2: 'x' }, switches: { 1: 1, 2: 0 },
    items: { 3: 2 }, weapons: { 4: 1 }, armors: { 5: 0 }
  });
  assert.deepStrictEqual(cleanMap.variables, { 1: 5, 2: 'x' });
  assert.deepStrictEqual(cleanMap.switches, { 1: 1, 2: 0 });
  assert.deepStrictEqual(cleanMap.items, { 3: 2 });
  assert.deepStrictEqual(cleanMap.weapons, { 4: 1 });
  assert.deepStrictEqual(cleanMap.armors, { 5: 0 });
  assert.strictEqual(cleanMap.gold, 77);

  // ================= 2. F-03: лимиты строки и бюджета =================
  const longStr = 'X'.repeat(4001);
  const cleanLong = h.sanitizeState({
    engine: 'mv', gold: 1,
    variables: [{ id: 1, v: longStr }, { id: 2, v: 'Y'.repeat(4000) }, { id: 3, v: 'ok' }],
    switches: [{ id: 1, v: true }], items: [], weapons: [], armors: []
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(cleanLong.variables, '1'), false,
    'строка >4000 отброшена, а не порезана');
  assert.strictEqual(cleanLong.variables['2'].length, 4000, 'строка ровно 4000 сохранена');
  assert.strictEqual(cleanLong.variables['3'], 'ok');
  assert.strictEqual(cleanLong.truncated, 1, 'снимок помечен truncated');
  assert.strictEqual(h.restorePlan(cleanLong).some(p => p.act === 'var.set' && p.args.id === 1), false,
    'отброшенная строка не попадает в план восстановления');

  const cleanLongMap = h.sanitizeState({ engine: 'mv', variables: { 1: longStr, 2: 'ok' }, switches: {}, items: {}, weapons: {}, armors: {} });
  assert.deepStrictEqual(cleanLongMap.variables, { 2: 'ok' }, 'map-формат: длинная строка отброшена');
  assert.strictEqual(cleanLongMap.truncated, 1);

  // Импорт снимка с длинной строкой: значение не сохраняется, флаг виден в list().
  const storeLong = new h.CheatHistoryStore(path.join(tmp, 'hLong'));
  const imLong = storeLong.importSnaps(exe, {
    snaps: [{ name: 'Long', state: { engine: 'mv', gold: 5, variables: [{ id: 1, v: longStr }, { id: 2, v: 'ok' }], switches: [], items: [], weapons: [], armors: [] } }]
  });
  assert.strictEqual(imLong.ok, true);
  const longRec = storeLong.getSnap(exe, storeLong.list(exe).snaps[0].id);
  assert.strictEqual(longRec.state.truncated, 1);
  assert.strictEqual(longRec.state.variables['1'], undefined);
  assert.strictEqual(longRec.state.variables['2'], 'ok');
  assert.strictEqual(storeLong.list(exe).snaps[0].truncated, true);

  // Бюджет снимка ~1.5 МБ: 500 строк по 4000 символов (≈2 МБ) — лишнее отбрасывается.
  const bigVars = [];
  for (let i = 1; i <= 500; i++) bigVars.push({ id: i, v: 'Z'.repeat(4000) });
  const cleanBig = h.sanitizeState({ engine: 'mv', gold: 1, variables: bigVars, switches: [], items: [], weapons: [], armors: [] });
  assert.strictEqual(cleanBig.truncated, 1, 'превышение бюджета помечает truncated');
  const bigCount = Object.keys(cleanBig.variables).length;
  assert.ok(bigCount > 0 && bigCount < 500, 'часть записей сохранена, лишние отброшены: ' + bigCount);
  assert.ok(Buffer.byteLength(JSON.stringify(cleanBig), 'utf8') <= h.MAX_STATE_BYTES,
    'состояние снимка не больше бюджета ' + h.MAX_STATE_BYTES);

  // ================= 3. Метаданные saveSnap и вытеснение авто-снимков =================
  const storeMeta = new h.CheatHistoryStore(path.join(tmp, 'hMeta'));
  const smallState = { engine: 'mv', gold: 10, variables: { 1: 1 }, switches: { 1: 1 }, items: {}, weapons: {}, armors: {} };
  const metaSnap = storeMeta.saveSnap(exe, 'Инспектор', smallState, {
    source: 'inspector', auto: 1, stateId: 'st-42', target: { type: 'switch', id: 3, mapId: 1 }
  });
  assert.strictEqual(metaSnap.source, 'inspector');
  assert.strictEqual(metaSnap.auto, 1);
  assert.strictEqual(metaSnap.stateId, 'st-42');
  assert.deepStrictEqual(metaSnap.target, { type: 'switch', id: 3, mapId: 1 });
  const metaItem = storeMeta.list(exe).snaps[0];
  assert.strictEqual(metaItem.source, 'inspector');
  assert.strictEqual(metaItem.auto, 1);
  assert.strictEqual(metaItem.stateId, 'st-42');
  assert.deepStrictEqual(metaItem.target, { type: 'switch', id: 3, mapId: 1 });
  assert.strictEqual(metaItem.engine, 'mv');
  assert.strictEqual(metaItem.truncated, false);
  assert.strictEqual(metaItem.full, 1);

  // 15 ручных + 5 авто = 20; новый ручной вытесняет самый старый авто-снимок.
  const storeEv = new h.CheatHistoryStore(path.join(tmp, 'hEv'));
  for (let i = 0; i < 15; i++) storeEv.saveSnap(exe, 'Ручной ' + i, smallState);
  for (let i = 0; i < 5; i++) storeEv.saveSnap(exe, 'Авто ' + i, smallState, { source: 'auto', auto: 1 });
  assert.strictEqual(storeEv.list(exe).snaps.length, h.MAX_SNAPS);
  storeEv.saveSnap(exe, 'Ручной 15', smallState);
  let evList = storeEv.list(exe).snaps;
  assert.strictEqual(evList.length, h.MAX_SNAPS);
  assert.ok(!evList.some(s => s.name === 'Авто 0'), 'самый старый авто-снимок вытеснен первым');
  assert.ok(evList.some(s => s.name === 'Авто 1'), 'остальные авто-снимки пока на месте');
  assert.strictEqual(evList.filter(s => !s.auto).length, 16, 'все ручные снимки сохранены');

  // Если все 20 снимков ручные — новый авто-снимок вытесняется сам (ручные — в последнюю очередь).
  const storeEv2 = new h.CheatHistoryStore(path.join(tmp, 'hEv2'));
  for (let i = 0; i < 20; i++) storeEv2.saveSnap(exe, 'M' + i, smallState);
  storeEv2.saveSnap(exe, 'A', smallState, { source: 'auto', auto: 1 });
  evList = storeEv2.list(exe).snaps;
  assert.strictEqual(evList.length, 20);
  assert.ok(!evList.some(s => s.name === 'A'), 'авто-снимок не вытесняет ручные');
  assert.strictEqual(evList.filter(s => !s.auto).length, 20);

  // ================= 4. F-07: varloc =================
  const vl = new varloc.VarLocStore(path.join(tmp, 'vl'));
  const vExe = 'D:\\Games\\SecMod\\Loc.exe';
  for (const bad of ['__proto__', 'constructor', 'prototype']) {
    const rBad = vl.setUser(vExe, 'ru', bad, 'метка');
    assert.strictEqual(rBad.ok, false, 'setUser отвергает ключ ' + bad);
    assert.strictEqual(vl.putAuto(vExe, 'ru', 'mv', bad, 'метка'), null, 'putAuto отвергает ключ ' + bad);
  }
  const locBad = vl.localize(vExe, 'ru', 'mv', [
    { name: '__proto__' }, { name: 'constructor' }, { name: 'prototype' }, { name: 'PlayerGold' }
  ]);
  assert.strictEqual(locBad.entries.PlayerGold.label, 'Золото игрока');
  for (const bad of ['__proto__', 'constructor', 'prototype']) {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(locBad.entries, bad), false, 'localize не кладёт ' + bad);
  }
  const vlMap = vl.getMap(vExe, 'ru');
  assert.ok(Object.prototype.hasOwnProperty.call(vlMap, 'PlayerGold'));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(vlMap, '__proto__'), false);
  assert.strictEqual(Object.getPrototypeOf(vlMap), Object.prototype, 'прототип карты не изменён');
  assert.strictEqual(({}).polluted, undefined, 'Object.prototype не загрязнён');

  // orig ≤ 200 символов.
  const tooLongOrig = 'N'.repeat(201);
  assert.strictEqual(vl.setUser(vExe, 'ru', tooLongOrig, 'метка').ok, false, 'orig >200 отвергнут');
  assert.strictEqual(vl.putAuto(vExe, 'ru', 'mv', tooLongOrig, 'метка'), null, 'putAuto orig >200 -> null');
  assert.strictEqual(Object.keys(vl.getMap(vExe, 'ru')).length, 1, 'в карте только валидная запись');
  assert.strictEqual(vl.setUser(vExe, 'ru', 'N'.repeat(200), 'метка200').ok, true, 'orig ровно 200 принят');

  // Лимит записей на язык 20000 (файл подготовлен напрямую, чтобы тест был быстрым).
  const vlLimDir = path.join(tmp, 'vlLim');
  fs.mkdirSync(vlLimDir, { recursive: true });
  const vlLim = new varloc.VarLocStore(vlLimDir);
  const limExe = 'D:\\Games\\SecMod\\Limit.exe';
  const limLang = {};
  for (let i = 0; i < varloc.MAX_ENTRIES_PER_LANG; i++) {
    limLang['Name' + i] = { label: 'L' + i, desc: '', src: 'auto', doubtful: true, t: 1, k: 'k', engine: 'mv', kind: '', srcLang: 'en' };
  }
  fs.writeFileSync(vlLim.fileFor(limExe), JSON.stringify({ v: 1, langs: { ru: limLang } }), 'utf8');
  assert.strictEqual(vlLim.stats(limExe).ru, varloc.MAX_ENTRIES_PER_LANG);
  assert.strictEqual(vlLim.setUser(limExe, 'ru', 'NewManual', 'x').ok, false, 'лимит записей: setUser отказ');
  assert.strictEqual(vlLim.putAuto(limExe, 'ru', 'mv', 'NewAuto', 'y'), null, 'лимит записей: putAuto null');
  const limLoc = vlLim.localize(limExe, 'ru', 'mv', [{ name: 'PlayerGold' }]);
  assert.ok(!limLoc.entries.PlayerGold, 'localize не добавляет сверх лимита');
  assert.strictEqual(vlLim.stats(limExe).ru, varloc.MAX_ENTRIES_PER_LANG);
  assert.strictEqual(vlLim.setUser(limExe, 'ru', 'Name0', 'Обновлено').ok, true, 'обновление существующей записи при лимите');

  // stats() и removeUnused() (src:'user' неприкосновенны).
  const vl2 = new varloc.VarLocStore(path.join(tmp, 'vl2'));
  const exe2 = 'D:\\Games\\SecMod\\Loc2.exe';
  vl2.localize(exe2, 'ru', 'mv', [{ name: 'PlayerGold', kind: 'variable' }, { name: 'QuestCompleted', kind: 'switch' }]);
  vl2.putAuto(exe2, 'ru', 'mv', 'Zyx Qwerty', 'Зикс');
  vl2.setUser(exe2, 'ru', 'ManualName', 'Ручная');
  vl2.localize(exe2, 'en', 'mv', [{ name: 'PlayerGold', kind: 'variable' }]);
  const st1 = vl2.stats(exe2);
  assert.strictEqual(st1.ru, 4);
  assert.strictEqual(st1.en, 1);
  assert.strictEqual(st1.ja, 0);
  const removed = vl2.removeUnused(exe2, 'ru', ['PlayerGold']);
  assert.strictEqual(removed, 2, 'удалены dict QuestCompleted и auto Zyx Qwerty');
  const after = vl2.getMap(exe2, 'ru');
  assert.ok(after.PlayerGold, 'используемое имя осталось');
  assert.ok(after.ManualName, 'ручная правка не удаляется, даже если её нет в keepNames');
  assert.ok(!after.QuestCompleted && !after['Zyx Qwerty'], 'неиспользуемые не-user записи удалены');
  assert.strictEqual(vl2.stats(exe2).ru, 2);
  assert.strictEqual(vl2.stats(exe2).en, 1, 'другой язык не тронут');

  // ================= 5. F-08: пресеты =================
  const prFile = path.join(tmp, 'presets.json');
  const ps = new CheatPresetStore(prFile);

  // gameExe ≤ 260.
  assert.throws(() => ps.upsert({ name: 'G', engine: 'mv', commands: ['a()'], gameExe: 'G'.repeat(261) }),
    /gameExe|длинн/, 'gameExe >260 отклонён');
  const okExe = ps.upsert({ name: 'G260', engine: 'mv', commands: ['a()'], gameExe: 'G'.repeat(260) });
  assert.strictEqual(okExe.gameExe.length, 260);
  assert.throws(() => ps.bindGame(okExe.id, 'P'.repeat(261)), /gameExe|длинн/, 'bindGame >260 отклонён');
  assert.strictEqual(ps.get(okExe.id).gameExe.length, 260, 'старая привязка не изменена при отказе');

  // Декларативные actions (без commands — пресет допустим).
  const actPreset = ps.upsert({
    name: 'Actions', engine: 'mv', kind: 'actions',
    actions: [
      { act: 'switch.set', args: { id: 12, v: true } },
      { act: 'state.add', args: { stateId: 10, turns: 3, label: 'Отравление' } }
    ]
  });
  assert.strictEqual(actPreset.kind, 'actions');
  assert.strictEqual(actPreset.actions.length, 2);
  assert.deepStrictEqual(actPreset.actions[0], { act: 'switch.set', args: { id: 12, v: true } });
  assert.deepStrictEqual(ps.get(actPreset.id).actions[1].args, { stateId: 10, turns: 3, label: 'Отравление' });
  assert.strictEqual(ps.list().find(p => p.id === actPreset.id).actions.length, 2);
  assert.strictEqual(ps.exportDoc().presets.find(p => p.id === actPreset.id).actions[1].act, 'state.add');

  // Плохие args/act/actions отклоняются.
  const badActions = [
    { act: 'Switch Set', args: {} },
    { act: 'switch.set', args: { id: 1, v: { a: 1 } } },
    { act: 'switch.set', args: { id: 1, v: [1, 2] } },
    { act: 'switch.set', args: [1, 2] },
    { act: 'switch.set', args: { s: 'x'.repeat(201) } },
    { act: 'switch.set', args: JSON.parse('{"__proto__":1}') },
    { act: 'switch.set', args: null },
    { act: 'A'.repeat(65), args: {} },
    { act: 'switch.set', args: Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['k' + i, i])) }
  ];
  for (const bad of badActions) {
    assert.throws(() => ps.upsert({ name: 'BadActions', engine: 'mv', actions: [bad] }), /actions/,
      'плохое действие отклонено: ' + JSON.stringify(bad));
  }
  assert.throws(() => ps.upsert({ name: 'BadActions', engine: 'mv', actions: { act: 'switch.set', args: {} } }), /actions/);
  assert.throws(() => ps.upsert({
    name: 'BadActions', engine: 'mv',
    actions: Array.from({ length: 51 }, () => ({ act: 'switch.set', args: { id: 1, v: true } }))
  }), /действ/, 'actions >50 отклонены');

  // kind: только actions|script|inspector и ≤24.
  assert.throws(() => ps.upsert({ name: 'BadKind', engine: 'mv', commands: ['a()'], kind: 'hack' }), /kind/);
  assert.throws(() => ps.upsert({ name: 'BadKind2', engine: 'mv', commands: ['a()'], kind: 'x'.repeat(25) }), /kind/);
  assert.strictEqual(ps.upsert({ name: 'Insp', engine: 'mv', commands: ['a()'], kind: 'inspector' }).kind, 'inspector');

  // Импорт: всегда enabled:0/source:'import', actions/kind сохраняются.
  const impRes = ps.importDoc({
    presets: [{
      name: 'Импорт', engine: 'mv', commands: ['return 1'], enabled: 1, source: 'user',
      actions: [{ act: 'var.set', args: { id: 1, v: 'x' } }], kind: 'actions'
    }]
  });
  assert.strictEqual(impRes.ok, true);
  const importedPreset = ps.list().find(p => p.name === 'Импорт');
  assert.strictEqual(importedPreset.source, 'import');
  assert.strictEqual(importedPreset.enabled, 0);
  assert.strictEqual(importedPreset.actions.length, 1);
  assert.strictEqual(importedPreset.kind, 'actions');

  // copy импортного сохраняет source:'import' и enabled:0; пользовательского — как раньше.
  const impCopy = ps.copy(importedPreset.id, 'Импорт копия');
  assert.strictEqual(impCopy.source, 'import', 'копия импортного сохраняет source:import');
  assert.strictEqual(impCopy.enabled, 0, 'копия импортного выключена');
  assert.strictEqual(impCopy.actions.length, 1, 'actions скопированы');
  const userCopy = ps.copy(actPreset.id);
  assert.strictEqual(userCopy.source, 'user', 'копия пользовательского — user');
  assert.strictEqual(userCopy.enabled, 1, 'копия пользовательского включена');
  assert.strictEqual(userCopy.actions.length, 2);

  // Общий бюджет файла пресетов 4 МБ: upsert отклоняет превышение.
  const bFile = path.join(tmp, 'presets-budget.json');
  const bs = new CheatPresetStore(bFile);
  const bigCmd = 'Q'.repeat(2000);
  const bigCommands = Array.from({ length: 200 }, () => bigCmd);
  let budgetThrew = false;
  let made = 0;
  for (let i = 0; i < 12; i++) {
    try {
      bs.upsert({ name: 'Big' + i, engine: 'mv', commands: bigCommands });
      made++;
    } catch (e) {
      budgetThrew = true;
      assert.strictEqual(e.code, 'too_large');
      break;
    }
  }
  assert.strictEqual(budgetThrew, true, 'upsert отклоняет превышение бюджета 4 МБ');
  assert.ok(made >= 1 && made < 12, 'часть больших пресетов принята до лимита: ' + made);
  assert.ok(fs.statSync(bFile).size <= 4 * 1024 * 1024, 'файл пресетов в пределах 4 МБ');
  assert.strictEqual(bs.list().length, made, 'отклонённый пресет не записан');

  // import отклоняет превышение бюджета и не создаёт файл.
  const bFile2 = path.join(tmp, 'presets-budget-import.json');
  const psImportBig = new CheatPresetStore(bFile2);
  const bigList = Array.from({ length: 12 }, (_, i) => ({ name: 'IBig' + i, engine: 'mv', commands: bigCommands }));
  const bigImp = psImportBig.importDoc({ presets: bigList });
  assert.strictEqual(bigImp.ok, false, 'import отклоняет превышение бюджета');
  assert.strictEqual(bigImp.code, 'too_large');
  assert.strictEqual(fs.existsSync(bFile2), false, 'файл не создаётся при отклонённом импорте');

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
  console.log('security-mod-087.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
