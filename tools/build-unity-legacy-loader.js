#!/usr/bin/env node
'use strict';
// ============================================================
// OpenTranslator — сборка legacy-загрузчика OtMonoBoot.dll из
// hooks/unity/legacy/OtMonoBoot.cs + OtHookCore.cs + AutoPlay.cs.
// Нужен для очень старых Unity Mono-игр (<= 5.2, <Exe>_Data/mainData):
// BepInEx-прелоадер на них падает в mono.dll, поэтому вместо него
// Doorstop запускает этот минимальный DLL (тот же OtHookCore, что у
// плагина OtHook, + авто-клик «Play!»).
// Компилятор — csc.exe .NET Framework 4 (C# 5). Ссылки: только
// BepInEx/core/0Harmony.dll (HarmonyLib); MonoMod.* резолвятся в рантайме
// из BepInEx/core (см. OtMonoBoot.cs).
// Выход: hooks/unity/bin/OtMonoBoot.dll (коммитится).
// Запуск: node tools/build-unity-legacy-loader.js
// ============================================================
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HOOKS = path.join(ROOT, 'hooks', 'unity');
const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';

function fail(msg) { console.error('build-unity-legacy-loader: ' + msg); process.exit(1); }
if (!fs.existsSync(CSC)) fail('csc.exe не найден: ' + CSC);

const sources = [
  path.join(HOOKS, 'OtHookCore.cs'),
  path.join(HOOKS, 'AutoPlay.cs'),
  path.join(HOOKS, 'legacy', 'OtMonoBoot.cs'),
];
for (const s of sources) {
  if (!fs.existsSync(s)) fail('нет исходника: ' + s);
}
const refs = [
  path.join(HOOKS, 'bepinex', 'core', '0Harmony.dll'),
];
for (const r of refs) {
  if (!fs.existsSync(r)) fail('ссылка не найдена: ' + r + ' (нужно дерево hooks/unity/bepinex/core/)');
}

const out = path.join(HOOKS, 'bin', 'OtMonoBoot.dll');
fs.mkdirSync(path.dirname(out), { recursive: true });

const args = ['/nologo', '/target:library', '/out:' + out]
  .concat(refs.map(r => '/reference:' + r))
  .concat(sources);

const r = spawnSync(CSC, args, { encoding: 'utf8' });
if (r.error) fail('spawn csc: ' + r.error.message);
if (r.status !== 0) {
  console.error(String(r.stdout || '') + String(r.stderr || ''));
  fail('csc завершился с кодом ' + r.status);
}
const size = fs.statSync(out).size;
console.log('OK: OtMonoBoot.dll собрана (' + size + ' bytes) -> ' + out);
