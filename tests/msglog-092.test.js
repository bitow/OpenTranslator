'use strict';
// ============================================================
// Тесты журнала показанных сообщений игры (0.92): server/msglog.js.
// Только юнит, без сети и живых игр: mkdtemp + подменяемые часы.
// Проверяем: валидацию/санитизацию, ctx, дедуп по окну 1500мс,
// кольцо maxEntries и бюджет файла, персистентность, list
// (limit/since/search/cursor), get/clear/stats, enrich sync/async
// и ошибки enrich, битый/огромный JSON, prototype pollution,
// sha1-имена файлов и отсутствие выхода за пределы dir.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createMessageLog, keyFor, normExe } = require('../server/msglog');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-msglog-092-'));
const sub = (name) => fs.mkdtempSync(path.join(tmp, name + '-'));
const EXE = 'D:\\Games\\MsgLogGame\\Game.exe';

(async () => {
  // ----------------------------------------------------------
  // 1. normExe/keyFor: sha1-имена файлов, один файл на игру,
  //    путь строго внутри dir.
  // ----------------------------------------------------------
  assert.strictEqual(normExe(' D:/Games/Game.EXE '), 'd:\\games\\game.exe');
  assert.strictEqual(normExe(null), '');
  const expectedKey = crypto.createHash('sha1').update('d:\\games\\msgloggame\\game.exe').digest('hex');
  assert.strictEqual(keyFor(EXE), expectedKey);
  assert.strictEqual(keyFor(' D:/Games/Game.EXE '), crypto.createHash('sha1').update('d:\\games\\game.exe').digest('hex'));
  assert.ok(/^[0-9a-f]{40}$/.test(keyFor(EXE)));

  const dir1 = sub('files');
  const log1 = createMessageLog({ dir: dir1, now: () => 1000 });
  const r1 = log1.append(EXE, { src: 'Привет', dst: 'Hello' });
  assert.strictEqual(r1.ok, true);
  assert.deepStrictEqual(fs.readdirSync(dir1), [expectedKey + '.json'], 'имя файла — sha1(normExe).json');
  assert.strictEqual(path.dirname(log1.fileFor(EXE)), path.resolve(dir1), 'файл строго внутри dir');
  assert.strictEqual(log1.fileFor('d:/games/msgloggame/game.exe'), log1.fileFor(EXE));

  // Враждебный exe с выходами из каталога → всё равно безопасный sha1 внутри dir.
  const evilExe = '..\\..\\..\\..\\evil.exe';
  const evilKey = keyFor(evilExe);
  assert.ok(/^[0-9a-f]{40}$/.test(evilKey));
  const rEvil = log1.append(evilExe, { src: 'a', dst: 'b' });
  assert.strictEqual(rEvil.ok, true);
  assert.strictEqual(path.dirname(log1.fileFor(evilExe)), path.resolve(dir1));
  assert.ok(fs.existsSync(path.join(dir1, evilKey + '.json')));
  assert.ok(fs.readdirSync(dir1).every(f => /^[0-9a-f]{40}\.json$/.test(f)), 'в dir только sha1-файлы');
  assert.ok(!fs.existsSync(path.join(path.dirname(dir1), 'evil.exe.json')));

  // Формат файла: {v:1, exe, entries, nextId}; оригинал и перевод сохранены.
  const doc1 = JSON.parse(fs.readFileSync(path.join(dir1, expectedKey + '.json'), 'utf8'));
  assert.strictEqual(doc1.v, 1);
  assert.strictEqual(doc1.exe, EXE);
  assert.ok(Array.isArray(doc1.entries));
  assert.strictEqual(doc1.entries.length, 1);
  assert.strictEqual(doc1.entries[0].src, 'Привет');
  assert.strictEqual(doc1.entries[0].dst, 'Hello');
  assert.strictEqual(doc1.entries[0].id, 'm1');
  assert.strictEqual(doc1.entries[0].ts, 1000);
  assert.ok(Number.isInteger(doc1.nextId) && doc1.nextId >= 2);

  // Тот же exe в другом регистре/со слешами — тот же файл и та же нумерация.
  const rCase = log1.append('d:/games/msgloggame/game.exe', { src: 'Второй', dst: 'Second' });
  assert.strictEqual(rCase.entry.id, 'm2');
  assert.strictEqual(fs.readdirSync(dir1).filter(f => f === expectedKey + '.json').length, 1);

  // ----------------------------------------------------------
  // 2. append: валидация, санитизация полей, ctx, meta, ts.
  // ----------------------------------------------------------
  const dir2 = sub('validate');
  let clock = 100000;
  const log2 = createMessageLog({ dir: dir2, now: () => clock, maxTextLen: 20, maxEntries: 50 });

  // Невалидные exe/записи отклоняются и не попадают в журнал.
  assert.strictEqual(log2.append('', { src: 'a', dst: 'b' }).ok, false, 'пустой exe');
  assert.strictEqual(log2.append(null, { src: 'a', dst: 'b' }).ok, false, 'exe не строка');
  assert.strictEqual(log2.append(EXE, null).ok, false);
  assert.strictEqual(log2.append(EXE, []).ok, false);
  assert.strictEqual(log2.append(EXE, 'строка').ok, false);
  assert.strictEqual(log2.append(EXE, 42).ok, false);
  assert.strictEqual(log2.append(EXE, { dst: 'b' }).ok, false, 'нет src');
  assert.strictEqual(log2.append(EXE, { src: '', dst: 'b' }).ok, false, 'пустой src');
  assert.strictEqual(log2.append(EXE, { src: '   ', dst: 'b' }).ok, false, 'src из пробелов');
  assert.strictEqual(log2.append(EXE, { src: 123, dst: 'b' }).ok, false, 'src не строка');
  assert.strictEqual(log2.append(EXE, { src: 'x'.repeat(21), dst: 'b' }).ok, false, 'src длиннее maxTextLen');
  assert.strictEqual(log2.append(EXE, { src: 'a', dst: 5 }).ok, false, 'dst не строка');
  assert.strictEqual(log2.append(EXE, { src: 'a', dst: 'y'.repeat(21) }).ok, false, 'dst длиннее maxTextLen');
  assert.strictEqual(log2.append(EXE, { src: { toString: () => 'a' } }).ok, false, 'src-объект');
  assert.strictEqual(log2.list(EXE).total, 0, 'невалидные записи не попали в журнал');

  // Валидная запись: лишние поля отбрасываются, ctx санитизируется.
  const a = log2.append(EXE, {
    src: 'Оригинал', dst: 'Перевод',
    engine: 'mv', kind: 'message', from: 'ja', to: 'ru',
    mapId: 3, eventId: '7', page: 1.9, cmdIndex: -2,
    meta: { mapName: 'Дом', line: 2 },
    extra: 'drop me', evil: { a: 1 }, ctx: { mapId: 99 }
  });
  assert.strictEqual(a.ok, true);
  assert.ok(!(a instanceof Promise), 'без enrich append синхронен');
  const e = a.entry;
  assert.strictEqual(e.id, 'm1');
  assert.strictEqual(e.ts, 100000);
  assert.strictEqual(e.src, 'Оригинал', 'оригинал сохранён как есть');
  assert.strictEqual(e.dst, 'Перевод', 'перевод сохранён');
  assert.strictEqual(e.engine, 'mv');
  assert.strictEqual(e.kind, 'message');
  assert.strictEqual(e.from, 'ja');
  assert.strictEqual(e.to, 'ru');
  assert.strictEqual(e.mapId, 3, 'плоский mapId приоритетнее ctx');
  assert.strictEqual(e.eventId, 7, 'числовая строка → число');
  assert.strictEqual(e.page, 1, 'дробное → целое');
  assert.strictEqual(e.cmdIndex, null, 'отрицательное → null');
  assert.strictEqual(e.count, 1);
  assert.deepStrictEqual(e.meta, { mapName: 'Дом', line: 2 });
  assert.ok(!('extra' in e) && !('evil' in e) && !('ctx' in e), 'лишние поля отброшены');

  // Вложенный ctx тоже принимается; отсутствующие поля — null.
  const b = log2.append(EXE, { src: 'Вложенный', dst: '', ctx: { mapId: '9', eventId: 4, page: null, cmdIndex: 0 } });
  assert.strictEqual(b.ok, true);
  assert.strictEqual(b.entry.mapId, 9);
  assert.strictEqual(b.entry.eventId, 4);
  assert.strictEqual(b.entry.page, null);
  assert.strictEqual(b.entry.cmdIndex, 0);
  assert.strictEqual(b.entry.engine, null);
  assert.strictEqual(b.entry.kind, null);
  assert.strictEqual(b.entry.from, null);
  assert.strictEqual(b.entry.to, null);
  assert.ok(!('meta' in b.entry), 'пустая meta не сохраняется');

  clock += 5000; // 105000
  const c = log2.append(EXE, { src: 'Без контекста', dst: 'Без перевода', mapId: 'abc', eventId: {}, page: '1.5', cmdIndex: true });
  assert.strictEqual(c.ok, true);
  assert.strictEqual(c.entry.ts, 105000, 'ts берётся из now()');
  assert.strictEqual(c.entry.mapId, null, 'нечисловой mapId → null');
  assert.strictEqual(c.entry.eventId, null);
  assert.strictEqual(c.entry.page, null);
  assert.strictEqual(c.entry.cmdIndex, null, 'boolean не число');

  clock += 5000; // 110000
  const d = log2.append(EXE, { src: 'Только оригинал' });
  assert.strictEqual(d.ok, true);
  assert.strictEqual(d.entry.dst, '', 'без dst перевод пустой, но поле есть');
  assert.strictEqual(d.entry.ts, 110000);

  clock += 5000; // 115000
  const f = log2.append(EXE, { src: 'Свой ts', dst: 't', ts: 777777 });
  assert.strictEqual(f.ok, true);
  assert.strictEqual(f.entry.ts, 777777, 'валидный ts из записи уважается');
  clock += 5000; // 120000
  const g = log2.append(EXE, { src: 'Кривой ts', dst: 't', ts: 'abc' });
  assert.strictEqual(g.ok, true);
  assert.strictEqual(g.entry.ts, clock, 'невалидный ts заменяется на now()');
  assert.strictEqual(log2.list(EXE).total, 6);

  // ----------------------------------------------------------
  // 3. Дедупликация подряд идущих идентичных src+dst+ctx в окне 1500мс.
  // ----------------------------------------------------------
  const dir3 = sub('dedup');
  let t = 1000000;
  const log3 = createMessageLog({ dir: dir3, now: () => t });
  const base = { src: 'Одинаково', dst: 'Same', mapId: 1, eventId: 2, page: 1, cmdIndex: 0 };
  let r = log3.append(EXE, base);
  assert.strictEqual(r.entry.id, 'm1');
  assert.strictEqual(r.entry.count, 1);
  t += 1000;
  r = log3.append(EXE, base);
  assert.strictEqual(r.entry.id, 'm1', 'id склеенной записи не меняется');
  assert.strictEqual(r.entry.count, 2, 'повтор в пределах 1500мс склеен');
  assert.strictEqual(r.entry.ts, 1001000, 'ts — время последнего показа');
  t += 1500;
  r = log3.append(EXE, base);
  assert.strictEqual(r.entry.count, 3, 'ровно 1500мс — ещё окно');
  t += 1501;
  r = log3.append(EXE, base);
  assert.strictEqual(r.entry.id, 'm2', 'пауза > 1500мс — новая запись');
  assert.strictEqual(r.entry.count, 1);

  // Разный dst / ctx — не склеиваются.
  t += 100;
  r = log3.append(EXE, Object.assign({}, base, { dst: 'Other' }));
  assert.strictEqual(r.entry.id, 'm3', 'другой dst');
  t += 100;
  r = log3.append(EXE, Object.assign({}, base, { dst: 'Other', eventId: 3 }));
  assert.strictEqual(r.entry.id, 'm4', 'другой eventId');
  t += 100;
  r = log3.append(EXE, Object.assign({}, base, { dst: 'Other', mapId: 2 }));
  assert.strictEqual(r.entry.id, 'm5', 'другой mapId');
  t += 100;
  r = log3.append(EXE, Object.assign({}, base, { dst: 'Other', page: 2 }));
  assert.strictEqual(r.entry.id, 'm6', 'другая page');
  t += 100;
  r = log3.append(EXE, Object.assign({}, base, { dst: 'Other', cmdIndex: 1 }));
  assert.strictEqual(r.entry.id, 'm7', 'другой cmdIndex');
  t += 100;
  r = log3.append(EXE, base);
  assert.strictEqual(r.entry.id, 'm8', 'после другой строки тот же показ — новая запись');
  assert.strictEqual(r.entry.count, 1);

  const ls3 = log3.list(EXE);
  assert.strictEqual(ls3.total, 8);
  assert.strictEqual(ls3.entries[0].id, 'm1');
  assert.strictEqual(ls3.entries[0].count, 3);
  assert.strictEqual(ls3.entries[1].id, 'm2');
  assert.strictEqual(ls3.entries[1].count, 1);
  assert.ok(ls3.entries.slice(1).every(x => x.count === 1));

  // Разные показы не склеиваются: A, B, A; одинаковый ts (delta 0) — склеивается.
  const dirD = sub('dedup2');
  let tt = 2000000;
  const logD = createMessageLog({ dir: dirD, now: () => tt });
  logD.append(EXE, { src: 'А', dst: 'A' });
  tt += 10;
  logD.append(EXE, { src: 'Б', dst: 'B' });
  tt += 10;
  logD.append(EXE, { src: 'А', dst: 'A' });
  let lsD = logD.list(EXE);
  assert.strictEqual(lsD.total, 3, 'A, B, A не склеиваются');
  assert.deepStrictEqual(lsD.entries.map(x => x.count), [1, 1, 1]);

  logD.append(EXE, { src: 'В', dst: 'V' }); // тот же ts
  logD.append(EXE, { src: 'В', dst: 'V' });
  lsD = logD.list(EXE);
  assert.strictEqual(lsD.total, 4);
  assert.strictEqual(lsD.entries[3].id, 'm4');
  assert.strictEqual(lsD.entries[3].count, 2, 'delta 0 — в окне');

  // Дедуп продолжается после перезапуска (по сохранённому ts последней записи).
  const logD2 = createMessageLog({ dir: dirD, now: () => tt + 500 });
  const rD2 = logD2.append(EXE, { src: 'В', dst: 'V' });
  assert.strictEqual(rD2.entry.id, 'm4');
  assert.strictEqual(rD2.entry.count, 3, 'склейка через границу перезапуска');
  assert.strictEqual(logD2.list(EXE).total, 4);

  // Обратный ход часов не склеивается.
  const dirB = sub('backwards');
  const logB = createMessageLog({ dir: dirB, now: () => 9900000 });
  logB.append(EXE, { src: 'Назад', dst: 'Back', ts: 10000 });
  const back = logB.append(EXE, { src: 'Назад', dst: 'Back', ts: 9000 });
  assert.notStrictEqual(back.entry.id, 'm1', 'ts назад — не склеиваем');
  assert.strictEqual(logB.list(EXE).total, 2);

  // enrich не вызывается для склеенной записи.
  const dirE = sub('dedup-enrich');
  let te = 9600000;
  let callsE = 0;
  const logE = createMessageLog({
    dir: dirE, now: () => te,
    enrich: () => { callsE++; return { n: callsE }; }
  });
  logE.append(EXE, { src: 'Повтор', dst: 'Repeat' });
  te += 500;
  const dupE = logE.append(EXE, { src: 'Повтор', dst: 'Repeat' });
  assert.strictEqual(dupE.entry.count, 2);
  assert.strictEqual(callsE, 1, 'enrich не вызывается для склеенной записи');
  assert.deepStrictEqual(dupE.entry.contextData, { n: 1 });

  // ----------------------------------------------------------
  // 4. Кольцо maxEntries.
  // ----------------------------------------------------------
  const dir4 = sub('ring');
  let t4 = 3000000;
  const log4 = createMessageLog({ dir: dir4, maxEntries: 3, now: () => t4 });
  for (let i = 1; i <= 5; i++) {
    t4 += 5000;
    const rr = log4.append(EXE, { src: 'Строка ' + i, dst: 'Line ' + i, mapId: i });
    assert.strictEqual(rr.ok, true);
    assert.strictEqual(rr.entry.id, 'm' + i, 'id инкрементальный и стабильный');
  }
  const ls4 = log4.list(EXE, { limit: 100 });
  assert.strictEqual(ls4.total, 3, 'кольцо maxEntries=3');
  assert.deepStrictEqual(ls4.entries.map(x => x.src), ['Строка 3', 'Строка 4', 'Строка 5']);
  assert.strictEqual(ls4.count, 3);
  const st4 = log4.stats(EXE);
  assert.strictEqual(st4.total, 3);
  assert.strictEqual(st4.firstTs, 3000000 + 3 * 5000);
  assert.strictEqual(st4.lastTs, 3000000 + 5 * 5000);
  assert.strictEqual(log4.get(EXE, 'm1'), null, 'вытесненная запись недоступна');
  assert.notStrictEqual(log4.get(EXE, 'm5'), null);
  const ringDoc = JSON.parse(fs.readFileSync(log4.fileFor(EXE), 'utf8'));
  assert.strictEqual(ringDoc.entries.length, 3, 'на диске тоже кольцо');
  assert.strictEqual(ringDoc.entries[2].id, 'm5');
  assert.ok(ringDoc.nextId >= 6);
  t4 += 5000;
  const r6 = log4.append(EXE, { src: 'Строка 6', dst: 'Line 6' });
  assert.strictEqual(r6.entry.id, 'm6', 'нумерация продолжается после вытеснения');

  // ----------------------------------------------------------
  // 5. Персистентность: новый экземпляр читает всё с диска.
  // ----------------------------------------------------------
  const dir5 = sub('persist');
  let t5 = 4000000;
  const log5a = createMessageLog({ dir: dir5, now: () => t5 });
  const r5 = log5a.append(EXE, {
    src: 'Строка', dst: 'Перевод', engine: 'mv', kind: 'message', from: 'ja', to: 'ru',
    mapId: 2, eventId: 10, page: 1, cmdIndex: 3, meta: { a: 1 }
  });
  t5 += 5000;
  log5a.append(EXE, { src: 'Вторая', dst: 'Second', mapId: 2, eventId: 10, page: 1, cmdIndex: 4 });

  const log5b = createMessageLog({ dir: dir5, now: () => t5 });
  const ls5 = log5b.list(EXE);
  assert.strictEqual(ls5.total, 2);
  assert.strictEqual(ls5.entries[0].id, r5.entry.id);
  assert.strictEqual(ls5.entries[0].src, 'Строка');
  assert.strictEqual(ls5.entries[0].dst, 'Перевод');
  assert.strictEqual(ls5.entries[0].engine, 'mv');
  assert.strictEqual(ls5.entries[0].kind, 'message');
  assert.strictEqual(ls5.entries[0].from, 'ja');
  assert.strictEqual(ls5.entries[0].to, 'ru');
  assert.strictEqual(ls5.entries[0].mapId, 2);
  assert.strictEqual(ls5.entries[0].eventId, 10);
  assert.strictEqual(ls5.entries[0].page, 1);
  assert.strictEqual(ls5.entries[0].cmdIndex, 3);
  assert.deepStrictEqual(ls5.entries[0].meta, { a: 1 });
  assert.strictEqual(log5b.get(EXE, r5.entry.id).src, 'Строка');
  t5 += 5000;
  const r5c = log5b.append(EXE, { src: 'Третья', dst: 'Third' });
  assert.strictEqual(r5c.entry.id, 'm3', 'нумерация продолжается после перезапуска');
  const log5c = createMessageLog({ dir: dir5, now: () => t5 });
  assert.strictEqual(log5c.stats(EXE).total, 3);
  assert.strictEqual(log5c.list(EXE).entries[2].src, 'Третья');

  // ----------------------------------------------------------
  // 6. list: limit/since/sinceTs/search/cursor, порядок старые→новые.
  // ----------------------------------------------------------
  const dir6 = sub('list');
  let t6 = 5000000;
  const log6 = createMessageLog({ dir: dir6, now: () => t6 });
  for (let i = 1; i <= 6; i++) {
    t6 = 5000000 + i * 1000;
    log6.append(EXE, { src: 'msg-' + i, dst: (i === 3 ? 'Особый перевод' : 'line-' + i), mapId: i });
  }
  let l6 = log6.list(EXE);
  assert.strictEqual(l6.ok, true);
  assert.strictEqual(l6.total, 6, 'total — всего в хранилище');
  assert.strictEqual(l6.count, 6);
  assert.strictEqual(l6.entries.length, 6);
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5', 'msg-6']);
  for (let i = 1; i < l6.entries.length; i++) {
    assert.ok(l6.entries[i].ts >= l6.entries[i - 1].ts, 'хронологический порядок старые→новые');
  }

  // limit — последние N.
  l6 = log6.list(EXE, { limit: 2 });
  assert.strictEqual(l6.total, 6, 'total не зависит от limit');
  assert.strictEqual(l6.count, 2);
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-5', 'msg-6']);
  assert.strictEqual(l6.hasMore, true);
  assert.strictEqual(l6.nextCursor, 'm6');

  // since (ts, строго больше) и алиас sinceTs.
  l6 = log6.list(EXE, { since: 5000000 + 4000 });
  assert.strictEqual(l6.total, 6);
  assert.strictEqual(l6.matched, 2);
  assert.strictEqual(l6.count, 2);
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-5', 'msg-6']);
  l6 = log6.list(EXE, { sinceTs: 5000000 + 4000 });
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-5', 'msg-6']);
  l6 = log6.list(EXE, { since: 5006000 });
  assert.strictEqual(l6.count, 0, 'since = последний ts → пусто');

  // search: по src и dst, регистронезависимо.
  l6 = log6.list(EXE, { search: 'MSG-3' });
  assert.strictEqual(l6.total, 6);
  assert.strictEqual(l6.matched, 1);
  assert.strictEqual(l6.count, 1);
  assert.strictEqual(l6.entries[0].src, 'msg-3');
  l6 = log6.list(EXE, { search: 'особый' });
  assert.strictEqual(l6.count, 1);
  assert.strictEqual(l6.entries[0].src, 'msg-3', 'поиск ищет и по переводу dst');
  l6 = log6.list(EXE, { search: 'нет-такого' });
  assert.strictEqual(l6.count, 0);
  assert.strictEqual(l6.total, 6);
  l6 = log6.list(EXE, { search: 'line-', limit: 2 });
  assert.strictEqual(l6.matched, 5);
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-5', 'msg-6']);

  // cursor: следующие limit записей после id/seq (без «хвоста»).
  l6 = log6.list(EXE, { limit: 2, cursor: 'm1' });
  assert.strictEqual(l6.total, 6);
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-2', 'msg-3']);
  assert.strictEqual(l6.hasMore, true);
  assert.strictEqual(l6.nextCursor, 'm3');
  l6 = log6.list(EXE, { limit: 2, cursor: 'm3' });
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-4', 'msg-5']);
  l6 = log6.list(EXE, { limit: 2, cursor: l6.nextCursor });
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-6']);
  assert.strictEqual(l6.hasMore, false);
  assert.strictEqual(l6.nextCursor, 'm6');
  l6 = log6.list(EXE, { limit: 10, cursor: 4 });
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-5', 'msg-6'], 'числовой курсор = номер seq');
  assert.strictEqual(l6.count, 2);

  // since + search + limit вместе.
  l6 = log6.list(EXE, { since: 5000000 + 1000, search: 'line-', limit: 1 });
  assert.strictEqual(l6.total, 6);
  assert.strictEqual(l6.matched, 4);
  assert.deepStrictEqual(l6.entries.map(e => e.src), ['msg-6']);

  // Возвращаются копии — порча результата не меняет журнал.
  l6 = log6.list(EXE, { limit: 1 });
  l6.entries[0].src = 'испорчено';
  assert.strictEqual(log6.get(EXE, 'm6').src, 'msg-6');

  // Невалидный exe.
  l6 = log6.list('', {});
  assert.strictEqual(l6.ok, false);
  assert.deepStrictEqual(l6.entries, []);
  assert.strictEqual(l6.total, 0);

  // ----------------------------------------------------------
  // 7. get / clear / stats.
  // ----------------------------------------------------------
  const dir7 = sub('getclear');
  let t7 = 6000000;
  const log7 = createMessageLog({ dir: dir7, now: () => t7 });
  let s7 = log7.stats(EXE);
  assert.deepStrictEqual(s7, { total: 0, firstTs: null, lastTs: null });
  assert.deepStrictEqual(log7.stats(''), { total: 0, firstTs: null, lastTs: null }, 'невалидный exe → нули');
  assert.strictEqual(log7.get(EXE, 'm1'), null);

  t7 = 6001000;
  const g1 = log7.append(EXE, { src: 'Первая', dst: 'First' });
  t7 = 6003000;
  log7.append(EXE, { src: 'Вторая', dst: 'Second' });
  const got = log7.get(EXE, g1.entry.id);
  assert.strictEqual(got.src, 'Первая');
  assert.strictEqual(got.dst, 'First');
  got.src = 'испорчено';
  assert.strictEqual(log7.get(EXE, 'm1').src, 'Первая', 'get возвращает копию');
  assert.strictEqual(log7.get(EXE, 2).src, 'Вторая', 'числовой id → m2');
  assert.strictEqual(log7.get(EXE, 'm999'), null);
  assert.strictEqual(log7.get(EXE, 'нет-такого'), null);
  assert.strictEqual(log7.get('', 'm1'), null);
  assert.strictEqual(log7.get(EXE, null), null);

  s7 = log7.stats(EXE);
  assert.strictEqual(s7.total, 2);
  assert.strictEqual(s7.firstTs, 6001000);
  assert.strictEqual(s7.lastTs, 6003000);

  const file7 = log7.fileFor(EXE);
  assert.ok(fs.existsSync(file7));
  const cl = log7.clear(EXE);
  assert.deepStrictEqual(cl, { ok: true, cleared: 2 });
  assert.ok(!fs.existsSync(file7), 'файл журнала удалён');
  assert.strictEqual(log7.list(EXE).total, 0);
  assert.strictEqual(log7.stats(EXE).total, 0);
  assert.strictEqual(log7.stats(EXE).firstTs, null);
  t7 = 6009000;
  const g3 = log7.append(EXE, { src: 'Заново', dst: 'Again' });
  assert.strictEqual(g3.entry.id, 'm1', 'после очистки нумерация с начала');

  const log7b = createMessageLog({ dir: dir7, now: () => t7 });
  assert.deepStrictEqual(log7b.clear(EXE), { ok: true, cleared: 1 });
  assert.deepStrictEqual(log7b.clear(EXE), { ok: true, cleared: 0 }, 'повторная очистка пустого — ок');
  assert.strictEqual(log7.clear('').ok, false);

  // ----------------------------------------------------------
  // 8. enrich: sync/async → contextData; ошибки не ломают append.
  // ----------------------------------------------------------
  const dir8 = sub('enrich');
  let t8 = 7000000;
  let enrichCalls = 0;
  const log8 = createMessageLog({
    dir: dir8, now: () => t8,
    enrich: (entry) => {
      enrichCalls++;
      return { events: [{ mapId: entry.mapId, eventId: entry.eventId }], variables: [1, 2], switches: [3] };
    }
  });
  t8 += 1000;
  const e8 = log8.append(EXE, { src: 'Сообщение', dst: 'Message', mapId: 5, eventId: 9 });
  assert.ok(!(e8 instanceof Promise), 'sync enrich → append синхронен');
  assert.strictEqual(e8.ok, true);
  assert.strictEqual(enrichCalls, 1);
  assert.deepStrictEqual(e8.entry.contextData, {
    events: [{ mapId: 5, eventId: 9 }], variables: [1, 2], switches: [3]
  });
  const log8b = createMessageLog({ dir: dir8, now: () => t8 });
  assert.deepStrictEqual(log8b.get(EXE, e8.entry.id).contextData, e8.entry.contextData, 'contextData сохранён на диск');

  // enrichEntry (ручное обогащение, sync).
  const manual = { src: 'x', dst: 'y', mapId: 1, eventId: 2 };
  const enriched = log8.enrichEntry(manual);
  assert.strictEqual(enriched, manual);
  assert.deepStrictEqual(manual.contextData.events, [{ mapId: 1, eventId: 2 }]);
  assert.deepStrictEqual(manual.contextData.variables, [1, 2]);

  // Без enrich: append синхронен, enrichEntry возвращает запись как есть.
  const logNo = createMessageLog({ dir: sub('noenrich'), now: () => 1 });
  const plain = { src: 'a' };
  assert.strictEqual(logNo.enrichEntry(plain), plain);
  assert.ok(!('contextData' in plain));

  // enrich асинхронный → append возвращает Promise, contextData прикреплён.
  const dir8a = sub('enrich-async');
  let t8a = 7100000;
  const log8a = createMessageLog({
    dir: dir8a, now: () => t8a,
    enrich: async (entry) => {
      await new Promise(res => setTimeout(res, 5));
      return { events: ['e:' + entry.src], variables: [], switches: [] };
    }
  });
  const p8 = log8a.append(EXE, { src: 'Асинхронно', dst: 'Async', mapId: 1, eventId: 2 });
  assert.ok(p8 && typeof p8.then === 'function', 'async enrich → append возвращает Promise');
  // запись уже сохранена до завершения enrich
  assert.strictEqual(typeof log8a.list(EXE).total, 'number');
  const a8 = await p8;
  assert.strictEqual(a8.ok, true);
  assert.deepStrictEqual(a8.entry.contextData, { events: ['e:Асинхронно'], variables: [], switches: [] });
  const log8a2 = createMessageLog({ dir: dir8a, now: () => t8a });
  assert.deepStrictEqual(log8a2.get(EXE, a8.entry.id).contextData, a8.entry.contextData, 'асинхронный contextData на диске');
  const manual2 = { src: 'z', dst: 'w' };
  const pe = log8a.enrichEntry(manual2);
  assert.ok(pe && typeof pe.then === 'function');
  const en2 = await pe;
  assert.strictEqual(en2, manual2);
  assert.deepStrictEqual(en2.contextData.events, ['e:z']);

  // Ошибка enrich (sync) не ломает append.
  const dir8e = sub('enrich-err');
  let t8e = 7200000;
  const log8e = createMessageLog({
    dir: dir8e, now: () => t8e,
    enrich: () => { throw new Error('бум'); }
  });
  const ee = log8e.append(EXE, { src: 'Ошибка', dst: 'Error', mapId: 4, eventId: 8 });
  assert.ok(!(ee instanceof Promise));
  assert.strictEqual(ee.ok, true);
  assert.strictEqual(ee.entry.contextData, null);
  assert.ok(/бум/.test(ee.entry.enrichError));
  assert.strictEqual(log8e.list(EXE).total, 1, 'запись сохранена несмотря на ошибку enrich');
  assert.ok(/бум/.test(log8e.get(EXE, ee.entry.id).enrichError));
  const manualErr = {};
  log8e.enrichEntry(manualErr);
  assert.strictEqual(manualErr.contextData, null);
  assert.ok(/бум/.test(manualErr.enrichError));

  // Ошибка enrich (async) не ломает append.
  const dir8e2 = sub('enrich-err-async');
  let t8e2 = 7300000;
  const log8e2 = createMessageLog({
    dir: dir8e2, now: () => t8e2,
    enrich: async () => { throw new Error('асинхронный бум'); }
  });
  const ee2 = await log8e2.append(EXE, { src: 'Ошибка2', dst: 'Error2' });
  assert.strictEqual(ee2.ok, true);
  assert.strictEqual(ee2.entry.contextData, null);
  assert.ok(/асинхронный бум/.test(ee2.entry.enrichError));
  assert.strictEqual(log8e2.list(EXE).total, 1);
  assert.ok(/асинхронный бум/.test(log8e2.get(EXE, ee2.entry.id).enrichError));

  // enrich вернул undefined — contextData не появляется.
  const log8u = createMessageLog({ dir: sub('enrich-undef'), now: () => 7400000, enrich: () => undefined });
  const u8 = log8u.append(EXE, { src: 'Без данных', dst: 'No data' });
  assert.strictEqual(u8.ok, true);
  assert.ok(!('contextData' in u8.entry));

  // enrich получает копию и не может испортить внутреннюю запись.
  const log8m = createMessageLog({
    dir: sub('enrich-mut'), now: () => 7500000,
    enrich: (entry) => { entry.src = 'испорчено'; return { ok: 1 }; }
  });
  const m8 = log8m.append(EXE, { src: 'Оригинал', dst: 'Original' });
  assert.strictEqual(m8.entry.src, 'Оригинал', 'enrich не испортил запись');
  assert.strictEqual(log8m.get(EXE, m8.entry.id).src, 'Оригинал');
  assert.deepStrictEqual(m8.entry.contextData, { ok: 1 });

  // contextData с прототипными ключами и циклом безопасно очищается.
  const log8p = createMessageLog({
    dir: sub('enrich-proto'), now: () => 7600000,
    enrich: () => {
      const out = JSON.parse('{"safe":1,"__proto__":{"polluted":"ctx"},"constructor":{"prototype":{"polluted":"ctx2"}}}');
      out.self = out;
      return out;
    }
  });
  const p8p = log8p.append(EXE, { src: 'Прото', dst: 'Proto' });
  assert.strictEqual(p8p.ok, true);
  assert.deepStrictEqual(p8p.entry.contextData, { safe: 1 });
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);

  // ----------------------------------------------------------
  // 9. Битый JSON, чужие структуры, мусорные записи, огромный файл.
  // ----------------------------------------------------------
  const dir9 = sub('broken');
  const file9 = path.join(dir9, keyFor(EXE) + '.json');
  fs.writeFileSync(file9, '{ это не json', 'utf8');
  const log9 = createMessageLog({ dir: dir9, now: () => 8000000 });
  let l9 = log9.list(EXE);
  assert.strictEqual(l9.ok, true);
  assert.strictEqual(l9.total, 0, 'битый JSON → пустой журнал, без падения');
  assert.strictEqual(log9.stats(EXE).total, 0);
  const fix9 = log9.append(EXE, { src: 'Починка', dst: 'Fix' });
  assert.strictEqual(fix9.ok, true);
  assert.strictEqual(fix9.entry.id, 'm1');
  const doc9 = JSON.parse(fs.readFileSync(file9, 'utf8'));
  assert.strictEqual(doc9.v, 1);
  assert.strictEqual(doc9.entries.length, 1, 'файл перезаписан валидным журналом');
  assert.strictEqual(doc9.entries[0].src, 'Починка');
  assert.strictEqual(doc9.entries[0].dst, 'Fix');

  // Не объект / entries не массив.
  fs.writeFileSync(file9, '[1,2,3]', 'utf8');
  assert.strictEqual(createMessageLog({ dir: dir9, now: () => 8001000 }).list(EXE).total, 0);
  fs.writeFileSync(file9, JSON.stringify({ v: 1, exe: EXE, entries: 'нет', nextId: 5 }), 'utf8');
  assert.strictEqual(createMessageLog({ dir: dir9, now: () => 8002000 }).list(EXE).total, 0);

  // Мусорные записи в entries отбрасываются/чистятся, nextId уважается.
  fs.writeFileSync(file9, JSON.stringify({
    v: 1, exe: EXE, nextId: 100,
    entries: [
      null, 42, 'строка', {},
      { src: 'нет id и ts' },
      { id: 'm7', ts: 900, src: 'Валидная', dst: 'Valid', mapId: '3', extra: 'x' },
      { id: 'm8', ts: 901, src: '', dst: 'x' },
      { id: 'm9', ts: 902, src: 'С мета', dst: 'Meta', meta: JSON.parse('{"__proto__":{"polluted":1},"ok":true}') }
    ]
  }), 'utf8');
  const log9d = createMessageLog({ dir: dir9, now: () => 8003000, maxEntries: 10 });
  const l9d = log9d.list(EXE);
  assert.strictEqual(l9d.total, 2);
  assert.deepStrictEqual(l9d.entries.map(x => x.src), ['Валидная', 'С мета']);
  assert.strictEqual(l9d.entries[0].mapId, 3);
  assert.strictEqual(l9d.entries[0].dst, 'Valid');
  assert.ok(!('extra' in l9d.entries[0]));
  assert.deepStrictEqual(l9d.entries[1].meta, { ok: true });
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);
  const nx9 = log9d.append(EXE, { src: 'Новая', dst: 'New' });
  assert.strictEqual(nx9.entry.id, 'm100', 'nextId из файла уважается');

  // Огромный файл (выше лимита чтения) не читается, журнал стартует пустым.
  const dir9o = sub('oversize');
  const file9o = path.join(dir9o, keyFor(EXE) + '.json');
  const log9o = createMessageLog({ dir: dir9o, now: () => 8100000, maxEntries: 2 });
  fs.writeFileSync(file9o, 'x'.repeat(300 * 1024), 'utf8');
  assert.strictEqual(log9o.list(EXE).total, 0, 'гигантский файл пропущен, без падения');
  assert.strictEqual(log9o.append(EXE, { src: 'После мусора', dst: 'OK' }).ok, true);
  assert.ok(fs.statSync(file9o).size < 1024, 'файл перезаписан маленьким валидным журналом');

  // ----------------------------------------------------------
  // 10. Бюджет размера файла (maxEntries*4KB, но не меньше 128KB).
  // ----------------------------------------------------------
  const dir10 = sub('budget');
  let t10 = 9000000;
  const log10 = createMessageLog({ dir: dir10, maxEntries: 40, now: () => t10 });
  // 40 * 4KB = 160KB > минимальных 128KB — бюджет = maxEntries*4096.
  assert.strictEqual(log10.maxFileBytes, 40 * 4096);
  const mkLong = (i, ch) => String(i).padStart(4, '0') + ':' + ch.repeat(3993);
  for (let i = 1; i <= 40; i++) {
    t10 += 5000;
    const rr = log10.append(EXE, { src: mkLong(i, 'О'), dst: mkLong(i, 'П') });
    assert.strictEqual(rr.ok, true, 'запись ' + i + ' принята: ' + JSON.stringify(rr).slice(0, 120));
  }
  const st10 = log10.stats(EXE);
  assert.ok(st10.total < 40 && st10.total >= 1, 'бюджет файла вытеснил старые записи: ' + st10.total);
  const ls10 = log10.list(EXE, { limit: 40 });
  assert.strictEqual(ls10.total, st10.total);
  assert.strictEqual(ls10.entries.length, st10.total);
  assert.ok(ls10.entries[ls10.entries.length - 1].src.startsWith('0040:'), 'последняя запись на месте');
  assert.ok(ls10.entries[0].src.startsWith(String(40 - st10.total + 1).padStart(4, '0') + ':'), 'вытеснены самые старые');
  assert.strictEqual(st10.lastTs, 9000000 + 40 * 5000);
  const size10 = fs.statSync(log10.fileFor(EXE)).size;
  assert.ok(size10 <= log10.maxFileBytes, 'файл уложен в бюджет: ' + size10 + ' <= ' + log10.maxFileBytes);
  const ls10b = createMessageLog({ dir: dir10, maxEntries: 40, now: () => t10 }).list(EXE, { limit: 40 });
  assert.strictEqual(ls10b.total, st10.total, 'бюджетный файл читается новым экземпляром целиком');
  assert.deepStrictEqual(ls10b.entries.map(x => x.src), ls10.entries.map(x => x.src));

  // ----------------------------------------------------------
  // 11. Prototype pollution: __proto__/constructor/prototype
  //     в записи, meta и ctx не отравляют объекты.
  // ----------------------------------------------------------
  const dir11 = sub('proto');
  const log11 = createMessageLog({ dir: dir11, now: () => 9500000 });
  const evilRaw = JSON.parse(
    '{"src":"Оригинал","dst":"Перевод","__proto__":{"polluted":"entry"},"constructor":{"prototype":{"polluted":"entry2"}},' +
    '"prototype":{"polluted":"entry3"},"meta":{"__proto__":{"polluted":"meta"},"constructor":{"prototype":{"polluted":"meta2"}},' +
    '"safe":1,"nested":{"__proto__":{"x":1},"ok":"да"}}}'
  );
  const pr = log11.append(EXE, evilRaw);
  assert.strictEqual(pr.ok, true);
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);
  assert.strictEqual(pr.entry.polluted, undefined);
  assert.ok(!Object.prototype.hasOwnProperty.call(pr.entry, '__proto__'));
  assert.ok(!Object.prototype.hasOwnProperty.call(pr.entry, 'constructor'));
  assert.ok(!Object.prototype.hasOwnProperty.call(pr.entry, 'prototype'));
  assert.deepStrictEqual(pr.entry.meta, { safe: 1, nested: { ok: 'да' } });
  const saved11 = JSON.parse(fs.readFileSync(log11.fileFor(EXE), 'utf8'));
  assert.ok(!JSON.stringify(saved11).includes('polluted'), 'на диске нет прототипных ключей');
  const loaded11 = createMessageLog({ dir: dir11, now: () => 9500000 });
  assert.deepStrictEqual(loaded11.get(EXE, pr.entry.id).meta, { safe: 1, nested: { ok: 'да' } });
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);

  // __proto__ в ctx-объекте и в самой записи через литерал.
  const pr2 = log11.append(EXE, { src: 'ctx', dst: 'ctx', ctx: JSON.parse('{"mapId":1,"__proto__":{"polluted":"ctx"}}') });
  assert.strictEqual(pr2.ok, true);
  assert.strictEqual(pr2.entry.mapId, 1);
  const lit = { src: 'литерал', dst: 'literal', __proto__: { polluted: 'lit' } };
  const pr3 = log11.append(EXE, lit);
  assert.strictEqual(pr3.ok, true);
  assert.strictEqual(pr3.entry.polluted, undefined);
  assert.strictEqual(({}).polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);

  // ----------------------------------------------------------
  // 12. Атомарность: один файл на игру, tmp-файлов не остаётся.
  // ----------------------------------------------------------
  const dir12 = sub('atomic');
  const log12 = createMessageLog({ dir: dir12, now: () => 9700000 });
  for (let i = 0; i < 5; i++) log12.append(EXE, { src: 'Строка ' + i, dst: 'Line ' + i });
  assert.deepStrictEqual(fs.readdirSync(dir12), [keyFor(EXE) + '.json'], 'нет tmp-файлов, один файл на игру');

  // ----------------------------------------------------------
  // 13. Граница maxTextLen и now() по умолчанию (Date.now).
  // ----------------------------------------------------------
  const dir13 = sub('maxlen');
  const log13 = createMessageLog({ dir: dir13, now: () => 9800000, maxTextLen: 10 });
  assert.strictEqual(log13.append(EXE, { src: '1234567890', dst: 'абвгдеёжзи' }).ok, true, 'ровно maxTextLen — можно');
  assert.strictEqual(log13.append(EXE, { src: '12345678901', dst: 'x' }).ok, false);
  assert.strictEqual(log13.append(EXE, { src: 'x', dst: '12345678901' }).ok, false);
  assert.strictEqual(log13.list(EXE).total, 1);

  const logDefaultNow = createMessageLog({ dir: sub('realnow') });
  const before = Date.now();
  const rNow = logDefaultNow.append(EXE, { src: 'Реальное время', dst: 'Real time' });
  const after = Date.now();
  assert.ok(rNow.entry.ts >= before && rNow.entry.ts <= after, 'по умолчанию ts = Date.now()');

  console.log('msglog-092: ok');
})().catch(e => {
  console.error(e && e.stack || e);
  process.exit(1);
}).finally(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
});
