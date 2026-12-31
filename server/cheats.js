'use strict';
// ============================================================
// OpenTranslator — читы. Аналог cheatQuickBox у оригинала
// (AI-помощник генерил «страницу модификаций» под игру; здесь —
// каталог готовых пресетов + свои команды через API).
//
// Схема (упрощённая, по TASK): сервер пишет файл читов
//   data/cheats/<sha1(exe)>.json
// launch.js кладёт путь к нему в env OT_CHEAT_FILE процесса игры,
// а хук движка при boot читает этот файл и применяет команды:
//   MV/MZ — JS-строки, eval в контексте страницы ($gameVariables...);
//   Ren'Py — python-строки в контексте store (store.var = value);
//   RGSS — ruby-строки ($game_variables[1] = ...).
// Хук также перепроверяет файл раз в 2 секунды: изменился файл или
// появился новый $gameVariables (новая игра/загрузка сейва) —
// перечитывает и применяет заново (чит работает и на живой игре).
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Та же нормализация пути, что в trs.js (key кэша не зависит от регистра
// и формата слэшей): exe одной и той же игры = один файл читов.
function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

function keyFor(exe) {
  return crypto.createHash('sha1').update(normExe(exe)).digest('hex');
}

// --- каталог пресетов --------------------------------------
// По одному-два на движок: примеры «денег/предметов». Переменные и
// store-переменные в играх свои, поэтому пресеты — отправная точка;
// свои команды шлют через POST /api/cheats/apply {gameExe, commands}.
const PRESETS = [
  // MV/MZ: команды исполняются в странице игры (eval).
  { id: 'mv-var1', engine: 'mv', name: 'MV: переменная 1 = 999999 (деньги)', commands: ['$gameVariables.setValue(1, 999999)'] },
  { id: 'mv-gold', engine: 'mv', name: 'MV: золото +999999', commands: ['$gameParty.gainGold(999999)'] },
  { id: 'mv-item', engine: 'mv', name: 'MV: предмет №1 ×99', commands: ['$gameParty.gainItem($dataItems[1], 99)'] },
  // Ren'Py: python в контексте store (см. hooks/renpy/ot_hook.rpy).
  { id: 'renpy-money', engine: 'renpy', name: "Ren'Py: store.money = 999999", commands: ['store.money = 999999'] },
  { id: 'renpy-flag', engine: 'renpy', name: "Ren'Py: флаг store.flag = True", commands: ['store.flag = True'] },
  { id: 'renpy-dev', engine: 'renpy', name: "Ren'Py: dev-меню (Shift+O)", commands: ['renpy.config.developer = True'] },
  // RGSS: ruby-команды (eval в процессе mkxp-z).
  { id: 'rgss-var1', engine: 'rgss', name: 'RGSS: $game_variables[1] = 999999', commands: ['$game_variables[1] = 999999'] },
  { id: 'rgss-gold', engine: 'rgss', name: 'RGSS: золото +999999', commands: ['$game_party.gain_gold(999999)'] },
  { id: 'rgss-item', engine: 'rgss', name: 'RGSS: предмет №1 ×99', commands: ['it = ($data_items && $data_items[1]) || ($data_item && $data_item[1]); $game_party.gain_item(it, 99) if it'] }
];

function findPreset(id) {
  for (const p of PRESETS) if (p.id === id) return p;
  return null;
}

// --- хранилище файлов читов ---------------------------------
// data/cheats/<sha1(exe)>.json — как data/trs/<sha1(exe)>.json у кэша.
class CheatStore {
  constructor(dir) {
    this.dir = dir;
  }

  fileFor(exe) {
    return path.join(this.dir, keyFor(exe) + '.json');
  }

  get(exe) {
    try {
      return JSON.parse(fs.readFileSync(this.fileFor(exe), 'utf8'));
    } catch (e) {
      return null; // файла нет или он битый
    }
  }

  // doc: { preset?, engine?, commands: [...], t }
  put(exe, doc) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.fileFor(exe);
    // Атомарная запись (tmp + rename): хук игры перечитывает файл раз в 2 с
    // и не должен поймать полузаписанный JSON.
    const tmp = file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return doc;
  }

  clear(exe) {
    try { fs.unlinkSync(this.fileFor(exe)); return true; } catch (e) { return false; }
  }
}

module.exports = { CheatStore, PRESETS, findPreset, keyFor, normExe };