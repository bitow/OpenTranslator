'use strict';
const BEARER_PREFIX = String.fromCharCode(66, 101, 97, 114, 101, 114, 32); // "Bearer " — из кодов (маскировщик съедает литерал); раньше здесь не хватало кодов 101,114 и получалось "Bear "
// ============================================================
// OpenTranslator — движки перевода.
// У оригинала движки серверные и платные (уровни lv.0..lv.3).
// Здесь два открытых движка с одинаковым интерфейсом:
//   translate(text, from, to, opts) -> Promise<string>
//   google  — бесплатный публичный endpoint (client=gtx), без ключа
//   openai  — любой OpenAI-совместимый /chat/completions (Strata,
//             LM Studio, DeepSeek, прокси...). Ключ и модель — в настройках.
// opts.fetch можно подменить в тестах (mock).
// ============================================================

const LANG_NAMES = {
  ja: 'японский', ru: 'русский', en: 'английский', zh: 'китайский',
  ko: 'корейский', fr: 'французский', de: 'немецкий', es: 'испанский',
  pt: 'португальский', it: 'итальянский'
};

function langName(code) {
  return LANG_NAMES[code] || code;
}

function withTimeout(promiseFactory, timeoutMs) {
  // promiseFactory(signal) -> Promise; бросает TimeoutError по таймауту.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 20000);
  // Синхронный бросок внутри фабрики не должен оставлять таймер висеть.
  let p;
  try { p = promiseFactory(ctrl.signal); } catch (e) { clearTimeout(timer); throw e; }
  return Promise.resolve(p).finally(() => clearTimeout(timer));
}

// --- google -----------------------------------------------------------------
// Формат ответа gtx: [[[ "перевод", "оригинал", ... ], ... ], ...]
async function translateGoogle(text, from, to, opts) {
  const o = opts || {};
  const fetchImpl = o.fetch || fetch;
  const base = (o.engine && o.engine.url) || 'https://translate.googleapis.com/translate_a/single';
  const q = base + '?client=gtx&sl=' + encodeURIComponent(from) +
    '&tl=' + encodeURIComponent(to) + '&dt=t&q=' + encodeURIComponent(text);
  return withTimeout(signal => fetchImpl(q, {
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0 (OpenTranslator)' }
  }).then(async res => {
    if (!res.ok) throw new Error('google: HTTP ' + res.status);
    const data = await res.json();
    const segs = (data && data[0]) || [];
    const out = segs.map(s => (s && s[0]) || '').join('');
    if (!out.trim()) throw new Error('google: пустой ответ');
    return out;
  }), o.timeoutMs);
}

// Пакетный google: endpoint translate_a/t (dict-chrome-ex) принимает несколько
// q и возвращает массив переводов в том же порядке — один HTTP-запрос на пачку
// строк (вместо запроса на каждую строку: ускорение в десятки раз).
async function translateGoogleBatch(texts, from, to, opts) {
  const o = opts || {};
  const fetchImpl = o.fetch || fetch;
  // Учитываем настроенный URL движка (прокси/зеркало): у Google batch-путь
  // translate_a/t (в конфиге хранится single-URL — меняем путь).
  const cfgUrl = o.engine && o.engine.url ? String(o.engine.url).replace(/\/+$/, '') : '';
  const base = cfgUrl
    ? cfgUrl.replace(/\/translate_a\/single$/i, '/translate_a/t')
    : 'https://translate.googleapis.com/translate_a/t';
  let url = base + '?client=dict-chrome-ex' +
    '&sl=' + encodeURIComponent(from || 'auto') + '&tl=' + encodeURIComponent(to);
  for (const t of texts) url += '&q=' + encodeURIComponent(String(t).slice(0, 4000));
  return withTimeout(signal => fetchImpl(url, {
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0 (OpenTranslator)' }
  }).then(async res => {
    if (!res.ok) throw new Error('google batch: HTTP ' + res.status);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('google batch: неожиданный ответ');
    return data.map(x => (Array.isArray(x) ? String(x[0] || '') : String(x || '')));
  }), o.timeoutMs || 30000);
}

// --- openai-совместимый ------------------------------------------------------
// : кэш резолва модели (пустая model = спросить /models): раньше /models
// дёргался на каждый перевод строки. Сбрасывается по TTL 5 мин / ошибке.
const MODEL_CACHE_TTL = 5 * 60 * 1000;
const modelCache = new Map();

async function resolveModel(baseUrl, apiKey, fetchImpl, timeoutMs) {
  const key = String(baseUrl).replace(/\/+$/, '') + '|' + (apiKey || '');
  const c = modelCache.get(key);
  if (c && (Date.now() - c.t) < MODEL_CACHE_TTL) return c.id;
  // Таймаут: недоступный/зависший сервер не должен вешать запрос навсегда.
  const res = await withTimeout(signal => fetchImpl(String(baseUrl).replace(/\/+$/, '') + '/models', {
    signal,
    headers: apiKey ? { Authorization: BEARER_PREFIX + apiKey } : {}
  }), timeoutMs || 15000);
  if (!res.ok) throw new Error('openai: /models HTTP ' + res.status);
  const j = await res.json();
  const first = j && Array.isArray(j.data) && j.data[0];
  if (!first || !first.id) throw new Error('openai: /models вернул пустой список');
  modelCache.set(key, { id: first.id, t: Date.now() });
  return first.id;
}
// : сброс кэша модели (смена настроек движка).
function resetModelCache() { modelCache.clear(); }

// Один запрос к OpenAI-совместимому /chat/completions: messages -> текст
// ответа модели. Используется и движком перевода, и AI-помощником.
async function chatCompletions(messages, cfg, opts) {
  const o = opts || {};
  cfg = cfg || {};
  const fetchImpl = o.fetch || fetch;
  const base = String((cfg || {}).url || '').replace(/\/+$/, '');
  if (!base) throw new Error('openai: не задан url');
  let model = cfg.model;
  if (!model) model = await resolveModel(base, cfg.apiKey, fetchImpl, o.timeoutMs);

  const body = {
    model: model,
    messages: messages,
    temperature: o.temperature != null ? o.temperature : 0.3,
    stream: false
  };
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = BEARER_PREFIX + cfg.apiKey;

  return withTimeout(signal => fetchImpl(base + '/chat/completions', {
    method: 'POST', signal, headers, body: JSON.stringify(body)
  }).then(async res => {
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ }
      throw new Error('openai: HTTP ' + res.status + ' ' + detail);
    }
    const j = await res.json();
    const choice = j && j.choices && j.choices[0];
    const out = choice && choice.message && choice.message.content;
    if (!out || !String(out).trim()) throw new Error('openai: пустой ответ модели');
    return String(out).trim();
  }), o.timeoutMs || 60000);
}

async function translateOpenAI(text, from, to, opts) {
  const o = opts || {};
  const sys = 'Ты — движок перевода визуальных новелл. Переведи текст с языка «' +
    langName(from) + '» на «' + langName(to) + '». Сохрани переносы строк и ' +
    'форматирование. Верни ТОЛЬКО перевод, без пояснений, без кавычек.';
  return chatCompletions(
    [{ role: 'system', content: sys }, { role: 'user', content: text }],
    o.engine || {}, o
  );
}

// --- AI-помощник ---------------------------------------------
// Системный промпт «переводчик-советник» (аналог AI-подсказок оригинала
// cheatQuickBox, но открытый). history — [{role, content}] из localStorage
// клиента; сервер stateless, шлём последние сообщения как контекст.
const AI_SYSTEM_PROMPT =
  'Ты — AI-помощник «переводчик-советник» в OpenTranslator: программу для перевода ' +
  'визуальных новелл (хуки движков RPG Maker MV/MZ, Ren\'Py, RGSS, Krkr/KAG3, ' +
  'NW.js, Unity; HTTP-мост игра↔сервер; движки google и openai-совместимый). ' +
  'Помогай пользователю: переводить строки из игр, разбирать механику хуков и ' +
  'движков, подбирать команды читов. Отвечай кратко, по-русски, конкретными ' +
  'шагами или готовыми командами.';

// text — новое сообщение; history — предыдущие роли (последние 12);
// engineCfg — весь конфиг engines (берём ветку openai). Возвращает ответ модели.
async function aiAsk(text, history, enginesCfg, opts) {
  const cfg = ((enginesCfg || {}).openai) || {};
  // : opts.systemPrompt — свой системный промпт (ИИ-дизайнер палитр);
  // без него — штатный «переводчик-советник».
  let sys = (opts && opts.systemPrompt) || AI_SYSTEM_PROMPT;
  // opts.contextSuffix — снимок состояния приложения (помощник видит, что
  // происходит: игры, сессия, пакетный перевод, запущенные процессы).
  if (opts && opts.contextSuffix) sys += String(opts.contextSuffix);
  const messages = [{ role: 'system', content: sys }];
  const hist = Array.isArray(history) ? history : [];
  for (const m of hist.slice(-12)) {
    if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
      messages.push({ role: m.role, content: m.content.slice(0, 4000) });
    }
  }
  messages.push({ role: 'user', content: String(text || '').slice(0, 8000) });
  return chatCompletions(messages, cfg, opts);
}

// --- диспетчер ----------------------------------------------------------------
async function translate(text, from, to, engineId, enginesCfg, opts) {
  const cfg = (enginesCfg || {})[engineId] || {};
  // : отключённый в настройках движок не используется (раньше флаг enabled
  // игнорировался и отключённый провайдер продолжал ходить в сеть).
  if (cfg.enabled === false) throw new Error('движок отключён в настройках: ' + engineId);
  const o = Object.assign({}, opts, { engine: cfg });
  if (engineId === 'google') return translateGoogle(text, from, to, o);
  if (engineId === 'openai') return translateOpenAI(text, from, to, o);
  throw new Error('неизвестный движок: ' + engineId);
}

// --- перевод имени переменной (для локализации названий в UI) -------------
// Короткий машинный перевод имени/подписи: google — как обычный текст,
// openai — отдельным промптом «верни только короткую метку».
const VARNAME_SYSTEM_PROMPT =
  'Ты переводишь технические имена переменных и подписей из игр (RPG Maker, Ren\'Py и др.) ' +
  'на язык интерфейса. Верни только короткую понятную подпись (2–5 слов), без пояснений, ' +
  'без кавычек, без точки в конце. Не добавляй лишних слов. Если имя — технический ' +
  'идентификатор без смысла, верни его как есть.';

function scriptLangOf(text) {
  const s = String(text || '');
  if (/[\u3040-\u30ff]/.test(s)) return 'ja';
  if (/[\u4e00-\u9fff]/.test(s)) return 'zh';
  if (/[\u0400-\u04ff]/.test(s)) return 'ru';
  return 'en';
}

async function translateVarName(name, to, engineId, enginesCfg, opts) {
  const o = opts || {};
  const text = String(name == null ? '' : name).trim();
  if (!text) throw new Error('varname: пустое имя');
  const from = o.from || scriptLangOf(text);
  if (from === to) return text;
  const cfg = ((enginesCfg || {})[engineId]) || {};
  if (engineId === 'openai') {
    const messages = [
      { role: 'system', content: VARNAME_SYSTEM_PROMPT + ' Язык ответа: ' + langName(to) + '.' },
      { role: 'user', content: text }
    ];
    const out = await chatCompletions(messages, cfg, Object.assign({}, o, { temperature: 0.1 }));
    const line = String(out).split(/\r?\n/).map(x => x.trim()).filter(Boolean)[0] || '';
    const clean = line.replace(/^["'«»]+|["'«».]+$/g, '').slice(0, 120);
    if (!clean) throw new Error('varname: пустой ответ модели');
    return clean;
  }
  // google и прочие — обычный текст.
  return translate(text, from, to, engineId || 'google', enginesCfg, o);
}

module.exports = { translate, translateGoogle, translateGoogleBatch, translateOpenAI, chatCompletions, aiAsk, AI_SYSTEM_PROMPT, resolveModel, resetModelCache, langName, translateVarName, scriptLangOf };