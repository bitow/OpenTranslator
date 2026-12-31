'use strict';
// Тесты Unity IL2CPP-хука: детект по фикстурам каталогов
// (modern/legacy-раскладки, PE machine, зашифрованные метаданные,
// Mono-исключение) + установка скелета installIl2CppHook + интеграция
// /api/launch.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { detectUnityIl2Cpp, readPeArch, readMetadataInfo, METADATA_MAGIC } = require('../server/unity-il2cpp');
const { installIl2CppHook } = require('../server/launch');
const { detectUnityMono } = require('../server/unity');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-il2cpp-'));

// Фикстура «OpenTranslator»: заготовки хука в hooks/unity/.
const OT = path.join(tmp, 'ot');
fs.mkdirSync(path.join(OT, 'hooks', 'unity', 'il2cpp'), { recursive: true });
fs.writeFileSync(path.join(OT, 'hooks', 'unity', 'il2cpp', 'melonloader_config.ini'),
  '[General]\nenabled = true\nstrategy = melonloader\n', 'utf8');
fs.writeFileSync(path.join(OT, 'hooks', 'unity', 'IL2CPP-README.md'),
  '# IL2CPP-хук — стратегия MelonLoader (фикстура)', 'utf8');

// Собрать минимальный PE-заголовок с указанным machine (для readPeArch):
// 'MZ' + e_lfanew + 'PE\0\0' + machine.
function makePe(machine) {
  const buf = Buffer.alloc(128);
  buf.write('MZ', 0, 'latin1');
  buf.writeUInt32LE(64, 0x3C); // e_lfanew
  buf.write('PE\0\0', 64, 'latin1');
  buf.writeUInt16LE(machine, 68);
  return buf;
}

// Создать псевдо-игру Unity IL2CPP: <exe> + GameAssembly.dll +
// <Exe>_Data/<layout>/Metadata/global-metadata.dat.
// layout: 'modern' (il2cpp_data) | 'legacy' (IL2CPP/Data/Managed).
// opts: { machine, encrypted, dataName, exeName }
function makeIl2CppGame(dir, exeName, opts) {
  const o = opts || {};
  const exe = o.exeName || exeName;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, exe + '.exe'), 'x', 'utf8');
  // GameAssembly.dll с PE-заголовком (machine по умолчанию x64).
  fs.writeFileSync(path.join(dir, 'GameAssembly.dll'), makePe(o.machine === null ? 0 : (o.machine || 0x8664)));
  const dataName = o.dataName || (exe + '_Data');
  const metaRel = o.layout === 'legacy'
    ? ['IL2CPP', 'Data', 'Managed', 'Metadata']
    : ['il2cpp_data', 'Metadata'];
  const metaDir = path.join(dir, dataName, ...metaRel);
  fs.mkdirSync(metaDir, { recursive: true });
  const head = Buffer.alloc(8);
  head.writeUInt32LE(o.encrypted ? 0x12345678 : METADATA_MAGIC, 0);
  head.writeUInt32LE(o.version || 29, 4);
  fs.writeFileSync(path.join(metaDir, 'global-metadata.dat'), Buffer.concat([head, Buffer.alloc(64)]));
  return path.join(dir, exe + '.exe');
}

// 1. Modern-раскладка (il2cpp_data — 53 игры inventory): детект полный.
const g1 = path.join(tmp, 'game1');
const exe1 = makeIl2CppGame(g1, 'Game');
const info1 = detectUnityIl2Cpp(exe1);
assert.ok(info1, 'IL2CPP modern детектится');
assert.strictEqual(info1.gameRoot, g1);
assert.strictEqual(info1.metadataLayout, 'modern');
assert.ok(info1.metadataFile.endsWith(path.join('il2cpp_data', 'Metadata', 'global-metadata.dat')));
assert.strictEqual(info1.metadataOk, true);
assert.strictEqual(info1.metadataVersion, 29);
assert.strictEqual(info1.arch, 'x64');
assert.ok(info1.gameAssembly.endsWith('GameAssembly.dll'));

// 2. Legacy-раскладка (IL2CPP/Data/Managed — старые Unity).
const g2 = path.join(tmp, 'game2');
const exe2 = makeIl2CppGame(g2, 'Game', { layout: 'legacy' });
const info2 = detectUnityIl2Cpp(exe2);
assert.ok(info2 && info2.metadataLayout === 'legacy', 'legacy-раскладка детектится');
assert.strictEqual(info2.metadataOk, true);

// 3. Переименованный exe: launcher.exe + Game_Data (fallback по *_Data).
const g3 = path.join(tmp, 'game3');
fs.mkdirSync(g3, { recursive: true });
fs.writeFileSync(path.join(g3, 'launcher.exe'), 'x', 'utf8');
fs.writeFileSync(path.join(g3, 'GameAssembly.dll'), makePe(0x8664));
const meta3 = path.join(g3, 'Game_Data', 'il2cpp_data', 'Metadata');
fs.mkdirSync(meta3, { recursive: true });
fs.writeFileSync(path.join(meta3, 'global-metadata.dat'),
  Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeUInt32LE(METADATA_MAGIC, 0); b.writeUInt32LE(29, 4); return b; })(), Buffer.alloc(16)]));
assert.ok(detectUnityIl2Cpp(path.join(g3, 'launcher.exe')), 'fallback: любое *_Data в корне игры');

// 4. Вложенная раскладка (exe в подпапке — 7 игр inventory): dirname покрывает.
const g4 = path.join(tmp, 'game4', 'Take Me To The Dungeon!!');
const exe4 = makeIl2CppGame(g4, 'Take Me To The Dungeon!!');
const info4 = detectUnityIl2Cpp(exe4);
assert.ok(info4 && info4.gameRoot === g4, 'вложенная раскладка детектится от dirname(exe)');

// 5. x86-игра: PE machine 0x14c → arch 'x86' (для выбора рантайма 19b).
const g5 = path.join(tmp, 'game5');
const exe5 = makeIl2CppGame(g5, 'Game', { machine: 0x14c });
assert.strictEqual(detectUnityIl2Cpp(exe5).arch, 'x86', 'x86 GameAssembly → arch x86');

// 6. Зашифрованные метаданные: магия не совпала → metadataOk=false,
//    но игра всё равно детектится (хук 19b будет расшифровывать).
const g6 = path.join(tmp, 'game6');
const exe6 = makeIl2CppGame(g6, 'Game', { encrypted: true });
const info6 = detectUnityIl2Cpp(exe6);
assert.ok(info6, 'зашифрованные метаданные всё равно детектятся');
assert.strictEqual(info6.metadataOk, false);
assert.strictEqual(info6.metadataVersion, null);

// 7. readMetadataInfo/readPeArch — граничные входы.
assert.deepStrictEqual(readMetadataInfo(path.join(tmp, 'no-such.dat')), { ok: false, version: null });
assert.strictEqual(readPeArch(path.join(tmp, 'no-such.dll')), null);
const badPe = path.join(tmp, 'bad.dll');
fs.writeFileSync(badPe, 'not a pe file at all');
assert.strictEqual(readPeArch(badPe), null, 'мусор вместо PE → null');

// 8. Mono-исключение: IL2CPP-игра НЕ детектится как Mono.
assert.strictEqual(detectUnityMono(exe1), null, 'IL2CPP modern — не Mono');
assert.strictEqual(detectUnityMono(exe2), null, 'IL2CPP legacy — не Mono');
// Гибрид: Managed/ с чужими dll (XUnity) + il2cpp_data + GameAssembly.dll
// → Mono-детект исключает (иначе Mono-хук встанет на IL2CPP-игру).
const g8 = path.join(tmp, 'game8');
const exe8 = makeIl2CppGame(g8, 'Game');
fs.mkdirSync(path.join(g8, 'Game_Data', 'Managed'), { recursive: true });
fs.writeFileSync(path.join(g8, 'Game_Data', 'Managed', '0Harmony.dll'), 'x', 'utf8');
fs.writeFileSync(path.join(g8, 'Game_Data', 'Managed', 'XUnity.AutoTranslator.Plugin.Core.dll'), 'x', 'utf8');
assert.strictEqual(detectUnityMono(exe8), null, 'гибрид (Managed с XUnity-dll) — не Mono');
assert.ok(detectUnityIl2Cpp(exe8), 'гибрид детектится как IL2CPP');

// 9. Не-Unity игра: просто exe → null.
const plain = path.join(tmp, 'plain');
fs.mkdirSync(plain, { recursive: true });
fs.writeFileSync(path.join(plain, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(detectUnityIl2Cpp(path.join(plain, 'Game.exe')), null, 'обычный exe — не IL2CPP');

// 10. Mono-игра (Managed/Assembly-CSharp.dll, нет GameAssembly.dll) → null
//.
const g10 = path.join(tmp, 'game10');
fs.mkdirSync(path.join(g10, 'Game_Data', 'Managed'), { recursive: true });
fs.writeFileSync(path.join(g10, 'Game_Data', 'Managed', 'Assembly-CSharp.dll'), 'x', 'utf8');
fs.writeFileSync(path.join(g10, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(detectUnityIl2Cpp(path.join(g10, 'Game.exe')), null, 'Mono-игра — не IL2CPP');
assert.ok(detectUnityMono(path.join(g10, 'Game.exe')), 'Mono-игра детектится Mono-детектом');

// 11. GameAssembly.dll без IL2CPP-каталога → null (нестандартная раскладка).
const g11 = path.join(tmp, 'game11');
fs.mkdirSync(g11, { recursive: true });
fs.writeFileSync(path.join(g11, 'Game.exe'), 'x', 'utf8');
fs.writeFileSync(path.join(g11, 'GameAssembly.dll'), makePe(0x8664));
fs.mkdirSync(path.join(g11, 'Game_Data'), { recursive: true });
assert.strictEqual(detectUnityIl2Cpp(path.join(g11, 'Game.exe')), null, 'GA без метаданных — null');

// 11b. Упакованная сборка (The Enigma Protector): нет GameAssembly.dll,
//     но есть il2cpp_data — детект по каталогу (packed: true).
const g11b = path.join(tmp, 'game11b');
fs.mkdirSync(path.join(g11b, 'app_Data', 'il2cpp_data', 'Metadata'), { recursive: true });
fs.writeFileSync(path.join(g11b, 'app.exe'), 'x', 'utf8');
fs.writeFileSync(path.join(g11b, 'app_Data', 'il2cpp_data', 'Metadata', 'global-metadata.dat'),
  Buffer.concat([(() => { const b = Buffer.alloc(8); b.writeUInt32LE(METADATA_MAGIC, 0); b.writeUInt32LE(29, 4); return b; })(), Buffer.alloc(16)]));
const info11b = detectUnityIl2Cpp(path.join(g11b, 'app.exe'));
assert.ok(info11b, 'упакованная сборка (без GameAssembly.dll) детектится');
assert.strictEqual(info11b.packed, true);
assert.strictEqual(info11b.gameAssembly, null);
assert.strictEqual(info11b.arch, null);
assert.strictEqual(info11b.metadataOk, true);

// 12. Граничные входы: null/пустая строка/путь без exe.
assert.strictEqual(detectUnityIl2Cpp(null), null);
assert.strictEqual(detectUnityIl2Cpp(''), null);
assert.strictEqual(detectUnityIl2Cpp(path.join(tmp, 'no-such.exe')), null);

// 13. installIl2CppHook: ставит заготовку конфига + README-маркер +
//     рабочий каталог в корень игры.
const res13 = installIl2CppHook(exe1, OT);
assert.ok(res13, 'installIl2CppHook возвращает объект для IL2CPP');
assert.strictEqual(res13.gameRoot, g1);
assert.ok(fs.existsSync(res13.config), 'melonloader_config.ini создан');
assert.ok(fs.readFileSync(res13.config, 'utf8').includes('strategy = melonloader'), 'конфиг — наша заготовка');
assert.ok(fs.existsSync(res13.readme), 'README-маркер ot-il2cpp-hook.md создан');
assert.ok(fs.statSync(res13.workspace).isDirectory(), 'рабочий каталог ot-tr/il2cpp создан');

// 14. Идемпотентность + мерж: существующие ключи не затираются, недостающие
//     дописываются.
fs.writeFileSync(res13.config, '[General]\nenabled = false\n', 'utf8'); // «моднутая» игра
installIl2CppHook(exe1, OT);
const cfg14 = fs.readFileSync(res13.config, 'utf8');
assert.ok(cfg14.includes('enabled = false'), 'существующее значение не затёрто');
assert.ok(cfg14.includes('strategy = melonloader'), 'недостающий ключ дописан мерджем');
assert.ok(!cfg14.includes('enabled = true'), 'значение не задвоено');
installIl2CppHook(exe1, OT);
assert.strictEqual(fs.readFileSync(res13.config, 'utf8'), cfg14, 'мердж идемпотентен');
assert.ok(fs.existsSync(res13.readme), 'README-маркер на месте после повтора');

// 15. Не-IL2CPP игра: installIl2CppHook => null, ничего не создаёт.
const plainExe = path.join(plain, 'Game.exe');
assert.strictEqual(installIl2CppHook(plainExe, OT), null, 'не IL2CPP — null');
assert.ok(!fs.existsSync(path.join(plain, 'melonloader_config.ini')), 'конфиг не создан');
assert.ok(!fs.existsSync(path.join(plain, 'ot-il2cpp-hook.md')), 'README не создан');
assert.ok(!fs.existsSync(path.join(plain, 'ot-tr')), 'рабочий каталог не создан');

// 16. Интеграция: POST /api/launch ставит заготовку в псевдо-игру IL2CPP
//     (проверяет вызов installIl2CppHook в server/index.js).
const { createApp } = require('../server/index');
const app = createApp({
  configFile: path.join(tmp, 'cfg.json'),
  libraryFile: path.join(tmp, 'lib.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: async () => { throw new Error('сеть не нужна'); }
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
      res.on('end', () => { try { resolve({ code: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); } catch (e) { resolve({ code: res.statusCode }); } });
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
    // псевдо-игра IL2CPP с настоящим exe (cmd.exe), чтобы спавн прошёл
    const gameDir = path.join(tmp, 'il2cpp-api');
    const exe = makeIl2CppGame(gameDir, 'Game');
    fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), exe);

    const launch = await req(port, 'POST', '/api/launch', { exe });
    assert.strictEqual(launch.code, 200);
    assert.ok(typeof launch.json.pid === 'number');

    // заготовка хука установлена в корень игры
    assert.ok(fs.existsSync(path.join(gameDir, 'melonloader_config.ini')), 'melonloader_config.ini установлен через /api/launch');
    assert.ok(fs.readFileSync(path.join(gameDir, 'melonloader_config.ini'), 'utf8').includes('strategy = melonloader'), 'конфиг — наша заготовка');
    assert.ok(fs.existsSync(path.join(gameDir, 'ot-il2cpp-hook.md')), 'README-маркер на месте');
    assert.ok(fs.statSync(path.join(gameDir, 'ot-tr', 'il2cpp')).isDirectory(), 'рабочий каталог создан');

    // не-IL2CPP игра: хук не ставится
    const plainDir = path.join(tmp, 'plain-api');
    fs.mkdirSync(plainDir, { recursive: true });
    const pexe = path.join(plainDir, 'Game.exe');
    fs.copyFileSync((process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/true'), pexe);
    await req(port, 'POST', '/api/launch', { exe: pexe });
    assert.ok(!fs.existsSync(path.join(plainDir, 'melonloader_config.ini')), 'не-IL2CPP игра без хука');

    console.log('unity-il2cpp.test.js: ok');
  } catch (e) {
    console.error(e);
    process.exit(1);
  } finally {
    app.server.close();
  }
});
