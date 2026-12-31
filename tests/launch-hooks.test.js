'use strict';
// Запуск renpy-игры: хук ставится в game/, документ перевода импортируется.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-hook-'));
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
    // псевдо-renpy игра
    const gameDir = path.join(tmp, 'game-dir');
    fs.mkdirSync(path.join(gameDir, 'renpy'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'game'), { recursive: true });
    const exe = path.join(gameDir, 'Game.exe');
    fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), exe);
    fs.writeFileSync(path.join(gameDir, 'lastLoadedTrsFile'), 'ManualTransFile_TL.json', 'utf8');
    fs.writeFileSync(path.join(gameDir, 'ManualTransFile_TL.json'),
      JSON.stringify({ 'こんにちは': 'привет' }), 'utf8');

    const launch = await req(port, 'POST', '/api/launch', { exe });
    assert.strictEqual(launch.code, 200);
    assert.ok(typeof launch.json.pid === 'number');

    // хук установлен в game/
    const hookPath = path.join(gameDir, 'game', 'ot_hook.rpy');
    assert.ok(fs.existsSync(hookPath), 'хук скопирован в game/');
    const hook = fs.readFileSync(hookPath, 'utf8');
    assert.ok(hook.includes('renpy.exports'), 'хук патчит renpy.exports.say');
    assert.ok(hook.includes('ot_hook_ok.json'), 'хук пишет маркер-файл');

    // документ импортирован в кэш
    const exp = await req(port, 'GET', '/api/trs/export?exe=' + encodeURIComponent(exe));
    assert.deepStrictEqual(exp.json, { 'こんにちは': 'привет' });
    const t = await req(port, 'POST', '/api/game/translate', { text: 'こんにちは', gameExe: exe });
    assert.strictEqual(t.json.cached, true, 'перевод берётся из импортированного документа');

    // не-renpy игра: хук НЕ ставится
    const plainDir = path.join(tmp, 'plain');
    fs.mkdirSync(plainDir, { recursive: true });
    const pexe = path.join(plainDir, 'Game.exe');
    fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), pexe);
    await req(port, 'POST', '/api/launch', { exe: pexe });
    assert.ok(!fs.existsSync(path.join(plainDir, 'game', 'ot_hook.rpy')), 'не-renpy игра без хука');

    console.log('launch-hooks.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});