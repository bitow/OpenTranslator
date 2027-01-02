'use strict';
// ============================================================
// Тесты пользовательских пресетов читов:
//   server/cheatpresets.js (юнит) + API /api/cheat/presets*.
// Файл хранилища — во временном каталоге (не трогаем data/).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { CheatPresetStore, compatEngine } = require('../server/cheatpresets');
const { createApp } = require('../server/index');
const { CheatStore } = require('../server/cheats');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-ucp-'));
const file = path.join(tmp, 'presets.json');

function _origReq(port, method, p, body) {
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


(async () => {
  // 1. Совместимость движков.
  assert.strictEqual(compatEngine('mv', 'mv'), true);
  assert.strictEqual(compatEngine('mv', 'mz'), true, 'mv-пресет подходит MZ');
  assert.strictEqual(compatEngine('rgss', 'mv'), false);
  assert.strictEqual(compatEngine('renpy', ''), false);

  // 2. Юнит хранилища.
  const store = new CheatPresetStore(file);
  assert.deepStrictEqual(store.list(), []);
  const p1 = store.upsert({ name: 'Золото 99999', engine: 'mv', category: 'Ресурсы', desc: 'много золота', commands: ['$gameParty._gold = 99999;'] });
  assert.ok(/^up-/.test(p1.id), 'id присвоен');
  assert.strictEqual(p1.fav, 0);
  assert.strictEqual(p1.enabled, 1);
  assert.strictEqual(store.list().length, 1);
  assert.strictEqual(store.get(p1.id).name, 'Золото 99999');
  // Обновление (частичное: меняем только fav/имя, команды сохраняются).
  const p1b = store.upsert({ id: p1.id, fav: 1, name: 'Золото MAX' });
  assert.strictEqual(p1b.name, 'Золото MAX');
  assert.strictEqual(p1b.fav, 1);
  assert.deepStrictEqual(p1b.commands, ['$gameParty._gold = 99999;'], 'команды не потеряны');
  // Persist.
  assert.strictEqual(new CheatPresetStore(file).get(p1.id).name, 'Золото MAX');
  // Валидация.
  assert.throws(() => store.upsert({ name: 'x', engine: 'unity', commands: ['a'] }), /engine/);
  assert.throws(() => store.upsert({ name: 'x', engine: 'mv', commands: [] }), /команд/);
  assert.throws(() => store.upsert({ name: '', engine: 'mv', commands: ['a'] }), /name/);
  assert.throws(() => store.upsert({ name: 'x', engine: 'mv', commands: ['a'.repeat(2001)] }), /длинн/);
  assert.throws(() => store.upsert({ id: 'up-нет', name: 'x', engine: 'mv', commands: ['a'] }), /не найден/);
  // Второй пресет + экспорт/импорт.
  const p2 = store.upsert({ name: 'HP max', engine: 'rgss', commands: ['$game_party.members.each { |a| a.hp = a.mhp }'] });
  const ex = store.exportDoc();
  assert.strictEqual(ex.version, 1);
  assert.strictEqual(ex.presets.length, 2);
  assert.strictEqual(ex.presets[0].id, p1.id, 'избранный первым');
  const store2 = new CheatPresetStore(path.join(tmp, 'p2.json'));
  const im = store2.importDoc(ex);
  assert.strictEqual(im.ok, true);
  assert.strictEqual(im.imported, 2);
  const imported = store2.list();
  assert.ok(imported.every(p => p.id !== p1.id && p.id !== p2.id), 'импорт получает новые id');
  assert.strictEqual(store2.importDoc({ foo: 1 }).ok, false, 'мусорный импорт отклонён');
  const im2 = store2.importDoc({ presets: [{ name: 'bad', engine: 'nope', commands: ['x'] }, { name: 'ok', engine: 'mv', commands: ['ok()'] }] });
  assert.strictEqual(im2.imported, 1);
  assert.strictEqual(im2.skipped, 1);
  // Удаление.
  assert.strictEqual(store.remove(p2.id), true);
  assert.strictEqual(store.remove(p2.id), false);
  // Битый файл — пустой список.
  fs.writeFileSync(file, '{ broken', 'utf8');
  assert.deepStrictEqual(new CheatPresetStore(file).list(), []);

  // 3. API.
  const mvDir = path.join(tmp, 'MvGame');
  fs.mkdirSync(path.join(mvDir, 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(mvDir, 'www', 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(mvDir, 'www', 'js', 'rpg_objects.js'), '// marker');
  const mvExe = path.join(mvDir, 'Game.exe');
  fs.writeFileSync(mvExe, 'MZ');

  const rgssDir = path.join(tmp, 'RgssGame');
  fs.mkdirSync(path.join(rgssDir, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(rgssDir, 'Data', 'Scripts.rvdata2'), 'x');
  const rgssExe = path.join(rgssDir, 'Game.exe');
  fs.writeFileSync(rgssExe, 'x');

  const cheatsDir = path.join(tmp, 'cheats');
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: cheatsDir,
    varlocDir: path.join(tmp, 'varloc'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  try {
    let r = await req(port, 'GET', '/api/cheat/presets?gameExe=' + encodeURIComponent(mvExe));
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual(r.json.presets, []);
    assert.strictEqual(r.json.engine, 'mv');

    // Создание MV-пресета и RGSS-пресета.
    r = await req(port, 'POST', '/api/cheat/presets', { name: 'Золото', engine: 'mv', commands: ['$gameParty._gold = 99999;'] });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    const mvId = r.json.preset.id;
    r = await req(port, 'POST', '/api/cheat/presets', { name: 'HP', engine: 'rgss', commands: ['$game_party.members.each { |a| a.hp = a.mhp }'] });
    const rgssId = r.json.preset.id;
    // Невалидный пресет → 400.
    r = await req(port, 'POST', '/api/cheat/presets', { name: 'x', engine: 'mv', commands: [] });
    assert.strictEqual(r.code, 400);
    r = await req(port, 'POST', '/api/cheat/presets', { name: 'x', engine: 'mv', commands: ['ok()'], id: 'up-нет' });
    assert.strictEqual(r.code, 400);

    // Список с compatibility для MV-игры.
    r = await req(port, 'GET', '/api/cheat/presets?gameExe=' + encodeURIComponent(mvExe));
    assert.strictEqual(r.json.presets.length, 2);
    assert.strictEqual(r.json.presets.find(p => p.id === mvId).compatible, true);
    assert.strictEqual(r.json.presets.find(p => p.id === rgssId).compatible, false, 'rgss-пресет не подходит mv-игре');

    // Применение: подходящий — пишет файл читов; чужой движок — 400.
    r = await req(port, 'POST', '/api/cheat/presets/apply', { confirm: true,  gameExe: mvExe, id: mvId });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.ok, true);
    const cs = new CheatStore(cheatsDir);
    const active = cs.get(mvExe);
    assert.ok(active, 'файл читов создан');
    assert.strictEqual(active.preset, 'user:' + mvId);
    assert.deepStrictEqual(active.commands, ['$gameParty._gold = 99999;']);
    r = await req(port, 'POST', '/api/cheat/presets/apply', { confirm: true,  gameExe: mvExe, id: rgssId });
    assert.strictEqual(r.code, 400);
    assert.ok(/не подходит/.test(r.json.error));
    // RGSS-пресет подходит RGSS-игре.
    r = await req(port, 'POST', '/api/cheat/presets/apply', { confirm: true,  gameExe: rgssExe, id: rgssId });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    // Пресет с привязкой к другой игре.
    r = await req(port, 'POST', '/api/cheat/presets', { name: 'OnlyMV', engine: 'mv', commands: ['x()'], gameExe: mvExe });
    const boundId = r.json.preset.id;
    const otherMvDir = path.join(tmp, 'MvGame2');
    fs.mkdirSync(path.join(otherMvDir, 'www', 'js'), { recursive: true });
    fs.writeFileSync(path.join(otherMvDir, 'www', 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(otherMvDir, 'www', 'js', 'rpg_objects.js'), '//');
    const otherMvExe = path.join(otherMvDir, 'Game.exe');
    fs.writeFileSync(otherMvExe, 'MZ');
    r = await req(port, 'POST', '/api/cheat/presets/apply', { confirm: true,  gameExe: otherMvExe, id: boundId });
    assert.strictEqual(r.code, 400);
    assert.ok(/другой игре/.test(r.json.error));
    // Отключённый пресет не применяется.
    r = await req(port, 'POST', '/api/cheat/presets', { id: boundId, enabled: false });
    assert.strictEqual(r.json.preset.enabled, 0);
    r = await req(port, 'POST', '/api/cheat/presets/apply', { confirm: true,  gameExe: mvExe, id: boundId });
    assert.strictEqual(r.code, 400);
    assert.ok(/отключён/.test(r.json.error));
    // Несуществующий пресет → 404.
    r = await req(port, 'POST', '/api/cheat/presets/apply', { confirm: true,  gameExe: mvExe, id: 'up-нет' });
    assert.strictEqual(r.code, 404);

    // Экспорт/импорт/удаление через API.
    r = await req(port, 'GET', '/api/cheat/presets/export');
    assert.strictEqual(r.json.version, 1);
    assert.ok(r.json.presets.length >= 3);
    r = await req(port, 'POST', '/api/cheat/presets/import', { confirm: true,  data: r.json });
    assert.strictEqual(r.json.ok, true);
    assert.ok(r.json.imported >= 3);
    r = await req(port, 'POST', '/api/cheat/presets/import', { confirm: true,  data: { foo: 1 } });
    assert.strictEqual(r.code, 400);
    r = await req(port, 'POST', '/api/cheat/presets/delete', { id: mvId });
    assert.strictEqual(r.json.deleted, true);
    r = await req(port, 'POST', '/api/cheat/presets/delete', {});
    assert.strictEqual(r.code, 400);
  } finally {
    await new Promise(res => app.server.close(res));
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
  console.log('cheatpresets.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
