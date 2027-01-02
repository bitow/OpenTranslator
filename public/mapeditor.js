'use strict';
// ============================================================
// OpenTranslator 0.92 — редактор уровней MCenter (вкладка «Уровни»).
// window.OTMapEditor = { mount(el, ctx), unmount() }
//
// MV/MZ: чтение/правка MapXXX.json через /api/maps/* (с confirm и
// обязательным бэкапом; изменения файла применяются после перезахода
// в игру/загрузки карты). RGSS: просмотр карт + live-перемещение события
// (/api/cheat/act map.eventMove). Live-кнопки работают для текущей карты.
// ============================================================
(function (global) {
  'use strict';
  var S = { mounted: false, el: null, ctx: null, exe: '', engine: '', maps: [], mapId: 0,
    map: null, selEvent: 0, msg: '', err: '', busy: false, note: '',
    form: null, liveX: '', liveY: '' };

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

  var TRIGGERS = [[0, 'действие'], [1, 'касание игроком'], [2, 'касание событием'], [3, 'автозапуск'], [4, 'параллельно']];
  var PRIORITIES = [[0, 'под персонажем'], [1, 'как персонаж'], [2, 'над персонажем']];

  function currentMapId() {
    if (S.mapId) return Number(S.mapId);
    var snap = S.ctx && S.ctx.snapshot;
    return snap && Number(snap.mapId) ? Number(snap.mapId) : 0;
  }
  function selEventObj() {
    if (!S.map || !Array.isArray(S.map.events)) return null;
    for (var i = 0; i < S.map.events.length; i++) if (Number(S.map.events[i].id) === Number(S.selEvent)) return S.map.events[i];
    return null;
  }
  function pageVal(ev, pageIdx, key) {
    var pg = ev && ev.pages && ev.pages[pageIdx];
    if (!pg) return '';
    if (key === 'trigger') return pg.trigger;
    if (key === 'priorityType') return pg.priorityType;
    if (key === 'through') return pg.through;
    var c = pg.conditions || {};
    if (key === 'sw1v') return c.switch1Valid || c.switch1_valid;
    if (key === 'sw1') return c.switch1Id || c.switch1_id || '';
    if (key === 'sw2v') return c.switch2Valid || c.switch2_valid;
    if (key === 'sw2') return c.switch2Id || c.switch2_id || '';
    if (key === 'varv') return c.variableValid || c.variable_valid;
    if (key === 'var') return c.variableId || c.variable_id || '';
    if (key === 'varval') return c.variableValue !== undefined ? c.variableValue : (c.variable_value !== undefined ? c.variable_value : '');
    if (key === 'ssv') return c.selfSwitchValid || c.self_switch_valid;
    if (key === 'ssch') return c.selfSwitchCh || c.self_switch_ch || 'A';
    return '';
  }

  function formHtml(ev) {
    if (!ev) return '<p class="hint">' + esc(tr('Выберите событие в списке.')) + '</p>';
    var pages = Array.isArray(ev.pages) ? ev.pages : [];
    // 0.93 (FE-05): форма показывает выбранную страницу, а не всегда 0.
    var pi = S.page !== undefined ? Number(S.page) || 0 : 0;
    if (pi < 0 || pi >= pages.length) pi = 0;
    var pOpts = '';
    for (var i = 0; i < pages.length; i++) pOpts += '<option value="' + esc(i) + '"' + (i === pi ? ' selected' : '') + '>' + esc(tr('Страница') + ' ' + (i + 1)) + '</option>';
    var tOpts = '', prOpts = '';
    for (var t = 0; t < TRIGGERS.length; t++) tOpts += '<option value="' + TRIGGERS[t][0] + '"' + (Number(pageVal(ev, pi, 'trigger')) === TRIGGERS[t][0] ? ' selected' : '') + '>' + esc(tr(TRIGGERS[t][1])) + '</option>';
    for (var p = 0; p < PRIORITIES.length; p++) prOpts += '<option value="' + PRIORITIES[p][0] + '"' + (Number(pageVal(ev, pi, 'priorityType')) === PRIORITIES[p][0] ? ' selected' : '') + '>' + esc(tr(PRIORITIES[p][1])) + '</option>';
    var h = '<div class="otme-form">' +
      '<div class="otml-h"><b>' + esc(tr('Событие') + ' #' + ev.id) + '</b> ' + esc(ev.name || '') + '</div>' +
      '<div class="fields-row">' +
      '<label class="field"><span>' + esc(tr('X')) + '</span><input type="number" id="meX" min="0" max="' + esc(Math.max(0, (S.map.width || 999) - 1)) + '" value="' + esc(ev.x) + '"></label>' +
      '<label class="field"><span>' + esc(tr('Y')) + '</span><input type="number" id="meY" min="0" max="' + esc(Math.max(0, (S.map.height || 999) - 1)) + '" value="' + esc(ev.y) + '"></label>' +
      '<label class="field"><span>' + esc(tr('Название')) + '</span><input type="text" id="meName" value="' + esc(ev.name || '') + '"></label>' +
      '</div>' +
      '<div class="fields-row">' +
      '<label class="field"><span>' + esc(tr('Страница для правки')) + '</span><select id="mePage">' + pOpts + '</select></label>' +
      '<label class="field"><span>' + esc(tr('Триггер')) + '</span><select id="meTrigger">' + tOpts + '</select></label>' +
      '<label class="field"><span>' + esc(tr('Приоритет')) + '</span><select id="mePriority">' + prOpts + '</select></label>' +
      '<label class="check"><input type="checkbox" id="meThrough"' + (pageVal(ev, pi, 'through') ? ' checked' : '') + '> ' + esc(tr('Сквозь')) + '</label>' +
      '</div>' +
      '<div class="fields-row">' +
      '<label class="check"><input type="checkbox" id="meSw1v"' + (pageVal(ev, pi, 'sw1v') ? ' checked' : '') + '> ' + esc(tr('Условие: переключатель 1')) + '</label>' +
      '<label class="field"><span>#</span><input type="number" id="meSw1" min="1" value="' + esc(pageVal(ev, pi, 'sw1')) + '"></label>' +
      '<label class="check"><input type="checkbox" id="meSw2v"' + (pageVal(ev, pi, 'sw2v') ? ' checked' : '') + '> ' + esc(tr('Условие: переключатель 2')) + '</label>' +
      '<label class="field"><span>#</span><input type="number" id="meSw2" min="1" value="' + esc(pageVal(ev, pi, 'sw2')) + '"></label>' +
      '</div>' +
      '<div class="fields-row">' +
      '<label class="check"><input type="checkbox" id="meVarv"' + (pageVal(ev, pi, 'varv') ? ' checked' : '') + '> ' + esc(tr('Условие: переменная')) + '</label>' +
      '<label class="field"><span>#</span><input type="number" id="meVar" min="1" value="' + esc(pageVal(ev, pi, 'var')) + '"></label>' +
      '<label class="field"><span>≥</span><input type="number" id="meVarVal" value="' + esc(pageVal(ev, pi, 'varval')) + '"></label>' +
      '<label class="check"><input type="checkbox" id="meSsv"' + (pageVal(ev, pi, 'ssv') ? ' checked' : '') + '> ' + esc(tr('Самопереключатель')) + '</label>' +
      '<label class="field"><span>' + esc(tr('Буква')) + '</span><input type="text" id="meSsch" maxlength="1" value="' + esc(pageVal(ev, pi, 'ssch') || 'A') + '"></label>' +
      '</div>' +
      '<div class="actions">' +
      '<button type="button" class="btn" data-me="apply-file"' + (S.map.editable ? '' : ' disabled title="' + esc(tr('Файл этой карты только для чтения (RGSS: используйте live-перемещение)')) + '"') + '>' + esc(tr('Применить в файл карты (с бэкапом)')) + '</button>' +
      '<button type="button" class="btn secondary" data-me="live-move"' + ((S.engine === 'mv' || S.engine === 'mz' || S.engine === 'rgss') ? '' : ' disabled') + '>' + esc(tr('Переместить в живой игре')) + '</button>' +
      '<button type="button" class="btn secondary" data-me="tp-player">' + esc(tr('Игрок к событию')) + '</button>' +
      '</div>' +
      '<p class="hint">' + esc(tr('Правка файла карты применяется после перезахода на карту/перезапуска игры; live-кнопки меняют текущее состояние запущенной игры.')) + '</p>' +
      '</div>';
    return h;
  }

  function render() {
    if (!S.el) return;
    var m = S.maps || [];
    var mOpts = '';
    for (var i = 0; i < m.length; i++) mOpts += '<option value="' + esc(m[i].id) + '"' + (Number(m[i].id) === Number(currentMapId()) ? ' selected' : '') + '>' + esc(tr('Карта') + ' ' + m[i].id + (m[i].name ? ' — ' + m[i].name : '')) + '</option>';
    var h = '<div class="se-head">' +
      '<label class="field"><span>' + esc(tr('Карта')) + '</span><select id="meMap">' + mOpts + '</select></label>' +
      '<button type="button" class="btn small secondary" data-me="load">' + esc(tr('Загрузить карту')) + '</button>' +
      '<span class="hint">' + esc(S.msg || '') + '</span></div>';
    if (S.err) h += '<p class="hint se-err">' + esc(S.err) + '</p>';
    if (S.note) h += '<p class="hint">' + esc(tr(S.note)) + '</p>';
    if (S.map) {
      var mp = S.map;
      h += '<div class="hint">' + esc(tr('Размер') + ': ' + mp.width + '×' + mp.height) + (mp.rel ? ' · <code>' + esc(mp.rel) + '</code>' : '') +
        (mp.editable ? '' : ' · ' + esc(tr('только чтение'))) + '</div>';
      h += '<div class="otme-split"><div class="otme-list"><div class="table-wrap scroll-280"><table class="grid"><thead><tr><th>ID</th><th>' + esc(tr('Название')) + '</th><th>X</th><th>Y</th><th>' + esc(tr('Страниц')) + '</th><th>' + esc(tr('Триггер')) + '</th><th></th></tr></thead><tbody>';
      var evs = mp.events || [];
      for (var e = 0; e < evs.length; e++) {
        var ev = evs[e];
        var p0 = ev.pages && ev.pages[0];
        h += '<tr' + (Number(ev.id) === Number(S.selEvent) ? ' class="is-sel"' : '') + ' data-me-ev="' + esc(ev.id) + '">' +
          '<td>' + esc(ev.id) + '</td><td>' + esc(ev.name || '') + '</td><td>' + esc(ev.x) + '</td><td>' + esc(ev.y) + '</td>' +
          '<td>' + esc((ev.pages || []).length) + '</td><td class="hint">' + esc(p0 ? (TRIGGERS[p0.trigger] ? tr(TRIGGERS[p0.trigger][1]) : p0.trigger) : '') + '</td>' +
          '<td><button type="button" class="btn small secondary" data-me="pick" data-id="' + esc(ev.id) + '">' + esc(tr('Править')) + '</button></td></tr>';
      }
      h += '</tbody></table></div></div><div class="otme-right">' + formHtml(selEventObj()) + '</div></div>';
    } else if (!S.busy) {
      h += '<p class="hint">' + esc(tr('Нет данных карты. Нажмите «Загрузить карту».')) + '</p>';
    }
    S.el.innerHTML = h;
    bind();
  }

  function bind() {
    if (!S.el || S.el.__otmeBound) return;
    S.el.__otmeBound = true;
    S.el.addEventListener('change', function (ev) {
      if (ev.target && ev.target.id === 'meMap') { S.mapId = Number(ev.target.value) || 0; loadMap(); }
      if (ev.target && ev.target.id === 'mePage') { S.page = Number(ev.target.value) || 0; render(); }
    });
    S.el.addEventListener('click', function (ev) {
      var t = ev.target;
      while (t && t !== S.el && !(t.getAttribute && (t.getAttribute('data-me') || t.getAttribute('data-me-ev')))) t = t.parentNode;
      if (!t || t === S.el) return;
      if (t.getAttribute('data-me-ev')) { S.selEvent = Number(t.getAttribute('data-me-ev')) || 0; S.page = 0; render(); return; }
      var a = t.getAttribute('data-me');
      if (a === 'pick') { S.selEvent = Number(t.getAttribute('data-id')) || 0; S.page = 0; render(); return; }
      if (a === 'load') { S.mapId = Number((document.getElementById('meMap') || {}).value) || 0; loadMap(); return; }
      if (a === 'apply-file') { applyFile(); return; }
      if (a === 'live-move') { liveMove(); return; }
      if (a === 'tp-player') { tpPlayer(); return; }
    });
  }

  function readPageInputs(ev) {
    var pgSel = document.getElementById('mePage');
    var pi = pgSel ? Number(pgSel.value) || 0 : 0;
    var pg = (ev.pages || [])[pi] || {};
    var c = pg.conditions || {};
    var val = function (id, d) { var x = document.getElementById(id); return x ? x.value : d; };
    var chk = function (id) { var x = document.getElementById(id); return !!(x && x.checked); };
    var out = {
      index: pi,
      trigger: Number(val('meTrigger', pg.trigger)),
      priorityType: Number(val('mePriority', pg.priorityType)),
      through: chk('meThrough'),
      conditions: Object.assign({}, c, {
        switch1Valid: chk('meSw1v'), switch1Id: Number(val('meSw1', 0)) || 0,
        switch2Valid: chk('meSw2v'), switch2Id: Number(val('meSw2', 0)) || 0,
        variableValid: chk('meVarv'), variableId: Number(val('meVar', 0)) || 0,
        variableValue: Number(val('meVarVal', 0)) || 0,
        selfSwitchValid: chk('meSsv'), selfSwitchCh: String(val('meSsch', 'A') || 'A').toUpperCase().slice(0, 1)
      })
    };
    return out;
  }

  async function loadMap() {
    if (!S.exe) return;
    if (!S.mapId) S.mapId = currentMapId();
    if (!S.mapId) { S.err = tr('Карта не выбрана (игра не на карте?)'); render(); return; }
    S.busy = true; S.err = ''; S.msg = tr('Загрузка карты…'); S.note = ''; render();
    try {
      var r = await api('/api/maps/read?gameExe=' + encodeURIComponent(S.exe) + '&mapId=' + encodeURIComponent(S.mapId));
      if (r && r.ok) {
        S.map = r; S.note = r.note || ''; S.msg = tr('Событий:') + ' ' + (Array.isArray(r.events) ? r.events.length : 0);
        if (!S.selEvent && r.events && r.events.length) S.selEvent = Number(r.events[0].id);
      } else { S.map = null; S.err = (r && r.error) || tr('карта не прочитана'); S.msg = ''; }
    } catch (e) { S.err = errTxt(e); S.msg = ''; }
    S.busy = false; render();
  }

  async function applyFile() {
    var ev = selEventObj();
    if (!ev || !S.map || !S.map.editable) return;
    var x = Number((document.getElementById('meX') || {}).value);
    var y = Number((document.getElementById('meY') || {}).value);
    if (!isFinite(x) || !isFinite(y) || x < 0 || y < 0 || x >= Number(S.map.width) || y >= Number(S.map.height)) { S.err = tr('Координаты вне границ карты.'); render(); return; }
    var page = readPageInputs(ev);
    var patch = { events: {} };
    patch.events[String(ev.id)] = {
      x: Math.floor(x), y: Math.floor(y),
      name: String((document.getElementById('meName') || {}).value || ''),
      pages: [page]
    };
    var msg = tr('Записать изменения в файл карты') + ' #' + S.mapId + ' (' + tr('событие') + ' #' + ev.id + ')? ' + tr('Будет создан бэкап; изменения применятся после перезахода на карту/перезапуска игры.');
    if (typeof global.confirm === 'function' && !global.confirm(msg)) return;
    S.err = ''; S.msg = tr('Запись карты…'); render();
    try {
      var r = await api('/api/maps/patch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, mapId: Number(S.mapId), patch: patch, confirm: true })
      });
      if (r && r.ok) { S.msg = tr('Карта сохранена. Бэкап:') + ' ' + (r.backup || '—'); toast(S.msg); await loadMap(); }
      else { S.err = (r && r.error) || tr('ошибка записи карты'); S.msg = ''; render(); }
    } catch (e) { S.err = errTxt(e); S.msg = ''; render(); }
  }

  async function liveMove() {
    var ev = selEventObj();
    if (!ev) return;
    var x = Number((document.getElementById('meX') || {}).value);
    var y = Number((document.getElementById('meY') || {}).value);
    var snap = S.ctx && S.ctx.snapshot;
    if (snap && Number(snap.mapId) !== Number(S.mapId)) { S.err = tr('Live-перемещение доступно только для текущей карты игры.'); render(); return; }
    try {
      var r = await api('/api/cheat/act', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, act: 'map.eventMove', id: Number(ev.id), x: Number(x), y: Number(y), confirm: true })
      });
      if (r && r.ok) { toast(tr('Событие перемещено')); if (S.ctx && typeof S.ctx.reloadState === 'function') S.ctx.reloadState(); }
      else { S.err = (r && r.error) || tr('ошибка перемещения'); render(); }
    } catch (e) { S.err = errTxt(e); render(); }
  }

  async function tpPlayer() {
    var ev = selEventObj();
    if (!ev) return;
    try {
      var r = await api('/api/cheat/act', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, act: 'map.tpEvent', id: Number(ev.id), confirm: true })
      });
      if (r && r.ok) toast(tr('Игрок перемещён к событию'));
      else { S.err = (r && r.error) || tr('ошибка телепорта'); render(); }
    } catch (e) { S.err = errTxt(e); render(); }
  }

  async function loadMaps() {
    if (!S.exe) return;
    S.busy = true; S.err = ''; render();
    try {
      var r = await api('/api/maps/list?gameExe=' + encodeURIComponent(S.exe));
      if (r && r.ok) { S.maps = Array.isArray(r.maps) ? r.maps : []; S.note = r.note || ''; }
      else { S.maps = []; S.err = (r && r.error) || tr('список карт недоступен'); }
    } catch (e) { S.err = errTxt(e); }
    S.busy = false; render();
    if (S.maps.length) { if (!currentMapId()) S.mapId = Number(S.maps[0].id); loadMap(); }
  }

  function mount(el, ctx) {
    if (!el) return;
    S.el = el; S.ctx = ctx || {}; S.exe = String((ctx && (ctx.exe || ctx.gameExe)) || '');
    S.engine = String((ctx && ctx.engine) || '');
    S.mounted = true; S.maps = []; S.map = null; S.mapId = 0; S.selEvent = 0; S.err = ''; S.msg = '';
    S.mapId = currentMapId();
    render();
    loadMaps();
  }
  function unmount() { S.mounted = false; S.el = null; }
  global.OTMapEditor = { mount: mount, unmount: unmount };
})(window);
