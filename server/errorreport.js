'use strict';
// ============================================================
// OpenTranslator — мастер отчётов об ошибках.
// Аналог errorReport* (308 ключей) у оригинала: форма «Сообщить об
// ошибке» (тип/игра/описание/строки сессии) → компиляция промпта для
// AI-ассистента → POST /api/ai/ask (клиент) → сохранение отчёта в
// data/error-reports/<ts>.json. Здесь — чистые функции компиляции
// промпта и записи отчёта; роуты — в server/index.js.
// ============================================================
const fs = require('fs');
const path = require('path');

// Типы ошибок (значение select → человекочитаемое имя в промпте).
const TYPES = {
  translation: 'перевод (текст/мост хука)',
  hook: 'хук (инъекция движка/подмена)',
  crash: 'краш (вылет игры/ошибка рендера)',
  font: 'шрифт (кириллица/размер/подмена)'
};

// Скомпилировать промпт для AI-ассистента из полей формы.
// f: { type, gameExe, gameName, description, sessionLines } — sessionLines
// ([] если чекбокс не включён или сессия пуста): [{text, translated,
// engine, cached}] — хвост лога сессии перевода (новые сверху).
function compilePrompt(f) {
  const o = f || {};
  const type = TYPES[o.type] ? o.type : 'other';
  const L = [];
  L.push('Ты — ассистент OpenTranslator: открытого переводчика визуальных новелл');
  L.push('(движки: RPG Maker MV/MZ, RGSS через mkxp-z, Ren\'Py, Unity, Godot, Wolf RPG, krkrz).');
  L.push('Пользователь сообщил об ошибке в работе программы. Проведи анализ и предложи решение.');
  L.push('');
  L.push('Тип ошибки: ' + (type === 'other' ? String(o.type || 'другое') : TYPES[type]) + '.');
  const game = [o.gameName, o.gameExe].filter(Boolean).join(' — ');
  if (game) L.push('Игра: ' + game + '.');
  L.push('Описание пользователя: ' + String(o.description || '').trim());
  if (o.hasShot) L.push('К отчёту приложен скриншот экрана (сохранён рядом с отчётом).');
  const lines = Array.isArray(o.sessionLines) ? o.sessionLines.slice(0, 12) : [];
  if (lines.length) {
    L.push('');
    L.push('Последние строки сессии перевода (оригинал -> перевод):');
    for (const e of lines) {
      const tag = [e && e.engine, e && e.cached ? 'кэш' : null].filter(Boolean).join(', ');
      L.push('- «' + String((e && e.text) || '') + '» -> «' + String((e && e.translated) || '') + '»' + (tag ? ' [' + tag + ']' : ''));
    }
  }
  L.push('');
  L.push('Ответь кратко: вероятная причина и конкретные шаги исправления (какие файлы/настройки/хуки проверить).');
  return L.join('\n');
}

// Разобрать data-URL картинки-скриншота: {buf, ext} или null.
const SHOT_MAX = 8 * 1024 * 1024;
function parseShot(dataUrl) {
  const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) return null;
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch (e) { return null; }
  if (!buf.length || buf.length > SHOT_MAX) return null;
  return { buf: buf, ext: m[1] === 'jpeg' || m[1] === 'jpg' ? '.jpg' : '.' + m[1] };
}

// Сохранить отчёт в dir как <ts>.json (ts — Date.now()). Если в rec есть
// shotDataUrl (data:image/...;base64,...) — рядом пишется <ts>.png|jpg|webp,
// а в JSON попадает имя файла (поле shot). Возвращает путь к JSON или null.
function saveReport(dir, rec) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const ts = Date.now();
    const r = Object.assign({}, rec || {});
    let shotName = '';
    if (r.shotDataUrl) {
      const sh = parseShot(r.shotDataUrl);
      delete r.shotDataUrl;
      if (sh) {
        shotName = ts + sh.ext;
        fs.writeFileSync(path.join(dir, shotName), sh.buf);
      }
    }
    const file = path.join(dir, ts + '.json');
    const body = Object.assign({ ts: ts, iso: new Date(ts).toISOString(), shot: shotName }, r);
    fs.writeFileSync(file, JSON.stringify(body, null, 2), 'utf8');
    return file;
  } catch (e) {
    return null;
  }
}

module.exports = { TYPES, compilePrompt, saveReport, parseShot };