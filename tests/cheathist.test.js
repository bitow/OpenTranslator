'use strict';
// ============================================================
// Тесты истории изменений и снимков состояния читов:
//   server/cheathist.js (юнит) + API /api/cheat/history,
//   /api/cheat/snapshot*, запись истории из /api/cheat/act.
// Живой игры нет — её роль играет фейковый MV-хук: опрашивает
// /api/game/commands, на код снимка отдаёт фикстуру, на остальные
// команды отвечает ok и записывает их текст для проверки.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const h = require('../server/cheathist');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-cheathist-'));

function _origReq(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, json: JSON.parse(acc) }); }
        catch (e) { resolve({ code: res.statusCode, text: acc }); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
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


(async () => {
  // 1. Юнит: extractState.
  const snap = {
    engine: 'mv', gold: 1234,
    variables: [{ id: 1, name: 'PlayerGold', v: 500 }, { id: 2, name: 'Zero', v: 0 }, { id: 3, v: 'txt' }, { id: 4, v: { obj: 1 } }],
    switches: [{ id: 1, v: true }, { id: 2, v: false }],
    items: [{ id: 1, count: 3 }, { id: 2, count: 0 }],
    weapons: [{ id: 5, count: 1 }],
    armors: [],
    actors: [{ id: 1, hp: 10 }]
  };
  const st = h.extractState(snap);
  assert.strictEqual(st.engine, 'mv');
  assert.strictEqual(st.full, 1, 'новый снимок полный');
  assert.strictEqual(st.gold, 1234);
  assert.deepStrictEqual(st.variables, { 1: 500, 2: 0, 3: 'txt', 4: { obj: 1 } }, 'нули и объекты сохраняются (0.90)');
  assert.deepStrictEqual(st.switches, { 1: 1, 2: 0 }, 'выключенные переключатели тоже сохраняются');
  assert.deepStrictEqual(st.items, { 1: 3, 2: 0 });
  assert.deepStrictEqual(st.weapons, { 5: 1 });
  assert.deepStrictEqual(st.armors, {});

  // 2. restorePlan: порядок и состав штатных act (полное восстановление).
  const plan = h.restorePlan(st);
  assert.deepStrictEqual(plan.map(p => p.act),
    ['switch.set', 'switch.set', 'var.set', 'var.set', 'var.set', 'var.json', 'gold.set', 'item.set', 'item.set', 'item.set']);
  assert.deepStrictEqual(plan[0].args, { id: 1, v: true });
  assert.deepStrictEqual(plan[1].args, { id: 2, v: false }, 'выключенный переключатель восстанавливается');
  assert.deepStrictEqual(plan[2].args, { id: 1, v: 500 });
  assert.deepStrictEqual(plan[3].args, { id: 2, v: 0 }, 'нулевая переменная восстанавливается');
  assert.strictEqual(plan[5].act, 'var.json', 'объектная переменная восстанавливается через var.json (0.90)');
  assert.strictEqual(plan[5].args.id, 4);
  assert.deepStrictEqual(JSON.parse(plan[5].args.v), { obj: 1 });
  assert.deepStrictEqual(plan[7].args, { kind: 'item', id: 1, n: 3 });
  assert.deepStrictEqual(plan[8].args, { kind: 'item', id: 2, n: 0 }, 'отсутствие предмета восстанавливается нулём');
  assert.deepStrictEqual(plan[9].args, { kind: 'weapon', id: 5, n: 1 });
  assert.deepStrictEqual(h.restorePlan(null), []);

  // 2b. stateDiff: различия между состояниями.
  const st2 = Object.assign({}, st, {
    gold: 999,
    variables: { 1: 777, 2: 0, 3: 'txt' },
    switches: { 1: 0, 2: 0 },
    items: { 1: 0, 2: 0 },
    weapons: { 5: 1 }
  });
  const df = h.stateDiff(st, st2);
  assert.deepStrictEqual(df.variables, [{ id: 1, a: 500, b: 777 }, { id: 4, a: { obj: 1 }, b: 0 }]);
  assert.deepStrictEqual(df.switches, [{ id: 1, a: 1, b: 0 }]);
  assert.deepStrictEqual(df.items, [{ id: 1, a: 3, b: 0 }]);
  assert.deepStrictEqual(df.weapons, [], 'без изменений — пусто');
  assert.deepStrictEqual(df.gold, { a: 1234, b: 999 });
  assert.strictEqual(df.total, 5);
  assert.strictEqual(h.stateDiff(st, st).total, 0, 'одинаковые состояния — нет различий');
  // Старый (неполный) снимок: отсутствующая переменная = 0 игры.
  const oldState = { engine: 'mv', variables: { 1: 500 }, switches: { 1: 1 }, items: {}, weapons: {}, armors: {}, gold: null };
  const df2 = h.stateDiff(oldState, st);
  assert.ok(df2.variables.some(v => v.id === 2 && v.a === 0 && v.b === 0) === false, 'нули не считаются изменением');
  assert.ok(df2.variables.some(v => v.id === 3 && v.a === 0 && v.b === 'txt'), 'новая переменная — изменение');

  // 3. sanitizeArgs / isMutatingAct.
  assert.strictEqual(h.isMutatingAct('var.set'), true);
  assert.strictEqual(h.isMutatingAct('doc.get'), false);
  assert.strictEqual(h.isMutatingAct('scan.search'), false);
  assert.strictEqual(h.isMutatingAct(''), false);
  const sa = h.sanitizeArgs({ id: 3, v: 'x'.repeat(500), code: 'secret', list: [1, 2, 3], gameExe: 'C:/x.exe' });
  assert.strictEqual(sa.id, 3);
  assert.strictEqual(sa.v.length, 121, 'длинная строка усечена');
  assert.strictEqual(sa.list, 3, 'массив заменён длиной');
  assert.ok(!('code' in sa), 'произвольные поля не попадают в историю');

  // 4. Хранилище: add/list/clear/saveSnap/getSnap/delSnap/export/import + лимиты.
  const store = new h.CheatHistoryStore(path.join(tmp, 'hist'));
  const exe = 'D:\\Games\\HistGame\\Game.exe';
  for (let i = 0; i < 510; i++) store.add(exe, { act: 'var.set', args: { id: i % 5, v: i }, ok: true, result: i });
  let ls = store.list(exe);
  assert.strictEqual(ls.entries.length, h.MAX_ENTRIES, 'история ограничена ' + h.MAX_ENTRIES);
  assert.strictEqual(ls.entries[0].args.v, 509, 'свежие записи первыми');
  const sn = store.saveSnap(exe, 'Тест', st);
  assert.ok(sn.id && sn.name === 'Тест');
  assert.strictEqual(store.getSnap(exe, sn.id).state.gold, 1234);
  ls = store.list(exe);
  assert.strictEqual(ls.snaps.length, 1);
  assert.strictEqual(ls.snaps[0].counts.variables, 4);
  const ex = store.exportSnaps(exe);
  assert.strictEqual(ex.version, 1);
  const store2 = new h.CheatHistoryStore(path.join(tmp, 'hist2'));
  const im = store2.importSnaps(exe, ex);
  assert.strictEqual(im.ok, true);
  assert.strictEqual(im.imported, 1);
  assert.strictEqual(store2.list(exe).snaps.length, 1);
  assert.strictEqual(store2.importSnaps(exe, { foo: 1 }).ok, false, 'мусорный импорт отклонён');
  assert.strictEqual(store.delSnap(exe, sn.id), true);
  assert.strictEqual(store.getSnap(exe, sn.id), null);
  assert.strictEqual(store.delSnap(exe, 'нет-такого'), false);
  assert.strictEqual(store.clear(exe), true);
  assert.strictEqual(store.list(exe).entries.length, 0);

  // 5. API с фейковым живым MV-хуком.
  const gameDir = path.join(tmp, 'GameMV');
  fs.mkdirSync(path.join(gameDir, 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'www', 'js', 'rpg_objects.js'), '// marker');
  fs.writeFileSync(path.join(gameDir, 'www', 'index.html'), '<html></html>');
  const liveExe = path.join(gameDir, 'Game.exe');
  fs.writeFileSync(liveExe, 'MZ');

  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    varlocDir: path.join(tmp, 'varloc'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  const seenCodes = [];
  const fakeSnap = Object.assign({}, snap);
  let stop = false;
  const hookLoop = (async () => {
    while (!stop) {
      try {
        const r = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(liveExe));
        for (const c of ((r.json && r.json.commands) || [])) {
          if (/var out = \{/.test(c.code)) {
            await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: fakeSnap });
          } else {
            seenCodes.push(c.code);
            await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: 'ok' });
          }
        }
      } catch (e) { /* сервер закрыт */ }
      await new Promise(res => setTimeout(res, 25));
    }
  })();

  try {
    // Валидация.
    let r = await req(port, 'GET', '/api/cheat/history');
    assert.strictEqual(r.code, 400);
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(liveExe));
    assert.strictEqual(r.json.ok, true);
    assert.deepStrictEqual(r.json.entries, []);
    assert.deepStrictEqual(r.json.snaps, []);

    // Снимок состояния (хук отвечает фикстурой).
    r = await req(port, 'POST', '/api/cheat/snapshot', { gameExe: liveExe, name: 'Начало' });
    assert.strictEqual(r.json.ok, true, 'снимок создан: ' + JSON.stringify(r.json));
    assert.strictEqual(r.json.counts.variables, 4);
    assert.strictEqual(r.json.counts.switches, 2);
    assert.strictEqual(r.json.counts.items, 2);
    assert.strictEqual(r.json.truncated, false);
    const snapId = r.json.id;

    // Второй снимок после изменения состояния игры (фейковый хук отдаёт fakeSnap).
    fakeSnap.variables[0].v = 777;
    fakeSnap.gold = 999;
    r = await req(port, 'POST', '/api/cheat/snapshot', { gameExe: liveExe, name: 'Позже' });
    assert.strictEqual(r.json.ok, true);
    const snapId2 = r.json.id;
    // Diff двух снимков.
    r = await req(port, 'POST', '/api/cheat/snapshot/diff', { gameExe: liveExe, id: snapId, id2: snapId2 });
    assert.strictEqual(r.json.ok, true, 'diff ok: ' + JSON.stringify(r.json));
    assert.deepStrictEqual(r.json.diff.variables, [{ id: 1, a: 500, b: 777 }]);
    assert.deepStrictEqual(r.json.diff.gold, { a: 1234, b: 999 });
    assert.strictEqual(r.json.diff.total, 2);
    // Diff снимка с текущим состоянием игры.
    r = await req(port, 'POST', '/api/cheat/snapshot/diff', { gameExe: liveExe, id: snapId });
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual(r.json.b.id, 'current');
    assert.strictEqual(r.json.diff.total, 2);
    // Diff самого с собой — пусто.
    r = await req(port, 'POST', '/api/cheat/snapshot/diff', { gameExe: liveExe, id: snapId, id2: snapId });
    assert.strictEqual(r.json.diff.total, 0);
    // Diff несуществующего снимка — 404.
    r = await req(port, 'POST', '/api/cheat/snapshot/diff', { gameExe: liveExe, id: 'sn-нет' });
    assert.strictEqual(r.code, 404);
    // Возвращаем фикстуру для дальнейших проверок.
    fakeSnap.variables[0].v = 500;
    fakeSnap.gold = 1234;
    // Удаляем второй снимок, чтобы счётчики ниже оставались предсказуемыми.
    r = await req(port, 'POST', '/api/cheat/snapshot/delete', { gameExe: liveExe, id: snapId2 });
    assert.strictEqual(r.json.deleted, true);

    // Действие → попадает в историю.
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: liveExe, act: 'var.set', id: 1, v: 42 });
    assert.strictEqual(r.json.ok, true, 'var.set выполнен: ' + JSON.stringify(r.json));
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(liveExe));
    assert.strictEqual(r.json.entries.length, 1);
    assert.strictEqual(r.json.entries[0].act, 'var.set');
    assert.strictEqual(r.json.entries[0].args.id, 1);
    assert.strictEqual(r.json.entries[0].args.v, 42);
    assert.strictEqual(r.json.snaps.length, 1);
    assert.strictEqual(r.json.snaps[0].name, 'Начало');

    // Read-only действие не пишется в историю.
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: liveExe, act: 'doc.get', which: 'party' });
    assert.strictEqual(r.json.ok, true);
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(liveExe));
    assert.strictEqual(r.json.entries.length, 1, 'doc.get не попал в историю');

    // Восстановление снимка: план уходит в очередь штатными командами.
    seenCodes.length = 0;
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: snapId });
    assert.strictEqual(r.json.ok, true, 'restore ok: ' + JSON.stringify(r.json));
    assert.strictEqual(r.json.applied, 10, 'применено 10 команд');
    assert.strictEqual(r.json.total, 10);
    assert.ok(seenCodes.some(c => c.includes('"id":1,"v":500')), 'переменная восстановлена');
    assert.ok(seenCodes.some(c => c.includes('"id":2,"v":0')), 'нулевая переменная восстановлена');
    assert.ok(seenCodes.some(c => c.includes('"id":1,"v":true')), 'переключатель восстановлен');
    assert.ok(seenCodes.some(c => c.includes('"id":2,"v":false')), 'выключенный переключатель восстановлен');
    assert.ok(seenCodes.some(c => c.includes('"v":1234')), 'золото восстановлено');
    assert.ok(seenCodes.some(c => c.includes('"kind":"item","id":1,"n":3')), 'предмет восстановлен');
    // Восстановление тоже пишется в историю.
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(liveExe));
    assert.ok(r.json.entries.some(e => e.act === 'snapshot.restore'), 'restore в истории');

    // Просмотр снимка, удаление.
    r = await req(port, 'GET', '/api/cheat/snapshot/get?gameExe=' + encodeURIComponent(liveExe) + '&id=' + encodeURIComponent(snapId));
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual(r.json.snap.state.gold, 1234);
    r = await req(port, 'POST', '/api/cheat/snapshot/delete', { gameExe: liveExe, id: snapId });
    assert.strictEqual(r.json.deleted, true);
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: snapId });
    assert.strictEqual(r.code, 404, 'удалённый снимок не восстановить');

    // Импорт снимка чужого движка и отказ восстановления.
    r = await req(port, 'POST', '/api/cheat/snapshot/import', { gameExe: liveExe, data: { snaps: [{ name: 'RGSS', state: { engine: 'rgss', gold: 5, variables: {}, switches: {}, items: {}, weapons: {}, armors: {} } }] } });
    assert.strictEqual(r.json.ok, true);
    const otherId = ((r.json.snaps || []).find(x => x.name === 'RGSS') || r.json.snaps[0]).id;
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: otherId });
    assert.strictEqual(r.json.ok, false, 'снимок другого движка не применяется');
    assert.ok(/другого движка/.test(r.json.error || ''));

    // Кривой импорт и очистка истории.
    r = await req(port, 'POST', '/api/cheat/snapshot/import', { gameExe: liveExe, data: { foo: 1 } });
    assert.strictEqual(r.code, 400);
    r = await req(port, 'POST', '/api/cheat/history/clear', { gameExe: liveExe });
    assert.strictEqual(r.json.ok, true);
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(liveExe));
    assert.strictEqual(r.json.entries.length, 0);
    assert.strictEqual(r.json.snaps.length, 0);

    // Экспорт пустых снимков.
    r = await req(port, 'GET', '/api/cheat/snapshot/export?gameExe=' + encodeURIComponent(liveExe));
    assert.strictEqual(r.json.version, 1);
    assert.deepStrictEqual(r.json.snaps, []);
  } finally {
    stop = true;
    try { await hookLoop; } catch (e) { /* noop */ }
    await new Promise(res => app.server.close(res));
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
  console.log('cheathist.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
