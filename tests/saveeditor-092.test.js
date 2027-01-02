'use strict';
// ============================================================
// Тесты server/saveeditor.js (0.92):
//   1) LZString: известные векторы + roundtrip;
//   2) Ruby Marshal 4.8: decode/encode/decode, байт-в-байт для простых файлов;
//   3) RPG Maker MV: .rpgsave raw JSON и LZString-JSON — list/read/info/write,
//      бэкап до записи, отказ при несозданном бэкапе, id с '../' отклонён;
//   4) RGSS: список/чтение/запись/восстановление, неподдерживаемый Marshal;
//   5) Ren'Py .save (zip): с json и без, deflate-запись, пересборка zip;
//   6) generic JSON/бинарные файлы, битые файлы, отсутствие папок, лимиты;
//   7) listBackups/restoreBackup, защита путей восстановления.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const lz = require('../server/lzstring');
const seLib = require('../server/saveeditor');
const { createSaveEditor, marshalDecode, marshalEncode, _internal } = seLib;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-saveeditor-'));
const backupRoot = path.join(tmp, 'backups');
let fixedNow = 1700000000000;
const ed = createSaveEditor({ backupDir: backupRoot, now: () => fixedNow });
const H = (s) => Buffer.from(s, 'hex');
const S = (s) => Buffer.from(s, 'latin1').toString('hex');
const mkdirp = (p) => fs.mkdirSync(p, { recursive: true });
const wf = (p, data) => { mkdirp(path.dirname(p)); fs.writeFileSync(p, data); };

// ============================================================
// 1. LZString
// ============================================================
assert.strictEqual(lz.compressToBase64('Hello world!'), 'BIUwNmD2AEDukCcwBMCEQ===', 'известный вектор "Hello world!"');
assert.strictEqual(lz.decompressFromBase64('BIUwNmD2AEDukCcwBMCEQ==='), 'Hello world!', 'распаковка известного вектора');
assert.strictEqual(lz.compressToBase64('{"a":1}'), 'N4IghiBcCMC+Q===', 'известный вектор JSON');
assert.strictEqual(lz.decompressFromBase64('N4IghiBcCMC+Q==='), '{"a":1}', 'распаковка JSON-вектора');
assert.strictEqual(lz.decompressFromBase64(''), null, 'пустая строка -> null');
assert.strictEqual(lz.compressToBase64(''), 'Q===', 'сжатие пустой строки (как в lz-string)');
assert.strictEqual(lz.decompressFromBase64('Q==='), '', 'распаковка пустой строки');

for (const s of [
  '', 'a', 'aaaaa', 'Hello world!',
  '{"system":{"_saveCount":3},"party":{"_gold":100},"switches":{"_data":[null,true,false,true]}}',
  'Привет, мир! こんにちは 🎮',
  JSON.stringify({ arr: Array.from({ length: 200 }, (_, i) => i * 3), text: 'lorem ipsum '.repeat(100) }),
  'x'.repeat(100000)
]) {
  const c = lz.compressToBase64(s);
  assert.strictEqual(lz.decompressFromBase64(c), s, 'LZString roundtrip len=' + s.length);
  // свойства base64 с паддингом
  assert.strictEqual(c.length % 4, 0, 'паддинг base64');
}
// битый base64 не должен бросать исключение
(() => {
  const bad = lz.decompressFromBase64('!!!not-base64!!!');
  assert.ok(bad === null || typeof bad === 'string', 'битый base64 обрабатывается без исключения');
})();

// ============================================================
// 2. Ruby Marshal 4.8 (синтетические фикстуры, байты по спецификации)
// ============================================================
// Game_Switches c @_data => [true,false,nil,1,-1,1000,:sym,"text"]
const rgssSaveHex =
  '04086f' + '3a12' + S('Game_Switches') + '06' + '3a0b' + S('@_data') + '5b0d' +
  '54' + '46' + '30' + '6906' + '69fa' + '6902e803' +
  '3a08' + S('sym') + '2209' + S('text');
const rgssSaveBytes = H(rgssSaveHex);
const rgssTree = marshalDecode(rgssSaveBytes);
assert.strictEqual(rgssTree.__ruby, 'object');
assert.strictEqual(rgssTree.class, 'Game_Switches');
assert.ok(Array.isArray(rgssTree.ivars['@_data']));
assert.deepStrictEqual(rgssTree.ivars['@_data'].slice(0, 6), [true, false, null, 1, -1, 1000]);
assert.deepStrictEqual(rgssTree.ivars['@_data'][6], { __ruby: 'sym', name: 'sym' });
assert.strictEqual(rgssTree.ivars['@_data'][7], 'text');
assert.ok(marshalEncode(rgssTree).equals(rgssSaveBytes), 'Game_Switches: encode(decode) байт-в-байт');
assert.deepStrictEqual(marshalDecode(marshalEncode(rgssTree)), rgssTree, 'decode->encode->decode эквивалент');

// Ссылки на объекты (@) и символы (;): ["hello", <тот же "hello">, :sym, :sym]
const linkBytes = H('04085b09' + '220a' + S('hello') + '4006' + '3a08' + S('sym') + '3b00');
const linkTree = marshalDecode(linkBytes);
assert.deepStrictEqual(linkTree, [
  'hello', { __ruby: 'link', index: 1 },
  { __ruby: 'sym', name: 'sym' }, { __ruby: 'sym', name: 'sym' }
]);
assert.ok(marshalEncode(linkTree).equals(linkBytes), 'object/symbol links: байт-в-байт');

// I-обёрнутая строка с кодировкой (:E => true)
const istrBytes = H('0408492208616263063a064554');
const istrTree = marshalDecode(istrBytes);
assert.deepStrictEqual(istrTree, { __ruby: 'str', value: 'abc', ivars: { E: true } });
assert.ok(marshalEncode(istrTree).equals(istrBytes), 'I-строка (кодировка): байт-в-байт');

// regexp, userdef (_dump), usermarshal, bignum, float, struct, hash-with-default, extended, subclass
const codecCases = [
  ['regexp', '04082f' + '08' + S('abc') + '01'],
  ['userdef', '040875' + '3a0a' + S('Table') + '0d' + S('RAWBYTES')],
  ['usermarshal', '040855' + '3a08' + S('Box') + '5b07' + '6906' + '6907'],
  ['bignum', '04086c' + '2b' + '08' + '000000000100'],
  ['float', '040866' + '08' + S('1.5')],
  ['struct', '040853' + '3a09' + S('Pair') + '07' + '3a06' + S('a') + '6906' + '3a06' + S('b') + '6907'],
  ['hashdef', '04087d' + '06' + '3a06' + S('a') + '6906' + '6900'],
  ['extended', '040865' + '3a08' + S('Mod') + '2207' + S('xy')],
  ['subclass', '040843' + '3a0a' + S('MyStr') + '2207' + S('xy')]
];
for (const [name, hex] of codecCases) {
  const b = H(hex);
  const t = marshalDecode(b);
  assert.ok(marshalEncode(t).equals(b), 'Marshal ' + name + ': encode(decode) байт-в-байт');
  assert.deepStrictEqual(marshalDecode(marshalEncode(t)), t, 'Marshal ' + name + ': decode->encode->decode');
}
assert.deepStrictEqual(marshalDecode(H('040866' + '08' + S('1.5'))), { __ruby: 'float', value: 1.5 });
assert.deepStrictEqual(marshalDecode(H('04086c' + '2b' + '08' + '000000000100')), { __ruby: 'bignum', value: '4294967296' });

// неподдерживаемый тип -> MarshalError
assert.throws(() => marshalDecode(H('040899')), /неподдерживаемый тип/);
assert.throws(() => marshalDecode(H('0102')), /не Marshal 4.8/);

// ============================================================
// 3. RPG Maker MV: raw JSON и LZString-JSON
// ============================================================
const mvDir = path.join(tmp, 'mvgame');
mkdirp(path.join(mvDir, 'www', 'js'));
wf(path.join(mvDir, 'www', 'index.html'), '<html></html>');
wf(path.join(mvDir, 'www', 'js', 'rpg_objects.js'), '// rpg_objects');
wf(path.join(mvDir, 'Game.exe'), 'x');
const mvExe = path.join(mvDir, 'Game.exe');
const mvSaveDir = path.join(mvDir, 'www', 'save');
mkdirp(mvSaveDir);

function mvPayload(gold, extra) {
  return Object.assign({
    system: { _saveCount: 4, _playtime: '01:02:03', _savedAt: '2027-01-01T10:00:00.000Z', _title: 'Test', variables: null },
    switches: { _data: [null, true, false, true, null, true] },
    variables: { _data: [0, 42, null, 0, 'abc', 7] },
    actors: { _data: [null, { _actorId: 1, _name: 'Hero', _level: 5 }] },
    party: { _gold: gold, _actors: [1] },
    map: { mapId: 12 }
  }, extra || {});
}

const mvFile1 = path.join(mvSaveDir, 'file1.rpgsave'); // raw JSON
const mvFile2 = path.join(mvSaveDir, 'file2.rpgsave'); // LZString
const mvFile3 = path.join(mvSaveDir, 'file3.rpgsave'); // битый
const mvJson1 = mvPayload(100);
const mvJson2 = mvPayload(777, { system: { _saveCount: 7, _playtime: '00:10:00', _savedAt: '2027-01-02T10:00:00.000Z', _title: 'LZ' } });
wf(mvFile1, JSON.stringify(mvJson1));
wf(mvFile2, lz.compressToBase64(JSON.stringify(mvJson2)));
wf(mvFile3, 'this is neither json nor lz string ###');

const mvList = ed.list(mvExe);
assert.strictEqual(mvList.ok, true, 'list mv ok');
assert.strictEqual(mvList.engine, 'mv', 'движок MV определён');
assert.strictEqual(mvList.gameDir, mvDir);
const mvSaveDirEntry = mvList.dirs.find(d => d.rel === 'www/save');
assert.ok(mvSaveDirEntry && mvSaveDirEntry.exists === true, 'папка www/save существует');
assert.strictEqual(mvSaveDirEntry.count, 3, 'в www/save найдено 3 файла');
const mvRootSaveDir = mvList.dirs.find(d => d.rel === 'save');
assert.ok(mvRootSaveDir && mvRootSaveDir.exists === false && mvRootSaveDir.count === 0, 'папка save отсутствует — не падаем');
assert.strictEqual(mvList.saves.length, 3, 'три сохранения');

const sMv1 = mvList.saves.find(s => s.rel === 'www/save/file1.rpgsave');
const sMv2 = mvList.saves.find(s => s.rel === 'www/save/file2.rpgsave');
const sMv3 = mvList.saves.find(s => s.rel === 'www/save/file3.rpgsave');
assert.ok(sMv1 && sMv2 && sMv3, 'все три файла в списке');
assert.strictEqual(sMv1.slot, 1, 'slot из file1.rpgsave');
assert.strictEqual(sMv2.slot, 2, 'slot из file2.rpgsave');
assert.strictEqual(sMv1.format, 'json', 'file1 — json');
assert.strictEqual(sMv1.editable, true);
assert.strictEqual(sMv2.format, 'lzjson', 'file2 — lzjson');
assert.strictEqual(sMv2.editable, true);
assert.strictEqual(sMv3.format, 'raw', 'битый rpgsave — raw');
assert.strictEqual(sMv3.editable, false, 'битый rpgsave не редактируется');
assert.ok(sMv3.note, 'у битого есть note');
assert.ok(/^save:[A-Za-z0-9_-]+$/.test(sMv1.id), 'id безопасный (save:<base64url>)');

// info из json
const i1 = sMv1.info;
assert.strictEqual(i1.gold, 100, 'info.gold');
assert.strictEqual(i1.mapId, 12, 'info.mapId');
assert.strictEqual(i1.partySize, 1, 'info.partySize');
assert.deepStrictEqual(i1.party, [1], 'info.party');
assert.strictEqual(i1.switchesOn, 3, 'info.switchesOn');
assert.deepStrictEqual(i1.switches, [1, 3, 5], 'info.switches');
assert.strictEqual(i1.variablesNonZero, 3, 'info.variablesNonZero');
assert.strictEqual(i1.variables['1'], 42, 'info.variables[1]');
assert.strictEqual(i1.variables['4'], 'abc', 'info.variables[4]');
assert.strictEqual(i1.actorsCount, 1, 'info.actorsCount');
assert.deepStrictEqual(i1.actors[0], { id: 1, name: 'Hero', level: 5 }, 'info.actors');
assert.strictEqual(i1.playtime, '01:02:03', 'info.playtime');
assert.strictEqual(i1.savedAt, '2027-01-01T10:00:00.000Z', 'info.savedAt');
assert.strictEqual(i1.saveCount, 4, 'info.saveCount');
assert.strictEqual(i1.title, 'Test', 'info.title');
assert.strictEqual(sMv2.info.gold, 777, 'info.gold для LZ');

// read raw JSON
const rMv1 = ed.read(mvExe, sMv1.id);
assert.strictEqual(rMv1.ok, true);
assert.strictEqual(rMv1.format, 'json');
assert.strictEqual(rMv1.editable, true);
assert.strictEqual(rMv1.json.party._gold, 100);
assert.ok(typeof rMv1.text === 'string' && JSON.parse(rMv1.text).party._gold === 100, 'text — pretty JSON');
assert.strictEqual(rMv1.meta.engine, 'mv');
assert.strictEqual(rMv1.meta.format, 'json');
assert.strictEqual(rMv1.save.rel, 'www/save/file1.rpgsave');

// read LZ JSON
const rMv2 = ed.read(mvExe, sMv2.id);
assert.strictEqual(rMv2.ok, true);
assert.strictEqual(rMv2.format, 'lzjson');
assert.strictEqual(rMv2.editable, true);
assert.strictEqual(rMv2.json.party._gold, 777);
assert.strictEqual(rMv2.meta.format, 'lzjson');

// read битого: ok:true, editable:false, reason
const rMv3 = ed.read(mvExe, sMv3.id);
assert.strictEqual(rMv3.ok, true, 'битый файл читается без падения');
assert.strictEqual(rMv3.editable, false);
assert.ok(rMv3.reason && /JSON/.test(rMv3.reason), 'reason про JSON');
assert.strictEqual(rMv3.json, undefined);

// write raw JSON: меняем золото, проверяем бэкап и результат
const mvOld1 = fs.readFileSync(mvFile1, 'utf8');
const mvMod1 = JSON.parse(rMv1.text);
mvMod1.party._gold = 999;
fixedNow = 1700000000000;
const wMv1 = ed.write(mvExe, sMv1.id, { json: mvMod1 });
assert.strictEqual(wMv1.ok, true, 'write json ok: ' + JSON.stringify(wMv1));
assert.strictEqual(wMv1.format, 'json');
assert.ok(wMv1.backup && wMv1.backup.startsWith(_internal.exeKey(mvExe) + '/'), 'бэкап в backupDir/<sha1(exe)>/<ts>/...');
assert.ok(wMv1.backup.endsWith('/www/save/file1.rpgsave'), 'бэкап сохраняет rel-путь');
assert.strictEqual(fs.readFileSync(path.join(backupRoot, wMv1.backup), 'utf8'), mvOld1, 'бэкап содержит СТАРОЕ содержимое');
assert.strictEqual(JSON.parse(fs.readFileSync(mvFile1, 'utf8')).party._gold, 999, 'файл изменился после бэкапа');
assert.strictEqual(ed.read(mvExe, sMv1.id).json.party._gold, 999, 'read видит новое золото');
assert.strictEqual(ed.listBackups(mvExe).backups.length, 1, 'один бэкап');

// write LZ JSON (через text) — меняем золото на 555
const mvOld2 = fs.readFileSync(mvFile2, 'utf8');
const mvMod2 = JSON.parse(rMv2.text);
mvMod2.party._gold = 555;
const wMv2 = ed.write(mvExe, sMv2.id, { text: JSON.stringify(mvMod2) });
assert.strictEqual(wMv2.ok, true, 'write lzjson ok: ' + JSON.stringify(wMv2));
assert.strictEqual(wMv2.format, 'lzjson');
const newRaw2 = fs.readFileSync(mvFile2, 'utf8');
assert.ok(!newRaw2.trim().startsWith('{'), 'LZ-файл остался сжатым');
assert.strictEqual(JSON.parse(lz.decompressFromBase64(newRaw2.trim())).party._gold, 555, 'LZ-файл распаковывается в JSON с новым золотом');
assert.strictEqual(fs.readFileSync(path.join(backupRoot, wMv2.backup), 'utf8'), mvOld2, 'бэкап LZ — старые байты');
const rMv2b = ed.read(mvExe, sMv2.id);
assert.strictEqual(rMv2b.format, 'lzjson');
assert.strictEqual(rMv2b.json.party._gold, 555);
assert.strictEqual(ed.list(mvExe).saves.find(s => s.rel === 'www/save/file2.rpgsave').info.gold, 555, 'list info обновился');

// бэкапы: два, ts уникальны при фиксированном now
const lbMv = ed.listBackups(mvExe);
assert.strictEqual(lbMv.backups.length, 2, 'два бэкапа MV');
const tsSet = new Set(lbMv.backups.map(b => b.ts));
assert.strictEqual(tsSet.size, 2, 'при фиксированном now каталоги бэкапов всё равно уникальны');
assert.ok(lbMv.backups[0].rel.startsWith(_internal.exeKey(mvExe) + '/'));

// write в битый файл — отказ
assert.strictEqual(ed.write(mvExe, sMv3.id, { json: { a: 1 } }).ok, false, 'запись в битый файл отклонена');

// отказ при несозданном бэкапе: backupDir указывает на файл
const blocker = path.join(tmp, 'backup-blocker');
fs.writeFileSync(blocker, 'i am a file, not a dir');
const edBadBackup = createSaveEditor({ backupDir: blocker, now: () => fixedNow });
const beforeFail = fs.readFileSync(mvFile1, 'utf8');
const wFail = edBadBackup.write(mvExe, sMv1.id, { json: mvMod1 });
assert.strictEqual(wFail.ok, false, 'write без бэкапа — отказ');
assert.ok(/бэкап/i.test(wFail.error || ''), 'ошибка про бэкап: ' + wFail.error);
assert.strictEqual(fs.readFileSync(mvFile1, 'utf8'), beforeFail, 'оригинал не тронут при неудачном бэкапе');

// id с '../' и произвольные id отклоняются
const evilId = 'save:' + Buffer.from('../evil.json').toString('base64url');
assert.strictEqual(ed.read(mvExe, evilId).ok, false, 'read: id с ../ отклонён');
assert.strictEqual(ed.write(mvExe, evilId, { json: { x: 1 } }).ok, false, 'write: id с ../ отклонён');
assert.strictEqual(ed.read(mvExe, '../www/save/file1.rpgsave').ok, false, 'read: сырой путь отклонён');
assert.strictEqual(ed.write(mvExe, 'save/../file1.rpgsave', { json: {} }).ok, false, 'write: сырой путь отклонён');
assert.ok(!fs.existsSync(path.join(mvDir, 'evil.json')), 'файл вне разрешённых не создан');
assert.strictEqual(ed.read(mvExe, sMv1.id).json.party._gold, 999, 'после отказов файл не изменился');

// --- MZ: save/file1.rmmzsave (LZString) и save/config.rmmzsave ---
const mzDir = path.join(tmp, 'mzgame');
mkdirp(path.join(mzDir, 'js'));
wf(path.join(mzDir, 'index.html'), '<html></html>');
wf(path.join(mzDir, 'js', 'rmmz_core.js'), '// core');
wf(path.join(mzDir, 'js', 'rmmz_objects.js'), '// objects');
wf(path.join(mzDir, 'Game.exe'), 'x');
const mzExe = path.join(mzDir, 'Game.exe');
wf(path.join(mzDir, 'save', 'file1.rmmzsave'), lz.compressToBase64(JSON.stringify(mvPayload(250))));
wf(path.join(mzDir, 'save', 'config.rmmzsave'), lz.compressToBase64(JSON.stringify({ alwaysDash: true })));
const mzList = ed.list(mzExe);
assert.strictEqual(mzList.ok, true);
assert.strictEqual(mzList.engine, 'mz', 'движок MZ определён');
assert.strictEqual(mzList.saves.length, 2, 'MZ: file1 + config');
const sMz1 = mzList.saves.find(s => s.rel === 'save/file1.rmmzsave');
const sMzCfg = mzList.saves.find(s => s.rel === 'save/config.rmmzsave');
assert.strictEqual(sMz1.format, 'lzjson');
assert.strictEqual(sMz1.editable, true);
assert.strictEqual(sMz1.info.gold, 250, 'MZ info.gold');
assert.strictEqual(sMz1.slot, 1);
assert.strictEqual(sMzCfg.slot, 'config', 'config.rmmzsave -> slot config');
const rMz1 = ed.read(mzExe, sMz1.id);
assert.strictEqual(rMz1.format, 'lzjson');
assert.strictEqual(rMz1.json.party._gold, 250);
const mzMod = JSON.parse(rMz1.text);
mzMod.party._gold = 251;
const wMz = ed.write(mzExe, sMz1.id, { json: mzMod });
assert.strictEqual(wMz.ok, true, 'MZ write ok: ' + JSON.stringify(wMz));
assert.strictEqual(wMz.format, 'lzjson');
assert.strictEqual(ed.read(mzExe, sMz1.id).json.party._gold, 251);
assert.ok(wMz.backup && fs.existsSync(path.join(backupRoot, wMz.backup)), 'MZ бэкап создан');

// ============================================================
// 4. RGSS: Marshal-сохранение
// ============================================================
const rgssDir = path.join(tmp, 'rgssgame');
mkdirp(path.join(rgssDir, 'Data'));
wf(path.join(rgssDir, 'Data', 'System.rvdata2'), H('040830'));
wf(path.join(rgssDir, 'Data', 'Map001.rvdata2'), H('040830'));
wf(path.join(rgssDir, 'Game.exe'), 'x');
const rgssExe = path.join(rgssDir, 'Game.exe');
const rgssSave1 = path.join(rgssDir, 'Save1.rvdata2');
wf(rgssSave1, rgssSaveBytes);
// неподдерживаемый Marshal (тип 0x99) и вообще не Marshal
wf(path.join(rgssDir, 'Save2.rvdata2'), H('040899'));
wf(path.join(rgssDir, 'Save3.rvdata2'), Buffer.from('not marshal at all'));

const rgssList = ed.list(rgssExe);
assert.strictEqual(rgssList.ok, true);
assert.strictEqual(rgssList.engine, 'rgss', 'движок RGSS определён');
assert.strictEqual(rgssList.rgssVersion, 3, 'rgssVersion 3 по .rvdata2');
assert.strictEqual(rgssList.saves.length, 3, 'в корне найдены Save*.rvdata2 (Data/System не считается сейвом)');
assert.ok(!rgssList.saves.some(s => /System|Map001/.test(s.rel)), 'данные игры не попали в сохранения');
assert.ok(rgssList.saves.some(s => s.rel === 'Data/System.rvdata2') === false);
const sRg1 = rgssList.saves.find(s => s.rel === 'Save1.rvdata2');
const sRg2 = rgssList.saves.find(s => s.rel === 'Save2.rvdata2');
const sRg3 = rgssList.saves.find(s => s.rel === 'Save3.rvdata2');
assert.strictEqual(sRg1.slot, 1);
assert.strictEqual(sRg1.format, 'rgssmarshal');
assert.strictEqual(sRg1.editable, true);
assert.deepStrictEqual(sRg1.info.classNames.includes('Game_Switches'), true, 'info.classNames содержит Game_Switches');
assert.strictEqual(sRg1.info.root, 'Game_Switches');
assert.strictEqual(sRg1.info.objectCount, 1);
assert.strictEqual(sRg2.format, 'rgssmarshal', 'неподдерживаемый тип — всё равно rgssmarshal');
assert.strictEqual(sRg2.editable, false);
assert.ok(sRg2.note && /неподдерживаемый тип/.test(sRg2.note), 'note про неподдерживаемый тип');
assert.strictEqual(sRg3.format, 'binary', 'не Marshal — binary');
assert.strictEqual(sRg3.editable, false);

const rRg1 = ed.read(rgssExe, sRg1.id);
assert.strictEqual(rRg1.ok, true);
assert.strictEqual(rRg1.format, 'rgssmarshal');
assert.strictEqual(rRg1.editable, true);
assert.strictEqual(rRg1.json.__ruby, 'object');
assert.strictEqual(rRg1.json.class, 'Game_Switches');
assert.deepStrictEqual(rRg1.json.ivars['@_data'][6], { __ruby: 'sym', name: 'sym' });
assert.ok(marshalEncode(rRg1.json).equals(rgssSaveBytes), 'read->json->Encode == исходные байты');
assert.ok(typeof rRg1.text === 'string' && JSON.parse(rRg1.text).class === 'Game_Switches', 'text — JSON дерева');
assert.strictEqual(rRg1.meta.format, 'rgssmarshal');
assert.deepStrictEqual(rRg1.meta.classNames, ['Game_Switches']);
assert.strictEqual(rRg1.meta.objectCount, 1);

const rRg2 = ed.read(rgssExe, sRg2.id);
assert.strictEqual(rRg2.ok, true, 'неподдерживаемый Marshal читается как ok:false editable:false');
assert.strictEqual(rRg2.editable, false);
assert.ok(rRg2.reason && /неподдерживаемый тип/.test(rRg2.reason), 'reason: ' + rRg2.reason);
assert.strictEqual(rRg2.json, undefined);
assert.strictEqual(ed.write(rgssExe, sRg2.id, { json: {} }).ok, false, 'write в неподдерживаемый Marshal отклонён');

// write RGSS: правим @_data
const rgOld = fs.readFileSync(rgssSave1);
const rgMod = JSON.parse(rRg1.text);
rgMod.ivars['@_data'][0] = false;
rgMod.ivars['@_data'][3] = 42;
const wRg = ed.write(rgssExe, sRg1.id, { json: rgMod });
assert.strictEqual(wRg.ok, true, 'write rgss ok: ' + JSON.stringify(wRg));
assert.strictEqual(wRg.format, 'rgssmarshal');
assert.ok(fs.readFileSync(path.join(backupRoot, wRg.backup)).equals(rgOld), 'бэкап RGSS = старые байты');
const rRg1b = ed.read(rgssExe, sRg1.id);
assert.strictEqual(rRg1b.json.ivars['@_data'][0], false, 'изменение в файле');
assert.strictEqual(rRg1b.json.ivars['@_data'][3], 42, 'изменение в файле (число)');
assert.ok(marshalEncode(rRg1b.json).equals(fs.readFileSync(rgssSave1)), 'записанный файл = marshalEncode(изменённого дерева)');

// restoreBackup: возвращаем оригинал, текущий (изменённый) уходит во второй бэкап
const lbRg = ed.listBackups(rgssExe);
const rgBackupRel = lbRg.backups.find(b => b.relPath === 'Save1.rvdata2').rel;
const rr = ed.restoreBackup(rgssExe, rgBackupRel);
assert.strictEqual(rr.ok, true, 'restoreBackup ok: ' + JSON.stringify(rr));
assert.strictEqual(rr.restored, 'Save1.rvdata2');
assert.ok(rr.backup && rr.backup !== rgBackupRel, 'создан второй бэкап текущего файла');
assert.ok(fs.readFileSync(rgssSave1).equals(rgssSaveBytes), 'файл восстановлен байт-в-байт');
assert.strictEqual(ed.read(rgssExe, sRg1.id).json.ivars['@_data'][3], 1, 'read видит восстановленные данные');
assert.strictEqual(ed.listBackups(rgssExe).backups.length, 2, 'после restore два бэкапа');
// восстановление по абсолютному пути внутри backupDir
const rrAbs = ed.restoreBackup(rgssExe, path.join(backupRoot, rr.backup));
assert.strictEqual(rrAbs.ok, true, 'restore по абсолютному пути внутри backupDir');
assert.ok(fs.readFileSync(path.join(backupRoot, rrAbs.backup)).equals(rgssSaveBytes), 'перед вторым restore сохранён текущий файл (исходные байты)');
assert.strictEqual(ed.read(rgssExe, sRg1.id).json.ivars['@_data'][3], 42, 'вернули изменённую версию из второго бэкапа');
// запрет восстановления вне backupDir / неразрешённых файлов
assert.strictEqual(ed.restoreBackup(rgssExe, path.join(rgssDir, 'Save1.rvdata2')).ok, false, 'restore вне backupDir отклонён');
assert.strictEqual(ed.restoreBackup(rgssExe, '../../etc/passwd').ok, false, 'restore с ../ отклонён');
assert.strictEqual(ed.restoreBackup(rgssExe, _internal.exeKey(rgssExe) + '/x/../Save1.rvdata2').ok, false, 'restore с ../ внутри отклонён');
assert.strictEqual(ed.restoreBackup(mvExe, rgBackupRel).ok, false, 'чужой ключ/движок отклонён');

// --- сложная RGSS-фикстура: I-строка в UTF-8 (:E=>true) и userdef Table (_dump) ---
const sym = (s) => { const b = Buffer.from(s, 'latin1'); return Buffer.concat([H('3a' + ((b.length + 5).toString(16).padStart(2, '0'))), b]); };
const bytesSeq = (buf) => Buffer.concat([H((buf.length + 5).toString(16).padStart(2, '0')), buf]);
const ruName = Buffer.from('Привет', 'utf8');
const rgssComplex = Buffer.concat([
  H('0408'), H('6f'), sym('Game_Party'), H('08'),
  sym('@_gold'), H('690f'),
  sym('@_name'), H('49'), H('22'), bytesSeq(ruName), H('06'), sym('E'), H('54'),
  sym('@_table'), H('75'), sym('Table'), bytesSeq(Buffer.from('TBLDATA', 'latin1'))
]);
wf(path.join(rgssDir, 'Save4.rvdata2'), rgssComplex);
const rgssList2 = ed.list(rgssExe);
const sRg4 = rgssList2.saves.find(s => s.rel === 'Save4.rvdata2');
assert.ok(sRg4 && sRg4.editable === true, 'сложный RGSS editable: ' + (sRg4 && sRg4.note));
assert.deepStrictEqual(sRg4.info.classNames.slice().sort(), ['Game_Party', 'Table'], 'classNames: Game_Party + Table (userdef)');
const rRg4 = ed.read(rgssExe, sRg4.id);
assert.strictEqual(rRg4.ok, true);
assert.strictEqual(rRg4.editable, true);
assert.strictEqual(rRg4.json.ivars['@_name'].value, 'Привет', 'UTF-8 строка из I"');
assert.strictEqual(rRg4.json.ivars['@_name'].ivars.E, true, 'ivar :E сохранён');
assert.deepStrictEqual(rRg4.json.ivars['@_table'], { __ruby: 'userdef', class: 'Table', b64: Buffer.from('TBLDATA').toString('base64') }, 'userdef Table');
assert.ok(marshalEncode(rRg4.json).equals(rgssComplex), 'сложный RGSS encode(decode) байт-в-байт');
const rRg4Mod = JSON.parse(rRg4.text);
rRg4Mod.ivars['@_gold'] = 77;
const wRg4 = ed.write(rgssExe, sRg4.id, { json: rRg4Mod });
assert.strictEqual(wRg4.ok, true, 'write сложного RGSS: ' + JSON.stringify(wRg4));
const rRg4b = ed.read(rgssExe, sRg4.id);
assert.strictEqual(rRg4b.json.ivars['@_gold'], 77);
assert.strictEqual(rRg4b.json.ivars['@_name'].value, 'Привет', 'UTF-8 строка пережила запись');
assert.ok(marshalEncode(rRg4b.json).equals(fs.readFileSync(path.join(rgssDir, 'Save4.rvdata2'))), 'файл = encode(json)');

// ============================================================
// 5. Ren'Py .save (zip)
// ============================================================
const rpDir = path.join(tmp, 'renpygame');
mkdirp(path.join(rpDir, 'game', 'saves'));
wf(path.join(rpDir, 'game', 'script.rpy'), '# renpy');
wf(path.join(rpDir, 'Game.exe'), 'x');
const rpExe = path.join(rpDir, 'Game.exe');

const rpZip1 = _internal.zipWrite([
  { name: 'log', data: Buffer.from([0x80, 0x04, 0x95, 0x10, 0x00, 0x01, 0x02, 0x03]) },
  { name: 'json', data: Buffer.from(JSON.stringify({ _save_name: 'Slot 1', _version: '1.0', money: 10 }), 'utf8') },
  { name: 'screenshot.png', data: Buffer.from('PNG-BYTES-1') },
  { name: 'extra_info', data: Buffer.from(JSON.stringify({ chapter: 2 }), 'utf8') }
]);
const rpFile1 = path.join(rpDir, 'game', 'saves', '1-1.save');
wf(rpFile1, rpZip1);

const rpZip2 = _internal.zipWrite([
  { name: 'log', data: Buffer.from([0x80, 0x04, 0x95, 0x01, 0xaa, 0xbb]) },
  { name: 'screenshot.png', data: Buffer.from('PNG-BYTES-2') }
]);
wf(path.join(rpDir, 'game', 'saves', '1-2.save'), rpZip2);

// «настоящий» deflate-zip (как пишет Python zipfile)
function makeDeflateZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data), 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = _internal.crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    local.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat(local.concat(central, [eocd]));
}
const rpZip3 = makeDeflateZip([
  { name: 'log', data: Buffer.from([0x80, 0x04, 0x95, 0x02]) },
  { name: 'json', data: Buffer.from(JSON.stringify({ _save_name: 'Deflated', money: 33, text: 'сжатый json '.repeat(20) }), 'utf8') },
  { name: 'screenshot.png', data: Buffer.from('PNG3') }
]);
wf(path.join(rpDir, 'game', 'saves', '1-3.save'), rpZip3);
// битый .save
wf(path.join(rpDir, 'game', 'saves', 'broken.save'), Buffer.from('not a zip at all'));

const rpList = ed.list(rpExe);
assert.strictEqual(rpList.ok, true);
assert.strictEqual(rpList.engine, 'renpy', 'движок Ren\'Py определён');
assert.strictEqual(rpList.saves.length, 4, 'четыре .save');
const rpSavesDir = rpList.dirs.find(d => d.rel === 'game/saves');
assert.ok(rpSavesDir && rpSavesDir.exists && rpSavesDir.count === 4, 'game/saves: 4 файла');
const sRp1 = rpList.saves.find(s => s.rel === 'game/saves/1-1.save');
const sRp2 = rpList.saves.find(s => s.rel === 'game/saves/1-2.save');
const sRp3 = rpList.saves.find(s => s.rel === 'game/saves/1-3.save');
const sRpBroken = rpList.saves.find(s => s.rel === 'game/saves/broken.save');
assert.strictEqual(sRp1.slot, '1-1');
assert.strictEqual(sRp1.format, 'renpyzip');
assert.strictEqual(sRp1.editable, true);
assert.strictEqual(sRp1.info.saveName, 'Slot 1');
assert.deepStrictEqual(sRp1.info.entries, ['log', 'json', 'screenshot.png', 'extra_info']);
assert.strictEqual(sRp1.info.hasJson, true);
assert.strictEqual(sRp2.format, 'renpyzip');
assert.strictEqual(sRp2.editable, false, 'без json — не редактируется');
assert.ok(/pickle/.test(sRp2.note), 'note про pickle: ' + sRp2.note);
assert.strictEqual(sRp2.info.hasJson, false);
assert.strictEqual(sRp3.format, 'renpyzip');
assert.strictEqual(sRp3.editable, true, 'deflate-запись json читается');
assert.strictEqual(sRp3.info.saveName, 'Deflated');
assert.strictEqual(sRpBroken.format, 'binary', 'битый .save — binary');
assert.strictEqual(sRpBroken.editable, false);

// read с json
const rRp1 = ed.read(rpExe, sRp1.id);
assert.strictEqual(rRp1.ok, true);
assert.strictEqual(rRp1.format, 'renpyzip');
assert.strictEqual(rRp1.editable, true);
assert.strictEqual(rRp1.json.money, 10);
assert.strictEqual(rRp1.json._save_name, 'Slot 1');
assert.ok(JSON.parse(rRp1.text).money === 10, 'text — JSON');
assert.ok(Array.isArray(rRp1.meta.entries) && rRp1.meta.entries.length === 4, 'meta.entries');
assert.deepStrictEqual(rRp1.meta.entries.map(e => e.name), ['log', 'json', 'screenshot.png', 'extra_info']);
assert.deepStrictEqual(rRp1.meta.extra, { chapter: 2 }, 'meta.extra из extra_info');
assert.strictEqual(rRp1.meta.log.size, 8, 'meta.log.size');

// read без json
const rRp2 = ed.read(rpExe, sRp2.id);
assert.strictEqual(rRp2.ok, true);
assert.strictEqual(rRp2.editable, false);
assert.strictEqual(rRp2.json, undefined);
assert.ok(/json/.test(rRp2.reason), 'reason: нет записи json');
assert.ok(/pickle/.test(rRp2.note), 'note: pickle не редактируется');
assert.deepStrictEqual(rRp2.meta.entries.map(e => e.name), ['log', 'screenshot.png']);
assert.strictEqual(ed.write(rpExe, sRp2.id, { json: { money: 1 } }).ok, false, 'write без json отклонён');

// read deflate
const rRp3 = ed.read(rpExe, sRp3.id);
assert.strictEqual(rRp3.ok, true);
assert.strictEqual(rRp3.editable, true);
assert.strictEqual(rRp3.json.money, 33);
assert.strictEqual(rRp3.json.text, 'сжатый json '.repeat(20));

// write: меняем json, остальные записи должны сохраниться
const rpOld = fs.readFileSync(rpFile1);
const rpMod = JSON.parse(rRp1.text);
rpMod.money = 55;
rpMod._save_name = 'Slot 1 edited';
const wRp = ed.write(rpExe, sRp1.id, { json: rpMod });
assert.strictEqual(wRp.ok, true, 'write renpy ok: ' + JSON.stringify(wRp));
assert.strictEqual(wRp.format, 'renpyzip');
assert.ok(fs.readFileSync(path.join(backupRoot, wRp.backup)).equals(rpOld), 'бэкап zip = старые байты');
const rebuilt = fs.readFileSync(rpFile1);
assert.ok(rebuilt.length > 22 && rebuilt.readUInt32LE(0) === 0x04034b50, 'пересобранный zip начинается с local header');
const zipAfter = _internal.zipRead(rebuilt);
assert.deepStrictEqual(zipAfter.entries.map(e => e.name), ['log', 'json', 'screenshot.png', 'extra_info'], 'порядок записей сохранён');
const byNameAfter = new Map(zipAfter.entries.map(e => [e.name, e.data]));
assert.deepStrictEqual(byNameAfter.get('log'), Buffer.from([0x80, 0x04, 0x95, 0x10, 0x00, 0x01, 0x02, 0x03]), 'log сохранён');
assert.deepStrictEqual(byNameAfter.get('screenshot.png'), Buffer.from('PNG-BYTES-1'), 'screenshot сохранён');
assert.deepStrictEqual(JSON.parse(byNameAfter.get('extra_info').toString('utf8')), { chapter: 2 });
assert.strictEqual(JSON.parse(byNameAfter.get('json').toString('utf8')).money, 55, 'json заменён');
assert.strictEqual(ed.read(rpExe, sRp1.id).json.money, 55, 'read после write');
// у записи json корректный CRC (проверка пересборки)
const jsonEntry = _internal.zipRead(rebuilt).entries.find(e => e.name === 'json');
assert.strictEqual(jsonEntry.crc, _internal.crc32(jsonEntry.data), 'CRC32 записи json корректен');

// write deflate-сохранения: пересборка в store сохраняет данные
const rpMod3 = JSON.parse(rRp3.text);
rpMod3.money = 44;
const wRp3 = ed.write(rpExe, sRp3.id, { json: rpMod3 });
assert.strictEqual(wRp3.ok, true, 'write deflate-сохранения ok: ' + JSON.stringify(wRp3));
assert.strictEqual(ed.read(rpExe, sRp3.id).json.money, 44);
assert.strictEqual(ed.read(rpExe, sRp3.id).json.text, 'сжатый json '.repeat(20), 'текст из deflate сохранён');

// restore Ren'Py
const lbRp = ed.listBackups(rpExe);
const rpBak = lbRp.backups.find(b => b.relPath === 'game/saves/1-1.save');
assert.ok(rpBak, 'бэкап 1-1.save в списке');
const rrRp = ed.restoreBackup(rpExe, rpBak.rel);
assert.strictEqual(rrRp.ok, true, 'restore renpy: ' + JSON.stringify(rrRp));
assert.ok(fs.readFileSync(rpFile1).equals(rpOld), 'zip восстановлен байт-в-байт');
assert.strictEqual(ed.read(rpExe, sRp1.id).json.money, 10, 'после restore money=10');
assert.ok(rrRp.backup, 'текущий файл перед restore сохранён во второй бэкап');

// ============================================================
// 6. Generic: JSON, бинарь, корневые файлы, подпапки
// ============================================================
const genDir = path.join(tmp, 'genericgame');
mkdirp(genDir);
wf(path.join(genDir, 'Game.exe'), 'x');
const genExe = path.join(genDir, 'Game.exe');
wf(path.join(genDir, 'save', 'data.json'), JSON.stringify({ level: 3, name: 'hero' }));
wf(path.join(genDir, 'save', 'broken.sav'), Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00]));
wf(path.join(genDir, 'saves', 'auto.sav'), JSON.stringify({ level: 4, auto: true }));
wf(path.join(genDir, 'root.sav'), JSON.stringify({ level: 9 }));

const genList = ed.list(genExe);
assert.strictEqual(genList.ok, true);
assert.strictEqual(genList.engine, 'other', 'generic движок = other');
assert.strictEqual(genList.saves.length, 4, '4 generic-файла: ' + JSON.stringify(genList.saves.map(s => s.rel)));
const sGenJson = genList.saves.find(s => s.rel === 'save/data.json');
const sGenBin = genList.saves.find(s => s.rel === 'save/broken.sav');
const sGenAuto = genList.saves.find(s => s.rel === 'saves/auto.sav');
const sGenRoot = genList.saves.find(s => s.rel === 'root.sav');
assert.ok(sGenJson && sGenBin && sGenAuto && sGenRoot, 'все generic файлы найдены');
assert.strictEqual(sGenJson.format, 'json');
assert.strictEqual(sGenJson.editable, true);
assert.strictEqual(sGenJson.slot, null);
assert.strictEqual(sGenBin.format, 'binary');
assert.strictEqual(sGenBin.editable, false);
assert.ok(sGenBin.note, 'у бинарного есть note');
assert.strictEqual(sGenAuto.format, 'json');
assert.strictEqual(sGenAuto.editable, true);
assert.strictEqual(sGenRoot.format, 'json');
assert.strictEqual(sGenRoot.editable, true);
assert.ok(genList.dirs.find(d => d.rel === 'save' && d.exists).count === 2, 'save/: 2 файла');
assert.ok(genList.dirs.find(d => d.rel === 'SaveData' && !d.exists), 'SaveData отсутствует');

const rGen = ed.read(genExe, sGenJson.id);
assert.strictEqual(rGen.ok, true);
assert.strictEqual(rGen.format, 'json');
assert.strictEqual(rGen.editable, true);
assert.strictEqual(rGen.json.level, 3);
const genMod = JSON.parse(rGen.text);
genMod.level = 42;
const genOld = fs.readFileSync(path.join(genDir, 'save', 'data.json'), 'utf8');
const wGen = ed.write(genExe, sGenJson.id, { json: genMod });
assert.strictEqual(wGen.ok, true, 'generic write ok');
assert.strictEqual(fs.readFileSync(path.join(backupRoot, wGen.backup), 'utf8'), genOld, 'generic бэкап = старые байты');
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(genDir, 'save', 'data.json'), 'utf8')).level, 42);
assert.strictEqual(ed.read(genExe, sGenJson.id).json.level, 42);
assert.strictEqual(ed.write(genExe, sGenBin.id, { json: { a: 1 } }).ok, false, 'write в бинарь отклонён');
const rGenBin = ed.read(genExe, sGenBin.id);
assert.strictEqual(rGenBin.ok, true);
assert.strictEqual(rGenBin.editable, false);
assert.ok(rGenBin.reason && /бинарный/.test(rGenBin.reason), 'reason про бинарь');

// невалидный payload
assert.strictEqual(ed.write(genExe, sGenJson.id, {}).ok, false, 'write без json/text отклонён');
assert.strictEqual(ed.write(genExe, sGenJson.id, { text: '{bad json' }).ok, false, 'write с битым text отклонён');
assert.strictEqual(ed.write(genExe, sGenJson.id, { json: 123 }).ok, false, 'write primitive json отклонён');

// restore generic (бэкап сохраняет старый уровень 3)
const lbGen = ed.listBackups(genExe);
assert.strictEqual(lbGen.backups.length, 1);
const rrGen = ed.restoreBackup(genExe, { rel: lbGen.backups[0].rel });
assert.strictEqual(rrGen.ok, true, 'restore generic по объекту {rel}');
assert.strictEqual(ed.read(genExe, sGenJson.id).json.level, 3, 'generic восстановлен');

// ============================================================
// 7. Отсутствие папок, пустой список, лимиты
// ============================================================
const emptyDir = path.join(tmp, 'emptygame');
mkdirp(emptyDir);
wf(path.join(emptyDir, 'Game.exe'), 'x');
const emptyExe = path.join(emptyDir, 'Game.exe');
const emptyList = ed.list(emptyExe);
assert.strictEqual(emptyList.ok, true, 'list без папок сохранений не падает');
assert.strictEqual(emptyList.saves.length, 0);
assert.ok(emptyList.dirs.length > 0 && emptyList.dirs.every(d => d.exists === false && d.count === 0), 'все каталоги exists:false');
const rEmpty = ed.read(emptyExe, 'save:AAAA');
assert.strictEqual(rEmpty.ok, false, 'read неизвестного id -> ok:false');
assert.strictEqual(ed.write(emptyExe, 'save:AAAA', { json: {} }).ok, false);
assert.deepStrictEqual(ed.listBackups(emptyExe).backups, [], 'бэкапов нет');
assert.strictEqual(ed.restoreBackup(emptyExe, 'x/y').ok, false, 'restore в пустой игре отклонён');
assert.strictEqual(ed.list('').ok, false, 'пустой gameExe');
assert.strictEqual(ed.list(path.join(tmp, 'no-such-dir', 'Game.exe')).ok, false, 'несуществующий каталог игры');
assert.strictEqual(ed.read(mvExe, null).ok, false, 'read без id');

// лимит размера файла
const edSmall = createSaveEditor({ backupDir: path.join(tmp, 'backups-small'), maxFileBytes: 16, now: () => fixedNow });
const smallList = edSmall.list(genExe);
assert.strictEqual(smallList.ok, true);
const smallJson = smallList.saves.find(s => s.rel === 'save/data.json');
assert.strictEqual(smallJson.editable, false, 'файл больше лимита не редактируется');
assert.ok(/лимит/.test(smallJson.note || ''), 'note про лимит');
const rSmall = edSmall.read(genExe, smallJson.id);
assert.strictEqual(rSmall.ok, false, 'read больше лимита -> ok:false');
assert.ok(/лимит/.test(rSmall.error || ''), 'ошибка про лимит');
assert.strictEqual(edSmall.write(genExe, smallJson.id, { json: { a: 1 } }).ok, false, 'write больше лимита отклонён');

// лимит числа записей
const edOne = createSaveEditor({ backupDir: path.join(tmp, 'backups-one'), maxEntries: 1, now: () => fixedNow });
const oneList = edOne.list(genExe);
assert.strictEqual(oneList.ok, true);
assert.strictEqual(oneList.saves.length, 1, 'maxEntries=1 ограничивает список');
assert.strictEqual(oneList.truncated, true, 'truncated=true при обрезке');

// ============================================================
// 8. Чужие/некорректные данные не роняют API
// ============================================================
assert.doesNotThrow(() => ed.list(null));
assert.doesNotThrow(() => ed.read(null, 'save:x'));
assert.doesNotThrow(() => ed.write(null, 'save:x', {}));
assert.doesNotThrow(() => ed.listBackups(null));
assert.doesNotThrow(() => ed.restoreBackup(null, null));
// path traversal в restore: абсолютный путь снаружи backupDir
const evilAbs = path.join(tmp, 'evil.txt');
fs.writeFileSync(evilAbs, 'evil');
assert.strictEqual(ed.restoreBackup(genExe, evilAbs).ok, false, 'restore абсолютного пути вне backupDir отклонён');
// восстановление файла, не входящего в разрешённые (например _meta.json)
const anyBackup = ed.listBackups(genExe).backups[0];
assert.ok(anyBackup && anyBackup.rel.endsWith('save/data.json'));
const fakeRel = anyBackup.rel.replace('save/data.json', 'Game.exe');
assert.strictEqual(ed.restoreBackup(genExe, fakeRel).ok, false, 'restore Game.exe (не сохранение) отклонён');

console.log('saveeditor-092.test.js: ok');
