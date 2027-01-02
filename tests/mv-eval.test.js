'use strict';
// ============================================================
// Тесты eval-моста MV/MZ:
//   1) каталог mvlang-пресетов (структура, toggle, синтаксис JS);
//   2) очередь/результаты под HTTP (POST /api/mv/eval -> хук GET
//      /api/game/commands -> POST /api/game/commands/result ->
//      GET /api/mv/result), ошибки валидации, лимит длины результата;
//   3) класс EvalMvQueue: последние 50 результатов, лимиты очереди/опроса;
//   4) vm-песочница MV-хука: опрос очереди, исполнение кода (new Function
//      с $gameVariables/$gamePlayer/...), отправка JSON-результата,
//      ошибка -> ok:false, пустая очередь -> тишина, без игровых объектов
//      хук не опрашивает мост.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { createApp } = require('../server/index');
const evalMvLib = require('../server/evalmv');
const { EvalMvQueue, MV_PRESETS, findPreset } = evalMvLib;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-mveval-'));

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

const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  cheatsDir: path.join(tmp, 'cheats'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
});
// 0.93 (SEC-07): Eval Bridge включается явным Developer Mode.
app.config.set('devMode', true, true);

// --- vm-песочница MV-хука -----------------------------------
function makeHookSandbox(opts) {
  const o = opts || {};
  const hookSrc = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'mv', 'ot_hook.js'), 'utf8');
  const posts = [];
  const logs = [];
  const intervals = [];
  const pending = [];
  const state = { getCommandsCalls: 0 };
  function FakeXHR() {}
  FakeXHR.prototype.open = function (method, url) { this.method = method; this.url = String(url); };
  FakeXHR.prototype.setRequestHeader = function () {};
  FakeXHR.prototype.send = function () {
    if (this.url.indexOf('/api/game/commands') >= 0) {
      state.getCommandsCalls++;
      this.status = 200;
      this.responseText = JSON.stringify({ commands: pending.length ? [pending.shift()] : [] });
    } else if (this.url.indexOf('/api/mapper') >= 0) {
      this.status = 200; this.responseText = '{"mappings":{}}';
    } else {
      this.status = 404; this.responseText = '';
    }
  };
  const sandbox = {
    location: { href: 'file:///game/www/index.html', search: '', pathname: '/www/index.html' },
    navigator: {},
    history: { replaceState: () => {} },
    document: { title: 'Тест' }, // без addEventListener — проверяем guard хука
    fetch: () => {},
    XMLHttpRequest: FakeXHR,
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    setTimeout: () => 0,
    console: { log: () => {} },
    require: (name) => {
      if (name === 'process') {
        return { env: {
          OT_GAME_EXE: 'C:\\Games\\DemoGame\\Game.exe',
          OT_NODE_EXE: process.execPath,
          OT_BRIDGE: 'http://127.0.0.1:37941'
        } };
      }
      if (name === 'fs') {
        return {
          readFileSync: () => { throw new Error('нет файла'); },
          appendFileSync: (p, s) => logs.push(String(s))
        };
      }
      if (name === 'child_process') {
        return { execFileSync: (cmd, args) => {
          const url = String(args[2] || '');
          const body = String(args[3] || '');
          if (url.indexOf('/api/game/commands/result') >= 0) posts.push({ url, body: JSON.parse(body) });
          return '{"ok":true}';
        } };
      }
      return require(name);
    }
  };
  if (o.globals !== false) {
    sandbox.$gameVariables = {
      _store: {},
      setValue(i, v) { this._store[i] = v; },
      value(i) { return this._store[i] || 0; }
    };
    sandbox.$gamePlayer = { _through: false, setThrough(v) { this._through = v; } };
    sandbox.$gameParty = { members: () => [] };
    sandbox.$gameMap = {};
    sandbox.$gameTemp = {};
    sandbox.ConfigManager = { alwaysDash: false };
  }
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  return { sandbox, posts, logs, intervals, pending, state, src: hookSrc };
}

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // ================= 1. Каталог пресетов =================
    assert.ok(Array.isArray(MV_PRESETS) && MV_PRESETS.length >= 7, 'пресетов минимум 7');
    const ids = new Set(MV_PRESETS.map(p => p.id));
    for (const want of ['noclip', 'alwaysDash', 'godMode', 'gold999999', 'speed', 'teleportOnClick']) {
      assert.ok(ids.has(want), 'пресет на месте: ' + want);
    }
    for (const p of MV_PRESETS) {
      assert.ok(p.id && p.title && p.desc && typeof p.code === 'string' && p.code.length > 5, 'структура пресета: ' + p.id);
      assert.doesNotThrow(() => new Function(p.code), 'синтаксис code: ' + p.id);
      if (p.toggle) {
        assert.strictEqual(typeof p.toggle.off, 'string', 'toggle.off — строка: ' + p.id);
        assert.doesNotThrow(() => new Function(p.toggle.off), 'синтаксис toggle.off: ' + p.id);
      }
    }
    for (const p of MV_PRESETS) {
      if (p.toggle) assert.ok(p.toggle.off.length > 5, 'toggle.off не пустой: ' + p.id);
    }
    assert.ok(findPreset('noclip'), 'findPreset(noclip)');
    assert.strictEqual(findPreset('нет-такого'), null);
    // Ключевые пресеты действительно переключаемые.
    assert.ok(findPreset('alwaysDash').toggle, 'alwaysDash переключаемый');
    assert.ok(findPreset('noclip').toggle, 'noclip переключаемый');

    const pr = await req(port, 'GET', '/api/mv/presets');
    assert.strictEqual(pr.code, 200);
    assert.strictEqual(pr.json.presets.length, MV_PRESETS.length, 'API отдаёт весь каталог');

    // ================= 2. HTTP: очередь/результаты =================
    const exe = 'C:/Games/DemoGame/Game.exe';
    const exeWin = 'C:\\Games\\DemoGame\\Game.exe';
    const code = '$gameVariables.setValue(1, 777); return $gameVariables.value(1)';
    const ev = await req(port, 'POST', '/api/mv/eval', { confirm: true,  gameExe: exeWin, code });
    assert.strictEqual(ev.code, 200);
    assert.strictEqual(ev.json.ok, true);
    assert.ok(ev.json.id, 'id выдан');
    const id = ev.json.id;

    // До выполнения — pending.
    const pend = await req(port, 'GET', '/api/mv/result?id=' + encodeURIComponent(id));
    assert.strictEqual(pend.code, 200);
    assert.strictEqual(pend.json.pending, true, 'до результата — pending');

    // Чужая игра не забирает команду (нормализация exe: регистр/слэши).
    const other = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent('C:/Games/Other/Game.exe'));
    assert.strictEqual(other.json.commands.length, 0, 'чужая игра — пусто');

    // Хук забирает команду.
    const poll = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(exe));
    assert.strictEqual(poll.code, 200);
    assert.strictEqual(poll.json.commands.length, 1, 'хук получил команду');
    assert.strictEqual(poll.json.commands[0].id, id);
    assert.strictEqual(poll.json.commands[0].code, code);
    // Повторный опрос пуст (анти-повтор).
    const poll2 = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(exeWin));
    assert.strictEqual(poll2.json.commands.length, 0, 'повторный опрос — пусто');

    // Хук присылает результат.
    const posted = await req(port, 'POST', '/api/game/commands/result', { id, ok: true, result: 777, gameExe: exeWin });
    assert.strictEqual(posted.code, 200);
    assert.strictEqual(posted.json.ok, true);
    const got = await req(port, 'GET', '/api/mv/result?id=' + encodeURIComponent(id));
    assert.strictEqual(got.code, 200);
    assert.strictEqual(got.json.ok, true);
    assert.strictEqual(got.json.result, 777);

    // Ошибка выполнения.
    const evErr = await req(port, 'POST', '/api/mv/eval', { confirm: true,  gameExe: exeWin, code: 'throw new Error("boom")' });
    const idErr = evErr.json.id;
    await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(exeWin));
    await req(port, 'POST', '/api/game/commands/result', { id: idErr, ok: false, error: 'Error: boom', gameExe: exeWin });
    const gotErr = await req(port, 'GET', '/api/mv/result?id=' + encodeURIComponent(idErr));
    assert.strictEqual(gotErr.json.ok, false);
    assert.ok(gotErr.json.error.includes('boom'), 'текст ошибки сохранён');

    // Длинный результат обрезается лимитом очереди (DEFAULTS.maxResultLen + маркер «…»).
    // Лимит поднят под снимки читов (server/cheatmv.js/cheatrgss.js) — берём из модуля,
    // чтобы тест не зависел от конкретного числа.
    const maxLen = evalMvLib.DEFAULTS.maxResultLen;
    const evBig = await req(port, 'POST', '/api/mv/eval', { confirm: true,  gameExe: exeWin, code: '"длинный"' });
    const idBig = evBig.json.id;
    await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(exeWin));
    await req(port, 'POST', '/api/game/commands/result', { id: idBig, ok: true, result: 'a'.repeat(maxLen + 1000) });
    const gotBig = await req(port, 'GET', '/api/mv/result?id=' + encodeURIComponent(idBig));
    assert.strictEqual(gotBig.json.result.length, maxLen + 1, 'результат обрезан до maxResultLen + …');
    assert.ok(gotBig.json.result.endsWith('…'), 'маркер обрезки');

    // Валидация.
    assert.strictEqual((await req(port, 'POST', '/api/mv/eval', { confirm: true,  code: '1' })).code, 400, 'нужен gameExe');
    assert.strictEqual((await req(port, 'POST', '/api/mv/eval', { confirm: true,  gameExe: exeWin })).code, 400, 'нужен code');
    assert.strictEqual((await req(port, 'POST', '/api/mv/eval', { confirm: true,  gameExe: exeWin, code: '   ' })).code, 400, 'пустой code');
    assert.strictEqual((await req(port, 'POST', '/api/mv/eval', { confirm: true,  gameExe: exeWin, code: 'x'.repeat(evalMvLib.DEFAULTS.maxCodeLen + 1) })).code, 400, 'слишком длинный code');
    assert.strictEqual((await req(port, 'POST', '/api/game/commands/result', {})).code, 400, 'нужен id результата');
    const noId = await req(port, 'GET', '/api/mv/result?id=' + encodeURIComponent('нет-такого'));
    assert.strictEqual(noId.code, 404, 'неизвестный id — 404');
    assert.strictEqual(noId.json.found, false);
    assert.strictEqual((await req(port, 'GET', '/api/mv/result')).code, 400, 'нужен id в query');

    // ================= 3. Класс EvalMvQueue =================
    // 0.86: дефолтный потолок результатов — 200 (пачка восстановления
    // снимка RESTORE_CHUNK=80 должна помещаться целиком, иначе первые
    // результаты вытеснялись до чтения и восстановление ложно падало).
    const qDef = new EvalMvQueue();
    assert.strictEqual(qDef.maxResults, 200, 'дефолтный потолок результатов — 200 (0.86)');
    // Вытеснение проверяем на явном маленьком потолке.
    const q = new EvalMvQueue({ maxResults: 50 });
    let firstId = null, lastId = null;
    for (let i = 0; i < 55; i++) {
      const e = q.enqueue('G.exe', 'return ' + i);
      if (!firstId) firstId = e.id;
      lastId = e.id;
      const cmds = q.poll('g.exe'); // нормализация exe: регистр/слэши
      assert.strictEqual(cmds.length, 1);
      assert.strictEqual(cmds[0].id, e.id);
      q.setResult({ id: e.id, ok: true, result: i });
    }
    assert.strictEqual(q.results.size, 50, 'хранятся последние maxResults результатов');
    assert.strictEqual(q.getResult(firstId), null, 'самый старый результат вытеснен');
    assert.strictEqual(q.getResult(lastId).result, 54, 'последний результат на месте');
    // 0.86: 80 результатов (пачка восстановления) не вытесняются при дефолте.
    const q80 = new EvalMvQueue();
    const ids80 = [];
    for (let i = 0; i < 80; i++) {
      const e = q80.enqueue('G.exe', 'return ' + i);
      ids80.push(e.id);
    }
    const cmds80 = q80.poll('G.exe');
    assert.strictEqual(cmds80.length, 20, 'за один опрос хук забирает maxPoll=20 команд');
    for (let i = 0; i < 20; i++) q80.setResult({ id: ids80[i], ok: true, result: i });
    assert.strictEqual(q80.getResult(ids80[0]).result, 0, 'первый результат пачки не потерян');

    // Объектный результат сохраняет JSON-тип.
    const qo = new EvalMvQueue();
    const eo = qo.enqueue('g.exe', 'return {a:1,b:[2,3]}');
    qo.poll('g.exe');
    const ro = qo.setResult({ id: eo.id, ok: true, result: { a: 1, b: [2, 3] } });
    assert.deepStrictEqual(ro.result, { a: 1, b: [2, 3] }, 'объект сохранён как объект');
    assert.strictEqual(ro.ok, true);

    // undefined -> null.
    const qu = new EvalMvQueue();
    const eu = qu.enqueue('g.exe', '1');
    qu.poll('g.exe');
    assert.strictEqual(qu.setResult({ id: eu.id, ok: true }).result, null, 'undefined -> null');

    // Лимит очереди.
    const q2 = new EvalMvQueue({ maxQueue: 2 });
    q2.enqueue('g', '1'); q2.enqueue('g', '2');
    assert.throws(() => q2.enqueue('g', '3'), e => e.status === 429, 'переполнение очереди -> 429');

    // Лимит команд за один опрос + остаток на следующий.
    const q3 = new EvalMvQueue({ maxPoll: 2 });
    q3.enqueue('g', '1'); q3.enqueue('g', '2'); q3.enqueue('g', '3');
    assert.strictEqual(q3.poll('g').length, 2, 'maxPoll соблюдён');
    assert.strictEqual(q3.poll('g').length, 1, 'остаток отдан на следующем опросе');

    // pending для ещё не опрошенной команды.
    const q4 = new EvalMvQueue();
    const e4 = q4.enqueue('g', '1');
    assert.strictEqual(q4.getResult(e4.id).pending, true, 'pending до опроса');

    // ================= 4. vm-песочница MV-хука =================
    {
      const sb = makeHookSandbox();
      sb.pending.push({ id: 'cmd-1', code: "$gameVariables.setValue(1, 777); return $gameVariables.value(1)" });
      vm.runInContext(sb.src, sb.sandbox, { filename: 'ot_hook.js' });
      // commandTick() на boot отработал: код исполнен в контексте страницы.
      assert.strictEqual(sb.sandbox.$gameVariables.value(1), 777, 'код исполнен: переменная 1 = 777');
      assert.strictEqual(sb.posts.length, 1, 'результат отправлен один раз');
      assert.ok(sb.posts[0].url.indexOf('/api/game/commands/result') >= 0, 'POST на /api/game/commands/result');
      assert.strictEqual(sb.posts[0].body.id, 'cmd-1');
      assert.strictEqual(sb.posts[0].body.ok, true);
      assert.strictEqual(sb.posts[0].body.result, 777, 'JSON-результат 777');
      assert.strictEqual(sb.posts[0].body.gameExe, 'C:\\Games\\DemoGame\\Game.exe');

      const tickEntry = sb.intervals.find(x => x.fn && x.fn.name === 'commandTick');
      assert.ok(tickEntry, 'интервал commandTick зарегистрирован');
      assert.strictEqual(tickEntry.ms, 400, 'опрос раз в ~0.4 с');
      const tick = tickEntry.fn;

      // Ошибка выполнения -> ok:false + error, страница не падает.
      sb.posts.length = 0;
      sb.pending.push({ id: 'cmd-2', code: 'return несуществующаяПеременная.foo' });
      tick();
      assert.strictEqual(sb.posts.length, 1);
      assert.strictEqual(sb.posts[0].body.id, 'cmd-2');
      assert.strictEqual(sb.posts[0].body.ok, false);
      assert.ok(/ReferenceError|несуществующаяПеременная/.test(sb.posts[0].body.error), 'ошибка передана текстом');

      // Нет return -> result:null.
      sb.posts.length = 0;
      sb.pending.push({ id: 'cmd-3', code: '$gameVariables.setValue(2, 5);' });
      tick();
      assert.strictEqual(sb.posts.length, 1);
      assert.strictEqual(sb.posts[0].body.ok, true);
      assert.strictEqual(sb.posts[0].body.result, null);
      assert.strictEqual(sb.sandbox.$gameVariables.value(2), 5, 'побочный эффект кода сохранился');

      // Объектный результат.
      sb.posts.length = 0;
      sb.pending.push({ id: 'cmd-4', code: 'return {a: 1, b: [2, 3]}' });
      tick();
      assert.deepStrictEqual(sb.posts[0].body.result, { a: 1, b: [2, 3] });

      // Пустая очередь — тик молчит (анти-шторм).
      sb.posts.length = 0;
      tick(); tick();
      assert.strictEqual(sb.posts.length, 0, 'пустая очередь — без запросов результата');

      // Пресеты из каталога реально работают на игровых объектах.
      sb.posts.length = 0;
      sb.pending.push({ id: 'cmd-5', code: findPreset('alwaysDash').code });
      tick();
      assert.strictEqual(sb.sandbox.ConfigManager.alwaysDash, true, 'alwaysDash включает ConfigManager.alwaysDash');
      sb.pending.push({ id: 'cmd-6', code: findPreset('alwaysDash').toggle.off });
      tick();
      assert.strictEqual(sb.sandbox.ConfigManager.alwaysDash, false, 'alwaysDash off возвращает false');
      sb.pending.push({ id: 'cmd-7', code: findPreset('noclip').code });
      tick();
      assert.strictEqual(sb.sandbox.$gamePlayer._through, true, 'noclip: _through=true');
      sb.pending.push({ id: 'cmd-8', code: findPreset('noclip').toggle.off });
      tick();
      assert.strictEqual(sb.sandbox.$gamePlayer._through, false, 'noclip off: _through=false');
      // Пресеты возвращают результат (return (function(){...})() — тело функции).
      assert.strictEqual(sb.posts.find(p => p.body.id === 'cmd-5').body.result, 'alwaysDash=true', 'результат alwaysDash');
      assert.strictEqual(sb.posts.find(p => p.body.id === 'cmd-5').body.ok, true);
      assert.strictEqual(sb.posts.find(p => p.body.id === 'cmd-7').body.result, 'through=true', 'результат noclip');
      assert.strictEqual(sb.posts.find(p => p.body.id === 'cmd-8').body.result, 'through=false', 'результат noclip off');
    }

    // Без игровых объектов ($gameVariables/$gameParty/$gamePlayer) хук
    // всё равно опрашивает очередь: код без ссылок на объекты выполняется,
    // а код, трогающий отсутствующие объекты, возвращает честную ошибку
    // (не «зависает» в pending). Это чинит молчание на ранних экранах.
    {
      const sb2 = makeHookSandbox({ globals: false });
      sb2.pending.push({ id: 'wait-1', code: 'return 1' });
      vm.runInContext(sb2.src, sb2.sandbox, { filename: 'ot_hook.js' });
      const tickEntry = sb2.intervals.find(x => x.fn && x.fn.name === 'commandTick');
      assert.ok(tickEntry, 'интервал commandTick есть и без игровых объектов');
      tickEntry.fn();
      assert.ok(sb2.state.getCommandsCalls >= 1, 'без игры мост опрашивается (guard не блокирует)');
      const p = sb2.posts.find(x => x.body && x.body.id === 'wait-1');
      assert.ok(p, 'команда исполнена и результат отправлен');
      assert.strictEqual(p.body.ok, true);
      assert.strictEqual(p.body.result, 1, 'код без игровых объектов выполнен');
      assert.strictEqual(sb2.pending.length, 0, 'очередь забрана');
      // Код, трогающий отсутствующий объект → ok:false + текст ошибки.
      sb2.pending.push({ id: 'wait-2', code: '$gameVariables.setValue(1, 1); return 1' });
      tickEntry.fn();
      const p2 = sb2.posts.find(x => x.body && x.body.id === 'wait-2');
      assert.ok(p2, 'команда с ошибкой отправлена');
      assert.strictEqual(p2.body.ok, false, 'ошибка выполнения: ok=false');
      assert.ok(String(p2.body.error || '').length > 0, 'текст ошибки не пуст');
    }

    console.log('mv-eval.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});
