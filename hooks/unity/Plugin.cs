// ============================================================
// OpenTranslator — плагин-переводчик для Unity Mono-игр (BepInEx 5.4.x).
// Тонкая обёртка: вся логика хука — в OtHookCore.cs (общая с legacy-
// загрузчиком OtMonoBoot, см. hooks/unity/legacy/OtMonoBoot.cs).
//
// Сборка: tools/build-unity-hook.js (csc.exe, C# 5; исходники
// OtHookCore.cs + Plugin.cs), ссылки: BepInEx/core/BepInEx.dll +
// 0Harmony.dll + UnityEngine-фасады (refs/).
//
// Механика (BepInEx 5.4.x / UnityDoorstop 4.x):
//   1. Прокси winhttp.dll (корень игры) поднимает Mono до кода игры и
//      выполняет target_assembly (BepInEx\core\BepInEx.Preloader.dll).
//   2. BepInEx грузит плагины из BepInEx/plugins/*.dll — этот класс
//      ([BepInPlugin] + BaseUnityPlugin.Awake).
//   3. Awake: OtHookCore.OnLoaded() — строка-маркер в лог
//      (BepInEx/LogOutput.log), файл-маркер ot_hook_ok.json рядом с dll и
//      hello на мост (сервер пишет <game>/ot_hook_ok.json).
//   4. Update: OtHookCore.Tick() — Harmony-патчи TMPro/UGUI text
//      (только главный поток: BepInEx стартует плагины из
//      UnityEngine.Application..cctor, фоновые потоки на старте давали
//      случайные нативные краши; Update не зовётся, пока окно игры не в
//      фокусе при runInBackground=false, поэтому hello/маркер не зависят
//      от Update).
//   5. Шрифт/размер — в OtHookCore (переиспользуется legacy-загрузчиком):
//      OT_FONT_SCALE (50..200%, env ставит server/index.js; 100 — не
//      вмешиваемся) масштабирует fontSize у TMPro.TMP_Text и UI.Text
//      (патчи сеттера/геттера); OT_FONT_FILE (или OtFont.ttf рядом с dll)
//      — подмена font у TMP_Text через TMP_FontAsset.CreateFontAsset(path).
// ============================================================
using System.IO;
using System.Reflection;
using BepInEx;

namespace OpenTranslator
{
    [BepInPlugin("ru.opentranslator.unityhook", "OpenTranslator Hook", "0.2.0")]
    public class OtHookPlugin : BaseUnityPlugin
    {
        private void Awake()
        {
            try
            {
                OtHookCore.VersionString = Version();
                OtHookCore.HostLabel = "BepInEx plugin";
                OtHookCore.MarkerDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                OtHookCore.LogInfo = delegate(string msg) { Logger.LogInfo(msg); };
                OtHookCore.OnLoaded();
            }
            catch { /* хук не должен ронять игру */ }
        }

        private void Update()
        {
            try
            {
                OtHookCore.Tick(UnityEngine.Time.unscaledDeltaTime);
            }
            catch { /* перехват не должен ронять игру */ }
        }

        private static string Version()
        {
            try { return Assembly.GetExecutingAssembly().GetName().Version.ToString(); }
            catch { return "0.0.0"; }
        }
    }
}
