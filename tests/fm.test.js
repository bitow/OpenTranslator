'use strict';
// ============================================================
// Тесты файлового менеджера: server/fm.js + маршруты /api/fm/*.
//   1) list: файлы/папки, размер/mtime, скрытие .otbak/.trash;
//   2) traversal-защита: .., абсолютные пути, диски, NUL, symlink-выход;
//   3) readText/readBase64: utf8, utf-16le BOM, бинарные, лимит 2 МБ;
//   4) write: авто-бэкап .otbak при перезаписи, base64/utf16le, лимит;
//   5) rename / mkdir / delete -> .trash/; search с лимитом;
//   6) архивы: xp3 (buildXp3), pak (packPak), pck (writePck) — list/read,
//      только чтение; неизвестный тип/отсутствие/лимит;
//   7) HTTP: все маршруты /api/fm/* на tmp-фикстурах, коды ошибок,
//      произвольный корень только с явного разрешения.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { Fm, normalizeRel, isBinary, MAX_READ } = require('../server/fm');
const { buildXp3 } = require('../server/xp3write');
const { packPak } = require('../server/uepakwrite');
const { writePck } = require('../server/godotwrite');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-fm-'));
const root = path.join(tmp, 'game');

// --- фикстуры ----------------------------------------------------------------
fs.mkdirSync(path.join(root, 'sub', 'deep'), { recursive: true });
fs.writeFileSync(path.join(root, 'Game.exe'), Buffer.from('MZ dummy'));
fs.writeFileSync(path.join(root, 'readme.txt'), 'привет', 'utf8');
fs.writeFileSync(path.join(root, 'sub', 'note.txt'), 'note one', 'utf8');
fs.writeFileSync(path.join(root, 'sub', 'deep', 'x.txt'), 'deep x', 'utf8');
fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([1, 2, 0, 3, 4, 250]));
fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(MAX_READ + 10, 0x41));
fs.writeFileSync(path.join(root, '.hidden.otbak'), 'backup', 'utf8');
// UTF-16LE с BOM (как .ks у Kirikiri)
fs.writeFileSync(path.join(root, 'utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('テキスト', 'utf16le')]));
// Симлинк наружу (если ОС разрешает) — проверка побега через ссылку.
const outside = path.join(tmp, 'outside.txt');
fs.writeFileSync(outside, 'секрет снаружи', 'utf8');
let hasSymlink = false;
try { fs.symlinkSync(outside, path.join(root, 'link.txt')); hasSymlink = true; } catch (e) { /* Windows без прав */ }
// 0.87: висячая символическая ссылка наружу (цель ещё не существует) —
// existsSync=false раньше пропускал её, и запись уходила за песочницу.
const danglingTarget = path.join(tmp, 'created-outside.txt');
let hasDangling = false;
try { fs.symlinkSync(danglingTarget, path.join(root, 'dangling.txt')); hasDangling = true; } catch (e) { /* Windows без прав */ }

const exe = path.join(root, 'Game.exe');
const lib = { list: () => [{ id: 'g1', name: 'Test Game', exe: exe }] };
const fm = new Fm(lib, { journalDir: path.join(tmp, 'journal') });
const fmAny = new Fm(lib, { allowCustomRoot: true, journalDir: path.join(tmp, 'journal') });
const R = { gameExe: exe };
const throwsCode = (fn, code, label) => {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, 'ожидалась ошибка: ' + label);
  assert.strictEqual(err.code, code, label + ': код ' + err.code + ' вместо ' + code + ' (' + err.message + ')');
};

// --- 1) list -----------------------------------------------------------------
{
  const r = fm.list(R, '');
  assert.strictEqual(r.ok, true);
  const names = r.entries.map(e => e.name);
  assert.ok(names.includes('sub'), 'папка sub в списке');
  assert.ok(names.includes('readme.txt'), 'файл readme.txt');
  assert.ok(!names.includes('.hidden.otbak'), 'по умолчанию .otbak скрыт');
  assert.strictEqual(r.entries[0].type, 'dir', 'папки идут первыми');
  const readme = r.entries.find(e => e.name === 'readme.txt');
  assert.strictEqual(readme.type, 'file');
  assert.strictEqual(readme.size, Buffer.byteLength('привет'));
  assert.ok(typeof readme.mtime === 'number' && readme.mtime > 0, 'mtime — число');
  assert.strictEqual(r.rootName, 'game');
  assert.strictEqual(r.dir, '');
  assert.strictEqual(r.parent, null);

  const all = fm.list(R, '', { hideBackups: false });
  assert.ok(all.entries.some(e => e.name === '.hidden.otbak'), 'hideBackups:false показывает бэкап');

  const sub = fm.list(R, 'sub');
  assert.strictEqual(sub.dir, 'sub');
  assert.deepStrictEqual(sub.entries.map(e => e.name), ['deep', 'note.txt'], 'содержимое sub');
  // обратные слэши нормализуются
  const sub2 = fm.list(R, 'sub\\deep');
  assert.strictEqual(sub2.dir, 'sub/deep');
  assert.strictEqual(sub2.parent, 'sub');
  assert.ok(sub2.entries.some(e => e.name === 'x.txt'));

  throwsCode(() => fm.list(R, 'нет-такого'), 'not_found', 'list несуществующего каталога');
  throwsCode(() => fm.list(R, 'readme.txt'), 'invalid', 'list файла вместо каталога');
  throwsCode(() => fm.list({ gameExe: path.join(tmp, 'nope.exe') }, ''), 'not_found', 'игра не в библиотеке');
  throwsCode(() => fm.list({}, ''), 'invalid', 'без gameExe');
  if (hasSymlink) {
    const lr = fm.list(R, '');
    assert.strictEqual(lr.entries.find(e => e.name === 'link.txt').type, 'link', 'симлинк помечен link');
  }
}

// --- 2) traversal-защита -----------------------------------------------------
{
  assert.strictEqual(normalizeRel('sub\\deep/./x.txt'), 'sub/deep/x.txt');
  assert.strictEqual(normalizeRel(''), '');
  for (const bad of ['..', '../outside.txt', '..\\outside.txt', 'sub/../../outside.txt',
    '/etc/passwd', 'C:/Windows/win.ini', 'C:\\Windows\\win.ini', 'a\0b']) {
    throwsCode(() => normalizeRel(bad), 'traversal', 'normalizeRel(' + JSON.stringify(bad) + ')');
  }
  throwsCode(() => fm.search(R, '   '), 'invalid', 'search пустой запрос');
  throwsCode(() => fm.readText(R, '../outside.txt'), 'traversal', 'readText ../');
  throwsCode(() => fm.readBase64(R, '../outside.txt'), 'traversal', 'readBase64 ../');
  throwsCode(() => fm.list(R, '..'), 'traversal', 'list ..');
  throwsCode(() => fm.write(R, '../evil.txt', 'x'), 'traversal', 'write ../');
  throwsCode(() => fm.rename(R, 'readme.txt', '../evil.txt'), 'traversal', 'rename в ../');
  throwsCode(() => fm.rename(R, '../outside.txt', 'evil.txt'), 'traversal', 'rename из ../');
  throwsCode(() => fm.mkdir(R, '../evildir'), 'traversal', 'mkdir ../');
  throwsCode(() => fm.remove(R, '../outside.txt'), 'traversal', 'delete ../');
  assert.ok(!fs.existsSync(path.join(tmp, 'evil.txt')), 'файл вне корня не создан');
  assert.ok(!fs.existsSync(path.join(tmp, 'evildir')), 'папка вне корня не создана');
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'секрет снаружи');
  // произвольный корень: без разрешения — forbidden, с разрешением — работает
  throwsCode(() => fm.list({ root: root }, ''), 'forbidden', 'root без разрешения');
  const viaRoot = fmAny.list({ root: root }, '');
  assert.strictEqual(viaRoot.ok, true);
  if (hasSymlink) {
    // чтение через симлинк наружу должно быть запрещено (реальный путь вне корня)
    throwsCode(() => fm.readText(R, 'link.txt'), 'traversal', 'symlink-побег');
  }
  if (hasDangling) {
    throwsCode(() => fm.write(R, 'dangling.txt', 'x'), 'traversal', 'висячий symlink: запись наружу');
    throwsCode(() => fm.readText(R, 'dangling.txt'), 'traversal', 'висячий symlink: чтение наружу');
    assert.ok(!fs.existsSync(danglingTarget), 'файл вне корня через висячую ссылку не создан');
  }
}

// --- 3) readText / readBase64 ------------------------------------------------
{
  const t = fm.readText(R, 'readme.txt');
  assert.strictEqual(t.ok, true);
  assert.strictEqual(t.text, 'привет');
  assert.strictEqual(t.binary, false);
  assert.strictEqual(t.encoding, 'utf8');
  assert.strictEqual(t.size, Buffer.byteLength('привет'));

  const b = fm.readText(R, 'bin.dat');
  assert.strictEqual(b.binary, true, 'бинарный помечен');
  assert.strictEqual(b.text, null);
  assert.strictEqual(b.size, 6);

  const u = fm.readText(R, 'utf16.txt');
  assert.strictEqual(u.binary, false);
  assert.strictEqual(u.encoding, 'utf-16le');
  assert.strictEqual(u.text, 'テキスト');

  const b64 = fm.readBase64(R, 'bin.dat');
  assert.ok(Buffer.from(b64.base64, 'base64').equals(Buffer.from([1, 2, 0, 3, 4, 250])));
  assert.strictEqual(b64.size, 6);

  throwsCode(() => fm.readText(R, 'big.bin'), 'too_large', 'readText > 2 МБ');
  throwsCode(() => fm.readBase64(R, 'big.bin'), 'too_large', 'readBase64 > 2 МБ');
  throwsCode(() => fm.readText(R, 'sub'), 'invalid', 'readText каталога');
  throwsCode(() => fm.readText(R, 'nope.txt'), 'not_found', 'readText отсутствующего');
  throwsCode(() => fm.readText(R, 'sub/note.txt', { max: 3 }), 'too_large', 'лимит readText параметром');
  const okSmall = fm.readText(R, 'sub/note.txt', { max: 100 });
  assert.strictEqual(okSmall.text, 'note one');
  assert.strictEqual(isBinary(Buffer.from([0, 1])), true);
  assert.strictEqual(isBinary(Buffer.from('обычный текст')), false);
}

// --- 4) write + бэкапы -------------------------------------------------------
{
  const w1 = fm.write(R, 'sub/new.txt', 'alpha');
  assert.strictEqual(w1.created, true, 'новый файл — created');
  assert.strictEqual(w1.backup, null, 'новый файл — без бэкапа');
  assert.strictEqual(fs.readFileSync(path.join(root, 'sub', 'new.txt'), 'utf8'), 'alpha');

  const w2 = fm.write(R, 'sub/new.txt', 'beta');
  assert.strictEqual(w2.created, false);
  assert.strictEqual(w2.backup, 'sub/new.txt.otbak', 'бэкап при перезаписи');
  assert.strictEqual(fs.readFileSync(path.join(root, 'sub', 'new.txt.otbak'), 'utf8'), 'alpha', 'в бэкапе старое содержимое');
  assert.strictEqual(fm.readText(R, 'sub/new.txt').text, 'beta', 'readText подтверждает запись');

  const w3 = fm.write(R, 'sub/new.txt', 'gamma');
  // 0.90: первый оригинал неприкосновенен; последующие версии — ротация .otbak.<ts>.
  assert.ok(/^sub\/new\.txt\.otbak\.\d+$/.test(w3.backup), '0.90: последующая запись — бэкап-ротация: ' + w3.backup);
  assert.ok(w3.backupVersion, '0.90: backupVersion заполнен');
  assert.strictEqual(fs.readFileSync(path.join(root, 'sub', 'new.txt.otbak'), 'utf8'), 'alpha',
    '0.90: первый оригинал в .otbak не перезаписан');
  assert.strictEqual(fs.readFileSync(path.join(root, w3.backup), 'utf8'), 'beta',
    '0.90: предыдущая версия сохранена в ротации');
  // 0.90: запись в .otbak запрещена (защита бэкапов), цепочки .otbak.otbak нет
  throwsCode(() => fm.write(R, 'sub/new.txt.otbak', 'hand'), 'forbidden', 'запись в .otbak запрещена');
  assert.ok(!fs.existsSync(path.join(root, 'sub', 'new.txt.otbak.otbak')));

  // новая вложенная папка создаётся
  const w4 = fm.write(R, 'created/deep/file.txt', 'nested');
  assert.strictEqual(w4.created, true);
  assert.strictEqual(fm.readText(R, 'created/deep/file.txt').text, 'nested');

  // base64 и utf-16le
  const wb64 = fm.write(R, 'data.bin', Buffer.from([9, 8, 7]).toString('base64'), { encoding: 'base64' });
  assert.strictEqual(wb64.size, 3);
  assert.ok(fs.readFileSync(path.join(root, 'data.bin')).equals(Buffer.from([9, 8, 7])));
  const wu16 = fm.write(R, 'text16.txt', 'привет16', { encoding: 'utf16le' });
  assert.ok(wu16.size > 0);
  const ru16 = fm.readText(R, 'text16.txt');
  assert.strictEqual(ru16.encoding, 'utf-16le');
  assert.strictEqual(ru16.text, 'привет16');

  throwsCode(() => fm.write(R, 'sub', 'x'), 'invalid', 'write поверх каталога');
  throwsCode(() => fm.write(R, 'big.txt', 'x'.repeat(MAX_READ * 2 + 10)), 'too_large', 'write > лимита');
  throwsCode(() => fm.write(R, 'x.txt', 123), 'invalid', 'write без строки');
  throwsCode(() => fm.write(R, 'x.txt', 'x', { encoding: 'cp1251' }), 'invalid', 'неизвестная кодировка');
}

// --- 5) rename / mkdir / delete / search --------------------------------------
{
  const rn = fm.rename(R, 'sub/note.txt', 'sub/note2.txt');
  assert.strictEqual(rn.ok, true);
  assert.ok(!fs.existsSync(path.join(root, 'sub', 'note.txt')));
  assert.strictEqual(fm.readText(R, 'sub/note2.txt').text, 'note one');
  throwsCode(() => fm.rename(R, 'sub/note2.txt', 'readme.txt'), 'exists', 'rename в существующий');
  throwsCode(() => fm.rename(R, 'sub/нет.txt', 'sub/y.txt'), 'not_found', 'rename отсутствующего');

  const m1 = fm.mkdir(R, 'newdir');
  assert.strictEqual(m1.created, true);
  const m2 = fm.mkdir(R, 'newdir');
  assert.strictEqual(m2.created, false, 'повторный mkdir идемпотентен');
  const m3 = fm.mkdir(R, 'newdir/a/b');
  assert.ok(fs.statSync(path.join(root, 'newdir', 'a', 'b')).isDirectory());
  throwsCode(() => fm.mkdir(R, 'readme.txt'), 'exists', 'mkdir поверх файла');
  throwsCode(() => fm.mkdir(R, ''), 'invalid', 'mkdir корня');

  // delete -> .trash/
  const del = fm.remove(R, 'readme.txt');
  assert.strictEqual(del.ok, true);
  assert.ok(!fs.existsSync(path.join(root, 'readme.txt')), 'оригинал удалён из корня');
  assert.ok(del.trashedTo.startsWith('.trash/'), 'перенесён в .trash');
  assert.strictEqual(fs.readFileSync(path.join(root, del.trashedTo), 'utf8'), 'привет', 'содержимое сохранено в корзине');
  const lr = fm.list(R, '');
  assert.ok(!lr.entries.some(e => e.name === '.trash'), '.trash скрыт по умолчанию');
  const lrAll = fm.list(R, '', { hideBackups: false });
  assert.ok(lrAll.entries.some(e => e.name === '.trash'), '.trash виден с hideBackups:false');
  // удаление каталога
  const delDir = fm.remove(R, 'newdir');
  assert.ok(!fs.existsSync(path.join(root, 'newdir')));
  assert.ok(fs.existsSync(path.join(root, delDir.trashedTo)));
  throwsCode(() => fm.remove(R, ''), 'invalid', 'удалить корень нельзя');
  throwsCode(() => fm.remove(R, '.trash'), 'invalid', 'удалить .trash нельзя');
  throwsCode(() => fm.remove(R, 'nope.txt'), 'not_found', 'удалить отсутствующий');

  // search
  const s1 = fm.search(R, 'note2');
  assert.strictEqual(s1.entries.length, 1);
  assert.strictEqual(s1.entries[0].path, 'sub/note2.txt');
  const s2 = fm.search(R, 'DEEP');
  assert.ok(s2.entries.some(e => e.path === 'sub/deep'), 'поиск без учёта регистра');
  const s2b = fm.search(R, 'x.txt');
  assert.ok(s2b.entries.some(e => e.path === 'sub/deep/x.txt'), 'рекурсивно');
  // .trash и .otbak не находятся
  const s3 = fm.search(R, 'hidden');
  assert.strictEqual(s3.entries.length, 0, 'бэкап не ищется');
  const s4 = fm.search(R, 'readme');
  assert.strictEqual(s4.entries.length, 0, 'удалённый (в .trash) не ищется');
  const s5 = fm.search(R, 'txt', { limit: 1 });
  assert.strictEqual(s5.entries.length, 1, 'лимит результатов');
  assert.strictEqual(s5.truncated, true, 'truncated при лимите');
  throwsCode(() => fm.search(R, '   '), 'invalid', 'пустой запрос поиска');
}

// --- 6) архивы ---------------------------------------------------------------
{
  // xp3
  const xp3Path = path.join(root, 'data.xp3');
  fs.writeFileSync(xp3Path, buildXp3([
    { name: 'scenario/a.ks', data: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('архивный текст', 'utf16le')]) },
    { name: 'scenario/b.ks', data: Buffer.from('второй текст', 'utf8') },
    { name: 'image/bin.dat', data: Buffer.from([0, 1, 2, 3, 4]) }
  ]));
  const lx = fm.archiveList(R, 'data.xp3');
  assert.strictEqual(lx.kind, 'xp3');
  assert.deepStrictEqual(lx.entries.map(e => e.name).sort(), ['image/bin.dat', 'scenario/a.ks', 'scenario/b.ks']);
  assert.strictEqual(lx.entries.find(e => e.name === 'scenario/b.ks').size, Buffer.byteLength('второй текст'));

  const rx = fm.archiveRead(R, 'data.xp3', 'scenario/b.ks');
  assert.strictEqual(rx.text, 'второй текст');
  assert.strictEqual(rx.binary, false);
  assert.strictEqual(rx.kind, 'xp3');
  const rxBin = fm.archiveRead(R, 'data.xp3', 'image/bin.dat');
  assert.strictEqual(rxBin.binary, true);
  assert.strictEqual(rxBin.text, null);
  const rx64 = fm.archiveRead(R, 'data.xp3', 'image/bin.dat', { base64: true });
  assert.ok(Buffer.from(rx64.base64, 'base64').equals(Buffer.from([0, 1, 2, 3, 4])));
  throwsCode(() => fm.archiveRead(R, 'data.xp3', 'нет.ks'), 'not_found', 'нет записи в xp3');
  throwsCode(() => fm.archiveRead(R, 'data.xp3', ''), 'invalid', 'пустая запись');

  // pak
  fs.writeFileSync(path.join(root, 'game.pak'), packPak({
    version: 11,
    entries: [
      { path: 'Game/Content/loc.txt', data: Buffer.from('pak text', 'utf8') },
      { path: 'Game/Content/bin.dat', data: Buffer.from([5, 0, 6]) }
    ]
  }));
  const lp = fm.archiveList(R, 'game.pak');
  assert.strictEqual(lp.kind, 'pak');
  const pakTxt = lp.entries.find(e => /loc\.txt$/.test(e.name));
  assert.ok(pakTxt, 'запись pak в списке');
  assert.strictEqual(fm.archiveRead(R, 'game.pak', pakTxt.name).text, 'pak text');
  const pakBin = lp.entries.find(e => /bin\.dat$/.test(e.name));
  assert.strictEqual(fm.archiveRead(R, 'game.pak', pakBin.name).binary, true);

  // pck
  writePck(path.join(root, 'game.pck'), [
    { path: 'res://a.txt', data: Buffer.from('pck text', 'utf8') },
    { path: 'res://dir/b.bin', data: Buffer.from([7, 0, 8, 9]) }
  ]);
  const lg = fm.archiveList(R, 'game.pck');
  assert.strictEqual(lg.kind, 'pck');
  const pckTxt = lg.entries.find(e => /a\.txt$/.test(e.name));
  assert.ok(pckTxt, 'запись pck в списке');
  assert.strictEqual(fm.archiveRead(R, 'game.pck', pckTxt.name).text, 'pck text');
  const pckBin = lg.entries.find(e => /b\.bin$/.test(e.name));
  assert.strictEqual(fm.archiveRead(R, 'game.pck', pckBin.name).binary, true);

  // лимит чтения записи архива (xp3 без сжатия, > 2 МБ)
  fs.writeFileSync(path.join(root, 'big.xp3'), buildXp3([
    { name: 'big.txt', data: Buffer.alloc(MAX_READ + 5, 0x42) }
  ], { compress: false }));
  const lb = fm.archiveList(R, 'big.xp3');
  assert.strictEqual(lb.entries[0].size, MAX_READ + 5);
  throwsCode(() => fm.archiveRead(R, 'big.xp3', 'big.txt'), 'too_large', 'запись архива > 2 МБ');

  // поиск архивов в корне
  const ar = fm.archives(R);
  const paths = ar.archives.map(a => a.path);
  assert.ok(paths.includes('data.xp3') && paths.includes('game.pak') && paths.includes('game.pck'), 'архивы найдены');
  assert.strictEqual(ar.archives.find(a => a.path === 'data.xp3').kind, 'xp3');

  // ошибки
  throwsCode(() => fm.archiveList(R, 'bin.dat'), 'unsupported', 'неизвестное расширение');
  throwsCode(() => fm.archiveList(R, 'nope.xp3'), 'not_found', 'архив не найден');
  throwsCode(() => fm.archiveList(R, '../data.xp3'), 'traversal', 'архив вне корня');
  throwsCode(() => fm.archiveList(R, ''), 'invalid', 'пустой путь архива');
}

// --- 7) HTTP: все маршруты /api/fm/* ------------------------------------------
function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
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
const enc = encodeURIComponent;
const Q = 'gameExe=' + enc(exe);

(async () => {
  const libFile = path.join(tmp, 'library.json');
  fs.writeFileSync(libFile, JSON.stringify(lib.list()), 'utf8');
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: libFile,
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    publicDir: path.join(__dirname, '..', 'public'),
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;

  try {
    // list
    let r = await req(port, 'GET', '/api/fm/list?' + Q);
    assert.strictEqual(r.code, 200, 'GET list');
    assert.strictEqual(r.json.ok, true);
    assert.ok(r.json.entries.some(e => e.name === 'sub'));
    assert.ok(!r.json.entries.some(e => e.name === '.hidden.otbak'));

    r = await req(port, 'GET', '/api/fm/list?' + Q + '&dir=' + enc('sub/deep'));
    assert.strictEqual(r.code, 200);
    assert.ok(r.json.entries.some(e => e.name === 'x.txt'));

    // hideBackups=0
    r = await req(port, 'GET', '/api/fm/list?' + Q + '&hideBackups=0');
    assert.ok(r.json.entries.some(e => e.name === '.hidden.otbak'), 'hideBackups=0');

    // traversal -> 400
    for (const badDir of ['..', '../..', 'sub/../../', 'C:/Windows', '%2e%2e']) {
      r = await req(port, 'GET', '/api/fm/list?' + Q + '&dir=' + (badDir === '%2e%2e' ? badDir : enc(badDir)));
      assert.strictEqual(r.code, 400, 'traversal dir=' + badDir + ' -> 400, получено ' + r.code);
      assert.strictEqual(r.json.ok, false);
      assert.ok(/запрещ|вне корня|Абсолютн|абсолют/i.test(r.json.error), 'сообщение о запрете: ' + r.json.error);
    }
    // неизвестная игра -> 404
    r = await req(port, 'GET', '/api/fm/list?gameExe=' + enc(path.join(tmp, 'nope.exe')));
    assert.strictEqual(r.code, 404, 'неизвестная игра -> 404');
    // произвольный корень без разрешения -> 403
    r = await req(port, 'GET', '/api/fm/list?root=' + enc(root));
    assert.strictEqual(r.code, 403, 'root без разрешения -> 403');
    r = await req(port, 'POST', '/api/fm/write', { confirm: true,  root: root, file: 'x.txt', content: 'x' });
    assert.strictEqual(r.code, 403, 'POST write root без разрешения -> 403');

    // read text / base64
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('sub/note2.txt'));
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.text, 'note one');
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('bin.dat'));
    assert.strictEqual(r.json.binary, true);
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('bin.dat') + '&mode=base64');
    assert.strictEqual(r.code, 200);
    assert.ok(Buffer.from(r.json.base64, 'base64').equals(Buffer.from([1, 2, 0, 3, 4, 250])));
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('big.bin'));
    assert.strictEqual(r.code, 413, 'лимит чтения -> 413');
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('../outside.txt'));
    assert.strictEqual(r.code, 400, 'read traversal -> 400');
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('nope.txt'));
    assert.strictEqual(r.code, 404, 'read нет файла -> 404');

    // write + бэкап + read подтверждает
    r = await req(port, 'POST', '/api/fm/write', { confirm: true,  gameExe: exe, file: 'live.txt', content: 'v1' });
    assert.strictEqual(r.code, 200, 'POST write');
    assert.strictEqual(r.json.created, true);
    assert.strictEqual(r.json.backup, null);
    r = await req(port, 'POST', '/api/fm/write', { confirm: true,  gameExe: exe, file: 'live.txt', content: 'v2' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.created, false);
    assert.strictEqual(r.json.backup, 'live.txt.otbak', 'HTTP: бэкап при перезаписи');
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('live.txt'));
    assert.strictEqual(r.json.text, 'v2');
    assert.strictEqual(fs.readFileSync(path.join(root, 'live.txt.otbak'), 'utf8'), 'v1');
    r = await req(port, 'POST', '/api/fm/write', { confirm: true,  gameExe: exe, file: '../evil.txt', content: 'x' });
    assert.strictEqual(r.code, 400, 'write traversal -> 400');

    // mkdir
    r = await req(port, 'POST', '/api/fm/mkdir', { confirm: true,  gameExe: exe, dir: 'httpdir/sub' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.created, true);
    assert.ok(fs.statSync(path.join(root, 'httpdir', 'sub')).isDirectory());
    r = await req(port, 'POST', '/api/fm/mkdir', { confirm: true,  gameExe: exe, dir: 'httpdir/sub' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.created, false);
    r = await req(port, 'POST', '/api/fm/mkdir', { confirm: true,  gameExe: exe, dir: '../evildir' });
    assert.strictEqual(r.code, 400);

    // rename
    r = await req(port, 'POST', '/api/fm/rename', { confirm: true,  gameExe: exe, from: 'live.txt', to: 'httpdir/live2.txt' });
    assert.strictEqual(r.code, 200);
    assert.ok(!fs.existsSync(path.join(root, 'live.txt')));
    assert.strictEqual(fs.readFileSync(path.join(root, 'httpdir', 'live2.txt'), 'utf8'), 'v2');
    r = await req(port, 'POST', '/api/fm/rename', { confirm: true,  gameExe: exe, from: 'httpdir/live2.txt', to: 'httpdir/sub' });
    assert.strictEqual(r.code, 409, 'rename в существующий -> 409');
    r = await req(port, 'POST', '/api/fm/rename', { confirm: true,  gameExe: exe, from: 'nope.txt', to: 'y.txt' });
    assert.strictEqual(r.code, 404);

    // delete -> .trash
    r = await req(port, 'POST', '/api/fm/delete', { confirm: true,  gameExe: exe, file: 'httpdir/live2.txt' });
    assert.strictEqual(r.code, 200);
    assert.ok(r.json.trashedTo.startsWith('.trash/'));
    assert.ok(!fs.existsSync(path.join(root, 'httpdir', 'live2.txt')));
    assert.strictEqual(fs.readFileSync(path.join(root, r.json.trashedTo), 'utf8'), 'v2', 'в .trash тот же контент');
    r = await req(port, 'POST', '/api/fm/delete', { confirm: true,  gameExe: exe, file: '../outside.txt' });
    assert.strictEqual(r.code, 400);
    r = await req(port, 'POST', '/api/fm/delete', { confirm: true,  gameExe: exe, file: '' });
    assert.strictEqual(r.code, 400, 'delete корня -> 400');

    // search
    r = await req(port, 'GET', '/api/fm/search?' + Q + '&q=' + enc('note2'));
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.entries.length, 1);
    assert.strictEqual(r.json.entries[0].path, 'sub/note2.txt');
    r = await req(port, 'GET', '/api/fm/search?' + Q + '&q=' + enc('txt') + '&limit=1');
    assert.strictEqual(r.json.entries.length, 1);
    assert.strictEqual(r.json.truncated, true);
    r = await req(port, 'GET', '/api/fm/search?' + Q + '&q=');
    assert.strictEqual(r.code, 400);

    // archives
    r = await req(port, 'GET', '/api/fm/archives?' + Q);
    assert.strictEqual(r.code, 200);
    assert.ok(r.json.archives.some(a => a.path === 'data.xp3'));
    r = await req(port, 'GET', '/api/fm/archive/list?' + Q + '&archive=' + enc('data.xp3'));
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.kind, 'xp3');
    assert.ok(r.json.entries.some(e => e.name === 'scenario/b.ks'));
    r = await req(port, 'GET', '/api/fm/archive/read?' + Q + '&archive=' + enc('data.xp3') + '&entry=' + enc('scenario/b.ks'));
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.text, 'второй текст');
    r = await req(port, 'GET', '/api/fm/archive/read?' + Q + '&archive=' + enc('data.xp3') + '&entry=' + enc('image/bin.dat') + '&mode=base64');
    assert.ok(Buffer.from(r.json.base64, 'base64').equals(Buffer.from([0, 1, 2, 3, 4])));
    r = await req(port, 'GET', '/api/fm/archive/list?' + Q + '&archive=' + enc('bin.dat'));
    assert.strictEqual(r.code, 400, 'неизвестный тип архива -> 400');
    r = await req(port, 'GET', '/api/fm/archive/list?' + Q + '&archive=' + enc('../data.xp3'));
    assert.strictEqual(r.code, 400, 'archive traversal -> 400');
    r = await req(port, 'GET', '/api/fm/archive/read?' + Q + '&archive=' + enc('data.xp3') + '&entry=' + enc('нет.ks'));
    assert.strictEqual(r.code, 404, 'нет записи -> 404');

    // copy / restore-backup / restore-trash.
    r = await req(port, 'POST', '/api/fm/copy', { confirm: true,  gameExe: exe, from: 'sub/note2.txt', to: 'copy-note.txt' });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.to, 'copy-note.txt');
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('copy-note.txt'));
    assert.strictEqual(r.json.text, 'note one');
    r = await req(port, 'POST', '/api/fm/copy', { confirm: true,  gameExe: exe, from: 'sub/note2.txt', to: 'copy-note.txt' });
    assert.strictEqual(r.code, 409, 'копирование поверх -> 409');
    r = await req(port, 'POST', '/api/fm/copy', { confirm: true,  gameExe: exe, from: 'sub', to: 'sub2' });
    assert.strictEqual(r.code, 400, 'папку копировать нельзя');
    r = await req(port, 'POST', '/api/fm/copy', { confirm: true,  gameExe: exe, from: '../outside.txt', to: 'x.txt' });
    assert.strictEqual(r.code, 400, 'copy traversal -> 400');
    // Восстановление из .otbak: дважды пишем → бэкап хранит 'first'.
    // 0.90: keepBackup по умолчанию true — бэкап НЕ удаляется после восстановления.
    await req(port, 'POST', '/api/fm/write', { confirm: true,  gameExe: exe, file: 'rest.txt', content: 'first' });
    r = await req(port, 'POST', '/api/fm/write', { confirm: true,  gameExe: exe, file: 'rest.txt', content: 'second' });
    assert.strictEqual(r.json.backup, 'rest.txt.otbak');
    r = await req(port, 'POST', '/api/fm/restore-backup', { confirm: true,  gameExe: exe, file: 'rest.txt' });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.restored, true);
    assert.strictEqual(r.json.backupKept, true, '0.90: бэкап сохранён по умолчанию');
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('rest.txt'));
    assert.strictEqual(r.json.text, 'first', 'восстановлено из .otbak');
    assert.ok(fs.existsSync(path.join(root, 'rest.txt.otbak')), '0.90: .otbak не израсходован');
    // 404 — только когда бэкапа действительно нет (убираем файл с диска).
    fs.unlinkSync(path.join(root, 'rest.txt.otbak'));
    fs.unlinkSync(path.join(root, 'rest.txt.otbak.otmeta.json'));
    r = await req(port, 'POST', '/api/fm/restore-backup', { confirm: true,  gameExe: exe, file: 'rest.txt' });
    assert.strictEqual(r.code, 404, 'бэкапа нет -> 404');
    r = await req(port, 'POST', '/api/fm/restore-backup', { confirm: true,  gameExe: exe, file: 'rest.txt.otbak' });
    assert.strictEqual(r.code, 400, 'имя бэкапа вместо файла -> 400');
    // Восстановление из .trash.
    r = await req(port, 'POST', '/api/fm/delete', { confirm: true,  gameExe: exe, file: 'copy-note.txt' });
    assert.strictEqual(r.code, 200);
    const trashed = r.json.trashedTo;
    r = await req(port, 'POST', '/api/fm/restore-trash', { confirm: true,  gameExe: exe, file: path.basename(trashed) });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.restoredTo, 'copy-note.txt');
    r = await req(port, 'GET', '/api/fm/read?' + Q + '&file=' + enc('copy-note.txt'));
    assert.strictEqual(r.json.text, 'note one', 'файл восстановлен из корзины');
    r = await req(port, 'POST', '/api/fm/restore-trash', { confirm: true,  gameExe: exe, file: 'нет-такого' });
    assert.strictEqual(r.code, 404);
    r = await req(port, 'POST', '/api/fm/restore-trash', { confirm: true,  gameExe: exe, file: '../outside.txt' });
    assert.strictEqual(r.code, 400, 'restore-trash traversal -> 400');
  } finally {
    app.server.close();
  }

  // произвольный корень с явного разрешения (fmAllowCustomRoot:true)
  const app2 = createApp({
    configFile: path.join(tmp, 'config2.json'),
    libraryFile: libFile,
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    publicDir: path.join(__dirname, '..', 'public'),
    fmAllowCustomRoot: true,
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  await new Promise(res => app2.server.listen(0, '127.0.0.1', res));
  const port2 = app2.server.address().port;
  try {
    const r = await req(port2, 'GET', '/api/fm/list?root=' + enc(root));
    assert.strictEqual(r.code, 200, 'root с разрешением -> 200');
    assert.strictEqual(r.json.ok, true);
  } finally {
    app2.server.close();
  }

  console.log('fm.test.js: ok');
})().catch(e => {
  console.error(e && e.stack || e);
  process.exit(1);
});
