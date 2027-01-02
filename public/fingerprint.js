'use strict';
// ============================================================
// OpenTranslator 0.92 — панель «Кэш переводов: fingerprint и инвалидация».
// window.OTFingerprint = { init(), refresh() }
// GET /api/trs/fingerprint, POST /api/trs/invalidate (сначала dry-run,
// затем confirm:true с бэкапом файла кэша).
// ============================================================
(function (global) {
  'use strict';
  var S = { inited: false, exe: '', stats: null, mode: 'stale', result: null, err: '', msg: '' };
  function esc(s) {
    if (typeof global.esc === 'function') { try { return global.esc(String(s == null ? '' : s)); } catch (e) { /* fallback */ } }
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; });
  }
  function tr(s) {
    try { if (global.I18N && typeof global.I18N.t === 'function') return String(global.I18N.t(String(s))); } catch (e) { /* noop */ }
    return String(s == null ? '' : s);
  }
  function api(path, opts) { if (typeof global.api === 'function') return global.api(path, opts); return fetch(path, opts).then(function (r) { return r.json(); }); }
  function errTxt(e) { return String(e && e.message ? e.message : e); }
  function games() { try { return typeof libGames !== 'undefined' && Array.isArray(libGames) ? libGames : []; } catch (e) { return []; } }
  function selectedExe() {
    if (S.exe) return S.exe;
    try { if (typeof selectedGame !== 'undefined' && selectedGame && selectedGame.exe) return String(selectedGame.exe); } catch (e) { /* noop */ }
    return '';
  }
  function render() {
    var el = document.getElementById('fingerprintPanel');
    if (!el) return;
    var gs = games();
    var opts = '<option value="">' + esc(tr('— выберите игру —')) + '</option>';
    for (var i = 0; i < gs.length; i++) { var g = gs[i]; if (!g || !g.exe) continue; opts += '<option value="' + esc(g.exe) + '"' + (String(g.exe) === String(selectedExe()) ? ' selected' : '') + '>' + esc(g.name || g.exe) + '</option>'; }
    var modes = [['stale', tr('устаревшие (legacy + несовпадение')], ['legacy', tr('старые записи без fingerprint')], ['mismatch', tr('несовпадение fingerprint')], ['all', tr('весь кэш игры')]];
    var mopt = '';
    for (var m = 0; m < modes.length; m++) mopt += '<option value="' + esc(modes[m][0]) + '"' + (modes[m][0] === S.mode ? ' selected' : '') + '>' + esc(modes[m][1]) + '</option>';
    var h = '<div class="se-head"><label class="field"><span>' + esc(tr('Игра')) + '</span><select id="fpGame">' + opts + '</select></label>' +
      '<label class="field"><span>' + esc(tr('Что инвалидировать')) + '</span><select id="fpMode">' + mopt + '</select></label>' +
      '<button type="button" class="btn small secondary" data-fp="stats">' + esc(tr('Статистика кэша')) + '</button>' +
      '<button type="button" class="btn small secondary" data-fp="dry">' + esc(tr('Анализ (dry-run)')) + '</button>' +
      '<button type="button" class="btn small" data-fp="run">' + esc(tr('Инвалидировать')) + '</button></div>';
    if (S.err) h += '<p class="hint se-err">' + esc(S.err) + '</p>';
    if (S.msg) h += '<p class="hint">' + esc(S.msg) + '</p>';
    if (S.stats) h += '<div class="hint">' + esc(tr('Всего')) + ': ' + esc(S.stats.total) + ' · ' + esc(tr('актуальных')) + ': ' + esc(S.stats.fresh) + ' · legacy: ' + esc(S.stats.legacy) + ' · mismatch: ' + esc(S.stats.mismatch) + '</div>';
    if (S.result) h += '<pre class="out scroll-160">' + esc(JSON.stringify(S.result, null, 2)) + '</pre>';
    el.innerHTML = h;
    bind(el);
  }
  function bind(el) {
    if (el.__otfpBound) return;
    el.__otfpBound = true;
    el.addEventListener('change', function (ev) {
      if (ev.target && ev.target.id === 'fpGame') S.exe = String(ev.target.value || '');
      if (ev.target && ev.target.id === 'fpMode') S.mode = String(ev.target.value || 'stale');
    });
    el.addEventListener('click', function (ev) {
      var t = ev.target;
      while (t && t !== el && !(t.getAttribute && t.getAttribute('data-fp'))) t = t.parentNode;
      if (!t || t === el) return;
      var a = t.getAttribute('data-fp');
      if (a === 'stats') stats();
      else if (a === 'dry') invalidate(true);
      else if (a === 'run') invalidate(false);
    });
  }
  function exeNow() { var sel = document.getElementById('fpGame'); if (sel && sel.value) S.exe = String(sel.value); return S.exe || selectedExe(); }
  async function stats() {
    var exe = exeNow(); if (!exe) { S.err = tr('Выберите игру.'); render(); return; }
    S.err = ''; S.msg = '';
    try { var r = await api('/api/trs/fingerprint?gameExe=' + encodeURIComponent(exe)); if (r && r.ok) { S.stats = r.stats; S.result = null; } else S.err = (r && r.error) || tr('ошибка'); }
    catch (e) { S.err = errTxt(e); }
    render();
  }
  async function invalidate(dry) {
    var exe = exeNow(); if (!exe) { S.err = tr('Выберите игру.'); render(); return; }
    if (!dry) {
      var msg = tr('Инвалидировать кэш переводов') + ' (' + S.mode + ') ' + tr('для выбранной игры? Будет создан бэкап файла. Устаревшие строки будут переведены заново.') + ' (' + tr('режим') + ': ' + S.mode + ')';
      if (typeof global.confirm === 'function' && !global.confirm(msg)) return;
    }
    S.err = ''; S.msg = dry ? tr('Анализ…') : tr('Инвалидация…');
    try {
      var r = await api('/api/trs/invalidate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: exe, mode: S.mode, dryRun: !!dry, confirm: !dry })
      });
      S.result = r;
      if (r && r.ok) { S.msg = dry ? tr('Dry-run завершён (файл не изменён)') : tr('Готово. Удалено записей:') + ' ' + (r.removed || 0); S.stats = null; }
      else S.err = (r && r.error) || tr('ошибка');
    } catch (e) { S.err = errTxt(e); }
    render();
  }
  function init() { if (S.inited) return; if (!document.getElementById('fingerprintPanel')) return; S.inited = true; render(); }
  function refresh() { init(); if (S.inited) render(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(init, 600); });
  else setTimeout(init, 600);
  global.OTFingerprint = { init: init, refresh: refresh, state: function () { return S; } };
})(window);
