'use strict';
if (!require('fs').existsSync(require('path').join(__dirname, '..', 'hooks/ue/ue4ss/dwmapi.dll'))) {
  console.log('ue4ss.test.js: skip (нет бинарников, см. docs/RUNTIME.md)'); process.exit(0);
}
// Тесты UE4SS-шва: установка рантайма в каталог игры
// (структура копирования) + мост-вотчер file-IPC => /api/game/translate.
// Фикстуры синтетические (zero-dep: assert/fs/http).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const ue4ss = require('../server/ue4ss');
const { packPak } = require('../server/uepakwrite');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-ue4ss-'));

async function main() {
  // --- фикстура вендор-дерева UE4SS (малая копия реальной структуры) ---
  const VENDOR = path.join(tmp, 'vendor');
  fs.mkdirSync(path.join(VENDOR, 'ue4ss', 'Mods', 'OtHook', 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(VENDOR, 'dwmapi.dll'), 'proxy-dll-fixture');
  fs.writeFileSync(path.join(VENDOR, 'ue4ss', 'UE4SS.dll'), 'ue4ss-dll-fixture');
  fs.writeFileSync(path.join(VENDOR, 'ue4ss', 'UE4SS-settings.ini'), '[General]\n');
  fs.writeFileSync(path.join(VENDOR, 'ue4ss', 'Mods', 'mods.txt'), 'ConsoleEnablerMod : 1\n');
  fs.writeFileSync(path.join(VENDOR, 'ue4ss', 'Mods', 'OtHook', 'enabled.txt'), '');
  fs.writeFileSync(path.join(VENDOR, 'ue4ss', 'Mods', 'OtHook', 'Scripts', 'main.lua'), '-- OtHook fixture\n');

  // --- псевдо-игра UE5: лаунчер + shipping-exe + Content/Paks ---
  const gameDir = path.join(tmp, 'game');
  const projDir = path.join(gameDir, 'Proj');
  const paksDir = path.join(projDir, 'Content', 'Paks');
  fs.mkdirSync(paksDir, { recursive: true });
  fs.mkdirSync(path.join(projDir, 'Binaries', 'Win64'), { recursive: true });
  fs.writeFileSync(path.join(paksDir, 'pakchunk0-Windows.pak'),
    packPak({ version: 11, entries: [{ path: 'Game/Content/Localization/Game/en/Game.locres', data: Buffer.from('locres') }] }));
  const exe = path.join(gameDir, 'Game.exe');
  fs.writeFileSync(exe, 'MZ');

  // 1. Установка рантайма в каталог shipping-exe
  const res = ue4ss.installUe4ssHook(exe, VENDOR);
  assert.ok(res, 'installUe4ssHook вернул объект');
  assert.strictEqual(res.shippingDir, path.join(projDir, 'Binaries', 'Win64'),
    'shippingDir = <proj>/Binaries/Win64');
  assert.ok(fs.existsSync(path.join(res.shippingDir, 'dwmapi.dll')), 'прокси dwmapi.dll скопирован');
  assert.ok(fs.existsSync(path.join(res.shippingDir, 'ue4ss', 'UE4SS.dll')), 'UE4SS.dll скопирован');
  assert.ok(fs.existsSync(path.join(res.shippingDir, 'ue4ss', 'UE4SS-settings.ini')), 'settings.ini скопирован');
  assert.ok(fs.existsSync(path.join(res.shippingDir, 'ue4ss', 'Mods', 'OtHook', 'Scripts', 'main.lua')),
    'Lua-мод OtHook скопирован');
  assert.ok(fs.existsSync(path.join(res.shippingDir, 'ue4ss', 'Mods', 'OtHook', 'enabled.txt')),
    'enabled.txt мода на месте');
  const modsTxt = fs.readFileSync(path.join(res.shippingDir, 'ue4ss', 'Mods', 'mods.txt'), 'utf8');
  assert.ok(/OtHook\s*:\s*1/.test(modsTxt), 'mods.txt дополнен "OtHook : 1"');
  assert.ok(res.ipcDir && fs.existsSync(res.ipcDir), 'IPC-каталог ot-tr/ue4ss создан');
  assert.strictEqual(res.ipcDir, path.join(gameDir, 'ot-tr', 'ue4ss'), 'IPC-каталог = <gameDir>/ot-tr/ue4ss');

  // идемпотентность: повторная установка не падает и не дублирует
  const res2 = ue4ss.installUe4ssHook(exe, VENDOR);
  assert.ok(res2 && res2.shippingDir === res.shippingDir, 'повторная установка идемпотентна');

  // 2. env-частка запуска
  const env = ue4ss.ue4ssEnv(exe, VENDOR);
  assert.strictEqual(env.OT_UE4SS_DIR, res.ipcDir, 'env.OT_UE4SS_DIR = ipcDir');
  assert.deepStrictEqual(ue4ss.ue4ssEnv(path.join(tmp, 'nope', 'Game.exe'), VENDOR), {},
    'не-UE игра => пустой env');

  // 3. Мост-вотчер: mock /api/game/translate + file-IPC round-trip
  const served = [];
  const srv = http.createServer((req, r2) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      served.push(body);
      let text = '';
      try { text = JSON.parse(body || '{}').text || ''; } catch (e) { /* нет */ }
      r2.setHeader('Content-Type', 'application/json');
      r2.end(JSON.stringify({ translated: '[RU] ' + text, cached: false, engine: 'test' }));
    });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const bridge = ue4ss.startUe4ssBridge(exe, port, process.pid);
  try {
    // имитация игры: HELLO + запрос перевода
    fs.appendFileSync(path.join(res.ipcDir, 'to_bridge.txt'), 'HELLO\nTR\tStart game\n');
    const deadline = Date.now() + 6000;
    let okJson = false, resLine = null;
    while (Date.now() < deadline && !resLine) {
      try {
        okJson = fs.existsSync(path.join(res.ipcDir, 'ot_hook_ok.json'));
        const t = fs.readFileSync(path.join(res.ipcDir, 'to_game.txt'), 'utf8');
        const m = t.match(/^RES\tStart game\t\[RU\] Start game\s*$/m);
        if (m) resLine = m[0];
      } catch (e) { /* файл ещё не создан */ }
      if (!resLine) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(okJson, 'HELLO от мода => ot_hook_ok.json');
    assert.ok(resLine, 'TR\\t<текст> => RES\\t<текст>\\t[RU] <текст> в to_game.txt');
    assert.ok(served.length >= 1, 'мост-вотчер дёрнул /api/game/translate');
    assert.ok(served[0].includes('Start game'), 'в запросе моста есть исходный текст');
  } finally {
    bridge.stop();
    srv.close();
  }

  // 4. Структура репозиторного вендора (то, что коммитится)
  const vendorRoot = path.join(__dirname, '..', 'hooks', 'ue', 'ue4ss');
  assert.ok(fs.existsSync(path.join(vendorRoot, 'dwmapi.dll')), 'вендор: dwmapi.dll');
  assert.ok(fs.existsSync(path.join(vendorRoot, 'ue4ss', 'UE4SS.dll')), 'вендор: ue4ss/UE4SS.dll');
  assert.ok(fs.existsSync(path.join(vendorRoot, 'ue4ss', 'Mods', 'OtHook', 'Scripts', 'main.lua')),
    'вендор: мод OtHook');
  const lua = fs.readFileSync(path.join(vendorRoot, 'ue4ss', 'Mods', 'OtHook', 'Scripts', 'main.lua'), 'utf8');
  assert.ok(/FindAllOf\("TextBlock"\)/.test(lua), 'мод обходит TextBlock');
  assert.ok(/SetText\(FText/.test(lua), 'мод вызывает SetText(FText)');
  assert.ok(/LoopAsync|ExecuteInGameThreadWithDelay/.test(lua), 'мод заводит цикл (LoopAsync/WithDelay)');
  assert.ok(/OT_UE4SS_DIR/.test(lua), 'мод читает OT_UE4SS_DIR');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ue4ss.test.js: OK');
}

main().catch((e) => { console.error('ue4ss.test.js FAIL:', e); process.exitCode = 1; });
