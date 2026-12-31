'use strict';
// Round-trip тест writer'а patch.xp3 (server/xp3write.js):
// build -> чтение через существующий server/xp3.js openXp3 -> содержимое совпадает.
// Плюс заголовочные байты (cushion v2) и интеграция mode='patch' в /api/krkr/translate.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildXp3, writePatchFromDir, adler32, mergePatchXp3 } = require('../server/xp3write');
const { openXp3 } = require('../server/xp3');
const scn = require('../server/scn');

// --- 1) Заголовок v2: magic, cushion 0x17, версия 1, маркер 0x80 ---
const simple = buildXp3([{ name: 'scenario/test.ks', data: Buffer.from('テスト', 'utf16le') }]);
assert.ok(simple.slice(0, 11).equals(Buffer.from([0x58, 0x50, 0x33, 0x0d, 0x0a, 0x20, 0x0a, 0x1a, 0x8b, 0x67, 0x01])), 'magic');
assert.strictEqual(Number(simple.readBigInt64LE(0x0b)), 0x17, 'cushion int64 0x17');
assert.strictEqual(simple.readInt32LE(0x13), 1, 'версия 1');
assert.strictEqual(simple.readUInt8(0x17), 0x80, 'маркер KiriKiri Z 0x80');

// --- 2) Round-trip: write -> openXp3 -> содержимое совпадает ---
const arc = openXp3(simple);
assert.deepStrictEqual(arc.names(), ['scenario/test.ks']);
assert.ok(arc.has('scenario/test.ks'));
assert.ok(arc.read('scenario/test.ks').equals(Buffer.from('テスト', 'utf16le')), 'round-trip текста');

// --- 3) Дерево файлов: writePatchFromDir -> patch.xp3 читается и совпадает ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-xp3w-'));
const src = path.join(tmp, 'src');
fs.mkdirSync(path.join(src, 'scenario'), { recursive: true });
const ksBuf = scn.encodeKsUtf16('*start\r\nこんにちは世界\r\n');
fs.writeFileSync(path.join(src, 'scenario', 'newgame.ks'), ksBuf);
fs.writeFileSync(path.join(src, 'scenario', 'empty.ks'), Buffer.alloc(0));
const binBuf = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x80]);
fs.writeFileSync(path.join(src, 'bin.dat'), binBuf);
const patchPath = path.join(tmp, 'patch.xp3');
const written = writePatchFromDir(patchPath, src);
assert.ok(written > 0 && fs.existsSync(patchPath), 'patch.xp3 записан');
const arc2 = openXp3(fs.readFileSync(patchPath));
assert.deepStrictEqual(arc2.names().slice().sort(), ['bin.dat', 'scenario/empty.ks', 'scenario/newgame.ks']);
assert.ok(arc2.read('scenario/newgame.ks').equals(ksBuf), 'utf16le .ks совпадает');
assert.ok(arc2.read('bin.dat').equals(binBuf), 'бинарные данные совпадают');
assert.strictEqual(arc2.read('scenario/empty.ks').length, 0, 'пустой файл');

// --- 4) Опции: compress=false (raw-сегменты) и compressIndex=true ---
const rawSeg = buildXp3([{ name: 'a.ks', data: Buffer.from('raw test', 'utf8') }], { compress: false });
assert.ok(openXp3(rawSeg).read('a.ks').equals(Buffer.from('raw test', 'utf8')), 'raw-сегменты читаются');
const cidx = buildXp3([{ name: 'a.ks', data: Buffer.from('compressed index', 'utf8') }], { compressIndex: true });
assert.ok(openXp3(cidx).read('a.ks').equals(Buffer.from('compressed index', 'utf8')), 'сжатый индекс читается');

// --- 5) adler32: контрольные векторы ---
assert.strictEqual(adler32(Buffer.alloc(0)), 1, 'adler32 пустого = 1');
assert.strictEqual(adler32(Buffer.from('a')), 0x620062, 'adler32("a") = 0x620062');

// --- 5b) mergePatchXp3: записи игрового patch.xp3 сохраняются, переводы перезаписывают ---
// (Живой грабли: Leane 2 ставит свой patch.xp3 с scrollback.png + event CG;
//  слепая запись поверх роняет KAG3 на старте — merge это чинит.)
const baseBuf = buildXp3([
  { name: 'scrollback.png', data: Buffer.from([1, 2, 3]) },
  { name: 'scenario/newgame.ks', data: scn.encodeKsUtf16('JP') },
]);
const mergedBuf = buildXp3(mergePatchXp3(baseBuf, [
  { name: 'scenario/newgame.ks', data: scn.encodeKsUtf16('RU') },
  { name: 'scenario/extra.ks', data: scn.encodeKsUtf16('new') },
]));
const mar = openXp3(mergedBuf);
assert.deepStrictEqual(mar.names().slice().sort(), ['scenario/extra.ks', 'scenario/newgame.ks', 'scrollback.png']);
assert.ok(mar.read('scrollback.png').equals(Buffer.from([1, 2, 3])), 'существующая запись сохранена');
assert.strictEqual(scn.decodeKs(mar.read('scenario/newgame.ks')).text, 'RU', 'перевод перезаписывает своё имя');
const noBase = buildXp3(mergePatchXp3(null, [{ name: 'a.ks', data: Buffer.from('x', 'utf8') }]));
assert.deepStrictEqual(openXp3(noBase).names(), ['a.ks'], 'null existing = обычный build');
const broken = buildXp3(mergePatchXp3(Buffer.from([0, 1, 2, 3]), [{ name: 'a.ks', data: Buffer.from('x', 'utf8') }]));
assert.deepStrictEqual(openXp3(broken).names(), ['a.ks'], 'битый existing = только новые записи');

// --- 6) Интеграция: /api/krkr/translate c mode='patch' пишет patch.xp3 в каталог игры ---
const { createApp } = require('../server/index');
const mockFetch = async (url) => {
  if (String(url).includes('translate_a/single')) {
    const q = decodeURIComponent(String(url).split('q=')[1] || '');
    return { ok: true, json: async () => [[['[RUS]' + q, q]]] };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: mockFetch
});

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

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // Фейковая арховая игра: data.xp3 со сценарием внутри.
    const gameDir = path.join(tmp, 'game');
    fs.mkdirSync(path.join(gameDir, 'data'), { recursive: true });
    const ksText = '*start\r\n@message jpg=logo.jpg\r\nこんにちは世界\r\n';
    fs.writeFileSync(path.join(gameDir, 'data.xp3'),
      buildXp3([{ name: 'scenario/newgame.ks', data: scn.encodeKsUtf16(ksText) }]));
    // Игра ставит свой patch.xp3 (игровые ресурсы) — merge обязан сохранить его записи.
    fs.writeFileSync(path.join(gameDir, 'patch.xp3'),
      buildXp3([{ name: 'sentinel.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }]));

    const r = await req(port, 'POST', '/api/krkr/translate', { gameDir, mode: 'patch' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual(r.json.via, 'patch');
    assert.ok(r.json.changed >= 1, 'переведено хотя бы одну строку');

    // patch.xp3 в каталоге игры — валидный xp3 с переведённым сценарием.
    const pp = path.join(gameDir, 'patch.xp3');
    assert.ok(fs.existsSync(pp), 'patch.xp3 создан в каталоге игры');
    const parc = openXp3(fs.readFileSync(pp));
    assert.ok(parc.has('sentinel.png'), 'запись игрового patch.xp3 сохранена (merge)');
    assert.ok(parc.has('scenario/newgame.ks'));
    const { text } = scn.decodeKs(parc.read('scenario/newgame.ks'));
    assert.ok(text.includes('[RUS]こんにちは世界'), 'перевод внутри patch.xp3');
    // Hook-файлы не нужны: patch.xp3 монтируется выше data.xp3 сам.
    assert.ok(!fs.existsSync(path.join(gameDir, 'AfterInit2.tjs')), 'без hook-файлов');

    console.log('xp3write.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});