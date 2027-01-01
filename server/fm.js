'use strict';
// ============================================================
// OpenTranslator — файловый менеджер.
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
//   search(req, q, {limit})         — рекурсивный поиск по имени (лимит)
//
// Архивы:
//   archiveList(req, archive)       — записи архива (xp3 / pak / pck / wolf)
//   archiveRead(req, archive, entry, {base64, max}) — содержимое записи
//   archives(req)                   — найти архивы в корне игры
//
// Защита путей: нормализация (backslash -> '/'), запрет абсолютных путей,
// дисков, '..', NUL; проверка реального пути (symlink-выход за корень).
// Лимиты: чтение 2 МБ (MAX_READ), запись 4 МБ (MAX_WRITE), поиск 200/50000.
// Коды ошибок (err.code): traversal, invalid, not_found, exists, too_large,
// forbidden, unsupported — маршруты в index.js превращают их в HTTP-коды.
// ============================================================
const fs = require('fs');
const path = require('path');
const { openXp3 } = require('./xp3');
const ue = require('./ue');
const godot = require('./godot');
const wolf = require('./wolf');

const MAX_READ = 2 * 1024 * 1024;      // 2 МБ — лимит чтения файла/записи архива
const MAX_WRITE = 4 * 1024 * 1024;     // 4 МБ — лимит записи (readBody пускает 4 МБ)
const MAX_SEARCH = 200;                // сколько результатов поиска отдаём
const MAX_SCAN = 50000;                // сколько записей обходим при поиске
const MAX_ARCHIVES = 100;              // сколько архивов перечисляем
const BACKUP_EXT = '.otbak';
const TRASH_DIR = '.trash';
const TRASH_META_EXT = '.otmeta.json';   // 0.86: метка исходного пути записи корзины

// Ошибка с кодом (маршруты маппят code -> HTTP-статус).
function fmError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Нормализация относительного пути: backslash -> '/', '' для корня,
// отбрасываем пустые сегменты и '.'. Любой признак выхода наружу — traversal.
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

const ARCHIVE_KINDS = { '.xp3': 'xp3', '.pak': 'pak', '.pck': 'pck', '.wolf': 'wolf' };
function archiveKind(p) {
  return ARCHIVE_KINDS[path.extname(String(p)).toLowerCase()] || null;
}

function parentRel(rel) {
  if (!rel) return null;
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

class Fm {
  // library — экземпляр Library (list() -> [{id, name, exe, ...}]).
  // opts.allowCustomRoot — разрешить произвольный корень (root в запросе).
  constructor(library, opts) {
    this.library = library || null;
    const o = opts || {};
    this.allowCustomRoot = !!(o.allowCustomRoot || process.env.OT_FM_ANY_ROOT === '1');
    this.maxRead = o.maxRead || MAX_READ;
    this.maxWrite = o.maxWrite || MAX_WRITE;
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
      if (hideBackups && (name.endsWith(BACKUP_EXT) || name === TRASH_DIR)) continue;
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
  // При перезаписи существующего файла — бэкап <file>.otbak. Сам .otbak
  // не бэкапится (иначе цепочка *.otbak.otbak).
  write(req, file, content, opts) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const o = opts || {};
    const enc = o.encoding || 'utf8';
    if (typeof content !== 'string') throw fmError('invalid', 'нужно содержимое (строка)');
    const t = safePath(root, file);
    if (!t.rel) throw fmError('invalid', 'нужен файл');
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
    if (fs.existsSync(t.abs)) {
      const st = fs.statSync(t.abs);
      if (st.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
      existed = true;
    }
    let backup = null;
    if (existed && !t.rel.endsWith(BACKUP_EXT) && !o.noBackup) {
      const bakPath = t.abs + BACKUP_EXT;
      // : .otbak не должен быть символической ссылкой наружу (иначе запись вне песочницы).
      try {
        const bst = fs.lstatSync(bakPath);
        if (bst.isSymbolicLink()) throw fmError('invalid', 'бэкап — символическая ссылка: ' + t.rel + BACKUP_EXT);
      } catch (e) { if (e && e.code !== 'ENOENT') throw e; }
      fs.copyFileSync(t.abs, bakPath);
      backup = t.rel + BACKUP_EXT;
    }
    fs.mkdirSync(path.dirname(t.abs), { recursive: true });
    fs.writeFileSync(t.abs, buf);
    return { ok: true, file: t.rel, size: buf.length, created: !existed, backup: backup };
  }

  // --- переименование ---------------------------------------------------------
  rename(req, from, to) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const a = safePath(root, from);
    const b = safePath(root, to);
    if (!a.rel) throw fmError('invalid', 'нужен исходный путь');
    if (!b.rel) throw fmError('invalid', 'нужен новый путь');
    if (a.rel === TRASH_DIR || a.rel.startsWith(TRASH_DIR + '/')) throw fmError('invalid', 'из .trash переименовывать нельзя');
    if (!fs.existsSync(a.abs)) throw fmError('not_found', 'не найдено: ' + a.rel);
    if (fs.existsSync(b.abs)) throw fmError('exists', 'уже существует: ' + b.rel);
    fs.mkdirSync(path.dirname(b.abs), { recursive: true });
    fs.renameSync(a.abs, b.abs);
    return { ok: true, from: a.rel, to: b.rel };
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
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, file);
    if (!t.rel) throw fmError('invalid', 'нельзя удалить корень');
    if (t.rel === TRASH_DIR || t.rel.startsWith(TRASH_DIR + '/')) throw fmError('invalid', 'нельзя удалять .trash');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'не найдено: ' + t.rel);
    const trashDir = path.join(root, TRASH_DIR);
    fs.mkdirSync(trashDir, { recursive: true });
    const base = path.basename(t.abs);
    const stamp = Date.now();
    let dest = path.join(trashDir, stamp + '-' + base);
    let k = 1;
    while (fs.existsSync(dest)) dest = path.join(trashDir, stamp + '-' + k++ + '-' + base);
    fs.renameSync(t.abs, dest);
    // 0.86: рядом с записью корзины — метка исходного пути (t.rel), чтобы
    // restoreTrash вернул файл в его папку, а не в корень игры.
    try {
      fs.writeFileSync(dest + TRASH_META_EXT, JSON.stringify({ rel: t.rel, t: Date.now() }), 'utf8');
    } catch (e) { /* метка необязательна */ }
    return { ok: true, file: t.rel, trashedTo: TRASH_DIR + '/' + path.basename(dest) };
  }

  // --- копирование файла (без перезаписи) -------------------------------------
  copy(req, from, to) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const a = safePath(root, from);
    const b = safePath(root, to);
    if (!a.rel) throw fmError('invalid', 'нужен исходный путь');
    if (!b.rel) throw fmError('invalid', 'нужен новый путь');
    if (a.rel === TRASH_DIR || a.rel.startsWith(TRASH_DIR + '/')) throw fmError('invalid', 'из .trash копировать нельзя');
    if (b.rel === TRASH_DIR || b.rel.startsWith(TRASH_DIR + '/')) throw fmError('invalid', 'в .trash копировать нельзя');
    if (!fs.existsSync(a.abs)) throw fmError('not_found', 'не найдено: ' + a.rel);
    const st = fs.statSync(a.abs);
    if (st.isDirectory()) throw fmError('invalid', 'копирование папок не поддерживается: ' + a.rel);
    if (st.size > this.maxWrite) throw fmError('too_large', 'файл ' + st.size + ' байт больше лимита ' + this.maxWrite);
    if (fs.existsSync(b.abs)) throw fmError('exists', 'уже существует: ' + b.rel);
    fs.mkdirSync(path.dirname(b.abs), { recursive: true });
    fs.copyFileSync(a.abs, b.abs);
    return { ok: true, from: a.rel, to: b.rel, size: st.size };
  }

  // --- восстановление файла из бэкапа <file>.otbak ----------------------------
  // Возвращает исходному файлу содержимое бэкапа; после успешной
  // записи .otbak удаляется (бэкап израсходован).
  restoreBackup(req, file) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, file);
    if (!t.rel) throw fmError('invalid', 'нужен файл');
    if (t.rel.endsWith(BACKUP_EXT)) throw fmError('invalid', 'укажите исходный файл без ' + BACKUP_EXT);
    const bak = t.abs + BACKUP_EXT;
    if (!fs.existsSync(bak)) throw fmError('not_found', 'бэкап не найден: ' + t.rel + BACKUP_EXT);
    // : не читаем и не удаляем внешнюю цель симлинка.
    try { if (fs.lstatSync(bak).isSymbolicLink()) throw fmError('invalid', 'бэкап — символическая ссылка: ' + t.rel + BACKUP_EXT); } catch (e) { if (e && e.code !== 'ENOENT') throw e; }
    const st = fs.statSync(bak);
    if (st.size > this.maxWrite) throw fmError('too_large', 'бэкап ' + st.size + ' байт больше лимита ' + this.maxWrite);
    if (fs.existsSync(t.abs)) {
      const cur = fs.statSync(t.abs);
      if (cur.isDirectory()) throw fmError('invalid', 'это каталог: ' + t.rel);
    }
    fs.mkdirSync(path.dirname(t.abs), { recursive: true });
    fs.copyFileSync(bak, t.abs);
    try { fs.unlinkSync(bak); } catch (e) { /* noop */ }
    return { ok: true, file: t.rel, restored: true, size: st.size };
  }

  // --- восстановление файла из корзины .trash ---------------------------------
  // trashed — имя записи в .trash (как вернул remove: '1234567890-Имя'
  // или '.trash/1234567890-1-Имя'). Исходное имя — без префикса метки.
  // 0.86: если next to записи есть метка .otmeta.json с исходным путём,
  // файл возвращается в свою папку (иначе — как раньше, в корень игры).
  restoreTrash(req, trashed) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    let name = String(trashed || '').replace(/\\/g, '/');
    if (name.startsWith(TRASH_DIR + '/')) name = name.slice(TRASH_DIR.length + 1);
    if (!name || name.indexOf('/') >= 0 || name === TRASH_DIR) throw fmError('traversal', 'нужно имя файла из .trash');
    if (name.endsWith(TRASH_META_EXT)) throw fmError('invalid', 'это метка корзины, а не файл');
    const t = safePath(root, TRASH_DIR + '/' + name);
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'в корзине нет: ' + name);
    let base = name.replace(/^\d+(-\d+)?-/, '');
    // Метка исходного пути (0.86).
    try {
      const meta = JSON.parse(fs.readFileSync(t.abs + TRASH_META_EXT, 'utf8'));
      if (meta && typeof meta.rel === 'string' && meta.rel.trim()) {
        const rel = normalizeRel(meta.rel);
        if (rel && rel !== TRASH_DIR && !rel.startsWith(TRASH_DIR + '/')) base = rel;
      }
    } catch (e) { /* старой записи метки нет — восстановим в корень */ }
    if (!base) throw fmError('invalid', 'не удалось определить исходное имя');
    const dst = safePath(root, base);
    if (!dst.rel) throw fmError('invalid', 'не удалось определить исходное имя');
    if (fs.existsSync(dst.abs)) throw fmError('exists', 'файл уже существует: ' + dst.rel);
    fs.mkdirSync(path.dirname(dst.abs), { recursive: true });
    fs.renameSync(t.abs, dst.abs);
    try { fs.unlinkSync(t.abs + TRASH_META_EXT); } catch (e) { /* метки могло не быть */ }
    return { ok: true, trashed: t.rel, restoredTo: dst.rel };
  }

  // 0.86: список восстановимого — .otbak в каталоге + записи корзины.
  // Нужен UI: кнопки «Восстановить из .otbak» и «Восстановить из корзины».
  backups(req, dir) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, dir || '');
    const out = { ok: true, dir: t.rel, backups: [], trash: [] };
    try {
      if (fs.existsSync(t.abs) && fs.statSync(t.abs).isDirectory()) {
        for (const name of fs.readdirSync(t.abs)) {
          if (!name.endsWith(BACKUP_EXT)) continue;
          const abs = path.join(t.abs, name);
          let st; try { st = fs.statSync(abs); } catch (e) { continue; }
          if (!st.isFile()) continue;
          const rel = (t.rel ? t.rel + '/' : '') + name;
          out.backups.push({ file: rel.slice(0, -BACKUP_EXT.length), backup: rel, size: st.size, mtime: Math.round(st.mtimeMs) });
        }
        out.backups.sort((a, b) => b.mtime - a.mtime);
        out.backups = out.backups.slice(0, 200);
      }
    } catch (e) { /* нет каталога — пусто */ }
    try {
      const trashDir = path.join(root, TRASH_DIR);
      if (fs.existsSync(trashDir) && fs.statSync(trashDir).isDirectory()) {
        for (const name of fs.readdirSync(trashDir)) {
          if (name.endsWith(TRASH_META_EXT)) continue;
          const abs = path.join(trashDir, name);
          let st; try { st = fs.statSync(abs); } catch (e) { continue; }
          const item = { name: name, original: name.replace(/^\d+(-\d+)?-/, ''), size: st.size, mtime: Math.round(st.mtimeMs) };
          try {
            const meta = JSON.parse(fs.readFileSync(abs + TRASH_META_EXT, 'utf8'));
            if (meta && meta.rel) item.original = String(meta.rel);
          } catch (e) { /* метки нет */ }
          out.trash.push(item);
        }
        out.trash.sort((a, b) => b.mtime - a.mtime);
        out.trash = out.trash.slice(0, 200);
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
        if (name === TRASH_DIR || name.endsWith(BACKUP_EXT)) continue;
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

  // --- архивы: поиск файлов-архивов в корне ------------------------------------
  archives(req, opts) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const o = opts || {};
    const found = [];
    let scanned = 0;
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
          if (kind) found.push({ path: rel, name: name, kind: kind, size: s.size });
        }
      }
    };
    walk(root, '');
    return { ok: true, archives: found };
  }

  // Открыть архив и вернуть список записей (нормализованный вид).
  archiveList(req, archivePath) {
    const r = req || {};
    const root = this.rootFor(r.gameExe, r.root);
    const t = safePath(root, archivePath);
    if (!t.rel) throw fmError('invalid', 'нужен путь к архиву');
    if (!fs.existsSync(t.abs)) throw fmError('not_found', 'архив не найден: ' + t.rel);
    const kind = archiveKind(t.abs);
    if (!kind) throw fmError('unsupported', 'неизвестный тип архива: ' + path.extname(t.abs));
    const entries = [];
    if (kind === 'xp3') {
      // Ленивое открытие по пути (fd + индекс), а не readFileSync всего
      // архива: data.xp3 у Krkr-игр бывает под 2 ГБ. Дескриптор закрываем.
      const arc = openXp3(t.abs);
      try {
        for (const e of arc.entries) {
          entries.push({ name: e.name, size: e.uSize, packedSize: e.pSize, encrypted: !!e.encrypted });
        }
      } finally { arc.close(); }
    } else if (kind === 'pak') {
      const pak = ue.readPak(t.abs);
      try {
        for (const e of pak.list()) {
          entries.push({
            name: e.name, size: e.uncompressedSize, packedSize: e.size,
            compression: e.compression || null, encrypted: !!e.encrypted, deleted: !!e.deleted
          });
        }
      } finally { pak.close(); }
    } else if (kind === 'pck') {
      const pck = godot.openPck(t.abs);
      for (const e of pck.list()) {
        entries.push({ name: e.path, size: e.size, encrypted: !!e.encrypted, removed: !!e.removed });
      }
    } else if (kind === 'wolf') {
      const map = wolf.readWolfArchive(t.abs);
      for (const [name, data] of map) {
        entries.push({ name: name, size: data ? data.length : 0, ok: !!data });
      }
    }
    return { ok: true, archive: t.rel, kind: kind, entries: entries };
  }

  // Прочитать запись архива. base64:true — вернуть байты; иначе текст/бинарный
  // флаг (как readText). Только чтение — запись в архивы не делается.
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
    if (kind === 'xp3') {
      // Ленивое чтение из файла (см. archiveList) + закрытие дескриптора.
      const arc = openXp3(t.abs);
      try {
        if (!arc.has(entry)) throw fmError('not_found', 'запись не найдена: ' + entry);
        data = arc.read(entry);
      } finally { arc.close(); }
    } else if (kind === 'pak') {
      const pak = ue.readPak(t.abs);
      try {
        if (!pak.has(entry)) throw fmError('not_found', 'запись не найдена: ' + entry);
        data = pak.readEntry(entry);
      } finally { pak.close(); }
    } else if (kind === 'pck') {
      const pck = godot.openPck(t.abs);
      if (!pck.has(entry)) throw fmError('not_found', 'запись не найдена: ' + entry);
      data = pck.read(entry);
    } else if (kind === 'wolf') {
      const map = wolf.readWolfArchive(t.abs);
      if (map.has(entry)) data = map.get(entry);
      else {
        // wolf-имена регистрозависимы; пробуем без учёта регистра
        const low = entry.toLowerCase();
        for (const [name, d] of map) if (name.toLowerCase() === low) { data = d; break; }
      }
      if (data === undefined) throw fmError('not_found', 'запись не найдена: ' + entry);
    }
    if (!data) throw fmError('not_found', 'запись не найдена: ' + entry);
    if (data.length > max) throw fmError('too_large', 'запись ' + data.length + ' байт больше лимита ' + max);
    const binary = isBinary(data);
    if (o.base64) {
      return { ok: true, archive: t.rel, entry: entry, kind: kind, size: data.length, binary: binary, base64: data.toString('base64') };
    }
    return {
      ok: true, archive: t.rel, entry: entry, kind: kind, size: data.length,
      binary: binary, text: binary ? null : data.toString('utf8')
    };
  }
}

module.exports = {
  Fm,
  MAX_READ,
  MAX_WRITE,
  BACKUP_EXT,
  TRASH_DIR,
  normalizeRel,
  isBinary,
  archiveKind,
  fmError
};
