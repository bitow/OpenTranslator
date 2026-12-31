'use strict';
// ============================================================
// Тесты экспорта текста для внешнего перевода
// (POST /api/game/export-text) — фикстуры Ren'Py / MV / Krkr.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-export-'));

// --- фикстуры игр ---
function mkGame(name, files) {
  const dir = path.join(tmp, name);
  for (const [rel, content] of files) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  fs.writeFileSync(path.join(dir, 'Game.exe'), 'MZ');
  return path.join(dir, 'Game.exe');
}
const renpyExe = mkGame('Renpy', [
  ['game/script.rpy', 'label start:\n    e "こんにちは、世界"\n    n "テストです"\n    e "Уже кириллица"\n']
]);
const mvExe = mkGame('Mv', [
  // маркеры MV/MZ: core-скрипты движка (detectEngine их требует)
  ['www/js/rmmz_objects.js', ''],
  ['www/js/rmmz_core.js', ''],
  ['www/index.html', '<html><body></body></html>'],
  ['www/data/System.json', JSON.stringify({ terms: { name: 'テスト' }, commands: ['こんにちは'] })]
]);
const ksText = '[*start]\n# タグ\n[message]\nこんにちは、世界\n[cm]\n@wait\n';
const krkrExe = mkGame('Krkr', [
  ['data/default.ks', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(ksText, 'utf16le')])]
]);
const otherExe = mkGame('Other', [['readme.txt', 'no scripts here']]);
// Tyrano/NW-игра: .ks-сценарии в data/resources/misc (detectEngine -> other).
const ksText2 = '[*start]\n[message]\nこんにちは、世界\n[cm]\n';
const tyranoExe = mkGame('Tyrano', [
  ['data/resources/misc/scene.ks', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(ksText2, 'utf16le')])]
]);

function req(port, p, method, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: p, method: method || 'GET',
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ code: res.statusCode, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  mapperFile: path.join(tmp, 'mappings.json'),
  cheatsDir: path.join(tmp, 'cheats'),
  glossaryDir: path.join(tmp, 'glossary'),
  collectionsDir: path.join(tmp, 'collections'),
  errorReportDir: path.join(tmp, 'error-reports'),
  publicDir: path.join(__dirname, '..', 'public'),
  dataRoot: tmp
});

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    const games = [
      { name: 'Renpy', exe: renpyExe, expect: ['こんにちは、世界', 'テストです'] },
      { name: 'Mv', exe: mvExe, expect: ['テスト', 'こんにちは'] },
      { name: 'Krkr', exe: krkrExe, expect: ['こんにちは、世界'] }
    ];
    const ids = {};
    for (const g of games) ids[g.name] = app.library.add({ name: g.name, exe: g.exe }).id;

    // Ren'Py: строки диалогов из .rpy
    let r = await req(port, '/api/game/export-text', 'POST', { id: ids.Renpy });
    let doc = JSON.parse(r.body.toString());
    assert.strictEqual(r.code, 200);
    assert.ok(doc.ok);
    assert.ok(doc.doc['こんにちは、世界'] === '', 'пары {оригинал: ""}');
    assert.ok(doc.doc['テストです'] !== undefined);
    assert.ok(!('Уже кириллица' in doc.doc), 'кириллица отброшена');
    assert.ok(doc.count >= 2 && doc.engine === 'renpy');
    assert.ok(fs.existsSync(doc.file), 'копия в data/exports');
    const saved = JSON.parse(fs.readFileSync(doc.file, 'utf8'));
    assert.deepStrictEqual(Object.keys(saved).sort(), Object.keys(doc.doc).sort());

    // withTranslations — подставляет текущий кэш
    app.trs.put(renpyExe, 'こんにちは、世界', 'ja', 'ru', 'Привет, мир');
    r = await req(port, '/api/game/export-text', 'POST', { id: ids.Renpy, withTranslations: true });
    doc = JSON.parse(r.body.toString());
    assert.strictEqual(doc.doc['こんにちは、世界'], 'Привет, мир');

    // MV: строки из www/data/*.json
    r = await req(port, '/api/game/export-text', 'POST', { id: ids.Mv });
    doc = JSON.parse(r.body.toString());
    assert.ok(doc.doc['こんにちは'] !== undefined && doc.doc['テスト'] !== undefined);
    assert.strictEqual(doc.engine, 'mv');

    // Krkr: .ks (UTF-16LE BOM) — строки диалога
    r = await req(port, '/api/game/export-text', 'POST', { id: ids.Krkr });
    doc = JSON.parse(r.body.toString());
    assert.ok(doc.doc['こんにちは、世界'] !== undefined);
    assert.strictEqual(doc.engine, 'krkr');

    // Tyrano/NW: .ks лежит в data/resources — фолбэк их находит.
    const tyranoId = app.library.add({ name: 'Tyrano', exe: tyranoExe }).id;
    r = await req(port, '/api/game/export-text', 'POST', { id: tyranoId });
    doc = JSON.parse(r.body.toString());
    assert.ok(doc.doc['こんにちは、世界'] !== undefined, 'фолбэк .ks вне data/');

    // Движок без экстрактора — 0 строк + подсказка
    const otherId = app.library.add({ name: 'Other', exe: otherExe }).id;
    r = await req(port, '/api/game/export-text', 'POST', { id: otherId });
    doc = JSON.parse(r.body.toString());
    assert.strictEqual(doc.count, 0);
    assert.ok(/нет экстрактора/.test(doc.note || ''));

    // Ошибки
    r = await req(port, '/api/game/export-text', 'POST', { id: 'nope' });
    assert.strictEqual(r.code, 404);
    r = await req(port, '/api/game/export-text', 'POST', {});
    assert.strictEqual(r.code, 400);

    console.log('export-text.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error('export-text.test.js FAIL:', e && e.stack || e);
    app.server.close();
    process.exitCode = 1;
  }
});
