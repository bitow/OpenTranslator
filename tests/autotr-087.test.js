'use strict';
// ============================================================
// 0.87 — автоперевод всего текста при запуске игры (server/autotr.js)
// и продолжение незавершённой задачи.
//   1) дефолты конфига;
//   2) полный прогон: строки → translateForGame → completed, строки убраны;
//   3) продолжение после сбоя движка/перезапуска приложения: строки
//      сохранены, новый экземпляр продолжает (extract не вызывается),
//      уже переведённое приходит из кэша (cached:true);
//   4) смена языка — новая задача; isBusy (batch) и чужие движки — skip;
//   5) stop() — задача не completed, строки сохранены;
//   6) битый файл состояния не роняет сервис; HTTP-статус отвечает.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { AutoTranslate } = require('../server/autotr');
const { DEFAULTS } = require('../server/config');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-autotr-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const exe = path.join(tmp, 'Game', 'Game.exe');

async function waitDone(at, e, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const s = at.status(e);
    if (!s.active) return s;
    await sleep(15);
  }
  return at.status(e);
}

(async () => {
  // 1. Дефолты конфига.
  assert.strictEqual(DEFAULTS.autoTranslateOnLaunch, true, 'автоперевод при запуске включён по умолчанию');
  assert.ok(DEFAULTS.autoTranslateMaxStrings >= 1000, 'потолок строк задан');

  // 2. Полный прогон.
  {
    const state = { calls: [] };
    const dir = path.join(tmp, 'autotr');
    const at = new AutoTranslate({
      dir: dir,
      extract: () => ({ engine: 'mv', strings: ['one', 'two', 'three'] }),
      translateForGame: async (t) => { state.calls.push(t); return { translated: 'X' + t, cached: false }; },
      fromOf: () => 'ja', toOf: () => 'ru', isBusy: () => false, concurrency: 2
    });
    const r = at.start(exe);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.started, true);
    assert.strictEqual(r.total, 3);
    const st = await waitDone(at, exe, 4000);
    assert.strictEqual(st.completed, true, 'задача завершена');
    assert.strictEqual(st.done, 3);
    assert.strictEqual(st.errors, 0);
    assert.strictEqual(st.percent, 100);
    assert.strictEqual(state.calls.length, 3, 'переведены все строки');
    const saved = JSON.parse(fs.readFileSync(at.fileFor(exe), 'utf8'));
    assert.strictEqual(saved.completed, true);
    assert.ok(!Array.isArray(saved.strings), 'завершённая задача не хранит строки');
    // Повторный запуск при завершённой задаче — ничего не делает.
    const r2 = at.start(exe);
    assert.strictEqual(r2.complete, true);
    assert.strictEqual(state.calls.length, 3, 'повторно строки не переводятся');
  }

  // 3. Продолжение незавершённого после перезапуска.
  {
    const dir2 = path.join(tmp, 'autotr2');
    const exe2 = path.join(tmp, 'Game2', 'Game2.exe');
    const st1 = { calls: [] };
    const at1 = new AutoTranslate({
      dir: dir2,
      extract: () => ({ engine: 'mv', strings: ['one', 'two', 'three'] }),
      translateForGame: async (t) => { st1.calls.push(t); if (t === 'two') throw new Error('engine down'); return { translated: 'X', cached: false }; },
      fromOf: () => 'ja', toOf: () => 'ru', isBusy: () => false, concurrency: 1
    });
    at1.start(exe2);
    const s1 = await waitDone(at1, exe2, 4000);
    assert.strictEqual(s1.completed, false, 'с ошибкой движка задача не completed');
    assert.ok(s1.errors >= 1, 'ошибка учтена');
    const raw1 = JSON.parse(fs.readFileSync(at1.fileFor(exe2), 'utf8'));
    assert.ok(Array.isArray(raw1.strings) && raw1.strings.length === 3, 'строки сохранены для продолжения');
    // «Перезапуск приложения»: новый экземпляр; extract не вызывается.
    const st2 = { calls: [] };
    const at2 = new AutoTranslate({
      dir: dir2,
      engineOf: () => 'mv',
      extract: () => { throw new Error('extract не должен вызываться при продолжении'); },
      translateForGame: async (t) => { st2.calls.push(t); return { translated: 'X', cached: t !== 'two' }; },
      fromOf: () => 'ja', toOf: () => 'ru', isBusy: () => false, concurrency: 2
    });
    const r2 = at2.start(exe2);
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.started, true);
    assert.strictEqual(r2.resumed, true, 'продолжение сохранённой задачи');
    assert.strictEqual(r2.total, 3);
    const s2 = await waitDone(at2, exe2, 4000);
    assert.strictEqual(s2.completed, true, 'продолжение завершено');
    assert.deepStrictEqual(st2.calls.slice().sort(), ['one', 'three', 'two'], 'пройдены все строки (кэш мгновенный)');
    const raw2 = JSON.parse(fs.readFileSync(at2.fileFor(exe2), 'utf8'));
    assert.strictEqual(raw2.completed, true);
    assert.ok(!Array.isArray(raw2.strings));
  }

  // 4. Смена языка — новая задача; isBusy → batch; прочий движок → skip.
  {
    const sync = { calls: [] };
    const atSkip = new AutoTranslate({
      dir: path.join(tmp, 'a4'), extract: () => ({ engine: 'other', strings: [] }),
      translateForGame: async () => ({ translated: 'x' }), fromOf: () => 'ja', toOf: () => 'ru', isBusy: () => false
    });
    assert.strictEqual(atSkip.start(exe).skipped, 'engine');
    const atBusy = new AutoTranslate({
      dir: path.join(tmp, 'a4'), extract: () => ({ engine: 'mv', strings: ['a'] }),
      translateForGame: async () => ({ translated: 'x' }), fromOf: () => 'ja', toOf: () => 'ru', isBusy: () => true
    });
    assert.strictEqual(atBusy.start(exe).skipped, 'batch');

    let ex = 0;
    const dir3 = path.join(tmp, 'autotr3');
    const exe3 = path.join(tmp, 'G3.exe');
    const mk3 = (to) => new AutoTranslate({
      dir: dir3,
      engineOf: () => 'mv',
      extract: () => { ex++; return { engine: 'mv', strings: ['a'] }; },
      translateForGame: async () => ({ translated: 'b' }),
      fromOf: () => 'ja', toOf: () => to, isBusy: () => false
    });
    const at3 = mk3('ru');
    at3.start(exe3); await waitDone(at3, exe3, 2000);
    assert.strictEqual(ex, 1);
    at3.start(exe3);
    assert.strictEqual(ex, 1, 'тот же язык — завершённая задача, extract не нужен');
    const at3b = mk3('en');
    at3b.start(exe3); await waitDone(at3b, exe3, 2000);
    assert.strictEqual(ex, 2, 'смена языка — новая задача');
    assert.ok(sync.calls.length === 0);
  }

  // 5. stop(): задача не completed, строки сохранены.
  {
    const dir5 = path.join(tmp, 'autotr5');
    const exe5 = path.join(tmp, 'G5.exe');
    const at = new AutoTranslate({
      dir: dir5, extract: () => ({ engine: 'mv', strings: ['a', 'b', 'c'] }),
      translateForGame: () => new Promise(res => setTimeout(() => res({ translated: 'x' }), 40)),
      fromOf: () => 'ja', toOf: () => 'ru', isBusy: () => false, concurrency: 1
    });
    at.start(exe5);
    await sleep(20);
    const sr = at.stop(exe5);
    assert.strictEqual(sr.stopped, true);
    const st = await waitDone(at, exe5, 2000);
    assert.strictEqual(st.completed, false, 'остановленная задача не completed');
    const raw = JSON.parse(fs.readFileSync(at.fileFor(exe5), 'utf8'));
    assert.ok(Array.isArray(raw.strings), 'строки сохранены после stop');
  }

  // 6. Битый файл состояния + HTTP-статус.
  {
    const dir6 = path.join(tmp, 'autotr6');
    const at = new AutoTranslate({
      dir: dir6, extract: () => ({ engine: 'mv', strings: ['a'] }),
      translateForGame: async () => ({ translated: 'b' }), fromOf: () => 'ja', toOf: () => 'ru', isBusy: () => false
    });
    fs.mkdirSync(dir6, { recursive: true });
    fs.writeFileSync(at.fileFor(exe), '{broken', 'utf8');
    assert.strictEqual(at.status(exe).exists, false, 'битый JSON = задачи нет');
    assert.strictEqual(at.start(exe).ok, true);
    await waitDone(at, exe, 2000);

    const app = createApp({
      configFile: path.join(tmp, 'http', 'config.json'),
      libraryFile: path.join(tmp, 'library.json'),
      trsDir: path.join(tmp, 'trs'),
      glossaryDir: path.join(tmp, 'glossary'),
      cheatsDir: path.join(tmp, 'cheats'),
      publicDir: path.join(__dirname, '..', 'public'),
      dataRoot: path.join(tmp, 'root'),
      fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
    });
    assert.ok(app.autotr && typeof app.autotr.start === 'function', 'createApp отдаёт autotr');
    await new Promise(res => app.server.listen(0, '127.0.0.1', res));
    const port = app.server.address().port;
    const get = (p) => new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port, path: p, method: 'GET' }, res => {
        let acc = ''; res.on('data', c => { acc += c; }); res.on('end', () => { try { resolve(JSON.parse(acc)); } catch (e) { reject(e); } });
      });
      r.on('error', reject); r.end();
    });
    const st404 = await get('/api/autotr/status?gameExe=' + encodeURIComponent(exe));
    assert.strictEqual(st404.ok, true, 'статус отвечает ok');
    assert.strictEqual(st404.exists, false, 'для чужой игры состояния нет');
    const st400 = await get('/api/autotr/status');
    assert.strictEqual(st400.ok, false, 'без gameExe — ошибка');
    app.server.close();
  }

  // 7. Проводка «запуск игры через приложение → автоперевод» (0.87-фикс).
  {
    const fsx = require('fs');
    const root = path.join(__dirname, '..');
    const appJs = fsx.readFileSync(path.join(root, 'public/app.js'), 'utf8');
    const idxJs = fsx.readFileSync(path.join(root, 'server/index.js'), 'utf8');
    const html = fsx.readFileSync(path.join(root, 'public/index.html'), 'utf8');
    // /api/launch отдаёт exe (UI раньше подставлял id библиотеки в
    // /api/autotr/status → «нет задачи» и опрос прогресса не работал).
    assert.ok(/\{\s*ok:\s*true,\s*pid:\s*pid,\s*exe:\s*exe,/.test(idxJs), '/api/launch отдаёт exe в ответе');
    assert.ok(/sendJson\(res, 200, \{ ok: true, pid: pid, exe: exe,/.test(idxJs), '/api/launch: exe в JSON');
    assert.ok(appJs.includes('showAutoTr(r.exe || lb.dataset.launch, r.autotr)'), 'UI: статус автоперевода по exe из ответа');
    assert.ok(/if \(gameRec && config\.get\('autoTranslateOnLaunch'\) !== false\) autoTr = autotr\.start\(exe\)/.test(idxJs),
      '/api/launch: автостарт полного перевода при запуске игры');
    assert.ok(idxJs.includes("app.autotr.start(args.launch)"), '--launch: автостарт полного перевода');
    assert.ok(html.includes('id="setAutoTrOnLaunch"'), 'настройка «Автоматически переводить весь текст игры при запуске»');
    assert.ok(appJs.includes("autoTranslateOnLaunch: $('#setAutoTrOnLaunch')"), 'настройка сохраняется в конфиг');
    assert.ok(appJs.includes("info.resumed ? ' (' + tr('продолжение') + ')'"), 'UI показывает «продолжение» для незавершённой задачи');
  }

  console.log('autotr-087.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
