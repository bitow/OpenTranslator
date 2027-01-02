'use strict';
// ============================================================
// OpenTranslator 0.92 — вкладка «Лог сообщений» (MCenter).
// window.OTMsgLog = { mount(el, ctx), unmount() }
//
// Строки добавляются сервером по мере получения текста из игры
// (POST /api/game/translate): оригинал + перевод. По клику на строку
// запрашивается /api/msglog/context: события, где встречается текст,
// связанные переменные и переключатели, варианты страниц события.
// Оттуда же: просмотр кода события, запуск другого варианта (страницы)
// и переключение переключателей (штатные /api/inspector/run-event и
// /api/cheat/act с confirm:true).
// ============================================================
(function (global) {
  'use strict';
  var S = { mounted: false, el: null, ctx: null, exe: '', timer: null, busy: false,
    entries: [], total: 0, selId: '', search: '', context: null, ctxErr: '',
    code: null, codeKey: '', codeErr: '', note: '', seq: 0 };
  var POLL_MS = 2000;

  function esc(s) {
    if (typeof global.esc === 'function') { try { return global.esc(String(s == null ? '' : s)); } catch (e) { /* fallback */ } }
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function tr(s) {
    try { if (global.I18N && typeof global.I18N.t === 'function') return String(global.I18N.t(String(s))); } catch (e) { /* noop */ }
    return String(s == null ? '' : s);
  }
  function api(path, opts) {
    if (typeof global.api === 'function') return global.api(path, opts);
    return fetch(path, opts).then(function (r) { return r.json(); });
  }
  function errTxt(e) { return String(e && e.message ? e.message : e); }
  function tsTxt(ts) {
    try { var d = new Date(Number(ts) || 0); return d.toTimeString().slice(0, 8); } catch (e) { return ''; }
  }
  function snapOn(snap, id) {
    if (!snap) return null;
    var arr = snap.switches;
    if (Array.isArray(arr)) {
      for (var i = 0; i < arr.length; i++) {
        if (arr[i] && Number(arr[i].id) === Number(id)) {
          var v = arr[i].value !== undefined ? arr[i].value : arr[i].on;
          return !!v;
        }
      }
    }
    if (arr && typeof arr === 'object') return !!arr[id] || !!arr[String(id)];
    return null;
  }
  function snapVar(snap, id) {
    if (!snap) return null;
    var arr = snap.variables;
    if (Array.isArray(arr)) {
      for (var i = 0; i < arr.length; i++) {
        if (arr[i] && Number(arr[i].id) === Number(id)) return arr[i].value !== undefined ? arr[i].value : arr[i].val;
      }
    }
    if (arr && typeof arr === 'object' && arr[id] !== undefined) return arr[id];
    return null;
  }
  function qs() {
    return 'gameExe=' + encodeURIComponent(S.exe);
  }

  function listHtml() {
    var e = S.entries || [];
    if (!e.length) return '<p class="hint">' + esc(tr('Строк пока нет. Запустите игру и откройте диалог/меню — строки появятся здесь автоматически.')) + '</p>';
    var out = '<div class="otml-list" role="list">';
    for (var i = 0; i < e.length; i++) {
      var it = e[i];
      var on = String(it.id) === String(S.selId);
      out += '<div class="otml-row' + (on ? ' is-sel' : '') + '" role="listitem" tabindex="0" data-ml-id="' + esc(it.id) + '">' +
        '<div class="otml-meta hint"><span>' + esc(tsTxt(it.ts)) + '</span>' +
        (it.count > 1 ? ' · <span class="oti-badge">×' + esc(it.count) + '</span>' : '') +
        (it.engine ? ' · ' + esc(it.engine) : '') + '</div>' +
        '<div class="otml-src">' + esc(it.src || '') + '</div>' +
        '<div class="otml-dst">' + esc(it.dst || '') + '</div>' +
        '</div>';
    }
    out += '</div>';
    return out;
  }

  function render() {
    if (!S.el) return;
    var h = '';
    h += '<div class="otml-head">' +
      '<button type="button" class="btn small secondary" data-ml="refresh">' + esc(tr('Обновить')) + '</button>' +
      '<input type="search" id="otmlSearch" class="otml-search" placeholder="' + esc(tr('Поиск по оригиналу или переводу…')) + '" value="' + esc(S.search) + '">' +
      '<span class="hint" id="otmlTotal">' + esc(tr('Всего строк:')) + ' ' + Number(S.total || 0) + '</span>' +
      '<button type="button" class="btn small secondary" data-ml="clear">' + esc(tr('Очистить лог')) + '</button>' +
      '</div>';
    h += '<div class="otml-split"><div class="otml-left"><div id="otmlList">' + listHtml() + '</div></div>' +
      '<div class="otml-right" id="otmlCtx">' + ctxHtml() + '</div></div>';
    S.el.innerHTML = h;
    bind();
  }

  function renderList() {
    var box = document.getElementById('otmlList');
    if (!box) { render(); return; }
    box.innerHTML = listHtml();
    var tot = document.getElementById('otmlTotal');
    if (tot) tot.textContent = tr('Всего строк:') + ' ' + Number(S.total || 0);
  }

  function ctxHtml() {
    if (!S.selId) return '<p class="hint">' + esc(tr('Выберите строку слева — здесь появятся события, переменные и переключатели.')) + '</p>';
    if (S.ctxErr) return '<p class="hint otml-err">' + esc(tr('Ошибка контекста:') + ' ' + S.ctxErr) + '</p>';
    if (!S.context) return '<p class="hint">' + esc(tr('Загрузка контекста…')) + '</p>';
    var c = S.context || {};
    var snap = S.ctx && typeof S.ctx.getSnapshot === 'function' ? S.ctx.getSnapshot() : null;
    var h = '';
    if (c.note) h += '<p class="hint">' + esc(tr(c.note)) + '</p>';
    var evs = Array.isArray(c.events) ? c.events : [];
    if (evs.length) {
      h += '<h4 class="otml-h">' + esc(tr('События со строкой')) + '</h4>';
      for (var i = 0; i < evs.length; i++) {
        var ev = evs[i];
        if (ev.commonEvent) {
          h += '<div class="otml-ev"><b>' + esc(tr('Общее событие') + ' #' + ev.commonEventId) + '</b>' +
            (ev.name ? ' · ' + esc(tr(ev.name)) : '') + '</div>';
          continue;
        }
        h += '<div class="otml-ev"><b>' + esc(tr('Карта') + ' #' + ev.mapId + (ev.mapName ? ' «' + tr(ev.mapName) + '»' : '')) +
          ' · ' + esc(tr('событие') + ' #' + ev.eventId) + (ev.name ? ' «' + esc(tr(ev.name)) + '»' : '') + '</b>' +
          (ev.x !== undefined ? ' <span class="hint">(' + esc(ev.x) + ', ' + esc(ev.y) + ')</span>' : '');
        var vars = ev.variants || ev.pages || [];
        for (var v = 0; v < vars.length; v++) {
          var pg = vars[v];
          var conds = (pg.conditions || []).map(function (x) { return (x && (x.label || x.type)) || ''; }).filter(Boolean).join(', ');
          var m = ev.matched && Number(ev.matched.page) === Number(pg.index) ? ' <span class="oti-badge">' + esc(tr('текущая строка')) + '</span>' : '';
          h += '<div class="otml-var">' + esc(tr('Вариант') + ' ' + (Number(pg.index) + 1)) +
            ' · ' + esc(tr(pg.triggerName || ('триггер ' + pg.trigger))) +
            (conds ? ' · ' + esc(tr('условия') + ': ' + conds) : ' · ' + esc(tr('без условий'))) + m +
            ' <button type="button" class="btn small secondary" data-ml="run-ev" data-map="' + esc(ev.mapId) + '" data-ev="' + esc(ev.eventId) + '" data-page="' + esc(pg.index) + '">' + esc(tr('Запустить вариант')) + '</button>' +
            ' <button type="button" class="btn small secondary" data-ml="ev-code" data-map="' + esc(ev.mapId) + '" data-ev="' + esc(ev.eventId) + '">' + esc(tr('Код события')) + '</button>' +
            '</div>';
        }
        h += '</div>';
      }
    } else {
      h += '<p class="hint">' + esc(tr('Событие для этой строки не найдено (или движок не поддерживает событийную модель).')) + '</p>';
    }
    var sws = Array.isArray(c.switches) ? c.switches : [];
    if (sws.length) {
      h += '<h4 class="otml-h">' + esc(tr('Переключатели события')) + '</h4>';
      for (var s = 0; s < sws.length; s++) {
        var sw = sws[s];
        var cur = snapOn(snap, sw.id);
        var need = (sw.on && sw.on.length) ? true : ((sw.off && sw.off.length) ? false : null);
        var stateTxt = cur === null ? tr('нет данных') : (cur ? tr('вкл') : tr('выкл'));
        var needTxt = need === null ? '' : (need ? tr('нужен: ВКЛ') : tr('нужен: ВЫКЛ'));
        var notGot = (need === true && cur === false);
        h += '<div class="otml-sw' + (notGot ? ' is-off' : '') + '">' +
          '<code>#' + esc(sw.id) + '</code> ' + esc(sw.name || sw.originalName || '') +
          (sw.name && sw.originalName && sw.name !== sw.originalName ? ' <span class="hint">(' + esc(sw.originalName) + ')</span>' : '') +
          ' · ' + esc(tr('сейчас') + ': ' + stateTxt) + (needTxt ? ' · ' + esc(needTxt) : '') +
          (notGot ? ' <span class="oti-badge bad">' + esc(tr('не получен')) + '</span>' : '') +
          ' <button type="button" class="btn small secondary" data-ml="switch" data-id="' + esc(sw.id) + '" data-v="1">' + esc(tr('Включить')) + '</button>' +
          ' <button type="button" class="btn small secondary" data-ml="switch" data-id="' + esc(sw.id) + '" data-v="0">' + esc(tr('Выключить')) + '</button>' +
          '</div>';
      }
    }
    var vrs = Array.isArray(c.variables) ? c.variables : [];
    if (vrs.length) {
      h += '<h4 class="otml-h">' + esc(tr('Переменные события')) + '</h4>';
      for (var q = 0; q < vrs.length; q++) {
        var vr = vrs[q];
        var cv = snapVar(snap, vr.id);
        h += '<div class="otml-var-line"><code>#' + esc(vr.id) + '</code> ' + esc(vr.name || vr.originalName || '') +
          (vr.name && vr.originalName && vr.name !== vr.originalName ? ' <span class="hint">(' + esc(vr.originalName) + ')</span>' : '') +
          ' · ' + esc(tr('сейчас') + ': ' + (cv === null || cv === undefined ? tr('нет данных') : String(cv))) + '</div>';
      }
    }
    if (S.code) {
      h += '<h4 class="otml-h">' + esc(tr('Код события')) + ' <span class="hint">(' + esc(S.codeKey) + ')</span>' +
        ' <button type="button" class="btn small secondary" data-ml="ev-code-close">×</button></h4>';
      if (S.codeErr) h += '<p class="hint otml-err">' + esc(S.codeErr) + '</p>';
      else {
        var dp = S.code.pages || [];
        for (var p = 0; p < dp.length; p++) {
          var page = dp[p];
          h += '<div class="otml-code-page"><b>' + esc(tr('Страница') + ' ' + (Number(page.index) + 1)) + '</b> · ' +
            esc(tr(page.triggerName || ('триггер ' + page.trigger))) + '</div>';
          var cmds = page.commands || [];
          for (var k = 0; k < cmds.length; k++) {
            var cm = cmds[k];
            h += '<div class="otml-cmd" style="padding-left:' + (Number(cm.indent) || 0) * 10 + 'px">' +
              '<span class="hint">' + esc(cm.code) + '</span> ' + esc(cm.translated || cm.desc || cm.text || '') +
              (cm.translated && cm.text && cm.translated !== cm.text ? '<div class="hint">' + esc(cm.text) + '</div>' : '') +
              '</div>';
          }
        }
      }
    }
    return h;
  }

  function renderCtx() {
    var box = document.getElementById('otmlCtx');
    if (box) box.innerHTML = ctxHtml();
  }

  function bind() {
    if (!S.el) return;
    var root = S.el;
    if (root.__otmlBound) return;
    root.__otmlBound = true;
    root.addEventListener('click', function (ev) {
      var el = ev.target;
      while (el && el !== root) {
        if (el.getAttribute && el.getAttribute('data-ml')) break;
        el = el.parentNode;
      }
      if (!el || el === root) {
        var row = (function () {
          var n = ev.target;
          while (n && n !== root) { if (n.getAttribute && n.getAttribute('data-ml-id')) return n; n = n.parentNode; }
          return null;
        })();
        if (row) selectEntry(row.getAttribute('data-ml-id'));
        return;
      }
      var act = el.getAttribute('data-ml');
      if (act === 'refresh') { poll(true); return; }
      if (act === 'clear') { clearLog(); return; }
      if (act === 'run-ev') { runEvent(el.getAttribute('data-map'), el.getAttribute('data-ev'), el.getAttribute('data-page')); return; }
      if (act === 'ev-code') { loadCode(el.getAttribute('data-map'), el.getAttribute('data-ev')); return; }
      if (act === 'ev-code-close') { S.code = null; S.codeErr = ''; S.codeKey = ''; renderCtx(); return; }
      if (act === 'switch') { toggleSwitch(el.getAttribute('data-id'), el.getAttribute('data-v') === '1'); return; }
    });
    root.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'otmlSearch') {
        S.search = String(ev.target.value || '');
        clearTimeout(S._searchT);
        S._searchT = setTimeout(function () { poll(true); }, 250);
      }
    });
  }

  async function poll(force) {
    if (!S.exe || !S.mounted) return;
    if (S.busy && !force) return;
    S.busy = true;
    var seq = ++S.seq;
    try {
      var q = qs() + '&limit=300' + (S.search ? '&search=' + encodeURIComponent(S.search) : '');
      var r = await api('/api/msglog?' + q);
      if (seq !== S.seq || !S.mounted) return;
      if (r && r.ok) {
        S.entries = Array.isArray(r.entries) ? r.entries : [];
        S.total = Number(r.total) || 0;
        renderList();
      }
    } catch (e) { /* повтор позже */ }
    finally { S.busy = false; }
  }

  async function selectEntry(id) {
    S.selId = String(id || '');
    S.context = null; S.ctxErr = ''; S.code = null; S.codeErr = ''; S.codeKey = '';
    renderList(); renderCtx();
    try {
      var c = await api('/api/msglog/context?' + qs() + '&id=' + encodeURIComponent(S.selId));
      if (!S.mounted || String(S.selId) !== String(id)) return;
      if (c && c.ok) S.context = c.context || null;
      else S.ctxErr = (c && c.error) || 'нет ответа';
    } catch (e) { S.ctxErr = errTxt(e); }
    renderList(); renderCtx();
  }

  async function loadCode(mapId, eventId) {
    S.codeKey = 'map ' + mapId + ' / event ' + eventId;
    S.code = null; S.codeErr = '';
    renderCtx();
    try {
      var r = await api('/api/events/code?' + qs() + '&mapId=' + encodeURIComponent(mapId) + '&eventId=' + encodeURIComponent(eventId) + '&translate=1');
      if (r && r.ok) S.code = r; else S.codeErr = (r && r.error) || 'код недоступен';
    } catch (e) { S.codeErr = errTxt(e); }
    renderCtx();
  }

  async function runEvent(mapId, eventId, page) {
    var msg = tr('Запустить событие') + ' #' + eventId + ' (' + tr('карта') + ' #' + mapId + ', ' + tr('вариант') + ' ' + (Number(page) + 1) + ')?';
    if (typeof global.confirm === 'function' && !global.confirm(msg)) return;
    try {
      var r = await api('/api/inspector/run-event', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, mapId: Number(mapId), eventId: Number(eventId), page: Number(page), confirm: true, snapshot: true })
      });
      if (typeof global.toast === 'function') global.toast((r && r.ok) ? tr('Событие запущено') : tr('Ошибка запуска события') + ': ' + ((r && r.error) || ''), (r && r.ok) ? '' : 'error');
      if (S.ctx && typeof S.ctx.reloadState === 'function') { try { S.ctx.reloadState(); } catch (e) { /* noop */ } }
    } catch (e) {
      if (typeof global.toast === 'function') global.toast(tr('Ошибка запуска события') + ': ' + errTxt(e), 'error');
    }
  }

  async function toggleSwitch(id, on) {
    try {
      var r = await api('/api/cheat/act', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, act: 'switch.set', id: Number(id), v: !!on, confirm: true })
      });
      if (r && r.ok) {
        if (typeof global.toast === 'function') global.toast(tr('Переключатель') + ' #' + id + ': ' + (on ? tr('включён') : tr('выключен')));
        if (S.ctx && typeof S.ctx.reloadState === 'function') { try { S.ctx.reloadState(); } catch (e) { /* noop */ } }
        if (S.selId) setTimeout(function () { selectEntry(S.selId); }, 400);
      } else {
        if (typeof global.toast === 'function') global.toast(tr('Ошибка переключателя') + ': ' + ((r && r.error) || ''), 'error');
      }
    } catch (e) {
      if (typeof global.toast === 'function') global.toast(tr('Ошибка переключателя') + ': ' + errTxt(e), 'error');
    }
  }

  async function clearLog() {
    if (typeof global.confirm === 'function' && !global.confirm(tr('Очистить лог сообщений этой игры?'))) return;
    try {
      var r = await api('/api/msglog/clear', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, confirm: true })
      });
      if (r && r.ok) { S.entries = []; S.total = 0; S.selId = ''; S.context = null; render(); }
    } catch (e) { if (typeof global.toast === 'function') global.toast(tr('Ошибка') + ': ' + errTxt(e), 'error'); }
  }

  function startPoll() {
    stopPoll();
    S.timer = setInterval(function () {
      var el = S.el;
      if (!el || !document.body.contains(el)) return;
      poll(false);
    }, POLL_MS);
  }
  function stopPoll() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }

  function mount(el, ctx) {
    if (!el) return;
    if (S.el !== el) { S.el = el; S.el.__otmlBound = false; }
    S.ctx = ctx || {};
    S.exe = String((ctx && (ctx.exe || ctx.gameExe)) || '');
    S.mounted = true;
    S.selId = ''; S.context = null; S.code = null; S.search = ''; S.entries = [];
    render();
    poll(true);
    startPoll();
  }
  function unmount() { S.mounted = false; stopPoll(); S.el = null; }

  global.OTMsgLog = { mount: mount, unmount: unmount };
})(window);
