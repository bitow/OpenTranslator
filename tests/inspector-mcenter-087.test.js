'use strict';
// ============================================================
// 0.87 — «Переменные» MCenter и доработки инспектора: статические проверки.
// Без браузера и сети: фильтр по типу значения, пакетное редактирование,
// переход в инспектор, локализация из карточки, история изменений и
// i18n-ключи новых строк во всех четырёх языках EXTRA.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const insp = fs.readFileSync(path.join(root, 'public/inspector.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/inspector.css'), 'utf8');
const i18n = fs.readFileSync(path.join(root, 'public/i18n.js'), 'utf8');

// ---------- 1. app.js: фильтр по типу значения ----------
assert.ok(app.includes('id="ccVarType"'), 'app.js: нет select#ccVarType');
assert.ok(/data-cc="var-type"/.test(app), 'app.js: нет обработчика data-cc="var-type"');
assert.ok(/<option value="all"[\s\S]{0,700}<option value="num"[\s\S]{0,300}<option value="str"[\s\S]{0,300}<option value="empty"/.test(app),
  'app.js: опции ccVarType должны быть all|num|str|empty');
assert.ok(/case 'var-type':\s*S\.varType\s*=/.test(app), 'app.js: смена типа сохраняется в S.varType');
assert.ok(/function ccVarTypeName\s*\(/.test(app), 'app.js: определение типа значения');
assert.ok(/if \(typeof val === 'string'\) return 'str'/.test(app), 'app.js: строка → str');
assert.ok(/if \(val === null \|\| val === undefined\) return 'empty'/.test(app), 'app.js: null/undefined → empty');
assert.ok(/return 'num'/.test(app), 'app.js: иначе → num');
assert.ok(/function ccVarVisible\s*\(/.test(app), 'app.js: общий список видимых переменных');
assert.ok(/S\.varType:\s*'all'|varType:\s*'all'/.test(app), 'app.js: начальное значение S.varType');
assert.ok(/varSel:\s*new Set\(\)/.test(app), 'app.js: Set выбранных id в S');

// ---------- 2. app.js: пакетное редактирование ----------
assert.ok(/data-cc="var-check"/.test(app), 'app.js: чекбокс выбора строки data-cc="var-check"');
assert.ok(/case 'var-check':/.test(app) && /S\.varSel\.add\(/.test(app) && /S\.varSel\.delete\(/.test(app),
  'app.js: изменение Set выбранных в ccOnChange');
assert.ok(/data-cc="var-sel-all"/.test(app) && /data-cc="var-sel-none"/.test(app),
  'app.js: кнопки «Выбрать все видимые» / «Снять выбор»');
assert.ok(/data-cc="var-batch-set"/.test(app) && /data-cc="var-batch-gain"/.test(app),
  'app.js: кнопки «Установить выбранным» / «Прибавить»');
assert.ok(/id="ccVarBatchVal"/.test(app) && /id="ccVarBatchDelta"/.test(app),
  'app.js: поля значения и шага пакетной панели');
assert.ok(/function ccVarBatchApply\s*\(/.test(app), 'app.js: функция пакетного применения');
assert.ok(/function ccBatchRun\s*\(/.test(app) && /i \+= 4/.test(app),
  'app.js: действия выполняются пачками по 4 (не лавиной)');
const batchFn = app.slice(app.indexOf('async function ccVarBatchApply'), app.indexOf('function ccSec('));
assert.ok(/otConfirm\(/.test(batchFn), 'app.js: подтверждение через otConfirm');
assert.ok(/ccAct\('var\.set'/.test(batchFn), 'app.js: изменение через ccAct/var.set');
assert.ok(/await ccLoadState\(\)/.test(batchFn), 'app.js: перечитать состояние после пакета');
assert.ok(/toast\(msg/.test(batchFn), 'app.js: итог пакета показывается тостом');
assert.ok(/skipped\+\+/.test(batchFn) && /Нет числовых переменных\./.test(batchFn),
  'app.js: строковые переменные при «Прибавить» пропускаются');
assert.ok(/ccVarSelCount\s*\(/.test(app), 'app.js: счётчик выбранных обновляется');
// Сброс выбора при смене игры (как S.fav).
const selGame = app.slice(app.indexOf('function ccSelectGame('), app.indexOf('async function ccLocksSave('));
assert.ok(/S\.varSel = new Set\(\)/.test(selGame), 'app.js: ccSelectGame сбрасывает S.varSel');
assert.ok(/S\.varType = 'all'/.test(selGame), 'app.js: ccSelectGame сбрасывает S.varType');

// ---------- 3. app.js: переход в инспектор ----------
assert.ok(/data-cc="var-inspect"/.test(app), 'app.js: кнопка data-cc="var-inspect" в строке переменной');
assert.ok(/data-cc="sw-inspect"/.test(app), 'app.js: кнопка data-cc="sw-inspect" в строке переключателя');
assert.ok(/case 'var-inspect':\s*ccOpenInspect\('variable'/.test(app), 'app.js: обработчик var-inspect');
assert.ok(/function ccOpenInspect\s*\(/.test(app), 'app.js: ccOpenInspect');
assert.ok(/S\.tab = 'inspect'/.test(app) && /window\.OTInspector\.select\(/.test(app),
  'app.js: переключение на inspect и вызов OTInspector.select');
assert.ok(/OTInspector\.select\('variable'|ccOpenInspect\('variable'/.test(app), 'app.js: выбор сущности variable');

// ---------- 4. app.js: ctx инспектора ----------
const mountCtx = app.slice(app.indexOf('function ccInspectorMount('), app.indexOf('function ccRenderHead('));
assert.ok(/varlocSet:\s*async \(orig, label\)/.test(mountCtx), 'ctx: varlocSet(orig, label)');
assert.ok(/OTLoc\.setUser\(S\.exe, orig, label\)/.test(mountCtx), 'ctx.varlocSet вызывает OTLoc.setUser');
assert.ok(/varlocReset:\s*async \(orig\)/.test(mountCtx), 'ctx: varlocReset(orig)');
assert.ok(/OTLoc\.resetUser\(S\.exe, orig\)/.test(mountCtx), 'ctx.varlocReset вызывает OTLoc.resetUser');
assert.ok(/openVarloc:\s*\(orig\)/.test(mountCtx), 'ctx: openVarloc(orig)');
assert.ok(/S\.q\.loc = String\(orig/.test(mountCtx) && /S\.tab = 'loc'/.test(mountCtx) && /ccRenderBody\(true\)/.test(mountCtx),
  'ctx.openVarloc: S.q.loc, S.tab=loc, перерисовка');

// ---------- 5. inspector.js: select и кнопки локализации ----------
assert.ok(/function select\s*\(type, id\)/.test(insp), 'inspector.js: function select(type, id)');
assert.ok(/\bselect:\s*select\b/.test(insp), 'inspector.js: OTInspector.select в экспорте');
assert.ok(/window\.OTInspector\s*=\s*\{/.test(insp), 'inspector.js: экспорт window.OTInspector');
const selFn = insp.slice(insp.indexOf('function select(type, id)'), insp.indexOf('function doAct('));
assert.ok(/S\.type !== tp/.test(selFn) && /S\.q = ''/.test(selFn) && /renderCats\(\)/.test(selFn) && /loadList\(\)/.test(selFn) && /pickItem\(tp, n\)/.test(selFn),
  'inspector.js: select переключает категорию, сбрасывает поиск, грузит список и открывает карточку');

assert.ok(/if \(e\.originalName\) \{/.test(insp), 'inspector.js: кнопки локализации только при originalName');
assert.ok(/data-oti="loc-edit"/.test(insp), 'inspector.js: кнопка data-oti="loc-edit"');
assert.ok(/data-oti="loc-reset"/.test(insp), 'inspector.js: кнопка data-oti="loc-reset"');
assert.ok(/data-oti="loc-open"/.test(insp), 'inspector.js: кнопка data-oti="loc-open"');
assert.ok(/case 'loc-edit': editLoc\(\)/.test(insp) && /case 'loc-reset': resetLoc\(\)/.test(insp) && /case 'loc-open': openLoc\(\)/.test(insp),
  'inspector.js: обработчики кнопок локализации');
assert.ok(/promptDlg\(tr\('Перевод названия'\)/.test(insp), 'inspector.js: правка перевода через promptDlg');
assert.ok(/S\.ctx\.varlocSet\(orig, label\)/.test(insp), 'inspector.js: вызов ctx.varlocSet');
assert.ok(/S\.ctx\.varlocReset\(orig\)/.test(insp), 'inspector.js: вызов ctx.varlocReset');
assert.ok(/S\.ctx\.openVarloc\(String\(e\.originalName\)\)/.test(insp), 'inspector.js: вызов ctx.openVarloc');
assert.ok(/Перевод сохранён/.test(insp) && /Перевод сброшен/.test(insp), 'inspector.js: тосты сохранения/сброса перевода');

// ---------- 6. inspector.js: секция «История изменений» ----------
const secs = insp.slice(insp.indexOf('const secs = ['), insp.indexOf('for (const s of secs)'));
const ri = secs.indexOf("'relations'"), hi = secs.indexOf("'history'"), ai = secs.indexOf("'actions'");
assert.ok(ri > 0 && hi > ri && ai > hi, 'inspector.js: секция history между relations и actions');
assert.ok(secs.includes("'История изменений'"), 'inspector.js: заголовок «История изменений»');
assert.ok(secs.includes('historySectionHtml()'), 'inspector.js: секция рисуется historySectionHtml()');
assert.ok(/data-oti-sec/.test(insp), 'inspector.js: секции <details data-oti-sec> (как раньше)');
assert.ok(insp.includes("'cheat/history?gameExe='"), 'inspector.js: запрос истории читов');
assert.ok(/apiGet\('\/api\/' \+ 'cheat\/history\?gameExe=' \+ encodeURIComponent\(S\.exe\)\)/.test(insp),
  'inspector.js: история запрашивается через ctx.api (путь собирается из частей)');
assert.ok(!/\/api\/cheat\//.test(insp), 'inspector.js: без прямых литералов маршрутов читов (инвариант inspector-ui-087)');
assert.ok(/catch \(e\) \{ r = null; \}/.test(insp), 'inspector.js: ошибки запроса истории глотаются');
for (const act of ['var.set', 'var.gain', 'switch.set', 'item.set', 'item.gain', 'gold.set', 'actor.set',
  'skill.learn', 'skill.forget', 'state.add', 'state.remove', 'equip.set', 'actor.recover', 'actor.party']) {
  assert.ok(insp.includes("'" + act + "'"), 'inspector.js: фильтр истории знает act ' + act);
}
assert.ok(/inspector\.activate/.test(insp) && /args\.target/.test(insp), 'inspector.js: сопоставление inspector.activate по args.target');
assert.ok(/args\.actorId/.test(insp), 'inspector.js: сопоставление args.id/args.actorId');
assert.ok(/out\.length >= 15/.test(insp) && /S\.history\.slice\(0, 15\)/.test(insp), 'inspector.js: показываются до 15 записей');
assert.ok(/histTime\(/.test(insp) && /getHours\(\)/.test(insp), 'inspector.js: время записи HH:MM:SS из t');
assert.ok(/histArgsText\(/.test(insp), 'inspector.js: краткие args записи');
assert.ok(/st === 'partial'/.test(insp) && /failed/.test(insp) && /unsupported|\bstatus\b/.test(insp), 'inspector.js: статусы записей');
assert.ok(/Записей нет\./.test(insp), 'inspector.js: подсказка «Записей нет.»');
assert.ok(/loadCheatHistory\(key\)/.test(insp), 'inspector.js: история запрашивается при открытии сущности');

// ---------- 7. CSS ----------
assert.ok(/\.oti-hist-row\b/.test(css), 'inspector.css: стили истории изменений');
assert.ok(/\.oti-loc-row\b/.test(css), 'inspector.css: стили строки локализации');

// ---------- 8. i18n: новые ключи во всех 4 языках ----------
const em = i18n.match(/var EXTRA = (\{[\s\S]*?\});\r?\n\s*Object\.keys\(EXTRA\)/);
assert.ok(em, 'i18n.js: не найден блок var EXTRA = {...};');
assert.ok(!/\n/.test(em[1]), 'i18n.js: EXTRA должна быть в одну строку');
const extra = JSON.parse(em[1]);
const KEYS = [
  'Числа', 'Строки', 'Пустые', 'Фильтр по типу значения', 'Выбрано',
  'Выбрать все видимые', 'Снять выбор', 'Установить выбранным', 'Прибавить', 'Шаг',
  'Инспектор', 'Открыть в инспекторе', 'Выберите переменные.', 'Введите значение.',
  'Нет числовых переменных.', 'Применено', 'Продолжить',
  'Установить значение выбранным переменным?', 'Прибавить к выбранным переменным?',
  'Модуль инспектора не загружен (public/inspector.js).',
  'Править перевод', 'Открыть в локализации', 'Перевод названия',
  'Перевод сохранён', 'Перевод сброшен', 'История изменений'
];
for (const l of ['en', 'ja', 'zh', 'hi']) {
  assert.ok(extra[l] && typeof extra[l] === 'object', 'i18n.js: нет EXTRA.' + l);
  for (const k of KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(extra[l], k), 'EXTRA.' + l + ': нет ключа «' + k + '»');
    assert.ok(String(extra[l][k]).trim().length > 0, 'EXTRA.' + l + ': пустой перевод «' + k + '»');
  }
}
for (const l of ['ja', 'zh', 'hi']) {
  for (const k of KEYS) {
    assert.ok(!/[А-Яа-яЁё]/.test(String(extra[l][k])), 'EXTRA.' + l + ': русский текст в «' + k + '»');
  }
}
// en-переводы действительно на латинице (кроме спецсимвола → в «Открыть в инспекторе» нет).
for (const k of ['Числа', 'Строки', 'Пустые', 'Выбрано', 'Инспектор', 'История изменений']) {
  assert.ok(/[A-Za-z]/.test(String(extra.en[k])), 'EXTRA.en: перевод «' + k + '» не на английском');
}

console.log('inspector-mcenter-087.test.js: ok');
