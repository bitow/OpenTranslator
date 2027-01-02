'use strict';
// ============================================================
// 0.86 — локализация, пресеты, файловый менеджер, оверлей,
// безопасность /api/hook/hello, UI маппера.
//   1) varloc: kind/srcLang в записях, приоритет источников, хинди без
//      «английского перевода», лимит импорта;
//   2) presets: импорт выключен, копия/вкл-выкл/привязка, apply dryRun;
//   3) fm: бэкапы .otbak, корзина с исходным путём, копирование,
//      список /api/fm/backups;
//   4) overlay: геометрия окна (data/overlay.json, geo) + API;
//   5) /api/hook/hello: маркер пишется только рядом с существующим .exe;
//   6) UI маппера: кнопки «Убрать» у конфликтов и честный статус проверки.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const varloc = require('../server/varloc');
const { CheatPresetStore } = require('../server/cheatpresets');
const { Fm } = require('../server/fm');
const { OverlayStore, sanitizeGeo } = require('../server/overlay');
const { createApp } = require('../server/index');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-misc086-'));

function req(port, method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const h = Object.assign({}, headers || {});
    if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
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
  // ================= 1. varloc =================
  assert.strictEqual(varloc.dictLabel('CurrentHP', 'ru').label, 'Текущее здоровье', 'словарь ru работает');
  assert.strictEqual(varloc.dictLabel('PlayerGold', 'ja').label, 'プレイヤーのゴールド', 'словарь ja работает');
  // 0.87/T-03: словарь hi добавлен (PHRASES.hi + TOKENS.hi).
  assert.strictEqual(varloc.dictLabel('PlayerGold', 'hi').label, 'खिलाड़ी का सोना', 'словарь hi работает');
  assert.strictEqual(varloc.dictLabel('CurrentHP', 'hi').label, 'वर्तमान स्वास्थ्य', 'hi: фраза из PHRASES');
  assert.strictEqual(varloc.dictLabel('BossWave', 'hi').doubtful, true, 'hi: составное имя сомнительное');
  assert.strictEqual(varloc.dictLabel('XyzzyFrobnicate', 'hi'), null, 'hi: неизвестное имя — null, не выдумка');
  assert.ok(varloc.MAX_IMPORT_ENTRIES === 5000, 'лимит импорта 5000 записей');

  const vl = new varloc.VarLocStore(path.join(tmp, 'varloc'));
  const vExe = 'D:\\Games\\LocGame\\Game.exe';
  const r1 = vl.localize(vExe, 'ru', 'google', [{ name: 'PlayerGold', kind: 'variable' }, { name: 'QuestCompleted', kind: 'switch' }]);
  assert.ok(r1.entries.PlayerGold && r1.entries.PlayerGold.label === 'Золото игрока');
  assert.strictEqual(r1.entries.PlayerGold.kind, 'variable', 'запись хранит тип сущности');
  assert.strictEqual(r1.entries.PlayerGold.srcLang, 'en', 'запись хранит язык оригинала');
  assert.strictEqual(r1.entries.PlayerGold.src, 'dict', 'источник — словарь');
  assert.strictEqual(r1.entries.QuestCompleted.kind, 'switch');

  // Ручная правка не перезаписывается словарём и машинным переводом.
  vl.setUser(vExe, 'ru', 'PlayerGold', 'Мои деньги', 'подпись');
  vl.localize(vExe, 'ru', 'google', [{ name: 'PlayerGold', kind: 'variable' }]);
  assert.strictEqual(vl.getMap(vExe, 'ru').PlayerGold.src, 'user', 'ручная правка сохраняется');
  assert.strictEqual(vl.getMap(vExe, 'ru').PlayerGold.label, 'Мои деньги');
  vl.putAuto(vExe, 'ru', 'google', 'PlayerGold', 'Автоперевод');
  assert.strictEqual(vl.getMap(vExe, 'ru').PlayerGold.label, 'Мои деньги', 'putAuto не перезаписывает user');
  // Автоперевод для неизвестного словарю имени.
  const auto = vl.putAuto(vExe, 'ru', 'google', 'Zyx Qwerty', 'Зикс');
  assert.strictEqual(auto.src, 'auto');
  assert.strictEqual(auto.doubtful, true, 'машинный перевод помечается doubtful');
  assert.strictEqual(auto.srcLang, 'en');
  // Сброс ручной правки возвращает словарь.
  vl.reset(vExe, 'ru', 'PlayerGold');
  vl.localize(vExe, 'ru', 'google', [{ name: 'PlayerGold', kind: 'variable' }]);
  assert.strictEqual(vl.getMap(vExe, 'ru').PlayerGold.src, 'dict', 'после сброса — снова словарь');

  // Импорт: приоритет и тип; лимит.
  const im = vl.importDoc(vExe, 'ru', { entries: { 'Imported Name': { label: 'Импорт', kind: 'item' }, 'PlayerGold': { label: 'x', src: 'auto' } } });
  assert.strictEqual(im.ok, true);
  assert.strictEqual(im.skipped, 1, 'импорт auto не перезаписывает словарь игры');
  assert.strictEqual(vl.getMap(vExe, 'ru')['Imported Name'].label, 'Импорт');
  assert.strictEqual(vl.getMap(vExe, 'ru')['Imported Name'].kind, 'item', 'импорт сохраняет kind');
  assert.strictEqual(vl.getMap(vExe, 'ru').PlayerGold.src, 'dict', 'auto-импорт не перекрывает словарь');
  // Иерархия: ручная правка пользователя не перезаписывается импортом даже с src:'user'.
  vl.setUser(vExe, 'ru', 'MyManual', 'Ручная', '');
  const imManual = vl.importDoc(vExe, 'ru', { entries: { MyManual: { label: 'Из файла', src: 'user' } } });
  assert.strictEqual(imManual.skipped, 1, 'ручная правка защищена от импорта');
  assert.strictEqual(vl.getMap(vExe, 'ru').MyManual.label, 'Ручная', 'ручная правка не изменена импортом');
  // Импортированный 'auto' не бьёт импортированного пользователя.
  const im2 = vl.importDoc(vExe, 'ru', { entries: { ImpUser: { label: 'Импорт-правка', src: 'user' } } });
  assert.strictEqual(im2.ok, true);
  const im3 = vl.importDoc(vExe, 'ru', { entries: { ImpUser: { label: 'Авто', src: 'auto' } } });
  assert.strictEqual(im3.skipped, 1, 'auto-импорт не бьёт импортированную правку');
  assert.strictEqual(vl.getMap(vExe, 'ru').ImpUser.label, 'Импорт-правка');
  const big = {};
  for (let i = 0; i < 5005; i++) big['Name' + i] = 'Метка ' + i;
  const imBig = vl.importDoc(vExe, 'ru', { entries: big });
  assert.strictEqual(imBig.ok, true);
  assert.strictEqual(imBig.imported, 5000, 'импорт ограничен MAX_IMPORT_ENTRIES');
  assert.strictEqual(imBig.limited, true, 'флаг limited при обрезке импорта');

  // ================= 2. Пресеты =================
  const ps = new CheatPresetStore(path.join(tmp, 'presets.json'));
  const p1 = ps.upsert({ name: 'Золото', engine: 'mv', commands: ['return 1'], category: 'money', desc: 'описание' });
  assert.strictEqual(p1.enabled, 1, 'свой пресет включён');
  assert.strictEqual(p1.source, 'user');
  const imp = ps.importDoc({ presets: [{ name: 'Чужой', engine: 'mv', commands: ['eval("x")'], enabled: 1, fav: 1, source: 'user' }] });
  assert.strictEqual(imp.ok, true);
  assert.strictEqual(imp.disabled, true, 'импорт помечает пресеты выключенными');
  const imported = ps.list().find(x => x.name === 'Чужой');
  assert.strictEqual(imported.enabled, 0, 'импортированный пресет выключен');
  assert.strictEqual(imported.source, 'import', 'источник import');
  const cp = ps.copy(p1.id);
  assert.notStrictEqual(cp.id, p1.id, 'копия получает новый id');
  assert.ok(/\(копия\)/.test(cp.name), 'имя копии');
  assert.strictEqual(cp.enabled, 1);
  assert.deepStrictEqual(cp.commands, p1.commands, 'команды скопированы');
  ps.setEnabled(imported.id, true);
  assert.strictEqual(ps.get(imported.id).enabled, 1, 'включение пресета');
  ps.setEnabled(imported.id, false);
  assert.strictEqual(ps.get(imported.id).enabled, 0);
  ps.bindGame(p1.id, 'D:\\Games\\A\\Game.exe');
  assert.strictEqual(ps.get(p1.id).gameExe, 'D:\\Games\\A\\Game.exe', 'привязка к игре');
  ps.bindGame(p1.id, '');
  assert.strictEqual(ps.get(p1.id).gameExe, '', 'отвязка');

  // ================= 3. Файловый менеджер =================
  const gameDir = path.join(tmp, 'Game');
  fs.mkdirSync(path.join(gameDir, 'sub'), { recursive: true });
  const gameExe = path.join(gameDir, 'Game.exe');
  fs.writeFileSync(gameExe, 'exe');
  fs.writeFileSync(path.join(gameDir, 'sub', 'data.txt'), 'ORIGINAL');
  fs.writeFileSync(path.join(gameDir, 'note.txt'), 'NOTE');
  
  // Library.find не обязателен: rootFor идёт по списку; подставим минимальный объект.
  // 0.90: журнал операций ФМ пишем во временный каталог (не в repo/data).
  const fm = new Fm({ list: () => [{ exe: gameExe }] }, { allowCustomRoot: false, journalDir: path.join(tmp, 'fm-journal') });
  const freqs = { gameExe: gameExe };
  // Запись с бэкапом .otbak
  fm.write(freqs, 'sub/data.txt', 'CHANGED');
  assert.strictEqual(fs.readFileSync(path.join(gameDir, 'sub', 'data.txt'), 'utf8'), 'CHANGED');
  let bk = fm.backups(freqs, 'sub');
  assert.strictEqual(bk.backups.length, 1, 'бэкап .otbak виден в списке');
  assert.strictEqual(bk.backups[0].file, 'sub/data.txt');
  const rr = fm.restoreBackup(freqs, 'sub/data.txt');
  assert.strictEqual(rr.ok, true);
  // 0.90: keepBackup по умолчанию true — бэкап не удаляется (страховка при сбое).
  assert.strictEqual(rr.backupKept, true, '0.90: бэкап сохранён');
  assert.strictEqual(fs.readFileSync(path.join(gameDir, 'sub', 'data.txt'), 'utf8'), 'ORIGINAL', 'восстановлено из .otbak');
  assert.ok(fs.existsSync(path.join(gameDir, 'sub', 'data.txt.otbak')), '0.90: .otbak сохранён (keepBackup=true)');
  bk = fm.backups(freqs, 'sub');
  assert.strictEqual(bk.backups.length, 1, '0.90: бэкап остаётся в списке');

  // Копирование
  const cpr = fm.copy(freqs, 'note.txt', 'sub/note-copy.txt');
  assert.strictEqual(cpr.ok, true);
  assert.strictEqual(fs.readFileSync(path.join(gameDir, 'sub', 'note-copy.txt'), 'utf8'), 'NOTE');
  assert.throws(() => fm.copy(freqs, 'note.txt', 'sub/note-copy.txt'), /уже существует/, 'копия не перезаписывает файл');

  // Удаление в корзину из подпапки → восстановление в подпапку
  const del = fm.remove(freqs, 'sub/note-copy.txt');
  assert.strictEqual(del.ok, true);
  assert.ok(/^\.trash\//.test(del.trashedTo), 'файл в корзине');
  bk = fm.backups(freqs, '');
  assert.strictEqual(bk.trash.length, 1, 'корзина видна в списке');
  assert.strictEqual(bk.trash[0].original, 'sub/note-copy.txt', 'корзина помнит исходный путь');
  const rt = fm.restoreTrash(freqs, del.trashedTo);
  assert.strictEqual(rt.ok, true);
  assert.strictEqual(rt.restoredTo, 'sub/note-copy.txt', 'файл вернулся в свою папку');
  assert.strictEqual(fs.readFileSync(path.join(gameDir, 'sub', 'note-copy.txt'), 'utf8'), 'NOTE');
  assert.strictEqual(fm.backups(freqs, '').trash.length, 0, 'корзина опустела');

  // 0.90: метка корзины обязательна — без неё restoreTrash отказывает 'corrupt'
  // (раньше 0.86 угадывал исходное имя по имени записи в корзине).
  fs.mkdirSync(path.join(gameDir, '.trash'), { recursive: true });
  fs.writeFileSync(path.join(gameDir, '.trash', '1700000000000-old.txt'), 'OLD');
  assert.throws(() => fm.restoreTrash(freqs, '1700000000000-old.txt'),
    (e) => e && e.code === 'corrupt', '0.90: запись корзины без метки -> corrupt (путь не угадываем)');

  // ================= 4. Оверлей: геометрия =================
  assert.deepStrictEqual(sanitizeGeo({ x: 10, y: 20, w: 500, h: 120 }), { x: 10, y: 20, w: 500, h: 120 });
  // 0.86/T-04: отрицательные координаты — монитор левее/выше основного.
  assert.deepStrictEqual(sanitizeGeo({ x: -1920, y: -120, w: 500, h: 120 }), { x: -1920, y: -120, w: 500, h: 120 }, 'отрицательные координаты допустимы');
  assert.strictEqual(sanitizeGeo({ x: -20000, y: 0, w: 500, h: 120 }), null, 'слишком далеко за пределы (-10000) отклоняется');
  assert.strictEqual(sanitizeGeo({ x: 0, y: 0, w: 10, h: 10 }), null, 'слишком маленькое окно отклоняется');
  assert.strictEqual(sanitizeGeo({ x: 0, y: 0, w: 500 }), null, 'неполная геометрия отклоняется');
  assert.strictEqual(sanitizeGeo('мусор'), null);
  const ovFile = path.join(tmp, 'overlay.json');
  // Старый формат без geo читается как раньше.
  fs.writeFileSync(ovFile, JSON.stringify({ visible: false, last: { text: 'Привет', t: 111, gameExe: 'G.exe' } }));
  const ov0 = new OverlayStore(ovFile);
  assert.strictEqual(ov0.visible, false, 'старое поле visible читается');
  assert.strictEqual(ov0.get().text, 'Привет', 'старая последняя строка читается');
  assert.strictEqual(ov0.getGeo(), null, 'геометрии в старом файле нет');
  assert.deepStrictEqual(ov0.setGeo({ x: 100, y: 200, w: 600, h: 150 }), { x: 100, y: 200, w: 600, h: 150 });
  const ov1 = new OverlayStore(ovFile);
  assert.deepStrictEqual(ov1.getGeo(), { x: 100, y: 200, w: 600, h: 150 }, 'геометрия переживает перезапуск');
  assert.strictEqual(ov1.visible, false, 'visible сохранился вместе с geo');
  assert.strictEqual(ov1.get().text, 'Привет', 'последняя строка сохранилась вместе с geo');
  assert.strictEqual(ov0.setGeo({ x: 0, y: 0, w: 1, h: 1 }), null, 'невалидная геометрия не пишется');

  // ================= HTTP-часть =================
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    overlayFile: path.join(tmp, 'overlay-http.json'),
    mapperFile: path.join(tmp, 'mappings.json'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;
  try {
    // --- overlay geometry API
    let r = await req(port, 'POST', '/api/overlay/geometry', { x: 50, y: 60, w: 580, h: 180 });
    assert.strictEqual(r.code, 200, 'POST overlay/geometry: ' + JSON.stringify(r.json));
    assert.deepStrictEqual(r.json.geo, { x: 50, y: 60, w: 580, h: 180 });
    r = await req(port, 'GET', '/api/overlay/geometry');
    assert.deepStrictEqual(r.json.geo, { x: 50, y: 60, w: 580, h: 180 }, 'GET overlay/geometry');
    r = await req(port, 'POST', '/api/overlay/geometry', { x: -1, y: 0, w: 500, h: 100 });
    assert.strictEqual(r.code, 200, 'отрицательный x — монитор слева, принимается');
    assert.deepStrictEqual(r.json.geo, { x: -1, y: 0, w: 500, h: 100 });
    r = await req(port, 'POST', '/api/overlay/geometry', { x: 0, y: 0, w: 5000, h: 100 });
    assert.strictEqual(r.code, 400, 'невалидная геометрия (ширина 5000) -> 400');
    assert.ok(fs.existsSync(path.join(tmp, 'overlay-http.json')), 'геометрия записана в overlay.json');

    // --- /api/hook/hello: маркер только рядом с существующим .exe
    const evilDir = path.join(tmp, 'not-a-dir');
    r = await req(port, 'POST', '/api/hook/hello', { exe: path.join(evilDir, 'x.exe'), info: { engine: 'mv' } });
    assert.strictEqual(r.code, 200);
    assert.ok(!fs.existsSync(evilDir), 'каталог по несуществующему exe не создаётся');
    const txtFile = path.join(tmp, 'plain.txt');
    fs.writeFileSync(txtFile, 'x');
    r = await req(port, 'POST', '/api/hook/hello', { exe: txtFile, info: { engine: 'mv' } });
    assert.ok(!fs.existsSync(txtFile + '.json') && !fs.existsSync(path.join(tmp, 'ot_hook_ok.json')), 'не .exe — маркер не пишется');
    r = await req(port, 'POST', '/api/hook/hello', { exe: 'relative/Game.exe', info: {} });
    assert.strictEqual(r.code, 200);
    assert.ok(!fs.existsSync(path.join(ROOT, 'relative')), 'относительный путь не создаёт файлов');
    // 0.93 (SEC-01): Origin: null без токена больше не принимается; с валидным
    // токеном хука — принимается (так шлют хуки 0.90+).
    r = await req(port, 'POST', '/api/hook/hello', { exe: gameExe, info: { engine: 'mv', probe: 'Привет' } }, { Origin: 'null' });
    assert.strictEqual(r.code, 403, 'bridge Origin null без токена → 403');
    const sec0 = fs.readFileSync(path.join(tmp, 'hook-secret'), 'utf8').trim();
    const tok0 = crypto.createHash('sha256').update(sec0 + '\n' + gameExe.trim().toLowerCase().replace(/\//g, '\\'), 'utf8').digest('hex').slice(0, 32);
    r = await req(port, 'POST', '/api/hook/hello', { exe: gameExe, info: { engine: 'mv', probe: 'Привет' } }, { Origin: 'null', 'X-OT-Hook': tok0 });
    assert.strictEqual(r.code, 200, 'bridge Origin null с токеном → 200: ' + (r.raw || JSON.stringify(r.json)));
    const marker = path.join(gameDir, 'ot_hook_ok.json');
    assert.ok(fs.existsSync(marker), 'маркер рядом с существующим .exe создан');
    const ji = JSON.parse(fs.readFileSync(marker, 'utf8'));
    assert.strictEqual(ji.serverWritten, true, 'serverWritten');
    assert.strictEqual(ji.probe, 'Привет', 'info сохранён');
    assert.ok(typeof ji.t === 'number' && ji.t > 0, 'метка времени');
    // Чужой Origin на hook/hello — 403 (сайты из интернета не могут звать мост).
    r = await req(port, 'POST', '/api/hook/hello', { exe: gameExe }, { Origin: 'https://evil.example' });
    assert.strictEqual(r.code, 403, 'чужой Origin -> 403');

    // --- /api/fm/backups через HTTP (запись создаёт .otbak)
    app.library.add({ name: 'Game', exe: gameExe });
    r = await req(port, 'POST', '/api/fm/write', { confirm: true,  gameExe: gameExe, file: 'sub/data.txt', content: 'NEW' });
    assert.strictEqual(r.code, 200, 'fm/write: ' + JSON.stringify(r.json));
    r = await req(port, 'GET', '/api/fm/backups?gameExe=' + encodeURIComponent(gameExe) + '&dir=sub');
    assert.strictEqual(r.code, 200, 'GET fm/backups: ' + JSON.stringify(r.json));
    assert.ok(r.json.backups.length >= 1, 'список бэкапов через HTTP (0.90: первичный + ротации)');
    assert.ok(/fm\/backups/.test(fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')), 'UI запрашивает /api/fm/backups');
    // Восстановление из .otbak через HTTP возвращает исходный текст.
    r = await req(port, 'POST', '/api/fm/restore-backup', { confirm: true,  gameExe: gameExe, file: 'sub/data.txt' });
    assert.strictEqual(r.json.ok, true, 'fm/restore-backup: ' + JSON.stringify(r.json));
    assert.strictEqual(fs.readFileSync(path.join(gameDir, 'sub', 'data.txt'), 'utf8'), 'ORIGINAL');
  } finally {
    await new Promise(res => app.server.close(res));
  }

  // ================= 5. UI-статические проверки =================
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const i18nJs = fs.readFileSync(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
  for (const id of ['btnFmCopy', 'btnFmRestoreBackup', 'btnFmBackupsRefresh', 'fmBackups',
    'ccLocKind', 'ccHistCmp', 'ccDiffKind']) {
    assert.ok(appJs.includes('#' + id) || html.includes('id="' + id + '"') || appJs.includes('id="' + id + '"'),
      'UI: элемент #' + id + ' используется');
  }
  for (const id of ['btnFmCopy', 'btnFmRestoreBackup', 'fmBackups']) {
    assert.ok(html.includes('id="' + id + '"'), 'index.html: нет #' + id);
    assert.ok(appJs.includes("$('#" + id + "')"), 'app.js: нет обработчика #' + id);
  }
  assert.ok(/data-fm-restore-trash/.test(appJs), 'UI: кнопка восстановления из корзины');
  assert.ok(/data-fm-restore-backup/.test(appJs), 'UI: кнопка восстановления из .otbak');
  assert.ok(/preset-copy/.test(appJs) && /preset-toggle/.test(appJs) && /preset-bind/.test(appJs), 'UI пресетов: копия/вкл-выкл/привязка');
  assert.ok(/dryRun: true/.test(appJs), 'UI пресетов: предпросмотр перед применением');
  assert.ok(/restore\/status\?job=/.test(appJs), 'UI снимков: опрос прогресса восстановления');
  assert.ok(/hist-cmp/.test(appJs) && /diff-kind/.test(appJs), 'UI снимков: сравнение с другим снимком и фильтр различий');
  assert.ok(/loc-kind/.test(appJs), 'UI локализации: фильтр по типу');
  assert.ok(/mapperChecked/.test(appJs) && /data-mapclear/.test(appJs), 'UI маппера: проверка конфликтов и кнопки «Убрать»');
  // Кнопки «Убрать» у конфликтов лежат вне #mapperTable — обработчик должен
  // быть делегирован на document (иначе клик не срабатывает — найдено UI-прогоном).
  assert.ok(/document\.addEventListener\('click', ev => \{\s*\n\s*const clr = ev\.target\.closest && ev\.target\.closest\('button\[data-mapclear\]'\)/.test(appJs),
    'UI маппера: делегирование click для data-mapclear на document');
  assert.ok(/Проверка конфликтов не выполнена/.test(appJs), 'UI маппера: честный статус проверки');
  assert.ok(/overlay\/geometry/.test(appJs), 'UI: запросы геометрии оверлея');
  assert.ok(/overlay\/geometry/.test(fs.readFileSync(path.join(ROOT, 'public', 'overlay.html'), 'utf8')), 'overlay.html: сохранение геометрии');
  for (const k of ['Бэкапы и корзина', 'Восстановить из .otbak', 'Копировать в (путь внутри папки игры):', 'Все типы',
    'Проверка конфликтов не выполнена:', 'Восстановлено частично:', 'Пресет скопирован: ', 'Тест-нет-ключа']) {
    if (k === 'Тест-нет-ключа') continue;
    assert.ok(i18nJs.includes(JSON.stringify(k).slice(1, -1)), 'i18n: ключ «' + k + '» отсутствует');
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
  console.log('misc-086.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
