'use strict';
// ============================================================
// OpenTranslator 0.92 — независимый маршрут кода/контекста событий.
//   GET /api/events/code?gameExe=&mapId=&eventId=&translate=1
//   GET /api/events/context?gameExe=&mapId=&eventId=
// Первый отдаёт страницы и команды события (расшифровка + перевод из
// кэша/по запросу); второй — варианты страниц, связанные переменные и
// переключатели. Запуск события/переключение — штатные /api/inspector/*,
// /api/cheat/act (с confirm), здесь только чтение.
// ============================================================
module.exports = function createEventsRoutes(ctx) {
  const { sendJson } = ctx;
  return async function handle(req, res, p, u) {
    if (p !== '/api/events/code' && p !== '/api/events/context') return false;
    if (req.method !== 'GET') return false;
    const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
    if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
    const mapId = parseInt(u.searchParams.get('mapId'), 10) || 0;
    const eventId = parseInt(u.searchParams.get('eventId'), 10) || 0;
    if (!mapId || !eventId) return sendJson(res, 400, { ok: false, error: 'нужны mapId и eventId' }), true;
    try {
      if (p === '/api/events/code') {
        const tr = u.searchParams.get('translate') === '1' || u.searchParams.get('translate') === 'true';
        const r = await ctx.eventCtx.eventCode(exe, mapId, eventId, { translate: tr });
        return sendJson(res, r && r.ok === false ? 200 : 200, r), true;
      }
      const r = await ctx.eventCtx.messageContext(exe, { src: '', mapId: mapId, eventId: eventId });
      return sendJson(res, 200, Object.assign({ ok: true, gameExe: exe, mapId: mapId, eventId: eventId }, r)), true;
    } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
  };
};
