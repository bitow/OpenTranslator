'use strict';
// ============================================================
// OpenTranslator 0.90 — единый детектор движков (server/engine.js).
//
// Фикстуры во временных каталогах на каждый движок:
//   MV/MZ (www и плоская), RGSS (rvdata2/rxdata/rvdata, Scripts.*, mkxp.json),
//   Unity Mono / IL2CPP, Ren'Py (.rpy/.rpyc), NW.js, Godot, Wolf, KiriKiri, UE.
// Проверяются приоритет при конфликтующих маркерах, безопасность на
// несуществующих/битых путях и согласованность batch.detectEngine с engine.js
// (batch намеренно свёртывает MZ в 'mv' — общая семья MV/MZ в batch-конвейере).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engine = require('../server/engine');
const batch = require('../server/batch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-engine-'));
let seq = 0;

// Создать каталог-фикстуру: files — [[относительный путь, содержимое|null]]
// (null = пустой каталог). opts.exe — имя exe (по умолчанию Game.exe),
// opts.noExe — не создавать exe.
function mk(files, opts) {
  opts = opts || {};
  const dir = path.join(tmp, 'g' + (++seq) + (opts.name ? '-' + opts.name : ''));
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, content] of files) {
    const p = path.join(dir, rel);
    if (content === null) { fs.mkdirSync(p, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  const exeName = opts.exe || 'Game.exe';
  if (!opts.noExe) {
    const exePath = path.join(dir, exeName);
    if (!fs.existsSync(exePath)) fs.writeFileSync(exePath, 'MZ');
  }
  return path.join(dir, exeName);
}

const cases = [];
function add(name, exe, expected, extra) {
  cases.push(Object.assign({ name: name, exe: exe, engine: expected }, extra || {}));
}

// --- MV / MZ ----------------------------------------------------------------
add('mv-www', mk([
  ['www/index.html', '<html><body><script src="js/main.js"></script></body></html>'],
  ['www/js/main.js', '//'],
  ['www/js/rpg_objects.js', '//']
], { name: 'mv' }), 'mv', {
  markers: ['www/index.html', 'www/js/rpg_objects.js', 'www/js/main.js'],
  confidence: 'high'
});
add('mv-flat', mk([
  ['index.html', '<html><body></body></html>'],
  ['js/main.js', '//'],
  ['js/rpg_objects.js', '//']
], { name: 'mv-flat' }), 'mv', {
  markers: ['index.html', 'js/rpg_objects.js']
});
add('mz-www', mk([
  ['www/index.html', '<html><body></body></html>'],
  ['www/js/rmmz_objects.js', '//'],
  ['www/js/rmmz_core.js', '//']
], { name: 'mz-www' }), 'mz', {
  markers: ['www/index.html', 'www/js/rmmz_core.js', 'www/js/rmmz_objects.js']
});
add('mz-flat', mk([
  ['index.html', '<html><body><script src="js/main.js"></script></body></html>'],
  ['js/main.js', '//'],
  ['js/rmmz_core.js', '//']
], { name: 'mz-flat' }), 'mz', {
  markers: ['index.html', 'js/rmmz_core.js', 'js/main.js'],
  confidence: 'high'
});

// --- RGSS: VX Ace -> XP -> VX ----------------------------------------------
add('rgss-vxace', mk([
  ['Data/Map001.rvdata2', Buffer.from([4, 8])]
], { name: 'vxace' }), 'rgss', {
  rgssVersion: 3, markers: ['Data/Map001.rvdata2'], confidence: 'high'
});
add('rgss-xp', mk([
  ['Data/Map001.rxdata', Buffer.from([4, 8])]
], { name: 'xp' }), 'rgss', {
  rgssVersion: 1, markers: ['Data/Map001.rxdata']
});
add('rgss-vx', mk([
  ['Data/Map001.rvdata', Buffer.from([4, 8])]
], { name: 'vx' }), 'rgss', {
  rgssVersion: 2, markers: ['Data/Map001.rvdata']
});
add('rgss-scripts-mkxp', mk([
  ['Data/Scripts.rvdata2', 'x'],
  ['mkxp.json', JSON.stringify({ rgssVersion: 3 })]
], { name: 'scripts-mkxp' }), 'rgss', {
  rgssVersion: 3, markers: ['Data/Scripts.rvdata2', 'mkxp.json']
});
add('rgss-mkxp-only', mk([
  ['mkxp.json', JSON.stringify({ rgssVersion: 2 })]
], { name: 'mkxp-only' }), 'rgss', {
  rgssVersion: 2, markers: ['mkxp.json'], confidence: 'medium'
});

// --- Unity Mono / IL2CPP -----------------------------------------------------
add('unity-mono', mk([
  ['Game_Data/Managed/Assembly-CSharp.dll', 'MZ'],
  ['UnityPlayer.dll', 'MZ'],
  ['MonoBleedingEdge/', null]
], { name: 'unity-mono' }), 'unity_mono', {
  markers: ['Game_Data/Managed/Assembly-CSharp.dll', 'UnityPlayer.dll', 'MonoBleedingEdge'],
  confidence: 'high'
});
add('unity-mono-player', mk([
  ['UnityPlayer.dll', 'MZ'],
  ['MonoBleedingEdge/', null]
], { name: 'unity-mono-player' }), 'unity_mono', {
  markers: ['UnityPlayer.dll', 'MonoBleedingEdge'], confidence: 'medium'
});
add('unity-il2cpp', mk([
  ['GameAssembly.dll', 'MZ'],
  ['Game_Data/il2cpp_data/Metadata/global-metadata.dat', 'meta']
], { name: 'il2cpp' }), 'unity_il2cpp', {
  markers: ['GameAssembly.dll', 'Game_Data/il2cpp_data/Metadata/global-metadata.dat']
});
add('unity-il2cpp-legacy', mk([
  ['GameAssembly.dll', 'MZ'],
  ['Game_Data/IL2CPP/Data/Managed/Metadata/global-metadata.dat', 'meta']
], { name: 'il2cpp-legacy' }), 'unity_il2cpp', {
  markers: ['GameAssembly.dll', 'Game_Data/IL2CPP/Data/Managed/Metadata/global-metadata.dat']
});
add('unity-il2cpp-packed', mk([
  ['Game_Data/il2cpp_data/Metadata/global-metadata.dat', 'meta']
], { name: 'il2cpp-packed' }), 'unity_il2cpp', {
  markers: ['Game_Data/il2cpp_data/Metadata/global-metadata.dat'], confidence: 'medium'
});
add('unity-il2cpp-ga-only', mk([
  ['GameAssembly.dll', 'MZ']
], { name: 'il2cpp-ga' }), 'unity_il2cpp', {
  markers: ['GameAssembly.dll'], confidence: 'medium'
});

// --- Ren'Py -----------------------------------------------------------------
add('renpy-dir', mk([
  ['renpy/', null]
], { name: 'renpy-dir' }), 'renpy', {
  markers: ['renpy'], confidence: 'high'
});
add('renpy-rpy', mk([
  ['game/script.rpy', 'label start:\n    return\n']
], { name: 'renpy-rpy' }), 'renpy', {
  markers: ['game/script.rpy']
});
add('renpy-rpyc', mk([
  ['game/script.rpyc', 'RENPY RPC2']
], { name: 'renpy-rpyc' }), 'renpy', {
  markers: ['game/script.rpyc']
});
add('renpy-empty-game-dir', mk([
  ['game/', null]
], { name: 'renpy-empty' }), 'other', { markers: [] });

// --- NW.js ------------------------------------------------------------------
add('nw-root', mk([
  ['package.json', '{"name":"nw","main":"index.html"}'],
  ['index.html', '<html><body></body></html>']
], { name: 'nw-root' }), 'nw', {
  markers: ['package.json', 'index.html'], confidence: 'high'
});
add('nw-www', mk([
  ['www/package.json', '{"name":"nw-www","main":"index.html"}'],
  ['www/index.html', '<html><body></body></html>']
], { name: 'nw-www' }), 'nw', {
  markers: ['www/package.json', 'www/index.html'], confidence: 'high'
});
add('nw-html-only', mk([
  ['index.html', '<html><body><div id="app"></div></body></html>']
], { name: 'nw-html' }), 'nw', {
  markers: ['index.html'], confidence: 'medium'
});

// --- Godot ------------------------------------------------------------------
add('godot', mk([
  ['game.pck', 'GDPC-fake']
], { name: 'godot' }), 'godot', {
  markers: ['game.pck', 'Game.exe'], confidence: 'high'
});

// --- Wolf -------------------------------------------------------------------
add('wolf-datawolf', mk([
  ['Data.wolf', 'DX']
], { name: 'wolf-datawolf' }), 'wolf', {
  markers: ['Data.wolf'], confidence: 'high'
});
add('wolf-datadir', mk([
  ['Data/BasicData.wolf', 'DX']
], { name: 'wolf-datadir' }), 'wolf', {
  markers: ['Data/BasicData.wolf'], confidence: 'high'
});
add('wolf-guruguru', mk([
  ['GuruguruSMF4.dll', 'MZ']
], { name: 'wolf-guruguru' }), 'wolf', {
  markers: ['GuruguruSMF4.dll'], confidence: 'medium'
});
add('wolf-gamepro', mk([
  ['Data/BasicData.wolf', 'DX']
], { name: 'wolf-gamepro', exe: 'GamePro.exe' }), 'wolf', {
  markers: ['Data/BasicData.wolf']
});

// --- KiriKiri / KAG3 --------------------------------------------------------
add('krkr-xp3', mk([
  ['data.xp3', 'XP3']
], { name: 'krkr-xp3' }), 'krkr', {
  markers: ['data.xp3'], confidence: 'high'
});
add('krkr-ks', mk([
  ['data/scenario/start.ks', '*start\nこんにちは\n']
], { name: 'krkr-ks' }), 'krkr', {
  markers: ['data/scenario/start.ks']
});

// --- Unreal -----------------------------------------------------------------
add('ue-pak', mk([
  ['Content/Paks/pakchunk0-Windows.pak', 'PAK']
], { name: 'ue-pak' }), 'ue', {
  markers: ['Content/Paks/pakchunk0-Windows.pak'], confidence: 'high'
});
add('ue-utoc', mk([
  ['Content/Paks/pakchunk0-Windows.utoc', 'UTOC']
], { name: 'ue-utoc' }), 'ue', {
  markers: ['Content/Paks/pakchunk0-Windows.utoc'], confidence: 'medium'
});

// --- other ------------------------------------------------------------------
add('other-empty', mk([], { name: 'other' }), 'other', { markers: [], confidence: 'low' });

// --- Приоритет при конфликтующих маркерах -----------------------------------
add('priority-mv-over-mz', mk([
  ['www/index.html', '<html><body></body></html>'],
  ['www/js/main.js', '//'],
  ['www/js/rpg_objects.js', '//'],
  ['www/js/rmmz_core.js', '//'],
  ['www/js/rmmz_objects.js', '//']
], { name: 'prio-mv-mz' }), 'mv', {});

add('priority-mv-over-renpy-nw', mk([
  ['www/index.html', '<html><body></body></html>'],
  ['www/js/main.js', '//'],
  ['www/js/rpg_objects.js', '//'],
  ['renpy/', null],
  ['package.json', '{}']
], { name: 'prio-mv-renpy' }), 'mv', {});

add('priority-mz-over-renpy', mk([
  ['index.html', '<html><body></body></html>'],
  ['js/rmmz_core.js', '//'],
  ['renpy/', null]
], { name: 'prio-mz-renpy' }), 'mz', {});

add('priority-rgss-over-renpy', mk([
  ['Data/Map001.rvdata2', 'x'],
  ['game/script.rpy', 'label start:\n    return\n']
], { name: 'prio-rgss-renpy' }), 'rgss', { rgssVersion: 3 });

add('priority-unity-mono-over-renpy', mk([
  ['Game_Data/Managed/Assembly-CSharp.dll', 'MZ'],
  ['renpy/', null]
], { name: 'prio-unity-renpy' }), 'unity_mono', {});

// GameAssembly.dll исключает Mono -> IL2CPP (даже если есть Assembly-CSharp.dll).
add('priority-il2cpp-over-mono-ga', mk([
  ['GameAssembly.dll', 'MZ'],
  ['UnityPlayer.dll', 'MZ'],
  ['Game_Data/Managed/Assembly-CSharp.dll', 'MZ'],
  ['Game_Data/il2cpp_data/Metadata/global-metadata.dat', 'meta']
], { name: 'prio-il2cpp-mono' }), 'unity_il2cpp', {});

add('priority-renpy-over-nw', mk([
  ['renpy/', null],
  ['package.json', '{}'],
  ['index.html', '<html><body></body></html>']
], { name: 'prio-renpy-nw' }), 'renpy', {});

add('priority-nw-over-godot', mk([
  ['index.html', '<html><body></body></html>'],
  ['game.pck', 'GDPC-fake']
], { name: 'prio-nw-godot' }), 'nw', {});

add('priority-godot-over-wolf', mk([
  ['game.pck', 'GDPC-fake'],
  ['Data.wolf', 'DX']
], { name: 'prio-godot-wolf' }), 'godot', {});

add('priority-wolf-over-krkr', mk([
  ['Data.wolf', 'DX'],
  ['data.xp3', 'XP3']
], { name: 'prio-wolf-krkr' }), 'wolf', {});

add('priority-krkr-over-ue', mk([
  ['data.xp3', 'XP3'],
  ['Content/Paks/pakchunk0-Windows.pak', 'PAK']
], { name: 'prio-krkr-ue' }), 'krkr', {});

// ------------------------------------------------------------
// Прогон проверок по всем фикстурам.
// ------------------------------------------------------------
try {
  const VALID_CONF = ['high', 'medium', 'low'];
  for (const c of cases) {
    const info = engine.detectEngineInfo(c.exe);
    assert.ok(info && typeof info === 'object', c.name + ': info — объект');
    assert.strictEqual(info.engine, c.engine, c.name + ': engine=' + JSON.stringify(info));
    assert.ok(info.rgssVersion === null || [1, 2, 3].includes(info.rgssVersion),
      c.name + ': rgssVersion 1|2|3|null, получено ' + JSON.stringify(info.rgssVersion));
    assert.ok(Array.isArray(info.markers), c.name + ': markers — массив');
    assert.ok(VALID_CONF.includes(info.confidence), c.name + ': confidence=' + JSON.stringify(info.confidence));
    if (Object.prototype.hasOwnProperty.call(c, 'rgssVersion')) {
      assert.strictEqual(info.rgssVersion, c.rgssVersion, c.name + ': rgssVersion=' + info.rgssVersion);
    }
    if (c.engine === 'rgss') {
      assert.ok([1, 2, 3].includes(info.rgssVersion), c.name + ': у RGSS версия определена');
    } else {
      assert.strictEqual(info.rgssVersion, null, c.name + ': rgssVersion=null для не-RGSS');
    }
    if (c.confidence) assert.strictEqual(info.confidence, c.confidence, c.name + ': confidence=' + info.confidence);
    if (c.markers) {
      if (!c.markers.length) assert.strictEqual(info.markers.length, 0, c.name + ': маркеров нет');
      for (const m of c.markers) {
        assert.ok(info.markers.includes(m), c.name + ': маркер ' + JSON.stringify(m) + ' в ' + JSON.stringify(info.markers));
      }
    }
    if (c.engine !== 'other') assert.ok(info.markers.length > 0, c.name + ': маркеры перечислены');
    assert.strictEqual(engine.detectEngine(c.exe), c.engine, c.name + ': detectEngine == info.engine');

    // batch.detectEngine делегирует в engine.js; единственное намеренное
    // отличие — MZ свёрнут в 'mv' (общая семья MV/MZ в batch-конвейере
    // и его потребителях: export-text/autotr/batch.test/export-text.test).
    const b = batch.detectEngine(c.exe);
    if (c.engine === 'mz') {
      assert.strictEqual(b, 'mv', c.name + ': batch.detectEngine(MZ) -> mv');
    } else {
      assert.strictEqual(b, c.engine, c.name + ': batch.detectEngine совпадает с engine.detectEngine');
    }
  }

  // --- Несуществующий / битый путь: other без исключений ---------------------
  const missing = path.join(tmp, 'no-such-dir', 'Game.exe');
  const missInfo = engine.detectEngineInfo(missing);
  assert.strictEqual(missInfo.engine, 'other');
  assert.strictEqual(missInfo.rgssVersion, null);
  assert.deepStrictEqual(missInfo.markers, []);
  assert.strictEqual(missInfo.confidence, 'low');
  assert.strictEqual(engine.detectEngine(missing), 'other');

  for (const bad of [null, undefined, '', '   ', 123, {}, []]) {
    const bi = engine.detectEngineInfo(bad);
    assert.strictEqual(bi.engine, 'other', 'битый путь ' + JSON.stringify(bad));
    assert.deepStrictEqual(bi.markers, []);
    assert.strictEqual(engine.detectEngine(bad), 'other');
  }

  // --- Каталог вместо exe (устойчивость): детект по маркерам каталога ---------
  const mvDir = path.dirname(cases[0].exe);
  assert.strictEqual(engine.detectEngine(mvDir), 'mv', 'путь-каталог тоже распознан');

  // --- batch сохраняет прежние ожидания MV/MZ-семьи и other ------------------
  const mzExe = cases.find(c => c.name === 'mz-www').exe;
  assert.strictEqual(engine.detectEngine(mzExe), 'mz');
  assert.strictEqual(batch.detectEngine(mzExe), 'mv', 'MZ -> mv для batch-потребителей');
  assert.strictEqual(batch.detectEngine(path.join(tmp, 'nope', 'x.exe')), 'other');

  console.log('engine-detect-090.test.js: ok (' + cases.length + ' фикстур)');
} catch (e) {
  console.error('engine-detect-090.test.js FAIL:', e && e.stack || e);
  process.exitCode = 1;
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
