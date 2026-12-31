'use strict';
// KAG3 .ks: диалоговые строки переводятся, метки/комменты/теги целы, бэкап есть.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const scn = require('../server/scn');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-ks-'));
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
const f = path.join(tmp, 'data', 'test.ks');
const src = [
  '*start',
  '# комментарий',
  '[message]',
  'こんにちは、世界！',
  '[r]важный текст[/r] и ещё',
  '@jump',
  '; ещё комментарий',
  '',
  '   '
].join('\n');
fs.writeFileSync(f, src, 'utf8');

const tr = async (t) => (t.includes('こんにちは') ? t.replace('こんにちは、世界！', 'Привет, мир!') : t);

(async () => {
  const rd16 = (p) => fs.readFileSync(p).toString('utf16le').replace(/^\uFEFF/, '');
  const r = await scn.translateKsFile(f, tr);
  assert.strictEqual(r.changed, 1, 'переведена одна строка');
  const out = rd16(f);
  assert.ok(out.includes('Привет, мир!'), 'перевод на месте');
  assert.ok(out.includes('[r]важный текст[/r] и ещё'), 'инлайн-теги не тронуты');
  assert.ok(out.includes('*start') && out.includes('# комментарий') && out.includes('[message]') && out.includes('@jump'), 'служебные строки целы');
  assert.ok(fs.existsSync(f + '.otbak'), 'бэкап создан');
  assert.strictEqual(fs.readFileSync(f + '.otbak', 'utf8'), src, 'бэкап = оригинал');

  // повторный вызов: уже переведённая строка не меняется ещё раз
  const r2 = await scn.translateKsFile(f, tr);
  assert.strictEqual(r2.changed, 0, 'идемпотентность');

  // findKsFiles находит .ks рекурсивно
  const sub = path.join(tmp, 'data', 'scenario');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'a.ks'), '*start\nтекст\n', 'utf8');
  fs.writeFileSync(path.join(sub, 'skip.txt'), 'x', 'utf8');
  const found = scn.findKsFiles(path.join(tmp, 'data'), 10);
  assert.strictEqual(found.length, 2, 'найдены оба .ks');

  // UTF-16LE с BOM: читаем, переводим, пишем обратно в utf16le с BOM
  const u16 = path.join(sub, 'u16.ks');
  fs.writeFileSync(u16, Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from('*start\r\nこんにちは、世界！\r\n', 'utf16le')
  ]));
  const ru = await scn.translateKsFile(u16, tr);
  assert.strictEqual(ru.changed, 1, 'utf16 .ks переведён');
  const back = fs.readFileSync(u16);
  assert.strictEqual(back[0], 0xff); assert.strictEqual(back[1], 0xfe);
  assert.ok(back.toString('utf16le').includes('Привет, мир!'), 'utf16le с BOM сохранён');
  assert.ok(fs.readFileSync(u16 + '.otbak').toString('utf16le').includes('こんにちは'), 'бэкап = оригинал');

  // TJS-код не переводится
  const code = path.join(sub, 'code.ks');
  fs.writeFileSync(code, '*start\r\ntf.opt.verDat[0].ver = 0;\r\n' + 'こんにちは、世界！\r\n', 'utf8');
  const rc = await scn.translateKsFile(code, tr);
  const cout = rd16(code);
  assert.ok(cout.includes('tf.opt.verDat[0].ver = 0;'), 'строка кода не тронута');
  assert.ok(cout.includes('Привет, мир!'), 'диалог переведён');

  // Кириллица (уже переведённый фанпак) не отправляется переводчику
  const ruLine = path.join(sub, 'ru.ks');
  fs.writeFileSync(ruLine, '*start\r\nЧто вы знаете о гоблинах?\r\nこんにちは、世界！\r\n', 'utf8');
  const rr2 = await scn.translateKsFile(ruLine, tr);
  assert.strictEqual(rr2.changed, 1, 'переведена только JA-строка');
  const rout = rd16(ruLine);
  assert.ok(rout.includes('Что вы знаете о гоблинах?'), 'RU-строка цела');
  assert.ok(rout.includes('Привет, мир!'), 'JA-строка переведена');

  console.log('scn.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });