'use strict';
// Тесты : writer packPak (round-trip через readPak + хэш-валидация
// как у UE), locres-кодек, launch-шов uePatchArgs, эндпоинт /api/ue/translate.
// Синтетические .pak/.locres собираются вручную — zero-dep (assert),
// по образцу tests/ue.test.js.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const http = require('http');

const ue = require('../server/ue');
const { packPak } = require('../server/uepakwrite');
const { parseLocres, serializeLocres, translateLocres } = require('../server/uelocres');
const launchLib = require('../server/launch');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-uepak-'));
const sha1 = (b) => crypto.createHash('sha1').update(b).digest();

// Футер: ищем магию обратным сканом (как readFooter в ue.js).
function footerOf(buf) {
  for (let i = buf.length - 4; i >= 0; i--) {
    if (buf[i] === 0xe1 && buf[i + 1] === 0x12 && buf[i + 2] === 0x6f && buf[i + 3] === 0x5a) {
      const version = buf.readInt32LE(i + 4);
      if (version < 1 || version > 15) continue;
      const indexOffset = Number(buf.readBigUInt64LE(i + 8));
      const indexSize = Number(buf.readBigUInt64LE(i + 16));
      if (indexSize <= 0 || indexOffset + indexSize > buf.length) continue;
      return { magicAbs: i, version, indexOffset, indexSize, indexHash: buf.slice(i + 24, i + 44) };
    }
  }
  return null;
}

// Синтетический locres v3 (как живые: таблица строк + ссылки по индексу).
function synthLocresDoc() {
  return {
    version: 3, hasMagic: true, entriesCount: 2,
    namespaces: [{
      nameHash: Buffer.from([0x11, 0x22, 0x33, 0x44]), name: 'Game',
      keys: [
        { keyHash: Buffer.from([1, 2, 3, 4]), key: 'MENU_START', sourceStringHash: Buffer.from([5, 6, 7, 8]), stringIndex: 0 },
        { keyHash: Buffer.from([9, 10, 11, 12]), key: 'MENU_QUIT', sourceStringHash: Buffer.from([13, 14, 15, 16]), stringIndex: 1 }
      ]
    }],
    table: [{ value: 'Start game', refCount: 1 }, { value: 'Quit', refCount: 1 }],
    tableOffset: -1
  };
}

async function main() {
  // --- 1. packPak: round-trip v5/v9/v11 (stored + zlib) + хэши как у UE ---
  for (const version of [5, 9, 11]) {
    const text = Buffer.from('dialogue line Привет, UE', 'utf8');
    const buf = packPak({
      version,
      entries: [
        { path: 'Game/Content/Text/a.txt', data: text },
        { path: 'Game/Content/Text/b.bin', data: text, compress: 'zlib' }
      ]
    });
    const p = path.join(tmp, 'rt-v' + version + '.pak');
    fs.writeFileSync(p, buf);
    const arch = ue.readPak(p);
    assert.strictEqual(arch.version, version, 'версия пака');
    assert.ok(arch.readEntry('Game/Content/Text/a.txt').equals(text), 'stored round-trip v' + version);
    assert.ok(arch.readEntry('Game/Content/Text/b.bin').equals(text), 'zlib round-trip v' + version);
    // Хэши — как проверяет UE при маунте/чтении:
    //  a) IndexHash футера == SHA1(области индекса) (DecryptAndValidateIndex);
    //  b) FDI-hash == SHA1(FDI) — для v10+;
    //  c) hash в локальном заголовке записи == SHA1(payload на диске).
    const f = footerOf(buf);
    assert.ok(f, 'футер найден v' + version);
    assert.ok(f.indexHash.equals(sha1(buf.slice(f.indexOffset, f.indexOffset + f.indexSize))),
      'IndexHash == SHA1(индекса) v' + version);
    if (version >= 10) {
      const idx = buf.slice(f.indexOffset, f.indexOffset + f.indexSize);
      let pos = 0;
      const mlen = idx.readInt32LE(pos); pos += 4 + mlen; // MountPoint (ANSI)
      pos += 4;  // NumEntries
      pos += 8;  // PathHashSeed
      const hasPhi = idx.readUInt32LE(pos); pos += 4;
      if (hasPhi) pos += 8 + 8 + 20;
      const hasFdi = idx.readUInt32LE(pos); pos += 4;
      assert.strictEqual(hasFdi, 1, 'bHasFullDirectoryIndex=1');
      const fdiOff = Number(idx.readBigUInt64LE(pos)); pos += 8;
      const fdiSize = Number(idx.readBigUInt64LE(pos)); pos += 8;
      const fdiHash = idx.slice(pos, pos + 20);
      assert.ok(fdiHash.equals(sha1(buf.slice(fdiOff, fdiOff + fdiSize))), 'FDI hash == SHA1(FDI)');
    }
    const fd = fs.openSync(p, 'r');
    for (const e of arch.entries) {
      if (e.deleted) continue;
      const hashBuf = Buffer.alloc(20);
      fs.readSync(fd, hashBuf, 0, 20, e.offset + 28); // offset8+size8+usize8+compIdx4 => hash@28
      const expected = e.name.endsWith('.bin') ? zlib.deflateSync(text) : text;
      assert.ok(hashBuf.equals(sha1(expected)), 'hash записи == SHA1(payload): ' + e.name);
    }
    fs.closeSync(fd);
    arch.close();
  }

  // --- 1b. 0.87: multi-block zlib (>64 КБ) — encoded-запись v10/v11 обязана
  // нести размеры блоков (раньше их не было → запись читалась со сдвигом).
  for (const version of [10, 11]) {
    const big = Buffer.alloc(200 * 1024);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >> 8) + (i & 7)) & 0xff;
    const buf = packPak({ version, entries: [{ path: 'Game/Content/Text/big.bin', data: big, compress: 'zlib' }] });
    const p = path.join(tmp, 'rt-big-v' + version + '.pak');
    fs.writeFileSync(p, buf);
    const arch = ue.readPak(p);
    assert.ok(arch.readEntry('Game/Content/Text/big.bin').equals(big), 'multi-block zlib round-trip v' + version);
    arch.close();
  }

  // --- 2. locres-кодек: serialize->parse identity + перевод через trFn ---
  const bytes = serializeLocres(synthLocresDoc());
  const back = parseLocres(bytes);
  assert.strictEqual(back.version, 3);
  assert.strictEqual(back.table.length, 2);
  assert.strictEqual(back.table[0].value, 'Start game');
  assert.strictEqual(back.namespaces[0].keys[0].key, 'MENU_START');
  assert.ok(back.namespaces[0].keys[0].keyHash.equals(Buffer.from([1, 2, 3, 4])), 'keyHash сохранён');
  const tr = await translateLocres(bytes, async (t) => '[RU] ' + t, {});
  assert.strictEqual(tr.changed, 2, 'обе строки переведены');
  const trBack = parseLocres(tr.buf);
  assert.strictEqual(trBack.table[0].value, '[RU] Start game');
  assert.strictEqual(trBack.namespaces[0].keys[0].key, 'MENU_START', 'ключ не тронут');
  assert.ok(trBack.namespaces[0].keys[0].keyHash.equals(Buffer.from([1, 2, 3, 4])), 'keyHash не тронут');
  // Кириллица => UTF-16 FString, читается обратно корректно
  const trCy = await translateLocres(bytes, async () => 'Начать игру', {});
  const trCyBack = parseLocres(trCy.buf);
  assert.strictEqual(trCyBack.table[0].value, 'Начать игру');

  // --- 3. launch-шов uePatchArgs: копия оверлея в Content/Paks + откат ---
  const gameDir = path.join(tmp, 'uegame');
  const paksDir = path.join(gameDir, 'Proj', 'Content', 'Paks');
  fs.mkdirSync(paksDir, { recursive: true });
  const exe = path.join(gameDir, 'Game.exe');
  fs.writeFileSync(exe, 'MZ');
  // базовый пак с locres-записью (как у настоящей UE-игры)
  fs.writeFileSync(path.join(paksDir, 'pakchunk0-Windows.pak'),
    packPak({ version: 11, entries: [{ path: 'Game/Content/Localization/Game/en/Game.locres', data: serializeLocres(synthLocresDoc()) }] }));
  const overlay = path.join(paksDir, 'OpenTranslator_1_P.pak');
  // без patch.pak — шов молчит, оверлея нет
  assert.strictEqual(launchLib.uePatchArgs(exe), '');
  assert.ok(!fs.existsSync(overlay), 'без patch.pak оверлея нет');
  // кладём patch.pak (переведённый locres) — шов копирует оверлей
  const trBytes = (await translateLocres(serializeLocres(synthLocresDoc()), async (t) => '[RU] ' + t, {})).buf;
  fs.mkdirSync(path.join(gameDir, 'ot-tr', 'ue'), { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'ot-tr', 'ue', 'patch.pak'),
    packPak({ version: 11, entries: [{ path: 'Game/Content/Localization/Game/en/Game.locres', data: trBytes }] }));
  assert.strictEqual(launchLib.uePatchArgs(exe), '', 'шов не добавляет аргументов');
  assert.ok(fs.existsSync(overlay), 'оверлей положен в Content/Paks');
  const oarch = ue.readPak(overlay);
  const oloc = parseLocres(oarch.readEntry('Game/Content/Localization/Game/en/Game.locres'));
  assert.strictEqual(oloc.table[0].value, '[RU] Start game', 'оверлей содержит перевод');
  oarch.close();
  // откат: удалили patch.pak — шов снимает оверлей (чужие _P.pak не трогает)
  fs.unlinkSync(path.join(gameDir, 'ot-tr', 'ue', 'patch.pak'));
  launchLib.uePatchArgs(exe);
  assert.ok(!fs.existsSync(overlay), 'оверлей снят (откат)');

  // --- 4. эндпоинт /api/ue/translate: мост (mock google) => patch.pak ---
  const mockFetch = async (url) => {
    if (String(url).includes('translate_a/single')) {
      const q = decodeURIComponent(String(url).split('q=')[1] || '');
      return { ok: true, json: async () => [[['[RU] ' + q, q]]] };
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
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const post = (p, body) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const r = http.request({
      host: '127.0.0.1', port, path: p, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
    }, (res) => {
      let acc = ''; res.on('data', (c) => { acc += c; });
      res.on('end', () => { try { resolve({ code: res.statusCode, json: JSON.parse(acc) }); } catch (e) { resolve({ code: res.statusCode, text: acc }); } });
    });
    r.on('error', reject);
    r.end(data);
  });
  const resp = await post('/api/ue/translate', { gameExe: exe, from: 'en', to: 'ru', limit: 10 });
  assert.strictEqual(resp.code, 200, 'эндпоинт 200: ' + JSON.stringify(resp.json || resp.text));
  assert.ok(resp.json.ok);
  assert.ok(resp.json.translated >= 1, 'строчки переведены: ' + resp.json.translated);
  assert.ok(fs.existsSync(resp.json.patch), 'patch.pak записан');
  const parch = ue.readPak(resp.json.patch);
  const ploc = parseLocres(parch.readEntry('Game/Content/Localization/Game/en/Game.locres'));
  assert.ok(String(ploc.table[0].value).startsWith('[RU]'), 'значение переведено: ' + ploc.table[0].value);
  parch.close();
  // шов после эндпоинта: при запуске оверлей появляется в Content/Paks
  assert.strictEqual(launchLib.uePatchArgs(exe), '');
  assert.ok(fs.existsSync(overlay), 'оверлей доставлен швом');
  app.server.close();

  console.log('ue-pak.test.js: OK');
}

main().catch((e) => { console.error('ue-pak.test.js FAIL:', e); process.exitCode = 1; });