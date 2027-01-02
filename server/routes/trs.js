'use strict';
// ============================================================
// OpenTranslator 0.92 — независимый маршрут /api/trs/fingerprint* и
// /api/trs/invalidate. Fingerprint хранится в записях кэша (server/trs.js),
// инвалидация устаревших/legacy записей — с бэкапом файла.
// ============================================================
module.exports = function createTrsRoutes(ctx) {
  const { readBody, sendJson } = ctx;
  return async function handle(req, res, p, u) {
    if (p === '/api/trs/fingerprint' && req.method === 'GET') {
      const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      try { ctx.flushBatch(); } catch (e) { /* noop */ }
      const from = u.searchParams.get('from') || undefined;
      const to = u.searchParams.get('to') || undefined;
      let st;
      try { st = ctx.trs.stats(exe, from, to); } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
      return sendJson(res, 200, { ok: true, gameExe: exe, version: ctx.fingerprint.CACHE_VERSION, stats: st }), true;
    }
    if (p === '/api/trs/invalidate' && req.method === 'POST') {
      const b = await readBody(req, 64 * 1024, { strict: true });
      const exe = String(b.gameExe || b.exe || '');
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      const mode = String(b.mode || 'stale');
      if (['stale', 'legacy', 'mismatch', 'all'].indexOf(mode) < 0) return sendJson(res, 400, { ok: false, error: 'неизвестный mode' }), true;
      const dryRun = b.dryRun === true;
      if (!dryRun && b.confirm !== true) {
        return sendJson(res, 200, { ok: false, status: 'confirm_required', dryRun: true, error: 'нужно подтверждение (confirm:true)', mode: mode }), true;
      }
      try { ctx.flushBatch(); } catch (e) { /* noop */ }
      try {
        const r = ctx.trs.invalidate(exe, {
          mode: mode, from: b.from ? String(b.from) : undefined,
          to: b.to ? String(b.to) : undefined, dryRun: dryRun
        });
        return sendJson(res, 200, Object.assign({ ok: true, gameExe: exe, mode: mode }, r)), true;
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true;
      }
    }
    return false;
  };
};
