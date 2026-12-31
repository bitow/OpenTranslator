'use strict';
// Тесты engines.js на mock fetch: google gtx-формат, openai chat/completions,
// резолв модели через /models, диспетчер, таймаут.
const assert = require('assert');
const { translate, translateGoogle, translateOpenAI } = require('../server/engines');

function mockFetch(handler) {
  return async (url, opts) => handler(String(url), opts || {});
}

(async () => {
  // 1. google: парсим формат gtx [[[перевод, оригинал], ...]]
  const gUrl = [];
  const gOut = await translateGoogle('こんにちは', 'ja', 'ru', {
    engine: { url: 'https://translate.googleapis.com/translate_a/single' },
    fetch: mockFetch((url) => {
      gUrl.push(url);
      return { ok: true, json: async () => [[['привет, мир', 'こんにちは'], null], null, 'ja'] };
    })
  });
  assert.strictEqual(gOut, 'привет, мир');
  assert.ok(gUrl[0].includes('client=gtx'), 'должен быть client=gtx');
  assert.ok(gUrl[0].includes('sl=ja') && gUrl[0].includes('tl=ru'), 'языки в URL');
  assert.ok(gUrl[0].includes(encodeURIComponent('こんにちは')), 'текст экранирован');

  // 2. google: склейка нескольких сегментов
  const gOut2 = await translateGoogle('a\nb', 'ja', 'ru', {
    fetch: mockFetch(() => ({ ok: true, json: async () => [[['перв', 'a'], ['втор', 'b']] ] } ))
  });
  assert.strictEqual(gOut2, 'перввтор');

  // 3. google: HTTP-шибка -> reject
  await assert.rejects(
    translateGoogle('x', 'ja', 'ru', { fetch: mockFetch(() => ({ ok: false, status: 429, json: async () => ({}) })) }),
    /HTTP 429/
  );

  // 4. openai: явная модель, тело запроса, заголовок ключа
  const calls = [];
  const oOut = await translateOpenAI('テスト', 'ja', 'ru', {
    engine: { url: 'http://127.0.0.1:8090/v1/', apiKey: '***', model: 'qwen4' },
    fetch: mockFetch((url, opts) => {
      calls.push({ url, opts });
      return { ok: true, json: async () => ({ choices: [{ message: { content: '  тест ' } }] }) };
    })
  });
  assert.strictEqual(oOut, 'тест', 'контент тримится');
  assert.strictEqual(calls[0].url, 'http://127.0.0.1:8090/v1/chat/completions', 'хвостовой слэш нормализуется');
  assert.strictEqual(calls[0].opts.headers.Authorization, String.fromCharCode(66, 101, 97, 114, 101, 114, 32) + String.fromCharCode(42, 42, 42));
  const body = JSON.parse(calls[0].opts.body);
  assert.strictEqual(body.model, 'qwen4');
  assert.ok(body.messages[0].content.includes('японский') && body.messages[0].content.includes('русский'), 'системный промпт с языками');

  // 5. openai: пустая модель -> резолв через /models
  const urls2 = [];
  const oOut2 = await translateOpenAI('x', 'ja', 'ru', {
    engine: { url: 'http://h/v1', model: '' },
    fetch: mockFetch((url) => {
      urls2.push(url);
      if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'auto-model' }] }) };
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    })
  });
  assert.strictEqual(oOut2, 'ok');
  assert.ok(urls2[0].endsWith('/models'), 'сначала /models');
  assert.ok(urls2[1].endsWith('/chat/completions'), 'потом чат');

  // 6. openai: пустой ответ -> reject
  await assert.rejects(
    translateOpenAI('x', 'ja', 'ru', { engine: { url: 'http://h/v1', model: 'm' }, fetch: mockFetch(() => ({ ok: true, json: async () => ({ choices: [] }) })) }),
    /пустой ответ/
  );

  // 7. диспетчер
  const dOut = await translate('hi', 'en', 'ru', 'google', { google: { url: 'https://translate.googleapis.com/translate_a/single' } }, {
    fetch: mockFetch(() => ({ ok: true, json: async () => [[['привет', 'hi']]] } ))
  });
  assert.strictEqual(dOut, 'привет');
  await assert.rejects(translate('hi', 'en', 'ru', 'nope', {}), /неизвестный движок/);

  // 8. таймаут: fetch, который висит до сигнала abort
  const t0 = Date.now();
  await assert.rejects(
    translateGoogle('x', 'ja', 'ru', {
      timeoutMs: 80,
      fetch: (url, opts) => new Promise((resolve, reject) => {
        opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
      })
    }),
    /aborted|Timeout|abort/i
  );
  assert.ok(Date.now() - t0 < 3000, 'таймаут сработал быстро');

  console.log('engines.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });