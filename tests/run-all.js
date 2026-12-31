'use strict';
// Запуск всех тестов: node tests/run-all.js
// Каждый *.test.js — отдельный процесс; суммируем pass/fail.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = __dirname;
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).sort();

// Свой TEMP на прогон: десятки тестов делают mkdtempSync в os.tmpdir() и сами
// за собой не убирают — подменяем TEMP/TMP/TMPDIR детям и сносим каталог
// целиком после прогона (в системном %TEMP% не копится мусор mto-*).
const runTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-tests-'));
const env = Object.assign({}, process.env, { TEMP: runTmp, TMP: runTmp, TMPDIR: runTmp });

let passed = 0, failed = 0;
const results = [];

try {
  for (const f of files) {
    const r = spawnSync(process.execPath, [path.join(dir, f)], { encoding: 'utf8', timeout: 60000, env: env });
    const ok = r.status === 0;
    // При таймауте/сбое спавна status=null, а stdout/stderr пустые — причина в r.error.
    let why = '';
    if (!ok) {
      why = (r.error ? String(r.error.message || r.error) + '\n' : '') + (r.stderr || r.stdout || '');
      if (r.signal) why = 'signal ' + r.signal + '\n' + why;
    }
    results.push((ok ? 'PASS ' : 'FAIL ') + f + (ok ? '' : '\n' + why.slice(-800)));
    ok ? passed++ : failed++;
  }
} finally {
  try { fs.rmSync(runTmp, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* занято — не критично */ }
}

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);