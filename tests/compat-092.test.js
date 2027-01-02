'use strict';
// ============================================================
// OpenTranslator 0.92 — тесты системы проверки совместимости.
//
// Синтетические фикстуры (mkdtemp) для всех движков матрицы:
// mv, mz, rgss (XP/VX/VX Ace), renpy, nw, tauri, unity_mono,
// unity_il2cpp, godot, krkr, wolf, ue, other.
// Проверяются: checkGame (engine/status/capabilities/checks/score),
// checkEngine (gameDir/root/rgssVersion), readiness (реальный репозиторий),
// checkMatrix (счётчики по движкам/статусам), ошибки пустых/отсутствующих
// путей и CLI tools/compat-check.js (--exe, --library, --dirs, --json).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const compat = require('../server/compat.js');
const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'tools', 'compat-check.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-compat-'));
let seq = 0;

// Наличие soft-модулей 0.92 (тест динамический: модули могут появиться позже).
function moduleLoads(name) {
  const p = path.join(ROOT, 'server', name + '.js');
  if (!fs.existsSync(p)) return false;
  try { require(p); return true; } catch (e) { return false; }
}
const HAS_SAVEEDITOR = moduleLoads('saveeditor');
const HAS_TEXTHARVEST = moduleLoads('textharvest');

// Создать каталог-фикстуру: files — [[относительный путь, содержимое|null]]
// (null = пустой каталог); opts.exe — имя exe; opts.exeContent — содержимое.
function mk(name, files, opts) {
  opts = opts || {};
  const dir = path.join(tmp, name + '-' + (++seq));
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, content] of (files || [])) {
    const p = path.join(dir, rel);
    if (content === null) { fs.mkdirSync(p, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  const exeName = opts.exe || 'Game.exe';
  const exe = path.join(dir, exeName);
  if (!opts.noExe) fs.writeFileSync(exe, opts.exeContent || 'MZ');
  return { dir: dir, exe: exe };
}

// Матрица ожидаемых статусов/возможностей 0.92.
const EXPECT = {
  mv:            { status: 'supported',   name: 'RPG Maker MV',      hook: 'live',    launch: true,  translation: true,  inspector: true,  cheats: true,  saves: true,  harvest: true,  files: true, levelEditor: true },
  mz:            { status: 'supported',   name: 'RPG Maker MZ',      hook: 'live',    launch: true,  translation: true,  inspector: true,  cheats: true,  saves: true,  harvest: true,  files: true, levelEditor: true },
  rgss:          { status: 'supported',   name: 'RGSS',              hook: 'live',    launch: true,  translation: true,  inspector: true,  cheats: true,  saves: true,  harvest: true,  files: true, levelEditor: true },
  renpy:         { status: 'supported',   name: "Ren'Py",            hook: 'live',    launch: true,  translation: true,  inspector: true,  cheats: true,  saves: true,  harvest: true,  files: true, levelEditor: false },
  nw:            { status: 'supported',   name: 'NW.js',             hook: 'live',    launch: true,  translation: true,  inspector: false, cheats: false, saves: false, harvest: true,  files: true, levelEditor: false },
  unity_mono:    { status: 'partial',     name: 'Unity (Mono)',      hook: 'live',    launch: true,  translation: true,  inspector: false, cheats: false, saves: false, harvest: true,  files: true, levelEditor: false },
  unity_il2cpp:  { status: 'partial',     name: 'Unity (IL2CPP)',    hook: 'live',    launch: true,  translation: true,  inspector: false, cheats: false, saves: false, harvest: true,  files: true, levelEditor: false },
  godot:         { status: 'partial',     name: 'Godot',             hook: 'offline', launch: true,  translation: true,  inspector: false, cheats: false, saves: false, harvest: true,  files: true, levelEditor: false },
  wolf:          { status: 'partial',     name: 'Wolf RPG',          hook: 'offline', launch: true,  translation: true,  inspector: false, cheats: false, saves: false, harvest: true,  files: true, levelEditor: false },
  krkr:          { status: 'partial',     name: 'KiriKiri',          hook: 'offline', launch: true,  translation: true,  inspector: false, cheats: false, saves: false, harvest: true,  files: true, levelEditor: false },
  ue:            { status: 'partial',     name: 'Unreal Engine',     hook: 'offline', launch: true,  translation: true,  inspector: false, cheats: false, saves: false, harvest: true,  files: true, levelEditor: false },
  tauri:         { status: 'partial',     name: 'Tauri / WebView2',  hook: 'none',    launch: true,  translation: false, inspector: false, cheats: false, saves: false, harvest: false, files: true, levelEditor: false },
  other:         { status: 'unsupported', name: 'Другой/неизвестный движок', hook: 'none', launch: false, translation: false, inspector: false, cheats: false, saves: false, harvest: false, files: true, levelEditor: false }
};

// В git-чекауте сторонние рантаймы (mkxp-z, BepInEx, MelonLoader, UE4SS) не
// хранятся — они есть только в релизном пакете (docs/RUNTIME.md). Поэтому
// ожидаемый статус движков, зависящих от рантаймов, вычисляется по факту их
// наличия: локально/в пакете — supported/partial, в чистом клоне CI — с
// деградацией до partial/unsupported. Проверка самой деградации тоже полезна.
const RT_READY = compat.readiness().runtime;
const RUNTIME_MISSING = {
  rgss: !(RT_READY.mkxpZ && RT_READY.rgssLauncher),
  unity_mono: !RT_READY.bepinex,
  unity_il2cpp: !RT_READY.melonloader,
  ue: !RT_READY.ue4ss
};
if (RUNTIME_MISSING.rgss) EXPECT.rgss.status = 'partial';
if (RUNTIME_MISSING.unity_mono) EXPECT.unity_mono.status = 'unsupported';
if (RUNTIME_MISSING.unity_il2cpp) EXPECT.unity_il2cpp.status = 'unsupported';
if (RUNTIME_MISSING.ue) EXPECT.ue.status = 'unsupported';

function assertShape(r, label) {
  assert.ok(r && typeof r === 'object', label + ': отчёт не объект');
  assert.strictEqual(r.version, '0.92', label + ': version');
  assert.strictEqual(typeof r.ok, 'boolean', label + ': ok');
  assert.ok(typeof r.score === 'number' && r.score >= 0 && r.score <= 100, label + ': score 0..100, получено ' + r.score);
  assert.ok(['supported', 'partial', 'unsupported', 'error'].includes(r.status), label + ': status=' + r.status);
  assert.strictEqual(typeof r.engine, 'string', label + ': engine');
  assert.strictEqual(typeof r.engineName, 'string', label + ': engineName');
  assert.ok(r.capabilities && typeof r.capabilities === 'object', label + ': capabilities');
  assert.ok(['live', 'offline', 'none'].includes(r.capabilities.hook && r.capabilities.hook.level),
    label + ': hook.level=' + JSON.stringify(r.capabilities.hook));
  for (const k of ['launch', 'translation', 'inspector', 'cheats', 'saves', 'harvest', 'files', 'levelEditor']) {
    assert.strictEqual(typeof r.capabilities[k], 'boolean', label + ': capabilities.' + k + ' не boolean');
  }
  assert.ok(Array.isArray(r.checks) && r.checks.length > 0, label + ': checks пуст');
  for (const c of r.checks) {
    assert.strictEqual(typeof c.id, 'string', label + ': check.id');
    assert.strictEqual(typeof c.ok, 'boolean', label + ': check.ok (' + c.id + ')');
    assert.strictEqual(typeof c.required, 'boolean', label + ': check.required (' + c.id + ')');
    assert.strictEqual(typeof c.detail, 'string', label + ': check.detail (' + c.id + ')');
  }
  assert.ok(Array.isArray(r.warnings), label + ': warnings');
  assert.ok(Array.isArray(r.notes), label + ': notes');
  assert.ok(Array.isArray(r.markers), label + ': markers');
  assert.strictEqual(typeof r.root, 'string', label + ': root');
}

function verifyReport(key, r, rgssVersion) {
  assertShape(r, key);
  const exp = EXPECT[key];
  assert.strictEqual(r.engine, key, key + ': engine=' + r.engine);
  assert.strictEqual(r.status, exp.status, key + ': status=' + r.status + ', warnings=' + JSON.stringify(r.warnings));
  assert.strictEqual(r.ok, true, key + ': ok');
  assert.strictEqual(r.capabilities.hook.level, exp.hook, key + ': hook');
  for (const k of ['launch', 'translation', 'inspector', 'cheats', 'files', 'levelEditor']) {
    assert.strictEqual(r.capabilities[k], exp[k], key + ': capabilities.' + k);
  }
  assert.strictEqual(r.capabilities.saves, exp.saves && HAS_SAVEEDITOR, key + ': capabilities.saves');
  assert.strictEqual(r.capabilities.harvest, exp.harvest && HAS_TEXTHARVEST, key + ': capabilities.harvest');
  if (rgssVersion) {
    assert.strictEqual(r.rgssVersion, rgssVersion, key + ': rgssVersion');
  }
  const ids = r.checks.map(c => c.id);
  assert.strictEqual(new Set(ids).size, ids.length, key + ': дубли id проверок');
}

function runAll() {
  // --- API-контракт ---------------------------------------------------------
  assert.strictEqual(compat.VERSION, '0.92');
  assert.strictEqual(compat.ENGINES.MV, 'mv');
  assert.strictEqual(compat.ENGINES.RGSS, 'rgss');
  assert.strictEqual(compat.ENGINES.UNITY_IL2CPP, 'unity_il2cpp');
  assert.strictEqual(compat.ENGINES.TAURI, 'tauri');
  assert.strictEqual(compat.ENGINES.OTHER, 'other');
  assert.strictEqual(typeof compat.checkGame, 'function');
  assert.strictEqual(typeof compat.checkEngine, 'function');
  assert.strictEqual(typeof compat.checkMatrix, 'function');
  assert.strictEqual(typeof compat.readiness, 'function');

  // --- Фикстуры -------------------------------------------------------------
  const fx = {};
  fx.mv = mk('mv', [
    ['www/index.html', '<html><script src="js/main.js"></script></html>'],
    ['www/js/main.js', '//'],
    ['www/js/rpg_objects.js', '//'],
    ['www/data/System.json', '{}']
  ]);
  fx.mz = mk('mz', [
    ['www/index.html', '<html></html>'],
    ['www/js/main.js', '//'],
    ['www/js/rmmz_core.js', '//'],
    ['www/js/rmmz_objects.js', '//'],
    ['www/data/System.json', '{}']
  ]);
  fx.rgssXp = mk('rgss-xp', [
    ['Data/Scripts.rxdata', 'x'],
    ['Data/Map001.rxdata', 'x'],
    ['Game.ini', '[Game]\nRTP=Standard\n'],
    ['RGSS104E.dll', 'MZ']
  ]);
  fx.rgssVx = mk('rgss-vx', [
    ['Data/Scripts.rvdata', 'x'],
    ['Data/Map001.rvdata', 'x'],
    ['Game.ini', '[Game]']
  ]);
  fx.rgssVa = mk('rgss-va', [
    ['Data/Scripts.rvdata2', 'x'],
    ['Data/Map001.rvdata2', 'x'],
    ['Game.ini', '[Game]']
  ]);
  fx.renpy = mk('renpy', [
    ['game/script.rpy', 'label start:\n    return\n'],
    ['game/script.rpyc', 'x'],
    ['renpy/', null]
  ]);
  fx.nw = mk('nw', [
    ['package.json', '{"name":"nw-fixture","main":"index.html"}'],
    ['index.html', '<html></html>'],
    ['js/main.js', '//']
  ]);
  fx.unityMono = mk('unity-mono', [
    ['Game_Data/Managed/Assembly-CSharp.dll', 'MZ'],
    ['UnityPlayer.dll', 'MZ'],
    ['MonoBleedingEdge/', null]
  ]);
  fx.unityIl2cpp = mk('unity-il2cpp', [
    ['GameAssembly.dll', 'MZ'],
    ['Game_Data/il2cpp_data/Metadata/global-metadata.dat', 'META']
  ]);
  fx.godot = mk('godot', [
    ['game.pck', 'GDPC']
  ]);
  fx.krkr = mk('krkr', [
    ['data.xp3', 'XP3']
  ]);
  fx.wolf = mk('wolf', [
    ['Data.wolf', 'WOLF']
  ]);
  fx.ue = mk('ue', [
    ['Content/Paks/pak0.pak', 'PAK']
  ]);
  fx.other = mk('other', []);
  fx.tauri = mk('tauri', [
    ['package.json', '{"name":"tauri-fixture"}'],
    ['index.html', '<html></html>']
  ], { exeContent: 'MZ' + 'webview2 '.repeat(200) });

  // --- checkGame по каждому движку -----------------------------------------
  const rMv = compat.checkGame(fx.mv.exe);
  verifyReport('mv', rMv);
  assert.strictEqual(rMv.engineName, 'RPG Maker MV');
  assert.strictEqual(rMv.root, fx.mv.dir);
  assert.ok(rMv.markers.includes('www/index.html'), 'mv markers');
  assert.ok(rMv.checks.some(c => c.id === 'game.web' && c.ok === true && c.required === true));
  assert.ok(rMv.checks.some(c => c.id === 'game.data' && c.ok === true));
  assert.ok(rMv.checks.some(c => c.id === 'hook.files' && c.ok === true));
  const seCheck = rMv.checks.find(c => c.id === 'module.saveeditor');
  assert.ok(seCheck, 'mv: нет проверки module.saveeditor');
  assert.strictEqual(seCheck.required, false);
  assert.strictEqual(seCheck.ok, HAS_SAVEEDITOR);
  const thCheck = rMv.checks.find(c => c.id === 'module.textharvest');
  assert.ok(thCheck, 'mv: нет проверки module.textharvest');
  assert.strictEqual(thCheck.required, false);
  assert.strictEqual(thCheck.ok, HAS_TEXTHARVEST);

  const rMz = compat.checkGame(fx.mz.exe);
  verifyReport('mz', rMz);
  assert.strictEqual(rMz.engineName, 'RPG Maker MZ');
  assert.ok(rMz.checks.some(c => c.id === 'game.web' && c.ok === true));

  // RGSS: XP / VX / VX Ace.
  const rXp = compat.checkGame(fx.rgssXp.exe);
  verifyReport('rgss', rXp, 1);
  assert.strictEqual(rXp.engineName, 'RGSS1 (XP)');
  assert.ok(rXp.checks.some(c => c.id === 'rgss.scripts' && c.ok === true));
  const xpAuto = rXp.checks.find(c => c.id === 'rgss.autopatcher');
  assert.ok(xpAuto && xpAuto.ok === true && xpAuto.required === true, 'XP: авто-патчер обязателен');
  assert.ok(rXp.notes.some(n => /Ruby 1\.8/.test(n)), 'XP: нет примечания про авто-патчер');
  assert.strictEqual(rXp.checks.find(c => c.id === 'runtime.mkxpZ').ok, RT_READY.mkxpZ);
  assert.strictEqual(rXp.checks.find(c => c.id === 'runtime.rgssLauncher').ok, RT_READY.rgssLauncher);

  const rVx = compat.checkGame(fx.rgssVx.exe);
  verifyReport('rgss', rVx, 2);
  assert.strictEqual(rVx.engineName, 'RGSS2 (VX)');
  assert.ok(rVx.checks.some(c => c.id === 'rgss.autopatcher' && c.ok === true && c.required === true));

  const rVa = compat.checkGame(fx.rgssVa.exe);
  verifyReport('rgss', rVa, 3);
  assert.strictEqual(rVa.engineName, 'RGSS3 (VX Ace)');
  const vaAuto = rVa.checks.find(c => c.id === 'rgss.autopatcher');
  assert.ok(vaAuto && vaAuto.ok === true && vaAuto.required === false, 'VX Ace: авто-патчер не требуется');

  const rRenpy = compat.checkGame(fx.renpy.exe);
  verifyReport('renpy', rRenpy);
  assert.strictEqual(rRenpy.engineName, "Ren'Py");
  assert.ok(rRenpy.notes.some(n => /store/.test(n)), 'renpy: примечание про частичный инспектор');
  assert.ok(rRenpy.checks.some(c => c.id === 'game.scripts' && c.ok === true));

  const rNw = compat.checkGame(fx.nw.exe);
  verifyReport('nw', rNw);
  assert.strictEqual(rNw.engineName, 'NW.js');
  assert.ok(rNw.checks.some(c => c.id === 'game.package' && c.ok === true));
  assert.ok(rNw.checks.some(c => c.id === 'game.web' && c.ok === true));

  const rMono = compat.checkGame(fx.unityMono.exe);
  verifyReport('unity_mono', rMono);
  assert.ok(rMono.checks.some(c => c.id === 'game.managed' && c.ok === true));
  assert.ok(rMono.checks.some(c => c.id === 'game.assemblyCSharp' && c.ok === true));
  assert.strictEqual(rMono.checks.find(c => c.id === 'runtime.bepinex').ok, RT_READY.bepinex);

  const rIl2 = compat.checkGame(fx.unityIl2cpp.exe);
  verifyReport('unity_il2cpp', rIl2);
  assert.ok(rIl2.checks.some(c => c.id === 'game.metadata' && c.ok === true));
  assert.ok(rIl2.checks.some(c => c.id === 'game.gameAssembly' && c.ok === true));
  assert.ok(rIl2.checks.some(c => c.id === 'game.noManaged' && c.ok === true));
  assert.strictEqual(rIl2.checks.find(c => c.id === 'runtime.melonloader').ok, RT_READY.melonloader);
  const dn = rIl2.checks.find(c => c.id === 'runtime.dotnet6');
  assert.ok(dn && dn.required === false, 'IL2CPP: .NET 6 — required:false');
  assert.ok(rIl2.warnings.some(w => /Cpp2IL/.test(w)), 'IL2CPP: предупреждение Cpp2IL');

  const rGodot = compat.checkGame(fx.godot.exe);
  verifyReport('godot', rGodot);
  assert.ok(rGodot.checks.some(c => c.id === 'game.pck' && c.ok === true));
  assert.ok(rGodot.checks.some(c => c.id === 'offline.modules' && c.ok === true));

  const rKrkr = compat.checkGame(fx.krkr.exe);
  verifyReport('krkr', rKrkr);
  assert.ok(rKrkr.checks.some(c => c.id === 'game.xp3' && c.ok === true));

  const rWolf = compat.checkGame(fx.wolf.exe);
  verifyReport('wolf', rWolf);
  assert.ok(rWolf.checks.some(c => c.id === 'game.wolf' && c.ok === true));

  const rUe = compat.checkGame(fx.ue.exe);
  verifyReport('ue', rUe);
  assert.ok(rUe.checks.some(c => c.id === 'game.paks' && c.ok === true));
  assert.strictEqual(rUe.checks.find(c => c.id === 'runtime.ue4ss').ok, RT_READY.ue4ss);
  assert.ok(rUe.warnings.some(w => /UE4SS/.test(w)), 'UE: предупреждение об экспериментальности');

  const rOther = compat.checkGame(fx.other.exe);
  verifyReport('other', rOther);
  assert.ok(rOther.score < 50, 'other: низкий балл');
  assert.ok(rOther.checks.some(c => c.id === 'game.markers' && c.ok === false && c.required === false));

  const rTauri = compat.checkGame(fx.tauri.exe);
  verifyReport('tauri', rTauri);
  assert.strictEqual(rTauri.engineName, 'Tauri / WebView2');
  assert.ok(rTauri.notes.some(n => /Tauri/i.test(n)), 'tauri: примечание о классификации');
  assert.ok(rTauri.warnings.some(w => /live-хук/.test(w)), 'tauri: предупреждение о live-хуке');
  assert.ok(rTauri.score >= 0 && rTauri.score <= 100);

  // --- Ошибочные/пустые пути: без исключений -------------------------------
  const missing = path.join(tmp, 'no-such-dir', 'Game.exe');
  const rMiss = compat.checkGame(missing);
  assertShape(rMiss, 'missing');
  assert.strictEqual(rMiss.ok, false);
  assert.strictEqual(rMiss.status, 'error');
  assert.strictEqual(rMiss.engine, 'other');
  assert.strictEqual(rMiss.score, 0);
  assert.ok(rMiss.warnings.length > 0);
  assert.strictEqual(rMiss.checks[0].ok, false);
  assert.strictEqual(rMiss.capabilities.launch, false);

  let rEmpty = null;
  assert.doesNotThrow(() => { rEmpty = compat.checkGame(''); });
  assert.strictEqual(rEmpty.ok, false);
  assert.strictEqual(rEmpty.status, 'error');
  assert.doesNotThrow(() => compat.checkGame(null));
  assert.doesNotThrow(() => compat.checkGame(undefined));
  assert.strictEqual(compat.checkGame(null).status, 'error');
  assert.strictEqual(compat.checkGame(undefined).status, 'error');

  let rDir = null;
  assert.doesNotThrow(() => { rDir = compat.checkGame(tmp); });
  assert.strictEqual(rDir.ok, false);
  assert.strictEqual(rDir.status, 'error');
  assert.ok(/каталог/i.test(rDir.warnings[0]));

  // --- checkEngine ----------------------------------------------------------
  const eMv = compat.checkEngine('mv', { gameDir: fx.mv.dir });
  assertShape(eMv, 'checkEngine mv');
  assert.strictEqual(eMv.engine, 'mv');
  assert.strictEqual(eMv.status, 'supported');
  assert.strictEqual(eMv.root, fx.mv.dir);
  assert.ok(eMv.checks.some(c => c.id === 'game.web' && c.ok === true));

  const eNoDir = compat.checkEngine('mv', { gameDir: path.join(tmp, 'no-such-game-dir') });
  assertShape(eNoDir, 'checkEngine no gameDir');
  assert.notStrictEqual(eNoDir.status, 'supported');
  assert.ok(eNoDir.checks.some(c => c.id === 'game.dir' && c.ok === false && c.required === true));

  const eEmpty = compat.checkEngine('mv', { gameDir: fx.other.dir });
  assertShape(eEmpty, 'checkEngine empty gameDir');
  assert.ok(eEmpty.checks.some(c => c.id === 'game.web' && c.ok === false && c.required === true));
  assert.notStrictEqual(eEmpty.status, 'supported');

  const eXp = compat.checkEngine('rgss', { gameDir: fx.rgssXp.dir });
  assertShape(eXp, 'checkEngine rgss');
  assert.strictEqual(eXp.rgssVersion, 1);
  assert.strictEqual(eXp.engineName, 'RGSS1 (XP)');
  assert.ok(eXp.checks.some(c => c.id === 'rgss.autopatcher' && c.ok === true && c.required === true));

  const eVa = compat.checkEngine('rgss', { gameDir: fx.rgssVa.dir, rgssVersion: 3 });
  assertShape(eVa, 'checkEngine rgss VA');
  assert.strictEqual(eVa.rgssVersion, 3);
  assert.strictEqual(eVa.engineName, 'RGSS3 (VX Ace)');

  const eBad = compat.checkEngine('nonsense_engine');
  assertShape(eBad, 'checkEngine unknown');
  assert.strictEqual(eBad.ok, false);
  assert.strictEqual(eBad.status, 'error');
  assert.strictEqual(eBad.engine, 'other');
  assert.strictEqual(eBad.checks[0].id, 'engine.known');
  assert.strictEqual(eBad.checks[0].ok, false);

  let eUndef = null;
  assert.doesNotThrow(() => { eUndef = compat.checkEngine(); });
  assert.strictEqual(eUndef.ok, false);
  assert.strictEqual(eUndef.status, 'error');

  // Нестандартный root без runtime/hooks — статус деградирует, но не бросает.
  const eFakeRoot = compat.checkEngine('mv', { gameDir: fx.mv.dir, root: fx.mv.dir });
  assertShape(eFakeRoot, 'checkEngine fake root');
  assert.strictEqual(eFakeRoot.ok, true);
  assert.ok(eFakeRoot.status === 'partial' || eFakeRoot.status === 'unsupported');
  assert.ok(eFakeRoot.checks.some(c => c.id === 'hook.files' && c.ok === false));

  // --- readiness(реальный репозиторий) -------------------------------------
  const rd = compat.readiness();
  assert.strictEqual(rd.version, '0.92');
  assert.strictEqual(rd.node.version, process.versions.node);
  assert.strictEqual(rd.node.ok, true);
  assert.strictEqual(typeof rd.node.zstd, 'boolean');
  assert.strictEqual(rd.runtime.mkxpZ, RT_READY.mkxpZ, 'runtime.mkxpZ');
  assert.strictEqual(rd.runtime.rgssLauncher, RT_READY.rgssLauncher, 'runtime.rgssLauncher');
  assert.strictEqual(rd.runtime.bepinex, RT_READY.bepinex, 'runtime.bepinex');
  assert.strictEqual(rd.runtime.melonloader, RT_READY.melonloader, 'runtime.melonloader');
  assert.strictEqual(rd.runtime.ue4ss, RT_READY.ue4ss, 'runtime.ue4ss');
  assert.strictEqual(typeof rd.runtime.dotnet6, 'boolean');
  const rtAll = rd.runtime.mkxpZ && rd.runtime.rgssLauncher && rd.runtime.bepinex && rd.runtime.melonloader && rd.runtime.ue4ss;
  assert.strictEqual(rd.ok, rd.node.ok && rtAll);
  for (const h of ['mv', 'nw', 'renpy', 'rgss']) {
    assert.strictEqual(rd.hooks[h], true, 'hooks.' + h);
  }
  for (const h of ['unity', 'unityIl2cpp', 'ue']) {
    assert.strictEqual(typeof rd.hooks[h], 'boolean', 'hooks.' + h);
  }
  assert.ok(Array.isArray(rd.warnings));

  // Пустой/несуществующий root: всё false, ok:false, без исключения.
  const emptyRoot = path.join(tmp, 'empty-repo');
  fs.mkdirSync(emptyRoot, { recursive: true });
  let rdEmpty = null;
  assert.doesNotThrow(() => { rdEmpty = compat.readiness(emptyRoot); });
  assert.strictEqual(rdEmpty.ok, false);
  assert.strictEqual(rdEmpty.node.ok, true);
  assert.strictEqual(rdEmpty.runtime.mkxpZ, false);
  assert.strictEqual(rdEmpty.runtime.rgssLauncher, false);
  assert.strictEqual(rdEmpty.runtime.bepinex, false);
  assert.strictEqual(rdEmpty.runtime.melonloader, false);
  assert.strictEqual(rdEmpty.runtime.ue4ss, false);
  assert.ok(rdEmpty.warnings.length > 0);
  const rdNone = compat.readiness(path.join(tmp, 'no-such-repo-root'));
  assert.strictEqual(rdNone.ok, false);

  // --- checkMatrix ----------------------------------------------------------
  const matrixItems = [
    { exe: fx.mv.exe, name: 'MV Fixture' },
    fx.mz.exe,
    { exe: fx.rgssXp.exe, name: 'XP Fixture' },
    fx.renpy.exe,
    fx.nw.exe,
    fx.unityMono.exe,
    fx.unityIl2cpp.exe,
    fx.godot.exe,
    fx.krkr.exe,
    fx.wolf.exe,
    fx.ue.exe,
    fx.other.exe,
    fx.tauri.exe,
    missing
  ];
  const mx = compat.checkMatrix(matrixItems);
  assert.strictEqual(mx.ok, true);
  assert.strictEqual(mx.version, '0.92');
  assert.strictEqual(mx.total, matrixItems.length);
  assert.strictEqual(mx.rows.length, matrixItems.length);
  const expUnsupported = 1 + (RUNTIME_MISSING.unity_mono ? 1 : 0) + (RUNTIME_MISSING.unity_il2cpp ? 1 : 0) + (RUNTIME_MISSING.ue ? 1 : 0);
  assert.strictEqual(mx.counts.byStatus.supported, 5 - (RUNTIME_MISSING.rgss ? 1 : 0), 'supported: ' + JSON.stringify(mx.counts.byStatus));
  assert.strictEqual(mx.counts.byStatus.partial, 7 + (RUNTIME_MISSING.rgss ? 1 : 0) - (expUnsupported - 1), 'partial: ' + JSON.stringify(mx.counts.byStatus));
  assert.strictEqual(mx.counts.byStatus.unsupported, expUnsupported, 'unsupported: ' + JSON.stringify(mx.counts.byStatus));
  assert.strictEqual(mx.counts.byStatus.error, 1);
  assert.strictEqual(mx.counts.byEngine.mv, 1);
  assert.strictEqual(mx.counts.byEngine.mz, 1);
  assert.strictEqual(mx.counts.byEngine.rgss, 1);
  assert.strictEqual(mx.counts.byEngine.renpy, 1);
  assert.strictEqual(mx.counts.byEngine.nw, 1);
  assert.strictEqual(mx.counts.byEngine.unity_mono, 1);
  assert.strictEqual(mx.counts.byEngine.unity_il2cpp, 1);
  assert.strictEqual(mx.counts.byEngine.godot, 1);
  assert.strictEqual(mx.counts.byEngine.krkr, 1);
  assert.strictEqual(mx.counts.byEngine.wolf, 1);
  assert.strictEqual(mx.counts.byEngine.ue, 1);
  assert.strictEqual(mx.counts.byEngine.tauri, 1);
  assert.strictEqual(mx.counts.byEngine.other, 2); // other-фикстура + отсутствующий путь
  let sumEngine = 0;
  for (const k of Object.keys(mx.counts.byEngine)) sumEngine += mx.counts.byEngine[k];
  assert.strictEqual(sumEngine, mx.total);
  let sumStatus = 0;
  for (const k of Object.keys(mx.counts.byStatus)) sumStatus += mx.counts.byStatus[k];
  assert.strictEqual(sumStatus, mx.total);

  // По умолчанию пути в rows не включаются.
  for (const row of mx.rows) {
    assert.strictEqual(typeof row.engine, 'string');
    assert.strictEqual(typeof row.status, 'string');
    assert.strictEqual(typeof row.score, 'number');
    assert.strictEqual(typeof row.warningsCount, 'number');
    assert.ok(!Object.prototype.hasOwnProperty.call(row, 'exe'), 'rows не должен содержать exe без includePaths');
  }
  const mvRow = mx.rows.find(r => r.name === 'MV Fixture');
  assert.ok(mvRow, 'checkMatrix: нет строки MV Fixture');
  assert.strictEqual(mvRow.engine, 'mv');
  assert.strictEqual(mvRow.status, 'supported');

  const mxPaths = compat.checkMatrix(matrixItems, { includePaths: true });
  assert.strictEqual(mxPaths.total, matrixItems.length);
  for (const row of mxPaths.rows) {
    assert.strictEqual(typeof row.exe, 'string');
    assert.ok(row.exe.length > 0);
  }
  const mvPathRow = mxPaths.rows.find(r => r.name === 'MV Fixture');
  assert.strictEqual(path.resolve(mvPathRow.exe), path.resolve(fx.mv.exe));

  // Пустой/некорректный вход не бросает.
  const mxEmpty = compat.checkMatrix([]);
  assert.strictEqual(mxEmpty.ok, true);
  assert.strictEqual(mxEmpty.total, 0);
  assert.strictEqual(mxEmpty.rows.length, 0);
  let mxBad = null;
  assert.doesNotThrow(() => { mxBad = compat.checkMatrix(null); });
  assert.strictEqual(mxBad.ok, false);
  assert.strictEqual(mxBad.total, 0);
  assert.doesNotThrow(() => compat.checkMatrix([null, 42, {}, '']));

  // --- CLI: --exe + --json --------------------------------------------------
  const cliOut = path.join(tmp, 'cli-out.json');
  const r1 = spawnSync(process.execPath, [CLI, '--exe=' + fx.mv.exe, '--json=' + cliOut], { encoding: 'utf8' });
  assert.strictEqual(r1.status, 0, 'CLI --exe: код ' + r1.status + ', stderr=' + r1.stderr);
  assert.ok(r1.stdout.includes('0.92'), 'CLI: нет версии в выводе');
  assert.ok(r1.stdout.includes('mv'), 'CLI: нет движка mv в выводе');
  assert.ok(r1.stdout.includes('supported'), 'CLI: нет статуса supported в выводе');
  assert.ok(fs.existsSync(cliOut), 'CLI: JSON-файл не создан');
  const j1 = JSON.parse(fs.readFileSync(cliOut, 'utf8'));
  assert.strictEqual(j1.version, '0.92');
  assert.strictEqual(j1.total, 1);
  assert.strictEqual(j1.rows.length, 1);
  assert.strictEqual(j1.rows[0].engine, 'mv');
  assert.strictEqual(j1.rows[0].status, 'supported');
  assert.strictEqual(j1.counts.byEngine.mv, 1);
  assert.strictEqual(j1.counts.byStatus.supported, 1);
  assert.strictEqual(path.resolve(j1.rows[0].exe), path.resolve(fx.mv.exe));

  // --- CLI: --library + --json=- (JSON в stdout) ----------------------------
  const libFile = path.join(tmp, 'library.json');
  fs.writeFileSync(libFile, JSON.stringify([
    { id: 'a1', name: 'Lib MV', exe: fx.mv.exe },
    { id: 'b2', name: 'Lib Missing', exe: missing }
  ]));
  const r2 = spawnSync(process.execPath, [CLI, '--library=' + libFile, '--json=-'], { encoding: 'utf8' });
  assert.strictEqual(r2.status, 0, 'CLI --library: код ' + r2.status + ', stderr=' + r2.stderr);
  const j2 = JSON.parse(r2.stdout);
  assert.strictEqual(j2.total, 2);
  assert.ok(j2.rows.some(x => x.name === 'Lib MV' && x.engine === 'mv' && x.status === 'supported'), 'library: Lib MV');
  assert.ok(j2.rows.some(x => x.name === 'Lib Missing' && x.status === 'error'), 'library: Lib Missing');

  // --- CLI: --dirs (исключение setup/notification/crash) --------------------
  const scanRoot = path.join(tmp, 'scan-root');
  fs.mkdirSync(path.join(scanRoot, 'game-mv', 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(scanRoot, 'game-mv', 'Game.exe'), 'MZ');
  fs.writeFileSync(path.join(scanRoot, 'game-mv', 'www', 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(scanRoot, 'game-mv', 'www', 'js', 'main.js'), '//');
  fs.writeFileSync(path.join(scanRoot, 'game-mv', 'www', 'js', 'rpg_objects.js'), '//');
  fs.mkdirSync(path.join(scanRoot, 'setup-dir'), { recursive: true });
  fs.writeFileSync(path.join(scanRoot, 'setup-dir', 'setup.exe'), 'MZ');
  fs.writeFileSync(path.join(scanRoot, 'setup-dir', 'notification_helper.exe'), 'MZ');
  fs.writeFileSync(path.join(scanRoot, 'setup-dir', 'CrashReporter.exe'), 'MZ');
  const scanJson = path.join(tmp, 'scan.json');
  const r3 = spawnSync(process.execPath, [CLI, '--dirs=' + scanRoot, '--json=' + scanJson], { encoding: 'utf8' });
  assert.strictEqual(r3.status, 0, 'CLI --dirs: код ' + r3.status + ', stderr=' + r3.stderr);
  const j3 = JSON.parse(fs.readFileSync(scanJson, 'utf8'));
  assert.strictEqual(j3.total, 1, '--dirs: должен найтись один игровой exe, rows=' + JSON.stringify(j3.rows));
  assert.strictEqual(j3.rows[0].engine, 'mv');
  assert.strictEqual(j3.rows[0].status, 'supported');

  // --- CLI-хелперы ----------------------------------------------------------
  const cli = require('../tools/compat-check.js');
  assert.strictEqual(cli.isExcludedExe('setup.exe'), true);
  assert.strictEqual(cli.isExcludedExe('GameSetup.exe'), true);
  assert.strictEqual(cli.isExcludedExe('uninstall.exe'), true);
  assert.strictEqual(cli.isExcludedExe('notification_helper.exe'), true);
  assert.strictEqual(cli.isExcludedExe('CrashReporter.exe'), true);
  assert.strictEqual(cli.isExcludedExe('Game.exe'), false);
  assert.strictEqual(cli.isExcludedExe('RPG_RT.exe'), false);
  assert.strictEqual(cli.isExcludedExe('nw.exe'), false);

  // CLI без аргументов — код 2 (проверка не выполнялась), без исключений.
  const rHelp = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.strictEqual(rHelp.status, 0);
  assert.ok(/--exe=/.test(rHelp.stdout));
}

try {
  runAll();
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* занято — не критично */ }
}
console.log('compat-092: ok');
