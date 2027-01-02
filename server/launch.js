'use strict';
// ============================================================
// OpenTranslator — запуск игр и launcher-файлы.
// У оригинала запуск идёт через сгенерированный StartWithTool.bat
// в папке игры, который дёргает Ot.exe --launch=<exe>.
// Здесь то же самое, но bat зовёт node + наш index.js --launch=<exe>:
//   - если сервер уже работает (порт занят) — bat отправляет ему
//     POST /api/launch и выходит;
//   - если нет — поднимает сервер сам и запускает игру.
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const wolfLib = require('./wolf');
const fontsLib = require('./fonts');

// ============================================================
// 0.90: безопасные бэкапы хуков, манифест установки, откат.
// ============================================================
const HOOK_VERSION = '0.92';
const HOOK_MANIFEST_FILE = 'ot_hook_manifest.json';
const BACKUP_META_VER = 1;

// Пути в манифесте/ответах — относительные с прямыми слешами.
function normRelPath(root, p) {
  return path.relative(root, p).split(path.sep).join('/');
}
function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function sha256File(p) {
  try { return sha256Buf(fs.readFileSync(p)); } catch (e) { return null; }
}
function atomicWriteFile(file, data) {
  const tmp = file + '.ot-tmp-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
    throw e;
  }
}
function manifestPathFor(gameExe) {
  return path.join(path.dirname(String(gameExe || '')), HOOK_MANIFEST_FILE);
}
function readManifest(gameExe) {
  try {
    if (!gameExe) return null;
    const p = manifestPathFor(gameExe);
    if (!fs.existsSync(p)) return null;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!j || typeof j !== 'object' || j.v !== 1) return null;
    if (!Array.isArray(j.files)) j.files = [];
    if (!Array.isArray(j.backups)) j.backups = [];
    j.version = HOOK_VERSION;
    return j;
  } catch (e) { return null; }
}
// Публичное чтение манифеста установки хуков (ot_hook_manifest.json).
function hookManifest(gameExe) {
  if (!gameExe) return null;
  return readManifest(gameExe);
}
function ensureManifestDoc(gameExe) {
  let m = readManifest(gameExe);
  if (!m) m = { v: 1, version: HOOK_VERSION, engine: null, files: [], backups: [], t: 0 };
  m.v = 1;
  m.version = HOOK_VERSION;
  if (!Array.isArray(m.files)) m.files = [];
  if (!Array.isArray(m.backups)) m.backups = [];
  return m;
}
function saveManifest(gameExe, m) {
  try {
    if (!gameExe || !m) return false;
    const root = path.dirname(String(gameExe));
    if (!root || !fs.existsSync(root)) return false;
    m.v = 1;
    m.version = HOOK_VERSION;
    m.t = Date.now();
    atomicWriteFile(manifestPathFor(gameExe), JSON.stringify(m, null, 1));
    return true;
  } catch (e) { return false; }
}
function manifestSetEngine(gameExe, engine) {
  if (!gameExe || !engine) return false;
  try {
    const m = ensureManifestDoc(gameExe);
    if (m.engine !== engine) { m.engine = engine; return saveManifest(gameExe, m); }
    return true;
  } catch (e) { return false; }
}
// Добавить/обновить наш файл в манифесте (sha256 считается по факту на диске).
function manifestAddFile(gameExe, filePath, role, engine) {
  try {
    if (!gameExe || !filePath) return false;
    const root = path.dirname(String(gameExe));
    const abs = path.isAbsolute(String(filePath)) ? String(filePath) : path.join(root, String(filePath));
    let st = null;
    try { st = fs.statSync(abs); } catch (e) { return false; }
    if (!st || !st.isFile()) return false;
    const sha = sha256File(abs);
    if (!sha) return false;
    const rel = normRelPath(root, abs);
    const m = ensureManifestDoc(gameExe);
    if (engine) m.engine = engine;
    const ent = { path: rel, sha256: sha, role: role || 'file' };
    const i = m.files.findIndex(f => f && String(f.path) === rel);
    if (i >= 0) m.files[i] = ent; else m.files.push(ent);
    return saveManifest(gameExe, m);
  } catch (e) { return false; }
}
// Добавить/обновить запись о бэкапе (.otbak / .otorig / ротация).
function manifestAddBackup(gameExe, bakPath, engine) {
  try {
    if (!gameExe || !bakPath) return false;
    const root = path.dirname(String(gameExe));
    const abs = path.isAbsolute(String(bakPath)) ? String(bakPath) : path.join(root, String(bakPath));
    let st = null;
    try { st = fs.statSync(abs); } catch (e) { return false; }
    if (!st || !st.isFile()) return false;
    const sha = sha256File(abs);
    if (!sha) return false;
    const rel = normRelPath(root, abs);
    const m = ensureManifestDoc(gameExe);
    if (engine) m.engine = engine;
    const ent = { path: rel, sha256: sha, size: st.size };
    const i = m.backups.findIndex(b => b && String(b.path) === rel);
    if (i >= 0) m.backups[i] = ent; else m.backups.push(ent);
    return saveManifest(gameExe, m);
  } catch (e) { return false; }
}
function recordBackupResult(gameExe, res, engine) {
  if (!res || !res.ok) return;
  if (res.backup && fs.existsSync(res.backup)) manifestAddBackup(gameExe, res.backup, engine);
  if (res.rotatedTo && fs.existsSync(res.rotatedTo)) manifestAddBackup(gameExe, res.rotatedTo, engine);
}

// Sidecar бэкапа: <file>.otbak.otmeta.json -> {v:1,size,sha256,mtime,t,op}.
function readBackupMeta(bakPath) {
  const mp = bakPath + '.otmeta.json';
  if (!fs.existsSync(mp)) return { exists: false, meta: null, invalid: false };
  try {
    const j = JSON.parse(fs.readFileSync(mp, 'utf8'));
    if (!j || typeof j !== 'object' || j.v !== BACKUP_META_VER ||
        typeof j.sha256 !== 'string' || typeof j.size !== 'number') {
      return { exists: true, meta: j && typeof j === 'object' ? j : null, invalid: true };
    }
    return { exists: true, meta: j, invalid: false };
  } catch (e) { return { exists: true, meta: null, invalid: true }; }
}
function writeBackupMeta(bakPath, info) {
  const meta = {
    v: BACKUP_META_VER,
    size: info.size,
    sha256: info.sha256,
    mtime: info.mtime,
    t: info.t || Date.now(),
    op: info.op || 'hook'
  };
  atomicWriteFile(bakPath + '.otmeta.json', JSON.stringify(meta, null, 1));
  return meta;
}
function removeBackupMeta(bakPath) {
  try { const mp = bakPath + '.otmeta.json'; if (fs.existsSync(mp)) fs.unlinkSync(mp); } catch (e) { /* noop */ }
}
function uniqueRotatedName(bakPath) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  let p = bakPath + '.' + ts;
  for (let i = 1; fs.existsSync(p) || fs.existsSync(p + '.otmeta.json'); i++) {
    p = bakPath + '.' + ts + '-' + i;
  }
  return p;
}
function moveBackupWithMeta(from, to) {
  try { fs.renameSync(from, to); }
  catch (e) {
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
  const fm = from + '.otmeta.json';
  if (fs.existsSync(fm)) {
    try { fs.renameSync(fm, to + '.otmeta.json'); }
    catch (e) {
      try { fs.copyFileSync(fm, to + '.otmeta.json'); fs.unlinkSync(fm); } catch (e2) { /* noop */ }
    }
  }
}
// Создать/обновить бэкап оригинала перед изменением.
//   rotate-primary  — старый .otbak уходит в .otbak.<ts>, новый пишется в .otbak
//                     (index.html/mkxp.json: бэкапом остаётся актуальный оригинал);
//   append-rotated  — первый .otbak неизменяем (P1-4), изменённый оригинал
//                     сохраняется в .otbak.<ts> (Unity Managed DLL).
// Если оригинал не изменился (sha256/mtime) — существующий бэкап не трогаем.
// 0.91 (T-SEC8c): retention ротаций хуков — оставляем 5 последних.
function pruneHookRotations(bakPath, keep) {
  try {
    const dir = path.dirname(bakPath);
    const base = path.basename(bakPath) + '.';
    const ents = fs.readdirSync(dir);
    const rot = [];
    for (const n of ents) {
      if (!n.startsWith(base)) continue;
      if (n === path.basename(bakPath) || n.endsWith('.otmeta.json')) continue;
      if (!/^\d{4}-\d{2}-\d{2}T/.test(n.slice(base.length))) continue; // только .otbak.<ISO>
      try {
        const st = fs.statSync(path.join(dir, n));
        rot.push({ n: n, mtime: st.mtimeMs });
      } catch (e) { /* noop */ }
    }
    rot.sort((a, b) => b.mtime - a.mtime);
    for (const r of rot.slice(keep || 5)) {
      try { fs.unlinkSync(path.join(dir, r.n)); } catch (e) { /* noop */ }
      try { fs.unlinkSync(path.join(dir, r.n + '.otmeta.json')); } catch (e) { /* noop */ }
    }
  } catch (e) { /* noop */ }
}
function createHookBackup(filePath, opts) {
  const o = opts || {};
  const op = o.op || 'hook';
  const mode = o.mode || 'rotate-primary';
  try {
    if (!fs.existsSync(filePath)) return { ok: false, reason: 'missing' };
    const st = fs.statSync(filePath);
    if (!st.isFile()) return { ok: false, reason: 'not-file' };
    const buf = fs.readFileSync(filePath);
    const sha = sha256Buf(buf);
    const size = buf.length;
    const mtime = st.mtimeMs;
    const bak = filePath + '.otbak';
    if (fs.existsSync(bak)) {
      let bakSha = null, bakSize = null;
      try { const b = fs.readFileSync(bak); bakSha = sha256Buf(b); bakSize = b.length; } catch (e) { /* noop */ }
      const mi = readBackupMeta(bak);
      const metaOk = !!(mi.exists && !mi.invalid && mi.meta);
      const shaSame = bakSha !== null && bakSha === sha;
      let mtimeSame = true;
      if (metaOk && typeof mi.meta.mtime === 'number' && isFinite(mi.meta.mtime)) {
        mtimeSame = Math.abs(mi.meta.mtime - mtime) <= 2;
      }
      const changed = !shaSame || !mtimeSame;
      if (!changed) {
        // Оригинал тот же — бэкап не трогаем; мету восстановим, если её не было.
        if (!mi.exists && bakSha !== null) {
          try { writeBackupMeta(bak, { size: bakSize, sha256: bakSha, mtime, t: Date.now(), op }); } catch (e) { /* noop */ }
        }
        return { ok: true, created: false, unchanged: true, rotated: false, rotatedTo: null, backup: bak, size: bakSize, sha256: bakSha };
      }
      if (mode === 'append-rotated') {
        const rot = uniqueRotatedName(bak);
        atomicWriteFile(rot, buf);
        writeBackupMeta(rot, { size, sha256: sha, mtime, t: Date.now(), op });
        pruneHookRotations(bak, 5);
        return { ok: true, created: false, unchanged: false, rotated: true, rotatedTo: rot, backup: bak, size, sha256: sha, primarySha256: bakSha };
      }
      const rot = uniqueRotatedName(bak);
      moveBackupWithMeta(bak, rot);
      atomicWriteFile(bak, buf);
      writeBackupMeta(bak, { size, sha256: sha, mtime, t: Date.now(), op });
      pruneHookRotations(bak, 5);
      return { ok: true, created: false, unchanged: false, rotated: true, rotatedTo: rot, backup: bak, size, sha256: sha };
    }
    atomicWriteFile(bak, buf);
    writeBackupMeta(bak, { size, sha256: sha, mtime, t: Date.now(), op });
    return { ok: true, created: true, unchanged: false, rotated: false, rotatedTo: null, backup: bak, size, sha256: sha };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

// 0.91: отключить в index.html подключение legacy-хука MTool (js/mtool_hook.js).
// MTool-хук ходит в свой мост синхронными XHR (open(..., false)); при другом
// порте/остановленном MTool сервере каждый такой запрос блокирует главный
// поток игры на секунды — live-команды OT (читы/инспектор) и перевод
// перестают успевать, хотя hook OT «verified». Скрипт-файл не удаляем —
// только комментируем тег (оригинал index.html сохраняется в .otbak).
function disableLegacyMtoolHtml(html) {
  let out = String(html == null ? '' : html);
  let changed = false;
  const re = /[ \t]*<script\b[^>]*\bsrc\s*=\s*["'][^"']*mtool_hook\.js[^"']*["'][^>]*>\s*<\/script>[ \t]*\r?\n?/gi;
  if (re.test(out)) {
    re.lastIndex = 0;
    out = out.replace(re, '    <!-- OpenTranslator 0.91: legacy MTool hook disabled (sync XHR blocks game loop) -->\n');
    changed = true;
  }
  return { html: out, changed: changed };
}

// Установить хук RPG Maker MV/MZ: скопировать hooks/mv/ot_hook.js
// в js/ игры и добавить script-строку в index.html (бэкап .otbak).
// Понимает обе раскладки: MV (www/...) и MZ (плоская, index.html в корне).
function installMvHook(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  let webDir = null;
  for (const cand of [path.join(gameRoot, 'www'), gameRoot]) {
    // Маркеры MV/MZ: core-скрипты движка. js/main.js сам по себе есть и у
    // NW.js HTML-игр — без маркеров MV/MZ хук не ставим (иначе ложное срабатывание).
    const isMv = fs.existsSync(path.join(cand, 'js', 'rpg_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_core.js'));
    if (fs.existsSync(path.join(cand, 'index.html')) &&
        fs.existsSync(path.join(cand, 'js', 'main.js')) && isMv) { webDir = cand; break; }
  }
  if (!webDir) return null;
  const src = path.join(otDir, 'hooks', 'mv', 'ot_hook.js');
  if (!fs.existsSync(src)) return null;
  const isMz = fs.existsSync(path.join(webDir, 'js', 'rmmz_objects.js')) ||
               fs.existsSync(path.join(webDir, 'js', 'rmmz_core.js'));
  const engine = isMz ? 'mz' : 'mv';
  const hookDst = path.join(webDir, 'js', 'ot_hook.js');
  fs.copyFileSync(src, hookDst);
  writeHookConfig(path.join(webDir, 'js'), otDir, gameExe);
  const idxPath = path.join(webDir, 'index.html');
  let html = fs.readFileSync(idxPath, 'utf8');
  let changed = false;
  const hadHook = html.includes('ot_hook.js');
  // 0.91: сначала отключаем legacy MTool-хук (синхронные XHR к чужому мосту
  // вешают главный поток игры: live-читы/инспектор перестают отвечать).
  {
    const mt = disableLegacyMtoolHtml(html);
    if (mt.changed) { html = mt.html; changed = true; }
  }
  if (!html.includes('ot_hook.js')) {
    // Тега хука нет — это чистый файл игры (в т.ч. после обновления):
    // бэкап обновляем с ротацией старого (index.html.otbak.<ts>), иначе
    // удаление вернуло бы старую версию, а прежний оригинал потерялся бы.
    const lines = html.split('\n');
    const out = [];
    const HOOK_TAG = '    <script type="text/javascript" src="js/ot_hook.js"></script>';
    let inserted = false;
    for (const ln of lines) {
      if (!inserted && /src\s*=\s*["']js\/main\.js["']/.test(ln)) {
        out.push(HOOK_TAG);          // перед main.js (MV-загрузчик)
        out.push(ln);
        inserted = true;
      } else {
        out.push(ln);
        if (!inserted && /^<body[^>]*>\s*$/i.test(ln.trim())) {
          out.push(HOOK_TAG);        // либо сразу после <body ...>
          inserted = true;
        }
      }
    }
    if (!inserted) out.push('    <script type="text/javascript" src="js/ot_hook.js"></script>');
    html = out.join('\n');
    changed = true;
  }
  if (changed) {
    // Бэкап оригинала — ДО записи. Если хук уже стоял, не ротируем прежний
    // .otbak (это оригинал игры) — иначе откат вернул бы файл с хуком OT.
    if (!hadHook || !fs.existsSync(idxPath + '.otbak')) {
      const bres = createHookBackup(idxPath, { op: 'mv-index', mode: 'rotate-primary' });
      recordBackupResult(gameExe, bres, engine);
    }
    fs.writeFileSync(idxPath, html, 'utf8');
  }
  manifestAddFile(gameExe, hookDst, 'hook', engine);
  manifestAddFile(gameExe, path.join(webDir, 'js', 'ot_hook_config.json'), 'config', engine);
  manifestAddFile(gameExe, idxPath, 'modified', engine);
  return hookDst;
}

// Хук RGSS (XP/VX/VXAce): Ruby-скрипт в _OtScripts/ + конфиг mkxp
// с postloadScript (как preload-механизм оригинального Ot).
// Возвращает {config, gameRoot} или null (не RGSS-игра).
// --- RGSS: лаунчер вместо оригинального exe --------------------------------
// Прямой запуск (ярлык/двойной клик по Game.exe) запускает родной RGSS
// Player — хук mkxp-z при этом не грузится. Ставим вместо exe заглушку
// ot_rgss_launcher.exe (оригинал → <exe>.otorig): она читает
// _OtScripts/ot_launch.txt и запускает mkxp-z в каталоге игры с OT_GAME_EXE.
// Так перевод работает и при запуске без программы/лаунчера.
function isOtRgssLauncher(exe) {
  try {
    const b = fs.readFileSync(exe);
    if (b.length > 20000000) return false;
    return b.indexOf(Buffer.from('OTRGSSLAUNCHER-OT', 'utf16le')) >= 0 ||
           b.indexOf(Buffer.from('OTRGSSLAUNCHER-OT', 'latin1')) >= 0;
  } catch (e) { return false; }
}

function installRgssLauncher(gameExe, otDir) {
  try {
    const mk = findMkxp(otDir);
    if (!mk) return false;
    const src = path.join(otDir, 'runtime', 'rgss-launcher', 'ot_rgss_launcher.exe');
    if (!fs.existsSync(src)) return false;
    const orig = gameExe + '.otorig';
    const curIsStub = isOtRgssLauncher(gameExe);
    if (!curIsStub) {
      if (!fs.existsSync(gameExe)) return false;
      if (!fs.existsSync(orig)) {
        const st = fs.statSync(gameExe);
        const sha = sha256File(gameExe);
        fs.renameSync(gameExe, orig);
        try {
          writeBackupMeta(orig, { size: st.size, sha256: sha, mtime: st.mtimeMs, t: Date.now(), op: 'rgss-launcher' });
        } catch (e) { /* мета — не критична */ }
        try { fs.copyFileSync(src, gameExe); }
        catch (e) {
          try { fs.renameSync(orig, gameExe); removeBackupMeta(orig); } catch (e2) { /* noop */ }
          return false;
        }
      } else {
        // .otorig уже есть: если игра обновила exe (sha не совпадает с
        // оригиналом) — старый .otorig ротируем, новый оригинал кладём в
        // .otorig, чтобы удаление вернуло АКТУАЛЬНУЮ версию игры.
        const curSha = sha256File(gameExe);
        const origSha = sha256File(orig);
        if (curSha !== origSha) {
          const st = fs.statSync(gameExe);
          const rot = uniqueRotatedName(orig);
          moveBackupWithMeta(orig, rot);
          try { manifestAddBackup(gameExe, rot, 'rgss'); } catch (e) { /* noop */ }
          fs.renameSync(gameExe, orig);
          try {
            writeBackupMeta(orig, { size: st.size, sha256: curSha, mtime: st.mtimeMs, t: Date.now(), op: 'rgss-launcher' });
          } catch (e) { /* noop */ }
          try { fs.copyFileSync(src, gameExe); }
          catch (e) {
            // откат: вернуть обновлённый exe на место, старый .otorig — из ротации.
            try { fs.renameSync(orig, gameExe); } catch (e2) { /* noop */ }
            try { if (fs.existsSync(rot)) moveBackupWithMeta(rot, orig); } catch (e3) { /* noop */ }
            return false;
          }
        } else {
          // Оригинал тот же — просто ставим заглушку поверх exe (байты в .otorig).
          try { fs.copyFileSync(src, gameExe); } catch (e) { return false; }
        }
      }
    } else {
      // Заглушка уже стоит: .otorig — наш оригинал; обновляем заглушку при смене.
      try { if (fs.existsSync(orig) && !sameFileContent(gameExe, src)) fs.copyFileSync(src, gameExe); } catch (e) { /* noop */ }
    }
    const dir = path.join(path.dirname(gameExe), '_OtScripts');
    fs.mkdirSync(dir, { recursive: true });
    const txt = 'mkxp=' + mk + '\ncwd=' + path.dirname(gameExe) + '\ngameexe=' + gameExe + '\n';
    fs.writeFileSync(path.join(dir, 'ot_launch.txt'), txt, 'utf8');
    return true;
  } catch (e) { return false; }
}

// 0.87-фикс (аудит): mkxp.json игры может содержать комментарии (mkxp-z их
// допускает) — строгий JSON.parse падал, и настройки игры в mkxp.json терялись
// при перезаписи. Снимаем // и /* */ вне строк, затем хвостовые запятые;
// при неудаче — null (вызывающий берёт {}).
function parseJsonLoose(text) {
  const src = String(text == null ? '' : text);
  try { return JSON.parse(src); } catch (e) { /* пробуем мягче */ }
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') {
        if (i + 1 < src.length) { out += src[i + 1]; i += 2; continue; }
      } else if (c === '"') { inStr = false; }
      i++;
      continue;
    }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  out = out.replace(/,\s*([}\]])/g, '$1');
  try { return JSON.parse(out); } catch (e2) { return null; }
}

// Пути RTP для mkxp-z: валидные из конфига игры + установленный на Windows
// RTP (Common Files\Enterbrain\RGSS*). Несуществующие и мобильные пути отбрасываются.
function rgssRtpPaths(rgssVer, origCfg) {
  const out = [];
  const add = (p) => {
    const str = String(p == null ? '' : p).trim();
    if (!str) return;
    if (/^\/(storage|data)\//.test(str)) return; // Android-пути MTool
    let ok = false;
    try { ok = fs.existsSync(str) && fs.statSync(str).isDirectory(); } catch (e) { ok = false; }
    if (!ok) return;
    const norm = str.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!out.includes(norm)) out.push(norm);
  };
  const origRtp = (origCfg && Array.isArray(origCfg.RTP)) ? origCfg.RTP : [];
  for (const p of origRtp) add(p);
  const roots = [];
  for (const env of ['ProgramFiles(x86)', 'ProgramFiles']) {
    try { if (process.env[env]) roots.push(path.join(process.env[env], 'Common Files', 'Enterbrain')); } catch (e) { /* noop */ }
  }
  const SUB = { 1: ['RGSS', 'Standard'], 2: ['RGSS2', 'RPGVX'], 3: ['RGSS3', 'RPGVXAce'] };
  const sub = SUB[rgssVer] || SUB[3];
  for (const r of roots) add(path.join(r, sub[0], sub[1]));
  return out;
}
function installRgssHook(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  const dataDir = path.join(gameRoot, 'Data');
  if (!fs.existsSync(dataDir)) return null;
  let hasRx = false;
  let hasRxVdata2 = false;
  let rgssVer = 3;
  try {
    const files = fs.readdirSync(dataDir);
    hasRx = files.some(f => /\.(rvdata2?|rxdata)$/i.test(f));
    hasRxVdata2 = files.some(f => /\.rvdata2$/i.test(f));
    // версия RGSS по типам данных: rxdata — XP (1), rvdata — VX (2), rvdata2 — VX Ace (3)
    if (files.some(f => /\.rvdata2$/i.test(f))) rgssVer = 3;
    else if (files.some(f => /\.rvdata$/i.test(f))) rgssVer = 2;
    else if (files.some(f => /\.rxdata$/i.test(f))) rgssVer = 1;
  } catch (e) { return null; }
  if (!hasRx) return null;
  const src = path.join(otDir, 'hooks', 'rgss', 'ot_hook.rb');
  if (!fs.existsSync(src)) return null;
  const dir = path.join(gameRoot, '_OtScripts');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, path.join(dir, 'ot_hook.rb'));
  writeHookConfig(dir, otDir, gameExe);
  // mkxp-z читает конфиг mkxp.json из cwd (каталога игры) — позиционный
  // аргумент игнорируется. Поэтому мержим наш хук в postloadScript игры
  // (бэкап оригинала — mkxp.json.otbak), а путь отдаём и аргументом.
  const HOOK_REL = '_OtScripts/ot_hook.rb';
  const mkxpCfgPath = path.join(gameRoot, 'mkxp.json');
  let raw = null;
  try { raw = fs.readFileSync(mkxpCfgPath, 'utf8'); } catch (e) { raw = null; }
  let cfgObj = {};
  try {
    const parsed = parseJsonLoose(raw || '{}');
    // mkxp.json может содержать не объект (null/массив/строка) — битый
    // конфиг не должен ронять установку хука.
    cfgObj = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  } catch (e) { cfgObj = {}; }
  if (!Array.isArray(cfgObj.preloadScript)) cfgObj.preloadScript = [];
  if (!Array.isArray(cfgObj.postloadScript)) cfgObj.postloadScript = [];
  // rgssVersion: 0 (авто-определение) у mkxp-z иногда ошибается (RGSS3-игра
  // под RGSS1-биндингами виснет, скрипты не исполняются). rvdata2 = VX Ace = 3.
  cfgObj.rgssVersion = rgssVer;   // 1 = XP, 2 = VX, 3 = VX Ace (см. данные выше)
  // 0.89 QA-раунд 4: RTP. Мобильный mkxp.json указывает на /storage/emulated/0/…
  // (на Windows такого пути нет), но игры, которым нужен установленный RTP
  // (VX Ace: Graphics/Tilesets/World_A1 и т.п.), без него падают в Scene_Map.
  // Оставляем существующие валидные пути и добавляем RTP из Common Files\Enterbrain.
  {
    let origCfg = cfgObj;
    try {
      const bakP = mkxpCfgPath + '.otbak';
      if (fs.existsSync(bakP)) {
        const pj = parseJsonLoose(fs.readFileSync(bakP, 'utf8'));
        if (pj && typeof pj === 'object' && !Array.isArray(pj)) origCfg = pj;
      }
    } catch (e) { /* используем текущий конфиг */ }
    cfgObj.RTP = rgssRtpPaths(rgssVer, origCfg);
    cfgObj.midiSoundFont = '';
    try {
      const origFont = String((origCfg && origCfg.midiSoundFont) || '');
      if (origFont && !/^\/storage\//.test(origFont) && fs.existsSync(origFont)) cfgObj.midiSoundFont = origFont;
    } catch (e) { /* noop */ }
  }
  // Хук в preload: поток-ожидалка патчит Game_Message, когда он появится.
  // Наследованный preload-список оригинала (win32ext-*-wrap.rb и пр.)
  // рассчитан на мобильный mkxp и роняет игру (libtktk_bitmap.so) —
  // заменяем список только нашим хуком.
  cfgObj.preloadScript = [HOOK_REL];
  cfgObj.postloadScript = [];
  if (raw !== null && !raw.includes('_OtScripts/ot_hook.rb')) {
    // Конфиг без нашего хука — оригинал (возможно, после обновления игры).
    // Бэкап обновляем с ротацией старого mkxp.json.otbak.<ts>.
    const bres = createHookBackup(mkxpCfgPath, { op: 'rgss-mkxp', mode: 'rotate-primary' });
    recordBackupResult(gameExe, bres, 'rgss');
  }
  cfgObj.execName = 'OtGame';
  // stdlib mkxp-z (net/http и пр.) не в дефолтном load path — добавляем
  // абсолютным путём из rubyLoadpath, иначе require падает LoadError.
  const stdlibDir = path.join(otDir, 'runtime', 'mkxp-z', 'stdlib');
  if (fs.existsSync(stdlibDir)) {
    if (!Array.isArray(cfgObj.rubyLoadpath)) cfgObj.rubyLoadpath = [];
    const sp = stdlibDir.replace(/\\/g, '/');
    // Пути от прежних расположений программы не копим.
    cfgObj.rubyLoadpath = cfgObj.rubyLoadpath.filter(p => p === sp || !/runtime\/mkxp-z\/stdlib$/.test(String(p)));
    if (!cfgObj.rubyLoadpath.includes(sp)) cfgObj.rubyLoadpath.push(sp);
  }
  // Game.ini игры — UTF-16LE, а INI-парсер mkxp-z его не читает
  // (game.scripts пуст → RGSS-поток виснет, preload не исполняется).
  // Пишем отдельный OtGame.ini (ASCII) для mkxp-z; нативный Game.exe
  // продолжает читать свой Game.ini.
  const iniPath = path.join(gameRoot, 'OtGame.ini');
  const INI_BY_VER = {
    1: { scripts: 'Data/Scripts.rxdata', lib: 'System/RGSS104E.dll' },
    2: { scripts: 'Data/Scripts.rvdata', lib: 'System/RGSS202E.dll' },
    3: { scripts: 'Data/Scripts.rvdata2', lib: 'System/RGSS301.dll' }
  };
  const iv = INI_BY_VER[rgssVer] || INI_BY_VER[3];
  // 0.91 (B1-VX): Ruby 1.8-грамматика `Foo.new (a, b)` в классических
  // Scripts.rxdata/rvdata не парсится Ruby 3.1 mkxp-z. Пишем исправленную
  // копию Data/Scripts.ot.<ext> и подставляем её в OtGame.ini (оригинал цел).
  let scriptsRel = iv.scripts;
  try {
    if (rgssVer === 1 || rgssVer === 2) {
      const rgs = require('./rgssscripts').prepareClassicScripts(gameRoot, rgssVer);
      if (rgs && rgs.rel) scriptsRel = rgs.rel;
      if (rgs && rgs.patched) console.log('[rgss] скрипты игры: исправлено замен ' + (rgs.stats ? rgs.stats.replacements : '?') + ' (Ruby 1.8 -> 3.1), ' + rgs.rel);
      // 0.91: копию скриптов вносим в манифест — RemoveOpenTranslator удалит
      // её вместе с хуком (оригинальный Scripts.<ext> не изменялся).
      if (rgs && rgs.dst && fs.existsSync(rgs.dst)) {
        try { manifestAddFile(gameExe, rgs.dst, 'created', 'rgss'); } catch (eMan) { /* noop */ }
      }
    }
  } catch (eScr) { /* исправление скриптов — опция, оригинал не трогаем */ }
  const iniBody = '[Game]\r\nTitle=Ot\r\nScripts=' + scriptsRel + '\r\nRTP=\r\nLibrary=' + iv.lib + '\r\n';
  fs.writeFileSync(iniPath, iniBody, 'utf8');
  fs.writeFileSync(mkxpCfgPath, JSON.stringify(cfgObj, null, 1), 'utf8');
  // mkxp-z читает конфиг из каталога своего exe (не cwd): пишем мерженый
  // конфиг и туда, с явным gameFolder на игру. Бэкап зип-дефолта — один раз.
  const playerDir = path.join(otDir, 'runtime', 'mkxp-z');
  const playerCfg = path.join(playerDir, 'mkxp.json');
  if (fs.existsSync(playerDir)) {
    try {
      // Бэкап зип-дефолта — только если файл реально есть: иначе copyFileSync
      // бросал ENOENT и мерженый конфиг в runtime не записывался вовсе.
      if (fs.existsSync(playerCfg) && !fs.existsSync(playerCfg + '.zipdefault')) {
        fs.copyFileSync(playerCfg, playerCfg + '.zipdefault');
      }
      const pCfg = Object.assign({}, cfgObj, { gameFolder: gameRoot.replace(/\\/g, '/') });
      fs.writeFileSync(playerCfg, JSON.stringify(pCfg, null, 1), 'utf8');
    } catch (e) { /* runtime не установлен — не страшно */ }
  }
  // Лаунчер вместо exe: прямой запуск Game.exe → mkxp-z + хук.
  try { installRgssLauncher(gameExe, otDir); } catch (e) { /* лаунчер — опция */ }
  const cfgPath = mkxpCfgPath;
  // 0.90: манифест установки (наши файлы и бэкапы с sha256).
  {
    const eng = 'rgss';
    const otScripts = path.join(gameRoot, '_OtScripts');
    manifestAddFile(gameExe, path.join(otScripts, 'ot_hook.rb'), 'hook', eng);
    manifestAddFile(gameExe, path.join(otScripts, 'ot_hook_config.json'), 'config', eng);
    manifestAddFile(gameExe, path.join(otScripts, 'ot_launch.txt'), 'config', eng);
    manifestAddFile(gameExe, iniPath, 'created', eng);
    const mkBak = mkxpCfgPath + '.otbak';
    if (fs.existsSync(mkBak)) manifestAddBackup(gameExe, mkBak, eng);
    if (fs.existsSync(mkxpCfgPath)) {
      manifestAddFile(gameExe, mkxpCfgPath, fs.existsSync(mkBak) ? 'modified' : 'created', eng);
    }
    const otorig = String(gameExe) + '.otorig';
    if (fs.existsSync(otorig)) manifestAddBackup(gameExe, otorig, eng);
    if (isOtRgssLauncher(gameExe)) manifestAddFile(gameExe, gameExe, 'launcher', eng);
  }
  return { config: cfgPath, gameRoot: gameRoot };
}

// Путь к плееру mkxp-z (runtime/mkxp-z/Game.x86_64.exe), если он установлен.
function findMkxp(otDir) {
  const p = path.join(otDir, 'runtime', 'mkxp-z', 'Game.x86_64.exe');
  return fs.existsSync(p) ? p : null;
}

// Хук NW.js/HTML-игр: тег после <body> в index.html + копия hook-файла.
// Детект: index.html в корне игры или в www/; не MV/MZ (нет js/rpg_objects.js,
// rmmz_objects.js, rmmz_core.js), не Ren'Py (нет renpy/ и game/*.rpy).
// package.json НЕ требуется — хук покрывает и html5/electron-сборки.
// 0.91 (B5): определить Tauri/WebView2-приложение по строкам в exe
// (WebView2Loader / tauri+webview). Нужно, чтобы не ставить бесполезный
// HTML-хук в www/index.html (Tauri читает встроенные ассеты, не файлы).
function isTauriWebviewExe(exe) {
  try {
    const p = String(exe || '');
    if (!p || !fs.existsSync(p)) return false;
    const st = fs.statSync(p);
    if (!st.isFile() || st.size < 1000) return false;
    const len = Math.min(st.size, 14 * 1024 * 1024);
    const fd = fs.openSync(p, 'r');
    let buf;
    try { buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, 0); }
    finally { try { fs.closeSync(fd); } catch (e) { /* noop */ } }
    const s = buf.toString('latin1').toLowerCase();
    if (s.indexOf('webview2') >= 0) return true;
    return s.indexOf('tauri') >= 0 && (s.indexOf('wry') >= 0 || s.indexOf('tao') >= 0 || s.indexOf('webview') >= 0);
  } catch (e) { return false; }
}

function installNwHook(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  let webDir = null;
  for (const cand of [gameRoot, path.join(gameRoot, 'www')]) {
    if (!fs.existsSync(path.join(cand, 'index.html'))) continue;
    const isMv = fs.existsSync(path.join(cand, 'js', 'rpg_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_objects.js')) ||
                 fs.existsSync(path.join(cand, 'js', 'rmmz_core.js'));
    const isRenpy = fs.existsSync(path.join(gameRoot, 'renpy')) ||
                    fs.existsSync(path.join(gameRoot, 'game', 'script.rpy'));
    if (isMv || isRenpy) continue;
    webDir = cand;
    break;
  }
  if (!webDir) return null;
  // 0.91 (B5): Tauri/WebView2-приложения встраивают веб-ассеты в exe и не
  // читают изменённый www/index.html — файловый HTML-хук
  // для них не работает. Не трогаем файлы игры и честно не ставим хук;
  // launch-ответ покажет предупреждение (см. index.js).
  if (isTauriWebviewExe(gameExe)) return null;
  const src = path.join(otDir, 'hooks', 'nw', 'ot_hook.js');
  if (!fs.existsSync(src)) return null;
  const dst = path.join(webDir, 'ot_hook.js');
  fs.copyFileSync(src, dst);
  const wc = writeHookConfig(webDir, otDir, gameExe);
  // 0.91: дублируем адрес/токен/exe прямо в index.html (window.__OT_HOOK_CONFIG__).
  // В Tauri/WebView2 и Electron без Node у хука нет require('process')/fs,
  // поэтому без встроенного конфига он стучался в 37883 без токена.
  let InjLine = '';
  try {
    const injCfg = JSON.stringify({
      bridge: wc.bridge || '', hookToken: wc.hookToken || '',
      gameExe: wc.gameExe || gameExe, version: HOOK_VERSION
    }).replace(/</g, '\\u003c');
    InjLine = '    <script type="text/javascript">window.__OT_HOOK_CONFIG__=' + injCfg + ';</script>';
  } catch (eInj) { InjLine = ''; }
  const idxPath = path.join(webDir, 'index.html');
  let html = fs.readFileSync(idxPath, 'utf8');
  let changed = false;
  const hadHook = html.includes('ot_hook.js');
  {
    const mt = disableLegacyMtoolHtml(html);
    if (mt.changed) { html = mt.html; changed = true; }
  }
  // встроенный конфиг: обновляем существующий или вставим перед ot_hook.js
  if (InjLine) {
    const reInj = /[ \t]*<script\b[^>]*>\s*window\.__OT_HOOK_CONFIG__\s*=[\s\S]*?<\/script>[ \t]*\r?\n?/;
    if (reInj.test(html)) {
      const next = html.replace(reInj, InjLine + '\n');
      if (next !== html) { html = next; changed = true; }
    }
  }
  if (!html.includes('ot_hook.js')) {
    const lines = html.split('\n');
    const out = [];
    let inserted = false;
    for (const ln of lines) {
      out.push(ln);
      if (!inserted && /^<body[^>]*>\s*$/i.test(ln.trim())) {
        if (InjLine && !html.includes('__OT_HOOK_CONFIG__')) out.push(InjLine);
        out.push('    <script type="text/javascript" src="ot_hook.js"></script>');
        inserted = true;
      }
    }
    if (!inserted) {
      if (InjLine) out.push(InjLine);
      out.push('    <script type="text/javascript" src="ot_hook.js"></script>');
    }
    html = out.join('\n');
    changed = true;
  } else if (InjLine && !html.includes('__OT_HOOK_CONFIG__')) {
    // хук уже стоял (0.90) — вставляем конфиг строкой выше тега хука
    const lines = html.split('\n');
    const out = [];
    let done = false;
    for (const ln of lines) {
      if (!done && /src\s*=\s*["'][^"']*ot_hook\.js/.test(ln)) { out.push(InjLine); done = true; }
      out.push(ln);
    }
    html = out.join('\n');
    changed = true;
  }
  if (changed) {
    // Бэкап оригинала — ДО записи (ротация старого index.html.otbak.<ts>).
    if (!hadHook || !fs.existsSync(idxPath + '.otbak')) {
      const bres = createHookBackup(idxPath, { op: 'nw-index', mode: 'rotate-primary' });
      recordBackupResult(gameExe, bres, 'nw');
    }
    fs.writeFileSync(idxPath, html, 'utf8');
  }
  manifestAddFile(gameExe, dst, 'hook', 'nw');
  manifestAddFile(gameExe, path.join(webDir, 'ot_hook_config.json'), 'config', 'nw');
  manifestAddFile(gameExe, idxPath, 'modified', 'nw');
  return dst;
}

// Бэкап сохранений перед запуском: каталоги Save/saves/savedata и
// файлы Save*.{rxdata,rvdata,rvdata2}, *.lsd, *.lcd, *.sav, *.ksd, *.kdt, *.kep
// копируются в data/backups/<key>/<timestamp>/; хранится 5 последних снапшотов.
function backupSaves(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  const key = crypto.createHash('sha1').update(gameExe.toLowerCase()).digest('hex').slice(0, 12);
  const dstRoot = path.join(otDir, 'data', 'backups', key);
  const found = [];
  for (const d of ['Save', 'saves', 'savedata', 'SaveData']) {
    const p = path.join(gameRoot, d);
    try { if (fs.statSync(p).isDirectory()) found.push(p); } catch (e) { /* нет */ }
  }
  let ents = [];
  try { ents = fs.readdirSync(gameRoot); } catch (e) { return null; }
  const res = [/^Save\d+\.(rxdata|rvdata|rvdata2)$/i, /\.lsd$/i, /\.lcd$/i, /\.sav$/i, /\.ksd$/i, /\.kdt$/i, /\.kep$/i];
  for (const f of ents) if (res.some(re => re.test(f))) found.push(path.join(gameRoot, f));
  if (!found.length) return null;
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  // Два бэкапа в одну миллисекунду не должны сливаться в один снапшот.
  let dst = path.join(dstRoot, ts);
  for (let i = 1; fs.existsSync(dst); i++) dst = path.join(dstRoot, ts + '-' + i);
  fs.mkdirSync(dst, { recursive: true });
  for (const p of found) {
    try {
      if (fs.statSync(p).isDirectory()) fs.cpSync(p, path.join(dst, path.basename(p)), { recursive: true });
      else fs.copyFileSync(p, path.join(dst, path.basename(p)));
    } catch (e) { /* пропускаем недочитаемые */ }
  }
  const snaps = fs.readdirSync(dstRoot).sort();
  for (const s of snaps.slice(0, Math.max(0, snaps.length - 5))) {
    fs.rmSync(path.join(dstRoot, s), { recursive: true, force: true });
  }
  return dst;
}

// Установить хук Ren'Py в папку игры (аналог patch.rpy у оригинала).
// Копируется, если отсутствует или отличается от нашего.
// Конфиг автозапуска моста: хук при прямом запуске игры (ярлык/exe, без
// программы) сам поднимает сервер: node <otDir>/server/index.js --port=… 
// --no-browser. Пишется рядом с хуком при каждой установке (путь node.exe —
// текущий процесс). Никогда не бросает.
// 0.87-фикс (аудит): параметры моста для прямого запуска игры (ярлык/exe, без
// программы). Хук читает их из ot_hook_config.json: bridge — адрес сервера
// (нестандартный порт), hookToken — токен X-OT-Hook этой игры (иначе после
// того, как сервер уже верифицировал хук при запуске через программу, прямой
// запуск без заголовка получал 403 и перевод не работал).
// 0.89 QA-раунд 4: фактический порт работающего сервера (важно при запуске с
// --port=N: config.json может хранить другой порт, и хуки RGSS/Ren'Py/NW писали
// себе неверный bridge и не находили сервер).
let runtimeBridgePort = 0;
function setBridgePort(p) {
  const n = Number(p) || 0;
  if (n > 0) runtimeBridgePort = n;
}
function hookRuntimeInfo(gameExe) {
  const out = { version: HOOK_VERSION };
  try {
    const root = path.join(__dirname, '..');
    const dataDir = path.join(root, 'data');
    let port = runtimeBridgePort || 37883;
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
      if (!runtimeBridgePort) port = Number(cfg && cfg.port) || 37883;
    } catch (e) { /* нет конфига — дефолтный порт 37883 */ }
    out.bridge = 'http://127.0.0.1:' + port;
    if (gameExe) {
      try {
        const sec = String(fs.readFileSync(path.join(dataDir, 'hook-secret'), 'utf8')).trim();
        if (/^[a-f0-9]{32,}$/.test(sec)) {
          const norm = String(gameExe).trim().toLowerCase().replace(/\//g, '\\');
          out.hookToken = require('crypto').createHash('sha256').update(sec + '\n' + norm, 'utf8').digest('hex').slice(0, 32);
        }
      } catch (e) { /* секрета ещё нет (сервер не запускался) */ }
    }
  } catch (e) { /* noop */ }
  return out;
}

// 0.90 (P1-5): вызов writeHookConfig без gameExe (например, периодическое
// обновление хуков) не должен терять hookToken. Восстанавливаем exe из
// прошлого ot_hook_config.json или по ближайшему .exe вверх по каталогу.
function inferGameExeFromDir(dir) {
  try {
    let cur = path.resolve(String(dir || ''));
    for (let i = 0; i < 6; i++) {
      let ents = [];
      try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { ents = []; }
      const exes = ents.filter(e => e.isFile() && /\.exe$/i.test(e.name))
        .map(e => e.name).sort((a, b) => a.localeCompare(b));
      if (exes.length) {
        const pick = exes.find(n => /^game.*\.exe$/i.test(n)) || exes[0];
        return path.join(cur, pick);
      }
      const up = path.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  } catch (e) { /* noop */ }
  return null;
}

function writeHookConfig(dir, otDir, gameExe) {
  const out = { ok: false, version: HOOK_VERSION, file: path.join(String(dir || ''), 'ot_hook_config.json') };
  try {
    if (!dir) { out.error = 'no-dir'; return out; }
    const cfgFile = path.join(dir, 'ot_hook_config.json');
    let existing = null;
    try { existing = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) { existing = null; }
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) existing = null;
    let exe = gameExe || (existing && typeof existing.gameExe === 'string' && existing.gameExe) || inferGameExeFromDir(dir);
    const cfg = { otDir: otDir, nodeExe: process.execPath, v: 1, version: HOOK_VERSION };
    try {
      const rt = hookRuntimeInfo(exe);
      if (rt.bridge) cfg.bridge = rt.bridge;
      if (rt.hookToken) cfg.hookToken = rt.hookToken;
      else if (existing && typeof existing.hookToken === 'string' && existing.hookToken) cfg.hookToken = existing.hookToken;
    } catch (eRt) {
      if (existing && typeof existing.hookToken === 'string' && existing.hookToken) cfg.hookToken = existing.hookToken;
    }
    if (exe) cfg.gameExe = String(exe);
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 1), 'utf8');
    out.ok = true;
    out.bridge = cfg.bridge || null;
    out.hookToken = cfg.hookToken || null;
    out.gameExe = cfg.gameExe || null;
    out.tokenPreserved = !!(existing && existing.hookToken && existing.hookToken === cfg.hookToken);
    return out;
  } catch (e) {
    out.error = String(e && e.message || e);
    return out;
  }
}

function installRenpyHook(gameExe, otDir) {
  const gameDir = path.dirname(gameExe);
  const gamePath = path.join(gameDir, 'game');
  // Ren'Py: renpy/ рядом или .rpy/.rpyc в game/. Одного существования
  // папки game/ мало — она бывает у игр других движков (ложный хук).
  let hasRpy = false;
  try { hasRpy = fs.readdirSync(gamePath).some(f => /\.rpy[cm]?$/i.test(f)); } catch (e) { hasRpy = false; }
  const isRenpy = fs.existsSync(path.join(gameDir, 'renpy')) || hasRpy;
  if (!isRenpy) return null;
  const src = path.join(otDir, 'hooks', 'renpy', 'ot_hook.rpy');
  const dst = path.join(gameDir, 'game', 'ot_hook.rpy');
  if (!fs.existsSync(src)) return null;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  writeHookConfig(path.dirname(dst), otDir, gameExe);
  const cur = fs.existsSync(dst) ? fs.readFileSync(dst, 'utf8') : null;
  const next = fs.readFileSync(src, 'utf8');
  if (cur !== next) fs.writeFileSync(dst, next, 'utf8');
  manifestAddFile(gameExe, dst, 'hook', 'renpy');
  manifestAddFile(gameExe, path.join(gameDir, 'game', 'ot_hook_config.json'), 'config', 'renpy');
  return dst;
}

// Авто-импорт документа перевода: lastLoadedTrsFile из папки игры
// (открытый формат ManualTransFile*.json — см. FEATURES.md).
function importTrsDocForGame(gameExe, trsCache, from, to) {
  const gameDir = path.dirname(gameExe);
  const lf = path.join(gameDir, 'lastLoadedTrsFile');
  if (!fs.existsSync(lf)) return 0;
  let name = '';
  try { name = fs.readFileSync(lf, 'utf8').trim(); } catch (e) { return 0; }
  if (!name) return 0;
  // Имя документа берётся из файла в папке игры — не даём ему вывести
  // чтение за пределы папки игры ('..', абсолютный путь, чужой диск).
  const inside = (base, rel) => {
    const full = path.resolve(base, rel);
    const r = path.relative(path.resolve(base), full);
    return r && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r) ? full : null;
  };
  let docPath = inside(gameDir, name);
  if (!docPath || !fs.existsSync(docPath)) docPath = inside(path.join(gameDir, 'game'), name);
  if (!docPath || !fs.existsSync(docPath)) return 0;
  let doc;
  try { doc = JSON.parse(fs.readFileSync(docPath, 'utf8')); } catch (e) { return 0; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 0;
  // putMany одним проходом (а не put() на каждую строку — это O(n^2) I/O).
  const entries = [];
  for (const k of Object.keys(doc)) {
    const dst = doc[k];
    if (typeof dst === 'string' && dst) entries.push({ src: k, dst: dst });
  }
  if (!entries.length) return 0;
  trsCache.putMany(gameExe, entries, from, to);
  return entries.length;
}

// Сгенерировать StartWithTool.bat в папке игры. Возвращает путь к bat.
function generateBat(gameExe, otDir, port) {
  const gameDir = path.dirname(gameExe);
  const nodeExe = process.execPath; // абсолютный путь к node.exe этой машины
  const idx = path.join(otDir, 'server', 'index.js');
  // Порт НЕ зашиваем в файл: сервер берёт его из настроек (data/config.json,
  // поле port; по умолчанию 37883). Если порт поменяют в приложении —
  // файл запуска продолжит работать; если сервер уже запущен на этом порту,
  // новый процесс делегирует запуск работающему (EADDRINUSE → postLaunch).
  const helper = path.join(otDir, 'tools', 'launch-hidden.js');
  // Экранирование путей для bat: символ % в литерале set "..." cmd съел бы
  // как переменную (папка «C 100%» → «C 100», игра не находится) → %%.
  const batLit = (v) => String(v).replace(/"/g, '').replace(/%/g, '%%');
  const content = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    'rem Сгенерировано OpenTranslator. Запуск игры через мост перевода.',
    'rem Повторный запуск: просто двойной клик по этому файлу.',
    'set \"NODE_EXE=' + batLit(nodeExe) + '\"',
    'set \"OT_IDX=' + batLit(idx) + '\"',
    'set \"GAME_EXE=' + batLit(gameExe) + '\"',
    'set \"OT_GAME_EXE=%GAME_EXE%\"',
    'rem Сервер стартует скрыто (detached + windowsHide) — окно консоли не остаётся.',
    '\"%NODE_EXE%\" \"' + batLit(helper) + '\" \"%OT_IDX%\" \"%GAME_EXE%\"',
    'if errorlevel 1 pause',
    ''
  ].join('\r\n');
  const batPath = path.join(gameDir, 'StartWithTool.bat');
  fs.writeFileSync(batPath, content, 'utf8');
  // Рядом — файл удаления инструмента из этой игры: откатывает все изменения
  // (хуки/конфиги/перевод: *.otbak → оригинал, ot-tr, лаунчер RGSS и пр.).
  try {
    const rmContent = [
      '@echo off',
      'chcp 65001 >nul',
      'setlocal',
      'rem Сгенерировано OpenTranslator. Удаляет инструмент из этой игры:',
      'rem восстанавливает оригиналы (*.otbak), убирает хуки, конфиги и ot-tr.',
      'set \"NODE_EXE=' + batLit(nodeExe) + '\"',
      'set \"OT_DIR=' + batLit(otDir) + '\"',
      '\"%NODE_EXE%\" \"%OT_DIR%\\tools\\remove-from-game.js\" \"%OT_DIR%\" \"%~dp0' + batLit(path.basename(gameExe)) + '\"',
      // Ошибка (файл занят) — bat остаётся, чтобы повторить.
      'if errorlevel 1 (pause & exit /b 1)',
      'echo.',
      'pause',
      'del \"%~f0\" >nul 2>&1',
      ''
    ].join('\r\n');
    fs.writeFileSync(path.join(gameDir, 'RemoveOpenTranslator.bat'), rmContent, 'utf8');
  } catch (e) { /* папка read-only и т.п. */ }
  return batPath;
}

// ============================================================
// Удаление OpenTranslator из конкретной игры (RemoveOpenTranslator.bat):
//   1) *.otbak возвращаются на место только если текущий файл — наш
//      (sha256 совпадает с манифестом/нашим файлом) либо оригинала нет;
//      иначе skipped (newer-than-backup/foreign) — обновлённый файл игры
//      не перетирается устаревшим бэкапом;
//   2) удаляются наши файлы: хуки (ot_hook.*), конфиги (ot_hook_config.json),
//      маркеры, шрифты, плагины Unity, ot-il2cpp-hook.md, melonloader_config.ini,
//      оверлейный pak UE, StartWithTool.bat и этот bat + манифест;
//   3) удаляются каталоги ot-tr (перевод/маркеры), _OtScripts (если опустел);
//   4) RGSS-лаунчер: Game.exe.otorig возвращается на место Game.exe только
//      если на месте наша заглушка (обновлённый exe игры не трогаем).
// opts: {dryRun, keepRemoveBat}. Возвращает
//   {restored:[{file,size,sha256,verified}], removed:[...], skipped:[{file,reason}],
//    failed:[{file,reason}], dryRun, ok}.
// ============================================================
function verifyBackupForRestore(bakPath, manifestBackup) {
  try {
    if (!fs.existsSync(bakPath)) return { ok: false, reason: 'missing' };
    const st = fs.statSync(bakPath);
    if (!st.isFile()) return { ok: false, reason: 'not-file' };
    if (st.size === 0) return { ok: false, reason: 'empty' };
    const buf = fs.readFileSync(bakPath);
    const sha = sha256Buf(buf);
    const mi = readBackupMeta(bakPath);
    if (mi.invalid) return { ok: false, reason: 'meta-corrupt' };
    if (mi.meta) {
      if (Number(mi.meta.size) !== buf.length || String(mi.meta.sha256) !== sha) {
        return { ok: false, reason: 'meta-mismatch' };
      }
    } else if (manifestBackup && manifestBackup.sha256) {
      if (Number(manifestBackup.size) !== buf.length || String(manifestBackup.sha256) !== sha) {
        return { ok: false, reason: 'manifest-mismatch' };
      }
    }
    return { ok: true, size: buf.length, sha256: sha, buf: buf };
  } catch (e) { return { ok: false, reason: 'read-error' }; }
}

// Атомарная запись оригинала из бэкапа + контрольное перечитывание sha256.
// При расхождении возвращает прежний файл (наш) как был.
function restoreOriginalSafely(orig, buf, expectedSha) {
  let prev = null;
  const existed = fs.existsSync(orig);
  if (existed) {
    try { prev = fs.readFileSync(orig); } catch (e) { return { ok: false, error: 'read-current' }; }
  }
  const dir = path.dirname(orig);
  const tmp = path.join(dir, '.' + path.basename(orig) + '.otrestore-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.tmp');
  try {
    fs.writeFileSync(tmp, buf);
    try { fs.renameSync(tmp, orig); }
    catch (e) {
      try { fs.unlinkSync(orig); fs.renameSync(tmp, orig); }
      catch (e2) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e3) { /* noop */ }
        // Если успели удалить текущий файл, но переименовать не вышло —
        // возвращаем прежнее содержимое (наш файл) обратно.
        if (existed && prev !== null) {
          try {
            if (!fs.existsSync(orig)) fs.writeFileSync(orig, prev);
          } catch (e4) { /* best-effort */ }
        }
        return { ok: false, error: 'rename' };
      }
    }
    const actual = fs.readFileSync(orig);
    const sha = sha256Buf(actual);
    if (sha !== expectedSha || actual.length !== buf.length) {
      try {
        if (existed && prev !== null) {
          const rb = tmp + '.rb';
          fs.writeFileSync(rb, prev);
          fs.renameSync(rb, orig);
        } else if (!existed) {
          fs.unlinkSync(orig);
        }
      } catch (e) { /* best-effort откат */ }
      return { ok: false, error: 'verify-failed' };
    }
    return { ok: true, size: actual.length, sha256: sha };
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
    return { ok: false, error: String(e && e.message || e) };
  }
}

function uninstallTool(gameExe, otDir, opts) {
  const o = opts || {};
  const dryRun = !!o.dryRun;
  const out = { restored: [], removed: [], skipped: [], failed: [] };
  const gameRoot = path.dirname(String(gameExe || ''));
  if (!gameExe || !fs.existsSync(gameRoot)) {
    out.ok = false; out.dryRun = dryRun; return out;
  }
  const rel = (p) => normRelPath(gameRoot, p);
  const pushFailed = (p, reason) => out.failed.push({
    file: typeof p === 'string' ? p : rel(p),
    reason: reason || 'error'
  });

  const manifest = readManifest(gameExe);
  const manifestFiles = new Map();
  const manifestBackups = new Map();
  const manifestOwned = new Map();
  const OWNED_ROLES = new Set(['hook', 'config', 'created', 'font', 'proxy', 'ue4ss-proxy', 'ue4ss-mod', 'mod']);
  if (manifest) {
    for (const f of manifest.files || []) {
      if (!f || !f.path) continue;
      const rp = String(f.path);
      manifestFiles.set(rp, String(f.sha256 || ''));
      if (OWNED_ROLES.has(String(f.role || ''))) manifestOwned.set(rp, String(f.sha256 || ''));
    }
    for (const b of manifest.backups || []) {
      if (b && b.path) manifestBackups.set(String(b.path), b);
    }
  }
  const manifestT = (manifest && Number(manifest.t)) || 0;

  // 1) .otbak → оригинал (с проверкой принадлежности файла и целостности бэкапа).
  const restoreBaks = (dir, depth) => {
    if (depth > 6) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { restoreBaks(full, depth + 1); continue; }
      if (!/\.otbak$/i.test(e.name)) continue;
      const orig = full.slice(0, -6);
      const relO = rel(orig);
      const relB = rel(full);
      try {
        const integ = verifyBackupForRestore(full, manifestBackups.get(relB));
        if (!integ.ok) {
          // Повреждённый/пустой бэкап не затирает текущий файл и не удаляется.
          pushFailed(relO, 'corrupt-backup:' + integ.reason);
          continue;
        }
        const origExists = fs.existsSync(orig);
        let curBuf = null, curStat = null, curSha = null;
        if (origExists) {
          try {
            curStat = fs.statSync(orig);
            curBuf = fs.readFileSync(orig);
            curSha = sha256Buf(curBuf);
          } catch (e) { curStat = null; }
        }
        let markerFile = false;
        const base = path.basename(orig).toLowerCase();
        if (origExists && curStat) {
          const mSha = manifestFiles.get(relO);
          let ours = false;
          if (mSha && curSha === mSha) ours = true;
          try {
            if (base === 'index.html') {
              markerFile = curBuf.toString('utf8').includes('ot_hook.js');
              if (markerFile) ours = true;
            } else if (base === 'mkxp.json') {
              markerFile = curBuf.toString('utf8').includes('_OtScripts/ot_hook.rb');
              if (markerFile) ours = true;
            }
          } catch (e) { /* бинарный/нечитаемый — не наш маркер */ }
          // 0.89-совместимость: наша подмена Managed/MonoMod.Utils.dll
          // (можно опознать по core-файлу из otDir) — восстанавливаем.
          if (!ours && base === 'monomod.utils.dll') {
            try {
              const corePath = path.join(otDir || path.join(__dirname, '..'), 'hooks', 'unity', 'bepinex', 'core', 'MonoMod.Utils.dll');
              if (sameFileContent(orig, corePath)) ours = true;
            } catch (e) { /* noop */ }
          }
          if (!ours && curSha === integ.sha256) ours = true; // файл не менялся с бэкапа
          if (!ours) {
            let reason = 'foreign';
            if (mSha) reason = 'newer-than-backup';
            else {
              const mi = readBackupMeta(full);
              const ref = manifestT || (mi.meta && Number(mi.meta.t)) || 0;
              let bakM = 0;
              try { bakM = fs.statSync(full).mtimeMs; } catch (e) { bakM = 0; }
              if ((ref && curStat.mtimeMs >= ref) || (bakM && curStat.mtimeMs > bakM)) reason = 'newer-than-backup';
            }
            out.skipped.push({ file: relO, reason: reason });
            // 0.89-совместимость: у игры без манифеста обновлённый чистый
            // index.html/mkxp.json — устаревший .otbak убираем, оригинал не трогаем.
            if (!manifest && ((base === 'index.html' && !markerFile) || (base === 'mkxp.json' && !markerFile))) {
              if (!dryRun) {
                try { fs.unlinkSync(full); removeBackupMeta(full); } catch (e) { /* noop */ }
              }
            }
            continue;
          }
        }
        if (dryRun) {
          out.restored.push({ file: relO, size: integ.size, sha256: integ.sha256, verified: false });
          continue;
        }
        const wr = restoreOriginalSafely(orig, integ.buf, integ.sha256);
        if (!wr.ok) { pushFailed(relO, wr.error || 'restore-failed'); continue; }
        try { fs.unlinkSync(full); } catch (e) { /* бэкап останется — не критично */ }
        removeBackupMeta(full);
        out.restored.push({ file: relO, size: wr.size, sha256: wr.sha256, verified: true });
      } catch (err) { pushFailed(relO, 'error'); }
    }
  };
  restoreBaks(gameRoot, 0);

  // 2) наши файлы.

  const NAMES = new Set([
    'ot_hook.js', 'ot_hook.rpy', 'ot_hook.rpyc', 'ot_hook.rb', 'ot_hook_config.json',
    'ot_hook_boot.txt', 'ot_hook_ok.json', 'ot_hook_init.txt', 'ot_hook_autostart.log',
    'ot_launch.txt', 'ot_font.ttf', 'otfont.ttf', 'otfont.ttf.otsrc',
    'ot_font.ttf.otsrc', 'ot_cyrillic.ttf.otsrc',
    'othook.dll', 'otautoplay.dll', 'plugin.cs', 'otmonoboot.dll',
    'ot-il2cpp-hook.md', 'melonloader_config.ini', 'ot_cyrillic.ttf',
    'opentranslator_1_p.pak', 'startwithtool.bat', 'removeopentranslator.bat', 'otgame.ini',
    'ot_hook_manifest.json'
  ]);
  const sweep = (dir, depth) => {
    if (depth > 5) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 4 && e.name.toLowerCase() === 'ot-tr') {
          if (dryRun) { out.removed.push(rel(full) + '/'); }
          else {
            try { fs.rmSync(full, { recursive: true, force: true }); out.removed.push(rel(full) + '/'); }
            catch (err) { pushFailed(full, 'rm-dir'); }
          }
          continue;
        }
        sweep(full, depth + 1);
        continue;
      }
      const low = e.name.toLowerCase();
      // bat удаления не трогаем, пока он выполняется: cmd читает его с диска.
      if (o.keepRemoveBat && low === 'removeopentranslator.bat') continue;
      // Plugin.cs — распространённое имя: удаляем только наш файл.
      if (low === 'plugin.cs') {
        try { if (!fs.readFileSync(full, 'utf8').includes('OtHook')) continue; } catch (err) { continue; }
      }
      const relF = rel(full);
      let remove = NAMES.has(low);
      if (!remove && manifestOwned.has(relF)) {
        try {
          if (sha256Buf(fs.readFileSync(full)) === manifestOwned.get(relF)) remove = true;
        } catch (err) { /* не прочитался — не трогаем */ }
      }
      if (remove) {
        if (dryRun) { out.removed.push(relF); }
        else {
          try { fs.unlinkSync(full); out.removed.push(relF); }
          catch (err) { pushFailed(relF, 'unlink'); }
        }
      }
    }
    // _OtScripts (RGSS) и Fonts (наши шрифты): удаляем каталог, если после чистки он пуст.
    const bname = path.basename(dir).toLowerCase();
    if (!dryRun && (bname === '_otscripts' || bname === 'fonts')) {
      try { if (fs.readdirSync(dir).length === 0) { fs.rmdirSync(dir); out.removed.push(rel(dir) + '/'); } } catch (e) { /* noop */ }
    }
  };
  sweep(gameRoot, 0);

  // 3) RGSS: вернуть оригинальный exe вместо лаунчера-заглушки (только если
  //    на месте наша заглушка; обновлённый игрой exe не перетираем).
  try {
    const orig = String(gameExe) + '.otorig';
    if (fs.existsSync(orig)) {
      const curExists = fs.existsSync(gameExe);
      const curIsStub = curExists && isOtRgssLauncher(gameExe);
      const relExe = rel(gameExe);
      if (curExists && !curIsStub) {
        // exe игры обновился (или подменён) — старый .otorig не наш файл.
        let reason = 'foreign';
        try {
          const st = fs.statSync(gameExe);
          let bakM = 0;
          try { bakM = fs.statSync(orig).mtimeMs; } catch (e) { bakM = 0; }
          if ((manifestT && st.mtimeMs >= manifestT) || (bakM && st.mtimeMs > bakM)) reason = 'newer-than-backup';
        } catch (e) { /* noop */ }
        out.skipped.push({ file: relExe, reason: reason });
      } else {
        const relO = rel(orig);
        const integ = verifyBackupForRestore(orig, manifestBackups.get(relO));
        if (!integ.ok) {
          pushFailed(relExe, 'corrupt-otorig:' + integ.reason);
        } else if (dryRun) {
          out.restored.push({ file: relExe, size: integ.size, sha256: integ.sha256, verified: false });
        } else {
          const wr = restoreOriginalSafely(String(gameExe), integ.buf, integ.sha256);
          if (!wr.ok) pushFailed(relExe, wr.error || 'restore-failed');
          else {
            try { fs.unlinkSync(orig); } catch (e) { /* noop */ }
            removeBackupMeta(orig);
            out.restored.push({ file: relExe, size: wr.size, sha256: wr.sha256, verified: true });
          }
        }
      }
    }
  } catch (e2) { pushFailed(path.basename(String(gameExe)) + '.otorig', 'error'); }

  // 4) mkxp.json, созданный нами с нуля (без бэкапа), ссылается на удалённый хук.
  try {
    const cfg = path.join(gameRoot, 'mkxp.json');
    if (fs.existsSync(cfg) && fs.readFileSync(cfg, 'utf8').includes('_OtScripts/ot_hook.rb')) {
      if (dryRun) out.removed.push('mkxp.json');
      else { fs.unlinkSync(cfg); out.removed.push('mkxp.json'); }
    }
  } catch (e) { pushFailed('mkxp.json', 'error'); }

  // 5) наши загрузчики (BepInEx / MelonLoader / UE4SS).
  try { removeLoaders(gameRoot, otDir || path.join(__dirname, '..'), out, dryRun); }
  catch (e) { pushFailed('mod loader', 'error'); }

  out.ok = out.failed.length === 0;
  out.dryRun = dryRun;
  return out;
}

// removeHooks — безопасное удаление хуков/откат бэкапов (контракт 0.90);
// поддерживает dryRun (план без изменений на диске).
function removeHooks(gameExe, otDir, opts) {
  return uninstallTool(gameExe, otDir, opts || {});
}

// Убирает загрузчик модов, только если это наша копия (прокси-DLL побайтно
// совпадает) и пользователь не держит в нём чужие плагины.
function removeLoaders(gameRoot, otDir, out, dryRun) {
  const rel = (p) => normRelPath(gameRoot, p) || path.basename(p);
  const pushFail = (p, reason) => out.failed.push({
    file: typeof p === 'string' ? p : rel(p),
    reason: reason || 'error'
  });
  const list = (d) => { try { return fs.readdirSync(d); } catch (e) { return []; } };
  const rm = (p) => {
    if (!fs.existsSync(p)) return;
    if (dryRun) { out.removed.push(rel(p)); return; }
    try { fs.rmSync(p, { recursive: true, force: true }); out.removed.push(rel(p)); }
    catch (e) { pushFail(p, 'rm'); }
  };
  const rmIfEmpty = (d) => {
    if (dryRun) return;
    try { fs.rmdirSync(d); } catch (e) { /* не пуст / нет */ }
  };
  const hasDll = (d) => list(d).some(f => /\.dll$/i.test(f));
  const hooks = path.join(otDir, 'hooks');
  const unityDir = path.join(hooks, 'unity');

  // BepInEx
  const wh = path.join(gameRoot, 'winhttp.dll');
  const bep = path.join(gameRoot, 'BepInEx');
  const bepOurs = ['winhttp.dll', 'winhttp_x86.dll']
    .some(n => sameFileContent(wh, path.join(unityDir, 'bepinex', n)));
  if (bepOurs && !hasDll(path.join(bep, 'plugins')) && !hasDll(path.join(bep, 'patchers'))) {
    rm(wh); rm(path.join(gameRoot, 'doorstop_config.ini')); rm(bep);
  }

  // MelonLoader
  const mlProxy = path.join(unityDir, 'melonloader', 'winhttp.dll');
  const ours = ['winhttp.dll', 'version.dll']
    .map(n => path.join(gameRoot, n)).filter(p => sameFileContent(p, mlProxy));
  const mods = path.join(gameRoot, 'Mods');
  if (ours.length && !hasDll(mods)) {
    ours.forEach(rm);
    rm(path.join(gameRoot, 'MelonLoader'));
    const readme = path.join(mods, 'README.md');
    if (sameFileContent(readme, path.join(unityDir, 'melonloader', 'Mods', 'README.md'))) rm(readme);
    ['Mods', 'Plugins', 'UserData', 'UserLibs'].forEach(n => rmIfEmpty(path.join(gameRoot, n)));
  }

  // UE4SS лежит рядом с shipping-exe (…/Binaries/Win64).
  const vendor = path.join(hooks, 'ue', 'ue4ss');
  const known = new Set(list(path.join(vendor, 'ue4ss', 'Mods')));
  const walk = (dir, depth) => {
    const proxy = path.join(dir, 'dwmapi.dll');
    if (sameFileContent(proxy, path.join(vendor, 'dwmapi.dll'))) {
      const foreign = list(path.join(dir, 'ue4ss', 'Mods')).some(m => !known.has(m));
      if (!foreign) { rm(proxy); rm(path.join(dir, 'ue4ss')); }
    }
    if (depth >= 4) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) if (e.isDirectory()) walk(path.join(dir, e.name), depth + 1);
  };
  walk(gameRoot, 0);
}

// Запустить процесс игры (отдельно от сервера, как оригинал).
// OT_GAME_EXE в окружении — хуки (Ren'Py и др.) так узнают свой exe:
// sys.executable внутри Ren'Py указывает на интерпретатор, не на игру.
// extraEnv — дополнительные переменные окружения (например OT_BRIDGE
// с адресом моста: хуки читают его, чтобы работать на любом порту).
// cwdOpt — рабочий каталог (для RGSS это каталог игры: mkxp ищет Data/
// и resolves относительные пути конфига от cwd).
// extraEnv — env-частки эмуляции локали из server/locale.js
// (OT_FORCE_LOCALE + LANG), мёржатся поверх базового окружения.
// : OT_MAPPER=1 — env-флаг маппера контроллеров/клавиш;
// скелеты Ren'Py/RGSS-хуков по нему включают загрузку таблицы привязок
// с моста (MV-хук слушает keydown всегда — таблица сама по себе фильтр).
// 0.90: манифест установки при запуске (launchGame) — если его ещё нет,
// собираем по фактически установленным файлам/бэкапам (старые установки 0.89,
// ручная установка хуков). installAllHooks/инсталлеры пишут манифест сами.
function ensureManifestOnLaunch(gameExe) {
  try {
    if (!gameExe) return null;
    const root = path.dirname(String(gameExe));
    if (!fs.existsSync(root)) return null;
    const m0 = readManifest(gameExe);
    if (m0) return m0;
    let engine = null;
    const add = (abs, role, eng) => {
      try {
        if (!fs.existsSync(abs)) return false;
        if (eng) engine = eng;
        return manifestAddFile(gameExe, abs, role, eng);
      } catch (e) { return false; }
    };
    const tryMv = (web) => {
      const isMv = fs.existsSync(path.join(web, 'js', 'rpg_objects.js')) ||
        fs.existsSync(path.join(web, 'js', 'rmmz_objects.js')) || fs.existsSync(path.join(web, 'js', 'rmmz_core.js'));
      if (!isMv || !fs.existsSync(path.join(web, 'index.html'))) return false;
      const eng = (fs.existsSync(path.join(web, 'js', 'rmmz_objects.js')) || fs.existsSync(path.join(web, 'js', 'rmmz_core.js'))) ? 'mz' : 'mv';
      add(path.join(web, 'js', 'ot_hook.js'), 'hook', eng);
      add(path.join(web, 'js', 'ot_hook_config.json'), 'config', eng);
      add(path.join(web, 'index.html'), 'modified', eng);
      return true;
    };
    let found = tryMv(path.join(root, 'www')) || tryMv(root);
    if (!found) {
      if (fs.existsSync(path.join(root, 'game', 'ot_hook.rpy'))) {
        add(path.join(root, 'game', 'ot_hook.rpy'), 'hook', 'renpy');
        add(path.join(root, 'game', 'ot_hook_config.json'), 'config', 'renpy');
        found = true;
      } else if (fs.existsSync(path.join(root, '_OtScripts', 'ot_hook.rb'))) {
        add(path.join(root, '_OtScripts', 'ot_hook.rb'), 'hook', 'rgss');
        add(path.join(root, '_OtScripts', 'ot_hook_config.json'), 'config', 'rgss');
        add(path.join(root, 'OtGame.ini'), 'created', 'rgss');
        add(path.join(root, 'mkxp.json'), 'modified', 'rgss');
        found = true;
      } else if (fs.existsSync(path.join(root, 'ot_hook.js'))) {
        add(path.join(root, 'ot_hook.js'), 'hook', 'nw');
        add(path.join(root, 'ot_hook_config.json'), 'config', 'nw');
        add(path.join(root, 'index.html'), 'modified', 'nw');
        found = true;
      } else if (fs.existsSync(path.join(root, 'BepInEx', 'plugins', 'Plugin.cs'))) {
        add(path.join(root, 'BepInEx', 'plugins', 'Plugin.cs'), 'hook', 'unity');
        add(path.join(root, 'BepInEx', 'plugins', 'OtHook.dll'), 'hook', 'unity');
        found = true;
      } else if (fs.existsSync(path.join(root, 'Mods', 'OtHook.dll')) ||
                 fs.existsSync(path.join(root, 'melonloader_config.ini'))) {
        add(path.join(root, 'Mods', 'OtHook.dll'), 'hook', 'il2cpp');
        add(path.join(root, 'melonloader_config.ini'), 'config', 'il2cpp');
        found = true;
      } else if (fs.existsSync(path.join(root, 'ot-tr', 'wolf', 'ot_wolf.json'))) {
        add(path.join(root, 'ot-tr', 'wolf', 'ot_wolf.json'), 'config', 'wolf');
        found = true;
      }
    }
    // Бэкапы (.otbak/.otorig) — в манифест (если найдены).
    const walkBak = (dir, depth) => {
      if (depth > 4) return;
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
      for (const e of ents) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name.toLowerCase() === 'ot-tr' || e.name.toLowerCase() === 'data') continue;
          walkBak(full, depth + 1);
          continue;
        }
        if (/\.(otbak|otorig)$/i.test(e.name)) {
          manifestAddBackup(gameExe, full, engine);
          found = true;
        }
      }
    };
    walkBak(root, 0);
    return found ? readManifest(gameExe) : null;
  } catch (e) { return null; }
}

function launchGame(exe, args, cwdOpt, gameExeOverride, extraEnv, opts) {
  const launchOpts = opts || {};
  // UE5: рантайм-перевод через UE4SS. Ставим вендор-дерево
  // (dwmapi.dll + ue4ss/ + Lua-мод OtHook) в каталог shipping-exe и
  // прокидываем env OT_UE4SS_DIR (каталог file-IPC) в процесс игры.
  // Для не-UE игр ue4ssEnv вернёт {} — шов молча отключается.
  const ueGameExe = gameExeOverride || exe;
  let ue4ssEnvAdd = {};
  try {
    ue4ssEnvAdd = require('./ue4ss').ue4ssEnv(ueGameExe) || {};
  } catch (e) { /* не UE */ }
  // : NW.js/HTML — если installNwFont положил в папку игры ot_font.ttf,
  // включаем CSS-инжект шрифта в hooks/nw/ot_hook.js (env OT_FONT). Без
  // файла env не ставим: хук не должен подменять шрифт на отсутствующий.
  let nwFontEnvAdd = {};
  try {
    const nwWeb = fontsLib.findNwWebDir(path.dirname(ueGameExe));
    if (nwWeb && fs.existsSync(path.join(nwWeb, fontsLib.NW_FONT_FILE_NAME))) {
      nwFontEnvAdd = { OT_FONT: fontsLib.NW_FONT_FILE_NAME };
    }
  } catch (e) { /* не nw */ }
  // NW.js/Chromium (MV/MZ/NW/HTML-игры): отключаем фоновый троттлинг —
  // окно игры, перекрытое окном OpenTranslator, продолжает идти (rAF не
  // встаёт на паузу) и читы работают LIVE. Проверено на MZ-игре:
  // с флагами Graphics.frameCount растёт и при перекрытом окне.
  let nwLiveArgs = [];
  try {
    const gd = path.dirname(gameExeOverride || exe);
    if (fs.existsSync(path.join(gd, 'nw.dll')) || fs.existsSync(path.join(gd, 'nw_100_percent.pak'))) {
      nwLiveArgs = [
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--disable-features=CalculateNativeWinOcclusion'
      ];
    }
  } catch (e) { /* не NW — без флагов */ }
  // 0.90: манифест установки хуков (для отката/статуса) — пишем/дополняем
  // после всех установок (включая UE4SS/шрифты) перед стартом процесса.
  try { ensureManifestOnLaunch(gameExeOverride || exe); } catch (e) { /* не критично */ }
  const child = spawn(exe, parseArgs(args).concat(nwLiveArgs), {
    cwd: cwdOpt || path.dirname(exe),
    // detached:false — на Windows не-detached потомок не убивается с родителем,
    // а Game.exe (Wolf) стартует и живёт дольше (живой прогон: процесс жив 40с+).
    // stdio:'ignore' — окно игры не привязано к консоли сервера.
    detached: false,
    stdio: 'ignore',
    env: Object.assign({}, process.env, { OT_GAME_EXE: gameExeOverride || exe, OT_NODE_EXE: process.execPath, OT_MAPPER: '1' }, nwFontEnvAdd, ue4ssEnvAdd, extraEnv || {})
  });
  // Асинхронный сбой спавна (ENOENT и т.п.) не должен ронять сервер.
  // 0.91 (B6): onExit(info) — ровно один раз при завершении процесса игры
  // (в т.ч. при ошибке спавна), чтобы сервер остановил фоновый автоперевод.
  let exitNotified = false;
  const notifyExit = (info) => {
    if (exitNotified) return;
    exitNotified = true;
    if (typeof launchOpts.onExit === 'function') {
      try { launchOpts.onExit(info); } catch (e) { /* обработчик не должен ронять */ }
    }
  };
  child.on('error', (err) => { notifyExit({ pid: child.pid || 0, code: null, signal: null, error: String(err && err.message || err), exe: ueGameExe }); });
  child.on('exit', (code, signal) => { notifyExit({ pid: child.pid || 0, code: code, signal: signal, exe: ueGameExe }); });
  child.unref();
  // Мост-вотчер UE4SS: читает to_bridge.txt (TR/HELLO от Lua-мода),
  // переводит через собственный /api/game/translate и пишет RES в to_game.txt.
  // Останавливается, когда игрок умрёт (process.kill(pid,0) — existence-check).
  if (ue4ssEnvAdd && ue4ssEnvAdd.OT_UE4SS_DIR) {
    try {
      const m = /:(\d{2,5})/.exec((extraEnv && extraEnv.OT_BRIDGE) || '');
      const port = m ? parseInt(m[1], 10) : 37883;
      require('./ue4ss').startUe4ssBridge(ueGameExe, port, child.pid);
    } catch (e) { /* мост не запущен — мод будет слать запросы впустую */ }
  }
  return child.pid;
}

// UE4SS-шов: установка рантайма в каталог игры. По образцу
// uePatchArgs — side-effect, возвращает '' (пригоден для launchArgs +=).
// Сам env (OT_UE4SS_DIR) и мост-вотчер ставит launchGame централизованно.
function ue4ssArgs(gameExe) {
  try { require('./ue4ss').installUe4ssHook(gameExe); return ''; } catch (e) { return ''; }
}

// env-частка для запуска UE5-игры: {OT_UE4SS_DIR: <ipcDir>} | {}.
function ue4ssEnv(gameExe) {
  try { return require('./ue4ss').ue4ssEnv(gameExe) || {}; } catch (e) { return {}; }
}

// Хук Godot: если в папке игры лежит
// ot-tr/patch.pck (полный репак оригинального пака с переведёнными
// файлами — см. server/godotwrite.js repackPck), добавляем аргумент
// --main-pack=<путь> к запуску: Godot 4.x (4.0–4.4; --main-pack принят
// без guard'ов вплоть до 4.6) грузит его ВМЕСТО своего .pck — файлы игры
// не трогаются, откат = убрать patch.pck. Возвращает аргументы запуска
// ('' если не godot / нет patch.pck). Вызывается до resolveLaunchTarget —
// тот лишь пробрасывает args дальше в launchGame.
//
// Godot 4.5+ export-шаблоны собраны с disable_path_overrides=yes: main.cpp
// на --main-pack печатает «compiled without support for path overrides»
// и АБОРТИТ запуск — с таким бинарём patch.pck не переводит игру, а ЛОМАЕТ
// её запуск. Поэтому перед возвратом аргументов проверяем поддержку
// (mainPackSupported) и для неподдерживающих бинарей аргумент не даём.
function exeContains(gameExe, needle) {
  let fd = null;
  try {
    const size = fs.statSync(gameExe).size;
    fd = fs.openSync(gameExe, 'r');
    const need = Buffer.from(needle, 'latin1');
    const CH = 8 * 1024 * 1024;         // читаем окнами, без загрузки всего exe
    const buf = Buffer.allocUnsafe(CH + need.length);
    let pos = 0, carry = 0;
    while (pos < size) {
      const n = fs.readSync(fd, buf, carry, CH, pos);
      if (n <= 0) break;
      const view = buf.subarray(0, carry + n);
      if (view.indexOf(need) >= 0) return true;
      carry = Math.min(need.length - 1, view.length);
      if (carry > 0) view.copy(buf, 0, view.length - carry, view.length);
      pos += n;
    }
    return false;
  } catch (e) { return false; } finally { if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* noop */ } } }
}

// Поддерживает ли бинарь игры --main-pack. Кэш по exe.
//   • в exe нет строки-ошибки «without support for path overrides» — билд
//     старше 4.5, ограничение поддерживает (проверено на нескольких
//     живых играх — строки нет, --main-pack работает);
//   • строка есть — билд новый: спрашиваем `exe --help` (опция --main-pack
//     печатается только когда path overrides включены; диагностика без
//     запуска игры и без окна).
const _mainPackSupport = new Map();
function mainPackSupported(gameExe) {
  const key = String(gameExe || '');
  if (!key) return false;
  if (_mainPackSupport.has(key)) return _mainPackSupport.get(key);
  let ok = false;
  try {
    if (!exeContains(key, 'without support for path overrides')) {
      ok = true;
    } else {
      const r = spawnSync(key, ['--help'], { timeout: 8000, windowsHide: true, encoding: 'utf8' });
      const out = String((r && r.stdout) || '') + String((r && r.stderr) || '');
      ok = /--main-pack/.test(out);
    }
  } catch (e) { ok = false; }
  _mainPackSupport.set(key, ok);
  return ok;
}

function godotMainPackArgs(gameExe) {
  try {
    const godotLib = require('./godot');
    const gameDir = path.dirname(gameExe);
    const det = godotLib.detectGodotGame(gameDir);
    if (!det || !det.isGodot) return '';
    const patch = path.join(gameDir, 'ot-tr', 'patch.pck');
    if (!fs.existsSync(patch)) return '';
    // Пак должен открываться читателем (иначе игра упадёт на --main-pack).
    const pk = godotLib.openPck(patch);
    if (!pk || !pk.entries.length) return '';
    // project.godot/project.binary внутри пака обязателен: Godot грузит
    // настройки из main-пака (--main-pack их не дублирует).
    if (!pk.has('project.godot') && !pk.has('project.binary')) return '';
    // Бинарь без path overrides абортит запуск на --main-pack (см. выше).
    if (!mainPackSupported(gameExe)) return '';
    // Godot (main.cpp) матчит токен ровно == "--main-pack", затем берёт
    // СЛЕДУЮЩИЙ argv как путь => два отдельных токена (пробел, не '=').
    // Путь в кавычках: parseArgs снимет их, Spaces в пути безопасны.
    return ' --main-pack "' + patch.replace(/"/g, '') + '"';
  } catch (e) { return ''; }
}

// Шов B для Godot-бинарей без path overrides (экспорт 4.5+ с
// disable_path_overrides=yes): --main-pack такой бинарь не принимает (см.
// mainPackSupported), поэтому перевод доставляется in-place — оригинальный
// .pck игры переписывается полным репаком с переведённым ресурсом, оригинал
// лежит рядом как <pck>.otbak (server/godotseam.js → godotwrite.patchPckInPlace).
// Сборка кладёт в ot-tr/ маркер inplace.json + переведённый ресурс inplace.bin;
// при запуске, если пак откатан (нет .otbak), шов применяется заново.
// Аргументов запуска не добавляет. Возвращает true, если in-place патч на месте.
function godotInplaceSeam(gameExe) {
  try {
    const seam = require('./godotseam');
    return seam.applyInplace(gameExe) ? true : false;
  } catch (e) { return false; }
}

// Хук Unreal Engine 4/5. UE монтирует
// все *.pak из <Project>/Content/Paks при старте, а «_N_P.pak» получает
// PakOrder += 100*(N+1) (Mount(), UE4.27 IPlatformFilePak.cpp @7239-7264:
// StableSort по убыванию ReadOrder => первый в списке = высший приоритет).
// Если в папке игры лежит ot-tr/ue/patch.pak (переведённые .locres,
// собраны server/uepakwrite.js packPak) — копируем его в Content/Paks как
// OpenTranslator_1_P.pak: оверлей (+200) перекрывает базовый пак (+0/100 фанатские).
// Аргументы запуска не нужны (в отличие от Godot --main-pack) — доставка
// = копия; шов вызывается до launchGame и возвращает ''. Откат = удалить
// patch.pak — тогда шов снимает ранее положенный оверлей.
function uePatchArgs(gameExe) {
  try {
    const ueLib = require('./ue');
    const det = ueLib.detectUnreal(gameExe);
    if (!det) return '';
    const gameDir = path.dirname(gameExe);
    // patch.pak может лежать в каталоге игры или выше: shipping-exe живёт
    // в <proj>/Binaries/Win64 — ищем до 3 уровней вверх от gameDir.
    let patch = null;
    {
      let dir = gameDir;
      for (let i = 0; i < 3; i++) {
        const cand = path.join(dir, 'ot-tr', 'ue', 'patch.pak');
        if (fs.existsSync(cand)) { patch = cand; break; }
        const up = path.dirname(dir);
        if (up === dir) break;
        dir = up;
      }
    }
    const overlay = path.join(det.paksDir, 'OpenTranslator_1_P.pak');
    if (patch) {
      // Пак должен открываться читателем (иначе игра упадёт на маунте).
      const arch = ueLib.readPak(patch);
      const ok = !!(arch && arch.entries.length);
      try { arch.close(); } catch (e) { /* уже закрыт */ }
      if (!ok) return '';
      fs.copyFileSync(patch, overlay);
    } else if (fs.existsSync(overlay)) {
      // Откат: patch.pak удалён — снимаем наш оверлей (чужие _P.pak не трогаем).
      try { fs.unlinkSync(overlay); } catch (e) { /* нет доступа */ }
    }
    return '';
  } catch (e) { return ''; }
}

// Хук KiriKiri/KAG3 (Krkr/Z): loose-перевод в ot-tr/ монтируется хуками
// addAutoPath("ot-tr/") (init-входы билдов AfterInit2.tjs / xAfterInit2.tjs /
// xAfterInit.tjs). Ставим их при запуске krkr-игры, чтобы ранее собранный
// перевод (ot-tr/scenario/*.ks из xp3, или ot-tr/<путь> для scenario.xp3/
// patch.xp3/…) подхватывался и без повторного вызова перевода.
// Детект: data.xp3 (архивная игра) ИЛИ data/**/*.ks (loose-сценарии).
// Возвращает { gameRoot, via: 'xp3'|'loose', hooks:[пути] } или null.
function installKrkrHook(gameExe, otDir) {
  const gameRoot = path.dirname(gameExe);
  const isXp3 = fs.existsSync(path.join(gameRoot, 'data.xp3'));
  let isLoose = false;
  try { isLoose = require('./scn').findKsFiles(path.join(gameRoot, 'data'), 1).length > 0; } catch (e) { isLoose = false; }
  if (!isXp3 && !isLoose) return null;
  let hooks = [];
  try { hooks = require('./scn').writeKrkrHooks(gameRoot); } catch (e) { hooks = []; }
  for (const hp of hooks || []) manifestAddFile(gameExe, hp, 'hook', 'krkr');
  if (hooks && hooks.length) manifestSetEngine(gameExe, 'krkr');
  return { gameRoot: gameRoot, via: isXp3 ? 'xp3' : 'loose', hooks: hooks };
}

// Установить все подходящие хуки игры (порядок как в /api/launch:
// MV/MZ → Ren'Py → NW.js; RGSS — отдельно, через mkxp-z).
// Возвращает {mv, renpy, nw, rgss, rgssGameRoot, krkr} — что установилось.
function installAllHooks(gameExe, otDir) {
  // 0.90: возвращаем {installed, skipped, errors[]} (ошибки установки больше
  // не проглатываются) + легаси-поля {mv, renpy, nw, rgss, rgssGameRoot, ...}
  // для существующих вызывающих (batch/index).
  const info = { mv: null, renpy: null, nw: null, rgss: null, rgssGameRoot: null, krkr: null,
    unity: null, il2cpp: null, wolf: null, ue4ss: null, godot: null };
  const installed = [];
  const skipped = [];
  const errors = [];
  const errMsg = (e) => String(e && e.message || e);
  const skip = (hook, reason) => skipped.push({ hook: hook, reason: reason });
  const step = (hook, fn, assign) => {
    try {
      const r = fn();
      if (r) {
        if (assign) assign(r);
        installed.push(hook);
        return r;
      }
      skip(hook, 'not-detected');
      return null;
    } catch (e) {
      errors.push({ hook: hook, error: errMsg(e) });
      return null;
    }
  };

  const mv = step('mv', () => installMvHook(gameExe, otDir), (r) => { info.mv = r; });
  if (!mv) {
    const renpy = step('renpy', () => installRenpyHook(gameExe, otDir), (r) => { info.renpy = r; });
    if (!renpy) {
      step('nw', () => installNwHook(gameExe, otDir), (r) => { info.nw = r; });
    } else {
      skip('nw', 'superseded');
    }
  } else {
    skip('renpy', 'superseded');
    skip('nw', 'superseded');
  }
  step('rgss', () => installRgssHook(gameExe, otDir), (r) => {
    info.rgss = r.config;
    info.rgssGameRoot = r.gameRoot;
  });
  step('krkr', () => installKrkrHook(gameExe, otDir), (r) => { info.krkr = r; });
  // Те же движки, что и при обычном запуске: пакетный режим их пропускал.
  step('unity', () => installUnityHook(gameExe, otDir), (r) => { info.unity = r; });
  step('il2cpp', () => installIl2CppHook(gameExe, otDir), (r) => { info.il2cpp = r; });
  step('wolf', () => wolfLib.installWolfHook(gameExe, otDir), (r) => {
    info.wolf = r;
    try {
      if (r && r.workspace) manifestAddFile(gameExe, path.join(r.workspace, 'ot_wolf.json'), 'config', 'wolf');
      // Бэкапы Data.wolf / Data/*.wolf (если уже созданы data-level швом) —
      // в манифест, чтобы откат проверял их целостность и не перетёр обновлённые.
      const root = path.dirname(gameExe);
      for (const d of [root, path.join(root, 'Data')]) {
        let ents = [];
        try { ents = fs.readdirSync(d); } catch (e) { ents = []; }
        for (const f of ents) {
          if (/^Data\.wolf\.otbak$/i.test(f) || /\.wolf\.otbak$/i.test(f)) {
            try { manifestAddBackup(gameExe, path.join(d, f), 'wolf'); } catch (e) { /* noop */ }
          }
        }
      }
    } catch (e) { /* noop */ }
  });

  // UE4SS: ставим только если игра реально UE и вендор-дерево на месте
  // (иначе — явный skipped с причиной, чтобы не ставить лишние файлы).
  try {
    const ue = require('./ue');
    const ue4 = require('./ue4ss');
    const detUe = ue.detectUnreal(gameExe);
    if (!detUe) {
      skip('ue4ss', 'not-ue');
    } else {
      const vendor = path.join(otDir, 'hooks', 'ue', 'ue4ss');
      if (!fs.existsSync(path.join(vendor, 'dwmapi.dll')) || !fs.existsSync(path.join(vendor, 'ue4ss'))) {
        skip('ue4ss', 'vendor-missing');
      } else {
        const r = ue4.installUe4ssHook(gameExe, vendor);
        if (!r) skip('ue4ss', 'shipping-dir-missing');
        else {
          info.ue4ss = r;
          installed.push('ue4ss');
          try {
            manifestAddFile(gameExe, path.join(r.shippingDir, 'dwmapi.dll'), 'ue4ss-proxy', 'ue');
            manifestAddFile(gameExe, path.join(r.shippingDir, 'ue4ss', 'Mods', 'OtHook', 'Scripts', 'main.lua'), 'ue4ss-mod', 'ue');
          } catch (e) { /* noop */ }
        }
      }
    }
  } catch (e) { errors.push({ hook: 'ue4ss', error: errMsg(e) }); }

  // Godot seam B (in-place правка .pck): только если есть маркер сборки
  // ot-tr/inplace.json — applyInplace сам ничего не делает без него.
  try {
    const godot = require('./godot');
    const detGodot = godot.detectGodotGame(path.dirname(gameExe));
    if (!detGodot || !detGodot.isGodot) {
      skip('godot', 'not-godot');
    } else {
      const seam = require('./godotseam');
      const applied = seam.applyInplace(gameExe);
      if (!applied) skip('godot', 'no-inplace-marker');
      else {
        info.godot = true;
        installed.push('godot');
        try {
          let pck = null;
          try { pck = godot.findGamePck(path.dirname(gameExe), path.basename(gameExe)); } catch (e) { pck = null; }
          if (pck && fs.existsSync(pck)) {
            manifestAddFile(gameExe, pck, 'modified', 'godot');
            if (fs.existsSync(pck + '.otbak')) manifestAddBackup(gameExe, pck + '.otbak', 'godot');
          }
        } catch (e) { /* noop */ }
      }
    }
  } catch (e) { errors.push({ hook: 'godot', error: errMsg(e) }); }

  // Явный engine в манифесте (если ещё не выставлен инсталлером).
  try {
    const curM = readManifest(gameExe);
    if (installed.length && (!curM || !curM.engine)) {
      let eng = null;
      if (info.mv) eng = 'mv';
      else if (info.renpy) eng = 'renpy';
      else if (info.nw) eng = 'nw';
      else if (info.rgss) eng = 'rgss';
      else if (info.krkr) eng = 'krkr';
      else if (info.unity) eng = 'unity';
      else if (info.il2cpp) eng = 'il2cpp';
      else if (info.wolf) eng = 'wolf';
      else if (info.ue4ss) eng = 'ue';
      else if (info.godot) eng = 'godot';
      if (eng) manifestSetEngine(gameExe, eng);
    }
  } catch (e) { /* noop */ }

  info.installed = installed;
  info.skipped = skipped;
  info.errors = errors;
  return info;
}

// Разрешить фактический запуск: для RGSS — через плеер mkxp-z
// (пост-хук грузится из mkxp.json), cwd = каталог игры, ключ кэша — exe.
// Возвращает {exe, args, cwd, gameExe} для launchGame.
function resolveLaunchTarget(gameExe, otDir, args) {
  let launchExe = gameExe;
  let launchArgs = args || '';
  let cwd = null;
  let gameExeOverride = null;
  try {
    const rgss = installRgssHook(gameExe, otDir);
    if (rgss) {
      const mk = findMkxp(otDir);
      // mkxp-z берёт конфиг из каталога своего exe (мерженый конфиг
      // пишет installRgssHook) — позиционный аргумент не нужен.
      if (mk) { launchExe = mk; launchArgs = ''; cwd = rgss.gameRoot; gameExeOverride = gameExe; }
    }
  } catch (e) { /* не RGSS */ }
  // Godot: patch-pck overlay через --main-pack (шов A). Не
  // применяется к RGSS (те уже через mkxp-z, cwd задан) — только к
  // godot-играм с ot-tr/patch.pck.
  if (!cwd) {
    try { launchArgs += godotMainPackArgs(gameExe); } catch (e) { /* не godot */ }
    // Godot seam B: для бинарей с disable_path_overrides — in-place патч
    // оригинального .pck (если маркер сборки на месте, а пак откатан).
    try { godotInplaceSeam(gameExe); } catch (e) { /* не godot / нет маркера */ }
    // UE: patch-pak overlay — копирует ot-tr/ue/patch.pak
    // в Content/Paks как OpenTranslator_1_P.pak (аргументы не нужны, side-effect).
    try { launchArgs += uePatchArgs(gameExe); } catch (e) { /* не UE */ }
  }
  return { exe: launchExe, args: launchArgs, cwd, gameExe: gameExeOverride };
}

// Простейший разбор строки аргументов с учётом кавычек.
function parseArgs(s) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(s || ''))) !== null) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

// Отправить работающему серверу POST /api/launch. resolve(true) если принял.
function postLaunch(port, exe, timeoutMs) {
  return new Promise(resolve => {
    const body = JSON.stringify({ exe: exe });
    const req = http.request({
      host: '127.0.0.1', port: port, path: '/api/launch', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let acc = '';
      res.on('data', c => { acc += c; });
      res.on('end', () => resolve(res.statusCode === 200));
    });
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs || 5000, () => { req.destroy(); resolve(false); });
    req.end(body);
  });
}

// Проверка: слушает ли уже кто-то порт.
function portOpen(port, timeoutMs) {
  return new Promise(resolve => {
    const net = require('net');
    const sock = net.connect({ host: '127.0.0.1', port: port });
    const done = ok => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs || 1500);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

// Хук Unity Mono.
// Детект — server/unity.js (Managed/*.dll рядом с exe). Что делаем:
//   0. Выбор лоадера (см. блок 0 ниже): обычные игры — BepInEx 5.4.23.6,
//      очень старые Unity (<= 5.2, <Exe>_Data/mainData) — минимальный
//      загрузчик OtMonoBoot.dll (BepInEx-прелоадер на них падает в mono.dll).
//   1. Копируем заготовку doorstop_config.ini в корень игры — только
//      если конфига ещё нет (у уже моднутых игр свой, не затираем).
//      Формат — Doorstop 4.x ([General]/target_assembly), см. hooks/unity/.
//   2. Кладём рантайм BepInEx: hooks/unity/bepinex/core/*.dll ->
//      <game>/BepInEx/core/, winhttp.dll (прокси Doorstop) -> корень игры.
//      Copy-if-missing — не затираем BepInEx уже моднутых игр.
//   3. Компилированный плагин hooks/unity/bin/OtHook.dll ->
//      <game>/BepInEx/plugins/ (всегда свежий) + исходник Plugin.cs.
//   3b. Патчер авто-клика «Play!» hooks/unity/bin/OtAutoPlay.dll ->
//      <game>/BepInEx/patchers/ (всегда свежий).
// Возвращает { config, pluginsDir, patchersDir, gameRoot, bepinexDir,
//   winhttp, loader } или null (не Unity).
function installUnityHook(gameExe, otDir) {
  const unity = require('./unity');
  const info = unity.detectUnityMono(gameExe);
  if (!info) return null;
  const gameRoot = info.gameRoot;

  // 0. Выбор лоадера. Обычные Unity Mono игры — BepInEx 5.4.23.6
  //    (Doorstop 4.6 -> BepInEx.Preloader). Очень старые Unity (<= 5.2;
  //    признак — <Exe>_Data/mainData; в инвентаре 199 unity_mono такая
  //    одна: TestGame, Unity 5.1.2): BepInEx-прелоадер (и
  //    5.4.23.6, и 5.4.0, и 5.3 — проверено) падает нативно в mono.dll
  //    (mono_class_is_subclass_of(NULL), окно «Oops!»), а на 5.3.8 тот же
  //    BepInEx работает — порог 5.3. Для mainData-игр вместо прелоадера
  //    ставим минимальный загрузчик OtMonoBoot.dll: тот же OtHookCore
  //    (hello, Harmony-патчи text), свой авто-клик «Play!» и резолвер
  //    сборок из BepInEx/core (hooks/unity/legacy/OtMonoBoot.cs).
  const legacyPlayer = fs.existsSync(path.join(info.dataDir, 'mainData'));
  const targetRel = legacyPlayer
    ? 'BepInEx\\core\\OtMonoBoot.dll'
    : 'BepInEx\\core\\BepInEx.Preloader.dll';

  // 1. doorstop_config.ini — заготовка из hooks/unity/, идемпотентно:
  //    нет конфига — пишем (target_assembly под выбранный лоадер);
  //    свой прошлый (target_assembly = наш Preloader/OtMonoBoot) —
  //    переключаем на нужный лоадер; чужой конфиг моднутых игр не трогаем.
  const cfgSrc = path.join(otDir, 'hooks', 'unity', 'doorstop_config.ini');
  const cfgDst = path.join(gameRoot, 'doorstop_config.ini');
  if (fs.existsSync(cfgSrc)) {
    let tpl = null;
    try { tpl = fs.readFileSync(cfgSrc, 'utf8'); } catch (e) { tpl = null; }
    if (tpl !== null) {
      const cfgText = tpl.replace(/(target_assembly\s*=\s*)[^\r\n]*/, '$1' + targetRel);
      let cur = null;
      try { cur = fs.readFileSync(cfgDst, 'utf8'); } catch (e) { cur = null; }
      if (cur === null) {
        fs.writeFileSync(cfgDst, cfgText, 'utf8');
      } else if (cur !== cfgText &&
        /^\s*target_assembly\s*=\s*BepInEx\\core\\(BepInEx\.Preloader|OtMonoBoot)\.dll\s*$/mi.test(cur)) {
        fs.writeFileSync(cfgDst, cfgText, 'utf8');
      }
    }
  }

  // 2. Рантайм BepInEx (hooks/unity/bepinex/): core/*.dll + прокси winhttp.dll.
  //    Copy-if-missing: у моднутых игр свой BepInEx — не затираем его core.
  const bepSrc = path.join(otDir, 'hooks', 'unity', 'bepinex');
  const bepinexDir = path.join(gameRoot, 'BepInEx');
  const coreSrc = path.join(bepSrc, 'core');
  const coreDst = path.join(bepinexDir, 'core');
  if (fs.existsSync(coreSrc)) {
    fs.mkdirSync(coreDst, { recursive: true });
    for (const f of fs.readdirSync(coreSrc)) {
      if (!/\.dll$/i.test(f)) continue;
      const dst = path.join(coreDst, f);
      if (!fs.existsSync(dst)) fs.copyFileSync(path.join(coreSrc, f), dst);
    }
  }

  // 2a. Legacy-загрузчик OtMonoBoot.dll — в BepInEx/core (только для
  //     mainData-игр; target_assembly уже указывает на него в конфиге).
  if (legacyPlayer) {
    const bootSrc = path.join(otDir, 'hooks', 'unity', 'bin', 'OtMonoBoot.dll');
    if (fs.existsSync(bootSrc)) {
      fs.mkdirSync(coreDst, { recursive: true });
      fs.copyFileSync(bootSrc, path.join(coreDst, 'OtMonoBoot.dll'));
    }
  }
  // winhttp.dll — нативный прокси Doorstop 4.6 (перехватывает импорт
  // WINHTTP.dll у UnityPlayer.dll и стартует target_assembly).
  // Архитектура прокси должна совпадать с архитектурой exe игры: в
  // 32-битный процесс x64-прокси не загрузится вообще (и наоборот).
  // winhttp.dll — официальный x64 из BepInEx_win_x64_5.4.23.6.zip,
  // winhttp_x86.dll — x86 из BepInEx_win_x86_5.4.23.6.zip (тот же
  // UnityDoorstop 4.6). Для не-PE/неизвестной архитектуры — x64.
  const proxySrc = info.arch === 'x86'
    ? path.join(bepSrc, 'winhttp_x86.dll')
    : path.join(bepSrc, 'winhttp.dll');
  const whDst = path.join(gameRoot, 'winhttp.dll');
  const ourProxies = [path.join(bepSrc, 'winhttp.dll'), path.join(bepSrc, 'winhttp_x86.dll')];
  if (fs.existsSync(proxySrc)) {
    if (!fs.existsSync(whDst)) {
      fs.copyFileSync(proxySrc, whDst);
    } else {
      // Лечит прошлую установку, которая всегда клала x64-прокси (в т.ч.
      // в x86-игры): если в корне лежит НАШ прокси, но не той
      // архитектуры — перезаписываем. Чужие прокси не трогаем.
      let same = false, ours = false;
      try {
        const cur = fs.readFileSync(whDst);
        same = cur.equals(fs.readFileSync(proxySrc));
        for (const p of ourProxies) {
          if (fs.existsSync(p) && cur.equals(fs.readFileSync(p))) { ours = true; break; }
        }
      } catch (e) { /* нет доступа — не трогаем */ }
      if (ours && !same) fs.copyFileSync(proxySrc, whDst);
    }
  }

  // 2b. Конфликт Managed/MonoMod.Utils.dll. Часть репаков уже моднута
  //     XUnity.AutoTranslator standalone (ReiPatcher + SetupReiPatcher...):
  //     она кладёт СТАРУЮ MonoMod.Utils 19.11.5.1 в <Exe>_Data/Managed.
  //     Unity-Mono при старте BepInEx.Preloader резолвит MonoMod.Utils из
  //     Managed раньше, чем из BepInEx/core, и BepInEx 5.4 падает на
  //     PlatformHelper.set_Current (в 19.x сеттер private):
  //     MethodAccessException в preloader_*.log -> плагин не грузится.
  //     Лечим: если Managed-копия старше нашей (22.1.29.1 из core) —
  //     сохраняем её как MonoMod.Utils.dll.otbak и кладём нашу. XUnity 5.3
  //     с 22.1.29.1 работает (проверено на живых играх).
  //     Заодно убираем из Managed легаси 0Harmony 1.2.0.1 и
  //     MonoMod.RuntimeDetour 19.11.5.1 (тот же репак): BepInEx Preloader
  //     вешает HarmonyInteropFix на Assembly.LoadFile/LoadFrom ради таких
  //     старых Harmony-модов, и с ними ловит случайные нативные краши
  //     (0xC0000005 в HarmonyXInterop.HarmonyInterop.Initialize /
  //     Chainloader.Start, ~1-5 с после старта, не каждый запуск).
  //     Без них XUnity 5.3 и наш плагин оба работают на HarmonyX 2.9 из
  //     BepInEx/core (проверено: 10/10 запусков без крашей).
  let managedFixed = false;
  const mmSrc = path.join(coreSrc, 'MonoMod.Utils.dll');
  const mmDst = info.managedDir ? path.join(info.managedDir, 'MonoMod.Utils.dll') : null;
  if (mmDst && fs.existsSync(mmDst) && fs.existsSync(mmSrc)) {
    try {
      const cur = fs.readFileSync(mmDst);
      const core = fs.readFileSync(mmSrc);
      let legacyBundle = false;
      if (!cur.equals(core)) {
        const curVer = readDottedVersion(cur);
        const coreVer = readDottedVersion(core);
        if (!curVer || (coreVer && cmpVer(curVer, coreVer) < 0)) {
          // 0.90: бэкап с метаданными; если оригинал изменился с прошлого
          // бэкапа — ротация в .otbak.<ts> (первый .otbak неприкосновенен).
          const bres = createHookBackup(mmDst, { op: 'unity-monomod-utils', mode: 'append-rotated' });
          recordBackupResult(gameExe, bres, 'unity');
          fs.copyFileSync(mmSrc, mmDst);
          manifestAddFile(gameExe, mmDst, 'modified', 'unity');
          managedFixed = true;
          legacyBundle = true;
        }
      } else if (fs.existsSync(path.join(info.managedDir, '0Harmony.dll'))) {
        // Utils уже наш (прошлый запуск), а легаси-бандл репака ещё лежит.
        legacyBundle = true;
      }
      if (legacyBundle) {
        // Легаси Harmony/MonoMod репака (0Harmony 1.x, RuntimeDetour 19.x)
        // — в бэкап, из Managed убрать (иначе HarmonyInteropFix крашит).
        // 0.90: обновлённый оригинал (игра обновилась) не удаляем, а
        // сохраняем в ротацию .otbak.<ts>; удаляем только точный дубль бэкапа.
        for (const legacy of ['0Harmony.dll', 'MonoMod.RuntimeDetour.dll']) {
          const lp = path.join(info.managedDir, legacy);
          if (!fs.existsSync(lp)) continue;
          const lbak = lp + '.otbak';
          if (!fs.existsSync(lbak)) {
            let st = null, sha = null;
            try { st = fs.statSync(lp); sha = sha256File(lp); } catch (e) { st = null; sha = null; }
            fs.renameSync(lp, lbak);
            if (st && sha) {
              try {
                writeBackupMeta(lbak, { size: st.size, sha256: sha, mtime: st.mtimeMs, t: Date.now(), op: 'unity-legacy' });
              } catch (e) { /* мета — не критична */ }
            }
            manifestAddBackup(gameExe, lbak, 'unity');
          } else {
            // 0.90: НЕ удаляем оригинал (даже если он совпадает с прошлым
            // бэкапом) — переносим в ротацию .otbak.<ts>, прежний .otbak
            // остаётся неприкосновенным.
            const rot = uniqueRotatedName(lbak);
            let st = null, sha = null;
            try { st = fs.statSync(lp); sha = sha256File(lp); } catch (e) { st = null; sha = null; }
            try {
              fs.renameSync(lp, rot);
              if (st && sha) {
                try {
                  writeBackupMeta(rot, { size: st.size, sha256: sha, mtime: st.mtimeMs, t: Date.now(), op: 'unity-legacy' });
                } catch (e) { /* noop */ }
              }
              manifestAddBackup(gameExe, rot, 'unity');
            } catch (e) {
              // Переименовать не вышло — хотя бы сохраняем копию в ротацию.
              try {
                const bres = createHookBackup(lp, { op: 'unity-legacy', mode: 'append-rotated' });
                recordBackupResult(gameExe, bres, 'unity');
              } catch (e2) { /* noop */ }
            }
          }
          managedFixed = true;
        }
      }
    } catch (e) { /* нет доступа — preloader сам разберётся (или упадёт) */ }
  }

  // 3. Плагины: собранный OtHook.dll (всегда свежий) + исходник Plugin.cs.
  const pluginsDir = path.join(bepinexDir, 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  const dllSrc = path.join(otDir, 'hooks', 'unity', 'bin', 'OtHook.dll');
  if (fs.existsSync(dllSrc)) {
    fs.copyFileSync(dllSrc, path.join(pluginsDir, 'OtHook.dll'));
  }
  // Конфиг автозапуска моста (хук при прямом запуске поднимет сервер).
  writeHookConfig(pluginsDir, otDir, gameExe);
  writeHookConfig(gameRoot, otDir, gameExe);
  const pluginSrc = path.join(otDir, 'hooks', 'unity', 'Plugin.cs');
  if (fs.existsSync(pluginSrc)) {
    // Копия при каждом запуске (как mv/nw-хуки): файл хука всегда свежий.
    fs.copyFileSync(pluginSrc, path.join(pluginsDir, 'Plugin.cs'));
  }

  // 3a. Шрифт для TMP-подмены (необязательно): каталог data/fonts
  //     (findFontFile: ot_cyrillic.ttf или первый .ttf; фолбэк — шрифт
  //     оригинала) -> BepInEx/plugins/OtFont.ttf. OtHookCore берёт
  //     OT_FONT_FILE из env, иначе <plugins>/OtFont.ttf, и создаёт из файла
  //     TMP_FontAsset (TMP 2.1+/3.x). Файла нет — шрифт остаётся игровым
  //     (масштаб размера всё равно работает через OT_FONT_SCALE).
  let fontFile = null;
  try {
    const fontSrc = fontsLib.findFontFile(otDir);
    if (fontSrc) {
      const fontDst = path.join(pluginsDir, 'OtFont.ttf');
      fontsLib.copyFontIfChanged(fontSrc, fontDst);
      if (fs.existsSync(fontDst)) fontFile = fontDst;
    }
  } catch (e) { /* шрифт — опция */ }

  // 3b. Патчер авто-клика «Play!» (BepInEx/patchers/OtAutoPlay.dll).
  //     Часть игр собрана с PlayerSetting «Display Resolution Dialog» =
  //     Enabled: при каждом запуске игра показывает нативное окно
  //     «<Игра> Configuration» (Play!/Quit) и не исполняет managed-код,
  //     пока в нём не нажмут Play!. BepInEx-прелоадер к этому моменту уже
  //     отработал, но Chainloader стартует из Application..cctor, до
  //     которого дело не доходит — плагин не грузится (проверено: TestGame,
  //     TestGame, TestGame, TestGame). Патчер
  //     исполняется прелоадером ДО окна (AssemblyPatcher.InitializePatchers)
  //     и сам ищет окно своего процесса, шлёт BM_CLICK. Всегда свежий.
  const patchersDir = path.join(bepinexDir, 'patchers');
  const autoPlaySrc = path.join(otDir, 'hooks', 'unity', 'bin', 'OtAutoPlay.dll');
  if (fs.existsSync(autoPlaySrc)) {
    fs.mkdirSync(patchersDir, { recursive: true });
    fs.copyFileSync(autoPlaySrc, path.join(patchersDir, 'OtAutoPlay.dll'));
  }

  // 0.90: манифест установки (наши файлы + бэкапы Managed DLL с sha256).
  {
    const eng = 'unity';
    manifestAddFile(gameExe, path.join(pluginsDir, 'OtHook.dll'), 'hook', eng);
    manifestAddFile(gameExe, path.join(pluginsDir, 'Plugin.cs'), 'hook', eng);
    manifestAddFile(gameExe, path.join(pluginsDir, 'ot_hook_config.json'), 'config', eng);
    manifestAddFile(gameExe, path.join(gameRoot, 'ot_hook_config.json'), 'config', eng);
    if (fs.existsSync(coreDst) && fs.existsSync(path.join(coreDst, 'OtMonoBoot.dll'))) {
      manifestAddFile(gameExe, path.join(coreDst, 'OtMonoBoot.dll'), 'hook', eng);
    }
    if (fs.existsSync(path.join(patchersDir, 'OtAutoPlay.dll'))) {
      manifestAddFile(gameExe, path.join(patchersDir, 'OtAutoPlay.dll'), 'hook', eng);
    }
    if (fontFile) manifestAddFile(gameExe, fontFile, 'font', eng);
    try {
      const dText = fs.readFileSync(cfgDst, 'utf8');
      if (/target_assembly\s*=\s*BepInEx\\core\\(BepInEx\.Preloader|OtMonoBoot)\.dll/i.test(dText)) {
        // role 'loader': не удаляем конфиг при чужом плагине — этим занимается
        // removeLoaders (только когда BepInEx наш и без чужих DLL).
        manifestAddFile(gameExe, cfgDst, 'loader', eng);
      }
    } catch (e) { /* нет конфига */ }
    try {
      if (sameFileContent(whDst, proxySrc)) manifestAddFile(gameExe, whDst, 'loader', eng);
    } catch (e) { /* noop */ }
  }
  return {
    config: cfgDst, pluginsDir: pluginsDir, patchersDir: patchersDir,
    gameRoot: gameRoot, bepinexDir: bepinexDir, winhttp: whDst,
    arch: info.arch || null, managedFixed: managedFixed,
    fontFile: fontFile,
    loader: legacyPlayer ? 'monoboot' : 'bepinex',
  };
}

// Версия вида N.N.N.N из метаданных .NET-сборки (строка AssemblyFileVersion
// в блобе кастомных атрибутов) -> [N,N,N,N] или null. Мажор двузначный
// (19.x, 22.x) — так отсеиваются номера ссылок вида 4.0.0.0 (mscorlib).
function readDottedVersion(buf) {
  try {
    const m = buf.toString('latin1')
      .match(/(?:^|[^\d])(\d{2,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:[^\d]|$)/);
    return m ? m.slice(1, 5).map(Number) : null;
  } catch (e) { return null; }
}

// Сравнение версий [a,b,c,d]: >0 если a > b.
function cmpVer(a, b) {
  for (let i = 0; i < 4; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

// --- Вспомогательные для живого IL2CPP-хука ---

// Парсинг INI в {секция: {ключ: значение}}; комментарии (# / ;) и пустые
// строки пропускаются. Значения — как есть (trim).
function parseIni(text) {
  // Null-прототип: секция [__proto__] из INI игры не должна попадать в
  // сеттер прототипа (иначе ключи секции пишутся в Object.prototype).
  const out = Object.create(null);
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      cur = sec[1].trim();
      if (!out[cur]) out[cur] = Object.create(null);
      continue;
    }
    const kv = line.match(/^([^=]+)=(.*)$/);
    if (kv && cur) out[cur][kv[1].trim()] = kv[2].trim();
  }
  return out;
}

// Мерж конфиг-модов: дописывает в dst отсутствующие секции/ключи из src
// (существующие значения dst приоритетны — чужие правки не затираем).
// Идемпотентен: повторный вызов ничего не добавляет.
function mergeIni(dstPath, srcPath) {
  if (!fs.existsSync(srcPath)) return false;
  const src = parseIni(fs.readFileSync(srcPath, 'utf8'));
  let dstText = '';
  if (fs.existsSync(dstPath)) dstText = fs.readFileSync(dstPath, 'utf8');
  const dst = parseIni(dstText);
  const missing = Object.create(null); // секция -> [строки ключ=значение] (null-proto: см. parseIni)
  for (const sec of Object.keys(src)) {
    for (const key of Object.keys(src[sec])) {
      if (!dst[sec] || !(key in dst[sec])) {
        (missing[sec] = missing[sec] || []).push(key + ' = ' + src[sec][key]);
      }
    }
  }
  const sections = Object.keys(missing);
  if (!sections.length) return false;
  let append = '\n# --- OpenTranslator: авто-мердж недостающих ключей ---\n';
  for (const sec of sections) {
    append += '[' + sec + ']\n' + missing[sec].join('\n') + '\n';
  }
  fs.appendFileSync(dstPath, append, 'utf8');
  return true;
}

// Рекурсивное копирование дерева copy-if-missing: файлы-цели не затираются
// (у уже моднутых игр свои рантайм-файлы). Возвращает число скопированных.
function copyTreeIfMissing(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return 0;
  let n = 0;
  const walk = (src, dst) => {
    for (const name of fs.readdirSync(src)) {
      const s = path.join(src, name);
      const d = path.join(dst, name);
      const st = fs.statSync(s);
      if (st.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        walk(s, d);
      } else if (!fs.existsSync(d)) {
        fs.copyFileSync(s, d);
        n++;
      }
    }
  };
  fs.mkdirSync(dstDir, { recursive: true });
  walk(srcDir, dstDir);
  return n;
}

// Содержимое двух файлов совпадает (размер + байты). Нужно, чтобы отличить
// НАШ прокси-DLL от чужого winhttp.dll/version.dll (BepInEx/Doorstop, моды игры).
function sameFileContent(a, b) {
  try {
    const sa = fs.statSync(a), sb = fs.statSync(b);
    if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch (e) { return false; }
}

// Непустой каталог (есть хотя бы один файл/подкаталог).
function dirHasEntries(p) {
  try { return fs.readdirSync(p).length > 0; } catch (e) { return false; }
}

// .NET 6 runtime для CoreCLR-хоста MelonLoader IL2CPP (Windows: ставится
// заранее — MelonLoader v0.7.5 сам его не скачивает). Проверяем каталоги
// shared/Microsoft.NETCore.App на версию 6.x (MelonLoader.runtimeconfig.json:
// tfm net6.0, rollForward LatestMinor — остаётся в мажоре 6).
function hasNet6Runtime() {
  try {
    const roots = [process.env.DOTNET_ROOT,
      process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'dotnet') : null,
      'C:\\Program Files\\dotnet'].filter(Boolean);
    for (const r of roots) {
      let vers = [];
      try { vers = fs.readdirSync(path.join(r, 'shared', 'Microsoft.NETCore.App')); } catch (e) { continue; }
      if (vers.some(v => /^6\./.test(v))) return true;
    }
  } catch (e) { /* нет доступа */ }
  return false;
}

// Точечная копия Cpp2IL (только Cpp2IL.exe + Plugins/) между игрой и общим
// кэшем data/il2cpp-cache/Cpp2IL. Не копируем cpp2il_out/Il2CppInterop —
// это гигабайты дампов. Возвращает число скопированных файлов.
function copyCpp2ilFiles(srcDir, dstDir) {
  let n = 0;
  try {
    const exe = path.join(srcDir, 'Cpp2IL.exe');
    if (fs.existsSync(exe)) {
      fs.mkdirSync(dstDir, { recursive: true });
      const d = path.join(dstDir, 'Cpp2IL.exe');
      if (!fs.existsSync(d)) { fs.copyFileSync(exe, d); n++; }
    }
    const plSrc = path.join(srcDir, 'Plugins');
    let pl = [];
    try { pl = fs.readdirSync(plSrc); } catch (e) { pl = []; }
    for (const f of pl) {
      const s = path.join(plSrc, f);
      try { if (!fs.statSync(s).isFile()) continue; } catch (e) { continue; }
      const d = path.join(dstDir, 'Plugins', f);
      if (fs.existsSync(d)) continue;
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d); n++;
    }
  } catch (e) { /* кэш — не критичен */ }
  return n;
}

// Свежий лог MelonLoader игры (null, если логов ещё нет).
function newestMelonLog(melonloaderDir) {
  try {
    const d = path.join(melonloaderDir, 'Logs');
    const list = fs.readdirSync(d).filter(f => /\.log$/i.test(f))
      .map(f => ({ f: f, m: fs.statSync(path.join(d, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    return list.length ? path.join(d, list[0].f) : null;
  } catch (e) { return null; }
}

// Хук Unity IL2CPP. Детект —
// server/unity-il2cpp.js (GameAssembly.dll + IL2CPP-каталог с
// global-metadata.dat; Mono-исключение автоматическое). Стратегия —
// hooks/unity/IL2CPP-README.md (MelonLoader Apache-2.0 + Il2CppInterop).
// Что делаем:
//   1. melonloader_config.ini: копия заготовки (copy-if-missing) + МЕРЖ —
//      недостающие секции/ключи дописываются в существующий конфиг
//      (значения игры приоритетны).
//   2. README-маркер стратегии в <game>/ot-il2cpp-hook.md
//      (copy-if-missing — не затираем изменённый вручную).
//   3. Рабочий каталог ot-tr/il2cpp/ (дампы, словари, install-status.json).
//   4. (19b) Vendored-рантайм MelonLoader (hooks/unity/melonloader/):
//      дерево MelonLoader/** (net6 + Dependencies + Documentation) ->
//      <game>/MelonLoader/**, прокси winhttp.dll -> корень игры
//      (copy-if-missing; если у игры свой winhttp.dll — кладём прокси как
//      version.dll: UnityPlayer.dll импортирует и WINHTTP, и VERSION;
//      если оба заняты чужими DLL — прокси не ставим, пишем diagnostics).
//   5. (19b) Мод: melonloader/Mods/OtHook.dll -> <game>/Mods/
//      (всегда свежий — как OtHook.dll Mono-хука) + Mods/README.md.
//   6. Общий кэш Cpp2IL (data/il2cpp-cache/Cpp2IL): MelonLoader качает
//      Cpp2IL.exe (~15 МБ) в каждую игру при первом запуске — кэш снимает
//      зависимость от сети и ускоряет холодный старт.
//   7. Диагностика: ot-tr/il2cpp/install-status.json (прокси/мод/кэш
//      Il2CppAssemblies/.NET 6/последний лог MelonLoader). Первый запуск
//      игры с хуком генерирует Il2CppAssemblies (Cpp2IL + Il2CppInterop,
//      20–120 с в зависимости от размера GameAssembly) — только после этого
//      грузится мод и уходит /api/hook/hello.
// Возвращает { config, readme, gameRoot, workspace, melonloaderDir, proxy,
// proxyKind, proxyBlocked, modsDir, modInstalled, mlRuntimeOk, assembliesCached,
// cpp2ilPresent, dotnet6, statusFile, ...info } или null.
function installIl2CppHook(gameExe, otDir) {
  const il2cppLib = require('./unity-il2cpp');
  const info = il2cppLib.detectUnityIl2Cpp(gameExe);
  if (!info) return null;
  const gameRoot = info.gameRoot;

  // 1. Конфиг: заготовка (copy-if-missing) + мерж недостающих ключей.
  const cfgSrc = path.join(otDir, 'hooks', 'unity', 'il2cpp', 'melonloader_config.ini');
  const cfgDst = path.join(gameRoot, 'melonloader_config.ini');
  if (fs.existsSync(cfgSrc)) {
    if (!fs.existsSync(cfgDst)) fs.copyFileSync(cfgSrc, cfgDst);
    else mergeIni(cfgDst, cfgSrc);
  }

  // 2. README-маркер стратегии рядом с игрой (copy-if-missing).
  const readmeSrc = path.join(otDir, 'hooks', 'unity', 'IL2CPP-README.md');
  const readmeDst = path.join(gameRoot, 'ot-il2cpp-hook.md');
  if (fs.existsSync(readmeSrc) && !fs.existsSync(readmeDst)) {
    fs.copyFileSync(readmeSrc, readmeDst);
  }

  // 3. Рабочий каталог (read-only диск не роняет запуск).
  const workspace = path.join(gameRoot, 'ot-tr', 'il2cpp');
  try { fs.mkdirSync(workspace, { recursive: true }); } catch (e) { /* read-only */ }

  // 4. Vendored-рантайм MelonLoader: hooks/unity/melonloader/.
  const mlSrc = path.join(otDir, 'hooks', 'unity', 'melonloader');
  const melonloaderDir = path.join(gameRoot, 'MelonLoader');
  const mlTreeCopied = copyTreeIfMissing(path.join(mlSrc, 'MelonLoader'), melonloaderDir);
  const mlRuntimeOk = fs.existsSync(path.join(melonloaderDir, 'net6', 'MelonLoader.dll'));

  // 4a. Общий кэш Cpp2IL (data/il2cpp-cache/Cpp2IL): из кэша в игру и
  //     обратно (первая игра, где Cpp2IL уже скачан, наполняет кэш).
  const genDir = path.join(melonloaderDir, 'Dependencies', 'Il2CppAssemblyGenerator');
  const gameCpp2il = path.join(genDir, 'Cpp2IL');
  const cacheCpp2il = path.join(otDir, 'data', 'il2cpp-cache', 'Cpp2IL');
  try {
    if (fs.existsSync(path.join(cacheCpp2il, 'Cpp2IL.exe'))) {
      if (!fs.existsSync(path.join(gameCpp2il, 'Cpp2IL.exe'))) copyCpp2ilFiles(cacheCpp2il, gameCpp2il);
    } else if (fs.existsSync(path.join(gameCpp2il, 'Cpp2IL.exe'))) {
      copyCpp2ilFiles(gameCpp2il, cacheCpp2il);
    }
  } catch (e) { /* кэш — не критичен */ }
  const cpp2ilPresent = fs.existsSync(path.join(gameCpp2il, 'Cpp2IL.exe'));

  // 4b. Прокси-DLL: UnityPlayer.dll импортирует WINHTTP.dll/VERSION.dll — DLL
  //     search order поднимает наш прокси из каталога игры. Свой winhttp.dll у
  //     игры (BepInEx/Doorstop и т.п.) — прокси встаёт как version.dll
  //     (универсальный: форвардит оба). Оба заняты чужими файлами — прокси не
  //     поставить (proxyBlocked, хук не загрузится; честно сообщаем).
  let proxy = null, proxyKind = null, proxyBlocked = null;
  const whSrc = path.join(mlSrc, 'winhttp.dll');
  const whDst = path.join(gameRoot, 'winhttp.dll');
  const verDst = path.join(gameRoot, 'version.dll');
  if (fs.existsSync(whSrc)) {
    if (sameFileContent(whDst, whSrc)) { proxy = whDst; proxyKind = 'winhttp.dll'; }
    else if (sameFileContent(verDst, whSrc)) { proxy = verDst; proxyKind = 'version.dll'; }
    else if (!fs.existsSync(whDst)) { fs.copyFileSync(whSrc, whDst); proxy = whDst; proxyKind = 'winhttp.dll'; }
    else if (!fs.existsSync(verDst)) { fs.copyFileSync(whSrc, verDst); proxy = verDst; proxyKind = 'version.dll'; }
    else { proxyBlocked = ['winhttp.dll', 'version.dll']; }
  }

  // 5. Мод (всегда свежий) + заготовка Mods/README.md (copy-if-missing).
  const modsSrc = path.join(mlSrc, 'Mods');
  const modsDir = path.join(gameRoot, 'Mods');
  const modDllSrc = path.join(modsSrc, 'OtHook.dll');
  let modInstalled = false;
  if (fs.existsSync(modDllSrc)) {
    fs.mkdirSync(modsDir, { recursive: true });
    fs.copyFileSync(modDllSrc, path.join(modsDir, 'OtHook.dll'));
    modInstalled = true;
  }
  // Конфиг автозапуска моста (хук при прямом запуске поднимет сервер).
  writeHookConfig(modsDir, otDir, gameExe);
  writeHookConfig(gameRoot, otDir, gameExe);
  const modsReadmeSrc = path.join(modsSrc, 'README.md');
  const modsReadmeDst = path.join(modsDir, 'README.md');
  if (fs.existsSync(modsReadmeSrc) && !fs.existsSync(modsReadmeDst)) {
    fs.mkdirSync(modsDir, { recursive: true });
    fs.copyFileSync(modsReadmeSrc, modsReadmeDst);
  }

  // 6. Диагностика установки: ot-tr/il2cpp/install-status.json.
  const assembliesDir = path.join(melonloaderDir, 'Il2CppAssemblies');
  const assembliesCached = dirHasEntries(assembliesDir);
  const dotnet6 = hasNet6Runtime();
  const status = {
    t: Date.now(),
    exe: gameExe,
    gameRoot: gameRoot,
    arch: info.arch,
    packed: info.packed,
    metadataOk: info.metadataOk,
    metadataVersion: info.metadataVersion,
    melonloader: '0.7.5',
    runtimeOk: mlRuntimeOk,
    treeCopied: mlTreeCopied,
    proxy: proxyKind,
    proxyBlocked: proxyBlocked,
    modInstalled: modInstalled,
    cpp2il: cpp2ilPresent,
    assembliesCached: assembliesCached,
    dotnet6: dotnet6,
    logFile: newestMelonLog(melonloaderDir),
    note: assembliesCached ? '' : 'первый запуск: MelonLoader генерирует Il2CppAssemblies (обычно 20-120 с)',
  };
  const statusFile = path.join(workspace, 'install-status.json');
  try {
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(statusFile, JSON.stringify(status, null, 1), 'utf8');
  } catch (e) { /* read-only */ }

  // 0.90: манифест установки IL2CPP-хука.
  {
    const eng = 'il2cpp';
    manifestAddFile(gameExe, cfgDst, 'config', eng);
    manifestAddFile(gameExe, readmeDst, 'created', eng);
    if (modInstalled) manifestAddFile(gameExe, path.join(modsDir, 'OtHook.dll'), 'hook', eng);
    manifestAddFile(gameExe, path.join(modsDir, 'ot_hook_config.json'), 'config', eng);
    manifestAddFile(gameExe, path.join(gameRoot, 'ot_hook_config.json'), 'config', eng);
    if (fs.existsSync(modsReadmeDst)) manifestAddFile(gameExe, modsReadmeDst, 'created', eng);
    if (proxy) manifestAddFile(gameExe, proxy, 'loader', eng);
  }

  return Object.assign({
    config: cfgDst, readme: readmeDst, gameRoot: gameRoot, workspace: workspace,
    melonloaderDir: melonloaderDir, mlTreeCopied: mlTreeCopied, proxy: proxy, modsDir: modsDir,
    proxyKind: proxyKind, proxyBlocked: proxyBlocked, modInstalled: modInstalled,
    mlRuntimeOk: mlRuntimeOk, assembliesCached: assembliesCached, cpp2ilPresent: cpp2ilPresent,
    dotnet6: dotnet6, statusFile: statusFile,
  }, info);
}

module.exports = { writeHookConfig, setBridgePort, hookRuntimeInfo, hookManifest, removeHooks, rgssRtpPaths, uninstallTool, generateBat, launchGame, parseArgs, postLaunch, portOpen, disableLegacyMtoolHtml, installRenpyHook, installMvHook, installNwHook, installRgssHook, installUnityHook, installIl2CppHook, installWolfHook: wolfLib.installWolfHook, installKrkrHook, installAllHooks, resolveLaunchTarget, godotMainPackArgs, godotInplaceSeam, mainPackSupported, uePatchArgs, ue4ssArgs, ue4ssEnv, findMkxp, backupSaves, importTrsDocForGame, isTauriWebviewExe };
