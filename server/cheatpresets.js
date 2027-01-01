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
// 0.87/F-08: лимиты пресетов.
const MAX_GAMEEXE_LEN = 260;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024; // общий бюджет файла пресетов
const MAX_ACTIONS = 50;
const MAX_ACTION_ACT_LEN = 64;
const MAX_ACTION_ARGS_KEYS = 20;
const MAX_ACTION_ARG_STR = 200;
const MAX_KIND_LEN = 24;
const KINDS = ['actions', 'script', 'inspector'];
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function isBadKey(k) { return BAD_KEYS.has(String(k == null ? '' : k)); }
function byteLen(s) { return Buffer.byteLength(String(s), 'utf8'); }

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

function strField(v, max, label) {
  const s = String(v == null ? '' : v).trim();
  if (s.length > max) throw new Error((label ? label + ': ' : '') + 'слишком длинное поле (' + max + ' символов)');
  return s;
}

function cleanCommands(cmds, allowEmpty) {
  if (!Array.isArray(cmds)) throw new Error('commands: нужен массив строк');
  const out = [];
  for (const c of cmds) {
    const s = String(c == null ? '' : c);
    if (!s.trim()) continue;
    if (s.length > MAX_CMD_LEN) throw new Error('команда длиннее ' + MAX_CMD_LEN + ' символов');
    out.push(s);
    if (out.length > MAX_COMMANDS) throw new Error('не больше ' + MAX_COMMANDS + ' команд в пресете');
  }
  if (!out.length && !allowEmpty) throw new Error('нужна хотя бы одна команда');
  return out;
}

// 0.87/F-08: декларативные действия пресета (не JS-код):
// [{ act:'switch.set', args:{ id:12, v:true } }] — массив ≤ MAX_ACTIONS,
// act — строка ≤64 [a-z0-9.], args — плоский объект примитивов (≤20 ключей:
// число / строка ≤200 / true|false). Объекты/массивы в args запрещены.
function cleanActions(actions) {
  if (actions === undefined) return [];
  if (!Array.isArray(actions)) throw new Error('actions: нужен массив');
  if (actions.length > MAX_ACTIONS) throw new Error('не больше ' + MAX_ACTIONS + ' действий в пресете');
  const out = [];
  for (const a of actions) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('actions: элемент должен быть объектом');
    const act = (typeof a.act === 'string') ? a.act.trim() : '';
    if (!act) throw new Error('actions: нужен act');
    if (act.length > MAX_ACTION_ACT_LEN || !/^[a-z0-9.]+$/.test(act)) {
      throw new Error('actions: act — строка до ' + MAX_ACTION_ACT_LEN + ' символов [a-z0-9.]');
    }
    const rawArgs = (a.args === undefined) ? {} : a.args;
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
      throw new Error('actions: args — плоский объект примитивов');
    }
    const keys = Object.keys(rawArgs);
    if (keys.length > MAX_ACTION_ARGS_KEYS) {
      throw new Error('actions: не больше ' + MAX_ACTION_ARGS_KEYS + ' ключей в args');
    }
    const args = {};
    for (const k of keys) {
      if (!k || isBadKey(k)) throw new Error('actions: недопустимый ключ аргумента: ' + k);
      if (k.length > 64) throw new Error('actions: слишком длинный ключ аргумента');
      const v = rawArgs[k];
      if (typeof v === 'boolean') { args[k] = v; continue; }
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) throw new Error('actions: число в args должно быть конечным');
        args[k] = v; continue;
      }
      if (typeof v === 'string') {
        if (v.length > MAX_ACTION_ARG_STR) throw new Error('actions: строка в args длиннее ' + MAX_ACTION_ARG_STR + ' символов');
        args[k] = v; continue;
      }
      throw new Error('actions: args — только число, строка или true/false');
    }
    out.push({ act: act, args: args });
  }
  return out;
}

function cleanPreset(rec, base) {
  const r = rec || {};
  const b = base || {};
  const name = r.name !== undefined ? strField(r.name, 80) : String(b.name || '');
  if (!name) throw new Error('нужен name');
  const engine = String(r.engine !== undefined ? r.engine : (b.engine || '')).toLowerCase();
  if (ENGINES.indexOf(engine) < 0) throw new Error('engine должен быть одним из: ' + ENGINES.join(', '));
  const commands = r.commands !== undefined ? cleanCommands(r.commands, true) : (Array.isArray(b.commands) ? b.commands.slice() : []);
  const actions = r.actions !== undefined ? cleanActions(r.actions) : cleanActions(Array.isArray(b.actions) ? b.actions : []);
  let kind;
  const rawKind = r.kind !== undefined ? r.kind : b.kind;
  if (rawKind !== undefined && rawKind !== null && String(rawKind).trim() !== '') {
    kind = String(rawKind).trim();
    if (kind.length > MAX_KIND_LEN) throw new Error('kind: не длиннее ' + MAX_KIND_LEN + ' символов');
    if (KINDS.indexOf(kind) < 0) throw new Error('kind должен быть одним из: ' + KINDS.join(', '));
  } else {
    kind = actions.length ? 'actions' : 'script';
  }
  const out = {
    id: b.id || '',
    name: name,
    engine: engine,
    category: r.category !== undefined ? strField(r.category, 40) : String(b.category || ''),
    desc: r.desc !== undefined ? strField(r.desc, 300) : String(b.desc || ''),
    commands: commands,
    actions: actions,
    kind: kind,
    gameExe: r.gameExe !== undefined ? strField(r.gameExe, MAX_GAMEEXE_LEN, 'gameExe') : strField(b.gameExe || '', MAX_GAMEEXE_LEN, 'gameExe'),
    fav: (r.fav !== undefined ? (r.fav ? 1 : 0) : (b.fav ? 1 : 0)),
    enabled: (r.enabled !== undefined ? (r.enabled ? 1 : 0) : (b.enabled === undefined ? 1 : (b.enabled ? 1 : 0))),
    // 0.86: источник пресета — 'user' (создан в UI) или 'import' (из файла).
    // Импортированные пресеты приходят ВЫКЛЮЧЕННЫМИ (enabled:0): их команды
    // исполняются в игре через eval-мост, поэтому включать их должен
    // пользователь осознанно, а не импорт.
    source: (r.source === 'import' || b.source === 'import') ? 'import' : 'user',
    t: b.t || Date.now()
  };
  if (!out.commands.length && !out.actions.length) throw new Error('нужна хотя бы одна команда');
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
        // : стабильный id (раньше случайный генерировался при каждом чтении и
        // не сохранялся — get/remove по id из list() не находили пресет).
        if (!clean.id) clean.id = 'up-' + require('crypto').createHash('sha1').update(JSON.stringify(p) + '#' + String(presets.length)).digest('hex').slice(0, 12);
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
    const nextPresets = doc.presets.slice();
    if (!clean.id) {
      clean.id = 'up-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      clean.t = Date.now();
      nextPresets.push(clean);
    } else {
      clean.t = Date.now();
      nextPresets[idx] = clean;
    }
    // 0.87/F-08: общий бюджет файла пресетов — 4 МБ.
    const nextDoc = { v: 1, presets: nextPresets };
    if (byteLen(JSON.stringify(nextDoc)) > MAX_TOTAL_BYTES) {
      const err = new Error('файл пресетов превысит лимит ' + Math.round(MAX_TOTAL_BYTES / (1024 * 1024)) + ' МБ');
      err.code = 'too_large';
      throw err;
    }
    doc.presets = nextPresets;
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
  // 0.86: импортированные пресеты ВЫКЛЮЧЕНЫ (enabled:0) и помечены
  // source:'import' — команды в них исполняются через eval-мост игры,
  // поэтому импорт ничего не применяет и не выполняет сам по себе.
  importDoc(data) {
    const list = Array.isArray(data && data.presets) ? data.presets : (Array.isArray(data) ? data : null);
    if (!list) return { ok: false, error: 'нет presets' };
    const doc = this.readDoc();
    let imported = 0, skipped = 0;
    // 0.87/F-08: следим за суммарным бюджетом файла (≈4 МБ) по ходу импорта,
    // чтобы не собирать в памяти гигантский документ.
    let approxBytes = byteLen(JSON.stringify({ v: 1, presets: doc.presets })) - 2;
    for (const p of list) {
      if (doc.presets.length >= MAX_PRESETS) { skipped++; continue; }
      try {
        const clean = cleanPreset(p, p);
        clean.id = 'up-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
        clean.t = Date.now();
        clean.enabled = 0;
        clean.source = 'import';
        const pb = byteLen(JSON.stringify(clean)) + 1;
        if (approxBytes + pb > MAX_TOTAL_BYTES) {
          return { ok: false, error: 'файл пресетов превысит лимит ' + Math.round(MAX_TOTAL_BYTES / (1024 * 1024)) + ' МБ', code: 'too_large' };
        }
        doc.presets.push(clean);
        approxBytes += pb;
        imported++;
      } catch (e) { skipped++; }
    }
    if (imported) {
      if (byteLen(JSON.stringify({ v: 1, presets: doc.presets })) > MAX_TOTAL_BYTES) {
        return { ok: false, error: 'файл пресетов превысит лимит ' + Math.round(MAX_TOTAL_BYTES / (1024 * 1024)) + ' МБ', code: 'too_large' };
      }
      this.writeDoc(doc);
    }
    return imported ? { ok: true, imported: imported, skipped: skipped, disabled: true } : { ok: false, error: 'нет корректных пресетов' };
  }

  // 0.86: копия пресета (новый id, имя «<имя> (копия)»).
  // 0.87/F-08: копия импортированного пресета СОХРАНЯЕТ source:'import' и
  // enabled:0 — иначе одно действие обходило бы «импорт выключен».
  // Пользовательские копии, как раньше: enabled:1, source:'user'.
  copy(id, name) {
    const src = this.get(id);
    if (!src) throw new Error('пресет не найден: ' + id);
    const doc = this.readDoc();
    if (doc.presets.length >= MAX_PRESETS) throw new Error('уже ' + MAX_PRESETS + ' пресетов');
    let nm = String(name == null ? '' : name).trim();
    if (!nm) {
      nm = (src.name + ' (копия)').slice(0, 80);
    }
    const isImport = src.source === 'import';
    const clean = cleanPreset(Object.assign({}, src, {
      id: '', name: nm,
      enabled: isImport ? 0 : 1,
      source: isImport ? 'import' : 'user'
    }), {});
    clean.id = 'up-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    clean.t = Date.now();
    const nextPresets = doc.presets.concat([clean]);
    const nextDoc = { v: 1, presets: nextPresets };
    if (byteLen(JSON.stringify(nextDoc)) > MAX_TOTAL_BYTES) {
      const err = new Error('файл пресетов превысит лимит ' + Math.round(MAX_TOTAL_BYTES / (1024 * 1024)) + ' МБ');
      err.code = 'too_large';
      throw err;
    }
    doc.presets = nextPresets;
    this.writeDoc(doc);
    return clean;
  }

  // 0.86: включить/выключить пресет (импортированные по умолчанию выключены).
  setEnabled(id, on) {
    const doc = this.readDoc();
    const p = doc.presets.find(x => x.id === String(id));
    if (!p) throw new Error('пресет не найден: ' + id);
    p.enabled = on ? 1 : 0;
    this.writeDoc(doc);
    return p;
  }

  // 0.86: привязать пресет к игре (exe) или отвязать ('').
  bindGame(id, exe) {
    const doc = this.readDoc();
    const p = doc.presets.find(x => x.id === String(id));
    if (!p) throw new Error('пресет не найден: ' + id);
    const g = strField(exe == null ? '' : exe, MAX_GAMEEXE_LEN, 'gameExe');
    p.gameExe = g;
    this.writeDoc(doc);
    return p;
  }
}

module.exports = {
  CheatPresetStore, compatEngine, normExe, ENGINES, MAX_PRESETS, MAX_COMMANDS,
  MAX_GAMEEXE_LEN, MAX_TOTAL_BYTES, MAX_ACTIONS, MAX_KIND_LEN, KINDS
};
