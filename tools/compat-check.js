#!/usr/bin/env node
'use strict';
// ============================================================
// OpenTranslator 0.92 — CLI проверки совместимости (tools/compat-check.js).
//
//   node tools/compat-check.js --exe=<path>
//   node tools/compat-check.js --library=<library.json>
//   node tools/compat-check.js --dirs="F:\a;G:\b" [--depth=2] [--limit=500]
//   node tools/compat-check.js ... [--json=<out.json>] [--include-paths]
//
// Без зависимостей. Печатает таблицу и итоги по движкам/статусам;
// --json=<file> пишет результат checkMatrix в JSON (--json=- — в stdout).
// Код выхода 0 — проверка выполнена; 2 — ошибка аргументов/чтения/записи.
// ============================================================
const fs = require('fs');
const path = require('path');
const compat = require('../server/compat.js');

let detectEngineInfo = null;
try { detectEngineInfo = require('../server/engine.js').detectEngineInfo; } catch (e) { detectEngineInfo = null; }

const USAGE = [
  'Использование:',
  '  node tools/compat-check.js --exe=<path>',
  '  node tools/compat-check.js --library=<library.json>',
  '  node tools/compat-check.js --dirs="F:\\a;G:\\b" [--depth=2] [--limit=500]',
  '  node tools/compat-check.js ... [--json=<out.json>] [--include-paths] [--root=<dir>]',
  '',
  '  --exe=<path>       проверить один exe (можно несколько через ;)',
  '  --library=<file>   все записи library.json (массив или {items|games})',
  '  --dirs=<a;b>       сканировать каталоги на exe-кандидаты (исключая',
  '                     setup/uninstall/crash/helper/notification)',
  '  --depth=N          глубина сканирования --dirs (по умолчанию 2)',
  '  --limit=N          максимум exe-кандидатов (по умолчанию 500)',
  '  --json=<file>      записать результат в JSON (--json=- — в stdout)',
  '  --include-paths    включить пути exe в JSON (в таблице пути печатаются всегда)',
  '  --root=<dir>       корень OpenTranslator (по умолчанию — на уровень выше tools/)',
  ''
].join('\n');

function splitList(v) {
  return String(v == null ? '' : v).split(/[;\n]+/).map(s => s.trim()).filter(Boolean);
}

function clampInt(v, def, min, max) {
  const n = parseInt(String(v), 10);
  if (!Number.isFinite(n)) return def;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function parseArgs(argv) {
  const o = {
    exes: [],
    libraries: [],
    dirs: [],
    json: null,
    includePaths: false,
    depth: 2,
    limit: 500,
    root: undefined,
    help: false,
    unknown: []
  };
  for (const a of argv) {
    if (a === '--help' || a === '-h' || a === '/?') { o.help = true; continue; }
    if (a === '--include-paths' || a === '--paths') { o.includePaths = true; continue; }
    const m = /^--([a-z-]+)=(.*)$/i.exec(a);
    if (!m) {
      if (!String(a).startsWith('--')) o.exes.push(a);
      else o.unknown.push(a);
      continue;
    }
    const k = m[1].toLowerCase();
    const v = m[2];
    if (k === 'exe') { for (const p of splitList(v)) o.exes.push(p); }
    else if (k === 'library') o.libraries.push(v);
    else if (k === 'dirs') { for (const p of splitList(v)) o.dirs.push(p); }
    else if (k === 'json') o.json = v;
    else if (k === 'depth') o.depth = clampInt(v, 2, 0, 8);
    else if (k === 'limit') o.limit = clampInt(v, 500, 1, 100000);
    else if (k === 'root') o.root = v;
    else if (k === 'include-paths') o.includePaths = !(v === '0' || v === 'false');
    else o.unknown.push(a);
  }
  return o;
}

// ------------------------------------------------------------
// Чтение library.json (формат server/library.js — массив записей).
// ------------------------------------------------------------
function readLibrary(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  let arr;
  if (Array.isArray(raw)) arr = raw;
  else if (raw && Array.isArray(raw.items)) arr = raw.items;
  else if (raw && Array.isArray(raw.games)) arr = raw.games;
  else arr = [];
  const out = [];
  for (const rec of arr) {
    if (!rec) continue;
    if (typeof rec === 'string') {
      if (rec.trim()) out.push({ exe: rec.trim(), name: '' });
      continue;
    }
    if (typeof rec !== 'object') continue;
    let exe = typeof rec.exe === 'string' ? rec.exe : '';
    if (!exe && typeof rec.path === 'string' && /\.exe$/i.test(rec.path)) exe = rec.path;
    if (!exe) continue;
    out.push({ exe: exe, name: typeof rec.name === 'string' ? rec.name : '' });
  }
  return out;
}

// ------------------------------------------------------------
// Отбор exe-кандидатов: исключаем setup/uninstall/crash/helper/notification.
// ------------------------------------------------------------
const AUX_EXE_RE = /^(notification_helper|crashpad_handler|chrome_crashpad_handler|elevation_service|nacl64|unitycrashhandler\d*|unins\d*|uninst(all)?|vcredist.*|dxsetup|dotnet.*)(\.exe)?$/i;
const TOOL_EXE_RE = /^(config|nwjc|xp3pack|mtool_config|mtool_game|ot_rgss_launcher|.*checker.*|.*check\.?tool.*)(\.exe)?$/i;
const EXCLUDE_WORDS = new Set(['setup', 'uninstall', 'uninstaller', 'installer', 'helper', 'notification', 'crashpad', 'crashhandler', 'crashreporter']);

function wordsOf(name) {
  return String(name || '')
    .replace(/\.exe$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-\.]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function isExcludedExe(name) {
  const base = path.basename(String(name || ''));
  if (!base) return false;
  if (AUX_EXE_RE.test(base)) return true;
  if (/crash(reporter|handler|pad|dump)|notification.?helper/i.test(base)) return true;
  const words = wordsOf(base);
  if (words.some(w => EXCLUDE_WORDS.has(w))) return true;
  const joined = words.join('');
  return /crash(reporter|handler|pad|dump)/.test(joined);
}

// Приоритет: 3 — обычный exe, 2 — утилита, 1 — служебный/исключённый.
function exeRank(name) {
  const base = path.basename(String(name || ''));
  if (isExcludedExe(base)) return 1;
  if (TOOL_EXE_RE.test(base)) return 2;
  return 3;
}

// Выбор одного игрового exe в каталоге: сначала обычные exe, затем утилиты;
// предпочитаем тот, что распознан детектором (engine != other).
function pickBestExe(dir, exeNames) {
  const ranked = exeNames.slice().sort((a, b) => exeRank(b) - exeRank(a));
  let fallback = null;
  for (const name of ranked) {
    const exe = path.join(dir, name);
    if (!fallback) fallback = exe;
    let info = null;
    try { info = detectEngineInfo ? detectEngineInfo(exe) : null; } catch (e) { info = null; }
    if (info && info.engine && info.engine !== 'other') return exe;
  }
  return fallback;
}

function scanDirs(roots, opts) {
  const o = opts || {};
  const maxDepth = Number.isFinite(o.depth) ? o.depth : 2;
  const limit = Number.isFinite(o.limit) ? o.limit : 500;
  const out = [];
  const seen = new Set();
  if (limit <= 0) return out;

  function addExe(exe, hintName) {
    if (out.length >= limit) return;
    let resolved;
    try { resolved = path.resolve(exe); } catch (e) { return; }
    const key = resolved.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const name = hintName || path.basename(path.dirname(resolved)) || path.basename(resolved);
    out.push({ exe: resolved, name: name });
  }

  function scanDir(dir, depth) {
    if (out.length >= limit) return;
    const ents = (() => {
      try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return []; }
    })();
    if (!ents.length) return;

    const exeNames = ents
      .filter(e => e.isFile() && /\.exe$/i.test(e.name) && !isExcludedExe(e.name))
      .map(e => e.name);
    if (exeNames.length) {
      const best = pickBestExe(dir, exeNames);
      if (best) addExe(best, path.basename(dir) || path.basename(best));
    }
    if (depth >= maxDepth) return;
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      if (/^(node_modules|\.git|System Volume Information|\$RECYCLE\.BIN)$/i.test(e.name)) continue;
      scanDir(path.join(dir, e.name), depth + 1);
      if (out.length >= limit) return;
    }
  }

  for (const raw of (Array.isArray(roots) ? roots : [])) {
    if (out.length >= limit) break;
    const r = String(raw || '').trim();
    if (!r) continue;
    let st = null;
    try { st = fs.statSync(r); } catch (e) { st = null; }
    if (!st) continue;
    if (st.isDirectory()) scanDir(path.resolve(r), 0);
    else if (st.isFile() && /\.exe$/i.test(r) && !isExcludedExe(r)) addExe(r, path.basename(path.dirname(path.resolve(r))));
  }
  return out;
}

function defaultName(exe) {
  const resolved = path.resolve(String(exe || ''));
  const dir = path.dirname(resolved);
  const base = path.basename(dir);
  if (base && base !== '.' && base !== path.parse(resolved).root) return base;
  return path.basename(resolved, path.extname(resolved));
}

function collectItems(o) {
  const items = [];
  const seen = new Set();
  const push = (exe, name) => {
    if (typeof exe !== 'string' || !exe.trim()) return;
    const resolved = path.resolve(exe.trim());
    const key = resolved.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ exe: resolved, name: (name && String(name).trim()) ? String(name).trim() : defaultName(resolved) });
  };

  for (const exe of o.exes) push(exe, '');

  for (const lib of o.libraries) {
    const recs = readLibrary(lib);
    for (const rec of recs) push(rec.exe, rec.name || '');
  }

  if (o.dirs.length) {
    const remaining = Math.max(0, (o.limit || 500) - items.length);
    if (remaining > 0) {
      for (const rec of scanDirs(o.dirs, { depth: o.depth, limit: remaining })) push(rec.exe, rec.name || '');
    }
  }
  return items;
}

// ------------------------------------------------------------
// Печать таблицы и итогов.
// ------------------------------------------------------------
function pad(s, n) {
  s = String(s == null ? '' : s);
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}

function printTable(res) {
  const lines = [];
  lines.push('OpenTranslator ' + res.version + ' — проверка совместимости: ' + res.total + ' шт.');
  lines.push(pad('СТАТУС', 11) + ' ' + pad('ДВИЖОК', 14) + ' ' + pad('БАЛЛ', 4) + ' ' + pad('WARN', 4) + ' ИГРА / EXE');
  for (const row of res.rows) {
    lines.push(
      pad(row.status, 11) + ' ' +
      pad(row.engine, 14) + ' ' +
      pad(row.score, 4) + ' ' +
      pad(row.warningsCount, 4) + ' ' +
      (row.name || '') + (row.exe ? '  [' + row.exe + ']' : '')
    );
  }
  lines.push('');
  lines.push('Итоги по движкам:');
  let anyEngine = false;
  for (const k of Object.keys(res.counts.byEngine)) {
    if (!res.counts.byEngine[k]) continue;
    anyEngine = true;
    lines.push('  ' + pad(k, 14) + ' ' + res.counts.byEngine[k]);
  }
  if (!anyEngine) lines.push('  (нет)');
  lines.push('Итоги по статусам:');
  let anyStatus = false;
  for (const k of Object.keys(res.counts.byStatus)) {
    if (!res.counts.byStatus[k]) continue;
    anyStatus = true;
    lines.push('  ' + pad(k, 14) + ' ' + res.counts.byStatus[k]);
  }
  if (!anyStatus) lines.push('  (нет)');
  try {
    const r = compat.readiness();
    lines.push('Окружение: Node ' + r.node.version + ' (ok=' + r.node.ok + ', zstd=' + r.node.zstd + '), runtime ok=' + r.ok +
      (r.warnings.length ? ', предупреждений: ' + r.warnings.length : ''));
  } catch (e) { /* окружение не критично для таблицы */ }
  console.log(lines.join('\n'));
}

function main(argv) {
  const o = parseArgs(typeof argv !== 'undefined' ? argv : process.argv.slice(2));
  if (o.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  let items;
  try {
    items = collectItems(o);
  } catch (e) {
    console.error('Ошибка чтения источников: ' + String((e && e.message) || e));
    return 2;
  }
  if (!items.length) {
    console.error('Не найдено ни одного exe для проверки.');
    console.error(USAGE);
    return 2;
  }
  const res = compat.checkMatrix(items, { includePaths: true, root: o.root });
  if (o.json === '-') {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return 0;
  }
  printTable(res);
  if (o.json) {
    try {
      const out = path.resolve(o.json);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(res, null, 2) + '\n', 'utf8');
      console.log('JSON: ' + out);
    } catch (e) {
      console.error('Не удалось записать JSON: ' + String((e && e.message) || e));
      return 2;
    }
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { parseArgs, collectItems, scanDirs, readLibrary, isExcludedExe, exeRank, pickBestExe };
