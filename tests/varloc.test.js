'use strict';
// ============================================================
// Тесты локализации названий переменных (server/varloc.js + API):
//   1) офлайн-словарь: PlayerGold -> «Золото игрока» и примеры из ТЗ;
//   2) разбор составных имён, отказ от ID/чисел/технических строк;
//   3) хранилище: кэш по игре/языку/движку, приоритет ручной правки,
//      auto не перезаписывает user/dict, сброс, экспорт/импорт;
//   4) API: /api/varloc, /api/varloc/batch, /set, /reset, /export,
//      /import, /translate (мок google) и поведение при недоступном
//      движке (оригинальные имена сохраняются, запись не создаётся);
//   5) оригинальные имена и ID не меняются — локализация только подпись.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const varloc = require('../server/varloc');
const { createApp } = require('../server/index');
const { VarLocStore, dictLabel, humanizeName, splitName, isTranslatableName } = varloc;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-varloc-'));

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = require('http').request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, json: JSON.parse(acc) }); }
        catch (e) { resolve({ code: res.statusCode, text: acc }); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  // 1. Офлайн-словарь: примеры из ТЗ + языки.
  assert.strictEqual(dictLabel('PlayerGold', 'ru').label, 'Золото игрока');
  assert.strictEqual(dictLabel('CurrentHP', 'ru').label, 'Текущее здоровье');
  assert.strictEqual(dictLabel('QuestCompleted', 'ru').label, 'Задание выполнено');
  assert.strictEqual(dictLabel('EnemyCount', 'ru').label, 'Количество противников');
  assert.strictEqual(dictLabel('GameTime', 'ru').label, 'Игровое время');
  assert.strictEqual(dictLabel('PlayerGold', 'ru').doubtful, false, 'словарное имя не сомнительное');
  assert.strictEqual(dictLabel('PlayerGold', 'en').label, 'Player Gold');
  assert.ok(dictLabel('PlayerGold', 'ja').label.length > 0, 'ja-метка есть');
  assert.ok(dictLabel('PlayerGold', 'zh').label.length > 0, 'zh-метка есть');
  assert.strictEqual(dictLabel('PlayerGold', 'ja').label, 'プレイヤーのゴールド');
  assert.strictEqual(dictLabel('PlayerGold', 'zh').label, '玩家金币');
  // 0.87/T-03: встроенный словарь хинди (PHRASES.hi + TOKENS.hi).
  assert.strictEqual(dictLabel('PlayerGold', 'hi').label, 'खिलाड़ी का सोना');
  assert.strictEqual(dictLabel('CurrentHP', 'hi').label, 'वर्तमान स्वास्थ्य');
  assert.strictEqual(dictLabel('Gold', 'hi').label, 'सोना');
  assert.strictEqual(dictLabel('PlayerGold', 'hi').doubtful, false, 'фраза из PHRASES — не сомнительная');
  assert.strictEqual(dictLabel('BossWave', 'hi').label, 'बॉस लहर', 'составное имя собирается из TOKENS.hi');
  assert.strictEqual(dictLabel('BossWave', 'hi').doubtful, true, 'составное hi-имя помечается сомнительным');
  assert.strictEqual(dictLabel('XyzzyFrobnicate', 'hi'), null, 'неизвестное имя для hi — null (не выдумка)');
  assert.ok(Object.values(varloc.PHRASES).every(p => typeof p.hi === 'string' && p.hi.length > 0), 'у всех фраз есть hi');
  assert.ok(Object.values(varloc.TOKENS).every(t => typeof t.hi === 'string' && t.hi.length > 0), 'у всех токенов есть hi');
  // Русское имя не «переводится» повторно.
  assert.strictEqual(dictLabel('Золото', 'ru'), null, 'кириллица для ru — оригинал');
  // Неизвестное имя — null (никаких выдумок).
  assert.strictEqual(dictLabel('XyzzyFrobnicate', 'ru'), null);

  // 2. Разбор и фильтры.
  assert.deepStrictEqual(splitName('PlayerGold'), ['player', 'gold']);
  assert.deepStrictEqual(splitName('CurrentHP'), ['current', 'hp']);
  assert.deepStrictEqual(splitName('quest_completed'), ['quest', 'completed']);
  assert.deepStrictEqual(splitName('Enemy2Count'), ['enemy', 'count']);
  assert.strictEqual(humanizeName('CurrentHP'), 'Current HP');
  assert.strictEqual(isTranslatableName('12345'), false);
  assert.strictEqual(isTranslatableName('true'), false);
  assert.strictEqual(isTranslatableName('player.gold'), false);
  assert.strictEqual(isTranslatableName('C:/games/x.png'), false);
  assert.strictEqual(isTranslatableName('PlayerGold'), true);
  assert.strictEqual(isTranslatableName('変数1'), true);

  // 3. Хранилище.
  const store = new VarLocStore(path.join(tmp, 'varloc'));
  const exe = 'D:\\Games\\MyGame\\Game.exe';
  let r = store.localize(exe, 'ru', 'mv', [{ name: 'PlayerGold', kind: 'variable' }, { name: 'FooUnknown', kind: 'variable' }, { name: '123', kind: 'variable' }]);
  assert.strictEqual(r.entries['PlayerGold'].label, 'Золото игрока');
  assert.strictEqual(r.entries['PlayerGold'].src, 'dict');
  assert.strictEqual(r.unknown.length, 1, 'неизвестное имя ушло в unknown');
  assert.strictEqual(r.unknown[0].name, 'FooUnknown');
  assert.ok(!r.entries['123'], 'числовой ID не локализуется');
  assert.ok(fs.existsSync(store.fileFor(exe)), 'файл локализации создан');
  // Повторный запрос — из кэша (без изменений).
  const r2 = store.localize(exe, 'ru', 'mv', [{ name: 'PlayerGold', kind: 'variable' }]);
  assert.strictEqual(r2.changed, false, 'повторный запрос не переписывает файл');
  assert.strictEqual(r2.entries['PlayerGold'].label, 'Золото игрока');
  // Другой язык — отдельная запись; ключ учитывает язык.
  const re = store.localize(exe, 'en', 'mv', [{ name: 'PlayerGold', kind: 'variable' }]);
  assert.strictEqual(re.entries['PlayerGold'].label, 'Player Gold');
  assert.notStrictEqual(re.entries['PlayerGold'].k, r2.entries['PlayerGold'].k, 'ключ кэша учитывает язык');
  // Ручная правка — высший приоритет; словарь её не перезаписывает.
  store.setUser(exe, 'ru', 'PlayerGold', 'Моё золото', 'подсказка');
  const r3 = store.localize(exe, 'ru', 'mv', [{ name: 'PlayerGold', kind: 'variable' }]);
  assert.strictEqual(r3.entries['PlayerGold'].label, 'Моё золото');
  assert.strictEqual(r3.entries['PlayerGold'].src, 'user');
  assert.strictEqual(r3.entries['PlayerGold'].desc, 'подсказка');
  // auto не перезаписывает ручную правку.
  const auto = store.putAuto(exe, 'ru', 'mv', 'PlayerGold', 'Авто-метка');
  assert.strictEqual(auto.label, 'Моё золото', 'putAuto не трогает правку пользователя');
  // auto для неизвестного имени — doubtful=true (UI покажет оригинал рядом).
  const a2 = store.putAuto(exe, 'ru', 'mv', 'FooUnknown', 'Нечто');
  assert.strictEqual(a2.src, 'auto');
  assert.strictEqual(a2.doubtful, true);
  // Смена движка делает старый auto устаревшим (ключ контекста).
  const r4 = store.localize(exe, 'ru', 'rgss', [{ name: 'FooUnknown', kind: 'variable' }]);
  assert.strictEqual(r4.unknown.length, 1, 'auto от другого движка перепроверяется');
  // Сброс на оригинал.
  store.reset(exe, 'ru', 'PlayerGold');
  const map = store.getMap(exe, 'ru');
  assert.ok(!map['PlayerGold'] || map['PlayerGold'].label !== 'Моё золото', 'сброс удалил ручную правку');
  // Экспорт/импорт.
  store.setUser(exe, 'ru', 'FooUnknown', 'Нечто важное');
  const ex = store.exportDoc(exe, 'ru');
  assert.strictEqual(ex.entries['FooUnknown'].label, 'Нечто важное');
  const store2 = new VarLocStore(path.join(tmp, 'varloc2'));
  const imp = store2.importDoc(exe, 'ru', ex);
  assert.strictEqual(imp.ok, true);
  assert.strictEqual(store2.getMap(exe, 'ru')['FooUnknown'].label, 'Нечто важное');
  const badImp = store2.importDoc(exe, 'ru', { nope: 1 });
  assert.strictEqual(badImp.ok, false, 'импорт без entries отклонён');
  // Оригинальные имена-ключи не меняются.
  assert.ok(Object.prototype.hasOwnProperty.call(store.getMap(exe, 'ru'), 'FooUnknown'));

  // 4. API (createApp с временным каталогом varlocDir, мок движка).
  let translateCalls = 0;
  let failFetch = false;
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    varlocDir: path.join(tmp, 'varloc-api'),
    publicDir: path.join(__dirname, '..', 'public'),
    fetchImpl: async (url) => {
      translateCalls++;
      if (failFetch) throw new Error('offline');
      // Формат ответа google gtx: [[[перевод, оригинал]]].
      return { ok: true, status: 200, json: async () => [[['Золото игрока', 'PlayerGold']]] };
    }
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  try {
    const exeA = 'D:\\Games\\ApiGame\\Game.exe';
    // GET пустой
    let g = await req(port, 'GET', '/api/varloc?gameExe=' + encodeURIComponent(exeA) + '&lang=ru');
    assert.strictEqual(g.json.ok, true);
    assert.deepStrictEqual(g.json.entries, {});
    // batch без сети (auto:false) — словарь.
    let b = await req(port, 'POST', '/api/varloc/batch', { gameExe: exeA, lang: 'ru', engine: 'google', auto: false, names: [{ name: 'CurrentHP' }, { name: 'MysteryNumber' }, { name: 'GameTime' }] });
    assert.strictEqual(b.json.ok, true);
    assert.strictEqual(b.json.entries['CurrentHP'].label, 'Текущее здоровье');
    assert.strictEqual(b.json.entries['GameTime'].label, 'Игровое время');
    assert.strictEqual(b.json.unknown, 1);
    assert.strictEqual(translateCalls, 0, 'auto:false не ходит в сеть');
    // Ручная правка.
    let st = await req(port, 'POST', '/api/varloc/set', { gameExe: exeA, lang: 'ru', orig: 'CurrentHP', label: 'Жизни', desc: 'текущие' });
    assert.strictEqual(st.json.entries['CurrentHP'].label, 'Жизни');
    assert.strictEqual(st.json.entries['CurrentHP'].src, 'user');
    // batch теперь не перетирает ручную правку.
    b = await req(port, 'POST', '/api/varloc/batch', { gameExe: exeA, lang: 'ru', auto: false, names: [{ name: 'CurrentHP' }] });
    assert.strictEqual(b.json.entries['CurrentHP'].label, 'Жизни');
    // Смена языка — другие подписи, ручная правка ru не мешает en.
    b = await req(port, 'POST', '/api/varloc/batch', { gameExe: exeA, lang: 'en', auto: false, names: [{ name: 'CurrentHP' }] });
    assert.strictEqual(b.json.entries['CurrentHP'].label, 'Current HP');
    // Явный перевод через мок-движок (google-формат).
    let tr = await req(port, 'POST', '/api/varloc/translate', { gameExe: exeA, lang: 'ru', engine: 'google', names: ['PlayerGold'] });
    assert.strictEqual(tr.json.ok, true);
    assert.ok(tr.json.done.length === 1, 'перевод через движок выполнен');
    assert.strictEqual(tr.json.entries['PlayerGold'].src, 'auto');
    assert.strictEqual(tr.json.entries['PlayerGold'].doubtful, true, 'машинный перевод помечен сомнительным');
    assert.ok(translateCalls > 0);
    // Недоступный движок: ошибка в ошибках, оригинал сохраняется, запись не создаётся.
    failFetch = true;
    tr = await req(port, 'POST', '/api/varloc/translate', { gameExe: exeA, lang: 'ru', engine: 'google', names: ['NeverSeenName'] });
    assert.strictEqual(tr.json.ok, true);
    assert.ok(tr.json.errors.length === 1, 'ошибка движка отражена');
    assert.ok(!tr.json.entries['NeverSeenName'], 'при ошибке движка запись не создаётся');
    failFetch = false;
    // Сброс.
    let rs = await req(port, 'POST', '/api/varloc/reset', { gameExe: exeA, lang: 'ru', orig: 'CurrentHP' });
    assert.ok(rs.json.ok);
    assert.ok(!rs.json.entries['CurrentHP'] || rs.json.entries['CurrentHP'].src !== 'user', 'правка сброшена');
    // Экспорт и импорт.
    const exp = await req(port, 'GET', '/api/varloc/export?gameExe=' + encodeURIComponent(exeA) + '&lang=ru');
    assert.strictEqual(exp.json.version, 1);
    assert.ok(exp.json.entries && exp.json.entries['PlayerGold']);
    let im = await req(port, 'POST', '/api/varloc/import', { gameExe: exeA, lang: 'ru', data: { entries: { PlayerGold: { label: 'Импорт-золото' }, MysteryNumber: { label: 'Тайное число' } } } });
    assert.strictEqual(im.json.ok, true);
    assert.strictEqual(im.json.imported, 2);
    assert.strictEqual(im.json.entries['PlayerGold'].label, 'Импорт-золото');
    // Кривой импорт — 400.
    im = await req(port, 'POST', '/api/varloc/import', { gameExe: exeA, lang: 'ru', data: { entries: { foo: 123 } } });
    assert.strictEqual(im.code, 400);
    // Неизвестный язык — нормализуется в ru.
    const gl = await req(port, 'GET', '/api/varloc?gameExe=' + encodeURIComponent(exeA) + '&lang=xx');
    assert.strictEqual(gl.json.lang, 'ru');
  } finally {
    await new Promise(res => app.server.close(res));
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
  console.log('varloc.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
