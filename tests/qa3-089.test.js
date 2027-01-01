'use strict';
// 0.89 QA-раунд 3: массовый перевод имён игры, редактируемые условия,
// запуск конкретной страницы события, выбор карты/события в клетке,
// сохранение раскрытых списков.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const pub = path.join(root, 'public');
const appjs = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const insp = fs.readFileSync(path.join(pub, 'inspector.js'), 'utf8');
const i18n = fs.readFileSync(path.join(pub, 'i18n.js'), 'utf8');
const idx = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
const cmv = fs.readFileSync(path.join(root, 'server', 'cheatmv.js'), 'utf8');
const gi = fs.readFileSync(path.join(root, 'server', 'gameinspector', 'index.js'), 'utf8');

// 1) Массовая очередь автоперевода имён (было 6 за запрос при клиенте на 500+).
assert.ok(/const VAR_AUTO_PER_REQ = 600;/.test(idx), 'index.js: VAR_AUTO_PER_REQ должен быть 600');
assert.ok(/const VAR_AUTO_MAX_INFLIGHT = 2000;/.test(idx), 'index.js: VAR_AUTO_MAX_INFLIGHT должен быть 2000');
assert.ok(/b\.names\.slice\(0, 3000\)/.test(idx), 'index.js: /api/varloc/batch режет имена до 3000');
assert.ok(/from = varlocLib\.scriptLangOfName/.test(idx), 'index.js: язык-источник по письменности имени');
assert.ok(/from === 'zh' && gl === 'ja'/.test(idx), 'index.js: для кандзи-имён берётся язык игры ja');
assert.ok(/Promise\.all\(\[worker\(\), worker\(\), worker\(\), worker\(\)\]\)/.test(idx), 'index.js: varlocDrain в 4 воркера');
{
  const v = require('../server/varloc');
  assert.strictEqual(typeof v.scriptLangOfName, 'function', 'varloc.scriptLangOfName экспортирован');
  assert.strictEqual(v.scriptLangOfName('視界範囲'), 'zh', 'кандзи -> zh (уточняется языком игры)');
  assert.strictEqual(v.scriptLangOfName('お金を手に入れた'), 'ja', 'кана -> ja');
  assert.strictEqual(v.scriptLangOfName('Hello'), 'en', 'латиница -> en');
}
assert.ok(/if \(list\.length >= 3000\) break;/.test(appjs), 'app.js: OTLoc.ensure до 3000 имён');
assert.ok(/return out\.slice\(0, 3000\);/.test(appjs), 'app.js: ccLocCandidates до 3000 имён');

// 2) Запуск конкретной страницы события (сервер + клиент).
{
  const code = require('../server/cheatmv').actCode('map.eventStart', { id: 2, page: 1 });
  assert.ok(code.indexOf('pages[pageIdx]') >= 0, 'cheatmv: страница берётся из ev.event().pages');
  assert.ok(!/ev\.page\(pageIdx\)/.test(code), 'cheatmv: Game_Event.page() не принимает индекс');
  assert.ok(code.indexOf('нет страницы') >= 0, 'cheatmv: ошибка для несуществующей страницы');
  const code0 = require('../server/cheatmv').actCode('map.eventStart', { id: 2 });
  assert.ok(code0.indexOf('pageIdx >= 0') >= 0, 'cheatmv: без page — активная страница');
}
assert.ok(/pageIdx = Math\.floor\(Number\(p\.page\)\)/.test(gi), 'gameinspector: runEvent читает p.page');
assert.ok(/if \(pageIdx !== null\) startArgs\.page = pageIdx;/.test(gi), 'gameinspector: runEvent передаёт page в map.eventStart');
assert.ok(/если у события|нет страницы/.test(cmv) || /нет страницы/.test(cmv), 'cheatmv: ошибка отсутствующей страницы');
assert.ok(/reqBody|pageNo >= 0 \? \{ page: pageNo \}/.test(insp) || /pageNo >= 0 \? \{ page: pageNo \}/.test(insp), 'inspector.js: runEvent отправляет page');
assert.ok(/data-oti="run-event"[\s\S]{0,160}tr\('Страница'\)/.test(insp), 'inspector.js: кнопка запуска показывает страницу');
assert.ok(/data-cc="ev-start-page"/.test(appjs), 'app.js: кнопка запуска страницы в карточке события');
assert.ok(/case 'ev-start-page'/.test(appjs), 'app.js: обработчик ev-start-page');

// 3) Карта/MapEx: выбор другой карты, все события, выбор события в клетке.
assert.ok(/function ccEnsureMapView\(\)/.test(appjs), 'app.js: нет ccEnsureMapView');
assert.ok(/\/api\/inspector\/entity\?gameExe=/.test(appjs), 'app.js: статическая загрузка сущности карты');
assert.ok(/data-cc="map-sel" id="ccMapSelEx"/.test(appjs), 'app.js: выбор карты в MapEx');
assert.ok(/data-cc="map-sel" id="ccMapSel"/.test(appjs), 'app.js: выбор карты на вкладке Map');
assert.ok(/S\.cellPick = \{ mapId: ccMapMapId\(\)/.test(appjs), 'app.js: выбор события в клетке');
assert.ok(/data-cc="cell-pick"/.test(appjs), 'app.js: кнопки выбора события в клетке');
assert.ok(/const hits = evs\.filter\(x => Number\(x\.x\) === tx && Number\(x\.y\) === ty\);/.test(appjs), 'app.js: поиск всех событий в клетке');
assert.ok(/ccMapViewCur\(\)/.test(appjs), 'app.js: данные выбранной карты через ccMapViewCur');

// 4) Редактируемые условия (инспектор).
assert.ok(/data-oti="cond-toggle"/.test(insp), 'inspector.js: кнопка переключения условия');
assert.ok(/data-oti="cond-set"/.test(insp), 'inspector.js: кнопка задания значения условия');
assert.ok(/function condToggle\(condId\)/.test(insp), 'inspector.js: condToggle');
assert.ok(/function condSet\(condId, rawVal\)/.test(insp), 'inspector.js: condSet');
assert.ok(/case 'cond-toggle':/.test(insp), 'inspector.js: обработчик cond-toggle');
assert.ok(/case 'cond-set':/.test(insp), 'inspector.js: обработчик cond-set');
assert.ok(/data-oti-val/.test(insp), 'inspector.js: поле значения условия');

// 5) Выпадающие списки/раскрытые секции не сворачиваются.
assert.ok(/let detOpen = null;/.test(appjs), 'app.js: сохранение open у details');
assert.ok(/if \(detOpen\[i\] && !dets2\[i\]\.open\) dets2\[i\]\.open = true;/.test(appjs), 'app.js: восстановление open у details');
assert.ok(/ae\.tagName === 'SELECT' \|\| ae\.tagName === 'INPUT' \|\| ae\.tagName === 'TEXTAREA'/.test(insp), 'inspector.js: отложенная перерисовка при фокусе в select/input');
assert.ok(/S\.pendingHtml = html;/.test(insp), 'inspector.js: pendingHtml');
assert.ok(/addEventListener\('focusout'/.test(insp), 'inspector.js: перерисовка после focusout');

// 6) i18n: новые строки переведены во всех языках интерфейса.
{
  const sb = { window: {}, document: { readyState: 'loading', addEventListener() {}, documentElement: {}, getElementById() { return null; } }, console };
  vm.createContext(sb);
  vm.runInContext(i18n, sb);
  const I = sb.window.I18N;
  const keys = ['Загрузка карты…', 'Карта не прочитана', 'Клетка', 'Нажмите, чтобы изменить', 'Задать',
    'Переключить', 'Включить', 'Стр.', 'условия:', 'команд:', 'статически', 'Отметить все',
    'Команды выбранной страницы будут выполнены в игре.', 'Запустить именно эту страницу события'];
  for (const l of ['en', 'ja', 'zh', 'hi']) {
    I.setLang(l);
    for (const k of keys) {
      const t = I.t(k);
      assert.ok(!/[А-Яа-яЁё]/.test(t), 'i18n ' + l + ': не переведено «' + k + '» -> ' + t);
    }
  }
}

console.log('qa3-089: ok');
