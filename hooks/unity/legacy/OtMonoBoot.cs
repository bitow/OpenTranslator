// ============================================================
// OpenTranslator — legacy-загрузчик «OtMonoBoot» для очень старых
// Unity Mono-игр (Unity <= 5.2, <Exe>_Data/mainData).
//
// Зачем: BepInEx 5.4.x (и 5.4.0, и 5.3 — проверено) нативно падает в
// mono.dll на таких играх (mono_class_is_subclass_of(NULL)) — окно
// «Oops!» вместо игры, до плагина дело не доходит (TestGame
//, Unity 5.1.2; та же игра на Unity 5.3.8 с тем же BepInEx —
// работает). Рантайм игры при этом рабочий: UnityDoorstop + наш
// минимальный DLL исполняются, HarmonyX 2.9 из BepInEx/core патчит
// методы. Поэтому для таких игр вместо BepInEx-прелоадера ставится этот
// загрузчик (target_assembly = BepInEx\core\OtMonoBoot.dll):
//   • сам пишет hello на мост и маркеры (OtHookCore.OnLoaded);
//   • сам жмёт «Play!» в окне «<Игра> Configuration» (AutoPlay);
//   • сам патчит text через Harmony (OtHookCore.Tick в фоновом потоке:
//     Update-цикла у нас нет, т.к. плагин BepInEx не загружается).
//
// Точка входа Doorstop: Doorstop 3.x (winhttp BepInEx 5.4.0/5.3) ищет
// "*:Main", Doorstop 4.6 (наш winhttp.dll) — "Doorstop.Entrypoint:Start".
// Отдаём обе; Start() — тривиальный, с диагностикой в BepInEx/core/
// OtMonoBoot.log (если что-то не так — там текст ошибки; если путь к core
// не определился — <game>/OtMonoBoot_early.txt).
//
// Сборка: node tools/build-unity-legacy-loader.js (csc.exe, C# 5;
// OtHookCore.cs + AutoPlay.cs + legacy/OtMonoBoot.cs).
// ============================================================
using System;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;

namespace Doorstop
{
    public static class Entrypoint
    {
        public static void Main() { BootEntry(); }

        public static void Start() { BootEntry(); }

        private static bool _started;
        private static string _logPath;
        private static string _earlyPath;
        private static readonly object _logLock = new object();

        // Тривиальная точка входа: только диагностика + вызов Boot() в
        // try/catch (исключение/JIT-сбой видны в early-файле, а игра
        // продолжает старт).
        private static void BootEntry()
        {
            if (_started) return;
            _started = true;
            try
            {
                string core = Env("DOORSTOP_INVOKE_DLL_PATH");
                if (!string.IsNullOrEmpty(core))
                {
                    string d = Path.GetDirectoryName(core);
                    if (!string.IsNullOrEmpty(d)) _logPath = Path.Combine(d, "OtMonoBoot.log");
                }
            }
            catch { }
            // Диагностика старта — в тот же OtMonoBoot.log (BepInEx/core);
            // в корень игры пишем только если путь к core не определился.
            _earlyPath = _logPath;
            if (string.IsNullOrEmpty(_earlyPath))
            {
                try
                {
                    string game = Env("DOORSTOP_PROCESS_PATH");
                    if (!string.IsNullOrEmpty(game))
                    {
                        string d = Path.GetDirectoryName(game);
                        if (!string.IsNullOrEmpty(d)) _earlyPath = Path.Combine(d, "OtMonoBoot_early.txt");
                    }
                }
                catch { }
            }
            Early("start");
            try { Boot(); }
            catch (Exception e) { Early("Boot exception: " + e.ToString()); }
        }

        private static string Env(string name)
        {
            try { return Environment.GetEnvironmentVariable(name); }
            catch { return null; }
        }

        private static void Boot()
        {
            string coreDir = CoreDir();
            string gameRoot = GameRoot();
            Log("OtMonoBoot: start (core=" + coreDir + ", game=" + gameRoot + ")");

            // Резолвер сборок из BepInEx/core (0Harmony, MonoMod.*, Mono.Cecil):
            // OtHookCore.cs ссылается на HarmonyLib, а сборки лежат рядом с
            // OtMonoBoot.dll, а не в app base игры.
            AppDomain.CurrentDomain.AssemblyResolve += OnResolve;
            Early("resolver ok");

            // Авто-клик «Play!» в окне «<Игра> Configuration».
            OpenTranslator.AutoPlay.LogInfo = Log;
            OpenTranslator.AutoPlay.Start();
            Early("autoplay ok");

            // hello на мост + маркеры (главный поток, синхронно).
            OpenTranslator.OtHookCore.VersionString = Assembly.GetExecutingAssembly().GetName().Version.ToString();
            OpenTranslator.OtHookCore.HostLabel = "legacy loader";
            OpenTranslator.OtHookCore.MarkerDir = PluginsDir(gameRoot);
            OpenTranslator.OtHookCore.LogInfo = Log;
            OpenTranslator.OtHookCore.OnLoaded();
            Early("hello ok");

            // Harmony-патчи текста: фоновый тик 0.5 с (аналог Update плагина).
            Thread th = new Thread(TickLoop);
            th.IsBackground = true;
            th.Name = "OtMonoBootTick";
            th.Start();
            Early("thread ok");
        }

        private static void TickLoop()
        {
            try
            {
                // Тик не останавливается после патчинга: он же раз в ~2 с
                // опрашивает мост и пере-применяет живой масштаб шрифта.
                bool loggedDone = false;
                while (true)
                {
                    Thread.Sleep(500);
                    OpenTranslator.OtHookCore.Tick(0.5f);
                    if (!loggedDone && OpenTranslator.OtHookCore.PatchingDone)
                    {
                        loggedDone = true;
                        Log("OtMonoBoot: text hook done");
                    }
                }
            }
            catch (Exception e) { Log("OtMonoBoot: tick stopped: " + e.Message); }
        }

        // ---- пути ----

        // Каталог OtMonoBoot.dll (BepInEx/core). Doorstop кладёт полный путь
        // target_assembly в DOORSTOP_INVOKE_DLL_PATH (есть и в 3.x, и в 4.6).
        private static string CoreDir()
        {
            try
            {
                string p = Environment.GetEnvironmentVariable("DOORSTOP_INVOKE_DLL_PATH");
                if (!string.IsNullOrEmpty(p))
                {
                    string d = Path.GetDirectoryName(p);
                    if (!string.IsNullOrEmpty(d)) return d;
                }
            }
            catch { }
            try { return Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location); }
            catch { return "."; }
        }

        // Корень игры: каталог exe (DOORSTOP_PROCESS_PATH, фолбэк cwd).
        private static string GameRoot()
        {
            try
            {
                string p = Environment.GetEnvironmentVariable("DOORSTOP_PROCESS_PATH");
                if (!string.IsNullOrEmpty(p))
                {
                    string d = Path.GetDirectoryName(p);
                    if (!string.IsNullOrEmpty(d)) return d;
                }
            }
            catch { }
            try { return Environment.CurrentDirectory; }
            catch { return "."; }
        }

        private static string PluginsDir(string gameRoot)
        {
            try
            {
                string d = Path.Combine(Path.Combine(gameRoot, "BepInEx"), "plugins");
                if (!Directory.Exists(d)) Directory.CreateDirectory(d);
                return d;
            }
            catch { return gameRoot; }
        }

        // ---- резолвер сборок BepInEx/core ----
        private static Assembly OnResolve(object sender, ResolveEventArgs args)
        {
            try
            {
                string name = new AssemblyName(args.Name).Name;
                if (string.IsNullOrEmpty(name)) return null;
                string candidate = Path.Combine(CoreDir(), name + ".dll");
                if (File.Exists(candidate)) return Assembly.LoadFrom(candidate);
            }
            catch { }
            return null;
        }

        // ---- лог ----

        // Ранняя диагностика: <game>/OtMonoBoot_early.txt (пишется из
        // BootEntry до/после каждого шага; исключения — текстом).
        private static void Early(string msg)
        {
            try
            {
                if (string.IsNullOrEmpty(_earlyPath)) return;
                Monitor.Enter(_logLock);
                try
                {
                    File.AppendAllText(_earlyPath,
                        DateTime.Now.ToString("HH:mm:ss.fff") + " " + msg + "\r\n",
                        new UTF8Encoding(false));
                }
                finally { Monitor.Exit(_logLock); }
            }
            catch { }
        }

        // Рабочий лог: BepInEx/core/OtMonoBoot.log.
        private static void Log(string msg)
        {
            try
            {
                if (string.IsNullOrEmpty(_logPath)) return;
                Monitor.Enter(_logLock);
                try
                {
                    File.AppendAllText(_logPath,
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + " " + msg + "\r\n",
                        new UTF8Encoding(false));
                }
                finally { Monitor.Exit(_logLock); }
            }
            catch { /* лог не должен ломать загрузчик */ }
        }
    }
}
