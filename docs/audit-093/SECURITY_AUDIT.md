# Аудит безопасности OpenTranslator 0.93

Дата: 02.01.2027. Ветка: `audit/0.93` (версия в `package.json` — 0.92+). Область: `server/*`, `server/routes/*`, `server/gameinspector/*` (выборочно), `public/overlay.html`, `public/app.js`/`public/msglog.js` (выборочно), `hooks/mv/ot_hook.js`, `hooks/renpy/ot_hook.rpy`, `hooks/README.md`, тесты `tests/*` (только чтение). Метод: статический анализ исходников; сервер, игры и тесты не запускались. Реальные названия игр, личные пути и значения секретов заменены плейсхолдерами.

## Краткое резюме

Подтверждённых проблем — 6: P0 — 0, P1 — 1, P2 — 4, P3 — 1. Остальные находки — потенциальные риски и архитектурные рекомендации (P2–P3).

Главное: проверка Origin считает `Origin: null` и любой `http://localhost:<другой порт>` «страницей игры» для bridge-эндпоинтов (`server/index.js:1787-1818`). Любой внешний сайт через sandboxed iframe (Origin `null`) достучится до bridge-маршрутов, а для произвольного неверифицированного `gameExe` действует legacy-режим без токена — это даёт запись в `data/trs`, `data/msglog`, вызовы движка перевода и запись `ot_hook_ok.json` рядом с любым существующим `.exe`. Второй пласт: `planId` на сервере необязателен (`checkPlan` пропускает проверку при отсутствии `planId`), а часть изменяющих маршрутов вообще не требует `confirm` (в т.ч. откат JSON-переменной и переводы KrKr/Wolf/UE с произвольным каталогом). Плюс GET-маршруты с побочными эффектами доступны без Origin (CSRF через `<img>`).

## Находки

### SEC-01

- **ID:** SEC-01
- **Название:** Origin `null` и локальные origin с любым портом допускаются к bridge-эндпоинтам; legacy-режим принимает произвольный `gameExe` без токена
- **Приоритет:** P1
- **Тип:** Подтверждённая проблема
- **Файлы и функции:** `server/index.js` — обработчик `http.createServer` (проверка Host/Origin), `isBridgeOpenPath`, `isBridgeOpenRequest`, `hookAuth`, `hookAuthFor`; `server/index.js` — `/api/game/translate`, `/api/hook/hello`, `/api/hook/ready`, `/api/overlay/push`, `/api/overlay/toggle`; `server/evalmv.js` — `EvalMvQueue`; `server/trs.js` — `fileFor`; `server/msglog.js` — `keyFor`
- **Строки:** `server/index.js:356-374`, `server/index.js:460-510`, `server/index.js:1792-1818`, `server/index.js:3239-3297`, `server/index.js:3361-3426`, `server/index.js:1360-1414`, `server/index.js:332-348`
- **Сценарий воспроизведения:**
  1. Внешняя страница открывает `iframe srcdoc` с `sandbox="allow-scripts"` (без `allow-same-origin`) и делает `fetch('http://127.0.0.1:37883/api/game/translate', {method:'POST', body: JSON.stringify({gameExe:'C:\\Games\\НетТакой\\Game.exe', text:'произвольный текст'})})`. Браузер шлёт `Origin: null`, `Content-Type: text/plain` (без preflight).
  2. Сервер: `local` не совпадает, `ownOrigin=false`, `remoteSite = /^https?:/.test('null')` → `false`; путь входит в `BRIDGE_OPEN_PATHS`, значит проверка `if (origin && !ownOrigin && (...))` не срабатывает.
  3. В обработчике `hookAuthFor('C:\\Games\\НетТакой\\Game.exe')`: `hookVerified` не содержит путь, версии нет → `isLegacyVersion` даёт legacy → `return true` (строка 498).
  4. `translateForGame` пишет кэш `data/trs/<sha1>.json` и (через `msgLog.append`) `data/msglog/<sha1>.json`, дергает внешний движок перевода; ответ содержит `Access-Control-Allow-Origin: *` (строка 344), поэтому читается из sandboxed iframe.
  5. Аналогично `POST /api/hook/hello` с `exe` = путь к любому существующему `.exe` безусловно принимается в legacy-режиме и пишет `ot_hook_ok.json` в его каталог (`server/index.js:3399-3423`); `POST /api/overlay/push` и `/api/overlay/toggle` с произвольным `gameExe` меняют состояние оверлея.
  6. Дополнительно: страница, открытая с `http://localhost:<любой-порт>` или `http://127.0.0.1:<любой-порт>` (локальный dev-сервер, другой инструмент), тоже проходит `local=true`, `ownOrigin=false`, `remoteSite=false` — и для bridge-путей допускается с чтением ответа (`ACAO: *`).
- **Ожидаемое поведение:** bridge-эндпоинты доступны только реальному хуку игры (валидный `X-OT-Hook` + nonce/ts), либо UI на своём origin. `Origin: null` и чужие локальные порты не должны считаться доверенной страницей игры для пишущих маршрутов. Произвольный, ни разу не верифицированный `gameExe` не должен получать legacy-доступ к записи/переводу/`hello`.
- **Фактическое поведение:** `Origin: null` и любой localhost-origin допускаются к bridge-путям; любой неизвестный `gameExe` трактуется как «старый хук» и принимается без токена; ответы отдают `Access-Control-Allow-Origin: *`, если origin не свой.
- **Последствия:** с любого внешнего сайта (без установки ПО и без доступа к локальной сети, используя только браузер пользователя): запись файлов в `data/trs` и `data/msglog` с произвольным ключом exe (неограниченное число файлов/строк → заполнение диска), исчерпание квоты/денег внешнего движка перевода (до 200 з/с, burst 600), засорение журнала сообщений; запись `ot_hook_ok.json` рядом с любым существующим `.exe` (нужен путь; возможна также UNC-путь → SMB-запрос наружу); подмена/подделка диагностики хука; для реальных legacy-игр с известным путём — чтение очереди команд и подделка результатов (для новых хуков с токеном — только при отсутствии верификации).
- **Предлагаемое исправление:**
  - не считать `Origin: null` и чужие localhost-порты доверенными для пишущих bridge-маршрутов; для них требовать токен (как для 0.90-хуков) либо отдельный секрет моста в заголовке; для чтения разрешить только `/api/hook/ping` и явно перечисленные read-only маршруты;
  - в `hookAuthFor`/`hookAuth` не давать legacy-доступ произвольному exe: legacy-режим только для exe, который есть в библиотеке/известен серверу (или для запросов без `gameExe` только на чтение); для `hook/hello`/`hook/ready`/`game/translate`/`overlay/*` с `gameExe` вне библиотеки — 403;
  - валидировать `gameExe` как абсолютный путь к существующему `.exe` из библиотеки для всех записей (или как минимум для bridge-записей);
  - `sendJson`: не отдавать `ACAO: *` для не-own-origin запросов к не-bridge маршрутам и для ошибок; для bridge — только разрешённым origin (`null`/chrome-extension/file) и с учётом токена;
  - ограничить размер/количество per-exe кэшей и файлов msglog, добавить квоты.
- **Необходимые тесты:**
  - `Origin: null` + `POST /api/game/translate` с вымышленным `gameExe` → 403 (или 401) без токена;
  - `Origin: null` + `POST /api/hook/hello` с произвольным `.exe` вне библиотеки → 403, файл `ot_hook_ok.json` не создаётся;
  - `Origin: http://localhost:<чужой-порт>` + bridge-путь → 403 (кроме документированных публичных);
  - реальный legacy-хук из библиотеки без токена продолжает работать; после первого токена — строгий режим;
  - проверка, что `ACAO` не `*` для 403/чужих origin;
  - квоты: N запросов с разными `gameExe` не создают N файлов сверх лимита.

### SEC-02

- **ID:** SEC-02
- **Название:** `/api/inspector/var-json/rollback` изменяет переменную живой игры без `confirm` и без `planId`
- **Приоритет:** P2
- **Тип:** Подтверждённая проблема
- **Файлы и функции:** `server/index.js` — маршрут `/api/inspector/var-json/rollback`, `applyActPlan`, `cheathistLib.restorePlan`; `server/cheatmv.js` — `actCode('var.set'/'var.json')`
- **Строки:** `server/index.js:4738-4751`, `server/index.js:786-841`, `tests/server-090.test.js:235-237`
- **Сценарий воспроизведения:** при живом хуке MV/MZ и наличии снимка (например, созданного `var-json/apply`): `POST /api/inspector/var-json/rollback {"gameExe":"C:\\Games\\<Игра>\\Game.exe","id":1,"snapshotId":"<id снимка>"}`. `needConfirm`/`checkPlan` не вызываются; `cheathist.getSnap` находит снимок, `applyActPlan` ставит `var.set`/`var.json` в eval-очередь и ждёт результат. В тесте `server-090.test.js` этот же запрос выполняется без `confirm` и ожидает `ok:true`.
- **Ожидаемое поведение:** откат значения переменной — мутирующее действие живой игры; должен требовать `confirm:true` (и, как `var-json/apply`, предпочтительно `planId`/аудит-событие), как и остальные действия инспектора (`activate`, `run-event`, `var-json/apply`).
- **Фактическое поведение:** запрос выполняется без подтверждения и без плана; проверяется только наличие снимка и его принадлежность exe.
- **Последствия:** нарушение заявленной политики «опасные действия требуют подтверждения»; любой вызывающий с доступом к API (own-origin страница/XSS, локальный процесс, curl) может перезаписать значение переменной живой игры без явного подтверждения; в истории читов действие фиксируется как `snapshot.restore` без `confirm`-флага.
- **Предлагаемое исправление:** добавить `if (needConfirm(res, b, {snapshotId, id, consequences: ...})) return;` и (для единообразия) `checkPlan` перед `applyActPlan`; писать событие `security.event`; обновить тест, добавив проверку 400 `confirm_required`.
- **Необходимые тесты:**
  - rollback без `confirm` → 400 `confirm_required`, значение в игре не меняется, команда в очередь не ставится;
  - rollback с `confirm:true` → значение восстановлено;
  - rollback без/с неверным `planId` (если план вводится) → 409 `stale_plan`.

### SEC-03

- **ID:** SEC-03
- **Название:** `planId` необязателен: `checkPlan` пропускает проверку при отсутствии `planId`, у инспектора есть legacy-ветка без плана
- **Приоритет:** P2
- **Тип:** Подтверждённая проблема
- **Файлы и функции:** `server/index.js` — `checkPlan`, `issuePlan`, маршруты `/api/cheat/presets/apply`, `/api/cheat/snapshot/restore`, `/api/inspector/activate`; `server/gameinspector/index.js` — `activate`; `server/security.js` — `consumePlan`
- **Строки:** `server/index.js:767-778`, `server/index.js:4029`, `server/index.js:4339`, `server/index.js:4577-4591`, `server/gameinspector/index.js:709-763`, `tests/server-090.test.js:196-212`, `tests/inspector-graph-why-090.test.js:841-849`
- **Сценарий воспроизведения:**
  1. Получить план: `POST /api/cheat/snapshot/restore {gameExe, id, dryRun:true}` → `{planId}`.
  2. Выполнить опасную операцию **без** `planId`: `POST /api/cheat/snapshot/restore {gameExe, id, confirm:true}` → `checkPlan` видит `!b.planId` и возвращает `{ok:true}`; восстановление выполняется. Аналогично `/api/cheat/presets/apply` и `/api/inspector/activate` (в `gameinspector/index.js` ветка `if (planId) {...}`, иначе «прежнее поведение 0.87» — свежий расчёт + перепроверка).
  3. То же для `/api/mv/eval` и `/api/cheat/act` — у них `planId` вообще не предусмотрен, только `confirm`.
- **Ожидаемое поведение:** если `planId` заявлен как транзакционная защита (docs/SECURITY-REPORT-090/092: «одноразовые планы», «planId transaction checks for inspector actions»), сервер должен требовать его для restore/preset.apply/activate и отклонять запрос без него; иначе защита от TOCTOU/повтора не работает.
- **Фактическое поведение:** отсутствие `planId` — легальный путь, проверка пропускается; тесты прямо закрепляют «легаси-режим без planId».
- **Последствия:** «транзакционная» защита полностью зависит от клиента: любой вызывающий может её не использовать, просто не передав `planId`; между dryRun и confirm состояние не проверяется на сервере; одна и та же операция с `confirm:true` может повторяться (идемпотентности/дедупликации нет, кроме плана). Риск особенно значим для `inspector/activate` без плана.
- **Предлагаемое исправление:** сделать `planId` обязательным для `cheat/snapshot/restore`, `cheat/presets/apply`, `inspector/activate`: `if (!b.planId) return 409/400 plan_required`; убрать legacy-ветку или включать её явным серверным флагом (не из тела запроса); для `mv/eval` добавить план или хотя бы одноразовый nonce/аудит; синхронизировать docs.
- **Необходимые тесты:**
  - restore/preset.apply/activate без `planId` → 400/409, ничего не меняется;
  - с валидным `planId` → выполняется; повтор/чужой exe/истёкший TTL → `stale_plan`;
  - dryRun→confirm при изменившемся состоянии → `stale_plan` (и с планом, и без).

### SEC-04

- **ID:** SEC-04
- **Название:** `/api/krkr/translate`, `/api/wolf/translate`, `/api/ue/translate`, `/api/godot/build` пишут в произвольный каталог/по произвольному exe без `confirm`, `planId` и проверки библиотеки
- **Приоритет:** P2
- **Тип:** Подтверждённая проблема
- **Файлы и функции:** `server/index.js` — `/api/krkr/translate`, `finalizeKrkrPatch`, `/api/wolf/translate`, `/api/ue/translate`, `/api/godot/build`; `server/scn.js` — `translateKsFile`, `findKsFiles`, `krkrLoosePath`; `server/wolf.js` — `translateWolf`; `server/ue.js`/`uepakwrite.js`
- **Строки:** `server/index.js:2913-3046`, `server/index.js:3051-3140`, `server/index.js:3150-3230`, `server/index.js:2574-2605`, `server/index.js:219-265`, `server/scn.js:420-430`, `server/scn.js:638-641`
- **Сценарий воспроизведения:**
  - `POST /api/krkr/translate {"gameDir":"C:\\Games\\<ЛюбаяПапка>","mode":"patch"}` (или без `mode`) — `gameDir` берётся из тела без проверки по библиотеке; при наличии `data/*.ks` сервер перезаписывает `.ks` на месте (с `.otbak`) или пишет `ot-tr/...`/`patch.xp3`. Для loose-варианта `translateKsFile` пишет `srcPath` и `srcPath + '.otbak'`; `findKsFiles` не отсекает symlink-файлы.
  - `POST /api/wolf/translate {"gameExe":"C:\\Games\\<ЛюбаяПапка>\\Game.exe"}` — `detectWolf` по структуре, затем запись `Data/...` и `.otbak` в `path.dirname(exe)` (проверка `isInsideDir(dataRoot, loosePath)` есть только внутри Data).
  - `POST /api/ue/translate {"gameExe":"...\\Game.exe"}` — пишет `ot-tr/ue/patch.pak` в `dirname(exe)`.
  - `POST /api/godot/build {"gameExe":"...\\Game.exe","entry":"..."}` — запускает `tools/godot-patch-build.js` с произвольными `exe`/`entry`/`from`/`to` (spawn без shell, инъекции argv нет, но путь не ограничен библиотекой).
- **Ожидаемое поведение:** изменяющие файлы игры операции должны: (1) требовать `confirm:true` (и, желательно, `dryRun`/план), (2) быть привязаны к игре из библиотеки или к явно разрешённому корню, (3) писать только внутри каталога игры и проверять symlink/`realpath` перед записью, (4) логировать событие безопасности.
- **Фактическое поведение:** проверка Origin/Host есть (маршруты не bridge-open), но `confirm`/`planId`/членство в библиотеке отсутствуют; `gameDir`/`gameExe` принимаются как есть; записи выполняются сразу, без аудита и без ограничения на symlink-цели.
- **Последствия:** любой own-origin/без-Origin вызывающий (XSS в UI, локальный скрипт) может без подтверждения изменить файлы в произвольном каталоге, который похож на игру нужного движка (или создать `ot-tr`/`patch.xp3` в выбранном каталоге); возможна запись через symlink в `data/`; повреждение файлов игры при ошибке/недосмотре; обход политики подтверждений 0.90.
- **Предлагаемое исправление:** резолвить `gameExe`/`gameDir` через `library` (или `fm.rootFor`-подобную песочницу); добавить `needConfirm`/`dryRun` для любых записей; проверять `realpath` целевых файлов внутри gameDir (как в FM `safePath`); для `translateKsFile` отсекать symlink (`lstat`); писать событие `security.event`; для `/api/godot/build` валидировать `entry`/`from`/`to` и ограничить `exe` библиотекой.
- **Необходимые тесты:**
  - `gameDir`/`gameExe` вне библиотеки → 403/404 (или только при явном разрешении);
  - без `confirm` → 400 `confirm_required`, файлы не изменены;
  - `confirm:true` + dryRun → отчёт без записи;
  - symlink `data/x.ks` наружу → отказ/не пишет цель;
  - аудит-событие создаётся при реальной записи.

### SEC-05

- **ID:** SEC-05
- **Название:** GET-маршруты с побочными эффектами доступны без Origin (CSRF через `<img>`/навигацию): `/api/engines/test`, `/api/events/code?translate=1`, `/api/game/commands`
- **Приоритет:** P2
- **Тип:** Подтверждённая проблема
- **Файлы и функции:** `server/index.js` — проверка Origin (`if (origin && ...)`), `/api/engines/test`, `/api/game/commands`; `server/routes/events.js` — `/api/events/code`; `server/eventctx.js` — `eventCode`; `server/index.js` — `translateForGame`
- **Строки:** `server/index.js:1800-1809`, `server/index.js:3863-3873`, `server/index.js:4902-4906`, `server/routes/events.js:22-29`, `server/eventctx.js:332-336`, `server/index.js:332-348`
- **Сценарий воспроизведения:**
  1. На внешней странице: `<img src="http://127.0.0.1:37883/api/engines/test?engine=openai">` (или `engine=<настроенный платный>`). Браузер отправляет GET **без заголовка Origin**; `Host: 127.0.0.1:37883` проходит Host-проверку; условие `if (origin && ...)` не выполняется, т.к. `origin === ''`. Сервер вызывает `engines.translate(...)` → реальный запрос к внешнему/платному API (до 600 запросов/с, burst 2000 — лимит `api` по IP, а он один localhost).
  2. `<img src="http://127.0.0.1:37883/api/events/code?gameExe=C%3A%5CGames%5C%3CИгра%3E%5CGame.exe&mapId=1&eventId=1&translate=1">` — сервер читает карту/событие и при `translate=1` вызывает `translateForGame` (пишет кэш `data/trs`, дергает движок). `gameExe` не проверяется по библиотеке.
  3. `<img src="http://127.0.0.1:37883/api/game/commands?gameExe=<legacy-игра>">` — для неверифицированной (legacy) игры `hookAuth` проходит без токена, `mveval.poll(exe)` переводит команды в `sent` (ответ не читается из `<img>`, но очередь «съедается» — DoS для читов/снимков).
- **Ожидаемое поведение:** запросы без Origin от браузера не должны инициировать дорогие/изменяющие операции. Достаточно проверять `Sec-Fetch-Site`/`Sec-Fetch-Mode` (для cross-site subresource браузеры шлют `Sec-Fetch-Site: cross-site`, `Sec-Fetch-Mode: no-cors`) и/или перевести такие операции на POST с `confirm`/токеном; для GET-эндпоинтов с побочными эффектами требовать свой Origin/токен.
- **Фактическое поведение:** при отсутствии `Origin` сервер считает запрос локальным доверенным; `engines/test` и `events/code?translate=1` выполняют перевод/внешние вызовы/запись кэша, `game/commands` меняет состояние очереди.
- **Последствия:** blind-CSRF с любого сайта: расход квоты/денег платного движка (OpenAI-совместимый), нагрузка на сервер и внешние API, запись в кэш переводов по произвольному exe-ключу, «съедание» очереди eval-команд у legacy-игр (если путь известен), косвенная утечка факта наличия/настроек приложения по времени ответа.
- **Предлагаемое исправление:** для всех `/api/*` при отсутствии `Origin` проверять `Sec-Fetch-Site` (если заголовок есть и он `cross-site` — 403); либо требовать `Origin`/токен для GET с побочными эффектами; перевести `engines/test` и `events/code (translate=1)` на POST с `confirm`/dryRun; `game/commands` без `gameExe` или для неизвестного exe не трогать очередь; ключ rate-limit для GET не должен быть общим единственным на localhost (или снизить лимит для дорогих маршрутов); `events/code` проверять `gameExe` по библиотеке.
- **Необходимые тесты:**
  - GET `/api/engines/test`, `/api/events/code?...&translate=1` с `Sec-Fetch-Site: cross-site` и без Origin → 403, внешний fetch не вызывается;
  - GET `/api/game/commands?gameExe=<legacy>` без Origin → 403 или не меняет очередь;
  - обычный GET из UI (свой Origin) и curl без Sec-Fetch-* продолжают работать.

### SEC-06

- **ID:** SEC-06
- **Название:** `/api/hook/ready` обходит лимит `hookVer` (512) и помечает `verified:true` по наличию любого заголовка `X-OT-Hook`
- **Приоритет:** P3
- **Тип:** Подтверждённая проблема
- **Файлы и функции:** `server/index.js` — `/api/hook/ready`, `setHookVer`, `hookVer`, `security.noteHook`; `server/security.js` — `noteHook`
- **Строки:** `server/index.js:3361-3377`, `server/index.js:519-529`, `server/index.js:630-633`
- **Сценарий воспроизведения:**
  1. Многократно (например, из sandboxed iframe с `Origin: null`, лимит `hello/ping` 30/с) отправлять `POST /api/hook/ready {"exe":"C:\\<СлучайныйПуть>\\a.exe","version":"0.85"}`. Для неизвестного exe с legacy-версией `hookAuthFor` возвращает `true`, после чего строка 3371 делает `hookVer.set(readyExe, rVer)` **без** `setHookVer` и без ограничения размера Map (ограничение 512 реализовано только в `setHookVer` для `/api/hook/hello`). Параллельно `security.noteHook` пополняет `hooks` (лимит 1000, вытесняя старые записи — в т.ч. реальных игр).
  2. Для exe, который уже есть в `hookVer`/`hookVerified`, но запрос пришёл с **своего Origin** (`__otOwnOrigin`), `hookAuthFor` возвращает `true` без проверки токена; затем `security.noteHook(readyExe, { verified: !!hookHdr(req,'x-ot-hook') })` ставит `verified:true`, даже если передан заведомо неверный `X-OT-Hook` (проверки `hookTokenOk` здесь нет, в отличие от `/api/hook/hello`).
- **Ожидаемое поведение:** все записи в `hookVer` идут через `setHookVer` (с лимитом/вытеснением); `verified` — только по результату `timingSafeEqual` токена (как в `/api/hook/ready` 0.91/T-SEC5), а не по факту наличия заголовка; `/api/hook/ready` не должен принимать произвольный exe в legacy-режиме.
- **Фактическое поведение:** `hookVer` растёт неограниченно при запросах `ready` с legacy-версией; статус `verified` можно выставить некорректным заголовком (own-origin); диагностика `security.hooks()`/`/api/security/status` искажается, реальные записи вытесняются из `hooks`.
- **Последствия:** медленная утечка памяти (Map без ограничения, ключ до 1024 символов) при 30 запросах/с; искажение диагностики безопасности и `legacy[]`/`ready` в UI; ложное `verified:true` (не влияет на фактические проверки токена, но вводит в заблуждение и может использоваться в отчётности).
- **Предлагаемое исправление:** заменить `hookVer.set(readyExe, rVer)` на `setHookVer(readyExe, rVer)`; в `noteHook` для `ready` передавать `verified: hookTokenOk(...)` (или вообще не принимать `ready` без токена для не-legacy); ограничить `hookVer`/`notes` по размеру; для ready с exe вне известных игр — 403.
- **Необходимые тесты:**
  - 1000+ `ready` с разными exe не увеличивают `hookVer` сверх лимита (проверка через экспорт/интроспекцию или поведение);
  - own-origin `ready` с неверным `X-OT-Hook` → `verified:false`;
  - `ready` с exe вне библиотеки и legacy-версией без токена → 403 (или хотя бы запись не создаёт `ready:true`);
  - `/api/security/status` не теряет записи реальных игр после серии чужих ready.

### SEC-07

- **ID:** SEC-07
- **Название:** Eval-мост `/api/mv/eval` даёт произвольное исполнение JS в игре при одном лишь поле `confirm` (без плана/аудита); безопасный API для MCenter есть, но он не единственный путь
- **Приоритет:** P2
- **Тип:** Архитектурная рекомендация
- **Файлы и функции:** `server/index.js` — `/api/mv/eval`, `/api/game/commands`, `/api/game/commands/result`, `/api/mv/result`, `needConfirm`; `server/evalmv.js` — `EvalMvQueue.enqueue/poll/setResult`; `hooks/mv/ot_hook.js` — `commandTick`, `new Function`; `server/cheatmv.js` — `ACTS`/`actCode`; `server/index.js` — `/api/cheat/act`
- **Строки:** `server/index.js:4891-4900`, `server/index.js:4902-4929`, `server/index.js:755-763`, `server/evalmv.js:74-133`, `hooks/mv/ot_hook.js:855-860`, `server/index.js:4151-4235`, `server/cheatmv.js:2811-2860`
- **Сценарий воспроизведения:** `POST /api/mv/eval {"gameExe":"C:\\Games\\<Игра>\\Game.exe","code":"return fetch('http://127.0.0.1:37883/api/config').then(r=>r.text())","confirm":true}`. Маршрут не входит в `BRIDGE_OPEN_PATHS`, поэтому защищён Host/Origin (и не доступен с `Origin: null`), но для любой own-origin страницы/без-Origin вызывающего достаточно `confirm:true` в теле (это поле, а не подтверждение пользователя); `needConfirm` лишь возвращает 400 без него. Код ≤ 200 000 символов ставится в очередь; хук исполняет его как тело функции `new Function(EVAL_NAMES.join(','), code)` в контексте страницы игры. `planId` не предусмотрен, событие `security.event` не пишется.
- **Ожидаемое поведение:** произвольный JS-в-eval — отладочный инструмент с явной границей: либо отдельный режим/секрет/план, либо запрет в релизе/по умолчанию; журналирование каждого eval; ограничение частоты; для обычных читов/MCenter использовать только whitelist-API.
- **Фактическое поведение:** `/api/mv/eval` — полноценный eval-мост: любой вызывающий, который может поставить `confirm:true`, исполняет произвольный JS в игре; тот же `EvalMvQueue` используется безопасными маршрутами (`cheat/act`, snapshot/restore, inspector) — смешение доверенного и произвольного кода.
- **Последствия:** при XSS/CSRF на own-origin (или локальном вызове) — полное выполнение кода в контексте игры (доступ к `window`, `fetch`, DOM игры, `require` в NW.js-хуке в зависимости от окружения), обход whitelist-действий MCenter; отсутствие audit trail для произвольного кода; `confirm` не является барьером. Для обычного MCenter безопасный API есть: `/api/cheat/act` (ACTS whitelist + `cheatArgError` + `confirm` для всех мутирующих, кроме `doc.get`/`map.event`/`scan.search`/`lock.scanRelease`, + история) и `/api/inspector/*` (декларативные действ`/allow-list, снимки). `POST /api/cheats/apply` и `preset/apply` также принимают произвольные строки-команды, но требуют `confirm`.
- **Предлагаемое исправление:** ограничить `/api/mv/eval` (например, включать явным флагом `--dev-eval`/конфигом, требовать план из `dryRun`, писать `security.event` с хэшем кода, лимит частоты); отделить очередь «безопасных» команд от произвольного eval (или помечать `src:'eval'` и запрещать смешение); в UI не считать `confirm` подтверждением для eval; для MCenter использовать только `/api/cheat/act`/`inspector`; задокументировать остаточную возможность.
- **Необходимые тесты:**
  - `/api/mv/eval` без `confirm` → 400; с `confirm:true` (при включённом флаге) → ставит команду; при выключенном флаге → 403/404;
  - `security.event` пишется для каждого eval; лимит длины/частоты;
  - `cheat/act` не принимает `act` вне `ACTS`; мутирующие без `confirm` → 400/`confirm_required`;
  - проверить, что eval-команда не попадает в очередь/историю как «безопасное действие».

### SEC-08

- **ID:** SEC-08
- **Название:** `/api/launch` и `POST /api/library` запускают/принимают произвольный путь exe и аргументы; `generateBat`/`installHooksForGame` пишут файлы вне библиотеки
- **Приоритет:** P2
- **Тип:** Потенциальный риск
- **Файлы и функции:** `server/index.js` — `/api/launch`, `/api/library` POST, `installHooksForGame`; `server/launch.js` — `launchGame`, `generateBat`, `installMvHook`/`installNwHook`/`installRgssHook` и др.
- **Строки:** `server/index.js:2606-2615`, `server/index.js:1951-1999`, `server/index.js:1263-1279`, `server/launch.js:974-1025`, `server/launch.js:1511-1585`
- **Сценарий воспроизведения:** `POST /api/launch {"exe":"C:\\Windows\\System32\\calc.exe","args":""}` — `fs.existsSync` проходит, хуки не устанавливаются (нет маркеров движка), `launchGame` делает `spawn('C:\\Windows\\System32\\calc.exe', parseArgs(''))` и возвращает `{ok:true,pid}`. Или `POST /api/library {"exe":"C:\\Games\\<ЛюбаяПапка>\\Game.exe"}` (существование/расширение не проверяются) → `library.add`, `launchLib.generateBat(g.exe,...)` пишет `StartWithTool.bat` и `RemoveOpenTranslator.bat` в `path.dirname(exe)` (если каталог существует), затем `installHooksForGame(g.exe)` может записать файлы хуков в подходящие по маркерам каталоги (`www/js/ot_hook.js`, `BepInEx/...`, `_OtScripts/...`). Аргументы запуска — из тела `b.args`, без белого списка.
- **Ожидаемое поведение:** запуск/добавление — только для игр из библиотеки (или с явным `confirm`/`dryRun` и проверкой абсолютного пути/расширения/существования); `generateBat`/установка хуков — только в каталог игры из библиотеки; для `b.exe` в `/api/launch` не принимать произвольные системные exe; писать аудит-событие запуска.
- **Фактическое поведение:** `/api/launch` исполняет любой существующий exe с любыми аргументами; `/api/library` принимает произвольный путь и может писать `StartWithTool.bat`/`RemoveOpenTranslator.bat` (и файлы хуков при совпадении структуры) вне библиотеки; `confirm`/плана нет, события `security.event` для запуска нет.
- **Последствия:** own-origin вызывающий (XSS, локальный процесс) получает выполнение произвольного процесса/командной строки; запись bat-файлов в произвольный каталог (содержимое генерируется из пути; `batLit` убирает кавычки/`%`, но не CR/LF — путь с переводом строки в `exe` даёт инъекцию команд в `.bat`, если такой путь примет ФС/API); при `launch` стороннего exe с `OT_*` env и токеном хука в окружении — расширение поверхности.
- **Предлагаемое исправление:** для `/api/library` требовать `path.isAbsolute`, `.exe`, существование файла; для `/api/launch` — только `id`/exe из библиотеки (или `confirm` + проверка); `generateBat`: санитизировать CR/LF и управляющие символы в пути, не писать bat, если каталог/файл не из библиотеки; ограничить `args` (длина/белый список флагов); писать `security.event` с exe (без секретов).
- **Необходимые тесты:**
  - `/api/launch` с exe вне библиотеки → 403/404 (или `confirm_required`);
  - `/api/library` с несуществующим/не-.exe путём → 400; с путём вне разрешённых корней → отказ;
  - путь с `\r\n` в `exe`/`name` не создаёт исполняемых строк в bat;
  - `generateBat` не пишет вне каталога игры.

### SEC-09

- **ID:** SEC-09
- **Название:** Ряд разрушающих/изменяющих маршрутов не требует серверного `confirm`/`planId`/аудита (расхождение с заявленной политикой 0.90/0.92)
- **Приоритет:** P3
- **Тип:** Потенциальный риск
- **Файлы и функции:** `server/index.js` — `/api/library/remove`, `/api/trs/clear`, `/api/trs/set`, `/api/glossary` (POST/remove/batch), `/api/varloc/set|reset|import`, `DELETE /api/collections/:id`, `DELETE /api/themes/:id`, `/api/backgrounds/remove`, `/api/cheat/presets` (POST/delete), `/api/cheat/snapshot/delete`, `/api/cheat/history/clear`, `/api/cheat/locks/save`, `/api/cheat/snapshot/import`, `/api/mapper` POST, `/api/config` POST, `/api/session` POST, `/api/batch/start`, `/api/autotr/start`, `/api/ai/palette`
- **Строки:** `server/index.js:2238-2241`, `server/index.js:3506-3511`, `server/index.js:3497-3503`, `server/index.js:3681-3734`, `server/index.js:4840-4884`, `server/index.js:3849-3861`, `server/index.js:4988-4993`, `server/index.js:5048-5051`, `server/index.js:3936-3949`, `server/index.js:4290-4295`, `server/index.js:4264-4269`, `server/index.js:4243-4252`, `server/index.js:4397-4406`, `server/index.js:1920-1950`, `server/index.js:1880-1890`, `server/index.js:2829-2832`
- **Сценарий воспроизведения:** `POST /api/library/remove {"id":"<id>"}` удаляет запись библиотеки без подтверждения (UI-настройка `confirmDelete` проверяется только в браузере); `POST /api/trs/clear {"gameExe":"..."}` удаляет весь кэш переводов игры, тогда как `/api/trs/invalidate` требует `confirm`; `DELETE /api/collections/<id>` / `/api/themes/<id>` / `POST /api/backgrounds/remove` / `/api/cheat/presets/delete` / `/api/cheat/snapshot/delete` удаляют пользовательские данные без `confirm`; `/api/config` POST меняет настройки движков (URL/ключ) и UI; `/api/cheat/locks/save` сохраняет lock-статусы; etc. Все эти маршруты требуют Host/Origin (не bridge), но `confirm`/плана/аудита нет.
- **Ожидаемое поведение:** единый перечень опасных операций (как в `docs/SECURITY-REPORT-090.md` §2.4) должен покрывать удаление записей/кэша/коллекций/тем/пресетов/снимков, смену настроек движков (URL/ключ) и т.п.; для них — `confirm:true` (и `dryRun`, где уместно) + событие безопасности; либо явно задокументировать, какие маршруты считаются «неопасными».
- **Фактическое поведение:** серверная проверка `confirm` есть только у перечисленных в 090 маршрутов; удаление/очистка/изменение настроек выполняются сразу. Для `/api/trs/clear` защита даже слабее, чем у `/api/trs/invalidate` (там confirm есть). `config.confirmDelete` на сервере не проверяется.
- **Последствия:** случайное/ошибочное действие из UI (или вызов из консоли/скрипта/через XSS) необратимо удаляет кэш переводов, коллекции, темы, пресеты, снимки или запись библиотеки без подтверждения и без следа в `events.jsonl`; потеря пользовательской работы; для `/api/config` — смена URL движка может перенаправить будущие запросы с API-ключом на чужой хост (см. SEC-13).
- **Предлагаемое исправление:** ввести общий helper `needConfirm` для перечисленных маршрутов, писать `security.event` для удалений/очисток/смены config; для `/api/trs/clear` использовать тот же контракт, что `/api/trs/invalidate` (`confirm`/`dryRun` + бэкап); `confirmDelete` проверять на сервере при `/api/library/remove`.
- **Необходимые тесты:**
  - каждый перечисленный маршрут без `confirm` → 400 `confirm_required`, данные не изменены;
  - с `confirm:true` → операция выполнена, событие в `security.events()`;
  - `/api/trs/clear` создаёт бэкап/не удаляет без подтверждения.

### SEC-10

- **ID:** SEC-10
- **Название:** Save editor / map editor принимают произвольный `gameExe` (без привязки к библиотеке); saveeditor читает `.json` из произвольного каталога, mapeditor читает карту без `realpath` (symlink)
- **Приоритет:** P3
- **Тип:** Потенциальный риск
- **Файлы и функции:** `server/routes/saves.js` — `/api/saves/list|read`; `server/saveeditor.js` — `resolveGameDirs`, `list`, `read`, `dirsForEngine`, `makeFilePredicate`, `makeRootPredicate`, `walkCollect`, `isInsideDir`; `server/routes/mapeditor.js` — `/api/maps/read`; `server/mapeditor.js` — `resolveGameRoot`, `findJsonMapFile`, `readMap`
- **Строки:** `server/routes/saves.js:25-38`, `server/saveeditor.js:56-65`, `server/saveeditor.js:1411-1423`, `server/saveeditor.js:1556-1564`, `server/saveeditor.js:1677-1694`, `server/routes/mapeditor.js:23-29`, `server/mapeditor.js:108-119`, `server/mapeditor.js:178-195`
- **Сценарий воспроизведения:**
  1. `GET /api/saves/list?gameExe=<абсолютный путь к каталогу OpenTranslator>/data` — `resolveGameDirs` принимает любой существующий каталог как `gameDir`; движок определяется как `other`; `makeRootPredicate('other')` включает `*.json`; в списке появляется `config.json` (id = `save:<base64url('config.json')>`).
  2. `GET /api/saves/read?gameExe=<...>/data&id=save:Y29uZmlnLmpzb24` → возвращает распарсенный `data/config.json`, включая `engines.openai.apiKey`, если он задан. (Доступ к `/api/saves/*` требует Host/Origin-проверки, не bridge; тот же `apiKey` отдаёт и `GET /api/config`.)
  3. `GET /api/maps/read?gameExe=<любой каталог с www/data/Map001.json>&mapId=1` — `findJsonMapFile` проверяет `insideDir` лексически и `statSync` (следует symlink); `readMap` читает файл без `realpath`-проверки (в `patchMap` `safeRealInside` есть — строка 1136). Symlink `Map001.json` внутри каталога игры на файл вне игры будет прочитан (read-only).
- **Ожидаемое поведение:** операции save/map editor должны работать только с играми из библиотеки (как FM/BGM); путь игры проверять по `realpath`; чтение карты/сохранения — с проверкой, что реальный путь внутри каталога игры; `/api/saves/read` не должен отдавать произвольные JSON-файлы вне каталогов сохранений.
- **Фактическое поведение:** `gameExe` не сверяется с библиотекой; `resolveGameDirs` принимает любой каталог; `isInsideDir` — лексический (`path.resolve`), без `realpath`; `walkCollect`/листинг корня пропускают symlink-записи, но `readMap` и `restoreBackup` (`safeStat` → `statSync`) следуют symlink. Запись в saveeditor/mapeditor имеет `confirm`+бэкап и `realpath`-проверку в `patchMap`; `restoreBackup` проверяет `isInsideDir` лексически (symlink в `data/savebackups` может увести чтение за пределы backupDir — локальный сценарий).
- **Последствия:** own-origin/no-Origin вызывающий может перечислить/прочитать JSON-файлы из произвольных каталогов (включая `data/config.json` с API-ключом — хотя тот же ключ доступен через `/api/config`), прочитать карту по symlink вне игры; локальный злоумышленник с записью в `data/savebackups` может подсунуть symlink. Прямой path traversal через id/`mapId` не найден.
- **Предлагаемое исправление:** проверять `gameExe` по `library.list()` (или разрешать только корни игр библиотеки); в `resolveGameDirs`/`resolveGameRoot` делать `realpath` и проверять, что каталог — папка игры; в `readMap`/`read`/`restoreBackup` проверять `realpath` целевого файла (и backup) внутри разрешённого каталога; ограничить `makeRootPredicate('other')` только известными шаблонами имён сохранений, а не любыми `*.json`; `restoreBackup` — `lstat` + `realpath` бэклога.
- **Необходимые тесты:**
  - `gameExe` вне библиотеки → 403/404;
  - symlink `Map001.json` → read отклонён; symlink сохранения → read/write/restore отклонены;
  - `data/config.json` не попадает в `/api/saves/list` для каталога `data` (или такой gameExe отклонён);
  - symlink в `data/savebackups/<key>/...` → restore отклонён.

### SEC-11

- **ID:** SEC-11
- **Название:** `/api/dialog/pick-exe` пишет PowerShell-скрипт в предсказуемый `%TEMP%\ot-pick-exe.ps1` и запускает с `-ExecutionPolicy Bypass` (TOCTOU/подмена)
- **Приоритет:** P3
- **Тип:** Потенциальный риск
- **Файлы и функции:** `server/index.js` — `/api/dialog/pick-exe` (`OT_PICK_EXE_PS`, `psPath`, `spawn('powershell.exe', [...])`)
- **Строки:** `server/index.js:2209-2237`, `server/index.js:96-125`
- **Сценарий воспроизведения:** локальный процесс (или заранее созданный symlink/junction в общем `%TEMP%`) подменяет `%TEMP%\ot-pick-exe.ps1` между `fs.writeFileSync` и `spawn` либо после (файл не удаляется после выполнения); сервер запускает подменённый скрипт с `-NoProfile -ExecutionPolicy Bypass -File`. Также имя файла фиксировано — коллизия с другим запущенным экземпляром.
- **Ожидаемое поведение:** уникальный временный каталог/имя (`fs.mkdtempSync`), запись с `flag:'wx'`, закрытие/удаление после запуска, минимизация прав; не запускать изменяемый файл из общего `%TEMP%` с `Bypass`.
- **Фактическое поведение:** фиксированное имя в `os.tmpdir()`, запись `writeFileSync` (следует symlink), запуск до удаления, файл остаётся после запуска.
- **Последствия:** локальный процесс с теми же правами может добиться выполнения своего PowerShell-кода в контексте пользователя при вызове диалога; для локального threat-model это вне границы, но это классический TOCTOU-паттерн в общем каталоге (по заметке в `docs/audit/security-fm.md` он уже фиксировался).
- **Предлагаемое исправление:** создавать уникальный каталог `fs.mkdtempSync(path.join(os.tmpdir(), 'ot-pick-'))`, писать скрипт с `flag:'wx'`, запускать и удалять каталог в `finally`; по возможности встроить выбор файла в UI (`/api/fs/*` уже есть) и не использовать PowerShell-диалог (в UI он уже legacy).
- **Необходимые тесты:**
  - два параллельных вызова не конфликтуют по файлу;
  - после завершения временный скрипт/каталог удалены;
  - symlink на месте целевого файла не перезаписывается (запись `wx` → ошибка).

### SEC-12

- **ID:** SEC-12
- **Название:** Токен хука хранится в открытом виде в `ot_hook_config.json` в папке каждой игры; токен статичен и не ротируется
- **Приоритет:** P3
- **Тип:** Архитектурная рекомендация
- **Файлы и функции:** `server/launch.js` — `writeHookConfig`, `hookRuntimeInfo`; `server/index.js` — `hookTokenFor`; `hooks/*/ot_hook.*` — чтение `ot_hook_config.json` (hookToken)
- **Строки:** `server/launch.js:886-916`, `server/launch.js:839-858`, `server/index.js:420-438`, `hooks/nw/ot_hook.js:51`, `hooks/renpy/ot_hook.rpy:219-220`
- **Сценарий воспроизведения:** токен игры = `sha256(hook-secret + "\n" + normExe)[0..32]`; `writeHookConfig` пишет его в `ot_hook_config.json` рядом с хуком в каталоге игры (нужен для прямого запуска без env). Любой процесс/плагин/страница игры, читающий этот файл, получает действующий `X-OT-Hook` для игры; ротации нет (пока не сменится `data/hook-secret`).
- **Ожидаемое поведение:** секрет не должен лежать в каталоге игры в открытом виде без ограничения прав; лучше — выдавать краткоживущий токен через локальный канал/файл с ACL, ротировать при запуске, привязать к nonce/сессии; как минимум — документировать, что каталог игры должен быть доверенным, и не синхронизировать его.
- **Фактическое поведение:** токен хранится в plaintext в `ot_hook_config.json` (в отличие от `data/hook-secret` с mode 0600); статичен; `writeHookConfig` возвращает `hookToken` в объекте (не логируется).
- **Последствия:** при утечке каталога игры (шаринг, бэкап, синхронизация в облако, установка модов) токен становится известен и позволяет любому локальному/удалённому (в рамках локального API) процессу притворяться хуком этой игры: читать очередь eval-команд, подделывать результаты, писать msglog/кэш; для новых хуков 0.90 без nonce всё равно требуется nonce/ts (но при известном токене его легко сгенерировать). Токен не отзывается без удаления `data/hook-secret` (что ломает токены всех игр).
- **Предлагаемое исправление:** хранить токен в файле с ограниченными правами (`0600`) вне каталога игры или в `data/`; при прямом запуске выдавать короткоживущий токен/сессию; ротация при каждом запуске/перезапуске сервера (например, включать mtime/инстанс в токен); не писать токен в объект ответа `writeHookConfig` наружу; документировать доверие к каталогу игры.
- **Необходимые тесты:**
  - `ot_hook_config.json` не содержит `hookToken` в открытом виде (или файл с ACL 0600);
  - после ротации старый токен отклоняется;
  - прямой запуск хука по-прежнему получает рабочий токен.

### SEC-13

- **ID:** SEC-13
- **Название:** `GET /api/config` отдаёт `engines.openai.apiKey` любому запросу с собственным Origin или без Origin; API в целом не имеет аутентификации, `POST /api/config` меняет URL движка (куда уйдёт ключ)
- **Приоритет:** P3
- **Тип:** Архитектурная рекомендация
- **Файлы и функции:** `server/index.js` — `GET/POST /api/config`; `server/config.js` — `DEFAULTS.engines.openai.apiKey`; `server/engines.js` — `openaiChat`/`aiAsk`
- **Строки:** `server/index.js:1879-1890`, `server/config.js:78-91`, `server/engines.js:202-214`, `server/config.js:98-115`
- **Сценарий воспроизведения:** `GET /api/config` (own-origin или без Origin) → JSON содержит `engines.openai.apiKey` в открытом виде. `POST /api/config {"engines":{"openai":{"url":"https://<чужой-хост>/v1"}}}` меняет URL; следующий перевод/AI-запрос отправит `Authorization: Bearer <apiKey>` на новый URL. Защита — только Host/Origin; `confirm`/аудита для смены URL/ключа нет.
- **Ожидаемое поведение:** API-ключ не должен возвращаться в общем `GET /api/config` (маскировать/отдавать отдельным защищённым маршрутом или только `hasKey`); смена `engines.*.url`/`apiKey` — с `confirm:true` и событием безопасности; предупреждать/блокировать смену URL на не-loopback/неразрешённый хост без подтверждения; не логировать ключ (сейчас не логируется).
- **Фактическое поведение:** ключ виден в `GET /api/config` любому same-origin/без-Origin запросу; `POST /api/config` меняет URL без подтверждения; при этом сервер не журналирует apiKey (проверено: `console.log`/`event` не содержат ключа).
- **Последствия:** при XSS/CSRF на own-origin (или локальном вызове) — эксфильтрация API-ключа через `GET /api/config` и перенаправление будущих запросов с ключом на чужой сервер; в модели локального приложения это «доверие к same-origin», но ключ — основной секрет пользователя.
- **Предлагаемое исправление:** в `GET /api/config` возвращать `apiKey` только в маскированном виде (например, `<маска>`) и отдельный флаг `hasApiKey`; сохранять ключ через `POST /api/config` (write-only) или отдельный маршрут; для смены URL движка — `confirm:true` + аудит; запрещать не-loopback URL без явного подтверждения/предупреждения; не писать ключ в логи/отчёты (сейчас соблюдается).
- **Необходимые тесты:**
  - `GET /api/config` не содержит полный `apiKey` (только маску/флаг);
  - `POST /api/config` со сменой URL без `confirm` → `confirm_required`; с `confirm` → событие;
  - ключ не появляется в `data/logs/events.jsonl`, `console`-выводе и fm-journal.

### SEC-14

- **ID:** SEC-14
- **Название:** `/api/library/cover-url` следует HTTP-редиректам при загрузке обложки (проверка хоста только для исходного URL)
- **Приоритет:** P3
- **Тип:** Потенциальный риск
- **Файлы и функции:** `server/index.js` — `/api/library/cover-url`; `server/covers.js` — `sniffMime`
- **Строки:** `server/index.js:2373-2402` (`fetchImpl(src)` — строка 2388)
- **Сценарий воспроизведения:** `POST /api/library/cover-url {"id":"<id>","url":"https://<host>.steamstatic.com/<path>"}`; проверяется только `pu.hostname` исходного URL (`steamstatic.com`/`akamaihd.net`), затем `fetchImpl(src)` по умолчанию следует 3xx. Если на CDN возможен открытый редирект/подмена — запрос уйдёт на произвольный хост (внутренний/локальный), а тело ≤3 МБ будет проверено только как картинка (результат не отдаётся, но факт запроса/размер — да).
- **Ожидаемое поведение:** `fetch(src, { redirect: 'error' })` или ручная проверка каждого `Location` по тому же allowlist; ограничить протокол https; таймаут; не следовать на loopback/приватные адреса.
- **Фактическое поведение:** `redirect` не переопределён; allowlist применяется один раз к исходному URL; тело ответа проверяется `sniffMime` и сохраняется только при картинке (ошибки возвращаются текстом).
- **Последствия:** ограниченный SSRF (только если CDN отдаёт редирект, управляемый атакующим) — запросы к произвольным URL с сервера; утечка факта доступности внутренних ресурсов по коду/ошибке; в остальном — обычная загрузка обложки. Риск низкий, требует own-origin/no-Origin.
- **Предлагаемое исправление:** `redirect: 'error'` (или ручной follow до 3 шагов с повторной проверкой hostname/https), проверка IP после DNS-резолва (запрет loopback/private), таймаут, явный лимит.
- **Необходимые тесты:**
  - URL с редиректом на `http://127.0.0.1/...` или другой хост → 400/502, запрос не уходит;
  - обычный `https://<...>.steamstatic.com/...` работает;
  - не-https и чужие хосты → 400 (как сейчас).

## Ответы на отдельные вопросы

**(а) Можно ли выполнить опасную операцию без `planId`/`confirm`?**
- Без `planId` — да, для всех маршрутов, где он заявлен: `checkPlan` при отсутствии `planId` сразу возвращает `{ok:true}` (`server/index.js:770-778`), поэтому `cheat/snapshot/restore` и `cheat/presets/apply` с `confirm:true` без `planId` выполняются; `inspector/activate` имеет собственную legacy-ветку без плана (`server/gameinspector/index.js:709-763`); `mv/eval` и `cheat/act` плана не имеют вовсе. См. SEC-03.
- Без `confirm` — да, для ряда изменяющих/пишущих маршрутов: `/api/inspector/var-json/rollback` (SEC-02), `/api/krkr/translate`, `/api/wolf/translate`, `/api/ue/translate`, `/api/godot/build` (SEC-04), `/api/launch` и `/api/library` (SEC-08), разрушающие маршруты из SEC-09. Все мутирующие действия `/api/cheat/act` (кроме `doc.get`, `map.event`, `scan.search`, `lock.scanRelease`) и `inspector/apply|run-event|var-json/apply`, `cheat/snapshot/restore`, `cheat/presets/apply`, `cheats/apply`, `fm/*` требуют `confirm:true`.
- Отдельно: `confirm` — поле тела запроса, а не аутентификация; любой вызывающий, способный отправить запрос (own-origin/no-Origin), может поставить `confirm:true`. Это признано в docs; важно, что часть действий не требует даже его.

**(б) Как устроен `/api/mv/eval` и есть ли безопасный API для обычного MCenter?**
- `/api/mv/eval` (`server/index.js:4891-4900`): `POST {gameExe, code}`, `needConfirm` (нужен `confirm:true`), тело до 512 КБ, `code` ≤ 200 000 символов; `mveval.enqueue` кладёт `{id,code}` в очередь игры; хук (`hooks/mv/ot_hook.js`, `commandTick` раз в 400 мс) забирает через `GET /api/game/commands?gameExe=...` (bridge-путь, outer `hookAuth` при наличии `gameExe`; для неверифицированного/legacy exe — без токена), исполняет `new Function(EVAL_NAMES.join(','), code)` в контексте страницы игры и возвращает результат `POST /api/game/commands/result`; результат читается `GET /api/mv/result?id=...`. Очередь: до 100 команд/игра, 200 игр, TTL 60 с, результаты до 200 шт./16 МБ. Маршрут не bridge-open → Origin/Host-проверка; `planId`/аудита нет (SEC-07).
- Безопасный API для обычного MCenter есть: `/api/cheat/act` (`server/index.js:4151-4235`) — только `act` из `ACTS` движка (`server/cheatmv.js:2811-2860`/`cheatrgss.js`), серверная валидация аргументов `cheatArgError` (`4062-4150`), `confirm` для всех мутирующих, история/снимки «до»; `/api/inspector/*` — декларативные действия из allow-list, `activatePlan`/`activate`/`run-event` с `confirm`, снимки, проверка результата. `/api/cheats/apply`/`preset/apply` тоже принимают произвольные строки-команды, но с `confirm` (и пресеты — с проверкой движка/привязки); `mv/eval` — отдельный «сырой» канал, его стоит ограничить/выключить по умолчанию.

**(в) Path traversal / symlink в FM / saveeditor / mapeditor / архивах**
- FM: `safePath` (`server/fm.js:165-185`) нормализует сегменты (NUL, абсолютные пути, `..`, `:`, зарезервированные имена Windows, хвостовые точка/пробел), проверяет `assertInside` и разрешает symlink-цепочку (`resolveLinkChain`, 152-164) с `lstat` до существующего предка; `rootFor` берёт `realpathSync` каталога игры (461-483). Записи/удаления проверяют `lstat` на symlink (607, 665, 702, 958-959), бэкапы/корзина проверяются по sidecar/SHA-256, ротации чистятся. Обходов через FM не найдено. `allowCustomRoot` выключен по умолчанию (`OT_FM_ANY_ROOT=1` только явно).
- Saveeditor: id — base64url от `rel`, `read/write` ищут id только в `list()`; `walkCollect` пропускает symlink-записи (`1440`), корневые файлы — тоже (`1664`); `isAllowedRel` ограничивает пути шаблонами сохранений; `restoreBackup` проверяет `isInsideDir` для `backupDir/keyRoot` и `gameDir`, `_backupFile` — `isInsideDir`; `atomicWrite` — tmp+rename. Классического traversal нет, но: (1) `isInsideDir` лексический (без `realpath`); (2) `restoreBackup` использует `safeStat` (`statSync`) для кандидата-бэкапа, т.е. symlink внутри `data/savebackups/<key>/...` может увести чтение за пределы; (3) `gameExe` не сверяется с библиотекой → произвольный корень (SEC-10). `encodePayload`/`zipRead/zipWrite` работают в памяти: `inflateRawSync` с `maxOutputLength: 64 МБ`, размер записи проверяется по индексу; zip-slip не применим (распаковка на диск не делается).
- Mapeditor: `mapId` — только целое 1..9999, имя файла строится из id/`readdir`; `patchMap` проверяет `insideDir` + `safeRealInside` (1136), бэкап обязателен и побайтно проверяется, запись tmp+rename с перечитыванием; RGSS — только чтение. `readMap`/`findJsonMapFile` не делают `realpath` (symlink-файл карты будет прочитан) — SEC-10; `createBackup` при `gameExe`-каталоге кладёт бэкап в `path.dirname(gexe)/.ot-backups` (вне `rootDir`) — мелкий побочный эффект.
- Архивы: XP3/PAK/PCK/Wolf/RPA открываются только на чтение; `archiveRead` ищет запись по имени в индексе (не путь на диске), `krkrLoosePath` отбрасывает `..`/`.` (`server/scn.js:638-641`), wolf пишет loose только после `isInsideDir(dataRoot, loosePath)` (`server/index.js:3120-3121`), UE/Godot/patch-запись — в `ot-tr/` под каталогом игры. Распаковки архивов на диск (zip-slip) нет, кроме штатной записи loose-сценариев с фильтром сегментов. Отдельно: `findKsFiles` не пропускает symlink-файлы `.ks` (может читать/писать цель symlink) — локальный сценарий.

**(г) Защищены ли все изменяющие маршруты?**
- Нет. Все `/api/*` проходят Host/Origin-проверку и rate-limit, bridge-пути — ещё token-check (с оговорками SEC-01), но серверная семантика «опасное действие» покрыта не полностью: SEC-02 (rollback без confirm), SEC-03 (planId необязателен), SEC-04 (переводы/сборка в произвольный каталог без confirm), SEC-05 (GET с побочными эффектами без Origin), SEC-08 (launch/library), SEC-09 (длинный список удалений/настроек без confirm). Часть маршрутов не пишет событие `security.event` (eval, launch, config, trs/clear и др.).

**(д) Не логируются ли секреты?**
- Серверный код не пишет `apiKey`, `hook-secret` или токен хука в `console`/`events.jsonl`/fm-journal: `[req]` логирует только путь без query (`server/index.js:1780`); `/api/hook/hello` логирует `b.info` (управляется вызывающим), `/api/hook/ready` — exe и `readyInfo`; `security.event` обрезает сообщения; `fm-journal`/`events.jsonl` содержат пути/имена игр и хэши, но не значения ключей/токенов. При этом: (1) `GET /api/config` возвращает `engines.openai.apiKey` в открытом виде любому own-origin/без-Origin запросу (SEC-13); (2) пер-игровой `hookToken` хранится в `ot_hook_config.json` в папке игры в открытом виде (SEC-12); (3) `data/logs/events.jsonl` и `data/fm-journal/*.jsonl` содержат пути и имена игр — как и задокументировано в `SECURITY.md`, их нельзя передавать третьим лицам.

## Таблица P0/P1

| ID | Приоритет | Название | Тип |
|---|---|---|---|
| — | P0 | нет | — |
| SEC-01 | P1 | Origin `null`/локальные origin допускаются к bridge-эндпоинтам; legacy-режим принимает произвольный `gameExe` без токена | Подтверждённая проблема |

## Что проверить не удалось

- Живой браузерный сценарий `sandboxed iframe → Origin: null → 127.0.0.1` не запускался (по условию — только чтение исходников); вывод основан на коде проверки Origin/CORS и спецификации Fetch.
- Тесты и сервер не запускались; выводы статические, живое поведение rate-limit/очередей/хуков не проверялось.
- Полный аудит `public/app.js` (≈8400 строк), `public/inspector.js` (≈196 КБ), `public/graph.js`, `public/events.js`, `public/saveeditor.js`, `public/mapeditor.js` на DOM XSS не выполнен; выборочно проверены `esc()`/`textContent` в `app.js`/`msglog.js`/`overlay.html` — явных XSS по просмотренным местам не найдено. XSS в UI усилил бы SEC-02/03/07/08/13.
- Не проверялись хуки всех движков (C#/Unity Mono/IL2CPP, Ruby RGSS, NW.js, Godot, UE4SS, Wolf, KrKr) на инъекции в рантайме; проверены только MV (`new Function`), Ren'Py (`eval` в `ot_vars_exec` — по дизайну) и экранирование генераторов `cheatmv`/`cheatrgss` (jsLit/rbStr/rbLit).
- Не проверялись `tools/*` (в т.ч. `godot-patch-build.js`, `remove-from-game.js`, `launch-hidden.js`), `runtime/*`, `hooks/unity/**/*.cs` и бинарные парсеры (xp3/pak/pck/rpa/wolf) на memory safety/zip-bomb/переполнения — только чтение верхнеуровневой логики.
- Не проверялись внешние сервисы (Steam CDN/OpenAI-совместимые API, Google translate), поведение под нагрузкой/фаззинг, а также файлы `data/` (отсутствуют/не читались).
- Не проверялась корректность `npm`-зависимостей (их нет — только встроенные модули Node) и политика CSP в браузере (только заголовок из кода).
- Не проверялась работа `/api/overlay/push|toggle` при `hookVerified.size === 0` в реальном браузере и не собирался PoC для `ot_hook_ok.json` через UNC-путь (SMB-аутентификация) — это гипотеза, требующая отдельной проверки в изолированной среде.
