'use strict';
// Тесты : шрифты Godot / KiriKiri-KAG3 / Wolf RPG (синтетика).
// Godot: text .tscn/.tres, бинарные RSRC/RSCC (FontFile.data, Theme,
// PackedScene._bundled), швы main-pack и in-place. Krkr: init-хук TJS с
// override-функциями. Wolf: Game.dat (loose + из .wolf-архива).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fonts = require('../server/fonts');
const gt = require('../server/godottext');
const godot = require('../server/godot');
const godotwrite = require('../server/godotwrite');
const scn = require('../server/scn');
const wolf = require('../server/wolf');
const xp3write = require('../server/xp3write');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-fontengines-'));

// Минимальный TTF с name-таблицей (family) — как в fonts.test.js.
function makeTestTtf(family) {
  const strBE = Buffer.alloc(family.length * 2);
  for (let i = 0; i < family.length; i++) {
    const c = family.charCodeAt(i);
    strBE[i * 2] = (c >> 8) & 0xff;
    strBE[i * 2 + 1] = c & 0xff;
  }
  const rec = Buffer.alloc(12);
  rec.writeUInt16BE(3, 0);
  rec.writeUInt16BE(1, 2);
  rec.writeUInt16BE(0x0409, 4);
  rec.writeUInt16BE(1, 6);
  rec.writeUInt16BE(strBE.length, 8);
  rec.writeUInt16BE(0, 10);
  const nameTable = Buffer.concat([
    (() => { const b = Buffer.alloc(6); b.writeUInt16BE(0, 0); b.writeUInt16BE(1, 2); b.writeUInt16BE(18, 4); return b; })(),
    rec, strBE
  ]);
  const header = Buffer.alloc(12);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(16, 6);
  const tableRec = Buffer.alloc(16);
  tableRec.write('name', 0, 'latin1');
  tableRec.writeUInt32BE(28, 8);
  tableRec.writeUInt32BE(nameTable.length, 12);
  return Buffer.concat([header, tableRec, nameTable]);
}

const otDir = path.join(tmp, 'ot');
const fontsDir = path.join(otDir, 'data', 'fonts');
fs.mkdirSync(fontsDir, { recursive: true });
const catalogTtf = path.join(fontsDir, fonts.FONT_FILE_NAME);
const TTF = makeTestTtf('Unifont Smooth');
fs.writeFileSync(catalogTtf, TTF);
const mk = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };

// ---------------- RSRC-билдеры для синтетики Godot ----------------
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; };
const rsrcStr = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length + 1), b, Buffer.from([0])]); };
const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v | 0, 0); return b; };
const vInt = (v) => Buffer.concat([u32(3), i32(v)]);
const vBool = (v) => Buffer.concat([u32(2), i32(v ? 1 : 0)]);
const vStr = (s) => Buffer.concat([u32(5), rsrcStr(s)]);
const vPackedBytes = (b) => Buffer.concat([u32(31), u32(b.length), b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
const vPackedStrArr = (arr) => Buffer.concat([u32(34), u32(arr.length), ...arr.map(rsrcStr)]);
const vInt32Arr = (arr) => {
  const data = Buffer.alloc(arr.length * 4);
  arr.forEach((v, i) => data.writeInt32LE(v | 0, i * 4));
  return Buffer.concat([u32(32), u32(arr.length), data]);
};
const vArray = (els) => Buffer.concat([u32(30), u32(els.length), ...els]);
const vDict = (entries) => Buffer.concat([u32(26), u32(entries.length),
  ...entries.flatMap(([k, v]) => [vStr(k), v])]);
function buildRsrc(type, names, props, fmt) {
  const body = Buffer.concat([rsrcStr(type), u32(props.length),
    ...props.map(([n, v]) => Buffer.concat([u32(names.indexOf(n)), v]))]);
  const head = Buffer.concat([
    Buffer.from('RSRC', 'latin1'), u32(0), u32(0), u32(4), u32(7), u32(fmt || 6),
    rsrcStr(type), u64(0), u32(3), u64(1), Buffer.alloc(11 * 4),
    u32(names.length), ...names.map(rsrcStr),
    u32(0),
    u32(1), rsrcStr('local://' + type) // int resource
  ]);
  const ofsPos = head.length;
  const headWithOfs = Buffer.concat([head, u64(0)]);
  const resOffset = headWithOfs.length;
  const buf = Buffer.from(Buffer.concat([headWithOfs, body]));
  buf.writeBigUInt64LE(BigInt(resOffset), ofsPos);
  return buf;
}
function buildFontFileRsrc(dataBytes, fmt) {
  const names = ['resource_local_to_scene', 'resource_name', 'data'];
  return buildRsrc('FontFile', names, [
    ['resource_local_to_scene', vBool(false)],
    ['resource_name', vStr('')],
    ['data', vPackedBytes(dataBytes)]
  ], fmt);
}
function buildThemeRes(fontSize) {
  const names = ['resource_local_to_scene', 'resource_name', 'Label/font_sizes/font_size', 'default_font_size'];
  return buildRsrc('Theme', names, [
    ['resource_local_to_scene', vBool(false)],
    ['resource_name', vStr('')],
    ['Label/font_sizes/font_size', vInt(fontSize)],
    ['default_font_size', vInt(fontSize + 2)]
  ], 6);
}
function buildSceneScn(fontSize) {
  const names = ['resource_local_to_scene', 'resource_name', '_bundled'];
  const bundled = vDict([
    ['names', vPackedStrArr(['theme_override_font_sizes/font_size', 'text'])],
    ['variants', vArray([vInt(fontSize), vStr('Hi')])],
    ['nodes', vInt32Arr([-1, -1, 0, 0, -1, 1, 0, 0, 0])]
  ]);
  return buildRsrc('PackedScene', names, [
    ['resource_local_to_scene', vBool(false)],
    ['resource_name', vStr('')],
    ['_bundled', bundled]
  ], 6);
}
// Значение первого элемента variants у синтетического PackedScene.
function sceneFirstVariantInt(buf) {
  const rs = gt.parseRsrc(buf);
  const bp = rs.resources[0].props.find((p) => p.name === '_bundled');
  let p = bp.start + 4;
  let dn = buf.readUInt32LE(p); p += 4; dn &= 0x7fffffff;
  let variantsV = null;
  for (let i = 0; i < dn; i++) {
    const k = gt.rsrcVariant(buf, p, rs.opt); p = k.end;
    const v = gt.rsrcVariant(buf, p, rs.opt); p = v.end;
    if (k.str && k.str.str === 'variants') variantsV = v;
  }
  const q = variantsV.start + 4;
  let vn = buf.readUInt32LE(q); vn &= 0x7fffffff;
  const el = gt.rsrcVariant(buf, q + 4, rs.opt);
  assert.strictEqual(el.type, gt.RV.INT);
  return buf.readInt32LE(el.start + 4);
}

// ============================================================
// 1. Godot 4: .fontdata (RSCC) + text/binary font_size + seam A.
// ============================================================
{
  const root = path.join(tmp, 'godot4');
  fs.mkdirSync(root, { recursive: true });
  const exe = path.join(root, 'Game.exe');
  fs.writeFileSync(exe, 'MZ fake godot 4.3 exe');
  if (typeof require('zlib').zstdCompressSync !== 'function') {
    console.log('font-engines.test.js: RSCC-тест пропущен (в Node ' + process.version + ' нет zstd)');
  } else {
  const fontdata = gt.rsrcToRscc(buildFontFileRsrc(Buffer.from('ORIGINAL-FONT-DATA')), { f1: 2, chunkSize: 4096 });
  assert.strictEqual(fontdata.slice(0, 4).toString('latin1'), 'RSCC');
  const themeTres = [
    '[gd_resource type="Theme" load_steps=2 format=3]',
    '',
    '[resource]',
    'default_font_size = 16',
    'Label/font_sizes/font_size = 14',
    'Button/font_sizes/font_size = 18',
    ''
  ].join('\n');
  const mainTscn = [
    '[gd_scene load_steps=2 format=3]',
    '',
    '[sub_resource type="LabelSettings" id="LS1"]',
    'font_size = 12',
    '',
    '[node name="Label" type="Label"]',
    'theme_override_font_sizes/font_size = 24',
    'text = "Hello"',
    ''
  ].join('\n');
  const pck = godotwrite.buildPck([
    { path: 'project.godot', data: Buffer.from('config_version=5\n') },
    { path: '.godot/imported/test.fontdata', data: fontdata },
    { path: 'ui/theme.tres', data: Buffer.from(themeTres, 'utf8') },
    { path: 'ui/main.tscn', data: Buffer.from(mainTscn, 'utf8') },
    { path: 'binary.scn', data: buildSceneScn(24) },
    { path: 'binary_theme.res', data: buildThemeRes(16) }
  ], { version: 2, engine: [4, 3, 0] });
  fs.writeFileSync(path.join(root, 'Game.pck'), pck);

  assert.strictEqual(fonts.detectEngine(exe), 'godot', 'детект godot');
  const res = fonts.installFontPack(exe, otDir, null, { fontScale: 150 });
  assert.ok(res && res.engine === 'godot' && res.seam === 'inplace-pck', 'шов B (inplace)');
  assert.ok(res.changed === true && res.info.fontData === 1, 'fontdata заменён');
  assert.ok(res.info.sizesText >= 4, 'text размеры: ' + res.info.sizesText);
  assert.ok(res.info.sizesRsrc >= 2, 'binary размеры: ' + res.info.sizesRsrc);

  const patchPath = path.join(root, 'Game.pck');
  assert.ok(fs.existsSync(patchPath), 'Game.pck на месте');
  const pk = godot.openPck(patchPath);
  // .fontdata: FontFile.data == наш TTF
  const fd = gt.rsccToRsrc(pk.read('.godot/imported/test.fontdata'));
  const rsF = gt.parseRsrc(fd);
  const dp = rsF.resources[0].props.find((p) => p.name === 'data');
  const dataLen = fd.readUInt32LE(dp.start + 4);
  assert.ok(fd.slice(dp.start + 8, dp.start + 8 + dataLen).equals(TTF), 'FontFile.data = наш TTF');
  // text
  const th = pk.read('ui/theme.tres').toString('utf8');
  assert.ok(th.includes('default_font_size = 24'), 'default_font_size 16→24');
  assert.ok(th.includes('Label/font_sizes/font_size = 21'), 'Label font_size 14→21');
  assert.ok(th.includes('Button/font_sizes/font_size = 27'), 'Button font_size 18→27');
  const sc = pk.read('ui/main.tscn').toString('utf8');
  assert.ok(sc.includes('theme_override_font_sizes/font_size = 36'), 'override 24→36');
  assert.ok(sc.includes('\nfont_size = 18'), 'LabelSettings font_size 12→18');
  assert.ok(sc.includes('text = "Hello"'), 'текст сцены цел');
  // binary
  assert.strictEqual(sceneFirstVariantInt(pk.read('binary.scn')), 36, 'PackedScene._bundled 24→36');
  const btr = gt.parseRsrc(pk.read('binary_theme.res'));
  const fsProp = btr.resources[0].props.find((p) => p.name === 'Label/font_sizes/font_size');
  assert.strictEqual(btr.resources[0].props[0] && pk.read('binary_theme.res').readInt32LE(fsProp.start + 4), 24, 'Theme.res 16→24');
  assert.ok(pk.read('ot-tr/font_state.json').toString('utf8').includes('"scale":150'), 'state записан');
  // смена масштаба на 100% (шов A): размеры возвращаются к исходным (ratio 100/150)
  const res100 = fonts.installFontPack(exe, otDir, null, { fontScale: 100 });
  assert.ok(res100 && res100.changed === true && res100.skipped !== true, 'откат масштаба переприменён');
  const pk100 = godot.openPck(patchPath);
  const th100 = pk100.read('ui/theme.tres').toString('utf8');
  assert.ok(th100.includes('default_font_size = 16'), 'default_font_size вернулся к 16: ' + th100.match(/default_font_size = \d+/));
  assert.ok(pk100.read('ui/main.tscn').toString('utf8').includes('theme_override_font_sizes/font_size = 24'), 'override вернулся к 24');
  assert.strictEqual(sceneFirstVariantInt(pk100.read('binary.scn')), 24, 'PackedScene._bundled вернулся к 24');
  // идемпотентность
  const res150 = fonts.installFontPack(exe, otDir, null, { fontScale: 150 });
  assert.ok(res150 && res150.changed === true, 'возврат 150% применён');
  const snap = fs.readFileSync(patchPath);
  const res2 = fonts.installFontPack(exe, otDir, null, { fontScale: 150 });
  assert.ok(res2 && res2.skipped === true && res2.changed === false, 'повтор пропущен');
  assert.ok(fs.readFileSync(patchPath).equals(snap), 'Game.pck не переписан');
  }
}

// ============================================================
// 2. Godot 3: raw ttf + DynamicFont fallback + DynamicFont.size.
// ============================================================
{
  const root = path.join(tmp, 'godot3');
  fs.mkdirSync(root, { recursive: true });
  const exe = path.join(root, 'Game.exe');
  fs.writeFileSync(exe, 'fake godot 3 exe');
  const fontTres = [
    '[gd_resource type="DynamicFont" load_steps=2 format=2]',
    '',
    '[ext_resource path="res://fonts/font.ttf" type="DynamicFontData" id=1]',
    '',
    '[resource]',
    'size = 20',
    'outline_size = 2',
    'font_data = ExtResource( 1 )',
    ''
  ].join('\n');
  const panelTscn = [
    '[gd_scene load_steps=3 format=2]',
    '',
    '[ext_resource path="res://fonts/font.tres" type="DynamicFont" id=1]',
    '[ext_resource path="res://fonts/font.ttf" type="DynamicFontData" id=2]',
    '',
    '[sub_resource type="DynamicFont" id="DynamicFont_1"]',
    'size = 16',
    'font_data = ExtResource( 2 )',
    '',
    '[node name="Panel" type="Panel"]',
    ''
  ].join('\n');
  const pck = godotwrite.buildPck([
    { path: 'project.godot', data: Buffer.from('[application]\nconfig/name="sync"\n') },
    { path: 'fonts/font.ttf', data: Buffer.from('RAW-ORIGINAL-TTF') },
    { path: 'fonts/font.tres', data: Buffer.from(fontTres, 'utf8') },
    { path: 'ui/panel.tscn', data: Buffer.from(panelTscn, 'utf8') }
  ], { version: 1, engine: [3, 4, 0] });
  fs.writeFileSync(path.join(root, 'Game.pck'), pck);

  const res = fonts.installFontPack(exe, otDir, 'godot', { fontScale: 150 });
  assert.ok(res && res.engine === 'godot' && res.info.fallbacks === 2, 'fallback в 2 DynamicFont: ' + JSON.stringify(res.info));
  const pk = godot.openPck(path.join(root, 'Game.pck'));
  assert.ok(pk.read('ot_cyrillic.ttf').equals(TTF), 'TTF добавлен в пак');
  assert.ok(pk.read('fonts/font.ttf').toString('latin1').includes('RAW-ORIGINAL-TTF'), 'исходный ttf не заменён');
  const tres = pk.read('fonts/font.tres').toString('utf8');
  assert.ok(tres.includes('[ext_resource path="res://ot_cyrillic.ttf" type="DynamicFontData" id=2]'), 'ext_resource добавлен');
  assert.ok(tres.includes('size = 30'), 'DynamicFont.size 20→30');
  assert.ok(tres.includes('fallback/0 = ExtResource( 2 )'), 'fallback/0 в .tres');
  const tscn = pk.read('ui/panel.tscn').toString('utf8');
  assert.ok(tscn.includes('[ext_resource path="res://ot_cyrillic.ttf" type="DynamicFontData" id=3]'), 'ext_resource в .tscn');
  assert.ok(tscn.includes('size = 24'), 'sub_resource DynamicFont.size 16→24');
  assert.ok(tscn.includes('fallback/0 = ExtResource( 3 )'), 'fallback/0 в .tscn');
  assert.ok(tscn.includes('[ext_resource path="res://fonts/font.tres" type="DynamicFont" id=1]'), 'старые ext_resource целы');
  // идемпотентность
  const res2 = fonts.installFontPack(exe, otDir, 'godot', { fontScale: 150 });
  assert.ok(res2 && res2.skipped === true, 'повтор Godot 3 пропущен');
}

// ============================================================
// 3. Godot in-place шов (бинарь с disable_path_overrides) + перевод.
// ============================================================
{
  const root = path.join(tmp, 'godot-inplace');
  fs.mkdirSync(root, { recursive: true });
  const exe = path.join(root, 'Game.exe');
  fs.writeFileSync(exe, 'compiled without support for path overrides');
  const pck = godotwrite.buildPck([
    { path: 'project.godot', data: Buffer.from('config_version=5\n') },
    { path: 'ui/theme.tres', data: Buffer.from('[gd_resource type="Theme" format=3]\n\n[resource]\ndefault_font_size = 20\n', 'utf8') }
  ], { version: 2, engine: [4, 6, 0] });
  const pckPath = path.join(root, 'Game.pck');
  fs.writeFileSync(pckPath, pck);
  // маркер перевода (шов B): ot-tr/inplace.json + inplace.bin
  mk(path.join(root, 'ot-tr', 'inplace.json'), JSON.stringify({
    seam: 'inplace-pck', pck: 'Game.pck', backup: 'Game.pck.otbak',
    entry: 'translations/ru.po', kind: 'po', data: 'inplace.bin'
  }));
  fs.writeFileSync(path.join(root, 'ot-tr', 'inplace.bin'), Buffer.from('TRANSLATED-PO'));

  const res = fonts.installFontPack(exe, otDir, null, { fontScale: 200 });
  assert.ok(res && res.seam === 'inplace-pck', 'шов B: ' + JSON.stringify(res));
  assert.ok(fs.existsSync(pckPath + '.otbak'), '.otbak создан');
  const pk = godot.openPck(pckPath);
  assert.strictEqual(pk.read('translations/ru.po').toString('utf8'), 'TRANSLATED-PO', 'перевод сохранён');
  assert.ok(pk.read('ui/theme.tres').toString('utf8').includes('default_font_size = 40'), 'размер 20→40 в in-place');
  assert.ok(fs.readFileSync(pckPath + '.otbak').equals(pck), 'бэкап = оригинал');
  // смена масштаба — переприменение от .otbak с сохранением перевода
  const res3 = fonts.installFontPack(exe, otDir, null, { fontScale: 150 });
  assert.ok(res3 && res3.changed === true, 'смена масштаба переприменена');
  const pk3 = godot.openPck(pckPath);
  assert.strictEqual(pk3.read('translations/ru.po').toString('utf8'), 'TRANSLATED-PO', 'перевод цел после переприменения');
  assert.ok(pk3.read('ui/theme.tres').toString('utf8').includes('default_font_size = 30'), 'новый размер 20→30');
}

// ============================================================
// 4. Krkr/KAG3: init-хук с font override-функциями.
// ============================================================
{
  const root = path.join(tmp, 'krkr');
  fs.mkdirSync(root, { recursive: true });
  const exe = path.join(root, 'game.eXe');
  fs.writeFileSync(exe, 'krkr exe');
  fs.writeFileSync(path.join(root, 'data.xp3'),
    xp3write.buildXp3([{ name: 'bg/room.png', data: Buffer.from('PNG') }]));
  assert.strictEqual(fonts.detectEngine(exe), 'krkr', 'детект krkr');
  const res = fonts.installFontPack(exe, otDir, null, { fontScale: 130 });
  assert.ok(res && res.engine === 'krkr' && res.copied === true, 'krkr font: ' + JSON.stringify(res));
  assert.ok(fs.existsSync(path.join(root, 'ot-tr', 'ot_cyrillic.ttf')), 'ttf в ot-tr/');
  const fcfg = JSON.parse(fs.readFileSync(path.join(root, 'ot-tr', 'font.json'), 'utf8'));
  assert.strictEqual(fcfg.face, 'Unifont Smooth');
  assert.strictEqual(fcfg.scale, 130);
  const hook = fs.readFileSync(path.join(root, 'AfterInit2.tjs'), 'utf8');
  assert.ok(hook.includes('addAutoPath("ot-tr/")'), 'addAutoPath сохранён');
  assert.ok(hook.includes('MessageLayer_config_override') && hook.includes('HistoryLayer_config_override'), 'override-функции KAG3');
  assert.ok(hook.includes('global.kag') && hook.includes('fore.messages'), 'правка уже созданных слоёв');
  assert.ok(hook.includes('var otScale = 1.3;'), 'масштаб 130% → 1.3');
  assert.ok(hook.includes('var otFaceName = "Unifont Smooth";'), 'face = семейство TTF');
  assert.ok(hook.includes('Font.addFont') && hook.includes('System.addFont'), 'попытки загрузки шрифта');
  assert.ok(fs.readFileSync(path.join(root, 'xAfterInit2.tjs'), 'utf8').includes('MessageLayer_config_override'), 'хук и в xAfterInit2');
  // повтор: ничего не пишется
  const res2 = fonts.installFontPack(exe, otDir, null, { fontScale: 130 });
  assert.ok(res2 && res2.copied === false && res2.hooks === 0, 'повтор krkr без записи');
  // writeKrkrHooks без cfg читает ot-tr/font.json и не сносит шрифтовый блок
  assert.deepStrictEqual(scn.writeKrkrHooks(root), [], 'шрифтовый блок сохранён');
  assert.ok(fs.readFileSync(path.join(root, 'AfterInit2.tjs'), 'utf8').includes('MessageLayer_config_override'));
  // чужой хук не трогаем
  const root2 = path.join(tmp, 'krkr-foreign');
  fs.mkdirSync(root2, { recursive: true });
  fs.writeFileSync(path.join(root2, 'data.xp3'), xp3write.buildXp3([{ name: 'a.png', data: Buffer.from('x') }]));
  const foreignExe = path.join(root2, 'g.exe'); fs.writeFileSync(foreignExe, 'exe');
  mk(path.join(root2, 'xAfterInit2.tjs'), '// MTool Open: translation priority hook\ntry { Storages.addAutoPath("mtool-tr/"); } catch (e) { }\n');
  fonts.installFontPack(foreignExe, otDir, 'krkr', { fontScale: 120 });
  assert.ok(fs.readFileSync(path.join(root2, 'xAfterInit2.tjs'), 'utf8').includes('mtool-tr/'), 'чужой хук цел');
  assert.ok(fs.readFileSync(path.join(root2, 'AfterInit2.tjs'), 'utf8').includes('var otScale = 1.2;'), 'наш хук создан');
}

// ============================================================
// 5. Wolf: Game.dat (buffer + loose + из .wolf-архива).
// ============================================================
function buildGameDat(fontsArr, verHead) {
  const enc = (verHead === 0x55) ? 'utf8' : 'latin1';
  const strs = ['Test Game', '0000-0000', 'KEY',
    fontsArr[0], fontsArr[1], fontsArr[2], fontsArr[3],
    '', '', '', '', '', ''];
  const parts = [];
  for (const s of strs) {
    const b = Buffer.from(s, enc);
    const rec = Buffer.alloc(4 + b.length + 1);
    rec.writeUInt32LE(b.length + 1, 0);
    b.copy(rec, 4);
    parts.push(rec);
  }
  const u8 = Buffer.alloc(35, 0);
  const head = Buffer.concat([
    Buffer.from('005700004f4c00464d', 'hex'), Buffer.from([verHead]),
    u32(u8.length), u8, u32(strs.length), ...parts
  ]);
  const tail = Buffer.alloc(40, 0x11); // u16_settings + randoms (заглушка)
  const total = head.length + 4 + tail.length;
  return Buffer.concat([head, u32(total - 1), tail]);
}
{
  const gd = buildGameDat(['MS Gothic', 'Arial Black', '', 'Sub3'], 0x55);
  assert.ok(wolf.wolfIsGameDat(gd));
  assert.deepStrictEqual(wolf.wolfGameDatFontNames(gd), ['MS Gothic', 'Arial Black', '', 'Sub3']);
  const r = wolf.wolfPatchGameDatFonts(gd, 'Unifont Smooth');
  assert.ok(r.changed === true);
  assert.deepStrictEqual(wolf.wolfGameDatFontNames(r.buf), ['Unifont Smooth', 'Unifont Smooth', 'Unifont Smooth', 'Unifont Smooth']);
  const gdOut = wolf.wolfParseGameDat(r.buf);
  assert.strictEqual(r.buf.readUInt32LE(gdOut.stringsEnd), r.buf.length - 1, 'filesize пересчитан');
  assert.strictEqual(wolf.wolfPatchGameDatFonts(r.buf, 'Unifont Smooth').changed, false, 'идемпотентно');
  // v2 (SHIFT-JIS заголовок) с ASCII-именем шрифта тоже патчится
  const gd2 = buildGameDat(['A', 'B', 'C', 'D'], 0x00);
  assert.ok(wolf.wolfPatchGameDatFonts(gd2, 'Unifont Smooth').changed, 'v2 Game.dat');

  // 5a) loose Game.dat
  const root = path.join(tmp, 'wolf-loose');
  mk(path.join(root, 'Data', 'BasicData', 'Game.dat'), gd);
  fs.writeFileSync(path.join(root, 'Game.exe'), 'exe');
  fs.writeFileSync(path.join(root, 'GuruguruSMF4.dll'), 'dll');
  assert.strictEqual(fonts.detectEngine(path.join(root, 'Game.exe')), 'wolf', 'детект wolf');
  const res = fonts.installFontPack(path.join(root, 'Game.exe'), otDir, null, { fontScale: 130 });
  assert.ok(res && res.engine === 'wolf' && res.changed === true, 'wolf font: ' + JSON.stringify(res));
  assert.ok(fs.existsSync(path.join(root, 'ot_cyrillic.ttf')), 'ttf рядом с Game.exe');
  assert.ok(fs.existsSync(path.join(root, 'Data', 'BasicData', 'Game.dat.otbak')), 'бэкап Game.dat');
  const patched = fs.readFileSync(path.join(root, 'Data', 'BasicData', 'Game.dat'));
  assert.deepStrictEqual(wolf.wolfGameDatFontNames(patched), ['Unifont Smooth', 'Unifont Smooth', 'Unifont Smooth', 'Unifont Smooth']);
  const res2 = fonts.installFontPack(path.join(root, 'Game.exe'), otDir, null, { fontScale: 130 });
  assert.ok(res2 && res2.skipped === true, 'повтор wolf пропущен');

  // 5b) Game.dat из DXArchive (Data/BasicData.wolf, VER6, raw-XOR)
  const MAX_U64 = BigInt('0xffffffffffffffff');
  function nameRec(upper, orig) {
    if (!upper && !orig) return Buffer.alloc(4);
    const len = Math.max(upper.length, orig.length);
    const packs = Math.ceil((len + 1) / 4);
    const up = Buffer.alloc(packs * 4); Buffer.from(upper, 'ascii').copy(up);
    const og = Buffer.alloc(packs * 4); Buffer.from(orig, 'ascii').copy(og);
    const rec = Buffer.alloc(4 + packs * 8);
    rec.writeUInt16LE(packs, 0);
    up.copy(rec, 4);
    og.copy(rec, 4 + packs * 4);
    return rec;
  }
  function dirRec(fileCount, fileHeadAddr) {
    const b = Buffer.alloc(32);
    b.writeBigUInt64LE(MAX_U64, 8);
    b.writeBigUInt64LE(BigInt(fileCount), 16);
    b.writeBigUInt64LE(BigInt(fileHeadAddr), 24);
    return b;
  }
  function buildWolf6(files, key) {
    const parts = [];
    let off = 0;
    const rootRec = nameRec('', '');
    parts.push(rootRec); off += rootRec.length;
    const nameAddrs = [];
    for (const f of files) {
      const rec = nameRec(f.name.toUpperCase(), f.name);
      nameAddrs.push(off);
      parts.push(rec); off += rec.length;
    }
    const fileTableRel = off;
    const rootMarker = Buffer.alloc(64);
    rootMarker.writeBigUInt64LE(BigInt(0x10), 8);
    rootMarker.writeBigUInt64LE(MAX_U64, 56);
    parts.push(rootMarker); off += 64;
    let dataOff = 0;
    for (let i = 0; i < files.length; i++) {
      const e = Buffer.alloc(64);
      e.writeBigUInt64LE(BigInt(nameAddrs[i]), 0);
      e.writeBigUInt64LE(BigInt(0), 8);
      e.writeBigUInt64LE(BigInt(dataOff), 40);
      e.writeBigUInt64LE(BigInt(files[i].data.length), 48);
      e.writeBigUInt64LE(MAX_U64, 56);
      parts.push(e); off += 64;
      dataOff += files[i].data.length;
    }
    const dirTableRel = off;
    parts.push(dirRec(files.length, 64));
    const idxPlain = Buffer.concat(parts);
    const dataStart = 48;
    const dataEnc = Buffer.concat(files.map((f) => wolf.xorWolf(f.data, key, f.data.length)));
    const fnTable = dataStart + dataEnc.length;
    const head = Buffer.alloc(48);
    head.writeUInt16LE(0x5844, 0);
    head.writeUInt16LE(6, 2);
    head.writeUInt32LE(idxPlain.length, 4);
    head.writeBigUInt64LE(BigInt(dataStart), 8);
    head.writeBigUInt64LE(BigInt(fnTable), 16);
    head.writeBigUInt64LE(BigInt(fileTableRel), 24);
    head.writeBigUInt64LE(BigInt(dirTableRel), 32);
    head.writeUInt32LE(932, 40);
    return Buffer.concat([wolf.xorWolf(head, key, 0), dataEnc, wolf.xorWolf(idxPlain, key, 0)]);
  }
  const rootA = path.join(tmp, 'wolf-archive');
  fs.mkdirSync(path.join(rootA, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(rootA, 'Game.exe'), 'exe');
  fs.writeFileSync(path.join(rootA, 'GuruguruSMF4.dll'), 'dll');
  const key = wolf.WOLF_KEYS.raw_v220;
  fs.writeFileSync(path.join(rootA, 'Data', 'BasicData.wolf'),
    buildWolf6([{ name: 'Game.dat', data: gd }], key));
  const resA = fonts.installFontPack(path.join(rootA, 'Game.exe'), otDir, null, { fontScale: 100 });
  assert.ok(resA && resA.engine === 'wolf' && resA.changed === true, 'wolf из архива: ' + JSON.stringify(resA));
  const looseA = path.join(rootA, 'Data', 'BasicData', 'Game.dat');
  assert.ok(fs.existsSync(looseA), 'loose Data/BasicData/Game.dat создан');
  assert.ok(fs.existsSync(path.join(rootA, 'Data', 'BasicData.wolf.otbak')), 'архив забэкаплен .otbak');
  const patchedA = fs.readFileSync(looseA);
  assert.deepStrictEqual(wolf.wolfGameDatFontNames(patchedA), ['Unifont Smooth', 'Unifont Smooth', 'Unifont Smooth', 'Unifont Smooth']);
}

// ============================================================
// 6. detectEngine не путает: UE/plain остаются null (UE-ветки шрифтов нет).
// ============================================================
{
  const root = path.join(tmp, 'plain-ue');
  fs.mkdirSync(root, { recursive: true });
  const exe = path.join(root, 'Game.exe');
  fs.writeFileSync(exe, 'exe');
  mk(path.join(root, 'Content', 'Paks', 'game-Windows.pak'), Buffer.from('not a real pak'));
  assert.strictEqual(fonts.detectEngine(exe), null, 'UE не детектится как шрифтовой движок');
}

console.log('font-engines: OK');
