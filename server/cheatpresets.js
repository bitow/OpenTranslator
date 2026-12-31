'use strict';
// ============================================================
// OpenTranslator — пользовательские пресеты читов.
//
// Хранилище: data/cheats/presets.json
// {
//   v: 1,
//   presets: [{
//     id: 'up-…', name, engine: 'mv'|'rgss'|'renpy',
//     category, desc, commands: ['...'], gameExe?: '',
//     fav: 0|1, enabled: 1|0, t
//   }]
// }
//
// Пресет — набор команд для штатного файлового механизма читов
// (CheatStore: data/cheats/<sha1(exe)>.json; хук игры исполняет команды
// своим движковым швом). Совместимость с игрой проверяется по движку
// ДО записи файла: пресет чужого движка/игры не применяется.
// Запись атомарная (tmp + rename); битый JSON читается как пустой список.
// ============================================================
const fs = require('fs');
const path = require('path');

const MAX_PRESETS = 200;
const MAX_COMMANDS = 200;
const MAX_CMD_LEN = 2000;
const ENGINES = ['mv', 'rgss', 'renpy'];

function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

// Допустим ли пресет движка prEngine для игры с движком gEngine.
// mv-пресет подходит и MZ (общий JS-хук); регистр/синоним 'mz' → 'mv'.
function compatEngine(prEngine, gEngine) {
  const p = String(prEngine || '').toLowerCase();
  let g = String(gEngine || '').toLowerCase();
  if (g === 'mz') g = 'mv';
  if (!p || !g) return false;
  return p === g;
}

function strField(v, max) {
  const s = String(v == null ? '' : v).trim();
  if (s.length > max) throw new Error('слишком длинное поле (' + max + ' символов)');
  return s;
}

function cleanCommands(cmds) {
  if (!Array.isArray(cmds)) throw new Error('commands: нужен массив строк');
  const out = [];
  for (const c of cmds) {
    const s = String(c == null ? '' : c);
    if (!s.trim()) continue;
    if (s.length > MAX_CMD_LEN) throw new Error('команда длиннее ' + MAX_CMD_LEN + ' символов');
    out.push(s);
    if (out.length > MAX_COMMANDS) throw new Error('не больше ' + MAX_COMMANDS + ' команд в пресете');
  }
  if (!out.length) throw new Error('нужна хотя бы одна команда');
  return out;
}

function cleanPreset(rec, base) {
  const r = rec || {};
  const b = base || {};
  const name = r.name !== undefined ? strField(r.name, 80) : String(b.name || '');
  if (!name) throw new Error('нужен name');
  const engine = String(r.engine !== undefined ? r.engine : (b.engine || '')).toLowerCase();
  if (ENGINES.indexOf(engine) < 0) throw new Error('engine должен быть одним из: ' + ENGINES.join(', '));
  const out = {
    id: b.id || '',
    name: name,
    engine: engine,
    category: r.category !== undefined ? strField(r.category, 40) : String(b.category || ''),
    desc: r.desc !== undefined ? strField(r.desc, 300) : String(b.desc || ''),
    commands: r.commands !== undefined ? cleanCommands(r.commands) : (Array.isArray(b.commands) ? b.commands.slice() : []),
    gameExe: r.gameExe !== undefined ? String(r.gameExe || '') : String(b.gameExe || ''),
    fav: (r.fav !== undefined ? (r.fav ? 1 : 0) : (b.fav ? 1 : 0)),
    enabled: (r.enabled !== undefined ? (r.enabled ? 1 : 0) : (b.enabled === undefined ? 1 : (b.enabled ? 1 : 0))),
    t: b.t || Date.now()
  };
  if (!out.commands.length) throw new Error('нужна хотя бы одна команда');
  return out;
}

class CheatPresetStore {
  constructor(file) {
    this.file = file;
  }

  readDoc() {
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { raw = null; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.presets)) {
      return { v: 1, presets: [] };
    }
    const presets = [];
    for (const p of raw.presets) {
      try {
        const clean = cleanPreset(p, p);
        if (!clean.id) clean.id = 'up-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
        presets.push(clean);
      } catch (e) { /* битая запись — пропускаем */ }
      if (presets.length >= MAX_PRESETS) break;
    }
    return { v: 1, presets: presets };
  }

  writeDoc(doc) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return doc;
  }

  list() {
    const doc = this.readDoc();
    return doc.presets.slice().sort((a, b) => (b.fav - a.fav) || (b.t - a.t));
  }

  get(id) {
    const sid = String(id || '');
    if (!sid) return null;
    return this.readDoc().presets.find(p => p.id === sid) || null;
  }

  // Создать (без id) или обновить (с id) пресет. Возвращает сохранённую запись.
  upsert(rec) {
    const doc = this.readDoc();
    const r = rec || {};
    const idx = r.id ? doc.presets.findIndex(p => p.id === String(r.id)) : -1;
    if (r.id && idx < 0) throw new Error('пресет не найден: ' + r.id);
    if (idx < 0 && doc.presets.length >= MAX_PRESETS) throw new Error('уже ' + MAX_PRESETS + ' пресетов');
    const base = idx >= 0 ? doc.presets[idx] : null;
    const clean = cleanPreset(r, base);
    if (!clean.id) {
      clean.id = 'up-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      clean.t = Date.now();
      doc.presets.push(clean);
    } else {
      clean.t = Date.now();
      doc.presets[idx] = clean;
    }
    this.writeDoc(doc);
    return clean;
  }

  remove(id) {
    const doc = this.readDoc();
    const before = doc.presets.length;
    doc.presets = doc.presets.filter(p => p.id !== String(id || ''));
    if (doc.presets.length === before) return false;
    this.writeDoc(doc);
    return true;
  }

  exportDoc() {
    return { version: 1, presets: this.list() };
  }

  // Импорт: валидные записи добавляются как новые пресеты (id новый,
  // чтобы импорт не затёр локальные правки). Битые пропускаются.
  importDoc(data) {
    const list = Array.isArray(data && data.presets) ? data.presets : (Array.isArray(data) ? data : null);
    if (!list) return { ok: false, error: 'нет presets' };
    const doc = this.readDoc();
    let imported = 0, skipped = 0;
    for (const p of list) {
      if (doc.presets.length >= MAX_PRESETS) { skipped++; continue; }
      try {
        const clean = cleanPreset(p, p);
        clean.id = 'up-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
        clean.t = Date.now();
        doc.presets.push(clean);
        imported++;
      } catch (e) { skipped++; }
    }
    if (imported) this.writeDoc(doc);
    return imported ? { ok: true, imported: imported, skipped: skipped } : { ok: false, error: 'нет корректных пресетов' };
  }
}

module.exports = { CheatPresetStore, compatEngine, normExe, ENGINES, MAX_PRESETS, MAX_COMMANDS };
