# Оверлей + захват окна — стратегия

## Задача

Оригинал показывает переведённые строки **оверлеем поверх окна
игры** (отдельное always-on-top окно-«плашка») и умеет **захватывать окно
игры** (скриншоты/пиксели — контур OCR-перевода для движков без хуков:
виджеты, pre-rendered текст, видео). В OpenTranslator нужно то же самое без
npm-зависимостей.

## Варианты

### A. Браузерный оверлей-окно + WebSocket/опрос строк — ВЫБРАН (основной)

Отдельное always-on-top окно-«плашка» с последней переведённой строкой:

1. Сервер держит в памяти последнюю строку (`server/overlay.js`,
   `OverlayStore`: push/get/clear).
2. Игровой хук (env-флаг `OT_OVERLAY=1`, ставит сервер при запуске
   игры в `launchGame` extraEnv) шлёт строку: `POST /api/overlay/push`
   `{text, gameExe}` — fire-and-forget, не тормозит диалог.
3. `public/overlay.html` — страница-«плашка»: опрашивает
   `GET /api/overlay/last` каждые 500 мс и показывает последнюю строку
   (по метке времени `t`). Открывается из UI кнопкой «Оверлей»
   (`window.open('/overlay.html', 'ot-overlay', 'width=560,height=160')`).
4. Always-on-top: браузерный popup сам TOPMOST не гарантирует, поэтому
   окно помечено **document.title-маркером** (`OpenTranslator Overlay`), а реальный
   TOPMOST крепит `tools/overlay-topmost.ps1` (PowerShell + Win32
   `SetWindowPos`, ищет окно по точному тайтлу). Запускать один раз после
   открытия оверлея; можно ярлыком/автостартом.

**Плюсы:** ноль зависимостей; работает для всех движков с хуками
(MV/MZ, Ren'Py, RGSS, NW, Unity-хук при желании); строка приходит уже
переведённой (нет задержки OCR); протокол простой HTTP.
**Минусы:** окно браузера не истинно прозрачно (тёмная полупрозрачная
«плашка» вместо пиксель-alpha); popup может потеряться за окном игры без
topmost-скрипта; нужен запущенный браузер.

### B. PowerShell/DXGI-захват окна игры для OCR-контура — ОТЛОЖЕН (запасной)

Захват окна игры (DXGI Desktop Duplication / PrintWindow через
P/Invoke) → OCR (Windows.Media.Ocr / Tesseract) → перевод строки →
отрисовка поверх. Это путь оригинала для «безхуковых» движков.

**Почему отложен:** (1) требует OCR-рантайм (Windows.Media.Ocr доступен
из PowerShell, но кодJA-OCR капризен; Tesseract — внешняя зависимость,
нарушает «ноль deps»); (2) задержка OCR+перевод на кадр; (3) дублирует
то, что уже дают хуки (строка известна без пикселей). Возврат к B —
если понадобится перевод игр без швов (виджет-текст, видео) или
поиск координат строк в окне. Захват-каркас: `PrintWindow`/BitBlt через
тот же PowerShell-скрипт.

## Протокол (вариант A)

| Метод | Путь | Тело | Ответ |
|---|---|---|---|
| POST | `/api/overlay/push` | `{text, gameExe?}` | `{ok, count}` |
| GET | `/api/overlay/last` | — | `{text, t, gameExe}` (до первого push: `text: null`) |
| POST | `/api/overlay/clear` | — | `{ok: true}` |

- Хук шлёт **переведённую** строку (после `/api/game/translate`), чтобы
  «плашка» дублировала именно то, что показывает игра.
- Хранилище — одна последняя строка в памяти сервера (не персистится:
  оверлей живёт пока живёт сессия перевода).
- CORS уже открыт (`Access-Control-Allow-Origin: *` в sendJson) — хуки
  с file:///chrome-extension:// origin шлют без проблем.
- Опрос (500 мс) вместо WebSocket: в проекте нет ws-библиотеки, а
  ручной upgrade+frames — оверкилл для «последняя строка». Для стриминга
  всех строк — SSE или ручной WS на http-сервере.

## Швы в хуках (env `OT_OVERLAY=1`)

| Движок | Файл | Точка |
|---|---|---|
| MV/MZ | `hooks/mv/ot_hook.js` | `translate()` → `overlayPush(dst)` (fire-and-forget fetch) |
| Ren'Py | `hooks/renpy/ot_hook.rpy` | `_ot_say` → `ot_overlay_push(what)` |
| RGSS | `hooks/rgss/ot_hook.rb` | `translate()` → `overlay_push(cached)` (в отдельном потоке) |

Флаг ставит сервер при запуске игры: `launchGame(..., { OT_BRIDGE,
OT_OVERLAY: '1' })` — обе launch-ветки `server/index.js` и batch.
Без флага хуки молчат (обратная совместимость: старые запуски не ломает).

## Проверка

- `tests/overlay.test.js`: push хранит последнюю строку (push→last
  возвращает её; второй push перезаписывает), overlay.html отдаётся
  статикой, env-флаг OT_OVERLAY=1 проходит в launchGame (stub).
- Живой прогон: UI → «Оверлей» (открывается popup) → `tools/overlay-topmost.ps1`
  (крепит TOPMOST) → запуск игры с хуком → строка появляется в «плашке».

## Файлы

- `server/overlay.js` — OverlayStore (память, ноль deps)
- `server/index.js` — эндпоинты /api/overlay/*, env OT_OVERLAY=***
- `public/overlay.html` — окно-«плашка» (title-маркер `OpenTranslator Overlay`, опрос 500 мс)
- `public/index.html` + `public/app.js` — кнопка «Оверлей» (вкладка «Перевод»)
- `tools/overlay-topmost.ps1` — реальный always-on-top через SetWindowPos
- `hooks/{mv,renpy,rgss}/…` — швы push при env OT_OVERLAY=1