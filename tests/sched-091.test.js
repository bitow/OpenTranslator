'use strict';
// ============================================================
// 0.91: планировщик запросов перевода (server/sched.js).
//  A. Приоритет: live(0) → autotr(1) → batch(2), FIFO внутри приоритета.
//  B. Лимит на ключ (движок/игра) соблюдается.
//  C. Отмена из очереди — AbortError, задача не запускается.
//  D. Отмена активной — вызывающий получает AbortError сразу, слот
//     освобождается только после завершения промиса fn().
// ============================================================
const assert = require('assert');
const { Scheduler } = require('../server/sched');

const tick = (ms) => new Promise(r => setTimeout(r, ms || 5));

async function main() {
  // A/B: блокируем единственный слот и проверяем порядок выхода.
  {
    const s = new Scheduler();
    const lim = [{ key: 'e', max: 1 }];
    let releaseBlocker;
    const blocker = s.run(lim, () => new Promise(r => { releaseBlocker = r; }), { prio: 0 });
    const order = [];
    const t1 = s.run(lim, async () => { order.push('a1'); return 1; }, { prio: 1 });
    const t2 = s.run(lim, async () => { order.push('l1'); return 2; }, { prio: 0 });
    const t3 = s.run(lim, async () => { order.push('b1'); return 3; }, { prio: 2 });
    const t4 = s.run(lim, async () => { order.push('a2'); return 4; }, { prio: 1 });
    await tick(1); // _launch вызывает fn в микрозадаче
    assert.strictEqual(s.stats().queued, 4, 'четыре задачи в очереди');
    releaseBlocker('ok');
    const res = await Promise.all([blocker, t1, t2, t3, t4]);
    assert.deepStrictEqual(res, ['ok', 1, 2, 3, 4]);
    assert.deepStrictEqual(order, ['l1', 'a1', 'a2', 'b1'], 'порядок приоритетов/FIFO');
    assert.strictEqual(s.stats().queued, 0);
    assert.strictEqual(s.stats().active.length, 0, 'все слоты освобождены');
  }

  // B: лимит на игру и движок одновременно.
  {
    const s = new Scheduler();
    const lims = (g) => [{ key: 'engine:e', max: 2 }, { key: 'exe:' + g, max: 1 }];
    let activeGame = 0, maxGame = 0;
    const mk = (g, n) => s.run(lims(g), async () => {
      if (g === 'g1') { activeGame++; maxGame = Math.max(maxGame, activeGame); }
      await tick(n);
      if (g === 'g1') activeGame--;
      return g + n;
    }, { prio: 0 });
    const jobs = [mk('g1', 15), mk('g1', 15), mk('g2', 15), mk('g3', 15)];
    await Promise.all(jobs);
    assert.strictEqual(maxGame, 1, 'на одну игру не более 1 (лимит max:1)');
    assert.strictEqual(s.stats().active.length, 0);
  }

  // C: отмена из очереди.
  {
    const s = new Scheduler();
    const lim = [{ key: 'e', max: 1 }];
    let rel;
    const b = s.run(lim, () => new Promise(r => { rel = r; }), {});
    const ac = new AbortController();
    let ran = false;
    const q = s.run(lim, async () => { ran = true; return 'bad'; }, { signal: ac.signal });
    ac.abort();
    let err = null;
    try { await q; } catch (e) { err = e; }
    assert.ok(err && err.name === 'AbortError', 'отменённая из очереди — AbortError');
    assert.strictEqual(ran, false, 'fn отменённой из очереди не вызван');
    rel('x');
    await b;
    assert.strictEqual(s.stats().queued, 0);
    assert.strictEqual(s.stats().active.length, 0);
  }

  // D: отмена активной задачи — сразу AbortError, слот держится до конца fn.
  {
    const s = new Scheduler();
    const lim = [{ key: 'e', max: 1 }];
    const ac = new AbortController();
    let relActive;
    const p = s.run(lim, () => new Promise(r => { relActive = r; }), { signal: ac.signal });
    await tick(5);
    assert.strictEqual(s.stats().active[0][1], 1, 'активная занимает слот');
    ac.abort();
    let err = null;
    try { await p; } catch (e) { err = e; }
    assert.ok(err && err.name === 'AbortError', 'активная отменённая — AbortError сразу');
    assert.strictEqual(s.stats().active[0][1], 1, 'слот ещё занят до завершения fn');
    const next = s.run(lim, async () => 'next', {});
    await tick(5);
    let nextResolved = false;
    next.then(() => { nextResolved = true; });
    await tick(5);
    assert.strictEqual(nextResolved, false, 'следующая ждёт освобождения слота');
    relActive('done');
    assert.strictEqual(await next, 'next');
    assert.strictEqual(s.stats().active.length, 0, 'слот освобождён после fn');
  }

  console.log('sched-091.test.js: ok');
}

main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
