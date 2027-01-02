'use strict';
// ============================================================
// Тест 0.92: fingerprint кэша переводов и инвалидация устаревших записей.
//   1. fingerprint.js: экспорты, нормализация, legacy/fresh.
//   2. server/trs.js: put/putMany/update/merge ставят v:2 и fp;
//      check/stats/fingerprintOf; отсутствие служебных ключей в map.
//   3. invalidate: dryRun, stale, legacy, mismatch, all, 0 matched,
//      бэкап <file>.otbak-<timestamp> (+ суффикс при коллизии).
//   4. Битый JSON и ключ '__proto__' (own-свойство, прототип цел).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fp = require('../server/fingerprint');
const { TrsCache } = require('../server/trs');

const HEX = /^[0-9a-f]{40}$/;
const exe = 'C:\\Games\\Game.exe';

// --- 1. fingerprint.js: экспорты и нормализация ---
assert.strictEqual(fp.CACHE_VERSION, 2, 'CACHE_VERSION=2');
for (const name of ['textFingerprint', 'entryFingerprint', 'gameFingerprint', 'isLegacyEntry', 'isFreshEntry']) {
  assert.strictEqual(typeof fp[name], 'function', 'экспорт ' + name);
}
const f1 = fp.textFingerprint('こんにちは', 'ja', 'ru');
assert.ok(HEX.test(f1), 'textFingerprint — sha1 hex (40 симв.)');
assert.strictEqual(f1, fp.textFingerprint('こんにちは', 'ja', 'ru'), 'детерминирован');
assert.strictEqual(
  fp.textFingerprint(123, null, undefined),
  fp.textFingerprint('123', '', ''),
  'нормализация: String(text), from||"", to||""'
);
assert.notStrictEqual(f1, fp.textFingerprint('привет', 'ja', 'ru'), 'текст влияет на fp');
assert.notStrictEqual(f1, fp.textFingerprint('こんにちは', 'en', 'ru'), 'from влияет на fp');
assert.notStrictEqual(f1, fp.textFingerprint('こんにちは', 'ja', 'en'), 'to влияет на fp');

assert.strictEqual(
  fp.gameFingerprint('C:/Games/Game.exe'),
  fp.gameFingerprint('c:\\games\\game.exe'),
  'gameFingerprint: регистр/слэши не важны'
);
assert.ok(HEX.test(fp.gameFingerprint()), 'gameFingerprint() без exe');
assert.strictEqual(fp.gameFingerprint(exe), new TrsCache('unused').keyFor(exe), 'keyFor = gameFingerprint');

assert.strictEqual(fp.entryFingerprint({ src: 'こんにちは' }, 'ja', 'ru'), f1, 'entryFingerprint(src)');
assert.strictEqual(fp.entryFingerprint({ text: 'こんにちは', from: 'ja', to: 'ru' }), f1, 'entryFingerprint(text/from/to)');
assert.strictEqual(fp.entryFingerprint('こんにちは', 'ja', 'ru'), f1, 'entryFingerprint(строка)');

assert.strictEqual(fp.isLegacyEntry({ from: 'ja', to: 'ru', dst: 'x', t: 1 }), true, 'без v/fp — legacy');
assert.strictEqual(fp.isLegacyEntry({ v: 2 }), true, 'без fp — legacy');
assert.strictEqual(fp.isLegacyEntry({ fp: f1 }), true, 'без v — legacy');
assert.strictEqual(fp.isLegacyEntry({ v: 2, fp: f1 }), false, 'v2+fp — не legacy');
assert.strictEqual(fp.isLegacyEntry(null), true, 'null — legacy');
assert.strictEqual(fp.isFreshEntry({ v: 2, fp: f1 }, 'こんにちは', 'ja', 'ru'), true, 'isFreshEntry: fp совпал');
assert.strictEqual(fp.isFreshEntry({ v: 2, fp: f1 }, 'こんにちは', 'en', 'ru'), false, 'isFreshEntry: fp не совпал');
assert.strictEqual(fp.isFreshEntry({ v: 2, fp: f1 }), true, 'isFreshEntry: структурно v2+fp');
assert.strictEqual(fp.isFreshEntry({ from: 'ja', to: 'ru', dst: 'x' }, 'こんにちは', 'ja', 'ru'), false, 'legacy не fresh');

// --- общие помощники ---
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-fp092-'));
let dirN = 0;
function newCache() {
  const dir = path.join(root, 'c' + (++dirN));
  fs.mkdirSync(dir, { recursive: true });
  return new TrsCache(dir);
}
function rawWrite(cache, cacheExe, obj) {
  fs.mkdirSync(cache.dir, { recursive: true });
  fs.writeFileSync(cache.fileFor(cacheExe), JSON.stringify(obj, null, 1), 'utf8');
}
function rawRead(cache, cacheExe) {
  return JSON.parse(fs.readFileSync(cache.fileFor(cacheExe), 'utf8'));
}
function backupsIn(cache) {
  return fs.readdirSync(cache.dir).filter(n => n.includes('.otbak-'));
}

// --- 2. legacy-файл без fp: get читается, check -> legacy/fresh:false ---
{
  const cache = newCache();
  const legacyEntry = { from: 'ja', to: 'ru', dst: 'привет', t: 1700000000000 };
  rawWrite(cache, exe, { 'こんにちは': legacyEntry });
  assert.deepStrictEqual(cache.get(exe), { 'こんにちは': legacyEntry }, 'legacy get читается как раньше');
  const c = cache.check(exe, 'こんにちは', 'ja', 'ru');
  assert.strictEqual(c.exists, true);
  assert.strictEqual(c.legacy, true);
  assert.strictEqual(c.fresh, false);
  assert.strictEqual(c.mismatch, false);
  assert.deepStrictEqual(c.entry, legacyEntry);
  assert.deepStrictEqual(
    cache.check(exe, 'нет строки', 'ja', 'ru'),
    { exists: false, fresh: false, legacy: false, mismatch: false, entry: null },
    'отсутствующая запись'
  );
  assert.deepStrictEqual(cache.stats(exe), { total: 1, fresh: 0, legacy: 1, mismatch: 0 });
  assert.strictEqual(cache.fingerprintOf('こんにちは', 'ja', 'ru'), f1, 'fingerprintOf');
}

// --- 3. put: v2/fp, свежесть, нет служебных ключей в map ---
{
  const cache = newCache();
  cache.put(exe, 'こんにちは', 'ja', 'ru', 'Привет');
  const map = cache.get(exe);
  assert.deepStrictEqual(Object.keys(map), ['こんにちは'], 'в map нет служебных ключей');
  const e = map['こんにちは'];
  assert.deepStrictEqual(Object.keys(e).sort(), ['dst', 'fp', 'from', 't', 'to', 'v'], 'поля записи v2');
  assert.strictEqual(e.from, 'ja');
  assert.strictEqual(e.to, 'ru');
  assert.strictEqual(e.dst, 'Привет');
  assert.strictEqual(e.v, 2);
  assert.strictEqual(e.fp, f1);
  assert.strictEqual(typeof e.t, 'number');
  const c = cache.check(exe, 'こんにちは', 'ja', 'ru');
  assert.strictEqual(c.exists, true);
  assert.strictEqual(c.fresh, true);
  assert.strictEqual(c.legacy, false);
  assert.strictEqual(c.mismatch, false);
  assert.strictEqual(c.entry.fp, e.fp);
}

// --- 4. putMany: все записи fresh с v2/fp ---
{
  const cache = newCache();
  cache.putMany(exe, [{ src: 'A', dst: 'а' }, { src: 'B', dst: 'б' }], 'ja', 'ru');
  for (const [s, dst] of [['A', 'а'], ['B', 'б']]) {
    const c = cache.check(exe, s, 'ja', 'ru');
    assert.ok(c.exists && c.fresh && !c.legacy && !c.mismatch, 'putMany fresh: ' + s);
    assert.strictEqual(c.entry.dst, dst);
    assert.strictEqual(c.entry.v, 2);
    assert.strictEqual(c.entry.fp, fp.textFingerprint(s, 'ja', 'ru'));
  }
  assert.deepStrictEqual(cache.stats(exe), { total: 2, fresh: 2, legacy: 0, mismatch: 0 });
}

// --- 5. смена from/to -> mismatch ---
{
  const cache = newCache();
  cache.put(exe, 'こんにちは', 'ja', 'ru', 'Привет');
  const c = cache.check(exe, 'こんにちは', 'en', 'ru');
  assert.strictEqual(c.exists, true);
  assert.strictEqual(c.mismatch, true);
  assert.strictEqual(c.fresh, false);
  assert.strictEqual(c.legacy, false);
  assert.deepStrictEqual(cache.stats(exe), { total: 1, fresh: 1, legacy: 0, mismatch: 0 });
  assert.deepStrictEqual(cache.stats(exe, 'en', 'ru'), { total: 1, fresh: 0, legacy: 0, mismatch: 1 });
  assert.deepStrictEqual(cache.stats(exe, 'ja', 'en'), { total: 1, fresh: 0, legacy: 0, mismatch: 1 });
}

// --- 6. update: сохраняет from/to, обновляет dst/t/fp/v (в т.ч. legacy) ---
{
  const cache = newCache();
  rawWrite(cache, exe, { 'こんにちは': { from: 'ja', to: 'ru', dst: 'старое', t: 1 } });
  assert.strictEqual(cache.update(exe, 'こんにちは', 'Здравствуйте'), true);
  const e = cache.get(exe)['こんにちは'];
  assert.strictEqual(e.from, 'ja', 'from сохранён');
  assert.strictEqual(e.to, 'ru', 'to сохранён');
  assert.strictEqual(e.dst, 'Здравствуйте');
  assert.ok(e.t > 1, 't обновлён');
  assert.strictEqual(e.v, 2);
  assert.strictEqual(e.fp, f1);
  assert.strictEqual(cache.check(exe, 'こんにちは', 'ja', 'ru').fresh, true);

  // запись с "чужими" языками: update пересчитывает fp по from/to записи
  cache.put(exe, 'テスト', 'en', 'ru', 'тест');
  assert.strictEqual(cache.check(exe, 'テスト', 'ja', 'ru').mismatch, true);
  assert.strictEqual(cache.update(exe, 'テスト', 'тест2'), true);
  const e2 = cache.get(exe)['テスト'];
  assert.strictEqual(e2.from, 'en', 'from записи сохранён');
  assert.strictEqual(e2.to, 'ru');
  assert.strictEqual(e2.fp, fp.textFingerprint('テスト', 'en', 'ru'));
  assert.strictEqual(cache.check(exe, 'テスト', 'en', 'ru').fresh, true);
  assert.strictEqual(cache.update(exe, 'нет такой', 'x'), false, 'нет записи — false');
  assert.strictEqual(cache.update(exe, '', 'x'), false, 'пустая строка — false');
}

// --- 7. merge: существующие получают dst/t/fp/v, новые — с fp/v ---
{
  const cache = newCache();
  rawWrite(cache, exe, {
    '始める': { from: 'ja', to: 'ru', dst: 'начинать', t: 1 },  // legacy, dst меняется
    'こんにちは': { from: 'ja', to: 'ru', dst: 'Привет', t: 1 } // legacy, dst тот же
  });
  const r = cache.merge(exe, [
    { src: '始める', dst: 'стартовать' },
    { src: 'こんにちは', dst: 'Привет' },
    { src: '新しい', dst: 'новый' }
  ], 'ja', 'ru');
  assert.strictEqual(r.applied, 3);
  assert.strictEqual(r.changed, 3, 'правка + миграция legacy + новый');
  assert.strictEqual(r.added, 1);
  const m = cache.get(exe);
  for (const [k, dst] of [['始める', 'стартовать'], ['こんにちは', 'Привет'], ['新しい', 'новый']]) {
    const e = m[k];
    assert.strictEqual(e.dst, dst);
    assert.strictEqual(e.v, 2, 'merge v=2: ' + k);
    assert.strictEqual(e.fp, fp.textFingerprint(k, 'ja', 'ru'), 'merge fp: ' + k);
    assert.strictEqual(e.from, 'ja');
    assert.strictEqual(e.to, 'ru');
    assert.strictEqual(cache.check(exe, k, 'ja', 'ru').fresh, true, 'merge fresh: ' + k);
  }
  const r2 = cache.merge(exe, [
    { src: '始める', dst: 'стартовать' },
    { src: 'こんにちは', dst: 'Привет' },
    { src: '新しい', dst: 'новый' }
  ], 'ja', 'ru');
  assert.strictEqual(r2.changed, 0, 'повторный merge идемпотентен');
  assert.strictEqual(r2.added, 0);
  assert.deepStrictEqual(cache.stats(exe), { total: 3, fresh: 3, legacy: 0, mismatch: 0 });
}

// --- 8. stats + invalidate dryRun / stale ---
{
  const cache = newCache();
  cache.put(exe, 'fresh', 'ja', 'ru', 'свежий');
  cache.put(exe, 'mismatch', 'ja', 'ru', 'чужой');
  const cur = rawRead(cache, exe);
  cur['mismatch'].fp = fp.textFingerprint('mismatch', 'en', 'ru'); // v2, fp от других языков
  cur['legacy'] = { from: 'ja', to: 'ru', dst: 'старый', t: 1 };
  rawWrite(cache, exe, cur);
  assert.deepStrictEqual(cache.stats(exe), { total: 3, fresh: 1, legacy: 1, mismatch: 1 });

  // dryRun: только подсчёт — файл не меняется, бэкапа нет
  const before = fs.readFileSync(cache.fileFor(exe), 'utf8');
  const dry = cache.invalidate(exe, { mode: 'stale', dryRun: true });
  assert.strictEqual(dry.ok, true);
  assert.strictEqual(dry.total, 3);
  assert.strictEqual(dry.fresh, 1);
  assert.strictEqual(dry.legacy, 1);
  assert.strictEqual(dry.mismatch, 1);
  assert.strictEqual(dry.matched, 2, 'stale = legacy + mismatch');
  assert.strictEqual(dry.removed, 0, 'dryRun ничего не удаляет');
  assert.strictEqual(dry.kept, 3);
  assert.strictEqual(dry.dryRun, true);
  assert.strictEqual(dry.backup, undefined, 'dryRun без бэкапа');
  assert.strictEqual(fs.readFileSync(cache.fileFor(exe), 'utf8'), before, 'dryRun файл не меняет');
  assert.strictEqual(backupsIn(cache).length, 0, 'dryRun не создаёт .otbak');

  // реальный stale: legacy+mismatch удалены, fresh остался, бэкап создан
  const res = cache.invalidate(exe, { mode: 'stale' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.dryRun, false);
  assert.strictEqual(res.total, 3);
  assert.strictEqual(res.fresh, 1);
  assert.strictEqual(res.legacy, 1);
  assert.strictEqual(res.mismatch, 1);
  assert.strictEqual(res.matched, 2);
  assert.strictEqual(res.removed, 2);
  assert.strictEqual(res.kept, 1);
  assert.ok(res.backup && fs.existsSync(res.backup), 'бэкап создан');
  assert.ok(
    path.basename(res.backup).startsWith(path.basename(cache.fileFor(exe)) + '.otbak-'),
    'имя бэкапа <file>.otbak-<timestamp>'
  );
  assert.strictEqual(fs.readFileSync(res.backup, 'utf8'), before, 'бэкап = исходный файл');
  assert.deepStrictEqual(Object.keys(cache.get(exe)), ['fresh'], 'осталась только fresh-запись');
  assert.deepStrictEqual(cache.stats(exe), { total: 1, fresh: 1, legacy: 0, mismatch: 0 });
  assert.strictEqual(cache.check(exe, 'fresh', 'ja', 'ru').fresh, true);
  assert.strictEqual(cache.check(exe, 'legacy', 'ja', 'ru').exists, false);
  assert.strictEqual(cache.check(exe, 'mismatch', 'en', 'ru').exists, false);
}

// --- 9. режимы legacy / mismatch точечно + 0 matched не трогает файл ---
{
  const cache = newCache();
  cache.put(exe, 'fresh', 'ja', 'ru', 'свежий');
  cache.put(exe, 'mismatch', 'ja', 'ru', 'чужой');
  const cur = rawRead(cache, exe);
  cur['mismatch'].fp = fp.textFingerprint('mismatch', 'en', 'ru'); // v2, fp от других языков
  cur['legacy'] = { from: 'ja', to: 'ru', dst: 'старый', t: 1 };
  rawWrite(cache, exe, cur);

  const rLeg = cache.invalidate(exe, { mode: 'legacy' });
  assert.strictEqual(rLeg.matched, 1);
  assert.strictEqual(rLeg.removed, 1);
  assert.strictEqual(rLeg.legacy, 1);
  assert.strictEqual(rLeg.mismatch, 1);
  assert.strictEqual(rLeg.fresh, 1);
  assert.ok(rLeg.backup && fs.existsSync(rLeg.backup));
  assert.ok(!('legacy' in cache.get(exe)), 'legacy удалён');
  assert.ok('mismatch' in cache.get(exe), 'mismatch остался');
  assert.ok('fresh' in cache.get(exe), 'fresh остался');

  const rMis = cache.invalidate(exe, { mode: 'mismatch' });
  assert.strictEqual(rMis.matched, 1);
  assert.strictEqual(rMis.removed, 1);
  assert.strictEqual(rMis.legacy, 0);
  assert.strictEqual(rMis.mismatch, 1);
  assert.strictEqual(rMis.fresh, 1);
  assert.ok(rMis.backup && fs.existsSync(rMis.backup));
  assert.deepStrictEqual(cache.stats(exe), { total: 1, fresh: 1, legacy: 0, mismatch: 0 });

  // 0 matched: файл и бэкапы не меняются
  const fileBefore = fs.readFileSync(cache.fileFor(exe), 'utf8');
  const baks = backupsIn(cache).length;
  const r0 = cache.invalidate(exe, { mode: 'stale' });
  assert.strictEqual(r0.ok, true);
  assert.strictEqual(r0.matched, 0);
  assert.strictEqual(r0.removed, 0);
  assert.strictEqual(r0.kept, 1);
  assert.strictEqual(r0.backup, undefined, 'при 0 matched бэкап не создаётся');
  assert.strictEqual(fs.readFileSync(cache.fileFor(exe), 'utf8'), fileBefore, 'файл не тронут');
  assert.strictEqual(backupsIn(cache).length, baks, 'число бэкапов не изменилось');
}

// --- 10. invalidate all: файл удалён, бэкап создан; повторный — 0 matched ---
{
  const cache = newCache();
  cache.put(exe, 'a', 'ja', 'ru', 'а');
  cache.put(exe, 'b', 'ja', 'ru', 'б');
  const before = fs.readFileSync(cache.fileFor(exe), 'utf8');
  const res = cache.invalidate(exe, { mode: 'all' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.total, 2);
  assert.strictEqual(res.matched, 2);
  assert.strictEqual(res.removed, 2);
  assert.strictEqual(res.kept, 0);
  assert.strictEqual(fs.existsSync(cache.fileFor(exe)), false, 'файл кэша удалён');
  assert.ok(res.backup && fs.existsSync(res.backup), 'бэкап существует');
  assert.strictEqual(fs.readFileSync(res.backup, 'utf8'), before, 'бэкап содержит старый кэш');
  assert.deepStrictEqual(cache.get(exe), {});
  assert.deepStrictEqual(cache.stats(exe), { total: 0, fresh: 0, legacy: 0, mismatch: 0 });

  const baks = backupsIn(cache).length;
  const r2 = cache.invalidate(exe, { mode: 'all' });
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.total, 0);
  assert.strictEqual(r2.matched, 0);
  assert.strictEqual(r2.removed, 0);
  assert.strictEqual(r2.kept, 0);
  assert.strictEqual(r2.backup, undefined);
  assert.strictEqual(backupsIn(cache).length, baks, 'повторный invalidate без нового бэкапа');
  // без opts (mode по умолчанию stale) на отсутствующем файле — не ошибка
  const r3 = cache.invalidate(exe);
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(r3.matched, 0);
  assert.strictEqual(r3.dryRun, false);
}

// --- 11. коллизия имени бэкапа: суффикс ---
{
  const cache = newCache();
  cache.put(exe, 'a', 'ja', 'ru', 'а');
  const before = fs.readFileSync(cache.fileFor(exe), 'utf8');
  const realNow = Date.now;
  const fixed = 1700000000123;
  Date.now = () => fixed;
  try {
    const taken = cache.fileFor(exe) + '.otbak-' + fixed;
    fs.writeFileSync(taken, 'занято', 'utf8');
    const res = cache.invalidate(exe, { mode: 'all' });
    assert.ok(res.backup, 'бэкап создан');
    assert.notStrictEqual(res.backup, taken, 'существующий бэкап не перезаписан');
    assert.strictEqual(res.backup, taken + '-1', 'при коллизии — суффикс');
    assert.strictEqual(fs.readFileSync(taken, 'utf8'), 'занято', 'старый файл цел');
    assert.strictEqual(fs.readFileSync(res.backup, 'utf8'), before, 'новый бэкап = исходный кэш');
  } finally {
    Date.now = realNow;
  }
}

// --- 12. битый JSON: get {}, check отсутствует, invalidate не ломает ---
{
  const cache = newCache();
  fs.mkdirSync(cache.dir, { recursive: true });
  fs.writeFileSync(cache.fileFor(exe), '{{{ битый', 'utf8');
  assert.deepStrictEqual(cache.get(exe), {});
  const c = cache.check(exe, 'x', 'ja', 'ru');
  assert.strictEqual(c.exists, false);
  assert.strictEqual(c.fresh, false);
  assert.deepStrictEqual(cache.stats(exe), { total: 0, fresh: 0, legacy: 0, mismatch: 0 });
  const r = cache.invalidate(exe, { mode: 'all' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.total, 0);
  assert.strictEqual(r.matched, 0);
  assert.strictEqual(r.removed, 0);
  assert.strictEqual(fs.readFileSync(cache.fileFor(exe), 'utf8'), '{{{ битый', 'битый файл не тронут при 0 matched');
  assert.strictEqual(backupsIn(cache).length, 0);
  // запись поверх битого файла восстанавливает валидный кэш
  cache.put(exe, 'x', 'ja', 'ru', 'икс');
  assert.strictEqual(cache.check(exe, 'x', 'ja', 'ru').fresh, true);
  // JSON-не-объект (массив/null) — пустой кэш
  fs.writeFileSync(cache.fileFor(exe), '[]', 'utf8');
  assert.deepStrictEqual(cache.get(exe), {});
  fs.writeFileSync(cache.fileFor(exe), 'null', 'utf8');
  assert.deepStrictEqual(cache.get(exe), {});
}

// --- 13. ключ '__proto__': собственное поле, прототип не ломается ---
{
  const cache = newCache();
  fs.mkdirSync(cache.dir, { recursive: true });
  fs.writeFileSync(
    cache.fileFor(exe),
    '{"__proto__":{"from":"ja","to":"ru","dst":"прото","t":1},"ok":{"from":"ja","to":"ru","dst":"ок","t":1}}',
    'utf8'
  );
  const m0 = cache.get(exe);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(m0, '__proto__'), true, 'get: __proto__ — own-свойство');
  assert.strictEqual(m0['__proto__'].dst, 'прото');
  assert.strictEqual(Object.getPrototypeOf(m0), Object.prototype, 'прототип map не изменён');
  const c0 = cache.check(exe, '__proto__', 'ja', 'ru');
  assert.strictEqual(c0.exists, true);
  assert.strictEqual(c0.legacy, true);
  assert.strictEqual(c0.entry.dst, 'прото');
  assert.strictEqual(cache.stats(exe).total, 2);

  cache.put(exe, '__proto__', 'ja', 'ru', 'прото2');
  const m1 = cache.get(exe);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(m1, '__proto__'), true, 'put: __proto__ — own-свойство');
  assert.strictEqual(m1['__proto__'].dst, 'прото2');
  assert.strictEqual(m1['__proto__'].v, 2);
  assert.strictEqual(m1['__proto__'].fp, fp.textFingerprint('__proto__', 'ja', 'ru'));
  assert.strictEqual(Object.getPrototypeOf(m1), Object.prototype, 'прототип map не изменён после put');
  assert.strictEqual({}.dst, undefined, 'Object.prototype не загрязнён');
  assert.strictEqual(cache.check(exe, '__proto__', 'ja', 'ru').fresh, true);
  assert.strictEqual(cache.check(exe, 'toString', 'ja', 'ru').exists, false, 'унаследованный ключ не запись');

  cache.merge(exe, [{ src: '__proto__', dst: 'прото3' }], 'ja', 'ru');
  const m2 = cache.get(exe);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(m2, '__proto__'), true, 'merge: __proto__ — own-свойство');
  assert.strictEqual(m2['__proto__'].dst, 'прото3');
  assert.strictEqual(Object.getPrototypeOf(m2), Object.prototype);

  assert.strictEqual(cache.update(exe, '__proto__', 'прото4'), true);
  assert.strictEqual(cache.get(exe)['__proto__'].dst, 'прото4');

  // invalidate удаляет legacy 'ok', перезаписывает файл, __proto__ остаётся own-полем
  const r = cache.invalidate(exe, { mode: 'legacy' });
  assert.strictEqual(r.matched, 1, 'удалён только legacy ok');
  const m3 = cache.get(exe);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(m3, '__proto__'), true, 'invalidate: __proto__ — own-свойство');
  assert.strictEqual(m3['__proto__'].dst, 'прото4');
  assert.strictEqual(Object.getPrototypeOf(m3), Object.prototype);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(m3, 'ok'), false, 'legacy ok удалён');
  assert.strictEqual({}.dst, undefined);

  const rall = cache.invalidate(exe, { mode: 'all' });
  assert.strictEqual(rall.total, 1);
  assert.strictEqual(rall.matched, 1);
  assert.strictEqual(fs.existsSync(cache.fileFor(exe)), false, 'файл с __proto__ удалён');
}

try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* noop */ }
console.log('fingerprint-092.test.js: ok');
