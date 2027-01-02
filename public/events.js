'use strict';
// ============================================================
// OpenTranslator 0.92 — вкладка «События» (MCenter).
// window.OTEventsPanel = { mount(el, ctx), unmount() }
// Выбор карты/события → /api/maps/read (список событий) →
// /api/events/code?translate=1 (код/команды с переводом) и
// /api/events/context (варианты страниц, переменные, переключатели).
// ============================================================
(function (global) {
  'use strict';
  var S = { mounted: false, el: null, ctx: null, exe: '', engine: '', maps: [], mapId: 0,
    map: null, selEvent: 0, code: null, ctxData: null, msg: '', err: '', busy: false, note: '' };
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
  function toast(m, t) { if (typeof global.toast === 'function') { try { global.toast(m, t); return; } catch (e) { /* noop */ } } }
  function curMapId() {
    if (S.mapId) return Number(S.mapId);
    var sn = S.ctx && S.ctx.snapshot;
    return sn && Number(sn.mapId) ? Number(sn.mapId) : 0;
  }
  function selEvObj() {
    if (!S.map || !Array.isArray(S.map.events)) return null;
    for (var i = 0; i < S.map.events.length; i++) if (Number(S.map.events[i].id) === Number(S.selEvent)) return S.map.events[i];
    return null;
  }
  function codeHtml() {
    if (!S.selEvent) return '<p class="hint">' + esc(tr('Выберите событие слева.')) + '</p>';
    if (S.err) return '<p class="hint se-err">' + esc(S.err) + '</p>';
    if (S.busy && !S.code) return '<p class="hint">' + esc(tr('Загрузка кода события…')) + '</p>';
    if (!S.code) return '';
    var c = S.code;
    var h = '<div class="otml-h"><b>' + esc(tr('Событие') + ' #' + c.eventId) + (c.name ? ' — ' + esc(tr(c.name)) : '') + '</b>' +
      ' <span class="hint">' + esc(tr('карта') + ' #' + c.mapId + (c.mapName ? ' «' + tr(c.mapName) + '»' : '')) + ' (' + esc(c.x) + ', ' + esc(c.y) + ')</span></div>';
    if (c.note) h += '<p class="hint">' + esc(tr(c.note)) + '</p>';
    var pages = c.pages || [];
    for (var p = 0; p < pages.length; p++) {
      var pg = pages[p];
      var conds = (pg.conditions || []).map(function (x) { return x && (x.label || x.type); }).filter(Boolean).join(', ');
      h += '<div class="otml-code-page"><b>' + esc(tr('Страница') + ' ' + (Number(pg.index) + 1)) + '</b> · ' + esc(tr(pg.triggerName || ('триггер ' + pg.trigger))) +
        (conds ? ' · ' + esc(tr('условия') + ': ' + conds) : '') + '</div>';
      var cmds = pg.commands || [];
      if (!cmds.length) h += '<div class="hint">' + esc(tr('Команд нет.')) + '</div>';
      for (var k = 0; k < cmds.length; k++) {
        var cm = cmds[k];
        h += '<div class="otml-cmd" style="padding-left:' + (Number(cm.indent) || 0) * 10 + 'px"><span class="hint">' + esc(cm.code) + '</span> ' +
          esc(cm.translated || cm.desc || cm.text || '') +
          (cm.translated && cm.text && cm.translated !== cm.text ? '<div class="hint">' + esc(cm.text) + '</div>' : '') + '</div>';
      }
    }
    if (S.ctxData) {
      var cd = S.ctxData;
      if (Array.isArray(cd.switches) && cd.switches.length) {
        h += '<h4 class="otml-h">' + esc(tr('Переключатели события')) + '</h4>';
        for (var s = 0; s < cd.switches.length; s++) {
          var sw = cd.switches[s];
          h += '<div class="otml-sw"><code>#' + esc(sw.id) + '</code> ' + esc(sw.name || sw.originalName || '') +
            ' <button type="button" class="btn small secondary" data-ev="switch" data-id="' + esc(sw.id) + '" data-v="1">' + esc(tr('Включить')) + '</button>' +
            ' <button type="button" class="btn small secondary" data-ev="switch" data-id="' + esc(sw.id) + '" data-v="0">' + esc(tr('Выключить')) + '</button></div>';
        }
      }
      if (Array.isArray(cd.variables) && cd.variables.length) {
        h += '<h4 class="otml-h">' + esc(tr('Переменные события')) + '</h4>';
        for (var v = 0; v < cd.variables.length; v++) {
          var vr = cd.variables[v];
          h += '<div class="otml-var-line"><code>#' + esc(vr.id) + '</code> ' + esc(vr.name || vr.originalName || '') + '</div>';
        }
      }
    }
    if (Array.isArray(c.pages) && c.pages.length > 1) {
      h += '<div class="actions">';
      for (var r = 0; r < c.pages.length; r++) {
        h += '<button type="button" class="btn small secondary" data-ev="run" data-page="' + esc(r) + '">' + esc(tr('Запустить вариант') + ' ' + (r + 1)) + '</button>';
      }
      h += '</div>';
    }
    return h;
  }
  function render() {
    if (!S.el) return;
    var mOpts = '';
    for (var i = 0; i < S.maps.length; i++) mOpts += '<option value="' + esc(S.maps[i].id) + '"' + (Number(S.maps[i].id) === Number(curMapId()) ? ' selected' : '') + '>' + esc(tr('Карта') + ' ' + S.maps[i].id + (S.maps[i].name ? ' — ' + S.maps[i].name : '')) + '</option>';
    var h = '<div class="se-head"><label class="field"><span>' + esc(tr('Карта')) + '</span><select id="evMap">' + mOpts + '</select></label>' +
      '<button type="button" class="btn small secondary" data-ev="load-map">' + esc(tr('Загрузить карту')) + '</button>' +
      '<span class="hint">' + esc(S.msg || '') + '</span></div>';
    if (S.note) h += '<p class="hint">' + esc(tr(S.note)) + '</p>';
    if (!S.map) { h += '<p class="hint">' + esc(S.busy ? tr('Загрузка карты…') : tr('Нет данных карты.')) + '</p>'; S.el.innerHTML = h; bind(); return; }
    h += '<div class="otme-split"><div class="otme-list"><div class="table-wrap scroll-280"><table class="grid"><thead><tr><th>ID</th><th>' + esc(tr('Название')) + '</th><th>X</th><th>Y</th><th>' + esc(tr('Страниц')) + '</th><th></th></tr></thead><tbody>';
    var evs = S.map.events || [];
    for (var e = 0; e < evs.length; e++) {
      var ev = evs[e];
      h += '<tr' + (Number(ev.id) === Number(S.selEvent) ? ' class="is-sel"' : '') + ' data-ev-row="' + esc(ev.id) + '"><td>' + esc(ev.id) + '</td><td>' + esc(ev.name || '') + '</td><td>' + esc(ev.x) + '</td><td>' + esc(ev.y) + '</td><td>' + esc((ev.pages || []).length) + '</td>' +
        '<td><button type="button" class="btn small secondary" data-ev="pick" data-id="' + esc(ev.id) + '">' + esc(tr('Открыть')) + '</button></td></tr>';
    }
    h += '</tbody></table></div></div><div class="otme-right">' + codeHtml() + '</div></div>';
    S.el.innerHTML = h;
    bind();
  }
  function bind() {
    if (!S.el || S.el.__otevBound) return;
    S.el.__otevBound = true;
    S.el.addEventListener('change', function (ev) { if (ev.target && ev.target.id === 'evMap') { S.mapId = Number(ev.target.value) || 0; loadMap(); } });
    S.el.addEventListener('click', function (ev) {
      var t = ev.target;
      while (t && t !== S.el && !(t.getAttribute && (t.getAttribute('data-ev') || t.getAttribute('data-ev-row')))) t = t.parentNode;
      if (!t || t === S.el) return;
      if (t.getAttribute('data-ev-row')) { S.selEvent = Number(t.getAttribute('data-ev-row')) || 0; loadEvent(); return; }
      var a = t.getAttribute('data-ev');
      if (a === 'load-map') { S.mapId = Number((document.getElementById('evMap') || {}).value) || 0; loadMap(); return; }
      if (a === 'pick') { S.selEvent = Number(t.getAttribute('data-id')) || 0; loadEvent(); return; }
      if (a === 'run') { runVariant(Number(t.getAttribute('data-page')) || 0); return; }
      if (a === 'switch') { toggleSwitch(t.getAttribute('data-id'), t.getAttribute('data-v') === '1'); return; }
    });
  }
  async function loadMaps() {
    if (!S.exe) return;
    S.err = ''; S.busy = true; render();
    try {
      var r = await api('/api/maps/list?gameExe=' + encodeURIComponent(S.exe));
      if (r && r.ok) { S.maps = Array.isArray(r.maps) ? r.maps : []; S.note = r.note || ''; }
      else { S.maps = []; S.note = (r && r.error) || ''; }
    } catch (e) { S.maps = []; S.err = errTxt(e); }
    S.busy = false; render();
    if (S.maps.length) { if (!curMapId()) S.mapId = Number(S.maps[0].id); loadMap(); }
  }
  async function loadMap() {
    if (!S.mapId) S.mapId = curMapId();
    if (!S.mapId) { S.msg = tr('Карта не выбрана'); render(); return; }
    // 0.93 (FE-12): при смене карты выбор события сбрасывается — иначе
    // оставался selEvent от прошлой карты (и запросы шли по чужому id).
    if (Number(S.loadedMapId) !== Number(S.mapId)) { S.selEvent = 0; S.loadedMapId = Number(S.mapId); }
    S.busy = true; S.err = ''; S.msg = tr('Загрузка карты…'); S.map = null; S.code = null; render();
    try {
      var r = await api('/api/maps/read?gameExe=' + encodeURIComponent(S.exe) + '&mapId=' + encodeURIComponent(S.mapId));
      if (r && r.ok) {
        S.map = r; S.msg = tr('Событий:') + ' ' + (Array.isArray(r.events) ? r.events.length : 0) + (r.note ? ' · ' + tr(r.note) : '');
        if (!S.selEvent && r.events && r.events.length) S.selEvent = Number(r.events[0].id);
        S.busy = false; render();
        if (S.selEvent) loadEvent();
      } else { S.err = (r && r.error) || ''; S.msg = ''; S.busy = false; render(); }
    } catch (e) { S.err = errTxt(e); S.busy = false; render(); }
  }
  async function loadEvent() {
    if (!S.selEvent) return;
    S.code = null; S.ctxData = null; S.err = ''; S.busy = true; render();
    var evId = S.selEvent;
    try {
      var q = '?gameExe=' + encodeURIComponent(S.exe) + '&mapId=' + encodeURIComponent(S.mapId) + '&eventId=' + encodeURIComponent(evId);
      var r = await api('/api/events/code' + q + '&translate=1');
      if (Number(S.selEvent) !== Number(evId)) return;
      if (r && r.ok) S.code = r; else S.err = (r && r.error) || tr('код недоступен');
      try {
        var c = await api('/api/events/context' + q);
        if (Number(S.selEvent) === Number(evId) && c && c.ok) S.ctxData = c;
      } catch (e2) { /* контекст необязателен */ }
    } catch (e) { S.err = errTxt(e); }
    if (Number(S.selEvent) !== Number(evId)) return;
    S.busy = false; render();
  }
  async function runVariant(page) {
    var ev = selEvObj();
    if (!ev) return;
    var msg = tr('Запустить событие') + ' #' + ev.id + ' (' + tr('карта') + ' #' + S.mapId + ', ' + tr('вариант') + ' ' + (Number(page) + 1) + ')?';
    if (typeof global.confirm === 'function' && !global.confirm(msg)) return;
    try {
      var r = await api('/api/inspector/run-event', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, mapId: Number(S.mapId), eventId: Number(ev.id), page: Number(page), confirm: true, snapshot: true })
      });
      toast((r && r.ok) ? tr('Событие запущено') : (tr('Ошибка запуска события') + ': ' + ((r && r.error) || '')), (r && r.ok) ? '' : 'error');
    } catch (e) { toast(tr('Ошибка запуска события') + ': ' + errTxt(e), 'error'); }
  }
  async function toggleSwitch(id, on) {
    try {
      var r = await api('/api/cheat/act', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, act: 'switch.set', id: Number(id), v: !!on, confirm: true })
      });
      if (r && r.ok) toast(tr('Переключатель') + ' #' + id + ': ' + (on ? tr('включён') : tr('выключен')));
      else toast(tr('Ошибка переключателя') + ': ' + ((r && r.error) || ''), 'error');
    } catch (e) { toast(tr('Ошибка переключателя') + ': ' + errTxt(e), 'error'); }
  }
  function mount(el, ctx) {
    if (!el) return;
    S.el = el; S.ctx = ctx || {}; S.exe = String((ctx && (ctx.exe || ctx.gameExe)) || ''); S.engine = String((ctx && ctx.engine) || '');
    S.mounted = true; S.maps = []; S.map = null; S.mapId = curMapId(); S.loadedMapId = 0; S.selEvent = 0; S.code = null; S.ctxData = null; S.err = ''; S.msg = ''; S.note = '';
    render();
    loadMaps();
  }
  function unmount() { S.mounted = false; S.el = null; }
  global.OTEventsPanel = { mount: mount, unmount: unmount };
})(window);
