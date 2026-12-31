'use strict';
if (!require('fs').existsSync(require('path').join(__dirname, '..', 'hooks/unity/bepinex/core/BepInEx.dll'))) {
  console.log('unity-bepinex.test.js: skip (нет бинарников, см. docs/RUNTIME.md)'); process.exit(0);
}
// Тесты живого Unity-хука: структура копирования BepInEx-дерева
// installUnityHook на фикстурах + целостность репозиторных артефактов
// (hooks/unity/bepinex/, hooks/unity/bin/OtHook.dll, формат конфига).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installUnityHook } = require('../server/launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-unity-bepinex-'));

// Фикстура «OpenTranslator»: полное дерево hooks/unity/ как в репозитории.
const OT = path.join(tmp, 'ot');
const HOOKS = path.join(OT, 'hooks', 'unity');
const CORE_FILES = ['BepInEx.dll', 'BepInEx.Preloader.dll', '0Harmony.dll',
  'MonoMod.RuntimeDetour.dll', 'MonoMod.Utils.dll', 'Mono.Cecil.dll'];
fs.mkdirSync(path.join(HOOKS, 'bepinex', 'core'), { recursive: true });
fs.mkdirSync(path.join(HOOKS, 'bin'), { recursive: true });
for (const f of CORE_FILES) {
  fs.writeFileSync(path.join(HOOKS, 'bepinex', 'core', f), 'dll:' + f, 'utf8');
}
// В core-копии MonoMod.Utils есть версия (как в настоящей сборке) — нужна
// для сравнения версий при разрешении конфликта Managed/MonoMod.Utils.dll.
fs.writeFileSync(path.join(HOOKS, 'bepinex', 'core', 'MonoMod.Utils.dll'),
  'dll:MonoMod.Utils 22.1.29.1', 'utf8');
fs.writeFileSync(path.join(HOOKS, 'bepinex', 'winhttp.dll'), 'proxy-winhttp', 'utf8');
fs.writeFileSync(path.join(HOOKS, 'bepinex', 'winhttp_x86.dll'), 'proxy-winhttp-x86', 'utf8');
fs.writeFileSync(path.join(HOOKS, 'bin', 'OtHook.dll'), 'plugin-dll-v1', 'utf8');
// Патчер авто-клика и legacy-загрузчик (fixture-заглушки).
fs.writeFileSync(path.join(HOOKS, 'bin', 'OtAutoPlay.dll'), 'autoplay-dll-v1', 'utf8');
fs.writeFileSync(path.join(HOOKS, 'bin', 'OtMonoBoot.dll'), 'monoboot-dll-v1', 'utf8');
fs.writeFileSync(path.join(HOOKS, 'doorstop_config.ini'),
  '[General]\nenabled = true\ntarget_assembly = BepInEx\\core\\BepInEx.Preloader.dll\n', 'utf8');
fs.writeFileSync(path.join(HOOKS, 'Plugin.cs'), '// plugin source', 'utf8');
// Не-dll файл в core — копироваться не должен (фильтр *.dll).
fs.writeFileSync(path.join(HOOKS, 'bepinex', 'core', 'readme.txt'), 'x', 'utf8');

// Псевдо-игра Unity Mono: <exe> + <Exe>_Data/Managed/Assembly-CSharp.dll.
function makeUnityGame(dir, exeName) {
  fs.mkdirSync(path.join(dir, exeName + '_Data', 'Managed'), { recursive: true });
  const exe = path.join(dir, exeName + '.exe');
  fs.writeFileSync(exe, 'x', 'utf8');
  fs.writeFileSync(path.join(dir, exeName + '_Data', 'Managed', 'Assembly-CSharp.dll'), 'x', 'utf8');
  return exe;
}

const game = path.join(tmp, 'game');
const exe = makeUnityGame(game, 'Game');

// 1. Установка: полное дерево в каталоге игры.
const res = installUnityHook(exe, OT);
assert.ok(res, 'installUnityHook вернул объект');
assert.ok(res.bepinexDir && res.winhttp, 'в результате есть bepinexDir/winhttp');
assert.strictEqual(res.gameRoot, game);
for (const f of CORE_FILES) {
  assert.ok(fs.existsSync(path.join(res.gameRoot, 'BepInEx', 'core', f)), 'core/' + f + ' скопирован');
}
assert.ok(!fs.existsSync(path.join(res.gameRoot, 'BepInEx', 'core', 'readme.txt')),
  'не-dll файлы core не копируются');
assert.ok(fs.existsSync(path.join(res.gameRoot, 'winhttp.dll')), 'прокси winhttp.dll в корне игры');
assert.strictEqual(fs.readFileSync(path.join(res.gameRoot, 'winhttp.dll'), 'utf8'), 'proxy-winhttp');
assert.ok(fs.existsSync(path.join(res.pluginsDir, 'OtHook.dll')), 'OtHook.dll в BepInEx/plugins');
assert.strictEqual(fs.readFileSync(path.join(res.pluginsDir, 'OtHook.dll'), 'utf8'), 'plugin-dll-v1');
assert.ok(fs.existsSync(path.join(res.pluginsDir, 'Plugin.cs')), 'исходник Plugin.cs в plugins');
assert.ok(fs.existsSync(res.config), 'doorstop_config.ini в корне игры');
const cfg = fs.readFileSync(res.config, 'utf8');
assert.ok(cfg.includes('[General]') && cfg.includes('target_assembly') && cfg.includes('BepInEx.Preloader.dll'),
  'конфиг — формат Doorstop 4.x ([General]/target_assembly)');

// 2. Идемпотентность: чужой BepInEx/прокси/конфиг не затираются,
//    но недостающие core-файлы докладываются.
fs.writeFileSync(path.join(res.gameRoot, 'BepInEx', 'core', 'BepInEx.dll'), 'modded-core', 'utf8');
fs.writeFileSync(path.join(res.gameRoot, 'winhttp.dll'), 'modded-proxy', 'utf8');
fs.writeFileSync(res.config, '[General]\nenabled = false\n', 'utf8');
fs.unlinkSync(path.join(res.gameRoot, 'BepInEx', 'core', '0Harmony.dll'));
installUnityHook(exe, OT);
assert.strictEqual(fs.readFileSync(path.join(res.gameRoot, 'BepInEx', 'core', 'BepInEx.dll'), 'utf8'),
  'modded-core', 'моднутый core не затёрт');
assert.strictEqual(fs.readFileSync(path.join(res.gameRoot, 'winhttp.dll'), 'utf8'), 'modded-proxy',
  'чужой прокси не затёрт');
assert.strictEqual(fs.readFileSync(res.config, 'utf8'), '[General]\nenabled = false\n',
  'чужой конфиг не затёрт');
assert.ok(fs.existsSync(path.join(res.gameRoot, 'BepInEx', 'core', '0Harmony.dll')),
  'недостающий core-файл доложен');

// 3. OtHook.dll всегда свежий (перезаписывается при каждом запуске).
fs.writeFileSync(path.join(HOOKS, 'bin', 'OtHook.dll'), 'plugin-dll-v2', 'utf8');
fs.writeFileSync(path.join(res.pluginsDir, 'OtHook.dll'), 'stale', 'utf8');
installUnityHook(exe, OT);
assert.strictEqual(fs.readFileSync(path.join(res.pluginsDir, 'OtHook.dll'), 'utf8'), 'plugin-dll-v2',
  'старый OtHook.dll перезаписан свежим');

// 4. Не-Unity игра: null, ничего не создаётся.
const plain = path.join(tmp, 'plain');
fs.mkdirSync(plain, { recursive: true });
fs.writeFileSync(path.join(plain, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(installUnityHook(path.join(plain, 'Game.exe'), OT), null, 'не Unity — null');
assert.ok(!fs.existsSync(path.join(plain, 'BepInEx')), 'BepInEx не создан');
assert.ok(!fs.existsSync(path.join(plain, 'winhttp.dll')), 'прокси не создан');
assert.ok(!fs.existsSync(path.join(plain, 'doorstop_config.ini')), 'конфиг не создан');

// 5. Репозиторные артефакты на месте (dll закоммичены в s18b).
const REPO_HOOKS = path.join(__dirname, '..', 'hooks', 'unity');
for (const f of ['bepinex/core/BepInEx.dll', 'bepinex/core/BepInEx.Preloader.dll',
  'bepinex/core/0Harmony.dll', 'bepinex/winhttp.dll', 'bin/OtHook.dll',
  'bin/OtAutoPlay.dll', 'bin/OtMonoBoot.dll']) {
  assert.ok(fs.existsSync(path.join(REPO_HOOKS, f)), 'репо: ' + f + ' существует');
}
// Бинарники патчера/legacy-загрузчика — PE (MZ) с нашим namespace.
for (const f of ['bin/OtAutoPlay.dll', 'bin/OtMonoBoot.dll']) {
  const b = fs.readFileSync(path.join(REPO_HOOKS, f));
  assert.strictEqual(b.slice(0, 2).toString('latin1'), 'MZ', f + ' — PE-сборка');
  assert.ok(b.toString('latin1').includes('OpenTranslator'), f + ': namespace OpenTranslator');
}
// Legacy-загрузчик несёт точку входа Doorstop (Start/Main) и OtHookCore.
const bootDll = fs.readFileSync(path.join(REPO_HOOKS, 'bin', 'OtMonoBoot.dll')).toString('latin1');
assert.ok(bootDll.includes('Doorstop') && bootDll.includes('Entrypoint'), 'OtMonoBoot: Doorstop.Entrypoint');
assert.ok(bootDll.includes('OtHookCore'), 'OtMonoBoot: тот же OtHookCore, что у плагина');
// OtHook.dll — PE (MZ) с namespace OpenTranslator (метаданные #Strings).
const hookDll = fs.readFileSync(path.join(REPO_HOOKS, 'bin', 'OtHook.dll'));
assert.strictEqual(hookDll.slice(0, 2).toString('latin1'), 'MZ', 'OtHook.dll — PE-сборка');
assert.ok(hookDll.toString('latin1').includes('OpenTranslator'), 'в метаданных есть namespace OpenTranslator');
// Конфиг-заготовка репозитория — формат Doorstop 4.x.
const repoCfg = fs.readFileSync(path.join(REPO_HOOKS, 'doorstop_config.ini'), 'utf8');
assert.ok(repoCfg.includes('[General]') &&
  /target_assembly\s*=\s*BepInEx\\core\\BepInEx\.Preloader\.dll/.test(repoCfg),
  'репо-конфиг — [General]/target_assembly (Doorstop 4.x)');

// 6. Конфликт Managed/MonoMod.Utils.dll: старый (19.11.5.1) из
//    XUnity.AutoTranslator standalone репака бэкапится и заменяется на
//    наш core-версией; повторный вызов бэкап не затирает.
const gameConf = path.join(tmp, 'gameConf');
const exeConf = makeUnityGame(gameConf, 'Game');
const confManaged = path.join(gameConf, 'Game_Data', 'Managed', 'MonoMod.Utils.dll');
// Псевдо-бинарник старой MonoMod.Utils 19.11.5.1 (текст версии в блобе).
fs.writeFileSync(confManaged, Buffer.from('MZ junk \x0e\x01\x00\x0919.11.5.1\x00', 'latin1'));
// Легаси-бандл того же репака: 0Harmony 1.x + MonoMod.RuntimeDetour 19.x.
const confHarmony = path.join(gameConf, 'Game_Data', 'Managed', '0Harmony.dll');
const confDetour = path.join(gameConf, 'Game_Data', 'Managed', 'MonoMod.RuntimeDetour.dll');
fs.writeFileSync(confHarmony, 'legacy-harmony', 'utf8');
fs.writeFileSync(confDetour, 'legacy-detour', 'utf8');
const resConf = installUnityHook(exeConf, OT);
assert.strictEqual(resConf.managedFixed, true, 'конфликтный Managed/MonoMod.Utils заменён');
assert.ok(fs.existsSync(confManaged + '.otbak'), 'старая Managed-копия сохранена в .otbak');
assert.strictEqual(fs.readFileSync(confManaged, 'utf8'), 'dll:MonoMod.Utils 22.1.29.1',
  'в Managed лежит наша MonoMod.Utils');
assert.ok(!fs.existsSync(confHarmony) && fs.existsSync(confHarmony + '.otbak'),
  'легаси 0Harmony убран из Managed (в .otbak)');
assert.ok(!fs.existsSync(confDetour) && fs.existsSync(confDetour + '.otbak'),
  'легаси MonoMod.RuntimeDetour убран из Managed (в .otbak)');
fs.writeFileSync(confManaged + '.otbak', 'keep-bak', 'utf8');
// Снова подсовываем старую версию + легаси-файл — .otbak не затирается,
// активная легаси-копия снова убирается.
fs.writeFileSync(confManaged, Buffer.from('MZ junk 19.11.5.1', 'latin1'));
fs.writeFileSync(confHarmony, 'legacy-harmony-2', 'utf8');
const resConf2 = installUnityHook(exeConf, OT);
assert.strictEqual(resConf2.managedFixed, true);
assert.strictEqual(fs.readFileSync(confManaged + '.otbak', 'utf8'), 'keep-bak',
  'существующий .otbak не затёрт');
assert.ok(!fs.existsSync(confHarmony), 'повторно подсунутый легаси 0Harmony убран');
assert.strictEqual(fs.readFileSync(confHarmony + '.otbak', 'utf8'), 'legacy-harmony',
  'бэкап легаси 0Harmony тоже не затёрт');
// Utils уже наш, но легаси-бандл снова подсунули — убирается и без замены Utils.
fs.writeFileSync(confHarmony, 'legacy-harmony-3', 'utf8');
const resConf3 = installUnityHook(exeConf, OT);
assert.ok(!fs.existsSync(confHarmony), 'легаси 0Harmony убран и при уже нашей Utils');
assert.strictEqual(resConf3.managedFixed, true);

// 7. Архитектура exe: для x86-игры ставится x86-прокси Doorstop,
//    для x64 — x64. Не-PE exe (фикстуры выше) получает x64 по умолчанию.
function writeFakePe(file, machine) {
  const b = Buffer.alloc(0x80);
  b.write('MZ', 0, 'latin1');
  b.writeUInt32LE(0x40, 0x3c);
  b.write('PE\0\0', 0x40, 'latin1');
  b.writeUInt16LE(machine, 0x44);
  fs.writeFileSync(file, b);
}
const gameX86 = path.join(tmp, 'gameX86');
const exeX86 = makeUnityGame(gameX86, 'GameX86');
writeFakePe(exeX86, 0x014c);
const { detectUnityMono } = require('../server/unity');
assert.strictEqual(detectUnityMono(exeX86).arch, 'x86', 'PE32 => arch x86');
const resX86 = installUnityHook(exeX86, OT);
assert.strictEqual(resX86.arch, 'x86');
assert.strictEqual(fs.readFileSync(path.join(gameX86, 'winhttp.dll'), 'utf8'), 'proxy-winhttp-x86',
  'x86-игра получает x86-прокси');
const gameX64 = path.join(tmp, 'gameX64');
const exeX64 = makeUnityGame(gameX64, 'GameX64');
writeFakePe(exeX64, 0x8664);
assert.strictEqual(detectUnityMono(exeX64).arch, 'x64', 'PE32+ => arch x64');
const resX64 = installUnityHook(exeX64, OT);
assert.strictEqual(fs.readFileSync(path.join(gameX64, 'winhttp.dll'), 'utf8'), 'proxy-winhttp',
  'x64-игра получает x64-прокси');
// Лечение прошлой установки: в x86-игре лежал наш x64-прокси -> меняется на x86.
fs.writeFileSync(path.join(gameX86, 'winhttp.dll'), 'proxy-winhttp', 'utf8');
installUnityHook(exeX86, OT);
assert.strictEqual(fs.readFileSync(path.join(gameX86, 'winhttp.dll'), 'utf8'), 'proxy-winhttp-x86',
  'наш x64-прокси в x86-игре заменён на x86');

// 8. Патчер авто-клика «Play!» (BepInEx/patchers, всегда свежий) и выбор
//    лоадера для очень старых Unity: <Exe>_Data/mainData (Unity <= 5.2) —
//    legacy-загрузчик OtMonoBoot (BepInEx-прелоадер на таких играх падает
//    в mono.dll): target_assembly -> BepInEx\core\OtMonoBoot.dll + сам DLL.
assert.ok(fs.existsSync(path.join(res.patchersDir, 'OtAutoPlay.dll')), 'OtAutoPlay.dll в BepInEx/patchers');
assert.strictEqual(fs.readFileSync(path.join(res.patchersDir, 'OtAutoPlay.dll'), 'utf8'), 'autoplay-dll-v1');
fs.writeFileSync(path.join(HOOKS, 'bin', 'OtAutoPlay.dll'), 'autoplay-dll-v2', 'utf8');
installUnityHook(exe, OT);
assert.strictEqual(fs.readFileSync(path.join(res.patchersDir, 'OtAutoPlay.dll'), 'utf8'), 'autoplay-dll-v2',
  'старый OtAutoPlay.dll перезаписан свежим');
assert.strictEqual(res.loader, 'bepinex', 'обычная игра — лоадер bepinex');

const gameLegacy = path.join(tmp, 'gameLegacy');
const exeLegacy = makeUnityGame(gameLegacy, 'Legacy');
fs.writeFileSync(path.join(gameLegacy, 'Legacy_Data', 'mainData'), 'x', 'utf8');
const resLegacy = installUnityHook(exeLegacy, OT);
assert.strictEqual(resLegacy.loader, 'monoboot', 'mainData (Unity <= 5.2) — лоадер monoboot');
const legacyCfg = fs.readFileSync(resLegacy.config, 'utf8');
assert.ok(/target_assembly\s*=\s*BepInEx\\core\\OtMonoBoot\.dll/.test(legacyCfg),
  'legacy-конфиг: target_assembly = BepInEx\\core\\OtMonoBoot.dll');
assert.ok(legacyCfg.includes('[General]'), 'legacy-конфиг — Doorstop 4.x [General]');
assert.strictEqual(fs.readFileSync(path.join(gameLegacy, 'BepInEx', 'core', 'OtMonoBoot.dll'), 'utf8'),
  'monoboot-dll-v1', 'OtMonoBoot.dll скопирован в BepInEx/core');
// Наш прежний (Preloader-)конфиг в legacy-игре переключается на OtMonoBoot.
fs.writeFileSync(resLegacy.config, fs.readFileSync(path.join(HOOKS, 'doorstop_config.ini'), 'utf8'), 'utf8');
const resLegacy2 = installUnityHook(exeLegacy, OT);
assert.ok(/target_assembly\s*=\s*BepInEx\\core\\OtMonoBoot\.dll/.test(fs.readFileSync(resLegacy2.config, 'utf8')),
  'наш Preloader-конфиг в legacy-игре переключён на OtMonoBoot');
// Чужой конфиг legacy-игры не трогаем.
fs.writeFileSync(resLegacy.config, '[General]\ntarget_assembly = MyMod.dll\n', 'utf8');
installUnityHook(exeLegacy, OT);
assert.strictEqual(fs.readFileSync(resLegacy.config, 'utf8'), '[General]\ntarget_assembly = MyMod.dll\n',
  'чужой конфиг legacy-игры не затёрт');

// Обход уже показанных текстов (строки, выставленные до Harmony-патча):
// ядро Mono-хука должно искать существующие TMP/UI.Text через FindObjectsOfType.
{
  const core = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'unity', 'OtHookCore.cs'), 'utf8');
  assert.ok(/SweepTexts\s*\(/.test(core), 'OtHookCore.cs: нет SweepTexts');
  assert.ok(/FindObjectsOfType/.test(core), 'OtHookCore.cs: нет обхода существующих текстов (FindObjectsOfType)');
  assert.ok(/_textTypeList\.Add\(t\)/.test(core), 'OtHookCore.cs: пропатченные типы не попадают в обход');
}

console.log('unity-bepinex.test.js: ok');