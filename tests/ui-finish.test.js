'use strict';
// ============================================================
// Статические тесты доделок UI/хуков: модалка игры, вид «карточки»,
// скриншот отчёта, загрузка BGM, скачивание из ФМ, масштаб интерфейса,
// i18n оверлея, перехват клавиш маппера (RGSS/Ren'Py).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const appjs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
const overlay = fs.readFileSync(path.join(root, 'public/overlay.html'), 'utf8');
const i18n = fs.readFileSync(path.join(root, 'public/i18n.js'), 'utf8');
const rgss = fs.readFileSync(path.join(root, 'hooks/rgss/ot_hook.rb'), 'utf8');
const renpy = fs.readFileSync(path.join(root, 'hooks/renpy/ot_hook.rpy'), 'utf8');

// index.html: новая разметка
for (const id of ['gameModal', 'libViewSel', 'libCards', 'btnFmDownload', 'btnBgmUpload',
  'btnErrShotFile', 'btnErrShotPaste', 'btnErrShotScreen', 'btnErrShotClear', 'errShotPreview',
  'setUiZoom', 'setUiZoomVal', 'setLibraryRoots',
  'dropConfirmModal', 'dropConfirmExe', 'dropConfirmName',
  'btnDropConfirmAdd', 'btnDropConfirmPick', 'btnDropConfirmCancel', 'gmFont', 'gmFontScale', 'gmLang',
  'gmGodotEntry', 'btnGodotBuild', 'gmCover', 'gmCoverQuery', 'btnGmCoverSearch', 'btnGmSave']) {
  assert.ok(new RegExp('id="' + id + '"').test(html), 'index.html: нет #' + id);
}
// div-баланс разметки
const openDiv = (html.match(/<div\b/g) || []).length;
const closeDiv = (html.match(/<\/div>/g) || []).length;
assert.strictEqual(openDiv, closeDiv, 'index.html: div не сбалансированы (' + openDiv + '/' + closeDiv + ')');

// app.js: логика
for (const fn of ['function applyUiZoom', 'function openGameModal', 'function libCardHtml',
  'function gmCoverSearch', 'function errShotSet', 'function tr(', 'function libClick',
  '/api/library/update', '/api/cover/search', '/api/library/cover-url', '/api/godot/build',
  'mtool_trs_retranslate', 'refresh: true', 'openDropConfirm', 'refreshCoverSoon',
  '/api/bgm/upload', '/api/fm/download', '/api/overlay/topmost']) {
  assert.ok(appjs.includes(fn), 'app.js: нет ' + fn);
}
assert.ok(/toast[\s\S]*?textContent = tr\(msg\)/.test(appjs), 'app.js: toast переводит текст через tr()');
assert.ok(/Ctrl\+колесо меняет zoom/.test(appjs), 'app.js: Ctrl+колесо управляет масштабом UI');
assert.ok(/getDisplayMedia/.test(appjs), 'app.js: захват экрана для скриншота');
assert.ok(/document\.addEventListener\('paste'/.test(appjs), 'app.js: вставка скриншота из буфера');

// CSS: новые классы
for (const cls of ['.lib-cards', '.lib-card', '.game-modal-grid', '.gm-cover-results', '.err-shot-preview']) {
  assert.ok(css.includes(cls), 'style.css: нет ' + cls);
}

// overlay.html: i18n подключён до основного скрипта
const oi = overlay.indexOf('src="i18n.js"');
const os = overlay.indexOf('<script>');
assert.ok(oi > 0 && os > oi, 'overlay.html: i18n.js должен идти до основного скрипта');

// i18n: ключи оверлея и новых элементов (en/ja/zh/hi)
const m = i18n.match(/var DICT = (\{[^\n]*\});/);
assert.ok(m, 'i18n.js: DICT не найден');
const dict = JSON.parse(m[1]);
for (const l of ['en', 'ja', 'zh', 'hi']) {
  for (const k of ['Жду строку из игры…', 'Настройки игры', 'Вид списка', 'Скачать', 'Снять экран']) {
    assert.ok(dict[l] && dict[l][k], 'DICT.' + l + ': нет ключа «' + k + '»');
  }
}

// Хуки: маппер клавиш RGSS + Ren'Py
assert.ok(/module OpenTranslatorKeys/.test(rgss), 'rgss-хук: нет OpenTranslatorKeys');
assert.ok(/input\.define_singleton_method\(:trigger\?\)/.test(rgss), 'rgss-хук: нет патча Input.trigger?');
assert.ok(/def self\.copy_last/.test(rgss) && /def self\.overlay_toggle/.test(rgss), 'rgss-хук: действия маппера');
assert.ok(/OpenTranslatorKeys\.install!/.test(rgss), 'rgss-хук: установка перехвата');
assert.ok(/screen ot_mapper_keys\(\):/.test(renpy), 'renpy-хук: нет screen ot_mapper_keys');
assert.ok(/_ot_cfg\.keymap\[_kname\]/.test(renpy), 'renpy-хук: keymap-имена ot_map_*');
assert.ok(/def ot_copy_clipboard/.test(renpy), 'renpy-хук: copy-line');
assert.ok(/_ot_cfg\.overlay_screens\.append\("ot_mapper_keys"\)/.test(renpy), 'renpy-хук: экран в overlay_screens');

console.log('ui-finish.test.js: ok');
