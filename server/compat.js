'use strict';
// ============================================================
// OpenTranslator 0.92 — система проверки совместимости движков.
//
// Публичный API:
//   VERSION                        — '0.92'
//   ENGINES                        — карта идентификаторов движков
//   checkGame(gameExe, opts)       — полная проверка игры по exe (не бросает)
//   checkEngine(engine, opts)      — проверка движка: {gameDir?, rgssVersion?, root?}
//   checkMatrix(items, opts)       — пакетная проверка списка exe
//   readiness(root)                — готовность Node/runtime/hook-компонентов
//
// Статусы: 'supported' | 'partial' | 'unsupported' | 'error'.
// Capabilities: { launch, hook:{level:'live'|'offline'|'none'}, translation,
//   inspector, cheats, saves, harvest, files, levelEditor }.
// Capabilities.saves/harvest честно зависят от наличия soft-модулей
// server/saveeditor.js и server/textharvest.js (try require, без падения).
//
// Зависимостей npm нет. Все обращения к ФС — через try/catch-хелперы;
// на несуществующих/пустых/битых путях функции возвращают отчёт, а не
// исключение.
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const VERSION = '0.92';
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const ENGINES = Object.freeze({
  MV: 'mv',
  MZ: 'mz',
  RGSS: 'rgss',
  RENPY: 'renpy',
  NW: 'nw',
  UNITY_MONO: 'unity_mono',
  UNITY_IL2CPP: 'unity_il2cpp',
  GODOT: 'godot',
  WOLF: 'wolf',
  KRKR: 'krkr',
  UE: 'ue',
  TAURI: 'tauri',
  OTHER: 'other'
});

const ENGINE_IDS = Object.freeze([
  'mv', 'mz', 'rgss', 'renpy', 'nw', 'unity_mono', 'unity_il2cpp',
  'godot', 'wolf', 'krkr', 'ue', 'tauri', 'other'
]);

// Базовый балл по статусу движка (до вычета за проваленные проверки).
const STATUS_BASE = Object.freeze({ supported: 100, partial: 70, unsupported: 25, error: 0 });

// Детектор 0.90/0.91 — soft-require: при его отсутствии compat.js продолжает
// работать (все игры будут классифицированы как other).
const engineLib = (() => {
  try { return require('./engine.js'); } catch (e) { return null; }
})();

// ------------------------------------------------------------
// Матрица возможностей 0.92 по движкам.
// hook: 'live' | 'offline' | 'none'.
// saves: форматы редактора сохранений 0.92 (модуль server/saveeditor.js).
// harvest: сбор текста (модуль server/textharvest.js) — все движки, кроме
//   упакованных/неизвестных (tauri ассеты встроены в exe, other не распознан).
// files: файловый менеджер (fm) — частичная поддержка на всех движках.
// levelEditor: редактор уровней — MV/MZ и live RGSS.
// ------------------------------------------------------------
const MATRIX = Object.freeze({
  mv: Object.freeze({
    name: 'RPG Maker MV',
    status: 'supported',
    launch: true, hook: 'live', translation: true, inspector: true, cheats: true,
    saves: true, saveFormats: ['mv-json', 'generic-json'],
    harvest: true, files: true, levelEditor: true,
    warnings: [],
    notes: ['MV: live-хук, перевод в окне, инспектор, читы и редактор уровней поддерживаются']
  }),
  mz: Object.freeze({
    name: 'RPG Maker MZ',
    status: 'supported',
    launch: true, hook: 'live', translation: true, inspector: true, cheats: true,
    saves: true, saveFormats: ['mz-json', 'generic-json'],
    harvest: true, files: true, levelEditor: true,
    warnings: [],
    notes: ['MZ: live-хук и перевод; инспектор через /api/mv/eval; редактор уровней — как в MV']
  }),
  rgss: Object.freeze({
    name: 'RGSS (XP/VX/VX Ace)',
    status: 'supported',
    launch: true, hook: 'live', translation: true, inspector: true, cheats: true,
    saves: true, saveFormats: ['rgss-marshal', 'generic-json'],
    harvest: true, files: true, levelEditor: true,
    warnings: [],
    notes: ['RGSS: XP/VX требуют авто-патчер Ruby 1.8 (server/rgssscripts.js); VX Ace — без патчера', 'редактор уровней доступен в live-режиме']
  }),
  renpy: Object.freeze({
    name: "Ren'Py",
    status: 'supported',
    launch: true, hook: 'live', translation: true, inspector: true, cheats: true,
    saves: true, saveFormats: ['renpy-metadata', 'generic-json'],
    harvest: true, files: true, levelEditor: false,
    warnings: [],
    notes: ["Ren'Py: live-хук и перевод; инспектор частичный (переменные store)"]
  }),
  nw: Object.freeze({
    name: 'NW.js',
    status: 'supported',
    launch: true, hook: 'live', translation: true, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: true, files: true, levelEditor: false,
    warnings: [],
    notes: ['NW.js: live-хук (в т.ч. встроенный конфиг для работы без Node); инспектора сущностей нет']
  }),
  unity_mono: Object.freeze({
    name: 'Unity (Mono)',
    status: 'partial',
    launch: true, hook: 'live', translation: true, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: true, files: true, levelEditor: false,
    warnings: [],
    notes: ['Unity Mono: BepInEx; хук и перевод частичные (повторная выборка), инспектора нет']
  }),
  unity_il2cpp: Object.freeze({
    name: 'Unity (IL2CPP)',
    status: 'partial',
    launch: true, hook: 'live', translation: true, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: true, files: true, levelEditor: false,
    warnings: ['IL2CPP: первый запуск требует Cpp2IL (20–120 с); стабильность хука частичная'],
    notes: ['Unity IL2CPP: MelonLoader + Cpp2IL; .NET 6 обязателен для MelonLoader']
  }),
  godot: Object.freeze({
    name: 'Godot',
    status: 'partial',
    launch: true, hook: 'offline', translation: true, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: true, files: true, levelEditor: false,
    warnings: [],
    notes: ['Godot: офлайн-перевод через patch.pck; live-хук отсутствует']
  }),
  wolf: Object.freeze({
    name: 'Wolf RPG',
    status: 'partial',
    launch: true, hook: 'offline', translation: true, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: true, files: true, levelEditor: false,
    warnings: [],
    notes: ['Wolf RPG: офлайн-перевод data-level; live-хук отсутствует']
  }),
  krkr: Object.freeze({
    name: 'KiriKiri',
    status: 'partial',
    launch: true, hook: 'offline', translation: true, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: true, files: true, levelEditor: false,
    warnings: [],
    notes: ['KiriKiri: офлайн-перевод XP3/KAG3; live-хук отсутствует']
  }),
  ue: Object.freeze({
    name: 'Unreal Engine',
    status: 'partial',
    launch: true, hook: 'offline', translation: true, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: true, files: true, levelEditor: false,
    warnings: ['UE4SS-шов экспериментальный: часть игр может завершаться при запуске'],
    notes: ['Unreal: офлайн pak overlay; live-инспектора нет']
  }),
  tauri: Object.freeze({
    name: 'Tauri / WebView2',
    status: 'partial',
    launch: true, hook: 'none', translation: false, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: false, files: true, levelEditor: false,
    warnings: ['Tauri/WebView2: live-хук и перевод в окне не поддерживаются — ассеты встроены в exe'],
    notes: ['Tauri/WebView2: запуск и файловые операции работают, live-хук невозможен']
  }),
  other: Object.freeze({
    name: 'Другой/неизвестный движок',
    status: 'unsupported',
    launch: false, hook: 'none', translation: false, inspector: false, cheats: false,
    saves: false, saveFormats: [],
    harvest: false, files: true, levelEditor: false,
    warnings: [],
    notes: ['движок не распознан — доступны только файловые операции (fm)']
  })
});

// Файлы-маркеры относящиеся к хукам (относительно корня OpenTranslator).
const HOOK_FILES = Object.freeze({
  mv: ['hooks/mv/ot_hook.js'],
  mz: ['hooks/mv/ot_hook.js'],
  rgss: ['hooks/rgss/ot_hook.rb'],
  renpy: ['hooks/renpy/ot_hook.rpy'],
  nw: ['hooks/nw/ot_hook.js'],
  unity_mono: ['hooks/unity/bepinex/core/BepInEx.dll', 'hooks/unity/bepinex/winhttp.dll'],
  unity_il2cpp: ['hooks/unity/melonloader/MelonLoader/net6/MelonLoader.dll', 'hooks/unity/melonloader/Mods/OtHook.dll', 'hooks/unity/melonloader/winhttp.dll'],
  ue: ['hooks/ue/ue4ss/ue4ss/UE4SS.dll', 'hooks/ue/ue4ss/dwmapi.dll']
});

// Офлайн-модули перевода (без live-хука).
const OFFLINE_MODULES = Object.freeze({
  godot: ['server/godot.js', 'server/godotwrite.js'],
  wolf: ['server/wolf.js'],
  krkr: ['server/xp3.js', 'server/xp3write.js'],
  ue: ['server/ue.js', 'server/ue4ss.js']
});

// ------------------------------------------------------------
// Безопасные хелперы ФС.
// ------------------------------------------------------------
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
function readNames(dir) {
  try { return fs.readdirSync(dir); } catch (e) { return []; }
}
function readEntries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; }
}
function firstExisting(root, rels) {
  for (const rel of rels) {
    if (isFile(path.join(root, rel))) return rel;
  }
  return null;
}
function countFiles(dir, re) {
  return readNames(dir).filter(f => re.test(f) && isFile(path.join(dir, f))).length;
}
function relSlash(root, p) {
  try { return path.relative(root, p).split(path.sep).join('/'); } catch (e) { return String(p); }
}
function normRoot(root) {
  if (typeof root === 'string' && root.trim()) {
    try { return path.resolve(root.trim()); } catch (e) { return DEFAULT_ROOT; }
  }
  return DEFAULT_ROOT;
}

// ------------------------------------------------------------
// Soft-require локального модуля (saveeditor/textharvest/rgssscripts).
// Возвращает { ok, found, path, error } — никогда не бросает.
// ------------------------------------------------------------
function moduleStatus(root, name) {
  const candidates = [path.join(root, 'server', name + '.js'), path.join(__dirname, name + '.js')];
  const seen = new Set();
  let lastPath = candidates[0];
  for (const p of candidates) {
    const key = String(p).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lastPath = p;
    if (!isFile(p)) continue;
    try {
      require(p);
      return { ok: true, found: true, path: p, error: '' };
    } catch (e) {
      return { ok: false, found: true, path: p, error: String((e && e.message) || e) };
    }
  }
  return { ok: false, found: false, path: lastPath, error: 'файл не найден' };
}

// ------------------------------------------------------------
// Node zstd и .NET 6 runtime.
// ------------------------------------------------------------
function detectZstd() {
  try {
    if (typeof zlib.zstdCompressSync !== 'function') return false;
    const out = zlib.zstdCompressSync(Buffer.from('ot-zstd'));
    return Buffer.isBuffer(out) && out.length > 0;
  } catch (e) {
    return false;
  }
}

function findDotnet6() {
  const roots = [];
  const add = (r) => {
    if (!r) return;
    const k = String(r).toLowerCase();
    if (!roots.some(x => String(x).toLowerCase() === k)) roots.push(r);
  };
  if (process.env.DOTNET_ROOT) add(path.resolve(process.env.DOTNET_ROOT));
  const pf = process.env.ProgramFiles || process.env.PROGRAMFILES || process.env.ProgramW6432 || '';
  if (pf) add(path.join(pf, 'dotnet'));
  add('C:\\Program Files\\dotnet');
  for (const r of roots) {
    const shared = path.join(r, 'shared', 'Microsoft.NETCore.App');
    const names = readNames(shared);
    for (const n of names) {
      if (/^6\./.test(n) && isDir(path.join(shared, n))) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------
// readiness(root=repoRoot) — готовность окружения.
// runtime.mkxpZ/rgssLauncher/bepinex/melonloader/ue4ss — обязательные
// компоненты; dotnet6 — required:false предупреждение для IL2CPP.
// ------------------------------------------------------------
function readiness(root) {
  try {
    const base = normRoot(root);
    const nodeVersion = String(process.versions.node || '');
    const nodeMajor = parseInt(nodeVersion.split('.')[0], 10);
    const nodeOk = Number.isFinite(nodeMajor) && nodeMajor >= 18;
    const zstd = detectZstd();

    const mkxpZ = isFile(path.join(base, 'runtime', 'mkxp-z', 'Game.x86_64.exe'));
    const rgssLauncher = isFile(path.join(base, 'runtime', 'rgss-launcher', 'ot_rgss_launcher.exe'));
    // BepInEx: основной DLL ядра или прокси winhttp.dll.
    const bepinex = isFile(path.join(base, 'hooks', 'unity', 'bepinex', 'core', 'BepInEx.dll')) ||
      isFile(path.join(base, 'hooks', 'unity', 'bepinex', 'winhttp.dll'));
    // MelonLoader: фактическая раскладка — MelonLoader/net6/MelonLoader.dll
    // (плюс запасной путь на старую раскладку).
    const melonloader = isFile(path.join(base, 'hooks', 'unity', 'melonloader', 'MelonLoader', 'net6', 'MelonLoader.dll')) ||
      isFile(path.join(base, 'hooks', 'unity', 'melonloader', 'MelonLoader', 'MelonLoader.dll'));
    const ue4ss = isFile(path.join(base, 'hooks', 'ue', 'ue4ss', 'ue4ss', 'UE4SS.dll')) &&
      isFile(path.join(base, 'hooks', 'ue', 'ue4ss', 'dwmapi.dll'));
    const dotnet6 = findDotnet6();

    const runtime = { mkxpZ, rgssLauncher, bepinex, melonloader, ue4ss, dotnet6 };

    const hooks = {
      mv: isFile(path.join(base, 'hooks', 'mv', 'ot_hook.js')),
      nw: isFile(path.join(base, 'hooks', 'nw', 'ot_hook.js')),
      renpy: isFile(path.join(base, 'hooks', 'renpy', 'ot_hook.rpy')),
      rgss: isFile(path.join(base, 'hooks', 'rgss', 'ot_hook.rb')),
      unity: isFile(path.join(base, 'hooks', 'unity', 'bepinex', 'core', 'BepInEx.dll')) &&
        isFile(path.join(base, 'hooks', 'unity', 'bepinex', 'winhttp.dll')),
      unityIl2cpp: isFile(path.join(base, 'hooks', 'unity', 'melonloader', 'MelonLoader', 'net6', 'MelonLoader.dll')) &&
        isFile(path.join(base, 'hooks', 'unity', 'melonloader', 'Mods', 'OtHook.dll')),
      ue: isFile(path.join(base, 'hooks', 'ue', 'ue4ss', 'ue4ss', 'UE4SS.dll')) &&
        isFile(path.join(base, 'hooks', 'ue', 'ue4ss', 'dwmapi.dll'))
    };

    const warnings = [];
    if (!isDir(base)) warnings.push('корень репозитория не найден: ' + base);
    if (!nodeOk) warnings.push('Node.js ' + nodeVersion + ' < 18 — требуется Node.js >= 18');
    if (!dotnet6) warnings.push('.NET 6 runtime не найден (C:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App\\6.*) — нужен для MelonLoader (IL2CPP), required:false');
    const missingRuntime = ['mkxpZ', 'rgssLauncher', 'bepinex', 'melonloader', 'ue4ss'].filter(k => !runtime[k]);
    const missingHooks = Object.keys(hooks).filter(k => !hooks[k]);
    if (missingRuntime.length) warnings.push('отсутствуют runtime-компоненты: ' + missingRuntime.join(', '));
    if (missingHooks.length) warnings.push('отсутствуют hook-файлы: ' + missingHooks.join(', '));

    const ok = !!(nodeOk && mkxpZ && rgssLauncher && bepinex && melonloader && ue4ss);
    return {
      ok: ok,
      version: VERSION,
      root: base,
      node: { version: nodeVersion, ok: nodeOk, zstd: zstd },
      runtime: runtime,
      hooks: hooks,
      missing: { runtime: missingRuntime, hooks: missingHooks },
      warnings: warnings
    };
  } catch (e) {
    return {
      ok: false,
      version: VERSION,
      root: typeof root === 'string' ? root : '',
      node: { version: String(process.versions.node || ''), ok: false, zstd: false },
      runtime: { mkxpZ: false, rgssLauncher: false, bepinex: false, melonloader: false, ue4ss: false, dotnet6: false },
      hooks: { mv: false, nw: false, renpy: false, rgss: false, unity: false, unityIl2cpp: false, ue: false },
      missing: { runtime: [], hooks: [] },
      warnings: ['readiness: внутренняя ошибка: ' + String((e && e.message) || e)]
    };
  }
}

// ------------------------------------------------------------
// Хелперы разбора раскладок игры.
// ------------------------------------------------------------
function findUnityManaged(gameDir) {
  const out = [];
  for (const e of readEntries(gameDir)) {
    if (!e.isDirectory() || !/_Data$/i.test(e.name)) continue;
    const dataDir = path.join(gameDir, e.name);
    for (const s of readEntries(dataDir)) {
      if (!s.isDirectory() || !/^managed$/i.test(s.name)) continue;
      const managedDir = path.join(dataDir, s.name);
      const dlls = readNames(managedDir).filter(f => /\.dll$/i.test(f) && isFile(path.join(managedDir, f)));
      const acs = dlls.find(f => f.toLowerCase() === 'assembly-csharp.dll') || null;
      out.push({ dataName: e.name, managedDir: managedDir, dlls: dlls, acs: acs });
    }
  }
  return out;
}

function findIl2cppMeta(gameDir) {
  for (const e of readEntries(gameDir)) {
    if (!e.isDirectory() || !/_Data$/i.test(e.name)) continue;
    const dataDir = path.join(gameDir, e.name);
    const subs = readEntries(dataDir).filter(s => s.isDirectory());
    const modern = subs.find(s => /^il2cpp_data$/i.test(s.name));
    if (modern) {
      const p = path.join(dataDir, modern.name, 'Metadata', 'global-metadata.dat');
      if (isFile(p)) return { abs: p, rel: relSlash(gameDir, p), layout: 'modern' };
    }
    const legacy = subs.find(s => /^il2cpp$/i.test(s.name));
    if (legacy) {
      const p = path.join(dataDir, legacy.name, 'Data', 'Managed', 'Metadata', 'global-metadata.dat');
      if (isFile(p)) return { abs: p, rel: relSlash(gameDir, p), layout: 'legacy' };
    }
  }
  return null;
}

function findKsFile(dir, depth) {
  if (depth > 2) return null;
  for (const e of readEntries(dir)) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const sub = findKsFile(p, depth + 1);
      if (sub) return sub;
    } else if (/\.ks$/i.test(e.name)) {
      return p;
    }
  }
  return null;
}

function findUePaks(gameDir) {
  let dir = gameDir;
  for (let i = 0; i < 3; i++) {
    const paksDir = path.join(dir, 'Content', 'Paks');
    if (isDir(paksDir)) {
      const files = readNames(paksDir).filter(f => /\.(pak|utoc|ucas)$/i.test(f) && isFile(path.join(paksDir, f)));
      if (files.length) return { dir: paksDir, files: files };
    }
    const up = path.dirname(dir);
    if (!up || up === dir) break;
    dir = up;
  }
  return null;
}

// ------------------------------------------------------------
// Маркерные проверки конкретного каталога игры.
// Возвращает массив { id, ok, required, detail }.
// ------------------------------------------------------------
function collectGameChecks(key, gameDir, ctx) {
  const out = [];
  const add = (id, ok, required, detail) => {
    out.push({ id: id, ok: !!ok, required: !!required, detail: String(detail == null ? '' : detail) });
  };
  const ex = (r) => path.join(gameDir, r);
  const ctxInfo = ctx && ctx.info;

  if (key === 'mv' || key === 'mz') {
    const idx = firstExisting(gameDir, ['www/index.html', 'index.html']);
    const jsMv = firstExisting(gameDir, ['www/js/rpg_objects.js', 'js/rpg_objects.js']);
    const jsMzCore = firstExisting(gameDir, ['www/js/rmmz_core.js', 'js/rmmz_core.js']);
    const jsMzObj = firstExisting(gameDir, ['www/js/rmmz_objects.js', 'js/rmmz_objects.js']);
    if (key === 'mv') {
      add('game.web', !!(idx && jsMv), true,
        idx && jsMv ? 'найдено: ' + idx + ', ' + jsMv : 'не найден index.html и/или js/rpg_objects.js (www/ или корень)');
    } else {
      const mzJs = jsMzCore || jsMzObj;
      add('game.web', !!(idx && mzJs), true,
        idx && mzJs ? 'найдено: ' + idx + ', ' + mzJs : 'не найден index.html и/или js/rmmz_core.js|rmmz_objects.js (www/ или корень)');
    }
    let dataDir = null;
    let jsonCount = 0;
    for (const d of ['www/data', 'data']) {
      const abs = ex(d);
      if (!isDir(abs)) continue;
      const n = countFiles(abs, /\.json$/i);
      if (n > 0) { dataDir = d; jsonCount = n; break; }
    }
    add('game.data', !!dataDir, false,
      dataDir ? 'данные: ' + dataDir + ' (' + jsonCount + ' .json)' : 'каталог данных www/data или data с .json не найден');
  } else if (key === 'rgss') {
    const dataDir = ex('Data');
    let files = [];
    try { files = fs.readdirSync(dataDir).filter(f => isFile(path.join(dataDir, f))); } catch (e) { files = []; }
    const hits = files.filter(f => /\.(rvdata2|rxdata|rvdata)$/i.test(f) || /^Scripts\./i.test(f));
    add('game.data', hits.length > 0, true,
      hits.length ? 'Data/: ' + hits.slice(0, 3).join(', ') + (hits.length > 3 ? ' …' : '') : 'Data/ с .rxdata/.rvdata/.rvdata2 или Scripts.* не найден');

    const v = ctx && ctx.rgssVersion;
    let sRe = /^Scripts\.(rxdata|rvdata|rvdata2)$/i;
    if (v === 1) sRe = /^Scripts\.rxdata$/i;
    else if (v === 2) sRe = /^Scripts\.rvdata$/i;
    else if (v === 3) sRe = /^Scripts\.rvdata2$/i;
    const scripts = files.find(f => sRe.test(f)) || files.find(f => /^Scripts\./i.test(f)) || null;
    add('rgss.scripts', !!scripts, false,
      scripts ? 'скрипты: Data/' + scripts : 'Data/Scripts.rxdata|rvdata|rvdata2 не найден — авто-патчер Ruby 1.8 может быть неприменим');

    let ini = firstExisting(gameDir, ['Game.ini']);
    if (!ini) {
      ini = readNames(gameDir).find(f => /^RGSS.*\.dll$/i.test(f) && isFile(ex(f))) || null;
    }
    add('rgss.ini', !!ini, false, ini ? 'конфиг/рантайм: ' + ini : 'Game.ini и RGSS*.dll не найдены (для mkxp-z не критично)');
  } else if (key === 'renpy') {
    const gdir = ex('game');
    let rpy = [];
    try { rpy = fs.readdirSync(gdir).filter(f => /\.(rpy|rpyc|rpym)$/i.test(f) && isFile(path.join(gdir, f))); } catch (e) { rpy = []; }
    const hasRenpyDir = isDir(ex('renpy'));
    add('game.scripts', rpy.length > 0 || hasRenpyDir, true,
      rpy.length ? 'game/: ' + rpy.slice(0, 3).join(', ') + (rpy.length > 3 ? ' …' : '') : (hasRenpyDir ? 'каталог renpy/ найден' : 'game/*.rpy|rpyc и renpy/ не найдены'));
    add('game.renpyDir', hasRenpyDir, false, hasRenpyDir ? 'renpy/ на месте' : 'renpy/ не найден (возможна неполная сборка)');
  } else if (key === 'nw') {
    const pkg = firstExisting(gameDir, ['package.json', 'www/package.json']);
    const idx = firstExisting(gameDir, ['index.html', 'www/index.html']);
    const jsDir = ['js', 'www/js'].find(d => isDir(ex(d))) || null;
    add('game.package', !!pkg, true, pkg ? 'package.json: ' + pkg : 'package.json не найден (корень/www)');
    add('game.web', !!(idx && jsDir), true,
      idx && jsDir ? 'найдено: ' + idx + ', ' + jsDir + '/' : 'не найден index.html и/или каталог js (корень/www)');
  } else if (key === 'tauri') {
    const idx = firstExisting(gameDir, ['index.html', 'www/index.html']);
    const pkg = firstExisting(gameDir, ['package.json', 'www/package.json']);
    add('game.web', !!(idx || pkg), false,
      idx || pkg ? 'веб-ассеты: ' + (idx || pkg) + ' (могут быть встроены в exe)' : 'index.html/package.json не найдены — ассеты, вероятно, встроены в exe');
  } else if (key === 'unity_mono') {
    const managed = findUnityManaged(gameDir);
    const withDll = managed.find(m => m.dlls.length > 0) || null;
    const withAcs = managed.find(m => m.acs) || null;
    add('game.managed', !!withDll, true,
      withDll ? 'Managed: ' + relSlash(gameDir, withDll.managedDir) + ' (' + withDll.dlls.length + ' .dll)' : '*_Data/Managed/*.dll не найдены');
    add('game.assemblyCSharp', !!withAcs, false,
      withAcs ? 'Assembly-CSharp.dll: ' + relSlash(gameDir, path.join(withAcs.managedDir, withAcs.acs)) : 'Assembly-CSharp.dll не найден (хук может быть ограничен)');
    const up = isFile(ex('UnityPlayer.dll'));
    const mbe = isDir(ex('MonoBleedingEdge'));
    add('game.unityPlayer', up || mbe, false, up || mbe ? 'UnityPlayer.dll/MonoBleedingEdge на месте' : 'UnityPlayer.dll и MonoBleedingEdge не найдены');
  } else if (key === 'unity_il2cpp') {
    const names = readNames(gameDir);
    const ga = names.find(f => /^gameassembly\.dll$/i.test(f) && isFile(ex(f))) || null;
    const meta = findIl2cppMeta(gameDir);
    add('game.gameAssembly', !!ga, false, ga ? 'GameAssembly.dll найден' : 'GameAssembly.dll не найден (возможна упакованная сборка)');
    add('game.metadata', !!meta, true,
      meta ? 'global-metadata.dat: ' + meta.rel + ' (' + meta.layout + ')' : '*_Data/il2cpp_data/Metadata/global-metadata.dat не найден');
    const managed = findUnityManaged(gameDir);
    const acs = managed.find(m => m.acs) || null;
    add('game.noManaged', !acs, false,
      acs ? 'найден Managed/Assembly-CSharp.dll (' + relSlash(gameDir, acs.managedDir) + ') — возможна Mono-сборка' : 'Managed/Assembly-CSharp.dll отсутствует (корректно для IL2CPP)');
  } else if (key === 'godot') {
    const pcks = readNames(gameDir).filter(f => /\.pck$/i.test(f) && isFile(ex(f)));
    const embedded = !!(ctxInfo && Array.isArray(ctxInfo.markers) && ctxInfo.markers.some(m => /embedded/i.test(String(m))));
    add('game.pck', pcks.length > 0 || embedded, true,
      pcks.length ? 'pck: ' + pcks.slice(0, 3).join(', ') : (embedded ? 'pck встроен в exe' : '*.pck рядом с exe не найден'));
  } else if (key === 'krkr') {
    const xp3 = readNames(gameDir).find(f => /^data\.xp3$/i.test(f) && isFile(ex(f))) || null;
    let ks = null;
    if (isDir(ex('data'))) ks = findKsFile(ex('data'), 0);
    add('game.xp3', !!(xp3 || ks), true,
      xp3 ? 'архив: ' + xp3 : (ks ? 'сценарий: ' + relSlash(gameDir, ks) : 'data.xp3 и data/**/*.ks не найдены'));
  } else if (key === 'wolf') {
    const dw = isFile(ex('Data.wolf'));
    let wolves = [];
    let dats = [];
    try {
      const df = fs.readdirSync(ex('Data'));
      wolves = df.filter(f => /\.wolf$/i.test(f));
      dats = df.filter(f => /\.dat$/i.test(f));
    } catch (e) { /* нет Data/ */ }
    const gur = isFile(ex('GuruguruSMF4.dll'));
    let detail;
    if (dw) detail = 'Data.wolf найден';
    else if (wolves.length) detail = 'Data/*.wolf: ' + wolves.slice(0, 3).join(', ');
    else if (dats.length) detail = 'Data/*.dat: ' + dats.length;
    else if (gur) detail = 'GuruguruSMF4.dll найден';
    else detail = 'Data.wolf / Data/*.wolf / Data/*.dat / GuruguruSMF4.dll не найдены';
    add('game.wolf', dw || wolves.length > 0 || dats.length > 0 || gur, true, detail);
    add('game.dat', dats.length > 0, false, dats.length ? 'Data/*.dat: ' + dats.slice(0, 3).join(', ') : 'Data/*.dat не найдены');
  } else if (key === 'ue') {
    const paks = findUePaks(gameDir);
    const pakNames = paks ? paks.files : [];
    const hasPak = pakNames.some(f => /\.(pak|utoc)$/i.test(f));
    add('game.paks', hasPak, true,
      paks ? (relSlash(gameDir, paks.dir) || 'Content/Paks') + ': ' + pakNames.slice(0, 3).join(', ') : 'Content/Paks/*.pak|*.utoc не найдены');
    if (paks) {
      const iostore = pakNames.some(f => /\.(utoc|ucas)$/i.test(f));
      add('game.iostore', iostore, false, iostore ? 'IoStore (.utoc/.ucas) найден' : 'IoStore (.utoc/.ucas) не найден');
    }
  } else if (key === 'other') {
    add('game.markers', false, false, 'маркеры поддерживаемого движка не найдены');
  }
  return out;
}

// ------------------------------------------------------------
// Имя движка для отчёта (с версией RGSS).
// ------------------------------------------------------------
function engineName(key, rgssVersion) {
  if (key === 'rgss') {
    if (rgssVersion === 1) return 'RGSS1 (XP)';
    if (rgssVersion === 2) return 'RGSS2 (VX)';
    if (rgssVersion === 3) return 'RGSS3 (VX Ace)';
    return 'RGSS';
  }
  return (MATRIX[key] && MATRIX[key].name) || MATRIX.other.name;
}

function detectInfoSafe(p) {
  try {
    if (engineLib && typeof engineLib.detectEngineInfo === 'function') {
      const info = engineLib.detectEngineInfo(p);
      if (info && typeof info === 'object' && typeof info.engine === 'string') return info;
    }
  } catch (e) { /* детектор безопасен, подстраховка */ }
  return { engine: 'other', rgssVersion: null, markers: [], confidence: 'low' };
}

function errorReport(checkId, message, root) {
  return {
    ok: false,
    version: VERSION,
    engine: 'other',
    rgssVersion: null,
    engineName: MATRIX.other.name,
    status: 'error',
    score: 0,
    capabilities: {
      launch: false, hook: { level: 'none' }, translation: false, inspector: false,
      cheats: false, saves: false, harvest: false, files: false, levelEditor: false
    },
    checks: [{ id: checkId, ok: false, required: true, detail: message }],
    warnings: [message],
    notes: [],
    markers: [],
    root: typeof root === 'string' ? root : '',
    repoRoot: DEFAULT_ROOT
  };
}

// ------------------------------------------------------------
// Сборка полного отчёта по движку.
// ------------------------------------------------------------
function buildReport(key, o) {
  const m = MATRIX[key];
  const repoRoot = o.repoRoot;
  const gameDir = o.gameDir || null;
  const info = o.info || null;
  const rgssVersion = key === 'rgss' ? (o.rgssVersion || null) : null;
  const ready = readiness(repoRoot);

  const checks = [];
  const warnings = [];
  const notes = Array.isArray(m.notes) ? m.notes.slice() : [];
  const add = (id, ok, required, detail) => {
    checks.push({ id: id, ok: !!ok, required: !!required, detail: String(detail == null ? '' : detail) });
  };

  for (const w of (Array.isArray(m.warnings) ? m.warnings : [])) warnings.push(w);

  const saveSt = m.saves ? moduleStatus(repoRoot, 'saveeditor') : null;
  const harvestSt = m.harvest ? moduleStatus(repoRoot, 'textharvest') : null;

  const capabilities = {
    launch: !!m.launch,
    hook: { level: m.hook },
    translation: !!m.translation,
    inspector: !!m.inspector,
    cheats: !!m.cheats,
    saves: !!(m.saves && saveSt && saveSt.ok),
    harvest: !!(m.harvest && harvestSt && harvestSt.ok),
    files: !!m.files,
    levelEditor: !!m.levelEditor
  };

  // 1. Движок и целостность репозитория.
  add('engine.known', true, true, 'движок ' + key + ' (' + engineName(key, rgssVersion) + ')');
  add('repo.root', isDir(repoRoot), true, 'корень репозитория: ' + repoRoot);
  const engFile = path.join(repoRoot, 'server', 'engine.js');
  const engOk = isFile(engFile) && !!(engineLib && typeof engineLib.detectEngineInfo === 'function');
  add('repo.engine', engOk, true, engOk ? 'server/engine.js загружен (detectEngineInfo)' : 'server/engine.js не найден или не загружается');

  // 2. Exe (только checkGame).
  if (o.exePath) {
    add('exe.exists', true, true, path.basename(o.exePath) + ' (' + (o.exeSize || 0) + ' байт)');
  }

  // 3. Каталог игры и маркерные проверки.
  if (gameDir) {
    const dirOk = isDir(gameDir);
    add('game.dir', dirOk, true, 'каталог игры: ' + gameDir);
    if (dirOk) {
      const gc = collectGameChecks(key, gameDir, { rgssVersion: rgssVersion, repoRoot: repoRoot, exePath: o.exePath, info: info });
      for (const c of gc) checks.push(c);
    } else {
      add('game.markers', false, false, 'каталог игры не существует — маркеры не проверены');
    }
  }

  // 4. RGSS: авто-патчер Ruby 1.8 для XP/VX.
  if (key === 'rgss') {
    const auto = moduleStatus(repoRoot, 'rgssscripts');
    if (rgssVersion === 1 || rgssVersion === 2) {
      add('rgss.autopatcher', auto.ok, true, auto.ok
        ? 'авто-патчер Ruby 1.8 (server/rgssscripts.js) на месте — обязателен для ' + (rgssVersion === 1 ? 'XP (RGSS1)' : 'VX (RGSS2)')
        : 'server/rgssscripts.js не найден — XP/VX требуют авто-патчер Ruby 1.8');
      notes.push('RGSS' + rgssVersion + ' (' + (rgssVersion === 1 ? 'XP' : 'VX') + '): в 0.92 поддерживается — авто-патчер Ruby 1.8 готовит исправленную копию Scripts.*');
    } else if (rgssVersion === 3) {
      add('rgss.autopatcher', true, false, 'VX Ace (RGSS3): авто-патчер Ruby 1.8 не требуется');
    } else {
      add('rgss.autopatcher', auto.ok, false, 'версия RGSS не определена: авто-патчер ' + (auto.ok ? 'найден' : 'не найден'));
      warnings.push('RGSS: версия не определена (ни .rvdata2, ни .rxdata, ни .rvdata)');
    }
  }

  // 5. Hook-файлы / офлайн-модули.
  const hookFiles = HOOK_FILES[key] || [];
  if (hookFiles.length && (m.hook === 'live' || m.hook === 'offline')) {
    const missing = hookFiles.filter(f => !isFile(path.join(repoRoot, f)));
    const required = m.hook === 'live';
    add('hook.files', missing.length === 0, required, missing.length === 0
      ? 'hook-файлы на месте: ' + hookFiles.join(', ')
      : 'отсутствуют hook-файлы: ' + missing.join(', '));
    if (missing.length) warnings.push('hook-файлы не найдены: ' + missing.join(', '));
  }
  const offlineMods = OFFLINE_MODULES[key] || [];
  if (offlineMods.length) {
    const missing = offlineMods.filter(f => !isFile(path.join(repoRoot, f)));
    add('offline.modules', missing.length === 0, true, missing.length === 0
      ? 'офлайн-модули на месте: ' + offlineMods.join(', ')
      : 'отсутствуют офлайн-модули: ' + missing.join(', '));
  }

  // 6. Runtime-компоненты по движку.
  if (key === 'rgss') {
    add('runtime.mkxpZ', ready.runtime.mkxpZ, true, ready.runtime.mkxpZ
      ? 'runtime/mkxp-z/Game.x86_64.exe на месте'
      : 'runtime/mkxp-z/Game.x86_64.exe не найден');
    add('runtime.rgssLauncher', ready.runtime.rgssLauncher, true, ready.runtime.rgssLauncher
      ? 'runtime/rgss-launcher/ot_rgss_launcher.exe на месте'
      : 'runtime/rgss-launcher/ot_rgss_launcher.exe не найден');
  } else if (key === 'unity_mono') {
    add('runtime.bepinex', ready.runtime.bepinex, true, ready.runtime.bepinex
      ? 'hooks/unity/bepinex (BepInEx.dll/winhttp.dll) на месте'
      : 'hooks/unity/bepinex (BepInEx.dll/winhttp.dll) не найден');
  } else if (key === 'unity_il2cpp') {
    add('runtime.melonloader', ready.runtime.melonloader, true, ready.runtime.melonloader
      ? 'hooks/unity/melonloader/MelonLoader/net6/MelonLoader.dll на месте'
      : 'hooks/unity/melonloader/MelonLoader/net6/MelonLoader.dll не найден');
    add('runtime.dotnet6', ready.runtime.dotnet6, false, ready.runtime.dotnet6
      ? '.NET 6 runtime найден'
      : '.NET 6 runtime не найден (C:\\Program Files\\dotnet\\shared\\Microsoft.NETCore.App\\6.*) — MelonLoader/IL2CPP может не запуститься');
    if (!ready.runtime.dotnet6) {
      warnings.push('.NET 6 runtime не найден — требуется для MelonLoader (IL2CPP); проверка не блокирующая (required:false)');
    }
  } else if (key === 'ue') {
    add('runtime.ue4ss', ready.runtime.ue4ss, true, ready.runtime.ue4ss
      ? 'hooks/ue/ue4ss (UE4SS.dll + dwmapi.dll) на месте'
      : 'hooks/ue/ue4ss (UE4SS.dll и/или dwmapi.dll) не найден');
  }

  // 7. Soft-модули 0.92: редактор сохранений и сбор текста.
  if (key === 'other') {
    warnings.push('движок не распознан: доступны только файловые операции (fm)');
  }
  if (m.saves) {
    const ok = !!(saveSt && saveSt.ok);
    const formats = (m.saveFormats || []).join(', ');
    add('module.saveeditor', ok, false, ok
      ? 'модуль server/saveeditor.js загружен; форматы: ' + formats
      : 'модуль server/saveeditor.js недоступен (' + ((saveSt && saveSt.error) || 'нет файла') + ') — редактор сохранений (' + formats + ') отключён');
    if (!ok) warnings.push('редактор сохранений: server/saveeditor.js не найден/не загружается — форматы ' + formats);
    notes.push('редактор сохранений 0.92: ' + formats + ' — ' + (ok ? 'модуль доступен' : 'модуль отсутствует в сборке'));
  }
  if (m.harvest) {
    const ok = !!(harvestSt && harvestSt.ok);
    add('module.textharvest', ok, false, ok
      ? 'модуль server/textharvest.js загружен — сбор текста доступен'
      : 'модуль server/textharvest.js недоступен (' + ((harvestSt && harvestSt.error) || 'нет файла') + ') — сбор текста отключён');
    if (!ok) warnings.push('сбор текста (harvest): server/textharvest.js не найден/не загружается');
  }

  // 8. Статус и балл.
  let status = m.status;
  const failedRequired = checks.filter(c => c.required && !c.ok);
  if (status === 'supported' && failedRequired.length) status = 'partial';
  else if (status === 'partial' && failedRequired.length) status = 'unsupported';
  let score = STATUS_BASE[m.status] != null ? STATUS_BASE[m.status] : 25;
  for (const c of checks) {
    if (!c.ok) score -= c.required ? 10 : 2;
  }
  if (score < 0) score = 0;
  if (score > 100) score = 100;
  score = Math.round(score);

  return {
    ok: true,
    version: VERSION,
    engine: key,
    rgssVersion: rgssVersion,
    engineName: engineName(key, rgssVersion),
    status: status,
    score: score,
    capabilities: capabilities,
    checks: checks,
    warnings: warnings,
    notes: notes,
    markers: (info && Array.isArray(info.markers)) ? info.markers.slice() : [],
    root: gameDir || repoRoot,
    repoRoot: repoRoot
  };
}

// ------------------------------------------------------------
// checkGame(gameExe, opts) — никогда не бросает.
// opts: { root? } — корень OpenTranslator (по умолчанию repoRoot).
// ------------------------------------------------------------
function checkGame(gameExe, opts) {
  let root = '';
  try {
    const o = (opts && typeof opts === 'object') ? opts : {};
    if (typeof gameExe !== 'string' || !gameExe.trim()) {
      return errorReport('exe.path', 'путь к exe пуст или не является строкой', '');
    }
    const resolved = path.resolve(gameExe.trim());
    root = path.dirname(resolved);
    const st = statSafe(resolved);
    if (!st) return errorReport('exe.exists', 'exe не найден: ' + resolved, root);
    if (!st.isFile()) {
      return errorReport('exe.exists', st.isDirectory() ? 'передан каталог, а не exe: ' + resolved : 'путь не является файлом: ' + resolved, root);
    }
    const info = detectInfoSafe(resolved);
    let key = info.engine || 'other';
    const runtime = info.runtime || '';
    // Tauri/WebView2: engine.js детектирует как nw с runtime tauri-webview
    // или webview-or-tauri — в матрице 0.92 это отдельный ключ tauri.
    if (key === 'nw' && (runtime === 'tauri-webview' || runtime === 'webview-or-tauri')) key = 'tauri';
    const rep = checkEngine(key, {
      gameDir: root,
      rgssVersion: info.rgssVersion,
      root: o.root,
      _info: info,
      _exe: resolved,
      _exeSize: st.size
    });
    if (key === 'tauri') {
      rep.notes.unshift('детектор engine.js: nw (runtime=' + (runtime || 'tauri-webview') + ') — классифицировано как Tauri/WebView2');
    }
    return rep;
  } catch (e) {
    return errorReport('compat.error', 'внутренняя ошибка проверки: ' + String((e && e.message) || e), root);
  }
}

// ------------------------------------------------------------
// checkEngine(engine, {gameDir?, rgssVersion?, root?}) — никогда не бросает.
// root — корень OpenTranslator для проверки hook/runtime/модулей.
// ------------------------------------------------------------
function checkEngine(engine, opts) {
  let rootFallback = '';
  try {
    const o = (opts && typeof opts === 'object') ? opts : {};
    const gameDir = (typeof o.gameDir === 'string' && o.gameDir.trim()) ? path.resolve(o.gameDir.trim()) : null;
    rootFallback = gameDir || normRoot(o.root);

    const keyRaw = typeof engine === 'string' ? engine.trim().toLowerCase() : '';
    if (!keyRaw || !MATRIX[keyRaw]) {
      const shown = (engine === undefined || engine === null || engine === '') ? '(пусто)' : String(engine);
      return errorReport('engine.known', 'неизвестный движок: ' + shown, rootFallback);
    }
    const repoRoot = normRoot(o.root);
    let info = (o._info && typeof o._info === 'object') ? o._info : null;
    if (!info && gameDir) info = detectInfoSafe(gameDir);

    let rgssVersion = null;
    if (keyRaw === 'rgss') {
      const rawV = o.rgssVersion;
      if (rawV === 1 || rawV === 2 || rawV === 3) rgssVersion = rawV;
      else if (typeof rawV === 'string' && /^[123]$/.test(rawV.trim())) rgssVersion = Number(rawV.trim());
      else if (info && info.engine === 'rgss' && (info.rgssVersion === 1 || info.rgssVersion === 2 || info.rgssVersion === 3)) {
        rgssVersion = info.rgssVersion;
      }
    }

    return buildReport(keyRaw, {
      repoRoot: repoRoot,
      gameDir: gameDir,
      rgssVersion: rgssVersion,
      info: info,
      exePath: o._exe || null,
      exeSize: o._exeSize || 0
    });
  } catch (e) {
    return errorReport('compat.error', 'внутренняя ошибка проверки движка: ' + String((e && e.message) || e), rootFallback);
  }
}

// ------------------------------------------------------------
// checkMatrix(items, opts):
//   items — массив exe-путей или [{exe, name}];
//   opts  — { includePaths?:boolean (по умолчанию false), root? }.
// Возвращает { ok, version, total, counts:{byEngine, byStatus}, rows }.
// В rows: { name, engine, status, score, warningsCount[, exe] }.
// ------------------------------------------------------------
function checkMatrix(items, opts) {
  try {
    const o = (opts && typeof opts === 'object') ? opts : {};
    const list = Array.isArray(items) ? items : [];
    const includePaths = o.includePaths === true;
    const byEngine = {};
    for (const k of ENGINE_IDS) byEngine[k] = 0;
    const byStatus = { supported: 0, partial: 0, unsupported: 0, error: 0 };
    const rows = [];

    for (const item of list) {
      let exe = '';
      let name = '';
      if (typeof item === 'string') {
        exe = item;
      } else if (item && typeof item === 'object') {
        exe = typeof item.exe === 'string' ? item.exe : '';
        name = typeof item.name === 'string' ? item.name : '';
      }
      let rep;
      try {
        rep = checkGame(exe, { root: o.root });
      } catch (e) {
        rep = errorReport('compat.error', 'ошибка checkMatrix: ' + String((e && e.message) || e), '');
      }
      const eng = (rep && rep.engine && byEngine[rep.engine] !== undefined) ? rep.engine : 'other';
      const st = (rep && byStatus[rep.status] !== undefined) ? rep.status : 'error';
      byEngine[eng] = (byEngine[eng] || 0) + 1;
      byStatus[st] = (byStatus[st] || 0) + 1;
      if (!name) {
        if (exe && String(exe).trim()) {
          const resolved = path.resolve(String(exe).trim());
          name = path.basename(path.dirname(resolved)) || path.basename(resolved);
        } else {
          name = '(без exe)';
        }
      }
      const row = {
        name: name,
        engine: eng,
        status: st,
        score: rep && typeof rep.score === 'number' ? rep.score : 0,
        warningsCount: rep && Array.isArray(rep.warnings) ? rep.warnings.length : 0
      };
      if (includePaths) {
        row.exe = (exe && String(exe).trim()) ? path.resolve(String(exe).trim()) : '';
      }
      rows.push(row);
    }

    return {
      ok: Array.isArray(items),
      version: VERSION,
      total: rows.length,
      counts: { byEngine: byEngine, byStatus: byStatus },
      rows: rows
    };
  } catch (e) {
    const byEngine = {};
    for (const k of ENGINE_IDS) byEngine[k] = 0;
    return {
      ok: false,
      version: VERSION,
      total: 0,
      counts: { byEngine: byEngine, byStatus: { supported: 0, partial: 0, unsupported: 0, error: 0 } },
      rows: []
    };
  }
}

module.exports = { ENGINES, checkEngine, checkGame, checkMatrix, readiness, VERSION };
