'use strict';
// Инъектор NW.js-хука: detection (package.json + index.html, не MV/MZ, не renpy),
// копирование hook-файла и тег после <body>.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installNwHook } = require('../server/launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-nw-'));
const OT = path.join(tmp, 'ot');
fs.mkdirSync(path.join(OT, 'hooks', 'nw'), { recursive: true });
fs.writeFileSync(path.join(OT, 'hooks', 'nw', 'ot_hook.js'), '/* nw hook */', 'utf8');

// NW.js-игра: package.json + index.html в корне
const g = path.join(tmp, 'nw-game');
fs.mkdirSync(g, { recursive: true });
fs.writeFileSync(path.join(g, 'package.json'), JSON.stringify({ name: 'game', main: 'index.html' }), 'utf8');
fs.writeFileSync(path.join(g, 'index.html'), '<html><body style="margin:0">\n<div id="app"></div>\n</body></html>', 'utf8');
const exe = path.join(g, 'Game.exe');
fs.writeFileSync(exe, 'x', 'utf8');

const hookPath = installNwHook(exe, OT);
assert.ok(hookPath && fs.existsSync(hookPath), 'хук скопирован');
assert.strictEqual(path.basename(hookPath), 'ot_hook.js');
const html = fs.readFileSync(path.join(g, 'index.html'), 'utf8');
assert.ok(html.includes('src="ot_hook.js"'), 'тег добавлен');
const iBody = html.indexOf('<body');
const iHook = html.indexOf('ot_hook.js');
assert.ok(iHook > iBody, 'тег после <body>');
assert.ok(fs.existsSync(path.join(g, 'index.html.otbak')), 'бэкап есть');

// MV/MZ-игра (js/rpg_objects.js) — NW-хук не ставится
const mv = path.join(tmp, 'mv-game');
fs.mkdirSync(path.join(mv, 'js'), { recursive: true });
fs.writeFileSync(path.join(mv, 'package.json'), JSON.stringify({ main: 'index.html' }), 'utf8');
fs.writeFileSync(path.join(mv, 'index.html'), '<html><body></body></html>', 'utf8');
fs.writeFileSync(path.join(mv, 'js', 'rpg_objects.js'), '//', 'utf8');
fs.writeFileSync(path.join(mv, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(installNwHook(path.join(mv, 'Game.exe'), OT), null, 'MV/MZ исключены');

// не-игра — null
const plain = path.join(tmp, 'plain');
fs.mkdirSync(plain, { recursive: true });
fs.writeFileSync(path.join(plain, 'Game.exe'), 'x', 'utf8');
assert.strictEqual(installNwHook(path.join(plain, 'Game.exe'), OT), null);

// html5-сборка без package.json — хук всё равно ставится
const h5 = path.join(tmp, 'h5-game');
fs.mkdirSync(h5, { recursive: true });
fs.writeFileSync(path.join(h5, 'index.html'), '<html><body><div id="app"></div></body></html>', 'utf8');
fs.writeFileSync(path.join(h5, 'Game.exe'), 'x', 'utf8');
assert.ok(installNwHook(path.join(h5, 'Game.exe'), OT), 'html5-игра без package.json получает хук');

// идемпотентность: повторный вызов не дублирует тег
installNwHook(exe, OT);
assert.strictEqual(html.split('ot_hook.js').length, fs.readFileSync(path.join(g, 'index.html'), 'utf8').split('ot_hook.js').length);

// 6. VM-прогон NW-хука: CSS-инжект @font-face OTFont, правило для текстовых
//    элементов (иконки исключены), масштаб zoom из OT_FONT_SCALE.
{
  const vm = require('vm');
  const nwHook = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'nw', 'ot_hook.js'), 'utf8');
  function runNw(env, opts) {
    opts = opts || {};
    const appended = [];
    const intervals = [];
    const docEl = { nodeType: 1, tagName: 'HTML', style: {}, childNodes: [] };
    const head = {
      nodeType: 1, tagName: 'HEAD', childNodes: [],
      appendChild: function (el) { appended.push(el); head.childNodes.push(el); return el; }
    };
    const iconAttrs = {};
    const iconEl = {
      nodeType: 1, tagName: 'SPAN', style: { fontFamily: 'FontAwesome' }, childNodes: [],
      getAttribute: function (k) { return k === 'style' ? 'font-family: FontAwesome' : null; },
      setAttribute: function (k, v) { iconAttrs[k] = v; }
    };
    const body = {
      nodeType: 1, tagName: 'BODY', style: {}, childNodes: [iconEl],
      getAttribute: function () { return null; }, setAttribute: function () {}
    };
    const doc = {
      readyState: 'complete', head: head, body: body, documentElement: docEl,
      createElement: function (tag) {
        return {
          tagName: String(tag).toUpperCase(), nodeType: 1, style: {},
          getAttribute: function () { return null; }, setAttribute: function () {}, childNodes: []
        };
      },
      getElementById: function (id) {
        for (let i = 0; i < appended.length; i++) if (appended[i].id === id) return appended[i];
        return null;
      },
      addEventListener: function () {}
    };
    function MutationObserverStub() { this.observe = function () {}; }
    const sb = {
      document: doc,
      location: { href: 'file:///g/index.html' },
      navigator: {}, history: { replaceState: function () {} },
      fetch: opts.fetch || function () {}, setTimeout: function () { return 0; },
      setInterval: function (fn) { intervals.push(fn); return intervals.length; },
      clearInterval: function () {},
      MutationObserver: MutationObserverStub,
      console: { log: function () {} },
      require: function (name) {
        if (name === 'process') return { env: env };
        if (name === 'fs') return { readFileSync: function () { return ''; } };
        if (name === 'child_process') return { execFileSync: function () { return ''; } };
        return {};
      }
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(nwHook, sb, { filename: 'ot_hook.js' });
    return { sb: sb, appended: appended, docEl: docEl, iconAttrs: iconAttrs, intervals: intervals };
  }
  // 150% + шрифт установлен.
  const r = runNw({ OT_FONT: 'ot_font.ttf', OT_FONT_SCALE: '150', OT_GAME_EXE: 'C:\\g\\Game.exe' });
  assert.strictEqual(r.appended.length, 1, 'style-элемент инжектится один раз');
  const css = r.appended[0].textContent || '';
  assert.ok(css.includes("@font-face { font-family: 'OTFont'; src: url('ot_font.ttf'); }"), 'в CSS есть @font-face OTFont');
  assert.ok(css.includes("font-family: 'OTFont', sans-serif !important"), 'правило подмены шрифта');
  assert.ok(css.includes(':not(i)') && css.includes(':not([class*="icon"])') && css.includes(':not([class*="fa-"])'), 'иконочные исключения');
  assert.ok(css.includes(':not([data-ot-icon])'), 'метка иконочных элементов исключена');
  assert.strictEqual(r.docEl.style.zoom, '1.5', 'OT_FONT_SCALE 150 → zoom 1.5');
  assert.strictEqual(r.sb.__otNwHookLoaded, true, 'хук стартовал');
  assert.strictEqual(r.iconAttrs['data-ot-icon'], '1', 'элемент с FontAwesome помечен (не перекрывается)');
  assert.ok(r.sb.__otFont && r.sb.__otFont.file === 'ot_font.ttf', '__otFont ручка');
  // шрифт не установлен (нет env OT_FONT): CSS не инжектим, но масштаб работает
  const r2 = runNw({ OT_FONT_SCALE: '150' });
  assert.strictEqual(r2.appended.length, 0, 'без OT_FONT стиль шрифта не добавляется');
  assert.strictEqual(r2.docEl.style.zoom, '1.5', 'масштаб всё равно применён');
  // 100%: zoom не ставится
  const r3 = runNw({ OT_FONT: 'ot_font.ttf', OT_FONT_SCALE: '100' });
  assert.strictEqual(r3.appended.length, 1, 'шрифт инжектится');
  assert.ok(!r3.docEl.style.zoom, '100% — zoom не задан');
  // некорректный масштаб игнорируется
  const r4 = runNw({ OT_FONT: 'ot_font.ttf', OT_FONT_SCALE: '999' });
  assert.ok(!r4.docEl.style.zoom, 'scale вне 50..200 игнорируется');

  // 7. Живая смена размера/семейства без перезапуска (poll /api/game/font):
  //    zoom и содержимое style-элемента обновляются у запущенной страницы.
  const fontResp = { fontScale: 100, fontFamily: '' };
  let polls = 0;
  const rl = runNw(
    { OT_FONT: 'ot_font.ttf', OT_FONT_SCALE: '100', OT_GAME_EXE: 'C:\\g\\Game.exe' },
    {
      fetch: function () {
        polls++;
        return Promise.resolve({ json: function () { return Promise.resolve(fontResp); } });
      }
    }
  );
  const wait = () => new Promise((res) => setTimeout(res, 0));
  (async () => {
    await wait(); // первый poll (100%) — база
    assert.ok(polls >= 1, 'poll /api/game/font вызван');
    assert.ok(!rl.docEl.style.zoom, '100% — zoom не задан');
    // Сервер: 150% → zoom применяется без перезапуска.
    fontResp.fontScale = 150;
    rl.intervals.forEach(function (fn) { try { fn(); } catch (e) { /* прочие тики */ } });
    await wait();
    assert.strictEqual(rl.docEl.style.zoom, '1.5', 'живой zoom 1.5 без перезапуска');
    assert.strictEqual(rl.sb.__otFontScale, 1.5, '__otFontScale обновлён');
    // Семейство: style переписывается с cache-buster url @font-face.
    fontResp.fontFamily = 'custom.ttf';
    rl.intervals.forEach(function (fn) { try { fn(); } catch (e) { /* прочие тики */ } });
    await wait();
    assert.strictEqual(rl.appended.length, 1, 'style-элемент не дублируется');
    const css2 = rl.appended[0].textContent || '';
    assert.ok(css2.includes("src: url('ot_font.ttf?ot=custom.ttf-1')"), 'семейство: url @font-face обновлён (cache-buster)');
    assert.ok(css2.includes("font-family: 'OTFont', sans-serif !important"), 'правило подмены шрифта на месте');
    // Возврат на 100% — zoom снимается.
    fontResp.fontScale = 100;
    rl.intervals.forEach(function (fn) { try { fn(); } catch (e) { /* прочие тики */ } });
    await wait();
    assert.ok(!rl.docEl.style.zoom, 'обратно 100% — zoom снят');
    console.log('nw-hook.test.js: ok');
  })().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
  });
}