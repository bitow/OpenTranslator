#!/usr/bin/env node
'use strict';
// ============================================================
// OpenTranslator — сборка OtHook.dll для Unity IL2CPP-хука.
// Аналог tools/build-unity-hook.js (Mono/BepInEx), но для MelonLoader:
//   - Mod — .NET 6 dll (CoreCLR-хост IL2CPP-игр MelonLoader 0.7.5);
//   - компилятор: dotnet build (SDK 6.0.404 — global.json пинит
//     hooks/unity/il2cpp/global.json; rollForward — на случай 6.0.4xx);
//   - ссылки: vendored-рантайм hooks/unity/melonloader/MelonLoader/net6/
//     (MelonLoader.dll + 0Harmony.dll) — dll-артефакты в репозитории;
//   - выход: hooks/unity/melonloader/Mods/OtHook.dll (коммитится;
//     installIl2CppHook копирует его в <game>/Mods/ при запуске).
// Запуск: node tools/build-il2cpp-hook.js
// Zero npm deps: только child_process/fs/path.
// ============================================================
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PROJ_DIR = path.join(ROOT, 'hooks', 'unity', 'il2cpp');
const MODS_DIR = path.join(ROOT, 'hooks', 'unity', 'melonloader', 'Mods');
const OUT = path.join(MODS_DIR, 'OtHook.dll');

function fail(msg) { console.error('build-il2cpp-hook: ' + msg); process.exit(1); }

// dotnet должен быть в PATH (проверяем версию рантайма — нужен .NET 6).
const ver = spawnSync('dotnet', ['--version'], { encoding: 'utf8' });
if (ver.error || ver.status !== 0) fail('dotnet не найден в PATH (нужен .NET SDK 6+)');

fs.mkdirSync(MODS_DIR, { recursive: true });

// Сборка: cwd = каталог проекта — global.json там пинит SDK 6.0.404.
const build = spawnSync('dotnet', ['build', 'OtHook.csproj', '-c', 'Release', '--nologo', '-v', 'minimal'], {
  cwd: PROJ_DIR,
  encoding: 'utf8',
  env: Object.assign({}, process.env, { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' }),
});
if (build.error) fail('spawn dotnet: ' + build.error.message);
if (build.status !== 0) {
  console.error(String(build.stdout || '') + String(build.stderr || ''));
  fail('dotnet build завершился с кодом ' + build.status);
}

// Выход (AppendTargetFrameworkToOutputPath=false): bin/OtHook.dll.
const built = path.join(PROJ_DIR, 'bin', 'Release', 'OtHook.dll');
if (!fs.existsSync(built)) fail('артефакт не найден после сборки: ' + built);
fs.copyFileSync(built, OUT);

const size = fs.statSync(OUT).size;
console.log('OK: OtHook.dll собрана (' + size + ' bytes) -> ' + OUT);
