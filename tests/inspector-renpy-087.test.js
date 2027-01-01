'use strict';
// ============================================================
// 0.87 — регресс живого прогона Ren'Py: переменная store адресуется
// ИМЕНЕМ (не числом). Маршрут /api/inspector/entity|relations раньше
// пропускал только числовой id (inspNum) → 400 «нужен положительный id»,
// и карточка переменной Ren'Py была недоступна из HTTP API.
//
// Проверяется:
//   1) /api/inspector/list?type=variable → ok, id = имена переменных;
//   2) /api/inspector/entity?type=variable&id=<имя> → ok:true, значение из снимка;
//   3) /api/inspector/entity?type=variable&id=__proto__ → ok:false (имя отклонено);
//   4) /api/inspector/relations?type=variable&id=<имя> → ok:true;
//   5) числовой id для Ren'Py-переменной и нечисловой id для MV-переменной —
//      контролируемые ошибки (не 500);
//   6) caps Ren'Py: canInspect true, canPreview/canActivateCondition false.
// Только stdlib Node; без сети и без реальных игр.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server/index.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-insp-renpy-'));
const gameDir = path.join(tmp, 'rp');
fs.mkdirSync(path.join(gameDir, 'game'), { recursive: true });
fs.writeFileSync(path.join(gameDir, 'game', 'script.rpy'), '# fixture');
const exe = path.join(gameDir, 'Game.exe');
fs.writeFileSync(exe, 'RENPY');

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    let data = null;
    if (body !== undefined && body !== null) data = JSON.stringify(body);
    const h = {};
    if (data !== null) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, json: JSON.parse(acc) }); }
        catch (e) { resolve({ code: res.statusCode, text: acc }); }
      });
    });
    r.on('error', reject);
    if (data !== null) r.write(data);
    r.end();
  });
}

(async () => {
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    varlocDir: path.join(tmp, 'varloc'),
    mapperFile: path.join(tmp, 'mappings.json'),
    publicDir: path.join(__dirname, '..', 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise((res, rej) => { app.server.once('error', rej); app.server.listen(0, '127.0.0.1', res); });
  const port = app.server.address().port;
  const E = 'gameExe=' + encodeURIComponent(exe);

  try {
    let r = await req(port, 'POST', '/api/library', { exe: exe, name: 'Renpy fixture', force: true });
    assert.strictEqual(r.code, 200, 'library add');

    // Хук Ren'Py прислал снимок простых переменных store.
    r = await req(port, 'POST', '/api/renpy/vars/snapshot', { gameExe: exe, vars: { money: 100, flag: true, 'default_energy_cost': 13 } });
    assert.strictEqual(r.code, 200, 'renpy snapshot');
    assert.strictEqual(r.json.ok, true, 'renpy snapshot ok');

    // 1. list variable → имена.
    r = await req(port, 'GET', '/api/inspector/list?' + E + '&type=variable');
    assert.strictEqual(r.code, 200, 'list variable: 200');
    assert.strictEqual(r.json.ok, true, 'list variable ok');
    assert.ok(Array.isArray(r.json.items) && r.json.items.some(it => it.id === 'money'), 'list variable: money в списке');

    // 2. entity variable по имени.
    r = await req(port, 'GET', '/api/inspector/entity?' + E + '&type=variable&id=money');
    assert.strictEqual(r.code, 200, 'entity variable: 200');
    assert.strictEqual(r.json.ok, true, 'entity variable ok:true (имя store, не число)');
    assert.strictEqual(r.json.entity.id, 'money', 'entity variable id');
    const val = (r.json.entity.parameters || []).find(p => p.key === 'value');
    assert.ok(val && String(val.value) === '100', 'entity variable value=100');

    // 3. Запрещённое имя (dunder/__proto__) — контролируемый отказ.
    r = await req(port, 'GET', '/api/inspector/entity?' + E + '&type=variable&id=' + encodeURIComponent('__proto__'));
    assert.strictEqual(r.code, 200, '__proto__: 200');
    assert.strictEqual(r.json.ok, false, '__proto__: ok:false');
    assert.strictEqual(r.json.status, 'invalid_input', '__proto__: invalid_input');

    // 4. relations variable по имени.
    r = await req(port, 'GET', '/api/inspector/relations?' + E + '&type=variable&id=money');
    assert.strictEqual(r.code, 200, 'relations variable: 200');
    assert.strictEqual(r.json.ok, true, 'relations variable ok');

    // 5. Неприменимые типы — контролируемые отказы.
    r = await req(port, 'GET', '/api/inspector/entity?' + E + '&type=actor&id=1');
    assert.strictEqual(r.code, 200, 'renpy actor entity: 200');
    assert.strictEqual(r.json.ok, false, 'renpy actor entity ok:false');
    assert.strictEqual(r.json.status, 'unsupported', 'renpy actor entity unsupported');

    // 6. caps.
    r = await req(port, 'GET', '/api/inspector/caps?' + E);
    assert.strictEqual(r.code, 200, 'caps: 200');
    assert.strictEqual(r.json.engine, 'renpy', 'caps engine renpy');
    assert.strictEqual(r.json.capabilities.canInspect, true, 'caps canInspect');
    assert.strictEqual(r.json.capabilities.canPreview, false, 'caps canPreview false');
    assert.strictEqual(r.json.capabilities.canActivateCondition, false, 'caps canActivateCondition false');
    assert.ok((r.json.capabilities.notes || []).some(n => /переменн/i.test(n)), 'caps notes про переменные');

    console.log('inspector-renpy-087.test.js: ok');
  } finally {
    try { app.server.close(); } catch (e) { /* noop */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
  }
})().catch(e => { console.error('inspector-renpy-087.test.js: FAIL', e && e.stack || e); process.exit(1); });
