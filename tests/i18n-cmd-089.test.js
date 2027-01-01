'use strict';
// 0.89 QA-раунд 4: шаблонный перевод описаний команд (I18N.cmd), фактический
// порт моста для хуков, RTP для RGSS (VX Ace), фильтр служебных переменных Ren'Py.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const pub = path.join(root, 'public');
const i18nSrc = fs.readFileSync(path.join(pub, 'i18n.js'), 'utf8').replace(/\r\n/g, '\n');
const appjs = fs.readFileSync(path.join(pub, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
const insp = fs.readFileSync(path.join(pub, 'inspector.js'), 'utf8').replace(/\r\n/g, '\n');
const launchSrc = fs.readFileSync(path.join(root, 'server', 'launch.js'), 'utf8').replace(/\r\n/g, '\n');
const idxSrc = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8').replace(/\r\n/g, '\n');

const sb = { window: {}, document: { readyState: 'loading', addEventListener() {}, documentElement: {}, getElementById() { return null; } }, console };
vm.createContext(sb);
vm.runInContext(i18nSrc, sb);
const I = sb.window.I18N;
const CYR = /[А-Яа-яЁё]/;

// 1) I18N.cmd и таблица шаблонов
assert.strictEqual(typeof I.cmd, 'function', 'i18n: нет I18N.cmd');
{
  const m = /var CMD_TABLE = (\[.*?\]);\r?\n/.exec(i18nSrc);
  assert.ok(m, 'i18n: нет CMD_TABLE');
  const T = JSON.parse(m[1]);
  assert.ok(T.length >= 300, 'CMD_TABLE: строк ' + T.length + ' (ожидается >= 300)');
  for (const row of T) {
    assert.strictEqual(row.length, 5, 'CMD_TABLE: строка не из 5 языков: ' + row[0]);
    for (let i = 1; i < 5; i++) assert.ok(String(row[i]).length > 0, 'CMD_TABLE: пустой перевод: ' + row[0]);
  }
}

// 2) Переводы реальных описаний команд (как их отдаёт preview.decodeCommand)
const samples = [
  ['Вызвать общее событие #7', { en: 'Call common event #7', ja: 'コモンイベント #7 を呼ぶ', zh: '调用公共事件 #7', hi: 'सामान्य ईवेंट #7 कॉल करें' }],
  ['Текст: «Привет»', { en: 'Text: «Привет»' }],
  ['Переключатели #2–#5: ВКЛ', { en: 'Switches #2–#5: ON', ja: 'スイッチ #2–#5: ON' }],
  ['Переменные #1–#2: += переменная #5', { en: 'Variables #1–#2: += variable #5' }],
  ['Изменить HP: цель #1: + 10 (можно нокаут)', { en: 'Change HP: target #1: + 10 (allow knockout)' }],
  ['Изменить состояние: цель #2, состояние #4 (добавить)', { en: 'Change state: target #2, state #4 (add)' }],
  ['Если персонаж #1 имя = «Bob»', { en: 'If character #1 name = «Bob»' }],
  ['Если переключатель #3 ВКЛ', { en: 'If switch #3 is ON' }],
  ['Маршрут: шаг вниз', { en: 'Move route: step down' }],
  ['Показать картинку #3 «pic»', { en: 'Show picture #3 «pic»' }],
  ['Ввод числа → переменная #9, до 4 цифр', { en: 'Number input → variable #9, up to 4 digits' }],
  ['перем 61..61 оп0 = 2', { en: 'var 61..61 op0 = 2' }],
  ['Играть ME: «»', { en: 'Play ME: «»' }],
];
for (const [src, exp] of samples) {
  for (const l of ['en', 'ja', 'zh', 'hi']) {
    I.setLang(l);
    const out = I.cmd(src);
    const outside = out.replace(/«[^»]*»/g, '«»');
    assert.ok(!CYR.test(outside), 'I18N.cmd(' + l + ') оставил кириллицу: ' + JSON.stringify(src) + ' -> ' + JSON.stringify(out));
    if (exp[l]) assert.strictEqual(out, exp[l], 'I18N.cmd(' + l + '): ' + JSON.stringify(src));
  }
}
I.setLang('ru');
assert.strictEqual(I.cmd('Вызвать общее событие #7'), 'Вызвать общее событие #7', 'ru: cmd не меняет строку');

// 3) Связка с preview.decodeCommand (реальные коды)
{
  const preview = require('../server/gameinspector/preview.js');
  const cmds = [
    { code: 101, indent: 0, parameters: ['', 0, 0, 2, 'Hello'] },
    { code: 121, indent: 0, parameters: [1, 3, 0] },
    { code: 122, indent: 0, parameters: [1, 2, 0, 0, 5, 0] },
    { code: 117, indent: 0, parameters: [4] },
    { code: 111, indent: 0, parameters: [0, 2, 0] },
    { code: 201, indent: 0, parameters: [0, 3, 10, 20] },
    { code: 355, indent: 0, parameters: ['script code'] },
    { code: 0, indent: 0, parameters: [] },
  ];
  for (const l of ['en', 'ja', 'zh', 'hi']) {
    I.setLang(l);
    for (const c of cmds) {
      const d = preview.decodeCommand(c);
      const out = I.cmd(d.text).replace(/«[^»]*»/g, '«»');
      assert.ok(!CYR.test(out), 'decodeCommand ' + c.code + ' (' + l + '): ' + JSON.stringify(out));
    }
  }
  I.setLang('en');
  const d = preview.decodeCommand({ code: 121, indent: 0, parameters: [1, 3, 0] });
  assert.strictEqual(I.cmd(d.text), 'Switches #1–#3: ON');
}

// 4) Клиенты используют I18N.cmd
assert.ok(/function ccCmdTxt\(s\)/.test(appjs), 'app.js: нет ccCmdTxt');
assert.ok(/I18N\.cmd\(String\(s\)\)/.test(appjs), 'app.js: ccCmdTxt не зовёт I18N.cmd');
assert.ok(/ccCmdTxt\(desc\)/.test(appjs) && /esc\(line\)/.test(appjs), 'app.js: live-описание команды не переводится');
assert.ok(/const line = fullText !== null \? ccCmdTxt\(fullText\)/.test(appjs), 'app.js: статическое описание без дубля имени');
assert.ok(/I18N\.cmd\(raw\)/.test(insp), 'inspector.js: команды не переводятся через I18N.cmd');
assert.ok(/esc\(tr\(note\)\)/.test(insp), 'inspector.js: note превью без tr()');

// 5) Фактический порт моста для хуков (--port=N)
assert.ok(/let runtimeBridgePort = 0;/.test(launchSrc), 'launch.js: нет runtimeBridgePort');
assert.ok(/function setBridgePort\(p\)/.test(launchSrc), 'launch.js: нет setBridgePort');
assert.ok(/let port = runtimeBridgePort \|\| 37883;/.test(launchSrc), 'launch.js: hookRuntimeInfo не использует runtimeBridgePort');
assert.ok(/if \(!runtimeBridgePort\) port = Number\(cfg && cfg\.port\) \|\| 37883;/.test(launchSrc), 'launch.js: config.json только как фолбэк');
assert.ok(/launchLib\.setBridgePort\(port\)/.test(idxSrc), 'index.js: setBridgePort не вызывается при listen');
{
  const launch = require('../server/launch.js');
  assert.strictEqual(typeof launch.setBridgePort, 'function', 'launch: setBridgePort не экспортирован');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-hookcfg-'));
  launch.setBridgePort(54444);
  launch.writeHookConfig(tmp, root, 'C:/nonexistent/Game.exe');
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'ot_hook_config.json'), 'utf8'));
  assert.strictEqual(cfg.bridge, 'http://127.0.0.1:54444', 'writeHookConfig: bridge не равен фактическому порту');
  launch.setBridgePort(0);
  fs.rmSync(tmp, { recursive: true, force: true });
}

// 6) RTP для RGSS (VX Ace и др.): мобильные пути отбрасываются, существующие остаются
{
  const launch = require('../server/launch.js');
  assert.strictEqual(typeof launch.rgssRtpPaths, 'function', 'launch: rgssRtpPaths не экспортирован');
  const tmpRtp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-rtp-'));
  const paths = launch.rgssRtpPaths(3, { RTP: ['/storage/emulated/0/MTool/RTP/RGSS3/RPGVXAce', tmpRtp, 'Z:/no/such/rtp'] });
  assert.ok(paths.includes(tmpRtp.replace(/\\/g, '/').replace(/\/+$/, '')), 'rgssRtpPaths: валидный путь из конфига потерян');
  assert.ok(!paths.some(p => /storage/.test(p)), 'rgssRtpPaths: мобильный путь не отфильтрован');
  assert.ok(!paths.some(p => /no\/such\/rtp/.test(p)), 'rgssRtpPaths: несуществующий путь не отфильтрован');
  assert.ok(/cfgObj\.RTP = rgssRtpPaths\(rgssVer, origCfg\)/.test(launchSrc), 'launch.js: RTP не заполняется rgssRtpPaths');
  assert.ok(!/cfgObj\.RTP = \[\];/.test(launchSrc), 'launch.js: RTP всё ещё обнуляется');
  fs.rmSync(tmpRtp, { recursive: true, force: true });
}

// 7) Ren'Py: служебные переменные хука скрыты из снимка и защищены от правки
{
  const rv = require('../server/renpyvars.js');
  assert.ok(rv.INTERNAL_VARS instanceof Set, 'renpyvars: нет INTERNAL_VARS');
  assert.ok(rv.isInternalVar('OT_HOOK_TOKEN'), 'renpyvars: OT_HOOK_TOKEN не служебная');
  assert.ok(rv.isInternalVar('_ot_fs'), 'renpyvars: _ot_fs не служебная');
  assert.ok(!rv.isInternalVar('player_hp'), 'renpyvars: обычная переменная помечена служебной');
  const store = new rv.RenpyVars();
  const exe = 'C:/games/demo/Game.exe';
  store.snapshot(exe, { OT_HOOK_TOKEN: "'secret'", OT_BRIDGE: "'http://127.0.0.1:1'", _OT_CACHE_MAX: '5000', _ot_fs: '100', player_hp: '42', _act: "'x'" });
  const snap = store.snapshotFor(exe);
  assert.ok(!snap.vars.OT_HOOK_TOKEN && !snap.vars.OT_BRIDGE && !snap.vars._OT_CACHE_MAX && !snap.vars._ot_fs, 'renpyvars: служебные переменные попали в снимок');
  assert.strictEqual(snap.vars.player_hp, '42', 'renpyvars: обычная переменная потеряна');
  assert.ok(store.set(exe, 'OT_HOOK_TOKEN', { value: "'x'" }).ok === false, 'renpyvars: служебную переменную можно менять');
  assert.ok(store.set(exe, 'player_hp', { value: '43' }).ok === true, 'renpyvars: обычную переменную нельзя менять');
  assert.ok(store.get(exe, 'OT_BRIDGE').ok === false, 'renpyvars: служебную переменную можно читать');
}

console.log('i18n-cmd-089: ok');

// 8) EN-аудит карты: подсказка размера карты не содержит русских фрагментов.
assert.ok(/tr\('статически \(не текущая карта\)'\)/.test(appjs), 'app.js: подсказка карты без tr()');
assert.ok(/tr\('Кликните по событию на карте — увидите его действия\.'\)/.test(appjs), 'app.js: подсказка клика без tr()');
for (const k of ['проходимость из снимка', 'проходимость недоступна', 'клеток', 'статически (не текущая карта)']) {
  for (const l of ['en', 'ja', 'zh', 'hi']) {
    I.setLang(l);
    const t = I.t(k).replace(/«[^»]*»/g, '');
    assert.ok(!CYR.test(t), 'i18n ' + l + ': не переведено «' + k + '» -> ' + t);
  }
}
I.setLang('ru');
console.log('i18n-cmd-089: extra ok');
