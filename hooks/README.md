# Протокол моста «игра ↔ OpenTranslator»

OpenTranslator поднимает HTTP-сервер на `127.0.0.1:<порт>` (по умолчанию 37883, как у оригинала).
Игровой хук — это код внутри запущенной игры, который шлёт сюда строки и получает перевод.

Адрес моста для хуков: env `OT_BRIDGE` (ставит launch.js при запуске — сервер может
жить на другом порту); все хуки читают его с фолбэком на `http://127.0.0.1:37883`.

## Эндпоинт перевода

```
POST /api/game/translate
Content-Type: application/json

{ "text": " originally", "from": "ja", "to": "ru", "gameExe": "C:\\games\\Game.exe" }
```

Ответ:

```
{ "translated": "перевод", "cached": false, "engine": "google", "active": true }
```

- `from`/`to` необязательны — берутся из настроек (по умолчанию ja→ru).
- `gameExe` необязателен, но с ним перевод кэшируется в `data/trs/<sha1(exe)>.json`
  (аналог TrsData.bin у оригинала, но читаемый JSON): повторный запуск той же
  игры не переводит одни и те же строки заново.
- Если сессия не запущена (`active: false`), перевод всё равно выполняется —
  «Начать перевод» включает только счётчик и лог (аналог Calling count).
- Если движок недоступен, в ответе будет `error`, а `translated` — оригинал,
  чтобы игра не ломалась.

## Счётчик обращений

Каждый запрос к `/api/game/translate` увеличивает счётчик сессии (аналог
«Calling count» у оригинала). UI на вкладке «Перевод» показывает его вживую.

## Как писать хук (общий принцип)

1. Хук живёт внутри игры (скрипт движка: .rpy для Ren'Py, js для NW.js/RPG Maker
   MV/MZ, DLL для остальных — как `Tool/loaders` у оригинала).
2. При инициализации хук знает путь к своему exe (`gameExe`) — он уже есть
   в аргументах запуска или вычисляется из расположения игры.
3. На каждую строку диалога: `POST /api/game/translate`, заменить отображаемый
   текст на `translated`.
4. Кэшировать у себя не обязательно — мост кэширует сам по `gameExe`.

## Референс (Ren'Py)

См. `hooks/renpy_example.rpy` — скрипт, который подключается к мосту и
переводит диалоги. Подключение: положить в папку игры `game/` и добавить
`init python:` вызов в `script.rpy` (или запустить через StartWithTool.bat).

## Локаль

Игры с JA-only локалью иногда сами проверяют локаль: region-гейты,
locale-плагины, кодировка текста. Оригинал решал это LocaleEmulator/
mini_chcp (подмена системной кодовой страницы CP932). Здесь — то же
самое, но через env процесса игры, per-engine (код: `server/locale.js`):

| Движок | Механизм |
|---|---|
| MV/MZ | env `OT_FORCE_LOCALE=ja` → JS-хук (`hooks/mv/ot_hook.js`) до загрузки main.js подменяет `navigator.language`/`userLanguage`/`languages` на `ja-JP` и дописывает `?locale=ja` в URL через `history.replaceState`. Шов стоит ПЕРЕД main.js, поэтому регион-гейты плагинов видят JA-локаль с первого скрипта. |
| RGSS/mkxp | env `OT_FORCE_LOCALE=ja` + `LANG=ja_JP.UTF-8` → Ruby-хук (`hooks/rgss/ot_hook.rb`) читает флаг, логирует его в `ot_hook_boot.txt` и подставляет LANG, если сервер не успел. mkxp-z/Ruby берут кодировку из LANG. |
| Ren'Py | не нужен — перевод идёт через `renpy.exports.say` независимо от локали. |

- Env ставит сервер при запуске: `launchGame(..., extraEnv)` мёржит
  `{OT_FORCE_LOCALE, LANG}` в spawn-окружение (`server/launch.js`).
- Включение: глобально `config.forceLocaleJa` (по умолчанию `true`) или
  per-game `forceLocale` в записи библиотеки (`'ja'` = форсировать,
  `''` = выключить для этой игры).
- Движки без шова (NW.js, Ren'Py, Krkr) получают пустой env — хук
  просто не видит флага и работает как раньше. Ноль npm-зависимостей.
- Проверка шва: `tests/locale.test.js` (файлы хуков содержат шов,
  `localeEnvFor` отдаёт правильный env по движку).

## Оверлей-«плашка»

Отдельное always-on-top окно-«плашка» поверх игры с последней переведённой
строкой (аналог оверлея оригинала). Стратегия и варианты A/B —
`hooks/overlay/README.md`.

- Хранилище: `server/overlay.js` (последняя строка в памяти).
- Хук шлёт строку: `POST /api/overlay/push` `{text, gameExe?}` — при env
  `OT_OVERLAY=1` (ставит сервер в обеих launch-ветках + batch). Швы:
  MV/MZ (`translate()`), Ren'Py (`_ot_say`), RGSS (`translate()`).
  Fire-and-forget: оверлей не должен тормозить диалог.
- Окно: `public/overlay.html` — опрашивает `GET /api/overlay/last` каждые
  500 мс; открывается кнопкой «Оверлей» на вкладке «Перевод».
- Always-on-top: браузерный popup TOPMOST не гарантирует — окно помечено
  `document.title = 'OpenTranslator Overlay'`, а реальный TOPMOST крепит
  `tools/overlay-topmost.ps1` (SetWindowPos по точному тайтлу).
## Читы + AI-помощник

Оригинал: панель cheatQuickBox (пресеты/свои команды per-engine) + AI-чат.
Здесь — то же самое через файл-чит-мост (без нового протокола хуков):

- **Сервер** (`server/cheats.js`): каталог пресетов per-engine (MV:
  `$gameVariables.setValue(...)`, Ren'Py: `store.money = ...`, RGSS:
  `$game_variables[1] = ...`). API: `GET /api/cheats/presets`,
  `POST /api/cheats/apply {gameExe, preset|commands}`,
  `POST /api/cheats/clear {gameExe}`, `GET /api/cheats/active?gameExe=`.
  Файл читов — `data/cheats/<sha1(exe)>.json` (тот же ключ, что у
  trs-кэша): `{preset, engine, commands: [...], t}`.
- **Доставка**: `launch.js` кладёт путь к файлу в env `OT_CHEAT_FILE`
  процесса игры (все три места запуска: /api/launch, batch, main()).
- **Хуки**: MV-хук и Ren'Py-хук/RGSS-хук при boot читают файл и
  перепроверяют его раз в 2 секунды (интервал/поток): содержимое
  изменилось ИЛИ появился новый инстанс `$gameVariables` (новая игра/
  загрузка сейва) — исполняют команды (`eval` в странице / `exec` в
  контексте `renpy.store` / `eval` в ruby). Чит подхватывается и на
  уже запущенной игре. Ren'Py дополнительно повторяет применение на
  первом диалоге (иначе `default`-выражения игры затрут значения).
- **AI-помощник**: UI-карточка «AI» в Настройках (чат-панель, история в
  localStorage `ot.aiChat`) → `POST /api/ai/ask {text, history}` →
  `engines.aiAsk` — openai-совместимый движок из конфига
  (`engines.openai`) с системным промптом «переводчик-советник».
  Сервер stateless: история шлётся клиентом (обрезается до 12 сообщений).
- Грабли (проверено живым прогоном на Ren'Py-игре под Python 2.7):
  - `threading.Thread(daemon=True)` — kwarg появился только в Python 3.10;
    старые сборки Ren'Py падают с TypeError — ставим `.daemon = True`
    свойством.
  - Эта игра — Ren'Py на **Python 2.7** (`lib/python2.7/`, urllib2.pyo):
    `open(..., encoding=)` там нет (только `io.open`), `urllib.request`
    нет (фолбэк `urllib2` + `socket.setdefaulttimeout` для таймаутов),
    urlopen-объект не поддерживает `with` (нет `__exit__`) — читаем
    через try/finally.
  - Неймспейс init python в Ren'Py — это store игры: имена `dict`/`list`/
    `json` могут перекрываться переменными игры, и `isinstance(x, dict)`
    врёт. В хуке — явные `import __builtin__ as _B` (или `builtins`) и
    `import json as _json_mod`.
  - Доказательство применения читов: файл-маркер из процесса игры может
    не появиться (AV/launcher), а вот hello-маркер, написанный сервером,
    появляется всегда — хук включает отчёт `{applied, preset, diag}`
    в payload `POST /api/hook/hello`.
  - `renpy.config.console` нет во многих сборках — dev-меню через
    `renpy.config.developer = True`.
- Проверка: `tests/cheats.test.js` (CheatStore + API + функциональный
  прогон MV-хука в vm-песочнице + статические ассерты Py2.7-совместимости
  Ren'Py-хука), `tests/ai.test.js` (aiAsk + API + mock-движок). Живые
  прогоны 27.12.2026 на MV, Ren'Py и RGSS-играх —
  «cheat: applied 1/1» в boot-логах из процессов игр; AI-ответ через
  Strata :8090.

## Эндпоинты управления (для UI, не для хуков)

| Метод | Путь | Что делает |
|---|---|---|
| GET | `/api/config` | настройки |
| POST | `/api/config` | слить патч настроек |
| GET | `/api/library` | список игр |
| POST | `/api/library` | добавить игру `{name, exe}` |
| POST | `/api/library/remove` | удалить `{id}` |
| POST | `/api/launch` | запустить игру `{exe}` или `{id}` |
| GET | `/api/cheats/presets` | каталог пресетов читов |
| POST | `/api/cheats/apply` | применить читы `{gameExe, preset}` или `{gameExe, commands}` |
| POST | `/api/cheats/clear` | снять читы `{gameExe}` |
| GET | `/api/cheats/active` | активный чит-файл `?gameExe=` |
| POST | `/api/ai/ask` | AI-помощник `{text, history}` → openai-движок |
| POST | `/api/batch/start` | пакетный перевод: очередь `{games:[exe...], launch?}` |
| GET | `/api/batch/status` | состояние очереди пакетного перевода |
| GET | `/api/session` | состояние сессии + лог |
| POST | `/api/session` | `{action: start/stop}` |
| GET | `/api/engines/test` | проверка движка |