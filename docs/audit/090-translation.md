# Аудит системы перевода OpenTranslator 0.89 → требования 0.90
> **Статус:** это снимок базового кода 0.89, сделанный до реализации 0.90. Находки
> ниже описывают состояние 0.89; что реализовано и что осталось — см.
> `docs/REPORT-090.md` и `docs/TODO-090.md`.


Снимок: 2027-01-01 16:15 MSK (UTC+3), ветка `dev-090` (база 0.89), Node без npm-зависимостей. Код не редактировался — создан только этот файл.
sha256-16: `index.js 867d2f9cf35938a5` (4925), `engines.js 86c8ecfee1598622`, `trs.js e844f6412523f322`, `autotr.js 98376acf8c5be6e4`,
`batch.js 3f4de5ba097fd14e`, `langdetect.js 798094e6876f5371`, `mv/ot_hook.js cd97883e1a073e75` (1816), `rgss/ot_hook.rb ea3270b0d2ce8757` (1235),
`renpy/ot_hook.rpy 78ff813f3a5e5e7b` (1176), `nw/ot_hook.js f87e6510f66bef3a` (497), `unity/OtHookCore.cs 865993bf7be5c1cb` (1501).
Точечный прогон тестов (perf-hooks-087, engines, engines-fallback, mv-message-refresh, mv-hook, nw-hook, autotr-087, batch, trs-*, langdetect): 12/12 ok.

## 1. Что уже реализовано

| Область | Реализация (файл:строка) |
|---|---|
| Движки | `withTimeout` (AbortController) 20/30/15/60 с `engines.js:24-32,103,120,183`; google >6000 → POST `:65-69`; `chunkForGoogle` 25/6000 + solo `:39-52`; `translateGoogleBatch` `:83-104`; кэш модели 5 мин `:109-129`; `<think>` `:134-146`; `enabled` `:235`. |
| Повтор/fallback | 2 попытки primary + 300 мс + 1 fallback, 4xx без повтора `index.js:1052-1076`, `fallbackEngine` `:1055-1057`. |
| Дедуп | `translateInflight` ключ: eng, from, to, exe(lower), text `index.js:1080,1098-1101,1116-1120`; refresh мимо. |
| trs | атом. запись tmp+rename `trs.js:19-28`; `get/put/putMany/update/merge/clear` `:54-141`; `__proto__` `:30-38`; буфер LRU 8 `index.js:1128-1180`; flush 600 мс `:1141-1149`, live 200 / batch 400 `:1111,1339`, n≤150 сразу `:1111`, смена from/to `:1168`, exit `:1289-1290`. |
| Роут | `/api/game/translate`: алиас exe `:2856`, per-game from `:2860`, refresh `:2877`, ошибка → 200+оригинал+error `:2879-2882`, кэш-хит+глоссарий `:1090-1096`. |
| autotr | фон, concurrency 4, resume, 25 ошибок → стоп `autotr.js:33-37,202-233`; save 1.2 с `:35,210-220`; API `index.js:2423-2444`. |
| batch | `stop()` кооперативно `batch.js:345-348,479,500`; google 25×≤6 воркеров `:471-496`, не-google ≤8 `:510`; `/api/batch/stop`, `/api/batch/clear` `index.js:2417-2422`. |
| Язык | доли письменностей `langdetect.js:11-38`; `ensureGameLang` по 400 строкам `index.js:951-967`. |
| MV/MZ | `translate()` кэш→фон `mv:887-896`; `scheduleTranslate`+`pendingTr` `:1086-1141`; `refreshMessageWindow` на месте `:1008-1084`; `scheduleUiTranslate` `:1516-1541`; `drawText/drawTextEx` `:1664-1717`; кэп 5000 FIFO `:42-55`; overlay коалесценция `.catch` `:491-517`; `bridgePost` 3 с `:859`; мост 6 с `:206-238`. |
| RGSS | `open 2/read 4` `rb:110-111`; ошибка не в кэш `:121`; `CACHE_MAX=10000` `:85-98`; overlay 1 воркер+ячейка `:242-314`; hello/mapper 1/2 `:180-236`; мост 12–16×0.5 с `:1204-1230`; `copy_last` timeout 2 `:149-166`. |
| Ren'Py | `timeout=3` + cooldown 4 с `rpy:749-789`; кэп 5000 `:212-223`; overlay daemon-воркер `:237-313`; hello 2 с `:933-934`; mapper 2 с `:838`; ошибка не в кэш `:779-783`. |
| NW.js | `tr()` fetch+AbortController 15 с+`pending` `nw:317-360`; ошибка не в кэш `:351`; MutationObserver+120 мс `:448-485`; старт-цикл 6 с `:85-105`. |
| Unity/UE | Unity: `OnGetText` только кэш `cs:447-469`; `OnSetText` sync HTTP 2500 `:415-430,1181-1207`; SweepTexts 1.5 с `:208-270`; мост 20 с `:1250-1310`. UE4SS: файловый канал, 600 мс, `requested`-дедуп, персист. кэш `main.lua:73-164,191-214`. |

## 2. Находки

### P0 — игровой поток блокируется

**F-01 [P0] RGSS: синхронный `Net::HTTP` на главном потоке, в т.ч. из `draw_item` каждый кадр.** `hooks/rgss/ot_hook.rb:101-131, 624-647, 680-688, 830-836`.
Воспроизведение: RGSS-игра, движок отвечает 3 с (или мост лёг); открыть меню/выбор — первый кадр 4–6 с на строку; при ошибке `draw_item` повторяет HTTP каждый кадр (строка не кэшируется) — игра мертва; массив N — N×4–6 с.
Исправление: на главном потоке только `CACHE`; промах → `return s` + enqueue в воркер (1 поток, dedupe `INFLIGHT`, ≤2 параллельных, timeout 2 с); воркер пишет `CACHE`/`FAIL_UNTIL`; `refresh/update` окна один раз вызывают `refresh` при свежем переводе.

**F-02 [P0] MV/MZ: sync XHR без тайм-аута в `Bitmap.drawText` и `Window_Base.drawTextEx`.** `mv/ot_hook.js:901-923, 1664-1676, 1690-1717`.
Воспроизведение: медленный движок/чёрная дыра, окно с текстом, рисуемым напрямую (меню-спрайты, настройки, попапы) — кадр стоит до цепочки сервера (~100 с); при ошибке повтор каждый кадр; `drawTextEx` режет `\n` и блокирует на каждой строке.
Исправление: XHR из рендера убрать; `syncTranslate` = только `cache`+негативный кэш TTL 2–3 с; промах → фоновая очередь с дедлайном; по приходу — `cacheSet`+принудительный `refresh`/перерисовка.

**F-03 [P0] Ren'Py: sync `urlopen(timeout=3)` в interaction-потоке.** `renpy/ot_hook.rpy:749-789, 791-815, 973-997, 1015-1026, 1044-1055`.
Воспроизведение: задержка движка 3 с, меню из 5 пунктов — 15 с фриза; каждая новая реплика до 3 с; cooldown 4 с лишь частично.
Исправление: `ot_translate` только `_ot_cache`; промах → фоновая очередь (1–2 daemon-потока, dedupe, timeout 2 с), оригинал в диалог; по приходу — кэш + `renpy.restart_interaction()` через `config.replace_text`/`periodic_callbacks`.

**F-04 [P0] Unity: sync `HttpPost(2500)` в сеттере `text` на главном потоке; ошибка кэшируется навсегда.** `unity/OtHookCore.cs:415-430, 1181-1207, 221-266, 79`.
Воспроизведение: мост недоступен, первая сцена с 30 текстами — 30×2.5 с; после тайм-аута `_cache[text]=text` (`:1204`) — навсегда оригинал; кэш без лимита.
Исправление: сеттер — только кэш + enqueue; фоновый `Thread`+`Monitor`-очередь (без `lock`/`Task` — Mono 2.0), ответ в кэш и применение в `Tick` по weak-ссылкам; ошибки не кэшировать (TTL); кэп; `SweepTexts` без HTTP.

### P1

**F-05 [P1] Нет серверной очереди/лимитов/приоритетов и отмены.** `index.js:1082-1122, 1052-1076`; `engines.js:24-32`.
Live, autotr (4) и batch (до 8) бьют в один движок без счётчика; `req.on('close')` не отслеживается — AbortSignal клиента не доходит до движка; `refresh` не дедуплицируется (`:1116`). Воспроизведение: 50 параллельных `/api/game/translate` + batch → 429/очередь, отменить нельзя.
Исправление: `EngineScheduler` (приоритет live>autotr>batch, лимит на движок 4–8, per-exe 2–4, AbortController от req/тайм-аута, дедлайн, negative-cache TTL).

**F-06 [P1] MV: async-fetch без тайм-аута/лимита; `pendingTr`/`uiPending`/`uiSeen` залипают.** `mv/ot_hook.js:1086-1141, 1516-1541`.
Нет AbortController: зависший сервер держит `pendingTr[text]` вечно; нет лимита параллельных fetch (`sweepWindows` 1.2 с + `addCommand`); `uiSeen` при успехе не удаляется (`:1536` только при ошибке) — после вытеснения кэша (5000) строка не запросится вновь.
Исправление: timeout 10–15 с (feature-detect) с очисткой pending; пул ≤4–6; удалять `uiSeen` при успехе; негативный TTL-кэш вместо `uiSeen`.

**F-07 [P1] MV: `commandTick` (sync XHR 400 мс), `mapperLoad` (3 с), `bridgePost` (execFileSync 3 с), `hello`.** `mv/ot_hook.js:817-848, 850-879, 1178-1189, 1394-1395, 1397-1405, 1804-1805`.
Воспроизведение: занятый event loop сервера (trs/batch) → микрофризы каждые 0.4 с; упавший мост — 3 с на действие маппера.
Исправление: fetch+AbortController+busy-guard; результат команд async; `mapperLoad` при старте sync, далее async; `hello` async; `bridgePost` — только крупные тела.

**F-08 [P1] RGSS/Ren'Py: нет in-flight дедупликации и негативного TTL-кэша (в RGSS нет вовсе).** `rb:101-131`; `rpy:749-789`.
Ошибка не кэшируется (верно), но повторная отрисовка/показ снова идут в сеть: RGSS `draw_item` — каждый кадр, Ren'Py — каждые 4 с.
Исправление: `INFLIGHT{text}` + `FAIL_UNTIL{text→now+2..5}` в обоих хуках.

**F-09 [P1] `TrsCache` — синхронное чтение/запись всего JSON на event loop.** `trs.js:54-87, 19-28`; вызовы `index.js:1111, 1168, 1270-1279, 1153-1164`.
Воспроизведение: кэш 30k строк (~20 МБ), перевод строки → `/api/hook/ping` отвечает сотни мс, синхронные хуки/UI стоят.
Исправление: асинхронная очередь записи (worker_threads или `fs.promises`, debounce 1–2 с, журнал дозаписи), чтение в worker/лениво.

**F-10 [P1] `autotr.start` синхронно извлекает строки в `/api/launch` до ответа.** `index.js:2388, 1405-1443`; `autotr.js:126-200`.
Воспроизведение: запуск крупной MV/Ren'Py/RGSS-игры → ответ `/api/launch` и все хуки стоят секунды–десятки секунд на `readdirSync/readFileSync`.
Исправление: extract в `setImmediate`/worker_threads; ответ сразу; статус через `/api/autotr/status`.

**F-11 [P1] Тайм-ауты/ретраи движка без дедлайна и без 429.** `engines.js:24-32,103,183`; `index.js:1052-1076`.
429 попадает под `/HTTP 4\d\d/` → без повтора и сразу в fallback; `Retry-After` не читается; пауза фиксированная 300 мс; бюджет запроса не ограничен (google→openai ~100 с, openai→google ~140 с); AbortError неотличим от сети.
Исправление: `{code, retryable}`, backoff+jitter, 429/503 по `Retry-After`, общий дедлайн (15 с live / настройка), внешний AbortSignal.

### P2

**F-12 [P2] Язык игры фиксируется по одной первой строке и перетирает выбор.** `index.js:2862-2874, 951-967`.
Воспроизведение: ja-игра, первая строка «OK» → в библиотеку `en`; записи trs с `from=en` не находятся при `ja` (`:1091`); `ensureGameLang` перезаписывает ручной `fromLang`.
Исправление: детект по выборке/≥20–40 значимых символов, порог уверенности, `fromLangSource: auto|user`, ручной не трогать.

**F-13 [P2] Поздний ответ перезаписывает оверлей устаревшей строкой (MV/RGSS).** `mv:1101`, `rb:128, 306-313`.
Воспроизведение: реплика A переводится 3 с, B — 0.2 с; A приходит позже и становится последней.
Исправление: seq-поколение показа; `overlayPush` только при `seq===current`; seq в ячейке RGSS-воркера.

**F-14 [P2] Один слот trs на текст; смена языков/движка плодит невидимые записи.** `trs.js:65-87`; `index.js:1091`.
Воспроизведение: сменить `toLang` ru→en→ru — записи en остаются навсегда, файл растёт.
Исправление: версия схемы, поле/массив `to` (и `engine`), миграция и GC чужих пар.

**F-15 [P2] Ключи `trsBuf`/`resolveFromLang` по сырому exe, файл — по нормализованному.** `index.js:1165-1181, 951-974, 1371`.
Воспроизведение: `C:/g/Game.exe` и `c:\g\game.exe` → два буфера на один файл, потеря/перезапись записей; per-game язык не находится.
Исправление: единый `normExe` для буфера, пинов, таймеров, поиска в библиотеке.

**F-16 [P2] `translateGoogleBatch` молча режет `q` до 4000 символов.** `engines.js:94`; `index.js:1317-1326`.
Воспроизведение: строка 4500 ASCII в не-solo чанке → в кэш пишется обрезанный перевод.
Исправление: не отправлять такие строки в batch (порог 4000 при формировании чанка).

**F-17 [P2] NW.js: кэш без лимита, нет лимита параллельных fetch, старт блокирует страницу ~6 с.** `nw/ot_hook.js:308, 317-360, 410-453, 85-105`.
Воспроизведение: большой DOM/частые мутации → лавина `tr()`; прямой запуск без сервера — страница стоит до 6 с.
Исправление: кэп 5000 FIFO, пул ≤4–6, автозапуск моста `setTimeout(0)`+async ping (без `execFileSync`).

**F-18 [P2] `autotr`: sync-запись состояния каждые 1.2 с и чтение диска в `status()`.** `autotr.js:75-90, 210-220`.
Исправление: debounce 3–5 с + `fs.promises`, статус из памяти.

**F-19 [P2] `withTimeout` не различает тайм-аут и сетевую ошибку.** `engines.js:24-32`.
Исправление: `err.code='ETIMEDOUT'` + `timeoutMs` в сообщении.

**F-20 [P2] UE4SS: `FindAllOf("TextBlock")` и проход по всем виджетам каждые 600 мс на игровом потоке.** `main.lua:133-164, 180-214`.
Воспроизведение: сцена с сотнями TextBlock — CPU-пик раз в 600 мс. Исправление: кэш списка виджетов/обход 1.5–2 с, лимит строк на проход.

## 3. Чего не хватает из требований 0.90

1. Асинхронной очереди с отложенной подменой: RGSS, Ren'Py, Unity, MV `drawText/drawTextEx`.
2. Серверной очереди: приоритеты (live>autotr>batch), лимит на движок/игру, отмена (`AbortSignal`), дедлайн запроса.
3. Отмены/поколений на клиенте (устаревшие ответы оверлея MV/RGSS, повторные запросы строк).
4. Негативного TTL-кэша на сервере и в хуках (в RGSS отсутствует).
5. Асинхронности `TrsCache` (event loop) и экстракторов `autotr`/`batch`.
6. Ключа кэша с учётом `to`/движка и версии схемы; нормализации exe в `trsBuf`/`resolveFromLang`.
7. Тайм-аутов/лимитов async-fetch MV; кэпа кэша NW; асинхронного старта моста NW.
8. Обработки 429/`Retry-After`/backoff/общего дедлайна в `translateWithFallback`.
9. Детекта языка по выборке в живом переводе.
10. Уведомления хуков о смене/отключении движка без перезапуска.

## 4. Пробелы тестов

- `perf-hooks-087.test.js:90` требует sync XHR в MV — закрепляет блокировку; в 0.90 инвертировать.
- Исполняемых тестов RGSS/Ren'Py-перевода нет (только статические маркеры `perf-hooks-087`, `cheatrgss`, `cheats`, `overlay`).
- `mv-message-refresh` не покрывает: устаревший ответ при быстрой смене A→B, массовый `sweepWindows`, `error`→не кэшировать, отсутствие тайм-аута/`pendingTr`.
- `mv-hook.test.js` — только инъектор `installMvHook`, не поведение хука.
- `engines.test.js` не проверяет `translateGoogleBatch`, `chunkForGoogle`, `translateWithFallback` (тайм-аут/429/backoff), тайм-аут `chatCompletions`.
- Нет HTTP-тестов: дедуп `translateInflight` (2×exe → 1 вызов движка), `refresh`-гонка, отмена при закрытии, лимит параллельных вызовов, приоритет live vs batch.
- `batch`/`autotr`: нет лимита воркеров non-google, кооперативного `stop` посреди `warmStrings`, блокировки `/api/launch` при extract.
- `trs-*`: нет больших кэшей (30k), стоимости flush, нормализации exe в буфере, роста файла при смене `to`.
- `langdetect`: нет теста «первая короткая/латинская строка не закрепляет fromLang».
- Нет тестов асинхронности хуков Unity/UE4SS.

## 5. План асинхронной очереди по хукам (ограничения движков)

**MV/MZ (NW.js/Chromium, fetch есть, `Promise.finally` может отсутствовать).**
`translate()` — только `cache`; промах → очередь `{text,prio}`, dedupe `queued`, воркеров ≤4–6, `fetch`+AbortController 10–15 с (feature-detect), ошибка → `failUntil[text]=now+3с` (не кэшировать). `drawText/drawTextEx` — только `cache`+`failUntil`; промах → приоритетный enqueue и оригинал; по приходу — `sweepWindows()`+`refresh()` окон (Bitmap сам не перерисуется — помечать окно/сцену). `pendingTr` чистить в `then(done,done)`+таймер. `commandTick/mapperLoad/hello/bridgePost` (мелкие) → async fetch+busy-guard; `execFileSync` — только крупные тела. Оверлей — seq. Для legacy-клиентов сервер: `waitMs`/`sync` → 200 `pending:true`.

**RGSS (Ruby mkxp-z; GVL; рисование только в главном потоке).**
1 воркер-поток + массив-очередь под `Mutex` (Ruby 1.8/2.x: `Queue#pop(timeout)` нет — опрос `sleep 0.05`). `translate(text)`: `CACHE`→return; иначе `enqueue(text)` (текущее сообщение/выбор — в голову) и `return text`. Воркер: dedupe `INFLIGHT`, HTTP `open 1/read 2`, успех → `CACHE[text]=dst`, ошибка → `FAIL_UNTIL[text]=now+3`. Главный поток: обёртки `Window_Message#update/refresh`, `Window_Command/ChoiceList#update/refresh`, `Window_Help#set_text` проверяют `DONE` для отображаемого текста и один раз вызывают `refresh`/`update` (флаг окна); `draw_item` только `CACHE`; `tr_array` — кэш+enqueue. Ограничение: перерисовка — только `refresh` окна; `Timeout` в старых сборках может отсутствовать — опираться на тайм-ауты `Net::HTTP`.

**Ren'Py (Python 2.7/3; interaction-поток; менять interaction извне нельзя).**
`ot_translate` → `_ot_cache`/`_ot_fail_until`; промах → очередь (list+Lock) и `return text`. Daemon-воркер (1–2): dedupe `_ot_inflight`, `urlopen(timeout=2)`, успех → `_ot_cache_set`+`_ot_pending_refresh`, ошибка → `_ot_fail_until` 4 с. Подмена: `config.replace_text = fn(text)` (только чтение кэша, быстро); при появлении перевода текущего `what` — `renpy.restart_interaction()` из `config.periodic_callbacks` (interaction-поток), не из воркера. Меню: `ot_translate_menu_items` только кэш, пункты в очередь, по приходу `restart_interaction` (меню перестроится из `display_menu` — кэш уже заполнен). `prompt`/`input` так же. Ограничения: Py2.7 — без `with urlopen` и `concurrent.futures`; менять аргументы запущенного interaction нельзя — только `replace_text`+`restart_interaction`.

**NW.js (HTML/Chromium, любой DOM).**
Уже async; добавить пул ≤4–6 (`queued`, приоритет текст>атрибуты), AbortController 15 с (есть), кэп `cache` 5000 FIFO; `walk` батчами (≤N узлов/тик, остальное `setTimeout`/`requestIdleCallback`), чтобы MutationObserver не плодил лавину; автозапуск моста `setTimeout(0)`+async ping, без sync-цикла; устаревшие записи защищены `n.__otPending===t` — сохранить для атрибутов/value.

**Unity (Mono 2.x/IL2CPP; Unity API только в главном потоке; `lock` запрещён).**
`OnSetText`: `CachedTranslate` → нет → оригинал + `RequestTranslate(text)` (dedupe `HashSet _inflight` под `Monitor`), без HTTP. 1 фоновый `Thread` (лениво), `List<string>`+`Monitor`, `HttpWebRequest` timeout 2000; успех → `_cache` + `_pendingApply`; ошибка → `_failUntil` TTL 5 с (в кэш НЕ писать). `Tick` (главный поток): применить к текстам из weak-списка с флагом реентерабельности; `FindObjectsOfType` — только при смене сцены; `OnGetText` — только кэш (есть); `EnsureBridge` вынести из загрузки (сейчас 20 с). Ограничение: `Task`/async-await в legacy Mono 2.0 нет — Thread+Monitor.

**UE4SS (Lua, сокетов нет, файловый мост).**
Не блокирует: `pollResponse`+`translatePass` 600 мс, `requested`-дедуп. Улучшить: кэш списка виджетов/обход 1.5–2 с, лимит строк на проход, кэп кэша, запись `cache.txt` не на каждый ответ, чистка `replaced` от старых переводов.
