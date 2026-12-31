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

class OverlayStore {
  constructor(file) {
    this.file = file || null;
    this.last = null; // { text, t, gameExe } | null
    this.count = 0;   // сколько строк принято (диагностика)
    // : видимость плашки (действие маппера overlay-toggle).
    // get() не меняем — старые проверки deepStrictEqual {text,t,gameExe}
    // остаются в силе; состояние отдаёт отдельный /api/overlay/state.
    this.visible = true;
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
    } catch (e) { /* файла нет/битый — начинаем с чистого состояния */ }
  }

  _save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ visible: this.visible, last: this.last }), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) { /* запись состояния не должна ломать оверлей */ }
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

module.exports = { OverlayStore, MAX_TEXT };
