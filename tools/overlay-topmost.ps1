# ============================================================
# OpenTranslator — : крепит окно оверлея «OpenTranslator Overlay»
# поверх всех окон (реальный always-on-top).
#
# Браузерный popup сам TOPMOST не гарантирует (см.
# hooks/overlay/README.md, вариант A), поэтому окно помечено
# document.title-маркером, а этот скрипт:
#   1. ищет окно с точным тайтлом 'OpenTranslator Overlay' (EnumWindows);
#   2. вызывает SetWindowPos(hwnd, HWND_TOPMOST, ..., SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);
#   3. повторяет каждые -IntervalSec секунд (окно могло потерять TOPMOST
#      после смены фокуса игрой) — по умолчанию бесконечно, -Once для одного прохода.
#
# Запуск:  powershell -ExecutionPolicy Bypass -File tools\overlay-topmost.ps1
#          (однократно: ... -Once)
# Ноль зависимостей: только .NET/Win32 через Add-Type.
# ============================================================
param(
  [switch]$Once,
  [int]$IntervalSec = 2
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;

public static class OtTopmost {
  [DllImport("user32.dll")]
  private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int count);

  [DllImport("user32.dll")]
  private static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter,
    int X, int Y, int cx, int cy, uint uFlags);

  private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  private const uint SWP_NOMOVE = 0x0002;
  private const uint SWP_NOSIZE = 0x0001;
  private const uint SWP_NOACTIVATE = 0x0010;

  // Возвращает список hwnd окон с данным точным тайтлом.
  public static List<IntPtr> FindWindows(string title) {
    var found = new List<IntPtr>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      var sb = new StringBuilder(512);
      GetWindowTextW(hWnd, sb, sb.Capacity);
      if (sb.ToString() == title) found.Add(hWnd);
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // Ставит окно поверх всех (не меняя позиция/размер и не забирая фокус).
  public static bool Pin(IntPtr hWnd) {
    return SetWindowPos(hWnd, HWND_TOPMOST, 0, 0, 0, 0,
      SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  }
}
'@

$title = 'OpenTranslator Overlay'   # точный document.title из public/overlay.html

if ($Once) {
  $wins = [OtTopmost]::FindWindows($title)
  if ($wins.Count -eq 0) {
    Write-Host ("Окно '" + $title + "' не найдено — открой оверлей в UI (кнопка «Оверлей»)." )
    exit 1
  }
  foreach ($w in $wins) { [OtTopmost]::Pin($w) | Out-Null }
  Write-Host ("Оверлей закреплён поверх всех окон: " + $wins.Count + " окн(о).")
  exit 0
}

Write-Host ("Креплю окно '" + $title + "' поверх всех каждые " + $IntervalSec + " с. Ctrl+C — стоп.")
while ($true) {
  try {
    $wins = [OtTopmost]::FindWindows($title)
    foreach ($w in $wins) { [OtTopmost]::Pin($w) | Out-Null }
  } catch {
    # окно могло закрыться между Enum и Pin — молчим, повторим в следующем тике
  }
  Start-Sleep -Seconds $IntervalSec
}