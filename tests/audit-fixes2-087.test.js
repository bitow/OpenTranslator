'use strict';
// ============================================================
// 0.87 — регрессии по итогам повторного аудита (второй заход):
//   A) hookAuth/hookAuthFor пускают same-origin UI (свой Origin) после
//      верификации хука; чужой Origin / без Origin — по-прежнему 403;
//   B) /api/renpy/commands/result без gameExe ({id, ok, value, error}):
//      игра находится по id выданной команды (renpyVars.exeForId);
//   C) switch.set / map.eventSelfSwitch / map.eventErase: строка 'false'/'0'
//      — это false (OT_B, а не !!A.v);
//   D) parseCommands: 313/318/311 читают реальный формат MV/MZ
//      ([mode, actorId, op, stateId|skillId], iterateActorEx);
//   E) пресеты с декларативными actions применяются (actCode движка);
//   F) i18n: 'Загрузка…' → Loading…, 'нет' → no (карточки инспектора).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createApp } = require('../server/index');
const cheatMv = require('../server/cheatmv');
const conditions = require('../server/gameinspector/conditions');

const ROOT = path.join(__dirname, '..');

function _origReq(port, method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const h = Object.assign({}, headers || {});
    if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, headers: res.headers, json: JSON.parse(acc), raw: acc }); }
        catch (e) { resolve({ code: res.statusCode, headers: res.headers, text: acc }); }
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

function makeApp(tmp) {
  return createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    varlocDir: path.join(tmp, 'varloc'),
    mapperFile: path.join(tmp, 'mappings.json'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
}
function tokenFor(tmp, exe) {
  const secret = fs.readFileSync(path.join(tmp, 'hook-secret'), 'utf8').trim();
  return crypto.createHash('sha256').update(secret + '\n' + exe.trim().toLowerCase().replace(/\//g, '\\'), 'utf8').digest('hex').slice(0, 32);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-audit2-'));

  // --- C. OT_B для булевых act'ов ------------------------------------------
  {
    const sw = cheatMv.actCode('switch.set', { id: 5, v: 'false' });
    assert.ok(/OT_B\(A\.v\)/.test(sw), 'switch.set: значение через OT_B (строка false не включит)');
    const er = cheatMv.actCode('map.eventErase', { id: 1, erased: 'false' });
    assert.ok(/OT_B\(A\.erased\)/.test(er), 'map.eventErase: erased через OT_B');
    const ss = cheatMv.actCode('map.eventSelfSwitch', { id: 1, ch: 'A', v: '0' });
    assert.ok(/OT_B\(A\.v\)/.test(ss), 'map.eventSelfSwitch: v через OT_B');
  }

  // --- D. parseCommands: реальный формат MV/MZ -----------------------------
  {
    const st = conditions.parseCommands([{ code: 313, parameters: [0, 2, 0, 7] }]);
    const stRef = st.filter(x => x.type === 'state' && x.idRef === 7 && x.via === 313)[0];
    assert.ok(stRef, '313: состояние #7 из p[3] (mode, actorId, op, stateId)');
    assert.strictEqual(stRef.actorId, 2, '313: actorId из p[1]');
    assert.ok(st.some(x => x.type === 'actor' && x.idRef === 2), '313: актёр #2 из p[1]');

    const sk = conditions.parseCommands([{ code: 318, parameters: [0, 1, 0, 9] }]);
    const skRef = sk.filter(x => x.type === 'skill' && x.idRef === 9 && x.via === 318)[0];
    assert.ok(skRef, '318: навык #9 из p[3]');
    assert.strictEqual(skRef.actorId, 1, '318: actorId из p[1]');
    assert.ok(sk.some(x => x.type === 'actor' && x.idRef === 1), '318: актёр #1');

    const hp = conditions.parseCommands([{ code: 311, parameters: [0, 3, 0, 0, 10, false] }]);
    assert.ok(hp.some(x => x.type === 'actor' && x.idRef === 3), '311: актёр #3 из p[1] (iterateActorEx)');

    const eq = conditions.parseCommands([{ code: 319, parameters: [4, 1, 12] }]);
    assert.ok(eq.some(x => x.type === 'actor' && x.idRef === 4), '319: актёр #4 из p[0]');
    assert.ok(eq.some(x => x.type === 'weapon' && x.idRef === 12), '319: оружие #12 (etype=1)');

    const cond4 = conditions.parseCommands([{ code: 111, parameters: [4, 2, 3, 15] }]);
    assert.ok(cond4.some(x => x.type === 'actor' && x.idRef === 2), '111/4: актёр #2');
    assert.ok(cond4.some(x => x.type === 'skill' && x.idRef === 15), '111/4/3: навык #15 (подусловие)');
  }

  let app = makeApp(tmp);
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  const ownOrigin = 'http://127.0.0.1:' + port;

  // Игры-фикстуры: MV (www/js/rpg_objects.js) и Ren'Py (game/x.rpy).
  const exeMv = path.join(tmp, 'mvgame', 'Game.exe');
  fs.mkdirSync(path.join(tmp, 'mvgame', 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'mvgame', 'www', 'js', 'rpg_objects.js'), '// stub', 'utf8');
  fs.writeFileSync(path.join(tmp, 'mvgame', 'www', 'index.html'), '<html><body></body></html>', 'utf8');
  fs.writeFileSync(exeMv, 'MZ', 'utf8');
  const exeRp = path.join(tmp, 'rpgame', 'Game.exe');
  fs.mkdirSync(path.join(tmp, 'rpgame', 'game'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'rpgame', 'game', 'script.rpy'), '# stub', 'utf8');
  fs.writeFileSync(exeRp, 'MZ', 'utf8');

  try {
    const TOK = tokenFor(tmp, exeMv);
    const TOK_R = tokenFor(tmp, exeRp);
    const encMv = encodeURIComponent(exeMv);
    const encRp = encodeURIComponent(exeRp);

    // --- A. same-origin UI после верификации хука --------------------------
    let r = await req(port, 'GET', '/api/game/commands?gameExe=' + encMv, null, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 200, 'хук верифицирован токеном: GET commands 200');
    r = await req(port, 'POST', '/api/game/translate', { text: 'hi', gameExe: exeMv }, { Origin: ownOrigin });
    assert.notStrictEqual(r.code, 403, 'A: POST /api/game/translate из UI (свой Origin) не 403: ' + r.code);
    r = await req(port, 'GET', '/api/mapper?gameExe=' + encMv, null, { Origin: ownOrigin });
    assert.strictEqual(r.code, 200, 'A: GET /api/mapper?gameExe= из UI (свой Origin) → 200');
    r = await req(port, 'POST', '/api/game/translate', { text: 'hi', gameExe: exeMv });
    assert.strictEqual(r.code, 403, 'A: без Origin (не хук и не UI) → 403 как раньше');
    r = await req(port, 'POST', '/api/game/translate', { text: 'hi', gameExe: exeMv }, { Origin: 'http://evil.example' });
    assert.strictEqual(r.code, 403, 'A: чужой Origin → 403 (guard)');

    // --- B. Ren'Py: результат без gameExe -----------------------------------
    r = await req(port, 'POST', '/api/renpy/vars/snapshot', { gameExe: exeRp, vars: { money: '5' } }, { 'X-OT-Hook': TOK_R });
    assert.strictEqual(r.code, 200, 'B: snapshot Ren\'Py с токеном → 200');
    r = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  gameExe: exeRp, name: 'money', value: 100 }, { Origin: ownOrigin });
    assert.strictEqual(r.code, 200, 'B: vars/set из UI → 200: ' + (r.raw || ''));
    const cmdId = r.json && r.json.id;
    assert.ok(cmdId, 'B: получен id команды');
    r = await req(port, 'GET', '/api/renpy/commands?gameExe=' + encRp, null, { 'X-OT-Hook': TOK_R });
    assert.strictEqual(r.code, 200, 'B: хук забирает команды → 200');
    assert.ok((r.json.commands || []).some(c => c.id === cmdId), 'B: команда в очереди хука');
    // Контракт хука: {id, ok, value, error} — БЕЗ gameExe, но с токеном.
    r = await req(port, 'POST', '/api/renpy/commands/result', { id: cmdId, ok: true, value: 100 }, { 'X-OT-Hook': TOK_R });
    assert.strictEqual(r.code, 200, 'B: результат без gameExe (токен верный) → 200, не 403');
    // Без токена тот же контракт — 403 (игра найдена по id → проверка токена работает).
    r = await req(port, 'POST', '/api/renpy/vars/set', { confirm: true,  gameExe: exeRp, name: 'money', value: 7 }, { Origin: ownOrigin });
    const cmdId2 = r.json && r.json.id;
    r = await req(port, 'POST', '/api/renpy/commands/result', { id: cmdId2, ok: true, value: 7 });
    assert.strictEqual(r.code, 403, 'B: результат без gameExe и без токена → 403');

    // --- E. Пресеты с декларативными actions --------------------------------
    r = await req(port, 'POST', '/api/cheat/presets', {
      name: 'Тест действий', engine: 'mv',
      actions: [{ act: 'switch.set', args: { id: 12, v: true } }, { act: 'var.set', args: { id: 8, v: 15 } }]
    }, { Origin: ownOrigin });
    assert.strictEqual(r.code, 200, 'E: пресет создан: ' + (r.raw || ''));
    const prId = r.json.preset && r.json.preset.id;
    assert.ok(prId, 'E: id пресета');
    r = await req(port, 'POST', '/api/cheat/presets/apply', { confirm: true,  gameExe: exeMv, id: prId }, { Origin: ownOrigin });
    assert.strictEqual(r.code, 200, 'E: apply пресета → 200: ' + (r.raw || ''));
    assert.strictEqual(r.json.ok, true, 'E: apply ok');
    assert.ok(Array.isArray(r.json.commands) && r.json.commands.length === 2, 'E: 2 команды собраны из actions');
    assert.ok(/setValue\(12/.test(r.json.commands[0]) || /switch/i.test(r.json.commands[0]), 'E: первая команда — switch.set #12');
    // Чужой движок для actions — честная ошибка, а не тихий ok.
    r = await req(port, 'POST', '/api/cheat/presets', {
      name: 'Тест renpy-actions', engine: 'renpy', actions: [{ act: 'switch.set', args: { id: 1, v: true } }]
    }, { Origin: ownOrigin });
    const prRp = r.json.preset && r.json.preset.id;
    r = await req(port, 'POST', '/api/cheat/presets/apply', { confirm: true,  gameExe: exeRp, id: prRp }, { Origin: ownOrigin });
    assert.strictEqual(r.code, 400, 'E: actions-пресет для renpy → 400 (не тихий ok)');
  } finally {
    try { app.server.close(); } catch (e) { /* noop */ }
  }

  // --- F. i18n инспектора --------------------------------------------------
  {
    const i18n = fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
    const mEn = /"Загрузка…":"([^"]+)"/.exec(i18n.slice(i18n.indexOf('var EXTRA = ')));
    assert.ok(mEn && mEn[1] === 'Loading…', 'F: «Загрузка…» → Loading… (EXTRA, en)');
    const mNet = /"нет":"([^"]+)"/.exec(i18n.slice(i18n.indexOf('var EXTRA = ')));
    assert.ok(mNet && mNet[1] === 'no', 'F: «нет» → no (булевы карточки инспектора)');
  }

  console.log('audit-fixes2-087.test.js: ok');
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
