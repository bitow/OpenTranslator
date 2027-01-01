'use strict';
// ============================================================
// 0.91 (B1-VX): совместимость классических RGSS-скриптов (Ruby 1.8)
// с Ruby 3.1 mkxp-z — server/rgssscripts.js.
//  A. Marshal 4.8 roundtrip (декодирование → кодирование байт-в-байт).
//  B. Грамматика Ruby 1.8: `Foo.new (a, b)`, `rand (x).floor`,
//     `def foo= (x)`, `set_sound_effect (*args)` внутри eval-строки,
//     `for name in self.class.constants`; строки/комментарии/regex не тронуты.
//  C. patchScriptsFile пишет копию, оригинал не изменяется, статистика верна.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const rg = require('../server/rgssscripts');

function mkScripts(scripts) {
  // scripts: [{id, name, code}]
  const root = { t: 'arr', a: scripts.map(s => ({
    t: 'arr', a: [
      { t: 'int', v: s.id },
      { t: 'str', b: Buffer.from(s.name, 'utf8') },
      { t: 'str', b: zlib.deflateSync(Buffer.from(s.code, 'utf8')) }
    ]
  })) };
  return rg.encodeMarshal(root);
}

// ---------- A. roundtrip ----------
{
  const buf = mkScripts([
    { id: 1, name: 'Modules', code: 'module Foo\nend\n' },
    { id: 2, name: 'Main', code: 'p 1\n' }
  ]);
  const dec = rg.decodeMarshal(buf);
  assert.strictEqual(dec.root.t, 'arr');
  assert.strictEqual(dec.root.a.length, 2);
  assert.ok(rg.encodeMarshal(dec.root).equals(buf), 'Marshal roundtrip байт-в-байт');
}

// ---------- B. грамматика ----------
{
  const cases = [
    ['Rect.new (0, 0, 0, 0)', 'Rect.new(0, 0, 0, 0)'],
    ['x = rand (2*@v).floor', 'x = rand(2*@v).floor'],
    ['def message_fontcolour= (val)', 'def message_fontcolour=(val)'],
    ['eval("def #{m}_se= (*args); @#{m}_se = set_sound_effect (*args); end")',
      'eval("def #{m}_se=(*args); @#{m}_se = set_sound_effect(*args); end")'],
    ['for name in self.class.constants', 'for name in constants'],
    ['if (x > 1)', 'if (x > 1)'],
    ['puts "foo (a, b)"', 'puts "foo (a, b)"'],
    ['# foo (a, b)', '# foo (a, b)'],
    ['x =~ /foo (a, b)/', 'x =~ /foo (a, b)/'],
    ['while (cond)', 'while (cond)']
  ];
  for (const [src, want] of cases) {
    const r = rg.fixLegacyRubyCalls(src);
    assert.strictEqual(r.src, want, 'правка: ' + src);
  }
  const no = rg.fixLegacyRubyCalls('puts "ok"\nif (x)\n  1\nend\n');
  assert.strictEqual(no.changed, 0, 'чистый код не меняется');
}

// ---------- C. patchScriptsFile ----------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot091-rgss-'));
  const src = path.join(tmp, 'Scripts.rvdata');
  const dst = path.join(tmp, 'Scripts.ot.rvdata');
  const buf = mkScripts([
    { id: 1, name: 'Ok', code: 'p 1\n' },
    { id: 2, name: 'Adv', code: 'r = Rect.new (1, 2, 3, 4)\nfor name in self.class.constants\n  p name\nend\n' }
  ]);
  fs.writeFileSync(src, buf);
  const st = rg.patchScriptsFile(src, dst, {});
  assert.strictEqual(st.scripts, 2);
  assert.strictEqual(st.patchedScripts, 1);
  assert.ok(st.replacements >= 2, 'две замены в Adv');
  assert.ok(fs.readFileSync(src).equals(buf), 'оригинал не тронут');
  const dec = rg.decodeMarshal(fs.readFileSync(dst));
  const names = dec.root.a.map(e => e.a[1].b.toString('utf8'));
  assert.deepStrictEqual(names, ['Ok', 'Adv'], 'имена/порядок сохранены');
  const code = zlib.inflateSync(dec.root.a[1].a[2].b).toString('utf8');
  assert.ok(code.includes('Rect.new(1, 2, 3, 4)'), 'вызов исправлен');
  assert.ok(code.includes('for name in constants'), 'constants исправлен');
  const okCode = zlib.inflateSync(dec.root.a[0].a[2].b).toString('utf8');
  assert.strictEqual(okCode, 'p 1\n', 'неизменённый скрипт сохранён');
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('rgss2-scripts-091.test.js: ok');
