'use strict';
// ============================================================
// Сборка лаунчера RGSS (ot_rgss_launcher.exe) — .NET Framework csc.exe.
//
// Зачем: хук RGSS работает через mkxp-z, но при «прямом» запуске игры
// (ярлык/двойной клик по Game.exe) запускается родной RGSS Player —
// без mkxp-z и без хука. Лаунчер ставится ВМЕСТО Game.exe (оригинал
// переименовывается в Game.exe.otorig, см. launch.js installRgssLauncher)
// и читает _OtScripts/ot_launch.txt: mkxp=…, cwd=…, gameexe=….
// Запускает mkxp-z в каталоге игры, прокидывает OT_GAME_EXE и выходит.
// ============================================================
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'runtime', 'rgss-launcher');
const CS = path.join(OUT, 'ot_rgss_launcher.cs');
const EXE = path.join(OUT, 'ot_rgss_launcher.exe');

const SRC = [
  '// OpenTranslator RGSS launcher (OTRGSSLAUNCHER-OT)',
  'using System;',
  'using System.Diagnostics;',
  'using System.IO;',
  'using System.Text;',
  'class Program {',
  '  static int Main(string[] args) {',
  '    const string Marker = "OTRGSSLAUNCHER-OT";',
  '    if (Environment.GetEnvironmentVariable("OT_LAUNCHER_MARKER") == Marker) return 0;',
  '    try {',
  '      string dir = AppDomain.CurrentDomain.BaseDirectory;',
  '      string cfg = Path.Combine(dir, "_OtScripts\\\\ot_launch.txt");',
  '      if (!File.Exists(cfg)) {',
  '        string[] orig = Directory.GetFiles(dir, "*.otorig");',
  '        if (orig.Length > 0) {',
  '          ProcessStartInfo o = new ProcessStartInfo();',
  '          o.FileName = orig[0]; o.WorkingDirectory = dir; o.UseShellExecute = false;',
  '          Process.Start(o); return 0;',
  '        }',
  '        return 1;',
  '      }',
  '      string mkxp = "", cwd = dir, gameexe = "";',
  '      foreach (string line in File.ReadAllLines(cfg, Encoding.UTF8)) {',
  '        int i = line.IndexOf(\'=\');',
  '        if (i <= 0) continue;',
  '        string k = line.Substring(0, i).Trim();',
  '        string v = line.Substring(i + 1).Trim();',
  '        if (k == "mkxp") mkxp = v; else if (k == "cwd") cwd = v; else if (k == "gameexe") gameexe = v;',
  '      }',
  '      if (mkxp == "" || !File.Exists(mkxp)) return 2;',
  '      ProcessStartInfo psi = new ProcessStartInfo();',
  '      psi.FileName = mkxp;',
  '      psi.WorkingDirectory = cwd;',
  '      psi.UseShellExecute = false;',
  '      if (gameexe != "") psi.EnvironmentVariables["OT_GAME_EXE"] = gameexe;',
  '      if (args.Length > 0) psi.Arguments = string.Join(" ", args);',
  '      Process.Start(psi);',
  '      return 0;',
  '    } catch (Exception) { return 3; }',
  '  }',
  '}',
  ''
].join('\n');

function findCsc() {
  const cands = [
    'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',
    'C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe'
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return null;
}

function build() {
  const csc = findCsc();
  if (!csc) throw new Error('csc.exe .NET Framework 4 не найден');
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(CS, SRC, 'utf8');
  const r = spawnSync(csc, ['/nologo', '/optimize+', '/target:winexe', '/out:' + EXE, CS], { encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(EXE)) {
    throw new Error('csc: ' + (r.stdout || '') + (r.stderr || ''));
  }
  return EXE;
}

if (require.main === module) {
  try {
    const exe = build();
    console.log('Собран: ' + exe + ' (' + fs.statSync(exe).size + ' б)');
  } catch (e) {
    console.error('Ошибка сборки: ' + e.message);
    process.exit(1);
  }
}

module.exports = { build, EXE, CS };
