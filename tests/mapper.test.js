'use strict';
// ============================================================
// : маппер контроллеров/клавиш.
// 1) CRUD привязок через API (GET/POST /api/mapper) на временном
//    mapperFile — не трогаем рабочий data/.
// 2) Статика хуков: MV-хук слушает keydown и тянет /api/mapper,
//    Ren'Py/RGSS-скелеты читают env-флаг OT_MAPPER,
//    launch.js ставит этот флаг.
// Без зависимостей (паттерн api.test.js / trsui.test.js).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');
const { Mapper, DEFAULT_MAPPINGS, ACTIONS } = require('../server/mapper');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-mapper-'));
const mapperFile = path.join(tmp, 'mappings.json');

// ---------- 1. Класс Mapper: дефолты, валидация, persist ----------
{
  const m = new Mapper(mapperFile).load();
  // Дефолты из server/mapper.js (файла ещё нет).
  assert.deepStrictEqual(m.get('translate-toggle'), { key: 'F2', gamepad: '' });
  assert.deepStrictEqual(m.get('translate-retry'), { key: 'F8', gamepad: '' });
  assert.strictEqual(m.get('next-line').key, '');
  // Создание/обновление: частичная запись (меняем только key).
  m.set('next-line', { key: 'Space' });
  assert.deepStrictEqual(m.get('next-line'), { key: 'Space', gamepad: '' });
  // Файл записан и читается новым экземпляром (persist).
  assert.ok(fs.existsSync(mapperFile), 'mapper: файл привязок не создан');
  const m2 = new Mapper(mapperFile).load();
  assert.strictEqual(m2.get('next-line').key, 'Space');
  // Геймпад-кнопка — индекс строкой.
  m2.set('copy-line', { gamepad: '1' });
  assert.strictEqual(new Mapper(mapperFile).load().get('copy-line').gamepad, '1');
  // Валидация: невалидная клавиша/кнопка — бросок (маршрут отдаёт 400).
  assert.throws(() => m2.set('copy-line', { key: 'bad key!' }));
  assert.throws(() => m2.set('copy-line', { gamepad: 'xx' }));
  assert.throws(() => m2.set('bad action name!', { key: 'F1' }));
  // Удаление (CRUD-delete).
  assert.strictEqual(m2.remove('copy-line'), true);
  assert.strictEqual(m2.get('copy-line'), null);
  assert.strictEqual(m2.remove('copy-line'), false); // повторное — false
  // Сброс к дефолтам.
  m2.set('translate-toggle', { key: 'F5' });
  m2.reset();
  assert.deepStrictEqual(m2.get('translate-toggle'), DEFAULT_MAPPINGS['translate-toggle']);
  // Битый JSON в файле — не роняет, работаем на дефолтах.
  fs.writeFileSync(mapperFile, '{ broken', 'utf8');
  assert.deepStrictEqual(new Mapper(mapperFile).load().get('translate-toggle'), { key: 'F2', gamepad: '' });
}

// ---------- 1b. Конфликты привязок ----------
{
  const m3 = new Mapper(path.join(tmp, 'm-conf.json')).load();
  assert.deepStrictEqual(m3.conflicts(), [], 'дефолты без конфликтов');
  m3.set('next-line', { key: 'F2' });
  let cf = m3.conflicts();
  assert.strictEqual(cf.length, 1);
  assert.strictEqual(cf[0].type, 'key');
  assert.strictEqual(cf[0].value, 'F2');
  assert.deepStrictEqual(cf[0].actions, ['translate-toggle', 'next-line']);
  m3.set('next-line', { key: '' });
  assert.deepStrictEqual(m3.conflicts(), [], 'конфликт снят');
  // Комбинация: конфликт только при совпадении модификаторов.
  m3.set('next-line', { key: 'Ctrl+KeyK' });
  m3.set('copy-line', { key: 'Ctrl+KeyK' });
  m3.set('overlay-toggle', { key: 'Shift+KeyK' });
  cf = m3.conflicts();
  assert.strictEqual(cf.length, 1, 'только Ctrl+KeyK');
  assert.strictEqual(cf[0].value, 'Ctrl+KeyK');
  // Геймпад: та же кнопка у двух действий без устройства — конфликт.
  const m4 = new Mapper(path.join(tmp, 'm-pad.json')).load();
  m4.set('next-line', { gamepad: '0' });
  m4.set('copy-line', { gamepad: '0' });
  cf = m4.conflicts();
  assert.strictEqual(cf.length, 1);
  assert.strictEqual(cf[0].type, 'gamepad');
  assert.strictEqual(cf[0].value, '0');
  // ... но с разными устройствами — не конфликт.
  m4.set('copy-line', { device: 'pad-a' });
  assert.deepStrictEqual(m4.conflicts(), [], 'разные устройства — не конфликт');
}

// ---------- 2. Каталог действий ----------
{
  const ids = ACTIONS.map(a => a.id);
  for (const need of ['translate-toggle', 'translate-retry', 'next-line', 'copy-line']) {
    assert.ok(ids.includes(need), 'ACTIONS: нет действия ' + need);
    assert.ok(ACTIONS.find(a => a.id === need).title, 'ACTIONS: у действия нет названия');
  }
}

// ---------- 3. API: GET/POST /api/mapper ----------
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  mapperFile: mapperFile,
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: async () => { throw new Error('сеть не нужна'); }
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

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // GET — каталог + таблица привязок.
    const g1 = await req(port, 'GET', '/api/mapper');
    assert.strictEqual(g1.code, 200);
    assert.ok(Array.isArray(g1.json.actions) && g1.json.actions.length >= 4);
    assert.strictEqual(g1.json.mappings['translate-toggle'].key, 'F2');
    // POST — запись клавиши (частично: gamepad не трогаем).
    const p1 = await req(port, 'POST', '/api/mapper', { action: 'next-line', key: 'Space' });
    assert.strictEqual(p1.code, 200);
    assert.strictEqual(p1.json.mappings['next-line'].key, 'Space');
    // POST — запись геймпада.
    const p2 = await req(port, 'POST', '/api/mapper', { action: 'copy-line', gamepad: '2' });
    assert.strictEqual(p2.json.mappings['copy-line'].gamepad, '2');
    // Persist: файл на диске отразил изменения.
    const onDisk = JSON.parse(fs.readFileSync(mapperFile, 'utf8'));
    assert.strictEqual(onDisk['next-line'].key, 'Space');
    // POST — удаление привязки.
    const p3 = await req(port, 'POST', '/api/mapper', { action: 'copy-line', remove: true });
    assert.strictEqual(p3.json.mappings['copy-line'], undefined);
    // POST — сброс к дефолтам.
    const p4 = await req(port, 'POST', '/api/mapper', { reset: true });
    assert.strictEqual(p4.json.mappings['translate-toggle'].key, 'F2');
    // POST — невалидная клавиша -> 400 (не 500).
    const p5 = await req(port, 'POST', '/api/mapper', { action: 'translate-toggle', key: 'bad key!' });
    assert.strictEqual(p5.code, 400);
    // POST — без action и без reset -> 400.
    const p6 = await req(port, 'POST', '/api/mapper', {});
    assert.strictEqual(p6.code, 400);
    // GET после изменений — таблица актуальна.
    const g2 = await req(port, 'GET', '/api/mapper');
    assert.strictEqual(g2.json.mappings['translate-toggle'].key, 'F2');
    assert.strictEqual(g2.json.mappings['next-line'].key, '');
    // Конфликты привязок в ответе API.
    const pc = await req(port, 'POST', '/api/mapper', { action: 'overlay-toggle', key: 'F2' });
    assert.ok(Array.isArray(pc.json.conflicts), 'POST отдаёт conflicts');
    assert.ok(pc.json.conflicts.some(c => c.value === 'F2' && c.actions.includes('translate-toggle') && c.actions.includes('overlay-toggle')));
    const gc = await req(port, 'GET', '/api/mapper');
    assert.strictEqual(gc.json.conflicts.length, 1, 'GET отдаёт conflicts');
    await req(port, 'POST', '/api/mapper', { action: 'overlay-toggle', key: '' });
    const gc2 = await req(port, 'GET', '/api/mapper');
    assert.deepStrictEqual(gc2.json.conflicts, [], 'конфликт снят');

    // ---------- 4. Статика хуков ----------
    const hooks = path.join(__dirname, '..', 'hooks');
    const mv = fs.readFileSync(path.join(hooks, 'mv', 'ot_hook.js'), 'utf8');
    // MV-хук: keydown-слушатель по таблице + загрузка /api/mapper.
    assert.ok(/addEventListener\('keydown'/.test(mv), 'MV-хук: нет keydown-слушателя');
    assert.ok(/ev\.code/.test(mv), 'MV-хук: клавиши не сверяются по KeyboardEvent.code');
    assert.ok(/\/api\/mapper/.test(mv), 'MV-хук: не тянет таблицу /api/mapper');
    for (const act of ['translate-toggle', 'translate-retry', 'next-line', 'copy-line']) {
      assert.ok(mv.includes("'" + act + "'"), 'MV-хук: нет действия ' + act);
    }
    // Перерисовка текущей строки через мост (toggle/retry).
    assert.ok(/startMessage/.test(mv), 'MV-хук: нет перерисовки строки (startMessage)');
    assert.ok(/refresh:\s*true/.test(mv), 'MV-хук: retry не идёт с refresh (в обход кэша)');
    // Геймпад: опрос getGamepads + фронт нажатия.
    assert.ok(/getGamepads/.test(mv), 'MV-хук: нет опроса геймпадов');

    // Ren'Py-скелет: env-флаг + таблица + диспетчер.
    const rpy = fs.readFileSync(path.join(hooks, 'renpy', 'ot_hook.rpy'), 'utf8');
    assert.ok(/OT_MAPPER/.test(rpy), "Ren'Py-хук: нет env-флага OT_MAPPER");
    assert.ok(/\/api\/mapper/.test(rpy), "Ren'Py-хук: не тянет /api/mapper");
    assert.ok(/ot_mapper_run/.test(rpy), "Ren'Py-хук: нет диспетчера действий");
    assert.ok(/translate-toggle/.test(rpy), "Ren'Py-хук: нет действия translate-toggle");

    // RGSS-скелет: то же.
    const rb = fs.readFileSync(path.join(hooks, 'rgss', 'ot_hook.rb'), 'utf8');
    assert.ok(/OT_MAPPER/.test(rb), 'RGSS-хук: нет env-флага OT_MAPPER');
    assert.ok(/\/api\/mapper/.test(rb), 'RGSS-хук: не тянет /api/mapper');
    assert.ok(/mapper_run/.test(rb), 'RGSS-хук: нет диспетчера действий');
    assert.ok(/translate-toggle/.test(rb), 'RGSS-хук: нет действия translate-toggle');

    // launch.js ставит env-флаг при запуске игры.
    const launch = fs.readFileSync(path.join(__dirname, '..', 'server', 'launch.js'), 'utf8');
    assert.ok(/OT_MAPPER:\s*'[^']+'/.test(launch), 'launch.js: не ставит env-флаг OT_MAPPER');

    // ---------- 5. UI: карточка «Маппер» в Настройках ----------
    const pub = path.join(__dirname, '..', 'public');
    const indexHtml = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
    assert.ok(indexHtml.includes('id="mapperTable"'), 'index.html: нет таблицы mapperTable');
    assert.ok(indexHtml.includes('id="btnMapperReset"'), 'index.html: нет кнопки сброса');
    // Карточка живёт на вкладке «Инструменты».
    const toolsTab = indexHtml.slice(indexHtml.indexOf('id="tab-tools"'), indexHtml.indexOf('id="tab-settings"'));
    assert.ok(toolsTab.includes('mapperTable') && toolsTab.includes('Маппер'), 'карточка «Маппер» не на вкладке «Инструменты»');
    // app.js: запись привязок через POST /api/mapper + запись клавиши с клавиатуры.
    assert.ok(/\/api\/mapper/.test(appJs), 'app.js: нет вызова /api/mapper');
    assert.ok(/ev\.code/.test(appJs), 'app.js: клавиша не пишется по KeyboardEvent.code');
    assert.ok(/data-map/.test(appJs), 'app.js: нет кнопок записи привязок (data-map)');
    assert.ok(/reset:\s*true/.test(appJs), 'app.js: нет сброса к дефолтам');

    console.log('mapper.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});