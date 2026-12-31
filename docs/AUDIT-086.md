# OpenTranslator 0.86 — аудит исходного состояния (0.85) и найденные проблемы

Дата аудита: 31.12.2026. Репозиторий: `OpenTranslator`,
ветка `main`, коммит `1f7336e` (рабочая директория чистая), Node.js v24.19.0.
Работа велась в ветке `release/0.86`.

Документ фиксирует **что было найдено до изменений**, что сделано и чем это
проверено. Статусы: DONE — исправлено и проверено тестом; PARTIAL — исправлено
частично; OPEN — не исправлялось (вынесено в `TODO-087.md`).

---

## 1. Карта проекта (по факту кода)

```
server/                 Node.js без npm-зависимостей (stdlib)
  index.js              3931 строка: createApp() — HTTP-сервер, все /api-маршруты
  config.js             Config: data/config.json, DEFAULTS, mergePatch
  library.js            Library: data/library.json (записи игр)
  launch.js             установка хуков, backupSaves, запуск игры, env OT_*
  cheats.js             каталог встроенных пресетов + CheatStore (data/cheats/<sha1>.json)
  cheatmv.js            MCenter MV/MZ: snapshotCode/actCode (JS-код), LiveRegistry, LockStore
  cheatrgss.js          MCenter RGSS (XP/VX/VX Ace): snapshotCode/actCode (Ruby-код)
  evalmv.js             EvalMvQueue: очередь команд хуку (POST /api/mv/eval -> GET /api/game/commands)
  renpyvars.js          Ren'Py: простые переменные store (int/float/str/bool)
  varloc.js             локализация названий (офлайн-словарь + машинный перевод)
  cheathist.js          история действий и снимки состояния читов
  cheatpresets.js       пользовательские пресеты читов (data/cheats/presets.json)
  fm.js                 файловый менеджер (песочница — папка игры)
  overlay.js            оверлей-плашка: последняя строка, видимость, геометрия окна
  mapper.js             маппер клавиш/геймпада + conflicts()
  engines.js            движки перевода google / openai-совместимый
  batch.js              BatchRunner: пакетный перевод/прогрев кэша
  trs.js                кэш переводов data/trs/<sha1(exe)>.json
  glossary.js, collections.js, themes.js, background.js, bgm.js, covers.js, fonts.js,
  scn.js/xp3.js/xp3write.js (KiriKiri), wolf.js, godot*.js, ue*.js, unity*.js
  appwindow.js          окно Edge/Chrome --app
public/
  index.html            одностраничный UI (5 вкладок: library/translate/tools/settings/main)
  app.js                ~6900 строк: вся логика UI, включая панель читов (MCenter)
  i18n.js               DICT + EXTRA (en/ja/zh/hi; ru — исходные строки)
  overlay.html          окно-плашка
hooks/
  mv/ot_hook.js         MV/MZ: перевод диалогов/меню, очереди команд, маппер
  rgss/ot_hook.rb       RGSS (mkxp-z): eval-очередь Ruby, перевод, маппер
  renpy/ot_hook.rpy     Ren'Py: say-хук, очередь команд, снапшоты переменных
  nw/ot_hook.js         NW.js/HTML: DOM-шов
  unity/, ue/, godot/, wolf/, krkr/  — остальные движки
tests/                  73 набора (*.test.js) + run-all.js (каждый — отдельный процесс)
tools/                  сборка хуков, verify-artifacts, overlay-topmost.ps1 и др.
docs/                   AUDIT-085, CHEATS-085, REPORT-085, ARCHITECTURE, RUNTIME, audit/*
```

Точка входа — `server/index.js` (`node server/index.js`, `--port=N`, `--no-browser`),
`createApp(opts)` отделён от main, чтобы тесты поднимали сервер на случайном порту
с временными каталогами данных.

## 2. Проверка исходного состояния

| Что | Как проверено | Результат |
|---|---|---|
| Версия | `package.json`, README.md, README.ru.md, CHANGELOG*.md | на момент аудита **0.85** везде согласована (расхождение 0.2.0 из ранних отчётов уже устранено в 0.85) |
| Git | `git status --porcelain` | чисто, пользовательских незакоммиченных правок нет |
| Тесты | `node tests/run-all.js` (31.12.2026, Node v24.19.0) | **73 набора, 73 passed, 0 failed**, exit code 0 |
| Node | `node -v` | v24.19.0 (package.json: `>=18`) |
| Зависимости | `package.json` | отсутствуют (только stdlib) |
| Runtime | `runtime/mkxp-z` (48 МБ), `runtime/rgss-launcher` | на диске есть; в git не хранятся (`.gitignore`, см. `docs/RUNTIME.md`) |
| README | сверка каждого пункта с кодом | описание возможностей соответствует коду (см. §4) |
| Заглушки | `grep TODO/FIXME/XXX/заглушк` по `server/`, `public/` | незавершённых TODO/FIXME в коде нет; старые «фиктивные» контролы (FontSize MV, AlwaysSpeedUp, Unlock Equip/Choice) удалены ещё в 0.85 |
| Мёртвые элементы UI | скан `$('#id')` из app.js против `id=` в index.html/app.js/overlay.html | **1 кнопка без обработчика** (`#sideSession`) и 2 статичных поля шапки (`#sideGame`, `#sideState`) — см. A-12 |

## 3. Найденные проблемы

### A-01 [Критично] Восстановление снимка молча обрезалось на 1200 командах
- **Где:** `server/cheathist.js` (`restorePlan`: `return plan.slice(0, MAX_RESTORE)`, `MAX_RESTORE = 1200`),
  `server/index.js` (`POST /api/cheat/snapshot/restore`), `public/app.js` (`ccHistRestore`).
- **Суть:** снимок игры с >1200 значениями (типично для больших MV/MZ-игр: 4000 переменных +
  4000 переключателей + предметы) восстанавливался частично; API возвращал
  `ok:true, applied:1200, total:1200` (total тоже обрезался), UI писал
  «Восстановлено команд: 1200 / 1200». Ни предупреждения, ни проверки результата.
- **Риск:** пользователь считает состояние восстановленным, часть переменных остаётся
  изменённой — скрытая потеря данных игрового состояния.
- **Исправление:** план возвращается целиком (жёсткий потолок `RESTORE_HARD_LIMIT = 20000` с
  явной ошибкой, а не обрезкой); `restorePlanInfo()` считает количество и типы; `dryRun:true`
  показывает план до выполнения; исполнение пачками `RESTORE_CHUNK = 80`; фоновое задание с
  прогрессом (`restore/status`, `restore/cancel`); после восстановления состояние игры
  перечитывается и сравнивается со снимком (`verify`), частичный результат помечается
  `ok:false, partial:true`.
- **Проверка:** `tests/restore-086.test.js` (юнит >1200 команд, dryRun, синхронное
  восстановление + verify, частичное восстановление с расхождением, async-задание с
  прогрессом, отмена, пустой снимок, история), `tests/cheathist.test.js` (регресс 0.85).
- **Статус:** DONE.

### A-02 [Высоко] Очередь eval вытесняла результаты пачки восстановления
- **Где:** `server/evalmv.js` (`DEFAULTS.maxResults = 50`), `server/index.js`
  (`applyActPlan` ставит 80 команд, `waitEvalResult`).
- **Суть:** `RESTORE_CHUNK = 80 > maxResults = 50`: пока хук отвечает на 80 команд, первые
  30 результатов вытеснялись из `results`. `getResult(id)` возвращал `null`, а
  `waitEvalResult` трактовал `null` как «ещё ждём» и ждал 20 с, затем писал
  `таймаут: хук игры не ответил`. Итог: ложные ошибки и `applied` меньше реального.
- **Исправление:** `maxResults = 200`; `getResult() === null` (id неизвестен) — немедленная
  ошибка «результат потерян», а не таймаут; `applyActPlan` считает `failed`, рвёт план
  только после 20 ошибок **подряд** (`aborted:true`), а не после 12 любых.
- **Проверка:** `tests/mv-eval.test.js` (дефолт 200, вытеснение на явном `maxResults: 50`,
  80 команд не теряют первый результат), `tests/restore-086.test.js`.
- **Статус:** DONE.

### A-03 [Высоко] Неподдерживаемые действия RGSS уходили в очередь фиктивной командой; UI показывал нерабочие кнопки
- **Где:** `server/cheatrgss.js` (`GENERATORS`: `autosave/saveNow/lock.apply/lock.release/doc.apply`
  возвращают строку `not supported`, `alwaysSpeedUp` пишет «значение сохранено»; `saveRaw/loadRaw`
  и др. вообще отсутствуют — `actCode` возвращает `not supported: <act>`),
  `server/index.js` (`/api/cheat/act`), `public/app.js` (секции AutoSave, SaveRaw/LoadRaw,
  кнопки Load Lock Status, Apply to game, Load Lock Status в Variables/Switches).
- **Суть:** API ставил в очередь хук-код-заглушку, хук отвечал строкой «not supported»,
  которую 0.85 конвертировал в `ok:false` — но без статуса и без причины; сама команда
  тратила опрос хука. В UI для RGSS-игры были видны кнопки AutoSave, SaveRaw/LoadRaw,
  Load Lock Status, Apply to game, которые не могут работать.
- **Исправление:** `UNSUPPORTED` (11 действий с причинами) + `actStatus()` в `cheatrgss.js`,
  `actStatus()` в `cheatmv.js`; `/api/cheat/act` отвечает `status:'unsupported'` с причиной
  и **не** ставит команду в очередь; в RGSS-режиме UI скрывает секции AutoSave и
  SaveRaw/LoadRaw, отключает Load Lock Status и Apply to game (подсказка
  «Не поддерживается RGSS-хуком»).
- **Проверка:** `tests/cheat-act-086.test.js` (юнит-карта, отсутствие команды в очереди,
  UI-греп), `tests/cheatrgss.test.js` (регресс), `tests/release-085.test.js` (регресс).
- **Статус:** DONE.

### A-04 [Средне] У `/api/cheat/act` не было проверки аргументов
- **Где:** `server/index.js` (обработчик `/api/cheat/act`), генераторы `cheatmv.js`/`cheatrgss.js`.
- **Суть:** `var.set`/`switch.set`/`item.set` с `id<=0`, `gold.set` с `v<0`, `item.set` с
  `n<0`, `map.tp` без координат уходили в игру: генераторы молча клампили (0, 0) и
  возвращали `ok:true`; UI показывал «выполнено», хотя ничего не изменилось или
  изменилось не то.
- **Исправление:** `cheatArgError()` — `status:'invalid_input'` до очереди; такие действия
  не попадают в хук, в историю пишутся с `ok:false, status:'invalid_input'`.
- **Проверка:** `tests/cheat-act-086.test.js`.
- **Статус:** DONE.

### A-05 [Средне, безопасность] `/api/hook/hello` писал `ot_hook_ok.json` в произвольный каталог
- **Где:** `server/index.js` (`POST /api/hook/hello`).
- **Суть:** эндпоинт открыт для `Origin: null` (страницы игр `file://`) и `chrome-extension://`
  (BRIDGE_OPEN_PATHS). Любой локальный HTML-файл мог отправить `{exe: "C:/любая/папка/x.exe"}`
  и сервер создавал там `ot_hook_ok.json` с подконтрольным JSON (содержимое ограничивалось
  только `info`).
- **Исправление:** маркер пишется только если `exe` — абсолютный путь, заканчивается на
  `.exe` и файл существует на диске; `info` — объект ≤ 8000 байт, `t`/`serverWritten`
  выставляются сервером.
- **Проверка:** `tests/misc-086.test.js` (несуществующий каталог, `.txt`, относительный
  путь — файл не создаётся; существующий `.exe` — маркер с `serverWritten:true` и `probe`),
  `tests/security.test.js` (регресс Origin/Host).
- **Статус:** DONE (остаточный риск описан в `SECURITY-REPORT-086.md`).

### A-06 [Средне] Импорт локализации нарушал иерархию источников
- **Где:** `server/varloc.js` (`importDoc`).
- **Суть:** условие `if (cur && cur.src === 'user' && src !== 'user') skip` пропускало запись
  `src:'user'` из импортируемого файла поверх ручной правки пользователя, а `src:'auto'`
  из файла перезаписывал словарную запись (`src:'dict'`). Требование 7.3: ручная правка >
  импорт > словарь > автоперевод > оригинал.
- **Исправление:** импортированные записи помечаются `imp:1`; локальная ручная правка
  (`user` без `imp`) не перезаписывается импортом никогда; `auto` не перекрывает
  `dict`/`user`; лимит импорта 5000 записей (`MAX_IMPORT_ENTRIES`).
- **Проверка:** `tests/misc-086.test.js`, `tests/varloc.test.js` (регресс).
- **Статус:** DONE.

### A-07 [Средне] Хинди показывал английскую разбивку имени как перевод
- **Где:** `server/varloc.js` (`dictLabel`, ветка `lang === 'hi'`).
- **Суть:** для `hi` возвращалось `humanizeName(name)` (английский текст) с `doubtful:true` —
  интерфейс показывал «Player Gold (PlayerGold)» как будто это перевод на хинди.
- **Исправление:** для `hi` офлайн-словарь возвращает `null` (кроме точных фраз `PHRASES`);
  интерфейс показывает оригинал или машинный перевод движка.
- **Проверка:** `tests/misc-086.test.js` (`dictLabel('PlayerGold','hi') === null`).
- **Статус:** DONE; отсутствие словаря хинди зафиксировано в README/COMPATIBILITY.

### A-08 [Средне] Записи локализации не хранили тип сущности и язык оригинала; не было фильтра по типу
- **Где:** `server/varloc.js` (`VarLocStore.localize/putAuto/importDoc`), `public/app.js`
  (`ccLocHtml`, `ccLocNames`).
- **Исправление:** поля `kind` и `srcLang` (определение письменности имени), `kind`
  сохраняется при импорте; во вкладке «Локализация» — селект фильтра по типу.
- **Проверка:** `tests/misc-086.test.js` (kind/srcLang в записях, фильтр в UI).
- **Статус:** DONE (фильтрация по типу выполняется на клиенте по кандидатам снимка).

### A-09 [Средне] Пресеты: импорт включал чужие команды, не было копии/вкл-выкл/привязки в UI, применение без предпросмотра
- **Где:** `server/cheatpresets.js` (`importDoc`), `public/app.js` (`ccPresetsHtml`, `ccPresetApply`).
- **Суть:** импортированный пресет приходил с `enabled:1` (файл мог принести `enabled:1`),
  команды исполняются в игре через eval-мост; в UI не было копирования, включения/выключения
  и привязки к игре (API-поля были, кнопок не было); применение — через `confirm` с одной
  фразой без списка команд.
- **Исправление:** импорт всегда ставит `enabled:0` и `source:'import'`; `copy/setEnabled/bindGame`
  в хранилище и API (`/api/cheat/presets/copy`, POST с `enabled`/`gameExe`); `apply` с
  `dryRun:true` отдаёт название/описание/движок/привязку/команды, UI показывает их в
  подтверждении; в таблице — бейджи «импортирован», «привязан к игре», кнопки
  Вкл/Выкл, К игре/Отвязать, Копия.
- **Проверка:** `tests/misc-086.test.js`, `tests/cheatpresets.test.js` (регресс).
- **Статус:** DONE.

### A-10 [Средне] Файловый менеджер: восстановление было только в API; корзина теряла исходную папку
- **Где:** `server/fm.js` (`copy/restoreBackup/restoreTrash`), `public/app.js` (FM-карточка),
  `public/index.html`.
- **Суть:** `/api/fm/copy`, `/api/fm/restore-backup`, `/api/fm/restore-trash` существовали,
  но в UI не было ни одной кнопки; `restoreTrash` восстанавливал файл по basename в корень
  игры (`1234567-sub/data.txt` → `data.txt`), т.е. файл из подпапки возвращался не туда.
- **Исправление:** `GET /api/fm/backups` (бэкапы `.otbak` в каталоге + содержимое `.trash/`);
  в `remove()` рядом с записью корзины пишется `.otmeta.json` с исходным `rel`;
  `restoreTrash` возвращает файл в исходную папку (старые записи без метки — в корень,
  как раньше); UI: кнопки «Копировать», «Восстановить из .otbak», блок «Бэкапы и корзина»
  со списком и кнопками «Восстановить»/«Вернуть».
- **Проверка:** `tests/misc-086.test.js` (юнит + HTTP), `tests/fm.test.js` (регресс).
- **Статус:** DONE.

### A-11 [Средне] Геометрия окна оверлея не сохранялась
- **Где:** `server/overlay.js`, `server/index.js`, `public/overlay.html`, `public/app.js` (`openOverlay`).
- **Суть:** `data/overlay.json` хранил только `visible` и `last`; позиция/размер окна
  оверлея при каждом открытии сбрасывались на `560x200` в позиции по умолчанию.
- **Исправление:** поле `geo` в `data/overlay.json` (`sanitizeGeo`: x,y ≥ 0, w 240..3840,
  h 80..2160), `GET/POST /api/overlay/geometry`, `overlay.html` сообщает геометрию при
  resize/move и восстанавливает её, UI передаёт `left/top/width/height` в `window.open`,
  прижимая окно к границам текущего экрана. Старые файлы без `geo` читаются как раньше.
- **Проверка:** `tests/misc-086.test.js` (юнит + HTTP + UI-греп), `tests/overlay.test.js`,
  `tests/overlay-settings.test.js` (регресс).
- **Статус:** DONE. Отрицательные x/y (монитор левее/выше основного) — добавлено
  следом (0.87/T-04): `sanitizeGeo` −10000..10000, `overlay.html curGeo()` не отбрасывает
  отрицательные `screenX/screenY`; тесты в `misc-086.test.js` (реальное двухмониторное
  окно не проверялось).

### A-12 [Средне] Мёртвые элементы шапки UI
- **Где:** `public/index.html` строки 31–37, `public/app.js`.
- **Суть:** кнопка `#sideSession` («Начать перевод» в шапке) не имела обработчика; поля
  `#sideGame` и `#sideState` никогда не обновлялись (статический текст «не выбрана» /
  «остановлена»).
- **Исправление:** `toggleSession()` повешен и на `#btnSession`, и на `#sideSession`;
  `refreshSession()` обновляет `#sideState` и подпись кнопки; `selectGame`/`clearSelectedGame`
  пишут `#sideGame`.
- **Проверка:** скан id (0 отсутствующих, 0 кнопок без обработчика), UI-прогон в браузере,
  `tests/ui-polish.test.js`, `tests/ui-finish.test.js` (регресс).
- **Статус:** DONE.

### A-13 [Средне] Конфликты маппера: только текст, без исправления; ошибка проверки выглядела как «конфликтов нет»
- **Где:** `public/app.js` (`loadMapper`, `renderMapper`), `server/mapper.js` (`conflicts()`).
- **Суть:** список конфликтов выводился одной строкой, исправить привязку можно было только
  вручную в таблице; если `GET /api/mapper` падал, `loadMapper` бросал исключение и блок
  конфликтов оставался пустым — выглядело как «конфликтов нет».
- **Исправление:** у каждого конфликта — кнопки «Убрать: <действие>» (снимают привязку через
  существующий POST `/api/mapper` и заново запрашивают таблицу → повторная проверка);
  `mapperChecked`/`mapperCheckError`: при ошибке — «Проверка конфликтов не выполнена: …».
  В ходе UI-прогона выяснилось, что обработчик `data-mapclear` был навешен на
  `#mapperTable`, а блок конфликтов лежит вне таблицы — первая версия кнопок не работала;
  делегирование перенесено на `document`.
- **Проверка:** `tests/misc-086.test.js` (UI-грепы, включая делегирование на document),
  `tests/mapper.test.js` (регресс), UI-прогон (клик «Убрать» → конфликт исчез).
- **Статус:** DONE. Профили маппера по играм — не реализованы (TODO-087).

### A-14 [Низко] В истории читов не было явного статуса операции
- **Где:** `server/cheathist.js` (`add`), `server/index.js` (`/api/cheat/act`).
- **Исправление:** поле `status` (`ok`/`failed`/`unsupported`/`invalid_input`/`partial`);
  неуспешная команда всегда `ok:false`.
- **Проверка:** `tests/cheat-act-086.test.js`, `tests/restore-086.test.js`, `tests/cheathist.test.js`.
- **Статус:** DONE.

### A-15 [Низко] Импорт снимков принимал состояние без чистки
- **Где:** `server/cheathist.js` (`importSnaps`).
- **Исправление:** `sanitizeState()` (типы, пределы `MAX_STATE_*`, только примитивы,
  нормализация `engine`, без лишних полей).
- **Проверка:** `tests/restore-086.test.js` (юнит `sanitizeState`).
- **Статус:** DONE.

### A-16 [Инфо] Версии
- На входе: `package.json` 0.85, README/README.ru «0.85», CHANGELOG.md/CHANGELOG.ru.md 0.85,
  Unity-хуки `"OpenTranslator Hook", "0.85"` — расхождений нет.
- В 0.86: `package.json`, README (en/ru), CHANGELOG (en/ru) → **0.86**; версия сборки
  Unity-хуков остаётся `0.85` (исходники/DLL хуков в этом релизе не менялись), тест
  `tests/version-consistency.test.js` это фиксирует явно.

### A-17 [Инфо] Соответствие README коду (точечная сверка)
- «Читы и редактор переменных … история изменений, полные снимки состояния, их сравнение
  с игрой и восстановление; пользовательские пресеты, избранное» — есть (0.85 + 0.86).
- «Названия переменных … офлайн-словарь ru/en/ja/zh + машинный перевод; ручные правки,
  экспорт/импорт» — есть; **hi** встроенного словаря не имеет (уточнено в документации 0.86).
- «Файловый менеджер с бэкапами (копирование, восстановление из .otbak и корзины)» —
  в 0.85 верно для API, в UI появилось в 0.86.
- Таблица движков README совпадает с `docs/COMPATIBILITY-086.md`.

### A-18 [Инфо] Тестовое покрытие на входе
- 73 набора, все проходят; модули `cheathist`, `varloc`, `cheatpresets`, `fm`, `overlay`,
  `mapper`, `security`, `cheatrgss`, `cheatmv`, `mv-eval`, `i18n`, `version-consistency` —
  покрыты. Не покрыты на входе: восстановление снимка >1200 команд, async-прогресс,
  статусы `/api/cheat/act`, фильтр локализации по типу, копия/вкл-выкл пресетов,
  бэкапы/корзина через UI/API, геометрия оверлея, path-guard `/api/hook/hello` —
  добавлены в 0.86 (`restore-086`, `cheat-act-086`, `misc-086`).

## 4. Что проверено и признано исправным (без изменений)

- Origin/Host-гвард `/api/*` (`security.test.js`): чужой Origin → 403, свой → ACAO-эхо,
  Host не loopback → 403, OPTIONS → 204; bridge-пути открыты только для `file://`/`chrome-extension://`.
- Файловый менеджер: path traversal, `..`, NUL, абсолютные пути, симлинк-выход за корень
  (`fm.test.js`), лимиты чтения/записи, `.trash` вместо удаления.
- Коллекции: ReDoS-правило отклоняется (400); темы: битый `%`-id → 400.
- Обложки/BGM: MIME по magic bytes, только папка игры, `nosniff`.
- Статика UI отдаётся с `Cache-Control: no-store`.
- `trs`-импорт больших документов (base64, 32 МБ) одним `putMany` (без O(n²) I/O).
- Пакетный перевод: `stop()`/`clear()`/`prune()`, прогресс, отмена между шагами.
- Переводчик: fallback-движок, повтор при сетевых/5xx, отсутствие повтора на 4xx,
  дедупликация одновременных одинаковых запросов, timeout через `AbortController`.
- i18n: паритет ключей en↔ja/zh/hi, ru — исходные строки; новые строки 0.86 добавлены в
  `EXTRA` (52 ключа × 4 языка).
- `docs/RUNTIME.md`, `THIRD_PARTY_NOTICES.md`, `SECURITY.md` на месте; runtime в git не
  хранится (осознанно, задокументировано).

## 5. Ограничения аудита

- Реальные игры в этой сессии не запускались: проверка читов, восстановления снимков и
  статусов выполнена через фейковые хуки (MV и RGSS) на уровне протокола, UI — через
  реальный браузер на временном экземпляре приложения. Живые игровые прогоны для 0.86
  не проводились — это вынесено в `TODO-087.md` (P1) и отражено в `COMPATIBILITY-086.md`.
- Инвентарь установленных игр на машине не пересканировался (вне рамок этапа).
- Производительность больших списков UI измерялась только статически (лимит `CC_MAX_ROWS`,
  поиск/фильтр в памяти) — замеров на 4000+ строках не проводилось.
