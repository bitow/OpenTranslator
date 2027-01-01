# OpenTranslator 0.89 — аудит MCenter / инспектора (готовность к 0.90)
> **Статус:** это снимок базового кода 0.89, сделанный до реализации 0.90. Находки
> ниже описывают состояние 0.89; что реализовано и что осталось — см.
> `docs/REPORT-090.md` и `docs/TODO-090.md`.


Дата: 01.01.2027. Ветка `dev-090` (база — релиз 0.89, коммит `d5a0b7c`). Node v24.19.0.
Объём: `server/gameinspector/**` (index 740, entity 729, conditions 876, relationships 154, preview 381, mvdata 307,
asset 25), `adapters/` (mv 1822, rgss 1285, renpy 147, nwjs 34, mz 4), `server/cheatmv.js` 2821, `server/cheatrgss.js`
3492, `server/index.js` 4924, `public/inspector.js` 2388, `public/app.js` 7768.
Метод: чтение кода подсистем инспектора/MCenter, прогон 8 наборов тестов, сверка с требованиями 0.90, `docs/TODO-088.md`
(T-07..T-12) и `docs/audit/087-inspector-design.md`. Код не изменялся; создан только этот файл.
Стенд: `node tests/<name>.test.js` — все 8 проходят: `gameinspector-087` (845 проверок), `inspect-mv-087`,
`inspect-rgss-087`, `inspector-matrix-087` (661), `inspector-security-087` (177), `inspector-mcenter-087`,
`inspector-renpy-087`, `inspector-ui-087`.
Приоритеты: P0 — блокер требований 0.90; P1 — важно (неверные/неполные данные, риск для игры/пользователя); P2 — улучшения.

## 1. Что уже реализовано

**Ядро (`server/gameinspector/`).**
- Фасад `createInspector(deps)`: `caps` index.js:279, `list` :309, `entity` :334, `relations` :373, `preview` :414,
  `check` :431, `activatePlan` :451, `activate` :469, `runEvent` :575, `savePreset` :670; контекст и свежий снимок
  `mkCtx` :168-212; валидация ID :23-34, :214-237.
- План активации (декларативные действия белого списка, `from → to`, `skipped.reason`) index.js:107-133; подтверждение/
  снимок/перепроверка/частичный отказ :469-573; запуск события только текущей карты + снимок + `liveEvent` :575-668;
  пресет из условий :670-722.
- Модель сущности `makeEntity` entity.js:81-112 (id, type, engine, name/originalName/localizedName, description, icon,
  image, parameters, children, conditions, unlockRequirements, currentState, availableActions, source, supported,
  warnings); маркеры `static/live/calculated` :45-52; `pruneEmpty` :31-42; `childSummary` :117-133; `param` :136-150;
  расшифровка эффектов/особенностей :155-188.
- Персонаж `buildActorEntity` entity.js:209-583: уровень/опыт/nextExp/HP/MP/TP/inParty, класс, param0..7 с
  base/plus/buffRate/final (:301-328), навыки с learned/usable (:330-408), состояния с ходами (:410-435), экипировка
  (:437-472), изучаемые навыки класса + условия «Уровень ≥ N» `calculated` (:474-530), `currentState` :532-547,
  8 действий :549-558.
- Событие `buildEventEntity` entity.js:592-713: все страницы (условия, триггер, графика, команды), активная страница
  (mapLive приоритетнее расчёта), x/y/erased/selfSwitches, 5 действий только для текущей карты :682-688.
- Условия: `makeCondition` conditions.js:51-71; живой контекст `liveFromSnapshot` :177-251; `mapLiveIndex` :80-173;
  `evalCondition` (switch/variable/item/weapon/armor/actor/gold/level/skill/state/self_switch) :314-386;
  `conditionsAllMet` :411-415; `canonConditions`/`parsePageConditions` :433-622 (скриптовые → `unknown`,
  `requires_game_event`); `parseCommands` (121/122/123/111/117/125-129/313/318/311-326/319/321/201) :708-867.
- Связи: `Graph` (дедупликация, MAX_NODES 400 / MAX_EDGES 600, `truncated`) relationships.js:12-92; рёбра условий :96-110,
  команд :135-149, подписи `refLabel` :112-131.
- Предпросмотр: `decodeCommand` (~150 кодов) preview.js:110-259 (355/655 — «скрипт — не исполняется», маршрут
  505/509 `moveLineText` :99-106); `pageSummary` :265-321 (команды ≤ 500); `activePageState` :365-375.
- Статика MV/MZ `MvData`: белый список, ≤ 40 МБ, кэш (mtimeMs,size) mvdata.js:19-99; `map(id)` :131-138; обратный
  индекс `index()` (≤ 2000 карт, ≤ 200 ссылок/id) :170-263, `usages` :267-273.
- Картинки `asset.js` (корень/`www/`, `.rpgmvp`/`.png_`, дешифровка PNG по сигнатуре) :14-23; маршрут
  `/api/inspector/asset` (песочница ФМ, sniffMime, nosniff, ≤ 8 МБ) server/index.js:4052-4078.

**Адаптеры и код в игре.**
- MV/MZ `adapters/mv.js`: capabilities :36-52; `list` :287-418; `entity` :1794-1813 (actor :451, skill :646, state :750,
  item/weapon/armor :835, class :882, common_event :920, switch/variable :971, map :1010, event :1133); `conditionsFor`
  :1225-1287; `preview` :1292-1388; `relations` :1447-1740; `liveEvent` :1759-1788; `runInspect`/`loadMapLive` :208-239.
- RGSS `adapters/rgss.js`: capabilities :377-392; `list` :394-519; `entity` :521-717 + `shallowEntity` :1041-1281;
  `relations` :719-850; `preview` :852-925; `conditionsFor` :927-984; `liveEvent` :986-1006; каталог из игры :119-133.
- Ren'Py — только переменные store renpy.js:59-134; NW.js — честный `unsupported` nwjs.js:12-34; MZ = `makeMvAdapter('mz')`.
- MV/MZ: `inspectCode('actor')` cheatmv.js:855-1058 (params base/plus/buffRate, skills с `usable`, states с ходами,
  equips с kind, learnable), `inspectCode('mapLive')` :1061-1136 (x/y/direction/pageIndex/erased/selfSwitches);
  `actCode` + `ACTS` (48 действий, в т.ч. skill.learn/forget, state.add/remove, equip.set, actor.recover,
  map.eventStart/SelfSwitch/Erase/Move) :1262-2810; `actStatus` :2815.
- RGSS: `inspectCode` (`actor`/`catalog`/`map`/`mapLive`) cheatrgss.js:3361-3382; `GENERATORS` (+6 действий инспектора)
  :3384-3430; `ACTS` :3432; `UNSUPPORTED` (DataEdit write/MapEx…) :3439-3451; `actStatus` :3461.
- HTTP: `/api/cheat/act` + `cheatArgError` server/index.js:3572-3652, :3653-3722; история/снимки :3745-3893.
- Маршруты инспектора server/index.js:3898-4081: caps :3922, list :3927 (limit ≤ 500), entity :3935 (event только
  mapId+eventId; Ren'Py id-строка), relations :3963, preview :3979, check :3987, activate :3996 (без confirm — план,
  с confirm — `snapshot:true` принудительно :4009), run-event :4011 (`confirm_required`, `page` 0-based :4018-4030),
  preset :4032, asset :4052; тело ≤ 256 КБ :3916.

**UI (`public/inspector.js`, `public/app.js`).**
- Три зоны: категории/поиск+список/карточка :19-31, 299-310, 1306-1383; 11 категорий; поиск (debounce 250 мс) :2229-2240;
  список limit=300 :1493-1522; переходы между сущностями :1613-1669; внешний `select` :1673.
- Карточка: имя/тип/ID/движок/карта, оригинал/локализация + правка :1331-1344; описание; бейджи источника :1346-1351;
  warnings :1352; тулбар «Проверить условия / Выполнить доступные условия / Сохранить как пресет» :1359-1363; секции
  Параметры (value/base/plus/buffRate/final) :709-745, Дочерние (≤ 100/группу) :692-706, Условия :478-529, 748-757,
  Связи :773-807, История :872-893, Действия :1101-1110.
- Событие: вкладки страниц, кликабельные условия, спрайт/направление/анимация, команды с отступами (шаблоны
  `I18N.cmd` :1272), запуск выбранной страницы :1200-1298; карта: сетка, метки событий, игрок :1148-1197.
- Редактор персонажа: уровень/опыт/HP/MP :976-983; навык :986-988; состояние :991-993; экипировка :994-1016;
  восстановить :1019-1021; партия :1022-1025; каталоги :1525-1547; после действия `reloadState` +
  `loadEntity({silent:true})` :1699-1724.
- Активация: план → диалог from→to → confirm → `confirm:true, snapshot:true` → recheck :1976-2054; одиночное условие
  :1941-1974; правка условий на месте :1908-1940; запуск события с подтверждением :2094-2141; живое обновление по
  снимку (350 мс, silent) :2262-2276, app.js:6605-6616.
- MCenter: вкладка «Инспектор» app.js:4978, 5404-5405; монтирование и ctx :5277-5332; переход из таблиц :5166-5177.

## 2. Находки и пробелы

### P0 — блокеры требований 0.90
1. **Интерактивный граф зависимостей отсутствует.** inspector.js:773-807 — плоский список рёбер (≤ 60); сервер отдаёт
   одноуровневую «звезду» (mv.js:1447-1740, rgss.js:719-850), `Graph` без обхода (relationships.js:28-92). Нет узлов-
   карточек, зума/панорамы, выделения связанных, поиска/фильтров по типам и видам связей, глубины, обратного поиска,
   защиты от циклов. → `GET /api/inspector/graph` (BFS с `visited`, depth/direction/kinds/types/certainty/q) + SVG/Canvas-
   модуль в `public/inspector.js` (§5.1).
2. **«Почему недоступно?» по карте отсутствует.** Есть только условия выбранной страницы/объекта (inspector.js:478-529,
   748-757) и `POST /api/inspector/check` (index.js:3987-3995). Нет вердикта Доступно/Заблокировано/Неизвестно, сводки
   по событиям карты, перечня переключателей/переменных/self-switch/предметов, отдельного шага «Подготовить план
   активации» (план строится только внутри `activateAvailable` :1976-2054). → `/api/inspector/why`, `/why-map`, `planId`
   (§5.2); честность `unknown` для скриптов (conditions.js:612-620) сохранить.
3. **Редактор сложных переменных (JSON) отсутствует.** `var.set` отклоняет объекты/массивы (server/index.js:3607-3611),
   UI — только число/строка (app.js:7533-7546). Объектные значения попадают в снимок игры (cheatmv.js:486-489), но
   отбрасываются снимками истории (`prim` cheathist.js:167-169, :178, :192) → откат невозможен; в условиях сравниваются
   как `String(obj)` (conditions.js:256-282) → ложное `met:false` вместо `unknown`; в списке — `[object Object]`
   (mv.js:318). → act `var.json` + `/api/inspector/var-json*` (§5.3), сохранять объекты в снимках.
4. **Визуальный редактор событий отсутствует как редактор.** Есть read-only: сетка карты (inspector.js:1148-1197),
   страницы/условия/спрайт/команды/диалоги (inspector.js:1200-1298, preview.js:110-321), безопасный предпросмотр без
   скриптов, запуск страницы с подтверждением и записью в историю (index.js:575-668, 642-655). Нет редактирования
   команд/условий/страниц, маршрутов движения (симуляция `moveType` — T-07), переходов, отмены из карточки (откат —
   только вкладка «Снимки» MCenter, app.js:7110-7160). → модуль редактора поверх `preview/pageSummary`; запись — только
   новыми декларативными act'ами с confirm+snapshot+recheck.
5. **Единая карточка и классы данных — частично.** `makeEntity`/`sourceMarkers` (entity.js:81-112, :45-52) дают только
   `static/live/calculated`; нет `originalData`, «предположение/неизвестно/изменение пользователя/ожидает
   подтверждения», origin на уровне полей; `assumed` не выставляется никем (relationships.js:71). MCenter сохраняет
   собственные редакторы переменных/переключателей/предметов (app.js:5585+, 7480-7570) мимо инспектора (без плана,
   подтверждения, снимка, записей `inspector.*`). → поля `originalData/origin/userChanges/pending(planId, TTL)` в
   `makeEntity`; перевести правки MCenter на карточку.

### P1 — важно
6. **Параметры персонажа без разложения по механикам.** entity.js:301-328 — только base/plus/buffRate/final, `value`
   дублирует `final` (:324-325); нет бонуса оружия/брони/эффекта состояний. Движок не разделяет `paramPlus`
   (cheatmv.js:938) → считать по `$dataWeapons/$dataArmors.params` экипировки и traits состояний (21/22/31-34, 42) с
   `source:'calculated'` либо честно писать «не разделяется движком».
7. **В карточке персонажа нет бонусов (traits).** `buildActorEntity` (entity.js:209-583) не собирает traits актёра,
   класса и экипировки; `classEntity` их отдаёт (mv.js:898-899). → `children.traits` (актёр + класс + экипировка).
8. **Нет поля TP в редакторе персонажа.** inspector.js:976 — только level/exp/hp/mp, при этом `actorSet` (:1796) и
   `actor.set` (index.js:3644-3645) TP поддерживают. Требование «HP/MP/TP» в UI не выполнено.
9. **Иммунитеты не собираются.** `children.immunityItems` есть в подписях (inspector.js:46) и дизайне §3.2, но ни MV-,
   ни RGSS-адаптер его не формирует; trait 14 (иммунитет к состоянию) сворачивается только в строку traits состояния
   (mv.js:768). → собирать trait 14 у актёров/классов/экипировки/состояний.
10. **RGSS: связи «персонаж → навык» теряются.** rgss.js:821-827 делает `posInt(ref)` по `sa.skills`, хотя снимок RGSS
    хранит навыки именами (rgss.js:143-146, `refMatchesIdOrName` :147-160). → использовать `refMatchesIdOrName`.
11. **Обратный индекс MV устаревает.** `mvdata.index()` кэшируется по подписи из `MapInfos.json`, `CommonEvents.json` и
    mtime каталога (mvdata.js:174-188); правка `MapNNN.json` её не меняет → `usages`/`relations` отдают старые рёбра.
    → включить (имя, mtime, size) карт или сбрасывать кэш по mtime каталога данных и карт.
12. **Снимок перед активацией создаётся и без живого состояния.** index.js:490-496 при `ctx.snap=null` пишет пустой
    state (cheathist.js:151-160), UI рапортует «снимок создан» (inspector.js:2038-2039). → `status:'no_live_state'` до
    снимка/действий либо `snapshot.empty:true` с запретом отката.
13. **Нагрузка на игру.** Каждый снимок → `onSnapshot` → 350 мс → `loadEntity` (inspector.js:2262-2276, 1550-1610):
    3 запроса (entity+relations+preview) на снимок, причём сервер на каждый entity актёра/карты/события шлёт
    `inspectCode` в eval-очередь (mv.js:455, 1024, 1171, 1260; rgss.js:535). Нет кэша по `(exe,type,id,hash(snap))`,
    троттлинга, инвалидации, отмены (AbortController нет; только seq-фильтр inspector.js:1555, 1583). → серверный кэш с
    коротким TTL/ETag и инвалидацией по снимку, live-refresh по изменению хеша снимка, отмена устаревших fetch.
14. **История изменений покрывает не все типы.** `HIST_ACTS` (inspector.js:812-821): actor/variable/switch/item/weapon/
    armor/gold/event; для skill/state/class/map/common_event — всегда «Записей нет.». Записи `skill.learn`/`state.add`
    привязаны к id актёра (index.js:515-525). → фильтровать skill/state по `args.skillId/stateId`, class/map/common_event
    по `target`; писать канонический `target` в каждую запись.
15. **Нет пагинации.** `list` — только `limit` ≤ 500 и `truncated` (index.js:317; mv.js:289, 405-418; rgss.js:1009-1021);
    `offset/cursor` нет; UI просит `limit=300` (inspector.js:1504) и режет группы до 100 (:701). → `offset` + `total`
    + догрузка в списке.
16. **Обрезка связей без индикации.** Сервер ставит `truncated` (relationships.js:50, 75; index.js:409), UI его не
    показывает и режет рёбра на 60 (inspector.js:787). → показывать `truncated`, счётчики, «показать ещё».
17. **Мёртвые ветки MV-инспекции.** `cheatmv.inspectCode` знает только `actor` (:855) и `mapLive` (:1061), unknown →
    `null` (:1138); адаптер зовёт `'skill'|'state'|'event'` (mv.js:648, 752, 241, 1774) — всегда `unsupported` без
    предупреждения (mv.js:220-222, 458). Ленивой детализации нет (T-07). → реализовать виды в `cheatmv` или убрать
    вызовы и указать ограничение в `capabilities.notes`.

### P2 — улучшения и контрактные расхождения
18. `certainty:'assumed'` поддержан графом/UI (relationships.js:71; inspector.js:794-800), но ни один адаптер его не
    выставляет — «предполагаемые» связи неотличимы от «из событий» (требование 0.90).
19. Имя слота экипировки — эвристика `terms.equipTypes[slot+1]` (entity.js:452-458); `inspectCode('actor')` получает
    `actor.equipSlots()` (cheatmv.js:979-980), но не отдаёт `slotType` в `equips`.
20. `classId` в `parameters` использует `final` для названия класса (entity.js:298) — смешение значения и подписи.
21. `runEvent` UI читает `r.recheck.metAll` (inspector.js:2133) — в recheck runEvent его нет (index.js:626-640).
22. `activateOne` шлёт `snapshot:false` (inspector.js:1959), маршрут ставит `snapshot:true` (index.js:4009).
23. Ren'Py: ключ узла `rel.nodeKey('variable', 0).replace('0', name)` (renpy.js:127) — хрупко; нужно `'variable:'+name`.
24. RGSS `preview` не выставляет `live.pageUncertain` (rgss.js:905-911) в отличие от MV (mv.js:1361-1368); RGSS
    `common_event` не заполняет `conditions` (rgss.js:1270-1278), MV заполняет (mv.js:939-951).
25. `inspector.entity` не возвращает `history?` из контракта 0.87 (index.js:368-369); история тянется отдельно из UI
    (inspector.js:894-918), фильтр по 500 записям — на клиенте.
26. `/api/inspector/relations` не принимает depth/kinds/types/direction (index.js:3963-3977) — обратного поиска нет.
27. `cheatArgError` не валидирует JSON `doc.apply` (index.js:3572-3652): размер — телом 256 КБ, глубина — только в игре
    (`mergeDeep` depth 8, cheatmv.js:2734-2735). Ближайший аналог JSON-редактора — переиспользовать с серверной валидацией.
28. `mvdata.dataDir()` кэширует выбор `data`/`www/data` навсегда (mvdata.js:49-50), MvData в фасаде — по gameDir
    (index.js:140-157); `asset.js:20-23` расшифровывает только PNG — отметить ограничения в capabilities.

## 3. Матрица требований (0.90)

| Подтема | Состояние | Детали / чего не хватает |
|---|---|---|
| Единая карточка (тип, ID, имена, описание, действия, связанное, история) | частично | entity.js:81-112; исходных данных нет (P0-5); истории нет для skill/state/class/map (P1-14) |
| Классы данных (игра/расчёт/предположение/неизвестно/изменение пользователя/ожидает подтверждения) | частично | только static/live/calculated (entity.js:45-52); assumed не выставляется (P2-18); user/pending нет |
| Персонаж: уровень/опыт/HP/MP/TP | частично | entity.js:288-297; в UI нет TP (P1-8) |
| Персонаж: базовые/итоговые параметры + составляющие (база/оружие/броня/состояние/итог) | частично | base/plus/buffRate/final (entity.js:301-328); разложения по механикам нет (P1-6) |
| Персонаж: класс | есть | имя/ID (entity.js:253-254, 298-299); `actor.set classId` (index.js:3642), формы в UI нет |
| Персонаж: навыки/состояния/экипировка | есть | entity.js:330-472; действия inspector.js:986-1016 |
| Персонаж: бонусы / иммунитеты | нет | P1-7 / P1-9 |
| Персонаж: доступные навыки | есть | `usable` из `actor.canUse` (cheatmv.js:954-956; entity.js:379); UI не показывает `usable:false` |
| Персонаж: условия изучения навыков | есть | learnings класса + «Уровень ≥ N» (entity.js:474-530) |
| Действия: параметр/уровень, навык, состояние, экипировка | есть | inspector.js:970-1027 |
| Действие «восстановить исходное» | частично | только `actor.recover`; откат снимком — вне карточки (app.js:7110-7160) |
| Перечитывание данных игры после изменения | есть | inspector.js:1699-1724 |
| Инспекторы навыка/состояния/предмета (поля карточки) | частично | mv.js:646-880; rgss.js:1084-1228; нет истории (P1-14), ленивой загрузки (P1-17) |
| Интерактивный граф | нет | P0-1 (только список рёбер inspector.js:773-807) |
| «Почему недоступно?» (события карты, вердикты, условия, переключатели/переменные/self-switch/предметы) | частично | условия выбранной страницы + check; по карте нет (P0-2); скрипты не угадываются (conditions.js:612-620) |
| «Подготовить план активации» (изменения/исходные/новые/последствия/отмена) | частично | план from→to (index.js:107-133, 451-467); последствий/planId/отмены в карточке нет |
| Выполнение: подтверждение → снимок → повторная проверка → выполнение → перечитывание | есть | index.js:469-573, 3996-4010; recheck по свежему снимку :526-543; пре-проверка перед применением — нет |
| Визуальный редактор событий (сетка, события, спрайты, страницы, условия, команды, диалоги, маршруты, переходы, переключатели) | частично | просмотр есть (inspector.js:1148-1298); редактирования/маршрутов нет (P0-4) |
| Предпросмотр без скриптов/кода | есть | preview.js:8-9, 247; `simulation.safeCommandsOnly` mv.js:1382-1386 |
| Режим выполнения с подтверждением, журналом, отменой | частично | confirm+история (index.js:642-655; inspector.js:820); отмена — только снимком (вкладка «Снимки») |
| Редактор JSON-переменных (объекты/массивы/вложенность, add/del/edit, валидация, предпросмотр, откат, лимиты, без рекурсии) | нет | P0-3 |
| Ленивая загрузка вложенных списков | нет | children целиком; отдельного эндпоинта нет (T-07; P1-17) |
| Пагинация | нет | P1-15 |
| Поиск/фильтры списка | есть | `q` + debounce (inspector.js:2229-2240; mv.js:405-418); фильтров по статусу/типу значения нет |
| Кэш/инвалидация | частично | статика по mtime (mvdata.js:89-99); индекс устаревает (P1-11); сущности не кэшируются (P1-13) |
| Отмена запросов / лимит параллельности | нет | только seq-фильтр (inspector.js:1555, 1583); Promise.all из 3 (+4 каталога) без ограничителя (:1566-1578, 1525-1547) |

## 4. Пробелы тестов

- UI-наборы статические (regex/подстроки): `inspector-ui-087`:1-25, `inspector-mcenter-087`:1-10, `qa2-089`, `qa3-089` —
  клики, диалоги, live-refresh, вкладки страниц, фокус не исполняются; DOM/браузерного теста нет.
- `mvdata.index()`: проверяется только «кэшируется» (gameinspector-087:691) — инвалидация по mtime карт не покрыта.
- RGSS `relations` персонаж→навык: нет теста со skills-именами в снимке (P1-10 не ловится).
- `activate` без живого снимка: security-087:1072-1084 проверяет `game_not_connected`, но не содержимое «пустого» снимка.
- Объектные переменные: нет тестов на снимок/условие/откат/отображение (P0-3).
- Нет тестов на `truncated` графа/связей в UI (> 60 рёбер, > 400 узлов) и на показ `truncated` списка.
- Нет теста на число eval-запросов в игру при silent-refresh (P1-13).
- Нет наборов под темы 0.90: граф, «почему недоступно», JSON-переменные, редактор событий, пагинация/отмена/кэш.
- Нет теста на классы данных (`source`: game/calculated/assumed/unknown/user/pending).

## 5. Контракты новых API (предложения)

### 5.1. Граф зависимостей
```
GET /api/inspector/graph?gameExe=&type=&id=&mapId=&eventId=
    &depth=2&direction=both|out|in
    &kinds=page_condition,command,teaches,adds_state,grants_item,learn_requires,uses_skill,on_map
    &types=switch,variable,item,weapon,armor,actor,skill,state,class,map,common_event
    &certainty=exact,assumed&q=&limit=200
200 {ok:true, root, depth, direction,
     nodes:[{key,type,id,mapId?,name,originalName,localizedName,status,source:'game'|'calculated',depth,certainty}],
     edges:[{from,to,kind,certainty,label,reason,vias:[{mapId,eventId,page,code}]}],
     truncated, truncatedAt:'nodes'|'edges', stats:{nodes,edges,byKind}, cycles:false}
200 {ok:false,status:'invalid_input'|'unsupported'|'not_found',error}
```
Правила: depth 0..4 (по умолчанию 1; > 4 → `invalid_input`); BFS с `visited` (защита от циклов), детерминированный
порядок (тип, id); лимиты 400 узлов / 600 рёбер с `truncatedAt`; `direction=in` — обратный поиск (switch/variable —
`mvdata.usages` с исправленной инвалидацией P1-11); `reason` — причина связи (условие страницы, номер команды, learning
класса); `certainty:'assumed'` — только явная эвристика. Раскрытие узла — повторный вызов с `type/id` узла и `depth=1`.

### 5.2. «Почему недоступно?» и план активации
```
GET /api/inspector/why?gameExe=&mapId=&eventId=&page=
{ok, mapId, eventId, verdict:'available'|'blocked'|'unknown', currentPage,
 pages:[{index, verdict, active:true|false|null,
   conditions:[{id,type,idRef,name,current,required,operator,met,class:'game'|'calculated'|'unknown',
                blocking:bool,reason,activatable}],
   blockers:[{kind:'switch'|'variable'|'self_switch'|'item'|'actor'|'gold', id, name, current, required, activatable, action?}],
   unknown:[{field,text}]}]}
GET /api/inspector/why-map?gameExe=&mapId=&only=blocked|unknown|all&limit=200&offset=0
{ok, mapId, total, offset, limit, items:[{eventId,name,x,y,activePage,verdict,blockers:[{kind,id,name,required}],unknownCount}], truncated}
POST /api/inspector/activate {gameExe, target, conditionIds, page?, confirm?:false}
{ok, dryRun:true, planId, expiresAt, plan:[{conditionId, act, args, from, to, label, consequences:[...]}],
 skipped:[{conditionId, reason}], snapshot:{available:bool, reason}}
POST /api/inspector/activate {gameExe, target, conditionIds, planId, confirm:true}
{ok, dryRun:false, applied, failed, results, recheck:{conditions, metAll}, snapshot:{id,name}|null,
 undo:{snapshotId, restore:'/api/cheat/snapshot/restore'}, status?}
```
Правила: `script`/плагин-условия и неизвестные поля → `class:'unknown'`, `reason:'script_not_evaluated'`, вердикт
страницы `unknown` (не угадывать); `verdict` события — по активной странице и её блокерам; `planId` одноразовый,
TTL 60 с, привязан к `gameExe + target + hash(plan)`; при `confirm:true` сервер ПЕРЕПРОВЕРЯЕТ условия по свежему
снимку до снимка/действий, при расхождении — `status:'stale_plan'` без изменений; без живого снимка —
`status:'no_live_state'` (пустой снимок не создаётся); `met` — только true/false/null.

### 5.3. Редактор JSON-переменных
```
GET  /api/inspector/var-json?gameExe=&id=
{ok, id, name, value, valueType:'object'|'array'|'primitive', bytes, depth, truncated,
 limits:{maxBytes:65536, maxDepth:16, maxKeys:2000, maxArray:5000, maxString:4000}}
POST /api/inspector/var-json/preview {gameExe, id, op:'set'|'patch', json}
{ok, valid, errors:[{path,message}], normalized, bytes, depth, diff:[{path,from,to}]}
POST /api/inspector/var-json/apply   {gameExe, id, op, json, confirm:true}
{ok, dryRun:false, snapshot:{id,name}, readback:{value, equal:true}, recheck:{bytes,depth}, undo:{snapshotId}}
POST /api/inspector/var-json/rollback {gameExe, id, snapshotId}
{ok, restored:true|false, readback:{value}}
```
Правила: `json` — только строка; серверный strict `JSON.parse`, глубина считается итеративно (без рекурсии), отказ >
лимитов → `400 {ok:false,status:'invalid_input',error}` до любых действий; запрет `__proto__/constructor/prototype`;
только конечные числа; строки ≤ 4000; новый act `var.json` (MV/MZ: `$gameVariables.setValue(id, parsed)`) в
`cheatmv.ACTS` + валидация в `cheatArgError`; `cheathist.normalizeStateInput/restorePlan` должны сохранять и
восстанавливать объектные значения (обратная совместимость снимков); RGSS — честный `unsupported` либо примитив.
`var.set` для примитивов не менять.
