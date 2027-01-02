# ARCHITECTURE — OpenTranslator 0.93 (аудит)

Состояние на входе в 0.93 (ветка `audit/0.93`, база 0.92). Описание соответствует коду, а не рекламным заявлениям.

## 1. Компоненты верхнего уровня

```mermaid
flowchart LR
  UI[public/*: браузер/Edge --app окно] -->|same-origin HTTP 127.0.0.1:37883| API[server/index.js: createApp]
  API --> SEC[server/security.js: токены, nonce/replay, rate limit, planId, журнал]
  API --> CFG[(data/: config.json, library.json, trs/, cheats/, snapshots, covers/, logs/)]
  API --> ENGINE[server/engines.js: Google / OpenAI-compatible / Ollama]
  API --> FM[server/fm.js + saveeditor/mapeditor + routes/*]
  API --> INS[server/gameinspector/* + cheatmv/cheatrgss/cheathist]
  HOOK[игровые хуки: hooks/mv, nw, rgss, renpy, unity, ue4ss] -->|HTTP 127.0.0.1 + X-OT-Hook/Ts/Nonce| API
  API -->|очередь команд/eval, файлы читов, бэкапы| GAME[папка игры / процесс игры]
  API -->|fetch/HTTP| PROVIDER[Google Translate / OpenAI-compatible]
```

- **Единый процесс Node.js**, без зависимостей; приложение и API в одном `http.createServer` (`server/index.js:1769`), слушает `127.0.0.1` (`:5663`). `createApp` (`:393`) собирает сервисы и принимает инъекции для тестов.
- **UI**: статические файлы `public/` (index.html, app.js, inspector.js, graph.js, i18n.js, style.css, inspector.css + модули 0.92: msglog.js, events.js, mapeditor.js, saveeditor.js, compat.js, fingerprint.js). Без сборки, без фреймворка, состояние в DOM/localStorage/профиле UI; окно — Edge/Chrome `--app` (`server/appwindow.js`).
- **Данные**: `data/` рядом с приложением (config.json с возможным API-ключом, library.json, trs/<sha1>.json, cheats/<sha1>.json, snapshots, msglog, covers, varloc, logs/events.jsonl, hook-secret). Не входит в git/релиз.

## 2. Обработка HTTP-запроса

1. URL парсится в `try` (невалидный URL → 400, `index.js:1777`).
2. Для `/api/*`: проверка Host (loopback) и Origin (свой / localhost того же порта / bridge-путь), `:1786-1810`.
3. Bridge-маршруты с `gameExe` требуют токен хука (`X-OT-Hook`); для хуков ≥0.90 — `X-OT-Ts`/`X-OT-Nonce` (строгий режим после `hello`). Старые хуки допускаются в режиме совместимости и видны в `/api/security/status`.
4. Rate limit (token-bucket по scope, `security.js`, правила в `index.js`), аудит-журнал событий.
5. До основного обработчика вызываются модульные маршруты `createRoutes(routeCtx)` (`server/routes/index.js:15`), затем длинная цепочка `if (p === ... && req.method === ...)` в `server/index.js` (~185 путей).
6. Тело запроса читается `readBody` (JSON с лимитом), ответы `sendJson` (заголовки безопасности, CSP для HTML — добавлено 0.92), статика с no-store/защитными заголовками.
7. Для опасных мутаций — `needConfirm` (`index.js:753`), местами `issuePlan`/`checkPlan` (`:767-775`); журналирование через `security.event`.

## 3. Подсистемы

### 3.1. Игровые движки и запуск

- `server/engine.js` — единый детектор (mv, mz, rgss, unity_mono, unity_il2cpp, renpy, nw, godot, wolf, krkr, ue, other).
- `server/launch.js` — `launchGame` (`:2602` экспорт), установка хуков/бэкапы/манифест, `uninstallTool` (`:1114`), запуск процессов/аргументов, RGSS через mkxp-z/лаунчер, Ren'Py/Unity/UE4SS/Godot/Wolf/KiriKiri-адаптеры.
- `server/engines.js` — HTTP-провайдеры перевода + AI; `server/sched.js` — `Scheduler` (`:119`): лимиты по ключу движка/игры, приоритеты, AbortSignal.
- Хуки: `hooks/mv/ot_hook.js` (аналог для MZ/NW.js), `hooks/rgss/ot_hook.rb` (Ruby-шим совместимости + перехват `Window_Base`), `hooks/renpy/ot_hook.rpy` (`config.replace_text` + очередь), Unity C# (BepInEx/MelonLoader), UE4SS Lua-мод. Устанавливаются в папку игры при запуске; откат — `uninstallTool`/`RemoveOpenTranslator.bat`.

### 3.2. Перевод

- `server/trs.js` — кэш переводов `<sha1(exe)>.json` с обратным индексом dst→src против дублей `[RU] [RU]`; 0.92 добавил fingerprint (v2, SHA-1) и инвалидацию (`fingerprint.js`, `routes/trs.js`).
- `server/glossary.js` — глобальный/игровой глоссарий, пост-обработка; `collections.js` — коллекции/словари; `autotr.js`/`batch.js` — фоновый/пакетный перевод; `engines.js` — Google/OpenAI/Ollama; `textharvest.js` — сбор текста из игры; `msglog.js` (0.92) — лог оригинал+перевод; `eventctx.js` — контекст событий; `langdetect.js`, `locale.js` — язык.
- Живой перевод хука: `/api/game/translate` (и krkr/wolf/ue) → `translateForGame`; запросы идут через планировщик; в рендере игры хуки должны работать асинхронно (см. GAME_RUNTIME_AUDIT.md).

### 3.3. MCenter / инспектор / данные

- `server/gameinspector/index.js:1028` — фабрика `createInspector`; `entity.js` — сущности (актёры, навыки, состояния, предметы, карты, события), `conditions.js`, `relationships.js`, `graph.js`, `why.js`, `preview.js`, `asset.js`, `mvdata.js`, `adapters/<engine>.js`.
- Live-доступ: `server/cheatmv.js` (MV/MZ: переменные, переключатели, self switches, предметы, актёры, eval-команды), `cheatrgss.js` (RGSS), `evalmv.js` (`EvalMvQueue`, `/api/mv/eval`), `cheathist.js` (снимки/история), `cheatpresets.js`, `cheats.js`, `varjson.js` (JSON-переменные), `varloc.js` (локализация имён), `server/index.js` маршруты `/api/cheat/*`, `/api/inspector/*`, `/api/mv/*`.
- 0.92-модули: `saveeditor.js` (сохранения MV/MZ/RGSS/Ren'Py/JSON), `mapeditor.js` (карты MV/MZ read/patch, live-acts; RGSS read-only), `events`/`msglog`/`compat`/`fingerprint`.

### 3.4. Файловый менеджер и архивы

- `server/fm.js` — чтение/запись/копирование/переименование/удаление/корзина/бэкапы/восстановление с SHA-256 и журналом (`fmjournal.js`); `xp3.js`/`xp3write.js`, `rpa.js`, `ue.js`/`uepakwrite.js`/`ueiostore.js`/`uelocres.js`, `godot*.js`, `wolf.js` — форматы архивов; `coverstore.js` — обложки файлами.

### 3.5. Безопасность

- `server/security.js`: `createSecurity` — token-bucket, nonce/ts кэш с ограничением, HMAC planId (`issuePlan`/`consumePlan`, :494-580), журнал событий (`logs/events.jsonl` + память), статистика.
- `server/index.js`: guard Host/Origin, выдача hook-токена (`sha256(secret+"\n"+normExe)`, секрет `data/hook-secret`), `needConfirm`/`checkPlan`, заголовки безопасности/CSP (0.92).
- `server/compat.js` — проверка совместимости и readiness; `server/config.js` — конфиг с API-ключами.

## 4. Границы доверия и потоки данных

- **UI/локальный пользователь**: same-origin запросы к 127.0.0.1; API без логина, защищён loopback + Host/Origin + подтверждениями/планами; см. SECURITY_AUDIT.md.
- **Игровой хук**: код внутри процесса игры; получает токен из `ot_hook_config.json`/env, шлёт текст/команды на bridge; считается менее доверенным, но имеет доступ к чтению/изменению состояния игры через команды.
- **Внешняя сеть**: только провайдеры перевода/AI (`engines.js`), запускаемые пользователем; никаких телеметрий/автообновлений нет (README/код).
- **Диск**: `data/` (состояние приложения), папки игр (хуки/бэкапы/карты/сохранения), временные файлы ОС; все изменения игры должны сопровождаться бэкапами/манифестом (проверяется в GAME_RUNTIME_AUDIT.md).

## 5. Известные архитектурные особенности/долг (вход 0.93)

- Монолиты `server/index.js` (5780 строк) и `public/app.js` (8410): подтверждения и обработка ошибок размазаны, planId применяется неравномерно.
- `server/routes/*` независимы, но контекст `routeCtx` собирается в `index.js`; общие хелперы валидации/планов отсутствуют.
- Дублирование confirm/planId и бэкапов между `index.js` и `routes/*`.
- Нет единой схемы валидации игровых ID/JSON; преобразования через `Number`/`Math.floor` встречаются в адаптерах (проверяется MCENTER_AUDIT.md).
- Тесты: 120 автономных suites, CI Windows Node 20/22; покрытие edge-case безопасности/снапшотов/шедулера требует проверки (QA_AUDIT.md/TEST_PLAN.md).
