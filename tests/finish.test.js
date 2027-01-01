'use strict';
// ============================================================
// Тесты доделок: правка записи игры (шрифт/локаль), поиск обложек
// (Steam-прокси), загрузка BGM, скачивание из ФМ, скриншот в отчёте
// об ошибке, дефолты uiZoom/libraryRoots, parseShot.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server/index');
const { parseShot, compilePrompt } = require('../server/errorreport');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-finish-'));
const gameDir = path.join(tmp, 'Game');
fs.mkdirSync(gameDir, { recursive: true });
const exe = path.join(gameDir, 'Game.exe');
fs.writeFileSync(exe, 'MZ');
// PNG 1x1
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
fs.writeFileSync(path.join(gameDir, 'big.bin'), Buffer.alloc(3 * 1024 * 1024, 7));

// --- parseShot + промпт со скриншотом ---
assert.strictEqual(parseShot('data:text/html;base64,AAAA'), null, 'не картинка -> null');
assert.strictEqual(parseShot('data:image/png;base64,@@@@'), null, 'битый base64 -> null');
assert.strictEqual(parseShot(''), null, 'пусто -> null');
const sh0 = parseShot('data:image/png;base64,' + PNG.toString('base64'));
assert.ok(sh0 && sh0.ext === '.png' && sh0.buf.length === PNG.length, 'png разобран');
assert.strictEqual(parseShot('data:image/jpeg;base64,' + PNG.toString('base64')).ext, '.jpg', 'jpeg -> .jpg');
assert.ok(/скриншот/i.test(compilePrompt({ type: 'hook', description: 'x', hasShot: true })), 'промпт упоминает скриншот');
assert.ok(!/скриншот/i.test(compilePrompt({ type: 'hook', description: 'x' })), 'без hasShot — не упоминает');

// --- мок fetch: Steam search + скачивание обложки ---
const calls = [];
const fetchImpl = async (url) => {
  calls.push(String(url));
  if (String(url).indexOf('storesearch') >= 0) {
    return { ok: true, status: 200, json: async () => ({ items: [
      { id: 1, name: 'Game', tiny_image: 'https://cdn.cloudflare.steamstatic.com/steam/apps/1/header.jpg' },
      { id: 2, name: 'Bad', tiny_image: 'https://evil.example/x.jpg' }
    ] }) };
  }
  if (String(url).indexOf('steamstatic.com') >= 0) {
    return { ok: true, status: 200, arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.length) };
  }
  return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
};

const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  mapperFile: path.join(tmp, 'mappings.json'),
  cheatsDir: path.join(tmp, 'cheats'),
  glossaryDir: path.join(tmp, 'glossary'),
  collectionsDir: path.join(tmp, 'collections'),
  errorReportDir: path.join(tmp, 'error-reports'),
  publicDir: path.join(__dirname, '..', 'public'),
  dataRoot: tmp,
  fetchImpl: fetchImpl
});

function req(port, p, method, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: p, method: method || 'GET',
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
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
    // 1) дефолты конфига
    assert.strictEqual(app.config.get('uiZoom'), 100, 'uiZoom по умолчанию 100');
    assert.deepStrictEqual(app.config.get('libraryRoots'), [], 'libraryRoots по умолчанию []');

    // 2) library/update
    const g = app.library.add({ name: 'G', exe: exe });
    let r = await req(port, '/api/library/update', 'POST', { id: g.id, patch: { fontFamily: 'f.ttf', fontScale: 120, forceLocale: 'ja' } });
    assert.strictEqual(r.code, 200);
    let doc = JSON.parse(r.body.toString());
    assert.strictEqual(doc.game.fontFamily, 'f.ttf');
    assert.strictEqual(doc.game.fontScale, 120);
    assert.strictEqual(doc.game.forceLocale, 'ja');
    r = await req(port, '/api/library/update', 'POST', { id: g.id, patch: { fontScale: '', forceLocale: 'default', fontFamily: '' } });
    doc = JSON.parse(r.body.toString());
    assert.ok(!('fontScale' in doc.game) && !('forceLocale' in doc.game) && !('fontFamily' in doc.game), 'сброс полей');
    r = await req(port, '/api/library/update', 'POST', { id: g.id, patch: { fontScale: 10 } });
    assert.strictEqual(r.code, 400, 'fontScale вне 50..200 -> 400');
    r = await req(port, '/api/library/update', 'POST', { id: 'nope', patch: {} });
    assert.strictEqual(r.code, 404, 'неизвестная игра -> 404');

    // 3) поиск обложек (Steam-прокси): не-steamstatic отфильтрован
    r = await req(port, '/api/cover/search?q=Game');
    assert.strictEqual(r.code, 200);
    doc = JSON.parse(r.body.toString());
    assert.strictEqual(doc.items.length, 1, 'только steamstatic-картинка');
    assert.ok(doc.items[0].img.indexOf('steamstatic.com') > 0);
    assert.ok(calls.some(u => u.indexOf('store.steampowered.com/api/storesearch') > 0), 'поиск в Steam вызван');
    r = await req(port, '/api/cover/search');
    assert.strictEqual(r.code, 400, 'без q -> 400');

    // 4) cover-url: скачивание и сохранение в запись; чужие хосты/схемы отсекаются
    r = await req(port, '/api/library/cover-url', 'POST', { id: g.id, url: 'https://cdn.cloudflare.steamstatic.com/steam/apps/1/header.jpg' });
    assert.strictEqual(r.code, 200);
    assert.ok(String(app.library.get(g.id).coverFile || '').indexOf(g.id + '.') === 0, 'обложка сохранена в data/covers/<id>.<ext> (0.91/B7)');
    assert.ok(app.library.get(g.id).cover === undefined, 'base64 не в записи библиотеки');
    r = await req(port, '/api/library/cover-url', 'POST', { id: g.id, url: 'https://evil.example/x.jpg' });
    assert.strictEqual(r.code, 400, 'чужой хост -> 400');
    r = await req(port, '/api/library/cover-url', 'POST', { id: g.id, url: 'http://cdn.cloudflare.steamstatic.com/x.jpg' });
    assert.strictEqual(r.code, 400, 'http -> 400');

    // 5) BGM: upload -> list (с user-треком) -> stream; фейки/расширения отсекаются
    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(32, 1)]);
    r = await req(port, '/api/bgm/upload', 'POST', { name: 'my.ogg', data: 'data:audio/ogg;base64,' + ogg.toString('base64') });
    assert.strictEqual(r.code, 200);
    doc = JSON.parse(r.body.toString());
    assert.strictEqual(doc.name, 'my.ogg');
    const st = await req(port, '/api/bgm/user?name=my.ogg');
    assert.strictEqual(st.code, 200, 'стрим user-трека');
    assert.strictEqual(st.body.slice(0, 4).toString('latin1'), 'OggS');
    const list = await req(port, '/api/bgm/list?gameExe=' + encodeURIComponent(exe));
    const ld = JSON.parse(list.body.toString());
    assert.ok(ld.tracks.some(t => t.user && t.url.indexOf('/api/bgm/user?name=') === 0), 'user-трек в плейлисте');
    r = await req(port, '/api/bgm/upload', 'POST', { name: 'x.txt', data: 'AAAA' });
    assert.strictEqual(r.code, 400, 'не аудио -> 400');
    r = await req(port, '/api/bgm/upload', 'POST', { name: 'fake.ogg', data: 'AAAA' });
    assert.strictEqual(r.code, 400, 'чужой magic -> 400');

    // 6) ФМ: скачивание файла > 2 МБ (без лимита предпросмотра) + защита от ../ 
    r = await req(port, '/api/fm/download?gameExe=' + encodeURIComponent(exe) + '&file=big.bin');
    assert.strictEqual(r.code, 200, 'скачивание большого файла');
    assert.strictEqual(r.body.length, 3 * 1024 * 1024, 'файл целиком');
    assert.ok(/attachment/.test(String(r.headers['content-disposition'] || '')), 'Content-Disposition attachment');
    r = await req(port, '/api/fm/download?gameExe=' + encodeURIComponent(exe) + '&file=../secret.txt');
    assert.ok(r.code >= 400, 'traversal отсечён');

    // 7) отчёт об ошибке: compile с hasShot + save со скриншотом
    r = await req(port, '/api/error-report/compile', 'POST', { type: 'hook', description: 'не переводится', hasShot: true });
    doc = JSON.parse(r.body.toString());
    assert.ok(doc.ok && /скриншот/i.test(doc.prompt), 'промпт: скриншот приложен');
    r = await req(port, '/api/error-report/save', 'POST', { type: 'hook', description: 'd', prompt: 'p', reply: 'r', shot: 'data:image/png;base64,' + PNG.toString('base64') });
    doc = JSON.parse(r.body.toString());
    assert.ok(doc.ok && /\.png$/.test(doc.shot), 'скриншот сохранён рядом: ' + doc.shot);
    assert.ok(fs.existsSync(path.join(tmp, 'error-reports', doc.shot)), 'файл скриншота на диске');
    const saved = JSON.parse(fs.readFileSync(doc.file, 'utf8'));
    assert.strictEqual(saved.shot, doc.shot, 'в JSON отчёта есть поле shot');
    assert.ok(!('shotDataUrl' in saved), 'data URL не пишется в JSON');

    // 8) godot/build: валидация параметров
    r = await req(port, '/api/godot/build', 'POST', { id: g.id, entry: '' });
    assert.strictEqual(r.code, 400, 'без entry -> 400');
    r = await req(port, '/api/godot/build', 'POST', { id: 'nope', entry: 'x.po' });
    assert.strictEqual(r.code, 400, 'без exe -> 400');

    // 9) config: libraryRoots и uiZoom сохраняются
    r = await req(port, '/api/config', 'POST', { libraryRoots: ['D:/Games'], uiZoom: 110 });
    assert.strictEqual(r.code, 200);
    const cfg = JSON.parse((await req(port, '/api/config')).body.toString());
    assert.deepStrictEqual(cfg.libraryRoots, ['D:/Games']);
    assert.strictEqual(cfg.uiZoom, 110);

    console.log('finish.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error('finish.test.js FAIL:', e && e.stack || e);
    app.server.close();
    process.exitCode = 1;
  }
});
