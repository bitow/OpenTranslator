'use strict';
// ============================================================
// 0.91 (B6) — регрессионные тесты жизненного цикла автоперевода:
//  - честный прогресс (done=успехи, processed=попытки, errors, percent);
//  - лимит/длинные строки видны (capped/note), а не исчезают молча;
//  - stop() прерывает in-flight запросы (AbortSignal);
//  - закрытие игры (onExit / onGameExit) останавливает задачу;
//  - продолжение не обнуляет прогресс (кэш-хиты считаются сразу);
//  - launchGame зовёт onExit ровно один раз.
// Только mock, без сети и реальных игр.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AutoTranslate } = require('../server/autotr');
const { launchGame } = require('../server/launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-autotr-091-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function mk(deps) {
  const dir = fs.mkdtempSync(path.join(tmp, 'st-'));
  return new AutoTranslate(Object.assign({
    dir: dir,
    engineOf: () => 'mv',
    extract: () => ({ engine: 'mv', strings: [] }),
    fromOf: () => 'ja',
    toOf: () => 'ru',
    concurrency: 1
  }, deps));
}

async function waitDone(at, exe, ms) {
  const t0 = Date.now();
  for (;;) {
    const s = at.status(exe);
    if (!s.active && s.exists) return s;
    if (Date.now() - t0 > (ms || 2000)) return s;
    await sleep(10);
  }
}

async function main() {
  // ---- T1: честный прогресс при ошибке ----
  {
    let calls = 0;
    const at = mk({
      extract: () => ({ engine: 'mv', strings: ['a', 'b', 'c', 'd'] }),
      translateForGame: async (s) => {
        calls++;
        if (s === 'b') throw new Error('boom');
        return { translated: 'RU ' + s, cached: false };
      }
    });
    const exe = 'C:\\t\\T1\\Game.exe';
    const st0 = at.start(exe);
    assert.ok(st0.started, 'T1 старт');
    const s = await waitDone(at, exe);
    assert.strictEqual(calls, 4, 'T1 все строки попробованы');
    assert.strictEqual(s.done, 3, 'T1 done = только успешные');
    assert.strictEqual(s.processed, 4, 'T1 processed = все попытки');
    assert.strictEqual(s.errors, 1, 'T1 errors=1');
    assert.strictEqual(s.percent, 75, 'T1 percent=75, не 100');
    assert.strictEqual(s.completed, false, 'T1 completed:false при ошибке');
    assert.ok(/ошибок: 1/.test(s.note), 'T1 note про ошибки: ' + s.note);
    // при повторном запуске возобновляется (строки сохранены)
    at.deps.translateForGame = async (s2) => ({ translated: 'RU ' + s2 });
    const stRes = at.start(exe);
    assert.ok(stRes.resumed || stRes.running, 'T1b возобновление');
    const s2 = await waitDone(at, exe);
    assert.strictEqual(s2.completed, true, 'T1b после добора completed');
    assert.strictEqual(s2.done, 4);
  }

  // ---- T2: лимит и длинные строки видны ----
  {
    let calls = 0;
    const at = mk({
      maxStrings: 3,
      extract: () => ({ engine: 'mv', strings: ['s1', 'x'.repeat(2500), 's2', 's3', 's4', 's5'] }),
      translateForGame: async (s) => { calls++; return { translated: 'RU ' + s }; }
    });
    const exe = 'C:\\t\\T2\\Game.exe';
    const r = at.start(exe);
    assert.strictEqual(r.total, 3, 'T2 total = лимит 3');
    const s = await waitDone(at, exe);
    assert.strictEqual(calls, 3, 'T2 переведено 3');
    assert.ok(s.capped, 'T2 capped есть в статусе');
    assert.strictEqual(s.capped.extracted, 6, 'T2 extracted=6');
    assert.strictEqual(s.capped.kept, 3, 'T2 kept=3');
    assert.strictEqual(s.capped.droppedLong, 1, 'T2 droppedLong=1');
    assert.strictEqual(s.capped.droppedTotal, 3, 'T2 droppedTotal=3');
    assert.ok(/лимит: 3 из 6/.test(s.note), 'T2 note про лимит: ' + s.note);
    assert.ok(/длинных: 1/.test(s.note), 'T2 note про длинные: ' + s.note);
  }

  // ---- T3: stop() прерывает in-flight (AbortSignal) ----
  {
    let aborted = false;
    let started = 0;
    const at = mk({
      concurrency: 1,
      extract: () => ({ engine: 'mv', strings: ['a', 'b', 'c', 'd', 'e'] }),
      translateForGame: (s, from, to, exe, eng, opts) => new Promise((resolve, reject) => {
        started++;
        const sig = opts && opts.signal;
        if (!sig) { reject(new Error('нет signal')); return; }
        const onA = () => { aborted = true; reject(Object.assign(new Error('перевод отменён'), { name: 'AbortError' })); };
        sig.addEventListener('abort', onA, { once: true });
      })
    });
    const exe = 'C:\\t\\T3\\Game.exe';
    at.start(exe);
    await sleep(30);
    assert.ok(started >= 1, 'T3 запрос в полёте');
    const st = at.stop(exe);
    assert.strictEqual(st.stopped, true, 'T3 stop вернул stopped');
    await sleep(30);
    assert.strictEqual(aborted, true, 'T3 signal.aborted получен');
    const s = await waitDone(at, exe);
    assert.strictEqual(s.active, false, 'T3 задача остановлена');
    assert.strictEqual(s.errors, 0, 'T3 abort — не ошибка движка');
    assert.ok(/остановлено/.test(s.note), 'T3 note остановлено: ' + s.note);
    assert.ok(started <= 1, 'T3 после abort новых запросов нет');
  }

  // ---- T4: закрытие игры → onGameExit останавливает задачу ----
  {
    let started = 0;
    const at = mk({
      concurrency: 1,
      exitGraceMs: 15,
      extract: () => ({ engine: 'mv', strings: ['a', 'b', 'c', 'd'] }),
      translateForGame: (s, from, to, exe, eng, opts) => new Promise((resolve, reject) => {
        started++;
        const sig = opts && opts.signal;
        if (sig) sig.addEventListener('abort', () => reject(Object.assign(new Error('отмена'), { name: 'AbortError' })), { once: true });
      })
    });
    const exe = 'C:\\t\\T4\\Game.exe';
    at.start(exe);
    await sleep(20);
    const r = at.onGameExit(exe);
    assert.strictEqual(r.scheduled, true, 'T4 onGameExit запланировал останов');
    assert.strictEqual(at.status(exe).active, true, 'T4 до grace задача ещё активна');
    await sleep(80);
    const s = await waitDone(at, exe);
    assert.strictEqual(s.active, false, 'T4 после grace остановлена');
    assert.strictEqual(s.errors, 0, 'T4 без ошибок');
    assert.ok(started >= 1, 'T4 запрос был');
  }

  // ---- T5: продолжение не обнуляет прогресс (кэш-хиты) ----
  {
    const cache = new Map();
    let calls = 0;
    const stateDir = fs.mkdtempSync(path.join(tmp, 'st-resume-'));
    const deps = {
      dir: stateDir,
      extract: () => ({ engine: 'mv', strings: ['l1', 'l2', 'l3', 'l4'] }),
      hasCached: (exe, s, from, to) => cache.get(s) === from + '>' + to,
      translateForGame: async (s, from, to) => {
        calls++;
        await sleep(15);
        cache.set(s, from + '>' + to);
        return { translated: 'RU ' + s, cached: false };
      }
    };
    const at1 = mk(deps);
    const exe = 'C:\\t\\T5\\Game.exe';
    at1.start(exe);
    // ждём 2 успеха (concurrency 1 → по одному), потом стоп
    for (let i = 0; i < 200; i++) {
      const s = at1.status(exe);
      if (s.done >= 2 || !s.active) break;
      await sleep(5);
    }
    at1.stop(exe);
    await waitDone(at1, exe);
    const st1 = at1.status(exe);
    assert.ok(st1.done >= 2, 'T5 до stop переведено >=2: ' + st1.done);
    assert.strictEqual(st1.completed, false, 'T5 не завершено');

    const callsBefore = calls;
    const at2 = mk(deps);
    const r2 = at2.start(exe);
    assert.ok(r2.resumed, 'T5b возобновлено из файла состояния');
    const imm = at2.status(exe);
    assert.strictEqual(imm.done, st1.done, 'T5b done сразу = уже переведённые (из кэша)');
    const s2 = await waitDone(at2, exe, 3000);
    assert.strictEqual(s2.completed, true, 'T5b завершено после добора');
    assert.strictEqual(s2.done, 4, 'T5b всего 4');
    assert.strictEqual(calls - callsBefore, 4 - st1.done, 'T5b кэшированные строки не переводились заново');
    assert.ok(!fs.existsSync(path.join(at2.dir, '..', 'nope')), 'noop');
  }

  // ---- T6: launchGame зовёт onExit ровно один раз ----
  {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const exeDir = path.join(tmp, 'exit-game');
    fs.mkdirSync(exeDir, { recursive: true });
    let exits = 0;
    let info = null;
    const done = new Promise(resolve => {
      launchGame(comspec, '/c exit 0', exeDir, comspec, {}, {
        onExit: (i) => { exits++; info = i; resolve(i); }
      });
      setTimeout(() => resolve(null), 5000);
    });
    await done;
    await sleep(50);
    assert.ok(info, 'T6 onExit вызван');
    assert.strictEqual(exits, 1, 'T6 onExit ровно один раз');
    // несуществующий exe: ошибка спавна → onExit один раз
    let exits2 = 0;
    await new Promise(resolve => {
      launchGame(path.join(tmp, 'no-such-game.exe'), '', exeDir, path.join(tmp, 'no-such-game.exe'), {}, {
        onExit: () => { exits2++; resolve(); }
      });
      setTimeout(resolve, 2000);
    });
    await sleep(30);
    assert.strictEqual(exits2, 1, 'T6b onExit при ошибке спавна ровно один раз');
  }

  console.log('autotr-lifecycle-091.test.js: ok');
}

main().catch(e => { console.error(e); process.exit(1); });
