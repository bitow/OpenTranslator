'use strict';
// ============================================================
// 0.90 — тесты server/security.js (createSecurity):
//   1) rateLimit: token-bucket, burst, восстановление по виртуальному
//      времени, retryAfter (сек), лимиты scope по умолчанию, лимит ведер;
//   2) checkReplay: повтор nonce, чужой exe, старый/будущий ts, TTL,
//      лимит кэша nonce, мусорный вход;
//   3) issuePlan/consumePlan: канонический JSON, TTL, одноразовость,
//      чужой payload, опасные ключи/циклы/размер, лимит планов, секрет;
//   4) журнал: event/events, кольцо 500, файл (append + ротация 256 КБ);
//   5) stats() и noteHook/noteReject/hooks()/legacy().
// Только юнит-тесты модуля (без HTTP/живой игры), виртуальное время.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createSecurity,
  canonicalJson,
  isLegacyVersion,
  DEFAULT_LIMITS,
  RING_MAX,
  LOG_ROTATE_BYTES
} = require('../server/security');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-sec090-'));

// ================= 1. rateLimit =================
{
  // burst, отказ, retryAfter, восстановление по времени
  let t = 1000000;
  const sec = createSecurity({ now: () => t });
  const opt = { rate: 1, burst: 3 };
  assert.deepStrictEqual(sec.rateLimit('test/bucket', 'k1', opt), { ok: true, retryAfter: 0 });
  assert.deepStrictEqual(sec.rateLimit('test/bucket', 'k1', opt), { ok: true, retryAfter: 0 });
  assert.deepStrictEqual(sec.rateLimit('test/bucket', 'k1', opt), { ok: true, retryAfter: 0 });
  let r = sec.rateLimit('test/bucket', 'k1', opt);
  assert.strictEqual(r.ok, false, '4-й запрос при burst=3 отклонён');
  assert.strictEqual(r.retryAfter, 1, 'retryAfter в секундах = 1 при rate 1/с');
  // отказ не тратит токен: через секунду снова можно
  t += 1000;
  assert.strictEqual(sec.rateLimit('test/bucket', 'k1', opt).ok, true);
  r = sec.rateLimit('test/bucket', 'k1', opt);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.retryAfter, 1);
  // долгий простой восстанавливает не больше burst
  t += 10000;
  for (let i = 0; i < 3; i++) {
    assert.strictEqual(sec.rateLimit('test/bucket', 'k1', opt).ok, true, 'восстановление #' + i);
  }
  assert.strictEqual(sec.rateLimit('test/bucket', 'k1', opt).ok, false, 'burst не превышен');
  // ключи и scope изолированы
  assert.strictEqual(sec.rateLimit('test/bucket', 'k2', opt).ok, true, 'другой key — своё ведро');
  assert.strictEqual(sec.rateLimit('other/scope', 'k1', opt).ok, true, 'другой scope — своё ведро');

  // дробная скорость: retryAfter округляется вверх до секунд
  let t2 = 500000;
  const secSlow = createSecurity({ now: () => t2 });
  assert.strictEqual(secSlow.rateLimit('slow', 'x', { rate: 0.5, burst: 1 }).ok, true);
  assert.deepStrictEqual(secSlow.rateLimit('slow', 'x', { rate: 0.5, burst: 1 }), { ok: false, retryAfter: 2 });
  t2 += 2000;
  assert.strictEqual(secSlow.rateLimit('slow', 'x', { rate: 0.5, burst: 1 }).ok, true, '2 с спустя токен появился');

  // только rate: burst по умолчанию = ceil(rate)
  let t3 = 700000;
  const secRateOnly = createSecurity({ now: () => t3 });
  assert.strictEqual(secRateOnly.rateLimit('r', 'k', { rate: 2 }).ok, true);
  assert.strictEqual(secRateOnly.rateLimit('r', 'k', { rate: 2 }).ok, true);
  assert.strictEqual(secRateOnly.rateLimit('r', 'k', { rate: 2 }).ok, false);
  assert.strictEqual(secRateOnly.rateLimit('r', 'k', { rate: 2 }).retryAfter, 1);

  // ход часов назад токенов не добавляет
  let t4 = 10000;
  const secBack = createSecurity({ now: () => t4 });
  assert.strictEqual(secBack.rateLimit('back', 'k', { rate: 1, burst: 1 }).ok, true);
  assert.strictEqual(secBack.rateLimit('back', 'k', { rate: 1, burst: 1 }).ok, false);
  t4 -= 5000;
  assert.strictEqual(secBack.rateLimit('back', 'k', { rate: 1, burst: 1 }).ok, false, 'часы назад не дают токенов');
  t4 = 11000;
  assert.strictEqual(secBack.rateLimit('back', 'k', { rate: 1, burst: 1 }).ok, true, 'после восстановления времени токен есть');

  // мусорный вход не роняет и не даёт бесконечный burst
  const secJunk = createSecurity({ now: () => 1000 });
  assert.strictEqual(typeof secJunk.rateLimit(null, undefined, 'nope').ok, 'boolean');
  const junk2 = secJunk.rateLimit({}, [], { rate: -1, burst: NaN });
  assert.strictEqual(junk2.ok, true, 'мусорные rate/burst → лимиты по умолчанию');
  assert.strictEqual(junk2.retryAfter, 0);
  assert.strictEqual(typeof secJunk.rateLimit('x', 'y', { rate: Infinity, burst: 0 }).ok, 'boolean');
  assert.strictEqual(secJunk.rateLimit('__proto__', 'constructor', { rate: 1, burst: 1 }).ok, true);
  assert.strictEqual(secJunk.rateLimit('__proto__', 'constructor', { rate: 1, burst: 1 }).ok, false);
  assert.strictEqual(({}).polluted, undefined, 'прототип не загрязнён ключами ведер');
}

// ================= 2. rateLimit: лимиты scope по умолчанию и лимит ведер =================
{
  const t = 5000000;
  const sec = createSecurity({ now: () => t });
  // hello/ping 10/с burst 20
  for (let i = 0; i < 20; i++) assert.strictEqual(sec.rateLimit('hello/ping', '10.0.0.1').ok, true, 'hello #' + i);
  let r = sec.rateLimit('hello/ping', '10.0.0.1');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.retryAfter, 1);
  // bridge/translate 60/с burst 120
  for (let i = 0; i < 120; i++) assert.strictEqual(sec.rateLimit('bridge/translate', 'exeA').ok, true, 'translate #' + i);
  assert.strictEqual(sec.rateLimit('bridge/translate', 'exeA').ok, false);
  // game/commands 25/с burst 50
  for (let i = 0; i < 50; i++) assert.strictEqual(sec.rateLimit('game/commands', 'exeA').ok, true, 'commands #' + i);
  assert.strictEqual(sec.rateLimit('game/commands', 'exeA').ok, false);
  // overlay 30/с burst 60
  for (let i = 0; i < 60; i++) assert.strictEqual(sec.rateLimit('overlay', 'exeA').ok, true, 'overlay #' + i);
  assert.strictEqual(sec.rateLimit('overlay', 'exeA').ok, false);
  // inspector 40/с burst 80
  for (let i = 0; i < 80; i++) assert.strictEqual(sec.rateLimit('inspector', 'exeA').ok, true, 'inspector #' + i);
  assert.strictEqual(sec.rateLimit('inspector', 'exeA').ok, false);
  // cheat/fm 60/с burst 120
  for (let i = 0; i < 120; i++) assert.strictEqual(sec.rateLimit('cheat/fm', 'exeA').ok, true, 'cheat/fm #' + i);
  assert.strictEqual(sec.rateLimit('cheat/fm', 'exeA').ok, false);
  // алиасы маршрутов: overlay/push → overlay (30/60), game/translate → bridge/translate (60/120)
  for (let i = 0; i < 60; i++) assert.strictEqual(sec.rateLimit('overlay/push', 'exeB').ok, true, 'alias overlay #' + i);
  assert.strictEqual(sec.rateLimit('overlay/push', 'exeB').ok, false);
  for (let i = 0; i < 120; i++) assert.strictEqual(sec.rateLimit('game/translate', 'exeB').ok, true, 'alias translate #' + i);
  assert.strictEqual(sec.rateLimit('game/translate', 'exeB').ok, false);
  // константы контракта
  assert.strictEqual(DEFAULT_LIMITS['bridge/translate'].rate, 60);
  assert.strictEqual(DEFAULT_LIMITS['bridge/translate'].burst, 120);
  assert.strictEqual(DEFAULT_LIMITS['hello/ping'].rate, 10);
  assert.ok(Object.isFrozen(DEFAULT_LIMITS), 'DEFAULT_LIMITS заморожен');

  // лимит ведер и очистка простоявших
  let tb = 7000000;
  const cap = createSecurity({ now: () => tb, maxBuckets: 10 });
  for (let i = 0; i < 50; i++) cap.rateLimit('cap', 'key' + i, { rate: 1, burst: 1 });
  assert.strictEqual(cap.stats().buckets, 10, 'ведер не больше maxBuckets');
  tb += 5000; // все ведра полностью восстановились (burst/rate = 1 с)
  cap.rateLimit('cap', 'fresh', { rate: 1, burst: 1 });
  assert.strictEqual(cap.stats().buckets, 1, 'простоявшие ведра вычищены');
  assert.strictEqual(cap.rateLimit('cap', 'fresh', { rate: 1, burst: 1 }).ok, false, 'новое ведро работает');
}

// ================= 3. checkReplay =================
{
  let t = 1700000000000;
  const sec = createSecurity({ now: () => t });
  const exeA = 'C:\\Games\\Alpha\\Game.exe';
  const exeB = 'C:\\Games\\Beta\\Game.exe';
  const n1 = 'a1b2c3d4e5f60718';
  const n2 = '00112233445566778899aabbccddeeff';

  let r = sec.checkReplay(exeA, n1, t);
  assert.deepStrictEqual(r, { ok: true, reason: 'ok' });
  // повтор того же nonce тем же exe
  r = sec.checkReplay(exeA, n1, t);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'replay');
  // тот же nonce от чужого exe
  r = sec.checkReplay(exeB, n1, t);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'exe_mismatch');
  // другой nonce тем же exe (тот же ts) — можно
  assert.strictEqual(sec.checkReplay(exeA, n2, t).ok, true);
  // другой nonce для другого exe — можно
  assert.strictEqual(sec.checkReplay(exeB, 'b1b2c3d4e5f60718', t).ok, true);
  // ts числовой строкой (как заголовок X-OT-Ts)
  assert.strictEqual(sec.checkReplay(exeA, 'str-ts-nonce-1', String(t)).ok, true);

  // старый / будущий ts за пределами skewMs (по умолчанию 60 с)
  r = sec.checkReplay(exeA, 'old-ts-nonce-01', t - 60001);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'stale_ts');
  r = sec.checkReplay(exeA, 'future-nonce-01', t + 60001);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'stale_ts');
  assert.strictEqual(sec.checkReplay(exeA, 'edge-nonce-001', t - 60000).ok, true, 'граница skew допустима');
  // узкое окно skewMs
  r = sec.checkReplay(exeA, 'skew-nonce-001', t - 5000, { skewMs: 1000 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'stale_ts');
  assert.strictEqual(sec.checkReplay(exeA, 'skew-nonce-002', t - 500, { skewMs: 1000 }).ok, true);

  // мусорный вход не роняет
  assert.strictEqual(sec.checkReplay('', n1, t).reason, 'bad_exe');
  assert.strictEqual(sec.checkReplay(null, n1, t).reason, 'bad_exe');
  assert.strictEqual(sec.checkReplay({}, n1, t).reason, 'bad_exe');
  assert.strictEqual(sec.checkReplay(exeA, '', t).reason, 'bad_nonce');
  assert.strictEqual(sec.checkReplay(exeA, 'short', t).reason, 'bad_nonce');
  assert.strictEqual(sec.checkReplay(exeA, 12345678, t).reason, 'bad_nonce');
  assert.strictEqual(sec.checkReplay(exeA, 'has space nonce', t).reason, 'bad_nonce');
  assert.strictEqual(sec.checkReplay(exeA, 'x'.repeat(200), t).reason, 'bad_nonce');
  assert.strictEqual(sec.checkReplay(exeA, n2, 'not-a-number').reason, 'bad_ts');
  assert.strictEqual(sec.checkReplay(exeA, n2, NaN).reason, 'bad_ts');
  assert.strictEqual(sec.checkReplay(exeA, n2, -5).reason, 'bad_ts');
  assert.strictEqual(sec.checkReplay(exeA, n2, undefined).reason, 'bad_ts');

  // TTL nonce: после истечения тот же nonce снова принимается
  t += 1000;
  r = sec.checkReplay(exeA, 'ttl-nonce-0001', t, { ttlMs: 1000, skewMs: 60000 });
  assert.strictEqual(r.ok, true);
  t += 500;
  r = sec.checkReplay(exeA, 'ttl-nonce-0001', t, { ttlMs: 1000, skewMs: 60000 });
  assert.strictEqual(r.reason, 'replay', 'в пределах TTL nonce помнится');
  t += 600; // прошло 1100 мс > ttl 1000
  r = sec.checkReplay(exeA, 'ttl-nonce-0001', t, { ttlMs: 1000, skewMs: 60000 });
  assert.strictEqual(r.ok, true, 'истёкший nonce можно принять снова');

  // отказы попали в журнал
  const evs = sec.events(500).filter((e) => e.kind === 'replay');
  assert.ok(evs.length >= 5, 'отказы replay в журнале: ' + evs.length);
  assert.ok(evs.some((e) => e.status === 403 && e.msg === 'replay'), 'запись о повторе nonce');
  assert.ok(evs.some((e) => e.status === 403 && e.msg === 'stale_ts'), 'запись об устаревшем ts');
  assert.ok(evs.some((e) => e.status === 403 && e.msg === 'exe_mismatch'), 'запись о чужом exe');

  // лимит кэша nonce и очистка истёкших (0.91/T-SEC4: fail-closed, а не
  // вытеснение живого nonce по FIFO)
  let tn = 500000;
  const lim = createSecurity({ now: () => tn, maxNonces: 5 });
  let accepted = 0, full = 0;
  for (let i = 0; i < 20; i++) {
    const n = 'nonce-' + String(i).padStart(6, '0');
    const rr = lim.checkReplay('C:\\g.exe', n, tn);
    if (rr.ok) accepted++;
    else if (rr.reason === 'cache_full') full++;
  }
  assert.strictEqual(accepted, 5, 'принято ровно maxNonces');
  assert.strictEqual(full, 15, 'остальные отклонены cache_full (без вытеснения живых)');
  assert.strictEqual(lim.stats().nonces, 5, 'кэш nonce ограничен maxNonces');
  assert.strictEqual(lim.checkReplay('C:\\g.exe', 'nonce-000000', tn).reason, 'replay', 'принятый nonce не вытеснен и не принят повторно');
  const fresh = lim.checkReplay('C:\\g.exe', 'fresh-nonce-001', tn);
  assert.strictEqual(fresh.ok, false, 'новый nonce при полном кэше — fail-closed');
  assert.strictEqual(fresh.reason, 'cache_full');
  assert.ok(lim.stats().nonces <= 5);
  tn += 200000; // > TTL по умолчанию (120 с)
  assert.strictEqual(lim.stats().nonces, 0, 'истёкшие nonce вычищены');
  assert.strictEqual(lim.checkReplay('C:\\g.exe', 'fresh-nonce-001', tn).ok, true, 'после очистки новый nonce принят');
}

// ================= 4. issuePlan / consumePlan =================
{
  let t = 2000000000000;
  const sec = createSecurity({ now: () => t, secret: 'test-secret-090' });
  const payload = {
    kind: 'restore',
    gameExe: 'C:\\Games\\A\\Game.exe',
    snapId: 's1',
    items: [{ id: 1, from: 0, to: 5 }]
  };
  const p1 = sec.issuePlan(payload);
  assert.ok(/^[0-9a-f]{64}$/.test(p1.planId), 'planId — hex sha256/hmac');
  assert.strictEqual(p1.expiresAt, t + 60000, 'TTL плана по умолчанию 60 с');
  // канонический JSON: порядок ключей объектов не важен
  const reordered = {
    items: [{ to: 5, from: 0, id: 1 }],
    snapId: 's1',
    gameExe: 'C:\\Games\\A\\Game.exe',
    kind: 'restore'
  };
  assert.strictEqual(canonicalJson(payload).ok, true);
  assert.strictEqual(canonicalJson(payload).json, canonicalJson(reordered).json, 'канонический JSON стабилен');

  // чужой payload → mismatch, план НЕ расходуется
  let r = sec.consumePlan(p1.planId, {
    kind: 'restore', gameExe: 'C:\\Games\\A\\Game.exe', snapId: 's1', items: [{ id: 1, from: 0, to: 6 }]
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'mismatch');
  // правильный payload (другой порядок ключей) → ok
  r = sec.consumePlan(p1.planId, reordered);
  assert.deepStrictEqual(r, { ok: true, reason: 'ok' });
  // повторное использование плана → used
  r = sec.consumePlan(p1.planId, payload);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'used');

  // неизвестный/мусорный planId
  assert.strictEqual(sec.consumePlan('ab'.repeat(32), payload).reason, 'unknown');
  assert.strictEqual(sec.consumePlan('', payload).reason, 'bad_plan');
  assert.strictEqual(sec.consumePlan(null, payload).reason, 'bad_plan');
  assert.strictEqual(sec.consumePlan({}, payload).reason, 'bad_plan');
  assert.strictEqual(sec.consumePlan('x'.repeat(300), payload).reason, 'bad_plan');

  // TTL
  const p2 = sec.issuePlan({ a: 1 }, { ttlMs: 1000 });
  assert.strictEqual(p2.expiresAt, t + 1000);
  t += 999;
  assert.strictEqual(sec.consumePlan(p2.planId, { a: 1 }).ok, true, 'до истечения TTL план валиден');
  const p3 = sec.issuePlan({ a: 2 }, { ttlMs: 1000 });
  t += 1000;
  r = sec.consumePlan(p3.planId, { a: 2 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'expired', 'после TTL план отклонён');
  // мусорный TTL → 60 с; гигантский — ограничен сверху
  const p4 = sec.issuePlan({ a: 3 }, { ttlMs: -5 });
  assert.strictEqual(p4.expiresAt, t + 60000, 'мусорный TTL → 60 с');
  const p5 = sec.issuePlan({ a: 4 }, { ttlMs: 1e12 });
  assert.strictEqual(p5.expiresAt, t + 600000, 'TTL ограничен сверху');
  // одинаковый payload → разные planId, оба одноразовые
  const pa = sec.issuePlan({ same: true });
  const pb = sec.issuePlan({ same: true });
  assert.notStrictEqual(pa.planId, pb.planId, 'planId уникален для каждого выпуска');
  assert.strictEqual(sec.consumePlan(pa.planId, { same: true }).ok, true);
  assert.strictEqual(sec.consumePlan(pb.planId, { same: true }).ok, true);
  assert.strictEqual(sec.consumePlan(pa.planId, { same: true }).reason, 'used');

  // порядок массива значим
  const pArr = sec.issuePlan([1, 2, 3]);
  assert.strictEqual(sec.consumePlan(pArr.planId, [3, 2, 1]).reason, 'mismatch');
  assert.strictEqual(sec.consumePlan(pArr.planId, [1, 2, 3]).ok, true);

  // опасные ключи и несериализуемый мусор: не падаем и не загрязняем прототип
  let bad = sec.issuePlan(JSON.parse('{"__proto__":{"polluted":1}}'));
  assert.strictEqual(bad.planId, null);
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.reason, 'dangerous_key');
  assert.strictEqual(({}).polluted, undefined, 'прототип не загрязнён');
  assert.strictEqual(sec.issuePlan({ constructor: { x: 1 } }).reason, 'dangerous_key');
  assert.strictEqual(sec.issuePlan({ nested: [{ prototype: 1 }] }).reason, 'dangerous_key');
  assert.strictEqual(sec.issuePlan(undefined).ok, false);
  assert.strictEqual(sec.issuePlan(() => 1).ok, false);
  assert.strictEqual(sec.issuePlan({ n: NaN }).ok, false);
  assert.strictEqual(sec.issuePlan({ n: Infinity }).ok, false);
  assert.strictEqual(sec.issuePlan({ big: 10n }).ok, false);
  const circ = { a: 1 };
  circ.self = circ;
  assert.strictEqual(sec.issuePlan(circ).ok, false, 'цикл отвергнут');
  assert.strictEqual(sec.issuePlan({ huge: 'x'.repeat(600 * 1024) }).reason, 'too_large');
  let deep = { v: 1 };
  for (let i = 0; i < 80; i++) deep = { next: deep };
  assert.strictEqual(sec.issuePlan(deep).ok, false, 'глубокая вложенность отвергнута');
  // consume с мусором вместо payload не тратит план
  const p6 = sec.issuePlan({ z: 1 });
  r = sec.consumePlan(p6.planId, undefined);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'bad_payload');
  assert.strictEqual(sec.consumePlan(p6.planId, { z: 1 }).ok, true, 'после неверного payload план цел');
}

// ================= 5. планы: лимит, секрет, статистика =================
{
  let t = 3000000000000;
  const sec = createSecurity({ now: () => t, maxPlans: 3 });
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push(sec.issuePlan({ i }).planId);
  assert.ok(sec.stats().plans <= 3, 'лимит активных планов: ' + sec.stats().plans);
  assert.strictEqual(sec.consumePlan(ids[9], { i: 9 }).ok, true, 'последний план жив');

  // секрет: чужой инстанс не примет planId; Buffer/пустой/отсутствующий секрет
  const secA = createSecurity({ now: () => t, secret: 'A' });
  const secB = createSecurity({ now: () => t, secret: 'B' });
  const pA = secA.issuePlan({ q: 1 });
  assert.strictEqual(secB.consumePlan(pA.planId, { q: 1 }).reason, 'unknown', 'план не переносится на другой инстанс/секрет');
  const secBuf = createSecurity({ now: () => t, secret: Buffer.from('buf-secret') });
  const pBuf = secBuf.issuePlan({ q: 2 });
  assert.strictEqual(secBuf.consumePlan(pBuf.planId, { q: 2 }).ok, true);
  const secEmpty = createSecurity({ now: () => t, secret: '' });
  const pE = secEmpty.issuePlan({ q: 3 });
  assert.strictEqual(secEmpty.consumePlan(pE.planId, { q: 3 }).ok, true);

  // статистика планов: использованные/истёкшие не считаются активными
  const secS = createSecurity({ now: () => t });
  secS.issuePlan({ x: 1 });
  assert.strictEqual(secS.stats().plans, 1);
  const ps = secS.issuePlan({ x: 2 });
  assert.strictEqual(secS.stats().plans, 2);
  secS.consumePlan(ps.planId, { x: 2 });
  assert.strictEqual(secS.stats().plans, 1, 'использованный план не активен');
  t += 61000;
  assert.strictEqual(secS.stats().plans, 0, 'истёкшие планы вычищены');
}

// ================= 6. журнал событий и кольцо =================
{
  let t = 4000000000000;
  const sec = createSecurity({ now: () => t });
  assert.deepStrictEqual(sec.stats(), { buckets: 0, nonces: 0, plans: 0, events: 0, legacyHooks: 0 });
  assert.deepStrictEqual(sec.events(), []);

  sec.event({ kind: 'auth', exe: 'C:\\G\\g.exe', route: '/api/hook/hello', status: 403, msg: 'bad token' });
  t += 5;
  sec.event({ kind: 'confirm', exe: 'C:\\G\\g.exe', route: '/api/cheat/act', status: 400, msg: 'confirm_required' });
  const evs = sec.events();
  assert.strictEqual(evs.length, 2);
  assert.deepStrictEqual(Object.keys(evs[0]).sort(), ['exe', 'kind', 'msg', 'route', 'status', 't']);
  assert.strictEqual(evs[0].t, 4000000000000);
  assert.strictEqual(evs[1].t, 4000000000005);
  assert.strictEqual(sec.events(1).length, 1);
  assert.strictEqual(sec.events(1)[0].kind, 'confirm', 'events(limit) — последние записи');
  // мутация возвращённых копий не портит журнал
  evs[0].kind = 'hacked';
  assert.strictEqual(sec.events()[0].kind, 'auth', 'журнал защищён от мутации копий');

  // мусорные поля санитизируются, event не падает
  const e1 = sec.event(null);
  assert.strictEqual(e1.kind, 'event');
  const e2 = sec.event({ kind: 'k'.repeat(200), exe: 123, route: null, status: 'oops', msg: 'm'.repeat(2000) });
  assert.ok(e2.kind.length <= 40);
  assert.strictEqual(e2.exe, '123');
  assert.strictEqual(e2.route, '');
  assert.strictEqual(e2.status, 0);
  assert.ok(e2.msg.length <= 500);
  assert.strictEqual(sec.event('строка').kind, 'event');
  const e4 = sec.event({ kind: 'x', msg: 'a\nb\tc' });
  assert.ok(!/[\n\t]/.test(e4.msg), 'управляющие символы в msg заменены');
  assert.strictEqual(sec.event({ status: NaN }).status, 0);

  // кольцо: храним последние 500
  const secRing = createSecurity({ now: () => t });
  for (let i = 0; i < 600; i++) secRing.event({ kind: 'spam', status: i, msg: 'n' + i });
  assert.strictEqual(RING_MAX, 500);
  assert.strictEqual(secRing.stats().events, 500, 'кольцо ограничено 500');
  const tail = secRing.events(500);
  assert.strictEqual(tail.length, 500);
  assert.strictEqual(tail[0].msg, 'n100', 'хранятся последние 500 событий');
  assert.strictEqual(tail[499].msg, 'n599');
  assert.strictEqual(secRing.events(10000).length, 500, 'limit ограничен кольцом');
  assert.strictEqual(secRing.events(0).length, 0);
  assert.strictEqual(secRing.events(-5).length, 0);
  assert.strictEqual(secRing.events('abc').length, 100, 'мусорный limit → 100');
  assert.strictEqual(secRing.events(10).length, 10);
}

// ================= 7. файл журнала: append и ротация > 256 КБ =================
{
  const t = 4000000000100;
  const logFile = path.join(tmp, 'logs', 'security.jsonl');
  const secLog = createSecurity({ now: () => t, logFile });
  secLog.event({ kind: 'a', exe: 'E', route: '/r', status: 200, msg: 'one' });
  secLog.event({ kind: 'b', exe: 'E', route: '/r', status: 403, msg: 'two' });
  let lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((s) => JSON.parse(s));
  assert.strictEqual(lines.length, 2, 'файл журнала создан (append)');
  assert.strictEqual(lines[0].kind, 'a');
  assert.strictEqual(lines[0].t, t);
  assert.strictEqual(lines[1].status, 403);
  // дописывание, а не перезапись
  secLog.event({ kind: 'c', msg: 'three' });
  assert.strictEqual(fs.readFileSync(logFile, 'utf8').trim().split('\n').length, 3);
  assert.strictEqual(secLog.stats().events, 3);

  // ротация: 620 событий по ~560 байт → файл перевалит за 256 КБ
  assert.strictEqual(LOG_ROTATE_BYTES, 256 * 1024);
  const rotFile = path.join(tmp, 'logs', 'rotate.jsonl');
  const secRot = createSecurity({ now: () => t, logFile: rotFile });
  const big = 'R'.repeat(500);
  let emitted = 0;
  for (let i = 0; i < 620; i++) {
    secRot.event({ kind: 'rot', msg: big });
    emitted++;
  }
  const rot = rotFile + '.1';
  assert.ok(fs.existsSync(rot), 'ротация: появился .1');
  assert.ok(fs.statSync(rot).size <= LOG_ROTATE_BYTES, 'ротированный файл <= 256 КБ');
  assert.ok(fs.statSync(rotFile).size <= LOG_ROTATE_BYTES, 'текущий файл <= 256 КБ');
  const curLines = fs.readFileSync(rotFile, 'utf8').trim().split('\n').filter(Boolean);
  const rotLines = fs.readFileSync(rot, 'utf8').trim().split('\n').filter(Boolean);
  assert.strictEqual(curLines.length + rotLines.length, emitted, 'ни одна запись не потеряна ротацией');
  assert.ok(curLines.length > 0 && rotLines.length > 0);
  assert.strictEqual(JSON.parse(curLines[curLines.length - 1]).kind, 'rot', 'последняя запись — в текущем файле');
  assert.strictEqual(secRot.stats().events, 500, 'кольцо при этом тоже ограничено');

  // недоступный путь для файла не роняет event
  const blocker = path.join(tmp, 'blocker');
  fs.writeFileSync(blocker, 'not a dir');
  const secBad = createSecurity({ now: () => t, logFile: path.join(blocker, 'sub', 'x.jsonl') });
  const eb = secBad.event({ kind: 'x', msg: 'still ok' });
  assert.strictEqual(eb.kind, 'x');
  assert.strictEqual(secBad.stats().events, 1);
  assert.strictEqual(secBad.events(10).length, 1);
}

// ================= 8. noteHook / noteReject / hooks / legacy =================
{
  let t = 5000000000000;
  const sec = createSecurity({ now: () => t });
  const exeModern = 'C:\\Games\\Modern\\Game.exe';
  const exeOld = 'C:\\Games\\Old\\Game.exe';
  const exeBare = 'C:\\Games\\Bare\\Game.exe';
  assert.deepStrictEqual(sec.hooks(), []);
  assert.deepStrictEqual(sec.legacy(), []);

  // современный хук 0.90, verified
  let h = sec.noteHook(exeModern, { version: '0.90', token: 'tok-secret-1', verified: true });
  assert.strictEqual(h.exe, exeModern);
  assert.strictEqual(h.version, '0.90');
  assert.strictEqual(h.verified, true);
  assert.strictEqual(h.legacy, false);
  assert.strictEqual(h.lastSeen, t);
  assert.strictEqual(h.requests, 1);
  assert.strictEqual(h.rejected, 0);
  assert.deepStrictEqual(sec.legacy(), []);
  assert.strictEqual(sec.stats().legacyHooks, 0);
  assert.ok(!JSON.stringify(sec.hooks()).includes('tok-secret-1'), 'токен хука не хранится');

  // старый хук 0.85 → legacy, не verified
  t += 100;
  h = sec.noteHook(exeOld, { version: '0.85', token: 't2', verified: false });
  assert.strictEqual(h.legacy, true);
  assert.strictEqual(h.verified, false);
  assert.strictEqual(sec.legacy().length, 1);
  assert.strictEqual(sec.legacy()[0].exe, exeOld);
  assert.strictEqual(sec.stats().legacyHooks, 1);

  // хук без версии — тоже legacy
  t += 100;
  h = sec.noteHook(exeBare, {});
  assert.strictEqual(h.legacy, true);
  assert.strictEqual(h.version, '');
  assert.strictEqual(h.verified, false);
  assert.strictEqual(sec.stats().legacyHooks, 2);

  // обновление хука: 0.90 → уже не legacy, счётчики и lastSeen обновлены
  t += 100;
  h = sec.noteHook(exeBare, { version: '0.90', verified: true });
  assert.strictEqual(h.legacy, false, 'после обновления хук не legacy');
  assert.strictEqual(h.verified, true);
  assert.strictEqual(h.requests, 2);
  assert.strictEqual(h.lastSeen, t);
  assert.strictEqual(sec.stats().legacyHooks, 1);

  // явный legacy перекрывает версию; rejected инкрементит счётчик
  t += 100;
  h = sec.noteHook(exeOld, { version: '0.90', legacy: true, rejected: true });
  assert.strictEqual(h.legacy, true);
  assert.strictEqual(h.rejected, 1);
  assert.strictEqual(h.requests, 2);
  assert.strictEqual(h.verified, false, 'verified сохраняется, если не передан');

  // отказ авторизации хука
  const rr = sec.noteReject(exeOld, 'bad token');
  assert.strictEqual(rr.rejected, 2);

  // сортировка: последний замеченный — первым; возвращаются копии
  const hs = sec.hooks();
  assert.strictEqual(hs.length, 3);
  assert.strictEqual(hs[0].exe, exeOld, 'последний замеченный — первым');
  assert.ok(hs[0].lastSeen >= hs[2].lastSeen);
  hs[0].requests = 999;
  assert.notStrictEqual(sec.hooks()[0].requests, 999, 'мутация копии не портит состояние');

  // мусорный вход не роняет
  assert.strictEqual(sec.noteHook('', { version: '0.90' }), null);
  assert.strictEqual(sec.noteHook(null, null), null);
  assert.doesNotThrow(() => sec.noteHook({}, 'str'));
  const hThrow = sec.noteHook('C:\\weird.exe', {
    get version() { throw new Error('boom'); }
  });
  assert.strictEqual(hThrow.exe, 'C:\\weird.exe');

  // сравнение версий
  assert.strictEqual(isLegacyVersion('0.90'), false);
  assert.strictEqual(isLegacyVersion('0.90.1'), false);
  assert.strictEqual(isLegacyVersion('0.89'), true);
  assert.strictEqual(isLegacyVersion('0.85'), true);
  assert.strictEqual(isLegacyVersion('1.0'), false);
  assert.strictEqual(isLegacyVersion(''), true);
  assert.strictEqual(isLegacyVersion('unknown'), true);

  // событие отказа noteReject пишется в журнал
  assert.ok(sec.events(100).some((e) => e.kind === 'hook_reject' && e.exe === exeOld && e.status === 403));

  // лимит списка хуков
  let th = 6000000000000;
  const lim = createSecurity({ now: () => th, maxHooks: 5 });
  for (let i = 0; i < 12; i++) {
    th += 1;
    lim.noteHook('C:\\G\\h' + i + '.exe', { version: '0.90', verified: true });
  }
  assert.strictEqual(lim.hooks().length, 5, 'список хуков ограничен maxHooks');
  assert.ok(lim.hooks().some((x) => x.exe === 'C:\\G\\h11.exe'), 'свежий хук на месте');
}

// ================= 9. canonicalJson напрямую =================
{
  assert.strictEqual(canonicalJson({ b: 1, a: [true, null, 'x'] }).json, '{"a":[true,null,"x"],"b":1}');
  assert.strictEqual(canonicalJson({ a: 1, b: undefined }).json, '{"a":1}', 'undefined-поля как в JSON.stringify');
  assert.strictEqual(canonicalJson([1, undefined, 2]).json, '[1,null,2]');
  assert.strictEqual(canonicalJson('str').json, '"str"');
  assert.strictEqual(canonicalJson(3).json, '3');
  assert.strictEqual(canonicalJson({ 'ключ': 'значение' }).json, '{"ключ":"значение"}');
  assert.strictEqual(canonicalJson({ '2': 'b', '1': 'a' }).json, '{"1":"a","2":"b"}', 'ключи отсортированы');
  assert.strictEqual(canonicalJson({ a: 1, b: 2 }).json, canonicalJson({ b: 2, a: 1 }).json);
  assert.strictEqual(canonicalJson(JSON.parse('{"x":{"__proto__":1}}')).ok, false);
  assert.strictEqual(canonicalJson({ ok: true }).ok, true);
}

// ================= 10. сводная статистика и устойчивость API =================
{
  const t = 7000000000000;
  const sec = createSecurity({ now: () => t, secret: 'combo' });
  sec.rateLimit('hello/ping', 'k');
  sec.checkReplay('C:\\c.exe', 'combo-nonce-01', t);
  sec.issuePlan({ combo: 1 });
  sec.event({ kind: 'combo' });
  sec.noteHook('C:\\c.exe', { version: '0.80' });
  const st = sec.stats();
  assert.strictEqual(st.buckets, 1);
  assert.strictEqual(st.nonces, 1);
  assert.strictEqual(st.plans, 1);
  assert.strictEqual(st.events, 1);
  assert.strictEqual(st.legacyHooks, 1);
  assert.deepStrictEqual(Object.keys(st).sort(), ['buckets', 'events', 'legacyHooks', 'nonces', 'plans']);

  // ни один метод не падает на мусоре/без аргументов
  assert.doesNotThrow(() => {
    sec.rateLimit();
    sec.checkReplay();
    sec.issuePlan();
    sec.consumePlan();
    sec.event();
    sec.events();
    sec.stats();
    sec.noteHook();
    sec.noteReject();
    sec.hooks();
    sec.legacy();
  });

  // createSecurity без опций / с мусором / с битым now
  assert.strictEqual(createSecurity().rateLimit('hello/ping', 'x').ok, true);
  assert.strictEqual(createSecurity(null).rateLimit('hello/ping', 'x').ok, true);
  assert.strictEqual(createSecurity('nope').rateLimit('hello/ping', 'x').ok, true);
  assert.strictEqual(createSecurity({ now: () => NaN }).rateLimit('hello/ping', 'x').ok, true);
  assert.strictEqual(createSecurity({ now: () => { throw new Error('clock'); } }).rateLimit('hello/ping', 'x').ok, true);
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* не критично */ }
console.log('security-090: ok');
