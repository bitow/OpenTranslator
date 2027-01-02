'use strict';
// ============================================================
// Тесты 0.92: сбор текста всей игры (server/textharvest.js).
// Временные фикстуры: MV/MZ JSON, RGSS marshal, Ren'Py, NW, KrKr,
// Wolf, Godot, Unity best-effort, фильтр/режим/cap/дедуп, битые пути.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const th = require('../server/textharvest');
const rgssscripts = require('../server/rgssscripts');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-textharvest-'));

function writeFiles(dir, files) {
  for (const rel of Object.keys(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, files[rel]);
  }
  return dir;
}
function mk(name, files) { return writeFiles(path.join(tmp, name), files); }
function has(arr, s, what) {
  assert(arr.includes(s), (what || 'harvest') + ': строка не найдена: ' + JSON.stringify(s));
}
function hasNot(arr, s, what) {
  assert(!arr.includes(s), (what || 'harvest') + ': лишняя строка: ' + JSON.stringify(s));
}
function hasSub(arr, sub, what) {
  assert(arr.some(s => s.includes(sub)), (what || 'harvest') + ': нет подстроки: ' + JSON.stringify(sub));
}
function noDup(arr) {
  assert.strictEqual(new Set(arr).size, arr.length, 'дубликаты в strings');
}

function marshalStr(s) {
  const b = Buffer.from(s, 'utf8');
  let lenBuf;
  if (b.length === 0) lenBuf = Buffer.from([0]);
  else if (b.length <= 122) lenBuf = Buffer.from([b.length + 5]);
  else {
    const bytes = [];
    let x = b.length;
    while (x > 0) { bytes.push(x & 0xff); x = Math.floor(x / 256); }
    lenBuf = Buffer.from([bytes.length].concat(bytes));
  }
  return Buffer.concat([Buffer.from([0x22]), lenBuf, b]);
}
function marshalArray(strings) {
  return Buffer.concat([
    Buffer.from([4, 8, 0x5b, strings.length + 5]),
    ...strings.map(marshalStr)
  ]);
}
// Минимальный pck v2 (для проверки извлечения из .pck через ./godot).
function buildPckV2(items) {
  const crypto = require('crypto');
  const ALIGN = 16;
  const pad4 = (n) => (4 - (n % 4)) % 4;
  const padA = (n) => (ALIGN - (n % ALIGN)) % ALIGN;
  const dirLen = (list) => {
    let len = 4;
    for (const f of list) {
      const name = Buffer.from(f.path, 'utf8');
      len += 4 + name.length + pad4(name.length) + 8 + 8 + 16 + 4;
    }
    return len;
  };
  const headerLen = 96;
  let fileBase = headerLen + dirLen(items);
  fileBase += padA(fileBase);
  const head = Buffer.alloc(headerLen);
  head.write('GDPC', 0, 'ascii');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(4, 8); head.writeUInt32LE(3, 12); head.writeUInt32LE(0, 16);
  head.writeBigUInt64LE(BigInt(fileBase), 24);
  const dirParts = [Buffer.alloc(4)];
  dirParts[0].writeUInt32LE(items.length, 0);
  let off = 0;
  const offsets = [];
  for (const it of items) {
    const name = Buffer.from(it.path, 'utf8');
    const nm = Buffer.alloc(name.length + pad4(name.length));
    name.copy(nm);
    const rec = Buffer.alloc(4 + nm.length + 8 + 8 + 16 + 4);
    let q = 0;
    rec.writeUInt32LE(nm.length, q); q += 4;
    nm.copy(rec, q); q += nm.length;
    rec.writeBigUInt64LE(BigInt(off), q); q += 8;
    rec.writeBigUInt64LE(BigInt(it.data.length), q); q += 8;
    crypto.createHash('md5').update(it.data).digest().copy(rec, q); q += 16;
    rec.writeUInt32LE(0, q);
    dirParts.push(rec);
    offsets.push(off);
    off += it.data.length + padA(it.data.length);
  }
  const dir = Buffer.concat(dirParts);
  const body = Buffer.alloc(Math.max(0, fileBase - headerLen - dir.length) + Math.max(...items.map((it, i) => offsets[i] + it.data.length)));
  items.forEach((it, i) => { it.data.copy(body, (fileBase - headerLen - dir.length) + offsets[i]); });
  return Buffer.concat([head, dir, body]);
}

function wolfDatRecords(items) {
  const parts = [];
  for (const it of items) {
    const body = Buffer.isBuffer(it) ? it : Buffer.from(String(it), 'utf8');
    const len = body.length + 1;
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(len, 0);
    parts.push(hdr, body, Buffer.from([0]));
  }
  return Buffer.concat(parts);
}

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

function testFilterApi() {
  const good = ['Save', 'Load', 'Options', 'Skills', 'Status', 'New Game', 'Quest Log'];
  const bad = [
    'img/ui/button.png', 'https://example.com/a', 'player@example.com',
    'deadbeef', 'snake_case_name', 'camelCaseName', '<div>Hello</div>',
    'var x = 1;', 'function demo() {}', '#{value}', '${name}',
    'Уже переведено', '12345', '!!!', 'Key1', 'foo.bar', 'color: red;', 'A',
    'Tabbed\ttext', 'line\u0000break'
  ];
  const en = th.filterStrings(good.concat(bad), { mode: 'en', context: 'data' });
  for (const s of good) has(en, s, 'filterStrings/en');
  for (const s of bad) hasNot(en, s, 'filterStrings/en');

  const script = th.filterStrings(['save', 'Save', 'Open Quest'], { mode: 'en', context: 'script' });
  has(script, 'Save', 'filterStrings/script');
  has(script, 'Open Quest', 'filterStrings/script');
  hasNot(script, 'save', 'filterStrings/script');

  const cjk = th.filterStrings(['こんにちは', 'Hello world', 'セーブ'], { mode: 'cjk' });
  assert.deepStrictEqual(cjk, ['こんにちは', 'セーブ']);

  assert.deepStrictEqual(th.normalizeStrings([' A ', 'B', 'A', '  B  ', 'C', '']), ['A', 'B', 'C']);
  assert.deepStrictEqual(th.normalizeStrings(['b', 'a', 'b', 'c']), ['b', 'a', 'c']);
  assert.deepStrictEqual(th.normalizeStrings(['A', 'B', 'C'], { maxStrings: 2 }), ['A', 'B']);
}

function testMvJp() {
  const dir = mk('mvjp', {
    'Game.exe': 'MZ',
    'www/index.html': '<html><body></body></html>',
    'www/js/rpg_objects.js': '// rpg_objects marker',
    'www/js/main.js': 'var Scene_Title = function(){ this._label = "タイトル画面"; };',
    'www/data/System.json': JSON.stringify({
      gameTitle: '星のクエスト',
      currencyUnit: 'G',
      terms: {
        basic: ['レベル', 'HP', 'MP', '攻撃力', '防御力'],
        commands: ['アイテム', 'スキル', '装備', 'ステータス', '並び替え', 'セーブ', 'オプション', 'ゲーム終了'],
        params: ['最大HP', '最大MP', '攻撃力', '防御力'],
        messages: {
          alwaysDash: '常時ダッシュ',
          commandRemember: 'コマンド記憶',
          victory: '%1は戦いに勝利した！'
        }
      }
    }),
    'www/data/Actors.json': JSON.stringify([
      { id: 1, name: 'アレン', nickname: '勇者', profile: '王国の騎士', note: '初期装備の勇者' }
    ]),
    'www/data/Classes.json': JSON.stringify([{ id: 1, name: '戦士', note: '' }]),
    'www/data/Skills.json': JSON.stringify([
      { id: 1, name: '火の玉', description: '敵単体に炎のダメージを与える。' }
    ]),
    'www/data/Items.json': JSON.stringify([
      { id: 1, name: 'やくそう', description: 'HPを少し回復する。' }
    ]),
    'www/data/Weapons.json': JSON.stringify([{ id: 1, name: '銅の剣', description: '最初の剣' }]),
    'www/data/Armors.json': JSON.stringify([{ id: 1, name: '旅人の服', description: '動きやすい服' }]),
    'www/data/Enemies.json': JSON.stringify([{ id: 1, name: 'スライム', note: '弱い敵' }]),
    'www/data/States.json': JSON.stringify([{ id: 1, name: '毒状態', message: '%1は毒を受けた！' }]),
    'www/data/Troops.json': JSON.stringify([
      {
        id: 1, name: 'スライム×2',
        pages: [{
          list: [
            { code: 101, indent: 0, parameters: ['', 0, 0, 2, 'スライム'] },
            { code: 401, indent: 0, parameters: ['スライムが現れた！'] }
          ]
        }]
      }
    ]),
    'www/data/CommonEvents.json': JSON.stringify([
      {
        id: 1, name: 'クエスト受注',
        list: [
          { code: 101, indent: 0, parameters: ['', 0, 0, 2, '受付係'] },
          { code: 401, indent: 0, parameters: ['クエストを受注した！'] },
          { code: 102, indent: 0, parameters: [['受ける', 'やめる'], -1, -1, 2, 0] },
          { code: 402, indent: 0, parameters: ['受ける'] },
          { code: 108, indent: 0, parameters: ['コメントは収集しない'] },
          { code: 408, indent: 0, parameters: ['続きのコメントも収集しない'] },
          { code: 355, indent: 0, parameters: ['$game_variables[1] = 10'] },
          { code: 655, indent: 0, parameters: ['puts "スクリプトは収集しない"'] },
          { code: 356, indent: 0, parameters: ['PluginCmd arg'] }
        ]
      }
    ]),
    'www/data/MapInfos.json': JSON.stringify([{ id: 1, name: '王都' }, { id: 2, name: '森の道' }]),
    'www/data/Map001.json': JSON.stringify({
      displayName: '王都',
      note: 'マップメモ',
      data: [0, 0, 0],
      events: [
        null,
        {
          id: 1, name: 'クエスト掲示板', note: 'イベントメモ',
          pages: [{
            list: [
              { code: 101, indent: 0, parameters: ['', 0, 0, 2, '受付係'] },
              { code: 401, indent: 0, parameters: ['ようこそ、冒険者よ。'] },
              { code: 401, indent: 0, parameters: ['クエストログを確認しますか？'] },
              { code: 102, indent: 0, parameters: [['はい', 'いいえ'], -1, -1, 2, 0] },
              { code: 402, indent: 0, parameters: ['はい'] },
              { code: 405, indent: 0, parameters: ['スクロールする説明文です。'] },
              { code: 108, indent: 0, parameters: ['イベントコメントは出さない'] },
              { code: 408, indent: 0, parameters: ['コメント続きも出さない'] },
              { code: 355, indent: 0, parameters: ['$game_variables[1] = 10'] },
              { code: 356, indent: 0, parameters: ['ShowText plugin_arg'] }
            ]
          }]
        }
      ]
    }),
    'www/js/plugins.js': 'var $plugins = [{"name":"QuestLog","status":true,"description":"クエストログを表示するプラグイン","parameters":{"MenuLabel":"クエスト","HelpText":"進行状況を確認できます"}}];',
    'www/js/plugins/QuestLog.js': '/* クエスト管理コメント */\nvar QuestLog = (function(){ var label = "クエスト一覧"; function open(){ return "クエストを開く"; } })();'
  });

  const r = th.harvestText(path.join(dir, 'Game.exe'));
  assert.strictEqual(r.ok, true, r.error || 'harvest ok');
  assert.strictEqual(r.engine, 'mv');
  assert.strictEqual(r.stats.mode, 'cjk');
  noDup(r.strings);
  for (const s of r.strings) assert(CJK.test(s), 'в CJK-режиме не-CJK строка: ' + JSON.stringify(s));

  const expected = [
    '星のクエスト', 'レベル', 'アイテム', 'スキル', '装備', 'ステータス', '並び替え',
    'セーブ', 'オプション', 'ゲーム終了', '最大HP', '常時ダッシュ', '%1は戦いに勝利した！',
    'アレン', '勇者', '王国の騎士', '初期装備の勇者', '戦士', '火の玉',
    '敵単体に炎のダメージを与える。', 'やくそう', 'HPを少し回復する。',
    '銅の剣', '最初の剣', '旅人の服', '動きやすい服', 'スライム', '弱い敵',
    '毒状態', '%1は毒を受けた！', 'スライム×2', 'スライムが現れた！',
    'クエスト受注', 'クエストを受注した！', '受ける', 'やめる',
    '王都', '森の道', 'マップメモ', 'クエスト掲示板', 'イベントメモ',
    '受付係', 'ようこそ、冒険者よ。', 'クエストログを確認しますか？',
    'はい', 'いいえ', 'スクロールする説明文です。',
    'クエストログを表示するプラグイン', 'クエスト', '進行状況を確認できます',
    'クエスト一覧', 'クエストを開く', 'タイトル画面'
  ];
  for (const s of expected) has(r.strings, s, 'mvjp');

  // Комментарии/скрипты/плагин-команды/имена файлов не попадают.
  for (const s of r.strings) {
    assert(!s.includes('収集しない'), 'попал комментарий/скрипт: ' + s);
    assert(!s.includes('plugin_arg'), 'попала плагин-команда: ' + s);
    assert(!s.includes('出さない'), 'попал комментарий события: ' + s);
    assert(!s.includes('$game_variables'), 'попал скрипт события: ' + s);
  }
  assert(r.strings.filter(s => s === '王都').length === 1, 'дубликат не склеен');

  assert.strictEqual(r.stats.kept, r.strings.length);
  assert(r.stats.files >= 14, 'файлов просканировано: ' + r.stats.files);
  assert(r.stats.raw > r.strings.length, 'raw должен учитывать дубликаты/отфильтрованное');
  assert.strictEqual(r.stats.dropped, Math.max(0, r.stats.raw - r.stats.kept));
  assert(r.stats.byKind.database > 0, 'byKind.database');
  assert(r.stats.byKind.maps > 0, 'byKind.maps');
  assert(r.stats.byKind.plugins > 0, 'byKind.plugins');
  assert(r.stats.byKind.scripts > 0, 'byKind.scripts');
  assert(r.sources.includes('www/data/Map001.json'), 'sources Map001');
  assert(r.sources.includes('www/data/System.json'), 'sources System');
  assert(r.sources.includes('www/js/plugins/QuestLog.js'), 'sources plugin js');
  assert(r.sources.every(s => !path.isAbsolute(s) && s.indexOf('\\') < 0), 'sources относительные с /');
}

function testMvEn() {
  const dir = mk('mven', {
    'Game.exe': 'MZ',
    'www/index.html': '<html><body></body></html>',
    'www/js/rpg_objects.js': '// marker',
    'www/data/System.json': JSON.stringify({
      gameTitle: 'Star Quest',
      locale: 'en_US',
      url: 'https://example.com/game',
      path: 'img/pictures/bg.png',
      titleBgm: { name: 'Theme1', volume: 90 },
      terms: {
        commands: ['New Game', 'Save', 'Load', 'Options', 'Skills', 'Status', 'Quest Log'],
        basic: ['Level', 'HP', 'MP', 'Attack'],
        messages: { victory: 'The party wins the battle!' }
      },
      notForThisLocale: '売却'
    }),
    'www/data/Actors.json': JSON.stringify([
      { name: 'Allen', nickname: 'Hero', profile: 'A knight of the realm.' }
    ]),
    'www/data/Skills.json': JSON.stringify([
      { name: 'Fireball', description: 'Hurls a ball of fire at one enemy.' }
    ]),
    'www/data/Items.json': JSON.stringify([
      { name: 'Potion', description: 'Restores a little HP.' }
    ]),
    'www/data/Map001.json': JSON.stringify({
      displayName: 'Town Square',
      events: [
        {
          id: 1, name: 'Quest Board', note: 'Board note',
          pages: [{
            list: [
              { code: 101, indent: 0, parameters: ['', 0, 0, 2, 'Receptionist'] },
              { code: 401, indent: 0, parameters: ['Welcome, adventurer. Would you like to view the quest log?'] },
              { code: 102, indent: 0, parameters: [['Yes', 'No'], -1, -1, 2, 0] },
              { code: 402, indent: 0, parameters: ['Yes'] },
              { code: 108, indent: 0, parameters: ['English comment ignored'] }
            ]
          }]
        }
      ]
    }),
    'www/js/plugins.js': 'var $plugins = [{"name":"QuestLog","description":"Shows the quest log window","parameters":{"MenuLabel":"Quest Log","Help":"Open the quest log"}}];',
    'www/js/plugins/QuestLog.js': [
      '// "Comment Quest Log"',
      'var QuestLog = function() {',
      '  var title = "Open Quest Log";',
      '  var img = "img/quests/board.png";',
      '  var code = "function test() {}";',
      '  var empty = "<div class=\\"x\\">Hello</div>";',
      '};'
    ].join('\n')
  });

  const r = th.harvestText(path.join(dir, 'Game.exe'));
  assert.strictEqual(r.ok, true, r.error || 'harvest ok');
  assert.strictEqual(r.engine, 'mv');
  assert.strictEqual(r.stats.mode, 'en');
  noDup(r.strings);

  for (const s of [
    'New Game', 'Save', 'Load', 'Options', 'Skills', 'Status', 'Quest Log',
    'Level', 'Attack', 'Star Quest', 'The party wins the battle!',
    'Allen', 'Hero', 'A knight of the realm.', 'Fireball',
    'Hurls a ball of fire at one enemy.', 'Potion', 'Restores a little HP.',
    'Town Square', 'Quest Board', 'Board note', 'Receptionist',
    'Welcome, adventurer. Would you like to view the quest log?',
    'Yes', 'No', 'Shows the quest log window', 'Open the quest log',
    'Open Quest Log'
  ]) has(r.strings, s, 'mven');

  for (const bad of [
    'Theme1', 'en_US', 'img/pictures/bg.png', 'https://example.com/game',
    '<div class="x">Hello</div>', 'function test() {}', 'img/quests/board.png',
    'Comment Quest Log', 'English comment ignored', '売却'
  ]) hasNot(r.strings, bad, 'mven');

  assert.strictEqual(r.stats.byKind.database > 0, true);
  assert.strictEqual(r.stats.byKind.maps > 0, true);
  assert.strictEqual(r.stats.byKind.plugins > 0, true);
  assert.strictEqual(r.stats.kept, r.strings.length);
}

function testMz() {
  const dir = mk('mzen', {
    'Game.exe': 'exe',
    'index.html': '<html><body></body></html>',
    'js/rmmz_core.js': '// core marker',
    'js/rmmz_objects.js': '// objects marker',
    'js/plugins.js': 'var $plugins = [{"name":"MzThing","description":"MZプラグイン説明"}];',
    'js/plugins/MzThing.js': 'var x = "プラグイン画面";',
    'data/System.json': JSON.stringify({
      gameTitle: '魔導クエスト',
      terms: { commands: ['アイテム', 'スキル', 'セーブ', 'ロード', 'ステータス'] }
    }),
    'data/Items.json': JSON.stringify([{ name: 'マジックポーション' }]),
    'data/Map001.json': JSON.stringify({
      events: [{
        id: 1, name: '案内人',
        pages: [{ list: [{ code: 401, indent: 0, parameters: ['MZのマップイベントです。'] }] }]
      }]
    })
  });
  const r = th.harvestText(dir);
  assert.strictEqual(r.ok, true, r.error || 'mz ok');
  assert.strictEqual(r.engine, 'mz');
  assert.strictEqual(r.stats.mode, 'cjk');
  for (const s of ['魔導クエスト', 'アイテム', 'セーブ', 'マジックポーション', 'MZのマップイベントです。', 'MZプラグイン説明', 'プラグイン画面']) {
    has(r.strings, s, 'mzen');
  }
  assert(r.stats.byKind.database > 0 && r.stats.byKind.maps > 0 && r.stats.byKind.plugins > 0);
  assert(r.sources.includes('data/System.json'), 'MZ data root');
  assert(r.sources.includes('data/Map001.json'), 'MZ map root');
}

function testRgss() {
  const jp = mk('rgssjp', {
    'Game.exe': 'exe',
    'Data/Actors.rvdata': rgssscripts.encodeMarshal({
      t: 'arr',
      a: ['アレン', '戦士', '炎の剣', 'やくそう', 'スライム', '毒状態'].map(s => ({ t: 'str', b: Buffer.from(s, 'utf8') }))
    }),
    'Data/Map001.rvdata2': Buffer.concat([
      Buffer.from([4, 8, 0x5b, 0x09, 0x00, 0x01, 0x04, 0x08, 0x6f, 0x3a, 0x0a, 0x49, 0x22]),
      marshalStr('クエスト掲示板'),
      marshalStr('ようこそ、冒険者よ。'),
      marshalStr('選択肢その一')
    ]),
    'Data/System.rvdata2': marshalArray(['ニューゲーム', 'セーブ', 'ロード', 'オプション', 'スキル', 'ステータス']),
    'Data/Scripts.rvdata': rgssscripts.encodeMarshal({
      t: 'arr',
      a: [{
        t: 'arr',
        a: [
          { t: 'int', v: 1 },
          { t: 'str', b: Buffer.from('UI', 'utf8') },
          { t: 'str', b: zlib.deflateSync(Buffer.from('module UI\n  LABEL = "クエストログ"\nend\n', 'utf8')) }
        ]
      }]
    }),
    'Data/Broken.rvdata': Buffer.from([0x22, 0x05, 0xff, 0x00, 0x22, 0x7f, 0x01])
  });

  const r = th.harvestText(jp, { engine: 'rgss' });
  assert.strictEqual(r.ok, true, r.error || 'rgss jp ok');
  assert.strictEqual(r.engine, 'rgss');
  assert.strictEqual(r.stats.mode, 'cjk');
  noDup(r.strings);
  for (const s of [
    'アレン', '戦士', '炎の剣', 'やくそう', 'スライム', '毒状態',
    'クエスト掲示板', 'ようこそ、冒険者よ。', '選択肢その一',
    'ニューゲーム', 'セーブ', 'ロード', 'オプション', 'スキル', 'ステータス',
    'クエストログ'
  ]) has(r.strings, s, 'rgssjp');
  for (const s of r.strings) assert(CJK.test(s), 'rgss CJK-режим: ' + JSON.stringify(s));
  assert(r.stats.byKind.database > 0 && r.stats.byKind.maps > 0 && r.stats.byKind.scripts > 0);
  assert(r.sources.includes('Data/Actors.rvdata'));
  assert(r.sources.includes('Data/Map001.rvdata2'));

  const en = mk('rgssen', {
    'Data/Items.rvdata2': marshalArray([
      'Potion', 'New Game', 'Save', 'Load', 'Options', 'Skills', 'Status', 'Quest Log'
    ])
  });
  const e = th.harvestTextForEngine('rgss', en);
  assert.strictEqual(e.ok, true, e.error || 'rgss en ok');
  assert.strictEqual(e.stats.mode, 'en');
  for (const s of ['Potion', 'New Game', 'Save', 'Load', 'Options', 'Skills', 'Status', 'Quest Log']) {
    has(e.strings, s, 'rgssen');
  }
  assert.strictEqual(e.stats.byKind.database, e.strings.length);
}

function testRenpy() {
  const dir = mk('renpyen', {
    'game/script.rpy': [
      '# Comment with "Ignored Comment"',
      'define e = Character("Eileen")',
      '',
      'label start:',
      '    e "Welcome to the adventure!"',
      '    "A quiet morning in the village."',
      '    menu:',
      '        "New Game":',
      '            e "Starting a new game."',
      '        "Load":',
      '            e "Loading a save."',
      '        "Options":',
      '            e "Opening options."',
      '        "Quests":',
      '            e "Opening the quest log."',
      '        "Skills":',
      '            e "Opening skills."',
      '        "Status":',
      '            e "Showing status."',
      '    return',
      '',
      'screen main_menu():',
      '    tag menu',
      '    label _("Save")',
      '    textbutton _("New Game") action Start()',
      '    textbutton _("Load") action ShowMenu("load")',
      '    textbutton _("Options") action ShowMenu("preferences")',
      '    textbutton _("Quests") action ShowMenu("quests")',
      '    textbutton _("Skills") action ShowMenu("skills")',
      '    textbutton _("Status") action ShowMenu("status")',
      '    text _("Quest Log")',
      '    $ persistent_path = "images/bg.png"'
    ].join('\n'),
    'game/options.rpy': [
      'define config.name = _("Moonlit Quest")',
      'define gui.save_button_text = _("Save")',
      'define gui.load_button_text = _("Load")',
      'define gui.options_button_text = _("Options")'
    ].join('\n'),
    'game/strings.rpy': [
      'strings:',
      '    old "Continue"',
      '    new "Resume Journey"',
      '    old "Quit"',
      '    new "Exit to Desktop"'
    ].join('\n'),
    'game/sub/extra.rpy': [
      'screen quest_log():',
      '    text _("Quest Log")',
      '    textbutton "Track Quest" action Return()'
    ].join('\n')
  });

  const r = th.harvestTextForEngine('renpy', dir);
  assert.strictEqual(r.ok, true, r.error || 'renpy ok');
  assert.strictEqual(r.engine, 'renpy');
  assert.strictEqual(r.stats.mode, 'en');
  noDup(r.strings);
  for (const s of [
    'New Game', 'Save', 'Load', 'Options', 'Quests', 'Skills', 'Status',
    'Quest Log', 'Welcome to the adventure!', 'A quiet morning in the village.',
    'Starting a new game.', 'Loading a save.', 'Opening options.',
    'Opening the quest log.', 'Opening skills.', 'Showing status.',
    'Moonlit Quest', 'Continue', 'Resume Journey', 'Quit', 'Exit to Desktop',
    'Track Quest'
  ]) has(r.strings, s, 'renpyen');
  hasNot(r.strings, 'Ignored Comment', 'renpyen');
  hasNot(r.strings, 'images/bg.png', 'renpyen');
  assert(r.stats.byKind.rpy > 0, 'byKind.rpy');
  assert(r.sources.includes('game/script.rpy'));
  assert(r.sources.includes('game/options.rpy'));
  assert(r.sources.includes('game/sub/extra.rpy'));
}

function testNw() {
  const dir = mk('nwdemo', {
    'index.html': [
      '<!DOCTYPE html>',
      '<html><head><title>Moonlit Tavern</title>',
      '<style>.btn { color: red; content: "CSS ignored"; }</style></head>',
      '<body>',
      '<!-- "Ignored Comment" -->',
      '<h1>Welcome to the Tavern</h1>',
      '<button id="new" placeholder="Start Journey" aria-label="New Game">New Game</button>',
      '<input type="button" value="Load Game">',
      '<a title="Open Options">Options</a>',
      '<script>var ignored = "Script Inline Ignored";</script>',
      '</body></html>'
    ].join('\n'),
    'js/app.js': [
      '/* UI strings */',
      'const labels = { newGame: "New Game", load: "Load Game", options: "Options", questLog: "Quest Log", status: "Status", skills: "Skills" };',
      'const img = "img/ui/button.png";',
      'const code = function demo() { return "var x = 1;"; };'
    ].join('\n'),
    'lang/en.json': JSON.stringify({
      menu: {
        new: 'New Game', save: 'Save', load: 'Load', options: 'Options',
        skills: 'Skills', status: 'Status', quit: 'Quit'
      },
      title: 'Moonlit Tavern'
    }),
    'package.json': JSON.stringify({ name: 'demo', main: 'index.html' })
  });

  const r = th.harvestTextForEngine('nw', dir);
  assert.strictEqual(r.ok, true, r.error || 'nw ok');
  assert.strictEqual(r.engine, 'nw');
  assert.strictEqual(r.stats.mode, 'en');
  noDup(r.strings);
  for (const s of [
    'Moonlit Tavern', 'Welcome to the Tavern', 'New Game', 'Start Journey',
    'Load Game', 'Open Options', 'Options', 'Save', 'Quit', 'Quest Log',
    'Skills', 'Status'
  ]) has(r.strings, s, 'nwdemo');
  for (const bad of ['CSS ignored', 'Ignored Comment', 'Script Inline Ignored', 'img/ui/button.png', 'var x = 1;']) {
    hasNot(r.strings, bad, 'nwdemo');
  }
  assert(r.stats.byKind.html > 0 && r.stats.byKind.js > 0 && r.stats.byKind.data > 0);
  assert(r.sources.includes('index.html'));
  assert(r.sources.includes('js/app.js'));
  assert(r.sources.includes('lang/en.json'));
}

function testKrkr() {
  const dir = mk('krkrdemo', {
    'scenario/start.ks': [
      '; comment with "無視コメント"',
      '*start',
      '@bg storage="bg/town.png"',
      '@chara_new name="アリス" storage="alice.png"',
      '@chara_ptext name="アリス"',
      '@select',
      '選択肢その一, *choice1',
      '選択肢その二, *choice2',
      '[message]',
      'こんにちは、冒険者さん。',
      '[l][r]ようこそ酒場へ。[p]',
      '[link to="*quest"]クエストを見る[/link]'
    ].join('\n'),
    'scenario/extra.ks': Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('おまけの台詞です。\n', 'utf16le')
    ]),
    'data/localization.csv': 'keys,ja\nquest_title,クエスト一覧\nsave_label,セーブ\n',
    'system/ui.tjs': 'var menu = "設定画面";',
    'data/loc.txt': 'save_label=セーブ画面\nload_label=ロード画面\n'
  });

  const r = th.harvestTextForEngine('krkr', dir);
  assert.strictEqual(r.ok, true, r.error || 'krkr ok');
  assert.strictEqual(r.engine, 'krkr');
  assert.strictEqual(r.stats.mode, 'cjk');
  noDup(r.strings);
  for (const s of [
    'アリス', '選択肢その一', '選択肢その二', 'こんにちは、冒険者さん。',
    'ようこそ酒場へ。', 'クエストを見る', 'おまけの台詞です。',
    'クエスト一覧', 'セーブ', '設定画面', 'セーブ画面', 'ロード画面'
  ]) has(r.strings, s, 'krkrdemo');
  for (const bad of ['無視コメント', 'bg/town.png', 'alice.png', '*choice1', '[message]']) {
    hasNot(r.strings, bad, 'krkrdemo');
  }
  for (const s of r.strings) assert(CJK.test(s), 'krkr CJK-режим: ' + JSON.stringify(s));
  assert(r.stats.byKind.ks > 0 && r.stats.byKind.data > 0 && r.stats.byKind.scripts > 0);
  assert(r.sources.includes('scenario/start.ks'));
  assert(r.sources.includes('data/localization.csv'));
}

function testWolf() {
  const sjis = {
    'テスト': [0x83, 0x65, 0x83, 0x58, 0x83, 0x67],
    'セーブ': [0x83, 0x5a, 0x81, 0x5b, 0x83, 0x76],
    'ロード': [0x83, 0x8d, 0x81, 0x5b, 0x83, 0x68],
    'オプション': [0x83, 0x49, 0x83, 0x76, 0x83, 0x56, 0x83, 0x87, 0x83, 0x93],
    'スキル': [0x83, 0x58, 0x83, 0x4c, 0x83, 0x8b],
    'ステータス': [0x83, 0x58, 0x83, 0x65, 0x81, 0x5b, 0x83, 0x5e, 0x83, 0x58]
  };
  const dir = mk('wolfdemo', {
    'Game.exe': 'exe',
    'Data/Scenario.dat': wolfDatRecords([
      'ニューゲーム', 'セーブ', 'ロード', 'オプション', 'スキル', 'ステータス', 'クエストログ'
    ]),
    'Data/System.dat': wolfDatRecords(Object.keys(sjis).map(k => Buffer.from(sjis[k]))),
    'Data/Broken.dat': Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 250, 251, 252, 253, 254, 255])
  });

  const r = th.harvestTextForEngine('wolf', dir);
  assert.strictEqual(r.ok, true, r.error || 'wolf ok');
  assert.strictEqual(r.engine, 'wolf');
  assert.strictEqual(r.stats.mode, 'cjk');
  noDup(r.strings);
  for (const s of [
    'ニューゲーム', 'セーブ', 'ロード', 'オプション', 'スキル', 'ステータス', 'クエストログ',
    'テスト'
  ]) has(r.strings, s, 'wolfdemo');
  for (const s of r.strings) assert(CJK.test(s), 'wolf CJK-режим: ' + JSON.stringify(s));
  assert(r.stats.byKind.data > 0);
  assert(r.sources.includes('Data/Scenario.dat'));
  assert(r.sources.includes('Data/System.dat'));
}

function testGodot() {
  const dir = mk('godotdemo', {
    'locale/translations.csv': [
      'keys,en',
      'GREETING,Hello traveler',
      'SAVE,Save',
      'LOAD,Load',
      'OPTIONS,Options',
      'QUEST_LOG,Quest Log'
    ].join('\n'),
    'ui/main.tscn': [
      '[gd_scene format=3]',
      '[node name="Title" type="Label"]',
      'text = "Moonlit Quest"',
      '[node name="Play" type="Button"]',
      'text = "New Game"',
      'tooltip_text = "Start a new adventure"'
    ].join('\n'),
    'data/strings.json': JSON.stringify({
      title: 'Moonlit Quest',
      menu: { skills: 'Skills', status: 'Status' }
    }),
    'broken.pck': Buffer.from('not a pck file at all'),
    'game.pck': buildPckV2([{
      path: 'scenes/main.tscn',
      data: Buffer.from('[gd_scene format=3]\n[node name="X" type="Label"]\ntext = "Pck Quest"\n', 'utf8')
    }])
  });
  const r = th.harvestTextForEngine('godot', dir);
  assert.strictEqual(r.ok, true, r.error || 'godot ok');
  assert.strictEqual(r.engine, 'godot');
  assert.strictEqual(r.stats.mode, 'en');
  for (const s of [
    'Hello traveler', 'Save', 'Load', 'Options', 'Quest Log',
    'Moonlit Quest', 'New Game', 'Start a new adventure', 'Skills', 'Status',
    'Pck Quest'
  ]) has(r.strings, s, 'godotdemo');
  for (const bad of ['GREETING', 'QUEST_LOG', 'keys']) hasNot(r.strings, bad, 'godotdemo');
  assert(r.stats.byKind.data > 0);
  assert(r.sources.includes('locale/translations.csv'));
  assert(r.sources.includes('ui/main.tscn'));
  assert(r.sources.includes('game.pck'), 'pck-источник');
}

function testUnityBestEffort() {
  const dir = mk('unitydemo', {
    'Game.exe': 'exe',
    'Game_Data/StreamingAssets/localization.json': JSON.stringify({
      greeting: 'Welcome to the castle',
      save: 'Save',
      path: 'assets/ui/logo.png'
    }),
    'Game_Data/Resources/strings.csv': 'keys,en\nTITLE,Kingdom of Light\n',
    'Data/strings.xml': '<resources><string name="start">Begin Journey</string><key>ignored_key</key></resources>'
  });
  const r = th.harvestTextForEngine('unity_mono', dir);
  assert.strictEqual(r.ok, true, r.error || 'unity ok');
  assert.strictEqual(r.engine, 'unity_mono');
  assert.strictEqual(r.stats.mode, 'en');
  for (const s of ['Welcome to the castle', 'Save', 'Kingdom of Light', 'Begin Journey']) {
    has(r.strings, s, 'unitydemo');
  }
  for (const bad of ['TITLE', 'ignored_key', 'assets/ui/logo.png']) hasNot(r.strings, bad, 'unitydemo');
  assert(r.stats.byKind.data > 0);
  assert(r.sources.includes('Game_Data/StreamingAssets/localization.json'));
}

function testCapDedupMaxLen() {
  const dir = mk('capdemo', {
    'www/index.html': '<html></html>',
    'www/js/rpg_objects.js': '// marker',
    'www/data/System.json': JSON.stringify({
      terms: {
        commands: [
          'New Game', 'Save', 'Load', 'Options', 'Skills', 'Status', 'Quest Log',
          'This is a very long line that should be excluded by maxLen limit', 'Save'
        ]
      }
    })
  });
  const all = th.harvestTextForEngine('mv', dir, { maxLen: 40 });
  assert.strictEqual(all.ok, true, all.error || 'cap all ok');
  assert.strictEqual(all.stats.mode, 'en');
  noDup(all.strings);
  has(all.strings, 'Options', 'capdemo');
  has(all.strings, 'Quest Log', 'capdemo');
  hasNot(all.strings, 'This is a very long line that should be excluded by maxLen limit', 'capdemo');
  assert.strictEqual(all.strings.filter(s => s === 'Save').length, 1, 'дедупликация Save');
  assert(all.stats.raw > all.stats.kept, 'raw > kept из-за дубля/длинной строки');

  const capped = th.harvestTextForEngine('mv', dir, { maxStrings: 3 });
  assert.strictEqual(capped.ok, true, capped.error || 'cap 3 ok');
  assert.strictEqual(capped.strings.length, 3, 'cap maxStrings=3');
  assert.deepStrictEqual(capped.strings, ['New Game', 'Save', 'Load']);
  assert.strictEqual(capped.stats.kept, 3);
  assert.strictEqual(Object.values(capped.stats.byKind).reduce((a, b) => a + b, 0), 3);

  const clamped = th.harvestTextForEngine('mv', dir, { maxStrings: 999999 });
  assert.strictEqual(clamped.ok, true, clamped.error || 'clamp ok');
  assert(clamped.strings.length >= 7, 'clamp не ломает сбор');
}

function testModeThreshold() {
  const d4 = mk('mode4', {
    'data/System.json': JSON.stringify({ terms: { commands: ['一つ目', '二つ目', '三つ目', '四つ目', 'Save', 'Load'] } })
  });
  const r4 = th.harvestTextForEngine('mv', d4);
  assert.strictEqual(r4.ok, true, r4.error || 'mode4 ok');
  assert.strictEqual(r4.stats.mode, 'en', '4 CJK -> EN-режим');
  has(r4.strings, 'Save', 'mode4');
  has(r4.strings, 'Load', 'mode4');
  hasNot(r4.strings, '一つ目', 'mode4');

  const d5 = mk('mode5', {
    'data/System.json': JSON.stringify({ terms: { commands: ['一つ目', '二つ目', '三つ目', '四つ目', '五つ目', 'Save'] } })
  });
  const r5 = th.harvestTextForEngine('mv', d5);
  assert.strictEqual(r5.ok, true, r5.error || 'mode5 ok');
  assert.strictEqual(r5.stats.mode, 'cjk', '5 CJK -> CJK-режим');
  has(r5.strings, '五つ目', 'mode5');
  hasNot(r5.strings, 'Save', 'mode5');
}

function testMissingAndBroken() {
  let threw = false;
  let r;
  try {
    r = th.harvestText(path.join(tmp, 'no-such-dir', 'Game.exe'));
  } catch (e) { threw = true; }
  assert.strictEqual(threw, false, 'harvestText не должен бросать на отсутствующем пути');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(typeof r.error, 'string');
  assert(Array.isArray(r.strings) && r.strings.length === 0);
  assert.strictEqual(r.stats.kept, 0);

  threw = false;
  try { r = th.harvestText(null); } catch (e) { threw = true; }
  assert.strictEqual(threw, false);
  assert.strictEqual(r.ok, false);

  threw = false;
  try { r = th.harvestTextForEngine('mv', path.join(tmp, 'missing-game-dir')); } catch (e) { threw = true; }
  assert.strictEqual(threw, false);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(typeof r.error, 'string');

  threw = false;
  try { r = th.harvestTextForEngine('mv', undefined); } catch (e) { threw = true; }
  assert.strictEqual(threw, false);
  assert.strictEqual(r.ok, false);

  // Битый JSON не валит сбор остальных файлов.
  const dir = mk('brokenmv', {
    'www/index.html': '<html></html>',
    'www/js/rpg_objects.js': '// marker',
    'www/data/System.json': JSON.stringify({
      terms: { commands: ['セーブ', 'ロード', 'スキル', 'ステータス', 'オプション'] }
    }),
    'www/data/Bad.json': '{ this is not json'
  });
  const br = th.harvestTextForEngine('mv', dir);
  assert.strictEqual(br.ok, true, br.error || 'broken json не должен валить сбор');
  assert.strictEqual(br.engine, 'mv');
  assert.strictEqual(br.stats.mode, 'cjk');
  for (const s of ['セーブ', 'ロード', 'スキル', 'ステータス', 'オプション']) has(br.strings, s, 'brokenmv');
  assert(br.stats.files >= 2);
}

try {
  testFilterApi();
  testMvJp();
  testMvEn();
  testMz();
  testRgss();
  testRenpy();
  testNw();
  testKrkr();
  testWolf();
  testGodot();
  testUnityBestEffort();
  testCapDedupMaxLen();
  testModeThreshold();
  testMissingAndBroken();
  console.log('textharvest-092: ok');
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* занято — не критично */ }
}
