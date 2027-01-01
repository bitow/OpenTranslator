'use strict';
// ============================================================
// OpenTranslator 0.90 — единый детектор движков (server/engine.js).
//
// detectEngine(gameExe) -> строка движка:
//   'mv' | 'mz' | 'rgss' | 'unity_mono' | 'unity_il2cpp' | 'renpy'
//   | 'nw' | 'godot' | 'wolf' | 'krkr' | 'ue' | 'other'
// detectEngineInfo(gameExe) -> { engine, rgssVersion, markers, confidence }
//   rgssVersion: 1 (XP) | 2 (VX) | 3 (VX Ace) | null
//   markers: относительные пути файлов-маркеров (через '/')
//   confidence: 'high' | 'medium' | 'low'
//
// Приоритет проверки:
//   MV -> MZ -> VX Ace -> XP -> VX (rgss) -> Unity Mono -> Unity IL2CPP ->
//   Ren'Py -> NW.js -> Godot -> Wolf -> KiriKiri -> Unreal -> other.
//
// Безопасен: на несуществующем/битом/пустом пути возвращает other без
// исключений (все обращения к ФС — через try/catch-хелперы).
// ============================================================
const fs = require('fs');
const path = require('path');

const ENGINES = Object.freeze({
  MV: 'mv',
  MZ: 'mz',
  RGSS: 'rgss',
  UNITY_MONO: 'unity_mono',
  UNITY_IL2CPP: 'unity_il2cpp',
  RENPY: 'renpy',
  NW: 'nw',
  GODOT: 'godot',
  WOLF: 'wolf',
  KRKR: 'krkr',
  UE: 'ue',
  OTHER: 'other'
});

function makeInfo(engine, rgssVersion, markers, confidence) {
  return {
    engine: engine || ENGINES.OTHER,
    rgssVersion: (rgssVersion === 1 || rgssVersion === 2 || rgssVersion === 3) ? rgssVersion : null,
    markers: Array.isArray(markers) ? markers.filter(Boolean) : [],
    confidence: confidence || 'low'
  };
}

function statSafe(p) {
  try { return fs.statSync(p); } catch (e) { return null; }
}
function isFile(p) {
  const st = statSafe(p);
  return !!(st && st.isFile());
}
function isDir(p) {
  const st = statSafe(p);
  return !!(st && st.isDirectory());
}
function readNamesSafe(dir) {
  try { return fs.readdirSync(dir); } catch (e) { return []; }
}
function toRel(root, p) {
  try { return path.relative(root, p).split(path.sep).join('/'); } catch (e) { return String(p || ''); }
}
function loadLib(name) {
  try { return require(name); } catch (e) { return null; }
}

// ------------------------------------------------------------
// 1-2. RPG Maker MV / MZ.
// Маркеры: index.html + js/{rpg_objects|rmmz_objects|rmmz_core}.js
// в www/ или в корне игры (плоская MZ-раскладка). js/main.js —
// дополнительный маркер (не обязателен: фикстуры/обрезки без него).
// ------------------------------------------------------------
function inspectWeb(cand) {
  if (!isFile(path.join(cand, 'index.html'))) return null;
  const has = (f) => isFile(path.join(cand, 'js', f));
  const rpg = has('rpg_objects.js');
  const rmmzObj = has('rmmz_objects.js');
  const rmmzCore = has('rmmz_core.js');
  if (!rpg && !rmmzObj && !rmmzCore) return null;
  return { cand: cand, rpg: rpg, rmmzObj: rmmzObj, rmmzCore: rmmzCore, main: has('main.js') };
}

function detectMvMz(root) {
  const cands = [path.join(root, 'www'), root];
  // MV: rpg_objects.js + index.html (приоритет MV -> MZ).
  for (const cand of cands) {
    const w = inspectWeb(cand);
    if (w && w.rpg) {
      const markers = [
        toRel(root, path.join(cand, 'index.html')),
        toRel(root, path.join(cand, 'js', 'rpg_objects.js'))
      ];
      if (w.main) markers.push(toRel(root, path.join(cand, 'js', 'main.js')));
      return makeInfo(ENGINES.MV, null, markers, w.main ? 'high' : 'medium');
    }
  }
  // MZ: rmmz_core.js / rmmz_objects.js + index.html (www/ или плоская).
  for (const cand of cands) {
    const w = inspectWeb(cand);
    if (w && (w.rmmzCore || w.rmmzObj)) {
      const markers = [toRel(root, path.join(cand, 'index.html'))];
      if (w.rmmzCore) markers.push(toRel(root, path.join(cand, 'js', 'rmmz_core.js')));
      if (w.rmmzObj) markers.push(toRel(root, path.join(cand, 'js', 'rmmz_objects.js')));
      if (w.main) markers.push(toRel(root, path.join(cand, 'js', 'main.js')));
      const strong = w.main || (w.rmmzCore && w.rmmzObj);
      return makeInfo(ENGINES.MZ, null, markers, strong ? 'high' : 'medium');
    }
  }
  return null;
}

// ------------------------------------------------------------
// 3-5. RGSS (VX Ace -> XP -> VX).
// Данные: Data/*.rvdata2 (3), Data/*.rxdata (1), Data/*.rvdata (2),
// плюс Data/Scripts.* и mkxp.json как маркеры установленного mkxp-z.
// ------------------------------------------------------------
function detectRgss(root) {
  const dataDir = path.join(root, 'Data');
  const dataFiles = readNamesSafe(dataDir)
    .filter(f => isFile(path.join(dataDir, f)))
    .sort();
  const pick = (re) => dataFiles.filter(f => re.test(f));
  const rv2 = pick(/\.rvdata2$/i);
  const rx = pick(/\.rxdata$/i);
  const rv = pick(/\.rvdata$/i);
  const scripts = dataFiles.filter(f => /^Scripts\./i.test(f));
  const hasData = rv2.length > 0 || rx.length > 0 || rv.length > 0 || scripts.length > 0;
  const mkxpPath = path.join(root, 'mkxp.json');
  const hasMkxp = isFile(mkxpPath);
  if (!hasData && !hasMkxp) return null;

  const markers = [];
  if (rv2.length) markers.push('Data/' + rv2[0]);
  if (rx.length) markers.push('Data/' + rx[0]);
  if (rv.length) markers.push('Data/' + rv[0]);
  if (!markers.length && scripts.length) markers.push('Data/' + scripts[0]);
  if (hasMkxp) markers.push('mkxp.json');

  let rgssVersion = null;
  if (rv2.length) rgssVersion = 3;
  else if (rx.length) rgssVersion = 1;
  else if (rv.length) rgssVersion = 2;
  else if (scripts.length) {
    for (const s of scripts) {
      const low = s.toLowerCase();
      if (low.endsWith('.rvdata2')) { rgssVersion = 3; break; }
      if (low.endsWith('.rxdata')) { rgssVersion = 1; break; }
      if (low.endsWith('.rvdata')) { rgssVersion = 2; break; }
    }
  }
  // Только mkxp.json без данных — версия из конфига mkxp-z (если валидна).
  if (rgssVersion === null && hasMkxp) {
    try {
      const j = JSON.parse(fs.readFileSync(mkxpPath, 'utf8'));
      const v = j && Number(j.rgssVersion);
      if (v === 1 || v === 2 || v === 3) rgssVersion = v;
    } catch (e) { /* битый/нечитаемый mkxp.json */ }
  }
  return makeInfo(ENGINES.RGSS, rgssVersion, markers, hasData ? 'high' : 'medium');
}

// ------------------------------------------------------------
// 6. Unity Mono. Маркеры: <Exe>_Data/Managed/Assembly-CSharp.dll
// (или Managed/*.dll + MonoBleedingEdge), UnityPlayer.dll.
// GameAssembly.dll — признак IL2CPP, Mono для него исключён.
// ------------------------------------------------------------
function findIl2cppDirs(root, names) {
  const out = [];
  for (const n of names) {
    if (!/_Data$/i.test(n)) continue;
    const dataDir = path.join(root, n);
    if (!isDir(dataDir)) continue;
    for (const sub of readNamesSafe(dataDir)) {
      const low = sub.toLowerCase();
      if (low === 'il2cpp_data' || low === 'il2cpp') {
        out.push({ dataDir: dataDir, dirName: sub });
      }
    }
  }
  return out;
}

function detectUnityMonoGame(root, exeForLib, names, hasGameAssembly) {
  if (hasGameAssembly) return null; // GameAssembly.dll -> это IL2CPP, не Mono

  const markers = [];
  const unityLib = loadLib('./unity');
  let det = null;
  if (unityLib && typeof unityLib.detectUnityMono === 'function') {
    try { det = unityLib.detectUnityMono(exeForLib); } catch (e) { det = null; }
  }
  if (det) {
    if (det.mainAssembly) markers.push(toRel(root, det.mainAssembly));
    else if (det.managedDir) markers.push(toRel(root, det.managedDir) + '/*.dll');
    if (isFile(path.join(root, 'UnityPlayer.dll'))) markers.push('UnityPlayer.dll');
    if (det.hasMonoBleedingEdge) markers.push('MonoBleedingEdge');
    if (!markers.length) markers.push(toRel(root, det.dataDir) + '/Managed');
    return makeInfo(ENGINES.UNITY_MONO, null, markers, det.hasAssemblyCSharp ? 'high' : 'medium');
  }

  // IL2CPP-каталог (в т.ч. упакованная сборка без GameAssembly.dll) — не Mono.
  if (findIl2cppDirs(root, names).length > 0) return null;

  const hasPlayer = isFile(path.join(root, 'UnityPlayer.dll'));
  const hasMonoBe = isDir(path.join(root, 'MonoBleedingEdge'));
  if (hasPlayer && hasMonoBe) {
    return makeInfo(ENGINES.UNITY_MONO, null, ['UnityPlayer.dll', 'MonoBleedingEdge'], 'medium');
  }

  // Прямой фолбэк, если модуль unity.js недоступен/не распознал раскладку.
  for (const n of names) {
    if (!/_Data$/i.test(n)) continue;
    const dataDir = path.join(root, n);
    if (!isDir(dataDir)) continue;
    const managed = readNamesSafe(path.join(dataDir, 'Managed'));
    const acs = managed.find(f => f.toLowerCase() === 'assembly-csharp.dll' && isFile(path.join(dataDir, 'Managed', f)));
    if (acs) {
      const m = [n + '/Managed/' + acs];
      if (hasPlayer) m.push('UnityPlayer.dll');
      if (hasMonoBe) m.push('MonoBleedingEdge');
      return makeInfo(ENGINES.UNITY_MONO, null, m, 'high');
    }
  }
  return null;
}

// ------------------------------------------------------------
// 7. Unity IL2CPP. Маркеры: GameAssembly.dll +
// <Exe>_Data/il2cpp_data/Metadata/global-metadata.dat (modern)
// или <Exe>_Data/IL2CPP/Data/Managed/Metadata/global-metadata.dat.
// ------------------------------------------------------------
function detectUnityIl2CppGame(root, exeForLib, names, hasGameAssembly) {
  const il2Lib = loadLib('./unity-il2cpp');
  if (il2Lib && typeof il2Lib.detectUnityIl2Cpp === 'function') {
    let det = null;
    try { det = il2Lib.detectUnityIl2Cpp(exeForLib); } catch (e) { det = null; }
    if (det) {
      const markers = [];
      if (det.gameAssembly) markers.push(toRel(root, det.gameAssembly));
      else if (hasGameAssembly) markers.push('GameAssembly.dll');
      if (det.metadataFile) markers.push(toRel(root, det.metadataFile));
      if (!markers.length) markers.push(toRel(root, det.dataDir) + '/il2cpp_data');
      return makeInfo(ENGINES.UNITY_IL2CPP, null, markers, det.metadataOk ? 'high' : 'medium');
    }
  }

  const dirs = findIl2cppDirs(root, names);
  if (!hasGameAssembly && !dirs.length) return null;
  const markers = [];
  if (hasGameAssembly) markers.push('GameAssembly.dll');
  for (const d of dirs) {
    const relDir = toRel(root, path.join(d.dataDir, d.dirName));
    const modernMeta = path.join(d.dataDir, d.dirName, 'Metadata', 'global-metadata.dat');
    markers.push(modernMeta && isFile(modernMeta) ? toRel(root, modernMeta) : relDir);
  }
  return makeInfo(ENGINES.UNITY_IL2CPP, null, markers, (hasGameAssembly && dirs.length) ? 'high' : 'medium');
}

// ------------------------------------------------------------
// 8. Ren'Py: каталог renpy/ или game/*.rpy / *.rpyc / *.rpym.
// ------------------------------------------------------------
function detectRenpyGame(root) {
  const markers = [];
  if (isDir(path.join(root, 'renpy'))) markers.push('renpy');
  const gameDir = path.join(root, 'game');
  const rpy = readNamesSafe(gameDir)
    .filter(f => /\.rpy[cm]?$/i.test(f) && isFile(path.join(gameDir, f)))
    .sort();
  if (rpy.length) markers.push('game/' + rpy[0]);
  if (!markers.length) return null;
  return makeInfo(ENGINES.RENPY, null, markers, 'high');
}

// ------------------------------------------------------------
// 9. NW.js / HTML: package.json (корень/www) или index.html
// (MV/MZ и Ren'Py уже отсеяны приоритетом выше).
// ------------------------------------------------------------
function isWebview2ExeQuick(exe) {
  try {
    if (!exe) return false;
    const st = fs.statSync(exe);
    if (!st.isFile() || st.size < 1000) return false;
    const len = Math.min(st.size, 14 * 1024 * 1024);
    const fd = fs.openSync(exe, 'r');
    let buf;
    try { buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, 0); }
    finally { try { fs.closeSync(fd); } catch (e) { /* noop */ } }
    const s = buf.toString('latin1').toLowerCase();
    return s.indexOf('webview2') >= 0 || (s.indexOf('tauri') >= 0 && (s.indexOf('wry') >= 0 || s.indexOf('tao') >= 0));
  } catch (e) { return false; }
}

function detectNwGame(root, names) {
  const markers = [];
  const hasRootPkg = isFile(path.join(root, 'package.json'));
  const hasWwwPkg = isFile(path.join(root, 'www', 'package.json'));
  const hasRootIdx = isFile(path.join(root, 'index.html'));
  const hasWwwIdx = isFile(path.join(root, 'www', 'index.html'));
  if (hasRootPkg) markers.push('package.json');
  if (hasWwwPkg) markers.push('www/package.json');
  if (hasRootIdx) markers.push('index.html');
  if (hasWwwIdx) markers.push('www/index.html');
  if (!markers.length) return null;
  const strong = (hasRootPkg && hasRootIdx) || (hasWwwIdx && (hasWwwPkg || hasRootPkg));
  const info = makeInfo(ENGINES.NW, null, markers, strong ? 'high' : 'medium');
  // 0.91 (B5): без package.json/nw.dll это не полноценный NW.js, а веб-обёртка
  // (Tauri/WebView2/Electron-папка): хук ставится в www/index.html, но Node-
  // API недоступен — хуку нужен встроенный window.__OT_HOOK_CONFIG__.
  try {
    if (!strong && (hasWwwIdx || hasRootIdx)) info.runtime = 'webview-or-tauri';
    else info.runtime = 'nwjs';
  } catch (e) { /* noop */ }
  return info;
}

// ------------------------------------------------------------
// 10. Godot: *.pck рядом с exe (sidecar) или pck, встроенный в exe.
// ------------------------------------------------------------
function detectGodotGame(root, names) {
  const godotLib = loadLib('./godot');
  if (godotLib && typeof godotLib.detectGodotGame === 'function') {
    let det = null;
    try { det = godotLib.detectGodotGame(root); } catch (e) { det = null; }
    if (det && det.isGodot) {
      const markers = [];
      for (const p of (det.pcks || []).slice(0, 3)) markers.push(p);
      for (const e of (det.exes || []).slice(0, 1)) {
        if (!markers.length && e.embeddedPck) markers.push(e.name + ' (embedded pck)');
        else if (e.name) markers.push(e.name);
      }
      return makeInfo(ENGINES.GODOT, null, markers, markers.length ? 'high' : 'medium');
    }
  }
  const pcks = names.filter(n => /\.pck$/i.test(n) && isFile(path.join(root, n))).sort();
  const exes = names.filter(n => /\.exe$/i.test(n) && isFile(path.join(root, n))).sort();
  if (pcks.length && exes.length) {
    return makeInfo(ENGINES.GODOT, null, [pcks[0], exes[0]], 'medium');
  }
  return null;
}

// ------------------------------------------------------------
// 11. Wolf RPG: Game.exe/GamePro.exe + Data.wolf / Data/*.wolf /
// GuruguruSMF4.dll (в т.ч. вложенная раскладка — через wolf.js).
// ------------------------------------------------------------
function detectWolfGame(root, names) {
  const wolfLib = loadLib('./wolf');
  if (wolfLib && typeof wolfLib.detectWolf === 'function') {
    let det = null;
    try { det = wolfLib.detectWolf(root); } catch (e) { det = null; }
    if (det) {
      const wroot = det.gameRoot || root;
      const prefix = toRel(root, wroot);
      const pref = prefix && prefix !== '.' ? prefix.replace(/\/$/, '') + '/' : '';
      const markers = [];
      if (det.dataWolf) markers.push(pref + toRel(wroot, det.dataWolf));
      for (const a of (det.archives || []).slice(0, 3)) markers.push(pref + String(a).replace(/\\/g, '/'));
      if (det.guruguru) markers.push(pref + 'GuruguruSMF4.dll');
      const strong = !!det.dataWolf || (det.archives && det.archives.length > 0);
      return makeInfo(ENGINES.WOLF, null, markers, strong ? 'high' : 'medium');
    }
  }
  // Прямой фолбэк по маркерам в каталоге игры.
  const hasWolfExe = names.some(n => /^(Game|GamePro)\.exe$/i.test(n) && isFile(path.join(root, n)));
  if (!hasWolfExe) return null;
  const markers = [];
  if (isFile(path.join(root, 'Data.wolf'))) markers.push('Data.wolf');
  const dataDir = path.join(root, 'Data');
  const wolves = readNamesSafe(dataDir).filter(f => /\.wolf$/i.test(f)).sort();
  for (const f of wolves.slice(0, 3)) markers.push('Data/' + f);
  if (isFile(path.join(root, 'GuruguruSMF4.dll'))) markers.push('GuruguruSMF4.dll');
  if (!markers.length) return null;
  const strong = !!markers[0] && markers[0] !== 'GuruguruSMF4.dll';
  return makeInfo(ENGINES.WOLF, null, markers, strong ? 'high' : 'medium');
}

// ------------------------------------------------------------
// 12. KiriKiri / KAG3: data.xp3 или *.ks в data/ (до 4 уровней —
// как scn.findKsFiles; сценарии вроде data/resources/misc не путаем
// с Tyrano: для не-XP3 нужен именно .ks в data/).
// ------------------------------------------------------------
function findFirstKs(dir, depth) {
  if (depth > 4) return null;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
  ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const sub = findFirstKs(p, depth + 1);
      if (sub) return sub;
    } else if (/\.ks$/i.test(e.name)) {
      return p;
    }
  }
  return null;
}

function detectKrkrGame(root, names) {
  const markers = [];
  const xp3 = names.find(n => n.toLowerCase() === 'data.xp3');
  if (xp3 && isFile(path.join(root, xp3))) markers.push(xp3);
  const scn = loadLib('./scn');
  if (scn && typeof scn.findKsFiles === 'function') {
    try {
      const ks = scn.findKsFiles(path.join(root, 'data'), 1);
      if (ks && ks.length) markers.push(toRel(root, ks[0]));
    } catch (e) { /* нет data/ */ }
  } else {
    const ks = findFirstKs(path.join(root, 'data'), 0);
    if (ks) markers.push(toRel(root, ks));
  }
  if (!markers.length) return null;
  return makeInfo(ENGINES.KRKR, null, markers, 'high');
}

// ------------------------------------------------------------
// 13. Unreal Engine: Content/Paks/*.pak (или *.utoc для IoStore).
// ------------------------------------------------------------
function detectUeGame(root, exeForLib) {
  const ueLib = loadLib('./ue');
  if (ueLib && typeof ueLib.detectUnreal === 'function') {
    let det = null;
    try { det = ueLib.detectUnreal(exeForLib); } catch (e) { det = null; }
    if (det && det.isUnreal) {
      const relPaks = toRel(root, det.paksDir);
      const base = (relPaks && relPaks !== '.') ? relPaks.replace(/\/$/, '') + '/' : '';
      const markers = [];
      if (det.paks && det.paks[0]) markers.push(base + det.paks[0].name);
      if (det.utoc && det.utoc[0]) markers.push(base + det.utoc[0]);
      if (!markers.length && det.ucas && det.ucas[0]) markers.push(base + det.ucas[0]);
      return makeInfo(ENGINES.UE, null, markers, 'high');
    }
  }
  const paksDir = path.join(root, 'Content', 'Paks');
  if (isDir(paksDir)) {
    const files = readNamesSafe(paksDir)
      .filter(f => /\.(pak|utoc)$/i.test(f) && isFile(path.join(paksDir, f)))
      .sort();
    if (files.length) return makeInfo(ENGINES.UE, null, ['Content/Paks/' + files[0]], 'medium');
  }
  return null;
}

// ------------------------------------------------------------
// Публичный детектор: { engine, rgssVersion, markers, confidence }.
// ------------------------------------------------------------
function detectEngineInfo(gameExe) {
  try {
    if (typeof gameExe !== 'string') return makeInfo(ENGINES.OTHER, null, [], 'low');
    const raw = gameExe.trim();
    if (!raw) return makeInfo(ENGINES.OTHER, null, [], 'low');

    const resolved = path.resolve(raw);
    let root;
    let exePath = null;
    if (isDir(resolved)) {
      root = resolved;
    } else {
      root = path.dirname(resolved);
      exePath = resolved;
    }
    if (!isDir(root)) return makeInfo(ENGINES.OTHER, null, [], 'low');

    const names = readNamesSafe(root);
    const exeForLib = exePath || path.join(root, names.find(n => /\.exe$/i.test(n)) || 'Game.exe');
    const hasGameAssembly = names.some(n =>
      n.toLowerCase() === 'gameassembly.dll' && isFile(path.join(root, n)));

    let info = detectMvMz(root);
    if (info) return info;

    info = detectRgss(root);
    if (info) return info;

    info = detectUnityMonoGame(root, exeForLib, names, hasGameAssembly);
    if (info) return info;

    info = detectUnityIl2CppGame(root, exeForLib, names, hasGameAssembly);
    if (info) return info;

    info = detectRenpyGame(root);
    if (info) return info;

    info = detectNwGame(root, names);
    if (info) {
      // 0.91 (B5): Tauri/WebView2 exe — не полноценный NW.js: файловый хук
      // не работает (ассеты встроены), движок помечается runtime=tauri-webview.
      try { if (isWebview2ExeQuick(exeForLib)) info.runtime = 'tauri-webview'; } catch (eNw) { /* noop */ }
      return info;
    }

    info = detectGodotGame(root, names);
    if (info) return info;

    info = detectWolfGame(root, names);
    if (info) return info;

    info = detectKrkrGame(root, names);
    if (info) return info;

    info = detectUeGame(root, exeForLib);
    if (info) return info;

    return makeInfo(ENGINES.OTHER, null, [], 'low');
  } catch (e) {
    return makeInfo(ENGINES.OTHER, null, [], 'low');
  }
}

// Строка движка (совместима с существующими значениями кода:
// mv/mz/rgss/renpy/nw/godot/wolf/krkr/ue + unity_mono/unity_il2cpp, как в
// tools/scan-engines.js и engine-scan.json).
function detectEngine(gameExe) {
  return detectEngineInfo(gameExe).engine;
}

module.exports = { detectEngine, detectEngineInfo, ENGINES };
