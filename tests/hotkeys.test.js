'use strict';
// Статическая проверка  (горячие клавиши UI): по образцу
// theme.test.js — grep по public/app.js и public/index.html.
// Утверждаем, что хендлер Alt+Shift реально есть, маппит Digit1..4 на
// вкладки и KeyO на оверлей, а nav-кнопки несут title-подсказки.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');

// 1. Хендлер keydown с проверкой altKey+shiftKey существует.
assert.ok(/document\.addEventListener\('keydown'[\s\S]{0,400}ev\.altKey[\s\S]{0,80}ev\.shiftKey/.test(js),
  'app.js: нет keydown-хендлера Alt+Shift');

// 2. Маппинг цифр на вкладки (Digit1..5 -> library/translate/tools/settings/main, порядок бокового меню).
assert.ok(/Digit1:\s*'library'/.test(js) && /Digit2:\s*'translate'/.test(js) &&
  /Digit3:\s*'tools'/.test(js) && /Digit4:\s*'settings'/.test(js) && /Digit5:\s*'main'/.test(js),
  'app.js: нет маппинга Digit1..5 на вкладки');

// 3. Alt+Shift+O открывает оверлей (openOverlay), кнопка использует ту же функцию.
assert.ok(/function openOverlay\(\)/.test(js), 'app.js: нет функции openOverlay');
assert.ok(/\$\('#btnOverlay'\)\.addEventListener\('click', openOverlay\)/.test(js),
  'app.js: кнопка оверлея не привязана к openOverlay');
assert.ok(/ev\.code === 'KeyO'[\s\S]{0,120}openOverlay\(\)/.test(js),
  'app.js: KeyO не открывает оверлей');

// 4. Хендлер не срабатывает без shift и гасит event (preventDefault).
// Проверяем именно тело хендлера: поиск по всему файлу проходил бы за счёт
// preventDefault в маппере и полях ввода (ложно-зелёный тест).
{
  const m = js.match(/document\.addEventListener\('keydown', ev => \{[\s\S]*?\n\}\);/);
  assert.ok(m && /ev\.preventDefault\(\)/.test(m[0]), 'app.js: в хендлере Alt+Shift нет preventDefault');
}

// 5. Nav-кнопки несут title-подсказки с Alt+Shift.
for (const [tab, n] of [['library', 1], ['translate', 2], ['tools', 3], ['settings', 4], ['main', 5]]) {
  const re = new RegExp('data-tab="' + tab + '"[^>]*title="[^"]*Alt\\+Shift\\+' + n + '[^"]*"');
  assert.ok(re.test(html), 'index.html: у кнопки ' + tab + ' нет title с Alt+Shift+' + n);
}

console.log('hotkeys.test.js: ok');