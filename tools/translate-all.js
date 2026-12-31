#!/usr/bin/env node
'use strict';
// translate-all.js — «перевести целиком весь текст» по корням игр (по порядку).
// Запуск: node tools/translate-all.js --port=37984 --roots="F:/games/Games/3NProcent,F:/games/Games/4,F:/games/Games/5,C:/Games/Example"
// Что делает: поднимает сервер, обходит корни, находит игры (exe с известным движком),
// добавляет их в библиотеку, ставит пред-перевод всего текста (batch, launch:false —
// кэш trs греется без запуска игры), пишет отчёт data/translate-all-report.jsonl
// и лог data/translate-all.log. Возобновляемый: уже обработанные игры пропускает.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const REPORT = path.join(DATA, 'translate-all-report.jsonl');
const LOG = path.join(DATA, 'translate-all.log');
const STATE = path.join(DATA, 'translate-all-state.json');

const args = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([a-z0-9-]+)(?:=(.*))?$/i.exec(a);
  if (m) args[m[1]] = m[2] === undefined ? true : m[2];
}
const PORT = Number(args.port) || 37984;
const ROOTS = String(args.roots || [
  'F:/games/Games/3NProcent', 'F:/games/Games/4', 'F:/games/Games/5', 'C:/Games/Example'
].join(',')).split(',').map(s => s.trim()).filter(Boolean);
const CONC = Number(args.concurrency) || 12;
const MAXSTR = Number(args.maxStrings) || 400000;

const { detectEngine } = require(path.join(ROOT, 'server/batch.js'));

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try { fs.appendFileSync(LOG, line + '\n'); } catch (e) { }
  console.log(line);
}

function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: p, method, agent: false,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Connection: 'close' }
        : { Connection: 'close' }
    }, res => {
      let buf = '';
      res.on('data', d => { buf += d; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(buf || '{}') }); }
        catch (e) { resolve({ status: res.statusCode, text: buf.slice(0, 300) }); }
      });
    });
    req.setTimeout(180000, () => req.destroy(new Error('timeout ' + p)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Сервер — один на прогон; гасим его на ЛЮБОМ выходе (иначе сирота держит порт).
let srv = null;
function stopServer() { try { if (srv) srv.kill(); } catch (e) { } srv = null; }
process.on('exit', stopServer);

// Обход папок: игра = папка, где есть exe известного движка (renpy/mv/rgss/krkr/wolf).
// Вложенность до 3 уровней (3NProcent/Maybe/<игра>). Внутрь найденной игры не лезем.
function findGames(root) {
  const out = [];
  const seen = new Set();
  const walk = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    const exes = ents.filter(e => e.isFile() && /\.exe$/i.test(e.name)).map(e => path.join(dir, e.name));
    let chosen = null;
    for (const ex of exes) {
      let eng = 'other';
      try { eng = detectEngine(ex); } catch (e) { }
      if (eng !== 'other') { chosen = { exe: ex, engine: eng }; break; }
    }
    if (chosen) {
      const key = chosen.exe.toLowerCase();
      if (!seen.has(key)) { seen.add(key); out.push(chosen); }
      return;
    }
    if (depth <= 0) return;
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      if (/^(www|game|runtime|node_modules|save[s]?|data|audio|images|fonts|locales|plugins)$/i.test(e.name)) continue;
      walk(path.join(dir, e.name), depth - 1);
    }
  };
  walk(root, 2);
  return out;
}

async function main() {
  fs.mkdirSync(DATA, { recursive: true });
  // состояние: какие игры уже обработаны (возобновление)
  let state = {};
  try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { state = {}; }
  const saveState = () => { try { fs.writeFileSync(STATE, JSON.stringify(state)); } catch (e) { } };

  // сервер
  srv = cp.spawn(process.execPath, ['server/index.js', '--no-browser', `--port=${PORT}`], { cwd: ROOT, stdio: 'ignore' });
  srv.on('error', e => log('спавн сервера: ' + (e && e.message || e)));
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { await api('GET', '/api/config'); up = true; break; } catch (e) { await sleep(300); }
  }
  // иначе сервер остаётся висеть сиротой после выхода
  if (!up) { log('сервер не поднялся'); stopServer(); process.exit(1); }
  log(`сервер :${PORT}; корни: ${ROOTS.join(' | ')}`);

  const all = [];
  for (const r of ROOTS) {
    const games = findGames(r);
    log(`корень ${r}: игр ${games.length}`);
    for (const g of games) all.push({ root: r, ...g });
  }
  log(`всего к переводу: ${all.length}`);

  let done = 0, skipped = 0, failed = 0;
  for (const g of all) {
    if (state[g.exe] === 'done') { skipped++; continue; }
    let rec = { root: g.root, exe: g.exe, game: path.basename(path.dirname(g.exe)), engine: g.engine, at: new Date().toISOString() };
    try {
      const lib = await api('POST', '/api/library', { exe: g.exe });
      if (lib.json && lib.json.id) rec.id = lib.json.id;
      // пред-перевод всего текста (без запуска игры)
      await api('POST', '/api/batch/start', { games: [g.exe], launch: false, maxStrings: MAXSTR, concurrency: CONC });
      // ждём окончания
      const t0 = Date.now();
      let stale = 0; // опросов подряд: партия не идёт, а пункт не финальный
      for (; ;) {
        await sleep(1500);
        const st = await api('GET', '/api/batch/status');
        const json = st.json || {};
        const items = json.items || [];
        const it = items.find(x => x.exe === g.exe);
        const final = !!(it && (it.status === 'done' || it.status === 'error'));
        if (!json.running && final) {
          rec.status = it.status;
          rec.error = it.error || null;
          rec.steps = it.steps;
          const tr = it.steps && it.steps.translate || {};
          rec.strings = tr.strings; rec.translated = tr.translated; rec.cached = tr.cached; rec.errors = tr.errors;
          rec.seconds = Math.round((Date.now() - t0) / 100) / 10;
          break;
        }
        // Партия не запущена, а пункт так и не финальный (сервер перезапустили,
        // партию сняли, пункт так и остался queued) — не ждём 3 часа вхолостую.
        if (!json.running && !final) {
          if (++stale >= 3) { rec.status = 'lost'; rec.error = 'партия не идёт (пункт ' + (it ? it.status : 'отсутствует') + ')'; break; }
        } else stale = 0;
        if (Date.now() - t0 > 3 * 3600 * 1000) { rec.status = 'timeout'; break; }
      }
      // сколько записей итого в кэше игры
      try {
        const tl = await api('GET', '/api/trs/list?exe=' + encodeURIComponent(g.exe));
        rec.trs = tl.json && (tl.json.total !== undefined ? tl.json.total : (Array.isArray(tl.json) ? tl.json.length : (tl.json.records || []).length));
      } catch (e) { }
      if (rec.status === 'done') { state[g.exe] = 'done'; done++; }
      else { failed++; }
    } catch (e) {
      rec.status = 'error'; rec.error = String(e && e.message || e); failed++;
    }
    fs.appendFileSync(REPORT, JSON.stringify(rec) + '\n');
    saveState();
    log(`[${done + failed}/${all.length - skipped}] ${rec.status || '?'} ${rec.game.slice(0, 50)} (${rec.engine}) strings=${rec.strings} tr=${rec.translated} cached=${rec.cached} err=${rec.errors} ${rec.seconds || ''}s ${rec.error ? 'ERR ' + rec.error.slice(0, 80) : ''}`);
  }
  log(`ГОТОВО: done=${done} failed=${failed} skipped=${skipped}`);
  stopServer();
  process.exit(0);
}

main().catch(e => { log('FATAL ' + (e && e.stack || e)); process.exit(1); });
