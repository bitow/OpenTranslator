'use strict';
// Тесты  (6g): галерея пользовательских тем + ИИ-дизайнер скинов.
//   - server/themes.js: CRUD data/themes/*.json, валидация vars (hex/whitelist),
//     парсинг ответа ИИ (```json```, текст вокруг, битый JSON, не-hex);
//   - HTTP API: GET/POST/DELETE /api/themes, GET /api/themes/:id,
//     POST /api/ai/palette с mock-движком (engines.aiAsk -> system prompt JSON),
//     config.theme.custom через POST /api/config;
//   - статика UI: карточка «Темы и ИИ-дизайнер», галерея, форма, ИИ-блок.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const themes = require('../server/themes');
const { createApp } = require('../server/index');
const { DEFAULTS } = require('../server/config');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-themes-'));

// Валидная палитра (10 переменных, hex).
const VARS = {
  '--bg': '#0a0a14', '--card': '#141428', '--card2': '#1c1c3a', '--fg': '#e6e6ff',
  '--mut': '#8a8ab0', '--bad': '#ff5c8a', '--ok': '#5cffb0', '--border': '#2a2a55',
  '--acc': '#ff2bd6', '--acc2': '#7b2bff'
};
const CORE = { '--bg': '#101820', '--card': '#182430', '--fg': '#f0f0f0', '--acc': '#33aaff', '--acc2': '#1177cc', '--border': '#243040' };

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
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

// Mock openai-движок: reply/fail можно менять между запросами.
const engine = { reply: '', fail: null, calls: [] };
const fetchImpl = async (url, init) => {
  const u = String(url);
  engine.calls.push({ url: u, init });
  if (u.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'mock-model' }] }) };
  if (u.endsWith('/chat/completions')) {
    if (engine.fail) return { ok: false, status: engine.fail.status || 500, text: async () => engine.fail.body || 'boom' };
    return { ok: true, json: async () => ({ choices: [{ message: { content: engine.reply } }] }) };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

const app = createApp({
  configFile: path.join(tmp, 'config.json'),
  libraryFile: path.join(tmp, 'library.json'),
  trsDir: path.join(tmp, 'trs'),
  glossaryDir: path.join(tmp, 'glossary'),
  dataRoot: tmp,
  publicDir: path.join(__dirname, '..', 'public'),
  fetchImpl: fetchImpl
});

app.server.listen(0, '127.0.0.1');
app.server.on('listening', async () => {
  const port = app.server.address().port;
  try {
    // ===== 1. Unit: валидация темы =====
    assert.strictEqual(DEFAULTS.theme.custom, '', 'config.js: theme.custom по умолчанию пуст');
    const good = themes.validateTheme({ name: 'Тест', base: 'dark', vars: CORE });
    assert.strictEqual(good.ok, true);
    assert.strictEqual(Object.keys(good.theme.vars).length, 10, 'недостающие переменные добираются из дефолтов базы');
    assert.strictEqual(good.theme.vars['--mut'], '#9aa0a6', '--mut из дефолта dark');
    const shortHex = themes.validateTheme({ name: 'Короткий', base: 'light', vars: Object.assign({}, CORE, { '--bg': '#ABC' }) });
    assert.strictEqual(shortHex.ok, true);
    assert.strictEqual(shortHex.theme.vars['--bg'], '#aabbcc', '#abc раскрывается в #aabbcc');
    assert.strictEqual(shortHex.theme.vars['--mut'], '#5b6472', 'дефолт светлой базы (--mut)');

    const badHex = themes.validateTheme({ name: 'x', base: 'dark', vars: Object.assign({}, CORE, { '--bg': 'red' }) });
    assert.strictEqual(badHex.ok, false);
    assert.ok(/hex/i.test(badHex.error), 'не-hex отклоняется');
    const badHex2 = themes.validateTheme({ name: 'x', base: 'dark', vars: Object.assign({}, CORE, { '--acc': 'rgba(1,2,3,0.5)' }) });
    assert.strictEqual(badHex2.ok, false, 'rgba не hex');
    const badVar = themes.validateTheme({ name: 'x', base: 'dark', vars: Object.assign({}, CORE, { '--evil': '#ffffff' }) });
    assert.strictEqual(badVar.ok, false);
    assert.ok(/whitelist|неизвестная/i.test(badVar.error), 'переменная вне whitelist отклоняется');
    const badBase = themes.validateTheme({ name: 'x', base: 'blue', vars: CORE });
    assert.strictEqual(badBase.ok, false);
    const noName = themes.validateTheme({ base: 'dark', vars: CORE });
    assert.strictEqual(noName.ok, false);
    const missing = themes.validateTheme({ name: 'x', base: 'dark', vars: { '--bg': '#000000' } });
    assert.strictEqual(missing.ok, false);
    assert.ok(/не хватает/i.test(missing.error), 'нехватка обязательных переменных');
    const noVars = themes.validateTheme({ name: 'x', base: 'dark' });
    assert.strictEqual(noVars.ok, false);

    // ===== 2. Unit: CRUD файлов data/themes/*.json =====
    const r1 = themes.saveTheme(tmp, { name: 'Неоновая ночь', base: 'dark', vars: VARS });
    assert.ok(r1.theme && r1.theme.id === 'neonovaya-noch', 'id — транслит названия');
    assert.strictEqual(r1.updated, false);
    assert.ok(fs.existsSync(path.join(tmp, 'data', 'themes', 'neonovaya-noch.json')), 'файл в data/themes/');
    assert.ok(r1.theme.created, 'created проставлен');
    const created1 = r1.theme.created;
    const r2 = themes.saveTheme(tmp, { id: 'neonovaya-noch', name: 'Неоновая ночь 2', base: 'dark', vars: Object.assign({}, VARS, { '--acc': '#00ffcc' }) });
    assert.strictEqual(r2.updated, true, 'с id — обновление');
    assert.strictEqual(r2.theme.created, created1, 'created сохраняется при обновлении');
    assert.strictEqual(r2.theme.name, 'Неоновая ночь 2');
    assert.strictEqual(r2.theme.vars['--acc'], '#00ffcc');
    const dup = themes.saveTheme(tmp, { name: 'Неоновая ночь', base: 'dark', vars: CORE });
    assert.strictEqual(dup.theme.id, 'neonovaya-noch-2', 'коллизия slug — суффикс');
    assert.strictEqual(themes.listThemes(tmp).length, 2, 'listThemes — 2 темы');
    assert.strictEqual(themes.loadTheme(tmp, 'neonovaya-noch').name, 'Неоновая ночь 2');
    assert.strictEqual(themes.loadTheme(tmp, '../config'), null, 'path traversal в id отклоняется');
    assert.strictEqual(themes.deleteTheme(tmp, 'neonovaya-noch-2'), true);
    assert.strictEqual(themes.deleteTheme(tmp, 'neonovaya-noch-2'), false, 'повторное удаление — false');
    assert.strictEqual(themes.loadTheme(tmp, 'neonovaya-noch-2'), null);
    // чистим каталог для HTTP-части (удаляем оставшуюся тему)
    themes.deleteTheme(tmp, 'neonovaya-noch');
    assert.strictEqual(themes.listThemes(tmp).length, 0);

    // ===== 3. Unit: парсинг ответа ИИ =====
    const json = JSON.stringify({ name: 'ИИ-тема', base: 'dark', vars: VARS });
    const pFence = themes.parsePaletteReply('Вот тема:\n```json\n' + json + '\n```\nГотово.');
    assert.strictEqual(pFence.name, 'ИИ-тема', 'JSON из ```json``` блока');
    const pFencePlain = themes.parsePaletteReply('```\n' + json + '\n```');
    assert.strictEqual(pFencePlain.base, 'dark', 'JSON из ``` блока без языка');
    const pRaw = themes.parsePaletteReply('префикс ' + json + ' суффикс');
    assert.strictEqual(pRaw.vars['--acc'], '#ff2bd6', 'JSON вырезается из текста по скобкам');
    assert.throws(() => themes.parsePaletteReply('{"name":"x", "vars":{'), /JSON/, 'битый JSON — ошибка');
    assert.throws(() => themes.parsePaletteReply('[1,2,3]'), /JSON-объект/, 'массив — не объект');
    assert.throws(() => themes.parsePaletteReply('просто текст без json'), /JSON/, 'нет JSON — ошибка');
    const pal = themes.paletteFromReply('```json\n' + json + '\n```', 'неон');
    assert.strictEqual(pal.name, 'ИИ-тема');
    assert.strictEqual(Object.keys(pal.vars).length, 10);
    assert.throws(() => themes.paletteFromReply('{"name":"x","base":"dark","vars":{"--bg":"red"}}', 'p'), /hex/i, 'не-hex в ответе ИИ');
    assert.throws(() => themes.paletteFromReply('{"name":"x","base":"dark","vars":{"--zzz":"#ffffff"}}', 'p'), /whitelist|неизвестная/i, 'неизвестная переменная в ответе ИИ');
    // системный промпт требует строгий JSON, 8–12 переменных, hex
    assert.ok(/JSON/i.test(themes.PALETTE_SYSTEM_PROMPT), 'промпт просит JSON');
    assert.ok(/8.*12/.test(themes.PALETTE_SYSTEM_PROMPT), 'промпт просит 8–12 переменных');
    assert.ok(/hex/i.test(themes.PALETTE_SYSTEM_PROMPT), 'промпт просит hex');
    assert.ok(themes.PALETTE_SYSTEM_PROMPT.includes('--acc2'), 'промпт перечисляет whitelist');

    // ===== 4. HTTP: /api/themes CRUD =====
    let r = await req(port, 'GET', '/api/themes');
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual(r.json.themes, [], 'сначала каталог пуст');
    assert.ok(r.json.catalog.vars.includes('--bg'), 'каталог: whitelist переменных');
    assert.deepStrictEqual(r.json.catalog.bases, ['dark', 'light']);
    assert.ok(r.json.catalog.defaults.dark['--bg'] === '#14161a', 'каталог: дефолты dark');

    r = await req(port, 'POST', '/api/themes', { name: 'Тёплый пергамент', base: 'light', vars: Object.assign({}, CORE, { '--bg': '#f5ecd7', '--fg': '#3a2e1f' }) });
    assert.strictEqual(r.code, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual(r.json.theme.id, 'teplyy-pergament');
    assert.strictEqual(r.json.theme.base, 'light');
    const tid = r.json.theme.id;
    assert.strictEqual(Object.keys(r.json.theme.vars).length, 10, 'сохранены все 10 переменных');

    r = await req(port, 'GET', '/api/themes/' + tid);
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.name, 'Тёплый пергамент');
    assert.strictEqual(r.json.vars['--bg'], '#f5ecd7');
    assert.strictEqual((await req(port, 'GET', '/api/themes/nope')).code, 404);

    r = await req(port, 'GET', '/api/themes');
    assert.strictEqual(r.json.themes.length, 1);
    assert.strictEqual(r.json.themes[0].id, tid);

    // обновление по id
    r = await req(port, 'POST', '/api/themes', { id: tid, name: 'Тёплый пергамент v2', base: 'light', vars: Object.assign({}, CORE, { '--bg': '#f5ecd7', '--acc': '#c97b2b' }) });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.updated, true);
    assert.strictEqual(r.json.theme.name, 'Тёплый пергамент v2');

    // валидация через API — 400
    for (const body of [
      { name: 'x', base: 'dark', vars: Object.assign({}, CORE, { '--bg': 'blue' }) },
      { name: 'x', base: 'dark', vars: Object.assign({}, CORE, { '--hack': '#ffffff' }) },
      { name: 'x', base: 'neon', vars: CORE },
      { name: '', base: 'dark', vars: CORE },
      { name: 'x', base: 'dark', vars: { '--bg': '#000000' } }
    ]) {
      r = await req(port, 'POST', '/api/themes', body);
      assert.strictEqual(r.code, 400, 'невалидная тема -> 400: ' + JSON.stringify(body));
      assert.ok(r.json.error, 'текст ошибки в 400');
    }

    // ===== 5. config.theme.custom =====
    r = await req(port, 'POST', '/api/config', { theme: { custom: tid } });
    assert.strictEqual(r.code, 200);
    r = await req(port, 'GET', '/api/config');
    assert.strictEqual(r.json.theme.custom, tid, 'config.theme.custom сохранён');
    assert.strictEqual(r.json.theme.mode, 'dark', 'соседний mode не потерян');
    // патч mode не затирает custom (deepMerge)
    await req(port, 'POST', '/api/config', { theme: { mode: 'light' } });
    r = await req(port, 'GET', '/api/config');
    assert.strictEqual(r.json.theme.custom, tid, 'custom переживает патч mode');
    assert.strictEqual(r.json.theme.mode, 'light');

    // ===== 6. HTTP: ИИ-дизайнер /api/ai/palette (mock-движок) =====
    await req(port, 'POST', '/api/config', { engines: { openai: { url: 'http://mock.local/v1', apiKey: '***', model: 'mock-model' } } });
    // пустой промпт -> 400
    assert.strictEqual((await req(port, 'POST', '/api/ai/palette', {})).code, 400);
    assert.strictEqual((await req(port, 'POST', '/api/ai/palette', { prompt: '   ' })).code, 400);

    // 6.1 JSON в ```json``` -> сохраняется как тема
    engine.reply = 'Вот твоя палитра:\n```json\n' + JSON.stringify({ name: 'Неоновая ночь', base: 'dark', vars: VARS }) + '\n```\nУдачи!';
    engine.calls.length = 0;
    r = await req(port, 'POST', '/api/ai/palette', { prompt: 'неоновая ночь' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.ok, true, JSON.stringify(r.json));
    assert.strictEqual(r.json.saved, true);
    assert.strictEqual(r.json.theme.id, 'neonovaya-noch');
    assert.strictEqual(r.json.theme.vars['--acc'], '#ff2bd6');
    assert.strictEqual(engine.calls.length, 1, 'один запрос к движку');
    const callBody = JSON.parse(engine.calls[0].init.body);
    assert.strictEqual(callBody.messages[0].role, 'system');
    assert.ok(/JSON/i.test(callBody.messages[0].content), 'системный промпт ИИ-дизайнера (не чат-советник)');
    assert.ok(callBody.messages[0].content.includes('--card2'), 'в промпте whitelist переменных');
    assert.strictEqual(callBody.messages[1].content, 'неоновая ночь', 'промпт пользователя');
    assert.ok(callBody.temperature >= 0.5, 'температура для креатива');
    r = await req(port, 'GET', '/api/themes');
    assert.ok(r.json.themes.some(t => t.id === 'neonovaya-noch'), 'тема ИИ в каталоге');

    // 6.2 save:false + JSON в тексте без fence -> только превью, без записи
    engine.reply = 'Конечно! ' + JSON.stringify({ name: 'Лесной мох', base: 'dark', vars: Object.assign({}, VARS, { '--acc': '#5cff9c' }) }) + ' Наслаждайтесь.';
    const before = (await req(port, 'GET', '/api/themes')).json.themes.length;
    r = await req(port, 'POST', '/api/ai/palette', { prompt: 'лесной мох', save: false });
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual(r.json.saved, false);
    assert.strictEqual(r.json.palette.name, 'Лесной мох');
    assert.strictEqual(r.json.palette.vars['--acc'], '#5cff9c');
    assert.strictEqual((await req(port, 'GET', '/api/themes')).json.themes.length, before, 'save:false ничего не записал');
    // сохранение превью вручную через POST /api/themes
    r = await req(port, 'POST', '/api/themes', r.json.palette);
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.theme.id, 'lesnoy-moh');

    // 6.3 битый JSON -> ok:false + ошибка, тема не сохраняется
    engine.reply = '```json\n{"name": "Битая", "base": "dark", "vars": {"--bg": "#000000"\n```';
    const n3 = (await req(port, 'GET', '/api/themes')).json.themes.length;
    r = await req(port, 'POST', '/api/ai/palette', { prompt: 'битая' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.ok, false);
    assert.ok(/JSON/i.test(r.json.error), 'ошибка про JSON: ' + r.json.error);
    assert.strictEqual((await req(port, 'GET', '/api/themes')).json.themes.length, n3, 'битый JSON не сохранился');

    // 6.4 не-hex цвет в ответе -> ok:false
    engine.reply = '```json\n' + JSON.stringify({ name: 'Кривая', base: 'dark', vars: Object.assign({}, VARS, { '--acc': 'pink' }) }) + '\n```';
    r = await req(port, 'POST', '/api/ai/palette', { prompt: 'кривая' });
    assert.strictEqual(r.json.ok, false);
    assert.ok(/hex/i.test(r.json.error), 'ошибка про hex: ' + r.json.error);
    assert.strictEqual((await req(port, 'GET', '/api/themes')).json.themes.length, n3, 'не-hex не сохранился');

    // 6.5 ошибка движка (HTTP 500) -> ok:false, не 500
    engine.reply = '';
    engine.fail = { status: 500, body: 'mock down' };
    r = await req(port, 'POST', '/api/ai/palette', { prompt: 'что угодно' });
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.ok, false);
    assert.ok(/HTTP 500|mock down/.test(r.json.error), 'ошибка движка в ответе: ' + r.json.error);
    engine.fail = null;
    engine.reply = '```json\n' + JSON.stringify({ name: 'Фолбэк имени', base: 'light', vars: CORE }) + '\n```';
    r = await req(port, 'POST', '/api/ai/palette', { prompt: 'светлая' });
    assert.strictEqual(r.json.ok, true, 'после снятия ошибки движок снова работает');
    assert.strictEqual(r.json.theme.base, 'light');
    assert.strictEqual(Object.keys(r.json.theme.vars).length, 10, 'недостающие vars добираются дефолтами');

    // ===== 7. HTTP: DELETE =====
    r = await req(port, 'DELETE', '/api/themes/' + tid);
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.json.ok, true);
    assert.strictEqual((await req(port, 'GET', '/api/themes/' + tid)).code, 404);
    assert.strictEqual((await req(port, 'DELETE', '/api/themes/' + tid)).code, 404);
    r = await req(port, 'GET', '/api/themes');
    assert.ok(!r.json.themes.some(t => t.id === tid), 'удалённой темы нет в списке');
    // файл удалён с диска
    assert.ok(!fs.existsSync(path.join(tmp, 'data', 'themes', tid + '.json')));

    // ===== 8. Статика UI =====
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
    const idx = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');
    assert.ok(html.includes('Темы и ИИ-дизайнер'), 'карточка «Темы и ИИ-дизайнер» в index.html');
    for (const id of ['themeGallery', 'themeName', 'themeBase', 'themeBg', 'themeFg', 'themeAcc', 'themeAcc2',
      'btnThemeCreate', 'aiPalettePrompt', 'btnAiPalette', 'aiPalettePreview', 'btnAiPaletteSave']) {
      assert.ok(html.includes('id="' + id + '"'), 'в index.html нет элемента #' + id);
    }
    assert.ok(/id="themeBase"[\s\S]*?value="dark"[\s\S]*?value="light"/.test(html), 'в themeBase есть dark/light');
    assert.ok(/<input type="color" id="themeBg"/.test(html), 'color-инпут фона');
    assert.ok(js.includes('/api/themes'), 'app.js зовёт /api/themes');
    assert.ok(js.includes('/api/ai/palette'), 'app.js зовёт /api/ai/palette');
    assert.ok(js.includes('theme: { mode: base, accent: accent, custom: id }') || js.includes('body: JSON.stringify({ theme: { mode: t.mode, accent: t.accent, custom: \'\' } })'), 'app.js сохраняет theme.custom через POST /api/config');
    assert.ok(js.includes('applyCustomVars') && js.includes('setProperty'), 'app.js ставит inline-переменные на <html>');
    assert.ok(js.includes('THEME_VARS'), 'app.js знает whitelist переменных');
    assert.ok(js.includes("applyCustomTheme") && js.includes("'/api/themes/'"), 'app.js подставляет vars из /api/themes/:id');
    assert.ok(js.includes('themeCatalog'), 'app.js читает каталог из GET /api/themes');
    for (const cls of ['.theme-gallery', '.theme-card', '.theme-prev', '.theme-chip', '.ai-designer']) {
      assert.ok(css.includes(cls), 'в style.css нет ' + cls);
    }
    assert.ok(idx.includes('/api/themes') && idx.includes('/api/ai/palette'), 'роуты тем в server/index.js');

    console.log('themes.test.js: ok');
    app.server.close();
  } catch (e) {
    console.error(e);
    app.server.close();
    process.exit(1);
  }
});
