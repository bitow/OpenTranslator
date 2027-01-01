'use strict';
// 0.89, раунд QA-1: правки по статическому аудиту UI, API-смоуку и живым прогонам.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApp } = require('../server/index');

const pub = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const appjs = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const i18n = fs.readFileSync(path.join(pub, 'i18n.js'), 'utf8');
const srvs = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');

// --- 1. Разметка: вкладки role=tab/aria-selected, панели role=tabpanel
assert.ok(/<nav class="tabs" role="tablist"/.test(html), 'index.html: нет role=tablist');
for (const t of ['library', 'translate', 'tools', 'settings', 'main']) {
  assert.ok(new RegExp('role="tab"[^>]*aria-controls="tab-' + t + '"').test(html), 'index.html: нет role=tab/aria-controls для ' + t);
  assert.ok(new RegExp('id="tab-' + t + '"[^>]*role="tabpanel"').test(html), 'index.html: нет role=tabpanel для ' + t);
}
assert.ok(/aria-selected', 'false'/.test(appjs) && /aria-selected', 'true'/.test(appjs), 'app.js: не обновляет aria-selected');
assert.ok(/ArrowLeft/.test(appjs) && /ArrowRight/.test(appjs), 'app.js: нет стрелок вкладок');

// --- 2. Отмена восстановления снимка: кнопка → обработчик → маршрут
assert.ok(/data-cc="hist-cancel"/.test(appjs), 'app.js: нет кнопки отмены восстановления');
assert.ok(/case 'hist-cancel': ccHistCancelJob\(\)/.test(appjs), 'app.js: нет обработчика hist-cancel');
assert.ok(/\/api\/cheat\/snapshot\/restore\/cancel/.test(appjs), 'app.js: не вызывает cancel');
assert.ok(/\/api\/cheat\/snapshot\/restore\/cancel/.test(srvs), 'server: нет маршрута cancel');

// --- 3. alwaysSpeedUp: мёртвая ветка удалена
assert.ok(!/case 'alwaysSpeedUp'/.test(appjs), 'app.js: осталась мёртвая ветка alwaysSpeedUp');

assert.ok(/cancelled = true; break;/.test(srvs) && /if \(cancelled\) out\.cancelled = true;/.test(srvs), 'server: отмена восстановления не помечается cancelled');

// --- 4. Иконки с доступным именем
assert.ok(/data-glossdel="' \+ esc\(term\) \+ '"[^;]*?title="' \+ esc\(tr\('Удалить'\)\)/.test(appjs), 'app.js: нет title у glossdel');
assert.ok(/data-cc="loc-edit"[^;]*?aria-label="' \+ esc\(tr\('Редактировать'\)\)/.test(appjs), 'app.js: нет aria-label у loc-edit');
assert.ok(/data-cc="preset-fav"[^;]*?title="/.test(appjs), 'app.js: нет title у preset-fav');

// --- 5. Автоперевод: кнопки старт/стоп в шапке → маршруты
assert.ok(/id="btnAutoTrStart"/.test(html) && /id="btnAutoTrStop"/.test(html), 'index.html: нет кнопок автоперевода');
assert.ok(/btnAutoTrStart[\s\S]{0,1600}\/api\/autotr\/start/.test(appjs), 'app.js: btnAutoTrStart не шлёт /api/autotr/start');
assert.ok(/btnAutoTrStop[\s\S]{0,1600}\/api\/autotr\/stop/.test(appjs), 'app.js: btnAutoTrStop не шлёт /api/autotr/stop');

// --- 6. Удаление фоновой картинки
assert.ok(/id="btnBgDelete"/.test(html), 'index.html: нет кнопки удаления фона');
assert.ok(/\/api\/backgrounds\/remove/.test(appjs), 'app.js: не вызывает /api/backgrounds/remove');

// --- 7. showDupModal: снятие прошлых слушателей; refreshSession: guard'ы
assert.ok(/m\.__dupCancel/.test(appjs), 'app.js: showDupModal не снимает прошлые слушатели');
assert.ok(/setTxt\('#trState'/.test(appjs), 'app.js: refreshSession без guard');

// --- 8. i18n: ключи на месте (en)
{
  const mE = i18n.match(/var EXTRA = (\{[\s\S]*?\});\r?\n/);
  const mD = i18n.match(/var DICT = (\{[\s\S]*?\});\r?\n/);
  const E = JSON.parse(mE[1]).en, D = JSON.parse(mD[1]).en;
  for (const k of ['Копировать', 'Обновить список', 'Общий профиль или профиль конкретной игры', 'в очереди', 'Отменить восстановление', 'Автоперевод остановлен', 'Изображение фона удалено']) {
    assert.ok(Object.prototype.hasOwnProperty.call(D, k) || Object.prototype.hasOwnProperty.call(E, k), 'i18n: нет en-перевода: ' + k);
  }
}

// --- 9. Сервер: GET // → 400 (а не 500/падение)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot089-'));
const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  publicDir: pub
});
app.server.listen(0, '127.0.0.1');
app.server.on('listening', () => {
  const port = app.server.address().port;
  const r = http.request({ host: '127.0.0.1', port, path: '//', method: 'GET' }, res => {
    let acc = '';
    res.on('data', c => acc += c);
    res.on('end', () => {
      try {
        assert.strictEqual(res.statusCode, 400, 'GET // должен давать 400, а дал ' + res.statusCode);
        console.log('fixes-089: ok');
        app.server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 300).unref();
      } catch (e) { console.error(e.stack || e); process.exit(1); }
    });
  });
  r.on('error', e => { console.error(e); process.exit(1); });
  r.end();
});
setTimeout(() => { console.error('fixes-089: timeout'); process.exit(1); }, 15000).unref();
