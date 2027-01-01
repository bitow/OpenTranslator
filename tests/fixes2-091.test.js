'use strict';
// ============================================================
// 0.91 — регрессионные тесты:
//  A. B7: миграция обложек library.json -> data/covers/<id>.<ext>
//     (бэкап, отсев заглушек, сохранение записей/полей, идемпотентность,
//      проекция /api/library без base64);
//  B. B8: классификация .pak (UE-футер vs Chromium DataPack), фильтр
//     archives(), декодирование Shift-JIS/UTF-8 без порчи байт;
//  C. B1/B2: «готовность» RGSS/MV хука — только при растущем кадре;
//     версия Ruby для XP/VX (RUBY_VERSION == '1.8.1') и заглушка Hangup;
//  D. B4: предупреждение IL2CPP о долгом первом запуске (Cpp2IL).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const { Library } = require('../server/library');
const { CoverStore, imageSize, isStubCover } = require('../server/coverstore');
const fmLib = require('../server/fm');
const { packPak } = require('../server/uepakwrite');
const { Fm } = fmLib;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-fix2-091-'));

// PNG-заголовок с заданными размерами (sniffMime + imageSize читают только сигнатуру/IHDR).
function fakePng(w, h) {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b[24] = 8; b[25] = 6; // bit depth/color type (не важно для теста)
  return b;
}

async function main() {
  // ---------- A. B7: миграция обложек ----------
  {
    const dir = path.join(tmp, 'lib');
    fs.mkdirSync(dir, { recursive: true });
    const libFile = path.join(dir, 'library.json');
    const big = fakePng(320, 180);
    const stub = fakePng(1, 1);
    const recs = [
      {
        id: 'aaaaaaaaaaaaaaaa', name: 'Игра 1', exe: 'C:\\g1\\Game.exe', args: '-x',
        engine: 'mv', cover: 'data:image/png;base64,' + big.toString('base64'),
        customField: { keep: true }, createdAt: 111
      },
      {
        id: 'bbbbbbbbbbbbbbbb', name: 'Игра 2', exe: 'C:\\g2\\Game.exe',
        cover: 'data:image/png;base64,' + stub.toString('base64'), createdAt: 222
      },
      {
        id: 'cccccccccccccccc', name: 'Игра 3', exe: 'C:\\g3\\Game.exe',
        cover: 'data:text/html;base64,' + Buffer.from('<script>').toString('base64'), createdAt: 333
      },
      { id: 'dddddddddddddddd', name: 'Игра 4', exe: 'C:\\g4\\Game.exe', cover: 'C:\\Windows\\win.ini', createdAt: 444 },
      { id: 'eeeeeeeeeeeeeeee', name: 'Игра 5', exe: 'C:\\g5\\Game.exe', createdAt: 555 }
    ];
    const origText = JSON.stringify(recs, null, 2);
    fs.writeFileSync(libFile, origText, 'utf8');
    const lib = new Library(libFile).load();
    lib.attachCoverStore(new CoverStore(path.join(dir, 'covers')));
    const st = lib.migrateCovers();
    assert.strictEqual(st.records, 5, 'A: все записи учтены');
    assert.strictEqual(st.covers, 4, 'A: записей с cover — 4');
    assert.strictEqual(st.extracted, 1, 'A: извлечена 1 валидная обложка');
    assert.strictEqual(st.stubsRemoved, 1, 'A: 1 заглушка (1×1) отсеяна');
    assert.strictEqual(st.invalid, 2, 'A: 2 невалидных (text/html, путь вне игры)');
    assert.ok(st.backup && fs.existsSync(st.backup), 'A: бэкап создан');
    assert.strictEqual(fs.readFileSync(libFile + '.otbak', 'utf8'), origText, 'A: .otbak — точный оригинал');
    // файл обложки и байты
    const cf = path.join(dir, 'covers', 'aaaaaaaaaaaaaaaa.png');
    assert.ok(fs.existsSync(cf), 'A: файл обложки создан');
    assert.ok(fs.readFileSync(cf).equals(big), 'A: байты обложки совпадают');
    assert.ok(!fs.existsSync(path.join(dir, 'covers', 'bbbbbbbbbbbbbbbb.png')), 'A: заглушка не записана');
    // library.json: нет base64, записи и поля сохранены
    const rawTxt = fs.readFileSync(libFile, 'utf8');
    assert.ok(!/data:image\/png;base64/.test(rawTxt), 'A: base64 не пишется в library.json');
    const disk = JSON.parse(rawTxt);
    assert.strictEqual(disk.length, 5, 'A: число записей не изменилось');
    assert.deepStrictEqual(disk.map(g => g.id).sort(), recs.map(g => g.id).sort(), 'A: id сохранены');
    const d1 = disk.find(g => g.id === 'aaaaaaaaaaaaaaaa');
    assert.strictEqual(d1.cover, undefined, 'A: cover удалён');
    assert.strictEqual(d1.coverFile, 'aaaaaaaaaaaaaaaa.png', 'A: coverFile=<id>.png');
    assert.ok(d1.coverRev, 'A: coverRev');
    assert.strictEqual(d1.args, '-x', 'A: поля записи сохранены');
    assert.deepStrictEqual(d1.customField, { keep: true }, 'A: неизвестные поля сохранены');
    for (const id of ['bbbbbbbbbbbbbbbb', 'cccccccccccccccc', 'dddddddddddddddd']) {
      const r = disk.find(g => g.id === id);
      assert.strictEqual(r.cover, undefined, 'A: cover удалён у ' + id);
      assert.ok(!r.coverFile, 'A: нет coverFile у ' + id);
    }
    assert.strictEqual(disk.find(g => g.id === 'eeeeeeeeeeeeeeee').name, 'Игра 5', 'A: запись без обложки не тронута');
    // проекция API
    const proj = lib.list().find(g => g.id === 'aaaaaaaaaaaaaaaa');
    assert.ok(proj && proj.cover === undefined, 'A: проекция без cover');
    assert.ok(/^\/api\/library\/cover\/aaaaaaaaaaaaaaaa\?v=/.test(proj.coverUrl || ''), 'A: coverUrl с ?v=');
    assert.strictEqual(lib.list().find(g => g.id === 'eeeeeeeeeeeeeeee').coverUrl, undefined, 'A: без обложки — без coverUrl');
    // идемпотентность
    const lib2 = new Library(libFile).load();
    lib2.attachCoverStore(new CoverStore(path.join(dir, 'covers')));
    const st2 = lib2.migrateCovers();
    assert.strictEqual(st2.covers, 0, 'A: повторная миграция ничего не делает');
    // заглушки-«полоски» отсекаются, обычные обложки — нет
    assert.strictEqual(isStubCover(fakePng(450, 54)), true, 'A: 450×54 — заглушка');
    assert.strictEqual(isStubCover(fakePng(40, 40)), true, 'A: 40×40 — заглушка');
    assert.strictEqual(isStubCover(fakePng(80, 80)), false, 'A: 80×80 — не заглушка');
    assert.strictEqual(isStubCover(fakePng(300, 300)), false, 'A: 300×300 — обложка');
    const sz = imageSize(fakePng(320, 180));
    assert.deepStrictEqual({ w: sz.w, h: sz.h }, { w: 320, h: 180 }, 'A: imageSize читает IHDR');
  }

  // ---------- B. B8: .pak классификация и декодирование ----------
  {
    const gdir = path.join(tmp, 'uegame');
    fs.mkdirSync(path.join(gdir, 'Content', 'Paks'), { recursive: true });
    fs.mkdirSync(path.join(gdir, 'locales'), { recursive: true });
    const uePak = packPak({ version: 8, entries: [{ path: 'Game/a.txt', data: Buffer.from('hi') }] });
    fs.writeFileSync(path.join(gdir, 'Content', 'Paks', 'game.pak'), uePak);
    // Chromium DataPack v5: version=5, encoding=1
    const chrome = Buffer.alloc(64); chrome.writeUInt32LE(5, 0); chrome.writeUInt32LE(1, 4);
    fs.writeFileSync(path.join(gdir, 'locales', 'ru.pak'), chrome);
    fs.writeFileSync(path.join(gdir, 'locales', 'en-US.pak'), chrome);
    fs.writeFileSync(path.join(gdir, 'bad.pak'), Buffer.from('not a pak at all, совсем не pak'));
    fs.writeFileSync(path.join(gdir, 'Game.exe'), 'MZ');

    assert.strictEqual(fmLib.sniffPakKind(path.join(gdir, 'Content', 'Paks', 'game.pak')).kind, 'ue', 'B: UE pak распознан по футеру');
    assert.strictEqual(fmLib.sniffPakKind(path.join(gdir, 'locales', 'ru.pak')).kind, 'chromium', 'B: Chromium DataPack распознан');
    assert.strictEqual(fmLib.sniffPakKind(path.join(gdir, 'bad.pak')).kind, 'unknown', 'B: битый .pak — unknown');

    const lib = { list: () => [{ id: 'g1', name: 'UE Game', exe: path.join(gdir, 'Game.exe') }] };
    const fm = new Fm(lib, { journalDir: path.join(tmp, 'fmj') });
    const ar = fm.archives({ gameExe: path.join(gdir, 'Game.exe') });
    assert.ok(ar.ok, 'B: archives ok');
    assert.ok(ar.archives.some(a => a.path === 'Content/Paks/game.pak'), 'B: UE pak в списке');
    assert.ok(!ar.archives.some(a => /locales\/.*\.pak/.test(a.path)), 'B: Chromium locales/*.pak скрыты');
    assert.ok(!ar.archives.some(a => a.path === 'bad.pak'), 'B: битый .pak скрыт');
    assert.strictEqual(ar.skipped.chromiumPak, 2, 'B: счётчик chromiumPak=2');
    assert.strictEqual(ar.skipped.unknownPak, 1, 'B: счётчик unknownPak=1');
    // явное открытие Chromium-пака -> unsupported (400), не 409
    let err = null;
    try { fm.archiveList({ gameExe: path.join(gdir, 'Game.exe') }, 'locales/ru.pak'); } catch (e) { err = e; }
    assert.ok(err && err.code === 'unsupported', 'B: Chromium pak -> unsupported (' + (err && err.code) + ')');
    // чтение UE-пака по-прежнему работает
    const list = fm.archiveList({ gameExe: path.join(gdir, 'Game.exe') }, 'Content/Paks/game.pak');
    assert.ok(list && list.entries && list.entries.some(e => e.name === 'Game/a.txt'), 'B: UE pak читается');

    // декодирование текста: UTF-8, Shift-JIS, UTF-16 не ломаются
    const sjis = Buffer.from([0x82, 0xa0, 0x82, 0xa2, 0x82, 0xa4]); // «あいう» в Shift-JIS
    const d1 = fmLib.decodeArchiveText(sjis, '');
    assert.strictEqual(d1.encoding, 'shift_jis', 'B: Shift-JIS определён');
    assert.strictEqual(d1.text, 'あいう', 'B: Shift-JIS декодирован без кракозябр');
    const d2 = fmLib.decodeArchiveText(Buffer.from('обычный UTF-8 текст', 'utf8'), '');
    assert.strictEqual(d2.encoding, 'utf-8', 'B: UTF-8 распознан');
    assert.strictEqual(d2.text, 'обычный UTF-8 текст');
    const d3 = fmLib.decodeArchiveText(sjis, 'shift_jis');
    assert.strictEqual(d3.text, 'あいう', 'B: явный encoding=shift_jis');
    assert.ok(sjis.equals(Buffer.from([0x82, 0xa0, 0x82, 0xa2, 0x82, 0xa4])), 'B: исходные байты не мутированы');
  }

  // ---------- C. B1/B2: Ruby-совместимость и готовность хуков ----------
  {
    const hookSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'rgss', 'ot_hook.rb'), 'utf8');
    assert.ok(/OtRubyCompat/.test(hookSrc), 'C: OtRubyCompat в rgss-хуке');
    assert.ok(/RUBY_VERSION reports 1\.8\.1/.test(hookSrc), 'C: подмена версии Ruby для XP/VX');
    assert.ok(/Object\.const_set\(:Hangup/.test(hookSrc), 'C: заглушка Hangup для XP');
    assert.ok(/start_ready_watch/.test(hookSrc), 'C: ready только по растущему кадру');
    assert.ok(/Graphics\.frame_count/.test(hookSrc), 'C: проверка Graphics.frame_count');
    const mvSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');
    assert.ok(/Graphics\.frameCount/.test(mvSrc), 'C: MV ready проверяет Graphics.frameCount');
    assert.ok(/othReadyFc0/.test(mvSrc), 'C: MV ждёт роста кадров перед ready');
    // NW: встроенный конфиг (Tauri/WebView2 без Node)
    const nwSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'nw', 'ot_hook.js'), 'utf8');
    assert.ok(/__OT_HOOK_CONFIG__/.test(nwSrc), 'C: NW-хук читает встроенный конфиг');
    assert.ok(/OT_INJ && OT_INJ\.bridge/.test(nwSrc), 'C: NW-хук берёт bridge из конфига');
    // MV-хук: готовый перевод не уходит повторно (B2)
    assert.ok(/trOutputSet/.test(mvSrc) && /trOutputGet/.test(mvSrc), 'C: MV-хук помнит выданные переводы (trOutputs)');
    assert.ok(/if \(trOutputGet\(text\)\) return text/.test(mvSrc), 'C: translate() не переводит готовый перевод');
  }

  // ---------- B5: Tauri/WebView2 — честный отказ от HTML-хука ----------
  {
    const { installNwHook } = require('../server/launch');
    const engineLib = require('../server/engine');
    const tdir = path.join(tmp, 'tauri-game');
    fs.mkdirSync(path.join(tdir, 'www'), { recursive: true });
    const html0 = '<html><body>\n<script src="app.js"></script>\n</body></html>';
    fs.writeFileSync(path.join(tdir, 'www', 'index.html'), html0, 'utf8');
    const fakeExe = Buffer.alloc(4096, 0x20);
    Buffer.from('...Tauri...WebView2Loader.dll...wry...tao...').copy(fakeExe, 100);
    const tex = path.join(tdir, 'PinkedAndOwned.exe');
    fs.writeFileSync(tex, fakeExe);
    const OT2 = path.join(tmp, 'ot2');
    fs.mkdirSync(path.join(OT2, 'hooks', 'nw'), { recursive: true });
    fs.writeFileSync(path.join(OT2, 'hooks', 'nw', 'ot_hook.js'), '/* nw */', 'utf8');
    const rHook = installNwHook(tex, OT2);
    assert.strictEqual(rHook, null, 'B5: Tauri/WebView2 — хук не ставится');
    assert.strictEqual(fs.readFileSync(path.join(tdir, 'www', 'index.html'), 'utf8'), html0, 'B5: index.html не изменён');
    assert.ok(!fs.existsSync(path.join(tdir, 'www', 'ot_hook.js')), 'B5: ot_hook.js не скопирован');
    const inf = engineLib.detectEngineInfo(tex);
    assert.strictEqual(inf.engine, 'nw', 'B5: движок классифицирован как nw для совместимости');
    assert.strictEqual(inf.runtime, 'tauri-webview', 'B5: runtime=tauri-webview (не полноценный NW.js)');
    const idxSrc2 = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
    assert.ok(/isTauriWebviewExe/.test(idxSrc2) && /Tauri\/WebView2-приложение/.test(idxSrc2), 'B5: предупреждение в /api/launch');
  }

  // ---------- D. B4: IL2CPP предупреждение о первом запуске ----------
  {
    const idxSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.js'), 'utf8');
    assert.ok(/Il2CppAssemblies/.test(idxSrc), 'D: IL2CPP-диагностика первого запуска');
    assert.ok(/Cpp2IL|первый запуск/i.test(idxSrc), 'D: предупреждение о долгом первом запуске');
  }

  console.log('fixes2-091.test.js: ok');
}

main().catch(e => { console.error(e); process.exit(1); });
