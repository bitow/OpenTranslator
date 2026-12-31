'use strict';
// ============================================================
// OpenTranslator — оверлей-«плашка».
// Хранилище ПОСЛЕДНЕЙ переведённой строки: игловые хуки пушат её
// через POST /api/overlay/push (env-флаг OT_OVERLAY=1),
// оверлей-окно public/overlay.html опрашивает GET /api/overlay/last.
//
// Состояние (последняя строка + видимость) по возможности сохраняется
// на диск (data/overlay.json, атомарная запись) — после перезапуска
// сервера плашка помнит последний текст и режим видимости. Без file
// (юнит-тесты) работает только в памяти.
// Стратегия и варианты (browser-overlay vs DXGI/OCR) —
// hooks/overlay/README.md.
// ============================================================
const fs = require('fs');
const path = require('path');

const MAX_TEXT = 8192;

// 0.86: проверка геометрии окна оверлея: целые x/y/w/h; x/y в −10000..10000
// (0.87/T-04: отрицательные координаты — монитор левее/выше основного; см. overlay.html
// curGeo), w 240..3840, h 80..2160. Мусор/частичные поля → null (позиция по умолчанию).
function sanitizeGeo(g) {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return null;
  const n = (v, min, max) => {
    // : null/''/boolean — «не задано», а не 0 (Number(null)===0 раньше давал x:0).
    if (v == null || v === '' || typeof v === 'boolean') return null;
    const x = Math.floor(Number(v));
    if (!isFinite(x)) return null;
    if (x < min || x > max) return null;
    return x;
  };
  const w = n(g.w, 240, 3840);
  const h = n(g.h, 80, 2160);
  const x = n(g.x, -10000, 10000);
  const y = n(g.y, -10000, 10000);
  if (w == null || h == null || x == null || y == null) return null;
  return { x: x, y: y, w: w, h: h };
}

class OverlayStore {
  constructor(file) {
    this.file = file || null;
    this.last = null; // { text, t, gameExe } | null
    this.count = 0;   // сколько строк принято (диагностика)
    // : видимость плашки (действие маппера overlay-toggle).
    // get() не меняем — старые проверки deepStrictEqual {text,t,gameExe}
    // остаются в силе; состояние отдаёт отдельный /api/overlay/state.
    this.visible = true;
    // 0.86: геометрия окна-плашки (x, y, w, h в пикселях экрана). Хранится
    // в том же data/overlay.json — старые файлы без geo читаются как раньше.
    this.geo = null;
    if (this.file) this._load();
  }

  _load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!d || typeof d !== 'object' || Array.isArray(d)) return;
      if (typeof d.visible === 'boolean') this.visible = d.visible;
      if (d.last && typeof d.last === 'object' && typeof d.last.text === 'string' && d.last.text) {
        this.last = {
          text: d.last.text.slice(0, MAX_TEXT),
          t: Number(d.last.t) || Date.now(),
          gameExe: String(d.last.gameExe || '')
        };
      }
      const g = sanitizeGeo(d.geo);
      if (g) this.geo = g;
    } catch (e) { /* файла нет/битый — начинаем с чистого состояния */ }
  }

  _save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.' + process.pid + '.tmp';
      const doc = { visible: this.visible, last: this.last };
      if (this.geo) doc.geo = this.geo;
      fs.writeFileSync(tmp, JSON.stringify(doc), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) { /* запись состояния не должна ломать оверлей */ }
  }

  // 0.86: геометрия окна оверлея (для восстановления позиции/размера).
  getGeo() { return this.geo ? Object.assign({}, this.geo) : null; }

  setGeo(g) {
    const v = sanitizeGeo(g);
    if (!v) return null;
    this.geo = v;
    this._save();
    return this.getGeo();
  }

  // Показать/скрыть плашку. Возвращает новое состояние видимости.
  toggle() {
    this.visible = !this.visible;
    this._save();
    return this.visible;
  }

  setVisible(v) {
    this.visible = !!v;
    this._save();
    return this.visible;
  }

  // Записать последнюю строку. Пустая/не-строка — игнор (false).
  push(text, gameExe) {
    let s = String(text == null ? '' : text);
    if (!s) return false;
    if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT);
    this.last = { text: s, t: Date.now(), gameExe: String(gameExe || '') };
    this.count++;
    this._save();
    return true;
  }

  // Снимок последней строки для опроса оверлея.
  // Пока ничего не пушали — { text: null, t: 0, gameExe: '' }.
  get() {
    return this.last
      ? { text: this.last.text, t: this.last.t, gameExe: this.last.gameExe }
      : { text: null, t: 0, gameExe: '' };
  }

  // Сброс (например, при закрытии сессии перевода).
  clear() {
    this.last = null;
    this._save();
    return this;
  }
}

module.exports = { OverlayStore, MAX_TEXT, sanitizeGeo };
