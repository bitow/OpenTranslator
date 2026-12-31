'use strict';
// ============================================================
// : статическая проверка «приятного интерфейса».
// Grep по public/: инлайн-SVG иконки вкладок, toast-функция
// вместо alert(), media-запросы (адаптив + reduced-motion),
// skeleton/empty-state. Без зависимостей.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const css = fs.readFileSync(path.join(pub, 'style.css'), 'utf8');
const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');

// --- 1. Иконки вкладок: инлайн-SVG у всех четырёх tab-btn ---
// (: у кнопок могут быть дополнительные атрибуты — title-подсказки
// горячих клавиш; разрешаем любые атрибуты до закрывающей «>».)
const tabs = ['main', 'library', 'translate', 'tools', 'settings'];
for (const t of tabs) {
  const re = new RegExp('<button class="tab-btn[^"]*"[^>]*data-tab="' + t + '"[^>]*><svg[\\s\\S]*?</svg>');
  assert.ok(re.test(html), 'вкладка ' + t + ': у tab-btn нет инлайн-SVG иконки');
}
// Иконок в разметке должно быть не меньше, чем вкладок (4 иконки + empty-state).
assert.ok((html.match(/<svg[\s\S]*?<\/svg>/g) || []).length >= 5, 'в index.html меньше 5 инлайн-SVG');

// --- 2. Тосты вместо alert() ---
assert.ok(/function toast\s*\(/.test(js), 'в app.js нет функции toast()');
assert.ok(/toastRoot/.test(js) && /id="toastRoot"/.test(html), 'нет контейнера toastRoot');
assert.ok(/toast-in|toast-out/.test(css), 'в style.css нет анимаций тостов');
// alert() не должен остаться в коде (с учётом комментариев — вырезаем их).
const jsCode = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
assert.ok(!/(^|[^.\w])alert\s*\(/.test(jsCode), 'в app.js остался alert()');
// Тосты реально дёргаются из обработчиков (не мёртвый код).
assert.ok((js.match(/toast\(/g) || []).length >= 5, 'toast() определён, но не вызывается');

// --- 3. Адаптив и motion ---
assert.ok(/@media\s*\(max-width:\s*900px\)/.test(css), 'нет media-запроса max-width: 900px');
assert.ok(/@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(css), 'нет prefers-reduced-motion');
assert.ok(/--sp-1:\s*4px/.test(css) && /--sp-2:\s*8px/.test(css), 'нет шкалы отступов 4/8px (--sp-*)');

// --- 4. Карточки: тени, скругления, hover ---
assert.ok(/--shadow-card/.test(css) && /--radius/.test(css), 'нет переменных теней/скруглений');
assert.ok(/\.card:hover/.test(css), 'у .card нет hover-правила');
assert.ok(/transition:[^}]*box-shadow/.test(css), 'hover-переход карточек не анимирует box-shadow');

// --- 5. Skeleton и empty-state списка библиотеки ---
assert.ok(/id="libSkeleton"/.test(html) && /\.sk-row/.test(css), 'нет skeleton-загрузки библиотеки');
assert.ok(/id="libEmpty"/.test(html) && /\.empty-state/.test(css), 'нет empty-state библиотеки');
assert.ok(/libSkeleton\(true\)/.test(js) && /libEmpty\(/.test(js), 'app.js не переключает skeleton/empty-state');

// --- 6. Типографика: системный font-stack ---
assert.ok(/font:\s*[^;]*-apple-system[^;]*"Segoe UI"/.test(css), 'body не на системном font-stack');

console.log('ui-polish.test.js: ok');