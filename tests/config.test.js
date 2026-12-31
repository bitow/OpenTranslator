'use strict';
// Тесты config.js: дефолты, слияние патча, round-trip файл.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Config, DEFAULTS } = require('../server/config');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-open-'));
const file = path.join(tmp, 'config.json');

// 1. Дефолты без файла
const c1 = new Config(file).load();
assert.strictEqual(c1.get('port'), DEFAULTS.port);
assert.strictEqual(c1.get('engine'), 'google');
assert.strictEqual(c1.get('engines.openai.url'), 'http://127.0.0.1:8090/v1');

// 2. Сохранение и загрузка
c1.set('engine', 'openai');
c1.set('engines.openai.model', 'test-model');
const c2 = new Config(file).load();
assert.strictEqual(c2.get('engine'), 'openai');
assert.strictEqual(c2.get('engines.openai.model'), 'test-model');
assert.strictEqual(c2.get('engines.google.url'), DEFAULTS.engines.google.url, 'слияние не должно терять соседние ключи');

// 3. mergePatch
c2.mergePatch({ toLang: 'en', engines: { openai: { apiKey: 'sk-x' } } });
const c3 = new Config(file).load();
assert.strictEqual(c3.get('toLang'), 'en');
assert.strictEqual(c3.get('engines.openai.apiKey'), 'sk-x');
assert.strictEqual(c3.get('fromLang'), DEFAULTS.fromLang);

// 4. Битый файл — не падает
fs.writeFileSync(file, '{ broken !!!', 'utf8');
const c4 = new Config(file).load();
assert.strictEqual(c4.get('port'), DEFAULTS.port);

console.log('config.test.js: ok');