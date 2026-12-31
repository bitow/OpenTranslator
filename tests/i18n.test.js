'use strict';
// ============================================================
// : i18n интерфейса — базовый английский + ru/ja/zh/hi.
// Проверяем: список языков, выбор языка в шапке, порядок скриптов,
// автоперевод DOM (MutationObserver), покрытие словаря.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const i18n = fs.readFileSync(path.join(pub, 'i18n.js'), 'utf8');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');

// 1. Пять языков в списке LANGS.
for (const l of ['en', 'ru', 'ja', 'zh', 'hi']) {
  assert.ok(i18n.includes("id: '" + l + "'"), 'i18n.js: нет языка ' + l);
}
// 2. Базовый язык по умолчанию — английский (en) при отсутствии сохранённого.
assert.ok(/validLang\(saved \|\| 'en'\)/.test(i18n), 'i18n.js: язык по умолчанию не en');
// 3. Селектор языка в шапке и все пять опций.
assert.ok(/id="langSelect"/.test(html), 'index.html: нет селектора языка langSelect');
for (const l of ['en', 'ru', 'ja', 'zh', 'hi']) {
  assert.ok(new RegExp('<option value="' + l + '">').test(html), 'index.html: нет option value="' + l + '"');
}
// 4. i18n.js подключён раньше app.js (словарь доступен обработчикам).
const iPos = html.indexOf('src="i18n.js"');
const aPos = html.indexOf('src="app.js"');
assert.ok(iPos > 0 && aPos > iPos, 'index.html: i18n.js должен идти до app.js');
// 5. Автоперевод динамического DOM: MutationObserver + WeakMap-кэш оригиналов.
assert.ok(/new MutationObserver/.test(i18n), 'i18n.js: нет MutationObserver для динамического DOM');
assert.ok(/WeakMap/.test(i18n), 'i18n.js: нет WeakMap-кэша оригиналов текста');
assert.ok(/ot\.lang/.test(i18n), 'i18n.js: нет ключа localStorage ot.lang');
// 6. Словарь: ключи для en/ja/zh/hi (ru — исходные строки), >= 450 ключей.
const m = i18n.match(/var DICT = (\{[^\n]*\});/);
assert.ok(m, 'i18n.js: не найден блок var DICT = {...};');
const dict = JSON.parse(m[1]);
for (const l of ['en', 'ja', 'zh', 'hi']) {
  const n = dict[l] ? Object.keys(dict[l]).length : 0;
  assert.ok(n >= 450, 'i18n.js: DICT.' + l + ' — мало ключей: ' + n);
}
// 7. en-словарь действительно английский (в значениях есть латиница).
const enVals = Object.values(dict.en);
assert.ok(enVals.filter(v => /[A-Za-z]/.test(String(v))).length > 300, 'DICT.en: переводы не на английском');

// 8. Полнота словаря: в ja/zh/hi есть все ключи en (DICT и EXTRA), без русских значений.
{
  const em = i18n.match(/var EXTRA = (\{[\s\S]*?\});\r?\n\s*Object\.keys\(EXTRA\)/);
  assert.ok(em, 'i18n.js: не найден блок var EXTRA = {...}; + Object.keys(EXTRA)');
  const extra = JSON.parse(em[1]);
  const merged = (l) => Object.assign({}, dict[l] || {}, extra[l] || {});
  const enKeys = Object.keys(merged('en'));
  for (const l of ['ja', 'zh', 'hi']) {
    const m = merged(l);
    const miss = enKeys.filter(k => !Object.prototype.hasOwnProperty.call(m, k));
    assert.strictEqual(miss.length, 0, 'DICT.' + l + ': нет переводов для ключей: ' + miss.slice(0, 5).join(' | '));
    const cyr = Object.values(m).filter(v => /[А-Яа-яЁё]/.test(String(v)));
    assert.strictEqual(cyr.length, 0, 'DICT.' + l + ': русский текст в значениях (' + cyr.length + ')');
  }
  for (const k of ['Перезапустить сервер', 'Записей нет.', 'Точное совпадение не найдено — выберите: добавить этот файл или существующую игру', '▸ Добавляемая игра:']) {
    for (const l of ['en', 'ja', 'zh', 'hi']) {
      assert.ok(Object.prototype.hasOwnProperty.call(merged(l), k), 'i18n: нет ключа «' + k + '» для ' + l);
    }
  }
}

assert.ok(/sel\.title = t\('Язык интерфейса'\)/.test(i18n), 'i18n.js: подсказка sel#langSelect не переводится');
console.log('i18n.test.js: ok');
