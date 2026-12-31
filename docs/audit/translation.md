# Аудит подсистемы перевода OpenTranslator

Снимок: 2026-12-31 22:10 MSK (UTC+3), `OpenTranslator (корень репозитория)`.

Примечание о снимке: во время аудита (22:09) другой процесс изменил `server/index.js`
(3432 → 3598 строк), `server/engines.js` (184 → 223 строки) и добавил `server/varloc.js`
(локализация имён переменных Ren'Py, в объём аудита не входит). Номера строк ниже относятся
к снимку; sha256 (первые 16 hex): `index.js ced8f3c5a38f7321`, `engines.js 0ec9f9c890480527`,
`trs.js e844f6412523f322`, `glossary.js e2c9551f98c30f33`, `batch.js d2cfddf4140cdc2e`,
`langdetect.js 798094e6876f5371`, `session.js 26d6af21d8b412ec`, `collections.js dbe5ddbed5e854be`,
`hooks/mv/ot_hook.js 92ed1230e11e8f87`, `hooks/rgss/ot_hook.rb 6be69e9d22f54d63`,
`hooks/renpy/ot_hook.rpy b12cbbee2f2480ea`.

Код проекта не редактировался. Создан только этот файл.

---

## 1. Таблица модулей

| Модуль | Статус | Реализовано | Проблемы | План исправления |
|---|---|---|---|---|
| `server/engines.js` | WORKING | Google single (gtx) и batch (translate_a/t); OpenAI-совместимый `/chat/completions` (LM Studio/Ollama/DeepSeek/прокси); `withTimeout` через AbortController; `resolveModel` (`/models`); AI-помощник `aiAsk`; `translateVarName` (новое, 22:09). | Нет retry/backoff/fallback (`translate` 176-182); `enabled` не проверяется; `/models` вызывается при каждом запросе, если `model` пуст (103-104); в промпте нет контекста и глоссария (131-140); batch режет текст по 4000 символов молча (69); нет проверки общей длины URL. | Ввести слой `translateWithRetry` (2-3 попытки, backoff на 429/5xx, таймаут-ошибка как отдельный тип), fallback google↔openai, кэш резолва модели, прокинуть контекст/термины в промпт. |
| `server/trs.js` | WORKING | Кэш на игру `data/trs/<sha1(normExe)>.json`; запись `{from,to,dst,t}`; `put/putMany/update/merge/clear`; атомарная запись tmp+rename; защита `__proto__`. | Один слот на исходный текст (нет engine/контекста/нескольких языковых пар); синхронная запись всего файла на каждую операцию; нет версии формата и лимитов размера. | Добавить поля `engine`/`v` (миграция), разнести по `to` или хранить массив вариантов, вынести запись в очередь/дебаунс на уровне класса. |
| `server/glossary.js` | PARTIAL | Хранилище global + per-game; `get` (игровые перекрывают глобальные); `set/remove`; `apply` (длинные термины первыми, `split/join`); защита `__proto__`. | Нет импорта/экспорта; `apply` без границ слов и без regex (100-111); per-game нельзя удалить глобальный термин (нет tombstone); `get()` читает диск на каждый вызов перевода. | Кэш глоссария с инвалидацией по mtime; импорт/экспорт JSON/TSV; режим «слово целиком»/regex; tombstone; валидация длины. |
| `server/batch.js` | PARTIAL | Последовательная очередь `BatchRunner` (backup→hooks→doc→translate→launch→hello); экстракторы MV/Ren'Py/RGSS/KrKr/Wolf; `warmStrings` с worker-pool (`concurrency`, деф. 8) и google-пачками по 25 (≤6 воркеров); `waitHello` (реестр + маркер). | `opts` накапливаются между `enqueue` (283-290); `items` растут без чистки (295-310, 334-345); нет stop/clear; krkr-ветка последовательная и ограничена `limit=40` файлов (273, 434); прогресс только у warmStrings. | Сбрасывать opts к дефолтам на каждый `enqueue`; prune завершённых; маршруты stop/clear; параллельный прогрев krkr/wolf по аналогу warmStrings. |
| `server/langdetect.js` | PARTIAL | Доли письменностей → `ja/ko/ru/zh/en`; порог каны/хангыля >0.05; `total<4 → null`. | Только 5 языков; в живом роуте детект по ОДНОЙ первой строке (`index.js:2216`); `ensureGameLang` перетирает `record.fromLang` (601-602). | Детект по выборке из N строк + минимальная длина; не перетирать явно заданный пользователем fromLang; хранить флаг источника (`auto`/`user`). |
| `server/session.js` | PARTIAL | `active`, `calling`, `startedAt`, лог 200 записей, `logTail` 20 (свежие сверху). | Считает только промахи кэша (`index.js:708`); поля `count` нет, но AI-контекст его читает (`index.js:2959`); нет персистентности. | `record` и на кэш-хите с `cached:true`; исправить `sess.count` → `sess.calling`; опционально сохранять последнюю сессию. |
| `server/collections.js` (тип `trs` и `replace`) | WORKING | `analyzeCollection` (dry-run + preview), `applyCollection`: `trs` → `TrsCache.merge` (356-357), `replace` → правила по `dst` (326-355); лимиты, ReDoS-эвристика, атомарная запись. | `replace` пишет файл напрямую и не синхронизирует `trsBuf` (тот же класс, что `glossary/batch`); нет правил с учётом исходника (только dst). | При мутации кэша сбрасывать/сливать буфер через общий хелпер. |
| Маршруты `server/index.js`: `/api/game/translate` | WORKING | Кэш→движок→глоссарий; буфер trs (LRU 8, flush 600мс/200 записей); `refresh`; детект языка по первой строке. | Ошибка движка → HTTP 200 + оригинал (2230-2234) → хуки кэшируют оригинал; нет in-flight dedupe (686-710); нет retry; `from` из одной строки (2213-2224). | In-flight Map `exe|from|to|text → Promise`; поле `error`/`retryable`; не считать ошибку переводом; детект языка по выборке. |
| `/api/trs/import, export, list, set, clear` | WORKING | Импорт словаря (файл/base64, `putMany`), экспорт плоского словаря, редактор (поиск по src/dst, лимит 500), правка (`update`), очистка. | `set` не создаёт новую запись; экспорт не пишет файл на диск; импорт не сохраняет `from/to` на строку. | При необходимости — `upsert` в `set`, экспорт в файл `data/exports/`. |
| `/api/glossary` | PARTIAL | GET/POST/remove/batch. | Импорт/экспорт отсутствуют (см. §3); `batch` может быть откачен flush-ем буфера (2569-2582 vs 775-789). | Добавить import/export; мутировать через буфер. |
| `/api/batch/start, /api/batch/status` | WORKING | Валидация опций (launch/limit/maxStrings/helloTimeoutMs/concurrency 1..64). | Нет stop/clear/cancel. | Добавить `/api/batch/stop`, `/api/batch/clear`. |
| `/api/engines/test` | WORKING | Прогон тестовой фразы выбранным движком, `{ok, sample, ms}`/`{ok:false, error}`. | Возвращает 200 при ошибке; проверяет только один движок; не учитывает `enabled`. | Отдавать 4xx/5xx или поле кода ошибки; тест обоих движков + fallback-цепочки. |
| `/api/ai/ask` | WORKING | Снимок состояния (игры, сессия, batch, запущенные, настройки) + `aiAsk` (последние 12 сообщений, лимиты 4000/8000). | `sess.count` не существует (`session.js:40-47` — `calling`); ошибка движка → 200 `ok:false`; таймаут 60 с. | Исправить поле; вынести таймаут в настройку. |
| `/api/krkr/translate`, `/api/wolf/translate`, `/api/ue/translate` | PARTIAL | Построчный перевод через `translateForGame` (кэш/глоссарий), patch.xp3 / loose `ot-tr/` / `patch.pak`. | Один синхронный HTTP-запрос на всю игру/пак; последовательно (1881-2017, 2019-2109, 2118-2199); нет прогресса и ограничения времени. | Worker-pool + фоновая задача со статусом; батчи для google. |
| `hooks/mv/ot_hook.js` | WORKING (с оговоркой) | Асинхронный `fetch` для реплик и UI (`scheduleTranslate`, `scheduleUiTranslate`), дедуп `pendingTr`/`uiPending`/`uiSeen`; кэш-подмена `Bitmap.drawText`; `setChoices`/`addChoice`; `sweepWindows` 1.2 с; `translate-toggle`/`translate-retry`. | Синхронный XHR в `syncTranslate` (drawText) без таймаута (846-849, вызывается 1601); синхронный XHR в `commandTick` каждые 400 мс (770-772); `execFileSync` в `bridgePost` до 20 с (797-799); ошибки сервера кэшируются как перевод (853-854, 1031-1032). | Ограничить синхронный путь коротким таймаутом и не кэшировать ошибку; вынести `commandTick` на `fetch`; в `bridgePost` — таймаут ≤2 с для перевода. |
| `hooks/rgss/ot_hook.rb` | PARTIAL | Патчи `Game_Message#add`, `Window_Message` (start/start_message/refresh), `Window_ChoiceList`, `Window_Command`, `Window_Help`; кэш в процессе; потоки для overlay/читов/eval. | Перевод синхронный: `Net::HTTP` на главном потоке, `open_timeout=10`, `read_timeout=20` (59-85, 66-67); каждый новый текст/выбор/команда блокирует игру; ошибка кэшируется как оригинал (76); кэш без лимита. | Фоновый поток-очередь перевода + немедленный возврат оригинала/кэша; таймауты 1-2 с; уведомление окна о готовности (как refreshMessageWindow в MV) или прогрев кэша до запуска. |
| `hooks/renpy/ot_hook.rpy` | PARTIAL | `renpy.exports.say`, `display_menu`/`store.menu`, `input`; кэш `_ot_cache`; потоки для читов/переменных/шрифта. | `ot_translate` синхронный `urlopen(timeout=10)` (622-649, 637) в потоке interaction: реплика/меню/ввод блокируются; ошибка кэшируется как оригинал (646-648); нет in-flight dedupe; кэш без лимита. | Фоновый поток-очередь + подмена текста при готовности (Ren'Py callbacks/restart_interaction), короткий таймаут, не кэшировать ошибки. |
| `server/varloc.js` + `/api/varloc*` | UNVERIFIED | Появился в 22:09 (вне объёма задания): офлайн-словарь + очередь автоперевода имён (лимиты 6/запрос, 24 в работе). | Не аудировался; тестов нет. | Отдельный аудит. |

---

## 2. Провайдеры

### 2.1 Google

| Параметр | Значение | Где |
|---|---|---|
| URL по умолчанию (single) | `https://translate.googleapis.com/translate_a/single` | `server/config.js:73`, фолбэк `server/engines.js:39` |
| URL batch | `translate_a/t`, `client=dict-chrome-ex`; из настроенного URL заменой `/translate_a/single` → `/translate_a/t` | `server/engines.js:63-68` |
| Ключ | не требуется | — |
| Модель | нет | — |
| Таймаут single | 20000 мс (дефолт `withTimeout`) | `server/engines.js:24-32` (27) |
| Таймаут batch | 30000 мс | `server/engines.js:78` |
| Ошибки | `google: HTTP <status>` (46), `google: пустой ответ` (50), `google batch: HTTP <status>` (74), `неожиданный ответ` (76), AbortError по таймауту | `server/engines.js:46-50, 74-76` |
| Резервный провайдер | НЕТ | `server/engines.js:176-182` |
| Retry/backoff | НЕТ (ни на 429, ни на 5xx) | `server/engines.js:46, 74` |
| Очередь | нет на уровне движка; конкурентность только в batch: `warmStrings` ≤6 воркеров по 25 строк | `server/batch.js:375-397` |
| Дубликаты запросов | сервер не дедуплицирует in-flight одинаковый текст | `server/index.js:686-710` |
| Обрезка длинных строк | batch режет каждый `q` до 4000 символов молча; single не режет и не проверяет длину URL | `server/engines.js:69`, `40-41` |
| `enabled` | не проверяется | `server/engines.js:176-182`; флаг `server/config.js:71` |

### 2.2 OpenAI-совместимый (LM Studio / Ollama / DeepSeek / прокси)

| Параметр | Значение | Где |
|---|---|---|
| URL по умолчанию | `http://127.0.0.1:8090/v1` | `server/config.js:78` |
| Ключ | `engines.openai.apiKey`, пусто = без заголовка; заголовок `Authorization: Bearer <key>` (префикс собран из кодов) | `server/config.js:79`, `server/engines.js:2, 113` |
| Модель | `engines.openai.model`; пусто → `GET {url}/models`, берётся ПЕРВАЯ модель (`data[0].id`) | `server/config.js:80`, `server/engines.js:82-93, 103-104` |
| Эндпоинт | `POST {url}/chat/completions`, `temperature 0.3`, `stream:false` | `server/engines.js:106-117` |
| Таймаут chat | 60000 мс | `server/engines.js:128` |
| Таймаут `/models` | 15000 мс | `server/engines.js:87` |
| Ошибки | `openai: не задан url` (102), `openai: HTTP <status> <detail≤300>` (118-122), `openai: пустой ответ модели` (126), `openai: /models HTTP <status>` (88), `пустой список` (91) | `server/engines.js:88-92, 102, 118-126` |
| Промпт перевода | только пара языков + «сохрани переносы, верни только перевод»; ни контекста, ни терминов | `server/engines.js:131-140` |
| Резервный провайдер | НЕТ | `server/engines.js:176-182` |
| Retry/backoff | НЕТ | `server/engines.js:115-128` |
| Очередь | нет; в batch — worker-pool `warmStrings` (деф. 8 параллельных строк, не запросов к модели пакетом) | `server/batch.js:369-415` |
| Дубликаты | `/models` на каждый вызов при пустой модели; in-flight дедупа нет | `server/engines.js:103-104`; `server/index.js:686-710` |
| AI-помощник | та же ветка `openai`; история последние 12 сообщений (контент ≤4000), текст ≤8000, таймаут 60 с | `server/engines.js:156-173`; `server/index.js:2945-2974` |
| `translateVarName` (новое) | отдельный промпт «короткая метка», temperature 0.1, обрезка 120 символов; для google — обычный перевод | `server/engines.js:187-221` |

Итог по провайдерам: единый диспетчер `engines.translate(text, from, to, engineId, enginesCfg, opts)`
(`server/engines.js:176-182`) выбирает РОВНО один движок. Fallback-цепочки, повторов, очереди
запросов и дедупликации одновременных одинаковых запросов нет ни в движке, ни в
`translateForGame` (`server/index.js:699`). Хуки делают свой кэш: MV дедуплицирует in-flight
(`hooks/mv/ot_hook.js:820-823, 1021-1024, 1450-1453`), RGSS и Ren'Py — нет
(`hooks/rgss/ot_hook.rb:61-79`, `hooks/renpy/ot_hook.rpy:626-648`).

---

## 3. Контекст перевода, Translation Memory, глоссарий

### 3.1 Контекст перевода
- Отсутствует. `translateForGame(text, from, to, gameExe, engineId, opts)` (`server/index.js:686-688`)
  принимает только одну строку и `opts.refresh`; соседние реплики, спикер, имя персонажа, история
  диалога не передаются.
- `/api/game/translate` принимает `{text, from?, to?, gameExe?, engine?, refresh?}`
  (`server/index.js:2207-2228`); хуки шлют только `{text, gameExe}` (`hooks/mv/ot_hook.js:1029`,
  `hooks/rgss/ot_hook.rb:70`, `hooks/renpy/ot_hook.rpy:632`; retry добавляет `refresh`
  `hooks/renpy/ot_hook.rpy:737-738`, `hooks/mv/ot_hook.js:1210`).
- В промпт OpenAI попадает только пара языков (`server/engines.js:133-135`); термины глоссария
  в промпт не попадают — они применяются ПОСТ-обработкой к готовому переводу
  (`server/index.js:696, 709`, `server/glossary.js:100-111`).
- Вывод: «контекстного перевода» (контекст сцены/персонажа, глоссарий как инструкция модели) в
  системе нет; для LLM это качественно хуже, чем post-replace по подстрокам.

### 3.2 Translation Memory (кэш `trs`)
- Файл: `data/trs/<sha1(normExe)>.json`; `normExe` = trim + lowercase + `/`→`\`
  (`server/trs.js:13-15, 46-52`).
- Ключ записи — точный исходный текст. Поля записи: `{ from, to, dst, t }`
  (`server/trs.js:67, 83`; правка `update` меняет только `dst` и `t`, 92-103).
  Нет полей: `engine`, `context`, `speaker`, счётчика использований, версии схемы.
- Один слот на текст: два разных перевода (напр. ja→ru и en→ru) для одного текста не хранятся —
  вторая запись перезаписывает первую (`server/trs.js:67, 83`).
- Хит кэша: `hit.from === from && hit.to === to` (`server/index.js:692-697`). `to` берётся из
  текущего `config.toLang` (`server/index.js:2212`), `from` — `resolveFromLang`
  (`server/index.js:608-612`, точное совпадение строки exe). Смена `toLang`/`from` делает
  старые записи невидимыми (перевод заново), файл при этом разрастается.
- Живой путь: `trsBuf` (Map exe → `{from,to,items,map}`), LRU до 8 игр (`server/index.js:716-768`);
  flush по таймеру 600 мс (`729-737`), по 200 записей в живом переводе (`706`) и по 400 в
  пакетном (`844`); маленькие кэши (`b.n <= 150`) пишутся синхронно на каждую новую строку (`706`).
- Запись атомарная (tmp + rename) (`server/trs.js:19-28, 69, 86, 101, 134`), но синхронная
  (`fs.writeFileSync`) и переписывает весь JSON.
- В кэше хранится «сырой» вывод движка; глоссарий накладывается при отдаче
  (`server/glossary.js:10-13`, `server/index.js:696, 709`), поэтому правка глоссария видна
  сразу без перевода строк.
- `session.record` вызывается только после обращения к движку (`server/index.js:708`); на
  кэш-хите (696) и в кэш-хите пакета (812) не пишется — счётчик `calling` = число запросов к
  движку, а не обращений хуков.

### 3.3 Глоссарий
- Хранение: `data/glossary/_global.json` (глобальные, exe пустой) и `data/glossary/<sha1(exe)>.json`
  (игровые); формат `{ "<термин>": "<замена>" }` (`server/glossary.js:28-32`).
- Приоритет: `Object.assign({}, global, game)` — игровые перекрывают глобальные
  (`server/glossary.js:57-59`). Удаление игрового термина не «открывает» глобальный (нет
  tombstone).
- Применение: `apply(text, terms)` — сортировка терминов по убыванию длины, затем
  `out.split(t).join(repl)`; пропускаются пустая замена и `repl === t` (`server/glossary.js:100-111`).
  Границ слов/регистра/regex нет: короткий термин заменяется в любом вхождении.
- Загрузка терминов: `glossary.get(gameExe)` вызывается на КАЖДЫЙ перевод, включая кэш-хит, и
  перечитывает оба JSON с диска (`server/index.js:696, 709`; `server/glossary.js:57-59`).
- API: `GET /api/glossary` (`{global, game, merged}`), `POST /api/glossary` (добавить/заменить),
  `POST /api/glossary/remove`, `POST /api/glossary/batch` (поиск `find` в `dst` кэша и замена на
  `replace`) — `server/index.js:2536-2585`.
- Импорт/экспорт глоссария: НЕ РЕАЛИЗОВАНЫ. В коде есть только 4 маршрута выше (поиск по
  репозиторию: `server/index.js:2536-2585`, вызовы в `public/app.js:1579-1633`); маршрутов
  `glossary/import|export` нет.
- `/api/glossary/batch` мутирует `map = trs.get(exe)` (при активном буфере это `b.map`) и пишет
  файл напрямую (`server/index.js:2569-2582`), но не обновляет `b.items`; если в буфере лежат
  несохранённые элементы с тем же `src` и старым `dst`, следующий `trsBufFlush` →
  `putMany` (`server/index.js:775-789`, `server/trs.js:76-87`) вернёт старый `dst` (в память и
  на диск). Гонка редкая (окно 600 мс / 200 записей), но реальная.

---

## 4. Асинхронность хуков: синхронные блокировки, таймауты, лимиты

### 4.1 MV/MZ (`hooks/mv/ot_hook.js`)
| Что | Синхронно/асинхронно | Таймаут | Строки |
|---|---|---|---|
| Реплики `Game_Message.add` → `translate()` | кэш мгновенно; промах → `scheduleTranslate` (async `fetch`) | нет таймаута fetch | 826-835, 1021-1073, 1345-1354 |
| UI `Window_Command.addCommand`, `Window_Help.setText`, `setChoices`/`addChoice`, `sweepWindows` | async `fetch` + `refresh()` | нет | 1447-1468, 1528-1584, 1360-1419, 1620-1675 |
| `Bitmap.prototype.drawText` → `syncTranslate` | **синхронный XHR** POST `/api/game/translate` на каждый незнакомый текст | нет (блокировка до ответа сервера/движка) | 840-858 (846-849), 1587-1611 (1601) |
| `commandTick` (очередь eval) | **синхронный XHR** GET `/api/game/commands` каждые 400 мс | нет | 758-788 (770-772), 1691 |
| `bridgePost` | **execFileSync** node-хелпер (тело <6000) либо синхронный XHR | 20000 мс | 790-818 (797-799) |
| mapper `translate-toggle`/`translate-retry` | синхронный `bridgePost` | 20000 мс | 1199-1211 |
| Автозапуск моста `otEnsureBridge` | execFileSync ping (4000 мс) + цикл до 20 с (сон через execFileSync 400 мс) | 4 с/вызов, 20 с всего | 164-195 |
| Таймеры | `sweepWindows` 1200 мс, `commandTick` 400 мс, `fontTick` 2000 мс, boot 100 мс ×1200 | — | 1687, 1691, 1694, 1695-1700 |
| Дедуп/очередь | `pendingTr` (Map/Object), `uiPending` + `uiSeen` | без лимита; `uiSeen` чистится только при ошибке (1466) | 820, 1434-1453 |

### 4.2 RGSS (`hooks/rgss/ot_hook.rb`)
| Что | Тип | Таймаут | Строки |
|---|---|---|---|
| `OpenTranslatorBridge.translate` | **синхронный** `Net::HTTP` POST `/api/game/translate` | `open_timeout=10`, `read_timeout=20` | 59-85 (66-67) |
| Вызовы из патчей | синхронно в главном потоке: `Game_Message#add`, `Window_Message#start/start_message/refresh`, `Window_ChoiceList#start/refresh`, `Window_Command#add_command/refresh/draw_item`, `Window_ShopCommand`/`Window_PartyCommand`, `Window_Help#set_text`; строки массива переводятся по одной в цикле | до 30 с на строку | 514-527 (523), 604-622, 624-679, 681-702, 704-745, 747-757 |
| `hello` | синхронный | 5/10 с | 163-180 |
| `mapper_load` | синхронный (boot/3 с) | 5/10 с | 127-142 |
| `overlay_push` | `Thread.new` на каждую реплику | 2/3 с | 189-206 |
| Потоки | только служебные: overlay, патчер-ретрай (0.05 с ×4000), поздний патчер (0.5 с + 100×0.2 с), читы (sleep 1.5), eval (sleep 2), клавиши | — | 825-852, 1044-1054, 923-929 |
| Кэш | `CACHE = {}` в памяти процесса, без лимита; ошибка → `CACHE[text] = text` | — | 56, 76 |

### 4.3 Ren'Py (`hooks/renpy/ot_hook.rpy`)
| Что | Тип | Таймаут | Строки |
|---|---|---|---|
| `ot_translate` | **синхронный** `urlopen` POST `/api/game/translate` | 10 с | 622-649 (637) |
| `_ot_say` (реплика) | синхронно | 10 с | 832-856 (847) |
| `_ot_display_menu` + `ot_translate_menu_items` | синхронно, по одному пункту | 10 с на пункт | 874-885 (879/882), 651-675 (668) |
| `_ot_input` | синхронно | 10 с | 903-914 (907/911) |
| `ot_mapper_load` (init) | синхронно | 5 с | 689-708 (698) |
| `ot_selftest` (init) | синхронно: hello (5 с) + probe (10 с) | 5/10 с | 762-824 (793, 804-805) |
| Автозапуск моста | ping 2 с, цикл до 20 с `time.sleep(0.4)` | 20 с | 101-156 |
| Потоки | только читы/переменные/шрифт | — | 940-957 |
| Кэш | `_ot_cache = {}` без лимита; ошибка → `_ot_cache[text] = text` | — | 163, 646-648 |

### 4.4 Серверные очередь/лимиты
- Очередь пакета последовательная: одна игра за раз (`server/batch.js:325-331`),
  `helloTimeoutMs` 15000 по умолчанию (`server/batch.js:273, 351`), `limit=40` файлов krkr,
  `maxStrings=1000` (`server/batch.js:273, 434`).
- Живой перевод — без очереди: каждый HTTP-запрос независимо идёт в движок (`server/index.js:699`).
- `trsBuf`: максимум 8 буферов (`server/index.js:716`), flush 600 мс, 200/400 записей.
- У `/api/krkr/translate`, `/api/wolf/translate`, `/api/ue/translate` нет серверного таймаута и
  прогресса — запрос висит до конца обработки (`server/index.js:1881-2199`).

---

## 5. Баги и недостатки (ранжировано)

### Критичные
1. **Синхронный HTTP в игровом цикле RGSS.** `translate` блокирует главный поток на
   `open_timeout=10` + `read_timeout=20` на каждую новую строку; строки окна сообщения, выборов,
   команд и подсказок переводятся по одной в цикле. При медленном/недоступном движке игра
   замирает до 30 с на строку.
   `hooks/rgss/ot_hook.rb:59-85 (66-67), 514-527 (523), 609-620, 640-662, 687-699, 712-727, 752-755`.
   Фикс: фоновый поток-очередь + кэш; немедленный возврат оригинала; таймаут 1-2 с; прогрев кэша
   пакетом до запуска; перерисовка окна по готовности.
2. **Синхронный HTTP в игровом цикле Ren'Py.** `ot_translate` блокирует interaction на
   `timeout=10` для каждой реплики, пункта меню и prompt.
   `hooks/renpy/ot_hook.rpy:622-649 (637), 651-675 (668), 832-856 (847), 874-885 (879/882), 903-914 (907/911)`.
   Фикс: фоновый поток-очередь + `renpy.restart_interaction()`/callback при готовности, короткий
   таймаут, не блокировать interaction.
3. **Ошибка движка превращается в «перевод» и залипает на сессию; retry/fallback нет.**
   Сервер на ошибке отвечает 200 с оригиналом (`server/index.js:2230-2234`). Хуки кэшируют
   оригинал как перевод: RGSS `hooks/rgss/ot_hook.rb:76`, Ren'Py `hooks/renpy/ot_hook.rpy:646-648`,
   MV `hooks/mv/ot_hook.js:853-854` (sync) и `1031-1032` (fetch: `(j && j.translated) || text` →
   `cache[text] = dst`, включая ответ с `error`). В движках нет ни повтора, ни резерва
   (`server/engines.js:176-182`; `server/index.js:699`).
   Фикс: 2-3 попытки с backoff на 429/5xx/таймаут; fallback google↔openai; в ответе флаг
   `retryable`; хуки не кэшируют ошибку (негативный кэш с TTL 5-10 с и повтор).
4. **MV: синхронный XHR в `Bitmap.prototype.drawText` без таймаута.** Каждый незнакомый текст,
   рисуемый напрямую (меню плагинов, значения настроек, название карты), блокирует кадр до ответа
   сервера; если движок «висит» до 20 с (google) / 60 с (openai), игра стоит.
   `hooks/mv/ot_hook.js:1587-1611 (1601), 840-858 (846-849)`.
   Фикс: `xhr.timeout` 800-1500 мс + негативный кэш; либо асинхронная предзагрузка при создании
   окна/сцены, синхронный путь — только для мгновенного кэш-хита.

### Важные
5. **Нет дедупликации одновременных одинаковых запросов на сервере.** `translateForGame`
   проверяет только кэш (`server/index.js:686-710`); одинаковый текст от `sweepWindows`/UI/реплики
   (MV) или от повторных/многопоточных вызовов RGSS/Ren'Py уходит в движок несколько раз.
   Фикс: `Map` in-flight `exe|from|to|text → Promise`, await существующего.
6. **`/models` на каждый запрос при пустой модели.** `chatCompletions` → `resolveModel` при
   каждом переводе (`server/engines.js:103-104, 82-93`): лишний HTTP-раунд на строку, в
   распараллеленном прогреве — N×/models.
   Фикс: кэш `model` по `url|apiKey`, сброс при смене конфига.
7. **Нет контекста перевода и глоссария в промпте LLM.** Промпт — только пара языков
   (`server/engines.js:131-140`); термины применяются пост-заменой (`server/index.js:696, 709`).
   Модель не знает терминов, контекста сцены и спикера; пост-замена по подстроке может портить
   текст (см. п. 12).
   Фикс: опциональные поля контекста (предыдущие N реплик, спикер), передача найденных терминов
   в system-промпт для openai; пост-замену оставить как страховку.
8. **Google batch: молчаливая обрезка и отсутствие ретраев.** `String(t).slice(0, 4000)`
   (`server/engines.js:69`); single не проверяет длину (`40-41`) — длинный текст даёт слишком
   длинный GET-URL; 429/5xx обрабатываются как обычная ошибка без backoff (`46, 74`).
   Фикс: отклонять/дробить строки >4000, резать пачку по суммарной длине URL (~7-8 КБ),
   экспоненциальный backoff на 429/5xx.
9. **Таймаут OpenAI 60 с блокирует синхронные хуки.** `server/engines.js:128`. При зависании
   локальной модели RGSS/Ren'Py (и синхронный путь MV) стоят до 60 с.
   Фикс: отдельная настройка таймаута (деф. 15-20 с), обрезка по времени на уровне моста.
10. **Длинные одиночные HTTP-запросы krkr/wolf/ue.** Строки переводятся последовательно
    (`for … await translateForGame`), ответ ждёт конца всей обработки; нет прогресса и
    ограничения времени (`server/index.js:1881-2017, 2019-2109, 2118-2199`).
    Фикс: worker-pool (как `warmStrings`), фоновая задача со статусом и прогрессом, батчи google.
11. **BatchRunner: opts протекают, items не чистятся, нет stop/clear.** `opts` меняется только
    переданными ключами (`server/batch.js:283-290`): после `{launch:false}` следующий вызов без
    `launch` тоже не запускает игры. `items` растут без ограничения (`295-310, 334-345`); маршрутов
    stop/clear нет (`server/index.js:1794-1815`).
    Фикс: дефолты на каждый enqueue, prune, `POST /api/batch/stop|clear`.
12. **Глоссарий: нет импорта/экспорта, нет границ слов, чтение диска на каждый перевод, нельзя
    удалить глобальный термин для игры.** `server/glossary.js:57-59, 100-111`;
    `server/index.js:696, 709, 2536-2585`.
    Фикс: импорт/экспорт (JSON/TSV), кэш с mtime, режим «слово целиком», tombstone.
13. **`/api/glossary/batch` может быть откачен flush-ем буфера.** `server/index.js:2569-2582`
    пишет файл напрямую, не трогая `b.items`; `trsBufFlush` → `putMany` (`775-789`,
    `server/trs.js:76-87`) перезапишет `dst` старым значением из `items`.
    Фикс: слить/очистить буфер перед мутацией или менять `dst` и в `b.items`.
14. **Счётчик сессии считает только промахи; AI-контекст читает несуществующее поле.**
    `server/index.js:708` (record только после движка), `server/session.js:40-47` отдаёт
    `calling`, а `server/index.js:2959` проверяет `sess.count` → блок «строк: N» в контексте
    помощника никогда не появляется.
    Фикс: записывать и кэш-хиты с `cached:true`; исправить поле на `calling`.
15. **`engines.*.enabled` игнорируется.** `server/engines.js:176-182` не проверяет флаг
    (`server/config.js:71, 76`); отключённый движок продолжает использоваться (проверка есть
    только в новой очереди varloc — `server/index.js:425-430`).
    Фикс: проверка `enabled` в диспетчере с понятной ошибкой/переходом на резерв.
16. **Определение языка по одной первой строке может закрепить неверный `fromLang`.**
    `server/index.js:2213-2224` (детект по одной строке), `server/langdetect.js:29-37`;
    `ensureGameLang` в batch перетирает даже явно заданный `record.fromLang`
    (`server/index.js:599-603`). Неверный `from` попадает в записи кэша, и живой перевод их потом
    не находит (проверка `hit.from === from`).
    Фикс: детект по выборке ≥N строк/символов, хранить источник (`auto`/`user`), не перетирать
    ручной выбор.

### Мелкие
17. `translateBatchForGame` (google-ветка) возвращает `{translated, cached}` без `engine`
    (`server/index.js:848`).
18. `withTimeout` при срабатывании даёт AbortError без понятного «timeout» (`server/engines.js:24-32`).
19. `/api/config` отдаёт `engines.openai.apiKey` в открытом виде (`server/index.js:971`) и
    принимает любой патч без валидации значений (`972-980`; `server/config.js:171-177`).
20. `resolveModel` берёт первую модель из `/models` — может оказаться не chat-моделью
    (`server/engines.js:90-92`).
21. Ключи `trsBuf`/`trsPinned` — по сырому exe (`server/index.js:716-717, 753`), а файл кэша —
    по нормализованному (`normExe`); при прямом запуске `process.execPath`
    (`hooks/mv/ot_hook.js:133-135`) может отличаться регистром/слешами от пути в библиотеке →
    два буфера на один файл и потеря/перезапись записей. `resolveFromLang` тоже сравнивает exe
    точным `===` (`server/index.js:610`).
22. `uiSeen` в MV не чистится после успеха — растёт по уникальным строкам за сессию
    (`hooks/mv/ot_hook.js:1451-1452, 1454-1467`).
23. RGSS `overlay_push` создаёт по потоку на каждую реплику (`hooks/rgss/ot_hook.rb:192-206`).
24. `glossary.set` не ограничивает длину термина/замены, принимает пустую замену
    (`server/index.js:2544-2550`).
25. `hooks/mv` живой путь не отфильтровывает уже русские реплики (`translate()` 826-835,
    обёртка `add` 1345-1354) — кириллица уходит в движок (в batch-экстракторах фильтр есть:
    `server/batch.js:35-36, 106, 159, 250`).
26. `BatchRunner.waitHello` опрашивает `fs.statSync` каждые 250 мс (`server/batch.js:354-362`) —
    синхронный вызов, но не в горячем пути.
27. `trs.get`/`glossary.get` читают диск синхронно на каждый запрос при отсутствии буфера
    (`server/index.js:770-771`, `server/glossary.js:57-59, 100-111`).

---

## 6. Покрытие тестами

Прогон на снимке: `node tests/engines.test.js`, `langdetect.test.js`, `trs-session.test.js`,
`glossary.test.js`, `trs-editor.test.js`, `trs-doc.test.js`, `api.test.js`, `batch.test.js`,
`ai.test.js`, `mv-message-refresh.test.js`, `collections.test.js` — все 11 завершились `ok`
(exit=0). Полный `node tests/run-all.js` не запускался (файлы правились параллельно другим
процессом).

| Тест | Что реально проверяет |
|---|---|
| `tests/engines.test.js` | `translateGoogle` (gtx-разбор, склейка сегментов, HTTP 429 → reject), `translateOpenAI` (модель, URL, `Authorization`, системный промпт с языками), `/models` при пустой модели, пустой ответ → reject, диспетчер `translate`, несуществующий движок, таймаут через abort (80 мс). |
| `tests/api.test.js` | `POST /api/game/translate` с mock-google: перевод, повтор = `cached:true`, файл кэша; `/api/session` start/calling/stop; `GET /api/engines/test`; `/api/launch`/библиотека (попутно). |
| `tests/glossary.test.js` | `GlossaryStore` set/get/remove/apply, per-game > global, длинный термин первым; API GET/POST/remove; авто-применение к переводу и к кэш-хиту; `/api/glossary/batch` + пустой `find` → 400. |
| `tests/trs-doc.test.js` | `/api/trs/import` (файл на диске), перевод из импортированного кэша без сети, `/api/trs/export`, битый файл → 400. |
| `tests/trs-editor.test.js` | `TrsCache.update`; `/api/trs/list` (поиск по src и по dst, 400 без exe); `/api/trs/set` (ok/ok:false/400); `/api/trs/clear` + повторный перевод; видимость правки через экспорт и мост. |
| `tests/trs-session.test.js` | `TrsCache` put/normalize/clear; `Session` record/calling/logTail/«после stop не пишем». |
| `tests/batch.test.js` | `normEngine`, `detectEngine` (mv/rgss/krkr/renpy/other), `extractMvStrings` (CJK, дедуп, кириллица, cap), `extractRenpyStrings` (`\n`, комментарии), `extractRgssStrings`; `BatchRunner` (порядок шагов, последовательность игр, launch+hello, таймаут hello, ошибка exe); HTTP `/api/batch/start|status` с mock-google и проверка файла кэша. |
| `tests/langdetect.test.js` | Юнит-детект ja/ko/ru/en/zh/null; интеграция: первая JA-строка при `fromLang=en` ставит `record.fromLang=ja`. |
| `tests/ai.test.js` | `engines.aiAsk` (промпт, история, порядок, тримминг), `/models`, `/api/ai/ask` с конфигом из `/api/config`, ошибка движка → `ok:false`; статические проверки UI-карточки. |
| `tests/mv-message-refresh.test.js` | VM-песочница `hooks/mv/ot_hook.js` с управляемым fetch: приход перевода в ожидании ввода / в середине печати / после закрытия окна (не открывается заново), `refreshMessageWindow` на MV/MZ-API. |
| `tests/collections.test.js` | Коллекции: CRUD/импорт/экспорт/analyze/apply (в т.ч. `trs` → merge в кэш). |
| `tests/export-text.test.js` | `POST /api/game/export-text` на фикстурах Ren'Py/MV/KrKr. |
| `tests/scn.test.js`, `tests/wolf-read.test.js`, `tests/xp3write.test.js`, `tests/ue-pak.test.js` | `scn.translateKsFile` (KAG3), перевод `.dat` Wolf, `mode='patch'` KrKr (интеграция `/api/krkr/translate`), `/api/ue/translate` с mock-google. |
| `tests/security.test.js` | `POST /api/game/translate` с чужим Origin → 403, с `chrome-extension://` → не 403. |
| `tests/nw-hook.test.js`, `tests/cheatmv.test.js`, `tests/mapper-devices.test.js`, `tests/cheatrgss.test.js`, `tests/locale.test.js` и др. | VM/статические проверки хуков (MV/NW/RGSS) по своим подсистемам; перевод в них только как сопутствующий маркер. |

Не покрыто тестами:
- `translateGoogleBatch` — ни одного теста (парсер ответа `translate_a/t`, обрезка 4000, ошибки).
- `translateVarName` и вся очередь `varloc` (`server/varloc.js`) — тестов нет.
- Сквозной перевод через `openai` в `translateForGame`/`/api/game/translate` (API-тесты
  используют mock только с `translate_a/single`); ветка `engOpenAI` в `translateBatchForGame`.
- Таймауты/ретраи/fallback/ошибки: тест таймаута есть только у `translateGoogle` на mock
  (`engines.test.js:81-92`), поведение при ошибке в `/api/game/translate` и в хуках — нет.
- `hooks/rgss/ot_hook.rb` и `hooks/renpy/ot_hook.rpy`: перехват перевода (patch-методы,
  `ot_translate`, `_ot_say`, меню, input) НЕ исполняется; в тестах только статические маркеры
  (cheatrgss, cheats, locale, mapper, overlay, parallax, ui-finish, uninstall, launch-hooks,
  renpy-vars). Синхронный/асинхронный характер вызовов не проверяется.
- Синхронные XHR/execFileSync MV-хука (`syncTranslate`, `commandTick`, `bridgePost`) —
  косвенно затрагиваются моками в `mapper-devices.test.js`/`cheatmv.test.js`, но отдельного
  теста на отсутствие блокировки и таймауты нет.
- `glossary` импорт/экспорт (функции отсутствуют), границы слов `apply`.
- `/api/glossary/batch` vs буфер `trsBuf`; `/api/trs/list` лимит 500; `/api/trs/set` для
  отсутствующей строки — покрыт (ok:false), а `update` с буфером — нет.
- `/api/krkr/translate` (кроме `mode='patch'` косвенно в `xp3write.test.js`) и
  `/api/wolf/translate` — сквозных тестов нет; `batch.pretranslate` для krkr/rgss — только
  через mock-deps (нет реального `scn.translateKrkrGame` в batch.test.js).

---

## Итог (краткое резюме)

- Провайдеры: google (single/batch) и openai-совместимый работают, но без retry, backoff,
  fallback и очереди; `enabled` не проверяется; при пустой модели `/models` вызывается на
  каждый запрос (`server/engines.js:103-104, 176-182`).
- Контекст перевода отсутствует; глоссарий применяется только пост-заменой `split/join`, в
  промпт не попадает; импорт/экспорт глоссария не реализован (`server/glossary.js:100-111`).
- Translation Memory: `{from,to,dst,t}` на точный исходный текст; один слот на текст; смена
  `toLang`/`from` делает записи невидимыми; живой путь буферизован (`trsBuf`), но мелкие кэши
  пишутся синхронно на каждую строку (`server/index.js:706`).
- Критичный блокер №1: RGSS-хук переводит синхронным `Net::HTTP` на главном потоке с
  таймаутами 10/20 с (`hooks/rgss/ot_hook.rb:59-85`) — игра замирает на каждой новой строке.
- Критичный блокер №2: Ren'Py-хук переводит синхронным `urlopen(timeout=10)` в interaction
  (`hooks/renpy/ot_hook.rpy:622-649, 847`) — реплики/меню/ввод блокируются.
- Критичный блокер №3: ошибка движка возвращает оригинал с HTTP 200 (`server/index.js:2230-2234`)
  и все три хука кэшируют его как перевод (`ot_hook.rb:76`, `ot_hook.rpy:646-648`,
  `ot_hook.js:853-854, 1031-1032`) — одна временная ошибка залипает на всю сессию.
- Критичный блокер №4: MV `syncTranslate` — синхронный XHR без таймаута в `Bitmap.drawText`
  (`hooks/mv/ot_hook.js:846-849, 1601`); при зависшем движке кадр стоит до 20/60 с.
- Нет in-flight дедупликации одинаковых запросов на сервере (`server/index.js:686-710`).
- Тестами покрыты движки (кроме batch и varloc), кэш/редактор/импорт trs, глоссарий, batch
  (mock), langdetect, AI-помощник, MV refresh; RGSS/Ren'Py хуки и синхронные пути MV — нет.
- Вне объёма: новый `server/varloc.js` и `/api/varloc*` (появились в 22:09, UNVERIFIED).
