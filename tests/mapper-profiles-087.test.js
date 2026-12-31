'use strict';
// ============================================================
// 0.87/T-06 — профили маппера по играм:
//   1) юнит: профиль игры не меняет общую таблицу; сохраняется/читается
//      из data/mappings.json (спец-ключ games); старый плоский файл — ок;
//      removeProfile/reset(exe)/importProfile/exportProfile; конфликты —
//      в пределах таблицы игры; битые записи профиля пропускаются;
//   2) HTTP: GET/POST /api/mapper с gameExe; общий GET без exe — как раньше;
//      profiles[] в ответе (имя из библиотеки); import без gameExe → 400;
//   3) хуки: MV/RGSS/Ren'Py передают gameExe в GET /api/mapper.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { Mapper, DEFAULT_MAPPINGS, profileKey } = require('../server/mapper');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-mapprof-'));
const EXE1 = 'C:\\Games\\Alpha\\Game.exe';
const EXE2 = 'C:\\Games\\Beta\\Game.exe';

// ---------- 1. Юнит: Mapper ----------
{
  const f = path.join(tmp, 'mappings.json');
  const m = new Mapper(f).load();
  assert.strictEqual(m.hasProfile(EXE1), false, 'до первой записи профиля нет');
  // Запись в профиль игры не меняет общую таблицу.
  m.set('next-line', { key: 'Space' }, EXE1);
  assert.strictEqual(m.hasProfile(EXE1), true, 'профиль создан');
  assert.strictEqual(m.get('next-line', EXE1).key, 'Space', 'в профиле — своя клавиша');
  assert.strictEqual(m.get('next-line').key, '', 'общая таблица не изменилась');
  assert.strictEqual(m.allFor(EXE1)['translate-toggle'].key, 'F2', 'профиль унаследовал дефолты');
  assert.strictEqual(m.allFor(EXE2)['next-line'].key, '', 'другая игра — общая таблица');
  // Файл: плоский верхний уровень + спец-ключ games.
  const disk = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.strictEqual(disk['next-line'].key, '', 'плоский формат на месте (общая таблица)');
  assert.strictEqual(disk.games[profileKey(EXE1)]['next-line'].key, 'Space', 'профиль в файле под sha1');
  // Чтение новым экземпляром.
  const m2 = new Mapper(f).load();
  assert.strictEqual(m2.get('next-line', EXE1).key, 'Space', 'профиль читается из файла');
  assert.strictEqual(m2.get('next-line', EXE2).key, '', 'для другой игры профиля нет');
  assert.strictEqual(m2.get('next-line').key, '', 'общая таблица после перезагрузки не изменилась');
  // Конфликты считаются в таблице игры, не в общей.
  m2.set('translate-retry', { key: 'F2' }, EXE1); // в общем F2 = translate-toggle
  const cf1 = m2.conflicts(EXE1);
  assert.ok(cf1.some(c => c.value === 'F2' && c.actions.includes('translate-toggle') && c.actions.includes('translate-retry')),
    'конфликт F2 в профиле игры');
  assert.deepStrictEqual(m2.conflicts(), [], 'общая таблица без конфликтов');
  assert.deepStrictEqual(m2.conflicts(EXE2), [], 'у другой игры конфликтов нет');
  // Удаление привязки в профиле.
  assert.strictEqual(m2.remove('translate-retry', EXE1), true);
  assert.strictEqual(m2.get('translate-retry', EXE1), null, 'привязка удалена');
  assert.strictEqual(m2.get('translate-retry').key, 'F8', 'общая не тронута');
  // reset(exe) — профиль к дефолтам, общая не трогается.
  m2.set('translate-toggle', { key: 'F5' }); // общая
  m2.reset(EXE1);
  assert.strictEqual(m2.get('next-line', EXE1).key, '', 'профиль сброшен к дефолтам');
  assert.strictEqual(m2.get('translate-toggle').key, 'F5', 'общая таблица не изменилась при reset(exe)');
  m2.reset();
  assert.deepStrictEqual(m2.get('translate-toggle'), DEFAULT_MAPPINGS['translate-toggle'], 'reset() — общая к дефолтам');
  // removeProfile.
  assert.strictEqual(m2.hasProfile(EXE1), true);
  assert.strictEqual(m2.removeProfile(EXE1), true, 'профиль удалён');
  assert.strictEqual(m2.hasProfile(EXE1), false);
  assert.strictEqual(m2.get('next-line', EXE1).key, '', 'после удаления профиля — общая таблица');
  assert.strictEqual(m2.removeProfile(EXE1), false, 'повторно — false');
  // Экспорт/импорт.
  m2.set('copy-line', { key: 'KeyC', modifiers: ['Ctrl'] }, EXE1);
  const exp = m2.exportProfile(EXE1);
  assert.strictEqual(exp.v, 1);
  assert.strictEqual(exp.mappings['copy-line'].key, 'KeyC');
  const imp = m2.importProfile(EXE2, exp);
  assert.strictEqual(imp.ok, true);
  assert.ok(imp.imported >= 5, 'импортированы привязки');
  assert.strictEqual(m2.get('copy-line', EXE2).key, 'KeyC', 'импорт применён к профилю игры');
  // Невалидные записи импорта пропускаются, опасные ключи — тоже.
  // JSON.parse нужен, чтобы '__proto__' стал обычным ключом объекта.
  const bad = m2.importProfile(EXE2, JSON.parse('{"mappings":{"next-line":{"key":"bad key!"},"__proto__":{"key":"F1"},"evil action!":{"key":"F1"},"overlay-toggle":{"key":"F9"}}}'));
  assert.strictEqual(bad.imported, 1, 'импортирована только валидная привязка');
  assert.strictEqual(bad.skipped, 3, 'невалидные пропущены');
  assert.strictEqual(m2.get('overlay-toggle', EXE2).key, 'F9');
  assert.throws(() => m2.importProfile('', { a: { key: 'F1' } }), /gameExe/, 'импорт без exe — ошибка');
  assert.throws(() => m2.importProfile(EXE2, null), /объект/, 'импорт мусора — ошибка');
  const tooMany = {};
  for (let i = 0; i < 101; i++) tooMany['act-' + i] = { key: 'F1' };
  assert.throws(() => m2.importProfile(EXE2, tooMany), /не больше/, 'лимит 100 привязок');
  // Старый плоский файл без games читается как раньше.
  const oldF = path.join(tmp, 'old-mappings.json');
  fs.writeFileSync(oldF, JSON.stringify({ 'translate-toggle': { key: 'F4', gamepad: '' }, 'next-line': { key: 'Space', gamepad: '' } }));
  const m3 = new Mapper(oldF).load();
  assert.strictEqual(m3.get('translate-toggle').key, 'F4');
  assert.strictEqual(m3.get('next-line').key, 'Space');
  assert.strictEqual(m3.hasProfile(EXE1), false, 'старый файл — профилей нет');
  // Битые записи в games не роняют загрузку.
  const dirtyF = path.join(tmp, 'dirty-mappings.json');
  const dirty = { 'translate-toggle': { key: 'F2', gamepad: '' } };
  dirty.games = {};
  dirty.games[profileKey(EXE1)] = { 'next-line': { key: 'bad key!' }, 'copy-line': { key: 'KeyV' } };
  dirty.games['not-a-sha'] = { 'next-line': { key: 'KeyN' } };
  dirty.games[profileKey(EXE2)] = 'мусор';
  fs.writeFileSync(dirtyF, JSON.stringify(dirty));
  const m4 = new Mapper(dirtyF).load();
  assert.strictEqual(m4.get('copy-line', EXE1).key, 'KeyV', 'валидная привязка профиля прочитана');
  assert.strictEqual(m4.get('next-line', EXE1), null, 'битая запись пропущена');
  assert.strictEqual(m4.profileKeys().length, 1, 'невалидный ключ профиля пропущен');
  // Устройство забыто — ссылки сняты и в профилях.
  m4.set('copy-line', { key: 'KeyV' }, EXE1);
  m4.addDevice({ id: 'Pad X', index: 0, buttons: 16, axes: 4 });
  const dev = m4.devicesList()[0];
  m4.set('next-line', { gamepad: '1', device: dev.handle }, EXE1);
  assert.strictEqual(m4.get('next-line', EXE1).device, dev.handle);
  m4.forgetDevice(dev.handle);
  assert.strictEqual(m4.get('next-line', EXE1).device, undefined, 'ссылка на устройство снята в профиле');
}

// ---------- 2. HTTP ----------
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
  const htmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-mapprof-http-'));
  const app = createApp({
    configFile: path.join(htmp, 'config.json'),
    libraryFile: path.join(htmp, 'library.json'),
    trsDir: path.join(htmp, 'trs'),
    glossaryDir: path.join(htmp, 'glossary'),
    cheatsDir: path.join(htmp, 'cheats'),
    varlocDir: path.join(htmp, 'varloc'),
    mapperFile: path.join(htmp, 'mappings.json'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  try {
    // Библиотека: две игры (имя для profiles[]).
    const alphaExe = path.join(htmp, 'Alpha', 'Game.exe');
    const betaExe = path.join(htmp, 'Beta', 'Game.exe');
    fs.mkdirSync(path.join(htmp, 'Alpha'), { recursive: true });
    fs.mkdirSync(path.join(htmp, 'Beta'), { recursive: true });
    fs.writeFileSync(alphaExe, 'x'); fs.writeFileSync(betaExe, 'x');
    await req(port, 'POST', '/api/library', { exe: alphaExe, name: 'Alpha Game', force: true });
    await req(port, 'POST', '/api/library', { exe: betaExe, name: 'Beta Game', force: true });

    // Общий GET — как раньше, плюс profiles[].
    let r = await req(port, 'GET', '/api/mapper');
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.mappings['translate-toggle'].key, 'F2');
    assert.ok(Array.isArray(r.json.profiles), 'profiles[] в ответе');
    assert.strictEqual(r.json.profiles.length, 0, 'профилей ещё нет');

    // POST с gameExe — правит профиль Alpha, общая таблица не меняется.
    r = await req(port, 'POST', '/api/mapper', { gameExe: alphaExe, action: 'next-line', key: 'Space' });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.mappings['next-line'].key, 'Space', 'профиль: клавиша записана');
    assert.strictEqual(r.json.profile, 'game', 'ответ помечен как профиль игры');
    assert.strictEqual(r.json.profiles.length, 1, 'профиль появился в списке');
    assert.strictEqual(r.json.profiles[0].name, 'Alpha Game', 'имя игры из библиотеки');
    // Общий GET не тронут.
    r = await req(port, 'GET', '/api/mapper');
    assert.strictEqual(r.json.mappings['next-line'].key, '', 'общая таблица не изменилась');
    // GET с gameExe для Alpha — профиль; для Beta — общая.
    r = await req(port, 'GET', '/api/mapper?gameExe=' + encodeURIComponent(alphaExe));
    assert.strictEqual(r.json.mappings['next-line'].key, 'Space');
    assert.strictEqual(r.json.profile, 'game');
    r = await req(port, 'GET', '/api/mapper?gameExe=' + encodeURIComponent(betaExe));
    assert.strictEqual(r.json.mappings['next-line'].key, '', 'Beta — общая таблица');
    assert.strictEqual(r.json.profile, 'default');
    // Удаление привязки в профиле через API.
    r = await req(port, 'POST', '/api/mapper', { gameExe: alphaExe, action: 'copy-line', key: 'KeyC' });
    assert.strictEqual(r.json.mappings['copy-line'].key, 'KeyC');
    r = await req(port, 'POST', '/api/mapper', { gameExe: alphaExe, action: 'copy-line', remove: true });
    assert.strictEqual(r.json.mappings['copy-line'], undefined, 'удалено из профиля');
    r = await req(port, 'GET', '/api/mapper');
    assert.strictEqual(r.json.mappings['copy-line'].key, '', 'в общей copy-line без изменений');
    // reset с gameExe — профиль к дефолтам.
    r = await req(port, 'POST', '/api/mapper', { gameExe: alphaExe, reset: true });
    assert.strictEqual(r.json.mappings['next-line'].key, '', 'reset(exe): профиль к дефолтам');
    // import без gameExe → 400.
    r = await req(port, 'POST', '/api/mapper', { import: { mappings: { 'next-line': { key: 'KeyN' } } } });
    assert.strictEqual(r.code, 400, 'import без gameExe → 400');
    // import с gameExe → профиль.
    r = await req(port, 'POST', '/api/mapper', { gameExe: betaExe, import: { mappings: { 'overlay-toggle': { key: 'F11' } } } });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.mappings['overlay-toggle'].key, 'F11');
    assert.strictEqual(r.json.profiles.length, 2, 'два профиля');
    // removeProfile без gameExe → 400, с gameExe → удалён.
    r = await req(port, 'POST', '/api/mapper', { removeProfile: true });
    assert.strictEqual(r.code, 400);
    r = await req(port, 'POST', '/api/mapper', { gameExe: betaExe, removeProfile: true });
    assert.strictEqual(r.json.profiles.length, 1, 'профиль Beta удалён');
    r = await req(port, 'GET', '/api/mapper?gameExe=' + encodeURIComponent(betaExe));
    assert.strictEqual(r.json.mappings['overlay-toggle'].key, '', 'Beta снова на общей таблице');
    // Файл: games + плоский верхний уровень.
    const disk = JSON.parse(fs.readFileSync(path.join(htmp, 'mappings.json'), 'utf8'));
    assert.ok(disk.games && disk.games[profileKey(alphaExe)], 'games в файле mappings.json');

    // ---------- 3. Хуки передают gameExe ----------
    const hooks = path.join(ROOT, 'hooks');
    const mv = fs.readFileSync(path.join(hooks, 'mv', 'ot_hook.js'), 'utf8');
    const rb = fs.readFileSync(path.join(hooks, 'rgss', 'ot_hook.rb'), 'utf8');
    const rpy = fs.readFileSync(path.join(hooks, 'renpy', 'ot_hook.rpy'), 'utf8');
    assert.ok(/\/api\/mapper\?gameExe=/.test(mv), 'MV-хук: gameExe в GET /api/mapper');
    assert.ok(/\/api\/mapper\?gameExe=/.test(rb), 'RGSS-хук: gameExe в GET /api/mapper');
    assert.ok(/\/api\/mapper\?gameExe=/.test(rpy), "Ren'Py-хук: gameExe в GET /api/mapper");
    // UI: селект профиля и передача gameExe из app.js.
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    assert.ok(/id="mapProfile"/.test(html), 'UI: селект профиля маппера');
    assert.ok(/id="btnMapProfileDel"/.test(html), 'UI: кнопка удаления профиля');
    assert.ok(/function mapperReqBody/.test(appJs) && /gameExe: mapperProfileExe/.test(appJs), 'UI: gameExe в запросах маппера');
    assert.ok(/\/api\/mapper\?gameExe=' \+ encodeURIComponent\(mapperProfileExe\)/.test(appJs), 'UI: GET профиля');
    assert.ok(/removeProfile: true/.test(appJs), 'UI: удаление профиля игры');

    console.log('mapper-profiles-087.test.js: ok');
  } catch (e) {
    console.error('mapper-profiles-087.test.js: FAIL', e && e.stack || e);
    process.exitCode = 1;
  } finally {
    try { app.server.close(); } catch (e) { /* noop */ }
  }
})();
