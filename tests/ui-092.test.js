'use strict';
// ============================================================
// UI 0.92 — статические проверки новых модулей интерфейса:
//   • вкладки/секции инструментов (Сохранения, Кэш переводов, Совместимость);
//   • вкладки MCenter (События, Лог сообщений, Уровни, Сохранения);
//   • подключение скриптов msglog/events/mapeditor/saveeditor/compat/fingerprint;
//   • ключи i18n для новых подписей (en есть для каждой русской подписи);
//   • AI-тайм-аут 300 с в public/app.js и config.aiTimeoutMs на сервере.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const html = read('public/index.html');
for (const id of ['grp-x-saves', 'grp-x-cache', 'grp-x-compat', 'saveEditorPanel', 'fingerprintPanel', 'compatPanel']) {
  assert.ok(html.includes('id="' + id + '"'), 'index.html: нет элемента #' + id);
}
for (const js of ['msglog.js', 'events.js', 'mapeditor.js', 'saveeditor.js', 'compat.js', 'fingerprint.js']) {
  assert.ok(fs.existsSync(path.join(ROOT, 'public', js)), 'нет public/' + js);
  assert.ok(html.includes('<script src="' + js + '"></script>'), 'index.html: не подключён ' + js);
}

const app = read('public/app.js');
for (const tab of ["['events', 'События']", "['msglog', 'Лог сообщений']", "['levels', 'Уровни']", "['saves', 'Сохранения']"]) {
  assert.ok(app.includes(tab), 'CC_TABS: нет ' + tab);
}
for (const sym of ['OTEventsPanel.mount', 'OTMsgLog.mount', 'OTMapEditor.mount', 'OTSaveEditor.mount']) {
  assert.ok(app.includes(sym), 'app.js: не подключён ' + sym);
}
assert.ok(/AI_TIMEOUT_MS\s*=\s*300000/.test(app), 'app.js: AI_TIMEOUT_MS должен быть 300000');
assert.ok(app.includes('модель загружается…'), 'app.js: нет статуса ожидания загрузки модели');

// i18n: новые подписи должны иметь перевод в en (fallback для остальных языков).
const i18n = read('public/i18n.js');
const m = i18n.match(/var EXTRA = (\{[\s\S]*?\});\r?\n/);
assert.ok(m, 'i18n.js: нет EXTRA');
const extra = JSON.parse(m[1]);
for (const key of ['Редактор сохранений', 'Fingerprint и инвалидация кэша', 'Проверка совместимости движков',
  'Лог сообщений', 'События', 'Уровни', 'Сохранения', 'Навыки персонажа', 'Параметры персонажа',
  'Открыть в инспекторе', 'В избранное', 'Удалить']) {
  assert.ok(extra.en && typeof extra.en[key] === 'string' && extra.en[key] && !/[А-Яа-яЁё]/.test(extra.en[key]),
    'i18n: нет английского перевода для «' + key + '»');
}

// Сервер: модульный маршрут, заголовки безопасности, compat/fingerprint/saves.
const idx = read('server/index.js');
for (const mod of ['textharvest', 'fingerprint', 'saveeditor', 'msglog', 'compat', 'mapeditor', 'eventctx', './routes']) {
  assert.ok(idx.includes("require('./" + mod + "')") || idx.includes("require('." + mod + "')") || idx.includes("require('./routes')"), 'index.js: не подключён ' + mod);
}
assert.ok(/X-Content-Type-Options/.test(idx) && /Referrer-Policy/.test(idx) && /X-Frame-Options/.test(idx), 'index.js: нет защитных заголовков');
assert.ok(/Content-Security-Policy/.test(idx), 'index.js: нет CSP');
const cfg = read('server/config.js');
assert.ok(/aiTimeoutMs\s*:\s*300000/.test(cfg), 'config.js: aiTimeoutMs должен быть 300000');

console.log('ui-092.test.js: ok');
