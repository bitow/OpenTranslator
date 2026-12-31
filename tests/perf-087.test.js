'use strict';
// ============================================================
// 0.87/T-07 — производительность MCenter на больших снимках:
//   1) лимит результата eval-очереди поднят: снимок 20000 переменных
//      (~0,75 МБ JSON) проходит целиком, а не обрезается в строку-«…»;
//   2) обрезка сверх лимита по-прежнему работает (защита памяти);
//   3) UI: список MCenter ограничен CC_MAX_ROWS строк (виртуализация не
//      нужна — замеры в docs/REPORT-086.md: 4000 перем. — 6.6 мс, 20000 — 5.5 мс).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const evalMv = require('../server/evalmv');
const { EvalMvQueue } = evalMv;

const ROOT = path.join(__dirname, '..');

// 1. Лимит результата.
assert.ok(evalMv.DEFAULTS.maxResultLen >= 1000000,
  'maxResultLen >= 1 МБ (снимок большой игры: 4000 перем. ≈ 275 КБ, 20000 ≈ 0,75 МБ), сейчас ' + evalMv.DEFAULTS.maxResultLen);

// 2. Снимок 20000 переменных проходит целиком.
const q = new EvalMvQueue({});
const exe = 'C:\\Perf\\Game.exe';
const e1 = q.enqueue(exe, 'var out = {}; return out;');
const taken = q.poll(exe);
assert.strictEqual(taken.length, 1);
const snap = { engine: 'mv', gold: 1, variables: [] };
for (let i = 1; i <= 20000; i++) snap.variables.push({ id: i, name: 'var ' + i, v: i % 100 });
const jsonLen = JSON.stringify(snap).length;
assert.ok(jsonLen > 400000 && jsonLen < evalMv.DEFAULTS.maxResultLen, 'размер снимка между старым и новым лимитом: ' + jsonLen);
q.setResult({ id: e1.id, ok: true, result: snap, gameExe: exe });
const r1 = q.getResult(e1.id);
assert.ok(r1 && r1.result && typeof r1.result === 'object', 'снимок вернулся объектом, а не строкой-обрезком');
assert.strictEqual(r1.result.variables.length, 20000, 'все 20000 переменных на месте');

// 3. Сверх лимита — обрезка строкой с маркером «…» (защита памяти).
const e2 = q.enqueue(exe, 'big');
q.poll(exe);
q.setResult({ id: e2.id, ok: true, result: 'b'.repeat(evalMv.DEFAULTS.maxResultLen + 5), gameExe: exe });
const r2 = q.getResult(e2.id);
assert.strictEqual(typeof r2.result, 'string');
assert.ok(r2.result.endsWith('…'));
assert.strictEqual(r2.result.length, evalMv.DEFAULTS.maxResultLen + 1);

// 4. UI: потолок строк и подпись «300 / N».
const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
assert.ok(/const CC_MAX_ROWS = 300;/.test(appJs), 'UI MCenter: потолок CC_MAX_ROWS = 300');
assert.ok(/list\.slice\(0, CC_MAX_ROWS\)/.test(appJs), 'UI MCenter: строки режутся по CC_MAX_ROWS');
assert.ok(/shown \+ ' \/ ' \+ total/.test(appJs), 'UI MCenter: подпись «показано / всего»');
assert.ok(/function ccRefreshList/.test(appJs), 'UI MCenter: обновление списка без перерисовки всей вкладки');

console.log('perf-087.test.js: ok');
