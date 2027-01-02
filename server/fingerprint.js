'use strict';
// ============================================================
// OpenTranslator — fingerprint записей кэша переводов (0.92).
// Кэш trs хранит переводы по оригиналу; при смене языка/текста
// (или ручной правке) старая запись должна считаться устаревшей.
//   CACHE_VERSION = 2
//   fp = sha1(String(text) + '\0' + (from||'') + '\0' + (to||''))
// Записи без v:2/fp — legacy (кэш версий до 0.92).
// ============================================================
const crypto = require('crypto');

const CACHE_VERSION = 2;

function sha1(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex');
}

// Нормализация: текст — String(text), языки — from||'' и to||''.
// Разделитель '\u0000' не встречается в кодах языков и разделяет поля.
function textFingerprint(text, from, to) {
  return sha1([String(text), String(from || ''), String(to || '')].join('\u0000'));
}

// fp для записи: исходный текст берём из entry.text / entry.src / entry.key
// (или сама entry — строка); языки — аргументы, иначе из записи.
function entryFingerprint(entry, from, to) {
  if (typeof entry === 'string') return textFingerprint(entry, from, to);
  const e = entry && typeof entry === 'object' ? entry : {};
  const text = e.text != null ? e.text
    : e.src != null ? e.src
      : e.orig != null ? e.orig
        : e.key != null ? e.key : '';
  const f = from === undefined ? (e.from || '') : from;
  const t = to === undefined ? (e.to || '') : to;
  return textFingerprint(text, f, t);
}

// Та же нормализация пути, что у ключа файла кэша в trs.js
// (регистр и формат слэшей не важны).
function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

function gameFingerprint(exe) {
  return sha1(normExe(exe));
}

// Legacy — запись без v:2/fp (кэш до 0.92, ручная правка, битое значение).
function isLegacyEntry(entry) {
  return !(entry && typeof entry === 'object' && !Array.isArray(entry) &&
    entry.v === CACHE_VERSION && typeof entry.fp === 'string' && entry.fp.length > 0);
}

// Свежесть: v2 + fp совпадает с отпечатком текста и языков.
// Без text/from/to (один аргумент) — только структурная проверка v2+fp.
function isFreshEntry(entry, text, from, to) {
  if (isLegacyEntry(entry)) return false;
  if (text === undefined && from === undefined && to === undefined) return true;
  const src = text !== undefined ? text
    : entry.text != null ? entry.text
      : entry.src != null ? entry.src : '';
  const f = from === undefined ? entry.from : from;
  const t = to === undefined ? entry.to : to;
  return entry.fp === textFingerprint(src, f, t);
}

module.exports = {
  CACHE_VERSION,
  textFingerprint,
  entryFingerprint,
  gameFingerprint,
  isLegacyEntry,
  isFreshEntry
};
