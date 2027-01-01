'use strict';
// Тесты читов: CheatStore, каталог пресетов, API-роуты
// /api/cheats/* через createApp, и статическая проверка интеграции хуков
// (MV/Ren'Py/RGSS читают OT_CHEAT_FILE и исполняют команды).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server/index');
const cheatsLib = require('../server/cheats');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-cheats-'));

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = require('http').request({
      host: '127.0.0.1', port, path: p, method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => {
        try { resolve({ code: res.statusCode, json: JSON.parse(acc) }); }
        catch (e) { resolve({ code: res.statusCode, text: acc }); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  cheatsDir: path.join(tmp, 'cheats'),
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
});

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // 1. Каталог пресетов: структура + покрытие движков.
    assert.ok(Array.isArray(cheatsLib.PRESETS) && cheatsLib.PRESETS.length >= 6, 'пресеты не пусты');
    const engines = new Set();
    for (const p of cheatsLib.PRESETS) {
      assert.ok(p.id && p.name && Array.isArray(p.commands) && p.commands.length, 'структура пресета: ' + p.id);
      engines.add(p.engine);
    }
    for (const e of ['mv', 'renpy', 'rgss']) assert.ok(engines.has(e), 'движок пресетов: ' + e);
    assert.ok(cheatsLib.findPreset('mv-var1'), 'findPreset(mv-var1)');
    assert.strictEqual(cheatsLib.findPreset('нет-такого'), null);

    // 2. CheatStore: put/get/clear + ключ по sha1(exe) (как у trs-кэша).
    const store = new cheatsLib.CheatStore(path.join(tmp, 'cheats2'));
    const exe = 'C:\\Games\\Game.EXE';
    store.put(exe, { preset: 'mv-var1', engine: 'mv', commands: ['$gameVariables.setValue(1, 999999)'], t: 1 });
    const doc = store.get(exe);
    assert.ok(doc && doc.commands[0].includes('setValue(1, 999999)'), 'get после put');
    // Ключ не зависит от регистра/слэшей — тот же файл, что и у trs-кэша.
    assert.strictEqual(cheatsLib.keyFor('c:/games/game.exe'), cheatsLib.keyFor(exe));
    assert.ok(fs.existsSync(store.fileFor(exe)), 'файл на диске');
    assert.ok(store.clear(exe), 'clear=true');
    assert.strictEqual(store.get(exe), null, 'get после clear');
    assert.strictEqual(store.clear(exe), false, 'повторный clear=false');
    assert.strictEqual(store.get('C:\\Нет\\Game.exe'), null, 'чужой exe — null');

    // 3. API: presets + apply + clear через HTTP.
    const pr = await req(port, 'GET', '/api/cheats/presets');
    assert.strictEqual(pr.code, 200);
    assert.ok(Array.isArray(pr.json.presets) && pr.json.presets.length >= 6);

    const applied = await req(port, 'POST', '/api/cheats/apply', { confirm: true,  gameExe: 'C:\\g\\Game.exe', preset: 'mv-var1' });
    assert.strictEqual(applied.code, 200);
    assert.strictEqual(applied.json.ok, true);
    assert.ok(applied.json.commands.length >= 1, 'apply вернул команды');
    // Файл реально записан в cheatsDir (тот же ключ, что у trs-кэша).
    const cheatFile = path.join(tmp, 'cheats', cheatsLib.keyFor('C:\\g\\Game.exe') + '.json');
    assert.ok(fs.existsSync(cheatFile), 'чит-файл записан');
    const written = JSON.parse(fs.readFileSync(cheatFile, 'utf8'));
    assert.strictEqual(written.preset, 'mv-var1');
    assert.ok(written.commands[0].includes('setValue'), 'команды в файле');

    // apply своим списком команд (без пресета).
    const applied2 = await req(port, 'POST', '/api/cheats/apply', { confirm: true,  gameExe: 'C:\\g\\Game.exe', commands: ['$gameParty.gainGold(1)'] });
    assert.strictEqual(applied2.json.ok, true);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(cheatFile, 'utf8')).commands, ['$gameParty.gainGold(1)']);

    // Ошибки: нет exe / нет preset и commands.
    assert.strictEqual((await req(port, 'POST', '/api/cheats/apply', { confirm: true,  preset: 'mv-var1' })).code, 400);
    assert.strictEqual((await req(port, 'POST', '/api/cheats/apply', { confirm: true,  gameExe: 'C:\\g\\Game.exe' })).code, 400);
    assert.strictEqual((await req(port, 'POST', '/api/cheats/apply', { confirm: true,  gameExe: 'C:\\g\\Game.exe', preset: 'нет' })).code, 400);

    // clear удаляет файл; active показывает состояние.
    const active1 = await req(port, 'GET', '/api/cheats/active?gameExe=' + encodeURIComponent('C:\\g\\Game.exe'));
    assert.ok(active1.json.active && active1.json.active.commands, 'active до clear');
    const cleared = await req(port, 'POST', '/api/cheats/clear', { confirm: true,  gameExe: 'C:\\g\\Game.exe' });
    assert.strictEqual(cleared.json.cleared, true);
    assert.ok(!fs.existsSync(cheatFile), 'файл удалён');
    const active2 = await req(port, 'GET', '/api/cheats/active?gameExe=' + encodeURIComponent('C:\\g\\Game.exe'));
    assert.strictEqual(active2.json.active, null, 'active после clear');

    // 4. Интеграция хуков (статика): все три движка читают OT_CHEAT_FILE
    //    и исполняют команды; сервер ставит env при запуске.
    const mvHook = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'mv', 'ot_hook.js'), 'utf8');
    assert.ok(mvHook.includes('OT_CHEAT_FILE'), 'MV-хук читает OT_CHEAT_FILE');
    assert.ok(/\(0,\s*eval\)\(/.test(mvHook), 'MV-хук исполняет команды через eval');
    assert.ok(mvHook.includes('$gameVariables'), 'MV-хук знает про $gameVariables');
    const renpyHook = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'renpy', 'ot_hook.rpy'), 'utf8');
    assert.ok(renpyHook.includes('OT_CHEAT_FILE'), "Ren'Py-хук читает OT_CHEAT_FILE");
    assert.ok(/exec\(cmd/.test(renpyHook), "Ren'Py-хук исполняет команды через exec");
    assert.ok(renpyHook.includes('renpy.store'), "Ren'Py-хук исполняет в контексте store");
    // Py2.7-совместимость: старые сборки Ren'Py (эта игра — libpython2.7)
    // не имеют open(encoding=) и urllib.request — хук обязан использовать
    // io.open и фолбэк на urllib2, иначе читы «молча» не применяются.
    assert.ok(!/[^_.]\bopen\([^)]*encoding\s*=/.test(renpyHook), "хук: нет Py3-only open(encoding=)");
    assert.ok(renpyHook.includes('io.open'), 'хук: io.open (Py2.7)');
    assert.ok(renpyHook.includes('from urllib2 import'), 'хук: фолбэк urllib2 (Py2.7)');
    assert.ok(!/with urlopen\(/.test(renpyHook), 'хук: без with urlopen (Py2.7: нет __exit__)');
    assert.ok(/_t\.daemon = True/.test(renpyHook), 'хук: daemon свойством (Py<3.10 без kwarg)');
    const rgssHook = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'rgss', 'ot_hook.rb'), 'utf8');
    assert.ok(rgssHook.includes('OT_CHEAT_FILE'), 'RGSS-хук читает OT_CHEAT_FILE');
    assert.ok(/eval\(cmd\)/.test(rgssHook), 'RGSS-хук исполняет команды через eval');
    const idx = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');
    assert.ok(idx.includes('OT_CHEAT_FILE'), 'сервер ставит OT_CHEAT_FILE при запуске');
    // Хуки копируются в игру при запуске (installMvHook/Renpy/Rgss) — файл
    // хука в репозитории и есть тот код, что поедет в игру.

    // 5. Функциональный прогон MV-хука в vm-песочнице: фейковый window с
    //    $gameVariables + фейковый require(fs/process) + записанный callback
    //    интервала — хук должен прочитать чит-файл из env-пути, исполнить
    //    команды, а на перепроверке (тот же интервал) — не дублировать
    //    применение, но перечитать изменившийся файл и новый
    //    $gameVariables (новая игра/загрузка сейва).
    {
      const vm = require('vm');
      const cheatFile = path.join(tmp, 'mv-cheat.json');
      fs.writeFileSync(cheatFile, JSON.stringify({
        preset: 'mv-var1', engine: 'mv',
        commands: ['$gameVariables.setValue(1, 999999)'], t: 1
      }));
      const executed = [];
      const logs = [];
      const intervals = [];
      const sandbox = {
        // window === глобальный объект песочницы: $gameVariables — «игровая»
        // глобальная переменная, как в rpg_managers.js.
        $gameVariables: { setValue: (id, v) => executed.push([id, v]) },
        location: { href: 'file:///game/www/index.html', search: '', pathname: '/www/index.html' },
        navigator: {},
        history: { replaceState: () => {} },
        document: { title: 'Тест' },
        fetch: () => {},
        XMLHttpRequest: function () { this.open = () => {}; this.setRequestHeader = () => {}; this.send = () => { throw new Error('нет сети'); }; },
        setInterval: (fn) => { intervals.push(fn); return intervals.length; },
        clearInterval: () => {},
        console: { log: () => {} },
        require: (name) => {
          if (name === 'process') return { env: { OT_CHEAT_FILE: cheatFile, OT_GAME_EXE: 'C:\\g\\Game.exe', OT_NODE_EXE: process.execPath } };
          if (name === 'fs') return { readFileSync: (p) => fs.readFileSync(String(p), 'utf8'), appendFileSync: (p, s) => logs.push(String(s)) };
          if (name === 'child_process') return { execFileSync: () => '' };
          return require(name);
        }
      };
      sandbox.window = sandbox;
      vm.createContext(sandbox);
      vm.runInContext(mvHook, sandbox, { filename: 'ot_hook.js' });
      // Boot: хук применил чит сразу (файл уже лежал на диске).
      assert.deepStrictEqual(executed, [[1, 999999]], 'boot: команда чита исполнена');
      assert.ok(logs.some(l => l.includes('cheat: watching')), 'boot-лог: хук следит за файлом');
      assert.ok(logs.some(l => l.includes('cheat: applied 1/1')), 'boot-лог: команда применена');
      const tick = intervals.find(fn => fn && fn.name === 'cheatTick');
      assert.ok(typeof tick === 'function', 'interval cheatTick записан');
      // Перепроверка при том же файле — без дублей.
      executed.length = 0;
      tick();
      assert.deepStrictEqual(executed, [], 'тот же файл — повторного применения нет');
      // Файл изменился — перечитал и применил новые команды.
      fs.writeFileSync(cheatFile, JSON.stringify({
        preset: 'mv-var1', engine: 'mv',
        commands: ['$gameVariables.setValue(2, 42)'], t: 2
      }));
      tick();
      assert.deepStrictEqual(executed, [[2, 42]], 'изменившийся файл — команды обновлены');
      // Новый инстанс $gameVariables (новая игра/сейв) — перечитал и
      // применил заново, даже если файл не менялся.
      const executed2 = [];
      sandbox.$gameVariables = { setValue: (id, v) => executed2.push([id, v]) };
      tick();
      assert.deepStrictEqual(executed2, [[2, 42]], 'новый $gameVariables — чит применён заново');
    }

    console.log('cheats.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});