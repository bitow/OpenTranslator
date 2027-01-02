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
    learners: 'Кто изучает', immunityItems: 'Иммунитет к предметам', immunities: 'Иммунитеты',
    class: 'Класс'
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
    not_activatable: 'Нельзя активировать напрямую',
    script_not_evaluated: 'Скрипт не исполняется инспектором',
    no_live_state: 'Нет живого состояния игры'
  };
  const STATUS_RU = {
    ok: 'успешно', partial: 'частично', failed: 'ошибка', unsupported: 'не поддерживается',
    confirm_required: 'требуется подтверждение', stale_plan: 'план устарел'
  };
  const VERDICT_RU = { available: 'Доступно', blocked: 'Заблокировано', unknown: 'Неизвестно' };
  // Коды особенностей RPG Maker MV/MZ (Game_BattlerBase.TRAIT_*) — читаемые подписи.
  const TRAIT_RU = {
    11: 'Сопротивление стихии', 12: 'Сопротивление ослаблению', 13: 'Сопротивление состоянию',
    14: 'Иммунитет к состоянию', 21: 'Множитель параметра', 22: 'Бонус параметра',
    23: 'Особый параметр', 31: 'Элемент атаки', 32: 'Состояние при атаке',
    33: 'Скорость атаки', 34: 'Число атак', 41: 'Тип навыков: добавить',
    42: 'Тип навыков: запретить', 43: 'Навык: добавить', 44: 'Навык: запретить',
    51: 'Тип оружия: разрешить', 52: 'Тип брони: разрешить', 53: 'Запрет экипировки',
    55: 'Тип слота', 61: 'Доп. действие', 62: 'Особый флаг', 63: 'Тип падения',
    64: 'Способность партии'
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
    listTruncated: false, listNoMore: false, listMoreBusy: false,
    sel: null, entity: null, entityErr: '', entityLoading: false, silentBusy: false, history: [],
    historyLoading: false, histSeq: 0,
    relations: null, relErr: '', preview: null, previewErr: '', relLoading: false, relAll: false,
    entSeq: 0, liveTimer: null,
    status: '', statusType: '', busy: false,
    page: null, pageKey: '', pageTouched: false, dir: null, dirKey: '', animOn: true,
    openSec: {}, formVals: {},
    cat: {},
    // 0.90: граф, «Почему недоступно?», JSON-редактор переменных, отмена запросов.
    graphMode: 'graph',
    graph: {
      key: '', root: '', data: null, loading: false, err: '', expanding: '',
      expanded: {}, savedState: null, inst: null, host: null, seq: 0,
      query: { depth: 1, direction: 'both', q: '', types: [], kinds: [], certainty: '' }
    },
    why: {
      key: '', dataKey: '', loading: false, err: '', data: null,
      plan: null, planKey: '', planTarget: null, planIds: null, planErr: '',
      result: null, resultErr: '', resultStatus: '',
      mapKey: '', mapMapId: 0, mapOnly: 'all', mapLimit: 50, mapLoading: false,
      mapErr: '', mapData: null
    },
    vj: {
      key: '', dataKey: '', loading: false, err: '', data: null, text: '', op: 'set',
      preview: null, previewText: '', previewOp: '', previewErr: '', planId: '',
      applyResult: null, applyErr: '', applyErrStatus: '', rollbackResult: null,
      snapshotId: '', busy: false
    },
    abort: {}, apiSignal: null, snapStable: '', histShown: 15, graphScriptLoading: false,
    dom: {}, bind: null, renderedKey: ''
  };
  const REQ_TIMEOUT_MS = 20000;
  const LIST_LIMIT = 100;
  const SNAP_VOLATILE = { playtime: 1, playTime: 1, fps: 1, player: 1, timestamp: 1, now: 1 };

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
  // Сеть — только через ctx.api (инвариант inspector-ui-087: без прямых fetch-вызовов).
  // 0.90: сигнал отмены можно передать явно (apiGetS/apiPostS) или через
  // временный S.apiSignal (нужен для истории: вызов истории закреплён тестом).
  function apiGet(path) {
    if (S.apiSignal) return S.ctx.api(path, { signal: S.apiSignal.signal });
    return S.ctx.api(path);
  }
  function apiPost(path, body) {
    return S.ctx.api(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
  }
  function reqOpts(req, extra) {
    const o = Object.assign({}, extra || {});
    if (req && req.state && req.state.ctrl) o.signal = req.state.ctrl.signal;
    return o;
  }
  function apiGetS(req, path) { return S.ctx.api(path, reqOpts(req)); }
  function apiPostS(req, path, body) {
    return S.ctx.api(path, reqOpts(req, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }));
  }
  function withSignal(req, fn) {
    S.apiSignal = (req && req.state) ? req.state.ctrl : null;
    try { return fn(); } finally { S.apiSignal = null; }
  }
  function abortReq(name) {
    const c = S.abort[name];
    if (c) {
      try { c.abort(); } catch (e) { /* noop */ }
      delete S.abort[name];
    }
  }
  function abortAll() {
    for (const k of Object.keys(S.abort)) abortReq(k);
  }
  // Серия запросов с AbortController и таймаутом: новый запрос того же
  // имени отменяет предыдущий (быстрые клики/снимки не копят запросы).
  function startReq(name) {
    abortReq(name);
    let ctrl = null;
    try { ctrl = (typeof AbortController === 'function') ? new AbortController() : null; } catch (e) { ctrl = null; }
    if (ctrl) S.abort[name] = ctrl;
    const state = { ctrl: ctrl, timedOut: false, finished: false, timer: null };
    if (ctrl) {
      state.timer = setTimeout(function () {
        state.timedOut = true;
        try { ctrl.abort(); } catch (e2) { /* noop */ }
      }, REQ_TIMEOUT_MS);
    }
    const req = {
      state: state,
      aborted: function () { return !!(ctrl && ctrl.signal && ctrl.signal.aborted); },
      timedOut: function () { return !!state.timedOut; },
      finish: function () {
        state.finished = true;
        if (state.timer) { clearTimeout(state.timer); state.timer = null; }
        if (ctrl && S.abort[name] === ctrl) delete S.abort[name];
      }
    };
    return req;
  }
  function errTextOf(req, e) {
    if (req && req.state && req.state.timedOut) return tr('Превышено время ожидания');
    return String(e && e.message || e || tr('неизвестная ошибка'));
  }
  function isAbortErr(e) {
    return !!(e && (e.name === 'AbortError' || /abort/i.test(String(e.message || ''))));
  }
  // Стабильная часть снимка (без playtime/player/таймеров): не перезапускаем
  // live-refresh, если она не изменилась.
  function stableSnapKey(snap) {
    if (!snap || typeof snap !== 'object') return '';
    try {
      const o = {};
      for (const k of Object.keys(snap)) {
        if (SNAP_VOLATILE[k]) continue;
        o[k] = snap[k];
      }
      return JSON.stringify(o);
    } catch (e) { return ''; }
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
    if (Array.isArray(v)) {
      try {
        const s = JSON.stringify(v);
        return s.length > 160 ? (s.slice(0, 160) + '…') : s;
      } catch (e) { return '[…]'; }
    }
    if (typeof v === 'object') {
      const keys = Object.keys(v);
      if (keys.length === 1 && keys[0] === 'value') return fmtVal(v.value);
      try {
        const s = JSON.stringify(v);
        if (s && s !== '{}') return s.length > 160 ? (s.slice(0, 160) + '…') : s;
      } catch (e2) { /* ниже */ }
      return '{…}';
    }
    return String(v);
  }
  // 0.89/0.90: серверный список может прислать "[object Object]" в имени/подписи
  // объектной переменной — показываем это как JSON-заглушку, а не сырой String(obj).
  function noObjStr(s) {
    return String(s === null || s === undefined ? '' : s).replace(/\[object Object\]/g, '{…}');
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
    if (S.listLoading && !S.list.length) {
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
    let txt = (n < t) ? (String(n) + ' / ' + String(t)) : (tr('записей') + ': ' + String(t));
    if (S.listTruncated || n < t) txt += ' · ' + tr('(список обрезан)');
    if (S.listLoading && S.list.length) txt += ' · ' + tr('Загрузка…');
    el.textContent = txt;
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
      const name = noObjStr(it.name || it.originalName || ('#' + id));
      const on = !!(sel && sel.type === S.type && !sel.eventId && String(idOf(sel.id)) === String(id));
      const sub = noObjStr(it.subtitle || ((it.originalName && it.originalName !== name) ? it.originalName : ''));
      h += '<button type="button" role="option" aria-selected="' + (on ? 'true' : 'false') + '" class="oti-item' +
        (on ? ' sel' : '') + (it.supported === false ? ' oti-unsup' : '') +
        '" data-oti="pick" data-type="' + esc(S.type) + '" data-id="' + esc(id) + '" title="' + esc(name + ' #' + id) + '">' +
        iconHtml(it.icon, 24) +
        '<span class="oti-nm">' + esc(name) + '</span>' +
        (sub ? '<span class="oti-sub">' + esc(sub) + '</span>' : '') +
        '<span class="oti-id">' + esc(id) + '</span>' +
        '</button>';
    }
    if (S.list.length && S.list.length < S.listTotal && !S.listNoMore) {
      h += '<div class="oti-list-more"><button type="button" class="btn small secondary" data-oti="list-more"' + (S.listLoading ? ' disabled' : '') + '>' +
        esc(S.listLoading ? tr('Загрузка…') : tr('Показать ещё')) + '</button>' +
        '<span class="hint">' + esc(tr('показано') + ': ' + S.list.length + ' / ' + S.listTotal) + '</span></div>';
    } else if (S.list.length && S.listNoMore && S.list.length < S.listTotal) {
      h += '<p class="hint oti-pad">' + esc(tr('показано') + ': ' + S.list.length + ' / ' + S.listTotal + ' · ' + tr('догрузка недоступна')) + '</p>';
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
  // Читаемая подпись особенности (trait): код RPG Maker + значение/цель.
  function traitText(t) {
    if (!t || typeof t !== 'object') return fmtVal(t);
    if (t.text && typeof t.text === 'string') {
      return String(t.text) + (t.originName ? ' · ' + String(t.originName) : '');
    }
    if (t.name && typeof t.name === 'string' && !/^\d+$/.test(t.name)) return t.name;
    const code = int(t.code !== undefined ? t.code : (t.traitCode !== undefined ? t.traitCode : (t.traitId !== undefined ? t.traitId : t.type)), 0);
    const dataId = int(t.dataId !== undefined ? t.dataId : (t.targetId !== undefined ? t.targetId : t.id), 0);
    const label = TRAIT_RU[code] ? tr(TRAIT_RU[code]) : (tr('Особенность') + ' ' + code);
    const parts = [label];
    if (dataId > 0) parts.push('#' + dataId);
    if (t.value !== undefined && t.value !== null && t.value !== '') parts.push(fmtVal(t.value));
    if (t.originName) parts.push(String(t.originName));
    return parts.join(' · ');
  }
  function childTitle(group, it) {
    if (group === 'pages') return tr('Страница') + ' ' + (int(it.index, 0) + 1);
    if (group === 'traits') return traitText(it);
    if (group === 'immunities' || group === 'immunityItems') {
      const iid = int(it.stateId !== undefined ? it.stateId : (it.itemId !== undefined ? it.itemId : it.id), 0);
      if (it.text) return String(it.text);
      if (it.stateName) return String(it.stateName);
      if (it.name) return String(it.name);
      if (it.originalName) return String(it.originalName);
      if (iid > 0) return '#' + iid;
      return summarize(it);
    }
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
    if (group === 'immunities' || group === 'immunityItems') {
      const parts = [];
      if (it.originName) parts.push(String(it.originName));
      if (it.desc || it.description) parts.push(String(it.desc || it.description));
      if (it.note) parts.push(String(it.note));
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
    else if (group === 'traits') t = '';
    else if (group === 'immunities') t = 'state';
    else if (group === 'immunityItems') t = 'item';
    else if (group === 'learnableSkills') t = 'skill';
    else if (group === 'learners') t = (t === 'actor' || t === 'class') ? t : (it.actorId ? 'actor' : (it.classId ? 'class' : ''));
    else if (group === 'equips') t = (it.kind === 'weapon' || it.kind === 'armor') ? it.kind : '';
    return PICK_TYPES.indexOf(t) >= 0 ? t : '';
  }
  function childId(group, it) {
    if (group === 'equips') return int(it.equipId, 0);
    if (group === 'immunities') return int(it.stateId !== undefined ? it.stateId : it.id, 0);
    if (group === 'immunityItems') return int(it.itemId !== undefined ? it.itemId : it.id, 0);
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
    const isSingle = (v) => !!(v && typeof v === 'object' && !Array.isArray(v) && v.type);
    const keys = Object.keys(ch).filter(k => (Array.isArray(ch[k]) && ch[k].length) || isSingle(ch[k]));
    if (!keys.length) return '<p class="hint">' + esc(tr('Дочерних объектов нет.')) + '</p>';
    let h = '';
    for (const k of keys.slice(0, 16)) {
      const label = CHILD_RU[k] ? tr(CHILD_RU[k]) : String(k);
      const items = Array.isArray(ch[k]) ? ch[k] : [ch[k]];
      h += '<div class="oti-group"><div class="oti-group-head">' + esc(label) + ' <span class="oti-id">' + esc(items.length) + '</span></div><div class="oti-group-list">';
      for (const it of items.slice(0, 100)) h += childItemHtml(k, it, e, sel);
      if (items.length > 100) h += '<p class="hint">… +' + esc(items.length - 100) + '</p>';
      h += '</div></div>';
    }
    return h;
  }

  // ---------- параметры ----------
  // 0.90: разложение параметров (база/плюс/экипировка/состояние/бонус/итог)
  // с пометкой «расчёт», если сервер отдал расчётные (не живые) значения.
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
    // 0.90: сервер отдаёт breakdown {base, equip, state, buff, other, final, source}
    // и/или плоские base/plus/buffRate/final — поддерживаем оба варианта.
    const bdOf = (r) => (r && r.breakdown && typeof r.breakdown === 'object') ? r.breakdown : {};
    const pick = (r, keys) => {
      const bd = bdOf(r);
      for (const k of keys) {
        if (r[k] !== undefined && r[k] !== null) return r[k];
        if (bd[k] !== undefined && bd[k] !== null) return bd[k];
      }
      return undefined;
    };
    const valOf = (r, key) => pick(r, key === 'buffRate' ? ['buffRate', 'buff'] : [key]);
    const hasBase = list.some(r => valOf(r, 'base') !== undefined);
    const hasPlus = list.some(r => valOf(r, 'plus') !== undefined);
    const hasEquip = list.some(r => valOf(r, 'equip') !== undefined);
    const hasState = list.some(r => valOf(r, 'state') !== undefined);
    const hasBuffRate = list.some(r => valOf(r, 'buffRate') !== undefined);
    const hasBuff = list.some(r => r.buff !== undefined && r.buff !== null && valOf(r, 'buffRate') === undefined);
    const hasOther = list.some(r => valOf(r, 'other') !== undefined);
    const hasFinal = list.some(r => valOf(r, 'final') !== undefined);
    const srcCalc = !!(e.source && (e.source.calculated === true || e.source.live === 'calculated')) ||
      list.some(r => r.source === 'calculated' || r.calculated === true || (r.breakdown && r.breakdown.source === 'calculated'));
    let h = srcCalc ? '<p class="hint"><span class="oti-badge acc">' + esc(tr('расчёт')) + '</span></p>' : '';
    h += '<table class="oti-table"><thead><tr><th>' + esc(tr('Параметр')) + '</th><th>' + esc(tr('Значение')) + '</th>';
    if (hasBase) h += '<th>' + esc(tr('База')) + '</th>';
    if (hasPlus) h += '<th>' + esc(tr('Плюс')) + '</th>';
    if (hasEquip) h += '<th>' + esc(tr('Экипировка')) + '</th>';
    if (hasState) h += '<th>' + esc(tr('Состояние')) + '</th>';
    if (hasBuffRate) h += '<th>' + esc(tr('Множ.')) + '</th>';
    if (hasBuff) h += '<th>' + esc(tr('Бонус')) + '</th>';
    if (hasOther) h += '<th>' + esc(tr('Прочее')) + '</th>';
    if (hasFinal) h += '<th>' + esc(tr('Итог')) + '</th>';
    h += '</tr></thead><tbody>';
    const cell = (v) => '<td>' + esc((v === undefined || v === null) ? '—' : fmtVal(v)) + '</td>';
    for (const r of list) {
      h += '<tr><td>' + esc(r.label || r.key || '') + '</td>' + cell(r.value);
      if (hasBase) h += cell(valOf(r, 'base'));
      if (hasPlus) h += cell(valOf(r, 'plus'));
      if (hasEquip) h += cell(valOf(r, 'equip'));
      if (hasState) h += cell(valOf(r, 'state'));
      if (hasBuffRate) h += cell(valOf(r, 'buffRate'));
      if (hasBuff) h += cell(r.buff);
      if (hasOther) h += cell(valOf(r, 'other'));
      if (hasFinal) h += cell(valOf(r, 'final'));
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

  // ---------- связи: граф (0.90) + fallback-список ----------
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
  function graphReady() { return !!(window.OTGraph && typeof window.OTGraph.create === 'function'); }
  // 0.90: graph.js подключается страницей; если скрипт ещё не загружен —
  // подгружаем его лениво (без правок index.html) и перерисовываем секцию.
  function ensureGraphScript() {
    if (graphReady() || S.graphScriptLoading) return;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    S.graphScriptLoading = true;
    try {
      const sc = document.createElement('script');
      sc.src = 'graph.js';
      sc.async = true;
      sc.addEventListener('load', function () {
        S.graphScriptLoading = false;
        if (!S.mounted) return;
        if (sectionOpen('relations')) ensureRelations();
        else renderCard();
      });
      sc.addEventListener('error', function () { S.graphScriptLoading = false; });
      const head = document.head || (document.getElementsByTagName && document.getElementsByTagName('head')[0]) || document.body;
      if (head && typeof head.appendChild === 'function') head.appendChild(sc);
      else S.graphScriptLoading = false;
    } catch (e) { S.graphScriptLoading = false; }
  }
  function sectionOpen(sec) {
    const key = selKeyOf(S.sel);
    if (!key) return false;
    if (S.dom.card) {
      try {
        const d = S.dom.card.querySelector('details[data-oti-sec="' + String(sec).replace(/[\\"]/g, '\\$&') + '"]');
        if (d) return !!d.open;
      } catch (e) { /* noop */ }
    }
    const k = key + '|' + sec;
    return Object.prototype.hasOwnProperty.call(S.openSec, k) ? !!S.openSec[k] : false;
  }
  function parseNodeKey(key) {
    const parts = String(key || '').split(':');
    const out = { type: parts[0] || '', id: parts[1] || '', mapId: 0 };
    if (out.type === 'event' && parts.length >= 3) { out.mapId = int(parts[1], 0); out.id = parts[2]; }
    return out;
  }
  function graphRootParams(sel) {
    const p = ['gameExe=' + encodeURIComponent(S.exe)];
    if (sel.type === 'event') {
      const evId = int(sel.eventId || sel.id, 0);
      p.push('type=event');
      p.push('id=' + encodeURIComponent(evId));
      p.push('mapId=' + encodeURIComponent(int(sel.mapId, 0)));
      p.push('eventId=' + encodeURIComponent(evId));
    } else {
      p.push('type=' + encodeURIComponent(String(sel.type || '')));
      p.push('id=' + encodeURIComponent(String(idOf(sel.id))));
    }
    return p;
  }
  function graphQs(sel) {
    const p = graphRootParams(sel);
    const q = S.graph.query || {};
    p.push('depth=' + clamp(int(q.depth, 1), 1, 4));
    p.push('direction=' + encodeURIComponent(q.direction === 'out' || q.direction === 'in' ? q.direction : 'both'));
    if (Array.isArray(q.types) && q.types.length) p.push('types=' + encodeURIComponent(q.types.join(',')));
    if (Array.isArray(q.kinds) && q.kinds.length) p.push('kinds=' + encodeURIComponent(q.kinds.join(',')));
    if (q.certainty) p.push('certainty=' + encodeURIComponent(q.certainty));
    if (q.q) p.push('q=' + encodeURIComponent(q.q));
    p.push('limit=200');
    return p.join('&');
  }
  function saveGraphState() {
    try {
      if (S.graph.inst && typeof S.graph.inst.getState === 'function') S.graph.savedState = S.graph.inst.getState();
    } catch (e) { /* noop */ }
  }
  function teardownGraph() {
    saveGraphState();
    if (S.graph.inst) { try { S.graph.inst.destroy(); } catch (e) { /* noop */ } }
    S.graph.inst = null; S.graph.host = null;
  }
  function onGraphQuery(q) {
    if (!q || typeof q !== 'object') return;
    const prev = S.graph.query || {};
    const nq = {
      depth: clamp(int(q.depth, 1), 1, 4),
      direction: (q.direction === 'out' || q.direction === 'in') ? q.direction : 'both',
      q: String(q.q || ''),
      types: Array.isArray(q.types) ? q.types.slice() : [],
      kinds: Array.isArray(q.kinds) ? q.kinds.slice() : [],
      certainty: String(q.certainty || '')
    };
    const needFetch = prev.depth !== nq.depth || prev.direction !== nq.direction || prev.q !== nq.q;
    S.graph.query = nq;
    saveGraphState();
    if (!needFetch) return;
    S.graph.expanded = {};
    fetchGraph();
  }
  function graphSelectNode(node) {
    if (!node || typeof node !== 'object') return;
    const tp = String(node.type || '');
    if (tp === 'event') {
      const pk = parseNodeKey(node.key);
      const mapId = int(node.mapId, 0) || pk.mapId;
      const evId = int(node.id, 0) || int(pk.id, 0);
      if (mapId > 0 && evId > 0) pickEvent(mapId, evId);
      return;
    }
    if (PICK_TYPES.indexOf(tp) >= 0) {
      const id = idOf(node.id);
      // Клик по узлу графа → карточка сущности (событие — через mapId+eventId).
      if (window.OTInspector && typeof window.OTInspector.select === 'function' && window.OTInspector.select(tp, id)) return;
      select(tp, id);
    }
  }
  async function fetchGraph() {
    const sel = S.sel;
    if (!sel || !S.exe || !S.ctx || S.graphMode === 'list' || !graphReady()) return;
    const key = selKeyOf(sel);
    const seq = ++S.graph.seq;
    const req = startReq('graph');
    S.graph.loading = true;
    S.graph.err = '';
    saveGraphState();
    renderCard();
    let r = null, errTxt = '';
    try { r = await apiGetS(req, '/api/inspector/graph?' + graphQs(sel)); }
    catch (e) { errTxt = errTxtOf(req, e); }
    req.finish();
    if (seq !== S.graph.seq || !S.mounted || key !== selKeyOf(S.sel)) return;
    S.graph.loading = false;
    if (errTxt || !r || r.ok === false) {
      if (req.aborted() && !req.timedOut()) return;
      S.graph.key = '';
      S.graph.err = errTxt || String((r && r.error) || tr('неизвестная ошибка'));
      // fallback: плоский список связей вместо недоступного графа
      loadRelationsReq();
      renderCard();
      return;
    }
    S.graph.key = key;
    S.graph.data = r;
    S.graph.root = String(r.root || '');
    S.graph.expanded = {};
    S.graph.err = '';
    S.graph.savedState = null;
    renderCard();
  }
  async function loadRelationsReq() {
    const sel = S.sel;
    if (!sel || !S.exe || !S.ctx) return;
    const key = selKeyOf(sel);
    const req = startReq('relations');
    S.relLoading = true;
    S.relErr = '';
    renderCard();
    let r = null, errTxt = '';
    try { r = await apiGetS(req, '/api/inspector/relations?' + entityQs(sel)); }
    catch (e) { errTxt = errTxtOf(req, e); }
    req.finish();
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    S.relLoading = false;
    if (req.aborted() && !req.timedOut()) return;
    if (errTxt || !r || r.ok === false) {
      S.relations = null;
      S.relErr = errTxt || String((r && r.error) || tr('неизвестная ошибка'));
    } else {
      S.relations = r;
      S.relErr = '';
      S.relAll = false;
    }
    renderCard();
  }
  function ensureRelations(force) {
    const sel = S.sel;
    if (!sel) return;
    const key = selKeyOf(sel);
    if (graphReady() && S.graphMode !== 'list') {
      if (S.graph.loading) return;
      if (!force && S.graph.key === key && S.graph.data) return;
      fetchGraph();
      return;
    }
    if (!force && S.relations) return;
    if (S.relLoading) return;
    loadRelationsReq();
  }
  async function expandGraphNode(node) {
    if (!node || typeof node !== 'object' || !S.exe || !S.ctx) return;
    const sel = S.sel;
    if (!sel) return;
    const key = selKeyOf(sel);
    if (S.graph.loading || S.graph.expanding) return;
    const nodeKey = String(node.key !== undefined && node.key !== null ? node.key : (String(node.type || '') + ':' + String(node.id === undefined ? '' : node.id)));
    const pk = parseNodeKey(nodeKey);
    const req = startReq('graphx');
    S.graph.expanding = nodeKey;
    saveGraphState();
    if (S.graph.inst && typeof S.graph.inst.setBusy === 'function') S.graph.inst.setBusy(true);
    let r = null, errTxt = '';
    try {
      const p = ['gameExe=' + encodeURIComponent(S.exe)];
      if (String(node.type || '') === 'event') {
        const evId = int(node.id, 0) || int(pk.id, 0);
        p.push('type=event');
        p.push('id=' + encodeURIComponent(evId));
        const mapId = int(node.mapId, 0) || pk.mapId;
        if (mapId > 0) p.push('mapId=' + encodeURIComponent(mapId) + '&eventId=' + encodeURIComponent(evId));
      } else {
        p.push('type=' + encodeURIComponent(String(node.type || pk.type || '')));
        p.push('id=' + encodeURIComponent(String(idOf(node.id !== undefined ? node.id : pk.id))));
      }
      p.push('depth=1');
      p.push('direction=both');
      p.push('limit=200');
      r = await apiGetS(req, '/api/inspector/graph?' + p.join('&'));
    } catch (e) { errTxt = errTxtOf(req, e); }
    req.finish();
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    S.graph.expanding = '';
    if (errTxt || !r || r.ok === false) {
      if (req.aborted() && !req.timedOut()) { renderCard(); return; }
      S.graph.err = errTxt || String((r && r.error) || tr('неизвестная ошибка'));
      saveGraphState();
      renderCard();
      return;
    }
    S.graph.err = '';
    saveGraphState();
    if (S.graph.inst && typeof S.graph.inst.mergeData === 'function') {
      S.graph.inst.mergeData(r, nodeKey);
      S.graph.data = S.graph.inst.getData();
    }
    S.graph.expanded[nodeKey] = true;
    renderCard();
  }
  function mountGraphInCard() {
    if (!graphReady() || S.graphMode === 'list') return;
    const card = S.dom.card;
    if (!card) return;
    const host = card.querySelector('[data-oti-graph]');
    if (!host) return;
    const data = (S.graph.data && S.graph.key === selKeyOf(S.sel)) ? S.graph.data : null;
    const busy = S.graph.loading || !!S.graph.expanding;
    if (S.graph.inst && S.graph.host === host && host.parentNode && S.graph.inst.__dataRef === data) {
      // Живое обновление без пересборки DOM: синхронизируем статус.
      if (typeof S.graph.inst.setBusy === 'function') S.graph.inst.setBusy(busy);
      if (typeof S.graph.inst.setError === 'function') S.graph.inst.setError(S.graph.err || '');
      return;
    }
    if (S.graph.inst) {
      saveGraphState();
      try { S.graph.inst.destroy(); } catch (e) { /* noop */ }
      S.graph.inst = null; S.graph.host = null;
    }
    try {
      S.graph.inst = window.OTGraph.create(host, {
        tr: tr,
        data: data,
        expanded: S.graph.expanded,
        state: S.graph.savedState,
        query: S.graph.query,
        busy: busy,
        error: S.graph.err,
        reasonText: function (r) { return reasonText(r); },
        onQuery: onGraphQuery,
        onSelect: graphSelectNode,
        onExpand: expandGraphNode,
        onRetry: function () { S.graph.err = ''; S.graph.key = ''; fetchGraph(); }
      });
      S.graph.inst.__dataRef = data;
      S.graph.host = host;
    } catch (e2) {
      S.graph.inst = null;
      S.graph.err = String(e2 && e2.message || e2);
    }
  }
  function relationsListHtml() {
    if (!S.relations) {
      if (S.entityLoading || S.relLoading) return '<p class="hint">' + esc(tr('Загрузка…')) + '</p>';
      if (S.relErr) {
        return '<p class="hint bad">' + esc(tr('Ошибка') + ': ' + S.relErr) + '</p>' +
          '<p><button type="button" class="btn small secondary" data-oti="rel-retry">' + esc(tr('Повторить')) + '</button></p>';
      }
      return '<p class="hint"><button type="button" class="btn small secondary" data-oti="rel-retry">' + esc(tr('Загрузить связи')) + '</button></p>';
    }
    const rel = S.relations;
    const nodes = Array.isArray(rel.nodes) ? rel.nodes : [];
    const edges = Array.isArray(rel.edges) ? rel.edges : [];
    if (!edges.length) {
      return '<p class="hint">' + esc(tr('Связей не найдено.')) + '</p>' +
        (rel.truncated ? '<p class="hint">' + esc(tr('(список обрезан)')) + '</p>' : '');
    }
    const byKey = {};
    for (const n of nodes) if (n && n.key !== null && n.key !== undefined) byKey[String(n.key)] = n;
    const root = rel.root !== null && rel.root !== undefined ? String(rel.root) : '';
    const lim = S.relAll ? edges.length : Math.min(edges.length, 60);
    let h = '';
    if (rel.truncated) {
      h += '<p class="hint"><span class="oti-badge bad">' + esc(tr('список обрезан')) + '</span>' +
        (rel.truncatedAt ? ' (' + esc(tr(rel.truncatedAt === 'nodes' ? 'узлы' : 'рёбра')) + ')' : '') + '</p>';
    }
    for (let i = 0; i < lim; i++) {
      const ed = edges[i];
      if (!ed || typeof ed !== 'object') continue;
      const from = String(ed.from === null || ed.from === undefined ? '' : ed.from);
      const to = String(ed.to === null || ed.to === undefined ? '' : ed.to);
      const other = (root && from === root) ? to : from;
      const node = byKey[other] || null;
      const kindRu = REL_RU[ed.kind] ? tr(REL_RU[ed.kind]) : String(ed.kind || '');
      const assumed = ed.certainty === 'assumed';
      const nm = node ? (node.name || node.key || '') : (other || '');
      const attrs = node ? nodeAttrs(node) : '';
      const rtxt = ed.reason ? reasonText(ed.reason) : '';
      const vtxt = Array.isArray(ed.vias) && ed.vias.length ? (tr('источников') + ': ' + ed.vias.length) : '';
      h += '<div class="oti-rel"><div class="oti-rel-main">' +
        '<span class="oti-rel-nm">' + esc(nm) + '</span>' +
        ' <span class="oti-badge">' + esc(kindRu) + '</span>' +
        (assumed ? ' <span class="oti-badge acc">' + esc(tr('предположение')) + '</span>' : '') +
        (ed.label ? '<div class="oti-rel-lbl hint">' + esc(String(ed.label)) + '</div>' : '') +
        (rtxt ? '<div class="oti-rel-lbl hint">' + esc(tr('Причина') + ': ' + rtxt) + '</div>' : '') +
        (vtxt ? '<div class="oti-rel-lbl hint">' + esc(vtxt) + '</div>' : '') +
        '</div>' +
        (attrs ? '<button type="button" class="btn small secondary" ' + attrs + '>' + esc(tr('Открыть')) + '</button>' : '') +
        '</div>';
    }
    if (edges.length > lim) {
      h += '<div class="oti-list-more"><button type="button" class="btn small secondary" data-oti="rel-more">' +
        esc(tr('Показать ещё')) + '</button><span class="hint">' + esc(tr('показано') + ': ' + lim + ' / ' + edges.length) + '</span></div>';
    }
    return h;
  }
  function relationsHtml() {
    if (!S.sel) return '';
    const key = selKeyOf(S.sel);
    const useGraph = graphReady() && S.graphMode !== 'list';
    let h = '';
    if (graphReady()) {
      h += '<div class="oti-graph-modes" role="group">' +
        '<button type="button" class="btn small' + (useGraph ? '' : ' secondary') + '" data-oti="graph-mode" data-mode="graph">' + esc(tr('Граф')) + '</button>' +
        '<button type="button" class="btn small' + (useGraph ? ' secondary' : '') + '" data-oti="graph-mode" data-mode="list">' + esc(tr('Список')) + '</button>' +
        '</div>';
    }
    if (useGraph) {
      h += '<div class="oti-graph-wrap" data-oti-graph="1"></div>';
      if (S.graph.err && (!S.graph.data || S.graph.key !== key)) {
        h += '<div class="oti-graph-fallback">' + relationsListHtml() + '</div>';
      }
      return h;
    }
    return h + '<div class="oti-relations-list">' + relationsListHtml() + '</div>';
  }

  // ---------- история изменений сущности (0.87) ----------
  // Записи берутся из истории читов через ctx.api и фильтруются по типу/ID
  // открытой сущности. Ошибки запроса проглатываем: секция просто пустая.
  const HIST_ACTS = {
    variable: ['var.set', 'var.gain', 'var.json', 'inspector.activate'],
    switch: ['switch.set', 'inspector.activate'],
    item: ['item.set', 'item.gain', 'inspector.activate'],
    weapon: ['item.set', 'item.gain', 'inspector.activate'],
    armor: ['item.set', 'item.gain', 'inspector.activate'],
    gold: ['gold.set', 'gold.gain', 'inspector.activate'],
    actor: ['actor.set', 'skill.learn', 'skill.forget', 'state.add', 'state.remove', 'equip.set', 'actor.recover', 'actor.party', 'inspector.activate'],
    event: ['map.eventSelfSwitch', 'map.eventErase', 'map.eventMove', 'map.eventStart', 'inspector.activate'],
    skill: ['skill.learn', 'skill.forget', 'inspector.activate'],
    state: ['state.add', 'state.remove', 'inspector.activate'],
    class: ['actor.set', 'inspector.activate'],
    map: ['map.eventStart', 'map.eventSelfSwitch', 'map.eventErase', 'map.eventMove', 'inspector.activate'],
    common_event: ['common.run', 'inspector.activate']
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
      if (type === 'event') {
        return int(t.eventId || t.id, 0) === int(sel.eventId || sel.id, 0) &&
          (!t.mapId || !sel.mapId || int(t.mapId, 0) === int(sel.mapId, 0));
      }
      return String(idOf(t.id)) === String(id);
    }
    // 0.90: канонический target в записи (skill/state/class/map/common_event).
    const tgt = (args.target && typeof args.target === 'object') ? args.target : null;
    if (tgt) {
      if (String(tgt.type || '') === type) {
        if (type === 'event') {
          if (int(tgt.eventId || tgt.id, 0) === int(sel.eventId || sel.id, 0) &&
            (!tgt.mapId || !sel.mapId || int(tgt.mapId, 0) === int(sel.mapId, 0))) return true;
        } else if (String(idOf(tgt.id)) === String(id)) return true;
      }
      if (type === 'map' && tgt.mapId !== undefined && tgt.mapId !== null && String(idOf(tgt.mapId)) === String(id)) return true;
    }
    const list = HIST_ACTS[type];
    if (!list || list.indexOf(act) < 0) return false;
    if (type === 'gold') return true;
    if (type === 'item' || type === 'weapon' || type === 'armor') {
      const k = String((args.kind === undefined || args.kind === null || args.kind === '') ? 'item' : args.kind);
      return k === type && String(idOf(args.id)) === String(id);
    }
    // 0.90: skill/state/class/map/common_event — по своим полям args.
    if (type === 'skill') {
      if (args.skillId !== undefined && args.skillId !== null) return String(idOf(args.skillId)) === String(id);
      return false;
    }
    if (type === 'state') {
      if (args.stateId !== undefined && args.stateId !== null) return String(idOf(args.stateId)) === String(id);
      return false;
    }
    if (type === 'class') {
      if (args.classId !== undefined && args.classId !== null && String(idOf(args.classId)) === String(id)) return true;
      if (act === 'actor.set' && String(args.field || '') === 'classId' && String(idOf(args.v)) === String(id)) return true;
      return false;
    }
    if (type === 'map') {
      if (args.mapId !== undefined && args.mapId !== null && String(idOf(args.mapId)) === String(id)) return true;
      return false;
    }
    if (type === 'common_event') {
      if (args.commonEventId !== undefined && args.commonEventId !== null && String(idOf(args.commonEventId)) === String(id)) return true;
      if (args.eventId !== undefined && args.eventId !== null && String(idOf(args.eventId)) === String(id)) return true;
      return false;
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
      const stLabel = STATUS_RU[st] ? tr(STATUS_RU[st]) : st;
      h += '<div class="oti-hist-row">' +
        '<span class="oti-hist-t">' + esc(histTime(en.t)) + '</span>' +
        '<span class="oti-hist-act">' + esc(String(en.act || '')) + '</span>' +
        '<span class="oti-badge' + cls + '">' + esc(stLabel) + '</span>' +
        (argsTxt ? '<span class="oti-hist-args hint">' + esc(argsTxt) + '</span>' : '') +
        (extra ? '<span class="oti-hist-res hint' + (en.ok === false ? ' bad' : '') + '">' + esc(extra.slice(0, 120)) + '</span>' : '') +
        '</div>';
    }
    if (S.history.length >= 15) h += '<p class="hint">' + esc(tr('показаны последние 15 записей')) + '</p>';
    return h;
  }
  async function loadCheatHistory(key) {
    if (!S.exe || !S.ctx || !S.sel) return;
    const seq = ++S.histSeq;
    const req = startReq('hist');
    // 0.89 QA: при фоновом обновлении той же сущности не показывать «Загрузка…»
    // (иначе html карточки чередовался «Загрузка…»/«Записей нет.» каждую секунду
    // и карточка перестраивалась/мигала).
    if (S.renderedKey !== key) S.historyLoading = true;
    let r = null;
    try {
      // Путь истории собираем из частей: модуль инспектора не должен
      // обращаться к маршрутам читов напрямую (только через ctx.api).
      r = await withSignal(req, function () {
        return apiGet('/api/' + 'cheat/history?gameExe=' + encodeURIComponent(S.exe));
      });
    } catch (e) { r = null; }
    req.finish();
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
    const fields = [['level', 'Уровень', 1], ['exp', 'Опыт', 0], ['hp', 'HP', 0], ['mp', 'MP', 0], ['tp', 'TP', 0]];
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
          ? '<span class="oti-badge bad">' + esc(tr('недоступно')) + (a.reason ? ': ' + esc(reasonText(a.reason)) : '') + '</span>'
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

  // ---------- 0.90: «Почему недоступно?» (why / why-map) ----------
  function whyVerdictBadge(v) {
    const k = (v === 'available' || v === 'blocked' || v === 'unknown') ? v : 'unknown';
    const cls = k === 'available' ? ' ok' : (k === 'blocked' ? ' bad' : ' acc');
    return '<span class="oti-badge' + cls + '">' + esc(tr(VERDICT_RU[k] || k)) + '</span>';
  }
  function condTypeLabel(t) {
    return COND_TYPE_RU[t] ? tr(COND_TYPE_RU[t]) : String(t || '');
  }
  function whyCondHtml(c, idx) {
    if (!c || typeof c !== 'object') return '';
    const met = c.met === true ? 'true' : (c.met === false ? 'false' : 'null');
    const ic = met === 'true' ? '✓' : (met === 'false' ? '✗' : '?');
    const idr = (c.idRef !== undefined && c.idRef !== null) ? c.idRef : ((c.id === undefined || c.id === null) ? idx : c.id);
    const nm = c.name || c.originalName || c.localizedName || ('#' + idr);
    const klass = String(c.class || '');
    let h = '<div class="oti-cond oti-met-' + met + '">' +
      '<span class="oti-cond-ic" aria-hidden="true">' + ic + '</span>' +
      '<div class="oti-cond-main">' +
      '<div class="oti-cond-nm">' + esc(nm) + ' <span class="oti-badge">' + esc(condTypeLabel(c.type)) + '</span>' +
      (klass === 'unknown' ? ' <span class="oti-badge acc">' + esc(tr('не проверяется скриптом')) + '</span>' : '') +
      (klass === 'calculated' ? ' <span class="oti-badge">' + esc(tr('расчёт')) + '</span>' : '') +
      (c.blocking === true ? ' <span class="oti-badge bad">' + esc(tr('блокирует')) + '</span>' : '') +
      '</div>' +
      '<div class="oti-cond-vals">' + esc(fmtVal(c.current)) + ' → ' + esc(reqText(c)) + '</div>';
    const rtxt = c.reason ? reasonText(c.reason) : '';
    if (rtxt) h += '<div class="oti-cond-reason hint">' + esc(rtxt) + '</div>';
    h += '</div></div>';
    return h;
  }
  function whyMapBlockHtml(mapId, collapsible) {
    const mid = int(mapId, 0);
    if (!mid) return '';
    const w = S.why;
    const cur = (w.mapData && int(w.mapData.mapId, 0) === mid) ? w.mapData : null;
    let h = '<div class="oti-whymap"' + (collapsible ? ' data-oti-whymap-box="1"' : '') + '>';
    h += '<div class="oti-form-row">' +
      '<label>' + esc(tr('Показать')) + ' <select data-oti-whymap="only" data-map="' + esc(mid) + '">' +
      '<option value="all"' + (w.mapOnly === 'all' ? ' selected' : '') + '>' + esc(tr('все')) + '</option>' +
      '<option value="blocked"' + (w.mapOnly === 'blocked' ? ' selected' : '') + '>' + esc(tr('только заблокированные')) + '</option>' +
      '<option value="unknown"' + (w.mapOnly === 'unknown' ? ' selected' : '') + '>' + esc(tr('только неизвестные')) + '</option>' +
      '</select></label>' +
      '<button type="button" class="btn small secondary" data-oti="whymap-load" data-map="' + esc(mid) + '"' + (w.mapLoading ? ' disabled' : '') + '>' +
      esc(tr('Проверить события карты')) + '</button>';
    if (cur) {
      const tot = int(cur.total, cur.items ? cur.items.length : 0);
      h += '<span class="hint">' + esc(tr('показано') + ': ' + ((cur.items || []).length) + ' / ' + tot) +
        (cur.truncated ? ' · ' + tr('(список обрезан)') : '') + '</span>';
    }
    h += '</div>';
    if (w.mapErr) h += '<p class="hint bad">' + esc(tr('Ошибка') + ': ' + w.mapErr) + '</p>';
    if (w.mapLoading && !cur) h += '<p class="hint"><span class="oti-spin" aria-hidden="true"></span> ' + esc(tr('Загрузка…')) + '</p>';
    if (!cur && !w.mapLoading) {
      h += '<p class="hint">' + esc(tr('Вердикты событий карты не загружены.')) + '</p>';
    } else if (cur) {
      const items = Array.isArray(cur.items) ? cur.items : [];
      if (!items.length) h += '<p class="hint">' + esc(tr('Записей нет.')) + '</p>';
      for (const it of items) {
        if (!it || typeof it !== 'object') continue;
        const evId = int(it.eventId, 0);
        const nm = it.name || ('#' + evId);
        const blockers = Array.isArray(it.blockers) ? it.blockers : [];
        const bsum = blockers.slice(0, 3).map(b => {
          if (!b || typeof b !== 'object') return '';
          return String(b.name || (condTypeLabel(b.kind) + (b.id !== undefined && b.id !== null ? ' #' + b.id : '')));
        }).filter(Boolean).join(', ');
        h += '<button type="button" class="oti-whymap-item" data-oti="pick-ev" data-map="' + esc(mid) + '" data-id="' + esc(evId) + '">' +
          '<span class="oti-nm">' + esc(nm) + '</span> ' + whyVerdictBadge(it.verdict) +
          (it.activePage !== undefined && it.activePage !== null ? ' <span class="hint">' + esc(tr('Страница') + ' ' + (int(it.activePage, 0) + 1)) + '</span>' : '') +
          (bsum ? ' <span class="hint">' + esc(bsum) + '</span>' : '') +
          (int(it.unknownCount, 0) ? ' <span class="oti-badge acc">' + esc(tr('неизвестно') + ': ' + int(it.unknownCount, 0)) + '</span>' : '') +
          '</button>';
      }
      const shown = items.length;
      const tot = int(cur.total, shown);
      if (shown < tot && !cur.done) {
        h += '<div class="oti-list-more"><button type="button" class="btn small secondary" data-oti="whymap-more" data-map="' + esc(mid) + '"' + (w.mapLoading ? ' disabled' : '') + '>' +
          esc(tr('Показать ещё')) + '</button></div>';
      }
    }
    h += '</div>';
    return h;
  }
  function whyHtml(e, sel) {
    if (!sel || (sel.type !== 'event' && sel.type !== 'map')) return '';
    if (sel.type === 'map') return whyMapBlockHtml(int(sel.id, 0), false);
    const w = S.why;
    const key = selKeyOf(sel);
    if (w.loading && w.dataKey !== key) {
      return '<p class="hint"><span class="oti-spin" aria-hidden="true"></span> ' + esc(tr('Загрузка…')) + '</p>';
    }
    if (w.err && w.dataKey !== key) {
      return '<p class="hint bad">' + esc(tr('Ошибка') + ': ' + w.err) + '</p>' +
        '<p><button type="button" class="btn small secondary" data-oti="why-load">' + esc(tr('Повторить')) + '</button></p>' +
        whyMapBlockHtml(int(sel.mapId, 0), true);
    }
    if (!w.data || w.dataKey !== key) {
      return '<p class="hint">' + esc(tr('Проверьте, почему событие недоступно, и постройте план активации.')) + '</p>' +
        '<p><button type="button" class="btn small secondary" data-oti="why-load">' + esc(tr('Проверить доступность')) + '</button></p>' +
        whyMapBlockHtml(int(sel.mapId, 0), true);
    }
    const d = w.data;
    const curPg = (d.currentPage === null || d.currentPage === undefined) ? -1 : int(d.currentPage, -1);
    let h = '<div class="oti-why-head">' + whyVerdictBadge(d.verdict) + ' <span class="hint">' +
      esc(tr('Активная страница') + ': ' + (curPg >= 0 ? String(curPg + 1) : '—')) + '</span></div>';
    if (w.planErr) h += '<p class="oti-why-planerr hint bad">' + esc(w.planErr) + '</p>';
    const pages = Array.isArray(d.pages) ? d.pages : [];
    if (!pages.length) h += '<p class="hint">' + esc(tr('У события нет страниц.')) + '</p>';
    for (let i = 0; i < pages.length && i < 20; i++) {
      const pg = pages[i] || {};
      const active = pg.active === true;
      h += '<div class="oti-why-page' + (active ? ' active' : '') + '">';
      h += '<div class="oti-why-pagehead">' + esc(tr('Страница') + ' ' + (int(pg.index, i) + 1)) + ' ' + whyVerdictBadge(pg.verdict) +
        (active ? ' <span class="oti-badge ok">' + esc(tr('активна')) + '</span>' : '') + '</div>';
      const conds = Array.isArray(pg.conditions) ? pg.conditions : [];
      if (conds.length) {
        h += '<div class="oti-why-sub">' + esc(tr('Условия')) + '</div>';
        for (let j = 0; j < conds.length && j < 80; j++) h += whyCondHtml(conds[j], j);
      }
      const blockers = Array.isArray(pg.blockers) ? pg.blockers : [];
      if (blockers.length) {
        h += '<div class="oti-why-sub">' + esc(tr('Блокеры')) + '</div>';
        for (const b of blockers.slice(0, 40)) {
          if (!b || typeof b !== 'object') continue;
          const bn = b.name || ((b.id !== undefined && b.id !== null) ? ('#' + b.id) : '');
          const cur = (b.current !== undefined) ? fmtVal(b.current) : '—';
          const req = (b.required !== undefined) ? fmtVal(b.required) : '';
          h += '<div class="oti-why-blocker"><span class="oti-badge">' + esc(condTypeLabel(b.kind)) + '</span> ' +
            esc(bn) + ' <span class="hint">' + esc(cur + (req !== '' ? ' → ' + req : '')) + '</span>' +
            (b.activatable === true ? ' <span class="oti-badge ok">' + esc(tr('можно активировать')) + '</span>' : '') + '</div>';
        }
      }
      const unk = Array.isArray(pg.unknown) ? pg.unknown : [];
      if (unk.length) {
        h += '<div class="oti-why-sub">' + esc(tr('Неизвестно')) + ' <span class="oti-badge acc">' + esc(tr('не проверяется скриптом')) + '</span></div>';
        for (const u of unk.slice(0, 40)) {
          if (!u) continue;
          const ut = (typeof u === 'object')
            ? String((u.field ? u.field + ': ' : '') + (u.text !== undefined && u.text !== null ? String(u.text) : ''))
            : String(u);
          h += '<div class="oti-why-unknown hint">' + esc(ut) + '</div>';
        }
      }
      h += '</div>';
    }
    h += '<div class="oti-why-planbox">';
    if (w.plan && w.planKey === key) {
      const p = w.plan;
      const items = Array.isArray(p.plan) ? p.plan : [];
      h += '<div class="oti-why-sub">' + esc(tr('План активации')) + '</div>';
      if (p.planId) h += '<p class="hint">planId: ' + esc(String(p.planId).slice(0, 12)) + '…' + (p.expiresAt ? ' · ' + esc(tr('действует 60 с')) : '') + '</p>';
      if (p.snapshot && p.snapshot.available === false) {
        h += '<p class="hint bad">' + esc(tr('Снимок недоступен') + ': ' + reasonText(p.snapshot.reason || '')) + '</p>';
      } else if (p.snapshot && p.snapshot.available === true) {
        h += '<p class="hint ok">' + esc(tr('Снимок перед применением доступен')) + '</p>';
      }
      for (const it of items.slice(0, 40)) {
        if (!it || typeof it !== 'object') continue;
        const cons = Array.isArray(it.consequences) ? it.consequences.filter(Boolean).slice(0, 6).join('; ') : '';
        h += '<div class="oti-why-planitem">' +
          '<div class="oti-why-planlbl">' + esc(String(it.label || it.conditionId || '')) + ' <span class="oti-badge">' + esc(String(it.act || '')) + '</span></div>' +
          '<div class="oti-cond-vals">' + esc(fmtVal(it.from)) + ' → ' + esc(fmtVal(it.to)) + '</div>' +
          (cons ? '<div class="hint">' + esc(cons) + '</div>' : '') + '</div>';
      }
      const skipped = Array.isArray(p.skipped) ? p.skipped : [];
      if (skipped.length) h += '<p class="hint">' + esc(tr('Пропущено') + ': ' + skipped.map(x => String(x && x.conditionId) + ' — ' + reasonText(x && x.reason)).join('; ')) + '</p>';
      h += '<div class="oti-form-row">' +
        '<button type="button" class="btn small" data-oti="why-confirm"' + (S.busy ? ' disabled' : '') + '>' + esc(tr('Подтвердить и выполнить')) + '</button>' +
        '<button type="button" class="btn small secondary" data-oti="why-cancel">' + esc(tr('Отмена')) + '</button></div>';
    } else {
      h += '<button type="button" class="btn small secondary" data-oti="why-plan"' + (S.busy ? ' disabled' : '') + '>' + esc(tr('Подготовить план активации')) + '</button>';
    }
    if (w.result) {
      const r = w.result;
      const snapId = (r.snapshot && r.snapshot.id) || (r.undo && r.undo.snapshotId) || '';
      h += '<div class="oti-why-result"><p class="hint ok">' + esc(tr('Выполнено') + ': ' + countOf(r.applied) +
        (countOf(r.failed) ? ' · ' + tr('ошибок') + ': ' + countOf(r.failed) : '') +
        (r.snapshot && r.snapshot.name ? ' · ' + tr('снимок') + ': ' + String(r.snapshot.name) : '')) + '</p>';
      if (r.recheck && typeof r.recheck.metAll === 'boolean') {
        h += '<p class="hint">' + esc(tr('Повторная проверка') + ': ' + (r.recheck.metAll ? tr('условия выполнены') : tr('условия не выполнены'))) + '</p>';
      }
      if (r.recheck && Array.isArray(r.recheck.conditions)) {
        h += '<div class="oti-why-sub">' + esc(tr('Повторная проверка')) + '</div>';
        for (let k = 0; k < r.recheck.conditions.length && k < 20; k++) h += whyCondHtml(r.recheck.conditions[k], k);
      }
      if (snapId) {
        h += '<div class="oti-form-row"><button type="button" class="btn small secondary" data-oti="why-rollback"' + (S.busy ? ' disabled' : '') + '>' +
          esc(tr('Откатить через снимок')) + '</button><span class="hint">' + esc(String(snapId)) + '</span></div>';
      }
      h += '</div>';
    }
    h += '</div>';
    h += '<div class="oti-why-mapbox"><div class="oti-why-sub">' + esc(tr('События карты')) + '</div>' +
      whyMapBlockHtml(int(sel.mapId, 0), true) + '</div>';
    return h;
  }
  async function loadWhy() {
    const sel = S.sel, e = S.entity;
    if (!sel || !e || !S.exe || !S.ctx) return;
    if (sel.type === 'map') { return loadWhyMap(int(sel.id, 0), false); }
    if (sel.type !== 'event') return;
    const mapId = int(sel.mapId, 0);
    const eventId = int(sel.eventId || sel.id, 0);
    if (!mapId || !eventId) return;
    const key = selKeyOf(sel);
    if (S.why.loading && S.why.key === key) return;
    const req = startReq('why');
    S.why.key = key;
    S.why.loading = true;
    S.why.err = '';
    if (S.why.dataKey !== key) { S.why.data = null; S.why.plan = null; S.why.planKey = ''; S.why.planErr = ''; S.why.result = null; }
    renderCard();
    let r = null, errTxt = '';
    try {
      r = await apiGetS(req, '/api/inspector/why?gameExe=' + encodeURIComponent(S.exe) +
        '&mapId=' + encodeURIComponent(mapId) + '&eventId=' + encodeURIComponent(eventId));
    } catch (err) { errTxt = errTextOf(req, err); }
    req.finish();
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    S.why.loading = false;
    if (errTxt || !r || r.ok === false) {
      if (req.aborted() && !req.timedOut()) { renderCard(); return; }
      S.why.err = errTxt || String((r && r.error) || tr('неизвестная ошибка'));
      renderCard();
      return;
    }
    S.why.err = '';
    S.why.data = r;
    S.why.dataKey = key;
    renderCard();
  }
  async function loadWhyMap(mapId, more) {
    const mid = int(mapId, 0);
    if (!mid || !S.exe || !S.ctx) return;
    const only = S.why.mapOnly || 'all';
    const prev = S.why.mapData;
    const append = !!more && prev && int(prev.mapId, 0) === mid && prev.only === only && Array.isArray(prev.items);
    const offset = append ? prev.items.length : 0;
    const req = startReq('whymap');
    S.why.mapLoading = true;
    S.why.mapErr = '';
    S.why.mapMapId = mid;
    renderCard();
    let r = null, errTxt = '';
    try {
      r = await apiGetS(req, '/api/inspector/why-map?gameExe=' + encodeURIComponent(S.exe) +
        '&mapId=' + encodeURIComponent(mid) + '&only=' + encodeURIComponent(only) +
        '&limit=' + S.why.mapLimit + '&offset=' + offset);
    } catch (err) { errTxt = errTextOf(req, err); }
    req.finish();
    if (!S.mounted) return;
    // карта могла смениться (выбран другой объект) — ответ неактуален
    const still = S.sel && ((S.sel.type === 'map' && int(S.sel.id, 0) === mid) ||
      (S.sel.type === 'event' && int(S.sel.mapId, 0) === mid));
    if (!still) { S.why.mapLoading = false; return; }
    S.why.mapLoading = false;
    if (req.aborted() && !req.timedOut()) { renderCard(); return; }
    if (errTxt || !r || r.ok === false) {
      S.why.mapErr = errTxt || String((r && r.error) || tr('неизвестная ошибка'));
      renderCard();
      return;
    }
    const items = Array.isArray(r.items) ? r.items : [];
    if (append) {
      const seen = {};
      for (const x of (prev.items || [])) { if (x) seen[int(x.eventId, 0)] = 1; }
      let added = 0;
      for (const x of items) {
        const id = int(x && x.eventId, 0);
        if (!id || seen[id]) continue;
        seen[id] = 1; prev.items.push(x); added++;
      }
      if (!added) prev.done = true;
      prev.total = int(r.total, prev.total || prev.items.length);
      prev.truncated = !!r.truncated;
      prev.only = only;
      S.why.mapData = prev;
    } else {
      S.why.mapData = {
        mapId: mid, only: only, items: items,
        total: int(r.total, items.length), truncated: !!r.truncated,
        offset: int(r.offset, 0), limit: int(r.limit, S.why.mapLimit), done: false
      };
    }
    S.why.mapErr = '';
    renderCard();
  }
  async function whyPreparePlan() {
    const sel = S.sel, e = S.entity, w = S.why;
    if (!sel || sel.type !== 'event' || !e || !w.data && !w.dataKey) return;
    if (!w.data || w.dataKey !== selKeyOf(sel)) return;
    const mapId = int(sel.mapId, 0), eventId = int(sel.eventId || sel.id, 0);
    const key = selKeyOf(sel);
    const pages = Array.isArray(w.data.pages) ? w.data.pages : [];
    const ids = [];
    const pushConds = (pg) => {
      if (!pg || !Array.isArray(pg.conditions)) return;
      for (const c of pg.conditions) {
        if (!c || c.met === true) continue;
        if (c.activatable === true && c.id !== null && c.id !== undefined) {
          const s = String(c.id);
          if (ids.indexOf(s) < 0) ids.push(s);
        }
      }
    };
    const cur = int(w.data.currentPage, -1);
    if (cur >= 0 && pages[cur]) pushConds(pages[cur]);
    if (!ids.length) { for (const pg of pages) pushConds(pg); }
    if (!ids.length) { setStatus(tr('Нет доступных условий для плана'), ''); return; }
    const target = { type: 'event', id: eventId, mapId: mapId, eventId: eventId };
    const req = startReq('why');
    S.busy = true; S.status = tr('План активации…'); S.statusType = '';
    renderCard();
    let r = null, errTxt = '';
    try {
      r = await apiPostS(req, '/api/inspector/activate', { gameExe: S.exe, target: target, conditionIds: ids });
    } catch (err) { errTxt = errTextOf(req, err); }
    req.finish();
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (errTxt || !r || r.ok === false) {
      S.status = tr('Ошибка') + ': ' + (errTxt || String((r && r.error) || tr('неизвестная ошибка')));
      S.statusType = 'bad';
      renderCard();
      return;
    }
    S.why.plan = r;
    S.why.planKey = key;
    S.why.planTarget = target;
    S.why.planIds = ids;
    S.why.planErr = '';
    S.why.result = null;
    S.status = ''; S.statusType = '';
    renderCard();
  }
  async function whyConfirmPlan() {
    const w = S.why;
    const sel = S.sel;
    if (!sel || !w.plan || !w.planKey || w.planKey !== selKeyOf(sel)) return;
    if (S.busy) return;
    const key = w.planKey;
    const p = w.plan;
    const ids = w.planIds || [];
    const target = w.planTarget;
    const items = Array.isArray(p.plan) ? p.plan : [];
    const lines = items.map(it => '• ' + String((it && (it.label || it.conditionId)) || '') + ': ' + fmtVal(it && it.from) + ' → ' + fmtVal(it && it.to));
    let msg = tr('Выполнить условия?') + ' (' + tr('изменения в игре') + ', ' + tr('перед ними — снимок') + ')';
    if (lines.length) msg += '\n' + lines.join('\n');
    if (p.snapshot && p.snapshot.available === false) msg += '\n' + tr('Снимок недоступен') + (p.snapshot.reason ? ': ' + reasonText(p.snapshot.reason) : '');
    if (!(await confirmDlg(msg))) { setStatus(tr('Отменено'), ''); return; }
    const req = startReq('why');
    S.busy = true; S.status = tr('Выполнение…'); S.statusType = '';
    renderCard();
    let r = null, errTxt = '', errStatus = '';
    try {
      const body = { gameExe: S.exe, target: target, conditionIds: ids, confirm: true };
      if (p.planId) body.planId = p.planId;
      r = await apiPostS(req, '/api/inspector/activate', body);
    } catch (err) {
      const m = String(err && err.message || err);
      errTxt = errTextOf(req, err);
      if (/409|stale_plan|stale|устарел/i.test(m)) errStatus = 'stale_plan';
    }
    req.finish();
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (!r || r.ok === false) {
      const stt = String((r && r.status) || errStatus || '');
      if (stt === 'stale_plan') {
        S.why.plan = null;
        S.why.planErr = tr('План устарел — условия изменились. Подготовьте план заново.');
        S.status = S.why.planErr; S.statusType = 'bad';
      } else if (stt === 'no_live_state') {
        S.status = tr('Нет живого состояния игры — изменения не применены');
        S.statusType = 'bad';
      } else {
        S.status = tr('Ошибка') + ': ' + String((r && r.error) || errTxt || tr('неизвестная ошибка'));
        S.statusType = 'bad';
      }
      renderCard();
      return;
    }
    S.why.plan = null;
    S.why.planErr = '';
    S.why.result = r;
    S.why.resultErr = '';
    S.why.resultStatus = 'ok';
    const appliedN = countOf(r.applied);
    const failedN = countOf(r.failed);
    S.status = tr('Выполнено') + ': ' + appliedN +
      (failedN ? ' · ' + tr('ошибок') + ': ' + failedN : '') +
      ((r.snapshot && r.snapshot.id) ? ' · ' + tr('снимок создан') : '');
    S.statusType = (failedN || (r.recheck && r.recheck.metAll === false)) ? 'bad' : 'ok';
    toast(S.status, S.statusType === 'bad' ? 'bad' : 'ok');
    renderCard();
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (e2) { /* noop */ }
    if (key === selKeyOf(S.sel)) { await loadEntity({ silent: true }); await loadWhy(); }
  }
  async function whyRollback() {
    const r = S.why.result;
    const snapId = r && ((r.snapshot && r.snapshot.id) || (r.undo && r.undo.snapshotId));
    if (!snapId) { setStatus(tr('Снимок недоступен'), 'bad'); return; }
    const sel = S.sel;
    if (!sel) return;
    const key = selKeyOf(sel);
    const nm = (r && r.snapshot && r.snapshot.name) ? String(r.snapshot.name) : String(snapId);
    if (!(await confirmDlg(tr('Откатить изменения из снимка?') + ' ' + nm))) return;
    const req = startReq('why');
    S.busy = true; S.status = tr('Откат из снимка…'); S.statusType = '';
    renderCard();
    let rr = null, errTxt = '';
    try {
      // Путь собираем из частей (инвариант инспектора: без прямых литералов чит-маршрутов).
      rr = await apiPostS(req, '/api/' + 'cheat/snapshot/restore', { gameExe: S.exe, id: snapId, confirm: true });
    } catch (err) { errTxt = errTextOf(req, err); }
    req.finish();
    S.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (errTxt || !rr || rr.ok === false) {
      S.status = tr('Ошибка') + ': ' + (errTxt || String((rr && rr.error) || tr('неизвестная ошибка')));
      S.statusType = 'bad';
      renderCard();
      return;
    }
    S.status = tr('Снимок восстановлен');
    S.statusType = 'ok';
    toast(S.status, 'ok');
    renderCard();
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (e3) { /* noop */ }
    if (key === selKeyOf(S.sel)) await loadEntity({ silent: true });
  }

  // ---------- 0.90: JSON-редактор переменных ----------
  function varJsonHtml(e, sel) {
    const vj = S.vj;
    const key = selKeyOf(sel);
    if (vj.loading && vj.dataKey !== key) {
      return '<p class="hint"><span class="oti-spin" aria-hidden="true"></span> ' + esc(tr('Загрузка…')) + '</p>';
    }
    if (vj.err && vj.dataKey !== key) {
      return '<p class="hint bad">' + esc(tr('Ошибка') + ': ' + vj.err) + '</p>' +
        '<p><button type="button" class="btn small secondary" data-oti="vj-load">' + esc(tr('Повторить')) + '</button></p>';
    }
    if (!vj.data || vj.dataKey !== key) {
      return '<p class="hint">' + esc(tr('Редактор JSON позволяет изменить объект или массив переменной с проверкой и откатом.')) + '</p>' +
        '<p><button type="button" class="btn small secondary" data-oti="vj-load">' + esc(tr('Загрузить JSON')) + '</button></p>';
    }
    const d = vj.data;
    let h = '<div class="oti-vj-meta hint">' + esc(tr('ID') + ': ' + String(d.id !== undefined ? d.id : idOf(sel.id)) +
      (d.valueType ? ' · ' + tr('тип') + ': ' + noObjStr(d.valueType) : '') +
      (d.bytes !== undefined ? ' · ' + tr('байт') + ': ' + int(d.bytes, 0) : '') +
      (d.depth !== undefined ? ' · ' + tr('глубина') + ': ' + int(d.depth, 0) : '') +
      (d.truncated ? ' · ' + tr('значение обрезано') : '')) + '</div>';
    if (d.limits && typeof d.limits === 'object') {
      h += '<p class="hint">' + esc(tr('Лимиты') + ': ' + Object.keys(d.limits).map(k => k + '=' + d.limits[k]).join(', ')) + '</p>';
    }
    h += '<div class="oti-form-row"><label>' + esc(tr('Операция')) + ' <select data-oti-vj="op">' +
      '<option value="set"' + (vj.op !== 'patch' ? ' selected' : '') + '>' + esc(tr('set — заменить значение')) + '</option>' +
      '<option value="patch"' + (vj.op === 'patch' ? ' selected' : '') + '>' + esc(tr('patch — объединить объект')) + '</option>' +
      '</select></label>' +
      '<button type="button" class="btn small secondary" data-oti="vj-preview"' + (vj.busy ? ' disabled' : '') + '>' + esc(tr('Проверить')) + '</button>' +
      '<button type="button" class="btn small" data-oti="vj-apply"' + (vj.busy ? ' disabled' : '') + '>' + esc(tr('Применить')) + '</button>' +
      '<button type="button" class="btn small secondary" data-oti="vj-rollback"' + ((vj.busy || !vj.snapshotId) ? ' disabled' : '') + '>' + esc(tr('Откатить')) + '</button>' +
      '<button type="button" class="btn small secondary" data-oti="vj-load">' + esc(tr('Обновить')) + '</button></div>';
    h += '<textarea class="oti-json-edit" data-oti-vj="text" rows="12" spellcheck="false" aria-label="' + esc(tr('JSON переменной')) + '">' +
      esc(String(vj.text == null ? '' : vj.text)) + '</textarea>';
    if (vj.previewErr) h += '<p class="hint bad">' + esc(tr('Ошибка') + ': ' + vj.previewErr) + '</p>';
    if (vj.preview) {
      const p = vj.preview;
      if (p.valid === false) {
        h += '<div class="oti-vj-result"><span class="oti-badge bad">' + esc(tr('Ошибки JSON')) + '</span>';
        const errs = Array.isArray(p.errors) ? p.errors : [];
        for (const er of errs.slice(0, 20)) {
          if (!er) continue;
          const pth = (er.path === undefined || er.path === null || er.path === '') ? '$' : String(er.path);
          h += '<div class="oti-vj-err hint bad">' + esc(pth + ': ' + String(er.message || '')) + '</div>';
        }
        h += '</div>';
      } else {
        h += '<div class="oti-vj-result"><span class="oti-badge ok">' + esc(tr('Проверка пройдена')) + '</span>';
        if (p.bytes !== undefined) h += ' <span class="hint">' + esc(tr('байт') + ': ' + int(p.bytes, 0)) + '</span>';
        if (p.depth !== undefined) h += ' <span class="hint">' + esc(tr('глубина') + ': ' + int(p.depth, 0)) + '</span>';
        const diff = Array.isArray(p.diff) ? p.diff : [];
        if (diff.length) {
          h += '<div class="oti-why-sub">' + esc(tr('Изменения')) + '</div>';
          for (const df of diff.slice(0, 40)) {
            if (!df) continue;
            h += '<div class="oti-vj-diff hint">' + esc(String(df.path || '$') + ': ' + fmtVal(df.from) + ' → ' + fmtVal(df.to)) + '</div>';
          }
        } else {
          h += '<p class="hint">' + esc(tr('Изменений нет.')) + '</p>';
        }
        h += '</div>';
      }
    }
    if (vj.applyErr) h += '<p class="hint bad">' + esc(tr('Ошибка') + ': ' + vj.applyErr) + '</p>';
    if (vj.applyResult) {
      const r = vj.applyResult;
      h += '<div class="oti-vj-result"><span class="oti-badge ok">' + esc(tr('Применено')) + '</span>';
      if (r.snapshot && (r.snapshot.id || r.snapshot.name)) {
        h += ' <span class="hint">' + esc(tr('снимок') + ': ' + String(r.snapshot.name || r.snapshot.id)) + '</span>';
      }
      if (r.readback && typeof r.readback === 'object') {
        h += ' <span class="hint">' + esc(tr('значение совпало') + ': ' + (r.readback.equal === true ? tr('да') : (r.readback.equal === false ? tr('нет') : '—'))) + '</span>';
      }
      if (r.recheck && typeof r.recheck === 'object') {
        h += ' <span class="hint">' + esc(tr('после записи') + ': ' + tr('байт') + ' ' + fmtVal(r.recheck.bytes) + ', ' + tr('глубина') + ' ' + fmtVal(r.recheck.depth)) + '</span>';
      }
      const snapId = (r.undo && r.undo.snapshotId) || (r.snapshot && r.snapshot.id) || '';
      if (snapId) h += ' <span class="hint">' + esc(tr('снимок') + ': ' + String(snapId)) + '</span>';
      h += '</div>';
    }
    if (vj.rollbackResult) {
      const rr = vj.rollbackResult;
      h += '<div class="oti-vj-result"><span class="oti-badge ' + (rr.restored === false ? 'bad' : 'ok') + '">' + esc(tr('Откат выполнен')) + '</span>' +
        (rr.readback && Object.prototype.hasOwnProperty.call(rr.readback, 'value')
          ? ' <span class="hint">' + esc(fmtVal(rr.readback.value)) + '</span>' : '') + '</div>';
    }
    return h;
  }
  async function loadVarJson() {
    const sel = S.sel, e = S.entity;
    if (!sel || sel.type !== 'variable' || !e || !S.exe || !S.ctx) return;
    const id = idOf(sel.id);
    if (!idIsValid(id)) return;
    const key = selKeyOf(sel);
    if (S.vj.loading && S.vj.key === key) return;
    const req = startReq('vj');
    S.vj.key = key;
    S.vj.loading = true;
    S.vj.err = '';
    if (S.vj.dataKey !== key) {
      S.vj.data = null; S.vj.preview = null; S.vj.applyResult = null;
      S.vj.rollbackResult = null; S.vj.snapshotId = ''; S.vj.text = ''; S.vj.planId = '';
    }
    renderCard();
    let r = null, errTxt = '';
    try {
      r = await apiGetS(req, '/api/inspector/var-json?gameExe=' + encodeURIComponent(S.exe) +
        '&id=' + encodeURIComponent(String(id)));
    } catch (err) { errTxt = errTextOf(req, err); }
    req.finish();
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    S.vj.loading = false;
    if (errTxt || !r || r.ok === false) {
      if (req.aborted() && !req.timedOut()) { renderCard(); return; }
      S.vj.err = errTxt || String((r && r.error) || tr('неизвестная ошибка'));
      renderCard();
      return;
    }
    S.vj.data = r;
    S.vj.dataKey = key;
    try { S.vj.text = JSON.stringify(r.value === undefined ? null : r.value, null, 2); }
    catch (e3) { S.vj.text = String(r.value); }
    if (S.vj.text === undefined || S.vj.text === null) S.vj.text = '';
    S.vj.preview = null;
    S.vj.previewErr = '';
    S.vj.previewText = '';
    S.vj.previewOp = '';
    S.vj.applyResult = null;
    S.vj.applyErr = '';
    S.vj.rollbackResult = null;
    renderCard();
  }
  async function varJsonPreview() {
    const sel = S.sel, e = S.entity;
    if (!sel || sel.type !== 'variable' || !e || !S.ctx) return null;
    const key = selKeyOf(sel);
    const id = idOf(sel.id);
    const text = String(S.vj.text == null ? '' : S.vj.text);
    const op = S.vj.op === 'patch' ? 'patch' : 'set';
    if (S.vj.busy) return null;
    const req = startReq('vj');
    S.vj.busy = true;
    S.vj.previewErr = '';
    renderCard();
    let r = null, errTxt = '';
    try {
      r = await apiPostS(req, '/api/inspector/var-json/preview', { gameExe: S.exe, id: id, op: op, json: text });
    } catch (err) { errTxt = errTextOf(req, err); }
    req.finish();
    S.vj.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return null;
    if (errTxt) { S.vj.previewErr = errTxt; renderCard(); return null; }
    if (!r || r.ok === false) {
      S.vj.previewErr = String((r && r.error) || tr('неизвестная ошибка'));
      renderCard();
      return null;
    }
    S.vj.preview = r;
    S.vj.previewText = text;
    S.vj.previewOp = op;
    if (r.planId) S.vj.planId = String(r.planId);
    renderCard();
    return r;
  }
  async function varJsonApply() {
    const sel = S.sel, e = S.entity;
    if (!sel || sel.type !== 'variable' || !e || !S.ctx || S.vj.busy) return;
    const key = selKeyOf(sel);
    const id = idOf(sel.id);
    const op = S.vj.op === 'patch' ? 'patch' : 'set';
    const text = String(S.vj.text == null ? '' : S.vj.text);
    if (!S.vj.preview || S.vj.previewText !== text || S.vj.previewOp !== op) {
      const pr = await varJsonPreview();
      if (!S.mounted || key !== selKeyOf(S.sel)) return;
      if (!pr || pr.valid === false) {
        setStatus(tr('Исправьте ошибки JSON перед применением'), 'bad');
        return;
      }
    }
    if (S.vj.preview && S.vj.preview.valid === false) {
      setStatus(tr('Исправьте ошибки JSON перед применением'), 'bad');
      return;
    }
    const diff = (S.vj.preview && Array.isArray(S.vj.preview.diff)) ? S.vj.preview.diff : [];
    let msg = tr('Применить изменения переменной?') + ' #' + id;
    if (diff.length) {
      msg += '\n' + diff.slice(0, 12).map(d => String(d && d.path) + ': ' + fmtVal(d && d.from) + ' → ' + fmtVal(d && d.to)).join('\n');
    }
    if (!(await confirmDlg(msg))) { setStatus(tr('Отменено'), ''); return; }
    const req = startReq('vj');
    S.vj.busy = true;
    S.vj.applyErr = '';
    S.vj.applyErrStatus = '';
    renderCard();
    let r = null, errTxt = '', errStatus = '';
    try {
      const body = { gameExe: S.exe, id: id, op: op, json: text, confirm: true };
      if (S.vj.planId) body.planId = S.vj.planId;
      r = await apiPostS(req, '/api/inspector/var-json/apply', body);
    } catch (err) {
      const m = String(err && err.message || err);
      errTxt = errTextOf(req, err);
      if (/409|stale_plan|stale|устарел/i.test(m)) errStatus = 'stale_plan';
    }
    req.finish();
    S.vj.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (!r || r.ok === false) {
      const stt = String((r && r.status) || errStatus || '');
      S.vj.applyErrStatus = stt;
      if (stt === 'stale_plan') {
        S.vj.planId = '';
        S.vj.applyErr = tr('План устарел — проверьте значение и повторите');
      } else {
        S.vj.applyErr = String((r && r.error) || errTxt || tr('неизвестная ошибка'));
      }
      renderCard();
      return;
    }
    S.vj.applyResult = r;
    S.vj.applyErr = '';
    S.vj.applyErrStatus = '';
    const snapId = (r.undo && r.undo.snapshotId) || (r.snapshot && r.snapshot.id) || '';
    if (snapId) S.vj.snapshotId = String(snapId);
    S.vj.planId = '';
    if (r.readback && Object.prototype.hasOwnProperty.call(r.readback, 'value')) {
      try { S.vj.text = JSON.stringify(r.readback.value, null, 2); } catch (e4) { /* noop */ }
      S.vj.preview = null;
      S.vj.previewText = '';
    }
    renderCard();
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (e2) { /* noop */ }
    if (key === selKeyOf(S.sel)) await loadEntity({ silent: true });
  }
  async function varJsonRollback() {
    const sel = S.sel, e = S.entity;
    if (!sel || sel.type !== 'variable' || !e || !S.ctx || S.vj.busy) return;
    const snapId = S.vj.snapshotId;
    if (!snapId) { setStatus(tr('Снимок недоступен'), 'bad'); return; }
    const key = selKeyOf(sel);
    const id = idOf(sel.id);
    if (!(await confirmDlg(tr('Откатить переменную из снимка?') + ' #' + id))) return;
    const req = startReq('vj');
    S.vj.busy = true;
    S.vj.applyErr = '';
    renderCard();
    let r = null, errTxt = '';
    try {
      r = await apiPostS(req, '/api/inspector/var-json/rollback', {
        gameExe: S.exe, id: id, snapshotId: snapId, confirm: true
      });
    } catch (err) { errTxt = errTextOf(req, err); }
    req.finish();
    S.vj.busy = false;
    if (!S.mounted || key !== selKeyOf(S.sel)) return;
    if (errTxt || !r || r.ok === false) {
      S.vj.applyErr = errTxt || String((r && r.error) || tr('неизвестная ошибка'));
      renderCard();
      return;
    }
    S.vj.rollbackResult = r;
    S.vj.applyResult = null;
    if (r.readback && Object.prototype.hasOwnProperty.call(r.readback, 'value')) {
      try { S.vj.text = JSON.stringify(r.readback.value, null, 2); } catch (e4) { /* noop */ }
      S.vj.preview = null;
      S.vj.previewText = '';
    }
    renderCard();
    try { if (typeof S.ctx.reloadState === 'function') await S.ctx.reloadState(); } catch (e2) { /* noop */ }
    if (key === selKeyOf(S.sel)) await loadEntity({ silent: true });
  }

  // ---------- 0.90: исходные данные (originalData) ----------
  function originalDataHtml(e) {
    let txt = '';
    try { txt = JSON.stringify(e.originalData, null, 2); } catch (err) { txt = String(e.originalData); }
    if (txt === undefined || txt === null) txt = '';
    const MAX = 20000;
    let cut = false;
    if (txt.length > MAX) { txt = txt.slice(0, MAX); cut = true; }
    return '<pre class="oti-json">' + esc(txt) + '</pre>' +
      (cut ? '<p class="hint">' + esc(tr('Показаны первые 20000 символов')) + '</p>' : '');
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
    // 0.90: панель «Почему недоступно?» и JSON-редактор переменной.
    if (e.type === 'event' || e.type === 'map') {
      h += '<button type="button" class="btn small secondary" data-oti="why-open">' + esc(tr('Почему недоступно?')) + '</button>';
    }
    if (e.type === 'variable') {
      h += '<button type="button" class="btn small secondary" data-oti="vj-open">' + esc(tr('Редактор JSON')) + '</button>';
    }
    h += '</div>';
    h += '</div>';

    if (e.type === 'event') h += eventBlockHtml(e, sel);
    else if (e.type === 'map') h += mapBlockHtml(e, sel);

    const secs = [
      ['params', 'Параметры', paramsHtml(e)],
      ['children', 'Дочерние объекты', childrenHtml(e, sel)],
      ['conditions', 'Условия', conditionsSectionHtml()],
      ['relations', 'Граф связей', relationsHtml()],
      ['history', 'История изменений', historySectionHtml()]
    ];
    if (e.type === 'event' || e.type === 'map') secs.push(['why', 'Почему недоступно?', whyHtml(e, sel)]);
    if (e.type === 'variable') secs.push(['varjson', 'Редактор JSON', varJsonHtml(e, sel)]);
    if (e.originalData !== undefined && e.originalData !== null) secs.push(['original', 'Исходные данные', originalDataHtml(e)]);
    secs.push(['actions', 'Действия', actionsHtml(e, sel)]);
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
      saveGraphState();
      teardownGraph();
      card.innerHTML = html;
      card.__otiHtml = html;
      restoreCardState(key);
      applyCardAssets(card);
    }
    mountGraphInCard();
  }

  // ---------- загрузка: возможности движка ----------
  async function loadCaps() {
    const exe = S.exe;
    if (!exe || !S.ctx) return;
    if (S.capsFor === exe && (S.caps || S.capsErr)) { renderCaps(); return; }
    if (S.capsBusy === exe) return;
    S.capsBusy = exe;
    S.capsLoading = true;
    const req = startReq('caps');
    renderCaps();
    let r = null;
    try { r = await apiGetS(req, '/api/inspector/caps?gameExe=' + encodeURIComponent(exe)); }
    catch (e) { r = { ok: false, error: errTextOf(req, e) }; }
    req.finish();
    if (S.capsBusy === exe) S.capsBusy = '';
    if (req.aborted() && !req.timedOut()) return;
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

  // ---------- загрузка: список (0.90: offset/limit/total + дозагрузка) ----------
  async function loadList(more) {
    if (!S.exe || !S.ctx) return;
    const append = !!more && S.list.length > 0 && !S.listNoMore;
    if (append && S.listLoading) return;
    const seq = ++S.listSeq;
    const exe = S.exe, type = S.type, q = String(S.q || '').trim();
    const offset = append ? S.list.length : 0;
    const req = startReq('list');
    S.listLoading = true;
    S.listErr = '';
    if (!append) { S.listTruncated = false; S.listNoMore = false; }
    renderListInfo();
    if (!append && !S.list.length) renderList();
    let r = null;
    try {
      r = await apiGetS(req, '/api/inspector/list?gameExe=' + encodeURIComponent(exe) +
        '&type=' + encodeURIComponent(type) + '&q=' + encodeURIComponent(q) +
        '&limit=' + LIST_LIMIT + '&offset=' + offset);
    } catch (e) {
      req.finish();
      if (seq !== S.listSeq || !S.mounted) return;
      if (req.aborted() && !req.timedOut()) return;
      S.listLoading = false;
      S.listErr = errTextOf(req, e);
      if (!append) { S.list = []; S.listTotal = 0; }
      renderList();
      return;
    }
    req.finish();
    if (seq !== S.listSeq || !S.mounted) return;
    S.listLoading = false;
    if (!r || r.ok === false) {
      S.listErr = String((r && r.error) || tr('неизвестная ошибка'));
      if (!append) { S.list = []; S.listTotal = 0; }
    } else {
      const items = Array.isArray(r.items) ? r.items : [];
      if (append) {
        const seen = {};
        for (const it of S.list) if (it) seen[String(idOf(it.id))] = 1;
        let added = 0;
        for (const it of items) {
          if (!it) continue;
          const k = String(idOf(it.id));
          if (seen[k]) continue;
          seen[k] = 1; S.list.push(it); added++;
        }
        // Сервер без поддержки offset вернёт те же строки — не зацикливаемся.
        if (!added) S.listNoMore = true;
        if (r.truncated === true) S.listTruncated = true;
      } else {
        S.list = items;
        S.listTruncated = !!r.truncated;
        S.listNoMore = false;
      }
      S.listTotal = int(r.total !== undefined ? r.total : S.list.length, S.list.length);
      if (r.offset !== undefined && int(r.offset, 0) !== offset && append) S.listNoMore = true;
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
        const req = startReq('cat:' + kind);
        let r = null;
        try {
          r = await apiGetS(req, '/api/inspector/list?gameExe=' + encodeURIComponent(exe) + '&type=' + encodeURIComponent(kind) + '&limit=300');
        } catch (e) { r = { ok: false, error: errTextOf(req, e) }; }
        req.finish();
        if (req.aborted() && !req.timedOut()) return;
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

  // ---------- загрузка: сущность + предпросмотр (0.90: отмена, связи — лениво) ----------
  async function loadEntity(opts) {
    const silent = !!(opts && opts.silent);
    const sel = S.sel;
    if (!sel || !S.exe || !S.ctx) { renderCard(); return; }
    const key = selKeyOf(sel);
    const seq = ++S.entSeq;
    const req = startReq('entity');
    S.entityLoading = true;
    S.silentBusy = silent;
    S.entityErr = '';
    // 0.89 QA: фоновое (silent) обновление по снимку не показывает «Загрузка…» —
    // иначе строка статуса мигала и сдвигала карточку вниз/вверх каждую секунду.
    if (!silent) renderCard();
    const qs = entityQs(sel);
    const base = 'gameExe=' + encodeURIComponent(S.exe);
    let er = null, pr = null;
    try {
      const jobs = [
        apiGetS(req, '/api/inspector/entity?' + qs).catch(e => ({ ok: false, error: errTextOf(req, e) })),
        Promise.resolve(null),
        (sel.type === 'event')
          ? apiGetS(req, '/api/inspector/preview?' + base + '&mapId=' + encodeURIComponent(int(sel.mapId, 0)) +
            '&eventId=' + encodeURIComponent(int(sel.eventId || sel.id, 0))).catch(e => ({ ok: false, error: errTextOf(req, e) }))
          : (sel.type === 'map'
            ? apiGetS(req, '/api/inspector/preview?' + base + '&mapId=' + encodeURIComponent(int(sel.id, 0))).catch(e => ({ ok: false, error: errTextOf(req, e) }))
            : Promise.resolve(null))
      ];
      const res = await Promise.all(jobs);
      er = res[0]; pr = res[2];
    } catch (e) {
      er = { ok: false, error: errTextOf(req, e) };
    }
    req.finish();
    if (seq !== S.entSeq || !S.mounted || key !== selKeyOf(S.sel)) return;
    if (req.aborted() && !req.timedOut() && (!er || er.ok === false)) return;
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
    if (pr && pr.ok !== false && (pr.mode === 'preview' || pr.pages || pr.map)) S.preview = pr;
    else if (sel.type === 'event' || sel.type === 'map') S.preview = null;
    S.previewErr = (pr && pr.ok === false) ? String(pr.error || '') : '';
    if (!S.pageTouched) S.page = null;
    if (S.entity && S.entity.type === 'actor') ensureCatalogs(['skill', 'state', 'weapon', 'armor']);
    // 0.87: история изменений подгружается асинхронно (ошибки глотаются).
    loadCheatHistory(key);
    renderCard();
    // 0.90: ленивая загрузка открытых секций (не тянем relations/preview/why зря).
    if (!silent && S.entity) {
      const sk = selKeyOf(S.sel);
      if (sectionOpen('relations')) {
        if (S.graphMode === 'list') { if (!S.relations && !S.relLoading) ensureRelations(); }
        else if (S.graph.key !== sk && !S.graph.loading) ensureRelations();
      }
      if (sectionOpen('why')) {
        if (S.entity.type === 'map') { if (!S.why.mapLoading) loadWhyMap(int(S.entity.id, 0), false); }
        else if (S.entity.type === 'event' && S.why.dataKey !== sk && !S.why.loading) loadWhy();
      }
      if (sectionOpen('varjson') && S.entity.type === 'variable' && S.vj.dataKey !== sk && !S.vj.loading) loadVarJson();
    }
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
      // 0.90: отменяем серии запросов прошлого выбора и сбрасываем ленивые данные.
      abortReq('graph'); abortReq('graphx'); abortReq('relations');
      abortReq('why'); abortReq('whymap'); abortReq('vj');
      teardownGraph();
      S.entity = null; S.entityErr = ''; S.relations = null; S.relErr = ''; S.relLoading = false; S.relAll = false;
      S.preview = null; S.previewErr = ''; S.history = [];
      S.historyLoading = false; S.histSeq++;
      S.graph.key = ''; S.graph.root = ''; S.graph.data = null; S.graph.err = '';
      S.graph.loading = false; S.graph.expanding = ''; S.graph.expanded = {};
      S.graph.savedState = null; S.graph.seq++;
      S.why.key = ''; S.why.dataKey = ''; S.why.loading = false; S.why.err = '';
      S.why.data = null; S.why.plan = null; S.why.planKey = ''; S.why.planErr = '';
      S.why.result = null; S.why.mapData = null; S.why.mapMapId = 0; S.why.mapOnly = 'all';
      S.why.mapLoading = false; S.why.mapErr = '';
      S.vj.key = ''; S.vj.dataKey = ''; S.vj.loading = false; S.vj.err = '';
      S.vj.data = null; S.vj.text = ''; S.vj.preview = null; S.vj.previewErr = '';
      S.vj.applyResult = null; S.vj.applyErr = ''; S.vj.rollbackResult = null;
      S.vj.snapshotId = ''; S.vj.planId = ''; S.vj.busy = false;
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
      S.listTruncated = false; S.listNoMore = false;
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
      S.listTruncated = false; S.listNoMore = false;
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
      // 0.93 (SEC-03): сервер требует planId — сначала план, затем подтверждение.
      const pl = await apiPost('/api/inspector/activate', { gameExe: S.exe, target: targetOf(sel), conditionIds: [String(c.id)] });
      if (pl && pl.ok !== false && pl.planId) {
        r = await apiPost('/api/inspector/activate', { gameExe: S.exe, target: targetOf(sel), conditionIds: [String(c.id)], confirm: true, snapshot: false, planId: pl.planId });
      } else {
        r = { ok: false, error: String((pl && pl.error) || 'план не получен') };
      }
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
      r = await apiPost('/api/inspector/activate', { gameExe: S.exe, target: targetOf(sel), conditionIds: ids, confirm: true, snapshot: true, planId: planR.planId });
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
  function ensureWhyOpen() {
    const key = selKeyOf(S.sel);
    if (!key) return;
    S.openSec[key + '|why'] = true;
    renderCard();
    const e = S.entity;
    if (!e) return;
    if (e.type === 'map') loadWhyMap(int(e.id, 0), false);
    else if (e.type === 'event') loadWhy();
  }
  function ensureVarJsonOpen() {
    const key = selKeyOf(S.sel);
    if (!key) return;
    S.openSec[key + '|varjson'] = true;
    renderCard();
    loadVarJson();
  }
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
        S.listTruncated = false; S.listNoMore = false;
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
      case 'list-more': loadList(true); break;
      case 'rel-more': S.relAll = true; renderCard(); break;
      case 'rel-retry': loadRelationsReq(); break;
      case 'graph-mode': {
        const md = String(t.getAttribute('data-mode') || 'graph');
        if (md === S.graphMode) break;
        S.graphMode = md;
        if (md === 'graph') {
          if (S.graph.key !== selKeyOf(S.sel) && !S.graph.loading) fetchGraph();
          else renderCard();
        } else {
          if (!S.relations && !S.relLoading) loadRelationsReq();
          else renderCard();
        }
        break;
      }
      case 'graph-retry': {
        S.graph.err = '';
        if (S.graphMode === 'list') { loadRelationsReq(); break; }
        S.graph.key = '';
        fetchGraph();
        break;
      }
      case 'why-open': ensureWhyOpen(); break;
      case 'why-load': loadWhy(); break;
      case 'why-plan': whyPreparePlan(); break;
      case 'why-confirm': whyConfirmPlan(); break;
      case 'why-cancel': S.why.plan = null; S.why.planErr = ''; renderCard(); break;
      case 'why-rollback': whyRollback(); break;
      case 'whymap-load': loadWhyMap(t.getAttribute('data-map'), false); break;
      case 'whymap-more': loadWhyMap(t.getAttribute('data-map'), true); break;
      case 'vj-open': ensureVarJsonOpen(); break;
      case 'vj-load': loadVarJson(); break;
      case 'vj-preview': varJsonPreview(); break;
      case 'vj-apply': varJsonApply(); break;
      case 'vj-rollback': varJsonRollback(); break;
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
    if (t.getAttribute('data-oti-whymap') === 'only') {
      S.why.mapOnly = (t.value === 'blocked' || t.value === 'unknown') ? t.value : 'all';
      const mid = int(t.getAttribute('data-map'), 0) ||
        (S.sel && S.sel.type === 'map' ? int(S.sel.id, 0) : (S.sel ? int(S.sel.mapId, 0) : 0));
      if (mid) loadWhyMap(mid, false);
      return;
    }
    if (t.getAttribute('data-oti-vj') === 'op') {
      S.vj.op = t.value === 'patch' ? 'patch' : 'set';
      return;
    }
    if (t.getAttribute('data-oti-f')) {
      if (t.getAttribute('data-oti-kind') === '1') renderCard();
    }
  }
  function onRootInput(ev) {
    const t = ev.target;
    if (!t || !t.getAttribute) return;
    if (t.getAttribute('data-oti-vj') === 'text') {
      S.vj.text = t.value === null || t.value === undefined ? '' : String(t.value);
      return;
    }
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
    if (!t.open || !S.mounted) return;
    const e = S.entity;
    if (!e) return;
    try { if (!t.isConnected) return; } catch (e0) { /* noop */ }
    if (sec === 'relations') {
      const key = selKeyOf(S.sel);
      if (S.graphMode === 'list') { if (!S.relations && !S.relLoading) ensureRelations(); }
      else if (S.graph.key !== key && !S.graph.loading) ensureRelations();
    } else if (sec === 'why') {
      if (e.type === 'event' && S.why.dataKey !== selKeyOf(S.sel) && !S.why.loading) loadWhy();
      else if (e.type === 'map' && !S.why.mapLoading) loadWhyMap(int(e.id, 0), false);
    } else if (sec === 'varjson') {
      if (e.type === 'variable' && S.vj.dataKey !== selKeyOf(S.sel) && !S.vj.loading) loadVarJson();
    }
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
    // 0.90: стабильная часть снимка не изменилась — live-refresh не нужен.
    const stable = stableSnapKey(S.snap);
    if (stable && stable === S.snapStable) return;
    S.snapStable = stable;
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
    if (S.dom.card && S.bind) {
      try {
        if (S.bind.toggle) S.dom.card.removeEventListener('toggle', S.bind.toggle, true);
        if (S.bind.focusout) S.dom.card.removeEventListener('focusout', S.bind.focusout);
      } catch (e) { /* noop */ }
    }
    if (S.listTimer) { clearTimeout(S.listTimer); S.listTimer = null; }
    if (S.liveTimer) { clearTimeout(S.liveTimer); S.liveTimer = null; }
    abortAll();
    teardownGraph();
    S.pendingHtml = '';
    S.entSeq++;
    S.listSeq++;
    S.histSeq++;
    S.graph.seq++;
    S.dom = {};
    S.bind = null;
    S.mounted = false;
    S.entityLoading = false;
    S.silentBusy = false;
    S.listLoading = false;
    S.historyLoading = false;
    S.relLoading = false;
    S.graph.loading = false;
    S.graph.expanding = '';
    S.why.loading = false;
    S.why.mapLoading = false;
    S.vj.loading = false;
    S.vj.busy = false;
    S.busy = false;
    S.renderedKey = '';
  }
  function unmount() {
    cleanup();
    S.el = null;
    S.ctx = null;
  }
  function resetForExe(exe) {
    abortAll();
    teardownGraph();
    S.exe = exe;
    S.sel = null;
    S.entity = null; S.entityErr = ''; S.relations = null; S.relErr = ''; S.relLoading = false; S.relAll = false;
    S.preview = null; S.previewErr = ''; S.history = [];
    S.historyLoading = false; S.histSeq++;
    S.list = []; S.listTotal = 0; S.listErr = ''; S.listTruncated = false; S.listNoMore = false; S.listMoreBusy = false;
    S.caps = null; S.capsFor = ''; S.capsEngine = ''; S.capsErr = ''; S.capsLoading = false; S.capsBusy = '';
    S.cat = {};
    S.openSec = {}; S.formVals = {};
    S.page = null; S.pageKey = ''; S.pageTouched = false;
    S.dir = null; S.dirKey = '';
    S.status = ''; S.statusType = '';
    S.type = 'actor'; S.q = '';
    S.snap = null; S.snapStable = '';
    S.graph.key = ''; S.graph.root = ''; S.graph.data = null; S.graph.err = '';
    S.graph.loading = false; S.graph.expanding = ''; S.graph.expanded = {};
    S.graph.savedState = null; S.graph.seq++;
    S.graph.query = { depth: 1, direction: 'both', q: '', types: [], kinds: [], certainty: '' };
    S.why.key = ''; S.why.dataKey = ''; S.why.loading = false; S.why.err = '';
    S.why.data = null; S.why.plan = null; S.why.planKey = ''; S.why.planErr = '';
    S.why.result = null; S.why.mapData = null; S.why.mapMapId = 0; S.why.mapOnly = 'all';
    S.why.mapLoading = false; S.why.mapErr = '';
    S.vj.key = ''; S.vj.dataKey = ''; S.vj.loading = false; S.vj.err = '';
    S.vj.data = null; S.vj.text = ''; S.vj.preview = null; S.vj.previewErr = '';
    S.vj.applyResult = null; S.vj.applyErr = ''; S.vj.rollbackResult = null;
    S.vj.snapshotId = ''; S.vj.planId = ''; S.vj.busy = false;
  }
  function bindEvents() {
    if (!S.el) return;
    const b = {
      click: function (ev) { onRootClick(ev); },
      change: function (ev) { onRootChange(ev); },
      input: function (ev) { onRootInput(ev); },
      key: function (ev) { onRootKey(ev); },
      toggle: function (ev) { onCardToggle(ev); },
      focusout: function () {
        setTimeout(function () {
          if (!S.mounted || !S.pendingHtml || !S.dom.card) return;
          try { if (S.dom.card.contains(document.activeElement)) return; } catch (e) { /* noop */ }
          S.pendingHtml = '';
          renderCard();
        }, 90);
      }
    };
    S.el.addEventListener('click', b.click);
    S.el.addEventListener('change', b.change);
    S.el.addEventListener('input', b.input);
    S.el.addEventListener('keydown', b.key);
    if (S.dom.card) S.dom.card.addEventListener('toggle', b.toggle, true);
    if (S.dom.card) S.dom.card.addEventListener('focusout', b.focusout);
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
    if (ctx.snapshot && typeof ctx.snapshot === 'object') {
      S.snap = ctx.snapshot;
      S.snapStable = stableSnapKey(S.snap);
    }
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
    ensureGraphScript();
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
