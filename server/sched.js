'use strict';
// ============================================================
// OpenTranslator 0.91 (B6/F2-07) — лёгкий планировщик запросов перевода.
// Ограничивает одновременно выполняющиеся запросы к движку (по умолчанию 8)
// и к одной игре (по умолчанию 4); приоритет: live(0) > autotr(1) > batch(2).
// Поддерживает AbortSignal: отмена из очереди убирает задачу и реджектит
// AbortError; у активной задачи сигнал прокидывается в fn (fetch прервётся).
// Без внешних зависимостей; при пустой конфигурации лимитов ведёт себя
// как пропуск без очереди.
// ============================================================
class Scheduler {
  constructor(opts) {
    const o = opts || {};
    this.q = [];
    this.active = new Map(); // key -> count
    this.seq = 0;
    // 0.93 (TR-19/QA-06): потолок очереди — иначе при недоступном движке
    // очередь росла без ограничения; переполнение = быстрый отказ 429.
    this.maxQueue = (Number.isFinite(Number(o.maxQueue)) && Number(o.maxQueue) > 0) ? Math.floor(Number(o.maxQueue)) : 2000;
    this.rejected = 0;
  }

  _can(job) {
    for (const lim of job.limits) {
      const n = this.active.get(lim.key) || 0;
      if (n >= lim.max) return false;
    }
    return true;
  }

  _abortErr() {
    const e = new Error('перевод отменён (очередь)');
    e.name = 'AbortError';
    return e;
  }

  // limits: [{key, max}], fn: () => Promise, opts: { signal, prio, dedupeKey }
  run(limits, fn, opts) {
    const o = opts || {};
    const signal = o.signal || null;
    // 0.93 (TR-19): дедупликация одинаковых ожидающих задач по ключу.
    if (o.dedupeKey) {
      const ex = this.q.find(j => j.dedupeKey === o.dedupeKey && !j.settled && !j.running);
      if (ex) return ex.shared;
    }
    if (this.q.length >= this.maxQueue) {
      this.rejected++;
      const e = new Error('очередь переводов переполнена (' + this.maxQueue + ')');
      e.status = 429; e.code = 'EQUEUE';
      return Promise.reject(e);
    }
    const job = {
      limits: Array.isArray(limits) ? limits.filter(l => l && l.key && l.max > 0) : [],
      fn: fn, resolve: null, reject: null,
      prio: Number.isFinite(Number(o.prio)) ? Number(o.prio) : 0,
      seq: ++this.seq, signal: signal, onAbort: null,
      running: false, settled: false, aborted: false,
      dedupeKey: o.dedupeKey ? String(o.dedupeKey) : null, shared: null
    };
    const p = new Promise((resolve, reject) => {
      job.resolve = resolve;
      job.reject = reject;
      if (signal && signal.aborted) { reject(this._abortErr()); return; }
      if (signal) {
        job.onAbort = () => {
          job.aborted = true;
          if (!job.running) {
            if (job.settled) return;
            job.settled = true;
            const i = this.q.indexOf(job);
            if (i >= 0) this.q.splice(i, 1);
            this._detach(job);
            reject(this._abortErr());
          } else if (!job.settled) {
            // Активная задача: вызывающий получает отмену сразу; слот
            // освободится при завершении промиса (fetch получил signal).
            job.settled = true;
            reject(this._abortErr());
          }
        };
        try { signal.addEventListener('abort', job.onAbort, { once: true }); } catch (e) { /* noop */ }
      }
      this.q.push(job);
      this._drain();
    });
    job.shared = p;
    return p;
  }

  _detach(job) {
    if (!job.signal) return;
    try { job.signal.removeEventListener('abort', job.onAbort); } catch (e) { /* noop */ }
  }

  _release(job) {
    for (const lim of job.limits) {
      const n = (this.active.get(lim.key) || 0) - 1;
      if (n > 0) this.active.set(lim.key, n); else this.active.delete(lim.key);
    }
    this._detach(job);
  }

  _launch(job) {
    if (job.settled) return;
    job.running = true;
    for (const lim of job.limits) this.active.set(lim.key, (this.active.get(lim.key) || 0) + 1);
    Promise.resolve().then(() => job.fn()).then(
      (v) => {
        this._release(job);
        if (!job.settled) { job.settled = true; job.resolve(v); }
        this._drain();
      },
      (e) => {
        this._release(job);
        if (!job.settled) {
          job.settled = true;
          if (job.aborted) job.reject(this._abortErr()); else job.reject(e);
        }
        this._drain();
      }
    );
  }

  _drain() {
    if (!this.q.length) return;
    this.q.sort((a, b) => (a.prio - b.prio) || (a.seq - b.seq));
    for (let i = 0; i < this.q.length;) {
      const job = this.q[i];
      if (!this._can(job)) { i++; continue; }
      this.q.splice(i, 1);
      this._launch(job);
    }
  }

  stats() {
    return { queued: this.q.length, active: Array.from(this.active.entries()) };
  }
}

module.exports = { Scheduler };
