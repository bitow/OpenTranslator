'use strict';
// ============================================================
// OpenTranslator — определение языка исходного текста по письменностям.
// Нужно, чтобы «стартовать» перевод под язык игры: если выборка строк
// говорит об ином языке, чем fromLang в настройках, ставим per-game
// override (record.fromLang), а не ломаем общий дефолт.
// ============================================================

// Доли письменностей в выборке строк -> код языка ('ja','ko','zh','ru','en')
// или null (не удалось). Пороги — доли от всех «значимых» символов.
function detectLangFromSample(strings) {
  let kana = 0, hangul = 0, cyr = 0, han = 0, latin = 0;
  const list = Array.isArray(strings) ? strings : [];
  for (const s of list) {
    const str = String(s || '');
    for (const ch of str) {
      const c = ch.codePointAt(0);
      if (c >= 0x3041 && c <= 0x30ff) kana++;                 // хирагана/катакана
      else if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x1100 && c <= 0x11ff) ||
               (c >= 0x3130 && c <= 0x318f)) hangul++;        // хангыль/джамо
      else if (c >= 0x0400 && c <= 0x04ff) cyr++;             // кириллица
      else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) ||
               (c >= 0xf900 && c <= 0xfaff)) han++;           // иероглифы CJK
      else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) latin++;
    }
  }
  const total = kana + hangul + cyr + han + latin;
  // Кана/хангыль сами по себе достаточны (короткие ja/ko строки).
  if (total < 4) return null;                                  // слишком мало текста
  const frac0 = (n) => n / total;
  if (frac0(kana) > 0.05) return 'ja';                        // порог по доле, не «>=1»
  if (frac0(hangul) > 0.05) return 'ko';
  const frac = (n) => n / total;
  if (frac(cyr) > 0.35) return 'ru';                           // много кириллицы
  if (frac(han) > 0.10 && frac(latin) < 0.10) return 'zh';     // только иероглифы
  if (frac(latin) > 0.5) return 'en';
  return null;
}

module.exports = { detectLangFromSample };
