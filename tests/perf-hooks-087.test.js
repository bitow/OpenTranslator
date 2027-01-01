'use strict';
// ============================================================
// 0.87 — ограничение блокировок игрового потока в хуках (аудит
// docs/audit/087-translator-perf.md, §3.2–3.5). Только статические
// проверки (без запуска движков): тайм-ауты, один воркер оверлея,
// коалесценция overlayPush, кэпы кэшей, AbortController в NW.js.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const mv = read('hooks/mv/ot_hook.js');
const rb = read('hooks/rgss/ot_hook.rb');
const rpy = read('hooks/renpy/ot_hook.rpy');
const nw = read('hooks/nw/ot_hook.js');

function between(src, startMarker, endMarker, label) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, label + ': не найден маркер начала ' + JSON.stringify(startMarker));
  const b = src.indexOf(endMarker, a + startMarker.length);
  assert.ok(b > a, label + ': не найден маркер конца ' + JSON.stringify(endMarker));
  return src.slice(a, b);
}

function rubyMethod(src, name) {
  const re = new RegExp('^  def self\\.' + name + '\\b', 'm');
  const m = re.exec(src);
  assert.ok(m, 'RGSS: не найден def self.' + name);
  const rest = src.slice(m.index);
  const endIdx = rest.indexOf('\n  end\n');
  assert.ok(endIdx > 0, 'RGSS: не найден конец метода ' + name);
  return rest.slice(0, endIdx + '\n  end\n'.length);
}

function num(re, src, label) {
  const m = re.exec(src);
  assert.ok(m, label + ': не найдено ' + String(re));
  return parseFloat(m[1]);
}

// --- синтаксис JS-хуков компилируется (без исполнения) ----------------
assert.doesNotThrow(() => new vm.Script(mv, { filename: 'hooks/mv/ot_hook.js' }), 'MV-хук: JS-синтаксис');
assert.doesNotThrow(() => new vm.Script(nw, { filename: 'hooks/nw/ot_hook.js' }), 'NW-хук: JS-синтаксис');

// ============================================================
// 1. MV/MZ (hooks/mv/ot_hook.js)
// ============================================================
{
  // (a) bridgePost: execFileSync timeout 20000 -> 3000 (M-02).
  const bp = between(mv, 'function bridgePost(', 'var pendingTr = {};', 'MV bridgePost');
  assert.ok(/timeout:\s*3000/.test(bp), 'MV bridgePost: execFileSync timeout 3000');
  assert.ok(!/timeout:\s*20000/.test(bp), 'MV bridgePost: старого timeout 20000 нет');
  const bpTo = num(/timeout:\s*(\d+)/, bp, 'MV bridgePost timeout');
  assert.ok(bpTo <= 3000, 'MV bridgePost: timeout <= 3000 (сейчас ' + bpTo + ')');

  // (b) otEnsureBridge: ping 4000 -> 1500, цикл 20000 -> 6000 (M-05).
  const eb = between(mv, 'function otEnsureBridge()', 'if (hasNode && !envOf(', 'MV otEnsureBridge');
  assert.ok(!/<\s*20000/.test(eb), 'MV otEnsureBridge: цикла 20000 мс нет');
  const loopMs = num(/while\s*\(Date\.now\(\)\s*-\s*t0\s*<\s*(\d+)\)/, eb, 'MV otEnsureBridge loop');
  assert.ok(loopMs >= 6000 && loopMs <= 8000, 'MV otEnsureBridge: цикл 6000–8000 мс (сейчас ' + loopMs + ')');
  const pingChunk = between(eb, 'function pingOnce()', 'if (pingOnce()) return;', 'MV pingOnce');
  const pingTo = num(/timeout:\s*(\d+)/, pingChunk, 'MV ping timeout');
  assert.ok(pingTo <= 1500, 'MV otEnsureBridge: ping timeout <= 1500 (сейчас ' + pingTo + ')');

  // (c) overlayPush: коалесценция (один в полёте + последний ожидающий) и .catch (M-04).
  const op = between(mv, 'function overlayPush(text)', '// : подмена локали', 'MV overlayPush');
  assert.ok(/overlayBusy/.test(op), 'MV overlayPush: guard overlayBusy');
  assert.ok(/overlayQueued/.test(op), 'MV overlayPush: ячейка последнего ожидающего overlayQueued');
  assert.ok(/overlayLast/.test(op), 'MV overlayPush: дедуп одинакового текста overlayLast');
  assert.ok(/\.catch\(/.test(op), 'MV overlayPush: ошибки гасятся .catch');
  assert.strictEqual((op.match(/fetch\(/g) || []).length, 1, 'MV overlayPush: один fetch в теле');

  // (d) кэп cache <= 10000 с FIFO-массивом ключей (M-07).
  const capMv = num(/var CACHE_MAX\s*=\s*(\d+)/, mv, 'MV CACHE_MAX');
  assert.ok(capMv <= 10000 && capMv >= 1000, 'MV кэп cache <= 10000 (сейчас ' + capMv + ')');
  assert.ok(/var cacheKeys\s*=\s*\[\]/.test(mv), 'MV: FIFO-массив cacheKeys');
  assert.ok(/function cacheSet\(/.test(mv), 'MV: запись в кэш через cacheSet');
  assert.ok(/cacheKeys\.shift\(\)/.test(mv), 'MV: FIFO-вытеснение старых ключей (shift)');
  assert.ok(/cacheSet\(text,\s*dst\)/.test(mv), 'MV: фоновая очередь пишет через cacheSet');
  // 0.90: негативный TTL (ошибка не кэшируется навсегда) и пул fetch ≤ 4–6.
  assert.ok(/failUntil\[text\]/.test(mv), 'MV: негативный TTL (failUntil)');
  assert.ok(/TR_POOL\s*=\s*[4-6]\b/.test(mv), 'MV: пул fetch перевода 4–6');
  // Прямых записей в cache в обход cacheSet не осталось (только внутри cacheSet).
  const rawWrites = mv.match(/cache\[[^\]]+\]\s*=(?!=)/g) || [];
  assert.strictEqual(rawWrites.length, 1, 'MV: cache[key] = val только внутри cacheSet (найдено ' + rawWrites.length + ')');

  // 0.90 (аудит F-02/F-07): синхронного XHR в переводе/рендере/опросе нет.
  assert.ok(!/\.open\([^)]*,\s*false\s*\)/.test(mv), 'MV: sync XHR отсутствует (0.90 async)');
  assert.ok(/AbortController/.test(mv), 'MV: AbortController-тайм-аут фоновой очереди');
}

// ============================================================
// 2. RGSS (hooks/rgss/ot_hook.rb)
// ============================================================
{
  // (a) translate: 0.90 — только кэш/негативный TTL, HTTP в воркере (open 1/read 2).
  const tr = rubyMethod(rb, 'translate');
  assert.ok(!/Net::HTTP/.test(tr), 'RGSS translate: без Net::HTTP в главном потоке (0.90 async)');
  assert.ok(/enqueue_translate/.test(tr) && /fail_active\?/.test(tr), 'RGSS translate: промах → очередь + негативный TTL');
  assert.ok(/overlay_push\(cached\)/.test(tr), 'RGSS translate: overlay_push(cached) сохранён');
  const trHttp = rubyMethod(rb, 'translate_http');
  assert.ok(/http\.open_timeout\s*=\s*1\b/.test(trHttp), 'RGSS translate_http: open_timeout = 1');
  assert.ok(/http\.read_timeout\s*=\s*2\b/.test(trHttp), 'RGSS translate_http: read_timeout = 2');
  assert.ok(!/open_timeout\s*=\s*10/.test(trHttp) && !/read_timeout\s*=\s*20/.test(trHttp), 'RGSS translate_http: старых 10/20 нет');
  const trW = rubyMethod(rb, 'translate_worker_loop');
  assert.ok(/INFLIGHT\[text\]/.test(trW), 'RGSS worker: dedupe INFLIGHT');
  assert.ok(/FAIL_UNTIL\[text\]\s*=\s*Time\.now\.to_f\s*\+\s*FAIL_TTL/.test(trW), 'RGSS worker: ошибка → FAIL_UNTIL TTL');

  // (b) стартовые тайм-ауты (R-03).
  const hello = rubyMethod(rb, 'hello');
  assert.ok(/http\.open_timeout\s*=\s*1\b/.test(hello), 'RGSS hello: open_timeout = 1');
  assert.ok(/http\.read_timeout\s*=\s*2\b/.test(hello), 'RGSS hello: read_timeout = 2');
  assert.ok(!/open_timeout\s*=\s*5/.test(hello) && !/read_timeout\s*=\s*10/.test(hello), 'RGSS hello: старых 5/10 нет');

  const ml = rubyMethod(rb, 'mapper_load');
  assert.ok(/http\.open_timeout\s*=\s*1\b/.test(ml), 'RGSS mapper_load: open_timeout = 1');
  assert.ok(/http\.read_timeout\s*=\s*2\b/.test(ml), 'RGSS mapper_load: read_timeout = 2');
  assert.ok(!/open_timeout\s*=\s*5/.test(ml) && !/read_timeout\s*=\s*10/.test(ml), 'RGSS mapper_load: старых 5/10 нет');

  const ot = rubyMethod(rb, 'overlay_toggle');
  assert.ok(/http\.open_timeout\s*=\s*1\b/.test(ot), 'RGSS overlay_toggle: open_timeout = 1');
  assert.ok(/http\.read_timeout\s*=\s*2\b/.test(ot), 'RGSS overlay_toggle: read_timeout = 2');

  const ping = rubyMethod(rb, 'ping_bridge');
  assert.ok(/http\.open_timeout\s*=\s*1\b/.test(ping), 'RGSS ping_bridge: open_timeout = 1');
  assert.ok(/http\.read_timeout\s*=\s*1\b/.test(ping), 'RGSS ping_bridge: read_timeout = 1');

  const eb = rubyMethod(rb, 'ensure_bridge');
  assert.ok(!/40\.times/.test(eb), 'RGSS ensure_bridge: цикла 40.times (20 с) нет');
  const times = num(/(\d+)\.times/, eb, 'RGSS ensure_bridge цикл');
  assert.ok(times >= 12 && times <= 16, 'RGSS ensure_bridge: цикл 12–16 итераций (сейчас ' + times + ')');
  assert.ok(/ping_bridge/.test(eb), 'RGSS ensure_bridge: ping_bridge в цикле');

  // (c) overlay_push: ОДИН воркер + ячейка последней строки (R-02).
  const overlayBlock = between(rb, 'OVERLAY_PENDING = [nil]', 'def self.log(msg)', 'RGSS overlay-воркер');
  assert.ok(/OVERLAY_MUTEX/.test(overlayBlock), 'RGSS overlay: мьютекс OVERLAY_MUTEX');
  assert.ok(/def self\.overlay_pending_set/.test(overlayBlock), 'RGSS overlay: ячейка последней строки (set)');
  assert.ok(/def self\.overlay_pending_take/.test(overlayBlock), 'RGSS overlay: ячейка последней строки (take)');
  assert.ok(/def self\.overlay_worker_loop/.test(overlayBlock), 'RGSS overlay: цикл воркера');
  assert.ok(/def self\.overlay_worker_start/.test(overlayBlock), 'RGSS overlay: запуск воркера');
  const thCount = (overlayBlock.match(/Thread\.new/g) || []).length;
  assert.strictEqual(thCount, 1, 'RGSS overlay: ровно один Thread.new на воркер (найдено ' + thCount + ')');
  const opBody = rubyMethod(rb, 'overlay_push');
  assert.ok(!/Thread\.new/.test(opBody), 'RGSS overlay_push: Thread.new на каждый вызов отсутствует');
  assert.ok(/overlay_pending_set|OVERLAY_PENDING/.test(opBody), 'RGSS overlay_push: пишет в ячейку последней строки');

  // (d) кэп CACHE <= 10000 (R-04).
  const capRb = num(/CACHE_MAX\s*=\s*(\d+)/, rb, 'RGSS CACHE_MAX');
  assert.ok(capRb <= 10000 && capRb >= 1000, 'RGSS кэп CACHE <= 10000 (сейчас ' + capRb + ')');
  assert.ok(/def self\.cache_set/.test(rb), 'RGSS: запись в кэш через cache_set');
  assert.ok(/CACHE_KEYS\.shift/.test(rb), 'RGSS: FIFO-вытеснение старых ключей (shift)');
  assert.ok(/cache_set\(text,\s*dst\)/.test(rb), 'RGSS translate пишет через cache_set');

  // (e) copy_last: Timeout.timeout(2) + require 'timeout' (R-05).
  assert.ok(/require\s+['"]timeout['"]/.test(rb), "RGSS: require 'timeout'");
  const cl = rubyMethod(rb, 'copy_last');
  assert.ok(/Timeout\.timeout\(2\)/.test(cl), 'RGSS copy_last: Timeout.timeout(2)');

  // Маркеры eval-моста и старых тестов не переименованы.
  assert.ok(/def self\.bridge_request/.test(rb), 'RGSS: bridge_request сохранён');
  assert.ok(/http\.open_timeout\s*=\s*2/.test(between(rb, 'def self.bridge_request', 'module OpenTranslatorEval', 'RGSS bridge_request')),
    'RGSS eval-мост: open_timeout 2 сохранён');
}

// ============================================================
// 3. Ren'Py (hooks/renpy/ot_hook.rpy)
// ============================================================
{
  // (a) ot_translate: 0.90 — только кэш/негативный TTL; HTTP в воркере (timeout=2).
  const tr = between(rpy, '    def ot_translate(text):', '    def ot_replace_text(', 'RenPy ot_translate');
  assert.ok(!/urlopen\(/.test(tr), "Ren'Py ot_translate: без синхронного urlopen (0.90 async)");
  assert.ok(/_ot_fail_until/.test(tr) && /_ot_translate_enqueue/.test(tr), "Ren'Py ot_translate: кэш/негативный TTL + очередь");
  assert.ok(!/_ot_cache\[text\]\s*=/.test(tr), "Ren'Py ot_translate: прямой записи в _ot_cache нет");
  const trHttp = between(rpy, '    def _ot_translate_http(text):', '    def _ot_translate_worker():', "Ren'Py _ot_translate_http");
  assert.ok(/urlopen\(req,\s*timeout=2\)/.test(trHttp), "Ren'Py _ot_translate_http: urlopen timeout=2");
  assert.ok(!/timeout=10/.test(trHttp), "Ren'Py _ot_translate_http: старого timeout=10 нет");
  const trW = between(rpy, '    def _ot_translate_worker():', '    def _ot_translate_worker_start():', "Ren'Py _ot_translate_worker");
  assert.ok(/_ot_cache_set\(text,\s*dst\)/.test(trW), "Ren'Py worker: запись через _ot_cache_set");
  const cd = num(/_OT_FAIL_COOLDOWN\s*=\s*([\d.]+)/, rpy, "Ren'Py cooldown");
  assert.ok(cd >= 3 && cd <= 5, "Ren'Py cooldown 3–5 с (сейчас " + cd + ")");

  // (b) _ot_ensure_bridge / selftest / mapper_load короче (P-03, P-04).
  const ping = between(rpy, '    def _ot_bridge_ping():', '    def _ot_ensure_bridge():', 'RenPy _ot_bridge_ping');
  assert.ok(/timeout=1\b/.test(ping), "Ren'Py _ot_bridge_ping: timeout=1");
  assert.ok(!/timeout=2\b/.test(ping), "Ren'Py _ot_bridge_ping: старого timeout=2 нет");
  const eb = between(rpy, '    def _ot_ensure_bridge():', '    try:\n        if not os.environ.get("OT_BRIDGE"):', 'RenPy _ot_ensure_bridge');
  const loopSec = num(/while\s+time\.time\(\)\s*-\s*_t0\s*<\s*([\d.]+)/, eb, "Ren'Py _ot_ensure_bridge цикл");
  assert.ok(loopSec >= 6 && loopSec <= 8, "Ren'Py _ot_ensure_bridge: цикл 6–8 с (сейчас " + loopSec + ")");
  assert.ok(!/<\s*20\b/.test(eb), "Ren'Py _ot_ensure_bridge: цикла 20 с нет");

  const st = between(rpy, '    def ot_selftest():', '    def ot_install():', "Ren'Py ot_selftest");
  assert.ok(/urlopen\(req,\s*timeout=2\)/.test(st), "Ren'Py ot_selftest: hello timeout=2");
  assert.ok(!/urlopen\(req,\s*timeout=5\)/.test(st), "Ren'Py ot_selftest: старого hello timeout=5 нет");

  const mlm = between(rpy, '    def ot_mapper_load():', '    def ot_copy_clipboard(', "Ren'Py ot_mapper_load");
  assert.ok(/urlopen\(req,\s*timeout=2\)/.test(mlm), "Ren'Py ot_mapper_load: timeout=2");
  assert.ok(!/timeout=5/.test(mlm), "Ren'Py ot_mapper_load: старого timeout=5 нет");

  // (c) ot_overlay_push: фоновый daemon-воркер + ячейка последней строки (P-02).
  const ovSection = between(rpy, '_ot_overlay_last = [None]', '    #  — читы', "Ren'Py overlay-воркер");
  assert.ok(/_ot_overlay_thread/.test(ovSection), "Ren'Py overlay: _ot_overlay_thread");
  assert.ok(/_ot_overlay_last/.test(ovSection), "Ren'Py overlay: ячейка последней строки _ot_overlay_last");
  assert.ok(/threading\.Thread\(target=_ot_overlay_worker\)/.test(ovSection), "Ren'Py overlay: один фоновый поток-воркер");
  assert.ok(/daemon\s*=\s*True/.test(ovSection), "Ren'Py overlay: daemon=True свойством (Py2.7 совместимо)");
  assert.ok(/def _ot_overlay_worker\(\)/.test(ovSection), "Ren'Py overlay: _ot_overlay_worker");
  assert.ok(/def _ot_overlay_send_sync\(/.test(ovSection), "Ren'Py overlay: _ot_overlay_send_sync");
  const op = between(rpy, '    def ot_overlay_push(text):', '    #  — читы', "Ren'Py ot_overlay_push");
  assert.ok(!/urlopen\(/.test(op), "Ren'Py ot_overlay_push: синхронного urlopen в горячем пути нет");
  assert.ok(/_ot_overlay_start\(\)/.test(op), "Ren'Py ot_overlay_push: обновляет ячейку/воркер");
  assert.ok(/_ot_overlay_send_sync\(text\)/.test(op), "Ren'Py ot_overlay_push: fallback на синхронную отправку");
  assert.ok(/ot_overlay_push\(what\)/.test(rpy), "Ren'Py _ot_say: вызов ot_overlay_push(what) сохранён");

  // (d) кэп _ot_cache <= 5000 (P-05).
  const capRpy = num(/_OT_CACHE_MAX\s*=\s*(\d+)/, rpy, "Ren'Py _OT_CACHE_MAX");
  assert.ok(capRpy <= 5000 && capRpy >= 1000, "Ren'Py кэп _ot_cache <= 5000 (сейчас " + capRpy + ')');
  assert.ok(/def _ot_cache_set\(/.test(rpy), "Ren'Py: запись в кэш через _ot_cache_set");
  assert.ok(/_ot_cache_order\.pop\(0\)/.test(rpy), "Ren'Py: FIFO-вытеснение старых ключей");

  // Py2.7-маркеры не сломаны.
  assert.ok(!/^\s*with urlopen\(/m.test(rpy), "Ren'Py: без `with urlopen(` (Py2.7)");
  assert.ok(/_t\.daemon = True/.test(rpy), "Ren'Py: daemon свойством (Py<3.10)");
  assert.ok(/io\.open\(/.test(rpy), "Ren'Py: io.open сохранён (Py2.7)");
}

// ============================================================
// 4. NW.js (hooks/nw/ot_hook.js)
// ============================================================
{
  // N-01 (0.90): автозапуск моста не блокирует страницу — setTimeout(0) +
  // async fetch-ping (AbortController 1200 мс), опрос до 6000 мс без execFileSync.
  const auto = between(nw, '// Автозапуск моста при прямом запуске', '// : шрифт и масштаб', 'NW автозапуск');
  assert.ok(!/execFileSync\s*\(/.test(auto), 'NW автозапуск: без execFileSync (не блокирует страницу)');
  assert.ok(/setTimeout\(function \(\) \{/.test(auto), 'NW автозапуск: отложенный setTimeout(0)');
  assert.ok(/AbortController/.test(auto) && /1200/.test(auto), 'NW автозапуск: async ping с тайм-аутом 1200');
  assert.ok(/\/api\/hook\/ping/.test(auto), 'NW автозапуск: ping /api/hook/ping');
  const loopMs = num(/Date\.now\(\)\s*-\s*t0\s*>=\s*(\d+)/, auto, 'NW автозапуск цикл');
  assert.ok(loopMs >= 6000 && loopMs <= 8000, 'NW автозапуск: цикл 6000–8000 мс (сейчас ' + loopMs + ')');
  assert.ok(!/4000\b/.test(auto) && !/20000\b/.test(auto), 'NW автозапуск: старых 4000/20000 нет');
  assert.ok(/cpM\.spawn/.test(auto), 'NW автозапуск: spawn сервера');

  // N-02: fetch перевода с AbortController ~15 с и очисткой pending.
  const tr = between(nw, 'function tr(text) {', '// Текстовый узел:', 'NW tr');
  assert.ok(/AbortController/.test(tr), 'NW tr: feature-detect AbortController');
  assert.ok(/typeof AbortController === 'function'/.test(tr), 'NW tr: проверка наличия AbortController');
  assert.ok(/15000/.test(tr), 'NW tr: тайм-аут ~15 с (15000 мс)');
  assert.ok(/ctrl\.abort\(\)/.test(tr), 'NW tr: abort по тайм-ауту');
  assert.ok(/delete pending\[text\]/.test(tr), 'NW tr: pending[text] удаляется при тайм-ауте/ошибке');
  assert.ok(/!j\.error/.test(tr), 'NW tr: ошибка движка не кэшируется');
  assert.ok(/clearTrTimer/.test(tr), 'NW tr: таймер очищается после ответа');
}

console.log('perf-hooks-087.test.js: ok');
