'use strict';
// ============================================================
// OpenTranslator — оверлей-«плашка».
// Хранилище ПОСЛЕДНЕЙ переведённой строки: игловые хуки пушат её
// через POST /api/overlay/push (env-флаг OT_OVERLAY=***
// оверлей-окно public/overlay.html опрашивает GET /api/overlay/last.
//
// В памяти, ноль зависимостей: строка одна (последняя), гонки не
// важны — overwrite атомарен в node (однопоточный event loop).
// Стратегия и варианты (browser-overlay vs DXGI/OCR) —
// hooks/overlay/README.md.
// ============================================================

class OverlayStore {
  constructor() {
    this.last = null; // { text, t, gameExe } | null
    this.count = 0;   // сколько строк принято (диагностика)
    // : видимость плашки (действие маппера overlay-toggle).
    // get() не меняем — старые проверки deepStrictEqual {text,t,gameExe}
    // остаются в силе; состояние отдаёт отдельный /api/overlay/state.
    this.visible = true;
  }

  // Показать/скрыть плашку. Возвращает новое состояние видимости.
  toggle() {
    this.visible = !this.visible;
    return this.visible;
  }

  setVisible(v) {
    this.visible = !!v;
    return this.visible;
  }

  // Записать последнюю строку. Пустая/не-строка — игнор (false).
  push(text, gameExe) {
    const s = String(text == null ? '' : text);
    if (!s) return false;
    this.last = { text: s, t: Date.now(), gameExe: String(gameExe || '') };
    this.count++;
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
    return this;
  }
}

module.exports = { OverlayStore };