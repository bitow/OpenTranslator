'use strict';
// Тест интеграции шва A: godotMainPackArgs + resolveLaunchTarget
// дают --main-pack=<путь> только для godot-игр с ot-tr/patch.pck.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const launch = require('../server/launch');
const gw = require('../server/godotwrite');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-godot-launch-'));

// Псевдо-godot игра: Game.exe (копия cmd.exe) + Game.pck (v2 с project.binary).
function makeGodotGame(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), path.join(dir, 'Game.exe'));
  const pck = gw.buildPckV2([
    { path: 'project.binary', data: Buffer.from('PBIN') },
    { path: 'data/a.txt', data: Buffer.from('a') },
  ], { engine: [4, 1, 4] });
  fs.writeFileSync(path.join(dir, 'Game.pck'), pck);
  return dir;
}

// 1. Не godot (нет exe+pck) => ''.
{
  const dir = path.join(tmp, 'plain');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), path.join(dir, 'Game.exe'));
  assert.strictEqual(launch.godotMainPackArgs(path.join(dir, 'Game.exe')), '', 'не godot => пусто');
}

// 2. Godot без patch.pck => ''.
{
  const dir = makeGodotGame('godot-nopatch');
  assert.strictEqual(launch.godotMainPackArgs(path.join(dir, 'Game.exe')), '', 'нет patch.pck => пусто');
  // resolveLaunchTarget тоже не добавляет аргументов.
  const t = launch.resolveLaunchTarget(path.join(dir, 'Game.exe'), tmp, '');
  assert.strictEqual(t.args, '', 'resolveLaunchTarget без patch.pck => args пустые');
  assert.strictEqual(t.exe, path.join(dir, 'Game.exe'), 'exe не подменён');
}

// 3. Godot + ot-tr/patch.pck => ' --main-pack="<путь>"'.
{
  const dir = makeGodotGame('godot-patch');
  const exe = path.join(dir, 'Game.exe');
  const patchDir = path.join(dir, 'ot-tr');
  fs.mkdirSync(patchDir, { recursive: true });
  // patch.pck = полный репак оригинала (как делает шов A).
  const orig = fs.readFileSync(path.join(dir, 'Game.pck'));
  const patched = gw.repackPck(orig, { 'data/a.txt': Buffer.from('a-ru') });
  fs.writeFileSync(path.join(patchDir, 'patch.pck'), patched);

  const args = launch.godotMainPackArgs(exe);
  assert.ok(args.includes('--main-pack'), 'есть --main-pack');
  assert.ok(args.includes('patch.pck'), 'путь к patch.pck');
  // Godot матчит токен == "--main-pack" и берёт СЛЕДУЮЩИЙ argv => два
  // отдельных токена (пробел, не '='), путь в кавычках.
  const toks = launch.parseArgs(args);
  assert.strictEqual(toks.length, 2, 'два токена');
  assert.strictEqual(toks[0], '--main-pack', 'первый токен');
  assert.ok(toks[1].endsWith(path.join('ot-tr', 'patch.pck')), 'путь к patch.pck во втором токене');
  assert.ok(fs.existsSync(toks[1]), 'файл по пути существует');

  // resolveLaunchTarget добавляет аргумент (godot не RGSS => exe не подменён).
  const t = launch.resolveLaunchTarget(exe, tmp, '');
  assert.ok(t.args.includes('--main-pack'), 'resolveLaunchTarget добавляет --main-pack');
  assert.strictEqual(t.exe, exe, 'exe не подменён (не RGSS)');
  assert.strictEqual(t.cwd, null, 'cwd не задан');
}

// 4. Patch.pck без project.binary => '' (пак не загрузится как main).
{
  const dir = makeGodotGame('godot-badpatch');
  const exe = path.join(dir, 'Game.exe');
  const patchDir = path.join(dir, 'ot-tr');
  fs.mkdirSync(patchDir, { recursive: true });
  // Пак без project.binary — невалиден для --main-pack.
  const bad = gw.buildPckV2([{ path: 'data/a.txt', data: Buffer.from('a') }], { engine: [4, 1, 4] });
  fs.writeFileSync(path.join(patchDir, 'patch.pck'), bad);
  assert.strictEqual(launch.godotMainPackArgs(exe), '', 'patch.pck без project.binary => пусто');
}

// 5. Битый patch.pck (не пак) => '' (openPck бросает => catch => '').
{
  const dir = makeGodotGame('godot-corrupt');
  const exe = path.join(dir, 'Game.exe');
  const patchDir = path.join(dir, 'ot-tr');
  fs.mkdirSync(patchDir, { recursive: true });
  fs.writeFileSync(path.join(patchDir, 'patch.pck'), Buffer.from('не пак вовсе'));
  assert.strictEqual(launch.godotMainPackArgs(exe), '', 'битый patch.pck => пусто');
}

console.log('godot-launch.test.js: OK');