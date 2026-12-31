#!/usr/bin/env node
'use strict';
// ============================================================
// OpenTranslator — проверка полноты релизного пакета.
//
//   node tools/check-release.js <папка|zip> [--ver=0.86] [--root=OpenTranslator]
//
// Проверяет, что в пакете есть всё, что не хранится в git (docs/RUNTIME.md),
// и нет того, что в релиз попадать не должно (данные пользователя, .git,
// бэкапы, логи, ключи). Архив читается без распаковки (центральный каталог
// ZIP разбирается вручную — без зависимостей).
// Код выхода 0 — пакет полный; 1 — есть проблемы (список печатается).
// ============================================================
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const args = process.argv.slice(2);
const target = args.find(a => !a.startsWith('--')) || '';
const opt = (name, def) => {
  const a = args.find(x => x.startsWith('--' + name + '='));
  return a ? a.slice(name.length + 3) : def;
};
const WANT_VER = opt('ver', '');
const ROOT_NAME = opt('root', '');

if (!target) {
  console.error('Использование: node tools/check-release.js <папка|zip> [--ver=0.86] [--root=OpenTranslator]');
  process.exit(2);
}

// --- Список файлов пакета (относительные пути через /) ---
function listDir(dir) {
  const out = [];
  const walk = (d, rel) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else out.push(r);
    }
  };
  walk(dir, '');
  return out;
}

// --- ZIP: только имена из центрального каталога ---
function listZip(file) {
  const buf = fs.readFileSync(file);
  // EOCD (0x06054b50) ищем с конца (комментарий ≤ 65535 байт)
  let eocd = -1;
  const from = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= from; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP: не найден конец центрального каталога');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOff = buf.readUInt32LE(eocd + 16);
  // ZIP64: если поля в максимуме — ищем ZIP64 EOCD locator (0x07064b50)
  if (cdOff === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc >= 0 && buf.readUInt32LE(loc) === 0x07064b50) {
      const z64off = Number(buf.readBigUInt64LE(loc + 8));
      if (buf.readUInt32LE(z64off) === 0x06064b50) {
        count = Number(buf.readBigUInt64LE(z64off + 32));
        cdOff = Number(buf.readBigUInt64LE(z64off + 48));
      }
    }
  }
  const names = [];
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commLen = buf.readUInt16LE(p + 32);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    if (!name.endsWith('/')) names.push(name);
    p += 46 + nameLen + extraLen + commLen;
  }
  return names;
}

// --- Что обязано быть в полном пакете ---
const REQUIRED_FILES = [
  'package.json',
  'server/index.js',
  'public/index.html',
  'public/app.js',
  'Start OpenTranslator.bat',
  'hooks/mv/ot_hook.js',
  'hooks/rgss/ot_hook.rb',
  'hooks/renpy/ot_hook.rpy',
  'hooks/nw/ot_hook.js',
  'runtime/rgss-launcher/ot_rgss_launcher.exe',
  'hooks/unity/bepinex/winhttp.dll',
  'hooks/unity/bepinex/winhttp_x86.dll',
  'hooks/unity/melonloader/winhttp.dll',
  'hooks/ue/ue4ss/dwmapi.dll'
];
// Каталоги, в которых должен быть хотя бы один файл
const REQUIRED_DIRS = [
  'runtime/mkxp-z/',
  'hooks/unity/melonloader/Mods/',
  'hooks/ue/ue4ss/ue4ss/'
];
// Чего в релизе быть не должно (данные пользователя, история, секреты)
const FORBIDDEN = [
  { re: /(^|\/)\.git\//, why: 'история git' },
  { re: /(^|\/)data\/config\.json$/, why: 'локальная конфигурация (ключи API)' },
  { re: /(^|\/)data\/trs\//, why: 'кэш переводов пользователя' },
  { re: /(^|\/)data\/cheats\//, why: 'история/снимки/пресеты пользователя' },
  { re: /(^|\/)data\/varloc\//, why: 'словарь локализации пользователя' },
  { re: /(^|\/)data\/backups\//, why: 'резервные копии сохранений' },
  { re: /(^|\/)\.env$/, why: 'секреты окружения' },
  { re: /\.otbak$/, why: 'резервная копия хука' },
  { re: /\.log$/, why: 'журнал' },
  { re: /(^|\/)node_modules\//, why: 'зависимости npm (проект без них)' },
  { re: /(^|\/)hooks\/unity\/refs\//, why: 'сборки Unity для разработки' },
  // 0.87 (аудит 01.01.2027): mkxp.json в runtime — рабочий конфиг, который launch.js
  // перезаписывает перед каждым запуском (gameFolder/rubyLoadpath пользователя).
  { re: /(^|\/)runtime\/mkxp-z\/mkxp\.json$/, why: 'рабочий конфиг mkxp-z (путь к игре пользователя)' },
  { re: /(^|\/)data\/hook-secret$/, why: 'секрет токена моста' }
];
// В data/ допустимы только шрифты и пустая библиотека ([] — стартовое состояние).
function dataRule(f) {
  if (!/(^|\/)data\//.test(f)) return null;
  if (/(^|\/)data\/fonts\//.test(f)) return null;
  if (/(^|\/)data\/library\.json$/.test(f)) return null;
  return 'данные пользователя в data/';
}

let files = [];
const isZip = /\.zip$/i.test(target);
if (isZip) {
  files = listZip(target);
} else {
  const st = fs.statSync(target);
  if (!st.isDirectory()) { console.error('Не папка и не zip: ' + target); process.exit(2); }
  files = listDir(target);
}
// Корень: если все файлы лежат под одной общей папкой (zip OpenTranslator/… или
// папка-обёртка), снимаем её; иначе целимся в сам target.
let root = ROOT_NAME;
if (!root && files.length) {
  const first = files[0].split('/')[0];
  const allUnder = files.every(f => f.indexOf(first + '/') === 0);
  const topFiles = files.some(f => f.indexOf('/') < 0);
  root = (allUnder && !topFiles) ? first : '';
}
function rel(f) {
  if (!root) return f;
  return f.indexOf(root + '/') === 0 ? f.slice(root.length + 1) : null;
}
const rels = (root ? files.map(rel).filter(Boolean) : files.slice());
const relSet = new Set(rels);

const missing = [];
for (const f of REQUIRED_FILES) if (!relSet.has(f)) missing.push(f);
for (const d of REQUIRED_DIRS) if (!rels.some(r => r.indexOf(d) === 0)) missing.push(d + '*');

const bad = [];
for (const f of rels) {
  let hit = dataRule(f);
  if (!hit) {
    for (const rule of FORBIDDEN) {
      if (rule.re.test(f)) { hit = rule.why; break; }
    }
  }
  if (hit) bad.push(f + ' — ' + hit);
}

// Версия из manifest.json пакета (если просили сверить)
let verInfo = '';
if (WANT_VER) {
  const mf = relSet.has('manifest.json') ? 'manifest.json' : (relSet.has('package.json') ? 'package.json' : '');
  if (!mf) missing.push('package.json/manifest.json');
  else {
    try {
      let txt = '';
      if (isZip) {
        // читаем небольшой файл из архива через zlib (stored/deflate)
        txt = readZipEntry(target, root ? root + '/' + mf : mf);
      } else {
        txt = fs.readFileSync(path.join(target, root ? root + '/' + mf : '', mf), 'utf8');
      }
      const v = (JSON.parse(txt).version || '');
      verInfo = mf + ' version=' + v;
      if (v !== WANT_VER) bad.push(mf + ': версия ' + v + ' ≠ ' + WANT_VER);
    } catch (e) {
      bad.push(mf + ': не читается: ' + (e && e.message || e));
    }
  }
}

// Чтение файла из zip (только для manifest/package.json — маленький файл)
function readZipEntry(file, wantName) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  const from = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= from; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP без EOCD');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOff = buf.readUInt32LE(eocd + 16);
  if (cdOff === 0xffffffff) {
    const loc = eocd - 20;
    if (loc >= 0 && buf.readUInt32LE(loc) === 0x07064b50) {
      const z64 = Number(buf.readBigUInt64LE(loc + 8));
      count = Number(buf.readBigUInt64LE(z64 + 32));
      cdOff = Number(buf.readBigUInt64LE(z64 + 48));
    }
  }
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    if (name === wantName) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const dataOff = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.slice(dataOff, dataOff + compSize);
      if (method === 0) return data.toString('utf8');
      if (method === 8) return zlib.inflateRawSync(data).toString('utf8');
      throw new Error('метод сжатия ' + method + ' не поддержан');
    }
    p += 46 + nameLen + extraLen + commLen;
  }
  throw new Error('в архиве нет ' + wantName);
}

console.log('Пакет: ' + target + (isZip ? ' (zip)' : ' (папка)'));
console.log('Корень: ' + (root || '(нет)') + '; файлов: ' + rels.length + (verInfo ? '; ' + verInfo : ''));
if (missing.length) {
  console.log('ОТСУТСТВУЕТ (' + missing.length + '):');
  for (const m of missing) console.log('  - ' + m);
} else {
  console.log('Обязательные компоненты: все на месте (' + REQUIRED_FILES.length + ' файлов, ' + REQUIRED_DIRS.length + ' каталогов)');
}
if (bad.length) {
  console.log('НЕ ДОЛЖНО БЫТЬ В РЕЛИЗЕ (' + bad.length + '):');
  for (const b of bad.slice(0, 40)) console.log('  - ' + b);
  if (bad.length > 40) console.log('  … ещё ' + (bad.length - 40));
}
const ok = !missing.length && !bad.length;
console.log(ok ? 'ИТОГ: пакет полный' : 'ИТОГ: пакет НЕполный/с лишними файлами');
process.exit(ok ? 0 : 1);
