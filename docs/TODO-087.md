# OpenTranslator — журнал задач 0.87 (часть выполнена в 0.86: T-01…T-07 и аудит кода)

Дата: 31.12.2026. Приоритеты: P0 — блокер релиза, P1 — важно (заявленные функции/риски),
P2 — улучшения, P3 — идеи. Для каждой задачи: причина, почему не в 0.86, что нужно.

## P1 — важно

### T-01. Живые игровые прогоны 0.86 — ВЫПОЛНЕНО 31.12.2026 (кроме VX/XP)
- **Сделано:** MV («MV-игра A»), MZ («MZ-игра A (v1.02)»), VX Ace
  («VX Ace-игра A (mkxp-z)», mkxp-z), Ren'Py («Ren'Py-игра A (v1.37)»), NW.js
  («NW.js-игра A (v1.0.4)») — запуск через `POST /api/launch`, снимок,
  `var.set`/`switch.set`/`gold.set`/`item.set` с перечитыванием, снимок → восстановление
  пачками с verify, `unsupported`/`invalid_input` на живом хуке. Подробно —
  `docs/TEST-REPORT-086.md` §6, `docs/COMPATIBILITY-086.md` §8.
- **Найдено и исправлено:** `map.tp` с `{x:null,y:null}` проходил валидацию (Number(null)=0)
  и телепортировал игрока в (0,0) — `numArg` + тест.
- **Осталось (BLOCKED средой):**
  - VX: единственная VX-игра («VX-игра A») под mkxp-z падает на boot
    `Script '' line e: SyntaxError occurred` (скрипты игры не парсятся Ruby 3.1).
    Нужна другая VX-игра или проверка на VX-рантайме.
  - XP: обе XP-игры библиотеки («XP-игра A (v0.9)», «XP-игра B») требуют
    `RGSS104E.dll` (`RuntimeError: Failed loading RGSS104E.dll`), mkxp-z его не заменяет.
    Нужна XP-игра без проприетарного RGSS-дополнения.
  - В VX Ace живьём нажаты только `var.set`, `switch.set`, `gold.set`, `item.set` и отказы;
    `actor.*`, `map.*`, `common.run`, `god`, `speed`, `expMult`, `fontSize`, `doc.get`,
    `scan.search`, `lock.scan` — по-прежнему только М/И.

### T-02. Применение пресетов в живой игре — ВЫПОЛНЕНО (MZ)
- **Сделано:** пресет `engine:mv` с `$gameParty._gold = 777; $gameVariables.setValue(1, 5)`;
  `apply dryRun` → `compatible:true, bound:true`; `apply` записал файл читов; хук применил
  команды за 1 с (gold 777, var1 5); `POST /api/cheats/clear`, значения возвращены.
- **Осталось:** применение пресета в RGSS- и Ren'Py-игре живой игрой не проверялось
  (файл читов пишется тем же кодом, хуки его читают — RGSS `cheat: watching`, Ren'Py `exec`).

### T-03. Словарь локализации для хинди — ВЫПОЛНЕНО (0.86+)
- **Сделано:** `PHRASES` (140) и `TOKENS` (68) получили поле `hi`; `dictLabel(name, 'hi')`
  собирает составные имена из токенов (для >1 слова `doubtful: true`), неизвестные слова —
  `null` (оригинал/машинный перевод). ru/en/ja/zh не изменились.
- **Проверка:** `varloc.test.js` (PlayerGold/CurrentHP/Gold/BossWave/неизвестное, все
  записи имеют непустой `hi`), `misc-086.test.js` (hi в числе языков).

### T-04. Мульти-мониторная геометрия оверлея — ВЫПОЛНЕНО (0.86)
- **Сделано:** `sanitizeGeo` принимает x,y в −10000..10000, `overlay.html curGeo()` больше
  не отбрасывает отрицательные `screenX/screenY` (монитор левее/выше основного), проверка
  восстановления (`g.x+40 > sw`) отрицательные координаты пропускает.
- **Проверка:** `misc-086.test.js` (сан-гео: −1920/−120 приняты, −20000 отклонён; HTTP
  `POST /api/overlay/geometry {x:-1…}` → 200), `overlay.test.js`, `overlay-settings.test.js`.
- **Не проверено:** реальное двухмониторное окно (в headless `outerWidth = 0`).

## P2 — улучшения

### T-05. Токен для bridge-хуков — ВЫПОЛНЕНО (0.86+)
- **Сделано:** `data/hook-secret` (32 случ. байта) + `sha256(secret + '\n' + normExe)` →
  токен игры; launch (`/api/launch` и `--launch`) кладёт его в env `OT_HOOK_TOKEN`. Хуки
  MV/MZ, RGSS и Ren'Py шлют `X-OT-Hook` во всех запросах к мосту; CORS разрешает заголовок.
  Мягкая схема: пока хук игры не прислал верный токен — запросы без заголовка разрешены
  (старые хуки 0.85, NW.js); после первого верного токена запросы этой игры без заголовка
  или с чужим токеном → 403. Проверяются и query-эндпоинты (commands, mapper, renpy/commands),
  и body-эндпоинты (commands/result, translate, hook/hello, overlay/push, renpy/*).
- **Проверка:** `hook-token-087.test.js` (все сценарии + статика хуков), живые прогоны
  MV/MZ, VX Ace, Ren'Py с токеном — 0 ответов 403, операции работают.

### T-06. Профили маппера по играм — ВЫПОЛНЕНО (0.86+)
- **Сделано:** в `data/mappings.json` спец-ключ `games: {"<sha1(exe)>": {action: binding}}`,
  плоский верхний уровень — общая таблица (старый формат совместим). `Mapper`: `allFor(exe)`,
  `set/remove/get/reset/conflicts(exe)`, `hasProfile`, `profileKeys`, `removeProfile`,
  `exportProfile`, `importProfile` (лимит 100, невалидные пропускаются). API:
  `GET /api/mapper?gameExe=`, `POST /api/mapper {gameExe,…}` (+`removeProfile:true`,
  `import`,`reset`), в ответе `profiles[]` с именами из библиотеки. UI: селект «Профиль:»
  (`#mapProfile`) + «Удалить профиль игры» (`#btnMapProfileDel`), все POST шлют `gameExe`.
  Хуки (MV/RGSS/Ren'Py) читают таблицу с `?gameExe=`.
- **Проверка:** `mapper-profiles-087.test.js` (юнит + HTTP + статика хуков/UI),
  `mapper.test.js`, `mapper-devices.test.js`; живой прогон MV/MZ с токеном — без 403.

### T-07. Производительность MCenter на больших списках — ВЫПОЛНЕНО (0.86+)
- **Замеры (Chromium, стенд `perf-stand.js`, фейковый MV-хук):** 4000 перем. — вкладка
  «Переменные» 6.6 мс (300 строк, 3600 узлов, 260 КБ html), повтор 5.5–5.6 мс, поиск
  4.9–6.2 мс; 20000 перем. — 5.5 мс, поиск 8.2–9.1 мс; 2000 перекл. — 6.6 мс;
  500 предметов — 3.4 мс. Строки режутся `CC_MAX_ROWS = 300` («300 / 4000»),
  виртуализация не требуется.
- **Найдено и исправлено:** снимок 20000 переменных (~0,75 МБ) не доходил —
  `EvalMvQueue.maxResultLen` 400000 обрезал результат в строку «…» («снимок игры не JSON
  (слишком большой?)»). Поднят до 2000000 (4000 перем. ≈ 275 КБ — раньше запас был всего
  ~1,45×); `tests/perf-087.test.js` (снимок 20000 проходит объектом, сверх лимита —
  обрезка с «…», потолок строк/подпись в UI).

### T-08. Публичная копия и релизный архив 0.86 — ЧАСТИЧНО (архив и чистка готовы; тега/пуша нет)
- **Сделано:** `OpenTranslator-0.86-full.zip` (root `OpenTranslator/`,
  ~1400 файлов, ~44 МБ, sha256 в `OpenTranslator-0.86-full.zip.sha256`; без
  `.git`/`data/`/`refs`/`il2cpp bin|obj`/`*.otbak`/`*.log`/`.env`), `tools/check-release.js`
  (+ `tests/check-release.test.js`) — проверка полноты пакета (на архиве: «пакет полный»).
- **Не сделано:** публичная чистая копия (`OpenTranslator-Public` из 0.86: whitelist, без
  docs/AUDIT/REPORT, отдельный английский README, `data/fonts` + `library.json=[]`) —
  процедура `references/public-release.md` скилла mtool-open-rebuild.
- **Подготовка к публикации (01.01.2027):** из отслеживаемых файлов убраны пользовательские
  пути и названия игр (docs, tests, tools, комментарии), удалены артефакты живых прогонов
  из `data/backups`; корни `tools/scan-engines.js` (env `OT_SCAN_ROOTS`) и
  `tools/translate-all.js` (`--roots`) по умолчанию `C:/Games`. Прогон `node tests/run-all.js`
  на чистой копии только отслеживаемых файлов (212 файлов, без игнорируемых runtime/данных —
  как в CI) — 81/81, exit 0; сервер из чистой копии стартует (`GET /` → 200). Полный прогон
  «чистой» копии — в `docs/TEST-REPORT-086.md` §10.
- **Публикация (01.01.2027):** коммит `OpenTranslator 0.86` в `main`, аннотированный тег
  `v0.86`, GitHub Release `OpenTranslator 0.86` с `OpenTranslator-0.86-full.zip` и файлом
  `OpenTranslator-0.86-full.zip.sha256`. Рабочий конфиг `runtime/mkxp-z/mkxp.json` в архив
  не входит (пересоздаётся launch.js; `check-release` его отвергает).

## P3 — идеи

### T-09. Объекты/массивы в переменных
- Сейчас `var.set` и восстановление снимка работают только с примитивами (число/строка/
  bool); объекты и массивы отбрасываются при `extractState`. Нужен безопасный редактор JSON
  с проверкой структуры и лимитом размера.

### T-10. `DataEdit write` / `MapEx` для RGSS
- Сейчас `unsupported`. Требует доступа к `$data_*` и записи через штатные методы сцены;
  ценность неясна (риск повредить данные игры) — оставить как есть, если не будет запроса.

### T-11. Ограничение частоты запросов на bridge
- Простой token-bucket на IP/exe для `/api/game/commands*` и `/api/overlay/*`, чтобы
  локальная страница не могла засыпать сервер.

## Не вошло осознанно (не планируется)

- Мобильная сторона (Winlator/APK) — отложено решением владельца (этап 30 скилла).
- Пересборка Unity-хуков под 0.86: исходники/DLL не менялись, версия сборки хуков 0.85
  зафиксирована тестом `version-consistency.test.js`.


## Аудит кода 01.01.2027 — что осталось (подробно — docs/AUDIT-FIXES-087.md)

Исправлено ~50 находок (включая все high и большинство medium). Ниже — известные,
осознанно отложенные (P2/P3):

- **Хуки, блокирующие главный поток** (архитектура 0.85): MV `syncTranslate` (XHR без таймаута),
  MV `commandTick` — синхронный XHR раз в 400 мс, MV `bridgePost` — `execFileSync(node, 20 с)`,
  RGSS `translate` — `Net::HTTP` 10+20 с из `Game_Message#add`, Ren'Py `ot_translate` —
  `urlopen(timeout=10)` с потока interaction; RGSS `overlay_push` создаёт поток на каждую строку
  без ограничения; `otEnsureBridge`/`_ot_ensure_bridge`/`ensure_bridge` блокируют старт до 20 с
  при прямом запуске. Лечится асинхронной очередью в хуке (отдельный поток/воркер) — 0.88.
- **godottext `marshVariant`**: PackedStringArray (u32-длина+байты+pad), typed ARRAY с
  class-name/script (сырой `_encode_string`), `NodePath` (0x16), `Signal` (строка + u64) —
  нужны GDC-фикстуры; сейчас такие константы дают «неизвестный тип варианта».
- **wolf**: флаг NO_KEY (незашифрованные DX8-архивы) не учитывается; `markDatV3` переводит
  весь `.dat` в UTF-8, но записи, не попавшие под фильтр сканера (например, одни полноширинные
  знаки), остаются в Shift-JIS; `wolfGameDatDecode` v2 (Shift-JIS) декодирует как latin1.
- **fm**: `archiveList/archiveRead` для `.pck`/`.wolf` читают файл целиком (большие архивы —
  память/блокировка), для xp3/pak — лениво.
- **server**: `translateInflight` ключ без `gameExe` (одновременный перевод одной строки в двух
  играх делит promise); `/api/game/translate` принимает алиас `exe` только в `hookAuth`
  (перевод без кэша/per-game fromLang); `renpyvars` ключ игры без `normExe`;
  `cheatmv` таймеры lock при снятии god с оставшимися блокировками (частично поправлено).
- **UI**: селекты `#trFrom/#trTo` в тулбаре «Сессия» без обработчика (не сохраняются в конфиг);
  `loadFontCatalog`/`loadBackgroundCatalog` при ошибке сбрасывают сохранённое значение
  селектов в `''` и Save стирает настройку; `#bgmGame`/`#fmGame` наполняются один раз;
  `#bgmVolume` показывает 70, а `volume` применяется только после input; `mirror()` в ui.js
  затирает `title` у `#sideGame`; гонки: `collOpen`, `fmLoad`/`fmOpen`/`fmSearchRun`,
  `fmArchiveOpen`/`fmArchiveRead`, `ccHistLoad`/`ccPresetsLoad`; `overlayGeoCache` читается
  один раз; захват экрана без таймаута (зависание при отсутствии metadata); `dupModal` игнорирует
  выбранную строку; `dropAddFiles` обрабатывает только первый файл; `mvEvalRun` парсит JSON до
  проверки кода 404; `overlay.html` fetch без проверки `res.ok`; `rvPending`/`rvLogLines` не
  сбрасываются при смене игры; i18n запоминает строки после `tr()` как «оригинал».
- **Хуки/мелочи**: `clip.exe` получает UTF-16LE без BOM (RGSS `copy_last`, Ren'Py
  `ot_copy_clipboard`); MV-хук `uiSeen` теперь сбрасывается при ошибке (сделано).
