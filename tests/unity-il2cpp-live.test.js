'use strict';
// Тесты живого Unity IL2CPP-хука: структура копирования
// vendored-рантайма MelonLoader (дерево + прокси + мод), copy-if-missing,
// фолбэк прокси (version.dll при чужом winhttp.dll), melonloader_config.ini-мерж.
// Фикстуры — псевдо-Ot каталог с hooks/unity/melonloader/ + псевдо-игра IL2CPP.
//
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installIl2CppHook } = require('../server/launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-il2cpp-live-'));

// ---- Фикстура «OpenTranslator»: vendored-рантайм + заготовки хука ----
const OT = path.join(tmp, 'ot');
const ML = path.join(OT, 'hooks', 'unity', 'melonloader');

// Минимальное «дерево» MelonLoader: файлы-заглушки (структура как у релиза).
const ML_FILES = [
  'MelonLoader/net6/MelonLoader.dll',
  'MelonLoader/net6/MelonLoader.runtimeconfig.json',
  'MelonLoader/net6/0Harmony.dll',
  'MelonLoader/net6/Il2CppInterop.Runtime.dll',
  'MelonLoader/net6/Il2CppInterop.HarmonySupport.dll',
  'MelonLoader/Dependencies/Il2CppAssemblyGenerator/Il2CppAssemblyGenerator.dll',
  'MelonLoader/Dependencies/SupportModules/Il2Cpp.dll',
  'MelonLoader/Documentation/LICENSE.md',
  'winhttp.dll',
  'Mods/OtHook.dll',
  'Mods/README.md',
];
for (const rel of ML_FILES) {
  const p = path.join(ML, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'stub:' + rel, 'utf8');
}
fs.mkdirSync(path.join(OT, 'hooks', 'unity', 'il2cpp'), { recursive: true });
fs.writeFileSync(path.join(OT, 'hooks', 'unity', 'il2cpp', 'melonloader_config.ini'),
  '[General]\nenabled = true\nstrategy = melonloader\nbridge = http://127.0.0.1:37883\n' +
  'text_types = TMPro.TMP_Text;UnityEngine.UI.Text\n\n' +
  '[MelonLoader]\nruntime = melonloader\nproxy = winhttp.dll\ndotnet_runtime = net6.0\n', 'utf8');
fs.writeFileSync(path.join(OT, 'hooks', 'unity', 'IL2CPP-README.md'),
  '# IL2CPP-хук — стратегия MelonLoader (фикстура)', 'utf8');

// ---- Фикстура псевдо-игры IL2CPP (exe + GameAssembly + метаданные) ----
function makePe(machine) {
  const buf = Buffer.alloc(128);
  buf.write('MZ', 0, 'latin1');
  buf.writeUInt32LE(64, 0x3C);
  buf.write('PE\0\0', 64, 'latin1');
  buf.writeUInt16LE(machine, 68);
  return buf;
}
function makeIl2CppGame(dir, exeName) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, exeName + '.exe'), 'x', 'utf8');
  fs.writeFileSync(path.join(dir, 'GameAssembly.dll'), makePe(0x8664));
  const metaDir = path.join(dir, exeName + '_Data', 'il2cpp_data', 'Metadata');
  fs.mkdirSync(metaDir, { recursive: true });
  const head = Buffer.alloc(8);
  head.writeUInt32LE(0xaf1bb1fa, 0);
  head.writeUInt32LE(29, 4);
  fs.writeFileSync(path.join(metaDir, 'global-metadata.dat'), Buffer.concat([head, Buffer.alloc(64)]));
  return path.join(dir, exeName + '.exe');
}

// 1. Установка: дерево MelonLoader + прокси + мод в корне игры.
const gameDir = path.join(tmp, 'game1');
const exe1 = makeIl2CppGame(gameDir, 'Game');
const res = installIl2CppHook(exe1, OT);
assert.ok(res, 'installIl2CppHook возвращает объект для IL2CPP');
assert.strictEqual(res.gameRoot, gameDir);
assert.ok(fs.existsSync(path.join(gameDir, 'MelonLoader', 'net6', 'MelonLoader.dll')), 'ядро net6 скопировано');
assert.ok(fs.existsSync(path.join(gameDir, 'MelonLoader', 'net6', '0Harmony.dll')), '0Harmony скопирован');
assert.ok(fs.existsSync(path.join(gameDir, 'MelonLoader', 'net6', 'Il2CppInterop.Runtime.dll')), 'Il2CppInterop.Runtime скопирован');
assert.ok(fs.existsSync(path.join(gameDir, 'MelonLoader', 'Dependencies', 'Il2CppAssemblyGenerator', 'Il2CppAssemblyGenerator.dll')), 'генератор assemblies скопирован');
assert.ok(fs.existsSync(path.join(gameDir, 'MelonLoader', 'Dependencies', 'SupportModules', 'Il2Cpp.dll')), 'support-module Il2Cpp скопирован');
assert.ok(fs.existsSync(path.join(gameDir, 'MelonLoader', 'Documentation', 'LICENSE.md')), 'LICENSE Apache-2.0 на месте');
assert.ok(res.melonloaderDir === path.join(gameDir, 'MelonLoader'), 'melonloaderDir в возврате');
assert.ok(res.mlTreeCopied >= ML_FILES.length - 3, 'дерево скопировано (' + res.mlTreeCopied + ' файлов)');

// 2. Прокси winhttp.dll в корне игры (UnityPlayer.dll импортирует WINHTTP.dll).
assert.ok(res.proxy === path.join(gameDir, 'winhttp.dll'), 'прокси = winhttp.dll');
assert.ok(fs.existsSync(path.join(gameDir, 'winhttp.dll')), 'winhttp.dll на месте');

// 3. Мод: Mods/OtHook.dll + Mods/README.md.
assert.ok(res.modsDir === path.join(gameDir, 'Mods'), 'modsDir в возврате');
assert.ok(fs.existsSync(path.join(gameDir, 'Mods', 'OtHook.dll')), 'Mods/OtHook.dll установлен');
assert.strictEqual(fs.readFileSync(path.join(gameDir, 'Mods', 'OtHook.dll'), 'utf8'), 'stub:Mods/OtHook.dll', 'мод — наш артефакт');
assert.ok(fs.existsSync(path.join(gameDir, 'Mods', 'README.md')), 'Mods/README.md (заготовка) на месте');

// 4. Конфиг + README-маркер + рабочий каталог.
assert.ok(fs.existsSync(res.config), 'melonloader_config.ini создан');
assert.ok(fs.readFileSync(res.config, 'utf8').includes('strategy = melonloader'), 'конфиг — наша заготовка');
assert.ok(fs.existsSync(res.readme), 'README-маркер ot-il2cpp-hook.md создан');
assert.ok(fs.statSync(res.workspace).isDirectory(), 'рабочий каталог ot-tr/il2cpp создан');

// 5. copy-if-missing: файлы моднутой игры не затираются, наши добавляются.
const game2 = path.join(tmp, 'game2');
const exe2 = makeIl2CppGame(game2, 'Game');
const g2ml = path.join(game2, 'MelonLoader');
fs.mkdirSync(path.join(g2ml, 'net6'), { recursive: true });
fs.writeFileSync(path.join(g2ml, 'net6', 'MelonLoader.dll'), 'CHUJ-owned-runtime', 'utf8'); // чужое ядро
fs.writeFileSync(path.join(game2, 'melonloader_config.ini'), '[General]\nenabled = false\n', 'utf8'); // чужой конфиг
const res2 = installIl2CppHook(exe2, OT);
assert.strictEqual(fs.readFileSync(path.join(g2ml, 'net6', 'MelonLoader.dll'), 'utf8'), 'CHUJ-owned-runtime', 'чужое ядро не затёрто');
assert.ok(fs.existsSync(path.join(g2ml, 'net6', '0Harmony.dll')), 'наши недостающие файлы добавлены');
const cfg2 = fs.readFileSync(res2.config, 'utf8');
assert.ok(cfg2.includes('enabled = false'), 'чужое значение конфига приоритетно');
assert.ok(cfg2.includes('strategy = melonloader'), 'недостающий ключ дописан мерджем');
assert.ok(cfg2.includes('proxy = winhttp.dll'), 'секция [MelonLoader] домержена');

// 6. Прокси-фолбэк: у игры свой winhttp.dll → прокси встаёт как version.dll.
const game3 = path.join(tmp, 'game3');
const exe3 = makeIl2CppGame(game3, 'Game');
fs.writeFileSync(path.join(game3, 'winhttp.dll'), 'game-own-winhttp', 'utf8');
const res3 = installIl2CppHook(exe3, OT);
assert.strictEqual(fs.readFileSync(path.join(game3, 'winhttp.dll'), 'utf8'), 'game-own-winhttp', 'свой winhttp.dll не затёрт');
assert.ok(res3.proxy === path.join(game3, 'version.dll'), 'прокси-фолбэк = version.dll');
assert.ok(fs.existsSync(path.join(game3, 'version.dll')), 'version.dll прокси на месте');

// 7. Мод всегда свежий: старая dll в игре заменяется новой.
const game4 = path.join(tmp, 'game4');
const exe4 = makeIl2CppGame(game4, 'Game');
fs.mkdirSync(path.join(game4, 'Mods'), { recursive: true });
fs.writeFileSync(path.join(game4, 'Mods', 'OtHook.dll'), 'OLD-MOD', 'utf8');
installIl2CppHook(exe4, OT);
assert.strictEqual(fs.readFileSync(path.join(game4, 'Mods', 'OtHook.dll'), 'utf8'), 'stub:Mods/OtHook.dll', 'мод обновлён');

// 8. Идемпотентность: повторный вызов не копирует дерево заново.
const res5 = installIl2CppHook(exe4, OT);
assert.strictEqual(res5.mlTreeCopied, 0, 'повторный вызов: 0 новых файлов');
assert.ok(fs.existsSync(path.join(game4, 'Mods', 'OtHook.dll')), 'мод на месте после повтора');

// 9. Не-IL2CPP игра: null, ничего не создаётся.
const plainDir = path.join(tmp, 'plain');
fs.mkdirSync(plainDir, { recursive: true });
fs.writeFileSync(path.join(plainDir, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(installIl2CppHook(path.join(plainDir, 'Game.exe'), OT), null, 'не IL2CPP — null');
assert.ok(!fs.existsSync(path.join(plainDir, 'MelonLoader')), 'дерево не создано');
assert.ok(!fs.existsSync(path.join(plainDir, 'winhttp.dll')), 'прокси не создан');
assert.ok(!fs.existsSync(path.join(plainDir, 'Mods')), 'Mods не создан');

// 10. Идемпотентность прокси: если winhttp.dll уже наш — version.dll не плодим.
const res1b = installIl2CppHook(exe1, OT);
assert.strictEqual(res1b.proxyKind, 'winhttp.dll', 'наш прокси распознан по содержимому');
assert.ok(!fs.existsSync(path.join(gameDir, 'version.dll')), 'version.dll не создан при нашем winhttp.dll');
assert.strictEqual(res1b.modInstalled, true, 'мод установлен');
assert.ok(fs.existsSync(res1b.statusFile), 'install-status.json создан');

// 11. Оба прокси-имени заняты чужими DLL → прокси не ставится, proxyBlocked.
const game6 = path.join(tmp, 'game6');
const exe6 = makeIl2CppGame(game6, 'Game');
fs.writeFileSync(path.join(game6, 'winhttp.dll'), 'foreign-winhttp', 'utf8');
fs.writeFileSync(path.join(game6, 'version.dll'), 'foreign-version', 'utf8');
const res6 = installIl2CppHook(exe6, OT);
assert.strictEqual(res6.proxy, null, 'прокси не установлен при двух чужих DLL');
assert.deepStrictEqual(res6.proxyBlocked.slice().sort(), ['version.dll', 'winhttp.dll'], 'proxyBlocked перечисляет занятые имена');
assert.strictEqual(fs.readFileSync(path.join(game6, 'winhttp.dll'), 'utf8'), 'foreign-winhttp', 'чужой winhttp не затёрт');
assert.strictEqual(fs.readFileSync(path.join(game6, 'version.dll'), 'utf8'), 'foreign-version', 'чужой version не затёрт');
const st6 = JSON.parse(fs.readFileSync(res6.statusFile, 'utf8'));
assert.ok(st6.proxyBlocked && st6.modInstalled === true, 'install-status: proxyBlocked + мод установлен');

console.log('unity-il2cpp-live.test.js: ok');
