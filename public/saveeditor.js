'use strict';
// ============================================================
// OpenTranslator 0.92 — «Редактор сохранений» (вкладка Инструменты).
// window.OTSaveEditor = { init(), refresh() }
//
// Список сохранений выбранной игры (/api/saves/list), просмотр/правка
// (/api/saves/read, /api/saves/write с confirm:true и обязательным
// бэкапом), список бэкапов и восстановление (/api/saves/backups,
// /api/saves/restore). Поддержка форматов — server/saveeditor.js:
// MV/MZ (.rpgsave LZ/JSON), RGSS (.rxdata/.rvdata/.rvdata2 Marshal),
// Ren'Py zip (json-метаданные; pickle — только бэкап/восстановление),
// generic JSON/бинарь.
// ============================================================
(function (global) {
  'use strict';
  var S = { inited: false, el: null, exe: '', saves: [], selId: '', doc: null, meta: null,
    msg: '', err: '', backups: [], loading: false, busy: false, note: '' };

  function esc(s) {
    if (typeof global.esc === 'function') { try { return global.esc(String(s == null ? '' : s)); } catch (e) { /* fallback */ } }
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; });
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
  function toast(m, t) { if (typeof global.toast === 'function') { try { global.toast(m, t); return; } catch (e) { /* noop */ } } }

  function games() {
    try { return Array.isArray(global.libGames) ? global.libGames : (typeof libGames !== 'undefined' && Array.isArray(libGames) ? libGames : []); }
    catch (e) { return []; }
  }
  function selectedExe() {
    if (S.exe) return S.exe;
    try {
      if (typeof selectedGame !== 'undefined' && selectedGame && selectedGame.exe) return String(selectedGame.exe);
    } catch (e) { /* noop */ }
    return '';
  }
  function sizeTxt(n) {
    var b = Number(n) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1024 / 1024).toFixed(2) + ' MB';
  }
  function fmtTxt(f) {
    return ({ json: 'JSON', lzjson: 'LZString', rgssmarshal: 'RGSS Marshal', renpyzip: "Ren'Py ZIP", binary: tr('бинарь'), raw: tr('сырой') })[f] || String(f || '—');
  }
  function infoTxt(info) {
    if (!info || typeof info !== 'object') return '';
    var p = [];
    if (info.mapId !== undefined && info.mapId !== null) p.push(tr('карта') + ' ' + info.mapId);
    if (info.gold !== undefined && info.gold !== null) p.push(tr('золото') + ' ' + info.gold);
    if (info.playtime !== undefined && info.playtime !== null) p.push(tr('время') + ' ' + info.playtime);
    if (info.partySize !== undefined) p.push(tr('отряд') + ' ' + info.partySize);
    if (info.switchesOn !== undefined) p.push(tr('переключателей вкл') + ' ' + info.switchesOn);
    if (info.variablesNonZero !== undefined) p.push(tr('переменных != 0') + ' ' + info.variablesNonZero);
    if (info.savedAt) p.push(String(info.savedAt));
    return p.join(' · ');
  }

  function outerHtml() {
    var gs = games();
    var opts = '<option value="">' + esc(tr('— выберите игру —')) + '</option>';
    for (var i = 0; i < gs.length; i++) {
      var g = gs[i];
      if (!g || !g.exe) continue;
      opts += '<option value="' + esc(g.exe) + '"' + (String(g.exe) === String(selectedExe()) ? ' selected' : '') + '>' + esc(g.name || g.exe) + '</option>';
    }
    var h = '<div class="se-head">' +
      '<label class="field"><span>' + esc(tr('Игра')) + '</span><select id="seGame">' + opts + '</select></label>' +
      '<button type="button" class="btn small secondary" data-se="refresh">' + esc(tr('Обновить список')) + '</button>' +
      '<span class="hint" id="seMsg">' + esc(S.msg || '') + '</span></div>';
    h += '<p class="hint">' + esc(tr('Сохранения читаются из папки игры. Перед записью сервер делает резервную копию; изменение — только после подтверждения.')) + '</p>';
    if (S.err) h += '<p class="hint se-err">' + esc(S.err) + '</p>';
    if (S.saves.length) {
      h += '<div class="table-wrap scroll-260"><table class="grid"><thead><tr><th>' + esc(tr('Слот')) + '</th><th>' + esc(tr('Файл')) + '</th><th>' + esc(tr('Формат')) + '</th><th>' + esc(tr('Размер')) + '</th><th>' + esc(tr('Правка')) + '</th><th>' + esc(tr('Сводка')) + '</th><th></th></tr></thead><tbody>';
      for (var s = 0; s < S.saves.length; s++) {
        var sv = S.saves[s];
        h += '<tr' + (sv.id === S.selId ? ' class="is-sel"' : '') + '>' +
          '<td>' + esc(sv.slot === undefined || sv.slot === null ? '—' : sv.slot) + '</td>' +
          '<td><code>' + esc(sv.rel || sv.file || '') + '</code></td>' +
          '<td>' + esc(fmtTxt(sv.format)) + '</td>' +
          '<td>' + esc(sizeTxt(sv.size)) + '</td>' +
          '<td>' + (sv.editable ? '✓' : '—') + (sv.note ? '<div class="hint">' + esc(tr(sv.note)) + '</div>' : '') + '</td>' +
          '<td class="hint">' + esc(infoTxt(sv.info)) + '</td>' +
          '<td><button type="button" class="btn small secondary" data-se="open" data-id="' + esc(sv.id) + '">' + esc(tr('Открыть')) + '</button></td>' +
          '</tr>';
      }
      h += '</tbody></table></div>';
    } else if (selectedExe() && !S.loading) {
      h += '<p class="hint">' + esc(tr('Сохранений не найдено.')) + '</p>';
    }
    if (S.doc) {
      var d = S.doc;
      h += '<div class="se-editor"><h4 class="otml-h">' + esc(d.rel || d.save && (d.save.rel || d.save.file) || S.selId) + ' · ' + esc(fmtTxt(d.format)) + '</h4>';
      if (d.note) h += '<p class="hint">' + esc(tr(d.note)) + '</p>';
      if (d.reason) h += '<p class="hint se-err">' + esc(tr(d.reason)) + '</p>';
      if (d.meta && typeof d.meta === 'object' && Object.keys(d.meta).length) {
        h += '<details class="more"><summary>' + esc(tr('Метаданные')) + '</summary><pre class="out scroll-200">' + esc(JSON.stringify(d.meta, null, 2)) + '</pre></details>';
      }
      if (d.editable) {
        h += '<textarea id="seText" rows="14" spellcheck="false" class="se-textarea">' + esc(d.text || '') + '</textarea>' +
          '<div class="actions"><button type="button" class="btn" data-se="save">' + esc(tr('Сохранить в слот (с бэкапом)')) + '</button>' +
          '<button type="button" class="btn secondary" data-se="reload">' + esc(tr('Перечитать')) + '</button></div>';
      } else {
        h += '<pre class="out scroll-260">' + esc(d.text || (d.json !== undefined ? JSON.stringify(d.json, null, 2) : tr('Просмотр недоступен'))) + '</pre>' +
          '<p class="hint">' + esc(tr('Этот формат только для чтения/резервных копий; правка переменных недоступна.')) + '</p>';
      }
      h += '</div>';
    }
    if (S.backups.length) {
      h += '<details class="more"><summary>' + esc(tr('Резервные копии') + ' (' + S.backups.length + ')') + '</summary><div class="table-wrap scroll-200"><table class="grid"><thead><tr><th>' + esc(tr('Когда')) + '</th><th>' + esc(tr('Файл')) + '</th><th>' + esc(tr('Размер')) + '</th><th></th></tr></thead><tbody>';
      for (var b = 0; b < S.backups.length; b++) {
        var bk = S.backups[b];
        h += '<tr><td class="hint">' + esc(bk.ts || bk.rel || '') + '</td><td><code>' + esc(bk.rel || bk.relPath || '') + '</code></td><td>' + esc(sizeTxt(bk.size)) + '</td>' +
          '<td><button type="button" class="btn small secondary" data-se="restore" data-rel="' + esc(bk.rel || '') + '">' + esc(tr('Восстановить')) + '</button></td></tr>';
      }
      h += '</tbody></table></div></details>';
    }
    return h;
  }

  function container() { return S.el || document.getElementById('saveEditorPanel'); }
  function render(el) {
    el = el || container();
    if (!el) return;
    el.innerHTML = outerHtml();
    bind(el);
  }

  function bind(el) {
    if (el.__otseBound) return;
    el.__otseBound = true;
    el.addEventListener('change', function (ev) {
      if (ev.target && ev.target.id === 'seGame') {
        S.exe = String(ev.target.value || ''); S.saves = []; S.selId = ''; S.doc = null; S.backups = []; S.err = ''; S.msg = '';
        if (S.exe) loadList(); else render();
      }
    });
    el.addEventListener('click', function (ev) {
      var t = ev.target;
      while (t && t !== el && !(t.getAttribute && t.getAttribute('data-se'))) t = t.parentNode;
      if (!t || t === el) return;
      var act = t.getAttribute('data-se');
      if (act === 'refresh') { S.exe = currentSelectExe(); if (S.exe) loadList(); else render(); return; }
      if (act === 'open') { openSave(t.getAttribute('data-id')); return; }
      if (act === 'save') { saveDoc(); return; }
      if (act === 'reload') { if (S.selId) openSave(S.selId); return; }
      if (act === 'restore') { restoreBackup(t.getAttribute('data-rel')); return; }
    });
  }
  function currentSelectExe() {
    var sel = document.getElementById('seGame');
    if (sel && sel.value) return String(sel.value);
    return selectedExe();
  }

  async function loadList() {
    S.exe = S.exe || selectedExe();
    if (!S.exe) { render(); return; }
    S.loading = true; S.err = ''; S.msg = tr('Загрузка списка сохранений…');
    render();
    try {
      var r = await api('/api/saves/list?gameExe=' + encodeURIComponent(S.exe));
      if (r && r.ok) {
        S.saves = Array.isArray(r.saves) ? r.saves : [];
        S.msg = tr('Найдено сохранений:') + ' ' + S.saves.length;
      } else { S.saves = []; S.err = (r && r.error) || tr('не удалось получить список'); }
      try {
        var rb = await api('/api/saves/backups?gameExe=' + encodeURIComponent(S.exe));
        S.backups = (rb && Array.isArray(rb.backups)) ? rb.backups : [];
      } catch (e) { S.backups = []; }
    } catch (e) { S.err = errTxt(e); }
    S.loading = false;
    render();
  }

  async function openSave(id) {
    if (!id) return;
    S.selId = String(id); S.msg = tr('Чтение сохранения…'); S.err = ''; render();
    try {
      var r = await api('/api/saves/read?gameExe=' + encodeURIComponent(S.exe) + '&id=' + encodeURIComponent(id));
      if (r && r.ok) {
        S.doc = r;
        if (!r.text) r.text = r.json !== undefined ? JSON.stringify(r.json, null, 2) : '';
        if (r.json !== undefined && r.text === '') r.text = JSON.stringify(r.json, null, 2);
      } else { S.doc = null; S.err = (r && r.error) || tr('не удалось прочитать слот'); }
    } catch (e) { S.err = errTxt(e); }
    S.msg = '';
    render();
  }

  async function saveDoc() {
    if (!S.selId || !S.exe) return;
    var ta = document.getElementById('seText');
    if (!ta) return;
    var txt = String(ta.value || '');
    var d = S.doc || {};
    // Для JSON-форматов проверяем синтаксис до запроса (сервер проверит ещё раз).
    if (d.format === 'json' || d.format === 'lzjson' || (d.editable && (d.text || '').trim().charAt(0) === '{')) {
      try { JSON.parse(txt); } catch (e) { S.err = tr('Ошибка JSON:') + ' ' + errTxt(e); render(); return; }
    }
    var msg = tr('Записать сохранение') + ' ' + (d.rel || S.selId) + '? ' + tr('Будет создана резервная копия.');
    if (typeof global.confirm === 'function' && !global.confirm(msg)) return;
    if (S.busy) return;
    S.busy = true; S.msg = tr('Сохранение…'); S.err = ''; render();
    try {
      var r = await api('/api/saves/write', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, id: S.selId, text: txt, confirm: true })
      });
      if (r && r.ok) { S.msg = tr('Сохранено. Резервная копия:') + ' ' + (r.backup || '—'); toast(S.msg); await loadList(); if (S.selId) await openSave(S.selId); }
      else { S.err = (r && r.error) || tr('ошибка записи'); if (r && r.status === 'confirm_required') S.err = tr('Требуется подтверждение.'); }
    } catch (e) { S.err = errTxt(e); }
    S.busy = false;
    render();
  }

  async function restoreBackup(rel) {
    if (!rel || !S.exe) return;
    var msg = tr('Восстановить сохранение из резервной копии') + ' ' + rel + '? ' + tr('Текущий файл тоже будет сохранён в бэкап.');
    if (typeof global.confirm === 'function' && !global.confirm(msg)) return;
    try {
      var r = await api('/api/saves/restore', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameExe: S.exe, rel: rel, confirm: true })
      });
      if (r && r.ok) { S.msg = tr('Восстановлено из бэкапа'); toast(S.msg); await loadList(); if (S.selId) await openSave(S.selId); }
      else { S.err = (r && r.error) || tr('ошибка восстановления'); render(); }
    } catch (e) { S.err = errTxt(e); render(); }
  }

  function init() {
    var el = document.getElementById('saveEditorPanel');
    if (!el) return;
    // 0.93 (FE-04): возвращаем контейнер вкладки «Инструменты» — после mount()
    // из центра читов синглтон S.el оставался на его (уже удалённой) карточке.
    S.el = el;
    if (S.inited) { render(el); return; }
    S.inited = true;
    S.exe = selectedExe();
    render(el);
  }
  function refresh() {
    init();
    if (!S.inited) return;
    var sel = document.getElementById('seGame');
    // Подхватить выбранную в Библиотеке игру, если пользователь ещё не выбирал вручную.
    if (!S.exe) S.exe = selectedExe();
    if (S.exe && !S.saves.length) loadList(); else render();
    if (sel && S.exe && sel.value !== S.exe) { sel.value = S.exe; }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(init, 600); });
  else setTimeout(init, 600);
  function mount(el, ctx) {
    if (!el) return;
    S.el = el; S.exe = String((ctx && (ctx.exe || ctx.gameExe)) || selectedExe());
    S.saves = []; S.selId = ''; S.doc = null; S.backups = []; S.err = ''; S.msg = '';
    render(el);
    if (S.exe) loadList();
  }
  global.OTSaveEditor = { init: init, refresh: refresh, loadList: loadList, mount: mount, state: function () { return S; } };
})(window);
