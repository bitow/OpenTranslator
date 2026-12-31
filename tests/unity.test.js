'use strict';
// Тесты Unity Mono-хука: детект по фикстурам каталогов +
// установка заготовки (doorstop_config.ini + BepInEx/plugins/Plugin.cs).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { detectUnityMono } = require('../server/unity');
const { installUnityHook } = require('../server/launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-unity-'));

// Фикстура «OpenTranslator»: заготовки хука в hooks/unity/.
const OT = path.join(tmp, 'ot');
fs.mkdirSync(path.join(OT, 'hooks', 'unity'), { recursive: true });
fs.writeFileSync(path.join(OT, 'hooks', 'unity', 'doorstop_config.ini'),
  '[UnityDoorstop]\nenabled=true\ntargetAssembly=BepInEx\\core\\BepInEx.Preloader.dll\n', 'utf8');
fs.writeFileSync(path.join(OT, 'hooks', 'unity', 'Plugin.cs'), '// placeholder plugin', 'utf8');

// Создать псевдо-игру Unity Mono: <exe> + <Exe>_Data/Managed/*.dll.
function makeUnityGame(dir, exeName, opts) {
  const o = opts || {};
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, exeName + '.exe'), 'x', 'utf8');
  const dataDir = path.join(dir, (o.dataName || exeName) + '_Data');
  const managed = path.join(dataDir, 'Managed');
  fs.mkdirSync(managed, { recursive: true });
  fs.writeFileSync(path.join(managed, o.assembly === null ? 'Game.dll' : 'Assembly-CSharp.dll'), 'x', 'utf8');
  fs.writeFileSync(path.join(managed, 'mscorlib.dll'), 'x', 'utf8');
  if (o.withMonoBleedingEdge) fs.mkdirSync(path.join(dir, 'MonoBleedingEdge'), { recursive: true });
  if (o.withIl2cpp) fs.mkdirSync(path.join(dataDir, 'IL2CPP', 'Data', 'Managed', 'Metadata'), { recursive: true });
  return path.join(dir, exeName + '.exe');
}

// 1. Обычная Unity Mono-игра: детект с mainAssembly.
const g1 = path.join(tmp, 'game1');
const exe1 = makeUnityGame(g1, 'Game');
const info1 = detectUnityMono(exe1);
assert.ok(info1, 'Unity Mono детектится');
assert.strictEqual(info1.gameRoot, g1);
assert.strictEqual(info1.mainAssembly, path.join(g1, 'Game_Data', 'Managed', 'Assembly-CSharp.dll'));
assert.ok(info1.dllCount >= 2, 'dll Count >= 2');
assert.ok(info1.hasAssemblyCSharp && !info1.hasMonoBleedingEdge);

// 2. Вложенная раскладка (exe в подпапке — 19 игр из inventory): dirname покрывает.
const g2 = path.join(tmp, 'game2', 'TestGame');
const exe2 = makeUnityGame(g2, 'TestGame');
const info2 = detectUnityMono(exe2);
assert.ok(info2 && info2.gameRoot === g2, 'вложенная раскладка детектится от dirname(exe)');

// 3. Переименованный exe: launcher.exe + Game_Data (fallback по *_Data).
const g3 = path.join(tmp, 'game3');
fs.mkdirSync(g3, { recursive: true });
fs.writeFileSync(path.join(g3, 'launcher.exe'), 'x', 'utf8');
fs.mkdirSync(path.join(g3, 'Game_Data', 'Managed'), { recursive: true });
fs.writeFileSync(path.join(g3, 'Game_Data', 'Managed', 'Assembly-CSharp.dll'), 'x', 'utf8');
assert.ok(detectUnityMono(path.join(g3, 'launcher.exe')), 'fallback: любое *_Data в корне игры');

// 4. Не-Unity игра: просто exe — null.
const plain = path.join(tmp, 'plain');
fs.mkdirSync(plain, { recursive: true });
fs.writeFileSync(path.join(plain, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(detectUnityMono(path.join(plain, 'Game.exe')), null, 'обычный exe — не Unity');

// 5. MV-игра (www/js/rpg_objects.js) — не Unity.
const mv = path.join(tmp, 'mv');
fs.mkdirSync(path.join(mv, 'www', 'js'), { recursive: true });
fs.writeFileSync(path.join(mv, 'Game.exe'), 'x', 'utf8');
fs.writeFileSync(path.join(mv, 'www', 'js', 'rpg_objects.js'), '//', 'utf8');
assert.strictEqual(detectUnityMono(path.join(mv, 'Game.exe')), null, 'MV-игра — не Unity');

// 6. IL2CPP-исключение: Managed без Assembly-CSharp + папка IL2CPP + нет MonoBleedingEdge.
const g6 = path.join(tmp, 'game6');
const exe6 = makeUnityGame(g6, 'Game', { assembly: null, withIl2cpp: true });
assert.strictEqual(detectUnityMono(exe6), null, 'IL2CPP-исключение: null');

// 7. Managed без Assembly-CSharp, но с MonoBleedingEdge — всё же Mono (детект).
const g7 = path.join(tmp, 'game7');
const exe7 = makeUnityGame(g7, 'Game', { assembly: null, withMonoBleedingEdge: true });
const info7 = detectUnityMono(exe7);
assert.ok(info7 && !info7.hasAssemblyCSharp && info7.hasMonoBleedingEdge, 'MonoBleedingEdge => Mono без Assembly-CSharp');
assert.strictEqual(info7.mainAssembly, null);

// 8. Managed пустой (только не-dll) — null.
const g8 = path.join(tmp, 'game8');
fs.mkdirSync(path.join(g8, 'Game_Data', 'Managed'), { recursive: true });
fs.writeFileSync(path.join(g8, 'Game.exe'), 'x', 'utf8');
fs.writeFileSync(path.join(g8, 'Game_Data', 'Managed', 'readme.txt'), 'x', 'utf8');
assert.strictEqual(detectUnityMono(path.join(g8, 'Game.exe')), null, 'Managed без dll — null');

// 9. installUnityHook: ставит заготовку в korень игры.
const res9 = installUnityHook(exe1, OT);
assert.ok(res9, 'installUnityHook возвращает объект для Unity');
assert.ok(fs.existsSync(res9.config), 'doorstop_config.ini создан');
const cfg = fs.readFileSync(res9.config, 'utf8');
assert.ok(cfg.includes('[UnityDoorstop]') && cfg.includes('BepInEx.Preloader.dll'), 'содержимое конфига — заготовка');
assert.ok(fs.existsSync(path.join(res9.pluginsDir, 'Plugin.cs')), 'Plugin.cs скопирован в BepInEx/plugins');

// 10. Идемпотентность + чужой конфиг не затирается.
fs.writeFileSync(res9.config, '[UnityDoorstop]\nenabled=false\n', 'utf8'); // «моднутая» игра
installUnityHook(exe1, OT);
assert.strictEqual(fs.readFileSync(res9.config, 'utf8'), '[UnityDoorstop]\nenabled=false\n', 'существующий конфиг не затёрт');

// 11. Не-Unity игра: installUnityHook => null, ничего не создаёт.
const plainExe = path.join(plain, 'Game.exe');
assert.strictEqual(installUnityHook(plainExe, OT), null, 'не Unity — null');
assert.ok(!fs.existsSync(path.join(plain, 'doorstop_config.ini')), 'конфиг не создан');
assert.ok(!fs.existsSync(path.join(plain, 'BepInEx')), 'BepInEx не создан');

// 12. Граничные входы: null/пустая строка/путь без exe.
assert.strictEqual(detectUnityMono(null), null);
assert.strictEqual(detectUnityMono(''), null);
assert.strictEqual(detectUnityMono(path.join(tmp, 'no-such.exe')), null);

// 13. Интеграция: POST /api/launch ставит заготовку в псевдо-игру Unity
//    (проверяет вызов installUnityHook в server/index.js).
const { createApp } = require('../server/index');
const app = createApp({
  configFile: path.join(tmp, 'cfg.json'),
  libraryFile: path.join(tmp, 'lib.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: async () => { throw new Error('сеть не нужна'); }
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
    // псевдо-игра Unity Mono с настоящим exe (cmd.exe), чтобы спавн прошёл
    const gameDir = path.join(tmp, 'unity-api');
    fs.mkdirSync(gameDir, { recursive: true });
    const exe = path.join(gameDir, 'Game.exe');
    fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), exe);
    fs.mkdirSync(path.join(gameDir, 'Game_Data', 'Managed'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'Game_Data', 'Managed', 'Assembly-CSharp.dll'), 'x', 'utf8');

    const launch = await req(port, 'POST', '/api/launch', { exe });
    assert.strictEqual(launch.code, 200);
    assert.ok(typeof launch.json.pid === 'number');

    // заготовка хука установлена в корень игры
    assert.ok(fs.existsSync(path.join(gameDir, 'doorstop_config.ini')), 'doorstop_config.ini установлен через /api/launch');
    assert.ok(fs.readFileSync(path.join(gameDir, 'doorstop_config.ini'), 'utf8').includes('BepInEx.Preloader.dll'), 'конфиг — наша заготовка');
    assert.ok(fs.existsSync(path.join(gameDir, 'BepInEx', 'plugins', 'Plugin.cs')), 'Plugin.cs в BepInEx/plugins');

    // не-Unity игра: хук не ставится
    const plainDir = path.join(tmp, 'plain-api');
    fs.mkdirSync(plainDir, { recursive: true });
    const pexe = path.join(plainDir, 'Game.exe');
    fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), pexe);
    await req(port, 'POST', '/api/launch', { exe: pexe });
    assert.ok(!fs.existsSync(path.join(plainDir, 'doorstop_config.ini')), 'не-Unity игра без хука');

    console.log('unity.test.js: ok');
  } catch (e) {
    console.error(e);
    process.exit(1);
  } finally {
    app.server.close();
  }
});