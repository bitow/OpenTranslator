'use strict';
// ============================================================
// OpenTranslator 0.92 — сборка независимых модульных маршрутов сервера.
// Каждый домен (кэш/совместимость/сохранения/лог/события/карты) — свой
// файл в server/routes/; index.js только подключает их до основного
// обработчика. Сюда же можно добавлять новые домены без роста index.js.
// ============================================================
const trsRoutes = require('./trs');
const compatRoutes = require('./compat');
const savesRoutes = require('./saves');
const msglogRoutes = require('./msglog');
const eventsRoutes = require('./events');
const mapsRoutes = require('./mapeditor');

function createRoutes(ctx) {
  const handlers = [
    trsRoutes(ctx), compatRoutes(ctx), savesRoutes(ctx),
    msglogRoutes(ctx), eventsRoutes(ctx), mapsRoutes(ctx)
  ];
  return async function handle(req, res, p, u) {
    for (let i = 0; i < handlers.length; i++) {
      let handled = false;
      try { handled = await handlers[i](req, res, p, u); }
      catch (e) {
        // Ошибка модульного маршрута не должна валить сервер.
        if (!res.headersSent) ctx.sendJson(res, 500, { ok: false, error: String(e && e.message || e) });
        else { try { res.end(); } catch (e2) { /* noop */ } }
        return true;
      }
      if (handled === true) return true;
    }
    return false;
  };
}

module.exports = { createRoutes };
