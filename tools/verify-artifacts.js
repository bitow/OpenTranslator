#!/usr/bin/env node
'use strict';
// ============================================================
// OpenTranslator — артефактная верификация движков БЕЗ рантайм-hello.
//
// У godot / krkr / wolf нет хука, который шлёт POST /api/hook/hello
// (маркер ot_hook_ok.json), — это по конструкции:
//   • godot  — шов A: переведённый текстовый ресурс вшивается в ot-tr/patch.pck,
//              запуск добавляет --main-pack (launch.godotMainPackArgs);
//              шов B (бинарь с disable_path_overrides, --main-pack не
//              принимает): оригинальный .pck переписывается на месте
//              (.otbak рядом; verifyGodotInplace, godotseam/godottext);
//   • krkr   — scn.translateKrkrGame: loose ot-tr/scenario/*.ks (+хук
//              addAutoPath в AfterInit2.tjs) для xp3-игр ЛИБО перевод
//              .ks на месте в data/ с бэкапом .otbak;
//   • wolf   — installWolfHook: серверный маркер рабочего каталога
//              ot-tr/wolf/ot_wolf.json (data-level шов, рантайм-хука нет).
// Поэтому здесь проверяется НАЛИЧИЕ самих артефактов перевода: если их
// нет — скрипт сам вызывает установку/сборку (installWolfHook /
// scn.translateKrkrGame / сборку patch.pck кодом godotwrite.repackPck,
// тем же, что в tools/godot-patch-build.js).
//
// Запуск:
//   node tools/verify-artifacts.js [--per=10] [--engines=godot,krkr,wolf]
//        [--out=artifacts-report.json] [--translate=auto|engine|marker]
//        [--bridge=http://127.0.0.1:37993] [--via=direct|server] [--port=37993]
//        [--max-mb=1024] [--tr-max=8] [--lines=4] [--launch-wait=10000]
//
//   --via=direct  — require серверных модулей напрямую (быстро, без сервера);
//   --via=server  — поднять server/index.js на --port и дёргать API
//                   (POST /api/launch + убийство игры через ~10с,
//                    POST /api/godot/build, POST /api/krkr/translate);
//   --translate   — auto: пробный перевод движком из data/config.json,
//                   при недоступности — маркер-переводчик '[RU] …'.
//
// Отчёт: data/artifacts-report.json
//   { godot: {total, ok, fail, reasons, examples[]},
//     krkr:  {...}, wolf: {...}, meta: {...} }
// ============================================================
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const http = require('http');

const OT = path.resolve(__dirname, '..');
const DATA = path.join(OT, 'data');

const args = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([a-z0-9-]+)(?:=(.*))?$/i.exec(a);
  if (m) args[m[1]] = m[2] === undefined ? true : m[2];
}
const PER = Number(args.per) || 10;
const ENGINES = String(args.engines || 'godot,krkr,wolf').split(',').map(s => s.trim()).filter(Boolean);
const OUT = path.join(DATA, String(args.out || 'artifacts-report.json'));
const VIA = String(args.via || 'direct');
const PORT = Number(args.port) || 37993;
const MAX_MB = Number(args['max-mb']) || 1024;
const TR_MAX = Number(args['tr-max']) || 8;        // максимум переводов на игру (бюджет сети)
const TR_LINES = Number(args.lines) || 4;          // строк .po на одну сборку patch.pck
const LAUNCH_WAIT = Number(args['launch-wait']) || 10000;
const BRIDGE = args.bridge ? String(args.bridge) : '';
const TR_MODE = String(args.translate || 'auto');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const short = (e) => String((e && e.message) || e || '').slice(0, 140);
const JA_RE = /[\u3040-\u30ff\u4e00-\u9fff]/;
const CYR_RE = /[\u0400-\u04FF]/;

// Серверные модули (direct-режим; в server-режиме — только для верификации).
const launch = require('../server/launch');
const godot = require('../server/godot');
const gw = require('../server/godotwrite');
const godottext = require('../server/godottext');
const godotseam = require('../server/godotseam');
const scn = require('../server/scn');
const enginesLib = require('../server/engines');
const { Config } = require('../server/config');

let _cfg = null;
function cfg() {
  if (!_cfg) _cfg = new Config(path.join(DATA, 'config.json')).load();
  return _cfg;
}

// ------------------------------------------------------------ HTTP helpers
function api(method, p, body, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const rq = http.request({
      host: '127.0.0.1', port: port || PORT, path: p, method, agent: false,
      headers: payload
        ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Connection: 'close' }
        : { Connection: 'close' }
    }, (r) => {
      let b = '';
      r.on('data', (d) => { b += d; });
      r.on('end', () => {
        try { resolve({ status: r.statusCode, json: JSON.parse(b || '{}') }); }
        catch (e) { resolve({ status: r.statusCode, text: b.slice(0, 400) }); }
      });
    });
    rq.setTimeout(timeoutMs || 300000, () => rq.destroy(new Error('timeout ' + p)));
    rq.on('error', reject);
    if (payload) rq.write(payload);
    rq.end();
  });
}

function killPid(pid) {
  try { cp.execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch (e) { /* уже мёртв */ }
}

// ------------------------------------------------------------ Переводчик
// Один переводчик на игру: кэш + бюджет вызовов (сеть/время под контролем).
function boundedTr(fn, max) {
  const cache = new Map();
  let used = 0;
  return async (text) => {
    const key = String(text);
    if (cache.has(key)) return cache.get(key);
    if (used >= max) return key;               // бюджет исчерпан — строка без изменений
    used++;
    let out = key;
    try { out = await fn(key); } catch (e) { out = key; }
    if (!out || typeof out !== 'string') out = key;
    cache.set(key, out);
    return out;
  };
}

function bridgeTr(base, gameExe) {
  return (text) => new Promise((resolve, reject) => {
    let u; try { u = new URL(base); } catch (e) { return reject(e); }
    const body = JSON.stringify({ text: text, gameExe: gameExe });
    const rq = http.request({
      hostname: u.hostname, port: u.port || 80,
      path: (u.pathname && u.pathname !== '/') ? u.pathname : '/api/game/translate',
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 90000
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (j && j.translated) resolve(j.translated); else reject(new Error('bridge: нет translated'));
        } catch (e) { reject(e); }
      });
    });
    rq.on('error', reject);
    rq.on('timeout', () => { rq.destroy(); reject(new Error('bridge: timeout')); });
    rq.end(body);
  });
}

function engineTr() {
  const c = cfg();
  const from = c.get('fromLang') || 'ja', to = c.get('toLang') || 'ru';
  // lang — язык исходника, определённый по строкам ресурса (ja/en/es/…);
  // без него — fromLang из настроек.
  return (text, lang) => enginesLib.translate(text, lang || from, to, c.get('engine'), c.get('engines'), { fetch: globalThis.fetch });
}

// Режим перевода: engine:<id> | bridge:<url> | marker
async function resolveTrMode() {
  if (TR_MODE === 'marker') return 'marker';
  if (BRIDGE) return 'bridge:' + BRIDGE;
  if (TR_MODE === 'engine') return 'engine:' + (cfg().get('engine') || '?');
  try {
    const c = cfg();
    const t = await enginesLib.translate('こんにちは', 'ja', 'ru', c.get('engine'), c.get('engines'), { fetch: globalThis.fetch });
    if (t && CYR_RE.test(t)) return 'engine:' + c.get('engine');
  } catch (e) { /* движок недоступен — уходим на маркер */ }
  return 'marker';
}

function makeTr(mode, gameExe) {
  if (mode.startsWith('engine:')) return boundedTr(engineTr(), TR_MAX);
  if (mode.startsWith('bridge:')) return boundedTr(bridgeTr(BRIDGE, gameExe), TR_MAX);
  return boundedTr((t) => Promise.resolve('[RU] ' + t), TR_MAX);
}

// ============================================================ GODOT
// po-хелперы 1:1 из tools/godot-patch-build.js (скрипт не экспортирует их;
// сборка здесь тем же godotwrite.repackPck, что и в CLI — формат идентичен).
function poUnescape(s) {
  return String(s).replace(/\\(["\\nrt])/g, (m, c) => ({ n: '\n', r: '\r', t: '\t' }[c] || c));
}
function poEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
}
// Переводит первые limit single-line msgstr с JA-содержимым через translateFn.
async function translatePo(poText, translateFn, limit) {
  const lines = poText.split('\n');
  const translated = [];
  let done = 0;
  for (let i = 0; i < lines.length && done < limit; i++) {
    const m = lines[i].match(/^msgstr\s+"(.*)"\r?$/); // : CRLF-файлы
    if (!m) continue;
    const src = poUnescape(m[1]);
    if (!src.trim() || src.trim().length < 8 || !JA_RE.test(src)) continue;
    let dst;
    try { dst = await translateFn(src); } catch (e) { continue; }
    dst = String(dst || '').trim();
    if (!dst || dst === src) continue;
    lines[i] = 'msgstr "' + poEscape(dst) + '"';
    translated.push({ src, dst });
    done++;
  }
  return { text: lines.join('\n'), translated };
}

// Кандидат-ресурс перевода внутри пака: .po с японскими msgstr.
// Приоритет — «родные» ja-файлы игры (InternalTranslations/ja.po, locale/ja.po).
function findJaPoEntry(pk) {
  let best = null;
  let names = [];
  try { names = pk.names(); } catch (e) { return null; }
  for (const name of names) {
    if (!/\.po$/i.test(name)) continue;
    let raw = null;
    try { raw = pk.read(name); } catch (e) { continue; }
    if (!raw) continue;
    const text = raw.toString('utf8');
    let ja = 0, total = 0;
    for (const m of text.matchAll(/^msgstr\s+"(.*)"\r?$/gm)) {
      total++;
      if (JA_RE.test(m[1]) && poUnescape(m[1]).trim().length >= 8) ja++;
    }
    if (!ja) continue;
    let score = ja;
    if (/internaltranslations\/(ja|ja_jp)\.po$/i.test(name)) score += 100000;
    else if (/(^|\/)(ja|ja_jp|jp)\.po$/i.test(name)) score += 50000;
    else if (/internaltranslations\//i.test(name)) score += 10000;
    if (!best || score > best.score) best = { name: name, ja: ja, total: total, score: score, size: raw.length };
  }
  return best;
}

// Сборка ot-tr/patch.pck (шов A) — тот же пайплайн, что tools/godot-patch-build.js:
// текстовый ресурс (rec.textKind/rec.entry — из godottext.findTextEntry),
// переводим TR_LINES строк через tr → полный репак оригинала с overlay →
// ot-tr/patch.pck (версия формата пака — как у оригинала: v1..v4).
async function buildGodotPatch(g, tr, rec) {
  const dir = path.dirname(g.exe);
  const patch = path.join(dir, 'ot-tr', 'patch.pck');
  const pckPath = godot.findGamePck(dir, path.basename(g.exe));
  if (!pckPath) { rec.reason = 'no-pck'; return false; }
  let pk = null;
  try { pk = godot.openPck(pckPath); } catch (e) { rec.reason = 'pck-unreadable:' + short(e); return false; }
  const kind = rec.textKind, entry = rec.entry;
  if (!kind || !entry) { rec.reason = 'no-ja-po'; return false; }
  try {
    const raw = pk.read(entry);
    if (!raw) { rec.reason = 'entry-unreadable'; return false; }
    const res = await godottext.translateEntry(kind, raw, tr, TR_LINES);
    if (!res.translated.length) { rec.reason = 'translate-empty'; return false; }
    const buf = gw.repackPck(pckPath, { [entry.toLowerCase()]: res.data });
    fs.mkdirSync(path.dirname(patch), { recursive: true });
    fs.writeFileSync(patch, buf);
    // Проверка сразу после записи: битый пак не оставляем в папке игры.
    try { const chk = godot.openPck(patch); if (!chk || !chk.entries.length) throw new Error('пустой пак'); }
    catch (e) {
      try { fs.unlinkSync(patch); } catch (e2) { /* noop */ }
      rec.reason = 'patch-invalid-after-write:' + short(e);
      return false;
    }
    rec.built = true;
    rec.translated = res.translated.length;
    return true;
  } catch (e) { rec.reason = 'build-error:' + short(e); return false; }
}

// Шов B (in-place) для бинарей с disable_path_overrides: --main-pack такой
// бинарь не принимает (main.cpp: «compiled without support for path
// overrides» → аборт запуска), поэтому переписываем САМ оригинальный .pck
// (полный репак с overlay; оригинал — рядом .pck.otbak), плюс маркер
// ot-tr/inplace.json + ot-tr/inplace.bin (для re-apply при запуске).
async function verifyGodotInplace(g, ctx, rec, pckPath) {
  const p = godotseam.gamePaths(g.exe);
  const otbak = gw.inplaceBackupPath(pckPath);
  rec.artifact = pckPath;
  rec.seam = 'inplace-pck(+.otbak)';

  // 1. ensure: патча ещё нет (или он откатан / потерян маркер) — собираем и применяем
  let applied = false;
  if (fs.existsSync(otbak)) {
    try {
      const c = godot.openPck(pckPath).read(rec.entry);
      const b = godot.openPck(otbak).read(rec.entry);
      applied = !!(c && b && !c.equals(b));
    } catch (e) { applied = false; }
  }
  if (!applied || !fs.existsSync(p.marker) || !fs.existsSync(p.bin)) {
    // исходник перевода — оригинальный ресурс (из .otbak, если патч уже стоял:
    // в пропатченном паке он уже русский, кандидатов там нет)
    let pk = null;
    try { pk = godot.openPck(applied ? otbak : pckPath); } catch (e) { rec.reason = 'pck-unreadable:' + short(e); return rec; }
    const raw = pk.read(rec.entry);
    if (!raw) { rec.reason = 'entry-unreadable'; return rec; }
    let res = null;
    try { res = await godottext.translateEntry(rec.textKind, raw, ctx.tr, TR_LINES); }
    catch (e) { rec.reason = 'build-error:' + short(e); return rec; }
    if (!res || !res.translated.length) { rec.reason = 'translate-empty'; return rec; }
    try {
      const inst = godotseam.install(g.exe, { entry: rec.entry, kind: rec.textKind, lang: res.lang, translated: res.translated.length, data: res.data });
      rec.built = true;
      rec.translated = res.translated.length;
      if (!rec.via) rec.via = 'direct:' + inst.seam;
    } catch (e) { rec.reason = 'inplace-error:' + short(e); return rec; }
  }

  // 2. verify: пак читается, project.* на месте, переведённый ресурс отличается
  //    от бэкапа, а ВСЕ остальные записи совпадают с бэкапом по md5/size.
  let cur = null, base = null;
  try { cur = godot.openPck(pckPath); } catch (e) { rec.reason = 'pck-unreadable:' + short(e); return rec; }
  if (!fs.existsSync(otbak)) { rec.reason = 'inplace-no-backup'; return rec; }
  try { base = godot.openPck(otbak); } catch (e) { rec.reason = 'backup-unreadable:' + short(e); return rec; }
  if (!cur.entries.length) { rec.reason = 'patch-empty'; return rec; }
  rec.entries = cur.entries.length;
  if (!cur.has('project.godot') && !cur.has('project.binary')) { rec.reason = 'patch-no-project'; return rec; }
  const a = cur.read(rec.entry), b = base.read(rec.entry);
  if (!a) { rec.reason = 'entry-unreadable'; return rec; }
  if (b && a.equals(b)) { rec.reason = 'inplace-not-applied'; return rec; }
  const cmap = new Map(cur.entries.map(e => [e.path.toLowerCase(), e]));
  let changed = 0;
  for (const e of base.entries) {
    if (e.removed) continue;
    if (e.path.toLowerCase() === String(rec.entry).toLowerCase()) continue;
    const c = cmap.get(e.path.toLowerCase());
    if (!c || c.size !== e.size || !c.md5.equals(e.md5)) changed++;
  }
  if (changed) { rec.reason = 'inplace-other-changed:' + changed; return rec; }
  rec.overlay = rec.entry;
  rec.ok = true;
  return rec;
}

async function verifyGodot(g, ctx) {
  const rec = { engine: 'godot', game: g.name, exe: g.exe, ok: false };
  const dir = path.dirname(g.exe);
  const patch = path.join(dir, 'ot-tr', 'patch.pck');
  rec.artifact = patch;

  // 0. пак игры + текстовый ресурс (что переводить): godottext.findTextEntry —
  //    .po (gettext) → .translation (OptimizedTranslation) → .tscn → .gd →
  //    .gdc (скомпилированный GDScript) → .scn/.res (бинарь ресурса).
  let pckPath = null;
  try { pckPath = godot.findGamePck(dir, path.basename(g.exe)); } catch (e) { pckPath = null; }
  if (!pckPath) { rec.reason = 'no-pck'; return rec; }
  let mb = 0;
  try { mb = fs.statSync(pckPath).size / 1048576; } catch (e) { mb = 0; }
  if (mb > MAX_MB) { rec.reason = 'pck-too-big:' + Math.round(mb) + 'MB'; return rec; }
  let pk0 = null;
  try { pk0 = godot.openPck(pckPath); } catch (e) { rec.reason = 'pck-unreadable:' + short(e); return rec; }
  let found = null;
  try { found = godottext.findTextEntry(pk0); } catch (e) { found = null; }
  // нет ни одного пригодного текстового ресурса — причина прежняя ('no-ja-po'),
  // чтобы отчёт/тесты не меняли контракт
  if (!found) { rec.reason = 'no-ja-po'; return rec; }
  rec.entry = found.name;
  rec.textKind = found.kind;
  rec.lang = found.lang;
  rec.candidates = found.count;

  // 1. шов: бинарь без path overrides (disable_path_overrides) — --main-pack
  //    он не принимает (аборт запуска) → in-place подмена содержимого .pck.
  let supported = false;
  try { supported = launch.mainPackSupported(g.exe); } catch (e) { supported = false; }
  if (!supported) return await verifyGodotInplace(g, ctx, rec, pckPath);

  // 2. ensure: patch.pck нет — собираем (как POST /api/godot/build)
  const existed = fs.existsSync(patch);
  if (!existed) {
    let builtViaApi = false;
    if (ctx.via === 'server' && ctx.port) {
      try {
        const r = await api('POST', '/api/godot/build',
          { gameExe: g.exe, entry: rec.entry, limit: TR_LINES }, ctx.port, 600000);
        if (r.json && r.json.ok) {
          rec.via = 'api:/api/godot/build';
          // CLI-сборка могла оставить битый пак — проверяем и, если не читается,
          // сносим и собираем сами.
          let okApi = false;
          try { const c0 = godot.openPck(patch); okApi = !!(c0 && c0.entries.length); } catch (e) { okApi = false; }
          if (okApi) builtViaApi = true;
          else { try { fs.unlinkSync(patch); } catch (e) { /* noop */ } }
        }
      } catch (e) { rec.apiError = short(e); }
    }
    if (!builtViaApi) {
      const okBuild = await buildGodotPatch(g, ctx.tr, rec);
      if (!okBuild) return rec;
      if (!rec.via) rec.via = 'direct:repackPck';
    }
  }

  // 3. verify: patch.pck читается, несёт project.* и переведённый ресурс
  let chk = null;
  try { chk = godot.openPck(patch); } catch (e) { rec.reason = 'patch-unreadable:' + short(e); return rec; }
  if (!chk || !chk.entries.length) { rec.reason = 'patch-empty'; return rec; }
  rec.entries = chk.entries.length;
  if (!chk.has('project.godot') && !chk.has('project.binary')) { rec.reason = 'patch-no-project'; return rec; }

  let orig = null;
  try { orig = godot.openPck(pckPath); } catch (e) { orig = null; }
  let overlay = null;
  if (orig) {
    const cand = [];
    if (rec.entry) cand.push(rec.entry);
    for (const n of chk.names()) {
      if (!rec.entry || n.toLowerCase() !== rec.entry.toLowerCase()) cand.push(n);
    }
    for (const n of cand) {
      let a = null, b = null;
      try { a = chk.read(n); b = orig.read(n); } catch (e) { continue; }
      if (!a) continue;
      if (!b || !a.equals(b)) { overlay = n; break; }
    }
  }
  if (!overlay) { rec.reason = 'no-overlay'; return rec; }
  rec.overlay = overlay;

  // 4. шов запуска: нужен --main-pack на этот patch.pck (launch.godotMainPackArgs)
  let seamArgs = '';
  try { seamArgs = launch.godotMainPackArgs(g.exe) || ''; } catch (e) { seamArgs = ''; }
  rec.seamArgs = seamArgs.trim().slice(0, 200);
  if (!/^--main-pack\s+"?.*patch\.pck"?$/.test(seamArgs.trim())) { rec.reason = 'seam-not-picked'; return rec; }

  rec.ok = true;
  rec.existed = existed;
  return rec;
}

// ============================================================ KRKR (KiriKiri/KAG3)
// Артефакты перевода:
//   • ot-tr/scenario/*.ks  — loose-сценарии из data.xp3 (перевод + addAutoPath-хук);
//   • data/**/*.ks + .otbak — перевод .ks на месте (файл отличается от бэкапа).
function listKrkrArtifacts(dir) {
  const res = { loose: [], hooks: [], inplace: [] };
  // loose ot-tr/**: та же относительная раскладка, что в архиве игры
  // ('scenario/a.ks' из data.xp3, '00_00.ks' из scenario.xp3/patch.xp3).
  const otRoot = path.join(dir, 'ot-tr');
  const walkOt = (d, depth) => {
    if (depth > 5 || res.loose.length >= 300) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (res.loose.length >= 300) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walkOt(p, depth + 1); continue; }
      if (!/\.ks$/i.test(e.name)) continue;
      let text = '';
      try { text = scn.decodeKs(fs.readFileSync(p)).text; } catch (x) { text = ''; }
      if (CYR_RE.test(text)) res.loose.push(p);
    }
  };
  walkOt(otRoot, 0);
  for (const hn of ['AfterInit2.tjs', 'xAfterInit2.tjs', 'xAfterInit.tjs']) {
    const hp = path.join(dir, hn);
    // Валиден только хук с хвостовым '/' (addAutoPath("ot-tr/")): без него
    // KAG3 путь отвергает и ot-tr молча не монтируется.
    try {
      if (fs.existsSync(hp) && /addAutoPath\(\s*["']ot-tr\/["']\s*\)/.test(fs.readFileSync(hp, 'utf8'))) res.hooks.push(hp);
    } catch (e) { /* нет */ }
  }
  // translateKsFile пишет бэкап <файл>.otbak рядом с изменённым .ks
  const walkKs = (d, depth) => {
    if (depth > 5 || res.inplace.length >= 200) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (res.inplace.length >= 200) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walkKs(p, depth + 1); continue; }
      if (!/\.ks\.otbak$/i.test(e.name)) continue;
      const cur = p.replace(/\.otbak$/i, '');
      try {
        if (!fs.existsSync(cur)) continue;
        const a = fs.readFileSync(cur), b = fs.readFileSync(p);
        if (!a.equals(b) && CYR_RE.test(scn.decodeKs(a).text)) res.inplace.push(cur);
      } catch (e) { /* пропускаем нечитаемое */ }
    }
  };
  walkKs(path.join(dir, 'data'), 0);
  return res;
}

// ------------------------------------------------------------ диагностика krkr
// Почему конвейер не дал артефактов: где вообще лежат .ks (data.xp3 /
// scenario.xp3 / patch.xp3 / src.xp3 / …). scn.translateKrkrGame читает
// .ks из ВСЕХ xp3-архивов игры (дедуп: patch перекрывает), поэтому в норме
// такой причины быть уже не должно — оставлено для диагностики.
function krkrKsDiag(dir) {
  const out = {};
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /\.xp3$/i.test(f)); } catch (e) { return out; }
  let openXp3 = null;
  try { openXp3 = require('../server/xp3').openXp3; } catch (e) { openXp3 = null; }
  if (!openXp3) return out;
  for (const f of files) {
    let arc = null;
    try {
      arc = openXp3(path.join(dir, f));      // лениво: индекс + сегменты по требованию
      const ks = arc.names().filter(n => /\.ks$/i.test(n));
      out[f] = { total: ks.length, scenario: ks.filter(n => /^scenario\//i.test(n)).length };
    } catch (e) { out[f] = { error: short(e) }; }
    finally { try { if (arc && arc.close) arc.close(); } catch (e) { /* noop */ } }
  }
  return out;
}
function krkrDiagReason(diag) {
  const others = Object.keys(diag).filter(f => f.toLowerCase() !== 'data.xp3' && diag[f] && diag[f].total > 0);
  if (others.length) return 'ks-in-other-xp3:' + others.join(',');
  if (diag['data.xp3'] && diag['data.xp3'].scenario === 0 && diag['data.xp3'].total > 0) return 'data.xp3: нет scenario/*.ks (имена вне scenario/)';
  if (diag['data.xp3'] && !diag['data.xp3'].error && diag['data.xp3'].total === 0) return 'data.xp3: .ks не найдены';
  return 'no-artifacts';
}

async function verifyKrkr(g, ctx) {
  const rec = { engine: 'krkr', game: g.name, exe: g.exe, ok: false };
  const dir = path.dirname(g.exe);
  // 0. install-side (как /api/launch): init-хуки addAutoPath("ot-tr/") —
  //    ими loose-перевод в ot-tr/ и монтируется в игре. Ставим/чиним ДО
  //    проверки артефактов (старые хуки без хвостового '/' не работают).
  try { rec.install = launch.installKrkrHook(g.exe, OT) ? true : false; } catch (e) { rec.install = false; }
  let a = listKrkrArtifacts(dir);
  rec.before = { loose: a.loose.length, inplace: a.inplace.length, hooks: a.hooks.length };

  // 1. ensure: артефактов нет — запускаем конвейер перевода (как /api/krkr/translate)
  if (!a.loose.length && !a.inplace.length) {
    try {
      if (ctx.via === 'server' && ctx.port) {
        const r = await api('POST', '/api/krkr/translate', { gameDir: dir, gameExe: g.exe, limit: 2 }, ctx.port, 600000);
        if (r.json && r.json.ok === false) rec.reason = 'api:' + String(r.json.error || '').slice(0, 80);
        rec.via = 'api:/api/krkr/translate';
        rec.api = r.json ? { via: r.json.via, scanned: r.json.scanned, changed: r.json.changed } : null;
      } else {
        const res = await scn.translateKrkrGame(dir, ctx.tr, { limit: 2 });
        rec.via = 'direct:translateKrkrGame(' + res.via + ')';
        rec.scanned = res.scanned; rec.changed = res.changed;
        rec.errors = (res.results || []).filter(x => x && x.error).length;
      }
    } catch (e) { rec.reason = 'pipeline-error:' + short(e); return rec; }
    a = listKrkrArtifacts(dir);
  }

  // 2. verify: loose-перевод без валидного autoPath-хука игра не увидит
  if (a.loose.length) {
    rec.files = a.loose.length;
    rec.hooks = a.hooks.length;
    if (!a.hooks.length) { rec.reason = 'no-autopath-hook'; return rec; }
    rec.ok = true;
    rec.artifact = a.loose[0];
    rec.kind = 'loose(ot-tr/**/*.ks + addAutoPath-хук)';
    return rec;
  }
  if (a.inplace.length) {
    rec.ok = true;
    rec.artifact = a.inplace[0];
    rec.kind = 'inplace(data/*.ks + .otbak)';
    rec.files = a.inplace.length;
    rec.hooks = a.hooks.length;
    return rec;
  }
  rec.reason = rec.reason || 'no-artifacts';
  if (rec.reason === 'no-artifacts') {
    try {
      const diag = krkrKsDiag(dir);
      rec.xp3 = diag;
      const r = krkrDiagReason(diag);
      if (r) rec.reason = r;
      if (rec.scanned === 0 && rec.changed === 0) rec.reason += '; translated: scanned=0';
      else if (rec.changed === 0) rec.reason += '; changed=0';
    } catch (e) { /* оставляем базовую причину */ }
  }
  return rec;
}

// ============================================================ WOLF (Wolf RPG Editor)
// Артефакт = маркер рабочего каталога ot-tr/wolf/ot_wolf.json, который пишет
// installWolfHook (серверный хук; рантайм-перевода у Wolf нет — шов data-level).
function verifyWolf(g, ctx) {
  const rec = { engine: 'wolf', game: g.name, exe: g.exe, ok: false };
  let info = null;
  try { info = launch.installWolfHook(g.exe, OT); } catch (e) { rec.reason = 'install-error:' + short(e); return rec; }
  if (!info) { rec.reason = 'not-wolf'; return rec; }
  const ws = info.workspace || path.join(info.gameRoot, 'ot-tr', 'wolf');
  const marker = path.join(ws, 'ot_wolf.json');
  rec.artifact = marker;
  if (!fs.existsSync(marker)) { rec.reason = 'no-marker'; return rec; }
  let j = null;
  try { j = JSON.parse(fs.readFileSync(marker, 'utf8')); } catch (e) { rec.reason = 'marker-unreadable'; return rec; }
  if (!j || j.engine !== 'wolf') { rec.reason = 'marker-bad'; return rec; }
  rec.layout = j.layout || '';
  rec.archives = (j.archives || []).length;
  rec.dataWolf = !!(j.dataWolf || info.dataWolf);
  rec.guruguru = !!(j.guruguru || info.guruguru);
  if (!rec.dataWolf && !rec.archives && !rec.guruguru) { rec.reason = 'no-wolf-data'; return rec; }
  rec.ok = true;
  rec.note = 'маркер серверного хука; шов data-level (перевод Data.wolf — отдельный конвейер)';
  return rec;
}

// ============================================================ Сервер (--via=server)
// Ссылка на поднятый сервер — им гасим процесс на ЛЮБОМ выходе (сирота держит порт).
let _srv = null;
function stopServer() { try { if (_srv) _srv.kill(); } catch (e) { /* noop */ } _srv = null; }
process.on('exit', stopServer);
function startServer(port) {
  _srv = cp.spawn(process.execPath, ['server/index.js', '--no-browser', '--port=' + port], { cwd: OT, stdio: 'ignore' });
  _srv.on('error', (e) => console.error('спавн сервера: ' + (e && e.message || e)));
  return _srv;
}
async function waitServer(port) {
  for (let i = 0; i < 80; i++) {
    try { await api('GET', '/api/config', null, port, 5000); return true; } catch (e) { await sleep(300); }
  }
  return false;
}
// POST /api/launch + убийство игры через ~LAUNCH_WAIT мс (install-хуки сервера).
async function serverLaunchKill(port, exe, waitMs) {
  const out = { launch: false, pid: 0, ms: 0 };
  const t0 = Date.now();
  try {
    const r = await api('POST', '/api/launch', { exe: exe }, port, 120000);
    out.launch = !!(r.json && r.json.ok);
    out.pid = (r.json && r.json.pid) || 0;
    if (out.pid) { await sleep(waitMs); killPid(out.pid); }
  } catch (e) { out.error = short(e); }
  out.ms = Date.now() - t0;
  return out;
}

// ============================================================ main
function readPastRuns() {
  // Игры, уже участвовавшие в живых прогонах (live-test*.jsonl) — приоритет
  // в выборке («по возможности те, что уже были в прогонах»).
  const names = new Set(), exes = new Set();
  let files = [];
  try { files = fs.readdirSync(DATA).filter(f => /^live-test.*\.jsonl$/i.test(f) || /^lt-.*\.jsonl$/i.test(f)); } catch (e) { files = []; }
  for (const f of files) {
    let raw = '';
    try { raw = fs.readFileSync(path.join(DATA, f), 'utf8'); } catch (e) { continue; }
    for (const ln of raw.split('\n')) {
      if (!ln.trim()) continue;
      try {
        const r = JSON.parse(ln);
        if (r.game) names.add(String(r.game));
        if (r.exe) exes.add(String(r.exe));
      } catch (e) { /* строка не json */ }
    }
  }
  return { names: names, exes: exes };
}

async function main() {
  const scanFile = path.join(DATA, 'engine-scan.json');
  if (!fs.existsSync(scanFile)) { console.error('нет ' + scanFile + ' — сначала node tools/scan-engines.js'); process.exit(1); }
  let scan = null;
  try { scan = JSON.parse(fs.readFileSync(scanFile, 'utf8')); }
  catch (e) { console.error('битый ' + scanFile + ': ' + (e && e.message || e)); process.exit(1); }
  const trMode = await resolveTrMode();
  const past = readPastRuns();

  console.log('=== verify-artifacts: via=' + VIA + ' translate=' + trMode + ' per=' + PER + ' engines=' + ENGINES.join(',') + ' ===');

  let srv = null;
  if (VIA === 'server') {
    srv = startServer(PORT);
    const up = await waitServer(PORT);
    console.log('сервер :' + PORT + (up ? ' поднят' : ' НЕ отвечает — server-режим недоступен'));
    if (!up) { try { srv.kill(); } catch (e) { /* noop */ } srv = null; _srv = null; }
  }

  const report = {};
  for (const eng of ENGINES) {
    const all = (scan.by && scan.by[eng]) ? scan.by[eng].slice() : [];
    // приоритет: игры из прошлых прогонов (по имени или exe), порядок скана сохраняется
    const seen = (g) => (past.names.has(g.name) || past.exes.has(g.exe)) ? 1 : 0;
    const ordered = all.map((g, i) => ({ g: g, i: i, p: seen(g) }))
      .sort((a, b) => (b.p - a.p) || (a.i - b.i)).map(x => x.g);
    const list = ordered.slice(0, PER);
    const recs = [], reasons = {};
    for (const g of list) {
      const tr = makeTr(trMode, g.exe);
      const ctx = { via: VIA, port: srv ? PORT : 0, tr: tr, launchKill: serverLaunchKill };
      const t0 = Date.now();
      let rec;
      try {
        if (eng === 'godot') rec = await verifyGodot(g, ctx);
        else if (eng === 'krkr') rec = await verifyKrkr(g, ctx);
        else if (eng === 'wolf') rec = verifyWolf(g, ctx);
        else rec = { engine: eng, game: g.name, exe: g.exe, ok: false, reason: 'unsupported-engine' };
      } catch (e) { rec = { engine: eng, game: g.name, exe: g.exe, ok: false, reason: 'exception:' + short(e) }; }
      rec.ms = Date.now() - t0;
      if (VIA === 'server' && srv && (eng === 'wolf' || eng === 'godot')) {
        // install/launch через сервер + убийство через ~LAUNCH_WAIT мс
        rec.serverLaunch = await serverLaunchKill(PORT, g.exe, LAUNCH_WAIT);
      }
      recs.push(rec);
      if (!rec.ok) reasons[rec.reason || 'unknown'] = (reasons[rec.reason || 'unknown'] || 0) + 1;
      console.log(eng.padEnd(5) + ' ' + (rec.ok ? 'ok  ' : 'FAIL') + ' ' + String(g.name).slice(0, 42).padEnd(43) +
        (rec.ok ? (rec.kind || rec.overlay || rec.layout || '') + (rec.built ? ' [собрано]' : '') + (rec.seamArgs ? ' ' + rec.seamArgs.slice(0, 44) : '')
                : (rec.reason || '')) + ' ' + rec.ms + 'ms');
    }
    const ok = recs.filter(r => r.ok).length;
    const engObj = {
      total: recs.length, ok: ok, fail: recs.length - ok,
      reasons: reasons,
      examples: recs.map(r => ({
        game: r.game, exe: r.exe, ok: r.ok,
        artifact: r.artifact || null,
        kind: r.kind || r.overlay || r.layout || null,
        via: r.via || null,
        changed: (r.changed === undefined ? null : r.changed),
        reason: r.reason || null,
        ms: r.ms
      }))
    };
    if (eng === 'godot') {
      // «применимо» = в паке есть ja-.po (шов A вообще возможен)
      engObj.applicable = recs.filter(r => r.entry || r.overlay || !/^no-ja-po/.test(r.reason || '')).length;
    }
    report[eng] = engObj;
    console.log('ИТОГ ' + eng + ': total=' + engObj.total + ' ok=' + engObj.ok + ' fail=' + engObj.fail +
      (Object.keys(reasons).length ? ' reasons=' + JSON.stringify(reasons) : ''));
  }

  report.meta = {
    generatedAt: new Date().toISOString(),
    via: VIA,
    translate: trMode,
    per: PER,
    trMax: TR_MAX,
    lines: TR_LINES,
    maxMb: MAX_MB,
    scanSummary: scan.summary || null
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 1), 'utf8');
  console.log('отчёт: ' + OUT);
  stopServer();
  process.exit(0);
}

if (require.main === module) {
  main().catch(e => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });
}

module.exports = {
  findJaPoEntry, translatePo, poEscape, poUnescape,
  listKrkrArtifacts, krkrKsDiag, krkrDiagReason,
  verifyGodot, verifyGodotInplace, verifyKrkr, verifyWolf, main
};
