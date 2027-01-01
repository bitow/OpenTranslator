// ============================================================
// OpenTranslator — плагин-переводчик для Unity IL2CPP-игр (MelonLoader 0.7.5).
// : живой хук (компилируется в <game>/Mods/OtHook.dll).
//
// Сборка: tools/build-il2cpp-hook.js (dotnet build; global.json пинит
// SDK 6.0.404 — Mod это .NET 6 dll для CoreCLR-хоста MelonLoader).
// Ссылки: hooks/unity/melonloader/MelonLoader/net6/MelonLoader.dll +
// 0Harmony.dll (vendored-рантайм: MelonLoader Apache-2.0, Il2CppInterop
// LGPLv3 — как BepInEx в : внешний рантайм, наш мод отдельной
// assembly). Стратегия — hooks/unity/IL2CPP-README.md.
//
// Механика (MelonLoader IL2CPP / Il2CppInterop / CoreCLR .NET 6):
//   1. Прокси winhttp.dll (корень игры; UnityPlayer.dll импортирует
//      WINHTTP.dll/VERSION.dll — DLL search order: каталог игры первый)
//      поднимает MelonLoader до кода игры.
//   2. Il2CppAssemblyGenerator (Cpp2IL + Il2CppInterop) дампит
//      GameAssembly.dll + global-metadata.dat в managed-assemblies
//      (MelonLoader/Il2CppAssemblies/, кэш по SHA512 GameAssembly).
//   3. CoreCLR .NET 6-домен хостит моды; загрузчик вызывает
//      Il2CppInteropRuntime.AddHarmonySupport() — Harmony-патчи
//      превращаются в нативные детуры il2cpp-методов
//      (Il2CppDetourMethodPatcher: MethodPointer -> trampoline).
//   4. Наш мод: OnInitializeMelon — строка-маркер в лог
//      (MelonLoader/Logs/last.log) + hello на мост (сервер пишет
//      ot_hook_ok.json в папку игры — контракт hooks/README.md).
//   5. Harmony-патчи (поток-повтор, т.к. игровые сборки грузятся
//      позже плагина): TMPro.TMP_Text.text и UnityEngine.UI.Text.text —
//      префикс сеттера (лог + мост-вызов + ре-сет переводом) и постфикс
//      геттера (подмена из кэша). Типы резолвятся в рантайме через
//      AccessTools.TypeByName — compile-time ссылки на игровые
//      assemblies не нужны (они генерируются при первом запуске).
//   5b. Шрифт: OT_FONT_SCALE (проценты 50..200 из env; 100 — не вмешиваемся)
//      — патчи сеттера/геттера fontSize у TMPro.TMP_Text (float) и
//      UnityEngine.UI.Text (int): масштабирование как у text — ре-сет
//      масштабированного значения через сеттер (byref-подмена аргумента в
//      detour ненадёжна), карта «инстанс -> исходный размер» (слабые
//      ссылки WeakReference — без утечки; геттер отдаёт оригинал) +
//      страховка в сеттере text для prefab-текстов (fontSize из
//      сериализованных данных, сеттер fontSize не зовётся). Патчи fontSize
//      вешаются всегда (при 100% лишь запоминают оригинал), чтобы живая
//      смена масштаба подхватывала уже созданные тексты. Живая смена:
//      фоновый поток раз в ~2 с делает GET {OT_BRIDGE}/api/game/font?
//      gameExe=<exe>; при изменении fontScale главный поток (OnUpdate)
//      обновляет static scale и пере-применяет fontSize = orig * newScale.
//      Подмена шрифта из TTF (TMP_FontAsset.CreateFontAsset через il2cpp) в
//      IL2CPP-хуке НЕ делается: создание FontAsset/SDF-атласа из файла
//      нативно небезопасно — шрифт остаётся игровым (честное ограничение;
//      масштаб работает).
//   6. Мост: POST {OT_BRIDGE}/api/game/translate {text, gameExe} ->
//      {translated, cached} (env ставит launch.js; фолбэк — 37883).
//      Краткий Dictionary-кэш в рамках запуска (постоянный кэш — на мосту,
//      data/trs/<sha1(exe)>.json).
//
// Отличия от Mono-плагина:
//   - префикс сеттера НЕ полагается на byref-подмену аргумента value:
//     в detour-контексте (DMD-копия метода) это ненадёжно — вместо
//     этого ре-сет переведённого значения через сеттер типа
//     (reflection Invoke) + пропуск оригинального set (return false).
//     Образец — XUnity.AutoTranslator (Hook_TextChanged + ре-сет).
//   - постфикс геттера подменяет __result из кэша (читатели из
//     managed-кода; нативный рендер читает поле напрямую — его
//     подменяет ре-сет из префикса).
//   - логгер — MelonLogger (не BepInEx ManualLogSource); Harmony —
//     HarmonyInstance мода (автосоздание MelonBase).
// ============================================================
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Threading;
using HarmonyLib;
using MelonLoader;

// WebRequest/HttpWebRequest устарел в .NET 6 (SYSLIB0014) — осознанно:
// синхронный POST без зависимостей (HttpClient тянул бы асинхронщину/параллелизм).
#pragma warning disable SYSLIB0014

[assembly: MelonInfo(typeof(OpenTranslator.OtHook), "OpenTranslator Hook", "0.90", "OpenTranslator", null)]
[assembly: MelonGame(null, null)]

namespace OpenTranslator
{
    public class OtHook : MelonMod
    {
        // Адрес моста по умолчанию (порт оригинального Ot).
        private const string DefaultBridge = "http://127.0.0.1:37883";

        // Краткий кэш «оригинал -> перевод» (постоянный кэш — на мосту).
        private static readonly Dictionary<string, string> _cache = new Dictionary<string, string>();
        private static readonly object _cacheLock = new object();
        // 0.90: кэп кэша (FIFO), фоновая очередь перевода, негативный TTL 5 с.
        private const int CacheMax = 5000;
        private const string HookProtocolVersion = "0.90";
        private const int TrTimeoutMs = 2000;
        private const double FailTtlSec = 5.0;
        private static readonly List<string> _cacheOrder = new List<string>();
        private static readonly List<string> _trQueue = new List<string>();
        private static readonly HashSet<string> _trInflight = new HashSet<string>();
        private static readonly Dictionary<string, DateTime> _failUntil = new Dictionary<string, DateTime>();
        private static Thread _trWorker;
        private sealed class PendingText
        {
            public WeakReference Target;
            public string Original;
        }
        private static readonly List<PendingText> _pendingTexts = new List<PendingText>();
        private static readonly List<string> _readyTexts = new List<string>();
        // 0.90: bridge/hookToken из ot_hook_config.json (как MV/NW/Unity Mono).
        private static string _cfgBridge = "";
        private static string _cfgToken = "";
        private static bool _cfgLoaded;

        // Типы-цели перехвата текста (имена для AccessTools.TypeByName).
        private static readonly string[] _textTypes = new string[]
        {
            "TMPro.TMP_Text",        // TextMeshPro (основной путь VN)
            "UnityEngine.UI.Text",   // UGUI Text (legacy-сборки)
        };

        // IL2CPP: тип -> имя сгенерированной assembly (MelonLoader/Il2CppAssemblies/).
        // Игровые assemblies могут не быть загружены в домен (support-module
        // грузит их try/catch-молча) — форсируем загрузку по имени: резолвер
        // MelonLoader ищет в Il2CppAssemblies (AddSearchDirectory).
        private static readonly Dictionary<string, string> _typeAssemblies = new Dictionary<string, string>
        {
            { "TMPro.TMP_Text", "Unity.TextMeshPro" },
            { "UnityEngine.UI.Text", "UnityEngine.UI" },
        };

        // Уже пропатченные типы (имя -> сеттер "text" для ре-сета).
        private static readonly HashSet<string> _patched = new HashSet<string>();
        private static readonly Dictionary<string, MethodInfo> _setters = new Dictionary<string, MethodInfo>();
        private static readonly object _settersLock = new object();

        // Защита ре-entrance ре-сета (thread-local: текст ставится в потоке игры).
        [ThreadStatic]
        private static bool _reentering;

        // Harmony-инстанс (статический — для статических префиксов/постфиксов).
        // Инициализируется из HarmonyInstance мода в OnInitializeMelon.
        private static HarmonyLib.Harmony _harmony;

        // Счётчик мост-вызовов (периодический лог).
        private static int _translateCount;

        // Масштаб шрифта из env OT_FONT_SCALE (проценты 50..200; 1.0 — не
        // вмешиваемся). Читается в OnInitializeMelon (env наследуется от
        // launch.js, как OT_BRIDGE/OT_GAME_EXE); дальше обновляется живым
        // опросом моста (volatile — читается из перехватчиков/главного потока).
        private static volatile float _fontScale = 1f;
        // Ожидающий применения масштаб из фонового поллера (0 = нет);
        // применяется в OnUpdate на главном потоке (UnityEngine-объекты
        // трогаем только там).
        private static volatile int _pendingFontScalePct;

        // Сеттеры fontSize по типам (имя -> метод) для ре-сета
        // масштабированного значения (byref-подмена аргумента в IL2CPP-
        // detour ненадёжна — тот же приём, что и с text).
        private static readonly Dictionary<string, MethodInfo> _fontSizeSetters = new Dictionary<string, MethodInfo>();
        private static readonly object _fontSizeSettersLock = new object();

        // Защита ре-entrance ре-сета fontSize (thread-local).
        [ThreadStatic]
        private static bool _reenteringFontSize;

        // Диагностика шрифта для <Mods>/ot_hook_font.json (лог MelonLoader
        // может буферизоваться; маркер пишется сразу).
        private static readonly object _fontMarkerLock = new object();
        private static string _fontMarkerPatches = "";
        // Счётчик срабатываний prefix'ов fontSize (доказательство, что патч
        // реально ловит сеттеры в игре; пишется в ot_hook_font.json).
        private static int _fontScaleHits;
        // Последний пример масштабирования (оригинал -> масштаб) для маркера.
        private static string _fontMarkerLast = "";

        // Оригинальный (немасштабированный) fontSize по инстансу текста:
        // список записей со СЛАБОЙ ссылкой WeakReference (не держим обёртки
        // Il2CppInterop вечно — без утечки). Геттер отдаёт исходный размер,
        // масштаб при установке текста (prefab-тексты, где сеттер fontSize
        // не зовётся) применяется один раз и не накапливается, а живая
        // смена масштаба пере-применяет orig * newScale ко всем записям.
        private sealed class FontRec
        {
            public WeakReference Target;
            public float OrigFloat;
            public int OrigInt;
            public bool IsInt;
        }
        private static readonly List<FontRec> _fontRecs = new List<FontRec>();
        private static int _fontRecOps;
        private static readonly object _fontSizeLock = new object();
        private static readonly Dictionary<string, PropertyInfo> _fontSizeProps = new Dictionary<string, PropertyInfo>();

        // ---- Точка входа: MelonLoader вызывает OnInitializeMelon ----
        public override void OnInitializeMelon()
        {
            LoadConfig();     // 0.90: bridge/hookToken из ot_hook_config.json
            EnsureBridge();   // прямой запуск: мост не поднят — поднимаем сервер сами
            // Harmony мода: берём автосозданный инстанс MelonBase, иначе свой.
            _harmony = HarmonyInstance;
            if (_harmony == null)
                _harmony = new HarmonyLib.Harmony("ru.opentranslator.unityhook");

            // Масштаб шрифта из env (ставит server/index.js: fontCfg.fontScale).
            _fontScale = ReadFontScale();
            if (_fontScale != 1f)
                MelonLogger.Msg("OtHook: font scale " + (int)Math.Round(_fontScale * 100f) + "% (OT_FONT_SCALE) — fontSize patches enabled");
            else
                MelonLogger.Msg("OtHook: font scale 100% (OT_FONT_SCALE) — fontSize не трогаем");
            WriteFontMarker();

            // 1) Строка-маркер в лог (MelonLoader/Logs/last.log) — доказательство хука.
            MelonLogger.Msg("OtHook: loaded (version " + Version() + ", stage 19b) — MelonLoader plugin alive");

            // 2) Файл-маркер рядом с dll: <game>/Mods/ot_hook_ok.json.
            WriteOkMarker();

            // 3) hello на мост: сервер пишет <game>/ot_hook_ok.json (контракт)
            //    и логирует диагностику; не блокируем — фоновый поток.
            Thread hello = new Thread(SendHello);
            hello.IsBackground = true;
            hello.Start();

            // 4) Harmony-патчи: игровые сборки (TMPro/UI) грузятся позже плагина —
            //    фоновый поток повторяет попытки ~2 минуты.
            Thread patcher = new Thread(PatchWhenReady);
            patcher.IsBackground = true;
            patcher.Start();

            // 5) Живая смена масштаба шрифта: фоновый поток опрашивает мост
            //    (GET /api/game/font); применение — в OnUpdate (главный поток).
            Thread fontPoll = new Thread(FontPollLoop);
            fontPoll.IsBackground = true;
            fontPoll.Name = "OtFontPoll";
            fontPoll.Start();
        }

        // Главный поток (MelonLoader зовёт каждый кадр): применяем смену
        // масштаба, полученную фоновым поллером. UnityEngine-объекты
        // (setter fontSize) трогаем только здесь.
        public override void OnUpdate()
        {
            try
            {
                // 0.90: применить переводы из фонового воркера (главный поток).
                ApplyReadyTranslations();
                int pending = _pendingFontScalePct;
                if (pending == 0) return;
                _pendingFontScalePct = 0;
                int cur = (int)Math.Round(_fontScale * 100f);
                if (pending == cur) return; // не изменился — не спамим
                _fontScale = pending / 100f;
                MelonLogger.Msg("OtHook: font scale changed live: " + cur + "% -> " + pending + "% (bridge)");
                ReapplyFontScale();
                WriteFontMarker();
            }
            catch { /* перехват не должен ронять игру */ }
        }

        // Фоновый опрос моста: GET {OT_BRIDGE}/api/game/font?gameExe=<exe>
        // раз в ~2 с. Меняет только volatile-поле; масштаб и пере-применение
        // делает OnUpdate на главном потоке.
        private static void FontPollLoop()
        {
            while (true)
            {
                Thread.Sleep(2000);
                try
                {
                    string exe = GameExe();
                    string url = BridgeBase() + "/api/game/font?gameExe=" + Uri.EscapeDataString(exe == null ? "" : exe);
                    string resp = HttpGet(url, 800);
                    int pct;
                    if (!TryExtractJsonInt(resp, "fontScale", out pct)) continue;
                    if (pct < 50 || pct > 200) continue;
                    int cur = (int)Math.Round(_fontScale * 100f);
                    if (pct == cur) continue; // не изменился — не спамим
                    _pendingFontScalePct = pct;
                }
                catch { /* мост недоступен — попробуем в следующий раз */ }
            }
        }

        // ---- Патчи текста: повтор, пока целевые типы не появятся ----
        private static void PatchWhenReady()
        {
            for (int i = 0; i < 240; i++) // ~2 минуты при шаге 500 мс
            {
                bool allDone = true;
                foreach (string typeName in _textTypes)
                {
                    if (_patched.Contains(typeName)) continue;
                    if (TryPatch(typeName))
                    {
                        lock (_patched) _patched.Add(typeName);
                    }
                    else
                    {
                        allDone = false;
                    }
                }
                if (allDone) return;
                Thread.Sleep(500);
            }
        }

        // Патч свойства "text" одного типа: префикс сеттера (мост + ре-сет)
        // и постфикс геттера (подмена из кэша). Возвращает true, если тип
        // найден и хотя бы один патч повесился.
        private static bool TryPatch(string typeName)
        {
            try
            {
                Type t = ResolveType(typeName);
                if (t == null) return false; // сборка ещё не загружена
                EnsureHarmony();
                MethodInfo setter = AccessTools.PropertySetter(t, "text");
                MethodInfo getter = AccessTools.PropertyGetter(t, "text");
                bool okSetter = false, okGetter = false;
                if (setter != null)
                {
                    _harmony.Patch(setter,
                        prefix: new HarmonyMethod(typeof(OtHook).GetMethod("OnSetText", BindingFlags.NonPublic | BindingFlags.Static)));
                    lock (_settersLock) _setters[typeName] = setter; // для ре-сета
                    okSetter = true;
                }
                if (getter != null)
                {
                    _harmony.Patch(getter,
                        postfix: new HarmonyMethod(typeof(OtHook).GetMethod("OnGetText", BindingFlags.NonPublic | BindingFlags.Static)));
                    okGetter = true;
                }
                MelonLogger.Msg("OtHook: patched " + typeName + ".text (setter=" + okSetter + ", getter=" + okGetter + ")");
                // Масштаб размера шрифта: отдельный патч сеттера/геттера
                // fontSize; ставим ВСЕГДА (даже при 100%): живая смена
                // масштаба через мост должна подхватывать уже созданные
                // тексты; при 100% префиксы лишь запоминают оригинал.
                // Ошибка не должна ронять уже повешенные патчи text (иначе
                // повторный TryPatch продублирует их).
                bool okFont = false;
                try { okFont = TryPatchFontSize(t, typeName); }
                catch (Exception ex)
                {
                    DiagOnce("fontsize-exc:" + typeName, "OtHook: diag '" + typeName + "': fontSize patch threw: " + ex.Message);
                }
                return okSetter || okGetter || okFont;
            }
            catch (Exception ex)
            {
                // Тип найден, но патч не повесился (сигнатура/бэкенд) — diag + повтор.
                DiagOnce("patch-exc:" + typeName, "OtHook: diag '" + typeName + "': patch threw: " + ex.Message);
                return false; // сигнатура не совпала — повторим в следующем цикле
            }
        }

        // Патч свойства fontSize одного типа (TMPro.TMP_Text — float,
        // UnityEngine.UI.Text — int): prefix сеттера масштабирует через ре-сет,
        // postfix геттера делит обратно.
        private static bool TryPatchFontSize(Type t, string typeName)
        {
            MethodInfo setter = AccessTools.PropertySetter(t, "fontSize");
            MethodInfo getter = AccessTools.PropertyGetter(t, "fontSize");
            bool okSetter = false, okGetter = false;
            if (setter != null)
            {
                ParameterInfo[] ps = setter.GetParameters();
                Type pt = (ps != null && ps.Length > 0) ? ps[0].ParameterType : null;
                string prefixName = null;
                if (pt == typeof(int)) prefixName = "OnSetFontSizeInt";
                else if (pt == typeof(float)) prefixName = "OnSetFontSizeFloat";
                if (prefixName != null)
                {
                    _harmony.Patch(setter,
                        prefix: new HarmonyMethod(typeof(OtHook).GetMethod(prefixName, BindingFlags.NonPublic | BindingFlags.Static)));
                    okSetter = true;
                }
            }
            if (getter != null)
            {
                Type rt = getter.ReturnType;
                string postfixName = null;
                if (rt == typeof(int)) postfixName = "OnGetFontSizeInt";
                else if (rt == typeof(float)) postfixName = "OnGetFontSizeFloat";
                if (postfixName != null)
                {
                    _harmony.Patch(getter,
                        postfix: new HarmonyMethod(typeof(OtHook).GetMethod(postfixName, BindingFlags.NonPublic | BindingFlags.Static)));
                    okGetter = true;
                }
            }
            MelonLogger.Msg("OtHook: patched " + typeName + ".fontSize (setter=" + okSetter + ", getter=" + okGetter +
                ", scale=" + (int)Math.Round(_fontScale * 100f) + "%)");
            lock (_fontMarkerLock)
            {
                _fontMarkerPatches = _fontMarkerPatches + typeName + ":setter=" + okSetter + ",getter=" + okGetter + ";";
            }
            WriteFontMarker();
            return okSetter || okGetter;
        }

        // Диагностический маркер шрифта: <Mods>/ot_hook_font.json.
        // {"t":..,"engine":"unity_il2cpp","scale":150,"fontFile":"",
        //  "fontAsset":"il2cpp-not-supported","patches":".."}
        private static void WriteFontMarker()
        {
            try
            {
                string dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                if (string.IsNullOrEmpty(dir)) return;
                string patches, last;
                lock (_fontMarkerLock) { patches = _fontMarkerPatches; }
                last = _fontMarkerLast;
                string json = "{\"t\":" + UnixNow() +
                    ",\"engine\":\"unity_il2cpp\"" +
                    ",\"scale\":" + (int)Math.Round(_fontScale * 100f) +
                    ",\"fontFile\":\"\"" +
                    ",\"fontAsset\":\"il2cpp-not-supported\"" +
                    ",\"patches\":\"" + Escape(patches) + "\"" +
                    ",\"hits\":" + _fontScaleHits +
                    ",\"tracked\":" + FontRecCount() +
                    ",\"last\":\"" + Escape(last) + "\"}";
                File.WriteAllText(Path.Combine(dir, "ot_hook_font.json"), json, new UTF8Encoding(false));
            }
            catch { /* маркер — не критичен */ }
        }

        // Масштаб из env OT_FONT_SCALE: проценты 50..200; дефолт/мусор — 100%.
        private static float ReadFontScale()
        {
            try
            {
                string v = Environment.GetEnvironmentVariable("OT_FONT_SCALE");
                int pct;
                if (!string.IsNullOrEmpty(v) &&
                    int.TryParse(v.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out pct) &&
                    pct >= 50 && pct <= 200)
                    return pct / 100f;
            }
            catch { }
            return 1f;
        }

        // Prefix сеттера fontSize (TMPro.TMP_Text, float). Исходный размер
        // запоминаем в карте инстанса, масштабированное значение ставим
        // ре-сетом через сеттер и пропускаем оригинальный set (byref-подмена
        // аргумента в IL2CPP-detour ненадёжна — как в OnSetText).
        private static bool OnSetFontSizeFloat(object __instance, float value)
        {
            try
            {
                if (__instance == null) return true;
                if (_reenteringFontSize) return true; // наш ре-сет — оригинал с масштабом
                RememberFontSizeFloat(__instance, value); // оригинал — всегда (и при 100%)
                if (_fontScale == 1f) return true;
                float scaled = value * _fontScale;
                if (scaled < 1f) scaled = 1f;
                _fontMarkerLast = "TMP " + value.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                if (Interlocked.Increment(ref _fontScaleHits) == 1) WriteFontMarker();
                if (scaled == value) return true;
                MethodInfo setter = GetFontSizeSetterFor(__instance.GetType(), false);
                if (setter != null)
                {
                    bool ok = false;
                    _reenteringFontSize = true;
                    try
                    {
                        setter.Invoke(__instance, new object[] { scaled });
                        ok = true;
                    }
                    catch { /* ре-сет не удался — покажем исходный размер */ }
                    finally { _reenteringFontSize = false; }
                    if (ok) return false; // оригинальный set с немасштабированным значением пропускаем
                }
            }
            catch { /* перехват не должен ронять игру */ }
            return true;
        }

        // Prefix сеттера fontSize (UnityEngine.UI.Text, int).
        private static bool OnSetFontSizeInt(object __instance, int value)
        {
            try
            {
                if (__instance == null) return true;
                if (_reenteringFontSize) return true;
                RememberFontSizeInt(__instance, value); // оригинал — всегда (и при 100%)
                if (_fontScale == 1f) return true;
                int scaled = (int)Math.Round((double)value * _fontScale);
                if (scaled < 1) scaled = 1;
                _fontMarkerLast = "UI " + value.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                if (Interlocked.Increment(ref _fontScaleHits) == 1) WriteFontMarker();
                if (scaled == value) return true;
                MethodInfo setter = GetFontSizeSetterFor(__instance.GetType(), true);
                if (setter != null)
                {
                    bool ok = false;
                    _reenteringFontSize = true;
                    try
                    {
                        setter.Invoke(__instance, new object[] { scaled });
                        ok = true;
                    }
                    catch { /* ре-сет не удался — покажем исходный размер */ }
                    finally { _reenteringFontSize = false; }
                    if (ok) return false;
                }
            }
            catch { /* перехват не должен ронять игру */ }
            return true;
        }

        // Postfix геттера fontSize: отдаём сохранённый исходный размер.
        private static void OnGetFontSizeFloat(object __instance, ref float __result)
        {
            try
            {
                if (_fontScale == 1f) return;
                float original;
                if (TryGetFontSizeFloat(__instance, out original)) __result = original;
            }
            catch { }
        }

        private static void OnGetFontSizeInt(object __instance, ref int __result)
        {
            try
            {
                if (_fontScale == 1f) return;
                int original;
                if (TryGetFontSizeInt(__instance, out original)) __result = original;
            }
            catch { }
        }

        // Масштаб fontSize при установке текста (prefab-тексты, где сеттер
        // fontSize игрой не вызывается): один раз на инстанс. Оригинал
        // запоминаем и при 100% (без изменения размера) — чтобы живая смена
        // масштаба потом пере-применила размер к этому инстансу.
        private static void EnsureFontSizeScaled(object instance)
        {
            try
            {
                if (instance == null) return;
                if (_reenteringFontSize) return;
                if (FontSizeTracked(instance)) return;
                Type t = instance.GetType();
                PropertyInfo prop = FindFontSizeProperty(t);
                if (prop == null || !prop.CanRead || !prop.CanWrite) return;
                object cur;
                try { cur = prop.GetValue(instance, null); } catch { return; }
                float s = _fontScale;
                if (cur is float)
                {
                    float original = (float)cur;
                    float scaled = original * s;
                    if (scaled < 1f) scaled = 1f;
                    if (s != 1f && scaled != original)
                    {
                        MethodInfo setter = GetFontSizeSetterFor(t, false);
                        if (setter != null)
                        {
                            _reenteringFontSize = true;
                            try { setter.Invoke(instance, new object[] { scaled }); }
                            catch { return; }
                            finally { _reenteringFontSize = false; }
                        }
                    }
                    RememberFontSizeFloat(instance, original);
                    if (s != 1f)
                    {
                        _fontMarkerLast = "TMP* " + original.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                        if (Interlocked.Increment(ref _fontScaleHits) == 1) WriteFontMarker();
                    }
                }
                else if (cur is int)
                {
                    int original = (int)cur;
                    int scaled = (int)Math.Round((double)original * s);
                    if (scaled < 1) scaled = 1;
                    if (s != 1f && scaled != original)
                    {
                        MethodInfo setter = GetFontSizeSetterFor(t, true);
                        if (setter != null)
                        {
                            _reenteringFontSize = true;
                            try { setter.Invoke(instance, new object[] { scaled }); }
                            catch { return; }
                            finally { _reenteringFontSize = false; }
                        }
                    }
                    RememberFontSizeInt(instance, original);
                    if (s != 1f)
                    {
                        _fontMarkerLast = "UI* " + original.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                        if (Interlocked.Increment(ref _fontScaleHits) == 1) WriteFontMarker();
                    }
                }
            }
            catch { /* перехват не должен ронять игру */ }
        }

        // Свойство fontSize для типа инстанса (float — TMP_Text, int — UI.Text).
        private static PropertyInfo FindFontSizeProperty(Type t)
        {
            if (t == null) return null;
            string key = t.FullName;
            lock (_fontSizeLock)
            {
                PropertyInfo cached;
                if (_fontSizeProps.TryGetValue(key, out cached)) return cached;
            }
            PropertyInfo found = null;
            try
            {
                PropertyInfo p = t.GetProperty("fontSize", BindingFlags.Public | BindingFlags.Instance);
                if (p != null && p.CanRead && p.CanWrite) found = p;
            }
            catch { found = null; }
            lock (_fontSizeLock) _fontSizeProps[key] = found;
            return found;
        }

        private static bool FontSizeTracked(object instance)
        {
            if (instance == null) return false;
            lock (_fontSizeLock)
            {
                return FindFontRecLocked(instance) != null;
            }
        }

        // Поиск записи по ссылке на инстанс (линейно; мёртвые записи
        // WeakReference вычищаются периодически).
        private static FontRec FindFontRecLocked(object instance)
        {
            for (int i = 0; i < _fontRecs.Count; i++)
            {
                FontRec rec = _fontRecs[i];
                object t = null;
                try { t = rec.Target.Target; } catch { }
                if (object.ReferenceEquals(t, instance)) return rec;
            }
            return null;
        }

        private static void PruneFontRecsLocked()
        {
            for (int i = _fontRecs.Count - 1; i >= 0; i--)
            {
                object t = null;
                try { t = _fontRecs[i].Target.Target; } catch { }
                if (t == null) _fontRecs.RemoveAt(i);
            }
        }

        private static void RememberFontSizeFloat(object instance, float original)
        {
            if (instance == null) return;
            lock (_fontSizeLock) RememberLocked(instance, original, 0, false);
        }

        private static void RememberFontSizeInt(object instance, int original)
        {
            if (instance == null) return;
            lock (_fontSizeLock) RememberLocked(instance, 0f, original, true);
        }

        private static void RememberLocked(object instance, float originalFloat, int originalInt, bool isInt)
        {
            _fontRecOps++;
            if ((_fontRecOps & 255) == 0)
            {
                PruneFontRecsLocked();
                if (_fontRecs.Count >= 20000) _fontRecs.Clear();
            }
            FontRec rec = FindFontRecLocked(instance);
            if (rec == null)
            {
                if (_fontRecs.Count >= 20000)
                {
                    PruneFontRecsLocked();
                    if (_fontRecs.Count >= 20000) _fontRecs.Clear();
                }
                rec = new FontRec();
                rec.Target = new WeakReference(instance);
                _fontRecs.Add(rec);
            }
            rec.IsInt = isInt;
            if (isInt) rec.OrigInt = originalInt;
            else rec.OrigFloat = originalFloat;
        }

        private static bool TryGetFontSizeFloat(object instance, out float original)
        {
            original = 0f;
            if (instance == null) return false;
            lock (_fontSizeLock)
            {
                FontRec rec = FindFontRecLocked(instance);
                if (rec == null || rec.IsInt) return false;
                original = rec.OrigFloat;
                return true;
            }
        }

        private static bool TryGetFontSizeInt(object instance, out int original)
        {
            original = 0;
            if (instance == null) return false;
            lock (_fontSizeLock)
            {
                FontRec rec = FindFontRecLocked(instance);
                if (rec == null || !rec.IsInt) return false;
                original = rec.OrigInt;
                return true;
            }
        }

        // Число живых записей (WeakReference.Target != null) — диагностика.
        private static int FontRecCount()
        {
            lock (_fontSizeLock)
            {
                int n = 0;
                for (int i = 0; i < _fontRecs.Count; i++)
                {
                    object t = null;
                    try { t = _fontRecs[i].Target.Target; } catch { }
                    if (t != null) n++;
                }
                return n;
            }
        }

        // Пере-применение масштаба к уже известным инстансам (вызывается из
        // OnUpdate, главный поток): fontSize = orig * newScale (TMP — float,
        // UI.Text — int с округлением). Мёртвые записи пропускаем; ре-сет
        // идёт через сеттер типа с _reenteringFontSize (как в префиксах),
        // чтобы detour не масштабировал значение второй раз.
        private static void ReapplyFontScale()
        {
            FontRec[] snapshot;
            lock (_fontSizeLock)
            {
                PruneFontRecsLocked();
                snapshot = _fontRecs.ToArray();
            }
            float s = _fontScale;
            int applied = 0;
            for (int i = 0; i < snapshot.Length; i++)
            {
                FontRec rec = snapshot[i];
                object inst = null;
                try { inst = rec.Target.Target; } catch { }
                if (inst == null) continue;
                try
                {
                    if (rec.IsInt)
                    {
                        int scaled = (int)Math.Round((double)rec.OrigInt * s);
                        if (scaled < 1) scaled = 1;
                        MethodInfo setter = GetFontSizeSetterFor(inst.GetType(), true);
                        if (setter == null) continue;
                        _reenteringFontSize = true;
                        try { setter.Invoke(inst, new object[] { scaled }); }
                        catch { continue; }
                        finally { _reenteringFontSize = false; }
                        _fontMarkerLast = "UI~ " + rec.OrigInt.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                    }
                    else
                    {
                        float scaled = rec.OrigFloat * s;
                        if (scaled < 1f) scaled = 1f;
                        MethodInfo setter = GetFontSizeSetterFor(inst.GetType(), false);
                        if (setter == null) continue;
                        _reenteringFontSize = true;
                        try { setter.Invoke(inst, new object[] { scaled }); }
                        catch { continue; }
                        finally { _reenteringFontSize = false; }
                        _fontMarkerLast = "TMP~ " + rec.OrigFloat.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                    }
                    applied++;
                }
                catch { /* объект мог быть уничтожен — пропускаем */ }
            }
            for (int k = 0; k < applied; k++) Interlocked.Increment(ref _fontScaleHits);
        }

        // Синхронный GET (короткий таймаут; локальный мост, без прокси).
        private static string HttpGet(string url, int timeoutMs)
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "GET";
            AddHookHeaders(req, false);
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            req.Proxy = null;
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            using (StreamReader rd = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                return rd.ReadToEnd();
        }

        // Минимальный парсер JSON-числа: значение поля "key" (int). Ответ
        // моста плоский; System.Text.Json не тянем.
        private static bool TryExtractJsonInt(string json, string key, out int value)
        {
            value = 0;
            if (json == null) return false;
            string pat = "\"" + key + "\"";
            int i = json.IndexOf(pat, StringComparison.Ordinal);
            if (i < 0) return false;
            i += pat.Length;
            while (i < json.Length && (json[i] == ' ' || json[i] == '\t' || json[i] == '\r' || json[i] == '\n' || json[i] == ':')) i++;
            if (i >= json.Length) return false;
            if (json[i] == '"')
            {
                string sv = ExtractJsonString(json, key);
                if (string.IsNullOrEmpty(sv)) return false;
                return int.TryParse(sv.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out value);
            }
            int start = i;
            if (json[i] == '-') i++;
            while (i < json.Length && json[i] >= '0' && json[i] <= '9') i++;
            if (i <= start) return false;
            return int.TryParse(json.Substring(start, i - start), NumberStyles.Integer, CultureInfo.InvariantCulture, out value);
        }

        // Сеттер fontSize для конкретного типа (кэш по FullName + вид).
        // Проверяем тип параметра — ре-сет должен слать int/float по сигнатуре.
        private static MethodInfo GetFontSizeSetterFor(Type t, bool wantInt)
        {
            if (t == null) return null;
            string key = t.FullName + (wantInt ? "|fontSizeInt" : "|fontSizeFloat");
            lock (_fontSizeSettersLock)
            {
                MethodInfo known;
                if (_fontSizeSetters.TryGetValue(key, out known)) return known;
            }
            MethodInfo setter = null;
            try
            {
                MethodInfo cand = AccessTools.PropertySetter(t, "fontSize");
                if (cand != null)
                {
                    ParameterInfo[] ps = cand.GetParameters();
                    if (ps != null && ps.Length == 1)
                    {
                        if (wantInt && ps[0].ParameterType == typeof(int)) setter = cand;
                        else if (!wantInt && ps[0].ParameterType == typeof(float)) setter = cand;
                    }
                }
            }
            catch { }
            if (setter != null)
                lock (_fontSizeSettersLock) _fontSizeSetters[key] = setter;
            return setter;
        }

        private static void EnsureHarmony()
        {
            if (_harmony == null)
                _harmony = new HarmonyLib.Harmony("ru.opentranslator.unityhook");
        }

        // Диагностика: какие assemblies загружены в домен (один раз — для
        // отладки IL2CPP-резолва типов: support-module грузит их try/catch-молча).
        private static readonly HashSet<string> _diagKeys = new HashSet<string>();
        private static void DiagOnce(string key, string msg)
        {
            lock (_diagKeys) { if (_diagKeys.Add(key)) MelonLogger.Msg(msg); }
        }
        private static void LogDiag(string typeName)
        {
            DiagOnce("assemblies:" + typeName, "OtHook: diag '" + typeName + "': TypeByName=null");
            try
            {
                var sb = new StringBuilder();
                int total = 0;
                foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
                {
                    total++;
                    string n = a.GetName().Name;
                    if (n != null && (n.IndexOf("TextMeshPro", StringComparison.OrdinalIgnoreCase) >= 0
                        || n.StartsWith("UnityEngine.UI", StringComparison.OrdinalIgnoreCase)
                        || n.StartsWith("Il2Cpp", StringComparison.OrdinalIgnoreCase)))
                        sb.Append(n).Append(' ');
                }
                DiagOnce("assemblies-list:" + typeName, "OtHook: diag '" + typeName + "': assemblies(" + total + "): " + sb.ToString().Trim());
            }
            catch { /* диагностика — не критична */ }
        }

        // Резолв целевого типа: сначала точный FullName (TypeByName, затем
        // Assembly.Load + GetType), затем поиск по короткому имени с учётом
        // ренейма Il2CppInterop: генератор префиксует неймспейсы-коллизии
        // ("Il2Cpp"-префикс) — TMP_Text может лежать как Il2CppTMPro.TMP_Text
        //. Игровые assemblies могут
        // не быть в домене — резолвер MelonLoader ищет в Il2CppAssemblies.
        private static Type ResolveType(string typeName)
        {
            Type t = null;
            try { t = AccessTools.TypeByName(typeName); } catch { }
            if (t != null) return t;
            string asmName;
            if (_typeAssemblies.TryGetValue(typeName, out asmName))
            {
                try
                {
                    Assembly a = Assembly.Load(asmName);
                    DiagOnce("asm-load:" + typeName, "OtHook: diag '" + typeName + "': Assembly.Load('" + asmName + "') => " +
                        (a == null ? "null" : a.GetName().Name + " @ " + a.Location));
                    if (a != null)
                    {
                        t = a.GetType(typeName, false);
                        if (t == null) t = FindTypeRenamed(a, typeName); // Il2CppInterop-ренейм
                        DiagOnce("get-type:" + typeName, "OtHook: diag '" + typeName + "': GetType => " +
                            (t == null ? "null" : t.FullName + " (base=" + (t.BaseType == null ? "?" : t.BaseType.FullName) + ")"));
                    }
                }
                catch (Exception ex)
                {
                    DiagOnce("asm-exc:" + typeName, "OtHook: diag '" + typeName + "': Assembly.Load('" + asmName + "') threw: " + ex.Message);
                }
            }
            if (t == null) LogDiag(typeName);
            return t;
        }

        // Поиск типа в assembly с учётом ренейма неймспейсов Il2CppInterop:
        // Name совпадает + Namespace == ожидаемый или "Il2Cpp"+ожидаемый.
        // GetTypes может бросить ReflectionTypeLoadException (частичная
        // загрузка) — берём ex.Types (то, что загрузилось).
        private static Type FindTypeRenamed(Assembly a, string fullName)
        {
            int dot = fullName.IndexOf('.');
            if (dot <= 0) return null;
            string ns = fullName.Substring(0, dot);
            string name = fullName.Substring(dot + 1);
            Type[] types;
            try { types = a.GetTypes(); }
            catch (ReflectionTypeLoadException ex) { types = ex.Types.Where(x => x != null).ToArray(); }
            catch { return null; }
            foreach (Type t in types)
            {
                if (t == null || t.Name != name) continue;
                if (t.Namespace == ns || t.Namespace == "Il2Cpp" + ns) return t;
            }
            return null;
        }

        // Префикс сеттера text (0.90): только кэш + фоновая очередь перевода
        // (без HTTP в главном потоке). Кэш-хит: ре-сет переведённого значения
        // через сеттер (reflection Invoke, return false пропускает оригинал).
        // Промах: оригинал показываем сразу, RequestTranslate → воркер →
        // применение в OnUpdate (главный поток) по weak-ссылкам.
        private static bool OnSetText(object __instance, string value)
        {
            try
            {
                EnsureFontSizeScaled(__instance); // prefab-тексты: масштаб fontSize один раз на инстанс
                if (string.IsNullOrEmpty(value)) return true;
                if (_reentering) return true; // наш ре-сет — даём оригиналу отработать
                if (IsRussian(value)) return true; // уже переведено — не гоняем через мост (парритет с Mono)
                string cached;
                if (TryGetCached(value, out cached))
                {
                    if (!string.IsNullOrEmpty(cached) && cached != value && __instance != null)
                    {
                        MethodInfo setter = GetSetterFor(__instance.GetType());
                        if (setter != null)
                        {
                            bool resetOk = false;
                            _reentering = true;
                            try
                            {
                                // Ре-сет: оригинальный сеттер получит уже перевод.
                                setter.Invoke(__instance, new object[] { cached });
                                resetOk = true;
                            }
                            catch { /* ре-сет не удался — покажем оригинал */ }
                            finally { _reentering = false; }
                            if (resetOk) return false; // оригинальный set (с JA) пропускаем
                        }
                    }
                    return true;
                }
                // 0.90: промах кэша — оригинал в игру, перевод в фоне (dedupe).
                RequestTranslate(value, __instance);
                int n = Interlocked.Increment(ref _translateCount);
                if (n % 25 == 1)
                    MelonLogger.Msg("OtHook: bridge translate requests: " + n);
            }
            catch { /* перехват не должен ронять игру */ }
            return true;
        }

        // Строка уже содержит кириллицу — перевод не нужен (защита от повторного
        // перевода и от порчи русского текста при ре-сете переведённого значения).
        private static bool IsRussian(string s)
        {
            if (string.IsNullOrEmpty(s)) return false;
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c >= '\u0400' && c <= '\u04FF') return true;
            }
            return false;
        }

        // Постфикс геттера text: подменяем выводимый текст переводом.
        // Только кэш (HTTP — в сеттере), чтобы не блокировать перерисовку UI.
        private static void OnGetText(object __instance, ref string __result)
        {
            try
            {
                if (string.IsNullOrEmpty(__result)) return;
                string tr = CachedTranslate(__result);
                if (tr != null) __result = tr;
            }
            catch { /* при ошибке отдаём оригинал */ }
        }

        // Сеттер "text" для конкретного типа (кэш по FullName).
        private static MethodInfo GetSetterFor(Type t)
        {
            if (t == null) return null;
            string name = t.FullName;
            lock (_settersLock)
            {
                MethodInfo known;
                if (_setters.TryGetValue(name, out known)) return known;
            }
            MethodInfo setter = null;
            try { setter = AccessTools.PropertySetter(t, "text"); } catch { }
            if (setter != null)
                lock (_settersLock) _setters[name] = setter;
            return setter;
        }

        // Только кэш: перевод строки, если мост уже ответил на set_text.
        private static string CachedTranslate(string text)
        {
            string cached;
            if (TryGetCached(text, out cached)) return cached;
            return null;
        }
        private static bool TryGetCached(string text, out string cached)
        {
            cached = null;
            lock (_cacheLock)
            {
                if (_cache.TryGetValue(text, out cached)) return true;
            }
            cached = null;
            return false;
        }

        // 0.90: фоновая очередь перевода (dedupe _trInflight, TTL 5 с).
        // Без HTTP в вызывающем потоке; 1 фоновый Thread + Monitor.
        private static void RequestTranslate(string text, object instance)
        {
            if (string.IsNullOrEmpty(text)) return;
            if (IsRussian(text)) return;
            string dummy;
            if (TryGetCached(text, out dummy)) return;
            bool startWorker = false;
            lock (_cacheLock)
            {
                DateTime until;
                if (_failUntil.TryGetValue(text, out until) && DateTime.UtcNow < until) return;
                if (instance != null)
                {
                    bool known = false;
                    for (int i = 0; i < _pendingTexts.Count; i++)
                    {
                        object tgt = null;
                        try { tgt = _pendingTexts[i].Target.Target; } catch { }
                        if (object.ReferenceEquals(tgt, instance)) { known = true; break; }
                    }
                    if (!known)
                    {
                        if (_pendingTexts.Count > 2000) _pendingTexts.RemoveAt(0);
                        PendingText pt = new PendingText();
                        pt.Target = new WeakReference(instance);
                        pt.Original = text;
                        _pendingTexts.Add(pt);
                    }
                }
                if (!_trInflight.Contains(text))
                {
                    _trInflight.Add(text);
                    _trQueue.Add(text);
                    if (_trWorker == null)
                    {
                        Thread th = new Thread(TranslateWorkerLoop);
                        th.IsBackground = true;
                        th.Name = "OtTranslate";
                        _trWorker = th;
                        startWorker = true;
                    }
                    Monitor.PulseAll(_cacheLock);
                }
            }
            if (startWorker)
            {
                try { _trWorker.Start(); }
                catch
                {
                    lock (_cacheLock) { _trWorker = null; }
                }
            }
        }

        // Фоновый поток: HttpWebRequest POST, тайм-аут 2000 мс. Успех → _cache
        // + _readyTexts; ошибка → _failUntil (TTL 5 с), оригинал не кэшируем.
        private static void TranslateWorkerLoop()
        {
            while (true)
            {
                string text = null;
                lock (_cacheLock)
                {
                    while (_trQueue.Count == 0)
                    {
                        if (!Monitor.Wait(_cacheLock, 1000))
                        {
                            if (_failUntil.Count > 1000) _failUntil.Clear();
                        }
                    }
                    text = _trQueue[0];
                    _trQueue.RemoveAt(0);
                }
                if (string.IsNullOrEmpty(text))
                {
                    try { Thread.Sleep(50); } catch { }
                    continue;
                }
                string dst = null;
                try
                {
                    string body = "{\"text\":\"" + Escape(text) + "\",\"gameExe\":\"" + Escape(GameExe()) + "\"}";
                    string resp = HttpPost(BridgeBase() + "/api/game/translate", body, TrTimeoutMs);
                    if (resp != null && resp.IndexOf("\"error\"", StringComparison.Ordinal) < 0)
                        dst = ExtractJsonString(resp, "translated");
                }
                catch { dst = null; }
                lock (_cacheLock)
                {
                    _trInflight.Remove(text);
                    if (!string.IsNullOrEmpty(dst))
                    {
                        CachePutLocked(text, dst);
                        _failUntil.Remove(text);
                        if (!_readyTexts.Contains(text)) _readyTexts.Add(text);
                    }
                    else
                    {
                        _failUntil[text] = DateTime.UtcNow.AddSeconds(FailTtlSec);
                        if (_failUntil.Count > 1000) _failUntil.Clear();
                    }
                }
            }
        }

        private static void CachePutLocked(string key, string val)
        {
            if (!_cache.ContainsKey(key))
            {
                _cacheOrder.Add(key);
                while (_cacheOrder.Count > CacheMax)
                {
                    string old = _cacheOrder[0];
                    _cacheOrder.RemoveAt(0);
                    if (!string.IsNullOrEmpty(old)) _cache.Remove(old);
                }
            }
            _cache[key] = val;
        }

        // Главный поток (OnUpdate): применить готовые переводы к компонентам,
        // ждавшим строку (weak-ссылки; ре-сет через сеттер с _reentering).
        private static void ApplyReadyTranslations()
        {
            List<string> ready = null;
            lock (_cacheLock)
            {
                if (_readyTexts.Count > 0)
                {
                    ready = new List<string>(_readyTexts);
                    _readyTexts.Clear();
                }
            }
            if (ready == null) return;
            List<PendingText> snapshot;
            lock (_cacheLock) { snapshot = new List<PendingText>(_pendingTexts); }
            for (int r = 0; r < ready.Count; r++)
            {
                string src = ready[r];
                string dst;
                if (!TryGetCached(src, out dst)) continue;
                if (string.IsNullOrEmpty(dst) || dst == src) continue;
                for (int i = 0; i < snapshot.Count; i++)
                {
                    PendingText pt = snapshot[i];
                    if (pt == null || pt.Original != src) continue;
                    object inst = null;
                    try { inst = pt.Target.Target; } catch { }
                    if (inst == null) continue;
                    try
                    {
                        MethodInfo setter = GetSetterFor(inst.GetType());
                        if (setter == null) continue;
                        _reentering = true;
                        try { setter.Invoke(inst, new object[] { dst }); }
                        catch { }
                        finally { _reentering = false; }
                    }
                    catch { /* объект мог удалиться */ }
                }
            }
            lock (_cacheLock)
            {
                for (int i = _pendingTexts.Count - 1; i >= 0; i--)
                {
                    PendingText pt = _pendingTexts[i];
                    bool dead = false;
                    try { dead = pt.Target.Target == null; } catch { dead = true; }
                    string d2;
                    if (dead || _cache.TryGetValue(pt.Original, out d2)) _pendingTexts.RemoveAt(i);
                }
                if (_pendingTexts.Count > 2000) _pendingTexts.RemoveRange(0, _pendingTexts.Count - 2000);
            }
        }

        // ---- Перевод через мост ----
        // 0.90: публичный Translate — только кэш/очередь (без сетевого вызова
        // в вызывающем потоке). Возвращает кэш или оригинал.
        public static string Translate(string text)
        {
            if (string.IsNullOrEmpty(text)) return text;
            string cached;
            if (TryGetCached(text, out cached)) return cached;
            RequestTranslate(text, null);
            return text;
        }

        // ---- Вспомогательное ----

        private static string Version()
        {
            try { return Assembly.GetExecutingAssembly().GetName().Version.ToString(); }
            catch { return "0.0.0"; }
        }

        // Путь к exe игры: env OT_GAME_EXE (ставит launch.js), иначе main module.
        private static string GameExe()
        {
            string exe = Environment.GetEnvironmentVariable("OT_GAME_EXE");
            if (!string.IsNullOrEmpty(exe)) return exe;
            try { return Process.GetCurrentProcess().MainModule.FileName; }
            catch { return ""; }
        }

        // 0.90: bridge/hookToken из ot_hook_config.json (как MV/NW/Unity Mono).
        // Пути: рядом с dll (Mods/), BepInEx/plugins, корень игры.
        private static void LoadConfig()
        {
            if (_cfgLoaded) return;
            _cfgLoaded = true;
            try
            {
                string d1 = "";
                try
                {
                    string loc = Assembly.GetExecutingAssembly().Location;
                    if (!string.IsNullOrEmpty(loc)) d1 = Path.GetDirectoryName(loc) ?? "";
                }
                catch { d1 = ""; }
                string d2 = "";
                try { d2 = AppDomain.CurrentDomain.BaseDirectory ?? ""; } catch { }
                string[] cands = new string[] {
                    Path.Combine(d1, "ot_hook_config.json"),
                    Path.Combine(d2, "BepInEx", "plugins", "ot_hook_config.json"),
                    Path.Combine(d2, "Mods", "ot_hook_config.json"),
                    Path.Combine(d2, "ot_hook_config.json")
                };
                for (int ci = 0; ci < cands.Length; ci++)
                {
                    try
                    {
                        string cp = cands[ci];
                        if (string.IsNullOrEmpty(cp) || !File.Exists(cp)) continue;
                        string js = File.ReadAllText(cp);
                        string br = JsonStr(js, "bridge");
                        string tok = JsonStr(js, "hookToken");
                        if (!string.IsNullOrEmpty(br) && br.StartsWith("http://127.0.0.1:", StringComparison.Ordinal))
                            _cfgBridge = br.TrimEnd('/');
                        if (!string.IsNullOrEmpty(tok)) _cfgToken = tok;
                        return;
                    }
                    catch { }
                }
            }
            catch { }
        }

        private static string HookToken()
        {
            string t = Environment.GetEnvironmentVariable("OT_HOOK_TOKEN");
            if (!string.IsNullOrEmpty(t)) return t;
            LoadConfig();
            return _cfgToken;
        }

        // Адрес моста: env OT_BRIDGE (ставит launch.js), иначе bridge из
        // ot_hook_config.json, фолбэк — 37883.
        private static string BridgeBase()
        {
            string b = Environment.GetEnvironmentVariable("OT_BRIDGE");
            if (string.IsNullOrEmpty(b))
            {
                LoadConfig();
                b = _cfgBridge;
            }
            if (string.IsNullOrEmpty(b)) b = DefaultBridge;
            return b.TrimEnd('/');
        }

        // 0.90: X-OT-Hook (токен) + X-OT-Ts/X-OT-Nonce на всех запросах.
        private static void AddHookHeaders(HttpWebRequest req, bool isPost)
        {
            string tok = HookToken();
            if (!string.IsNullOrEmpty(tok)) req.Headers["X-OT-Hook"] = tok;
            req.Headers["X-OT-Ts"] = UnixNow().ToString(CultureInfo.InvariantCulture);
            req.Headers["X-OT-Nonce"] = Guid.NewGuid().ToString("N");
        }

        // ==== Автозапуск моста (прямой запуск exe, без программы) ====
        // OT_BRIDGE не задан (лаунчер не запускал) и пинг не отвечает —
        // поднимаем сервер OpenTranslator по ot_hook_config.json (otDir +
        // nodeExe, пишет installUnityHook/installIl2CppHook): node
        // server/index.js --port=… --no-browser, ждём до 20 с. Не бросает.
        public static void EnsureBridge()
        {
            try
            {
                LoadConfig();
                if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("OT_BRIDGE"))) return;
                if (BridgePingOk()) return;
                string d2 = "";
                try { d2 = AppDomain.CurrentDomain.BaseDirectory ?? ""; } catch { }
                string d1 = "";
                try
                {
                    string loc = Assembly.GetExecutingAssembly().Location;
                    if (!string.IsNullOrEmpty(loc)) d1 = Path.GetDirectoryName(loc) ?? "";
                }
                catch { d1 = ""; }
                string[] cands = new string[] {
                    Path.Combine(d1, "ot_hook_config.json"),
                    Path.Combine(d2, "BepInEx", "plugins", "ot_hook_config.json"),
                    Path.Combine(d2, "Mods", "ot_hook_config.json"),
                    Path.Combine(d2, "ot_hook_config.json")
                };
                string otDir = null, nodeExe = null;
                for (int ci = 0; ci < cands.Length; ci++)
                {
                    try
                    {
                        string cp = cands[ci];
                        if (string.IsNullOrEmpty(cp) || !File.Exists(cp)) continue;
                        string js = File.ReadAllText(cp);
                        otDir = JsonStr(js, "otDir");
                        nodeExe = JsonStr(js, "nodeExe");
                        if (!string.IsNullOrEmpty(otDir)) break;
                    }
                    catch { }
                }
                if (string.IsNullOrEmpty(otDir)) return;
                if (string.IsNullOrEmpty(nodeExe)) nodeExe = "node";
                string idx = Path.Combine(otDir, "server\\index.js");
                if (!File.Exists(idx)) return;
                string port = "37883";
                try
                {
                    string b = BridgeBase();
                    int i = b.LastIndexOf(':');
                    if (i > 0) { string p = b.Substring(i + 1); int v; if (int.TryParse(p, out v) && v > 0) port = p; }
                }
                catch { }
                try
                {
                    System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo();
                    psi.FileName = nodeExe;
                    psi.Arguments = "\"" + idx + "\" --port=" + port + " --no-browser";
                    psi.WorkingDirectory = otDir;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    System.Diagnostics.Process.Start(psi);
                }
                catch { return; }
                DateTime t0 = DateTime.UtcNow;
                while ((DateTime.UtcNow - t0).TotalSeconds < 20.0)
                {
                    Thread.Sleep(400);
                    if (BridgePingOk()) return;
                }
            }
            catch { }
        }

        private static bool BridgePingOk()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(BridgeBase() + "/api/hook/ping?version=" + HookProtocolVersion);
                req.Method = "GET";
                AddHookHeaders(req, false);
                req.Timeout = 2000;
                using (System.Net.WebResponse resp = req.GetResponse()) { return resp != null; }
            }
            catch { return false; }
        }

        private static string JsonStr(string json, string key)
        {
            try
            {
                string pat = "\"" + key + "\"";
                int i = json.IndexOf(pat, StringComparison.Ordinal);
                if (i < 0) return null;
                i = json.IndexOf(':', i + pat.Length);
                if (i < 0) return null;
                i = json.IndexOf('"', i + 1);
                if (i < 0) return null;
                var sb = new System.Text.StringBuilder();
                for (int k = i + 1; k < json.Length; k++)
                {
                    char c = json[k];
                    if (c == '\\' && k + 1 < json.Length)
                    {
                        char n = json[++k];
                        if (n == 'n') sb.Append('\n');
                        else if (n == 't') sb.Append('\t');
                        else sb.Append(n);
                    }
                    else if (c == '"') break;
                    else sb.Append(c);
                }
                return sb.ToString();
            }
            catch { return null; }
        }


        // Маркер жизни рядом с dll: <game>/Mods/ot_hook_ok.json.
        private void WriteOkMarker()
        {
            try
            {
                string dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                if (string.IsNullOrEmpty(dir)) return;
                string json = "{\"t\":" + UnixNow() +
                    ",\"exe\":\"" + Escape(GameExe()) + "\"" +
                    ",\"plugin\":\"OpenTranslator Hook\"" +
                    ",\"version\":\"" + Escape(Version()) + "\"" +
                    ",\"bridge\":\"" + Escape(BridgeBase()) + "\"" +
                    ",\"engine\":\"unity_il2cpp\"" +
                    ",\"local\":true}";
                File.WriteAllText(Path.Combine(dir, "ot_hook_ok.json"), json, new UTF8Encoding(false));
            }
            catch { /* маркер — не критичен */ }
        }

        // hello на мост: сервер пишет <game>/ot_hook_ok.json + логирует.
        private void SendHello()
        {
            try
            {
                string body = "{\"exe\":\"" + Escape(GameExe()) + "\",\"info\":{" +
                    "\"plugin\":\"OpenTranslator Hook\"," +
                    "\"version\":\"" + HookProtocolVersion + "\"," +
                    "\"engine\":\"unity_il2cpp\"," +
                    "\"t\":" + UnixNow() + "}}";
                HttpPost(BridgeBase() + "/api/hook/hello", body, 2000);
            }
            catch { /* мост может не успеть стартовать — не фатально */ }
        }

        // Синхронный POST (короткий таймаут; перехват не должен ждать вечно).
        private static string HttpPost(string url, string body, int timeoutMs)
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "POST";
            req.ContentType = "application/json";
            AddHookHeaders(req, true);
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            byte[] data = Encoding.UTF8.GetBytes(body);
            req.ContentLength = data.Length;
            using (Stream st = req.GetRequestStream())
                st.Write(data, 0, data.Length);
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            using (StreamReader rd = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                return rd.ReadToEnd();
        }

        // Минимальный парсер JSON-строки: значение поля "key" (с эскейпами).
        // Zero-deps: ответ моста плоский; System.Text.Json не тянем.
        private static string ExtractJsonString(string json, string key)
        {
            if (json == null) return null;
            string pat = "\"" + key + "\"";
            int i = json.IndexOf(pat, StringComparison.Ordinal);
            if (i < 0) return null;
            i += pat.Length;
            while (i < json.Length && (json[i] == ' ' || json[i] == '\t' || json[i] == '\r' || json[i] == '\n' || json[i] == ':')) i++;
            if (i >= json.Length || json[i] != '"') return null;
            i++;
            StringBuilder sb = new StringBuilder();
            while (i < json.Length)
            {
                char c = json[i];
                if (c == '\\')
                {
                    i++;
                    if (i >= json.Length) break;
                    char e = json[i];
                    if (e == 'u' && i + 4 < json.Length)
                    {
                        int code;
                        if (int.TryParse(json.Substring(i + 1, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code))
                        {
                            sb.Append((char)code);
                            i += 5;
                            continue;
                        }
                    }
                    char r = e == 'n' ? '\n' : e == 'r' ? '\r' : e == 't' ? '\t' : e == 'b' ? '\b' : e == 'f' ? '\f' : e;
                    sb.Append(r);
                    i++;
                }
                else if (c == '"')
                {
                    break;
                }
                else
                {
                    sb.Append(c);
                    i++;
                }
            }
            return sb.ToString();
        }

        // JSON-эскейп строки (кавычки, бэкслеши, управляющие).
        private static string Escape(string s)
        {
            if (s == null) return "";
            StringBuilder sb = new StringBuilder(s.Length + 16);
            foreach (char c in s)
            {
                if (c == '"' || c == '\\') { sb.Append('\\'); sb.Append(c); }
                else if (c == '\n') sb.Append("\\n");
                else if (c == '\r') sb.Append("\\r");
                else if (c == '\t') sb.Append("\\t");
                else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            }
            return sb.ToString();
        }

        // Метка времени (мс от Unix epoch) — для маркеров.
        private static long UnixNow()
        {
            return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        }
    }
}
