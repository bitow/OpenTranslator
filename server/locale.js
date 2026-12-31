'use strict';
// ============================================================
// OpenTranslator — эмуляция локали.
// Игры с JA-only локалью часто проверяют локаль: region-гейты,
// locale-проверки в плагинах, системная кодировка. Оригинал решал
// это LocaleEmulator/mini_chcp (подмена системной кодовой страницы
// CP932). Здесь — то же, но через env процесса игры, per-engine:
//
//   MV/MZ (страница NW.js):  OT_FORCE_LOCALE=ja — JS-хук
//     (hooks/mv/ot_hook.js) до загрузки main.js подменяет
//     navigator.language и location.search, поэтому плагины и
//     region-гейты видят японскую локаль;
//   RGSS/mkxp:               тот же флаг + LANG=ja_JP.UTF-8 в env
//     процесса mkxp-z (Ruby/mkxp-z берут кодировку из LANG; хук
//     hooks/rgss/ot_hook.rb читает флаг и логирует его);
//   Ren'Py:                  не нужен — перевод идёт через
//     renpy.exports.say независимо от локали.
//
// Ноль зависимостей: env мёржится в spawn-env launchGame.
// Аргументы командной строки этим движкам не нужны (ни udev,
// ни --lang у них нет) — всё через env.
// ============================================================

// Env-частки на локаль (помимо самого флага OT_FORCE_LOCALE).
const LOCALE_ENV = {
  ja: { LANG: 'ja_JP.UTF-8' }
};

// Движки, которые понимают флаг: mv/mz — JS-хук подменяет
// navigator.language; rgss — Ruby-хук + LANG для mkxp-z.
// Остальные (renpy, nw, unity, krkr...) получают пустой env.
const LOCALE_ENGINES = { mv: true, mz: true, rgss: true };

// Env для спавна процесса игры: { OT_FORCE_LOCALE, LANG, ... }.
// engine — 'mv' | 'mz' | 'rgss' | '' (не определён);
// locale — 'ja' (пока единственная) или '' (выключено).
function localeEnvFor(engine, locale) {
  const out = {};
  if (!locale || !LOCALE_ENGINES[engine]) return out;
  out.OT_FORCE_LOCALE = String(locale);
  const extra = LOCALE_ENV[String(locale).toLowerCase()];
  if (extra) Object.assign(out, extra);
  return out;
}

// Какую локаль форсировать при запуске: per-game override forceLocale
// в записи библиотеки ('ja' = форсировать, '' = выключить для игры)
// приоритетнее глобального config.forceLocaleJa (DEFAULTS: true).
function resolveLocale(gameRec, config) {
  if (gameRec && gameRec.forceLocale !== undefined && gameRec.forceLocale !== null) {
    return String(gameRec.forceLocale || '');
  }
  return config && config.get('forceLocaleJa') ? 'ja' : '';
}

// Готовый env для launchGame по типу движка + записи библиотеки + конфигу.
function localeEnvForGame(engineKind, gameRec, config) {
  return localeEnvFor(engineKind, resolveLocale(gameRec, config));
}

module.exports = { localeEnvFor, resolveLocale, localeEnvForGame, LOCALE_ENGINES, LOCALE_ENV };