# QA_AUDIT — OpenTranslator 0.93 (QA / DevOps)

Дата: 2 января 2027. Роль: субагент 6 (QA / DevOps). Ветка `audit/0.93`, база 0.92 (HEAD `049945a`).
Область: `tests/` (121 файл: 120 `*.test.js` + `run-all.js`), `tools/`, `package.json`, `.github/workflows/ci.yml`,
`Start OpenTranslator.bat`, `Start OpenTranslator (silent).vbs`, `server/config.js`, `server/launcher.js`,
`server/appwindow.js`, `docs/RUNTIME.md`, `.gitignore`, `.gitattributes`, скрипты сборки/проверки.

Ограничения аудита: исходники не редактировались; игры не запускались; `data/` репозитория не затрагивалась
(в рабочей копии `data/` отсутствует — тесты герметичны, проверено `git status` после прогона); все пробы и
эксперименты выполнялись во временных каталогах вне репозитория (scratch). Секреты и личные пути не приводятся.

---

## 1. Что реально запускалось

| № | Команда (где) | Результат |
|---|---|---|
| 1 | `node --version` | `v24.19.0` (Windows 11) |
| 2 | `node tests/run-all.js` (рабочая копия) | **120 passed, 0 failed**, exit 0, 82.7 с |
| 3 | Пофайловый замер длительности (Node 24, 120 файлов) | max 16 351 мс (`inspector-matrix-087`), 14 991 мс (`inspector-security-087`), 5 761 мс (`autotr-lifecycle-091`), 5 756 мс (`cheat-act-086`); > 10 с: 2 файла; > 30 с: 0; failed: 0 |
| 4 | `git archive --format=tar HEAD` → распаковка в scratch | 337 файлов, 8 704 000 байт; gitignored рантаймов (`runtime/mkxp-z`, `hooks/unity/bin`, `hooks/unity/bepinex`, `hooks/unity/melonloader`, `hooks/ue/ue4ss/dwmapi.dll`, `runtime/rgss-launcher/*.exe`) в архиве нет |
| 5 | `node tests/run-all.js` в чистом архиве | **120 passed, 0 failed**, exit 0, 81.2 с |
| 6 | `node tests/ue4ss.test.js` в чистом архиве | `ue4ss.test.js: skip (нет бинарников, см. docs/RUNTIME.md)`, exit 0 |
| 7 | `node tests/unity-bepinex.test.js` в чистом архиве | `unity-bepinex.test.js: skip (нет бинарников, см. docs/RUNTIME.md)`, exit 0 |
| 8 | `node tools/check-release.js .` (рабочая копия) | exit 1: обязательные компоненты на месте (14 файлов, 3 каталога), но «НЕ ДОЛЖНО БЫТЬ В РЕЛИЗЕ (266)» — почти всё `.git/`; в рабочей копии 1803 файла (с рантаймами) |
| 9 | `node tools/check-release.js <чистый архив>` | exit 1: «ОТСУТСТВУЕТ (6)» — `runtime/rgss-launcher/ot_rgss_launcher.exe`, `hooks/unity/bepinex/winhttp.dll`, `…/winhttp_x86.dll`, `hooks/unity/melonloader/winhttp.dll`, `hooks/ue/ue4ss/dwmapi.dll`, `runtime/mkxp-z/*` (ожидаемо: gitignored) |
| 10 | `node-26.12.1 tests/run-all.js` (Node v26.12.1, рабочая копия) | **120 passed, 0 failed**, exit 0 |
| 11 | Проба лаунчера в копии чистого архива: `node server/launcher.js --port=<свободный порт>` | через **30.4 с** сообщение «OpenTranslator: сервер не поднялся на порту 37883», exit 1; при этом сервер реально слушал заданный порт (`netstat`: 127.0.0.1:<порт> LISTENING), процесс снят вручную |
| 12 | `node -e "http.createServer().listen('abc')"` | `ERR EACCES listen EACCES: permission denied abc` (строка трактуется как named pipe, не TCP-порт) |
| 13 | `git status --short` после всех прогонов | чисто; каталог `data/` в рабочей копии не появился |

Node 18/20/22 на этой машине не установлены (доступны только v24.19.0 и v26.12.1), Docker недоступен, WSL без дистрибутива —
поэтому совместимость с 18/20/22 проверена только по коду и CI (раздел 5), но не прогоном. Это ограничение, а не вывод.

---

## 2. Сводка находок

| ID | P | Тип | Кратко |
|---|---|---|---|
| QA-01 | P1 | покрытие | 22 HTTP-эндпоинта модульных маршрутов `server/routes/*.js` не покрыты ни одним тестом |
| QA-02 | P1 | покрытие | `server/eventctx.js` (24 КБ) — ноль тестов, ни юнитом, ни через HTTP |
| QA-03 | P2 | дефект/тесты | `launcher.js` игнорирует `--port=`: 30 с ожидания, exit 1, осиротевший сервер (воспроизведено); поведенческих тестов лаунчера нет |
| QA-04 | P2 | покрытие | нет тестов CLI/старта `server/index.js` (`parseArgv`, приоритет порта, `--launch=<нет файла>`, `EADDRINUSE`-ветка, SIGINT/SIGTERM) |
| QA-05 | P2 | дефект/тесты | приоритеты планировщика не проведены в код: batch идёт с prio 0, prio 2 не используется; google-batch идёт мимо планировщика |
| QA-06 | P2 | покрытие | `sched.js`: не покрыты отказ/throw/двойной abort/безлимит; очередь без лимита, таймаута задачи нет |
| QA-07 | P2 | покрытие | planId: потребление плана `preset.apply` не тестируется; нет регрессии «confirm_required не сжигает план»; нет тестов конкурентности/не-строки/cross-op |
| QA-08 | P2 | дефект/тесты | `POST /api/config` без валидации (port строкой ломает следующий старт); `config.js` — save/corrupt/prototype-защита не покрыты |
| QA-09 | P2 | тесты | 2 набора «проходят» вхолостую при отсутствии бинарников (`ue4ss`, `unity-bepinex`) → 120/120 в чистом чекауте = 118 реальных |
| QA-10 | P2 | CI/DevOps | CI: один job, только windows-latest, node [20, 22]; нет 18/24, `fail-fast`/timeout/concurrency, линта, job’ов check-release/compat; сборка релиза вне репозитория |
| QA-11 | P3 | платформа | Linux/macOS не проверяются, хотя в коде и тестах есть кроссплатформенные ветки; 42 набора завязаны на Windows-пути |
| QA-12 | P3 | раннер | `run-all.js`: таймаут 60 с (запас 3.6×), обрезка вывода до 800 символов, нет SKIP/JUnit/длительностей |
| QA-13 | P3 | качество тестов | 52 из 120 наборов проверяют исходники регулярками (source-text assertions) |
| QA-14 | P3 | покрытие | 16 эндпоинтов `index.js` без HTTP-тестов, включая деструктивный `/api/hooks/remove` |
| QA-15 | P3 | UX/надёжность | silent-VBS: при ошибке `pause` в скрытой консоли → невидимый зависший `cmd.exe`, текста ошибки пользователь не видит |
| QA-16 | P3 | целостность/политика | `/api/cheat/snapshot/delete` без `confirm`; id снимка — 5 символов base36 на `Math.random()`; коллизия id не обрабатывается |
| QA-17 | P3 | тесты | `version-consistency.test.js` хардкодит «0.92» в ~40 местах; бамп версии — ручная правка десятков строк |
| QA-18 | P3 | покрытие | инструменты `tools/*` (build-*, translate-all, remove-from-game, godot-patch-build, overlay-topmost.ps1) без тестов |
| QA-19 | P3 | релиз | `check-release.js`: zip-ветки (`listZip`/`readZipEntry`, ZIP64) не покрыты тестами; `REQUIRED_DIRS` = «любой 1 файл»; `--ver` необязателен |
| QA-20 | P3 | покрытие | снапшоты: ветки «пустой план» и `capped` (> 20 000 команд) не проверяются; при текущих лимитах `sanitizeState` максимум ~14 000 команд — `capped` достижим только подменённым файлом истории |
| QA-21 | P2 | runtime/тесты | запуск RGSS-игры без `runtime/mkxp-z` (частый случай чистого клона): `/api/launch` отвечает `ok:true`, `warnings:[]`, игра стартует нативным `Game.exe` без хука и без предупреждения; тестов на этот сценарий нет |

Итого: **21 находка** — P1: 2, P2: 9, P3: 10. Из них воспроизведено прямым запуском: QA-03 (лаунчер), QA-08 (частично: `listen('abc')`), QA-09 (чистый архив), QA-20 (числа лимитов); QA-21 разобрано по коду (`resolveLaunchTarget`, `installRgssHook`).

---

## 3. Находки (детально)

### QA-01 — Модульные HTTP-маршруты `server/routes/*.js` не покрыты тестами
- **Приоритет:** P1. **Тип:** покрытие.
- **Файлы/строки:** `server/routes/trs.js:10-40`, `saves.js:25-73`, `compat.js:12-48`, `events.js:14-30`, `msglog.js:16-61`, `mapeditor.js:18-63`, `server/routes/index.js:15-34`.
- **Факт:** маршруты регистрируют 22 эндпоинта: `/api/trs/fingerprint`, `/api/trs/invalidate`, `/api/saves/list|read|write|backups|restore`, `/api/compat/readiness|check|preflight|matrix`, `/api/harvest/preview`, `/api/events/code|context`, `/api/msglog|stats|context|clear`, `/api/maps/list|read|patch|live-acts`. Поиск по всем 120 `tests/*.test.js`: **ни одного** вхождения этих путей. Модули под ними покрыты юнит-тестами (`msglog-092`, `saveeditor-092`, `compat-092`, `fingerprint-092`, `mapeditor-092`), но маршрутная обвязка — нет. В `docs/TEST-REPORT-092.md` эти маршруты проверены только вручную на живом стенде (раздел «Additional clean-stand API checks»).
- **Последствия:** не ловятся регрессии в маппинге статусов (`routes/saves.js:14-21` `statusOf`: `traversal`→400, `not_found`→404, `forbidden`→403, `too_large`→413), в требованиях `confirm:true` (`saves/write`, `saves/restore`, `maps/patch`, `msglog/clear`), в `dryRun`/`confirm` для `trs/invalidate` (`routes/trs.js:27-29`), в разборе `gameExe|exe`; перестановка/выпадение обработчика из `routes/index.js:16-19` пройдёт CI незамеченной.
- **Исправление:** наборы `tests/routes-saves-093.test.js`, `routes-trs-093.test.js`, `routes-compat-093.test.js`, `routes-events-msglog-093.test.js`, `routes-maps-093.test.js` (детально — `TEST_PLAN.md`, T-01…T-05).

### QA-02 — `server/eventctx.js` без тестов
- **Приоритет:** P1. **Тип:** покрытие.
- **Файлы/строки:** `server/eventctx.js` (24 КБ, ~700 строк), потребители — `server/routes/events.js:24,27`, `server/routes/msglog.js:49`, создание — `server/index.js:78,1117`.
- **Факт:** ни `EventContext`, ни `eventCode`, ни `messageContext` не встречаются ни в одном тесте (поиск по `tests/*.test.js`). Единственное, что о нём есть, — статическая проверка подключения в `ui-092.test.js` (строка со списком файлов).
- **Последствия:** расшифровка команд события, выбор страницы по индексу, связанные переменные/переключатели, перевод контекста — нулевое автоматическое покрытие; любая ошибка вернёт 500 из `routes/index.js:24-28` и не будет замечена.
- **Исправление:** `tests/eventctx-093.test.js` (T-06) на синтетических данных MV/RGSS + HTTP-проверки через `/api/events/code|context` и `/api/msglog/context` (T-04).

### QA-03 — `launcher.js` не учитывает `--port=`: 30 с ожидания, exit 1, осиротевший сервер
- **Приоритет:** P2. **Тип:** дефект + отсутствие тестов.
- **Файлы/строки:** `Start OpenTranslator.bat:9` (`node "server\launcher.js" %*`), `server/launcher.js:12-22` (`configPort` читает только env `PORT` и `data/config.json`), `:37-45` (`extra` передаётся ребёнку целиком), `:45-49` (`child.on('error')` пустой), `:51` (60×500 мс), `:53` (сообщение про 37883, `process.exitCode = 1`), `server/index.js:127-135` (`parseArgv` понимает `--port=`), `:5620` (порт берётся из `args.port`).
- **Факт:** при `--port=N` дочерний `server/index.js` слушает N, а лаунчер ждёт порт из конфига (37883). Воспроизведено в копии чистого архива: `node server/launcher.js --port=<свободный>` → 30.4 с → «OpenTranslator: сервер не поднялся на порту 37883», exit 1; сервер при этом слушал заданный порт (процесс пришлось снимать). Ошибка спавна (например, отсутствие `node`) глотается (`:48`), поэтому ожидание всегда полное.
- **Последствия:** штатная опция `--port=` (и текст ошибки `server/index.js:5657` «запустите с --port=38000») через `Start OpenTranslator.bat` не работает; после таймаута остаётся живой сервер-сирота, при повторном запуске он занимает порт; в silent-режиме пользователь не видит ни ошибки, ни 30-секундной паузы.
- **Исправление:** разбирать `--port=` в `configPort` (или вынести `resolvePort(argv, env, configPath)` и покрыть тестом), использовать один и тот же порт для спавна и ожидания; при таймауте убивать ребёнка; в `child.on('error')` печатать причину и выходить сразу. Тесты — T-07.

### QA-04 — Нет тестов CLI/старта `server/index.js`
- **Приоритет:** P2. **Тип:** покрытие.
- **Файлы/строки:** `server/index.js:127-135` (`parseArgv`, экспортируется в `:5779`, но не вызывается в тестах), `:5595-5619` (`main`), `:5620` (приоритет порта), `:5623-5632` (SIGINT/SIGTERM), `:5635-5659` (`EADDRINUSE && args.launch` → `postLaunch`), `:5665-5668` (`--launch=<нет файла>` → «Игра не найдена», exit 1), `:5596-5602` (`OT_RESTART_DELAY`), `:920` (`uiIdleMs` по умолчанию 120000).
- **Факт:** ни один тест не запускает процесс `server/index.js` и не вызывает `parseArgv`. `appwindow.test.js:56-78` и `server-life.test.js:41-45` проверяют только наличие подстрок в исходнике.
- **Последствия:** поломки запуска (QA-03 — пример) и ветки `--launch` (основной путь `StartWithTool.bat`) не видны CI; приоритет портов и поведение при занятом порте не зафиксированы.
- **Исправление:** T-08: копия `server/` + `public/` в temp, спавн `node server/index.js --no-browser --port=<свободный>`, ожидание строки «OpenTranslator: http://127.0.0.1:<порт>», проверка `/api/ui-version`; `--launch=<нет файла>` → exit 1 + stderr; `EADDRINUSE` с фейковым сервером, принимающим `/api/launch`; SIGINT → корректный выход; юнит на `parseArgv`.

### QA-05 — Приоритеты планировщика не проведены в код; `prio=2` не используется
- **Приоритет:** P2. **Тип:** дефект + отсутствие тестов проводки.
- **Файлы/строки:** `server/sched.js:5` (заявлено `live(0) > autotr(1) > batch(2)`), `server/index.js:1392-1394` (`prio: Number(o.prio) || 0`), `:1741` (`prio: 1` — только deps автоперевода), `:1679-1682` (`BatchRunner` получает «сырой» `translateForGame` → prio 0), `:1621`, `:1642` (`translateBatchForGame` → `translateForGame` без opts → prio 0), `:1635` (google-пакет `translateGoogleBatch` — мимо `trSched`).
- **Факт:** проверено поиском: `prio: 2` не встречается нигде; `prio` выставляется в двух местах (0 по умолчанию, 1 у autotr). `tests/sched-091.test.js` тестирует планировщик на прямых вызовах, проводку из `index.js`/`batch.js`/`autotr.js` не проверяет.
- **Последствия:** фактическая схема — двухуровневая и инвертированная для batch: пред-перевод (до 60 000 строк, `autoTranslateMaxStrings`) конкурирует с live на равном приоритете и выше autotr; при google-движке (по умолчанию) batch вообще идёт без лимитов планировщика. Заявление в `audit/ARCHITECTURE.md:40` и `audit/DATA_FLOW.md:20` (и комментарий `sched.js:5`) не соответствует коду.
- **Исправление:** передать `prio: 2` в deps `BatchRunner` и в `translateBatchForGame`; решить, должен ли google-пакет идти через `trSched`; тест T-09 с mock-fetch, замеряющий порядок/параллелизм при смешанной нагрузке live/autotr/batch.

### QA-06 — `sched.js`: не покрыты отказ, синхронный throw, переполнение, таймауты
- **Приоритет:** P2. **Тип:** покрытие + архитектурный риск.
- **Файлы/строки:** `server/sched.js:33-67` (`run`), `:82-101` (`_launch`, ветка `reject`), `:64` (`this.q.push` без ограничения длины), `:103-112` (`_drain`), `tests/sched-091.test.js` (4 сценария: приоритет/FIFO, лимит на игру, отмена в очереди, отмена активной).
- **Факт:** не покрыты: отклонение `fn` (слот освобождается, вызывающий получает исходную ошибку), синхронный `throw` в `fn`, двойной `abort`, `abort` после settle, `limits=[]`/`max<=0` (безлимит), нечисловой `prio`, `stats()` после ошибок, `fn` не функция. Очередь не имеет верхней границы; таймаута задачи в планировщике нет — зависший `fn` держит слот вечно (страхует только `withTimeout` в `server/engines.js:26`).
- **Последствия:** при недоступном движке и большом pretranslate очередь растёт неограниченно (память); отказ движка без таймаута вымывает слоты; регрессии в этих ветках не ловятся.
- **Исправление:** `tests/sched-093.test.js` (T-10); ввести лимит очереди (например, `maxQueue` с ошибкой `overloaded`) и покрыть тестом; для задач без таймаута — задокументировать, что таймаут на стороне `fn`.

### QA-07 — planId: не покрыты потребление `preset.apply`, регрессия «confirm не сжигает план», конкурентность
- **Приоритет:** P2. **Тип:** покрытие.
- **Файлы/строки:** `server/index.js:770-778` (`checkPlan`), `:4010-4012` (выдача плана `preset.apply`), `:4027-4029` (порядок confirm→план, комментарий `0.91/T-SEC1`), `:4313-4315` (план `restore`), `:4337-4340`, `server/security.js:510-579` (`issuePlan`/`consumePlan`), `server/gameinspector/index.js:709-763` (своя ветка плана).
- **Факт:** `checkPlan` вызывается только в `index.js:4029` и `:4339`. В тестах: restore-путь покрыт (`server-090.test.js:192-212`: dryRun → planId → confirm → ok → повтор → 409 `stale_plan` → план от другого снимка → 409); inspector покрыт (`inspector-graph-why-090.test.js:723-847`: TTL, привязка к target/exe, повтор, легаси без плана); `preset.apply` — **только выдача** плана (`server-090.test.js:144-146`), потребление не проверяется ни разу. Нет тестов: фикс 0.91/T-SEC1 (dryRun → POST без confirm → 400 → POST с confirm и тем же planId → должно быть ok; нигде не проверяется); planId не-строка (number/object/array) → 409 `stale_plan`; план от `restore`, применённый к `preset.apply` (привязка `op`); два параллельных `confirm` с одним planId (ровно один ok); истёкший TTL на HTTP-уровне для restore/preset (для inspector — есть).
- **Последствия:** регрессия «план сгорает на confirm_required» (уже была в 0.90→0.91) или поломка потребления `preset.apply` пройдут CI. Вопрос обязательности planId и легаси-ветки без плана — предмет `audit/SECURITY_AUDIT.md` (SEC-03, R-01); здесь только констатация, что тесты закрепляют легаси-режим (`inspector-graph-why-090.test.js:841-847`) и не покрывают транзакционную часть.
- **Исправление:** `tests/planid-093.test.js` (T-11).

### QA-08 — `POST /api/config` без валидации; у `config.js` не покрыты save/corrupt/prototype-защита
- **Приоритет:** P2. **Тип:** дефект (валидация) + покрытие.
- **Файлы/строки:** `server/index.js:1880-1888` (тело целиком в `config.mergePatch`, без схемы/типов/диапазонов), `:5620` (`server.listen(port)`), `:1672` (`bridgePort()` — тоже `config.get('port')`), `:5662-5666` (ошибка сервера → exit 1), `server/config.js:98-115` (`deepMerge`), `:121-130` (`setDot`), `:151-155` (`.corrupt`), `:159-171` (атомарная запись), `tests/config.test.js` (37 строк: load/merge/get/set).
- **Факт:** проверено `node -e`: `listen('abc')` → `EACCES ... abc` (строка трактуется как named pipe). Значит `POST /api/config {"port":"abc"}` сохраняется, а следующий старт падает с «Ошибка сервера: listen EACCES» до ручной правки `data/config.json`. В `config.test.js` нет проверок: `save()` (tmp+rename), резервной копии `.corrupt` при битом JSON, защиты ветвей от `null`/строки/массива (`:107`), `UNSAFE_KEYS` в `deepMerge`/`setDot` (`:102`, `:125`), `mergePatch` с не-объектом, диапазонов (`uiZoom 80..150`, `fontScale 50..200`, `aiTimeoutMs > 0`, `port 1..65535`).
- **Последствия:** один локальный POST ломает запуск (лечится только правкой файла); prototype-pollution и потеря ветвей конфига не защищены тестами; UI-валидация не заменяет серверную (API доступен любому локальному клиенту и своим Origin).
- **Исправление:** серверная схема/клампы в `POST /api/config` (или в `Config.mergePatch`) + `tests/config-hardening-093.test.js` (T-12).

### QA-09 — Два набора «проходят» вхолостую в чистом чекауте
- **Приоритет:** P2. **Тип:** тесты/достоверность CI.
- **Файлы/строки:** `tests/ue4ss.test.js:2-3`, `tests/unity-bepinex.test.js:2-3` (`if (!existsSync(...dwmapi.dll / BepInEx.dll)) { console.log('skip…'); process.exit(0); }`), `tests/run-all.js:24-32` (статус только PASS/FAIL).
- **Факт:** проверено в чистом архиве: оба файла печатают «skip (нет бинарников)» и выходят с кодом 0; `run-all.js` показывает `PASS`. Понятия SKIP и счётчика пропусков нет. Аналогично `compat-092.test.js` (после коммита `049945a`) адаптирует ожидания под отсутствие рантаймов — это корректно, но тоже не отражается в сводке.
- **Последствия:** «120 passed» в CI/клоне = 118 реально выполненных наборов + 2 пустых; установка UE4SS и BepInEx (копирование прокси, конфигов, Mods) не проверяется нигде, кроме машины с бинарниками; зелёный CI вводит в заблуждение.
- **Исправление:** перевести оба набора на fixture-подход, как `unity-il2cpp-live.test.js` (строит синтетическое дерево рантайма в temp), или ввести статус SKIP с подсчётом `N passed, M failed, K skipped` (T-13).

### QA-10 — CI: узкая матрица и отсутствие ворот качества
- **Приоритет:** P2. **Тип:** CI/DevOps.
- **Файлы/строки:** `.github/workflows/ci.yml:1-16` (один job, `runs-on: windows-latest`, `node: [20, 22]`, шаги checkout/setup-node/`node tests/run-all.js`), `package.json:12-14` (`engines.node >=18`), `README.md:63`, `CONTRIBUTING.md:3` (CI: 20 и 22), `CONTRIBUTING.md:12` (zip пакуется вне репозитория; паковщика в `tools/` нет — проверено).
- **Факт:** нет Node 18 (заявлен в `engines` и README) и Node 24 (LTS; именно на 24 снят `docs/TEST-REPORT-092.md`); нет `fail-fast: false`, `timeout-minutes`, `concurrency`, кеша; `actions/checkout@v4` и `setup-node@v4` не запинены по SHA; `on: [push, pull_request]` даёт двойной прогон для PR из той же ветки; в репозитории нет ни одного статического анализатора (`eslint`/`prettier`/`tsconfig` отсутствуют — проверено `ls -a`); нет job’ов для `tools/check-release.js`, `tools/compat-check.js`, `tools/verify-artifacts.js`.
- **Последствия:** единственный артефакт, который получает пользователь (zip с бинарниками, которых нет в git), не собирается и не проверяется автоматикой; нижняя граница Node не тестируется; регрессии, которые ловятся линтером, обнаруживаются только вручную.
- **Исправление:** матрица `[18, 20, 22, 24]`, `fail-fast: false`, `timeout-minutes: 20`, `concurrency`, кеш setup-node; job `package` (собрать zip из `git archive` + рантаймы по `docs/RUNTIME.md`, затем `node tools/check-release.js <zip> --ver=<version>`), job `compat` (`node tools/compat-check.js`), job `lint` (хотя бы `node --check` по всем `.js` — 267 файлов; далее eslint), при желании `ubuntu-latest` (см. QA-11).

### QA-11 — Кросс-платформенность не проверяется
- **Приоритет:** P3. **Тип:** платформа/тесты.
- **Файлы/строки:** `server/appwindow.js:112-118` (ветки `open`/`xdg-open`), `tests/api.test.js:106`, `tests/launch-hooks.test.js:47,73`, `tests/godot-launch.test.js:17` (`/bin/true` как fallback для не-Windows), `process.platform` ещё в `unity.test.js`, `unity-il2cpp.test.js`; нормализация путей с `\` — `server/index.js:741`, `:1385`.
- **Факт:** CI только `windows-latest`. При этом 42 набора содержат пути с буквой диска (`C:\…`), 15 упоминают `cmd.exe`. Прогона на Linux/macOS не было ни разу; на этой машине проверить нельзя (нет Docker/WSL-дистрибутива).
- **Последствия:** кроссплатформенные ветки (открытие браузера по умолчанию, нормализация путей exe) не проверены; заявленная кроссплатформенность `appwindow.js` декоративна.
- **Исправление:** явно записать «поддерживается только Windows» (уже сказано в README, но не в `docs/RUNTIME.md`/CONTRIBUTING) **или** добавить информационный `ubuntu-latest` job (`continue-on-error: true`) и отдельно исправить/пометить Windows-зависимые тесты.

### QA-12 — Раннер `tests/run-all.js`: таймаут, вывод, отчёты
- **Приоритет:** P3. **Тип:** инфраструктура тестов.
- **Файлы/строки:** `tests/run-all.js:23` (`timeout: 60000`), `:27-31` (вывод только `why.slice(-800)`), `:38-40` (только PASS/FAIL).
- **Факт:** замерено (Node 24, Windows 11): максимум 16.4 с (`inspector-matrix-087`), 15.0 с (`inspector-security-087`); суммарно 82 с; запас до таймаута 3.6×. На медленном CI-раннере запас меньше. Нет JUnit/JSON-отчёта, длительностей, статуса SKIP, ретраев; порядок фиксированный алфавитный, последовательный; при таймауте `status=null` и причина только в `r.error`.
- **Последствия:** возможен флейк по таймауту на медленном раннере; при падении обрезается начало сообщения об ошибке (стек/ассерт выше 800 символов теряется); CI не получает структурированных результатов.
- **Исправление:** таймаут 120 с, печать полного stderr (или 4 КБ), `--json`/JUnit-отчёт, статус SKIP и длительности, опционально параллельный запуск (тесты изолированы, порты эфемерные — проверено: `listen(0)` во всех HTTP-тестах).

### QA-13 — 52 из 120 наборов проверяют исходники регулярками
- **Приоритет:** P3. **Тип:** качество тестов.
- **Файлы/строки:** примеры: `tests/appwindow.test.js:56-78`, `tests/ui-092.test.js:26-52`, `tests/autotr-087.test.js:211-217`, `tests/fixes2-091.test.js`, `tests/async-hooks-090.test.js:62,104,147,178,212,249`, `tests/inspector-ui-087.test.js`, `tests/font-settings.test.js`.
- **Факт:** подсчитано: 52 файла читают `server/*.js`, `public/*.js` или `hooks/*` и делают `assert.ok(/regex/.test(src))`; часть из них параллельно имеет поведенческие тесты, часть — только текстовые.
- **Последствия:** тест зелёный при сломанном поведении и красный при безобидном рефакторинге; стоимость поддержки растёт (любая правка строки в исходнике ломает проверку).
- **Исправление:** считать такие проверки «wiring-check» и не полагаться на них как на доказательство поведения; ключевые из них дублировать юнитом/HTTP (T-01…T-06, T-08 закрывают самые крупные пробелы).

### QA-14 — 16 эндпоинтов `index.js` без HTTP-тестов, включая деструктивный `/api/hooks/remove`
- **Приоритет:** P3. **Тип:** покрытие.
- **Файлы/строки:** `server/index.js` — `/api/wolf/translate`, `/api/library/locate`, `/api/dialog/pick-exe`, `/api/fs/drives`, `/api/fs/list`, `/api/ui-version`, `/api/cheat/presets/copy`, `/api/cheat/locks` (GET), `/api/cheat/locks/save`, `/api/fm/compare`, `/api/fm/archive/search`, `/api/fm/archive/diag`, `/api/fm/archive/verify`, `/api/hooks/remove` (`:5403-5412`, требует `confirm`, есть `dryRun`); `/api/overlay/topmost` (`:2893`) и `/api/inspector/preview` (`:4560`) упомянуты только в статических тестах.
- **Факт:** поиск по всем тестам: 14 путей — 0 вхождений; 2 пути — только в `ui-finish.test.js` / `inspector-ui-087.test.js` (проверка строк в `public/app.js`).
- **Последствия:** `removeHooks` покрыт юнитом (`hooks-update-090`), но HTTP-обвязка (`dryRun`, `confirm`, коды ошибок, `ROOT`) — нет; `/api/ui-version` (использует UI) не проверяется; `locks/save` пишет файл без покрытия.
- **Исправление:** `tests/routes-misc-093.test.js` (T-14).

### QA-15 — Silent-лаунчер скрывает ошибку и зависает на `pause`
- **Приоритет:** P3. **Тип:** UX/надёжность.
- **Файлы/строки:** `Start OpenTranslator (silent).vbs:6` (`sh.Run "…Start OpenTranslator.bat""", 0, False` — окно скрыто), `Start OpenTranslator.bat:10` (`if errorlevel 1 pause`).
- **Факт:** при ошибке (нет `node`, порт занят, сервер не поднялся — см. QA-03) `pause` ждёт нажатия клавиши в скрытой консоли; пользователь не видит ни текста, ни окна, процесс `cmd.exe` остаётся висеть.
- **Последствия:** «ничего не происходит»; диагностика невозможна без Диспетчера задач; в silent-режиме нельзя понять причину.
- **Исправление:** в silent-режиме не делать `pause` (флаг/переменная среды), писать `data/logs/launcher.log`, при ошибке показывать `Popup` из VBS; тест — T-15 (статическая проверка контракта «silent не вызывает pause»).

### QA-16 — `snapshot/delete` без `confirm`; слабая энтропия id и необработанная коллизия
- **Приоритет:** P3. **Тип:** политика целостности/тесты.
- **Файлы/строки:** `server/index.js:4290-4295` (удаление снимка без `needConfirm`), `server/cheathist.js:593`, `:644` (`id: 'sn-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2,7)`), `:605-609` (`getSnap` — первый по id), `:611-618` (`delSnap` — `filter(s => s.id !== id)` удаляет **все** совпадения).
- **Факт:** по сравнению с остальными деструктивными операциями (`saves/write`, `maps/patch`, `hooks/remove` — с `confirm`) удаление снимка подтверждения не требует. ID содержит 5 символов base36 из `Math.random()` (≈ 60 млн вариантов, не криптостойко); при совпадении id в одну миллисекунду `getSnap` вернёт первый, а `delSnap` удалит оба. Теста на коллизию (подмена `Date.now`/`Math.random`) нет.
- **Последствия:** низкая вероятность потери снимка при пакетном создании/импорте; расхождение confirm-политики (см. также SECURITY_AUDIT, пункт о маршрутах без confirm).
- **Исправление:** добавить `confirm`/`dryRun` для удаления (или обосновать исключение в SECURITY-документе); генерировать id через `crypto.randomBytes(6).toString('hex')`; тест T-17 (подмена ГПСЧ).

### QA-17 — `version-consistency.test.js` хардкодит версию
- **Приоритет:** P3. **Тип:** хрупкость теста.
- **Файлы/строки:** `tests/version-consistency.test.js:21`, `:25-43`, `:47-122` — литералы `'0.92'`, `'0.88'`… в ~40 местах.
- **Факт:** тест написан под 0.92; при бампе версии нужно править десятки строк, легко пропустить (тогда тест либо останется зелёным на старой версии, либо упадёт на безобидном месте). Репозиторий цикла 0.93, `package.json` — 0.92: это состояние, а не дефект, но именно оно делает бамп ручным.
- **Последствия:** риск ложного зелёного/красного при релизе; поддержка теста дорожая.
- **Исправление:** брать `pkg.version` и проверять его вхождение в README/README.ru/CHANGELOG/архив/матрицу/`/api/ui-version`; исторические разделы changelog проверять списком, не привязанным к текущей версии.

### QA-18 — Инструменты `tools/*` без тестов
- **Приоритет:** P3. **Тип:** покрытие.
- **Файлы/строки:** `tools/build-il2cpp-hook.js`, `build-unity-hook.js`, `build-unity-legacy-loader.js`, `build-unity-patcher.js`, `build-rgss-launcher.js`, `tools/godot-patch-build.js`, `tools/translate-all.js`, `tools/remove-from-game.js`, `tools/overlay-topmost.ps1`, `tools/launch-hidden.js`.
- **Факт:** 0 упоминаний в тестах у 9 из 10 (кроме `launch-hidden.js` — статическая проверка в `launch.test.js`). `remove-from-game.js` проверяется косвенно через `launch.uninstallTool` (`uninstall.test.js`). Тестируемы без .NET: `godot-patch-build.js`, `translate-all.js` (разбор аргументов/возобновляемость), `remove-from-game.js` (коды выхода 0/1/2), `launch-hidden.js` (usage → exit 2).
- **Последствия:** CLI-обёртки ломаются незаметно (неверные коды выхода, парсинг `--roots`/`--port`).
- **Исправление:** `tests/tools-cli-093.test.js` (T-18).

### QA-19 — `tools/check-release.js`: zip-ветки не покрыты, проверка поверхностна
- **Приоритет:** P3. **Тип:** релиз/покрытие.
- **Файлы/строки:** `tools/check-release.js:49-83` (`listZip`), `:198-238` (`readZipEntry`), `:61-70` (ZIP64), `:103-107` (`REQUIRED_DIRS` — «хотя бы один файл»), `:24`, `:176-195` (`--ver` необязателен), `:109-125` (FORBIDDEN), `tests/check-release.test.js:19-33` (пакет собирается только как каталог).
- **Факт:** тесты гоняют `check-release.js` только по каталогам; функции разбора zip, ZIP64-ветка и чтение `version` из zip не выполняются. `REQUIRED_DIRS` пройдёт, если в `runtime/mkxp-z/` лежит один файл-заглушка. Без `--ver` версия не сверяется. Список FORBIDDEN не содержит `tests/`, `docs/`, `.github/`, `*.zip`, `*.sha256` (не критично, но пакет может «протащить» лишнее).
- **Последствия:** ошибка в парсере zip (или в правиле версии для zip) проявится только на релизе; «полный пакет» может содержать пустые каталоги вместо рантаймов.
- **Исправление:** `tests/check-release-zip-093.test.js` (T-16): собрать минимальный zip (stored и deflate) без внешних зависимостей, проверить `--ver`, `--root`, отсутствие обязательного файла, ZIP64-заглушку; для `REQUIRED_DIRS` проверять минимальный набор файлов/размер.

### QA-20 — Снапшоты: ветки «пустой план» и `capped` не проверяются; `capped` достижим только подменённым файлом
- **Приоритет:** P3. **Тип:** покрытие/согласованность констант.
- **Файлы/строки:** `server/index.js:4326` (`!plan.length` → «в снимке нет значений для восстановления»), `:4327-4333` (`info.capped` → отказ), `server/cheathist.js:48-56` (`MAX_STATE_VARS/SWITCHES=4000`, `MAX_STATE_ITEMS=2000`), `:50` (`RESTORE_HARD_LIMIT = 20000`), `:446-470` (`restorePlanInfo`), `tests/restore-086.test.js:56` (только `capped === false`).
- **Факт:** проверено напрямую: максимальный план после `sanitizeState` = 14 000 команд (`capped:false`); `capped:true` получается только для несанитизированного состояния (25 000 переменных → `capped:true`, `fullTotal:20001`). Через HTTP состояние всегда проходит `sanitizeState` при сохранении/импорте, но `read()` (`cheathist.js:492-502`) не санитизирует — подменённый `<hist>.json` в `data/cheats/` даст `capped:true`. Ветка `!plan.length` (снимок без значений) не проверяется ни одним тестом.
- **Последствия:** защитная ветка `capped` не достижима штатными данными (несогласованность констант 20 000 против ~14 000), не покрыта тестом; пустой снимок не проверяется.
- **Исправление:** согласовать `RESTORE_HARD_LIMIT` с суммой лимитов `sanitizeState`; тест T-17: снимок с 25 000 переменных, записанный в файл истории напрямую, → `restore` отвечает `ok:false` с «план восстановления больше 20000» и ничего не применяет; снимок с пустым состоянием → `ok:false` с «нет значений для восстановления».

### QA-21 — RGSS-игра без `runtime/mkxp-z` запускается «вхолостую»: `ok:true`, предупреждений нет
- **Приоритет:** P2. **Тип:** runtime/покрытие.
- **Файлы/строки:** `server/launch.js:506-524` (`installRgssHook` не проверяет наличие mkxp), `:1914-1924` (`resolveLaunchTarget`: `if (mk) { launchExe = mk; … }` — при отсутствии mkxp `launchExe` остаётся оригинальным `Game.exe`), `server/index.js:2651-2661` (то же в `/api/launch`), `:2693-2734` (`launchWarnings`: для RGSS-без-mkxp предупреждения нет, есть только для IL2CPP/Tauri/плагинов), `:2773` (ответ `ok:true, warnings:[]`).
- **Факт:** проверено по коду: при отсутствии `runtime/mkxp-z/Game.x86_64.exe` (это состояние любого git-клона и чистого архива — см. §7) `findMkxp` возвращает `null`, хук `_OtScripts/ot_hook.rb` и `mkxp.json` в папке игры всё равно создаются, а запускается нативный `Game.exe` (родной RGSS Player), который `mkxp.json` не читает и хук не грузит. Пользователь видит `ok:true`, `warnings: []`, игра идёт без перевода. То же в CLI-ветке `--launch` (`index.js:5678-5690`).
- **Последствия:** для RGSS-игр в чистом чекауте или без установленного рантайма перевод молча не работает; в логах и ответе API нет признака деградации; отладка сводится к «хук не подключился».
- **Исправление:** в `installRgssHook`/`resolveLaunchTarget` и в обеих ветках запуска при `rgss && !mk` добавлять `launchWarnings.push('RGSS: плеер mkxp-z не установлен (runtime/mkxp-z) — перевод RGSS-игр недоступен')` (и/или отказывать в запуске с понятной ошибкой); тест T-19 (фикстура RGSS в temp, `runtime/mkxp-z` отсутствует → `warnings` содержит сообщение; с подставленным `Game.x86_64.exe` → `launchExe` равен плееру, предупреждения нет).

---

## 4. Карта тестового покрытия

### 4.1 Сводка

| Метрика | Значение |
|---|---|
| Наборы `tests/*.test.js` | 120 (+ `run-all.js` = 121 файл) |
| Строк в `tests/` | ~35 750; assert-вызовов ~9 940 |
| Серверный JS | 85 файлов (`server/` + `server/routes/` + `server/gameinspector/`), ~51 600 строк; `server/index.js` — 5 779 строк, `public/app.js` — 8 410 |
| HTTP-тесты (вызывают `createApp` или `http.request`) | 51 набор (53 — включая требующие `http` без запросов) |
| Наборы, читающие исходники как текст | 52 (см. QA-13) |
| Маршруты в `server/index.js` (метод+путь) | 163 |
| … из них с HTTP-тестом | 147 |
| … без HTTP-теста | 16 (QA-14) |
| Маршруты в `server/routes/*.js` | 22, **все без HTTP-тестов** (QA-01) |
| Итого HTTP-эндпоинтов | 185 (в `audit/ENDPOINTS.md` — 200 путей без методов) |
| Модули `server/*.js` с прямым упоминанием в тестах | 61 из 63 (`eventctx.js`, `launcher.js` — 0) |

### 4.2 Модули `server/*.js` — прямые тесты

| Модуль | Наборов | Ключевые наборы |
|---|---|---|
| `index.js` | 54 | `api`, `server-090`, `server-life`, `security`, `hook-token-087` |
| `launch.js` | 20 | `launch`, `launch-hooks`, `hooks-update-090`, `uninstall`, `unity*` |
| `cheatmv.js` | 10 | `cheatmv`, `mv-eval`, `cheat-act-086` |
| `config.js` | 8 | `config`, `appwindow`, `font-settings`, `themes` |
| `godotwrite.js` | 7 | `fm`, `font-engines`, `fm-protect-090` |
| `cheathist.js` | 6 | `cheathist`, `restore-086`, `security-mod-087` |
| `library.js` | 3 | `library`, `fixes2-091`, `font-settings` |
| `evalmv.js` | 5 | `mv-eval`, `perf-087`, `audit-fixes-087` |
| `scn.js` | 5 | `scn`, `krkr-xp3`, `font-engines` |
| `varloc.js` | 5 | `varloc`, `qa3-089`, `misc-086` |
| `uepakwrite.js` | 5 | `fm`, `fixes2-091`, `fm-protect-090` |
| `engines.js` | 4 | `engines`, `engines-fallback`, `ai` |
| `fm.js` | 4 | `fm`, `fm-protect-090`, `fixes2-091` |
| `cheatpresets.js` | 4 | `cheatpresets`, `security-mod-087`, `misc-086` |
| `cheatrgss.js` | 4 | `cheatrgss`, `cheat-act-086`, `fixes-088` |
| `mapper.js` | 4 | `mapper`, `mapper-devices`, `mapper-profiles-087` |
| `renpyvars.js` | 4 | `renpyvars`, `i18n-cmd-089`, `audit-fixes-087` |
| `trs.js` | 4 | `trs-editor`, `trs-session`, `fingerprint-092`, `collections` |
| `xp3.js` | 4 | `krkr-xp3`, `fm-protect-090`, `audit-fixes-087` |
| `autotr.js` | 3 | `autotr-087`, `autotr-lifecycle-091`, `fixes-088` |
| `batch.js` | 3 | `batch`, `engine-detect-090`, `qa2-089` |
| `cheats.js` | 3 | `cheats`, `cheatpresets`, `cheatmv` |
| `fonts.js` | 3 | `fonts`, `font-settings`, `font-engines` |
| `godottext.js` | 3 | `godot-text`, `font-engines`, `audit-fixes-087` |
| `overlay.js` | 3 | `overlay`, `misc-086`, `overlay-settings` |
| `rgssscripts.js` | 3 | `rgss2-scripts-091`, `mapeditor-092`, `textharvest-092` |
| `ue.js` | 3 | `ue`, `ue-pak`, `fm-protect-090` |
| `unity.js` | 3 | `unity`, `unity-bepinex`, `unity-il2cpp` |
| `wolf.js` | 3 | `wolf`, `wolf-read`, `font-engines` |
| `engine.js` | 2 | `engine-detect-090`, `fixes2-091` |
| `errorreport.js` | 2 | `error-report`, `finish` |
| `glossary.js` | 2 | `glossary`, `audit-fixes-087` |
| `rpa.js` | 2 | `fm-protect-090`, `audit-fixes-087` |
| `uelocres.js` | 2 | `ue-pak`, `audit-fixes-087` |
| по 1 набору | — | `appwindow` (`appwindow.test.js`, статика), `background` (`parallax`), `bgm` (`bgm`), `collections` (`collections`), `compat` (`compat-092`), `covers` (`covers`), `coverstore` (`fixes2-091`), `fingerprint` (`fingerprint-092`), `fmjournal` (`fm-protect-090`), `godot` (`godot-text`), `godotseam` (`godot-text`), `langdetect` (`langdetect`), `locale` (`locale`), `lzstring` (`saveeditor-092`), `mapeditor` (`mapeditor-092`), `msglog` (`msglog-092`), `saveeditor` (`saveeditor-092`), `sched` (`sched-091`), `security` (`security-090`), `session` (`trs-session`), `textharvest` (`textharvest-092`), `themes` (`themes`), `ue4ss` (`ue4ss`, skip без бинарников), `ueiostore` (`ue-iostore`), `unity-il2cpp` (`unity-il2cpp`), `varjson` (`varjson-090`), `xp3write` (`xp3write`) |
| **`eventctx.js`** | **0** | — (QA-02) |
| **`launcher.js`** | **0** | только строки в `appwindow.test.js:73-76` (QA-03) |

Примечание: «прямое упоминание» — `require('../server/<mod>')` или путь в тексте теста; многие модули дополнительно исполняются косвенно через `server/index.js` (54 набора). Для `gameinspector/conditions.js`, `entity.js`, `mvdata.js`, `relationships.js`, `asset.js`, `preview.js`, `adapters/*` прямых наборов нет — они исполняются косвенно через `gameinspector/index.js` в `gameinspector-087`, `inspector-*` (косвенное покрытие без адресных assert’ов на подмодуль).

### 4.3 `server/routes/*.js` — HTTP-эндпоинты без тестов (QA-01)

| Файл | Эндпоинты | Тесты |
|---|---|---|
| `routes/trs.js` | `GET /api/trs/fingerprint`, `POST /api/trs/invalidate` | нет HTTP-тестов (модуль `trs.js` покрыт `fingerprint-092`, `trs-editor`) |
| `routes/saves.js` | `GET /api/saves/list`, `/read`, `/backups`; `POST /write`, `/restore` | нет HTTP-тестов (модуль `saveeditor.js` — `saveeditor-092`) |
| `routes/compat.js` | `GET /api/compat/readiness`, `/check`, `/preflight`, `/matrix`, `/harvest/preview` | нет HTTP-тестов (модуль `compat.js` — `compat-092`) |
| `routes/events.js` | `GET /api/events/code`, `/context` | нет тестов вообще (QA-02) |
| `routes/msglog.js` | `GET /api/msglog`, `/stats`, `/context`; `POST /api/msglog/clear` | нет HTTP-тестов (модуль `msglog.js` — `msglog-092`) |
| `routes/mapeditor.js` | `GET /api/maps/list`, `/read`; `POST /api/maps/patch`, `/live-acts` | нет HTTP-тестов (модуль `mapeditor.js` — `mapeditor-092`) |

### 4.4 `server/index.js` — эндпоинты без HTTP-теста (QA-14)

`POST /api/wolf/translate`, `POST /api/library/locate`, `POST /api/dialog/pick-exe`, `GET /api/fs/drives`, `GET /api/fs/list`,
`GET /api/ui-version`, `POST /api/cheat/presets/copy`, `GET /api/cheat/locks`, `POST /api/cheat/locks/save`,
`GET /api/fm/compare`, `GET /api/fm/archive/search`, `GET /api/fm/archive/diag`, `POST /api/fm/archive/verify`,
`POST /api/hooks/remove` — 0 вхождений в тестах; `POST /api/overlay/topmost`, `GET /api/inspector/preview` — только статические проверки.

### 4.5 `tools/`

| Инструмент | Тесты |
|---|---|
| `check-release.js` | `check-release.test.js` (только каталоги; zip — нет, QA-19) |
| `compat-check.js` | `compat-092.test.js` (CLI-контракт) |
| `scan-engines.js` | `verify-artifacts.test.js` |
| `verify-artifacts.js` | `verify-artifacts.test.js`, `godot-text.test.js` |
| `launch-hidden.js` | статическая проверка в `launch.test.js` |
| `build-*.js` (5), `godot-patch-build.js`, `translate-all.js`, `remove-from-game.js`, `overlay-topmost.ps1` | нет (QA-18) |

### 4.6 Хуки и клиент

| Область | Покрытие |
|---|---|
| `hooks/mv/ot_hook.js`, `hooks/nw/ot_hook.js`, `hooks/renpy/ot_hook.rpy`, `hooks/rgss/ot_hook.rb` | статические проверки (`async-hooks-090`, `perf-hooks-087`, `fixes-091`, `fixes2-091`, `mv-message-refresh`, `overlay`, `locale`, `mapper*`) + VM-поведение для MV/NW (`async-hooks-090`) |
| `hooks/unity/OtHookCore.cs`, `hooks/unity/il2cpp/OtHook.cs`, `hooks/unity/Plugin.cs` | только статические проверки; поведение — нет (C# не исполняется) |
| `hooks/ue/ue4ss/.../OtHook` (Lua) | нет исполняемых тестов; `ue4ss.test.js` — skip без бинарников (QA-09) |
| `public/*.js` | 52 набора статических проверок + HTTP-тесты UI-контрактов; исполняемых браузерных тестов нет |

### 4.7 Заявленные требования → покрытие

| Требование/заявление | Где заявлено | Автотесты | Статус |
|---|---|---|---|
| `planId` — транзакционная защита (одноразовый план, TTL, привязка к op/exe/payload) | `docs/SECURITY-REPORT-090.md`, `docs/SECURITY-REPORT-092.md:11` | `security-090.test.js` (юнит, полный), `server-090` (restore), `inspector-graph-why-090` (inspector) | **частично**: `preset.apply`-потребление, регрессия T-SEC1, конкурентность, не-строка, cross-op — нет (QA-07); обязательность — вопрос SECURITY_AUDIT (SEC-03) |
| Снапшоты: экспорт/импорт, лимиты, вытеснение, восстановление, частичный результат, отмена, async-задание | `cheathist.js`, `index.js:856-895` | `cheathist`, `security-mod-087`, `restore-086`, `cheatmv` | в основном да; пустой план, `capped`, коллизия id, `snapshot/delete` без confirm — нет (QA-16, QA-20) |
| Планировщик: лимиты, приоритеты live>autotr>batch, отмена, дедупликация | `sched.js:5`, `ARCHITECTURE.md:40`, `DATA_FLOW.md:20` | `sched-091` (4 сценария), `release-085:158-166` (дедуп HTTP) | приоритеты не проведены (QA-05); отказ/переполнение/таймаут — нет (QA-06); дедупликация покрыта |
| Runtime: отсутствующая игра, отсутствующий рантайм, повреждённый хук | `launch.js`, `index.js:5665`, `docs/RUNTIME.md` | `/api/launch` с несуществующим exe — `api.test.js:102-103`; битый `.otbak` — `hooks-update-090:295-315`; отсутствие рантаймов — `compat-092` (деградация ожиданий) | **нет**: `--launch=<нет файла>` (CLI), RGSS-запуск без `runtime/mkxp-z`, повреждённый установленный хук при `refreshInstalledHooks`/`installMvHook` (битый `index.html`, дубли `<script>`), отсутствие `ot_rgss_launcher.exe` (QA-04, T-08/T-19) |
| Чистый git-чекаут (без бинарников) проходит тесты | `CONTRIBUTING`, `049945a` | `run-all` в чистом архиве | да (120/120), но 2 набора — пустые (QA-09) |
| CI Node 20/22 на Windows | `ci.yml` | — | есть; 18/24, линт, пакет — нет (QA-10) |

---

## 5. Node 18 / 20 / 22 / 24

| Утверждение | Источник | Проверка |
|---|---|---|
| `engines.node >= 18` | `package.json:13` | код не использует удалённых/новых API: нет `crypto.createCipher`, `url.parse`, `fs.exists`, `new Buffer`, `process.binding`, `structuredClone`, `Object.hasOwn`, `Array.at`, `AbortSignal.timeout`, `Promise.withResolvers`, `fs.glob`, `getBuiltinModule` (поиск по 267 JS-файлам) |
| zstd требует Node 22.15+ | `README.md:63`, `server/ue.js:353-354`, `server/godottext.js:683` | использование фиче-детектится (`typeof zlib.zstdDecompressSync === 'function'`), тесты пропускают GDC/RSCC при отсутствии zstd (`godot-text.test.js:107-109`, `font-engines.test.js:150-151`) — можно считать корректным |
| свой crc32 вместо `zlib.crc32` (Node 20.15+) | `server/wolf.js:32,45`, `server/saveeditor.js:825` | да, реализация своя — совместимо с 18 |
| CI: 20 и 22 | `ci.yml:10` | да |
| Локально: 24 и 26 | `TEST-REPORT-092.md:3`, этот аудит | прогон: 120/120 на v24.19.0 и на v26.12.1 |
| Node 18 | README/engines | **не тестируется нигде**; Node 18 — EOL; `npm test` на 18 не запускался (нет бинарника). Ожидаемые отличия: нет zstd → часть Godot/UE-функций недоступна (фиче-детектится), но UI/доки об этом не сообщают явно, кроме строки README |

Вывод: по коду совместимость с 18/20/22 выглядит достижимой, но фактически подтверждены только 24 и 26. Рекомендуется либо матрица CI `[18, 20, 22, 24]`, либо поднять `engines` до `>=20`/`>=22` и синхронизировать README/CONTRIBUTING.

---

## 6. Windows / Linux / macOS

- Продукт заявлен как Windows-only (`README.md:63`, `package.json` description), хуки и рантаймы — Windows-бинарники (DLL, `.bat`, `.vbs`, mkxp-z `Game.x86_64.exe`).
- В `server/appwindow.js:112-118` есть ветки `darwin`/`linux` (`open`, `xdg-open`); тесты местами подставляют `/bin/true` (`api.test.js:106`, `launch-hooks.test.js:47,73`, `godot-launch.test.js:17`) — то есть кроссплатформенность частично закладывалась.
- При этом 42 набора содержат пути с буквой диска, 15 — `cmd.exe`, нормализация путей в `server/index.js:741,1385` жёстко приводит к `\`.
- CI ни разу не запускался на Linux/macOS; проверить здесь невозможно (нет Docker/WSL-дистрибутива).
- Вывод: кроссплатформенность не подтверждена; нужно либо явно её снять (документация), либо добавить информационный job и починить Windows-зависимые тесты (QA-11).

---

## 7. Чистая установка (git archive без gitignored бинарников)

- `git archive --format=tar HEAD`: 337 файлов, 8 704 000 байт. Отсутствуют: `runtime/mkxp-z/`, `runtime/rgss-launcher/ot_rgss_launcher.exe`, `hooks/unity/bin/`, `hooks/unity/bepinex/`, `hooks/unity/melonloader/` (кроме исходников/README), `hooks/ue/ue4ss/dwmapi.dll` и дерево `ue4ss/` (кроме `Mods/OtHook`, `mods.txt`).
- `node tests/run-all.js` в распакованном архиве: **120 passed, 0 failed**, exit 0 (81.2 с). Это подтверждает коммит `049945a` («Compat tests: accept missing gitignored runtimes»).
- Но: `ue4ss.test.js` и `unity-bepinex.test.js` при этом реально не выполняются (`process.exit(0)` после печати «skip»), а `compat-092` ожидания понижены до `partial/unsupported`. То есть «зелёный» прогон в чистом чекауте слабее, чем в релизной папке (QA-09).
- Сервер из чистого архива запускается: в пробе лаунчера дочерний `server/index.js` поднялся и слушал порт (см. §1, п. 11); `data/` создаётся при старте (`data/hook-secret`), в репозиторий не пишется, т.к. запуск был в копии.
- `.gitattributes`: `*.bat`/`*.vbs` → `eol=crlf`; в архиве и рабочей копии оба файла с CRLF (проверено `file`/`git ls-files --eol`) — запуск в `cmd.exe` не сломается. `*.dll`/`*.exe`/`*.png`/`*.ico` — binary.
- `.gitignore`: `data/`, `node_modules/`, `*.log`, `*.otbak`, `*.corrupt`, `.trash/`, `runtime/mkxp-z/`, `runtime/rgss-launcher/*.exe`, `hooks/unity/bin/`, `hooks/unity/refs/`, `hooks/unity/bepinex/`, `hooks/unity/il2cpp/{bin,obj}/`, `hooks/unity/melonloader/**/*.dll`, `hooks/ue/ue4ss/dwmapi.dll`, `hooks/ue/ue4ss/ue4ss/*` (с исключениями для `Mods/OtHook` и `mods.txt`), `.env`. Замечание: нет правил для `*.zip`/`*.sha256` (релизные архивы) и `*.tmp` (временные файлы конфига создаются внутри `data/`, поэтому прикрыты).
- `node tools/check-release.js <чистый архив>` → exit 1, «ОТСУТСТВУЕТ (6)» — ожидаемо для git-чекаута; релизный пакет должен собираться с рантаймами (паковщика в `tools/` нет, `CONTRIBUTING.md:12`).

---

## 8. CI workflow (`.github/workflows/ci.yml`)

```yaml
name: tests
on: [push, pull_request]
permissions: { contents: read }
jobs:
  test:
    runs-on: windows-latest
    strategy: { matrix: { node: [20, 22] } }
    steps: checkout@v4 → setup-node@v4 → node tests/run-all.js
```

| Аспект | Состояние |
|---|---|
| ОС | только `windows-latest` (продукт Windows-only, но кроссплатформенные ветки не проверяются — QA-11) |
| Node | 20, 22; нет 18 (заявлен) и 24 (LTS/фактический прогон) — QA-10 |
| Дублирование прогонов | `on: [push, pull_request]` — для PR из ветки того же репозитория запускается дважды; нет `concurrency`/`cancel-in-progress` |
| Устойчивость | нет `timeout-minutes`, нет `fail-fast: false` (падение 20 отменяет 22), нет кеша setup-node |
| Безопасность цепочки поставок | `actions/checkout@v4`, `actions/setup-node@v4` — теги, не SHA; `permissions: contents: read` — правильно |
| Качество | нет линта/статического анализа; нет job’ов `check-release`, `compat-check`, `verify-artifacts` |
| Релиз | сборка zip и `.sha256` вне репозитория (паковщика нет); CI не проверяет ни один реальный пакет |
| Отчёты | нет артефактов/JUnit; при падении виден только вывод `run-all.js` (хвост 800 символов) |

Рекомендуемая конфигурация — в `TEST_PLAN.md`, раздел 6.

---

## 9. Перечень команд запуска (проверенных и штатных)

| Команда | Назначение | Проверено |
|---|---|---|
| `node tests/run-all.js` (= `npm test`) | все 120 наборов, последовательно, TEMP в отдельном каталоге | да (120/120, exit 0) |
| `node tests/<name>.test.js` | один набор (каждый — отдельный процесс) | да (`ue4ss`, `unity-bepinex` в чистом архиве; пофайловый замер) |
| `node tools/check-release.js <папка\|zip> [--ver=X] [--root=Y]` | проверка полноты релизного пакета | да (папка: рабочая копия и чистый архив) |
| `node tools/compat-check.js` | готовность окружения/рантаймов/движков (CLI) | нет (только по коду/тесту `compat-092`) |
| `node tools/verify-artifacts.js` | проверка артефактов перевода | нет (покрыт `verify-artifacts.test.js`) |
| `node tools/scan-engines.js` | поиск игр по корням | нет (покрыт `verify-artifacts.test.js`) |
| `node server/index.js [--port=N] [--launch=<exe>] [--no-browser]` (`npm start`) | сервер | да (через лаунчер в копии; прямой спавн — нет) |
| `node server/launcher.js [--launch=<exe>]` | лаунчер окна/сервера | да (проба `--port=`) |
| `node server/appwindow.js [url]` | открыть окно приложения | нет |
| `Start OpenTranslator.bat` / `…(silent).vbs` | запуск для пользователя | нет (только статическая проверка в `appwindow.test.js`) |
| `node tools/build-*.js`, `tools/godot-patch-build.js`, `tools/translate-all.js`, `tools/remove-from-game.js` | сборка/утилиты | нет |

---

## 10. Положительные наблюдения (проверено)

- Тесты герметичны: временные каталоги через `mkdtempSync`, эфемерные порты (`listen(0)`), сеть замокана (`fetchImpl`/`mockFetch`), `data/` репозитория не создаётся (проверено `git status` и отсутствием `data/`).
- `run-all.js` подменяет `TEMP/TMP/TMPDIR` на один каталог прогона и удаляет его (`:15-16`, `:35`) — мусор в системном `%TEMP%` не копится.
- `.gitattributes` корректно фиксирует CRLF для `.bat`/`.vbs`.
- Чистый `git archive` проходит 120/120 без бинарников (после `049945a`).
- Совместимость с Node 24 и 26 подтверждена прогоном; фиче-детект zstd и собственный crc32 сделаны осознанно (комментарии в `wolf.js:32`, `godottext.js:683`).
- `tools/check-release.js` корректно ловит `data/config.json`, `mkxp.json`, отсутствие обязательных файлов, несовпадение версии — покрыто `check-release.test.js` (кроме zip-веток).
- `sched-091`, `restore-086`, `security-090`, `server-090`, `inspector-graph-why-090`, `saveeditor-092`, `msglog-092` — сильные наборы с юнитами и HTTP; формат «юнит + HTTP с фейковым хуком» стоит тиражировать на `routes/*` и `eventctx`.

---

## 11. Ограничения аудита

- Node 18/20/22 и Linux/macOS не запускались (нет бинарников/контейнеров); выводы по ним — только по коду, CI и документации.
- Живые игры не запускались; поведение хуков в реальных движках не проверялось (это предмет `GAME_RUNTIME_AUDIT.md` и `docs/TEST-REPORT-092.md`).
- Проверка покрытия маршрутов выполнена по литеральным путям в тексте тестов; маршрут, вызываемый только через динамически собранную строку, мог быть учтён как непокрытый (для `routes/*.js` и 16 эндпоинтов `index.js` дополнительно проверено, что нет и шаблонных вызовов с соответствующими префиксами).
- Поведенческие находки по безопасности (`planId` необязателен, Origin-обход и т.п.) — в `audit/SECURITY_AUDIT.md`; здесь они упомянуты только как источник требований к тестам.

Подробный план новых тестов (имена файлов, сценарии, ожидания, трассировка на находки) — `audit/TEST_PLAN.md`.
