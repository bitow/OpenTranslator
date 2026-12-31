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

// Название игры по умолчанию: имя папки-родителя exe («Impurities-0.2.1-pc»
// → «Impurities-0.2.1-pc»), а не «Game.exe». Служебные папки (www/game/data/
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
  constructor(file) {
    this.file = file;
    this.items = [];
    this._removed = new Set();   // id, удалённые этой сессией (см. save())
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
    this.items = out;
    // Атомарная запись (tmp + rename): другой процесс/читатель не увидит
    // полузаписанный library.json.
    const tmp = this.file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return this;
  }

  list() {
    return this.items.slice();
  }

  get(id) {
    return this.items.find(g => g.id === id) || null;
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
    for (const k of ['name', 'exe', 'args', 'engine', 'forceLocale', 'cover', 'fontFamily', 'fontScale', 'fromLang', 'toLang', 'lastLaunch', 'createdAt']) {
      if (patch[k] !== undefined) g[k] = patch[k];
    }
    this.save();
    return g;
  }

  remove(id) {
    const i = this.items.findIndex(g => g.id === id);
    if (i < 0) return false;
    this._removed.add(id);
    this.items.splice(i, 1);
    this.save();
    return true;
  }
}

module.exports = { Library, libraryDefaultName };