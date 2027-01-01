'use strict';
// ============================================================
// OpenTranslator — библиотека игр.
// Аналог Tool/gameLib/<hash>.gljson у оригинала (по файлу на игру),
// но здесь один data/library.json со списком — проще читать и править.
// Запись: { id, name, exe, args, engine?, cover?, createdAt }
// cover — обложка игры: data URL 'data:image/...;base64,...'
// или путь к файлу (аналог <hash>_pic у оригинала). Нет поля —
// GET /api/cover авто-подставит games/<name>/cover.jpg, если есть.
// id — случайный hex, как случайный hash у оригинала (не вычисляется из пути).
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CoverStore } = require('./coverstore');

// Название игры по умолчанию: имя папки-родителя exe («DemoGame-0.2.1-pc»
// → «DemoGame-0.2.1-pc»), а не «Game.exe». Служебные папки (www/game/data/
// bin/app) — берём имя папки выше, иначе basename exe.
function libraryDefaultName(exe) {
  const parts = String(exe || '').replace(/[\\/]+/g, '/').split('/').filter(Boolean);
  const svc = /^(www|game|data|bin|app|win|linux|mac|pc|rgss3?|www_mac)$/i;
  let i = parts.length - 2;               // родитель exe
  while (i >= 1 && svc.test(parts[i])) i--;   // пропуск служебных папок
  if (i >= 1 && parts[i]) return parts[i];
  return path.basename(String(exe || ''), path.extname(String(exe || '')));
}

class Library {
  constructor(file, opts) {
    this.file = file;
    // 0.91 (B7): обложки — в data/covers/<id>.<ext> (см. coverstore.js).
    // Путь по умолчанию — рядом с library.json; opts.coversDir/opts.coverStore
    // для тестов и нестандартных раскладок.
    const o = opts || {};
    this.coverStore = o.coverStore || null;
    this.coversDir = o.coversDir || path.join(path.dirname(file), 'covers');
    this.items = [];
    this._removed = new Set();   // id, удалённые этой сессией (см. save())
  }

  attachCoverStore(store) {
    this.coverStore = store;
    return this;
  }

  _ensureStore() {
    if (!this.coverStore) {
      try { this.coverStore = new CoverStore(this.coversDir); } catch (e) { this.coverStore = null; }
    }
    return this.coverStore;
  }

  // Извлечь rec.cover (data URL или путь внутри папки игры) в файловое
  // хранилище. Возвращает 'extracted' | 'stub' | 'invalid' | null.
  _extractCover(rec, dropStubs) {
    if (!rec || !rec.cover) return null;
    const store = this._ensureStore();
    if (!store) { delete rec.cover; return 'invalid'; }
    const id = String(rec.id || '');
    if (!/^[a-f0-9]{16}$/.test(id)) { delete rec.cover; return 'invalid'; }
    const cov = String(rec.cover);
    let buf = null;
    if (cov.indexOf('data:') === 0) {
      const m = cov.match(/^data:(image\/[a-z0-9.+-]+)?[^;]*;base64,([\s\S]+)$/i);
      if (m) { try { buf = Buffer.from(m[2], 'base64'); } catch (e) { buf = null; } }
    } else {
      try {
        const root = path.resolve(path.dirname(String(rec.exe || '')));
        const resolved = path.resolve(cov);
        const rel = path.relative(root, resolved);
        const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
        if (inside) {
          const st = fs.statSync(resolved);
          if (st.isFile() && st.size > 0 && st.size <= store.maxBytes) buf = fs.readFileSync(resolved);
        }
      } catch (e) { buf = null; }
    }
    if (!buf || !buf.length) {
      delete rec.cover; delete rec.coverFile; delete rec.coverRev;
      return 'invalid';
    }
    try {
      const res = store.put(id, buf, { dropStubs: !!dropStubs });
      if (res && res.stub) {
        delete rec.cover; delete rec.coverFile; delete rec.coverRev;
        try { store.remove(id); } catch (e2) { /* noop */ }
        return 'stub';
      }
      rec.coverFile = res.file;
      rec.coverRev = res.rev;
      delete rec.cover;
      return 'extracted';
    } catch (e) {
      delete rec.cover; delete rec.coverFile; delete rec.coverRev;
      return 'invalid';
    }
  }

  // Публичная проекция записи для API: без байтов обложки, с coverUrl.
  project(g) {
    if (!g || typeof g !== 'object') return g;
    const c = Object.assign({}, g);
    delete c.cover;
    delete c.coverFile;
    let url = null;
    if (g.id && (g.coverFile || g.cover)) {
      url = '/api/library/cover/' + encodeURIComponent(g.id) + (g.coverRev ? '?v=' + encodeURIComponent(String(g.coverRev)) : '');
    }
    if (url) c.coverUrl = url; else delete c.coverUrl;
    return c;
  }

  // 0.91 (B7): миграция старой библиотеки — backup library.json.otbak,
  // извлечение data URL/путей в data/covers/, отсев заглушек (dropStubs),
  // верификация числа записей; при расхождении — откат из бэкапа.
  migrateCovers(opts) {
    const o = opts || {};
    const stats = {
      records: this.items.length, covers: 0, extracted: 0,
      stubsRemoved: 0, invalid: 0, bytesBefore: 0, bytesAfter: 0,
      backup: null, migrated: false
    };
    const withCover = this.items.filter(g => g && g.id && g.cover);
    stats.covers = withCover.length;
    if (!withCover.length || o.dryRun) return stats;
    this._ensureStore();
    if (!this.coverStore) return stats;
    try { stats.bytesBefore = fs.statSync(this.file).size; } catch (e) { stats.bytesBefore = 0; }
    // Бэкап до любых изменений; первый оригинал неприкосновенен.
    try {
      const bak = this.file + '.otbak';
      if (!fs.existsSync(bak)) { fs.copyFileSync(this.file, bak); stats.backup = bak; }
      else { const bak2 = bak + '.' + Date.now(); fs.copyFileSync(this.file, bak2); stats.backup = bak2; }
    } catch (e) { throw new Error('library: не удалось сделать бэкап перед миграцией обложек: ' + (e && e.message || e)); }
    const idsBefore = this.items.map(g => g.id).sort().join(',');
    for (const g of withCover) {
      const r = this._extractCover(g, o.dropStubs !== false);
      if (r === 'extracted') stats.extracted++;
      else if (r === 'stub') stats.stubsRemoved++;
      else stats.invalid++;
    }
    try {
      this.save();
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const arr = Array.isArray(raw) ? raw : [];
      const idsAfter = arr.map(g => g.id).sort().join(',');
      if (idsBefore !== idsAfter) throw new Error('набор записей изменился после миграции');
      stats.bytesAfter = fs.statSync(this.file).size;
      stats.migrated = true;
      this.items = arr;
    } catch (e) {
      try { fs.copyFileSync(stats.backup, this.file); } catch (e2) { /* noop */ }
      throw e;
    }
    return stats;
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.items = Array.isArray(raw) ? raw : [];
    } catch (e) {
      this.items = [];
      // Повреждённый файл сохраняем копией, прежде чем его перезапишут.
      if (e.code !== 'ENOENT') {
        try { fs.copyFileSync(this.file, this.file + '.corrupt'); } catch (e2) { /* noop */ }
      }
    }
    return this;
  }

  // Запись слиянием: перечитываем файл с диска и объединяем по id.
  // Защита от устаревших процессов: сервер, у которого в памяти старая копия
  // библиотеки, больше не затирает чужие записи целиком (раньше один старый
  // сервер обнулял библиотеку до 1 игры при каждом save()).
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    let disk = [];
    try { disk = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (!Array.isArray(disk)) disk = []; } catch (e) { disk = []; }
    const mine = new Map(this.items.map(g => [g.id, g]));
    const out = [];
    const seen = new Set();
    for (const g of disk) {
      if (!g || !g.id || this._removed.has(g.id)) continue;
      const m = mine.has(g.id) ? mine.get(g.id) : g;
      out.push(m); seen.add(g.id);
    }
    for (const g of this.items) {
      if (g && g.id && !seen.has(g.id) && !this._removed.has(g.id)) out.push(g);
    }
    // 0.91 (B7): в library.json никогда не пишем base64-обложки — при
    // сохранении (в т.ч. пришедшие со старых процессов/клиентов) они
    // извлекаются в data/covers/<id>.<ext>.
    for (const g of out) {
      if (g && g.cover) this._extractCover(g, false);
    }
    this.items = out;
    // Атомарная запись (tmp + rename): другой процесс/читатель не увидит
    // полузаписанный library.json. Компактный JSON (без отступов) — файл
    // меньше в ~1.2 раза, парсинг быстрее; формат массива не меняется.
    const tmp = this.file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.items), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return this;
  }

  // 0.91 (B7): API отдаёт проекцию без байтов обложки (см. project()).
  list() {
    return this.items.map(g => this.project(g));
  }

  // Сырые записи (внутреннее использование: миграция, счётчики, экспорт).
  rawList() {
    return this.items.slice();
  }

  get(id) {
    return this.items.find(g => g.id === id) || null;
  }

  // 0.91 (B7): привязать файл обложки (после coverStore.put) и убрать
  // legacy-поле cover, чтобы байты не вернулись в library.json.
  setCover(id, info) {
    const g = this.get(id);
    if (!g) return null;
    if (info && info.file) {
      g.coverFile = info.file;
      g.coverRev = info.rev || Date.now();
      delete g.cover;
    }
    this.save();
    return g;
  }

  clearCover(id) {
    const g = this.get(id);
    if (!g) return null;
    delete g.cover;
    delete g.coverFile;
    delete g.coverRev;
    try {
      const store = this._ensureStore();
      if (store) store.remove(id);
    } catch (e) { /* noop */ }
    this.save();
    return g;
  }

  add(rec) {
    if (!rec || !rec.exe) throw new Error('library.add: нужен exe');
    const item = {
      id: crypto.randomBytes(8).toString('hex'),
      name: rec.name || libraryDefaultName(rec.exe),
      exe: rec.exe,
      args: rec.args || '',
      engine: rec.engine || '',
      createdAt: Date.now()
    };
    // : per-game override локали ('ja' = форсировать JA-локаль,
    // '' = выключить для этой игры). Нет поля — действует глобальный
    // config.forceLocaleJa.
    if (rec.forceLocale !== undefined && rec.forceLocale !== null) {
      item.forceLocale = String(rec.forceLocale || '');
    }
    // : обложка (data URL или путь) — сохраняем как передана.
    if (rec.cover !== undefined && rec.cover !== null && rec.cover !== '') {
      item.cover = String(rec.cover);
    }
    // : per-game override шрифта (fontFamily — имя .ttf в
    // data/fonts, fontScale — проценты 50..200). Нет полей — действует
    // глобальный config.font.
    if (rec.fontFamily !== undefined && rec.fontFamily !== null) {
      item.fontFamily = String(rec.fontFamily || '');
    }
    if (rec.fontScale !== undefined && rec.fontScale !== null && rec.fontScale !== '') {
      const n = parseInt(rec.fontScale, 10);
      if (n >= 50 && n <= 200) item.fontScale = n;
    }
    this.items.push(item);
    this.save();
    return item;
  }

  update(id, patch) {
    const g = this.get(id);
    if (!g) return null;
    patch = patch || {};
    for (const k of ['name', 'exe', 'args', 'engine', 'forceLocale', 'cover', 'coverFile', 'coverRev', 'fontFamily', 'fontScale', 'fromLang', 'toLang', 'lastLaunch', 'createdAt']) {
      if (patch[k] !== undefined) g[k] = patch[k];
    }
    if (patch.cover === '') {
      delete g.cover; delete g.coverFile; delete g.coverRev;
      try { const store = this._ensureStore(); if (store) store.remove(id); } catch (e) { /* noop */ }
    }
    this.save();
    return g;
  }

  remove(id) {
    const i = this.items.findIndex(g => g.id === id);
    if (i < 0) return false;
    this._removed.add(id);
    this.items.splice(i, 1);
    try {
      const store = this._ensureStore();
      if (store) store.remove(id);
    } catch (e) { /* noop */ }
    this.save();
    return true;
  }
}

module.exports = { Library, libraryDefaultName };