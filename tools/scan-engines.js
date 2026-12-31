#!/usr/bin/env node
'use strict';
// Классификация всех игр в корнях (OT_SCAN_ROOTS) по движкам (для живых тестов по КАЖДОМУ движку).
// renpy/mv/rgss/krkr/wolf — через batch.detectEngine; остальные — по маркерам:
// nw (package.json+www/index.html/js без rpg_core), godot (*.pck), unity mono
// (*_Data/Managed/Assembly-CSharp.dll), unity il2cpp (GameAssembly.dll), ue (Content/Paks).
const fs = require('fs');
const path = require('path');
const { detectEngine } = require('../server/batch.js');
// Корни для сканирования: через env OT_SCAN_ROOTS (через запятую) или C:/Games.
const ROOTS = String(process.env.OT_SCAN_ROOTS || 'C:/Games').split(',').map(s => s.trim()).filter(Boolean);

// --- Выбор игрового exe в каталоге игры -------------------------------------
// В папке игры часто лежит несколько .exe: сам бинарь игры + служебные
// «помощники». Запуск помощника НЕ поднимает игру (NW.js/Chromium:
// notification_helper.exe живёт ~1с и выходит, хук не успевает прислать hello;
// crashpad_handler.exe — крэш-репортер; Wolf: Config.exe — утилита настроек,
// игра = Game.exe/GamePro.exe; KiriKiri: エンジン設定.exe, Xp3Pack.exe и пр.).
// Раньше брался ПЕРВЫЙ exe из readdir — и в nw/godot/wolf попадали помощники
// (2 NW-игры раунда 2 и 5 wolf-игр запускались не тем бинарём).
//
// AUX: никогда не игровой бинарь (берём только если других exe нет вовсе).
const AUX_EXE = /^(notification_helper|crashpad_handler|chrome_crashpad_handler|elevation_service|nacl64|unitycrashhandler\d*|unins\d*|uninst|uninstall|vcredist.*|dxsetup|dotnet.*)(\.exe)?$/i;
// TOOL: утилиты рядом с игрой (настройки/упаковка/проверка) — уступают
// обычному exe, но лучше, чем ничего, если других нет.
const TOOL_EXE = /^(config|nwjc|xp3pack|mtool_config|mtool_game|setup.*(patcher|autotranslator).*|.*設定.*|.*破損チェック.*|.*checker.*|.*check\.?tool.*)(\.exe)?$/i;

// Приоритет кандидата: 3 — обычный exe, 2 — утилита, 1 — служебный помощник.
function exeRank(name) {
  const b = path.basename(String(name || ''));
  if (AUX_EXE.test(b)) return 1;
  if (TOOL_EXE.test(b)) return 2;
  return 3;
}

// Упорядоченный список exe каталога: сначала игровые, в конце помощники.
// Внутри одного ранга порядок readdir сохраняется (sort стабилен).
function rankExes(names) {
  return names.slice().sort((a, b) => exeRank(b) - exeRank(a));
}

// Служебный ли это «помощник» (не игровой бинарь).
function isAuxExe(name) { return exeRank(name) === 1; }

function classifyExe(exe) {
  const base = detectEngine(exe);
  if (base !== 'other') return base;
  const d = path.dirname(exe);
  let ents = [];
  try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return 'other'; }
  const names = ents.map(e => e.name);
  const dirs = ents.filter(e => e.isDirectory());
  try {
    if (names.includes('GameAssembly.dll') || dirs.some(e => /il2cpp/i.test(e.name))) return 'unity_il2cpp';
    for (const e of dirs) if (/_Data$/i.test(e.name) && fs.existsSync(path.join(d, e.name, 'Managed', 'Assembly-CSharp.dll'))) return 'unity_mono';
  } catch (e) { }
  if (names.some(n => /\.pck$/i.test(n)) && names.some(n => /\.exe$/i.test(n))) return 'godot';
  if (names.includes('package.json') && (names.includes('www') || names.includes('index.html'))) {
    // NW.js-обёртка вне MV (MV уже отсеян detectEngine)
    return 'nw';
  }
  // UE: Content/Paks у exe или на уровень выше
  for (const b of [d, path.dirname(d)]) {
    try { if (fs.existsSync(path.join(b, 'Content', 'Paks'))) return 'ue'; } catch (e) { }
  }
  return 'other';
}

const out = {};
// Выбор exe игры в каталоге: первый (по приоритету) exe с определённым
// движком, иначе первый по приоритету (движок 'other').
function pickExe(dir, exeNames) {
  const exes = exeNames.filter(n => /\.exe$/i.test(n));
  let best = null;
  for (const name of rankExes(exes)) {
    const ex = path.join(dir, name);
    const c = classifyExe(ex);
    if (c !== 'other') return { exe: ex, engine: c };
    if (!best) best = { exe: ex, engine: 'other' };
  }
  return best;
}
function walk(root) {
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return; }
  for (const e of ents) {
    const p = path.join(root, e.name);
    if (!e.isDirectory()) continue;
    let subs = [];
    try { subs = fs.readdirSync(p, { withFileTypes: true }); } catch (x) { continue; }
    const exes = subs.filter(s => s.isFile() && /\.exe$/i.test(s.name));
    if (exes.length) {
      // выбираем игровой exe (служебные помощники — в конец очереди)
      const best = pickExe(p, exes.map(s => s.name));
      if (best) (out[best.engine] = out[best.engine] || []).push({ exe: best.exe, name: e.name });
    } else if (root === ROOTS[0] || /^(Maybe|Not|Progress)$/i.test(e.name)) {
      walk(p); // подпапка-категория: <корень>/<категория>/<игра>
    }
  }
}
if (require.main === module) {
  for (const r of ROOTS) walk(r);
  const summary = {};
  for (const k of Object.keys(out)) summary[k] = out[k].length;
  // data/ может отсутствовать в свежей копии — создаём, иначе writeFileSync падает
  fs.mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'engine-scan.json'), JSON.stringify({ summary, by: out }, null, 1));
  console.log(JSON.stringify(summary));
}

module.exports = { classifyExe, pickExe, rankExes, exeRank, isAuxExe, AUX_EXE, TOOL_EXE };
