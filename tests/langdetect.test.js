'use strict';
// ============================================================
// Тесты: детект языка игры + per-game override fromLang.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');
const { detectLangFromSample } = require('../server/langdetect');

// --- юнит: определение языка по письменностям ---
assert.strictEqual(detectLangFromSample(['こんにちは、世界']), 'ja');
assert.strictEqual(detectLangFromSample(['テストです']), 'ja');
assert.strictEqual(detectLangFromSample(['안녕하세요 세계']), 'ko');
assert.strictEqual(detectLangFromSample(['Привет, мир!']), 'ru');
assert.strictEqual(detectLangFromSample(['Hello world, this is English']), 'en');
assert.strictEqual(detectLangFromSample(['你好，世界！']), 'zh');
assert.strictEqual(detectLangFromSample([]), null);
assert.strictEqual(detectLangFromSample(['ab']), null);   // слишком мало

// --- интеграция: первая строка живого перевода ставит override ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-lang-'));
const gameDir = path.join(tmp, 'Game');
fs.mkdirSync(path.join(gameDir, 'game'), { recursive: true });
const exe = path.join(gameDir, 'Game.exe');
fs.writeFileSync(exe, 'MZ');
fs.writeFileSync(path.join(gameDir, 'game', 'script.rpy'), 'label start:\n    e "こんにちは"\n');

const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: async () => ({ ok: true, json: async () => [['Привет, мир']] })
});
app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    const g = app.library.add({ name: 'JA-фикстура', exe: exe });
    // Дефолт перевода — EN; живая JA-строка должна поставить override ja.
    app.config.set('fromLang', 'en', true);
    // первая строка живого перевода (ja) — должна поставить record.fromLang=ja
    const r = await new Promise((resolve, reject) => {
      const data = JSON.stringify({ text: 'こんにちは', gameExe: exe });
      const req = require('http').request({
        host: '127.0.0.1', port, path: '/api/game/translate', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
      });
      req.on('error', reject);
      req.write(data); req.end();
    });
    assert.ok(r.translated, 'перевод вернулся');
    const rec = app.library.get(g.id);
    // 0.93 (TR-03): одна реплика больше не сохраняет язык игры навсегда —
    // язык применён к переводу, но запись библиотеки не меняется.
    assert.strictEqual(rec.fromLang, undefined, 'одна строка не меняет fromLang игры');
    assert.ok(r.translated && r.translated !== 'こんにちは', 'строка переведена (детект ja на строку)');
    console.log('langdetect.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error('langdetect.test.js FAIL:', e && e.stack || e);
    app.server.close();
    process.exitCode = 1;
  }
});
