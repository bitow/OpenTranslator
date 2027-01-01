'use strict';
// Документы перевода: импорт ManualTransFile-стиля JSON → кэш; экспорт обратно.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-doc-'));
const mockFetch = async () => { throw new Error('сеть не нужна'); };

const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: mockFetch
});

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = require('http').request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { try { resolve({ code: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); } catch (e) { resolve({ code: res.statusCode }); } });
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
    const exe = path.join(tmp, 'Game.exe');
    // документ в стиле ManualTransFile.json
    const docPath = path.join(tmp, 'ManualTransFile_TL.json');
    fs.writeFileSync(docPath, JSON.stringify({ 'こんにちは': 'привет', 'テスト': 'тест' }), 'utf8');

    const imp = await req(port, 'POST', '/api/trs/import', { confirm: true,  exe, file: docPath });
    assert.strictEqual(imp.code, 200);
    assert.strictEqual(imp.json.imported, 2);

    // кэш отдаёт импортированное, сеть не трогает (mock бросает)
    const t = await req(port, 'POST', '/api/game/translate', { text: 'こんにちは', gameExe: exe });
    assert.strictEqual(t.json.translated, 'привет');
    assert.strictEqual(t.json.cached, true);

    // экспорт — обратно в плоский словарь
    const exp = await req(port, 'GET', '/api/trs/export?exe=' + encodeURIComponent(exe));
    assert.deepStrictEqual(exp.json, { 'こんにちは': 'привет', 'テスト': 'тест' });

    // битый файл → 400
    const bad = path.join(tmp, 'bad.json');
    fs.writeFileSync(bad, '{{{', 'utf8');
    const badRes = await req(port, 'POST', '/api/trs/import', { confirm: true,  exe, file: bad });
    assert.strictEqual(badRes.code, 400);

    console.log('trs-doc.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});