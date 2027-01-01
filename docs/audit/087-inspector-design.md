# OpenTranslator 0.87 — архитектура инспектора игровых объектов (контракт)

Дата: 01.01.2027. Ветка `dev-087` (база — 0.86, коммит `c8c13da`).
Документ — единый контракт для параллельной разработки: API, модель сущности,
условия, адаптеры движков, зоны ответственности файлов.

## 1. Идея

MCenter получает вкладку «Инспектор»: слева категории, в центре список, справа
подробная карточка выбранного объекта игры (персонаж, навык, состояние, предмет,
оружие, броня, карта, событие, переменная, переключатель). Карточка показывает
реальные данные игры, условия разблокировки (проверенные по текущему состоянию),
связанные объекты, предпросмотр (без влияния на игру) и действия (через штатные
API игры, с подтверждением, снимком и повторной проверкой).

Источники данных делятся и НЕ смешиваются:

- **game** — получено из игры: живой снимок (`/api/cheat/state`) или прямой
  запрос в игру через eval-очередь (`inspectCode`), либо статические файлы
  данных игры (JSON для MV/MZ: `data/*.json`).
- **calculated** — рассчитано программой по данным игры (например, какой
  странице события соответствует набор условий; план активации условий).
- **preview** — визуальный предпросмотр, не влияет на игру.
- **assumption** — предположение (совпадение имён и т.п.), всегда помечается.

Отсутствующие данные не выдумываются: поле отсутствует, либо `null` с
`warnings`. Игровые ID не смешиваются с внутренними ID.

## 2. Модуль `server/gameinspector/`

```
server/gameinspector/
  index.js         createInspector(deps) — фасад для HTTP-маршрутов
  entity.js        makeEntity / нормализация / слияние источников
  conditions.js    парсер условий страниц и команд событий (чистые функции)
  relationships.js граф связей по реальным данным
  preview.js       предпросмотр/симуляция (без исполнения скриптов)
  mvdata.js        чтение статических JSON MV/MZ из папки игры (кэш, лимиты)
  adapters/mv.js   адаптер MV (и MZ через флаг)
  adapters/mz.js   re-export с engine:'mz'
  adapters/rgss.js адаптер RGSS (XP/VX/VX Ace)
  adapters/renpy.js адаптер Ren'Py (только переменные)
  adapters/nwjs.js адаптер NW.js (не поддерживается)
  adapters/index.js реестр адаптеров по движку
```

Ноль npm-зависимостей (stdlib Node), русские комментарии, стиль репозитория.

### 2.1. Фасад `createInspector(deps)`

`deps` (всё внедряет `server/index.js`):

| ключ | сигнатура | назначение |
|---|---|---|
| `engineOf` | `(exe) => 'mv'\|'mz'\|'rgss'\|'renpy'\|'nw'\|''` | движок игры |
| `snapshotFor` | `async (exe) => {ok, engine, snapshot}\|{ok:false,error}` | живой снимок (liveSnapshotFor) |
| `evalCode` | `async (exe, code, timeoutMs) => {ok, result, error, status}` | команда в игру (mveval.enqueue + wait) |
| `libraryGet` | `(exe) => record\|null` | запись библиотеки |
| `applyActs` | `async (exe, acts) => {ok, applied, failed, results:[{ok,status,result,error}]}` | выполнить пачку act-действий |
| `saveSnapshot` | `(exe, name, state) => {id, name}` | снимок состояния (cheathist.saveSnap) |
| `addHistory` | `(exe, entry) => void` | запись истории (cheathist.add) |
| `actCode` | `(engine, act, args) => string\|null` | код действия для пресета (cheatmv/cheatrgss.actCode) |
| `inspectCode` | `(engine, kind, args) => string\|null` | код ленивой инспекции в игре (cheatmv/cheatrgss.inspectCode) |
| `presetSave` | `(rec) => preset` | сохранить пресет (cheatPresets.upsert) |
| `varlocLabel` | `(exe, name) => string\|null` | локализованное имя (varloc.localize) |

Методы фасада (все `async`, возвращают `{ok:false,error,status?}` при ошибке):

- `caps(exe)` → `{ok, engine, capabilities, adapter}`
- `list(exe, type, opts)` → `{ok, type, total, items, truncated}`
  `type` ∈ actor, skill, state, item, weapon, armor, map, class, common_event, switch, variable
- `entity(exe, {type, id, mapId, eventId})` → `{ok, entity, history?}`
- `relations(exe, {type, id, mapId, eventId})` → `{ok, root, nodes, edges}`
- `preview(exe, {mapId, eventId})` → `{ok, ...}`
- `check(exe, {target, conditions})` → `{ok, conditions, metAll}`
- `activatePlan(exe, {target, conditionIds})` → `{ok, plan, skipped}`
- `activate(exe, {target, conditionIds, snapshot})` → `{ok, dryRun:false, applied, failed, results, recheck:{conditions, metAll}, snapshot}` (только с confirm на уровне HTTP-маршрута; см. §4)
- `runEvent(exe, {mapId, eventId})` → `{ok, result, recheck}` (только текущая карта; confirm — на маршруте)
- `savePreset(exe, {name, desc, target, conditionIds, gameBind})` → `{ok, preset}`

### 2.2. Контекст адаптера

```js
ctx = {
  exe, engine,          // движок нормализован: mv | mz | rgss | renpy | nw
  gameDir,              // path.dirname(exe)
  record,               // запись библиотеки | null
  snap,                 // живой снимок (объект) — уже получен фасадом
  eval: async (code, ms) => {ok, result, error},
  statics,              // mvdata.MvData(gameDir) для mv/mz | null
  label(name),          // varlocLabel(exe, name) || null
  deps                  // исходные зависимости фасада
}
```

### 2.3. Интерфейс адаптера (обязательные поля)

```js
{
  engine: 'mv'|'mz'|'rgss'|'renpy'|'nw',
  capabilities: {
    canInspect: true|false,
    canPreview: true|false,
    canSimulate: true|false,          // статическая симуляция страниц/команд
    canActivateCondition: true|false,
    canEdit: true|false,
    canRestore: true|false,
    supportedConditionTypes: ['switch','variable','self_switch','item','actor','gold','skill','state','level'],
    notes: ['...']                    // честные ограничения движка
  },
  async list(ctx, type),
  async entity(ctx, params),          // params: {type, id, mapId, eventId}
  async relations(ctx, params),
  async preview(ctx, params)
}
```

Возможности — реальные: если адаптер не умеет, флаг `false` и `notes`.

## 3. Модель сущности (обязательные поля, §5.2 ТЗ)

```js
{
  id,                // игровой ID (число) — НЕ внутренний id OpenTranslator
  type,              // actor|skill|state|item|weapon|armor|map|event|class|common_event|switch|variable
  engine,            // mv|mz|rgss|renpy|nw
  name,              // отображаемое имя (localizedName || originalName)
  originalName,
  localizedName,     // null, если перевода нет
  description,       // '' если пусто (поле есть всегда)
  icon,              // {set:'IconSet', index:N} | {characterName, characterIndex, direction, pattern} | null
  image,             // {file, ...} | null
  parameters,        // [{key, label, group, value, base?, plus?, buffRate?, final?, source:'game'}]
  children,          // { skills:[...], states:[...], equips:[...], pages:[...], events:[...] } — что есть
  conditions,        // [condition] (§5)
  unlockRequirements,// [condition] (псевдоним conditions для сущностей с требованиями)
  currentState,      // {level, hp, ...} | {met:true|false} | {...}
  availableActions,  // [{act, label, argsTemplate, supported:true, reason?}]
  source: { static:'game'|'', live:'game'|'calculated'|'', calculated:bool },
  supported: true|false,
  warnings: []
}
```

Дочерние сводки (child summary) — `{id, type, name, originalName, localizedName,
icon, subtitle, supported, currentState?}`.

### 3.1. Персонаж (MV/MZ) — `parameters` и `children`

`parameters` (group:'basic'): level, exp, nextExp, hp/mhp, mp/mmp, tp/mtp, inParty.
`parameters` (group:'params', key 'param0'..'param7'): value = actor.param(i),
base = actor.paramBase(i), plus = actor.paramPlus(i), buffRate = actor.paramBuffRate(i),
final = actor.param(i); label — из `$dataSystem.terms.params` (Terms.json/статика)
или 'PARAM0'.. (честно). Если движок не даёт составляющие — поля отсутствуют.

`children`:
- `skills`: [{id, type:'skill', name, originalName, localizedName, icon, subtitle:'MP 5 · Магия', learned:true, usable:true, mpCost, tpCost, stypeId}]
- `states`: [{id, type:'state', name, icon, subtitle:'осталось ходов: 3', active:true, turns}]
- `equips`: [{slot:0, slotName:'Weapon', kind:'weapon'|'armor'|'', equipId, name, icon, ...}]
- `learnableSkills`: навыки из `$dataClasses[classId].learnings` (реальные данные класса):
  {id, skillId, level, learned, skill:{...summary}} — условие «уровень ≥ N» (calculated).

`availableActions` (actor, MV/MZ):
`actor.set` (level/exp/hp/mp/tp), `skill.learn` (id=actorId, skillId), `skill.forget`,
`state.add` (stateId), `state.remove`, `equip.set` (slot, equipId, kind), `actor.party` (inTeam),
`actor.recover`, `gold.set` (не для актора — не включать).

### 3.2. Навык / состояние как самостоятельные объекты (MV/MZ)

Навык: `parameters` — mpCost, tpCost, stypeId(+stypeName), scope, occasion, hitType,
successRate, repeats, speed, tpGain; group 'damage': damage.type, damage.elementId,
damage.formula, damage.variance, damage.critical (сырые значения движка — без
собственных расчётов); `children.effects` — эффекты навыка (code/dataId/value1/value2
+ расшифровка кода); `children.learners` — классы/актёры, которые учат навык
(из Classes.json learnings + traits code 43); `conditions` — требования изучения
(уровень класса, если есть; если требований нет — пустой массив, не выдумывать).
`currentState`: {learnedBy:[actorId], usableBy:[actorId]} — по живому снимку/инспекции.

Состояние: `parameters` — restriction, priority, minTurns, maxTurns, autoRemovalTiming,
removeAtBattleEnd, removeByDamage, removeByWalking, chanceByDamage, stepsToRemove,
motion; `children.traits` — реальные traits состояния (code/dataId/value + расшифровка);
`children.immunityItems`/`skills` (эффекты code 22 remove state / 21 add state в
навыках и предметах — по статике); `currentState` — у кого из актёров активно.

### 3.3. Карта и событие (MV/MZ)

Карта (entity type 'map'): id, name (MapInfos), parameters: width, height, tilesetId,
tileset name, parentId, order, isCurrent, player {x,y} (если текущая), liveEvents (count,
если текущая); `children.events` — события карты (id, name, x, y, pages: count,
activePage: для текущей карты по живым данным, иначе null).
`source.static='game'`, `source.live='game'` только для текущей карты.

Событие (type 'event', mapId+eventId): parameters — x, y, pageCount, activePageIndex
(текущая карта, live), isCurrentMap, trigger/page info дублируется в children.pages.
`children.pages` — ВСЕ страницы события:

```js
{
  index, isActive: true|false|null,      // live для текущей карты; null иначе
  conditions: [condition],               // условия страницы (AND) — см. §5
  conditionsMet: true|false|null,        // все условия выполнены (по live-снимку), null если неизвестно
  trigger, triggerName,                  // 0 действие / 1 игрок / 2 касание / 3 авто / 4 параллельно
  moveType, moveTypeName, priorityType, directionFix, stepAnime, walkAnime, through,
  image: {characterName, characterIndex, direction, pattern, tileId},
  commands: [{code, indent, params?, text}]   // текст — сводка (preview.js), params не раздувать
}
```

## 4. HTTP API (`/api/inspector/*`) — зона главного агента (server/index.js)

Все маршруты — обычные (same-origin, НЕ в BRIDGE_OPEN_PATHS), `Host`-гвард и
Origin-гвард действуют как для остальных `/api/*` UI.

| метод | путь | тело/query | ответ |
|---|---|---|---|
| GET | `/api/inspector/caps` | `gameExe` | `{ok, engine, capabilities, adapter}` |
| GET | `/api/inspector/list` | `gameExe, type, q?, limit?` | `{ok, type, total, items, truncated}` |
| GET | `/api/inspector/entity` | `gameExe, type, id, mapId?, eventId?` | `{ok, entity, history?}` |
| GET | `/api/inspector/relations` | `gameExe, type, id, mapId?, eventId?` | `{ok, root, nodes, edges}` |
| GET | `/api/inspector/preview` | `gameExe, mapId, eventId?` | `{ok, mode:'preview', ...}` |
| POST | `/api/inspector/check` | `{gameExe, target, conditions?}` | `{ok, conditions, metAll}` |
| POST | `/api/inspector/activate` | `{gameExe, target, conditionIds, confirm?, snapshot?}` | без confirm — `{ok, dryRun:true, plan, skipped}`; с confirm — `{ok, dryRun:false, applied, failed, results, recheck, snapshot}` |
| POST | `/api/inspector/run-event` | `{gameExe, mapId, eventId, confirm?, snapshot?}` | без confirm — `{ok:false, status:'confirm_required', dryRun:true, ...}`; с confirm — `{ok, result, recheck}` |
| POST | `/api/inspector/preset` | `{gameExe, name, desc, target, conditionIds, gameBind?}` | `{ok, preset}` |
| GET | `/api/inspector/asset` | `gameExe, file` | поток изображения (png/jpg/jpeg/webp/gif), sniffMime, nosniff, ≤8 МБ |

Правила:
- `activate` без `confirm:true` НИЧЕГО не меняет (только план).
- `activate` с confirm: при `snapshot!==false` — снимок перед изменениями
  (`cheathist.saveSnap`, state через `cheathistLib.extractState(snapshot)`);
  каждое действие — через штатный act-код движка (`cheatmv.actCode`/`cheatrgss.actCode`);
  после — перечитать живой снимок и пересчитать условия. `ok:true` только если
  нет ошибок выполнения И перепроверка показывает условия выполненными; иначе
  `ok:false, partial:true` и честный `recheck`.
- `run-event`: только текущая карта (иначе `invalid_input`), confirm обязателен,
  действие `map.eventStart` с id события; после — перечитать live-состояние события.
- Неизменяемые/неподдерживаемые условия в `plan` не попадают; они в `skipped`
  с причиной (`requires_game_event`, `unsupported`, `not_activatable`).
- Все ID валидируются как положительные целые; никаких имён/выражений из запроса
  в исполняемый код не подставляется (только числа из белого списка действий).
- Ответы `{ok:false, status, error}` в стиле существующих маршрутов 0.86.

## 5. Условия (универсальная модель)

```js
{
  id: 'c1',                     // внутренний id условия в рамках сущности
  type: 'switch'|'variable'|'self_switch'|'item'|'weapon'|'armor'|'actor'|'gold'|'skill'|'state'|'level'|'unknown',
  idRef: 12,                    // id сущности (переменной/переключателя/предмета/персонажа/навыка…), null если нет
  name, originalName, localizedName,   // localizedName = label(originalName) || null
  current,                      // текущее значение из живого снимка (или null)
  required,                     // требуемое значение/условие ({value} или {min} / {actorId, inParty:true} …)
  operator: 'eq'|'gte'|'lte'|'neq'|'on'|'off'|'has'|'in_party'|'learned'|'...',
  met: true|false|null,         // проверено по живым данным; null — неизвестно
  activatable: true|false,
  action: {act, args}|null,     // декларативное действие, которое выполнит условие
  reason: '',                   // почему нельзя активировать ('требует выполнения игрового события' и т.п.)
  source: 'game'|'calculated',
  raw: {...}                    // сырые данные движка (условие страницы/команды)
}
```

Активируемые соответствия (MV/MZ): switch → `switch.set{v}`; variable → `var.set{v}`;
self_switch → `map.eventSelfSwitch{id:eventId, ch}` (только текущая карта);
item → `item.set{id, n}`; gold → `gold.set{v}`; actor in-party → `actor.party{id, inTeam}`;
level → `actor.set{id:actorId, level:v}`; skill → `skill.learn{id:actorId, skillId}`;
state (снятие ограничения) → `state.remove{id:actorId, stateId}`.

«Требует выполнения игрового события» — условия типа script/сложной логики:
`activatable:false, reason:'require_game_event'`.

## 6. Связи (`relations`)

```js
{ root: 'event:1:2',
  nodes: [{key:'event:1:2', type:'event', id:2, mapId:1, name:'...', status:'active'|''}],
  edges: [{from, to, kind, certainty:'exact'|'assumed', label}] }
```
Виды связей: `page_condition` (условие страницы), `command` (команда события),
`teaches` (класс учит навык), `adds_state` (навык/предмет накладывает состояние),
`drops` (враг/событие выдаёт предмет), `on_map` (событие на карте), `uses_skill`
(актёр знает навык), `grants_item`, `learn_requires`. `certainty:'assumed'` —
только совпадение имён/эвристика, UI помечает «предположение». Никаких
выдуманных связей.

## 7. Статические данные MV/MZ (`mvdata.js`)

- `gameDir = dirname(exe)`. Каталог данных: `<gameDir>/data` или
  `<gameDir>/www/data` (выбор по наличию `System.json`/`MapInfos.json`).
- Читаются только белые имена файлов: `System.json`, `Actors.json`, `Classes.json`,
  `Skills.json`, `States.json`, `Items.json`, `Weapons.json`, `Armors.json`,
  `CommonEvents.json`, `MapInfos.json`, `Tilesets.json`, `MapNNN.json`.
- Лимиты: файл ≤ 40 МБ; кэш по (путь, mtimeMs, size); глубина JSON без циклов.
- `MvData`: `system()`, `actors()`, `classes()`, `skills()`, `states()`, `items()`,
  `weapons()`, `armors()`, `commonEvents()`, `mapInfos()`, `map(id)`, `tilesets()`,
  `index()` — обратный индекс использований (переключатели/переменные/предметы/
  навыки/состояния в страницах и командах карт) с лимитом карт (2000) и кэшем.

## 8. Предпросмотр (`preview.js`)

- `pageSummary(page)` — `{index, conditions:[...], trigger, triggerName, image,
  commands:[{code, indent, text}], ...}`. Разбор команд — таблица кодов
  (101 показать текст, 102 выбор, 108 комментарий, 111 ветвление, 117 общее
  событие, 121 переключатели, 122 переменные, 125 золото, 126 предметы, 127 оружие,
  128 броня, 129 участник, 201/205/505 телепорт, 203/204, 301/302 бой, 355/655 скрипт
  (помечается «скрипт — не исполняется»), 401/402/403/404, 405, 411, 250 звук, 241
  BGM и т.д.). Неизвестный код → `{code, indent, text:'команда #N'}`.
- `activePageIndex(pages, liveState)` — чистая функция: страница активна, если
  все её условия выполнены (реальные значения), выбирается последняя подходящая
  (как в движке). Для не-текущей карты `null`.
- Симуляция: `{mode:'preview', pages:[...], activePageIndex, player, map}`;
  никакого исполнения кода/скриптов. Реальный запуск — только
  `POST /api/inspector/run-event` (map.eventStart).

## 9. Локализация

- `ctx.label(name)` → `varlocLabel(exe, name)` → `localizedName` в сущностях и
  условиях; оригинал не меняется. Новые имена (навыки, состояния, карты, события)
  попадают в вокабуляр `varloc` через существующий `/api/varloc/batch`.
- UI показывает `name` (= localizedName || originalName) и `originalName` в
  карточке.

## 10. Зоны ответственности (параллельная разработка)

| владелец | файлы | не трогать |
|---|---|---|
| главный агент | `server/index.js`, `public/app.js`, `public/index.html`, `public/i18n.js`, `package.json`, README/CHANGELOG/docs верхнего уровня, `tests/version-consistency.test.js` | — |
| W-MV (B) | `server/cheatmv.js`, `tests/inspect-mv-087.test.js` | остальное |
| W-RGSS (C) | `server/cheatrgss.js`, `tests/inspect-rgss-087.test.js` | остальное |
| W-CORE (E) | `server/gameinspector/**`, `tests/gameinspector-087.test.js` | остальное |
| W-UI (J) | `public/inspector.js`, `public/inspector.css`, `tests/inspector-ui-087.test.js` | `public/app.js`, `index.html`, `i18n.js` |
| W-HIST/PRESET (F/G) | `server/cheathist.js`, `server/cheatpresets.js`, `server/varloc.js` + их тесты | остальное |

Новые тесты должны запускаться `node tests/<name>.test.js` без сети и без
реальных игр (фейковый хук/фикстуры во временных каталогах).

## 11. Новые act-действия (движки)

Добавляются в `cheatmv.ACTS` и `cheatrgss.GENERATORS`:

| act | аргументы | MV/MZ (JS, Game_Actor) | RGSS (Ruby, Game_Actor) |
|---|---|---|---|
| `skill.learn` | `{id: actorId, skillId}` | `actor.learnSkill(skillId)` | `actor.learn_skill(skill_id)` / `@skills << id` (если есть) |
| `skill.forget` | `{id: actorId, skillId}` | `actor.forgetSkill(skillId)` | `actor.forget_skill(id)` / `@skills.delete(id)` |
| `state.add` | `{id: actorId, stateId, turns?}` | `actor.addState(stateId)` + ходы | `actor.add_state(id)` |
| `state.remove` | `{id: actorId, stateId}` | `actor.removeState(stateId)` | `actor.remove_state(id)` |
| `equip.set` | `{id: actorId, slot, equipId, kind:'weapon'\|'armor'\|''}` | `actor.changeEquip(slot, item)` (item из `$dataWeapons/$dataArmors`; 0 → null) | `actor.change_equip(slot, item)` (id в слоте: оружие по `$data_weapons`) |
| `actor.recover` | `{id: actorId}` | `actor.recoverAll()` | `actor.recover_all` |

Валидация в `cheatArgError` (server/index.js): положительные целые id/skillId/stateId,
slot ≥ 0, equipId ≥ 0, kind ∈ '', 'weapon', 'armor'. Ответ — объект с фактическим
состоянием после действия (например, `{skills:[...]}` / `{hasSkill:true}`).

## 12. Критерии приёмки 0.87

- Все прежние 81 набор тестов проходят; новые наборы проходят.
- Инспектор работает на живой MV/MZ-игре (реальные данные карты/события/актёра,
  активация условия, перепроверка, откат снимком).
- RGSS-адаптер работает на живой VX Ace-игре в пределах доступных API; честные
  `unsupported` там, где данных нет.
- Ren'Py/NW.js — явные ограничения в capabilities и UI.
- Предпросмотр не исполняет скрипты; активация и запуск события — только с
  подтверждением; снимок перед массовыми изменениями.
- Документы: `docs/AUDIT-087.md`, `docs/REPORT-087.md`, `docs/TEST-REPORT-087.md`,
  `docs/SECURITY-REPORT-087.md`, `docs/COMPATIBILITY-087.md`, `docs/TODO-088.md`.
- Версия 0.87: package.json, README(.ru), CHANGELOG(.ru), тест version-consistency.
