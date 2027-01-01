'use strict';
// Регрессии: LLM-рассуждения, длинные строки Google, автоперевод, настройки.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engines = require('../server/engines');
const { AutoTranslate } = require('../server/autotr');
const { deepMerge, DEFAULTS } = require('../server/config');
const { RenpyVars } = require('../server/renpyvars');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async fn => { for (let i = 0; i < 500 && !fn(); i++) await sleep(10); assert(fn(), 'таймаут ожидания'); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot088-'));

(async () => {
  // <think> не попадает в перевод
  assert.strictEqual(engines.stripReasoning('<think>\nхм\n</think>\n\nПривет'), 'Привет');
  assert.strictEqual(engines.stripReasoning('рассуждаю...</think>Привет'), 'Привет');
  assert.strictEqual(engines.stripReasoning('<think>оборвано'), '');
  assert.strictEqual(engines.stripReasoning(' Обычный текст '), 'Обычный текст');
  assert.strictEqual(engines.stripReasoning('<think>a</think>Да<think>b</think>'), 'Да');
  assert.strictEqual(engines.stripReasoning('<thinking>a</thinking>Нет'), 'Нет');
  assert.strictEqual(engines.stripReasoning('Дум</thinking>Ответ'), 'Ответ');
  const llm = content => async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) });
  const cfg = { url: 'http://x/v1', model: 'm' };
  assert.strictEqual(await engines.chatCompletions([], cfg, { fetch: llm('<think>a</think>Да') }), 'Да');
  await assert.rejects(engines.chatCompletions([], cfg, { fetch: llm('<think>a') }), /пустой ответ/);

  // Пачки по длине URL; сверхдлинная строка — отдельно и без потерь
  const long = 'あ'.repeat(5000);
  const parts = engines.chunkForGoogle(['a', long, 'あ'.repeat(300), 'あ'.repeat(300), 'あ'.repeat(300)], 25);
  assert.deepStrictEqual(parts.flatMap(p => p.idx).sort(), [0, 1, 2, 3, 4]);
  assert(parts.some(p => p.solo && p.idx[0] === 1));
  assert(parts.filter(p => !p.solo).length >= 2);
  let seen = null;
  const g = async (url, init) => { seen = { url, init }; return { ok: true, json: async () => [[['ок']]] }; };
  await engines.translateGoogle(long, 'ja', 'ru', { fetch: g });
  assert.strictEqual(seen.init.method, 'POST');
  assert(seen.url.length < 300);
  assert.strictEqual(decodeURIComponent(seen.init.body.slice(2)), long);
  await engines.translateGoogle('hi', 'en', 'ru', { fetch: g });
  assert(!seen.init.method && seen.url.endsWith('&q=hi'));

  // Автоперевод: недоступный движок не перебирает все строки
  let calls = 0;
  const deps = {
    dir: path.join(dir, 'a'), engineOf: () => 'mv',
    extract: () => ({ engine: 'mv', strings: Array.from({ length: 500 }, (_, i) => 's' + i) }),
    translateForGame: async () => { calls++; await sleep(1); throw new Error('down'); }
  };
  const a = new AutoTranslate(deps);
  a.start('C:/g.exe');
  await until(() => !a.status('C:/g.exe').active);
  assert(calls < 40, 'вызовов: ' + calls);
  assert.strictEqual(a.status('C:/g.exe').note, 'движок перевода не отвечает');
  assert.strictEqual(a.status('C:/g.exe').completed, false);

  // Стоп и сразу старт — новая задача запускается и не затирается старой
  deps.translateForGame = async () => { await sleep(1); return { translated: 'x' }; };
  deps.dir = path.join(dir, 'b');
  const b = new AutoTranslate(deps);
  b.start('C:/g.exe');
  b.stop('C:/g.exe');
  assert.strictEqual(b.start('C:/g.exe').started, true);
  await until(() => !b.status('C:/g.exe').active);
  assert.strictEqual(b.status('C:/g.exe').completed, true);

  // Конфиг: ветку нельзя заменить на null/строку
  const merged = deepMerge(DEFAULTS, { engines: null, theme: 'x', uiZoom: 120 });
  assert.strictEqual(typeof merged.engines.google, 'object');
  assert.strictEqual(merged.theme.mode, 'dark');
  assert.strictEqual(merged.uiZoom, 120);

  // Ren'Py: путь с другим регистром/слэшами — та же игра
  const rv = new RenpyVars();
  rv.set('C:\\Games\\A.exe', 'gold', { value: 1 });
  assert.strictEqual(rv.takeCommands('c:/games/a.exe').length, 1);

  // Игру обновили: удаление не возвращает старый index.html
  const launch = require('../server/launch');
  const root = path.join(__dirname, '..');
  const game = path.join(dir, 'game');
  const put = (p, v) => { fs.mkdirSync(path.dirname(path.join(game, p)), { recursive: true }); fs.writeFileSync(path.join(game, p), v); };
  const read = p => fs.readFileSync(path.join(game, p), 'utf8');
  const page = v => '<body>\n<!-- ' + v + ' -->\n<script src="js/main.js"></script>\n</body>';
  put('Game.exe', 'MZ'); put('js/main.js', ''); put('js/rpg_objects.js', ''); put('index.html', page('v1'));
  const exe = path.join(game, 'Game.exe');
  launch.installMvHook(exe, root);
  put('index.html', page('v2'));               // обновление игры
  launch.uninstallTool(exe, root);
  assert(read('index.html').includes('v2'), 'после обновления вернулась старая версия');
  launch.installMvHook(exe, root);
  put('index.html', page('v3'));
  launch.installMvHook(exe, root);             // бэкап обновлён
  launch.uninstallTool(exe, root);
  assert.strictEqual(read('index.html'), page('v3'));

  // mkxp.json: обновление игры (в конфиге нет нашего хука) — старый .otbak не возвращаем
  {
    const g2 = path.join(dir, 'game2');
    const put2 = (p, v) => { fs.mkdirSync(path.dirname(path.join(g2, p)), { recursive: true }); fs.writeFileSync(path.join(g2, p), v); };
    put2('Game.exe', 'RGSS');
    put2('mkxp.json', JSON.stringify({ execName: 'new-game' }));
    put2('mkxp.json.otbak', JSON.stringify({ execName: 'old-backup' }));
    launch.uninstallTool(path.join(g2, 'Game.exe'), root);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(g2, 'mkxp.json'), 'utf8')).execName, 'new-game');
    assert.ok(!fs.existsSync(path.join(g2, 'mkxp.json.otbak')));
  }

  // Self switch: снимок → сравнение → восстановление
  const vm = require('vm');
  const hist = require('../server/cheathist');
  const mv = require('../server/cheatmv');
  const store = { '1,2,A': true };
  const $gameSelfSwitches = { _data: store, value: k => !!store[k.join(',')], setValue: (k, v) => { if (v) store[k.join(',')] = true; else delete store[k.join(',')]; } };
  const run = code => vm.runInNewContext('(function(){' + code + '})()', { $gameSelfSwitches, window: {} });
  const saved = hist.extractState(run(mv.snapshotCode()));
  assert.deepStrictEqual(saved.selfSwitches, { '1,2,A': 1 });
  store['1,2,B'] = true; delete store['1,2,A'];
  const now = hist.extractState(run(mv.snapshotCode()));
  assert.strictEqual(hist.stateDiff(saved, now).selfSwitches.length, 2);
  const step = hist.restorePlan(saved).find(p => p.act === 'selfswitch.restore');
  assert.strictEqual(run(mv.actCode(step.act, step.args)).ok, true);
  assert.deepStrictEqual(Object.keys(store), ['1,2,A']);
  // Старый снимок без поля self switch их не трогает
  const old = hist.extractState({ variables: { 1: 5 } });
  assert(!('selfSwitches' in old));
  assert(!hist.restorePlan(old).some(p => p.act === 'selfswitch.restore'));

  // Зашифрованная картинка MV в www/
  const asset = require('../server/gameinspector/asset');
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from('остаток файла')]);
  const enc = Buffer.concat([Buffer.from('5250474d560000000003010000000000', 'hex'), Buffer.alloc(16, 7), png.subarray(16)]);
  assert(asset.decrypt(enc).equals(png));
  assert.strictEqual(asset.decrypt(png), null);
  put('www/img/system/IconSet.rpgmvp', enc);
  const { createApp } = require('../server/index');
  const app = createApp({ configFile: path.join(dir, 'c.json'), libraryFile: path.join(dir, 'l.json'), trsDir: path.join(dir, 't'), cheatsDir: path.join(dir, 'ch'), mapperFile: path.join(dir, 'm.json') });
  app.library.add({ exe });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + app.server.address().port + '/api/inspector/asset?gameExe=' + encodeURIComponent(exe) + '&file=';
  const ok = await fetch(url + 'img/system/IconSet.png');
  assert.strictEqual(ok.status, 200);
  assert(Buffer.from(await ok.arrayBuffer()).equals(png));
  assert.strictEqual((await fetch(url + 'img/system/No.png')).status, 404);
  app.server.closeAllConnections(); app.server.close();

  // RGSS: profile — это описание
  const rgss = require('../server/cheatrgss');
  assert.strictEqual(rgss.actCode('actor.set', { id: 1, field: 'profile', v: 'x' }), rgss.actCode('actor.set', { id: 1, field: 'desc', v: 'x' }));

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('fixes-088: OK');
})().catch(e => { console.error(e); process.exit(1); });
