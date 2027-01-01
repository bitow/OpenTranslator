'use strict';
// ============================================================
// OpenTranslator — маппер контроллеров/клавиш.
// Таблица «действие -> клавиша/геймпад/оси» в data/mappings.json.
// Аналог JoyCon2Mapper.exe у оригинала, но для действий перевода:
// хук игры (MV) слушает keydown/геймпад/оси по этой таблице, UI
// записывает привязки (POST /api/mapper).
//
// Формат привязки (key/gamepad — всегда, остальные поля опциональны
// и отсутствуют, пока не заданы — старые data/mappings.json читаются
// и пересохраняются без потерь):
//   key: 'F2'                    KeyboardEvent.code (раскладко-независимый)
//   modifiers: ['Ctrl','Shift']  модификаторы комбинации (только с key;
//                                можно прислать и строкой 'Ctrl+Shift',
//                                и комбо-строкой в key: 'Ctrl+Shift+KeyK')
//   gamepad: '0'..'17'           индекс кнопки/триггера геймпада
//   threshold: 0.5               порог аналоговой кнопки/триггера (0.1..1)
//   axes: [{ index, sign, threshold }]  оси (до 4): index 0..15,
//                                sign = ±1 (направление), threshold 0.1..1
//   device: '<handle>'           устройство-источник привязки (handle-конфиг)
//
// Спец-ключ файла: devices — массив handle-конфигов устройств
// ({ handle, id, index, buttons, axes, seen }), НЕ действие. Старый
// плоский формат (только action->{key,gamepad}) читается как есть;
// невалидные записи пропускаются точечно, неизвестные действия
// сохраняются (миграция без потерь).
//
// Действия: translate-toggle / translate-retry / next-line / copy-line /
// overlay-toggle. Действие var-inc (инкремент переменной) СОЗНАТЕЛЬНО
// НЕ добавлено: без знания id/типа переменной и её роли в сюжете
// слепой инкремент $gameVariables ломает сейвы/ивенты — небезопасно.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 0.87/T-06: профили маппера по играм. Ключ профиля — sha1 от
// нормализованного пути exe (нижний регистр, '/' → '\'), как в data/cheats.
function normExeKey(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}
function profileKey(exe) {
  const s = normExeKey(exe);
  if (!s) return '';
  return crypto.createHash('sha1').update(s, 'utf8').digest('hex');
}
const PROFILE_KEY_RE = /^[a-f0-9]{40}$/;
const IMPORT_MAX_ACTIONS = 100;

// Каталог действий: id + читаемое название (для UI-карточки).
const ACTIONS = [
  { id: 'translate-toggle', title: 'Перевод вкл/выкл (перерисовать строку)' },
  { id: 'translate-retry', title: 'Перевести текущую строку заново' },
  { id: 'next-line', title: 'Следующая строка (продвижение диалога)' },
  { id: 'copy-line', title: 'Копировать строку в буфер обмена' },
  { id: 'overlay-toggle', title: 'Показать/скрыть оверлей (плашку перевода)' }
];

// Привязки по умолчанию (сид data/mappings.json). Форма прежняя —
// только key/gamepad, чтобы старые тесты/файлы совпадали один-в-один.
const DEFAULT_MAPPINGS = {
  'translate-toggle': { key: 'F2', gamepad: '' },
  'translate-retry': { key: 'F8', gamepad: '' },
  'next-line': { key: '', gamepad: '' },
  'copy-line': { key: '', gamepad: '' },
  'overlay-toggle': { key: '', gamepad: '' }
};

// KeyboardEvent.code: только буквы/цифры («KeyA», «F2», «Space», «Digit1»).
const KEY_RE = /^[A-Za-z][A-Za-z0-9]*$/;
// Геймпад-кнопка — индекс строкой («0» = A/Cross, стандартный расклад).
const PAD_RE = /^\d{1,2}$/;
const PAD_MAX = 17;          // standard gamepad: кнопки 0..17 (вкл. триггеры/стики)
const PAD_LEGACY_MAX = 99;   // старые файлы могли хранить любой 1-2-значный индекс
const AXIS_INDEX_MAX = 15;   // осей у устройств может быть больше 4 — берём с запасом
const AXES_MAX = 4;          // не больше 4 осей на одно действие
const ACTION_RE = /^[A-Za-z0-9_-]{1,64}$/;
// 0.87-фикс (аудит): 'games' — служебный ключ профилей (см. load ниже), он не
// должен приниматься за имя привязки/действия в данных.
const RESERVED_KEYS = { devices: true, games: true };
const DEVICE_MAX = 120;      // длина id/handle (без управляющих символов)
const CTRL_RE = /[\x00-\x1f\x7f]/;

// Модификаторы комбинаций — канонический порядок и алиасы.
const MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta'];
const MOD_ALIASES = {
  ctrl: 'Ctrl', control: 'Ctrl',
  alt: 'Alt', option: 'Alt',
  shift: 'Shift',
  meta: 'Meta', win: 'Meta', cmd: 'Meta', super: 'Meta'
};

function padNum(n) {
  return ('00000000' + (n >>> 0).toString(16)).slice(-8);
}

// Короткий стабильный хеш (FNV-1a 32 бит) — для handle устройства.
function shortHash(s) {
  let h = 0x811c9dc5;
  const str = String(s == null ? '' : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return padNum(h);
}

// Handle устройства по его id (Gamepad.id). Индекс в handle не входит:
// при переподключении устройство может получить другой index, но
// handle/id остаются прежними — handle-конфиг не теряется.
function deviceHandle(id) {
  return 'pad-' + shortHash(String(id == null ? '' : id));
}

// Каноническое имя модификатора или '' для неизвестного.
function normModName(m) {
  const s = String(m == null ? '' : m).trim().toLowerCase();
  if (!s) return '';
  return MOD_ALIASES[s] || '';
}

// Нормализуем модификаторы: массив или строка 'Ctrl+Shift'.
// Возвращаем канонический отсортированный массив; бросаем на мусор.
function normalizeMods(input) {
  let parts;
  if (typeof input === 'string') {
    parts = input === '' ? [] : input.split('+');
  } else if (Array.isArray(input)) {
    parts = input.slice();
  } else {
    throw new Error('модификаторы: нужен массив или строка');
  }
  const seen = {};
  for (const raw of parts) {
    if (raw == null) continue;
    const s = String(raw).trim();
    if (!s) continue;
    const name = normModName(s);
    if (!name) throw new Error('неизвестный модификатор: ' + s);
    seen[name] = true;
  }
  const out = [];
  for (const name of MOD_ORDER) if (seen[name]) out.push(name);
  return out;
}

// Комбо-строка 'Ctrl+Shift+KeyK' -> { code: 'KeyK', mods: ['Ctrl','Shift'] }.
// Простая клавиша -> { code, mods: null } (модификаторы не заданы).
function parseComboKey(key) {
  const s = String(key == null ? '' : key);
  if (s.indexOf('+') < 0) return { code: s, mods: null };
  const parts = s.split('+').map(x => x.trim());
  if (parts.length < 2) throw new Error('невалидная комбинация клавиш: ' + key);
  const code = parts.pop();
  if (!code || !KEY_RE.test(code)) throw new Error('невалидная клавиша: ' + key);
  const mods = normalizeMods(parts);
  if (!mods.length) throw new Error('невалидная комбинация клавиш: ' + key);
  return { code: code, mods: mods };
}

function validPad(pad, legacy) {
  if (pad === '') return true;
  if (!PAD_RE.test(pad)) return false;
  const n = parseInt(pad, 10);
  return n >= 0 && n <= (legacy ? PAD_LEGACY_MAX : PAD_MAX);
}

function normThreshold(v, what) {
  const n = Number(v);
  if (!isFinite(n) || n < 0.1 || n > 1) {
    throw new Error((what || 'порог') + ': число 0.1..1, получено ' + v);
  }
  return Math.round(n * 100) / 100;
}

// Оси: [{ index: 0..15, sign: ±1, threshold: 0.1..1 }], до 4 штук.
// Пустой массив = «осей нет» (поле не сохраняется).
function normalizeAxes(input) {
  if (!Array.isArray(input)) throw new Error('axes: нужен массив');
  if (input.length > AXES_MAX) throw new Error('axes: не больше ' + AXES_MAX + ' осей на действие');
  const out = [];
  const seen = {};
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('axes: элемент — объект {index, sign}');
    const index = Number(raw.index);
    if (!Number.isInteger(index) || index < 0 || index > AXIS_INDEX_MAX) {
      throw new Error('ось: index 0..' + AXIS_INDEX_MAX + ', получено ' + raw.index);
    }
    const signRaw = raw.sign === undefined || raw.sign === null || raw.sign === '' ? 1 : Number(raw.sign);
    if (signRaw !== 1 && signRaw !== -1) throw new Error('ось: sign должен быть 1 или -1, получено ' + raw.sign);
    const thr = raw.threshold === undefined || raw.threshold === null || raw.threshold === ''
      ? 0.6
      : normThreshold(raw.threshold, 'порог оси');
    const dupKey = index + ':' + signRaw;
    if (seen[dupKey]) throw new Error('дубликат оси: index ' + index + (signRaw < 0 ? '-' : '+'));
    seen[dupKey] = true;
    out.push({ index: index, sign: signRaw, threshold: thr });
  }
  return out;
}

function normalizeDevice(v) {
  if (v === undefined || v === null) return '';
  const s = String(v);
  if (s === '') return '';
  if (s.length > DEVICE_MAX) throw new Error('device: слишком длинный (max ' + DEVICE_MAX + ')');
  if (CTRL_RE.test(s)) throw new Error('device: управляющие символы запрещены');
  return s;
}

// Каноническая привязка из произвольного объекта. legacy=true — режим
// чтения старого файла: разрешаем gamepad 0..99.
// Бросаем на невалидные поля; вызывающий код (set/load) решает, что делать.
function normalizeBinding(b, opts) {
  const legacy = !!(opts && opts.legacy);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('привязка должна быть объектом');

  const out = { key: '', gamepad: '' };

  // --- клавиша + модификаторы (обычная или комбинация 'Ctrl+Shift+KeyK') ---
  const keyRawIn = b.key == null ? '' : String(b.key);
  let comboMods = null;
  let code = '';
  if (keyRawIn !== '') {
    const combo = parseComboKey(keyRawIn);
    code = combo.code;
    comboMods = combo.mods; // null — комбо-строка не задана
    if (!KEY_RE.test(code)) throw new Error('невалидная клавиша: ' + keyRawIn);
  }
  out.key = code;

  let explicitMods = null;
  if (b.modifiers !== undefined && b.modifiers !== null) {
    explicitMods = normalizeMods(b.modifiers);
  }
  const mods = explicitMods !== null ? explicitMods : (comboMods || []);
  if (mods.length) {
    if (!out.key) throw new Error('модификаторы без клавиши недопустимы');
    out.modifiers = mods;
  }

  // --- кнопка/триггер геймпада ---
  const pad = b.gamepad === undefined || b.gamepad === null ? '' : String(b.gamepad);
  if (!validPad(pad, legacy)) {
    throw new Error('невалидная кнопка геймпада: ' + b.gamepad + ' (0..' + (legacy ? PAD_LEGACY_MAX : PAD_MAX) + ')');
  }
  out.gamepad = pad;

  // --- порог аналоговой кнопки/триггера ---
  if (b.threshold !== undefined && b.threshold !== null && b.threshold !== '') {
    out.threshold = normThreshold(b.threshold, 'порог кнопки');
  }

  // --- оси ---
  if (b.axes !== undefined && b.axes !== null) {
    const axes = normalizeAxes(b.axes);
    if (axes.length) out.axes = axes;
  }

  // --- устройство (handle-конфиг) ---
  if (b.device !== undefined && b.device !== null) {
    const dev = normalizeDevice(b.device);
    if (dev) out.device = dev;
  }

  return out;
}

// Клон привязки (поля опциональные — только если реально заданы, чтобы
// старые deepStrictEqual-проверки {key,gamepad} продолжали совпадать).
function cloneBinding(b) {
  if (!b || typeof b !== 'object') return null;
  const out = {
    key: String(b.key || ''),
    gamepad: String(b.gamepad == null ? '' : b.gamepad)
  };
  if (Array.isArray(b.modifiers) && b.modifiers.length) out.modifiers = b.modifiers.slice();
  if (Array.isArray(b.axes) && b.axes.length) {
    out.axes = b.axes.map(a => ({ index: a.index, sign: a.sign, threshold: a.threshold }));
  }
  if (typeof b.threshold === 'number') out.threshold = b.threshold;
  if (b.device) out.device = String(b.device);
  return out;
}

function cloneBindings(src) {
  const out = {};
  for (const k of Object.keys(src || {})) {
    const b = cloneBinding(src[k]);
    if (b) out[k] = b;
  }
  return out;
}

function cloneDevice(d) {
  return {
    handle: String(d.handle || ''),
    id: String(d.id || ''),
    index: Number(d.index) || 0,
    buttons: Number(d.buttons) || 0,
    axes: Number(d.axes) || 0,
    seen: Number(d.seen) || 0
  };
}

// Разбор записи устройства (devices[]) с валидацией.
function normalizeDeviceRec(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('устройство должно быть объектом');
  const id = String(d.id == null ? '' : d.id).trim();
  if (!id || id.length > 200 || CTRL_RE.test(id)) throw new Error('невалидное устройство: id');
  const handle = d.handle ? String(d.handle) : deviceHandle(id);
  if (handle.length > DEVICE_MAX || CTRL_RE.test(handle)) throw new Error('невалидный handle устройства');
  const index = d.index === undefined || d.index === null ? 0 : Number(d.index);
  if (!Number.isInteger(index) || index < 0 || index > 15) throw new Error('устройство: index 0..15');
  const buttons = d.buttons === undefined || d.buttons === null ? 0 : Number(d.buttons);
  if (!Number.isInteger(buttons) || buttons < 0 || buttons > 64) throw new Error('устройство: buttons 0..64');
  const axes = d.axes === undefined || d.axes === null ? 0 : Number(d.axes);
  if (!Number.isInteger(axes) || axes < 0 || axes > 16) throw new Error('устройство: axes 0..16');
  const seen = d.seen !== undefined && d.seen !== null && isFinite(Number(d.seen)) ? Number(d.seen) : 0;
  return { handle: handle, id: id, index: index, buttons: buttons, axes: axes, seen: seen };
}

class Mapper {
  constructor(file) {
    this.file = file;
    this.data = cloneBindings(DEFAULT_MAPPINGS);
    this.devices = []; // handle-конфиги устройств (mapping.devices в файле)
    // 0.87/T-06: профили по играм: ключ profileKey(exe) -> своя таблица привязок.
    // В файле — спец-ключ games: { "<sha1(exe)>": { action: binding, ... } }.
    // Старый плоский файл без games читается как раньше.
    this.games = {};
  }

  // Читаем data/mappings.json. Старый плоский формат (action->{key,gamepad})
  // и новый (то же + спец-ключ devices) читаются одинаково: каждая запись
  // нормализуется, невалидные пропускаются точечно, неизвестные действия
  // сохраняются (без потерь). Нет файла/битый JSON — дефолты.
  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const k of Object.keys(parsed)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          if (k === 'devices') {
            if (Array.isArray(parsed.devices)) {
              const devs = [];
              for (const raw of parsed.devices) {
                try { devs.push(cloneDevice(normalizeDeviceRec(raw))); } catch (e) { /* битая запись — пропускаем */ }
              }
              this.devices = devs;
            }
            continue;
          }
          // 0.87/T-06: профили маппера по играм (спец-ключ games).
          if (k === 'games') {
            if (parsed.games && typeof parsed.games === 'object' && !Array.isArray(parsed.games)) {
              for (const gk of Object.keys(parsed.games)) {
                if (!PROFILE_KEY_RE.test(gk)) continue;
                const raw = parsed.games[gk];
                if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
                const tbl = {};
                for (const a of Object.keys(raw)) {
                  if (a === '__proto__' || a === 'constructor' || a === 'prototype') continue;
                  if (RESERVED_KEYS[a]) continue;
                  try { tbl[a] = cloneBinding(normalizeBinding(raw[a], { legacy: true })); } catch (e) { /* битая запись — пропускаем */ }
                }
                if (Object.keys(tbl).length) this.games[gk] = tbl;
              }
            }
            continue;
          }
          try {
            const norm = normalizeBinding(parsed[k], { legacy: true });
            this.data[k] = cloneBinding(norm);
          } catch (e) { /* невалидная привязка — не роняем загрузку */ }
        }
      }
    } catch (e) { /* нет файла или битый — работаем на дефолтах */ }
    return this;
  }

  // Формат файла остаётся плоским: действия на верхнем уровне (старые
  // читатели/тесты видят onDisk['next-line'].key), devices — спец-ключ.
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const out = {};
    for (const k of Object.keys(this.data)) out[k] = cloneBinding(this.data[k]);
    if (this.devices.length) out.devices = this.devices.map(cloneDevice);
    // 0.87/T-06: профили по играм — спец-ключ games (пустой не пишем).
    const gk = Object.keys(this.games);
    if (gk.length) {
      out.games = {};
      for (const k of gk) out.games[k] = cloneBindings(this.games[k]);
    }
    // Атомарная запись (tmp + rename): файл привязок не бывает полузаписан.
    const tmp = this.file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return this;
  }

  all() { return cloneBindings(this.data); }

  // ---------- 0.87/T-06: профили по играм ----------
  // Таблица для игры: профиль игры, если он создан, иначе общая (this.data).
  _table(exe) {
    const k = profileKey(exe);
    return (k && this.games[k]) ? this.games[k] : null;
  }
  allFor(exe) { return cloneBindings(this._table(exe) || this.data); }
  hasProfile(exe) { const k = profileKey(exe); return !!(k && this.games[k]); }
  profileKeys() { return Object.keys(this.games); }
  // Экспорт профиля игры (полная эффективная таблица — пригодна для импорта).
  exportProfile(exe) { return { v: 1, key: profileKey(exe), mappings: this.allFor(exe) }; }
  // Удалить профиль игры (игра снова использует общую таблицу).
  removeProfile(exe) {
    const k = profileKey(exe);
    if (!k || !this.games[k]) return false;
    delete this.games[k];
    this.save();
    return true;
  }
  // Импорт профиля: таблица начинается с DEFAULT_MAPPINGS, поверх — валидные
  // привязки из файла (лимит IMPORT_MAX_ACTIONS, невалидные пропускаются).
  importProfile(exe, data) {
    const k = profileKey(exe);
    if (!k) throw new Error('нужен gameExe: профиль привязан к игре');
    const obj = (data && typeof data === 'object' && !Array.isArray(data)) ? data : null;
    const src = obj && obj.mappings && typeof obj.mappings === 'object' && !Array.isArray(obj.mappings) ? obj.mappings : obj;
    if (!src || typeof src !== 'object' || Array.isArray(src)) throw new Error('import: нужен объект привязок');
    const keys = Object.keys(src);
    if (keys.length > IMPORT_MAX_ACTIONS) throw new Error('import: не больше ' + IMPORT_MAX_ACTIONS + ' привязок');
    const tbl = cloneBindings(DEFAULT_MAPPINGS);
    let imported = 0, skipped = 0;
    for (const a of keys) {
      if (a === '__proto__' || a === 'constructor' || a === 'prototype' || RESERVED_KEYS[a]) { skipped++; continue; }
      if (!ACTION_RE.test(a)) { skipped++; continue; }
      try { tbl[a] = cloneBinding(normalizeBinding(src[a])); imported++; } catch (e) { skipped++; }
    }
    this.games[k] = tbl;
    this.save();
    return { ok: true, key: k, imported: imported, skipped: skipped };
  }

  devicesList() { return this.devices.map(cloneDevice); }

  get(action, exe) {
    const tbl = (exe && this._table(exe)) || this.data;
    if (!Object.prototype.hasOwnProperty.call(tbl, action)) return null;
    const b = tbl[action];
    return b ? cloneBinding(b) : null;
  }

  // Конфликты привязок: одна и та же клавиша (с модификаторами), кнопка
  // геймпада (в рамках одного устройства device) или ось назначены
  // нескольким действиям. Возвращает [{type, value, actions:[...]}].
  // Хуки при срабатывании применяют первое действие по порядку таблицы,
  // поэтому конфликт — повод показать предупреждение в UI.
  // exe — проверить конфликты в таблице игры (профиль, если есть).
  conflicts(exe) {
    const table = (exe && this._table(exe)) || this.data;
    const byToken = new Map();
    const add = (token, type, value, action) => {
      let cur = byToken.get(token);
      if (!cur) { cur = { type: type, value: value, actions: [] }; byToken.set(token, cur); }
      if (cur.actions.indexOf(action) < 0) cur.actions.push(action);
    };
    for (const action of Object.keys(table)) {
      if (RESERVED_KEYS[action]) continue;
      const b = table[action];
      if (!b || typeof b !== 'object') continue;
      if (b.key) {
        const mods = Array.isArray(b.modifiers) && b.modifiers.length ? b.modifiers.join('+') : '';
        const val = mods ? mods + '+' + b.key : b.key;
        add('key|' + val, 'key', val, action);
      }
      if (b.gamepad !== '' && b.gamepad !== undefined && b.gamepad !== null) {
        const dev = b.device || '';
        add('pad|' + dev + '|' + b.gamepad, 'gamepad', (dev ? dev + ':' : '') + String(b.gamepad), action);
      }
      if (Array.isArray(b.axes)) {
        const dev = b.device || '';
        for (const ax of b.axes) {
          if (!ax) continue;
          add('axis|' + dev + '|' + ax.index + '|' + ax.sign, 'axis',
            (dev ? dev + ':' : '') + 'axis' + ax.index + (ax.sign < 0 ? '-' : '+'), action);
        }
      }
    }
    const out = [];
    for (const c of byToken.values()) if (c.actions.length > 1) out.push(c);
    return out;
  }

  // Создать/обновить привязку (частично: меняем только переданные поля;
  // undefined/null = «не трогать», '' / [] / '' для threshold = «очистить»).
  // Бросаем на невалидный action/key/gamepad/axes/modifiers/threshold/device —
  // маршрут отдаёт 400.
  set(action, binding, exe) {
    if (typeof action !== 'string' || !ACTION_RE.test(action) || RESERVED_KEYS[action]) {
      throw new Error('невалидное действие: ' + action);
    }
    // 0.87/T-06: с exe пишем в профиль игры (при первом изменении он
    // создаётся копией текущей общей таблицы).
    const k = exe ? profileKey(exe) : '';
    const table = k ? (this.games[k] || (this.games[k] = cloneBindings(this.data))) : this.data;
    const b = binding || {};
    const cur = Object.prototype.hasOwnProperty.call(table, action) && table[action]
      ? cloneBinding(table[action]) : { key: '', gamepad: '' };
    // Собираем «сырую» привязку из текущей, затем накатываем патч.
    const raw = { key: cur.key, gamepad: cur.gamepad };
    if (cur.modifiers) raw.modifiers = cur.modifiers.slice();
    if (cur.axes) raw.axes = cur.axes.map(a => ({ index: a.index, sign: a.sign, threshold: a.threshold }));
    if (cur.threshold !== undefined) raw.threshold = cur.threshold;
    if (cur.device !== undefined) raw.device = cur.device;

    if (b.key !== undefined && b.key !== null) {
      const keyStr = String(b.key);
      if (keyStr === '') {
        raw.key = '';
        delete raw.modifiers; // комбинация без клавиши невозможна
      } else {
        const combo = parseComboKey(keyStr); // бросает на мусор
        raw.key = combo.code;
        if (combo.mods !== null) raw.modifiers = combo.mods;
      }
    }
    if (b.modifiers !== undefined && b.modifiers !== null) {
      const mods = normalizeMods(b.modifiers);
      if (mods.length) {
        if (!raw.key) throw new Error('модификаторы без клавиши недопустимы');
        raw.modifiers = mods;
      } else {
        delete raw.modifiers;
      }
    }
    if (b.gamepad !== undefined && b.gamepad !== null) {
      const pad = String(b.gamepad);
      if (pad !== '' && !validPad(pad, false)) {
        throw new Error('невалидная кнопка геймпада: ' + b.gamepad + ' (0..' + PAD_MAX + ')');
      }
      raw.gamepad = pad;
    }
    if (b.threshold !== undefined && b.threshold !== null) {
      if (b.threshold === '') delete raw.threshold;
      else raw.threshold = normThreshold(b.threshold, 'порог кнопки');
    }
    if (b.axes !== undefined && b.axes !== null) {
      const axes = normalizeAxes(b.axes);
      if (axes.length) raw.axes = axes;
      else delete raw.axes;
    }
    if (b.device !== undefined && b.device !== null) {
      const dev = normalizeDevice(b.device);
      if (dev) raw.device = dev;
      else delete raw.device;
    }

    const norm = normalizeBinding(raw); // финальная проверка инвариантов
    table[action] = cloneBinding(norm);
    this.save();
    return cloneBinding(norm);
  }

  // Удалить привязку действия (CRUD-удаление). Возвращает был ли.
  remove(action, exe) {
    // : с exe без созданного профиля — нечего удалять в профиле; общую
    // таблицу не трогаем (раньше удаление уходило в неё, как у всех игр).
    const table = exe ? this._table(exe) : this.data;
    if (!table) return false;
    if (!Object.prototype.hasOwnProperty.call(table, action) || !table[action]) return false;
    delete table[action];
    this.save();
    return true;
  }

  // Сбросить таблицу привязок к дефолтам (устройства не трогаем — это
  // обнаруженные handle-конфиги, их забывают точечно). С exe — сброс/создание
  // профиля игры к дефолтам, общая таблица не меняется.
  reset(exe) {
    const k = exe ? profileKey(exe) : '';
    if (k) this.games[k] = cloneBindings(DEFAULT_MAPPINGS);
    else this.data = cloneBindings(DEFAULT_MAPPINGS);
    this.save();
    return this;
  }

  // ---------- handle-конфиги устройств ----------
  // Добавить/обновить устройство (upsert по handle): Gamepad.id + index +
  // число кнопок/осей. handle стабилен по id (index меняется при
  // переподключении). Возвращает запись устройства.
  addDevice(d) {
    const rec = normalizeDeviceRec(Object.assign({}, d, { seen: Date.now() }));
    const i = this.devices.findIndex(x => x.handle === rec.handle);
    if (i >= 0) this.devices[i] = rec; else this.devices.push(rec);
    this.save();
    return cloneDevice(rec);
  }

  // «Забыть устройство»: удалить handle-конфиг по handle или id и снять
  // ссылки device с привязок этого устройства (сами привязки остаются).
  // Возвращает true, если устройство было.
  forgetDevice(key) {
    const k = String(key == null ? '' : key);
    if (!k) return false;
    const idx = this.devices.findIndex(d => d.handle === k || d.id === k);
    if (idx < 0) return false;
    const dev = this.devices[idx];
    this.devices.splice(idx, 1);
    // 0.87/T-06: ссылки на устройство снимаем и в общей таблице, и в профилях игр.
    const tables = [this.data].concat(Object.keys(this.games).map(k => this.games[k]));
    for (const table of tables) {
      for (const a of Object.keys(table)) {
        const b = table[a];
        if (b && b.device && (b.device === dev.handle || b.device === dev.id)) delete b.device;
      }
    }
    this.save();
    return true;
  }
}

module.exports = {
  Mapper,
  DEFAULT_MAPPINGS,
  ACTIONS,
  PAD_MAX,
  MOD_ORDER,
  deviceHandle,
  normalizeBinding,
  normalizeAxes,
  normalizeMods,
  profileKey,
  normExeKey
};
