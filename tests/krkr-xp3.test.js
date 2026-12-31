'use strict';
// Krkr/KAG3: .ks из ЛЮБОГО xp3-архива игры (data.xp3 / scenario.xp3 / patch.xp3 /
// …) — сбор, дедуп (patch перекрывает), перевод в loose ot-tr/<тот же путь>,
// хуки addAutoPath("ot-tr/"). Плюс ленивое чтение openXp3(path).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const scn = require('../server/scn');
const { openXp3, openXp3Dir } = require('../server/xp3');
const { buildXp3 } = require('../server/xp3write');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-krkr-xp3-'));
const mk = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };

// --- 1. Синтетическая игра: .ks НЕ в data.xp3, а в scenario.xp3 + patch.xp3 ---
const g1 = path.join(tmp, 'split-game');
fs.mkdirSync(g1, { recursive: true });
fs.writeFileSync(path.join(g1, 'data.xp3'), buildXp3([
  { name: 'bg/room.png', data: Buffer.from('PNGDATA') }
]));
fs.writeFileSync(path.join(g1, 'scenario.xp3'), buildXp3([
  { name: '00_00.ks', data: Buffer.from('*start\nこんにちは、世界！\n', 'utf8') },
  { name: '00_01.ks', data: Buffer.from('*start\nおはようございます\n', 'utf8') }
]));
fs.writeFileSync(path.join(g1, 'patch.xp3'), buildXp3([
  // патч перекрывает 00_00.ks — берём его версию
  { name: '00_00.ks', data: Buffer.from('*start\nこんばんは、世界！\n', 'utf8') }
]));

const lists = scn.collectXp3Ks(g1, 10);
assert.strictEqual(lists.length, 2, 'два уникальных .ks (дедуп по имени)');
const byName = {}; for (const k of lists) byName[k.name] = k;
assert.strictEqual(byName['00_00.ks'].file, 'patch.xp3', 'патч перекрывает scenario.xp3');
assert.strictEqual(byName['00_01.ks'].file, 'scenario.xp3');
scn.closeXp3Arcs(lists);
assert.strictEqual(scn.collectXp3Ks(g1, 1).length, 1, 'limit работает');

// --- 2. Ленивое чтение openXp3(путь) == чтение из буфера ---
const bufRead = openXp3(fs.readFileSync(path.join(g1, 'scenario.xp3')));
const lazyRead = openXp3(path.join(g1, 'scenario.xp3'));
assert.deepStrictEqual(lazyRead.names(), bufRead.names());
assert.ok(lazyRead.read('00_00.ks').equals(bufRead.read('00_00.ks')), 'lazy read == buffer read');
lazyRead.close();
const dirs = openXp3Dir(g1);
assert.deepStrictEqual(dirs.map(d => d.file), ['data.xp3', 'scenario.xp3', 'patch.xp3'], 'порядок: data → прочие → patch');
for (const d of dirs) d.arc.close();

// --- 3. translateKrkrGame: перевод из xp3 → ot-tr/<тот же путь> + хуки ---
const tr = async (t) => t.replace('こんにちは、世界！', 'Привет, мир!')
  .replace('こんばんは、世界！', 'Добрый вечер, мир!')
  .replace('おはようございます', 'Доброе утро');

(async () => {
  const res = await scn.translateKrkrGame(g1, tr, { limit: 5 });
  assert.strictEqual(res.via, 'xp3', 'архивный путь');
  assert.strictEqual(res.scanned, 2);
  assert.strictEqual(res.changed, 2, 'оба .ks переведены');
  // путь в ot-tr — как в архиве (корень), а не ot-tr/scenario/
  const out0 = path.join(g1, 'ot-tr', '00_00.ks');
  const out1 = path.join(g1, 'ot-tr', '00_01.ks');
  assert.ok(fs.existsSync(out0), 'ot-tr/00_00.ks создан');
  assert.ok(fs.existsSync(out1), 'ot-tr/00_01.ks создан');
  const t0 = scn.decodeKs(fs.readFileSync(out0)).text;
  assert.ok(t0.includes('Добрый вечер, мир!'), 'взят перевод версии из patch.xp3: ' + JSON.stringify(t0));
  assert.ok(scn.decodeKs(fs.readFileSync(out1)).text.includes('Доброе утро'));
  // хуки addAutoPath с хвостовым '/' (иначе KAG3 бросает и ot-tr не монтируется)
  const hook = fs.readFileSync(path.join(g1, 'AfterInit2.tjs'), 'utf8');
  assert.ok(hook.includes('addAutoPath("ot-tr/")'), 'хук с хвостовым слэшем: ' + hook);
  assert.ok(fs.existsSync(path.join(g1, 'xAfterInit2.tjs')) && fs.existsSync(path.join(g1, 'xAfterInit.tjs')));
  // повторный прогон идемпотентен по файлам, но не падает
  const res2 = await scn.translateKrkrGame(g1, tr, { limit: 5 });
  assert.strictEqual(res2.via, 'xp3');

  // --- 4. Регресс: раскладка scenario/*.ks в data.xp3 → ot-tr/scenario/*.ks ---
  const g2 = path.join(tmp, 'data-xp3-game');
  fs.mkdirSync(g2, { recursive: true });
  fs.writeFileSync(path.join(g2, 'data.xp3'), buildXp3([
    { name: 'scenario/a.ks', data: Buffer.from('*start\nこんにちは、世界！\n', 'utf8') }
  ]));
  const r2 = await scn.translateKrkrGame(g2, tr, { limit: 5 });
  assert.strictEqual(r2.via, 'xp3');
  assert.ok(fs.existsSync(path.join(g2, 'ot-tr', 'scenario', 'a.ks')), 'вложенный путь сохранён: ot-tr/scenario/a.ks');

  // --- 5. krkrLoosePath: '..' не выводит за ot-tr/ ---
  const p = scn.krkrLoosePath(g2, '../../evil.ks');
  assert.ok(path.resolve(p).startsWith(path.resolve(g2, 'ot-tr') + path.sep), 'traversal отрезан: ' + p);
  assert.strictEqual(scn.krkrLoosePath(g2, 'res://scenario/b.ks'), path.join(g2, 'ot-tr', 'scenario', 'b.ks'));

  // --- 6. writeKrkrHooks: наш старый хук без '/' чинится, чужой (MTool) не трогается ---
  const g3 = path.join(tmp, 'hook-repair');
  mk(path.join(g3, 'AfterInit2.tjs'), '// OpenTranslator: приоритет перевода (loose ot-tr/ выше архивов)\ntry { Storages.addAutoPath("ot-tr"); } catch (e) { }\n');
  mk(path.join(g3, 'xAfterInit2.tjs'), '// MTool Open: translation priority hook\ntry { Storages.addAutoPath("mtool-tr/"); } catch (e) { }\n');
  scn.writeKrkrHooks(g3);
  assert.ok(fs.readFileSync(path.join(g3, 'AfterInit2.tjs'), 'utf8').includes('addAutoPath("ot-tr/")'), 'старый наш хук починен');
  assert.ok(fs.readFileSync(path.join(g3, 'xAfterInit2.tjs'), 'utf8').includes('mtool-tr/'), 'чужой хук не тронут');
  assert.ok(fs.existsSync(path.join(g3, 'xAfterInit.tjs')), 'недостающий init-вход создан');
  // идемпотентность: второй вызов ничего не переписывает
  assert.deepStrictEqual(scn.writeKrkrHooks(g3), [], 'повторный вызов ничего не пишет');

  console.log('krkr-xp3.test.js: ok');
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
