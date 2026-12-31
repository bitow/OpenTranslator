'use strict';
// Статическая проверка  (фоны/скины/темы): без юнит-тестов — grep по файлам.
// Утверждаем, что CSS-переменные темы объявлены И что app.js/index.js реально их используют.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const css = fs.readFileSync(path.join(pub, 'style.css'), 'utf8');
const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const cfgjs = fs.readFileSync(path.join(__dirname, '..', 'server', 'config.js'), 'utf8');

// 1. Базовые переменные темы объявлены в :root.
for (const v of ['--bg', '--card', '--card2', '--fg', '--mut', '--acc', '--acc2', '--bad', '--ok', '--border', '--acc-soft', '--acc-soft2']) {
  assert.ok(css.includes(v + ':'), 'в style.css нет переменной ' + v);
}

// 2. Светлая тема и акценты — через атрибуты на <html> (data-theme / data-accent).
assert.ok(/:root\[data-theme="light"\]\s*\{/.test(css), 'нет блока светлой темы :root[data-theme="light"]');
for (const a of ['indigo', 'teal', 'green', 'violet', 'amber', 'rose']) {
  assert.ok(css.includes(':root[data-accent="' + a + '"]'), 'нет акцент-палитры ' + a);
}

// 3. Переменные реально потребляются: body на var(--bg), кнопки на var(--acc2).
assert.ok(/body\s*\{[^}]*background:\s*var\(--bg\)/.test(css), 'body не красится var(--bg)');
assert.ok(/\.btn\s*\{[^}]*background:\s*var\(--acc2\)/.test(css), '.btn не красится var(--acc2)');

// 4. Фоны всех четырёх вкладок — градиенты/SVG; внешних картинок в CSS нет.
for (const t of ['main', 'library', 'translate', 'settings']) {
  const m = css.match(new RegExp('#tab-' + t + '\\s*\\{[^}]*\\}'));
  assert.ok(m, 'нет правила #tab-' + t);
  assert.ok(/gradient\(|svg\+xml/.test(m[0]), '#tab-' + t + ': фон не градиент/SVG');
}
assert.ok(!/url\((?!["']?data:)/.test(css), 'в CSS есть url() не на data: — внешняя картинка');

// 5. app.js управляет темой: dataset на <html>, localStorage, POST /api/config с полем theme.
assert.ok(/documentElement\.dataset\.theme/.test(js), 'app.js не ставит data-theme');
assert.ok(/dataset\.accent/.test(js), 'app.js не ставит data-accent');
assert.ok(js.includes('localStorage'), 'app.js не использует localStorage');
assert.ok(/theme:\s*\{\s*mode:/.test(js), 'app.js не шлёт { theme: { mode ... } } на сервер');
assert.ok(js.includes('/api/config'), 'app.js не трогает /api/config');

// 6. Карточка «Тема» во вкладке Настройки: селекты режима и акцента, варианты dark/light.
assert.ok(html.includes('<h2>Тема</h2>'), 'нет карточки «Тема»');
assert.ok(html.includes('id="setThemeMode"') && html.includes('id="setAccent"'), 'нет селектов setThemeMode/setAccent');
assert.ok(/id="setThemeMode"[\s\S]*?value="dark"[\s\S]*?value="light"/.test(html), 'в setThemeMode нет вариантов dark/light');

// 7. Серверный конфиг знает поле theme (deepMerge сохранит соседний accent).
assert.ok(/theme:\s*\{[\s\S]*?mode:\s*'dark'[\s\S]*?accent:\s*'indigo'/.test(cfgjs), 'в DEFAULTS config.js нет theme {mode,accent}');

console.log('theme.test.js: ok');