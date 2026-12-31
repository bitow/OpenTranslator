'use strict';
// Пакетный перевод: очередь BatchRunner на mock-translate,
// экстракторы строк per engine и HTTP-эндпоинты /api/batch/*.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BatchRunner, detectEngine, extractMvStrings, extractRenpyStrings, extractRgssStrings, normEngine } = require('../server/batch');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-batch-'));

// --- фикстуры: фейковые игры в tmp ---
function makeMvGame(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'www', 'js'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'www', 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'www', 'index.html'), '<html><body><script src="js/main.js"></script></body></html>');
  fs.writeFileSync(path.join(dir, 'www', 'js', 'main.js'), '//');
  fs.writeFileSync(path.join(dir, 'www', 'js', 'rmmz_objects.js'), '//');
  fs.writeFileSync(path.join(dir, 'www', 'data', 'System.json'), JSON.stringify({
    switches: ['こんにちは', 'テスト'],
    nested: { text: '世界、こんにちは' },
    ru: 'Привет' // кириллица — уже переведено, не шлём
  }));
  const exe = path.join(dir, 'Game.exe');
  fs.writeFileSync(exe, 'MZ');
  return exe;
}

function makeDeps(overrides) {
  const calls = [];
  const deps = {
    config: { get: (k) => ({ fromLang: 'ja', toLang: 'ru', engine: 'google' }[k]) },
    translateForGame: async (text, from, to, exe) => {
      calls.push({ text, exe });
      return { translated: '[RUS]' + text, cached: false };
    },
    backupSaves: (exe) => { calls.push({ backup: exe }); return null; },
    installHooks: (exe) => { calls.push({ hooks: exe }); return { mv: 'hook' }; },
    importTrsDoc: (exe) => { calls.push({ doc: exe }); return 3; },
    generateBat: (exe) => { calls.push({ bat: exe }); },
    launchGame: (exe) => { calls.push({ launch: exe }); return 4242; }
  };
  Object.assign(deps, overrides || {});
  deps._calls = calls;
  return deps;
}

// Ждём пока очередь опустеет (все items terminal, runner не busy).
function waitIdle(runner, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const s = runner.status();
      const done = s.items.length && s.items.every(i => i.status === 'done' || i.status === 'error');
      if (!s.running && done) { clearInterval(iv); resolve(s); }
      else if (Date.now() - t0 > (timeoutMs || 8000)) { clearInterval(iv); reject(new Error('timeout ожидания очереди: ' + JSON.stringify(s.items.map(i => ({ st: i.status, step: i.step, err: i.error }))))); }
    }, 40);
  });
}

(async () => {
  // --- normEngine: маппинг имён движков inventory ---
  assert.strictEqual(normEngine('rpgmv'), 'mv');
  assert.strictEqual(normEngine('rpgmz'), 'mv');
  assert.strictEqual(normEngine('krkrz'), 'krkr');
  assert.strictEqual(normEngine('kag3'), 'krkr');
  assert.strictEqual(normEngine('renpy'), 'renpy');
  assert.strictEqual(normEngine('rpgmvxa'), 'rgss');
  assert.strictEqual(normEngine('rpgmxp'), 'rgss');
  assert.strictEqual(normEngine(''), '');
  assert.strictEqual(normEngine('unity_mono'), 'unity_mono');

  // --- detectEngine по маркерам папки ---
  const mvExe = makeMvGame('mv1');
  assert.strictEqual(detectEngine(mvExe), 'mv');
  const rgssDir = path.join(tmp, 'rgss1');
  fs.mkdirSync(path.join(rgssDir, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(rgssDir, 'Data', 'Map001.rvdata2'), Buffer.from([4, 8]));
  const rgssExe = path.join(rgssDir, 'Game.exe');
  fs.writeFileSync(rgssExe, 'MZ');
  assert.strictEqual(detectEngine(rgssExe), 'rgss');
  const krkrDir = path.join(tmp, 'krkr1');
  fs.mkdirSync(krkrDir, { recursive: true });
  fs.writeFileSync(path.join(krkrDir, 'data.xp3'), 'x');
  const krkrExe = path.join(krkrDir, 'Game.exe');
  fs.writeFileSync(krkrExe, 'MZ');
  assert.strictEqual(detectEngine(krkrExe), 'krkr');
  const renpyDir = path.join(tmp, 'renpy1', 'game');
  fs.mkdirSync(renpyDir, { recursive: true });
  fs.writeFileSync(path.join(renpyDir, 'script.rpy'), 'label start:\n    return\n');
  const renpyExe = path.join(tmp, 'renpy1', 'Game.exe');
  fs.writeFileSync(renpyExe, 'MZ');
  assert.strictEqual(detectEngine(renpyExe), 'renpy');
  const plainDir = path.join(tmp, 'plain1');
  fs.mkdirSync(plainDir, { recursive: true });
  const plainExe = path.join(plainDir, 'Game.exe');
  fs.writeFileSync(plainExe, 'MZ');
  assert.strictEqual(detectEngine(plainExe), 'other');

  // --- extractMvStrings: CJK из www/data, дедуп, пропуск кириллицы, cap ---
  const mvStrings = extractMvStrings(path.dirname(mvExe), 100);
  assert.ok(mvStrings.includes('こんにちは'), 'CJK-строка собрана');
  assert.ok(mvStrings.includes('世界、こんにちは'), 'вложенная строка собрана');
  assert.ok(!mvStrings.includes('Привет'), 'кириллица пропущена');
  assert.strictEqual(mvStrings.filter(s => s === 'こんにちは').length, 1, 'дедупликация');
  assert.strictEqual(extractMvStrings(path.dirname(mvExe), 1).length, 1, 'cap respected');
  assert.deepStrictEqual(extractMvStrings(path.join(tmp, 'no-such-dir'), 10), [], 'нет папки — пусто');

  // --- extractRenpyStrings: диалоги из .rpy, комментарии и кириллица — мимо ---
  const renpyGame = path.join(tmp, 'renpy2');
  fs.mkdirSync(path.join(renpyGame, 'game'), { recursive: true });
  fs.writeFileSync(path.join(renpyGame, 'game', 'script.rpy'), [
    '# "комментарий в кавычках" — не реплика',
    'e "こんにちは、世界！"',
    'n "Привет, мир"',
    'e "テスト\\n二行目のセリフ"'
  ].join('\n'));
  const renpyStrings = extractRenpyStrings(renpyGame, 100);
  assert.ok(renpyStrings.includes('こんにちは、世界！'), 'реплика собрана');
  assert.ok(renpyStrings.includes('テスト\n二行目のセリフ'), '\\n разэкранирован');
  assert.ok(!renpyStrings.some(s => s.includes('Привет')), 'кириллица пропущена');
  assert.ok(!renpyStrings.some(s => s.includes('комментарий')), 'комментарий пропущен');

  // --- extractRgssStrings: CJK из marshal-подобных .rvdata2 ---
  const rgssGame = path.join(tmp, 'rgss2');
  fs.mkdirSync(path.join(rgssGame, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(rgssGame, 'Data', 'Map001.rvdata2'),
    Buffer.concat([Buffer.from([4, 8]), Buffer.from('こんにちは世界', 'utf8'), Buffer.from([0, 0])]));
  const rgssStrings = extractRgssStrings(rgssGame, 100);
  assert.ok(rgssStrings.includes('こんにちは世界'), 'CJK-строка из .rvdata2 собрана');

  // --- очередь: последовательная обработка, шаги записаны ---
  const mvExe2 = makeMvGame('mv2');
  const runner = new BatchRunner(makeDeps());
  const enq = runner.enqueue([mvExe, mvExe2], { launch: false });
  assert.strictEqual(enq.ok, true);
  assert.strictEqual(enq.added, 2);
  const st = await waitIdle(runner);
  assert.strictEqual(st.items.length, 2);
  for (const it of st.items) {
    assert.strictEqual(it.status, 'done', 'играна обработана: ' + JSON.stringify(it.error));
    assert.ok(it.steps.backup, 'шаг backup');
    assert.ok(it.steps.hooks, 'шаг hooks');
    assert.deepStrictEqual(it.steps.doc, { imported: 3 }, 'шаг doc');
    assert.strictEqual(it.steps.translate.engine, 'mv', 'движок определён');
    assert.strictEqual(it.steps.translate.strings, 3, '3 CJK-строки прогреты');
    assert.strictEqual(it.steps.translate.translated, 3);
    assert.deepStrictEqual(it.steps.launch, { skipped: true }, 'launch skipped');
    assert.deepStrictEqual(it.steps.hello, { skipped: true });
  }
  // Последовательность: все переводы game1 — до переводов game2.
  const exeOrder = runner.deps._calls.filter(c => c.text !== undefined).map(c => c.exe);
  const last1 = exeOrder.lastIndexOf(mvExe);
  const first2 = exeOrder.indexOf(mvExe2);
  assert.ok(last1 >= 0 && first2 > last1, 'очередь последовательна: ' + JSON.stringify(exeOrder));

  // --- очередь: запуск + hook-hello (launchGame дёргает runner.hello) ---
  const runner2 = new BatchRunner(makeDeps({
    launchGame: (exe) => { setTimeout(() => runner2.hello(exe), 60); return 999; }
  }));
  runner2.enqueue([mvExe], { launch: true, helloTimeoutMs: 5000 });
  const st2 = await waitIdle(runner2);
  assert.strictEqual(st2.items[0].status, 'done');
  assert.deepStrictEqual(st2.items[0].steps.launch, { ok: true, pid: 999 });
  assert.deepStrictEqual(st2.items[0].steps.hello, { ok: true }, 'hello пойман через реестр');

  // --- очередь: таймаут hello не фатален ---
  const runner3 = new BatchRunner(makeDeps()); // launchGame не зовёт hello
  runner3.enqueue([mvExe], { launch: true, helloTimeoutMs: 400 });
  const st3 = await waitIdle(runner3, 6000);
  assert.strictEqual(st3.items[0].status, 'done', 'играна всё равно done');
  assert.strictEqual(st3.items[0].steps.hello.ok, false, 'hello — таймаут');
  assert.ok(String(st3.items[0].steps.hello.note).includes('таймаут'));

  // --- очередь: exe не найден → error, очередь не ломается ---
  const runner4 = new BatchRunner(makeDeps());
  runner4.enqueue([path.join(tmp, 'nope', 'Game.exe'), mvExe], { launch: false });
  const st4 = await waitIdle(runner4);
  assert.strictEqual(st4.items[0].status, 'error');
  assert.ok(String(st4.items[0].error).includes('exe не найден'));
  assert.strictEqual(st4.items[1].status, 'done', 'вторая игра обработана после ошибки');

  // --- waitHello: маркер-файл (хук поздоровался на другой порт/раньше) ---
  const runner5 = new BatchRunner(makeDeps());
  runner5.opts.helloTimeoutMs = 400;
  const gamedir = path.dirname(mvExe);
  const marker = path.join(gamedir, 'ot_hook_ok.json');
  fs.writeFileSync(marker, '{}');
  assert.strictEqual(await runner5.waitHello(mvExe, Date.now() - 1000), true, 'свежий маркер → true');
  const past = new Date(Date.now() - 60000);
  fs.utimesSync(marker, past, past);
  assert.strictEqual(await runner5.waitHello(mvExe, Date.now()), false, 'старый маркер → false');
  fs.unlinkSync(marker);

  // --- HTTP: /api/batch/start + /api/batch/status через createApp ---
  const mockFetch = async (url) => {
    if (String(url).includes('translate_a/single')) {
      const q = decodeURIComponent(String(url).split('q=')[1] || '');
      return { ok: true, json: async () => [[['[RUS]' + q, q]]] };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const app = createApp({
    configFile: path.join(tmp, 'cfg', 'config.json'),
    libraryFile: path.join(tmp, 'lib', 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    publicDir: path.join(__dirname, '..', 'public'),
    fetchImpl: mockFetch
  });
  function req(port, method, p, body) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const r = require('http').request({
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
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const bad = await req(port, 'POST', '/api/batch/start', { games: [] });
    assert.strictEqual(bad.code, 400, 'пустой список → 400');
    const start = await req(port, 'POST', '/api/batch/start', { games: [mvExe], launch: false });
    assert.strictEqual(start.code, 200);
    assert.strictEqual(start.json.ok, true);
    assert.strictEqual(start.json.added, 1);
    // Ждём пока очередь drained'нётся.
    let fin = null;
    for (let i = 0; i < 100 && !fin; i++) {
      const s = await req(port, 'GET', '/api/batch/status');
      assert.strictEqual(s.code, 200);
      const it = s.json.items[0];
      if (it && (it.status === 'done' || it.status === 'error')) fin = it;
      else await new Promise(r2 => setTimeout(r2, 100));
    }
    assert.ok(fin, 'очередь завершилась');
    assert.strictEqual(fin.status, 'done');
    assert.strictEqual(fin.steps.translate.strings, 3, 'строки прогреты через реальный translateForGame');
    assert.strictEqual(fin.steps.translate.translated, 3);
    // Кэш trs прогрет: файл кэша по exe появился.
    const trsFiles = fs.readdirSync(path.join(tmp, 'trs'));
    assert.strictEqual(trsFiles.length, 1, 'кэш-файл создан');
    const cache = JSON.parse(fs.readFileSync(path.join(tmp, 'trs', trsFiles[0]), 'utf8'));
    assert.ok(cache['こんにちは'] && cache['こんにちは'].dst === '[RUS]こんにちは', 'кэш содержит перевод');
    // API отмены/очистки очереди.
    const stp = await req(port, 'POST', '/api/batch/stop', {});
    assert.strictEqual(stp.code, 200);
    assert.strictEqual(stp.json.ok, true);
    const clr = await req(port, 'POST', '/api/batch/clear', {});
    assert.strictEqual(clr.code, 200);
    assert.ok(clr.json.removed >= 1);
  } finally {
    app.server.close();
  }

  // --- опции не протекают между enqueue; stop/clear/prune ---
  {
    const r6 = new BatchRunner(makeDeps());
    r6.enqueue([mvExe], { launch: false, limit: 3, helloTimeoutMs: 100 });
    await waitIdle(r6);
    assert.strictEqual(r6.opts.limit, 3);
    r6.enqueue([], {});
    assert.strictEqual(r6.opts.launch, true, 'launch вернулся к дефолту');
    assert.strictEqual(r6.opts.limit, 40, 'limit вернулся к дефолту');
    assert.strictEqual(r6.opts.helloTimeoutMs, 15000);
    r6.enqueue([mvExe], { launch: false });
    await waitIdle(r6);
    assert.strictEqual(r6.items.length, 2);
    // clear: завершённые позиции убраны, новых нет.
    const c = r6.clear();
    assert.strictEqual(c.ok, true);
    assert.strictEqual(c.removed, 2);
    assert.strictEqual(r6.status().items.length, 0);
    // prune: не больше MAX_FINISHED_ITEMS завершённых позиций.
    for (let i = 0; i < 120; i++) r6.items.push({ exe: 'x' + i + '.exe', name: 'x', engine: '', status: 'done', step: '', steps: {}, error: null, startedAt: 0, finishedAt: 0 });
    const pr = r6.prune();
    assert.strictEqual(pr, 20, 'лишние 20 отброшены');
    assert.strictEqual(r6.items.length, 100);
    // stop: ждущие игры отменяются сразу, запущенная — на границе шага.
    const r7 = new BatchRunner(makeDeps());
    r7.enqueue([mvExe, mvExe2], { launch: false });
    const sp = r7.stop();
    assert.strictEqual(sp.ok, true);
    assert.strictEqual(sp.cancelled, 2, 'обе ждущие отменены');
    await new Promise(res => setTimeout(res, 150));
    assert.ok(r7.status().items.every(i => i.status === 'cancelled'), 'очередь остановлена');
    assert.strictEqual(r7.status().running, false);
    // Новый enqueue после stop снова работает.
    r7.enqueue([mvExe], { launch: false });
    let last7 = null;
    for (let i = 0; i < 120 && !last7; i++) {
      const its = r7.status().items;
      const it = its[its.length - 1];
      if (it && it.status === 'done') last7 = it;
      else await new Promise(res => setTimeout(res, 50));
    }
    assert.ok(last7, 'после stop очередь снова работает');
  }

  console.log('OK batch: очередь, экстракторы, эндпоинты');
})().catch(e => { console.error(e); process.exit(1); });