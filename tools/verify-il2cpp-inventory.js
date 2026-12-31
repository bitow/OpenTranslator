'use strict';
// Прогон detectUnityIl2Cpp по реальному inventory (74 unity_il2cpp игры).
const fs = require('fs');
const path = require('path');
const { detectUnityIl2Cpp } = require('../server/unity-il2cpp');

// путь к inventory.json — аргументом, дефолт оставлен для этой машины
const invFile = process.argv[2] || 'C:/OpenTranslator/';
if (!fs.existsSync(invFile)) { console.error('verify-il2cpp-inventory: нет ' + invFile + ' (передай путь аргументом)'); process.exit(1); }
const inv = JSON.parse(fs.readFileSync(invFile, 'utf8'));
const games = (inv.games || inv).filter(g => g.engine === 'unity_il2cpp');
let det = 0, mono = 0, miss = 0;
const archCount = { x64: 0, x86: 0, other: 0 };
const layoutCount = { modern: 0, legacy: 0 };
const encCount = [];
for (const g of games) {
  const p = g.path.replace(/\\/g, '/');
  const exe = g.exes && g.exes[0] ? path.join(p, g.nested || '', g.exes[0]) : p;
  const info = detectUnityIl2Cpp(exe);
  if (info) {
    det++;
    layoutCount[info.metadataLayout] = (layoutCount[info.metadataLayout] || 0) + 1;
    if (info.arch === 'x64') archCount.x64++;
    else if (info.arch === 'x86') archCount.x86++;
    else archCount.other++;
    if (!info.metadataOk) encCount.push(g.name + ' (ver=' + info.metadataVersion + ')');
  } else {
    // Проверим, что это Mono-сборка.
    const { detectUnityMono } = require('../server/unity');
    if (detectUnityMono(exe)) mono++;
    else { miss++; console.log('MISS:', g.name, '|', exe); }
  }
}
console.log('total:', games.length, '| detected IL2CPP:', det, '| mono-mislabeled (covered by stage 18):', mono, '| missed:', miss);
console.log('layouts:', JSON.stringify(layoutCount), '| arch:', JSON.stringify(archCount));
console.log('encrypted metadata:', encCount.length ? encCount.join(', ') : 'нет');
