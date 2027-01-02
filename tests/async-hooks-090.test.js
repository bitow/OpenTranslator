'use strict';
// ============================================================
// 0.90 — асинхронный перевод в хуках (без блокировки игрового потока),
// токен/nonce/версия 0.90 на всех запросах к мосту.
// Статические проверки + VM-поведение (MV и NW.js).
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

const mv = read('hooks/mv/ot_hook.js');
const rgss = read('hooks/rgss/ot_hook.rb');
const rpy = read('hooks/renpy/ot_hook.rpy');
const nw = read('hooks/nw/ot_hook.js');
const core = read('hooks/unity/OtHookCore.cs');
const il2cpp = read('hooks/unity/il2cpp/OtHook.cs');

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

// --- синтаксис JS-хуков ---------------------------------------------
assert.doesNotThrow(() => new vm.Script(mv, { filename: 'hooks/mv/ot_hook.js' }), 'MV-хук: JS-синтаксис');
assert.doesNotThrow(() => new vm.Script(nw, { filename: 'hooks/nw/ot_hook.js' }), 'NW-хук: JS-синтаксис');

// ============================================================
// 1. MV/MZ (hooks/mv/ot_hook.js)
// ============================================================
{
  // Нет синхронного XHR во всём хуке (F-02/F-07).
  assert.ok(!/\.open\([^)]*,\s*false\s*\)/.test(mv), 'MV: синхронного XHR нет');
  assert.ok(!/execFileSync\s*\([^)]*xml/i.test(mv), 'MV: нет sync-XHR-фолбэка');

  const st = between(mv, 'function syncTranslate(text)', 'function otApplyTranslation(', 'MV syncTranslate');
  assert.ok(!/XMLHttpRequest/.test(st), 'MV syncTranslate: без XMLHttpRequest');
  assert.ok(!/\bfetch\s*\(/.test(st), 'MV syncTranslate: без прямого fetch');
  assert.ok(/trEnqueue\(text,\s*true\)/.test(st), 'MV syncTranslate: промах → фоновая очередь (приоритет)');
  assert.ok(/failUntilActive\(text\)/.test(st), 'MV syncTranslate: негативный TTL');

  assert.ok(/var TR_POOL\s*=\s*[4-6]\b/.test(mv), 'MV: пул fetch ≤ 4–6');
  assert.ok(/var TR_TIMEOUT\s*=\s*(1[0-5]\d{3})\b/.test(mv), 'MV: тайм-аут 10–15 с');
  assert.ok(/var FAIL_TTL\s*=\s*(2[0-9]{3}|3[0-9]{3}|3000)\b/.test(mv), 'MV: негативный TTL 2–3 с');
  assert.ok(/typeof AbortController === 'function'/.test(mv), 'MV: feature-detect AbortController');
  assert.ok(/ctrl\.abort\(\)/.test(mv), 'MV: abort по тайм-ауту');
  assert.ok(/trQueued\[text\]/.test(mv) && /pendingTr\[text\]/.test(mv), 'MV: дедуп очереди (trQueued/pendingTr)');
  assert.ok(/function trPump/.test(mv) && /function trStart/.test(mv), 'MV: пул воркеров (trPump/trStart)');
  assert.ok(/delete pendingTr\[text\]/.test(mv), 'MV: pendingTr чистится при успехе/ошибке');
  assert.ok(/delete uiPending\[text\]/.test(mv) && /delete uiSeen\[text\]/.test(mv), 'MV: uiPending/uiSeen чистятся');
  assert.ok(/if \(!j \|\| j\.error \|\| !j\.translated\) \{ fail\(\); return; \}/.test(mv),
    'MV: ошибка движка не кэшируется (→ негативный TTL)');
  assert.ok(/overlayGen/.test(mv) && /overlayReqGen/.test(mv), 'MV: поколение/seq оверлея (F-13)');

  const cmd = between(mv, 'function commandTick()', 'function xhrGetJson(', 'MV commandTick');
  assert.ok(!/\.open\([^)]*,\s*false\s*\)/.test(cmd), 'MV commandTick: без sync XHR');
  assert.ok(/cmdBusy/.test(cmd) && /\bfetch\s*\(/.test(cmd), 'MV commandTick: async fetch + busy-guard');
  const ml = between(mv, 'function mapperLoad()', 'function mapperModsOf(', 'MV mapperLoad');
  assert.ok(/mapperBusy/.test(ml) && /\bfetch\s*\(/.test(ml), 'MV mapperLoad: async fetch + busy-guard');
  assert.ok(!/\.open\([^)]*,\s*false\s*\)/.test(ml), 'MV mapperLoad: без sync XHR');
  const hl = between(mv, 'function hello()', 'function wrapWhenReady()', 'MV hello');
  assert.ok(/bridgePostAsync\('\/api\/hook\/hello'/.test(hl), 'MV hello: async fetch');
  assert.ok(/version:\s*'0\.93'/.test(hl), "MV hello: info.version = '0.93'");

  // Заголовки: X-OT-Hook/X-OT-Ts/X-OT-Nonce во всех запросах к мосту.
  assert.ok(/X-OT-Ts/.test(mv) && /X-OT-Nonce/.test(mv) && /X-OT-Hook/.test(mv), 'MV: X-OT-* заголовки');
  const hh = between(mv, 'function hookHeaders(base)', '// =====', 'MV hookHeaders');
  assert.ok(/X-OT-Ts/.test(hh) && /X-OT-Nonce/.test(hh) && /X-OT-Hook/.test(hh), 'MV hookHeaders: Ts/Nonce/Hook');
  assert.ok(/crypto\.randomBytes\(16\)/.test(mv) && /hex/.test(mv), 'MV: nonce — случайный hex ≥16');
}

// ============================================================
// 2. RGSS (hooks/rgss/ot_hook.rb)
// ============================================================
{
  const hh = between(rgss, 'def self.hook_headers(h)', 'def self.log', 'RGSS hook_headers');
  assert.ok(/X-OT-Hook/.test(hh) && /X-OT-Ts/.test(hh) && /X-OT-Nonce/.test(hh), 'RGSS hook_headers: Hook/Ts/Nonce');
  assert.ok(/def self\.ot_nonce/.test(rgss), 'RGSS: ot_nonce');
  assert.ok(/32\.times/.test(rgss), 'RGSS: nonce 32 hex-символа');

  const tr = rubyMethod(rgss, 'translate');
  assert.ok(!/Net::HTTP/.test(tr), 'RGSS translate: без Net::HTTP (главный поток)');
  assert.ok(/enqueue_translate/.test(tr) && /fail_active\?/.test(tr), 'RGSS translate: кэш/негативный TTL + очередь');
  assert.ok(!/Thread\.new/.test(tr), 'RGSS translate: без Thread.new на вызов');
  const th = rubyMethod(rgss, 'translate_http');
  assert.ok(/http\.open_timeout\s*=\s*1\b/.test(th) && /http\.read_timeout\s*=\s*2\b/.test(th), 'RGSS worker HTTP: open 1 / read 2');
  assert.ok(/hook_headers\(/.test(th), 'RGSS translate_http: заголовки через hook_headers');
  const wl = rubyMethod(rgss, 'translate_worker_loop');
  assert.ok(/INFLIGHT\[text\]/.test(wl), 'RGSS worker: dedupe INFLIGHT');
  assert.ok(/FAIL_UNTIL\[text\]\s*=\s*Time\.now\.to_f\s*\+\s*FAIL_TTL/.test(wl), 'RGSS worker: ошибка → FAIL_UNTIL');
  assert.ok(/cache_set\(text,\s*dst\)/.test(wl), 'RGSS worker: успех → cache_set');
  assert.ok(/FAIL_TTL\s*=\s*[23](\.\d+)?/.test(rgss), 'RGSS: FAIL_TTL 2–3 с');
  assert.ok(/translate_worker_start/.test(rgss) && /Thread\.new \{ translate_worker_loop \}/.test(rgss),
    'RGSS: один фоновый воркер-поток');
  assert.ok(/def self\.enqueue_translate/.test(rgss), 'RGSS: enqueue_translate');
  assert.ok(/Mutex\.new/.test(rgss), 'RGSS: Mutex для очереди');
  // draw_item — только кэш.
  const ca = rubyMethod(rgss, 'tr_command_at');
  assert.ok(/CACHE\[v\]/.test(ca) && !/\btr\(/.test(ca) && !/Net::HTTP/.test(ca), 'RGSS draw_item: только CACHE');
  // Главный поток применяет готовый перевод в update/refresh.
  assert.ok(/def self\.ot_apply_ready/.test(rgss) && /OpenTranslatorBridge::DONE\.empty\?/.test(rgss), 'RGSS: ot_apply_ready');
  assert.ok(/__ot_patched_wm_update/.test(rgss) && /__ot_patched_wc_update/.test(rgss), 'RGSS: обёртки update');
  assert.ok(/obj\.send\(:refresh\)/.test(rgss), 'RGSS: refresh окна один раз');
  // hello: version 0.90 (payload + info), без ручных X-OT-Hook.
  const hello = rubyMethod(rgss, 'hello');
  assert.ok(/'version' => '0\.93'/.test(hello), "RGSS hello: version '0.93' в payload");
  assert.ok(/'version' => '0\.93' \}/.test(hello), "RGSS hello: info.version = '0.93'");
  assert.ok(/hook_headers\(/.test(hello), 'RGSS hello: hook_headers');
  assert.ok(/hook_headers\(/.test(rubyMethod(rgss, 'mapper_load')), 'RGSS mapper_load: hook_headers');
  assert.ok(/hook_headers\(/.test(between(rgss, 'def self.overlay_worker_loop', 'def self.overlay_worker_start', 'RGSS overlay worker')),
    'RGSS overlay worker: hook_headers');
  assert.ok(/OVERLAY_PENDING_SEQ/.test(rgss) && /OVERLAY_SENT_SEQ/.test(rgss), 'RGSS overlay: seq-ячейка воркера');
  assert.ok(/FAIL_UNTIL/.test(rgss), 'RGSS: FAIL_UNTIL');
}

// ============================================================
// 3. Ren'Py (hooks/renpy/ot_hook.rpy)
// ============================================================
{
  const hdrs = rpy.slice(rpy.indexOf('def ot_hook_headers(base=None):'), rpy.indexOf('    # Прямой запуск (ярлык'));
  assert.ok(/X-OT-Hook/.test(hdrs) && /X-OT-Ts/.test(hdrs) && /X-OT-Nonce/.test(hdrs), "Ren'Py ot_hook_headers: Hook/Ts/Nonce");
  assert.ok(/getrandbits\(128\)|urandom/.test(hdrs), "Ren'Py: случайный nonce");

  const tr = between(rpy, '    def ot_translate(text):', '    def ot_replace_text(', "Ren'Py ot_translate");
  assert.ok(!/urlopen/.test(tr), "Ren'Py ot_translate: без urlopen (главный путь)");
  assert.ok(/_ot_cache\.get\(text\)/.test(tr), "Ren'Py ot_translate: только чтение _ot_cache");
  assert.ok(/_ot_fail_until\.get\(text/.test(tr), "Ren'Py ot_translate: негативный TTL _ot_fail_until");
  assert.ok(/_ot_translate_enqueue\(text\)/.test(tr), "Ren'Py ot_translate: промах → очередь");
  const th = between(rpy, '    def _ot_translate_http(text):', '    def _ot_translate_worker():', "Ren'Py _ot_translate_http");
  assert.ok(/urlopen\(req,\s*timeout=2\)/.test(th) && !/\bwith urlopen\(/.test(th), "Ren'Py worker: urlopen timeout=2 без with");
  const wl = between(rpy, '    def _ot_translate_worker():', '    def _ot_translate_worker_start():', "Ren'Py _ot_translate_worker");
  assert.ok(/_ot_tr_inflight\.pop\(text/.test(wl), "Ren'Py worker: dedupe _ot_tr_inflight");
  assert.ok(/_ot_cache_set\(text,\s*dst\)/.test(wl), "Ren'Py worker: успех → _ot_cache_set");
  assert.ok(/_ot_fail_until\[text\]\s*=\s*time\.time\(\)\s*\+\s*_OT_FAIL_COOLDOWN/.test(wl), "Ren'Py worker: ошибка → fail_until");
  const st = between(rpy, '    def _ot_translate_worker_start():', '    def _ot_translate_enqueue(text):', "Ren'Py worker_start");
  assert.ok(/th\.daemon = True/.test(st), "Ren'Py worker: daemon-поток (Py2.7)");
  assert.ok(/_OT_FAIL_COOLDOWN\s*=\s*4\.0/.test(rpy), "Ren'Py: cooldown 4 с");
  assert.ok(/def ot_replace_text\(/.test(rpy) && /_ot_rcfg\.replace_text\s*=\s*ot_replace_text/.test(rpy),
    "Ren'Py: config.replace_text = чтение кэша");
  assert.ok(/def ot_translate_live_tick\(/.test(rpy), "Ren'Py: periodic-callback тик");
  assert.ok(/restart_interaction\(\)/.test(rpy), "Ren'Py: restart_interaction из главного потока");
  assert.ok(/periodic_callbacks\.append\(ot_translate_live_tick\)/.test(rpy), "Ren'Py: periodic_callbacks");
  const rt = between(rpy, '    def ot_replace_text(text):', '    def ot_translate_live_tick():', "Ren'Py ot_replace_text");
  assert.ok(!/urlopen/.test(rt) && !/ot_bridge_call/.test(rt), "Ren'Py replace_text: только кэш (без сети)");
  // Меню — кэш+очередь (без прямого urlopen).
  const menu = between(rpy, '    def ot_translate_menu_items(items):', '    # ============================================================\n    #  — маппер', "Ren'Py menu");
  assert.ok(/ot_translate\(it\[0\]\)/.test(menu) && !/urlopen/.test(menu), "Ren'Py меню: через ot_translate (кэш+очередь)");
  assert.ok(/def ot_install_menu/.test(rpy) && /ot_translate_menu_items/.test(rpy), "Ren'Py: обёртка меню сохранена");
  // hello version 0.93.
  const hello = between(rpy, '    def ot_selftest():', '    def ot_install():', "Ren'Py selftest");
  assert.ok(/"version": "0\.93"/.test(hello), "Ren'Py hello: version '0.93'");
  assert.ok(/"exe": OT_GAME_EXE, "version": "0\.93", "info": info/.test(hello), "Ren'Py hello: version в payload");
  assert.ok(!/\bf"/.test(rpy), "Ren'Py: без f-строк (Py2.7)");
}

// ============================================================
// 4. NW.js (hooks/nw/ot_hook.js)
// ============================================================
{
  assert.ok(/var CACHE_MAX\s*=\s*5000/.test(nw), 'NW: кэп кэша 5000');
  assert.ok(/function cacheSet\(/.test(nw) && /cacheKeys\.shift\(\)/.test(nw), 'NW: FIFO-кэш');
  assert.ok(/var TR_POOL_MAX\s*=\s*[4-6]\b/.test(nw), 'NW: пул fetch ≤ 4–6');
  assert.ok(/trQueued\[text\]/.test(nw) && /nwTrPump/.test(nw), 'NW: очередь/дедуп пула');
  assert.ok(/15000/.test(nw) && /AbortController/.test(nw), 'NW: тайм-аут 15 с + AbortController');
  assert.ok(/failUntil\[text\]/.test(nw), 'NW: негативный TTL ошибок');
  assert.ok(/X-OT-Ts/.test(nw) && /X-OT-Nonce/.test(nw) && /X-OT-Hook/.test(nw), 'NW: X-OT-* заголовки');
  const auto = between(nw, '// Автозапуск моста при прямом запуске', '// : шрифт и масштаб', 'NW автозапуск');
  assert.ok(!/execFileSync\s*\(/.test(auto), 'NW: старт моста без execFileSync');
  assert.ok(/setTimeout\(function \(\) \{/.test(auto), 'NW: отложенный старт моста');
  assert.ok(/\/api\/hook\/ping\?version=0\.93/.test(auto), 'NW: ping с version=0.93');
  const start = between(nw, 'function start() {', 'if (document.readyState', 'NW start');
  assert.ok(/version:\s*'0\.93'/.test(start), "NW hello: version '0.93'");
  assert.ok(/nwHookHeaders\(/.test(start), 'NW hello: nwHookHeaders');
}

// ============================================================
// 5. Unity Mono (hooks/unity/OtHookCore.cs)
// ============================================================
{
  assert.ok(/JsonStr\(js, "bridge"\)/.test(core) && /JsonStr\(js, "hookToken"\)/.test(core),
    'Unity Mono: bridge/hookToken из ot_hook_config.json');
  assert.ok(/_cfgBridge/.test(core) && /_cfgToken/.test(core), 'Unity Mono: кэш конфига');
  assert.ok(/BridgeBase\(\)/.test(core) && /_cfgBridge/.test(core.slice(core.indexOf('private static string BridgeBase()'))),
    'Unity Mono: BridgeBase учитывает конфиг');
  assert.ok(/X-OT-Hook/.test(core) && /X-OT-Ts/.test(core) && /X-OT-Nonce/.test(core), 'Unity Mono: X-OT-* заголовки');
  assert.ok(/AddHookHeaders\(req, true\)/.test(core) && /AddHookHeaders\(req, false\)/.test(core), 'Unity Mono: заголовки в HttpPost/HttpGet');
  assert.ok(/HookVersion = "0\.93"/.test(core), 'Unity Mono: HookVersion 0.93');
  assert.ok(/HookVersion/.test(core.slice(core.indexOf('private static void SendHello()'), core.indexOf('private static string HttpPost('))),
    'Unity Mono: hello version 0.93');

  const setter = between(core, 'private static void OnSetText(', 'private static bool IsRussian(', 'Unity Mono OnSetText');
  assert.ok(!/HttpPost\(/.test(setter), 'Unity Mono OnSetText: без HTTP');
  assert.ok(!/\bTranslate\(/.test(setter), 'Unity Mono OnSetText: без синхронного Translate');
  assert.ok(/TryGetCached\(value/.test(setter) && /RequestTranslate\(value, __instance\)/.test(setter),
    'Unity Mono OnSetText: только кэш + RequestTranslate');
  const req = between(core, 'private static void RequestTranslate(', 'private static void TranslateWorkerLoop(', 'Unity Mono RequestTranslate');
  assert.ok(/_trInflight\.Contains\(text\)/.test(req), 'Unity Mono: dedupe _trInflight');
  assert.ok(/_failUntil\.TryGetValue\(text/.test(req), 'Unity Mono: негативный TTL в очереди');
  assert.ok(/Thread th = new Thread\(TranslateWorkerLoop\)/.test(req), 'Unity Mono: 1 фоновый Thread');
  assert.ok(/Monitor\.PulseAll/.test(req), 'Unity Mono: Monitor-очередь');
  const wl = between(core, 'private static void TranslateWorkerLoop()', 'private static void CachePutLocked(', 'Unity Mono worker');
  assert.ok(/HttpPost\([^;]+TrTimeoutMs\)/.test(wl), 'Unity Mono worker: HttpPost с тайм-аутом 2000');
  assert.ok(/TrTimeoutMs\s*=\s*2000/.test(core), 'Unity Mono: timeout 2000');
  assert.ok(/FailTtlSec\s*=\s*5(\.0)?/.test(core), 'Unity Mono: TTL ошибки 5 с');
  assert.ok(/_failUntil\[text\]\s*=\s*DateTime\.UtcNow\.AddSeconds\(FailTtlSec\)/.test(wl), 'Unity Mono: ошибка → TTL (оригинал не в кэш)');
  assert.ok(/CachePutLocked\(text, dst\)/.test(wl), 'Unity Mono: успех → кэш');
  assert.ok(/ApplyReadyTranslations\(\)/.test(core), 'Unity Mono: применение в Tick');
  const tick = between(core, 'public static void Tick(float dt)', 'private static void SweepTexts()', 'Unity Mono Tick');
  assert.ok(/ApplyReadyTranslations\(\)/.test(tick), 'Unity Mono Tick: применяет готовые переводы');
  const sweep = between(core, 'private static void SweepTexts()', 'private static bool PatchStep()', 'Unity Mono SweepTexts');
  assert.ok(!/HttpPost\(/.test(sweep) && /RequestTranslate\(cur, o\)/.test(sweep), 'Unity Mono SweepTexts: без HTTP, только очередь');
  assert.ok(/limit > 500/.test(sweep), 'Unity Mono SweepTexts: лимит объектов за проход');
  assert.ok(!/SetValue\(o, cur, null\)/.test(sweep), 'Unity Mono SweepTexts: не вызывает сеттер для промаха');
  assert.ok(/ApplyReadyTranslations[\s\S]*?WeakReference|WeakReference/.test(core), 'Unity Mono: weak-ссылки применения');
}

// ============================================================
// 6. Unity IL2CPP (hooks/unity/il2cpp/OtHook.cs)
// ============================================================
{
  assert.ok(/JsonStr\(js, "bridge"\)/.test(il2cpp) && /JsonStr\(js, "hookToken"\)/.test(il2cpp),
    'IL2CPP: bridge/hookToken из ot_hook_config.json');
  assert.ok(/X-OT-Hook/.test(il2cpp) && /X-OT-Ts/.test(il2cpp) && /X-OT-Nonce/.test(il2cpp), 'IL2CPP: X-OT-* заголовки');
  assert.ok(/AddHookHeaders\(req, true\)/.test(il2cpp) && /AddHookHeaders\(req, false\)/.test(il2cpp), 'IL2CPP: заголовки в HttpPost/HttpGet');
  assert.ok(/HookProtocolVersion = "0\.93"/.test(il2cpp), 'IL2CPP: HookProtocolVersion 0.93');
  assert.ok(/HookProtocolVersion/.test(il2cpp.slice(il2cpp.indexOf('private void SendHello()'), il2cpp.indexOf('private static string HttpPost('))),
    'IL2CPP: hello version 0.93');
  const setter = between(il2cpp, 'private static bool OnSetText(', 'private static bool IsRussian(', 'IL2CPP OnSetText');
  assert.ok(!/HttpPost\(/.test(setter), 'IL2CPP OnSetText: без HTTP');
  assert.ok(!/\bTranslate\(/.test(setter), 'IL2CPP OnSetText: без синхронного Translate');
  assert.ok(/TryGetCached\(value/.test(setter) && /RequestTranslate\(value, __instance\)/.test(setter),
    'IL2CPP OnSetText: только кэш + RequestTranslate');
  const req = between(il2cpp, 'private static void RequestTranslate(', 'private static void TranslateWorkerLoop(', 'IL2CPP RequestTranslate');
  assert.ok(/_trInflight\.Contains\(text\)/.test(req), 'IL2CPP: dedupe _trInflight');
  assert.ok(/_failUntil\.TryGetValue\(text/.test(req), 'IL2CPP: негативный TTL');
  assert.ok(/Thread th = new Thread\(TranslateWorkerLoop\)/.test(req), 'IL2CPP: 1 фоновый Thread');
  assert.ok(/Monitor\.PulseAll/.test(req), 'IL2CPP: Monitor-очередь');
  const wl = between(il2cpp, 'private static void TranslateWorkerLoop()', 'private static void CachePutLocked(', 'IL2CPP worker');
  assert.ok(/HttpPost\([^;]+TrTimeoutMs\)/.test(wl), 'IL2CPP worker: HttpPost 2000');
  assert.ok(/TrTimeoutMs\s*=\s*2000/.test(il2cpp), 'IL2CPP: timeout 2000');
  assert.ok(/FailTtlSec\s*=\s*5(\.0)?/.test(il2cpp), 'IL2CPP: TTL ошибки 5 с');
  assert.ok(/_failUntil\[text\]\s*=\s*DateTime\.UtcNow\.AddSeconds\(FailTtlSec\)/.test(wl), 'IL2CPP: ошибка → TTL');
  assert.ok(/ApplyReadyTranslations\(\)/.test(il2cpp), 'IL2CPP: применение в OnUpdate');
  const upd = between(il2cpp, 'public override void OnUpdate()', 'private static void FontPollLoop()', 'IL2CPP OnUpdate');
  assert.ok(/ApplyReadyTranslations\(\)/.test(upd), 'IL2CPP OnUpdate: применяет переводы');
  assert.ok(/Version\(\).*0\.93|"0\.93"/.test(il2cpp), 'IL2CPP: версия сборки MelonInfo 0.93 (пересобрана)');
}

// ============================================================
// 7. VM-поведение MV: пул, дедуп, негативный TTL, drawText без XHR
// ============================================================
(async () => {
  const tick = () => new Promise((r) => setTimeout(r, 10));
  {
    const fetchLog = []; // {url, body}
    const pending = {}; // text -> [{resolve}]
    let xhrCount = 0;
    function fetchMock(url, opts) {
      const u = String(url || '');
      let body = {};
      try { body = JSON.parse((opts && opts.body) || '{}'); } catch (e) { body = {}; }
      if (u.indexOf('/api/game/translate') >= 0) {
        const text = String(body.text == null ? '' : body.text);
        fetchLog.push(text);
        return new Promise(function (resolveFetch) {
          if (!pending[text]) pending[text] = [];
          pending[text].push(resolveFetch);
        });
      }
      return Promise.resolve({ json: function () { return Promise.resolve({}); } });
    }
    function resolveText(text, payload) {
      const q = pending[text] || [];
      const fn = q.shift();
      assert.ok(fn, 'MV VM: нет отложенного запроса для ' + JSON.stringify(text));
      fn({ json: function () { return Promise.resolve(payload); } });
    }
    function Game_Message() { this._texts = []; this._choices = []; }
    Game_Message.prototype.add = function (t) { this._texts.push(t); };
    Game_Message.prototype.allText = function () { return this._texts.join('\n'); };
    function Bitmap() { }
    Bitmap.prototype.initialize = function () {};
    Bitmap.prototype.drawText = function (t) { this._last = t; };
    const gm = new Game_Message();
    const intervals = [];
    const logs = [];
    const sandbox = {
      Game_Message: Game_Message,
      $gameMessage: gm,
      location: { href: 'file:///g/www/index.html', search: '', pathname: '/www/index.html' },
      navigator: {},
      history: { replaceState: function () {} },
      document: { title: 't', addEventListener: function () {} },
      XMLHttpRequest: function () { xhrCount++; throw new Error('sync/любой XHR запрещён в переводе'); },
      setInterval: function (fn, ms) { intervals.push({ fn: fn, ms: ms }); return intervals.length; },
      clearInterval: function () {},
      setTimeout: function () { return 0; },
      clearTimeout: function () {},
      console: { log: function () {} },
      fetch: fetchMock,
      require: function (name) {
        if (name === 'process') return { env: { OT_GAME_EXE: 'C:\\g\\Game.exe', OT_NODE_EXE: process.execPath, OT_FONT_SCALE: '100' } };
        if (name === 'fs') {
          return { readFileSync: function () { throw new Error('нет файла'); }, appendFileSync: function (p, s) { logs.push(String(s)); }, existsSync: function () { return false; } };
        }
        if (name === 'child_process') return { execFileSync: function () { return ''; } };
        return require(name);
      }
    };
    sandbox.window = sandbox;
    sandbox.Bitmap = Bitmap;
    vm.createContext(sandbox);
    vm.runInContext(mv, sandbox, { filename: 'ot_hook.js' });
    await tick(); // hello probe и стартовые fetch
    // hello-пробу переводим и освобождаем слот пула.
    if (pending['こんにちは'] && pending['こんにちは'].length) resolveText('こんにちは', { translated: 'Hello' });
    await tick();
    assert.strictEqual(xhrCount, 0, 'MV VM: ни одного XMLHttpRequest при переводе');

    // a) drawText: промах → оригинал в кадр, один фоновый запрос (без дублей).
    const bmp = new Bitmap();
    bmp.drawText('新規テキスト', 0, 0);
    assert.strictEqual(bmp._last, '新規テキスト', 'MV VM drawText: на промахе рисуется оригинал');
    bmp.drawText('新規テキスト', 0, 0);
    bmp.drawText('新規テキスト', 0, 0);
    await tick();
    const beforeCount = fetchLog.filter((t) => t === '新規テキスト').length;
    assert.strictEqual(beforeCount, 1, 'MV VM: дедуп запроса одной строки (pendingTr/trQueued)');
    assert.strictEqual(xhrCount, 0, 'MV VM drawText: без XHR (0.90)');
    resolveText('新規テキスト', { translated: 'Новый текст' });
    await tick();
    bmp.drawText('新規テキスト', 0, 0);
    assert.strictEqual(bmp._last, 'Новый текст', 'MV VM drawText: кэш-хит после прихода перевода');

    // b) Пул ≤ 4: 8 строк одновременно → стартует не больше 4 fetch.
    const batch = ['文字A', '文字B', '文字C', '文字D', '文字E', '文字F', '文字G', '文字H'];
    for (const t of batch) gm.add(t);
    // дедуп: повторный add той же строки не плодит запрос
    gm.add('文字A');
    await tick();
    const started = batch.filter((t) => (pending[t] || []).length > 0 || fetchLog.indexOf(t) >= 0).length;
    assert.strictEqual(started, 4, 'MV VM: пул запускает не более 4 параллельных fetch (стартовало ' + started + ')');
    // Освобождаем один слот → стартует следующая строка из очереди.
    resolveText('文字A', { translated: 'Текст A' });
    await tick();
    const started2 = batch.filter((t) => (pending[t] || []).length > 0 || fetchLog.indexOf(t) >= 0).length;
    assert.strictEqual(started2, 5, 'MV VM: после освобождения слота стартует следующая строка (' + started2 + ')');
    // Ошибка движка: не кэшируется, ставится негативный TTL.
    resolveText('文字B', { error: 'boom' });
    await tick();
    const cntB = fetchLog.filter((t) => t === '文字B').length;
    gm.add('文字B');
    await tick();
    assert.strictEqual(fetchLog.filter((t) => t === '文字B').length, cntB, 'MV VM: после ошибки повтор в пределах TTL не шлётся');
    // Остальные резолвим, чтобы не оставлять висящих промисов.
    for (const t of batch) {
      const q = pending[t] || [];
      while (q.length) resolveText(t, { translated: 'RU:' + t });
    }
    await tick();
  }

  // ============================================================
  // 8. VM-поведение NW.js: пул ≤ 4, дедуп, ошибка не кэшируется навсегда
  // ============================================================
  {
    const nwPending = {};
    const nwFetch = [];
    let active = 0, maxActive = 0;
    function nwFetchMock(url, opts) {
      const u = String(url || '');
      let body = {};
      try { body = JSON.parse((opts && opts.body) || '{}'); } catch (e) { body = {}; }
      if (u.indexOf('/api/game/translate') >= 0) {
        const text = String(body.text || '');
        nwFetch.push(text);
        active++;
        if (active > maxActive) maxActive = active;
        return new Promise(function (resolve) {
          if (!nwPending[text]) nwPending[text] = [];
          nwPending[text].push(function (payload) {
            active--;
            resolve({ json: function () { return Promise.resolve(payload); } });
          });
        });
      }
      return Promise.resolve({ json: function () { return Promise.resolve({}); } });
    }
    const doc = {
      readyState: 'complete',
      body: { nodeType: 1, tagName: 'BODY', style: {}, childNodes: [], getAttribute: function () { return null; }, setAttribute: function () {} },
      documentElement: { nodeType: 1, tagName: 'HTML', style: {} },
      head: { nodeType: 1, tagName: 'HEAD', childNodes: [], appendChild: function () {} },
      createElement: function () { return { nodeType: 1, style: {}, getAttribute: function () { return null; }, setAttribute: function () {}, childNodes: [] }; },
      getElementById: function () { return null; },
      addEventListener: function () {}
    };
    function MutationObserverStub() { this.observe = function () {}; }
    const sb = {
      document: doc,
      location: { href: 'file:///g/index.html' },
      navigator: {},
      history: { replaceState: function () {} },
      fetch: nwFetchMock,
      setTimeout: function () { return 0; },
      setInterval: function () { return 0; },
      clearInterval: function () {},
      MutationObserver: MutationObserverStub,
      console: { log: function () {} },
      require: function (name) {
        if (name === 'process') return { env: { OT_GAME_EXE: 'C:\\g\\Game.exe' } };
        if (name === 'fs') return { readFileSync: function () { return ''; }, existsSync: function () { return false; }, appendFileSync: function () {} };
        if (name === 'child_process') return { spawn: function () {}, execFileSync: function () { return ''; } };
        return {};
      }
    };
    sb.window = sb;
    vm.createContext(sb);
    vm.runInContext(nw, sb, { filename: 'ot_hook.js' });
    await tick();
    const tr = sb.__otDebug && sb.__otDebug.tr;
    assert.ok(typeof tr === 'function', 'NW VM: __otDebug.tr доступен');
    const words = ['語A', '語B', '語C', '語D', '語E', '語F', '語G', '語H'];
    const proms = [];
    for (const w of words) proms.push(tr(w));
    proms.push(tr('語A')); // дубль
    await tick();
    assert.strictEqual(maxActive <= 4, true, 'NW VM: параллельных fetch <= 4 (max ' + maxActive + ')');
    assert.strictEqual(nwFetch.filter((t) => t === '語A').length, 1, 'NW VM: дедуп повторного tr()');
    // Ошибка: резолвим ошибкой → tr возвращает оригинал, строку можно повторить после TTL (не в кэше).
    nwPending['語A'].shift()({ error: 'x' });
    await tick();
    assert.ok(!sb.__otDebug.cache['語A'], 'NW VM: ошибка не попала в кэш');
    // Резолвим остальные успешно.
    for (const w of words.slice(1)) {
      while ((nwPending[w] || []).length) nwPending[w].shift()({ translated: 'RU:' + w });
      await tick();
    }
    await tick();
    assert.strictEqual(sb.__otDebug.cache['語B'], 'RU:語B', 'NW VM: успешный перевод в кэше');
  }

  console.log('async-hooks-090.test.js: ok');
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
