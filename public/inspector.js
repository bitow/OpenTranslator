'use strict';
// ============================================================
// OpenTranslator 0.87 — «Инспектор» (вкладка MCenter).
// Самодостаточный модуль без зависимостей:
//   window.OTInspector = { mount(el, ctx), onSnapshot(snap), unmount() }
//
// Три зоны: категории (слева), поиск + список (в центре), карточка
// объекта (справа). Данные — только с /api/inspector/*; изменения —
// только штатные действия игры через ctx.act (штатный маршрут действий).
// Все имена/описания/команды игры вставляются в разметку ТОЛЬКО через
// ctx.esc; никаких inline-обработчиков и исполнения кода/скриптов.
// Предпросмотр ничего не меняет; активация условий и запуск события —
// только после подтверждения (confirm) и только с confirm:true.
// ============================================================
(function () {
  'use strict';

  // ---------- словари подписей ----------
  const CATS = [
    ['actor', 'Персонажи'],
    ['skill', 'Навыки'],
    ['state', 'Состояния'],
    ['item', 'Предметы'],
    ['weapon', 'Оружие'],
    ['armor', 'Броня'],
    ['map', 'Карты'],
    ['variable', 'Переменные'],
    ['switch', 'Переключатели'],
    ['class', 'Классы'],
    ['common_event', 'Общие события']
  ];
  const TYPE_RU = {
    actor: 'Персонаж', skill: 'Навык', state: 'Состояние', item: 'Предмет',
    weapon: 'Оружие', armor: 'Броня', map: 'Карта', event: 'Событие',
    class: 'Класс', common_event: 'Общее событие', switch: 'Переключатель', variable: 'Переменная'
  };
  const COND_TYPE_RU = {
    switch: 'Переключатель', variable: 'Переменная', self_switch: 'Self-переключатель',
    item: 'Предмет', weapon: 'Оружие', armor: 'Броня', actor: 'Персонаж', gold: 'Золото',
    skill: 'Навык', state: 'Состояние', level: 'Уровень', unknown: 'Неизвестно'
  };
  const TRIG_RU = { 0: 'Действие', 1: 'Касание игроком', 2: 'Касание событием', 3: 'Автозапуск', 4: 'Параллельно' };
  const CHILD_RU = {
    skills: 'Навыки', states: 'Состояния', equips: 'Экипировка', learnableSkills: 'Изучаемые навыки',
    pages: 'Страницы', events: 'События', effects: 'Эффекты', traits: 'Особенности',
    learners: 'Кто изучает', immunityItems: 'Иммунитет к предметам'
  };
  const REL_RU = {
    page_condition: 'условие страницы', command: 'команда', teaches: 'обучает',
    adds_state: 'накладывает состояние', drops: 'выдаёт предмет', on_map: 'на карте',
    uses_skill: 'использует навык', grants_item: 'даёт предмет', learn_requires: 'требует изучения'
  };
  const REASON_RU = {
    require_game_event: 'Требует выполнения игрового события',
    requires_game_event: 'Требует выполнения игрового события',
    not_current_map: 'Только для текущей карты',
    unsupported: 'Не поддерживается этим движком',
    not_activatable: 'Нельзя активировать напрямую'
  };
  const OP_RU = { eq: '=', gte: '≥', lte: '≤', neq: '≠', gt: '>', lt: '<', on: 'вкл', off: 'выкл', has: 'есть', in_party: 'в партии', learned: 'изучен' };
  const DIR_ROW = { 2: 0, 4: 1, 6: 2, 8: 3 };
  const PICK_TYPES = ['actor', 'skill', 'state', 'item', 'weapon', 'armor', 'map', 'class', 'common_event', 'switch', 'variable'];

  // ---------- состояние модуля (живёт между mount-ами) ----------
  const S = {
    mounted: false, el: null, ctx: null,
    exe: '', engine: '', snap: null,
    caps: null, capsFor: '', capsEngine: '', capsErr: '', capsLoading: false, capsBusy: '',
    type: 'actor', q: '',
    list: [], listTotal: 0, listLoading: false, listErr: '', listSeq: 0, listTimer: null,
    sel: null, entity: null, entityErr: '', entityLoading: false, silentBusy: false, history: [],
    historyLoading: false, histSeq: 0,
    relations: null, relErr: '', preview: null, previewErr: '',
    entSeq: 0, liveTimer: null,
    status: '', statusType: '', busy: false,
    page: null, pageKey: '', pageTouched: false, dir: null, dirKey: '', animOn: true,
    openSec: {}, formVals: {},
    cat: {},
    dom: {}, bind: null, renderedKey: ''
  };

  // ---------- утилиты ----------
  function tr(s) {
    try { return (S.ctx && typeof S.ctx.tr === 'function') ? S.ctx.tr(String(s)) : String(s); }
    catch (e) { return String(s); }
  }
  // Все данные игры — только через ctx.esc (запасной вариант экранирует сам).
  function esc(s) {
    const v = (s === null || s === undefined) ? '' : String(s);
    if (S.ctx && typeof S.ctx.esc === 'function') {
      try { return String(S.ctx.esc(v)); } catch (e) { /* ниже */ }
    }
    return v.replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function toast(msg, type) {
    try { if (S.ctx && typeof S.ctx.toast === 'function') S.ctx.toast(String(msg), type || undefined); }
    catch (e) { /* noop */ }
  }
  // Подтверждение: ctx.confirm может вернуть boolean (window.confirm)
  // ИЛИ Promise<boolean> (модалка otConfirm приложения) — оба варианта.
  function confirmDlg(msg) {
    try {
      if (S.ctx && typeof S.ctx.confirm === 'function') {
        const r = S.ctx.confirm(String(msg));
        return (r && typeof r.then === 'function') ? r : !!r;
      }
      return !!window.confirm(String(msg));
    } catch (e) { return false; }
  }
  function promptDlg(msg, def) {
    try {
      if (S.ctx && typeof S.ctx.prompt === 'function') return S.ctx.prompt(String(msg), def == null ? '' : String(def));
      return window.prompt(String(msg), def == null ? '' : String(def));
    } catch (e) { return null; }
  }
  function apiGet(path) { return S.ctx.api(path); }
  function apiPost(path, body) {
    return S.ctx.api(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
  }

  function int(v, d) {
    const n = Math.trunc(Number(v));
    return isFinite(n) ? n : (d === undefined ? 0 : d);
  }
  // 0.87-фикс (аудит): id сущности — число для MV/MZ/RGSS, но у Ren'Py
  // переменные адресуются именем-строкой ('money', 'persistent.flag').
  // Раньше int(id,0) превращал имя в 0 — клик по строке списка ничего не открывал.
  function idOf(v) {
    if (typeof v === 'string') {
      const s = v.trim();
      if (s && !/^-?\d+$/.test(s)) return s;      // строковый id (Ren'Py)
      const n = Math.trunc(Number(s));
      return isFinite(n) ? n : 0;
    }
    const n = Math.trunc(Number(v));
    return isFinite(n) ? n : 0;
  }
  function idIsValid(v) {
    return (typeof v === 'number' && v > 0) || (typeof v === 'string' && v !== '');
  }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function countOf(v) {
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'number' && isFinite(v)) return Math.max(0, Math.trunc(v));
    if (v && typeof v === 'object') return Object.keys(v).length;
    return 0;
  }
  function fmtVal(v) {
    if (v === null || v === undefined) return '—';
    if (typeof v === 'boolean') return v ? tr('вкл') : tr('выкл');
    if (typeof v === 'number') return String(v);
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return v.map(fmtVal).join(', ');
    if (typeof v === 'object') {
      const keys = Object.keys(v);
      if (keys.length === 1 && keys[0] === 'value') return fmtVal(v.value);
      const parts = [];
      for (const k of keys.slice(0, 6)) {
        const x = v[k];
        if (x === null || x === undefined || typeof x === 'object') continue;
        parts.push(k + ': ' + fmtVal(x));
      }
      if (parts.length) return parts.join(', ');
      try { return JSON.stringify(v).slice(0, 80); } catch (e) { return '…'; }
    }
    return String(v);
  }
  function summarize(it) {
    if (!it || typeof it !== 'object') return fmtVal(it);
    const keys = Object.keys(it);
    const parts = [];
    for (const k of keys) {
      const v = it[k];
      if (v === null || v === undefined || typeof v === 'object' || typeof v === 'function') continue;
      if (k === 'icon') continue;
      parts.push(k + ': ' + String(v).slice(0, 40));
      if (parts.length >= 5) break;
    }
    return parts.join(' · ') || '…';
  }
  function reasonText(code) {
    if (!code) return '';
    const k = String(code);
    if (REASON_RU[k]) return tr(REASON_RU[k]);
    return tr(k);
  }
  function capsTitle() {
    const notes = (S.caps && Array.isArray(S.caps.notes)) ? S.caps.notes.filter(Boolean).slice(0, 2).join('; ') : '';
    return notes || tr('Недоступно для этого движка');
  }

  // ---------- параметры сущности ----------
  function pget(e, key) {
    const arr = (e && Array.isArray(e.parameters)) ? e.parameters : [];
    for (const p of arr) if (p && String(p.key) === String(key)) return p.value;
    return undefined;
  }

  // ---------- выбор / ключи ----------
  function selKeyOf(sel) {
    if (!sel) return '';
    return [String(sel.type || ''), String(idOf(sel.id)), int(sel.mapId, 0), int(sel.eventId, 0)].join(':');
  }
  function targetOf(sel) {
    if (!sel) return null;
    return { type: String(sel.type || ''), id: idOf(sel.id), mapId: int(sel.mapId, 0), eventId: int(sel.eventId, 0) };
  }
  function entityQs(sel) {
    const p = [
      'gameExe=' + encodeURIComponent(S.exe),
      'type=' + encodeURIComponent(String(sel.type || '')),
      'id=' + encodeURIComponent(String(idOf(sel.id)))
    ];
    if (sel.mapId) p.push('mapId=' + encodeURIComponent(int(sel.mapId, 0)));
    if (sel.eventId) p.push('eventId=' + encodeURIComponent(int(sel.eventId, 0)));
    return p.join('&');
  }
  function assetUrl(file) {
    if (!S.exe) return '';
    return '/api/inspector/asset?gameExe=' + encodeURIComponent(S.exe) + '&file=' + encodeURIComponent(String(file));
  }

  // ---------- иконки и спрайты (CSS background-image + position) ----------
  function spritePos(img, cell) {
    const ci = clamp(int(img && img.characterIndex, 0), 0, 7);
    const dir = int(img && img.direction, 2);
    const row = (DIR_ROW[dir] === undefined) ? 0 : DIR_ROW[dir];
    let col = int(img && img.pattern, 0);
    col = clamp(col, 0, 2);
    const bx = (ci % 4) * 3, by = Math.floor(ci / 4) * 4;
    return { x: (bx + col) * cell, y: (by + row) * cell, col: col, row: row, bx: bx, by: by };
  }
  function iconHtml(icon, size) {
    const cell = int(size, 24) || 24;
    if (!icon || typeof icon !== 'object') return '';
    if (icon.set === 'IconSet' && icon.index !== null && icon.index !== undefined && isFinite(Number(icon.index)) && Number(icon.index) >= 0) {
      const idx = Math.floor(Number(icon.index));
      const col = idx % 16, row = Math.floor(idx / 16);
      const url = assetUrl('img/system/IconSet.png');
      if (!url) return '';
      const st = 'width:' + cell + 'px;height:' + cell + 'px;background-size:' + (cell * 16) + 'px ' + (cell * 12) + 'px;background-position:-' + (col * cell) + 'px -' + (row * cell) + 'px';
      return '<span class="oti-ico" aria-hidden="true" style="' + st + '" data-oti-img="' + esc(url) + '"></span>';
    }
    if (icon.characterName) {
      const url = assetUrl('img/characters/' + String(icon.characterName) + '.png');
      if (!url) return '';
      const pos = spritePos(icon, cell);
      const st = 'width:' + cell + 'px;height:' + cell + 'px;background-size:' + (cell * 12) + 'px ' + (cell * 8) + 'px;background-position:-' + pos.x + 'px -' + pos.y + 'px';
      return '<span class="oti-ico" aria-hidden="true" style="' + st + '" data-oti-img="' + esc(url) + '"></span>';
    }
    return '';
  }
  function spriteHtml(image) {
    const name = image && image.characterName;
    if (!name) return '';
    const url = assetUrl('img/characters/' + String(name) + '.png');
    if (!url) return '';
    const cell = 96;
    const dir = S.dir != null ? int(S.dir, 2) : int(image.direction, 2);
    const img = { characterIndex: image.characterIndex, direction: dir, pattern: image.pattern };
    const pos = spritePos(img, cell);
    const rowY = (pos.by + pos.row) * cell;
    const st = 'width:' + cell + 'px;height:' + cell + 'px;background-size:' + (cell * 12) + 'px ' + (cell * 8) + 'px;background-position-y:-' + rowY + 'px;--oti-sx:-' + pos.x + 'px;--oti-fw:' + cell + 'px';
    return '<span class="oti-sprite' + (S.animOn ? ' oti-anim' : '') + '" role="img" aria-label="' + esc(tr('Спрайт события')) + '" style="' + st + '" data-oti-img="' + esc(url) + '"></span>';
  }

  // ---------- статус карточки ----------
  function statusBlockHtml() {
    const busy = S.busy || (S.entityLoading && !S.silentBusy);
    const txt = S.status || (busy ? tr('Загрузка…') : '');
    if (!busy && !txt) return '';
    const cls = S.statusType === 'bad' ? ' bad' : (S.statusType === 'ok' ? ' ok' : '');
    return '<div class="oti-status' + cls + '" role="status" aria-live="polite">' +
      (busy ? '<span class="oti-spin" aria-hidden="true"></span>' : '') +
      '<span>' + esc(txt) + '</span></div>';
  }
  function setStatus(text, kind) {
    S.status = String(text == null ? '' : text);
    S.statusType = kind || '';
    renderCard();
  }

  // ---------- оболочка ----------
  function buildShell() {
    const root = S.el;
    root.innerHTML =
      '<div class="oti-wrap">' +
        '<div class="oti-caps hint" data-oti-caps></div>' +
        '<div class="oti-grid">' +
          '<aside class="oti-cats" role="tablist" aria-label="' + esc(tr('Категории')) + '" data-oti-cats></aside>' +
          '<section class="oti-mid">' +
            '<div class="oti-search">' +
              '<input type="search" class="oti-q" data-oti-input="q" autocomplete="off" placeholder="' + esc(tr('Поиск') + '…') + '" aria-label="' + esc(tr('Поиск')) + '">' +
            '</div>' +
            '<div class="oti-list-info hint" data-oti-listinfo></div>' +
            '<div class="oti-list" data-oti-list role="listbox" aria-label="' + esc(tr('Список объектов')) + '"></div>' +
          '</section>' +
          '<section class="oti-card" data-oti-card aria-live="polite"></section>' +
        '</div>' +
      '</div>';
    S.dom = {
      caps: root.querySelector('[data-oti-caps]'),
      cats: root.querySelector('[data-oti-cats]'),
      q: root.querySelector('[data-oti-input="q"]'),
      listInfo: root.querySelector('[data-oti-listinfo]'),
      list: root.querySelector('[data-oti-list]'),
      card: root.querySelector('[data-oti-card]')
    };
    if (S.dom.q) S.dom.q.value = S.q || '';
  }

  function renderCaps() {
    const el = S.dom.caps;
    if (!el) return;
    if (!S.exe) { el.innerHTML = ''; return; }
    let h = '<span class="oti-badge">' + esc(tr('Движок')) + ': ' + esc(S.capsEngine || S.engine || '—') + '</span>';
    if (S.caps) {
      const c = S.caps;
      h += capBadge('Просмотр', c.canInspect === true);
      h += capBadge('Предпросмотр', c.canPreview === true);
      h += capBadge('Симуляция', c.canSimulate === true);
      h += capBadge('Активация условий', c.canActivateCondition === true);
      h += capBadge('Изменение', c.canEdit === true);
      h += capBadge('Откат снимком', c.canRestore === true);
      const notes = Array.isArray(c.notes) ? c.notes.filter(Boolean) : [];
      if (notes.length) h += '<div class="oti-notes hint">' + esc(notes.slice(0, 4).join(' · ')) + '</div>';
      if (c.canInspect === false) h += '<div class="oti-notes hint bad">' + esc(tr('Просмотр недоступен для этого движка')) + '</div>';
    } else if (S.capsErr) {
      h += '<span class="oti-bad">' + esc(tr('Ошибка') + ': ' + S.capsErr) + '</span> ' +
        '<button type="button" class="btn small secondary" data-oti="caps-reload">' + esc(tr('Повторить')) + '</button>';
    } else {
      h += '<span class="oti-inline-load"><span class="oti-spin" aria-hidden="true"></span> ' + esc(tr('Загрузка…')) + '</span>';
    }
    el.innerHTML = h;
  }
  function capBadge(label, ok) {
    return '<span class="oti-badge' + (ok ? ' ok' : '') + '">' + esc(tr(label)) + (ok ? ' ✓' : ' —') + '</span>';
  }

  function renderCats() {
    const el = S.dom.cats;
    if (!el) return;
    let h = '';
    for (const c of CATS) {
      const on = c[0] === S.type;
      h += '<button type="button" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" class="oti-cat' + (on ? ' sel' : '') +
        '" data-oti="cat" data-type="' + esc(c[0]) + '">' + esc(tr(c[1])) + '</button>';
    }
    el.innerHTML = h;
  }

  function renderListInfo() {
    const el = S.dom.listInfo;
    if (!el) return;
    el.className = 'oti-list-info hint';
    if (!S.exe) { el.textContent = ''; return; }
    if (S.listLoading) {
      el.innerHTML = '<span class="oti-spin" aria-hidden="true"></span> ' + esc(tr('Загрузка…'));
      return;
    }
    if (S.listErr) {
      el.className = 'oti-list-info hint bad';
      el.textContent = tr('Ошибка') + ': ' + S.listErr;
      return;
    }
    const n = S.list.length, t = S.listTotal || n;
    if (!n) { el.textContent = tr('Записей нет.'); return; }
    el.textContent = (n < t) ? (String(n) + ' / ' + String(t)) : (tr('записей') + ': ' + String(t));
  }

  function renderList() {
    const el = S.dom.list;
    if (!el) return;
    renderListInfo();
    if (S.listLoading && !S.list.length) {
      el.innerHTML = '<p class="hint oti-pad">' + esc(tr('Загрузка…')) + '</p>';
      return;
    }
    if (!S.list.length) {
      el.innerHTML = '<p class="hint oti-pad">' + esc(tr('Записей нет.')) + '</p>';
      return;
    }
    let h = '';
    const sel = S.sel;
    for (const it of S.list) {
      if (!it || typeof it !== 'object') continue;
      const id = idOf(it.id);
      const name = it.name || it.originalName || ('#' + id);
      const on = !!(sel && sel.type === S.type && !sel.eventId && String(idOf(sel.id)) === String(id));
      const sub = it.subtitle || ((it.originalName && it.originalName !== name) ? it.originalName : '');
      h += '<button type="button" role="option" aria-selected="' + (on ? 'true' : 'false') + '" class="oti-item' +
        (on ? ' sel' : '') + (it.supported === false ? ' oti-unsup' : '') +
        '" data-oti="pick" data-type="' + esc(S.type) + '" data-id="' + esc(id) + '" title="' + esc(name + ' #' + id) + '">' +
        iconHtml(it.icon, 24) +
        '<span class="oti-nm">' + esc(name) + '</span>' +
        (sub ? '<span class="oti-sub">' + esc(sub) + '</span>' : '') +
        '<span class="oti-id">' + esc(id) + '</span>' +
        '</button>';
    }
    el.innerHTML = h;
    // 0.89 QA: иконки строк (IconSet/персонажи) — та же подстановка background-image,
    // что и в карточке: раньше для списка не вызывалась, иконки не загружались.
    applyCardAssets(el);
  }

  function applyListSel() {
    const el = S.dom.list;
    if (!el) return;
    const sel = S.sel;
    const btns = el.querySelectorAll('.oti-item');
    for (const b of btns) {
      const on = !!(sel && !sel.eventId && b.getAttribute('data-type') === sel.type && String(idOf(b.getAttribute('data-id'))) === String(idOf(sel.id)));
      b.classList.toggle('sel', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }

  // ---------- условия ----------
  function reqText(c) {
    let op = c.operator ? (OP_RU[c.operator] ? tr(OP_RU[c.operator]) : String(c.operator)) : '';
    const req = c.required;
    let r = '';
    if (req === null || req === undefined) r = '';
    else if (Array.isArray(req)) r = req.map(fmtVal).join(', ');
    else if (typeof req !== 'object') r = fmtVal(req);
    else {
      const parts = [];
      let hasMin = false, hasMax = false;
      for (const k of Object.keys(req)) {
        const v = req[k];
        if (v === null || v === undefined) continue;
        if (k === 'inParty') parts.push(v ? tr('в партии') : tr('не в партии'));
        else if (k === 'value') parts.push(fmtVal(v));
        else if (k === 'min') { parts.unshift(fmtVal(v)); hasMin = true; }
        else if (k === 'max') { parts.push(fmtVal(v)); hasMax = true; }
        else parts.push(k + ': ' + fmtVal(v));
      }
      r = parts.join(', ');
      if (!op && hasMin) op = '≥';
      else if (!op && hasMax) op = '≤';
    }
    return (op && r) ? (op + ' ' + r) : (r || op);
  }
  function condTarget(c) {
    if (!c || typeof c !== 'object') return null;
    const t = String(c.type || '');
    const idRef = int(c.idRef, 0);
    const sel = S.sel || {};
    const req = (c.required && typeof c.required === 'object') ? c.required : {};
    if (['switch', 'variable', 'item', 'weapon', 'armor', 'actor', 'skill', 'state'].indexOf(t) >= 0) {
      if (idRef > 0) return { type: t, id: idRef };
      if (t === 'actor' && int(req.actorId, 0) > 0) return { type: 'actor', id: int(req.actorId, 0) };
      return null;
    }
    if (t === 'level') {
      const aid = int(req.actorId || idRef, 0);
      return aid > 0 ? { type: 'actor', id: aid } : null;
    }
    if (t === 'self_switch') {
      if (sel.type === 'event' && sel.mapId && sel.eventId) {
        return { type: 'event', id: int(sel.eventId, 0), mapId: int(sel.mapId, 0), eventId: int(sel.eventId, 0) };
      }
      if (sel.type === 'map') {
        const raw = (c.raw && typeof c.raw === 'object') ? c.raw : {};
        const eid = int(raw.eventId || raw.event || idRef, 0);
        if (eid > 0) return { type: 'event', id: eid, mapId: int(sel.id, 0), eventId: eid };
      }
      return null;
    }
    return null;
  }
  function condRowHtml(c, idx) {
    if (!c || typeof c !== 'object') return '';
    const met = c.met === true ? 'true' : (c.met === false ? 'false' : 'null');
    const ic = met === 'true' ? '✓' : (met === 'false' ? '✗' : '?');
    const cid = (c.id === null || c.id === undefined) ? String(idx) : String(c.id);
    const nmRaw = c.name || c.originalName || c.localizedName || ('#' + cid);
    const typeRu = COND_TYPE_RU[c.type] ? tr(COND_TYPE_RU[c.type]) : String(c.type || '');
    let h = '<div class="oti-cond oti-met-' + met + '" data-oti-cond="' + esc(cid) + '">';
    h += '<span class="oti-cond-ic" aria-hidden="true">' + ic + '</span>';
    h += '<div class="oti-cond-main">';
    h += '<div class="oti-cond-nm">' + esc(nmRaw) + ' <span class="oti-badge">' + esc(typeRu) + '</span></div>';
    h += '<div class="oti-cond-vals">' + esc(fmtVal(c.current)) + ' → ' + esc(reqText(c)) + '</div>';
    if (c.met !== true) {
      const reason = reasonText(c.reason || (c.activatable === false ? 'not_activatable' : ''));
      if (reason) h += '<div class="oti-cond-reason hint">' + esc(reason) + '</div>';
    }
    h += '</div>';
    const jump = condTarget(c);
    const capOk = !(S.caps && S.caps.canActivateCondition === false);
    h += '<div class="oti-cond-btns">';
    if (jump) h += '<button type="button" class="btn small secondary" data-oti="goto-cond" data-cond="' + esc(cid) + '">' + esc(tr('К условию')) + '</button>';
    if (c.activatable === true && c.met !== true) {
      h += '<button type="button" class="btn small" data-oti="act-cond" data-cond="' + esc(cid) + '"' +
        (capOk ? '' : ' disabled title="' + esc(capsTitle()) + '"') + '>' + esc(tr('Активировать')) + '</button>';
    }
    // 0.89 QA: условия можно менять (переключить/задать) прямо здесь —
    // раньше был только список «что должно быть активно» + «Активировать».
    const actA = (c.action && c.action.args) || {};
    const actId = int(actA.id !== undefined ? actA.id : c.idRef, 0);
    const curOn = (c.current === true || Number(c.current) === 1);
    const disCap = capOk ? '' : ' disabled title="' + esc(capsTitle()) + '"';
    const tog = (label) => '<button type="button" class="btn small secondary" data-oti="cond-toggle" data-cond="' + esc(cid) + '" title="' + esc(tr('Переключить')) + '"' + disCap + '>' + esc(label) + '</button>';
    const numCtl = (val) => '<input type="number" class="oti-cond-val" data-oti-val="' + esc(cid) + '" value="' + esc(fmtVal(val)) + '"' + (capOk ? '' : ' disabled') + '>' +
      '<button type="button" class="btn small secondary" data-oti="cond-set" data-cond="' + esc(cid) + '" title="' + esc(tr('Задать значение')) + '"' + disCap + '>' + esc(tr('Задать')) + '</button>';
    if (c.type === 'switch' && actId > 0) {
      h += tog(curOn ? tr('Выключить') : tr('Включить'));
    } else if (c.type === 'variable' && actId > 0) {
      const needV = (c.required && (c.required.min !== undefined ? c.required.min : c.required.value));
      h += numCtl(needV === undefined ? (Number(c.current) || 0) : needV);
    } else if (c.type === 'gold') {
      h += numCtl((c.required && c.required.min !== undefined) ? c.required.min : 0);
    } else if (c.type === 'self_switch' && c.activatable === true) {
      h += tog(curOn ? tr('Выключить') : tr('Включить'));
    } else if (c.type === 'item' && actId > 0) {
      const hasIt = (Number(c.current) > 0 || c.current === true);
      h += tog(hasIt ? tr('Убрать') : tr('Дать'));
    } else if (c.type === 'actor' && actId > 0) {
      h += tog(curOn ? tr('Из партии') : tr('В партию'));
    }
    h += '</div></div>';
    return h;
  }

  // ---------- страницы события (entity + preview) ----------
  function mergedPages(e) {
    const a = (e && e.children && Array.isArray(e.children.pages)) ? e.children.pages : [];
    const pv = (S.preview && Array.isArray(S.preview.pages)) ? S.preview.pages : [];
    const n = Math.max(a.length, pv.length);
    const out = [];
    for (let i = 0; i < n; i++) {
      const x = (a[i] && typeof a[i] === 'object') ? a[i] : {};
      const y = (pv[i] && typeof pv[i] === 'object') ? pv[i] : {};
      const m = Object.assign({}, x, y);
      if (!Array.isArray(m.conditions)) m.conditions = Array.isArray(x.conditions) ? x.conditions : [];
      else if (!(Array.isArray(y.conditions) && y.conditions.length) && Array.isArray(x.conditions) && x.conditions.length) m.conditions = x.conditions;
      if (!Array.isArray(m.commands)) m.commands = Array.isArray(x.commands) ? x.commands : [];
      if (m.index === undefined || m.index === null) m.index = i;
      out.push(m);
    }
    return out;
  }
  function defaultPageIdx(pages) {
    if (!pages.length) return 0;
    const pv = S.preview;
    if (pv && pv.activePageIndex !== undefined && pv.activePageIndex !== null) {
      const a = int(pv.activePageIndex, -1);
      if (a >= 0 && a < pages.length) return a;
    }
    for (let i = pages.length - 1; i >= 0; i--) if (pages[i] && pages[i].isActive === true) return i;
    return 0;
  }
  function currentPageIdx(e, pages) {
    const key = selKeyOf(S.sel);
    if (S.pageKey !== key || S.pageTouched !== true) {
      if (S.pageKey !== key) { S.pageKey = key; S.pageTouched = false; }
      if (!S.pageTouched) S.page = defaultPageIdx(pages);
    }
    const n = pages.length;
    if (S.page === null || S.page === undefined || S.page < 0 || S.page >= n) S.page = defaultPageIdx(pages);
    return int(S.page, 0);
  }
  function displayConditions() {
    const e = S.entity;
    if (!e) return [];
    if (e.type === 'event') {
      const pages = mergedPages(e);
      const i = currentPageIdx(e, pages);
      const pg = pages[i];
      return (pg && Array.isArray(pg.conditions)) ? pg.conditions : [];
    }
    if (Array.isArray(e.conditions) && e.conditions.length) return e.conditions;
    if (Array.isArray(e.unlockRequirements) && e.unlockRequirements.length) return e.unlockRequirements;
    return [];
  }
  function applyChecked(conditions, metAll) {
    const e = S.entity;
    if (!e || !Array.isArray(conditions)) return;
    if (e.type === 'event') {
      const pages = mergedPages(e);
      const i = currentPageIdx(e, pages);
      if (pages[i]) {
        pages[i].conditions = conditions;
        if (typeof metAll === 'boolean') pages[i].conditionsMet = metAll;
      }
      const orig = (e.children && Array.isArray(e.children.pages)) ? e.children.pages[i] : null;
      if (orig) {
        orig.conditions = conditions;
        if (typeof metAll === 'boolean') orig.conditionsMet = metAll;
      }
      if (S.preview && Array.isArray(S.preview.pages) && S.preview.pages[i]) {
        S.preview.pages[i].conditions = conditions;
        if (typeof metAll === 'boolean') S.preview.pages[i].conditionsMet = metAll;
      }
      return;
    }
    e.conditions = conditions;
    e.unlockRequirements = conditions;
  }

  // ---------- дочерние объекты ----------
  function childTitle(group, it) {
    if (group === 'pages') return tr('Страница') + ' ' + (int(it.index, 0) + 1);
    if (group === 'learnableSkills') {
      const sk = (it.skill && typeof it.skill === 'object') ? it.skill : null;
      return (sk && sk.name) || it.name || (tr('Навык') + ' #' + int(it.skillId, int(it.id, 0)));
    }
    if (group === 'equips') {
      const slot = it.slotName ? String(it.slotName) : (tr('Слот') + ' ' + int(it.slot, 0));
      return slot + ': ' + (it.name || (it.equipId ? '#' + int(it.equipId, 0) : '—'));
    }
    if (it.name) return String(it.name);
    if (it.label) return String(it.label);
    if (it.text) return String(it.text);
    if (it.desc) return String(it.desc);
    if (it.description) return String(it.description);
    return summarize(it);
  }
  function childSub(group, it) {
    if (group === 'pages') {
      const parts = [];
      if (it.triggerName) parts.push(String(it.triggerName));
      else if (it.trigger !== undefined) parts.push(TRIG_RU[int(it.trigger, 0)] ? tr(TRIG_RU[int(it.trigger, 0)]) : ('#' + int(it.trigger, 0)));
      if (it.isActive === true) parts.push(tr('активна'));
      if (it.conditionsMet === true) parts.push('✓');
      else if (it.conditionsMet === false) parts.push('✗');
      return parts.join(' · ');
    }
    if (group === 'events') {
      const parts = [];
      if (it.x !== undefined && it.y !== undefined) parts.push('x: ' + int(it.x, 0) + ', y: ' + int(it.y, 0));
      const pc = Array.isArray(it.pages) ? it.pages.length : int(it.pages, 0);
      if (pc) parts.push(tr('страниц') + ': ' + pc);
      if (it.activePage !== undefined && it.activePage !== null) parts.push(tr('активна') + ': ' + (int(it.activePage, -1) + 1));
      return parts.join(' · ');
    }
    if (it.subtitle) return String(it.subtitle);
    if (group === 'learnableSkills') {
      const parts = [];
      if (it.level !== undefined && it.level !== null) parts.push(tr('уровень') + ' ' + int(it.level, 0));
      if (it.learned === true) parts.push(tr('изучен'));
      return parts.join(' · ');
    }
    return '';
  }
  function childType(group, it) {
    let t = it.type ? String(it.type) : '';
    if (group === 'skills') t = 'skill';
    else if (group === 'states') t = 'state';
    else if (group === 'immunityItems') t = 'item';
    else if (group === 'learnableSkills') t = 'skill';
    else if (group === 'learners') t = (t === 'actor' || t === 'class') ? t : (it.actorId ? 'actor' : (it.classId ? 'class' : ''));
    else if (group === 'equips') t = (it.kind === 'weapon' || it.kind === 'armor') ? it.kind : '';
    return PICK_TYPES.indexOf(t) >= 0 ? t : '';
  }
  function childId(group, it) {
    if (group === 'equips') return int(it.equipId, 0);
    if (group === 'learnableSkills') {
      const sk = (it.skill && typeof it.skill === 'object') ? it.skill : null;
      return int(it.skillId, sk ? int(sk.id, 0) : int(it.id, 0));
    }
    if (group === 'learners') return int(it.id || it.actorId || it.classId, 0);
    return int(it.id, 0);
  }
  function childItemHtml(group, it, e, sel) {
    if (it === null || it === undefined) return '';
    if (typeof it !== 'object') return '<div class="oti-crow">' + esc(fmtVal(it)) + '</div>';
    const title = childTitle(group, it);
    const sub = childSub(group, it);
    const ic = iconHtml(it.icon || (it.skill && it.skill.icon), 24);
    let attrs = '';
    if (group === 'pages') {
      attrs = ' data-oti="page" data-page="' + esc(int(it.index, 0)) + '"';
    } else if (group === 'events') {
      const mapId = int((sel && sel.type === 'map') ? sel.id : ((sel && sel.mapId) || (e && e.id) || 0), 0);
      if (mapId > 0 && int(it.id, 0) > 0) attrs = ' data-oti="pick-ev" data-map="' + esc(mapId) + '" data-id="' + esc(int(it.id, 0)) + '"';
    } else {
      const t = childType(group, it);
      const id = childId(group, it);
      if (t && id > 0) attrs = ' data-oti="pick" data-type="' + esc(t) + '" data-id="' + esc(id) + '"';
    }
    const body = ic + '<span class="oti-nm">' + esc(title) + '</span>' + (sub ? '<span class="oti-sub">' + esc(sub) + '</span>' : '');
    if (attrs) return '<button type="button" class="oti-crow oti-link"' + attrs + ' title="' + esc(title) + '">' + body + '</button>';
    return '<div class="oti-crow">' + body + '</div>';
  }
  function childrenHtml(e, sel) {
    const ch = (e.children && typeof e.children === 'object') ? e.children : {};
    const keys = Object.keys(ch).filter(k => Array.isArray(ch[k]) && ch[k].length);
    if (!keys.length) return '<p class="hint">' + esc(tr('Дочерних объектов нет.')) + '</p>';
    let h = '';
    for (const k of keys.slice(0, 16)) {
      const label = CHILD_RU[k] ? tr(CHILD_RU[k]) : String(k);
      const items = ch[k];
      h += '<div class="oti-group"><div class="oti-group-head">' + esc(label) + ' <span class="oti-id">' + esc(items.length) + '</span></div><div class="oti-group-list">';
      for (const it of items.slice(0, 100)) h += childItemHtml(k, it, e, sel);
      if (items.length > 100) h += '<p class="hint">… +' + esc(items.length - 100) + '</p>';
      h += '</div></div>';
    }
    return h;
  }

  // ---------- параметры ----------
  function paramsHtml(e) {
    const arr = Array.isArray(e.parameters) ? e.parameters.filter(p => p && typeof p === 'object') : [];
    let list = arr.slice(0, 200);
    if (!list.length) {
      const cs = (e.currentState && typeof e.currentState === 'object') ? e.currentState : null;
      const extra = [];
      if (cs) {
        for (const k of Object.keys(cs).slice(0, 12)) {
          const v = cs[k];
          if (v === null || v === undefined || typeof v === 'object') continue;
          extra.push({ key: k, label: k, value: v });
        }
      }
      list = extra;
    }
    if (!list.length) return '<p class="hint">' + esc(tr('Параметров нет.')) + '</p>';
    const hasBase = list.some(r => r.base !== undefined && r.base !== null);
    const hasPlus = list.some(r => r.plus !== undefined && r.plus !== null);
    const hasBuff = list.some(r => r.buffRate !== undefined && r.buffRate !== null);
    const hasFinal = list.some(r => r.final !== undefined && r.final !== null);
    let h = '<table class="oti-table"><thead><tr><th>' + esc(tr('Параметр')) + '</th><th>' + esc(tr('Значение')) + '</th>';
    if (hasBase) h += '<th>' + esc(tr('База')) + '</th>';
    if (hasPlus) h += '<th>' + esc(tr('Плюс')) + '</th>';
    if (hasBuff) h += '<th>' + esc(tr('Множ.')) + '</th>';
    if (hasFinal) h += '<th>' + esc(tr('Итог')) + '</th>';
    h += '</tr></thead><tbody>';
    for (const r of list) {
      h += '<tr><td>' + esc(r.label || r.key || '') + '</td><td>' + esc(fmtVal(r.value)) + '</td>';
      if (hasBase) h += '<td>' + esc((r.base === undefined || r.base === null) ? '—' : fmtVal(r.base)) + '</td>';
      if (hasPlus) h += '<td>' + esc((r.plus === undefined || r.plus === null) ? '—' : fmtVal(r.plus)) + '</td>';
      if (hasBuff) h += '<td>' + esc((r.buffRate === undefined || r.buffRate === null) ? '—' : fmtVal(r.buffRate)) + '</td>';
      if (hasFinal) h += '<td>' + esc((r.final === undefined || r.final === null) ? '—' : fmtVal(r.final)) + '</td>';
      h += '</tr>';
    }
    h += '</tbody></table>';
    return h;
  }

  // ---------- условия: секция ----------
  function conditionsSectionHtml() {
    const conds = displayConditions();
    if (!conds.length) return '<p class="hint">' + esc(tr('Условий нет.')) + '</p>';
    let met = 0;
    for (const c of conds) if (c && c.met === true) met++;
    let h = '<p class="hint">' + esc(tr('Выполнено') + ': ' + met + ' / ' + conds.length) + '</p>';
    for (let i = 0; i < conds.length && i < 80; i++) h += condRowHtml(conds[i], i);
    if (conds.length > 80) h += '<p class="hint">… +' + esc(conds.length - 80) + '</p>';
    return h;
  }

  // ---------- связи: секция ----------
  function nodeAttrs(n) {
    if (!n || typeof n !== 'object') return '';
    const t = String(n.type || '');
    const id = int(n.id, 0);
    if (!t || id <= 0) return '';
    if (t === 'event') {
      const mapId = int(n.mapId, 0);
      if (!mapId) return '';
      return 'data-oti="pick-ev" data-map="' + esc(mapId) + '" data-id="' + esc(id) + '"';
    }
    if (PICK_TYPES.indexOf(t) < 0) return '';
    return 'data-oti="pick" data-type="' + esc(t) + '" data-id="' + esc(id) + '"';
  }
  function relationsHtml() {
    if (!S.relations) {
      if (S.entityLoading) return '<p class="hint">' + esc(tr('Загрузка…')) + '</p>';
      if (S.relErr) return '<p class="hint">' + esc(tr('Ошибка') + ': ' + S.relErr) + '</p>';
      return '<p class="hint">' + esc(tr('Связей не найдено.')) + '</p>';
    }
    const rel = S.relations;
    const nodes = Array.isArray(rel.nodes) ? rel.nodes : [];
    const edges = Array.isArray(rel.edges) ? rel.edges : [];
    if (!edges.length) return '<p class="hint">' + esc(tr('Связей не найдено.')) + '</p>';
    const byKey = {};
    for (const n of nodes) if (n && n.key !== null && n.key !== undefined) byKey[String(n.key)] = n;
    const root = rel.root !== null && rel.root !== undefined ? String(rel.root) : '';
    let h = '';
    for (const ed of edges.slice(0, 60)) {
      if (!ed || typeof ed !== 'object') continue;
      const from = String(ed.from === null || ed.from === undefined ? '' : ed.from);
      const to = String(ed.to === null || ed.to === undefined ? '' : ed.to);
      const other = (root && from === root) ? to : from;
      const node = byKey[other] || null;
      const kindRu = REL_RU[ed.kind] ? tr(REL_RU[ed.kind]) : String(ed.kind || '');
      const assumed = ed.certainty === 'assumed';
      const nm = node ? (node.name || node.key || '') : (other || '');
      const attrs = node ? nodeAttrs(node) : '';
      h += '<div class="oti-rel"><div class="oti-rel-main">' +
        '<span class="oti-rel-nm">' + esc(nm) + '</span>' +
        ' <span class="oti-badge">' + esc(kindRu) + '</span>' +
        (assumed ? ' <span class="oti-badge acc">' + esc(tr('предположение')) + '</span>' : '') +
        (ed.label ? '<div class="oti-rel-lbl hint">' + esc(String(ed.label)) + '</div>' : '') +
        '</div>' +
        (attrs ? '<button type="button" class="btn small secondary" ' + attrs + '>' + esc(tr('Открыть')) + '</button>' : '') +
        '</div>';
    }
    return h;
  }

  // ---------- история изменений сущности (0.87) ----------
  // Записи берутся из истории читов через ctx.api и фильтруются по типу/ID
  // открытой сущности. Ошибки запроса проглатываем: секция просто пустая.
  const HIST_ACTS = {
    variable: ['var.set', 'var.gain'],
    switch: ['switch.set'],
    item: ['item.set', 'item.gain'],
    weapon: ['item.set', 'item.gain'],
    armor: ['item.set', 'item.gain'],
    gold: ['gold.set', 'gold.gain'],
    actor: ['actor.set', 'skill.learn', 'skill.forget', 'state.add', 'state.remove', 'equip.set', 'actor.recover', 'actor.party'],
    event: ['map.eventSelfSwitch', 'map.eventErase', 'map.eventMove', 'map.eventStart']
  };
  function historyMatch(entry, sel) {
    if (!entry || typeof entry !== 'object' || !sel) return false;
    const act = String(entry.act || '');
    const args = (entry.args && typeof entry.args === 'object') ? entry.args : {};
    const type = String(sel.type || '');
    const id = idOf(sel.id);
    // Активация условий из инспектора: цель лежит в args.target.
    if (act === 'inspector.activate') {
      const t = (args.target && typeof args.target === 'object') ? args.target : null;
      if (!t) return false;
      if (String(t.type || '') !== type) return false;
      if (type === 'event') return int(t.eventId || t.id, 0) === int(sel.eventId || sel.id, 0);
      return String(idOf(t.id)) === String(id);
    }
    const list = HIST_ACTS[type];
    if (!list || list.indexOf(act) < 0) return false;
    if (type === 'gold') return true;
    if (type === 'item' || type === 'weapon' || type === 'armor') {
      const k = String((args.kind === undefined || args.kind === null || args.kind === '') ? 'item' : args.kind);
      return k === type && String(idOf(args.id)) === String(id);
    }
    // skill.learn/state.add/equip.set/actor.* пишут id персонажа в args.id
    // (в части действий — args.actorId): сопоставляем оба варианта.
    const aid = int((args.id !== undefined && args.id !== null) ? args.id : args.actorId, 0);
    return aid === id;
  }
  function histTime(t) {
    const n = Number(t);
    if (!isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    const p = function (x) { return String(x).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function histArgsText(args) {
    if (!args || typeof args !== 'object') return '';
    const parts = [];
    for (const k of Object.keys(args)) {
      const v = args[k];
      if (v === null || v === undefined || typeof v === 'function') continue;
      if (typeof v === 'object') {
        if (k === 'target') parts.push('target: ' + String(v.type || '') + ' #' + int(v.id, 0));
        continue;
      }
      let s = String(v);
      if (s.length > 40) s = s.slice(0, 40) + '…';
      parts.push(k + ': ' + s);
      if (parts.length >= 5) break;
    }
    return parts.join(' · ');
  }
  function historySectionHtml() {
    if (S.historyLoading && !S.history.length) return '<p class="hint">' + esc(tr('Загрузка…')) + '</p>';
    if (!S.history.length) return '<p class="hint">' + esc(tr('Записей нет.')) + '</p>';
    let h = '';
    for (const en of S.history.slice(0, 15)) {
      if (!en || typeof en !== 'object') continue;
      const st = String(en.status || (en.ok === false ? 'failed' : 'ok'));
      const cls = (st === 'ok' && en.ok !== false) ? ' ok' : (st === 'partial' ? ' acc' : ' bad');
      const argsTxt = histArgsText(en.args);
      const extra = en.ok === false
        ? String(en.error || '')
        : String((en.result === undefined || en.result === null) ? '' : fmtVal(en.result));
      h += '<div class="oti-hist-row">' +
        '<span class="oti-hist-t">' + esc(histTime(en.t)) + '</span>' +
        '<span class="oti-hist-act">' + esc(String(en.act || '')) + '</span>' +
        '<span class="oti-badge' + cls + '">' + esc(st) + '</span>' +
        (argsTxt ? '<span class="oti-hist-args hint">' + esc(argsTxt) + '</span>' : '') +
        (extra ? '<span class="oti-hist-res hint' + (en.ok === false ? ' bad' : '') + '">' + esc(extra.slice(0, 120)) + '</span>' : '') +
        '</div>';
    }
    return h;
  }
  async function loadCheatHistory(key) {
    if (!S.exe || !S.ctx || !S.sel) return;
    const seq = ++S.histSeq;
    // 0.89 QA: при фоновом обновлении той же сущности не показывать «Загрузка…»
    // (иначе html карточки чередовался «Загрузка…»/«Записей нет.» каждую секунду
    // и карточка перестраивалась/мигала).
    if (S.renderedKey !== key) S.historyLoading = true;
    let r = null;
    try {
      // Путь истории собираем из частей: модуль инспектора не должен
      // обращаться к маршрутам читов напрямую (только через ctx.api).
      r = await apiGet('/api/' + 'cheat/history?gameExe=' + encodeURIComponent(S.exe));
    } catch (e) { r = null; }
    if (seq !== S.histSeq || !S.mounted || key !== selKeyOf(S.sel)) return;
    S.historyLoading = false;
    const raw = (r && r.ok !== false && Array.isArray(r.entries)) ? r.entries : [];
    const out = [];
    const sel = S.sel;
    for (const en of raw) {
      if (out.length >= 15) break;
      if (historyMatch(en, sel)) out.push(en);
    }
    S.history = out;
    if (key === selKeyOf(S.sel) && S.entity) renderCard();
  }

  // ---------- действия ----------
  function formVal(key, def) {
    const k = selKeyOf(S.sel) + '|' + key;
    if (Object.prototype.hasOwnProperty.call(S.formVals, k)) return S.formVals[k];
    return def;
  }
  function actorVal(e, field) {
    const cs = (e.currentState && typeof e.currentState === 'object') ? e.currentState : {};
    if (cs[field] !== undefined && cs[field] !== null && typeof cs[field] !== 'object') return cs[field];
    const v = pget(e, field);
    return v === undefined ? '' : v;
  }
  function mergeOptions(cat, child) {
    const out = [], seen = {};
    const push = (id, name) => {
      const n = int(id, 0);
      if (n <= 0 || seen[n]) return;
      seen[n] = 1;
      out.push({ id: n, name: String(name || ('#' + n)) });
    };
    for (const it of (cat || [])) if (it) push(it.id, it.name || it.originalName);
    for (const it of (child || [])) if (it) push(it.id, it.name || it.originalName);
    out.sort((a, b) => a.id - b.id);
    return out;
  }
  function optionsHtml(opts) {
    let h = '';
    if (!opts.length) h += '<option value="">' + esc(tr('— нет данных —')) + '</option>';
    for (const o of opts) {
      h += '<option value="' + esc(o.id) + '">' + esc(o.name + ' #' + o.id) + '</option>';
    }
    return h;
  }
  function equipSlots(e) {
    const arr = (e.children && Array.isArray(e.children.equips)) ? e.children.equips : [];
    const out = [], seen = {};
    for (const q of arr) {
      if (!q || typeof q !== 'object') continue;
      const sl = int(q.slot, 0);
      if (seen[sl]) continue;
      seen[sl] = 1;
      out.push({ slot: sl, name: q.slotName ? String(q.slotName) : (tr('Слот') + ' ' + sl) });
    }
    if (!out.length) {
      out.push({ slot: 0, name: tr('Оружие') });
      for (let i = 1; i <= 4; i++) out.push({ slot: i, name: tr('Броня') + ' ' + i });
    }
    out.sort((a, b) => a.slot - b.slot);
    return out;
  }
  function actorActionsHtml(e) {
    const id = int(e.id, 0);
    if (id <= 0) return '';
    const capEdit = !(S.caps && S.caps.canEdit === false);
    const dis = capEdit ? '' : ' disabled title="' + esc(capsTitle()) + '"';
    let h = '<p class="hint">' + esc(tr('Изменения выполняются штатными действиями игры.')) + '</p>';
    const fields = [['level', 'Уровень', 1], ['exp', 'Опыт', 0], ['hp', 'HP', 0], ['mp', 'MP', 0]];
    for (const f of fields) {
      const cur = actorVal(e, f[0]);
      const curTxt = (cur === '' || cur === null || cur === undefined) ? '' : String(int(cur, 0));
      h += '<div class="oti-form-row"><label>' + esc(tr(f[1])) +
        ' <input type="number" class="oti-num" data-oti-f="actor.' + esc(f[0]) + '" min="' + esc(f[2]) + '" step="1" value="' + esc(curTxt) + '"></label>' +
        '<button type="button" class="btn small secondary" data-oti="actor-set" data-field="' + esc(f[0]) + '"' + dis + '>' + esc(tr('Применить')) + '</button></div>';
    }
    const skCat = (S.cat.skill && S.cat.skill.for === S.exe) ? S.cat.skill.items : [];
    const skills = mergeOptions(skCat, (e.children && e.children.skills) || []);
    h += '<div class="oti-form-row"><label>' + esc(tr('Навык')) + ' <select data-oti-f="actor.skillId">' + optionsHtml(skills) + '</select></label>' +
      '<button type="button" class="btn small" data-oti="actor-skill" data-op="learn"' + dis + '>' + esc(tr('Изучить навык')) + '</button>' +
      '<button type="button" class="btn small secondary" data-oti="actor-skill" data-op="forget"' + dis + '>' + esc(tr('Забыть навык')) + '</button></div>';
    const stCat = (S.cat.state && S.cat.state.for === S.exe) ? S.cat.state.items : [];
    const states = mergeOptions(stCat, (e.children && e.children.states) || []);
    h += '<div class="oti-form-row"><label>' + esc(tr('Состояние')) + ' <select data-oti-f="actor.stateId">' + optionsHtml(states) + '</select></label>' +
      '<button type="button" class="btn small" data-oti="actor-state" data-op="add"' + dis + '>' + esc(tr('Наложить состояние')) + '</button>' +
      '<button type="button" class="btn small secondary" data-oti="actor-state" data-op="remove"' + dis + '>' + esc(tr('Снять состояние')) + '</button></div>';
    const slots = equipSlots(e);
    const kindSel = String(formVal('actor.equipKind', 'weapon') || '');
    const kinds = [['weapon', 'Оружие'], ['armor', 'Броня'], ['', 'Снять']];
    let eqOpts = [];
    if (kindSel === 'weapon' || kindSel === 'armor') {
      const c = S.cat[kindSel];
      eqOpts = ((c && c.for === S.exe) ? c.items : []).map(it => ({ id: int(it.id, 0), name: it.name || it.originalName || ('#' + int(it.id, 0)) }));
      eqOpts = eqOpts.filter(o => o.id > 0).sort((a, b) => a.id - b.id);
    }
    let eqHtml = '';
    if (kindSel === 'weapon' || kindSel === 'armor') {
      if (eqOpts.length) eqHtml = optionsHtml(eqOpts);
      else eqHtml = '<option value="">' + esc(tr('— нет данных —')) + '</option>';
    } else {
      eqHtml = '<option value="0">' + esc(tr('— снять —')) + '</option>';
    }
    const slotOpts = slots.map(s => '<option value="' + esc(s.slot) + '">' + esc(s.name + ' [' + s.slot + ']') + '</option>').join('');
    h += '<div class="oti-form-row"><label>' + esc(tr('Слот')) + ' <select data-oti-f="actor.slot">' + slotOpts + '</select></label>' +
      '<label>' + esc(tr('Тип')) + ' <select data-oti-f="actor.equipKind" data-oti-kind="1">' +
      kinds.map(k => '<option value="' + esc(k[0]) + '"' + (k[0] === kindSel ? ' selected' : '') + '>' + esc(tr(k[1])) + '</option>').join('') +
      '</select></label>' +
      '<label>' + esc(tr('Предмет')) + ' <select data-oti-f="actor.equipId">' + eqHtml + '</select></label>' +
      '<button type="button" class="btn small" data-oti="actor-equip"' + dis + '>' + esc(tr('Сменить экипировку')) + '</button></div>';
    const acts = Array.isArray(e.availableActions) ? e.availableActions : [];
    const has = (name) => acts.some(a => a && a.act === name && a.supported !== false);
    if (has('actor.recover')) {
      h += '<div class="oti-form-row"><button type="button" class="btn small secondary" data-oti="actor-recover"' + dis + '>' + esc(tr('Восстановить (HP/MP)')) + '</button></div>';
    }
    if (has('actor.party')) {
      const inP = ipBool(e) === true;
      h += '<div class="oti-form-row"><button type="button" class="btn small secondary" data-oti="actor-party" data-in="' + (inP ? '0' : '1') + '"' + dis + '>' + esc(inP ? tr('Убрать из партии') : tr('Добавить в партию')) + '</button></div>';
    }
    return h;
  }
  function ipBool(e) {
    const cs = (e && e.currentState && typeof e.currentState === 'object') ? e.currentState : {};
    if (cs.inParty === true) return true;
    if (cs.inParty === false) return false;
    return false;
  }
  function selfSwitchVal(ch) {
    const e = S.entity;
    if (e) {
      const cs = (e.currentState && typeof e.currentState === 'object') ? e.currentState : {};
      const ss = cs.selfSwitches || cs.selfSwitch;
      if (ss && typeof ss === 'object' && typeof ss[ch] === 'boolean') return ss[ch];
      const pages = mergedPages(e);
      for (const pg of pages) {
        const conds = (pg && Array.isArray(pg.conditions)) ? pg.conditions : [];
        for (const c of conds) {
          if (!c || c.type !== 'self_switch') continue;
          const raw = (c.raw && typeof c.raw === 'object') ? c.raw : {};
          const chr = String(raw.ch || raw.character || raw.letter || c.ch || '').toUpperCase();
          if (chr === ch) {
            if (typeof c.current === 'boolean') return c.current;
            if (c.met === true) return true;
            if (c.met === false) return false;
          }
        }
      }
    }
    return null;
  }
  function eventActionsHtml(e, sel) {
    const mapId = int(sel && sel.mapId, 0);
    const eventId = int((sel && (sel.eventId || sel.id)) || 0, 0);
    if (!mapId || !eventId) return '<p class="hint">' + esc(tr('Недостаточно данных события.')) + '</p>';
    const curMap = isCurrentMapFor(mapId);
    const disMap = curMap ? '' : ' disabled title="' + esc(tr('Только для текущей карты')) + '"';
    const capEdit = !(S.caps && S.caps.canEdit === false);
    const dis = capEdit ? disMap : ' disabled title="' + esc(capsTitle()) + '"';
    let h = '';
    if (!curMap) h += '<p class="hint">' + esc(tr('Событие не на текущей карте: изменения и запуск недоступны.')) + '</p>';
    h += '<div class="oti-form-row">';
    for (const ch of ['A', 'B', 'C', 'D']) {
      const v = selfSwitchVal(ch);
      const lbl = 'Self ' + ch + ': ' + (v === true ? tr('вкл') : (v === false ? tr('выкл') : '?'));
      h += '<button type="button" class="btn small secondary' + (v === true ? ' oti-on' : '') + '" data-oti="ev-self" data-ch="' + esc(ch) +
        '" data-v="' + (v === true ? '0' : '1') + '"' + dis + ' title="' + esc(tr('Переключить self-переключатель') + ' ' + ch) + '">' + esc(lbl) + '</button>';
    }
    h += '</div><div class="oti-form-row">';
    const cs = (e.currentState && typeof e.currentState === 'object') ? e.currentState : {};
    if (cs.erased === true) {
      h += '<button type="button" class="btn small secondary" data-oti="ev-erase" data-erased="0"' + dis + '>' + esc(tr('Вернуть событие')) + '</button>';
    } else {
      h += '<button type="button" class="btn small secondary" data-oti="ev-erase" data-erased="1"' + dis + '>' + esc(tr('Стереть событие')) + '</button>';
    }
    h += '<button type="button" class="btn small" data-oti="run-event"' + (curMap ? '' : disMap) + '>' + esc('▶ ' + tr('Запустить в игре')) + '</button>';
    h += '</div>';
    return h;
  }
  function availActionsHtml(e) {
    const arr = Array.isArray(e.availableActions) ? e.availableActions : [];
    if (!arr.length) return '';
    let h = '<div class="oti-group-head">' + esc(tr('Доступные действия')) + '</div><div class="oti-group-list">';
    for (const a of arr.slice(0, 40)) {
      if (!a || typeof a !== 'object') continue;
      const nm = a.label || a.act || '';
      h += '<div class="oti-crow"><span class="oti-nm">' + esc(nm) + '</span>' +
        (a.supported === false
          ? '<span class="oti-badge bad">' + esc(tr('недоступно')) + (a.reason ? ': ' + esc(String(a.reason)) : '') + '</span>'
          : '<span class="oti-badge ok">' + esc(tr('доступно')) + '</span>') +
        '</div>';
    }
    h += '</div>';
    return h;
  }
  function actionsHtml(e, sel) {
    let h = '';
    const t = String(e.type || '');
    if (t === 'actor') h += actorActionsHtml(e);
    else if (t === 'event') h += eventActionsHtml(e, sel);
    else if (t === 'map') h += '<p class="hint">' + esc(tr('Изменений нет — выберите событие на карте.')) + '</p>';
    h += availActionsHtml(e);
    if (!h) h = '<p class="hint">' + esc(tr('Действий нет.')) + '</p>';
    return h;
  }

  // ---------- текущая карта ----------
  function isCurrentMapFor(mapId) {
    const m = int(mapId, 0);
    if (m <= 0) return false;
    const snap = S.snap || (S.ctx && S.ctx.snapshot) || null;
    if (snap && snap.mapId !== undefined && snap.mapId !== null) {
      const sm = int(snap.mapId, 0);
      if (sm > 0) return sm === m;
    }
    const e = S.entity;
    if (e) {
      const cs = (e.currentState && typeof e.currentState === 'object') ? e.currentState : {};
      if (typeof cs.isCurrentMap === 'boolean') return cs.isCurrentMap;
      const v = pget(e, 'isCurrent');
      if (typeof v === 'boolean') return v;
      const v2 = pget(e, 'isCurrentMap');
      if (typeof v2 === 'boolean') return v2;
    }
    return false;
  }

  // ---------- карта ----------
  function mapPlayer(e) {
    const cands = [];
    if (S.preview && S.preview.player) cands.push(S.preview.player);
    if (e.player && typeof e.player === 'object') cands.push(e.player);
    if (e.currentState && e.currentState.player && typeof e.currentState.player === 'object') cands.push(e.currentState.player);
    const pp = pget(e, 'player');
    if (pp && typeof pp === 'object') cands.push(pp);
    for (const p of cands) {
      if (p && p.x !== undefined && p.y !== undefined && p.x !== null && p.y !== null) return { x: p.x, y: p.y };
    }
    const snap = S.snap || null;
    if (snap && snap.player && int(snap.mapId, 0) === int(e.id, 0)) return { x: snap.player.x, y: snap.player.y };
    return null;
  }
  function mapBlockHtml(e, sel) {
    const pw = pget(e, 'width');
    const ph = pget(e, 'height');
    const w = int(pw !== undefined ? pw : e.width, 0);
    const hgt = int(ph !== undefined ? ph : e.height, 0);
    if (w <= 0 || hgt <= 0) return '<p class="hint">' + esc(tr('Размер карты неизвестен.')) + '</p>';
    const cells = w * hgt;
    const mapId = int(e.id, 0);
    const events = (e.children && Array.isArray(e.children.events)) ? e.children.events : [];
    const player = mapPlayer(e);
    const isCur = isCurrentMapFor(mapId);
    const MAXC = 1200;
    let cell = 16, lines = false;
    if (cells > MAXC) { lines = true; cell = clamp(Math.floor(16 * Math.sqrt(MAXC / cells)), 3, 16); }
    const mw = w * cell, mh = hgt * cell;
    let h = '<div class="oti-map-head hint">' + esc(tr('Размер') + ': ' + w + ' × ' + hgt + ' · ' + tr('событий') + ': ' + events.length + (isCur ? ' · ' + tr('текущая карта') : '')) + '</div>';
    h += '<div class="oti-map-wrap"><div class="oti-map' + (lines ? ' oti-map-lines' : '') + '" style="width:' + mw + 'px;height:' + mh + 'px;' +
      (lines ? 'background-size:' + cell + 'px ' + cell + 'px;' : 'grid-template-columns:repeat(' + w + ',' + cell + 'px);grid-auto-rows:' + cell + 'px;') + '">';
    if (!lines) {
      for (let i = 0; i < cells; i++) h += '<i class="oti-map-cell"></i>';
    }
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      const x = int(ev.x, -1), y = int(ev.y, -1);
      const id = int(ev.id, 0);
      if (id <= 0 || x < 0 || y < 0 || x >= w || y >= hgt) continue;
      const on = !!(sel && sel.type === 'event' && int(sel.eventId, 0) === id && int(sel.mapId, 0) === mapId);
      const act = (ev.activePage !== undefined && ev.activePage !== null && int(ev.activePage, -1) >= 0);
      const pc = Array.isArray(ev.pages) ? ev.pages.length : int(ev.pages, 0);
      const tip = (ev.name || ('#' + id)) + ' · x: ' + x + ', y: ' + y + (pc ? ' · ' + tr('страниц') + ': ' + pc : '');
      h += '<button type="button" class="oti-map-mark' + (on ? ' sel' : '') + (act ? ' active' : '') +
        '" data-oti="pick-ev" data-map="' + esc(mapId) + '" data-id="' + esc(id) + '" title="' + esc(tip) +
        '" style="left:' + (x * cell) + 'px;top:' + (y * cell) + 'px;width:' + cell + 'px;height:' + cell + 'px">' + esc(id) + '</button>';
    }
    if (player && player.x !== null && player.y !== null && player.x !== undefined && player.y !== undefined) {
      const px = int(player.x, -1), py = int(player.y, -1);
      if (px >= 0 && py >= 0 && px < w && py < hgt) {
        h += '<span class="oti-map-player" title="' + esc(tr('Игрок')) + '" style="left:' + (px * cell) + 'px;top:' + (py * cell) + 'px;width:' + cell + 'px;height:' + cell + 'px"></span>';
      }
    }
    h += '</div></div>';
    if (lines) h += '<p class="hint">' + esc(tr('Сетка упрощена, клеток') + ': ' + cells) + '</p>';
    if (events.length) {
      h += '<div class="oti-group"><div class="oti-group-head">' + esc(tr('События карты')) + '</div><div class="oti-group-list">';
      for (const ev of events.slice(0, 200)) h += childItemHtml('events', ev, e, sel);
      if (events.length > 200) h += '<p class="hint">… +' + esc(events.length - 200) + '</p>';
      h += '</div></div>';
    }
    return h;
  }

  // ---------- событие: блок предпросмотра ----------
  function eventBlockHtml(e, sel) {
    const pages = mergedPages(e);
    if (!pages.length) return '<div class="oti-event"><p class="hint">' + esc(tr('У события нет страниц.')) + '</p></div>';
    const cur = currentPageIdx(e, pages);
    const pg = pages[cur] || {};
    const key = selKeyOf(sel);
    const mapId = int(sel.mapId, 0);
    const curMap = isCurrentMapFor(mapId);
    const capEdit = !(S.caps && S.caps.canEdit === false);
    let h = '<div class="oti-event">';
    h += '<div class="oti-pgtabs" role="tablist" aria-label="' + esc(tr('Страницы события')) + '">';
    for (let i = 0; i < pages.length && i < 40; i++) {
      const p = pages[i] || {};
      const on = i === cur;
      let tip = tr('Страница') + ' ' + (i + 1);
      if (p.triggerName) tip += ' · ' + String(p.triggerName);
      if (p.isActive === true) tip += ' · ' + tr('активна');
      h += '<button type="button" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" class="oti-pgtab' + (on ? ' sel' : '') +
        '" data-oti="page" data-page="' + esc(i) + '" title="' + esc(tip) + '">' + esc(i + 1) + (p.isActive === true ? ' ●' : '') + '</button>';
    }
    h += '</div>';
    let meta = tr('Страница') + ' ' + (cur + 1);
    const trg = pg.triggerName || (pg.trigger !== undefined ? tr(TRIG_RU[int(pg.trigger, 0)] || ('#' + int(pg.trigger, 0))) : '');
    if (trg) meta += ' · ' + trg;
    if (pg.conditionsMet === true) meta += ' · ' + tr('условия выполнены');
    else if (pg.conditionsMet === false) meta += ' · ' + tr('условия не выполнены');
    else if (pg.isActive === true) meta += ' · ' + tr('активна');
    h += '<p class="hint">' + esc(meta) + '</p>';
    const pcs = Array.isArray(pg.conditions) ? pg.conditions : [];
    if (pcs.length) {
      h += '<div class="oti-pgconds">';
      for (let i = 0; i < pcs.length && i < 30; i++) {
        const c = pcs[i];
        if (!c || typeof c !== 'object') continue;
        const met = c.met === true ? 'true' : (c.met === false ? 'false' : 'null');
        const ic = met === 'true' ? '✓' : (met === 'false' ? '✗' : '?');
        const nm = c.name || c.originalName || c.localizedName || ('#' + String(c.id === null || c.id === undefined ? i : c.id));
        const cid2 = (c.id === null || c.id === undefined) ? String(i) : String(c.id);
        // 0.89 QA: чипы условий в карточке события кликабельны — меняют значение
        // (переключатель/переменная/self/item/актор), а не только показывают.
        h += '<button type="button" class="oti-pgcond oti-pgcond-btn oti-met-' + met + '" data-oti="cond-toggle" data-cond="' + esc(cid2) + '" title="' + esc(nm + ': ' + fmtVal(c.current) + ' → ' + reqText(c) + ' · ' + tr('Нажмите, чтобы изменить')) + '">' +
          '<span class="oti-cond-ic" aria-hidden="true">' + ic + '</span>' + esc(nm) + '</button>';
      }
      h += '</div>';
    }
    const img = (pg.image && typeof pg.image === 'object') ? pg.image : {};
    if (img.characterName) {
      if (S.dirKey !== key) { S.dirKey = key; S.dir = null; }
      const dirNow = S.dir != null ? int(S.dir, 2) : int(img.direction, 2);
      h += '<div class="oti-sprite-row">' + spriteHtml(img) + '<div class="oti-sprite-side"><div class="oti-form-row">';
      for (const d of [2, 4, 6, 8]) {
        const ar = d === 2 ? '↓' : (d === 4 ? '←' : (d === 6 ? '→' : '↑'));
        h += '<button type="button" class="btn small' + (dirNow === d ? '' : ' secondary') + '" data-oti="dir" data-dir="' + esc(d) +
          '" title="' + esc(tr('Направление')) + ' ' + esc(d) + '">' + esc(ar + ' ' + d) + '</button>';
      }
      h += '</div><div class="oti-form-row"><button type="button" class="btn small secondary" data-oti="anim">' +
        esc(S.animOn ? tr('Анимация: вкл') : tr('Анимация: выкл')) + '</button></div>';
      if (img.characterIndex !== undefined && img.characterIndex !== null) {
        h += '<p class="hint">' + esc(tr('Кадр') + ': ' + int(img.characterIndex, 0)) + '</p>';
      }
      h += '</div></div>';
    } else if (img.tileId) {
      h += '<p class="hint">' + esc(tr('Тайл') + ': #' + int(img.tileId, 0)) + '</p>';
    }
    const cmds = Array.isArray(pg.commands) ? pg.commands : [];
    if (cmds.length) {
      h += '<div class="oti-cmds">';
      for (const c of cmds.slice(0, 300)) {
        if (!c || typeof c !== 'object') continue;
        const ind = clamp(int(c.indent, 0), 0, 20);
        const raw = c.text !== null && c.text !== undefined ? String(c.text) : ('#' + int(c.code, 0));
        // 0.89 QA-раунд 4: описания команд — через шаблонный перевод I18N.cmd.
        const txt = (window.I18N && typeof window.I18N.cmd === 'function') ? window.I18N.cmd(raw) : tr(raw);
        h += '<div class="oti-cmd" style="padding-left:' + (ind * 10) + 'px">' + esc(txt) + '</div>';
      }
      if (cmds.length > 300) h += '<p class="hint">… +' + esc(cmds.length - 300) + '</p>';
      h += '</div>';
    } else {
      h += '<p class="hint">' + esc(tr('Команд нет.')) + '</p>';
    }
    h += '<div class="oti-preview-row"><span class="oti-badge acc">' + esc(tr('Предпросмотр — не изменяет игру')) + '</span>';
    const note = (S.preview && S.preview.note) ? String(S.preview.note) : '';
    if (note) h += '<span class="hint">' + esc(tr(note)) + '</span>';
    h += '</div>';
    h += '<div class="oti-form-row">';
    const runDis = (curMap && capEdit) ? '' : (' disabled title="' + esc(curMap ? capsTitle() : tr('Только для текущей карты')) + '"');
    h += '<button type="button" class="btn small" data-oti="run-event"' + runDis + '>' + esc('▶ ' + tr('Запустить в игре') + ' · ' + tr('Страница') + ' ' + (cur + 1)) + '</button>';
    if (!curMap) h += '<span class="hint">' + esc(tr('Только для текущей карты')) + '</span>';
    h += '</div>';
    const sim = (S.preview && S.preview.simulation && typeof S.preview.simulation === 'object') ? S.preview.simulation : null;
    if (sim) {
      const sp = [];
      if (sim.runnable !== undefined) sp.push(tr('можно выполнить') + ': ' + (sim.runnable ? tr('да') : tr('нет')));
      if (sim.safeCommandsOnly !== undefined) sp.push(tr('только безопасные команды') + ': ' + (sim.safeCommandsOnly ? tr('да') : tr('нет')));
      if (sp.length) h += '<p class="hint">' + esc(sp.join(' · ')) + '</p>';
    }
    h += '</div>';
    return h;
  }

  // ---------- карточка ----------
  function detOpen(key, sec, def) {
    const k = key + '|' + sec;
    if (Object.prototype.hasOwnProperty.call(S.openSec, k)) return S.openSec[k] ? ' open' : '';
    return def ? ' open' : '';
  }
  function buildCardHtml(key) {
    if (!S.exe) return '<p class="hint oti-pad">' + esc(tr('Живая игра не выбрана.')) + '</p>';
    const sel = S.sel;
    if (!sel) return statusBlockHtml() + '<p class="hint oti-pad">' + esc(tr('Выберите объект в списке слева.')) + '</p>';
    if (S.entityLoading && !S.entity) {
      return statusBlockHtml() + '<div class="oti-loading"><span class="oti-spin" aria-hidden="true"></span> ' + esc(tr('Загрузка…')) + '</div>';
    }
    if (S.entityErr && !S.entity) {
      return statusBlockHtml() + '<p class="oti-err">' + esc(tr('Ошибка') + ': ' + S.entityErr) + '</p>' +
        ' <button type="button" class="btn small secondary" data-oti="retry">' + esc(tr('Повторить')) + '</button>';
    }
    const e = S.entity;
    if (!e) return statusBlockHtml() + '<p class="hint oti-pad">' + esc(tr('Выберите объект в списке слева.')) + '</p>';

    const name = e.name || e.originalName || ('#' + int(e.id, 0));
    let h = statusBlockHtml();
    h += '<div class="oti-head">';
    h += '<div class="oti-title-row">';
    h += '<h3 class="oti-name">' + esc(name) + '</h3>';
    h += '<span class="oti-badge">' + esc(tr(TYPE_RU[e.type] || String(e.type || ''))) + '</span>';
    h += '<span class="oti-badge">ID ' + esc(int(e.id, 0)) + '</span>';
    if (e.type === 'event' && sel.mapId) h += '<span class="oti-badge">' + esc(tr('Карта')) + ' ' + esc(int(sel.mapId, 0)) + '</span>';
    if (e.engine || S.engine) h += '<span class="oti-badge">' + esc(String(e.engine || S.engine)) + '</span>';
    if (e.supported === false) h += '<span class="oti-badge bad">' + esc(tr('не поддерживается')) + '</span>';
    h += '</div>';
    const alts = [];
    if (e.originalName && e.originalName !== name) alts.push(String(e.originalName));
    if (e.localizedName && e.localizedName !== name && e.localizedName !== e.originalName) alts.push(String(e.localizedName));
    if (alts.length) h += '<div class="oti-alt hint">' + esc(alts.join(' · ')) + '</div>';
    // 0.87: правка локализации (отображения) из карточки — только если есть
    // оригинальное имя; данные игры при этом не меняются.
    if (e.originalName) {
      h += '<div class="oti-form-row oti-loc-row">' +
        '<button type="button" class="btn small secondary" data-oti="loc-edit" title="' + esc(tr('Править перевод')) + '">✎</button>' +
        '<button type="button" class="btn small secondary" data-oti="loc-reset">' + esc(tr('Сброс')) + '</button>' +
        '<button type="button" class="btn small secondary" data-oti="loc-open">' + esc(tr('Открыть в локализации')) + '</button>' +
        '<span class="hint">' + esc(tr('Оригинал')) + ': ' + esc(String(e.originalName)) + '</span>' +
        '</div>';
    }
    if (e.description) h += '<p class="oti-desc">' + esc(String(e.description)) + '</p>';
    const src = (e.source && typeof e.source === 'object') ? e.source : {};
    const srcB = [];
    if (src.static === 'game') srcB.push(tr('данные игры'));
    if (src.live === 'game') srcB.push(tr('живые данные'));
    if (src.live === 'calculated' || src.calculated === true) srcB.push(tr('расчёт программы'));
    if (srcB.length) h += '<div class="oti-src">' + srcB.map(x => '<span class="oti-badge">' + esc(x) + '</span>').join('') + '</div>';
    if (Array.isArray(e.warnings) && e.warnings.length) {
      h += '<ul class="oti-warn">' + e.warnings.slice(0, 8).map(w => '<li>' + esc(typeof w === 'string' ? w : fmtVal(w)) + '</li>').join('') + '</ul>';
    }
    const conds = displayConditions();
    const available = conds.filter(c => c && c.activatable === true && c.met !== true && c.id !== null && c.id !== undefined).length;
    const capAct = !(S.caps && S.caps.canActivateCondition === false);
    const hasActs = conds.some(c => c && c.activatable === true && c.id !== null && c.id !== undefined);
    h += '<div class="oti-toolbar">';
    h += '<button type="button" class="btn small secondary" data-oti="check">' + esc(tr('Проверить условия')) + '</button>';
    h += '<button type="button" class="btn small" data-oti="activate"' + ((available && capAct) ? '' : ' disabled title="' + esc(available ? capsTitle() : tr('Нет доступных условий')) + '"') + '>' + esc(tr('Выполнить доступные условия')) + '</button>';
    h += '<button type="button" class="btn small secondary" data-oti="preset"' + (hasActs ? '' : ' disabled title="' + esc(tr('Нет условий для пресета')) + '"') + '>' + esc(tr('Сохранить как пресет')) + '</button>';
    h += '</div>';
    h += '</div>';

    if (e.type === 'event') h += eventBlockHtml(e, sel);
    else if (e.type === 'map') h += mapBlockHtml(e, sel);

    const secs = [
      ['params', 'Параметры', paramsHtml(e)],
      ['children', 'Дочерние объекты', childrenHtml(e, sel)],
      ['conditions', 'Условия', conditionsSectionHtml()],
      ['relations', 'Связанные объекты', relationsHtml()],
      ['history', 'История изменений', historySectionHtml()],
      ['actions', 'Действия', actionsHtml(e, sel)]
    ];
    for (const s of secs) {
      const defOpen = (s[0] === 'params') || (s[0] === 'conditions' && conds.length > 0);
      h += '<details class="oti-det" data-oti-sec="' + esc(s[0]) + '"' + detOpen(key, s[0], defOpen) + '>' +
        '<summary>' + esc(tr(s[1])) + '</summary><div class="oti-det-body">' + s[2] + '</div></details>';
    }
    return h;
  }

  function captureFormVals(key) {
    if (!S.dom.card || !key) return;
    const els = S.dom.card.querySelectorAll('[data-oti-f]');
    for (const el of els) {
      const f = el.getAttribute('data-oti-f');
      if (!f) continue;
      S.formVals[key + '|' + f] = String(el.value === null || el.value === undefined ? '' : el.value);
    }
  }
  function captureCardState(key) {
    if (!S.dom.card || !key || S.renderedKey !== key) return;
    const dets = S.dom.card.querySelectorAll('details[data-oti-sec]');
    for (const d of dets) {
      const sec = d.getAttribute('data-oti-sec');
      if (sec) S.openSec[key + '|' + sec] = !!d.open;
    }
    captureFormVals(key);
  }
  function restoreCardState(key) {
    if (!S.dom.card || !key) return;
    const els = S.dom.card.querySelectorAll('[data-oti-f]');
    for (const el of els) {
      const f = el.getAttribute('data-oti-f');
      if (!f) continue;
      const k = key + '|' + f;
      if (!Object.prototype.hasOwnProperty.call(S.formVals, k)) continue;
      const v = S.formVals[k];
      if (el.tagName === 'SELECT') {
        let ok = false;
        const opts = el.options || [];
        for (let i = 0; i < opts.length; i++) {
          if (String(opts[i].value) === String(v)) { ok = true; break; }
        }
        if (ok) el.value = v;
      } else {
        el.value = v;
      }
    }
  }
  function applyCardAssets(root) {
    if (!root) return;
    const els = root.querySelectorAll('[data-oti-img]');
    for (const el of els) {
      const u = el.getAttribute('data-oti-img') || '';
      if (u.indexOf('/api/inspector/asset?') !== 0) continue;
      try { el.style.backgroundImage = 'url("' + u.replace(/["\\]/g, '') + '")'; } catch (e) { /* noop */ }
    }
  }
  function renderCard() {
    const card = S.dom.card;
    if (!card) return;
    const key = selKeyOf(S.sel);
    captureCardState(key);
    S.renderedKey = key;
    const html = buildCardHtml(key);
    // 0.89 QA: живое обновление раз в ~1 с перерисовывало карточку целиком
    // (сброс раскрытых секций, мигание, сдвиг строк). Перестраиваем DOM только
    // когда разметка реально изменилась.
    if (card.__otiHtml !== html) {
      // 0.89 QA: если внутри карточки открыт выпадающий список или поле ввода —
      // не перестраиваем DOM (иначе список сворачивается / теряется ввод);
      // отложим перерисовку до focusout.
      try {
        const ae = document.activeElement;
        if (ae && card.contains(ae) && (ae.tagName === 'SELECT' || ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) {
          S.pendingHtml = html;
          return;
        }
      } catch (e) { /* noop */ }
      S.pendingHtml = '';
      card.innerHTML = html;
      card.__otiHtml = html;
      restoreCardState(key);
      applyCardAssets(card);
    }
  }

  // ---------- загрузка: возможности движка ----------
  async function loadCaps() {
    const exe = S.exe;
    if (!exe || !S.ctx) return;
    if (S.capsFor === exe && (S.caps || S.capsErr)) { renderCaps(); return; }
    if (S.capsBusy === exe) return;
    S.capsBusy = exe;
    S.capsLoading = true;
    renderCaps();
    let r = null;
    try { r = await apiGet('/api/inspector/caps?gameExe=' + encodeURIComponent(exe)); }
    catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    if (S.capsBusy === exe) S.capsBusy = '';
    S.capsLoading = false;
    if (!S.mounted || exe !== S.exe) return;
    if (r && r.ok !== false && r.capabilities && typeof r.capabilities === 'object') {
      S.caps = r.capabilities;
      S.capsEngine = String(r.engine || '');
      S.capsErr = '';
      S.capsFor = exe;
    } else {
      S.caps = null;
      S.capsErr = String((r && r.error) || tr('неизвестная ошибка'));
      S.capsFor = exe;
    }
    renderCaps();
    renderListInfo();
    renderCard();
  }

  // ---------- загрузка: список ----------
  async function loadList() {
    if (!S.exe || !S.ctx) return;
    const seq = ++S.listSeq;
    const exe = S.exe, type = S.type, q = String(S.q || '').trim();
    S.listLoading = true;
    S.listErr = '';
    renderListInfo();
    if (!S.list.length) renderList();
    let r = null;
    try {
      r = await apiGet('/api/inspector/list?gameExe=' + encodeURIComponent(exe) +
        '&type=' + encodeURIComponent(type) + '&q=' + encodeURIComponent(q) + '&limit=300');
    } catch (e) {
      if (seq !== S.listSeq || !S.mounted) return;
      S.listLoading = false; S.listErr = String(e && e.message || e);
      S.list = []; S.listTotal = 0; renderList();
      return;
    }
    if (seq !== S.listSeq || !S.mounted) return;
    S.listLoading = false;
    if (!r || r.ok === false) {
      S.listErr = String((r && r.error) || tr('неизвестная ошибка'));
      S.list = []; S.listTotal = 0;
    } else {
      S.list = Array.isArray(r.items) ? r.items : [];
      S.listTotal = int(r.total, S.list.length);
      S.listErr = '';
    }
    renderList();
  }

  // ---------- каталоги навыков/состояний/оружия/брони (для форм актёра) ----------
  function ensureCatalogs(types) {
    const exe = S.exe;
    if (!exe || !S.ctx) return;
    for (const t of types) {
      const c = S.cat[t];
      if (c && (c.for === exe || c.loadingFor === exe)) continue;
      S.cat[t] = { for: '', loadingFor: exe, items: [], err: '' };
      (async function (kind) {
        let r = null;
        try {
          r = await apiGet('/api/inspector/list?gameExe=' + encodeURIComponent(exe) + '&type=' + encodeURIComponent(kind) + '&limit=300');
        } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
        if (!S.mounted || exe !== S.exe) return;
        const c2 = S.cat[kind];
        if (!c2 || c2.loadingFor !== exe) return;
        c2.loadingFor = '';
        c2.for = exe;
        if (r && r.ok !== false && Array.isArray(r.items)) { c2.items = r.items; c2.err = ''; }
        else { c2.items = []; c2.err = String((r && r.error) || tr('неизвестная ошибка')); }
        if (S.sel && S.entity && S.entity.type === 'actor') renderCard();
      })(t);
    }
  }

  // ---------- загрузка: сущность + связи + предпросмотр ----------
  async function loadEntity(opts) {
    const silent = !!(opts && opts.silent);
    const sel = S.sel;
    if (!sel || !S.exe || !S.ctx) { renderCard(); return; }
    const key = selKeyOf(sel);
    const seq = ++S.entSeq;
    S.entityLoading = true;
    S.silentBusy = silent;
    S.entityErr = '';
    // 0.89 QA: фоновое (silent) обновление по снимку не показывает «Загрузка…» —
    // иначе строка статуса мигала и сдвигала карточку вниз/вверх каждую секунду.
    if (!silent) renderCard();
    const qs = entityQs(sel);
    const base = 'gameExe=' + encodeURIComponent(S.exe);
    let er = null, rr = null, pr = null;
    try {
      const jobs = [
        apiGet('/api/inspector/entity?' + qs).catch(e => ({ ok: false, error: String(e && e.message || e) })),
        apiGet('/api/inspector/relations?' + qs).catch(e => ({ ok: false, error: String(e && e.message || e) }))
      ];
      if (sel.type === 'event') {
        jobs.push(apiGet('/api/inspector/preview?' + base + '&mapId=' + encodeURIComponent(int(sel.mapId, 0)) +
          '&eventId=' + encodeURIComponent(int(sel.eventId || sel.id, 0))).catch(e => ({ ok: false, error: String(e && e.message || e) })));
      } else if (sel.type === 'map') {
        jobs.push(apiGet('/api/inspector/preview?' + base + '&mapId=' + encodeURIComponent(int(sel.id, 0))).catch(e => ({ ok: false, error: String(e && e.message || e) })));
      } else {
        jobs.push(Promise.resolve(null));
      }
      const res = await Promise.all(jobs);
      er = res[0]; rr = res[1]; pr = res[2];
    } catch (e) {
      er = { ok: false, error: String(e && e.message || e) };
    }
    if (seq !== S.entSeq || !S.mounted || key !== selKeyOf(S.sel)) return;
    S.entityLoading = false;
    S.silentBusy = false;
    if (er && er.ok !== false && er.entity && typeof er.entity === 'object') {
      S.entity = er.entity;
      S.entityErr = '';
    } else {
      const errTxt = String((er && er.error) || tr('неизвестная ошибка'));
      if (!S.entity || S.renderedKey !== key) {
        S.entity = null;
        S.entityErr = errTxt;
      } else {
        S.entityErr = errTxt;
        S.status = tr('Ошибка') + ': ' + errTxt;
        S.statusType = 'bad';
      }
    }
    S.relations = (rr && rr.ok !== false) ? rr : null;
    S.relErr = (rr && rr.ok === false) ? String(rr.error || '') : '';
    if (pr && pr.ok !== false && (pr.mode === 'preview' || pr.pages || pr.map)) S.preview = pr;
    else if (sel.type === 'event' || sel.type === 'map') S.preview = null;
    S.previewErr = (pr && pr.ok === false) ? String(pr.error || '') : '';
    if (!S.pageTouched) S.page = null;
    if (S.entity && S.entity.type === 'actor') ensureCatalogs(['skill', 'state', 'weapon', 'armor']);
    // 0.87: история изменений подгружается асинхронно (ошибки глотаются).
    loadCheatHistory(key);
    renderCard();
  }

  // ---------- выбор ----------
  function selectEntity(next) {
    if (!next || !next.type) return;
    const sel = {
      type: String(next.type),
      id: idOf(next.id),
      mapId: int(next.mapId, 0),
      eventId: int(next.eventId, 0)
    };
    if (sel.type === 'event') {
      if (!sel.eventId) sel.eventId = int(sel.id, 0);
      if (!sel.id) sel.id = sel.eventId;
      if (!sel.mapId && S.sel && S.sel.type === 'map') sel.mapId = int(S.sel.id, 0);
    }
    if (sel.type === 'map') { sel.mapId = 0; sel.eventId = 0; }
    const k = selKeyOf(sel), prev = selKeyOf(S.sel);
    S.sel = sel;
    if (k !== prev) {
      S.entity = null; S.entityErr = ''; S.relations = null; S.relErr = '';
      S.preview = null; S.previewErr = ''; S.history = [];
      S.historyLoading = false; S.histSeq++;
      S.page = null; S.pageKey = ''; S.pageTouched = false;
      S.dir = null; S.dirKey = '';
      S.status = ''; S.statusType = '';
    }
    applyListSel();
    loadEntity();
  }
  function pickItem(type, id) {
    const t = String(type || '');
    if (PICK_TYPES.indexOf(t) < 0) return;
    const i = idOf(id);
    // Строковый id (имя Ren'Py-переменной) допустим только для type=variable.
    const okStr = (typeof i === 'string' && i !== '' && t === 'variable');
    if (!(typeof i === 'number' && i > 0) && !okStr) return;
    if (t === 'map') { selectEntity({ type: 'map', id: i, mapId: 0, eventId: 0 }); return; }
    selectEntity({ type: t, id: i, mapId: 0, eventId: 0 });
  }
  function pickEvent(mapId, eventId) {
    const m = int(mapId, 0), e = int(eventId, 0);
    if (m <= 0 || e <= 0) return;
    selectEntity({ type: 'event', id: e, mapId: m, eventId: e });
  }
  function openTarget(t) {
    if (!t || !t.type) return;
    if (t.type === 'event') {
      pickEvent(t.mapId, t.eventId || t.id);
      return;
    }
    const catType = t.type;
    if (CATS.some(c => c[0] === catType) && S.type !== catType) {
      S.type = catType;
      S.list = []; S.listTotal = 0; S.listErr = '';
      renderCats();
      loadList();
    }
    pickItem(t.type, t.id);
  }

  // 0.87: внешняя точка входа для других вкладок MCenter (кнопка «Инспектор»):
  // переключает категорию, сбрасывает поиск, грузит список и открывает карточку.
  function select(type, id) {
    const tp = String(type || '');
    const n = idOf(id);
    if (!tp || !S.mounted) return false;
    if (tp === 'event') return false;
    if (PICK_TYPES.indexOf(tp) < 0) return false;
    if (!idIsValid(n)) return false;
    if (typeof n === 'string' && tp !== 'variable') return false;
    if (S.listTimer) { clearTimeout(S.listTimer); S.listTimer = null; }
    if (S.type !== tp) {
      S.type = tp;
      S.q = '';
      if (S.dom.q) S.dom.q.value = '';
      S.list = []; S.listTotal = 0; S.listErr = '';
      renderCats();
      loadList();
    } else if (S.q) {
      S.q = '';
      if (S.dom.q) S.dom.q.value = '';
      loadList();
    }
    pickItem(tp, n);
    return true;
  }

  // ---------- действия: мутации через ctx.act ----------
  async function doAct(act, args) {
    if (!S.ctx || !S.exe || !act) return;
    const key = selKeyOf(S.sel);
    S.busy = true;
    S.status = tr('Выполнение…');
    S.statusType = '';
    renderCard();
    let r = null;
    try { r = await S.ctx.act(String(act), args || {}); }
    catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    S.busy = false;
    if (!S.mounted) return;
    if (r && r.ok) {
      S.status = tr('Выполнено') + ': ' + String(act);
      S.statusType = 'ok';
      toast(tr('Выполнено'), 'ok');
    } else {
      const err = String((r && r.error) || tr('неизвестная ошибка'));
      S.status = tr('Ошибка') + ': ' + err;
      S.statusType = 'bad';
      toast(tr('Ошибка') + ': ' + err, 'bad');
    }
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (e) { /* noop */ }
    if (!S.mounted || key !== selKeyOf(S.sel)) { renderCard(); return; }
    await loadEntity({ silent: true });
  }

  // ---------- локализация из карточки (0.87) ----------
  // Меняется только отображение имени (OTLoc/varlloc), не данные игры.
  function locDefault(e) {
    if (e.localizedName !== null && e.localizedName !== undefined && String(e.localizedName) !== '') return String(e.localizedName);
    return '';
  }
  async function editLoc() {
    const e = S.entity;
    if (!e || !e.originalName || !S.ctx) return;
    if (typeof S.ctx.varlocSet !== 'function') { setStatus(tr('Недоступно для этого движка'), 'bad'); return; }
    const orig = String(e.originalName);
    const raw = promptDlg(tr('Перевод названия') + ': ' + orig, locDefault(e));
    if (raw === null || raw === undefined) return;
    const label = String(raw).trim();
    if (!label) { setStatus(tr('Имя не задано'), 'bad'); return; }
    const key = selKeyOf(S.sel);
    let r = null;
    try { r = await S.ctx.varlocSet(orig, label); }
    catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    if (!S.mounted) return;
    if (r && r.ok === false) {
      const msg = String(r.error || tr('неизвестная ошибка'));
      setStatus(tr('Ошибка') + ': ' + msg, 'bad');
      toast(tr('Ошибка') + ': ' + msg, 'bad');
      return;
    }
    toast(tr('Перевод сохранён'), 'ok');
    S.status = tr('Перевод сохранён');
    S.statusType = 'ok';
    if (key === selKeyOf(S.sel) && S.sel) await loadEntity({ silent: true });
    else renderCard();
  }
  async function resetLoc() {
    const e = S.entity;
    if (!e || !e.originalName || !S.ctx) return;
    if (typeof S.ctx.varlocReset !== 'function') { setStatus(tr('Недоступно для этого движка'), 'bad'); return; }
    const orig = String(e.originalName);
    const key = selKeyOf(S.sel);
    let r = null;
    try { r = await S.ctx.varlocReset(orig); }
    catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    if (!S.mounted) return;
    if (r && r.ok === false) {
      const msg = String(r.error || tr('неизвестная ошибка'));
      setStatus(tr('Ошибка') + ': ' + msg, 'bad');
      toast(tr('Ошибка') + ': ' + msg, 'bad');
      return;
    }
    toast(tr('Перевод сброшен'), 'ok');
    S.status = tr('Перевод сброшен');
    S.statusType = 'ok';
    if (key === selKeyOf(S.sel) && S.sel) await loadEntity({ silent: true });
    else renderCard();
  }
  function openLoc() {
    const e = S.entity;
    if (!e || !e.originalName) return;
    if (!S.ctx || typeof S.ctx.openVarloc !== 'function') { setStatus(tr('Переход недоступен'), ''); return; }
    S.ctx.openVarloc(String(e.originalName));
  }

  function cardQuery(sel) {
    if (!S.dom.card) return null;
    return S.dom.card.querySelector(sel);
  }
  function actorSet(field) {
    const e = S.entity;
    if (!e) return;
    const id = int(e.id, 0);
    const f = String(field || '');
    if (id <= 0 || ['level', 'exp', 'hp', 'mp', 'tp'].indexOf(f) < 0) return;
    const inp = cardQuery('[data-oti-f="actor.' + f + '"]');
    const raw = inp ? String(inp.value === null || inp.value === undefined ? '' : inp.value).trim() : '';
    if (raw === '') { setStatus(tr('Введите число'), 'bad'); return; }
    const v = Number(raw);
    if (!isFinite(v)) { setStatus(tr('Нужно число'), 'bad'); return; }
    doAct('actor.set', { id: id, field: f, v: v });
  }
  function actorSkill(op) {
    const e = S.entity;
    if (!e) return;
    const id = int(e.id, 0);
    const selEl = cardQuery('[data-oti-f="actor.skillId"]');
    const skillId = selEl ? int(selEl.value, 0) : 0;
    if (id <= 0 || skillId <= 0) { setStatus(tr('Выберите навык'), 'bad'); return; }
    doAct(op === 'forget' ? 'skill.forget' : 'skill.learn', { id: id, skillId: skillId });
  }
  function actorState(op) {
    const e = S.entity;
    if (!e) return;
    const id = int(e.id, 0);
    const selEl = cardQuery('[data-oti-f="actor.stateId"]');
    const stateId = selEl ? int(selEl.value, 0) : 0;
    if (id <= 0 || stateId <= 0) { setStatus(tr('Выберите состояние'), 'bad'); return; }
    doAct(op === 'remove' ? 'state.remove' : 'state.add', { id: id, stateId: stateId });
  }
  function actorEquip() {
    const e = S.entity;
    if (!e) return;
    const id = int(e.id, 0);
    if (id <= 0) return;
    const slotEl = cardQuery('[data-oti-f="actor.slot"]');
    const kindEl = cardQuery('[data-oti-f="actor.equipKind"]');
    const eqEl = cardQuery('[data-oti-f="actor.equipId"]');
    const slot = slotEl ? int(slotEl.value, 0) : 0;
    const kind = kindEl ? String(kindEl.value || '') : '';
    const equipId = eqEl ? int(eqEl.value, 0) : 0;
    if (kind !== 'weapon' && kind !== 'armor') { doAct('equip.set', { id: id, slot: slot, equipId: 0, kind: '' }); return; }
    if (equipId <= 0) { setStatus(tr('Выберите экипировку'), 'bad'); return; }
    doAct('equip.set', { id: id, slot: slot, equipId: equipId, kind: kind });
  }
  function evSelf(ch, v) {
    const sel = S.sel;
    if (!sel || sel.type !== 'event') return;
    const mapId = int(sel.mapId, 0);
    const eventId = int(sel.eventId || sel.id, 0);
    if (!isCurrentMapFor(mapId)) { setStatus(tr('Только для текущей карты'), 'bad'); return; }
    const c = String(ch || 'A').toUpperCase();
    if (['A', 'B', 'C', 'D'].indexOf(c) < 0) return;
    doAct('map.eventSelfSwitch', { id: eventId, ch: c, v: !!v });
  }
  function evErase(erased) {
    const sel = S.sel;
    if (!sel || sel.type !== 'event') return;
    const mapId = int(sel.mapId, 0);
    const eventId = int(sel.eventId || sel.id, 0);
    if (!isCurrentMapFor(mapId)) { setStatus(tr('Только для текущей карты'), 'bad'); return; }
    doAct('map.eventErase', { id: eventId, erased: !!erased });
  }

  // ---------- проверка и активация условий ----------
  async function checkConditions() {
    const sel = S.sel, e = S.entity;
    if (!sel || !e || !S.ctx) return;
    const key = selKeyOf(sel);
    const conds = displayConditions();
    S.busy = true;
    S.status = tr('Проверка условий…');
    S.statusType = '';
    renderCard();
    let r = null;
    try {
      const body = { gameExe: S.exe, target: targetOf(sel) };
      if (conds.length) body.conditions = conds;
      r = await apiPost('/api/inspector/check', body);
    } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (!r || r.ok === false) {
      S.status = tr('Ошибка') + ': ' + String((r && r.error) || tr('неизвестная ошибка'));
      S.statusType = 'bad';
      renderCard();
      return;
    }
    applyChecked(r.conditions, r.metAll);
    S.status = r.metAll ? tr('Все условия выполнены') : tr('Условия не выполнены');
    S.statusType = r.metAll ? 'ok' : '';
    if (r.metAll) toast(tr('Все условия выполнены'), 'ok');
    renderCard();
  }

  // ---------- 0.89 QA: правка условий (переключить/задать) ----------
  function condById(id) {
    const conds = displayConditions();
    for (const c of conds) if (c && String(c.id) === String(id)) return c;
    return null;
  }
  async function condApply(act, args) {
    if (!S.ctx || !act) return;
    const key = selKeyOf(S.sel);
    S.busy = true; S.status = tr('Выполнение…'); S.statusType = ''; renderCard();
    let r = null;
    try { r = await S.ctx.act(String(act), args || {}); }
    catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (r && r.ok) { S.status = tr('Выполнено'); S.statusType = 'ok'; toast(tr('Выполнено'), 'ok'); }
    else { S.status = tr('Ошибка') + ': ' + String((r && r.error) || tr('неизвестная ошибка')); S.statusType = 'bad'; }
    renderCard();
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (e2) { /* noop */ }
    if (key === selKeyOf(S.sel)) await loadEntity({ silent: true });
  }
  async function condToggle(condId) {
    const c = condById(condId);
    if (!c) return;
    const a = (c.action && c.action.args) || {};
    const id = int(a.id !== undefined ? a.id : c.idRef, 0);
    const bcur = (c.current === true || Number(c.current) === 1);
    if (c.type === 'switch' && id > 0) {
      await condApply('switch.set', { id: id, v: !bcur });
    } else if (c.type === 'self_switch' && c.activatable === true) {
      const sel = S.sel || {};
      const evId = int(a.id !== undefined ? a.id : (sel.eventId || sel.id), 0);
      const ch = String(a.ch || (c.required && c.required.ch) || 'A').toUpperCase();
      await condApply('map.eventSelfSwitch', { id: evId, ch: ch, v: !bcur });
    } else if (c.type === 'actor' && id > 0) {
      await condApply('actor.party', { id: id, inTeam: !bcur });
    } else if (c.type === 'item' && id > 0) {
      const has = (Number(c.current) > 0 || c.current === true);
      await condApply('item.set', { kind: (a.kind || 'item'), id: id, n: has ? 0 : 1 });
    } else if (c.activatable === true && c.action && c.action.act) {
      await condApply(c.action.act, Object.assign({}, a));
    }
  }
  async function condSet(condId, rawVal) {
    const c = condById(condId);
    if (!c) return;
    const a = (c.action && c.action.args) || {};
    const id = int(a.id !== undefined ? a.id : c.idRef, 0);
    const n = Number(String(rawVal == null ? '' : rawVal).replace(',', '.'));
    if (!isFinite(n)) { setStatus(tr('Введите число.'), 'bad'); return; }
    if (c.type === 'variable' && id > 0) await condApply('var.set', { id: id, v: n });
    else if (c.type === 'gold') await condApply('gold.set', { v: n });
    else if (c.type === 'item' && id > 0) await condApply('item.set', { kind: (a.kind || 'item'), id: id, n: Math.max(0, Math.trunc(n)) });
  }
  async function activateOne(condId) {
    const sel = S.sel, e = S.entity;
    if (!sel || !e) return;
    const conds = displayConditions();
    const c = conds.filter(x => x && String(x.id) === String(condId))[0];
    if (!c) return;
    if (c.activatable !== true) { setStatus(reasonText(c.reason || 'not_activatable'), ''); return; }
    if (c.met === true) { setStatus(tr('Условие уже выполнено'), ''); return; }
    // 0.87-фикс (аудит): раньше условие с готовым action шло напрямую через
    // doAct (ctx.act) — минуя серверный /api/inspector/activate с его
    // подтверждением, снимком и повторной проверкой результата.
    const key = selKeyOf(sel);
    S.busy = true;
    S.status = tr('Выполнение…');
    S.statusType = '';
    renderCard();
    let r = null;
    try {
      r = await apiPost('/api/inspector/activate', { gameExe: S.exe, target: targetOf(sel), conditionIds: [String(c.id)], confirm: true, snapshot: false });
    } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (!r || r.ok === false) {
      S.status = tr('Ошибка') + ': ' + String((r && r.error) || tr('неизвестная ошибка'));
      S.statusType = 'bad';
    } else {
      if (r.recheck && Array.isArray(r.recheck.conditions)) applyChecked(r.recheck.conditions, r.recheck.metAll);
      S.status = tr('Выполнено');
      S.statusType = 'ok';
    }
    renderCard();
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (err2) { /* noop */ }
    if (key === selKeyOf(S.sel)) await loadEntity({ silent: true });
  }

  async function activateAvailable() {
    const sel = S.sel, e = S.entity;
    if (!sel || !e) return;
    if (S.caps && S.caps.canActivateCondition === false) { setStatus(capsTitle(), 'bad'); return; }
    const key = selKeyOf(sel);
    const conds = displayConditions();
    const ids = [];
    for (const c of conds) {
      if (c && c.activatable === true && c.met !== true && c.id !== null && c.id !== undefined) ids.push(String(c.id));
    }
    if (!ids.length) { setStatus(tr('Нет доступных условий'), ''); return; }
    S.busy = true;
    S.status = tr('План активации…');
    S.statusType = '';
    renderCard();
    let planR = null;
    try {
      planR = await apiPost('/api/inspector/activate', { gameExe: S.exe, target: targetOf(sel), conditionIds: ids });
    } catch (err) { planR = { ok: false, error: String(err && err.message || err) }; }
    if (!S.mounted || key !== selKeyOf(S.sel)) { S.busy = false; return; }
    if (!planR || planR.ok === false) {
      S.busy = false;
      S.status = tr('Ошибка') + ': ' + String((planR && planR.error) || tr('неизвестная ошибка'));
      S.statusType = 'bad';
      renderCard();
      return;
    }
    const plan = Array.isArray(planR.plan) ? planR.plan : [];
    const skipped = Array.isArray(planR.skipped) ? planR.skipped : [];
    S.busy = false;
    if (!plan.length) {
      let txt = tr('Нет выполнимых действий');
      if (skipped.length) txt += ': ' + skipped.map(s => String(s && s.conditionId) + ' — ' + reasonText(s && s.reason)).join('; ');
      setStatus(txt, 'bad');
      return;
    }
    renderCard();
    const lines = plan.map(p => '• ' + String((p && (p.label || p.conditionId)) || '') + ': ' + fmtVal(p && p.from) + ' → ' + fmtVal(p && p.to));
    let msg = tr('Выполнить условия?') + ' (' + tr('изменения в игре') + ', ' + tr('перед ними — снимок') + ')';
    msg += '\n' + lines.join('\n');
    if (skipped.length) msg += '\n' + tr('Пропущено') + ': ' + skipped.map(s => String(s && s.conditionId) + ' — ' + reasonText(s && s.reason)).join('; ');
    if (!(await confirmDlg(msg))) { setStatus(tr('Отменено'), ''); return; }
    S.busy = true;
    S.status = tr('Выполнение…');
    S.statusType = '';
    renderCard();
    let r = null;
    try {
      r = await apiPost('/api/inspector/activate', { gameExe: S.exe, target: targetOf(sel), conditionIds: ids, confirm: true, snapshot: true });
    } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (!r) { setStatus(tr('Ошибка') + ': ' + tr('нет ответа'), 'bad'); return; }
    if (r.recheck && Array.isArray(r.recheck.conditions)) applyChecked(r.recheck.conditions, r.recheck.metAll);
    const appliedN = countOf(r.applied);
    const failedN = countOf(r.failed);
    const errs = [];
    if (Array.isArray(r.results)) {
      for (const x of r.results) if (x && x.ok === false) errs.push(String(x.error || x.status || tr('ошибка')));
    }
    if (r.ok === true && !(r.recheck && r.recheck.metAll === false)) {
      S.status = tr('Выполнено') + ': ' + appliedN +
        (skipped.length ? ' · ' + tr('пропущено') + ': ' + skipped.length : '') +
        (r.snapshot ? ' · ' + tr('снимок создан') : '');
      S.statusType = 'ok';
      toast(tr('Условия выполнены'), 'ok');
    } else {
      let head = (r.ok === false && r.error) ? String(r.error) : tr('Условия не стали выполненными');
      if (r.partial === true) head += ' (' + tr('частично') + ')';
      let txt = head + ' · ' + tr('выполнено') + ': ' + appliedN + ', ' + tr('ошибок') + ': ' + failedN;
      if (errs.length) txt += ' · ' + errs.slice(0, 3).join('; ');
      S.status = txt;
      S.statusType = 'bad';
      toast(tr('Условия не стали выполненными'), 'bad');
    }
    renderCard();
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (err2) { /* noop */ }
    if (key === selKeyOf(S.sel)) await loadEntity({ silent: true });
  }

  async function savePreset() {
    const sel = S.sel, e = S.entity;
    if (!sel || !e) return;
    const key = selKeyOf(sel);
    const conds = displayConditions().filter(c => c && c.activatable === true && c.id !== null && c.id !== undefined);
    if (!conds.length) { setStatus(tr('Нет условий для пресета'), 'bad'); return; }
    const def = String(e.name || e.originalName || (sel.type + ' ' + int(sel.id, 0))).slice(0, 80);
    const nmRaw = promptDlg(tr('Имя пресета'), def);
    if (nmRaw === null || nmRaw === undefined) return;
    const nm = String(nmRaw).trim();
    if (!nm) { setStatus(tr('Имя не задано'), 'bad'); return; }
    S.busy = true;
    S.status = tr('Сохранение пресета…');
    S.statusType = '';
    renderCard();
    let r = null;
    try {
      r = await apiPost('/api/inspector/preset', {
        gameExe: S.exe, name: nm, desc: '', target: targetOf(sel),
        conditionIds: conds.map(c => String(c.id)), gameBind: false
      });
    } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (!r || r.ok === false) {
      S.status = tr('Ошибка') + ': ' + String((r && r.error) || tr('неизвестная ошибка'));
      S.statusType = 'bad';
      toast(tr('Ошибка'), 'bad');
    } else {
      const pn = (r.preset && r.preset.name) ? String(r.preset.name) : nm;
      S.status = tr('Пресет сохранён') + ': ' + pn +
        ((Array.isArray(r.skipped) && r.skipped.length) ? ' · ' + tr('пропущено') + ': ' + r.skipped.length : '');
      S.statusType = 'ok';
      toast(tr('Пресет сохранён'), 'ok');
    }
    renderCard();
  }

  async function runEvent() {
    const sel = S.sel;
    if (!sel || sel.type !== 'event') return;
    const mapId = int(sel.mapId, 0);
    const eventId = int(sel.eventId || sel.id, 0);
    if (!mapId || !eventId) return;
    if (!isCurrentMapFor(mapId)) { setStatus(tr('Только для текущей карты'), 'bad'); return; }
    if (S.caps && S.caps.canEdit === false) { setStatus(capsTitle(), 'bad'); return; }
    const key = selKeyOf(sel);
    const nm = (S.entity && (S.entity.name || S.entity.originalName)) ? String(S.entity.name || S.entity.originalName) : ('#' + eventId);
    // 0.89 QA: запускаем выбранную страницу события (даже если её условия не
    // выполнены) — разные страницы/варианты события можно проверить по очереди.
    const pagesR = mergedPages(S.entity);
    const pageNo = pagesR.length ? currentPageIdx(S.entity, pagesR) : -1;
    const msg = tr('Запустить событие в игре?') + '\n' + nm + ' (' + tr('Карта') + ' ' + mapId + ', ' + tr('Событие') + ' ' + eventId + ')' +
      (pageNo >= 0 ? ('\n' + tr('Страница') + ' ' + (pageNo + 1)) : '') + '\n' +
      tr('Команды выбранной страницы будут выполнены в игре.');
    if (!(await confirmDlg(msg))) { setStatus(tr('Отменено'), ''); return; }
    S.busy = true;
    S.status = tr('Запуск события…');
    S.statusType = '';
    renderCard();
    let r = null;
    try {
      r = await apiPost('/api/inspector/run-event', Object.assign({ gameExe: S.exe, mapId: mapId, eventId: eventId, confirm: true },
        pageNo >= 0 ? { page: pageNo } : {}));
    } catch (err) { r = { ok: false, error: String(err && err.message || err) }; }
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (!r || r.ok === false) {
      let err = (r && r.error) ? String(r.error) : tr('неизвестная ошибка');
      if (r && r.status === 'confirm_required') err = tr('Нужно подтверждение');
      S.status = tr('Ошибка') + ': ' + err;
      S.statusType = 'bad';
      toast(tr('Ошибка') + ': ' + err, 'bad');
    } else {
      let txt = tr('Событие запущено');
      const res = r.result;
      if (res && typeof res === 'object' && res.cmds !== undefined) txt += ' · ' + tr('команд') + ': ' + int(res.cmds, 0);
      if (r.recheck && typeof r.recheck.metAll === 'boolean') txt += ' · ' + (r.recheck.metAll ? tr('условия выполнены') : tr('условия не выполнены'));
      S.status = txt;
      S.statusType = 'ok';
      toast(tr('Событие запущено'), 'ok');
    }
    renderCard();
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (err2) { /* noop */ }
    if (key === selKeyOf(S.sel)) await loadEntity({ silent: true });
  }

  function gotoCond(condId) {
    const conds = displayConditions();
    const c = conds.filter(x => x && String(x.id) === String(condId))[0];
    if (!c) return;
    const t = condTarget(c);
    if (!t) { setStatus(tr('Переход недоступен'), ''); return; }
    if (t.type === 'event') pickEvent(t.mapId, t.eventId || t.id);
    else openTarget(t);
  }

  // ---------- делегированные обработчики ----------
  function onRootClick(ev) {
    const el = S.el;
    if (!el || !ev.target || !ev.target.closest) return;
    const t = ev.target.closest('[data-oti]');
    if (!t || !el.contains(t)) return;
    const act = t.getAttribute('data-oti');
    switch (act) {
      case 'cat': {
        const tp = String(t.getAttribute('data-type') || 'actor');
        if (tp === S.type) return;
        S.type = tp;
        S.q = '';
        if (S.dom.q) S.dom.q.value = '';
        S.list = []; S.listTotal = 0; S.listErr = '';
        renderCats();
        loadList();
        break;
      }
      case 'pick': {
        const tp = String(t.getAttribute('data-type') || '');
        // 0.87-фикс: строковый id (Ren'Py-переменная) не должен превращаться в 0.
        const id = idOf(t.getAttribute('data-id'));
        if (tp === S.type && tp !== 'map') pickItem(tp, id);
        else openTarget({ type: tp, id: id });
        break;
      }
      case 'pick-ev': pickEvent(t.getAttribute('data-map'), t.getAttribute('data-id')); break;
      case 'page': {
        const i = int(t.getAttribute('data-page'), -1);
        if (i < 0) return;
        S.page = i;
        S.pageKey = selKeyOf(S.sel);
        S.pageTouched = true;
        renderCard();
        break;
      }
      case 'dir': S.dir = int(t.getAttribute('data-dir'), 2); renderCard(); break;
      case 'anim': S.animOn = !S.animOn; renderCard(); break;
      case 'retry': loadEntity(); break;
      case 'caps-reload': S.capsFor = ''; S.caps = null; S.capsErr = ''; loadCaps(); break;
      case 'check': checkConditions(); break;
      case 'activate': activateAvailable(); break;
      case 'preset': savePreset(); break;
      case 'goto-cond': gotoCond(t.getAttribute('data-cond')); break;
      case 'act-cond': activateOne(t.getAttribute('data-cond')); break;
      case 'cond-toggle': condToggle(t.getAttribute('data-cond')); break;
      case 'cond-set': {
        const cid0 = t.getAttribute('data-cond');
        let inp0 = null;
        try { inp0 = S.dom.card ? S.dom.card.querySelector('[data-oti-val="' + String(cid0).replace(/[\\"]/g, '\\$&') + '"]') : null; } catch (e0) { inp0 = null; }
        condSet(cid0, inp0 ? inp0.value : '');
        break;
      }
      case 'actor-set': actorSet(t.getAttribute('data-field')); break;
      case 'actor-skill': actorSkill(t.getAttribute('data-op')); break;
      case 'actor-state': actorState(t.getAttribute('data-op')); break;
      case 'actor-equip': actorEquip(); break;
      case 'actor-recover': doAct('actor.recover', { id: int(S.entity && S.entity.id, 0) }); break;
      case 'actor-party': doAct('actor.party', { id: int(S.entity && S.entity.id, 0), inTeam: t.getAttribute('data-in') === '1' }); break;
      case 'ev-self': evSelf(t.getAttribute('data-ch'), t.getAttribute('data-v') === '1'); break;
      case 'ev-erase': evErase(t.getAttribute('data-erased') === '1'); break;
      case 'run-event': runEvent(); break;
      case 'loc-edit': editLoc(); break;
      case 'loc-reset': resetLoc(); break;
      case 'loc-open': openLoc(); break;
      default: break;
    }
  }
  function onRootChange(ev) {
    const t = ev.target;
    if (!t || !t.getAttribute) return;
    if (t.getAttribute('data-oti-f')) {
      if (t.getAttribute('data-oti-kind') === '1') renderCard();
    }
  }
  function onRootInput(ev) {
    const t = ev.target;
    if (!t || !t.getAttribute) return;
    if (t === S.dom.q || t.getAttribute('data-oti-input') === 'q') {
      S.q = t.value === null || t.value === undefined ? '' : String(t.value);
      if (S.listTimer) clearTimeout(S.listTimer);
      S.listTimer = setTimeout(function () {
        S.listTimer = null;
        if (S.mounted) loadList();
      }, 250);
      return;
    }
    if (t.getAttribute('data-oti-f') && S.renderedKey) {
      S.formVals[S.renderedKey + '|' + t.getAttribute('data-oti-f')] = String(t.value === null || t.value === undefined ? '' : t.value);
    }
  }
  function onRootKey(ev) {
    if (!ev || ev.key !== 'Enter') return;
    const t = ev.target;
    if (!t || !t.getAttribute || t.getAttribute('data-oti-input') !== 'q') return;
    ev.preventDefault();
    if (S.listTimer) { clearTimeout(S.listTimer); S.listTimer = null; }
    loadList();
  }
  function onCardToggle(ev) {
    const t = ev.target;
    if (!t || !t.getAttribute) return;
    const sec = t.getAttribute('data-oti-sec');
    if (!sec) return;
    S.openSec[(S.renderedKey || '') + '|' + sec] = !!t.open;
  }

  // ---------- onSnapshot: только живые статусы ----------
  function scheduleLiveRefresh() {
    if (S.liveTimer) return;
    S.liveTimer = setTimeout(function () {
      S.liveTimer = null;
      if (!S.mounted || !S.sel) return;
      loadEntity({ silent: true });
    }, 350);
  }
  function onSnapshot(snap) {
    if (snap && typeof snap === 'object') S.snap = snap;
    // Выбор пуст — ничего не делаем (и не перерисовываем вкладку).
    if (!S.sel) return;
    if (!S.mounted) return;
    scheduleLiveRefresh();
  }

  // ---------- mount / unmount ----------
  function cleanup() {
    if (S.bind && S.el) {
      try {
        S.el.removeEventListener('click', S.bind.click);
        S.el.removeEventListener('change', S.bind.change);
        S.el.removeEventListener('input', S.bind.input);
        S.el.removeEventListener('keydown', S.bind.key);
      } catch (e) { /* noop */ }
    }
    if (S.dom.card && S.bind && S.bind.toggle) {
      try { S.dom.card.removeEventListener('toggle', S.bind.toggle, true); } catch (e) { /* noop */ }
    }
    if (S.listTimer) { clearTimeout(S.listTimer); S.listTimer = null; }
    if (S.liveTimer) { clearTimeout(S.liveTimer); S.liveTimer = null; }
    S.entSeq++;
    S.listSeq++;
    S.histSeq++;
    S.dom = {};
    S.bind = null;
    S.mounted = false;
    S.entityLoading = false;
    S.silentBusy = false;
    S.listLoading = false;
    S.historyLoading = false;
    S.busy = false;
    S.renderedKey = '';
  }
  function unmount() {
    cleanup();
    S.el = null;
    S.ctx = null;
  }
  function resetForExe(exe) {
    S.exe = exe;
    S.sel = null;
    S.entity = null; S.entityErr = ''; S.relations = null; S.relErr = '';
    S.preview = null; S.previewErr = ''; S.history = [];
    S.historyLoading = false; S.histSeq++;
    S.list = []; S.listTotal = 0; S.listErr = '';
    S.caps = null; S.capsFor = ''; S.capsEngine = ''; S.capsErr = ''; S.capsLoading = false; S.capsBusy = '';
    S.cat = {};
    S.openSec = {}; S.formVals = {};
    S.page = null; S.pageKey = ''; S.pageTouched = false;
    S.dir = null; S.dirKey = '';
    S.status = ''; S.statusType = '';
    S.type = 'actor'; S.q = '';
    S.snap = null;
  }
  function bindEvents() {
    if (!S.el) return;
    const b = {
      click: function (ev) { onRootClick(ev); },
      change: function (ev) { onRootChange(ev); },
      input: function (ev) { onRootInput(ev); },
      key: function (ev) { onRootKey(ev); },
      toggle: function (ev) { onCardToggle(ev); }
    };
    S.el.addEventListener('click', b.click);
    S.el.addEventListener('change', b.change);
    S.el.addEventListener('input', b.input);
    S.el.addEventListener('keydown', b.key);
    if (S.dom.card) S.dom.card.addEventListener('toggle', b.toggle, true);
    if (S.dom.card) S.dom.card.addEventListener('focusout', () => {
      setTimeout(() => {
        if (!S.mounted || !S.pendingHtml || !S.dom.card) return;
        try { if (S.dom.card.contains(document.activeElement)) return; } catch (e) { /* noop */ }
        S.pendingHtml = '';
        renderCard();
      }, 90);
    });
    S.bind = b;
  }
  function mount(el, ctx) {
    if (!el || !ctx) return;
    if (S.mounted) cleanup();
    const exe = String(ctx.exe || '');
    if (exe !== S.exe) resetForExe(exe);
    S.el = el;
    S.ctx = ctx;
    S.exe = exe;
    S.engine = String(ctx.engine || S.engine || '');
    if (ctx.snapshot && typeof ctx.snapshot === 'object') S.snap = ctx.snapshot;
    S.mounted = true;
    S.renderedKey = '';
    S.capsBusy = '';
    buildShell();
    bindEvents();
    renderCats();
    renderCaps();
    renderList();
    renderCard();
    if (!exe) return;
    loadCaps();
    loadList();
    if (S.sel) loadEntity();
  }

  // ---------- экспорт ----------
  window.OTInspector = {
    mount: mount,
    onSnapshot: onSnapshot,
    unmount: unmount,
    // 0.87: открыть карточку сущности из другой вкладки MCenter.
    select: select,
    // Только для диагностики/тестов: выбор и счётчики, без данных игры.
    state: function () {
      return { mounted: S.mounted, exe: S.exe, type: S.type, q: S.q, sel: S.sel, loading: S.listLoading || S.entityLoading };
    }
  };
})();
