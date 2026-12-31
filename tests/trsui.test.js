'use strict';
// ============================================================
// : статическая проверка UI-кнопок документов перевода.
// Проверяем, что public/app.js дёргает /api/trs/import и
// /api/trs/export, а public/index.html содержит кнопки,
// file input и строку статуса результата. Без зависимостей.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const appJs = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');

// --- 1. app.js вызывает оба эндпоинта ---
// Импорт идёт через api()-обёртку (внутри fetch), экспорт — через fetch напрямую.
assert.ok(
  /api\(\s*'\/api\/trs\/import'/.test(appJs) || /fetch\(\s*'\/api\/trs\/import'/.test(appJs),
  'app.js: нет вызова /api/trs/import'
);
assert.ok(
  /fetch\(\s*'\/api\/trs\/export/.test(appJs) || /api\(\s*'\/api\/trs\/export/.test(appJs),
  'app.js: нет вызова /api/trs/export'
);

// --- 2. Контракт: тело импорта несёт gameExe и file (base64) ---
assert.ok(/gameExe:\s*selectedGame\.exe/.test(appJs), 'app.js: импорт не привязан к выбранной игре (gameExe)');
assert.ok(/fileToBase64|readAsDataURL/.test(appJs), 'app.js: файл не читается в base64 перед отправкой');

// --- 3. Экспорт скачивает JSON (blob + a.download) ---
assert.ok(/URL\.createObjectURL/.test(appJs) && /\.download\s*=/.test(appJs), 'app.js: экспорт не скачивает файл');

// --- 4. Привязка к выбранной игре в Библиотеке ---
assert.ok(/selectedGame/.test(appJs), 'app.js: нет состояния selectedGame');
assert.ok(/data-game-id|dataset\.gameId/.test(appJs), 'app.js: строки Библиотеки не выбирают игру');

// --- 5. Разметка: кнопки, file input и строка статуса ---
assert.ok(indexHtml.includes('id="btnTrsImport"'), 'index.html: нет кнопки «Импорт документа» (btnTrsImport)');
assert.ok(indexHtml.includes('id="btnTrsExport"'), 'index.html: нет кнопки «Экспорт» (btnTrsExport)');
assert.ok(indexHtml.includes('id="trsDocFile"') && indexHtml.includes('type="file"'), 'index.html: нет file input (trsDocFile)');
assert.ok(indexHtml.includes('id="trsDocMsg"'), 'index.html: нет строки статуса (trsDocMsg)');
assert.ok(indexHtml.includes('id="trsDocGame"'), 'index.html: нет индикатора выбранной игры (trsDocGame)');

// --- 6. Кнопки живут на вкладке «Перевод» (tab-translate) ---
const trTab = indexHtml.slice(indexHtml.indexOf('id="tab-translate"'), indexHtml.indexOf('id="tab-settings"'));
assert.ok(trTab.includes('btnTrsImport') && trTab.includes('btnTrsExport'), 'кнопки документов не на вкладке «Перевод»');

console.log('trsui.test.js: ok');