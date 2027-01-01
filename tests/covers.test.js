'use strict';
// Тесты обложек: upload -> record -> display.
// Часть 1 — сервер: POST /api/library/cover пишет data URL в запись
// library.json, GET /api/cover отдаёт те же байты; авто-подстановка
// cover.* из папки игры и <ROOT>/games/<name>/ (включая *_pic без
// расширения — magic-bytes sniffing).
// Часть 2 — статика UI (по образцу hotkeys.test.js): upload-кнопка,
// file input, lazy-миниатюра в таблице, BGM-карточка с <audio>.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileToDataUrl, findCoverDataUrl, coverCandidates } = require('../server/covers');
const { createApp } = require('../server/index');

// ---- 1x1 PNG как «обложка» ----
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');
const PNG_DATA_URL = 'data:image/png;base64,' + PNG.toString('base64');

// ---- fileToDataUrl ----
const tmpF = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-cov-'));
const imgFile = path.join(tmpF, 'cover.png');
fs.writeFileSync(imgFile, PNG);
assert.strictEqual(fileToDataUrl(imgFile), PNG_DATA_URL, 'data URL из файла');
assert.strictEqual(fileToDataUrl(path.join(tmpF, 'nope.jpg')), null, 'нет файла -> null');
fs.writeFileSync(path.join(tmpF, 'cover.txt'), 'text');
assert.strictEqual(fileToDataUrl(path.join(tmpF, 'cover.txt')), null, 'не-изображение -> null');
// *_pic без расширения (оригинальные обложки Ot) — по magic-bytes
const picFile = path.join(tmpF, 'gamLibConf_pic');
fs.writeFileSync(picFile, PNG);
assert.strictEqual(fileToDataUrl(picFile), PNG_DATA_URL, 'MIME по magic-bytes');

// ---- findCoverDataUrl: папка игры + games/<name>/ ----
const gameDir = path.join(tmpF, 'games', 'Some Game');
fs.mkdirSync(gameDir, { recursive: true });
fs.writeFileSync(path.join(gameDir, 'cover.jpg'), PNG); // контент любой
const rec = { name: 'Some Game', exe: path.join(gameDir, 'Game.exe') };
const found = findCoverDataUrl(rec, tmpF);
assert.ok(found, 'cover.jpg найден');
// MIME по расширению приоритетнее magic-bytes: cover.jpg -> image/jpeg
assert.strictEqual(found.dataUrl, 'data:image/jpeg;base64,' + PNG.toString('base64'));
assert.ok(found.file.endsWith(path.join('Some Game', 'cover.jpg')), 'это именно cover.jpg');
// sanitize имени: «Some/Game:Name» -> «Some_Game_Name» в games/<name>/
const weird = { name: 'Some/Game:Name', exe: 'C:\\x\\Game.exe' };
const cands = coverCandidates(weird, tmpF);
assert.ok(cands.some(c => c.includes(path.join('games', 'Some_Game_Name'))), 'имя sanitize-ится');
assert.strictEqual(findCoverDataUrl({ name: 'Empty', exe: path.join(tmpF, 'Empty', 'Game.exe') }, tmpF), null, 'пусто -> null');

// ---- HTTP: upload -> record -> display ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-cov2-'));
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  publicDir: path.join(__dirname, '..', 'public')
});

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = require('http').request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString()); } catch (e) { /* бинарный ответ */ }
        resolve({ code: res.statusCode, headers: res.headers, json, body: buf });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    const added = await req(port, 'POST', '/api/library', { name: 'Cover-тест', exe: 'C:\\g\\Game.exe' });
    assert.strictEqual(added.code, 200);
    const id = added.json.id;

    // до upload обложки нет -> 404
    const before = await req(port, 'GET', '/api/cover?id=' + id);
    assert.strictEqual(before.code, 404);

    // upload: data URL в запись
    const up = await req(port, 'POST', '/api/library/cover', { id, cover: PNG_DATA_URL });
    assert.strictEqual(up.code, 200);
    assert.strictEqual(up.json.ok, true);
    // 0.91 (B7): base64 в library.json не пишется — байты в data/covers/<id>.<ext>,
    // в записи только coverFile/coverRev
    const lib2 = JSON.parse(fs.readFileSync(path.join(tmp, 'library.json'), 'utf8'));
    const rec2 = lib2.find(g => g.id === id);
    assert.strictEqual(rec2.cover, undefined, 'base64 не хранится в library.json');
    assert.ok(new RegExp('^' + id + '\\.png$').test(rec2.coverFile), 'coverFile в library.json');
    assert.ok(fs.existsSync(path.join(tmp, 'covers', rec2.coverFile)), 'файл обложки создан');
    assert.ok(fs.readFileSync(path.join(tmp, 'covers', rec2.coverFile)).equals(PNG), 'байты файла обложки');
    assert.ok(up.json.coverUrl && up.json.coverUrl.indexOf('/api/library/cover/' + id) === 0, 'coverUrl в ответе upload');

    // 0.91: проекция /api/library без cover, с coverUrl
    const listR = await req(port, 'GET', '/api/library');
    const lrec = (listR.json || []).find(g => g.id === id);
    assert.ok(lrec && lrec.cover === undefined, 'проекция library без cover');
    assert.ok(lrec.coverUrl && lrec.coverUrl.indexOf('/api/library/cover/' + id) === 0, 'coverUrl в проекции');
    // новый endpoint: байты + ETag/304 + meta
    const newImg = await req(port, 'GET', '/api/library/cover/' + id);
    assert.strictEqual(newImg.code, 200, 'GET /api/library/cover/:id');
    assert.ok(newImg.body.equals(PNG), 'новый endpoint отдаёт те же байты');
    assert.strictEqual(newImg.headers['x-content-type-options'], 'nosniff');
    assert.ok(newImg.headers.etag, 'ETag у обложки');
    const meta = await req(port, 'GET', '/api/library/cover/' + id + '?meta=1');
    assert.strictEqual(meta.code, 200);
    assert.strictEqual(meta.json.hasCover, true, 'meta hasCover');

    // display: GET /api/cover (совместимый алиас) отдаёт те же байты + MIME
    const img = await req(port, 'GET', '/api/cover?id=' + id);
    assert.strictEqual(img.code, 200);
    assert.strictEqual(img.headers['content-type'], 'image/png');
    assert.ok(img.body.equals(PNG), 'байты совпадают');

    // поиск по gameExe тоже работает
    const byExe = await req(port, 'GET', '/api/cover?gameExe=' + encodeURIComponent('C:\\g\\Game.exe'));
    assert.strictEqual(byExe.code, 200);

    // upload без cover -> 400; чужой id -> 404
    assert.strictEqual((await req(port, 'POST', '/api/library/cover', { id })).code, 400);
    assert.strictEqual((await req(port, 'POST', '/api/library/cover', { id: 'nope', cover: PNG_DATA_URL })).code, 404);

    // ---- 2. Статика UI ----
    const pub = path.join(__dirname, '..', 'public');
    const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
    const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');

    // upload-кнопка в строках таблицы + file input + change-хендлер
    assert.ok(/data-coverup=/.test(js), 'app.js: нет кнопки upload обложки (data-coverup)');
    assert.ok(/id="coverFile"/.test(html), 'index.html: нет file input #coverFile');
    assert.ok(/\$\('#coverFile'\)\.addEventListener\('change'/.test(js), 'app.js: нет change-хендлера #coverFile');
    assert.ok(/fileToBase64\(f\)/.test(js) && /\/api\/library\/cover/.test(js), 'app.js: upload не шлёт base64 на /api/library/cover');

    // display: lazy-миниатюра в таблице Библиотеки (0.91/B7 — coverUrl из проекции)
    assert.ok(/g\.coverUrl \? '<img class="cover-thumb" loading="lazy"/.test(js), 'app.js: нет lazy <img> по coverUrl');
    assert.ok(/\/api\/library\/cover\//.test(js), 'app.js: нет обращения к /api/library/cover/');
    assert.ok(/meta=1/.test(js), 'app.js: нет поллинга ?meta=1');
    assert.ok(/<th>Обложка<\/th>/.test(html), 'index.html: нет колонки «Обложка»');

    // BGM-карточка: <audio>, плейлист, контролы
    assert.ok(/<audio id="bgmAudio">/.test(html), 'index.html: нет <audio id="bgmAudio">');
    for (const el of ['bgmGame', 'bgmList', 'bgmPlay', 'bgmPrev', 'bgmNext', 'bgmVolume', 'bgmNow']) {
      assert.ok(html.includes('id="' + el + '"'), 'index.html: нет #' + el);
    }
    assert.ok(/\/api\/bgm\/list\?gameExe=/.test(js), 'app.js: нет запроса /api/bgm/list');
    assert.ok(/bgmAudioEl\.play\(\)/.test(js), 'app.js: нет play() у <audio>');
    assert.ok(/bgmAudioEl\.volume = Number/.test(js), 'app.js: нет громкости');

    console.log('covers.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});