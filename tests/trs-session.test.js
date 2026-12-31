'use strict';
// Тесты trs.js (кэш переводов) и session.js (сессия).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TrsCache } = require('../server/trs');
const { Session } = require('../server/session');

// --- trs ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-trs-'));
const trs = new TrsCache(tmp);
const exe = 'C:\\games\\Game.exe';

assert.deepStrictEqual(trs.get(exe), {}, 'пустой кэш');
trs.put(exe, 'こんにちは', 'ja', 'ru', 'привет');
const map = trs.get(exe);
assert.strictEqual(map['こんにちは'].dst, 'привет');
assert.strictEqual(map['こんにちは'].from, 'ja');

// регистр/слэши не важны
assert.ok(trs.get('c:/games/game.exe')['こんにちは'], 'нормализация пути');

// файл читаемый JSON (это и есть смысл аналога TrsData.bin)
const files = fs.readdirSync(tmp);
assert.strictEqual(files.length, 1);
const raw = JSON.parse(fs.readFileSync(path.join(tmp, files[0]), 'utf8'));
assert.ok(raw['こんにちは'], 'содержимое — читаемый JSON');

assert.strictEqual(trs.clear(exe), true);
assert.deepStrictEqual(trs.get(exe), {});

// --- session ---
const s = new Session();
assert.strictEqual(s.status().active, false);
s.start();
assert.strictEqual(s.status().active, true);
s.record({ text: 'a', translated: 'b' });
s.record({ text: 'c', translated: 'd' });
assert.strictEqual(s.status().calling, 2);
const st = s.status();
assert.strictEqual(st.logTail[0].text, 'c', 'лог — свежий сверху');

// каг: не растёт безBound
for (let i = 0; i < 500; i++) s.record({ text: 'x' + i, translated: 'y' });
assert.ok(s.status().logTail.length <= 20, 'logTail ограничен');

s.stop();
s.record({ text: 'after stop' });
assert.strictEqual(s.status().calling, 502, 'после stop не пишем');

console.log('trs-session.test.js: ok');