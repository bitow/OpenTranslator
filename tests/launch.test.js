'use strict';
// Тесты launch.js: генерация bat, parseArgs, postLaunch, portOpen.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { generateBat, parseArgs, postLaunch, portOpen } = require('../server/launch');

// 1. parseArgs
assert.deepStrictEqual(parseArgs(''), []);
assert.deepStrictEqual(parseArgs('--foo bar'), ['--foo', 'bar']);
assert.deepStrictEqual(parseArgs('"C:\\a b\\c.exe" --x'), ['C:\\a b\\c.exe', '--x']);

// 2. generateBat: файл создан, содержит нужные строки
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-bat-'));
const gameExe = path.join(tmp, 'game', 'Game.exe');
fs.mkdirSync(path.dirname(gameExe), { recursive: true });
const otDir = path.join(tmp, 'ot');
fs.mkdirSync(path.join(otDir, 'server'), { recursive: true });

const batPath = generateBat(gameExe, otDir, 37883);
assert.ok(fs.existsSync(batPath), 'bat создан');
const bat = fs.readFileSync(batPath, 'utf8');
assert.ok(bat.includes('@echo off'));
assert.ok(bat.includes('launch-hidden.js'), 'bat запускает сервер скрыто через launch-hidden.js');
{
  const hsrc = fs.readFileSync(path.join(__dirname, '..', 'tools', 'launch-hidden.js'), 'utf8');
  assert.ok(hsrc.includes("'--launch='"), 'launch-hidden передаёт --launch');
  assert.ok(hsrc.includes('windowsHide'), 'launch-hidden скрывает окно консоли');
}
assert.ok(bat.includes('Game.exe'), 'bat знает путь к игре');
assert.ok(!bat.includes('--port=') && !bat.includes('OT_PORT'), 'порт не зашит в bat (берётся из config.json)');
assert.ok(bat.includes(path.join(otDir, 'server', 'index.js')), 'bat знает путь к index.js');
assert.ok(bat.includes(process.execPath), 'bat использует текущий node');

// 3. postLaunch + portOpen против живого сервера
const srv = http.createServer((req, res) => {
  assert.strictEqual(req.url, '/api/launch');
  let acc = '';
  req.on('data', c => { acc += c; });
  req.on('end', () => {
    assert.deepStrictEqual(JSON.parse(acc), { exe: 'C:\\x.exe' });
    res.writeHead(200); res.end('{"ok":true}');
  });
});
srv.listen(0, '127.0.0.1');
srv.on('listening', async () => {
  const port = srv.address().port;
  assert.strictEqual(await portOpen(port), true, 'порт занят — true');
  assert.strictEqual(await postLaunch(port, 'C:\\x.exe'), true, 'postLaunch принял');
  assert.strictEqual(await portOpen(port + 1), false, 'свободный порт — false');
  srv.close();
  console.log('launch.test.js: ok');
});