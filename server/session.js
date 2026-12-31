'use strict';
// ============================================================
// OpenTranslator — сессия перевода.
// Аналог панели Translate у оригинала: кнопка «Начать перевод»
// включает сессию, счётчик обращений — аналог «Calling count»,
// лог последних строк — для отладки хуков.
// ============================================================

const MAX_LOG = 200;

class Session {
  constructor() {
    this.active = false;
    this.calling = 0;
    this.startedAt = 0;
    this.log = []; // [{t, text, translated, engine, cached}]
  }

  start() {
    this.active = true;
    this.calling = 0;
    this.startedAt = Date.now();
    this.log = [];
    return this.status();
  }

  stop() {
    this.active = false;
    return this.status();
  }

  // Вызывается мостом на каждый запрос /api/game/translate.
  record(entry) {
    if (!this.active) return;
    this.calling++;
    this.log.push(Object.assign({ t: Date.now() }, entry));
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
  }

  status() {
    return {
      active: this.active,
      calling: this.calling,
      startedAt: this.startedAt,
      logTail: this.log.slice(-20).reverse()
    };
  }
}

module.exports = { Session };