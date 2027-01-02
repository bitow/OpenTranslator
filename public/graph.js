'use strict';
// ============================================================
// OpenTranslator 0.90 — интерактивный граф зависимостей (SVG).
// window.OTGraph = { version, create(container, opts) }
// Без внешних библиотек: раскладка по слоям BFS от корня, pan/zoom
// (колесо/кнопки/перетаскивание), выбор узла/связи, подсветка
// связанных, поиск, фильтры по типам/видам связей/certainty,
// глубина 1..4 и направление (в т.ч. обратный поиск), причина связи
// (reason/vias), индикация truncated/лимитов и «Развернуть узел»
// (слияние ответа с защитой от циклов по visited-ключам).
// Данные приходят из /api/inspector/graph (контракт §4.1); запросы
// делает inspector.js через колбэки onQuery/onExpand.
// Все данные — только через textContent/DOM-API (без innerHTML).
// ============================================================
(function (global) {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var MAX_NODES = 400;
  var MAX_EDGES = 600;
  var VIEW_W = 900;
  var VIEW_H = 560;
  var RING = 132;
  var uid = 0;

  var TYPE_RU = {
    actor: 'Персонаж', skill: 'Навык', state: 'Состояние', item: 'Предмет',
    weapon: 'Оружие', armor: 'Броня', map: 'Карта', event: 'Событие',
    class: 'Класс', common_event: 'Общее событие', switch: 'Переключатель',
    variable: 'Переменная'
  };
  var REL_RU = {
    page_condition: 'условие страницы', command: 'команда', teaches: 'обучает',
    adds_state: 'накладывает состояние', drops: 'выдаёт предмет', on_map: 'на карте',
    uses_skill: 'использует навык', grants_item: 'даёт предмет', learn_requires: 'требует изучения'
  };

  function mk(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function sv(tag, attrs) {
    var el = document.createElementNS(NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k) && attrs[k] !== undefined && attrs[k] !== null) {
          el.setAttribute(k, String(attrs[k]));
        }
      }
    }
    return el;
  }
  function num(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : (d === undefined ? 0 : d);
  }
  function int(v, d) {
    var n = Math.trunc(Number(v));
    return isFinite(n) ? n : (d === undefined ? 0 : d);
  }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function safeCls(v) { return String(v == null ? '' : v).replace(/[^A-Za-z0-9_]/g, ''); }
  function nodeKey(n) {
    if (!n || typeof n !== 'object') return '';
    if (n.key !== undefined && n.key !== null && String(n.key) !== '') return String(n.key);
    return String(n.type || '') + ':' + String(n.id === undefined || n.id === null ? '' : n.id);
  }
  function nodeName(n) {
    if (!n) return '';
    return String(n.localizedName || n.name || n.originalName || n.key || ('#' + (n.id === undefined ? '' : n.id)));
  }
  function edgeKey(ed) {
    if (!ed) return '';
    return String(ed.from === undefined || ed.from === null ? '' : ed.from) + '|' +
      String(ed.to === undefined || ed.to === null ? '' : ed.to) + '|' +
      String(ed.kind === undefined || ed.kind === null ? '' : ed.kind);
  }
  function closestAttr(el, attr) {
    var n = el;
    while (n && n !== document) {
      if (n.getAttribute && n.getAttribute(attr) !== null) return n;
      n = n.parentNode;
    }
    return null;
  }
  function textWidth(s) { return String(s == null ? '' : s).length * 5.6; }
  function truncLabel(s, max) {
    var t = String(s == null ? '' : s);
    var m = max || 20;
    if (t.length <= m) return t;
    return t.slice(0, m - 1) + '…';
  }

  function create(container, opts) {
    if (!container) return null;
    opts = opts || {};
    var self = {};
    var id = ++uid;
    function tr(s) {
      if (typeof opts.tr === 'function') {
        try { return String(opts.tr(String(s))); } catch (e) { /* ниже */ }
      }
      try {
        if (global.I18N && typeof global.I18N.t === 'function') return String(global.I18N.t(String(s)));
      } catch (e2) { /* ниже */ }
      return String(s);
    }

    var st = {
      data: null,
      nodeMap: {},
      edges: [],
      pos: {},
      view: { x: VIEW_W / 2, y: VIEW_H / 2, k: 1 },
      sel: null,
      hiddenTypes: {},
      hiddenKinds: {},
      certainty: '',
      query: { depth: 1, direction: 'both', q: '', types: [], kinds: [], certainty: '' },
      expanded: {},
      clientTruncated: false,
      busy: false,
      error: '',
      expanding: '',
      drag: null,
      dragMoved: false,
      listeners: [],
      els: {}
    };
    if (opts.query && typeof opts.query === 'object') {
      st.query.depth = clamp(int(opts.query.depth, 1), 1, 4);
      st.query.direction = (opts.query.direction === 'out' || opts.query.direction === 'in') ? opts.query.direction : 'both';
      st.query.q = String(opts.query.q || '');
      st.query.types = Array.isArray(opts.query.types) ? opts.query.types.slice() : [];
      st.query.kinds = Array.isArray(opts.query.kinds) ? opts.query.kinds.slice() : [];
      st.query.certainty = String(opts.query.certainty || '');
      st.certainty = st.query.certainty;
    }
    if (opts.expanded && typeof opts.expanded === 'object') {
      for (var ek in opts.expanded) if (opts.expanded[ek]) st.expanded[String(ek)] = true;
    }
    if (opts.state && typeof opts.state === 'object') {
      var sv0 = opts.state.view;
      if (sv0 && isFinite(num(sv0.x, NaN)) && isFinite(num(sv0.y, NaN))) {
        st.view = { x: num(sv0.x, VIEW_W / 2), y: num(sv0.y, VIEW_H / 2), k: clamp(num(sv0.k, 1), 0.15, 4) };
      }
      if (opts.state.sel && opts.state.sel.kind && opts.state.sel.key) {
        st.sel = { kind: String(opts.state.sel.kind), key: String(opts.state.sel.key) };
      }
      if (opts.state.hiddenTypes && typeof opts.state.hiddenTypes === 'object') {
        for (var hk in opts.state.hiddenTypes) if (opts.state.hiddenTypes[hk]) st.hiddenTypes[String(hk)] = true;
      }
      if (opts.state.hiddenKinds && typeof opts.state.hiddenKinds === 'object') {
        for (var hk2 in opts.state.hiddenKinds) if (opts.state.hiddenKinds[hk2]) st.hiddenKinds[String(hk2)] = true;
      }
      if (opts.state.certainty) st.certainty = String(opts.state.certainty);
    }
    if (st.query.certainty) st.certainty = st.query.certainty;

    // ---------- DOM ----------
    function addL(el, ev, fn, opt) {
      if (!el || !el.addEventListener) return;
      el.addEventListener(ev, fn, opt);
      st.listeners.push([el, ev, fn, opt]);
    }
    function buildUi() {
      container.innerHTML = '';
      var root = mk('div', 'otg');
      // панель инструментов
      var tb = mk('div', 'otg-toolbar');
      var qInp = mk('input', 'otg-q');
      qInp.type = 'search';
      qInp.setAttribute('autocomplete', 'off');
      qInp.setAttribute('placeholder', tr('Поиск по графу'));
      qInp.setAttribute('aria-label', tr('Поиск по графу'));
      qInp.value = st.query.q || '';
      var findBtn = mk('button', 'btn small secondary', tr('Найти'));
      findBtn.type = 'button';
      var depthWrap = mk('label', 'otg-ctl');
      depthWrap.appendChild(mk('span', 'hint', tr('Глубина')));
      var depthSel = mk('select', 'otg-depth');
      depthSel.setAttribute('aria-label', tr('Глубина'));
      for (var d = 1; d <= 4; d++) {
        var od = mk('option', '', String(d));
        od.value = String(d);
        if (d === st.query.depth) od.selected = true;
        depthSel.appendChild(od);
      }
      depthWrap.appendChild(depthSel);
      var dirWrap = mk('label', 'otg-ctl');
      dirWrap.appendChild(mk('span', 'hint', tr('Направление')));
      var dirSel = mk('select', 'otg-dir');
      dirSel.setAttribute('aria-label', tr('Направление'));
      var dirs = [['both', 'в обе стороны'], ['out', 'исходящие'], ['in', 'входящие']];
      for (var i = 0; i < dirs.length; i++) {
        var dd = mk('option', '', tr(dirs[i][1]));
        dd.value = dirs[i][0];
        if (dirs[i][0] === st.query.direction) dd.selected = true;
        dirSel.appendChild(dd);
      }
      dirWrap.appendChild(dirSel);
      var zIn = mk('button', 'btn small secondary', '+');
      zIn.type = 'button';
      zIn.title = tr('Увеличить');
      zIn.setAttribute('aria-label', tr('Увеличить'));
      var zOut = mk('button', 'btn small secondary', '−');
      zOut.type = 'button';
      zOut.title = tr('Уменьшить');
      zOut.setAttribute('aria-label', tr('Уменьшить'));
      var zFit = mk('button', 'btn small secondary', tr('Вписать'));
      zFit.type = 'button'; zFit.title = tr('Показать весь граф');
      zFit.setAttribute('aria-label', tr('Показать весь граф'));
      var zoomEl = mk('span', 'otg-zoom hint');
      var statsEl = mk('span', 'otg-stats hint');
      tb.appendChild(qInp);
      tb.appendChild(findBtn);
      tb.appendChild(depthWrap);
      tb.appendChild(dirWrap);
      tb.appendChild(zIn);
      tb.appendChild(zOut);
      tb.appendChild(zFit);
      tb.appendChild(zoomEl);
      tb.appendChild(statsEl);

      // фильтры
      var det = mk('details', 'otg-filters');
      det.appendChild(mk('summary', '', tr('Фильтры')));
      var ftypes = mk('div', 'otg-ftypes');
      var ftypesRow = mk('div', 'otg-frow');
      ftypesRow.appendChild(mk('span', 'otg-flabel', tr('Типы узлов') + ':'));
      ftypes.appendChild(ftypesRow);
      var fkinds = mk('div', 'otg-fkinds');
      var fkindsRow = mk('div', 'otg-frow');
      fkindsRow.appendChild(mk('span', 'otg-flabel', tr('Виды связей') + ':'));
      fkinds.appendChild(fkindsRow);
      var fcertRow = mk('div', 'otg-frow');
      fcertRow.appendChild(mk('span', 'otg-flabel', tr('Точность') + ':'));
      var certSel = mk('select', 'otg-cert');
      certSel.setAttribute('aria-label', tr('Точность'));
      var certs = [['', 'все'], ['exact', 'точные'], ['assumed', 'предполагаемые'], ['unknown', 'неизвестные']];
      for (var c = 0; c < certs.length; c++) {
        var oc = mk('option', '', tr(certs[c][1]));
        oc.value = certs[c][0];
        certSel.appendChild(oc);
      }
      certSel.value = st.certainty || '';
      fcertRow.appendChild(certSel);
      det.appendChild(ftypes);
      det.appendChild(fkinds);
      det.appendChild(fcertRow);

      var banner = mk('div', 'otg-banner hint');

      // сцена
      var stage = mk('div', 'otg-stage');
      var svg = sv('svg', { 'class': 'otg-svg', viewBox: '0 0 ' + VIEW_W + ' ' + VIEW_H, tabindex: '0', role: 'img', 'aria-label': tr('Граф связей') });
      var vp = sv('g', { 'class': 'otg-viewport' });
      svg.appendChild(vp);
      var overlay = mk('div', 'otg-overlay hint');
      stage.appendChild(svg);
      stage.appendChild(overlay);
      var panHint = mk('div', 'otg-hint hint', tr('Колесо — масштаб · перетаскивание или стрелки — перемещение · +/−/0 — масштаб/вписать'));

      var details = mk('div', 'otg-details');

      root.appendChild(tb);
      root.appendChild(det);
      root.appendChild(banner);
      root.appendChild(stage);
      root.appendChild(panHint);
      root.appendChild(details);
      container.appendChild(root);

      st.els = {
        root: root, tb: tb, q: qInp, find: findBtn, depth: depthSel, dir: dirSel,
        zIn: zIn, zOut: zOut, zFit: zFit, zoom: zoomEl, stats: statsEl, det: det,
        ftypes: ftypes, fkinds: fkinds, cert: certSel,
        banner: banner, stage: stage, svg: svg, vp: vp, overlay: overlay, details: details
      };

      // --- обработчики ---
      function emitQuery(extra) {
        var q = {
          depth: st.query.depth,
          direction: st.query.direction,
          q: st.query.q,
          types: visibleTypes(),
          kinds: visibleKinds(),
          certainty: st.certainty
        };
        if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) q[k] = extra[k];
        if (typeof opts.onQuery === 'function') {
          try { opts.onQuery(q); } catch (e) { /* noop */ }
        }
      }

      function syncQueryFromUi() {
        st.query.depth = clamp(int(depthSel.value, 1), 1, 4);
        st.query.direction = (dirSel.value === 'out' || dirSel.value === 'in') ? dirSel.value : 'both';
        st.query.q = String(qInp.value || '').trim();
        st.certainty = String(certSel.value || '');
        st.query.certainty = st.certainty;
      }
      function runFind() {
        st.query.q = String(qInp.value || '').trim();
        renderSvg();
        emitQuery();
      }
      addL(findBtn, 'click', runFind);
      addL(qInp, 'keydown', function (ev) {
        if (ev && ev.key === 'Enter') {
          ev.preventDefault();
          runFind();
        }
      });
      addL(qInp, 'input', function () {
        st.query.q = String(qInp.value || '').trim();
        renderSvg();
      });
      addL(depthSel, 'change', function () {
        syncQueryFromUi();
        st.expanded = {};
        emitQuery({ depth: st.query.depth });
      });
      addL(dirSel, 'change', function () {
        syncQueryFromUi();
        st.expanded = {};
        emitQuery({ direction: st.query.direction });
      });
      addL(certSel, 'change', function () {
        st.certainty = String(certSel.value || '');
        st.query.certainty = st.certainty;
        renderSvg();
      });
      addL(zIn, 'click', function () { zoomAt(VIEW_W / 2, VIEW_H / 2, 1.25); });
      addL(zOut, 'click', function () { zoomAt(VIEW_W / 2, VIEW_H / 2, 1 / 1.25); });
      addL(zFit, 'click', function () { fitView(); });

      // pan/zoom
      addL(svg, 'wheel', function (ev) {
        ev.preventDefault();
        var rect = svg.getBoundingClientRect();
        var rw = rect.width || VIEW_W, rh = rect.height || VIEW_H;
        var bx = (ev.clientX - rect.left) * (VIEW_W / rw);
        var by = (ev.clientY - rect.top) * (VIEW_H / rh);
        zoomAt(bx, by, ev.deltaY < 0 ? 1.12 : (1 / 1.12));
      }, { passive: false });
      addL(svg, 'pointerdown', function (ev) {
        if (ev.button !== undefined && ev.button !== 0 && ev.pointerType === 'mouse') return;
        // 0.92: панорамирование с любого места графа (включая узлы/связи).
        // Короткий клик без движения по-прежнему выбирает узел/связь —
        // click-обработчик проверяет st.dragMoved.
        var rect = svg.getBoundingClientRect();
        st.drag = {
          id: ev.pointerId, x: ev.clientX, y: ev.clientY,
          vx: st.view.x, vy: st.view.y,
          sx: VIEW_W / (rect.width || VIEW_W), sy: VIEW_H / (rect.height || VIEW_H),
          moved: false
        };
        try { svg.setPointerCapture(ev.pointerId); } catch (e) { /* noop */ }
      });
      addL(svg, 'pointermove', function (ev) {
        if (!st.drag || ev.pointerId !== st.drag.id) return;
        var dx = ev.clientX - st.drag.x, dy = ev.clientY - st.drag.y;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) st.drag.moved = true;
        st.view.x = st.drag.vx + dx * st.drag.sx;
        st.view.y = st.drag.vy + dy * st.drag.sy;
        applyTransform();
      });
      addL(svg, 'pointerup', function (ev) {
        if (!st.drag || ev.pointerId !== st.drag.id) return;
        st.dragMoved = !!st.drag.moved;
        try { svg.releasePointerCapture(ev.pointerId); } catch (e) { /* noop */ }
        st.drag = null;
      });
      addL(svg, 'pointercancel', function () { st.drag = null; st.dragMoved = false; });
      addL(svg, 'click', function (ev) {
        if (st.dragMoved) { st.dragMoved = false; return; }
        var ne = closestAttr(ev.target, 'data-node');
        if (ne) {
          var key = String(ne.getAttribute('data-node') || '');
          handleNodeClick(key);
          return;
        }
        var ee = closestAttr(ev.target, 'data-edge');
        if (ee) {
          var ek = String(ee.getAttribute('data-edge') || '');
          st.sel = { kind: 'edge', key: ek };
          renderSvg();
          renderDetails();
          return;
        }
        if (st.sel) { st.sel = null; renderSvg(); renderDetails(); }
      });
      addL(svg, 'keydown', function (ev) {
        if (!ev || !ev.key) return;
        var step = 60;
        if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); zoomAt(VIEW_W / 2, VIEW_H / 2, 1.2); }
        else if (ev.key === '-' || ev.key === '_') { ev.preventDefault(); zoomAt(VIEW_W / 2, VIEW_H / 2, 1 / 1.2); }
        else if (ev.key === '0' || ev.key === 'Home') { ev.preventDefault(); fitView(); }
        else if (ev.key === 'Clear') { ev.preventDefault(); fitView(); }
        else if (ev.key === 'ArrowLeft') { ev.preventDefault(); st.view.x += step; applyTransform(); }
        else if (ev.key === 'ArrowRight') { ev.preventDefault(); st.view.x -= step; applyTransform(); }
        else if (ev.key === 'ArrowUp') { ev.preventDefault(); st.view.y += step; applyTransform(); }
        else if (ev.key === 'ArrowDown') { ev.preventDefault(); st.view.y -= step; applyTransform(); }
        else if (ev.key === 'Escape') { st.sel = null; renderSvg(); renderDetails(); }
      });

      // делегирование кнопок в details/overlay
      addL(details, 'click', function (ev) {
        var btn = closestAttr(ev.target, 'data-act');
        if (!btn) return;
        var act = String(btn.getAttribute('data-act') || '');
        var key = String(btn.getAttribute('data-node-key') || '');
        var n = key ? findNode(key) : null;
        if (act === 'open' && st.sel && st.sel.kind === 'node') {
          var sn = findNode(st.sel.key);
          if (sn && typeof opts.onSelect === 'function') { try { opts.onSelect(sn); } catch (e) { /* noop */ } }
        } else if (act === 'expand') {
          var sn2 = (st.sel && st.sel.kind === 'node') ? findNode(st.sel.key) : null;
          if (sn2 && typeof opts.onExpand === 'function') {
            st.expanding = String(sn2.key);
            renderDetails();
            try { opts.onExpand(sn2); } catch (e2) { /* noop */ }
          }
        } else if (act === 'expand-node' && n) {
          if (typeof opts.onExpand === 'function') {
            st.expanding = String(n.key);
            renderDetails();
            try { opts.onExpand(n); } catch (e3) { /* noop */ }
          }
        } else if (act === 'open-node' && n) {
          handleNodeClick(String(n.key));
        } else if (act === 'close-sel') {
          st.sel = null; renderSvg(); renderDetails();
        }
      });
      addL(overlay, 'click', function (ev) {
        var btn = closestAttr(ev.target, 'data-act');
        if (!btn) return;
        if (String(btn.getAttribute('data-act') || '') === 'retry') {
          if (typeof opts.onRetry === 'function') { try { opts.onRetry(); } catch (e) { /* noop */ } }
        }
      });
      refreshFilterUi();
    }

    function handleNodeClick(key) {
      var n = findNode(key);
      if (!n) return;
      st.sel = { kind: 'node', key: String(key) };
      renderSvg();
      renderDetails();
      if (typeof opts.onSelect === 'function') {
        try { opts.onSelect(n); } catch (e) { /* noop */ }
      }
    }
    function findNode(key) {
      return st.nodeMap[String(key)] || null;
    }
    function presentTypes() {
      var set = {};
      if (st.data && Array.isArray(st.data.nodes)) {
        for (var i = 0; i < st.data.nodes.length; i++) {
          var t = String(st.data.nodes[i] && st.data.nodes[i].type || '');
          if (t) set[t] = true;
        }
      }
      return Object.keys(set).sort();
    }
    function presentKinds() {
      var set = {};
      if (st.data && Array.isArray(st.data.edges)) {
        for (var i = 0; i < st.data.edges.length; i++) {
          var k = String(st.data.edges[i] && st.data.edges[i].kind || '');
          if (k) set[k] = true;
        }
      }
      if (st.data && st.data.stats && st.data.stats.byKind && typeof st.data.stats.byKind === 'object') {
        for (var kk in st.data.stats.byKind) if (st.data.stats.byKind[kk]) set[String(kk)] = true;
      }
      return Object.keys(set).sort();
    }
    function visibleTypes() {
      var all = presentTypes();
      var out = [];
      for (var i = 0; i < all.length; i++) if (!st.hiddenTypes[all[i]]) out.push(all[i]);
      return (out.length === all.length) ? [] : out;
    }
    function visibleKinds() {
      var all = presentKinds();
      var out = [];
      for (var i = 0; i < all.length; i++) if (!st.hiddenKinds[all[i]]) out.push(all[i]);
      return (out.length === all.length) ? [] : out;
    }
    function refreshFilterUi() {
      if (!st.els.ftypes) return;
      var types = presentTypes();
      var row = st.els.ftypes.firstChild;
      // оставляем подпись, чистим чекбоксы
      while (row.childNodes.length > 1) row.removeChild(row.lastChild);
      for (var i = 0; i < types.length; i++) {
        (function (t) {
          var lab = mk('label', 'otg-check');
          var cb = mk('input');
          cb.type = 'checkbox';
          cb.checked = !st.hiddenTypes[t];
          cb.addEventListener('change', function () {
            if (cb.checked) delete st.hiddenTypes[t]; else st.hiddenTypes[t] = true;
            renderSvg();
          });
          lab.appendChild(cb);
          lab.appendChild(mk('span', '', tr(TYPE_RU[t] || t)));
          row.appendChild(lab);
        })(types[i]);
      }
      var kinds = presentKinds();
      var krow = st.els.fkinds.firstChild;
      while (krow.childNodes.length > 1) krow.removeChild(krow.lastChild);
      for (var j = 0; j < kinds.length; j++) {
        (function (k) {
          var lab = mk('label', 'otg-check');
          var cb = mk('input');
          cb.type = 'checkbox';
          cb.checked = !st.hiddenKinds[k];
          cb.addEventListener('change', function () {
            if (cb.checked) delete st.hiddenKinds[k]; else st.hiddenKinds[k] = true;
            renderSvg();
          });
          lab.appendChild(cb);
          lab.appendChild(mk('span', '', tr(REL_RU[k] || k)));
          krow.appendChild(lab);
        })(kinds[j]);
      }
      if (st.els.cert) st.els.cert.value = st.certainty || '';
    }

    // ---------- данные и раскладка ----------
    function buildIndex() {
      st.nodeMap = {};
      st.edges = [];
      if (!st.data) return;
      var nodes = Array.isArray(st.data.nodes) ? st.data.nodes : [];
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n || typeof n !== 'object') continue;
        st.nodeMap[nodeKey(n)] = n;
      }
      var edges = Array.isArray(st.data.edges) ? st.data.edges : [];
      for (var j = 0; j < edges.length; j++) {
        var ed = edges[j];
        if (!ed || typeof ed !== 'object') continue;
        st.edges.push(ed);
      }
    }
    function layout() {
      if (!st.data) return;
      var nodes = Array.isArray(st.data.nodes) ? st.data.nodes : [];
      var rootKey = String(st.data.root || '');
      if (!rootKey || !st.nodeMap[rootKey]) {
        for (var r = 0; r < nodes.length; r++) {
          if (nodes[r]) { rootKey = nodeKey(nodes[r]); break; }
        }
      }
      var adj = {};
      for (var i = 0; i < nodes.length; i++) {
        var k = nodeKey(nodes[i]);
        adj[k] = {};
      }
      for (var e = 0; e < st.edges.length; e++) {
        var ed = st.edges[e];
        var f = String(ed.from === undefined || ed.from === null ? '' : ed.from);
        var t = String(ed.to === undefined || ed.to === null ? '' : ed.to);
        if (!adj[f]) adj[f] = {};
        if (!adj[t]) adj[t] = {};
        adj[f][t] = true;
        adj[t][f] = true;
      }
      var dist = {};
      if (rootKey) {
        var queue = [rootKey];
        dist[rootKey] = 0;
        while (queue.length) {
          var cur = queue.shift();
          var nb = adj[cur] ? Object.keys(adj[cur]) : [];
          for (var q = 0; q < nb.length; q++) {
            var nx = nb[q];
            if (dist[nx] === undefined) { dist[nx] = dist[cur] + 1; queue.push(nx); }
          }
        }
      }
      var groups = {};
      var order = [];
      for (var n2 = 0; n2 < nodes.length; n2++) {
        var nn = nodes[n2];
        if (!nn) continue;
        var key = nodeKey(nn);
        var dep = dist[key] !== undefined ? dist[key] : int(nn.depth, 1);
        if (!groups[dep]) { groups[dep] = []; order.push(dep); }
        groups[dep].push(nn);
      }
      order.sort(function (a, b) { return a - b; });
      var nextPos = {};
      for (var g = 0; g < order.length; g++) {
        var d = order[g];
        var arr = groups[d];
        arr.sort(function (a, b) {
          var ka = String(a.type || '') + ':' + String(a.id === undefined ? '' : a.id);
          var kb = String(b.type || '') + ':' + String(b.id === undefined ? '' : b.id);
          return ka < kb ? -1 : (ka > kb ? 1 : 0);
        });
        for (var j = 0; j < arr.length; j++) {
          var nd = arr[j];
          var kk = nodeKey(nd);
          if (st.pos[kk]) { nextPos[kk] = st.pos[kk]; continue; }
          if (d === 0) { nextPos[kk] = { x: 0, y: 0 }; continue; }
          var ang = -Math.PI / 2 + (arr.length > 1 ? (j * 2 * Math.PI / arr.length) : 0);
          var rad = RING + (d - 1) * RING;
          nextPos[kk] = { x: Math.cos(ang) * rad, y: Math.sin(ang) * rad };
        }
      }
      st.pos = nextPos;
    }
    function nodeRadius(key) {
      return (st.data && String(st.data.root || '') === String(key)) ? 22 : 16;
    }
    function nodeVisible(n) {
      if (!n) return false;
      return !st.hiddenTypes[String(n.type || '')];
    }
    function edgeVisible(ed) {
      if (!ed) return false;
      if (st.hiddenKinds[String(ed.kind || '')]) return false;
      if (st.certainty && String(ed.certainty || 'exact') !== st.certainty) return false;
      var a = st.nodeMap[String(ed.from === undefined || ed.from === null ? '' : ed.from)];
      var b = st.nodeMap[String(ed.to === undefined || ed.to === null ? '' : ed.to)];
      if (!a || !b) return false;
      return nodeVisible(a) && nodeVisible(b);
    }
    function nodePos(key) {
      return st.pos[String(key)] || { x: 0, y: 0 };
    }
    function edgeLine(ed) {
      var a = nodePos(ed.from), b = nodePos(ed.to);
      var dx = b.x - a.x, dy = b.y - a.y;
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var ra = nodeRadius(String(ed.from)) + 2;
      var rb = nodeRadius(String(ed.to)) + 2;
      return {
        x1: a.x + dx / len * ra, y1: a.y + dy / len * ra,
        x2: b.x - dx / len * rb, y2: b.y - dy / len * rb
      };
    }

    // ---------- отрисовка SVG ----------
    function applyTransform() {
      if (!st.els.vp) return;
      st.els.vp.setAttribute('transform', 'translate(' + num(st.view.x, 0) + ' ' + num(st.view.y, 0) + ') scale(' + num(st.view.k, 1) + ')');
      if (st.els.zoom) st.els.zoom.textContent = Math.round(num(st.view.k, 1) * 100) + '%';
    }
    function zoomAt(bx, by, factor) {
      var k0 = num(st.view.k, 1);
      var k1 = clamp(k0 * factor, 0.15, 4);
      var wx = (bx - st.view.x) / k0;
      var wy = (by - st.view.y) / k0;
      st.view.k = k1;
      st.view.x = bx - wx * k1;
      st.view.y = by - wy * k1;
      applyTransform();
    }
    function fitView() {
      if (!st.els.svg) return;
      var keys = Object.keys(st.pos);
      if (!keys.length) { st.view = { x: VIEW_W / 2, y: VIEW_H / 2, k: 1 }; applyTransform(); return; }
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (var i = 0; i < keys.length; i++) {
        var p = st.pos[keys[i]];
        if (!p) continue;
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      var pad = 70;
      var w = Math.max(1, maxX - minX + pad * 2);
      var h = Math.max(1, maxY - minY + pad * 2);
      var k = clamp(Math.min(VIEW_W / w, VIEW_H / h), 0.2, 1.8);
      var cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      st.view.k = k;
      st.view.x = VIEW_W / 2 - cx * k;
      st.view.y = VIEW_H / 2 - cy * k;
      applyTransform();
    }
    function relatedSets() {
      var nodes = {}, edges = {};
      if (!st.sel) return { nodes: nodes, edges: edges };
      if (st.sel.kind === 'node') {
        nodes[st.sel.key] = true;
        for (var i = 0; i < st.edges.length; i++) {
          var ed = st.edges[i];
          if (!edgeVisible(ed)) continue;
          var f = String(ed.from), t = String(ed.to);
          if (f === st.sel.key) { nodes[t] = true; edges[edgeKey(ed)] = true; }
          else if (t === st.sel.key) { nodes[f] = true; edges[edgeKey(ed)] = true; }
        }
      } else if (st.sel.kind === 'edge') {
        for (var j = 0; j < st.edges.length; j++) {
          if (edgeKey(st.edges[j]) === st.sel.key) {
            nodes[String(st.edges[j].from)] = true;
            nodes[String(st.edges[j].to)] = true;
            edges[st.sel.key] = true;
            break;
          }
        }
      }
      return { nodes: nodes, edges: edges };
    }
    function renderSvg() {
      if (!st.els.svg) return;
      buildIndex();
      layout();
      var svg = st.els.svg;
      var vp = st.els.vp;
      while (vp.firstChild) vp.removeChild(vp.firstChild);
      var defs = sv('defs');
      var marker = sv('marker', {
        id: 'otg-ar-' + id, viewBox: '0 0 10 10', refX: '9', refY: '5',
        markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse'
      });
      marker.appendChild(sv('path', { d: 'M 0 0 L 10 5 L 0 10 z', 'class': 'otg-arrow' }));
      defs.appendChild(marker);
      svg.insertBefore(defs, vp);

      var rel = relatedSets();
      var q = String(st.query.q || '').toLowerCase();
      var matched = {};
      if (q) {
        for (var mkKey in st.nodeMap) {
          var nn = st.nodeMap[mkKey];
          var hay = (String(nn.name || '') + ' ' + String(nn.originalName || '') + ' ' + String(nn.localizedName || '') + ' ' + mkKey).toLowerCase();
          if (hay.indexOf(q) >= 0) matched[mkKey] = true;
        }
      }
      var edges = st.edges.slice();
      edges.sort(function (a, b) { return edgeKey(a) < edgeKey(b) ? -1 : 1; });
      var edgeLayer = sv('g', { 'class': 'otg-edges' });
      for (var i = 0; i < edges.length; i++) {
        var ed = edges[i];
        if (!edgeVisible(ed)) continue;
        var ek = edgeKey(ed);
        var fromK = String(ed.from), toK = String(ed.to);
        if (fromK === toK) continue;
        var ln = edgeLine(ed);
        var g = sv('g', {
          'class': 'otg-edge' + (st.sel && st.sel.kind === 'edge' && st.sel.key === ek ? ' is-sel' : '') +
            (rel.edges[ek] ? ' is-rel' : '') + (ed.certainty === 'assumed' ? ' is-assumed' : '') +
            (ed.certainty === 'unknown' ? ' is-unknown' : ''),
          'data-edge': ek
        });
        var hit = sv('line', { x1: ln.x1, y1: ln.y1, x2: ln.x2, y2: ln.y2, 'class': 'otg-edge-hit' });
        var line = sv('line', {
          x1: ln.x1, y1: ln.y1, x2: ln.x2, y2: ln.y2, 'class': 'otg-edge-line',
          'marker-end': 'url(#otg-ar-' + id + ')'
        });
        if (ed.certainty === 'assumed') line.setAttribute('stroke-dasharray', '5 4');
        if (ed.certainty === 'unknown') line.setAttribute('stroke-dasharray', '2 4');
        g.appendChild(hit);
        g.appendChild(line);
        if (ed.label && String(ed.label).length <= 28) {
          var lt = sv('text', {
            x: (ln.x1 + ln.x2) / 2, y: (ln.y1 + ln.y2) / 2 - 3,
            'class': 'otg-edge-label', 'text-anchor': 'middle'
          });
          // 0.92: подпись связи — на языке интерфейса (tr).
          lt.textContent = truncLabel(tr(ed.label), 28);
          g.appendChild(lt);
        }
        edgeLayer.appendChild(g);
      }
      vp.appendChild(edgeLayer);

      var nodeLayer = sv('g', { 'class': 'otg-nodes' });
      var keys = Object.keys(st.nodeMap);
      keys.sort();
      for (var j = 0; j < keys.length; j++) {
        var key = keys[j];
        var n = st.nodeMap[key];
        if (!nodeVisible(n)) continue;
        var p = nodePos(key);
        var rad = nodeRadius(key);
        var isRoot = !!(st.data && String(st.data.root || '') === key);
        var cls = 'otg-node otg-t-' + safeCls(n.type || 'other');
        if (isRoot) cls += ' is-root';
        if (st.sel && st.sel.kind === 'node' && st.sel.key === key) cls += ' is-sel';
        if (rel.nodes[key] && !(st.sel && st.sel.kind === 'node' && st.sel.key === key)) cls += ' is-related';
        if (q) { if (matched[key]) cls += ' is-match'; else cls += ' is-dim'; }
        if (st.expanded[key]) cls += ' is-expanded';
        var ng = sv('g', { 'class': cls, 'data-node': key, transform: 'translate(' + p.x + ' ' + p.y + ')', tabindex: '0' });
        var ttl = sv('title');
        ttl.textContent = nodeName(n) + ' · ' + tr(TYPE_RU[String(n.type || '')] || String(n.type || '')) +
          (n.certainty ? ' · ' + String(n.certainty) : '');
        ng.appendChild(ttl);
        ng.appendChild(sv('circle', { r: String(rad), 'class': 'otg-node-circle' }));
        var label = sv('text', { y: String(rad + 13), 'class': 'otg-node-label', 'text-anchor': 'middle' });
        label.textContent = truncLabel(nodeName(n), 20);
        ng.appendChild(label);
        if (st.expanded[key]) {
          var exp = sv('circle', { cx: String(rad - 4), cy: String(-rad + 4), r: '5', 'class': 'otg-node-exp' });
          ng.appendChild(exp);
        }
        nodeLayer.appendChild(ng);
      }
      vp.appendChild(nodeLayer);
      applyTransform();

      // статистика/баннер/оверлей
      var nodesN = st.nodeMap ? Object.keys(st.nodeMap).length : 0;
      var edgesN = st.edges ? st.edges.length : 0;
      if (st.els.stats) {
        st.els.stats.textContent = tr('Узлов') + ': ' + nodesN + ' · ' + tr('Связей') + ': ' + edgesN +
          ' · ' + tr('Глубина') + ': ' + st.query.depth;
      }
      var bannerTxt = [];
      if (st.data && st.data.truncated) {
        var lim = st.data.truncatedAt ? (' (' + tr(st.data.truncatedAt === 'nodes' ? 'узлы' : 'рёбра') + ')') : '';
        bannerTxt.push(tr('Показаны не все связи (лимит сервера)') + lim);
      }
      if (st.clientTruncated) bannerTxt.push(tr('Достигнут лимит отображения (узлы/рёбра)'));
      if (st.data && st.data.cycles) bannerTxt.push(tr('Обнаружены циклы связей'));
      if (st.els.banner) {
        st.els.banner.textContent = bannerTxt.join(' · ');
        st.els.banner.style.display = bannerTxt.length ? '' : 'none';
      }
      renderOverlay();
    }
    function renderOverlay() {
      var ov = st.els.overlay;
      if (!ov) return;
      while (ov.firstChild) ov.removeChild(ov.firstChild);
      if (st.error) {
        ov.style.display = '';
        ov.appendChild(mk('span', 'otg-err', tr('Ошибка') + ': ' + st.error));
        var b = mk('button', 'btn small secondary', tr('Повторить'));
        b.type = 'button';
        b.setAttribute('data-act', 'retry');
        ov.appendChild(mk('span', 'otg-sp', ''));
        ov.appendChild(b);
        return;
      }
      if (st.busy && (!st.data || !Object.keys(st.nodeMap).length)) {
        ov.style.display = '';
        ov.appendChild(mk('span', 'oti-spin'));
        ov.appendChild(mk('span', '', tr('Загрузка…')));
        return;
      }
      if (!st.data || !Object.keys(st.nodeMap).length) {
        ov.style.display = '';
        ov.appendChild(mk('span', '', tr('Нет данных графа')));
        return;
      }
      ov.style.display = 'none';
    }

    // ---------- панель деталей ----------
    function viasText(vias) {
      if (!Array.isArray(vias) || !vias.length) return '';
      var parts = [];
      for (var i = 0; i < vias.length && i < 8; i++) {
        var v = vias[i];
        if (!v || typeof v !== 'object') continue;
        var p = [];
        if (v.mapId !== undefined && v.mapId !== null) p.push(tr('карта') + ' ' + v.mapId);
        if (v.eventId !== undefined && v.eventId !== null) p.push(tr('событие') + ' ' + v.eventId);
        if (v.page !== undefined && v.page !== null) p.push(tr('страница') + ' ' + v.page);
        if (v.code !== undefined && v.code !== null) p.push(tr('код') + ' ' + v.code);
        if (p.length) parts.push(p.join(', '));
      }
      var txt = parts.join(' · ');
      if (vias.length > 8) txt += ' … +' + (vias.length - 8);
      return txt;
    }
    function reasonText(ed) {
      var r = ed && ed.reason !== undefined && ed.reason !== null ? String(ed.reason) : '';
      if (!r) return '';
      return String(opts.reasonText ? opts.reasonText(r) : tr(r));
    }
    function typeLabel(t) { return tr(TYPE_RU[String(t || '')] || String(t || '')); }
    function kindLabel(k) { return tr(REL_RU[String(k || '')] || String(k || '')); }
    function badge(cls, text) {
      var b = mk('span', 'oti-badge' + (cls ? ' ' + cls : ''), text);
      return b;
    }
    function nodeBadges(n) {
      var frag = document.createDocumentFragment();
      frag.appendChild(badge('', typeLabel(n.type)));
      if (n.id !== undefined && n.id !== null) frag.appendChild(badge('', 'ID ' + n.id));
      if (n.certainty) frag.appendChild(badge(n.certainty === 'assumed' ? 'acc' : (n.certainty === 'unknown' ? 'bad' : ''), String(n.certainty)));
      if (n.source) frag.appendChild(badge('', String(n.source)));
      if (n.depth !== undefined && n.depth !== null) frag.appendChild(badge('', tr('Глубина') + ': ' + n.depth));
      return frag;
    }
    function actionBtn(act, label, key, cls) {
      var b = mk('button', 'btn small' + (cls === 'primary' ? '' : ' secondary'), label);
      b.type = 'button';
      b.setAttribute('data-act', act);
      if (key) b.setAttribute('data-node-key', key);
      return b;
    }
    function edgeRowsForNode(key, box) {
      var list = [];
      for (var i = 0; i < st.edges.length; i++) {
        var ed = st.edges[i];
        if (!edgeVisible(ed)) continue;
        if (String(ed.from) === String(key) || String(ed.to) === String(key)) list.push(ed);
      }
      if (!list.length) { box.appendChild(mk('p', 'hint', tr('Связей не найдено.'))); return; }
      list.sort(function (a, b) { return edgeKey(a) < edgeKey(b) ? -1 : 1; });
      for (var j = 0; j < list.length && j < 60; j++) {
        var ed = list[j];
        var out = String(ed.from) === String(key);
        var otherKey = String(out ? ed.to : ed.from);
        var other = findNode(otherKey);
        var row = mk('div', 'otg-relrow');
        var head = mk('div', 'otg-relhead');
        head.appendChild(mk('span', 'otg-arrowdir', out ? '→' : '←'));
        head.appendChild(mk('span', 'oti-badge', kindLabel(ed.kind)));
        if (ed.certainty === 'assumed') head.appendChild(badge('acc', tr('предположение')));
        else if (ed.certainty && ed.certainty !== 'exact') head.appendChild(badge('', String(ed.certainty)));
        row.appendChild(head);
        var nmRow = mk('div', 'otg-relname');
        var nb = mk('button', 'oti-link-btn otg-linkname', other ? nodeName(other) : otherKey);
        nb.type = 'button';
        nb.setAttribute('data-act', 'open-node');
        nb.setAttribute('data-node-key', otherKey);
        nmRow.appendChild(nb);
        if (other) nmRow.appendChild(mk('span', 'hint', ' · ' + typeLabel(other.type)));
        row.appendChild(nmRow);
        if (ed.label) row.appendChild(mk('div', 'otg-rellabel hint', tr(ed.label)));
        var rtxt = reasonText(ed);
        if (rtxt) row.appendChild(mk('div', 'otg-relreason hint', tr('Причина') + ': ' + rtxt));
        var vtxt = viasText(ed.vias);
        if (vtxt) row.appendChild(mk('div', 'otg-relvias hint', vtxt));
        var bts = mk('div', 'otg-relbtns');
        if (other) {
          bts.appendChild(actionBtn('expand-node', tr('Развернуть'), otherKey));
          bts.appendChild(actionBtn('open-node', tr('Открыть'), otherKey));
        }
        row.appendChild(bts);
        box.appendChild(row);
      }
      if (list.length > 60) box.appendChild(mk('p', 'hint', '… +' + (list.length - 60)));
    }
    function renderDetails() {
      var box = st.els.details;
      if (!box) return;
      while (box.firstChild) box.removeChild(box.firstChild);
      buildIndex();
      if (!st.data) { box.appendChild(mk('p', 'hint', tr('Нет данных графа'))); return; }
      if (!st.sel) {
        box.appendChild(mk('p', 'hint', tr('Выберите узел или связь')));
        return;
      }
      if (st.sel.kind === 'node') {
        var n = findNode(st.sel.key);
        if (!n) { box.appendChild(mk('p', 'hint', tr('Узел не найден'))); return; }
        var head = mk('div', 'otg-dhead');
        head.appendChild(mk('strong', 'otg-dname', nodeName(n)));
        head.appendChild(nodeBadges(n));
        box.appendChild(head);
        if (n.originalName && String(n.originalName) !== nodeName(n)) {
          box.appendChild(mk('div', 'hint', tr('Оригинал') + ': ' + String(n.originalName)));
        }
        if (st.expanding === String(st.sel.key)) box.appendChild(mk('p', 'hint', tr('Загрузка…')));
        var bts = mk('div', 'otg-dbtns');
        bts.appendChild(actionBtn('open', tr('Открыть карточку'), '', 'primary'));
        var exBtn = actionBtn('expand', st.expanded[st.sel.key] ? tr('Развёрнуто') : tr('Развернуть узел'), '', '');
        if (st.expanding === String(st.sel.key)) exBtn.disabled = true;
        bts.appendChild(exBtn);
        bts.appendChild(actionBtn('close-sel', tr('Сбросить выбор'), ''));
        box.appendChild(bts);
        box.appendChild(mk('div', 'otg-dsub', tr('Связи узла')));
        edgeRowsForNode(st.sel.key, box);
        return;
      }
      if (st.sel.kind === 'edge') {
        var ed = null;
        for (var i = 0; i < st.edges.length; i++) if (edgeKey(st.edges[i]) === st.sel.key) { ed = st.edges[i]; break; }
        if (!ed) { box.appendChild(mk('p', 'hint', tr('Связь не найдена'))); return; }
        var fn = findNode(String(ed.from)), tn = findNode(String(ed.to));
        var head2 = mk('div', 'otg-dhead');
        head2.appendChild(mk('strong', 'otg-dname', (fn ? nodeName(fn) : String(ed.from)) + ' → ' + (tn ? nodeName(tn) : String(ed.to))));
        head2.appendChild(badge('', kindLabel(ed.kind)));
        if (ed.certainty) head2.appendChild(badge(ed.certainty === 'assumed' ? 'acc' : '', String(ed.certainty)));
        box.appendChild(head2);
        if (ed.label) box.appendChild(mk('div', 'otg-rellabel', String(ed.label)));
        var rtxt2 = reasonText(ed);
        box.appendChild(mk('div', 'otg-relreason hint', tr('Причина') + ': ' + (rtxt2 || '—')));
        var vtxt2 = viasText(ed.vias);
        if (vtxt2) box.appendChild(mk('div', 'otg-relvias hint', vtxt2));
        var bts2 = mk('div', 'otg-dbtns');
        if (fn) bts2.appendChild(actionBtn('open-node', tr('Открыть') + ': ' + nodeName(fn), String(fn.key !== undefined ? fn.key : ed.from)));
        if (tn) bts2.appendChild(actionBtn('open-node', tr('Открыть') + ': ' + nodeName(tn), String(tn.key !== undefined ? tn.key : ed.to)));
        bts2.appendChild(actionBtn('close-sel', tr('Сбросить выбор'), ''));
        box.appendChild(bts2);
      }
    }

    // ---------- публичные методы ----------
    function setData(data, keepExtra) {
      if (!keepExtra) st.expanded = {};
      st.clientTruncated = false;
      st.data = null;
      if (data && typeof data === 'object') {
        var nodes = Array.isArray(data.nodes) ? data.nodes.slice() : [];
        // 0.92: новый корень графа — заново вписать в экран.
        var rootNow = data.root !== undefined && data.root !== null ? String(data.root) : '';
        if (rootNow !== st.lastRoot) { st.lastRoot = rootNow; st.fittedOnce = false; }
        var edges = Array.isArray(data.edges) ? data.edges.slice() : [];
        var truncated = !!data.truncated;
        var truncatedAt = data.truncatedAt || null;
        if (nodes.length > MAX_NODES) { nodes = nodes.slice(0, MAX_NODES); truncated = true; truncatedAt = truncatedAt || 'nodes'; st.clientTruncated = true; }
        if (edges.length > MAX_EDGES) { edges = edges.slice(0, MAX_EDGES); truncated = true; truncatedAt = truncatedAt || 'edges'; st.clientTruncated = true; }
        st.data = {
          root: data.root !== undefined && data.root !== null ? String(data.root) : '',
          depth: data.depth, direction: data.direction,
          nodes: nodes, edges: edges,
          truncated: truncated, truncatedAt: truncatedAt,
          stats: data.stats || null, cycles: !!data.cycles
        };
      } else {
        st.clientTruncated = false;
      }
      buildIndex();
      layout();
      if (!st.sel || (st.sel.kind === 'node' && !findNode(st.sel.key))) {
        var rk = st.data ? String(st.data.root || '') : '';
        if (rk && findNode(rk)) st.sel = { kind: 'node', key: rk };
        else if (st.data && st.data.nodes && st.data.nodes.length) st.sel = { kind: 'node', key: nodeKey(st.data.nodes[0]) };
        else st.sel = null;
      }
      if (st.els.q) st.els.q.value = st.query.q || '';
      if (st.els.depth) st.els.depth.value = String(clamp(int(st.query.depth, 1), 1, 4));
      if (st.els.dir) st.els.dir.value = st.query.direction || 'both';
      refreshFilterUi();
      renderSvg();
      renderDetails();
      // 0.92: новый граф сразу вписывается в экран (если вид не восстановлен).
      if (!st.fittedOnce && st.data && st.data.nodes && st.data.nodes.length) {
        st.fittedOnce = true;
        fitView();
      } else {
        applyTransform();
      }
    }
    function mergeData(res, expandedKey) {
      if (!res || typeof res !== 'object' || !Array.isArray(res.nodes)) return { addedNodes: 0, addedEdges: 0, cut: false };
      if (!st.data) st.data = { root: res.root ? String(res.root) : '', nodes: [], edges: [], truncated: false, truncatedAt: null, stats: null, cycles: false };
      buildIndex();
      var seenNodes = {};
      for (var i = 0; i < st.data.nodes.length; i++) seenNodes[nodeKey(st.data.nodes[i])] = true;
      var addedNodes = 0, addedEdges = 0, cut = false;
      for (var n = 0; n < res.nodes.length; n++) {
        var nd = res.nodes[n];
        if (!nd || typeof nd !== 'object') continue;
        var k = nodeKey(nd);
        if (seenNodes[k]) continue;
        if (st.data.nodes.length >= MAX_NODES) { cut = true; st.clientTruncated = true; break; }
        seenNodes[k] = true;
        st.data.nodes.push(nd);
        addedNodes++;
      }
      var seenEdges = {};
      for (var e = 0; e < st.data.edges.length; e++) seenEdges[edgeKey(st.data.edges[e])] = true;
      if (Array.isArray(res.edges)) {
        for (var j = 0; j < res.edges.length; j++) {
          var ed = res.edges[j];
          if (!ed || typeof ed !== 'object') continue;
          var ek = edgeKey(ed);
          if (seenEdges[ek]) continue;
          if (st.data.edges.length >= MAX_EDGES) { cut = true; st.clientTruncated = true; break; }
          seenEdges[ek] = true;
          st.data.edges.push(ed);
          addedEdges++;
        }
      }
      if (res.truncated) {
        st.data.truncated = true;
        st.data.truncatedAt = st.data.truncatedAt || res.truncatedAt || null;
      }
      if (expandedKey) st.expanded[String(expandedKey)] = true;
      st.expanding = '';
      buildIndex();
      layout();
      renderSvg();
      renderDetails();
      return { addedNodes: addedNodes, addedEdges: addedEdges, cut: cut };
    }
    function getState() {
      var ht = {}, hk = {};
      for (var a in st.hiddenTypes) if (st.hiddenTypes[a]) ht[a] = true;
      for (var b in st.hiddenKinds) if (st.hiddenKinds[b]) hk[b] = true;
      return {
        view: { x: st.view.x, y: st.view.y, k: st.view.k },
        sel: st.sel ? { kind: st.sel.kind, key: st.sel.key } : null,
        hiddenTypes: ht,
        hiddenKinds: hk,
        certainty: st.certainty
      };
    }
    function getQuery() {
      return {
        depth: st.query.depth, direction: st.query.direction, q: st.query.q,
        types: visibleTypes(), kinds: visibleKinds(), certainty: st.certainty
      };
    }
    function setBusy(b) {
      st.busy = !!b;
      if (b) st.error = '';
      renderOverlay();
      if (st.els && st.els.stats && b) st.els.stats.textContent = tr('Загрузка…');
    }
    function setError(msg) {
      st.error = msg ? String(msg) : '';
      renderOverlay();
    }
    function destroy() {
      for (var i = 0; i < st.listeners.length; i++) {
        var l = st.listeners[i];
        try { l[0].removeEventListener(l[1], l[2], l[3]); } catch (e) { /* noop */ }
      }
      st.listeners = [];
      try { container.innerHTML = ''; } catch (e2) { /* noop */ }
      st.els = {};
      st.data = null;
      st.nodeMap = {};
      st.edges = [];
    }

    buildUi();
    if (opts.data) setData(opts.data, true);
    else { refreshFilterUi(); renderDetails(); renderOverlay(); }

    self.setData = setData;
    self.mergeData = mergeData;
    self.getState = getState;
    self.getQuery = getQuery;
    self.getData = function () { return st.data; };
    self.setBusy = setBusy;
    self.setError = setError;
    self.destroy = destroy;
    self.getExpanded = function () { return st.expanded; };
    return self;
  }

  global.OTGraph = { version: '0.90', create: create };
})(typeof window !== 'undefined' ? window : this);
