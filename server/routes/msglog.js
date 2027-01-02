'use strict';
// ============================================================
// OpenTranslator 0.92 — независимый маршрут лога сообщений игры.
//   GET  /api/msglog?gameExe=&limit=&since=&search=&cursor=
//   GET  /api/msglog/stats?gameExe=
//   GET  /api/msglog/context?gameExe=&id=  (или text=)
//   POST /api/msglog/clear {gameExe, confirm:true}
// Записи добавляются сервером автоматически при каждом переводе строки
// игры (POST /api/game/translate): оригинал + перевод.
// ============================================================
module.exports = function createMsglogRoutes(ctx) {
  const { readBody, sendJson } = ctx;
  return async function handle(req, res, p, u) {
    if (!p.startsWith('/api/msglog')) return false;
    const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
    if (p === '/api/msglog' && req.method === 'GET') {
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      const limit = Math.max(1, Math.min(1000, parseInt(u.searchParams.get('limit'), 10) || 200));
      const since = u.searchParams.get('since');
      const cursor = u.searchParams.get('cursor') || '';
      const search = u.searchParams.get('search') || '';
      try {
        const r = ctx.msgLog.list(exe, {
          limit: limit,
          since: since ? Number(since) : undefined,
          cursor: cursor || undefined,
          search: search || undefined
        });
        return sendJson(res, 200, r), true;
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/msglog/stats' && req.method === 'GET') {
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      try { return sendJson(res, 200, Object.assign({ ok: true }, ctx.msgLog.stats(exe))), true; }
      catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/msglog/context' && req.method === 'GET') {
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      const id = u.searchParams.get('id') || '';
      const text = u.searchParams.get('text') || '';
      let entry = null;
      if (id) {
        try { entry = ctx.msgLog.get(exe, id); } catch (e) { entry = null; }
        if (!entry) return sendJson(res, 404, { ok: false, error: 'запись не найдена' }), true;
      } else if (text) {
        entry = { src: text, dst: '', mapId: null, eventId: null, page: null, cmdIndex: null };
      } else return sendJson(res, 400, { ok: false, error: 'нужен id или text' }), true;
      try {
        const c = await ctx.eventCtx.messageContext(exe, entry);
        return sendJson(res, 200, { ok: true, gameExe: exe, id: id || null, entry: entry, context: c }), true;
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/msglog/clear' && req.method === 'POST') {
      const b = await readBody(req, 64 * 1024, { strict: true });
      const gexe = String(b.gameExe || b.exe || '');
      if (!gexe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      if (b.confirm !== true) return sendJson(res, 200, { ok: false, status: 'confirm_required', error: 'нужно подтверждение (confirm:true)' }), true;
      try { return sendJson(res, 200, ctx.msgLog.clear(gexe)), true; }
      catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    return false;
  };
};
