'use strict';
// ============================================================
// OpenTranslator 0.87 — автоперевод всего текста при запуске игры.
//
// Когда игра запускается через приложение (/api/launch), сервис в фоне
// прогревает кэш переводов (data/trs/<sha1(exe)>.json) по всем строкам
// игры (те же экстракторы, что у пакетного перевода: MV/MZ, RGSS, Ren'Py).
// Игра при этом не блокируется: перевод идёт в фоне, хук по мере
// готовности отдаёт уже переведённые строки.
//
// Продолжение незавершённого: состояние задачи (список строк, языки,
// движок) хранится в data/autotr/<sha1(exe)>.json. Если прошлый запуск
// прервался (закрыли приложение/остановили), следующий запуск игры берёт
// сохранённый список и продолжает с того, чего ещё нет в кэше: уже
// переведённые строки возвращаются из кэша мгновенно, в движок уходят
// только оставшиеся. Когда все строки переведены — completed:1 (строки
// из файла убираются, файл маленький); при смене языков/движка задача
// пересобирается заново.
//
// Файл пишется атомарно (tmp + rename); битый JSON = задачи нет.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}
function keyFor(exe) {
  return crypto.createHash('sha1').update(normExe(exe)).digest('hex');
}

const MAX_STRINGS = 200000;    // абсолютный потолок (дефолтный лимит — 20000)
const DEFAULT_MAX_STRINGS = 20000;
const MAX_STRING_LEN = 2000;   // длиннее — не строка диалога, пропускаем (считаем)
const SAVE_EVERY_MS = 1200;    // как часто сохранять прогресс на диск
const DEFAULT_CONCURRENCY = 4;
const MAX_ERRORS_IN_ROW = 25;  // движок недоступен / лимит — не долбить дальше
const EXIT_GRACE_MS = 5000;    // 0.91 (B6): пауза после закрытия игры до stop()

class AutoTranslate {
  // deps: {
  //   dir,                      // каталог состояния (data/autotr)
  //   engineOf(exe) -> строка движка ('mv'|'renpy'|'rgss'|...), дёшево
  //   extract(exe) -> { engine, strings:[...] } | { engine, error? }  // синхронно
  //   translateForGame(text, from, to, exe, engine) -> Promise<{translated, cached}>
  //   fromOf(exe) -> строка языка оригинала
  //   toOf() -> строка языка перевода
  //   isBusy(exe) -> bool       // игру уже обрабатывает пакетная очередь
  //   maxStrings (опция)
  // }
  constructor(deps) {
    this.deps = deps || {};
    this.dir = this.deps.dir;
    this.jobs = new Map();   // normExe -> {active, st, cancelled}
    this._ensured = false;
    this._exitTimers = new Map(); // normExe -> таймер остановки после выхода игры
  }

  _ensureDir() {
    if (this._ensured) return;
    this._ensured = true;
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch (e) { /* noop */ }
  }

  fileFor(exe) {
    return path.join(this.dir, keyFor(exe) + '.json');
  }

  readState(exe) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.fileFor(exe), 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      return raw;
    } catch (e) { return null; }
  }

  writeState(exe, st) {
    try {
      this._ensureDir();
      const f = this.fileFor(exe);
      const tmp = f + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(st), 'utf8');
      fs.renameSync(tmp, f);
      return true;
    } catch (e) { return false; }
  }

  // Статус для UI/API. Без побочных эффектов.
  status(exe) {
    const k = normExe(exe);
    const rt = this.jobs.get(k);
    const st = rt ? rt.st : this.readState(exe);
    if (!st) return { ok: true, exists: false, active: false, completed: false, total: 0, done: 0, processed: 0, errors: 0, percent: 0 };
    const total = Math.max(0, Number(st.total) || 0);
    // 0.91 (B6): done — только успешные переводы; processed — все попытки
    // (включая ошибки). Раньше done включал ошибки и percent=100 при
    // completed:false выглядел как «завершено».
    const done = Math.max(0, Math.min(total, Number(rt ? rt.ok : (st.done != null ? st.done : 0)) || 0));
    const processed = Math.max(0, Math.min(total, Number(rt ? rt.processed : (st.processed != null ? st.processed : done)) || 0));
    const errors = Math.max(0, Number(rt ? rt.errors : st.errors) || 0);
    let note = String(st.note || '');
    if (errors > 0 && !note) note = 'ошибок: ' + errors;
    return {
      ok: true, exists: true,
      active: !!(rt && rt.active),
      engine: String(st.engine || ''),
      from: String(st.from || ''), to: String(st.to || ''),
      total: total, done: done, processed: processed, errors: errors,
      percent: total ? Math.round((done * 100) / total) : (st.completed ? 100 : 0),
      completed: !!st.completed,
      capped: st.capped || null,
      updatedAt: Number(st.updatedAt) || 0,
      startedAt: Number(st.startedAt) || 0,
      note: note
    };
  }

  // Остановить фоновую задачу игры (состояние сохраняется — продолжится
  // при следующем запуске).
  stop(exe) {
    const k = normExe(exe);
    const rt = this.jobs.get(k);
    if (!rt || !rt.active) return { ok: true, stopped: false };
    rt.cancelled = true;
    // 0.91 (B6): прерываем запросы в полёте (fetch AbortSignal), а не
    // просто ждём, пока воркеры доработают до конца строки.
    try { if (rt.abort) rt.abort.abort(); } catch (e) { /* noop */ }
    try {
      rt.st.updatedAt = Date.now();
      rt.st.done = Math.min(Number(rt.st.total) || 0, rt.ok || 0);
      rt.st.processed = Math.min(Number(rt.st.total) || 0, rt.processed || 0);
      rt.st.errors = rt.errors || 0;
      rt.st.completed = false;
      if (!rt.st.note || rt.st.note === 'ошибок: ' + rt.errors) rt.st.note = 'остановлено';
      this.writeState(exe, rt.st);
    } catch (e) { /* noop */ }
    return { ok: true, stopped: true };
  }

  // 0.91 (B6): игра закрылась — остановить её фоновый автоперевод.
  // Небольшая задержка (deps.exitGraceMs, дефолт 5 с) даёт дописать кэш и
  // завершиться уже начатым ответам; новые строки не берутся сразу (stop
  // в таймере). Повторный запуск игры отменяет таймер (start()).
  onGameExit(exe) {
    const k = normExe(exe);
    if (!k) return { ok: true, stopped: false };
    const rt = this.jobs.get(k);
    if (!rt || !rt.active) return { ok: true, stopped: false };
    if (this._exitTimers.has(k)) return { ok: true, scheduled: true, graceMs: this._exitGraceMs() };
    const grace = this._exitGraceMs();
    if (grace <= 0) return this.stop(exe);
    const t = setTimeout(() => {
      try { this._exitTimers.delete(k); this.stop(exe); } catch (e) { /* noop */ }
    }, grace);
    if (t.unref) t.unref();
    this._exitTimers.set(k, t);
    return { ok: true, scheduled: true, graceMs: grace };
  }

  _exitGraceMs() {
    const v = this.deps.exitGraceMs;
    if (v === undefined || v === null) return EXIT_GRACE_MS;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : EXIT_GRACE_MS;
  }

  // 0.91 (P-4): остановить все активные задачи (при закрытии сервера).
  stopAll() {
    let n = 0;
    for (const [k, rt] of this.jobs) {
      if (!rt || !rt.active) continue;
      try {
        rt.cancelled = true;
        if (rt.abort) rt.abort.abort();
        rt.st.updatedAt = Date.now();
        rt.st.done = Math.min(Number(rt.st.total) || 0, rt.ok || 0);
        rt.st.processed = Math.min(Number(rt.st.total) || 0, rt.processed || 0);
        rt.st.errors = rt.errors || 0;
        rt.st.completed = false;
        rt.st.note = rt.st.note || 'остановлено (сервер закрыт)';
        this.writeState(rt.st.exe || k, rt.st);
        n++;
      } catch (e) { /* noop */ }
    }
    for (const t of this._exitTimers.values()) { try { clearTimeout(t); } catch (e) { /* noop */ } }
    this._exitTimers.clear();
    return { ok: true, stopped: n };
  }

  // Запуск/продолжение автоперевода. НИКОГДА не бросает; возвращает
  // краткий ответ для /api/launch. Работа идёт в фоне.
  start(exe) {
    try {
      if (!exe) return { ok: false, error: 'нужен exe' };
      const k = normExe(exe);
      const extTimer = this._exitTimers.get(k);
      if (extTimer) { try { clearTimeout(extTimer); } catch (e) { /* noop */ } this._exitTimers.delete(k); }
      const cur = this.jobs.get(k);
      if (cur && cur.active && !cur.cancelled) return { ok: true, running: true, total: cur.st.total, done: cur.done };
      if (typeof this.deps.isBusy === 'function') {
        try { if (this.deps.isBusy(exe)) return { ok: true, skipped: 'batch' }; } catch (e) { /* noop */ }
      }
      const from = this.deps.fromOf ? String(this.deps.fromOf(exe) || '') : '';
      const to = this.deps.toOf ? String(this.deps.toOf() || '') : '';
      // Движок — дёшево, без чтения данных игры (чтобы продолжение не
      // пересканировало тысячи JSON-файлов заново).
      let engine = '';
      let extracted = null;
      if (typeof this.deps.engineOf === 'function') {
        try { engine = String(this.deps.engineOf(exe) || ''); } catch (e) { engine = ''; }
      } else {
        // Совместимость: без engineOf движок узнаём из extract (один раз).
        try { extracted = this.deps.extract ? this.deps.extract(exe) : null; } catch (e) { extracted = { engine: '', error: String(e && e.message || e) }; }
        engine = (extracted && extracted.engine) ? String(extracted.engine) : '';
      }
      if (!engine || engine === 'other') {
        return { ok: true, skipped: 'engine', engine: engine || '' };
      }
      if (extracted && extracted.error) return { ok: true, skipped: 'extract', engine: engine, error: String(extracted.error) };

      const st0 = this.readState(exe);
      const same = !!(st0 && st0.engine === engine && st0.from === from && st0.to === to);
      if (same && st0.completed) {
        return { ok: true, complete: true, engine: engine, total: Number(st0.total) || 0 };
      }
      let st = st0;
      let strings = null;
      let resumed = false;
      if (same && Array.isArray(st0.strings) && st0.strings.length) {
        // Продолжение прерванной задачи: строки берём из файла состояния
        // (уже переведённое вернётся из кэша мгновенно).
        strings = st0.strings;
        resumed = true;
      } else {
        let ex = extracted;
        if (!ex) {
          try { ex = this.deps.extract ? this.deps.extract(exe) : null; } catch (e) { ex = { error: String(e && e.message || e) }; }
        }
        if (ex && ex.error) return { ok: true, skipped: 'extract', engine: engine, error: String(ex.error) };
        strings = Array.isArray(ex && ex.strings) ? ex.strings : [];
        if (!strings.length) {
          this.writeState(exe, {
            v: 1, exe: exe, engine: engine, from: from, to: to,
            total: 0, done: 0, errors: 0, completed: true, strings: [],
            startedAt: Date.now(), updatedAt: Date.now(), note: 'строки не найдены'
          });
          return { ok: true, complete: true, engine: engine, total: 0 };
        }
      }
      // Нормализуем строки (защита от битого файла/гигантских значений).
      // 0.91 (B6): лимит настраиваемый (deps.maxStrings, дефолт 20000,
      // максимум MAX_STRINGS), а отброшенное видно в capped/note — раньше
      // хвост и длинные строки исчезали молча, и 100% означало не всё.
      const maxStr = Math.max(1, Math.min(MAX_STRINGS, Number(this.deps.maxStrings) || DEFAULT_MAX_STRINGS));
      const extractedCount = strings.length;
      const norm = [];
      let droppedLong = 0;
      for (const raw of strings) {
        const s = String(raw == null ? '' : raw);
        if (!s) continue;
        if (s.length > MAX_STRING_LEN) { droppedLong++; continue; }
        if (norm.length >= maxStr) break;
        norm.push(s);
      }
      const capped = {
        extracted: extractedCount, kept: norm.length,
        droppedLong: droppedLong, droppedTotal: Math.max(0, extractedCount - norm.length),
        limit: maxStr
      };
      strings = norm;
      const capNote = capped.droppedTotal > 0
        ? ('лимит: ' + capped.kept + ' из ' + capped.extracted + (capped.droppedLong ? ' (длинных: ' + capped.droppedLong + ')' : ''))
        : '';
      if (!strings.length) {
        const stEmpty = {
          v: 1, exe: exe, engine: engine, from: from, to: to,
          total: 0, done: 0, processed: 0, errors: 0, completed: true, strings: [],
          capped: capped, startedAt: Date.now(), updatedAt: Date.now(),
          note: capNote || ('строки не найдены' + (capped.extracted ? ' (отфильтровано: ' + capped.extracted + ')' : ''))
        };
        this.writeState(exe, stEmpty);
        return { ok: true, complete: true, engine: engine, total: 0, capped: capped };
      }
      if (!resumed || !st) {
        st = {
          v: 1, exe: exe, engine: engine, from: from, to: to,
          total: strings.length, done: 0, processed: 0, errors: 0, completed: false,
          strings: strings, capped: capped, startedAt: 0, updatedAt: Date.now(), note: capNote
        };
      } else {
        // Продолжение: старый state мог не знать про processed/capped.
        st.capped = capped;
        st.processed = Number(st.processed) || 0;
        if (capNote) st.note = capNote;
      }
      // 0.91 (B6): при продолжении уже переведённые строки (кэш) сразу
      // считаются готовыми — done не обнуляется и в движок они не уходят.
      const preCached = new Set();
      if (resumed && typeof this.deps.hasCached === 'function') {
        for (const s of strings) {
          try { if (this.deps.hasCached(exe, s, from, to)) preCached.add(s); } catch (e) { /* noop */ }
        }
      }
      const cachedInitial = preCached.size;
      const job = {
        active: true, cancelled: false, st: st,
        ok: cachedInitial, processed: cachedInitial, errors: 0,
        abort: new AbortController()
      };
      job.st.strings = strings;
      job.st.total = strings.length;
      job.st.done = cachedInitial;
      job.st.processed = cachedInitial;
      job.st.startedAt = job.st.startedAt || Date.now();
      job.st.updatedAt = Date.now();
      job.st.completed = false;
      this.jobs.set(k, job);
      this.writeState(exe, job.st);

      const conc = Math.max(1, Math.min(8, Number(this.deps.concurrency) || DEFAULT_CONCURRENCY));
      const work = cachedInitial ? strings.filter(s => !preCached.has(s)) : strings;
      let idx = 0;
      let lastSave = Date.now();
      const self = this;
      let errorsInRow = 0;
      let engineDown = false;
      // Остановленную задачу мог сменить новый запуск — она не должна
      // затирать его файл состояния.
      const persist = () => { if (self.jobs.get(k) === job) self.writeState(exe, job.st); };
      const saveProgress = (force) => {
        const now = Date.now();
        if (!force && now - lastSave < SAVE_EVERY_MS) return;
        lastSave = now;
        job.st.done = Math.min(strings.length, job.ok);
        job.st.processed = Math.min(strings.length, job.processed);
        job.st.errors = job.errors;
        job.st.updatedAt = now;
        persist();
      };
      const useBatch = typeof self.deps.translateBatch === 'function' &&
        (typeof self.deps.useBatch !== 'function' || !!self.deps.useBatch());
      const worker = async () => {
        while (idx < work.length && !job.cancelled) {
          const s = work[idx++];
          if (job.cancelled) break;
          try {
            const r = await self.deps.translateForGame(s, from, to, exe, null, { signal: job.abort.signal });
            if (!r || r.error) { job.errors++; errorsInRow++; }
            else { job.ok++; errorsInRow = 0; }
            job.processed++;
          } catch (e) {
            // 0.93 (TR-02): AbortError без внешней отмены (тайм-аут/обрыв)
            // — ошибка движка, а не stop(): иначе completed=true и список
            // строк удалялся, не переведя ничего.
            const externalAbort = !!(job.abort && job.abort.signal && job.abort.signal.aborted);
            if (e && e.name === 'AbortError' && externalAbort) break;
            job.errors++; errorsInRow++;
            job.processed++;
          }
          if (errorsInRow >= MAX_ERRORS_IN_ROW) {
            engineDown = true; job.cancelled = true;
            try { job.abort.abort(); } catch (e2) { /* noop */ }
          }
          saveProgress(false);
        }
      };
      // 0.91 (F2-09): пакетный путь (google translate_a/t) — 25 строк за
      // запрос вместо 25 запросов; ошибка/отмена фиксируются по строкам.
      const batchWorker = async () => {
        const CH = 25;
        while (idx < work.length && !job.cancelled) {
          const chunk = work.slice(idx, idx + CH);
          idx += chunk.length;
          let arr = null;
          try {
            arr = await self.deps.translateBatch(chunk, from, to, exe, { signal: job.abort.signal });
          } catch (e) {
            const externalAbort = !!(job.abort && job.abort.signal && job.abort.signal.aborted);
            if (e && e.name === 'AbortError' && externalAbort) break;
            arr = null;
          }
          for (let j = 0; j < chunk.length; j++) {
            const r = arr && arr[j];
            if (!r || r.error || r.translated == null) { job.errors++; errorsInRow++; }
            else { job.ok++; errorsInRow = 0; }
            job.processed++;
            if (errorsInRow >= MAX_ERRORS_IN_ROW) { engineDown = true; job.cancelled = true; break; }
          }
          saveProgress(false);
          if (errorsInRow >= MAX_ERRORS_IN_ROW) break;
        }
      };
      (async () => {
        try {
          if (useBatch) await batchWorker();
          else await Promise.all(Array.from({ length: Math.min(conc, Math.max(1, work.length)) }, worker));
          job.active = false;
          job.st.done = Math.min(strings.length, job.ok);
          job.st.processed = Math.min(strings.length, job.processed);
          job.st.errors = job.errors;
          job.st.updatedAt = Date.now();
          if (job.cancelled) {
            // остановлено вручную/перезапуском/закрытием игры: строки остаются.
            job.st.completed = false;
            job.st.note = engineDown ? 'движок перевода не отвечает' : (capNote || 'остановлено');
            if (engineDown && capNote) job.st.note = 'движок перевода не отвечает; ' + capNote;
            persist();
          } else if (job.errors > 0 || job.processed < strings.length) {
            // Не все строки перевелись (движок недоступен/тайм-аут): completed:false
            // + список строк — при следующем запуске остаток доберём.
            job.st.completed = false;
            job.st.note = 'ошибок: ' + job.errors + (job.processed < strings.length ? (', обработано ' + job.processed + '/' + strings.length) : '') + (capNote ? '; ' + capNote : '');
            persist();
          } else {
            job.st.completed = true;
            job.st.done = strings.length;
            job.st.processed = strings.length;
            job.st.errors = 0;
            job.st.note = capNote;
            delete job.st.strings;
            persist();
          }
        } catch (e) {
          job.active = false;
          job.st.updatedAt = Date.now();
          job.st.completed = false;
          job.st.note = String(e && e.message || e);
          persist();
        } finally {
          const j = self.jobs.get(k);
          if (j && j === job) j.active = false;
        }
      })();
      return { ok: true, started: true, engine: engine, total: strings.length, from: from, to: to, resumed: resumed, capped: capped };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }
}

module.exports = { AutoTranslate, normExe, keyFor, MAX_STRINGS, DEFAULT_MAX_STRINGS, MAX_STRING_LEN };
