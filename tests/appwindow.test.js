'use strict';
// ============================================================
// : окно приложения вместо вкладки браузера (server/appwindow.js).
// Проверяем: поиск браузера среди кандидатов, аргументы --app-окна,
// фолбэк, дефолт config.uiMode='window', bat-лаунчер (ASCII-only,
// вызывает appwindow.js, сервер стартует с --no-browser).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const aw = require('../server/appwindow');
const cfg = require('../server/config');

const root = path.join(__dirname, '..');

// --- 1. findBrowserExe: первый существующий файл из списка ---
assert.strictEqual(aw.findBrowserExe(['Z:/definitely/nonexistent/msedge.exe']), null, 'нет файла -> null');
const tmpFile = path.join(os.tmpdir(), 'ot-fake-browser-' + process.pid + '.exe');
fs.writeFileSync(tmpFile, 'x');
assert.strictEqual(aw.findBrowserExe(['Z:/nope/none.bin', tmpFile]), tmpFile, 'находит существующий кандидат');
fs.unlinkSync(tmpFile);
assert.ok(Array.isArray(aw.BROWSER_CANDIDATES) && aw.BROWSER_CANDIDATES.length >= 2, 'список кандидатов есть');
assert.ok(aw.BROWSER_CANDIDATES.some(p => /msedge\.exe$/i.test(p)), 'в кандидатах есть Edge');
assert.ok(aw.BROWSER_CANDIDATES.some(p => /chrome\.exe$/i.test(p)), 'в кандидатах есть Chrome');

// --- 2. appWindowArgs: --app + отдельный профиль + размер окна ---
{
  const url = 'http://127.0.0.1:37883/';
  const a = aw.appWindowArgs(url, 'D:/x/profile');
  assert.ok(a.includes('--app=' + url), '--app=URL');
  assert.ok(a.includes('--user-data-dir=D:/x/profile'), 'свой профиль окна');
  assert.ok(a.includes('--window-size=1300,880'), 'размер окна по умолчанию');
  assert.ok(a.includes('--no-first-run') && a.includes('--no-default-browser-check'), 'без первых запусков');
  const b = aw.appWindowArgs(url, 'D:/x/p', { width: 1000, height: 700 });
  assert.ok(b.includes('--window-size=1000,700'), 'кастомный размер');
  // никаких вкладок/стартового URL-аргумента без --app
  assert.ok(a.every(x => !/^http/.test(x)), 'URL только внутри --app');
}

// --- 3. openAppWindow без браузера -> false (фолбэк, ничего не спавним) ---
assert.strictEqual(aw.openAppWindow('http://127.0.0.1:37883/', { candidates: ['Z:/nope/none.exe'] }), false, 'нет браузера -> false');

// --- 4. config: uiMode по умолчанию 'window' ---
assert.strictEqual(cfg.DEFAULTS.uiMode, 'window', 'DEFAULTS.uiMode=window');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-aw-'));
  const c = new cfg.Config(path.join(dir, 'config.json'));
  assert.strictEqual(c.get('uiMode'), 'window', 'свежий конфиг: uiMode=window');
  c.mergePatch({ uiMode: 'browser' });
  assert.strictEqual(c.get('uiMode'), 'browser', 'uiMode переключается на browser');
  fs.rmSync(dir, { recursive: true, force: true });
}

// --- 5. index.js: openBrowser использует appwindow и uiMode ---
{
  const src = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  assert.ok(src.includes("require('./appwindow')"), 'index.js требует appwindow');
  assert.ok(/function openBrowser\(url,\s*mode\)/.test(src), 'openBrowser принимает mode');
  assert.ok(src.includes('appwindow.openAppWindow(url)'), 'openBrowser зовёт openAppWindow');
  assert.ok(src.includes("app.get('uiMode')") || src.includes("config.get('uiMode')"), 'uiMode читается из конфига');
  assert.ok(src.includes('OT_UI_MODE'), 'env OT_UI_MODE поддерживается');
}

// --- 6. bat-лаунчер: ASCII-only, зовёт appwindow.js, сервер с --no-browser ---
{
  const bat = fs.readFileSync(path.join(root, 'Start OpenTranslator.bat'));
  const nonAscii = bat.filter(b => b > 127).length;
  assert.strictEqual(nonAscii, 0, 'bat ASCII-only');
  const txt = bat.toString('latin1');
  assert.ok(txt.includes('server\\launcher.js'), 'bat вызывает launcher.js (порт из config.json)');
  assert.ok(!/PORT=|--port=/.test(txt), 'порт не зашит в bat');
  const lsrc = fs.readFileSync(path.join(root, 'server', 'launcher.js'), 'utf8');
  assert.ok(lsrc.includes("'server/index.js', '--no-browser'"), 'launcher запускает сервер с --no-browser');
  assert.ok(lsrc.includes("'data', 'config.json'"), 'launcher читает порт из data/config.json');
  assert.ok(lsrc.includes("require('./appwindow').openAppWindow"), 'launcher открывает окно через appwindow.js');
  assert.ok(!/start "" "http/.test(txt), 'в bat не осталось открытия вкладки браузера');
}

// --- 7. CLI: appwindow.js запускается как скрипт ---
assert.ok(typeof aw.openUI === 'function' && typeof aw.openInDefaultBrowser === 'function', 'экспорты openUI/openInDefaultBrowser');

console.log('appwindow.test.js: ok');
