'use strict';
// ============================================================
// 0.86 — единый статус действий читов (/api/cheat/act):
//   ok | unsupported | invalid_input | game_not_connected | timeout |
//   execution_error.
//   1) юнит: cheatrgss.actStatus/UNSUPPORTED, cheatmv.actStatus;
//   2) RGSS: неподдерживаемое действие НЕ ставится в очередь хука,
//      отвечает status:'unsupported' с причиной;
//   3) invalid_input (id<=0, отрицательное золото/количество, нет x/y);
//   4) game_not_connected — сразу, без 5-секундного ожидания;
//   5) timeout — хук забрал команду и не ответил;
//   6) execution_error — хук вернул 'error: ...';
//   7) история хранит status;
//   8) UI: строковые переменные правятся текстом, ±1/±10, RGSS-секции
//      AutoSave/SaveRaw скрыты, кнопки Load Lock Status / Apply to game
//      отключены (статические проверки app.js/i18n.js).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const cheatrgss = require('../server/cheatrgss');
const cheatmv = require('../server/cheatmv');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-act086-'));

function req(port, method, p, body) {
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

(async () => {
  // ---------- 1. Юнит: статусы действий ----------
  assert.strictEqual(cheatrgss.actStatus('var.set').status, 'ok', 'RGSS var.set поддерживается');
  assert.strictEqual(cheatrgss.actStatus('lock.apply').status, 'unsupported', 'RGSS lock.apply — unsupported');
  assert.ok(/Data Lock/.test(cheatrgss.UNSUPPORTED['lock.apply']), 'причина lock.apply описана');
  for (const k of ['autosave', 'saveNow', 'saveRaw', 'loadRaw', 'lock.apply', 'lock.release', 'doc.apply', 'alwaysSpeedUp', 'dataedit.write', 'mapEx', 'scanLocks']) {
    assert.ok(cheatrgss.UNSUPPORTED[k], 'RGSS: нет записи о неподдерживаемом действии ' + k);
    assert.strictEqual(cheatrgss.actStatus(k).status, 'unsupported', 'RGSS ' + k + ' -> unsupported');
  }
  assert.strictEqual(cheatrgss.actStatus('нет-такого').status, 'unsupported', 'неизвестное RGSS-действие -> unsupported');
  assert.strictEqual(cheatmv.actStatus('var.set').status, 'ok', 'MV var.set поддерживается');
  assert.strictEqual(cheatmv.actStatus('нет-такого').status, 'unsupported', 'неизвестное MV-действие -> unsupported');

  // ---------- 2..7. HTTP с фейковыми хуками ----------
  const rgssDir = path.join(tmp, 'GameRGSS');
  fs.mkdirSync(path.join(rgssDir, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(rgssDir, 'Data', 'Scripts.rvdata2'), 'x');
  const rgssExe = path.join(rgssDir, 'Game.exe');
  fs.writeFileSync(rgssExe, '');

  const mvDir = path.join(tmp, 'GameMV');
  fs.mkdirSync(path.join(mvDir, 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(mvDir, 'www', 'js', 'rpg_objects.js'), '// m');
  fs.writeFileSync(path.join(mvDir, 'www', 'index.html'), '<html></html>');
  const mvExe = path.join(mvDir, 'Game.exe');
  fs.writeFileSync(mvExe, 'x');

  const notLiveExe = path.join(mvDir, 'Other.exe');
  fs.writeFileSync(notLiveExe, 'x');

  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));

  // RGSS-хук: отвечает на команды, кроме switch.set (для timeout-проверки).
  const got = { rgss: [], mv: [] };
  let rgssMode = 'ok';    // ok | silent
  let mvMode = 'error';   // error | ok
  let stop = false;
  const rgssLoop = (async () => {
    while (!stop) {
      try {
        const r = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(rgssExe));
        for (const c of ((r.json && r.json.commands) || [])) {
          got.rgss.push(c.code);
          if (rgssMode === 'silent') continue;   // хук «умер» на этой команде
          const res = rgssMode === 'error' ? 'error: RuntimeError: boom' : 'switch[1] = true';
          await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: res });
        }
      } catch (e) { /* noop */ }
      await sleep(15);
    }
  })();
  const mvLoop = (async () => {
    while (!stop) {
      try {
        const r = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(mvExe));
        for (const c of ((r.json && r.json.commands) || [])) {
          got.mv.push(c.code);
          await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: 'ok' });
        }
      } catch (e) { /* noop */ }
      await sleep(15);
    }
  })();
  // Даём хукам опросить очередь: обе игры становятся «живыми».
  await sleep(120);

  try {
    // --- 2. RGSS: неподдерживаемое действие не уходит в очередь хука.
    got.rgss.length = 0;
    let r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: rgssExe, act: 'lock.apply', kind: 'switches', values: {} });
    assert.strictEqual(r.json.ok, false, 'lock.apply -> ok:false');
    assert.strictEqual(r.json.status, 'unsupported', 'lock.apply -> status unsupported');
    assert.ok(/Data Lock/.test(r.json.error || ''), 'причина в error: ' + r.json.error);
    await sleep(80);
    assert.strictEqual(got.rgss.length, 0, 'фиктивная команда в очередь хука НЕ поставлена');

    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: rgssExe, act: 'autosave', enable: true, min: 5 });
    assert.strictEqual(r.json.status, 'unsupported', 'autosave -> unsupported');
    assert.ok(/автосохранение/.test(r.json.error || ''), 'причина autosave: ' + r.json.error);

    // --- 3. invalid_input: id<=0, отрицательное золото/количество, нет координат.
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: 'var.set', id: 0, v: 5 });
    assert.strictEqual(r.json.status, 'invalid_input', 'var.set id=0 -> invalid_input');
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: 'gold.set', v: -5 });
    assert.strictEqual(r.json.status, 'invalid_input', 'gold.set -5 -> invalid_input');
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: 'item.set', kind: 'item', id: 1, n: -1 });
    assert.strictEqual(r.json.status, 'invalid_input', 'item.set -1 -> invalid_input');
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: 'map.tp', x: 'abc', y: 2 });
    assert.strictEqual(r.json.status, 'invalid_input', 'map.tp без координат -> invalid_input');
    // 0.86 живой прогон: map.tp {x:null,y:null} проходил (Number(null)===0).
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: 'map.tp', x: null, y: null });
    assert.strictEqual(r.json.status, 'invalid_input', 'map.tp x:null,y:null -> invalid_input');
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: 'map.tp', x: '', y: 2 });
    assert.strictEqual(r.json.status, 'invalid_input', 'map.tp x:"" -> invalid_input');
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: 'gold.set', v: true });
    assert.strictEqual(r.json.status, 'invalid_input', 'gold.set true -> invalid_input');
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: '' });
    assert.strictEqual(r.code, 400, 'пустой act -> 400');
    assert.strictEqual(r.json.status, 'invalid_input');
    await sleep(60);
    assert.strictEqual(got.mv.length, 0, 'невалидные команды в очередь не поставлены');

    // --- 4. game_not_connected: игра, чей хук не опрашивает очередь.
    const t0 = Date.now();
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: notLiveExe, act: 'var.set', id: 1, v: 5 });
    const dt = Date.now() - t0;
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.status, 'game_not_connected', 'game_not_connected: ' + JSON.stringify(r.json));
    assert.ok(dt < 1500, 'game_not_connected отвечает сразу (было ' + dt + ' мс, не 5 с таймаута)');

    // --- 6. execution_error: RGSS-хук вернул строку 'error: ...' в ok-ответе.
    rgssMode = 'error';
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: rgssExe, act: 'gold.set', v: 100 });
    assert.strictEqual(r.json.ok, false, 'error из хука -> ok:false: ' + JSON.stringify(r.json));
    assert.strictEqual(r.json.status, 'execution_error', 'status execution_error');
    assert.ok(/error:/.test(r.json.error || ''), 'текст ошибки сохранён');
    rgssMode = 'ok';
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: mvExe, act: 'var.set', id: 1, v: 9 });
    assert.strictEqual(r.json.ok, true, 'успешное действие');
    assert.strictEqual(r.json.status, 'ok');
    assert.strictEqual(r.json.result, 'ok', 'результат хука доставлен');

    // --- 5. timeout: хук забрал команду и молчит (RGSS-хук в режиме silent).
    rgssMode = 'silent';
    const t1 = Date.now();
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: rgssExe, act: 'var.set', id: 7, v: 77 });
    const dt1 = Date.now() - t1;
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.status, 'timeout', 'timeout: ' + JSON.stringify(r.json));
    assert.ok(dt1 >= 4500 && dt1 < 12000, 'таймаут ожидания ~5 с (было ' + dt1 + ' мс)');
    assert.ok(got.rgss.some(c => /_v/.test(c) || /vars/.test(c) || /\$game_variables/.test(c)), 'команда действительно ушла в очередь хука');
    rgssMode = 'ok';

    // --- 7. История хранит status (unsupported / execution_error / invalid_input / ok).
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(rgssExe));
    const st = (r.json.entries || []).map(e => e.status);
    assert.ok(st.includes('unsupported'), 'история RGSS: status unsupported есть');
    assert.ok(st.includes('execution_error'), 'история RGSS: status execution_error есть');
    assert.ok((r.json.entries || []).every(e => e.status), 'у каждой записи есть status');
    const unsup = (r.json.entries || []).find(e => e.status === 'unsupported');
    assert.strictEqual(unsup.ok, false, 'неподдерживаемое действие не записано как успешное');
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(mvExe));
    const mvSt = (r.json.entries || []).map(e => e.status);
    assert.ok(mvSt.includes('invalid_input'), 'история MV: status invalid_input есть');
    assert.ok(mvSt.includes('ok'), 'история MV: status ok есть');
  } finally {
    stop = true;
    try { await rgssLoop; } catch (e) { /* noop */ }
    try { await mvLoop; } catch (e) { /* noop */ }
    await new Promise(res => app.server.close(res));
  }

  // ---------- 8. UI: статические проверки ----------
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const i18nJs = fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
  assert.ok(/data-cc="var-gain"/.test(appJs), 'UI: кнопки ±1/±10 у переменных');
  assert.ok(/data-str="' \+ \(isStr \? '1' : '0'\)/.test(appJs) || /data-str=/.test(appJs), 'UI: признак строковой переменной');
  assert.ok(/typeof v\.v === 'string'/.test(appJs), 'UI: строковая переменная определяется по типу значения');
  assert.ok(/case 'var-gain'/.test(appJs), 'UI: обработчик шага переменной');
  assert.ok(/if \(inp && inp\.dataset\.str === '1'\)/.test(appJs), 'UI: строковая переменная отправляется строкой');
  assert.ok(/ccUnsupAttr\('lock\.apply'\)/.test(appJs), 'UI: Load Lock Status отключается в RGSS');
  assert.ok(/ccUnsupAttr\('doc\.apply'\)/.test(appJs), 'UI: Apply to game отключается в RGSS');
  assert.ok(/if \(ccKind\(\) !== 'rgss'\) \{\s*\n\s*b = '<div class="inline-form">' \+\s*\n\s*'<label class="inline"><input type="checkbox" data-cc="autosave-en"/.test(appJs),
    'UI: секция AutoSave скрыта для RGSS');
  assert.ok(/Не поддерживается RGSS-хуком/.test(i18nJs), 'i18n: подсказка о неподдерживаемом RGSS-действии переведена');

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
  console.log('cheat-act-086.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
