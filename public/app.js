'use strict';
// OpenTranslator — логика UI. Ванильный JS, без зависимостей.

const $ = sel => document.querySelector(sel);
const $$ = sel => Array.from(document.querySelectorAll(sel));

const LANGS = [
  ['ja', 'японский'], ['ru', 'русский'], ['en', 'английский'], ['zh', 'китайский'],
  ['ko', 'корейский'], ['fr', 'французский'], ['de', 'немецкий'], ['es', 'испанский']
];

let CFG = null;          // последний снимок /api/config
let pollTimer = null;    // интервал опроса сессии
// : выбранная игра в Библиотеке (клик по строке) — к ней привязаны
// кнопки «Импорт документа»/«Экспорт» на вкладке «Перевод».
let selectedGame = null; // { id, name, exe } или null
let lastLaunchedExe = ''; // 0.89: exe последней запущенной игры — кнопки автоперевода работают и без выбора строки
let libGames = [];       // кэш списка игр (нужен для выбора строки)

// ---------- утилиты ----------
// ---------- Тосты и skeleton/empty-state ----------
// Перевод строки через словарь i18n (для серверных сообщений и тостов).
function tr(s2) {
  try { return (window.I18N && window.I18N.t) ? window.I18N.t(String(s2)) : String(s2); }
  catch (e) { return String(s2); }
}

// ---------- : локализация названий игровых переменных ----------
// Подписи для интерфейса на языке UI (I18N.lang). Оригинальные имена,
// ID и значения не меняются: map хранит только отображение
// (orig -> { label, desc, src, doubtful }). Словарь — офлайн на сервере
// (/api/varloc/batch), неизвестные имена переводятся фоном через движок.
const OTLoc = {
  exe: '',
  lang: '',
  map: {},
  mapStr: '',
  pending: 0,
  asked: new Set(),
  inflight: false,
  pollTimer: null,
  listeners: [],
  uiLang() {
    try { if (window.I18N && window.I18N.lang) return String(window.I18N.lang); } catch (e) { /* нет i18n */ }
    try { if (typeof CFG !== 'undefined' && CFG && CFG.uiLang) return String(CFG.uiLang); } catch (e) { /* нет CFG */ }
    return 'ru';
  },
  resetFor(exe) {
    const l = this.uiLang();
    this.exe = String(exe || '');
    this.lang = l;
    this.map = {};
    this.mapStr = '';
    this.pending = 0;
    this.asked = new Set();
    this.inflight = false;
  },
  entry(name) { return name ? (this.map[String(name)] || null) : null; },
  // Текст подписи: локализованное имя; при сомнительном переводе — рядом оригинал.
  label(name) {
    const n = String(name == null ? '' : name);
    if (!n) return '';
    const e = this.entry(n);
    if (!e || !e.label) return n;
    const l = String(e.label);
    if (l === n) return n;
    return e.doubtful ? (l + ' (' + n + ')') : l;
  },
  // Подсказка: оригинал, перевод, источник.
  title(name) {
    const n = String(name == null ? '' : name);
    const e = this.entry(n);
    if (!e || !e.label) return n;
    const src = e.src === 'user' ? tr('правка пользователя') : (e.src === 'auto' ? tr('машинный перевод') : tr('словарь'));
    return n + ' → ' + e.label + (e.desc ? ' · ' + e.desc : '') + ' · ' + src;
  },
  onChange(fn) { if (typeof fn === 'function') this.listeners.push(fn); },
  _apply(entries) {
    if (!entries || typeof entries !== 'object') return false;
    const next = Object.assign({}, this.map, entries);
    const s = JSON.stringify(next);
    if (s === this.mapStr) return false;
    this.map = next;
    this.mapStr = s;
    return true;
  },
  _notify() { for (const fn of this.listeners) { try { fn(); } catch (e) { /* noop */ } } },
  async load(exe, lang) {
    exe = String(exe || ''); lang = String(lang || this.uiLang());
    if (this.exe !== exe || this.lang !== lang) this.resetFor(exe);
    try {
      const r = await api('/api/varloc?gameExe=' + encodeURIComponent(exe) + '&lang=' + encodeURIComponent(lang));
      if (this.exe !== exe || this.lang !== lang) return false;
      const changed = this._apply(r && r.entries);
      this.pending = Number((r && r.pending) || 0);
      if (changed) this._notify();
      if (this.pending > 0) this._schedulePoll();
      return changed;
    } catch (e) { return false; }
  },
  _schedulePoll() {
    if (this.pollTimer) return;
    const exe = this.exe, lang = this.lang;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (this.exe === exe && this.lang === lang) this.load(exe, lang);
    }, 1800);
  },
  // Отправить на сервер новые имена (словарь + фон). names: [{name, kind, id}] или строки.
  async ensure(exe, names, opts) {
    exe = String(exe || ''); const lang = this.uiLang();
    if (this.exe !== exe || this.lang !== lang) this.resetFor(exe);
    if (!exe) return false;
    const o = opts || {};
    const list = [];
    const seen = new Set();
    for (const it of (Array.isArray(names) ? names : [])) {
      const n = typeof it === 'string' ? it : (it && it.name != null ? String(it.name) : '');
      const clean = n.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      if (this.asked.has(clean)) continue;
      list.push({ name: clean, kind: String((it && it.kind) || ''), id: (it && it.id != null) ? it.id : undefined });
      if (list.length >= 3000) break;
    }
    if (this.pending > 0) this._schedulePoll();
    if (!list.length || this.inflight) return false;
    this.inflight = true;
    for (const x of list) this.asked.add(x.name);
    const unmark = () => { for (const x of list) this.asked.delete(x.name); };
    try {
      const r = await api('/api/varloc/batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: exe, lang: lang, engine: o.engine || (typeof CFG !== 'undefined' && CFG ? CFG.engine : '') || 'google', names: list, auto: o.auto !== false })
      });
      if (this.exe !== exe || this.lang !== lang) return false;
      if (!r || r.ok === false) { unmark(); return false; }
      const changed = this._apply(r && r.entries);
      this.pending = Number((r && r.pending) || 0);
      if (changed) this._notify();
      if (this.pending > 0) this._schedulePoll();
      return changed;
    } catch (e) {
      // Сеть/сервер недоступны — показываем оригинальные имена (без ошибок);
      // 0.93 (FE-16): имена не считаются отправленными и повторятся позже.
      unmark();
      return false;
    } finally {
      this.inflight = false;
    }
  },
  async setUser(exe, orig, label, desc) {
    const lang = this.uiLang();
    const r = await api('/api/varloc/set', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: exe, lang: lang, orig: orig, label: label, desc: desc || '' })
    });
    if (r && r.entries) { this._apply(r.entries); this._notify(); }
    return r;
  },
  async resetUser(exe, orig) {
    const lang = this.uiLang();
    const r = await api('/api/varloc/reset', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: exe, lang: lang, orig: orig })
    });
    if (r && r.entries) { this._apply(r.entries); this._notify(); }
    return r;
  }
};
// Смена языка интерфейса — подписи перезагружаются на новом языке.
try {
  window.addEventListener('ot-lang', () => {
    if (!OTLoc.exe) { OTLoc.lang = OTLoc.uiLang(); return; }
    OTLoc.resetFor(OTLoc.exe);
    OTLoc.load(OTLoc.exe, OTLoc.uiLang());
    OTLoc._notify();
  });
} catch (e) { /* noop */ }

function toast(msg, type, ms) {
  const root = $('#toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast' + (type ? ' toast-' + type : '');
  el.textContent = tr(msg);
  root.appendChild(el);
  while (root.children.length > 3) root.removeChild(root.firstChild);
  const life = ms || 3600;
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, life);
}

function libSkeleton(on) {
  const sk = $('#libSkeleton');
  const tb = $('#libTable');
  if (sk) sk.hidden = !on;
  if (tb) tb.style.visibility = on ? 'hidden' : '';
}
function libEmpty(show) {
  const el = $('#libEmpty');
  const tb = $('#libTable');
  if (el) el.hidden = !show;
  if (tb) tb.style.display = show ? 'none' : '';
}

// 0.90 (F-07): тайм-аут запросов и внешняя отмена (opts.signal).
// Раньше fetch мог висеть вечно (зависший мост/сервер). По умолчанию 25 с;
// opts.timeout переопределяет, opts.signal позволяет отменить серию
// (ccLoadState/ccHistLoad/ccLoadEventInfo/ccEnsureMapView).
const API_TIMEOUT_MS = 25000;
// 0.92: AI-запрос не должен обрываться, пока локальная модель загружается
// (загрузка 35B на CPU/частичном оффлоаде занимает минуты). Тайм-аут api()
// задаётся явно для /api/ai/*; сервер режет по config.aiTimeoutMs (300 с).
const AI_TIMEOUT_MS = 300000;
async function api(path, opts) {
  const o = Object.assign({}, opts || {});
  const timeout = Number(o.timeout) > 0 ? Number(o.timeout) : API_TIMEOUT_MS;
  const ext = o.signal || null;
  let ctl = null, timer = null, onExtAbort = null;
  if (typeof AbortController !== 'undefined') {
    ctl = new AbortController();
    o.signal = ctl.signal;
    if (ext) {
      if (ext.aborted) { try { ctl.abort(); } catch (e) { /* noop */ } }
      else {
        onExtAbort = () => { try { ctl.abort(); } catch (e) { /* noop */ } };
        try { ext.addEventListener('abort', onExtAbort); } catch (e) { /* нет addEventListener */ }
      }
    }
    timer = setTimeout(() => { try { ctl.abort(); } catch (e) { /* noop */ } }, timeout);
  } else if (ext) {
    o.signal = ext;
  }
  let res;
  try {
    res = await fetch(path, o);
  } catch (e) {
    const wasAborted = !!(ctl && ctl.signal && ctl.signal.aborted) || (e && e.name === 'AbortError');
    if (wasAborted) {
      const extAborted = !!(ext && ext.aborted);
      const err = new Error(extAborted ? 'запрос отменён' : ('тайм-аут запроса (' + Math.round(timeout / 1000) + ' с)'));
      err.aborted = true;
      err.timeout = !extAborted;
      throw err;
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    if (ext && onExtAbort) { try { ext.removeEventListener('abort', onExtAbort); } catch (e) { /* noop */ } }
  }
  if (!res.ok) {
    // не теряем текст ошибки сервера ({error:"…"}) — он
    // показывается пользователю в тостах и логах карточек.
    let detail = '';
    try {
      const t = await res.text();
      try { detail = (JSON.parse(t) || {}).error || ''; } catch (e) { detail = t.slice(0, 200); }
    } catch (e) { /* тело недоступно */ }
    throw new Error('HTTP ' + res.status + (detail ? ': ' + tr(detail) : ''));
  }
  return res.json();
}

function fillLangSelect(sel, value) {
  sel.innerHTML = '';
  for (const [code, name] of LANGS) {
    const o = document.createElement('option');
    o.value = code; o.textContent = name;
    if (code === value) o.selected = true;
    sel.appendChild(o);
  }
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// ---------- 0.87: автоперевод всего текста при запуске игры ----------
// Сервер после /api/launch запускает фоновую задачу (server/autotr.js) и
// возвращает r.autotr; здесь — строка статуса в шапке и опрос прогресса.
// Незавершённый перевод сервер продолжает при следующем запуске игры.
let autoTrTimer = null;
async function autoTrPoll(exe) {
  const el = $('#autoTrState');
  try {
    const s = await api('/api/autotr/status?gameExe=' + encodeURIComponent(exe));
    if (!el) return !!(s && s.active);
    if (!s || !s.exists) { el.textContent = tr('нет задачи'); return false; }
    if (s.completed) { el.textContent = tr('готово') + ' · ' + s.total + ' ' + tr('строк'); return false; }
    if (s.active) { el.textContent = (s.percent || 0) + '% (' + s.done + '/' + s.total + ')'; return true; }
    el.textContent = tr('приостановлено') + ' · ' + s.done + '/' + s.total + ' (' + tr('продолжится при запуске') + ')';
    return false;
  } catch (e) { return false; }
}
function showAutoTr(exe, info) {
  const el = $('#autoTrState');
  if (el) {
    if (info && info.complete) el.textContent = tr('готово') + ' · ' + (info.total || 0) + ' ' + tr('строк');
    else if (info && info.skipped) el.textContent = tr('недоступно') + ' (' + info.skipped + ')';
    else el.textContent = '…';
  }
  if (info && info.ok === false) {
    toast(tr('Автоперевод не запущен') + ': ' + String(info.error || ''), 'bad');
    return;
  }
  if (info && info.started) {
    toast(tr('Автоперевод всего текста запущен') + (info.resumed ? ' (' + tr('продолжение') + ')' : '') + ': ' + info.total + ' ' + tr('строк'), '');
  }
  if (autoTrTimer) { clearInterval(autoTrTimer); autoTrTimer = null; }
  if (exe && info && !info.skipped && !info.complete) {
    autoTrTimer = setInterval(async () => {
      const more = await autoTrPoll(exe);
      if (!more && autoTrTimer) { clearInterval(autoTrTimer); autoTrTimer = null; }
    }, 4000);
    autoTrPoll(exe);
  }
}
// 0.89 (статический аудит B-5): ручной старт/стоп фонового автоперевода.
(function bindAutoTrBtns() {
  const bStart = $('#btnAutoTrStart'), bStop = $('#btnAutoTrStop');
  // S скоуплен внутри замыкания MCenter — берём глобальный selectedGame.
  const curExe = () => (typeof selectedGame !== 'undefined' && selectedGame && selectedGame.exe) || lastLaunchedExe || '';
  if (bStart) bStart.addEventListener('click', async () => {
    const exe = curExe();
    if (!exe) { toast(tr('Сначала выберите игру в библиотеке.'), 'bad'); return; }
    try {
      const r = await api('/api/autotr/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: exe }) });
      if (r && r.ok) showAutoTr(exe, r);
      else toast(tr('Ошибка: ') + ((r && r.error) || 'нет ответа'), 'bad');
    } catch (e) { toast(tr('Ошибка: ') + e.message, 'bad'); }
  });
  if (bStop) bStop.addEventListener('click', async () => {
    const exe = curExe();
    if (!exe) { toast(tr('Сначала выберите игру в библиотеке.'), 'bad'); return; }
    try {
      const r = await api('/api/autotr/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: exe }) });
      if (autoTrTimer) { clearInterval(autoTrTimer); autoTrTimer = null; }
      if (r && r.ok) { toast(tr('Автоперевод остановлен')); autoTrPoll(exe); }
      else toast(tr('Ошибка: ') + ((r && r.error) || 'нет ответа'), 'bad');
    } catch (e) { toast(tr('Ошибка: ') + e.message, 'bad'); }
  });
})();

// ---------- вкладки ----------
$$('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('.tab-btn').forEach(b => { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); });
    $$('.tab').forEach(t => { t.classList.remove('active'); t.setAttribute('aria-hidden', 'true'); });
    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');
    $('#tab-' + btn.dataset.tab).classList.add('active');
    $('#tab-' + btn.dataset.tab).removeAttribute('aria-hidden');
    // : новая вкладка всегда открывается с верха — иначе после
    // длинной вкладки («Перевод») короткая («Библиотека») открывалась
    // прокрученной вниз и «прыгала».
    window.scrollTo(0, 0);
    if (btn.dataset.tab === 'library') loadLibrary();
    if (btn.dataset.tab === 'settings' && CFG) fillSettings();
  });
});
// 0.89 (статический аудит B-9): role=tab/aria-selected + стрелки ←/→.
$$('.tabs').forEach(nav => nav.addEventListener('keydown', ev => {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  const btns = $$('.tab-btn');
  const i = btns.indexOf(document.activeElement);
  if (i < 0) return;
  ev.preventDefault();
  const n = btns[(i + (ev.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length];
  n.focus(); n.click();
}));

// Масштаб интерфейса (80..150 %): Ctrl+колесо меняет zoom самого UI, а не
// масштаб страницы браузера (иначе Edge запоминает зум по origin). Значение
// хранится в localStorage 'ot.uiZoom' и config.uiZoom.
let uiZoom = 100;
function applyUiZoom(z, save) {
  z = Math.max(80, Math.min(150, Math.round((Number(z) || 100) / 5) * 5));
  uiZoom = z;
  document.documentElement.style.zoom = (z === 100 ? '' : String(z / 100));
  const v = $('#setUiZoomVal'); if (v) v.textContent = String(z);
  const r = $('#setUiZoom'); if (r && Number(r.value) !== z) r.value = String(z);
  if (save) {
    try { localStorage.setItem('ot.uiZoom', String(z)); } catch (e) { /* нет localStorage */ }
    api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uiZoom: z }) }).catch(() => {});
  }
}
window.addEventListener('wheel', ev => {
  if (!ev.ctrlKey) return;
  ev.preventDefault();
  applyUiZoom(uiZoom + (ev.deltaY < 0 ? 5 : -5), true);
}, { passive: false });
try {
  const z0 = parseInt(localStorage.getItem('ot.uiZoom') || '', 10);
  if (z0 >= 80 && z0 <= 150) uiZoom = z0;
} catch (e) { /* нет localStorage */ }
applyUiZoom(uiZoom, false);

// ---------- тема и акцент ----------
// Применяются к <html> через dataset: CSS-переменные в style.css читают
// [data-theme="light"] и [data-accent="..."]. Дублируем в localStorage,
// чтобы тема всплыла до ответа сервера (инлайн-скрипт в index.html).
const THEME_KEYS = { mode: 'ot.theme', accent: 'ot.accent', custom: 'ot.theme.custom' };

//  (6g): пользовательские темы. vars — whitelist CSS-переменных из
// style.css (hex-цвета); --acc-soft/--acc-soft2 выводим из --acc.
const THEME_VARS = ['--bg', '--card', '--card2', '--fg', '--mut', '--bad', '--ok', '--border', '--acc', '--acc2'];
// Дефолты базы — зеркало :root / :root[data-theme="light"] (для формы «Создать тему»).
const THEME_BASE_DEFAULTS = {
  dark: {
    '--bg': '#14161a', '--card': '#1d2026', '--card2': '#23272e', '--fg': '#e8eaed',
    '--mut': '#9aa0a6', '--bad': '#ff6b6b', '--ok': '#6bd46b', '--border': '#2c313a',
    '--acc': '#6c8cff', '--acc2': '#4f6fe0'
  },
  light: {
    '--bg': '#eef1f6', '--card': '#ffffff', '--card2': '#f1f4f9', '--fg': '#1d222b',
    '--mut': '#5b6472', '--bad': '#d64550', '--ok': '#2f9e63', '--border': '#d8dde7',
    '--acc': '#6c8cff', '--acc2': '#4f6fe0'
  }
};
let themesList = [];        // пользовательские темы из GET /api/themes
let themeCatalog = null;    // { vars, required, bases, defaults } — каталог сервера
let aiPaletteDraft = null;  // сгенерированная ИИ палитра до сохранения

function hexToRgb(hex) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

// Инлайн-переменные кастомной темы на <html> (перекрывают [data-theme]/[data-accent]);
// theme=null — снять инлайн-переменные (штатная тема).
function applyCustomVars(theme) {
  const st = document.documentElement.style;
  for (const k of THEME_VARS.concat(['--acc-soft', '--acc-soft2'])) st.removeProperty(k);
  if (!theme || !theme.vars) return;
  for (const k of THEME_VARS) {
    const v = theme.vars[k];
    if (typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) st.setProperty(k, v);
  }
  const rgb = hexToRgb(theme.vars['--acc']);
  if (rgb) {
    st.setProperty('--acc-soft', 'rgba(' + rgb.join(', ') + ', 0.12)');
    st.setProperty('--acc-soft2', 'rgba(' + rgb.join(', ') + ', 0.06)');
  }
}

function applyTheme(mode, accent, customTheme) {
  if (mode === 'light' || mode === 'dark') document.documentElement.dataset.theme = mode;
  if (accent) document.documentElement.dataset.accent = accent;
  if (customTheme && customTheme.vars) {
    if (customTheme.base === 'light' || customTheme.base === 'dark') document.documentElement.dataset.theme = customTheme.base;
    applyCustomVars(customTheme);
  } else {
    applyCustomVars(null);
  }
}

// Текущая тема из селекта карточки «Тема» (Настройки).
function themeFromForm() {
  return { mode: $('#setThemeMode').value, accent: $('#setAccent').value };
}

// Сохранение: localStorage (мгновенно) + POST /api/config (поле theme — в data/config.json).
// Выбор штатной темы (mode/accent) сбрасывает кастомную (custom: '').
async function saveTheme() {
  const t = themeFromForm();
  applyTheme(t.mode, t.accent, null);
  try {
    localStorage.setItem(THEME_KEYS.mode, t.mode);
    localStorage.setItem(THEME_KEYS.accent, t.accent);
    localStorage.removeItem(THEME_KEYS.custom);
  } catch (e) { /* нет localStorage */ }
  try {
    await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: { mode: t.mode, accent: t.accent, custom: '' } }) });
    if (CFG && CFG.theme) { CFG.theme.mode = t.mode; CFG.theme.accent = t.accent; CFG.theme.custom = ''; }
    $('#themeMsg').textContent = 'Тема применена и сохранена.';
    toast('Тема сохранена.');
  } catch (e) {
    $('#themeMsg').textContent = 'Применена локально (сервер не ответил: ' + e.message + ').';
  }
  renderThemeGallery();
  setTimeout(() => { $('#themeMsg').textContent = ''; }, 4000);
}

// Заполнение селекта из конфига сервера; если поля нет — из localStorage.
// Если в config.theme.custom задан id — подставляем vars из найденной темы.
function fillThemeForm() {
  const t = (CFG && CFG.theme) || {};
  const mode = t.mode || safeLS(THEME_KEYS.mode) || 'dark';
  const accent = t.accent || safeLS(THEME_KEYS.accent) || 'indigo';
  $('#setThemeMode').value = mode === 'light' ? 'light' : 'dark';
  $('#setAccent').value = accent;
  const cid = t.custom || '';
  const th = cid ? (themesList.find(x => x.id === cid) || null) : null;
  applyTheme(mode, accent, th);
  renderThemeGallery();
}

function safeLS(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }

// ---------- галерея тем и ИИ-дизайнер ----------
// Темы: GET /api/themes (список + каталог), POST /api/themes (создать/обновить),
// DELETE /api/themes/:id. Применить: config.theme.custom = id + inline-переменные
// из /api/themes/:id (или из уже загруженного списка). ИИ-дизайнер:
// POST /api/ai/palette {prompt, save:false} -> превью -> POST /api/themes.

function themePreviewHtml(vars) {
  const v = vars || {};
  const g = (k, d) => esc(v[k] || d);
  return '<div class="theme-prev" style="background:' + g('--bg', '#14161a') +
    ';color:' + g('--fg', '#e8eaed') + '">' +
    '<div class="tp-row"><span class="tp-acc" style="background:' + g('--acc', '#6c8cff') + '"></span>' +
    '<span class="tp-card" style="background:' + g('--card', '#1d2026') + ';border-color:' + g('--border', '#2c313a') + '"></span></div>' +
    '<div class="tp-row"><span class="tp-card" style="background:' + g('--card2', '#23272e') + ';border-color:' + g('--border', '#2c313a') + '"></span>' +
    '<span class="tp-acc2" style="background:' + g('--acc2', '#4f6fe0') + '"></span></div>' +
    '<div class="tp-line" style="background:' + g('--mut', '#9aa0a6') + '"></div>' +
    '</div>';
}

function themeChipsHtml(vars) {
  return '<div class="theme-chips">' + THEME_VARS.filter(k => vars && vars[k]).map(k =>
    '<span class="theme-chip" title="' + esc(k) + '"><i style="background:' + esc(vars[k]) + '"></i>' +
    esc(k.replace('--', '')) + ' ' + esc(vars[k]) + '</span>'
  ).join('') + '</div>';
}

function renderThemeGallery() {
  const box = $('#themeGallery');
  if (!box) return;
  const cur = (CFG && CFG.theme && CFG.theme.custom) || '';
  let html = '<div class="theme-card' + (cur ? '' : ' active') + '">' +
    '<div class="theme-meta"><b>Стандартная</b><br><span class="hint">тёмная/светлая + акцент</span></div>' +
    '<div class="theme-actions"><button class="btn small" type="button" data-theme-reset="1">Без кастомной</button></div></div>';
  for (const th of themesList) {
    const active = cur === th.id;
    html += '<div class="theme-card' + (active ? ' active' : '') + '" data-theme-id="' + esc(th.id) + '">' +
      themePreviewHtml(th.vars) +
      '<div class="theme-meta"><b>' + esc(th.name) + '</b><br><span class="hint">' +
      (th.base === 'light' ? 'светлая' : 'тёмная') + '</span></div>' +
      '<div class="theme-actions">' +
      '<button class="btn small" type="button" data-theme-apply="' + esc(th.id) + '">' + (active ? '✓ Применена' : 'Применить') + '</button>' +
      '<button class="btn small danger" type="button" data-theme-del="' + esc(th.id) + '">Удалить</button>' +
      '</div></div>';
  }
  if (!themesList.length) {
    html += '<p class="hint" style="align-self:center">Пока нет пользовательских тем — создайте свою ниже или через ИИ-дизайнер.</p>';
  }
  box.innerHTML = html;
}

async function loadThemeCatalog() {
  try {
    const r = await api('/api/themes');
    themesList = (r && r.themes) || [];
    themeCatalog = (r && r.catalog) || null;
  } catch (e) { themesList = []; }
  // Перерисовать форму с учётом загруженного списка (применит custom из конфига).
  fillThemeForm();
}

// Применить кастомную тему: vars из /api/themes/:id (или из кэша списка),
// сохранить config.theme.custom через POST /api/config.
async function applyCustomTheme(id) {
  let th = themesList.find(x => x.id === id) || null;
  if (!th) {
    try {
      th = await api('/api/themes/' + encodeURIComponent(id));
    } catch (e) { toast('Тема не найдена: ' + e.message, 'bad'); return; }
  }
  if (!th || !th.vars) { toast('Тема не найдена.', 'bad'); return; }
  const accent = (($('#setAccent') || {}).value) || ((CFG && CFG.theme) || {}).accent || 'indigo';
  const base = th.base === 'light' ? 'light' : 'dark';
  applyTheme(base, accent, th);
  try { localStorage.setItem(THEME_KEYS.custom, id); localStorage.setItem(THEME_KEYS.mode, base); } catch (e) { /* нет localStorage */ }
  if ($('#setThemeMode')) $('#setThemeMode').value = base;
  try {
    await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: { mode: base, accent: accent, custom: id } }) });
    if (CFG) { CFG.theme = CFG.theme || {}; CFG.theme.mode = base; CFG.theme.custom = id; }
    $('#themeMsg').textContent = 'Применена тема «' + th.name + '».';
    toast('Тема «' + th.name + '» применена.');
  } catch (e) {
    $('#themeMsg').textContent = 'Применена локально (сервер не ответил: ' + e.message + ').';
  }
  renderThemeGallery();
  setTimeout(() => { const el = $('#themeMsg'); if (el) el.textContent = ''; }, 4000);
}

async function resetCustomTheme() {
  const t = themeFromForm();
  applyTheme(t.mode, t.accent, null);
  try { localStorage.removeItem(THEME_KEYS.custom); } catch (e) { /* нет localStorage */ }
  try {
    await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: { mode: t.mode, accent: t.accent, custom: '' } }) });
    if (CFG && CFG.theme) CFG.theme.custom = '';
  } catch (e) { /* локально уже сброшено */ }
  renderThemeGallery();
  const msg = $('#themeMsg'); if (msg) msg.textContent = 'Кастомная тема сброшена — штатная тема.';
  toast('Кастомная тема сброшена.');
}

async function deleteCustomTheme(id) {
  const th = themesList.find(x => x.id === id) || null;
  try {
    await api('/api/themes/' + encodeURIComponent(id), { method: 'DELETE' });
  } catch (e) { toast('Не удалось удалить тему: ' + e.message, 'bad'); return; }
  if (CFG && CFG.theme && CFG.theme.custom === id) await resetCustomTheme();
  await loadThemeCatalog();
  toast('Тема «' + ((th && th.name) || id) + '» удалена.');
}

// Форма «Создать тему»: 4 ключевых цвета + база -> полная палитра vars.
function themeFormColorsFromBase() {
  const base = (($('#themeBase') || {}).value) === 'light' ? 'light' : 'dark';
  const d = THEME_BASE_DEFAULTS[base];
  const set = (id, v) => { const el = $('#' + id); if (el) el.value = v; };
  set('themeBg', d['--bg']); set('themeFg', d['--fg']); set('themeAcc', d['--acc']); set('themeAcc2', d['--acc2']);
}

async function createThemeFromForm() {
  const msg = $('#themeCreateMsg');
  const name = ($('#themeName').value || '').trim();
  if (!name) { if (msg) msg.textContent = 'Введите название темы.'; return; }
  const base = ($('#themeBase').value === 'light') ? 'light' : 'dark';
  const d = THEME_BASE_DEFAULTS[base];
  const vars = Object.assign({}, d, {
    '--bg': $('#themeBg').value,
    '--fg': $('#themeFg').value,
    '--acc': $('#themeAcc').value,
    '--acc2': $('#themeAcc2').value
  });
  try {
    const r = await api('/api/themes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, base: base, vars: vars })
    });
    if (r && r.error) throw new Error(r.error);
    $('#themeName').value = '';
    await loadThemeCatalog();
    if (msg) msg.textContent = 'Тема «' + ((r.theme && r.theme.name) || name) + '» создана — нажмите «Применить» в галерее.';
    toast('Тема создана.');
  } catch (e) {
    if (msg) msg.textContent = 'Ошибка: ' + e.message;
  }
  setTimeout(() => { const el = $('#themeCreateMsg'); if (el) el.textContent = ''; }, 6000);
}

// ИИ-дизайнер: POST /api/ai/palette {prompt, save:false} -> превью (без записи),
// «Сохранить тему» -> POST /api/themes.
function renderAiPalettePreview() {
  const box = $('#aiPalettePreview');
  const save = $('#btnAiPaletteSave');
  if (!box) return;
  if (!aiPaletteDraft) {
    box.hidden = true; box.innerHTML = '';
    if (save) save.hidden = true;
    return;
  }
  const d = aiPaletteDraft;
  box.hidden = false;
  box.innerHTML = '<div class="theme-card">' + themePreviewHtml(d.vars) +
    '<div class="theme-meta"><b>' + esc(d.name) + '</b><br><span class="hint">' +
    (d.base === 'light' ? 'светлая' : 'тёмная') + ' · сгенерировано ИИ</span></div>' +
    '<div class="theme-actions">' + themeChipsHtml(d.vars) + '</div></div>';
  if (save) save.hidden = false;
}

async function aiPaletteGenerate() {
  const btn = $('#btnAiPalette');
  const msg = $('#aiPaletteMsg');
  const prompt = ($('#aiPalettePrompt').value || '').trim();
  if (!prompt) { if (msg) msg.textContent = 'Опишите тему словами (например, «неоновая ночь»).'; return; }
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = 'ИИ придумывает палитру…';
  try {
    const r = await api('/api/ai/palette', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      timeout: AI_TIMEOUT_MS,
      body: JSON.stringify({ prompt: prompt, save: false })
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'ошибка ИИ-движка');
    aiPaletteDraft = r.palette || null;
    if (!aiPaletteDraft) throw new Error('пустая палитра');
    if (msg) msg.textContent = 'Палитра готова — проверьте превью и сохраните.';
  } catch (e) {
    aiPaletteDraft = null;
    if (msg) msg.textContent = 'Ошибка: ' + e.message;
  }
  renderAiPalettePreview();
  if (btn) btn.disabled = false;
}

async function aiPaletteSave() {
  const msg = $('#aiPaletteMsg');
  if (!aiPaletteDraft) return;
  const d = aiPaletteDraft;
  try {
    const r = await api('/api/themes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: d.name, base: d.base, vars: d.vars })
    });
    if (r && r.error) throw new Error(r.error);
    aiPaletteDraft = null;
    renderAiPalettePreview();
    await loadThemeCatalog();
    if (msg) msg.textContent = 'Тема «' + ((r.theme && r.theme.name) || d.name) + '» сохранена в галерее.';
    toast('Тема ИИ сохранена.');
  } catch (e) {
    if (msg) msg.textContent = 'Ошибка: ' + e.message;
  }
}

$('#btnTheme').addEventListener('click', saveTheme);
// Меняем сразу при выборе в селекте — без отдельного клика.
$('#setThemeMode').addEventListener('change', saveTheme);
$('#setAccent').addEventListener('change', saveTheme);
if ($('#themeGallery')) $('#themeGallery').addEventListener('click', ev => {
  const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
  if (!btn) return;
  if (btn.dataset.themeReset) resetCustomTheme();
  else if (btn.dataset.themeApply) applyCustomTheme(btn.dataset.themeApply);
  else if (btn.dataset.themeDel) deleteCustomTheme(btn.dataset.themeDel);
});
if ($('#themeBase')) $('#themeBase').addEventListener('change', themeFormColorsFromBase);
if ($('#btnThemeCreate')) $('#btnThemeCreate').addEventListener('click', createThemeFromForm);
if ($('#btnAiPalette')) $('#btnAiPalette').addEventListener('click', aiPaletteGenerate);
if ($('#btnAiPaletteSave')) $('#btnAiPaletteSave').addEventListener('click', aiPaletteSave);
if ($('#aiPalettePrompt')) $('#aiPalettePrompt').addEventListener('keydown', ev => {
  if (ev.key === 'Enter') { ev.preventDefault(); aiPaletteGenerate(); }
});

// ---------- настройки оверлея ----------
// Карточка «Оверлей» в Настройках: позиция/прозрачность/шрифт плашки.
// Сохраняются через POST /api/config {overlay:{...}}; открытое окно
// оверлея опрашивает GET /api/overlay/settings раз в 2 с и применяет
// на лету (public/overlay.html).
function fillOverlayForm() {
  const o = (CFG && CFG.overlay) || {};
  const pos = $('#setOverlayPosition');
  if (pos) pos.value = o.position === 'top' || o.position === 'center' ? o.position : 'bottom';
  const op = $('#setOverlayOpacity');
  if (op) {
    const opv = parseInt(o.opacity, 10);
    op.value = Number.isFinite(opv) ? Math.max(0, Math.min(100, opv)) : 82;
    const opLab = $('#setOverlayOpacityVal'); if (opLab) opLab.textContent = op.value;
  }
  const fs = $('#setOverlayFontSize');
  if (fs) { fs.value = Math.max(8, Math.min(72, parseInt(o.fontSize, 10) || 16)); $('#setOverlayFontSizeVal').textContent = fs.value; }
}

// Живые подписи ползунков (без сохранения — только отображение).
['setOverlayOpacity', 'setOverlayFontSize'].forEach(id => {
  const el = $('#' + id);
  if (!el) return;
  el.addEventListener('input', () => {
    const val = $('#' + id + 'Val');
    if (val) val.textContent = el.value;
  });
});

const btnOverlaySave = $('#btnOverlaySave');
if (btnOverlaySave) btnOverlaySave.addEventListener('click', async () => {
  const patch = {
    overlay: {
      position: $('#setOverlayPosition').value,
      opacity: parseInt($('#setOverlayOpacity').value, 10),
      fontSize: parseInt($('#setOverlayFontSize').value, 10)
    }
  };
  try {
    await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    if (CFG) CFG.overlay = patch.overlay;
    $('#overlayMsg').textContent = 'Сохранено — открытое окно оверлея подхватит за ~2 секунды.';
    toast('Настройки оверлея сохранены.');
  } catch (e) {
    $('#overlayMsg').textContent = 'Ошибка: ' + e.message;
  }
  setTimeout(() => { $('#overlayMsg').textContent = ''; }, 5000);
});

// ---------- конфигурация ----------
async function loadConfig() {
  CFG = await api('/api/config');
  const dm = $('#mvDevMode');
  if (dm) {
    dm.checked = CFG && CFG.devMode === true;
    dm.addEventListener('change', async () => {
      try {
        await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ devMode: dm.checked }) });
        CFG.devMode = dm.checked;
        mvEvalMsg(dm.checked ? 'Developer Mode включён: произвольный JS будет исполняться в игре без sandbox.' : 'Developer Mode выключен.', false);
      } catch (e) { mvEvalMsg('Ошибка сохранения: ' + e.message, true); }
    });
  }
  $('#connState').textContent = 'подключено';
  $('#connState').className = 'conn ok';
  // Главная
  $('#stServer').textContent = location.origin;
  api('/api/ui-version').then(v => {
    const ver = (v && v.version) ? String(v.version) : '';
    if (!ver) return;
    const b = $('#appVersion'); if (b) { b.textContent = 'v' + ver; b.title = 'Версия приложения: ' + ver; }
    const sv = $('#stVersion'); if (sv) sv.textContent = ver;
  }).catch(() => { /* версия уже показана статически */ });
  $('#stEngine').textContent = CFG.engine === 'google' ? 'google (бесплатный)' : 'openai (свой сервер)';
  // Селекты
  fillLangSelect($('#trFrom'), CFG.fromLang);
  fillLangSelect($('#trTo'), CFG.toLang);
  $('#trEngine').value = CFG.engine;
  fillThemeForm(); // тема из конфига сервера (или localStorage) — применяем при старте
  fillOverlayForm(); // : настройки оверлея из конфига
  fillFontForm(); // : шрифт игры из конфига
  fillBgForm();   // : фон/параллакс игрового окна
  loadFontCatalog().catch(() => { /* каталог шрифтов недоступен — только дефолт */ });
  loadBackgroundCatalog().catch(() => { /* каталог фонов недоступен — без картинок */ });
  loadThemeCatalog().catch(() => { /* каталог тем недоступен — только штатная тема */ });
  // Масштаб интерфейса: localStorage важнее конфига; если там пусто — из конфига.
  let zoomSaved = null;
  try { zoomSaved = localStorage.getItem('ot.uiZoom'); } catch (e) { /* нет localStorage */ }
  if (zoomSaved == null && CFG && CFG.uiZoom) applyUiZoom(CFG.uiZoom, false);
}

function fillSettings() {
  if (!CFG) return;
  fillThemeForm();
  fillOverlayForm(); // 
  fillFontForm(); // : шрифт игры
  fillBgForm(); // : фон/параллакс
  fillLangSelect($('#setFrom'), CFG.fromLang);
  fillLangSelect($('#setTo'), CFG.toLang);
  $('#setEngine').value = CFG.engine;
  { const fe = $('#setFallbackEngine'); if (fe) fe.value = CFG.fallbackEngine || ''; }
  $('#setGoogleUrl').value = (CFG.engines.google || {}).url || '';
  $('#setOpenaiUrl').value = (CFG.engines.openai || {}).url || '';
  $('#setOpenaiKey').value = (CFG.engines.openai || {}).apiKey || '';
  $('#setOpenaiModel').value = (CFG.engines.openai || {}).model || '';
  $('#setPort').value = CFG.port;
  $('#setAutoBrowser').checked = CFG.autoOpenBrowser !== false;
  { const cd = $('#setConfirmDelete'); if (cd) cd.checked = CFG.confirmDelete !== false; }
  { const at = $('#setAutoTrOnLaunch'); if (at) at.checked = CFG.autoTranslateOnLaunch !== false; }
  const zr = $('#setUiZoom');
  if (zr) zr.value = String(uiZoom);
  const zv = $('#setUiZoomVal');
  if (zv) zv.textContent = String(uiZoom);
  const lr = $('#setLibraryRoots');
  if (lr) lr.value = Array.isArray(CFG.libraryRoots) ? CFG.libraryRoots.join('\n') : '';
}

// Слайдер масштаба интерфейса — применяется сразу и сохраняется.
const uiZoomRange = $('#setUiZoom');
if (uiZoomRange) uiZoomRange.addEventListener('input', () => applyUiZoom(uiZoomRange.value, true));

$('#btnSave').addEventListener('click', async () => {
  if (!CFG) return; // : конфиг ещё не пришёл — не читаем CFG.port
  try {
  const patch = {
    fromLang: $('#setFrom').value,
    toLang: $('#setTo').value,
    engine: $('#setEngine').value,
    fallbackEngine: $('#setFallbackEngine') ? $('#setFallbackEngine').value : '',
    autoOpenBrowser: $('#setAutoBrowser').checked,
    confirmDelete: $('#setConfirmDelete') ? $('#setConfirmDelete').checked : true,
    autoTranslateOnLaunch: $('#setAutoTrOnLaunch') ? $('#setAutoTrOnLaunch').checked : true,
    port: parseInt($('#setPort').value, 10) || CFG.port,
    libraryRoots: ($('#setLibraryRoots').value || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean),
    uiZoom: uiZoom,
    engines: {
      google: { url: $('#setGoogleUrl').value.trim() },
      openai: {
        url: $('#setOpenaiUrl').value.trim(),
        apiKey: $('#setOpenaiKey').value.trim(),
        model: $('#setOpenaiModel').value.trim()
      }
    }
  };
  await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
  await loadConfig();
  $('#saveMsg').textContent = 'Сохранено (порт применится после перезапуска).';
  setTimeout(() => { $('#saveMsg').textContent = ''; }, 4000);
  } catch (e) { $('#saveMsg').textContent = 'Ошибка сохранения: ' + ((e && e.message) || e); }
});

// Перезапуск сервера из UI: сервер отвечает и поднимает новый процесс.
// Порт после перезапуска может смениться (настройка «Порт моста» / --port),
// поэтому страница опрашивает и текущий адрес, и порт из настроек, а при
// переезде переходит на новый адрес — иначе окно осталось бы на «мёртвом»
// порту: «Сервер не ответил после перезапуска», а следующий клик по кнопке —
// «Ошибка: Failed to fetch».
function uiOriginForPort(port) {
  return location.protocol + '//' + (location.hostname || '127.0.0.1') + ':' + port;
}
// Есть ли кто-то на порту: запрос no-cors (обычный fetch на чужой localhost-порт
// упрётся в CORS-гвардию сервера) — важно, что TCP-соединение установилось.
function uiPortAlive(port, timeoutMs) {
  const ctl = (typeof AbortController === 'function') ? new AbortController() : null;
  const timer = setTimeout(() => { if (ctl) ctl.abort(); }, timeoutMs || 1500);
  return fetch(uiOriginForPort(port) + '/api/config?probe=' + Date.now(),
    { mode: 'no-cors', cache: 'no-store', signal: ctl ? ctl.signal : undefined })
    .then(() => true, () => false)
    .then(v => { clearTimeout(timer); return v; });
}
$('#btnRestartServer').addEventListener('click', async () => {
  const msg = $('#restartMsg');
  const btn = $('#btnRestartServer');
  const portNow = Number(location.port) || 80;
  const portCfg = Number(CFG && CFG.port) || portNow;
  if (btn) btn.disabled = true;
  const say = (text, clearMs) => {
    msg.textContent = text;
    if (btn) btn.disabled = false;
    if (clearMs) setTimeout(() => { msg.textContent = ''; }, clearMs);
  };
  const aliveNow = () => fetch('/api/config?probe=' + Date.now(), { cache: 'no-store' })
    .then(r => r.ok, () => false);
  const goPort = (port) => {
    msg.textContent = tr('Сервер перезапущен на порту') + ' ' + port + ' — ' + tr('открываю…');
    location.href = uiOriginForPort(port) + (location.pathname || '/') + (location.search || '') + (location.hash || '');
  };
  msg.textContent = 'Перезапускаю сервер…';
  let postOk = false;
  try {
    const r = await api('/api/server/restart', { method: 'POST' });
    if (r && r.restarting === false) { say('Сервер не поддерживает перезапуск.'); return; }
    postOk = true;
  } catch (e) { postOk = false; }
  if (!postOk) {
    // Этот адрес уже не отвечает: окно осталось на старом порту после смены
    // настройки или сервер не запущен. Пробуем порт из настроек.
    if (await aliveNow()) { say(tr('Сервер уже работает.'), 5000); try { startUiPresence(); } catch (e) { /* noop */ } return; }
    if (portCfg !== portNow && await uiPortAlive(portCfg, 1500)) { goPort(portCfg); return; }
    say(tr('Сервер не отвечает (порт') + ' ' + portNow + '). ' + tr('Запустите OpenTranslator заново.'), 10000);
    return;
  }
  await new Promise(res => setTimeout(res, 700)); // старый процесс успевает выйти
  let up = false, target = portNow;
  for (let i = 0; i < 40; i++) {
    await new Promise(res => setTimeout(res, 500));
    if (await aliveNow()) { up = true; target = portNow; break; }
    if (portCfg !== portNow && await uiPortAlive(portCfg, 1200)) { up = true; target = portCfg; break; }
  }
  if (!up) { say('Сервер не ответил после перезапуска.', 8000); return; }
  if (target !== portNow) { goPort(target); return; }
  say('Сервер перезапущен.', 5000);
  toast('Сервер перезапущен.');
  try { startUiPresence(); } catch (e) { /* noop */ }
  try { await loadConfig(); } catch (e) { /* noop */ }
});

// ---------- присутствие окна программы ----------
// Сервер останавливается, когда закрыто последнее окно программы (см.
// server/index.js, /api/ui/*). Страница шлёт hello при открытии, ping раз
// в 2 с и bye при закрытии (sendBeacon переживает выгрузку вкладки).
const UI_PRESENCE_ID = 'ui-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
let uiPresenceTimer = null;
function uiPresencePost(path) {
  try {
    return fetch(path, {
      method: 'POST', cache: 'no-store', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: UI_PRESENCE_ID })
    }).catch(() => {});
  } catch (e) { return Promise.resolve(); }
}
function startUiPresence() {
  uiPresencePost('/api/ui/hello');
  if (uiPresenceTimer) clearInterval(uiPresenceTimer);
  uiPresenceTimer = setInterval(() => { uiPresencePost('/api/ui/ping'); }, 2000);
}
function sendUiPresenceBye() {
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/ui/bye', new Blob([JSON.stringify({ id: UI_PRESENCE_ID })], { type: 'application/json' }));
    } else {
      fetch('/api/ui/bye', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: UI_PRESENCE_ID }) }).catch(() => {});
    }
  } catch (e) { /* noop */ }
}
window.addEventListener('pagehide', sendUiPresenceBye);
window.addEventListener('beforeunload', sendUiPresenceBye);
// Скрытое окно браузер будит редко (таймеры — не чаще раза в минуту), поэтому
// при возврате окна шлём ping сразу, не дожидаясь setInterval.
document.addEventListener('visibilitychange', () => { if (!document.hidden) uiPresencePost('/api/ui/ping'); });
window.addEventListener('focus', () => { uiPresencePost('/api/ui/ping'); });
startUiPresence();

$('#btnTestEngine').addEventListener('click', async () => {
  $('#testMsg').textContent = 'проверяю…';
  try {
    const r = await api('/api/engines/test');
    $('#testMsg').textContent = r.ok
      ? '-ok, ' + r.ms + ' мс: «' + (r.sample || '').slice(0, 60) + '»'
      : 'ошибка: ' + r.error;
  } catch (e) {
    $('#testMsg').textContent = 'ошибка: ' + e.message;
  }
});

// ---------- библиотека ----------
let libAllGames = null;   // полный список из /api/library (поиск/сортировка — без повторного запроса)
let libLoadSeq = 0;       // номер последнего запроса списка — старые ответы не перетирают свежие
let libUrlGameUsed = false; // ?game=<id> применяем один раз при первом рендере (дальше — выбор пользователя)

// 0.89 QA: выпадающие списки игр (#fmGame, #mvEvalGame, #bgmGame, #toolFontGame) раньше
// заполнялись только один раз при загрузке страницы: добавил игру в Библиотеке без
// перезагрузки — в «Файлах игры» и других вкладках список игр оставался пустым.
function refreshGamePickers() {
  try { if (typeof toolFontFillGames === 'function') toolFontFillGames(); } catch (e) { /* noop */ }
  try { if (typeof fillBgmGames === 'function') fillBgmGames(); } catch (e) { /* noop */ }
  try { if (typeof fmLoadGames === 'function') fmLoadGames(); } catch (e) { /* noop */ }
  try { if (typeof mvEvalLoadGames === 'function') mvEvalLoadGames(); } catch (e) { /* noop */ }
}

async function loadLibrary() {
  const seq = ++libLoadSeq;
  libSkeleton(true);
  libEmpty(false);
  let games;
  try {
    games = await api('/api/library');
  } catch (e) {
    if (seq !== libLoadSeq) return; // уже идёт более свежий запрос
    libSkeleton(false);
    toast('Библиотека: сервер не ответил — ' + e.message, 'bad');
    return;
  }
  if (seq !== libLoadSeq) return; // устаревший ответ — список уже перезапрошен
  libSkeleton(false);
  libAllGames = games;
  refreshGamePickers();
  renderLibraryList();
}

// Перерисовать список из кэша: поиск (#libSearch) → сортировка (#libSortSel) → таблица/карточки.
function renderLibraryList() {
  if (!Array.isArray(libAllGames)) return; // список ещё не загружен — отрисует loadLibrary
  let games = (libAllGames || []).slice();
  libEmpty((libAllGames || []).length === 0);
  // Поиск по названию и пути к exe (без учёта регистра).
  try {
    const qEl = $('#libSearch');
    const q = qEl ? String(qEl.value || '').trim().toLowerCase() : '';
    if (q) games = games.filter(g => String(g.name || '').toLowerCase().indexOf(q) >= 0 || String(g.exe || '').toLowerCase().indexOf(q) >= 0);
  } catch (e) { /* поиск не критичен */ }
  // Сортировка библиотеки (селект #libSortSel): название / дата / недавние запуски / движок / путь.
  try {
    const srtEl = $('#libSortSel');
    const srt = (srtEl && srtEl.value) || (function () { try { return localStorage.getItem('ot.libSort') || 'name'; } catch (e) { return 'name'; } })();
    if (srtEl && srtEl.value !== srt) srtEl.value = srt;
    const cmpName = (x, y) => String(x.name || '').localeCompare(String(y.name || ''), 'ru');
    if (srt === 'played') games = games.slice().sort((x, y) => (y.lastLaunch || 0) - (x.lastLaunch || 0) || cmpName(x, y));
    else if (srt === 'added') games = games.slice().sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));
    else if (srt === 'engine') games = games.slice().sort((x, y) => String(x.engine || '').localeCompare(String(y.engine || '')) || cmpName(x, y));
    else if (srt === 'path') games = games.slice().sort((x, y) => String(x.exe || '').localeCompare(String(y.exe || '')) || cmpName(x, y));
    else games = games.slice().sort(cmpName);
  } catch (e) { /* сортировка не критична */ }
  if (Array.isArray(libAllGames)) libGames = libAllGames; // кэш всех игр (не отфильтрованный) — им пользуются BGM/ФМ/отчёты
  fillErrGames(); // : наполнить select «Сообщить об ошибке»
  const tbody = $('#libTable tbody');
  tbody.innerHTML = '';
  // Поиск без результатов: не оставляем пустую таблицу без пояснения.
  if (!games.length && (libAllGames || []).length) {
    tbody.innerHTML = '<tr><td colspan="4" class="hint">Ничего не найдено по запросу.</td></tr>';
  }
  for (const g of games) {
    const tr = document.createElement('tr');
    tr.dataset.gameId = g.id; // клик по строке выбирает игру
    tr.innerHTML =
      // 0.91 (B7): обложка — только если она есть (coverUrl из проекции
      // /api/library). Нет обложки — пустая ячейка без <img> и без 404.
      '<td class="cover-cell">' +
        (g.coverUrl ? '<img class="cover-thumb" loading="lazy" decoding="async" src="' + esc(g.coverUrl) + '" alt="">' : '') +
        '<button class="btn small" data-coverup="' + esc(g.id) + '" title="Загрузить обложку (jpg/png)">📷</button>' +
      '</td>' +
      '<td>' + esc(g.name) + '</td>' +
      '<td class="path">' + esc(g.exe) + '</td>' +
      '<td class="row-actions"><button class="btn small" data-launch="' + esc(g.id) + '">▶ Запустить</button> ' +
      '<button class="btn small secondary" data-gameset="' + esc(g.id) + '" title="Настройки игры">⚙</button> ' +
      '<button class="btn small icon secondary" data-copypath="' + esc(g.id) + '" title="Скопировать путь к игре" aria-label="Скопировать путь к игре">⧉</button> ' +
      '<button class="btn small icon danger" data-remove="' + esc(g.id) + '" title="Удалить" aria-label="Удалить">✕</button></td>';
    tbody.appendChild(tr);
  }
  // Вид «Карточки»: тот же список плиткой (обложка + кнопки).
  const cardsEl = $('#libCards');
  if (cardsEl) cardsEl.innerHTML = games.length
    ? games.map(libCardHtml).join('')
    : ((libAllGames || []).length ? '<p class="hint">Ничего не найдено по запросу.</p>' : '');
  // Восстановить выбор: игра всё ещё в библиотеке — подсвечиваем строку.
  let savedId = null;
  try {
    // ?game=<id> (файл запуска StartWithTool.bat) — приоритет только при первом
    // рендере: иначе поиск/сортировка возвращали бы выбор к игре из URL,
    // затирая клик пользователя по другой строке.
    if (!libUrlGameUsed && Array.isArray(libAllGames)) {
      libUrlGameUsed = true;
      const ug = new URLSearchParams(location.search).get('game');
      if (ug && libAllGames.some(x => x.id === ug)) savedId = ug;
    }
    if (!savedId) savedId = (selectedGame && selectedGame.id) || localStorage.getItem('ot.selectedGame');
  } catch (e) { /* нет localStorage */ }
  if (savedId) {
    const g = (libAllGames || games).find(x => x.id === savedId);
    if (!g) clearSelectedGame();
    else if (!selectedGame || selectedGame.id !== g.id || selectedGame.name !== g.name || selectedGame.exe !== g.exe) selectGame(g);
    else $$('#libTable tbody tr, #libCards .lib-card').forEach(el => el.classList.toggle('sel', el.dataset.gameId === g.id));
  }
}

// : выбранная игра привязывается к кнопкам документов перевода.
function selectGame(g) {
  selectedGame = g;
  try { localStorage.setItem('ot.selectedGame', g.id); } catch (e) { /* не критично */ }
  $$('#libTable tbody tr, #libCards .lib-card').forEach(tr => tr.classList.toggle('sel', tr.dataset.gameId === g.id));
  const sg = $('#sideGame'); if (sg) { sg.textContent = g.name || g.exe || '—'; sg.title = g.exe || ''; } // 0.86: шапка «Выбранная игра» была статичной
  $('#trsDocGame').textContent = g.name;
  $('#trsDocGameExe').textContent = g.exe;
  $('#cheatGame').textContent = g.name;   // : карточка «Читы»
  const rvG = $('#rvGame'); if (rvG) rvG.textContent = g.name; // : переменные Ren'Py
  const cg = $('#collGame'); if (cg) cg.textContent = g.name; // : коллекции
  // : файловый менеджер — выбрать ту же игру в селекте карточки.
  if (typeof fmSelectGame === 'function') fmSelectGame(g);
  // : предвыбрать игру в «Сообщить об ошибке» (если есть в select).
  const eg = $('#errGame');
  if (eg && Array.prototype.some.call(eg.options, o => o.value === g.exe)) eg.value = g.exe;
  // : предвыбрать игру в карточке «Читы MV (живая игра)».
  mvEvalSelectGame(g);
  if (typeof toolFontSelectGame === 'function') toolFontSelectGame(g);
  loadGlossary().catch(() => { /* сервер не отвечает */ }); // : игровые термины
  trsDictLoad().catch(() => { /* сервер не отвечает */ });  // : trs-словарь
  rvLast = null;
  rvRender();                                              // сразу чистим таблицу старой игры
  rvLoad().catch(() => { /* сервер не отвечает */ });       // : переменные Ren'Py
}
function clearSelectedGame() {
  selectedGame = null;
  try { localStorage.removeItem('ot.selectedGame'); } catch (e) { /* не критично */ }
  $$('#libTable tbody tr, #libCards .lib-card').forEach(tr => tr.classList.remove('sel'));
  const sg = $('#sideGame'); if (sg) { sg.textContent = 'не выбрана'; sg.title = ''; } // 0.86: шапка «Выбранная игра»
  $('#trsDocGame').textContent = 'не выбрана';
  $('#trsDocGameExe').textContent = '';
  $('#cheatGame').textContent = 'не выбрана';
  const rvG = $('#rvGame'); if (rvG) rvG.textContent = 'не выбрана';
  const cg = $('#collGame'); if (cg) cg.textContent = 'не выбрана'; // : коллекции
  loadGlossary().catch(() => { /* сервер не отвечает */ }); // 
  trsDictLoad().catch(() => { /* сервер не отвечает */ });  // 
  rvLast = null;
  rvRender();                                              // 
}

// Подтверждение действия (модалка #okModal) → Promise<boolean>.
let _okResolve = null;
function otConfirm(text, okLabel, title) {
  return new Promise(resolve => {
    const m = $('#okModal');
    if (!m) { resolve(true); return; }
    _okResolve = resolve;
    $('#okModalTitle').textContent = title || 'Подтверждение';
    $('#okModalText').textContent = text || '';
    const y = $('#btnOkYes'); if (y) y.textContent = okLabel || 'OK';
    m.hidden = false;
  });
}
(function bindOkModal() {
  const y = $('#btnOkYes'), n = $('#btnOkNo'), m = $('#okModal');
  if (y) y.addEventListener('click', () => { if (m) m.hidden = true; const r = _okResolve; _okResolve = null; if (r) r(true); });
  if (n) n.addEventListener('click', () => { if (m) m.hidden = true; const r = _okResolve; _okResolve = null; if (r) r(false); });
})();

async function libClick(ev) {
  // : кнопка 📷 — upload обложки (скрытый file input -> base64).
  const cb = ev.target.closest('button[data-coverup]');
  if (cb) {
    pendingCoverId = cb.dataset.coverup;
    const fi = $('#coverFile');
    if (fi) fi.click();
    return;
  }
  const lb = ev.target.closest('button[data-launch]');
  const rb = ev.target.closest('button[data-remove]');
  const gs = ev.target.closest('button[data-gameset]');
  const cp = ev.target.closest('button[data-copypath]');
  if (cp) {
    // Копировать путь к игре (exe) в буфер обмена; фолбэк — скрытая textarea.
    const cg = libGames.find(x => x.id === cp.dataset.copypath);
    const path = cg ? cg.exe : '';
    if (!path) return;
    let ok = false;
    try { await navigator.clipboard.writeText(path); ok = true; } catch (e) { /* фолбэк ниже */ }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = path; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        ok = document.execCommand('copy'); ta.remove();
      } catch (e) { /* noop */ }
    }
    toast(ok ? 'Путь скопирован: ' + path : 'Не удалось скопировать путь', ok ? '' : 'bad');
    return;
  }
  if (lb) {
    try {
      const r = await api('/api/launch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: lb.dataset.launch }) });
      lb.textContent = r.ok ? 'pid ' + r.pid : 'ошибка';
      toast(r.ok ? 'Игра запущена, pid ' + r.pid + '.' : 'Не удалось запустить игру.', r.ok ? '' : 'bad');
      if (r && r.ok && r.exe) lastLaunchedExe = r.exe;
      // Конфликт стороннего плагина перевода (mtool_translator.js и пр.) —
      // сервер сообщает предупреждения; показываем их пользователю.
      if (r && Array.isArray(r.warnings)) {
        for (const w of r.warnings) toast(w, 'bad');
      }
      // 0.87: автоперевод всего текста игры в фоне (см. server/autotr.js).
      // Экзешник — из ответа (r.exe): lb.dataset.launch — это id записи
      // библиотеки, а /api/autotr/status ищет задачу по exe (0.87-фикс).
      if (r && r.autotr) showAutoTr(r.exe || lb.dataset.launch, r.autotr);
    } catch (e) { lb.textContent = 'ошибка'; }
    return;
  }
  if (rb) {
    // Подтверждение удаления (общая галочка в настройках — config.confirmDelete).
    if (!CFG || CFG.confirmDelete !== false) {
      const rmId = rb.dataset.remove;
      const gm = (libAllGames || libGames || []).find(x => x && x.id === rmId);
      const okDel = await otConfirm('Удалить игру из библиотеки' + (gm && gm.name ? ': «' + gm.name + '»' : '') + '?\nЗапись удаляется из библиотеки; файлы игры и кэш переводов остаются.', 'Удалить', 'Удаление игры');
      if (!okDel) return;
    }
    try {
      await api('/api/library/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: rb.dataset.remove }) });
    } catch (e) {
      // Ошибка сервера не должна оставлять клик «Удалить» без ответа (unhandled rejection).
      toast('Удалить игру не удалось: ' + e.message, 'bad');
      return;
    }
    if (selectedGame && selectedGame.id === rb.dataset.remove) clearSelectedGame();
    loadLibrary();
    return;
  }
  if (gs) {
    const gg = libGames.find(x => x.id === gs.dataset.gameset);
    if (gg) openGameModal(gg);
    return;
  }
  // Клик по строке/карточке (не по кнопкам) — выбор игры для документов перевода.
  const tr = ev.target.closest('tr[data-game-id], .lib-card[data-game-id]');
  if (tr) {
    const g = libGames.find(x => x.id === tr.dataset.gameId);
    if (g) selectGame(g);
  }
}
$('#libTable').addEventListener('click', libClick);
if ($('#libCards')) $('#libCards').addEventListener('click', libClick);

// ---------- вид списка библиотеки: таблица / карточки, настройки игры ----------
let libView = 'table';
try { const lv = localStorage.getItem('ot.libView'); if (lv === 'cards' || lv === 'table') libView = lv; } catch (e) { /* нет localStorage */ }

function libCardHtml(g) {
  return '<div class="lib-card" data-game-id="' + esc(g.id) + '">' +
    '<div class="lib-card-cover">' +
      (g.coverUrl ? '<img class="cover-thumb" loading="lazy" decoding="async" src="' + esc(g.coverUrl) + '" alt="">' : '') +
    '</div>' +
    '<div class="lib-card-name">' + esc(g.name || '') + '</div>' +
    '<div class="lib-card-path hint">' + esc(g.exe || '') + '</div>' +
    '<div class="lib-card-actions">' +
      '<button class="btn small" data-launch="' + esc(g.id) + '">▶ Запустить</button>' +
      '<button class="btn small secondary" data-gameset="' + esc(g.id) + '" title="Настройки игры">⚙</button>' +
      '<button class="btn small icon secondary" data-copypath="' + esc(g.id) + '" title="Скопировать путь к игре" aria-label="Скопировать путь к игре">⧉</button>' +
      '<button class="btn small icon danger" data-remove="' + esc(g.id) + '" title="Удалить" aria-label="Удалить">✕</button>' +
    '</div></div>';
}

function applyLibView() {
  const tblEl = $('#libTable');
  const wrap = tblEl && tblEl.closest('.table-wrap');
  const cards = $('#libCards');
  if (wrap) wrap.hidden = (libView === 'cards');
  if (cards) cards.hidden = (libView !== 'cards');
  const sel = $('#libViewSel');
  if (sel && sel.value !== libView) sel.value = libView;
}
const libViewSelEl = $('#libViewSel');
if (libViewSelEl) {
  libViewSelEl.value = libView;
  libViewSelEl.addEventListener('change', () => {
    libView = libViewSelEl.value === 'cards' ? 'cards' : 'table';
    try { localStorage.setItem('ot.libView', libView); } catch (e) { /* нет localStorage */ }
    applyLibView();
  });
}
applyLibView();

// Сортировка библиотеки (#libSortSel): сохраняем выбор, список перерисовываем из кэша.
const libSortSelEl = $('#libSortSel');
if (libSortSelEl) {
  try { const sv = localStorage.getItem('ot.libSort'); if (sv) libSortSelEl.value = sv; } catch (e) { /* нет localStorage */ }
  libSortSelEl.addEventListener('change', () => {
    try { localStorage.setItem('ot.libSort', libSortSelEl.value); } catch (e) { /* noop */ }
    if (typeof renderLibraryList === 'function') renderLibraryList();
    else loadLibrary().catch(() => { /* сервер не отвечает */ });
  });
}

// Поиск по библиотеке (#libSearch): фильтр из кэша, без запроса к серверу.
const libSearchEl = $('#libSearch');
if (libSearchEl) {
  try { const sv = localStorage.getItem('ot.libSearch'); if (sv) libSearchEl.value = sv; } catch (e) { /* нет localStorage */ }
  let libSearchTimer = 0;
  libSearchEl.addEventListener('input', () => {
    clearTimeout(libSearchTimer);
    libSearchTimer = setTimeout(() => {
      try { localStorage.setItem('ot.libSearch', libSearchEl.value); } catch (e) { /* noop */ }
      if (typeof renderLibraryList === 'function') renderLibraryList();
    }, 150);
  });
}

// ---------- настройки игры (модалка ⚙): шрифт/локаль, Godot, обложка ----------
let gmGame = null;
let gmCoverId = null;
const gmGodotMemo = {};   // id -> { entry, limit } на время сессии

function gmMsg(text, bad) {
  const el = $('#gmMsg');
  if (el) { el.textContent = text || ''; el.classList.toggle('bad', !!bad); }
}

function gmFillFonts(sel, cur) {
  if (!sel) return;
  sel.innerHTML = '';
  const o0 = document.createElement('option');
  o0.value = ''; o0.textContent = 'Как в настройках (глобальный)';
  sel.appendChild(o0);
  for (const it of fontCatalog) {
    const o = document.createElement('option');
    o.value = it.file;
    o.textContent = (it.family ? it.family + ' — ' : '') + it.file;
    sel.appendChild(o);
  }
  sel.value = cur || '';
  if (sel.selectedIndex < 0) sel.value = '';
}

function openGameModal(g) {
  if (!g) return;
  gmGame = g;
  const m = $('#gameModal');
  if (!m) return;
  const title = $('#gameModalTitle');
  if (title) title.textContent = 'Настройки игры — ' + (g.name || g.exe);
  gmFillFonts($('#gmFont'), g.fontFamily || '');
  const fs = $('#gmFontScale');
  if (fs) fs.value = (g.fontScale ? String(g.fontScale) : '');
  const lg = $('#gmLang');
  if (lg) lg.value = g.forceLocale === 'ja' ? 'ja' : (g.forceLocale === '' ? 'off' : 'default');
  const mem = gmGodotMemo[g.id] || {};
  const ge = $('#gmGodotEntry'); if (ge) ge.value = mem.entry || '';
  const gl = $('#gmGodotLimit'); if (gl) gl.value = mem.limit || '';
  const out = $('#gmGodotOut'); if (out) { out.hidden = true; out.textContent = ''; }
  const gm = $('#gmGodotMsg'); if (gm) gm.textContent = '';
  const msg = $('#gmCoverMsg'); if (msg) msg.textContent = '';
  const res = $('#gmCoverResults'); if (res) res.innerHTML = '';
  const img = $('#gmCover');
  if (img) {
    const bust = 't=' + Date.now();
    img.src = g.coverUrl ? g.coverUrl + (g.coverUrl.indexOf('?') >= 0 ? '&' : '?') + bust
      : '/api/cover?id=' + encodeURIComponent(g.id) + '&' + bust;
  }
  gmMsg('');
  m.hidden = false;
}

function closeGameModal() {
  const m = $('#gameModal');
  if (m) m.hidden = true;
  gmGame = null;
}

async function gmSave() {
  if (!gmGame) return;
  const patch = {
    fontFamily: $('#gmFont').value || '',
    fontScale: $('#gmFontScale').value === '' ? '' : parseInt($('#gmFontScale').value, 10),
    forceLocale: $('#gmLang').value
  };
  try {
    const r = await api('/api/library/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: gmGame.id, patch: patch })
    });
    gmMsg('Сохранено — применится при следующем запуске игры.');
    toast('Настройки игры сохранены.');
    if (r && r.game) {
      const i = libGames.findIndex(x => x.id === r.game.id);
      if (i >= 0) libGames[i] = r.game;
    }
    loadLibrary();
  } catch (e) { gmMsg('Ошибка: ' + e.message, true); }
}

$('#gameModalClose').addEventListener('click', closeGameModal);
$('#gameModal').addEventListener('click', ev => { if (ev.target === ev.currentTarget) closeGameModal(); });
$('#btnGmCancel').addEventListener('click', closeGameModal);
$('#btnGmSave').addEventListener('click', gmSave);

// Обложка из модалки: файл
$('#btnGmCoverFile').addEventListener('click', () => {
  if (!gmGame) return;
  gmCoverId = gmGame.id;
  const f = $('#gmCoverFile');
  if (f) f.click();
});
$('#gmCoverFile').addEventListener('change', async ev => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!f || !gmCoverId) return;
  try {
    const b64 = await fileToBase64(f);
    const upRes = await api('/api/library/cover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: gmCoverId, cover: 'data:' + (f.type || 'image/png') + ';base64,' + b64 })
    });
    $('#gmCoverMsg').textContent = 'Обложка сохранена.';
    const img = $('#gmCover');
    if (img) img.src = (upRes && upRes.coverUrl ? upRes.coverUrl + '&' : '/api/cover?id=' + encodeURIComponent(gmCoverId) + '&') + 't=' + Date.now();
    loadLibrary();
  } catch (e) { $('#gmCoverMsg').textContent = 'Ошибка: ' + e.message; }
});

// Обложка из модалки: поиск в Steam Store (сервер проксирует запрос)
async function gmCoverSearch() {
  if (!gmGame) return;
  const gid = gmGame.id; // модалку могут закрыть/переоткрыть другой игрой, пока идёт поиск
  const q = ($('#gmCoverQuery').value || '').trim();
  const res = $('#gmCoverResults');
  const msg = $('#gmCoverMsg');
  if (!q) { msg.textContent = 'Введите название игры для поиска.'; return; }
  msg.textContent = 'Ищу…';
  res.innerHTML = '';
  try {
    const r = await api('/api/cover/search?q=' + encodeURIComponent(q));
    if (!gmGame || gmGame.id !== gid) return; // модалка уже про другую игру/закрыта
    const items = (r && r.items) || [];
    if (!items.length) { msg.textContent = 'Ничего не найдено.'; return; }
    msg.textContent = 'Выберите обложку:';
    for (const it of items) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'gm-cover-item'; b.title = it.name;
      const im = document.createElement('img');
      im.src = it.img; im.alt = ''; im.loading = 'lazy';
      b.appendChild(im);
      b.addEventListener('click', async () => {
        try {
          msg.textContent = 'Скачиваю…';
          const cr = await api('/api/library/cover-url', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: gid, url: it.img })
          });
          msg.textContent = 'Обложка: ' + it.name;
          const img2 = $('#gmCover');
          if (img2) img2.src = (cr && cr.coverUrl ? cr.coverUrl + '&' : '/api/cover?id=' + encodeURIComponent(gid) + '&') + 't=' + Date.now();
          res.innerHTML = '';
          loadLibrary();
        } catch (e) { msg.textContent = 'Ошибка: ' + e.message; }
      });
      res.appendChild(b);
    }
  } catch (e) { msg.textContent = 'Ошибка: ' + e.message; }
}
$('#btnGmCoverSearch').addEventListener('click', gmCoverSearch);
$('#gmCoverQuery').addEventListener('keydown', ev => {
  if (ev.key === 'Enter') { ev.preventDefault(); gmCoverSearch(); }
});

// Godot: сборка patch.pck из модалки (tools/godot-patch-build.js на сервере)
$('#btnGodotBuild').addEventListener('click', async () => {
  if (!gmGame) return;
  const entry = ($('#gmGodotEntry').value || '').trim();
  const limit = parseInt($('#gmGodotLimit').value, 10) || 0;
  gmGodotMemo[gmGame.id] = { entry: entry, limit: limit || '' };
  const msg = $('#gmGodotMsg');
  const out = $('#gmGodotOut');
  if (!entry) { msg.textContent = 'Укажите ресурс перевода в паке (entry).'; return; }
  msg.textContent = 'Собираю patch.pck…';
  out.hidden = true; out.textContent = '';
  try {
    const r = await api('/api/godot/build', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: gmGame.id, entry: entry, limit: limit || undefined })
    });
    msg.textContent = r.ok
      ? 'Готово: ot-tr/patch.pck — игра подхватит его при запуске.'
      : 'Ошибка сборки (код ' + r.code + ').';
    out.hidden = false;
    out.textContent = (r.out || '') + (r.err ? '\n' + r.err : '');
  } catch (e) {
    msg.textContent = 'Ошибка: ' + e.message;
  }
});

// ---------- обложки игр ----------
// Upload: кнопка 📷 в строке таблицы -> скрытый file input -> base64 ->
// POST /api/library/cover {id, cover}. Показ — <img> в таблице Библиотеки
// (src=/api/cover?id=...), авто-подстановка cover.* из папки игры — на
// сервере (GET /api/cover). Web-поиск не трогаем (решение: только
// ручной upload + games/<name>/cover.jpg и оригинальные *_pic).
let pendingCoverId = null; // id игры, для которой выбран файл обложки

$('#coverFile').addEventListener('change', async ev => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = ''; // allow повторный выбор того же файла
  if (!f || !pendingCoverId) return;
  const id = pendingCoverId;
  pendingCoverId = null;
  try {
    const b64 = await fileToBase64(f);
    const r = await api('/api/library/cover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, cover: 'data:' + (f.type || 'image/png') + ';base64,' + b64 })
    });
    if (r.error) throw new Error(r.error);
    toast('Обложка сохранена.');
    loadLibrary(); // перерисовать таблицу с новой миниатюрой
  } catch (e) {
    toast('Обложка: ошибка — ' + e.message, 'bad');
  }
});

// ---------- BGM-плеер ----------
// Плейлист — GET /api/bgm/list?gameExe=... (скан папки игры на ogg/mp3/wav);
// играет <audio id="bgmAudio"> в браузерной оболочке, а не в игре.
// Состояние: текущий индекс + авто-переход по 'ended'.
const bgmState = { tracks: [], index: -1, exe: '' };
const bgmAudioEl = $('#bgmAudio');

function bgmNowPlaying() {
  const el = $('#bgmNow');
  if (!el) return;
  const t = bgmState.index >= 0 ? bgmState.tracks[bgmState.index] : null;
  el.textContent = t ? ('Сейчас играет: ' + t.name) : '';
}

function bgmMarkActive() {
  $$('#bgmList .bgm-item').forEach((el, i) => el.classList.toggle('playing', i === bgmState.index));
}

async function bgmLoadList(exe) {
  const box = $('#bgmList');
  if (!box) return;
  bgmState.exe = exe || '';
  bgmState.tracks = [];
  bgmState.index = -1;
  bgmAudioEl.pause();
  bgmAudioEl.removeAttribute('src');
  bgmNowPlaying();
  bgmMarkActive();
  if (!exe) { box.innerHTML = '<p class="hint">Выберите игру — плейлист соберётся из её папки.</p>'; return; }
  box.innerHTML = '<p class="hint">Сканирую папку игры…</p>';
  let r;
  try {
    r = await api('/api/bgm/list?gameExe=' + encodeURIComponent(exe));
  } catch (e) {
    if (bgmState.exe !== exe) return; // уже выбрана другая игра
    box.innerHTML = '<p class="hint">Ошибка списка: ' + esc(e.message) + '</p>';
    return;
  }
  if (bgmState.exe !== exe) return; // устаревший ответ — плейлист другой игры
  bgmState.tracks = r.tracks || [];
  if (!bgmState.tracks.length) {
    box.innerHTML = '<p class="hint">Аудио (ogg/mp3/wav) в папке игры не найдено.</p>';
    return;
  }
  box.innerHTML = '';
  bgmState.tracks.forEach((t, i) => {
    const div = document.createElement('div');
    div.className = 'bgm-item';
    div.textContent = t.name + '  (' + Math.round(t.size / 1024) + ' ' + tr('КБ') + ')';
    div.addEventListener('click', () => bgmPlay(i));
    box.appendChild(div);
  });
}

function bgmPlay(i) {
  if (i < 0 || i >= bgmState.tracks.length) return;
  bgmState.index = i;
  const t = bgmState.tracks[i];
  bgmAudioEl.src = t.url;
  bgmAudioEl.play().catch(() => { /* autoplay-политика: играем по клику */ });
  bgmNowPlaying();
  bgmMarkActive();
}

$('#bgmGame').addEventListener('change', ev => {
  const g = libGames.find(x => x.id === ev.target.value);
  bgmLoadList(g ? g.exe : '').catch(() => { /* сервер не отвечает */ });
});
$('#bgmPlay').addEventListener('click', () => {
  if (bgmAudioEl.paused) {
    if (bgmState.index < 0 && bgmState.tracks.length) bgmPlay(0);
    else bgmAudioEl.play().catch(() => {});
  } else bgmAudioEl.pause();
});
$('#bgmPrev').addEventListener('click', () => { if (bgmState.tracks.length) bgmPlay((bgmState.index - 1 + bgmState.tracks.length) % bgmState.tracks.length); });
$('#bgmNext').addEventListener('click', () => { if (bgmState.tracks.length) bgmPlay((bgmState.index + 1) % bgmState.tracks.length); });
$('#bgmVolume').addEventListener('input', ev => {
  bgmAudioEl.volume = Number(ev.target.value) / 100;
  try { localStorage.setItem('ot.bgmVolume', ev.target.value); } catch (e) { /* приватный режим */ }
});
// Громкость применяется сразу (раньше до первого движения ползунка играло на 100 %).
(() => {
  let v = null;
  try { v = localStorage.getItem('ot.bgmVolume'); } catch (e) { /* noop */ }
  const el = $('#bgmVolume');
  if (v !== null && v !== '' && Number.isFinite(Number(v))) el.value = v;
  bgmAudioEl.volume = Math.max(0, Math.min(1, Number(el.value) / 100));
})();
// Свой трек: файл -> data URL -> POST /api/bgm/upload (data/bgm/) -> список.
$('#btnBgmUpload').addEventListener('click', () => { const f = $('#bgmFile'); if (f) f.click(); });
$('#bgmFile').addEventListener('change', async ev => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  try {
    const b64 = await fileToBase64(f);
    const r = await api('/api/bgm/upload', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: f.name, data: 'data:' + (f.type || 'application/octet-stream') + ';base64,' + b64 })
    });
    toast('Трек добавлен: ' + ((r && r.name) || f.name));
    if (bgmState.exe) bgmLoadList(bgmState.exe);
  } catch (e) { toast('BGM: ' + e.message, 'bad'); }
});
bgmAudioEl.addEventListener('ended', () => { if (bgmState.tracks.length) bgmPlay((bgmState.index + 1) % bgmState.tracks.length); });
bgmAudioEl.addEventListener('play', () => { $('#bgmPlay').textContent = '⏸'; });
bgmAudioEl.addEventListener('pause', () => { $('#bgmPlay').textContent = '▶'; });

// Наполнить селект игр и показать плейлист выбранной игры при загрузке.
// 0.89 QA: вынесено в функцию — вызывается и при обновлении библиотеки.
function fillBgmGames() {
  return api('/api/library').then(games => {
    libGames = games; // клик по строке Библиотеки ищет игру в этом кэше
    const sel = $('#bgmGame');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';
    for (const g of games) {
      const o = document.createElement('option');
      o.value = g.id; o.textContent = g.name;
      sel.appendChild(o);
    }
    let savedId = null;
    try { savedId = localStorage.getItem('ot.selectedGame'); } catch (e) { /* нет localStorage */ }
    const wantId = (prev && games.some(x => x.id === prev)) ? prev : savedId;
    const g = (wantId && games.find(x => x.id === wantId)) || games[0] || null;
    if (g) { sel.value = g.id; if (sel.value !== prev) bgmLoadList(g.exe).catch(() => { /* сервер не отвечает */ }); }
    else $('#bgmList').innerHTML = '<p class="hint">Добавьте игру в Библиотеке — плейлист соберётся из её папки.</p>';
  }).catch(() => { /* сервер не отвечает */ });
}
fillBgmGames();

$('#addForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  try {
    const r = await addGameChecked($('#addExe').value.trim(), $('#addName').value.trim());
    if (!r) { $('#addMsg').textContent = ''; return; }   // дубликат: отмена/открыта существующая
    if (r && r.id) refreshCoverSoon(r.id); // обложка подтянется фоном
    $('#addExe').value = ''; $('#addName').value = '';
    $('#addMsg').textContent = 'добавлено';
    setTimeout(() => { $('#addMsg').textContent = ''; }, 3000);
    // Новая игра сразу выбирается после перерисовки библиотеки.
    await loadLibrary();
    if (r && r.id) { try { selectGame(r); } catch (e) { /* noop */ } }
  } catch (e) {
    $('#addMsg').textContent = 'ошибка: ' + e.message;
  }
});

// ---------- документы перевода ----------
// Импорт: file input -> base64 -> POST /api/trs/import {gameExe, file}.
// Браузерный input отдаёт File, а не путь — шлем содержимое base64,
// сервер сам декодирует (старый контракт с путём тоже поддерживается).
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onload = () => resolve(String(rd.result).split(',')[1] || ''); // отрезаем "data:...;base64,"
    rd.onerror = () => reject(rd.error || new Error('FileReader error'));
    rd.readAsDataURL(file);
  });
}

function trsDocStatus(text, bad) {
  const el = $('#trsDocMsg');
  el.textContent = text;
  el.style.color = bad ? 'var(--bad)' : 'var(--ok)';
}

$('#btnTrsImport').addEventListener('click', () => {
  if (!selectedGame) { trsDocStatus('Сначала выберите игру в Библиотеке (клик по строке).', true); return; }
  $('#trsDocFile').click(); // открываем системный выбор файла
});

$('#trsDocFile').addEventListener('change', async ev => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = ''; // allow повторный выбор того же файла
  if (!f) return;
  // Запоминаем игру: пока читается файл/идёт запрос, выбор могли сменить —
  // импорт должен уйти в ту игру, что была выбрана при открытии файла.
  const game = selectedGame;
  if (!game) { trsDocStatus('Сначала выберите игру в Библиотеке.', true); return; }
  trsDocStatus('импортирую «' + f.name + '»…');
  try {
    const b64 = await fileToBase64(f);
    const r = await api('/api/trs/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: game.exe, file: b64, confirm: true })
    });
    if (r.error) throw new Error(r.error);
    trsDocStatus('Импортировано записей: ' + r.imported + ' (кэш игры «' + game.name + '» обновлён).');
    toast('Импорт завершён: ' + r.imported + ' записей.');
  } catch (e) {
    trsDocStatus('Ошибка импорта: ' + e.message, true);
  }
});

// Экспорт: GET /api/trs/export?gameExe=... -> скачиваем JSON-словарь.
$('#btnTrsExport').addEventListener('click', async () => {
  if (!selectedGame) { trsDocStatus('Сначала выберите игру в Библиотеке (клик по строке).', true); return; }
  const game = selectedGame;
  trsDocStatus('экспортирую кэш «' + game.name + '»…');
  try {
    const res = await fetch('/api/trs/export?gameExe=' + encodeURIComponent(game.exe));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const doc = await res.json();
    if (doc && doc.error) throw new Error(doc.error);
    const n = Object.keys(doc || {}).length;
    // Скачиваем через невидимую ссылку с blob:URL — ванильный способ.
    const blob = new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ManualTransFile_' + game.name.replace(/[^\w.-]+/g, '_') + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    trsDocStatus('Экспортировано записей: ' + n + ' → ' + a.download);
  } catch (e) {
    trsDocStatus('Ошибка экспорта: ' + e.message, true);
  }
});

// Экспорт ВСЕГО текста игры для внешнего перевода (аналог exportManualTransFile):
// POST /api/game/export-text → JSON-пары {оригинал: ""} (или с текущим переводом)
// → скачиваем blob. Файл-копия пишется в data/exports/.
$('#btnTrsTextExport').addEventListener('click', async () => {
  if (!selectedGame) { trsDocStatus('Сначала выберите игру в Библиотеке (клик по строке).', true); return; }
  const game = selectedGame; // выбор могли сменить, пока идёт экспорт
  trsDocStatus('собираю текст «' + game.name + '»…');
  try {
    const r = await api('/api/game/export-text', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: game.id })
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'экспорт не удался');
    const n = Object.keys(r.doc || {}).length;
    const blob = new Blob([JSON.stringify(r.doc, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ManualTransFile_' + String(game.name).replace(/[^\w.-]+/g, '_') + '_text.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    trsDocStatus('Строк: ' + n + ' → ' + a.download +
      (r.file ? ' (копия: ' + r.file + ')' : '') + (r.note ? ' · ' + r.note : ''));
    toast('Текст экспортирован: ' + n + ' строк.');
  } catch (e) {
    trsDocStatus('Ошибка экспорта текста: ' + e.message, true);
  }
});

// ---------- редактор trs-словаря ----------
// Аналог «Исправления перевода» оригинала (collTypes.trs): список записей
// кэша выбранной игры с поиском и построчной правкой перевода. Правка
// пишет /api/trs/set — кэш читается хуком на каждое обращение, поэтому
// исправленный текст игровая сессия подхватывает сразу.
let trsDictTimer = null;

function trsDictMsg(text, bad) {
  const el = $('#trsDictMsg');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = bad ? 'var(--bad)' : 'var(--ok)';
}

async function trsDictLoad() {
  const box = $('#trsDictList');
  const cnt = $('#trsDictCount');
  if (!box) return;
  if (!selectedGame) {
    box.innerHTML = '<p class="hint">Выберите игру в Библиотеке.</p>';
    if (cnt) cnt.textContent = '';
    return;
  }
  const exe = selectedGame.exe;
  const q = ($('#trsDictQ').value || '').trim();
  let r;
  try {
    r = await api('/api/trs/list?gameExe=' + encodeURIComponent(exe) + (q ? '&q=' + encodeURIComponent(q) : ''));
  } catch (e) {
    trsDictMsg('Ошибка загрузки словаря: ' + e.message, true);
    return;
  }
  // Пока шёл запрос, могли сменить игру или строку поиска — не перетираем свежий список.
  if (!selectedGame || selectedGame.exe !== exe) return;
  if (($('#trsDictQ').value || '').trim() !== q) return;
  if (cnt) cnt.textContent = 'записей: ' + r.shown + (r.total > r.shown ? ' из ' + r.total : '') + (q ? ' (поиск: «' + q + '»)' : '');
  box.innerHTML = '';
  if (!r.entries.length) {
    box.innerHTML = '<p class="hint">Записей нет' + (q ? ' по этому запросу' : '') + '.</p>';
    return;
  }
  for (const e of r.entries) {
    const row = document.createElement('div');
    row.className = 'trs-dict-row';
    row.style.cssText = 'padding:6px 0;border-bottom:1px solid var(--border)';
    const src = document.createElement('div');
    src.className = 'hint';
    src.style.cssText = 'white-space:pre-wrap;word-break:break-word';
    src.textContent = e.text;
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = e.dst || '';
    inp.style.cssText = 'width:100%;margin:4px 0';
    inp.dataset.trsText = e.text;
    const save = document.createElement('button');
    save.className = 'btn small';
    save.textContent = 'Сохранить';
    save.addEventListener('click', async () => {
      try {
        const res = await api('/api/trs/set', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          // exe зафиксирован на момент загрузки списка: если выбор игры успели
          // сменить, правка не уйдёт в кэш чужой игры (и не упадёт на null).
          body: JSON.stringify({ gameExe: exe, text: e.text, dst: inp.value })
        });
        trsDictMsg(res.ok ? 'Перевод строки исправлен — игра подхватит его сразу.' : 'Строка не найдена в кэше (возможно, уже удалена).', !res.ok);
        toast(res.ok ? 'trs-словарь: строка исправлена.' : 'Строка не найдена.', res.ok ? '' : 'bad');
      } catch (err) { trsDictMsg('Ошибка: ' + err.message, true); }
    });
    // Enter в поле — сохранить.
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); save.click(); } });
    row.appendChild(src);
    row.appendChild(inp);
    row.appendChild(save);
    // «⟳» — перевести строку заново (обход кэша, аналог mtool_trs_retranslate):
    // POST /api/game/translate {refresh: true} → запись в кэш /api/trs/set.
    const redo = document.createElement('button');
    redo.className = 'btn small secondary';
    redo.textContent = '⟳';
    redo.title = 'Перевести строку заново (обход кэша)';
    redo.style.marginLeft = '6px';
    redo.addEventListener('click', async () => {
      redo.disabled = true;
      try {
        const res = await api('/api/game/translate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: e.text, gameExe: exe, refresh: true })
        });
        const dst = (res && res.translated) || '';
        if (res && res.error) {
          trsDictMsg('Ошибка движка: ' + String(res.error).slice(0, 200), true);
        } else if (dst && dst !== e.text) {
          inp.value = dst;
          const wr = await api('/api/trs/set', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gameExe: exe, text: e.text, dst: dst })
          });
          if (wr && wr.ok) {
            trsDictMsg('Переведено заново: «' + dst.slice(0, 60) + '».');
            toast('trs-словарь: строка переведена заново.');
          } else {
            trsDictMsg('Ошибка сохранения: ' + ((wr && wr.error) || 'строка не записана'), true);
          }
        } else {
          trsDictMsg('Движок вернул тот же текст.', true);
        }
      } catch (err) {
        trsDictMsg('Ошибка: ' + err.message, true);
      }
      redo.disabled = false;
    });
    row.appendChild(redo);
    box.appendChild(row);
  }
}

// Поиск с дебаунсом (300 мс) — не дёргаем сервер на каждый keystroke.
const trsDictQ = $('#trsDictQ');
if (trsDictQ) trsDictQ.addEventListener('input', () => {
  if (trsDictTimer) clearTimeout(trsDictTimer);
  trsDictTimer = setTimeout(trsDictLoad, 300);
});

// «Восстановить оригинал» = аналог restoreOriTrsN: чистим кэш игры.
const btnTrsDictRestore = $('#btnTrsDictRestore');
if (btnTrsDictRestore) btnTrsDictRestore.addEventListener('click', async () => {
  if (!selectedGame) { trsDictMsg('Сначала выберите игру в Библиотеке.', true); return; }
  if (!confirm('Очистить кэш переводов игры «' + selectedGame.name + '»? Хуки переведут строки заново.')) return;
  try {
    const r = await api('/api/trs/clear', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: selectedGame.exe })
    });
    trsDictMsg(r.ok ? 'Кэш очищен — оригинал восстановится по мере перевода хуками.' : 'Кэш уже пуст.');
    toast('trs-словарь: кэш игры очищен.');
    trsDictLoad();
  } catch (e) { trsDictMsg('Ошибка: ' + e.message, true); }
});

// ---------- глоссарий терминов ----------
// Термины живут на сервере (data/glossary/). Применяются автоматически:
// translateForGame накладывает их на результат перевода. UI: таблица +
// форма добавления + пакетная замена в кэше выбранной игры.
let glossaryData = { global: {}, game: {} };

function glossaryMsg(text, bad) {
  const el = $('#glossaryMsg');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = bad ? 'var(--bad)' : 'var(--ok)';
}

function renderGlossary() {
  const tbody = $('#glossaryTable tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  const rows = [];
  for (const t of Object.keys(glossaryData.global || {})) rows.push([t, glossaryData.global[t], 'глобальный']);
  for (const t of Object.keys(glossaryData.game || {})) rows.push([t, glossaryData.game[t], 'игра']);
  for (const [term, repl, scope] of rows) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td>' + esc(term) + '</td><td>' + esc(repl) + '</td><td class="hint">' + scope + '</td>' +
      '<td><button class="btn small danger" data-glossdel="' + esc(term) + '" data-glossscope="' + (scope === 'игра' ? 'game' : 'global') + '" title="' + esc(tr('Удалить')) + '" aria-label="' + esc(tr('Удалить')) + '">✕</button></td>';
    tbody.appendChild(tr);
  }
}

async function loadGlossary() {
  const exe = selectedGame ? selectedGame.exe : '';
  const r = await api('/api/glossary' + (exe ? '?gameExe=' + encodeURIComponent(exe) : ''));
  // Выбор игры мог смениться, пока шёл запрос — не перетираем свежий глоссарий.
  if ((selectedGame ? selectedGame.exe : '') !== exe) return;
  glossaryData = { global: r.global || {}, game: r.game || {} };
  renderGlossary();
}

$('#glossaryForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const term = $('#glossaryTerm').value.trim();
  const replacement = $('#glossaryReplace').value.trim();
  if (!term) { glossaryMsg('Введите термин.', true); return; }
  const perGame = $('#glossaryPerGame').checked && selectedGame;
  if ($('#glossaryPerGame').checked && !selectedGame) { glossaryMsg('Для игрового термина выберите игру в Библиотеке.', true); return; }
  try {
    await api('/api/glossary', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: perGame ? selectedGame.exe : '', term, replacement })
    });
    $('#glossaryTerm').value = ''; $('#glossaryReplace').value = '';
    glossaryMsg('Термин сохранён — применяется к переводам сразу.');
    toast('Глоссарий: термин «' + term + '» сохранён.');
    loadGlossary();
  } catch (e) { glossaryMsg('Ошибка: ' + e.message, true); }
});

$('#glossaryTable').addEventListener('click', async ev => {
  const btn = ev.target.closest('button[data-glossdel]');
  if (!btn) return;
  const term = btn.dataset.glossdel;
  // Термин уровня «игра» без выбранной игры нельзя удалять как глобальный:
  // это удалило бы одноимённый глобальный термин.
  if (btn.dataset.glossscope === 'game' && !selectedGame) {
    glossaryMsg('Сначала выберите игру в Библиотеке.', true);
    return;
  }
  const perGame = btn.dataset.glossscope === 'game' && selectedGame;
  try {
    await api('/api/glossary/remove', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: perGame ? selectedGame.exe : '', term })
    });
    glossaryMsg('Термин удалён.');
    loadGlossary();
  } catch (e) { glossaryMsg('Ошибка: ' + e.message, true); }
});

$('#glossaryBatchForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  if (!selectedGame) { glossaryMsg('Сначала выберите игру в Библиотеке.', true); return; }
  const find = $('#glossaryBatchFind').value;
  if (!find) { glossaryMsg('Поисковый запрос не может быть пустым.', true); return; }
  const replace = $('#glossaryBatchReplace').value;
  try {
    const r = await api('/api/glossary/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: selectedGame.exe, find, replace })
    });
    glossaryMsg('Пакетная замена: изменено записей — ' + r.changed + '.');
    toast('Пакетная замена в кэше: ' + r.changed + ' записей.');
  } catch (e) { glossaryMsg('Ошибка: ' + e.message, true); }
});

// : экспорт/импорт глоссария (глобальный или выбранной игры — по контексту).
$('#btnGlossaryExport').addEventListener('click', async () => {
  try {
    const exe = selectedGame ? selectedGame.exe : '';
    const r = await api('/api/glossary/export' + (exe ? '?gameExe=' + encodeURIComponent(exe) : ''));
    const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'glossary-' + (exe ? 'game' : 'global') + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    glossaryMsg('Экспортировано терминов: ' + Object.keys((r && r.terms) || {}).length + '.');
  } catch (e) { glossaryMsg('Ошибка экспорта: ' + e.message, true); }
});
$('#btnGlossaryImport').addEventListener('click', () => { const f = $('#glossaryImportFile'); if (f) f.click(); });
$('#glossaryImportFile').addEventListener('change', async ev => {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const doc = JSON.parse(await file.text());
    const exe = selectedGame ? selectedGame.exe : '';
    const r = await api('/api/glossary/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: exe, data: doc, confirm: true }) });
    glossaryMsg('Импортировано терминов: ' + r.imported + (r.skipped ? ', пропущено: ' + r.skipped : '') + '.');
    loadGlossary();
  } catch (e) { glossaryMsg('Ошибка импорта: ' + e.message, true); }
});

// Грузим глоссарий при старте и при смене выбранной игры.
loadGlossary().catch(() => { /* сервер не отвечает */ });

// ---------- сессия перевода ----------
async function refreshSession() {
  try {
    const s = await api('/api/session');
    const cs = $('#connState');
    if (cs && cs.className !== 'conn ok') { cs.textContent = 'подключено'; cs.className = 'conn ok'; }
    // 0.89 (статический аудит B-12): guard'ы — статичные элементы могут отсутствовать.
    const setTxt = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
    setTxt('#trState', s.active ? 'идёт' : 'остановлена');
    setTxt('#trCalling', s.calling);
    setTxt('#stSession', s.active ? 'идёт' : 'остановлена');
    setTxt('#stCalling', s.calling);
    // 0.86: шапка (sideState/sideSession) раньше была статичной — кнопка
    // «Начать перевод» в шапке ничего не делала.
    const ss = $('#sideState'); if (ss) ss.textContent = s.active ? 'идёт' : 'остановлена';
    const sb = $('#sideSession');
    if (sb) sb.textContent = s.active ? 'Остановить' : 'Начать перевод';
    const tbody = $('#logTable tbody');
    tbody.innerHTML = (s.logTail || []).map(e =>
      '<tr><td>' + new Date(e.t).toLocaleTimeString() + '</td><td>' + esc((e.text || '').slice(0, 80)) +
      '</td><td>' + (e.error ? '<span style="color:var(--bad)">ошибка: ' + esc(e.error) + '</span>' : esc((e.translated || '').slice(0, 80))) + '</td></tr>'
    ).join('');
    const btn = $('#btnSession');
    if (btn) btn.textContent = s.active ? 'Остановить' : 'Начать перевод';
  } catch (e) {
    const cse = $('#connState');
    if (cse) { cse.textContent = 'нет связи: ' + e.message; cse.className = 'conn bad'; }
  }
}

let sessionBusy = false;
async function toggleSession() {
  // : один запрос за раз (раньше быстрый двойной клик запускал два POST start).
  if (sessionBusy) return;
  sessionBusy = true;
  try {
    const s = await api('/api/session');
    await api('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: s.active ? 'stop' : 'start' }) });
    refreshSession();
  } catch (e) {
    const cs = $('#connState');
    if (cs) { cs.textContent = 'ошибка сессии: ' + ((e && e.message) || e); cs.className = 'conn bad'; }
  } finally { sessionBusy = false; }
}
$('#btnSession').addEventListener('click', toggleSession);
// 0.86: кнопка «Начать перевод» в шапке (#sideSession) была без обработчика.
$('#sideSession').addEventListener('click', toggleSession);

// ---------- оверлей-«плашка» ----------
// Открывает маленькое окно-попап с последней переведённой строкой
// (public/overlay.html опрашивает /api/overlay/last). Игровой хук шлёт
// строки на /api/overlay/push при env OT_OVERLAY=1. Браузерный popup
// сам always-on-top не гарантирует — окно помечено document.title
// 'OpenTranslator Overlay', а реальный TOPMOST крепит tools/overlay-topmost.ps1
// (см. hooks/overlay/README.md).
function openOverlay() {
  // 0.86: позиция/размер окна оверлея запоминаются (data/overlay.json, geo)
  // и восстанавливаются при следующем открытии; если сохранённая позиция
  // вышла за текущий экран — прижимаем к его границам.
  let feat = 'width=560,height=200,menubar=no,toolbar=no,location=no,status=no,scrollbars=no';
  try {
    const g = awaitOverlayGeo();
    if (g) feat = 'left=' + g.x + ',top=' + g.y + ',width=' + g.w + ',height=' + g.h +
      ',menubar=no,toolbar=no,location=no,status=no,scrollbars=no';
  } catch (e) { /* нет геометрии — дефолт */ }
  window.open('/overlay.html', 'ot-overlay', feat);
  // Закрепить окно поверх всех окон (Windows): POST /api/overlay/topmost.
  setTimeout(() => { api('/api/overlay/topmost', { method: 'POST' }).catch(() => {}); }, 700);
}
// Синхронное чтение сохранённой геометрии невозможно (fetch асинхронен), поэтому
// держим последнюю известную геометрию в памяти (её обновляет overlay.html).
let overlayGeoCache = null;
function loadOverlayGeo() {
  api('/api/overlay/geometry').then(r => { overlayGeoCache = (r && r.geo) || null; }).catch(() => {});
}
function awaitOverlayGeo() {
  const g = overlayGeoCache;
  if (!g) return null;
  try {
    const sw = Math.max(1, window.screen && window.screen.availWidth || 1920);
    const sh = Math.max(1, window.screen && window.screen.availHeight || 1080);
    const sl = (window.screen && window.screen.availLeft) || 0;
    const st = (window.screen && window.screen.availTop) || 0;
    const w = Math.max(240, Math.min(g.w, sw));
    const h = Math.max(80, Math.min(g.h, sh));
    const x = Math.max(sl, Math.min(g.x, sl + sw - w));
    const y = Math.max(st, Math.min(g.y, st + sh - h));
    return { x: x, y: y, w: w, h: h };
  } catch (e) { return null; }
}
loadOverlayGeo();
$('#btnOverlay').addEventListener('click', openOverlay);

// ---------- горячие клавиши UI ----------
// Alt+Shift+1..5 — Библиотека/Перевод/Инструменты/Настройки/Обзор,
// Alt+Shift+O — открыть оверлей. Выбран Alt+Shift, а не Ctrl+Shift:
// браузерные шорткаты (Chrome: Ctrl+Shift+O = менеджер закладок)
// страницей не подавляются, а Alt+Shift+цифры свободны. ev.code
// не зависит от раскладки (RU «Щ» = KeyO). С записью маппера не
// конфликтует: его capture-хендлер гасит event до нас (stopPropagation).
document.addEventListener('keydown', ev => {
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return;
  const tabs = { Digit1: 'library', Digit2: 'translate', Digit3: 'tools', Digit4: 'settings', Digit5: 'main' };
  if (tabs[ev.code]) {
    const btn = document.querySelector('.tab-btn[data-tab="' + tabs[ev.code] + '"]');
    if (btn) { ev.preventDefault(); btn.click(); }
    return;
  }
  if (ev.code === 'KeyO') { ev.preventDefault(); openOverlay(); }
});

function startPolling() {
  stopPolling();
  refreshSession();
  pollTimer = setInterval(refreshSession, 2000);
}
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
// Опрос всегда активен: статус сессии показывается и на «Главной», и на «Перевод».
startPolling();

// Селекторы движка/языков на вкладке «Перевод» меняют конфиг сразу.
for (const [id, key] of [['#trFrom', 'fromLang'], ['#trTo', 'toLang']]) {
  $(id).addEventListener('change', async () => {
    const value = $(id).value;
    try {
      await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [key]: value }) });
      if (CFG) CFG[key] = value;
    } catch (e) { toast('Ошибка: ' + e.message, 'bad'); }
  });
}
$('#trEngine').addEventListener('change', async () => {
  await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine: $('#trEngine').value }) });
  await loadConfig();
});

// ---------- ручная проверка ----------
$('#manualForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const text = $('#manualText').value;
  $('#manualOut').textContent = 'перевожу…';
  try {
    const r = await api('/api/game/translate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text, from: $('#trFrom').value, to: $('#trTo').value })
    });
    $('#manualOut').textContent = r.error ? ('ошибка движка: ' + r.error) : r.translated;
  } catch (e) {
    $('#manualOut').textContent = 'ошибка: ' + e.message;
  }
});

// ---------- трекер версий ----------

// ---------- маппер контроллеров/клавиш ----------
// Таблица «действие -> клавиша/комбинация/геймпад/оси» живёт на сервере
// (data/mappings.json, GET/POST /api/mapper) вместе с handle-конфигами
// устройств (mapping.devices). Хук игры (MV) слушает keydown по ev.code +
// модификаторам, кнопки 0..17 с порогом threshold и оси (index + sign) с
// гистерезисом. UI умеет: запись клавиши/комбинации (KeyboardEvent.code +
// Ctrl/Alt/Shift/Meta), захват кнопки/оси с реального геймпада через
// Gamepad API (gamepadconnected + navigator.getGamepads), список устройств
// (id/index/handle) и кнопку «Забыть устройство».
let mapperActions = [];    // каталог действий [{id, title}]
let mapperBindings = {};   // действие -> { key, modifiers?, gamepad?, threshold?, axes?, device? }
let mapperConflicts = [];  // конфликты привязок (сервер: Mapper.conflicts())
let mapperChecked = false; // 0.86: проверка конфликтов выполнена (успешный GET /api/mapper)
let mapperCheckError = ''; // 0.86: ошибка проверки — «конфликтов нет» не показываем
let mapperDevices = [];    // handle-конфиги устройств с сервера (mapping.devices)
let mapperRecording = null; // { action, field: 'key'|'gamepad'|'axes' } — что пишем сейчас
let mapperModalOpen = false;
let mapperModalCapture = null; // { kind:'button'|'axis', button?, index?, sign?, value?, deviceId? }
let mapperModalTimer = null;
let mapperPadTimer = null;
let mapperSeenLive = {};   // id устройств, уже отправленных addDevice на сервер
// 0.87/T-06: профиль маппера по играм. mapperProfileExe = '' — общая таблица;
// иначе exe игры — правки идут в её профиль (сервер создаёт его при первой
// записи копией общей таблицы).
let mapperProfileExe = '';
let mapperProfiles = [];   // [{ key, name, exe }] — профили игр с сервера
const MAPPER_DEVICES_LS = 'ot.mapper.devices'; // локальный кэш handle-конфигов
const MAPPER_MODIFIER_CODES = /^(Shift|Control|Alt|Meta)(Left|Right)$/;

function mapperKeyLabel(code) {
  if (!code) return '—';
  // Читаемые подписи для частых кодов; остальное — как есть.
  const map = { Space: 'Пробел', Enter: 'Enter', Escape: 'Esc', Tab: 'Tab', Backspace: 'Backspace' };
  if (map[code]) return map[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return 'Num ' + code.slice(6);
  if (/^Arrow/.test(code)) return code.replace('Arrow', '');
  return code;
}

// Подпись клавиши-комбинации: Ctrl+Shift+K.
function mapperComboLabel(b) {
  if (!b || !b.key) return '—';
  const mods = Array.isArray(b.modifiers) && b.modifiers.length ? b.modifiers.join('+') + '+' : '';
  return mods + mapperKeyLabel(b.key);
}

// Подпись оси: «ось 0+ (0.6)» / «ось 1− (0.6)».
function mapperAxesLabel(axes) {
  if (!Array.isArray(axes) || !axes.length) return '—';
  return axes.map(a =>
    'ось ' + a.index + (Number(a.sign) < 0 ? '−' : '+') +
    ' (' + (a.threshold == null ? 0.6 : a.threshold) + ')').join(', ');
}

function mapperPadLabel(b) {
  if (!b || b.gamepad == null || String(b.gamepad) === '') return '—';
  return 'кнопка ' + b.gamepad + (b.threshold != null ? ' ≥' + b.threshold : '');
}

// ---------- handle-конфиги устройств (localStorage + сервер) ----------
function mapperLocalDevices() {
  try {
    const v = JSON.parse(localStorage.getItem(MAPPER_DEVICES_LS) || '[]');
    return Array.isArray(v) ? v : [];
  } catch (e) { return []; }
}

function mapperSaveLocalDevices(list) {
  try { localStorage.setItem(MAPPER_DEVICES_LS, JSON.stringify(list || [])); } catch (e) { /* нет localStorage */ }
}

function mapperRememberDevice(d) {
  if (!d || !d.id) return;
  const list = mapperLocalDevices();
  const i = list.findIndex(x => (d.handle && x.handle === d.handle) || x.id === d.id);
  const rec = {
    id: d.id, index: d.index || 0, handle: d.handle || '',
    buttons: d.buttons || 0, axes: d.axes || 0
  };
  if (i >= 0) list[i] = rec; else list.push(rec);
  mapperSaveLocalDevices(list);
}

function mapperForgetLocalDevice(key) {
  mapperSaveLocalDevices(mapperLocalDevices().filter(x => x.handle !== key && x.id !== key));
}

function mapperDeviceHandleById(id) {
  if (!id) return '';
  const all = (mapperDevices || []).concat(mapperLocalDevices());
  const d = all.find(x => x.id === id);
  return d ? (d.handle || '') : '';
}

// Живые устройства из Gamepad API (без null-слотов).
function mapperLivePads() {
  let pads = [];
  try { pads = (navigator.getGamepads && navigator.getGamepads()) || []; } catch (e) { pads = []; }
  const out = [];
  for (const p of pads) if (p) out.push(p);
  return out;
}

// Все известные устройства: серверные handle-конфиги + локальный кэш +
// живые из Gamepad API (если ещё не попали в список).
function mapperAllDevices() {
  const out = [];
  const seen = {};
  const add = d => {
    if (!d || !d.id || seen[d.id]) return;
    seen[d.id] = true;
    out.push(d);
  };
  for (const d of mapperDevices || []) add(d);
  for (const d of mapperLocalDevices()) add(d);
  for (const p of mapperLivePads()) {
    add({
      id: p.id, index: p.index || 0, handle: mapperDeviceHandleById(p.id),
      buttons: (p.buttons || []).length, axes: (p.axes || []).length
    });
  }
  return out;
}

// Отправить живое устройство на сервер (addDevice) один раз за сессию —
// так появляется handle-конфиг в mapping.devices.
function mapperTouchDevice(p) {
  if (!p || !p.id || mapperSeenLive[p.id]) return;
  mapperSeenLive[p.id] = true;
  const rec = {
    id: p.id, index: p.index || 0,
    buttons: (p.buttons || []).length, axes: (p.axes || []).length
  };
  mapperRememberDevice(rec);
  api('/api/mapper', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addDevice: rec })
  }).then(r => {
    mapperDevices = r.devices || mapperDevices;
    const d = mapperDevices.find(x => x.id === rec.id);
    if (d) mapperRememberDevice(d);
    renderMapperDevices();
    if (mapperModalOpen) renderMapperModalDevices();
    renderMapper();
  }).catch(() => { mapperSeenLive[p.id] = false; });
}

async function loadMapper() {
  try {
    const r = await api(mapperUrl());
    mapperActions = r.actions || [];
    mapperBindings = r.mappings || {};
    mapperDevices = r.devices || [];
    mapperConflicts = r.conflicts || [];
    mapperProfiles = r.profiles || [];
    mapperChecked = true;
    mapperCheckError = '';
  } catch (e) {
    mapperChecked = false;
    mapperCheckError = String(e && e.message || e);
  }
  for (const d of mapperDevices) mapperRememberDevice(d);
  renderMapper();
  renderMapperDevices();
  renderMapperProfile();
  if (mapperModalOpen) renderMapperModalDevices();
}

// 0.87/T-06: профиль маппера по играм — URL и тело запроса с gameExe.
function mapperUrl() {
  return mapperProfileExe ? ('/api/mapper?gameExe=' + encodeURIComponent(mapperProfileExe)) : '/api/mapper';
}
function mapperReqBody(obj) {
  const out = Object.assign({}, obj || {});
  if (mapperProfileExe) out.gameExe = mapperProfileExe;
  return out;
}

// Селект «Профиль»: общая таблица + профили игр + выбранная в Библиотеке игра.
function renderMapperProfile() {
  const sel = $('#mapProfile');
  if (!sel) return;
  const cur = mapperProfileExe;
  const lower = s => String(s || '').toLowerCase();
  const opts = [{ v: '', t: 'Общий (все игры)' }];
  const seen = {};
  for (const p of (mapperProfiles || [])) {
    if (!p || !p.exe) continue;
    opts.push({ v: p.exe, t: p.name || p.exe });
    seen[lower(p.exe)] = 1;
  }
  if (selectedGame && selectedGame.exe && !seen[lower(selectedGame.exe)]) {
    opts.push({ v: selectedGame.exe, t: 'Игра: ' + (selectedGame.name || selectedGame.exe) });
    seen[lower(selectedGame.exe)] = 1;
  }
  if (cur && !seen[lower(cur)]) opts.push({ v: cur, t: cur });
  sel.innerHTML = '';
  for (const o of opts) {
    const el = document.createElement('option');
    el.value = o.v;
    el.textContent = o.t;
    sel.appendChild(el);
  }
  sel.value = cur;
  const del = $('#btnMapProfileDel');
  if (del) del.hidden = !cur;
}

function renderMapper() {
  const tbody = $('#mapperTable tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  for (const a of mapperActions) {
    const b = mapperBindings[a.id] || { key: '', gamepad: '', axes: [] };
    const rec = mapperRecording && mapperRecording.action === a.id ? mapperRecording.field : '';
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td>' + esc(a.title) + '</td>' +
      '<td><button class="btn small' + (rec === 'key' ? ' danger' : '') + '" data-map="' + esc(a.id) + '" data-field="key">' +
        (rec === 'key' ? 'нажмите клавишу… (Esc — отмена)' : esc(mapperComboLabel(b))) + '</button></td>' +
      '<td><button class="btn small' + (rec === 'gamepad' ? ' danger' : '') + '" data-map="' + esc(a.id) + '" data-field="gamepad">' +
        (rec === 'gamepad' ? 'нажмите кнопку геймпада…' : esc(mapperPadLabel(b))) + '</button></td>' +
      '<td><button class="btn small' + (rec === 'axes' ? ' danger' : '') + '" data-map="' + esc(a.id) + '" data-field="axes">' +
        (rec === 'axes' ? 'двигайте ось/триггер…' : esc(mapperAxesLabel(b.axes))) + '</button></td>' +
      '<td class="hint">' + esc(b.device || '—') + '</td>' +
      '<td><button class="btn small" data-mapclear="' + esc(a.id) + '" title="Очистить привязку">✕</button></td>';
    tbody.appendChild(tr);
  }
  // : предупреждение о конфликтах привязок (одна клавиша/кнопка/ось
  // назначена нескольким действиям — хук сработает только первое).
  // 0.86: у каждого конфликта — кнопка «Убрать <действие>» (снимает привязку
  // и повторно проверяет конфликты); если проверка не выполнилась, так и
  // говорим (пустой список = «конфликтов нет» только после успешной проверки).
  const cEl = $('#mapperConflicts');
  if (cEl) {
    if (mapperCheckError) {
      cEl.innerHTML = '<span style="color:var(--bad)">' + esc(tr('Проверка конфликтов не выполнена:') + ' ' + mapperCheckError) + '</span>';
    } else if (!mapperChecked) {
      cEl.textContent = tr('Проверка конфликтов не выполнялась.');
    } else if (!mapperConflicts.length) {
      cEl.textContent = '';
    } else {
      const typeRu = { key: 'клавиша', gamepad: 'кнопка', axis: 'ось' };
      const actTitle = (id) => { const a = mapperActions.find(x => x.id === id); return a ? a.title : id; };
      let html = '<span style="color:var(--bad)">' + esc(tr('Конфликты привязок:')) + '</span> ';
      html += mapperConflicts.map((c, ci) => {
        const acts = (c.actions || []).map(id =>
          '<button type="button" class="btn small secondary" data-mapclear="' + esc(id) + '" title="' + esc(tr('Убрать привязку чтобы устранить конфликт')) + '">' +
          esc(tr('Убрать')) + ': ' + esc(actTitle(id)) + '</button>').join(' ');
        return '<div class="hint" data-conflict="' + ci + '">' + esc((typeRu[c.type] || c.type) + ' ' + c.value + ' → ' + (c.actions || []).join(', ')) + ' ' + acts + '</div>';
      }).join('');
      cEl.innerHTML = html;
    }
  }
}

// Список устройств в карточке «Маппер» (id/index/handle + «Забыть устройство»).
function renderMapperDevices() {
  const el = $('#mapperDevicesList');
  if (!el) return;
  const rows = mapperAllDevices();
  if (!rows.length) {
    el.innerHTML = '<p class="hint">Устройства не найдены: подключите геймпад и нажмите на нём кнопку (Gamepad API).</p>';
    return;
  }
  el.innerHTML = '';
  for (const d of rows) {
    const live = mapperLivePads().some(p => p.id === d.id);
    const row = document.createElement('div');
    row.className = 'mapper-device';
    row.innerHTML =
      '<span class="mapper-device-id">' + esc(d.id) + '</span>' +
      '<span class="hint">index ' + esc(d.index || 0) + ' · handle ' + esc(d.handle || '—') +
        ' · кнопок ' + esc(d.buttons || 0) + ', осей ' + esc(d.axes || 0) +
        (live ? ' · <b>подключено</b>' : '') + '</span>' +
      '<button class="btn small" data-padforget="' + esc(d.handle || d.id) + '">Забыть устройство</button>';
    el.appendChild(row);
  }
}

function renderMapperModalDevices() {
  const el = $('#mapperModalDevices');
  if (!el) return;
  const rows = mapperAllDevices();
  if (!rows.length) {
    el.innerHTML = '<p class="hint">Подключите геймпад (нажмите на нём кнопку) — устройство появится здесь.</p>';
    return;
  }
  el.innerHTML = '';
  for (const d of rows) {
    const live = mapperLivePads().some(p => p.id === d.id);
    const row = document.createElement('div');
    row.className = 'mapper-device';
    row.innerHTML =
      '<span class="mapper-device-id">' + esc(d.id) + '</span>' +
      '<span class="hint">index ' + esc(d.index || 0) + ' · handle ' + esc(d.handle || '—') +
        (live ? ' · <b>подключено</b>' : '') + '</span>' +
      '<button class="btn small" data-padforget="' + esc(d.handle || d.id) + '">Забыть</button>';
    el.appendChild(row);
  }
}

// «Забыть устройство» — делегирование для карточки и модалки: чистим
// localStorage-кэш и handle-конфиг на сервере (mapping.devices).
document.addEventListener('click', ev => {
  const btn = ev.target.closest && ev.target.closest('button[data-padforget]');
  if (!btn) return;
  const key = btn.dataset.padforget;
  mapperForgetLocalDevice(key);
  api('/api/mapper', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ forgetDevice: key })
  }).then(r => {
    mapperDevices = r.devices || [];
    mapperMsg('Устройство забыто: ' + key);
    loadMapper().catch(() => {});
  }).catch(e => mapperMsg('ошибка: ' + e.message));
});

function mapperMsg(text) {
  const el = $('#mapperMsg');
  if (el) el.textContent = text || '';
}

// Клик по клетке — начать запись привязки (повторный клик отменяет).
// 0.86: делегирование перенесено с #mapperTable на document — кнопки
// «Убрать» у конфликтов (#mapperConflicts) лежат ВНЕ таблицы, и раньше
// клик по ним не срабатывал (обработчик был только на таблице).
document.addEventListener('click', ev => {
  const clr = ev.target.closest && ev.target.closest('button[data-mapclear]');
  if (clr) {
    mapperRecording = null;
    api('/api/mapper', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mapperReqBody({
        action: clr.dataset.mapclear,
        key: '', gamepad: '', modifiers: [], axes: [], threshold: '', device: ''
      }))
    }).then(() => { mapperMsg('Привязка очищена'); loadMapper(); }).catch(e => mapperMsg('ошибка: ' + e.message));
    return;
  }
  const btn = ev.target.closest('button[data-map]');
  if (!btn) return;
  const action = btn.dataset.map;
  const field = btn.dataset.field;
  if (mapperRecording && mapperRecording.action === action && mapperRecording.field === field) {
    mapperRecording = null; // повторный клик — отмена записи
    mapperMsg('');
  } else {
    mapperRecording = { action, field };
    const hintText = field === 'key'
      ? 'Нажмите клавишу или комбинацию (Ctrl/Alt/Shift/Meta + клавиша)… (Esc — отмена)'
      : field === 'axes' ? 'Сдвиньте ось/триггер геймпада…' : 'Нажмите кнопку геймпада…';
    mapperMsg(hintText);
    if (field === 'gamepad' || field === 'axes') mapperPadWatch(); // наблюдение за фронтом
  }
  renderMapper();
});

// Запись с клавиатуры: глобальный keydown в фазе захвата, пока идёт запись.
// Пишем KeyboardEvent.code (не зависит от раскладки — RU/JA одинаково) +
// зажатые модификаторы (комбинация Ctrl+Shift+K и т.п.).
document.addEventListener('keydown', ev => {
  if (!mapperRecording || mapperRecording.field !== 'key') return;
  if (ev.key === 'Escape') { mapperRecording = null; mapperMsg('Запись отменена'); renderMapper(); return; }
  const code = ev.code || '';
  if (!code) return;
  // Одиночный модификатор — ждём основную клавишу комбинации.
  if (MAPPER_MODIFIER_CODES.test(code)) return;
  ev.preventDefault();
  ev.stopPropagation();
  const mods = [];
  if (ev.ctrlKey) mods.push('Ctrl');
  if (ev.altKey) mods.push('Alt');
  if (ev.shiftKey) mods.push('Shift');
  if (ev.metaKey) mods.push('Meta');
  const rec = mapperRecording;
  mapperRecording = null;
  api('/api/mapper', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mapperReqBody({ action: rec.action, key: code, modifiers: mods }))
  }).then(() => {
    mapperMsg('Клавиша ' + (mods.length ? mods.join('+') + '+' : '') + mapperKeyLabel(code) + ' записана');
    loadMapper();
  }).catch(e => mapperMsg('ошибка: ' + e.message));
}, true);

// Запись геймпада: опрос кнопок и осей; фронт нажатия = привязка.
function mapperPadWatch() {
  if (mapperPadTimer) return;
  const prev = {};
  const axisArmed = {};
  mapperPadTimer = setInterval(() => {
    if (!mapperRecording || (mapperRecording.field !== 'gamepad' && mapperRecording.field !== 'axes')) {
      clearInterval(mapperPadTimer); mapperPadTimer = null; return;
    }
    const field = mapperRecording.field;
    const pads = mapperLivePads();
    for (const p of pads) mapperTouchDevice(p);
    for (const p of pads) {
      const pi = p.index || 0;
      if (field === 'gamepad' && p.buttons) {
        for (let i = 0; i < p.buttons.length; i++) {
          const pressed = !!(p.buttons[i] && p.buttons[i].pressed);
          const id = pi + ':' + i;
          if (pressed && !prev[id]) {
            const rec = mapperRecording;
            mapperRecording = null;
            const handle = mapperDeviceHandleById(p.id) || '';
            api('/api/mapper', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(mapperReqBody({ action: rec.action, gamepad: String(i), threshold: 0.5, device: handle }))
            }).then(() => { mapperMsg('Кнопка геймпада ' + i + ' записана'); loadMapper(); })
              .catch(e => mapperMsg('ошибка: ' + e.message));
            return;
          }
          prev[id] = pressed;
        }
      }
      if (field === 'axes' && p.axes) {
        for (let a = 0; a < p.axes.length; a++) {
          const v = Number(p.axes[a]) || 0;
          const id = pi + ':' + a;
          if (Math.abs(v) <= 0.5) { axisArmed[id] = true; continue; }
          if (axisArmed[id]) {
            const rec = mapperRecording;
            mapperRecording = null;
            const sign = v > 0 ? 1 : -1;
            const handle = mapperDeviceHandleById(p.id) || '';
            api('/api/mapper', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(mapperReqBody({
                action: rec.action,
                axes: [{ index: a, sign: sign, threshold: 0.6 }],
                device: handle
              }))
            }).then(() => { mapperMsg('Ось ' + a + (sign < 0 ? ' −' : ' +') + ' записана'); loadMapper(); })
              .catch(e => mapperMsg('ошибка: ' + e.message));
            return;
          }
        }
      }
    }
  }, 150);
}

// ---------- модалка «Добавить привязку» ----------
function mapperModalSetCapture(cap) {
  mapperModalCapture = cap;
  const el = $('#mapperModalCapture');
  const save = $('#btnMapperModalSave');
  if (el) {
    if (cap.kind === 'button') {
      el.textContent = 'Кнопка ' + cap.button + ' → gamepad ' + cap.button +
        ', threshold 0.5' + (cap.value != null ? ' (value ' + Number(cap.value).toFixed(2) + ')' : '');
    } else {
      el.textContent = 'Ось ' + cap.index + (cap.sign < 0 ? ' −' : ' +') + ' → axes [index ' + cap.index +
        ', sign ' + cap.sign + ', threshold 0.6] (value ' + Number(cap.value || 0).toFixed(2) + ')';
    }
  }
  if (save) save.disabled = false;
}

function openMapperModal(actionId) {
  const modal = $('#mapperModal');
  if (!modal) return;
  mapperModalOpen = true;
  mapperModalCapture = null;
  const sel = $('#mapperModalAction');
  if (sel) {
    sel.innerHTML = '';
    for (const a of mapperActions) {
      const o = document.createElement('option');
      o.value = a.id;
      o.textContent = a.title;
      sel.appendChild(o);
    }
    if (actionId) sel.value = actionId;
  }
  modal.hidden = false;
  const cap = $('#mapperModalCapture');
  if (cap) cap.textContent = 'Нажмите кнопку или сдвиньте ось/триггер на геймпаде…';
  const save = $('#btnMapperModalSave');
  if (save) save.disabled = true;
  renderMapperModalDevices();
  mapperModalWatch();
}

function closeMapperModal() {
  mapperModalOpen = false;
  mapperModalCapture = null;
  const modal = $('#mapperModal');
  if (modal) modal.hidden = true;
  if (mapperModalTimer) { clearInterval(mapperModalTimer); mapperModalTimer = null; }
}

// Слушаем реальные устройства: кнопка (front, pressed/value) или движение
// оси |value| > 0.5 (после нейтрали) → захват в mapperModalCapture.
function mapperModalWatch() {
  if (mapperModalTimer) return;
  const prev = {};       // pad:button -> было ли нажато
  const axisArmed = {};  // pad:axis -> был ли в нейтрали (|v| <= 0.5)
  mapperModalTimer = setInterval(() => {
    if (!mapperModalOpen) { clearInterval(mapperModalTimer); mapperModalTimer = null; return; }
    const pads = mapperLivePads();
    for (const p of pads) mapperTouchDevice(p);
    if (mapperModalCapture) return; // уже захватили — ждём «Сохранить»/«Отмена»
    for (const p of pads) {
      const pi = p.index || 0;
      const btns = p.buttons || [];
      for (let i = 0; i < btns.length; i++) {
        const btn = btns[i];
        const pressed = !!(btn && (btn.pressed || (typeof btn.value === 'number' && btn.value > 0.5)));
        const key = pi + ':' + i;
        if (!(key in prev)) { prev[key] = pressed; continue; } // базовая линия на открытии
        if (pressed && !prev[key]) {
          mapperModalSetCapture({
            kind: 'button', button: i, deviceId: p.id,
            value: btn && typeof btn.value === 'number' ? btn.value : 1
          });
          renderMapperDevices();
          return;
        }
        prev[key] = pressed;
      }
      const axes = p.axes || [];
      for (let a = 0; a < axes.length; a++) {
        const v = Number(axes[a]) || 0;
        const key = pi + ':' + a;
        if (!(key in axisArmed)) axisArmed[key] = Math.abs(v) <= 0.5;
        if (Math.abs(v) <= 0.5) { axisArmed[key] = true; continue; }
        if (axisArmed[key] && Math.abs(v) > 0.5) {
          mapperModalSetCapture({
            kind: 'axis', index: a, sign: v > 0 ? 1 : -1,
            value: v, deviceId: p.id
          });
          renderMapperDevices();
          return;
        }
      }
    }
  }, 100);
}

$('#btnMapperAdd').addEventListener('click', () => openMapperModal());
$('#btnMapperModalCancel').addEventListener('click', () => { closeMapperModal(); });
$('#btnMapperModalSave').addEventListener('click', () => {
  if (!mapperModalCapture) return;
  const sel = $('#mapperModalAction');
  const action = sel ? sel.value : '';
  if (!action) { mapperMsg('Выберите действие'); return; }
  const cap = mapperModalCapture;
  const handle = mapperDeviceHandleById(cap.deviceId) || '';
  const body = { action: action, device: handle };
  if (cap.kind === 'button') {
    body.gamepad = String(cap.button);
    body.threshold = 0.5;
  } else {
    body.axes = [{ index: cap.index, sign: cap.sign, threshold: 0.6 }];
  }
  api('/api/mapper', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mapperReqBody(body))
  }).then(() => {
    mapperMsg(cap.kind === 'button' ? ('Кнопка ' + cap.button + ' привязана') : ('Ось ' + cap.index + (cap.sign < 0 ? '−' : '+') + ' привязана'));
    closeMapperModal();
    loadMapper();
  }).catch(e => mapperMsg('ошибка: ' + e.message));
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && mapperModalOpen) closeMapperModal();
});

// Подключение/отключение геймпада: запоминаем handle-конфиг (localStorage +
// сервер mapping.devices) и обновляем список устройств.
window.addEventListener('gamepadconnected', ev => {
  const p = ev.gamepad;
  if (!p) return;
  mapperRememberDevice({
    id: p.id, index: p.index || 0,
    buttons: (p.buttons || []).length, axes: (p.axes || []).length,
    handle: mapperDeviceHandleById(p.id)
  });
  mapperTouchDevice(p);
  renderMapperDevices();
  if (mapperModalOpen) renderMapperModalDevices();
});
window.addEventListener('gamepaddisconnected', () => {
  renderMapperDevices();
  if (mapperModalOpen) renderMapperModalDevices();
});

$('#btnMapperReset').addEventListener('click', () => {
  api('/api/mapper', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mapperReqBody({ reset: true }))
  }).then(() => {
    mapperMsg(mapperProfileExe ? 'Профиль игры сброшен к дефолтам' : 'Дефолты восстановлены');
    loadMapper();
  }).catch(e => mapperMsg('ошибка: ' + e.message));
});

// 0.87/T-06: выбор профиля (общий / игра) и удаление профиля игры.
$('#mapProfile').addEventListener('change', ev => {
  mapperProfileExe = ev.target.value || '';
  mapperMsg(mapperProfileExe ? 'Профиль игры: ' + mapperProfileExe.split('\\').pop() : 'Общая таблица привязок');
  loadMapper().catch(() => { /* сервер не отвечает */ });
});
$('#btnMapProfileDel').addEventListener('click', () => {
  if (!mapperProfileExe) return;
  api('/api/mapper', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gameExe: mapperProfileExe, removeProfile: true })
  }).then(() => {
    mapperMsg('Профиль игры удалён — используется общая таблица');
    mapperProfileExe = '';
    loadMapper();
  }).catch(e => mapperMsg('ошибка: ' + e.message));
});

// Грузим таблицу при открытии вкладки «Настройки».
$$('.tab-btn').forEach(btn => {
  if (btn.dataset.tab === 'settings') {
    btn.addEventListener('click', () => { loadMapper().catch(() => { /* сервер не отвечает */ }); });
  }
});

// ---------- пакетный перевод ----------
let batchTimer = null;

function batchItemLine(it) {
  const mark = it.status === 'done' ? '✓' : it.status === 'error' ? '✗' : it.status === 'running' ? '…' : '·';
  const tr = it.steps && it.steps.translate;
  let trTxt = '';
  if (tr && !tr.error) {
    if (tr.engine === 'krkr') trTxt = 'krkr: ' + tr.scanned + ' файлов, переведено ' + tr.changed + (tr.via === 'xp3' ? ' (из архива)' : '');
    else if (tr.strings !== undefined) trTxt = 'строк: ' + tr.strings + ' (переведено ' + tr.translated + ', из кэша ' + tr.cached + ')';
    else trTxt = tr.note || tr.engine || '';
  } else if (tr && tr.error) {
    trTxt = 'ошибка прогрева: ' + tr.error;
  }
  const hello = it.steps && it.steps.hello;
  const helloTxt = hello && hello.ok === false ? ' · hook-hello: таймаут' : '';
  // Процент выполнения прогрева (warmStrings отдаёт {done,total}).
  let progTxt = '';
  if (it.progress && it.progress.total) {
    const pct = Math.round((it.progress.done / it.progress.total) * 100);
    progTxt = ' · ' + pct + '% (' + it.progress.done + '/' + it.progress.total + ')';
  }
  const statusTxt = it.status === 'running' ? ('шаг: ' + it.step + progTxt) : it.status + progTxt;
  return '<div>' + mark + ' <b>' + esc(it.name) + '</b> [' + esc(it.engine || '?') + '] — ' +
    esc(statusTxt) + (trTxt ? ' · ' + esc(trTxt) : '') + helloTxt +
    (it.error ? ' · <span style="color:var(--bad)">' + esc(it.error) + '</span>' : '') + '</div>';
}

async function refreshBatch() {
  try {
    const s = await api('/api/batch/status');
    const box = $('#batchStatus');
    if (!box) return;
    box.innerHTML = s.items.length ? s.items.map(batchItemLine).join('') : '';
    const active = s.running || s.items.some(i => i.status === 'running' || i.status === 'queued');
    if (active && !batchTimer) batchTimer = setInterval(refreshBatch, 1500);
    if (!active && batchTimer) { clearInterval(batchTimer); batchTimer = null; }
  } catch (e) { /* сервер не отвечает — покажем при следующем опросе */ }
}

$('#btnBatchStart').addEventListener('click', async () => {
  const games = $('#batchExes').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!games.length) { $('#batchMsg').textContent = 'добавьте exe-пути (по одному в строке)'; return; }
  $('#batchMsg').textContent = 'ставлю в очередь…';
  try {
    const r = await api('/api/batch/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ games, launch: $('#batchLaunch').checked })
    });
    $('#batchMsg').textContent = r.ok ? 'в очереди: ' + r.queued : 'ошибка: ' + (r.error || '?');
    toast(r.ok ? 'Пакетный перевод: в очереди ' + r.queued + ' игр.' : 'Пакетный перевод: ошибка.', r.ok ? '' : 'bad');
    refreshBatch();
  } catch (e) { $('#batchMsg').textContent = 'ошибка: ' + e.message; }
});

$('#btnBatchFromLib').addEventListener('click', async () => {
  try {
    const games = await api('/api/library');
    $('#batchExes').value = games.map(g => g.exe).join('\n');
    $('#batchMsg').textContent = 'из библиотеки: ' + games.length + ' игр';
  } catch (e) { $('#batchMsg').textContent = 'ошибка: ' + e.message; }
});

// : отмена очереди и очистка списка статуса.
$('#btnBatchStop').addEventListener('click', async () => {
  try {
    const r = await api('/api/batch/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    $('#batchMsg').textContent = r.ok ? ('остановка: отменено ждущих — ' + (r.cancelled || 0)) : 'ошибка остановки';
    refreshBatch();
  } catch (e) { $('#batchMsg').textContent = 'ошибка: ' + e.message; }
});
$('#btnBatchClear').addEventListener('click', async () => {
  try {
    const r = await api('/api/batch/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    $('#batchMsg').textContent = r.ok ? ('убрано из списка: ' + (r.removed || 0)) : 'ошибка очистки';
    refreshBatch();
  } catch (e) { $('#batchMsg').textContent = 'ошибка: ' + e.message; }
});

// Показать состояние очереди при загрузке (если очередь идёт — возобновить опрос).
refreshBatch();

// ---------- старт ----------
// Восстановить выбранную игру при загрузке: кнопки документов на вкладке
// «Перевод» должны работать сразу, без захода в Библиотеку.
api('/api/library').then(games => {
  libGames = games;
  fillErrGames(); // : мастер отчётов об ошибках
  let savedId = null;
  try { savedId = localStorage.getItem('ot.selectedGame'); } catch (e) { /* нет localStorage */ }
  const g = savedId && games.find(x => x.id === savedId);
  if (g) selectGame(g);
}).catch(() => { /* сервер не отвечает — ошибку покажет loadConfig ниже */ });

loadConfig().catch(e => {
  $('#connState').textContent = 'сервер не отвечает: ' + e.message;
  $('#connState').className = 'conn bad';
});

// ---------- читы ----------
// Каталог пресетов приходит с сервера; «Применить» пишет data/cheats/<hash>.json,
// хук игры подхватывает файл (boot + перепроверка раз в 2 с).
function cheatMsg(text, bad) {
  const el = $('#cheatMsg');
  el.textContent = text;
  el.style.color = bad ? 'var(--bad)' : 'var(--ok)';
}

async function loadCheats() {
  try {
    const r = await api('/api/cheats/presets');
    const sel = $('#cheatPreset');
    sel.innerHTML = '';
    for (const p of (r.presets || [])) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name + '  [' + p.engine + ']';
      sel.appendChild(o);
    }
  } catch (e) { cheatMsg('пресеты не загрузились: ' + e.message, true); }
}
loadCheats();

$('#btnCheatApply').addEventListener('click', async () => {
  if (!selectedGame) { cheatMsg('Сначала выберите игру в Библиотеке (клик по строке).', true); return; }
  const preset = $('#cheatPreset').value;
  if (!preset) { cheatMsg('Выберите пресет.', true); return; }
  cheatMsg('применяю…');
  try {
    const r = await api('/api/cheats/apply', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: selectedGame.exe, preset, confirm: true })
    });
    if (r.error) throw new Error(r.error);
    cheatMsg('Чит-файл записан (' + r.commands.length + ' команд). Хук игры подхватит его при запуске или в течение ~2 секунд.');
    toast('Чит-пресет записан: ' + r.commands.length + ' команд.');
  } catch (e) { cheatMsg('Ошибка: ' + e.message, true); }
});

$('#btnCheatClear').addEventListener('click', async () => {
  if (!selectedGame) { cheatMsg('Сначала выберите игру в Библиотеке.', true); return; }
  try {
    await api('/api/cheats/clear', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: selectedGame.exe, confirm: true })
    });
    cheatMsg('Чит-файл удалён — хук перестанет применять команды.');
  } catch (e) { cheatMsg('Ошибка: ' + e.message, true); }
});

// ---------- eval-мост MV/MZ: читы живой игры ----------
// Пресеты — GET /api/mv/presets; запуск — POST /api/mv/eval {gameExe, code}
// (хук запущенной игры опрашивает очередь раз в ~1.5 с); ответ —
// GET /api/mv/result?id=... (pending -> ждём, ok/result|error -> лог).
let mvEvalPresets = [];

function mvEvalMsg(text, bad) {
  const el = $('#mvEvalMsg');
  if (!el) return;
  el.textContent = text;
  el.style.color = bad ? 'var(--bad)' : 'var(--ok)';
}

function mvEvalAppend(text, kind) {
  const box = $('#mvEvalLog');
  if (!box) return;
  const d = document.createElement('div');
  const t = new Date();
  const hh = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') + ':' + String(t.getSeconds()).padStart(2, '0');
  d.textContent = '[' + hh + '] ' + text;
  d.style.color = (kind === true || kind === 'bad') ? 'var(--bad)' : (kind === 'hint' ? 'var(--mut)' : 'var(--ok)');
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
  while (box.children.length > 200) box.removeChild(box.firstChild);
}

async function mvEvalLoadGames() {
  try {
    const games = await api('/api/library');
    libGames = games;
    const sel = $('#mvEvalGame');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';
    for (const g of games) {
      const o = document.createElement('option');
      o.value = g.id; o.textContent = g.name;
      sel.appendChild(o);
    }
    // Приоритет: выбранная в Библиотеке -> прошлый выбор -> сохранённая -> первая.
    let want = null;
    if (selectedGame) want = games.find(x => x.id === selectedGame.id) || null;
    if (!want && prev) want = games.find(x => x.id === prev) || null;
    if (!want) {
      let saved = null;
      try { saved = localStorage.getItem('ot.selectedGame'); } catch (e) { /* нет localStorage */ }
      if (saved) want = games.find(x => x.id === saved) || null;
    }
    if (!want) want = games[0] || null;
    if (want) sel.value = want.id;
    if (!games.length) mvEvalMsg('Библиотека пуста — добавьте игру на вкладке «Библиотека».', true);
  } catch (e) { mvEvalMsg('игры не загрузились: ' + e.message, true); }
}

function mvEvalSelectGame(g) {
  const sel = $('#mvEvalGame');
  if (!sel || !g) return;
  if (Array.prototype.some.call(sel.options, o => o.value === g.id)) sel.value = g.id;
}

function mvEvalGameExe() {
  const sel = $('#mvEvalGame');
  const g = (sel && libGames.find(x => x.id === sel.value)) || selectedGame || null;
  return g ? g.exe : '';
}

function mvEvalRenderPresets(presets) {
  const box = $('#mvEvalPresets');
  if (!box) return;
  box.innerHTML = '';
  for (const p of presets) {
    const row = document.createElement('div');
    row.style.cssText = 'margin:6px 0;padding:6px 8px;border:1px solid var(--line, #2a2f3a);border-radius:6px';
    const info = document.createElement('div');
    info.innerHTML = '<b>' + esc(p.title) + '</b><br><span class="hint">' + esc(p.desc || '') + '</span>';
    row.appendChild(info);
    const bar = document.createElement('div');
    bar.style.marginTop = '4px';
    const btnOn = document.createElement('button');
    btnOn.className = 'btn small';
    btnOn.type = 'button';
    btnOn.textContent = 'Применить';
    btnOn.addEventListener('click', () => mvEvalRun(p.code, p.title));
    bar.appendChild(btnOn);
    if (p.toggle && p.toggle.off) {
      const btnOff = document.createElement('button');
      btnOff.className = 'btn small';
      btnOff.type = 'button';
      btnOff.textContent = 'Выкл';
      btnOff.style.marginLeft = '6px';
      btnOff.addEventListener('click', () => mvEvalRun(p.toggle.off, p.title + ' (выкл)'));
      bar.appendChild(btnOff);
    }
    row.appendChild(bar);
    box.appendChild(row);
  }
}

async function mvEvalLoadPresets() {
  try {
    const r = await api('/api/mv/presets');
    mvEvalPresets = r.presets || [];
    mvEvalRenderPresets(mvEvalPresets);
  } catch (e) { mvEvalMsg('пресеты не загрузились: ' + e.message, true); }
}

function mvEvalFormatResult(r) {
  if (r.ok) {
    if (r.result === null || r.result === undefined) return 'ok (результат: undefined)';
    return 'ok: ' + (typeof r.result === 'string' ? r.result : JSON.stringify(r.result));
  }
  return 'ошибка: ' + (r.error || 'неизвестно');
}

async function mvEvalRun(code, label) {
  const exe = mvEvalGameExe();
  if (!exe) { mvEvalMsg('Сначала выберите игру в Библиотеке.', true); return; }
  if (!code || !String(code).trim()) { mvEvalMsg('Пустой JS-код.', true); return; }
  const name = label || String(code).slice(0, 80);
  mvEvalMsg('отправляю команду…');
  let id;
  try {
    const r = await api('/api/mv/eval', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: exe, code: code, confirm: true })
    });
    if (r.error) throw new Error(r.error);
    id = r.id;
  } catch (e) { mvEvalMsg('Ошибка постановки команды: ' + e.message, true); return; }
  mvEvalAppend('▸ ' + name + ' [' + id + '] — в очереди', 'hint');
  // Хук опрашивает очередь раз в ~1.5 с: ждём результат до ~15 с.
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    await new Promise(res => setTimeout(res, 400));
    let rr = null, httpCode = 0;
    try {
      const resp = await fetch('/api/mv/result?id=' + encodeURIComponent(id));
      httpCode = resp.status;
      rr = await resp.json().catch(() => null); // 404 может прийти без JSON
    } catch (e) { continue; }
    if (httpCode === 404) {
      mvEvalAppend('✗ ' + name + ' [' + id + '] — id не найден', 'bad');
      mvEvalMsg('id не найден на сервере.', true);
      return;
    }
    if (httpCode !== 200 || !rr) continue;
    if (rr.pending) continue;
    mvEvalAppend((rr.ok ? '✓ ' : '✗ ') + name + ' [' + id + '] — ' + mvEvalFormatResult(rr), !rr.ok);
    mvEvalMsg(rr.ok ? 'Готово.' : 'Команда завершилась с ошибкой (см. лог).', !rr.ok);
    return;
  }
  mvEvalAppend('… ' + name + ' [' + id + '] — ответа нет (игра не запущена или хук не опрашивает очередь)', 'bad');
  mvEvalMsg('Ответа нет за 15 с: запущена ли игра и установлен ли MV-хук?', true);
}

$('#btnMvEvalRun').addEventListener('click', () => mvEvalRun($('#mvEvalCode').value, null));
$('#btnMvEvalLogClear').addEventListener('click', () => { $('#mvEvalLog').innerHTML = ''; mvEvalMsg(''); });
$('#btnMvEvalRefresh').addEventListener('click', () => { mvEvalLoadGames(); });
$('#mvEvalGame').addEventListener('change', () => mvEvalMsg(''));
mvEvalLoadGames();
mvEvalLoadPresets();
// ---------- live-редактор переменных Ren'Py ----------
// Снимок store от хука: GET /api/renpy/vars?gameExe=...; правка —
// POST /api/renpy/vars/set {gameExe, name, value|delta}, хук забирает
// команду из очереди (GET /api/renpy/commands) за ~1.5 с и возвращает
// результат, а сервер кладёт его в results[id] следующего снимка.
let rvLast = null;       // последний ответ /api/renpy/vars
let rvPending = {};      // id команды -> подпись для лога
let rvLogLines = [];     // последние строки лога карточки
let rvExe = '';          // игра, к которой относятся rvPending и лог

function rvLog(text, bad) {
  const stamp = new Date().toLocaleTimeString();
  rvLogLines.push(stamp + '  ' + text);
  if (rvLogLines.length > 20) rvLogLines = rvLogLines.slice(-20);
  const el = $('#rvLog');
  if (el) {
    el.textContent = rvLogLines.join('\n');
    el.style.color = bad ? 'var(--bad)' : '';
  }
}

function rvRender() {
  const tbody = $('#rvTable tbody');
  const status = $('#rvStatus');
  if (!tbody || !status) return;
  if (!selectedGame) {
    status.textContent = '—';
    tbody.innerHTML = '<tr><td colspan="3" class="hint">Выберите игру в Библиотеке.</td></tr>';
    return;
  }
  if (rvExe !== selectedGame.exe) {
    rvExe = selectedGame.exe; rvPending = {}; rvLogLines = [];
    const lg = $('#rvLog'); if (lg) lg.textContent = '';
  }
  const data = rvLast;
  if (!data) { status.textContent = 'загрузка…'; tbody.innerHTML = ''; return; }
  // Результаты отправленных команд (пришли в ответе снимка).
  if (data.results) {
    for (const id of Object.keys(rvPending)) {
      const r = data.results[id];
      if (!r) continue;
      if (r.ok) rvLog(rvPending[id] + ' → ok: ' + (r.value || ''));
      else rvLog(rvPending[id] + ' → ошибка: ' + (r.error || 'хук не смог'), true);
      delete rvPending[id];
    }
  }
  const vars = data.vars || {};
  const q = ($('#rvSearch').value || '').trim().toLowerCase();
  // : подписи переменных на языке интерфейса (оригинальные имена не меняются).
  const allNames = Object.keys(vars);
  if (selectedGame && allNames.length) OTLoc.ensure(selectedGame.exe, allNames.map(n => ({ name: n, kind: 'renpy' })));
  const names = allNames.filter(n => !q || n.toLowerCase().indexOf(q) >= 0 ||
    OTLoc.label(n).toLowerCase().indexOf(q) >= 0).sort();
  status.textContent = data.updatedAt
    ? ('снимок: ' + data.count + ' перем., ' + Math.max(0, Math.round(data.ageMs / 1000)) + ' с назад' +
       (data.online ? '' : ' — хук молчит'))
    : 'снимок ещё не приходил — запустите Ren\'Py-игру (хук шлёт раз в ~3 с)';
  if (!names.length) {
    tbody.innerHTML = '<tr><td colspan="3" class="hint">' +
      (data.count ? 'ничего не найдено по фильтру' : 'переменных нет') + '</td></tr>';
    return;
  }
  tbody.innerHTML = names.map(n =>
    '<tr><td title="' + esc(OTLoc.title(n)) + '"><code>' + esc(OTLoc.label(n)) + '</code>' +
    (OTLoc.label(n) !== n ? ' <span class="hint">(' + esc(n) + ')</span>' : '') + '</td><td>' + esc(vars[n]) + '</td><td>' +
    '<button class="btn small" data-rv-op="inc" data-rv-name="' + esc(n) + '">+1</button> ' +
    '<button class="btn small" data-rv-op="dec" data-rv-name="' + esc(n) + '">-1</button> ' +
    '<button class="btn small" data-rv-op="set" data-rv-name="' + esc(n) + '">Задать</button>' +
    '</td></tr>'
  ).join('');
}

async function rvLoad() {
  if (!selectedGame) { rvLast = null; rvRender(); return; }
  const exe = selectedGame.exe;
  try {
    const r = await api('/api/renpy/vars?gameExe=' + encodeURIComponent(exe));
    if (!selectedGame || selectedGame.exe !== exe) return; // ответ от другой (уже не выбранной) игры
    rvLast = r;
    rvRender();
  } catch (e) {
    if (!selectedGame || selectedGame.exe !== exe) return;
    const status = $('#rvStatus');
    if (status) status.textContent = 'сервер не отвечает: ' + e.message;
  }
}

async function rvCmd(name, payload, label) {
  if (!selectedGame) { rvLog('Сначала выберите игру в Библиотеке.', true); return; }
  try {
    const r = await api('/api/renpy/vars/set', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ gameExe: selectedGame.exe, name: name, confirm: true }, payload))
    });
    if (r.error) throw new Error(r.error);
    rvPending[r.id] = label;
    rvLog(label + ' → в очереди, жду хук…');
    setTimeout(rvLoad, 1800);
  } catch (e) { rvLog('Ошибка: ' + e.message, true); }
}

$('#rvTable').addEventListener('click', ev => {
  const btn = ev.target.closest('button[data-rv-op]');
  if (!btn) return;
  const name = btn.dataset.rvName;
  const op = btn.dataset.rvOp;
  if (op === 'inc') rvCmd(name, { delta: 1 }, name + ' += 1');
  else if (op === 'dec') rvCmd(name, { delta: -1 }, name + ' -= 1');
  else if (op === 'set') {
    const raw = ($('#rvSetValue').value || '').trim();
    if (!raw) { rvLog('Введите значение в поле «Задать значение».', true); return; }
    rvCmd(name, { value: raw }, name + ' = ' + raw);
  }
});
$('#rvSearch').addEventListener('input', rvRender);
// : обновление подписей переменных (словарь/движок/смена языка) — перерисовать таблицу.
OTLoc.onChange(() => { if (selectedGame && rvLast) rvRender(); });
// Опрос снимка, пока выбрана игра (хук шлёт снимок раз в ~3 с).
setInterval(() => { if (selectedGame) rvLoad(); }, 3000);

// ---------- AI-помощник ----------
// Чат-панель: POST /api/ai/ask {text, history} -> openai-движок из настроек.
// История — в localStorage (ot.aiChat), шлём последние 12 сообщений.
const AI_LS_KEY = 'ot.aiChat';
const AI_HISTORY_MAX = 12;

function aiLoadHistory() {
  try {
    const h = JSON.parse(localStorage.getItem(AI_LS_KEY));
    return Array.isArray(h) ? h : [];
  } catch (e) { return []; }
}
function aiSaveHistory(h) {
  try { localStorage.setItem(AI_LS_KEY, JSON.stringify(h.slice(-40))); } catch (e) { /* нет localStorage */ }
}
function aiRender() {
  const box = $('#aiChat');
  box.innerHTML = aiLoadHistory().map(m =>
    '<div class="ai-msg ' + (m.role === 'user' ? 'ai-user' : 'ai-bot') + '">' +
    '<b>' + (m.role === 'user' ? 'Вы' : 'AI') + ':</b> ' + esc(m.content) + '</div>'
  ).join('');
  box.scrollTop = box.scrollHeight;
}
aiRender();

async function aiSend() {
  const input = $('#aiInput');
  const text = input.value.trim();
  if (!text) return;
  const history = aiLoadHistory();
  history.push({ role: 'user', content: text });
  aiSaveHistory(history);
  aiRender();
  input.value = '';
  $('#aiMsg').textContent = 'советник думает…';
  // 0.92: при долгом ожидании (загрузка модели) показываем статус, а не тайм-аут.
  const waitTimer = setTimeout(() => { $('#aiMsg').textContent = 'модель загружается…'; }, 12000);
  try {
    const r = await api('/api/ai/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      timeout: AI_TIMEOUT_MS,
      body: JSON.stringify({ text, history: history.slice(-AI_HISTORY_MAX - 1) })
    });
    if (r.error) throw new Error(r.error);
    history.push({ role: 'assistant', content: String(r.reply || '') });
    aiSaveHistory(history);
    $('#aiMsg').textContent = '';
  } catch (e) {
    $('#aiMsg').textContent = 'Ошибка: ' + e.message;
  } finally {
    clearTimeout(waitTimer);
  }
  aiRender();
}
$('#btnAiSend').addEventListener('click', aiSend);
$('#aiInput').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); aiSend(); } });
$('#btnAiClear').addEventListener('click', () => {
  try { localStorage.removeItem(AI_LS_KEY); } catch (e) { /* нет localStorage */ }
  $('#aiMsg').textContent = '';
  aiRender();
});

// ---------- шрифт игры ----------
// Семейство — .ttf из data/fonts (каталог GET /api/fonts), размер —
// проценты 50..200. Швы per-engine при запуске: MV/MZ — env
// OT_FONT_SCALE (хук масштабирует Bitmap.prototype.fontSize), RGSS —
// fontScale в mkxp.json, Ren'Py — _OT_FONT_SCALE в ot_font.rpy.
let fontCatalog = []; // [{ file, family }]

async function loadFontCatalog() {
  try {
    const r = await api('/api/fonts');
    fontCatalog = (r && r.fonts) || [];
  } catch (e) {
    // Каталог не получен: не подменяем сохранённый шрифт «дефолтом».
    const cur = CFG && CFG.font && CFG.font.fontFamily;
    if (cur && !fontCatalog.some(x => x.file === cur)) fontCatalog = fontCatalog.concat({ file: cur });
  }
  fillFontForm();
  // каталог шрифтов догрузился — обновить список и в «Инструменты → Шрифт игры»
  if (typeof toolFontShow === 'function' && $('#toolFontFamily')) toolFontShow();
}

function fillFontForm() {
  const f = (CFG && CFG.font) || {};
  const sel = $('#setFontFamily');
  if (sel) {
    const cur = f.fontFamily || '';
    sel.innerHTML = '';
    const o0 = document.createElement('option');
    o0.value = ''; o0.textContent = 'По умолчанию (Unifont Smooth)';
    sel.appendChild(o0);
    for (const it of fontCatalog) {
      const o = document.createElement('option');
      o.value = it.file;
      o.textContent = (it.family ? it.family + ' — ' : '') + it.file;
      sel.appendChild(o);
    }
    sel.value = cur;
    if (sel.selectedIndex < 0) sel.value = ''; // файла нет в каталоге — дефолт
  }
  const sc = $('#setFontScale');
  if (sc) {
    let v = parseInt(f.fontScale, 10);
    if (!(v >= 50 && v <= 200)) v = 100;
    sc.value = v;
    const lab = $('#setFontScaleVal');
    if (lab) lab.textContent = String(sc.value);
  }
}

// Живая подпись слайдера.
$('#setFontScale').addEventListener('input', () => {
  const lab = $('#setFontScaleVal');
  if (lab) lab.textContent = $('#setFontScale').value;
});

$('#btnFontSave').addEventListener('click', async () => {
  const patch = {
    font: {
      fontFamily: $('#setFontFamily').value || '',
      fontScale: parseInt($('#setFontScale').value, 10) || 100
    }
  };
  try {
    await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    if (CFG) CFG.font = patch.font;
    $('#fontMsg').textContent = 'Сохранено — применится при запуске игры.';
    toast('Настройки шрифта сохранены.');
  } catch (e) {
    $('#fontMsg').textContent = 'Ошибка: ' + e.message;
  }
  setTimeout(() => { const el = $('#fontMsg'); if (el) el.textContent = ''; }, 5000);
});

// ---------- Инструменты → «Шрифт игры»: шрифт и размер для конкретной игры ----------
// Переопределяет глобальный «Шрифт игр по умолчанию» (config.font): запись
// библиотеки {fontFamily, fontScale} → /api/library/update; пусто = глобальный.
function toolFontMsg(text, bad) {
  const el = $('#toolFontMsg');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = bad ? 'var(--bad)' : 'var(--ok)';
}
function toolFontGames() { return (libAllGames || libGames || []).slice(); }
function toolFontFillGames() {
  const sel = $('#toolFontGame');
  if (!sel) return;
  const prev = sel.value;
  const games = toolFontGames();
  sel.innerHTML = '';
  const o0 = document.createElement('option');
  o0.value = ''; o0.textContent = '— выберите игру —';
  sel.appendChild(o0);
  for (const g of games) {
    const o = document.createElement('option');
    o.value = g.id; o.textContent = g.name;
    sel.appendChild(o);
  }
  if (prev && Array.prototype.some.call(sel.options, o => o.value === prev)) sel.value = prev;
}
function toolFontShow() {
  const sel = $('#toolFontGame');
  if (!sel) return;
  const g = toolFontGames().find(x => x.id === sel.value);
  gmFillFonts($('#toolFontFamily'), g ? (g.fontFamily || '') : '');
  const sc = $('#toolFontScale');
  if (sc) sc.value = (g && g.fontScale != null && g.fontScale !== '') ? String(g.fontScale) : '';
  toolFontMsg('');
}
function toolFontSelectGame(g) {
  const sel = $('#toolFontGame');
  if (!sel || !g) return;
  if (sel.options.length <= 1) toolFontFillGames();
  if (Array.prototype.some.call(sel.options, o => o.value === g.id)) { sel.value = g.id; toolFontShow(); }
}
(function initToolFont() {
  const sel = $('#toolFontGame');
  if (!sel) return;
  toolFontFillGames();
  gmFillFonts($('#toolFontFamily'), '');
  sel.addEventListener('change', toolFontShow);
  // при открытии вкладки «Инструменты» — перечитать список игр (библиотека
  // могла ещё грузиться при старте страницы).
  try {
    document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => {
      if (b.dataset.tab === 'tools') {
        toolFontFillGames(); if (sel.value) toolFontShow();
        // 0.92: панели инструментов (сохранения/совместимость/fingerprint).
        try { if (window.OTSaveEditor) OTSaveEditor.refresh(); } catch (e) { /* noop */ }
        try { if (window.OTCompat) OTCompat.refresh(); } catch (e) { /* noop */ }
        try { if (window.OTFingerprint) OTFingerprint.refresh(); } catch (e) { /* noop */ }
      }
    }));
  } catch (e) { /* noop */ }
  const save = $('#btnToolFontSave');
  if (save) save.addEventListener('click', async () => {
    const id = sel.value;
    if (!id) { toolFontMsg('Выберите игру', true); return; }
    const ff = ($('#toolFontFamily') && $('#toolFontFamily').value) || '';
    const raw = String(($('#toolFontScale') && $('#toolFontScale').value) || '').trim();
    let scVal = '';
    if (raw !== '') {
      const n = parseInt(raw, 10);
      if (!(n >= 50 && n <= 200)) { toolFontMsg('Размер: 50–200 %', true); return; }
      scVal = n;
    }
    try {
      await api('/api/library/update', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id, patch: { fontFamily: ff, fontScale: scVal } })
      });
      const g = toolFontGames().find(x => x.id === id);
      if (g) { g.fontFamily = ff; g.fontScale = scVal === '' ? null : scVal; }
      toolFontMsg('Сохранено — применится при следующем запуске игры');
    } catch (e) { toolFontMsg('Не сохранено: ' + e.message, true); }
  });
  const rst = $('#btnToolFontReset');
  if (rst) rst.addEventListener('click', async () => {
    const id = sel.value;
    if (!id) { toolFontMsg('Выберите игру', true); return; }
    try {
      await api('/api/library/update', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id, patch: { fontFamily: '', fontScale: '' } })
      });
      const g = toolFontGames().find(x => x.id === id);
      if (g) { g.fontFamily = ''; g.fontScale = null; }
      toolFontShow();
      toolFontMsg('Сброшено — будет как в настройках');
    } catch (e) { toolFontMsg('Не сброшено: ' + e.message, true); }
  });
})();

// ---------- фон/параллакс игрового окна ----------
// Настройки → POST /api/config {background:{...}}; картинки — upload в
// data/backgrounds/: GET
// /api/backgrounds, POST /api/backgrounds/upload. Хук MV/MZ получает env
// OT_BG_CONFIG + OT_BG_IMAGE при запуске игры.
let bgCatalog = []; // [{ name, url }]

async function loadBackgroundCatalog() {
  try {
    const r = await api('/api/backgrounds');
    bgCatalog = (r && r.backgrounds) || [];
  } catch (e) {
    const cur = CFG && CFG.background && CFG.background.image;
    if (cur && !bgCatalog.some(x => x.name === cur)) bgCatalog = bgCatalog.concat({ name: cur });
  }
  fillBgForm();
}

function fillBgForm() {
  const b = (CFG && CFG.background) || {};
  const en = $('#setBgEnabled');
  if (en) en.checked = !!b.enabled;
  const col = $('#setBgColor');
  if (col) col.value = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#0b0d12';
  const gr = $('#setBgGradient');
  if (gr) gr.value = b.gradient || '';
  const sel = $('#setBgImage');
  if (sel) {
    const cur = b.image || '';
    sel.innerHTML = '';
    const o0 = document.createElement('option');
    o0.value = ''; o0.textContent = '— без изображения —';
    sel.appendChild(o0);
    for (const it of bgCatalog) {
      const o = document.createElement('option');
      o.value = it.name; o.textContent = it.name;
      sel.appendChild(o);
    }
    sel.value = cur;
    if (sel.selectedIndex < 0) sel.value = '';
  }
  const setRange = (id, valId, v, dflt) => {
    const el = $('#' + id), lab = $('#' + valId);
    const n = Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : dflt;
    if (el) el.value = n;
    if (lab) lab.textContent = String(n);
  };
  setRange('setBgBlur', 'setBgBlurVal', b.blur, 0);
  setRange('setBgOpacity', 'setBgOpacityVal', b.opacity, 60);
  setRange('setBgStrength', 'setBgStrengthVal', b.parallaxStrength, 12);
  const px = $('#setBgParallax');
  if (px) px.checked = b.parallax !== false;
  updateBgPreview();
}

function bgPreviewUrl(name) {
  const it = bgCatalog.find(x => x.name === name);
  return it ? it.url : (name ? '/api/backgrounds/file?name=' + encodeURIComponent(name) : '');
}

// Превью карточки: те же слои/параметры, что у хука (цвет/градиент/картинка,
// blur, opacity, параллакс по mousemove внутри превью).
function updateBgPreview() {
  const base = $('#bgPreviewBase'), img = $('#bgPreviewImage');
  if (!base || !img) return;
  const color = ($('#setBgColor') || {}).value || '#0b0d12';
  const gradient = (($('#setBgGradient') || {}).value || '').trim();
  const name = ($('#setBgImage') || {}).value || '';
  const blur = parseInt(($('#setBgBlur') || {}).value, 10) || 0;
  const opRaw = parseInt(($('#setBgOpacity') || {}).value, 10);
  const op = Number.isFinite(opRaw) ? opRaw : 60;
  const strength = parseInt(($('#setBgStrength') || {}).value, 10) || 0;
  base.style.backgroundColor = color;
  base.style.backgroundImage = gradient || 'none';
  base.style.opacity = String(op / 100);
  base.style.filter = 'none';
  if (name) {
    img.style.display = 'block';
    img.style.backgroundImage = 'url("' + bgPreviewUrl(name).replace(/"/g, '%22') + '")';
  } else {
    img.style.display = 'none';
    img.style.backgroundImage = 'none';
  }
  const margin = Math.ceil(strength + blur * 2 + 4);
  img.style.top = '-' + margin + 'px'; img.style.left = '-' + margin + 'px';
  img.style.right = '-' + margin + 'px'; img.style.bottom = '-' + margin + 'px';
  img.style.filter = blur > 0 ? 'blur(' + blur + 'px)' : 'none';
  img.style.backdropFilter = blur > 0 ? 'blur(' + blur + 'px)' : 'none';
  img.style.opacity = String(op / 100);
}

// Живые подписи слайдеров + превью.
['setBgBlur', 'setBgOpacity', 'setBgStrength'].forEach(id => {
  const el = $('#' + id);
  if (!el) return;
  el.addEventListener('input', () => {
    const lab = $('#' + id + 'Val');
    if (lab) lab.textContent = el.value;
    updateBgPreview();
  });
});
['setBgColor', 'setBgGradient', 'setBgImage', 'setBgParallax'].forEach(id => {
  const el = $('#' + id);
  if (!el) return;
  el.addEventListener('input', updateBgPreview);
  el.addEventListener('change', updateBgPreview);
});

// Параллакс в превью: сдвиг слоя картинки по mousemove (как в хуке).
const bgPrev = $('#bgPreview');
if (bgPrev) {
  bgPrev.addEventListener('mousemove', ev => {
    if (!(($('#setBgParallax') || {}).checked)) return;
    const r = bgPrev.getBoundingClientRect();
    const nx = ((ev.clientX - r.left) / r.width) * 2 - 1;
    const ny = ((ev.clientY - r.top) / r.height) * 2 - 1;
    const s = parseInt(($('#setBgStrength') || {}).value, 10) || 0;
    const img = $('#bgPreviewImage');
    if (img) img.style.transform = 'translate3d(' + (-nx * s).toFixed(1) + 'px,' + (-ny * s).toFixed(1) + 'px,0)';
  });
  bgPrev.addEventListener('mouseleave', () => {
    const img = $('#bgPreviewImage');
    if (img) img.style.transform = 'none';
  });
}

// Upload картинки фона: file input → data URL → POST /api/backgrounds/upload
// → data/backgrounds/<name>.
const btnBgUpload = $('#btnBgUpload');
if (btnBgUpload) btnBgUpload.addEventListener('click', () => {
  const fi = $('#bgFileInput');
  if (fi) fi.click();
});
// 0.89 (статический аудит B-6): удаление загруженной картинки фона.
const btnBgDelete = $('#btnBgDelete');
if (btnBgDelete) btnBgDelete.addEventListener('click', async () => {
  const sel = $('#setBgImage');
  const name = sel ? sel.value : '';
  if (!name) { toast(tr('Изображение не выбрано'), 'bad'); return; }
  try {
    const r = await api('/api/backgrounds/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    if (r && r.ok) {
      if (CFG && CFG.background && CFG.background.image === name) CFG.background.image = '';
      toast(tr('Изображение фона удалено'));
      await loadBackgroundCatalog();
    } else toast(tr('Ошибка: ') + ((r && r.error) || 'нет ответа'), 'bad');
  } catch (e) { toast(tr('Ошибка: ') + e.message, 'bad'); }
});
const bgFileInput = $('#bgFileInput');
if (bgFileInput) bgFileInput.addEventListener('change', async ev => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  const msg = $('#bgUploadMsg');
  if (msg) msg.textContent = 'загружаю…';
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('не прочитать файл'));
      fr.readAsDataURL(f);
    });
    const r = await api('/api/backgrounds/upload', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: f.name, data: dataUrl })
    });
    if (msg) msg.textContent = 'загружено: ' + ((r && r.name) || f.name);
    await loadBackgroundCatalog();
    const sel = $('#setBgImage');
    if (sel && r && r.name) { sel.value = r.name; updateBgPreview(); }
    toast('Изображение фона загружено.');
  } catch (e) {
    if (msg) msg.textContent = 'Ошибка: ' + e.message;
  }
  setTimeout(() => { const el = $('#bgUploadMsg'); if (el) el.textContent = ''; }, 5000);
});

const btnBgSave = $('#btnBgSave');
if (btnBgSave) btnBgSave.addEventListener('click', async () => {
  const opRaw = parseInt(($('#setBgOpacity') || {}).value, 10);
  const patch = {
    background: {
      enabled: !!(($('#setBgEnabled') || {}).checked),
      image: ($('#setBgImage') || {}).value || '',
      color: ($('#setBgColor') || {}).value || '#0b0d12',
      gradient: (($('#setBgGradient') || {}).value || '').trim(),
      blur: parseInt(($('#setBgBlur') || {}).value, 10) || 0,
      opacity: Number.isFinite(opRaw) ? opRaw : 60,
      parallax: !!(($('#setBgParallax') || {}).checked),
      parallaxStrength: parseInt(($('#setBgStrength') || {}).value, 10) || 0
    }
  };
  try {
    const r = await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    if (CFG) CFG.background = (r && r.background) || patch.background;
    if (r && r.background) fillBgForm();
    $('#bgMsg').textContent = 'Сохранено — применится при запуске игры.';
    toast('Настройки фона сохранены.');
  } catch (e) {
    $('#bgMsg').textContent = 'Ошибка: ' + e.message;
  }
  setTimeout(() => { const el = $('#bgMsg'); if (el) el.textContent = ''; }, 5000);
});

// ---------- мастер отчётов об ошибках ----------
// Аналог errorReport* (308 ключей) у оригинала: форма →
// POST /api/error-report/compile (промпт + хвост строк сессии) →
// POST /api/ai/ask → показ ответа + POST /api/error-report/save
// (data/error-reports/<ts>.json).
function fillErrGames() {
  const sel = $('#errGame');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">— не выбрана —</option>';
  for (const g of libGames) {
    const o = document.createElement('option');
    o.value = g.exe;
    o.textContent = g.name || g.exe;
    sel.appendChild(o);
  }
  if (cur && libGames.some(g => g.exe === cur)) sel.value = cur; // сохранить выбор
}

// Скриншот к отчёту об ошибке: файл, Ctrl+V из буфера, снимок экрана
// (getDisplayMedia -> первый кадр -> canvas -> JPEG). Уходит в compile
// (hasShot) и в save (data URL): сервер пишет <ts>.png рядом с отчётом.
let errShotData = '';
function errShotSet(dataUrl, label) {
  errShotData = dataUrl || '';
  const box = $('#errShotPreview'), img = $('#errShotImg'), clr = $('#btnErrShotClear'), msg = $('#errShotMsg');
  if (box) box.hidden = !errShotData;
  if (img) img.src = errShotData || '';
  if (clr) clr.hidden = !errShotData;
  if (msg) msg.textContent = errShotData ? (label || 'Скриншот прикреплён.') : '';
}
$('#btnErrShotFile').addEventListener('click', () => { const f = $('#errShotFile'); if (f) f.click(); });
$('#errShotFile').addEventListener('change', async ev => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  try {
    const b64 = await fileToBase64(f);
    errShotSet('data:' + (f.type || 'image/png') + ';base64,' + b64, 'Скриншот прикреплён: ' + f.name);
  } catch (e) { toast('Скриншот: ' + e.message, 'bad'); }
});
$('#btnErrShotClear').addEventListener('click', () => errShotSet(''));
$('#btnErrShotPaste').addEventListener('click', async () => {
  try {
    if (!navigator.clipboard || !navigator.clipboard.read) throw new Error('буфер недоступен');
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = (it.types || []).find(t => t.indexOf('image/') === 0);
      if (!type) continue;
      const blob = await it.getType(type);
      const b64 = await fileToBase64(new File([blob], 'clipboard.png', { type: type }));
      errShotSet('data:' + type + ';base64,' + b64, 'Скриншот вставлен из буфера.');
      return;
    }
    $('#errShotMsg').textContent = 'В буфере нет картинки.';
  } catch (e) {
    $('#errShotMsg').textContent = 'Вставка из буфера недоступна — приложите файл или нажмите Ctrl+V.';
  }
});
// Ctrl+V в любом месте страницы: если в буфере картинка — она станет скриншотом.
document.addEventListener('paste', ev => {
  const items = (ev.clipboardData && ev.clipboardData.items) || [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.type && it.type.indexOf('image/') === 0) {
      const f = it.getAsFile();
      if (!f) continue;
      ev.preventDefault();
      fileToBase64(f).then(b64 => errShotSet('data:' + (f.type || 'image/png') + ';base64,' + b64, 'Скриншот вставлен из буфера.')).catch(() => {});
      return;
    }
  }
});
// «Снять экран»: захват экрана/окна браузером, первый кадр -> JPEG.
$('#btnErrShotScreen').addEventListener('click', async () => {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    $('#errShotMsg').textContent = 'Захват экрана недоступен в этом окне.';
    return;
  }
  let st = null;
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    st = stream;
    const v = document.createElement('video');
    v.srcObject = stream; v.muted = true;
    await new Promise((res) => { v.onloadedmetadata = res; });
    await v.play();
    await new Promise((res) => setTimeout(res, 250));
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    errShotSet(c.toDataURL('image/jpeg', 0.85), 'Скриншот экрана снят.');
  } catch (e) {
    $('#errShotMsg').textContent = 'Снимок экрана отменён или недоступен.';
  } finally {
    if (st) st.getTracks().forEach(t => { try { t.stop(); } catch (e) { /* noop */ } });
  }
});

async function errReportSend() {
  const btn = $('#btnErrReport');
  const msg = $('#errReportMsg');
  const out = $('#errReply');
  const description = ($('#errDesc').value || '').trim();
  if (!description) { msg.textContent = 'Опишите ошибку.'; return; }
  btn.disabled = true;
  msg.textContent = 'Компилирую промпт…';
  try {
    const c = await api('/api/error-report/compile', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: $('#errType').value,
        gameExe: $('#errGame').value || '',
        description: description,
        attachSession: $('#errAttachSession').checked,
        hasShot: !!errShotData
      })
    });
    if (!c || !c.ok) throw new Error((c && c.error) || 'compile failed');
    msg.textContent = 'Спрашиваю AI…';
    let reply = '';
    let askError = '';
    try {
      const r = await api('/api/ai/ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        timeout: AI_TIMEOUT_MS,
        body: JSON.stringify({ text: c.prompt })
      });
      reply = (r && r.reply) || '';
      askError = (r && r.error) || '';
    } catch (e) { askError = e.message; }
    // Показываем ответ (или ошибку движка) и сохраняем отчёт при любом
    // исходе AI — отчёт нужен и когда движок недоступен.
    out.hidden = false;
    out.textContent = reply || ('Ошибка AI: ' + askError);
    const s = await api('/api/error-report/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: $('#errType').value,
        gameExe: $('#errGame').value || '',
        gameName: c.gameName || '',
        description: description,
        prompt: c.prompt,
        reply: reply,
        error: askError,
        shot: errShotData || undefined
      })
    });
    msg.textContent = (s && s.ok)
      ? ('Ответ получен, отчёт сохранён.' + (s.shot ? ' Скриншот: ' + s.shot : ''))
      : 'Ответ получен (отчёт не сохранён).';
    $('#errDesc').value = '';
    errShotSet('');
  } catch (e) {
    msg.textContent = 'Ошибка: ' + e.message;
  }
  btn.disabled = false;
}
$('#btnErrReport').addEventListener('click', errReportSend);

// ---------- коллекции ----------
// Аналог coll-функций оригинала (collTypes, collReplaceDetails,
// collReplaceAnalysis): список/CRUD коллекций (data/collections/<id>.json),
// редактор текстом (trs: «оригинал<TAB>перевод<TAB>тег»; replace: «найти →
// заменить», regex через «/шаблон/флаги»), импорт/экспорт JSON,
// «Проанализировать» (dry-run по кэшу игры) и «Применить к игре».
let collListCache = [];   // сводки GET /api/collections
let collCurrentId = '';   // текущая выбранная коллекция ('' — новая)
let collLogLines = [];

function collLog(text, bad) {
  const d = new Date();
  const stamp = [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
  collLogLines.push(stamp + '  ' + text);
  if (collLogLines.length > 30) collLogLines = collLogLines.slice(-30);
  const el = $('#collLog');
  if (el) {
    el.textContent = collLogLines.join('\n');
    el.scrollTop = el.scrollHeight;
  }
}

function collMsg(text, bad) {
  const el = $('#collMsg');
  if (el) {
    el.textContent = text || '';
    el.className = 'hint' + (bad ? ' bad' : '');
  }
}

function collTypeHint() {
  const t = ($('#collType') || {}).value || 'trs';
  const h = $('#collHint');
  if (h) h.textContent = t === 'replace'
    ? 'найти → заменить (regex: /шаблон/флаги → замена)'
    : 'оригинал⇥перевод⇥тег (TAB между колонками)';
}

function collRenderList() {
  const sel = $('#collList');
  if (!sel) return;
  const cur = collCurrentId;
  sel.innerHTML = '<option value="">— новая —</option>';
  for (const c of collListCache) {
    const o = document.createElement('option');
    o.value = c.id;
    o.textContent = c.name + ' [' + c.type + ' · ' + c.count + ']';
    sel.appendChild(o);
  }
  sel.value = cur && collListCache.some(c => c.id === cur) ? cur : '';
}

async function collLoadList() {
  const sel = $('#collList');
  if (!sel) return;
  try {
    const r = await api('/api/collections');
    collListCache = (r && r.collections) || [];
  } catch (e) {
    collListCache = [];
    collMsg('Ошибка загрузки коллекций: ' + e.message, true);
  }
  collRenderList();
}

function collFormSet(doc, text) {
  $('#collName').value = (doc && doc.name) || '';
  $('#collDesc').value = (doc && doc.desc) || '';
  $('#collType').value = (doc && doc.type) || 'trs';
  $('#collText').value = text == null ? '' : text;
  collTypeHint();
}

function collReset() {
  collCurrentId = '';
  collFormSet({ name: '', desc: '', type: 'trs' }, '');
  const sel = $('#collList');
  if (sel) sel.value = '';
  collMsg('');
}

let collOpenSeq = 0;
async function collOpen(id) {
  const seq = ++collOpenSeq;
  if (!id) { collReset(); return; }
  try {
    const r = await api('/api/collections/' + encodeURIComponent(id));
    if (seq !== collOpenSeq) return; // уже открывают другую коллекцию
    if (!r || !r.collection) throw new Error('не найдена');
    collCurrentId = r.collection.id;
    collFormSet(r.collection, r.text);
    collRenderList();
    collMsg('Коллекция «' + r.collection.name + '» (' + r.collection.type + ').');
  } catch (e) {
    if (seq !== collOpenSeq) return;
    collMsg('Ошибка открытия коллекции: ' + e.message, true);
  }
}

function collBody(forceNew) {
  const body = {
    name: ($('#collName').value || '').trim(),
    desc: ($('#collDesc').value || '').trim(),
    type: ($('#collType').value || 'trs'),
    text: $('#collText').value || ''
  };
  if (!forceNew && collCurrentId) body.id = collCurrentId;
  return body;
}

async function collSave(forceNew) {
  const body = collBody(forceNew);
  if (!body.name) { collMsg('Введите название коллекции.', true); return; }
  try {
    const r = await api('/api/collections', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'ошибка сохранения');
    const doc = r.collection;
    collCurrentId = doc.id;
    collFormSet(doc, r.text);
    await collLoadList();
    collRenderList();
    const n = doc.type === 'replace' ? (doc.rules || []).length : (doc.entries || []).length;
    collMsg('Сохранено: «' + doc.name + '» (id ' + doc.id + ', ' + doc.type + ', записей ' + n + ').');
    collLog((forceNew ? 'Создана' : 'Сохранена') + ' коллекция «' + doc.name + '» → data/collections/' + doc.id + '.json (' + n + ')');
    toast('Коллекция сохранена.');
  } catch (e) {
    collMsg('Ошибка сохранения: ' + e.message, true);
    collLog('Ошибка сохранения: ' + e.message, true);
  }
}

async function collDelete() {
  if (!collCurrentId) { collMsg('Коллекция не выбрана.', true); return; }
  const id = collCurrentId;
  try {
    const r = await api('/api/collections/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!r || !r.ok) throw new Error((r && r.error) || 'не удалено');
    collLog('Удалена коллекция ' + id + '.');
    collReset();
    await collLoadList();
    collMsg('Коллекция удалена.');
  } catch (e) {
    collMsg('Ошибка удаления: ' + e.message, true);
  }
}

async function collAnalyze() {
  if (!selectedGame) { collMsg('Сначала выберите игру в Библиотеке.', true); return; }
  if (!collCurrentId) { collMsg('Сначала сохраните коллекцию.', true); return; }
  const game = selectedGame; // имя/путь не должны поменяться, пока идёт анализ
  try {
    const r = await api('/api/collections/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: collCurrentId, gameExe: game.exe })
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'ошибка анализа');
    collLog('Анализ «' + collCurrentId + '» (' + r.type + ') по игре «' + game.name + '»: затронет строк ' +
      r.affected + ' из ' + r.total + ' (операций: ' + r.changes + (r.added ? ', новых: ' + r.added : '') + ')');
    for (const p of (r.preview || [])) {
      collLog('  [' + p.kind + '] ' + String(p.text).slice(0, 60) + ': «' + String(p.before).slice(0, 60) + '» → «' + String(p.after).slice(0, 60) + '»');
    }
    collMsg('Анализ (dry-run): строк кэша затронет ' + r.affected + ' из ' + r.total + '.');
  } catch (e) {
    collMsg('Ошибка анализа: ' + e.message, true);
  }
}

async function collApply() {
  if (!selectedGame) { collMsg('Сначала выберите игру в Библиотеке.', true); return; }
  if (!collCurrentId) { collMsg('Сначала сохраните коллекцию.', true); return; }
  const game = selectedGame; // фиксируем игру на время запроса
  try {
    const r = await api('/api/collections/apply', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: collCurrentId, gameExe: game.exe, confirm: true })
    });
    if (!r || !r.ok) throw new Error((r && r.error) || 'ошибка применения');
    collLog('Применено «' + collCurrentId + '» (' + r.type + ') к «' + game.name + '»: применено ' +
      r.applied + ', изменено строк ' + r.changed + (r.added ? ', добавлено ' + r.added : '') + ' (в кэше ' + r.total + ' строк)');
    collMsg('Применено: ' + r.applied + ', изменено строк: ' + r.changed + '.');
    toast('Коллекция применена к игре.');
  } catch (e) {
    collMsg('Ошибка применения: ' + e.message, true);
    collLog('Ошибка применения: ' + e.message, true);
  }
}

const collListEl = $('#collList');
if (collListEl) {
  collListEl.addEventListener('change', () => { collOpen(collListEl.value).catch(() => {}); });
  $('#collType').addEventListener('change', collTypeHint);
  $('#btnCollNew').addEventListener('click', () => { collReset(); collMsg('Новая коллекция: заполните поля и нажмите «Сохранить».'); });
  $('#btnCollSave').addEventListener('click', () => collSave(false));
  $('#btnCollDelete').addEventListener('click', () => collDelete());
  $('#btnCollExport').addEventListener('click', async () => {
    if (!collCurrentId) { collMsg('Коллекция не выбрана.', true); return; }
    try {
      const res = await fetch('/api/collections/export?id=' + encodeURIComponent(collCurrentId));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const doc = await res.json();
      const blob = new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'collection_' + collCurrentId + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      collLog('Экспортирована коллекция ' + collCurrentId + ' → ' + a.download);
      collMsg('Экспортировано → ' + a.download);
    } catch (e) {
      collMsg('Ошибка экспорта: ' + e.message, true);
      collLog('Ошибка экспорта: ' + e.message, true);
    }
  });
  $('#btnCollImport').addEventListener('click', () => $('#collFile').click());
  $('#collFile').addEventListener('change', async ev => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    try {
      const b64 = await fileToBase64(f);
      const r = await api('/api/collections/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: b64 })
      });
      if (!r || !r.ok) throw new Error((r && r.error) || 'импорт не удался');
      collCurrentId = r.id;
      collFormSet(r.collection, r.text);
      await collLoadList();
      collRenderList();
      collLog('Импортирована коллекция «' + r.collection.name + '» из «' + f.name + '» (id ' + r.id + ')');
      collMsg('Импортировано: ' + r.collection.name + ' (' + r.id + ').');
      toast('Коллекция импортирована.');
    } catch (e) {
      collMsg('Ошибка импорта: ' + e.message, true);
      collLog('Ошибка импорта: ' + e.message, true);
    }
  });
  $('#btnCollAnalyze').addEventListener('click', () => collAnalyze());
  $('#btnCollApply').addEventListener('click', () => collApply());
  collTypeHint();
  collLoadList().catch(() => {});
}
// ---------- файловый менеджер ----------
// Карточка «Файловый менеджер» на вкладке «Перевод»: песочница — папка
// выбранной игры; GET /api/fm/list|read|search|archives|archive/list|archive/read,
// POST /api/fm/write|rename|mkdir|delete. Сохранение — с авто-бэкапом
// .otbak, удаление — перенос в .trash/ под корнем игры.
const FM = {
  gameExe: '', dir: '', entries: [], file: null, binary: false, encoding: 'utf8',
  view: 'list', archive: '', archiveEntries: []
};
// Номера последних запросов: ответ на устаревший запрос отбрасывается.
const FM_SEQ = { list: 0, file: 0, arc: 0, entry: 0 };

function fmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' ' + tr('Б');
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' ' + tr('КБ');
  return (n / 1024 / 1024).toFixed(1) + ' ' + tr('МБ');
}

function fmLog(text, bad) {
  const el = $('#fmLog');
  if (el) {
    el.textContent = new Date().toLocaleTimeString() + '  ' + text;
    el.style.color = bad ? 'var(--bad)' : '';
  }
  if (bad) toast(text, 'bad');
}
function fmStatus(text) {
  const el = $('#fmStatus');
  if (el) el.textContent = text || '';
}

// fetch с текстом ошибки от сервера ({ok:false,error} или HTTP-код).
async function fmCall(url, opts) {
  const res = await fetch(url, opts);
  let j = null;
  try { j = await res.json(); } catch (e) { /* не JSON */ }
  if (!res.ok || (j && j.ok === false)) {
    throw new Error((j && j.error) || ('HTTP ' + res.status));
  }
  return j;
}
const fmE = encodeURIComponent;
function fmQ(extra) {
  return 'gameExe=' + fmE(FM.gameExe || '') + (extra ? '&' + extra : '');
}

async function fmLoadGames() {
  try {
    const games = await api('/api/library');
    libGames = games;
    const sel = $('#fmGame');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';
    for (const g of games) {
      const o = document.createElement('option');
      o.value = g.id; o.textContent = g.name;
      sel.appendChild(o);
    }
    let want = null;
    if (selectedGame) want = games.find(x => x.id === selectedGame.id) || null;
    if (!want && prev) want = games.find(x => x.id === prev) || null;
    if (!want) {
      let saved = null;
      try { saved = localStorage.getItem('ot.selectedGame'); } catch (e) { /* нет localStorage */ }
      if (saved) want = games.find(x => x.id === saved) || null;
    }
    if (!want) want = games[0] || null;
    if (want) sel.value = want.id;
    fmOnGame();
  } catch (e) { fmStatus('игры не загрузились: ' + e.message); }
}

function fmGameExe() {
  const sel = $('#fmGame');
  const g = (sel && libGames.find(x => x.id === sel.value)) || null;
  return g ? g.exe : '';
}
function fmSelectGame(g) {
  const sel = $('#fmGame');
  if (!sel || !g) return;
  if (Array.prototype.some.call(sel.options, o => o.value === g.id)) {
    if (sel.value !== g.id) { sel.value = g.id; fmOnGame(); }
  }
}

function fmResetView() {
  FM.file = null; FM.binary = false;
  const fn = $('#fmFileName'); if (fn) fn.textContent = 'файл не выбран';
  const ta = $('#fmContent'); if (ta) { ta.hidden = false; ta.value = ''; }
  const bm = $('#fmBinaryMsg'); if (bm) { bm.hidden = true; bm.textContent = ''; }
  const sv = $('#btnFmSave'); if (sv) sv.disabled = false;
  const av = $('#fmArchiveView'); if (av) { av.style.display = 'none'; av.textContent = ''; }
}

function fmOnGame() {
  FM.gameExe = fmGameExe();
  FM.dir = ''; FM.view = 'list'; FM.entries = [];
  fmResetView();
  const listEl = $('#fmList');
  const arcEl = $('#fmArchive');
  if (!FM.gameExe) {
    if (listEl) listEl.innerHTML = '<div class="hint">Выберите игру.</div>';
    if (arcEl) arcEl.innerHTML = '';
    fmStatus('');
    return;
  }
  fmStatus('загрузка…');
  fmLoad('').catch(e => fmLog('Ошибка списка: ' + e.message, true));
  fmLoadArchives().catch(e => { const m = $('#fmArchiveMsg'); if (m) m.textContent = 'архивы: ' + e.message; });
}

async function fmLoad(dir) {
  if (!FM.gameExe) return;
  // Фиксируем игру на время запроса: при быстром переключении игры старый
  // ответ не должен подставить файлы чужой игры (иначе Save уйдёт не туда).
  const exe = FM.gameExe;
  const seq = ++FM_SEQ.list;
  const r = await fmCall('/api/fm/list?' + fmQ('dir=' + fmE(dir || '')));
  if (FM.gameExe !== exe || seq !== FM_SEQ.list) return;
  FM.dir = r.dir || '';
  FM.entries = r.entries || [];
  FM.view = 'list';
  const p = $('#fmPath');
  if (p) p.value = FM.dir;
  fmRenderList();
  const crumb = (r.rootName || tr('игра')) + (FM.dir ? ' / ' + FM.dir.split('/').join(' / ') : ' / ' + tr('корень'));
  fmStatus(crumb + ' · ' + FM.entries.length + ' ' + tr('эл.'));
  fmLoadBackups();
}

function fmItemHtml(e, path) {
  const icon = e.type === 'dir' ? '📁' : (e.type === 'link' ? '🔗' : '📄');
  const size = e.type === 'dir' ? '' : fmtSize(e.size);
  return '<div class="fm-item" data-fm-type="' + esc(e.type) + '" data-fm-path="' + esc(path) + '">' +
    '<span>' + icon + '</span><span class="fm-name">' + esc(e.name) + '</span>' +
    '<span class="fm-size">' + esc(size) + '</span></div>';
}

function fmRenderList() {
  const el = $('#fmList');
  if (!el) return;
  let html = '';
  if (FM.dir) html += '<div class="fm-item" data-fm-up="1"><span>↩</span><span class="fm-name">.. (вверх)</span></div>';
  html += FM.entries.map(e => fmItemHtml(e, FM.dir ? FM.dir + '/' + e.name : e.name)).join('');
  if (!FM.entries.length) html += '<div class="hint" style="padding:6px">пусто</div>';
  el.innerHTML = html;
  el.style.display = 'block';
  if (FM.file) {
    $$('#fmList .fm-item').forEach(x => x.classList.toggle('sel', x.dataset.fmPath === FM.file));
  }
}

function fmRenderSearch(entries, truncated) {
  const el = $('#fmList');
  if (!el) return;
  FM.view = 'search';
  let html = entries.map(e => fmItemHtml(e, e.path)).join('');
  if (!entries.length) html = '<div class="hint" style="padding:6px">ничего не найдено</div>';
  el.innerHTML = html;
  el.style.display = 'block';
  fmStatus('найдено: ' + entries.length + (truncated ? ' (список обрезан)' : ''));
}

async function fmOpen(file) {
  if (!FM.gameExe) return;
  const exe = FM.gameExe;
  const seq = ++FM_SEQ.file;
  try {
    const r = await fmCall('/api/fm/read?' + fmQ('file=' + fmE(file)));
    if (FM.gameExe !== exe || seq !== FM_SEQ.file) return; // игра уже сменилась — файл не из неё
    FM.file = r.file; FM.binary = !!r.binary; FM.encoding = r.encoding || 'utf8';
    const fn = $('#fmFileName');
    if (fn) fn.textContent = r.file + ' — ' + fmtSize(r.size) + (r.encoding ? ' · ' + r.encoding : '');
    const ta = $('#fmContent'), bm = $('#fmBinaryMsg');
    if (r.binary) {
      if (ta) { ta.hidden = true; ta.value = ''; }
      if (bm) {
        bm.hidden = false;
        bm.textContent = 'Бинарный файл (' + fmtSize(r.size) + ') — текстовый редактор недоступен. Можно переименовать или удалить.';
      }
      const sv = $('#btnFmSave'); if (sv) sv.disabled = true;
    } else {
      if (ta) { ta.hidden = false; ta.value = r.text == null ? '' : r.text; }
      if (bm) { bm.hidden = true; bm.textContent = ''; }
      const sv = $('#btnFmSave'); if (sv) sv.disabled = false;
    }
    $$('#fmList .fm-item').forEach(x => x.classList.toggle('sel', x.dataset.fmPath === file));
  } catch (e) { fmLog('Ошибка чтения: ' + e.message, true); }
}

async function fmSave() {
  if (!FM.file) { fmLog('Файл не выбран.', true); return; }
  try {
    const r = await fmCall('/api/fm/write', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gameExe: FM.gameExe, file: FM.file, content: $('#fmContent').value,
        encoding: FM.encoding === 'utf-16le' ? 'utf16le' : 'utf8', confirm: true
      })
    });
    fmLog('Сохранено: ' + r.file + ' (' + fmtSize(r.size) + ')' +
      (r.backup ? ' · бэкап ' + r.backup : '') + (r.created ? ' · новый файл' : ''));
    await fmLoad(FM.dir);
  } catch (e) { fmLog('Ошибка сохранения: ' + e.message, true); }
}

async function fmRename() {
  if (!FM.file) { fmLog('Файл не выбран.', true); return; }
  const base = FM.file.split('/').pop();
  const nn = window.prompt('Новое имя:', base);
  if (!nn || nn === base) return;
  const dir = FM.file.indexOf('/') >= 0 ? FM.file.slice(0, FM.file.lastIndexOf('/')) : '';
  const to = dir ? dir + '/' + nn : nn;
  try {
    const r = await fmCall('/api/fm/rename', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: FM.gameExe, from: FM.file, to: to, confirm: true })
    });
    fmLog('Переименовано: ' + r.from + ' → ' + r.to);
    fmResetView();
    await fmLoad(FM.dir);
  } catch (e) { fmLog('Ошибка переименования: ' + e.message, true); }
}

async function fmMkdir() {
  const name = window.prompt('Имя новой папки (можно с подпапками: a/b):', '');
  if (!name) return;
  const dir = FM.dir ? FM.dir + '/' + name : name;
  try {
    const r = await fmCall('/api/fm/mkdir', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: FM.gameExe, dir: dir, confirm: true })
    });
    fmLog('Папка: ' + r.dir + (r.created ? ' — создана' : ' — уже была'));
    await fmLoad(FM.dir);
  } catch (e) { fmLog('Ошибка создания папки: ' + e.message, true); }
}

async function fmDelete() {
  if (!FM.file) { fmLog('Файл не выбран.', true); return; }
  if (!window.confirm('Перенести в .trash/: ' + FM.file + '?')) return;
  try {
    const r = await fmCall('/api/fm/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: FM.gameExe, file: FM.file, confirm: true })
    });
    fmLog('Удалено: ' + r.file + ' → ' + r.trashedTo);
    fmResetView();
    await fmLoad(FM.dir);
  } catch (e) { fmLog('Ошибка удаления: ' + e.message, true); }
}

async function fmSearchRun() {
  const q = ($('#fmSearch').value || '').trim();
  if (!q) { fmLoad(FM.dir).catch(e => fmLog(e.message, true)); return; }
  const exe = FM.gameExe;
  const seq = ++FM_SEQ.list; // поиск и листинг рисуют в одном списке
  try {
    const r = await fmCall('/api/fm/search?' + fmQ('q=' + fmE(q)));
    if (FM.gameExe !== exe || seq !== FM_SEQ.list) return; // устаревший ответ другой игры
    fmRenderSearch(r.entries || [], r.truncated);
  } catch (e) { fmLog('Ошибка поиска: ' + e.message, true); }
}

async function fmLoadArchives() {
  if (!FM.gameExe) return;
  const exe = FM.gameExe;
  const r = await fmCall('/api/fm/archives?' + fmQ());
  if (FM.gameExe !== exe) return; // игра сменилась, пока шёл запрос
  const sel = $('#fmArchive');
  if (!sel) return;
  const arcs = r.archives || [];
  sel.innerHTML = '';
  if (!arcs.length) {
    const o = document.createElement('option');
    o.value = ''; o.textContent = '— архивов нет —';
    sel.appendChild(o);
    FM.archive = '';
    const m = $('#fmArchiveMsg'); if (m) m.textContent = '';
    const ae = $('#fmArchiveEntries'); if (ae) ae.style.display = 'none';
    const av = $('#fmArchiveView'); if (av) av.style.display = 'none';
    return;
  }
  for (const a of arcs) {
    const o = document.createElement('option');
    o.value = a.path;
    o.textContent = a.path + ' (' + fmtSize(a.size) + ', ' + a.kind + ')';
    sel.appendChild(o);
  }
  FM.archive = arcs[0].path;
  const ae = $('#fmArchiveEntries'); if (ae) ae.style.display = 'none';
  const av = $('#fmArchiveView'); if (av) av.style.display = 'none';
  const m = $('#fmArchiveMsg');
  if (m) m.textContent = arcs.length + ' архив(ов) в папке игры';
}

async function fmArchiveOpen() {
  const sel = $('#fmArchive');
  const archive = (sel && sel.value) || '';
  if (!FM.gameExe || !archive) { const m = $('#fmArchiveMsg'); if (m) m.textContent = 'выберите архив'; return; }
  FM.archive = archive;
  const exe = FM.gameExe;
  const seq = ++FM_SEQ.arc;
  FM_SEQ.entry++; // чтение записи прежнего архива больше не нужно
  const m = $('#fmArchiveMsg');
  if (m) m.textContent = 'открываю ' + archive + '…';
  try {
    const r = await fmCall('/api/fm/archive/list?' + fmQ('archive=' + fmE(archive)));
    if (FM.gameExe !== exe || seq !== FM_SEQ.arc) return;
    FM.archiveEntries = r.entries || [];
    if (m) m.textContent = archive + ' [' + r.kind + '] · записей: ' + FM.archiveEntries.length;
    const el = $('#fmArchiveEntries');
    if (el) {
      el.style.display = 'block';
      el.innerHTML = FM.archiveEntries.map(e => {
        const size = fmtSize(e.size) + (e.encrypted ? ' 🔒' : '') + (e.deleted || e.removed ? ' (удалено)' : '');
        return '<div class="fm-item" data-fm-arc-entry="' + esc(e.name) + '">' +
          '<span>📦</span><span class="fm-name">' + esc(e.name) + '</span>' +
          '<span class="fm-size">' + esc(size) + '</span></div>';
      }).join('') || '<div class="hint" style="padding:6px">записей нет</div>';
    }
    const av = $('#fmArchiveView');
    if (av) { av.style.display = 'none'; av.textContent = ''; }
  } catch (e) {
    if (FM.gameExe !== exe || seq !== FM_SEQ.arc) return;
    if (m) m.textContent = 'ошибка: ' + e.message;
    fmLog('Архив: ' + e.message, true);
  }
}

async function fmArchiveRead(entry) {
  if (!FM.gameExe || !FM.archive || !entry) return;
  const av = $('#fmArchiveView');
  const exe = FM.gameExe;
  const seq = ++FM_SEQ.entry;
  try {
    const r = await fmCall('/api/fm/archive/read?' + fmQ('archive=' + fmE(FM.archive) + '&entry=' + fmE(entry)));
    if (FM.gameExe !== exe || seq !== FM_SEQ.entry) return;
    if (av) {
      av.style.display = 'block';
      av.style.whiteSpace = 'pre-wrap';
      if (r.binary) av.textContent = '📦 ' + r.entry + ' — бинарная запись (' + fmtSize(r.size) + ', ' + r.kind + ')';
      else av.textContent = '📦 ' + r.entry + ' — ' + fmtSize(r.size) + '\n\n' + (r.text == null ? '' : r.text);
    }
  } catch (e) {
    if (FM.gameExe !== exe || seq !== FM_SEQ.entry) return;
    if (av) { av.style.display = 'block'; av.textContent = 'Ошибка: ' + e.message; }
    fmLog('Архив: ' + e.message, true);
  }
}

$('#fmList').addEventListener('click', ev => {
  const up = ev.target.closest('.fm-item[data-fm-up]');
  if (up) {
    const par = FM.dir.indexOf('/') >= 0 ? FM.dir.slice(0, FM.dir.lastIndexOf('/')) : '';
    fmLoad(par).catch(e => fmLog('Ошибка: ' + e.message, true));
    return;
  }
  const it = ev.target.closest('.fm-item');
  if (!it) return;
  const p = it.dataset.fmPath || '';
  const type = it.dataset.fmType || '';
  if (type === 'dir') fmLoad(p).catch(e => fmLog('Ошибка: ' + e.message, true));
  else fmOpen(p);
});
$('#btnFmRefresh').addEventListener('click', () => { fmOnGame(); });
$('#fmGame').addEventListener('change', () => fmOnGame());
$('#btnFmUp').addEventListener('click', () => {
  const par = FM.dir.indexOf('/') >= 0 ? FM.dir.slice(0, FM.dir.lastIndexOf('/')) : '';
  fmLoad(par).catch(e => fmLog('Ошибка: ' + e.message, true));
});
$('#btnFmGo').addEventListener('click', () => {
  fmLoad(($('#fmPath').value || '').trim()).catch(e => fmLog('Ошибка: ' + e.message, true));
});
$('#fmPath').addEventListener('keydown', ev => { if (ev.key === 'Enter') $('#btnFmGo').click(); });
$('#btnFmSearch').addEventListener('click', fmSearchRun);
$('#fmSearch').addEventListener('keydown', ev => { if (ev.key === 'Enter') fmSearchRun(); });
$('#btnFmSearchClear').addEventListener('click', () => {
  $('#fmSearch').value = '';
  fmLoad(FM.dir).catch(e => fmLog('Ошибка: ' + e.message, true));
});
$('#btnFmNewDir').addEventListener('click', fmMkdir);
$('#btnFmSave').addEventListener('click', fmSave);
// Скачать текущий файл целиком (стрим без лимита предпросмотра 2 МБ).
$('#btnFmDownload').addEventListener('click', () => {
  if (!FM.file) { fmLog('Файл не выбран.', true); return; }
  const a = document.createElement('a');
  a.href = '/api/fm/download?' + fmQ('file=' + fmE(FM.file));
  a.download = FM.file.split('/').pop() || 'file';
  document.body.appendChild(a);
  a.click();
  a.remove();
});
$('#btnFmRename').addEventListener('click', fmRename);
$('#btnFmDelete').addEventListener('click', fmDelete);
// 0.86: копирование файла и восстановление из .otbak / корзины (UI к уже
// существовавшим API /api/fm/copy, restore-backup, restore-trash).
async function fmCopy() {
  if (!FM.file) { fmLog('Файл не выбран.', true); return; }
  const to = window.prompt('Копировать в (путь внутри папки игры):', FM.file + '.copy');
  if (!to || !to.trim()) return;
  try {
    const r = await fmCall('/api/fm/copy', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: FM.gameExe, from: FM.file, to: to.trim(), confirm: true })
    });
    fmLog('Скопировано: ' + r.from + ' → ' + r.to + ' (' + fmtSize(r.size) + ')');
    await fmLoad(FM.dir);
  } catch (e) { fmLog('Ошибка копирования: ' + e.message, true); }
}
async function fmRestoreBackup(file) {
  const f = file || FM.file;
  if (!f) { fmLog('Файл не выбран.', true); return; }
  if (!window.confirm('Восстановить ' + f + ' из резервной копии .otbak? Текущее содержимое файла будет заменено.')) return;
  try {
    const r = await fmCall('/api/fm/restore-backup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: FM.gameExe, file: f, confirm: true })
    });
    fmLog('Восстановлено из .otbak: ' + r.file + ' (' + fmtSize(r.size) + ')');
    if (FM.file === f) { await fmOpen(f); } else { await fmLoad(FM.dir); }
    await fmLoadBackups();
  } catch (e) { fmLog('Ошибка восстановления: ' + e.message, true); }
}
async function fmRestoreTrash(name) {
  if (!name) return;
  try {
    const r = await fmCall('/api/fm/restore-trash', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameExe: FM.gameExe, file: name, confirm: true })
    });
    fmLog('Восстановлено из корзины: ' + r.restoredTo);
    await fmLoad(FM.dir);
    await fmLoadBackups();
  } catch (e) { fmLog('Ошибка восстановления из корзины: ' + e.message, true); }
}
async function fmLoadBackups() {
  const el = $('#fmBackups'), msg = $('#fmBackupsMsg');
  if (!el || !FM.gameExe) return;
  const exe = FM.gameExe;
  try {
    const r = await fmCall('/api/fm/backups?' + fmQ('dir=' + fmE(FM.dir || '')));
    if (FM.gameExe !== exe) return;
    const backups = r.backups || [], trash = r.trash || [];
    if (msg) msg.textContent = 'бэкапов: ' + backups.length + ' · в корзине: ' + trash.length;
    let html = '';
    for (const b of backups) {
      html += '<div class="fm-item" data-fm-backup="' + esc(b.file) + '"><span>🛠</span><span class="fm-name">' + esc(b.file) + '</span>' +
        '<span class="fm-size">' + esc(fmtSize(b.size)) + '</span>' +
        '<button type="button" class="btn small secondary" data-fm-restore-backup="' + esc(b.file) + '">Восстановить</button></div>';
    }
    for (const t of trash) {
      html += '<div class="fm-item" data-fm-trash="' + esc(t.name) + '"><span>🗑</span><span class="fm-name">' + esc(t.original || t.name) + '</span>' +
        '<span class="fm-size">' + esc(fmtSize(t.size)) + '</span>' +
        '<button type="button" class="btn small secondary" data-fm-restore-trash="' + esc(t.name) + '">Вернуть</button></div>';
    }
    if (!html) html = '<div class="hint" style="padding:6px">бэкапов и записей корзины нет</div>';
    el.innerHTML = html;
    el.style.display = 'block';
  } catch (e) { if (msg) msg.textContent = 'ошибка: ' + e.message; }
}
$('#btnFmCopy').addEventListener('click', fmCopy);
$('#btnFmRestoreBackup').addEventListener('click', () => fmRestoreBackup(FM.file));
$('#btnFmBackupsRefresh').addEventListener('click', () => { fmLoadBackups(); });
$('#fmBackups').addEventListener('click', ev => {
  const rb = ev.target.closest('[data-fm-restore-backup]');
  if (rb) { fmRestoreBackup(rb.dataset.fmRestoreBackup); return; }
  const rt = ev.target.closest('[data-fm-restore-trash]');
  if (rt) fmRestoreTrash(rt.dataset.fmRestoreTrash);
});
$('#btnFmArchiveList').addEventListener('click', fmArchiveOpen);
$('#fmArchive').addEventListener('change', () => {
  const ae = $('#fmArchiveEntries'); if (ae) ae.style.display = 'none';
  const av = $('#fmArchiveView'); if (av) av.style.display = 'none';
  const m = $('#fmArchiveMsg'); if (m) m.textContent = '';
});
$('#fmArchiveEntries').addEventListener('click', ev => {
  const it = ev.target.closest('.fm-item[data-fm-arc-entry]');
  if (it) fmArchiveRead(it.dataset.fmArcEntry);
});
fmLoadGames();

// ============================================================
// : drag&drop .exe → добавить игру в библиотеку.
// Браузер не даёт полный путь перетащенного файла (только name/size),
// поэтому шлём имя+размер на /api/library/locate: сервер ищет exe на диске
// (папки игр библиотеки, libraryRoots, типовые папки, затем обзор дисков).
// Один кандидат — добавляем; несколько — модалка выбора; ни одного —
// нативный диалог выбора .exe (PowerShell OpenFileDialog через сервер).
// ============================================================
function switchTab(name) {
  const b = document.querySelector('.tab-btn[data-tab="' + name + '"]');
  if (b) b.click();
}
let _dropDepth = 0;
function _dropOverlayShow(show) { const el = $('#dropOverlay'); if (el) el.hidden = !show; }
function _hasFiles(ev) {
  const dt = ev.dataTransfer;
  return !!(dt && Array.from(dt.types || []).includes('Files'));
}
window.addEventListener('dragenter', ev => {
  if (!_hasFiles(ev)) return;
  ev.preventDefault(); _dropDepth++; _dropOverlayShow(true);
});
window.addEventListener('dragover', ev => {
  if (!_hasFiles(ev)) return;
  ev.preventDefault();
  try { ev.dataTransfer.dropEffect = 'copy'; } catch (e) { /* noop */ }
});
window.addEventListener('dragleave', ev => {
  if (!_hasFiles(ev)) return;
  _dropDepth = Math.max(0, _dropDepth - 1);
  if (!_dropDepth) _dropOverlayShow(false);
});
window.addEventListener('drop', ev => {
  if (!_hasFiles(ev)) return;
  ev.preventDefault(); _dropDepth = 0; _dropOverlayShow(false);
  dropAddFiles(Array.from(ev.dataTransfer.files || []));
});

// ---------- встроенный файловый выбор .exe (#fsModal) ----------
// Системный OpenFileDialog (PowerShell) на Windows открывался ЗА окном
// приложения — заменён собственным диалогом в окне: диски → папки → .exe.
// pickExeDialog() возвращает Promise: путь к выбранному .exe или ''.
let _fsResolve = null;
let _fsSel = '';
let _fsParent = '';
function _fsFinish(val) {
  const r = _fsResolve; _fsResolve = null;
  const m = $('#fsModal'); if (m) m.hidden = true;
  if (r) r(val || '');
}
async function fsLoadList(pth) {
  const list = $('#fsList'); if (!list) return;
  if (!pth) { const ip = $('#fsPath'); if (ip) ip.value = tr('Выберите диск'); list.innerHTML = ''; _fsSel = ''; _fsParent = ''; const ok = $('#btnFsOk'); if (ok) ok.disabled = true; return; }
  list.textContent = '…';
  try {
    const r = await api('/api/fs/list?path=' + encodeURIComponent(pth));
    const sep = r.path.indexOf('/') >= 0 && r.path.indexOf('\\') < 0 ? '/' : '\\';
    const base = String(r.path || '').replace(/[\\/]+$/, '');
    _fsSel = ''; _fsParent = r.parent || '';
    const ip = $('#fsPath'); if (ip) ip.value = r.path || '';
    const ok = $('#btnFsOk'); if (ok) ok.disabled = true;
    list.innerHTML = '';
    const addItem = (txt, onclick, dbl) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'drop-pick-item'; b.textContent = txt;
      b.addEventListener('click', onclick);
      if (dbl) b.addEventListener('dblclick', dbl);
      list.appendChild(b); return b;
    };
    for (const d of (r.dirs || [])) addItem('📁 ' + d, () => fsLoadList(base ? base + sep + d : d));
    for (const f of (r.exes || [])) {
      const full = base ? base + sep + f : f;
      const b = addItem('▸ ' + f, () => {
        _fsSel = full;
        for (const el of list.querySelectorAll('.drop-pick-item.is-sel')) el.classList.remove('is-sel');
        b.classList.add('is-sel');
        const okb = $('#btnFsOk'); if (okb) okb.disabled = false;
      }, () => _fsFinish(full));
    }
    if (!list.children.length) list.textContent = 'пусто (нет папок и .exe)';
  } catch (e) {
    list.textContent = 'Ошибка: ' + e.message;
  }
}
function pickExeDialog() {
  return new Promise(resolve => {
    const m = $('#fsModal');
    if (!m) { resolve(''); return; }
    _fsResolve = resolve;
    _fsSel = ''; _fsParent = '';
    m.hidden = false;
    api('/api/fs/drives').then(r => {
      const box = $('#fsDrives'); if (!box) return;
      box.innerHTML = '';
      for (const d of ((r && r.drives) || [])) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn small secondary'; b.textContent = d.label;
        b.addEventListener('click', () => fsLoadList(d.path));
        box.appendChild(b);
      }
    }).catch(() => {});
    fsLoadList('');
  });
}
(function bindFsModal() {
  const up = $('#btnFsUp'); if (up) up.addEventListener('click', () => { if (_fsParent) fsLoadList(_fsParent); });
  const ok = $('#btnFsOk'); if (ok) ok.addEventListener('click', () => { if (_fsSel) _fsFinish(_fsSel); });
  const cc = $('#btnFsCancel'); if (cc) cc.addEventListener('click', () => _fsFinish(''));
})();

// ==== Дубликаты при добавлении ====
// Сервер на POST /api/library отвечает { duplicate:true, kind, existing,
// matches }, если такой exe уже в библиотеке (same-exe) или похожее название
// в другом месте (similar — возможно, другая версия). Показываем окно:
// «Открыть в библиотеке» / «Добавить дубликат (как новую)» / «Отмена».
function showDupModal(resp) {
  return new Promise(resolve => {
    const m = $('#dupModal');
    if (!m) { resolve(null); return; }
    const kind = (resp && resp.kind) || 'same-exe';
    const list = Array.isArray(resp && resp.matches) && resp.matches.length
      ? resp.matches : ((resp && resp.existing) ? [resp.existing] : []);
    const ttl = $('#dupModalTitle'), txt = $('#dupModalText'), box = $('#dupModalList');
    if (ttl) ttl.textContent = kind === 'same-exe'
      ? 'Эта игра уже есть в библиотеке'
      : 'Похожая игра уже есть в библиотеке';
    if (txt) txt.textContent = kind === 'same-exe'
      ? 'Такой файл запуска уже добавлен. Откройте существующую запись или добавьте дубликат (первая запись останется).'
      : 'Название совпадает с уже добавленной игрой — возможно, это другая версия (другой путь). Добавьте как новую игру или откройте существующую.';
    let picked = null;
    if (box) {
      box.innerHTML = '';
      for (const g of list) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'drop-pick-item';
        b.textContent = (g.name || '') + ' — ' + (g.exe || '');
        b.addEventListener('click', () => { picked = g; const o = $('#btnDupOpen'); if (o) o.click(); });
        box.appendChild(b);
      }
    }
    const btnAdd = $('#btnDupAdd'), btnOpen = $('#btnDupOpen'), btnCancel = $('#btnDupCancel');
    if (btnAdd) btnAdd.textContent = kind === 'same-exe' ? 'Добавить дубликат' : 'Добавить как новую';
    // 0.89 (статический аудит B-11): если окно уже открыто (повторный вызов),
    // прошлые слушатели снимаются через его done(null) — иначе копились.
    if (typeof m.__dupCancel === 'function') { try { m.__dupCancel(); } catch (e2) { /* noop */ } }
    function done(v) {
      m.hidden = true;
      m.__dupCancel = null;
      if (btnAdd) btnAdd.removeEventListener('click', onAdd);
      if (btnOpen) btnOpen.removeEventListener('click', onOpen);
      if (btnCancel) btnCancel.removeEventListener('click', onCancel);
      resolve(v);
    }
    m.__dupCancel = function () { done(null); };
    function onAdd() { done('add'); }
    function onOpen() { if (resp && picked) resp.picked = picked; done('open'); }
    function onCancel() { done(null); }
    if (btnAdd) btnAdd.addEventListener('click', onAdd);
    if (btnOpen) btnOpen.addEventListener('click', onOpen);
    if (btnCancel) btnCancel.addEventListener('click', onCancel);
    m.hidden = false;
  });
}

// Добавить игру с проверкой дубликата. Возвращает запись игры или null
// (отмена либо открыта существующая запись).
async function addGameChecked(exe, name) {
  let r = await api('/api/library', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ exe, name })
  });
  if (r && r.duplicate) {
    const choice = await showDupModal(r);
    if (choice === 'add') {
      r = await api('/api/library', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exe, name, force: true })
      });
    } else if (choice === 'open') {
      const ex = r.picked || r.existing || (r.matches && r.matches[0]) || null;
      if (ex) {
        await loadLibrary();
        switchTab('library');
        try { selectGame(ex); } catch (e) { /* noop */ }
        toast('Открыта существующая запись: ' + (ex.name || ''), '');
      }
      return null;
    } else {
      return null;
    }
  }
  return r;
}

async function dropAddByPath(exePath, name) {
  try {
    // Название игры — имя папки (как привычно в библиотеке), а не «Game.exe»;
    // можно переправить в модалке подтверждения.
    const parts = String(exePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
    const folder = parts.length >= 2 ? parts[parts.length - 2] : '';
    const r = await addGameChecked(exePath, (name != null && name !== '' ? name : folder));
    if (!r) return;   // дубликат: отмена или открыта существующая запись
    toast('Игра добавлена: ' + (r.name || exePath), 'ok');
    switchTab('library');
    // Новая игра сразу выбирается в библиотеке (становится активной для
    // документов перевода/инструментов) — после перерисовки списка.
    await loadLibrary();
    if (r && r.id) { try { selectGame(r); } catch (e) { /* noop */ } }
    // Обложка подтягивается фоном (cover.* → Steam → локальный скан) —
    // обновим список, когда она появится.
    if (r && r.id) refreshCoverSoon(r.id);
  } catch (e) {
    toast('Не удалось добавить игру: ' + e.message, 'bad');
  }
}

// Обложка новая: поллим метаданные (без чтения байтов) до ~18 с и обновляем
// список при появлении обложки (0.91/B7 — вместо скачивания /api/cover).
async function refreshCoverSoon(id) {
  for (let i = 0; i < 12; i++) {
    await new Promise(res => setTimeout(res, 1500));
    try {
      const r = await fetch('/api/library/cover/' + encodeURIComponent(id) + '?meta=1', { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        if (j && j.hasCover) { loadLibrary(); return; }
      }
    } catch (e) { /* сервер не отвечает — повторим */ }
  }
}

// Точный отпечаток содержимого (perfect — имя+размер+хэши+дата; hash —
// хэши головы/хвоста): такой кандидат и есть сам перетащенный файл.
function _dropExactMatch(items) {
  let fallback = null;
  for (const it of items) {
    if (typeof it === 'object' && it && it.path && (it.kind === 'perfect' || it.kind === 'hash')) {
      if (!it.inLibrary) return it;      // сначала файл, которого нет в библиотеке
      if (!fallback) fallback = it;
    }
  }
  return fallback;
}

function dropPickPaths(items, kind, dropFile) {
  const box = $('#dropPickList');
  if (!box) return;
  box.innerHTML = '';
  // 1) Первым пунктом — САМ добавляемый файл (то, что перетащили): его путь
  //    берём из точного совпадения (perfect/hash), а если точного нет —
  //    пункт открывает нативный диалог выбора .exe (браузер путь не отдаёт).
  const exact = _dropExactMatch(items);
  const dn = dropFile && dropFile.name ? String(dropFile.name) : '';
  const addBtn = document.createElement('button');
  addBtn.type = 'button'; addBtn.className = 'drop-pick-item drop-pick-adding';
  if (exact) {
    addBtn.textContent = '▸ Добавляемая игра: ' + exact.path;
    addBtn.addEventListener('click', async () => {
      $('#dropPickModal').hidden = true;
      openDropConfirm(exact.path, dn);
    });
  } else {
    addBtn.textContent = '▸ Добавляемая игра: ' + (dn || 'файл') + ' — не найдена на дисках; указать путь (.exe)…';
    addBtn.addEventListener('click', async () => {
      const picked = await pickExeDialog();
      if (!picked) return;
      $('#dropPickModal').hidden = true;
      openDropConfirm(picked, dn);
    });
  }
  box.appendChild(addBtn);
  // 2) Предлагаемые варианты (похожие/уже добавленные) — как раньше.
  for (const it of items) {
    // Элемент — объект {path, game, kind, inLibrary} (или просто строка пути).
    const pth = typeof it === 'string' ? it : String(it.path || '');
    if (!pth) continue;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'drop-pick-item';
    b.textContent = (typeof it === 'object' && it.game ? it.game + ' — ' : '') + pth +
      (typeof it === 'object' && it.inLibrary ? '  (уже в библиотеке)' : '');
    b.addEventListener('click', async () => {
      $('#dropPickModal').hidden = true;
      openDropConfirm(pth, '');
    });
    box.appendChild(b);
  }
  const modal = $('#dropPickModal');
  if (modal) {
    const h3 = modal.querySelector('h3');
    // Точный отпечаток — kind='perfect'/'hash'; остальное (одинаковый
    // бинарник движка, совпадение по размеру/имени) — «похожие файлы».
    if (h3) h3.textContent = _dropExactMatch(items)
      ? 'Найдено несколько файлов — выберите игру'
      : 'Точное совпадение не найдено — выберите: добавить этот файл или существующую игру';
    modal.hidden = false;
  }
}

// Отпечаток перетащенного файла: SHA-256 первых 64 КБ (crypto.subtle есть
// в Edge/Chrome на http://127.0.0.1 — secure context). Сервер сопоставляет
// его с кандидатами по имени — точное совпадение вместо «случайной» игры.
async function fileHeadHash(file) {
  try {
    const buf = await file.slice(0, 65536).arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (e) { return ''; }
}
// Хвост файла (последние 64 КБ): вместе с головой и размером даёт уникальный
// отпечаток даже когда Game.exe у всех игр одинаков по имени.
async function fileTailHash(file) {
  try {
    if (!file.size || file.size <= 65536) return '';
    const buf = await file.slice(file.size - 65536).arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (e) { return ''; }
}

// Ждём, пока пользователь закроет окна выбора и подтверждения.
function dropDialogsClosed() {
  const ms = ['#dropPickModal', '#dropConfirmModal'].map(s => $(s)).filter(Boolean);
  return new Promise(resolve => {
    const done = () => ms.every(m => m.hidden);
    if (done()) { resolve(); return; }
    const ob = new MutationObserver(() => { if (done()) { ob.disconnect(); resolve(); } });
    ms.forEach(m => ob.observe(m, { attributes: true, attributeFilter: ['hidden'] }));
  });
}

async function dropAddFiles(files) {
  const exes = files.filter(f => /\.exe$/i.test(f.name));
  const skipped = files.length - exes.length;
  if (skipped > 0) toast('Пропущено файлов (не .exe): ' + skipped, '');
  if (!exes.length) { toast('Перетащите .exe-файл игры', 'bad'); return; }
  for (const f of exes) {
    try {
      const headHash = await fileHeadHash(f);
      const tailHash = await fileTailHash(f);
      // Ищем по отпечатку (имя+размер+хэши головы/хвоста+дата) на всех дисках —
      // это может занять до ~15 с, показываем статус.
      toast('Ищу «' + f.name + '» на дисках…', '');
      // lastModified — дата изменения файла: у перетащенного файла она равна
      // дате его копии на диске, поэтому это точный идентификатор даже когда
      // бинарник движка (Game.exe) одинаков у всех игр.
      const r = await api('/api/library/locate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: f.name, size: f.size, headHash: headHash, tailHash: tailHash,
          lastModified: f.lastModified })
      });
      const m = (r && r.matches) || [];
      // Точное совпадение (сам файл): perfect/hash — можно сразу подтверждать.
      // Если единственный кандидат — «похожий», а не сам файл, показываем
      // окно выбора: в нём первым пунктом всегда есть «Добавляемая игра».
      const exactOne = m.length === 1 && m[0] && (m[0].kind === 'perfect' || m[0].kind === 'hash');
      if (exactOne) { openDropConfirm(m[0].path || m[0], f.name); await dropDialogsClosed(); continue; }
      if (m.length >= 1) { dropPickPaths(m, r && r.kind, f); await dropDialogsClosed(); continue; }
      // Не нашли на диске: показываем подтверждение с пустым путём — путь
      // можно вставить вручную или нажать «Выбрать .exe…» (нативный диалог
      // теперь открывается поверх окон). Название — из имени файла.
      toast('Файл не найден на дисках: ' + f.name, '');
      openDropConfirm('', f.name);
      await dropDialogsClosed();
    } catch (e) {
      toast('Не удалось найти файл: ' + e.message, 'bad');
    }
  }
}

// Кнопка «Выбрать .exe…» в карточке «Добавить игру» — тот же нативный диалог.
// Название подставляется из папки exe, когда путь вставили/выбрали вручную:
// «C:\games\SomeGame\Game.exe» -> «SomeGame» (поле можно править).
const _addExeInp = $('#addExe');
if (_addExeInp) _addExeInp.addEventListener('input', () => {
  const nm = $('#addName');
  if (!nm || nm.value.trim()) return;
  const v = _addExeInp.value.trim();
  if (!/\.exe$/i.test(v)) return;
  const parts = v.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length >= 2) nm.value = parts[parts.length - 2];
});

const _btnPickExe = $('#btnPickExe');
if (_btnPickExe) _btnPickExe.addEventListener('click', async () => {
  const picked = await pickExeDialog();
  if (!picked) return;
  const inp = $('#addExe');
  if (inp) { inp.value = picked; inp.focus(); }
  // Название игры — имя папки exe (не «Game.exe»): пользователь может править.
  const nm = $('#addName');
  if (nm && !nm.value.trim()) {
    const parts = String(picked).replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length >= 2) nm.value = parts[parts.length - 2];
  }
});
const _btnDropPickCancel = $('#btnDropPickCancel');
if (_btnDropPickCancel) _btnDropPickCancel.addEventListener('click', () => { $('#dropPickModal').hidden = true; });
// «Выбрать .exe…» из модалки выбора — нативный диалог, затем подтверждение.
const _btnDropPickPick = $('#btnDropPickPick');
if (_btnDropPickPick) _btnDropPickPick.addEventListener('click', async () => {
  const picked = await pickExeDialog();
  if (!picked) return;
  $('#dropPickModal').hidden = true;
  openDropConfirm(picked, '');
});

// Drag&drop: подтверждение найденного пути (путь и название можно править).
function openDropConfirm(exePath, fallbackName) {
  const m = $('#dropConfirmModal');
  if (!m) return;
  const parts = String(exePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  const folder = parts.length >= 2 ? parts[parts.length - 2] : '';
  $('#dropConfirmExe').value = exePath || '';
  $('#dropConfirmName').value = folder || String(fallbackName || '').replace(/\.exe$/i, '');
  m.hidden = false;
  const exeInp = $('#dropConfirmExe');
  if (exeInp) exeInp.focus();
}
const _btnDropConfirmAdd = $('#btnDropConfirmAdd');
if (_btnDropConfirmAdd) _btnDropConfirmAdd.addEventListener('click', async () => {
  const exe = ($('#dropConfirmExe').value || '').trim();
  const name = ($('#dropConfirmName').value || '').trim();
  if (!exe) { toast('Укажите путь к .exe', 'bad'); return; }
  $('#dropConfirmModal').hidden = true;
  await dropAddByPath(exe, name);
});
const _btnDropConfirmPick = $('#btnDropConfirmPick');
if (_btnDropConfirmPick) _btnDropConfirmPick.addEventListener('click', async () => {
  const picked = await pickExeDialog();
  if (!picked) return;
  const inp = $('#dropConfirmExe');
  if (inp) inp.value = picked;
});
const _btnDropConfirmCancel = $('#btnDropConfirmCancel');
if (_btnDropConfirmCancel) _btnDropConfirmCancel.addEventListener('click', () => { $('#dropConfirmModal').hidden = true; });

// ---------- авто-обновление интерфейса ----------
// Сервер отдаёт версию статики (/api/ui-version: mtime+размер app.js/
// index.html/i18n.js). Если файлы обновились (новая сборка) — страница
// перезагружается сама: окно приложения больше не застревает на старом JS.
(function () {
  let cur = null;
  async function poll() {
    try {
      const r = await api('/api/ui-version');
      if (!r || !r.v || r.v === 'err') return;
      if (cur === null) { cur = r.v; return; }
      if (r.v !== cur) { cur = r.v; try { location.reload(); } catch (e) { /* noop */ } }
    } catch (e) { /* сервер недоступен — повторим позже */ }
  }
  poll();
  setInterval(poll, 8000);
})();

// ---------- : центр читов живой игры (аналог MCenter из MTool) ----------
// GET /api/cheat/live (живые игры, опрос раз в 2 с) -> GET /api/cheat/state?gameExe=
// (снимок) -> POST /api/cheat/act {gameExe, act, ...} (действие) -> снова state.
// Локи: GET /api/cheat/locks, POST /api/cheat/locks/save.
// Панель подвкладок и состав вкладок зависят от движка (mv/mz, rgss, остальные —
// «не поддерживаются»). Старые карточки (пресеты, eval-мост MV, переменные
// Ren'Py) остаются ниже в <details> и работают как раньше.
(function initCheatCenter() {
  const root = $('#cheatCenter');
  if (!root) return;
  const body = $('#ccBody');
  const tabsEl = $('#ccTabs');
  if (!body || !tabsEl) return;

  const CC_TABS = [
    ['mcenter', 'MCenter'], ['inspect', 'Инспектор'], ['items', 'Предметы'], ['weapons', 'Оружие'], ['armors', 'Броня'],
    ['switches', 'Переключатели'], ['variables', 'Переменные'], ['actors', 'Персонажи'],
    ['map', 'Карта'], ['events', 'События'], ['msglog', 'Лог сообщений'], ['levels', 'Уровни'],
    ['saves', 'Сохранения'], ['common', 'Общие события'], ['dataedit', 'DataEdit'], ['mapex', 'MapEx'],
    ['scanner', 'Data Lock'], ['loc', 'Локализация'], ['history', 'История'], ['presets', 'Пресеты']
  ];
  const CC_TABS_RGSS = CC_TABS.filter(t => t[0] !== 'dataedit' && t[0] !== 'mapex');
  const CC_MAX_ROWS = 300;

  function freshGod() {
    return {
      hp: { on: false, value: 9999, max: false },
      mp: { on: false, value: 9999, max: false },
      tp: { on: false, value: 100, max: false }
    };
  }

  // Состояние панели (живёт, пока открыта страница). Лок-сеты — Set-ы (item-ключ
  // вида «kind:id»), весь набор доступен в window.OTCheatCenter.locks.
  const S = {
    games: [], gamesKey: '', exe: '', engine: '',
    snap: null, snapStr: '', stateErr: '', stateAgain: false,
    tab: 'mcenter',
    q: {},
    // 0.87: вкладка «Переменные» — фильтр по типу значения, выбор строк
    // (Set id) для пакетного редактирования и значения полей пакетной панели.
    varType: 'all',
    varSel: new Set(),
    varBatch: { val: '', delta: '1' },
    sel: { item: null, actor: null, event: null, map: null },
    zoom: 16, follow: true,
    doc: { which: 'system', text: '', search: '' },
    ev: { id: null, data: null, err: '' },
    actorInfo: '',
    god: freshGod(),
    autosave: { enable: false, min: 5 },
    locks: { switches: new Set(), variables: new Set(), items: new Set() },
    scan: { value: '', results: null, err: '', busy: false },
    loc: { edit: '', msg: '' },
    hist: { entries: [], snaps: [], loaded: false, busy: false, msg: '', diff: null, diffKind: '', cmpId: '', job: '', jobTimer: null },
    presets: { list: [], loaded: false, msg: '', edit: '' },
    favOnly: false, fav: new Set(), favKey: '',
    mapView: null, mapViewKey: '', cellPick: null,
    pending: false, ptrAt: 0,
    // 0.90: seq-гард загрузки события (F-08), лимиты строк по вкладкам (F-02),
    // время последнего ввода (F-01) и кэш id→имя для сканера (F-12).
    evSeq: 0, limit: {}, inputAt: 0, scanIdx: null
  };
  let stateBusy = false;
  let liveBusy = false;
  // 0.90 (F-07): AbortController'ы по ключам серий запросов + счётчики.
  const ccAborts = {};
  let stateSeq = 0;
  let liveSeq = 0;
  let histLoadSeq = 0;
  function ccAbortNew(key) {
    const prev = ccAborts[key];
    if (prev && typeof prev.abort === 'function') { try { prev.abort(); } catch (e) { /* noop */ } }
    const c = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    ccAborts[key] = c;
    return c;
  }
  function ccAbortKey(key) {
    const prev = ccAborts[key];
    if (prev && typeof prev.abort === 'function') { try { prev.abort(); } catch (e) { /* noop */ } }
    ccAborts[key] = null;
  }
  // Отмена серии (AbortController/внешний signal) — тихо игнорируем;
  // тайм-аут (e.timeout) — это ошибка, её показываем пользователю.
  function ccIsAbort(e) { return !!(e && e.aborted && !e.timeout); }
  function ccSig(ctl) { return ctl ? { signal: ctl.signal } : undefined; }

  // --- мелкие утилиты ---
  function qv(sel) { const e = $(sel); return e ? e.value : ''; }
  function ccNum(v) {
    const s = String(v == null ? '' : v).trim().replace(',', '.');
    if (s === '') return NaN;
    const n = Number(s);
    return isFinite(n) ? n : NaN;
  }
  function ccInt(v) { const n = ccNum(v); return isNaN(n) ? NaN : Math.trunc(n); }
  function ccPad4(id) { return String(id == null ? '' : id).padStart(4, '0'); }
  function fmtNum(v, d) { const n = Number(v); return isFinite(n) ? String(n) : String(d); }
  function ccPlaytime(sec) {
    let t = Number(sec);
    if (!isFinite(t) || t < 0) t = 0;
    const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60);
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }
  function ccArr(kind) {
    const s = S.snap || {};
    return kind === 'item' ? (s.items || []) : kind === 'weapon' ? (s.weapons || []) : (s.armors || []);
  }
  function ccFilterArr(arr, q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return arr;
    return arr.filter(it => (String(it.id) + ' ' + String(it.name || '') + ' ' + OTLoc.label(it.name) + ' ' + (it.v === undefined || it.v === null ? '' : String(it.v))).toLowerCase().indexOf(q) >= 0);
  }
  // : отображаемое имя (локализация на язык интерфейса; оригинал не меняется).
  function ccNm(name) { return OTLoc.label(name); }
  function ccNmTitle(name) { return OTLoc.title(name); }
  // Кандидаты на локализацию из текущего снимка игры (имена, не ID/значения).
  function ccLocCandidates() {
    const s = S.snap || {};
    const out = [];
    const add = (arr, kind) => {
      for (const it of (arr || [])) {
        if (it && it.name && String(it.name).trim()) out.push({ name: String(it.name), id: it.id, kind: kind });
      }
    };
    add(s.variables, 'variable'); add(s.switches, 'switch');
    add(s.items, 'item'); add(s.weapons, 'weapon'); add(s.armors, 'armor');
    add(s.actors, 'actor'); add(s.classes, 'class'); add(s.commonEvents, 'common');
    add(s.maps, 'map');
    return out.slice(0, 3000);
  }
  function ccLocSync() {
    if (!S.exe || !S.snap) return;
    const list = ccLocCandidates();
    if (list.length) OTLoc.ensure(S.exe, list);
  }
  // Список всех имён снимка (для вкладки «Локализация»): [{name, kind, id, kindLabel}].
  function ccLocKindRu() {
    return { variable: 'Переменная', switch: 'Переключатель', item: 'Предмет', weapon: 'Оружие', armor: 'Броня', actor: 'Персонаж', class: 'Класс', common: 'Общее событие', map: 'Карта' };
  }
  function ccLocNames() {
    const s = S.snap || {};
    const kindRu = ccLocKindRu();
    const rows = [];
    const seen = new Set();
    for (const c of ccLocCandidates()) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      rows.push(Object.assign({ kindLabel: kindRu[c.kind] || c.kind }, c));
    }
    return rows;
  }
  function ccCountLabel(total, shown) {
    if (!total) return 'нет записей';
    if (shown < total) return shown + ' / ' + total;
    return 'записей: ' + total;
  }
  // 0.90 (F-02): пагинация CC-списков. Базовый лимит — CC_MAX_ROWS, кнопка
  // «Показать ещё» поднимает его шагами по вкладке (фильтр S.q сохраняется).
  const CC_PAGE_ROWS = 300;
  function ccLimit(tab) {
    const n = Number(S.limit && S.limit[tab]);
    return (isFinite(n) && n > CC_MAX_ROWS) ? Math.min(20000, Math.floor(n)) : CC_MAX_ROWS;
  }
  function ccPageSlice(list, lim) {
    if (!lim || lim <= CC_MAX_ROWS) return list.slice(0, CC_MAX_ROWS);
    return list.slice(0, lim);
  }
  function ccMoreBtn(tab, total) {
    const lim = ccLimit(tab);
    if (!total || total <= lim) return '';
    const add = Math.min(CC_PAGE_ROWS, total - lim);
    return '<button type="button" class="btn small secondary" data-cc="show-more" data-tab="' + esc(tab) + '">' +
      esc(tr('Показать ещё')) + ' (+' + add + ')</button>';
  }
  function ccMoreRow(tab, total) {
    const btn = ccMoreBtn(tab, total);
    return '<div class="actions cc-more-row">' + btn + '</div>';
  }
  function ccSetMore(tab, total) {
    const el = $('#ccMore');
    if (el) el.innerHTML = ccMoreBtn(tab, total);
  }
  // : избранное (★) — localStorage по игре («ot.cc.fav.<exe>»).
  // Хранятся только ключи отображения (kind:id); данные игры не меняются.
  function ccFavLoad() {
    S.fav = new Set();
    S.favKey = 'ot.cc.fav.' + String(S.exe || '').toLowerCase();
    try {
      const raw = JSON.parse(localStorage.getItem(S.favKey) || '[]');
      if (Array.isArray(raw)) for (const k of raw) if (typeof k === 'string') S.fav.add(k);
    } catch (e) { /* нет localStorage/битый JSON — пусто */ }
  }
  function ccFavHas(k) { return S.fav.has(k); }
  function ccFavToggle(k) {
    if (!k) return;
    if (S.fav.has(k)) S.fav.delete(k); else S.fav.add(k);
    try { localStorage.setItem(S.favKey || ('ot.cc.fav.' + String(S.exe || '').toLowerCase()), JSON.stringify(Array.from(S.fav))); } catch (e) { /* noop */ }
    ccRenderBody(true);
  }
  function ccFavBtn(k) {
    const on = ccFavHas(k);
    return '<button type="button" class="btn small secondary cc-fav' + (on ? ' on' : '') + '" data-cc="fav" data-key="' + esc(k) + '" title="' + esc(on ? tr('Убрать из избранного') : tr('В избранное')) + '">' + (on ? '★' : '☆') + '</button>';
  }
  function ccFavFilter(kind, arr) {
    if (!S.favOnly) return arr;
    return arr.filter(it => S.fav.has(kind + ':' + it.id));
  }
  function ccFavOnlyBox() {
    return '<label class="inline" title="' + esc(tr('Только избранное')) + '"><input type="checkbox" data-cc="fav-only"' + (S.favOnly ? ' checked' : '') + '> ★</label>';
  }
  // --- 0.87: переменные — фильтр по типу значения и пакетное редактирование ---
  // 0.90 (F-04): тип значения: строка → str, null/undefined → empty,
  // true/false → bool, объект/массив → json, иначе число (num).
  function ccVarTypeName(v) {
    const val = v ? v.v : undefined;
    if (typeof val === 'string') return 'str';
    if (val === null || val === undefined) return 'empty';
    if (typeof val === 'boolean') return 'bool';
    if (typeof val === 'object') return 'json';
    return 'num';
  }
  function ccVarTypeOk(v) {
    const t = String(S.varType || 'all');
    if (!t || t === 'all') return true;
    const vt = ccVarTypeName(v);
    // «Объекты/JSON» — объекты, массивы и булевы (числами не являются).
    if (t === 'json') return vt === 'json' || vt === 'bool';
    return vt === t;
  }
  function ccVarVisible() {
    const arr = (S.snap && S.snap.variables) || [];
    const q = S.q.variables || '';
    return ccFavFilter('var', ccFilterArr(arr, q)).filter(ccVarTypeOk);
  }
  function ccVarSelCount() {
    const n = S.varSel ? S.varSel.size : 0;
    const el = $('#ccVarSelCount');
    if (el) el.textContent = tr('Выбрано') + ': ' + n;
    const b1 = $('#ccVarBatchSet'); if (b1) b1.disabled = n === 0;
    const b2 = $('#ccVarBatchGain'); if (b2) b2.disabled = n === 0;
  }
  function ccVarSelAll() {
    if (!S.varSel) S.varSel = new Set();
    // 0.87-фикс (аудит): выбирались ВСЕ видимые, включая строки за пределами
    // CC_MAX_ROWS, которых пользователь не видит, — теперь только показанные.
    for (const v of ccPageSlice(ccVarVisible(), ccLimit('variables'))) S.varSel.add(String(v.id));
    ccRenderBody(true);
  }
  // Пачки по 4 действия: не лавина запросов к /api/cheat/act.
  // 0.90 (F-05): игра фиксируется на старте пакета; при смене S.exe остаток
  // прерывается, чтобы не писать в другую игру.
  async function ccBatchRun(items, fn, opts) {
    const exe = String((opts && opts.exe) || S.exe || '');
    const out = [];
    for (let i = 0; i < items.length; i += 4) {
      if (S.exe !== exe) break;
      const chunk = items.slice(i, i + 4);
      const rs = await Promise.all(chunk.map(x => fn(x)));
      for (const r of rs) out.push(r);
      if (S.exe !== exe) break;
    }
    return out;
  }
  // Перейти на вкладку «Инспектор» и открыть карточку сущности.
  function ccOpenInspect(type, id) {
    if (!window.OTInspector || typeof window.OTInspector.select !== 'function') {
      toast('Модуль инспектора не загружен (public/inspector.js).', 'bad');
      return;
    }
    S.tab = 'inspect';
    S.pending = false;
    ccTabSave();
    ccRenderTabs();
    ccRenderBody(true);
    try { window.OTInspector.select(type, Number(id)); }
    catch (e) { toast(String(e && e.message || e), 'bad'); }
  }
  // Пакетное изменение выбранных переменных: mode 'set' | 'gain'.
  async function ccVarBatchApply(mode) {
    if (!S.exe || !S.snap) return;
    // 0.90 (F-05): фиксируем игру и снимок на старте пакета — смена игры
    // в селекте посреди операции не должна писать в чужую игру.
    const exe = S.exe;
    const snap = S.snap;
    const selIds = S.varSel || new Set();
    const arr = (snap.variables || []);
    const targets = arr.filter(v => selIds.has(String(v.id)));
    if (!targets.length) { toast('Выберите переменные.', 'bad'); return; }
    const valInp = $('#ccVarBatchVal');
    const deltaInp = $('#ccVarBatchDelta');
    const rawVal = valInp ? String(valInp.value == null ? '' : valInp.value) : String(S.varBatch.val || '');
    const rawDelta = deltaInp ? String(deltaInp.value == null ? '' : deltaInp.value) : String(S.varBatch.delta || '');
    let delta = NaN, valueNum = NaN;
    if (mode === 'gain') {
      delta = ccNum(rawDelta);
      if (isNaN(delta)) { toast('Введите число', 'bad'); return; }
    } else {
      if (!rawVal.trim()) { toast('Введите значение.', 'bad'); return; }
      valueNum = ccNum(rawVal);
    }
    const plan = [];
    let skipped = 0, invalid = 0;
    for (const v of targets) {
      const vt = ccVarTypeName(v);
      if (mode === 'gain') {
        // Строковые/объектные/bool-переменные «Прибавить» не умеет (только числа).
        if (vt === 'str' || vt === 'json' || vt === 'bool') { skipped++; continue; }
        const cur = (typeof v.v === 'number' && isFinite(v.v)) ? v.v : 0;
        plan.push({ v: v, nv: cur + delta });
      } else if (vt === 'str') {
        plan.push({ v: v, nv: String(rawVal) });
      } else if (vt === 'json' || vt === 'bool') {
        // 0.90 (F-04): объекты/bool не затираем числом — правятся в инспекторе.
        skipped++;
      } else {
        if (isNaN(valueNum)) { invalid++; continue; }
        plan.push({ v: v, nv: valueNum });
      }
    }
    if (!plan.length) {
      if (mode === 'gain' && skipped) toast('Нет числовых переменных.', 'bad');
      else toast('Переменная: введите число.', 'bad');
      return;
    }
    if (plan.length > 1) {
      const q = (mode === 'gain' ? tr('Прибавить к выбранным переменным?') : tr('Установить значение выбранным переменным?')) +
        ' (' + plan.length + ')';
      let ok = false;
      try {
        ok = (typeof otConfirm === 'function')
          ? await otConfirm(q, tr('Продолжить'), tr('Подтверждение'))
          : window.confirm(q);
      } catch (e) { ok = false; }
      if (!ok) return;
    }
    // «Прибавить»: отдельного act var.gain у сервера нет — как и кнопки
    // ±1/±10, считаем новое значение и шлём штатный var.set.
    const results = await ccBatchRun(plan, (p) => ccAct('var.set', { id: Number(p.v.id), v: p.nv }, { silent: true, exe: exe }), { exe: exe });
    if (S.exe !== exe) { toast(tr('Игра переключена — пакет прерван.'), 'bad'); return; }
    let applied = 0, failed = invalid + (plan.length - results.length);
    for (const r of results) { if (r && r.ok) applied++; else failed++; }
    S.hist.loaded = false;
    await ccLoadState();
    ccRenderBody(true);
    let msg = tr('Применено') + ': ' + applied + ' / ' + plan.length;
    if (failed) msg += ' · ' + tr('ошибок') + ': ' + failed;
    if (skipped) msg += ' · ' + tr('пропущено') + ': ' + skipped;
    toast(msg, applied && !failed ? 'ok' : (applied ? '' : 'bad'));
    ccVarSelCount();
  }
  function ccSec(title, inner) {
    return '<div class="sub-block"><div class="sub-head">' + esc(title) + '</div>' + inner + '</div>';
  }

  function ccMsg(text, bad) {
    const el = $('#ccMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'hint' + (bad ? ' cc-bad' : (text ? ' cc-ok' : ''));
  }

  function ccKind() {
    const eng = String(S.engine || (S.snap && S.snap.engine) || '').toLowerCase();
    if (eng === 'mv' || eng === 'mz' || eng === 'rpgmv' || eng === 'rpgmz') return 'mv';
    if (eng === 'rgss' || eng.indexOf('rgss') === 0) return 'rgss';
    return 'other';
  }
  function ccTabs() { return ccKind() === 'rgss' ? CC_TABS_RGSS : CC_TABS; }
  // 0.86: действия, которые RGSS-хук честно не поддерживает (сервер отвечает
  // status:'unsupported' и не ставит команду в очередь). Кнопки этих действий
  // в RGSS-режиме либо скрыты, либо disabled с подсказкой «Не поддерживается
  // RGSS-хуком» — UI не обещает выполнение, которого не будет.
  const CC_RGSS_UNSUPPORTED = {
    autosave: 1, saveNow: 1, saveRaw: 1, loadRaw: 1,
    'lock.apply': 1, 'lock.release': 1, 'doc.apply': 1, alwaysSpeedUp: 1
  };
  function ccUnsupAttr(act) {
    if (ccKind() !== 'rgss' || !CC_RGSS_UNSUPPORTED[act]) return '';
    return ' disabled title="' + esc(tr('Не поддерживается RGSS-хуком')) + '"';
  }

  // --- 0.87: вкладка «Инспектор» — модуль public/inspector.js ---
  // Сам инспектор живёт в отдельном файле (window.OTInspector): общая
  // модель сущности, условия, связи и предпросмотр приходят с сервера
  // (/api/inspector/*). Здесь только монтирование и передача контекста.
  function ccInspectorMount() {
    const el = $('#ccInspector');
    if (!el) return;
    if (!window.OTInspector) {
      el.innerHTML = '<p class="hint">' + esc(tr('Модуль инспектора не загружен (public/inspector.js).')) + '</p>';
      return;
    }
    try {
      window.OTInspector.mount(el, {
        exe: S.exe,
        engine: String(S.engine || (S.snap && S.snap.engine) || ''),
        snapshot: S.snap,
        api: api,
        act: (act, args) => ccDo(act, args || {}, { silent: true }),
        reloadState: () => ccLoadState(),
        toast: (m, t) => toast(m, t),
        tr: tr, esc: esc,
        confirm: (msg) => (typeof otConfirm === 'function'
          ? otConfirm(String(msg), tr('Продолжить'), tr('Подтверждение'))
          : Promise.resolve(window.confirm(String(msg)))),
        prompt: (msg, def) => window.prompt(String(msg), def == null ? '' : String(def)),
        // 0.87: локализация из карточки инспектора (меняется только отображение,
        // данные игры не трогаются). S.loc.msg обновляем для вкладки «Локализация».
        varlocSet: async (orig, label) => {
          const r = await OTLoc.setUser(S.exe, orig, label);
          if (r && r.ok !== false) {
            if (S.loc) S.loc.msg = tr('Перевод сохранён');
            if (S.snap && S.tab !== 'inspect') ccRenderBody(true);
          }
          return r;
        },
        varlocReset: async (orig) => {
          const r = await OTLoc.resetUser(S.exe, orig);
          if (r && r.ok !== false) {
            if (S.loc) S.loc.msg = tr('Перевод сброшен');
            if (S.snap && S.tab !== 'inspect') ccRenderBody(true);
          }
          return r;
        },
        openVarloc: (orig) => {
          S.q.loc = String(orig == null ? '' : orig);
          S.tab = 'loc';
          S.pending = false;
          ccTabSave();
          ccRenderTabs();
          ccRenderBody(true);
          const inp = $('#ccSearch');
          if (inp) {
            inp.value = S.q.loc;
            try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) { /* noop */ }
          }
        }
      });
    } catch (e) {
      el.innerHTML = '<p class="cc-bad">' + esc(String(e && e.message || e)) + '</p>';
    }
  }

  // --- рендер: шапка (баннер, селект игры, подвкладки) ---
  function ccRenderHead() {
    const banner = $('#ccBanner'), wrap = $('#ccGameWrap'), sel = $('#ccGame');
    const n = S.games.length;
    const kind = ccKind();
    let bText = '', showBanner = false;
    if (!n) {
      showBanner = true;
      bText = 'Запустите игру (кнопка ▶ в Библиотеке) — здесь появятся панели читов.';
    } else if (kind === 'other') {
      showBanner = true;
      bText = (!S.engine && !S.snap)
        ? 'Определяю движок игры…'
        : ('Live-читы для движка ' + (S.engine || 'неизвестный') + ' не поддерживаются.');
    }
    if (banner) { banner.hidden = !showBanner; banner.textContent = showBanner ? bText : ''; }
    if (wrap) wrap.hidden = n < 2;
    if (sel && n >= 2) {
      const key = S.games.map(g => g.exe + '|' + g.name + '|' + g.engine).join('\n');
      if (sel.dataset.ccKey !== key) {
        sel.innerHTML = '<option value="">— выберите игру —</option>' + S.games.map(g =>
          '<option value="' + esc(g.exe) + '">' + esc(g.name || g.exe) + (g.engine ? ' [' + esc(g.engine) + ']' : '') + '</option>'
        ).join('');
        sel.dataset.ccKey = key;
      }
      sel.value = S.exe || '';
    }
    ccRenderTabs();
  }

  // 0.90 (F-18): активная подвкладка запоминается в sessionStorage (ot.cc.tab.<kind>).
  function ccTabKey(kind) { return 'ot.cc.tab.' + String(kind || 'mv'); }
  function ccTabLoad(kind) {
    try { return String(sessionStorage.getItem(ccTabKey(kind)) || ''); } catch (e) { return ''; }
  }
  function ccTabSave() {
    try { sessionStorage.setItem(ccTabKey(ccKind()), String(S.tab)); } catch (e) { /* нет sessionStorage */ }
  }

  function ccRenderTabs() {
    const tabs = (S.games.length && ccKind() !== 'other') ? ccTabs() : [];
    if (!tabs.length) { tabsEl.hidden = true; tabsEl.innerHTML = ''; return; }
    tabsEl.hidden = false;
    let h = '';
    for (const t of tabs) {
      const active = t[0] === S.tab;
      h += '<button type="button" role="tab" id="ccTab-' + t[0] + '" class="cc-tab' + (active ? ' active' : '') + '"' +
        ' data-cc-tab="' + t[0] + '" aria-selected="' + (active ? 'true' : 'false') + '" aria-controls="ccBody"' +
        ' tabindex="' + (active ? '0' : '-1') + '">' + esc(t[1]) + '</button>';
    }
    tabsEl.innerHTML = h;
    // body — панель активной вкладки (role=tabpanel + связь с активным табом).
    try {
      body.setAttribute('role', 'tabpanel');
      body.setAttribute('aria-labelledby', 'ccTab-' + String(S.tab));
    } catch (e) { /* noop */ }
  }

  // --- рендер: тело активной подвкладки ---
  function ccCanRerender() {
    const a = document.activeElement;
    if (a && body.contains(a)) {
      if (a.tagName === 'TEXTAREA') return !!(a.readOnly || a.disabled);
      if (a.tagName === 'INPUT') {
        if (a.readOnly || a.disabled) return true;
        if (/^(text|number|search|password|email|url|tel)$/i.test(String(a.type || 'text'))) return false;
      } else if (a.tagName === 'SELECT') {
        // Открытый список выбора: перерисовка DOM свернула бы его — ждём blur.
        return false;
      }
    }
    // 0.90 (F-01): идёт ввод (только что набирали в поле) — не перестраиваем
    // DOM, чтобы не потерять набранное, даже если фокус уже ушёл с поля.
    if (S.inputAt && Date.now() - S.inputAt < 600) return false;
    return true;
  }

  function ccRenderBody(force) {
    if (!force && !ccCanRerender()) { S.pending = true; return; }
    S.pending = false;
    if (!S.games.length) { body.innerHTML = ''; return; }
    if (!S.exe) { body.innerHTML = '<p class="hint">Выберите живую игру в списке выше.</p>'; return; }
    if (ccKind() === 'other') { body.innerHTML = ''; return; }
    if (!S.snap) {
      const err = S.stateErr ? ' (' + S.stateErr + ')' : '';
      body.innerHTML = '<p class="hint">Загрузка состояния игры' + esc(err ? '…' + err : '…') + '</p>';
      return;
    }
    const tabs = ccTabs();
    if (!tabs.some(t => t[0] === S.tab)) {
      // 0.90 (F-18): при первом открытии/смене движка — восстановить активную
      // подвкладку из sessionStorage (если она есть в этом движке).
      const saved = ccTabLoad(ccKind());
      const nextTab = (saved && tabs.some(t => t[0] === saved)) ? saved : 'mcenter';
      if (nextTab !== S.tab) { S.tab = nextTab; ccRenderTabs(); }
    }
    let html = '';
    switch (S.tab) {
      case 'mcenter': html = ccMcHtml(); break;
      case 'inspect': html = '<div id="ccInspector" class="cc-inspector"></div>'; break;
      case 'items': html = ccItemsTab('item'); break;
      case 'weapons': html = ccItemsTab('weapon'); break;
      case 'armors': html = ccItemsTab('armor'); break;
      case 'switches': html = ccSwitchesHtml(); break;
      case 'variables': html = ccVariablesHtml(); break;
      case 'actors': html = ccActorsHtml(); break;
      case 'map': html = ccMapHtml(); break;
      case 'events': html = '<div id="ccEvents" class="cc-inspector"></div>'; break;
      case 'msglog': html = '<div id="ccMsgLog"></div>'; break;
      case 'levels': html = '<div id="ccMapEditor"></div>'; break;
      case 'saves': html = '<div id="ccSavePanel"></div>'; break;
      case 'common': html = ccCommonHtml(); break;
      case 'dataedit': html = ccDataEditHtml(); break;
      case 'mapex': html = ccMapExHtml(); break;
      case 'scanner': html = ccScannerHtml(); break;
      case 'loc': html = ccLocHtml(); break;
      case 'history': html = ccHistoryHtml(); break;
      case 'presets': html = ccPresetsHtml(); break;
      default: html = '<p class="hint">Панель недоступна.</p>';
    }
    // 0.89 QA: сохраняем раскрытые <details> между перерисовками — автообновление
    // снимка больше не сворачивает раскрытые списки страниц/секций.
    let detOpen = null;
    try {
      const dets = body.querySelectorAll('details');
      if (dets.length) detOpen = Array.prototype.map.call(dets, d => d.open);
    } catch (e) { detOpen = null; }
    // 0.90 (F-01): сохраняем прокрутку списка .cc-list между перерисовками.
    let listScroll = null;
    try {
      const list0 = body.querySelector('.cc-list');
      if (list0) listScroll = list0.scrollTop;
    } catch (e) { listScroll = null; }
    body.innerHTML = html;
    if (detOpen) {
      try {
        const dets2 = body.querySelectorAll('details');
        for (let i = 0; i < dets2.length && i < detOpen.length; i++) if (detOpen[i] && !dets2[i].open) dets2[i].open = true;
      } catch (e) { /* noop */ }
    }
    if (listScroll != null) {
      try {
        const list1 = body.querySelector('.cc-list');
        if (list1) list1.scrollTop = listScroll;
      } catch (e) { /* noop */ }
    }
    if (S.tab === 'dataedit') { const ta = $('#ccDocJson'); if (ta) ta.value = S.doc.text || ''; }
    if (S.tab === 'inspect') ccInspectorMount();
    // 0.92: модули событий/лога/уровней/сохранений (каждый — отдельный файл).
    if (S.tab === 'events' && window.OTEventsPanel) OTEventsPanel.mount($('#ccEvents'), { exe: S.exe, engine: S.engine, snapshot: S.snap, reloadState: () => ccLoadState(), toast: (m, t) => toast(m, t) });
    if (S.tab === 'msglog' && window.OTMsgLog) OTMsgLog.mount($('#ccMsgLog'), { exe: S.exe, engine: S.engine, getSnapshot: () => S.snap, reloadState: () => ccLoadState() });
    if (S.tab === 'saves' && window.OTSaveEditor) OTSaveEditor.mount($('#ccSavePanel'), { exe: S.exe, gameExe: S.exe });
    if (S.tab === 'levels' && window.OTMapEditor) OTMapEditor.mount($('#ccMapEditor'), { exe: S.exe, engine: S.engine, snapshot: S.snap, reloadState: () => ccLoadState(), toast: (m, t) => toast(m, t) });
    if (S.tab === 'actors') ccRenderActorInfo();
    if (S.tab === 'mapex') ccDrawMapEx();
    if (S.tab === 'history' && !S.hist.loaded && S.exe) ccHistLoad();
    if (S.tab === 'presets' && !S.presets.loaded && S.exe) ccPresetsLoad();
    if (S.tab === 'map' || S.tab === 'mapex') ccEnsureMapView();
  }

  // --- : вкладка «Локализация» — правка подписей, экспорт/импорт ---
  // Оригинальные имена и ID не изменяются: правится только отображение
  // (data/varloc/<sha1>.json). Ручная правка важнее словаря и автоперевода.
  // 0.90 (F-11): фильтр/строки таблицы локализации вынесены отдельно —
  // поиск обновляет только <tbody> и счётчик, не пересоздавая input (курсор
  // больше не прыгает в конец) и не теряя прокрутку/правку.
  function ccLocFiltered() {
    const rows = ccLocNames();
    const q = (S.q.loc || '').trim().toLowerCase();
    const kindF = S.q.locKind || '';
    const list = rows.filter(r => (!kindF || r.kind === kindF) && (!q || r.name.toLowerCase().indexOf(q) >= 0 ||
      OTLoc.label(r.name).toLowerCase().indexOf(q) >= 0 || r.kindLabel.toLowerCase().indexOf(q) >= 0));
    return { rows: rows, list: list };
  }
  function ccLocBodyHtml(list) {
    if (!list.length) return '<tr><td colspan="5" class="hint">Нет имён для локализации (откройте снимок игры).</td></tr>';
    const kindRu = ccLocKindRu();
    let body = '';
    for (const r of ccPageSlice(list, ccLimit('loc'))) {
      const e = OTLoc.entry(r.name);
      const lbl = e && e.label ? e.label : '';
      const src = !e || !e.label ? 'оригинал' : (e.src === 'user' ? 'пользователь' : (e.src === 'auto' ? 'движок' : 'словарь'));
      const editing = S.loc && S.loc.edit === r.name;
      body += '<tr data-loc-row="' + esc(r.name) + '">' +
        '<td><code>' + esc(r.name) + '</code><div class="hint">' + esc(r.kindLabel) + (r.id != null ? ' #' + esc(r.id) : '') + '</div></td>' +
        '<td>' + esc(lbl ? (e.doubtful && lbl !== r.name ? lbl + ' (' + r.name + ')' : lbl) : '—') +
        (e && e.desc ? '<div class="hint">' + esc(e.desc) + '</div>' : '') + '</td>' +
        '<td class="hint">' + esc(src) + '</td>' +
        '<td>' + (editing
          ? '<input type="text" id="ccLocLabel" placeholder="Название на языке интерфейса" value="' + esc(lbl) + '">' +
            '<input type="text" id="ccLocDesc" placeholder="Описание (необязательно)" value="' + esc(e && e.desc ? e.desc : '') + '">'
          : '') + '</td>' +
        '<td>' + (editing
          ? '<button type="button" class="btn small" data-cc="loc-save" data-orig="' + esc(r.name) + '">Сохранить</button> ' +
            '<button type="button" class="btn small secondary" data-cc="loc-cancel">Отмена</button>'
          : '<button type="button" class="btn small secondary" data-cc="loc-edit" data-orig="' + esc(r.name) + '" title="' + esc(tr('Редактировать')) + '" aria-label="' + esc(tr('Редактировать')) + '">✎</button> ' +
            '<button type="button" class="btn small secondary" data-cc="loc-reset" data-orig="' + esc(r.name) + '" title="Вернуть оригинальное название">Сброс</button>') +
        '</td></tr>';
    }
    return body;
  }
  function ccLocHtml() {
    const kindRu = ccLocKindRu();
    const f = ccLocFiltered();
    const rows = f.rows, list = f.list;
    const kindF = S.q.locKind || '';
    const kinds = [];
    for (const r of rows) if (r.kind && kinds.indexOf(r.kind) < 0) kinds.push(r.kind);
    let h = '<p class="hint">Названия переменных, переключателей, предметов и т.п. показываются на языке ' +
      'интерфейса. Оригинальные имена, ID и значения не меняются — локализация хранится отдельно и ' +
      'используется только для отображения. Ручная правка имеет приоритет над словарём и машинным переводом.</p>';
    h += '<div class="inline-form">' +
      '<button type="button" class="btn small" data-cc="loc-tr" title="Перевести до 8 неизвестных слов через движок перевода">Перевести через движок</button>' +
      '<button type="button" class="btn small secondary" data-cc="loc-export">Экспорт</button>' +
      '<button type="button" class="btn small secondary" data-cc="loc-import">Импорт</button>' +
      '<span class="hint">' + esc(S.loc && S.loc.msg ? S.loc.msg : '') + '</span>' +
      '</div>';
    h += '<input type="file" id="ccLocFile" accept=".json,application/json" hidden>';
    h += '<div class="search-row"><input type="text" id="ccSearch" placeholder="Поиск по оригиналу или переводу…" value="' + esc(S.q.loc || '') + '">' +
      '<select id="ccLocKind" data-cc="loc-kind" title="Фильтр по типу сущности"><option value="">Все типы</option>' +
      kinds.map(k => '<option value="' + esc(k) + '"' + (kindF === k ? ' selected' : '') + '>' + esc((kindRu[k] || k)) + '</option>').join('') +
      '</select>' +
      '<span class="hint" id="ccCount">' + esc(ccCountLabel(rows.length, Math.min(list.length, ccLimit('loc')))) + '</span></div>';
    h += '<div class="table-wrap scroll-320"><table class="grid"><thead><tr><th>Оригинал</th><th>Отображение</th><th>Источник</th><th>Правка</th><th></th></tr></thead><tbody id="ccLocTbody">' + ccLocBodyHtml(list) + '</tbody></table></div>';
    h += '<div id="ccMore">' + ccMoreBtn('loc', list.length) + '</div>';
    return h;
  }

  // : подпись результата сканера на языке интерфейса (по kind+id из снимка).
  // 0.90 (F-12): один индекс id→запись на рендер (Map) вместо линейного find
  // на каждую строку результата (было до ~1.5 млн сравнений).
  function ccScanIndex(snap) {
    const s = snap || S.snap || {};
    if (S.scanIdx && S.scanIdx.snap === s) return S.scanIdx.map;
    const map = { var: new Map(), sw: new Map(), item: new Map(), weapon: new Map(), armor: new Map(), actor: new Map() };
    const fill = (arr, m) => { for (const x of (arr || [])) if (x && x.id != null) m.set(Number(x.id), x); };
    fill(s.variables, map.var); fill(s.switches, map.sw);
    fill(s.items, map.item); fill(s.weapons, map.weapon); fill(s.armors, map.armor);
    fill(s.actors, map.actor);
    S.scanIdx = { snap: s, map: map };
    return map;
  }
  function ccScanLabel(it, idx) {
    const snap = S.snap || {};
    const id = Number(it && it.id);
    const k = String((it && it.k) || '');
    const im = idx || ccScanIndex(snap);
    const find = (key) => { const m = im && im[key]; return m ? (m.get(id) || null) : null; };
    let name = '';
    if (k === 'var') { const x = find('var'); if (x) name = x.name; if (name) return OTLoc.label(name); return tr('Переменная') + ' ' + id; }
    if (k === 'sw') { const x = find('sw'); if (x) name = x.name; if (name) return OTLoc.label(name); return tr('Переключатель') + ' ' + id; }
    if (k === 'item') { const x = find('item'); if (x && x.name) return OTLoc.label(x.name) + ' ×'; return tr('Предмет') + ' ' + id; }
    if (k === 'weapon') { const x = find('weapon'); if (x && x.name) return OTLoc.label(x.name) + ' ×'; return tr('Оружие') + ' ' + id; }
    if (k === 'armor') { const x = find('armor'); if (x && x.name) return OTLoc.label(x.name) + ' ×'; return tr('Броня') + ' ' + id; }
    if (k === 'gold') return tr('Золото');
    if (k === 'px') return tr('Игрок X');
    if (k === 'py') return tr('Игрок Y');
    if (k.indexOf('actor_') === 0) {
      const a = find('actor');
      const nm = a ? OTLoc.label(a.name) : (tr('Персонаж') + ' ' + id);
      const sfx = { actor_hp: 'HP', actor_mp: 'MP', actor_tp: 'TP', actor_level: tr('уровень'), actor_exp: tr('опыт') }[k] || '';
      return nm + (sfx ? ': ' + sfx : '');
    }
    return (it && it.label) || (k + ' ' + id);
  }

  // --- Data Lock: сканер значений (аналог DataLock MTool) ---
  function ccScannerHtml() {
    const sc = S.scan || { value: '', results: null, err: '' };
    const locks = (S.snap && S.snap.scanLocks) || [];
    let h = '<p class="hint">Поиск значения во всех данных игры (переменные, переключатели, золото, предметы, HP/MP/TP/уровень…). Отметьте «Lock» — значение будет удерживаться.</p>';
    h += '<div class="inline-form">' +
      '<input type="text" id="ccScanVal" placeholder="Значение (число, true/false, строка)" value="' + esc(sc.value || '') + '">' +
      '<button type="button" class="btn" data-cc="scan-search">New Search</button>' +
      '<button type="button" class="btn secondary" data-cc="scan-clear" title="Снять все блокировки сканера">Unlock all</button>' +
      '</div>';
    let msg = sc.err || '';
    if (!msg && sc.results) msg = 'Найдено: ' + sc.results.length;
    h += '<div id="ccScanMsg" class="hint">' + esc(msg) + '</div>';
    if (sc.results) {
      let rows = '';
      if (!sc.results.length) rows = '<tr><td colspan="3" class="hint">Ничего не найдено.</td></tr>';
      const scanIdx = ccScanIndex(S.snap || {});
      for (const it of ccPageSlice(sc.results, ccLimit('scanner'))) {
        const locked = locks.some(l => l.k === it.k && Number(l.id) === Number(it.id));
        const vv = (typeof it.v === 'string') ? it.v : JSON.stringify(it.v);
        rows += '<tr><td><label class="check"><input type="checkbox" data-cc="scan-lock" data-k="' + esc(it.k) + '" data-id="' + esc(it.id) + '" data-v="' + esc(vv) + '"' + (locked ? ' checked' : '') + '> Lock</label></td>' +
          '<td>' + esc(ccScanLabel(it, scanIdx)) + '</td><td>' + esc(String(it.v)) + '</td></tr>';
      }
      h += '<div class="table-wrap scroll-320"><table class="grid"><thead><tr><th>Lock</th><th>Что</th><th>Val</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
      h += ccMoreRow('scanner', sc.results.length);
    }
    return h;
  }
  function ccScanCollectLocks() {
    const out = [];
    document.querySelectorAll('#ccBody input[data-cc="scan-lock"]:checked').forEach(el => {
      let v = el.dataset.v;
      if (v === 'true') v = true; else if (v === 'false') v = false;
      else if (typeof v === 'string' && v !== '' && isFinite(Number(v))) v = Number(v);
      out.push({ k: el.dataset.k, id: Number(el.dataset.id) || 0, v: v });
    });
    return out;
  }
  async function ccScanSearch(val) {
    const exe = S.exe;
    const sc = S.scan;
    // 0.90 (F-07): seq-гард поиска — устаревший ответ при смене игры/новом
    // запросе не затирает результаты.
    const seq = (sc.seq = (sc.seq || 0) + 1);
    sc.value = String(val == null ? '' : val);
    sc.err = '';
    sc.results = null;
    ccMsg('… scan.search');
    const r = await ccAct('scan.search', { value: sc.value }, { silent: true, exe: exe });
    if (S.exe !== exe || sc !== S.scan || seq !== sc.seq) return;
    if (r && r.ok) {
      const res = r.result || {};
      sc.results = Array.isArray(res.matches) ? res.matches : [];
      ccMsg('Найдено: ' + sc.results.length + (sc.results.length >= 300 ? ' (показаны первые 300)' : ''), false);
    } else {
      sc.err = (r && r.error) || 'ошибка поиска';
      ccMsg(sc.err, true);
    }
    ccRenderBody(true);
  }
  async function ccScanLockToggle() {
    const list = ccScanCollectLocks();
    if (!list.length) {
      await ccDo('lock.scanRelease', {});
    } else {
      await ccDo('lock.scan', { list: list });
    }
  }

  // --- MCenter ---
  function ccMcHtml() {
    const s = S.snap || {};
    const fl = s.flags || {};
    const sp = s.speed || {};
    const g = S.god || freshGod();
    const as = S.autosave || { enable: false, min: 5 };
    let h = '';

    // (i) строка: золото / карта / время игры
    h += '<div class="cc-summary">';
    h += '<span class="hint">Золото:</span><b>' + esc(s.gold == null ? '—' : s.gold) + '</b>';
    h += '<input type="number" id="ccGoldVal" class="cc-num" value="' + esc(s.gold == null ? 0 : s.gold) + '" title="Золото (число)">';
    h += '<button type="button" class="btn small" data-cc="gold-set">Задать</button>';
    h += '<button type="button" class="btn small secondary" data-cc="gold-gain" data-n="1000">+1000</button>';
    h += '<span class="hint">Карта:</span><b id="ccMapName" title="' + esc(OTLoc.title(s.mapName || '')) + '">' + esc(OTLoc.label(s.mapName || '') || '—') + '</b>';
    h += '<span class="hint">Время игры:</span><b id="ccPlaytime">' + esc(ccPlaytime(s.playtime)) + '</b>';
    h += '</div>';

    // (a) SceneManager.push / pop
    let b = '<div class="actions">';
    for (const n of ['Status', 'Equip', 'Skill', 'Item', 'Menu', 'Load', 'Save', 'Options', 'Debug']) {
      b += '<button type="button" class="btn small" data-cc="scene" data-name="' + n + '">' + n + '</button>';
    }
    b += '<button type="button" class="btn small secondary" data-cc="scene-pop">ScenePop</button></div>';
    h += ccSec('SceneManager: push / pop', b);

    // (b) Fix
    b = '<div class="actions">';
    for (const f of [['erasePicture', 'Erase Picture'], ['clearEvent', 'Clear Event'], ['clearMoveRoute', 'Clear Move Route'], ['closeWindow', 'Close Window'], ['gotoTitle', 'GOTO Title'], ['gotoMap', 'GOTO Map'], ['fadeInScreen', 'FadeInScreen'], ['fixCrash', 'Fix Crash']]) {
      b += '<button type="button" class="btn small secondary" data-cc="fix" data-name="' + f[0] + '" title="' + esc(f[0]) + '">' + esc(f[1]) + '</button>';
    }
    b += '</div>';
    h += ccSec('Fix', b);

    // (c) GodMode: Lock + LockValue + Max для HP/MP/TP
    b = '';
    for (const m of ['hp', 'mp', 'tp']) {
      const st = g[m] || { on: false, value: 0, max: false };
      b += '<div class="cc-row"><b>' + m.toUpperCase() + '</b>' +
        '<label class="inline"><input type="checkbox" id="ccGodLock_' + m + '" data-cc="god-lock" data-mode="' + m + '"' + (st.on ? ' checked' : '') + '> Lock</label>' +
        '<input type="number" class="cc-num" id="ccGodVal_' + m + '" data-cc="god-val" data-mode="' + m + '" value="' + esc(st.value) + '" title="LockValue">' +
        '<label class="inline"><input type="checkbox" id="ccGodMax_' + m + '" data-cc="god-max" data-mode="' + m + '"' + (st.max ? ' checked' : '') + '> Max</label>' +
        '</div>';
    }
    h += ccSec('GodMode (HP / MP / TP)', b);

    // (d) Quick
    b = '<div class="actions">';
    for (const q of [['win', 'Win'], ['escape', 'Escape'], ['enemyHp1', 'EnemyHp: 1'], ['enemyHpMax', 'EnemyHp: Max'], ['recoverParty', 'RecoverParty'], ['partyHp1', 'PartyHp: 1'], ['lose', 'Lose'], ['partyHp0', 'PartyHp: 0']]) {
      b += '<button type="button" class="btn small secondary" data-cc="quick" data-name="' + q[0] + '">' + esc(q[1]) + '</button>';
    }
    b += '</div>';
    h += ccSec('Quick', b);

    // (e) Enable-флажки (состояние из snapshot.flags).
    // : unlockEquip/unlockChoice убраны — в стандартных MV/MZ нет полей,
    // которые движок читал бы (были фиктивными кнопками).
    b = '<div class="cc-flags">';
    for (const f of [['noclip', 'Noclip'], ['mouseTeleport', 'Mouse Teleport'], ['encounter', 'Encounter'], ['menu', 'Menu'], ['save', 'Save'], ['formation', 'Formation'], ['followers', 'Followers'], ['alwaysDash', 'Always Dash'], ['clickToMove', 'Click To Move']]) {
      b += '<label class="check"><input type="checkbox" data-cc="enable" data-name="' + f[0] + '"' + (fl[f[0]] ? ' checked' : '') + '> ' + esc(f[1]) + '</label>';
    }
    b += '</div>';
    h += ccSec('Enable', b);

    // (f) скорость / опыт / шрифт
    b = '<div class="fields-row">';
    b += '<label class="field"><span>SpeedUpMultiply</span><input type="number" step="any" data-cc="speed" data-field="mult" value="' + esc(fmtNum(sp.mult, 1)) + '"></label>';
    b += '<label class="field"><span>MoveSpeedAdd</span><input type="number" step="any" data-cc="speed" data-field="moveSpeedAdd" value="' + esc(fmtNum(sp.moveSpeedAdd, 0)) + '"></label>';
    b += '<label class="field"><span>EXPMultiply</span><input type="number" step="any" data-cc="speed" data-field="expMult" value="' + esc(fmtNum(sp.expMult, 1)) + '"></label>';
    // : FontSize — только RGSS (в MV/MZ масштаб шрифта идёт через OT_FONT_SCALE,
    // прежний контрол был пустышкой); AlwaysSpeedUp убран — флаг никто не читал.
    if (ccKind() === 'rgss') b += '<label class="field"><span>FontSize</span><input type="number" step="1" data-cc="speed" data-field="fontSize" value="' + esc(fmtNum(sp.fontSize, 0)) + '"></label>';
    b += '</div>';
    h += ccSec('Скорость и опыт', b);

    // (g) AutoSave — только MV/MZ: в RGSS-хуке автосохранения нет (0.86 —
    // секция не показывается, чтобы не обещать несуществующую функцию).
    if (ccKind() !== 'rgss') {
      b = '<div class="inline-form">' +
        '<label class="inline"><input type="checkbox" data-cc="autosave-en"' + (as.enable ? ' checked' : '') + '> Enable</label>' +
        '<label class="inline">каждые <input type="number" min="1" class="cc-num" data-cc="autosave-min" value="' + esc(as.min == null ? 5 : as.min) + '"> мин</label>' +
        '<button type="button" class="btn small secondary" data-cc="saveNow">Backup SaveData Now</button>' +
        '</div>';
      h += ccSec('AutoSave', b);

      // (h) SaveRaw / LoadRaw — тоже только MV/MZ.
      b = '<div class="actions"><button type="button" class="btn small secondary" data-cc="saveRaw">SaveRaw</button>' +
        '<button type="button" class="btn small secondary" data-cc="loadRaw">LoadRaw</button></div>';
      h += ccSec('SaveRaw / LoadRaw', b);
    }

    return h;
  }

  // --- Предметы / Оружие / Броня ---
  function ccItemsSelId(kind) {
    const key = S.sel.item || '';
    if (key.indexOf(kind + ':') !== 0) return null;
    const n = Number(key.split(':')[1]);
    return isFinite(n) ? n : null;
  }
  function ccItemRows(kind, list) {
    if (!list.length) return '<div class="hint cc-pad">Ничего не найдено.</div>';
    const selId = ccItemsSelId(kind);
    const lim = ccLimit(kind === 'item' ? 'items' : kind === 'weapon' ? 'weapons' : 'armors');
    let h = '';
    for (const it of ccPageSlice(list, lim)) {
      const key = kind + ':' + it.id;
      const locked = S.locks.items.has(key);
      // : Lock предметов — только kind='item' (у оружия/брони лок писал в
      // _items — не тот инвентарь; чекбокс для них был ошибочным).
      const lockBox = kind === 'item'
        ? '<input type="checkbox" data-cc="item-lock" data-key="' + esc(key) + '"' + (locked ? ' checked' : '') + ' title="Lock">'
        : '';
      h += '<div class="cc-item' + (it.id === selId ? ' sel' : '') + '" data-cc-sel="item" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">' +
        lockBox +
        '<span class="cc-nm" title="' + esc(OTLoc.title(it.name)) + '">' + esc(it.id) + ': ' + esc(OTLoc.label(it.name)) + '</span>' +
        '<span class="cc-cnt">×' + esc(it.count == null ? 0 : it.count) + '</span>' +
        ccFavBtn(key) +
        '</div>';
    }
    return h;
  }
  function ccItemSideHtml(kind, selId) {
    const arr = ccArr(kind);
    const it = selId != null ? arr.find(x => x.id === selId) : null;
    if (!it) return '<div class="cc-side"><p class="hint">Выберите строку слева.</p></div>';
    const title = kind === 'item' ? 'Предмет' : kind === 'weapon' ? 'Оружие' : 'Броня';
    let h = '<div class="cc-side">';
    h += '<div class="sub-head">' + title + ' ' + esc(it.id) + '</div>';
    h += '<label class="field wide"><span>Name</span><input type="text" value="' + esc(OTLoc.label(it.name) || '') + '" readonly title="' + esc(OTLoc.title(it.name)) + '"></label>' +
      (OTLoc.label(it.name) !== (it.name || '') ? '<p class="hint">' + esc(tr('Оригинал')) + ': <code>' + esc(it.name || '') + '</code></p>' : '') +
      '<label class="field wide"><span>Description</span><textarea rows="2" readonly>' + esc(it.desc || '') + '</textarea></label>';
    h += '<div class="inline-form"><label class="field"><span>Amount</span><input type="number" id="ccItemAmount" min="0" value="' + esc(it.count == null ? 0 : it.count) + '"></label>';
    h += '<button type="button" class="btn small" data-cc="item-set" data-kind="' + kind + '" data-id="' + esc(it.id) + '">Set</button>';
    for (const n of [-100, -1, 1, 100]) {
      h += '<button type="button" class="btn small secondary" data-cc="item-gain" data-kind="' + kind + '" data-id="' + esc(it.id) + '" data-n="' + n + '">' + (n > 0 ? '+' + n : '−' + Math.abs(n)) + '</button>';
    }
    h += '</div></div>';
    return h;
  }
  function ccItemsTab(kind) {
    const tab = kind === 'item' ? 'items' : kind === 'weapon' ? 'weapons' : 'armors';
    const arr = ccArr(kind);
    const q = S.q[tab] || '';
    const list = ccFavFilter(kind, ccFilterArr(arr, q));
    const selId = ccItemsSelId(kind);
    let h = '<div class="search-row"><input type="text" id="ccSearch" placeholder="Поиск по названию или id…" value="' + esc(q) + '">' + ccFavOnlyBox() + '<span class="hint" id="ccCount">' + esc(ccCountLabel(arr.length, Math.min(list.length, ccLimit(tab)))) + '</span></div>';
    h += '<div class="cc-panes"><div class="cc-list" id="ccList">' + ccItemRows(kind, list) + '</div>' + ccItemSideHtml(kind, selId) + '</div>';
    h += '<div id="ccMore">' + ccMoreBtn(tab, list.length) + '</div>';
    return h;
  }

  // --- Переключатели / Переменные ---
  function ccSwitchRows(list) {
    if (!list.length) return '<tr><td colspan="4" class="hint">Ничего не найдено.</td></tr>';
    let h = '';
    for (const sw of ccPageSlice(list, ccLimit('switches'))) {
      h += '<tr><td><input type="checkbox" data-cc="sw-toggle" data-id="' + esc(sw.id) + '"' + (sw.v ? ' checked' : '') + '></td>' +
        '<td title="' + esc(ccNmTitle(sw.name)) + '">' + esc(sw.id) + ': ' + esc(ccNm(sw.name)) + '</td>' +
        '<td>' + (sw.v ? 'вкл' : 'выкл') + '</td><td>' + ccFavBtn('sw:' + sw.id) +
        ' <button type="button" class="btn small secondary" data-cc="sw-inspect" data-id="' + esc(sw.id) + '" title="' + esc(tr('Открыть в инспекторе')) + '">' + esc(tr('Инспектор')) + '</button></td></tr>';
    }
    return h;
  }
  function ccSwitchesHtml() {
    const arr = (S.snap && S.snap.switches) || [];
    const q = S.q.switches || '';
    const list = ccFavFilter('sw', ccFilterArr(arr, q));
    let h = '<div class="search-row"><input type="text" id="ccSearch" placeholder="Поиск по номеру или имени…" value="' + esc(q) + '">' + ccFavOnlyBox() + '<span class="hint" id="ccCount">' + esc(ccCountLabel(arr.length, Math.min(list.length, ccLimit('switches')))) + '</span></div>';
    h += '<div class="actions">' +
      '<button type="button" class="btn small secondary" data-cc="locks-save" data-kind="switches" title="Запомнить включённые переключатели">Save Lock Status</button>' +
      '<button type="button" class="btn small secondary" data-cc="locks-load" data-kind="switches" title="Снова применить сохранённые значения"' + ccUnsupAttr('lock.apply') + '>Load Lock Status</button>' +
      '</div>';
    h += '<div class="table-wrap scroll-320"><table class="grid"><thead><tr><th></th><th>ID: имя</th><th>Значение</th><th></th></tr></thead><tbody id="ccTbody">' + ccSwitchRows(list) + '</tbody></table></div>';
    h += '<div id="ccMore">' + ccMoreBtn('switches', list.length) + '</div>';
    return h;
  }
  function ccVarRows(list) {
    if (!list.length) return '<tr><td colspan="5" class="hint">Ничего не найдено.</td></tr>';
    let h = '';
    for (const v of ccPageSlice(list, ccLimit('variables'))) {
      // 0.86: тип значения сохраняем — строковая переменная правится текстом
      // (числовой input превращал строку в 0), числовая получает кнопки ±1/±10.
      // 0.90 (F-04): объекты/массивы — JSON-предпросмотр + JSON-редактор
      // инспектора (var.set для них запрещён), bool — select true/false.
      const isStr = typeof v.v === 'string';
      const vtype = ccVarTypeName(v);
      const isBool = vtype === 'bool';
      const isJson = vtype === 'json';
      const isNumLike = vtype === 'num' || vtype === 'empty';
      const val = (v.v == null) ? (isStr ? '' : 0) : v.v;
      const checked = S.varSel && S.varSel.has(String(v.id));
      const steps = isNumLike ?
        '<button type="button" class="btn small secondary" data-cc="var-gain" data-id="' + esc(v.id) + '" data-n="-10" title="−10">−10</button>' +
        '<button type="button" class="btn small secondary" data-cc="var-gain" data-id="' + esc(v.id) + '" data-n="-1" title="−1">−1</button>' +
        '<button type="button" class="btn small secondary" data-cc="var-gain" data-id="' + esc(v.id) + '" data-n="1" title="+1">+1</button>' +
        '<button type="button" class="btn small secondary" data-cc="var-gain" data-id="' + esc(v.id) + '" data-n="10" title="+10">+10</button>' : '';
      let valCell = '';
      if (isJson) {
        let jtxt = '';
        try { jtxt = JSON.stringify(v.v); } catch (e) { jtxt = String(v.v); }
        const prev = jtxt.length > 140 ? jtxt.slice(0, 140) + '…' : jtxt;
        valCell = '<textarea class="cc-mono cc-var-json" data-cc="var-val" data-json="1" data-id="' + esc(v.id) + '" rows="2" readonly title="' + esc(prev) + '">' + esc(prev) + '</textarea>';
      } else if (isBool) {
        valCell = '<select data-cc="var-val" data-bool="1" data-str="0" data-id="' + esc(v.id) + '">' +
          '<option value="true"' + (v.v ? ' selected' : '') + '>true</option>' +
          '<option value="false"' + (!v.v ? ' selected' : '') + '>false</option></select>';
      } else {
        valCell = '<input type="' + (isStr ? 'text' : 'number') + '" class="cc-num" data-cc="var-val" data-str="' + (isStr ? '1' : '0') + '" data-id="' + esc(v.id) + '" value="' + esc(val) + '">';
      }
      // 0.87: чекбокс выбора строки для пакетного редактирования.
      h += '<tr><td><input type="checkbox" data-cc="var-check" data-id="' + esc(v.id) + '"' + (checked ? ' checked' : '') + '></td>' +
        '<td title="' + esc(ccNmTitle(v.name)) + '">' + esc(v.id) + ': ' + esc(ccNm(v.name)) + '</td>' +
        '<td>' + valCell + '</td>' +
        '<td class="cc-var-btns">' + (isJson ? '' : '<button type="button" class="btn small" data-cc="var-set" data-id="' + esc(v.id) + '">Set</button>') + steps +
        '<button type="button" class="btn small secondary" data-cc="var-inspect" data-id="' + esc(v.id) + '" title="' + esc(tr(isJson ? 'Открыть JSON-редактор' : 'Открыть в инспекторе')) + '">' + esc(tr(isJson ? 'JSON-редактор' : 'Инспектор')) + '</button></td>' +
        '<td>' + ccFavBtn('var:' + v.id) + '</td></tr>';
    }
    return h;
  }
  function ccVariablesHtml() {
    const arr = (S.snap && S.snap.variables) || [];
    const q = S.q.variables || '';
    const type = String(S.varType || 'all');
    const list = ccVarVisible();
    const selN = S.varSel ? S.varSel.size : 0;
    let h = '<div class="search-row"><input type="text" id="ccSearch" placeholder="Поиск по номеру или имени…" value="' + esc(q) + '">' + ccFavOnlyBox() +
      '<select id="ccVarType" data-cc="var-type" title="' + esc(tr('Фильтр по типу значения')) + '">' +
      '<option value="all"' + (type === 'all' ? ' selected' : '') + '>' + esc(tr('Все типы')) + '</option>' +
      '<option value="num"' + (type === 'num' ? ' selected' : '') + '>' + esc(tr('Числа')) + '</option>' +
      '<option value="str"' + (type === 'str' ? ' selected' : '') + '>' + esc(tr('Строки')) + '</option>' +
      '<option value="empty"' + (type === 'empty' ? ' selected' : '') + '>' + esc(tr('Пустые')) + '</option>' +
      '<option value="json"' + (type === 'json' ? ' selected' : '') + '>' + esc(tr('Объекты/JSON')) + '</option>' +
      '</select>' +
      '<span class="hint" id="ccCount">' + esc(ccCountLabel(arr.length, Math.min(list.length, ccLimit('variables')))) + '</span></div>';
    // 0.87: панель пакетного редактирования выбранных переменных.
    h += '<div class="actions cc-var-batch">' +
      '<span class="hint" id="ccVarSelCount">' + esc(tr('Выбрано') + ': ' + selN) + '</span>' +
      '<button type="button" class="btn small secondary" data-cc="var-sel-all">' + esc(tr('Выбрать все видимые')) + '</button>' +
      '<button type="button" class="btn small secondary" data-cc="var-sel-none">' + esc(tr('Снять выбор')) + '</button>' +
      '<input type="text" id="ccVarBatchVal" class="cc-num" placeholder="' + esc(tr('Значение')) + '" value="' + esc(S.varBatch.val) + '">' +
      '<button type="button" class="btn small" id="ccVarBatchSet" data-cc="var-batch-set"' + (selN ? '' : ' disabled') + '>' + esc(tr('Установить выбранным')) + '</button>' +
      '<input type="number" id="ccVarBatchDelta" class="cc-num" step="any" title="' + esc(tr('Шаг')) + '" value="' + esc(S.varBatch.delta) + '">' +
      '<button type="button" class="btn small secondary" id="ccVarBatchGain" data-cc="var-batch-gain"' + (selN ? '' : ' disabled') + '>' + esc(tr('Прибавить')) + '</button>' +
      '</div>';
    h += '<div class="actions">' +
      '<button type="button" class="btn small secondary" data-cc="locks-save" data-kind="variables" title="Запомнить ненулевые переменные">Save Lock Status</button>' +
      '<button type="button" class="btn small secondary" data-cc="locks-load" data-kind="variables" title="Снова применить сохранённые значения"' + ccUnsupAttr('lock.apply') + '>Load Lock Status</button>' +
      '</div>';
    h += '<div class="table-wrap scroll-320"><table class="grid"><thead><tr><th></th><th>ID: имя</th><th>Значение</th><th></th><th></th></tr></thead><tbody id="ccTbody">' + ccVarRows(list) + '</tbody></table></div>';
    h += '<div id="ccMore">' + ccMoreBtn('variables', list.length) + '</div>';
    return h;
  }

  // --- Персонажи ---
  function ccActorSel() {
    const actors = (S.snap && S.snap.actors) || [];
    if (S.sel.actor != null) {
      const a = actors.find(x => x.id === S.sel.actor);
      if (a) return a;
    }
    return actors.find(x => x.inParty) || actors[0] || null;
  }
  function ccClassOptions(a) {
    const cls = (S.snap && S.snap.classes) || [];
    let h = '', found = false;
    for (const c of cls) {
      if (c.id === a.classId) found = true;
      h += '<option value="' + esc(c.id) + '"' + (c.id === a.classId ? ' selected' : '') + '>' + esc(c.id) + ': ' + esc(OTLoc.label(c.name)) + '</option>';
    }
    if (!found) {
      if (a.classId != null) {
        h = '<option value="' + esc(a.classId) + '" selected>' + esc(a.classId) + (a.className ? ': ' + esc(a.className) : '') + '</option>' + h;
      } else {
        h = '<option value="">—</option>' + h;
      }
    }
    return h;
  }
  function ccActorRows(list) {
    if (!list.length) return '<div class="hint cc-pad">Ничего не найдено.</div>';
    const sel = ccActorSel();
    const sid = sel ? sel.id : null;
    let h = '';
    for (const a of ccPageSlice(list, ccLimit('actors'))) {
      h += '<div class="cc-item' + (a.id === sid ? ' sel' : '') + '" data-cc-sel="actor" data-id="' + esc(a.id) + '">' +
        '<input type="checkbox" data-cc="actor-party" data-id="' + esc(a.id) + '"' + (a.inParty ? ' checked' : '') + ' title="In team">' +
        '<span class="cc-nm" title="' + esc(OTLoc.title(a.name)) + '">' + esc(a.id) + ': ' + esc(OTLoc.label(a.name)) + '</span>' +
        (a.inParty ? '<span class="cc-cnt">в группе</span>' : '') +
        ccFavBtn('actor:' + a.id) +
        '</div>';
    }
    return h;
  }
  function ccActorSideHtml(a) {
    if (!a) return '<div class="cc-side"><p class="hint">Выберите персонажа слева.</p></div>';
    function fld(field, label, type, val) {
      return '<label class="field"><span>' + label + '</span><input type="' + type + '" data-cc="actor-field" data-id="' + esc(a.id) + '" data-field="' + field + '" value="' + esc(val == null ? '' : val) + '"></label>';
    }
    let h = '<div class="cc-side">';
    h += '<div class="sub-head">Персонаж ' + esc(a.id) + ': ' + esc(OTLoc.label(a.name)) + '</div>';
    h += '<div class="fields-row">';
    h += fld('name', 'Name', 'text', a.name);
    h += fld('nickname', 'Nickname', 'text', a.nickname);
    h += '<label class="field"><span>Class</span><select data-cc="actor-field" data-id="' + esc(a.id) + '" data-field="classId">' + ccClassOptions(a) + '</select></label>';
    h += '</div>';
    h += '<label class="field wide"><span>Description</span><input type="text" data-cc="actor-field" data-id="' + esc(a.id) + '" data-field="desc" value="' + esc(a.desc || '') + '"></label>';
    h += '<div class="fields-row">';
    h += fld('level', 'Level', 'number', a.level);
    h += fld('exp', 'EXP', 'number', a.exp);
    h += fld('hp', 'HP', 'number', a.hp);
    h += fld('mp', 'MP', 'number', a.mp);
    h += fld('tp', 'TP', 'number', a.tp);
    h += '</div>';
    h += '<label class="check"><input type="checkbox" data-cc="actor-party" data-id="' + esc(a.id) + '"' + (a.inParty ? ' checked' : '') + '> In team</label>';
    h += '<div class="actions">' +
      '<button type="button" class="btn small secondary" data-cc="actor-info" data-kind="param">Param</button>' +
      '<button type="button" class="btn small secondary" data-cc="actor-info" data-kind="state">State</button>' +
      '<button type="button" class="btn small secondary" data-cc="actor-info" data-kind="skill">Skill</button>' +
      '</div>';
    h += '<div id="ccActorInfo" class="out"></div>';
    h += '</div>';
    return h;
  }
  function ccActorsHtml() {
    const actors = (S.snap && S.snap.actors) || [];
    if (!actors.length) return '<p class="hint">В снимке нет персонажей.</p>';
    const q = S.q.actors || '';
    const list = ccFavFilter('actor', ccFilterArr(actors, q));
    const sel = ccActorSel();
    let h = '<div class="search-row"><input type="text" id="ccSearch" placeholder="Поиск персонажа…" value="' + esc(q) + '">' + ccFavOnlyBox() + '<span class="hint" id="ccCount">' + esc(ccCountLabel(actors.length, Math.min(list.length, ccLimit('actors')))) + '</span></div>';
    h += '<div class="cc-panes"><div class="cc-list" id="ccList">' + ccActorRows(list) + '</div>' + ccActorSideHtml(sel) + '</div>';
    h += '<div id="ccMore">' + ccMoreBtn('actors', list.length) + '</div>';
    return h;
  }
  function ccActorDetailHtml(ent) {
    if (!ent) return '';
    const esc2 = esc;
    let h = '';
    // Параметры персонажа (включая breakdown база/экипировка/состояние/итог).
    const params = Array.isArray(ent.parameters) ? ent.parameters.filter(p => p && typeof p === 'object') : [];
    if (params.length) {
      h += '<div class="otml-h">' + esc2(tr('Параметры персонажа')) + '</div><div class="table-wrap"><table class="grid"><thead><tr><th>' + esc2(tr('Параметр')) + '</th><th>' + esc2(tr('Значение')) + '</th><th>' + esc2(tr('Детали')) + '</th></tr></thead><tbody>';
      for (const p of params.slice(0, 80)) {
        const bd = (p.breakdown && typeof p.breakdown === 'object') ? p.breakdown : {};
        const val = (bd.final !== undefined ? bd.final : (p.value !== undefined ? p.value : (p.final !== undefined ? p.final : '')));
        const det = [];
        if (bd.base !== undefined) det.push('base ' + bd.base);
        if (bd.plus !== undefined) det.push('plus ' + bd.plus);
        if (bd.equip !== undefined) det.push('equip ' + bd.equip);
        if (bd.state !== undefined) det.push('state ' + bd.state);
        if (bd.buff !== undefined) det.push('buff ' + bd.buff);
        if (bd.other !== undefined) det.push('other ' + bd.other);
        if (!det.length && p.base !== undefined) det.push('base ' + p.base);
        if (!det.length && p.plus !== undefined) det.push('plus ' + p.plus);
        h += '<tr><td>' + esc2(OTLoc.label(p.label || p.key || '')) + '</td><td><b>' + esc2(val) + '</b></td><td class="hint">' + esc2(det.join(' · ')) + '</td></tr>';
      }
      h += '</tbody></table></div>';
    }
    const ch = (ent.children && typeof ent.children === 'object') ? ent.children : {};
    const skills = Array.isArray(ch.skills) ? ch.skills : [];
    h += '<div class="otml-h">' + esc2(tr('Навыки персонажа') + ' (' + skills.length + ')') + '</div>';
    if (skills.length) {
      h += '<div class="otml-badges">';
      for (const s of skills.slice(0, 120)) {
        const sid = int(s.skillId !== undefined ? s.skillId : s.id, 0);
        h += '<span class="oti-badge">' + esc2(OTLoc.label(s.name || s.originalName || ('#' + sid))) + ' <button type="button" class="btn small secondary" data-cc="actor-act" data-act="skill.forget" data-skill-id="' + esc2(sid) + '" title="' + esc2(tr('Забыть навык')) + '">×</button></span> ';
      }
      h += '</div>';
    } else h += '<p class="hint">' + esc2(tr('Нет навыков.')) + '</p>';
    const states = Array.isArray(ch.states) ? ch.states : [];
    h += '<div class="otml-h">' + esc2(tr('Состояния персонажа') + ' (' + states.length + ')') + '</div>';
    if (states.length) {
      h += '<div class="otml-badges">';
      for (const st of states.slice(0, 120)) {
        const id = int(st.stateId !== undefined ? st.stateId : st.id, 0);
        h += '<span class="oti-badge">' + esc2(OTLoc.label(st.stateName || st.name || ('#' + id))) + ' <button type="button" class="btn small secondary" data-cc="actor-act" data-act="state.remove" data-state-id="' + esc2(id) + '" title="' + esc2(tr('Снять состояние')) + '">×</button></span> ';
      }
      h += '</div>';
    } else h += '<p class="hint">' + esc2(tr('Нет состояний.')) + '</p>';
    const learn = Array.isArray(ch.learnableSkills) ? ch.learnableSkills : [];
    if (learn.length) {
      h += '<details class="more"><summary>' + esc2(tr('Изучаемые навыки') + ' (' + learn.length + ')') + '</summary><div class="otml-badges">';
      for (const s of learn.slice(0, 120)) {
        const sid = int(s.skillId !== undefined ? s.skillId : s.id, 0);
        h += '<span class="oti-badge">' + esc2(OTLoc.label(s.name || s.originalName || ('#' + sid))) +
          ' <button type="button" class="btn small secondary" data-cc="actor-act" data-act="skill.learn" data-skill-id="' + esc2(sid) + '" title="' + esc2(tr('Изучить навык')) + '">+</button></span> ';
      }
      h += '</div></details>';
    }
    const allStates = (S.cat.state && S.cat.state.for === S.exe) ? S.cat.state.items : [];
    if (allStates.length) {
      h += '<div class="actions"><label class="field"><span>' + esc2(tr('Наложить состояние')) + '</span><select id="ccActorStateSel">' +
        allStates.slice(0, 200).map(s => '<option value="' + esc2(s.id) + '">' + esc2(s.name || s.originalName || ('#' + s.id)) + '</option>').join('') +
        '</select></label><button type="button" class="btn small secondary" data-cc="actor-act" data-act="state.add" data-state-sel="1">' + esc2(tr('Наложить состояние')) + '</button></div>';
    }
    if (ent.warnings && ent.warnings.length) h += '<div class="oti-warn">' + esc2(ent.warnings.slice(0, 5).join(' · ')) + '</div>';
    return h;
  }
  function ccRenderActorInfo() {
    const el = $('#ccActorInfo');
    if (!el) return;
    const a = ccActorSel();
    if (!a || !S.actorInfo) { el.textContent = ''; return; }
    let txt = '';
    if (S.actorInfo === 'param') {
      const p = a.params;
      if (Array.isArray(p) && p.length) {
        const names = ['MHP', 'MMP', 'ATK', 'DEF', 'MAT', 'MDF', 'AGI', 'LUK'];
        txt = p.map((v, i) => (names[i] || ('#' + i)) + ': ' + v).join('   ');
      } else if (p && typeof p === 'object') {
        txt = Object.keys(p).map(k => k + ': ' + p[k]).join('   ');
      } else {
        txt = tr('— (в снимке нет параметров)');
      }
    } else if (S.actorInfo === 'state') {
      const st = a.states || a.state || null;
      if (Array.isArray(st)) txt = st.length ? st.map(x => (x && typeof x === 'object') ? (x.name || x.id) : x).join(', ') : tr('нет состояний');
      else txt = tr('— (в снимке нет состояний)');
    } else if (S.actorInfo === 'skill') {
      const sk = a.skills || a.skill || null;
      if (Array.isArray(sk)) txt = sk.length ? sk.map(x => (x && typeof x === 'object') ? (x.name || x.id) : x).join(', ') : tr('нет навыков');
      else txt = tr('— (в снимке нет навыков)');
    }
    const key = S.exe + ':' + a.id + ':' + S.actorInfo;
    if (S.actorDetail && S.actorDetail.key === key) {
      el.innerHTML = ccActorDetailHtml(S.actorDetail.entity);
      return;
    }
    el.textContent = txt;
    // 0.92: подробности параметров/навыков/состояний — из инспектора
    // (адаптер отдаёт entity с breakdown и children); кэшируем по ключу.
    if (S.actorDetailLoading === key) return;
    S.actorDetailLoading = key;
    api('/api/inspector/entity?gameExe=' + encodeURIComponent(S.exe) + '&type=actor&id=' + encodeURIComponent(a.id))
      .then(r => {
        if (S.actorDetailLoading !== key) return;
        S.actorDetailLoading = '';
        if (r && r.ok && r.entity) {
          S.actorDetail = { key: key, entity: r.entity };
          const now = $('#ccActorInfo');
          if (now && S.actorInfo && ccActorSel() && ccActorSel().id === a.id) now.innerHTML = ccActorDetailHtml(r.entity);
        }
      }).catch(() => { if (S.actorDetailLoading === key) S.actorDetailLoading = ''; });
  }

  // --- Карта ---
  // 0.89 QA: в «Карта»/«MapEx» можно выбрать другую карту (не текущую) —
  // грузим её статически (сущность map инспектора: размер + все события).
  function ccMapMapId() {
    const s = S.snap || {};
    return S.sel.map != null ? Number(S.sel.map) : (s.mapId != null ? Number(s.mapId) : null);
  }
  function ccLiveMapView() {
    const s = S.snap || {};
    return {
      mapId: s.mapId != null ? Number(s.mapId) : null, live: true,
      width: Number(s.mapW) || 0, height: Number(s.mapH) || 0,
      pass: Array.isArray(s.pass) ? s.pass : [],
      events: Array.isArray(s.mapEvents) ? s.mapEvents : [],
      name: s.mapName || '', loading: false, err: ''
    };
  }
  // 0.90 (F-09): ключ карты включает exe — карта с тем же номером в другой
  // игре не должна показываться как загруженная для текущей.
  function ccMapViewKey(mid) { return String(S.exe || '') + '|' + String(mid); }
  function ccMapViewCur() {
    const mid = ccMapMapId();
    if (mid == null) return null;
    const key = ccMapViewKey(mid);
    if (S.mapView && Number(S.mapView.mapId) === Number(mid) && S.mapViewKey === key) return S.mapView;
    const s = S.snap || {};
    if (Number(mid) === Number(s.mapId)) return ccLiveMapView();
    return null;
  }
  async function ccEnsureMapView() {
    const s = S.snap || {};
    const mid = ccMapMapId();
    if (mid == null) { S.mapView = null; S.mapViewKey = ''; return; }
    if (Number(mid) === Number(s.mapId)) {
      S.mapView = ccLiveMapView();
      S.mapViewKey = ccMapViewKey(mid);
      return;
    }
    const key = ccMapViewKey(mid);
    if (S.mapViewKey === key && S.mapView) return;
    const exe = S.exe;
    S.mapViewKey = key;
    S.mapView = { mapId: mid, live: false, width: 0, height: 0, pass: [], events: [], name: '', loading: true, err: '' };
    ccRenderBody();
    const ctl = ccAbortNew('mapview');
    try {
      const r = await api('/api/inspector/entity?gameExe=' + encodeURIComponent(exe) + '&type=map&id=' + encodeURIComponent(mid), ccSig(ctl));
      if (S.mapViewKey !== key || S.exe !== exe) return;
      if (!r || r.ok === false || !r.entity) {
        S.mapView = Object.assign({}, S.mapView, { loading: false, err: String((r && r.error) || tr('Карта не прочитана')) });
      } else {
        const e = r.entity;
        const prms = Array.isArray(e.parameters) ? e.parameters : [];
        const pv = (k) => { const p = prms.filter(x => x && x.key === k)[0]; return p ? p.value : null; };
        const evs = (e.children && Array.isArray(e.children.events)) ? e.children.events : [];
        S.mapView = {
          mapId: mid, live: false,
          width: Number(pv('width')) || 0, height: Number(pv('height')) || 0,
          pass: [], name: String(e.name || e.originalName || ('Карта #' + mid)),
          events: evs.map(x => {
            const pcnt = Array.isArray(x.pages) ? x.pages.length : (Number(x.pages) || 0);
            return { id: x.id, name: x.name || x.originalName || ('Событие #' + x.id), x: x.x, y: x.y, pages: pcnt };
          }),
          loading: false, err: ''
        };
      }
    } catch (err) {
      if (S.mapViewKey === key && S.exe === exe && !ccIsAbort(err)) S.mapView = Object.assign({}, S.mapView, { loading: false, err: String(err && err.message || err) });
    }
    if (S.mapViewKey === key && S.exe === exe && (S.tab === 'map' || S.tab === 'mapex')) ccRenderBody();
  }
  function ccSelEvent() {
    if (S.sel.event == null) return null;
    const view = ccMapViewCur();
    const list = (view && view.events) ? view.events : ((S.snap && S.snap.mapEvents) || []);
    const e = list.find(x => Number(x.id) === Number(S.sel.event));
    if (e) return e;
    return ((S.snap && S.snap.mapEvents) || []).find(x => Number(x.id) === Number(S.sel.event)) || null;
  }
  function ccEventRows(list) {
    if (!list.length) return '<div class="hint cc-pad">Ничего не найдено.</div>';
    const sel = ccSelEvent();
    const sid = sel ? sel.id : null;
    let h = '';
    for (const e of ccPageSlice(list, ccLimit('map'))) {
      h += '<div class="cc-item' + (e.id === sid ? ' sel' : '') + '" data-cc-sel="event" data-id="' + esc(e.id) + '">' +
        '<span class="cc-nm" title="' + esc(OTLoc.title(e.name)) + '">' + esc(e.id) + ': ' + esc(OTLoc.label(e.name)) + '</span>' +
        '<span class="cc-cnt">' + esc(e.x) + ',' + esc(e.y) + '</span></div>';
    }
    return h;
  }
  function ccMapHtml() {
    const s = S.snap || {};
    const maps = s.maps || [];
    const cur = S.sel.map != null ? S.sel.map : (s.mapId != null ? s.mapId : null);
    const pl = s.player || {};
    const view = ccMapViewCur();
    const liveSel = (s.mapId != null && Number(cur) === Number(s.mapId));
    const mvKey = ccMapViewKey(cur);
    const mvCur = (S.mapView && Number(S.mapView.mapId) === Number(cur) && S.mapViewKey === mvKey) ? S.mapView : null;
    const mapBusy = (mvCur && mvCur.loading) || (!view && !liveSel);
    const mapErr = (mvCur && mvCur.err) ? mvCur.err : '';
    const evs = view ? (view.events || []) : [];
    const q = S.q.map || '';
    const list = ccFilterArr(evs, q);
    const ev = ccSelEvent();
    let h = '<div class="inline-form">';
    h += '<label class="field"><span>Карта</span><select data-cc="map-sel" id="ccMapSel">';
    let found = false;
    for (const m of maps) {
      const isSel = m.id === cur;
      if (isSel) found = true;
      h += '<option value="' + esc(m.id) + '"' + (isSel ? ' selected' : '') + '>' + esc(ccPad4(m.id)) + ': ' + esc(OTLoc.label(m.name)) + '</option>';
    }
    if (!found && cur != null) h += '<option value="' + esc(cur) + '" selected>' + esc(ccPad4(cur)) + (s.mapName ? ': ' + esc(OTLoc.label(s.mapName)) : '') + '</option>';
    h += '</select></label>';
    h += '<span class="hint">Текущая карта:</span><b id="ccMapCurName" title="' + esc(OTLoc.title(s.mapName)) + '">' + esc(OTLoc.label(s.mapName) || '—') + '</b>';
    h += '<span class="hint">Игрок:</span><b id="ccMapPlPos">' + esc(pl.x == null ? '?' : pl.x) + ', ' + esc(pl.y == null ? '?' : pl.y) + '</b>';
    h += '</div>';
    if (mapBusy) h += '<p class="hint">' + esc(tr('Загрузка карты…')) + '</p>';
    if (mapErr) {
      const base = tr('Карта не прочитана');
      h += '<p class="hint cc-bad">' + esc(String(mapErr) === base ? base : (base + ': ' + mapErr)) + '</p>';
    }
    if (view && view.live === false && !view.loading && !view.err) {
      h += '<p class="hint">' + esc(tr('Выбрана не текущая карта — события и условия читаются статически из файлов игры; живое состояние и запуск недоступны.')) + '</p>';
    }
    h += '<div class="search-row"><input type="text" id="ccSearch" placeholder="Поиск события…" value="' + esc(q) + '"><span class="hint" id="ccCount">' + esc(ccCountLabel(evs.length, Math.min(list.length, ccLimit('map')))) + '</span></div>';
    h += '<div class="cc-panes">';
    h += '<div class="cc-list" id="ccList">' + ccEventRows(list) + '</div>';
    h += '<div class="cc-side">';
    h += '<div class="inline-form">' +
      '<label class="inline">X <input type="number" id="ccTpX" class="cc-num" value="' + esc(pl.x == null ? 0 : pl.x) + '"></label>' +
      '<label class="inline">Y <input type="number" id="ccTpY" class="cc-num" value="' + esc(pl.y == null ? 0 : pl.y) + '"></label>' +
      '<button type="button" class="btn small" data-cc="map-tp">TPTo</button>' +
      '</div>';
    h += '<div class="actions">' +
      '<button type="button" class="btn small secondary" data-cc="map-tog-self">Toggle All SelfSwitch</button>' +
      '<button type="button" class="btn small secondary" data-cc="map-tog-cond">Toggle All Conditions</button>' +
      '<button type="button" class="btn small secondary" data-cc="map-tpevent">TPToEvent</button>' +
      '<label class="inline"><input type="checkbox" data-cc="enable" data-name="noclip"' + (s.flags && s.flags.noclip ? ' checked' : '') + '> Noclip</label>' +
      '</div>';
    h += '<div class="sub-head">Событие</div>';
    if (ev) h += '<p class="hint">' + esc(ev.id) + ': ' + esc(OTLoc.label(ev.name)) + ' — x: ' + esc(ev.x) + ', y: ' + esc(ev.y) + '</p>';
    else h += '<p class="hint">Выберите событие в списке слева.</p>';
    h += '<div id="ccEvActions">' + ccEventActionsHtml() + '</div>';
    h += '</div></div>';
    h += '<div id="ccMore">' + ccMoreBtn('map', list.length) + '</div>';
    return h;
  }

  // --- действия события (страницы + команды) ---
  const CC_EV_TRIG = { 0: 'Действие', 1: 'Касание игроком', 2: 'Касание событием', 3: 'Автозапуск', 4: 'Параллельно' };
  const CC_CMD = {
    0: 'Пусто', 101: 'Показать текст', 401: 'Текст', 102: 'Выбор', 402: 'Когда [выбор]', 403: 'Когда отмена', 404: 'Конец выбора',
    103: 'Ввод числа', 104: 'Выбор предмета', 105: 'Бегущий текст', 405: 'Строка текста',
    108: 'Комментарий', 408: 'Комментарий', 111: 'Условие', 411: 'Иначе', 412: 'Конец условия',
    112: 'Цикл', 413: 'Повтор', 113: 'Выход из цикла', 115: 'Прервать событие', 117: 'Общее событие', 118: 'Метка', 119: 'Переход к метке',
    121: 'Переключатели', 122: 'Переменные', 123: 'Self-переключатель', 124: 'Таймер',
    125: 'Золото', 126: 'Предметы', 127: 'Оружие', 128: 'Броня', 129: 'Состав партии', 201: 'Переход игрока',
    202: 'Позиция транспорта', 203: 'Позиция события', 204: 'Прокрутка карты', 205: 'Маршрут движения', 206: 'Ожидание',
    211: 'Анимация', 212: 'Пузырь', 213: 'Удалить событие', 221: 'Затемнение экрана', 222: 'Осветление экрана',
    223: 'Тон экрана', 224: 'Вспышка', 225: 'Тряска', 230: 'Ожидать движение', 231: 'Показать картинку',
    232: 'Двигать картинку', 233: 'Поворот картинки', 234: 'Тон картинки', 235: 'Стереть картинку',
    241: 'BGM', 242: 'BGM стоп', 245: 'BGS', 249: 'ME', 250: 'SE', 251: 'Остановить звук', 261: 'Видео',
    281: 'Имя карты', 282: 'Тайлсет', 301: 'Бой', 601: 'Если победа', 602: 'Если побег', 603: 'Если поражение',
    604: 'Конец боя', 302: 'Магазин', 303: 'Ввод имени', 351: 'Меню', 352: 'Сохранение', 353: 'Game Over',
    355: 'Скрипт', 655: 'Скрипт (строка)', 356: 'Команда плагина', 357: 'Команда плагина'
  };
  // 0.89 QA-раунд 4: описания команд событий (серверные шаблоны и сводка)
  // переводятся шаблонным I18N.cmd на язык интерфейса.
  function ccCmdTxt(s) {
    try { if (window.I18N && typeof I18N.cmd === 'function') return I18N.cmd(String(s)); } catch (e) { /* noop */ }
    return tr(String(s));
  }
  function ccCmdSummary(code, p) {
    p = Array.isArray(p) ? p : [];
    const s0 = (v) => (v == null ? '' : String(v));
    switch (code) {
      case 401: case 405: return s0(p[0]);
      case 102: return Array.isArray(p[0]) ? p[0].join(' / ') : s0(p[0]);
      case 402: return s0(p[1]);
      case 108: case 408: return s0(p[0]).slice(0, 100);
      case 355: case 655: return s0(p[0]).slice(0, 120);
      case 356: case 357: return s0(p[0]) + (p[1] ? ' ' + (function () { try { return JSON.stringify(p[1]).slice(0, 100); } catch (e) { return ''; } })() : '');
      case 117: return '#' + s0(p[0]);
      case 111: {
        const t = Number(p[0]);
        if (t === 0) return 'перекл ' + s0(p[1]) + ' = ' + (p[2] ? 'ON' : 'OFF');
        if (t === 1) return 'перем ' + s0(p[1]) + ' ' + (['=', '>=', '<=', '>', '<', '!='][Number(p[2]) || 0]) + ' ' + (Number(p[3]) === 1 ? ('перем ' + s0(p[4])) : s0(p[4]));
        if (t === 2) return 'self ' + s0(p[1]) + ' = ' + (p[2] ? 'ON' : 'OFF');
        if (t === 11) return 'кнопка ' + s0(p[1]);
        if (t === 12) return 'скрипт: ' + s0(p[1]).slice(0, 60);
        return 'тип ' + t;
      }
      case 121: return 'перекл ' + s0(p[0]) + '..' + s0(p[1]) + ' -> ' + (Number(p[2]) === 0 ? 'ON' : 'OFF');
      case 122: return 'перем ' + s0(p[0]) + '..' + s0(p[1]) + ' оп' + s0(p[2]) + ' = ' + (Number(p[3]) === 1 ? ('перем ' + s0(p[4])) : s0(p[4]));
      case 123: return 'self ' + s0(p[0]) + ' -> ' + (Number(p[1]) === 0 ? 'ON' : 'OFF');
      case 125: return (Number(p[0]) === 1 ? '-' : '+') + s0(Number(p[1]) === 1 ? ('перем ' + p[2]) : p[2]);
      case 126: case 127: case 128: return 'id ' + s0(p[0]) + ' ' + (Number(p[1]) === 1 ? '-' : '+') + ' ' + s0(Number(p[3]) === 1 ? ('перем ' + p[2]) : p[2]);
      case 129: return 'актор ' + s0(p[0]) + (Number(p[1]) === 0 ? ' в партию' : ' из партии');
      case 201: return Number(p[0]) === 0 ? ('карта ' + s0(p[1]) + ' (' + s0(p[2]) + ',' + s0(p[3]) + ')') : 'по переменной';
      case 206: return s0(p[0]) + ' кадр.';
      case 231: return 'id ' + s0(p[0]);
      case 241: case 245: case 249: case 250: return s0(p[0]);
      case 301: return 'id ' + s0(p[0]);
      case 302: return 'товары: ' + (Array.isArray(p[0]) ? p[0].length : 0);
      default: {
        try { const j = JSON.stringify(p); return (j && j !== '[]') ? j.slice(0, 90) : ''; } catch (e) { return ''; }
      }
    }
  }
  // 0.89 QA: условия страницы можно менять прямо в карточке события
  // (переключить переключатель/self/item/актора, задать переменную).
  function ccCondChipBtns(pg, evId, liveMap) {
    const out = [];
    const snap = S.snap || {};
    const cond = pg.cond || {};
    const conds = Array.isArray(pg.conditions) ? pg.conditions : [];
    const mk = (label, tip, act, args, dis) => '<button type="button" class="btn small secondary cc-cond-btn" data-cc="ev-cond" data-id="' + esc(evId) + '" data-act="' + esc(act) + '" data-args="' + esc(JSON.stringify(args || {})) + '"' + (dis ? ' disabled' : '') + ' title="' + esc(tip || '') + '">' + esc(label) + '</button>';
    if (conds.length) {
      for (const c of conds) {
        if (!c || typeof c !== 'object') continue;
        const a = (c.action && c.action.args) || {};
        const nm = String(c.name || c.type || '');
        const mark = c.met === true ? ' ✓' : (c.met === false ? ' ✗' : ' ?');
        if (c.type === 'switch') {
          const id = Number(a.id || c.idRef || 0); if (!id) continue;
          const x = (snap.switches || []).find(v => Number(v.id) === id);
          const curB = !!(x && (x.v === true || Number(x.v) === 1));
          out.push(mk('перекл ' + id + (curB ? ' ON' : ' OFF') + mark, nm + ': ' + tr('нажмите, чтобы переключить'), 'switch.set', { id: id, v: !curB }));
        } else if (c.type === 'variable') {
          const id = Number(a.id || c.idRef || 0);
          const need = Number(a.v !== undefined ? a.v : ((c.required && c.required.min) || 0));
          if (!id) continue;
          out.push(mk('перем ' + id + ' := ' + need + mark, nm + ': ' + tr('нажмите, чтобы задать требуемое значение'), 'var.set', { id: id, v: need }));
        } else if (c.type === 'self_switch') {
          const ch = (c.required && c.required.ch) || a.ch || 'A';
          const cur = (c.current === true || Number(c.current) === 1);
          out.push(mk('self ' + ch + mark, nm, 'map.eventSelfSwitch', { id: Number(a.id || evId), ch: ch, v: !cur }, !c.activatable));
        } else if (c.type === 'item') {
          const id = Number(a.id || c.idRef || 0); if (!id) continue;
          const it = (snap.items || []).find(v => Number(v.id) === id); const n = it ? Number(it.v || 0) : 0;
          out.push(mk('предмет ' + id + mark, nm, 'item.set', { kind: 'item', id: id, n: n > 0 ? 0 : 1 }));
        } else if (c.type === 'actor') {
          const id = Number(a.id || (c.required && c.required.actorId) || c.idRef || 0); if (!id) continue;
          const act = (snap.actors || []).find(v => Number(v.id) === id); const inp = act ? !!act.inParty : false;
          out.push(mk('актор ' + id + mark, nm, 'actor.party', { id: id, inTeam: !inp }));
        } else {
          out.push('<span class="hint">' + esc(nm + mark) + '</span>');
        }
      }
      return out.join(' ');
    }
    const swVal = (id) => { const x = (snap.switches || []).find(v => Number(v.id) === id); return !!(x && (x.v === true || Number(x.v) === 1)); };
    if (cond.switch1Valid && cond.switch1Id) out.push(mk('перекл ' + cond.switch1Id + (swVal(cond.switch1Id) ? ' ON' : ' OFF'), tr('нажмите, чтобы переключить'), 'switch.set', { id: cond.switch1Id, v: !swVal(cond.switch1Id) }));
    if (cond.switch2Valid && cond.switch2Id) out.push(mk('перекл ' + cond.switch2Id + (swVal(cond.switch2Id) ? ' ON' : ' OFF'), tr('нажмите, чтобы переключить'), 'switch.set', { id: cond.switch2Id, v: !swVal(cond.switch2Id) }));
    if (cond.variableValid && cond.variableId) out.push(mk('перем ' + cond.variableId + ' := ' + cond.variableValue, tr('нажмите, чтобы задать требуемое значение'), 'var.set', { id: cond.variableId, v: cond.variableValue }));
    if (cond.selfSwitchValid) {
      const ch = cond.selfSwitchCh || 'A';
      const ss = pg.selfSwitches || {};
      const cur = (ss[ch] === true || Number(ss[ch]) === 1);
      out.push(mk('self ' + ch + (cur ? ' ON' : ' OFF'), tr('нажмите, чтобы переключить'), 'map.eventSelfSwitch', { id: evId, ch: ch, v: !cur }, !liveMap));
    }
    if (cond.itemValid && cond.itemId) {
      const it = (snap.items || []).find(v => Number(v.id) === Number(cond.itemId)); const n = it ? Number(it.v || 0) : 0;
      out.push(mk('предмет ' + cond.itemId + (n > 0 ? ' есть' : ' нет'), tr('нажмите, чтобы переключить'), 'item.set', { kind: 'item', id: cond.itemId, n: n > 0 ? 0 : 1 }));
    }
    if (cond.actorValid && cond.actorId) {
      const act = (snap.actors || []).find(v => Number(v.id) === Number(cond.actorId)); const inp = act ? !!act.inParty : false;
      out.push(mk('актор ' + cond.actorId + (inp ? ' в партии' : ' нет'), tr('нажмите, чтобы переключить'), 'actor.party', { id: cond.actorId, inTeam: !inp }));
    }
    return out.join(' ');
  }
  function ccEventActionsHtml() {
    const ev = ccSelEvent();
    if (!ev) return '';
    const info = S.ev || {};
    let h = '<div class="sub-head">Действия события</div>';
    if (info.id !== ev.id || (!info.data && !info.err)) {
      h += '<p class="hint">Нажмите кнопку, чтобы прочитать страницы события и его команды.</p>';
      h += '<button type="button" class="btn small" data-cc="ev-load" data-id="' + esc(ev.id) + '">Показать действия</button>';
      return h;
    }
    if (info.err) { h += '<p class="hint cc-bad">' + esc(info.err) + '</p>'; return h; }
    const d = info.data || {};
    const liveMap = info.liveMap !== false;
    const pages = Array.isArray(d.pages) ? d.pages : [];
    if (!pages.length) { h += '<p class="hint">У события нет страниц.</p>'; return h; }
    h += '<p class="hint">' + esc(OTLoc.label(d.name) || '') + (d.note ? ' · note: ' + esc(String(d.note).slice(0, 100)) : '') + ' · ' + esc(tr('страниц:')) + ' ' + pages.length +
      ' · ' + esc(tr('активная стр.:')) + ' ' + (d.pageIndex != null && d.pageIndex >= 0 ? (d.pageIndex + 1) : '—') + (d.erased ? ' · ' + esc(tr('СТЁРТО')) : '') + (!liveMap ? ' · ' + esc(tr('статически')) : '') + '</p>';
    const ss0 = (pages[0] && pages[0].selfSwitches) || {};
    if (liveMap) {
      h += '<div class="actions">' +
        '<button type="button" class="btn small" data-cc="ev-start" data-id="' + esc(ev.id) + '" title="Выполнить команды активной страницы события">▶ Запустить</button>';
      for (const ch of ['A', 'B', 'C', 'D']) {
        h += '<label class="inline" title="Self-switch ' + ch + ' этого события"><input type="checkbox" data-cc="ev-self" data-id="' + esc(ev.id) + '" data-ch="' + ch + '"' + (ss0[ch] ? ' checked' : '') + '> Self ' + ch + '</label>';
      }
      h += '<button type="button" class="btn small secondary" data-cc="ev-erase" data-id="' + esc(ev.id) + '" data-erased="1" title="Временно убрать событие с карты">Стереть</button>' +
        '<button type="button" class="btn small secondary" data-cc="ev-erase" data-id="' + esc(ev.id) + '" data-erased="0" title="Вернуть событие на карту">Вернуть</button>' +
        '</div>';
      h += '<div class="inline-form">' +
        '<label class="inline">X <input type="number" id="ccEvX" class="cc-num" value="' + esc(d.x == null ? ev.x : d.x) + '"></label>' +
        '<label class="inline">Y <input type="number" id="ccEvY" class="cc-num" value="' + esc(d.y == null ? ev.y : d.y) + '"></label>' +
        '<button type="button" class="btn small secondary" data-cc="ev-move" data-id="' + esc(ev.id) + '">Перенести</button>' +
        '</div>';
    }
    for (let pi = 0; pi < pages.length; pi++) {
      const pg = pages[pi] || {};
      const cond = pg.cond || {};
      const cd = [];
      if (cond.switch1Valid) cd.push(tr('перекл') + ' ' + cond.switch1Id + '=ON');
      if (cond.switch2Valid) cd.push(tr('перекл') + ' ' + cond.switch2Id + '=ON');
      if (cond.variableValid) cd.push(tr('перем') + ' ' + cond.variableId + ' >= ' + cond.variableValue);
      if (cond.selfSwitchValid) cd.push('self ' + (cond.selfSwitchCh || 'A') + '=ON');
      if (cond.itemValid) cd.push(tr('предмет') + ' ' + cond.itemId);
      if (cond.actorValid) cd.push(tr('актор') + ' ' + cond.actorId);
      if (!cd.length && Array.isArray(pg.conditions)) {
        for (const c of pg.conditions) {
          if (!c || typeof c !== 'object') continue;
          cd.push(String(c.name || c.type || '') + (c.met === true ? ' ✓' : (c.met === false ? ' ✗' : '')));
        }
      }
      const trg = CC_EV_TRIG[pg.trigger] != null ? CC_EV_TRIG[pg.trigger] : (pg.triggerName || ('trigger ' + pg.trigger));
      const ss = pg.selfSwitches || {};
      const ssOn = Object.keys(ss).filter(k => ss[k]).join(',');
      const list = Array.isArray(pg.list) ? pg.list : [];
      h += '<details class="cc-ev-pg"' + (pi === 0 ? ' open' : '') + '><summary>' + esc(tr('Стр.')) + ' ' + (pi + 1) + ' · ' + esc(trg) +
        (cd.length ? ' · ' + esc(tr('условия:')) + ' ' + esc(cd.join(', ')) : '') + ' · ' + esc(tr('команд:')) + ' ' + list.length + (ssOn ? ' · self ' + esc(ssOn) : '') + '</summary>';
      const chips = ccCondChipBtns(pg, ev.id, liveMap);
      if (chips) h += '<div class="cc-ev-conds">' + chips + '</div>';
      if (liveMap) {
        h += '<div class="cc-ev-run"><button type="button" class="btn small secondary" data-cc="ev-start-page" data-id="' + esc(ev.id) + '" data-page="' + pi + '" title="' + esc(tr('Запустить именно эту страницу события')) + '">▶ ' + esc(tr('Страница') + ' ' + (pi + 1)) + '</button></div>';
      }
      for (const c of list) {
        const nm = CC_CMD[c.c] != null ? CC_CMD[c.c] : ('cmd ' + c.c);
        // Статический предпросмотр: c.text — уже полное описание команды (не дублируем имя).
        const fullText = (c.text !== undefined && c.text !== null) ? String(c.text) : null;
        const desc = fullText !== null ? '' : ccCmdSummary(c.c, c.p || []);
        const line = fullText !== null ? ccCmdTxt(fullText) : (tr(nm) + (desc ? ': ' + ccCmdTxt(desc) : ''));
        h += '<div class="cc-ev-cmd" style="margin-left:' + (Math.max(0, Math.min(12, Number(c.i) || 0)) * 12) + 'px">' + esc(line) + '</div>';
      }
      h += '</details>';
    }
    return h;
  }
  async function ccEvAct(act, args, id) {
    // 0.90 (F-05): фиксируем игру на время действия события.
    const exe = S.exe;
    const r = await ccAct(act, args, { exe: exe });
    if (S.exe !== exe) return r;
    await ccLoadState();
    if (S.exe !== exe) return r;
    if (id != null) await ccLoadEventInfo(id); else ccRenderBody(true);
    return r;
  }
  async function ccLoadEventInfo(id) {
    // 0.90 (F-08): seq-гард + привязка к exe/выбранному событию — устаревший
    // ответ (событие A после выбора B) не перезаписывает S.ev. Предыдущая
    // загрузка отменяется (AbortController).
    const exe = S.exe;
    // Устаревший вызов (событие уже другое — пользователь кликнул B, пока
    // завершался ccEvAct для A) не должен даже начинать загрузку/менять S.ev.
    if (S.sel.event != null && Number(S.sel.event) !== Number(id)) return;
    const seq = ++S.evSeq;
    const s = S.snap || {};
    const mid = ccMapMapId();
    const liveMap = (mid != null && Number(mid) === Number(s.mapId));
    const ctl = ccAbortNew('ev');
    const stale = () => (seq !== S.evSeq || S.exe !== exe || (S.sel.event != null && Number(S.sel.event) !== Number(id)));
    if (!liveMap) {
      S.ev = { id: id, data: null, err: '', liveMap: false };
      ccRenderBody(true);
      try {
        const r = await api('/api/inspector/preview?gameExe=' + encodeURIComponent(exe) + '&mapId=' + encodeURIComponent(mid) + '&eventId=' + encodeURIComponent(id), ccSig(ctl));
        if (stale()) return;
        if (!r || r.ok === false) {
          S.ev = { id: id, data: null, err: String((r && r.error) || tr('нет данных')), liveMap: false };
        } else {
          const m = r.map || {};
          S.ev = { id: id, liveMap: false, err: '', data: {
            name: String(m.name || ('Событие #' + id)), note: '', x: null, y: null,
            pageIndex: (r.activePageIndex == null ? null : r.activePageIndex),
            pages: (Array.isArray(r.pages) ? r.pages : []).map(pg => ({
              trigger: pg.trigger, triggerName: pg.triggerName,
              conditionsMet: pg.conditionsMet, isActive: pg.isActive,
              conditions: Array.isArray(pg.conditions) ? pg.conditions : [],
              list: (Array.isArray(pg.commands) ? pg.commands : []).map(c => ({ c: c.code, p: null, text: c.text, i: c.indent }))
            }))
          } };
        }
      } catch (e) {
        if (ccIsAbort(e) || stale()) return;
        S.ev = { id: id, data: null, err: String(e && e.message || e), liveMap: false };
      }
      if (stale()) return;
      ccRenderBody(true);
      return;
    }
    S.ev = { id: id, data: null, err: '', liveMap: true };
    ccRenderBody(true);
    const r = await ccAct('map.event', { id: id }, { silent: true, exe: exe });
    if (stale()) return;
    if (r && r.ok) {
      const res = r.result || {};
      if (res && res.ok === false) S.ev = { id: id, data: null, err: res.error || 'ошибка', liveMap: true };
      else S.ev = { id: id, data: res, err: '', liveMap: true };
    } else {
      S.ev = { id: id, data: null, err: (r && r.error) || 'ошибка', liveMap: true };
    }
    ccRenderBody(true);
  }

  // --- Общие события ---
  function ccCommonRows(list) {
    if (!list.length) return '<tr><td colspan="3" class="hint">Ничего не найдено.</td></tr>';
    let h = '';
    for (const e of ccPageSlice(list, ccLimit('common'))) {
      h += '<tr><td title="' + esc(OTLoc.title(e.name)) + '">' + esc(e.id) + ': ' + esc(OTLoc.label(e.name)) + '</td>' +
        '<td>' + esc(e.len == null ? '—' : e.len) + '</td>' +
        '<td><button type="button" class="btn small" data-cc="common-run" data-id="' + esc(e.id) + '">EvInterpreter</button></td></tr>';
    }
    return h;
  }
  function ccCommonHtml() {
    const arr = (S.snap && S.snap.commonEvents) || [];
    const q = S.q.common || '';
    const list = ccFilterArr(arr, q);
    let h = '<div class="search-row"><input type="text" id="ccSearch" placeholder="Поиск общего события…" value="' + esc(q) + '"><span class="hint" id="ccCount">' + esc(ccCountLabel(arr.length, Math.min(list.length, ccLimit('common')))) + '</span></div>';
    h += '<div class="table-wrap scroll-320"><table class="grid"><thead><tr><th>Общее событие</th><th>Event Length</th><th></th></tr></thead><tbody id="ccTbody">' + ccCommonRows(list) + '</tbody></table></div>';
    h += '<div id="ccMore">' + ccMoreBtn('common', list.length) + '</div>';
    return h;
  }

  // --- DataEdit ---
  function ccDataEditHtml() {
    const which = S.doc.which || 'system';
    const opts = [['system', 'system — $gameSystem'], ['screen', 'screen — $gameScreen'], ['party', 'party — $gameParty'], ['player', 'player — $gamePlayer'], ['map', 'map — $gameMap'], ['temp', 'temp — $gameTemp'], ['message', 'message — $gameMessage'], ['variables', 'variables — $gameVariables (все переменные)'], ['switches', 'switches — $gameSwitches (все переключатели)']];
    let h = '<div class="inline-form">';
    h += '<label class="field"><span>Объект</span><select id="ccDocWhich" data-cc="doc-which">' +
      opts.map(o => '<option value="' + o[0] + '"' + (o[0] === which ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select></label>';
    h += '<button type="button" class="btn small" data-cc="doc-get">Update data</button>';
    h += '<button type="button" class="btn small secondary" data-cc="doc-apply"' + ccUnsupAttr('doc.apply') + '>Apply to game</button>';
    h += '<span class="hint">JSON объекта игры: «Update data» читает, «Apply to game» записывает.</span>';
    h += '</div>';
    h += '<div class="search-row">' +
      '<input type="text" id="ccDocSearch" placeholder="Поиск по ключу или значению…" value="' + esc(S.doc.search || '') + '">' +
      '<button type="button" class="btn small secondary" data-cc="doc-find">Найти далее</button>' +
      '<button type="button" class="btn small secondary" data-cc="doc-findall" title="Искать по всем объектам: system/screen/party/player/map/temp/message + все переменные и переключатели">Искать везде</button>' +
      '<span class="hint" id="ccDocSearchInfo"></span>' +
      '</div>';
    h += '<textarea id="ccDocJson" class="cc-mono" rows="14" spellcheck="false" placeholder="Нажмите «Update data» — здесь появится JSON объекта…"></textarea>';
    return h;
  }

  // --- MapEx (canvas) ---
  function ccMapExHtml() {
    const s = S.snap || {};
    const maps = s.maps || [];
    const cur = S.sel.map != null ? S.sel.map : (s.mapId != null ? s.mapId : null);
    const view = ccMapViewCur();
    const liveSel = (s.mapId != null && Number(cur) === Number(s.mapId));
    const mvKey = ccMapViewKey(cur);
    const mvCur = (S.mapView && Number(S.mapView.mapId) === Number(cur) && S.mapViewKey === mvKey) ? S.mapView : null;
    const mapBusy = (mvCur && mvCur.loading) || (!view && !liveSel);
    const mapErr = (mvCur && mvCur.err) ? mvCur.err : '';
    const W = view ? Number(view.width) || 0 : 0;
    const H = view ? Number(view.height) || 0 : 0;
    const pl = (view && view.live) ? (s.player || {}) : {};
    let h = '<div class="inline-form">';
    h += '<label class="field"><span>Карта</span><select data-cc="map-sel" id="ccMapSelEx">';
    let found = false;
    for (const m of maps) {
      const isSel = m.id === cur;
      if (isSel) found = true;
      h += '<option value="' + esc(m.id) + '"' + (isSel ? ' selected' : '') + '>' + esc(ccPad4(m.id)) + ': ' + esc(OTLoc.label(m.name)) + '</option>';
    }
    if (!found && cur != null) h += '<option value="' + esc(cur) + '" selected>' + esc(ccPad4(cur)) + (s.mapName ? ': ' + esc(OTLoc.label(s.mapName)) : '') + '</option>';
    h += '</select></label>';
    h += '<button type="button" class="btn small secondary" data-cc="zoom" data-d="-1" title="Уменьшить">−</button>';
    h += '<span class="hint" id="ccZoomVal">' + esc(S.zoom) + ' px</span>';
    h += '<button type="button" class="btn small secondary" data-cc="zoom" data-d="1" title="Увеличить">+</button>';
    h += '<label class="inline"><input type="checkbox" id="ccFollow" data-cc="follow"' + (S.follow ? ' checked' : '') + '> Follow Player</label>';
    if (view && view.live) h += '<span class="hint">Pos: <b id="ccMapPos">' + esc(pl.x == null ? '?' : pl.x) + ',' + esc(pl.y == null ? '?' : pl.y) + '</b></span>';
    h += '<span class="cc-legend"><span><i class="cc-lg-nopass"></i>No Pass</span><span><i class="cc-lg-you"></i>You</span><span><i class="cc-lg-event"></i>Event</span></span>';
    h += '</div>';
    if (mapBusy) h += '<p class="hint">' + esc(tr('Загрузка карты…')) + '</p>';
    if (mapErr) {
      const base = tr('Карта не прочитана');
      h += '<p class="hint cc-bad">' + esc(String(mapErr) === base ? base : (base + ': ' + mapErr)) + '</p>';
    }
    h += '<div class="cc-canvas-wrap" id="ccCanvasWrap"><canvas id="ccMapCanvas"></canvas></div>';
    {
      const passTxt = (view && view.live && Array.isArray(view.pass) && view.pass.length) ? tr('проходимость из снимка') : tr('проходимость недоступна');
      const staticTxt = (view && view.live === false) ? (' · ' + tr('статически (не текущая карта)')) : '';
      h += '<p class="hint">' + esc(tr('Карта') + ' ' + W + '×' + H + ' ' + tr('клеток') + ', ' + passTxt + staticTxt + '. ' + tr('Кликните по событию на карте — увидите его действия.')) + '</p>';
    }
    const cp = S.cellPick;
    if (cp && Number(cp.mapId) === Number(cur) && Array.isArray(cp.ids) && cp.ids.length > 1) {
      h += '<div class="inline-form" id="ccCellPick"><span class="hint">' + esc(tr('Клетка') + ' ' + cp.x + ',' + cp.y + ' — ' + tr('события') + ':') + '</span>';
      for (const eid of cp.ids) {
        const e0 = (view && view.events ? view.events.find(x => Number(x.id) === Number(eid)) : null);
        h += '<button type="button" class="btn small' + (S.sel.event != null && Number(S.sel.event) === Number(eid) ? '' : ' secondary') + '" data-cc="cell-pick" data-id="' + esc(eid) + '">' + esc(eid) + (e0 && e0.name ? ': ' + esc(OTLoc.label(e0.name)) : '') + '</button>';
      }
      h += '</div>';
    }
    h += '<div id="ccEvActions">' + (ccSelEvent() ? ccEventActionsHtml() : '') + '</div>';
    return h;
  }
  function ccDrawMapEx() {
    const canvas = $('#ccMapCanvas');
    const wrap = $('#ccCanvasWrap');
    if (!canvas) return;
    const s = S.snap || {};
    const view = ccMapViewCur();
    const W = Math.max(0, Math.floor(Number(view && view.width) || 0));
    const H = Math.max(0, Math.floor(Number(view && view.height) || 0));
    const z = Math.max(8, Math.min(24, Math.floor(Number(S.zoom) || 16)));
    if (!W || !H) { canvas.width = 1; canvas.height = 1; return; }
    const isLive = !!(view && view.live);
    canvas.width = W * z;
    canvas.height = H * z;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#1b2028';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const pass = (isLive && Array.isArray(view.pass)) ? view.pass : [];
    const cells = W * H;
    if (pass.length && cells <= 160000) {
      for (let y = 0; y < H; y++) {
        const row = pass[y] != null ? String(pass[y]) : '';
        if (!row) continue;
        for (let x = 0; x < W && x < row.length; x++) {
          const m = parseInt(row.charAt(x), 16);
          if (isNaN(m)) continue;
          if (m === 0) ctx.fillStyle = '#5a2f36';
          else if ((m & 0xF) === 0xF) ctx.fillStyle = '#2f6b45';
          else ctx.fillStyle = '#2f4f6b';
          ctx.fillRect(x * z, y * z, z, z);
        }
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= W; x++) { ctx.moveTo(x * z + 0.5, 0); ctx.lineTo(x * z + 0.5, canvas.height); }
    for (let y = 0; y <= H; y++) { ctx.moveTo(0, y * z + 0.5); ctx.lineTo(canvas.width, y * z + 0.5); }
    ctx.stroke();
    const evs = (view && Array.isArray(view.events)) ? view.events : [];
    ctx.font = (z >= 14 ? 10 : 8) + 'px ui-monospace, Menlo, Consolas, monospace';
    ctx.textBaseline = 'top';
    for (const ev of evs) {
      const ex = Number(ev.x), ey = Number(ev.y);
      if (!isFinite(ex) || !isFinite(ey)) continue;
      ctx.fillStyle = '#d9a441';
      ctx.fillRect(ex * z + 1, ey * z + 1, Math.max(4, z - 2), Math.max(4, z - 2));
      if (z >= 12) { ctx.fillStyle = '#10131a'; ctx.fillText(String(ev.id), ex * z + 2, ey * z + 1); }
    }
    const selv = ccSelEvent();
    if (selv) {
      const sx2 = Number(selv.x), sy2 = Number(selv.y);
      if (isFinite(sx2) && isFinite(sy2)) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(sx2 * z + 1, sy2 * z + 1, Math.max(4, z - 2), Math.max(4, z - 2));
      }
    }
    const pl = isLive ? (s.player || {}) : {};
    const px = Number(pl.x), py = Number(pl.y);
    if (isFinite(px) && isFinite(py)) {
      ctx.fillStyle = '#6c8cff';
      ctx.beginPath();
      ctx.arc(px * z + z / 2, py * z + z / 2, Math.max(3, z / 2 - 1), 0, Math.PI * 2);
      ctx.fill();
      if (S.follow && wrap) {
        wrap.scrollLeft = Math.max(0, px * z + z / 2 - wrap.clientWidth / 2);
        wrap.scrollTop = Math.max(0, py * z + z / 2 - wrap.clientHeight / 2);
      }
    }
  }

  // --- обновление списка по строке поиска (без перерисовки всей вкладки) ---
  function ccRefreshList() {
    const tab = S.tab;
    const q = S.q[tab] || '';
    const c = $('#ccCount');
    if (tab === 'items' || tab === 'weapons' || tab === 'armors') {
      const kind = tab === 'items' ? 'item' : tab === 'weapons' ? 'weapon' : 'armor';
      const arr = ccArr(kind);
      const list = ccFavFilter(kind, ccFilterArr(arr, q)); // : фильтр «★ только избранное» и при поиске
      const box = $('#ccList');
      if (box) box.innerHTML = ccItemRows(kind, list);
      if (c) c.textContent = ccCountLabel(arr.length, Math.min(list.length, ccLimit(tab)));
      ccSetMore(tab, list.length);
    } else if (tab === 'switches') {
      const arr = (S.snap.switches || []);
      const list = ccFavFilter('sw', ccFilterArr(arr, q));
      const tb = $('#ccTbody');
      if (tb) tb.innerHTML = ccSwitchRows(list);
      if (c) c.textContent = ccCountLabel(arr.length, Math.min(list.length, ccLimit('switches')));
      ccSetMore('switches', list.length);
    } else if (tab === 'variables') {
      const arr = (S.snap.variables || []);
      const list = ccVarVisible();
      const tb = $('#ccTbody');
      if (tb) tb.innerHTML = ccVarRows(list);
      if (c) c.textContent = ccCountLabel(arr.length, Math.min(list.length, ccLimit('variables')));
      ccSetMore('variables', list.length);
    } else if (tab === 'actors') {
      const arr = (S.snap.actors || []);
      const list = ccFavFilter('actor', ccFilterArr(arr, q));
      const box = $('#ccList');
      if (box) box.innerHTML = ccActorRows(list);
      if (c) c.textContent = ccCountLabel(arr.length, Math.min(list.length, ccLimit('actors')));
      ccSetMore('actors', list.length);
    } else if (tab === 'common') {
      const arr = (S.snap.commonEvents || []);
      const list = ccFilterArr(arr, q);
      const tb = $('#ccTbody');
      if (tb) tb.innerHTML = ccCommonRows(list);
      if (c) c.textContent = ccCountLabel(arr.length, Math.min(list.length, ccLimit('common')));
      ccSetMore('common', list.length);
    } else if (tab === 'map') {
      // 0.90 (F-03): поиск фильтрует выбранную карту (ccMapViewCur), а не
      // S.snap.mapEvents текущей карты (как и ccMapHtml).
      const view = ccMapViewCur();
      const arr = view ? (view.events || []) : [];
      const list = ccFilterArr(arr, q);
      const box = $('#ccList');
      if (box) box.innerHTML = ccEventRows(list);
      if (c) c.textContent = ccCountLabel(arr.length, Math.min(list.length, ccLimit('map')));
      ccSetMore('map', list.length);
    } else if (tab === 'loc') {
      // 0.90 (F-11): поиск в таблице локализации обновляет только <tbody> и
      // счётчик — input не пересоздаётся, курсор больше не прыгает в конец.
      const f = ccLocFiltered();
      const tb = $('#ccLocTbody');
      if (tb) tb.innerHTML = ccLocBodyHtml(f.list);
      if (c) c.textContent = ccCountLabel(f.rows.length, Math.min(f.list.length, ccLimit('loc')));
      ccSetMore('loc', f.list.length);
    }
  }

  // --- действия: POST /api/cheat/act -> повторный GET state -> статус в #ccMsg ---
  // 0.90 (P0-1): confirm:true для всех мутирующих действий читов. Чтение
  // состояния игры (doc.get/scan.search) подтверждения не требует; map.event
  // входит в map.* и тоже отправляется с confirm (безвредно для чтения);
  // пути с dryRun:true не трогаем.
  const CC_ACT_READONLY = { 'doc.get': 1, 'scan.search': 1 };
  function ccActNeedsConfirm(act) {
    const k = String(act == null ? '' : act).trim();
    if (!k) return false;
    return !CC_ACT_READONLY[k];
  }
  async function ccAct(act, args, opts) {
    opts = opts || {};
    const exe = String(opts.exe || S.exe || '');
    if (!exe) {
      if (!opts.silent) ccMsg('Живая игра не выбрана.', true);
      return { ok: false, error: 'нет игры' };
    }
    const a = Object.assign({}, args || {});
    if (ccActNeedsConfirm(act) && a.confirm === undefined && a.dryRun !== true) a.confirm = true;
    const payload = Object.assign({ gameExe: exe, act: act }, a);
    if (!opts.silent) ccMsg('… ' + act);
    let r;
    try {
      r = await api('/api/cheat/act', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (e) {
      if (!opts.silent) ccMsg('Ошибка ' + act + ': ' + e.message, true);
      return { ok: false, error: e.message };
    }
    if (!r || r.ok === false) {
      const err = (r && r.error) || 'неизвестная ошибка';
      if (!opts.silent) ccMsg('Ошибка ' + act + ': ' + err, true);
      return { ok: false, error: err };
    }
    if (!opts.silent) {
      let txt = opts.label || (act + ' — выполнено');
      const res = r.result;
      if (res !== undefined && res !== null && typeof res !== 'object') txt += ' · ' + String(res).slice(0, 160);
      ccMsg(txt, false);
    }
    return { ok: true, result: r.result };
  }

  async function ccDo(act, args, opts) {
    const r = await ccAct(act, args, opts);
    if (r && r.ok) S.hist.loaded = false; // история пополнилась
    await ccLoadState();
    if (!r.ok) ccRenderBody(true);
    return r;
  }

  async function ccLoadState() {
    const exe = S.exe;
    if (!exe) return;
    if (stateBusy) { S.stateAgain = true; return; }
    stateBusy = true;
    // 0.90 (F-07): seq-гард + отмена предыдущего запроса при смене игры.
    const seq = ++stateSeq;
    const ctl = ccAbortNew('state');
    try {
      const r = await api('/api/cheat/state?gameExe=' + encodeURIComponent(exe), ccSig(ctl));
      if (seq !== stateSeq || S.exe !== exe) { if (S.exe !== exe) S.stateAgain = true; return; }
      if (r && r.ok && r.snapshot) {
        S.stateErr = '';
        ccApplySnapshot(r.snapshot);
      } else {
        S.stateErr = (r && r.error) || 'снимок не получен';
        if (!S.snap) ccRenderBody();
      }
    } catch (e) {
      if (seq !== stateSeq || S.exe !== exe) { if (S.exe !== exe) S.stateAgain = true; return; }
      if (ccIsAbort(e)) return;
      S.stateErr = e.message || 'нет ответа';
      if (!S.snap) ccRenderBody();
    } finally {
      if (seq === stateSeq) {
        stateBusy = false;
        if (S.stateAgain) { S.stateAgain = false; ccLoadState(); }
      }
    }
  }

  // 0.90 (F-01): стабильная часть снимка — без полей, меняющихся каждую
  // секунду (playtime, позиция игрока, таймеры). Полный ререндер вкладки
  // запускается только при изменении стабильной части; изменчивые поля
  // обновляются точечно (ccSyncVolatile).
  function ccSnapStable(snap) {
    if (!snap || typeof snap !== 'object') return '';
    const out = {};
    for (const k of Object.keys(snap)) {
      if (k === 'playtime') continue;
      if (k === 'player' && snap.player && typeof snap.player === 'object') {
        const p = Object.assign({}, snap.player);
        delete p.x; delete p.y;
        out.player = p;
        continue;
      }
      out[k] = snap[k];
    }
    try { return JSON.stringify(out); } catch (e) { return ''; }
  }
  // Точечное обновление изменчивых полей (playtime, позиция игрока) без
  // перестройки DOM вкладки.
  function ccSyncVolatile(snap) {
    const s = snap || {};
    const pt = $('#ccPlaytime');
    if (pt) pt.textContent = ccPlaytime(s.playtime);
    const pl = s.player || {};
    const mapPos = $('#ccMapPlPos');
    if (mapPos) mapPos.textContent = (pl.x == null ? '?' : pl.x) + ', ' + (pl.y == null ? '?' : pl.y);
    const mapexPos = $('#ccMapPos');
    if (mapexPos) mapexPos.textContent = (pl.x == null ? '?' : pl.x) + ',' + (pl.y == null ? '?' : pl.y);
    if (S.tab === 'mapex') {
      const v = ccMapViewCur();
      if (v && v.live) { try { ccDrawMapEx(); } catch (e) { /* noop */ } }
    }
  }
  function ccApplySnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    const stable = ccSnapStable(snap);
    // Снимок мог не измениться, но подписи (локализация) нужно дослать.
    if (stable === S.snapStr) {
      // 0.90 (F-01): обновились только изменчивые поля (playtime/позиция) —
      // DOM вкладки не перестраиваем, правим значения точечно.
      S.snap = snap;
      ccSyncVolatile(snap);
      ccLocSync();
      // Отложенная перерисовка (S.pending) после паузы ввода — выполняем,
      // когда ввод завершён и фокус не в поле (F-01).
      if (S.pending && ccCanRerender()) ccRenderBody();
      return;
    }
    S.snap = snap;
    S.snapStr = stable;
    if (!S.engine && snap.engine) { S.engine = String(snap.engine); ccRenderHead(); }
    if (S.exe && (!OTLoc.exe || OTLoc.lang !== OTLoc.uiLang())) OTLoc.resetFor(S.exe);
    ccLocSync();
    if (snap.god && typeof snap.god === 'object') {
      for (const m of ['hp', 'mp', 'tp']) {
        const g = snap.god[m];
        if (g && typeof g === 'object') {
          const cur = S.god[m] || { on: false, value: 0, max: false };
          S.god[m] = { on: !!g.on, value: (g.value == null ? cur.value : g.value), max: !!g.max };
        }
      }
    }
    if (snap.autosave && typeof snap.autosave === 'object') {
      S.autosave = { enable: !!snap.autosave.enable, min: (snap.autosave.min == null ? S.autosave.min : snap.autosave.min) };
    }
    // 0.87: вкладка «Инспектор» не перерисовывается целиком (потерялся бы
    // выбранный объект) — модуль сам обновляет живые данные карточки.
    // 0.87-фикс (аудит): если модуль ещё не смонтирован (вкладку открыли до
    // первого снимка), onSnapshot молча терялся и вкладка навсегда оставалась
    // на «Загрузка состояния игры…» — тогда рисуем тело как обычно.
    if (S.tab === 'inspect' && window.OTInspector && typeof window.OTInspector.onSnapshot === 'function') {
      let mounted = false;
      try { mounted = !!(window.OTInspector.state && window.OTInspector.state().mounted); } catch (e) { mounted = false; }
      if (mounted) {
        try { window.OTInspector.onSnapshot(snap); } catch (e) { /* noop */ }
        return;
      }
    }
    // 0.92: события/лог/уровни/сохранения — самодостаточные модули со своим
    // состоянием; обновление снимка не должно пересоздавать их DOM (потеря
    // выделения, ввода и прокрутки). Живые данные они берут при действиях.
    if (S.tab === 'msglog' || S.tab === 'events' || S.tab === 'saves' || S.tab === 'levels') return;
    ccRenderBody();
  }

  // --- живые игры: GET /api/cheat/live раз в 2 с ---
  async function ccPollLive() {
    if (liveBusy || document.hidden) return;
    liveBusy = true;
    // 0.90 (F-07): seq-гард — устаревший ответ не применяется после смены состояния.
    const seq = ++liveSeq;
    const ctl = ccAbortNew('live');
    try {
      const r = await api('/api/cheat/live', ccSig(ctl));
      if (seq !== liveSeq || document.hidden) return;
      const games = (r && Array.isArray(r.games)) ? r.games : [];
      ccSetLive(games);
    } catch (e) { /* тихо: маршрута/сервера нет — баннер уже показывает «нет игр» */ }
    finally { liveBusy = false; }
  }

  function ccSetLive(games) {
    const clean = (games || []).filter(g => g && g.exe).map(g => ({
      exe: String(g.exe), name: String(g.name || g.exe), engine: String(g.engine || '')
    }));
    clean.sort((a, b) => a.exe.localeCompare(b.exe));
    const key = JSON.stringify(clean);
    if (key === S.gamesKey) return;
    S.gamesKey = key;
    S.games = clean;
    let exe = S.exe;
    if (!exe || !clean.some(g => g.exe === exe)) exe = clean.length === 1 ? clean[0].exe : '';
    if (exe !== S.exe) { ccSelectGame(exe); return; }
    const g = clean.find(x => x.exe === S.exe) || null;
    if (g && g.engine && g.engine !== S.engine) { S.engine = g.engine; }
    ccRenderHead();
    ccRenderBody();
  }

  function ccSelectGame(exe) {
    exe = exe || '';
    if (exe === S.exe) return;
    S.exe = exe;
    const g = S.games.find(x => x.exe === exe) || null;
    S.engine = (g && g.engine) || '';
    S.snap = null; S.snapStr = ''; S.stateErr = ''; S.stateAgain = false;
    // 0.90 (F-07): отменяем незавершённые серии запросов прошлой игры.
    ccAbortKey('state'); ccAbortKey('ev'); ccAbortKey('mapview');
    ccAbortKey('hist'); ccAbortKey('docfind'); ccAbortKey('live'); ccAbortKey('scan');
    stateSeq++; stateBusy = false;
    S.evSeq = (S.evSeq || 0) + 1;
    // 0.90 (F-18): при смене игры восстанавливаем сохранённую подвкладку движка.
    S.tab = ccTabLoad(ccKind()) || 'mcenter';
    S.q = {};
    S.limit = {};
    S.sel = { item: null, actor: null, event: null, map: null };
    S.doc = { which: 'system', text: '' };
    S.actorInfo = '';
    // 0.90 (F-09): полный сброс привязанных к игре буферов карты/события/пресетов.
    S.mapView = null; S.mapViewKey = ''; S.cellPick = null;
    S.ev = { id: null, data: null, err: '' };
    S.presets.list = [];
    S.scanIdx = null;
    S.god = freshGod();
    S.autosave = { enable: false, min: 5 };
    S.locks.switches.clear(); S.locks.variables.clear(); S.locks.items.clear();
    S.zoom = 16; S.follow = true; S.pending = false;
    S.loc = { edit: '', msg: '' };
    if (S.hist.jobTimer) { clearInterval(S.hist.jobTimer); }
    S.hist = { entries: [], snaps: [], loaded: false, busy: false, msg: '', diff: null, diffKind: '', cmpId: '', job: '', jobTimer: null };
    S.presets.loaded = false; S.presets.msg = ''; S.presets.edit = '';
    S.favOnly = false;
    S.varType = 'all';
    S.varSel = new Set();
    S.varBatch = { val: '', delta: '1' };
    S.scan = { value: '', results: null, err: '', busy: false }; // 0.87-фикс: скан не сбрасывался при смене игры
    ccFavLoad();
    if (exe) OTLoc.resetFor(exe); else OTLoc.resetFor('');
    ccMsg('');
    ccRenderHead();
    ccRenderBody(true);
    if (exe) ccLoadState();
  }

  // --- локи: POST /api/cheat/locks/save и GET /api/cheat/locks ---
  async function ccLocksSave(kind) {
    if (!S.exe) { ccMsg('Живая игра не выбрана.', true); return; }
    const s = S.snap || {};
    const values = {};
    let n = 0;
    if (kind === 'switches') {
      for (const sw of (s.switches || [])) {
        if (sw.v || S.locks.switches.has(Number(sw.id))) { values[String(sw.id)] = sw.v ? 1 : 0; n++; }
      }
    } else if (kind === 'variables') {
      for (const v of (s.variables || [])) {
        const val = Number(v.v) || 0;
        if (val !== 0 || S.locks.variables.has(Number(v.id))) { values[String(v.id)] = val; n++; }
      }
    }
    if (!n) { ccMsg('Нечего сохранять: нет включённых элементов.', true); return; }
    ccMsg('… locks/save ' + kind);
    try {
      const r = await api('/api/cheat/locks/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, kind: kind, values: values })
      });
      if (r && r.ok === false) throw new Error(r.error || 'ошибка сервера');
      ccMsg('Статус блокировки сохранён (' + n + ').', false);
      toast('Lock status: ' + n);
    } catch (e) {
      ccMsg('Ошибка сохранения статуса: ' + e.message, true);
    }
  }

  async function ccLocksLoad(kind) {
    const exe = S.exe;
    if (!exe) { ccMsg('Живая игра не выбрана.', true); return; }
    ccMsg('… locks ' + kind);
    let values = {};
    try {
      const r = await api('/api/cheat/locks?gameExe=' + encodeURIComponent(exe));
      if (S.exe !== exe) return;
      const locks = (r && r.locks) || {};
      values = locks[kind] || {};
    } catch (e) {
      if (S.exe !== exe) return;
      ccMsg('Ошибка загрузки статуса: ' + e.message, true);
      return;
    }
    const ids = Object.keys(values || {});
    if (!ids.length) { ccMsg('Сохранённых значений нет.', true); return; }
    // Сначала пробуем одним действием lock.apply; если движок его не знает —
    // пачками по 4 через ccBatchRun (0.90 F-13: раньше до 300 последовательных POST).
    const res = await ccAct('lock.apply', { kind: kind, values: values }, { silent: true, exe: exe });
    if (S.exe !== exe) return;
    if (res.ok) {
      ccMsg('Загружено значений: ' + ids.length, false);
      await ccLoadState();
      return;
    }
    const actName = kind === 'switches' ? 'switch.set' : 'var.set';
    let done = 0, fail = 0;
    const slice = ids.slice(0, 300).map(id => {
      const raw = values[id];
      return { id: id, v: kind === 'switches' ? !!raw : (Number(raw) || 0) };
    });
    const results = await ccBatchRun(slice, (x) => ccAct(actName, { id: Number(x.id), v: x.v }, { silent: true, exe: exe }), { exe: exe });
    if (S.exe !== exe) return;
    for (const rr of results) { if (rr && rr.ok) done++; else fail++; }
    ccMsg('Загружено: ' + done + (fail ? ', ошибок: ' + fail : ''), fail > 0);
    await ccLoadState();
  }

  async function ccItemChange(kind, id, mode, n) {
    if (!S.exe) { ccMsg('Живая игра не выбрана.', true); return; }
    const actName = mode === 'set' ? 'item.set' : 'item.gain';
    const r = await ccDo(actName, { kind: kind, id: id, n: n }, { label: actName + ' ' + kind + ' ' + id + ' → ' + n });
    if (!r.ok) return;
    const key = kind + ':' + id;
    if (S.locks.items.has(key)) {
      const cur = ccItemCount(kind, id);
      if (cur != null) {
        const vals = {};
        vals[String(id)] = cur;
        await ccAct('lock.apply', { kind: 'items', values: vals }, { silent: true });
      }
    }
  }
  function ccItemCount(kind, id) {
    const it = ccArr(kind).find(x => x.id === id);
    return it && it.count != null ? it.count : null;
  }

  // --- DataEdit ---
  async function ccDocGet() {
    const which = S.doc.which || 'system';
    ccMsg('… doc.get ' + which);
    const r = await ccAct('doc.get', { which: which }, { silent: true });
    // 0.87-фикс (аудит): пока шёл запрос, пользователь мог переключить
    // документ (system↔map и т.п.) — устаревший ответ не должен его затирать.
    if (S.doc.which !== which) return;
    if (!r.ok) return;
    const res = r.result;
    let txt = '';
    if (typeof res === 'string') txt = res;
    else if (res && typeof res === 'object' && typeof res.json === 'string') txt = res.json;
    else if (res && typeof res === 'object' && res.json !== undefined) txt = JSON.stringify(res.json, null, 2);
    else if (res !== undefined) txt = JSON.stringify(res, null, 2);
    try { txt = JSON.stringify(JSON.parse(txt), null, 2); } catch (e) { /* не JSON — оставить как есть */ }
    S.doc.text = txt;
    ccMsg('doc.get ' + which + ' — получено: ' + txt.length + ' симв.', false);
    ccRenderBody(true);
  }
  function ccDocSearchCount(text, q) {
    if (!q) return 0;
    const low = text.toLowerCase(), ql = q.toLowerCase();
    let n = 0, i = 0;
    while ((i = low.indexOf(ql, i)) !== -1) { n++; i += ql.length || 1; }
    return n;
  }
  function ccDocFind() {
    const ta = $('#ccDocJson');
    if (!ta) return;
    const q = String(S.doc.search || '').trim();
    const info = $('#ccDocSearchInfo');
    if (!q) { if (info) info.textContent = ''; return; }
    const text = ta.value || '';
    const low = text.toLowerCase(), ql = q.toLowerCase();
    const total = ccDocSearchCount(text, q);
    if (!total) { if (info) info.textContent = 'не найдено'; return; }
    let from = (ta.selectionEnd || 0);
    let idx = low.indexOf(ql, from);
    if (idx === -1) idx = low.indexOf(ql, 0);
    let num = 0, k = 0;
    while ((k = low.indexOf(ql, k)) !== -1 && k <= idx) { num++; k += ql.length || 1; }
    ta.focus();
    try { ta.setSelectionRange(idx, idx + q.length); } catch (e) {}
    const lines = text.split('\n').length || 1;
    const line = text.slice(0, idx).split('\n').length;
    ta.scrollTop = Math.max(0, Math.round((ta.scrollHeight * (line - 1)) / lines - ta.clientHeight / 3));
    if (info) info.textContent = tr('совпадение') + ' ' + num + ' / ' + total + ' ' + tr('(строка') + ' ' + line + ')';
  }
  async function ccDocFindAll() {
    const q = String(S.doc.search || '').trim();
    if (!q) { ccMsg('Введите строку поиска.', true); return; }
    // 0.90 (F-05/F-07): фиксируем игру и seq — смена игры/новый поиск
    // прерывает серию doc.get, устаревший ответ не применяется.
    const exe = S.exe;
    const seq = (S.doc.findAllSeq = (S.doc.findAllSeq || 0) + 1);
    const targets = ['system', 'screen', 'party', 'player', 'map', 'temp', 'message', 'variables', 'switches'];
    ccMsg(tr('… поиск по всем объектам…') + ' «' + q + '»');
    let found = null;
    for (const w of targets) {
      if (S.exe !== exe || seq !== S.doc.findAllSeq) return;
      let r = null;
      try { r = await ccAct('doc.get', { which: w }, { silent: true, exe: exe }); } catch (e) { r = null; }
      if (S.exe !== exe || seq !== S.doc.findAllSeq) return;
      if (!r || !r.ok) continue;
      const res = r.result || {};
      let txt = '';
      if (typeof res === 'string') txt = res;
      else if (typeof res.json === 'string') txt = res.json;
      else if (res && res.json !== undefined) txt = JSON.stringify(res.json);
      else txt = JSON.stringify(res);
      if (String(txt).toLowerCase().indexOf(q.toLowerCase()) >= 0) { found = { w: w, txt: txt }; break; }
    }
    if (S.exe !== exe || seq !== S.doc.findAllSeq) return;
    if (!found) { ccMsg(tr('Не найдено ни в одном объекте') + ': «' + q + '»', true); return; }
    S.doc.which = found.w;
    let pretty = found.txt;
    try { pretty = JSON.stringify(JSON.parse(found.txt), null, 2); } catch (e) { /* как есть */ }
    S.doc.text = pretty;
    ccMsg('Найдено в ' + found.w + ' — нажмите «Найти далее» для перехода', false);
    ccRenderBody(true);
    const taEl = $('#ccDocJson'); if (taEl) taEl.value = pretty;
    ccDocFind();
  }
  async function ccDocApply() {
    const which = S.doc.which || 'system';
    const ta = $('#ccDocJson');
    const txt = ta ? ta.value : (S.doc.text || '');
    S.doc.text = txt;
    try { JSON.parse(txt); } catch (e) { ccMsg('Ошибка JSON: ' + e.message, true); return; }
    ccMsg('… doc.apply ' + which);
    const r = await ccAct('doc.apply', { which: which, json: txt }, { silent: true });
    if (!r.ok) return;
    const resTxt = (r.result && (r.result.applied || r.result.result)) || r.result || '';
    ccMsg('doc.apply ' + which + ' — применено' + (resTxt ? ' (' + resTxt + ')' : ''), false);
    await ccLoadState();
    await ccDocGet();
  }

  // --- GodMode / скорость / AutoSave ---
  function ccGodSend(mode) {
    if (!mode) return;
    const onEl = $('#ccGodLock_' + mode);
    const maxEl = $('#ccGodMax_' + mode);
    const valEl = $('#ccGodVal_' + mode);
    const cur = S.god[mode] || { on: false, value: 0, max: false };
    const v = ccInt(valEl ? valEl.value : cur.value);
    if (isNaN(v)) { ccMsg('GodMode ' + mode.toUpperCase() + tr(': введите число.'), true); ccRenderBody(true); return; }
    const on = !!(onEl && onEl.checked);
    const max = !!(maxEl && maxEl.checked);
    S.god[mode] = { on: on, value: v, max: max };
    ccDo('god', { mode: mode, on: on, value: v, max: max });
  }

  function ccSpeedSend(field, raw) {
    const v = ccNum(raw);
    if (isNaN(v)) { ccMsg('Введите число.', true); ccRenderBody(true); return; }
    if (field === 'mult') ccDo('speed', { mult: v });
    else if (field === 'moveSpeedAdd') ccDo('moveSpeedAdd', { n: v });
    else if (field === 'expMult') ccDo('expMult', { n: v });
    else if (field === 'fontSize') ccDo('fontSize', { n: Math.round(v) });
  }

  function ccAutosaveSend() {
    const enEl = document.querySelector('[data-cc="autosave-en"]');
    const minEl = document.querySelector('[data-cc="autosave-min"]');
    const enable = !!(enEl && enEl.checked);
    const min = ccInt(minEl ? minEl.value : S.autosave.min);
    if (isNaN(min) || min < 1) { ccMsg('AutoSave: минуты — целое число ≥ 1.', true); ccRenderBody(true); return; }
    S.autosave = { enable: enable, min: min };
    ccDo('autosave', { enable: enable, min: min });
  }

  function ccActorFieldChange(el) {
    const id = Number(el.dataset.id);
    const field = el.dataset.field;
    let v;
    if (field === 'name' || field === 'nickname' || field === 'desc') {
      v = String(el.value || '');
    } else {
      if (String(el.value || '').trim() === '') { ccMsg('Введите число.', true); ccRenderBody(true); return; }
      v = Number(el.value);
      if (!isFinite(v)) { ccMsg('Введите число.', true); ccRenderBody(true); return; }
      if (field === 'level' || field === 'classId') v = Math.trunc(v);
    }
    ccDo('actor.set', { id: id, field: field, v: v });
  }

  // --- : действия вкладки «Локализация» ---
  async function ccLocSave(orig) {
    const lbl = qv('#ccLocLabel');
    const dsc = qv('#ccLocDesc');
    S.loc.edit = '';
    try {
      const rr = await OTLoc.setUser(S.exe, orig, lbl, dsc);
      // 0.93 (FE-06): успех только при ok !== false и наличии entries.
      if (!rr || rr.ok === false || !rr.entries) throw new Error((rr && rr.error) || 'сервер не сохранил имя');
      S.loc.msg = lbl ? 'Сохранено.' : 'Восстановлен оригинал.';
    } catch (e) { S.loc.msg = 'Ошибка: ' + e.message; }
    ccRenderBody(true);
  }
  async function ccLocReset(orig) {
    try {
      const rr = await OTLoc.resetUser(S.exe, orig);
      if (!rr || rr.ok === false || !rr.entries) throw new Error((rr && rr.error) || 'сервер не сбросил имя');
      S.loc.msg = 'Восстановлен оригинал: ' + orig;
    } catch (e) { S.loc.msg = 'Ошибка: ' + e.message; }
    ccRenderBody(true);
  }
  async function ccLocTranslate() {
    const rows = ccLocNames();
    const need = rows.filter(r => { const e = OTLoc.entry(r.name); return !e || !e.label; }).slice(0, 8);
    if (!need.length) { S.loc.msg = 'Неизвестных имён нет — всё уже переведено словарём.'; ccRenderBody(true); return; }
    S.loc.msg = tr('… перевод через движок (') + need.length + ')';
    ccRenderBody(true);
    try {
      const r = await api('/api/varloc/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, lang: OTLoc.uiLang(), engine: (CFG && CFG.engine) || 'google', names: need.map(x => ({ name: x.name, kind: x.kind })) })
      });
      if (r && r.entries) OTLoc._apply(r.entries);
      S.loc.msg = (r && r.ok)
        ? ('Переведено: ' + ((r.done || []).length) + ((r.errors && r.errors.length) ? ', ошибок: ' + r.errors.length : ''))
        : ('Ошибка: ' + ((r && r.error) || 'движок недоступен'));
    } catch (e) { S.loc.msg = tr('Движок недоступен — показаны оригинальные имена (') + e.message + ')'; }
    ccRenderBody(true);
  }
  async function ccLocExport() {
    try {
      const r = await api('/api/varloc/export?gameExe=' + encodeURIComponent(S.exe) + '&lang=' + encodeURIComponent(OTLoc.uiLang()));
      const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'varloc-' + OTLoc.uiLang() + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      S.loc.msg = 'Экспортировано записей: ' + Object.keys((r && r.entries) || {}).length;
    } catch (e) { S.loc.msg = 'Ошибка экспорта: ' + e.message; }
    ccRenderBody(true);
  }
  async function ccLocImportFile(file) {
    if (!file) return;
    try {
      const txt = await file.text();
      const doc = JSON.parse(txt);
      const r = await api('/api/varloc/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, lang: OTLoc.uiLang(), data: doc })
      });
      if (r && r.entries) OTLoc._apply(r.entries);
      S.loc.msg = (r && r.ok) ? ('Импортировано: ' + r.imported) : ('Ошибка: ' + ((r && r.error) || 'неверный файл'));
    } catch (e) { S.loc.msg = 'Ошибка импорта: ' + e.message; }
    ccRenderBody(true);
  }

  // --- : вкладка «История» — история изменений и снимки состояния ---
  const CC_ACT_RU = {
    'switch.set': 'Переключатель', 'var.set': 'Переменная', 'item.set': 'Количество предмета',
    'item.gain': 'Добавить предмет', 'actor.set': 'Персонаж', 'actor.party': 'Состав группы',
    'gold.set': 'Золото', 'gold.gain': 'Золото', 'map.tp': 'Телепорт игрока',
    'map.tpEvent': 'Телепорт к событию', 'map.toggleAllSelfSwitch': 'Все Self-переключатели',
    'map.toggleAllConditions': 'Все условия карты', 'common.run': 'Общее событие',
    'scene.push': 'Экран', 'scene.pop': 'Закрыть экран', 'fix': 'Fix', 'enable': 'Переключатель',
    'god': 'GodMode', 'quick': 'Quick', 'speed': 'Скорость', 'moveSpeedAdd': 'Скорость движения',
    'expMult': 'Множитель опыта', 'fontSize': 'Размер шрифта', 'alwaysSpeedUp': 'Ускорение',
    'autosave': 'Автосохранение', 'saveNow': 'Сохранение', 'saveRaw': 'SaveRaw', 'loadRaw': 'LoadRaw',
    'lock.apply': 'Data Lock', 'lock.release': 'Снятие блокировки', 'doc.apply': 'DataEdit',
    'lock.scan': 'Data Lock (сканер)', 'map.eventStart': 'Запуск события',
    'map.eventSelfSwitch': 'Self-переключатель события', 'map.eventErase': 'Стереть событие',
    'map.eventMove': 'Перемещение события', 'snapshot.restore': 'Восстановление снимка'
  };
  function ccHistTime(t) { try { return new Date(t).toLocaleString(); } catch (e) { return String(t); } }
  function ccHistoryHtml() {
    const h = S.hist;
    let out = '<p class="hint">История изменений (действия читов) и снимки состояния игры. Восстановление ' +
      'снимка записывает в игру сохранённые значения переменных, переключателей, золота и предметов ' +
      'штатными командами движка — текущие значения этих полей будут перезаписаны.</p>';
    out += '<div class="inline-form">' +
      '<input type="text" id="ccHistName" placeholder="Название снимка" value="' + esc(S.hist.name || '') + '">' +
      '<button type="button" class="btn small" data-cc="hist-snap">Сохранить снимок</button>' +
      '<button type="button" class="btn small secondary" data-cc="hist-refresh">Обновить</button>' +
      '<button type="button" class="btn small secondary" data-cc="hist-clear">Очистить историю</button>' +
      '<button type="button" class="btn small secondary" data-cc="hist-export">Экспорт снимков</button>' +
      '<button type="button" class="btn small secondary" data-cc="hist-import">Импорт</button>' +
      (S.hist.job ? '<button type="button" class="btn small danger" data-cc="hist-cancel">Отменить восстановление</button>' : '') +
      '<input type="file" id="ccHistFile" accept=".json,application/json" hidden>' +
      '<span class="hint">' + esc(h.msg || '') + '</span>' +
      '</div>';
    out += '<div class="sub-head">Снимки состояния (' + h.snaps.length + ')</div>';
    // 0.86: сравнение снимка с другим снимком или с текущей игрой (выбор).
    if (h.snaps.length) {
      out += '<div class="inline-form"><label class="field"><span>' + esc(tr('Сравнивать с')) + '</span>' +
        '<select id="ccHistCmp" data-cc="hist-cmp"><option value="">' + esc(tr('текущим состоянием игры')) + '</option>' +
        h.snaps.map(s => '<option value="' + esc(s.id) + '"' + (h.cmpId === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>').join('') +
        '</select></label></div>';
    }
    if (h.diff && h.diff.diff) {
      const df = h.diff.diff;
      const bTitle = h.diff.b && h.diff.b.id === 'current' ? tr('Текущее состояние игры') : ((h.diff.b && h.diff.b.name) || '—');
      const findNm = (arr, id) => { const x = (arr || []).find(y => Number(y.id) === Number(id)); return x && x.name ? OTLoc.label(x.name) : ''; };
      const dfRow = (what, a, b) => '<tr><td>' + esc(what) + '</td><td>' + esc(typeof a === 'string' ? a : JSON.stringify(a)) + '</td><td>' + esc(typeof b === 'string' ? b : JSON.stringify(b)) + '</td></tr>';
      const dk = h.diffKind || '';
      const kindsAvail = [['variables', tr('Переменные')], ['switches', tr('Переключатели')], ['selfSwitches', tr('Самопереключатели')], ['items', tr('Предметы')], ['weapons', tr('Оружие')], ['armors', tr('Броня')], ['gold', tr('Золото')]]
        .filter(k => (k[0] === 'gold' ? !!df.gold : (df[k[0]] || []).length));
      out += '<div class="sub-block"><div class="sub-head">' + esc(tr('Сравнение снимка')) + ': «' + esc(h.diff.a.name) + '» ↔ ' + esc(bTitle) + ' · ' + esc(tr('различий')) + ': ' + df.total + '</div>';
      if (kindsAvail.length > 1) {
        out += '<div class="inline-form"><label class="field"><span>' + esc(tr('Тип')) + '</span><select id="ccDiffKind" data-cc="diff-kind"><option value="">' +
          esc(tr('все')) + '</option>' + kindsAvail.map(k => '<option value="' + k[0] + '"' + (dk === k[0] ? ' selected' : '') + '>' + esc(k[1]) + '</option>').join('') + '</select></label></div>';
      }
      if (!df.total) out += '<p class="hint">' + esc(tr('Различий нет.')) + '</p>';
      else {
        let rowsD = '';
        if ((!dk || dk === 'gold') && df.gold) rowsD += dfRow(tr('Золото'), df.gold.a, df.gold.b);
        if (!dk || dk === 'variables') for (const v of df.variables) rowsD += dfRow(tr('Переменная') + ' ' + v.id + (findNm(S.snap && S.snap.variables, v.id) ? ' (' + findNm(S.snap && S.snap.variables, v.id) + ')' : ''), v.a, v.b);
        if (!dk || dk === 'switches') for (const v of df.switches) rowsD += dfRow(tr('Переключатель') + ' ' + v.id + (findNm(S.snap && S.snap.switches, v.id) ? ' (' + findNm(S.snap && S.snap.switches, v.id) + ')' : ''), v.a ? tr('вкл') : tr('выкл'), v.b ? tr('вкл') : tr('выкл'));
        if (!dk || dk === 'selfSwitches') for (const v of (df.selfSwitches || [])) rowsD += dfRow(tr('Самопереключатель') + ' ' + v.id, v.a ? tr('вкл') : tr('выкл'), v.b ? tr('вкл') : tr('выкл'));
        if (!dk || dk === 'items') for (const v of df.items) rowsD += dfRow(tr('Предмет') + ' ' + v.id + (findNm(S.snap && S.snap.items, v.id) ? ' (' + findNm(S.snap && S.snap.items, v.id) + ')' : ''), v.a, v.b);
        if (!dk || dk === 'weapons') for (const v of df.weapons) rowsD += dfRow(tr('Оружие') + ' ' + v.id + (findNm(S.snap && S.snap.weapons, v.id) ? ' (' + findNm(S.snap && S.snap.weapons, v.id) + ')' : ''), v.a, v.b);
        if (!dk || dk === 'armors') for (const v of df.armors) rowsD += dfRow(tr('Броня') + ' ' + v.id + (findNm(S.snap && S.snap.armors, v.id) ? ' (' + findNm(S.snap && S.snap.armors, v.id) + ')' : ''), v.a, v.b);
        if (!rowsD) rowsD = '<tr><td colspan="3" class="hint">' + esc(tr('Нет различий этого типа.')) + '</td></tr>';
        out += '<div class="table-wrap scroll-260"><table class="grid"><thead><tr><th>' + esc(tr('Что')) + '</th><th>' + esc(tr('Было')) + '</th><th>' + esc(tr('Стало')) + '</th></tr></thead><tbody>' + rowsD + '</tbody></table></div>';
      }
      out += '<div class="inline-form"><button type="button" class="btn small secondary" data-cc="hist-diff-close">' + esc(tr('Закрыть')) + '</button></div></div>';
    }
    if (!h.snaps.length) out += '<p class="hint">Снимков нет. Нажмите «Сохранить снимок».</p>';
    else {
      out += '<div class="table-wrap scroll-260"><table class="grid"><thead><tr><th>Название</th><th>Когда</th><th>Состав</th><th></th></tr></thead><tbody>';
      for (const s of h.snaps) {
        const c = s.counts || {};
        out += '<tr><td>' + esc(s.name) + '</td><td class="hint">' + esc(ccHistTime(s.t)) + '</td>' +
          '<td class="hint">' + tr('перем') + ': ' + (c.variables || 0) + ' · ' + tr('перекл') + ': ' + (c.switches || 0) + ' · ' + tr('предм') + ': ' + (c.items || 0) + ' · ' + tr('оруж') + ': ' + (c.weapons || 0) + ' · ' + tr('броня') + ': ' + (c.armors || 0) + '</td>' +
          '<td><button type="button" class="btn small secondary" data-cc="hist-diff" data-id="' + esc(s.id) + '" title="' + esc(tr('Сравнить снимок с текущим состоянием игры')) + '">' + esc(tr('Сравнить с игрой')) + '</button> ' +
          '<button type="button" class="btn small secondary" data-cc="hist-restore" data-id="' + esc(s.id) + '" data-name="' + esc(s.name) + '">Восстановить</button> ' +
          '<button type="button" class="btn small secondary" data-cc="hist-del" data-id="' + esc(s.id) + '">Удалить</button></td></tr>';
      }
      out += '</tbody></table></div>';
    }
    out += '<div class="sub-head">История изменений (' + h.entries.length + ')</div>';
    if (!h.entries.length) out += '<p class="hint">Записей нет.</p>';
    else {
      out += '<div class="table-wrap scroll-320"><table class="grid"><thead><tr><th>Время</th><th>Действие</th><th>Аргументы</th><th>Результат</th></tr></thead><tbody>';
      for (const e of h.entries.slice(0, 200)) {
        const nm = CC_ACT_RU[e.act] || e.act;
        let argTxt = '';
        try {
          argTxt = Object.keys(e.args || {}).map(k => k + '=' + (e.args[k] && typeof e.args[k] === 'object' ? JSON.stringify(e.args[k]) : String(e.args[k]))).join(' ');
        } catch (er) { argTxt = ''; }
        out += '<tr><td class="hint">' + esc(ccHistTime(e.t)) + '</td><td>' + esc(nm) + '</td>' +
          '<td class="hint" title="' + esc(argTxt) + '">' + esc(argTxt.slice(0, 160)) + '</td>' +
          '<td>' + (e.ok ? esc(String(e.result || 'ok').slice(0, 80)) : (e.status === 'cancelled' ? esc(tr('отменено')) : '<span class="cc-bad">' + esc(e.error || 'ошибка') + '</span>')) + '</td></tr>';
      }
      out += '</tbody></table></div>';
    }
    return out;
  }
  async function ccHistLoad() {
    if (!S.exe) return;
    const h = S.hist; // при смене игры S.hist заменяется новым объектом
    const exe = S.exe;
    // 0.90 (F-07): отменяем предыдущую загрузку истории (seq-гард).
    const seq = ++histLoadSeq;
    h.busy = true;
    const ctl = ccAbortNew('hist');
    try {
      const r = await api('/api/cheat/history?gameExe=' + encodeURIComponent(exe), ccSig(ctl));
      if (seq !== histLoadSeq || h !== S.hist || S.exe !== exe) return;
      if (r && r.ok) { h.entries = r.entries || []; h.snaps = r.snaps || []; h.loaded = true; }
    } catch (e) {
      if (seq !== histLoadSeq || h !== S.hist || S.exe !== exe) return;
      if (!ccIsAbort(e)) h.msg = 'История недоступна: ' + e.message;
    }
    if (seq !== histLoadSeq) return;
    h.busy = false;
    if (h !== S.hist) return;
    if (S.tab === 'history' && ccCanRerender()) ccRenderBody(true);
  }
  async function ccHistSave() {
    const nm = qv('#ccHistName');
    S.hist.name = nm;
    S.hist.msg = '… снимок';
    ccRenderBody(true);
    try {
      const r = await api('/api/cheat/snapshot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, name: nm }) });
      S.hist.msg = r && r.ok ? ('Снимок сохранён: ' + r.name) : ('Ошибка: ' + ((r && r.error) || 'снимок не создан'));
    } catch (e) { S.hist.msg = 'Ошибка: ' + e.message; }
    S.hist.loaded = false;
    await ccHistLoad();
  }
  // 0.86: восстановление снимка — сначала предпросмотр (сколько команд и
  // каких типов), затем фоновое задание с прогрессом и проверкой результата.
  // Частичное восстановление показывается как частичное (не «успешно»).
  function ccHistStopJob() {
    if (S.hist.jobTimer) { clearInterval(S.hist.jobTimer); S.hist.jobTimer = null; }
    S.hist.job = '';
  }
  async function ccHistRestore(id, name) {
    if (!id) return;
    let plan = null;
    try {
      plan = await api('/api/cheat/snapshot/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, id: id, dryRun: true }) });
    } catch (e) { S.hist.msg = tr('Ошибка восстановления: ') + e.message; ccRenderBody(true); return; }
    if (!plan || !plan.ok) { S.hist.msg = tr('Ошибка восстановления: ') + ((plan && plan.error) || 'нет ответа'); ccRenderBody(true); return; }
    if (!plan.total) { S.hist.msg = tr('В снимке нет значений для восстановления.'); ccRenderBody(true); return; }
    const k = plan.kinds || {};
    const parts = [];
    if (k.switches) parts.push(tr('Переключатели') + ': ' + k.switches);
    if (k.variables) parts.push(tr('Переменные') + ': ' + k.variables);
    if (k.selfSwitches) parts.push(tr('Самопереключатели'));
    if (k.gold) parts.push(tr('Золото') + ': ' + k.gold);
    if (k.items) parts.push(tr('Предметы') + ': ' + k.items);
    if (k.weapons) parts.push(tr('Оружие') + ': ' + k.weapons);
    if (k.armors) parts.push(tr('Броня') + ': ' + k.armors);
    const txt = tr('Восстановить снимок') + ' «' + (plan.name || name) + '»?\n' +
      tr('Команд:') + ' ' + plan.total + ' (' + tr('пачек') + ': ' + plan.batches + (plan.total > 1200 ? ', ' + tr('восстановление идёт пачками') : '') + ')\n' +
      parts.join(' · ') + '\n\n' + tr('Текущие значения переменных, переключателей, золота и предметов будут перезаписаны.');
    if (plan.truncated) {
      const txtw = tr('Восстановить снимок') + ' «' + (plan.name || name) + '»?\n' +
        tr('Команд:') + ' ' + plan.total + ' (' + tr('пачек') + ': ' + plan.batches + (plan.total > 1200 ? ', ' + tr('восстановление идёт пачками') : '') + ')\n' +
        parts.join(' · ') + '\n\n' + tr('ВНИМАНИЕ: снимок неполный — часть переменных/предметов не сохранилась и не будет восстановлена.') + '\n' +
        tr('Текущие значения переменных, переключателей, золота и предметов будут перезаписаны.');
      if (typeof window.confirm === 'function' && !window.confirm(txtw)) return;
    } else {
      if (typeof window.confirm === 'function' && !window.confirm(txt)) return;
    }
    S.hist.msg = tr('… восстановление') + ' 0/' + plan.total;
    S.hist.loaded = false;
    try {
      const r = await api('/api/cheat/snapshot/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, id: id, async: true, confirm: true, planId: plan.planId }) });
      if (!r || !r.ok) { S.hist.msg = tr('Ошибка восстановления: ') + ((r && r.error) || 'нет ответа'); ccRenderBody(true); return; }
      if (!r.job) {
        // Сервер ответил синхронно (старая версия) — показываем как раньше.
        S.hist.msg = r.ok ? (tr('Восстановлено команд: ') + r.applied + ' / ' + r.total) : (tr('Ошибка восстановления: ') + ((r.error) || ((r.errors && r.errors[0]) || 'нет ответа')));
        await ccHistLoad(); return;
      }
      S.hist.job = r.job;
      ccHistPollJob(id);
    } catch (e) { S.hist.msg = tr('Ошибка: ') + e.message; ccRenderBody(true); }
  }
  // 0.89 (статический аудит B-1): отмена фонового восстановления — серверный
  // маршрут /api/cheat/snapshot/restore/cancel был, а кнопки в UI не было.
  async function ccHistCancelJob() {
    const job = S.hist.job;
    if (!job) return;
    try {
      const r = await api('/api/cheat/snapshot/restore/cancel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ job })
      });
      if (r && r.ok) { S.hist.msg = tr('Отмена восстановления…'); toast(tr('Отмена восстановления…')); }
      else toast(tr('Ошибка: ') + ((r && r.error) || 'нет ответа'), 'bad');
      if (S.tab === 'history' && ccCanRerender()) ccRenderBody(true);
    } catch (e) { toast(tr('Ошибка: ') + e.message, 'bad'); }
  }
  function ccHistPollJob(id, already) {
    // 0.90 (F-10): тик привязан к объекту истории и exe — при смене игры
    // опрос останавливается и не пишет сообщения в чужую игру.
    const h = S.hist;
    const exe = S.exe;
    if (h.jobTimer) clearInterval(h.jobTimer);
    const job = h.job;
    const tick = async () => {
      if (h !== S.hist || S.exe !== exe) { if (h.jobTimer) { clearInterval(h.jobTimer); h.jobTimer = null; } return; }
      try {
        const st = await api('/api/cheat/snapshot/restore/status?job=' + encodeURIComponent(job));
        if (h !== S.hist || S.exe !== exe) { if (h.jobTimer) { clearInterval(h.jobTimer); h.jobTimer = null; } return; }
        // : чужой/неизвестный job — гасим таймер (раньше интервал крутился вечно)
        if (!st || st.job !== job) { clearInterval(h.jobTimer); h.jobTimer = null; return; }
        h.pollFails = 0;
        if (st.running) {
          h.msg = tr('… восстановление') + ' ' + st.done + '/' + st.total + ' (' + tr('выполнено') + ': ' + st.applied + ', ' + tr('ошибок') + ': ' + st.failed + ')';
          // 0.87-фикс (аудит): тик раз в 600 мс перерисовывал тело целиком даже
          // на чужой вкладке (сбрасывал поля ввода других панелей). Теперь —
          // только на вкладке «История», где эта строка и показывается.
          if (S.tab === 'history' && ccCanRerender()) ccRenderBody(true);
          return;
        }
        clearInterval(h.jobTimer); h.jobTimer = null; h.job = '';
        const res = st.result || {};
        let msg;
        if (res.ok) {
          msg = tr('Восстановлено команд: ') + res.applied + ' / ' + res.total;
          if (res.verify && res.verify.ok === false) msg += ' · ' + tr('проверка: расхождений') + ' ' + (res.verify.total || '?');
          else if (res.verify && res.verify.ok) msg += ' · ' + tr('проверка пройдена');
        } else if (st.state === 'cancelled') {
          msg = tr('Восстановление отменено:') + ' ' + (res.applied || 0) + ' / ' + (res.total || 0);
        } else {
          msg = tr('Восстановлено частично:') + ' ' + (res.applied || 0) + ' / ' + (res.total || 0) +
            ' · ' + tr('ошибок') + ': ' + (res.failed || (res.errors && res.errors.length) || 0) +
            (res.errors && res.errors.length ? ' (' + String(res.errors[0]).slice(0, 120) + ')' : '');
        }
        h.msg = msg;
        h.loaded = false;
        if (res.applied) { try { await ccLoadState(); } catch (e) { /* noop */ } }
        if (h !== S.hist || S.exe !== exe) return;
        await ccHistLoad();
      } catch (e) {
        if (h !== S.hist || S.exe !== exe) return;
        if (ccIsAbort(e)) return;
        // 0.87-фикс (аудит): при 404 (задание потеряно после перезапуска сервера)
        // интервал крутился вечно. Останавливаемся после 5 ошибок подряд.
        h.pollFails = (h.pollFails || 0) + 1;
        if (h.pollFails >= 5) {
          clearInterval(h.jobTimer); h.jobTimer = null; h.job = '';
          h.msg = tr('Ошибка: ') + String(e && e.message || e);
          if (S.tab === 'history') ccRenderBody(true);
        }
      }
    };
    if (!already) h.msg = tr('… восстановление');
    ccRenderBody(true);
    h.jobTimer = setInterval(tick, 600);
    tick();
  }
  async function ccHistDel(id) {
    try {
      await api('/api/cheat/snapshot/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, id: id }) });
      S.hist.msg = 'Снимок удалён.';
    } catch (e) { S.hist.msg = 'Ошибка: ' + e.message; }
    S.hist.loaded = false;
    await ccHistLoad();
  }
  async function ccHistClear() {
    if (typeof window.confirm === 'function' && !window.confirm(tr('Очистить историю и снимки этой игры?'))) return;
    try {
      await api('/api/cheat/history/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe }) });
      S.hist.msg = 'История очищена.';
    } catch (e) { S.hist.msg = 'Ошибка: ' + e.message; }
    S.hist.loaded = false;
    await ccHistLoad();
  }
  async function ccHistExport() {
    try {
      const r = await api('/api/cheat/snapshot/export?gameExe=' + encodeURIComponent(S.exe));
      const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'cheat-snapshots.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      S.hist.msg = 'Экспортировано: ' + ((r && r.snaps) ? r.snaps.length : 0) + ' снимков.';
    } catch (e) { S.hist.msg = 'Ошибка экспорта: ' + e.message; }
    ccRenderBody(true);
  }
  async function ccHistImportFile(file) {
    if (!file) return;
    try {
      const doc = JSON.parse(await file.text());
      const r = await api('/api/cheat/snapshot/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, data: doc }) });
      S.hist.msg = r && r.ok ? ('Импортировано снимков: ' + r.imported) : ('Ошибка: ' + ((r && r.error) || 'неверный файл'));
    } catch (e) { S.hist.msg = 'Ошибка импорта: ' + e.message; }
    S.hist.loaded = false;
    await ccHistLoad();
  }
  // : сравнение снимка с текущим состоянием игры (POST snapshot/diff).
  // 0.86: если выбран второй снимок (S.hist.cmpId) — сравнение снимок↔снимок.
  async function ccHistDiff(id) {
    if (!id) return;
    S.hist.msg = tr('… сравнение');
    ccRenderBody(true);
    try {
      const body = { gameExe: S.exe, id: id };
      if (S.hist.cmpId && S.hist.cmpId !== id) body.id2 = S.hist.cmpId;
      const r = await api('/api/cheat/snapshot/diff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r && r.ok) {
        S.hist.diff = { a: r.a, b: r.b, diff: r.diff };
        S.hist.msg = tr('Различий: ') + (r.diff && r.diff.total != null ? r.diff.total : 0);
      } else {
        S.hist.msg = tr('Ошибка сравнения: ') + ((r && r.error) || 'нет ответа');
      }
    } catch (e) { S.hist.msg = tr('Ошибка: ') + e.message; }
    ccRenderBody(true);
  }

  // --- : вкладка «Пресеты» — пользовательские пресеты читов ---
  // Хранилище: data/cheats/presets.json (server/cheatpresets.js). Применение
  // проверяет движок и привязку к игре и пишет файл читов cheats.put.
  function ccPresetsHtml() {
    const P = S.presets;
    const curEng = ccKind() === 'rgss' ? 'rgss' : 'mv';
    const editing = P.edit ? (P.list.find(p => p.id === P.edit) || null) : null;
    let h = '<p class="hint">' + esc(tr('Свои наборы команд читов: название, движок и команды (по одной в строке). Применение проверяет движок игры и записывает файл читов — хук игры подхватит его за пару секунд. Пресет чужого движка или другой игры не применяется.')) + '</p>';
    h += '<div class="fields-row">' +
      '<label class="field"><span>' + esc(tr('Название пресета')) + '</span><input type="text" id="ccPresetName" value="' + esc(editing ? editing.name : '') + '"></label>' +
      '<label class="field"><span>' + esc(tr('Движок')) + '</span><select id="ccPresetEngine">' + ['mv', 'rgss', 'renpy'].map(e => '<option value="' + e + '"' + ((editing ? editing.engine : curEng) === e ? ' selected' : '') + '>' + e + '</option>').join('') + '</select></label>' +
      '<label class="field"><span>' + esc(tr('Категория')) + '</span><input type="text" id="ccPresetCat" value="' + esc(editing ? editing.category : '') + '"></label>' +
      '</div>' +
      '<label class="field wide"><span>' + esc(tr('Описание')) + '</span><input type="text" id="ccPresetDesc" value="' + esc(editing ? editing.desc : '') + '"></label>' +
      '<label class="field wide"><span>' + esc(tr('Команды (по одной в строке)')) + '</span><textarea id="ccPresetCmds" rows="4">' + esc(editing ? (editing.commands || []).join('\n') : '') + '</textarea></label>';
    h += '<div class="inline-form">' +
      '<button type="button" class="btn small" data-cc="preset-save">' + esc(editing ? tr('Сохранить пресет') : tr('Создать пресет')) + '</button>' +
      (editing ? '<button type="button" class="btn small secondary" data-cc="preset-cancel">' + esc(tr('Отмена')) + '</button>' : '') +
      '<button type="button" class="btn small secondary" data-cc="preset-export">' + esc(tr('Экспорт')) + '</button>' +
      '<button type="button" class="btn small secondary" data-cc="preset-import">' + esc(tr('Импорт')) + '</button>' +
      '<input type="file" id="ccPresetFile" accept=".json,application/json" hidden>' +
      '<span class="hint">' + esc(P.msg || '') + '</span></div>';
    h += '<div class="sub-head">' + esc(tr('Мои пресеты')) + ' (' + P.list.length + ')</div>';
    if (!P.list.length) h += '<p class="hint">' + esc(tr('Пресетов нет. Заполните форму и нажмите «Создать пресет».')) + '</p>';
    else {
      h += '<div class="table-wrap scroll-260"><table class="grid"><thead><tr><th>' + esc(tr('Название')) + '</th><th>' + esc(tr('Движок')) + '</th><th>' + esc(tr('Категория')) + '</th><th>' + esc(tr('Команд')) + '</th><th></th></tr></thead><tbody>';
      for (const p of P.list) {
        const compat = p.compatible !== false;
        h += '<tr><td>' + (p.fav ? '★ ' : '') + esc(p.name) + (p.desc ? '<div class="hint">' + esc(p.desc) + '</div>' : '') +
          (p.enabled === 0 ? ' <span class="hint">(' + esc(tr('отключён')) + ')</span>' : '') +
          (p.source === 'import' ? ' <span class="hint">(' + esc(tr('импортирован')) + ')</span>' : '') +
          (p.gameExe ? ' <span class="hint">(' + esc(tr('привязан к игре')) + ')</span>' : '') +
          (!compat ? ' <span class="hint">(' + esc(tr('другой движок')) + ')</span>' : '') + '</td>' +
          '<td>' + esc(p.engine) + '</td><td class="hint">' + esc(p.category || '—') + '</td><td>' + esc((p.commands || []).length) + '</td>' +
          '<td><button type="button" class="btn small" data-cc="preset-apply" data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '">' + esc(tr('Применить')) + '</button> ' +
          '<button type="button" class="btn small secondary" data-cc="preset-fav" data-id="' + esc(p.id) + '" data-v="' + (p.fav ? 0 : 1) + '" title="' + esc(p.fav ? tr('Убрать из избранного') : tr('В избранное')) + '" aria-label="' + esc(p.fav ? tr('Убрать из избранного') : tr('В избранное')) + '">' + (p.fav ? '★' : '☆') + '</button> ' +
          '<button type="button" class="btn small secondary" data-cc="preset-toggle" data-id="' + esc(p.id) + '" data-v="' + (p.enabled === 0 ? 1 : 0) + '" title="' + esc(tr('Включить или отключить пресет')) + '">' + esc(p.enabled === 0 ? tr('Вкл') : tr('Выкл')) + '</button> ' +
          '<button type="button" class="btn small secondary" data-cc="preset-bind" data-id="' + esc(p.id) + '" data-v="' + (p.gameExe ? '' : esc(S.exe || '')) + '" title="' + esc(tr('Привязать пресет к текущей игре или отвязать')) + '">' + esc(p.gameExe ? tr('Отвязать') : tr('К игре')) + '</button> ' +
          '<button type="button" class="btn small secondary" data-cc="preset-copy" data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '">' + esc(tr('Копия')) + '</button> ' +
          '<button type="button" class="btn small secondary" data-cc="preset-edit" data-id="' + esc(p.id) + '">' + esc(tr('Правка')) + '</button> ' +
          '<button type="button" class="btn small secondary" data-cc="preset-del" data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '">' + esc(tr('Удалить')) + '</button></td></tr>';
      }
      h += '</tbody></table></div>';
    }
    return h;
  }
  async function ccPresetsLoad() {
    if (!S.exe) return;
    const exe = S.exe;
    try {
      const r = await api('/api/cheat/presets?gameExe=' + encodeURIComponent(exe));
      if (S.exe !== exe) return;
      S.presets.list = (r && r.presets) || [];
      S.presets.loaded = true;
    } catch (e) { if (S.exe !== exe) return; S.presets.msg = tr('Пресеты недоступны: ') + e.message; }
    if (S.tab === 'presets') ccRenderBody(true);
  }
  async function ccPresetSave() {
    const name = qv('#ccPresetName').trim();
    const engine = qv('#ccPresetEngine') || 'mv';
    const category = qv('#ccPresetCat').trim();
    const desc = qv('#ccPresetDesc').trim();
    const commands = String(qv('#ccPresetCmds') || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!name) { S.presets.msg = tr('Введите название пресета.'); ccRenderBody(true); return; }
    if (!commands.length) { S.presets.msg = tr('Добавьте хотя бы одну команду.'); ccRenderBody(true); return; }
    const body = { name: name, engine: engine, category: category, desc: desc, commands: commands };
    if (S.presets.edit) body.id = S.presets.edit;
    try {
      const r = await api('/api/cheat/presets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r && r.ok) { S.presets.msg = tr('Пресет сохранён: ') + r.preset.name; S.presets.edit = ''; }
      else S.presets.msg = tr('Ошибка: ') + ((r && r.error) || '?');
    } catch (e) { S.presets.msg = tr('Ошибка: ') + e.message; }
    S.presets.loaded = false;
    await ccPresetsLoad();
  }
  // 0.86: перед применением — предпросмотр (dryRun): название, описание,
  // движок, привязка и список команд; пользователь подтверждает осознанно.
  async function ccPresetApply(id, name) {
    if (!id) return;
    let info = null;
    try {
      info = await api('/api/cheat/presets/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, id: id, dryRun: true }) });
    } catch (e) { S.presets.msg = tr('Ошибка: ') + e.message; ccRenderBody(true); return; }
    if (!info || !info.ok) { S.presets.msg = tr('Ошибка: ') + ((info && info.error) || '?'); ccRenderBody(true); return; }
    if (!info.enabled) { S.presets.msg = tr('Пресет отключён — включите его перед применением.'); ccRenderBody(true); return; }
    if (!info.compatible) { S.presets.msg = tr('Пресет для другого движка — применение невозможно.'); ccRenderBody(true); return; }
    if (!info.bound) { S.presets.msg = tr('Пресет привязан к другой игре.'); ccRenderBody(true); return; }
    const cmds = (info.commands || []).slice(0, 10).map(c => '• ' + String(c).slice(0, 120)).join('\n') +
      ((info.commands || []).length > 10 ? '\n… ' + (info.commands.length - 10) + ' …' : '');
    const txt = tr('Применить пресет') + ' «' + (info.name || name) + '»?\n' +
      (info.desc ? info.desc + '\n' : '') +
      tr('Движок') + ': ' + info.engine + (info.game ? ' (' + info.game + ')' : '') + '\n' +
      tr('Команды будут записаны в файл читов игры и применятся хуком.') + '\n\n' + cmds;
    if (typeof window.confirm === 'function' && !window.confirm(txt)) return;
    S.presets.msg = tr('… применение');
    ccRenderBody(true);
    try {
      const r = await api('/api/cheat/presets/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gameExe: S.exe, id: id, confirm: true, planId: info.planId }) });
      S.presets.msg = (r && r.ok) ? (tr('Пресет применён, команд: ') + ((r.commands || []).length)) : (tr('Ошибка: ') + ((r && r.error) || '?'));
    } catch (e) { S.presets.msg = tr('Ошибка: ') + e.message; }
    ccRenderBody(true);
  }
  async function ccPresetMeta(id, patch) {
    try {
      const body = Object.assign({ id: id }, patch || {});
      const r = await api('/api/cheat/presets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r && r.ok) S.presets.msg = tr('Сохранено.');
      else S.presets.msg = tr('Ошибка: ') + ((r && r.error) || '?');
    } catch (e) { S.presets.msg = tr('Ошибка: ') + e.message; }
    S.presets.loaded = false;
    await ccPresetsLoad();
  }
  async function ccPresetDel(id, name) {
    if (!id) return;
    if (typeof window.confirm === 'function' && !window.confirm(tr('Удалить пресет') + ' «' + name + '»?')) return;
    try {
      await api('/api/cheat/presets/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id }) });
      S.presets.msg = tr('Пресет удалён.');
    } catch (e) { S.presets.msg = tr('Ошибка: ') + e.message; }
    S.presets.loaded = false;
    await ccPresetsLoad();
  }
  // 0.86: копия пресета (новый id, «(копия)», включена).
  async function ccPresetCopy(id, name) {
    if (!id) return;
    try {
      const r = await api('/api/cheat/presets/copy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id }) });
      S.presets.msg = (r && r.ok) ? (tr('Пресет скопирован: ') + r.preset.name) : (tr('Ошибка: ') + ((r && r.error) || '?'));
    } catch (e) { S.presets.msg = tr('Ошибка: ') + e.message; }
    S.presets.loaded = false;
    await ccPresetsLoad();
  }
  async function ccPresetExport() {
    try {
      const r = await api('/api/cheat/presets/export');
      const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'cheat-presets.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      S.presets.msg = tr('Экспортировано пресетов: ') + ((r && r.presets) ? r.presets.length : 0);
    } catch (e) { S.presets.msg = tr('Ошибка экспорта: ') + e.message; }
    ccRenderBody(true);
  }
  async function ccPresetImportFile(file) {
    if (!file) return;
    try {
      const doc = JSON.parse(await file.text());
      const r = await api('/api/cheat/presets/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: doc, confirm: true }) });
      S.presets.msg = (r && r.ok) ? (tr('Импортировано пресетов: ') + r.imported) : (tr('Ошибка: ') + ((r && r.error) || tr('неверный файл')));
    } catch (e) { S.presets.msg = tr('Ошибка импорта: ') + e.message; }
    S.presets.loaded = false;
    await ccPresetsLoad();
  }

  // --- делегирование событий внутри #ccBody ---
  function ccOnClick(ev) {
    const t = ev.target;
    if (!t || !t.closest) return;
    // 0.90 (F-01): клик по кнопке/фону завершает ввод — снимаем паузу рендера
    // (клик по самому полю ввода паузу не снимает).
    if (!t.closest('input,textarea,select')) S.inputAt = 0;
    if (t.id === 'ccMapCanvas') {
      const cv = t;
      const rect = cv.getBoundingClientRect();
      const z = Math.max(8, Math.min(24, Math.floor(Number(S.zoom) || 16)));
      const sx = rect.width ? (cv.width / rect.width) : 1;
      const sy = rect.height ? (cv.height / rect.height) : 1;
      const tx = Math.floor(((ev.clientX - rect.left) * sx) / z);
      const ty = Math.floor(((ev.clientY - rect.top) * sy) / z);
      const view = ccMapViewCur();
      const evs = (view && Array.isArray(view.events)) ? view.events : [];
      const hits = evs.filter(x => Number(x.x) === tx && Number(x.y) === ty);
      if (!hits.length) return;
      if (hits.length === 1) {
        S.sel.event = hits[0].id; S.cellPick = null;
        ccLoadEventInfo(hits[0].id);
        return;
      }
      // 0.89 QA: в одной клетке может быть несколько событий — даём выбрать,
      // какое именно открыть/запустить.
      S.cellPick = { mapId: ccMapMapId(), x: tx, y: ty, ids: hits.map(h => h.id) };
      S.sel.event = hits[0].id;
      ccRenderBody(true);
      ccLoadEventInfo(hits[0].id);
      return;
    }
    if (!t.closest('input,button,select,textarea')) {
      const row = t.closest('[data-cc-sel]');
      if (row) {
        const what = row.dataset.ccSel;
        if (what === 'item') S.sel.item = row.dataset.key || null;
        else if (what === 'actor') S.sel.actor = Number(row.dataset.id);
        else if (what === 'event') { S.sel.event = Number(row.dataset.id); ccLoadEventInfo(S.sel.event); return; }
        ccRenderBody(true);
        return;
      }
    }
    const el = t.closest('[data-cc]');
    if (!el) return;
    const a = el.dataset.cc;
    switch (a) {
      case 'scene': ccDo('scene.push', { name: el.dataset.name }); break;
      case 'scene-pop': ccDo('scene.pop', {}); break;
      case 'fix': ccDo('fix', { name: el.dataset.name }); break;
      case 'quick': ccDo('quick', { name: el.dataset.name }); break;
      case 'gold-set': {
        const v = ccInt(qv('#ccGoldVal'));
        if (isNaN(v)) { ccMsg('Золото: введите число.', true); break; }
        ccDo('gold.set', { v: v });
        break;
      }
      case 'gold-gain': ccDo('gold.gain', { n: Number(el.dataset.n) || 1000 }); break;
      case 'saveNow': ccDo('saveNow', {}); break;
      case 'saveRaw': ccDo('saveRaw', {}); break;
      case 'loadRaw': ccDo('loadRaw', {}); break;
      case 'item-set': {
        const n = ccInt(qv('#ccItemAmount'));
        if (isNaN(n) || n < 0) { ccMsg('Количество: целое число ≥ 0.', true); break; }
        ccItemChange(el.dataset.kind, Number(el.dataset.id), 'set', n);
        break;
      }
      case 'item-gain': {
        const n = ccInt(el.dataset.n);
        if (isNaN(n)) break;
        ccItemChange(el.dataset.kind, Number(el.dataset.id), 'gain', n);
        break;
      }
      case 'locks-save': ccLocksSave(el.dataset.kind); break;
      case 'locks-load': ccLocksLoad(el.dataset.kind); break;
      case 'scan-search': ccScanSearch(qv('#ccScanVal')); break;
      case 'scan-clear': ccDo('lock.scanRelease', {}); break;
      case 'loc-edit': S.loc.edit = el.dataset.orig || ''; S.loc.msg = ''; ccRenderBody(true); break;
      case 'loc-cancel': S.loc.edit = ''; ccRenderBody(true); break;
      case 'loc-save': ccLocSave(el.dataset.orig); break;
      case 'loc-reset': ccLocReset(el.dataset.orig); break;
      case 'loc-tr': ccLocTranslate(); break;
      case 'loc-export': ccLocExport(); break;
      case 'loc-import': { const f = $('#ccLocFile'); if (f) f.click(); break; }
      case 'hist-snap': ccHistSave(); break;
      case 'hist-refresh': S.hist.loaded = false; S.hist.msg = ''; ccHistLoad(); break;
      case 'hist-clear': ccHistClear(); break;
      case 'hist-restore': ccHistRestore(el.dataset.id, el.dataset.name || ''); break;
      case 'hist-del': ccHistDel(el.dataset.id); break;
      case 'hist-export': ccHistExport(); break;
      case 'hist-import': { const f = $('#ccHistFile'); if (f) f.click(); break; }
      case 'hist-cancel': ccHistCancelJob(); break;
      case 'hist-diff': ccHistDiff(el.dataset.id); break;
      case 'hist-diff-close': S.hist.diff = null; S.hist.msg = ''; ccRenderBody(true); break;
      case 'fav': ccFavToggle(el.dataset.key); break;
      // 0.90 (F-02): «Показать ещё» — поднять лимит строк вкладки (фильтр S.q
      // сохраняется, бэкенд не перезапрашивается).
      case 'show-more': {
        const tb = el.dataset.tab || S.tab;
        S.limit[tb] = Math.min(20000, ccLimit(tb) + CC_PAGE_ROWS);
        ccRenderBody(true);
        break;
      }
      // 0.87: пакетное редактирование переменных и переход в инспектор.
      case 'var-check': break; /* чекбокс выбора — обработка в ccOnChange */
      case 'var-sel-all': ccVarSelAll(); break;
      case 'var-sel-none': S.varSel = new Set(); ccRenderBody(true); break;
      case 'var-batch-set': ccVarBatchApply('set'); break;
      case 'var-batch-gain': ccVarBatchApply('gain'); break;
      case 'var-inspect': ccOpenInspect('variable', el.dataset.id); break;
      case 'sw-inspect': ccOpenInspect('switch', el.dataset.id); break;
      case 'preset-save': ccPresetSave(); break;
      case 'preset-apply': ccPresetApply(el.dataset.id, el.dataset.name || ''); break;
      case 'preset-fav': ccPresetMeta(el.dataset.id, { fav: el.dataset.v === '1' ? 1 : 0 }); break;
      case 'preset-toggle': ccPresetMeta(el.dataset.id, { enabled: el.dataset.v === '1' }); break;
      case 'preset-bind': ccPresetMeta(el.dataset.id, { gameExe: el.dataset.v || '' }); break;
      case 'preset-copy': ccPresetCopy(el.dataset.id, el.dataset.name || ''); break;
      case 'preset-edit': S.presets.edit = el.dataset.id || ''; S.presets.msg = ''; ccRenderBody(true); break;
      case 'preset-cancel': S.presets.edit = ''; ccRenderBody(true); break;
      case 'preset-del': ccPresetDel(el.dataset.id, el.dataset.name || ''); break;
      case 'preset-export': ccPresetExport(); break;
      case 'preset-import': { const f = $('#ccPresetFile'); if (f) f.click(); break; }
      case 'var-set': {
        const row = el.closest('tr');
        const inp = row && row.querySelector('[data-cc="var-val"]');
        // 0.90 (F-04): объектную переменную нельзя писать через var.set —
        // открываем JSON-редактор инспектора; bool шлём булевым значением.
        if (inp && inp.dataset.json === '1') {
          ccMsg(tr('Объектную переменную правьте в JSON-редакторе инспектора.'), true);
          ccOpenInspect('variable', Number(el.dataset.id));
          break;
        }
        if (inp && inp.dataset.bool === '1') {
          ccDo('var.set', { id: Number(el.dataset.id), v: String(inp.value) !== 'false' });
          break;
        }
        if (inp && inp.dataset.str === '1') {
          ccDo('var.set', { id: Number(el.dataset.id), v: String(inp.value == null ? '' : inp.value) });
          break;
        }
        const v = ccNum(inp && inp.value);
        if (isNaN(v)) { ccMsg('Переменная: введите число.', true); break; }
        ccDo('var.set', { id: Number(el.dataset.id), v: v });
        break;
      }
      // 0.86: быстрый шаг ±1/±10 — читаем текущее значение из снимка и шлём
      // var.set с новым числом (штатная команда движка, без новых act-ов).
      case 'var-gain': {
        const id = Number(el.dataset.id);
        const dn = Number(el.dataset.n) || 0;
        const row = el.closest('tr');
        const inp = row && row.querySelector('[data-cc="var-val"]');
        let cur = NaN;
        const src = Array.isArray(S.snap && S.snap.variables) ? S.snap.variables.find(x => Number(x.id) === id) : null;
        // 0.90 (F-04): объектные/bool-переменные не затираем числом (0 + dn).
        const vt = src ? ccVarTypeName(src) : '';
        if (vt === 'json' || vt === 'bool') { ccMsg(tr('Это не число — откройте JSON-редактор в инспекторе.'), true); break; }
        if (src && typeof src.v === 'number') cur = src.v;
        if (isNaN(cur) && inp && inp.dataset.str !== '1') cur = ccNum(inp.value);
        if (isNaN(cur)) cur = 0;
        ccDo('var.set', { id: id, v: cur + dn });
        break;
      }
      case 'actor-info': {
        const k = el.dataset.kind;
        S.actorInfo = (S.actorInfo === k) ? '' : k;
        S.actorDetail = null; S.actorDetailLoading = '';
        ccRenderActorInfo();
        break;
      }
      // 0.92: действия с навыками/состояниями из карточки персонажа MCenter.
      case 'actor-act': {
        const a2 = ccActorSel();
        if (!a2) break;
        const actName = el.dataset.act;
        const args2 = { id: Number(a2.id) };
        if (actName === 'skill.learn' || actName === 'skill.forget') args2.skillId = Number(el.dataset.skillId || 0);
        if (actName === 'state.add') {
          const selS = $('#ccActorStateSel');
          args2.stateId = Number(selS ? selS.value : (el.dataset.stateId || 0)) || 0;
        }
        if (actName === 'state.remove') args2.stateId = Number(el.dataset.stateId || 0);
        Promise.resolve(ccDo(actName, args2)).then(() => {
          S.actorDetail = null; S.actorDetailLoading = '';
          if (S.tab === 'actors') ccRenderActorInfo();
        });
        break;
      }
      case 'map-tp': {
        const x = ccInt(qv('#ccTpX')), y = ccInt(qv('#ccTpY'));
        if (isNaN(x) || isNaN(y)) { ccMsg('Координаты: целые числа.', true); break; }
        const mid = (S.sel.map != null) ? Number(S.sel.map) : (S.snap && S.snap.mapId != null ? Number(S.snap.mapId) : null);
        ccDo('map.tp', { x: x, y: y, mapId: (mid && isFinite(mid)) ? mid : undefined });
        break;
      }
      case 'map-tog-self': ccDo('map.toggleAllSelfSwitch', {}); break;
      case 'map-tog-cond': ccDo('map.toggleAllConditions', {}); break;
      case 'map-tpevent': {
        const ev2 = ccSelEvent();
        if (!ev2) { ccMsg('Выберите событие в списке.', true); break; }
        ccDo('map.tpEvent', { id: Number(ev2.id) });
        break;
      }
      case 'common-run': ccDo('common.run', { id: Number(el.dataset.id) }); break;
      case 'doc-get': ccDocGet(); break;
      case 'doc-apply': ccDocApply(); break;
      case 'doc-find': ccDocFind(); break;
      case 'doc-findall': ccDocFindAll(); break;
      case 'ev-load': ccLoadEventInfo(Number(el.dataset.id)); break;
      case 'ev-start': ccEvAct('map.eventStart', { id: Number(el.dataset.id) }, Number(el.dataset.id)); break;
      case 'ev-start-page': ccEvAct('map.eventStart', { id: Number(el.dataset.id), page: Number(el.dataset.page) }, Number(el.dataset.id)); break;
      case 'ev-cond': {
        let cargs = {};
        try { cargs = JSON.parse(el.dataset.args || '{}'); } catch (e2) { cargs = {}; }
        ccEvAct(String(el.dataset.act || ''), cargs, Number(el.dataset.id || S.sel.event));
        break;
      }
      case 'cell-pick': {
        const cid = Number(el.dataset.id);
        S.sel.event = cid; S.cellPick = null;
        ccLoadEventInfo(cid);
        break;
      }
      case 'ev-erase': ccEvAct('map.eventErase', { id: Number(el.dataset.id), erased: el.dataset.erased === '1' }, Number(el.dataset.id)); break;
      case 'ev-move': {
        const ex = ccInt(qv('#ccEvX')), ey = ccInt(qv('#ccEvY'));
        if (isNaN(ex) || isNaN(ey)) { ccMsg('Событие: X и Y — целые числа.', true); break; }
        ccEvAct('map.eventMove', { id: Number(el.dataset.id), x: ex, y: ey }, Number(el.dataset.id));
        break;
      }
      case 'zoom': {
        const d = Number(el.dataset.d) || 0;
        S.zoom = Math.max(8, Math.min(24, (Number(S.zoom) || 16) + d * 2));
        ccRenderBody(true);
        break;
      }
      default: break;
    }
    if (S.pending && ccCanRerender()) ccRenderBody();
  }

  function ccOnChange(ev) {
    const el = ev.target;
    if (!el || !el.dataset) return;
    const a = el.dataset.cc;
    if (!a) return;
    // 0.90 (F-01): переключатели/списки завершают ввод — не держим паузу рендера.
    if (el.tagName === 'SELECT' || (el.tagName === 'INPUT' && /^(checkbox|radio|range|color)$/i.test(String(el.type || '')))) S.inputAt = 0;
    switch (a) {
      case 'enable': ccDo('enable', { name: el.dataset.name, on: !!el.checked }); break;
      case 'god-lock':
      case 'god-max':
      case 'god-val': ccGodSend(el.dataset.mode); break;
      case 'speed': ccSpeedSend(el.dataset.field, el.value); break;
      case 'autosave-en':
      case 'autosave-min': ccAutosaveSend(); break;
      case 'sw-toggle': ccDo('switch.set', { id: Number(el.dataset.id), v: !!el.checked }); break;
      case 'scan-lock': ccScanLockToggle(); break;
      case 'ev-self': ccEvAct('map.eventSelfSwitch', { id: Number(el.dataset.id), ch: el.dataset.ch, v: !!el.checked }, Number(el.dataset.id)); break;
      case 'actor-party': ccDo('actor.party', { id: Number(el.dataset.id), inTeam: !!el.checked }); break;
      case 'actor-field': ccActorFieldChange(el); break;
      case 'map-sel': {
        S.sel.map = Number(el.value);
        S.sel.event = null;
        S.ev = { id: null, data: null, err: '' };
        S.evSeq = (S.evSeq || 0) + 1; ccAbortKey('ev');
        S.cellPick = null;
        if (S.mapView && Number(S.mapView.mapId) !== Number(S.sel.map)) { S.mapView = null; S.mapViewKey = ''; }
        ccRenderBody(true);
        break;
      }
      case 'doc-which': S.doc.which = el.value; break;
      case 'loc-kind': S.q.locKind = el.value || ''; ccRenderBody(true); break;
      case 'hist-cmp': S.hist.cmpId = el.value || ''; break;
      case 'diff-kind': S.hist.diffKind = el.value || ''; ccRenderBody(true); break;
      case 'follow': S.follow = !!el.checked; ccDrawMapEx(); break;
      case 'item-lock': break; /* локальные локи — обработка в ccOnClickItemLock */
      case 'fav-only': S.favOnly = !!el.checked; ccRenderBody(true); break;
      // 0.87: выбор переменных и фильтр по типу значения.
      case 'var-check': {
        const vid = String(el.dataset.id || '');
        if (!S.varSel) S.varSel = new Set();
        if (el.checked) S.varSel.add(vid); else S.varSel.delete(vid);
        ccVarSelCount();
        break;
      }
      case 'var-type': S.varType = el.value || 'all'; ccRenderBody(true); break;
      default: break;
    }
  }

  function ccOnInput(ev) {
    const el = ev.target;
    if (!el) return;
    // 0.90 (F-01): запоминаем время ввода — ccCanRerender не перестраивает
    // DOM, пока пользователь набирает (даже в полях без id).
    S.inputAt = Date.now();
    if (!el.id) return;
    if (el.id === 'ccSearch') { S.q[S.tab] = el.value; ccRefreshList(); }
    else if (el.id === 'ccVarBatchVal') { S.varBatch.val = el.value; }
    else if (el.id === 'ccVarBatchDelta') { S.varBatch.delta = el.value; }
    else if (el.id === 'ccDocJson') { S.doc.text = el.value; }
    else if (el.id === 'ccDocSearch') { S.doc.search = el.value; const i = $('#ccDocSearchInfo'); if (i) { const ta = $('#ccDocJson'); const n = ta ? ccDocSearchCount(ta.value || '', el.value.trim()) : 0; i.textContent = el.value.trim() ? ('совпадений: ' + n) : ''; } }
  }

  function ccOnKey(ev) {
    if (ev.key !== 'Enter' && ev.keyCode !== 13) return;
    const el = ev.target;
    if (!el || el.tagName !== 'INPUT') return;
    if (el.id === 'ccSearch') return;
    if (el.id === 'ccDocSearch') { ev.preventDefault(); ccDocFind(); return; }
    if (el.dataset.cc === 'var-val') {
      const tr = el.closest('tr');
      const btn = tr && tr.querySelector('[data-cc="var-set"]');
      if (btn) { ev.preventDefault(); btn.click(); }
      return;
    }
    if (el.id === 'ccItemAmount') {
      const btn = document.querySelector('[data-cc="item-set"]');
      if (btn) { ev.preventDefault(); btn.click(); }
      return;
    }
    if (el.dataset.cc || el.classList.contains('cc-num')) { ev.preventDefault(); el.blur(); }
  }

  // Лок-чекбокс предмета: только локальный Set, в игру пока ничего не шлём
  // (значение уйдёт в lock.apply при следующем изменении количества).
  function ccOnItemLock(ev) {
    const el = ev.target;
    if (!el || !el.dataset || el.dataset.cc !== 'item-lock') return;
    const key = el.dataset.key || '';
    if (!key) return;
    if (el.checked) S.locks.items.add(key); else S.locks.items.delete(key);
  }

  body.addEventListener('click', ccOnClick);
  body.addEventListener('change', ccOnChange);
  body.addEventListener('change', ccOnItemLock);
  body.addEventListener('change', ev => {
    if (ev.target && ev.target.id === 'ccLocFile') { ccLocImportFile(ev.target.files && ev.target.files[0]); ev.target.value = ''; }
    if (ev.target && ev.target.id === 'ccHistFile') { ccHistImportFile(ev.target.files && ev.target.files[0]); ev.target.value = ''; }
    if (ev.target && ev.target.id === 'ccPresetFile') { ccPresetImportFile(ev.target.files && ev.target.files[0]); ev.target.value = ''; }
  });
  body.addEventListener('input', ccOnInput);
  body.addEventListener('keydown', ccOnKey);
  // 0.90 (F-06): точечное обновление подписей при изменении словаря
  // локализации (OTLoc._notify). Полный ccRenderBody не вызываем: на вкладке
  // «Инспектор» — onSnapshot ядра без remount, на списках — только строки
  // списка/счётчик (ввод и прокрутка не теряются).
  function ccRefreshLabels() {
    if (!S.snap) return;
    if (!ccCanRerender()) { S.pending = true; return; }
    const tab = S.tab;
    const s = S.snap || {};
    if (tab === 'mcenter') {
      const el = $('#ccMapName');
      if (el) { el.textContent = OTLoc.label(s.mapName || '') || '—'; el.title = OTLoc.title(s.mapName || ''); }
      return;
    }
    if (tab === 'loc') {
      const f = ccLocFiltered();
      const tb = $('#ccLocTbody');
      if (tb) tb.innerHTML = ccLocBodyHtml(f.list);
      const c2 = $('#ccCount');
      if (c2) c2.textContent = ccCountLabel(f.rows.length, Math.min(f.list.length, ccLimit('loc')));
      ccSetMore('loc', f.list.length);
      return;
    }
    if (tab === 'items' || tab === 'weapons' || tab === 'armors') {
      ccRefreshList();
      const kind = tab === 'items' ? 'item' : tab === 'weapons' ? 'weapon' : 'armor';
      const selId = ccItemsSelId(kind);
      const it = selId != null ? ccArr(kind).find(x => x.id === selId) : null;
      const side = body.querySelector('.cc-side');
      if (it && side) {
        const inp = side.querySelector('label.field.wide input[type="text"]');
        if (inp) { inp.value = OTLoc.label(it.name) || ''; inp.title = OTLoc.title(it.name); }
        const desc = side.querySelector('label.field.wide textarea');
        if (desc) desc.value = it.desc || '';
      }
      return;
    }
    if (tab === 'map') {
      ccRefreshList();
      const curName = $('#ccMapCurName');
      if (curName) { curName.textContent = OTLoc.label(s.mapName || '') || '—'; curName.title = OTLoc.title(s.mapName || ''); }
      const evBox = $('#ccEvActions');
      if (evBox && ccSelEvent()) evBox.innerHTML = ccEventActionsHtml();
      return;
    }
    if (tab === 'mapex') {
      const box = $('#ccEvActions');
      if (box && ccSelEvent()) box.innerHTML = ccEventActionsHtml();
      ccDrawMapEx();
      return;
    }
    if (tab === 'switches' || tab === 'variables' || tab === 'common' || tab === 'actors') {
      ccRefreshList();
      if (tab === 'actors') {
        const a = ccActorSel();
        const head = body.querySelector('.cc-side .sub-head');
        if (a && head) head.textContent = 'Персонаж ' + a.id + ': ' + OTLoc.label(a.name);
      }
    }
  }
  // : обновление подписей (словарь/движок/смена языка) — не мешая активному
  // полю правки. 0.90 (F-06): на «Инспекторе» — onSnapshot ядра без пересборки.
  OTLoc.onChange(() => {
    if (!S.snap) return;
    if (S.tab === 'loc' && S.loc && S.loc.edit) return;
    if (S.tab === 'inspect') {
      let mounted = false;
      try { mounted = !!(window.OTInspector && window.OTInspector.state && window.OTInspector.state().mounted); } catch (e) { mounted = false; }
      if (mounted) {
        try { if (typeof window.OTInspector.onSnapshot === 'function') window.OTInspector.onSnapshot(S.snap); } catch (e) { /* noop */ }
        return;
      }
      if (ccCanRerender()) ccRenderBody(true); else S.pending = true;
      return;
    }
    ccRefreshLabels();
  });
  body.addEventListener('mousedown', () => { S.ptrAt = Date.now(); });
  body.addEventListener('focusout', () => {
    if (!S.pending) return;
    setTimeout(() => {
      if (S.pending && Date.now() - S.ptrAt > 600 && ccCanRerender()) ccRenderBody();
    }, 60);
  });
  // 0.90 (F-18): переключение подвкладки с сохранением фокуса/выбора.
  function ccSwitchTab(id) {
    if (!id || id === S.tab) return;
    const hadFocus = !!(document.activeElement && tabsEl.contains(document.activeElement));
    S.tab = id;
    S.pending = false;
    ccTabSave();
    ccRenderTabs();
    ccRenderBody(true);
    if (hadFocus) {
      const nb = tabsEl.querySelector('[data-cc-tab="' + String(id) + '"]');
      if (nb) { try { nb.focus(); } catch (e) { /* noop */ } }
    }
  }
  tabsEl.addEventListener('click', ev => {
    const b = ev.target.closest('[data-cc-tab]');
    if (!b) return;
    ccSwitchTab(b.dataset.ccTab);
  });
  // 0.90 (F-18): стрелки ←/→/Home/End + roving tabindex для #ccTabs.
  tabsEl.addEventListener('keydown', ev => {
    const key = ev.key;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
    const btns = Array.from(tabsEl.querySelectorAll('[data-cc-tab]'));
    if (!btns.length) return;
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    let n = i;
    if (key === 'ArrowRight') n = (i + 1) % btns.length;
    else if (key === 'ArrowLeft') n = (i + btns.length - 1) % btns.length;
    else if (key === 'Home') n = 0;
    else if (key === 'End') n = btns.length - 1;
    ev.preventDefault();
    for (let j = 0; j < btns.length; j++) btns[j].tabIndex = (j === n) ? 0 : -1;
    try { btns[n].focus(); } catch (e) { /* noop */ }
    ccSwitchTab(btns[n].dataset.ccTab);
  });
  const gameSel = $('#ccGame');
  if (gameSel) gameSel.addEventListener('change', () => { ccSelectGame(gameSel.value || ''); });

  // --- старт и опрос ---
  ccRenderHead();
  ccRenderBody(true);
  ccPollLive();
  setInterval(ccPollLive, 1000);
  // автообновление снимка раз в 3 с, пока открыта вкладка «Инструменты»
  setInterval(() => {
    if (document.hidden) return;
    if (!S.exe || !S.games.length || ccKind() === 'other') return;
    const btn = document.querySelector('.tab-btn[data-tab="tools"]');
    if (btn && !btn.classList.contains('active')) return;
    // DataEdit: не перерисовывать — иначе сворачивается список выбора объекта.
    if (S.tab === 'dataedit') return;
    ccLoadState();
  }, 1500);
  try {
    document.querySelectorAll('.tab-btn').forEach(b => b.addEventListener('click', () => {
      if (b.dataset.tab !== 'tools') return;
      ccPollLive();
      if (S.exe) ccLoadState();
    }));
  } catch (e) { /* noop */ }

  // отладка/интеграция: состояние панели и наборы локов
  window.OTCheatCenter = { state: S, locks: S.locks, act: ccAct, refresh: ccLoadState };
})();
