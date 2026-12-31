#!/usr/bin/env node
'use strict';
// ============================================================
// OpenTranslator — сборка OtHook.dll (OtHookCore.cs + Plugin.cs).
// Компилятор: csc.exe из .NET Framework 4 (системный, zero npm deps).
// Ссылки: BepInEx 5.4.23.6 core (hooks/unity/bepinex/core/) — runtime
// кладётся в игру как внешний (LGPL), не линкуется проприетарно;
// UnityEngine-фасад + CoreModule (hooks/unity/refs/) — для базовой
// цепочки BaseUnityPlugin -> MonoBehaviour при компиляции.
// Выход: hooks/unity/bin/OtHook.dll (коммитится — dll-артефакт).
// Запуск: node tools/build-unity-hook.js
// ============================================================
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const HOOKS = path.join(ROOT, 'hooks', 'unity');
const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';

function fail(msg) { console.error('build-unity-hook: ' + msg); process.exit(1); }
if (!fs.existsSync(CSC)) fail('csc.exe не найден: ' + CSC +
  '\n(нужен .NET Framework 4 — стандартно в C:\\Windows\\Microsoft.NET\\Framework64)');

const out = path.join(HOOKS, 'bin', 'OtHook.dll');
fs.mkdirSync(path.dirname(out), { recursive: true });

// Ссылки компиляции (все должны существовать — BepInEx-дерево в репозитории).
const refs = [
  path.join(HOOKS, 'bepinex', 'core', 'BepInEx.dll'),
  path.join(HOOKS, 'bepinex', 'core', '0Harmony.dll'),
  path.join(HOOKS, 'refs', 'UnityEngine.dll'),
  path.join(HOOKS, 'refs', 'UnityEngine.CoreModule.dll'),
  // Unity 2022.3 CoreModule ссылается на netstandard 2.1 — без него CS0012.
  path.join(HOOKS, 'refs', 'netstandard.dll'),
];
for (const r of refs) {
  if (!fs.existsSync(r)) fail('ссылка не найдена: ' + r +
    '\n(скачай BepInEx 5.4.23.6 -> hooks/unity/bepinex/, UnityEngine -> hooks/unity/refs/)');
}

const args = ['/nologo', '/target:library', '/out:' + out]
  .concat(refs.map(r => '/reference:' + r))
  .concat([path.join(HOOKS, 'OtHookCore.cs'), path.join(HOOKS, 'Plugin.cs')]);

const r = spawnSync(CSC, args, { encoding: 'utf8' });
if (r.error) fail('spawn csc: ' + r.error.message);
if (r.status !== 0) {
  console.error(String(r.stdout || '') + String(r.stderr || ''));
  fail('csc завершился с кодом ' + r.status);
}
const size = fs.statSync(out).size;
console.log('OK: OtHook.dll собрана (' + size + ' bytes) -> ' + out);