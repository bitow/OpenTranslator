# OpenTranslator 0.87 — отчёт о безопасности

Дата: 01.01.2027. Проверка по коду 0.86 → 0.87 и пробам (node/HTTP, тесты).
Связанные документы: `docs/AUDIT-087.md` (§2.1), `docs/audit/087-core-security.md`,
`docs/audit/087-inspector-design.md`, `docs/AUDIT-FIXES-087.md`, `docs/TEST-REPORT-087.md`.

---

## 1. Модель угроз (как в 0.86)

OpenTranslator — локальное приложение: HTTP-сервер слушает `127.0.0.1` (порт по
умолчанию 37883), UI открывается в окне Edge/Chrome `--app` с того же origin.
Игровые хуки (страницы `file://`, `chrome-extension://…` NW.js) общаются с
сервером как bridge-клиенты, у них Origin не совпадает с origin UI.

Периметр:

1. Веб-страницы из интернета (DNS rebinding, чужие сайты, локальные HTML-файлы).
2. Импортируемые файлы (пресеты, снимки, локализация, словари, коллекции, конфигурация).
3. Пути файловой системы (файловый менеджер, обложки, BGM, экспорт, ассеты инспектора).
4. Секреты (API-ключи движков, конфигурация,токен хука).
5. Игровые хуки как «недоверенный» источник ответов.
6. **Новое в 0.87:** новый инспектор объектов и его HTTP API (`/api/inspector/*`),
   новые действия читов, автоперевод при запуске.

## 2. Изменения периметра в 0.87

- **Новые маршруты `/api/inspector/*`** (`caps`, `list`, `entity`, `relations`,
  `preview`, `check`, `activate`, `run-event`, `preset`, `asset`) — только
  same-origin: они НЕ входят в `BRIDGE_OPEN_PATHS`, запрос с чужим Origin
  получает 403 по общему Origin/Host-гварду. Тела POST читаются строго:
  `readBody(req, 256*1024, {strict:true})`, переполнение → 413 `too_large`.
  Типы сущностей ограничены whitelist (`inspTypes`; для адресации evento —
  `inspEntityTypes = inspTypes + 'event'` только с `mapId`/`eventId`).
  `conditionIds` — до 50 строк по 64 символа, `name` пресета ≤ 80.
- **Новые действия читов** (`skill.learn`, `skill.forget`, `state.add`,
  `state.remove`, `equip.set`, `actor.recover`) — добавлены в `cheatArgError`
  (server/index.js): `skillId`/`stateId` > 0, `slot`/`equipId` ≥ 0, `kind` ∈
  `'',weapon,armor`, `turns` ≥ 0; неизвестные/дробные/отрицательные id
  отбрасываются до постановки в очередь.
- **Ассеты инспектора** `/api/inspector/asset` — только файлы внутри папки игры
  из библиотеки (`fm.resolveFile`), расширения png/jpg/jpeg/webp/gif,
  `sniffMime` + `X-Content-Type-Options: nosniff`, ≤ 8 МБ, без ACAO.
- **Автоперевод при запуске** (`server/autotr.js`) — только кэш переводов
  (`data/trs/<sha1(exe)>.json`), никаких записей в папку игры; состояние задачи
  в `data/autotr/`, битый JSON = задачи нет; потолок строк 20000.
- **Мост:** `hookAuthFor(exe, req)` вместо `hookAuth` для body-эндпоинтов
  (пустой `exe` больше не обходит токен после первой верификации),
  `X-OT-Hook` в CORS-заголовках, OPTIONS-preflight bridge-путей разрешён без
  токена, `/api/game/font` добавлен в `BRIDGE_OPEN_PATHS`.
- **Очередь eval:** `setResult` принимает результат только для id из `sent`
  (иначе 404) и только от той же игры (409); общий бюджет результатов 16 МБ с
  вытеснением старых; TTL команд при `poll()`.

## 3. Находки и исправления

| ID | Критичность | Находка | Исправление | Проверка |
|---|---|---|---|---|
| F-01 | High | `hookAuth('')` → `true`: body-эндпоинты моста без `gameExe` обходили токен после верификации | `hookAuthFor(exe, req)`: без exe запрос проходит только пока ни одна игра не верифицирована; для `commands/result` exe берётся из выданной команды | `tests/hook-token-087.test.js`, `tests/inspector-security-087.test.js` |
| F-02 | High | `evalmv.setResult` принимал любой id (подмена результата), результаты без бюджета | id только из `sent` (404), чужая игра → 409, бюджет 16 МБ | `tests/security-mod-087.test.js`, `tests/inspector-security-087.test.js` |
| F-03 | Medium | Экспорт→импорт снимков терял variables/switches/items; строки без лимита | `normalizeStateInput` понимает оба формата; строка > 4000 отбрасывается (`truncated:1`), бюджет снимка 1.5 МБ; `saveSnap(opts)` с `source/auto/stateId/target` | `tests/security-mod-087.test.js` |
| F-04 | Medium | Нет серверного подтверждения/авто-снимка перед массовыми действиями инспектора | `confirm:true` обязателен; снимок перед `activate`/`run-event` сервер делает всегда; без confirm — только план, ничего не ставится в очередь | `tests/inspector-security-087.test.js`, `tests/gameinspector-087.test.js` |
| F-05 | Medium | Неполная валидация аргументов читов | `cheatArgError` расширен; `cheats/apply` — 200 команд × 2000 символов; новые act-действия валидируются | `tests/inspector-security-087.test.js`, `tests/cheat-act-086.test.js` |
| F-06 | Medium | Не-strict `readBody` на импортах рвал сокет вместо 413 | strict-чтение (256 КБ инспектор/акт, 512 КБ пресеты/cheats, 4 МБ импорты) + верхний catch отдаёт 413 `too_large` | `tests/inspector-security-087.test.js` |
| F-07 | Medium | varloc: нет лимитов длины/числа записей, `__proto__` терял запись | `orig ≤ 200`, 20000 записей/язык, reject `__proto__/constructor/prototype`, `stats`/`removeUnused`; маршрут `/api/varloc/set` отдаёт отказ | `tests/security-mod-087.test.js` |
| F-08 | Low-Med | Пресеты: `gameExe` без лимита, бюджет файла, `copy` наследовал импортный `enabled` | `gameExe ≤ 260`, бюджет 4 МБ, `copy` импортного → `source:'import', enabled:0`, декларативные `actions` (≤50, примитивы) и `kind` | `tests/security-mod-087.test.js` |
| F-09 | Low | GET-мост без `exe` | не менялось (риск низкий) | — (0.88) |
| F-10 | Low | restore/результаты без привязки к exe (legacy-пути) | частично: `commands/result` привязан; legacy-restore пресетов — 0.88 | — |
| F-11 | Low | Маршруты инспектора: whitelist, длины, снимок, коды ошибок | `inspEntityTypes`, лимиты, `inspFail` с кодами, `snapshot:true` | `tests/inspector-security-087.test.js` |
| F-12 | Low | Нет rate-limit моста | не менялось | — (0.88, `docs/TODO-088.md`) |

Дополнительно закрыты находки аудита кода 01.01.2027 (полный список —
`docs/AUDIT-FIXES-087.md`): `--launch` падал `ReferenceError: hookTokenFor is not
defined`, OPTIONS-preflight bridge-путей получал 403 после первого токена,
`GET /api/game/font` был закрыт для хуков, batch-запуск не передавал
`OT_HOOK_TOKEN`, NW.js-хук не слал токен, Ren'Py-хук использовал `dict()`/`list()`
в пространстве имён игры, `.otbak`-симлинк наружу в ФМ, i18n переводила узлы
данных игры/перевода.

## 4. Проверка новых рисков инспектора (§14 ТЗ)

| Требование | Как выполнено | Проверка |
|---|---|---|
| Не выполнять скрипты события при предпросмотре | `preview.js` — сводка команд; команды 355/655 и условия-скрипты помечаются «скрипт — не исполняется», кода в игру не ставят | `tests/gameinspector-087.test.js`, `tests/inspector-security-087.test.js` |
| Не выполнять неизвестные команды при анализе | анализ — статический разбор JSON/Marshal-данных и Ruby-кода хука без eval произвольных выражений игры | те же |
| Не запускать импортированные пресеты автоматически | импорт всегда `enabled:0`, `source:'import'`; применение только по явному действию и `confirm` в UI | `tests/security-mod-087.test.js` |
| Не доверять импортируемым ID и параметрам | whitelist типов, `posInt`, лимиты `conditionIds`, валидация args действий | `tests/inspector-security-087.test.js` |
| Валидировать команды | `cheatArgError` до очереди; act-коды инспектора — штатные действия читов | `tests/inspector-security-087.test.js` |
| Ограничивать размеры данных | `readBody` strict 256/512 КБ / 4 МБ → 413; бюджет снимков 1.5 МБ; ассеты ≤ 8 МБ | `tests/inspector-security-087.test.js`, `tests/security-mod-087.test.js` |
| Проверять принадлежность объектов текущей игре | `run-event` — только текущая карта; self-switch не текущей карты → `reason:'not_current_map'`; ассеты — только из папки игры библиотеки | `tests/gameinspector-087.test.js` |
| Опасные действия — с подтверждением | `confirm:false` = только план (ничего не меняет, не ставит в очередь); `confirm:true` = снимок + действия + перепроверка | `tests/inspector-security-087.test.js` |
| Массовая активация — со снимком | снимок создаётся сервером всегда перед `activate` (клиент не может отключить) | `tests/gameinspector-087.test.js` |
| Честный результат | `ok:true` только если нет ошибок И условия реально стали `met:true`; иначе `ok:false, partial:true` | `tests/inspector-security-087.test.js` |

## 5. Остаточный риск (перенесено в 0.88)

- Нет rate-limit для bridge-эндпоинтов (`/api/game/commands*`, `/api/overlay/*`) —
  локальная страница может засыпать сервер запросами (низкий риск, только локально).
- Legacy-пути восстановления снимка/применения пресетов не требуют серверного
  `confirm` (инспектор требует).
- Синхронные XHR/`Net::HTTP`/`urlopen` в хуках ограничены тайм-аутами (3 с / 2–4 с /
  3 с), но остаются в игровом потоке (архитектурное решение 0.85, асинхронные
  очереди — 0.88).
- Токен хука — «мягкая» схема: пока хук игры не предъявил токен, запросы этой
  игры без заголовка разрешены (совместимость со старыми хуками). Жёсткий режим —
  кандидат в 0.88.
