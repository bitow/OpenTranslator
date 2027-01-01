'use strict';
// ============================================================
// 0.87 — «Инспектор» MCenter: статические проверки UI-модуля.
// Без браузера и без сети: проверяем файлы, контракт window.OTInspector,
// маршруты, подтверждения, экранирование, безопасность и CSS-тему.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

// 1. Файлы существуют.
const jsPath = path.join(root, 'public/inspector.js');
const cssPath = path.join(root, 'public/inspector.css');
assert.ok(fs.existsSync(jsPath), 'public/inspector.js существует');
assert.ok(fs.existsSync(cssPath), 'public/inspector.css существует');
const js = fs.readFileSync(jsPath, 'utf8');
const css = fs.readFileSync(cssPath, 'utf8');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

// 2. Контракт модуля: window.OTInspector = { mount, onSnapshot, unmount }.
assert.ok(/window\.OTInspector\s*=\s*\{/.test(js), 'inspector.js: не определён window.OTInspector');
for (const fn of ['mount', 'onSnapshot', 'unmount']) {
  assert.ok(new RegExp('\\b' + fn + '\\s*:\\s*' + fn + '\\b').test(js), 'inspector.js: нет OTInspector.' + fn);
}
assert.ok(/function mount\s*\(el,\s*ctx\)/.test(js), 'mount(el, ctx)');
assert.ok(/function unmount\s*\(\s*\)/.test(js), 'unmount()');
assert.ok(/clearTimeout\(/.test(js), 'unmount/перезапуск снимает таймеры');
assert.ok(/removeEventListener\(/.test(js), 'unmount снимает обработчики');

// 3. Все ключевые маршруты инспектора используются.
for (const r of [
  '/api/inspector/caps', '/api/inspector/list', '/api/inspector/entity', '/api/inspector/relations',
  '/api/inspector/preview', '/api/inspector/check', '/api/inspector/activate', '/api/inspector/run-event',
  '/api/inspector/preset', '/api/inspector/asset'
]) {
  assert.ok(js.includes(r), 'inspector.js: нет маршрута ' + r);
}

// 4. Только разрешённые маршруты: изменения — через ctx.act, не напрямую.
assert.ok(!/\/api\/cheat\//.test(js), 'inspector.js: /api/cheat/* напрямую не вызывается');
assert.ok(/ctx\.act\(/.test(js), 'inspector.js: мутации через ctx.act');
assert.ok(/ctx\.reloadState/.test(js), 'inspector.js: перезагрузка снимка через ctx.reloadState');
assert.ok(!/\bfetch\s*\(/.test(js), 'inspector.js: сеть только через ctx.api');

// 5. Подтверждения: confirm и confirm:true для activate и run-event.
assert.ok((js.match(/confirm:\s*true/g) || []).length >= 3, 'inspector.js: confirm:true для activate (план/применение) и run-event');
assert.ok(/\.confirm\s*\(/.test(js), 'inspector.js: подтверждение через ctx.confirm/confirm()');
assert.ok(/\/api\/inspector\/activate[\s\S]{0,260}confirm:\s*true[\s\S]{0,80}snapshot:\s*true/.test(js), 'activate: confirm:true + snapshot:true');
assert.ok(/\/api\/inspector\/run-event[\s\S]{0,200}confirm:\s*true/.test(js), 'run-event: confirm:true');
assert.ok(/\/api\/inspector\/preset[\s\S]{0,320}gameBind:\s*false/.test(js), 'preset: gameBind:false');
assert.ok(/\/api\/inspector\/activate[\s\S]{0,160}conditionIds:\s*ids\s*\}\)/.test(js), 'activate: план без confirm (dry-run)');
assert.ok(js.includes('Не стали выполненными') || js.includes('не стали выполненными'), 'inspector.js: честный статус при частичной активации');

// 6. Подпись предпросмотра и переключаемые секции <details>.
assert.ok(js.includes('Предпросмотр — не изменяет игру'), 'inspector.js: подпись «Предпросмотр — не изменяет игру»');
assert.ok(js.includes('<details'), 'inspector.js: секции <details>');
assert.ok(js.includes('data-oti-sec'), 'inspector.js: ключи секций <details> (сохранение open)');
assert.ok(js.includes('Запустить в игре'), 'inspector.js: кнопка «Запустить в игре»');
assert.ok(js.includes('Проверить условия'), 'inspector.js: кнопка «Проверить условия»');
assert.ok(js.includes('Сохранить как пресет'), 'inspector.js: кнопка «Сохранить как пресет»');
assert.ok(js.includes('предположение'), 'inspector.js: пометка certainty:assumed');

// 7. Экранирование: всё через ctx.esc; сырых данных в разметке нет.
assert.ok(/S\.ctx\.esc|ctx\.esc/.test(js), 'inspector.js: используется ctx.esc');
assert.ok((js.match(/\besc\(/g) || []).length >= 80, 'inspector.js: esc() применяется массово');
assert.ok(!/\+\s*(it|e|c|pg|node|ev|cond|w)\.(name|description|originalName|localizedName)\s*\+/.test(js),
  'inspector.js: имена/описания не вставляются без esc()');
assert.ok(!/innerHTML\s*=\s*[^;]*\+[^;]*\.text\b/.test(js), 'inspector.js: тексты без esc в innerHTML');

// 8. Безопасность: никакого исполнения кода и inline-обработчиков.
assert.ok(!/\beval\s*\(/.test(js), 'inspector.js: нет eval(');
assert.ok(!/new\s+Function\b/.test(js), 'inspector.js: нет new Function');
assert.ok(!/document\.write\s*\(/.test(js), 'inspector.js: нет document.write');
assert.ok(!/\bsetTimeout\s*\(\s*['"]/.test(js), 'inspector.js: нет setTimeout со строкой');
assert.ok(!/\son(click|change|input|keydown|load|error|mouseover)\s*=/.test(js), 'inspector.js: нет inline on*-атрибутов');
assert.ok(!/<script/i.test(js), 'inspector.js: нет <script> в разметке');
assert.ok(!/javascript:/.test(js), 'inspector.js: нет javascript:-ссылок');

// 9. onSnapshot: пустой выбор — ничего не делает; повторная отрисовка сохраняет <details>.
assert.ok(/function onSnapshot\s*\(snap\)\s*\{[\s\S]{0,400}if\s*\(!S\.sel\)\s*return;/.test(js),
  'onSnapshot: при пустом выборе ничего не делает');
assert.ok(/captureCardState\(/.test(js) && /restoreCardState\(/.test(js), 'renderCard сохраняет open-состояние <details> и значения форм');
assert.ok(/openSec/.test(js), 'состояние <details> хранится в модуле');
assert.ok(/S\.sel\b/.test(js) && /selKeyOf\(/.test(js), 'выбор хранится в модуле');
assert.ok(/S\.liveTimer/.test(js) && /scheduleLiveRefresh\(/.test(js), 'onSnapshot обновляет живые статусы с задержкой');

// 10. CSS: только переменные темы, без фиксированных цветов/шрифтов.
const varCount = (css.match(/var\(--/g) || []).length;
assert.ok(varCount >= 40, 'inspector.css: используется var(--) (' + varCount + ')');
assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'inspector.css: нет hex-цветов');
assert.ok(!/\brgba?\s*\(/.test(css), 'inspector.css: нет rgb()/rgba()');
assert.ok(!/\bhsla?\s*\(/.test(css), 'inspector.css: нет hsl()/hsla()');
assert.ok(!/font-family\s*:/.test(css), 'inspector.css: шрифты не переопределяются');
assert.ok(!/\.cc-/.test(css), 'inspector.css: классы только .oti- (без .cc-)');
assert.ok(css.includes('.oti-grid'), 'inspector.css: grid-вёрстка');
assert.ok(css.includes('.oti-spin'), 'inspector.css: спиннер загрузки');
assert.ok(css.includes(':focus-visible'), 'inspector.css: фокус-состояния');
assert.ok(/@media\s*\(max-width:\s*900px\)/.test(css), 'inspector.css: адаптивность до 900px');
assert.ok(css.includes('.oti-sprite'), 'inspector.css: спрайт-превью');
assert.ok(css.includes('@keyframes oti-walk'), 'inspector.css: CSS-анимация кадров спрайта');
assert.ok(css.includes('.oti-map'), 'inspector.css: сетка карты');
assert.ok(/\.oti-met-true|\.oti-met-false/.test(css), 'inspector.css: бейджи статусов условий');

// 11. Интеграция: index.html и app.js (зона главного агента) уже подключены.
assert.ok(/<link[^>]+href="inspector\.css"/.test(html), 'index.html: inspector.css подключён');
assert.ok(/<script[^>]+src="inspector\.js"/.test(html), 'index.html: inspector.js подключён');
const appPos = html.indexOf('src="app.js"');
const inspPos = html.indexOf('src="inspector.js"');
assert.ok(appPos > 0 && inspPos > appPos, 'index.html: inspector.js идёт после app.js');
assert.ok(app.includes("'inspect'"), 'app.js: вкладка inspect');
assert.ok(app.includes('ccInspectorMount'), 'app.js: ccInspectorMount');
assert.ok(app.includes('OTInspector.onSnapshot'), 'app.js: вызов OTInspector.onSnapshot');
assert.ok(app.includes('OTInspector.mount'), 'app.js: вызов OTInspector.mount');

console.log('inspector-ui-087.test.js: ok');
