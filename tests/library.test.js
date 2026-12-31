'use strict';
// Тесты library.js: add/get/update/remove, round-trip.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Library } = require('../server/library');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-lib-'));
const file = path.join(tmp, 'library.json');

const lib = new Library(file).load();
assert.deepStrictEqual(lib.list(), []);

const g = lib.add({ name: 'Тест', exe: 'C:\\games\\Test\\Game.exe' });
assert.ok(/^[0-9a-f]{16}$/.test(g.id), 'id — hex');
assert.strictEqual(lib.list().length, 1);
assert.strictEqual(lib.get(g.id).name, 'Тест');

lib.update(g.id, { args: '--skip-intro' });
assert.strictEqual(lib.get(g.id).args, '--skip-intro');

// round-trip
const lib2 = new Library(file).load();
assert.strictEqual(lib2.get(g.id).args, '--skip-intro');

assert.strictEqual(lib2.remove(g.id), true);
assert.strictEqual(lib2.remove(g.id), false);
assert.strictEqual(lib2.list().length, 0);

// add без exe — ошибка
assert.throws(() => lib.add({}));

console.log('library.test.js: ok');