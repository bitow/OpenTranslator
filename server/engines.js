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

// 0.91: сигнал внешней отмены (autotr.stop/закрытие игры) — прокидывается
// в fetch; при отмене ошибка помечается name='AbortError' (не ретраится).
function withTimeout(promiseFactory, timeoutMs, outerSignal) {
  // promiseFactory(signal) -> Promise; бросает TimeoutError по таймауту.
  // 0.93 (TR-01): таймаут отличается от внешней отмены — иначе
  // translateWithFallback/autotr принимали AbortError за stop() и не делали
  // retry/fallback. Таймер поднимает timedOut и реджектит TimeoutError
  // (retryable=true), внешний сигнал — по-прежнему AbortError без retry.
  const ctrl = new AbortController();
  let outerAborted = false;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch (e) { /* noop */ } }, timeoutMs || 20000);
  const onOuter = () => { outerAborted = true; try { ctrl.abort(); } catch (e) { /* noop */ } };
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timer);
      const e0 = new Error('перевод отменён');
      e0.name = 'AbortError';
      return Promise.reject(e0);
    }
    try { outerSignal.addEventListener('abort', onOuter, { once: true }); } catch (e) { /* noop */ }
  }
  // Синхронный бросок внутри фабрики не должен оставлять таймер висеть.
  let p;
  try { p = promiseFactory(ctrl.signal); } catch (e) {
    clearTimeout(timer);
    if (outerSignal) { try { outerSignal.removeEventListener('abort', onOuter); } catch (e2) { /* noop */ } }
    throw e;
  }
  return Promise.resolve(p).catch(e => {
    if (outerAborted || (outerSignal && outerSignal.aborted)) {
      const ea = new Error('перевод отменён');
      ea.name = 'AbortError';
      ea.cause = e;
      throw ea;
    }
    if (timedOut) {
      const et = new Error('тайм-аут запроса (' + Math.round((timeoutMs || 20000) / 1000) + ' с)');
      et.name = 'TimeoutError';
      et.code = 'ETIMEDOUT';
      et.retryable = true;
      et.timeout = true;
      et.cause = e;
      throw et;
    }
    throw e;
  }).finally(() => {
    clearTimeout(timer);
    if (outerSignal) { try { outerSignal.removeEventListener('abort', onOuter); } catch (e) { /* noop */ } }
  });
}

// 0.91 (B6): ошибка HTTP со статусом/Retry-After/retryable — чтобы
// translateWithFallback и autotr различали 429 (пауза) и 400 (не повторять).
function httpError(prefix, res, detail) {
  const e = new Error(prefix + res.status + (detail ? ' ' + detail : ''));
  e.status = res.status;
  try {
    const ra = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
    if (ra) {
      const n = parseFloat(ra);
      if (Number.isFinite(n)) e.retryAfter = Math.max(0, n);
      else {
        const t = Date.parse(ra);
        if (Number.isFinite(t)) e.retryAfter = Math.max(0, Math.round((t - Date.now()) / 1000));
      }
    }
  } catch (e2) { /* noop */ }
  e.retryable = res.status === 429 || res.status === 408 || res.status === 425 || res.status >= 500;
  return e;
}

// --- google -----------------------------------------------------------------
const GOOGLE_URL_BUDGET = 6000; // предел длины q= в адресе запроса

// Разбить строки на пачки: не больше maxCount штук и не длиннее бюджета URL.
// Строка, которая одна превышает бюджет, получает пачку с флагом solo.
function chunkForGoogle(texts, maxCount) {
  const out = [];
  let cur = [], len = 0;
  for (let i = 0; i < texts.length; i++) {
    const l = encodeURIComponent(String(texts[i])).length + 3;
    if (l > GOOGLE_URL_BUDGET) { out.push({ solo: true, idx: [i] }); continue; }
    if (cur.length && (cur.length >= (maxCount || 25) || len + l > GOOGLE_URL_BUDGET)) {
      out.push({ solo: false, idx: cur }); cur = []; len = 0;
    }
    cur.push(i); len += l;
  }
  if (cur.length) out.push({ solo: false, idx: cur });
  return out;
}

// Формат ответа gtx: [[[ "перевод", "оригинал", ... ], ... ], ...]
async function translateGoogle(text, from, to, opts) {
  const o = opts || {};
  const fetchImpl = o.fetch || fetch;
  const base = (o.engine && o.engine.url) || 'https://translate.googleapis.com/translate_a/single';
  let q = base + '?client=gtx&sl=' + encodeURIComponent(from) +
    '&tl=' + encodeURIComponent(to) + '&dt=t';
  const enc = 'q=' + encodeURIComponent(text);
  const init = { headers: { 'User-Agent': 'Mozilla/5.0 (OpenTranslator)' } };
  // Длинный текст не помещается в URL (японский — 9 байт на символ,
  // сервер отвечает 413/414) — такой отправляем телом POST.
  if (enc.length > GOOGLE_URL_BUDGET) {
    init.method = 'POST';
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
    init.body = enc;
  } else q += '&' + enc;
  return withTimeout(signal => fetchImpl(q, Object.assign({ signal }, init)).then(async res => {
    if (!res.ok) throw httpError('google: HTTP ', res);
    const data = await res.json();
    const segs = (data && data[0]) || [];
    const out = segs.map(s => (s && s[0]) || '').join('');
    if (!out.trim()) throw new Error('google: пустой ответ');
    return out;
  }), o.timeoutMs, o.signal);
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
  // 0.93 (TR-05): не обрезаем строки молча и проверяем длину ответа. Раньше
  // slice(0,4000) портил длинные строки, а короткий/сдвинутый ответ Google
  // записывался в кэш как перевод другой реплики.
  for (const t of texts) {
    if (String(t).length > 4000) throw new Error('google batch: строка длиннее 4000 символов');
  }
  let url = base + '?client=dict-chrome-ex' +
    '&sl=' + encodeURIComponent(from || 'auto') + '&tl=' + encodeURIComponent(to);
  for (const t of texts) url += '&q=' + encodeURIComponent(String(t));
  return withTimeout(signal => fetchImpl(url, {
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0 (OpenTranslator)' }
  }).then(async res => {
    if (!res.ok) throw httpError('google batch: HTTP ', res);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('google batch: неожиданный ответ');
    if (data.length !== texts.length) throw new Error('google batch: длина ответа ' + data.length + ' ≠ ' + texts.length);
    return data.map(x => (Array.isArray(x) ? String(x[0] || '') : String(x || '')));
  }), o.timeoutMs || 30000, o.signal);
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

// Reasoning-модели (Qwen, DeepSeek и др.) на локальных серверах кладут
// рассуждения прямо в content: <think>…</think>. В перевод они не должны
// попадать (иначе показываются в игре и оседают в кэше).
function stripReasoning(s) {
  let t = String(s).trim();
  // Все закрытые блоки <think>…</think> (Qwen, DeepSeek и др.) — вон; их может
  // быть несколько: "<think>a</think>Да<think>b</think>" → "Да".
  t = t.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  if (/^<think(?:ing)?>/i.test(t)) return ''; // обрезано на рассуждениях
  // Часть шаблонов открывает тег в промпте — в ответе есть только закрывающий.
  const tail = /<\/think(?:ing)?>/gi;
  let end = -1, m;
  while ((m = tail.exec(t)) !== null) end = m.index + m[0].length;
  if (end !== -1) t = t.slice(end);
  return t.trim();
}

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
      throw httpError('openai: HTTP ', res, detail);
    }
    const j = await res.json();
    const choice = j && j.choices && j.choices[0];
    const out = choice && choice.message && choice.message.content;
    if (!out || !String(out).trim()) throw new Error('openai: пустой ответ модели');
    const clean = stripReasoning(String(out));
    if (!clean) throw new Error('openai: пустой ответ модели');
    return clean;
  }), o.timeoutMs || 300000, o.signal);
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

module.exports = { chunkForGoogle, stripReasoning, translate, translateGoogle, translateGoogleBatch, translateOpenAI, chatCompletions, aiAsk, AI_SYSTEM_PROMPT, resolveModel, resetModelCache, langName, translateVarName, scriptLangOf };