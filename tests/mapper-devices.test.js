'use strict';
// ============================================================
//  (6c): маппер — устройства/оси/handle-конфиги.
// 1) Mapper: CRUD кнопок 0..17, осей (index+sign+threshold),
//    модификаторов (комбинации), handle-конфигов устройств.
// 2) Валидация всех новых полей.
// 3) Миграция старого плоского data/mappings.json без потерь.
// 4) API GET/POST /api/mapper: axes/addDevice/forgetDevice + overlay-toggle.
// 5) VM-прогон MV-хука: ось с гистерезисом, порог кнопки, комбинация
//    клавиш, делегирование overlay-toggle.
// 6) Статика UI: модалка «Добавить привязку», Gamepad API, устройства.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { createApp } = require('../server/index');
const mapperLib = require('../server/mapper');
const { Mapper, ACTIONS, deviceHandle } = mapperLib;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-mapper-dev-'));

// ---------- 1. Mapper: CRUD осей/кнопок/модификаторов/устройств ----------
{
  const file = path.join(tmp, 'm1.json');
  const m = new Mapper(file).load();

  // Каталог действий: overlay-toggle добавлен, var-inc — сознательно нет.
  const ids = ACTIONS.map(a => a.id);
  assert.ok(ids.includes('overlay-toggle'), 'ACTIONS: нет overlay-toggle');
  assert.ok(!ids.includes('var-inc'), 'ACTIONS: var-inc не должен добавляться (небезопасно)');

  // Кнопка 0..17 + порог аналогового триггера.
  let r = m.set('next-line', { gamepad: '17', threshold: 0.7 });
  assert.strictEqual(r.gamepad, '17');
  assert.strictEqual(r.threshold, 0.7);

  // Оси: index + sign, дефолтный порог 0.6.
  r = m.set('copy-line', { axes: [{ index: 1, sign: -1 }] });
  assert.deepStrictEqual(r.axes, [{ index: 1, sign: -1, threshold: 0.6 }]);

  // Несколько осей, явный порог, handle устройства.
  r = m.set('overlay-toggle', {
    axes: [{ index: 0, sign: 1, threshold: 0.75 }, { index: 3, sign: -1 }],
    device: 'pad-deadbeef'
  });
  assert.strictEqual(r.axes.length, 2);
  assert.strictEqual(r.axes[0].threshold, 0.75);
  assert.strictEqual(r.axes[1].threshold, 0.6);
  assert.strictEqual(r.device, 'pad-deadbeef');

  // Модификаторы: массив -> канонический порядок Ctrl/Alt/Shift/Meta.
  r = m.set('translate-toggle', { key: 'KeyK', modifiers: ['Shift', 'Ctrl'] });
  assert.strictEqual(r.key, 'KeyK');
  assert.deepStrictEqual(r.modifiers, ['Ctrl', 'Shift']);

  // Комбо-строка в key парсится в code + modifiers.
  r = m.set('translate-retry', { key: 'Alt+KeyX' });
  assert.strictEqual(r.key, 'KeyX');
  assert.deepStrictEqual(r.modifiers, ['Alt']);

  // Строка модификаторов 'Shift+Ctrl' тоже нормализуется.
  r = m.set('copy-line', { key: 'KeyC', modifiers: 'Shift+Ctrl' });
  assert.strictEqual(r.key, 'KeyC');
  assert.deepStrictEqual(r.modifiers, ['Ctrl', 'Shift']);

  // Persist: новый экземпляр видит оси/модификаторы/устройство.
  const m2 = new Mapper(file).load();
  assert.strictEqual(m2.get('next-line').gamepad, '17');
  assert.strictEqual(m2.get('next-line').threshold, 0.7);
  assert.deepStrictEqual(m2.get('copy-line').modifiers, ['Ctrl', 'Shift']);
  assert.deepStrictEqual(m2.get('overlay-toggle').axes, [
    { index: 0, sign: 1, threshold: 0.75 },
    { index: 3, sign: -1, threshold: 0.6 }
  ]);
  assert.strictEqual(m2.get('overlay-toggle').device, 'pad-deadbeef');

  // Очистка полей: axes [], modifiers [], threshold '', device ''.
  m2.set('overlay-toggle', { axes: [], device: '' });
  let cleared = m2.get('overlay-toggle');
  assert.strictEqual(cleared.axes, undefined, 'axes=[] убирает поле');
  assert.strictEqual(cleared.device, undefined, 'device="" убирает поле');
  m2.set('copy-line', { modifiers: [] });
  assert.strictEqual(m2.get('copy-line').modifiers, undefined, 'modifiers=[] убирает поле');
  assert.strictEqual(m2.get('copy-line').key, 'KeyC', 'key остаётся');
  m2.set('next-line', { threshold: '' });
  assert.strictEqual(m2.get('next-line').threshold, undefined, 'threshold="" убирает поле');

  // CRUD-удаление.
  assert.strictEqual(m2.remove('copy-line'), true);
  assert.strictEqual(m2.get('copy-line'), null);

  // Сброс возвращает дефолты привязок, но handle-конфиги не трогает.
  m2.addDevice({ id: 'Xbox 360 Controller', index: 0, buttons: 17, axes: 4 });
  m2.reset();
  assert.deepStrictEqual(m2.get('translate-toggle'), { key: 'F2', gamepad: '' });
  assert.strictEqual(m2.devicesList().length, 1, 'reset не трогает handle-конфиги');
}

// ---------- 2. Валидация ----------
{
  const m = new Mapper(path.join(tmp, 'val.json')).load();
  // Кнопки 0..17.
  assert.doesNotThrow(() => m.set('next-line', { gamepad: '0' }));
  assert.doesNotThrow(() => m.set('next-line', { gamepad: '17' }));
  assert.throws(() => m.set('next-line', { gamepad: '18' }), /0\.\.17/);
  assert.throws(() => m.set('next-line', { gamepad: '-1' }));
  assert.throws(() => m.set('next-line', { gamepad: '1.5' }));

  // Оси: index 0..15, sign ±1, дубли, порог, максимум 4, тип.
  assert.throws(() => m.set('next-line', { axes: [{ index: 16, sign: 1 }] }));
  assert.throws(() => m.set('next-line', { axes: [{ index: -1, sign: 1 }] }));
  assert.throws(() => m.set('next-line', { axes: [{ index: 0, sign: 0 }] }));
  assert.throws(() => m.set('next-line', { axes: [{ index: 0, sign: 2 }] }));
  assert.throws(() => m.set('next-line', { axes: [{ index: 0, sign: 1 }, { index: 0, sign: 1 }] }), /дубликат/);
  assert.throws(() => m.set('next-line', { axes: [{ index: 0, sign: 1, threshold: 2 }] }));
  assert.throws(() => m.set('next-line', { axes: [{ index: 0, sign: 1, threshold: 0.01 }] }));
  assert.throws(() => m.set('next-line', { axes: 'nope' }));
  assert.throws(() => m.set('next-line', { axes: [0, 1, 2, 3, 4].map(i => ({ index: i, sign: 1 })) }));

  // Порог кнопки.
  assert.throws(() => m.set('next-line', { threshold: 0.05 }));
  assert.throws(() => m.set('next-line', { threshold: 1.5 }));
  assert.throws(() => m.set('next-line', { threshold: 'abc' }));

  // Модификаторы.
  assert.throws(() => m.set('next-line', { key: 'KeyK', modifiers: ['Hyper'] }));
  assert.throws(() => m.set('next-line', { modifiers: ['Ctrl'] }), /без клавиши/);
  assert.throws(() => m.set('next-line', { key: 'Ctrl+' }));
  assert.throws(() => m.set('next-line', { key: 'Ctrl+Shift+' }));
  // Успешная комбинация для контраста.
  assert.doesNotThrow(() => m.set('next-line', { key: 'Ctrl+KeyN' }));
  assert.deepStrictEqual(m.get('next-line').modifiers, ['Ctrl']);

  // device.
  assert.throws(() => m.set('next-line', { device: 'x'.repeat(121) }));
  assert.throws(() => m.set('next-line', { device: 'bad\nhandle' }));

  // Зарезервированное имя действия.
  assert.throws(() => m.set('devices', { key: 'F1' }), /невалидное действие/);
}

// ---------- 3. Миграция старого плоского файла без потерь ----------
{
  const file = path.join(tmp, 'legacy.json');
  const legacy = {
    'translate-toggle': { key: 'F2', gamepad: '' },
    'translate-retry': { key: 'F8', gamepad: '0' },
    'next-line': { key: 'Space', gamepad: '3' },
    'copy-line': { key: '', gamepad: '' },
    // неизвестное действие + старый индекс >17
    'custom-action': { key: 'KeyQ', gamepad: '20' },
    // невалидная запись — пропускается точечно, остальное не страдает
    'broken-action': { key: 'bad key!', gamepad: '' }
  };
  fs.writeFileSync(file, JSON.stringify(legacy, null, 2));

  const m = new Mapper(file).load();
  assert.deepStrictEqual(m.get('translate-toggle'), { key: 'F2', gamepad: '' });
  assert.deepStrictEqual(m.get('translate-retry'), { key: 'F8', gamepad: '0' });
  assert.strictEqual(m.get('next-line').key, 'Space');
  assert.strictEqual(m.get('next-line').gamepad, '3');
  assert.deepStrictEqual(m.get('custom-action'), { key: 'KeyQ', gamepad: '20' }, 'неизвестное действие и legacy-индекс сохранены');
  assert.strictEqual(m.get('broken-action'), null, 'битая привязка пропущена');

  // Сохранение остаётся плоским (старые читатели видят onDisk[action].key),
  // devices-ключ не появляется, пока устройств нет.
  m.set('next-line', { key: 'Enter', modifiers: ['Ctrl'], axes: [{ index: 2, sign: 1 }] });
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(onDisk['next-line'].key, 'Enter');
  assert.deepStrictEqual(onDisk['next-line'].modifiers, ['Ctrl']);
  assert.strictEqual(onDisk['custom-action'].gamepad, '20', 'неизвестное действие пережило save');
  assert.strictEqual(onDisk.devices, undefined);

  const m2 = new Mapper(file).load();
  assert.deepStrictEqual(m2.get('next-line'), {
    key: 'Enter', gamepad: '3', modifiers: ['Ctrl'],
    axes: [{ index: 2, sign: 1, threshold: 0.6 }]
  });

  // devices в файле читаются и переживают перезагрузку.
  m2.addDevice({ id: 'Legacy Pad', index: 1, buttons: 12, axes: 2 });
  const onDisk2 = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(onDisk2.devices.length, 1);
  assert.strictEqual(onDisk2.devices[0].id, 'Legacy Pad');
  assert.ok(onDisk2.devices[0].handle.startsWith('pad-'));
  const m3 = new Mapper(file).load();
  assert.strictEqual(m3.devicesList()[0].handle, onDisk2.devices[0].handle);

  // Битые записи devices пропускаются, валидные остаются.
  const file2 = path.join(tmp, 'legacy2.json');
  fs.writeFileSync(file2, JSON.stringify({
    'next-line': { key: 'Space', gamepad: '' },
    devices: [{ id: 'Ok Pad', index: 0 }, { id: '' }, 'junk']
  }));
  const m4 = new Mapper(file2).load();
  assert.strictEqual(m4.devicesList().length, 1);
  assert.strictEqual(m4.devicesList()[0].id, 'Ok Pad');
  assert.strictEqual(m4.get('next-line').key, 'Space');
}

// ---------- 4. Handle-конфиги устройств ----------
{
  const file = path.join(tmp, 'dev.json');
  const m = new Mapper(file).load();
  const pad = { id: 'Xbox 360 Controller (XINPUT STANDARD GAMEPAD)', index: 0, buttons: 17, axes: 4 };
  const d1 = m.addDevice(pad);
  assert.strictEqual(d1.id, pad.id);
  assert.strictEqual(d1.handle, deviceHandle(pad.id));
  assert.ok(/^pad-[0-9a-f]{8}$/.test(d1.handle), 'handle формата pad-xxxxxxxx');
  assert.strictEqual(d1.buttons, 17);
  assert.strictEqual(d1.axes, 4);
  assert.ok(d1.seen > 0, 'seen-метка времени');

  // Upsert по handle: переподключение с другим index обновляет запись.
  m.addDevice({ id: pad.id, index: 2, buttons: 17, axes: 4 });
  assert.strictEqual(m.devicesList().length, 1);
  assert.strictEqual(m.devicesList()[0].index, 2);
  assert.strictEqual(m.devicesList()[0].handle, d1.handle, 'handle стабилен по id');

  // Второе устройство.
  m.addDevice({ id: 'PS4 Controller', index: 1, buttons: 18, axes: 4 });
  assert.strictEqual(m.devicesList().length, 2);

  // Привязка ссылается на handle.
  m.set('next-line', { axes: [{ index: 1, sign: -1 }], device: d1.handle });
  assert.strictEqual(m.get('next-line').device, d1.handle);

  // Валидация устройства.
  assert.throws(() => m.addDevice({ id: '', index: 0 }));
  assert.throws(() => m.addDevice({ id: 'Pad', index: 99 }));
  assert.throws(() => m.addDevice({ id: 'Pad', buttons: 999 }));

  // «Забыть устройство» по handle: запись удаляется, ссылка device снимается,
  // сами привязки остаются.
  assert.strictEqual(m.forgetDevice(d1.handle), true);
  assert.strictEqual(m.devicesList().length, 1);
  assert.strictEqual(m.get('next-line').device, undefined);
  assert.ok(m.get('next-line').axes, 'привязка осей сохраняется после забытия устройства');
  assert.strictEqual(m.forgetDevice(d1.handle), false, 'повторное забытие — false');

  // Забытие по id тоже работает.
  assert.strictEqual(m.forgetDevice('PS4 Controller'), true);
  assert.strictEqual(m.devicesList().length, 0);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(onDisk.devices, undefined, 'пустой список устройств не пишется в файл');
}

// ---------- 5. API / статика / VM ----------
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

const apiMapperFile = path.join(tmp, 'api-mappings.json');
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  mapperFile: apiMapperFile,
  publicDir: path.join(ROOT, 'public'),
  fetchImpl: async () => { throw new Error('сеть не нужна'); }
});

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // --- 5a. API: devices + axes + modifiers + overlay-toggle ---
    let g = await req(port, 'GET', '/api/mapper');
    assert.strictEqual(g.code, 200);
    assert.ok(Array.isArray(g.json.devices) && g.json.devices.length === 0, 'GET: devices — пустой массив');
    assert.ok(g.json.actions.some(a => a.id === 'overlay-toggle'), 'GET: overlay-toggle в каталоге');

    // addDevice → handle-конфиг.
    const devId = 'Xbox 360 Controller (XINPUT STANDARD GAMEPAD)';
    let r = await req(port, 'POST', '/api/mapper', {
      addDevice: { id: devId, index: 0, buttons: 17, axes: 4 }
    });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.devices.length, 1);
    const handle = r.json.devices[0].handle;
    assert.ok(/^pad-[0-9a-f]{8}$/.test(handle), 'API: handle устройства');

    // Привязка оси к действию (index+sign+threshold) + device.
    r = await req(port, 'POST', '/api/mapper', {
      action: 'next-line',
      axes: [{ index: 1, sign: -1, threshold: 0.65 }],
      device: handle
    });
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual(r.json.mappings['next-line'].axes, [{ index: 1, sign: -1, threshold: 0.65 }]);
    assert.strictEqual(r.json.mappings['next-line'].device, handle);

    // Кнопка + порог + комбинация клавиш.
    r = await req(port, 'POST', '/api/mapper', {
      action: 'copy-line', key: 'KeyC', modifiers: ['Ctrl', 'Shift'], gamepad: '17', threshold: 0.8
    });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.mappings['copy-line'].gamepad, '17');
    assert.strictEqual(r.json.mappings['copy-line'].threshold, 0.8);
    assert.deepStrictEqual(r.json.mappings['copy-line'].modifiers, ['Ctrl', 'Shift']);

    // GET подтверждает persist (ось + устройство + комбинация).
    g = await req(port, 'GET', '/api/mapper');
    assert.deepStrictEqual(g.json.mappings['next-line'].axes, [{ index: 1, sign: -1, threshold: 0.65 }]);
    assert.strictEqual(g.json.mappings['next-line'].device, handle);
    assert.deepStrictEqual(g.json.mappings['copy-line'].modifiers, ['Ctrl', 'Shift']);
    assert.strictEqual(g.json.devices[0].handle, handle);
    // На диске — плоский формат + devices.
    const onDisk = JSON.parse(fs.readFileSync(apiMapperFile, 'utf8'));
    assert.strictEqual(onDisk['next-line'].axes[0].index, 1);
    assert.strictEqual(onDisk.devices[0].handle, handle);

    // Валидация через API → 400 (не 500).
    assert.strictEqual((await req(port, 'POST', '/api/mapper', { action: 'next-line', axes: [{ index: 99, sign: 1 }] })).code, 400);
    assert.strictEqual((await req(port, 'POST', '/api/mapper', { action: 'next-line', gamepad: '18' })).code, 400);
    assert.strictEqual((await req(port, 'POST', '/api/mapper', { action: 'next-line', key: 'KeyK', modifiers: ['Hyper'] })).code, 400);
    assert.strictEqual((await req(port, 'POST', '/api/mapper', { action: 'next-line', axes: [{ index: 0, sign: 1, threshold: 2 }] })).code, 400);
    assert.strictEqual((await req(port, 'POST', '/api/mapper', { addDevice: { id: '' } })).code, 400);

    // forgetDevice: устройство забыто, ссылка device снята, axes остались.
    r = await req(port, 'POST', '/api/mapper', { forgetDevice: handle });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.devices.length, 0);
    assert.strictEqual(r.json.mappings['next-line'].device, undefined);
    assert.deepStrictEqual(r.json.mappings['next-line'].axes, [{ index: 1, sign: -1, threshold: 0.65 }]);

    // reset возвращает дефолты.
    r = await req(port, 'POST', '/api/mapper', { reset: true });
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual(r.json.mappings['next-line'], { key: '', gamepad: '' });

    // --- 5b. overlay-toggle: /api/overlay/toggle + /api/overlay/state ---
    let st = await req(port, 'GET', '/api/overlay/state');
    assert.strictEqual(st.code, 200);
    assert.strictEqual(st.json.visible, true, 'оверлей изначально видим');
    let tg = await req(port, 'POST', '/api/overlay/toggle', {});
    assert.strictEqual(tg.code, 200);
    assert.strictEqual(tg.json.visible, false, 'toggle скрыл оверлей');
    st = await req(port, 'GET', '/api/overlay/state');
    assert.strictEqual(st.json.visible, false);
    tg = await req(port, 'POST', '/api/overlay/toggle', {});
    assert.strictEqual(tg.json.visible, true, 'повторный toggle показал оверлей');

    // --- 5c. Статика: MV-хук, UI-карточка/модалка, overlay.html ---
    const mv = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
    assert.ok(/mapperAxisTick/.test(mv), 'MV-хук: нет обработки осей');
    assert.ok(/axisPrev/.test(mv), 'MV-хук: нет состояния гистерезиса осей');
    assert.ok(/threshold/.test(mv), 'MV-хук: нет порога threshold');
    assert.ok(/ev\.ctrlKey/.test(mv) && /ev\.shiftKey/.test(mv), 'MV-хук: нет модификаторов клавиш');
    assert.ok(mv.includes('overlay-toggle'), 'MV-хук: нет действия overlay-toggle');
    assert.ok(mv.includes('/api/overlay/toggle'), 'MV-хук: overlay-toggle не шлёт /api/overlay/toggle');
    assert.ok(/var-rel|rel\s*=\s*Math\.max\(0\.2/.test(mv), 'MV-хук: нет гистерезиса 0.2');

    const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    assert.ok(html.includes('id="mapperModal"'), 'index.html: нет модалки mapperModal');
    assert.ok(html.includes('id="btnMapperAdd"'), 'index.html: нет кнопки «Добавить привязку»');
    assert.ok(html.includes('id="mapperDevicesList"'), 'index.html: нет списка устройств');
    assert.ok(html.includes('mapperModalAction') && html.includes('mapperModalCapture'), 'index.html: нет полей модалки');
    assert.ok(html.includes('<th>Оси</th>'), 'index.html: таблица не показывает axes');
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    assert.ok(appJs.includes('gamepadconnected'), 'app.js: нет gamepadconnected');
    assert.ok(/navigator\.getGamepads/.test(appJs), 'app.js: нет опроса navigator.getGamepads');
    assert.ok(appJs.includes('forgetDevice'), 'app.js: нет «Забыть устройство» (forgetDevice)');
    assert.ok(appJs.includes('mapperAxesLabel'), 'app.js: нет подписи осей');
    assert.ok(appJs.includes('MAPPER_DEVICES_LS'), 'app.js: нет localStorage handle-конфигов');
    assert.ok(/axes:\s*\[/.test(appJs), 'app.js: нет привязки оси (axes)');
    const ovHtml = fs.readFileSync(path.join(ROOT, 'public', 'overlay.html'), 'utf8');
    assert.ok(ovHtml.includes('/api/overlay/state'), 'overlay.html: не опрашивает /api/overlay/state');

    // --- 5d. VM-прогон MV-хука: оси/гистерезис, порог кнопки, комбинация ---
    const vm = require('vm');
    const mvHook = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
    const calls = [];  // вызовы моста из bridgePost (child_process.execFileSync)
    const logs = [];
    const intervals = [];
    const docListeners = {};
    const gamepadState = { pads: [] };
    const mappings = {
      'overlay-toggle': {
        key: '', gamepad: '',
        axes: [{ index: 0, sign: 1, threshold: 0.6 }, { index: 0, sign: -1, threshold: 0.6 }]
      },
      'translate-toggle': { key: 'KeyK', gamepad: '', modifiers: ['Ctrl', 'Shift'] },
      'next-line': { key: '', gamepad: '7', threshold: 0.8 }
    };
    const sandbox = {
      location: { href: 'file:///game/www/index.html', search: '', pathname: '/www/index.html' },
      navigator: { getGamepads: () => gamepadState.pads },
      history: { replaceState: () => {} },
      document: {
        title: 'Тест',
        addEventListener: (name, fn) => { (docListeners[name] = docListeners[name] || []).push(fn); }
      },
      fetch: () => {},
      XMLHttpRequest: function () {
        this.open = (method, url) => { this.url = String(url); };
        this.setRequestHeader = () => {};
        this.send = () => {
          if (this.url.indexOf('/api/mapper') >= 0) {
            this.status = 200;
            this.responseText = JSON.stringify({ actions: [], mappings: mappings, devices: [] });
          } else {
            this.status = 404;
            this.responseText = '{}';
          }
        };
      },
      setInterval: (fn, ms) => { intervals.push({ fn: fn, ms: ms }); return intervals.length; },
      clearInterval: () => {},
      setTimeout: () => 0,
      console: { log: () => {} },
      require: (name) => {
        if (name === 'process') {
          return { env: { OT_GAME_EXE: 'C:\\g\\Game.exe', OT_NODE_EXE: process.execPath } };
        }
        if (name === 'fs') return { readFileSync: () => '', appendFileSync: (p, s) => logs.push(String(s)) };
        if (name === 'child_process') {
          return {
            execFileSync: (exe, args) => {
              // Автозапуск моста стучится /api/hook/ping — считаем «мост жив».
              if (String(args[2]).indexOf('/api/hook/ping') >= 0) return '1';
              calls.push({ url: String(args[2]), body: String(args[3]) });
              if (String(args[2]).indexOf('/api/overlay/toggle') >= 0) {
                return JSON.stringify({ ok: true, visible: calls.length % 2 === 1 ? false : true });
              }
              return '{}';
            }
          };
        }
        return require(name);
      }
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(mvHook, sandbox, { filename: 'ot_hook.js' });

    // Интервал опроса геймпадов — 200 мс.
    const poll = intervals.filter(i => i.ms === 200).map(i => i.fn)[0];
    assert.ok(typeof poll === 'function', 'vm: не найден интервал опроса геймпадов (200 мс)');

    const pad = { index: 0, buttons: [], axes: [0] };
    gamepadState.pads = [pad];
    poll();
    assert.strictEqual(calls.length, 0, 'ось в нейтрали — действий нет');

    // Ось 0 → +0.7: фронт overlay-toggle (index 0, sign +1).
    pad.axes = [0.7];
    poll();
    assert.strictEqual(calls.length, 1, 'ось 0 +0.7 — фронт overlay-toggle');
    assert.ok(calls[0].url.endsWith('/api/overlay/toggle'), 'overlay-toggle шлёт POST /api/overlay/toggle: ' + calls[0].url);

    // Удержание — повторного срабатывания нет.
    poll();
    assert.strictEqual(calls.length, 1, 'удержание оси — без повторов');

    // Гистерезис: 0.5 >= 0.6-0.2=0.4 — ещё удерживается, повтора нет.
    pad.axes = [0.5];
    poll();
    assert.strictEqual(calls.length, 1, 'гистерезис: 0.5 ещё удерживает');

    // Отпускание ниже 0.4.
    pad.axes = [0.3];
    poll();
    assert.strictEqual(calls.length, 1, 'отпускание — просто сброс состояния');

    // Снова за порогом — второе срабатывание.
    pad.axes = [0.65];
    poll();
    assert.strictEqual(calls.length, 2, 'после отпускания — повторный фронт');

    // Отрицательное направление (sign -1): ось 0 → -0.7.
    pad.axes = [0];
    poll();
    pad.axes = [-0.7];
    poll();
    assert.strictEqual(calls.length, 3, 'ось 0 -0.7 — фронт по sign -1');
    assert.ok(calls[2].url.endsWith('/api/overlay/toggle'));

    // Кнопка 7 с порогом 0.8: value 0.5 не срабатывает, 0.85 — срабатывает.
    pad.axes = [0];
    const btn7 = { pressed: false, value: 0 };
    pad.buttons = [0, 1, 2, 3, 4, 5, 6].map(() => ({ pressed: false, value: 0 }));
    pad.buttons.push(btn7);
    poll();
    const inputDowns = [];
    sandbox.Input = {
      _onKeyDown: function (e) { inputDowns.push(e.keyCode); },
      _onKeyUp: function () {}
    };
    btn7.value = 0.5;
    poll();
    assert.strictEqual(inputDowns.length, 0, 'кнопка 0.5 < порога 0.8 — молчит');
    btn7.value = 0.85;
    btn7.pressed = true;
    poll();
    assert.deepStrictEqual(inputDowns, [13], 'кнопка 7 (value 0.85 >= 0.8) — next-line (Enter)');
    poll();
    assert.deepStrictEqual(inputDowns, [13], 'удержание кнопки — без повторов');
    btn7.value = 0;
    btn7.pressed = false;
    poll();
    btn7.value = 0.9;
    btn7.pressed = true;
    poll();
    assert.deepStrictEqual(inputDowns, [13, 13], 'повторное нажатие — повторный фронт');

    // Клавиатура: комбинация Ctrl+Shift+K (точный набор модификаторов).
    const kd = (docListeners.keydown || [])[0];
    assert.ok(typeof kd === 'function', 'vm: нет keydown-слушателя хука');
    const countToggleKeys = () => logs.filter(l => l.includes('mapper: key KeyK -> translate-toggle')).length;
    const beforeKb = countToggleKeys();
    kd({ code: 'KeyK', ctrlKey: true, shiftKey: false });
    assert.strictEqual(countToggleKeys(), beforeKb, 'комбинация без Shift не срабатывает');
    kd({ code: 'KeyK', ctrlKey: true, shiftKey: true });
    assert.strictEqual(countToggleKeys(), beforeKb + 1, 'комбинация Ctrl+Shift+K сработала');
    assert.ok(logs.some(l => l.includes('translate-toggle -> off')), 'translate-toggle переключился');

    console.log('mapper-devices.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});
