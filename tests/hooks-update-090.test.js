'use strict';
// ============================================================
// 0.90: безопасные бэкапы хуков, ротация при обновлении игры, манифест
// ot_hook_manifest.json, безопасный uninstall/removeHooks (dryRun), hookToken.
// Фикстуры — временные папки-игры (MV/NW/RGSS/Unity), без сети.
// ============================================================
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const launch = require('../server/launch');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-hooks090-'));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const put = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); };
const read = (p) => fs.readFileSync(p, 'utf8');
const hasFile = (dir, re) => fs.readdirSync(dir).some(f => re.test(f));

// Секрет хука в рабочем data/ (hookRuntimeInfo читает его из repo/data).
let secretCreated = false;
let dataDirCreated = false;
const secretFile = path.join(ROOT, 'data', 'hook-secret');
const dataDir = path.dirname(secretFile);
if (!fs.existsSync(secretFile)) {
  if (!fs.existsSync(dataDir)) dataDirCreated = true;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  secretCreated = true;
}

try {
  // ---------- Фикстура OpenTranslator: хуки/рантайм ----------
  const OT = path.join(tmp, 'ot');
  put(path.join(OT, 'hooks', 'mv', 'ot_hook.js'), '// mv hook 0.90\n');
  put(path.join(OT, 'hooks', 'nw', 'ot_hook.js'), '// nw hook 0.90\n');
  put(path.join(OT, 'hooks', 'rgss', 'ot_hook.rb'), '# rgss hook 0.90\n');
  put(path.join(OT, 'hooks', 'unity', 'doorstop_config.ini'),
    '[General]\nenabled = true\ntarget_assembly = BepInEx\\core\\BepInEx.Preloader.dll\n');
  put(path.join(OT, 'hooks', 'unity', 'Plugin.cs'), '// plugin source\n');
  for (const f of ['BepInEx.dll', 'BepInEx.Preloader.dll', '0Harmony.dll',
    'MonoMod.RuntimeDetour.dll', 'Mono.Cecil.dll']) {
    put(path.join(OT, 'hooks', 'unity', 'bepinex', 'core', f), 'dll:' + f);
  }
  put(path.join(OT, 'hooks', 'unity', 'bepinex', 'core', 'MonoMod.Utils.dll'),
    'dll:MonoMod.Utils 22.1.29.1');
  put(path.join(OT, 'hooks', 'unity', 'bepinex', 'winhttp.dll'), 'proxy-winhttp');
  put(path.join(OT, 'hooks', 'unity', 'bepinex', 'winhttp_x86.dll'), 'proxy-winhttp-x86');
  put(path.join(OT, 'hooks', 'unity', 'bin', 'OtHook.dll'), 'plugin-dll-v1');
  put(path.join(OT, 'hooks', 'unity', 'bin', 'OtAutoPlay.dll'), 'autoplay-dll-v1');
  put(path.join(OT, 'hooks', 'unity', 'bin', 'OtMonoBoot.dll'), 'monoboot-dll-v1');
  put(path.join(OT, 'runtime', 'mkxp-z', 'Game.x86_64.exe'), 'mkxp-player');
  put(path.join(OT, 'runtime', 'rgss-launcher', 'ot_rgss_launcher.exe'),
    'OTRGSSLAUNCHER-OT stub');

  // ---------- 1. MV: установка → обновление игры → ротация → uninstall ----------
  {
    const g = path.join(tmp, 'mv1');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'x');
    put(path.join(g, 'www', 'js', 'main.js'), '// main');
    put(path.join(g, 'www', 'js', 'rpg_objects.js'), '// mv');
    const idx = path.join(g, 'www', 'index.html');
    const V1 = '<html><body>\n    <script type="text/javascript" src="js/main.js"></script>\n</body></html>';
    const V2 = '<html><body>\n<!-- v2 -->\n    <script type="text/javascript" src="js/main.js"></script>\n</body></html>';
    put(idx, V1);

    const hookPath = launch.installMvHook(exe, OT);
    assert.ok(hookPath && fs.existsSync(hookPath), 'MV: хук установлен');

    // sidecar метаданные бэкапа
    const bak = idx + '.otbak';
    assert.strictEqual(read(bak), V1, 'MV: бэкап = оригинал v1');
    const meta1 = JSON.parse(read(bak + '.otmeta.json'));
    assert.strictEqual(meta1.v, 1);
    assert.strictEqual(meta1.size, Buffer.byteLength(V1));
    assert.strictEqual(meta1.sha256, sha(V1));
    assert.strictEqual(typeof meta1.mtime, 'number');
    assert.strictEqual(typeof meta1.t, 'number');
    assert.ok(meta1.op, 'meta.op заполнен');

    // манифест
    const m1 = launch.hookManifest(exe);
    assert.ok(m1, 'MV: манифест создан');
    assert.strictEqual(m1.v, 1);
    assert.strictEqual(m1.version, '0.93');
    assert.strictEqual(m1.engine, 'mv');
    assert.ok(Array.isArray(m1.files) && Array.isArray(m1.backups));
    assert.ok(m1.files.some(f => f.path === 'www/index.html' && f.role === 'modified' && /^[a-f0-9]{64}$/.test(f.sha256)),
      'манифест: www/index.html role=modified с sha256');
    assert.ok(m1.files.some(f => f.path === 'www/js/ot_hook.js' && f.role === 'hook'), 'манифест: хук-файл');
    assert.ok(m1.files.some(f => f.path === 'www/js/ot_hook_config.json' && f.role === 'config'), 'манифест: конфиг');
    assert.ok(m1.backups.some(b => b.path === 'www/index.html.otbak' && b.sha256 === sha(V1) && b.size === Buffer.byteLength(V1)),
      'манифест: бэкап index.html.otbak');

    // конфиг хука: version 0.90 + hookToken
    const cfgPath = path.join(g, 'www', 'js', 'ot_hook_config.json');
    const cfg = JSON.parse(read(cfgPath));
    assert.strictEqual(cfg.version, '0.93', 'ot_hook_config: version 0.93');
    assert.ok(typeof cfg.hookToken === 'string' && cfg.hookToken.length === 32, 'ot_hook_config: hookToken сохранён');

    // Игра обновилась: index.html заменён новым оригиналом без хука.
    put(idx, V2);
    launch.installMvHook(exe, OT);
    assert.strictEqual(read(bak), V2, 'MV: после обновления .otbak = новый оригинал v2');
    assert.ok(hasFile(path.dirname(idx), /^index\.html\.otbak\..+/), 'MV: старый бэкап ротирован в .otbak.<ts>');
    const rotFiles = fs.readdirSync(path.dirname(idx)).filter(f => /^index\.html\.otbak\.(?!otmeta\.json)/.test(f) && !f.endsWith('.otmeta.json'));
    assert.ok(rotFiles.length >= 1 && rotFiles.some(f => read(path.join(path.dirname(idx), f)) === V1),
      'MV: в ротации сохранён старый оригинал v1');
    assert.ok(read(idx).includes('ot_hook.js'), 'MV: после переустановки тег хука на месте');
    const m2 = launch.hookManifest(exe);
    assert.strictEqual(m2.backups.find(b => b.path === 'www/index.html.otbak').sha256, sha(V2),
      'манифест: sha бэкапа обновлён на v2');

    // Удаление: текущий index.html — наш → восстановлен v2 с проверкой sha256.
    const r = launch.uninstallTool(exe, OT);
    assert.ok(!r.failed.length, 'MV uninstall: без ошибок');
    assert.strictEqual(read(idx), V2, 'MV: восстановлен обновлённый оригинал v2');
    const rest = r.restored.find(x => x && typeof x === 'object' && /index\.html$/.test(x.file));
    assert.ok(rest && rest.verified === true && rest.sha256 === sha(V2) && rest.size === Buffer.byteLength(V2),
      'uninstall: restored[{file,size,sha256,verified:true}]');
    assert.ok(!fs.existsSync(bak) && !fs.existsSync(bak + '.otmeta.json'), 'MV: бэкап и мета убраны после проверки');
    assert.ok(!fs.existsSync(path.join(g, 'www', 'js', 'ot_hook.js')), 'MV: хук удалён');
    assert.ok(!fs.existsSync(path.join(g, 'ot_hook_manifest.json')), 'манифест удалён');
  }

  // ---------- 2. MV: игра обновилась без переустановки → skipped, файл не тронут ----------
  {
    const g = path.join(tmp, 'mv2');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'x');
    put(path.join(g, 'js', 'main.js'), '// main');
    put(path.join(g, 'js', 'rpg_objects.js'), '// mv');
    const idx = path.join(g, 'index.html');
    put(idx, '<html><body><script src="js/main.js"></script></body></html>');
    launch.installMvHook(exe, OT);
    const V2 = '<html><body><!-- updated game --><script src="js/main.js"></script></body></html>';
    put(idx, V2);
    const r = launch.uninstallTool(exe, OT);
    assert.strictEqual(read(idx), V2, 'stale: обновлённый index.html не перетёрт старым .otbak');
    const sk = r.skipped.find(x => x && /index\.html$/.test(x.file));
    assert.ok(sk && sk.reason === 'newer-than-backup', 'stale: skipped reason=newer-than-backup, получено ' + JSON.stringify(sk));
    assert.ok(!r.restored.some(x => x && /index\.html$/.test(x.file)), 'stale: index.html не в restored');
  }

  // ---------- 3. Чужой .otbak (не наш файл, без манифеста) → skipped foreign ----------
  {
    const g = path.join(tmp, 'foreign');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'x');
    const orig = path.join(g, 'notes.txt');
    const bak = orig + '.otbak';
    put(orig, 'FOREIGN-NEW');
    put(bak, 'OLD-BACKUP');
    // бэкап новее оригинала → причина foreign
    const oldT = new Date(Date.now() - 60000);
    fs.utimesSync(orig, oldT, oldT);
    const r = launch.uninstallTool(exe, OT);
    assert.strictEqual(read(orig), 'FOREIGN-NEW', 'foreign: текущий файл не тронут');
    const sk = r.skipped.find(x => x && /notes\.txt$/.test(x.file));
    assert.ok(sk && sk.reason === 'foreign', 'foreign: skipped reason=foreign, получено ' + JSON.stringify(sk));
    assert.ok(fs.existsSync(bak), 'foreign: чужой .otbak оставлен на месте');
  }

  // ---------- 4. NW: ротация и откат ----------
  {
    const g = path.join(tmp, 'nw1');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'x');
    const idx = path.join(g, 'index.html');
    const V1 = '<html><body style="margin:0">\n<div id="app"></div>\n</body></html>';
    const V2 = '<html><body style="margin:0">\n<div id="app2"></div>\n</body></html>';
    put(idx, V1);
    launch.installNwHook(exe, OT);
    assert.strictEqual(read(idx + '.otbak'), V1, 'NW: бэкап v1');
    assert.ok(fs.existsSync(idx + '.otbak.otmeta.json'), 'NW: sidecar создан');
    assert.strictEqual(launch.hookManifest(exe).engine, 'nw');
    put(idx, V2);
    launch.installNwHook(exe, OT);
    assert.strictEqual(read(idx + '.otbak'), V2, 'NW: после обновления .otbak=v2');
    assert.ok(hasFile(g, /^index\.html\.otbak\.(?!otmeta\.json)/), 'NW: ротация .otbak.<ts>');
    const r = launch.uninstallTool(exe, OT);
    assert.strictEqual(read(idx), V2, 'NW: восстановлен v2');
    assert.ok(!r.failed.length);
  }

  // ---------- 5. RGSS: mkxp.json + Game.exe.otorig при обновлении ----------
  {
    const g = path.join(tmp, 'rgss1');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'RGSS-ORIG-V1');
    put(path.join(g, 'Data', 'Scripts.rvdata2'), 'scripts');
    const mkxp = path.join(g, 'mkxp.json');
    const MK1 = '{"execName":"orig-v1"}';
    const MK2 = '{"execName":"orig-v2"}';
    put(mkxp, MK1);
    const res = launch.installRgssHook(exe, OT);
    assert.ok(res, 'RGSS: хук установлен');
    assert.ok(read(exe).includes('OTRGSSLAUNCHER-OT'), 'RGSS: Game.exe — наша заглушка');
    assert.strictEqual(read(exe + '.otorig'), 'RGSS-ORIG-V1', 'RGSS: оригинал exe в .otorig');
    assert.ok(fs.existsSync(exe + '.otorig.otmeta.json'), 'RGSS: мета .otorig');
    assert.strictEqual(read(mkxp + '.otbak'), MK1, 'RGSS: бэкап mkxp.json = оригинал');
    assert.ok(fs.existsSync(mkxp + '.otbak.otmeta.json'), 'RGSS: мета mkxp.json.otbak');
    const m1 = launch.hookManifest(exe);
    assert.strictEqual(m1.engine, 'rgss');
    assert.ok(m1.backups.some(b => /^mkxp\.json\.otbak$/.test(b.path)), 'RGSS: бэкап mkxp в манифесте');
    assert.ok(m1.backups.some(b => /^Game\.exe\.otorig$/.test(b.path)), 'RGSS: .otorig в манифесте');

    // Игра обновилась: новый Game.exe + новый mkxp.json.
    put(exe, 'RGSS-ORIG-V2');
    put(mkxp, MK2);
    launch.installRgssHook(exe, OT);
    assert.ok(read(exe).includes('OTRGSSLAUNCHER-OT'), 'RGSS: переустановлена заглушка');
    assert.strictEqual(read(exe + '.otorig'), 'RGSS-ORIG-V2', 'RGSS: .otorig обновлён на новый exe');
    assert.ok(fs.readdirSync(g).some(f => /^Game\.exe\.otorig\.(?!otmeta\.json)/.test(f) && !f.endsWith('.otmeta.json')),
      'RGSS: старый .otorig ротирован');
    assert.ok(fs.readdirSync(g).some(f => /^Game\.exe\.otorig\./.test(f) && !f.endsWith('.otmeta.json') && read(path.join(g, f)) === 'RGSS-ORIG-V1'),
      'RGSS: старый exe сохранён в ротации');
    assert.strictEqual(read(mkxp + '.otbak'), MK2, 'RGSS: mkxp.json.otbak обновлён на v2');
    assert.ok(fs.readdirSync(g).some(f => /^mkxp\.json\.otbak\.(?!otmeta\.json)/.test(f) && !f.endsWith('.otmeta.json') && read(path.join(g, f)) === MK1),
      'RGSS: старый mkxp.json в ротации');

    const r = launch.uninstallTool(exe, OT);
    assert.ok(!r.failed.length, 'RGSS uninstall: без ошибок');
    assert.strictEqual(read(exe), 'RGSS-ORIG-V2', 'RGSS: возвращён обновлённый exe v2 (не старый .otorig)');
    assert.ok(!fs.existsSync(exe + '.otorig'), 'RGSS: .otorig убран после восстановления');
    assert.strictEqual(read(mkxp), MK2, 'RGSS: mkxp.json возвращён к v2');
    const restExe = r.restored.find(x => x && /Game\.exe$/.test(x.file));
    assert.ok(restExe && restExe.verified === true && restExe.sha256 === sha('RGSS-ORIG-V2'), 'RGSS: restored Game.exe verified');
  }

  // ---------- 5b. RGSS: обновлённый exe без переустановки не перетирается ----------
  {
    const g = path.join(tmp, 'rgss2');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'RGSS-ORIG-V1');
    put(path.join(g, 'Data', 'Scripts.rvdata2'), 'scripts');
    put(path.join(g, 'mkxp.json'), '{"execName":"orig-v1"}');
    launch.installRgssHook(exe, OT);
    put(exe, 'RGSS-ORIG-V2'); // игра обновилась, лаунчер не переустанавливали
    const r = launch.uninstallTool(exe, OT);
    assert.strictEqual(read(exe), 'RGSS-ORIG-V2', 'RGSS stale: обновлённый exe сохранён');
    assert.ok(r.skipped.some(x => x && /Game\.exe$/.test(x.file) && x.reason === 'newer-than-backup'),
      'RGSS stale: Game.exe skipped newer-than-backup');
  }

  // ---------- 6. Unity: 0Harmony / MonoMod.Utils — без unlink, ротация ----------
  {
    const g = path.join(tmp, 'unity1');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'x');
    const managed = path.join(g, 'Game_Data', 'Managed');
    put(path.join(managed, 'Assembly-CSharp.dll'), 'x');
    put(path.join(managed, 'mscorlib.dll'), 'x');
    const mm = path.join(managed, 'MonoMod.Utils.dll');
    const h0 = path.join(managed, '0Harmony.dll');
    const rd = path.join(managed, 'MonoMod.RuntimeDetour.dll');
    const MM_OLD = Buffer.from('MZ junk \x0e\x01\x00\x0919.11.5.1\x00', 'latin1');
    const MM_OLD2 = Buffer.from('MZ junk 19.11.5.1 v2', 'latin1');
    put(mm, MM_OLD);
    put(h0, 'legacy-harmony');
    put(rd, 'legacy-detour');

    const res = launch.installUnityHook(exe, OT);
    assert.ok(res, 'Unity: хук установлен');
    assert.ok(!fs.existsSync(h0) && fs.existsSync(h0 + '.otbak'), 'Unity: 0Harmony убран в .otbak');
    assert.strictEqual(read(h0 + '.otbak'), 'legacy-harmony');
    assert.ok(fs.existsSync(h0 + '.otbak.otmeta.json'), 'Unity: мета 0Harmony.otbak');
    assert.strictEqual(read(mm), 'dll:MonoMod.Utils 22.1.29.1', 'Unity: Managed Utils заменён на core');
    assert.ok(fs.existsSync(mm + '.otbak') && fs.readFileSync(mm + '.otbak').equals(MM_OLD), 'Unity: бэкап старой Utils');
    assert.ok(fs.existsSync(mm + '.otbak.otmeta.json'), 'Unity: мета Utils.otbak');
    const mU = launch.hookManifest(exe);
    assert.strictEqual(mU.engine, 'unity');
    assert.ok(mU.backups.some(b => /Managed\/0Harmony\.dll\.otbak$/.test(b.path)), 'манифест: бэкап 0Harmony');
    assert.ok(mU.backups.some(b => /Managed\/MonoMod\.Utils\.dll\.otbak$/.test(b.path)), 'манифест: бэкап MonoMod.Utils');
    assert.ok(mU.files.some(f => /Managed\/MonoMod\.Utils\.dll$/.test(f.path) && f.role === 'modified'), 'манифест: Utils наш modified');

    // Обновление игры подсовывает новые версии легаси-DLL.
    put(h0, 'legacy-harmony-v2');
    put(mm, MM_OLD2);
    launch.installUnityHook(exe, OT);
    assert.ok(!fs.existsSync(h0), 'Unity: обновлённый 0Harmony убран из Managed');
    assert.strictEqual(read(h0 + '.otbak'), 'legacy-harmony', 'Unity: первый .otbak неприкосновенен');
    const hRots = fs.readdirSync(managed).filter(f => /^0Harmony\.dll\.otbak\..+/.test(f) && !f.endsWith('.otmeta.json'));
    assert.ok(hRots.some(f => read(path.join(managed, f)) === 'legacy-harmony-v2'),
      'Unity: обновлённый 0Harmony сохранён в ротации .otbak.<ts> (не удалён)');
    assert.ok(fs.readFileSync(mm + '.otbak').equals(MM_OLD), 'Unity: первый .otbak Utils не затёрт');
    const mmRots = fs.readdirSync(managed).filter(f => /^MonoMod\.Utils\.dll\.otbak\..+/.test(f) && !f.endsWith('.otmeta.json'));
    assert.ok(mmRots.some(f => fs.readFileSync(path.join(managed, f)).equals(MM_OLD2)),
      'Unity: обновлённая Utils сохранена в ротации');
    assert.strictEqual(read(mm), 'dll:MonoMod.Utils 22.1.29.1', 'Unity: наш Utils на месте');
  }

  // ---------- 7. Повреждённый .otbak не затирает файл ----------
  {
    const g = path.join(tmp, 'corrupt');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'x');
    put(path.join(g, 'js', 'main.js'), '// main');
    put(path.join(g, 'js', 'rpg_objects.js'), '// mv');
    const idx = path.join(g, 'index.html');
    const V1 = '<html><body>\n<script src="js/main.js"></script>\n</body></html>';
    put(idx, V1);
    launch.installMvHook(exe, OT);
    // Бэкап повреждён (усечён) — метаданные не совпадут.
    fs.writeFileSync(idx + '.otbak', 'CORRUPT-TRUNC');
    const before = read(idx);
    const r = launch.uninstallTool(exe, OT);
    assert.strictEqual(read(idx), before, 'corrupt: текущий файл не перетёрт битым .otbak');
    assert.ok(read(idx).includes('ot_hook.js'), 'corrupt: наш файл остался как был');
    assert.strictEqual(read(idx + '.otbak'), 'CORRUPT-TRUNC', 'corrupt: битый бэкап не удалён');
    assert.ok(r.failed.some(x => x && /corrupt/.test(String(x.reason || ''))), 'corrupt: попал в failed с причиной corrupt');
    assert.ok(!r.restored.some(x => x && /index\.html$/.test(x.file)), 'corrupt: не восстановлен');
  }

  // ---------- 8. hookRuntimeInfo / writeHookConfig: version и сохранение hookToken ----------
  {
    const exe = path.join(tmp, 'tok-game', 'Game.exe');
    put(exe, 'x');
    const dir = path.join(tmp, 'tok-game', 'js');
    fs.mkdirSync(dir, { recursive: true });
    const ri = launch.hookRuntimeInfo(exe);
    assert.strictEqual(ri.version, '0.93', 'hookRuntimeInfo.version=0.93');
    assert.ok(ri.hookToken && ri.hookToken.length === 32, 'hookRuntimeInfo: hookToken');

    const w1 = launch.writeHookConfig(dir, OT, exe);
    assert.ok(w1 && w1.ok === true && w1.file, 'writeHookConfig возвращает полезный результат');
    const c1 = JSON.parse(read(path.join(dir, 'ot_hook_config.json')));
    assert.strictEqual(c1.version, '0.93');
    assert.strictEqual(c1.hookToken, ri.hookToken);
    assert.strictEqual(c1.gameExe, exe);

    // Вызов без gameExe (как refreshInstalledHooks) НЕ теряет hookToken.
    const w2 = launch.writeHookConfig(dir, OT);
    assert.ok(w2.ok);
    const c2 = JSON.parse(read(path.join(dir, 'ot_hook_config.json')));
    assert.strictEqual(c2.version, '0.93');
    assert.strictEqual(c2.hookToken, c1.hookToken, 'writeHookConfig без exe сохраняет hookToken');
    assert.strictEqual(c2.gameExe, exe, 'writeHookConfig восстановил gameExe');

    // Фолбэк: нет exe рядом — сохраняем прежний токен из конфига.
    const alone = path.join(tmp, 'cfg-alone');
    fs.mkdirSync(alone, { recursive: true });
    const OLD_TOK = 'deadbeefdeadbeefdeadbeefdeadbeef';
    fs.writeFileSync(path.join(alone, 'ot_hook_config.json'), JSON.stringify({ otDir: OT, nodeExe: 'node', v: 1, hookToken: OLD_TOK }), 'utf8');
    const w3 = launch.writeHookConfig(alone, OT);
    assert.ok(w3.ok);
    const c3 = JSON.parse(read(path.join(alone, 'ot_hook_config.json')));
    assert.strictEqual(c3.hookToken, OLD_TOK, 'writeHookConfig сохраняет токен, даже если exe не найден');
    assert.strictEqual(c3.version, '0.93');
  }

  // ---------- 9. removeHooks dryRun ничего не меняет, реальный — восстанавливает ----------
  {
    const g = path.join(tmp, 'dry');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'x');
    put(path.join(g, 'www', 'js', 'main.js'), '// main');
    put(path.join(g, 'www', 'js', 'rpg_objects.js'), '// mv');
    const idx = path.join(g, 'www', 'index.html');
    const ORIG = '<html><body>\n    <script type="text/javascript" src="js/main.js"></script>\n</body></html>';
    put(idx, ORIG);
    launch.installMvHook(exe, OT);
    const snapshot = {};
    for (const p of [idx, idx + '.otbak', path.join(g, 'www', 'js', 'ot_hook.js'),
      path.join(g, 'www', 'js', 'ot_hook_config.json'), path.join(g, 'ot_hook_manifest.json')]) {
      snapshot[p] = read(p);
    }
    const d = launch.removeHooks(exe, OT, { dryRun: true });
    assert.strictEqual(d.dryRun, true, 'removeHooks dryRun: флаг');
    assert.ok(d.restored.some(x => x && /index\.html$/.test(x.file)), 'dryRun: план восстановления index.html');
    assert.ok(d.removed.some(x => /ot_hook\.js$/.test(String(x))), 'dryRun: план удаления хука');
    for (const p of Object.keys(snapshot)) {
      assert.ok(fs.existsSync(p), 'dryRun: файл на месте ' + p);
      assert.strictEqual(read(p), snapshot[p], 'dryRun: содержимое не изменено ' + p);
    }
    const r = launch.removeHooks(exe, OT);
    assert.ok(!r.failed.length, 'removeHooks: без ошибок');
    assert.strictEqual(read(idx), ORIG, 'removeHooks: index.html восстановлен');
    const rest = r.restored.find(x => x && /index\.html$/.test(x.file));
    assert.ok(rest && rest.verified === true && rest.sha256 === sha(ORIG), 'removeHooks: restored verified');
    assert.ok(!fs.existsSync(path.join(g, 'www', 'js', 'ot_hook.js')), 'removeHooks: хук удалён');
    assert.ok(!fs.existsSync(idx + '.otbak'), 'removeHooks: .otbak удалён после проверки');
    assert.ok(!fs.existsSync(path.join(g, 'ot_hook_manifest.json')), 'removeHooks: манифест удалён');
  }

  // ---------- 10. installAllHooks: {installed, skipped, errors[]} + UE4SS/Godot skipped ----------
  {
    const g = path.join(tmp, 'all');
    const exe = path.join(g, 'Game.exe');
    put(exe, 'x');
    put(path.join(g, 'js', 'main.js'), '// main');
    put(path.join(g, 'js', 'rpg_objects.js'), '// mv');
    put(path.join(g, 'index.html'), '<html><body>\n<script src="js/main.js"></script>\n</body></html>');
    const res = launch.installAllHooks(exe, OT);
    assert.ok(Array.isArray(res.installed) && res.installed.includes('mv'), 'installAllHooks: installed содержит mv');
    assert.ok(Array.isArray(res.skipped) && res.skipped.every(x => x && typeof x.reason === 'string'),
      'installAllHooks: skipped — массив {hook,reason}');
    assert.ok(res.skipped.some(x => x.hook === 'ue4ss' && x.reason === 'not-ue'), 'installAllHooks: ue4ss skipped not-ue');
    assert.ok(res.skipped.some(x => x.hook === 'godot' && x.reason === 'not-godot'), 'installAllHooks: godot skipped not-godot');
    assert.ok(Array.isArray(res.errors) && res.errors.length === 0, 'installAllHooks: errors пуст');
    assert.ok(res.mv && typeof res.mv === 'string', 'installAllHooks: легаси-поле mv сохранено');
    const m = launch.hookManifest(exe);
    assert.ok(m && m.version === '0.93' && m.engine === 'mv' && m.files.length >= 3, 'installAllHooks: манифест записан');

    // Ошибка установки не проглатывается, а попадает в errors[].
    const g2 = path.join(tmp, 'all-err');
    const exe2 = path.join(g2, 'Game.exe');
    put(exe2, 'x');
    put(path.join(g2, 'js', 'main.js'), '// main');
    put(path.join(g2, 'js', 'rpg_objects.js'), '// mv');
    fs.mkdirSync(path.join(g2, 'index.html'), { recursive: true }); // index.html — каталог → readFileSync бросит
    const res2 = launch.installAllHooks(exe2, OT);
    assert.ok(res2.errors.some(x => x.hook === 'mv' && x.error), 'installAllHooks: ошибка mv в errors[]');
  }

  console.log('hooks-update-090.test.js: ok');
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* noop */ }
  if (secretCreated) {
    try { fs.unlinkSync(secretFile); } catch (e) { /* noop */ }
    if (dataDirCreated) { try { fs.rmdirSync(dataDir); } catch (e) { /* noop */ } }
  }
}
