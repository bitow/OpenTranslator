'use strict';
// ============================================================
// OpenTranslator 0.92 — независимый маршрут редактора сохранений.
//   GET  /api/saves/list?gameExe=
//   GET  /api/saves/read?gameExe=&id=
//   POST /api/saves/write   {gameExe,id,json|text,confirm:true}
//   GET  /api/saves/backups?gameExe=
//   POST /api/saves/restore {gameExe,rel|path,confirm:true}
// Запись/восстановление — только с подтверждением и обязательным бэкапом
// (логика и проверки путей — в server/saveeditor.js).
// ============================================================
module.exports = function createSavesRoutes(ctx) {
  const { readBody, sendJson } = ctx;
  const statusOf = (r) => {
    const st = String((r && (r.status || r.code)) || '');
    if (st === 'invalid_input' || st === 'traversal' || st === 'invalid') return 400;
    if (st === 'not_found') return 404;
    if (st === 'forbidden') return 403;
    if (st === 'too_large') return 413;
    return 200;
  };
  // 0.93 (SEC-10): не отдавать сохранения/конфиги из каталога данных
  // OpenTranslator (и корня репозитория) по произвольному gameExe.
  const path = require('path');
  function blockedDataDir(exe) {
    try {
      const abs = path.resolve(String(exe || ''));
      for (const base of [ctx.dataDir, ctx.root]) {
        if (!base) continue;
        const b = path.resolve(base);
        if (abs === b || abs.startsWith(b + path.sep)) return true;
      }
    } catch (e) { /* noop */ }
    return false;
  }
  return async function handle(req, res, p, u) {
    if (!p.startsWith('/api/saves/')) return false;
    const exe = u.searchParams.get('gameExe') || u.searchParams.get('exe') || '';
    if (blockedDataDir(exe)) return sendJson(res, 403, { ok: false, status: 'forbidden', error: 'путь вне игры/каталог данных OpenTranslator' }), true;
    if (p === '/api/saves/list' && req.method === 'GET') {
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      try { return sendJson(res, 200, ctx.saveEditor.list(exe)), true; }
      catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/saves/read' && req.method === 'GET') {
      const id = u.searchParams.get('id') || '';
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      if (!id) return sendJson(res, 400, { ok: false, error: 'нужен id' }), true;
      try {
        const r = ctx.saveEditor.read(exe, id);
        return sendJson(res, statusOf(r), r), true;
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/saves/backups' && req.method === 'GET') {
      if (!exe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      try { return sendJson(res, 200, ctx.saveEditor.listBackups(exe)), true; }
      catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/saves/write' && req.method === 'POST') {
      const b = await readBody(req, 8 * 1024 * 1024, { strict: true });
      const gexe = String(b.gameExe || b.exe || '');
      if (!gexe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      if (b.confirm !== true) return sendJson(res, 200, { ok: false, status: 'confirm_required', error: 'нужно подтверждение (confirm:true)' }), true;
      if (!b.id) return sendJson(res, 400, { ok: false, error: 'нужен id' }), true;
      const payload = {};
      if (b.json !== undefined) payload.json = b.json;
      if (b.text !== undefined) payload.text = b.text;
      if (payload.json === undefined && payload.text === undefined) return sendJson(res, 400, { ok: false, error: 'нужен json или text' }), true;
      try {
        const r = ctx.saveEditor.write(gexe, String(b.id), payload);
        if (r && r.ok) {
          try { ctx.security.event({ kind: 'save_write', exe: gexe, status: 200, msg: 'id=' + String(b.id).slice(0, 80) + ' backup=' + String(r.backup || '') }); } catch (e) { /* noop */ }
        }
        return sendJson(res, statusOf(r), r), true;
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    if (p === '/api/saves/restore' && req.method === 'POST') {
      const b = await readBody(req, 64 * 1024, { strict: true });
      const gexe = String(b.gameExe || b.exe || '');
      if (!gexe) return sendJson(res, 400, { ok: false, error: 'нужен gameExe' }), true;
      if (b.confirm !== true) return sendJson(res, 200, { ok: false, status: 'confirm_required', error: 'нужно подтверждение (confirm:true)' }), true;
      const ref = b.rel || b.path || b.backup || '';
      if (!ref) return sendJson(res, 400, { ok: false, error: 'нужен rel/path бэкапа' }), true;
      try {
        const r = ctx.saveEditor.restoreBackup(gexe, String(ref));
        return sendJson(res, statusOf(r), r), true;
      } catch (e) { return sendJson(res, 500, { ok: false, error: String(e && e.message || e) }), true; }
    }
    return false;
  };
};
