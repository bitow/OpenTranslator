'use strict';
// Тесты BGM-плеера: скан папки игры на фикстурах + HTTP
// эндпоинты /api/bgm/list и /api/bgm/file (включая Range/206).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scanGameAudio, resolveTrack, AUDIO_EXT } = require('../server/bgm');
const { createApp } = require('../server/index');

// ---- фикстуры: «игра» с аудио в разных раскладках движков ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-bgm-'));
const gameDir = path.join(tmp, 'Game');
fs.mkdirSync(path.join(gameDir, 'audio', 'bgm'), { recursive: true }); // MV/MZ
fs.mkdirSync(path.join(gameDir, 'renpy', 'common'), { recursive: true }); // Ren'Py
fs.writeFileSync(path.join(gameDir, 'Game.exe'), 'MZ-fixture');
fs.writeFileSync(path.join(gameDir, 'audio', 'bgm', 'title.ogg'), 'ogg-bytes-1');
fs.writeFileSync(path.join(gameDir, 'audio', 'bgm', 'battle.mp3'), 'mp3-bytes');
fs.writeFileSync(path.join(gameDir, 'audio', 'se.wav'), 'wav-bytes');
fs.writeFileSync(path.join(gameDir, 'audio', 'notes.txt'), 'не аудио');
fs.writeFileSync(path.join(gameDir, 'renpy', 'common', '_silence.ogg'), 'техзаглушка');
fs.writeFileSync(path.join(gameDir, 'renpy', 'game.ogg'), 'renpy-трек');

const exe = path.join(gameDir, 'Game.exe');

// ---- scanGameAudio: только ogg/mp3/wav, без renpy/common, сортировка ----
const tracks = scanGameAudio(exe);
const rels = tracks.map(t => t.rel);
assert.ok(rels.includes('audio/bgm/title.ogg'), 'ogg из audio/bgm найден');
assert.ok(rels.includes('audio/bgm/battle.mp3'), 'mp3 найден');
assert.ok(rels.includes('audio/se.wav'), 'wav найден');
assert.ok(rels.includes('renpy/game.ogg'), 'ogg в папке renpy найден');
assert.ok(!rels.includes('audio/notes.txt'), 'txt отброшен');
assert.ok(!rels.includes('renpy/common/_silence.ogg'), 'renpy/common пропущен');
assert.deepStrictEqual(rels, rels.slice().sort((a, b) => a.localeCompare(b)), 'сортировка по rel');
for (const t of tracks) {
  assert.ok(AUDIO_EXT[path.extname(t.name).toLowerCase()], 'mime есть у ' + t.name);
  assert.ok(t.size > 0, 'size > 0 у ' + t.name);
}
// папка без аудио / несуществующий exe — пустой список, без исключения
assert.deepStrictEqual(scanGameAudio(path.join(tmp, 'nope', 'Game.exe')), []);

// ---- resolveTrack: защита от ../-тревела ----
assert.ok(resolveTrack(exe, 'audio/bgm/title.ogg'), 'валидный rel разрешается');
assert.strictEqual(resolveTrack(exe, '../../etc/passwd'), null, 'травелень отсечён');
assert.strictEqual(resolveTrack(exe, 'nope.ogg'), null, 'нет файла -> null');
assert.strictEqual(resolveTrack(exe, ''), null, 'пустой rel -> null');

// ---- HTTP: /api/bgm/list + /api/bgm/file ----
const libFile = path.join(tmp, 'library.json');
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: libFile,
  trsDir: path.join(tmp, 'trs'),
  publicDir: path.join(__dirname, '..', 'public')
});

function req(port, p, headers) {
  return new Promise((resolve, reject) => {
    require('http').get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // запись библиотеки с exe фикстуры
    app.library.add({ name: 'BGM-фикстура', exe: exe });

    // list: без gameExe -> 400
    const bad = await req(port, '/api/bgm/list');
    assert.strictEqual(bad.code, 400);

    // list: полный плейлист
    const list = await req(port, '/api/bgm/list?gameExe=' + encodeURIComponent(exe));
    assert.strictEqual(list.code, 200);
    const doc = JSON.parse(list.body.toString());
    assert.strictEqual(doc.count, tracks.length);
    assert.ok(doc.tracks[0].url.startsWith('/api/bgm/file?gameExe='), 'url ведёт на /api/bgm/file');

    // file: 200 + правильные байты и MIME
    const t0 = doc.tracks.find(t => t.rel === 'audio/bgm/title.ogg');
    const audio = await req(port, t0.url);
    assert.strictEqual(audio.code, 200);
    assert.strictEqual(audio.headers['content-type'], 'audio/ogg');
    assert.strictEqual(audio.body.toString(), 'ogg-bytes-1');

    // file: Range -> 206 + Content-Range
    const part = await req(port, t0.url, { Range: 'bytes=0-3' });
    assert.strictEqual(part.code, 206);
    assert.strictEqual(part.headers['content-range'], 'bytes 0-3/' + Buffer.byteLength('ogg-bytes-1'));
    assert.strictEqual(part.body.toString(), 'ogg-');

    // file: несуществующий трек -> 404; тревелень -> 404
    const miss = await req(port, '/api/bgm/file?gameExe=' + encodeURIComponent(exe) + '&rel=nope.ogg');
    assert.strictEqual(miss.code, 404);
    const trav = await req(port, '/api/bgm/file?gameExe=' + encodeURIComponent(exe) + '&rel=' + encodeURIComponent('../../secret.mp3'));
    assert.strictEqual(trav.code, 404);

    console.log('bgm.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});