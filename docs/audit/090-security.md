# OpenTranslator 0.90 — аудит безопасности 0.89
> **Статус:** это снимок базового кода 0.89, сделанный до реализации 0.90. Находки
> ниже описывают состояние 0.89; что реализовано и что осталось — см.
> `docs/REPORT-090.md` и `docs/TODO-090.md`.


Дата: 01.01.2027. База: ветка `dev-090`, коммит `d5a0b7c` (release 0.89). Метод: чтение кода
(server/index.js, fm.js, launch.js, cheathist.js, cheatpresets.js, gameinspector, hooks/*),
прогон `security.test.js`, `hook-token-087.test.js`, `restore-086.test.js` (ok) и пробы HTTP
на временном каталоге (`ot_probe_089.js`, 300 запросов, fm.write ×2, restore-backup).
Требования 0.90 — из постановки (строгая авторизация хуков, диагностика устаревших хуков,
безопасное обновление, журнал ошибок, rate-limit, replay, confirm опасных операций, транзакц.
защита планов, защита файлов).

## 1. Что уже реализовано

- Origin/Host/OPTIONS-гвард: index.js:1463–1502 (Host loopback — 1464–1467; свой Origin
  127.0.0.1/localhost/[::1] с портом сокета — 1468–1473; bridge-пути для `file://`/
  `chrome-extension://` — 335–353; preflight — 1482, 1495–1502; ACAO-эхо — 1477, 323).
- Токен `X-OT-Hook`: `data/hook-secret` 32 байта hex 0600 (384–396); токен = sha256(secret+`\n`+
  normExe)[0..32] (398–402); мягкая схема `hookAuth`/`hookAuthFor` (408–427); query-`gameExe`
  для GET-моста (1489–1494); `hookAuthFor` в overlay/push (2456), game/translate (2857),
  hook/hello (2943), commands/result (4209), renpy/vars/snapshot (4441), renpy/commands/result
  (4465); CORS (324, 1498); env `OT_HOOK_TOKEN` (2357, 4893, batch 2394+); заголовок шлют
  MV/NW/Ren'Py/RGSS-хуки (hooks/mv/ot_hook.js:165–178, nw:23–51, renpy:82–115, rgss:56–66);
  токен в `ot_hook_config.json` (launch.js:394–428).
- Очередь eval: результат только для id из `sent` (404), чужая игра → 409, TTL 60 с, бюджет
  результатов 16 МБ, лимит очереди 100 → 429 (evalmv.js:27–40, 74–106, 112–175).
- Инспектор: same-origin, strict-body 256 КБ (3916), whitelist типов (3918–3920), `confirm:true`
  для activate/run-event (4004, 4022), серверный снимок `snapshot:true` (4009, 4030), план с
  `from/to/label` (gameinspector/index.js:107–133), перепроверка (526–544), история действий
  (545–555, 642–655), ассеты — песочница ФМ + magic + nosniff (4052–4078).
- Читы/снимки: `cheatArgError` (3572–3652), 200×2000 симв. в cheats/apply (3421–3424), лимиты
  пресетов и `actions` (cheatpresets.js:23–31, 77–111, 120–163), импорт выключен/`source:'import'`
  (176–190), `copy` импортного — import/enabled:0 (305–310); лимиты состояния 4000/4000/2000,
  1.5 МБ (cheathist.js:44–64), `restorePlanInfo`/HARD_LIMIT (323–395), `verifyRestoreState` и
  честный partial (index.js:3821–3833), история 500 записей с ok/status/error (cheathist.js:414–461).
- ФМ: песочница `safePath`/`resolveLinkChain` (fm.js:57–121), защита `.otbak`-симлинков
  (310–314, 409), `.trash/` с меткой (354–375, 427–453), лимиты 2/4 МБ (39–40), запрет операций
  над `.trash` (331, 359, 385–386).
- Хуки/установка: `.otbak` index.html и mkxp.json обновляется, если тега хука нет (launch.js:
  42–45, 236–240, 320–323); `uninstallTool` не возвращает устаревший бэкап (567–581);
  `refreshInstalledHooks` правит только существующие хуки (index.js:4699–4730); бекап сейвов
  (launch.js:343–373).

## 2. Находки

### P0

**P0-1. Нет серверного `confirm` и снимка перед опасными legacy-операциями (T-04 не закрыт).**
index.js:3783–3834 (`/api/cheat/snapshot/restore`), 3494–3545 (`/api/cheat/presets/apply`),
3405–3431 (`/api/cheats/apply`), 3653–3722 + 3572–3652 (`/api/cheat/act`, в т.ч.
`map.toggleAllSelfSwitch`, `map.toggleAllConditions`, god-локи), 4187–4195 (`/api/mv/eval`),
4413–4425 (`/api/renpy/vars/set`).
Суть: `dryRun` — опциональный флаг; без него восстановление исполняет до 20000 act-команд
сразу, `presets/apply`/`cheats/apply` пишут файл читов, `mv/eval` ставит произвольный JS в
очередь; снимок «до» не создаётся (`source:'pre-restore'` объявлен в cheathist.js:64 и нигде
не используется), подтверждение не фиксируется в журнале.
Воспроизведение (проба): `POST /api/cheats/apply {gameExe,commands:['var …=42']}` → 200 ok;
`POST /api/cheat/presets/apply {id,gameExe}` без confirm → 200 `commands:["gold=999"]`;
`POST /api/mv/eval {code:'1+1'}` → 200 `id`; `tests/restore-086.test.js:206` восстанавливает
без confirm и это ожидаемо зелёное.
Исправление: для перечисленных маршрутов (кроме dryRun) требовать `confirm:true` (иначе 400
`confirm_required` + план), перед restore/act-массовыми — автоснимок `pre-restore` и его id в
ответе, для `mv/eval` — либо confirm, либо отказ от произвольного кода (декларативные act),
запись факта подтверждения в историю.

**P0-2. `fm.restoreBackup` не проверяет бэкап и результат: пустой/битый `.otbak` затирает файл.**
fm.js:400–420; маршрут index.js:4551–4557. Нет метаданных (size/sha256), нет проверки
непустоты, копирование сразу поверх цели, затем `unlinkSync` бэкапа, ответ `ok:true`.
Воспроизведение (проба #7): `a.txt='V2'`, `a.txt.otbak=''` → `POST /api/fm/restore-backup`
→ `{ok:true, restored:true, size:0}`, файл стал пустым, бэкап удалён (потеряны обе версии).
То же в `uninstallTool` (launch.js:557–590): `.otbak` возвращается на место без проверки
целостности и без контрольной суммы.
Исправление: при записи бэкапа хранить `{size, sha256, mtime, t}` в `<file>.otbak.meta.json`;
при восстановлении сверять sha256/размер (0 байт → отказ 422 `backup_corrupt`), писать во
временный файл + атомарный rename, после записи пересчитать sha256, `.otbak` удалять только
после успешной проверки.

### P1

**P1-1. Rate limiting отсутствует полностью (T-03 не закрыт).**
Ни одного лимитера/429 в server/* (единственный 429 — переполнение очереди eval, evalmv.js:103).
Воспроизведение: 300× `GET /api/hook/ping` за 92 мс → 300× 200; `/api/cheat/state` дергает игру
каждым запросом (liveSnapshotFor, index.js:591–600). Исправление: token-bucket per-route/per-exe
(`/api/game/*`, `/api/overlay/*`, `/api/inspector/*`, `/api/cheat/*`), 429 + `Retry-After`,
раздельные лимиты на мутации/дорогие чтения, тест.

**P1-2. Мягкий токен и неполное покрытие хуков.**
index.js:416 (`!hookVerified.has(e)` — без заголовка можно до верификации), 425 (`hookAuthFor`:
пустой exe проходит, пока `hookVerified.size === 0`), 1491 (GET-мост без `gameExe` не
проверяется). Unity-хук `hooks/unity/OtHookCore.cs` не шлёт `X-OT-Hook` (0 вхождений) при
`/api/game/translate`, `/api/game/font`, `/api/hook/hello`.
Воспроизведение (проба #6): `GET /api/game/commands?gameExe=…` без заголовка → 200 до и после
перезапуска. Исправление: жёсткий режим (403 без валидного токена для bridge-путей), токен в
Unity-хуке (из `ot_hook_config.json`), убрать `!hookVerified.has(e)`, тесты жёсткого режима.

**P1-3. Нет защиты от повтора (replay) и привязки токена к запросу/сессии.**
Токен статичен (`sha256(secret+exe)`, index.js:398–402), нет nonce/timestamp/HMAC тела; повтор
мутирующего bridge-/API-запроса выполняется повторно. Единственная точечная защита —
одноразовость `sent`-id результата (evalmv.js:139–156). `snapshot/restore/status|cancel` не
проверяют владельца/exe (index.js:3837–3854). Воспроизведение: повтор
`POST /api/game/translate`/`hook/hello` с тем же `X-OT-Hook`; повтор restore → повторное
применение плана. Исправление: nonce+TTL или HMAC(timestamp+path+body) для bridge POST,
`Idempotency-Key` для мутаций, привязка restore-job к exe, ротация токена.

**P1-4. `.otbak` перезаписывается при каждой записи — версия оригинала теряется.**
fm.js:307–317; закреплено tests/fm.test.js:185 («бэкап обновлён»). Проба #1: `ORIGINAL` →
`V1` → `V2`: `.otbak` = `"V1"`, оригинал недоступен. Аналогично launch.js:1202–1204
(`MonoMod.Utils.dll.otbak` создаётся один раз), 1218–1219, wolf.js:902–903 (`Data.wolf.otbak`
только если нет). Исправление: первый `.otbak` неизменяем, последующие — `.otbak.<ts>` с
sha256/size; при обновлении игры бэкап пересоздаётся только если оригинал изменился.

**P1-5. Автообновление хуков затирает файлы и удаляет `hookToken` из конфига.**
index.js:4687–4734: раз в 60 с (4820) и на старте (4817) хуки перезаписываются без
бэкапа/хэша/версии (4725); `writeHookConfig(path.dirname(dst), ROOT)` (4729) без `gameExe` →
`hookRuntimeInfo(undefined)` (launch.js:394–416) без `hookToken` → `ot_hook_config.json`
теряет токен (прямой запуск игры, в жёстком режиме 403). Воспроизведение (код): сервер с
установленной игрой → через 60 с в конфиге нет `hookToken`. Исправление: передавать `g.exe`,
не перезаписывать конфиг без нужды; хранить sha256/версию хука, бэкап и журнал.

**P1-6. `confirm` инспектора не связан с показанным планом; транзакционной проверки нет.**
index.js:4004–4009; gameinspector/index.js:451–467 (activatePlan), 469–503 (activate заново
строит план по свежему снимку). Нет `planHash`/`confirmToken`/версии состояния; между dryRun
и confirm условия/цель/значения могли измениться — применится не тот план, что показан;
проверки «объект существует/условия те же» нет. Воспроизведение: dryRun → план #1; изменить
состояние; confirm:true → применяется план #2 без сверки. Исправление: dryRun возвращает
`planHash` + TTL; activate требует `planHash`, при расхождении 409 `plan_changed`, сверка
`from` с текущим значением.

**P1-7. Нет контрольных сумм и журнала изменений файлов; restore без проверки.**
fm.js:280–395 (write/rename/remove/copy — только `.otbak`/`.trash`), launch.js:551–644
(uninstall), 22–67/168–285/297–338 (установка хуков) — без sha256 и журнала. Единственный
журнал — история читов `data/cheats/<sha1>.hist.json` (cheathist.js:5). Исправление:
`data/journal/<gameKey>.jsonl` (t, op, path, before/after sha256+size, actor, backup, result),
sha256 в ответах write/restore, проверка после восстановления.

**P1-8. Журнала ошибок сервера нет.**
Только `console.*` (index.js:1456, 4802–4824); исключения обработчика отдаются клиенту
(4650–4665) без сохранения; `server/errorreport.js` — пользовательские отчёты;
`ot_hook_autostart.log` пишет только NW-хук (hooks/nw/ot_hook.js:74). Исправление: кольцевой
`data/logs/errors.jsonl` с ротацией (t, route, exe, code, message, stack-хвост) + запись
отказов авторизации/confirm/rate-limit.

**P1-9. Диагностики устаревших хуков нет.**
Сервер знает только `hookVerified` (index.js:403); хук не сообщает версию
(`hooks/mv/ot_hook.js:521` — `info:{stage,req,href,node,locale}`); `hello` пишет
`ot_hook_ok.json` без версии (index.js:2940–2968). Исправление: версия/sha256 хука в `hello` и
`ot_hook_config.json`, сверка с `hooks/*/ot_hook.*`, предупреждение в UI, переустановка.

### P2

**P2-1. `POST /api/overlay/toggle` — bridge-путь без проверки токена** (index.js:335–340,
2470–2472): любая `file://`-страница переключает плашку. Исправление: `hookAuthFor` или
исключить путь из bridge-списка.

**P2-2. `/api/inspector/activate` без confirm отвечает `ok:true`** (index.js:4004–4006, в
отличие от run-event — 4022–4028); в плане есть `from/to/label` (gameinspector/index.js:107–133),
но нет `count`/последствий. Исправление: единый `confirm_required` + counts/consequences.

**P2-3. `readBody` без strict на 64 маршрутах** (`await readBody(req)`, index.js): дефолт 4 МБ,
переполнение рвёт сокет (275–282) вместо 413. Исправление: strict по умолчанию.

**P2-4. Restore-задания без лимита и владельца:** `restoreJobs` (index.js:3817–3820),
`status|cancel` (3837–3854) — чужое задание читается/отменяется; `restore` не проверяет
`liveNow` до плана. Исправление: привязка к exe, лимит заданий.

**P2-5. `/api/cheat/act` не пишет в историю `game_not_connected`** (index.js:3690–3692 —
возврат до `histAdd`) и не ограничивает частоту; `histAdd` не фиксирует confirm/initiator.

**P2-6. Сравнение токена `===` и неограниченный `hookVerified`** (index.js:403, 414) — не
constant-time, Set не чистится; для локального контура низкий риск.

## 3. Чего не хватает из требований 0.90

- Строгая авторизация хука: привязка только к exe; нет привязки к сессии/разрешённой
  операции (один токен открывает все bridge-маршруты), мягкий режим, `/api/overlay/toggle`
  без токена, Unity-хук без заголовка.
- Диагностика устаревших хуков — отсутствует (P1-9).
- Безопасное обновление — частично: `refreshInstalledHooks` без хэшей/бэкапа/журнала и теряет
  `hookToken` (P1-5); при обновлении игры обновляется `.otbak` только index.html/mkxp.json,
  для Unity/wolf бэкапы не обновляются.
- Журнал ошибок, rate limiting, replay-защита — отсутствуют (P1-8, P1-1, P1-3).
- Серверный confirm с объектом/текущим/новым/последствиями/количеством и снимком до
  массового изменения — только у инспектора (и без количества/последствий); legacy-пути,
  `mv/eval`, `renpy/vars/set`, пресеты, `cheats/apply` — без confirm и снимка (P0-1); снимок
  «до» для restore не создаётся (`pre-restore` не используется).
- Транзакционная защита от устаревших планов (исходные значения, версия состояния, наличие
  объекта/условий) — отсутствует: нет версии состояния и `planHash`; restore применяет снимок
  без сверки; инспектор пересчитывает план, но не сверяет с подтверждённым.
- Защита файлов: контрольных сумм и журнала изменений нет; `.otbak` перезаписывается
  (P1-4), версия оригинала не хранится; восстановление без проверки/атомарности и без
  проверки после (P0-2); обновление/удаление хуков без хэшей, бэкапа заменяемого файла и
  журнала (P1-5, P1-7).
- Тесты неавторизованного доступа — частичные (см. §4).

## 4. Пробелы тестов

- `tests/security.test.js`: чужим Origin проверяются только `/api/config`, `/api/library`,
  `/api/launch`, `/api/game/translate`, `/api/mv/result` (69–105). Нет 403-проверок для
  `/api/cheat/act`, `/api/cheat/snapshot/*`, `/api/cheat/presets/apply`, `/api/cheats/apply`,
  `/api/mv/eval`, `/api/renpy/vars/set`, `/api/fm/write|delete|restore-backup|rename`, POST
  `/api/config`, `/api/library/update|remove`, `/api/collections/*`, `/api/themes/*`,
  `/api/varloc/set|import`, `/api/glossary/*`.
- `tests/hook-token-087.test.js`: только мягкая схема (без токена до верификации — 75–76,
  88–89, 117–118); жёсткий режим, replay/nonce, Unity-хук, `overlay/toggle` не тестируются;
  статическая проверка хуков (170–179) не покрывает `hooks/unity/OtHookCore.cs`.
- `tests/inspector-security-087.test.js`: нет `planHash`/TOCTOU и теста «confirm-less activate →
  confirm_required» (756–758 фиксируют `ok:true`).
- `tests/restore-086.test.js`: восстановление без confirm ожидается успешным (206–208); нет
  тестов на `confirm_required`, автоснимок `pre-restore`, повреждённый снимок.
- `tests/fm.test.js`: закрепляет перезапись `.otbak` (185); нет тестов на пустой/битый
  `.otbak`, sha256 после восстановления, журнал.
- `tests/cheatpresets.test.js`, `cheat-act-086.test.js`, `cheats.test.js`: применения без
  confirm/снимка не проверяются; ни одного 429-ассерта на `/api/*`.
- `tests/launch.test.js`, `launch-hooks.test.js`, `uninstall.test.js`: нет сценария «игра
  обновилась», сохранения `hookToken` после `refreshInstalledHooks`, восстановления из
  повреждённого `.otbak`.
- Нет тестов на журнал ошибок и диагностику устаревшего хука (функций нет).

## Резюме

P0: legacy-пути читов без confirm/снимка (P0-1), restore из битого `.otbak` (P0-2). P1:
нет rate-limit и replay, мягкий токен + Unity-хук без заголовка, `.otbak` затирается,
`refreshInstalledHooks` теряет `hookToken`, confirm не привязан к плану, нет журналов
файлов/ошибок и диагностики устаревших хуков.
