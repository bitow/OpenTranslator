# Аудит: безопасность, файловый менеджер, маппер, overlay, библиотека, хранение данных

Объект: `OpenTranslator`, каталог `OpenTranslator`.
Метод: статический разбор кода + прогон `node tests/security.test.js`, `node tests/fm.test.js` (оба — `ok`, exit 0). Сервер на постоянных данных не запускался.
Снимок: `server/index.js` sha1 `65302280b7fd` (3598 стр.), `server/fm.js` `2de09b118700`, `server/mapper.js` `e4ce5a0d1a8c`, `server/overlay.js` `0af6777dcc1d`, `server/library.js` `b663fa788e8d`, `server/config.js` `a163f429ba47`, `public/app.js` `e686258750e3` (6172 стр.), `public/overlay.html` `4e2fab54c3e5`.
Примечание: `server/index.js` и `public/app.js` во время аудита правились параллельно (несколько ревизий за сессию; к моменту записи отчёта `index.js` — уже sha1 `5ac7cba9a61c`, 3723 стр., `app.js` — `26be5459c04d`, 6173 стр.). Номера строк `index.js`/`app.js` даны по снимку выше; проверенные на последней ревизии находки (Origin-гейт, `BRIDGE_OPEN_PATHS`, `/api/hook/hello`, состав `/api/fm/*`, отсутствие restore/copy в `fm.js`) не изменились — сместились только номера строк (примерно +50 в начале файла, +50…+120 в середине/конце). Ориентир — имена маршрутов/функций, указанные рядом с номерами. Для `fm.js`, `mapper.js`, `overlay.js`, `library.js`, `config.js`, `themes.js`, `background.js`, `bgm.js`, `covers.js`, `errorreport.js`, `appwindow.js`, `trs.js`, `launch.js` номера строк стабильны (файлы не менялись).

---

## 1. Таблица модулей

| Модуль | Статус | Реализовано | Проблемы | План исправления |
|---|---|---|---|---|
| `server/fm.js` (525 стр.) | рабочее, с замечаниями | Песочница = каталог игры из библиотеки (`rootFor`), `normalizeRel`/`assertInside`/`safePath`, list/readText/readBase64/resolveFile/write(+`.otbak`)/rename/mkdir/remove(→`.trash/`)/search/archives; архивы xp3/pak/pck/wolf — только чтение | Нет восстановления из `.trash`, копирования, записи в архивы; `write` не атомарен; бэкап копирует файл целиком без лимита (fm.js:291); `safePath` обходится «висячей» симлинкой (fm.js:91-96 → 295); проверка лимита записи архива после полной загрузки в память (fm.js:503); wolf читается целиком (fm.js:453, 493); `.trash`/`.otbak` мусорят папку игры, не чистятся | Добавить `restore`/`purge`/`copy`/`move`; `write` через tmp+rename; лимит на бэкапируемый файл; проверка размера записи архива до чтения (по индексу); потоковое чтение wolf; ротация `.otbak`/`.trash` |
| Безопасность: Host/Origin, `BRIDGE_OPEN_PATHS` (`server/index.js:322-342, 922-943`) | частично | Bind только `127.0.0.1` (3492); Host ∈ {127.0.0.1, localhost, [::1]} (922-924); Origin = свой (сверка порта с `req.socket.localPort`, 928) либо отсутствует; чужой http(s) Origin → 403 (933-935); OPTIONS 204; ACAO-эхо своему Origin (312, 938); bridge-пути открыты `chrome-extension://`/`file://` | Нет аутентификации вообще: запрос без Origin (любой локальный процесс) проходит везде (933 — условие требует непустой `origin`); Origin `null` (sandboxed iframe любой веб-страницы) и любой `chrome-extension://` проходят для bridge-путей (931-935); пустой Host не проверяется (922); bridge `/api/hook/hello` пишет файл в произвольный каталог (2299); bridge `/api/game/commands* и /api/renpy/commands*` — чтение/подмена очередей (2918-2935, 3168-3181); `/api/overlay/push и /api/overlay/toggle` — подмена оверлея (1825-1842); `/api/mapper` GET — чтение привязок; `sendJson` без `nosniff` (304-317) | Ввести сессионный токен (генерится при старте, раздаётся только UI-странице через тот же origin), обязательный для всех `/api/*`, кроме минимального bridge-набора; bridge-пути: требовать секрет из env хука (`OT_BRIDGE_TOKEN`), не доверять `Origin: null`/любому расширению без токена; `/api/hook/hello` — писать только в каталог из библиотеки; добавить `nosniff` в `sendJson` |
| `readBody`/лимиты (`server/index.js:240-300`) | рабочее | Сборка Buffer'ов, JSON.parse один раз, объект-только тело; дефолт 4 МБ; `strict` — 413 с дочитыванием и потолком 4×; прочие лимиты: cover 16 МБ (1359), bgm 36 МБ (1556), trs/import 32 МБ (2316), collections/import 16 МБ (2613), error-report 14 МБ (3106), backgrounds 8 МБ (3047), locate 1 МБ (1100) | Не-strict переполнение → `req.destroy()` + `resolve({})` (261-268): клиент получает обрыв сокета вместо 413, обработчик исполняется с пустым телом; нет проверки `Content-Length` до чтения; нет ограничения параллельных крупных загрузок (память ≤ лимит × N); `/api/fm/write` использует дефолтные 4 МБ при `maxWrite` = 4 МБ (фактический потолок ниже, 280 fm.js vs 242 index.js) | Единый `readBodyStrict` для всех POST с 413; pre-check `Content-Length`; семафор на N крупных тел; согласовать лимит fm/write с лимитом тела (например тело 6 МБ при записи 4 МБ) |
| `server/library.js` (145) | рабочее | `data/library.json`; `add/update/remove/list/get`; слияние с диском при `save()` (53-68, защита от устаревшего процесса); атомарная запись tmp+rename (71-74); при битом файле — `.corrupt` + пустой список (38-44) | Нет валидации схемы при `load()` (любой массив); `id` не проверяется на уникальность; `cover` хранится inline (base64 до ~12 МБ) → рост `library.json` и полная перезапись на каждый `save()`; `_removed` растёт в памяти без очистки; нет поля версии/миграций; смена регистра пути/`exe` не контролируется | Валидация записей при загрузке (отбрасывать/чинить), вынести обложки в `data/covers/` (ссылка в записи), лимит на размер `cover`, поле `v` + миграции, очистка `_removed` по завершении save |
| `server/config.js` (179) | рабочее | `data/config.json`; `DEFAULTS`; `deepMerge` с защитой от `__proto__/constructor/prototype` (89-102); `get/set(dotPath)`; `mergePatch`; атомарная запись (146-158); битый файл → `.corrupt` + дефолты (138-142) | `mergePatch` без whitelist и валидации типов (171-177) → в файл попадает что угодно (`port: "abc"` ломает `listen`, `overlay.opacity: 500`); нет блокировки между процессами (рестарт поднимает новый процесс до выхода старого, 3423-3441 → возможна потеря последнего патча); `deepMerge` не ограничивает глубину/размер; нет версии схемы | Whitelist ключей + типизация при `mergePatch` (или JSON-схема), нормализация `overlay`/`background` внутри `Config.set`, файл-блокировка (`.lock`) или single-writer, поле `schemaVersion` |
| `server/mapper.js` (496) | рабочее | `data/mappings.json`; действия translate-toggle/retry/next-line/copy-line/overlay-toggle (37-43); привязки key+modifiers (комбо-строка), gamepad 0..17, threshold, axes (до 4, index 0..15, sign ±1), device-handle; нормализация/валидация (198-305); атомарная запись (346-361); `devices[]` — handle-конфиги устройств | Битый JSON → молча дефолты без `.corrupt` (340); нет обнаружения конфликтов (одна клавиша/кнопка/ось на два действия) ни на сервере, ни в UI; нет профилей per-game; поле `device` в привязке хук не использует (фильтра по устройству нет); `addDevice` без ограничения числа устройств; `remove()` не валидирует action | Конфликт-детект в `set()`/`addDevice` (409 + список конфликтов), профили `profiles: {exe: {...}}` или наложение per-game, `.corrupt` при битом файле, фильтр по `device` в хуке, лимит `devices` (напр. 32) |
| `server/overlay.js` (58), `public/overlay.html` | рабочее, но хрупкое | Хранилище последней строки в памяти (`push/get/clear/count`), `visible`+`toggle` (21-33); настройки позиция/прозрачность/шрифт из `config.overlay` (1849-1858), опрос 500 мс/2 с; heartbeat UI; topmost через `tools/overlay-topmost.ps1` | Всё состояние в памяти: после рестарта сервера `visible` сбрасывается в `true`, последняя строка теряется; `push` без лимита длины текста (36-42); topmost — скрипт запускается без `-Once` (1866) и убивается таймером через 15 с (1874) → повторное закрепление не работает, ответ всегда `ok:false`; нет привязки к окну игры (позиция/размер popup 560×200 фиксированы, app.js:1831); нет реакции на смену разрешения/DPI/фуллскрин; `visible` не сохраняется в конфиг | Хранить `visible` и последнюю строку в `data/overlay.json` (или в config), лимит длины текста (напр. 8 КБ); topmost — запускать `-Once` по таймеру из UI либо ставить `-IntervalSec` и не убивать процесс (или собственная WinAPI-привязка к hwnd игры); пересчёт позиции по `screen.availLeft/availWidth` при `resize`/`screen.orientation` |
| `server/covers.js` (109) | рабочее | `sniffMime` по magic bytes (31-37), `coverCandidates` (рядом с exe + `games/<name>/`), `findCoverDataUrl`, `scanCoverImage` (глубина ≤2); MIME при отдаче — только по magic (1464 index.js) c `nosniff` | Кандидат `rec.cover` как путь читается без `realpath` (1441-1451 index.js) — симлинк внутри папки игры на файл-изображение вне её будет отдан; `scanCoverImage` читает до 2.5 МБ на кандидата синхронно; имя игры санитизируется в `coverCandidates` (63-65) — ок | Добавить `realpathSync` + `assertInside` для пути-обложки; ограничить число кандидатов скана |
| `server/bgm.js` (71) | рабочее | Скан папки игры (глубина 6, ≤500 треков, пропуск node_modules/.git), `resolveTrack` с проверкой префикса, расширения и `realpath` (55-70); Range-стрим (1508-1553 index.js); upload в `data/bgm/` с magic-проверкой (1555-1580) | `resolveTrack` сравнивает `startsWith` без учёта регистра пути (Windows) и без нормализации `realDir` при корне диска (67); upload пишет без tmp+rename (1578) → при обрыве битый файл; нет лимита числа файлов в `data/bgm/`; `/api/bgm/list` перечисляет `data/bgm` без лимита | Привести регистр к нижнему при сравнении путей; атомарная запись загрузок; лимит/ротация `data/bgm` |
| `server/background.js` (258) | рабочее | `normalizeBackground` (клампы blur 0..40, opacity 0..100, parallaxStrength 0..80, цвет/градиент по regex, имя файла через `safeName`), `safeName` (74-80), upload с magic-проверкой и добором расширения (213-241), env `OT_BG_CONFIG`/`OT_BG_IMAGE` (148-166) | `fileExistsInBgDir`/`readBackground`/`removeBackground` проверяют `full.startsWith(dir)` без разделителя (128, 198, 249) — от спасает только `safeName`; upload перезаписывает существующий файл без бэкапа и без tmp+rename (233); `/api/backgrounds/file` отдаёт `ACAO: *` (3072) — для `origins`-запросов бессмысленно (гейт выше вернёт 403), для `<img>`/CSS не нужно; data-URL в конфиге до 4 МБ (85) | Сравнение пути через `path.relative`/`isInsideDir`; атомарная запись + `.otbak`; убрать `ACAO:*` (или добавить путь в bridge-набор осознанно) |
| `server/themes.js` (261) | рабочее | `data/themes/<id>.json`; whitelist CSS-переменных + hex-валидация (64-89); `slugify` с транслитерацией; атомарная запись (179-188); `ID_RE` (42), `themeFile` (114-119); ИИ-палитра с парсингом ответа (209-254) | `loadTheme`/`listThemes` возвращают файл без повторной валидации (125-128) — правленый вручную файл может нести произвольные `vars`; `themeFile` использует `full.startsWith(dir)` (118); нет лимита числа тем; `deleteTheme` не проверяет `ID_RE` сам (через `themeFile` — ок) | Валидировать при чтении через `validateTheme`, сравнивать пути с разделителем, лимит тем (напр. 200) |
| `server/errorreport.js` (89) | рабочее | `compilePrompt` (25-50), `parseShot` (data:image/(png, jpeg или webp), base64, ≤8 МБ, 54-61), `saveReport` → `data/error-reports/<ts>.json` + скриншот (66-87) | Запись не атомарна (77, 82); два сохранения в одну мс перезапишут друг друга (`ts = Date.now()`); отчёты и скриншоты не чистятся (рост `data/error-reports`); `errorReportDir` игнорирует `dataRoot` (503 index.js) | tmp+rename, уникальный ts с суффиксом, retention (напр. 100 последних), путь от `dataRoot` |
| `server/appwindow.js` (149) | рабочее | Поиск Edge/Chrome, `--app=URL` + отдельный профиль `data/ui-profile`, активация существующего окна через CDP `/json/list` (60-82), фолбэк на браузер | Постоянный `--remote-debugging-port=37892` на 127.0.0.1 без аутентификации (54, 91-92, 98): любой локальный процесс может управлять окном UI (и через него — API); `activateExistingWindow` активирует любую страницу с `127.0.0.1:<port>` на этом порту (71) | Случайный порт + файл с портом/токеном в `data/ui-profile`, либо `--remote-debugging-pipe`; сверять URL страницы с фактическим портом сервера |
| `server/launch.js` — бэкапы сейвов (262-292) | рабочее | Копия `Save/saves/savedata/SaveData` и файлов `Save*.{rxdata,rvdata,rvdata2}`, `*.lsd/lcd/sav/ksd/kdt/kep` → `data/backups/<sha1(exe)[0..12]>/<ts>/`, хранение 5 снапшотов (288-290) | Нет маркера завершённости копии (частичный снапшот считается валидным и вытесняет старые); нет восстановления из бэкапа (только ручное копирование); ошибки копирования глотаются (285); `key` = 12 hex sha1 — коллизии маловероятны | Маркер `completed` + проверка, кнопка «Восстановить сейвы» (копия снапшота обратно), лог ошибок |

### 1.1 Покрытие тестов

| Тест | Что проверяет | Чего нет |
|---|---|---|
| `tests/security.test.js` (165 стр., проходит) | Чужой Origin → 403 на `/api/config`, `/api/library`, `/api/launch`, `/api/game/translate`; свой Origin → 200 + ACAO-эхо; `localhost:<другой порт>` → 403; `localhost:<наш порт>` → 200; **без Origin → 200** (92-93); bridge `/api/game/translate` с `chrome-extension://` — не 403; `/api/game/commands` с `Origin: null` — не 403; `/api/mv/result` чужому — 403; Host не loopback → 403; OPTIONS → 204; обложки: `data:text/html` → 404, PNG → 200 + MIME по magic + nosniff, путь вне папки → 404, файл внутри → 200; BGM чужая папка → 404; темы битый %id → 400; коллекции ReDoS → 400; статика `no-store` | Origin для `/api/fm/*`, `/api/fs/*`, `/api/overlay/*`, `/api/hook/hello`, `/api/trs/import`, `/api/collections/import`, `/api/themes/:id` (traversal), `/api/backgrounds/*`, `/api/cover/search`; запрос без заголовка Host; `Origin: null` на запись (`/api/overlay/push`, `/api/hook/hello`); запись через bridge; `/api/config` POST с мусором; крайние размеры тела |
| `tests/fm.test.js` (525 стр., проходит) | Юнит `Fm`: листинг/скрытие `.otbak`/`.trash`, нормализация слэшей, traversal (`..`, абсолют, диск, NUL), симлинк-побег (если ОС даёт создать), readText (utf8, utf-16le BOM, бинарный, лимит 2 МБ), readBase64, write (бэкап `.otbak`, base64/utf16le, лимит, кодировки), rename (в существующий → 409), mkdir, remove → `.trash/` (файл и каталог), search (регистр, лимит, truncated), архивы xp3/pak/pck (list/read/лимит записи), `archives()`, HTTP все `/api/fm/*` + коды 400/403/404/409/413, `root` без разрешения → 403 / с разрешением → 200 | Архивы **wolf** (нет в тесте), `.trash` через list/rename/delete, `download` (есть в `finish.test.js:142-146`), лимит записи тела vs `maxWrite`, неатомарность записи, «висячий» симлинк, хвостовые точки/зарезервированные имена Windows, `hideBackups=0` на `.trash`, параллельные вызовы |
| `tests/mapper.test.js` (186, статика) | Класс `Mapper` (дефолты, set/remove/reset, валидация клавиш/кнопок/имён, persist, битый JSON → дефолты), `ACTIONS`, API GET/POST, статика хуков (MV keydown/`ev.code`/getGamepads, Ren'Py/RGSS `OT_MAPPER`) и UI | Конфликты, `axes/threshold/device` через API (покрыты `mapper-devices.test.js`, 545 стр.), поведение хука при коллизии |
| `tests/overlay.test.js` (146) | `OverlayStore` push/get/clear, env `OT_OVERLAY=1` в `launchGame`, `overlay.html` (title, опрос `/api/overlay/last`), статика `/overlay.html`, `/api/overlay/push, /api/overlay/last, /api/overlay/clear` | `/api/overlay/toggle, /api/overlay/state, /api/overlay/settings` в связке, потеря состояния при рестарте, длина текста, `topmost` |
| `tests/overlay-settings.test.js` (102) | Дефолты `GET /api/overlay/settings`, `POST /api/config {overlay}`, клампы, partial-патч, наличие полей/функций в статике | Валидация при сохранении (в файл идёт сырое значение), сохранение `visible` |
| `tests/library.test.js` (34) | add/get/update/remove, round-trip, id-формат, add без exe | Слияние при save, `.corrupt`, валидация загрузки, переименование в тот же путь/смену регистра |
| `tests/config.test.js` (38) | Дефолты, save/load, round-trip, `mergePatch`, битый файл → дефолты | Защита от pollution (`__proto__`), `.corrupt`, типы значений, конкурентная запись |
| `tests/backups.test.js` (33) | `backupSaves`: копирование `Save/` и файлов сейвов, ретенция 5, игра без сейвов → `null` | Восстановление, частичный снапшот |

---

## 2. Безопасность

### 2.1 Привязка к 127.0.0.1
- `app.server.listen(port, '127.0.0.1', …)` — index.js:3492. Наружу не слушает, `0.0.0.0` нет. Ок.
- Порт берётся из `--port`/`PORT`/`config.port`/37883 (3492, 3461). Конфиг не валидирует `port` по диапазону — нецелое значение из `POST /api/config` уронит `listen` (обработчик `error` → `process.exit(1)`, 3488-3493).

### 2.2 Host
- index.js:922-924: `hostName = (req.headers.host||'').replace(/:\d+$/,'').toLowerCase()`; всё, кроме `127.0.0.1`, `localhost`, `[::1]` → 403. DNS-rebinding закрыт (тест security.test.js:104-105).
- Пустой/отсутствующий `Host` не блокируется (`if (hostName && …)`). Браузеры Host шлют всегда; сырой HTTP/1.0 — да.
- `localhost.` / `127.0.0.1.` (FQDN с точкой) → 403 (ложный отказ, редко).
- Проверка применяется только к `/api/*`; статика отдаётся при любом Host (index.js:3283-3306) — данные не чувствительны.

### 2.3 Origin
- Свой Origin: `^https?://(127.0.0.1|localhost|\[::1\])(?::(\d+))?$` и **порт = `req.socket.localPort`** (926-928). Другой порт localhost — «другое приложение» (тест 83-84). ACAO — эхо своего Origin (933-934, 312).
- Чужой `http(s)` Origin → 403 на любом `/api/*`, включая bridge (`remoteSite`, 931-935).
- **Запросы без Origin** (933: условие `origin && …`): разрешены все `/api/*`. Это штатный путь для curl/node-хуков (тест 92-93), но одновременно означает: любой локальный процесс (другое приложение, скрипт, процесс другого пользователя) получает полный доступ к API без каких-либо учётных данных.
- **`Origin: null`** (file://, sandboxed iframe с любой веб-страницы, data:) — не `remoteSite` → для bridge-путей проходит. **`chrome-extension://…`** (любое установленное расширение) — проходит для bridge-путей. Браузерные PNA-ограничения (Chrome, Local Network Access) снижают, но не устраняют вектор.
- **Другие локальные порты**: свой Origin требует точного порта; но для bridge-путей страница с `http://localhost:<иной порт>` (локальный веб-сервер игры) проходит как «не remote» (931-935).

### 2.4 Bridge-пути (`BRIDGE_OPEN_PATHS`, index.js:324-326; `isBridgeOpenPath` 329-334; `isBridgeOpenRequest` 338-342)
Открыты для `chrome-extension://`, `file://` (null), иного localhost-порта:
`/api/game/translate`, `/api/game/commands`, `/api/game/commands/result`, `/api/hook/hello`, `/api/hook/ping`, `/api/mapper` (**только GET** — POST закрыт, 339, правильно), `/api/overlay/push`, `/api/overlay/toggle`, `/api/renpy/commands`, `/api/renpy/commands/result`, `/api/renpy/vars/snapshot`.
Последствия:
- `POST /api/hook/hello` (2291-2305): при `b.exe` пишет `path.dirname(String(b.exe))/ot_hook_ok.json` с содержимым `b.info` (строки 2299-2300). Путь `exe` не сверяется с библиотекой → запись JSON-файла с фиксированным именем в любой существующий доступный на запись каталог.
- `GET /api/game/commands?gameExe=…` (2918-2922) отдаёт очередь eval-команд игры по угадываемому пути exe; `POST /api/game/commands/result` (2924-2935) подменяет результат (и `cheatLive.touch` по любому exe).
- `GET /api/renpy/commands`, `POST /api/renpy/commands/result` (3168-3181) — та же схема; `result` может обновить снимок переменных.
- `POST /api/overlay/push` (1825-1828) и `/api/overlay/toggle` (1840-1842) — чужая страница/расширение могут подменить или скрыть текст оверлея (текст вставляется через `textContent` — XSS нет).
- `GET /api/mapper` — чтение таблицы привязок (не запись).
- `/api/hook/ping` — безобидно.

### 2.5 Path traversal (`server/fm.js`)
- `normalizeRel` (56-71): `\`→`/`; запрет NUL, `^[A-Za-z]:`, ведущего `/`, сегмента `..`, любого `:` в сегменте; `.`/пустые пропускаются. Тестами покрыто (`fm.test.js:100-103`), в т.ч. `%2e%2e` по HTTP (fm.test.js:388).
- `assertInside` (74-80): `path.relative` (на Windows регистронезависим) + отказ на `..`/абсолют.
- `safePath` (84-103): `resolve(root, …)` → `assertInside` → обход вверх до первого существующего предка → `realpathSync` → `assertInside(real)`. Симлинк/джанкшн, указывающий наружу, ловится (тест 120-123).
- **Обход через «висячую» симлинку**: `fs.existsSync(cur)` (91) для битой ссылки возвращает `false` → цикл уходит к родителю (внутри корня) → проверка проходит; далее `write` (295) пишет по пути `abs`, ОС следует симлинке и создаёт файл **вне корня**. Условие: в папке игры (например, из архива) есть битая ссылка, и пользователь пишет в этот путь. Уровень: низкий (нужны права на создание симлинков/распакованный недоверенный контент).
- TOCTOU: между `safePath` и операцией путь не перепроверяется (84-103 → 171-176, 295, 344) — локальная замена на симлинк в окне.
- `rootFor` (141-163): корень — `dirname(exe)` найденной в библиотеке записи, `realpathSync` + проверка `isDirectory`; произвольный `root` — только при `allowCustomRoot`/`OT_FM_ANY_ROOT=1` (134, 143-147; 403 без разрешения — тест 398-401). Сопоставление `gameExe` — строгим `===` (151) — регистр/слэши должны совпадать.
- Особенности Windows: не блокируются зарезервированные имена (`CON`, `NUL`, `PRN`, …) и хвостовые точки/пробелы. Практический эффект: `rename('a.txt','b.txt.')`/`write('a.txt.')` при существующем `b.txt` проходят проверку `existsSync(b.abs)` (309) → `fs.renameSync` в libuv использует `MOVEFILE_REPLACE_EXISTING` → **перезапись без бэкапа**; `write` в этом случае тоже не создаст `.otbak` (290). Обратное: переименование только регистра (`game.txt` → `Game.txt`) даёт 409 (`existsSync` в Windows регистронезависим) — функциональный недочёт.
- `list`/`search` симлинки не разыменовывают (`lstatSync`, 194, 368; в списке `type:'link'`), `search` их пропускает (369). Ок.
- Архивы: `archiveList`/`archiveRead` идут через тот же `safePath` (422, 468).

### 2.6 Размеры входящих данных
- Тело: см. 1 (`readBody`, 240-300). Дефолт 4 МБ; переполнение без `strict` → обрыв сокета и `{}` (261-268). `strict` только у `/api/library/cover` (1359) и `/api/backgrounds/upload` (3047).
- Ответы: `readText`/`readBase64`/`archiveRead` — 2 МБ (fm.js:39, 228, 253, 503); `fm.download` — без лимита (168-177, 3203-3216); `/api/cover` — ≤5 МБ (1448), `/api/backgrounds/file` — ≤2.5 МБ; BGM-стрим — без лимита (Range).
- Память: `archiveRead` проверяет `data.length > max` **после** полного чтения записи (503) — сжатая запись xp3/pak/pck большого размера даёт пик памяти до проверки; `wolf.readWolfArchive` читает архив целиком (453, 493); `/api/trs/import` и `/api/collections/import` при чтении по пути делают `fs.readFileSync` без лимита (2322-2324, 2618-2620).
- Крупные лимиты тела: bgm 36 МБ (1556) → буфер + base64-копия + декод (до ~75 МБ пик), trs/import 32 МБ (2316), collections 16 МБ (2613), error-report 14 МБ (3106). Ограничения параллельных запросов нет.

### 2.7 Выполнение команд (spawn/exec/powershell)
- `spawn('powershell.exe', ['-NoProfile','-STA','-ExecutionPolicy','Bypass','-File', psPath])`, `psPath = os.tmpdir()/ot-pick-exe.ps1` (1282-1286) — **предсказуемое имя во временном каталоге**; другой локальный процесс может подменить файл до/во время запуска → исполнение чужого кода с `Bypass`. Дополнительно: файл не удаляется после; 180 с таймер (1295), `ch.kill()`.
- `spawn('powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File', tools/overlay-topmost.ps1])` без `-Once` (1866) — бесконечный цикл скрипта, убивается через 15 с (1874); ответ всегда `ok:false`.
- `spawn(process.execPath, [tools/godot-patch-build.js, '--exe', exe, '--entry', entry, …])` (1632-1642) — массив аргументов, `entry/from/to` из тела; инъекции в командную строку нет (Windows quote), но `entry`/`exe` не валидируются по содержимому; exe только проверяется `existsSync` (1633).
- `restartServerProcess` (3423-3434): `spawn(process.execPath, process.argv.slice(1) без --launch + --no-browser)` — аргументы процесса, не из запроса. Ок.
- `openBrowser` (3338-3360): `spawn('cmd.exe', ['/c','start','', url])`, url = `http://127.0.0.1:<port>` (+ `?game=<id>`); `url` не из тела запроса.
- `launchGame` (launch.js:634): env c `OT_BRIDGE`, `OT_MAPPER`, `OT_CHEAT_FILE`, `OT_BG_*`; `OT_BG_CONFIG` — JSON из конфига, длина ограничена `MAX_ENV_URL` (16000, background.js:32, 139-140).
- `/api/launch` (1654+) запускает **любой** `exe` из тела (не обязательно из библиотеки) и перед этим ставит хуки в его каталог — доступ только своему Origin (и любому локальному процессу, см. 2.3).

### 2.8 Повреждённые JSON
- `config.js:128-142`: `JSON.parse` в try; не-объект → дефолты; при исключении и не-ENOENT — копия `*.corrupt` (140) и дефолты. Ок, но оригинал затем перезапишется дефолтами при первом `save()`.
- `library.js:36-45`: `JSON.parse` в try; не-массив → `[]` (без `.corrupt` — файл-объект молча теряется); исключение → `.corrupt` + `[]`. Валидации элементов нет.
- `mapper.js:318-342`: битый JSON → дефолты **без** `.corrupt`; невалидные записи пропускаются точечно. Ок по устойчивости, потеря пользовательских привязок не диагностируется.
- `trs.js:54-63`: битый кэш → `{}` (файл будет перезаписан при следующей записи, `.corrupt` не сохраняется).
- `themes.js:125-128`: битая тема → `null` (пропуск), ок.
- `collections.js`: чтение в try (нужен просмотр — `get()` возвращает null при ошибке); запись атомарна (341-348, 398-399).
- `glossary.js`, `cheats.js`: чтение в try, запись атомарна (glossary.js:43-52, cheats.js:79-86).
- `errorreport.js`: пишет без чтения; `parseShot` строг к data-URL (55).
- `evalmv.js`/`renpyvars.js`: только память.

### 2.9 Импорт/экспорт
- `/api/trs/import` (2312-2342): тело 32 МБ; `file` — либо base64, либо **путь**: `typeof b.file === 'string' && b.file.length < 4096 && fs.existsSync(b.file)` → `JSON.parse(fs.readFileSync(b.file))` (2322-2324). Т.е. любой локальный JSON-файл читается сервером; содержимое попадает в кэш игры и выдаётся `GET /api/trs/export` (2343-2354). Пример: `file = <OT>/data/config.json` → `export` вернёт `engines.openai.apiKey`. Ограничение — только Origin/Host-гейт.
- `/api/collections/import` (2610-2632): то же самое (2618-2620), плюс приём `{collection}` или «сам документ».
- `/api/trs/export` (2343-2354): `Object.create(null)` (защита `__proto__`), отдаёт `{src: dst}`; `trs.putMany` использует `setEntry` (trs.js:32-38) — pollution нет.
- `/api/game/export-text` (2394-…): пишет копию в `data/exports/<slug>_<ts>.json` без ротации и без tmp+rename; slug из имени игры (`[^\w.-]+ → _`).
- `/api/collections/import|export` — файлы `data/collections/<id>.json`, `validId` (collections.js:65-67, 205, 449) — traversal нет.
- `/api/backgrounds/upload`: имя через `safeName`, magic-проверка; `/api/bgm/upload`: `path.basename` + санитайз (1571) + magic + `25 МБ` + уникализация имени.

### 2.10 Прочее
- `sendJson` (304-317): нет `X-Content-Type-Options: nosniff` и `Cache-Control: no-store` у API-ответов (статика — есть, 3296-3306).
- `GET /api/cover` (1427-1473): MIME только по magic bytes, `nosniff`, отказ `data:text/html` — тест 112-121. Путь-обложка ограничен папкой игры (`isInsideDir`, 1441-1451), без `realpath`.
- `GET /api/library/cover-url` (1395-1422): https, host ∈ `*.steamstatic.com`/`*.akamaihd.net` (1406), ≤3 МБ, magic; но `fetch` следует редиректам без повторной проверки хоста (1410) — теоретический обход allowlist.
- `/api/fs/list` (2257-2276): произвольный каталог (`path` из query) → `dirs` + `*.exe`; `parent`; UNC-пути допустимы (SMB). Только свой Origin. `/api/fs/drives` (2248-2256) — перебор A:–Z:.
- `/api/themes` (2981-3008): `ID_RE` + `decodeURIComponent` в try (битый % → 400, тест 141-142); `deleteTheme` через `themeFile`.
- `/api/config` GET (971) отдаёт весь `config.data`, включая `engines.openai.apiKey` — только своему Origin; но при отсутствии аутентификации читается любым локальным процессом.
- `/api/library/update` (1310-1349): валидация `fontScale` 50..200, `forceLocale` ja/off/default **до** применения; `name/args/engine` — строки без ограничения длины и без санитайза (обрезаются `trim`); `exe` меняется только через `library.update`? — нет: в списке полей `exe` не входит в `for (const k of ['name','args','engine'])` (1334) — ок.
- `/api/library/remove` (1303-1306): удаление записи без подтверждения на сервере (подтверждение — в UI, `confirmDelete`).
- `/api/library POST` (1017-1064): `b.cover` сохраняется как есть (без валидации data-URL/размера; тело 4 МБ), `b.name`/`engine` без нормализации; дубликаты по exe/похожему названию — с `force:true`.
- `/api/server/restart` (965-970): ответ 200 → `onRestart` через 150 мс; доступ — свой Origin (тест server-life.test.js:81-91).
- Журнал: `console.log('[req]', method, pathname)` для всех `/api/*` (913) — query не пишется, секретов в логе нет.

---

## 3. Файловый менеджер

Песочница: `dirname(exe)` записи библиотеки; `root` — только при `fmAllowCustomRoot`/`OT_FM_ANY_ROOT=1`. Ошибки → `fmFail` (index.js:572-582): traversal/invalid/unsupported 400, forbidden 403, not_found 404, exists 409, too_large 413, прочее 500.

| Функция | HTTP | Реализация | Замечания / чего нет |
|---|---|---|---|
| Навигация | `GET /api/fm/list` (3183) | `fm.list` (fm.js:180-216): dirs первыми, `type` dir/link/file, size, mtime; скрытие `*.otbak` и `.trash` по умолчанию (`hideBackups=0` — показать); `rootName`, `dir`, `parent` | UI не даёт включить показ скрытых (app.js:3746 — `hideBackups` не передаётся); нет сортировки по размеру/дате, нет фильтра |
| Чтение текста | `GET /api/fm/read` (3191) | `fm.readText` (219-241): utf8 + utf-16le BOM, бинарные — `binary:true`, лимит 2 МБ | Нет выбора кодировки (cp1251/shift_jis/utf-16be → мусор или binary); нет определения CRLF/LF; правка только «как есть» |
| Чтение base64 | `GET /api/fm/read?mode=base64` | `fm.readBase64` (244-256), ≤2 МБ | Нет hex-просмотра, нет скачивания записи архива |
| Скачивание | `GET /api/fm/download` (3203) | `fm.resolveFile` (168-177), стрим без лимита, `Content-Disposition: attachment`, `nosniff` | Нет прогресса/размера в UI; нет `Range` |
| Запись | `POST /api/fm/write` (3221) | `fm.write` (262-297): utf8/base64/utf16le (+BOM), бэкап `<file>.otbak` при перезаписи (291), `.otbak` не бэкапится, `mkdir -p` | Неатомарна (`writeFileSync`, 295): сбой/обрыв = обрезанный файл; бэкап копирует файл целиком без лимита; «висячая» симлинка/хвостовая точка обходят бэкап; лимит 4 МБ недостижим (тело 4 МБ, см. 2.6); `.trash`/`.otbak` не блокируются для записи |
| Переименование | `POST /api/fm/rename` (3230) | `fm.rename` (300-313): целевой путь не должен существовать (409), `mkdir -p` родителя, запрет из `.trash` (307) | **Запрет переименования *в* `.trash`** отсутствует (только «из»); нет замены существующего файла (нет force); смена регистра на Windows → 409; в UI только в пределах текущего каталога (app.js:3833-3852) |
| Создать папку | `POST /api/fm/mkdir` (3238) | `fm.mkdir` (316-327): рекурсивно, идемпотентно | — |
| Удаление | `POST /api/fm/delete` (3246) | `fm.remove` (330-346): перенос в `<root>/.trash/<ts>[-k]-<name>`, запрет корня и `.trash` | **Нет восстановления** (`rename` из `.trash` запрещён, 307; `remove` `.trash` запрещён, 335) — вернуть файл можно только проводником; нет очистки/ротации `.trash`; `.trash` создаётся в папке игры |
| Поиск | `GET /api/fm/search` (3254) | `fm.search` (349-385): по имени, регистронезависимо, рекурсивно, ≤200 результатов, ≤50000 просмотренных, пропуск симлинков/`.trash`/`.otbak`, `truncated` | Только имя; нет поиска по содержимому/маске/дате/размеру; нет отмены |
| Архивы: обнаружение | `GET /api/fm/archives` (3261) | `fm.archives` (388-416): `.xp3/.pak/.pck/.wolf`, ≤100 архивов, обход до 50000 записей | — |
| Архивы: список | `GET /api/fm/archive/list` (3267) | `fm.archiveList` (419-459): xp3 (ленивое открытие, закрытие fd), pak (`ue.readPak` + close), pck (`godot.openPck`), wolf (`readWolfArchive` — целиком в память) | wolf-архив целиком в память; нет лимита числа записей в ответе; вложенные архивы не раскрываются |
| Архивы: чтение | `GET /api/fm/archive/read` (3274) | `fm.archiveRead` (463-512): текст/base64, ≤2 МБ | Лимит проверяется после полного чтения (503); **запись в архивы отсутствует** — нет extract/repack/замены записи; UI не даёт скачать запись |
| Не реализовано (по сравнению с ТЗ/контрактом) | — | — | восстановление из корзины (`restore`), просмотр/очистка `.trash`, откат к `.otbak` (`restore-backup`), копирование (`copy`) и перемещение как отдельная операция (частично покрыто `rename` c другим каталогом, но UI этого не умеет), создание нового файла из UI (только сохранение открытого), загрузка файла drag&drop в папку игры, пакетные операции (выбор нескольких), рекурсивный размер папок, права/атрибуты (read-only), распаковка/упаковка архивов, поиск по содержимому, редактирование бинарных (hex), корзина на уровне ОС, журнал операций/undo, ограничение суммарного размера `.trash`/`.otbak` |

Особенности поведения, которые стоит знать:
- `write` в `.trash/...` разрешён (нет проверки префикса) — файл в корзине можно перезаписать через API.
- При удалении каталога в корзину `renameSync` работает только в пределах тома — корень и `.trash` в одном каталоге, ок.
- UI фиксирует выбранную игру на время запроса (`FM.gameExe !== exe`, app.js:3741-3760 и др.) — гонок между играми нет.
- Ошибки ФС (EACCES/EBUSY/ENOSPC) не маппятся → 500 с текстом ошибки Node (fmFail, 572-582).

---

## 4. Маппер

| Аспект | Состояние |
|---|---|
| Действия | 5 (mapper.js:37-43): `translate-toggle`, `translate-retry`, `next-line`, `copy-line`, `overlay-toggle`. `var-inc` намеренно не добавлен (комментарий 29-31) |
| Реализация в хуках | **MV/MZ** (`hooks/mv/ot_hook.js:1103-1330`): клавиатура (`ev.code` + точный набор модификаторов), геймпад (кнопки 0..17 с `threshold`, оси с фронтом/гистерезисом 0.2), все 5 действий (`mapperRun` 1198-1250: toggle — перерисовать строку через мост, retry — `refresh:true`, next-line — эмуляция `Input._onKeyDown` с keyCode 13, copy-line — clipboard, overlay-toggle — `POST /api/overlay/toggle`). **Ren'Py** (`ot_hook.rpy:686-760, 968-971`): только клавиатура через `config.keymap`/screen, действия: toggle/retry/copy-line/overlay-toggle; `next-line` — добавлением клавиши в `dismiss`. **RGSS** (`ot_hook.rb:119-175, 415-436`): только клавиатура через патч `Input.trigger?`, `next-line` работает как `:C`. Геймпад — только в MV |
| Профили | Нет профилей per-game: таблица одна на все игры (`data/mappings.json`). Есть «профили устройств» — `devices[]` (handle = `pad-<fnv1a(id)>`, стабилен при смене index; `addDevice`/`forgetDevice`, 459-483) и поле `device` в привязке, но хук его не использует (фильтра по устройству нет, `mapperActionForPad` 1153-1164 сравнивает только индекс кнопки) |
| Конфликты | Не обнаруживаются: `Mapper.set` (377-437) не проверяет занятость клавиши/кнопки/оси другими действиями; UI выводит таблицу без предупреждений (app.js:2032-2090); хук берёт **первое** совпадение в порядке ключей объекта (`for (var id in mapperTable)`, ot_hook.js:1141-1151, 1153-1164) — порядок = порядок ключей в `mappings.json` (вставка при `set`, новые действия в конец). Оси: перебор по `for (var id in mapperTable)` в `mapperAxisTick` |
| Побочный эффект клавиш | keydown-хендлер MV не гасит событие (`ot_hook.js:1305-1311`: «Событие не гасим») → при `next-line` на Space/Enter игра получает и реальное нажатие, и симулированный Enter → двойное продвижение диалога; `translate-toggle` на игровой клавише — тоже двойное действие |
| Валидация | Сервер: `ACTION_RE` (63), `RESERVED_KEYS` (`devices`), `KEY_RE` (`/^[A-Za-z][A-Za-z0-9]*$/`), `PAD_RE` 0..17 (crud) / 0..99 (legacy load), `threshold` 0.1..1, `axes` ≤4 / index 0..15 / sign ±1 / без дублей, `device` ≤120 без управляющих символов, `devices[]`: id ≤200, index 0..15, buttons 0..64, axes 0..16. Ошибки → 400 (994-1015 index.js). Покрыто `mapper.test.js`, `mapper-devices.test.js` |
| Хранение | `data/mappings.json`, плоский формат + `devices`; атомарная запись (346-361); `load` терпим к битому JSON, но без `.corrupt` (340) |
| Чего нет | профилей per-game, конфликт-детекта, экспорта/импорта, «горячей» перезагрузки таблицы в хуке (хук тянет `/api/mapper` один раз при загрузке, `mapperLoad` — синхронный XHR на старте; правки применяются после перезапуска игры), лимита числа устройств, отвязки `device` при удалении (есть только `forgetDevice`), управления маппером из bridge (только GET) |

---

## 5. Overlay

| Аспект | Состояние |
|---|---|
| Хранилище | `OverlayStore` в памяти (overlay.js): `last {text,t,gameExe}`, `count`, `visible` (по умолчанию `true`, 21); `get()` не содержит `visible` — отдельный `/api/overlay/state` (1843-1845). При рестарте сервера/перезапуске приложения состояние теряется (строка и видимость) |
| Эндпоинты | `POST /api/overlay/push` (1825, bridge-open), `GET /api/overlay/last` (1830), `POST /api/overlay/clear` (1833, свой Origin), `POST /api/overlay/toggle` (1840, bridge-open), `GET /api/overlay/state` (1843), `GET /api/overlay/settings` (1849), `POST /api/overlay/topmost` (1860) |
| Настройки | `config.overlay = {position: bottom/center/top, opacity 0..100, fontSize 8..72}` (config.js:35-39). Чтение с клампом (1849-1858); запись — `POST /api/config {overlay:{…}}` (app.js:640-657) без серверной валидации (в файл идут сырые значения, кламп только при чтении); UI-форма `fillOverlayForm` (app.js:616-628); `overlay.html` опрашивает `/api/overlay/settings` раз в 2 с и применяет (position → `alignItems` 69, opacity → `rgba` с минимумом 0.05 (72), fontSize → px (75)). Тест `overlay-settings.test.js` покрывает дефолты/клампы/partial-патч |
| Hotkeys | UI: `Alt+Shift+1..5` — вкладки, `Alt+Shift+O` — открыть оверлей (app.js:1838-1857, тест `hotkeys.test.js`). В игре: действие маппера `overlay-toggle` (MV — по привязке; Ren'Py/RGSS — через свои keymap/Input) → `POST /api/overlay/toggle`. Конфликт с UI: маппер-запись клавиш в UI гасит события (`capture`+`stopPropagation`), по комментарию app.js:1846-1847 |
| Окно | `window.open('/overlay.html','ot-overlay','width=560,height=200,menubar=no,…')` (app.js:1831-1832); заголовок `OpenTranslator Overlay` — маркер для `tools/overlay-topmost.ps1`; `POST /api/overlay/topmost` через 700 мс (1834). Скрипт без `-Once` = бесконечный цикл (`overlay-topmost.ps1:87-96`), сервер убивает его через 15 с (index.js:1874) и всегда отвечает `{ok:false}` (1878) — первичное `SetWindowPos TOPMOST` успевает, повторное закрепление (после потери фокуса) — уже нет. Каждый вызов порождает PowerShell-процесс на 15 с |
| Восстановление после смены разрешения | **Не реализовано**: окно popup создаётся один раз с фиксированным размером; нет подписки на `screen`/`resize`/`orientationchange`, нет пересчёта позиции (плашка привязана к `body` popup-окна, а не к окну игры); при смене разрешения/DPI или перемещении окна игры оверлей остаётся на старом месте; в полноэкранном режиме игры (exclusive fullscreen) popup не виден; при перезапуске сервера на другом порту окно теряет связь (относительные URL), heartbeat-цикл продолжает стучать в никуда (`fetch` в catch) |
| Побочное | `push` без лимита длины текста (overlay.js:36-42 → память); `overlay.html` вставляет текст через `textContent` (XSS нет); `overlay.html` шлёт heartbeat `/api/ui/hello, /api/ui/ping, /api/ui/bye` как отдельное «окно программы» (142-162) |

---

## 6. Хранение данных и миграции

Миграций как механизма нет ни в одном хранилище (`grep -i migrat` — пусто): только терпимое чтение (deepMerge с дефолтами, пропуск невалидных записей, `Array.isArray`-проверки). Версии схемы (`schemaVersion`/`v`) нет ни у `config.json`, ни у `library.json`, ни у `mappings.json`, ни у коллекций/кэша.

| Файл/каталог | Кто пишет | Атомарность | Защита от порчи | Риски потери |
|---|---|---|---|---|
| `data/config.json` | `Config.save` (config.js:146-158) | **есть** (tmp+rename) | битый → `.corrupt` + дефолты (138-142) | нет блокировки между процессами: рестарт (новый процесс до выхода старого, 3423-3441) → последний `save` выигрывает, патч может потеряться; невалидные значения из `mergePatch` сохраняются как есть → падение при следующем старте |
| `data/library.json` | `Library.save` (library.js:53-80) | **есть** (tmp+rename) + слияние с диском по id | битый/не-массив → `.corrupt` (только при исключении; объект/строка → молча `[]`, 38) | при слиянии запись из памяти перекрывает диск по id (last-writer-wins для полей); обложки inline → файл растёт (до ~12 МБ base64 на игру), каждая запись перезаписывает весь файл; `_removed` не чистится |
| `data/mappings.json` | `Mapper.save` (mapper.js:346-361) | **есть** | битый → дефолты **без** `.corrupt` (340) | потеря пользовательских привязок без следа; нет слияния (один процесс — ок) |
| `data/trs/<sha1(exe)>.json` | `TrsCache` (`writeJsonAtomic` trs.js:19-28), буфер в памяти + flush (index.js: `trsBuf*`, `registerTrsExitFn` 347-357) | **есть** (tmp+rename) | битый → `{}` (54-63), без `.corrupt` | при аварийном завершении процесса (kill -9, падение) несохранённый буфер (до 200 строк/`b.n>150` — эвристика 706 index.js) теряется; файл кэша перезаписывается целиком |
| `data/collections/<id>.json` | `collections.js:341-348, 398-399` | **есть** (tmp+rename) | чтение в try → null | нет бэкапа при обновлении; `upsert` перезаписывает файл целиком |
| `data/glossary/*.json` | `glossary.js:43-52` | **есть** | чтение в try | — |
| `data/cheats/<sha1>.json` | `cheats.js:79-86` | **есть** | чтение в try | — |
| `data/themes/<id>.json` | `themes.js:179-188` | **есть** | `loadTheme` → null | нет валидации при чтении (правленый файл с произвольными `vars` попадёт в UI) |
| `data/ui-profile/` | Edge/Chrome | — | — | профиль браузера (кэш, cookies, история UI) — посторонние данные в `data/`; чистится только вручную |
| `data/backups/<sha1>/<ts>/` | `launch.js:262-292` | **нет** (копирование по файлам) | нет маркера завершённости | частичный снапшот считается валидным и вытесняет старые (ретенция 5 по имени каталога, 288-290); восстановления из бэкапа нет |
| `data/backgrounds/*` | `background.js:213-241` | **нет** (`writeFileSync`, 233) | magic-проверка | обрыв записи → битый файл (старый перезаписан без бэкапа) |
| `data/bgm/*` | `index.js:1555-1580` (`writeFileSync`, 1578) | **нет** | magic-проверка, имя санитизировано | то же; нет лимита/ротации каталога |
| `data/exports/<slug>_<ts>.json` | `index.js` (`export-text`) | **нет** | — | копится без ротации (каждый экспорт — новый файл) |
| `data/error-reports/<ts>.{json,png,jpg,webp}` | `errorreport.js:66-87` | **нет** (2 файла раздельно) | `parseShot` строг | `ts` в мс → совпадение перезапишет; скриншот и JSON могут разойтись; копится без ротации |
| `data/fonts/` (пользовательские .ttf) | вне аудита | — | — | — |
| Папка игры: `*.otbak` | `fm.write` (fm.js:291) | **нет** (`copyFileSync` затем `writeFileSync`) | — | одна генерация бэкапа; перезаписывается при каждом сохранении; не чистится; `.otbak`/`.trash` остаются в игре после удаления игры из библиотеки |
| Папка игры: `.trash/` | `fm.remove` (fm.js:337-345) | `renameSync` (ок в пределах тома) | — | нет очистки/лимита; нет восстановления через API; растёт бесконечно |
| Папка игры: `ot_hook_ok.json`, `StartWithTool.bat`, `RemoveOpenTranslator.bat`, хуки, `ot_hook_config.json`, `ot-tr/` | `launch.js`, `index.js:3368-…` (`refreshInstalledHooks`) | **нет** | — | пишутся в папку игры при старте и каждые 60 с (3499 → 3368+); при ошибках глотаются |
| Память: `overlay.last/visible`, `mveval`, `renpyVars`, `cheatLive`, `session`, `trsBuf` | — | — | — | теряются при рестарте; `mveval`/`renpyVars` — очереди с TTL (см. модули) |

Общие риски хранения:
1. Нет единого аудита/бэкапа `data/` (перед перезаписью `.corrupt` делается только при parse-ошибке, не при логической порче).
2. Нет версионирования схем — при смене формата старые файлы будут молча деградировать до дефолтов (`config`) или `[]` (`library`).
3. Двойной writer при рестарте (`restartServerProcess` не ждёт выхода старого процесса кроме `OT_RESTART_DELAY=800` мс, 3429-3431) → гонки на `config.json`/`library.json`/`mappings.json` (у library есть слияние, у config и mapper — нет).
4. Синхронные записи крупных файлов (`library.json` с inline-обложками, `trs`-кэш на десятки МБ) блокируют event loop и мост для запущенных игр.

---

## 7. Список проблем (file:line, приоритет)

Приоритеты: **P1** — исправить в первую очередь, **P2** — существенно, **P3** — минорно/гигиена.

| ID | P | file:line | Суть | План |
|---|---|---|---|---|
| S-01 | P1 | `server/index.js:322-342, 925-935` | Bridge-эндпоинты доступны с `Origin: null` (sandboxed iframe любой страницы), любого `chrome-extension://` и любого localhost-порта без токена | Секрет моста в env хука (`OT_BRIDGE_TOKEN`) + проверка заголовка; не считать `null`/`chrome-extension://` доверенными без токена |
| S-02 | P1 | `server/index.js:2291-2305` (`2299`) | `POST /api/hook/hello` (bridge-open) пишет `ot_hook_ok.json` в `dirname(b.exe)` для произвольного `exe` → запись файла в любой доступный каталог | Сверять `exe` с библиотекой (или разрешать только каталог из `OT_GAME_EXE`), писать только при совпадении; ограничить содержимое `info` |
| S-03 | P2 | `server/index.js:922-943` | Нет аутентификации: запрос без Origin (любой локальный процесс) имеет полный доступ (`/api/launch` 1654, `/api/fm/write` 3220, `/api/config` 971, `/api/server/restart` 965, `/api/fs/list` 2257) | Сессионный токен, выдаваемый UI (cookie/заголовок), проверка для всех `/api/*`; для CLI — файл-токен в `data/` |
| S-04 | P2 | `server/appwindow.js:54, 91-98` | Постоянный CDP-порт 37892 на 127.0.0.1 без аутентификации | Случайный порт + токен в файле, либо `--remote-debugging-pipe`; `activateExistingWindow` сверять с портом сервера |
| S-05 | P2 | `server/index.js:2322-2324, 2618-2620` | `/api/trs/import` и `/api/collections/import`: `file` как путь → чтение произвольного локального JSON (утечка через `/api/trs/export`, напр. `data/config.json` с apiKey); `readFileSync` без лимита | Убрать путь (только base64/встроенный объект) либо ограничить каталогом `data/imports` + лимит размера |
| S-06 | P2 | `server/index.js:972-981`, `server/config.js:171-177` | `POST /api/config` — `mergePatch` без whitelist/типов; `port` строкой ломает старт; `engines.openai.url` произволен (SSRF через `/api/ai/ask`, `/api/engines/test`) | Whitelist ключей + приведение типов (или JSON-схема), запрет смены `port` без рестарта, URL-валидация движков |
| S-07 | P2 | `server/index.js:1282-1286` | Предсказуемый `%TEMP%/ot-pick-exe.ps1` + `-ExecutionPolicy Bypass` → подмена файла → исполнение кода | Уникальное имя (`fs.mkdtempSync` + random), запись с `wx`, удаление после; либо встроенный диалог (уже есть `/api/fs/list`) |
| S-08 | P2 | `server/fm.js:91-96, 268-296, 308-311` | «Висячий» симлинк обходит `safePath` (`existsSync`=false → проверяется родитель) → запись/переименование вне корня; хвостовые точки/пробелы и зарезервированные имена Windows обходят проверку «существует» → перезапись без `.otbak` | Использовать `lstatSync`/`realpathSync` на самом пути при `ENOENT` разбирать `ELOOP`/битую ссылку → отказ; `fs.open(..., 'wx')`/`O_NOFOLLOW`-аналог; нормализовать имена (отбрасывать хвостовые `.`/пробел, блокировать `CON/NUL/…`) |
| S-09 | P2 | `server/fm.js:291, 295` | Неатомарная запись в файл игры; бэкап `copyFileSync` без лимита (файл 2 ГБ → копия 2 ГБ, блокировка event loop) | tmp+rename для записи; лимит на бэкапируемый файл (напр. 64 МБ) или `reflink`/rename-бэкап |
| S-10 | P2 | `server/index.js:1860-1880`, `tools/overlay-topmost.ps1:87-96` | Topmost: скрипт без `-Once` живёт до 15 с и убивается; повторное закрепление не работает; ответ всегда `ok:false` | Запуск `-Once` по таймеру (2-5 с) из UI или цикл в одном долгоживущем процессе с корректным управлением; вернуть `ok` по факту `Pin` |
| S-11 | P3 | `server/index.js:931-935` | Bridge-пути доступны другому localhost-порту (локальный сервер игры) | См. S-01/S-03 |
| S-12 | P3 | `server/index.js:2918-2935, 3168-3181` | Bridge: чтение очередей eval/Ren'Py-команд по угадываемому exe и подмена результатов | Токен моста; сверять `gameExe` с запущенными процессом/библиотекой |
| S-13 | P3 | `server/index.js:1825-1842` | Bridge: подмена/скрытие текста оверлея любой страницей (`Origin: null`/расширение) | См. S-01 |
| S-14 | P3 | `server/index.js:922` | Пустой `Host` не блокируется; `localhost.` (FQDN) отклоняется | Требовать непустой Host; разрешить вариант с точкой |
| S-15 | P3 | `server/index.js:1395-1422` | `/api/library/cover-url`: редиректы не проверяются (allowlist только на исходный URL) | `redirect: 'manual'` или повторная проверка `res.url` |
| S-16 | P3 | `server/index.js:2257-2276` | `/api/fs/list` — обзор любого каталога (и UNC/SMB) без ограничений | Ограничить корнями дисков/`libraryRoots`, запретить UNC, `no-store` |
| S-17 | P3 | `server/index.js:304-317` | `sendJson` без `nosniff`/`no-store` | Добавить заголовки |
| S-18 | P3 | `server/index.js:261-276` | Не-strict переполнение тела → `req.destroy()` + `resolve({})` (обрыв сокета вместо 413) | Единый strict-режим для POST |
| S-19 | P3 | `server/index.js:240-300` | Нет pre-check `Content-Length` и лимита параллельных крупных тел (36/32/16/14 МБ) | Pre-check + семафор |
| S-20 | P3 | `server/index.js:1427-1473` (`1370-1379`) | Путь-обложка без `realpath` → симлинк из папки игры на изображение вне её | `realpathSync` + `isInsideDir` |
| S-21 | P3 | `server/index.js:1860-1880`, `server/index.js:1286` | `-ExecutionPolicy Bypass` для двух скриптов; `ps1` для оверлея — из `tools/` (ок), для pick-exe — из temp (см. S-07) | S-07; для topmost — `-File` из ROOT уже ок |
| S-22 | P3 | `server/index.js:3072` | `ACAO: *` на `/api/backgrounds/file` (не работает как задумано: гейт выше режет чужие Origin) | Убрать или добавить путь в bridge-набор осознанно |
| S-23 | P3 | `server/index.js:1353-1370` | `b.cover` сохраняется без проверки (data-URL/размер) → раздувание `library.json` | Валидировать data-URL (`image/*`, ≤2.5 МБ) или принимать только через `/api/library/cover-url`/upload |
| S-24 | P3 | `server/fm.js:503`, `453`, `493` | Лимит записи архива проверяется после полного чтения; wolf читается целиком → пик памяти/OOM на сжатой записи большого размера | Проверка по индексу (`uSize`) до чтения; стрим wolf; лимит размера архива |
| S-25 | P3 | `server/fm.js:39-40`, `server/index.js:242` | Лимит записи 4 МБ недостижим (тело запроса тоже 4 МБ) | Тело для `/api/fm/write` 6 МБ |
| S-26 | P3 | `server/fm.js:307` | Нет запрета переименования/записи *в* `.trash` (только «из») | Запретить `b.rel` в `.trash` для rename/write |
| S-27 | P3 | `server/themes.js:118, 125-128` | `startsWith(dir)` без разделителя; чтение темы без валидации | `path.relative`; валидировать при чтении |
| S-28 | P3 | `server/background.js:128, 198, 249`; `233` | `startsWith(dir)` без разделителя; запись фона без tmp+rename и без бэкапа | Сравнение с разделителем; атомарная запись |
| S-29 | P3 | `server/mapper.js:340` | Битый `mappings.json` → молча дефолты без `.corrupt` | Сохранять копию, как в `Config.load` |
| S-30 | P3 | `server/index.js:1578`, `server/background.js:233` | Загрузки в `data/bgm`/`data/backgrounds` пишутся неатомарно | tmp+rename |
| S-31 | P3 | `server/errorreport.js:69-82` | `ts = Date.now()` — коллизия; запись JSON и скриншота раздельная; нет ротации `data/error-reports` | Уникальный ts, tmp+rename, retention |
| S-32 | P3 | `server/evalmv.js`/`server/renpyvars.js` (память) | `overlay.push` без лимита текста (`overlay.js:36-42`) | Лимит 8 КБ, обрезание |
| S-33 | P3 | `server/index.js:3499` (`refreshInstalledHooks` 3368+) | Каждые 60 с перезапись хуков/`ot_hook_config.json`/батников в папках игр; ошибки глотаются | Логировать ошибки, писать только при изменении (частично есть — сравнение байтов) |
| S-34 | P3 | `server/library.js:38` | `library.json` не-массив → молча `[]` без `.corrupt` | Копировать `.corrupt` при любом несоответствии типа |
| S-35 | P3 | `server/config.js:171-177`, `library.js:53-80` | Нет межпроцессной блокировки (рестарт → два writer’а) | Файл-лок или отказ от параллельного writer’а (ждать выхода старого процесса) |
| F-01 | P2 | `server/fm.js:307, 335`, `index.js:3183-3279` | Нет восстановления из `.trash`; просмотр `.trash` — только API с `hideBackups=0`, UI не умеет | Добавить `POST /api/fm/restore {from, to}`, список `.trash` в UI, `purge`/ротацию |
| F-02 | P2 | `server/fm.js:262-297` | Нет отката к `.otbak` (бэкап есть, восстановление — вручную) | `GET /api/fm/backups`, `POST /api/fm/restore-backup` |
| F-03 | P3 | `server/fm.js` (весь) | Нет `copy`/`move` как операций; UI-rename только в текущем каталоге (`app.js:3833-3852`); нет создания нового файла из UI | `POST /api/fm/copy`, диалог «Сохранить как»/«Новый файл» |
| F-04 | P3 | `server/fm.js:219-241` | Нет выбора кодировки при чтении (cp1251/Shift-JIS/utf-16be) | Параметр `encoding` + список кодировок (`TextDecoder`) |
| F-05 | P3 | `server/fm.js:419-512` | Архивы только на чтение; нет извлечения записи в файл, распаковки, замены записи | `archive/extract`, `archive/write` (через `xp3write`/`uepakwrite`/`godotwrite` уже есть в проекте) |
| F-06 | P3 | `server/fm.js:330-346` | `.trash` и `.otbak` создаются в папке игры и не чистятся | Настройка «хранить корзину в data/fm-trash/<gameId>», лимит/срок |
| F-07 | P3 | `server/fm.js:572-582` (index.js) | Ошибки ФС (EACCES/EBUSY/ENOSPC) → 500 с сырым текстом Node | Маппинг в 403/409/507 с понятным сообщением |
| M-01 | P2 | `server/mapper.js:377-437`, `hooks/mv/ot_hook.js:1141-1164` | Конфликты привязок не обнаруживаются; в хуке побеждает первое по порядку ключей; UI не предупреждает | Валидация уникальности (предупреждение + флаг `conflict` в ответе), подсветка конфликтов в таблице |
| M-02 | P2 | `server/mapper.js:47-53, 308-312` | Нет профилей per-game (одна таблица на все игры) | `profiles: {<exeKey>: {...}}` с наследованием глобального |
| M-03 | P3 | `hooks/mv/ot_hook.js:1305-1311, 1221-1238` | Клавиша не гасится (`preventDefault` нет) + `next-line` симулирует Enter → двойное действие при привязке на игровую клавишу | Гасить событие для сработавших действий; для `next-line` не симулировать, если клавиша уже игровая |
| M-04 | P3 | `hooks/mv/ot_hook.js:1153-1164`; `hooks/renpy/ot_hook.rpy`; `hooks/rgss/ot_hook.rb:415-436` | Поле `device` не используется хуком; геймпад есть только в MV (Ren'Py/RGSS — только клавиатура) | Фильтр по `device` в MV; пометить в UI ограничения движков |
| M-05 | P3 | `hooks/mv/ot_hook.js:1110-1121` | Таблица тянется один раз при загрузке игры (синхронный XHR) — правки применяются после перезапуска | Периодическая/по событию перезагрузка `/api/mapper` |
| M-06 | P3 | `server/mapper.js:459-465` | Нет лимита `devices[]` | Лимит (32) и вытеснение по `seen` |
| O-01 | P2 | `server/overlay.js:21, 36-42`, `index.js:1825-1842` | Состояние (`visible`, последняя строка) только в памяти: рестарт → `visible=true`, строка потеряна | Персистить в `data/overlay.json` (или `config.overlay.on`) |
| O-02 | P2 | `public/app.js:1831-1832`, `overlay.html:69` | Нет реакции на смену разрешения/DPI/перемещение окна игры; popup 560×200 фиксирован | Позиционирование относительно `window.screen`/`availWidth`, пересчёт при `screen.orientation`/`resize`, настройка размера в UI |
| O-03 | P3 | `server/index.js:1849-1858`, `config.js:35-39` | `config.overlay` хранится без валидации (клампы только при чтении) | Нормализовать при `POST /api/config` (как `background`, 978) |
| O-04 | P3 | `overlay.html:112-117` | Опрос `/api/overlay/last` каждые 500 мс без backoff; при недоступности сервера — вечный цикл ошибок в консоль | Backoff/пауза после N ошибок |
| O-05 | P3 | `public/overlay.html:122-131` | `visible=false` только скрывает `#plate` (`display:none`), окно и опросы продолжаются | Ок. (осознанно) |
| T-01 | P2 | `server/config.js:146-158`, `library.js:53-80`, `index.js:3423-3441` | Два writer’а при рестарте (нет ожидания выхода старого процесса и файл-лока) | Ждать `close`/PID-lock перед стартом нового; лок-файл |
| T-02 | P2 | все хранилища | Нет версии схемы и миграций; при смене формата — молчаливые дефолты | `schemaVersion` в каждом файле + функции миграции при `load()` |
| T-03 | P3 | `server/launch.js:262-292` | Бэкапы сейвов без маркера завершённости и без восстановления | Маркер `completed.json`, API восстановления |
| T-04 | P3 | `server/library.js:38`, `server/mapper.js:340`, `server/trs.js:54-63` | Не-массив/битый JSON молча теряется (`.corrupt` только частично) | Единый хелпер «сохранить .corrupt и вернуть дефолт» |
| T-05 | P3 | `server/library.js:129`, `index.js:1353-1370` | Обложки inline в `library.json` (до ~12 МБ на запись) → рост и синхронная перезапись всего файла | Вынести обложки в `data/covers/<id>.<ext>` |
| T-06 | P3 | `server/index.js` (`exports`, `error-reports`), `server/index.js:1555-1580` | Нет ротации `data/exports`, `data/error-reports`, `data/bgm` | Retention по возрасту/числу |
| T-07 | P3 | `server/launch.js:262-292`, `server/fm.js:291` | `.otbak` и `.trash` живут в папке игры; нет очистки при удалении игры из библиотеки | Перенести в `data/`, чистить при `library.remove` |

---

## Резюме

- Модель защиты: bind `127.0.0.1` + Host ∈ loopback + Origin-гейт (свой Origin только при совпадении порта) + список открытых для моста путей. Аутентификации нет — запрос без Origin (любой локальный процесс) проходит везде; `Origin: null` и любое `chrome-extension://` проходят для bridge-путей, что даёт запись файла через `/api/hook/hello`, подмену очередей команд и оверлея.
- Сильные места: `readBody` с лимитами и защитой от не-объектов, защита от prototype pollution (`config.js`, `trs.js`), `fm.js` с песочницей, `assertInside`/`realpath`, `sniffMime` + `nosniff` у обложек, валидация маппера, атомарные записи config/library/mapper/themes/collections/trs/glossary/cheats.
- Слабые места по путям: «висячий» симлинк и хвостовые точки Windows в `fm.js`; неатомарная запись в файлы игры с бэкапом всего файла; чтение произвольного JSON-файла по пути в `/api/trs/import` и `/api/collections/import`; `mergePatch` без whitelist; предсказуемый temp-ps1; постоянный CDP-порт 37892.
- Файловый менеджер: реализованы навигация/чтение/запись(бэкап)/переименование/папка/удаление→`.trash`/поиск/чтение xp3/pak/pck/wolf. Нет: восстановления из корзины и отката к `.otbak`, копирования, создания файла из UI, выбора кодировки, записи/распаковки архивов; `.trash`/`.otbak` не чистятся.
- Маппер: 5 действий, клавиатура+модификаторы+геймпад (полно — только MV; Ren'Py/RGSS — клавиатура), валидация и handle-конфиги устройств. Нет профилей per-game и конфликт-детекта; при конфликте побеждает первое действие по порядку файла; keydown не гасится (`next-line` может сработать дважды).
- Overlay: настройки (позиция/прозрачность/шрифт) с клампом на чтении, опрос 500 мс/2 с; состояние и `visible` — только в памяти; topmost-скрипт убивается таймером через 15 с и всегда отвечает `ok:false`; восстановления после смены разрешения/DPI нет.
- Хранение: атомарно — config, library, mappings, themes, collections, trs, glossary, cheats; неатомарно — фоны, bgm, exports, error-reports, `.otbak`/`.trash`, хуки в папках игр. Миграций и версий схемы нет; `.corrupt` ведётся не везде; при рестарте возможны два writer’а.
- Тесты: `security.test.js` и `fm.test.js` проходят; не покрыты Origin для `/api/fm/*`, `/api/fs/*`, `/api/overlay/*`, `/api/hook/hello`, `/api/trs/import`, `/api/backgrounds/*`, волчьи архивы, `/api/dialog/pick-exe`, `/api/library/locate`, `/api/fs/*`.
- Отчёт создан по снимку `server/index.js` sha1 `65302280b7fd`, `public/app.js` sha1 `e686258750e3`; оба файла во время аудита правились параллельно — номера строк `index.js`/`app.js` могут сместиться, ориентир — имена маршрутов/функций; тесты `security.test.js` и `fm.test.js` на этом снимке проходят.
