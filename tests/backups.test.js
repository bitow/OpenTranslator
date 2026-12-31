'use strict';
// Бэкап сохранений: копируется каталог Save и файлы сейвов; ретенция 5 снапшотов.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const launch = require('../server/launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-bak-'));
const g = path.join(tmp, 'game');
fs.mkdirSync(path.join(g, 'Save'), { recursive: true });
fs.writeFileSync(path.join(g, 'Save', 'Save1.lsd'), 'data1', 'utf8');
fs.writeFileSync(path.join(g, 'Save1.lsd'), 'root-save', 'utf8');
fs.writeFileSync(path.join(g, 'Game.exe'), 'x', 'utf8');

const exe = path.join(g, 'Game.exe');
const dst = launch.backupSaves(exe, tmp);
assert.ok(dst && fs.existsSync(dst), 'бэкап создан');
assert.ok(fs.existsSync(path.join(dst, 'Save', 'Save1.lsd')), 'каталог Save скопирован');
assert.ok(fs.existsSync(path.join(dst, 'Save1.lsd')), 'файл сейва скопирован');

// ретенция: 7 запусков -> 5 снапшотов
for (let i = 0; i < 6; i++) launch.backupSaves(exe, tmp);
const key = fs.readdirSync(path.join(tmp, 'data', 'backups'))[0];
assert.strictEqual(fs.readdirSync(path.join(tmp, 'data', 'backups', key)).length, 5, 'хранится 5 снапшотов');

// игра без сейвов — null
const empty = path.join(tmp, 'empty');
fs.mkdirSync(empty, { recursive: true });
fs.writeFileSync(path.join(empty, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(launch.backupSaves(path.join(empty, 'Game.exe'), tmp), null);

console.log('backups.test.js: ok');