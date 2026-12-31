// OpenTranslator RGSS launcher (OTRGSSLAUNCHER-OT)
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
class Program {
  static int Main(string[] args) {
    const string Marker = "OTRGSSLAUNCHER-OT";
    if (Environment.GetEnvironmentVariable("OT_LAUNCHER_MARKER") == Marker) return 0;
    try {
      string dir = AppDomain.CurrentDomain.BaseDirectory;
      string cfg = Path.Combine(dir, "_OtScripts\\ot_launch.txt");
      if (!File.Exists(cfg)) {
        string[] orig = Directory.GetFiles(dir, "*.otorig");
        if (orig.Length > 0) {
          ProcessStartInfo o = new ProcessStartInfo();
          o.FileName = orig[0]; o.WorkingDirectory = dir; o.UseShellExecute = false;
          Process.Start(o); return 0;
        }
        return 1;
      }
      string mkxp = "", cwd = dir, gameexe = "";
      foreach (string line in File.ReadAllLines(cfg, Encoding.UTF8)) {
        int i = line.IndexOf('=');
        if (i <= 0) continue;
        string k = line.Substring(0, i).Trim();
        string v = line.Substring(i + 1).Trim();
        if (k == "mkxp") mkxp = v; else if (k == "cwd") cwd = v; else if (k == "gameexe") gameexe = v;
      }
      if (mkxp == "" || !File.Exists(mkxp)) return 2;
      ProcessStartInfo psi = new ProcessStartInfo();
      psi.FileName = mkxp;
      psi.WorkingDirectory = cwd;
      psi.UseShellExecute = false;
      if (gameexe != "") psi.EnvironmentVariables["OT_GAME_EXE"] = gameexe;
      if (args.Length > 0) psi.Arguments = string.Join(" ", args);
      Process.Start(psi);
      return 0;
    } catch (Exception) { return 3; }
  }
}
