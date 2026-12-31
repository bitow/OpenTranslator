// ============================================================
// OpenTranslator — авто-клик «Play!» в окне «<Игра> Configuration».
//
// Зачем: часть Unity-игр собрана с PlayerSetting «Display Resolution
// Dialog» = Enabled. Такая игра при каждом запуске показывает нативное
// окно «<ProductName> Configuration» (кнопки «Play!» / «Quit», выбор
// разрешения/качества) и НЕ исполняет managed-код, пока игрок не нажмёт
// «Play!». Проверено: TestGame 1.0.0, TestGame 1.0.2 (Unity 2018.4.22,
// legacy Mono), TestGame (2018.2.14), TestGame
// (5.1.2). Окно — до Application..cctor, поэтому BepInEx-плагин (и hello
// на мост) не стартуют, пока его не закроют.
//
// Win32-флага, отключающего это окно, нет (в Unity есть только обратный
// «-show-screen-selector»), поэтому ищем окно СВОЕГО процесса
// (class #32770, visible, заголовок «... Configuration», дочерняя кнопка
// «Play!») и посылаем ей BM_CLICK. Поток фоновый (IsBackground), без
// Unity API: окно живёт на главном потоке игры, а мы лишь шлём сообщение.
// Окна нет (обычная игра) — поток молча выходит через ~60 с.
//
// Используется: BepInEx-патчером OtAutoPlay (BepInEx/patchers, зовётся
// прелоадером ДО окна) и legacy-загрузчиком OtMonoBoot.
// ============================================================
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace OpenTranslator
{
    public static class AutoPlay
    {
        // Лог хоста (BepInEx ManualLogSource.LogInfo / файл OtMonoBoot.log).
        public static Action<string> LogInfo;

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
        [DllImport("user32.dll")]
        private static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc cb, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")]
        private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")]
        private static extern int GetDlgCtrlID(IntPtr hWnd);
        [DllImport("user32.dll")]
        private static extern int GetWindowLong(IntPtr hWnd, int index);
        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentProcessId();

        private const uint BM_CLICK = 0x00F5;
        private const int POLL_MS = 200;
        private const int POLL_MAX = 300;      // ~60 с: окно появляется через 0.5–3 с
        private const int GWL_STYLE = -16;
        private const int BS_TYPEMASK = 0x0F;
        private const int BS_DEFPUSHBUTTON = 0x01;

        private static uint _pid;              // pid своего процесса
        private static bool _clicked;
        private static EnumWindowsProc _topCb; // держим делегаты от GC
        private static EnumWindowsProc _childCb;
        private static IntPtr _playButton;     // кнопка «Play» по тексту (фолбэк)
        private static IntPtr _defaultButton;  // IDOK + BS_DEFPUSHBUTTON (основной критерий)
        private static bool _started;

        public static void Start()
        {
            try
            {
                if (_started) return;
                _started = true;
                _pid = GetCurrentProcessId();
                Thread th = new Thread(Loop);
                th.IsBackground = true;
                th.Name = "OtAutoPlay";
                th.Start();
            }
            catch { /* авто-клик — не критичная функция, игру ронять нельзя */ }
        }

        private static void Loop()
        {
            try
            {
                for (int i = 0; i < POLL_MAX; i++)
                {
                    _clicked = false;
                    _playButton = IntPtr.Zero;
                    _defaultButton = IntPtr.Zero;
                    _topCb = OnTopWindow;
                    EnumWindows(_topCb, IntPtr.Zero);
                    if (_clicked)
                    {
                        Log("OtAutoPlay: clicked 'Play!' in Unity config dialog");
                        return;
                    }
                    Thread.Sleep(POLL_MS);
                }
            }
            catch { /* молча выходим */ }
        }

        // Top-level окно своего процесса: visible, class #32770 (диалог),
        // заголовок заканчивается на "Configuration" (Unity: "<Product> Configuration").
        private static bool OnTopWindow(IntPtr hWnd, IntPtr lParam)
        {
            try
            {
                if (!IsWindowVisible(hWnd)) return true;
                uint pid;
                GetWindowThreadProcessId(hWnd, out pid);
                if (pid != _pid) return true;

                StringBuilder cls = new StringBuilder(64);
                GetClassName(hWnd, cls, cls.Capacity);
                if (cls.ToString() != "#32770") return true;

                StringBuilder title = new StringBuilder(512);
                GetWindowText(hWnd, title, title.Capacity);
                string t = title.ToString();
                if (!t.EndsWith("Configuration", StringComparison.OrdinalIgnoreCase)) return true;

                // Ищем кнопку «Play» (в диалоге их две: Play и Quit).
                // Критерий основной — IDOK (id=1) + BS_DEFPUSHBUTTON: так
                // устроен ScreenSelector во всех локализациях (проверено:
                // Unity 2018 — 'Play!', Unity 5.1 (RU) — 'Играть'; у обоих
                // id=1, style=0x50010001). Текст 'Play*' — фолбэк.
                _childCb = OnChildWindow;
                EnumChildWindows(hWnd, _childCb, IntPtr.Zero);
                IntPtr btn = _defaultButton != IntPtr.Zero ? _defaultButton : _playButton;
                if (btn != IntPtr.Zero)
                {
                    PostMessage(btn, BM_CLICK, IntPtr.Zero, IntPtr.Zero);
                    _clicked = true;
                }
            }
            catch { /* одно окно не должно ломать обход остальных */ }
            return true;
        }

        private static bool OnChildWindow(IntPtr hWnd, IntPtr lParam)
        {
            try
            {
                StringBuilder cls = new StringBuilder(64);
                GetClassName(hWnd, cls, cls.Capacity);
                if (cls.ToString() != "Button") return true;

                int id = GetDlgCtrlID(hWnd);
                int style = GetWindowLong(hWnd, GWL_STYLE);
                if (id == 1 && (style & BS_TYPEMASK) == BS_DEFPUSHBUTTON)
                {
                    _defaultButton = hWnd;
                    // не прерываем обход: пусть отработает и текстовый фолбэк
                    return true;
                }

                StringBuilder text = new StringBuilder(128);
                GetWindowText(hWnd, text, text.Capacity);
                string s = text.ToString().Trim();
                if (s.StartsWith("Play", StringComparison.OrdinalIgnoreCase))
                {
                    _playButton = hWnd;
                }
            }
            catch { }
            return true;
        }

        private static void Log(string msg)
        {
            Action<string> l = LogInfo;
            if (l == null) return;
            try { l(msg); } catch { }
        }
    }
}
