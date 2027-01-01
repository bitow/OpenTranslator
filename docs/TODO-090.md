# OpenTranslator 0.90 — журнал задач

Дата: 01.01.2027. Составлен по итогам 0.90. Приоритеты: P0 — блокер, P1 — важно,
P2 — улучшение, P3 — идея.

## Выполнено в 0.90

### P0 — безопасность и стабильность
- S-01 rate limiting (token-bucket, 429 + Retry-After) — `server/security.js`, index.js,
  `tests/server-090.test.js`.
- S-02 строгий токен X-OT-Hook для хуков 0.90 + версия хука в hello + legacy-режим с
  диагностикой; `/api/overlay/toggle` через hookAuthFor; Unity Mono/IL2CPP читают
  `bridge`/`hookToken` и шлют заголовок; CORS Ts/Nonce.
- S-03 replay-защита (nonce+ts, TTL/окно) в security.js + хуки шлют nonce/ts.
- S-04 журнал событий/ошибок (`data/logs/events.jsonl`, кольцо 500) +
  `/api/security/status`, `/api/security/events`.
- S-05 серверный confirm для опасных маршрутов (400 confirm_required + план), автоснимки
  `pre-restore`, UI шлёт confirm:true.
- S-06 planId (HMAC, TTL 60 с, одноразовый) для restore/presets и инспектора; 409
  stale_plan; no_live_state.
- S-07 защита файлов: sidecar .otbak (sha256/size), безопасное восстановление, ротация,
  запрет записи/удаления бэкапов через ФМ, журнал ФМ, манифест/ротация/проверка хуков,
  removeHooks.
- S-08 асинхронный перевод: MV drawText/Ex, RGSS, Ren'Py, Unity, NW; хуки без sync-блокировок.
- S-09 диагностика устаревших хуков (legacy[]), refreshInstalledHooks сохраняет hookToken.

### P1 — MCenter 2.0 / инспектор
- I-01 поля сущности: originalData, source.fields/origins/dataClasses, история по типам.
- I-02 персонаж: breakdown параметров (calculated), traits, immunities, TP в UI, слоты
  экипировки по slotType, RGSS-relations по именам.
- I-03 инспекторы навыка/состояния/предмета: поля и originalData (полнота проверена).
- I-04 граф зависимостей: `/api/inspector/graph` + `public/graph.js` (SVG, zoom/pan,
  поиск, фильтры, обратный поиск, разворот узла, truncated).
- I-05 «Почему недоступно?»: `/api/inspector/why|why-map` + UI-панель + план активации
  (planId, последствия, confirm, recheck, откат).
- I-07 JSON-переменные: varjson.js, act var.json, cheathist объекты, API preview/apply/
  rollback, UI-редактор, условия с объектом → unknown (валидатор/тесты).
- I-08 пагинация списка (offset/limit/total), AbortController/тайм-аут, отмена серий,
  кэш стабильной части снимка, truncated в UI.

### P1/P2 — движки, ФМ, UI
- E-01 единый детектор `server/engine.js` (+ batch.js, cheatEngineOf, `/api/engine/detect`).
- E-02 Unity async-очередь/токен/конфиг, `SweepTexts` без HTTP; DLL пересобраны (0.90).
- E-04 живые проверки: MV, MZ, VX Ace, Ren'Py, NW.js (см. TEST-REPORT-090).
- F-01 ФМ: hash/verify/compare/journal/restoreBatch, archive list пагинация/search/diag/
  verify, XP3 encrypted/zlib-лимиты, RPA-3.2, UE проверки размеров и verifyIndex.
- U-01/U-02 UI: ререндер MCenter, поиск карты, JSON-типы, гонки/смены игры, локализация,
  aria/клавиатура, i18n (+144 ключа, 2 исправленных ключа, конкатенации).
- Документация: AUDIT-090, REPORT-090, TEST-REPORT-090, SECURITY-REPORT-090,
  COMPATIBILITY-090, TODO-090, ARCHITECTURE обновлён, CHANGELOG EN/RU, README EN/RU,
  version-consistency обновлён.

## Частично выполнено

- **I-06 визуальный редактор событий**: безопасный предпросмотр (страницы, условия,
  команды, диалоги, спрайт, симуляция safe-команд), why-панель, план активации и запуск
  страницы с подтверждением/историей/откатом есть; редактирование произвольных команд/
  страниц (добавление/правка/удаление) и симуляция маршрутов движения — нет.
- **L-01 локализация названий сущностей**: существующий `varloc` (user/dict/auto,
  ручная правка, экспорт/импорт) + UI-таблица; отдельное хранилище метаданных (engine,
  id, origLang, source, updated) и колонки в UI не добавлены; приоритет manual > user >
  builtin > mt > original обеспечивается текущим varloc (импорт отличим как `imp`).
- **S-08 серверная очередь движка**: дедупликация `translateInflight`, лимиты/тайм-ауты
  движков, fallback есть; единый планировщик с приоритетами live>autotr>batch и отменой
  по AbortSignal не выделен.
- **Асинхронный TrsCache**: запись буферизуется/сбрасывается пачками (0.87+), но чтение/
  сброс больших JSON остаются синхронными на event loop.
- **E-01 единый детектор в launch.js/fonts.js**: engine.js используется в `cheatEngineOf`
  и `batch.js`; `launch.js`/`fonts.js` сохраняют собственные проверки (порядок установки
  хуков прежний, совместимый).
- **RGSS self-switch в снимках**: не входит (перенесено).

## Перенесено на 0.91 (P1/P2)

- T-01 Полноценный визуальный редактор событий: редактирование команд/страниц, маршруты
  движения (симуляция moveType), переходы/переключатели на карте, отмена изменений из
  карточки; запись только декларативными act с confirm+snapshot+recheck.
- T-02 RGSS: self-switch в снимке/восстановлении; `turns=0` (согласовать валидатор и
  генератор); per-game `mkxp.json`; сохранять пользовательские preload-скрипты.
- T-03 XP/VX: живые прогоны (нужны подходящие копии); проверить шов `Window_Message#refresh`.
- T-04 Unity Mono/IL2CPP: адаптеры инспектора/снимков или официальная матрица «вне
  инспектора»; живой прогон 0.90+ DLL.
- T-05 JSON: глубокий `patch` (рекурсивный merge с лимитами), RGSS-объекты (Hash/Array)
  в снимках или явный фильтр `var.json` для RGSS.
- T-06 Локализация сущностей: хранилище метаданных (engine, id, origLang, source, updated),
  UI-колонки, приоритет manual > user > builtin > mt > original.
- T-07 Серверный `EngineScheduler` (приоритеты live>autotr>batch, лимит на движок/игру,
  отмена AbortSignal, общий дедлайн, 429/Retry-After/backoff) и асинхронный TrsCache.
- T-08 `launch.js`/`fonts.js` на единый `engine.js`; порядок установки хуков по приоритету
  0.90; UE4SS/Godot в batch-путях (сейчас installAllHooks возвращает skipped/errors).
- T-09 Прочее из 0.88/0.89: godottext Variant (PackedStringArray/NodePath/Signal),
  wolf Shift-JIS/NO_KEY, overlay.html res.ok, захват экрана с тайм-аутом, автотесты
  переключения игр/гонок UI в браузере.
- T-10 ФМ: потоковые лимиты для больших архивов (wolf целиком в память), квота/очистка
  `.trash`, диагностика `.utoc/.ucas` (зашифрованные контейнеры), Shift-JIS предпросмотр.

## Проверки 0.90

- `docs/TEST-REPORT-090.md` — 108 наборов, живые прогоны MV/MZ/VX Ace/Ren'Py/NW.
- `docs/SECURITY-REPORT-090.md` — реализованные меры и остаточный риск.
- `docs/COMPATIBILITY-090.md` — матрица движков и совместимость данных.
