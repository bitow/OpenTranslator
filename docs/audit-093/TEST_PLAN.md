# TEST_PLAN — OpenTranslator 0.93 (новые тесты)

Дата: 2 января 2027. Связан с `audit/QA_AUDIT.md` (находки QA-01…QA-21). Дополняет существующие 120 наборов
`tests/*.test.js`, не меняя их.

## 0. Принципы и соглашения

1. **Один файл = один набор = один процесс.** Имя: `tests/<тема>-093.test.js` (раннер `tests/run-all.js` сам подхватывает `*.test.js`, сортирует по алфавиту).
2. **Герметичность.** Никаких реальных игр, `data/` репозитория, сети и портов по умолчанию: `createApp({...})` с путями в `mkdtempSync(os.tmpdir(), 'ot-…-')`, `dataRoot: tmp`, `listen(0, '127.0.0.1')`, `fetchImpl`/`mockFetch` для движка перевода. `run-all.js` уже подменяет `TEMP/TMP/TMPDIR` на каталог прогона (`tests/run-all.js:15-16`).
3. **Никаких тихих `process.exit(0)`** при отсутствии условий. Если сценарий требует бинарник/режим — либо fixture (как в `unity-il2cpp-live.test.js`), либо явный `SKIP` с сообщением (см. §5).
4. **Проверять контракт, а не реализацию.** Для новых маршрутов фиксируем: HTTP-код, поле `status`/`ok`, изменение файла на диске (или его отсутствие), запись в журнале (`security.event`). Для поиска — `assert.ok`, а не только regex по исходнику.
5. **Каждый новый тест должен падать при регрессии.** В описании сценария указано, какое изменение кода его уронит.
6. **Время.** Каждый набор ≤ 5 с; тяжёлые — через `spawnSync` с явным таймаутом ≤ 30 с.
7. **Нумерация сценариев** ниже = порядок проверок в файле; для каждого указано ожидание.

Матрица «находка → тест» — в §7. Порядок внедрения — в §8.

---

## 1. P0/P1 — закрыть первыми

### T-01. `tests/routes-saves-093.test.js` — HTTP-контракт `/api/saves/*` (QA-01)

**Зачем:** ни один из 5 эндпоинтов `server/routes/saves.js` не вызывается тестами; модуль `saveeditor.js` покрыт (`saveeditor-092`), маршруты — нет.

**Стенд:** `createApp` с `tmp`, `libraryFile`, `configFile`, `trsDir`, `glossaryDir`, `dataRoot: tmp`; фикстура MV-игры (`www/js/rpg_objects.js`, `data/*.json`, `Game.exe`) и один сохранённый файл в формате, который понимает `saveEditor.list` (взять способ из `tests/saveeditor-092.test.js`: `.rpgsave`/`.rmmzsave` LZString-base64 или generic JSON).

| # | Запрос | Ожидание |
|---|---|---|
| 1 | `GET /api/saves/list` (без `gameExe`) | 400, `{ok:false, error}` |
| 2 | `GET /api/saves/list?gameExe=<exe>` | 200, `ok:true`, массив `saves` содержит фикстуру с `id` и `rel` |
| 3 | `GET /api/saves/read?gameExe=<exe>` (без `id`) | 400, «нужен id» |
| 4 | `GET /api/saves/read?gameExe=<exe>&id=<id>` | 200, `ok:true`, содержимое (json/text) совпадает с фикстурой |
| 5 | `GET /api/saves/read?gameExe=<exe>&id=../../etc/passwd` | не 200 с содержимым: 400/404 (по `statusOf`: `invalid_input`/`traversal` → 400, `not_found` → 404); файл вне игры не прочитан |
| 6 | `POST /api/saves/write {gameExe, id, json:{...}}` (без `confirm`) | **200**, `ok:false`, `status:'confirm_required'` (так устроен `routes/saves.js:48`; тест фиксирует контракт), файл на диске не изменён |
| 7 | `POST /api/saves/write {gameExe, id, json:{…new…}, confirm:true}` | 200, `ok:true`, `backup` непустой; файл изменён; `GET /api/saves/read` отдаёт новое значение; `GET /api/saves/backups` содержит созданный бэкап |
| 8 | `POST /api/saves/write {gameExe, id:'nope', json:{}, confirm:true}` | 404 либо 200 с `ok:false, status:'not_found'` (сверить `statusOf`) |
| 9 | `POST /api/saves/write {gameExe, id, text:123, confirm:true}` | 400 (нужен json или text) |
| 10 | `POST /api/saves/restore {gameExe, rel:<бэкап>}` (без confirm) | 200, `ok:false`, `status:'confirm_required'`, файл не изменён |
| 11 | `POST /api/saves/restore {gameExe, rel:<бэкап>, confirm:true}` | 200, `ok:true`; чтение показывает восстановленное значение |
| 12 | `POST /api/saves/restore {gameExe, rel:'../../secret.json', confirm:true}` | 400/403, файл вне каталога данных не затронут |
| 13 | `GET /api/security/events?limit=50` после п. 7 | есть событие `kind:'save_write'` с `exe` и `msg` (бэкап) |
| 14 | `GET /api/saves/unknown` | 404 (не 500) |

**Ломает регрессию:** удаление/переименование любого из 5 обработчиков; смена кода `confirm_required`; пропажа бэкапа; ошибка в `statusOf`.

---

### T-02. `tests/routes-trs-093.test.js` — HTTP-контракт `/api/trs/fingerprint|invalidate` (QA-01)

**Стенд:** `createApp` с `trsDir` в tmp и mock `fetchImpl` (google-формат, как в `api.test.js`); `fingerprint` берётся из `createApp`/`require('../server/fingerprint')` для `CACHE_VERSION`.

| # | Действие | Ожидание |
|---|---|---|
| 1 | `GET /api/trs/fingerprint` (без `gameExe`) | 400 |
| 2 | `GET /api/trs/fingerprint?gameExe=<exe>` (кэш пуст) | 200, `ok:true`, `version === fingerprint.CACHE_VERSION`, `stats.total === 0` |
| 3 | `POST /api/game/translate {text, gameExe, from:'ru', to:'en'}` | 200, `translated` из мока (кэш заполняется) |
| 4 | `GET /api/trs/fingerprint?gameExe=<exe>&from=ru&to=en` | `stats.total >= 1`, `stats` согласован (fresh ≥ 1) |
| 5 | `POST /api/trs/invalidate {gameExe}` (без confirm/dryRun) | 200, `ok:false`, `status:'confirm_required'`, `dryRun:true`; файл кэша не изменён (сравнить байты) |
| 6 | `POST /api/trs/invalidate {gameExe, mode:'nope', dryRun:true}` | 400, «неизвестный mode» |
| 7 | `POST /api/trs/invalidate {gameExe, mode:'stale', dryRun:true}` | 200, `ok:true`, `matched` (число), `removed:0`, `dryRun:true`, `backup` отсутствует; файл не изменён (сравнить байты) |
| 8 | `POST /api/trs/invalidate {gameExe, mode:'all', confirm:true}` | 200, `ok:true`, `matched >= 1`; поле `backup` — путь существующего файла; после — `GET fingerprint` даёт `stats.total === 0` |
| 9 | повтор п. 8 | 200, `ok:true`, совпадений 0 (идемпотентно) |
| 10 | `POST /api/trs/invalidate {gameExe:'', confirm:true}` | 400 |

**Ломает регрессию:** выпадение обработчиков в `routes/trs.js`; снятие `confirm`/`dryRun`-гейта; потеря бэкапа файла кэша.

---

### T-03. `tests/routes-compat-093.test.js` — HTTP-контракт `/api/compat/*` и `/api/harvest/preview` (QA-01)

**Стенд:** `createApp` в tmp; фикстура MV-игры; библиотека пустая, затем 2 записи через `POST /api/library`. Тест не должен зависеть от наличия gitignored рантаймов (значения `runtime.*` — булевы, проверять только типы/структуру, как в `compat-092.test.js:396-410`).

| # | Действие | Ожидание |
|---|---|---|
| 1 | `GET /api/compat/readiness` | 200, `ok:true`, `version` строкой, `node.version === process.versions.node`, `typeof runtime.mkxpZ === 'boolean'`, `hooks.mv === true` |
| 2 | `GET /api/compat/check` (без `gameExe`) | 400 |
| 3 | `GET /api/compat/check?gameExe=<mv>` | 200, `version`, `engine`/`engineId` mv, массив `checks` содержит `runtime.*` и `game.*`, `warnings` — массив |
| 4 | `GET /api/compat/preflight?gameExe=<mv>` | 200, тот же результат, что и `check` (алиас) |
| 5 | `GET /api/compat/matrix` (пустая библиотека) | 200, `ok:true`, `libraryTotal:0`, `checked:0` |
| 6 | после добавления 2 игр: `GET /api/compat/matrix?limit=1` | `libraryTotal:2`, `checked:1`, `rows.length === 1` |
| 7 | `GET /api/compat/matrix?limit=999999` | `checked <= libraryTotal` (кламп 2000 не ломает ответ) |
| 8 | `GET /api/harvest/preview` (без `gameExe`) | 400 |
| 9 | `GET /api/harvest/preview?gameExe=<mv>&limit=2&cap=10` | 200, `ok:true`, `totalReturned <= 10`, `sample.length <= 2`, `sources` — массив ≤ 50 |
| 10 | `GET /api/harvest/preview?gameExe=<mv>&limit=500&cap=120000` | 200; `sample.length <= 200` (кламп), ответ не 500 |

**Ломает регрессию:** удаление любого из 5 обработчиков; смена структуры ответа `readiness`/`matrix`; отсутствие клампов `limit`/`cap`.

---

### T-04. `tests/routes-events-msglog-093.test.js` — `/api/events/*`, `/api/msglog*` и связка с `eventctx` (QA-01, QA-02)

**Стенд:** `createApp` в tmp, `dataRoot: tmp`; MV-фикстура с картой `Map001.json` (5×5, 1 событие, страница 0, команды: 101 (текст), 401 (текст «Привет»), 102 (выбор с вариантами)), `MapInfos.json`, `CommonEvents.json`; mock `fetchImpl`; журнал сообщений наполняется через `POST /api/game/translate` (сервер сам пишет в msglog, как в живом стенде — см. `docs/TEST-REPORT-092.md`, раздел 2) либо через `msglog.append`, если HTTP-пути нет.

| # | Действие | Ожидание |
|---|---|---|
| 1 | `GET /api/events/code` (без `gameExe`) | 400 |
| 2 | `GET /api/events/code?gameExe=<mv>&mapId=1` (без `eventId`) | 400 |
| 3 | `GET /api/events/code?gameExe=<mv>&mapId=1&eventId=1` | 200, `ok:true`, страницы/команды с расшифровкой текста, есть команда 401 |
| 4 | то же с `translate=1` | 200, тексты переведены моком (в ответе перевод, отличный от оригинала) |
| 5 | `GET /api/events/context?gameExe=<mv>&mapId=1&eventId=1` | 200, `ok:true`, `variants`/`variables`/`switches` (по фикстуре — непустые там, где есть условия) |
| 6 | `POST /api/events/code` | 404 (маршрут только GET; проверить, что не 500 и не обработка) |
| 7 | `GET /api/msglog?gameExe=<mv>` (журнал пуст) | 200, `ok:true`, `entries: []`/`total: 0` |
| 8 | `GET /api/msglog/stats?gameExe=<mv>` | 200, `ok:true`, числовые поля |
| 9 | прогнать 3 строки через `POST /api/game/translate`; `GET /api/msglog?gameExe=<mv>&limit=2` | `entries.length === 2`, `total >= 3`; есть `cursor`/`next` |
| 10 | `GET /api/msglog?…&search=<подстрока>` | только совпадения |
| 11 | `GET /api/msglog/context?gameExe=<mv>&text=Привет` | 200, `ok:true`, `context` содержит `mapId:1`, `eventId:1` и индекс команды (это прямая проверка `eventctx.messageContext`) |
| 12 | `GET /api/msglog/context?gameExe=<mv>&id=<id из п.9>` | 200, `context` непустой |
| 13 | `GET /api/msglog/context?gameExe=<mv>` (без id/text) | 400 |
| 14 | `GET /api/msglog/context?gameExe=<mv>&id=nope` | 404 |
| 15 | `POST /api/msglog/clear {gameExe}` (без confirm) | 200, `ok:false`, `status:'confirm_required'`; журнал не пуст |
| 16 | `POST /api/msglog/clear {gameExe, confirm:true}` | 200, `ok:true`; повторный `GET /api/msglog` → `total: 0` |

**Ломает регрессию:** любой из 6 обработчиков; ошибки `eventctx.messageContext`/`eventCode` (сейчас их не ловит ничто).

---

### T-05. `tests/routes-maps-093.test.js` — HTTP-контракт `/api/maps/*` (QA-01)

**Стенд:** `createApp` в tmp; MV-фикстура (`data/Map001.json` с 2 событиями, `MapInfos.json`), mock `fetchImpl` не нужен.

| # | Действие | Ожидание |
|---|---|---|
| 1 | `GET /api/maps/list` (без `gameExe`) | 400 |
| 2 | `GET /api/maps/list?gameExe=<mv>` | 200, `ok:true`, `maps` содержит mapId 1 (см. `mapeditor.findMaps`) |
| 3 | `GET /api/maps/read?gameExe=<mv>` (без `mapId`) | 400 |
| 4 | `GET /api/maps/read?gameExe=<mv>&mapId=1` | 200, `ok:true`, 2 события, координаты/страницы |
| 5 | `GET /api/maps/read?gameExe=<mv>&mapId=999` | 200 с `ok:false` (или 400) — зафиксировать фактический контракт, главное не 500 и без исключения |
| 6 | `POST /api/maps/patch {gameExe, mapId, patch}` (без `confirm`) | **200**, `ok:false`, `status:'confirm_required'`, `dryRun:true`; файл карты не изменён (байты) |
| 7 | `POST /api/maps/patch {gameExe, mapId, patch, dryRun:true}` | 200, `ok:true`, описание изменений; файл не изменён |
| 8 | `POST /api/maps/patch {gameExe, mapId, patch, confirm:true}` | 200, `ok:true`, `backup` непустой; рядом с игрой создан `.ot-backups/*` (или бэкап в `data/`); `read` показывает изменение; в `GET /api/security/events` есть `kind:'map_patch'` |
| 9 | `POST /api/maps/patch {… patch:{…невалидные координаты/id…}, confirm:true}` | 400 (`invalid_input`/`traversal`), файл не изменён |
| 10 | `POST /api/maps/patch {gameExe, mapId, patch:'строка', confirm:true}` | 400 «нужен patch (объект)» |
| 11 | `POST /api/maps/live-acts {engine:'mv', patch:{…}}` | 200, `ok:true`, `acts` — массив/объект, `notes` — массив |
| 12 | `GET /api/maps/read` для RGSS-фикстуры (опционально) | 200 с `editable:false`/примечанием, не 500 |

**Ломает регрессию:** 4 обработчика; снятие `confirm`/`dryRun`; пропажа бэкапа; смена кодов 400/200.

---

### T-06. `tests/eventctx-093.test.js` — юнит `server/eventctx.js` (QA-02)

**Зачем:** модуль 24 КБ не покрыт вообще; HTTP-тест T-04 проверяет только счастливый путь.

**Стенд:** `const { EventContext } = require('../server/eventctx')`; `new EventContext({ trs, msgLog, mapeditor (или функции чтения карт), … })` — по сигнатуре `server/index.js:1117`; фикстуры MV/RGSS в tmp; mock-переводчик.

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `eventCode(exe, mapId, eventId)` для MV-фикстуры без перевода | `ok:true`, список страниц, у каждой — команды с раскрытым текстом 401/101/102, индексы совпадают с `Map001.json` |
| 2 | `eventCode(..., {translate:true})` | тексты заменены переводом из `trs`/мока; индексы/структура не изменились |
| 3 | `eventCode` для несуществующего mapId/eventId | `ok:false` (или пустой список) без исключения |
| 4 | `eventCode` для RGSS-фикстуры (Marshal-данные) | страницы/команды читаются (или честный `ok:false` с причиной, если движок не поддержан) |
| 5 | `messageContext(exe, {text:<строка из 401>})` | `mapId`, `eventId`, `page`, индекс команды и `label` (команда/событие) |
| 6 | `messageContext` с `text` не из игры | пустой контекст (`null`/`mapId:null`) без исключения |
| 7 | `messageContext(exe, {src:'', mapId, eventId})` | контекст по явным координатам |
| 8 | битые данные карты (обрезанный JSON `Map001.json`) | `ok:false`/`null` с ошибкой, не throw |
| 9 | прототипные ключи в данных события (`{"__proto__": {...}}` в JSON-строке) | нет загрязнения `Object.prototype` (`({}).polluted === undefined`) |
| 10 | пустой `exe`/`null` | отказ без исключения |

**Ломает регрессию:** любая ошибка в расшифровке команд/выборе страницы; сейчас — вообще всё.

---

### T-07. `tests/launcher-093.test.js` — поведение `server/launcher.js` (QA-03)

**Требуемая правка (минимальная, для тестируемости):** вынести чистые функции и экспортировать:
`module.exports = { resolvePort, isOpen, openOrStart }`; `resolvePort(argv, env, configFile)` учитывает `--port=` (новое), затем `PORT`, затем `config.json`, затем 37883; `openOrStart` принимает `spawnImpl`/`openWindowImpl` (инъекция) либо `main()` запускается только при `require.main === module`.

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `resolvePort([], {}, config с port 38001)` | `38001` |
| 2 | `resolvePort([], {PORT:'38002'}, config 38001)` | `38002` (env приоритетнее конфига) |
| 3 | `resolvePort(['--port=38003'], {PORT:'38002'}, config 38001)` | `38003` (**новое поведение**, сейчас баг) |
| 4 | `resolvePort(['--port=abc'], {}, config 38001)` | `38001` (мусор игнорируется) |
| 5 | `resolvePort(['--port=70000'], {}, config 0)` | `37883` (вне диапазона) |
| 6 | `resolvePort([], {}, битый JSON)` | `37883` |
| 7 | `isOpen(занятый порт)` / `isOpen(свободный порт)` | `true` / `false` (поднять `net.createServer().listen(0)`) |
| 8 | `openOrStart` с занятым портом и `--launch=<exe>` | вызван `postLaunch` (мок) с тем же портом; окно открывается через `openAppWindow` (мок) |
| 9 | `openOrStart` со свободным портом | `spawn` вызван с `['server/index.js','--no-browser','--port=38003', …]` (тот же порт!), ожидание идёт по 38003; при `isOpen=true` окно открывается |
| 10 | спавн завершился ошибкой (`error`-событие) | ранний выход с кодом 1 и сообщением (без 30-секундного ожидания) |
| 11 | сервер не поднялся за отведённое время | дочерний процесс убит (`kill`), exit 1, сообщение с портом |
| 12 | Интеграционный (медленный, отдельный блок с таймаутом 40 с): `spawn(node, ['server/launcher.js','--port=<free>'])` в копии `server/`+`public/` в temp | процесс завершился ≤ 15 с, код 0, порт слушается (проверить `net.connect`), затем `kill` ребёнка; в `data/config.json` порт не менялся |

**Ломает регрессию:** возврат к `configPort()` без `--port=` (п. 3, 9, 12); удаление `kill` при таймауте (п. 11).

---

## 2. P2

### T-08. `tests/cli-startup-093.test.js` — запуск `server/index.js` как процесса (QA-04)

**Стенд:** копия `server/` и `public/` (и `package.json`) в `tmp` (`fs.cpSync(..., {recursive:true})`), т.к. `DATA_DIR` жёстко = `<root>/data` (`server/index.js:83`) и прямой спавн из репозитория создал бы `data/` в рабочей копии. Спавн: `spawn(process.execPath, ['server/index.js','--no-browser','--port='+freePort], {cwd: tmpCopy})`, ждать строку `OpenTranslator: http://127.0.0.1:<port>` в stdout (таймаут 15 с), затем HTTP `GET /api/ui-version`; в конце `child.kill()`.

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `parseArgv([])` / `['--port=1234']` / `['--launch=X']` / `['--no-browser']` / `['--port=abc']` / мусор | `{port:null,launch:null,noBrowser:false}` / `1234` / `launch:'X'` / `noBrowser:true` / `port:null` / без исключения |
| 2 | спавн с `--port=<free>` | процесс жив, в stdout строка с портом; `GET http://127.0.0.1:<port>/api/ui-version` → 200, `version === require('../package.json').version`; `/` → 200 HTML |
| 3 | приоритет: env `PORT=<free2>` и `--port=<free>` | слушается `--port` (проверить оба порта `net.connect`) |
| 4 | только env `PORT=<free2>` | слушается `PORT` |
| 5 | в `data/config.json` записан `port:<free3>`, env не задан | слушается `free3` |
| 6 | `--launch=<несуществующий путь>` | exit 1, в stderr «Игра не найдена: <путь>» (в течение ≤ 5 с) |
| 7 | `--launch=<заглушка cmd.exe>` | в stdout «Игра запущена, pid=…» (сервер продолжает слушать порт — в конце теста процесс убить); заглушка-игра стартовала и завершилась (`stdio:'ignore'` — stdin NUL, cmd.exe выходит); для exe создан файл читов (`data/cheats/*.json`, см. `cheats.fileFor`); авто-перевод не стартовал (игры нет в библиотеке) |
| 8 | `--no-browser` в спавне с `--launch` | окно браузера не открывается (проверить, что `openBrowser` не вызван: шпион через env или отсутствие CDP-подключения; минимум — процесс не висит) |
| 9 | SIGINT (и отдельно SIGTERM) | процесс завершается ≤ 2 с, код 0/`null`+signal, `server.close()` выполнен (буфер TRS сброшен: файл кэша содержит строку) |
| 10 | `EADDRINUSE` без `--launch` | exit 1, «Ошибка сервера: listen EADDRINUSE» (или аналогичное) |
| 11 | `EADDRINUSE` с `--launch=<exe>` и фейковым сервером на этом порту, принимающим `POST /api/launch` (200) | exit 0, в stdout «запуск делегирован работающему серверу»; фейковый сервер получил `{"exe": "<exe>"}` |
| 12 | `EADDRINUSE` с `--launch`, фейковый сервер отвечает 500 | exit 1, сообщение про занятый порт/оригинал Ot |
| 13 | `OT_RESTART_DELAY=50` в env | старт откладывается (строка о порте появляется не раньше чем через ~50 мс); `OT_RESTART_DELAY` удаляется из env |
| 14 | два спавна на один `tmpCopy` с разными портами | оба живы (нет блокировки по lock-файлу); `data/hook-secret` один и тот же (не перезаписывается случайно) |

**Ломает регрессию:** любой из путей `main()`; приоритет портов; ветка делегирования; обработка сигналов.

---

### T-09. `tests/sched-wiring-093.test.js` — проводка приоритетов планировщика (QA-05)

**Зачем:** `sched-091` проверяет только сам класс; проводка из `index.js`/`batch.js`/`autotr.js` — нет; сейчас batch идёт с prio 0.

**Стенд (юнит + HTTP):**

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | Статическая проверка проводки: `server/index.js` — в deps `BatchRunner` (`translateForGame` в объекте `new BatchRunner({…})`) присутствует `prio: 2`; в `translateBatchForGame` вызовы `translateForGame(..., { prio: 2 })` | regex по извлечённому фрагменту (brittle, но фиксирует контракт); **после правки** |
| 2 | Юнит: `new Scheduler()`; запустить 4 задачи с `prio` 0/1/2 через **реальный** `translateForGame` (создать `createApp` с mock `fetchImpl`, который держит промис) и проверить порядок выхода: `POST /api/game/translate` (live, 0), затем `autotr`-путь (`app.autotr` или `deps.translateForGame` — экспортируется ли? см. `createApp` возвращаемые поля), затем `batch` | порядок `live → autotr → batch`; параллелизм ≤ `translateMaxConcurrent` (конфиг 1) |
| 3 | Конфиг `translateMaxConcurrent:1`, `translateMaxPerGame:1`: 3 одновременных `POST /api/game/translate` (разные тексты) | к движку одновременно ≤ 1 запрос (mock считает активные), все 3 отвечают `ok` |
| 4 | Дедупликация: 2 одинаковых одновременных `POST /api/game/translate` | 1 вызов движка (как `release-085.test.js:158-166`); после завершения — повторный запрос с `refresh:true` даёт новый вызов |
| 5 | Дедупликация при ошибке: mock отвечает ошибкой; два одновременных запроса | оба получают ошибку; следующий запрос снова вызывает движок (inflight очищен — `index.js:1416-1420`) |
| 6 | Отмена: `POST /api/game/translate` с `AbortSignal`? (если HTTP-пути нет — юнит на `translateForGame(..., {signal})`) | `AbortError`, буфер TRS не пополняется, `stats().active` пуст |
| 7 | Google batch-путь: mock-движок google, `POST /api/batch/start` на фикстуре с 30 строками | зафиксировать, идёт ли поток через `trSched` (сейчас — нет); после решения (QA-05) — ожидание: лимит `translateMaxConcurrent` соблюдается и для batch |

**Ломает регрессию:** удаление `prio:2`; возврат batch к `translateForGame` без opts; поломка инвалидации inflight.

---

### T-10. `tests/sched-093.test.js` — граничные сценарии планировщика (QA-06)

**Стенд:** `const { Scheduler } = require('../server/sched')`, промисы с ручным разрешением, `await tick()`.

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `fn` возвращает rejected `Promise` | вызывающий получает **исходную** ошибку (не AbortError), слот освобождён (`stats().active` пуст), следующая задача из очереди запускается |
| 2 | `fn` бросает синхронно | промис реджектится этой ошибкой, слот свободен |
| 3 | `fn` не функция (`null`) | реджект `TypeError`, слот свободен |
| 4 | `limits=[]` | задача выполняется сразу, `stats().active` пуст |
| 5 | `limits=[{key:'x',max:0}]`, `[{key:'x',max:-1}]`, `[{key:'',max:1}]`, `[{key:'x'}]` | лимит игнорируется (задача выполняется), без исключения |
| 6 | нечисловой `prio` (`'low'`, `NaN`, `null`) | трактуется как 0, порядок FIFO |
| 7 | двойной `abort()` (дважды) | один AbortError, без unhandled rejection |
| 8 | `abort()` после resolve | промис уже resolved, ничего не меняется |
| 9 | `abort()` во время активной задачи, `fn` затем резолвится | вызывающий получил AbortError; слот освобождён после `fn`; `stats().queued===0` |
| 10 | `abort()` во время активной задачи, `fn` затем реджектится | вызывающий получил AbortError (не ошибку fn), слот освобождён, ошибка не всплывает наружу |
| 11 | 100 задач при `max:1`, отмена 50 из очереди | запущены ровно 51 (первая + 50 отменённых не считаются), `stats().queued===0` в конце |
| 12 | **переполнение** (после введения лимита очереди): `maxQueue:N`, N+1 задача | N+1-я отклоняется с `overloaded` (или документированным кодом), первые N выполняются; `stats()` не растёт |
| 13 | `stats()` форма | `{queued:number, active:Array<[key,count]>}`; ключи без нулевых значений |
| 14 | 1000 коротких задач подряд | все резолвятся, `active` пуст, нет утечки слушателей `abort` (после `abort()` — `signal` не держит ссылку; проверить `getEventListeners`-подобно через `removeEventListener`-шпион) |

**Ломает регрессию:** ошибки в `_launch`/`_release`; появление лимита очереди без теста; регресс AbortError.

---

### T-11. `tests/planid-093.test.js` — транзакционная защита на HTTP-уровне (QA-07)

**Стенд:** `createApp` в tmp + фейковый живой хук (как в `server-090.test.js`: опрос `/api/game/commands`, `snapshot`-фикстура), mock `fetchImpl`; библиотека с MV-игрой; создать снимок (`POST /api/cheat/snapshot`) и пресет (`POST /api/cheat/presets`).

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `POST /api/cheat/snapshot/restore {gameExe,id,dryRun:true}` | 200, `planId` (64 hex), `expiresAt`; в игре ничего не изменилось |
| 2 | `POST …/restore {gameExe,id,confirm:true,planId:<из 1>}` | 200, `ok:true`, создан автоснимок `pre-restore`; действия применены |
| 3 | повторить п.2 с тем же `planId` | 409, `status:'stale_plan'`; новых действий/снимков нет |
| 4 | `POST /api/cheat/snapshot/restore {…, confirm:true, planId:12345}` (не строка) | 409, `stale_plan` |
| 5 | `planId: {a:1}` / `planId: ['x']` | 409, `stale_plan` (не 500) |
| 6 | **T-SEC1**: dryRun → `{confirm:false}` (400 `confirm_required`) → `{confirm:true, planId}` | третий запрос **успешен** (`ok:true`), план не сожжён; четвёртый с тем же планом → 409 |
| 7 | `POST /api/cheat/presets/apply {gameExe,id,dryRun:true}` → `planId` | 200, `planId` есть |
| 8 | `POST /api/cheat/presets/apply {gameExe,id,confirm:true,planId}` | 200, `ok:true`, файл читов игры содержит команды пресета, `preSnap` создан (если хук жив) |
| 9 | повтор п.8 | 409 `stale_plan`; файл читов не изменён |
| 10 | план от restore (п.1) применить к `preset/apply` | 409 `stale_plan` (привязка `op`), действие не выполнено |
| 11 | план от preset применить к restore | 409 `stale_plan` |
| 12 | план, выданный для exe A, применить к exe B (та же игра-копия с другим путём) | 409 `stale_plan` |
| 13 | TTL: выдать план с `ttlMs` (если серверный выпуск позволяет) или подменить `security`-инъекцией `now` — прогнать `consumePlan` после истечения через прямое создание `createSecurity({now})` | 409 `stale_plan`/`expired`; на HTTP-уровне — не 200 |
| 14 | два параллельных `confirm` с одним `planId` (`Promise.all` двух POST) | ровно один 200, второй 409 `stale_plan`; действия применены один раз |
| 15 | `POST /api/inspector/activate {…, planId}` без dryRun-плана / повтор | по `gameinspector` (см. `inspector-graph-why-090`) — повтор даёт `stale_plan`; добавить, если не покрыто, для полноты |
| 16 | если политика ужесточена (QA-07 → SECURITY_AUDIT SEC-03): `restore/preset.apply/activate` с `confirm:true` **без** `planId` | 400/409 `plan_required`; при старой политике тест помечается `SKIP` с явным сообщением, а не молча |
| 17 | журнал: `GET /api/security/events?limit=50` | события `kind:'plan'` с `status` 404/409 (`unknown`/`used`/`mismatch`) |

**Ломает регрессию:** перенос `checkPlan` до `needConfirm` (п.6); потребление не того плана (п.10-12); гонка (п.14).

---

### T-12. `tests/config-hardening-093.test.js` — валидация конфига и устойчивость `config.js` (QA-08)

**Стенд:** `createApp` в tmp + `Config` напрямую; `POST /api/config` и `GET /api/config`.

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `POST /api/config {port:'abc'}` | **должно быть 400** и конфиг не изменён (сейчас 200 и сохранение); после фикса: `GET /api/config` → `port` прежний |
| 2 | `POST {port:0}`, `{port:-1}`, `{port:65536}`, `{port:1.5}`, `{port:null}` | 400/кламп к допустимому; файл не содержит невалидного значения |
| 3 | `POST {uiZoom:999}`, `{uiZoom:10}`, `{font:{fontScale:999}}`, `{aiTimeoutMs:-5}`, `{overlay:{opacity:1000}}` | клампы (80..150; 50..200; > 0; 0..100) или 400; зафиксировать итоговый контракт |
| 4 | `POST {theme:{mode:'light'}}` | 200; `theme.accent` не потерян (merge ветвей) |
| 5 | `POST {theme:null}`, `{theme:'x'}`, `{theme:[]}`, `{engines:null}`, `{engines:{google:null}}` | ветка не заменена (осталась прежняя), 200/400; `GET` не содержит `null` в ветке |
| 6 | `POST {__proto__:{polluted:1}}` (сырая строка тела) | `({}).polluted === undefined`; `GET /api/config` без `polluted` |
| 7 | `POST {constructor:{prototype:{x:1}}}` | то же |
| 8 | `POST` не-объект (`[]`, `"x"`, `123`) | 400 или 200 без изменений; конфиг не повреждён |
| 9 | `Config.load()` на файле с мусором (`{`, `[]`, `null`, `"x"`) | дефолты; рядом создан `<file>.corrupt` (только при не-ENOENT); `data` не содержит мусора |
| 10 | `Config.set('a.b.c', 1)` (глубокая вставка) | сохраняется, `get('a.b.c')===1`; `setDot` c `__proto__`/`constructor`/`prototype` — игнор |
| 11 | `Config.save()` дважды параллельно (два инстанса на один файл) | файл остаётся валидным JSON (tmp+rename), нет `*.tmp` в каталоге после завершения |
| 12 | `Config.mergePatch({engines:{openai:{model:'m'}}})` | соседние ключи `engines.openai.url/apiKey` сохранены |
| 13 | дефолты не мутируются: `c1.set('theme.mode','light')` → `new Config(file).load().get('theme.mode')` у второго инстанса на дефолтах | `'dark'` (проверка `DEFAULTS` не разделяет объекты) |
| 14 | `POST /api/config {port:<free>}` → перезапуск (если тест T-08 рядом) | сервер слушает новый порт (интеграционная связка) |

**Ломает регрессию:** снятие валидации (п.1-3); поломка `deepMerge`/`UNSAFE_KEYS` (п.5-8); атомарность (п.11).

---

### T-13. `tests/runner-report-093.test.js` + правки раннера — SKIP и отчётность (QA-09, QA-12)

**Требуемая правка `tests/run-all.js`:** обернуть исполнение в `if (require.main === module)` и экспортировать
`parseResult(stdout, stderr, status)` → `'PASS'|'FAIL'|'SKIP'` (SKIP — если процесс вышел 0 и в stdout есть строка `^SKIP:`),
`summarize(results)` → `{passed, failed, skipped}`; итоговая строка `N passed, M failed, K skipped`; при FAIL печатать
`why.slice(0, 4000) + '…' + why.slice(-800)` (а не только хвост); таймаут 120 000 мс; опциональный `--json=<file>`.

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `parseResult` для `SKIP: нет бинарников` + exit 0 | `'SKIP'` |
| 2 | `parseResult` для обычного exit 0 | `'PASS'` |
| 3 | `parseResult` для exit 1 с выводом | `'FAIL'`, причина включает начало и конец вывода |
| 4 | `parseResult` для `status=null`, `error=ETIMEDOUT` | `'FAIL'`, причина содержит сообщение ошибки |
| 5 | `summarize` для 2 PASS + 1 SKIP + 1 FAIL | `{passed:2, failed:1, skipped:1}`; exit-код при failed>0 = 1 |
| 6 | (стык) `ue4ss.test.js` и `unity-bepinex.test.js` после перевода на fixture-подход (T-13b) | в чистом архиве выполняются, а не печатают skip |

**T-13b (правка тестов, не новый файл):** перевести `ue4ss.test.js` и `unity-bepinex.test.js` на синтетическое дерево рантайма в `mkdtemp` (по образцу `unity-il2cpp-live.test.js:16-37`: создать `hooks/ue/ue4ss/{dwmapi.dll,ue4ss/UE4SS.dll,…}` и `hooks/unity/bepinex/{core/BepInEx.dll,winhttp.dll,winhttp_x86.dll,…}` заглушками, `installUe4ssHook`/`installUnityHook` с `otDir=tmpOt`) → оба набора выполняются без бинарников, `skip`-ветка удаляется.

> Не называть новый тест `*.test.js`, если он запускает `run-all.js` целиком (рекурсия); поэтому проверяем чистые функции после рефакторинга.

---

## 3. P3

### T-14. `tests/routes-misc-093.test.js` — 16 непокрытых эндпоинтов `index.js` (QA-14)

| # | Действие | Ожидание |
|---|---|---|
| 1 | `GET /api/ui-version` | 200, `version === pkg.version` |
| 2 | `GET /api/fs/drives` | 200, массив дисков/корней (не 500) |
| 3 | `GET /api/fs/list?path=<tmp>` | 200, список с фикстурным файлом; `path=../../..` → 400/403 (нет выхода за разрешённые корни) |
| 4 | `POST /api/library/locate {…}` (по имени/пути) | 200 с результатом или `ok:false`; без падения на пустом теле (400) |
| 5 | `POST /api/dialog/pick-exe` (если диалог) | в тестовой среде: 200/`ok:false`/503 с сообщением, не вешает процесс (вызов может открыть GUI — если так, тест должен быть `SKIP` в headless/CI с явной причиной) |
| 6 | `POST /api/cheat/presets/copy {id, …}` | 200, новый пресет с `source:'import'`/копией; невалидный id → 400/404 |
| 7 | `POST /api/cheat/locks/save {gameExe, kind, values}` + `GET /api/cheat/locks?gameExe` | 200 `ok:true`, locks содержит сохранённые значения; после — `GET` возвращает их |
| 8 | `GET /api/cheat/locks` без exe | 200 `{ok:true, locks:{}}` |
| 9 | `POST /api/fm/compare {gameExe, …}` | 200 с diff-структурой; нет файла → 404/`ok:false` |
| 10 | `GET /api/fm/archive/search?gameExe&q=` | 200, массив совпадений; `q` пустой → 400/`[]` |
| 11 | `GET /api/fm/archive/diag?gameExe` | 200 с диагностикой |
| 12 | `POST /api/fm/archive/verify {gameExe, …}` (без confirm и с confirm) | зафиксировать контракт; при наличии подтверждения — проверить `confirm_required` |
| 13 | `POST /api/hooks/remove {gameExe}` (без confirm) | 400 `confirm_required`, файлы не тронуты |
| 14 | `POST /api/hooks/remove {gameExe, dryRun:true}` | 200 `{ok:true, dryRun:true, removed:…}` (по `removeHooks`), файлы не тронуты |
| 15 | `POST /api/hooks/remove {gameExe, confirm:true}` на фикстуре с установленным MV-хуком | 200, хук удалён, оригинал восстановлен из `.otbak` (сравнить с исходным `index.html`), `ot_hook.js` нет |
| 16 | `POST /api/overlay/topmost` | 200/`ok:false` без падения; в тестовой среде (нет PowerShell) — `ok:false` с причиной |
| 17 | `GET /api/inspector/preview?gameExe&…` | 200 с предпросмотром или `ok:false` (по контракту `:4560`); без `gameExe` → 400 |
| 18 | `POST /api/wolf/translate {text, gameExe, …}` | 200 с mock-переводом или `ok:false` для не-Wolf; проверить, что принимает `gameDir`/`exe` и не пишет вне указанного каталога |

**Ломает регрессию:** удаление любого из 16 обработчиков; снятие `confirm` у `hooks/remove`; поломка `dryRun`.

---

### T-15. `tests/silent-launcher-093.test.js` — контракт silent-запуска (QA-15)

Мягкий, статический (GUI/`wscript` в CI не запускаем):

| # | Проверка | Ожидание |
|---|---|---|
| 1 | `Start OpenTranslator.bat`: pause только при явном «не silent» | после правки: `if not defined OT_SILENT if errorlevel 1 pause` (или эквивалент) |
| 2 | `Start OpenTranslator (silent).vbs` | выставляет `OT_SILENT=1` (или запускает `launcher.js` напрямую) и при ошибке показывает `Popup`/пишет лог |
| 3 | `Start OpenTranslator.bat` | ASCII-only (уже проверяется в `appwindow.test.js:67-69`), `%*` передаётся в `launcher.js`, порт не зашит |
| 4 | оба файла с CRLF в архиве/чекауте (`git ls-files --eol` / чтение байтов) | `\r\n` присутствует, `\n` без `\r` — нет |

---

### T-16. `tests/check-release-zip-093.test.js` — zip-ветки `tools/check-release.js` (QA-19)

**Стенд:** построить минимальный zip в тесте (без внешних зависимостей: написать локальные заголовки + центральный каталог + EOCD; метод 0 — stored, метод 8 — deflate через `zlib.deflateRawSync`) из фикстурного каталога (как в `check-release.test.js:19-33`), временно в `tmp`.

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | zip с полным пакетом (stored), `--ver=0.86`, корень `OpenTranslator/` | exit 0, «пакет полный», `version=0.86` (прочитано из zip) |
| 2 | тот же zip, deflate | exit 0 |
| 3 | zip без `runtime/rgss-launcher/ot_rgss_launcher.exe` | exit 1, «ОТСУТСТВУЕТ», имя файла в выводе |
| 4 | zip с `data/config.json` | exit 1, файл назван |
| 5 | zip с `runtime/mkxp-z/mkxp.json` | exit 1 |
| 6 | zip без общего корня (файлы в корне) | exit 0 при `--root` не задан и при `--root=` пустом |
| 7 | zip с версией 0.86 и `--ver=0.87` | exit 1, «версия 0.86 ≠ 0.87» |
| 8 | zip с версией и без `--ver` | exit 0 (версия не сверяется); **после правки** — `--ver` обязателен или предупреждение |
| 9 | zip без `package.json`/`manifest.json` при `--ver` | exit 1 |
| 10 | ZIP64-заголовок (можно сэмулировать: EOCD с `0xffffffff`/`0xffff` + ZIP64 EOCD + locator) | парсер не падает; имена читаются (или явная ошибка «ZIP64 не поддержан» — зафиксировать) |
| 11 | повреждённый zip (нет EOCD) | exit 1/2 с сообщением «ZIP: не найден конец центрального каталога», без stack trace |
| 12 | `REQUIRED_DIRS`: `runtime/mkxp-z/` с одним `stub.txt` | **сейчас exit 0**; после усиления — exit 1 (нужен `Game.x86_64.exe`/минимальный набор) |

---

### T-17. `tests/snapshots-edge-093.test.js` — снапшоты: пустой план, `capped`, коллизия id, delete без confirm (QA-16, QA-20)

**Стенд:** `CheatHistoryStore` в tmp + `createApp` с `cheatsDir` в tmp + фейковый MV-хук (как в `cheathist.test.js`); для `capped` — записать `<key>.hist.json` напрямую (`cheathist.fileFor(exe)`/`keyFor`) со 25 000 переменных.

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `restorePlanInfo({engine:'mv'})` и `restorePlan({engine:'mv'})` | `[]`, `total:0`, `capped:false` |
| 2 | `POST /api/cheat/snapshot/restore {gameExe, id:<пустой снимок>, confirm:true}` | 200, `ok:false`, «в снимке нет значений для восстановления»; действий в хуке нет |
| 3 | снимок с 25 000 переменных в файле истории → `POST …/restore {confirm:true}` | 200, `ok:false`, «план восстановления больше 20000», `total:20001`, ни одна команда не отправлена хуку |
| 4 | `restorePlanInfo(sanitizeState(макс. состояние))` | `total === 14000`, `capped === false` (фиксация текущей границы; при согласовании констант — обновить) |
| 5 | коллизия id: два `saveSnap` при подменённых `Date.now` и `Math.random` (monkey-patch в тесте, восстановить в `finally`) | **сейчас**: оба снимка с одинаковым id; `getSnap` возвращает первый, `delSnap` удаляет оба (документирует баг); после правки (id из `crypto.randomBytes`) — id разные, удаляется ровно один |
| 6 | `POST /api/cheat/snapshot/delete {gameExe, id}` без confirm | **сейчас** 200 и снимок удалён; после введения confirm — 400/200 `confirm_required`, снимок на месте |
| 7 | `POST /api/cheat/snapshot/delete` без `id` | 400 |
| 8 | `POST /api/cheat/snapshot/delete {id:'nope'}` | 200, `deleted:false` |
| 9 | `GET /api/cheat/snapshot/get?id=nope` | 404 |
| 10 | импорт `importSnaps` с 300 снимками (лимит `MAX_SNAPS`) | импортировано ≤ лимита; id уникальны |
| 11 | снимок с `state` содержащим `__proto__` (JSON-строка) | `sanitizeState`/импорт не загрязняет прототип |

---

### T-18. `tests/tools-cli-093.test.js` — CLI-обёртки `tools/*` (QA-18)

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | `node tools/remove-from-game.js` без аргументов | exit 1, stderr «Игра не найдена» |
| 2 | `node tools/remove-from-game.js <otDir> <нет exe>` | exit 1 |
| 3 | `node tools/remove-from-game.js <otDir без server/launch.js> <exe>` | exit 2, сообщение про `server/launch.js` |
| 4 | `node tools/remove-from-game.js <tmpOt> <фикстура с MV-хуком>` | exit 0, stdout «OpenTranslator удалён из игры», «Восстановлено из .otbak: …»; `index.html` восстановлен |
| 5 | `node tools/launch-hidden.js` без аргументов | exit 2, usage |
| 6 | `node tools/launch-hidden.js <несуществующий index.js> <exe>` | exit 1, «launch-hidden: не запустить сервер» (событие `error`, не unhandled) |
| 7 | `node tools/translate-all.js --port=abc` / без `--roots` | корректный разбор аргументов: либо usage/exit 2, либо дефолтный порт 37984 (зафиксировать контракт); процесс не виснет (запускать с таймаутом 10 с, `--roots` на пустой каталог) |
| 8 | `node tools/godot-patch-build.js` без аргументов | usage/exit 2 (или документированный дефолт), без stack trace |
| 9 | `node tools/translate-all.js --roots=<tmp с 0 игр>` (resume-state) | создаёт `data/translate-all-state.json` в **tmp-копии** (не в репозитории), отчёт пуст, exit 0 |
| 10 | `tools/overlay-topmost.ps1` | статическая проверка: не запускается в не-Windows, синтаксис не проверяем (или `SKIP` с причиной) |

**Важно:** каждый инструмент запускать с `cwd` = tmp-копия (или `--port`/`--roots` в tmp), чтобы не создавать `data/` в репозитории (`translate-all.js` пишет в `<root>/data`).

---

### T-19. `tests/runtime-missing-093.test.js` — отсутствующий рантайм/игра и повреждённый хук (QA-21, QA-04)

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | RGSS-фикстура (`Data/*.rxdata`, `Game.exe`-заглушка) и `otDir` **без** `runtime/mkxp-z`; `launch.resolveLaunchTarget(exe, otDir, '')` | после правки: `exe === gameExe` (плеера нет) и отдельный признак/предупреждение; `installRgssHook` не падает; в `POST /api/launch` (фейковый хук не нужен) `warnings` содержит сообщение про mkxp-z |
| 2 | та же фикстура, `otDir` с `runtime/mkxp-z/Game.x86_64.exe` (заглушка) | `resolveLaunchTarget` → `exe` = путь плеера, `cwd` = каталог игры, `gameExe` = исходный exe; `warnings` без сообщения про mkxp |
| 3 | RGSS + `runtime/rgss-launcher/ot_rgss_launcher.exe` (заглушка) + mkxp | `installRgssHook` возвращает объект; `installRgssLauncher` (если вызывается из `installRgssHook`) создаёт `Game.exe.otorig` и подменяет exe заглушкой; при отсутствии лаунчера — exe не подменяется и есть предупреждение |
| 4 | `POST /api/launch {exe: <несуществующий>}` | 404 «exe не найден» (как `api.test.js:102`) |
| 5 | `POST /api/launch {exe: <Tauri-подобная заглушка>}` (если воспроизводимо) или статически | `warnings` содержит предупреждение Tauri (как `:2715`) |
| 6 | повреждённый установленный хук: в игре `index.html` без нашего `<script>`, но `ot_hook.js` есть; `installMvHook` повторно | хук восстанавливается (скрипт вставлен один раз, без дублей), `index.html.otbak` корректен |
| 7 | `index.html` с двумя нашими `<script src="ot_hook.js">` (дубль) | после `installMvHook`/`removeHooks` дублей нет (или документированное поведение) |
| 8 | `index.html` нечитаем/нулевой длины | `installMvHook` не портит файл, возвращает `false`/ошибку без исключения |
| 9 | `refreshInstalledHooks`-путь: `POST /api/hooks/remove {dryRun:true}` на игре с повреждённым `.otbak` (обрезан) | `failed` содержит причину `corrupt`, текущий файл не перетёрт (как `hooks-update-090.test.js:295-315`), но через HTTP-маршрут (п. T-14 №13-15) |
| 10 | библиотека пуста, `POST /api/launch {id:'nope'}` | 400 «нужен exe или id» |

---

## 4. Изменения в тестах, которые не являются новыми файлами

| Что | Файл | Изменение |
|---|---|---|
| Убрать тихий skip | `tests/ue4ss.test.js:2-3`, `tests/unity-bepinex.test.js:2-3` | fixture-подход (T-13b), удалить `process.exit(0)` |
| Версия из package.json | `tests/version-consistency.test.js` | читать `pkg.version`; сверять вхождение в README/CHANGELOG/архив/матрицу/UI-версию; исторические разделы — списком (QA-17) |
| Опциональный `--json` | `tests/run-all.js` | см. T-13 |
| Пометить статические проверки | 52 файла (QA-13) | не обязательно менять код; в `CONTRIBUTING.md` зафиксировать, что regex-проверки — wiring-check, а поведение доказывается юнитом/HTTP |

---

## 5. Инфраструктура: `tests/run-all.js` (целевой контракт)

1. `if (require.main === module) main(); module.exports = { parseResult, summarize, main };`
2. Таймаут на файл 120 000 мс (сейчас 60 000; максимум измеренный 16.4 с).
3. Статусы: `PASS`, `FAIL`, `SKIP` (exit 0 + строка `SKIP: <причина>` в stdout). Итог: `N passed, M failed, K skipped`; exit 1 при `failed > 0`.
4. При `FAIL` печатать `why` до 4 КБ с начала и хвост 800 символов; для таймаута — отдельная строка `TIMEOUT after Xms`.
5. `--json=<path>`: `[{file, status, ms, error}]`, `--parallel=<n>` (опционально; тесты изолированы, порты эфемерные — проверено).
6. Печатать топ-5 медленных наборов в конце (для контроля запаса до таймаута).

---

## 6. CI (целевая конфигурация)

```yaml
name: tests
on:
  push:
    branches: [main, 'audit/**', 'release/**']
  pull_request:
concurrency:
  group: tests-${{ github.ref }}
  cancel-in-progress: true
permissions:
  contents: read
jobs:
  test:
    runs-on: windows-latest
    timeout-minutes: 25
    strategy:
      fail-fast: false
      matrix:
        node: [18, 20, 22, 24]
    steps:
      - uses: actions/checkout@<sha>            # закрепить по SHA
      - uses: actions/setup-node@<sha>
        with: { node-version: ${{ matrix.node }}, cache: npm }
      - run: node --check server/index.js          # быстрый smoke; далее eslint для всех server/*.js, tools/*.js, tests/*.js
      - run: node tests/run-all.js --json=test-results.json
      - uses: actions/upload-artifact@<sha>
        if: always()
        with: { name: test-results-node${{ matrix.node }}, path: test-results.json }
  compat:
    runs-on: windows-latest
    timeout-minutes: 10
    steps: [checkout, setup-node@22, 'node tools/compat-check.js']
  package:
    runs-on: windows-latest
    timeout-minutes: 15
    steps:
      - checkout
      # распаковать рантаймы из защищённого артефакта/кэша релиза (docs/RUNTIME.md), собрать zip, затем:
      - run: node tools/check-release.js OpenTranslator-${{ github.ref_name }}.zip --ver=<version>
  linux-info:
    runs-on: ubuntu-latest
    continue-on-error: true        # информационный, пока продукт Windows-only
    steps: [checkout, setup-node@22, 'node tests/run-all.js']
```

Обязательные требования к PR: зелёный `test` на всех 4 версиях Node; `package` — после появления паковщика (сейчас паковка вне репозитория — зафиксировать в `CONTRIBUTING.md` как технический долг QA-10).

---

## 7. Матрица «находка → тест»

| Находка | Тесты | Комментарий |
|---|---|---|
| QA-01 | T-01…T-05 | 22 эндпоинта `routes/*` |
| QA-02 | T-04, T-06 | `eventctx` юнит + HTTP |
| QA-03 | T-07 | лаунчер (юнит + интеграция) |
| QA-04 | T-08, T-19 | CLI/старт |
| QA-05 | T-09 | приоритеты планировщика |
| QA-06 | T-10 | граничные случаи `sched.js` |
| QA-07 | T-11 | planId HTTP |
| QA-08 | T-12 | config |
| QA-09 | T-13, T-13b | SKIP/фикстуры |
| QA-10 | §6 | CI |
| QA-11 | §6 (`linux-info`) | информационный job |
| QA-12 | T-13, §5 | раннер |
| QA-13 | §4 | пометить/дублировать |
| QA-14 | T-14 | 16 эндпоинтов |
| QA-15 | T-15 | silent-лаунчер |
| QA-16 | T-17 (№5-8) | snapshot/delete, id |
| QA-17 | §4 | version-consistency |
| QA-18 | T-18 | tools CLI |
| QA-19 | T-16 | check-release zip |
| QA-20 | T-17 (№1-4) | пустой план/`capped` |
| QA-21 | T-19 (№1-3) | RGSS без mkxp |

---

## 8. Порядок внедрения и критерии приёмки

**Волна 1 (P1, ~3–4 дня):** T-06 → T-01 → T-02 → T-03 → T-04 → T-05.
Критерий: все 22 эндпоинта `routes/*` вызываются HTTP-тестами; `eventctx` покрыт юнитом; в `tests/` нет файлов, читающих `server/routes/*.js` вместо вызова.

**Волна 2 (P2, ~3–4 дня):** T-07 (с правкой `launcher.js`) → T-08 → T-11 → T-12 → T-10 → T-09 (с правкой приоритетов) → T-13/T-13b → T-19.
Критерий: `node tests/run-all.js` в чистом `git archive` даёт `N passed, 0 failed, 0 skipped` (N ≥ 130), `--port=` работает через bat, `prio:2` присутствует в проводке, `POST /api/config {port:'abc'}` отвергается.

**Волна 3 (P3, ~2–3 дня):** T-14 → T-16 → T-17 → T-18 → T-15; затем §5 (раннер) и §6 (CI).
Критерий: CI зелёный на Node 18/20/22/24; `check-release` проверяется на zip в CI; `run-all` печатает `passed/failed/skipped` и JSON-отчёт.

**Definition of Done для каждого нового набора:**
- [ ] файл `tests/<тема>-093.test.js`, имя по соглашению, запускается `node tests/<файл>` и через `run-all.js`;
- [ ] нет сети, нет записи в рабочую копию (проверено `git status` после прогона), порт `0`, `data/` в `mkdtemp`;
- [ ] суммарное время ≤ 5 с (интеграционные — ≤ 30 с);
- [ ] тест падает при откате соответствующей правки (проверено вручную или мутацией);
- [ ] в шапке файла — ссылка на находку QA-xx и перечень сценариев (как в существующих наборах);
- [ ] `node tests/run-all.js` — без новых FAIL/SKIP; в сводке виден прирост числа наборов.
