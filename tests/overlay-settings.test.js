'use strict';
// Тест : настройки оверлея (позиция/прозрачность/шрифт плашки).
//  1. API: GET /api/overlay/settings — дефолты из config.js.
//  2. API: POST /api/config {overlay:{...}} → settings отражают изменения.
//  3. API: клампинг значений (opacity 0..100, fontSize 8..72, position enum).
//  4. Статика: overlay.html применяет настройки (applyOverlaySettings),
//     index.html — карточка «Оверлей», app.js — fillOverlayForm + POST.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-ovs-'));
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  publicDir: path.join(__dirname, '..', 'public')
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
    // 1. Дефолты.
    let r = await req(port, 'GET', '/api/overlay/settings');
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.position, 'bottom');
    assert.strictEqual(r.json.opacity, 82);
    assert.strictEqual(r.json.fontSize, 16);

    // 2. Изменяем через POST /api/config.
    r = await req(port, 'POST', '/api/config', { overlay: { position: 'top', opacity: 40, fontSize: 28 } });
    assert.strictEqual(r.json.ok, true);
    r = await req(port, 'GET', '/api/overlay/settings');
    assert.strictEqual(r.json.position, 'top');
    assert.strictEqual(r.json.opacity, 40);
    assert.strictEqual(r.json.fontSize, 28);

    // 3. Клампинг: за границы — режем.
    r = await req(port, 'POST', '/api/config', { overlay: { position: 'middle', opacity: 500, fontSize: 2 } });
    r = await req(port, 'GET', '/api/overlay/settings');
    assert.strictEqual(r.json.position, 'bottom', 'неизвестная позиция -> bottom');
    assert.strictEqual(r.json.opacity, 100, 'opacity > 100 -> 100');
    assert.strictEqual(r.json.fontSize, 8, 'fontSize < 8 -> 8');
    r = await req(port, 'POST', '/api/config', { overlay: { opacity: -5 } });
    r = await req(port, 'GET', '/api/overlay/settings');
    assert.strictEqual(r.json.opacity, 0, 'opacity < 0 -> 0');
    // Partial-патч не затирает соседние поля (deepMerge).
    r = await req(port, 'POST', '/api/config', { overlay: { fontSize: 20 } });
    r = await req(port, 'GET', '/api/overlay/settings');
    assert.strictEqual(r.json.position, 'bottom', 'position сохранена после partial-патча');
    assert.strictEqual(r.json.fontSize, 20);

    // 4. Статика UI.
    const pub = path.join(__dirname, '..', 'public');
    const ovh = fs.readFileSync(path.join(pub, 'overlay.html'), 'utf8');
    assert.ok(ovh.includes('loadOverlaySettings'), 'overlay.html: нет loadOverlaySettings');
    assert.ok(ovh.includes('applyOverlaySettings'), 'overlay.html: нет applyOverlaySettings');
    assert.ok(ovh.includes('/api/overlay/settings'), 'overlay.html: не читает /api/overlay/settings');
    assert.ok(/alignItems/.test(ovh), 'overlay.html: не применяет позицию');
    const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
    assert.ok(html.includes('<h2>Оверлей</h2>'), 'index.html: нет карточки «Оверлей»');
    assert.ok(html.includes('id="setOverlayPosition"') && html.includes('id="setOverlayOpacity"') && html.includes('id="setOverlayFontSize"'), 'index.html: нет полей настроек');
    const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
    assert.ok(js.includes('fillOverlayForm'), 'app.js: нет fillOverlayForm');
    assert.ok(/overlay:\s*\{/.test(js), 'app.js: нет POST /api/config {overlay:{...}}');
    // config.js знает дефолты overlay.
    const cfgjs = fs.readFileSync(path.join(__dirname, '..', 'server', 'config.js'), 'utf8');
    assert.ok(/overlay:\s*\{[\s\S]*?position:\s*'bottom'/.test(cfgjs), 'config.js: нет дефолтов overlay');

    console.log('overlay-settings.test.js: ok');
    app.server.close();
    process.exit(0);
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});