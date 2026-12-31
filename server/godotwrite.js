'use strict';
// ============================================================
// OpenTranslator — Godot: writer .pck v2.
//
// Собирает пакет формата PCK v2 (Godot 4.0–4.4; 4.5+ тоже читают v2)
// из дерева файлов. Формат сверен с исходниками Godot:
//   core/io/pck_packer.cpp (PCKPacker::pck_start/add_file/flush) и
//   core/io/file_access_pack.cpp (PackedSourcePCK::try_open_pack).
//
// Раскладка (little-endian):
//   Заголовок — 96 байт:
//     u32  magic 'GDPC' (0x43504447)
//     u32  версия формата пака (2)
//     3×u32 версия движка (major/minor/patch)
//     u32  flags (0 — без шифрования каталога, fileBase абсолютный)
//     u64  fileBase — абсолютная позиция начала данных
//     16×u32 reserved (64 байта нулей)
//   Каталог — сразу после заголовка:
//     u32 fileCount, затем записи:
//       u32 nameLen (ВКЛЮЧАЕТ zero-падинг до кратности 4)
//       имя utf8 (добито нулями до кратности 4)
//       u64 offset (относительно fileBase)
//       u64 size
//       16 байт md5 содержимого
//       u32 fileFlags (0)
//   Данные — по offset'ам из каталога (считаются от fileBase),
//   без сжатия; между файлами выравнивание (alignment).
//
// Почему fileBase = align(96 + dirSize): так делает PCKPacker.flush()
// (header_padding до alignment, затем позиция и есть file_base).
// Ридер (server/godot.js openPck и Godot) читает offset'ы относительно
// fileBase, поэтому выравнивание — лишь оптимизация, но повторяем оригинал.
//
// ВАЖНО про --main-pack: Godot (ProjectSettings::_setup) при непустом
// --main-pack грузит ТОЛЬКО этот пак (заменяя авто-поиск exe.pck) и требует
// project.godot/project.binary внутри него. Поэтому для шва A (overlay)
// patch.pck должен быть ПОЛНЫМ репаком оригинала с подменёнными файлами
// (см. repackPck), а не набором только изменённых файлов.
//
// Ноль зависимостей: только fs/path/crypto.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { openPck, parseHeader } = require('./godot');

const MAGIC = Buffer.from('GDPC', 'ascii');
const HEADER_LEN = 96; // GDPC(4)+ver(4)+engine(12)+flags(4)+fileBase(8)+reserved(64)

function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; }
function alignUp(n, a) { return a > 0 ? Math.ceil(n / a) * a : n; }
// Godot pck_packer.cpp _get_pad(4, len): паддинг имени до кратности 4.
function pad4(n) { return (4 - (n % 4)) % 4; }

// --- нормализация пути ------------------------------------------------------
// Godot хранит пути относительно res:// (без префикса), бэкслеши -> слеши.
function normEntryPath(p) {
  return String(p).replace(/^res:\/\//i, '').replace(/\\/g, '/');
}

// --- сборка каталога --------------------------------------------------------
// Возвращает { dir: Buffer, dirSize } по списанию файлов [{path,data,offset,fileFlags}].
// nameLen включает pad4 (как store_32(string_len + pad)).
// version>=2: запись заканчивается u32 fileFlags; version=1: без fileFlags.
// offset'ы пишутся как есть (относительные для v2; для v1 caller добавит базу).
function buildDirectory(files, version, rawNames) {
  const withFlags = (version == null) ? true : (version >= 2);
  const parts = [u32(files.length)]; // fileCount
  let size = 4;
  for (const f of files) {
    // Godot <= 4.3 (v1/v2) хранит имена записей каталога С префиксом res://
    // (проверено по реальным пакам — TestGame (v2) и queens_brothel (v1));
    // без префикса PackedData не найдёт res://project.binary и игра упадёт
    // с "Couldn't load project data at path".
    // Godot 4.4+ (v3/v4) пишет имена БЕЗ префикса (pck_packer.cpp: path
    // .simplify_path().trim_prefix("res://")) — повторяем как в оригинале.
    const raw = rawNames
      ? String(f.path).replace(/^res:\/\//i, '')
      : (f.path.startsWith('res://') ? f.path : 'res://' + f.path);
    const nb = Buffer.from(raw, 'utf8');
    const p = pad4(nb.length);
    const padded = Buffer.alloc(nb.length + p); // нули уже в аллоке
    nb.copy(padded, 0, 0, nb.length);
    parts.push(u32(padded.length)); // nameLen (с паддингом)
    parts.push(padded);             // имя + нулевое выравнивание
    parts.push(u64(f.offset));      // offset
    parts.push(u64(f.data.length)); // size
    parts.push(crypto.createHash('md5').update(f.data).digest()); // md5
    if (withFlags) parts.push(u32(f.fileFlags || 0));
    size += padded.length + 4 + 8 + 8 + 16 + (withFlags ? 4 : 0);
  }
  return { dir: Buffer.concat(parts), dirSize: size };
}

// --- main writer -------------------------------------------------------------
// entries: [{ path, data:Buffer, fileFlags? }] — полный набор файлов пака.
// opts: { engine:[maj,min,patch], version=2, flags=0, alignment=32 }.
// version=2 (Godot 4.0–4.4): заголовок 96 байт (+flags+fileBase), каталог
//   после заголовка, offset'ы ОТНОСИТЕЛЬНО fileBase (fileBase в заголовке).
// version=1 (Godot 3.x): заголовок 84 байта (без flags/fileBase), каталог
//   после заголовка, offset'ы АБСОЛЮТНЫЕ (запись = dataStart + rel).
// В обоих случаях тело данных лежит сразу за gap и начинается с dataStart.
// Возвращает Buffer — готовый .pck, читаемый openPck и Godot.
function buildPck(entries, opts) {
  opts = opts || {};
  const engine = (opts.engine && opts.engine.length === 3) ? opts.engine : [4, 0, 0];
  const version = (opts.version != null) ? opts.version : 2;
  const v34 = version >= 3; // Godot 4.4+: каталог в КОНЦЕ файла, заголовок 104 байта
  const flags = (opts.flags != null) ? opts.flags : (v34 ? 2 : 0); // v3+: PACK_REL_FILEBASE
  const alignment = (opts.alignment != null && opts.alignment > 0) ? opts.alignment : (v34 ? 16 : 32);
  const headerLen = v34 ? 104 : ((version >= 2) ? HEADER_LEN : 84); // v1: без flags/fileBase

  // Нормализуем и считаем ОТНОСИТЕЛЬНЫЕ offset'ы (от 0, с выравниванием
  // между файлами — как PCKPacker: ofs += size; ofs = align(ofs)).
  const files = entries.map(e => ({
    path: normEntryPath(e.path),
    data: Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data || ''),
    fileFlags: e.fileFlags || 0,
    rel: 0,
  }));
  let ofs = 0;
  for (const f of files) {
    f.rel = ofs;
    ofs += f.data.length;
    ofs = alignUp(ofs, alignment); // выравнивание следующего файла
  }

  // dirSize не зависит от значений offset'ов (поле фиксированно 8 байт),
  // поэтому считаем его первым проходом, затем dataStart, затем финальный
  // каталог с нужной базой offset'ов.
  // Тело данных: данные по относительным offset'ам (буфер стартует с dataStart).
  let bodySize = 0;
  for (const f of files) bodySize = Math.max(bodySize, f.rel + f.data.length);

  const probe = files.map(f => ({ path: f.path, data: f.data, fileFlags: f.fileFlags, offset: 0 }));
  const { dirSize } = buildDirectory(probe, version, v34);
  // v3/v4: заголовок 104 байта, каталог в КОНЦЕ файла (dirOffset в заголовке,
  // позиция от начала пака). v1/v2: каталог сразу после заголовка.
  const dataStart = v34 ? alignUp(headerLen, alignment) : alignUp(headerLen + dirSize, alignment);
  const dirOffset = v34 ? alignUp(dataStart + bodySize, alignment) : 0;
  // v2+: храним относительные offset'ы (база 0) + fileBase в заголовке.
  // v1: храним абсолютные (база dataStart), fileBase в заголовке нет.
  const offsetBase = (version >= 2) ? 0 : dataStart;
  const dirFiles = files.map(f => ({ path: f.path, data: f.data, fileFlags: f.fileFlags, offset: f.rel + offsetBase }));
  const { dir } = buildDirectory(dirFiles, version, v34);

  // Заголовок.
  const head = Buffer.alloc(headerLen);
  MAGIC.copy(head, 0);
  head.writeUInt32LE(version >>> 0, 4);
  head.writeUInt32LE(engine[0] >>> 0, 8);
  head.writeUInt32LE(engine[1] >>> 0, 12);
  head.writeUInt32LE(engine[2] >>> 0, 16);
  if (version >= 2) {
    head.writeUInt32LE(flags >>> 0, 20);
    head.writeBigUInt64LE(BigInt(dataStart), 24); // fileBase
  }
  if (v34) {
    head.writeBigUInt64LE(BigInt(dirOffset), 32); // dirOffset (абсолютный от начала пака)
    // reserved (40..104) уже нули.
  } else if (version >= 2) {
    // reserved (32..96) уже нули.
  }
  // v1: reserved (20..84) уже нули.

  const body = Buffer.alloc(bodySize);
  for (const f of files) f.data.copy(body, f.rel);

  if (v34) {
    // [заголовок 104][падинг до dataStart][данные][падинг до dirOffset][каталог]
    const gap1 = Buffer.alloc(dataStart - headerLen);
    const gap2 = Buffer.alloc(Math.max(0, dirOffset - dataStart - bodySize));
    return Buffer.concat([head, gap1, body, gap2, dir]);
  }
  // v1/v2: [заголовок][каталог][падинг до dataStart][данные]
  const gap = Buffer.alloc(dataStart - headerLen - dirSize);
  return Buffer.concat([head, dir, gap, body]);
}

// Обратная совместимость: buildPckV2 === buildPck (version=2 по умолчанию).
function buildPckV2(entries, opts) { return buildPck(entries, opts); }

// --- из дерева файлов --------------------------------------------------------
// Рекурсивно обходит dir, собирает все файлы (пути — относительно dir, posix).
// skips — массив имён/расшишений для пропуска (например, ['ot-tr']).
function collectTree(dir, skips) {
  const out = [];
  const skipSet = new Set((skips || []).map(s => String(s).toLowerCase()));
  (function walk(cur, rel) {
    let ents;
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (e.isDirectory()) {
        walk(path.join(cur, e.name), rel ? rel + '/' + e.name : e.name);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (skipSet.has(e.name.toLowerCase()) || skipSet.has(ext)) continue;
        const r = rel ? rel + '/' + e.name : e.name;
        out.push({ path: r, data: fs.readFileSync(path.join(cur, e.name)) });
      }
    }
  })(dir, '');
  return out;
}

// Собирает .pck v2 из каталога дерева и пишет в outPath. Возвращает путь.
function writePckFromTree(outPath, treeDir, opts) {
  const entries = collectTree(treeDir, opts && opts.skips);
  const buf = buildPckV2(entries, opts);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
  return outPath;
}

// Собирает .pck v2 из массива [{path,data}] и пишет в outPath. Возвращает путь.
function writePck(outPath, entries, opts) {
  const buf = buildPckV2(entries, opts);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
  return outPath;
}

// --- полный репак с overlay (шов A) -----------------------------------------
// Читает оригинальный пак (путь или Buffer), берёт ВСЕ его записи (кроме
// removed), подменяет/добавляет файлы из overrides ({pathlower: Buffer}),
// пересобирает полный v2-пак. engine/version копируются из оригинала
// (иначе Godot отвергнет пак: engine должен быть <= версии движка игры).
// Это то, что даёт --main-pack: игра грузит patch.pck вместо своего .pck.
function repackPck(originalSrc, overrides, opts) {
  const buf = typeof originalSrc === 'string' ? fs.readFileSync(originalSrc) : originalSrc;
  const hdr = parseHeader(buf, 0);
  const pk = openPck(buf);
  const o = Object.assign({
    engine: hdr.engine,   // [maj,min,patch] из оригинала
    version: hdr.version, // версия формата оригинала (v3/v4 — каталог в конце)
    flags: hdr.version >= 3 ? 2 : 0, // v3+: PACK_REL_FILEBASE (как pck_packer 4.4+)
    alignment: hdr.version >= 3 ? 16 : undefined, // v3/v4: как в оригинале (16)
  }, opts || {});

  const entries = [];
  const seen = new Set();
  for (const e of pk.entries) {
    if (e.removed) continue; // удалённые записи (offset=0) не переносим
    const key = e.path.toLowerCase();
    let data;
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) {
      data = overrides[key]; // подмена (переведённый файл)
    } else {
      data = pk.read(e.path);
    }
    if (data == null) continue;
    // fileFlags сохраняем (шифрованные файлы должны остаться шифрованными,
    // иначе игра не сможет их прочитать); у override-файлов флагов нет (0).
    entries.push({ path: e.path, data, fileFlags: e.fileFlags || 0 });
    seen.add(key);
  }
  // Новые файлы из overrides, которых нет в оригинале.
  if (overrides) {
    for (const k of Object.keys(overrides)) {
      if (!seen.has(k.toLowerCase())) entries.push({ path: k, data: overrides[k] });
    }
  }
  return buildPckV2(entries, o);
}

// --- in-place шов (бинар без --main-pack: disable_path_overrides) ------------
// Подменяем СОДЕРЖИМОЕ оригинального пака игры (полный репак с overlay внутри),
// оригинал сохраняем рядом как <pck>.otbak. Godot грузит exe.pck сам — аргументы
// не нужны, путь/имя файла не меняются. Откат: restorePckInPlace (или вручную
// переименовать .otbak обратно). Повторный вызов идемпотентен: базой всегда
// служит .otbak (оригинал), а не уже пропатченный пак.
function inplaceBackupPath(pckPath) { return pckPath + '.otbak'; }

function patchPckInPlace(pckPath, overrides, opts) {
  const otbak = inplaceBackupPath(pckPath);
  const cur = fs.readFileSync(pckPath);
  const base = fs.existsSync(otbak) ? fs.readFileSync(otbak) : cur;
  // бэкап ДО записи: оригинал не теряем ни при каком сбое
  if (!fs.existsSync(otbak)) fs.writeFileSync(otbak, base);
  const hdr = parseHeader(base, 0);
  const patched = repackPck(base, overrides, Object.assign({
    version: hdr.version, engine: hdr.engine,
  }, opts || {}));
  // атомарная замена: tmp + rename (на Windows rename поверх существующего
  // файла проходит, если пак не открыт игрой; иначе EBUSY — отдаём наверх)
  const tmp = pckPath + '.ottmp';
  fs.writeFileSync(tmp, patched);
  try {
    fs.renameSync(tmp, pckPath);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
    throw e;
  }
  return { pck: pckPath, backup: otbak, bytes: patched.length, version: hdr.version };
}

// Откат in-place шва: вернуть оригинальный пак из .otbak.
function restorePckInPlace(pckPath) {
  const otbak = inplaceBackupPath(pckPath);
  if (!fs.existsSync(otbak)) return false;
  const tmp = pckPath + '.otrestore';
  fs.copyFileSync(otbak, tmp);
  fs.renameSync(tmp, pckPath);
  try { fs.unlinkSync(otbak); } catch (e) { /* noop */ }
  return true;
}

module.exports = {
  buildPck,
  buildPckV2,
  buildDirectory,
  collectTree,
  writePckFromTree,
  writePck,
  repackPck,
  patchPckInPlace,
  restorePckInPlace,
  inplaceBackupPath,
  normEntryPath,
  MAGIC,
  HEADER_LEN,
};