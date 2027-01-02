'use strict';
// ============================================================
// OpenTranslator — настройки приложения.
// Аналог Tool/fakeLocalStorage.json у оригинала, но простой:
// один JSON-файл data/config.json, читается и пишется целиком.
// ============================================================
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  port: 37883,              // порт моста «игра <-> программа» (как у оригинала)
  uiLang: 'ru',
  fromLang: 'ja',           // язык оригинала по умолчанию
  toLang: 'ru',             // язык перевода по умолчанию (у оригинала lastTo=7=ru)
  engine: 'google',         // активный движок: google | openai
  fallbackEngine: '',       // : резервный движок при недоступности основного ('' = нет)
  forceLocaleJa: true,      // : форсировать JA-локаль для MV/MZ и RGSS
                            // (env OT_FORCE_LOCALE + LANG); per-game override —
                            // forceLocale в записи библиотеки ('' = выключить)
  autoOpenBrowser: true,
  // 0.92: тайм-аут AI-помощника, мс. Локальная модель может грузиться
  // минуту и дольше — прежние 25–60 с давали ложный тайм-аут.
  aiTimeoutMs: 300000,
  // 0.87: автоперевод всего текста игры при запуске через приложение
  // (фоновая задача server/autotr.js; незавершённый перевод продолжается
  // при следующем запуске). autoTranslateMaxStrings — потолок строк.
  autoTranslateOnLaunch: true,
  autoTranslateMaxStrings: 60000,
  // Спрашивать подтверждение при удалении игры из библиотеки (UI).
  confirmDelete: true,
  // : как открывать интерфейс — 'window' (отдельное окно
  // приложения: Edge/Chrome --app, без вкладок и адресной строки)
  // или 'browser' (обычная вкладка системного браузера).
  uiMode: 'window',
  // 0.93 (SEC-07): Developer Mode — явное включение произвольного JS
  // (Eval Bridge /api/mv/eval). По умолчанию выключен; включается только
  // пользователем в UI и пишется в data/config.json.
  devMode: false,
  // Тема UI: mode — тёмная/светлая, accent — палитра акцента.
  // Сохраняется через POST /api/config (mergePatch) в data/config.json.
  theme: {
    mode: 'dark',           // dark | light
    accent: 'indigo',       // indigo | teal | green | violet | amber | rose
    custom: ''              // : id пользовательской темы из data/themes/ ('' = штатная)
  },
  // : настройки оверлея-«плашки» (public/overlay.html читает их
  // через GET /api/overlay/settings и применяет на лету).
  overlay: {
    position: 'bottom',     // bottom | center | top — где показывать плашку
    opacity: 82,            // 0..100 — прозрачность тёмной подложки плашки
    fontSize: 16            // px — размер шрифта переведённой строки
  },
  // : шрифт игры — семейство (имя .ttf из data/fonts, '' = дефолтный
  // Unifont Smooth) и масштаб размера в процентах (50..200). Шов per-engine
  // при запуске: MV/MZ — env OT_FONT_SCALE (хук масштабирует
  // Bitmap.prototype.fontSize) + доп. @font-face в gamefont.css; RGSS —
  // fontScale в mkxp.json; Ren'Py — _OT_FONT_SCALE в ot_font.rpy
  // (масштаб size всех стилей поздним init-блоком). Per-game override —
  // поля fontFamily/fontScale в записи библиотеки (resolveFontConfig).
  font: {
    fontFamily: '',
    fontScale: 100
  },
  //  (6b): фоны/параллакс игрового окна. CSS-слои под канвасом
  // игры (MV/MZ-хук): цвет/градиент/картинка из data/backgrounds/, blur
  // (0..40 px), opacity (0..100 %), параллакс по mousemove (strength px).
  // Сервер отдаёт настройки хуку через env OT_BG_CONFIG + OT_BG_IMAGE.
  background: {
    enabled: false,
    image: '',
    color: '#0b0d12',
    gradient: '',
    blur: 0,
    opacity: 60,
    parallax: true,
    parallaxStrength: 12
  },
  // Масштаб интерфейса (80..150 %): UI применяет CSS zoom к <html>.
  uiZoom: 100,
  // Доп. папки поиска .exe (drag&drop locate): список абсолютных путей.
  libraryRoots: [],
  engines: {
    google: {
      enabled: true,
      // Бесплатный публичный endpoint (client=gtx), ключ не нужен.
      url: 'https://translate.googleapis.com/translate_a/single'
    },
    openai: {
      enabled: true,
      // Любой OpenAI-совместимый сервер: локальная Strata, LM Studio и т.п.
      url: 'http://127.0.0.1:8090/v1',
      apiKey: '',
      model: ''             // пусто = спросить /models и взять первую модель
    }
  }
};

// Ключи, через которые JSON/патч мог бы испортить прототип объекта.
// Set, а не объектный литерал: `{ __proto__: true }` не создаёт own-свойство.
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function deepMerge(base, over) {
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  if (!over || typeof over !== 'object') return out;
  for (const k of Object.keys(over)) {
    if (UNSAFE_KEYS.has(k)) continue;
    const v = over[k];
    // Ветку настроек (theme, engines…) нельзя заменить на null/строку/массив:
    // после этого config.get('engines.openai.url') и форма настроек ломаются.
    const baseIsBranch = base && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]);
    if (baseIsBranch && (v === null || typeof v !== 'object' || Array.isArray(v))) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && base[k] !== null && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function getDot(obj, dotPath) {
  return String(dotPath).split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}

function setDot(obj, dotPath, value) {
  const keys = String(dotPath).split('.');
  let cur = obj;
  for (let i = 0; i < keys.length; i++) {
    if (UNSAFE_KEYS.has(keys[i])) return; // защита от pollution
    if (i === keys.length - 1) { cur[keys[i]] = value; return; }
    if (cur[keys[i]] == null || typeof cur[keys[i]] !== 'object') cur[keys[i]] = {};
    cur = cur[keys[i]];
  }
}

class Config {
  constructor(file) {
    this.file = file;
    this.data = JSON.parse(JSON.stringify(DEFAULTS));
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      // В файле обязан лежать объект; null/массив/строка — битый конфиг.
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        // Мержим на глубокую копию DEFAULTS: иначе незатронутые ветки
        // (theme/font/engines…) делят объекты с DEFAULTS, и config.set()
        // мутирует дефолты для всех новых Config-инстансов.
        this.data = deepMerge(JSON.parse(JSON.stringify(DEFAULTS)), parsed);
      } else {
        this.data = JSON.parse(JSON.stringify(DEFAULTS));
      }
    } catch (e) {
      // файла нет или он битый — работаем на дефолтах
      if (e.code !== 'ENOENT') { try { fs.copyFileSync(this.file, this.file + '.corrupt'); } catch (e2) { /* noop */ } }
      this.data = JSON.parse(JSON.stringify(DEFAULTS));
    }
    return this;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // Атомарная запись (tmp + rename): читатель не увидит полузаписанный JSON.
    const tmp = this.file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return this;
  }

  get(dotPath) {
    return getDot(this.data, dotPath);
  }

  set(dotPath, value, saveIt) {
    setDot(this.data, dotPath, value);
    if (saveIt !== false) this.save();
    return this;
  }

  // Слить частичный патч (из POST /api/config) и сохранить.
  mergePatch(patch) {
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      this.data = deepMerge(this.data, patch);
    }
    this.save();
    return this;
  }
}

module.exports = { Config, DEFAULTS, deepMerge };