'use strict';
// ============================================================
// OpenTranslator — детект Unity IL2CPP-игр.
//
// Структура Unity IL2CPP-игры (проверено по inventory: 74 игры
// engine='unity_il2cpp'; 62 — настоящие IL2CPP (53 плоских + 7 с exe
// во вложенной подпапке + 2 упакованных The Enigma Protector), 12 —
// на самом деле Mono-сборки, их покрывает детект 
// (server/unity.js)):
//   <Exe>.exe
//   GameAssembly.dll                          <- нативный AOT-код (PE
//                                                machine x64/x86); у
//                                                упакованных сборок
//                                                вшита в exe (packed))
//   <Exe>_Data/
//     il2cpp_data/Metadata/global-metadata.dat <- метаданные (магия
//     il2cpp_data/Resources/*.dll-resources.dat  af1bb1fa, версия в
//                                                след. u32) — ГЛАВНЫЙ
//                                                маркер IL2CPP (у Mono
//                                                его нет)
//     boot.config, app.info
//   UnityPlayer.dll
//
// Отличие от Mono: игровые assemblies НЕ лежат в
// <Exe>_Data/Managed — весь managed-код скомпилирован в нативный
// GameAssembly.dll, а типы/методы описаны в global-metadata.dat.
// Папка Managed может присутствовать, но содержать не игровые dll, а
// плагины-переводчики (XUnity.AutoTranslator: 0Harmony.dll и т.п. —
// 5 игр inventory) или отсутствовать вовсе.
//
// Legacy-раскладка IL2CPP (старые Unity): 
//   <Exe>_Data/IL2CPP/Data/Managed/Metadata/global-metadata.dat
// В inventory не встретилась, но детект поддерживает обе.
//
// Исключение Mono: у Mono-сборок GameAssembly.dll нет — детект
// автоматически на них не срабатывает. Гибрид (GameAssembly.dll +
// il2cpp_data + Managed с чужими dll) — всё равно IL2CPP.
//
// Библиотека хранит полный путь к exe, поэтому детект всегда
// идёт от path.dirname(gameExe) — вложенные раскладки покрыты.
// ============================================================
const fs = require('fs');
const path = require('path');

// Магия global-metadata.dat (u32 LE = af 1b b1 fa). Если не совпала —
// metadata зашифрована (в inventory 1 игра): хук-стратегия (19b) должна
// будет её расшифровать (ключи Il2CppDumper/Cpp2IL).
const METADATA_MAGIC = 0xFAB11BAF;

// Прочитать PE machine из заголовка dll: 0x8664 = x64, 0x14c = x86.
// Нужно для выбора сборки загрузчика (MelonLoader x64/x86) в живом хуке.
// Читаем первые 64КБ — заголовок PE почти всегда ближе.
function readPeArch(dllPath) {
  try {
    const fd = fs.openSync(dllPath, 'r');
    try {
      const head = Buffer.alloc(65536);
      const n = fs.readSync(fd, head, 0, head.length, 0);
      if (n < 64 || head.readUInt16LE(0) !== 0x5A4D) return null; // нет 'MZ'
      const peOff = head.readUInt32LE(0x3C); // e_lfanew
      if (peOff + 6 > n) return null;
      if (head.toString('latin1', peOff, peOff + 4) !== 'PE\0\0') return null;
      const machine = head.readUInt16LE(peOff + 4);
      if (machine === 0x8664) return 'x64';
      if (machine === 0x14c) return 'x86';
      return 'unknown:' + machine.toString(16);
    } finally { fs.closeSync(fd); }
  } catch (e) { return null; }
}

// Прочитать magic+версию global-metadata.dat. Возвращает { ok, version }:
// ok = магия совпала (файл не зашифрован), version = версия metadata
// (u32 LE после магии; в inventory: 24/27/29/31/39).
function readMetadataInfo(metaPath) {
  try {
    const fd = fs.openSync(metaPath, 'r');
    try {
      const head = Buffer.alloc(8);
      const n = fs.readSync(fd, head, 0, 8, 0);
      if (n < 8 || head.readUInt32LE(0) !== METADATA_MAGIC) return { ok: false, version: null };
      return { ok: true, version: head.readUInt32LE(4) };
    } finally { fs.closeSync(fd); }
  } catch (e) { return { ok: false, version: null }; }
}

// Детект Unity IL2CPP-игры по полному пути к exe.
// Возвращает { gameRoot, dataDir, gameAssembly, metadataFile,
//   metadataLayout: 'modern'|'legacy', metadataOk, metadataVersion,
//   arch: 'x64'|'x86'|null, managedDir, packed } или null (не Unity IL2CPP).
//
// Маркер IL2CPP — сам IL2CPP-каталог с global-metadata.dat (у Mono-сборок
// его нет). GameAssembly.dll обычно лежит рядом с exe (архитектура из него),
// но у упакованных/защищённых сборок (The Enigma Protector — 2 игры
// inventory: Hypnotic Idol, My_wife_wants_to_be_an_NTR) assembly
// вшита в app.exe и файла нет — такие игры детектятся по каталогу
// (packed: true, gameAssembly: null, arch: null).
function detectUnityIl2Cpp(gameExe) {
  if (!gameExe || typeof gameExe !== 'string') return null;
  const gameRoot = path.dirname(gameExe);
  const exeBase = path.basename(gameExe, path.extname(gameExe));
  if (!exeBase) return null;

  let entries;
  try { entries = fs.readdirSync(gameRoot); } catch (e) { return null; }

  // GameAssembly.dll (может отсутствовать у упакованных сборок — см. выше).
  const gaName = entries.find(e => e.toLowerCase() === 'gameassembly.dll');
  const gameAssembly = gaName ? path.join(gameRoot, gaName) : null;

  // Кандидаты в <Exe>_Data: сначала по имени exe, иначе любое *_Data
  // в корне игры (переименованные сборки: launcher.exe + Game_Data) —
  // та же логика, что в detectUnityMono.
  const candidates = [];
  const direct = path.join(gameRoot, exeBase + '_Data');
  if (fs.existsSync(direct)) {
    candidates.push(direct);
  } else {
    for (const e of entries) {
      if (!/_Data$/i.test(e)) continue;
      try { if (fs.statSync(path.join(gameRoot, e)).isDirectory()) candidates.push(path.join(gameRoot, e)); } catch (e2) { /* нет доступа */ }
    }
  }

  // IL2CPP-каталог с global-metadata.dat (modern + legacy раскладки).
  for (const dataDir of candidates) {
    let dataEntries;
    try { dataEntries = fs.readdirSync(dataDir); } catch (e) { continue; }

    const layouts = [];
    // modern: <Exe>_Data/il2cpp_data/Metadata/global-metadata.dat
    const il2cppData = dataEntries.find(d => d.toLowerCase() === 'il2cpp_data');
    if (il2cppData) {
      const meta = path.join(dataDir, il2cppData, 'Metadata', 'global-metadata.dat');
      if (fs.existsSync(meta)) layouts.push({ layout: 'modern', metadataFile: meta });
    }
    // legacy: <Exe>_Data/IL2CPP/Data/Managed/Metadata/global-metadata.dat
    const il2cppOld = dataEntries.find(d => d.toLowerCase() === 'il2cpp');
    if (il2cppOld) {
      const meta = path.join(dataDir, il2cppOld, 'Data', 'Managed', 'Metadata', 'global-metadata.dat');
      if (fs.existsSync(meta)) layouts.push({ layout: 'legacy', metadataFile: meta });
    }

    for (const l of layouts) {
      const info = readMetadataInfo(l.metadataFile);
      const managedName = dataEntries.find(d => d.toLowerCase() === 'managed');
      return {
        gameRoot: gameRoot,
        dataDir: dataDir,
        gameAssembly: gameAssembly,
        metadataFile: l.metadataFile,
        metadataLayout: l.layout,
        metadataOk: info.ok,
        metadataVersion: info.version,
        arch: gameAssembly ? readPeArch(gameAssembly) : null,
        // Assembly вшита в exe (The Enigma Protector и т.п.) — файла нет.
        packed: !gameAssembly,
        // Managed-папка может содержать не игровые dll, а плагины-
        // переводчики (XUnity.AutoTranslator) — для отладки полезно.
        managedDir: managedName ? path.join(dataDir, managedName) : null
      };
    }
  }
  // IL2CPP-каталога с метаданными нет — не Unity IL2CPP (Mono-сборки
  // их не имеют, поэтому исключение Mono автоматическое).
  return null;
}

module.exports = { detectUnityIl2Cpp, readPeArch, readMetadataInfo, METADATA_MAGIC };
