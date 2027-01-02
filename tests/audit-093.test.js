'use strict';
// ============================================================
// OpenTranslator 0.93 — регрессионные тесты аудита 0.93:
// SEC-01 (Origin null/чужой порт), SEC-03 (planId обязателен и одноразовый),
// SEC-07 (Developer Mode для Eval Bridge), SEC-10 (saves не отдают data/),
// MC-01..09/13/17 (строгие снимки), TR-06 (инвалидация сбрасывает буфер),
// TR-19 (потолок очереди/дедупликация планировщика), FE-01/FE-03 (CSP/i18n),
// FE-04/FE-05/FE-12 (UI-фиксы).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createApp } = require('../server/index');
const cheathist = require('../server/cheathist');
const { Scheduler } = require('../server/sched');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-audit093-'));

function req(port, method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const h = Object.assign({}, headers || {});
    if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(acc); } catch (e) { /* не JSON */ }
        resolve({ code: res.statusCode, json: json, raw: acc });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  // ---------- 1. Чеат-история: строгие ID/снимки (MC-*) ----------
  {
    const st = cheathist.normalizeStateInput({
      engine: ' RPGMV ',
      variables: [{ id: 1, v: null }, { id: 1.5, v: 2 }, { id: 1e21, v: 3 }, { id: 999999999, v: 4 }, { id: 2, v: 10 }],
      switches: [{ id: 1, v: 'false' }, { id: 2, v: '0' }, { id: 3, v: 'true' }],
      items: [{ id: 1, count: -5 }, { id: 2, count: 7 }, { id: 3, count: null }, { id: 4, count: true }, { id: 1.2, count: 1 }],
      gold: 'oops',
      selfSwitches: { '1': { A: true } }
    });
    assert.strictEqual(st.engine, 'mv', 'MC-13: алиас движка нормализован');
    assert.deepStrictEqual(st.variables, { 1: null, 2: 10 }, 'MC-05/06/07/09: null сохранён, мусорные ID отброшены');
    assert.deepStrictEqual(st.switches, { 1: 0, 2: 0, 3: 1 }, 'MC-08: строки false/0 — выключено');
    assert.deepStrictEqual(st.items, { 2: 7 }, 'MC-06: отрицательное/null/true не превращаются в 0/1');
    assert.strictEqual(st.truncated, 1, 'MC-01: усечение помечено');
    assert.ok(st.omitted && st.omitted.items >= 4, 'omitted содержит счётчики');
    assert.ok(!('selfSwitches' in st), 'MC-02: чужая форма self-switch не даёт пустой объект');
    const plan = cheathist.restorePlan(st);
    assert.ok(!plan.some(x => x.act === 'selfswitch.restore'), 'MC-02: selfswitch.restore не генерируется');
    assert.ok(plan.some(x => x.act === 'var.set' && x.args.id === 1 && x.args.v === null), 'MC-07: null восстановим');
    const info = cheathist.restorePlanInfo(st);
    assert.strictEqual(info.truncated, true, 'MC-01: restorePlanInfo.truncated');
    assert.ok(info.omitted && info.omitted.items, 'MC-01: restorePlanInfo.omitted');

    // Явный пустой список self-switch — это «выключить все», план должен быть.
    const st2 = cheathist.normalizeStateInput({ selfSwitches: [] });
    assert.deepStrictEqual(st2.selfSwitches, {}, 'явный пустой массив → {}');
    const pl2 = cheathist.restorePlan(st2);
    assert.ok(pl2.some(x => x.act === 'selfswitch.restore' && Array.isArray(x.args.keys) && x.args.keys.length === 0), 'явный пустой self-switch → restore keys []');

    // MC-17: отсутствие золота в снимке не считается расхождением с 0.
    const df = cheathist.stateDiff({ variables: {}, switches: {}, gold: null }, { variables: {}, switches: {}, gold: 500 });
    assert.strictEqual(df.gold, null, 'MC-17: gold:null не сравнивается');
    assert.strictEqual(df.total, 0, 'MC-17: total 0');
    const df2 = cheathist.stateDiff({ gold: 10 }, { gold: 20 });
    assert.deepStrictEqual(df2.gold, { a: 10, b: 20 }, 'золото сравнивается, если есть в обоих');
  }

  // ---------- 2. HTTP: Origin/planId/eval/saves/TRS ----------
  let app = null, port = 0;
  const gameDir = path.join(tmp, 'AuditGame');
  fs.mkdirSync(path.join(gameDir, 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'www', 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(gameDir, 'www', 'js', 'rpg_objects.js'), '// marker');
  const exe = path.join(gameDir, 'Game.exe');
  fs.writeFileSync(exe, 'MZ');
  const exeEnc = encodeURIComponent(exe);
  try {
    app = createApp({
      configFile: path.join(tmp, 'config.json'),
      libraryFile: path.join(tmp, 'library.json'),
      trsDir: path.join(tmp, 'trs'),
      glossaryDir: path.join(tmp, 'glossary'),
      cheatsDir: path.join(tmp, 'cheats'),
      varlocDir: path.join(tmp, 'varloc'),
      mapperFile: path.join(tmp, 'mappings.json'),
      publicDir: path.join(ROOT, 'public'),
      fetchImpl: async (url) => ({ ok: true, status: 200, text: async () => 'Привет', json: async () => (/translate_a\/t/.test(String(url)) ? ['Привет'] : [['Привет', 'Hello']]) })
    });
    await new Promise(res => app.server.listen(0, '127.0.0.1', res));
    port = app.server.address().port;
    const own = 'http://127.0.0.1:' + port;

    // SEC-01: Origin null / чужой localhost-порт без токена → 403.
    let r = await req(port, 'POST', '/api/game/translate', { text: 'Hello', gameExe: exe }, { Origin: 'null' });
    assert.strictEqual(r.code, 403, 'SEC-01: Origin null без токена → 403');
    r = await req(port, 'POST', '/api/game/translate', { text: 'Hello', gameExe: exe }, { Origin: 'http://127.0.0.1:1' });
    assert.strictEqual(r.code, 403, 'SEC-01: чужой localhost-порт без токена → 403');
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + exeEnc, null, { Origin: 'null' });
    assert.strictEqual(r.code, 403, 'SEC-01: commands с Origin null без токена → 403');
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + exeEnc, null, { 'Sec-Fetch-Site': 'cross-site' });
    assert.strictEqual(r.code, 403, 'SEC-01: браузерный cross-site без Origin → 403');
    r = await req(port, 'GET', '/api/config', null, { Origin: own });
    assert.strictEqual(r.code, 200, 'свой Origin → 200');
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + exeEnc, null, { Origin: 'https://evil.example' });
    assert.strictEqual(r.code, 403, 'внешний Origin → 403');

    // С валидным токеном хука Origin null разрешён (хуки 0.90+).
    const secret = fs.readFileSync(path.join(tmp, 'hook-secret'), 'utf8').trim();
    const tok = crypto.createHash('sha256').update(secret + '\n' + exe.trim().toLowerCase().replace(/\//g, '\\'), 'utf8').digest('hex').slice(0, 32);
    r = await req(port, 'GET', '/api/game/commands?gameExe=' + exeEnc, null, { Origin: 'null', 'X-OT-Hook': tok });
    assert.strictEqual(r.code, 200, 'SEC-01: Origin null + валидный токен → 200: ' + r.raw.slice(0, 120));
    r = await req(port, 'POST', '/api/game/translate', { text: 'Hello', gameExe: exe }, { Origin: 'null', 'X-OT-Hook': tok });
    assert.strictEqual(r.code, 200, 'SEC-01: translate с токеном → 200: ' + r.raw.slice(0, 120));

    // Игра в библиотеке с движком mv — пресет mv считается совместимым.
    app.library.add({ name: 'Audit093', exe: exe, engine: 'mv' });

    // SEC-03: planId обязателен, одноразовый, привязан к payload.
    r = await req(port, 'POST', '/api/cheat/presets', { name: 'A093', engine: 'mv', commands: ['$gameParty._gold = 1;'] });
    assert.strictEqual(r.code, 200, 'пресет A создан: ' + r.raw.slice(0, 120));
    const pidA = r.json.preset && r.json.preset.id;
    r = await req(port, 'POST', '/api/cheat/presets', { name: 'B093', engine: 'mv', commands: ['$gameParty._gold = 2;'] });
    const pidB = r.json.preset && r.json.preset.id;
    r = await req(port, 'POST', '/api/cheat/presets/apply', { gameExe: exe, id: pidA, confirm: true });
    assert.strictEqual(r.code, 409, 'SEC-03: confirm без planId → 409: ' + r.raw.slice(0, 120));
    assert.strictEqual(r.json && r.json.status, 'plan_required', 'SEC-03: status plan_required');
    r = await req(port, 'POST', '/api/cheat/presets/apply', { gameExe: exe, id: pidA, dryRun: true });
    assert.strictEqual(r.code, 200, 'dryRun пресета: ' + r.raw.slice(0, 120));
    const planId = r.json && r.json.planId;
    assert.ok(/^[0-9a-f]{64}$/.test(String(planId || '')), 'SEC-03: dryRun выдаёт planId');
    r = await req(port, 'POST', '/api/cheat/presets/apply', { gameExe: exe, id: pidB, confirm: true, planId: planId });
    assert.strictEqual(r.code, 409, 'SEC-03: planId от другого payload → 409: ' + r.raw.slice(0, 120));
    assert.strictEqual(r.json && r.json.status, 'stale_plan', 'SEC-03: stale_plan при смене payload');
    r = await req(port, 'POST', '/api/cheat/presets/apply', { gameExe: exe, id: pidA, dryRun: true });
    const planId2 = r.json && r.json.planId;
    r = await req(port, 'POST', '/api/cheat/presets/apply', { gameExe: exe, id: pidA, confirm: true, planId: planId2 });
    assert.strictEqual(r.code, 200, 'SEC-03: подтверждение со своим planId → 200: ' + r.raw.slice(0, 120));
    assert.strictEqual(r.json && r.json.ok, true, 'SEC-03: apply ok');
    r = await req(port, 'POST', '/api/cheat/presets/apply', { gameExe: exe, id: pidA, confirm: true, planId: planId2 });
    assert.strictEqual(r.code, 409, 'SEC-03: повтор planId → 409');
    assert.strictEqual(r.json && r.json.status, 'stale_plan', 'SEC-03: повтор planId → stale_plan');

    // Восстановление снимка: confirm без planId → 409.
    const store = new cheathist.CheatHistoryStore(path.join(tmp, 'cheats'));
    const sn = store.saveSnap(exe, 'snap093', { engine: 'mv', variables: { 1: 5 }, switches: {}, items: {}, weapons: {}, armors: {} }, { source: 'user' });
    assert.ok(sn && sn.id, 'снимок создан');
    r = await req(port, 'POST', '/api/cheat/snapshot/restore', { gameExe: exe, id: sn.id, confirm: true });
    assert.strictEqual(r.code, 409, 'SEC-03: restore без planId → 409');
    assert.strictEqual(r.json && r.json.status, 'plan_required', 'restore status plan_required');

    // SEC-07: Eval Bridge закрыт без Developer Mode.
    r = await req(port, 'POST', '/api/mv/eval', { gameExe: exe, code: '1+1', confirm: true });
    assert.strictEqual(r.code, 403, 'SEC-07: /api/mv/eval без devMode → 403');
    assert.strictEqual(r.json && r.json.status, 'dev_disabled', 'SEC-07: status dev_disabled');
    r = await req(port, 'POST', '/api/config', { devMode: true });
    assert.strictEqual(r.code, 200, 'devMode включается через config');
    r = await req(port, 'POST', '/api/mv/eval', { gameExe: exe, code: '1+1' });
    assert.strictEqual(r.code, 400, 'SEC-07: без confirm → 400');
    assert.strictEqual(r.json && r.json.status, 'confirm_required', 'SEC-07: confirm_required');
    r = await req(port, 'POST', '/api/mv/eval', { gameExe: exe, code: '1+1', confirm: true });
    assert.strictEqual(r.code, 200, 'SEC-07: с devMode+confirm → 200: ' + r.raw.slice(0, 120));
    assert.ok(r.json && r.json.id, 'SEC-07: команда поставлена в очередь');

    // SEC-10: saves не отдают каталог данных/репозитория.
    r = await req(port, 'GET', '/api/saves/list?gameExe=' + encodeURIComponent(path.join(ROOT, 'server')));
    assert.strictEqual(r.code, 403, 'SEC-10: saves/list по каталогу репозитория → 403');

    // TR-06: инвалидация сбрасывает буфер trs в памяти.
    r = await req(port, 'GET', '/api/trs/list?gameExe=' + exeEnc);
    assert.ok(r.json && r.json.entries && r.json.entries.length >= 1, 'TR-06: запись перевода в буфере видна до инвалидации: ' + r.raw.slice(0,200));
    r = await req(port, 'POST', '/api/trs/invalidate', { gameExe: exe, mode: 'all', confirm: true });
    assert.strictEqual(r.code, 200, 'TR-06: инвалидация 200: ' + r.raw.slice(0, 120));
    r = await req(port, 'GET', '/api/trs/list?gameExe=' + exeEnc);
    assert.strictEqual(r.json && r.json.total, 0, 'TR-06: после инвалидации буфер пуст');
    assert.strictEqual(r.json && (r.json.entries || []).length, 0, 'TR-06: entries пусты');
  } finally {
    try { if (app && app.server) app.server.close(); } catch (e) { /* noop */ }
  }

  // ---------- 3. Планировщик: потолок очереди, дедупликация, отмена ----------
  {
    const sc = new Scheduler({ maxQueue: 1 });
    let release = null;
    const p1 = sc.run([{ key: 'g', max: 1 }], () => new Promise(res => { release = res; }), { prio: 0 });
    await new Promise(r => setTimeout(r, 5));
    assert.strictEqual(typeof release, 'function');
    const p2 = sc.run([{ key: 'g', max: 1 }], async () => 2, { dedupeKey: 'same' });
    const p3 = sc.run([{ key: 'g', max: 1 }], async () => 3, { dedupeKey: 'same' });
    assert.strictEqual(p2, p3, 'TR-19: одинаковые ожидающие задачи дедуплицируются');
    let over = null;
    try { await sc.run([{ key: 'g', max: 1 }], async () => 4); } catch (e) { over = e; }
    assert.ok(over, 'TR-19: очередь переполнена → отказ');
    assert.strictEqual(over.status, 429, 'TR-19: отказ 429');
    assert.strictEqual(sc.stats().queued, 1, 'TR-19: в очереди одна задача (дедуп)');
    release(1);
    assert.strictEqual(await p1, 1);
    assert.strictEqual(await p2, 2);
    // Отмена ожидающей задачи убирает её из очереди.
    const sc2 = new Scheduler({ maxQueue: 5 });
    let rel2 = null;
    const q1 = sc2.run([{ key: 'g', max: 1 }], () => new Promise(res => { rel2 = res; }), {});
    await new Promise(r => setTimeout(r, 5));
    const ac = new AbortController();
    const pa = sc2.run([{ key: 'g', max: 1 }], async () => 5, { signal: ac.signal });
    assert.strictEqual(sc2.stats().queued, 1);
    ac.abort();
    let aborted = null;
    try { await pa; } catch (e) { aborted = e; }
    assert.ok(aborted && aborted.name === 'AbortError', 'TR-19: отмена ожидающей задачи');
    assert.strictEqual(sc2.stats().queued, 0, 'TR-19: отменённая задача убрана из очереди');
    rel2(1);
    await q1;
  }

  // ---------- 4. FE: CSP, i18n-skip, UI-фиксы в исходниках ----------
  {
    const idx = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
    assert.ok(/connect-src 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/.test(idx), 'FE-01: CSP разрешает loopback-порты для проверки рестарта');
    assert.ok(/img-src 'self' data: blob: https:\/\/\*\.steamstatic\.com/.test(idx), 'FE-02: CSP разрешает обложки Steam');
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    assert.ok(/id="ccBody" data-i18n-skip/.test(html), 'FE-03: ccBody исключён из i18n');
    assert.ok(/id="mvEvalLog"[^>]*data-i18n-skip/.test(html), 'FE-03: mvEvalLog исключён из i18n');
    assert.ok(/id="mvDevMode"/.test(html), 'SEC-07: переключатель Developer Mode в UI');
    const se = fs.readFileSync(path.join(ROOT, 'public', 'saveeditor.js'), 'utf8');
    assert.ok(/S\.el = el;\s*\n\s*if \(S\.inited\)/.test(se), 'FE-04: init() возвращает контейнер вкладки Инструменты');
    const me = fs.readFileSync(path.join(ROOT, 'public', 'mapeditor.js'), 'utf8');
    assert.ok(/var pi = S\.page/.test(me), 'FE-05: редактор уровней показывает выбранную страницу');
    const ev = fs.readFileSync(path.join(ROOT, 'public', 'events.js'), 'utf8');
    assert.ok(/loadedMapId/.test(ev), 'FE-12: смена карты сбрасывает выбор события');
    const cfg = require('../server/config');
    assert.strictEqual(cfg.DEFAULTS.devMode, false, 'SEC-07: devMode по умолчанию false');
  }

  console.log('audit-093.test.js: ok');
})().catch(e => {
  console.error('audit-093.test.js FAIL:', e && e.stack || e);
  process.exitCode = 1;
});
