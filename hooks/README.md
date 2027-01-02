# Протокол моста «игра ↔ OpenTranslator» (0.93)

OpenTranslator поднимает HTTP-сервер на `127.0.0.1:<порт>` (по умолчанию 37883).
Игровой хук — код внутри запущенной игры, который отправляет строки на мост и получает
перевод. Адрес моста хук берёт из env `OT_BRIDGE` (ставит `server/launch.js` при запуске;
порт может отличаться от 37883), с фолбэком на `http://127.0.0.1:37883`.

Документ описывает протокол хуков 0.90+, применяемый в 0.93 без изменений (версия в `hello`/`ping` — 0.93). Реализация: `hooks/mv/ot_hook.js`,
`hooks/rgss/ot_hook.rb`, `hooks/renpy/ot_hook.rpy`, `hooks/nw/ot_hook.js`,
`hooks/unity/OtHookCore.cs`, `hooks/unity/il2cpp/OtHook.cs`.

## 1. Авторизация и заголовки

- **Токен игры:** сервер выдаёт каждой игре токен `X-OT-Hook`
  (`sha256(secret + "\n" + normExe)`, секрет — `data/hook-secret`); хук читает его из
  `ot_hook_config.json` (поле `hookToken`) или аргумента/env запуска.
- **Каждый запрос хука 0.90** (кроме `OPTIONS`) несёт заголовки:
  - `X-OT-Hook: <токен>`;
  - `X-OT-Ts: <epoch, мс>`;
  - `X-OT-Nonce: <случайная строка 16+ hex>` (уникальная для запроса).
- **Регистрация:** `POST /api/hook/hello` передаёт версию (`version: "0.93"`,
  `info.version`). После `hello` от хука версии ≥ 0.90 сервер переводит игру в строгий
  режим: без валидного токена, без nonce/ts или с повтором nonce/старым ts/чужим exe —
  `403` (`missing_nonce`/`replay`).
- **Старые хуки** (< 0.90 или без версии) допускаются без токена в режиме совместимости;
  они видны в `GET /api/security/status` (`legacy[]`) и журнале. После обновления хука
  (запуск игры / `refreshInstalledHooks`) режим становится строгим. Токен в журнале не
  хранится.
- **Ограничение частоты:** token-bucket по scope (`bridge/translate`, `game/commands`,
  `overlay`, `inspector`, `cheat/fm`, `hello/ping`, `api`); превышение — `429` с
  `Retry-After` (сек) и `{"status":"rate_limit"}`. Фактические значения — в
  `server/index.js` (`rateRules`).
- **Состояние в памяти:** проверенные хуки, nonce-кэш и версии живут до перезапуска
  сервера; после рестарта хук 0.90 до нового `hello` трактуется как legacy (известное
  ограничение, см. `docs/SECURITY-REPORT-090.md`).
- CORS разрешает заголовки `Content-Type`, `X-OT-Hook`, `X-OT-Ts`, `X-OT-Nonce`.

## 2. Эндпоинты, используемые хуками

| Метод | Путь | Назначение |
|---|---|---|
| POST | `/api/game/translate` | перевод строки: `{text, from?, to?, gameExe?}` → `{translated, cached, engine, active, error?}`; при недоступном движке `translated` = оригинал + `error` |
| POST | `/api/hook/hello` | регистрация хука (`version`, `gameExe`, `info`); текущая версия 0.93 |
| GET | `/api/hook/ping` | проверка живости моста (`?version=0.93`) |
| POST | `/api/game/commands` + `/api/game/commands/result` | очередь команд/eval (MV/MZ) |
| POST | `/api/renpy/commands` + `/api/renpy/commands/result` | очередь команд Ren'Py |
| POST | `/api/renpy/vars/snapshot` | снимок простых переменных store (Ren'Py) |
| POST | `/api/game/font` | обмен шрифтами (хук забирает пакет шрифта/настройки) |
| POST | `/api/overlay/push` | последняя переведённая строка для оверлея |
| POST | `/api/overlay/toggle` | переключение оверлея (требует токен хука) |
| GET | `/api/overlay/last`, `/api/overlay/state` | чтение оверлея (окно/хук) |
| GET | `/api/mapper` | конфигурация маппера (клавиши/геймпад) |

Маршруты UI (`/api/config`, `/api/library`, `/api/inspector/*`, `/api/fm/*`,
`/api/security/*`, `/api/engine/detect`, `/api/hooks/*` и т.д.) хуками не используются;
опасные операции этих маршрутов требуют `confirm:true`, а плановые операции — одноразовый `planId` (0.93), см. `docs/SECURITY-REPORT-093.md`.

## 3. Перевод: как устроена очередь

- **Оригинал показывается сразу**, перевод запрашивается в фоне: хук отдаёт игре
  оригинальный текст и подставляет перевод, когда он приходит из кэша или моста.
- **Кэш:** сервер кэширует по игре (`data/trs/<sha1(exe)>.json`); хук дополнительно
  держит локальный кэш и негативный TTL (ошибка не кэшируется навсегда).
- **Дедупликация и пул:** одинаковые строки в полёте не дублируются; ограничение
  параллельных запросов и тайм-ауты задаются в каждом хуке (MV/MZ — пул 4, тайм-аут 12 с,
  fail TTL 3 с; RGSS — 1 воркер-поток; Ren'Py — daemon-воркер; NW.js — пул 4, кэш 5000,
  тайм-аут 15 с; Unity — 1 фоновый поток, тайм-аут 2 с, fail TTL 5 с).
- **0.93:** версия хуков 0.93; протокол без изменений; RGSS-окна обновляются по поколению переводов.
- **0.92:** сервер сам пишет переведённые строки в лог сообщений (`data/msglog/<sha1(exe)>.jsonl`) при `/api/game/translate`; хуки RGSS/MV/MZ/Ren'Py обновляют окна после прихода перевода, не дожидаясь перезапуска сцены.
- **Остаточные синхронные вызовы:** некоторые стартовые/служебные операции всё ещё ждут
  ответа синхронно с короткими тайм-аутами (ping/hello/конфиг маппера при загрузке;
  Unity `EnsureBridge` до 20 с и `PollFontScale`; MV `otEnsureBridge`; RGSS/Ren'Py
  `hello`/`mapper_load`; NW ping). Это отражено в `docs/TODO-090.md` (T-PERF10).

## 4. Читы, оверлей, локаль

- **Читы** доставляются файлом: `launch.js` кладёт путь в env `OT_CHEAT_FILE`
  (`data/cheats/<sha1(exe)>.json`); хуки MV-хук, Ren'Py и RGSS перечитывают файл раз в
  ~2 с и исполняют команды. Пресеты и история — через UI/API, не через протокол хуков.
- **Оверлей:** при `OT_OVERLAY=1` хуки шлют последнюю строку на `/api/overlay/push`
  (fire-and-forget); окно `public/overlay.html` опрашивает `/api/overlay/last`.
- **Локаль:** при `OT_FORCE_LOCALE=ja` MV/MZ-хук подменяет `navigator.language`/
  `userLanguage`/`languages` до загрузки `main.js`, RGSS-хук учитывает `LANG`; подробности
  и таблица движков — в `server/locale.js` и `tests/locale.test.js`.
- **Маппер:** хук периодически читает привязки (`GET /api/mapper`) и применяет их в игре.

## 5. Установка и удаление хуков

- Хуки ставятся при запуске игры из приложения (`server/launch.js`); бэкапы и манифест
  обновляются безопасно (`ot_hook_manifest.json`, ротация `.otbak.<ts>`), токен
  сохраняется в `ot_hook_config.json`.
- Удалить изменения одной игры: `RemoveOpenTranslator.bat` в её папке
  (`tools/remove-from-game.js` → `launch.uninstallTool`) либо `POST /api/hooks/remove`
  с `confirm:true` (`dryRun` для предполётной проверки). Восстанавливаются только «наши»
  файлы с проверкой SHA-256, обновлённые оригиналы игры не перезаписываются.

## 6. Отладка

- `GET /api/security/status` — хуки (версия, `verified`, `legacy`, счётчики запросов и
  отказов), лимиты по умолчанию, статистика событий; `GET /api/security/events` —
  последние события; `GET /api/hooks/status` — установленные хуки.
- `data/logs/events.jsonl` — журнал событий безопасности (синхронная запись, ротация
  256 КБ, см. `docs/SECURITY-REPORT-090.md`).
- Примеры совместимых хуков: `hooks/renpy_example.rpy`, `tests/mv-hook.test.js`,
  `tests/nw-hook.test.js`.
