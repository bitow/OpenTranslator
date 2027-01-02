'use strict';
// ============================================================
// 0.90 — HTTP-интеграция серверной защиты:
//   confirm_required для опасных операций, planId/stale_plan,
//   строгий токен хука 0.90 + legacy-режим + replay, rate limit 429,
//   диагностика (/api/security/status), JSON-переменные (var-json),
//   новые маршруты инспектора/ФМ/движка (проводка).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const ROOT = path.join(__dirname, '..');
const { createApp } = require('../server/index.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-090-'));
function mkGame(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'www', 'js', 'rpg_objects.js'), '// mv marker');
  fs.writeFileSync(path.join(dir, 'www', 'index.html'), '<html><body></body></html>');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'System.json'), JSON.stringify({ terms: {}, switches: ['', 'S1'], variables: ['', 'V1'] }));
  fs.writeFileSync(path.join(dir, 'data', 'Actors.json'), JSON.stringify([null, { id: 1, name: 'Hero', classId: 1, initialLevel: 1, params: [100, 10, 5, 5, 8, 8, 5, 5] }]));
  fs.writeFileSync(path.join(dir, 'data', 'Classes.json'), JSON.stringify([null, { id: 1, name: 'Warrior', params: [100, 10, 5, 5, 8, 8, 5, 5], learnings: [], traits: [] }]));
  fs.writeFileSync(path.join(dir, 'data', 'Skills.json'), JSON.stringify([null, { id: 1, name: 'Slash', description: 'd', mpCost: 5, tpCost: 0, iconIndex: 0, effects: [], traits: [] }]));
  fs.writeFileSync(path.join(dir, 'data', 'Items.json'), JSON.stringify([null, { id: 1, name: 'Potion', description: 'heal', price: 10, consumable: true, scope: 7, effects: [], traits: [] }]));
  fs.writeFileSync(path.join(dir, 'data', 'Weapons.json'), JSON.stringify([null]));
  fs.writeFileSync(path.join(dir, 'data', 'Armors.json'), JSON.stringify([null]));
  fs.writeFileSync(path.join(dir, 'data', 'States.json'), JSON.stringify([null]));
  fs.writeFileSync(path.join(dir, 'data', 'MapInfos.json'), JSON.stringify([null, { id: 1, name: 'Map1', order: 1, parentId: 0 }]));
  fs.writeFileSync(path.join(dir, 'data', 'Map001.json'), JSON.stringify({ width: 5, height: 5, tilesetId: 1, events: [null] }));
  fs.writeFileSync(path.join(dir, 'data', 'CommonEvents.json'), JSON.stringify([null]));
  const exe = path.join(dir, 'Game.exe');
  fs.writeFileSync(exe, 'MZ');
  return { dir, exe };
}

function mkReq(port) {
  return function req(method, p, body, headers) {
    return new Promise((resolve, reject) => {
      const h = Object.assign({}, headers || {});
      let data = null;
      if (body !== undefined) {
        data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
        if (!h['Content-Type']) h['Content-Type'] = 'application/json';
        h['Content-Length'] = data.length;
      }
      const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null; try { json = JSON.parse(text); } catch (e) { json = null; }
          resolve({ code: res.statusCode, headers: res.headers, json, text });
        });
      });
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });
  };
}

(async () => {
  const g1 = mkGame('FixtureMV');
  const gStrict = mkGame('StrictGame');
  const gLegacy = mkGame('LegacyGame');
  const g2 = mkGame('RateGame');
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
  // 0.93 (SEC-07): для проверки контракта confirm у /api/mv/eval нужен включённый Developer Mode.
  app.config.set('devMode', true, true);
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  const req = mkReq(port);
  const E = encodeURIComponent(g1.exe);

  // Фейковый MV-хук: отвечает снимком на snapshotCode и применяет var.json.
  const fakeSnap = {
    engine: 'mv', gold: 50,
    variables: [{ id: 1, name: 'Obj', v: { a: 1 } }, { id: 2, name: 'Num', v: 5 }],
    switches: [{ id: 1, v: false }], items: [{ id: 1, count: 2 }], weapons: [], armors: []
  };
  let stopHook = false;
  const hookLoop = (async () => {
    while (!stopHook) {
      try {
        const r = await req('GET', '/api/game/commands?gameExe=' + E);
        for (const c of ((r.json && r.json.commands) || [])) {
          let result = 'ok';
          if (/var out = \{/.test(c.code)) {
            result = fakeSnap;
          } else if (c.code.includes('JSON.parse(') && c.code.includes('gv.setValue')) {
            try {
              const m = /JSON\.parse\(("(?:[^"\\]|\\.)*")\)/.exec(c.code);
              const lit = JSON.parse(m[1]);
              const val = JSON.parse(lit);
              const am = /var A = (\{[\s\S]*?\});/.exec(c.code);
              const A = am ? JSON.parse(am[1]) : null;
              const idm = [null, A && A.id ? String(A.id) : '0'];
              const it = fakeSnap.variables.find(x => x.id === Number(idm[1]));
              if (it) it.v = val; else fakeSnap.variables.push({ id: Number(idm[1]), v: val });
              result = { ok: true, id: Number(idm[1]) };
            } catch (e) { result = { ok: false, error: 'bad json code' }; }
          } else if (c.code.includes('gv.setValue(')) {
            const am = /var A = (\{[\s\S]*?\});/.exec(c.code);
            const A = am ? JSON.parse(am[1]) : null;
            if (A && A.id) {
              const it = fakeSnap.variables.find(x => x.id === Number(A.id));
              if (it) it.v = A.v; else fakeSnap.variables.push({ id: Number(A.id), v: A.v });
              result = { ok: true, id: Number(A.id), v: A.v };
            }
          }
          await req('POST', '/api/game/commands/result', { id: c.id, ok: true, result, gameExe: g1.exe });
        }
      } catch (e) { /* сервер закрыт / лимит */ }
      await new Promise(res => setTimeout(res, 25));
    }
  })();

  try {
    // 1. confirm_required для опасных операций (без изменений в игре).
    let r = await req('POST', '/api/library', { exe: g1.exe, name: 'Fixture', force: true });
    assert.ok(r.code === 200 || r.code === 201, 'library add: ' + r.code);
    r = await req('POST', '/api/cheats/apply', { gameExe: g1.exe, commands: ['$gameParty._gold = 1;'] });
    assert.strictEqual(r.code, 400, 'cheats/apply без confirm -> 400');
    assert.strictEqual(r.json.status, 'confirm_required');
    assert.ok(r.json.plan && r.json.plan.count === 1, 'план с количеством команд');

    r = await req('POST', '/api/cheat/presets', { name: 'P', engine: 'mv', commands: ['$gameParty._gold = 7;'] });
    assert.strictEqual(r.code, 200, 'preset create: ' + r.text);
    const presetId = r.json.preset.id;
    r = await req('POST', '/api/cheat/presets/apply', { gameExe: g1.exe, id: presetId });
    assert.strictEqual(r.code, 400, 'presets/apply без confirm -> 400');
    assert.strictEqual(r.json.status, 'confirm_required');
    r = await req('POST', '/api/cheat/presets/apply', { gameExe: g1.exe, id: presetId, dryRun: true });
    assert.strictEqual(r.json.ok, true, 'presets/apply dryRun');
    assert.ok(r.json.planId, 'dryRun отдаёт planId');

    r = await req('POST', '/api/mv/eval', { gameExe: g1.exe, code: '1+1' });
    assert.strictEqual(r.code, 400, 'mv/eval без confirm -> 400');
    assert.strictEqual(r.json.status, 'confirm_required');
    r = await req('POST', '/api/renpy/vars/set', { gameExe: g1.exe, name: 'money', value: 1 });
    assert.strictEqual(r.code, 400, 'renpy/vars/set без confirm -> 400');
    r = await req('POST', '/api/fm/write', { gameExe: g1.exe, file: 'notes.txt', content: 'hello' });
    assert.strictEqual(r.code, 400, 'fm/write без confirm -> 400');
    assert.strictEqual(r.json.status, 'confirm_required');
    r = await req('POST', '/api/fm/write', { gameExe: g1.exe, file: 'notes.txt', content: 'hello', confirm: true });
    assert.strictEqual(r.code, 200, 'fm/write с confirm: ' + r.text);

    // 2. Статус безопасности и диагностика legacy-хука.
    r = await req('GET', '/api/security/status');
    assert.strictEqual(r.json.ok, true, 'security/status ok');
    assert.ok(Array.isArray(r.json.hooks) && Array.isArray(r.json.legacy), 'security/status: hooks/legacy');
    assert.ok(r.json.auth.includes('strict'), 'security/status: режим авторизации');
    // legacy-хук без версии и токена допускается (режим совместимости).
    r = await req('GET', '/api/game/commands?gameExe=' + encodeURIComponent(gLegacy.exe));
    assert.strictEqual(r.code, 200, 'legacy-хук без токена допущен');
    r = await req('GET', '/api/security/status');
    assert.ok(r.json.legacy.some(h => String(h.exe).toLowerCase() === gLegacy.exe.toLowerCase()), 'legacy-хук в диагностике');

    // 3. Строгая авторизация хука 0.90: токен + nonce/ts, replay.
    const TOK = app.hookTokenFor(gStrict.exe);
    const encS = encodeURIComponent(gStrict.exe);
    r = await req('POST', '/api/hook/hello', { exe: gStrict.exe, info: { version: '0.90' } });
    assert.strictEqual(r.code, 403, 'hello 0.90 без токена -> 403');
    r = await req('POST', '/api/hook/hello', { exe: gStrict.exe, info: { version: '0.90' } }, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 403, 'hello 0.90 без nonce -> 403');
    const hdr = () => ({ 'X-OT-Hook': TOK, 'X-OT-Ts': String(Date.now()), 'X-OT-Nonce': 'n' + Math.random().toString(16).slice(2) });
    r = await req('POST', '/api/hook/hello', { exe: gStrict.exe, info: { version: '0.90' } }, hdr());
    assert.strictEqual(r.code, 200, 'hello 0.90 с токеном+nonce -> 200');
    r = await req('GET', '/api/game/commands?gameExe=' + encS, undefined, { 'X-OT-Hook': TOK });
    assert.strictEqual(r.code, 403, 'хук 0.90 без nonce -> 403');
    const h1 = hdr();
    r = await req('GET', '/api/game/commands?gameExe=' + encS, undefined, h1);
    assert.strictEqual(r.code, 200, 'хук 0.90 с токеном+nonce -> 200');
    r = await req('GET', '/api/game/commands?gameExe=' + encS, undefined, h1);
    assert.strictEqual(r.code, 403, 'повтор nonce -> 403 (replay)');
    r = await req('GET', '/api/security/events?limit=50');
    assert.ok(r.json.events.some(e => e.kind === 'replay'), 'событие replay в журнале');

    // 4. Живой фейковый хук: снимок → restore с planId/без, stale_plan, confirm для act.
    await new Promise(res => setTimeout(res, 150));
    r = await req('POST', '/api/cheat/snapshot', { gameExe: g1.exe, name: 'S1' });
    assert.strictEqual(r.json.ok, true, 'snapshot: ' + r.text);
    const snapId = r.json.id;
    fakeSnap.variables.find(v => v.id === 2).v = 77;
    r = await req('POST', '/api/cheat/snapshot/restore', { gameExe: g1.exe, id: snapId, dryRun: true });
    assert.strictEqual(r.json.ok, true, 'restore dryRun: ' + r.text);
    assert.ok(r.json.planId, 'restore dryRun: planId');
    const planA = r.json.planId;
    fakeSnap.variables.find(v => v.id === 2).v = 88;
    r = await req('POST', '/api/cheat/snapshot/restore', { gameExe: g1.exe, id: snapId, confirm: true, planId: planA });
    assert.strictEqual(r.json.ok, true, 'restore по planId: ' + r.text);
    assert.ok(r.json.snapshot && r.json.snapshot.id, 'restore: автоснимок pre-restore');
    r = await req('POST', '/api/cheat/snapshot/restore', { gameExe: g1.exe, id: snapId, confirm: true, planId: planA });
    assert.strictEqual(r.code, 409, 'повтор planId -> 409');
    assert.strictEqual(r.json.status, 'stale_plan');
    r = await req('POST', '/api/cheat/snapshot', { gameExe: g1.exe, name: 'S2' });
    const snap2 = r.json.id;
    r = await req('POST', '/api/cheat/snapshot/restore', { gameExe: g1.exe, id: snap2, dryRun: true });
    const planB = r.json.planId;
    r = await req('POST', '/api/cheat/snapshot/restore', { gameExe: g1.exe, id: snapId, confirm: true, planId: planB });
    assert.strictEqual(r.code, 409, 'planId от другого снимка -> 409 stale_plan');
    r = await req('POST', '/api/cheat/act', { gameExe: g1.exe, act: 'var.set', id: 2, v: 5 });
    assert.strictEqual(r.code, 400, 'cheat/act без confirm -> 400');
    r = await req('POST', '/api/cheat/act', { gameExe: g1.exe, act: 'var.set', id: 2, v: 5, confirm: true });
    assert.strictEqual(r.json.ok, true, 'cheat/act с confirm: ' + r.text);

    // 5. JSON-переменные (var-json): чтение/предпросмотр/применение/откат.
    r = await req('GET', '/api/inspector/var-json?gameExe=' + E + '&id=1');
    assert.strictEqual(r.json.ok, true, 'var-json GET: ' + r.text);
    assert.strictEqual(r.json.valueType, 'object');
    assert.deepStrictEqual(r.json.value, { a: 1 });
    r = await req('POST', '/api/inspector/var-json/preview', { gameExe: g1.exe, id: 1, op: 'set', json: '{"a":2,"b":[1,2]}' });
    assert.strictEqual(r.json.valid, true, 'var-json preview valid: ' + r.text);
    assert.ok(r.json.diff.length >= 1, 'preview diff');
    r = await req('POST', '/api/inspector/var-json/preview', { gameExe: g1.exe, id: 1, op: 'set', json: '{"__proto__":{"x":1}}' });
    assert.strictEqual(r.json.valid, false, 'preview: __proto__ отклонён');
    r = await req('POST', '/api/inspector/var-json/apply', { gameExe: g1.exe, id: 1, op: 'set', json: '{"a":2,"b":[1,2]}' });
    assert.strictEqual(r.code, 400, 'var-json apply без confirm -> 400');
    r = await req('POST', '/api/inspector/var-json/apply', { gameExe: g1.exe, id: 1, op: 'set', json: '{"a":2,"b":[1,2]}', confirm: true });
    assert.strictEqual(r.json.ok, true, 'var-json apply: ' + r.text);
    assert.strictEqual(r.json.readback.equal, true, 'var-json readback equal');
    const undoId = r.json.snapshot && r.json.snapshot.id;
    assert.ok(undoId, 'var-json: снимок до изменения');
    r = await req('POST', '/api/inspector/var-json/rollback', { gameExe: g1.exe, id: 1, snapshotId: undoId, confirm: true });
    assert.strictEqual(r.json.ok, true, 'var-json rollback: ' + r.text);
    assert.deepStrictEqual(r.json.readback.value, { a: 1 }, 'rollback вернул исходное значение');

    // 6. Проводка новых маршрутов инспектора/движка/ФМ.
    r = await req('GET', '/api/inspector/graph');
    assert.strictEqual(r.code, 400, 'graph без gameExe -> 400');
    r = await req('GET', '/api/inspector/graph?gameExe=' + E + '&type=bogus');
    assert.strictEqual(r.code, 400, 'graph с неизвестным type -> 400');
    r = await req('GET', '/api/inspector/why?gameExe=' + E);
    assert.strictEqual(r.code, 400, 'why без mapId -> 400');
    r = await req('GET', '/api/inspector/why-map?gameExe=' + E + '&mapId=1');
    assert.strictEqual(r.code, 200, 'why-map 200: ' + r.text.slice(0, 120));
    assert.strictEqual(r.json.ok, true, 'why-map ok');
    r = await req('GET', '/api/inspector/graph?gameExe=' + E + '&type=actor&id=1&depth=1');
    assert.strictEqual(r.code, 200, 'graph 200: ' + r.text.slice(0, 120));
    assert.strictEqual(r.json.ok, true, 'graph ok');
    assert.ok(Array.isArray(r.json.nodes) && Array.isArray(r.json.edges), 'graph nodes/edges');
    r = await req('GET', '/api/engine/detect?gameExe=' + E);
    assert.strictEqual(r.json.engine, 'mv', 'engine detect mv');
    r = await req('GET', '/api/fm/hash?gameExe=' + E + '&file=notes.txt');
    assert.strictEqual(r.json.ok, true, 'fm/hash ok');
    assert.ok(/^[a-f0-9]{64}$/.test(r.json.sha256), 'fm/hash sha256');
    r = await req('POST', '/api/fm/verify', { gameExe: g1.exe, file: 'notes.txt', expect: { sha256: r.json.sha256 } });
    assert.strictEqual(r.json.match, true, 'fm/verify match');
    r = await req('GET', '/api/fm/journal?gameExe=' + E);
    assert.strictEqual(r.json.ok, true, 'fm/journal ok');
    assert.ok(r.json.entries.length >= 1 && r.json.entries.some(e => e.op === 'write'), 'fm/journal: запись write');
    r = await req('POST', '/api/fm/restore-batch', { gameExe: g1.exe, items: [{ file: 'notes.txt' }], dryRun: true });
    assert.strictEqual(r.json.ok, true, 'fm/restore-batch dryRun: ' + r.text);
    r = await req('GET', '/api/hooks/status?gameExe=' + E);
    assert.strictEqual(r.json.ok, true, 'hooks/status ok');

    // 7. Rate limit (отдельный экземпляр с tight-лимитами): 2-й запрос -> 429.
    const app2 = createApp({
      configFile: path.join(tmp, 'config2.json'),
      libraryFile: path.join(tmp, 'library2.json'),
      trsDir: path.join(tmp, 'trs2'), glossaryDir: path.join(tmp, 'glossary2'),
      cheatsDir: path.join(tmp, 'cheats2'), varlocDir: path.join(tmp, 'varloc2'),
      publicDir: path.join(ROOT, 'public'),
      rateLimits: { 'hello/ping': { rate: 1, burst: 1 } },
      fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
    });
    await new Promise(res => app2.server.listen(0, '127.0.0.1', res));
    const req2 = mkReq(app2.server.address().port);
    const p1 = await req2('GET', '/api/hook/ping');
    const p2 = await req2('GET', '/api/hook/ping');
    assert.strictEqual(p1.code, 200, 'ping #1: 200');
    assert.strictEqual(p2.code, 429, 'ping #2: 429 rate limit');
    assert.ok(p2.json.retryAfter >= 1, '429: retryAfter');
    assert.ok(p2.headers['retry-after'], '429: Retry-After заголовок');
    await new Promise(res => app2.server.close(res));

    console.log('server-090.test.js: ok');
  } finally {
    stopHook = true;
    try { await hookLoop; } catch (e) { /* noop */ }
    try { await new Promise(res => app.server.close(res)); } catch (e) { /* noop */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
  }
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e);
  process.exit(1);
});
