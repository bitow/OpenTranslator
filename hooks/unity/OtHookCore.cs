// ============================================================
// OpenTranslator — общее ядро Unity Mono-хука.
//
// Одна и та же логика для двух хостов:
//   • Plugin.cs / OtHook.dll         — BepInEx-плагин (Awake/Update);
//   • legacy/OtMonoBoot.cs / OtMonoBoot.dll — минимальный Doorstop-загрузчик
//     для очень старых Unity (<= 5.2, <Exe>_Data/mainData), где
//     BepInEx-прелоадер падает нативно в mono.dll (см. README).
//
// Что делает ядро:
//   1. OnLoaded(): строка-маркер в лог хоста, файл-маркер
//      <MarkerDir>/ot_hook_ok.json и POST /api/hook/hello на мост (сервер
//      пишет <game>/ot_hook_ok.json — контракт hooks/README.md).
//   2. Tick(dt): ленивые Harmony-патчи `TMPro.TMP_Text.text` и
//      `UnityEngine.UI.Text.text` (сеттер — синхронный перевод через мост,
//      геттер — подмена из кэша); повтор ~2 мин, т.к. игровые сборки
//      TMPro/UI грузятся позже.
//   2b. Шрифт (env ставит launch.js/index.js):
//      • OT_FONT_SCALE — масштаб размера в процентах 50..200 (дефолт 100 —
//        не вмешиваемся). Патчим сеттер/геттер `fontSize` у TMPro.TMP_Text
//        (float) и UnityEngine.UI.Text (int): сеттер запоминает исходный
//        размер инстанса и отдаёт оригиналу масштабированный; геттер
//        возвращает сохранённый оригинал (read-modify-write не накапливает).
//        Плюс страховка в сеттере text: prefab-тексты (fontSize приходит из
//        сериализованных данных, сеттер fontSize игрой не зовётся) получают
//        масштаб один раз на инстанс (карта «инстанс -> оригинал», записи
//        со СЛАБОЙ ссылкой WeakReference — без утечки UI-объектов).
//        Свойства не виртуальные — Harmony патчит сам метод, поэтому сеттер
//        ловится независимо от того, выставлен ли fontSize до или после text.
//      • Живая смена масштаба: Tick (Update плагина / тик legacy-загрузчика)
//        раз в ~2 с делает GET {OT_BRIDGE}/api/game/font?gameExe=<exe> и при
//        изменении fontScale обновляет static scale и ПЕРЕПРИМЕНЯЕТ
//        fontSize = orig * newScale ко всем уже пропатченным текстам.
//      • OT_FONT_FILE (или <MarkerDir>/OtFont.ttf) — TTF-файл для подмены
//        шрифта TMP: TMP_FontAsset.CreateFontAsset(string fontFilePath,...)
//        (есть в TMP 2.1+/3.x; статический, вызывается через рефлексию,
//        без compile-time ссылок на TMPro). Старые TMP (только
//        CreateFontAsset(Font)) и UGUI Text (UnityEngine.Font из файла не
//        создаётся) — шрифт остаётся игровым (честное ограничение).
//   3. Мост: POST {OT_BRIDGE}/api/game/translate {text, gameExe} ->
//      {translated} (env ставит launch.js; фолбэк — 127.0.0.1:37883).
//
// Хост задаёт: LogInfo (куда писать строки), MarkerDir (куда класть
// локальный маркер), VersionString, HostLabel.
//
// ВАЖНО (legacy Mono): никаких `lock (...)` — компилятор C# против .NET 4
// mscorlib разворачивает lock в Monitor.Enter(Object, Boolean&), которого
// в mscorlib 2.0 legacy-рантайма Unity НЕТ (проверено: Cinderella 5.1.2
// Mono 2.6 и TestGame/TestGame/TestGame 2018.4 legacy Mono
// 2.0.50727 — MissingMethodException, а в плагине он молча съедался
// try/catch и перевод не работал). Поэтому — только Monitor.Enter(Object)/
// Monitor.Exit в try/finally (есть во всех Mono 2.x).
// ============================================================
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Threading;
using HarmonyLib;

namespace OpenTranslator
{
    public static class OtHookCore
    {
        // Адрес моста по умолчанию (порт оригинального Ot).
        public const string DefaultBridge = "http://127.0.0.1:37883";

        // --- настройки хоста ---
        public static Action<string> LogInfo;              // лог (BepInEx/файл)
        public static string MarkerDir;                    // <game>/BepInEx/plugins
        public static string VersionString = "0.0.0";
        public static string HostLabel = "BepInEx plugin"; // в строке "OtHook: loaded ..."

        // Краткий кэш «оригинал -> перевод» (постоянный кэш — на мосту).
        private static readonly Dictionary<string, string> _cache = new Dictionary<string, string>();
        private static readonly object _cacheLock = new object();
        // 0.90: кэп кэша (FIFO), фоновая очередь перевода и негативный TTL.
        // Всё под _cacheLock (Monitor, без lock — legacy Mono 2.0).
        private const int CacheMax = 5000;
        private const string HookVersion = "0.93";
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
        [ThreadStatic]
        private static bool _applyingText; // 0.90: наш ре-сет из Tick не уходит в очередь
        // 0.90: bridge/hookToken из ot_hook_config.json (как MV/NW).
        private static string _cfgBridge = "";
        private static string _cfgToken = "";
        private static bool _cfgLoaded;

        // Harmony-инстанс и уже пропатченные типы (патчим по мере загрузки сборок).
        private static Harmony _harmony;
        private static readonly HashSet<string> _patched = new HashSet<string>();

        // Типы-цели перехвата текста (имена для AccessTools.TypeByName).
        private static readonly string[] _textTypes = new string[]
        {
            "TMPro.TMP_Text",        // TextMeshPro (основной путь VN)
            "UnityEngine.UI.Text",   // UGUI Text (legacy-сборки)
        };

        private static float _elapsed;
        private static bool _patchingDone;
        private static float _nextPatchAt;
        private static int _patchRounds;
        private static int _translateCount;
        // Типы с пропатченным сеттером text — для периодического обхода уже
        // созданных текстов (FindObjectsOfType): текст, выставленный ДО того,
        // как Harmony успел повесить патч (Awake/Start первой сцены, сплэш,
        // интро-подписи), иначе так и остался бы непереведённым.
        private static readonly List<Type> _textTypeList = new List<Type>();
        private static float _nextSweepAt = 1.5f;

        // ---- Шрифт: масштаб размера (OT_FONT_SCALE) и подмена шрифта TMP ----
        // Масштаб — проценты 50..200 из env OT_FONT_SCALE (ставит launch.js:
        // server/index.js передаёт fontCfg.fontScale). 100% или env нет —
        // не вмешиваемся (патчи fontSize всё равно вешаются, но значение не
        // меняют — это нужно для живой смены масштаба через мост).
        // volatile: масштаб пишется из Tick (в legacy-загрузчике — фоновый
        // поток), читается в перехватчиках на главном потоке игры.
        private static bool _fontScaleLoaded;
        private static volatile float _fontScale = 1f;
        // Следующий опрос моста /api/game/font (по _elapsed, раз в ~2 с).
        private static float _nextFontPollAt = 2f;

        // TMP-шрифт из файла (env OT_FONT_FILE или <MarkerDir>/OtFont.ttf):
        // создаётся лениво и один раз на процесс; ошибки не роняют игру.
        private static bool _fontAssetTried;
        private static object _fontAsset;    // TMPro.TMP_FontAsset или null
        private static string _fontFilePath; // "" — не задан / файла нет
        private static readonly Dictionary<string, PropertyInfo> _fontProps = new Dictionary<string, PropertyInfo>();
        private static readonly object _fontLock = new object();
        // Диагностика шрифта для маркера <MarkerDir>/ot_hook_font.json (лог
        // BepInEx буферизуется и теряется при убийстве процесса — маркер
        // пишется сразу).
        private static string _fontMarkerPatches = "";
        private static string _fontMarkerAsset = "";
        // Счётчик срабатываний prefix'ов fontSize (доказательство, что патч
        // реально ловит сеттеры в игре; пишется в ot_hook_font.json).
        private static int _fontScaleHits;
        // Последний пример масштабирования (оригинал -> масштаб) для маркера.
        private static string _fontMarkerLast = "";

        // Оригинальный (немасштабированный) fontSize по инстансу текста:
        // список записей со СЛАБОЙ ссылкой WeakReference на компонент (иначе
        // карта «инстанс -> оригинал» держала бы все тексты вечно и текла).
        // Нужен, чтобы: (а) геттер отдавал исходный размер, (б) масштабирование
        // при установке текста (prefab-тексты, где сеттер fontSize не зовётся)
        // применялось один раз и не накапливалось при повторных set_text,
        // (в) живая смена масштаба пере-применяла orig * newScale к уже
        // пропатченным текстам. WeakReference (не generic) — есть в mscorlib 2.0.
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
        [ThreadStatic]
        private static bool _reenteringFontScale;

        // ---- Точка входа хоста: плагин загружен / загрузчик стартовал ----
        // ВАЖНО: никаких фоновых потоков и Harmony-патчей здесь: BepInEx 5
        // стартует плагины из статического конструктора UnityEngine.Application,
        // и запуск Thread.Start + TypeByName/Harmony-патчи параллельно с
        // инициализацией Unity/XUnity (ReiPatcher) давали случайные нативные
        // краши на старте (Mono loader race, exit 0xC0000005).
        // В OnLoaded — только лог, маркер и hello (главный поток, синхронно);
        // Harmony-патчи — на главном потоке в Tick() (Update плагина).
        public static void OnLoaded()
        {
            LoadConfig();     // 0.90: bridge/hookToken из ot_hook_config.json
            EnsureBridge();   // прямой запуск: мост не поднят — поднимаем сервер сами
            Log("OtHook: loaded (version " + VersionString + ", stage 18b) — " + HostLabel + " alive");
            float fs = FontScale();
            if (fs != 1f)
                Log("OtHook: font scale " + ((int)Math.Round(fs * 100f)) + "% (OT_FONT_SCALE) — fontSize patches enabled");
            else
                Log("OtHook: font scale 100% (OT_FONT_SCALE) — fontSize не трогаем");
            FontFile(); // резолвим путь шрифта заранее (лог + маркер)
            WriteFontMarker();
            WriteOkMarker();
            SendHello();
        }

        // Патчинг завершён (все типы найдены или вышло время попыток) —
        // legacy-загрузчику, чтобы остановить свой тик-поток.
        public static bool PatchingDone
        {
            get { return _patchingDone; }
        }

        // Шаг патчинга по времени (вызывает хост: Update плагина —
        // Time.unscaledDeltaTime; legacy-загрузчик — свой тик 0.5 с).
        public static void Tick(float dt)
        {
            try
            {
                _elapsed += dt;
                if (!_patchingDone && _elapsed >= _nextPatchAt)
                {
                    _nextPatchAt = _elapsed + 0.5f;
                    _patchingDone = PatchStep();
                }
                // Живая смена масштаба шрифта: раз в ~2 с опрос моста
                // (только GET; при неизменном fontScale — ничего не делаем).
                if (_elapsed >= _nextFontPollAt)
                {
                    _nextFontPollAt = _elapsed + 2f;
                    PollFontScale();
                }
                // Обход уже существующих текстов: строки, выставленные до
                // патча (первая сцена/интро), переводим при ближайшем тике.
                if (_elapsed >= _nextSweepAt)
                {
                    _nextSweepAt = _elapsed + 1.5f;
                    SweepTexts();
                }
                // 0.90: применить переводы, пришедшие из фонового воркера
                // (weak-ссылки на текстовые компоненты; только главный поток).
                ApplyReadyTranslations();
            }
            catch { /* перехват не должен ронять игру */ }
        }

        // Перевести уже показанные TMP_Text/UI.Text, если их строки ещё не в
        // кэше (или в кэше есть перевод, но поле всё ещё оригинальное).
        // FindObjectsOfType через рефлексию: compile-time ссылок на UnityEngine
        // у ядра нет (один файл для Mono/IL2CPP/legacy).
        private static void SweepTexts()
        {
            try
            {
                List<Type> types;
                Monitor.Enter(_textTypeList);
                try
                {
                    if (_textTypeList.Count == 0) return;
                    types = new List<Type>(_textTypeList);
                }
                finally { Monitor.Exit(_textTypeList); }
                Type objType = AccessTools.TypeByName("UnityEngine.Object");
                if ((object)objType == null) return;
                MethodInfo find = null;
                MethodInfo[] ms = objType.GetMethods(BindingFlags.Public | BindingFlags.Static);
                for (int i = 0; i < ms.Length; i++)
                {
                    MethodInfo m = ms[i];
                    if (m.Name != "FindObjectsOfType") continue;
                    ParameterInfo[] ps = m.GetParameters();
                    if (ps != null && ps.Length == 1 && ps[0].ParameterType == typeof(Type)) { find = m; break; }
                }
                if ((object)find == null) return;
                foreach (Type t in types)
                {
                    PropertyInfo prop = t.GetProperty("text", BindingFlags.Public | BindingFlags.Instance);
                    if ((object)prop == null || !prop.CanRead || !prop.CanWrite) continue;
                    Array objs = null;
                    try { objs = find.Invoke(null, new object[] { t }) as Array; } catch { objs = null; }
                    if (objs == null) continue;
                    // 0.90: лимит объектов за проход (T-13), без HTTP в sweep.
                    int limit = objs.Length;
                    if (limit > 500) limit = 500;
                    for (int i = 0; i < limit; i++)
                    {
                        object o = objs.GetValue(i);
                        if (o == null) continue;
                        string cur = null;
                        try { cur = prop.GetValue(o, null) as string; } catch { cur = null; }
                        if (string.IsNullOrEmpty(cur) || IsRussian(cur)) continue;
                        string tr = CachedTranslate(cur);
                        if (tr != null)
                        {
                            // уже переведено (кэш) — переставляем только если отличается
                            if (tr != cur)
                            {
                                try { prop.SetValue(o, tr, null); } catch { /* объект мог удалиться */ }
                            }
                        }
                        else
                        {
                            // 0.90: промах — в фоновую очередь (без HTTP в главном потоке).
                            RequestTranslate(cur, o);
                        }
                    }
                }
            }
            catch { /* обход не должен ронять игру */ }
        }

        // Один проход патчинга по списку типов (на главном потоке).
        // Возвращает true, когда все типы пропатчены или вышло время попыток.
        private static bool PatchStep()
        {
            _patchRounds++;
            bool allDone = true;
            foreach (string typeName in _textTypes)
            {
                bool done;
                Monitor.Enter(_patched);
                try { done = _patched.Contains(typeName); }
                finally { Monitor.Exit(_patched); }
                if (done) continue;
                if (TryPatch(typeName))
                {
                    Monitor.Enter(_patched);
                    try { _patched.Add(typeName); }
                    finally { Monitor.Exit(_patched); }
                }
                else
                {
                    allDone = false;
                }
            }
            if (allDone) return true;
            return _patchRounds >= 240; // ~2 минуты при шаге 0.5 с
        }

        // Патч свойства "text" одного типа: сеттер (лог + мост) + геттер (подмена).
        // Возвращает true, если тип найден и хотя бы один патч повесился.
        private static bool TryPatch(string typeName)
        {
            try
            {
                Type t = AccessTools.TypeByName(typeName);
                // (object)t == null, а не t == null: в .NET 4 у Type есть
                // operator==, и C# вяжет `t == null` к Type.op_Equality —
                // в mscorlib 2.0 legacy-Mono его нет (MissingMethodException,
                // молча съедался catch → патчи не вешались). Приведение к
                // object даёт обычный ceq.
                if ((object)t == null) return false; // сборка ещё не загружена
                EnsureHarmony();
                MethodInfo setter = AccessTools.PropertySetter(t, "text");
                MethodInfo getter = AccessTools.PropertyGetter(t, "text");
                // (object)... != null — у MethodInfo в .NET 4 тоже есть
                // operator!=, которого нет в mscorlib 2.0 legacy-Mono.
                bool okSetter = false, okGetter = false;
                if ((object)setter != null)
                {
                    _harmony.Patch(setter,
                        prefix: new HarmonyMethod(typeof(OtHookCore).GetMethod("OnSetText", BindingFlags.NonPublic | BindingFlags.Static)));
                    okSetter = true;
                }
                if ((object)getter != null)
                {
                    _harmony.Patch(getter,
                        postfix: new HarmonyMethod(typeof(OtHookCore).GetMethod("OnGetText", BindingFlags.NonPublic | BindingFlags.Static)));
                    okGetter = true;
                }
                Log("OtHook: patched " + typeName + ".text (setter=" + okSetter + ", getter=" + okGetter + ")");
                if (okSetter)
                {
                    Monitor.Enter(_textTypeList);
                    try { if (!_textTypeList.Contains(t)) _textTypeList.Add(t); }
                    finally { Monitor.Exit(_textTypeList); }
                }
                // Масштаб размера шрифта: отдельные патчи сеттера/геттера fontSize.
                // Ставим ВСЕГДА (даже при 100%): живая смена масштаба через мост
                // должна подхватывать уже созданные тексты; при 100% префиксы
                // лишь запоминают оригинал и значение не меняют.
                bool okFont = false;
                try { okFont = PatchFontSize(t, typeName); }
                catch { okFont = false; }
                return okSetter || okGetter || okFont;
            }
            catch
            {
                return false; // типа нет / сигнатура не совпала — повторим в следующем цикле
            }
        }

        // Патч свойства fontSize одного типа (TMPro.TMP_Text — float,
        // UnityEngine.UI.Text — int): prefix сеттера умножает value на
        // масштаб, postfix геттера делит обратно. Свойства не виртуальные,
        // но Harmony патчит сам метод — сеттер ловится при любом порядке
        // выставления fontSize/text.
        private static bool PatchFontSize(Type t, string typeName)
        {
            MethodInfo setter = AccessTools.PropertySetter(t, "fontSize");
            MethodInfo getter = AccessTools.PropertyGetter(t, "fontSize");
            bool okSetter = false, okGetter = false;
            if ((object)setter != null)
            {
                ParameterInfo[] ps = setter.GetParameters();
                Type pt = (ps != null && ps.Length > 0) ? ps[0].ParameterType : null;
                string prefixName = null;
                if (object.ReferenceEquals(pt, typeof(int))) prefixName = "OnSetFontSizeInt";
                else if (object.ReferenceEquals(pt, typeof(float))) prefixName = "OnSetFontSizeFloat";
                if (prefixName != null)
                {
                    MethodInfo prefix = typeof(OtHookCore).GetMethod(prefixName, BindingFlags.NonPublic | BindingFlags.Static);
                    if ((object)prefix != null)
                    {
                        _harmony.Patch(setter, prefix: new HarmonyMethod(prefix));
                        okSetter = true;
                    }
                }
            }
            if ((object)getter != null)
            {
                Type rt = getter.ReturnType;
                string postfixName = null;
                if (object.ReferenceEquals(rt, typeof(int))) postfixName = "OnGetFontSizeInt";
                else if (object.ReferenceEquals(rt, typeof(float))) postfixName = "OnGetFontSizeFloat";
                if (postfixName != null)
                {
                    MethodInfo postfix = typeof(OtHookCore).GetMethod(postfixName, BindingFlags.NonPublic | BindingFlags.Static);
                    if ((object)postfix != null)
                    {
                        _harmony.Patch(getter, postfix: new HarmonyMethod(postfix));
                        okGetter = true;
                    }
                }
            }
            Log("OtHook: patched " + typeName + ".fontSize (setter=" + okSetter + ", getter=" + okGetter +
                ", scale=" + ((int)Math.Round(FontScale() * 100f)) + "%)");
            Monitor.Enter(_fontLock);
            try { _fontMarkerPatches = _fontMarkerPatches + typeName + ":setter=" + okSetter + ",getter=" + okGetter + ";"; }
            finally { Monitor.Exit(_fontLock); }
            WriteFontMarker();
            return okSetter || okGetter;
        }

        private static void EnsureHarmony()
        {
            if (_harmony == null)
                _harmony = new Harmony("ru.opentranslator.unityhook");
        }

        // Префикс сеттера text (0.90): только кэш + фоновая очередь перевода.
        // ref string value — подменяем аргумент ДО оригинального setter'а: и
        // UnityEngine.UI.Text, и TMPro.TMP_Text рисуют из своего поля/m_text,
        // поэтому подмены только на геттере (OnGetText) для рендера мало.
        // В главном потоке НЕТ HTTP: промах кэша → RequestTranslate (dedupe,
        // 1 фоновый Thread + Monitor), перевод применит Tick по weak-ссылкам.
        private static void OnSetText(object __instance, ref string value)
        {
            try
            {
                EnsureFontSizeScaled(__instance); // prefab-тексты: масштаб fontSize один раз на инстанс
                ApplyFont(__instance); // подмена шрифта TMP (если задан OT_FONT_FILE/OtFont.ttf)
                if (string.IsNullOrEmpty(value)) return;
                if (_applyingText) return; // наш ре-сет перевода из Tick
                if (IsRussian(value)) return; // уже переведено — не гоняем через мост
                string cached;
                if (TryGetCached(value, out cached))
                {
                    if (!string.IsNullOrEmpty(cached) && cached != value) value = cached;
                    return;
                }
                // 0.90: промах — оригинал показываем сразу, перевод в фоне.
                RequestTranslate(value, __instance);
                int n = Interlocked.Increment(ref _translateCount);
                if (n % 25 == 1)
                    Log("OtHook: bridge translate requests: " + n);
            }
            catch { /* перехват не должен ронять игру */ }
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
            Monitor.Enter(_cacheLock);
            try
            {
                if (_cache.TryGetValue(text, out cached)) return true;
            }
            finally { Monitor.Exit(_cacheLock); }
            cached = null;
            return false;
        }

        // 0.90: поставить строку в фоновую очередь перевода (dedupe по
        // _trInflight, негативный TTL _failUntil 5 с). Без HTTP в вызывающем
        // потоке. instance — weak-ссылка для применения перевода в Tick.
        private static void RequestTranslate(string text, object instance)
        {
            if (string.IsNullOrEmpty(text)) return;
            if (IsRussian(text)) return;
            string dummy;
            if (TryGetCached(text, out dummy)) return;
            bool startWorker = false;
            Monitor.Enter(_cacheLock);
            try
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
            finally { Monitor.Exit(_cacheLock); }
            if (startWorker)
            {
                try { _trWorker.Start(); }
                catch
                {
                    Monitor.Enter(_cacheLock);
                    try { _trWorker = null; } finally { Monitor.Exit(_cacheLock); }
                }
            }
        }

        // Один фоновый поток: HttpWebRequest POST с тайм-аутом 2000 мс.
        // Успех → _cache + _readyTexts; ошибка → _failUntil (TTL 5 с),
        // оригинал в кэш НЕ пишется (F-04).
        private static void TranslateWorkerLoop()
        {
            while (true)
            {
                string text = null;
                Monitor.Enter(_cacheLock);
                try
                {
                    while (_trQueue.Count == 0)
                    {
                        if (!Monitor.Wait(_cacheLock, 1000))
                        {
                            // периодически подчищаем протухшие TTL
                            if (_failUntil.Count > 1000) _failUntil.Clear();
                        }
                    }
                    text = _trQueue[0];
                    _trQueue.RemoveAt(0);
                }
                catch { text = null; }
                finally { Monitor.Exit(_cacheLock); }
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
                Monitor.Enter(_cacheLock);
                try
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
                finally { Monitor.Exit(_cacheLock); }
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

        // Главный поток (Tick): применить готовые переводы к компонентам,
        // которые ждали эту строку (weak-ссылки; сеттер получает уже
        // переведённый текст и не уходит в очередь повторно).
        private static void ApplyReadyTranslations()
        {
            List<string> ready = null;
            Monitor.Enter(_cacheLock);
            try
            {
                if (_readyTexts.Count > 0)
                {
                    ready = new List<string>(_readyTexts);
                    _readyTexts.Clear();
                }
            }
            finally { Monitor.Exit(_cacheLock); }
            if (ready == null) return;
            List<PendingText> snapshot;
            Monitor.Enter(_cacheLock);
            try
            {
                snapshot = new List<PendingText>(_pendingTexts);
            }
            finally { Monitor.Exit(_cacheLock); }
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
                        PropertyInfo prop = inst.GetType().GetProperty("text", BindingFlags.Public | BindingFlags.Instance);
                        if ((object)prop == null || !prop.CanWrite) continue;
                        _applyingText = true;
                        try { prop.SetValue(inst, dst, null); }
                        finally { _applyingText = false; }
                    }
                    catch { /* объект мог удалиться */ }
                }
            }
            Monitor.Enter(_cacheLock);
            try
            {
                // выкидываем мёртвые/уже применённые записи (кэш уже содержит
                // перевод — повторно не нужны)
                for (int i = _pendingTexts.Count - 1; i >= 0; i--)
                {
                    PendingText pt = _pendingTexts[i];
                    bool dead = false;
                    try { dead = pt.Target.Target == null; } catch { dead = true; }
                    string d2;
                    if (dead || (TryGetCachedNoLock(pt.Original, out d2))) _pendingTexts.RemoveAt(i);
                }
                if (_pendingTexts.Count > 2000) _pendingTexts.RemoveRange(0, _pendingTexts.Count - 2000);
            }
            finally { Monitor.Exit(_cacheLock); }
        }
        private static bool TryGetCachedNoLock(string text, out string cached)
        {
            cached = null;
            return _cache.TryGetValue(text, out cached);
        }

        // ---- Перевод через мост ----
        // 0.90: публичный перевод — только кэш/фоновая очередь (без сетевого
        // вызова в вызывающем потоке). Возвращает текущий кэш или оригинал.
        public static string Translate(string text)
        {
            if (string.IsNullOrEmpty(text)) return text;
            string cached;
            if (TryGetCached(text, out cached)) return cached;
            RequestTranslate(text, null);
            return text;
        }

        // ---- Шрифт: масштаб размера (OT_FONT_SCALE) ----

        // Масштаб из env OT_FONT_SCALE: проценты 50..200 (дефолт/мусор — 100%).
        // Читается один раз; значение 1.0 = не вмешиваемся.
        private static float FontScale()
        {
            if (!_fontScaleLoaded)
            {
                _fontScaleLoaded = true;
                float s = 1f;
                try
                {
                    string v = Environment.GetEnvironmentVariable("OT_FONT_SCALE");
                    int pct;
                    if (!string.IsNullOrEmpty(v) &&
                        int.TryParse(v.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out pct) &&
                        pct >= 50 && pct <= 200)
                    {
                        s = pct / 100f;
                    }
                }
                catch { s = 1f; }
                _fontScale = s;
            }
            return _fontScale;
        }

        // Prefix сеттера fontSize (TMPro.TMP_Text, float). value — то, что
        // ставит игровой код (исходный размер): запоминаем его в карте
        // инстанса и отдаём оригинальному сеттеру масштабированное значение.
        // Повторные set с исходным размером дают тот же масштаб; геттер
        // возвращает сохранённый оригинал, поэтому read-modify-write
        // (`fontSize += 2`) не накапливает масштаб.
        private static void OnSetFontSizeFloat(object __instance, ref float value)
        {
            try
            {
                if (_reenteringFontScale) return; // наш ре-сет уже масштабированного значения
                float s = FontScale();
                float original = value;
                // Запоминаем оригинал ВСЕГДА (даже при 100%): тогда живая смена
                // масштаба сможет пере-применить новый размер к этому инстансу.
                if ((object)__instance != null) RememberFontSizeFloat(__instance, original);
                if (s == 1f) return; // 100% — значение не меняем
                float scaled = original * s;
                if (scaled < 1f) scaled = 1f;
                value = scaled;
                _fontMarkerLast = "TMP " + original.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                if (Interlocked.Increment(ref _fontScaleHits) == 1) WriteFontMarker();
            }
            catch { /* перехват не должен ронять игру */ }
        }

        // Prefix сеттера fontSize (UnityEngine.UI.Text, int).
        private static void OnSetFontSizeInt(object __instance, ref int value)
        {
            try
            {
                if (_reenteringFontScale) return;
                float s = FontScale();
                int original = value;
                if ((object)__instance != null) RememberFontSizeInt(__instance, original);
                if (s == 1f) return;
                int scaled = (int)Math.Round((double)original * s);
                if (scaled < 1) scaled = 1;
                value = scaled;
                _fontMarkerLast = "UI " + original.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                if (Interlocked.Increment(ref _fontScaleHits) == 1) WriteFontMarker();
            }
            catch { /* перехват не должен ронять игру */ }
        }

        // Postfix геттера fontSize: отдаём сохранённый исходный размер, чтобы
        // игровой код видел то же значение, что сам ставил.
        private static void OnGetFontSizeFloat(object __instance, ref float __result)
        {
            try
            {
                if (FontScale() == 1f) return;
                float original;
                if (TryGetFontSizeFloat(__instance, out original)) __result = original;
            }
            catch { }
        }

        private static void OnGetFontSizeInt(object __instance, ref int __result)
        {
            try
            {
                if (FontScale() == 1f) return;
                int original;
                if (TryGetFontSizeInt(__instance, out original)) __result = original;
            }
            catch { }
        }

        // Масштабирование fontSize при установке текста: ловит prefab-тексты,
        // у которых fontSize приходит из сериализованных данных (сеттер
        // fontSize игрой не вызывается). Один раз на инстанс: если размер уже
        // учтён (сеттером или предыдущим set_text) — ничего не делаем.
        // Оригинал запоминаем и при 100% (без изменения размера) — чтобы
        // живая смена масштаба потом пере-применила размер к этому инстансу.
        private static void EnsureFontSizeScaled(object instance)
        {
            try
            {
                if ((object)instance == null) return;
                if (_reenteringFontScale) return;
                if (FontSizeTracked(instance)) return;
                Type t = instance.GetType();
                PropertyInfo prop = FindFontSizeProperty(t);
                if ((object)prop == null || !prop.CanRead || !prop.CanWrite) return;
                object cur = null;
                try { cur = prop.GetValue(instance, null); } catch { return; }
                float s = FontScale();
                if (cur is float)
                {
                    float original = (float)cur;
                    float scaled = original * s;
                    if (scaled < 1f) scaled = 1f;
                    if (s != 1f && scaled != original)
                    {
                        _reenteringFontScale = true;
                        try { prop.SetValue(instance, scaled, null); }
                        catch { return; }
                        finally { _reenteringFontScale = false; }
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
                        _reenteringFontScale = true;
                        try { prop.SetValue(instance, scaled, null); }
                        catch { return; }
                        finally { _reenteringFontScale = false; }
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
            string key = (object)t == null ? "" : (t.FullName != null ? t.FullName : t.Name);
            Monitor.Enter(_fontLock);
            try
            {
                PropertyInfo cached;
                if (_fontSizeProps.TryGetValue(key, out cached)) return cached;
            }
            finally { Monitor.Exit(_fontLock); }
            PropertyInfo found = null;
            try
            {
                PropertyInfo p = t.GetProperty("fontSize", BindingFlags.Public | BindingFlags.Instance);
                if ((object)p != null && p.CanRead && p.CanWrite) found = p;
            }
            catch { found = null; }
            Monitor.Enter(_fontLock);
            try { _fontSizeProps[key] = found; }
            finally { Monitor.Exit(_fontLock); }
            return found;
        }

        private static bool FontSizeTracked(object instance)
        {
            if ((object)instance == null) return false;
            Monitor.Enter(_fontSizeLock);
            try { return FindFontRecLocked(instance) != null; }
            finally { Monitor.Exit(_fontSizeLock); }
        }

        // Поиск записи по ссылке на инстанс (линейно: живых текстов в сцене
        // обычно сотни; мёртвые записи вычищаются периодически).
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
            if ((object)instance == null) return;
            Monitor.Enter(_fontSizeLock);
            try { RememberLocked(instance, original, 0, false); }
            finally { Monitor.Exit(_fontSizeLock); }
        }

        private static void RememberFontSizeInt(object instance, int original)
        {
            if ((object)instance == null) return;
            Monitor.Enter(_fontSizeLock);
            try { RememberLocked(instance, 0f, original, true); }
            finally { Monitor.Exit(_fontSizeLock); }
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
            if ((object)instance == null) return false;
            Monitor.Enter(_fontSizeLock);
            try
            {
                FontRec rec = FindFontRecLocked(instance);
                if (rec == null || rec.IsInt) return false;
                original = rec.OrigFloat;
                return true;
            }
            finally { Monitor.Exit(_fontSizeLock); }
        }

        private static bool TryGetFontSizeInt(object instance, out int original)
        {
            original = 0;
            if ((object)instance == null) return false;
            Monitor.Enter(_fontSizeLock);
            try
            {
                FontRec rec = FindFontRecLocked(instance);
                if (rec == null || !rec.IsInt) return false;
                original = rec.OrigInt;
                return true;
            }
            finally { Monitor.Exit(_fontSizeLock); }
        }

        // Число живых записей (WeakReference.Target != null) — диагностика.
        private static int FontRecCount()
        {
            Monitor.Enter(_fontSizeLock);
            try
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
            finally { Monitor.Exit(_fontSizeLock); }
        }

        // ---- Живая смена масштаба шрифта (GET /api/game/font) ----

        // Опрос моста из Tick (Update плагина / тик legacy-загрузчика) раз в
        // ~2 с. При изменении fontScale — обновляем static scale и
        // пере-применяем размеры к уже пропатченным текстам. Неизменный
        // масштаб — тишина (без записи маркера и логов).
        private static void PollFontScale()
        {
            try
            {
                string exe = GameExe();
                string url = BridgeBase() + "/api/game/font?gameExe=" + Uri.EscapeDataString(exe == null ? "" : exe);
                string resp = HttpGet(url, 600);
                int pct;
                if (!TryExtractJsonInt(resp, "fontScale", out pct)) return;
                if (pct < 50 || pct > 200) return;
                int cur = (int)Math.Round(FontScale() * 100f);
                if (pct == cur) return; // не изменился — не спамим
                _fontScale = pct / 100f;
                Log("OtHook: font scale changed live: " + cur + "% -> " + pct + "% (bridge)");
                ReapplyFontScale();
                WriteFontMarker();
            }
            catch { /* мост недоступен — попробуем в следующий раз */ }
        }

        // Пере-применение масштаба: fontSize = orig * newScale (TMP — float,
        // UI.Text — int с округлением). Живые инстансы — из _fontRecs
        // (WeakReference.Target), мёртвые пропускаем; ре-entrance guard не
        // даёт сеттер-префиксу умножить значение второй раз.
        private static void ReapplyFontScale()
        {
            FontRec[] snapshot;
            Monitor.Enter(_fontSizeLock);
            try
            {
                PruneFontRecsLocked();
                snapshot = _fontRecs.ToArray();
            }
            finally { Monitor.Exit(_fontSizeLock); }
            float s = FontScale();
            int applied = 0;
            for (int i = 0; i < snapshot.Length; i++)
            {
                FontRec rec = snapshot[i];
                object inst = null;
                try { inst = rec.Target.Target; } catch { }
                if ((object)inst == null) continue;
                try
                {
                    PropertyInfo prop = FindFontSizeProperty(inst.GetType());
                    if ((object)prop == null || !prop.CanRead || !prop.CanWrite) continue;
                    if (rec.IsInt)
                    {
                        int scaled = (int)Math.Round((double)rec.OrigInt * s);
                        if (scaled < 1) scaled = 1;
                        _reenteringFontScale = true;
                        try { prop.SetValue(inst, scaled, null); }
                        catch { continue; }
                        finally { _reenteringFontScale = false; }
                        _fontMarkerLast = "UI~ " + rec.OrigInt.ToString(CultureInfo.InvariantCulture) + "->" + scaled.ToString(CultureInfo.InvariantCulture);
                    }
                    else
                    {
                        float scaled = rec.OrigFloat * s;
                        if (scaled < 1f) scaled = 1f;
                        _reenteringFontScale = true;
                        try { prop.SetValue(inst, scaled, null); }
                        catch { continue; }
                        finally { _reenteringFontScale = false; }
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
        // моста плоский; Newtonsoft/System.Text.Json в игровых Mono нет.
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

        // ---- Шрифт: подмена TMP-шрифта из TTF-файла (OT_FONT_FILE) ----

        // Путь к TTF: env OT_FONT_FILE (ставит сервер/пользователь), иначе
        // <MarkerDir>/OtFont.ttf (кладёт installUnityHook из data/fonts).
        private static string FontFile()
        {
            if (_fontFilePath != null) return _fontFilePath;
            string f = "";
            try
            {
                string env = Environment.GetEnvironmentVariable("OT_FONT_FILE");
                if (!string.IsNullOrEmpty(env))
                {
                    if (File.Exists(env)) f = env;
                    else Log("OtHook: font: OT_FONT_FILE не найден: " + env);
                }
            }
            catch { }
            if (string.IsNullOrEmpty(f))
            {
                try
                {
                    if (!string.IsNullOrEmpty(MarkerDir))
                    {
                        string cand = Path.Combine(MarkerDir, "OtFont.ttf");
                        if (File.Exists(cand)) f = cand;
                    }
                }
                catch { }
            }
            _fontFilePath = f;
            if (!string.IsNullOrEmpty(f))
                Log("OtHook: font: файл шрифта " + f + " — TMP-подмена включена");
            return _fontFilePath;
        }

        // Подмена font у TMP_Text: созданный из файла TMP_FontAsset ставим
        // каждому TMP-тексту при установке текста (если ещё не стоит).
        private static void ApplyFont(object instance)
        {
            try
            {
                if ((object)instance == null) return;
                if (string.IsNullOrEmpty(FontFile())) return;
                object asset = GetOrCreateTmpFontAsset();
                if ((object)asset == null) return;
                PropertyInfo prop = FindTmpFontProperty(instance.GetType());
                if ((object)prop == null) return;
                object cur = null;
                try { cur = prop.GetValue(instance, null); } catch { cur = null; }
                if (object.ReferenceEquals(cur, asset)) return;
                prop.SetValue(instance, asset, null);
            }
            catch { /* подмена шрифта — не критична */ }
        }

        // Свойство font у TMP-типа (не UnityEngine.UI.Text, у того font —
        // UnityEngine.Font). Кэш по имени типа (в т.ч. null — не TMP).
        private static PropertyInfo FindTmpFontProperty(Type t)
        {
            string key = (object)t == null ? "" : (t.FullName != null ? t.FullName : t.Name);
            Monitor.Enter(_fontLock);
            try
            {
                PropertyInfo cached;
                if (_fontProps.TryGetValue(key, out cached)) return cached;
            }
            finally { Monitor.Exit(_fontLock); }
            PropertyInfo found = null;
            try
            {
                bool isTmp = false;
                Type cur = t;
                while ((object)cur != null)
                {
                    if (cur.FullName == "TMPro.TMP_Text" || cur.Name == "TMP_Text") { isTmp = true; break; }
                    cur = cur.BaseType;
                }
                if (isTmp)
                {
                    PropertyInfo p = t.GetProperty("font", BindingFlags.Public | BindingFlags.Instance);
                    if ((object)p != null && p.CanWrite && (object)p.PropertyType != null &&
                        p.PropertyType.Name == "TMP_FontAsset")
                        found = p;
                }
            }
            catch { found = null; }
            Monitor.Enter(_fontLock);
            try { _fontProps[key] = found; }
            finally { Monitor.Exit(_fontLock); }
            return found;
        }

        // Ленивое создание TMP_FontAsset из файла (один раз на процесс).
        // TMP_FontAsset.CreateFontAsset(string fontFilePath, ...) — статический
        // метод TMP 2.1+/3.x (в старых TMP только CreateFontAsset(Font) —
        // тогда честно логируем и оставляем игровой шрифт).
        private static object GetOrCreateTmpFontAsset()
        {
            if (_fontAssetTried) return _fontAsset;
            try
            {
                string file = FontFile();
                if (string.IsNullOrEmpty(file)) return null;
                Type fa = AccessTools.TypeByName("TMPro.TMP_FontAsset");
                if ((object)fa == null) return null; // сборка ещё не загружена — попробуем позже
                _fontAssetTried = true;
                MethodInfo creator = FindCreateFontAssetFromFile(fa);
                if ((object)creator == null)
                {
                    Log("OtHook: font: TMP_FontAsset.CreateFontAsset(string fontFilePath, ...) не найден — подмена шрифта пропущена (старая TMP)");
                    SetFontAssetStatus("no-path-overload");
                    return null;
                }
                object[] a = BuildCreateFontAssetArgs(creator, file);
                object asset = InvokeCreateFontAsset(creator, a);
                if ((object)asset == null)
                {
                    Log("OtHook: font: TMP_FontAsset.CreateFontAsset вернул null — шрифт не подменён");
                    SetFontAssetStatus("null");
                    return null;
                }
                _fontAsset = asset;
                Log("OtHook: font: TMP dynamic font asset создан из " + file);
                SetFontAssetStatus("created");
                return _fontAsset;
            }
            catch (Exception ex)
            {
                _fontAssetTried = true;
                Exception inner = ex.InnerException != null ? ex.InnerException : ex;
                string msg = inner.Message;
                string trace = inner.StackTrace != null ? inner.StackTrace.Replace("\r", "").Replace("\n", " | ") : "";
                if (trace.Length > 700) trace = trace.Substring(0, 700);
                try { Log("OtHook: font: создание TMP_FontAsset не удалось: " + msg + " @ " + trace); } catch { }
                SetFontAssetStatus("failed: " + msg + " @ " + trace);
                return null;
            }
        }

        // Статус подмены шрифта для ot_hook_font.json ("created" / "failed: ...").
        private static void SetFontAssetStatus(string status)
        {
            Monitor.Enter(_fontLock);
            try { _fontMarkerAsset = status; }
            finally { Monitor.Exit(_fontLock); }
            WriteFontMarker();
        }

        // Вызов TMP_FontAsset.CreateFontAsset с обходом отсутствующего ресурса
        // «TMP Settings»: часть игр собрана без него, и TMP_Settings.instance == null
        // → CreateFontAssetInstance падает NRE в get_clearDynamicDataOnBuild().
        // На время вызова подставляем пустой ScriptableObject-инстанс TMP_Settings
        // в статическое поле s_Instance (get_instance тогда сразу возвращает его),
        // после вызова возвращаем прежнее значение (обычно null).
        private static object InvokeCreateFontAsset(MethodInfo creator, object[] args)
        {
            FieldInfo sField = null;
            object prev = null;
            bool swapped = false;
            try
            {
                Type st = AccessTools.TypeByName("TMPro.TMP_Settings");
                if ((object)st != null)
                {
                    FieldInfo fi = st.GetField("s_Instance", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public);
                    if ((object)fi != null)
                    {
                        sField = fi;
                        prev = fi.GetValue(null);
                        if ((object)prev == null)
                        {
                            object dummy = CreateScriptableObject(st);
                            if ((object)dummy != null)
                            {
                                fi.SetValue(null, dummy);
                                swapped = true;
                                Log("OtHook: font: TMP Settings отсутствует в игре — временный пустой инстанс для CreateFontAsset");
                            }
                        }
                    }
                }
                return creator.Invoke(null, args);
            }
            finally
            {
                if (swapped && (object)sField != null)
                {
                    try { sField.SetValue(null, prev); } catch { }
                }
            }
        }

        // ScriptableObject.CreateInstance(Type) через рефлексию (OtHookCore
        // компилируется и в legacy-загрузчике без UnityEngine-ссылки).
        private static object CreateScriptableObject(Type t)
        {
            try
            {
                Type so = AccessTools.TypeByName("UnityEngine.ScriptableObject");
                if ((object)so == null) return null;
                MethodInfo[] methods = so.GetMethods(BindingFlags.Public | BindingFlags.Static);
                foreach (MethodInfo m in methods)
                {
                    if (m.Name != "CreateInstance") continue;
                    ParameterInfo[] ps = m.GetParameters();
                    if (ps == null || ps.Length != 1) continue;
                    if (!object.ReferenceEquals(ps[0].ParameterType, typeof(Type))) continue;
                    return m.Invoke(null, new object[] { t });
                }
            }
            catch { }
            return null;
        }

        // Ищем перегрузку CreateFontAsset(string fontFilePath, ...): первый
        // параметр string и это путь к файлу (не familyName — имя системного
        // шрифта). Предпочитаем самую полную (9 параметров: с AtlasPopulationMode).
        private static MethodInfo FindCreateFontAssetFromFile(Type fontAssetType)
        {
            MethodInfo best = null;
            int bestScore = -1;
            try
            {
                MethodInfo[] methods = fontAssetType.GetMethods(BindingFlags.Public | BindingFlags.Static);
                foreach (MethodInfo m in methods)
                {
                    if (m.Name != "CreateFontAsset") continue;
                    ParameterInfo[] ps = m.GetParameters();
                    if (ps == null || ps.Length == 0) continue;
                    if (!object.ReferenceEquals(ps[0].ParameterType, typeof(string))) continue;
                    string p0 = (ps[0].Name != null ? ps[0].Name : "").ToLowerInvariant();
                    bool filePath = p0.IndexOf("file") >= 0 || ps.Length >= 5;
                    if (!filePath) continue;
                    int score = ps.Length;
                    if (p0.IndexOf("file") >= 0) score += 100;
                    if (score > bestScore) { bestScore = score; best = m; }
                }
            }
            catch { }
            return best;
        }

        // Аргументы CreateFontAsset(string fontFilePath, faceIndex, samplingPointSize,
        // atlasPadding, renderMode, atlasWidth, atlasHeight[, atlasPopulationMode,
        // enableMultiAtlasSupport]) — по именам параметров (дефолты TMP: 90/9/1024/1024,
        // SDFAA, Dynamic). Неизвестные параметры получают безопасные дефолты.
        private static object[] BuildCreateFontAssetArgs(MethodInfo m, string file)
        {
            ParameterInfo[] ps = m.GetParameters();
            object[] a = new object[ps.Length];
            for (int i = 0; i < ps.Length; i++)
            {
                Type pt = ps[i].ParameterType;
                string pn = (ps[i].Name != null ? ps[i].Name : "").ToLowerInvariant();
                if (i == 0 && object.ReferenceEquals(pt, typeof(string))) { a[i] = file; continue; }
                if (object.ReferenceEquals(pt, typeof(int)))
                {
                    if (pn == "faceindex") a[i] = 0;
                    else if (pn == "samplingpointsize") a[i] = 90;
                    else if (pn == "atlaspadding") a[i] = 9;
                    else if (pn == "atlaswidth") a[i] = 1024;
                    else if (pn == "atlasheight") a[i] = 1024;
                    else a[i] = 0;
                }
                else if (object.ReferenceEquals(pt, typeof(bool))) a[i] = true;
                else if (pt.IsEnum)
                {
                    if (pn == "rendermode") a[i] = EnumValue(pt, "SDFAA", 0);
                    else if (pn == "atlaspopulationmode") a[i] = EnumValue(pt, "Dynamic", 0);
                    else a[i] = EnumValue(pt, null, 0);
                }
                else if (object.ReferenceEquals(pt, typeof(string))) a[i] = null;
                else a[i] = null;
            }
            return a;
        }

        // Значение enum по имени (null/ошибка — fallback как int).
        private static object EnumValue(Type enumType, string name, int fallback)
        {
            try
            {
                if (!string.IsNullOrEmpty(name)) return Enum.Parse(enumType, name, true);
            }
            catch { }
            try { return Enum.ToObject(enumType, fallback); }
            catch { return null; }
        }

        // ---- Вспомогательное ----

        private static void Log(string msg)
        {
            Action<string> l = LogInfo;
            if (l == null) return;
            try { l(msg); } catch { /* лог не должен ломать хук */ }
        }

        // Путь к exe игры: env OT_GAME_EXE (ставит launch.js), иначе argv[0].
        // ВАЖНО: НЕ Process.GetCurrentProcess().MainModule — на Mono 2.6
        // (Unity 5.1, TestGame) это роняет процесс нативно, без
        // исключения (проверено зондом: лог обрывается на MainModule).
        private static string GameExe()
        {
            string exe = Environment.GetEnvironmentVariable("OT_GAME_EXE");
            if (!string.IsNullOrEmpty(exe)) return exe;
            try
            {
                string[] args = Environment.GetCommandLineArgs();
                if (args != null && args.Length > 0 && !string.IsNullOrEmpty(args[0]) &&
                    args[0].EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                    return args[0];
            }
            catch { }
            return "";
        }

        // 0.90: bridge/hookToken из ot_hook_config.json (как MV/NW): прямой
        // запуск на нестандартном порте и токен для X-OT-Hook.
        private static void LoadConfig()
        {
            if (_cfgLoaded) return;
            _cfgLoaded = true;
            try
            {
                string d2 = "";
                try { d2 = AppDomain.CurrentDomain.BaseDirectory ?? ""; } catch { }
                string d1 = MarkerDir ?? "";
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

        // Токен хука: env OT_HOOK_TOKEN (ставит launch.js) или hookToken из
        // ot_hook_config.json. Пусто — заголовок не шлём (мягкая схема).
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

        // 0.90: X-OT-Ts (epoch мс) и X-OT-Nonce (hex ≥16) на всех запросах.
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
                string d1 = MarkerDir ?? "";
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
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(BridgeBase() + "/api/hook/ping?version=" + HookVersion);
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


        // Маркер жизни рядом с dll: <MarkerDir>/ot_hook_ok.json.
        private static void WriteOkMarker()
        {
            try
            {
                if (string.IsNullOrEmpty(MarkerDir)) return;
                string json = "{\"t\":" + UnixNow() +
                    ",\"exe\":\"" + Escape(GameExe()) + "\"" +
                    ",\"plugin\":\"OpenTranslator Hook\"" +
                    ",\"version\":\"" + Escape(VersionString) + "\"" +
                    ",\"bridge\":\"" + Escape(BridgeBase()) + "\"" +
                    ",\"local\":true}";
                File.WriteAllText(Path.Combine(MarkerDir, "ot_hook_ok.json"), json, new UTF8Encoding(false));
            }
            catch { /* маркер — не критичен */ }
        }

        // Диагностический маркер шрифта рядом с dll: <MarkerDir>/ot_hook_font.json.
        // Пишется по мере готовности (OnLoaded, патчи fontSize, статус TMP-шрифта):
        // {"t":..,"engine":"unity","scale":150,"fontFile":"..","fontAsset":"created",
        //  "patches":"TMPro.TMP_Text:setter=True,getter=True;.."}
        private static void WriteFontMarker()
        {
            try
            {
                if (string.IsNullOrEmpty(MarkerDir)) return;
                string patches, asset, last;
                Monitor.Enter(_fontLock);
                try { patches = _fontMarkerPatches; asset = _fontMarkerAsset; last = _fontMarkerLast; }
                finally { Monitor.Exit(_fontLock); }
                string json = "{\"t\":" + UnixNow() +
                    ",\"engine\":\"unity\"" +
                    ",\"scale\":" + ((int)Math.Round(FontScale() * 100f)) +
                    ",\"fontFile\":\"" + Escape(FontFile()) + "\"" +
                    ",\"fontAsset\":\"" + Escape(asset) + "\"" +
                    ",\"patches\":\"" + Escape(patches) + "\"" +
                    ",\"hits\":" + _fontScaleHits +
                    ",\"tracked\":" + FontRecCount() +
                    ",\"last\":\"" + Escape(last) + "\"}";
                File.WriteAllText(Path.Combine(MarkerDir, "ot_hook_font.json"), json, new UTF8Encoding(false));
            }
            catch { /* маркер — не критичен */ }
        }

        // hello на мост: сервер пишет <game>/ot_hook_ok.json + логирует.
        private static void SendHello()
        {
            try
            {
                string body = "{\"exe\":\"" + Escape(GameExe()) + "\",\"info\":{" +
                    "\"plugin\":\"OpenTranslator Hook\"," +
                    "\"version\":\"" + HookVersion + "\"," +
                    "\"engine\":\"unity\"," +
                    "\"t\":" + UnixNow() + "}}";
                HttpPost(BridgeBase() + "/api/hook/hello", body, 2000);
            }
            catch { /* мост может не успеть стартовать — не фатально */ }
        }

        // Синхронный POST (короткий таймаут; перехват не должен ждать вечно).
        // 0.90: X-OT-Hook (токен) + X-OT-Ts/X-OT-Nonce на всех запросах.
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
        // Zero-deps: в игровых Mono нет Newtonsoft, а ответ моста плоский.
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
