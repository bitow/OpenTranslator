'use strict';
// ============================================================
// OpenTranslator — файловый менеджер (0.90: защита бэкапов/корзины,
// журнал операций, новые методы проверки/сравнения/архивов).
//
// Безопасный файловый API с корнем-песочницей:
//   root = каталог игры из библиотеки (dirname(game.exe)), либо
//          произвольный корень — только при явном разрешении
//          (allowCustomRoot в конструкторе / env OT_FM_ANY_ROOT=1).
//
//   list(req, dir, {hideBackups})   — файлы/папки: имя, тип, размер, mtime
//   readText(req, file, {max})      — текст (utf8 / utf-16le с BOM), бинарные
//                                     помечаются binary:true (text:null)
//   readBase64(req, file, {max})    — байты в base64 (любой файл)
//   write(req, file, content, {encoding}) — запись; при перезаписи
//                                     существующего — бэкап <file>.otbak
//   rename(req, from, to)           — переименование (to не должен существовать)
//   mkdir(req, dir)                 — создать папку (рекурсивно)
//   remove(req, file)               — не стираем: переносим в .trash/ под корнем
//   copy(req, from, to)             — копирование файла (без перезаписи)
//   search(req, q, {limit})         — рекурсивный поиск по имени (лимит)
//
//   Бэкапы/корзина (0.90):
//     .otbak первого оригинала неприкосновенен; последующие версии —
//     <file>.otbak.<ts> + sidecar <backup>.otmeta.json {v:1,size,sha256,mtime,t,op}.
//     restoreBackup(req, file, {keepBackup, version}) — сверка sidecar, tmp+rename,
//     контрольное чтение+sha256; keepBackup по умолчанию true.
//     restoreTrash(req, trashed, opts) — строгая метка .otmeta.json (битая →
//     fmError('corrupt'), путь не угадывается), сверка size/sha256 после rename.
//     backups(req, dir) — рекурсивно, lstat (без symlink-утечек), поля
//     sha256/size/originalExists/stale/ok/meta.
//     write/rename/remove/copy не могут трогать *.otbak* и .trash/* (forbidden).
//
//   Проверка/журнал/сравнение:
//     hash(req, file)                 — {ok,file,size,sha256,mtime} (стрим)
//     verify(req, file, expect?)      — сверка с expect/sidecar
//     compare(req, file, against, max) — unified diff (текст) / size+hash (бинар)
//     restoreBatch(req, items, opts)  — пакетное восстановление (dryRun, batchId)
//     journal(req, {limit, since})    — журнал операций (JSONL, ротация 2000)
//
//   Архивы:
//     archiveList(req, archive, {offset, limit, q}) — постранично + total/truncated
//     archiveRead(req, archive, entry, {base64, max}) — содержимое записи
//     archiveSearch(req, q, {archive, content, limit, max, budget})
//     archiveDiag(req, archive)       — отчёт о формате/целостности
//     archiveVerify(req, archive, {deep, maxEntries}) — проверка записей/хэшей
//     archives(req)                   — найти архивы в корне игры (xp3/pak/pck/wolf/rpa)
//
// Защита путей: нормализация (backslash -> '/'), запрет абсолютных путей,
// дисков, '..', NUL, зарезервированных имён Windows (CON, NUL, AUX, PRN,
// COM1..9, LPT1..9, хвостовые точка/пробел); проверка реального пути (symlink).
// Лимиты: чтение 2 МБ (MAX_READ), запись 4 МБ (MAX_WRITE), восстановление/хэш
// 64 МБ (MAX_RESTORE/MAX_HASH), поиск 200/50000, diff 256 КБ.
// Коды ошибок (err.code): traversal, invalid, not_found, exists, too_large,
// forbidden, unsupported, corrupt, encrypted, conflict — маршруты в index.js
// превращают их в HTTP-коды (см. сводку исполнителя).
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { openXp3, adler32 } = require('./xp3');
const { readRpa } = require('./rpa');
const ue = require('./ue');
const godot = require('./godot');
const wolf = require('./wolf');
const { FmJournal } = require('./fmjournal');

const MAX_READ = 2 * 1024 * 1024;      // 2 МБ — лимит чтения файла/записи архива
const MAX_WRITE = 4 * 1024 * 1024;     // 4 МБ — лимит записи (readBody пускает 4 МБ)
const MAX_RESTORE = 64 * 1024 * 1024;  // 64 МБ — лимит бэкапа/восстановления/хэша
const MAX_HASH = 64 * 1024 * 1024;
const MAX_DIFF = 262144;               // 256 КБ — лимит текста для unified diff
const MAX_DIFF_LINES = 1200;           // строк в diff (LCS-таблица не растёт бесконечно)
const MAX_DIFF_OUT = 512 * 1024;       // байт итогового unified-текста
const MAX_SEARCH = 200;                // сколько результатов поиска отдаём
const MAX_SCAN = 50000;                // сколько записей обходим при поиске
const MAX_ARCHIVES = 100;              // сколько архивов перечисляем
const MAX_ARCHIVE_LIST = 500;          // страница archiveList по умолчанию
const MAX_ARCHIVE_LIST_HARD = 5000;    // максимум записей одной страницы
const MAX_ARCHIVE_SCAN = 50000;        // сколько записей архива просматриваем
const MAX_BACKUPS = 200;               // сколько бэкапов/записей корзины отдаём
const MAX_BACKUP_SCAN = 2000;
const MAX_BACKUP_DEPTH = 6;
const BACKUP_EXT = '.otbak';
const TRASH_DIR = '.trash';
const TRASH_META_EXT = '.otmeta.json'; // метка корзины / sidecar бэкапа
const HASH_CHUNK = 64 * 1024;

// Ошибка с кодом (маршруты маппят code -> HTTP-статус).
function fmError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

const KNOWN_FM_CODES = new Set([
  'traversal', 'invalid', 'not_found', 'exists', 'too_large',
  'forbidden', 'unsupported', 'corrupt', 'encrypted', 'conflict'
]);

// Ошибки парсеров архивов (xp3/rpa/ue/godot/wolf) → типизированные fmError.
// Сообщение сохраняем (UI/тесты ждут русский текст), код — по смыслу.
function typedArchiveError(e) {
  if (e && KNOWN_FM_CODES.has(e.code)) return e;
  const msg = String(e && e.message || e);
  if (/шифр|encrypt/i.test(msg)) return fmError('encrypted', msg);
  if (/ключ|key/i.test(msg)) return fmError('encrypted', msg);
  if (/не поддерживается|не поддерживаются/i.test(msg)) return fmError('unsupported', msg);
  return fmError('corrupt', msg);
}

// Зарезервированные имена Windows (без учёта регистра и расширения).
const WIN_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

// Нормализация относительного пути: backslash -> '/', '' для корня,
// отбрасываем пустые сегменты и '.'. Любой признак выхода наружу — traversal.
// 0.90: зарезервированные имена Windows и хвостовые точка/пробел — invalid.
function normalizeRel(rel) {
  if (rel == null) return '';
  if (typeof rel !== 'string') throw fmError('invalid', 'путь должен быть строкой');
  if (rel.indexOf('\0') >= 0) throw fmError('traversal', 'путь содержит NUL');
  let r = rel.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(r)) throw fmError('traversal', 'абсолютный путь запрещён');
  if (r.charAt(0) === '/') throw fmError('traversal', 'абсолютный путь запрещён');
  const parts = [];
  for (const seg of r.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') throw fmError('traversal', 'переход .. запрещён');
    if (seg.indexOf(':') >= 0) throw fmError('traversal', 'недопустимый символ в пути');
    if (/[. ]$/.test(seg)) throw fmError('invalid', 'недопустимый путь: сегмент оканчивается точкой или пробелом');
    const stem = seg.split('.')[0].trim();
    if (WIN_RESERVED.test(stem)) throw fmError('invalid', 'зарезервированное имя Windows: ' + seg);
    parts.push(seg);
  }
  return parts.join('/');
}

// abs должен лежать внутри root (учитываем регистр Windows через path.relative).
function assertInside(root, abs) {
  const rel = path.relative(root, abs);
  if (rel === '') return;
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw fmError('traversal', 'путь вне корня песочницы');
  }
}

// Полный путь + защита: сегменты, префикс, symlink-цепочка до существующего
// предка (реальный путь не должен выводить за корень).
// 0.87-фикс (аудит): обход делается через lstat, а не existsSync — висячая
// символическая ссылка (existsSync=false) раньше пропускалась, и запись/чтение
// уходило по ней за пределы песочницы. Ссылки разрешаются по цепочке.
function resolveLinkChain(p, depth) {
  if (depth > 16) throw fmError('traversal', 'слишком длинная цепочка символических ссылок');
  let st = null;
  try { st = fs.lstatSync(p); } catch (e) { st = null; }
  if (!st) return p;                       // цели ещё нет — путь как есть
  if (!st.isSymbolicLink()) {
    try { return fs.realpathSync(p); } catch (e) { return p; }
  }
  let tgt = '';
  try { tgt = fs.readlinkSync(p); } catch (e) { tgt = ''; }
  if (!tgt) return p;
  return resolveLinkChain(path.resolve(path.dirname(p), tgt), depth + 1);
}
function safePath(root, rel) {
  const relN = normalizeRel(rel);
  const abs = relN ? path.resolve(root, ...relN.split('/')) : root;
  assertInside(root, abs);
  let cur = abs;
  for (;;) {
    let st = null;
    try { st = fs.lstatSync(cur); } catch (e) { st = null; }
    if (st) {
      let real;
      if (st.isSymbolicLink()) real = resolveLinkChain(cur, 0);
      else { try { real = fs.realpathSync(cur); } catch (e) { real = cur; } }
      assertInside(root, real);
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return { abs: abs, rel: relN };
}

// Бинарная эвристика: NUL в первых 8 КБ или >10% управляющих байтов.
function isBinary(buf) {
  const n = Math.min(buf.length, 8192);
  let ctrl = 0;
  for (let i = 0; i < n; i++) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32)) ctrl++;
  }
  return n > 0 && ctrl / n > 0.1;
}

const ARCHIVE_KINDS = { '.xp3': 'xp3', '.pak': 'pak', '.pck': 'pck', '.wolf': 'wolf', '.rpa': 'rpa' };
function archiveKind(p) {
  return ARCHIVE_KINDS[path.extname(String(p)).toLowerCase()] || null;
}

function isUePakFileFallbackHeader(abs) {
  try {
    const fd = fs.openSync(abs, 'r');
    try {
      const b = Buffer.alloc(4);
      const n = fs.readSync(fd, b, 0, 4, 0);
      if (n < 4) return false;
      return b.readUInt32LE(0) === 0x5A6F12E1;
    } finally { try { fs.closeSync(fd); } catch (e) { /* noop */ } }
  } catch (e) { return false; }
}

// 0.91 (B8): классификация .pak по сигнатурам (см. docs/audit/091-fs2.md §5.3):
//  - 'ue'       — в хвосте валидный UE-футер (магия 0x5A6F12E1, версия 2..11,
//                 индекс в границах файла);
//  - 'chromium' — UE-футера нет, заголовок DataPack (v5: 05 00 00 00 01 00 00 00,
//                 v4: 04 00 00 00 N) или типовое имя locales/<lang>.pak / *_resources.pak;
//  - 'unknown'  — всё остальное (битый/чужой .pak, при явном открытии — corrupt как раньше).
function sniffPakKind(abs) {
  try {
    const size = fs.statSync(abs).size;
    if (size < 8) return { kind: 'unknown' };
    const win = Math.min(size, (ue && ue.TAIL_WINDOW) || 8192);
    const fd = fs.openSync(abs, 'r');
    let tail, head;
    try {
      tail = Buffer.alloc(win);
      fs.readSync(fd, tail, 0, win, size - win);
      const hn = Math.min(16, size);
      head = Buffer.alloc(hn);
      fs.readSync(fd, head, 0, hn, 0);
    } finally { try { fs.closeSync(fd); } catch (e) { /* noop */ } }
    const footer = (ue && typeof ue.readFooter === 'function') ? ue.readFooter(tail, win, size) : null;
    if (footer && footer.version >= 2 && footer.version <= 11 &&
        footer.indexSize > 0 && footer.indexOffset + footer.indexSize <= size) {
      return { kind: 'ue', footer: footer };
    }
    const u0 = head.length >= 4 ? head.readUInt32LE(0) : 0;
    const u1 = head.length >= 8 ? head.readUInt32LE(4) : 0;
    if (u0 === 5 && u1 === 1) return { kind: 'chromium', reason: 'datapack-v5' };
    if (u0 === 4 && u1 > 0 && 8 + 6 * u1 <= size + 6) return { kind: 'chromium', reason: 'datapack-v4' };
    const norm = String(abs).replace(/\\/g, '/');
    const base = path.basename(abs);
    if (/(^|\/)(locales|resources)\/[^/]+\.pak$/i.test(norm) &&
        (/^[a-z]{2}([-_][A-Z]{2})?\.pak$/i.test(base) || /_resources\.pak$/i.test(base))) {
      return { kind: 'chromium', reason: 'chromium-path' };
    }
    if (isUePakFileFallbackHeader(abs)) return { kind: 'ue', footer: null };
    return { kind: 'unknown' };
  } catch (e) { return { kind: 'unknown' }; }
}

function isUePakFile(abs) {
  return sniffPakKind(abs).kind === 'ue';
}

// 0.91 (B8): текст из архива с авто-определением кодировки.
// Сначала строгий UTF-8; при ошибке — Shift-JIS (частый случай XP3/KiriKiri
// .tjs/.ks), затем EUC-JP / GB18030 с проверкой наличия японских/китайских
// символов. Оригинальные байты не теряются: режим base64 отдаёт их как есть.
function decodeArchiveText(data, wantEnc) {
  const want = String(wantEnc || '').trim().toLowerCase();
  const bytes = Buffer.isBuffer(data) || data instanceof Uint8Array ? Buffer.from(data) : Buffer.from([]);
  const tryDecode = (enc, strict) => {
    try { return new TextDecoder(enc, { fatal: strict !== false }).decode(bytes); }
    catch (e) { return null; }
  };
  if (want) {
    const d = tryDecode(want, false);
    if (d !== null) return { text: d, encoding: want };
  }
  const u8 = tryDecode('utf-8', true);
  if (u8 !== null) return { text: u8, encoding: 'utf-8' };
  const jaCheck = /[\u3040-\u30ff\u4e00-\u9fff]/;
  for (const enc of ['shift_jis', 'euc-jp']) {
    const d = tryDecode(enc, true);
    if (d !== null && jaCheck.test(d)) return { text: d, encoding: enc };
  }
  const gb = tryDecode('gb18030', true);
  if (gb !== null && /[\u4e00-\u9fff]/.test(gb)) return { text: gb, encoding: 'gb18030' };
  return { text: bytes.toString('utf8'), encoding: 'utf-8-lossy' };
}

function parentRel(rel) {
  if (!rel) return null;
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

// --- защита бэкапов/корзины ---------------------------------------------------
// Основной бэкап: <file>.otbak; ротация: <file>.otbak.<ts>;
// sidecar: <backup>.otmeta.json.
function isBackupFile(name) {
  return /\.otbak(\.\d+)?$/i.test(String(name));
}
function isBackupMetaFile(name) {
  return /\.otbak(\.\d+)?\.otmeta\.json$/i.test(String(name));
}
function isBackupLike(name) {
  return isBackupFile(name) || isBackupMetaFile(name);
}
function isTrashRel(rel) {
  return rel === TRASH_DIR || String(rel).startsWith(TRASH_DIR + '/');
}
function isProtectedRel(rel) {
  if (!rel) return false;
  const segs = String(rel).split('/');
  if (segs[0] === TRASH_DIR) return true;
  const base = segs[segs.length - 1];
  return isBackupLike(base);
}

// --- хэширование/чтение -------------------------------------------------------
// sha256 файла потоково (без загрузки в память). max — лимит размера.
function sha256File(abs, opts) {
  const max = opts && opts.max;
  const st = fs.statSync(abs);
  if (max && st.size > max) {
    throw fmError('too_large', 'файл ' + st.size + ' байт больше лимита ' + max);
  }
  const fd = fs.openSync(abs, 'r');
  try {
    const h = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(HASH_CHUNK);
    let total = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, HASH_CHUNK, null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      total += n;
    }
    return { size: total, sha256: h.digest('hex'), mtime: Math.round(st.mtimeMs) };
  } finally { fs.closeSync(fd); }
}

// Прочитать не больше max байт (префикс файла) — для diff/бинарной эвристики.
function readPrefix(abs, max) {
  const st = fs.statSync(abs);
  const len = Math.max(0, Math.min(st.size, max));
  if (!len) return Buffer.alloc(0);
  const fd = fs.openSync(abs, 'r');
  try {
    const b = Buffer.allocUnsafe(len);
    let got = 0;
    while (got < len) {
      const n = fs.readSync(fd, b, got, len - got, got);
      if (n <= 0) break;
      got += n;
    }
    return got === len ? b : b.slice(0, got);
  } finally { fs.closeSync(fd); }
}

// --- unified diff (LCS, без зависимостей) -------------------------------------
function splitDiffLines(buf) {
  const s = buf.toString('utf8');
  if (s === '') return [];
  const lines = s.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '' && /\n$/.test(s)) lines.pop();
  return lines;
}

function unifiedDiff(nameA, nameB, bufA, bufB, opts) {
  const o = opts || {};
  const maxLines = o.maxLines || MAX_DIFF_LINES;
  let A = splitDiffLines(bufA);
  let B = splitDiffLines(bufB);
  let truncated = false;
  if (A.length > maxLines) { A = A.slice(0, maxLines); truncated = true; }
  if (B.length > maxLines) { B = B.slice(0, maxLines); truncated = true; }
  const n = A.length, m = B.length;
  const W = m + 1;
  const dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * W + j] = A[i] === B[j]
        ? dp[(i + 1) * W + j + 1] + 1
        : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push({ t: ' ', s: A[i] }); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) { ops.push({ t: '-', s: A[i] }); i++; }
    else { ops.push({ t: '+', s: B[j] }); j++; }
  }
  while (i < n) { ops.push({ t: '-', s: A[i] }); i++; }
  while (j < m) { ops.push({ t: '+', s: B[j] }); j++; }

  // Группировка изменений с контекстом в 3 строки.
  const ctx = 3;
  const changes = [];
  for (let k = 0; k < ops.length; k++) if (ops[k].t !== ' ') changes.push(k);
  const hunks = [];
  let ci = 0;
  while (ci < changes.length) {
    const first = changes[ci];
    let last = first;
    ci++;
    while (ci < changes.length && changes[ci] - last <= 2 * ctx + 1) { last = changes[ci]; ci++; }
    hunks.push([Math.max(0, first - ctx), Math.min(ops.length, last + ctx + 1)]);
  }
  if (!hunks.length) return { unified: '', hunks: 0, truncated: truncated };

  // Номера строк в old/new для начала каждого hunk.
  const oldAt = new Array(ops.length + 1);
  const newAt = new Array(ops.length + 1);
  let ca = 1, cb = 1;
  for (let k = 0; k < ops.length; k++) {
    oldAt[k] = ca; newAt[k] = cb;
    if (ops[k].t === ' ') { ca++; cb++; }
    else if (ops[k].t === '-') ca++;
    else cb++;
  }
  oldAt[ops.length] = ca; newAt[ops.length] = cb;

  const out = ['--- a/' + nameA, '+++ b/' + nameB];
  for (const [start, stop] of hunks) {
    let oldCount = 0, newCount = 0;
    for (let k = start; k < stop; k++) {
      if (ops[k].t !== '+') oldCount++;
      if (ops[k].t !== '-') newCount++;
    }
    const os = oldCount ? oldAt[start] : oldAt[start] - 1;
    const ns = newCount ? newAt[start] : newAt[start] - 1;
    out.push('@@ -' + os + ',' + oldCount + ' +' + ns + ',' + newCount + ' @@');
    for (let k = start; k < stop; k++) out.push(ops[k].t + ops[k].s);
  }
  let unified = out.join('\n') + '\n';
  if (unified.length > MAX_DIFF_OUT) { unified = unified.slice(0, MAX_DIFF_OUT); truncated = true; }
  return { unified: unified, hunks: hunks.length, truncated: truncated };
}

class Fm {
  // library — экземпляр Library (list() -> [{id, name, exe, ...}]).
  // opts.allowCustomRoot — разрешить произвольный корень (root в запросе).
  // opts.journalDir — каталог журнала (по умолчанию data/fm-journal);
  // opts.journal === false — отключить журнал (для тестов/особых случаев).
  constructor(library, opts) {
    this.library = library || null;
    const o = opts || {};
    this.allowCustomRoot = !!(o.allowCustomRoot || process.env.OT_FM_ANY_ROOT === '1');
    this.maxRead = o.maxRead || MAX_READ;
    this.maxWrite = o.maxWrite || MAX_WRITE;
    this.maxRestore = o.maxRestore || MAX_RESTORE;
    this.maxHash = o.maxHash || MAX_HASH;
    this.journalEnabled = o.journal !== false;
    this.journalStore = this.journalEnabled
      ? new FmJournal({ dir: o.journalDir || undefined, maxLines: o.journalMaxLines || undefined })
      : null;
    this._tmpSeq = 0;
    this._batchCache = new Map();
  }

  // Корень песочницы: папка игры из библиотеки по gameExe, либо customRoot
  // (только с явного разрешения). Возвращает realpath каталога.
  rootFor(gameExe, customRoot) {
    let dir;
    if (customRoot) {
      if (!this.allowCustomRoot) throw fmError('forbidden', 'произвольный корень запрещён (нужно явное разрешение)');
      const cr = String(customRoot);
      if (!path.isAbsolute(cr)) throw fmError('invalid', 'корень должен быть абсолютным путём');
      dir = cr;
    } else {
      const exe = String(gameExe || '');
      if (!exe) throw fmError('invalid', 'нужен gameExe');
      const g = this.library ? this.library.list().find(x => x.exe === exe) : null;
      if (!g) throw fmError('not_found', 'игра не найдена в библиотеке: ' + exe);
      dir = path.dirname(g.exe);
    }
    let real;
    try { real = fs.realpathSync(dir); } catch (e) {
      throw fmError('not_found', 'каталог недоступен: ' + dir);
    }
    let st;
    try { st = fs.statSync(real); } catch (e) { throw fmError('not_found', 'каталог недоступен: ' + dir); }
    if (!st.isDirectory()) throw fmError('invalid', 'корень — не каталог: ' + dir);
    return real;
  }

  // --- журнал / временные файлы ----------------------------------------------
  _journal(req, fields) {
    if (!this.journalStore) return;
    const r = req || {};
    const f = fields || {};
    const entry = {
      ts: f.ts || Date.now(),
      op: f.op || null,
      gameExe: r.gameExe || null,
      root: r.root || null,
      file: f.file != null ? f.file : null,
      size: f.size != null ? f.size : null,
      sha256Before: f.sha256Before || null,
      sha256After: f.sha256After || null,
      backup: f.backup || null,
      result: f.result || 'ok',
      error: f.error != null ? String(f.error) : null
    };
    if (f.to != null) entry.to = f.to;
    if (f.archive != null) entry.archive = f.archive;
    if (f.entry != null) entry.entry = f.entry;
    try {
      this.journalStore.append(r.gameExe || r.root || '', entry);
    } catch (e) { /* журнал не должен ломать файловую операцию */ }
  }

  _writeAtomic(abs, buf) {
    const tmp = abs + '.ottmp.' + process.pid + '.' + (++this._tmpSeq);
    let fd = null;
    try {
      // 0.93 (SEC-08): fsync данных перед rename — иначе после сбоя питания
      // на диске мог остаться пустой/нулевой файл вместо старого содержимого.
      fd = fs.openSync(tmp, 'w');
      let off = 0;
      while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
      try { fs.fsyncSync(fd); } catch (e) { /* noop */ }
      fs.closeSync(fd); fd = null;
      fs.renameSync(tmp, abs);
    } catch (e) {
      try { if (fd !== null) fs.closeSync(fd); } catch (e2) { /* noop */ }
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
  }

  _writeJsonAtomic(abs, obj) {
    this._writeAtomic(abs, Buffer.from(JSON.stringify(obj), 'utf8'));
  }

  // Потоковая копия через tmp + rename (атомарная замена файла).
  _copyAtomic(srcAbs, dstAbs) {
    const tmp = dstAbs + '.ottmp.' + process.pid + '.' + (++this._tmpSeq);
    let sfd = null, dfd = null;
    try {
      sfd = fs.openSync(srcAbs, 'r');
      dfd = fs.openSync(tmp, 'w');
      const buf = Buffer.allocUnsafe(HASH_CHUNK);
      for (;;) {
        const n = fs.readSync(sfd, buf, 0, buf.length, null);
        if (n <= 0) break;
        let off = 0;
        while (off < n) off += fs.writeSync(dfd, buf, off, n - off);
      }
      try { fs.fsyncSync(dfd); } catch (e) { /* noop */ }
      fs.closeSync(dfd); dfd = null;
      fs.closeSync(sfd); sfd = null;
      fs.renameSync(tmp, dstAbs);
    } catch (e) {
      try { if (dfd !== null) fs.closeSync(dfd); } catch (e2) { /* noop */ }
      try { if (sfd !== null) fs.closeSync(sfd); } catch (e2) { /* noop */ }
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
  }

  // Sidecar бэкапа <backup>.otmeta.json → {exists, ok, meta, error}.
  _readSidecar(bakAbs) {
    const p = bakAbs + TRASH_META_EXT;
    let raw;
    try { raw = fs.readFileSync(p, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') return { exists: false, ok: false, meta: null, error: null };
      return { exists: true, ok: false, meta: null, error: String(e && e.message || e) };
    }
    let meta;
    try { meta = JSON.parse(raw); } catch (e) { return { exists: true, ok: false, meta: null, error: 'битый JSON' }; }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { exists: true, ok: false, meta: null, error: 'не объект' };
    if (meta.v !== 1) return { exists: true, ok: false, meta: meta, error: 'неизвестная версия метки' };
    if (!Number.isFinite(meta.size) || meta.size < 0) return { exists: true, ok: false, meta: meta, error: 'битый size' };
    if (typeof meta.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(meta.sha256)) {
      return { exists: true, ok: false, meta: meta, error: 'битый sha256' };
    }
    return { exists: true, ok: true, meta: meta, error: null };
  }

  // 0.91 (T-SEC8c): очистка старых ротаций <file>.otbak.<ts> (оставляем
  // последние keep; первичный .otbak не трогаем).
  _pruneBackupRotations(primaryAbs, keep) {
    const dir = path.dirname(primaryAbs);
    const base = path.basename(primaryAbs) + BACKUP_EXT;
    const escBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('^' + escBase + '\\.(\\d+)$');
    let ents;
    try { ents = fs.readdirSync(dir); } catch (e) { return 0; }
    const rot = [];
    for (const n of ents) {
      const m = re.exec(n);
      if (m) rot.push({ name: n, ver: Number(m[1]) });
    }
    rot.sort((a, b) => b.ver - a.ver);
    let removed = 0;
    for (const r of rot.slice(keep)) {
      try { fs.unlinkSync(path.join(dir, r.name)); } catch (e) { /* noop */ }
      try { fs.unlinkSync(path.join(dir, r.name + TRASH_META_EXT)); } catch (e) { /* noop */ }
      removed++;
    }
    return removed;
  }

  // Создать бэкап файла: первичный <file>.otbak (если его нет — неприкосновенен)
  // либо ротация <file>.otbak.<ts>. Возвращает {backup, backupVersion, size, sha256}.
  _createBackup(targetAbs, targetRel, srcInfo) {
    const primary = targetAbs + BACKUP_EXT;
    let bakAbs = primary;
    let version = null;
    let st = null;
    try { st = fs.lstatSync(primary); } catch (e) {
      if (e && e.code !== 'ENOENT') throw e;
      st = null;
    }
    if (st) {
      if (st.isSymbolicLink()) throw fmError('invalid', 'бэкап — символическая ссылка: ' + targetRel + BACKUP_EXT);
      // Первичный бэкап уже есть — оригинал не трогаем, новую версию в ротацию.
      let ts = Date.now();
      for (;;) {
        bakAbs = primary + '.' + ts;
        let exists = false;
        try { fs.lstatSync(bakAbs); exists = true; } catch (e) { exists = false; }
        if (!exists) break;
        ts++;
      }
      version = String(ts);
    }
    try {
      fs.copyFileSync(targetAbs, bakAbs);
    } catch (e) {
      // Нет места/прав — отказываем в записи, оригинал не трогаем.
      throw fmError('conflict', 'не удалось создать бэкап ' + (targetRel + BACKUP_EXT) + ': ' + (e && e.message || e));
    }
    let h;
    try { h = sha256File(bakAbs, { max: this.maxRestore }); } catch (e) {
      try { fs.unlinkSync(bakAbs); } catch (e2) { /* noop */ }
      throw fmError('conflict', 'не удалось проверить бэкап ' + (targetRel + BACKUP_EXT) + ': ' + (e && e.message || e));
    }
    if (h.size !== srcInfo.size || h.sha256 !== srcInfo.sha256) {
      try { fs.unlinkSync(bakAbs); } catch (e2) { /* noop */ }
      throw fmError('conflict', 'бэкап не совпал с оригиналом: ' + targetRel);
    }
    const meta = {
      v: 1, size: h.size, sha256: h.sha256,
      mtime: srcInfo.mtime != null ? srcInfo.mtime : Math.round(Date.now()),
      t: Date.now(), op: 'backup'
    };
    try {
      this._writeJsonAtomic(bakAbs + TRASH_META_EXT, meta);
    } catch (e) {
      try { fs.unlinkSync(bakAbs); } catch (e2) { /* noop */ }
      throw fmError('conflict', 'не удалось записать метку бэкапа: ' + (e && e.message || e));
    }
    const bakRel = targetRel + BACKUP_EXT + (version ? '.' + version : '');
    // 0.91 (T-SEC8c): retention — не больше 5 ротаций на файл.
    if (version) { try { this._pruneBackupRotations(primary, 5); } catch (e) { /* noop */ } }
    return { backup: bakRel, backupVersion: version, size: h.size, sha256: h.sha256 };
  }

  // Проверить бэкап до восстановления (не изменяя ничего).
  _inspectBackup(tAbs, tRel, version) {
    let bakAbs = tAbs + BACKUP_EXT;
    let bakRel = tRel + BACKUP_EXT;
    let ver = null;
    if (version != null && version !== '') {
      const s = String(version);
      if (!/^\d+$/.test(s)) throw fmError('invalid', 'неверная версия бэкапа');
      ver = s;
      bakAbs = tAbs + BACKUP_EXT + '.' + s;
      bakRel = tRel + BACKUP_EXT + '.' + s;
    }
    let bst;
    try { bst = fs.lstatSync(bakAbs); } catch (e) { throw fmError('not_found', 'бэкап не найден: ' + bakRel); }
    if (bst.isSymbolicLink()) throw fmError('invalid', 'бэкап — символическая ссылка: ' + bakRel);
    if (!bst.isFile()) throw fmError('invalid', 'бэкап — не файл: ' + bakRel);
    if (bst.size > this.maxRestore) {
      throw fmError('too_large', 'бэкап ' + bst.size + ' байт больше лимита ' + this.maxRestore);
    }
    if (bst.size === 0) throw fmError('corrupt', 'бэкап пуст (0 байт): ' + bakRel);
    const sc = this._readSidecar(bakAbs);
    let expected = null;
    let warning = null;
    if (sc.exists) {
      if (!sc.ok) throw fmError('corrupt', 'метка бэкапа повреждена (' + (sc.error || 'ошибка') + '): ' + bakRel);
      expected = { size: sc.meta.size, sha256: String(sc.meta.sha256).toLowerCase() };
    } else {
      // Старый бэкап без sidecar: непустоту уже проверили; хэш считаем фактический.
      warning = 'метка бэкапа отсутствует — проверена только целостность непустого файла';
    }
    const h = sha256File(bakAbs, { max: this.maxRestore });
    if (h.size !== bst.size) throw fmError('corrupt', 'размер бэкапа изменился при чтении: ' + bakRel);
    if (expected && (h.size !== expected.size || h.sha256 !== expected.sha256)) {
      throw fmError('corrupt', 'бэкап не совпадает с меткой: ' + bakRel);
    }
    return {
      bakAbs, bakRel, version: ver,
      expected: expected || { size: h.size, sha256: h.sha256 },
      size: h.size, sha256: h.sha256, warning
    };
  }

  // Проверить запись корзины и её метку (не изменяя ничего).
  _inspectTrash(root, trashed) {
    let name = String(trashed || '').replace(/\\/g, '/');
    if (name.startsWith(TRASH_DIR + '/')) name = name.slice(TRASH_DIR.length + 1);
    if (!name || name.indexOf('/') >= 0 || name === TRASH_DIR) throw fmError('traversal', 'нужно имя файла из .trash');
    if (name.endsWith(TRASH_META_EXT)) throw fmError('invalid', 'это метка корзины, а не файл');
    const t = safePath(root, TRASH_DIR + '/' + name);
    let lst;
    try { lst = fs.lstatSync(t.abs); } catch (e) { throw fmError('not_found', 'в корзине нет: ' + name); }
    if (lst.isSymbolicLink()) throw fmError('invalid', 'запись корзины — символическая ссылка: ' + name);
    if (!lst.isFile()) throw fmError('invalid', 'запись корзины — не файл: ' + name);
    const metaPath = t.abs + TRASH_META_EXT;
    let metaRaw;
    try { metaRaw = fs.readFileSync(metaPath, 'utf8'); } catch (e) {
      throw fmError('corrupt', 'метка корзины отсутствует: ' + name);
    }
    let meta;
    try { meta = JSON.parse(metaRaw); } catch (e) {
      throw fmError('corrupt', 'метка корзины повреждена (JSON): ' + name);
    }
    if (!meta || typeof meta !== 'object' || typeof meta.rel !== 'string' || !meta.rel.trim()) {
      throw fmError('corrupt', 'метка корзины без исходного пути: ' + name);
    }
    let rel;
    try { rel = normalizeRel(meta.rel); } catch (e) {
      throw fmError('corrupt', 'метка корзины содержит недопустимый путь: ' + name);
    }
    if (!rel || isTrashRel(rel) || isProtectedRel(rel)) {
      throw fmError('corrupt', 'метка корзины указывает на недопустимый путь: ' + name);
    }
    const h = sha256File(t.abs);
    let warning = null;
    if (meta.sha256 !== undefined || meta.size !== undefined) {
      if (typeof meta.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(meta.sha256) ||
        !Number.isFinite(meta.size) || meta.size !== h.size) {
        throw fmError('corrupt', 'метка корзины не совпадает с файлом (размер/хэш): ' + name);
      }
      if (meta.sha256.toLowerCase() !== h.sha256) {
        throw fmError('corrupt', 'хэш записи корзины не совпадает с меткой: ' + name);
      }
    } else {
      // Старая метка 0.86–0.89 (только rel/t): без хэша, но непустоту проверяем.
      if (h.size === 0) throw fmError('corrupt', 'запись корзины пуста: ' + name);
      warning = 'метка корзины без size/sha256 (старый формат) — проверена только непустота';
    }
    return { name, abs: t.abs, rel: t.rel, meta, dstRel: rel, size: h.size, sha256: h.sha256, warning };
  }

  // --- путь файла для скачивания (без лимита предпросмотра) -------------------
  // Тот же safePath + песочница, что у readBase64, но без ограничения размера:
  // GET /api/fm/download стримит файл целиком.
  resolveFile(req, file) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, file);
    if (!t.rel) throw fmError('invalid', 'нужен файл');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'файл не найден: ' + t.rel);
    const st = fs.statSync(t.abs);
    if (st.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
    return { abs: t.abs, rel: t.rel, size: st.size };
  }

  // --- листинг каталога -------------------------------------------------------
  list(req, dir, opts) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const o = opts || {};
    const hideBackups = o.hideBackups !== false;
    const t = safePath(root, dir || '');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'каталог не найден: ' + (t.rel || '.'));
    const st = fs.statSync(t.abs);
    if (!st.isDirectory()) throw fmError('invalid', 'не каталог: ' + t.rel);
    const entries = [];
    for (const name of fs.readdirSync(t.abs)) {
      if (hideBackups && (name === TRASH_DIR || isBackupLike(name))) continue;
      const p = path.join(t.abs, name);
      let s;
      try { s = fs.lstatSync(p); } catch (e) { continue; }
      const isLink = s.isSymbolicLink();
      const isDir = !isLink && s.isDirectory();
      entries.push({
        name: name,
        type: isLink ? 'link' : (isDir ? 'dir' : 'file'),
        size: isDir ? 0 : s.size,
        mtime: Math.round(s.mtimeMs)
      });
    }
    entries.sort((a, b) => {
      const da = a.type === 'dir' ? 0 : 1, db = b.type === 'dir' ? 0 : 1;
      if (da !== db) return da - db;
      return a.name.localeCompare(b.name);
    });
    return {
      ok: true,
      rootName: path.basename(root),
      dir: t.rel,
      parent: parentRel(t.rel),
      entries: entries
    };
  }

  // --- чтение текста ----------------------------------------------------------
  readText(req, file, opts) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const max = (opts && opts.max) || this.maxRead;
    const t = safePath(root, file);
    if (!t.rel) throw fmError('invalid', 'нужен файл');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'файл не найден: ' + t.rel);
    const st = fs.statSync(t.abs);
    if (st.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
    if (st.size > max) throw fmError('too_large', 'файл ' + st.size + ' байт больше лимита ' + max);
    const buf = fs.readFileSync(t.abs);
    // UTF-16LE с BOM — это текст (в .ks/.dat Kirikiri частый случай).
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      return {
        ok: true, file: t.rel, size: buf.length, binary: false,
        encoding: 'utf-16le', text: buf.slice(2).toString('utf16le')
      };
    }
    if (isBinary(buf)) {
      return { ok: true, file: t.rel, size: buf.length, binary: true, encoding: null, text: null };
    }
    return { ok: true, file: t.rel, size: buf.length, binary: false, encoding: 'utf8', text: buf.toString('utf8') };
  }

  // --- чтение base64 ----------------------------------------------------------
  readBase64(req, file, opts) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const max = (opts && opts.max) || this.maxRead;
    const t = safePath(root, file);
    if (!t.rel) throw fmError('invalid', 'нужен файл');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'файл не найден: ' + t.rel);
    const st = fs.statSync(t.abs);
    if (st.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
    if (st.size > max) throw fmError('too_large', 'файл ' + st.size + ' байт больше лимита ' + max);
    const buf = fs.readFileSync(t.abs);
    return { ok: true, file: t.rel, size: buf.length, binary: isBinary(buf), base64: buf.toString('base64') };
  }

  // --- запись -----------------------------------------------------------------
  // encoding: 'utf8' (по умолчанию) | 'base64' | 'utf16le' (добавляет BOM).
  // При перезаписи существующего файла — бэкап: первичный <file>.otbak
  // (создаётся только если его нет — первый оригинал неприкосновенен),
  // последующие версии — <file>.otbak.<ts>. Возвращает backup/backupVersion.
  write(req, file, content, opts) {
    const r = req || {};
    const o = opts || {};
    const fileForLog = typeof file === 'string' ? file : null;
    try {
      const root = this.rootFor(r.gameExe, r.root);
      const enc = o.encoding || 'utf8';
      if (typeof content !== 'string') throw fmError('invalid', 'нужно содержимое (строка)');
      const t = safePath(root, file);
      if (!t.rel) throw fmError('invalid', 'нужен файл');
      if (isProtectedRel(t.rel)) throw fmError('forbidden', 'запись в защищённый путь запрещена: ' + t.rel);
      let buf;
      if (enc === 'base64') {
        buf = Buffer.from(content, 'base64');
      } else if (enc === 'utf16le') {
        buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, 'utf16le')]);
      } else if (enc === 'utf8') {
        buf = Buffer.from(content, 'utf8');
      } else {
        throw fmError('invalid', 'кодировка не поддерживается: ' + enc);
      }
      if (buf.length > this.maxWrite) {
        throw fmError('too_large', 'запись ' + buf.length + ' байт больше лимита ' + this.maxWrite);
      }
      let existed = false;
      let st = null;
      if (fs.existsSync(t.abs)) {
        st = fs.statSync(t.abs);
        if (st.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
        existed = true;
      }
      let backup = null, backupVersion = null, before = null;
      if (existed) {
        if (st.size > this.maxRestore) {
          throw fmError('too_large', 'файл ' + st.size + ' байт больше лимита бэкапа ' + this.maxRestore);
        }
        const srcInfo = sha256File(t.abs, { max: this.maxRestore });
        before = srcInfo.sha256;
        if (!o.noBackup) {
          const res = this._createBackup(t.abs, t.rel, srcInfo);
          backup = res.backup;
          backupVersion = res.backupVersion;
        }
      }
      fs.mkdirSync(path.dirname(t.abs), { recursive: true });
      this._writeAtomic(t.abs, buf);
      const after = crypto.createHash('sha256').update(buf).digest('hex');
      const out = {
        ok: true, file: t.rel, size: buf.length, created: !existed,
        backup: backup, backupVersion: backupVersion
      };
      this._journal(r, {
        op: 'write', file: t.rel, size: buf.length,
        sha256Before: before, sha256After: after, backup: backup, result: 'ok'
      });
      return out;
    } catch (e) {
      this._journal(r, {
        op: 'write', file: fileForLog,
        result: e && e.code === 'corrupt' ? 'corrupt' : 'error',
        error: String(e && e.message || e)
      });
      throw e;
    }
  }

  // --- переименование ---------------------------------------------------------
  rename(req, from, to) {
    const r = req || {};
    try {
      const root = this.rootFor(r.gameExe, r.root);
      const a = safePath(root, from);
      const b = safePath(root, to);
      if (!a.rel) throw fmError('invalid', 'нужен исходный путь');
      if (!b.rel) throw fmError('invalid', 'нужен новый путь');
      if (isTrashRel(a.rel)) throw fmError('forbidden', 'из .trash переименовывать нельзя');
      if (isProtectedRel(a.rel)) throw fmError('forbidden', 'переименование защищённого файла запрещено: ' + a.rel);
      if (isProtectedRel(b.rel)) throw fmError('forbidden', 'переименование в защищённый путь запрещено: ' + b.rel);
      if (!fs.existsSync(a.abs)) throw fmError('not_found', 'не найдено: ' + a.rel);
      if (fs.existsSync(b.abs)) throw fmError('exists', 'уже существует: ' + b.rel);
      fs.mkdirSync(path.dirname(b.abs), { recursive: true });
      fs.renameSync(a.abs, b.abs);
      this._journal(r, { op: 'rename', file: a.rel, to: b.rel, result: 'ok' });
      return { ok: true, from: a.rel, to: b.rel };
    } catch (e) {
      this._journal(r, {
        op: 'rename', file: typeof from === 'string' ? from : null,
        result: e && e.code === 'corrupt' ? 'corrupt' : 'error',
        error: String(e && e.message || e)
      });
      throw e;
    }
  }

  // --- создать папку ----------------------------------------------------------
  mkdir(req, dir) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, dir);
    if (!t.rel) throw fmError('invalid', 'нужно имя папки');
    if (fs.existsSync(t.abs)) {
      if (fs.statSync(t.abs).isDirectory()) return { ok: true, dir: t.rel, created: false };
      throw fmError('exists', 'файл с таким именем уже есть: ' + t.rel);
    }
    fs.mkdirSync(t.abs, { recursive: true });
    return { ok: true, dir: t.rel, created: true };
  }

  // --- удаление: перенос в .trash/ под корнем (не безвозвратно) ---------------
  remove(req, file) {
    const r = req || {};
    try {
      const root = this.rootFor(r.gameExe, r.root);
      const t = safePath(root, file);
      if (!t.rel) throw fmError('invalid', 'нельзя удалить корень');
      if (t.rel === TRASH_DIR) throw fmError('invalid', 'нельзя удалять .trash');
      if (isTrashRel(t.rel)) throw fmError('forbidden', 'нельзя удалять из .trash через ФМ');
      if (isProtectedRel(t.rel)) throw fmError('forbidden', 'удаление защищённого файла запрещено: ' + t.rel);
      if (!fs.existsSync(t.abs)) throw fmError('not_found', 'не найдено: ' + t.rel);
      const lst = fs.lstatSync(t.abs);
      if (lst.isSymbolicLink()) throw fmError('invalid', 'удаление символических ссылок не поддерживается: ' + t.rel);
      let size = 0, sha256 = null, origMtime = null;
      if (lst.isFile()) {
        const info = sha256File(t.abs);
        size = info.size; sha256 = info.sha256; origMtime = info.mtime;
      }
      const trashDir = path.join(root, TRASH_DIR);
      fs.mkdirSync(trashDir, { recursive: true });
      const base = path.basename(t.abs);
      const stamp = Date.now();
      let dest = path.join(trashDir, stamp + '-' + base);
      let k = 1;
      while (fs.existsSync(dest)) dest = path.join(trashDir, stamp + '-' + k++ + '-' + base);
      fs.renameSync(t.abs, dest);
      // 0.86: метка исходного пути; 0.90: + size/sha256 для проверки при восстановлении.
      const meta = { v: 1, rel: t.rel, t: Date.now(), size: size, sha256: sha256, origMtime: origMtime };
      try {
        this._writeJsonAtomic(dest + TRASH_META_EXT, meta);
      } catch (e) {
        // Метка не записалась — возвращаем файл на место, корзина без метки
        // невосстановима (restoreTrash откажет).
        try { fs.renameSync(dest, t.abs); } catch (e2) { /* noop */ }
        throw fmError('conflict', 'не удалось записать метку корзины: ' + (e && e.message || e));
      }
      const trashedTo = TRASH_DIR + '/' + path.basename(dest);
      this._journal(r, {
        op: 'remove', file: t.rel, size: size, sha256Before: sha256,
        backup: trashedTo, result: 'ok'
      });
      return { ok: true, file: t.rel, trashedTo: trashedTo, size: size, sha256: sha256 };
    } catch (e) {
      this._journal(r, {
        op: 'remove', file: typeof file === 'string' ? file : null,
        result: e && e.code === 'corrupt' ? 'corrupt' : 'error',
        error: String(e && e.message || e)
      });
      throw e;
    }
  }

  // --- копирование файла (без перезаписи) -------------------------------------
  copy(req, from, to) {
    const r = req || {};
    try {
      const root = this.rootFor(r.gameExe, r.root);
      const a = safePath(root, from);
      const b = safePath(root, to);
      if (!a.rel) throw fmError('invalid', 'нужен исходный путь');
      if (!b.rel) throw fmError('invalid', 'нужен новый путь');
      if (isTrashRel(a.rel)) throw fmError('forbidden', 'из .trash копировать нельзя');
      if (isProtectedRel(b.rel)) throw fmError('forbidden', 'копирование в защищённый путь запрещено: ' + b.rel);
      if (!fs.existsSync(a.abs)) throw fmError('not_found', 'не найдено: ' + a.rel);
      const st = fs.statSync(a.abs);
      if (st.isDirectory()) throw fmError('invalid', 'копирование папок не поддерживается: ' + a.rel);
      if (st.size > this.maxWrite) throw fmError('too_large', 'файл ' + st.size + ' байт больше лимита ' + this.maxWrite);
      if (fs.existsSync(b.abs)) throw fmError('exists', 'уже существует: ' + b.rel);
      fs.mkdirSync(path.dirname(b.abs), { recursive: true });
      fs.copyFileSync(a.abs, b.abs);
      let after = null;
      try { after = sha256File(b.abs, { max: this.maxHash }).sha256; } catch (e) { after = null; }
      this._journal(r, { op: 'copy', file: a.rel, to: b.rel, size: st.size, sha256After: after, result: 'ok' });
      return { ok: true, from: a.rel, to: b.rel, size: st.size };
    } catch (e) {
      this._journal(r, {
        op: 'copy', file: typeof from === 'string' ? from : null,
        result: e && e.code === 'corrupt' ? 'corrupt' : 'error',
        error: String(e && e.message || e)
      });
      throw e;
    }
  }

  // --- восстановление файла из бэкапа <file>.otbak (или .otbak.<ts>) ----------
  // Сверяет sidecar (size+sha256), при расхождении/пустом/битом JSON —
  // fmError('corrupt') и ничего не затирает. Запись через tmp+rename,
  // контрольное чтение+sha256; keepBackup по умолчанию true.
  restoreBackup(req, file, opts) {
    const r = req || {};
    const o = opts || {};
    const ctx = { file: typeof file === 'string' ? file : null, backup: null, sha256Before: null };
    try {
      const root = this.rootFor(r.gameExe, r.root);
      const t = safePath(root, file);
      if (!t.rel) throw fmError('invalid', 'нужен файл');
      if (isTrashRel(t.rel)) throw fmError('invalid', 'это путь корзины, а не файл игры');
      if (t.rel.endsWith(BACKUP_EXT) || isProtectedRel(t.rel)) {
        throw fmError('invalid', 'укажите исходный файл без ' + BACKUP_EXT);
      }
      const kept = o.keepBackup !== false;
      const info = this._inspectBackup(t.abs, t.rel, o.version);
      ctx.backup = info.bakRel;
      if (fs.existsSync(t.abs)) {
        const cur = fs.statSync(t.abs);
        if (cur.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
        try { ctx.sha256Before = sha256File(t.abs, { max: this.maxRestore }).sha256; } catch (e) { ctx.sha256Before = null; }
      }
      fs.mkdirSync(path.dirname(t.abs), { recursive: true });
      // 0.91/T-SEC8b: сохраняем предыдущее содержимое на время подмены;
      // при ошибке пост-проверки возвращаем его (раньше файл оставался
      // перезаписанным, а restore бросал corrupt).
      let prevSnap = null;
      if (fs.existsSync(t.abs)) {
        prevSnap = t.abs + '.otrestore.' + process.pid + '.tmp';
        try { fs.copyFileSync(t.abs, prevSnap); } catch (e) { prevSnap = null; }
      }
      const rollbackPrev = () => {
        if (!prevSnap) return;
        try { fs.renameSync(prevSnap, t.abs); } catch (e) { try { fs.copyFileSync(prevSnap, t.abs); fs.unlinkSync(prevSnap); } catch (e2) { /* noop */ } }
      };
      this._copyAtomic(info.bakAbs, t.abs);
      // Контрольное перечитывание записанного файла.
      const after = sha256File(t.abs, { max: this.maxRestore });
      if (after.size !== info.expected.size || after.sha256 !== info.expected.sha256) {
        rollbackPrev();
        throw fmError('corrupt', 'проверка после восстановления не пройдена: ' + t.rel);
      }
      if (prevSnap) { try { fs.unlinkSync(prevSnap); } catch (e) { /* noop */ } }
      let backupKept = true;
      if (!kept) {
        // Удаляем бэкап только после успешной проверки записанного файла.
        try { fs.unlinkSync(info.bakAbs); } catch (e) { /* noop */ }
        try { fs.unlinkSync(info.bakAbs + TRASH_META_EXT); } catch (e) { /* noop */ }
        backupKept = false;
      }
      const out = {
        ok: true, file: t.rel, restored: true, size: after.size, sha256: after.sha256,
        verified: true, backupKept: backupKept, backup: info.bakRel
      };
      if (info.warning) out.warning = info.warning;
      this._journal(r, {
        op: 'restoreBackup', file: t.rel, size: after.size,
        sha256Before: ctx.sha256Before, sha256After: after.sha256,
        backup: info.bakRel, result: 'ok'
      });
      return out;
    } catch (e) {
      this._journal(r, {
        op: 'restoreBackup', file: ctx.file, sha256Before: ctx.sha256Before, backup: ctx.backup,
        result: e && e.code === 'corrupt' ? 'corrupt' : 'error',
        error: String(e && e.message || e)
      });
      throw e;
    }
  }

  // --- восстановление файла из корзины .trash ---------------------------------
  // trashed — имя записи в .trash (как вернул remove: '1234567890-Имя'
  // или '.trash/1234567890-1-Имя'). Метка .otmeta.json обязательна: битая/
  // отсутствующая → fmError('corrupt') (путь не угадываем). После rename
  // перечитываем и сверяем size+sha256.
  restoreTrash(req, trashed, opts) {
    const r = req || {};
    const nameForLog = typeof trashed === 'string' ? trashed : null;
    const ctx = { file: null, backup: nameForLog };
    try {
      const root = this.rootFor(r.gameExe, r.root);
      const info = this._inspectTrash(root, trashed);
      const dst = safePath(root, info.dstRel);
      if (!dst.rel) throw fmError('invalid', 'не удалось определить исходное имя');
      ctx.file = dst.rel;
      if (fs.existsSync(dst.abs)) throw fmError('exists', 'файл уже существует: ' + dst.rel);
      fs.mkdirSync(path.dirname(dst.abs), { recursive: true });
      // 0.91/T-SEC8b: проверяем содержимое ДО rename; при ошибке файл
      // остаётся в корзине с меткой, ничего не теряется.
      const pre = sha256File(info.abs);
      if (pre.size !== info.size || pre.sha256 !== info.sha256) {
        throw fmError('corrupt', 'проверка перед восстановлением из корзины не пройдена: ' + dst.rel);
      }
      fs.renameSync(info.abs, dst.abs);
      // Проверка после rename: содержимое на новом месте совпадает с ожидаемым.
      const after = sha256File(dst.abs);
      if (after.size !== info.size || after.sha256 !== info.sha256) {
        try { fs.renameSync(dst.abs, info.abs); } catch (eRb) { /* пробуем вернуть */ }
        throw fmError('corrupt', 'проверка после восстановления из корзины не пройдена: ' + dst.rel);
      }
      try { fs.unlinkSync(info.abs + TRASH_META_EXT); } catch (e) { /* noop */ }
      const out = {
        ok: true, trashed: info.rel, restoredTo: dst.rel,
        size: after.size, sha256: after.sha256, verified: true
      };
      if (info.warning) out.warning = info.warning;
      this._journal(r, {
        op: 'restoreTrash', file: dst.rel, size: after.size,
        sha256After: after.sha256, backup: info.rel, result: 'ok'
      });
      return out;
    } catch (e) {
      this._journal(r, {
        op: 'restoreTrash', file: ctx.file, backup: ctx.backup,
        result: e && e.code === 'corrupt' ? 'corrupt' : 'error',
        error: String(e && e.message || e)
      });
      throw e;
    }
  }

  // 0.86: список восстановимого — .otbak (и ротации) рекурсивно + записи корзины.
  // 0.90: lstat (без symlink-утечек), поля sha256/size/originalExists/stale/ok/meta.
  backups(req, dir) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, dir || '');
    if (t.rel && fs.existsSync(t.abs) && !fs.statSync(t.abs).isDirectory()) {
      throw fmError('invalid', 'не каталог: ' + t.rel);
    }
    const out = { ok: true, dir: t.rel, backups: [], trash: [], truncated: false };
    const found = [];
    let scanned = 0;
    const walk = (absDir, relDir, depth) => {
      if (depth > MAX_BACKUP_DEPTH) { out.truncated = true; return; }
      let names;
      try { names = fs.readdirSync(absDir); } catch (e) { return; }
      for (const name of names) {
        if (scanned >= MAX_BACKUP_SCAN) { out.truncated = true; return; }
        if (relDir === '' && name === TRASH_DIR) continue;
        if (name === '.git' || name === 'node_modules') continue;
        const abs = path.join(absDir, name);
        let s;
        try { s = fs.lstatSync(abs); } catch (e) { continue; }
        if (s.isSymbolicLink()) continue; // без утечек size/mtime внешних целей
        scanned++;
        const rel = relDir ? relDir + '/' + name : name;
        if (s.isDirectory()) { walk(abs, rel, depth + 1); continue; }
        if (!isBackupFile(name)) continue;
        found.push({ rel: rel, abs: abs, mtime: Math.round(s.mtimeMs), size: s.size });
      }
    };
    try {
      if (!t.rel || (fs.existsSync(t.abs) && fs.statSync(t.abs).isDirectory())) walk(t.abs, t.rel, 0);
    } catch (e) { /* нет каталога — пусто */ }
    found.sort((a, b) => b.mtime - a.mtime);
    if (found.length > MAX_BACKUPS) out.truncated = true;
    for (const f of found.slice(0, MAX_BACKUPS)) {
      const m = /^(.*)\.otbak(?:\.(\d+))?$/.exec(f.rel);
      if (!m) continue;
      const origRel = m[1];
      const version = m[2] || null;
      const origAbs = path.join(root, ...origRel.split('/'));
      let origExists = false, origMtime = null;
      try {
        const os = fs.statSync(origAbs);
        if (os.isFile()) { origExists = true; origMtime = Math.round(os.mtimeMs); }
      } catch (e) { origExists = false; }
      const sc = this._readSidecar(f.abs);
      let h = null;
      try { h = sha256File(f.abs, { max: this.maxHash }); } catch (e) { h = null; }
      const size = h ? h.size : f.size;
      const sha = h ? h.sha256 : (sc.exists && sc.ok ? String(sc.meta.sha256).toLowerCase() : null);
      let metaOk = null, ok;
      if (sc.exists) {
        metaOk = !!sc.ok && sc.meta.size === size &&
          (h ? String(sc.meta.sha256).toLowerCase() === h.sha256 : true);
        ok = !!metaOk && size > 0;
      } else {
        // Старый бэкап без метки: цел, если непуст (хэш посчитан фактически).
        ok = size > 0 && !!h;
      }
      const stale = !!(origExists && origMtime !== null && origMtime > f.mtime);
      out.backups.push({
        file: origRel, backup: f.rel, version: version,
        size: size, sha256: sha, mtime: f.mtime,
        originalExists: origExists, originalMtime: origMtime, stale: stale,
        meta: metaOk, ok: ok
      });
    }
    try {
      const trashDir = path.join(root, TRASH_DIR);
      if (fs.existsSync(trashDir) && fs.statSync(trashDir).isDirectory()) {
        for (const name of fs.readdirSync(trashDir)) {
          if (name.endsWith(TRASH_META_EXT)) continue;
          const abs = path.join(trashDir, name);
          let st;
          try { st = fs.lstatSync(abs); } catch (e) { continue; }
          if (st.isSymbolicLink() || !st.isFile()) continue;
          let meta = null, metaOk = false, err = null;
          try {
            const mm = JSON.parse(fs.readFileSync(abs + TRASH_META_EXT, 'utf8'));
            if (mm && typeof mm === 'object' && typeof mm.rel === 'string' && mm.rel.trim()) {
              let rel = null;
              try { rel = normalizeRel(mm.rel); } catch (e) { rel = null; }
              if (rel && !isTrashRel(rel) && !isProtectedRel(rel)) { meta = mm; metaOk = true; }
              else err = 'corrupt';
            } else err = 'corrupt';
          } catch (e) { err = 'corrupt'; }
          let h = null;
          try { h = sha256File(abs, { max: this.maxHash }); } catch (e) { h = null; }
          let ok = false, sha = h ? h.sha256 : null, size = h ? h.size : st.size;
          if (metaOk) {
            const hasHash = typeof meta.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(meta.sha256);
            if (hasHash) {
              // Файл больше лимита хэширования (h=null) — сверяем хотя бы размер.
              ok = h ? (h.size === meta.size && h.sha256 === String(meta.sha256).toLowerCase())
                : (Number.isFinite(meta.size) && meta.size === st.size);
              sha = h ? h.sha256 : String(meta.sha256).toLowerCase();
              if (!ok) err = 'corrupt';
            } else {
              // Старый формат метки (0.86–0.89): только непустота.
              ok = !!h && h.size > 0;
              if (!ok) err = 'corrupt';
            }
          } else {
            err = 'corrupt';
          }
          const item = {
            name: name, original: metaOk ? meta.rel : null,
            size: size, sha256: sha, mtime: Math.round(st.mtimeMs), ok: ok, metaOk: metaOk
          };
          if (err) item.error = err;
          out.trash.push(item);
        }
        out.trash.sort((a, b) => b.mtime - a.mtime);
        if (out.trash.length > MAX_BACKUPS) { out.trash = out.trash.slice(0, MAX_BACKUPS); out.truncated = true; }
      }
    } catch (e) { /* корзины нет — пусто */ }
    return out;
  }

  // --- поиск по имени (рекурсивно, с лимитом) ---------------------------------
  search(req, q, opts) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const o = opts || {};
    const query = String(q == null ? '' : q).trim().toLowerCase();
    if (!query) throw fmError('invalid', 'нужен запрос поиска');
    const limit = Math.max(1, Math.min(o.limit || MAX_SEARCH, MAX_SEARCH));
    const maxScan = o.maxScan || MAX_SCAN;
    const entries = [];
    let scanned = 0;
    let truncated = false;
    const walk = (absDir, relDir) => {
      let names;
      try { names = fs.readdirSync(absDir); } catch (e) { return; }
      for (const name of names) {
        if (truncated) return;
        if (name === TRASH_DIR || isBackupLike(name)) continue;
        const p = path.join(absDir, name);
        let s;
        try { s = fs.lstatSync(p); } catch (e) { continue; }
        if (s.isSymbolicLink()) continue;
        scanned++;
        if (scanned > maxScan) { truncated = true; return; }
        const rel = relDir ? relDir + '/' + name : name;
        if (name.toLowerCase().indexOf(query) >= 0) {
          if (entries.length >= limit) { truncated = true; return; }
          entries.push({
            name: name, path: rel, type: s.isDirectory() ? 'dir' : 'file',
            size: s.isDirectory() ? 0 : s.size, mtime: Math.round(s.mtimeMs)
          });
        }
        if (s.isDirectory()) walk(p, rel);
      }
    };
    walk(root, '');
    return { ok: true, query: query, entries: entries, scanned: scanned, truncated: truncated };
  }

  // --- архивы: поиск файлов-архивов в корне -----------------------------------
  archives(req, opts) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const o = opts || {};
    const found = [];
    let scanned = 0;
    const skipped = { chromiumPak: 0, unknownPak: 0 };
    const maxScan = o.maxScan || MAX_SCAN;
    const walk = (absDir, relDir) => {
      let names;
      try { names = fs.readdirSync(absDir); } catch (e) { return; }
      for (const name of names) {
        if (found.length >= MAX_ARCHIVES || scanned >= maxScan) return;
        if (name === TRASH_DIR) continue;
        const p = path.join(absDir, name);
        let s;
        try { s = fs.lstatSync(p); } catch (e) { continue; }
        if (s.isSymbolicLink()) continue;
        scanned++;
        const rel = relDir ? relDir + '/' + name : name;
        if (s.isDirectory()) walk(p, rel);
        else {
          const kind = archiveKind(name);
          if (kind) {
            // 0.91 (B8): ресурсные .pak Chromium/Electron (locales/*.pak и т.п.)
            // и битые .pak в список игровых архивов не попадают.
            if (kind === 'pak') {
              const sniff = sniffPakKind(p);
              if (sniff.kind === 'chromium') { skipped.chromiumPak++; continue; }
              if (sniff.kind !== 'ue') { skipped.unknownPak++; continue; }
              found.push({ path: rel, name: name, kind: kind, size: s.size, vendor: 'unreal' });
              continue;
            }
            found.push({ path: rel, name: name, kind: kind, size: s.size });
          }
        }
      }
    };
    walk(root, '');
    return { ok: true, archives: found, skipped: skipped };
  }

  // --- единый адаптер архива --------------------------------------------------
  // Возвращает {kind, raw, entries:[{name,size,encrypted,deleted?,hash?,md5?}],
  //              read(name,max), close()}.
  _openArchive(kind, abs) {
    try {
      if (kind === 'xp3') {
        const arc = openXp3(abs);
        return {
          kind: kind, raw: arc,
          entries: arc.entries.map(e => ({
            name: e.name, size: e.uSize, packedSize: e.pSize,
            encrypted: !!e.encrypted,
            hash: (e.hash !== null && e.hash !== undefined) ? e.hash : null,
            compressed: e.segs.some(s => s.compressed)
          })),
          read: (name, max) => arc.read(name, { max: max }),
          close: () => { try { arc.close(); } catch (e) { /* noop */ } }
        };
      }
      if (kind === 'pak') {
        // 0.91 (B8): Chromium DataPack (locales/*.pak, resources.pak) —
        // честный unsupported вместо падения парсера; битый .pak ('unknown')
        // по-прежнему даёт corrupt из readPak (тесты 090 ожидают 409).
        const sniff = sniffPakKind(abs);
        if (sniff.kind === 'chromium') {
          throw fmError('unsupported', 'Chromium .pak (' + path.basename(abs) + ') — служебный файл, не игровой архив');
        }
        const pak = ue.readPak(abs);
        return {
          kind: kind, raw: pak,
          entries: pak.entries.map(e => ({
            name: e.name, size: e.uncompressedSize, packedSize: e.size,
            compression: e.compression, encrypted: !!e.encrypted, deleted: !!e.deleted,
            hash: e.hash || null
          })),
          read: (name, max) => pak.readEntry(name, { maxOutputLength: max }),
          close: () => { try { pak.close(); } catch (e) { /* noop */ } }
        };
      }
      if (kind === 'pck') {
        const pck = godot.openPck(abs);
        return {
          kind: kind, raw: pck,
          entries: pck.list().map(e => ({
            name: e.path, size: e.size, encrypted: !!e.encrypted,
            removed: !!e.removed, delta: !!e.delta, md5: e.md5 || null
          })),
          read: (name) => pck.read(name),
          close: () => { /* pck читается в память, закрывать нечего */ }
        };
      }
      if (kind === 'wolf') {
        const map = wolf.readWolfArchive(abs);
        return {
          kind: kind, raw: { map: map },
          entries: Array.from(map.entries()).map(([name, data]) => ({
            name: name, size: data ? data.length : 0, encrypted: false, ok: !!data
          })),
          read: (name) => {
            if (map.has(name)) return map.get(name);
            const low = String(name).toLowerCase();
            for (const [n, d] of map) if (n.toLowerCase() === low) return d;
            return null;
          },
          close: () => { /* noop */ }
        };
      }
      if (kind === 'rpa') {
        const arc = readRpa(abs);
        if (!arc) throw fmError('corrupt', 'RPA: заголовок не распознан');
        return {
          kind: kind, raw: arc,
          entries: arc.entries().map(e => ({ name: e.name, size: e.size, encrypted: false })),
          read: (name, max) => {
            const d = arc.read(name);
            if (d && max && d.length > max) {
              throw fmError('too_large', 'запись ' + d.length + ' байт больше лимита ' + max);
            }
            return d;
          },
          close: () => { if (arc.close) { try { arc.close(); } catch (e) { /* noop */ } } }
        };
      }
      throw fmError('unsupported', 'неизвестный тип архива');
    } catch (e) {
      throw typedArchiveError(e);
    }
  }

  // Открыть архив и вернуть список записей (0.90: offset/limit/q, total, truncated).
  archiveList(req, archivePath, opts) {
    const r = req || {};
    const o = opts || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, archivePath);
    if (!t.rel) throw fmError('invalid', 'нужен путь к архиву');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'архив не найден: ' + t.rel);
    const kind = archiveKind(t.abs);
    if (!kind) throw fmError('unsupported', 'неизвестный тип архива: ' + path.extname(t.abs));
    const offset = Math.max(0, parseInt(o.offset, 10) || 0);
    const limit = Math.max(1, Math.min(parseInt(o.limit, 10) || MAX_ARCHIVE_LIST, MAX_ARCHIVE_LIST_HARD));
    const q = String(o.q == null ? '' : o.q).trim().toLowerCase();
    const all = [];
    let scanTruncated = false;
    const a = this._openArchive(kind, t.abs);
    try {
      for (const e of a.entries) {
        if (all.length >= MAX_ARCHIVE_SCAN) { scanTruncated = true; break; }
        all.push(e);
      }
    } finally { a.close(); }
    const filtered = q ? all.filter(e => e.name.toLowerCase().indexOf(q) >= 0) : all;
    const total = filtered.length;
    const page = filtered.slice(offset, offset + limit);
    const truncated = scanTruncated || offset + page.length < total;
    const entries = page.map(e => {
      if (kind === 'xp3') {
        return { name: e.name, size: e.size, packedSize: e.packedSize, encrypted: !!e.encrypted };
      }
      if (kind === 'pak') {
        return {
          name: e.name, size: e.size, packedSize: e.packedSize,
          compression: e.compression || null, encrypted: !!e.encrypted, deleted: !!e.deleted
        };
      }
      if (kind === 'pck') {
        return { name: e.name, size: e.size, encrypted: !!e.encrypted, removed: !!e.removed };
      }
      if (kind === 'wolf') {
        return { name: e.name, size: e.size, ok: !!e.ok };
      }
      return { name: e.name, size: e.size };
    });
    return {
      ok: true, archive: t.rel, kind: kind,
      total: total, offset: offset, limit: limit,
      entries: entries, truncated: truncated
    };
  }

  // Прочитать запись архива. base64:true — вернуть байты; иначе текст/бинарный
  // флаг (как readText). Шифрованные записи → fmError('encrypted'), лимит
  // проверяется по размеру из индекса ДО чтения/распаковки.
  archiveRead(req, archivePath, entry, opts) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const o = opts || {};
    const max = o.max || this.maxRead;
    const t = safePath(root, archivePath);
    if (!t.rel) throw fmError('invalid', 'нужен путь к архиву');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'архив не найден: ' + t.rel);
    if (typeof entry !== 'string' || !entry) throw fmError('invalid', 'нужна запись архива');
    const kind = archiveKind(t.abs);
    if (!kind) throw fmError('unsupported', 'неизвестный тип архива: ' + path.extname(t.abs));
    let data = null;
    const a = this._openArchive(kind, t.abs);
    try {
      const low = entry.toLowerCase();
      const ent = a.entries.find(e => e.name.toLowerCase() === low);
      if (!ent) throw fmError('not_found', 'запись не найдена: ' + entry);
      if (ent.encrypted) throw fmError('encrypted', 'запись зашифрована: ' + entry + ' — нужен ключ');
      if (ent.removed || ent.deleted) throw fmError('not_found', 'запись не найдена: ' + entry);
      if (ent.size > max) throw fmError('too_large', 'запись ' + ent.size + ' байт больше лимита ' + max);
      try {
        data = a.read(ent.name, max);
      } catch (e) { throw typedArchiveError(e); }
    } finally { a.close(); }
    if (!data) throw fmError('not_found', 'запись не найдена: ' + entry);
    if (data.length > max) throw fmError('too_large', 'запись ' + data.length + ' байт больше лимита ' + max);
    const binary = isBinary(data);
    if (o.base64) {
      return { ok: true, archive: t.rel, entry: entry, kind: kind, size: data.length, binary: binary, base64: data.toString('base64') };
    }
    if (binary) {
      return { ok: true, archive: t.rel, entry: entry, kind: kind, size: data.length, binary: true, encoding: null, text: null };
    }
    // 0.91 (B8): UTF-8 / Shift-JIS / EUC-JP / GB18030 — без кракозябр;
    // при явном ?encoding=… используется указанная кодировка.
    const got = decodeArchiveText(data, o.encoding);
    return {
      ok: true, archive: t.rel, entry: entry, kind: kind, size: data.length,
      binary: false, encoding: got.encoding, text: got.text
    };
  }

  // --- поиск по архивам (имя всегда; контент — текстовые записи ≤ max, бюджет) -
  archiveSearch(req, q, opts) {
    const r = req || {};
    const o = opts || {};
    const root = this.rootFor(r.gameExe, r.root);
    const query = String(q == null ? '' : q).trim();
    if (!query) throw fmError('invalid', 'нужен запрос поиска');
    const ql = query.toLowerCase();
    const limit = Math.max(1, Math.min(parseInt(o.limit, 10) || 100, 1000));
    const max = Math.max(1, Math.min(parseInt(o.max, 10) || MAX_DIFF, MAX_READ));
    const content = o.content === true || o.content === 1 || o.content === '1' || o.content === 'true';
    const budget = Math.max(0, parseInt(o.budget, 10) || 8 * 1024 * 1024);
    let list = [];
    if (o.archive && o.archive !== 'all') {
      const t = safePath(root, o.archive);
      if (!t.rel) throw fmError('invalid', 'нужен путь к архиву');
      if (!fs.existsSync(t.abs)) throw fmError('not_found', 'архив не найден: ' + t.rel);
      const k = archiveKind(t.abs);
      if (!k) throw fmError('unsupported', 'неизвестный тип архива: ' + path.extname(t.abs));
      list = [{ rel: t.rel, abs: t.abs, kind: k }];
    } else {
      const ar = this.archives(req);
      for (const it of ar.archives) {
        const t = safePath(root, it.path);
        list.push({ rel: t.rel, abs: t.abs, kind: it.kind });
      }
    }
    const hits = [];
    const errors = [];
    let scanned = 0;
    let truncated = false;
    let contentBytes = 0;
    let budgetExhausted = false;
    for (const ainfo of list) {
      if (hits.length >= limit) { truncated = true; break; }
      let a = null;
      try { a = this._openArchive(ainfo.kind, ainfo.abs); } catch (e) {
        if (list.length === 1) throw e;
        errors.push({ archive: ainfo.rel, code: (e && e.code) || null, error: String(e && e.message || e) });
        continue;
      }
      try {
        for (const ent of a.entries) {
          if (hits.length >= limit) { truncated = true; break; }
          scanned++;
          if (ent.removed || ent.deleted) continue;
          if (ent.name.toLowerCase().indexOf(ql) >= 0) {
            hits.push({ archive: ainfo.rel, entry: ent.name, size: ent.size, binary: null, match: 'name' });
            continue;
          }
          if (!content || ent.encrypted || budgetExhausted) continue;
          if (!ent.size || ent.size > max) continue;
          if (contentBytes + ent.size > budget) { budgetExhausted = true; truncated = true; continue; }
          let data = null;
          try { data = a.read(ent.name, max); } catch (e) { data = null; }
          if (!data || !data.length) continue;
          contentBytes += data.length;
          if (isBinary(data)) continue;
          const text = data.toString('utf8');
          const idx = text.toLowerCase().indexOf(ql);
          if (idx < 0) continue;
          const s0 = Math.max(0, idx - 40);
          const s1 = Math.min(text.length, idx + query.length + 40);
          hits.push({
            archive: ainfo.rel, entry: ent.name, size: data.length, binary: false,
            match: 'content', snippet: text.slice(s0, s1).replace(/\s+/g, ' ').trim()
          });
        }
      } finally { a.close(); }
    }
    const out = { ok: true, query: query, scanned: scanned, hits: hits, truncated: truncated };
    if (errors.length) out.errors = errors;
    if (budgetExhausted) out.budgetExhausted = true;
    return out;
  }

  // --- диагностика архива -----------------------------------------------------
  // Не бросает на битом/зашифрованном содержимом: возвращает отчёт
  // {ok:true, readable:false, checks:[{name, ok, code?, detail}]}.
  archiveDiag(req, archivePath) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, archivePath);
    if (!t.rel) throw fmError('invalid', 'нужен путь к архиву');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'архив не найден: ' + t.rel);
    const kind = archiveKind(t.abs);
    if (!kind) throw fmError('unsupported', 'неизвестный тип архива: ' + path.extname(t.abs));
    const out = {
      ok: true, archive: t.rel, kind: kind,
      format: { version: null, encryptedIndex: false, compressionMethods: null, entryCount: 0 },
      checks: [], readable: false,
      entries: { ok: false, encrypted: 0, error: null }
    };
    try {
      const a = this._openArchive(kind, t.abs);
      try {
        out.readable = true;
        out.format.entryCount = a.entries.length;
        out.entries.ok = true;
        const encCount = a.entries.filter(e => e.encrypted).length;
        out.entries.encrypted = encCount;
        if (kind === 'xp3') {
          out.format.version = a.raw.version != null ? String(a.raw.version) : null;
          out.checks.push({ name: 'magic', ok: true, detail: 'XP3' });
          out.checks.push({ name: 'index', ok: true, detail: 'записей: ' + a.entries.length });
          out.checks.push({
            name: 'entries_readable', ok: encCount === 0,
            code: encCount ? 'encrypted' : undefined,
            detail: encCount ? 'зашифрованных записей: ' + encCount : 'все читаемы'
          });
        } else if (kind === 'pak') {
          const pak = a.raw;
          out.format.version = pak.versionLabel;
          out.format.encryptedIndex = !!pak.encryptedIndex;
          out.format.compressionMethods = pak.compressionMethods;
          const v = ue.verifyIndex(pak, { deep: false, maxEntries: 5000 });
          out.checks.push({ name: 'footer', ok: true, detail: 'v' + pak.versionLabel });
          for (const c of (v.checks || [])) out.checks.push(c);
          const pEnc = a.entries.filter(e => e.encrypted).length;
          if (pEnc > 0) {
            out.checks.push({ name: 'encrypted_entries', ok: false, code: 'encrypted', detail: 'зашифрованных записей: ' + pEnc });
          }
          out.entries.ok = v.ok;
          out.entries.error = v.ok ? null : 'ошибки проверки целостности';
        } else if (kind === 'pck') {
          const pck = a.raw;
          out.format.version = String(pck.version);
          out.format.encryptedIndex = !!(pck.flags & 1);
          out.checks.push({ name: 'magic', ok: true, detail: 'GDPC' });
          out.checks.push({
            name: 'flags', ok: !(pck.flags & 1),
            code: (pck.flags & 1) ? 'encrypted' : undefined, detail: 'flags=' + pck.flags
          });
          out.checks.push({
            name: 'entries_readable', ok: encCount === 0,
            code: encCount ? 'encrypted' : undefined,
            detail: encCount ? 'зашифрованных записей: ' + encCount : 'все читаемы'
          });
        } else if (kind === 'wolf') {
          out.checks.push({ name: 'header', ok: true, detail: 'DXArchive' });
          out.checks.push({ name: 'entries', ok: true, detail: 'записей: ' + a.entries.length });
        } else if (kind === 'rpa') {
          out.format.version = a.raw.version || null;
          out.checks.push({ name: 'header', ok: true, detail: 'RPA-' + out.format.version });
          out.checks.push({ name: 'index', ok: true, detail: 'записей: ' + a.entries.length });
        }
      } finally { a.close(); }
    } catch (e) {
      const te = typedArchiveError(e);
      out.readable = false;
      out.entries = { ok: false, encrypted: 0, error: String(te.message || te) };
      out.error = String(te.message || te);
      out.code = te.code || 'corrupt';
      if (te.code === 'encrypted') out.format.encryptedIndex = true;
      out.checks.push({ name: 'open', ok: false, code: te.code || 'corrupt', detail: String(te.message || te) });
    }
    return out;
  }

  // --- проверка архива --------------------------------------------------------
  // pak: verifyIndex (IndexHash/FDI/записи, deep — SHA1 payload).
  // xp3: adlr (deep — распаковать и сверить adler32). pck: md5 (deep).
  // rpa/wolf: границы/читаемость (deep — чтение записей).
  archiveVerify(req, archivePath, opts) {
    const r = req || {};
    const o = opts || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, archivePath);
    if (!t.rel) throw fmError('invalid', 'нужен путь к архиву');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'архив не найден: ' + t.rel);
    const kind = archiveKind(t.abs);
    if (!kind) throw fmError('unsupported', 'неизвестный тип архива: ' + path.extname(t.abs));
    const deep = !!o.deep;
    const maxEntries = Math.max(1, Math.min(parseInt(o.maxEntries, 10) || 5000, 50000));
    const out = {
      ok: true, archive: t.rel, kind: kind,
      entriesTotal: 0, checked: 0, hashChecked: 0, bad: [], truncated: false
    };
    if (kind === 'pak') {
      let pak = null;
      try { pak = ue.readPak(t.abs); } catch (e) { throw typedArchiveError(e); }
      try {
        out.entriesTotal = pak.entries.length;
        const v = ue.verifyIndex(pak, { deep: deep, maxEntries: maxEntries, maxBytes: 64 * 1024 * 1024 });
        out.checked = v.entries.checked;
        out.hashChecked = v.entries.hashChecked;
        out.truncated = v.entries.truncated;
        out.bad = v.entries.bad.slice();
        if (v.indexHash && v.indexHash.checked && !v.indexHash.ok) {
          out.bad.push({ entry: '(index)', reason: 'index_hash_mismatch' });
        }
        if (v.fdiHash && v.fdiHash.checked && !v.fdiHash.ok) {
          out.bad.push({ entry: '(fdi)', reason: 'fdi_hash_mismatch' });
        }
        out.ok = out.bad.length === 0;
      } finally { try { pak.close(); } catch (e) { /* noop */ } }
      return out;
    }
    let a = null;
    try { a = this._openArchive(kind, t.abs); } catch (e) { throw typedArchiveError(e); }
    try {
      out.entriesTotal = a.entries.length;
      const seen = Math.min(a.entries.length, maxEntries);
      if (a.entries.length > maxEntries) out.truncated = true;
      let bytes = 0;
      const MAX_DEEP = 64 * 1024 * 1024;
      for (let i = 0; i < seen; i++) {
        const ent = a.entries[i];
        if (ent.removed || ent.deleted) continue;
        out.checked++;
        if (ent.encrypted) { out.bad.push({ entry: ent.name, reason: 'encrypted' }); continue; }
        if (!deep) continue;
        if (ent.size > MAX_DEEP - bytes) { out.truncated = true; break; }
        let data;
        try {
          data = a.read(ent.name, ent.size + 1);
        } catch (e) {
          out.bad.push({ entry: ent.name, reason: (e && e.code) || 'read_error', detail: String(e && e.message || e) });
          continue;
        }
        if (!data) { out.bad.push({ entry: ent.name, reason: 'read_error' }); continue; }
        bytes += data.length;
        if (kind === 'xp3' && ent.hash != null) {
          out.hashChecked++;
          if ((adler32(data) >>> 0) !== (ent.hash >>> 0)) {
            out.bad.push({ entry: ent.name, reason: 'adler32_mismatch' });
          }
        } else if (kind === 'pck' && ent.md5) {
          out.hashChecked++;
          const md5 = crypto.createHash('md5').update(data).digest('hex');
          if (md5 !== String(ent.md5).toLowerCase()) {
            out.bad.push({ entry: ent.name, reason: 'md5_mismatch' });
          }
        }
      }
    } finally { a.close(); }
    out.ok = out.bad.length === 0;
    return out;
  }

  // --- hash / verify / compare ------------------------------------------------
  hash(req, file) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, file);
    if (!t.rel) throw fmError('invalid', 'нужен файл');
    let st;
    try { st = fs.statSync(t.abs); } catch (e) { throw fmError('not_found', 'файл не найден: ' + t.rel); }
    if (st.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
    if (st.size > this.maxHash) {
      throw fmError('too_large', 'файл ' + st.size + ' байт больше лимита ' + this.maxHash);
    }
    const h = sha256File(t.abs, { max: this.maxHash });
    return { ok: true, file: t.rel, size: h.size, sha256: h.sha256, mtime: h.mtime };
  }

  // verify(req, file, expect?) — expect: {size?, sha256?} или сверка с sidecar
  // (для .otbak — его метка; для обычного файла — метка его бэкапа, т.е.
  // «оригинал совпадает со своим бэкапом?»). Без метки/ожидания match=null.
  verify(req, file, expect) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, file);
    if (!t.rel) throw fmError('invalid', 'нужен файл');
    let st;
    try { st = fs.statSync(t.abs); } catch (e) { throw fmError('not_found', 'файл не найден: ' + t.rel); }
    if (st.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
    if (st.size > this.maxHash) {
      throw fmError('too_large', 'файл ' + st.size + ' байт больше лимита ' + this.maxHash);
    }
    let expected = null;
    let source = null;
    if (expect && typeof expect === 'object' && (expect.size != null || expect.sha256 != null)) {
      expected = {
        size: expect.size != null ? Number(expect.size) : null,
        sha256: expect.sha256 ? String(expect.sha256).toLowerCase() : null
      };
      source = 'expect';
    } else {
      // sidecar: у .otbak — рядом с ним; у обычного файла — метка его .otbak
      const metaFor = isBackupFile(t.rel) ? t.abs : t.abs + BACKUP_EXT;
      const sc = this._readSidecar(metaFor);
      if (sc.exists) {
        if (!sc.ok) throw fmError('corrupt', 'метка бэкапа повреждена (' + (sc.error || 'ошибка') + '): ' + t.rel);
        expected = { size: sc.meta.size, sha256: String(sc.meta.sha256).toLowerCase() };
        source = 'sidecar';
      }
    }
    const h = sha256File(t.abs, { max: this.maxHash });
    let match = null;
    if (expected) {
      match = (expected.size == null || expected.size === h.size) &&
        (expected.sha256 == null || expected.sha256 === h.sha256);
    }
    return {
      ok: true, file: t.rel, match: match,
      actual: { size: h.size, sha256: h.sha256 },
      expected: expected, source: source
    };
  }

  // compare(req, file, against, max) — against: 'otbak' | 'trash:<имя>' | путь.
  // Текст: unified diff (лимит max, по умолчанию 256 КБ). Бинарные/идентичные:
  // только size/sha256. Возвращает {ok, file, against, identical, binary,
  // sizeA, sha256A, sizeB, sha256B, diff:{unified, hunks, truncated}}.
  compare(req, file, against, max) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const limit = Math.max(256, Math.min(parseInt(max, 10) || MAX_DIFF, 4 * 1024 * 1024));
    const a = safePath(root, file);
    if (!a.rel) throw fmError('invalid', 'нужен файл');
    let sa;
    try { sa = fs.statSync(a.abs); } catch (e) { throw fmError('not_found', 'файл не найден: ' + a.rel); }
    if (sa.isDirectory()) throw fmError('invalid', 'это каталог: ' + a.rel);
    const ag = String(against == null ? '' : against);
    if (!ag) throw fmError('invalid', 'нужен путь для сравнения');
    let bAbs, bRel;
    if (ag === 'otbak' || ag === 'backup') {
      bAbs = a.abs + BACKUP_EXT;
      bRel = a.rel + BACKUP_EXT;
    } else if (ag.startsWith('trash:')) {
      const name = ag.slice(6).replace(/\\/g, '/');
      if (!name || name.indexOf('/') >= 0 || name === TRASH_DIR || name.endsWith(TRASH_META_EXT)) {
        throw fmError('traversal', 'неверное имя записи корзины');
      }
      const bt = safePath(root, TRASH_DIR + '/' + name);
      bAbs = bt.abs; bRel = bt.rel;
    } else {
      const bt = safePath(root, ag);
      if (!bt.rel) throw fmError('invalid', 'нужен путь для сравнения');
      bAbs = bt.abs; bRel = bt.rel;
    }
    let sb;
    try { sb = fs.statSync(bAbs); } catch (e) { throw fmError('not_found', 'файл для сравнения не найден: ' + bRel); }
    if (sb.isDirectory()) throw fmError('invalid', 'это каталог: ' + bRel);
    const ha = sha256File(a.abs);
    const hb = sha256File(bAbs);
    const identical = ha.size === hb.size && ha.sha256 === hb.sha256;
    const ra = readPrefix(a.abs, limit);
    const rb = readPrefix(bAbs, limit);
    const truncated = ha.size > limit || hb.size > limit;
    const binary = isBinary(ra) || isBinary(rb);
    let diff;
    if (identical) {
      diff = { unified: '', hunks: 0, truncated: false };
    } else if (binary) {
      diff = { unified: null, hunks: 0, truncated: truncated };
    } else {
      const d = unifiedDiff(a.rel, bRel, ra, rb, { maxLines: MAX_DIFF_LINES });
      diff = { unified: d.unified, hunks: d.hunks, truncated: truncated || d.truncated };
    }
    return {
      ok: true, file: a.rel, against: bRel, identical: identical, binary: binary,
      sizeA: ha.size, sha256A: ha.sha256, sizeB: hb.size, sha256B: hb.sha256,
      diff: diff
    };
  }

  // --- пакетное восстановление ------------------------------------------------
  // items: [{file}|{trash}] (+ file: version?). dryRun — только проверка.
  // Идемпотентность: повтор с тем же batchId (не dryRun) возвращает прежний
  // результат (кэш в памяти 10 мин, cached:true).
  restoreBatch(req, items, opts) {
    const r = req || {};
    const o = opts || {};
    const list = Array.isArray(items) ? items : [];
    if (!list.length) throw fmError('invalid', 'нужен список элементов');
    if (list.length > 500) throw fmError('invalid', 'слишком много элементов (макс. 500)');
    const dryRun = !!o.dryRun;
    const keepBackup = o.keepBackup !== false;
    const batchId = String(o.batchId || ('b-' + Date.now() + '-' + (++this._tmpSeq)));
    const cacheKey = (r.gameExe || r.root || '') + '|' + batchId;
    if (!dryRun && o.batchId && this._batchCache.has(cacheKey)) {
      const c = this._batchCache.get(cacheKey);
      if (Date.now() - c.t < 10 * 60 * 1000) {
        return Object.assign({}, c.result, { cached: true });
      }
    }
    const results = [];
    const totals = { restored: 0, skipped: 0, failed: 0, corrupt: 0 };
    let planned = 0;
    for (const it of list) {
      const kind = (it && it.trash != null) ? 'trash' : 'otbak';
      const target = kind === 'trash'
        ? String(it.trash)
        : String(it && it.file != null ? it.file : '');
      const res = { target: target, kind: kind, status: null };
      try {
        if (dryRun) {
          const pre = this._preflightRestore(r, kind, target, it || {});
          res.status = 'would_restore';
          res.size = pre.size;
          res.sha256 = pre.sha256;
          if (pre.backup) res.backup = pre.backup;
          planned++;
        } else if (kind === 'trash') {
          const rr = this.restoreTrash(r, target, {});
          res.status = 'restored';
          res.size = rr.size;
          res.sha256 = rr.sha256;
          res.restoredTo = rr.restoredTo;
        } else {
          const rr = this.restoreBackup(r, target, { keepBackup: keepBackup, version: it && it.version });
          res.status = 'restored';
          res.size = rr.size;
          res.sha256 = rr.sha256;
          res.backup = rr.backup;
          res.backupKept = rr.backupKept;
        }
      } catch (e) {
        const code = e && e.code;
        if (code === 'corrupt') { res.status = 'corrupt'; res.error = String(e.message || e); }
        else if (code === 'not_found' || code === 'exists') { res.status = 'skipped'; res.error = String(e.message || e); }
        else { res.status = 'failed'; res.error = String(e && e.message || e); res.code = code || null; }
      }
      if (res.status === 'restored') totals.restored++;
      else if (res.status === 'skipped') totals.skipped++;
      else if (res.status === 'corrupt') totals.corrupt++;
      else if (res.status === 'failed') totals.failed++;
      results.push(res);
    }
    const out = { ok: true, dryRun: dryRun, batchId: batchId, results: results, totals: totals };
    if (dryRun) {
      totals.planned = planned;
    } else {
      this._journal(r, {
        op: 'restoreBatch', file: null, size: results.length,
        result: (totals.failed || totals.corrupt) ? 'error' : 'ok',
        error: (totals.failed || totals.corrupt) ? JSON.stringify(totals) : null
      });
      if (o.batchId) {
        if (this._batchCache.size >= 50) {
          const first = this._batchCache.keys().next().value;
          this._batchCache.delete(first);
        }
        this._batchCache.set(cacheKey, { t: Date.now(), result: out });
      }
    }
    return out;
  }

  _preflightRestore(req, kind, target, item) {
    const root = this.rootFor(req.gameExe, req.root);
    if (kind === 'trash') {
      const info = this._inspectTrash(root, target);
      const dst = safePath(root, info.dstRel);
      if (fs.existsSync(dst.abs)) throw fmError('exists', 'файл уже существует: ' + dst.rel);
      return { size: info.size, sha256: info.sha256 };
    }
    const t = safePath(root, target);
    if (!t.rel) throw fmError('invalid', 'нужен файл');
    if (isTrashRel(t.rel)) throw fmError('invalid', 'это путь корзины, а не файл игры');
    if (t.rel.endsWith(BACKUP_EXT) || isProtectedRel(t.rel)) {
      throw fmError('invalid', 'укажите исходный файл без ' + BACKUP_EXT);
    }
    if (fs.existsSync(t.abs) && fs.statSync(t.abs).isDirectory()) {
      throw fmError('invalid', 'это каталог: ' + t.rel);
    }
    const info = this._inspectBackup(t.abs, t.rel, item && item.version);
    return { size: info.size, sha256: info.sha256, backup: info.bakRel };
  }

  // --- журнал операций --------------------------------------------------------
  // journal(req, {limit, since}) → {ok, entries, total, truncated}
  journal(req, opts) {
    const r = req || {};
    const o = opts || {};
    if (!this.journalStore) return { ok: true, entries: [], total: 0, truncated: false };
    const limit = Math.max(1, Math.min(parseInt(o.limit, 10) || 100, 1000));
    const sinceNum = (o.since != null && o.since !== '') ? Number(o.since) : null;
    const rv = this.journalStore.read(r.gameExe || r.root || '', {
      limit: limit,
      since: Number.isFinite(sinceNum) ? sinceNum : null
    });
    return { ok: true, entries: rv.entries, total: rv.total, truncated: rv.truncated };
  }
}

module.exports = {
  Fm,
  MAX_READ,
  MAX_WRITE,
  MAX_RESTORE,
  MAX_HASH,
  MAX_DIFF,
  BACKUP_EXT,
  TRASH_DIR,
  normalizeRel,
  isBinary,
  archiveKind,
  decodeArchiveText,
  isUePakFile,
  sniffPakKind,
  isBackupFile,
  isBackupLike,
  isProtectedRel,
  unifiedDiff,
  fmError,
  typedArchiveError
};
