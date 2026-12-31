'use strict';
// ============================================================
// OpenTranslator — фоны/параллакс игрового окна.
// Аналог bgSetting/bgBlur/parallax* у оригинала: настройки лежат
// в config.background, картинки — в data/backgrounds/ (upload по
// образцу обложек : data URL из браузера -> файл).
// При запуске игры сервер отдаёт их хуку через env:
//   OT_BG_CONFIG — JSON {enabled, color, gradient, blur, opacity,
//                     parallax, parallaxStrength, image, imageUrl};
//   OT_BG_IMAGE  — URL картинки (http://127.0.0.1:<порт>/api/
//                     backgrounds/file?name=... или data URL).
// MV/MZ-хук рисует CSS-слои под канвасом игры (hooks/mv/ot_hook.js).
// ============================================================
const fs = require('fs');
const path = require('path');

// Дефолты — ровно как в config.js (единый контракт для API/UI/хука).
const BG_DEFAULTS = {
  enabled: false,
  image: '',              // имя файла в data/backgrounds/ (или data URL/http URL)
  color: '#0b0d12',
  gradient: '',           // CSS-градиент, например linear-gradient(...)
  blur: 0,                // 0..40 px — размытие слоя картинки
  opacity: 60,            // 0..100 % — прозрачность фона
  parallax: true,         // сдвиг слоя по mousemove
  parallaxStrength: 12    // 0..80 px — амплитуда сдвига
};

const BG_DIR = 'backgrounds';
const MAX_BG_BYTES = 2.5 * 1024 * 1024;
// Потолок строки, уходящей в env процесса игры (Windows: блок env ~32K).
const MAX_ENV_URL = 16000;

const IMG_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif'
};
const EXT_BY_MIME = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif'
};
const COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
// CSS-градиенты без url()/кавычек/скобок-инъекций: только функции
// linear-/radial-/conic-gradient с безопасными символами.
const GRADIENT_RE = /^(?:(?:linear|radial|conic)-gradient\([#a-z0-9%.,\s()+-]*\)\s*,?\s*)+$/i;

// Magic-bytes -> MIME (картинки без расширения / проверка upload).
function sniffMime(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 4 && buf.slice(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

function clampInt(v, min, max, dflt) {
  const n = parseInt(v, 10);
  if (!isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}

function normalizeColor(v) {
  const s = String(v == null ? '' : v).trim();
  return COLOR_RE.test(s) ? s : BG_DEFAULTS.color;
}

function normalizeGradient(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.length > 600) return '';
  return GRADIENT_RE.test(s) ? s : '';
}

// Безопасное имя файла фона: только basename, без .. и управляющих символов
// (кириллица в имени разрешена — игры/юзеры её используют).
function safeName(name) {
  let s = path.basename(String(name == null ? '' : name).replace(/\\/g, '/'));
  s = s.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').trim();
  if (s.length > 120) s = s.slice(0, 120);
  if (!s || s === '.' || s === '..') return '';
  return s;
}

function normalizeImage(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (/^data:image\//i.test(s)) return s.length <= 4 * 1024 * 1024 ? s : '';
  if (/^https?:\/\//i.test(s)) return s.length <= 2048 ? s : '';
  return safeName(s);
}

// Полная нормализация конфига фона (лампинг чисел, валидация цвета/градиента).
function normalizeBackground(cfg) {
  const c = (cfg && typeof cfg === 'object') ? cfg : {};
  return {
    enabled: !!c.enabled,
    image: normalizeImage(c.image),
    color: normalizeColor(c.color),
    gradient: normalizeGradient(c.gradient),
    blur: clampInt(c.blur, 0, 40, BG_DEFAULTS.blur),
    opacity: clampInt(c.opacity, 0, 100, BG_DEFAULTS.opacity),
    parallax: c.parallax === undefined ? BG_DEFAULTS.parallax : !!c.parallax,
    parallaxStrength: clampInt(c.parallaxStrength, 0, 80, BG_DEFAULTS.parallaxStrength)
  };
}

// Конфиг из Config-инстанса (config.get('background')), обёртки {background:...}
// или готового объекта настроек фона.
function resolveBackgroundConfig(configOrBg) {
  let raw = configOrBg;
  if (configOrBg && typeof configOrBg.get === 'function') {
    raw = configOrBg.get('background');
  } else if (configOrBg && typeof configOrBg === 'object' &&
             configOrBg.background && typeof configOrBg.background === 'object') {
    raw = configOrBg.background;
  }
  return normalizeBackground(raw);
}

function bgDirOf(root) {
  return path.join(root || path.join(__dirname, '..'), 'data', BG_DIR);
}

function fileExistsInBgDir(root, name) {
  const safe = safeName(name);
  if (!safe) return false;
  try {
    const dir = bgDirOf(root);
    const full = path.join(dir, safe);
    if (!full.startsWith(dir)) return false;
    const st = fs.statSync(full);
    return st.isFile();
  } catch (e) { return false; }
}

// URL картинки для хука: имя из data/backgrounds/ -> http-эндпоинт сервера;
// data URL / http URL — как есть (с потолком длины для env).
function resolveImageUrl(bg, root, port) {
  const image = String((bg && bg.image) || '');
  if (!image) return '';
  if (/^data:image\//i.test(image)) return image.length <= MAX_ENV_URL ? image : '';
  if (/^https?:\/\//i.test(image)) return image.length <= MAX_ENV_URL ? image : '';
  if (!fileExistsInBgDir(root, image)) return '';
  const p = port || 37883;
  return 'http://127.0.0.1:' + p + '/api/backgrounds/file?name=' + encodeURIComponent(image);
}

// env-объект для spawn игры: { OT_BG_CONFIG, OT_BG_IMAGE }.
// JSON намеренно лёгкий: сырой data URL в него не дублируется (только imageUrl).
function backgroundEnv(configOrBg, root, port) {
  const bg = resolveBackgroundConfig(configOrBg);
  const imageUrl = resolveImageUrl(bg, root, port);
  const payload = {
    enabled: bg.enabled,
    color: bg.color,
    gradient: bg.gradient,
    blur: bg.blur,
    opacity: bg.opacity,
    parallax: bg.parallax,
    parallaxStrength: bg.parallaxStrength,
    image: /^data:/i.test(bg.image) ? '' : bg.image,
    imageUrl: imageUrl
  };
  return {
    OT_BG_CONFIG: JSON.stringify(payload),
    OT_BG_IMAGE: imageUrl
  };
}

// Каталог data/backgrounds/ -> [{ name, size, mime, url }].
function listBackgrounds(root) {
  const dir = bgDirOf(root);
  let files = [];
  try { files = fs.readdirSync(dir); } catch (e) { files = []; }
  const out = [];
  for (const f of files.sort()) {
    const ext = path.extname(f).toLowerCase();
    const mime = IMG_MIME[ext];
    if (!mime) continue;
    try {
      const st = fs.statSync(path.join(dir, f));
      if (!st.isFile()) continue;
      out.push({
        name: f,
        size: st.size,
        mime: mime,
        url: '/api/backgrounds/file?name=' + encodeURIComponent(f)
      });
    } catch (e) { /* файл исчез — пропускаем */ }
  }
  return out;
}

// Байты фона по имени: { buf, mime, name } или null (нет файла/не картинка).
function readBackground(root, name) {
  const safe = safeName(name);
  if (!safe) return null;
  const dir = bgDirOf(root);
  const full = path.join(dir, safe);
  if (!full.startsWith(dir)) return null;
  let buf;
  try {
    const st = fs.statSync(full);
    if (!st.isFile() || st.size > MAX_BG_BYTES) return null;
    buf = fs.readFileSync(full);
  } catch (e) { return null; }
  const mime = IMG_MIME[path.extname(full).toLowerCase()] || sniffMime(buf);
  if (!mime) return null;
  return { buf: buf, mime: mime, name: safe };
}

// Upload фона: { name, data } где data — data URL или base64.
// Проверяем magic-bytes (как обложки: только настоящие картинки),
// пишем в data/backgrounds/<safe-name>, расширение добиваем по MIME.
function saveBackgroundUpload(root, name, data) {
  const raw = String(data == null ? '' : data);
  let b64 = raw;
  let mimeHint = '';
  const m = /^data:([^;,]+)?(?:;[^,]*)?;base64,([\s\S]+)$/i.exec(raw);
  if (m) { mimeHint = String(m[1] || '').toLowerCase(); b64 = m[2]; }
  let buf;
  try { buf = Buffer.from(b64, 'base64'); } catch (e) { buf = null; }
  if (!buf || !buf.length) return { error: 'пустые данные изображения' };
  if (buf.length > MAX_BG_BYTES) return { error: 'файл больше 2.5 МБ' };
  const sniffed = sniffMime(buf);
  const mime = sniffed || (IMG_MIME[path.extname(safeName(name)).toLowerCase()] ? mimeHint : '');
  if (!sniffed) return { error: 'не изображение (поддерживаются png/jpg/gif/webp)' };
  let safe = safeName(name) || 'background';
  if (!IMG_MIME[path.extname(safe).toLowerCase()]) {
    safe += EXT_BY_MIME[sniffed] || '.png';
  }
  const dir = bgDirOf(root);
  fs.mkdirSync(dir, { recursive: true });
  const full = path.join(dir, safe);
  fs.writeFileSync(full, buf);
  return {
    ok: true,
    name: safe,
    size: buf.length,
    mime: sniffed,
    url: '/api/backgrounds/file?name=' + encodeURIComponent(safe)
  };
}

// Удаление фона из data/backgrounds/ (UI-кнопка «убрать»).
function removeBackground(root, name) {
  const safe = safeName(name);
  if (!safe) return false;
  const dir = bgDirOf(root);
  const full = path.join(dir, safe);
  if (!full.startsWith(dir)) return false;
  try { fs.unlinkSync(full); return true; } catch (e) { return false; }
}

module.exports = {
  BG_DEFAULTS, BG_DIR, MAX_BG_BYTES, MAX_ENV_URL, IMG_MIME,
  sniffMime, safeName, normalizeBackground, resolveBackgroundConfig,
  resolveImageUrl, backgroundEnv, listBackgrounds, readBackground,
  saveBackgroundUpload, removeBackground
};
