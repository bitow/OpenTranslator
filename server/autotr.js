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

const MAX_STRINGS = 20000;     // потолок строк на игру (как в файле состояния)
const MAX_STRING_LEN = 2000;   // длиннее — не строка диалога, пропускаем
const SAVE_EVERY_MS = 1200;    // как часто сохранять прогресс на диск
const DEFAULT_CONCURRENCY = 4;
const MAX_ERRORS_IN_ROW = 25;  // движок недоступен / лимит — не долбить дальше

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
    if (!st) return { ok: true, exists: false, active: false, completed: false, total: 0, done: 0, errors: 0, percent: 0 };
    const total = Math.max(0, Number(st.total) || 0);
    const done = Math.max(0, Math.min(total, Number(rt ? rt.done : st.done) || 0));
    return {
      ok: true, exists: true,
      active: !!(rt && rt.active),
      engine: String(st.engine || ''),
      from: String(st.from || ''), to: String(st.to || ''),
      total: total, done: done, errors: Math.max(0, Number(rt ? rt.errors : st.errors) || 0),
      percent: total ? Math.round((done * 100) / total) : (st.completed ? 100 : 0),
      completed: !!st.completed,
      updatedAt: Number(st.updatedAt) || 0,
      startedAt: Number(st.startedAt) || 0,
      note: String(st.note || '')
    };
  }

  // Остановить фоновую задачу игры (состояние сохраняется — продолжится
  // при следующем запуске).
  stop(exe) {
    const k = normExe(exe);
    const rt = this.jobs.get(k);
    if (!rt || !rt.active) return { ok: true, stopped: false };
    rt.cancelled = true;
    try {
      rt.st.updatedAt = Date.now();
      rt.st.done = rt.done;
      rt.st.errors = rt.errors;
      this.writeState(exe, rt.st);
    } catch (e) { /* noop */ }
    return { ok: true, stopped: true };
  }

  // Запуск/продолжение автоперевода. НИКОГДА не бросает; возвращает
  // краткий ответ для /api/launch. Работа идёт в фоне.
  start(exe) {
    try {
      if (!exe) return { ok: false, error: 'нужен exe' };
      const k = normExe(exe);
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
      if (!engine || engine === 'other' || engine === 'krkr' || engine === 'wolf') {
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
      strings = strings.map(x => String(x == null ? '' : x)).filter(s => s && s.length <= MAX_STRING_LEN).slice(0, MAX_STRINGS);
      if (!strings.length) return { ok: true, complete: true, engine: engine, total: 0 };
      if (!resumed || !st) {
        st = {
          v: 1, exe: exe, engine: engine, from: from, to: to,
          total: strings.length, done: 0, errors: 0, completed: false,
          strings: strings, startedAt: 0, updatedAt: Date.now(), note: ''
        };
      }

      const job = { active: true, cancelled: false, st: st, done: 0, errors: 0 };
      job.st.strings = strings;
      job.st.total = strings.length;
      job.st.startedAt = job.st.startedAt || Date.now();
      job.st.updatedAt = Date.now();
      job.st.completed = false;
      this.jobs.set(k, job);
      this.writeState(exe, job.st);

      const conc = Math.max(1, Math.min(8, Number(this.deps.concurrency) || DEFAULT_CONCURRENCY));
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
        job.st.done = job.done * 1; // done ниже обновляется по факту
        job.st.done = Math.min(strings.length, job.done);
        job.st.errors = job.errors;
        job.st.updatedAt = now;
        persist();
      };
      const worker = async () => {
        while (idx < strings.length && !job.cancelled) {
          const s = strings[idx++];
          try {
            const r = await self.deps.translateForGame(s, from, to, exe, null);
            if (!r || r.error) { job.errors++; errorsInRow++; }
            else errorsInRow = 0;
          } catch (e) { job.errors++; errorsInRow++; }
          if (errorsInRow >= MAX_ERRORS_IN_ROW) { engineDown = true; job.cancelled = true; }
          job.done++;
          saveProgress(false);
        }
      };
      (async () => {
        try {
          await Promise.all(Array.from({ length: Math.min(conc, strings.length) }, worker));
          job.active = false;
          job.st.done = Math.min(strings.length, job.done);
          job.st.errors = job.errors;
          job.st.updatedAt = Date.now();
          if (job.cancelled) {
            // остановлено вручную/перезапуском: строки остаются — продолжим.
            job.st.completed = false;
            job.st.note = engineDown ? 'движок перевода не отвечает' : 'остановлено';
            persist();
          } else if (job.errors > 0 && job.done < strings.length) {
            job.st.completed = false;
            job.st.note = 'остановлено';
            persist();
          } else if (job.errors > 0) {
            // Все строки пройдены, но часть не перевелась (движок недоступен):
            // completed:false + список строк — при следующем запуске
            // переведённое возьмётся из кэша, оставшееся попробуем снова.
            job.st.completed = false;
            job.st.note = 'ошибок: ' + job.errors;
            persist();
          } else {
            job.st.completed = true;
            job.st.done = strings.length;
            job.st.errors = 0;
            job.st.note = '';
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
      return { ok: true, started: true, engine: engine, total: strings.length, from: from, to: to, resumed: resumed };
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }
}

module.exports = { AutoTranslate, normExe, keyFor, MAX_STRINGS };
