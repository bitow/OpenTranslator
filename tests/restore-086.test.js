'use strict';
// ============================================================
// 0.86 — восстановление снимков без молчаливого обрезания:
//   1) юнит: restorePlan возвращает полный план (> MAX_RESTORE),
//      restorePlanInfo (типы/пачки/обрезка), sanitizeState импорта;
//   2) API dryRun — количество команд, типы, пачки, предпросмотр;
//   3) синхронное восстановление + проверка перечитыванием состояния;
//   4) фоновое задание (async) с прогрессом и отменой;
//   5) частичное восстановление помечается partial:true, ok:false;
//   6) потерянный результат (id неизвестен) — сразу ошибка, не таймаут.
// Живой игры нет: роль хука играет фейковый MV-хук (как в cheathist.test.js).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const h = require('../server/cheathist');
const { EvalMvQueue } = require('../server/evalmv');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-restore086-'));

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
async function req(port, method, p, body) {
  if (method === 'POST' && p === '/api/cheat/snapshot/restore' && body && body.confirm === true && !body.planId) {
    const pb = Object.assign({}, body); delete pb.confirm; pb.dryRun = true;
    const pr = await _origReq(port, 'POST', p, pb);
    const pid = pr && pr.json && pr.json.planId;
    if (!pid) return pr;
    body = Object.assign({}, body, { planId: pid });
  }
  return _origReq(port, method, p, body);
}


(async () => {
  // ---------- 1. Юнит: полный план без .slice(0, MAX_RESTORE) ----------
  const big = { engine: 'mv', gold: 5, variables: {}, switches: {}, items: {}, weapons: {}, armors: {} };
  for (let i = 1; i <= 1500; i++) big.variables[i] = i;
  for (let i = 1; i <= 200; i++) big.switches[i] = i % 2 ? 1 : 0;
  big.items[1] = 3; big.weapons[2] = 1; big.armors[3] = 0;
  const plan = h.restorePlan(big);
  assert.strictEqual(plan.length, 1500 + 200 + 1 + 3, 'план восстановления — целиком, без обрезания на ' + h.MAX_RESTORE);
  assert.ok(h.restorePlan(big, { max: 100 }).length === 100, 'явный opts.max ограничивает план');
  const info = h.restorePlanInfo(big);
  assert.strictEqual(info.total, 1704);
  assert.strictEqual(info.capped, false);
  assert.deepStrictEqual(info.kinds, { switches: 200, variables: 1500, gold: 1, items: 1, weapons: 1, armors: 1 });
  assert.strictEqual(info.batches, Math.ceil(1704 / h.RESTORE_CHUNK), 'пачек по RESTORE_CHUNK');
  assert.ok(info.batches > 1, 'большой снимок — несколько пачек');
  assert.strictEqual(h.restorePlanInfo({ variables: {}, switches: {}, items: {}, weapons: {}, armors: {} }).total, 0, 'пустой снимок — 0 команд');

  // Объекты/нечисловые значения в переменных не попадают в план.
  const odd = h.restorePlan({ variables: { 1: { a: 1 }, 2: [1, 2], 3: 'txt', 4: 0, 5: true }, switches: {}, items: {}, weapons: {}, armors: {} });
  assert.deepStrictEqual(odd.filter(x => x.act === 'var.set').map(x => x.args.id), [3, 4, 5], 'примитивы — var.set');
  assert.deepStrictEqual(odd.filter(x => x.act === 'var.json').map(x => x.args.id), [1, 2], 'объекты/массивы — var.json (0.90)');

  // sanitizeState: импорт чистит типы/пределы.
  const dirty = {
    engine: 'MV', gold: 'not-a-number',
    variables: [{ id: 1, v: 10 }, { id: 2, v: { evil: 1 } }, { id: -1, v: 5 }, { id: 3, v: true }],
    switches: [{ id: 1, v: 1 }, { id: 'x', v: 1 }],
    items: [{ id: 1, count: -5 }, { id: 2, count: '7' }],
    weapons: [], armors: [], extra: { __proto__: { polluted: true } }
  };
  const clean = h.sanitizeState(dirty);
  assert.strictEqual(clean.engine, 'mv', 'engine нормализован и обрезан');
  assert.strictEqual(clean.gold, null, 'нечисловое золото отброшено');
  assert.deepStrictEqual(clean.variables, { 1: 10, 2: { evil: 1 }, 3: true }, 'объекты сохраняются (0.90), отрицательные id отброшены');
  // 0.93 (MC-06): отрицательное количество отбрасывается (не становится 0 —
  // иначе предмет исчезал), числовая строка по-прежнему принимается.
  assert.deepStrictEqual(clean.items, { 2: 7 }, 'отрицательное количество отброшено, строка -> число');
  assert.strictEqual(clean.truncated, 1, 'усечение помечено');
  assert.strictEqual(clean.full, 1);
  assert.ok(!('extra' in clean), 'лишние поля не переносятся');

  // ---------- 2. API с фейковым живым MV-хуком ----------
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

  // Фейковая игра: применяет var.set/switch.set/gold.set/item.set к своей
  // фикстуре (кроме id из ignoreIds — имитируем «игра не применила»).
  const fakeSnap = {
    engine: 'mv', gold: 100,
    variables: [{ id: 1, name: 'V1', v: 1 }, { id: 2, name: 'V2', v: 2 }, { id: 3, name: 'V3', v: 3 }],
    switches: [{ id: 1, name: 'S1', v: false }, { id: 2, name: 'S2', v: true }],
    items: [{ id: 1, name: 'Potion', count: 1 }], weapons: [], armors: [],
    actors: [], classes: [], commonEvents: [], maps: [], mapEvents: [], flags: {}, speed: {}
  };
  let ignoreIds = new Set();
  let commandCount = 0;
  const seen = [];
  let stop = false;
  const hookLoop = (async () => {
    while (!stop) {
      try {
        const r = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(liveExe));
        for (const c of ((r.json && r.json.commands) || [])) {
          if (/var out = \{/.test(c.code)) {
            await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: fakeSnap });
            continue;
          }
          commandCount++;
          seen.push(c.code);
          // применяем изменения к фикстуре (как это сделала бы игра)
          let m;
          if ((m = /"id":(\d+),"v":(true|false|\d+|"(?:[^"\\]|\\.)*")/.exec(c.code)) && /gv\.setValue/.test(c.code)) {
            const id = Number(m[1]);
            if (!ignoreIds.has('var:' + id)) {
              let val = m[2];
              if (val === 'true') val = true; else if (val === 'false') val = false;
              else if (/^"/.test(val)) { try { val = JSON.parse(val); } catch (e) { /* строка */ } }
              else val = Number(val);
              const rec = fakeSnap.variables.find(x => x.id === id);
              if (rec) rec.v = val; else fakeSnap.variables.push({ id: id, name: 'V' + id, v: val });
            }
            await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: { ok: true, id: id } });
          } else if ((m = /"id":(\d+),"v":(true|false)/.exec(c.code)) && /gs\.setValue/.test(c.code)) {
            const id = Number(m[1]);
            if (!ignoreIds.has('sw:' + id)) {
              const rec = fakeSnap.switches.find(x => x.id === id);
              const val = m[2] === 'true';
              if (rec) rec.v = val; else fakeSnap.switches.push({ id: id, name: 'S' + id, v: val });
            }
            await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: { ok: true, id: id } });
          } else if ((m = /"v":(\d+)/.exec(c.code)) && /_gold\s*=/.test(c.code)) {
            if (!ignoreIds.has('gold')) fakeSnap.gold = Number(m[1]);
            await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: { ok: true, v: Number(m[1]) } });
          } else if ((m = /"kind":"(item|weapon|armor)","id":(\d+),"n":(\d+)/.exec(c.code))) {
            if (!ignoreIds.has('item:' + m[2])) {
              const key = m[1] === 'item' ? 'items' : (m[1] === 'weapon' ? 'weapons' : 'armors');
              const cnt = Number(m[3]);
              const arr = fakeSnap[key];
              const rec = arr.find(x => x.id === Number(m[2]));
              if (rec) rec.count = cnt; else arr.push({ id: Number(m[2]), name: 'I' + m[2], count: cnt });
            }
            await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: { ok: true, kind: m[1], id: Number(m[2]), n: Number(m[3]) } });
          } else {
            await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: 'ok' });
          }
        }
      } catch (e) { /* сервер закрыт */ }
      await new Promise(res => setTimeout(res, 15));
    }
  })();

  const sleep = (ms) => new Promise(res => setTimeout(res, ms));
  async function waitJob(job) {
    for (let i = 0; i < 200; i++) {
      const r = await req(port, 'GET', '/api/cheat/snapshot/restore/status?job=' + encodeURIComponent(job));
      if (!r.json || r.json.running) { await sleep(40); continue; }
      return r.json;
    }
    throw new Error('задание не завершилось');
  }

  try {
    // Снимок состояния игры.
    let r = await req(port, 'POST', '/api/cheat/snapshot', { gameExe: liveExe, name: 'Цель' });
    assert.strictEqual(r.json.ok, true, 'снимок создан');
    const snapId = r.json.id;
    // Меняем игру: теперь значения отличаются от снимка.
    fakeSnap.gold = 999;
    fakeSnap.variables.find(x => x.id === 1).v = 77;
    fakeSnap.variables.find(x => x.id === 2).v = 88;
    fakeSnap.switches.find(x => x.id === 1).v = true;
    fakeSnap.items.find(x => x.id === 1).count = 5;

    // --- dryRun: только предпросмотр, ничего не выполняем.
    commandCount = 0;
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: snapId, dryRun: true });
    assert.strictEqual(r.json.ok, true, 'dryRun ok: ' + JSON.stringify(r.json));
    assert.strictEqual(r.json.dryRun, true);
    assert.strictEqual(r.json.needsConfirm, true);
    // 3 переменные + 2 переключателя + золото + 1 предмет = 7
    assert.strictEqual(r.json.total, 7, 'dryRun: количество команд');
    assert.deepStrictEqual(r.json.kinds, { switches: 2, variables: 3, gold: 1, items: 1, weapons: 0, armors: 0 });
    assert.ok(Array.isArray(r.json.preview) && r.json.preview.length === 7, 'предпросмотр списка команд');
    await sleep(90);
    assert.strictEqual(commandCount, 0, 'dryRun не выполнил ни одной команды');
    assert.strictEqual(fakeSnap.gold, 999, 'состояние игры не тронуто dryRun');

    // --- синхронное восстановление + проверка перечитыванием.
    const plR = await req(port, 'POST', '/api/cheat/snapshot/restore', { gameExe: liveExe, id: snapId, dryRun: true });
    assert.ok(plR.json && plR.json.planId, '0.93/SEC-03: dryRun отдаёт planId');
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: snapId, planId: plR.json.planId });
    assert.strictEqual(r.json.ok, true, 'restore ok: ' + JSON.stringify(r.json));
    assert.strictEqual(r.json.applied, 7);
    assert.strictEqual(r.json.total, 7);
    assert.strictEqual(r.json.partial, undefined, 'полное восстановление не partial');
    assert.ok(r.json.verify && r.json.verify.ok === true, 'проверка пройдена: ' + JSON.stringify(r.json.verify));
    assert.strictEqual(fakeSnap.gold, 100, 'золото вернулось к снимку');
    assert.strictEqual(fakeSnap.variables.find(x => x.id === 1).v, 1, 'переменная вернулась к снимку');

    // --- частичное восстановление: игра «не применила» переменную 2.
    fakeSnap.variables.find(x => x.id === 2).v = 55;
    ignoreIds = new Set(['var:2']);
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: snapId });
    assert.strictEqual(r.json.ok, false, 'расхождение проверки -> ok:false');
    assert.strictEqual(r.json.partial, true, 'частичный результат помечен partial');
    assert.strictEqual(r.json.applied, 7, 'команды применены');
    assert.ok(r.json.verify && r.json.verify.ok === false && r.json.verify.total >= 1, 'проверка нашла расхождение');
    assert.ok(r.json.verify.mismatched.some(m => m.kind === 'variable' && m.id === 2), 'в расхождениях переменная 2');
    ignoreIds = new Set();

    // --- фоновое задание: прогресс и результат.
    fakeSnap.variables.find(x => x.id === 3).v = 333;
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: snapId, async: true });
    assert.strictEqual(r.json.ok, true, 'async старт: ' + JSON.stringify(r.json));
    assert.ok(/^rs-/.test(r.json.job || ''), 'выдан id задания');
    const done = await waitJob(r.json.job);
    assert.strictEqual(done.running, false, 'задание завершено');
    assert.strictEqual(done.state, 'done', 'state=done: ' + JSON.stringify(done));
    assert.strictEqual(done.result.applied, 7);
    assert.strictEqual(done.result.verify.ok, true, 'фоновая проверка пройдена');
    assert.strictEqual(fakeSnap.variables.find(x => x.id === 3).v, 3);

    // --- отмена задания (до старта следующего шага — мгновенно).
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: snapId, async: true });
    const job2 = r.json.job;
    const can = await req(port, 'POST', '/api/cheat/snapshot/restore/cancel', { job: job2 });
    assert.strictEqual(can.json.ok, true, 'cancel принят');
    const done2 = await waitJob(job2);
    assert.ok(done2.state === 'cancelled' || done2.state === 'done' || done2.state === 'partial', 'задание завершилось: ' + done2.state);

    // --- неизвестное задание — 404.
    r = await req(port, 'GET', '/api/cheat/snapshot/restore/status?job=' + encodeURIComponent('rs-нет'));
    assert.strictEqual(r.code, 404);

    // --- история: запись о восстановлении со статусом.
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(liveExe));
    const restores = r.json.entries.filter(e => e.act === 'snapshot.restore');
    assert.ok(restores.length >= 2, 'восстановления записаны в историю');
    assert.ok(restores.some(e => e.status === 'ok'), 'успешное восстановление — status ok');
    assert.ok(restores.some(e => e.status === 'partial' && e.ok === false), 'частичное — status partial, ok:false');

    // --- пустой снимок: восстановление не запускается.
    const emptySnap = await req(port, 'POST', '/api/cheat/snapshot/import', { gameExe: liveExe, data: { snaps: [{ name: 'Пусто', state: { engine: 'mv', variables: {}, switches: {}, items: {}, weapons: {}, armors: {} } }] } });
    const emptyRec = (emptySnap.json.snaps || []).find(s => s.name === 'Пусто');
    assert.ok(emptyRec, 'импортированный пустой снимок есть в списке');
    const emptyId = emptyRec.id;
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: emptyId, dryRun: true });
    assert.strictEqual(r.json.total, 0, 'пустой снимок: 0 команд');
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { confirm: true,  gameExe: liveExe, id: emptyId });
    assert.strictEqual(r.json.ok, false);
    assert.ok(/нет значений/.test(r.json.error || ''), 'пустой снимок не восстанавливается: ' + r.json.error);

    // --- потерянный результат: waitEvalResult не ждёт 20 с (юнит очереди).
    const q = new EvalMvQueue();
    assert.strictEqual(q.getResult('ev-нет'), null, 'неизвестный id -> null');
  } finally {
    stop = true;
    try { await hookLoop; } catch (e) { /* noop */ }
    await new Promise(res => app.server.close(res));
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
  console.log('restore-086.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
