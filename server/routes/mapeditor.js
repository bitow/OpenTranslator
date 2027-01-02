'use strict';
// ============================================================
// OpenTranslator 0.92 — независимый маршрут редактора уровней.
//   GET  /api/maps/list?gameExe=
//   GET  /api/maps/read?gameExe=&mapId=
//   POST /api/maps/patch {gameExe, mapId, patch, dryRun?, confirm?}
//   POST /api/maps/live-acts {engine, patch}
// Изменение файла карты (MV/MZ) — только с confirm:true и обязательным
// бэкапом (server/mapeditor.js); RGSS — чтение + live-действия.
// ============================================================
const path = require('path');

module.exports = function createMapsRoutes(ctx) {
  const { readBody, sendJson } = ctx;
  return async function handle(req, res, p, u) {
    if (!p.startsWith('/api/maps/')) return false;
    const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
    if (p === '/api/maps/list' && req.method === 'GET') {
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      try { return sendJson(res, 200, ctx.mapeditor.findMaps(exe)), true; }
      catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/maps/read' && req.method === 'GET') {
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      const mapId = parseInt(u.searchParams.get('mapId'), 10) || 0;
      if (!mapId) return sendJson(res, 400, { ok: false, error: 'нужен mapId' }), true;
      try { return sendJson(res, 200, ctx.mapeditor.readMap(exe, mapId, { includeRaw: false })), true; }
      catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/maps/patch' && req.method === 'POST') {
      const b = await readBody(req, 2 * 1024 * 1024, { strict: true });
      const gexe = String(b.gameExe || b.exe || '');
      if (!gexe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      const mapId = parseInt(b.mapId, 10) || 0;
      if (!mapId) return sendJson(res, 400, { ok: false, error: 'нужен mapId' }), true;
      const patch = (b.patch && typeof b.patch === 'object' && !Array.isArray(b.patch)) ? b.patch : null;
      if (!patch) return sendJson(res, 400, { ok: false, error: 'нужен patch (объект)' }), true;
      const dryRun = b.dryRun === true;
      if (!dryRun && b.confirm !== true) {
        return sendJson(res, 200, { ok: false, status: 'confirm_required', dryRun: true, error: 'изменение карты требует confirm:true' }), true;
      }
      const backupDir = path.join(path.dirname(gexe), '.ot-backups');
      try {
        const r = ctx.mapeditor.patchMap(gexe, mapId, patch, { dryRun: dryRun, backupDir: backupDir });
        const st = (r && r.status === 'invalid_input' || r && r.status === 'traversal') ? 400 : (r && r.ok ? 200 : 400);
        if (r && r.ok && !dryRun) {
          try { ctx.security.event({ kind: 'map_patch', exe: gexe, status: 200, msg: 'mapId=' + mapId + ' backup=' + String(r.backup || '') }); } catch (e) { /* noop */ }
        }
        return sendJson(res, st, r), true;
      } catch (e) {
        const code = String(e && (e.code || e.status) || '');
        const st = (code === 'invalid_input' || code === 'traversal') ? 400 : 500;
        return sendJson(res, st, { ok: false, error: String(e && e.message || e) }), true;
      }
    }
    if (p === '/api/maps/live-acts' && req.method === 'POST') {
      const b = await readBody(req, 512 * 1024, { strict: true });
      try {
        const acts = ctx.mapeditor.liveActs(String(b.engine || ''), b.patch || {});
        return sendJson(res, 200, { ok: true, acts: acts, notes: acts.notes || [] }), true;
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    return false;
  };
};
