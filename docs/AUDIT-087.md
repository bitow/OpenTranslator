# OpenTranslator 0.87 — аудит локального проекта и статус исправлений

Дата: 01.01.2027. Ветка `dev-087` (база — 0.86, коммит `c8c13da`). Node.js v24.
Пять параллельных аудитов (MV/MZ-читы, RGSS/Ren'Py/NW.js, ядро/безопасность/история/пресеты/локализация,
UI MCenter, переводчик/блокирующие вызовы) — подробные отчёты: `docs/audit/087-mv.md`,
`docs/audit/087-rgss-renpy-nw.md`, `docs/audit/087-core-security.md`, `docs/audit/087-ui.md`,
`docs/audit/087-translator-perf.md`. Контракт нового инспектора: `docs/audit/087-inspector-design.md`.

Статусы: **DONE** — исправлено и покрыто тестом; **PARTIAL** — сделано частично (указано что);
**OPEN** — осознанно отложено (перенесено в `TODO-088.md`).

## 1. Проверка исходного состояния

- `package.json` 0.86; тестов 81 (все проходили до изменений); версии README/CHANGELOG — 0.86;
  схема версионирования — `0.xx` + тег `v0.xx`, согласованность проверяет `tests/version-consistency.test.js`.
- README заявлял читы только для MV/MZ и «подмножество RGSS»; MCenter — редактор переменных/переключателей,
  без исследования сущностей; RGSS/Ren'Py/NW — ограничения в описании движков.
- Локальные пользовательские данные (`data/library.json`, конфиг) в рабочем дереве отсутствуют —
  тесты и живые прогоны используют временные каталоги (`createApp` с temp-файлами).

## 2. Ключевые проблемы и что с ними сделано

### 2.1. Безопасность (аудит `087-core-security.md`)

| ID | Приоритет | Проблема | Файлы | Исправление | Тест | Статус |
|---|---|---|---|---|---|---|
| F-01 | High | `hookAuth('')` → `true`: body-эндпоинты моста без `gameExe` обходили токен после верификации | `server/index.js` | `hookAuthFor(exe, req)`: без exe запрос проходит только пока ни одна игра не верифицирована; для `commands/result` exe берётся из выданной команды (`sent`) | `tests/inspector-security-087.test.js`, `hook-token-087` | DONE |
| F-02 | High | `evalmv.setResult` принимал любой `id` (подмена результата) и хранил 200×2 МБ без бюджета | `server/evalmv.js` | `setResult` требует id из `sent` (404) и совпадения игры (409); общий бюджет `maxResultsBytes` (16 МБ) с вытеснением | `security-mod-087`, `mv-eval`, `inspector-security-087` | DONE |
| F-03 | Medium | Экспорт→импорт снимков терял variables/switches/items (map-формат vs массивы); строки без лимита | `server/cheathist.js` | `normalizeStateInput` понимает оба формата; строка > 4000 отбрасывается с `truncated:1`, бюджет снимка 1.5 МБ; `saveSnap(opts)` с `source/auto/stateId/target`, авто-снимки вытесняются первыми | `security-mod-087` | DONE |
| F-04 | Medium | Нет серверного подтверждения/авто-снимка перед массовыми действиями (restore, пресеты) | `server/index.js` | Инспектор: снимок перед активацией/запуском события — всегда (клиент не отключает), `confirm:true` обязателен; `run-event` только текущая карта. Для legacy-restore/пресетов — без изменений (0.88) | `gameinspector-087`, `inspector-security-087` | PARTIAL |
| F-05 | Medium | Неполная валидация аргументов читов (`item.gain` без n, `actor.set level:null`, `switch.set 'false'`, объекты в `var.set`, `map.tp mapId`, `cheats/apply` без лимитов) | `server/index.js` | `cheatArgError` расширен; `cheats/apply` — 200×2000; новые act-действия валидируются | `inspector-security-087`, `cheat-act-086` | DONE |
| F-06 | Medium | Не-strict `readBody` на импортах рвал сокет вместо 413 | `server/index.js` | strict-чтение (256 КБ инспектор/акт, 512 КБ пресеты/cheats, 4 МБ импорты) + верхний catch отдаёт 413 `too_large` | `inspector-security-087` | DONE |
| F-07 | Medium | varloc: нет лимитов длины/числа записей, `__proto__` терял запись | `server/varloc.js` | `orig ≤ 200`, лимит 20000 записей/язык, reject `__proto__/constructor/prototype`, `stats`/`removeUnused`; маршрут `/api/varloc/set` отдаёт отказ | `security-mod-087` | DONE |
| F-08 | Low-Med | Пресеты: `gameExe` без лимита, бюджет файла, `copy` включал импортный пресет; нет декларативных actions | `server/cheatpresets.js` | `gameExe ≤ 260`, бюджет 4 МБ, `copy` импортного → `source:'import', enabled:0`, `actions` (≤50, примитивы) и `kind` | `security-mod-087` | DONE |
| F-11 | Low | Маршруты инспектора: whitelist типов, длины, снимок, коды ошибок | `server/index.js` | `inspEntityTypes`, `conditionIds ≤ 64×50`, `name ≤ 80`, `readBody` 256 КБ strict, `inspFail` с кодами, `snapshot:true` всегда | `inspector-security-087` | DONE |
| F-09/F-10/F-12 | Low | GET-мост без exe, restore/результаты без привязки к exe, rate-limit | — | не менялось (риск низкий) | — | OPEN (0.88) |

### 2.2. MV/MZ-читы (аудит `087-mv.md`)

| Проблема / потребность | Файлы | Что сделано | Тест | Статус |
|---|---|---|---|---|
| Нет данных для карточки персонажа (база/плюс/бафф параметров, экипировка, навыки с usability, состояния с ходами, изучаемые навыки) | `server/cheatmv.js` | `inspectCode('actor')` (ленивая детализация через eval-очередь) + `inspectCode('mapLive')` (живые pageIndex/selfSwitches/erased/координаты событий текущей карты) | `inspect-mv-087` | DONE |
| Нет действий для навыков/состояний/экипировки | `server/cheatmv.js` | `skill.learn/forget`, `state.add/remove`, `equip.set` (через `changeEquip`/`canEquip`), `actor.recover`; ACTS 40→46 | `inspect-mv-087` | DONE |
| `switch.set` с `v:'false'` → true; прочие булевы через `!!` | `server/index.js` | серверная валидация `v ∈ true/false/0/1/'0'/'1'/'true'/'false'` | `inspector-security-087` | DONE |
| `map.toggleAllConditions` дублирует `toggleAllSelfSwitch`, нет `requestRefresh` | `server/cheatmv.js` | не менялось (не блокирует инспектор) | — | OPEN (0.88) |
| Снимок `mapEvents` без pageIndex/erased; GodMode два источника | `server/cheatmv.js` | заменено ленивым `inspectCode('mapLive')`; снимок не раздували | `inspect-mv-087` | DONE (через инспектор) |

### 2.3. RGSS / Ren'Py / NW.js (аудит `087-rgss-renpy-nw.md`)

| Проблема / потребность | Файлы | Что сделано | Тест | Статус |
|---|---|---|---|---|
| RGSS: только базовый снимок; нет карточек персонажа/карты/событий | `server/cheatrgss.js` | `inspectCode('actor'/'catalog'/'map'/'mapLive')` — Ruby-код с XP/VX/VX Ace-фолбэками; 6 новых act (`skill.learn/forget`, `state.add/remove`, `equip.set`, `actor.recover`) со `respond_to?`-ветками | `inspect-rgss-087` | DONE (юнит/статика; живой VX Ace — см. COMPATIBILITY) |
| RGSS: XP `params` пуст, `nextLevelExp` только при методе | `server/cheatrgss.js` | честные отсутствующие поля + warnings адаптера | `gameinspector-087` | DONE (ограничение движка) |
| Ren'Py: только переменные store; снимка живых данных нет у `cheatmv` | `server/gameinspector/adapters/renpy.js` | адаптер читает `renpyVars.snapshotFor(exe)`: переменные — list/entity; прочие возможности `false` + notes | `gameinspector-087` | DONE (ограничение движка) |
| NW.js: инспектор не поддерживается | `server/gameinspector/adapters/nwjs.js` | capabilities все false + notes | `gameinspector-087` | DONE (честный отказ) |
| Синхронные блокировки хуков (MV sync XHR, RGSS Net::HTTP 10/20 с, Ren'Py urlopen 10 с, execFileSync 20 с, автозапуск 20 с) | `hooks/*` | см. §2.5 | `perf-hooks-087` | PARTIAL (полностью асинхронные очереди — 0.88) |

### 2.4. UI (аудит `087-ui.md`)

| Проблема / потребность | Файлы | Что сделано | Тест | Статус |
|---|---|---|---|---|
| Нет интерактивного исследования объектов в MCenter | `public/inspector.js`, `public/inspector.css`, `public/app.js`, `public/index.html` | Вкладка «Инспектор»: 3 панели, карточка с `<details>`, условия, связи, предпросмотр карты/события/спрайта, действия, пресет; state-aware перемонтирование и `onSnapshot` без сброса выбора | `inspector-ui-087` | DONE |
| `#ccBody`-делегирование конфликтует с элементами инспектора | — | инспектор не использует `data-cc`, `#ccSearch`, `.cc-num`; свои `data-oti-*`/id | `inspector-ui-087` | DONE |
| `window.confirm` вместо модалки | `public/app.js` | `confirm` инспектора → `otConfirm` (Promise; inspector.js поддерживает оба вида) | `inspector-ui-087` | DONE |
| i18n новых строк | `public/i18n.js` | 119+11 ключей в EXTRA (en/ja/zh/hi), паритет пройден | `i18n` | DONE |
| Прочие UI-гонки (collOpen, fmLoad, ccHistLoad, select-тулбар) | `public/app.js` | не трогались | — | OPEN (0.88) |

### 2.5. Переводчик и производительность (аудит `087-translator-perf.md`)

| Что | Файлы | Что сделано | Тест | Статус |
|---|---|---|---|---|
| `translateInflight` без gameExe; алиас `exe` только в hookAuth | `server/index.js` | ключ с норм. exe; `gexe` используется везде | `inspector-security-087` | DONE |
| MV `bridgePost` execFileSync 20 с | `hooks/mv/ot_hook.js` | timeout 3 с | `perf-hooks-087` | DONE |
| MV автозапуск моста 20 с | `hooks/mv/ot_hook.js` | ping 1.5 с, цикл 6 с | `perf-hooks-087` | DONE |
| MV `overlayPush` — запрос на каждую строку | `hooks/mv/ot_hook.js` | коалесценция (1 в полёте + последний), дедуп | `perf-hooks-087` | DONE |
| MV кэш хука без потолка | `hooks/mv/ot_hook.js` | `CACHE_MAX=5000` FIFO | `perf-hooks-087` | DONE |
| RGSS `Net::HTTP` 10/20 с в игровом потоке | `hooks/rgss/ot_hook.rb` | 2/4 с; hello/mapper/ensure_bridge короче | `perf-hooks-087` | DONE (тайм-ауты) |
| RGSS `overlay_push` — `Thread.new` на строку | `hooks/rgss/ot_hook.rb` | один воркер + «последняя строка» | `perf-hooks-087` | DONE |
| RGSS `CACHE` без потолка, `copy_last` без тайм-аута | `hooks/rgss/ot_hook.rb` | 10000 + Timeout 2 с | `perf-hooks-087` | DONE |
| Ren'Py `urlopen(timeout=10)` в interaction | `hooks/renpy/ot_hook.rpy` | timeout 3 + cooldown 4 с неудачных | `perf-hooks-087` | DONE (тайм-аут) |
| Ren'Py `ot_overlay_push` синхронный | `hooks/renpy/ot_hook.rpy` | daemon-воркер + ячейка последней строки | `perf-hooks-087` | DONE |
| Ren'Py старт (ensure_bridge/selftest) | `hooks/renpy/ot_hook.rpy` | короче тайм-ауты | `perf-hooks-087` | DONE |
| NW.js автозапуск 20 с; fetch без тайм-аута | `hooks/nw/ot_hook.js` | 6 с; AbortController 15 с | `perf-hooks-087` | DONE |
| `batch.warmStrings` не отменялся | `server/batch.js` | `stopRequested` в обоих циклах; не-google ≤ 8 воркеров | `batch` | DONE |
| Полностью асинхронные очереди RGSS/Ren'Py/MV drawText; async-кэш trs; async-экстракторы | — | требуют смены шва перевода | — | OPEN (0.88) |

## 3. Новые возможности 0.87 (по ТЗ)

| Возможность | Файлы | Статус |
|---|---|---|
| Единая модель сущности, условия, связи, предпросмотр, адаптеры движков | `server/gameinspector/**` | DONE |
| HTTP API инспектора (`/api/inspector/*`, 10 маршрутов) + ассеты (иконки/спрайты) | `server/index.js` | DONE |
| Интерактивный инспектор MCenter (карточка, условия с активацией, связи, карта/событие, превью, действия, пресет) | `public/inspector.js`, `inspector.css` | DONE |
| Активация условий: план → подтверждение → снимок → штатные act → перепроверка | `gameinspector/index.js`, `server/index.js` | DONE |
| Связи: граф по реальным данным (условия/команды/классы/эффекты/обратный индекс карт) | `gameinspector/relationships.js`, `mvdata.js` | DONE |
| Автоперевод всего текста при запуске игры + продолжение незавершённого | `server/autotr.js`, `server/index.js`, `public/app.js` | DONE |
| Локализация имён инспектора (varloc) | `server/index.js` (deps.varlocLabel), `gameinspector` | DONE |
| История/снимки инспектора | `cheathist` (источник/авто), `gameinspector` | DONE |

## 4. Итог аудита

- Критичных ошибок запуска не найдено; 81/81 базовых тестов проходили.
- Закрыто 2 High и 6 Medium находок безопасности, 2 бага серверного кэша перевода,
  1 баг потери данных снимков, 4 базовых блокировки хуков; на этапе аудита добавлено 7 наборов
  тестов (88 всего), к финалу релиза 0.87 — 12 новых наборов, **93 набора**, все зелёные
  (финальный протокол — `docs/TEST-REPORT-087.md`, отчёт — `docs/REPORT-087.md`).
- Осознанно отложено в 0.88 — `docs/TODO-088.md` (полностью асинхронные очереди перевода
  RGSS/Ren'Py/MV drawText, async-кэш trs, legacy-confirm для restore/пресетов, rate-limit моста,
  XP/VX живые прогоны и пр.).
