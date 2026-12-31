# Система читов OpenTranslator 0.85

Документ описывает существующие функции, API, движки, ограничения, исправленные
ошибки и добавленные возможности. Подробный аудит исходного среза — `docs/audit/cheats.md`.

## 1. Состав

| Файл | Роль |
|---|---|
| `server/cheats.js` | каталог файловых пресетов (`PRESETS`), `CheatStore` → `data/cheats/<sha1(exe)>.json` (хук читает при boot и перечитывает раз в ~2 с) |
| `server/cheatmv.js` | MV/MZ: `snapshotCode()`, `actCode(act, args)`, `ACTS`, `LiveRegistry`, `LockStore` (`*.locks.json`) |
| `server/cheatrgss.js` | RGSS (XP/VX/VX Ace): Ruby-генераторы снимка и действий |
| `server/evalmv.js` | общая очередь команд `EvalMvQueue` (хук опрашивает `/api/game/commands`) + `MV_PRESETS` |
| `server/renpyvars.js` | Ren'Py live-переменные (своя очередь `/api/renpy/*`) |
| **`server/cheathist.js` (0.85)** | история изменений и снимки состояния (`*.hist.json`) |
| **`server/varloc.js` (0.85)** | локализация названий для UI (`data/varloc/<sha1>.json`) |
| `hooks/mv/ot_hook.js`, `hooks/rgss/ot_hook.rb`, `hooks/renpy/ot_hook.rpy` | исполнение команд в игре |
| `public/app.js` → `initCheatCenter()` | UI: вкладки MCenter (MV/MZ, RGSS), карточки пресетов/eval/Ren'Py |

## 2. Существующие функции (срез 0.85)

| Область | Движки | API/act | UI | Статус |
|---|---|---|---|---|
| Сводка: золото, карта, время игры; задать/накинуть золото | MV/MZ, RGSS | `gold.set`, `gold.gain` | MCenter | работает |
| SceneManager push/pop | MV/MZ, RGSS | `scene.push`, `scene.pop` | MCenter | работает |
| Fix (erasePicture, clearEvent, clearMoveRoute, closeWindow, gotoTitle, gotoMap, fadeInScreen, fixCrash) | MV/MZ, RGSS | `fix` | MCenter | работает |
| GodMode HP/MP/TP (Lock/LockValue/Max) | MV/MZ (таймер 800 мс), RGSS (разово) | `god` | MCenter | MV/MZ работает; в 0.85 снимок отдаёт активные `god` |
| Quick (win/escape/enemyHp/recoverParty/partyHp/lose) | MV/MZ, RGSS | `quick` | MCenter | работает |
| Enable (noclip, mouseTeleport, encounter, menu, save, formation, followers, alwaysDash, clickToMove) | MV/MZ; RGSS — noclip | `enable` | MCenter | работает; фиктивные unlockEquip/unlockChoice убраны |
| SpeedUpMultiply, MoveSpeedAdd, EXPMultiply | MV/MZ, RGSS | `speed`, `moveSpeedAdd`, `expMult` | MCenter | работает |
| FontSize | RGSS | `fontSize` | MCenter (только RGSS) | работает; в MV/MZ убран (масштаб шрифта — через `OT_FONT_SCALE`) |
| AutoSave, Save Now, SaveRaw, LoadRaw | MV/MZ (слот 1) | `autosave`, `saveNow`, `saveRaw`, `loadRaw` | MCenter | работает; в 0.85 снимок отдаёт `autosave` |
| Lock-статусы switches/variables | MV/MZ | `lock.apply`, `lock.release`, `/api/cheat/locks*` | MCenter | MV/MZ работает; в 0.85 RGSS-ошибки `not supported` стали `ok:false` |
| Предметы/оружие/броня (Set, ±1, ±100, поиск) | MV/MZ, RGSS | `item.set`, `item.gain` | вкладки | работает; Lock предметов — только для предметов |
| Переключатели/переменные (поиск, Set) | MV/MZ, RGSS | `switch.set`, `var.set` | вкладки | работает |
| Персонажи (имя, ник, класс, описание, уровень, EXP, HP/MP/TP, In team) | MV/MZ, RGSS | `actor.set`, `actor.party` | вкладка | работает; в 0.85 Param/State/Skill получают данные |
| Карта (телепорт X/Y, выбор карты, TPToEvent, Toggle All SelfSwitch/Conditions, Noclip, события) | MV/MZ, RGSS | `map.tp`, `map.tpEvent`, `map.toggleAll*` | вкладка + MapEx | работает; в 0.85 телепорт учитывает выбранную карту (`mapId`) |
| События карты (просмотр, запуск, self-switch, стереть/вернуть, перенос) | MV/MZ, RGSS | `map.event`, `map.eventStart`, `map.eventSelfSwitch`, `map.eventErase`, `map.eventMove` | MCenter/MapEx | работает |
| Общие события (список, EvInterpreter) | MV/MZ, RGSS | `common.run` | вкладка | работает |
| DataEdit (JSON объекта, поиск, применение) | MV/MZ | `doc.get`, `doc.apply` | вкладка DataEdit | работает |
| Data Lock: сканер значений (точное совпадение, Lock, Unlock all) | MV/MZ, RGSS | `scan.search`, `lock.scan`, `lock.scanRelease` | вкладка Data Lock | работает |
| Ren'Py live-переменные (+1/-1/Задать, поиск, лог) | Ren'Py | `/api/renpy/vars*`, `/api/renpy/commands*` | карточка «Переменные Ren'Py» | работает |
| Файловые пресеты | MV/MZ, Ren'Py, RGSS | `/api/cheats/presets|apply|clear|active` | карточка «Читы» | работает; в 0.85 проверяется движок |
| MV eval-консоль и `MV_PRESETS` | MV/MZ | `/api/mv/presets`, `/api/mv/eval`, `/api/mv/result` | карточка «Читы MV» | работает |
| **История изменений и снимки состояния (0.85)** | MV/MZ, RGSS | `/api/cheat/history*`, `/api/cheat/snapshot*` | вкладка «История» | работает (тесты `cheathist.test.js`) |
| **Локализация названий (0.85)** | MV/MZ, RGSS, Ren'Py | `/api/varloc*` | вкладка «Локализация», все списки | работает (тесты `varloc.test.js`) |

## 3. API-маршруты

### 3.1 Живые читы
- `GET /api/cheat/live` → `{ok, games:[{exe,name,engine,lastSeen}]}` — игры, чей хук опрашивал очередь за 12 с.
- `GET /api/cheat/state?gameExe=` → `{ok, engine, snapshot}` | `{ok:false, error}` — ставит `snapshotCode()` в очередь и ждёт результат (5 с). В 0.85: не-JSON/слишком большой снимок → ошибка, а не строка.
- `POST /api/cheat/act` `{gameExe, act, ...args}` → `{ok, result}` | `{ok:false, error}`. В 0.85: ошибки RGSS (`error: …`, `not supported`) → `ok:false`; каждое изменяющее действие пишется в историю.
- `GET /api/cheat/locks?gameExe=` → `{ok, locks:{switches,variables,items,god}}`.
- `POST /api/cheat/locks/save` `{gameExe, kind, values}` → `{ok, locks}`.

### 3.2 История и снимки (0.85)
- `GET /api/cheat/history?gameExe=` → `{ok, entries:[{t,act,args,ok,result,error}], snaps:[{id,name,t,counts}]}` (свежие первыми, до 500 действий).
- `POST /api/cheat/history/clear` `{gameExe}` → `{ok, cleared}`.
- `POST /api/cheat/snapshot` `{gameExe, name?}` → `{ok, id, name, t, counts}` — снимает живое состояние (переменные/переключатели/золото/предметы/оружие/броня; ненулевые значения).
- `GET /api/cheat/snapshot/get?gameExe=&id=` → `{ok, snap:{id,name,t,state}}`.
- `POST /api/cheat/snapshot/delete` `{gameExe, id}` → `{ok, deleted}`.
- `POST /api/cheat/snapshot/restore` `{gameExe, id}` → `{ok, applied, total, errors}` — восстановление штатными act (`switch.set/var.set/gold.set/item.set`), пачки по 80 команд; снимок другого движка отклоняется.
- `GET /api/cheat/snapshot/export?gameExe=` → `{version:1, game, snaps}`.
- `POST /api/cheat/snapshot/import` `{gameExe, data|snaps}` → `{ok, imported, snaps}`.

### 3.3 Локализация названий (0.85)
- `GET /api/varloc?gameExe=&lang=` → `{ok, lang, entries:{orig:{label,desc,src,doubtful,t,k,engine}}, pending}`.
- `POST /api/varloc/batch` `{gameExe, lang, engine?, names:[{name,kind,id}], auto?}` → `{ok, entries, unknown, pending, queued}` — офлайн-словарь сразу; неизвестные имена (до 6 за запрос) уходят в фоновую очередь движка (если он включён).
- `POST /api/varloc/translate` `{gameExe, lang, engine?, names}` → `{ok, done, errors, entries}` — явный перевод до 8 имён.
- `POST /api/varloc/set` `{gameExe, lang, orig, label, desc?}` — ручная правка (высший приоритет; `label:''` = сброс).
- `POST /api/varloc/reset` `{gameExe, lang, orig}` — вернуть оригинал.
- `GET /api/varloc/export?gameExe=&lang=` / `POST /api/varloc/import` `{gameExe, lang, data}`.

### 3.4 Eval-мост и Ren'Py
- `POST /api/mv/eval {gameExe, code}` → `{id}`; `GET /api/game/commands?gameExe=` → `{commands}`; `POST /api/game/commands/result {id, ok, result|error}`; `GET /api/mv/result?id=`.
- `GET /api/mv/presets` → `MV_PRESETS`.
- `POST /api/renpy/vars/set|get`, `GET /api/renpy/vars?gameExe=`, `POST /api/renpy/vars/snapshot`, `GET/POST /api/renpy/commands*`.

### 3.5 Файловые пресеты
- `GET /api/cheats/presets`, `POST /api/cheats/apply {gameExe, preset|commands, engine?}`, `POST /api/cheats/clear`, `GET /api/cheats/active?gameExe=`.
  В 0.85 `/apply` возвращает 400, если движок пресета не подходит игре.

## 4. Движки и ограничения

### 4.1 MV / MZ
- 40 действий, снимок: gold, playtime, mapId/mapName, player, mapW/H, pass (до 500×500),
  items/weapons/armors, switches, variables, actors (теперь + params/states/skills),
  classes, commonEvents, maps, mapEvents, flags, speed, scanLocks, **god, autosave**.
- Ограничения: `pass` считается 4·w·h вызовами `isPassable` на каждый опрос снимка;
  снимок большой игры может приближаться к лимиту результата (400k символов);
  DataEdit работает с объектами `$gameSystem/$gameScreen/$gameParty/$gamePlayer/$gameMap/$gameTemp/$gameMessage`.
- Слот сохранения в AutoSave/SaveRaw/LoadRaw жёстко 1.

### 4.2 RGSS (XP / VX / VX Ace, mkxp-z)
- Поддержаны: switch.set, var.set, item.set/gain, actor.set/party, gold.set/gain, map.tp (с mapId),
  map.tpEvent, map.toggleAllSelfSwitch/Conditions, common.run, scene.push/pop, fix, enable (noclip),
  god (разово), quick, speed, moveSpeedAdd, expMult, fontSize, doc.get, scan.search, lock.scan,
  lock.scanRelease, map.event/eventStart/eventSelfSwitch/eventErase/eventMove.
- `not supported`: autosave, saveNow, saveRaw/loadRaw (нет в ACTS), lock.apply/lock.release, doc.apply,
  alwaysSpeedUp (значение сохраняется, но не действует).
- В 0.85: `error: …`/`not supported` из Ruby-хука возвращаются как `ok:false`; снимок актёра
  дополнен params/states/skills; Data Lock в RGSS не отдаёт `scanLocks` (ограничение).
- Системные ограничения: `lock.apply` отсутствует → «Load Lock Status» идёт поштучно через
  switch.set/var.set (в 0.85 с правильным отчётом об ошибках); поток сканера-локов в Ruby
  не останавливается при `lock.scanRelease` (безвредный холостой цикл).

### 4.3 Ren'Py
- MCenter не поддерживается (нет снимка/act); работает карточка live-переменных store
  (простые типы, ≤200 переменных, значение — Python-выражение).
- В 0.85 имена переменных локализуются в таблице (через `/api/varloc`).

## 5. Исправленные ошибки (0.85)

| # | Было | Стало |
|---|---|---|
| 1 | RGSS `error: …` / `not supported` приходили `ok:true`, UI показывал «выполнено» | Сервер конвертирует в `ok:false` с текстом ошибки; история и UI видят отказ |
| 2 | Lock предметов для оружия/брони писал в `_items` | Чекбокс Lock только у предметов (kind=item) |
| 3 | GodMode LockValue нельзя изменить без переключения Lock/Max | Поле имеет обработчик `god-val` и применяется по Enter/изменению |
| 4 | Фиктивные FontSize (MV), AlwaysSpeedUp, Unlock Equip/Choice | Убраны из UI (FontSize оставлен только для RGSS) |
| 5 | Param/State/Skill всегда пусты | Снимок MV/RGSS отдаёт params/states/skills |
| 6 | Выбор карты в списке ничего не делал | `map.tp`/`map.tpEvent` принимают `mapId`; UI передаёт выбранную карту |
| 7 | После перезагрузки UI GodMode/AutoSave показывались выключенными | Снимок отдаёт `god`/`autosave` |
| 8 | Очередь eval забивалась протухшими командами при неактивном хуке | TTL 60 с; старые команды выбрасываются |
| 9 | Пресет чужого движка применялся с ошибкой в игре, UI писал «успех» | `/api/cheats/apply` → 400 с причиной |
| 10 | Слишком большой снимок приходил строкой и панель зависала | Сервер возвращает понятную ошибку |
| 11 | История/снимки/локализация отсутствовали | Добавлены (см. §2–3) |

## 6. Пробелы, оставшиеся после 0.85

- Сделано во втором этапе: пользовательские пресеты (вкладка «Пресеты»), избранное (★) с
  фильтром «только избранное», сравнение снимка с игрой (diff), полное восстановление снимка
  (включая нули и выключенные переключатели).
- Нет группировки, сортировки по колонкам, массовых операций, ±1/±10 для переменных.
- Поиск в списках — подстрока по id/имени/значению; сканер — только точное совпадение
  (без диапазонов/regex/типа).
- Построчных Lock-чекбоксов для switch/var нет: «Save Lock Status» сохраняет все включённые/ненулевые.
- RGSS: нет DataEdit-записи, MapEx, автосейва/сейва, `lock.apply`, полного набора enable.
- Ren'Py: нет MCenter (список/редактор объектов store, история).
- Нет подтверждений для LoadRaw/doc.apply (кроме restore-снимка, где confirm есть).
- Локализация: неизвестные имена без движка показываются оригиналом (by design);
  японские/китайские имена без движка не переводятся; ручной перевод списков/значений не предусмотрен.

## 7. Тесты

`tests/cheats.test.js`, `tests/cheatmv.test.js`, `tests/cheatrgss.test.js`, `tests/mv-eval.test.js`,
`tests/renpy-vars.test.js` — без изменений, проходят.
Добавлены: `tests/varloc.test.js` (словарь, кэш, ручные правки, API, офлайн), `tests/cheathist.test.js`
(история/снимки/восстановление через фейковый хук), `tests/release-085.test.js` (ошибки RGSS → ok:false,
TTL очереди, mapId, пресеты, поля снимка).
