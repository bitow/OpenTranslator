'use strict';
// ============================================================
// OpenTranslator 0.92 — панель «Проверка совместимости» (Инструменты).
// window.OTCompat = { init(), refresh() }
// Использует /api/compat/check, /api/compat/readiness, /api/compat/matrix.
// ============================================================
(function (global) {
  'use strict';
  var S = { inited: false, exe: '', result: null, readiness: null, matrix: null, err: '', busy: false };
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
  function games() {
    try { return typeof libGames !== 'undefined' && Array.isArray(libGames) ? libGames : []; } catch (e) { return []; }
  }
  function selectedExe() {
    if (S.exe) return S.exe;
    try { if (typeof selectedGame !== 'undefined' && selectedGame && selectedGame.exe) return String(selectedGame.exe); } catch (e) { /* noop */ }
    return '';
  }
  function stTxt(st) {
    return ({ supported: tr('поддерживается'), partial: tr('частично поддерживается'), unsupported: tr('не поддерживается'), error: tr('ошибка') })[st] || String(st || '');
  }
  function capTxt(v) {
    if (v && typeof v === 'object') return v.level || (v.live ? 'live' : v.offline ? 'offline' : 'none');
    return v === true ? '✓' : v === false ? '—' : String(v || '—');
  }
  function render() {
    var el = document.getElementById('compatPanel');
    if (!el) return;
    var gs = games();
    var opts = '<option value="">' + esc(tr('— выберите игру —')) + '</option>';
    for (var i = 0; i < gs.length; i++) {
      var g = gs[i]; if (!g || !g.exe) continue;
      opts += '<option value="' + esc(g.exe) + '"' + (String(g.exe) === String(selectedExe()) ? ' selected' : '') + '>' + esc(g.name || g.exe) + '</option>';
    }
    var h = '<div class="se-head"><label class="field"><span>' + esc(tr('Игра')) + '</span><select id="compatGame">' + opts + '</select></label>' +
      '<button type="button" class="btn small" data-compat="check">' + esc(tr('Проверить игру')) + '</button>' +
      '<button type="button" class="btn small secondary" data-compat="ready">' + esc(tr('Готовность компонентов')) + '</button>' +
      '<button type="button" class="btn small secondary" data-compat="matrix">' + esc(tr('Матрица библиотеки')) + '</button></div>';
    if (S.err) h += '<p class="hint se-err">' + esc(S.err) + '</p>';
    if (S.result) {
      var r = S.result;
      h += '<div class="compat-res"><div class="otml-h"><b>' + esc(r.engineName || r.engine || '—') + '</b> · ' + esc(stTxt(r.status)) + ' · ' + esc(tr('балл') + ': ' + (r.score === undefined ? '—' : r.score)) + '</div>';
      if (r.rgssVersion) h += '<div class="hint">RGSS v' + esc(r.rgssVersion) + '</div>';
      if (r.capabilities) {
        h += '<div class="compat-caps">';
        var keys = ['launch', 'hook', 'translation', 'inspector', 'cheats', 'saves', 'harvest', 'files', 'levelEditor'];
        for (var k = 0; k < keys.length; k++) {
          h += '<span class="oti-badge">' + esc(tr(keys[k])) + ': ' + esc(capTxt(r.capabilities[keys[k]])) + '</span> ';
        }
        h += '</div>';
      }
      if (Array.isArray(r.checks) && r.checks.length) {
        h += '<details class="more" open><summary>' + esc(tr('Проверки') + ' (' + r.checks.length + ')') + '</summary><ul class="compat-list">';
        for (var c = 0; c < r.checks.length; c++) {
          var ck = r.checks[c] || {};
          h += '<li class="' + (ck.ok ? 'ok' : 'bad') + '">' + (ck.ok ? '✓' : '✗') + ' ' + esc(ck.id || '') + (ck.detail ? ' — ' + esc(ck.detail) : '') + (ck.required === false ? ' <span class="hint">(' + esc(tr('необязательно')) + ')</span>' : '') + '</li>';
        }
        h += '</ul></details>';
      }
      if (Array.isArray(r.warnings) && r.warnings.length) h += '<div class="oti-warn">' + r.warnings.map(esc).join('<br>') + '</div>';
      if (Array.isArray(r.notes) && r.notes.length) h += '<div class="hint">' + r.notes.map(esc).join('<br>') + '</div>';
      h += '</div>';
    }
    if (S.readiness) {
      var rd = S.readiness;
      h += '<details class="more" open><summary>' + esc(tr('Готовность компонентов')) + '</summary><div class="hint">Node: ' + esc(rd.node && rd.node.version || '?') +
        ' · zstd: ' + (rd.node && rd.node.zstd ? '✓' : '—') + '<br>Runtime: ' +
        Object.keys(rd.runtime || {}).map(function (x) { return x + ':' + (rd.runtime[x] ? '✓' : '✗'); }).join(' ') + '<br>Hooks: ' +
        Object.keys(rd.hooks || {}).map(function (x) { return x + ':' + (rd.hooks[x] ? '✓' : '✗'); }).join(' ') + '</div></details>';
    }
    if (S.matrix) {
      var m = S.matrix;
      h += '<details class="more" open><summary>' + esc(tr('Матрица библиотеки')) + ' (' + esc(m.checked || m.total || 0) + ')</summary>' +
        '<pre class="out scroll-200">' + esc(JSON.stringify({ byEngine: m.counts && m.counts.byEngine, byStatus: m.counts && m.counts.byStatus }, null, 2)) + '</pre></details>';
    }
    el.innerHTML = h;
    bind(el);
  }
  function bind(el) {
    if (el.__otcbBound) return;
    el.__otcbBound = true;
    el.addEventListener('change', function (ev) { if (ev.target && ev.target.id === 'compatGame') { S.exe = String(ev.target.value || ''); } });
    el.addEventListener('click', function (ev) {
      var t = ev.target;
      while (t && t !== el && !(t.getAttribute && t.getAttribute('data-compat'))) t = t.parentNode;
      if (!t || t === el) return;
      var a = t.getAttribute('data-compat');
      if (a === 'check') check();
      else if (a === 'ready') ready();
      else if (a === 'matrix') matrix();
    });
  }
  async function check() {
    var exe = S.exe || selectedExe();
    if (!exe) { S.err = tr('Выберите игру.'); render(); return; }
    S.err = ''; S.busy = true; render();
    try { var r = await api('/api/compat/check?gameExe=' + encodeURIComponent(exe)); if (r && r.ok !== false) S.result = r; else S.err = (r && r.error) || tr('ошибка проверки'); }
    catch (e) { S.err = errTxt(e); }
    S.busy = false; render();
  }
  async function ready() {
    S.err = ''; render();
    try { var r = await api('/api/compat/readiness'); if (r) S.readiness = r; } catch (e) { S.err = errTxt(e); }
    render();
  }
  async function matrix() {
    S.err = ''; render();
    try { var r = await api('/api/compat/matrix'); if (r && r.ok) S.matrix = r; else S.err = (r && r.error) || tr('ошибка'); } catch (e) { S.err = errTxt(e); }
    render();
  }
  function init() { if (S.inited) return; if (!document.getElementById('compatPanel')) return; S.inited = true; render(); }
  function refresh() { init(); if (S.inited) render(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(init, 600); });
  else setTimeout(init, 600);
  global.OTCompat = { init: init, refresh: refresh, state: function () { return S; } };
})(window);
