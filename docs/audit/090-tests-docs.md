# OpenTranslator 0.89 — аудит тестов и документации (готовность к 0.90)
> **Статус:** это снимок базового кода 0.89, сделанный до реализации 0.90. Находки
> ниже описывают состояние 0.89; что реализовано и что осталось — см.
> `docs/REPORT-090.md` и `docs/TODO-090.md`.


Дата: 01.01.2027. Ветка `dev-090`, HEAD `d5a0b7c` (= тег `v0.89`, расхождений нет). Node v24.19.0, Windows 11.
Прогон аудита: `node tests/run-all.js` — **98 passed, 0 failed**. Объём: 98 наборов `tests/*.test.js` (+ `run-all.js`), 24 688 строк, 4955 вызовов `assert.*`.
Код не изменялся; изменён только этот файл.

## 1. Инвентаризация 98 тестов

### 1.1 Области покрытия (10 групп, сумма 98)

| Группа | Наборов | Файлы | Что покрывает |
|---|---|---|---|
| A. Ядро, API, процесс релиза | 14 | api, config, library, security, server-life, appwindow, launch, launch-hooks, uninstall, check-release, verify-artifacts, trs-session, hook-token-087, version-consistency | Origin/Host-гвард, жизненный цикл и перезапуск сервера, токен хука X-OT-Hook, установка/удаление хуков, конфиг/библиотека, полнота пакета, согласованность версий |
| B. Перевод, текст, словари | 15 | engines, engines-fallback, batch, autotr-087, trs-doc, trs-editor, trsui, export-text, glossary, collections, langdetect, locale, varloc, ai, error-report | google/openai, fallback, BatchRunner, автоперевод, кэш trs и документы, глоссарий, коллекции, детект языка, локализация имён, AI-помощник, отчёт об ошибках |
| C. Читы MV/MZ, снимки, история | 12 | cheatmv, cheats, cheat-act-086, cheathist, cheatpresets, inspect-mv-087, mv-eval, mv-hook, mv-message-refresh, release-085, restore-086, fixes-088 | CheatStore/LockStore, статусы act, история/снимки/дифф/план восстановления, пресеты, inspectCode MV/MZ, eval-мост, хук, окно сообщений, self-switch в снимках |
| D. RGSS | 2 | cheatrgss, inspect-rgss-087 | генераторы Ruby-кода (snapshot/act), 6 act-действий инспектора, статика хука |
| E. Ren'Py / NW.js | 3 | renpy-vars, inspector-renpy-087, nw-hook | очередь переменных store и снимок, фильтр служебных, маршруты сущностей, инъектор NW.js |
| F. Инспектор и его безопасность | 9 | gameinspector-087, inspector-matrix-087, inspector-security-087, inspector-mcenter-087, inspector-ui-087, security-mod-087, audit-fixes-087, audit-fixes2-087, misc-086 | сущности/условия/связи/превью/активация, матрица §17, HTTP-безопасность инспектора, «Переменные» MCenter, контракт UI, импорт/экспорт снимков, hookAuth |
| G. Прочие движки | 17 | godot, godotwrite, godot-text, godot-launch, krkr-xp3, xp3write, scn, wolf, wolf-read, ue, ue-pak, ue4ss, ue-iostore, unity, unity-bepinex, unity-il2cpp, unity-il2cpp-live | читатели/писатели паков (pck/xp3/wolf/pak/iostore), швы, детект и установка хуков |
| H. UI-статика, i18n, шрифты, перф | 13 | finish, fonts, font-engines, font-settings, theme, themes, hotkeys, ui-finish, ui-polish, i18n, i18n-cmd-089, perf-087, perf-hooks-087 | грep по `public/*`, DICT/EXTRA/CMD_TABLE, темы, горячие клавиши, шрифты, лимиты и тайм-ауты хуков |
| I. FM, медиа, маппер, оверлей | 10 | backups, fm, covers, bgm, parallax, overlay, overlay-settings, mapper, mapper-devices, mapper-profiles-087 | файловый менеджер (list/read/write/restore/trash, traversal), бэкапы сейвов, обложки, BGM, фоны, оверлей, маппер |
| J. QA-регрессии 0.89 | 3 | fixes-089, qa2-089, qa3-089 | role=tab/aria, отмена restore, кнопки автоперевода/фона, refreshGamePickers, иконки и silent-загрузка инспектора, drawTextEx, varloc 600/2000/4 воркера, страницы событий, выбор карты/клетки |

Характер проверок: 75 из 98 наборов читают исходники (`public/`, `server/`, `hooks/`, `tools/`, `docs/`) — статический грep/регексы; 26 наборов — «жёсткий» грep (≥6 регекс-ассертов по исходникам), суммарно 500 регекс-ассертов. Остальное — юнит/HTTP на `createApp` с временными каталогами и моками движка (без сети и реальных игр).

### 1.2 Покрытие требований 0.90

| Требование | Статус | Тесты / примечание |
|---|---|---|
| Авторизация (X-OT-Hook, Origin/Host, hook-hello) | есть | hook-token-087 (33 упом.), security (4), inspector-security-087 (13), audit-fixes2-087, misc-086 |
| Устаревшие/отозванные токены | **нет** | только персистентность секрета (`data/hook-secret`) после перезапуска; ротации/отзыва и отклонения старого токена — нет |
| Параллельные операции | частично | release-085 (дедуп одновременных одинаковых запросов перевода, 1×`Promise.all`); конкурентных restore/apply/activate/run-event и двойного клика — нет |
| Устаревшие планы | **нет** | в коде нет planId/TTL: план строится заново в `/api/inspector/activate` и `/api/inspector/run-event`; тестов нет |
| Восстановление снимков | есть | restore-086 (41), cheathist (20), fixes-089 (отмена → `cancelled`), fixes-088 (self-switch), misc-086, release-085 |
| Повреждённые бэкапы | **нет** | fm.test: нет `.otbak` → 404, traversal, restore из `.otbak`/`.trash`; битого/пустого/частичного `.otbak` и повреждённого `data/backups/*` — нет; битый JSON частично (cheatmv locks, themes, autotr, mapper) |
| Очереди перевода | есть | batch (очередь, отмена/очистка), mv-eval (очередь eval), renpy-vars (очередь команд), autotr-087 (продолжение), trs-session |
| Дедупликация | есть (частично) | batch (extractMvStrings), krkr-xp3, gameinspector-087 (savePreset), release-085, perf-hooks-087 (overlayLast), fonts |
| Переключение игр | **нет** | смены выбранной игры и устаревших ответов UI после неё — прямого теста нет (изоляция «другой игры» есть в hook-token-087, mapper-profiles-087, glossary) |
| Персонажи | есть | inspect-mv-087, inspect-rgss-087, gameinspector-087, inspector-matrix-087, cheatmv |
| Навыки | есть | inspect-mv-087 (skill.learn/forget), inspect-rgss-087, inspector-matrix-087, gameinspector-087 |
| Состояния | есть | inspect-mv-087 (state.add/remove), inspect-rgss-087, cheatrgss, inspector-matrix-087 |
| Экипировка | есть | inspect-mv-087 (equip.set), inspect-rgss-087, inspector-matrix-087, gameinspector-087 |
| Карты | есть | gameinspector-087, inspector-matrix-087, qa3-089 (выбор/статическая загрузка), cheatmv (map.tp) |
| События | есть | gameinspector-087, inspector-matrix-087, qa3-089 (запуск страницы, выбор в клетке), cheatmv (eventStart) |
| Self-switch | есть | fixes-088 (снимок → дифф → `selfswitch.restore`), cheatmv, inspect-mv-087, gameinspector-087, inspector-matrix-087 |
| Условия страниц | есть | gameinspector-087 (conditions), inspector-matrix-087, qa3-089 (правка условий), audit-fixes2-087 |
| JSON | частично | битый JSON: cheatmv (locks, doc.apply), themes, autotr, mapper; общего теста «некорректное тело POST → 400» по всем маршрутам нет |
| Граф связей | есть (данные) | gameinspector-087 (relations), inspector-matrix-087, inspector-security-087, inspector-renpy-087; визуализации в UI нет (только список рёбер) |
| Импорт пресетов | есть | cheatpresets (importDoc, `/api/cheat/presets/import`, мусор → отказ, новые id), security-mod-087 |

## 2. Что ломается при добавлении новых версий и документов

### 2.1 `tests/version-consistency.test.js` — зашитые константы и списки

- `package.json`: `version === '0.89'`.
- `README.md`: `Version **0.89**`; отрицания `Version **0.88**`, `Version **0.86**`; ссылки `[Русская версия](README.ru.md)`, `[CHANGELOG.md](CHANGELOG.md)`. `README.ru.md`: `Версия **0.89**`, отрицания 0.88/0.86, ссылки `[English version](README.md)`, `[CHANGELOG.ru.md](CHANGELOG.ru.md)`.
- `CHANGELOG.md`: обязательны заголовки `## 0.89`, `## 0.88`, `## 0.87`, `## 0.86`, `## 0.85`, `## 0.2.0` (точное `^## X$`), ссылка на ru-версию. Раздел 0.89: без кириллицы + `/port/i` + `/restart/i` + `/heartbeat|throttl/i`. 0.88: `/think/i`, `/self switch/i`, `/Ren'Py log/i`. 0.87: `/inspector/i`, `X-OT-Hook`, `/autotr|automatic background translation/i`. 0.86: `/Snapshot restore/i`, `/hook\/hello/i`. 0.85: `/Variable name localization/i`, `/Snapshot vs current game state diff/i`.
- `CHANGELOG.ru.md`: те же заголовки + `[English version](CHANGELOG.md)`; 0.89 — кириллица + `[Пп]орт` + `[Пп]ерезапус`; 0.88 — `self switch`; 0.87 — `Инспектор` + `X-OT-Hook`; 0.86 — «Восстановление снимка»; 0.85 — «Локализация названий переменных».
- `HOOK_BUILD_VERSION = '0.85'`: `hooks/unity/Plugin.cs` (`"OpenTranslator Hook", "0.85"`) и `hooks/unity/il2cpp/OtHook.cs` (MelonInfo).
- Список существования (19 путей): AUDIT-085, CHEATS-085, REPORT-085, ARCHITECTURE, RUNTIME, AUDIT-086, REPORT-086, TEST-REPORT-086, SECURITY-REPORT-086, COMPATIBILITY-086, TODO-087, AUDIT-087, REPORT-087, TEST-REPORT-087, SECURITY-REPORT-087, COMPATIBILITY-087, TODO-088, TEST-REPORT-088, TEST-REPORT-089.

Последствия для 0.90: бамп `package.json`, README и CHANGELOG валит тест сразу. Новый раздел `## 0.90` тест **не требует**: сплиты идут по `## 0.89`/`## 0.88`, поэтому забытый раздел 0.90 или отсутствие AUDIT-090/REPORT-090/TODO-090 останутся зелёными. Отрицания проверяют только 0.88/0.86 — «Version **0.87**» в README пройдёт незамеченным. Если в 0.90 пересобрать Unity-хуки и поднять их версию — тест упадёт (константу менять осознанно).

### 2.2 `tools/check-release.js`

- `REQUIRED_FILES` (14): package.json, server/index.js, public/index.html, public/app.js, `Start OpenTranslator.bat`, hooks/mv/ot_hook.js, hooks/rgss/ot_hook.rb, hooks/renpy/ot_hook.rpy, hooks/nw/ot_hook.js, runtime/rgss-launcher/ot_rgss_launcher.exe, hooks/unity/bepinex/winhttp.dll, hooks/unity/bepinex/winhttp_x86.dll, hooks/unity/melonloader/winhttp.dll, hooks/ue/ue4ss/dwmapi.dll.
- `REQUIRED_DIRS` (3): `runtime/mkxp-z/`, `hooks/unity/melonloader/Mods/`, `hooks/ue/ue4ss/ue4ss/`.
- `FORBIDDEN` (13 регексов): `.git/`, `data/config.json`, `data/trs/`, `data/cheats/`, `data/varloc/`, `data/backups/`, `.env`, `*.otbak`, `*.log`, `node_modules/`, `hooks/unity/refs/`, `runtime/mkxp-z/mkxp.json`, `data/hook-secret`. Плюс `dataRule`: в `data/` допустимы только `data/fonts/*` и `data/library.json`.
- Версия: `manifest.json` (приоритет) или `package.json` сверяется с `--ver=`; zip читается без распаковки (stored/deflate, ZIP64 частично, иной метод сжатия → ошибка).
- Не проверяет: наличие в пакете docs (AUDIT/REPORT/TODO-090, README, CHANGELOG), содержимое `data/library.json` (allowlist независимо от контента — вопреки комментарию «пустая библиотека ([] — стартовое состояние)»), наличие `tests/`, `.github/`, имя архива `OpenTranslator-<ver>.zip`.
- Новые каталоги данных (`data/themes/`, `data/autotr/`, `data/collections/`, `data/glossary/`, `data/error-reports/`) отдельной правки FORBIDDEN не требуют — их отсекает общий `dataRule`.
- Проверено на 0.89: `node tools/check-release.js .../OpenTranslator-0.89.zip --ver=0.89` → 1448 файлов, «ИТОГ: пакет полный».

### 2.3 `tests/check-release.test.js`

Фикстура в temp с `version: '0.86'`, прогон `--ver=0.86`, затем `--ver=0.87` (ожидается exit 1). Свой список из 17 файлов дублирует `REQUIRED_FILES` (+ `runtime/mkxp-z/Game.x86_64.exe`, `Mods/OtHook.dll`, `ue4ss/UE4SS.dll`): изменение `REQUIRED_FILES`/`REQUIRED_DIRS` без правки фикстуры → FAIL. Зашиты тексты сообщений «ИТОГ: пакет полный», «ОТСУТСТВУЕТ», шаблон `version=0.86`. К текущей версии релиза тест не привязан (0.90 в нём отсутствует).

### 2.4 `tests/i18n.test.js`

- DICT парсится как `var DICT = {...};` в одну строку (`/var DICT = (\{[^\n]*\});/` → `JSON.parse`): любое переформатирование (перенос строки, экранирование) ломает тест.
- EXTRA — регекс с якорем `var EXTRA = ({...});\r?\n\s*Object\.keys\(EXTRA)`: перестановка кода ломает.
- Пороги: `DICT[lang]` ≥ 450 ключей для en/ja/zh/hi (сейчас 773); en-значений с латиницей > 300.
- Паритет: все ключи `en` (DICT ∪ EXTRA, сейчас 1446) обязаны быть в ja/zh/hi и без кириллицы в значениях; 4 контрольных ключа («Перезапустить сервер», «Записей нет.», «Точное совпадение не найдено…», «▸ Добавляемая игра:») во всех четырёх языках.
- Прочее: `id: '<lang>'` в LANGS, `validLang(saved || 'en')`, `id="langSelect"` и 5 `<option>`, порядок скриптов i18n.js → app.js, `new MutationObserver`, `WeakMap`, `ot.lang`, `sel.title = t('Язык интерфейса')`.
- Факт: DICT 773×4; EXTRA en 713 / ja 712 / zh 712 / hi 712 / ru 44; `CMD_TABLE` = 308 строк × 5 колонок.

### 2.5 Хрупкие тесты со статическим грep по исходникам (26 наборов, 500 регекс-ассертов)

| Тест | Регекс-ассертов | Объект | Примеры зашитых строк/констант |
|---|---|---|---|
| perf-hooks-087 | 81 | hooks/mv, rgss, renpy, nw | `timeout:\s*3000` и отсутствие `timeout:\s*20000`, цикл `6000–8000 мс`, `AbortController`, один воркер оверлея, строки-маркеры `between(start,end)` |
| inspector-mcenter-087 | 67 | public/app.js, i18n.js, inspector.js, inspector.css | `id="ccVarType"`, `data-cc="var-type"`, `case 'var-type': S.varType =`, `function ccVarTypeName(`, `return 'str'/'num'` |
| version-consistency | 39 | README, CHANGELOG, docs, hooks | см. 2.1 |
| inspector-ui-087 | 37 | public/app.js, index.html, inspector.js/css | `window.OTInspector`, маршруты `/api/inspector/*`, id и классы |
| qa3-089 | 37 | server/index.js, cheatmv.js, public/app.js, inspector.js, i18n.js | `VAR_AUTO_PER_REQ`=600, `VAR_AUTO_MAX_INFLIGHT`=2000, `/api/varloc/batch` 3000, `varlocDrain` 4 воркера, `pages[pageIdx]`, `нет страницы`, `ccEnsureMapView`, `ccCellPick`, `ev-start-page` |
| fixes-089 | 19 | public/app.js, index.html, server/index.js | `role="tablist"/role="tab" aria-controls="tab-`, `hist-cancel`, отсутствие `alwaysSpeedUp`, `btnAutoTrStart`→`/api/autotr/start`, `btnBgDelete`→`/api/backgrounds/remove`, `__dupCancel`, `#trState` |
| mapper / mapper-devices / mapper-profiles-087 | 19 / 9 / 8 | hooks/mv, rgss, renpy, public, server/launch.js | текстовые маркеры хуков, env-флаги, имена функций |
| i18n-cmd-089 | 17 | public/i18n.js, app.js, inspector.js, server/launch.js, index.js, renpyvars | наличие `CMD_TABLE` (5 языков/строка), `ccCmdTxt`, `I18N.cmd`, `decodeCommand`, `runtimeBridgePort`, `setBridgePort`, `rgssRtpPaths`, `INTERNAL_VARS` |
| qa2-089 | 14 | public/app.js, inspector.js, hooks/mv/ot_hook.js | `refreshGamePickers`, `fillBgmGames`, `applyCardAssets` в `renderList`, `silentBusy`, `wrapDrawTextEx` |
| cheat-act-086, misc-086, ui-polish, themes, ui-finish, cheatrgss, hook-token-087 | 12–14 | public/*, hooks/* | id, имена функций, строки сообщений, пути API |
| covers, server-life, theme, hotkeys, appwindow, cheats, fonts, i18n | 6–10 | public/*, hooks/*, server/* | то же (в т.ч. `uiIdleMs ≥ 90 с`, `no-cors`-проба, порядок скриптов) |

Итог: любой рефакторинг имён/строк в `public/app.js`, `public/inspector.js`, `server/index.js`, `hooks/*` ломает соответствующий грep-тест (ожидаемые падения при правках 0.90: qa3-089, qa2-089, fixes-089, inspector-mcenter-087, inspector-ui-087, perf-hooks-087).

## 3. Состояние документации

### 3.1 Матрица документов

| Документ | 0.85 | 0.86 | 0.87 | 0.88 | 0.89 | 0.90 |
|---|---|---|---|---|---|---|
| AUDIT-0xx | AUDIT-085 | AUDIT-086 | AUDIT-087 + AUDIT-FIXES-087 | — | — | — |
| REPORT-0xx | REPORT-085 | REPORT-086 | REPORT-087 | — | — | — |
| TEST-REPORT-0xx | — (CHEATS-085) | 086 | 087 | 088 | 089 | — |
| SECURITY-REPORT-0xx | — | 086 | 087 | — | — | — |
| COMPATIBILITY-0xx | — | 086 | 087 | — | — | — |
| TODO-0xx | — | TODO-087 | TODO-087 | TODO-088 | — | — |

Также: `docs/ARCHITECTURE.md`, `docs/RUNTIME.md` (версионно-нейтральные), `docs/CHEATS-085.md`. Теговые наборы: v0.87=93, v0.88=94, v0.89=98 (совпадает с TEST-REPORT-089 §2).

### 3.2 `docs/audit/`

10 файлов: шесть 087-* (core-security, inspector-design, mv, rgss-renpy-nw, translator-perf, ui) и четыре тематических без версии в шапке (cheats.md, engines.md, security-fm.md, translation.md; срез 0.86, дата 31.12.2026 указана в engines.md/translation.md). Для 0.88 и 0.89 — ни одного файла. В рабочем дереве параллельно готовятся untracked `docs/audit/090-*.md` (translation, ui, inspector, security, fm) — вне этого аудита.

### 3.3 Актуальность утверждений (выборочно)

- README.md / README.ru.md: версия 0.89 ✓; число тестов не заявлено (расхождения нет); таблица движков соответствует живым прогонам 0.89 (MV/MZ ✓, VX Ace ✓, XP/VX — «вживую не проверялись» ✓, Ren'Py — редактор переменных ✓, NW.js ✓, Unity Mono «10 из 20» — унаследованная цифра без подтверждения в 0.88/0.89, Godot/KrKr/Wolf/Unreal — «экспериментально» ✓); «без npm-зависимостей» ✓; формат архива `OpenTranslator-<version>.zip` ✓.
- CHANGELOG.md / CHANGELOG.ru.md: раздел 0.89 есть в обоих, EN без кириллицы ✓; перечень 0.89 совпадает с TEST-REPORT-089 (раунды 1–4) и с кодом (drawTextEx, скан plugins/js, RTP, setBridgePort, CMD_TABLE, INTERNAL_VARS, отмена restore, 600/2000/4 воркера). Расхождений с кодом в разделе 0.89 не найдено; RU-раздел разбит подзаголовками, EN — плоским списком (асимметрия оформления).
- docs/ARCHITECTURE.md (31 строка): карта модулей неполная — 12 строк на 48 файлов `server/*.js`; не указаны batch, collections, themes, covers, bgm, background, mapper, overlay, fonts, fm, langdetect, locale, renpyvars, evalmv, session, appwindow, launcher, rpa, scn, xp3/xp3write, wolf, ue/ueiostore/uelocres/uepakwrite, ue4ss, godot*, unity*, `gameinspector/adapters`. Утверждение об `asset.js` (шифрованные `.rpgmvp`/`.png_`) коду соответствует (есть `decrypt`).
- docs/RUNTIME.md: соответствует `tools/check-release.js` (mkxp.json и `hooks/unity/refs/` запрещены) ✓.
- docs/TEST-REPORT-089.md: §2 (94→98) ✓; «308 шаблонов» ✓ (CMD_TABLE = 308×5); **§4 «Тесты из распакованного пакета: 94 passed»** — устаревшая цифра первой итерации 0.89, противоречит §11.6/§12 (98) и тегу v0.89; §8 «1445 файлов, 42.3 МиБ» против §12 «1448 файлов» — разные итерации без пометки.
- docs/TODO-088.md: состояние зафиксировано только «на выпуск 0.88»; сверки состава задач на 0.89 нет — матрица 0.89 (раздел 4) ранее нигде не публиковалась.
- Счётчики i18n в доках: TEST-REPORT-089 §9.3 «~750 переводов» (≈192 ключа × 4) согласуется с EXTRA; сами числа DICT/EXTRA нигде не опубликованы.

## 4. Матрица TODO-088 (T-01…T-16): статус в 0.89

| T | Тема | Статус 0.89 | Код / тесты | Осталось |
|---|---|---|---|---|
| T-01 | Асинхронные очереди перевода в хуках | открыто | хуки синхронные: MV `execFileSync` 3000 мс (perf-hooks-087), RGSS `Net::HTTP`, Ren'Py sync; в CHANGELOG 0.89 работ нет | воркер очереди в 4 хуках, async-кэш trs |
| T-02 | XP/VX — живые прогоны | открыто | README: «XP и VX вживую не проверялись»; живые прогоны 0.89 — MV, MZ, VX Ace, Ren'Py, NW.js | XP/VX-игры |
| T-03 | Rate-limit и жёсткий токен моста | открыто | `rateLimit`/`bucket` в `server/index.js` — 0 вхождений; `hookAuth`: `return !hookVerified.has(e)` (без заголовка до верификации можно) | token-bucket на `/api/game/commands*`, `/api/overlay/*`, `/api/inspector/*`; жёсткий X-OT-Hook |
| T-04 | Серверный `confirm` для legacy-путей | открыто | `confirm` только в inspector-ветках (index.js:4004, 4022); `/api/cheat/snapshot/restore`, `/api/cheat/presets/apply`, `/api/cheats/apply` — без confirm | confirm + флаг совместимости |
| T-05 | UI-гонки 0.86-бэклога | выполнено | CHANGELOG 0.88: устаревшие ответы не перетирают FM/коллекции/историю/пресеты, dropAddFiles, dupModal, громкость BGM; `clip.exe` в коде нет (navigator.clipboard), `mirror()` отсутствует | — |
| T-06 | Остатки аудита кода | частично | сделано: сброс `rvPending`/`rvLogLines` при смене игры (app.js:3106), ключ renpyvars через `norm()`, `mvEvalRun` проверяет `r.error` до id; не сделано: `overlay.html` без `res.ok` (0 вхождений), godottext `marshVariant` без PackedStringArray/NodePath/Signal, wolf NO_KEY только флагом-комментарием | типы Variant, Shift-JIS `.dat`, archiveList/archiveRead целиком, тайм-аут захвата экрана, overlayGeoCache |
| T-07 | Расширение инспектора | частично | сделано: шифрованные ассеты (asset.js `decrypt`), история изменений в карточке (inspector.js:1374); нет ленивых children (маршрута нет, 10 маршрутов `/api/inspector/*`), нет визуального графа (nodes/edges — список, svg 0), нет симуляции маршрута движения и «последнего изменения» | граф, lazy-children, симуляция |
| T-08 | Пресеты из инспектора: правка/предпросмотр | открыто | в inspector.js только `savePreset` → `/api/inspector/preset` | редактирование и обратное открытие |
| T-09 | Объекты/массивы в переменных | открыто | cheatmv `case 'var.set'`: `gv.setValue(id, v)` без проверки структуры | безопасный JSON-редактор |
| T-10 | DataEdit write / MapEx для RGSS | открыто | cheatrgss: `unsupported` (осознанно) | — |
| T-11 | Self-switch в снимках | выполнено | fixes-088 (снимок → дифф → `selfswitch.restore`), cheatmv, CHANGELOG 0.88 | — |
| T-12 | «Почему заблокировано» по карте (P3) | открыто | в public/app.js режима нет | — |
| T-13 | Unity: троттлинг SweepTexts, `.otbak` | частично | `.otbak` обновляется (launch.js:41–45, 319–323); `OtHookCore.cs` SweepTexts без лимита/бюджета на тик (0 вхождений) | троттлинг SweepTexts |
| T-14 | XP3/RPA/UE-пак | частично | xp3.js помечает `encrypted` (flags & 0x80000000) без дешифра; `mergePatchXp3` в коде отсутствует; rpa.js без RPA-3.2; uepakwrite: flags только с v3 | RPA-3.2, v2-удалённые записи |
| T-15 | RGSS: `turns=0`, `profile` | частично (по решению) | `profile` → `desc` (cheatrgss.js:630–632, экспорт `'profile'`); `turns=0` по-прежнему ошибка (`_has_turns && _turns <= 0`), закреплено тестом | — |
| T-16 | `installAllHooks`: охват установки | частично | launch.js: mv, renpy, nw, rgss, krkr, unity, il2cpp, wolf (CHANGELOG 0.88); UE4SS — только обычный запуск (`ue4ssArgs`, launch.js:792) | UE-оверлей в batch |

## 5. Процесс релиза и что нужно для 0.90

Есть сейчас: `tools/check-release.js` (папка|zip, `--ver=`, `--root=`, exit 0/1/2) — единственный релизный инструмент; упаковщика zip в репозитории нет (`tools/` — 13 скриптов, архиватора нет; рядом с репозиторием в каталоге релиза лежит только `OpenTranslator-0.89.zip` и `.sha256`); CI `.github/workflows/ci.yml` — `node tests/run-all.js` на windows-latest, Node 20 и 22, без check-release.

Чек-лист 0.90 (код и теги не публиковать):
1. `package.json` → `"version": "0.90"`; `README.md` → `Version **0.90**`, `README.ru.md` → `Версия **0.90**`, старые маркеры убрать.
2. `CHANGELOG.md` — раздел `## 0.90` первым, EN, без кириллицы; `CHANGELOG.ru.md` — `## 0.90` (RU).
3. Документы: `docs/AUDIT-090.md`, `docs/REPORT-090.md`, `docs/TEST-REPORT-090.md`, `docs/SECURITY-REPORT-090.md`, `docs/COMPATIBILITY-090.md`, `docs/TODO-090.md` (по итогам 0.89/0.90), при необходимости `docs/audit/090-*.md`.
4. `tests/version-consistency.test.js`: константы 0.89→0.90, проверки содержания раздела 0.90, добавить новые доки в список существования (иначе не проверяются).
5. Тесты: закрыть непокрытые области из 1.2 (отзыв/ротация токена, конкурентные операции, устаревшие планы, повреждённые бэкапы, переключение игр); обновить TEST-REPORT-090 фактическим числом (98 + N); при новых UI-строках — паритет DICT/EXTRA, при новых командах — CMD_TABLE.
6. Сборка: `OpenTranslator-0.90.zip` (без `data/`, `.git`, `.otbak`, `.log`, `node_modules`, `hooks/unity/refs`, `runtime/mkxp-z/mkxp.json`), `node tools/check-release.js <zip> --ver=0.90` → «ИТОГ: пакет полный», рядом `.sha256`.
7. Прогон `node tests/run-all.js` в репозитории и из распакованного пакета; при изменении REQUIRED_FILES/DIRS — синхронизировать фикстуру `tests/check-release.test.js`.
8. Теги и публикацию (v0.90, Releases) не выполнять.

Риски релиза: (1) version-consistency падает на первом же бампе — правится вместе с доками; (2) check-release не проверяет наличие доков/README/CHANGELOG в архиве — их пропуск не будет замечен; (3) число тестов нигде не зашито в коде — сверять только прогоном; (4) 26 грep-наборов (500 регекс-ассертов) сломаются при рефакторинге строк в `public/*`, `server/index.js`, `hooks/*`.
