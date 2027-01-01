# OpenTranslator 0.90 — совместимость движков

Дата: 01.01.2027. Проверено по исходникам и тестам версии 0.90 (ветка `main`, коммит `5636e0f`);
живые прогоны — по протоколу `docs/TEST-REPORT-090.md` (01.01.2027). Этот документ — главный
источник информации о поддержке движков; README содержит сокращённую версию таблицы.

## Обозначения

| Код | Статус | Значение |
|---|---|---|
| **FT** | Fully tested | Возможность реализована и подтверждена живым прогоном в 0.90 (для этого движка и этой возможности) |
| **PT** | Partially tested | Возможность реализована и покрыта автотестами/статическими проверками; живой прогон 0.90 частичный или отсутствует для этой возможности |
| **EXP** | Experimental | Код есть, живого подтверждения нет; возможны ограничения и ошибки |
| **NT** | Not tested | Код есть, но живого прогона и достаточной автоматической проверки нет |
| **NS** | Not supported | Не реализовано |

Важно: **обнаружение** движка не означает полную поддержку. Живой прогон в 0.90 проводился
только для MV (полный цикл), MZ (запуск/хук/состояние/caps), VX Ace (запуск/хук/состояние/caps),
Ren'Py (hello хука/переменные store/caps) и NW.js (hello хука/отказ caps). Остальные
движки в 0.90 вживую не запускались; результаты прошлых версий не переносятся.

## Матрица «движок × возможность»

| Движок | Detect | Launch | Hook | Translate | Read data | Edit data | Inspector | Snapshots | Restore | Live test 0.90 |
|---|---|---|---|---|---|---|---|---|---|---|
| RPG Maker MV | FT | FT | FT | FT | FT | FT | FT | FT | FT | Yes (full) |
| RPG Maker MZ | FT | FT | FT | PT | PT | PT | PT | PT | PT | Yes (limited) |
| RPG Maker VX Ace (RGSS3, mkxp-z) | FT | FT | FT | PT | PT | PT | PT | PT | PT | Yes (limited) |
| RPG Maker XP (RGSS1) | PT | NT | NT | NT | PT | PT | PT | PT | PT | No |
| RPG Maker VX (RGSS2) | PT | NT | NT | NT | PT | PT | PT | PT | PT | No |
| Unity Mono | PT | EXP | EXP | EXP | NS | NS | NS | NS | NS | No |
| Unity IL2CPP | PT | EXP | EXP | EXP | NS | NS | NS | NS | NS | No |
| Ren'Py | FT | FT | FT | PT | PT | PT | PT | PT | NS | Yes (limited) |
| NW.js / HTML | FT | FT | FT | PT | NS | NS | NS | NS | NS | Yes (limited) |
| Godot | PT | EXP | NS | EXP | NS | EXP | NS | NS | EXP | No |
| Wolf RPG | PT | EXP | NS | EXP | NS | EXP | NS | NS | EXP | No |
| KiriKiri / KAG3 | PT | EXP | EXP | EXP | NS | EXP | NS | NS | EXP | No |
| Unreal Engine 4/5 | PT | EXP | EXP | EXP | NS | EXP | NS | NS | EXP | No |

Расшифровка колонок: **Detect** — обнаружение движка (`server/engine.js` и тесты);
**Launch** — запуск игры с установкой хуков/подготовкой файлов; **Hook** — подключение
игрового хука к мосту; **Translate** — перевод текста (онлайн-хук или офлайн-патч);
**Read data** — чтение игровых данных (инспектор, читы, снимки); **Edit data** — изменение
данных (действия читов, инспектор, патчи); **Inspector** — MCenter-адаптер;
**Snapshots** — снимки состояния; **Restore** — восстановление состояния или откат
изменённых файлов (`.otbak`/снятие хуков); **Live test 0.90** — фактический живой прогон
в версии 0.90.

## Ограничения по движкам

### RPG Maker MV
- Полный живой цикл 0.90: запуск, hook 0.90 `verified`, автоперевод 1723/1723 строк,
  состояние (200 переменных), снимок → `var.set` → восстановление 626 команд с `verify.ok`,
  инспектор персонажа (19 параметров, breakdown, 12 traits), skill/state/item/map,
  граф, why/why-map, `mv/eval`, запуск события, `skill.learn`/`state.add`/`actor.set`.
- `var.json` (JSON-редактор) в живом прогоне 0.90 не выполнялся — только автотесты
  `server-090`, `varjson-090`.
- Снимки включают self-переключатели и объектные значения переменных.

### RPG Maker MZ
- В 0.90 вживую: запуск, hook 0.90 `verified`, `/api/cheat/live` (engine mz), состояние
  (200 переменных), `inspector/caps` (mz, canInspect). Перевод, снимки/восстановление и
  инспектор сущностей MZ в 0.90 вживую не перепроверялись (общий код с MV + автотесты).
- В batch-конвейере MZ неотличим от MV (`batch.js` сворачивает mz в mv); ограничение
  приоритетного порядка запуска см. в TODO-090.

### RPG Maker VX Ace (RGSS3 через mkxp-z)
- В 0.90 вживую: запуск, hook 0.90 `verified`, состояние (80 переменных), `inspector/caps`
  (rgss, canInspect). Перевод (0.89: 345 строк), снимки/восстановление и инспектор
  сущностей в 0.90 вживую не перепроверялись.
- Снимки RGSS содержат только примитивы и **не включают self-переключатели**;
  `var.json` (JSON-переменные) в RGSS не поддерживается: `GET`/`preview` отвечают, но
  применение (`/api/inspector/var-json/apply`, act `var.json`) возвращает `unsupported`.
- 11 действий RGSS явно помечены как неподдерживаемые (`autosave`, `saveNow`, `saveRaw`,
  `loadRaw`, `lock.*`, `doc.apply`, `alwaysSpeedUp`).
- Preload-скрипты игры перезаписываются при установке хука; `runtime/mkxp-z/mkxp.json` —
  общий файл, перезаписывается при каждом запуске RGSS-игры.

### RPG Maker XP (RGSS1) и RPG Maker VX (RGSS2)
- Код установки и адаптер RGSS присутствуют, но живых прогонов в 0.90 нет.
- Шов сообщений XP (`Window_Message#refresh` в `hooks/rgss/ot_hook.rb`) не подтверждён:
  в README 0.89 отмечено, что патч окна сообщений XP не срабатывает.
- Для VX известен риск `SyntaxError` RGSS2 при Ruby 3.1 в mkxp-z (наблюдение прошлых
  версий, в 0.90 не перепроверялось).
- Адаптер RGSS для XP/VX возвращает `canEdit/canRestore=true` без проверки версии, хотя
  фактическая проверка живьём не проводилась.

### Unity Mono и Unity IL2CPP
- Обнаружение — по фикстурам и тестам; установка/запуск (BepInEx 5.4.23.6 или legacy
  `OtMonoBoot` для Mono; MelonLoader 0.7.5 + .NET 6 для IL2CPP) — код и тесты установки,
  живого прогона в 0.90 нет.
- Хуки C# пересобраны под 0.90 (токен `X-OT-Hook`, чтение `bridge`/`hookToken` из
  `ot_hook_config.json`, фоновая очередь перевода); компиляция DLL проверена сборкой,
  но не живым запуском.
- Инспектора, изменения данных и снимков для Unity нет; `Restore` = только снятие хуков
  (`uninstall`/`removeHooks`).

### Ren'Py
- В 0.90 вживую: запуск, hook 0.90 `verified`, `/api/renpy/vars` online (27 переменных),
  `inspector/caps` (renpy, canInspect). Перевод (`replace_text`/`restart_interaction`)
  в 0.90 вживую не показан (в 0.89 — 984 строки); автотесты и статический контроль есть.
- Инспектор — только простые переменные store (≤200 имён, примитивные типы); сущностей,
  карт, событий и восстановления снимков нет (`canRestore=false`).

### NW.js / HTML
- В 0.90 вживую: запуск, hook hello, `inspector/caps` — честный отказ (`canInspect=false`).
- Перевод DOM-текста — хук с async-fetch (пул 4, кэш 5000, тайм-аут 15 с); в 0.90 вживую
  не перепроверялся (в 0.89 проверялся обмен шрифтами).
- Инспектора данных, изменения данных и снимков нет.

### Godot
- Офлайн-путь: запуск `--main-pack` / in-place патч PCK, `godotwrite` (v1/v2), границы
  сжатия; рантайм-хука нет; живых прогонов нет.
- Ограничение: Godot 4.5+ (path overrides) не поддерживается; шифрованные PCK отклоняются.

### Wolf RPG
- Обнаружение и установка маркера/подготовка файлов; перевод на уровне данных
  (loose-файлы/repack) без рантайм-хука; живых прогонов нет.
- Современное шифрование Wolf (3.31+/Pro, `cryptVersion >= 331`) не поддерживается;
  `.wolf` читается в память целиком.

### KiriKiri / KAG3
- Обнаружение (`data.xp3`/`*.ks`), init-хуки `addAutoPath`, перевод loose-скриптов в
  `ot-tr/`; шифрованные записи XP3 пропускаются; живых прогонов нет.

### Unreal Engine 4/5
- Обнаружение (pak/IoStore/`.utoc`), установка UE4SS в `launchGame`, офлайн PAK/locres
  и Lua-мод для UMG TextBlock (file-IPC); живых прогонов нет.
- Ограничения: мод покрывает только UMG TextBlock; зашифрованные контейнеры и Oodle/LZ4 —
  `unsupported`; offline-патч v2 ограничен; IoStore-контейнеры читаются частично.

## Совместимость данных 0.89 → 0.90

- `data/config.json`, `library.json`, `trs/`, `varloc/`, `cheats/`, снимки и пресеты —
  формат совместим; старые снимки без объектных значений читаются как раньше.
- Снимки: старые (только примитивы) читаются; новые сохраняют объектные значения
  (`var.json` для MV/MZ); self-переключатели — только MV/MZ (как в 0.88+).
- Пресеты: без изменений; импорт — `enabled:0, source:'import'`.
- Хуки: файлы обновляются при запуске/refresh; `ot_hook_config.json` получает версию 0.90
  и сохраняет `hookToken`; Unity DLL пересобраны; бэкапы хуков ротируются.
- API: опасные операции требуют `confirm:true` (400 `confirm_required` с планом для старых
  клиентов); `planId` опционален.
- Отдельного скрипта миграции нет.

## Проверки

- Автотесты: `tests/engine-detect-090.test.js` (43 фикстуры движков), `tests/unity*.test.js`,
  `tests/inspector-*.test.js`, `tests/cheatrgss.test.js`, `tests/godot*.test.js`,
  `tests/wolf*.test.js`, `tests/krkr-xp3.test.js`, `tests/ue*.test.js`, `tests/renpy-vars.test.js`.
- Живые прогоны 0.90 — `docs/TEST-REPORT-090.md` (раздел «Live game tests»).
- Итог: 108 наборов, 108 passed (перепроверено в ходе аудита документации 01.01.2027).
