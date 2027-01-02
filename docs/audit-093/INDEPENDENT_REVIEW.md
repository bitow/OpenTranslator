# Независимый аудит OpenTranslator 0.93 (ветка `audit/0.93`)

Дата: 2 января 2027. Режим: независимая проверка кода без доверия к предыдущим отчётам. Исходники не изменялись, игры не запускались, каталог `data/` не затрагивался. Все выводы ниже сделаны по чтению кода и личному прогону тестов; отчёты других субагентов, появившиеся в `0.93/audit/` во время работы, перепроверены отдельно (раздел 3).

## 1. Что проверено

### 1.1 Ветка и состав изменений

- `HEAD` ветки `audit/0.93` — `049945a`; база — `46815ff` («OpenTranslator 0.92»).
- `git diff 46815ff..HEAD` — **один файл**: `tests/compat-092.test.js` (условные ожидания по gitignored рантаймам). Продуктовый код 0.93 не отличается от 0.92.
- `package.json:3` — `"version": "0.92"`; `server/launch.js:22` — `HOOK_VERSION = '0.92'`; `README.md` / `CHANGELOG.md` / `tests/version-consistency.test.js` — везде 0.92; упоминаний 0.93 в документации нет.

### 1.2 Проверенные области и файлы

- **HTTP-периметр и авторизация**: `server/index.js` (Host/Origin guard 1787–1809, токен/nonce/replay 443–529, 1810–1818, rate limit 1827–1840, static 5421–5452), `server/security.js` целиком.
- **Подтверждения и планы**: `server/security.js` (issuePlan/consumePlan 510–579), `server/index.js` (needConfirm/checkPlan 755–778, вызовы 4026–4030, 4182–4188, 4332–4340, 4585–4591, 4603–4611, 4698–4751), `server/gameinspector/index.js` (activatePlan/activate 675–858).
- **Eval-мост**: `server/evalmv.js` целиком, `server/index.js` 4885–4929, `hooks/mv/ot_hook.js` (840–870, 896–930, 1222).
- **Пути/симлинки, ФМ и архивы**: `server/fm.js` (normalizeRel/assertInside/resolveLinkChain/safePath 112–185, write/rename/delete/copy 839–1035, restore/backup 1033–1275), `server/xp3write.js`, `server/scn.js`, `server/wolf.js` (translateWolf 847–914), `server/ue.js` (extractAll 526–544), `server/rpa.js`, `server/godotwrite.js`.
- **Сохранения/карты/логи/кэш**: `server/routes/*.js` (все 6), `server/saveeditor.js` (list/read/write/restore 1582–1880), `server/mapeditor.js` (backup/atomic/patch 1031–1330), `server/msglog.js`, `server/cheathist.js` целиком, `server/cheatmv.js`/`server/cheatrgss.js` (генерация кода, снимки, restore), `server/trs.js`, `server/sched.js`, `server/autotr.js`, `server/batch.js`, `server/engines.js`, `server/langdetect.js`.
- **Хуки, запуск, удаление**: `server/launch.js` (createHookBackup 221–272, installMvHook 295–364, installRgssLauncher 384–448, installRgssHook 506–657, installNwHook 689–783, writeHookConfig/hookRuntimeInfo 835–916, uninstallTool 1114–1347, removeLoaders 1357–1417), `hooks/{mv,nw,renpy,rgss}/ot_hook.*` (заголовки, nonce/ts, токен, RGSS-воркер/DONE/GENERIC_DIRTY, Ren'Py/Python-очередь), `server/appwindow.js`, `server/launcher.js`.
- **Инспектор**: `server/gameinspector/index.js`, `adapters/*.js`, `asset.js`, `mvdata.js`, `conditions.js`, `entity.js`, `graph.js`, `why.js`, `preview.js`.
- **Frontend**: `public/app.js` (в т.ч. 880–945 перезапуск/порт, 1419–1445 поиск обложек), `inspector.js`, `graph.js`, `events.js`, `mapeditor.js`, `saveeditor.js`, `msglog.js`, `compat.js`, `fingerprint.js`, `i18n.js`, `overlay.html`, `index.html` — модель экранирования (`esc()`, `textContent`), CSP.
- **Тесты и CI**: `tests/run-all.js`, `tests/security.test.js`, `security-090.test.js`, `hook-token-087.test.js`, `server-090.test.js`, `fm-protect-090.test.js`, `inspector-security-087.test.js`, `version-consistency.test.js`, `compat-092.test.js`, `.github/workflows/ci.yml`.

### 1.3 Прогон тестов

- `node tests/run-all.js` в рабочей копии: **120 passed, 0 failed** (Node v24.19.0, Windows). 121 файл в `tests/` = 120 `*.test.js` + раннер.
- В чистом checkout без gitignored рантаймов два сьюта самопропускаются (`tests/ue4ss.test.js:1-4`, `tests/unity-bepinex.test.js:1-4`), а `compat-092.test.js` в коммите `049945a` переведён на условные ожидания — это корректно, но означает, что CI не проверяет ветки с реальными бинарниками рантаймов.

## 2. Независимо подтверждённые дефекты

**P0 — не обнаружено.**

### P1

**IR-1 (P1). Bridge-эндпоинты доступны с `Origin: null` и чужих localhost-портов; legacy-режим принимает произвольный `gameExe` без токена.**
`server/index.js:356-374` (`BRIDGE_OPEN_PATHS`), `460-510` (`hookAuth`/`hookAuthFor`), `1800-1818` (проверка Origin):
- `Origin: null` (sandboxed `iframe srcdoc` с `allow-scripts` с **любого внешнего сайта**, а также `file://`) не подходит под `local`-регексп и не подходит под `remoteSite = /^https?:/` (строка 1800), поэтому для bridge-путей проверка `if (origin && !ownOrigin && (remoteSite || !(isBridgeOpenRequest(...) || bridgePreflight)))` (1807) не срабатывает.
- `POST` с `Content-Type: text/plain` — «простой» запрос без CORS-preflight; тело всё равно парсится как JSON (`readBody`, 270–330). Ответы `sendJson` отдают `Access-Control-Allow-Origin: *`, если origin не свой (`index.js:344`), поэтому ответ читается из sandboxed iframe.
- В `hookAuthFor(exe, req)` (505–510) для произвольного, никогда не верифицированного `gameExe` `hookVer`/`hookVerified` пусты → `isLegacyVersion` даёт legacy → `return true` (498).
Итог: внешняя веб-страница (через браузер пользователя, без доступа к машине) может без токена: вызывать `/api/game/translate` (расход квоты/денег движка перевода, запись `data/trs/<sha1>.json` и `data/msglog/<sha1>.json` с произвольным ключом `gameExe` → рост числа файлов), `/api/hook/hello` (маркер-файл, см. IR-17), `/api/overlay/push|toggle`, `/api/renpy/vars/snapshot`; для legacy-игры с известным путём — читать очередь команд и подделывать результаты (index.js:4902–4921). Для уже верифицированной игры (после hello с токеном) нужен токен.
Задокументировано как остаточный риск в `docs/SECURITY-REPORT-086.md:57-65`, но в 0.92/0.93 не устранено; вектор «внешний сайт → sandboxed iframe → Origin null → ACAO *» сильнее, чем «локальная HTML-страница», и противоречит заявленной модели угрозы (`docs/SECURITY-REPORT-092.md:3`).

**IR-2 (P1). `applyActPlan` считает применённым действие, которое игра вернула как ошибку.**
`server/index.js:822-831`: в отличие от `/api/cheat/act` (4214–4229) и `applyInspectorActs` (1036–1050), здесь проверяется только транспортный `r.ok` очереди; `result:{ok:false,error}` (MV/MZ-хук, `hooks/mv/ot_hook.js:923-926`) и строки `"error: …"`/`"not supported: …"` (RGSS-хук, `hooks/rgss/ot_hook.rb:1749-1762`, `server/cheatrgss.js:3480-3490`) не классифицируются. Следствие: восстановление снимка/откат отчитывается `applied++`, `ok:true` при фактически невыполненном действии; верификация не всегда ловит (например, RGSS-снимок не содержит верхнеуровневых `selfSwitches`, `stateDiff` их пропускает — `cheathist.js:373-379`).

**IR-3 (P1). Снимок с нераспознанной формой self-switch превращается в «выключить все self-switch».**
`server/cheathist.js:305-313`: для `isPlainMap(ss)` ключи фильтруются `SELF_KEY_RE = /^\d+,\d+,[A-D]$/` (строка 55). Для импортированного/чужого формата вида `{"1": {"A": true}}` (форма, которую использует `gameinspector/conditions.js:132-152`) `keys` становится пустым, `st.selfSwitches = {}` создаётся (без `truncated`). `restorePlan` (`cheathist.js:406-408`) всегда добавляет `{act:'selfswitch.restore', keys:[]}`, а `actCode('selfswitch.restore')` (`cheatmv.js:1284-1304`) при пустом `want` выключает **все** включённые self-switch в игре. Триггер — импорт неканонического снимка (`/api/cheat/snapshot/import`); обычные UI-снимки используют канонический формат.

**IR-4 (P1). Усечённый снимок восстанавливается частично, но отчёт — «успех».**
Потолки `MAX_STATE_VARS/SWITCHES=4000`, `MAX_STATE_ITEMS=2000`, `MAX_STATE_BYTES=1.5 МБ` (`cheathist.js:52-64`); `normalizeStateInput` режет и ставит `truncated=1` (313–314). `restorePlan` использует только сохранённые ID; `/api/cheat/snapshot/restore` (`index.js:4296-4362`) не возвращает `truncated` ни в синхронном ответе, ни в `job.result` (4316–4347, 4352). `verifyRestoreState` (845–858) сравнивает `snap.state` с `extractState(live.snapshot)`, а оба проходят один и тот же нормализатор — «хвост» отбрасывается в обоих, и `stateDiff` даёт `total:0` в штатном сценарии (оговорка: если в живом нормированном состоянии остались ненулевые записи за отсечкой, верификация их покажет). В UI таблица снимков (`public/app.js:7523-7530`) `truncated` не показывает, хотя history API его отдаёт (`cheathist.js:555`).

**IR-5 (P1). Таймаут сетевого запроса приходит как `AbortError` и трактуется как отмена пользователя.**
`server/engines.js:26-60` (`withTimeout`): по таймеру делается `ctrl.abort()`, но собственная ошибка не создаётся; промис реджектится `AbortError` от `fetch` (внешний `AbortSignal` при этом не взведён). `server/index.js:1333-1336` (`translateWithFallback`): `if (e && (e.name === 'AbortError' || ...)) throw e;` — до retry и до fallback. Тот же `AbortError` в воркере `autotr` (`server/autotr.js:353, 375`) даёт `break` без `errors++`. Следствие: при медленном/недоступном провайдере (локальная LLM на загрузке, Google из РФ) резервный движок не срабатывает, попыток повтора нет, автоперевод молча останавливается.

**IR-6 (P1). `autotr` при `AbortError` объявляет задачу завершённой и удаляет список строк.**
`server/autotr.js:343-363` (воркер при `AbortError` — `break` без `processed/errors`), `389-418`: если все воркеры вышли так, `job.cancelled===false`, `errors===0` → ветка `else`: `completed=true`, `done=total`, `processed=total`, `delete job.st.strings`. При следующем `start()` состояние считается завершённым. Комбинация с IR-5 делает сценарий массовым.

**IR-7 (P1). Язык игры навсегда определяется по одной первой строке.**
`server/index.js:3250-3262`: если у записи библиотеки нет `fromLang` (а `ensureGameLang` пишет его только при отличии от `config.fromLang`, 1192–1198), первый же запрос `/api/game/translate` определяет язык по одной строке `detectLangFromSample([text])` и сохраняет `library.update(g.id, {fromLang: det})`. Для японской игры с дефолтным `fromLang='ja'` первая строка меню вида латиницы (`"New Game"`) даёт `en` (`langdetect.js:11-38`), после чего весь сеанс переводится как `en→ru`, записи кэша пишутся с чужим `from` и не находятся живым переводом.

**IR-8 (P1, функциональный). CSP `connect-src 'self'` ломает переход на новый порт после «Перезапустить сервер».**
`server/index.js:5447`: для `.html` отдаётся `connect-src 'self'`. `public/app.js:880-891` (`uiPortAlive`) делает `fetch` на `http://<host>:<portCfg>/api/config` — это другой origin (порт входит в origin), CSP блокирует запрос, промис отклоняется → функция всегда возвращает `false`. В сценарии «сменить порт в настройках → перезапустить сервер» (`app.js:920-945`) страница 20 с ждёт и показывает «Сервер не ответил после перезапуска», оставаясь на мёртвом порту; ветка `!postOk` (921) сломана так же.

**IR-9 (P1/P2). RGSS: `GENERIC_DIRTY` не сбрасывается, пока `DONE` не пуст → постоянная перерисовка окон.**
`hooks/rgss/ot_hook.rb:427-430` (воркер: `DONE[text]=true; GENERIC_DIRTY[0]=true; DONE.clear if DONE.size>500`), `1105-1220` (`ot_apply_ready` удаляет `DONE` только для message/choices/command/help), `1485-1503` (обёртка `Window_Base#update`: `GENERIC_DIRTY[0] = false if DONE.empty?`, затем `refresh` каждые 0.25 с). Строки, отрисованные через `Window_Base#draw_text/_ex` (статус, навыки, квесты, сохранение/настройки, магазин), в `DONE` попадают, но не удаляются → флаг остаётся `true` (до 500 записей) → все видимые окна перерисовываются ~4 раза/с после первого же перевода. Классифицирую P1/P2: нагрузка и побочные эффекты `refresh` в кастомных окнах, потери данных нет.

### P2

**IR-10 (P2, релиз/QA). Ветка «0.93» не содержит кода 0.93.**
`audit/0.93` = 0.92 + один коммит только с тестом (`git diff --stat 46815ff..HEAD` → `tests/compat-092.test.js`); `package.json:3` = `0.92`; `launch.js:22` = `'0.92'`; `CHANGELOG.md` заканчивается `## 0.92`; `public/index.html:24,74` хардкодят `v0.92`/`0.92`; `tests/version-consistency.test.js:24` требует `0.92`. Утверждения о «проверенном 0.93» не подкреплены кодом.

**IR-11 (P2). RGSS-снимок молча усечён (1500 переключателей/переменных, 1500 items, 800 weapons/armors) и помечен `full:1`.**
`server/cheatrgss.js:269,274,279` (`_pack.call($data_*, 1500/800/800)`), `288,308` (`while _i <= 1500`); `cheathist.js:189` всегда ставит `full:1`; `truncated` не выставляется, т.к. лимиты `cheathist` (4000/2000/1.5 МБ) не достигаются. Верификация сравнивает одинаково усечённые состояния. Влияние ограничено редкими ID > 1500 (в MCENTER это P1; по моей оценке P2).

**IR-12 (P2). Тайм-аут движка 300 с против тайм-аутов хуков 2–15 с; нет отмены при обрыве клиента, очередь планировщика не ограничена.**
`server/engines.js:231` (`o.timeoutMs || 300000`), `index.js:1326-1331` (`tries = 2` для основного движка — но см. IR-5: таймаут не ретраится), `1360-1414` (`trSched.run` с `engine:8`/`exe:4`, `translateInflight`, без `AbortSignal` от `req.on('close')`), `sched.js:11-118` (очередь без лимита длины). Хуки обрывают запрос раньше (`hooks/mv/ot_hook.js:1044` — 12 с, `hooks/nw/ot_hook.js:469` — 15 с, `hooks/rgss/ot_hook.rb:384-385` — 1/2 с, `hooks/renpy/ot_hook.rpy:796` — 2 с, `hooks/unity/OtHookCore.cs:85` — 2 с), повторный запрос «прилипает» к тому же `translateInflight`-job'у. Подтверждено: долгий вызов, отсутствие отмены, безлимитная очередь; «2 попытки → до 10 мин на строку» — нет (таймаут = `AbortError` без ретрая).

**IR-13 (P2). Управляющие коды и разметка не защищаются при переводе.**
`server/index.js:1316-1352`, `engines.js:234-243` (промпт лишь просит сохранить форматирование), `glossary.js:174-189` (пост-замена поверх текста), `hooks/rgss/ot_hook.rb:1032-1045` (проверяется только наличие буквы, сырой текст с `\C[1]`/`\N[2]` уходит в `translate`), `hooks/mv/ot_hook.js:1085-1100,1732` (сырой `text`). Ни маскировки, ни проверки/восстановления нет; испорченный перевод закрепляется в кэше `data/trs`. Риск качества перевода, а не потеря данных (в TRANSLATION это P1 «потенциальный риск»; по моей оценке P2).

**IR-14 (P2/P3). `/api/inspector/var-json/rollback` меняет переменную живой игры без `confirm` и без плана.**
`server/index.js:4738-4751`: `needConfirm`/`checkPlan` не вызываются; проверяются только снимок и его принадлежность exe, затем `applyActPlan`. Нарушает заявленную политику «опасные действия требуют `confirm:true`» (`docs/SECURITY-REPORT-092.md:9`). В модели «`confirm` — не аутентификация» (`SECURITY.md:24`) граница не пересекается (вызывающий может передать `confirm:true` сам), но это несогласованность политики/защиты от случайного вызова.

**IR-15 (P2). `/api/krkr/translate`, `/api/wolf/translate`, `/api/ue/translate`, `/api/godot/build` пишут/запускают по произвольному `gameDir`/`gameExe` без `confirm` и проверки библиотеки.**
`server/index.js:2913-3046` (`gameDir` из тела, `finalizeKrkrPatch`, loose-запись в `ot-tr/`), `3051-3140` (wolf: `detectWolf(exe)` → запись в `Data/`), `3150-3230` (UE), `2574-2605` (`/api/godot/build` — `spawn(process.execPath, args)` с произвольными `exe/entry/from/to`, без shell). Это не bridge-пути (Origin-гвард закрывает от чужих сайтов), но доступа к API с own-origin/без Origin достаточно для записи в произвольный каталог.

### P3

**IR-16 (P3). `planId` не обязателен на сервере.**
`server/index.js:770-771` (`checkPlan` без `planId` → `{ok:true}`; так работают restore 4339 и presets/apply 4029); `server/gameinspector/index.js:724-725` — при пустом `planId` план не проверяется вовсе. `confirm:true` выполняет свежепересчитанный план, а не тот, что видел пользователь в dry-run; `docs/SECURITY-REPORT-092.md:11` формулирует сильнее реализации.

**IR-17 (P3). `POST /api/hook/hello` пишет `ot_hook_ok.json` в каталог любого существующего `.exe`.**
`server/index.js:3403-3421`: если `b.exe` — абсолютный путь, оканчивается на `.exe` и файл существует, пишется `ot_hook_ok.json` (JSON-объект из `b.info`, ≤ 8000 символов) в `dirname(exe)`. В legacy-режиме без токена (IR-1) это доступно странице с `Origin: null`; влияет на шаг ожидания hello в batch (`server/batch.js:426-444`). Ранее описано как S-01 со смягчением (`docs/SECURITY-REPORT-086.md:29`); аутентификация записи по-прежнему не требуется (в связке с IR-1 это уже не только локальная страница).

**IR-18 (P3). CSP допускает inline-скрипты.**
`server/index.js:5447`: `script-src 'self' 'unsafe-inline'`. UI строит разметку через `innerHTML` с ручным `esc()` (`public/app.js:273-277` и др., `inspector.js:132-141`). Выборочная проверка всех `innerHTML`-сайтов и эвристика на конкатенацию без `esc`/`tr` не нашли неэкранированных серверных данных; `graph.js` и `overlay.html` используют DOM API/`textContent`. Но CSP не является второй линией защиты от DOM-XSS (задокументировано: `docs/SECURITY-REPORT-092.md:57`).

**IR-19 (P3). Токен хука хранится в папке игры открыто, статичен, без ротации.**
`server/index.js:417-438` (секрет `data/hook-secret`, токен = `sha256(secret + "\n" + normExe)[0..32]`), `launch.js:886-911` (пишет в `ot_hook_config.json`), `index.js:5569` (обновляет каждые 60 с), `launch.js:714-724` (NW: дублирует инлайном в `index.html` как `window.__OT_HOOK_CONFIG__`). Копия папки игры/синхронизация наружу даёт постоянный токен моста для этого exe-пути.

**IR-20 (P3). Крайний случай бэкапа `index.html` в деградированном состоянии.**
`server/launch.js:351-358` (MV/MZ) и `771-776` (NW): `if (!hadHook || !fs.existsSync(idxPath + '.otbak'))` — если тег хука уже был, а `.otbak` отсутствует, бэкап создаётся из уже модифицированного файла; последующее удаление восстановит файл со ссылкой на удалённый `ot_hook.js` (`uninstallTool` считает `index.html` с маркером нашим, 1180–1186).

**IR-21 (P3). Удаление по имени по всему дереву игры.**
`server/launch.js:1235-1291`: `sweep` (глубина ≤ 5) удаляет любой файл с именем из списка `NAMES` (`ot_hook.js`, `ot_font.ttf`, `ot_hook_config.json`, `StartWithTool.bat` и т.п.) без проверки принадлежности (исключения: `Plugin.cs` с проверкой `OtHook`, `manifestOwned` с sha256). Посторонний файл с совпадающим именем будет удалён.

**IR-22 (P3). Проверка Host пропускает запрос без заголовка Host.**
`server/index.js:1788-1791`: `if (hostName && ...)` — пустой Host не отклоняется; `req.url` в absolute-form не запрещается. Браузеры Host шлют всегда, DNS-rebinding-защита для браузерного вектора работает (`tests/security.test.js:103-105`), но формально условие мягче заявленного.

**IR-23 (P3). Ключ rate limit — только `remoteAddress`.**
`server/index.js:1832-1833`: все loopback-клиенты (UI и все хуки) делят ведро на scope; шумный хук в общем scope может троттлить UI. Нагрузочно не проверялось.

## 3. Проверка отчётов других агентов

Во время работы в `0.93/audit/` появились отчёты других субагентов: `SECURITY_AUDIT.md`, `MCENTER_AUDIT.md`, `FRONTEND_AUDIT.md`, `GAME_RUNTIME_AUDIT.md`, `TRANSLATION_AUDIT.md` (а также служебные `ARCHITECTURE.md`, `DATA_FLOW.md`, `ENDPOINTS.md`, `REPOSITORY_MAP.md`, `RISK_REGISTER.md`, `baseline-tests.txt`, `_tr4_probe*.js`). `QA_AUDIT.md` и `TEST_PLAN.md` к моменту завершения проверки отсутствуют. Заявленные счётчики: **P0 — 0 везде**; P1: SECURITY — 1 (SEC-01), FRONTEND — 1 (FE-01), MCENTER — 4 (MC-01..04), GAME_RUNTIME — 3 (RT-01..03; подтверждённых из них 2), TRANSLATION — 4 (TR-01..04; подтверждённых 3). Все 13 P1 перепроверены по коду:

| Отчёт / находка | Вердикт | Проверка и замечания |
|---|---|---|
| SEC-01 (P1): Origin null/local-origin → bridge; legacy без токена | **подтверждено** | `index.js:356-374, 460-510, 1800-1818, 344`; `Content-Type: text/plain` обходит preflight, тело парсится как JSON (`readBody` 270–330), `ACAO:*` даёт чтение ответа. Внешний сайт через `<iframe sandbox="allow-scripts">` действительно получает `Origin: null`. Подтверждён полностью, включая вектор с внешнего сайта (= мой IR-1). |
| FRONTEND FE-01 (P1): CSP `connect-src 'self'` ломает пробу нового порта | **подтверждено** | `index.js:5447`; `public/app.js:880-891` (`fetch` на другой порт = другой origin, CSP блокирует), `920-945` (40×500 мс → ложная ошибка). Сценарий смены порта в UI не работает с 0.92. (= мой IR-8) |
| MCENTER MC-01 (P1): усечённый снимок → «успех» | **подтверждено с уточнением** | `cheathist.js:52-64, 313-314`; `index.js:4296-4362` (нет `truncated` в ответе/job), `845-858`. Оговорка: `stateDiff` не всегда даёт `total:0` — если в живом нормированном состоянии остались ненулевые записи за отсечкой, верификация их покажет; в штатном сценарии (одна и та же игра) оба состояния усекаются одинаково. `public/app.js:7523-7530` флаг не показывает. (= мой IR-4) |
| MCENTER MC-02 (P1): нераспознанные selfSwitches → выключить все | **подтверждено** | `cheathist.js:55, 305-313, 406-408`; `cheatmv.js:1284-1304`. Триггер — импорт/чужой формат (`{"1":{A:true}}`), не обычный UI-снимок. (= мой IR-3) |
| MCENTER MC-03 (P1): RGSS-снимок усечён 1500/800 без `truncated` | **подтверждено, приоритет завышен (P2)** | `cheatrgss.js:269,274,279,288,308`; `cheathist.js:189` (`full:1`). Факт подтверждён; P1→P2, т.к. влияние ограничено редкими ID > 1500. (= мой IR-11) |
| MCENTER MC-04 (P1): `applyActPlan` засчитывает ошибочные действия | **подтверждено** | `index.js:822-831` vs `4214-4229` и `1036-1050`; `cheatrgss.js:3480-3490` (`not supported` → строка), `hooks/rgss/ot_hook.rb:1749-1762` (`ok:true` при любом результате). (= мой IR-2) |
| GAME_RUNTIME RT-01 (P1): 300 с × 2 попытки против тайм-аутов хуков | **подтверждено частично** | Долгий тайм-аут (300 с, `engines.js:231`), отсутствие отмены по `req.on('close')`, безлимитная очередь и «прилипание» к `translateInflight` — подтверждены (`index.js:1316-1414`, `sched.js`). Подпункт «2 попытки → до ~10 мин» **неверен для тайм-аута**: `withTimeout` отдаёт `AbortError`, и `translateWithFallback` его не ретраит (см. TR-01 / мой IR-5). (= мой IR-12) |
| GAME_RUNTIME RT-02 (P1): RGSS `GENERIC_DIRTY` не сбрасывается | **подтверждено** | `hooks/rgss/ot_hook.rb:427-430, 1105-1220, 1485-1503`; `DONE.delete` только для message/choice/command/help, generic-строки остаются → `refresh` каждые 0.25 с. (= мой IR-9) |
| GAME_RUNTIME RT-03 (P1): RGSS3 в 0.92 не дошёл до `ready` | **недостаточно доказательств (причинность)** | Факт из собственной истории репозитория подтверждается: `docs/TEST-HISTORY-089-092.md:52-67` — 0 из 3 RGSS3-проектов дошли до `ready` (в 0.91 — 1 из 1). Но причина не установлена (сам отчёт пишет: один упал «Ruby/bitmap crash», два — чёрное окно; в docs — «engine/mkxp-z startup limitation» / «unrelated»). Живой прогон запрещён условиями; вина хука не доказана и не опровергнута. |
| TRANSLATION TR-01 (P1): таймаут → `AbortError` → нет retry/fallback | **подтверждено** | `engines.js:26-60` (таймаут не создаёт свою ошибку), `index.js:1333-1336`, `autotr.js:353`. (= мой IR-5) |
| TRANSLATION TR-02 (P1): autotr `completed:true` + удаление strings при `AbortError` | **подтверждено** | `autotr.js:343-363, 389-418`. (= мой IR-6) |
| TRANSLATION TR-03 (P1): язык игры по одной строке навсегда | **подтверждено** | `index.js:3250-3262`, `1192-1198`; `langdetect.js:11-38`. (= мой IR-7) |
| TRANSLATION TR-04 (P1): управляющие коды не защищаются | **подтверждено по сути, приоритет завышен (P2)** | Защиты нет: `hooks/rgss/ot_hook.rb:1032-1045`, `hooks/mv/ot_hook.js:1085-1100,1732`, `engines.js:234-243`. Отчёт сам помечает как «потенциальный риск»; это риск качества перевода/отображения, а не потеря данных. (= мой IR-13) |

Дополнительно выборочно проверены P2-находки, упомянутые в моих разделах: SEC-02 (rollback без confirm) — подтверждено (`index.js:4738-4751`, мой IR-14); SEC-03 (planId необязателен) — подтверждено (`index.js:770-771`, `gameinspector/index.js:724-725`, мой IR-16); SEC-04 (krkr/wolf/ue/godot без confirm/библиотеки) — подтверждено по коду (`index.js:2574-2605, 2913-3230`, мой IR-15); FRONTEND FE-02 (CSP `img-src` блокирует steamstatic) — подтверждено (`public/app.js:1436-1438`, `server/index.js:5447`); FE-03 (i18n переводит данные игры в панелях без `data-i18n-skip`) — подтверждено выборочно (`public/index.html:430` — `#ccBody` без skip; `public/i18n.js:150-176` — observer обходит весь body; словарь содержит однословные ключи вида «предмет»/«оружие»); FE-04 (синглтон `OTSaveEditor` перехватывает `S.el`) — подтверждено (`public/saveeditor.js:129,256-257`, `public/app.js:3432-3433,5623`); FE-09 (в дереве 0.93 показывается `v0.92`) — подтверждено (`public/index.html:24,74`, `package.json:3`, = мой IR-10). Остальные P2/P3 этих отчётов (тайминги, очереди, UX, архитектурные рекомендации) в полном объёме не перепроверялись.

Заявления собственных отчётов репозитория (0.90–0.92) также сверены с кодом: Host/Origin guard — подтверждено (`index.js:1787-1809`, `tests/security.test.js:66-105`); токен через `timingSafeEqual` + nonce/ts для хуков ≥0.90 + fail-closed `cache_full` — подтверждено (`index.js:444-450, 460-484`; `security.js:478-489`); rate limit 429 + `Retry-After` — подтверждено (`security.js:372-424`, `tests/server-090.test.js:268-285`); `confirm:true` для save/map/msglog/trs — подтверждено (`routes/saves.js:48,66`; `routes/mapeditor.js:39`; `routes/msglog.js:57`; `routes/trs.js:27`); ФМ traversal/symlink-защита, save editor, map editor, экранирование генераторов кода (`cheatmv.js:199-233`, `cheatrgss.js:39-120`), путь-защита распаковки wolf/ue (`wolf.js:895-899`, `ue.js:526-544`) — подтверждено; «120 suites passed» — подтверждено моим прогоном; формулировка про обязательность `planId` и заявка на версию 0.93 — опровергнуты (IR-16, IR-10).

## 4. Что не удалось проверить

- **Живые игры и хуки**: запуск MV/MZ/RGSS/Ren'Py/NW.js/Unity/UE не выполнялся (запрещено условиями). Корректность хуков в рантайме (заголовки/nonce на всех ветках, `eval`-мост, восстановление после ошибок, RGSS3-регрессия RT-03) оценена только статически и по существующим unit-тестам.
- **CI в чистом checkout**: локальная копия содержит gitignored рантаймы (mkxp-z, BepInEx, MelonLoader, UE4SS), поэтому реальный прогон GitHub Actions без них не воспроизводился; по коду видны skip-гарды и правка `compat-092.test.js` из `049945a`, но стабильность/тайминги на раннере (таймаут 60 с на файл в `tests/run-all.js`) не проверены.
- **Динамические атаки**: DNS rebinding, CSRF, symlink/junction-гонки (TOCTOU между `safePath` и записью), фаззинг парсеров архивов (xp3/rpa/ue/wolf/pak) и save-форматов не выполнялись. Вектор IR-1 (sandboxed iframe с внешнего сайта) выведен из спецификации браузеров/CORS и кода, но не проверялся в реальном браузере.
- **Полнота фронтенд-XSS**: проверка эвристическая + выборочная по всем `innerHTML`-сайтам; систематического потока данных из каждого поля API в разметку и браузерного фаззинга не было.
- **Содержимое сторонних бинарников** (BepInEx/MelonLoader/UE4SS/mkxp-z DLL/EXE) не проверялось на соответствие лицензиям/подписям/воспроизводимость сборки.
- **0.93 как релиз**: изменений 0.93 в репозитории нет (IR-10), поэтому проверить «новое в 0.93» невозможно; аудит фактически выполнен для 0.92.

## Итог

Код 0.92 (фактическое содержимое ветки `audit/0.93`) в основе защищён зрело: Host/Origin guard, токен+nonce+replay с fail-closed, rate limit, `confirm:true` на изменяющих операциях, безопасные пути ФМ/редакторов и экранирование генераторов кода подтверждены чтением кода и прогоном 120 тестов (0 падений). Однако аудит подтвердил **23 находки: P1 — 9, P2 — 6, P3 — 8, P0 — 0**. Ключевые P1: сквозной обход bridge-авторизации для `Origin: null`/legacy-режима (доступен с внешнего сайта через sandboxed iframe), ложный «успех» восстановления снимков (`applyActPlan`, усечённые снимки, нераспознанные self-switch), поломка перевода/автоперевода из-за `AbortError` на тайм-ауте (нет retry/fallback, задача помечается завершённой с потерей списка строк, язык игры фиксируется по первой строке), поломка смены порта из-за CSP и бесконечная перерисовка окон в RGSS. Все 13 P1 из отчётов других субагентов (SEC-01, FE-01, MC-01..04, RT-01..03, TR-01..04) перепроверены: 10 подтверждены, 2 подтверждены с завышенным приоритетом (MC-03, TR-04), 1 — недостаточно доказательств причинности (RT-03), а подпункт RT-01 про «×2 попытки» опровергнут (тайм-аут не ретраится).
