'use strict';
// ============================================================
// OpenTranslator — галерея пользовательских тем + ИИ-дизайнер скинов.
// Аналог uiSkin*/skinDesigner оригинала: тема — это JSON-палитра CSS-переменных
// поверх базовой тёмной/светлой (public/style.css), файлы — data/themes/<id>.json:
//   { id, name, base: 'dark'|'light', vars: { '--bg': '#rrggbb', ... }, created, updated }
// Валидация: только whitelist переменных из style.css и только hex-цвета.
// ИИ-генератор палитры: системный промпт требует строгий JSON {name, base, vars},
// вызов engines.aiAsk (openai-совместимый движок из config.engines), парсинг с
// фолбэком (вырезаем из ```json ... ``` / от первой { до последней }).
// ============================================================
const fs = require('fs');
const path = require('path');
const engines = require('./engines');

// Whitelist CSS-переменных темы (объявлены в :root public/style.css).
// --acc-soft/--acc-soft2 не храним: клиент выводит их из --acc (rgba).
const THEME_VARS = [
  '--bg', '--card', '--card2', '--fg', '--mut',
  '--bad', '--ok', '--border', '--acc', '--acc2'
];
// Минимум, без которого тема не считается темой (остальное добирается из
// дефолтов базы BASE_DEFAULTS).
const REQUIRED_VARS = ['--bg', '--card', '--fg', '--acc', '--acc2', '--border'];
const BASES = ['dark', 'light'];

// Зеркало :root и :root[data-theme="light"] из public/style.css.
const BASE_DEFAULTS = {
  dark: {
    '--bg': '#14161a', '--card': '#1d2026', '--card2': '#23272e',
    '--fg': '#e8eaed', '--mut': '#9aa0a6', '--bad': '#ff6b6b',
    '--ok': '#6bd46b', '--border': '#2c313a', '--acc': '#6c8cff', '--acc2': '#4f6fe0'
  },
  light: {
    '--bg': '#eef1f6', '--card': '#ffffff', '--card2': '#f1f4f9',
    '--fg': '#1d222b', '--mut': '#5b6472', '--bad': '#d64550',
    '--ok': '#2f9e63', '--border': '#d8dde7', '--acc': '#6c8cff', '--acc2': '#4f6fe0'
  }
};

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;

// Системный промпт ИИ-дизайнера: строгий JSON, 8–12 переменных, только hex.
const PALETTE_SYSTEM_PROMPT =
  'Ты — ИИ-дизайнер скинов интерфейса OpenTranslator. По описанию пользователя придумай ' +
  'цветовую палитру темы. Верни СТРОГО один JSON-объект и ничего больше, без пояснений ' +
  'и без markdown: {"name":"короткое название темы","base":"dark" или "light",' +
  '"vars":{"--bg":"#rrggbb", ...}}. В vars задай от 8 до 12 переменных из списка: ' +
  THEME_VARS.join(', ') + '. Все значения — только hex-цвета вида #rrggbb ' +
  '(тёмная тема: светлый --fg на тёмном --bg; светлая — наоборот). ' +
  'base="dark" для тёмных тем, base="light" для светлых.';

function normalizeHex(v) {
  const s = String(v == null ? '' : v).trim();
  if (!HEX_RE.test(s)) return '';
  let h = s.slice(1).toLowerCase();
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  return '#' + h;
}

// Валидация темы: {name, base, vars}. Возвращает {ok, theme:{name,base,vars}}
// или {ok:false, error}. Все ошибки — по-русски (их показываем в UI).
function validateTheme(input) {
  const b = (input && typeof input === 'object') ? input : {};
  const name = String(b.name == null ? '' : b.name).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 60);
  if (!name) return { ok: false, error: 'нужно название темы (name)' };
  const base = b.base == null || b.base === '' ? 'dark' : String(b.base).toLowerCase();
  if (BASES.indexOf(base) < 0) return { ok: false, error: 'base должен быть dark или light' };
  const rawVars = b.vars;
  if (!rawVars || typeof rawVars !== 'object' || Array.isArray(rawVars)) {
    return { ok: false, error: 'нужен объект vars с CSS-переменными' };
  }
  const vars = {};
  for (const k of Object.keys(rawVars)) {
    if (THEME_VARS.indexOf(k) < 0) {
      return { ok: false, error: 'неизвестная CSS-переменная (не из whitelist): ' + k };
    }
    const hex = normalizeHex(rawVars[k]);
    if (!hex) return { ok: false, error: 'не hex-цвет: ' + k + '=' + String(rawVars[k]) };
    vars[k] = hex;
  }
  const missing = REQUIRED_VARS.filter(k => !vars[k]);
  if (missing.length) return { ok: false, error: 'не хватает обязательных переменных: ' + missing.join(', ') };
  // Недостающие (--card2, --mut, --bad, --ok) — из дефолтов базы.
  const full = Object.assign({}, BASE_DEFAULTS[base], vars);
  for (const k of THEME_VARS) if (!full[k]) full[k] = BASE_DEFAULTS[base][k];
  return { ok: true, theme: { name: name, base: base, vars: full } };
}

// Транслитерация названия в id: «Неоновая ночь» -> neonovaya-noch.
const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya'
};
function slugify(name) {
  const s = String(name == null ? '' : name).toLowerCase();
  let out = '';
  for (const ch of s) {
    if (/[a-z0-9]/.test(ch)) out += ch;
    else if (TRANSLIT[ch] !== undefined) out += TRANSLIT[ch];
    else out += '-';
  }
  out = out.replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 38);
  return out || 'theme';
}

function themesDir(root) {
  return path.join(root || path.join(__dirname, '..'), 'data', 'themes');
}

function themeFile(root, id) {
  if (!ID_RE.test(String(id || ''))) return null;
  const dir = themesDir(root);
  const full = path.join(dir, id + '.json');
  return full.startsWith(dir) ? full : null;
}

function loadTheme(root, id) {
  const file = themeFile(root, id);
  if (!file) return null;
  try {
    const th = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!th || typeof th !== 'object' || !th.id) return null;
    return th;
  } catch (e) { return null; }
}

function listThemes(root) {
  const dir = themesDir(root);
  let files = [];
  try { files = fs.readdirSync(dir); } catch (e) { files = []; }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const th = loadTheme(root, f.slice(0, -5));
    if (th) out.push(th);
  }
  out.sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')) ||
    String(a.id).localeCompare(String(b.id)));
  return out;
}

// Сохранить/обновить тему. id из тела: если файл есть — обновляем (created
// сохраняем), если нет — создаём с этим id; без id — slug(name) + суффикс при
// коллизии. Возвращает {theme, updated} или {error}.
function saveTheme(root, input) {
  const v = validateTheme(input);
  if (!v.ok) return { error: v.error };
  const dir = themesDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const givenRaw = input && input.id != null ? String(input.id).toLowerCase() : '';
  let id = '';
  let existing = null;
  if (givenRaw && ID_RE.test(givenRaw)) {
    id = givenRaw;
    existing = loadTheme(root, id);
  } else {
    const baseSlug = slugify(v.theme.name);
    let cand = baseSlug;
    let n = 1;
    while (fs.existsSync(path.join(dir, cand + '.json'))) {
      n += 1;
      cand = baseSlug + '-' + n;
    }
    id = cand;
  }
  const now = new Date().toISOString();
  const theme = {
    id: id,
    name: v.theme.name,
    base: v.theme.base,
    vars: v.theme.vars,
    created: (existing && existing.created) || now,
    updated: now
  };
  // Атомарная запись (tmp + rename): файл темы не бывает полузаписан.
  const file = path.join(dir, id + '.json');
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(theme, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
    throw e;
  }
  return { theme: theme, updated: !!existing };
}

function deleteTheme(root, id) {
  const file = themeFile(root, id);
  if (!file) return false;
  try { fs.unlinkSync(file); return true; } catch (e) { return false; }
}

function catalog() {
  return {
    vars: THEME_VARS.slice(),
    required: REQUIRED_VARS.slice(),
    bases: BASES.slice(),
    defaults: JSON.parse(JSON.stringify(BASE_DEFAULTS))
  };
}

// Разбор ответа модели: сначала блок ```json ... ``` (или ``` ... ```), иначе —
// от первой { до последней } (вокруг JSON мог быть текст). Битый JSON — ошибка.
function parsePaletteReply(text) {
  let s = String(text == null ? '' : text).trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fence) s = fence[1].trim();
  if (s[0] !== '{') {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) s = s.slice(a, b + 1);
  }
  let obj;
  try { obj = JSON.parse(s); } catch (e) {
    throw new Error('ИИ вернул невалидный JSON: ' + e.message);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('ИИ вернул не JSON-объект');
  }
  return obj;
}

// Ответ модели -> валидная тема {name, base, vars} (без id). Бросает Error
// с понятным текстом (битый JSON / не-hex / нет обязательных переменных).
function paletteFromReply(text, prompt) {
  const obj = parsePaletteReply(text);
  const name = String(obj.name || '').trim() ||
    ('ИИ: ' + String(prompt || '').trim().slice(0, 40)) || 'ИИ-тема';
  const v = validateTheme({ name: name, base: obj.base, vars: obj.vars });
  if (!v.ok) throw new Error(v.error);
  return v.theme;
}

// Сгенерировать палитру через ИИ-движок и (по умолчанию) сохранить темой.
// opts: { fetch, save: false — только вернуть палитру без записи }.
// Возвращает { palette, raw } (save:false) или { theme, raw }.
async function generatePalette(root, prompt, enginesCfg, opts) {
  const o = opts || {};
  const raw = await engines.aiAsk(String(prompt || ''), [], enginesCfg, {
    fetch: o.fetch,
    temperature: 0.7,
    systemPrompt: PALETTE_SYSTEM_PROMPT
  });
  const pal = paletteFromReply(raw, prompt);
  if (o.save === false) return { palette: pal, raw: raw };
  const r = saveTheme(root, pal);
  if (r.error) throw new Error(r.error);
  return { theme: r.theme, raw: raw };
}

module.exports = {
  THEME_VARS, REQUIRED_VARS, BASES, BASE_DEFAULTS,
  PALETTE_SYSTEM_PROMPT, normalizeHex, validateTheme, slugify,
  themesDir, loadTheme, listThemes, saveTheme, deleteTheme, catalog,
  parsePaletteReply, paletteFromReply, generatePalette
};
