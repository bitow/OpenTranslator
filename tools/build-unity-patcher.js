#!/usr/bin/env node
'use strict';
// ============================================================
// OpenTranslator — сборка BepInEx-патчера OtAutoPlay.dll из
// hooks/unity/patcher/OtAutoPlay.cs (авто-клик «Play!» в окне
// «<Игра> Configuration» — Unity Display Resolution Dialog).
// Компилятор и ссылки — как у tools/build-unity-hook.js:
// csc.exe из .NET Framework 4 + BepInEx-core (BepInEx.dll, Mono.Cecil.dll).
// Выход: hooks/unity/bin/OtAutoPlay.dll (коммитится).
// Запуск: node tools/build-unity-patcher.js
// ============================================================
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HOOKS = path.join(ROOT, 'hooks', 'unity');
const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';

function fail(msg) { console.error('build-unity-patcher: ' + msg); process.exit(1); }
if (!fs.existsSync(CSC)) fail('csc.exe не найден: ' + CSC);

const src = path.join(HOOKS, 'patcher', 'OtAutoPlay.cs');
if (!fs.existsSync(src)) fail('нет исходника: ' + src);
const out = path.join(HOOKS, 'bin', 'OtAutoPlay.dll');
fs.mkdirSync(path.dirname(out), { recursive: true });

// BepInEx.dll — для ManualLogSource (строка в LogOutput.log);
// Mono.Cecil.dll — тип в сигнатуре Patch(ref AssemblyDefinition).
const refs = [
  path.join(HOOKS, 'bepinex', 'core', 'BepInEx.dll'),
  path.join(HOOKS, 'bepinex', 'core', 'Mono.Cecil.dll'),
];
for (const r of refs) {
  if (!fs.existsSync(r)) fail('ссылка не найдена: ' + r + ' (нужно дерево hooks/unity/bepinex/core/)');
}

const args = ['/nologo', '/target:library', '/out:' + out]
  .concat(refs.map(r => '/reference:' + r))
  .concat([path.join(HOOKS, 'AutoPlay.cs'), src]);

const r = spawnSync(CSC, args, { encoding: 'utf8' });
if (r.error) fail('spawn csc: ' + r.error.message);
if (r.status !== 0) {
  console.error(String(r.stdout || '') + String(r.stderr || ''));
  fail('csc завершился с кодом ' + r.status);
}
const size = fs.statSync(out).size;
console.log('OK: OtAutoPlay.dll собрана (' + size + ' bytes) -> ' + out);
