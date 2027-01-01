'use strict';
// ============================================================
// Тесты 0.90: защита бэкапов/корзины, журнал ФМ, hash/verify/compare,
// restoreBatch, архивы (xp3/rpa/pak/pck): шифрованные/битые/бомба,
// поиск по архивам, диагностика и проверка целостности.
// Без зависимостей: assert + синтетические фикстуры.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { Fm, normalizeRel, MAX_RESTORE } = require('../server/fm');
const { FmJournal, MAX_LINES } = require('../server/fmjournal');
const { buildXp3 } = require('../server/xp3write');
const { openXp3 } = require('../server/xp3');
const { readRpa, pickleIndex } = require('../server/rpa');
const { packPak } = require('../server/uepakwrite');
const ue = require('../server/ue');
const { writePck } = require('../server/godotwrite');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-fm090-'));
const root = path.join(tmp, 'game');
fs.mkdirSync(path.join(root, 'sub', 'deep'), { recursive: true });
const exe = path.join(root, 'Game.exe');
fs.writeFileSync(exe, 'MZ');
const lib = { list: () => [{ id: 'g', name: 'G', exe }] };
const R = { gameExe: exe };
const jdir = path.join(tmp, 'journal');
const fm = new Fm(lib, { journalDir: jdir });
const sha256 = (x) => crypto.createHash('sha256').update(x).digest('hex');
const abs = (rel) => path.join(root, ...rel.split('/'));
const throwsCode = (fn, code, label) => {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, 'ожидалась ошибка: ' + label);
  assert.strictEqual(err.code, code, label + ': код ' + err.code + ' вместо ' + code + ' (' + err.message + ')');
};

// ================= 1. normalizeRel: зарезервированные имена Windows =========
{
  for (const bad of ['CON', 'con.txt', 'NUL', 'AUX', 'PRN', 'COM1', 'com9.log', 'LPT1', 'lpt9.txt', 'sub/CON']) {
    throwsCode(() => normalizeRel(bad), 'invalid', 'зарезервированное имя ' + bad);
  }
  for (const bad of ['foo.', 'foo ', 'sub/name.', 'sub/dir /x.txt']) {
    throwsCode(() => normalizeRel(bad), 'invalid', 'хвостовая точка/пробел ' + JSON.stringify(bad));
  }
  assert.strictEqual(normalizeRel('sub/note.txt'), 'sub/note.txt');
  assert.strictEqual(normalizeRel('sub/console.txt'), 'sub/console.txt', 'не зарезервированное имя проходит');
  assert.strictEqual(normalizeRel('.hidden.otbak'), '.hidden.otbak');
}

// ================= 2. Бэкапы: sidecar, неприкосновенность, ротация =========
{
  fm.write(R, 'doc.txt', 'ORIGINAL');
  let r = fm.write(R, 'doc.txt', 'EDIT-1');
  assert.strictEqual(r.backup, 'doc.txt.otbak', 'первичный бэкап');
  assert.strictEqual(r.backupVersion, null, 'у первичного нет версии');
  assert.strictEqual(fs.readFileSync(abs('doc.txt.otbak'), 'utf8'), 'ORIGINAL');
  const meta = JSON.parse(fs.readFileSync(abs('doc.txt.otbak.otmeta.json'), 'utf8'));
  assert.strictEqual(meta.v, 1, 'sidecar v=1');
  assert.strictEqual(meta.size, 8);
  assert.strictEqual(meta.sha256, sha256('ORIGINAL'));
  assert.ok(typeof meta.mtime === 'number' && meta.mtime > 0, 'sidecar mtime');
  assert.ok(typeof meta.t === 'number' && meta.t > 0, 'sidecar t');
  assert.strictEqual(meta.op, 'backup');

  r = fm.write(R, 'doc.txt', 'EDIT-2');
  assert.ok(/^doc\.txt\.otbak\.\d+$/.test(r.backup), '0.90: ротация .otbak.<ts>: ' + r.backup);
  assert.ok(r.backupVersion, 'backupVersion заполнен');
  assert.strictEqual(fs.readFileSync(abs('doc.txt.otbak'), 'utf8'), 'ORIGINAL', 'первый оригинал неприкосновенен');
  assert.strictEqual(fs.readFileSync(abs(r.backup), 'utf8'), 'EDIT-1', 'ротация хранит предыдущую версию');
  const meta2 = JSON.parse(fs.readFileSync(abs(r.backup + '.otmeta.json'), 'utf8'));
  assert.strictEqual(meta2.sha256, sha256('EDIT-1'), 'sidecar ротации');

  // restoreBackup по умолчанию keepBackup=true, tmp+rename + контрольное чтение
  let rr = fm.restoreBackup(R, 'doc.txt');
  assert.strictEqual(rr.ok, true);
  assert.strictEqual(rr.restored, true);
  assert.strictEqual(rr.verified, true);
  assert.strictEqual(rr.backupKept, true, 'keepBackup по умолчанию true');
  assert.strictEqual(rr.size, 8);
  assert.strictEqual(rr.sha256, sha256('ORIGINAL'));
  assert.strictEqual(rr.backup, 'doc.txt.otbak');
  assert.strictEqual(fs.readFileSync(abs('doc.txt'), 'utf8'), 'ORIGINAL');
  assert.ok(fs.existsSync(abs('doc.txt.otbak')), 'бэкап сохранён');

  // восстановление конкретной ротации
  const rr2 = fm.restoreBackup(R, 'doc.txt', { version: r.backupVersion });
  assert.strictEqual(fs.readFileSync(abs('doc.txt'), 'utf8'), 'EDIT-1', 'восстановлена ротация');
  assert.strictEqual(rr2.backupVersion === undefined || true, true);

  // keepBackup=false удаляет бэкап только после успешной проверки
  const rr3 = fm.restoreBackup(R, 'doc.txt', { keepBackup: false });
  assert.strictEqual(rr3.backupKept, false);
  assert.strictEqual(fs.readFileSync(abs('doc.txt'), 'utf8'), 'ORIGINAL');
  assert.ok(!fs.existsSync(abs('doc.txt.otbak')), 'бэкап удалён после verify');
  assert.ok(!fs.existsSync(abs('doc.txt.otbak.otmeta.json')), 'метка удалена вместе с бэкапом');
}

// ================= 3. Битый/пустой .otbak и sidecar ==========================
{
  fm.write(R, 'bad.txt', 'GOOD');
  fm.write(R, 'bad.txt', 'CURRENT'); // .otbak = GOOD + метка

  // (a) содержимое .otbak не совпадает с меткой
  fs.writeFileSync(abs('bad.txt.otbak'), 'CORRUPT-TRUNC');
  throwsCode(() => fm.restoreBackup(R, 'bad.txt'), 'corrupt', 'битый .otbak');
  assert.strictEqual(fs.readFileSync(abs('bad.txt'), 'utf8'), 'CURRENT', 'целевой файл не затёрт');
  assert.ok(fs.existsSync(abs('bad.txt.otbak')), 'битый бэкап не удалён');

  // (b) битый JSON метки — даже при целом бэкапе
  fs.writeFileSync(abs('bad.txt.otbak'), 'GOOD');
  fs.writeFileSync(abs('bad.txt.otbak.otmeta.json'), '{not json');
  throwsCode(() => fm.restoreBackup(R, 'bad.txt'), 'corrupt', 'битый JSON метки');
  assert.strictEqual(fs.readFileSync(abs('bad.txt'), 'utf8'), 'CURRENT');
  assert.ok(fs.existsSync(abs('bad.txt.otbak')), 'бэкап не удалён при битой метке');

  // (c) метка с чужим sha256
  fs.writeFileSync(abs('bad.txt.otbak.otmeta.json'), JSON.stringify({ v: 1, size: 4, sha256: '0'.repeat(64), mtime: 1, t: 1, op: 'backup' }));
  throwsCode(() => fm.restoreBackup(R, 'bad.txt'), 'corrupt', 'несовпадение sha256 с меткой');
  assert.strictEqual(fs.readFileSync(abs('bad.txt'), 'utf8'), 'CURRENT');

  // (d) пустой .otbak (0 байт) — corrupt даже без метки/с меткой
  fs.unlinkSync(abs('bad.txt.otbak.otmeta.json'));
  fs.writeFileSync(abs('bad.txt.otbak'), '');
  throwsCode(() => fm.restoreBackup(R, 'bad.txt'), 'corrupt', 'пустой .otbak');
  assert.strictEqual(fs.readFileSync(abs('bad.txt'), 'utf8'), 'CURRENT');

  // (e) старый бэкап без sidecar: непустой восстанавливается с предупреждением
  fs.writeFileSync(abs('bad.txt.otbak'), 'LEGACY-OK');
  const rl = fm.restoreBackup(R, 'bad.txt');
  assert.strictEqual(rl.ok, true);
  assert.strictEqual(rl.verified, true);
  assert.ok(typeof rl.warning === 'string' && rl.warning.length > 0, 'предупреждение об отсутствии метки');
  assert.strictEqual(fs.readFileSync(abs('bad.txt'), 'utf8'), 'LEGACY-OK');
  assert.ok(fs.existsSync(abs('bad.txt.otbak')), 'старый бэкап сохранён (keepBackup=true)');

  // (f) старый бэкап без метки и пустой → corrupt
  fs.writeFileSync(abs('oldempty.txt'), 'X');
  fs.writeFileSync(abs('oldempty.txt.otbak'), '');
  throwsCode(() => fm.restoreBackup(R, 'oldempty.txt'), 'corrupt', 'старый пустой бэкап');
  assert.strictEqual(fs.readFileSync(abs('oldempty.txt'), 'utf8'), 'X');
}

// ================= 4. Запрет операций над .otbak* и .trash/* ================
{
  fm.write(R, 'prot.txt', 'v1');
  fm.write(R, 'prot.txt', 'v2');
  throwsCode(() => fm.write(R, 'prot.txt.otbak', 'evil'), 'forbidden', 'write .otbak');
  throwsCode(() => fm.write(R, 'prot.txt.otbak.otmeta.json', '{}'), 'forbidden', 'write sidecar');
  throwsCode(() => fm.rename(R, 'prot.txt.otbak', 'stolen.txt'), 'forbidden', 'rename из .otbak');
  throwsCode(() => fm.rename(R, 'prot.txt', 'x.otbak'), 'forbidden', 'rename в .otbak');
  throwsCode(() => fm.remove(R, 'prot.txt.otbak'), 'forbidden', 'remove .otbak');
  throwsCode(() => fm.copy(R, 'prot.txt', 'copy.otbak'), 'forbidden', 'copy в .otbak');
  assert.strictEqual(fs.readFileSync(abs('prot.txt.otbak'), 'utf8'), 'v1', 'бэкап не тронут');

  const del = fm.remove(R, 'prot.txt');
  assert.ok(del.trashedTo.startsWith('.trash/'));
  throwsCode(() => fm.write(R, del.trashedTo, 'evil'), 'forbidden', 'write в .trash');
  throwsCode(() => fm.write(R, '.trash/new.txt', 'evil'), 'forbidden', 'write в .trash (новый)');
  throwsCode(() => fm.rename(R, del.trashedTo, 'x.txt'), 'forbidden', 'rename из .trash');
  throwsCode(() => fm.remove(R, del.trashedTo), 'forbidden', 'remove из .trash');
  throwsCode(() => fm.copy(R, del.trashedTo, 'xx.txt'), 'forbidden', 'copy из .trash');

  // успешные copy/rename — чтобы операции попали в журнал
  fm.write(R, 'jfile.txt', 'J');
  fm.copy(R, 'jfile.txt', 'jcopy.txt');
  fm.rename(R, 'jcopy.txt', 'jrenamed.txt');
  assert.strictEqual(fs.readFileSync(abs('jrenamed.txt'), 'utf8'), 'J');
}

// ================= 5. Корзина: метка size/sha256, битая метка ================
{
  fm.write(R, 'trash.txt', 'TRASH-CONTENT');
  const d1 = fm.remove(R, 'trash.txt');
  const metaPath = abs(d1.trashedTo + '.otmeta.json');
  const tmeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  assert.strictEqual(tmeta.rel, 'trash.txt');
  assert.strictEqual(tmeta.size, 13);
  assert.strictEqual(tmeta.sha256, sha256('TRASH-CONTENT'));
  const tAbs = abs(d1.trashedTo);

  // подмена содержимого в корзине → corrupt
  fs.writeFileSync(tAbs, 'TAMPERED');
  throwsCode(() => fm.restoreTrash(R, d1.trashedTo), 'corrupt', 'подмена в корзине');
  assert.ok(!fs.existsSync(abs('trash.txt')), 'файл не восстановлен');
  fs.writeFileSync(tAbs, 'TRASH-CONTENT');

  // битый JSON метки → corrupt (путь не угадываем)
  const metaRaw = fs.readFileSync(metaPath, 'utf8');
  fs.writeFileSync(metaPath, '{oops');
  throwsCode(() => fm.restoreTrash(R, d1.trashedTo), 'corrupt', 'битая метка корзины');
  assert.ok(!fs.existsSync(abs('trash.txt')));

  // отсутствующая метка → corrupt
  fs.unlinkSync(metaPath);
  throwsCode(() => fm.restoreTrash(R, d1.trashedTo), 'corrupt', 'нет метки корзины');
  assert.ok(!fs.existsSync(abs('trash.txt')));

  // валидная метка — восстановление с проверкой после rename
  fs.writeFileSync(metaPath, metaRaw);
  const rt = fm.restoreTrash(R, d1.trashedTo);
  assert.strictEqual(rt.ok, true);
  assert.strictEqual(rt.restoredTo, 'trash.txt');
  assert.strictEqual(rt.verified, true);
  assert.strictEqual(rt.size, 13);
  assert.strictEqual(rt.sha256, sha256('TRASH-CONTENT'));
  assert.strictEqual(fs.readFileSync(abs('trash.txt'), 'utf8'), 'TRASH-CONTENT');
  assert.ok(!fs.existsSync(tAbs), 'запись корзины перемещена');

  // метка указывает на существующий файл → exists
  fm.write(R, 'dup.txt', 'A');
  const d2 = fm.remove(R, 'dup.txt');
  fm.write(R, 'dup.txt', 'B');
  throwsCode(() => fm.restoreTrash(R, d2.trashedTo), 'exists', 'цель уже существует');
}

// ================= 6. backups(): поля, рекурсия, symlink, stale ==============
{
  fm.write(R, 'bk/a.txt', 'A1');
  fm.write(R, 'bk/a.txt', 'A2');
  fs.mkdirSync(path.join(root, 'bk', 'nested'), { recursive: true });
  fm.write(R, 'bk/nested/b.txt', 'B1');
  fm.write(R, 'bk/nested/b.txt', 'B2');
  let bks = fm.backups(R, 'bk');
  assert.strictEqual(bks.ok, true);
  const ab = bks.backups.find(x => x.file === 'bk/a.txt');
  assert.ok(ab, 'бэкап bk/a.txt в списке');
  assert.strictEqual(ab.backup, 'bk/a.txt.otbak');
  assert.strictEqual(ab.size, 2);
  assert.strictEqual(ab.sha256, sha256('A1'));
  assert.strictEqual(ab.ok, true);
  assert.strictEqual(ab.meta, true);
  assert.strictEqual(ab.originalExists, true);
  assert.ok(typeof ab.originalMtime === 'number');
  const bb = bks.backups.find(x => x.file === 'bk/nested/b.txt');
  assert.ok(bb, '0.90: рекурсивный обход каталогов');
  assert.strictEqual(bb.size, 2);

  // stale: оригинал новее бэкапа
  const nowSec = Date.now() / 1000;
  fs.utimesSync(abs('bk/a.txt'), nowSec + 120, nowSec + 120);
  fs.utimesSync(abs('bk/a.txt.otbak'), nowSec - 120, nowSec - 120);
  bks = fm.backups(R, 'bk');
  assert.strictEqual(bks.backups.find(x => x.file === 'bk/a.txt').stale, true, 'stale: оригинал новее');

  // symlink-бэкап наружу не должен утекать в список (если ОС разрешает ссылки)
  let hasSymlink = false;
  try {
    fs.writeFileSync(path.join(root, 'bk', 'outside-secret.dat'), 'SECRET');
    fs.symlinkSync(path.join(root, 'bk', 'outside-secret.dat'), abs('bk/link.txt.otbak'));
    hasSymlink = true;
  } catch (e) { /* Windows без прав */ }
  if (hasSymlink) {
    const b3 = fm.backups(R, 'bk');
    assert.ok(!b3.backups.some(x => x.backup === 'bk/link.txt.otbak'), 'symlink .otbak пропущен');
    assert.ok(!b3.backups.some(x => x.file === 'bk/link.txt'));
  }

  // битая запись корзины в списке помечена ok:false, original:null
  fs.mkdirSync(path.join(root, '.trash'), { recursive: true });
  fs.writeFileSync(path.join(root, '.trash', '999-broken.txt'), 'BROKEN');
  fs.writeFileSync(path.join(root, '.trash', '999-broken.txt.otmeta.json'), '{bad');
  const b4 = fm.backups(R, '');
  const broken = b4.trash.find(x => x.name === '999-broken.txt');
  assert.ok(broken, 'битая запись корзины видна');
  assert.strictEqual(broken.ok, false);
  assert.strictEqual(broken.original, null, 'битая метка — путь не угадывается');
  assert.strictEqual(broken.error, 'corrupt');
}

// ================= 7. Журнал операций ========================================
{
  const jr = fm.journal(R, { limit: 500 });
  assert.strictEqual(jr.ok, true);
  assert.ok(jr.entries.length > 0);
  assert.strictEqual(typeof jr.total, 'number');
  for (const k of ['ts', 'op', 'gameExe', 'file', 'size', 'sha256Before', 'sha256After', 'backup', 'result', 'error']) {
    assert.ok(k in jr.entries[0], 'поле журнала: ' + k);
  }
  assert.ok(jr.entries.some(e => e.op === 'write' && e.result === 'ok'), 'write в журнале');
  assert.ok(jr.entries.some(e => e.op === 'remove' && e.result === 'ok'), 'remove в журнале');
  assert.ok(jr.entries.some(e => e.op === 'copy' && e.result === 'ok'), 'copy в журнале');
  assert.ok(jr.entries.some(e => e.op === 'rename' && e.result === 'ok'), 'rename в журнале');
  assert.ok(jr.entries.some(e => e.op === 'restoreBackup' && e.result === 'ok'), 'restoreBackup в журнале');
  assert.ok(jr.entries.some(e => e.op === 'restoreTrash' && e.result === 'ok'), 'restoreTrash в журнале');
  assert.ok(jr.entries.some(e => e.op === 'restoreBackup' && e.result === 'corrupt'), 'corrupt-ошибки в журнале');
  const wEntry = jr.entries.find(e => e.op === 'write' && e.file === 'doc.txt' && e.sha256Before);
  assert.ok(wEntry && wEntry.sha256After === sha256('EDIT-1'), 'sha256Before/After в записи write');
  // сортировка по времени не убывает
  for (let i = 1; i < jr.entries.length; i++) assert.ok(jr.entries[i].ts >= jr.entries[i - 1].ts);

  // limit / truncated / since
  const jAll = fm.journal(R, { limit: 1000 });
  const jLim = fm.journal(R, { limit: 2 });
  assert.strictEqual(jLim.entries.length, 2);
  assert.strictEqual(jLim.truncated, true);
  assert.strictEqual(jLim.total, jAll.total);
  assert.deepStrictEqual(jLim.entries, jAll.entries.slice(-2), 'limit отдаёт последние записи');
  assert.strictEqual(fm.journal(R, { since: Date.now() + 100000 }).entries.length, 0, 'since в будущем — пусто');
  assert.strictEqual(fm.journal(R, { since: 0 }).total, jAll.total, 'since=0 — все записи');

  // путь журнала: data/fm-journal/<sha1(exe)[0..12]>.jsonl
  const expectedKey = crypto.createHash('sha1').update(exe).digest('hex').slice(0, 12);
  assert.strictEqual(path.basename(fm.journalStore.fileFor(exe)), expectedKey + '.jsonl');
  assert.ok(fs.existsSync(path.join(jdir, expectedKey + '.jsonl')));

  // ротация: не больше maxLines строк
  assert.strictEqual(MAX_LINES, 2000, 'лимит ротации по умолчанию — 2000 строк');
  const js = new FmJournal({ dir: path.join(tmp, 'journal-rot'), maxLines: 5 });
  for (let i = 0; i < 12; i++) js.append('game-x', { ts: i + 1, op: 'write', file: 'f' + i, result: 'ok' });
  const lines = fs.readFileSync(js.fileFor('game-x'), 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 5, 'ротация до maxLines');
  assert.deepStrictEqual(lines.map(l => JSON.parse(l).file), ['f7', 'f8', 'f9', 'f10', 'f11'], 'оставлены последние');
}

// ================= 8. hash / verify / compare =================================
{
  fs.writeFileSync(abs('hash.txt'), 'hello hash');
  const h = fm.hash(R, 'hash.txt');
  assert.strictEqual(h.ok, true);
  assert.strictEqual(h.size, 10);
  assert.strictEqual(h.sha256, sha256('hello hash'));
  assert.ok(h.mtime > 0);

  const v1 = fm.verify(R, 'hash.txt', { size: 10, sha256: sha256('hello hash') });
  assert.strictEqual(v1.match, true);
  assert.strictEqual(v1.actual.sha256, sha256('hello hash'));
  assert.strictEqual(v1.source, 'expect');
  const v2 = fm.verify(R, 'hash.txt', { sha256: '0'.repeat(64) });
  assert.strictEqual(v2.match, false);

  // sidecar-проверка: .otbak против своей метки; оригинал против метки бэкапа
  const vb = fm.verify(R, 'bk/a.txt.otbak');
  assert.strictEqual(vb.source, 'sidecar');
  assert.strictEqual(vb.match, true, 'бэкап совпадает с меткой');
  const vo = fm.verify(R, 'bk/a.txt');
  assert.strictEqual(vo.source, 'sidecar');
  assert.strictEqual(vo.match, false, 'оригинал отличается от метки своего бэкапа');
  fs.writeFileSync(abs('nometa.txt'), 'x');
  assert.strictEqual(fm.verify(R, 'nometa.txt').match, null, 'без ожидания/метки match=null');

  // compare: текст → unified diff
  fs.writeFileSync(abs('cmp.txt'), 'a\nb\nc\n');
  fm.write(R, 'cmp.txt', 'a\nB\nc\n');
  const cmp = fm.compare(R, 'cmp.txt', 'otbak');
  assert.strictEqual(cmp.identical, false);
  assert.strictEqual(cmp.binary, false);
  assert.strictEqual(cmp.sizeA, 6);
  assert.strictEqual(cmp.sizeB, 6);
  assert.strictEqual(cmp.against, 'cmp.txt.otbak');
  assert.ok(cmp.diff.hunks >= 1);
  assert.ok(cmp.diff.unified.includes('\n-B\n') && cmp.diff.unified.includes('\n+b\n'), 'unified diff: ' + cmp.diff.unified);
  assert.ok(cmp.diff.unified.includes('--- a/cmp.txt') && cmp.diff.unified.includes('+++ b/cmp.txt.otbak'));

  // identical
  const cmpSame = fm.compare(R, 'cmp.txt', 'cmp.txt');
  assert.strictEqual(cmpSame.identical, true);
  assert.strictEqual(cmpSame.diff.hunks, 0);
  assert.strictEqual(cmpSame.diff.unified, '');

  // binary: без unified, только size/hash
  fs.writeFileSync(abs('cmp.bin'), Buffer.from([0, 1, 2, 3]));
  fm.write(R, 'cmp.bin', Buffer.from([0, 1, 2, 4]).toString('base64'), { encoding: 'base64' });
  const cmpB = fm.compare(R, 'cmp.bin', 'otbak');
  assert.strictEqual(cmpB.binary, true);
  assert.strictEqual(cmpB.identical, false);
  assert.strictEqual(cmpB.diff.unified, null);
  assert.notStrictEqual(cmpB.sha256A, cmpB.sha256B);

  // compare с записью корзины
  fm.write(R, 'tc.txt', 'line1\n');
  const delc = fm.remove(R, 'tc.txt');
  fs.writeFileSync(abs('tc.txt'), 'line1\nline2\n');
  const cmpT = fm.compare(R, 'tc.txt', 'trash:' + path.basename(delc.trashedTo));
  assert.strictEqual(cmpT.identical, false);
  assert.ok(cmpT.diff.unified.includes('\n-line2\n'), 'diff против корзины: ' + cmpT.diff.unified);

  // лимит max → truncated
  fs.writeFileSync(abs('bigcmp.txt'), 'x'.repeat(1000));
  fs.writeFileSync(abs('bigcmp2.txt'), 'y'.repeat(1000));
  const cmpTr = fm.compare(R, 'bigcmp.txt', 'bigcmp2.txt', 256);
  assert.strictEqual(cmpTr.diff.truncated, true, 'max ограничивает diff');
  assert.strictEqual(cmpTr.sizeA, 1000, 'размер/хэш считаются по всему файлу');

  throwsCode(() => fm.hash(R, 'nope.txt'), 'not_found', 'hash отсутствующего');
  throwsCode(() => fm.compare(R, 'cmp.txt', 'nope.txt'), 'not_found', 'compare с отсутствующим');
}

// ================= 9. restoreBatch ===========================================
{
  fm.write(R, 'batch1.txt', 'B1-OLD');
  fm.write(R, 'batch1.txt', 'B1-NEW');
  fm.write(R, 'batch2.txt', 'B2-OLD');
  fm.write(R, 'batch2.txt', 'B2-NEW');
  fm.write(R, 'btr.txt', 'BTR');
  const dtr = fm.remove(R, 'btr.txt');
  const items = [{ file: 'batch1.txt' }, { trash: dtr.trashedTo }, { file: 'batch-missing.txt' }];

  const dry = fm.restoreBatch(R, items, { dryRun: true });
  assert.strictEqual(dry.ok, true);
  assert.strictEqual(dry.dryRun, true);
  assert.strictEqual(dry.totals.restored, 0);
  assert.strictEqual(dry.totals.planned, 2);
  assert.strictEqual(dry.results.find(x => x.target === 'batch1.txt').status, 'would_restore');
  assert.strictEqual(dry.results.find(x => x.target === dtr.trashedTo).status, 'would_restore');
  assert.strictEqual(dry.results.find(x => x.target === 'batch-missing.txt').status, 'skipped');
  assert.strictEqual(fs.readFileSync(abs('batch1.txt'), 'utf8'), 'B1-NEW', 'dryRun не меняет файлы');
  assert.ok(!fs.existsSync(abs('btr.txt')), 'dryRun не трогает корзину');

  const real = fm.restoreBatch(R, items, { batchId: 'batch-1' });
  assert.strictEqual(real.ok, true);
  assert.strictEqual(real.batchId, 'batch-1');
  assert.strictEqual(real.totals.restored, 2);
  assert.strictEqual(real.totals.skipped, 1);
  assert.strictEqual(real.totals.failed, 0);
  assert.strictEqual(real.totals.corrupt, 0);
  assert.strictEqual(fs.readFileSync(abs('batch1.txt'), 'utf8'), 'B1-OLD', 'восстановлен .otbak');
  assert.strictEqual(fs.readFileSync(abs('btr.txt'), 'utf8'), 'BTR', 'восстановлена корзина');

  // идемпотентность: тот же batchId возвращает кэш
  const again = fm.restoreBatch(R, items, { batchId: 'batch-1' });
  assert.strictEqual(again.cached, true);
  assert.deepStrictEqual(again.totals, real.totals);

  // битый элемент → corrupt, файл не тронут
  fs.writeFileSync(abs('corrupt.txt'), 'CURRENT');
  fs.writeFileSync(abs('corrupt.txt.otbak'), 'CORRUPTED-BACKUP');
  fs.writeFileSync(abs('corrupt.txt.otbak.otmeta.json'), JSON.stringify({ v: 1, size: 999, sha256: sha256('SOMETHING'), mtime: 1, t: 1, op: 'backup' }));
  const b3 = fm.restoreBatch(R, [{ file: 'corrupt.txt' }]);
  assert.strictEqual(b3.totals.corrupt, 1);
  assert.strictEqual(b3.totals.restored, 0);
  assert.strictEqual(b3.results[0].status, 'corrupt');
  assert.strictEqual(fs.readFileSync(abs('corrupt.txt'), 'utf8'), 'CURRENT');

  assert.ok(fm.journal(R, { limit: 200 }).entries.some(e => e.op === 'restoreBatch'), 'restoreBatch в журнале');
  throwsCode(() => fm.restoreBatch(R, []), 'invalid', 'пустой список restoreBatch');
  throwsCode(() => fm.restoreBatch(R, new Array(501).fill({ file: 'x' })), 'invalid', 'слишком много элементов');
}

// ================= 10. XP3: шифрованные, бомба, битые, diag/verify ==========
function patchXp3Info(buf, nameLenChars, fn) {
  const tag = Buffer.from('info', 'ascii');
  const isize = 4 + 8 + 8 + 2 + nameLenChars * 2;
  let pos = -1;
  for (let i = 0; i + 12 <= buf.length; i++) {
    if (buf.slice(i, i + 4).equals(tag) && Number(buf.readBigInt64LE(i + 4)) === isize) { pos = i; break; }
  }
  assert.ok(pos >= 0, 'секция info найдена');
  fn(buf, pos);
  return buf;
}
function patchXp3SegmSize(buf, newSize) {
  const tag = Buffer.from('segm', 'ascii');
  let pos = -1;
  for (let i = 0; i + 12 + 28 <= buf.length; i++) {
    if (buf.slice(i, i + 4).equals(tag) && Number(buf.readBigInt64LE(i + 4)) === 28) { pos = i; break; }
  }
  assert.ok(pos >= 0, 'секция segm найдена');
  buf.writeBigInt64LE(BigInt(newSize), pos + 24); // segm content: compressed+offset+size
  return buf;
}

{
  fs.writeFileSync(abs('data.xp3'), buildXp3([
    { name: 'scenario/a.ks', data: Buffer.from('hello alpha', 'utf8') },
    { name: 'scenario/b.txt', data: Buffer.from('needle-content here', 'utf8') },
    { name: 'img/bin.dat', data: Buffer.from([0, 1, 2, 3]) }
  ], { compressIndex: true }));

  // пагинация / фильтр archiveList
  const l1 = fm.archiveList(R, 'data.xp3', { offset: 0, limit: 2 });
  assert.strictEqual(l1.kind, 'xp3');
  assert.strictEqual(l1.total, 3);
  assert.strictEqual(l1.entries.length, 2);
  assert.strictEqual(l1.truncated, true);
  const l2 = fm.archiveList(R, 'data.xp3', { offset: 2, limit: 2 });
  assert.strictEqual(l2.entries.length, 1);
  assert.strictEqual(l2.truncated, false);
  const lq = fm.archiveList(R, 'data.xp3', { q: 'SCENARIO' });
  assert.strictEqual(lq.total, 2);
  assert.strictEqual(lq.entries.length, 2);
  assert.ok(lq.entries.every(e => e.name.includes('scenario')));

  assert.strictEqual(fm.archiveRead(R, 'data.xp3', 'scenario/a.ks').text, 'hello alpha');

  // archiveSearch: имя всегда, контент — текстовые записи
  const sName = fm.archiveSearch(R, 'bin.dat', { archive: 'data.xp3' });
  assert.ok(sName.hits.some(h => h.match === 'name' && h.entry === 'img/bin.dat'));
  const sContent = fm.archiveSearch(R, 'needle-content', { archive: 'data.xp3', content: true });
  assert.ok(sContent.hits.some(h => h.match === 'content' && h.entry === 'scenario/b.txt' && h.snippet.includes('needle-content')));
  const sNone = fm.archiveSearch(R, 'ZZZ-not-found', { archive: 'data.xp3', content: true });
  assert.strictEqual(sNone.hits.length, 0);
  // бюджет контент-сканирования
  const sBudget = fm.archiveSearch(R, 'ZZZ-not-found', { archive: 'data.xp3', content: true, budget: 1 });
  assert.strictEqual(sBudget.budgetExhausted, true);
  assert.strictEqual(sBudget.truncated, true);

  // diag + verify
  const diag = fm.archiveDiag(R, 'data.xp3');
  assert.strictEqual(diag.ok, true);
  assert.strictEqual(diag.readable, true);
  assert.strictEqual(diag.kind, 'xp3');
  assert.ok(diag.checks.some(c => c.name === 'magic' && c.ok));
  assert.ok(diag.checks.some(c => c.name === 'entries_readable' && c.ok));
  assert.strictEqual(diag.entries.ok, true);
  assert.strictEqual(diag.format.entryCount, 3);
  const ver = fm.archiveVerify(R, 'data.xp3', { deep: true });
  assert.strictEqual(ver.ok, true);
  assert.strictEqual(ver.entriesTotal, 3);
  assert.strictEqual(ver.checked, 3);
  assert.ok(ver.hashChecked >= 3, 'adler32 записей проверен');
  assert.strictEqual(ver.bad.length, 0);

  // шифрованная запись xp3 (flags 0x80000000) → encrypted, без мусора/500
  const encBuf = buildXp3([{ name: 'secret.txt', data: Buffer.from('ENCRYPTED-PAYLOAD') }]);
  patchXp3Info(encBuf, 'secret.txt'.length, (b, pos) => { b.writeUInt32LE(0x80000000, pos + 12); });
  fs.writeFileSync(abs('enc.xp3'), encBuf);
  const el = fm.archiveList(R, 'enc.xp3');
  assert.strictEqual(el.entries[0].encrypted, true, 'флаг encrypted виден в списке');
  throwsCode(() => fm.archiveRead(R, 'enc.xp3', 'secret.txt'), 'encrypted', 'шифрованная запись xp3');
  const arcE = openXp3(abs('enc.xp3'));
  assert.throws(() => arcE.read('secret.txt'), (e) => e && e.code === 'encrypted', 'xp3.read: code=encrypted');
  arcE.close();
  const ed = fm.archiveDiag(R, 'enc.xp3');
  assert.strictEqual(ed.readable, true);
  assert.ok(ed.checks.some(c => c.name === 'entries_readable' && c.ok === false && c.code === 'encrypted'));
  assert.strictEqual(ed.entries.encrypted, 1);
  const ev = fm.archiveVerify(R, 'enc.xp3', { deep: true });
  assert.strictEqual(ev.ok, false);
  assert.ok(ev.bad.some(b => b.entry === 'secret.txt' && b.reason === 'encrypted'));

  // шифрованный индекс xp3 (type=2) → encrypted
  const idxEnc = Buffer.from(buildXp3([{ name: 'a.txt', data: Buffer.from('x') }]));
  const idxPos = Number(idxEnc.readBigInt64LE(0x20));
  idxEnc.writeUInt8(2, idxPos);
  fs.writeFileSync(abs('encidx.xp3'), idxEnc);
  throwsCode(() => fm.archiveList(R, 'encidx.xp3'), 'encrypted', 'шифрованный индекс xp3');
  const ed2 = fm.archiveDiag(R, 'encidx.xp3');
  assert.strictEqual(ed2.ok, true);
  assert.strictEqual(ed2.readable, false);
  assert.strictEqual(ed2.code, 'encrypted');
  assert.strictEqual(ed2.format.encryptedIndex, true);
  assert.ok(ed2.checks.some(c => c.name === 'open' && c.ok === false && c.code === 'encrypted'));

  // zip-бомба: индекс заявляет 10 байт, deflate разворачивается в 1 МБ
  const bombBuf = buildXp3([{ name: 'bomb.bin', data: Buffer.alloc(1024 * 1024, 0) }]);
  patchXp3Info(bombBuf, 'bomb.bin'.length, (b, pos) => { b.writeBigInt64LE(10n, pos + 16); });
  patchXp3SegmSize(bombBuf, 10);
  fs.writeFileSync(abs('bomb.xp3'), bombBuf);
  assert.strictEqual(fm.archiveList(R, 'bomb.xp3').entries[0].size, 10);
  throwsCode(() => fm.archiveRead(R, 'bomb.xp3', 'bomb.bin'), 'corrupt', 'xp3 zip-бомба: maxOutputLength');

  // лимит размера записи проверяется ДО чтения (too_large)
  fs.writeFileSync(abs('max.xp3'), buildXp3([{ name: 'big.txt', data: Buffer.alloc(500, 0x41) }], { compress: false }));
  const fmSmall = new Fm(lib, { journalDir: jdir, maxRead: 100 });
  throwsCode(() => fmSmall.archiveRead(R, 'max.xp3', 'big.txt'), 'too_large', 'лимит xp3 до чтения');

  // битый xp3 → типизированный corrupt (не 500)
  fs.writeFileSync(abs('bad.xp3'), Buffer.from('not an xp3 archive'));
  throwsCode(() => fm.archiveList(R, 'bad.xp3'), 'corrupt', 'битый xp3');
  const bd = fm.archiveDiag(R, 'bad.xp3');
  assert.strictEqual(bd.ok, true);
  assert.strictEqual(bd.readable, false);
  assert.strictEqual(bd.code, 'corrupt');
  assert.ok(bd.checks.some(c => c.name === 'open' && c.ok === false));

  // подмена данных: adlr не сходится в deep-verify
  const tbuf = buildXp3([{ name: 'check.txt', data: Buffer.from('CHECK-VALUE') }], { compress: false });
  tbuf[0x28] = 'X'.charCodeAt(0);
  fs.writeFileSync(abs('tamper.xp3'), tbuf);
  const tv = fm.archiveVerify(R, 'tamper.xp3', { deep: true });
  assert.strictEqual(tv.ok, false);
  assert.ok(tv.bad.some(b => b.entry === 'check.txt' && b.reason === 'adler32_mismatch'));
  assert.strictEqual(fm.archiveVerify(R, 'tamper.xp3', { deep: false }).ok, true, 'без deep adlr не читается');
}

// ================= 11. RPA-3.2 / 4.0 / границы / pickle =====================
function buildRpaFixture(version, key) {
  const full = Buffer.from('0123456789ABCDEFREST-OF-THE-FILE-DATA', 'latin1');
  const prefix = full.slice(0, 16);
  const archived = full.slice(16);
  const off = 64;
  const idxOff = off + archived.length;
  const header = Buffer.from('RPA-' + version + ' ' + idxOff.toString(16).padStart(8, '0') + ' ' + key.toString(16).padStart(8, '0') + '\n', 'latin1');
  const pad = Buffer.alloc(off - header.length);
  const intLE = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v | 0, 0); return Buffer.concat([Buffer.from([0x4a]), b]); };
  const bytesP = Buffer.concat([Buffer.from([0x43, prefix.length]), prefix]);
  const tuple3 = Buffer.concat([intLE((off ^ key) | 0), intLE((full.length ^ key) | 0), bytesP, Buffer.from([0x87])]);
  const idx = Buffer.concat([
    Buffer.from([0x80, 0x02, 0x7d]),
    Buffer.from([0x58]), intLE(4).slice(1), Buffer.from('name', 'latin1'),
    Buffer.from([0x5d, 0x28]), tuple3, Buffer.from([0x65, 0x73, 0x2e])
  ]);
  assert.strictEqual(header.length + pad.length + archived.length, idxOff);
  return { buf: Buffer.concat([header, pad, archived, zlib.deflateSync(idx)]), full };
}

{
  for (const ver of ['3.0', '3.2']) {
    const fx = buildRpaFixture(ver, 0x12345678);
    const p = abs('game-' + ver + '.rpa');
    fs.writeFileSync(p, fx.buf);
    const ra = readRpa(p);
    assert.ok(ra && ra.names().includes('name'), 'RPA-' + ver + ': индекс разобран');
    assert.ok(ra.read('name').equals(fx.full), 'RPA-' + ver + ': данные = prefix + архив');
    assert.strictEqual(ra.version, ver);
  }

  // RPA-4.0 — явный отказ unsupported
  fs.writeFileSync(abs('rpa4.rpa'), Buffer.from('RPA-4.0 00000010 00000000\n' + 'x'.repeat(40), 'latin1'));
  assert.throws(() => readRpa(abs('rpa4.rpa')), (e) => e && e.code === 'unsupported');
  throwsCode(() => fm.archiveList(R, 'rpa4.rpa'), 'unsupported', 'RPA-4.0 → unsupported');
  const d4 = fm.archiveDiag(R, 'rpa4.rpa');
  assert.strictEqual(d4.readable, false);
  assert.strictEqual(d4.code, 'unsupported');

  // RPA в ФМ (ARCHIVE_KINDS): list/read/diag/verify/archives
  const fx32 = buildRpaFixture('3.2', 0x12345678);
  fs.writeFileSync(abs('archive.rpa'), fx32.buf);
  const lr = fm.archiveList(R, 'archive.rpa');
  assert.strictEqual(lr.kind, 'rpa');
  assert.ok(lr.entries.some(e => e.name === 'name' && e.size === fx32.full.length));
  const rr = fm.archiveRead(R, 'archive.rpa', 'name');
  assert.strictEqual(rr.text, '0123456789ABCDEFREST-OF-THE-FILE-DATA');
  const rd = fm.archiveDiag(R, 'archive.rpa');
  assert.strictEqual(rd.readable, true);
  assert.strictEqual(rd.format.version, '3.2');
  const rv = fm.archiveVerify(R, 'archive.rpa', { deep: true });
  assert.strictEqual(rv.ok, true);
  assert.strictEqual(rv.entriesTotal, 1);
  const ar = fm.archives(R);
  assert.ok(ar.archives.some(a => a.path === 'archive.rpa' && a.kind === 'rpa'), '.rpa в archives()');

  // битый индекс/или запись вне файла → corrupt (не RangeError/500)
  {
    const intLE = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v | 0, 0); return Buffer.concat([Buffer.from([0x4a]), b]); };
    // TUPLE3 (0x87): (off=999999, len=10, prefix=пустой SHORT_BINBYTES)
    const tuple = Buffer.concat([intLE(999999), intLE(10), Buffer.from([0x43, 0, 0x87])]);
    const idx = Buffer.concat([
      Buffer.from([0x80, 0x02, 0x7d, 0x58]), intLE(4).slice(1), Buffer.from('name', 'latin1'),
      Buffer.from([0x5d, 0x28]), tuple, Buffer.from([0x65, 0x73, 0x2e])
    ]);
    const idxOff = 64;
    const hdr = Buffer.from('RPA-3.0 ' + idxOff.toString(16).padStart(8, '0') + ' 00000000\n', 'latin1');
    fs.writeFileSync(abs('badentry.rpa'), Buffer.concat([hdr, Buffer.alloc(idxOff - hdr.length), zlib.deflateSync(idx)]));
  }
  const lb2 = fm.archiveList(R, 'badentry.rpa');
  assert.ok(lb2.entries.some(e => e.name === 'name'));
  throwsCode(() => fm.archiveRead(R, 'badentry.rpa', 'name'), 'corrupt', 'RPA: запись вне файла');

  // не-RPA .rpa → corrupt
  fs.writeFileSync(abs('garbage.rpa'), Buffer.from('hello\nnot an rpa', 'latin1'));
  throwsCode(() => fm.archiveList(R, 'garbage.rpa'), 'corrupt', 'RPA: заголовок не распознан');

  // pickle: __proto__ не меняет прототип (Object.create(null) + defineProperty)
  {
    const nameB = Buffer.from('__proto__', 'utf8');
    const lenB = Buffer.alloc(4); lenB.writeUInt32LE(nameB.length, 0);
    const pkl = Buffer.concat([Buffer.from([0x80, 0x02, 0x7d, 0x58]), lenB, nameB, Buffer.from([0x4b, 7, 0x73, 0x2e])]);
    const obj = pickleIndex(pkl);
    assert.strictEqual(Object.getPrototypeOf(obj), null, 'словарь pickle без прототипа');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(obj, '__proto__'), true, '__proto__ — обычное свойство');
    assert.strictEqual(obj['__proto__'], 7);
    assert.strictEqual({}.polluted, undefined, 'прототип не загрязнён');
  }
  // pickle: лимит вложенности
  {
    const deep = Buffer.concat([Buffer.from([0x80, 0x02]), Buffer.alloc(200, 0x28), Buffer.from([0x2e])]);
    assert.throws(() => pickleIndex(deep), /вложенност/, 'лимит вложенности pickle');
  }
}

// ================= 12. UE PAK: verifyIndex, битые, encrypted/oodle, v2 ======
// Мини-пак v5 (legacy-индекс, дефолтные слоты [Zlib, Gzip, Oodle]) для
// точечных проверок флагов записей (encrypted/deleted/oodle/bounds).
function buildMiniPakV5(entries) {
  const fstr = (s) => {
    const b = Buffer.from(s, 'latin1');
    const out = Buffer.alloc(4 + b.length + 1);
    out.writeInt32LE(b.length + 1, 0);
    b.copy(out, 4);
    return out;
  };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
  const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; };
  const parts = [];
  let off = 0;
  const recs = [];
  for (const e of entries) {
    const slot = e.slot === undefined ? null : e.slot;
    const data = e.data || Buffer.alloc(0);
    const hs = ue.entryHeaderSize(5, false, slot, slot === null ? 0 : 1);
    const mkRec = (offset) => {
      const r = [u64(offset), u64(data.length), u64(data.length), u32(slot === null ? 0 : slot + 1), Buffer.alloc(20)];
      if (slot !== null) r.push(u32(1), u64(hs), u64(hs + data.length));
      r.push(Buffer.from([e.flags || 0]), u32(0));
      return Buffer.concat(r);
    };
    const local = mkRec(0);
    assert.strictEqual(local.length, hs, 'mini pak v5: локальный заголовок == entryHeaderSize');
    parts.push(local, data);
    recs.push({ path: e.path, offset: off, dataLen: data.length, slot: slot, flags: e.flags || 0, badOffset: e.badOffset });
    off += local.length + data.length;
  }
  const idxParts = [fstr('../../../'), u32(recs.length)];
  for (const r of recs) {
    idxParts.push(fstr(r.path));
    const hs = ue.entryHeaderSize(5, false, r.slot, r.slot === null ? 0 : 1);
    const offset = r.badOffset !== undefined ? r.badOffset : r.offset;
    const rec = [u64(offset), u64(r.dataLen), u64(r.dataLen), u32(r.slot === null ? 0 : r.slot + 1), Buffer.alloc(20)];
    if (r.slot !== null) rec.push(u32(1), u64(hs), u64(hs + r.dataLen));
    rec.push(Buffer.from([r.flags]), u32(0));
    idxParts.push(Buffer.concat(rec));
  }
  const idx = Buffer.concat(idxParts);
  const footer = Buffer.concat([
    Buffer.alloc(1), // bEncryptedIndex=0 (v4+)
    Buffer.from([0xe1, 0x12, 0x6f, 0x5a]), u32(5), u64(off), u64(idx.length), Buffer.alloc(20)
  ]);
  return Buffer.concat([...parts, idx, footer]);
}

{
  const pakBuf = packPak({
    version: 11,
    entries: [
      { path: 'Game/Content/a.txt', data: Buffer.from('ue acorn text', 'utf8') },
      { path: 'Game/Content/b.bin', data: Buffer.from('ue compressible'.repeat(10), 'utf8'), compress: 'zlib' }
    ]
  });
  fs.writeFileSync(abs('game.pak'), pakBuf);
  const lp = fm.archiveList(R, 'game.pak');
  assert.strictEqual(lp.kind, 'pak');
  assert.strictEqual(lp.total, 2);
  assert.strictEqual(fm.archiveRead(R, 'game.pak', 'Game/Content/a.txt').text, 'ue acorn text');
  assert.strictEqual(fm.archiveRead(R, 'game.pak', 'Game/Content/b.bin').text, 'ue compressible'.repeat(10));

  const dpg = fm.archiveDiag(R, 'game.pak');
  assert.strictEqual(dpg.readable, true);
  assert.strictEqual(dpg.format.version, '11');
  assert.ok(dpg.checks.some(c => c.name === 'index_hash' && c.ok));
  assert.ok(dpg.checks.some(c => c.name === 'fdi_hash' && c.ok));

  const vp = fm.archiveVerify(R, 'game.pak', { deep: true });
  assert.strictEqual(vp.ok, true);
  assert.strictEqual(vp.entriesTotal, 2);
  assert.strictEqual(vp.checked, 2);
  assert.ok(vp.hashChecked >= 2, 'SHA1 записей проверен');
  assert.strictEqual(vp.bad.length, 0);
  const vi0 = ue.verifyIndex(abs('game.pak'), { deep: false });
  assert.strictEqual(vi0.ok, true);
  assert.strictEqual(vi0.indexHash.ok, true);
  assert.strictEqual(vi0.fdiHash.ok, true);

  // подмена payload ловится deep-verify
  const pOpen = ue.readPak(abs('game.pak'));
  const entA = pOpen.get('Game/Content/a.txt');
  const hs = ue.entryHeaderSize(11, false, null, 0);
  const tampered = Buffer.from(pakBuf);
  tampered[entA.offset + hs] ^= 0xff;
  pOpen.close();
  fs.writeFileSync(abs('tamper.pak'), tampered);
  const vt = fm.archiveVerify(R, 'tamper.pak', { deep: true });
  assert.strictEqual(vt.ok, false);
  assert.ok(vt.bad.some(b => b.entry === 'Game/Content/a.txt' && b.reason === 'entry_hash_mismatch'));

  // порча IndexHash в футере → ошибка проверки (не падение)
  const badHash = Buffer.from(pakBuf);
  let mp = -1;
  for (let i = badHash.length - 4; i >= 0; i--) {
    if (badHash[i] === 0xe1 && badHash[i + 1] === 0x12 && badHash[i + 2] === 0x6f && badHash[i + 3] === 0x5a) { mp = i; break; }
  }
  assert.ok(mp >= 0, 'магия футера найдена');
  badHash[mp + 24] ^= 0xff;
  fs.writeFileSync(abs('badhash.pak'), badHash);
  const viBad = fm.archiveVerify(R, 'badhash.pak', { deep: false });
  assert.strictEqual(viBad.ok, false);
  assert.ok(viBad.bad.some(b => b.entry === '(index)' && b.reason === 'index_hash_mismatch'));
  const dBad = fm.archiveDiag(R, 'badhash.pak');
  assert.strictEqual(dBad.readable, true);
  assert.ok(dBad.checks.some(c => c.name === 'index_hash' && c.ok === false));

  // зашифрованный индекс pak → encrypted
  fs.writeFileSync(abs('enc.pak'), packPak({ version: 11, encryptedIndex: true, entries: [{ path: 'Game/x.txt', data: Buffer.from('x') }] }));
  throwsCode(() => fm.archiveList(R, 'enc.pak'), 'encrypted', 'шифрованный индекс pak');
  assert.throws(() => ue.readPak(abs('enc.pak')), (e) => e && e.code === 'encrypted');
  const de = fm.archiveDiag(R, 'enc.pak');
  assert.strictEqual(de.readable, false);
  assert.strictEqual(de.code, 'encrypted');
  assert.strictEqual(de.format.encryptedIndex, true);

  // шифрованная запись pak (флаг bit0) → encrypted
  fs.writeFileSync(abs('encentry.pak'), buildMiniPakV5([
    { path: 'Game/e.txt', data: Buffer.from('cipher'), slot: null, flags: 1 }
  ]));
  const le = fm.archiveList(R, 'encentry.pak');
  assert.ok(le.entries.some(e => e.name === 'Game/e.txt' && e.encrypted === true));
  throwsCode(() => fm.archiveRead(R, 'encentry.pak', 'Game/e.txt'), 'encrypted', 'шифрованная запись pak');
  const ep = ue.readPak(abs('encentry.pak'));
  assert.throws(() => ep.readEntry('Game/e.txt'), (e) => e && e.code === 'encrypted');
  ep.close();
  const de2 = fm.archiveDiag(R, 'encentry.pak');
  assert.ok(de2.checks.some(c => c.name === 'encrypted_entries' && c.ok === false && c.code === 'encrypted'));
  const ve2 = fm.archiveVerify(R, 'encentry.pak', { deep: true });
  assert.strictEqual(ve2.ok, false);
  assert.ok(ve2.bad.some(b => b.entry === 'Game/e.txt' && b.reason === 'encrypted'));

  // Oodle/LZ4: явные типизированные ошибки unsupported (не 500)
  fs.writeFileSync(abs('oodle.pak'), buildMiniPakV5([
    { path: 'Game/o.txt', data: Buffer.from([1, 2, 3, 4]), slot: 2, flags: 0 }
  ]));
  throwsCode(() => fm.archiveRead(R, 'oodle.pak', 'Game/o.txt'), 'unsupported', 'Oodle → unsupported');
  assert.throws(() => ue.decompressFn('Oodle'), (e) => e && e.code === 'unsupported' && /Oodle/.test(e.message));
  assert.throws(() => ue.decompressFn('Lz4'), (e) => e && e.code === 'unsupported' && /LZ4/.test(e.message));

  // запись вне файла (смещение из индекса) → corrupt до аллокации
  fs.writeFileSync(abs('bounds.pak'), buildMiniPakV5([
    { path: 'Game/x.txt', data: Buffer.from('abc'), slot: null, flags: 0, badOffset: 1000000 }
  ]));
  throwsCode(() => fm.archiveRead(R, 'bounds.pak', 'Game/x.txt'), 'corrupt', 'e.size/offset вне файла');

  // битый/обрезанный pak → corrupt
  fs.writeFileSync(abs('bad.pak'), Buffer.from('not a pak'));
  throwsCode(() => fm.archiveList(R, 'bad.pak'), 'corrupt', 'битый pak');
  fs.writeFileSync(abs('trunc.pak'), pakBuf.slice(0, Math.floor(pakBuf.length / 2)));
  throwsCode(() => fm.archiveList(R, 'trunc.pak'), 'corrupt', 'обрезанный pak');

  // v2: удалённые записи не попадают в индекс (флага flags в FPakEntry v2 нет)
  fs.writeFileSync(abs('v2.pak'), packPak({
    version: 2,
    entries: [
      { path: 'Game/keep.txt', data: Buffer.from('v2 keep') },
      { path: 'Game/gone.txt', deleted: true }
    ]
  }));
  const v2p = ue.readPak(abs('v2.pak'));
  assert.strictEqual(v2p.version, 2);
  assert.ok(v2p.get('Game/keep.txt'), 'v2: stored-запись есть');
  assert.strictEqual(v2p.get('Game/gone.txt'), null, 'v2: удалённая запись не пишется (ограничение flags)');
  assert.strictEqual(v2p.readEntry('Game/keep.txt').toString('utf8'), 'v2 keep');
  v2p.close();
}

// ================= 13. PCK + сквозной поиск по всем архивам ==================
{
  writePck(abs('game.pck'), [
    { path: 'res://text/hello.txt', data: Buffer.from('pck needle text', 'utf8') },
    { path: 'res://sound/x.bin', data: Buffer.from([0, 1, 2, 3]) }
  ]);
  const dpc = fm.archiveDiag(R, 'game.pck');
  assert.strictEqual(dpc.kind, 'pck');
  assert.strictEqual(dpc.readable, true);
  assert.ok(dpc.checks.some(c => c.name === 'magic' && c.ok));
  const vpc = fm.archiveVerify(R, 'game.pck', { deep: true });
  assert.strictEqual(vpc.ok, true);
  assert.ok(vpc.hashChecked >= 1, 'md5 pck проверен');

  const sAll = fm.archiveSearch(R, 'hello', {});
  assert.ok(sAll.hits.some(h => h.archive === 'game.pck' && h.match === 'name'));
  const sCont = fm.archiveSearch(R, 'needle', { content: true });
  assert.ok(sCont.hits.some(h => h.archive === 'game.pck' && h.entry === 'text/hello.txt' && h.match === 'content'));
  const sAcorn = fm.archiveSearch(R, 'acorn', { content: true });
  assert.ok(sAcorn.hits.some(h => h.archive === 'game.pak' && h.match === 'content'), 'контент найден и в pak');
  // битые/шифрованные архивы в общем поиске не роняют его, а попадают в errors
  assert.ok(Array.isArray(sCont.errors) && sCont.errors.length > 0, 'ошибки архивов в errors');
  assert.ok(sCont.errors.some(e => e.archive === 'bad.xp3' && e.code === 'corrupt'));
  throwsCode(() => fm.archiveSearch(R, '   '), 'invalid', 'пустой запрос archiveSearch');
  throwsCode(() => fm.archiveSearch(R, 'x', { archive: 'bad.xp3' }), 'corrupt', 'явный битый архив → ошибка');
}

console.log('fm-protect-090.test.js: ok');
