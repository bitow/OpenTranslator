'use strict';
// Артефактная верификация (tools/verify-artifacts.js) + выбор игрового exe
// (tools/scan-engines.js): синтетические фикстуры в temp-каталоге.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gw = require('../server/godotwrite');
const godot = require('../server/godot');
const scn = require('../server/scn');
const { findJaPoEntry, listKrkrArtifacts, verifyGodot, verifyKrkr, verifyWolf } = require('../tools/verify-artifacts');
const scanEngines = require('../tools/scan-engines');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-art-'));
const mk = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };

// ---------- scan-engines: служебные exe не выбираются как игровые ----------
assert.strictEqual(scanEngines.isAuxExe('notification_helper.exe'), true);
assert.strictEqual(scanEngines.isAuxExe('crashpad_handler.exe'), true);
assert.strictEqual(scanEngines.isAuxExe('Game.exe'), false);
assert.strictEqual(scanEngines.exeRank('Config.exe'), 2, 'Config.exe — утилита, не игровой exe');
assert.strictEqual(scanEngines.exeRank('notification_helper.exe'), 1);
assert.strictEqual(scanEngines.exeRank('昨夜お楽しみでしたねV1.1.0.exe'), 3);
assert.deepStrictEqual(
  scanEngines.rankExes(['notification_helper.exe', 'Game.exe']), ['Game.exe', 'notification_helper.exe']);
assert.deepStrictEqual(
  scanEngines.rankExes(['Config.exe', 'notification_helper.exe', 'Game.exe']),
  ['Game.exe', 'Config.exe', 'notification_helper.exe']);
// NW.js-папка: реальный exe + notification_helper → выбран реальный
const nwDir = path.join(tmp, 'nw-game');
mk(path.join(nwDir, 'package.json'), JSON.stringify({ main: 'index.html' }));
mk(path.join(nwDir, 'index.html'), '<html><body></body></html>');
mk(path.join(nwDir, 'notification_helper.exe'), 'x');
mk(path.join(nwDir, 'Yoru.exe'), 'x');
const picked = scanEngines.pickExe(nwDir, fs.readdirSync(nwDir));
assert.strictEqual(picked.engine, 'nw');
assert.strictEqual(path.basename(picked.exe), 'Yoru.exe');
// только служебный exe в папке — всё равно возвращаем его (не теряем игру)
const auxOnly = path.join(tmp, 'aux-only');
mk(path.join(auxOnly, 'notification_helper.exe'), 'x');
assert.strictEqual(path.basename(scanEngines.pickExe(auxOnly, fs.readdirSync(auxOnly)).exe), 'notification_helper.exe');

// ---------- godot: ja-.po в паке → ot-tr/patch.pck → шов --main-pack ----------
const JA_PO = [
  'msgid "start"', 'msgstr "はじめます、よろしくお願いします"', '',
  'msgid "end"', 'msgstr "おわりです、またあした"', ''
].join('\n');
const gDir = path.join(tmp, 'godot-game');
mk(path.join(gDir, 'Game.exe'), 'x');
const origPck = path.join(gDir, 'Game.pck');
fs.writeFileSync(origPck, gw.buildPck([
  { path: 'project.godot', data: Buffer.from('config_version=5\n') },
  { path: 'InternalTranslations/ja.po', data: Buffer.from(JA_PO, 'utf8') }
], { engine: [4, 1, 4], version: 2 }));
const pk = godot.openPck(origPck);
const entry = findJaPoEntry(pk);
assert.ok(entry && entry.name === 'InternalTranslations/ja.po', 'найден ja-.po ресурс');
assert.strictEqual(entry.ja, 2);

(async () => {
  const tr = async (t) => '[RU] ' + t;
  const rec = await verifyGodot({ name: 'godot-game', exe: path.join(gDir, 'Game.exe') },
    { via: 'direct', port: 0, tr: tr });
  assert.strictEqual(rec.ok, true, 'godot: patch.pck собран и шов принят: ' + JSON.stringify(rec));
  assert.ok(fs.existsSync(path.join(gDir, 'ot-tr', 'patch.pck')), 'patch.pck на месте');
  assert.ok(/--main-pack/.test(rec.seamArgs), 'godotMainPackArgs вернул --main-pack');
  // повторный прогон: артефакт уже есть — пересборки нет (existed)
  const rec2 = await verifyGodot({ name: 'godot-game', exe: path.join(gDir, 'Game.exe') },
    { via: 'direct', port: 0, tr: tr });
  assert.strictEqual(rec2.ok, true);
  assert.strictEqual(rec2.existed, true);
  // игра без .po — честный fail с причиной
  const gDir2 = path.join(tmp, 'godot-nopo');
  mk(path.join(gDir2, 'Game.exe'), 'x');
  fs.writeFileSync(path.join(gDir2, 'Game.pck'), gw.buildPck([
    { path: 'project.godot', data: Buffer.from('config_version=5\n') }
  ], { engine: [4, 1, 4], version: 2 }));
  const rec3 = await verifyGodot({ name: 'nopo', exe: path.join(gDir2, 'Game.exe') },
    { via: 'direct', port: 0, tr: tr });
  assert.strictEqual(rec3.ok, false);
  assert.strictEqual(rec3.reason, 'no-ja-po');

  // ---------- krkr: артефакты loose (ot-tr/scenario) и inplace (.otbak) ----------
  const kDir = path.join(tmp, 'krkr-game');
  mk(path.join(kDir, 'GAME.EXE'), 'x');
  mk(path.join(kDir, 'data', 'scenario', 'a.ks'), '[cm]\n*start\nこんにちは世界\n');
  assert.deepStrictEqual(listKrkrArtifacts(kDir).loose, []);
  mk(path.join(kDir, 'ot-tr', 'scenario', 'a.ks'), scn.encodeKsUtf16('[cm]\n*start\nПривет мир\n'));
  mk(path.join(kDir, 'AfterInit2.tjs'), '// OpenTranslator: Storages.addAutoPath("ot-tr/");\n');
  const a1 = listKrkrArtifacts(kDir);
  assert.strictEqual(a1.loose.length, 1);
  assert.strictEqual(a1.hooks.length, 1);

  const kDir2 = path.join(tmp, 'krkr-inplace');
  mk(path.join(kDir2, 'GAME.EXE'), 'x');
  const ksFile = path.join(kDir2, 'data', 'scenario', 'b.ks');
  mk(ksFile, scn.encodeKsUtf16('*start\nこんにちは世界\n'));
  fs.writeFileSync(ksFile + '.otbak', fs.readFileSync(ksFile));   // бэкап == файл → не артефакт
  assert.strictEqual(listKrkrArtifacts(kDir2).inplace.length, 0);
  fs.writeFileSync(ksFile, scn.encodeKsUtf16('*start\nПривет мир\n')); // файл изменён (бэкап старый)
  assert.strictEqual(listKrkrArtifacts(kDir2).inplace.length, 1);

  // verifyKrkr: существующий loose-артефакт → ok без перезапуска конвейера
  const recK = await verifyKrkr({ name: 'krkr-game', exe: path.join(kDir, 'GAME.EXE') },
    { via: 'direct', port: 0, tr: tr });
  assert.strictEqual(recK.ok, true);
  assert.strictEqual(recK.kind, 'loose(ot-tr/**/*.ks + addAutoPath-хук)');

  // ---------- wolf: маркер ot-tr/wolf/ot_wolf.json (installWolfHook) ----------
  const wDir = path.join(tmp, 'wolf-game');
  mk(path.join(wDir, 'Game.exe'), 'x');
  mk(path.join(wDir, 'Data.wolf'), 'DW');
  const recW = verifyWolf({ name: 'wolf-game', exe: path.join(wDir, 'Game.exe') }, {});
  assert.strictEqual(recW.ok, true, 'wolf: маркер установлен: ' + JSON.stringify(recW));
  assert.ok(fs.existsSync(path.join(wDir, 'ot-tr', 'wolf', 'ot_wolf.json')));
  // не-wolf папка → fail not-wolf
  const plain = path.join(tmp, 'plain');
  mk(path.join(plain, 'Game.exe'), 'x');
  assert.strictEqual(verifyWolf({ name: 'plain', exe: path.join(plain, 'Game.exe') }, {}).reason, 'not-wolf');

  console.log('verify-artifacts.test.js: ok');
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
