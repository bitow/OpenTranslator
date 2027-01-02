'use strict';
// ============================================================
// OpenTranslator 0.92 — независимый маршрут проверки совместимости:
//   GET /api/compat/readiness          — готовность Node/runtime/хуков;
//   GET /api/compat/check?gameExe=     — разбор одной игры;
//   GET /api/compat/matrix             — матрица по библиотеке;
//   GET /api/harvest/preview?gameExe=  — сколько текста видит сборщик.
// ============================================================
module.exports = function createCompatRoutes(ctx) {
  const { sendJson } = ctx;
  return async function handle(req, res, p, u) {
    if (p === '/api/compat/readiness' && req.method === 'GET') {
      try { return sendJson(res, 200, Object.assign({ ok: true }, ctx.compat.readiness(ctx.root))), true; }
      catch (e) { return sendJson(res, 200, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if ((p === '/api/compat/check' || p === '/api/compat/preflight') && req.method === 'GET') {
      const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      try {
        const r = ctx.compat.checkGame(exe, { root: ctx.root });
        return sendJson(res, 200, r), true;
      } catch (e) { return sendJson(res, 200, { ok: false, status: 'error', error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/compat/matrix' && req.method === 'GET') {
      try {
        let items = [];
        try { items = (ctx.library.list() || []).map(g => ({ exe: g.exe, name: g.name })).filter(g => g.exe); } catch (e) { items = []; }
        const limit = Math.max(1, Math.min(2000, parseInt(u.searchParams.get('limit'), 10) || 500));
        const sub = items.slice(0, limit);
        const r = ctx.compat.checkMatrix(sub, { root: ctx.root, includePaths: false });
        return sendJson(res, 200, Object.assign({ ok: true, libraryTotal: items.length, checked: sub.length }, r)), true;
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/harvest/preview' && req.method === 'GET') {
      const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      try {
        const cap = Math.max(1, Math.min(120000, parseInt(u.searchParams.get('cap'), 10) || 2000));
        const r = ctx.textharvest.harvestText(exe, { maxStrings: cap });
        const limit = Math.max(1, Math.min(200, parseInt(u.searchParams.get('limit'), 10) || 40));
        return sendJson(res, 200, {
          ok: !!r.ok, engine: r.engine, error: r.error || '',
          stats: r.stats || {}, totalReturned: Array.isArray(r.strings) ? r.strings.length : 0,
          sample: Array.isArray(r.strings) ? r.strings.slice(0, limit) : [],
          sources: Array.isArray(r.sources) ? r.sources.slice(0, 50) : []
        }), true;
      } catch (e) { return sendJson(res, 200, { ok: false, error: String(e && e.message || e) }), true; }
    }
    return false;
  };
};
