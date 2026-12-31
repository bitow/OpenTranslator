// ============================================================
// OpenTranslator — BepInEx-патчер «OtAutoPlay» (BepInEx/patchers/OtAutoPlay.dll).
//
// Отдаёт BepInEx-прелоадеру авто-клик «Play!» в окне «<Игра> Configuration»
// (Unity Display Resolution Dialog, PlayerSetting Enabled) — сам клик и
// Win32-логика в hooks/unity/AutoPlay.cs (общий с legacy-загрузчиком).
//
// Почему патчер, а не плагин: BepInEx зовёт Initialize() патчера в
// прелоадере, ДО окна; плагин к этому моменту ещё не загружен (Chainloader
// стартует из Application..cctor, до которого окно не пускает).
//
// Контракт патчера BepInEx 5 (AssemblyPatcher.ToPatcherPlugin):
//   public static IEnumerable<string> TargetDLLs     — что патчим (ничего)
//   public static void Patch(ref AssemblyDefinition)  — обязателен для отбора
//   public static void Initialize()                   — зовётся до патчинга
//
// Сборка: node tools/build-unity-patcher.js (csc.exe, C# 5, как OtHook.dll;
// бинарь коммитится в hooks/unity/bin/OtAutoPlay.dll).
// ============================================================
using System.Collections.Generic;
using Mono.Cecil;

namespace OpenTranslator
{
    public static class OtAutoPlayPatcher
    {
        public static IEnumerable<string> TargetDLLs
        {
            get { return new string[0]; }   // сами ничего не патчим
        }

        public static void Patch(ref AssemblyDefinition assembly) { }

        public static void Initialize()
        {
            try
            {
                AutoPlay.LogInfo = delegate(string msg)
                {
                    BepInEx.Logging.ManualLogSource l = new BepInEx.Logging.ManualLogSource("OtAutoPlay");
                    l.LogInfo(msg);
                };
                AutoPlay.Start();
            }
            catch { /* авто-клик — не критичная функция, игру ронять нельзя */ }
        }
    }
}
