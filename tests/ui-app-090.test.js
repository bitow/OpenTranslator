'use strict';
// ============================================================
// 0.90 — UI-фиксы public/app.js (F-01..F-18) + i18n-ключи приложения.
// Статические проверки + vm-прогон чистых helper'ов (ccSnapStable,
// ccVarTypeName, ccPageSlice). Без зависимостей.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8').replace(/\r\n/g, '\n');
const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8').replace(/\r\n/g, '\n');

// ---------- helper: вырезать функцию по имени (баланс скобок) ----------
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'app.js: нет функции ' + name);
  const open = src.indexOf('{', start);
  let depth = 0, quote = null, esc = false, line = false, block = false;
  for (let j = open; j < src.length; j++) {
    const c = src[j], n = src[j + 1];
    if (line) { if (c === '\n') line = false; continue; }
    if (block) { if (c === '*' && n === '/') { block = false; j++; } continue; }
    if (quote) {
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && n === '/') { line = true; j++; continue; }
    if (c === '/' && n === '*') { block = true; j++; continue; }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, j + 1); }
  }
  throw new Error('не найден конец функции ' + name);
}
function loadFn(name, ctx) {
  const code = '(' + extractFn(app, name) + ')';
  return vm.runInNewContext(code, Object.assign({}, ctx || {}));
}

// ---------- F-01: стабильная часть снимка ----------
{
  const stable = loadFn('ccSnapStable');
  const base = {
    engine: 'mv', gold: 10, playtime: 100, mapId: 1, mapName: 'Map',
    player: { x: 3, y: 4 }, variables: [{ id: 1, name: 'v', v: 5 }],
    switches: [], items: [], speed: { mult: 1 }
  };
  const sameVolatile = JSON.parse(JSON.stringify(base));
  sameVolatile.playtime = 101; sameVolatile.player = { x: 9, y: 9 };
  assert.strictEqual(stable(base), stable(sameVolatile), 'F-01: playtime/player.x/y не входят в стабильную часть');
  const changedVar = JSON.parse(JSON.stringify(base));
  changedVar.variables[0].v = 6;
  assert.notStrictEqual(stable(base), stable(changedVar), 'F-01: изменение переменной меняет стабильный ключ');
  assert.ok(stable(base).indexOf('playtime') < 0, 'F-01: playtime исключён');
  assert.ok(/function ccSyncVolatile\s*\(/.test(app), 'F-01: точечное обновление volatile-полей');
  assert.ok(/ccSyncVolatile\(snap\)/.test(app), 'F-01: ccApplySnapshot зовёт ccSyncVolatile');
  assert.ok(/if \(stable === S\.snapStr\)/.test(app), 'F-01: сравнение по стабильной части');
  assert.ok(/if \(S\.inputAt && Date\.now\(\) - S\.inputAt < 600\) return false;/.test(app), 'F-01: пауза рендера при вводе');
  assert.ok(/let listScroll = null;/.test(app) && /list1\.scrollTop = listScroll/.test(app), 'F-01: сохранение scrollTop .cc-list');
  assert.ok(/id="ccPlaytime"/.test(app), 'F-01: id для точечного playtime');
}

// ---------- F-03: поиск на карте ----------
{
  assert.ok(/const view = ccMapViewCur\(\);\s*\n\s*const arr = view \? \(view\.events \|\| \[\]\) : \[\];/.test(app),
    'F-03: ccRefreshList(map) берёт события выбранной карты');
  const mapBranch = app.slice(app.indexOf("} else if (tab === 'map')"), app.indexOf("} else if (tab === 'loc')"));
  const mapCode = mapBranch.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.ok(mapCode.indexOf('mapEvents') < 0, 'F-03: поиск карты не использует S.snap.mapEvents');
}

// ---------- F-04: JSON-типы переменных ----------
{
  const typeName = loadFn('ccVarTypeName');
  assert.strictEqual(typeName({ v: 'abc' }), 'str');
  assert.strictEqual(typeName({ v: null }), 'empty');
  assert.strictEqual(typeName({ v: undefined }), 'empty');
  assert.strictEqual(typeName({ v: 5 }), 'num');
  assert.strictEqual(typeName({ v: true }), 'bool');
  assert.strictEqual(typeName({ v: false }), 'bool');
  assert.strictEqual(typeName({ v: { a: 1 } }), 'json');
  assert.strictEqual(typeName({ v: [1, 2] }), 'json');
  assert.ok(/if \(t === 'json'\) return vt === 'json' \|\| vt === 'bool';/.test(app), 'F-04: фильтр «Объекты/JSON»');
  assert.ok(/<option value="json"/.test(app) && /tr\('Объекты\/JSON'\)/.test(app), 'F-04: опция фильтра json');
  assert.ok(/data-json="1"/.test(app), 'F-04: JSON-предпросмотр переменной');
  assert.ok(/data-bool="1"/.test(app), 'F-04: select true/false для bool');
  assert.ok(/if \(inp && inp\.dataset\.json === '1'\)/.test(app), 'F-04: Set для объекта открывает JSON-редактор');
  assert.ok(/if \(vt === 'json' \|\| vt === 'bool'\) \{ ccMsg\(tr\('Это не число — откройте JSON-редактор в инспекторе\.'\)/.test(app),
    'F-04: ±1 не затирает объект числом');
  assert.ok(/const steps = isNumLike \?/.test(app), 'F-04: ±1 только для чисел/пустых');
  assert.ok(/if \(vt === 'str' \|\| vt === 'json' \|\| vt === 'bool'\) \{ skipped\+\+; continue; \}/.test(app),
    'F-04: пакетный gain пропускает объекты');
  assert.ok(/cc-var-json/.test(css), 'F-04: стиль JSON-предпросмотра');
}

// ---------- F-02: пагинация ----------
{
  const slice = loadFn('ccPageSlice', { CC_MAX_ROWS: 300 });
  const arr = Array.from({ length: 1000 }, (_, i) => i);
  assert.strictEqual(slice(arr, 300).length, 300, 'F-02: базовый срез 300');
  assert.strictEqual(slice(arr, 600).length, 600, 'F-02: лимит поднимается «Показать ещё»');
  assert.strictEqual(slice(arr, 0).length, 300, 'F-02: нулевой лимит → базовый');
  assert.ok(/const CC_PAGE_ROWS = 300;/.test(app), 'F-02: шаг пагинации');
  assert.ok(/function ccMoreBtn\s*\(/.test(app) && /data-cc="show-more"/.test(app), 'F-02: кнопка «Показать ещё»');
  assert.ok(/case 'show-more':/.test(app), 'F-02: обработчик show-more');
  assert.ok(/S\.limit\[tb\] = Math\.min\(20000, ccLimit\(tb\) \+ CC_PAGE_ROWS\);/.test(app), 'F-02: лимит растёт шагами');
  assert.ok(/ccMoreBtn\('variables', list\.length\)/.test(app) && /ccMoreBtn\('map', list\.length\)/.test(app),
    'F-02: кнопка есть на списках переменных/карты');
}

// ---------- F-05: фиксация exe в пакетах ----------
{
  const batch = extractFn(app, 'ccBatchRun');
  assert.ok(/const exe = String\(\(opts && opts\.exe\) \|\| S\.exe \|\| ''\);/.test(batch), 'F-05: ccBatchRun фиксирует exe');
  assert.ok(/if \(S\.exe !== exe\) break;/.test(batch), 'F-05: ccBatchRun прерывается при смене игры');
  assert.ok(/i \+= 4/.test(batch), 'F-05: пачки по 4 сохранены');
  assert.ok(/const exe = S\.exe;\s*\n\s*const snap = S\.snap;/.test(app), 'F-05: ccVarBatchApply фиксирует exe/snap');
  assert.ok(/ccBatchRun\(plan, \(p\) => ccAct\('var\.set', \{ id: Number\(p\.v\.id\), v: p\.nv \}, \{ silent: true, exe: exe \}\), \{ exe: exe \}\)/.test(app),
    'F-05: ccVarBatchApply передаёт exe');
  assert.ok(/const exe = S\.exe;\s*\n\s*if \(!exe\) \{ ccMsg\('Живая игра не выбрана\.', true\); return; \}/.test(app),
    'F-05: ccLocksLoad фиксирует exe');
  assert.ok(/if \(S\.exe !== exe\) return;/.test(app), 'F-05: guard смены игры');
  assert.ok(/ccBatchRun\(slice, \(x\) => ccAct\(actName, \{ id: Number\(x\.id\), v: x\.v \}, \{ silent: true, exe: exe \}\), \{ exe: exe \}\)/.test(app),
    'F-13: ccLocksLoad идёт пачками через ccBatchRun');
  assert.ok(/async function ccEvAct\(act, args, id\) \{\s*\r?\n\s*\/\/ 0\.90 \(F-05\)[^\r\n]*\r?\n\s*const exe = S\.exe;/.test(app), 'F-05: ccEvAct фиксирует exe');
  assert.ok(/const exe = S\.exe;\s*\n\s*const seq = \(S\.doc\.findAllSeq =/.test(app), 'F-05: ccDocFindAll фиксирует exe/seq');
  assert.ok(/if \(S\.exe !== exe \|\| seq !== S\.doc\.findAllSeq\) return;/.test(app), 'F-05: ccDocFindAll прерывается при смене игры');
}

// ---------- F-06: OTLoc.onChange ----------
{
  assert.ok(/function ccRefreshLabels\s*\(/.test(app), 'F-06: точечное обновление подписей');
  const onCh = app.slice(app.indexOf('OTLoc.onChange('), app.indexOf('body.addEventListener(\'mousedown\''));
  assert.ok(onCh.indexOf("S.tab === 'inspect'") >= 0, 'F-06: обработка вкладки inspect');
  assert.ok(/window\.OTInspector\.onSnapshot\(S\.snap\)/.test(onCh), 'F-06: onSnapshot ядра инспектора');
  assert.ok(onCh.indexOf('ccRenderBody(true)') < 0 || /mounted/.test(onCh), 'F-06: без ccRenderBody при смонтированном инспекторе');
  assert.ok(/ccRefreshLabels\(\);/.test(onCh), 'F-06: остальные вкладки — точечно');
  assert.ok(onCh.indexOf('if (ccCanRerender()) ccRenderBody(true); else S.pending = true;') >= 0 && /mounted/.test(onCh),
    'F-06: fallback только если инспектор не смонтирован');
}

// ---------- F-07: тайм-аут/отмена запросов ----------
{
  assert.ok(/const API_TIMEOUT_MS = 25000;/.test(app), 'F-07: тайм-аут api()');
  assert.ok(/let ctl = null, timer = null, onExtAbort = null;/.test(app) && /new AbortController\(\)/.test(app), 'F-07: AbortController в api()');
  assert.ok(/err\.aborted = true;/.test(app) && /err\.timeout = !extAborted;/.test(app), 'F-07: признак отмены/тайм-аута');
  assert.ok(/function ccAbortNew\s*\(/.test(app) && /function ccAbortKey\s*\(/.test(app), 'F-07: отмена серий');
  assert.ok(/ccAbortNew\('state'\)/.test(app) && /ccAbortNew\('ev'\)/.test(app) && /ccAbortNew\('mapview'\)/.test(app) && /ccAbortNew\('hist'\)/.test(app),
    'F-07: отмена state/ev/mapview/hist');
  assert.ok(/const seq = \+\+stateSeq;/.test(app) && /if \(seq !== stateSeq \|\| S\.exe !== exe\)/.test(app), 'F-07: guard ccLoadState');
  assert.ok(/const seq = \+\+liveSeq;/.test(app) && /if \(seq !== liveSeq \|\| document\.hidden\) return;/.test(app), 'F-07: guard ccPollLive');
  assert.ok(/const seq = \(sc\.seq = \(sc\.seq \|\| 0\) \+ 1\);/.test(app), 'F-07: guard поиска сканера');
}

// ---------- F-08: seq-гард события ----------
{
  assert.ok(/const seq = \+\+S\.evSeq;/.test(app), 'F-08: счётчик S.evSeq');
  assert.ok(/const stale = \(\) => \(seq !== S\.evSeq \|\| S\.exe !== exe \|\|/.test(app), 'F-08: stale-проверка');
  assert.ok(/if \(stale\(\)\) return;/.test(app), 'F-08: проверка после await');
  assert.ok(/ccAbortNew\('ev'\)/.test(app), 'F-07: ccLoadEventInfo отменяет предыдущую загрузку');
  assert.ok(/evSeq: 0/.test(app), 'F-08: S.evSeq в состоянии');
}

// ---------- F-09: сброс при смене игры ----------
{
  const sel = app.slice(app.indexOf('function ccSelectGame('), app.indexOf('async function ccLocksSave('));
  for (const s of ['S.mapView = null', "S.mapViewKey = ''", 'S.cellPick = null', "S.ev = { id: null, data: null, err: '' }", 'S.presets.list = []']) {
    assert.ok(sel.indexOf(s) >= 0, 'F-09: ccSelectGame сбрасывает ' + s);
  }
  assert.ok(/function ccMapViewKey\(mid\) \{ return String\(S\.exe \|\| ''\) \+ '\|' \+ String\(mid\); \}/.test(app), 'F-09: ключ карты с exe');
  assert.ok(/S\.mapViewKey === key/.test(app), 'F-09: ccMapViewCur сверяет exe');
  assert.ok(/S\.mapViewKey === key && S\.exe === exe/.test(app), 'F-09: ccEnsureMapView проверяет exe');
}

// ---------- F-10: poll восстановления ----------
{
  const fn = extractFn(app, 'ccHistPollJob');
  assert.ok(/const h = S\.hist;\s*\n\s*const exe = S\.exe;/.test(fn), 'F-10: привязка к h/exe');
  assert.ok(/if \(h !== S\.hist \|\| S\.exe !== exe\)/.test(fn), 'F-10: проверка на каждом тике');
  assert.ok(!/S\.hist\.jobTimer = setInterval/.test(fn), 'F-10: таймер пишется в h, не в S.hist');
  assert.ok(/clearInterval\(h\.jobTimer\)/.test(fn), 'F-10: остановка таймера h');
}

// ---------- F-11: поиск локализации ----------
{
  const loc = app.slice(app.indexOf("} else if (tab === 'loc')"), app.indexOf('// --- действия: POST /api/cheat/act'));
  assert.ok(loc.indexOf('ccRenderBody(true)') < 0, 'F-11: поиск локализации без полного рендера');
  assert.ok(loc.indexOf('setSelectionRange') < 0 && loc.indexOf('inp.focus') < 0, 'F-11: курсор не сбрасывается');
  assert.ok(/tb\.innerHTML = ccLocBodyHtml\(f\.list\)/.test(app), 'F-11: обновляется только tbody');
  assert.ok(/<tbody id="ccLocTbody">/.test(app), 'F-11: tbody локализации с id');
}

// ---------- F-12: кэш сканера ----------
{
  assert.ok(/function ccScanIndex\s*\(/.test(app), 'F-12: индекс id→имя');
  assert.ok(/S\.scanIdx = \{ snap: s, map: map \};/.test(app), 'F-12: кэш в S.scanIdx');
  assert.ok(/ccScanLabel\(it, scanIdx\)/.test(app), 'F-12: сканер передаёт индекс');
  const lab = app.slice(app.indexOf('function ccScanLabel('), app.indexOf('// --- Data Lock: сканер значений'));
  assert.ok(lab.indexOf('.find(') < 0 && lab.indexOf('for (const x of') < 0, 'F-12: без линейного find на строку');
}

// ---------- F-17: имя карты в MCenter ----------
{
  assert.ok(/id="ccMapName" title="' \+ esc\(OTLoc\.title\(s\.mapName \|\| ''\)\) \+ '">' \+ esc\(OTLoc\.label\(s\.mapName \|\| ''\) \|\| '—'\)/.test(app),
    'F-17: MCenter map name через OTLoc.label + title');
}

// ---------- F-18: aria/клавиатура/память подвкладки ----------
{
  assert.ok(/aria-selected="' \+ \(active \? 'true' : 'false'\) \+ '"/.test(app), 'F-18: aria-selected подвкладок');
  assert.ok(/aria-controls="ccBody"/.test(app), 'F-18: aria-controls');
  assert.ok(/id="ccTab-' \+ t\[0\] \+ '"/.test(app), 'F-18: id подвкладок');
  assert.ok(/tabindex="' \+ \(active \? '0' : '-1'\) \+ '"/.test(app), 'F-18: roving tabindex');
  assert.ok(/key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End'/.test(app), 'F-18: стрелки/Home/End для #ccTabs');
  assert.ok(/function ccTabKey\(kind\) \{ return 'ot\.cc\.tab\.' \+ String\(kind \|\| 'mv'\); \}/.test(app), 'F-18: ключ sessionStorage ot.cc.tab.<kind>');
  assert.ok(/sessionStorage\.setItem\(ccTabKey\(ccKind\(\)\), String\(S\.tab\)\)/.test(app), 'F-18: сохранение подвкладки');
  assert.ok(/sessionStorage\.getItem\(ccTabKey\(kind\)\)/.test(app), 'F-18: чтение подвкладки');
  assert.ok(/body\.setAttribute\('role', 'tabpanel'\)/.test(app), 'F-18: role=tabpanel у #ccBody');
}

// ---------- i18n-дыры ----------
{
  assert.ok(/tr\('Карта не прочитана'\)/.test(app), 'i18n: «Карта не прочитана» через tr');
  assert.ok(app.indexOf("'карта не прочитана'") < 0, 'i18n: нет сырой строки «карта не прочитана»');
  assert.ok(/tr\('нет данных'\)/.test(app), 'i18n: «нет данных» через tr');
  assert.ok(!/'совпадение ' \+ num \+ ' из ' \+ total/.test(app), 'i18n: «совпадение» без русской конкатенации');
  assert.ok(/tr\('совпадение'\) \+ ' ' \+ num/.test(app), 'i18n: «совпадение» через ключ');
  assert.ok(/tr\('… поиск по всем объектам…'\)/.test(app), 'i18n: поиск по объектам через ключ');
  assert.ok(/tr\('Не найдено ни в одном объекте'\)/.test(app), 'i18n: «не найдено» через ключ');
  assert.ok(app.indexOf("'GodMode ' + mode.toUpperCase() + ': введите число.'") < 0, 'i18n: GodMode без смешанной строки');
  assert.ok(/'GodMode ' \+ mode\.toUpperCase\(\) \+ tr\(': введите число\.'\)/.test(app), 'i18n: GodMode через ключ');
  assert.ok(/tr\('… перевод через движок \('\) \+ need\.length/.test(app), 'i18n: перевод через движок через ключ');
  assert.ok(/tr\('Движок недоступен — показаны оригинальные имена \('\) \+ e\.message/.test(app), 'i18n: движок недоступен через ключ');
}

// ---------- confirm:true для опасных операций ----------
{
  const must = [
    "gameExe: S.exe, id: id, async: true, confirm: true",
    "gameExe: S.exe, id: id, confirm: true",
    "gameExe: selectedGame.exe, preset, confirm: true",
    "gameExe: selectedGame.exe, confirm: true",
    "gameExe: exe, code: code, confirm: true",
    "gameExe: selectedGame.exe, name: name, confirm: true",
    "id: collCurrentId, gameExe: game.exe, confirm: true",
    "gameExe: exe, data: doc, confirm: true",
    "gameExe: game.exe, file: b64, confirm: true",
    "data: doc, confirm: true"
  ];
  for (const frag of must) {
    assert.ok(app.indexOf(frag) >= 0, 'confirm: нет тела запроса «' + frag + '»');
  }
  for (const url of ['/api/cheat/snapshot/restore', '/api/cheat/presets/apply', '/api/cheats/apply', '/api/cheats/clear',
    '/api/mv/eval', '/api/renpy/vars/set', '/api/collections/apply', '/api/glossary/import', '/api/trs/import',
    '/api/cheat/presets/import']) {
    assert.ok(app.indexOf(url) >= 0, 'confirm: нет маршрута ' + url);
  }
  for (const frag of [
    "gameExe: FM.gameExe, file: FM.file, content: $('#fmContent').value,",
    "from: FM.file, to: to, confirm: true",
    "dir: dir, confirm: true",
    "file: FM.file, confirm: true",
    "from: FM.file, to: to.trim(), confirm: true",
    "file: f, confirm: true",
    "file: name, confirm: true"
  ]) {
    assert.ok(app.indexOf(frag) >= 0, 'confirm: fm-запрос без confirm (' + frag + ')');
  }
  assert.ok(/const CC_ACT_READONLY = \{ 'doc\.get': 1, 'scan\.search': 1 \};/.test(app), 'confirm: read-only acts читов');
  assert.ok(/if \(ccActNeedsConfirm\(act\) && a\.confirm === undefined && a\.dryRun !== true\) a\.confirm = true;/.test(app),
    'confirm: ccAct ставит confirm:true для мутаций (dryRun не трогает)');
  // dryRun-пути остались без confirm:true в том же запросе.
  const dry1 = app.slice(app.indexOf("'/api/cheat/snapshot/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, id: id, dryRun: true })"));
  assert.ok(/dryRun: true \}\)/.test(dry1.slice(0, 300)), 'confirm: dryRun restore не тронут');
  const dry2 = app.slice(app.indexOf("'/api/cheat/presets/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, id: id, dryRun: true })"));
  assert.ok(/dryRun: true \}\)/.test(dry2.slice(0, 300)), 'confirm: dryRun presets/apply не тронут');
}

// ---------- i18n: 10 новых ключей 0.90 — есть в словаре, без кириллицы в 4 языках ----------
{
  const i18n = fs.readFileSync(path.join(root, 'public/i18n.js'), 'utf8').replace(/\r\n/g, '\n');
  const dm = i18n.match(/var DICT = (\{[^\n]*\});/);
  assert.ok(dm, 'i18n.js: не найден блок var DICT = {...};');
  const dict = JSON.parse(dm[1]);
  const em = i18n.match(/var EXTRA = (\{[\s\S]*?\});\r?\n\s*Object\.keys\(EXTRA\)/);
  assert.ok(em, 'i18n.js: не найден блок var EXTRA = {...}; + Object.keys(EXTRA)');
  const extra = JSON.parse(em[1]);
  const merged = (l) => Object.assign({}, dict[l] || {}, extra[l] || {});
  const cyr = /[А-Яа-яЁё]/;
  const keys = ['Показать ещё', 'Объекты/JSON', 'JSON-редактор', 'Открыть JSON-редактор',
    'Объектную переменную правьте в JSON-редакторе инспектора.',
    'Это не число — откройте JSON-редактор в инспекторе.',
    'Игра переключена — пакет прерван.', 'нет данных',
    '… поиск по всем объектам…', 'Не найдено ни в одном объекте'];
  for (const k of keys) {
    assert.ok(cyr.test(k), 'i18n: ключ должен быть русским текстом: ' + k);
    for (const l of ['en', 'ja', 'zh', 'hi']) {
      const v = merged(l)[k];
      assert.ok(typeof v === 'string' && v.trim().length > 0, 'i18n: пустой ' + l + ' для «' + k + '»');
      assert.ok(!cyr.test(v), 'i18n: кириллица в ' + l + ' для «' + k + '»: ' + v);
    }
  }
}

console.log('ui-app-090.test.js: ok');
