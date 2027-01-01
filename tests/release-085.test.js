'use strict';
// ============================================================
// Регрессионные тесты исправлений 0.85 (найдены аудитом):
//   1) MV-снимок отдаёт god/autosave/params/states/skills;
//   2) map.tp/map.tpEvent учитывают mapId (выбор карты в списке);
//   3) RGSS: 'error: ...' и 'not supported' из хука -> ok:false на API;
//   4) EvalMvQueue: протухшие команды (TTL) не забивают очередь;
//   5) движок с enabled:false не используется;
//   6) кэш резолва модели (/models не дёргается на каждый запрос);
//   7) дедупликация одновременных одинаковых запросов перевода;
//   8) /api/cheats/apply: пресет чужого движка -> 400.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const ROOT = path.join(__dirname, '..');
const cheatmv = require('../server/cheatmv');
const enginesLib = require('../server/engines');
const { EvalMvQueue } = require('../server/evalmv');
const { createApp } = require('../server/index');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-r085-'));

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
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

(async () => {
  // 1. Снимок MV: новые поля.
  {
    const code = cheatmv.snapshotCode();
    for (const mk of ['out.god =', 'out.autosave =', 'params: params', 'states: states', 'skills: skills', "actor.skills()", '$dataStates']) {
      assert.ok(code.includes(mk), 'snapshotCode: нет ' + mk);
    }
    // 2. mapId в actCode.
    assert.ok(cheatmv.actCode('map.tp', { x: 1, y: 2, mapId: 3 }).includes('A.mapId'), 'map.tp: A.mapId');
    assert.ok(cheatmv.actCode('map.tpEvent', { id: 1, mapId: 3 }).includes('A.mapId'), 'map.tpEvent: A.mapId');
  }

  // 4. EvalMvQueue TTL.
  {
    const q = new EvalMvQueue({ ttlMs: 40, maxQueue: 3 });
    q.enqueue('C:\\g\\a.exe', 'old1');
    q.enqueue('C:\\g\\a.exe', 'old2');
    await new Promise(r => setTimeout(r, 80));
    const e = q.enqueue('C:\\g\\a.exe', 'new1'); // старые протухли -> очередь не переполнена
    assert.ok(e && e.id, 'ttl: enqueue после протухания');
    assert.strictEqual(q.pendingCount('C:\\g\\a.exe').queued, 1, 'ttl: в очереди только свежая команда');
    assert.strictEqual(q.poll('C:\\g\\a.exe')[0].code, 'new1');
    assert.strictEqual(require('../server/evalmv').DEFAULTS.ttlMs, 60000, 'ttl по умолчанию');
  }

  // 5. Отключённый движок.
  await assert.rejects(
    enginesLib.translate('x', 'en', 'ru', 'google', { google: { enabled: false, url: 'https://x' } }, { fetch: async () => ({ ok: true, json: async () => [[['a', 'x']]] }) }),
    /отключён/,
    'enabled:false -> ошибка'
  );

  // 6. Кэш резолва модели: /models вызывается один раз на url|key.
  {
    enginesLib.resetModelCache();
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(String(url));
      if (String(url).endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'cached-model' }] }) };
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    };
    await enginesLib.translateOpenAI('a', 'en', 'ru', { engine: { url: 'http://cached.test/v1', model: '' }, fetch: fetchImpl });
    await enginesLib.translateOpenAI('b', 'en', 'ru', { engine: { url: 'http://cached.test/v1', model: '' }, fetch: fetchImpl });
    assert.strictEqual(urls.filter(u => u.endsWith('/models')).length, 1, '/models вызван один раз (кэш модели)');
    assert.strictEqual(urls.filter(u => u.includes('/chat/completions')).length, 2, 'оба перевода ушли в чат');
  }

  // 7-8 + 3: HTTP-интеграция.
  const rgssDir = path.join(tmp, 'RgssGame');
  fs.mkdirSync(path.join(rgssDir, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(rgssDir, 'Data', 'Scripts.rvdata2'), 'ruby');
  const rgssExe = path.join(rgssDir, 'Game.exe');
  fs.writeFileSync(rgssExe, 'exe');
  const mvDir = path.join(tmp, 'MvGame');
  fs.mkdirSync(path.join(mvDir, 'www', 'js'), { recursive: true });
  fs.writeFileSync(path.join(mvDir, 'www', 'js', 'rpg_objects.js'), '//mv');
  fs.writeFileSync(path.join(mvDir, 'www', 'index.html'), '<html></html>');
  const mvExe = path.join(mvDir, 'Game.exe');
  fs.writeFileSync(mvExe, 'exe');

  let fetchCalls = 0;
  let rgssMode = 'error';
  const app = createApp({
    configFile: path.join(tmp, 'config.json'),
    libraryFile: path.join(tmp, 'library.json'),
    trsDir: path.join(tmp, 'trs'),
    glossaryDir: path.join(tmp, 'glossary'),
    cheatsDir: path.join(tmp, 'cheats'),
    varlocDir: path.join(tmp, 'varloc'),
    publicDir: path.join(ROOT, 'public'),
    fetchImpl: async () => {
      fetchCalls++;
      await new Promise(r => setTimeout(r, 60));
      return { ok: true, status: 200, json: async () => [[['Переведено', 'text']]] };
    }
  });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  const port = app.server.address().port;

  let stop = false;
  const hookLoop = (async () => {
    while (!stop) {
      try {
        const r = await req(port, 'GET', '/api/game/commands?gameExe=' + encodeURIComponent(rgssExe));
        for (const c of ((r.json && r.json.commands) || [])) {
          const res = rgssMode === 'error' ? 'error: NoMethodError: boom' : 'lock.apply: not supported в RGSS-хуке';
          await req(port, 'POST', '/api/game/commands/result', { id: c.id, ok: true, result: res });
        }
      } catch (e) { /* noop */ }
      await new Promise(r => setTimeout(r, 30));
    }
  })();

  try {
    // 3. RGSS-ошибка из хука -> ok:false.
    let r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: rgssExe, act: 'switch.set', id: 1, v: true });
    assert.strictEqual(r.json.ok, false, 'RGSS error:... -> ok:false');
    assert.ok(String(r.json.error).includes('error:'), 'текст ошибки от хука');
    rgssMode = 'notsupported';
    r = await req(port, 'POST', '/api/cheat/act', { confirm: true,  gameExe: rgssExe, act: 'lock.apply', kind: 'switches', values: {} });
    assert.strictEqual(r.json.ok, false, 'RGSS not supported -> ok:false');
    // История фиксирует неуспешные действия как ok:false.
    r = await req(port, 'GET', '/api/cheat/history?gameExe=' + encodeURIComponent(rgssExe));
    assert.ok(r.json.entries.length >= 2 && r.json.entries.every(e => e.ok === false), 'неуспешные действия в истории с ok:false');

    // 8. Пресет чужого движка -> 400.
    r = await req(port, 'POST', '/api/cheats/apply', { confirm: true,  gameExe: rgssExe, preset: 'mv-gold' });
    assert.strictEqual(r.code, 400, 'MV-пресет для RGSS-игры отклонён');
    assert.ok(/не подходит/.test(r.json.error || ''));
    r = await req(port, 'POST', '/api/cheats/apply', { confirm: true,  gameExe: rgssExe, preset: 'rgss-gold' });
    assert.strictEqual(r.code, 200, 'RGSS-пресет принимается');

    // 7. Дедупликация одновременных одинаковых запросов.
    fetchCalls = 0;
    const [a, b] = await Promise.all([
      req(port, 'POST', '/api/game/translate', { text: 'Одновременный запрос', gameExe: mvExe, from: 'ru', to: 'en' }),
      req(port, 'POST', '/api/game/translate', { text: 'Одновременный запрос', gameExe: mvExe, from: 'ru', to: 'en' })
    ]);
    assert.strictEqual(a.json.translated, 'Переведено');
    assert.strictEqual(b.json.translated, 'Переведено');
    assert.strictEqual(fetchCalls, 1, 'два одинаковых одновременных запроса = один запрос к движку');
  } finally {
    stop = true;
    try { await hookLoop; } catch (e) { /* noop */ }
    await new Promise(res => app.server.close(res));
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
  console.log('release-085.test.js: ok');
})().catch(e => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* noop */ }
  console.error(e && e.stack || e);
  process.exit(1);
});
