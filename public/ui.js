'use strict';
// Оболочка интерфейса: один подраздел на экран и боковой блок состояния.
// Подключается после app.js и не дублирует его логику — только отражает её.
(function () {
  const $1 = (s) => document.querySelector(s);

  document.querySelectorAll('section.tab:not(#tab-library)').forEach((tab) => {
    const links = Array.from(tab.querySelectorAll('.subnav a'));
    if (!links.length) return;
    const key = 'ot.sub.' + tab.id;
    const show = (id) => {
      links.forEach((a) => {
        const on = a.hash === '#' + id;
        a.classList.toggle('on', on);
        if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
      tab.querySelectorAll(':scope > section.group').forEach((g) => g.classList.toggle('off', g.id !== id));
      try { sessionStorage.setItem(key, id); } catch (e) { /* без хранилища */ }
    };
    links.forEach((a) => a.addEventListener('click', (ev) => {
      ev.preventDefault();
      show(a.hash.slice(1));
      window.scrollTo(0, 0);
    }));
    let saved = null;
    try { saved = sessionStorage.getItem(key); } catch (e) { /* без хранилища */ }
    show(links.some((a) => a.hash === '#' + saved) ? saved : links[0].hash.slice(1));
  });

  const mirror = (from, to) => {
    const src = $1(from);
    const dst = $1(to);
    if (!src || !dst) return;
    const sync = () => {
      const raw = src.textContent.trim();
      // Показываем и в подсказке (title) переведённый текст, а не русский
      // оригинал: атрибут title не проходит через MutationObserver i18n.
      const text = (window.I18N && window.I18N.t) ? window.I18N.t(raw) : raw;
      if (dst.textContent !== text) { dst.textContent = text; }
      if (dst.title !== text) dst.title = text;
    };
    new MutationObserver(sync).observe(src, { childList: true, characterData: true, subtree: true });
    window.addEventListener('ot-lang', () => setTimeout(sync, 0));
    sync();
  };
  mirror('#trsDocGame', '#sideGame');
  mirror('#trState', '#sideState');
  mirror('#btnSession', '#sideSession');
  const side = $1('#sideSession');
  if (side) side.addEventListener('click', () => $1('#btnSession').click());

  // Библиотека — стартовый раздел: загрузить список сразу.
  const lib = $1('.tab-btn[data-tab="library"]');
  if (lib && lib.classList.contains('active')) lib.click();
})();
