'use strict';
// ============================================================
// 0.90 — JSON-переменные:
//   1) server/varjson.js: validateJsonText/validateValue (лимиты,
//      глубина, прототипы, конечные числа, строки, массивы, ключи,
//      итеративность), normalize, serializeValue, valueType, diffJson;
//   2) server/cheatmv.js: act var.json (ACTS/actStatus, безопасный JS,
//      без инъекций, ошибки -> {ok:false,error}), снимок с объектами;
//   3) server/cheathist.js: объектные значения в снимках/плане
//      восстановления (var.json), лимиты/бюджет, обратная совместимость,
//      saveSnap -> restorePlan -> normalize round-trip.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const vj = require('../server/varjson');
const cheat = require('../server/cheatmv');
const h = require('../server/cheathist');
const { ACTS, actCode, actStatus, snapshotCode } = cheat;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-varjson090-'));

// ------------------------------------------------------------
// 0. valueType / экспорт модуля
// ------------------------------------------------------------
assert.strictEqual(typeof vj.validateJsonText, 'function', 'validateJsonText экспортирован');
assert.strictEqual(typeof vj.validateValue, 'function', 'validateValue экспортирован');
assert.strictEqual(typeof vj.normalize, 'function', 'normalize экспортирован');
assert.strictEqual(typeof vj.serializeValue, 'function', 'serializeValue экспортирован');
assert.strictEqual(typeof vj.diffJson, 'function', 'diffJson экспортирован');
assert.strictEqual(typeof vj.valueType, 'function', 'valueType экспортирован');
assert.deepStrictEqual(vj.DEFAULT_LIMITS, { maxBytes: 65536, maxDepth: 16, maxKeys: 2000, maxArray: 5000, maxString: 4000 }, 'лимиты по умолчанию');
assert.strictEqual(vj.valueType({}), 'object');
assert.strictEqual(vj.valueType([]), 'array');
assert.strictEqual(vj.valueType(null), 'primitive');
assert.strictEqual(vj.valueType(5), 'primitive');
assert.strictEqual(vj.valueType('x'), 'primitive');
assert.strictEqual(vj.valueType(true), 'primitive');

// ------------------------------------------------------------
// 1. validateJsonText — базовое, нормализация, не-строка, синтаксис
// ------------------------------------------------------------
{
  const r = vj.validateJsonText('{ "b": 1, "a": [2, {"x":"y"}] }');
  assert.strictEqual(r.ok, true, 'валидный JSON');
  assert.strictEqual(r.valid, true);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.value, { b: 1, a: [2, { x: 'y' }] });
  assert.strictEqual(r.normalized, '{"a":[2,{"x":"y"}],"b":1}', 'стабильная нормализация: ключи отсортированы');
  assert.strictEqual(r.bytes, Buffer.byteLength(r.normalized, 'utf8'));
  assert.strictEqual(r.depth, 3, 'глубина: объект -> массив -> объект');
  assert.strictEqual(r.valueType, 'object');
  assert.deepStrictEqual(r.limits, vj.DEFAULT_LIMITS);

  const ra = vj.validateJsonText('[1,2,3]');
  assert.strictEqual(ra.ok, true);
  assert.strictEqual(ra.valueType, 'array');
  assert.strictEqual(ra.depth, 1);
  assert.strictEqual(ra.normalized, '[1,2,3]');

  for (const [txt, exp, ty] of [['42', '42', 'primitive'], ['"str"', '"str"', 'primitive'], ['null', 'null', 'primitive'], ['true', 'true', 'primitive']]) {
    const rp = vj.validateJsonText(txt);
    assert.strictEqual(rp.ok, true, 'примитив ' + txt);
    assert.strictEqual(rp.normalized, exp);
    assert.strictEqual(rp.valueType, ty);
    assert.strictEqual(rp.depth, 0, 'глубина примитива 0');
  }

  // Нормализация вложенных объектов с разным порядком ключей одинакова.
  const n1 = vj.validateJsonText('{"z":1,"a":{"y":2,"b":3}}').normalized;
  const n2 = vj.validateJsonText('{"a":{"b":3,"y":2},"z":1}').normalized;
  assert.strictEqual(n1, n2, 'нормализация не зависит от порядка ключей');
  assert.strictEqual(n1, '{"a":{"b":3,"y":2},"z":1}');

  // Не-строка.
  for (const bad of [null, undefined, 123, {}, [], true]) {
    const rb = vj.validateJsonText(bad);
    assert.strictEqual(rb.ok, false, 'не-строка отклонена: ' + String(bad));
    assert.strictEqual(rb.valid, false);
    assert.ok(rb.errors.length >= 1 && rb.errors[0].path === '$');
    assert.strictEqual(rb.normalized, '');
  }

  // Синтаксис/строгость JSON.
  for (const bad of ['', '   ', '{a:1}', "{'a':1}", '{"a":}', 'undefined', 'NaN', '1 2', '[1,]', '{"a":1,}']) {
    const rb = vj.validateJsonText(bad);
    assert.strictEqual(rb.ok, false, 'некорректный JSON отклонён: ' + JSON.stringify(bad));
    assert.ok(rb.errors.some(e => e.path === '$' && /некорректный JSON/.test(e.message)), 'ошибка парсинга: ' + JSON.stringify(rb.errors));
  }
}

// ------------------------------------------------------------
// 2. Лимиты: байты, глубина, ключи, массивы, строки, конечность
// ------------------------------------------------------------
{
  // maxBytes (дефолт 65536).
  const huge = '{"s":"' + 'a'.repeat(65536) + '"}';
  const rb = vj.validateJsonText(huge);
  assert.strictEqual(rb.ok, false, 'больше maxBytes отклонён');
  assert.ok(rb.errors.some(e => /больше 65536/.test(e.message)));
  const atLimit = '{"s":"' + 'a'.repeat(65520) + '"}'; // ~65533 байт
  if (Buffer.byteLength(atLimit, 'utf8') <= 65536) {
    assert.strictEqual(vj.validateJsonText(atLimit, { maxString: 65536 }).ok, true, 'в пределах maxBytes проходит');
  }
  // Кастомный maxBytes.
  assert.strictEqual(vj.validateJsonText('{"a":1}', { maxBytes: 7 }).ok, true, 'ровно maxBytes');
  assert.strictEqual(vj.validateJsonText('{"a":10}', { maxBytes: 7 }).ok, false, 'больше кастомного maxBytes');
  // Пробелы тоже считаются в байты.
  assert.strictEqual(vj.validateJsonText('{ "a": 1 }', { maxBytes: 8 }).ok, false, 'байты исходного текста с пробелами');

  // maxDepth: 16 уровней ок, 17 — ошибка (итеративно, без рекурсии).
  const d16 = '['.repeat(16) + '1' + ']'.repeat(16);
  const r16 = vj.validateJsonText(d16);
  assert.strictEqual(r16.ok, true, 'глубина 16 допустима');
  assert.strictEqual(r16.depth, 16);
  const d17 = '['.repeat(17) + '1' + ']'.repeat(17);
  const r17 = vj.validateJsonText(d17);
  assert.strictEqual(r17.ok, false, 'глубина 17 отклонена');
  assert.ok(r17.errors.some(e => /глубина/.test(e.message)), 'ошибка глубины');
  // Вложенные объекты тоже считаются.
  let nestedObj = '{"a":'.repeat(16) + '1' + '}'.repeat(16);
  assert.strictEqual(vj.validateJsonText(nestedObj).ok, true, '16 вложенных объектов допустимы');
  nestedObj = '{"a":'.repeat(17) + '1' + '}'.repeat(17);
  assert.strictEqual(vj.validateJsonText(nestedObj).ok, false, '17 вложенных объектов отклонены');
  // Кастомный maxDepth.
  assert.strictEqual(vj.validateJsonText('[[[1]]]', { maxDepth: 3 }).ok, true);
  assert.strictEqual(vj.validateJsonText('[[[[1]]]]', { maxDepth: 3 }).ok, false);
  // Очень глубокая строка не роняет валидатор (без RangeError).
  const veryDeep = '['.repeat(5000) + '1' + ']'.repeat(5000);
  let deepRes = null;
  assert.doesNotThrow(() => { deepRes = vj.validateJsonText(veryDeep); }, 'глубокая вложенность не роняет');
  assert.strictEqual(deepRes.ok, false, 'очень глубокая вложенность отклонена');

  // maxKeys (всего ключей документа).
  const mk = (n) => {
    const o = {};
    for (let i = 0; i < n; i++) o['k' + i] = i;
    return JSON.stringify(o);
  };
  assert.strictEqual(vj.validateJsonText(mk(2000)).ok, true, '2000 ключей допустимо');
  const rk = vj.validateJsonText(mk(2001));
  assert.strictEqual(rk.ok, false, '2001 ключ отклонён');
  assert.ok(rk.errors.some(e => /ключей/.test(e.message)));
  assert.strictEqual(vj.validateJsonText('{"a":{"b":1,"c":2},"d":3}', { maxKeys: 4 }).ok, true, '4 ключа всего (a,b,c,d)');
  assert.strictEqual(vj.validateJsonText('{"a":{"b":1,"c":2},"d":3}', { maxKeys: 3 }).ok, false, 'вложенные ключи суммируются');

  // maxArray.
  const arr = (n) => '[' + new Array(n).fill('0').join(',') + ']';
  assert.strictEqual(vj.validateJsonText(arr(5000)).ok, true, '5000 элементов массива допустимо');
  const rarr = vj.validateJsonText(arr(5001));
  assert.strictEqual(rarr.ok, false, '5001 элемент отклонён');
  assert.ok(rarr.errors.some(e => /массив/.test(e.message)));
  assert.strictEqual(vj.validateJsonText('[1,2,3]', { maxArray: 3 }).ok, true);
  assert.strictEqual(vj.validateJsonText('[1,2,3,4]', { maxArray: 3 }).ok, false);

  // maxString: значения и ключи.
  const s4000 = JSON.stringify({ s: 'x'.repeat(4000) });
  assert.strictEqual(vj.validateJsonText(s4000).ok, true, 'строка 4000 допустима');
  const s4001 = JSON.stringify({ s: 'x'.repeat(4001) });
  const rs = vj.validateJsonText(s4001);
  assert.strictEqual(rs.ok, false, 'строка 4001 отклонена');
  assert.ok(rs.errors.some(e => e.path === '$.s' && /строк/.test(e.message)));
  assert.strictEqual(vj.validateJsonText('{"abcdef":1}', { maxString: 5 }).ok, false, 'длинный ключ отклонён');
  assert.strictEqual(vj.validateJsonText('"abcdef"', { maxString: 5 }).ok, false, 'кастомный maxString');

  // Конечные числа: 1e999 -> Infinity (JSON.parse) — ошибка.
  const rn = vj.validateJsonText('1e999');
  assert.strictEqual(rn.ok, false, 'бесконечное число отклонено');
  assert.ok(rn.errors.some(e => /конечн/.test(e.message)));
  const rn2 = vj.validateJsonText('{"a":-1e999}');
  assert.strictEqual(rn2.ok, false, 'вложенное -Infinity отклонено');
  assert.ok(rn2.errors.some(e => e.path === '$.a'));
  const rn3 = vj.validateJsonText('[{"x":1e999}]');
  assert.strictEqual(rn3.ok, false);
  assert.ok(rn3.errors.some(e => e.path === '$[0].x'), 'путь к числу: ' + JSON.stringify(rn3.errors));
  assert.strictEqual(vj.validateJsonText('[0,1e308,-3.5]').ok, true, 'конечные числа допустимы');
}

// ------------------------------------------------------------
// 3. Запрет прототипных ключей
// ------------------------------------------------------------
{
  const cases = [
    ['{"__proto__":{"polluted":1}}', '$.__proto__'],
    ['{"a":{"constructor":1}}', '$.a.constructor'],
    ['{"prototype":[]}', '$.prototype'],
    ['[{"__proto__":1}]', '$[0].__proto__'],
    ['{"x":[{"constructor":{"prototype":1}}]}', '$.x[0].constructor']
  ];
  for (const [txt, expPath] of cases) {
    const r = vj.validateJsonText(txt);
    assert.strictEqual(r.ok, false, 'прототипный ключ отклонён: ' + txt);
    assert.ok(r.errors.some(e => e.path === expPath && /запрещённый ключ/.test(e.message)), 'путь ' + expPath + ': ' + JSON.stringify(r.errors));
  }
  assert.strictEqual(({}).polluted, undefined, 'глобальный прототип не загрязнён');
  // Обычный текст с "__proto__" как значением строки — не ключ, допустим.
  assert.strictEqual(vj.validateJsonText('{"a":"__proto__"}').ok, true);
  // validateValue: собственный __proto__ из JSON.parse тоже запрещён.
  const parsed = JSON.parse('{"__proto__":{"x":1},"ok":1}');
  const rv = vj.validateValue(parsed);
  assert.strictEqual(rv.ok, false, 'validateValue запрещает __proto__');
  assert.ok(rv.errors.some(e => e.path === '$.__proto__'));
}

// ------------------------------------------------------------
// 4. validateValue: типы, циклы, общие ссылки, ошибки
// ------------------------------------------------------------
{
  assert.strictEqual(vj.validateValue({ a: 1 }).ok, true);
  assert.strictEqual(vj.validateValue({ a: 1 }).depth, 1);
  assert.strictEqual(vj.validateValue({ a: [1, { b: 2 }] }).depth, 3);
  assert.strictEqual(vj.validateValue('str').ok, true);
  assert.strictEqual(vj.validateValue(null).ok, true);
  assert.strictEqual(vj.validateValue(undefined).ok, false, 'undefined не JSON');
  assert.strictEqual(vj.validateValue(NaN).ok, false, 'NaN не JSON');
  assert.strictEqual(vj.validateValue(Infinity).ok, false, 'Infinity не JSON');
  assert.strictEqual(vj.validateValue(function () {}).ok, false, 'функция не JSON');
  assert.strictEqual(vj.validateValue(Symbol('x')).ok, false, 'symbol не JSON');
  assert.strictEqual(vj.validateValue(BigInt(1)).ok, false, 'bigint не JSON');
  // Цикл — ошибка, без зависания/переполнения.
  const cyc = { a: 1 };
  cyc.self = cyc;
  const rc = vj.validateValue(cyc);
  assert.strictEqual(rc.ok, false, 'цикл отклонён');
  assert.ok(rc.errors.some(e => /циклическая/.test(e.message)));
  // Общая (не циклическая) ссылка допустима.
  const shared = { x: 1 };
  const rs = vj.validateValue({ a: shared, b: shared });
  assert.strictEqual(rs.ok, true, 'общий подобъект без цикла допустим');
  assert.strictEqual(rs.depth, 2);
  // Ограничение числа ошибок.
  const objBad = {};
  for (let i = 0; i < 50; i++) objBad['k' + i] = 1;
  const limRes = vj.validateValue(objBad, { maxString: 1 });
  assert.ok(limRes.errors.length <= 20, 'ошибок не больше 20: ' + limRes.errors.length);
}

// ------------------------------------------------------------
// 5. normalize / serializeValue
// ------------------------------------------------------------
{
  assert.strictEqual(vj.normalize({ b: 1, a: [3, { y: 2, x: 1 }] }), '{"a":[3,{"x":1,"y":2}],"b":1}');
  assert.strictEqual(vj.normalize('x'), '"x"');
  assert.strictEqual(vj.normalize(null), 'null');
  // serializeValue: всегда валидный JSON, безопасен для циклов/не-JSON.
  const cyc = { a: 1 };
  cyc.self = cyc;
  const sCyc = vj.serializeValue(cyc);
  const pCyc = JSON.parse(sCyc);
  assert.strictEqual(pCyc.a, 1);
  assert.strictEqual(pCyc.self, '[circular]', 'цикл заменён маркером');
  const sTypes = vj.serializeValue({ n: NaN, i: Infinity, b: BigInt(5), u: undefined, f: function () {}, ok: true });
  const pTypes = JSON.parse(sTypes);
  assert.strictEqual(pTypes.n, null, 'NaN -> null');
  assert.strictEqual(pTypes.i, null, 'Infinity -> null');
  assert.strictEqual(pTypes.b, '5', 'BigInt -> строка');
  assert.strictEqual('u' in pTypes, false, 'undefined-свойство опущено');
  assert.strictEqual('f' in pTypes, false, 'функция опущена');
  assert.strictEqual(pTypes.ok, true);
  assert.strictEqual(vj.serializeValue(undefined), 'null', 'корень undefined -> null');
  assert.strictEqual(vj.serializeValue([undefined, function () {}]), '[null,null]', 'в массиве undefined/функция -> null');
  // Глубина: >16 -> маркер, результат — валидный JSON.
  let deep = 1;
  for (let i = 0; i < 20; i++) deep = [deep];
  const sDeep = vj.serializeValue(deep);
  assert.doesNotThrow(() => JSON.parse(sDeep), 'глубокий serializeValue — валидный JSON');
  assert.ok(sDeep.includes('[max-depth]'), 'превышение глубины помечено');
  // Прототипные ключи не сериализуются.
  const withProto = JSON.parse('{"__proto__":{"x":1},"constructor":2,"a":3}');
  assert.strictEqual(vj.serializeValue(withProto), '{"a":3}', 'прототипные ключи опущены');
}

// ------------------------------------------------------------
// 6. diffJson
// ------------------------------------------------------------
{
  assert.deepStrictEqual(vj.diffJson({ a: 1 }, { a: 1 }), []);
  assert.deepStrictEqual(vj.diffJson(1, 2), [{ path: '$', from: 1, to: 2 }]);
  const d = vj.diffJson({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 });
  assert.deepStrictEqual(d, [
    { path: '$.b', from: 2, to: 3 },
    { path: '$.c', from: undefined, to: 4 }
  ]);
  // В JSON-ответе удалённый ключ без to, добавленный — без from.
  const jd = JSON.parse(JSON.stringify(vj.diffJson({ a: 1, b: 2 }, { a: 1, c: 3 })));
  assert.deepStrictEqual(jd, [
    { path: '$.b', from: 2 },
    { path: '$.c', to: 3 }
  ]);
  // Массивы и вложенность.
  const da = vj.diffJson({ a: { b: [1, 2] } }, { a: { b: [1, 3, 4] } });
  assert.deepStrictEqual(da, [
    { path: '$.a.b[1]', from: 2, to: 3 },
    { path: '$.a.b[2]', from: undefined, to: 4 }
  ]);
  // Смена типа — одна запись.
  const dt = vj.diffJson({ a: { x: 1 } }, { a: [1] });
  assert.deepStrictEqual(dt, [{ path: '$.a', from: { x: 1 }, to: [1] }]);
  // Особый ключ.
  assert.deepStrictEqual(vj.diffJson({ 'a.b': 1 }, { 'a.b': 2 }), [{ path: '$["a.b"]', from: 1, to: 2 }]);
  // max.
  const bigA = {};
  const bigB = {};
  for (let i = 0; i < 10; i++) { bigA['k' + i] = i; bigB['k' + i] = i + 100; }
  const dm = vj.diffJson(bigA, bigB, 3);
  assert.strictEqual(dm.length, 3, 'max ограничивает список');
  assert.ok(dm.every(x => x.from !== undefined && x.to !== undefined));
  // Циклы не роняют и не зацикливают.
  const ca = { x: 1 };
  ca.self = ca;
  const cb = { x: 2 };
  cb.self = cb;
  let dc = null;
  assert.doesNotThrow(() => { dc = vj.diffJson(ca, cb); }, 'diffJson на циклах не падает');
  assert.ok(Array.isArray(dc) && dc.some(x => x.path === '$.x' && x.from === 1 && x.to === 2));
  // Глубокая вложенность не падает.
  let deepA = 1;
  let deepB = 2;
  for (let i = 0; i < 100; i++) { deepA = [deepA]; deepB = [deepB]; }
  assert.doesNotThrow(() => vj.diffJson(deepA, deepB), 'глубокий diff не падает');
}

// ------------------------------------------------------------
// 7. cheatmv: act var.json
// ------------------------------------------------------------
function makeCtx() {
  const ctx = {
    $dataSystem: { variables: [null, 'V1', 'V2'], switches: [null] },
    $gameVariables: {
      _v: {},
      value(i) { return this._v[i] === undefined ? 0 : this._v[i]; },
      setValue(i, v) { this._v[i] = v; }
    }
  };
  vm.createContext(ctx);
  vm.runInContext('var window = globalThis;', ctx);
  return ctx;
}
function evalCtx(ctx, code) {
  ctx.__otCode = code;
  return vm.runInContext(
    '(function () { var fn = new Function("$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp", __otCode);' +
    ' return fn.apply(window, [window.$gameVariables, window.$gamePlayer, window.$gameParty, window.$gameMap, window.$gameTemp]); })()',
    ctx
  );
}
function plain(v) {
  if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v));
  return v;
}
function act(ctx, name, args) {
  return plain(evalCtx(ctx, actCode(name, args)));
}

assert.ok(ACTS.indexOf('var.json') >= 0, 'ACTS содержит var.json');
assert.strictEqual(new Set(ACTS).size, ACTS.length, 'ACTS без дублей');
assert.strictEqual(actStatus('var.json').status, 'ok', 'actStatus(var.json) = ok');
{
  const code = actCode('var.json', {});
  assert.strictEqual(typeof code, 'string', 'actCode(var.json) — строка');
  assert.strictEqual(typeof new Function('$gameVariables,$gamePlayer,$gameParty,$gameMap,$gameTemp', code), 'function', 'код компилируется');
}

{
  const ctx = makeCtx();
  // Объект.
  let r = act(ctx, 'var.json', { id: 2, v: '{"b":[1,2],"a":"x"}' });
  assert.strictEqual(r.ok, true, 'var.json объект: ' + JSON.stringify(r));
  assert.strictEqual(r.id, 2);
  assert.strictEqual(r.valueType, 'object');
  assert.deepStrictEqual(plain(ctx.$gameVariables.value(2)), { b: [1, 2], a: 'x' }, 'объект записан в переменную');
  assert.deepStrictEqual(r.v, { b: [1, 2], a: 'x' });
  // Массив.
  r = act(ctx, 'var.json', { id: 3, v: '[1,{"x":true},null]' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.valueType, 'array');
  assert.deepStrictEqual(plain(ctx.$gameVariables.value(3)), [1, { x: true }, null], 'массив записан');
  // Примитивы через JSON-строку.
  r = act(ctx, 'var.json', { id: 4, v: '"привет"' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameVariables.value(4), 'привет');
  r = act(ctx, 'var.json', { id: 5, v: '42' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.valueType, 'primitive');
  assert.strictEqual(ctx.$gameVariables.value(5), 42);
  r = act(ctx, 'var.json', { id: 6, v: 'null' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameVariables.value(6), null);
  // var.set для примитивов не изменён.
  r = act(ctx, 'var.set', { id: 7, v: 777 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(ctx.$gameVariables.value(7), 777);

  // Генерируемый код содержит JSON.parse с экранированным литералом.
  const code = actCode('var.json', { id: 2, v: '{"a":"x"}' });
  assert.ok(/JSON\.parse\(/.test(code), 'код использует JSON.parse');
  assert.ok(/setValue\(/.test(code), 'код вызывает setValue');
  assert.ok(!/var\.json/.test(code), 'в коде нет имени act');

  // Инъекция через JSON-строку невозможна: спецсимволы остаются значением.
  const evil = '"; globalThis.__pwned = 1; //';
  r = act(ctx, 'var.json', { id: 8, v: JSON.stringify(evil) });
  assert.strictEqual(r.ok, true, 'строка с попыткой инъекции — валидный JSON');
  assert.strictEqual(ctx.$gameVariables.value(8), evil, 'значение осталось строкой');
  assert.strictEqual(ctx.__pwned, undefined, 'инъекция не выполнилась');
  // Значение с переводами строк/кавычками/U+2028.
  const tricky = 'line1\nline2 "quoted" \\ \u2028 \u2029 </script>';
  r = act(ctx, 'var.json', { id: 9, v: JSON.stringify({ s: tricky }) });
  assert.strictEqual(r.ok, true, 'tricky JSON выполнен: ' + JSON.stringify(r));
  assert.deepStrictEqual(plain(ctx.$gameVariables.value(9)), { s: tricky }, 'спецсимволы сохранены без искажений');
}

{
  // Ошибки валидации: actCode не бросает, результат {ok:false,error}, значение не меняется.
  const ctx = makeCtx();
  ctx.$gameVariables._v[2] = 'old';
  const badCases = [
    [{ id: 2, v: '{bad' }, /JSON/],
    [{ id: 2, v: '{"__proto__":{"x":1}}' }, /запрещённый ключ/],
    [{ id: 2, v: '1e999' }, /конечн/],
    [{ id: 2, v: '{"s":"' + 'a'.repeat(4001) + '"}' }, /строк/],
    [{ id: 2, v: '['.repeat(17) + '1' + ']'.repeat(17) }, /глубина/],
    [{ id: 2, v: '[' + new Array(5001).fill('0').join(',') + ']' }, /массив/],
    [{ id: 2, v: '{"s":"' + 'a'.repeat(70000) + '"}' }, /65536|байт/],
    [{ id: 2, v: { a: 1 } }, /строкой JSON/],
    [{ id: 0, v: '{"a":1}' }, /id/],
    [{ id: -5, v: '{"a":1}' }, /id/],
    [{ id: 'abc', v: '{"a":1}' }, /id/]
  ];
  for (const [args, re] of badCases) {
    let r = null;
    assert.doesNotThrow(() => { r = act(ctx, 'var.json', args); }, 'actCode(var.json) не бросает: ' + JSON.stringify(args));
    assert.strictEqual(r.ok, false, 'ошибка -> ok:false: ' + JSON.stringify(r));
    assert.ok(re.test(String(r.error || '')), 'текст ошибки ' + re + ': ' + r.error);
  }
  assert.strictEqual(ctx.$gameVariables.value(2), 'old', 'при ошибках значение не изменено');
}

{
  // Снимок: объектные переменные попадают без потери, цикл не ломает JSON.
  const ctx = makeCtx();
  ctx.$gameVariables._v[1] = { nested: { a: [1, 2, 3] }, s: 'x' };
  const circ = { n: 1 };
  circ.self = circ;
  ctx.$gameVariables._v[2] = circ;
  const snap = plain(evalCtx(ctx, snapshotCode()));
  const v1 = snap.variables.find(x => x.id === 1);
  assert.ok(v1, 'переменная 1 в снимке');
  assert.deepStrictEqual(v1.v, { nested: { a: [1, 2, 3] }, s: 'x' }, 'объект переменной в снимке без потери');
  const v2 = snap.variables.find(x => x.id === 2);
  assert.ok(v2 && v2.v && v2.v.n === 1 && v2.v.self === '[circular]', 'цикл в снимке заменён маркером');
}

// ------------------------------------------------------------
// 8. cheathist: объектные значения в снимках
// ------------------------------------------------------------
const liveSnap = {
  engine: 'mv', gold: 1234,
  variables: [
    { id: 1, name: 'A', v: 500 },
    { id: 2, name: 'B', v: 0 },
    { id: 3, name: 'C', v: 'txt' },
    { id: 4, name: 'D', v: { b: 1, a: [true, null, 's'] } },
    { id: 5, name: 'E', v: [1, 2, { k: 'v' }] }
  ],
  switches: [{ id: 1, v: true }, { id: 2, v: false }],
  items: [{ id: 1, count: 3 }],
  weapons: [], armors: []
};
{
  const st = h.extractState(liveSnap);
  assert.strictEqual(st.engine, 'mv');
  assert.strictEqual(st.full, 1);
  assert.strictEqual(st.gold, 1234);
  assert.strictEqual(st.variables['1'], 500);
  assert.strictEqual(st.variables['2'], 0);
  assert.strictEqual(st.variables['3'], 'txt');
  assert.deepStrictEqual(st.variables['4'], { a: [true, null, 's'], b: 1 }, 'объект сохранён (и нормализован)');
  assert.deepStrictEqual(st.variables['5'], [1, 2, { k: 'v' }], 'массив сохранён');
  assert.strictEqual(st.truncated, undefined, 'без обрезки');

  // map-формат тоже сохраняет объекты.
  const stMap = h.normalizeStateInput({
    engine: 'mv',
    variables: { 1: 5, 4: { z: 1, y: [2] } },
    switches: {}, items: {}, weapons: {}, armors: {}
  });
  assert.strictEqual(stMap.variables['1'], 5);
  assert.deepStrictEqual(stMap.variables['4'], { y: [2], z: 1 });
  // Старый снимок (только примитивы) читается как раньше.
  const oldSt = h.extractState({ engine: 'mv', variables: { 1: 5, 2: 'x' }, switches: { 1: 1 }, items: {}, weapons: {}, armors: {} });
  assert.deepStrictEqual(oldSt.variables, { 1: 5, 2: 'x' });
  assert.strictEqual(oldSt.full, 1);

  // Строки >4000 по-прежнему отбрасываются (не режутся).
  const stLong = h.normalizeStateInput({
    engine: 'mv',
    variables: [{ id: 1, v: 'x'.repeat(4001) }, { id: 2, v: 'ok' }],
    switches: {}, items: {}, weapons: {}, armors: {}
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(stLong.variables, '1'), false);
  assert.strictEqual(stLong.variables['2'], 'ok');
  assert.strictEqual(stLong.truncated, 1);

  // Объект с прототипным ключом / не-JSON значением отбрасывается.
  const dirtyObj = JSON.parse('{"__proto__":{"x":1},"ok":1}');
  const stDirty = h.normalizeStateInput({
    engine: 'mv',
    variables: [{ id: 1, v: dirtyObj }, { id: 2, v: { ok: 2 } }, { id: 3, v: { inf: Infinity } }],
    switches: {}, items: {}, weapons: {}, armors: {}
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(stDirty.variables, '1'), false, 'объект с __proto__ отброшен');
  assert.deepStrictEqual(stDirty.variables['2'], { ok: 2 });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(stDirty.variables, '3'), false, 'объект с Infinity отброшен');

  // Слишком большой/глубокий объект отбрасывается целиком, truncated:1 (не режется).
  const stBig = h.normalizeStateInput({
    engine: 'mv',
    variables: [{ id: 1, v: { s: 'x'.repeat(70000) } }, { id: 2, v: { ok: 1 } }],
    switches: {}, items: {}, weapons: {}, armors: {}
  });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(stBig.variables, '1'), false, 'огромный объект отброшен');
  assert.deepStrictEqual(stBig.variables['2'], { ok: 1 });
  assert.strictEqual(stBig.truncated, 1, 'отметка truncated');
  let deepVal = 1;
  for (let i = 0; i < 17; i++) deepVal = { a: deepVal };
  const stDeep = h.normalizeStateInput({ engine: 'mv', variables: [{ id: 1, v: deepVal }], switches: {}, items: {}, weapons: {}, armors: {} });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(stDeep.variables, '1'), false, 'слишком глубокий объект отброшен');
  assert.strictEqual(stDeep.truncated, 1);

  // Бюджет состояния 1.5 МБ: лишние объекты отбрасываются целиком.
  const many = [];
  for (let i = 1; i <= 600; i++) many.push({ id: i, v: { s: 'Z'.repeat(3000) } });
  const stBudget = h.normalizeStateInput({ engine: 'mv', gold: 1, variables: many, switches: [], items: [], weapons: [], armors: [] });
  assert.strictEqual(stBudget.truncated, 1, 'превышение бюджета помечает truncated');
  const kept = Object.keys(stBudget.variables);
  assert.ok(kept.length > 0 && kept.length < 600, 'часть объектов сохранена: ' + kept.length);
  for (const id of kept) {
    assert.deepStrictEqual(stBudget.variables[id], { s: 'Z'.repeat(3000) }, 'сохранённый объект не порезан');
  }
  assert.ok(Buffer.byteLength(JSON.stringify(stBudget), 'utf8') <= h.MAX_STATE_BYTES, 'состояние в пределах бюджета');
  assert.ok(h.MAX_STATE_OBJ >= 65536, 'лимит объекта — как var.json');
}

// ------------------------------------------------------------
// 9. restorePlan: объекты -> var.json, примитивы -> var.set
// ------------------------------------------------------------
{
  const state = {
    engine: 'mv',
    full: 1,
    variables: { 1: 500, 2: { a: [1, 2] }, 3: 'txt', 4: [true, null], 5: true, 6: null },
    switches: { 1: 1 },
    items: {}, weapons: {}, armors: {}, gold: null
  };
  const plan = h.restorePlan(state);
  const byId = {};
  for (const p of plan) if (p.act === 'var.set' || p.act === 'var.json') byId[p.args.id] = p;
  assert.strictEqual(byId[1].act, 'var.set');
  assert.deepStrictEqual(byId[1].args, { id: 1, v: 500 });
  assert.strictEqual(byId[2].act, 'var.json', 'объект -> var.json');
  assert.strictEqual(typeof byId[2].args.v, 'string', 'v — JSON-строка');
  assert.deepStrictEqual(JSON.parse(byId[2].args.v), { a: [1, 2] });
  assert.strictEqual(byId[3].act, 'var.set');
  assert.deepStrictEqual(byId[3].args, { id: 3, v: 'txt' });
  assert.strictEqual(byId[4].act, 'var.json', 'массив -> var.json');
  assert.deepStrictEqual(JSON.parse(byId[4].args.v), [true, null]);
  assert.strictEqual(byId[5].act, 'var.set');
  assert.deepStrictEqual(byId[5].args, { id: 5, v: true });
  assert.strictEqual(byId[6].act, 'var.set');
  assert.deepStrictEqual(byId[6].args, { id: 6, v: null });

  const info = h.restorePlanInfo(state);
  assert.deepStrictEqual(info.kinds, { switches: 1, variables: 6, gold: 0, items: 0, weapons: 0, armors: 0 }, 'var.json считается в variables');

  // Невалидный объект в сыром состоянии не попадает в план.
  const badObj = JSON.parse('{"__proto__":1}');
  const planBad = h.restorePlan({ variables: { 1: badObj, 2: { ok: 1 } }, switches: {}, items: {}, weapons: {}, armors: {} });
  assert.strictEqual(planBad.some(p => p.args.id === 1), false, 'невалидный объект не в плане');
  assert.strictEqual(planBad.some(p => p.act === 'var.json' && p.args.id === 2), true);
  // Старый снимок: только var.set/switch.set.
  const oldPlan = h.restorePlan({ engine: 'mv', variables: { 1: 1, 2: 'x', 3: true }, switches: { 1: 0 }, items: {}, weapons: {}, armors: {} });
  assert.ok(oldPlan.every(p => p.act === 'var.set' || p.act === 'switch.set'), 'старый снимок — без var.json');
  assert.strictEqual(oldPlan.filter(p => p.act === 'var.set').length, 3);
}

// ------------------------------------------------------------
// 10. stateDiff с объектами
// ------------------------------------------------------------
{
  const a = { engine: 'mv', variables: { 1: 5, 2: { x: 1, y: [2] } }, switches: {}, items: {}, weapons: {}, armors: {} };
  const b = { engine: 'mv', variables: { 1: 5, 2: { y: [2], x: 1 } }, switches: {}, items: {}, weapons: {}, armors: {} };
  assert.strictEqual(h.stateDiff(a, b).total, 0, 'объекты с тем же содержимым равны');
  const c = { engine: 'mv', variables: { 1: 5, 2: { x: 1, y: [3] } }, switches: {}, items: {}, weapons: {}, armors: {} };
  const df = h.stateDiff(a, c);
  assert.strictEqual(df.total, 1);
  assert.strictEqual(df.variables[0].id, 2);
  assert.deepStrictEqual(df.variables[0].a, { x: 1, y: [2] });
  assert.deepStrictEqual(df.variables[0].b, { x: 1, y: [3] });
  // Объект против строки/отсутствия — различие.
  assert.ok(h.stateDiff({ variables: { 1: { a: 1 } } }, { variables: { 1: '{"a":1}' } }).variables.length === 1, 'объект != строка');
  assert.ok(h.stateDiff({ variables: { 1: 0 } }, { variables: { 1: { a: 1 } } }).variables.length === 1, 'объект != 0');
}

// ------------------------------------------------------------
// 11. saveSnap / import / sanitize / round-trip
// ------------------------------------------------------------
{
  const exe = 'D:\\Games\\VarJson090\\Game.exe';
  const store = new h.CheatHistoryStore(path.join(tmp, 'hist'));
  const st = h.extractState(liveSnap);
  const snap = store.saveSnap(exe, 'Объекты', st);
  assert.ok(snap.id && snap.name === 'Объекты');
  const got = store.getSnap(exe, snap.id);
  assert.deepStrictEqual(got.state.variables['4'], { a: [true, null, 's'], b: 1 }, 'объект пережил запись в файл');
  assert.deepStrictEqual(got.state.variables['5'], [1, 2, { k: 'v' }], 'массив пережил запись в файл');
  const ls = store.list(exe);
  assert.strictEqual(ls.snaps[0].counts.variables, 5, 'счётчик переменных включает объектные');
  assert.strictEqual(ls.snaps[0].truncated, false);

  // export -> import сохраняет объекты.
  const ex = store.exportSnaps(exe);
  const store2 = new h.CheatHistoryStore(path.join(tmp, 'hist2'));
  const im = store2.importSnaps(exe, ex);
  assert.strictEqual(im.ok, true);
  const got2 = store2.getSnap(exe, store2.list(exe).snaps[0].id);
  assert.deepStrictEqual(got2.state, got.state, 'export/import не теряет объектные значения');

  // sanitizeState (импорт недоверенных данных) сохраняет валидные объекты и
  // вычищает прототипные ключи.
  const clean = h.sanitizeState({
    engine: 'MV', gold: 10,
    variables: { 1: 5, 2: { a: 1 }, 3: JSON.parse('{"__proto__":{"x":1},"b":2}') },
    switches: {}, items: {}, weapons: {}, armors: {}
  });
  assert.strictEqual(clean.engine, 'mv');
  assert.strictEqual(clean.variables['1'], 5);
  assert.deepStrictEqual(clean.variables['2'], { a: 1 });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(clean.variables, '3'), false);
  assert.strictEqual(clean.full, 1);

  // Round-trip: saveSnap -> restorePlan -> применить план -> normalizeStateInput.
  const plan = h.restorePlan(got.state);
  const vars = {};
  for (const p of plan) {
    if (p.act === 'var.set') vars[p.args.id] = p.args.v;
    else if (p.act === 'var.json') vars[p.args.id] = JSON.parse(p.args.v);
    else if (p.act === 'switch.set') { /* переключатели не входят в variables */ }
    else if (p.act === 'gold.set') { /* золото не входит в variables */ }
    else if (p.act === 'item.set') { /* предметы не входят в variables */ }
    else assert.fail('неожиданный act в плане: ' + p.act);
  }
  assert.deepStrictEqual(vars[4], { a: [true, null, 's'], b: 1 }, 'план восстанавливает объект');
  assert.deepStrictEqual(vars[5], [1, 2, { k: 'v' }], 'план восстанавливает массив');
  assert.strictEqual(vars[1], 500);
  assert.strictEqual(vars[2], 0);
  assert.strictEqual(vars[3], 'txt');
  const reSnap = {
    engine: 'mv',
    variables: Object.keys(vars).map(id => ({ id: Number(id), v: vars[id] })),
    switches: [], items: [], weapons: [], armors: []
  };
  const re = h.normalizeStateInput(reSnap);
  assert.deepStrictEqual(re.variables, got.state.variables, 'round-trip: normalize после плана даёт то же состояние');
  assert.strictEqual(h.stateDiff(got.state, re).variables.length, 0, 'stateDiff после round-trip пуст');

  // План реально исполняется кодом cheatmv (var.set/var.json) в песочнице.
  const ctx = makeCtx();
  for (const p of plan) {
    if (p.act !== 'var.set' && p.act !== 'var.json') continue;
    const r = act(ctx, p.act, p.args);
    assert.strictEqual(r.ok, true, 'план исполняется: ' + p.act + ' id=' + p.args.id + ': ' + JSON.stringify(r));
  }
  assert.strictEqual(ctx.$gameVariables.value(1), 500);
  assert.deepStrictEqual(plain(ctx.$gameVariables.value(4)), { a: [true, null, 's'], b: 1 }, 'var.json из плана записал объект');
  assert.deepStrictEqual(plain(ctx.$gameVariables.value(5)), [1, 2, { k: 'v' }], 'var.json из плана записал массив');
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
console.log('varjson-090.test.js: ok');
