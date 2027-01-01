'use strict';
// Тесты live-редактора переменных Ren'Py:
//   - валидация имён/значений (unit);
//   - REST-очередь команд + снимок через createApp (HTTP);
//   - симуляция хука: забор команд -> «исполнение» -> результат -> снимок;
//   - статическая проверка Ren'Py-хука (Py2.7-совместимость, эндпоинты)
//     и UI-карточки «Переменные Ren'Py».
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');
const rvLib = require('../server/renpyvars');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-renpyvars-'));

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

// --- 1. unit: валидация имён и значений ---
assert.strictEqual(rvLib.validateName('money'), '', 'money — валидное имя');
assert.strictEqual(rvLib.validateName('_hp2'), '', '_hp2 — валидное имя');
assert.ok(rvLib.validateName('') !== '', 'пустое имя отсекается');
assert.ok(rvLib.validateName('__pycache__') !== '', 'dunder отсекается');
assert.ok(rvLib.validateName('__doc__') !== '', '__doc__ отсекается');
assert.ok(rvLib.validateName('1abc') !== '', 'имя с цифры отсекается');
assert.ok(rvLib.validateName('a-b') !== '', 'дефис отсекается');
assert.ok(rvLib.validateName('a b') !== '', 'пробел отсекается');
assert.ok(rvLib.validateName('a'.repeat(65)) !== '', 'слишком длинное имя отсекается');
assert.strictEqual(rvLib.sanitizeValue(42), '42');
assert.strictEqual(rvLib.sanitizeValue(true), 'true');
assert.strictEqual(rvLib.sanitizeValue('abc'), 'abc');
assert.strictEqual(rvLib.sanitizeValue("<module 'sys'>"), null, 'модуль в снимок не идёт');
assert.strictEqual(rvLib.sanitizeValue('<function f at 0x1>'), null, 'функция в снимок не идёт');
assert.strictEqual(rvLib.sanitizeValue("<class 'X'>"), null, 'класс в снимок не идёт');
assert.strictEqual(rvLib.sanitizeValue({ a: 1 }), null, 'объект в снимок не идёт');
assert.ok(rvLib.sanitizeValue('x'.repeat(500)).length <= rvLib.MAX_VALUE_LEN, 'длинная строка режется');

// unit: класс RenpyVars — set/delta/get и валидация
{
  const rv = new rvLib.RenpyVars();
  const exe = 'C:\\g\\Game.exe';
  assert.strictEqual(rv.set('', 'money', { value: '1' }).ok, false, 'без gameExe — ошибка');
  assert.strictEqual(rv.set(exe, '__x', { value: '1' }).ok, false, 'dunder set — ошибка');
  assert.strictEqual(rv.set(exe, 'money', {}).ok, false, 'без value/delta — ошибка');
  assert.strictEqual(rv.set(exe, 'money', { value: { x: 1 } }).ok, false, 'объект value — ошибка');
  const c1 = rv.set(exe, 'money', { value: '9999' });
  assert.strictEqual(c1.ok, true);
  assert.strictEqual(c1.command.op, 'set');
  const c2 = rv.set(exe, 'hp', { delta: -1 });
  assert.strictEqual(c2.command.op, 'dec');
  assert.strictEqual(c2.command.delta, 1);
  const c3 = rv.set(exe, 'hp', { delta: 3 });
  assert.strictEqual(c3.command.op, 'inc');
  assert.strictEqual(c3.command.delta, 3);
  const c4 = rv.get(exe, 'money');
  assert.strictEqual(c4.command.op, 'get');
  assert.strictEqual(rv.get(exe, 'bad-name').ok, false, 'get с плохим именем — ошибка');
  // очередь: первый take отдаёт всё, повторный (без результата) — пусто
  const t1 = rv.takeCommands(exe);
  assert.strictEqual(t1.length, 4, 'в очереди 4 команды');
  assert.strictEqual(rv.takeCommands(exe).length, 0, 'повторный take без результата — пусто');
  // повторная доставка через REDELIVER_MS
  const g = rv.games.get(exe);
  g.queue[0].deliveredAt = Date.now() - 11000;
  const t2 = rv.takeCommands(exe);
  assert.strictEqual(t2.length, 1, 'зависшая команда доставляется повторно');
  assert.strictEqual(t2[0].id, c1.command.id);
  // результат: снимает команду, обновляет снимок
  const r = rv.result({ id: c1.command.id, ok: true, value: "'9999'" });
  assert.strictEqual(r.found, true);
  assert.strictEqual(r.snapshotUpdated, true);
  assert.strictEqual(rv.snapshotFor(exe).vars.money, "'9999'", 'результат set сразу виден в снимке');
  assert.strictEqual(rv.result({ id: 'nope', ok: true }).found, false, 'неизвестный id — 404-ветка');
  // снимок: фильтр dunder/невалидных/модулей и лимит 200
  const big = {};
  for (let i = 0; i < 260; i++) big['v' + String(i).padStart(3, '0')] = String(i);
  big.__secret = '1';
  big['bad-name'] = '2';
  big.mod = "<module 'sys'>";
  big.fn = '<function f at 0x1>';
  const snapRes = rv.snapshot(exe, big);
  assert.strictEqual(snapRes.ok, true);
  assert.ok(snapRes.count <= rvLib.MAX_VARS, 'лимит 200 переменных');
  assert.strictEqual(snapRes.count, 200, 'ровно 200 после лимита');
  const snap = rv.snapshotFor(exe);
  assert.ok(!('__secret' in snap.vars), 'dunder не попал в снимок');
  assert.ok(!('bad-name' in snap.vars), 'невалидное имя не попало в снимок');
  assert.ok(!('mod' in snap.vars) && !('fn' in snap.vars), 'модули/функции не попали в снимок');
  assert.strictEqual(snap.count, 200);
  assert.strictEqual(snap.online, true, 'свежий снимок — online');
}

// --- 2. HTTP: очередь + симуляция хука ---
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  cheatsDir: path.join(tmp, 'cheats'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
});

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  const exe = 'C:/Games/DemoGame-0.2.1-pc/DemoGame.exe';
  const q = '?gameExe=' + encodeURIComponent(exe);
  try {
    // пустой снимок до прихода хука
    const v0 = await req(port, 'GET', '/api/renpy/vars' + q);
    assert.strictEqual(v0.code, 200);
    assert.strictEqual(v0.json.count, 0);
    assert.strictEqual(v0.json.updatedAt, null);
    assert.strictEqual(v0.json.online, false);
    assert.strictEqual((await req(port, 'GET', '/api/renpy/vars')).code, 400, 'без gameExe — 400');

    // валидация на HTTP-уровне
    const badExe = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  name: 'money', value: '1' });
    assert.strictEqual(badExe.code, 400);
    const badName = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  gameExe: exe, name: '__x', value: '1' });
    assert.strictEqual(badName.code, 400);
    const badName2 = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  gameExe: exe, name: '1abc', value: '1' });
    assert.strictEqual(badName2.code, 400);
    const badGet = await req(port, 'POST', '/api/renpy/vars/get', { gameExe: exe, name: 'a-b' });
    assert.strictEqual(badGet.code, 400);

    // ставим команды в очередь: set, inc, dec, get
    const s1 = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  gameExe: exe, name: 'money', value: '9999' });
    assert.strictEqual(s1.code, 200);
    assert.strictEqual(s1.json.ok, true);
    assert.ok(s1.json.id, 'id команды выдан');
    const s2 = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  gameExe: exe, name: 'hp', delta: -1 });
    assert.strictEqual(s2.json.command.op, 'dec');
    const s3 = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  gameExe: exe, name: 'hp', delta: 2 });
    assert.strictEqual(s3.json.command.op, 'inc');
    const g1 = await req(port, 'POST', '/api/renpy/vars/get', { gameExe: exe, name: 'money' });
    assert.strictEqual(g1.json.command.op, 'get');

    // --- симуляция хука (mock Ren'Py store) ---
    const store = { money: 10, hp: 50 };
    const pyRepr = v => typeof v === 'string' ? "'" + v + "'" : String(v);
    const cmds = (await req(port, 'GET', '/api/renpy/commands' + q)).json.commands;
    assert.strictEqual(cmds.length, 4, 'хук забрал 4 команды');
    for (const c of cmds) {
      let res = { id: c.id, ok: false, value: '', error: '' };
      try {
        if (c.op === 'get') {
          if (!(c.name in store)) throw new Error('NameError: ' + c.name);
          res.ok = true; res.value = pyRepr(store[c.name]);
        } else if (c.op === 'set') {
          // eval строки-выражения как в хуке: число/строка/булево
          store[c.name] = Function('return (' + String(c.value) + ')')();
          res.ok = true; res.value = pyRepr(store[c.name]);
        } else if (c.op === 'inc' || c.op === 'dec') {
          if (!(c.name in store)) throw new Error('NameError: ' + c.name);
          store[c.name] = c.op === 'inc' ? store[c.name] + c.delta : store[c.name] - c.delta;
          res.ok = true; res.value = pyRepr(store[c.name]);
        }
      } catch (e) { res.error = e.message; }
      const rr = await req(port, 'POST', '/api/renpy/commands/result', res);
      assert.strictEqual(rr.code, 200);
      assert.strictEqual(rr.json.ok, true);
    }
    assert.strictEqual(store.money, 9999, 'симуляция set сработала');
    assert.strictEqual(store.hp, 51, 'симуляция dec(-1) + inc(+2) сработала');
    // очередь опустела
    const after = (await req(port, 'GET', '/api/renpy/commands' + q)).json.commands;
    assert.strictEqual(after.length, 0, 'очередь пуста после результатов');
    // повторный результат по тому же id — 404 (команда уже закрыта)
    const dup = await req(port, 'POST', '/api/renpy/commands/result', { id: s1.json.id, ok: true, value: '1' });
    assert.strictEqual(dup.code, 404);

    // снимок обновлён результатами set/inc/dec (без ожидания хука)
    const v1 = await req(port, 'GET', '/api/renpy/vars' + q);
    assert.strictEqual(v1.code, 200);
    assert.strictEqual(v1.json.vars.money, '9999', 'money обновлён результатом set');
    assert.strictEqual(v1.json.vars.hp, '51', 'hp обновлён результатами delta');
    assert.ok(v1.json.results && v1.json.results[s1.json.id], 'результат доступен по id');
    assert.strictEqual(v1.json.results[s1.json.id].ok, true);
    assert.strictEqual(v1.json.lastResult.name, 'money');
    assert.ok(v1.json.pending === 0, 'очередь пуста');

    // ошибка выполнения (set несуществующей переменной для inc) -> ok:false
    const s4 = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  gameExe: exe, name: 'ghost', delta: 1 });
    const cErr = (await req(port, 'GET', '/api/renpy/commands' + q)).json.commands[0];
    assert.strictEqual(cErr.id, s4.json.id);
    const rErr = await req(port, 'POST', '/api/renpy/commands/result', { id: cErr.id, ok: false, error: 'NameError: ghost' });
    assert.strictEqual(rErr.json.snapshotUpdated, false, 'ошибка не меняет снимок');
    const v2 = await req(port, 'GET', '/api/renpy/vars' + q);
    assert.strictEqual(v2.json.results[cErr.id].error, 'NameError: ghost');

    // POST снимка хуком: только простые типы/валидные имена, лимит 200
    const snapPayload = { money: '9999', hp: '51', flag: 'True', title: "'Игрок'" };
    for (let i = 0; i < 220; i++) snapPayload['z' + String(i).padStart(3, '0')] = String(i);
    snapPayload.__private = '1';
    snapPayload['bad-name'] = '2';
    snapPayload.mod = "<module 'os'>";
    snapPayload.fn = '<function f at 0x1>';
    snapPayload.big = "'" + 'x'.repeat(400) + "'";
    const sp = await req(port, 'POST', '/api/renpy/vars/snapshot', { gameExe: exe, vars: snapPayload });
    assert.strictEqual(sp.code, 200);
    assert.strictEqual(sp.json.count, 200, 'сервер режет снимок до 200');
    const v3 = await req(port, 'GET', '/api/renpy/vars' + q);
    assert.strictEqual(v3.json.count, 200);
    assert.strictEqual(v3.json.vars.flag, 'True');
    assert.ok(!('__private' in v3.json.vars), 'dunder выкинут');
    assert.ok(!('bad-name' in v3.json.vars), 'невалидное имя выкинуто');
    assert.ok(!('mod' in v3.json.vars) && !('fn' in v3.json.vars), 'модуль/функция выкинуты');
    assert.strictEqual(v3.json.online, true, 'снимок свежий — хук онлайн');
    assert.ok(typeof v3.json.updatedAt === 'number' && typeof v3.json.ageMs === 'number');

    // --- 3. статика: хук Py2.7-совместим + эндпоинты ---
    const hook = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'renpy', 'ot_hook.rpy'), 'utf8');
    for (const needle of [
      '/api/renpy/commands', '/api/renpy/commands/result',
      '/api/renpy/vars/snapshot', 'ot_vars_thread', 'ot_vars_exec',
      'ot_vars_valid_name', 'ot_vars_collect'
    ]) assert.ok(hook.includes(needle), 'хук содержит ' + needle);
    assert.ok(hook.includes('_B.dict') && hook.includes('_B.list'), 'хук использует _B.dict/_B.list (shadowing store)');
    assert.ok(hook.includes('except ImportError') && hook.includes('from urllib2 import Request'), 'Py2.7 urllib2-фолбэк на месте');
    assert.ok(hook.includes('io.open'), 'Py2.7 io.open на месте');
    assert.ok(hook.includes('_t.daemon = True') && hook.includes('_tv.daemon = True'), 'daemon-потоки через сеттер (Py<3.10)');
    assert.ok(!/\bf"/.test(hook), 'без f-строк (Py2.7)');
    // eval set-значения + установка в renpy.store
    assert.ok(hook.includes('eval(raw, ns)') && hook.includes('renpy.store'), 'eval значения и store');
    // поток запускается всегда (не только при OT_CHEAT_FILE)
    assert.ok(/_tv = threading\.Thread\(target=ot_vars_thread\)/.test(hook), 'поток переменных стартует');

    // --- 4. статика: UI-карточка ---
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(html.includes('Переменные Ren\'Py'), 'карточка «Переменные Ren\'Py» в UI');
    assert.ok(html.includes('id="rvTable"') && html.includes('id="rvSearch"') && html.includes('id="rvSetValue"'), 'элементы карточки');
    const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(js.includes('/api/renpy/vars/set') && js.includes('/api/renpy/vars?gameExe='), 'UI ходит в renpy/vars API');
    assert.ok(js.includes('data-rv-op="inc"') && js.includes('data-rv-op="dec"') && js.includes('data-rv-op="set"'), 'кнопки +1/-1/Задать');
    assert.ok(js.includes('function rvRender') && js.includes('function rvLog'), 'рендер таблицы и лог');

    console.log('renpy-vars.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});
