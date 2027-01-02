# DATA_FLOW — OpenTranslator 0.93

Потоки данных по подсистемам (база 0.92, ветка `audit/0.93`).

## 1. Запуск игры и установка хуков

`UI /api/launch` → `server/index.js` (confirm/guard) → `server/launch.js:launchGame`:
1. `resolveLaunchTarget`/`detectEngineInfo` (`server/engine.js`) определяют движок и exe.
2. `installAllHooks` копирует hook-файлы в папку игры; перед изменением существующих файлов создаётся `.otbak`/копия; манифест `ot_hook_manifest.json` (версия, hash файлов, backups) пишется рядом.
3. RGSS1/2: `server/rgssscripts.js` читает `Data/Scripts.{rxdata,rvdata}`, делает `Scripts.ot.*` и `OtGame.ini` (оригинал не меняется); mkxp-z `mkxp.json` создаётся/обновляется при запуске.
4. `ot_hook_config.json` (токен, bridge URL, версия) + `OT_*` env; процесс игры запускается, `postLaunch` ждёт `hello/ready` (через bridge).
5. `uninstallTool` (`launch.js:1114`) читает манифест, восстанавливает `.otbak` с проверкой SHA-256/размера, удаляет свои файлы, возвращает оригинальный exe RGSS.
Данные: папка игры (хуки/бэкапы/манифест), `data/hooks`/`data/logs`, `data/cheats/<sha1>.json`.

## 2. Живой перевод

Игра → хук (перехват текста) → `POST /api/game/translate`:
- `server/index.js`: guard Origin/token → scope `bridge/translate` rate limit → `translateForGame` (`server/engines.js`, `trs.js`, `sched.js`, `glossary.js`, `langdetect.js`).
- Кэш `data/trs/<sha1(exe)>.json` (формат v2 с fp), при промахе — вызов провайдера (Google/OpenAI-compatible/Ollama), затем запись кэша и `msglog` (`data/msglog/<sha1>.jsonl`) для 0.92.
- Ответ `{translated, cached, engine, active}` → хук подставляет текст; локальный кэш/очередь хука; live-запросы приоритетнее autotr/batch (`sched.js`).
- Автоперевод: `/api/autotr/start` → `server/autotr.js` → `textharvest.js` собирает строки из БД/карт/событий/скриптов/меню → `translateBatchForGame`/провайдер → кэш. Пакетный перевод: `/api/batch/start` → `batch.js`.
- AI-помощник: `/api/ai/ask` → `server/engines.js:aiAsk` (OpenAI-compatible), тайм-аут 300 с (0.92).

## 3. MCenter / инспектор

UI `/api/inspector/*` → `server/gameinspector/index.js` (`createInspector`):
- `caps/list/entity/relations/graph/why/preview` читают модель из адаптера движка (`adapters/mv.js|rgss.js|renpy.js|nwjs.js`); для live-данных адаптер обращается к `/api/cheat/state`, командам хука (`cheatmv`/`cheatrgss`) и `evalmv` (JS-eval в MV/MZ). Результаты кэшируются в памяти адаптера.
- Изменения: `/api/cheat/act` → проверка `confirm`, `planId` (где реализовано), `savePreSnapshot`, запись `cheats/<sha1>.json` или очередь команд хука → `cheathist.add`; `/api/inspector/*` действия — через тот же cheat-слой/`var-json/apply`/`preset`.
- Снимки: `/api/cheat/snapshot` (создать) → `cheathist.saveSnap` (`data/snapshots`); `/api/cheat/snapshot/restore` → `restorePlan`/`restoreJobNew` → очередь `act` команд → проверка `verifyRestoreState`; частичный результат возвращается `ok:false, partial:true`.
- `cheat/state` собирает `variables/switches/selfSwitches/items/weapons/armors/gold` и т.д. через хуки; см. MCENTER_AUDIT.md о полноте.

## 4. Файловый менеджер / редакторы

`/api/fm/*` (`server/index.js` → `server/fm.js`):
- list/read/search/hash/archive* — чтение; write/copy/mkdir/rename/delete/restore-* — мутации с confirm/бэкапами (проверка в SECURITY_AUDIT.md); `fmjournal.js` — `data/fm-journal/*.jsonl`; backup-файлы рядом/в data; trash/restore.
- `/api/saves/*` (`routes/saves.js` → `server/saveeditor.js` + `lzstring.js`): список/чтение/запись/бэкапы/восстановление; форматы MV/MZ (`.rpgsave`/`.rmmzsave`, LZString base64/JSON), RGSS Marshal, Ren'Py zip, JSON; `confirm:true` + бэкап.
- `/api/maps/*` (`routes/mapeditor.js` → `server/mapeditor.js`): MV/MZ JSON карт (чтение/патч через dryRun/confirm/бэкап/атомарную запись), RGSS — только чтение/live-actions (`cheat/act map.*`).
- `/api/trs/fingerprint|invalidate` (`routes/trs.js`): чтение кэша, классификация записей, инвалидация с бэкапом + dryRun/confirm.

## 5. Совместимость и лог сообщений

- `/api/compat/readiness|check|preflight|matrix` (`server/compat.js`) — детерминированные проверки по файлам/маршрутам/движкам; `/api/harvest/preview` — сбор текста без перевода.
- `/api/msglog*` (`routes/msglog.js` → `server/msglog.js`) — чтение/статистика/контекст/очистка (confirm); запись идёт из `translateForGame` (0.92). `/api/events/code|context` (`routes/events.js` → `server/eventctx.js`) — код события с переводом и контекст (карты/переключатели/переменные).

## 6. Секреты и конфиги

- `data/config.json` (API-ключи провайдеров) читается `config.js`; GET `/api/config` возвращает конфиг (проверка, не утекают ли ключи/маскируются ли — см. SECURITY_AUDIT.md).
- `data/hook-secret` (32 случайных байта, 64 hex) → токены `sha256(secret+"\n"+normExe).slice(0,32)`; токен в `ot_hook_config.json` игры; заголовки `X-OT-Hook`, `X-OT-Ts`, `X-OT-Nonce`.
- `data/logs/events.jsonl` — события безопасности/ошибок (ротация 256 КБ по комментарию в hooks/README; проверить отсутствие секретов в логах).
