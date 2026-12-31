'use strict';
// ============================================================
// OpenTranslator — детект Unity Mono-игр.
//
// Структура Unity Mono-игры (проверено по inventory: 216 игр
// engine='unity_mono'; 197 — exe в корне папки, 19 — exe во
// вложенной подпапке, например «TestGame/TestGame.exe»):
//   <Exe>.exe
//   <Exe>_Data/Managed/*.dll   <- главный маркер Mono-сборки
//   UnityPlayer.dll            <- движок Unity (опционально рядом)
//   MonoBleedingEdge/          <- Mono-рантайм (опционально)
//
// Отличие от IL2CPP: у IL2CPP игровые
// assemblies скомпилированы в нативный GameAssembly.dll (корень игры),
// метаданные — в <Exe>_Data/il2cpp_data/Metadata/global-metadata.dat
// (modern) или <Exe>_Data/IL2CPP/Data/Managed/Metadata/... (legacy),
// а папка Managed отсутствует или содержит только чужие dll (плагины
// XUnity.AutoTranslator и т.п.). Поэтому детект: Managed/*.dll
// присутствуют И НЕ (нет Assembly-CSharp.dll И нет MonoBleedingEdge
// И есть IL2CPP-каталог/GameAssembly.dll).
//
// Библиотека хранит полный путь к exe, поэтому детект всегда
// идёт от path.dirname(gameExe) — вложенные раскладки покрыты.
// ============================================================
const fs = require('fs');
const path = require('path');

// Детект Unity Mono-игры по полному пути к exe.
// Возвращает { gameRoot, dataDir, managedDir, mainAssembly, dllCount,
//   hasAssemblyCSharp, hasMonoBleedingEdge } или null (не Unity Mono).
function detectUnityMono(gameExe) {
  if (!gameExe || typeof gameExe !== 'string') return null;
  const gameRoot = path.dirname(gameExe);
  const exeBase = path.basename(gameExe, path.extname(gameExe));
  if (!exeBase) return null;

  // Кандидаты в <Exe>_Data: сначала по имени exe, иначе любое *_Data
  // в корне игры (переименованные сборки: launcher.exe + Game_Data).
  const candidates = [];
  const direct = path.join(gameRoot, exeBase + '_Data');
  if (fs.existsSync(direct)) {
    candidates.push(direct);
  } else {
    try {
      for (const e of fs.readdirSync(gameRoot)) {
        if (!/_Data$/i.test(e)) continue;
        try { if (fs.statSync(path.join(gameRoot, e)).isDirectory()) candidates.push(path.join(gameRoot, e)); } catch (e2) { /* нет доступа */ }
      }
    } catch (e) { return null; }
  }

  for (const dataDir of candidates) {
    const info = inspectDataDir(gameExe, gameRoot, dataDir);
    if (info) {
      // Архитектура exe игры (нужна для выбора прокси Doorstop:
      // x64-прокси не грузится в 32-битный процесс и наоборот).
      info.arch = peArch(gameExe);
      return info;
    }
  }
  return null;
}

// Архитектура PE-файла: 'x64' (0x8664), 'x86' (0x014c) или null
// (не PE / не читается / другая машина). Читает только заголовки:
// DOS e_lfanew по 0x3C + Machine в COFF-заголовке (offset 4 от PE).
function peArch(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const dos = Buffer.alloc(0x40);
    if (fs.readSync(fd, dos, 0, dos.length, 0) < dos.length) return null;
    if (dos.toString('latin1', 0, 2) !== 'MZ') return null;
    const peOff = dos.readUInt32LE(0x3c);
    const pe = Buffer.alloc(6);
    if (fs.readSync(fd, pe, 0, pe.length, peOff) < pe.length) return null;
    if (pe.toString('latin1', 0, 4) !== 'PE\0\0') return null;
    const machine = pe.readUInt16LE(4);
    if (machine === 0x8664) return 'x64';
    if (machine === 0x014c) return 'x86';
    return null;
  } catch (e) {
    return null;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { /* нет доступа */ } }
  }
}

// Проверка одного <...>_Data: есть ли Managed/*.dll и не IL2CPP ли это.
function inspectDataDir(gameExe, gameRoot, dataDir) {
  let dataEntries;
  try { dataEntries = fs.readdirSync(dataDir); } catch (e) { return null; }

  // Имя папки Managed может отличаться регистром — ищем без учёта регистра.
  const managedName = dataEntries.find(d => d.toLowerCase() === 'managed');
  if (!managedName) return null;
  const managedDir = path.join(dataDir, managedName);

  let dlls = [];
  try {
    dlls = fs.readdirSync(managedDir).filter(f => /\.dll$/i.test(f));
  } catch (e) { return null; }
  if (!dlls.length) return null; // Managed без dll — не Mono-сборка (или IL2CPP-заглушка)

  const lower = dlls.map(f => f.toLowerCase());
  const acsName = dlls.find(f => f.toLowerCase() === 'assembly-csharp.dll') || null;
  const hasAssemblyCSharp = !!acsName;
  const hasMonoBleedingEdge = fs.existsSync(path.join(gameRoot, 'MonoBleedingEdge'));
  // IL2CPP-маркеры: modern-раскладка <Exe>_Data/il2cpp_data (Unity 2019+)
  // и legacy <Exe>_Data/IL2CPP; главный маркер — GameAssembly.dll в корне
  // игры (у Mono-сборок его нет). Если он есть — это IL2CPP-игра (,
  // server/unity-il2cpp.js), Mono-хук на неё не ставим.
  const hasIl2cpp = dataEntries.some(d => {
    const l = d.toLowerCase();
    return l === 'il2cpp' || l === 'il2cpp_data';
  }) || fs.existsSync(path.join(gameRoot, 'GameAssembly.dll'));

  // IL2CPP-исключение: assemblies не в Managed, а в GameAssembly.dll +
  // global-metadata.dat. Если есть IL2CPP-каталог (или GameAssembly.dll),
  // нет Assembly-CSharp.dll и нет MonoBleedingEdge — это IL2CPP-игра
  //, не ставим на неё Mono-хук.
  if (!hasAssemblyCSharp && !hasMonoBleedingEdge && hasIl2cpp) return null;

  return {
    gameRoot: gameRoot,
    dataDir: dataDir,
    managedDir: managedDir,
    mainAssembly: hasAssemblyCSharp ? path.join(managedDir, acsName) : null,
    dllCount: dlls.length,
    hasAssemblyCSharp: hasAssemblyCSharp,
    hasMonoBleedingEdge: hasMonoBleedingEdge
  };
}

module.exports = { detectUnityMono };