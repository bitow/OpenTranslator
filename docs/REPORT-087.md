# OpenTranslator 0.87 — отчёт о выполненной работе

Дата: 01.01.2027. База: 0.86 (`c8c13da`), рабочая ветка `dev-087` (чекпоинт `416e4d1`),
среда: Windows 11, Node.js v24.19.0, npm-зависимостей нет.
Аудит исходного состояния и статусы правок — `docs/AUDIT-087.md`, аудит кода —
`docs/AUDIT-FIXES-087.md`, контракт инспектора — `docs/audit/087-inspector-design.md`,
протокол тестов — `docs/TEST-REPORT-087.md`, безопасность — `docs/SECURITY-REPORT-087.md`,
совместимость — `docs/COMPATIBILITY-087.md`, перенесённое — `docs/TODO-088.md`.

---

## 1. Общий результат

- Собран релиз 0.87: в MCenter появилась вкладка **«Инспектор»** — интерактивное
  исследование игровых объектов (персонажи, навыки, состояния, предметы, оружие, броня,
  карты, события, переменные, переключатели, классы, общие события), условий
  разблокировки, связей и действий через штатные API движка.
- Закрыты находки безопасности моста (`X-OT-Hook`, очередь eval, лимиты тел, валидация
  аргументов), ограничены задержки хуков, добавлен фоновый автоперевод всего текста
  при запуске игры.
- Исправлено ~50 находок аудита кода 01.01.2027 + 4 находки независимых тестов и
  живых прогонов (см. §4); плюс второй проход аудита — 14 групп находок
  (`docs/AUDIT-FIXES-087.md` § «Второй проход аудита», `tests/audit-fixes2-087.test.js`).
- Тесты: **93 набора**, итоговый прогон `node tests/run-all.js` — **93 passed, 0 failed**
  (было 81 в 0.86; добавлено 12 наборов).
- Живые прогоны 01.01.2027: RPG Maker MV, RPG Maker MZ, RPG Maker VX Ace (mkxp-z),
  Ren'Py, NW.js — см. `docs/COMPATIBILITY-087.md` §3, §6.

## 2. Что изменено (сводно)

| Область | Что |
|---|---|
| Инспектор (новое) | `server/gameinspector/**` (10 модулей, ~7 тыс. строк), `public/inspector.js` + `inspector.css`, вкладка «Инспектор» в `public/app.js`, HTTP `/api/inspector/*` (10 маршрутов) в `server/index.js` |
| Читы MV/MZ | `server/cheatmv.js`: `inspectCode('actor'/'mapLive')`, 6 новых действий (`skill.learn`, `skill.forget`, `state.add`, `state.remove`, `equip.set`, `actor.recover`), ACTS 40→46 |
| Читы RGSS | `server/cheatrgss.js`: `inspectCode('actor'/'catalog'/'map'/'mapLive')` с XP/VX/VX Ace-фолбэками, 6 новых действий, исправления аудита |
| UI MCenter | «Переменные»: фильтр по типу значения, пакетное редактирование, кнопка перехода в инспектор; инспектор: правка локализации из карточки, секция «История изменений», `OTInspector.select`; i18n-ключи новых строк (en/ja/zh/hi) |
| История/снимки/пресеты/локализация | `cheathist` (оба формата state, лимиты, авто-снимки), `cheatpresets` (декларативные actions, лимиты), `varloc` (словарь хинди, лимиты, защита прототипов) |
| Безопасность моста | `hookAuthFor`, `X-OT-Hook` в CORS, OPTIONS-preflight, `/api/game/font` в bridge, `evalmv.setResult` (404/409/бюджет), strict `readBody` + 413, `cheatArgError` |
| Переводчик/хуки | `server/autotr.js` (автоперевод при запуске), тайм-ауты и коалесценция в `hooks/{mv,rgss,renpy,nw}`, `batch.js` (стоп, параллельность), ключ кэша перевода с exe |
| Версия/доки | `package.json` 0.87, README(.ru), CHANGELOG(.ru), `tests/version-consistency.test.js`, `docs/*-087.md`, `docs/TODO-088.md` |

## 3. Что реализовано (новые возможности)

### 3.1. Инспектор игровых объектов (ядро 0.87)
- Единая модель сущности: `id, type, engine, name, originalName, localizedName, description,
  icon, image, parameters, children, conditions, unlockRequirements, currentState,
  availableActions, source, supported, warnings` (`server/gameinspector/entity.js`).
- Условия: единая модель (`server/gameinspector/conditions.js`) — switch, variable,
  self_switch, item, actor, gold, skill, state, level, unknown; `met/current/required/
  activatable/action/reason/source`; разбор условий страниц и команд событий MV/MZ (коды
  111, 121, 122, 125, 126–129, 117, 355/655) и RGSS-страниц.
- Связи: граф `server/gameinspector/relationships.js` — только реальные ссылки
  (`exact`), предположения помечаются `assumed`; обратный индекс использований
  переменных/переключателей/предметов (`mvdata.usages`).
- Предпросмотр: `server/gameinspector/preview.js` — активная страница, сводка команд,
  «скрипт — не исполняется»; ничего не исполняет.
- Адаптеры: `mv.js` (полный), `mz.js` (обёртка), `rgss.js` (XP/VX/VX Ace), `renpy.js`
  (только переменные store), `nwjs.js` (честный отказ); capabilities — реальные.
- HTTP API: `caps`, `list`, `entity`, `relations`, `preview`, `check`, `activate`,
  `run-event`, `preset`, `asset` (только same-origin, strict body 256 КБ).
- Активация условий: план (`confirm:false` — только показать) → подтверждение →
  снимок (сервер всегда) → штатные act-коды → перепроверка по свежему снимку;
  `ok:true` только если нет ошибок И условия стали `met:true`.
- UI: 3 панели (категории / список с поиском / карточка), раскрывающиеся `<details>`
  (параметры, дочерние, условия, связи, история, действия), карта — сетка с выбором
  событий, спрайт с направлением и анимацией, страницы событий, предпросмотр,
  «Выполнить доступные условия», «Проверить условия», «Сохранить как пресет»,
  «Запустить в игре» (с подтверждением).

### 3.2. MCenter
- Вкладка «Переменные»: фильтр по типу значения (`all|num|str|empty`), пакетное
  редактирование (выбор чекбоксами, «Установить выбранным», «Прибавить», подтверждение,
  итог «применено/ошибок/пропущено»), кнопка «Инспектор» в строке.
- Фавориты (★), быстрые ±1/±10, поиск по id и имени — из 0.86.
- Инспектор: `OTInspector.select(type,id)` из других вкладок; правка перевода имени из
  карточки (`varlocSet`/`varlocReset`, «Открыть в локализации»); история изменений.

### 3.3. Автоперевод при запуске
- `server/autotr.js`: фоновая задача после `POST /api/launch` (флаг
  `autoTranslateOnLaunch`, по умолчанию on), состояние `data/autotr/<sha1>.json`,
  продолжение прерванного, `/api/autotr/start|stop|status`, индикатор в шапке UI.

### 3.4. Прочее
- Токен `X-OT-Hook` (мягкая схема) — для MV/MZ, RGSS, Ren'Py, NW.js; OPTIONS-preflight.
- Ограничения задержек хуков (MV 3 с, RGSS 2/4 с, Ren'Py 3 с + cooldown 4 с, NW 15 с),
  коалесценция overlay-push, потолки кэшей.

## 4. Исправленные ошибки

### 4.1. По аудиту кода 01.01.2027 (~50 находок; полный список — `docs/AUDIT-FIXES-087.md`)
Критичные: `--launch` падал `ReferenceError: hookTokenFor`; OPTIONS-preflight bridge-путей
получал 403 после первого токена; `/api/game/font` не в `BRIDGE_OPEN_PATHS`; batch-запуск
не передавал `OT_HOOK_TOKEN`; NW.js-хук не слал токен; Ren'Py-хук `dict()`/`list()` в
пространстве имён игры; RGSS `gain_exp` в VX (арность); `.locres` v0/v1 hash; `xp3`
MZ-префикс; `mergePatchXp3`; i18n переводила данные игры.

### 4.2. Найдено независимыми тестами §17 и живыми прогонами (исправлено в этой сессии)
| # | Находка | Файл | Исправление | Тест |
|---|---|---|---|---|
| 1 | Результат act-кода, пришедший объектом `{ok:false,error}` (так отвечает настоящий MV/MZ-хук), считался успешным (`applied++`) → инспектор мог написать «Условия выполнены» при реальной ошибке | `server/index.js` (`applyInspectorActs`) | `{ok:false}`-объект → `ok:false, status:'execution_error'`, `failed++` → `partial:true` | `inspector-security-087` (result-failure) |
| 2 | `activate`/`run-event` на неподключённой игре (хук не опрашивает очередь) ждали 8-секундный таймаут на каждый act | `server/index.js` (`applyInspectorActs`), `server/gameinspector/index.js` | быстрая проверка LiveRegistry (12 с) → `{ok:false, status:'game_not_connected'}`; status пробрасывается из `activate`/`runEvent` | `inspector-security-087` |
| 3 | `/api/inspector/entity` принимал id > 9999 и отвечал `not_found` вместо `invalid_input` | `server/index.js` (`inspNum`: диапазон 1..9999) | 400 `invalid_input` | `inspector-security-087` |
| 4 | `/api/inspector/entity?type=event&id=1` без `mapId` → HTTP 200 с `ok:false` вместо 400; то же для `relations` | `server/index.js` | 400 `invalid_input` «нужен mapId» | `inspector-security-087` |
| 5 | **Ren'Py (живой прогон):** карточка переменной store недоступна из HTTP API — маршрут пропускал только числовой id → 400 «нужен положительный id» (список переменных при этом работал) | `server/index.js` (entity/relations: для Ren'Py-переменной id-строка передаётся адаптеру) | 200, `ok:true`, значение из снимка | `inspector-renpy-087` + повторный живой прогон Ren'Py |
| 6 | **`/api/cheat/act` (все читы):** ошибка действия объектом `{ok:false,error}` в `result` (так отвечает MV/MZ-хук, например `changeEquip не применён (слот #0)`) возвращалась как `ok:true, status:'ok'` и писалась в историю как успешная | `server/index.js` (`/api/cheat/act`) | `result.ok === false` → `ok:false, status:'execution_error'`, в историю `ok:false` | `inspector-security-087` (cheat/act result-failure) |
| 7 | **RGSS (живой прогон VX Ace):** `equip.set` возвращал `ok:true`, хотя экипировка не менялась — VX/VX Ace `change_equip` молча ничего не делает, если предмета нет у отряда | `server/cheatrgss.js` (`rbEquipSet`) | сверка фактического слота с запрошенным → `ok:false, error:'экипировка не применена …'` | `inspect-rgss-087` |
| 8 | **UI автоперевода (найдено при проверке требования «полный перевод при запуске»):** после `▶ Запустить` статус опрашивался по id записи библиотеки (`lb.dataset.launch`), а `/api/autotr/status` ищет задачу по exe → строка «нет задачи», прогресс не обновлялся | `server/index.js` (`/api/launch` теперь отдаёт `exe`), `public/app.js` (`showAutoTr(r.exe || …)`) | статус и прогресс идут по exe | `autotr-087` (§7) + живой прогон |

## 5. Что сделали субагенты (волна 01.01.2027)

| Субагент | Зона | Результат |
|---|---|---|
| A (аудит архитектуры) | весь проект | `docs/AUDIT-087.md`, `docs/audit/087-*.md` (6 отчётов: ядро/безопасность, MV, RGSS/Ren'Py/NW, переводчик/производительность, UI, контракт инспектора) |
| B (MV/MZ и MCenter) | `server/cheatmv.js` | `inspectCode(actor/mapLive)`, 6 новых act-действий, ACTS 46; `tests/inspect-mv-087.test.js` |
| C (RGSS) | `server/cheatrgss.js` | `inspectCode(actor/catalog/map/mapLive)` + 6 действий с XP/VX/VX Ace-фолбэками; `tests/inspect-rgss-087.test.js` |
| D (Ren'Py/NW.js) | адаптеры `renpy.js`, `nwjs.js` | переменные store; честные capabilities/notes |
| E (исследователь объектов) | `server/gameinspector/**` | модель сущности, условия, связи, предпросмотр, адаптеры, фасад; `tests/gameinspector-087.test.js` (845 проверок) |
| F (история/снимки) | `server/cheathist.js` | оба формата state, лимиты, авто-снимки, diff; тесты `security-mod-087` |
| G (пресеты) | `server/cheatpresets.js` | декларативные `actions` (≤50), лимиты, копия импортного безопасна |
| H (локализация) | `server/varloc.js` | словарь хинди (140 PHRASES + 68 TOKENS), лимиты, защита прототипов, stats/removeUnused |
| I (переводчик) | `server/index.js`, `server/batch.js`, хуки | ключ inflight с exe, `gexe` везде, тайм-ауты/коалесценция хуков, стоп batch |
| J (UI/UX) | `public/inspector.js|css`, `public/app.js`, `i18n.js` | вкладка «Инспектор», 3 панели, карточки, карта, условия, действия; в этой сессии — фильтр типов/пакетное редактирование переменных, правка локализации из карточки, секция «История изменений» (`tests/inspector-mcenter-087.test.js`) |
| K (безопасность) | `server/index.js`, `evalmv.js`, `varloc.js`, `cheatpresets.js`, `cheathist.js`, хуки | находки F-01…F-11, `docs/SECURITY-REPORT-087.md` |
| L (тестирование, независимо) | `tests/inspector-matrix-087.test.js`, `tests/inspector-security-087.test.js` | 661 + 177 проверок; 7 находок (§4.2) |
| Живой стенд (эта сессия) | реальные игры MV/MZ/VX Ace, Ren'Py, NW.js | `docs/COMPATIBILITY-087.md` §3, §6; находка Ren'Py (§4.2 #5) |

## 6. Изменённые файлы (≤ 0.87)

Отслеживаемые (изменены): `hooks/mv/ot_hook.js`, `hooks/nw/ot_hook.js`, `hooks/renpy/ot_hook.rpy`,
`hooks/rgss/ot_hook.rb`, `public/app.js`, `public/i18n.js`, `public/index.html`,
`server/batch.js`, `server/cheathist.js`, `server/cheatmv.js`, `server/cheatpresets.js`,
`server/cheatrgss.js`, `server/config.js`, `server/evalmv.js`, `server/index.js`,
`server/varloc.js`, `package.json`, `README.md`, `README.ru.md`, `CHANGELOG.md`,
`CHANGELOG.ru.md`, `tests/version-consistency.test.js`, `tools/check-release.js`,
`tests/check-release.test.js`, `tests/security-mod-087.test.js` и др.

Новые файлы (репозиторий): `server/autotr.js`, `server/gameinspector/{index,entity,conditions,
relationships,preview,mvdata}.js`, `server/gameinspector/adapters/{index,mv,mz,rgss,renpy,nwjs}.js`,
`public/inspector.js`, `public/inspector.css`; доки `docs/AUDIT-087.md`, `docs/AUDIT-FIXES-087.md`,
`docs/audit/087-*.md` (6), `docs/REPORT-087.md`, `docs/TEST-REPORT-087.md`,
`docs/SECURITY-REPORT-087.md`, `docs/COMPATIBILITY-087.md`, `docs/TODO-088.md`.

Новые тесты (12 наборов): `autotr-087`, `gameinspector-087`, `inspect-mv-087`,
`inspect-rgss-087`, `inspector-ui-087`, `perf-hooks-087`, `security-mod-087`,
`inspector-matrix-087`, `inspector-mcenter-087`, `inspector-security-087`,
`inspector-renpy-087`, `audit-fixes2-087`.

## 7. Статус каждой функции 0.87 (§20 ТЗ)

| Функция | Реализовано | Авто-тесты | Живая игра | Ограничения |
|---|---|---|---|---|
| Инспектор: персонажи (параметры, навыки, состояния, экипировка, действия) | ✅ | ✅ 845+661+177 | ✅ MV, MZ, VX Ace | XP/VX — только М; экипировка недоступного предмета требует выдачи (делается автоматически) |
| Инспектор: навыки/состояния как объекты | ✅ | ✅ | ✅ MV/MZ/VX Ace (entity) | эффекты/особенности — сырыми параметрами, если итог не вычислим |
| Инспектор: карта и события (страницы, графика, условия, предпросмотр) | ✅ | ✅ | ✅ MV, MZ, VX Ace | симуляция движения по маршруту — нет (T-07) |
| Инспектор: условия разблокировки (9 типов, AND) | ✅ | ✅ | ✅ (переменная MV, self-switch MZ, предмет VX Ace) | скрипт-условия → «Требует выполнения игрового события» |
| Инспектор: активация условий (план → снимок → act → перепроверка) | ✅ | ✅ | ✅ MV, MZ, VX Ace; откат снимком | self-switch не входит в снимок (T-11) |
| Инспектор: запуск события в игре | ✅ | ✅ (confirm, только текущая карта) | не запускался (шаг не входил в прогон) | только текущая карта |
| Инспектор: связи/граф | ✅ список рёбер | ✅ | ✅ MV/MZ/VX Ace | визуального графа нет (T-07) |
| Инспектор: предпросмотр 355/655 не исполняет скрипты | ✅ | ✅ | ✅ (note в ответе) | — |
| Инспектор: локализация имён | ✅ | ✅ | ✅ (имена из System.json/локали) | перевод — по varloc (словарь/авто) |
| Инспектор: история изменений в карточке | ✅ | ✅ статика | ✅ (history в ответе API) | — |
| Инспектор: пресет из условий | ✅ | ✅ | ✅ (сохранён/удалён) | редактирование пресета из карточки — T-08 |
| MCenter: переменные (фильтр типов, пакетное редактирование, переход в инспектор) | ✅ | ✅ статика | — (UI-прогон не выполнялся) | — |
| Автоперевод при запуске + продолжение | ✅ | ✅ `autotr-087` (§1–7) | ✅ MV: 1168 строк, launch → stop → «перезапуск» → `resumed:true` → `completed:true` 1168/1168, повторный запуск `{complete:true}` | для krkr/wolf/other — `skipped:'engine'`; во время пакетной очереди — `skipped:'batch'` |
| Безопасность моста (токен, preflight, лимиты) | ✅ | ✅ hook-token / security-mod / inspector-security | ✅ (живые хуки шлют токен) | мягкая схема; rate-limit — T-03 |
| Ограничения задержек хуков | ✅ | ✅ perf-hooks-087 | ✅ (хуки работают) | полностью асинхронные очереди — T-01 |
| Ren'Py: инспектор переменных | ✅ | ✅ `inspector-renpy-087` | ✅ (11 переменных, entity по имени) | только простые переменные store |
| NW.js: честный отказ | ✅ | ✅ | ✅ (caps все false) | — |
| XP/VX: инспектор | ✅ (код) | ✅ М | ❌ нет подходящей игры | ограничено средой (T-02) |

## 8. Как работает просмотр персонажей (§5.4)

1. `GET /api/inspector/list?type=actor` — список из `Actors.json` + живой снимок (имя, класс, уровень).
2. `GET /api/inspector/entity?type=actor&id=N` → адаптер собирает: `parameters` (level, exp,
   nextExp, hp/mhp, mp/mmp, tp/mtp, ATK/DEF/MAT/MDF/AGI/LUK и др. — с полями
   `base/plus/buff/final` там, где движок их отдаёт; если движок отдаёт только итог —
   показывается только итог), `children`: `skills` (изученные и все навыки с usability),
   `states` (активные/доступные, ходы), `equips` (слоты: kind/equipId/name/icon/picon),
   `learnableSkills` (из `Classes.json` → learnings). Всё живое — через `inspectCode('actor')`.
3. Карточка UI: секции «Параметры», «Дочерние объекты» (Навыки/Состояния/Экипировка),
   «Условия», «Связанные объекты», «История изменений», «Действия».
4. Действия — только штатными act-кодами: `skill.learn/forget`, `state.add/remove`,
   `equip.set` (через `Game_Actor.changeEquip`; если предмета нет у партии — `item.gain`
   и повтор), `actor.set` (level/exp/hp/mp/tp по whitelist), `actor.recover`, `actor.party`.
   После каждого действия карточка перечитывается (`reloadState` + entity).

## 9. Как работают навыки и состояния (§5.5–5.6)

- Самостоятельные сущности `type=skill|state`: описание, иконка, MP/TP-стоимость, тип,
  эффекты (коды движка как есть), особенности (traits), список изучающих (`learners` из
  классов) и кого обучает; `conditions` — требования изучения (level + `learn_requires`
  к навыкам-предпосылкам); каждое условие — с переходом к переменной/переключателю и кнопкой
  активации, если оно активируемо.
- Состояния: эффекты/особенности — сырыми параметрами (итоговые множители не выдумываются,
  если движок их не отдаёт), `activeOn` (кто под состоянием), иммунитеты.

## 10. Как работает исследование карт и событий (§6)

- Карта: `entity map` — размер, тайлсет, список событий (id/имя/x/y/страниц/активная),
  позиция игрока, `liveEvents`; UI рисует сетку (упрощение при больших картах), клик по
  событию открывает карточку, кнопка «Запустить в игре» (только текущая карта, confirm).
- Событие: `entity event` (mapId+eventId) — все страницы, активная страница (из `mapLive`),
  графика (characterName/index/direction/pattern), триггер, `conditions`, команды
  (сводка; 355/655 — «скрипт — не исполняется»), `currentState` (pageIndex, x/y, erased, selfSwitches).
- Предпросмотр: `preview` — последовательность страниц, условия каждой, активная страница;
  переключение страниц в UI (без изменений игры), анимация спрайта/направление.
- Реальное выполнение: `run-event` (`map.eventStart`) — только текущая карта, `confirm:true`,
  снимок, перепроверка live-состояния события.

## 11. Как определяются условия разблокировки (§6.5, §8)

- MV/MZ: статический разбор `pages[].conditions` (switch1/2, variable, selfSwitch, item,
  actor) + разбор команд страниц (111-ветвления с типами switch/variable/self switch/item/
  actor/gold/skill/state/level, 121/122/125/126–129, 117, 313, 318, 355/655 как unknown).
  Для каждой — `current`, `required`, `met` (по живому снимку/`mapLive`), `activatable`,
  `action` и `reason` (`require_game_event`, `not_current_map`, …).
- RGSS: `@condition` страницы (`switch1_valid/…`), команды страницы, `$game_self_switches`,
  живые данные через `inspectCode('mapLive')`.
- Логика AND: страница активна, когда выполнены ВСЕ её условия (как в движке); условия
  команд — как условия ветвления.
- Если условие — скрипт или динамика, оно помечается `type:'unknown'`, `activatable:false`,
  `reason:'require_game_event'`; ничего не исполняется и не обходится.

## 12. Как активируются условия (§6.6)

Кнопка «Выполнить доступные условия» → `POST /api/inspector/activate {target, conditionIds,
confirm:false}` → план: список `{act, args, описание}` (switch.set / var.set /
map.eventSelfSwitch / item.set / gold.set / actor.party / actor.set{level} / skill.learn /
state.remove), что именно изменится, исходные и новые значения, что пропущено и почему
(не на текущей карте / требует игрового события / не поддерживается). Пользователь
подтверждает → `confirm:true` → сервер сам делает снимок «Инспектор: …», ставит штатные
act-коды в очередь, ждёт результаты, перечитывает состояние и пересчитывает условия
(`recheck`). `ok:true` — только если ошибок нет И условия стали `met:true`; иначе
`ok:false, partial:true` и показывается, какие условия не выполнены. «Проверить условия» —
`POST /api/inspector/check` без изменений.

## 13. Ограничения, оставшиеся в 0.87

- Симуляция движения события по маршруту, визуальный граф зависимостей, ленивая загрузка
  children — нет (T-07).
- Self-switch не входит в снимок состояния (как и в снимках читов 0.86) — откат снимком
  не возвращает self-switch (T-11).
- XP/VX живьём не проверены (нет подходящих игр), Ren'Py — только переменные, NW.js —
  инспектор недоступен.
- Полностью асинхронные очереди перевода в хуках — не сделаны (тайм-ауты/коалесценция
  есть, T-01).
- Legacy-пути restore/пресетов без серверного `confirm`; rate-limit моста нет (T-03, T-04).
- Живой браузерный UI-прогон вкладки «Инспектор» не выполнялся (UI проверен статическими
  тестами и HTTP-прогонами).

## 14. Задачи, перенесённые в 0.88

`docs/TODO-088.md`: T-01 асинхронные очереди хуков; T-02 живые XP/VX; T-03 rate-limit и
жёсткий токен; T-04 серверный confirm для legacy; T-05 UI-гонки из 0.86-бэклога;
T-06 оставшиеся находки аудита кода; T-07 расширение инспектора (lazy, граф, маршруты);
T-08 редактирование пресетов из инспектора; T-09 объекты/массивы в переменных; T-10
DataEdit/MapEx для RGSS; T-11 self-switch в снимках; T-12 «почему заблокировано» для всех
событий карты списком.
