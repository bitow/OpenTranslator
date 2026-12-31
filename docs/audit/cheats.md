# Аудит системы читов OpenTranslator

Объект: `OpenTranslator (корень репозитория)`.
Метод: чтение исходников (server/cheats.js, cheatmv.js, cheatrgss.js, evalmv.js, renpyvars.js, varloc.js, маршруты server/index.js, public/app.js, hooks/mv/ot_hook.js, hooks/rgss/ot_hook.rb, hooks/renpy/ot_hook.rpy, tests/*), запуск пяти профильных тестов. Код проекта не редактировался.

## 0. Снимок и оговорка о движущейся копии

- Базовый срез (mtime 21:27): `server/cheats.js` (f51dbc5e4c7f), `cheatmv.js` (45bc0c3ca243), `cheatrgss.js` (a715463891fa), `evalmv.js` (38c69bba268d), `renpyvars.js` (055030f896f3), хуки и тесты — без изменений в ходе аудита.
- `public/app.js`, `server/index.js`, `server/varloc.js`, `server/cheathist.js` изменялись параллельно во время аудита (22:09–22:14): появились подсистемы локализации имён (varloc) и истории/снимков состояния (cheathist), вкладки «Локализация» и «История». Основной текст отчёта описывает базовый срез 21:27 (server/cheat*.js, evalmv.js, renpyvars.js, cheats.js, хуки, тесты — они не менялись); всё новое сведено в Приложение A. Номера строк `app.js`/`index.js` — на 22:13–22:14 (app.js 6070–6320 строк, index.js 3723 строки), они смещаются; в спорных местах указаны имена функций.
- Тесты на момент аудита: `cheats`, `cheatmv`, `cheatrgss`, `mv-eval`, `renpy-vars` — все пять проходят (запуск `node tests/<name>.test.js`). Появившийся в 22:13 `tests/varloc.test.js` также проходит; `tests/cheathist.test.js` появился в 22:15 и не проверялся.
- `docs/CHEATS-PLAN.md`, на который ссылаются комментарии кода и тесты, в репозитории отсутствует (в `docs/` только ARCHITECTURE.md, RUNTIME.md, screenshots/).

---

## 1. Существующие функции

| Область | Движки | API | UI | Тесты | Статус |
|---|---|---|---|---|---|
| Вкладка MCenter: сводка (золото, карта, время игры, задать/накинуть золото) | MV/MZ, RGSS | `GET /api/cheat/state`, `act gold.set/gold.gain` | `#ccBody` → `ccMcHtml()` | `cheatmv` (gold set/gain), `cheatrgss` (маркеры) | работает |
| SceneManager push/pop (Status, Equip, Skill, Item, Menu, Load, Save, Options, Debug) | MV/MZ; RGSS (`SceneManager.call`/`$scene`) | `act scene.push/scene.pop` | кнопки в MCenter | `cheatmv`; `cheatrgss` (маркеры) | работает; семантика сцен зависит от игры |
| Fix: erasePicture, clearEvent, clearMoveRoute, closeWindow, gotoTitle, gotoMap, fadeInScreen, fixCrash | MV/MZ, RGSS | `act fix` | 8 кнопок | `cheatmv` (частично), `cheatrgss` (маркеры) | работает |
| GodMode (HP/MP/TP: Lock, LockValue, Max) | MV/MZ — постоянный таймер 800 мс; RGSS — одноразовое применение | `act god` | блок GodMode | `cheatmv`; `cheatrgss` (маркеры) | MV/MZ работает; RGSS — разово, «off» ничего не снимает |
| Quick: win, escape, enemyHp1, enemyHpMax, recoverParty, partyHp1, partyHp0, lose | MV/MZ, RGSS | `act quick` | блок Quick | `cheatmv` (MV), `cheatrgss` (только маркеры) | MV работает; RGSS-исполнение не тестировалось |
| Enable: noclip, mouseTeleport, encounter, menu, save, formation, followers, alwaysDash, unlockEquip, unlockChoice, clickToMove | MV/MZ — все 11; RGSS — только noclip | `act enable` | чекбоксы Enable | `cheatmv`; `cheatrgss` | MV работает, кроме unlockEquip/unlockChoice (см. баги); RGSS — только noclip |
| SpeedUpMultiply, MoveSpeedAdd, EXPMultiply, FontSize | MV/MZ; RGSS | `act speed/moveSpeedAdd/expMult/fontSize` | поля «Скорость и опыт» | `cheatmv` | MV: speed/exp работают, FontSize — нет (no-op); RGSS: speed/exp/fontSize работают |
| AlwaysSpeedUp | MV/MZ, RGSS | `act alwaysSpeedUp` | чекбокс | `cheatmv` (только флаг) | не работает: значение пишется, но нигде не читается |
| AutoSave, Backup SaveData Now (saveNow), SaveRaw, LoadRaw | MV/MZ; RGSS — нет | `act autosave/saveNow/saveRaw/loadRaw` | блок AutoSave и кнопки | `cheatmv` | MV работает (жёстко слот 1); RGSS: autosave/saveNow — `not supported`, saveRaw/loadRaw отсутствуют в ACTS |
| Lock-статусы switches/variables (живое удержание 300 мс) | MV/MZ; RGSS — нет (`lock.apply` not supported) | `act lock.apply/lock.release`, `GET /api/cheat/locks`, `POST /api/cheat/locks/save` | Save/Load Lock Status на вкладках Переключатели/Переменные | `cheatmv` (LockStore, lock.apply/release) | MV работает; RGSS Load Lock Status не работает (см. баг B1) |
| Lock предметов (локальный Set, Lock-чекбокс в списках) | MV/MZ | `act lock.apply {kind:'items'}` | чекбоксы Lock в Предметы/Оружие/Броня | `cheatmv` (flat/nested) | частично: ломается для оружия/брони, затирает другие локи, не снимается (B2) |
| Data Lock: сканер значений (New Search / Lock / Unlock all) | MV/MZ, RGSS | `act scan.search/lock.scan/lock.scanRelease` | вкладка Data Lock | нет | в игре работает; UI теряет локи при новом поиске (B3); RGSS не отдаёт scanLocks в снимке |
| Ren'Py live-переменные (снимок store, +1/-1/Задать, поиск, лог) | Ren'Py | `/api/renpy/vars/*`, `/api/renpy/commands*` | карточка «Переменные Ren'Py» (в `<details>`) | `renpy-vars` | работает; лимиты 200 перем./200 симв., только простые типы |
| Файловые пресеты (cheats.js): MV/MZ, Ren'Py, RGSS | MV/MZ, Ren'Py, RGSS | `GET /api/cheats/presets`, `POST /api/cheats/apply/clear`, `GET /api/cheats/active` | старая карточка «Читы» | `cheats` | работает; пресет не проверяется на соответствие движку игры |
| MV_PRESETS / eval-консоль (noclip, alwaysDash, godMode, gold, speed, exp, job, teleportOnClick; свой JS) | MV/MZ | `GET /api/mv/presets`, `POST /api/mv/eval`, `GET /api/mv/result` | карточка «Читы MV» | `mv-eval` | работает; эффект разовый, не сохраняется |
| Eval-очередь `EvalMvQueue` | MV/MZ, RGSS (общая); Ren'Py — своя очередь | `GET /api/game/commands`, `POST /api/game/commands/result` | — (транспорт) | `mv-eval` (юнит/HTTP/хук MV), `cheatrgss` (HTTP) | работает; нет TTL очереди (B9) |
| LiveRegistry (кто жив: хук опрашивал очередь < 12 с) | MV/MZ, RGSS (хук любого движка, опрашивающий `/api/game/commands`) | `GET /api/cheat/live` | баннер/селект живой игры | `cheatmv`, `cheatrgss` | работает |
| Вкладка Предметы / Оружие / Броня (поиск, Set, ±1/±100) | MV/MZ, RGSS | `act item.set/item.gain` + снимок | 3 вкладки | `cheatmv` | работает |
| Вкладка Переключатели / Переменные (поиск, Set; Save/Load Lock Status) | MV/MZ, RGSS | `act switch.set/var.set` | 2 вкладки | `cheatmv` | работает; нет +1/-1 и построчных локов |
| Вкладка Персонажи (имя, ник, класс, описание, уровень, EXP, HP/MP/TP, In team; Param/State/Skill) | MV/MZ, RGSS | `act actor.set/actor.party` | вкладка | `cheatmv` | базово работает; Param/State/Skill всегда пусты (B6) |
| Вкладка Карта (телепорт X/Y, TPToEvent, Toggle All SelfSwitch/Conditions, Noclip, список событий, выбор карты) | MV/MZ, RGSS | `act map.tp/map.tpEvent/map.toggleAll*` | вкладка | `cheatmv` (tp/tpEvent/toggle) | работает, кроме выбора карты (декоративный контрол) и «Conditions» (B7, B10) |
| Действия события карты (map.event, eventStart, eventSelfSwitch, eventErase, eventMove) | MV/MZ, RGSS | `act map.event/map.eventStart/map.eventSelfSwitch/map.eventErase/map.eventMove` | блок «Событие» → «Действия события» | нет | реализовано; не тестируется |
| Вкладка Общие события (список, длина, EvInterpreter) | MV/MZ, RGSS | `act common.run` | вкладка | `cheatmv` | работает |
| DataEdit (doc.get/doc.apply по 9 объектам, поиск, «Искать везде») | MV/MZ — чтение и запись; RGSS — только doc.get | `act doc.get/doc.apply` | вкладка; для RGSS скрыта | `cheatmv` (MV), `cheatrgss` (маркеры) | MV работает; RGSS только чтение |
| MapEx (canvas: проходимость, события, игрок, zoom, follow, клик по событию) | MV/MZ; RGSS вкладка скрыта | данные из снимка (`pass`, `mapEvents`) | вкладка | снимок `pass` проверяется в `cheatmv` | MV работает; RGSS `pass = []` |
| Вкладка «Локализация» (varloc): подписи имён, ручная правка, перевод движком, экспорт/импорт | MV/MZ, RGSS, Ren'Py (отображение) | `/api/varloc*` | вкладка + `OTLoc` (в т.ч. карточка Ren'Py) | `varloc.test.js` | появилась в ходе аудита (22:09–22:12), см. Приложение A |
| История изменений и снимки состояния | MV/MZ, RGSS (сервер; восстановление через act) | `/api/cheat/history*`, `/api/cheat/snapshot*` | вкладка «История» (в процессе) | нет | появилась в ходе аудита (22:13–22:14), см. Приложение A |
| Хук-эндпоинты | все | `GET /api/hook/ping`, `POST /api/hook/hello` | — | косвенно | работает (`hello` пишет `ot_hook_ok.json` в папку игры) |

---

## 2. API-маршруты читов и контракты

Все ответы — JSON. `gameExe`/`exe` — алиасы. Ошибки валидации — 400 (где указано), иначе 200 с `{ok:false}`. `BRIDGE_OPEN_PATHS` (index.js:326-331 на 22:14) перечислены отдельно. Появившиеся в ходе аудита `/api/cheat/history*` и `/api/cheat/snapshot*` — в Приложении A.2.

### 2.1 Файловые читы (`/api/cheats/*`, index.js:2759-2795 на 22:14)

| Метод и путь | Тело/query | Ответ |
|---|---|---|
| `GET /api/cheats/presets` | — | 200 `{presets:[{id, engine, name, commands:[...]}]}` (9 пресетов: 3 mv, 3 renpy, 3 rgss) |
| `POST /api/cheats/apply` | `{gameExe|exe, preset?}` или `{gameExe, commands:[string], engine?}` | 200 `{ok:true, file, commands:[...]}`; 400 `{error}` (нет exe / нет preset и commands / неизвестный preset). Пишет `data/cheats/<sha1(normExe)>.json` атомарно |
| `POST /api/cheats/clear` | `{gameExe|exe}` | 200 `{ok:true, cleared:boolean}`; 400 `{error}` |
| `GET /api/cheats/active?gameExe=` | query | 200 `{active: doc|null}` |

### 2.2 Живые читы (`/api/cheat/*`, index.js:2796-2858 на 22:14)

| Метод и путь | Тело/query | Ответ |
|---|---|---|
| `GET /api/cheat/live` | — | 200 `{ok:true, games:[{exe, name, engine, lastSeen}]}`; `lastSeen` = мс назад; `engine` — из `data/engine-scan.json` или эвристики (`mv`/`rgss`/`renpy`/`nw`/`''`) |
| `GET /api/cheat/state?gameExe=` | query | 200 `{ok:true, engine, snapshot}` (ждёт хук до 5000 мс); 200 `{ok:false, error}` если движок не поддерживается/таймаут/ошибка снимка; 400 `{ok:false,error}` без exe |
| `POST /api/cheat/act` | `{gameExe|exe, act, ...плоские args}` | 200 `{ok:true, result}` или `{ok:false, error}` (таймаут 5000 мс; текст ошибки хука); 400 без exe. Неизвестный act MV-модуля → `{ok:false,error:'unknown act: ...'}` (исключение ловится) |
| `GET /api/cheat/locks?gameExe=` | query | 200 `{ok:true, locks:{switches:{},variables:{},items:{},god:{}}}` |
| `POST /api/cheat/locks/save` | `{gameExe, kind, values}` | 200 `{ok:true, locks}`; 400 `{ok:false, error}` (неизвестный kind); 200 `{ok:false,error}` если LockStore недоступен |

### 2.3 Eval-мост (`/api/mv/*`, `/api/game/commands*`, index.js:3029-3061 на 22:14)

| Метод и путь | Тело/query | Ответ |
|---|---|---|
| `GET /api/mv/presets` | — | 200 `{presets:[{id,title,desc,code,toggle?{off}}]}` (8 пресетов) |
| `POST /api/mv/eval` | `{gameExe|exe, code}` | 200 `{ok:true, id}`; 400 `{error}` (нет exe/code, code > 200000); 429 `{error}` (очередь ≥ 100) |
| `GET /api/game/commands?gameExe=` | query | 200 `{commands:[{id, code}]}` (до 20 за опрос); попутно `cheatLive.touch(exe)` |
| `POST /api/game/commands/result` | `{id, ok, result?|error?}` | 200 `{ok:true, stored:id}`; 400 `{error}` без id. Принимает и неизвестный id |
| `GET /api/mv/result?id=` | query | 200 `{id, gameExe, ok, result|error, t}` или `{id, pending:true}`; 404 `{error, found:false}`; 400 без id |

Лимиты `EvalMvQueue` (evalmv.js:26-33): `maxResults=50`, `maxQueue=100`, `maxCodeLen=200000`, `maxResultLen=400000`, `maxErrorLen=2000`, `maxPoll=20`; `sent` без ответа чистится через 120 с.

### 2.4 Ren'Py (`/api/renpy/*`, index.js:3255-3304 на 22:14)

| Метод и путь | Тело/query | Ответ |
|---|---|---|
| `POST /api/renpy/vars/set` | `{gameExe, name, value?|delta?}` (ровно одно) | 200 `{ok:true, id, command:{id, op:'set'|'inc'|'dec', name, value?, delta?}}`; 400 `{error}` |
| `POST /api/renpy/vars/get` | `{gameExe, name}` | 200 `{ok:true, id, command:{id, op:'get', name}}`; 400 |
| `POST /api/renpy/vars/snapshot` | `{gameExe, vars:{name:repr}}` | 200 `{ok:true, count, total}`; 400 без exe |
| `GET /api/renpy/vars?gameExe=` | query | 200 `{ok, gameExe, vars, count, updatedAt, ageMs, online, pending, results, lastResult}`; 400 |
| `GET /api/renpy/commands?gameExe=` | query | 200 `{ok:true, commands:[{id, op, name, value?, delta?}]}` (повтор через 10 с, TTL 60 с); 400 |
| `POST /api/renpy/commands/result` | `{id, ok, value?, error?}` | 200 `{ok:true, id, snapshotUpdated, result}`; 404 `{error}` (неизвестный/закрытый id) |

Лимиты (renpyvars.js:22-28): имя `^[A-Za-z_][A-Za-z0-9_]{0,63}$`, запрет `__`; снимок ≤ 200 переменных (сортировка по имени), значение ≤ 200 символов; очередь ≤ 100, TTL 60 с, redeliver 10 с, результатов ≤ 50, игр ≤ 64 (вытеснение самых старых).

### 2.5 Служебные хук-эндпоинты (index.js:2337-2350 на 22:14)

| Метод и путь | Тело | Ответ |
|---|---|---|
| `GET /api/hook/ping` | — | 200 `{ok:true, app:'OpenTranslator'}` |
| `POST /api/hook/hello` | `{exe?, info?}` | 200 `{ok:true}`; пишет `ot_hook_ok.json` в каталог exe, `batch.hello(exe)` |

### 2.6 Смежное: локализация имён (`/api/varloc*`, index.js:2935-3018 на 22:14) — появилась в ходе аудита

| Метод и путь | Тело/query | Ответ |
|---|---|---|
| `GET /api/varloc` | `?gameExe&lang` | 200 `{ok, lang, entries:{orig:entry}, pending}` |
| `POST /api/varloc/batch` | `{gameExe, lang?, engine?, names:[{name,kind}|str] (≤800), auto?}` | 200 `{ok, lang, entries, unknown, pending, queued}` |
| `POST /api/varloc/translate` | `{gameExe, lang?, engine?, names (≤8)}` | 200 `{ok, done:[{orig,entry}], errors, entries}` |
| `POST /api/varloc/set` | `{gameExe, lang?, orig, label, desc?}` | 200 `{ok, lang, orig, entry|null, removed, entries}`; 400 без orig |
| `POST /api/varloc/reset` | `{gameExe, lang?, orig}` | 200 `{ok, entries}` |
| `GET /api/varloc/export` | `?gameExe&lang` | 200 `{version:1, game, lang, entries}` |
| `POST /api/varloc/import` | `{gameExe, lang?, data|entries}` | 200 `{ok, imported, skipped, lang, entries}`; 400 без данных |

Открытые для любого Origin (`BRIDGE_OPEN_PATHS`): `/api/game/translate`, `/api/game/commands`, `/api/game/commands/result`, `/api/hook/hello`, `/api/hook/ping`, `/api/mapper` (GET), `/api/overlay/push`, `/api/overlay/toggle`, `/api/renpy/commands`, `/api/renpy/commands/result`, `/api/renpy/vars/snapshot`. Остальные (включая `/api/cheat/*`, `/api/cheats/*`, `/api/mv/eval`, `/api/renpy/vars/set`, `/api/varloc/*`) требуют «свой» Origin или отсутствие Origin.

---

## 3. Движки и ограничения

### 3.1 RPG Maker MV / MZ
- Покрытие: все вкладки MCenter, кроме Ren'Py-карточки; MZ отличается только `engine: 'mz'` в снимке и отсутствием `_followers` (enable followers вернёт warning). Определение движка для читов: `cheatEngineOf` возвращает `'mv'` и для MV, и для MZ (index.js:394-407), клиент считает оба `mv`.
- Снимок MV (cheatmv.js:223-727): `engine, gold, playtime, mapId, mapName, player{x,y}, mapW, mapH, pass[]` (hex-маска проходимости, максимум 500×500), `items/weapons/armors` (все записи `$dataItems` и т.д. с `count`), `switches`, `variables`, `actors` (все `$dataActors`; `nickname/desc/classId/className/level/exp/hp/mhp/mp/mmp/tp/mtp/inParty`), `classes`, `commonEvents`, `maps`, `mapEvents` (живые `_events`, иначе `$dataMap`), `flags` (11), `speed`, `scanLocks`. Нет `god`, `autosave`, `params/states/skills` у актёров.
- Действия: 40 act (список `ACTS`, cheatmv.js:2060-2101). `lock.apply` ставит `setInterval(applyLocksNow, 300)` в странице игры; `god` — отдельный таймер 800 мс; `autosave` — таймер `min*60000` мс, сохраняет в слот 1.
- Хук MV (hooks/mv/ot_hook.js): чит-файл читает через `require('fs')` при boot и раз в 2 с, исполняет `(0,eval)(cmd)` в контексте страницы при изменении файла или смене инстанса `$gameVariables` (698-721); eval-очередь опрашивает раз в 400 мс (1690-1691), исполняет `new Function(...EVAL_NAMES, code)`, шлёт результат; результат > ~6 КБ уходит XHR'ом (795-817).
- Ограничения: `FontSize` и `AlwaysSpeedUp` в MCenter фактически no-op (B5); `unlockEquip`/`unlockChoice` пишут нестандартные поля (B5); поля актёра Param/State/Skill не отдаются (B6); выбор карты в UI ни к чему не привязан (B7).

### 3.2 RGSS (XP / VX / VX Ace, mkxp-z)
- Снимок (cheatrgss.js:107-442): `engine:'rgss'`, gold, playtime (по Graphics.frame_count или `$game_system.playtime`), mapId/mapName, player, mapW/H, items (≤1500), weapons (≤800), armors (≤800), switches/variables (≤1500), actors (только те, для которых есть `$game_actors[id]`), classes, commonEvents, maps, mapEvents, flags (только noclip, остальные всегда false), speed (`$ot_speed` + `OpenTranslatorLiveFont`), `pass: []`. Нет `scanLocks`.
- Поддержаны GENERATORS (cheatrgss.js:1958-1997): switch.set, var.set, item.set/gain, actor.set/party, gold.set/gain, map.tp/tpEvent/toggleAllSelfSwitch/toggleAllConditions, common.run, scene.push/pop, fix (все 8 имён), enable, god, quick, speed, moveSpeedAdd, expMult, fontSize, alwaysSpeedUp, autosave, saveNow, lock.apply, lock.release, doc.get, doc.apply, scan.search, lock.scan, lock.scanRelease, map.event, map.eventStart, map.eventSelfSwitch, map.eventErase, map.eventMove. Всего 38.
- Возвращают `not supported` (строкой из Ruby): `autosave`, `saveNow`, `lock.apply`, `lock.release`, `doc.apply`, `alwaysSpeedUp` (значение сохраняется в `$ot_speed`), `enable` для всего кроме noclip (`enable.<name>: not supported (RGSS-хук: только noclip)`), неизвестный act (`not supported: <act>`); `saveRaw`/`loadRaw` отсутствуют в GENERATORS → `not supported: saveRaw` / `not supported: loadRaw`.
- Частично: `god` — одноразовый (нет таймера/лок-цикла), `on:false` возвращает строку «god: off (эффект одноразовый — снимать нечего)»; `enable` только noclip; `doc.get` возвращает не объект `{ok,which,json}`, а сразу JSON-строку (в отличие от MV); `fixCrash`/`gotoTitle`/`gotoMap` реализованы; `quick` win/enemyHp* манипулируют HP врагов и `$game_temp.battle_result`.
- `lock.scan` — отдельный Ruby-поток (`$ot_scan_thread`), переприменяет значения каждые 0.4 с (cheatrgss.js:1708-1793); `lock.scanRelease` только обнуляет `$ot_scan_locks`, поток не завершается (B8). Поддерживаемые ключи lock.scan: var, sw, gold, item, weapon, armor, actor_hp/mp/tp/level; нет px/py и actor_exp.
- `rbScanSearch` (1599-1704): var, sw (только bool), gold, item/weapon/armor, actor_hp/mp/tp/level; точное совпадение; лимит 300.
- Хук (hooks/rgss/ot_hook.rb:864-935, 980-1058): поток чит-файла раз в 2 с, `eval(cmd)` без вывода результата; поток eval-очереди раз в 1.5 с, `eval(code, TOPLEVEL_BINDING)`, результат `JSON.generate` → `json_safe`; оба потока без мьютекса.

### 3.3 Ren'Py
- Поддержано: файловые пресеты (`store.x = ...`, `renpy.config.developer = True`; исполняются `exec(cmd, ns)` в `init python`-хуке) и live-редактор переменных store.
- Снимок store (hooks/renpy/ot_hook.rpy:460-481): только `bool/int/float/str` (Py2: +long/unicode), имя — идентификатор ≤64 без `__`, значения — `repr()` ≤199 символов, сортировка по имени, лимит 200 (обрезка по алфавиту, без индикации в UI). Списки/словари/объекты/функции/модули не отдаются и не редактируются.
- Команды: `get`, `set` (строка значения исполняется `eval(raw, {store, renpy, __builtins__})` — т.е. ввод пользователя является Python-выражением), `inc/dec` (число/float, для несуществующей переменной — ошибка). Опрос команд раз в 1.5 с, снимок раз в ~3 с (daemon-потоки, Py2.7-совместимо).
- Ограничения: нет MCenter/скриптового eval-моста/локов/сканера; нет редактирования коллекций; нет локализации значений (только имён через OTLoc). `GET /api/cheat/state` для Ren'Py отвечает `читы для движка не поддерживаются: renpy` (вкладки MCenter для Ren'Py не показываются).

### 3.4 Прочие движки (nw и т.д.)
`cheatEngineOf` может вернуть `nw`/`renpy`/`''`; `cheatLibFor` для них `null` → `/api/cheat/state|act` возвращают 200 `{ok:false, error:'читы для движка не поддерживаются: ...'}`, UI показывает баннер.

---

## 4. Ошибки и баги, найденные в коде

Формат: `файл:строка` — суть → влияние. Номера строк `public/app.js` — на 22:13 (см. §0).

| # | Место | Суть | Влияние |
|---|---|---|---|
| B1 | `server/index.js:2786`, `server/cheatrgss.js:2015-2024`, `85-92`, `public/app.js:5469-5500` (`ccAct`) и `5637-5670` (`ccLocksLoad`) | RGSS `actCode` возвращает Ruby-строку. Ошибки (`'error: ...'`) и `not supported` — это результат с `ok:true` от сервера. Клиент проверяет только `r.ok`, а не префикс строки | Ошибки Ruby и «not supported» показываются как «выполнено». `Load Lock Status` для RGSS всегда рапортует «Загружено значений: N», хотя `lock.apply` не поддерживается и ничего не применено; fallback на `switch.set/var.set` не срабатывает. `enable.*` (кроме noclip), `autosave`, `saveNow`, `saveRaw`, `loadRaw` аналогично «успешны» |
| B2 | `server/cheatmv.js:784-808`, `1876-1878`; `public/app.js:5672-5686` | `lock.apply {kind:'items'}` с плоской картой `{id:count}` применяется только к `_items` (ветка `nested` иначе). UI для оружия/брони шлёт ту же плоскую карту | Лок оружия/брони пишется в `_items` (не тот инвентарь); каждый вызов заменяет `W.__otLocks.items` целиком, предыдущие локи предметов теряются; снятие чекбокса `item-lock` (`app.js:6104-6110`) в игру не отправляется — лок остаётся до `lock.release items`/перезагрузки; в LockStore предметы не сохраняются |
| B3 | `server/cheatmv.js:1976-1988`, `cheatrgss.js:1708-1717`; `public/app.js:4761-4770`, `4788-4795` | `lock.scan` заменяет весь `W.__otLocks.scan` присланным списком; UI собирает только отмеченные чекбоксы текущей таблицы результатов | После нового поиска старые локи исчезают из таблицы; следующий toggle перезаписывает набор — ранее залоченные значения теряют удержание. Отдельного списка активных локов в UI нет. В MV `lock.scanRelease` (`cheatmv.js:1990-1993`) не снимает `__otLockTimer` — интервал 300 мс продолжает работать до перезагрузки страницы игры |
| B4 | `server/cheatmv.js:239-261` (нет `god`/`autosave`), `cheatrgss.js:437-438` (нет `scanLocks`); `public/app.js:5532-5550` | Клиент в `ccApplySnapshot` читает `snap.god` и `snap.autosave`, но ни один бэкенд их не отдаёт; RGSS-снимок не отдаёт `scanLocks` (при этом `lock.scan` в RGSS поддержан) | После перезагрузки страницы/смены игры GodMode и AutoSave показываются выключенными, хотя таймеры в игре могут работать. В RGSS после перезагрузки UI Data Lock не знает активных локов (чекбоксы снимаются), а сами локи в потоке продолжают удерживаться |
| B5 | `server/cheatmv.js:1788-1793`, `1795-1799`, `1432-1453`; `server/cheatrgss.js:1513-1520` | `fontSize` в MV/MZ только пишет `window.__otFontSizeDelta` — потребителей нет (фактический масштаб идёт через `/api/game/font`/`OT_FONT_SCALE`). `alwaysSpeedUp` пишет флаг, который никто не читает ни в MV/MZ, ни в RGSS. `unlockEquip`/`unlockChoice` пишут `_equipDisabled`/`_choiceDisabled`; в стандартных MV/MZ нет методов `enableEquip/disableEquip/enableChoice/disableChoice` и полей, которые движок читал бы | Три контрола MCenter — пустышки (снимок возвращает записанные значения, поэтому выглядят «сохранёнными»). Требует проверки на живой игре для unlockEquip/unlockChoice, но по коду эффекта нет |
| B6 | `server/cheatmv.js:546-562`, `cheatrgss.js:304-309`; `public/app.js:5022-5085` (`ccActorSideHtml`, `ccRenderActorInfo`) | В снимке актёров нет `params`, `states`, `skills`, а кнопки Param/State/Skill в UI есть | Кнопки всегда выводят «— (в снимке нет параметров/состояний/навыков)» |
| B7 | `public/app.js:5111-5155`, `5945-5960` (`map-sel`); `server/cheatmv.js:1029-1050`, `1052-1084` | Селект «Карта» меняет только `S.sel.map` (отображение); `map.tp`/`map.tpEvent` всегда используют текущий `mapId`, параметра карты нет | Выбор другой карты в списке ничего не делает; телепорт на другую карту невозможен |
| B8 | `server/cheatrgss.js:1718-1789`, `1795-1797` | Поток `$ot_scan_thread` — бесконечный `loop { ... sleep 0.4 }`; `lock.scanRelease` только ставит `$ot_scan_locks = nil`, поток не останавливается и не пересоздаётся (`alive?` true). Запись `$game_variables/$game_switches/$game_party/...` идёт из фонового потока | Поток живёт до конца процесса игры (2.5 пробуждения/с, безвредно, но утечка); возможны гонки с главным потоком игры при изменении состояния (RGSS не потокобезопасен) |
| B9 | `server/evalmv.js:63-101`; `server/index.js:2768` | Очередь `EvalMvQueue` без TTL: неотданные команды висят вечно до `maxQueue=100`, после чего `enqueue` бросает 429. `/api/cheat/state` ставит команду каждые 1.5 с при открытой вкладке | При незапущенном/умершем хуке очередь забивается снимками, `state`/`act` начинают получать `очередь команд переполнена (100)`; после запуска игры хук исполняет пачку устаревших снимков (до 20 за опрос) |
| B10 | `server/cheatmv.js:1086-1132` | `map.toggleAllConditions` (каналы `['A']`) делает то же, что `map.toggleAllSelfSwitch` для канала A — переключает self-switch A у всех событий; условия страниц (switch/var/self-switch/item/actor) не анализируются | Кнопка названа «Toggle All Conditions», но переключает только self A; эффект совпадает с частичным self-switch-тоглом |
| B11 | `public/app.js:4834-4841` (`ccMcHtml`), `5945-5960` (`ccOnChange`) | У полей `#ccGodVal_hp/mp/tp` нет `data-cc`; ветка `case 'god-val'` в `ccOnChange` недостижима. Ввод значения без переключения Lock/Max теряется (Enter только делает blur) | Нельзя изменить LockValue, не тронув чекбокс Lock/Max |
| B12 | `server/cheatmv.js:1821`, `1837`, `1845`, `1856` | `autosave`, `saveNow`, `saveRaw`, `loadRaw` жёстко используют слот 1; подтверждений нет | Автосейв и кнопки перезаписывают первый слот сохранения без предупреждения |
| B13 | `server/evalmv.js:35-45`, `server/cheatmv.js:349-385`; `public/app.js:5532-5533` | MV-снимок без ограничений по числу записей (items/actors/switches/vars + `pass` 500×500 ≈ 250 КБ) может превысить `maxResultLen=400000`; `clampResult` режет JSON-строку и возвращает её как строку с `…` | Клиент получает `snapshot` строкой, `ccApplySnapshot` её игнорирует → панель остаётся в состоянии «Загрузка состояния игры…». Плюс `pass` считается 4×w×h вызовов `isPassable` на каждый опрос (1.5 с) — нагрузка на больших картах |
| B14 | `server/cheatrgss.js:408-420`, `1180-1205` | Флаги RGSS-снимка (encounter/menu/save/formation/followers/unlockEquip/unlockChoice/clickToMove/mouseTeleport) всегда false; `enable` в RGSS поддерживает только noclip | UI показывает выключенные чекбоксы для неподдерживаемых функций и позволяет их включать с ответом «not supported» (см. B1) |
| B15 | `server/index.js:389-407` | `cheatEngineOf`: ключи `engine-scan.json` сравниваются в lower-case без `trim`; требуется абсолютный путь; MZ отдаётся как `'mv'` | Косметика: в `/api/cheat/live` MZ подписан `mv`; exe с пробелами/относительным путём может не найти движок |
| B16 | `server/renpyvars.js:56-83`, `207-248`; `public/app.js:2774-2800` и `setInterval` опроса | Ключ игры — сырой `gameExe` (без `normExe`), в отличие от остальных подсистем; снимок обрезается до 200 имён по алфавиту, `snapshotFor` не сообщает `total`/факт обрезки; UI опрашивает `/api/renpy/vars` каждые 3 с для любой выбранной игры (не только Ren'Py) | Дубли записей при другом регистре/слэшах пути; переменные после 200-й (по алфавиту) молча не видны; опрос создаёт записи в `games` для MV-игр (до 64, вытеснение старых) |
| B17 | `server/index.js:326-331` (`BRIDGE_OPEN_PATHS`) | Открыты любому Origin: `GET /api/game/commands`, `POST /api/game/commands/result`, `GET /api/renpy/commands`, `POST /api/renpy/commands/result`, `POST /api/renpy/vars/snapshot` | Любая веб-страница может: прочитать поставленные в очередь команды (код снимка, пользовательский JS, имена/значения Ren'Py-переменных) и их id; отправить поддельный результат по id (в т.ч. подменить снимок, который UI покажет как состояние игры); перезаписать Ren'Py-снимок для любого `gameExe` |
| B18 | `server/evalmv.js:104-121` | `setResult` принимает неизвестный id (пишет запись с пустым `gameExe`) | В связке с B17 — заполнение `results` (до 50) произвольными id, вытеснение настоящих результатов |
| B19 | `server/index.js:2716-2733`; `public/app.js:2355-2384` | `/api/cheats/apply` не сверяет движок пресета с движком игры; UI показывает в одном селекте MV/Ren'Py/RGSS-пресеты | Применение Ren'Py-пресета к MV-игре: хук исполняет `store.money = 999999` как JS → ReferenceError в логе хука, UI рапортует успех |
| B20 | `public/app.js:5607-5621`; `5645-5650` | `ccLocksSave` сохраняет ВСЕ включённые переключатели и ВСЕ ненулевые переменные, а не выбранные пользователем; сеты `S.locks.switches/variables` нигде не заполняются (в UI нет построчных Lock-чекбоксов) | «Save Lock Status» создаёт широкий снимок (сотни записей), «Load» применяет всё это; выборочный лок switch/var из UI невозможен |
| B21 | `public/app.js:5659-5667` | Fallback `ccLocksLoad` при неуспехе `lock.apply` шлёт до 300 последовательных `switch.set/var.set`, каждый с ожиданием до 5 с | При отсутствии ответа хука операция может длиться минуты; прогресса/отмены нет |
| B22 | `public/app.js:5769-5796` | `ccDocFindAll` последовательно вызывает `doc.get` для 9 объектов, каждый до 5 с | До ~45 с при медленном хуке; нет отмены |
| B23 | `hooks/renpy/ot_hook.rpy:402-411` | `set`-значение — произвольное Python-выражение (`eval(raw, ns)` с полным `__builtins__`) | По дизайну, но означает RCE в процессе игры для любого, кто может позвать `/api/renpy/vars/set` (маршрут закрыт Origin-проверкой; локальные процессы без Origin проходят) |
| B24 | `hooks/rgss/ot_hook.rb:864-932`, `980-1058` | Два фоновых потока (`Cheats` и `Eval`) исполняют `eval` в процессе игры без синхронизации; `Cheats#apply!` использует `rescue StandardError`, `Eval` — `rescue Exception` | Возможны гонки при одновременном исполнении команд читов и eval-очереди; `SyntaxError` в чит-файле не валит поток (ловится `rescue StandardError`? нет — `SyntaxError < ScriptError`, не StandardError, упадёт в `apply!` и будет пойман внешним `rescue StandardError` в потоке → исключение выйдет из потока? В `Thread.new` цикл `loop { begin apply! rescue StandardError; end; sleep 2 }`: SyntaxError не StandardError → поток умрёт) |
| B25 | `docs/`: нет `CHEATS-PLAN.md` | Ссылки в `cheatmv.js:10,218`, `cheatrgss.js:13`, `tests/cheatrgss.test.js:104` | Контракт API/снимка не задокументирован в репозитории |
| B26 | `server/evalmv.js:13`, `public/index.html:437`; `server/evalmv.js:8-17` | Комментарии/подсказки говорят «опрос раз в ~1.5 с», фактически MV-хук опрашивает раз в 400 мс (`ot_hook.js:1691`), RGSS/Ren'Py — 1.5 с | Расхождение документации и поведения |

---

## 5. Чего НЕТ (пробел-лист с приоритетами)

### P0 — корректность уже заявленных функций
1. Единый контракт результата act для RGSS: ошибки/`not supported` должны быть `ok:false` (или структурированный `{ok:false,error}`), иначе UI не отличает отказ от успеха (B1).
2. Исправить локи предметов (B2): отдельные kind `item/weapon/armor` или вложенная структура; не заменять весь набор при одном предмете; слать снятие лока; сохранять items в LockStore.
3. Data Lock: хранить локи отдельно от текущих результатов поиска, отдавать полный список активных локов, не затирать набор при новом поиске; в MV чистить таймер при `lock.scanRelease`; в RGSS останавливать поток и отдавать `scanLocks` в снимке (B3, B4, B8).
4. Отдавать в снимке `god` и `autosave` (MV/MZ), чтобы UI восстанавливал состояние после перезагрузки; в RGSS — либо честно помечать god как одноразовый, либо не показывать Lock для RGSS.
5. Убрать/реализовать пустышки: FontSize (MV/MZ), AlwaysSpeedUp, unlockEquip/unlockChoice; либо скрывать их для движков, где они не работают (B5).
6. Отдавать `params/states/skills` актёров или убрать кнопки Param/State/Skill (B6).
7. Телепорт на выбранную карту: параметр `mapId` в `map.tp`/`map.tpEvent` либо убрать селект карты (B7).
8. TTL/очистка очереди eval; не ставить снимок в очередь, если хук не жив (проверять `cheatLive` перед enqueue или ограничить частоту) (B9).

### P1 — функциональные пробелы относительно MCenter/требований

> Примечание: пункты 9–11 относятся к базовому срезу 21:27. В ходе аудита (22:09–22:14) соответствующие подсистемы начали добавляться параллельно (varloc, cheathist, вкладки «Локализация»/«История») — см. Приложение A; ниже фиксируется состояние среза и остаточные требования.

9. **Локализация названий переменных**: в базовом срезе (21:27) отсутствовала полностью. В ходе аудита (22:09–22:13) добавлена подсистема `server/varloc.js` + `/api/varloc*` + `OTLoc` + вкладка «Локализация» + локализация имён в карточке Ren'Py и строках switch/var; тесты `varloc.test.js` появились. См. Приложение A (что осталось проверить).
10. **История изменений/undo**: в базовом срезе журнала действий (кто/что/когда/старое→новое) не было ни для MV/MZ, ни для RGSS, ни для Ren'Py. В ходе аудита добавлен `cheathist` (журнал последних 500 действий через `/api/cheat/act`, вкладка «История» в процессе) — см. Приложение A. Откат «как было» отсутствует: есть только снимки и повторное применение действий, не undo.
11. **Снимки состояния / сравнение / восстановление**: в базовом срезе полного снимка с сохранением/различиями/откатом не было (только `doc.get`/`doc.apply` по одному объекту и Lock-статусы switches/variables). В ходе аудита добавлены серверные снимки состояния (`cheathist`: до 20 снимков, variables/switches/gold/items/weapons/armors, восстановление через act) и маршруты `/api/cheat/snapshot*` — см. Приложение A. Сравнения (diff) снимков и отката к произвольному «до» (кроме как восстановлением снимка) нет; актёры/карта/скрипты в снимок не входят.
12. **Пользовательские пресеты**: `PRESETS` и `MV_PRESETS` зашиты в код; сохранить свой набор команд/JS/Ruby/Python под именем нельзя (только разово через `/api/cheats/apply {commands}` или eval-консоль MV, без хранения и истории).
13. **Избранное/закрепление**: нет пометок «избранное» для переменных/переключателей/предметов, нет быстрого доступа.
14. **Поиск по значению/типу**: в списках фильтр — одна подстрока по id+имени+значению (для предметов — только id+имя, `count` не ищется); нет фильтра по типу (число/строка/bool), диапазону, операторам (`>`, `<`, `!=`), regex; `scan.search` — только точное совпадение.
15. **Группировка/сортировка/пакетность**: плоские списки с жёстким лимитом 300 строк; нет сортировки по колонкам, группировки (по типу/значению/диапазону), мультивыбора и массового изменения; у переменных нет кнопок ±1/±10 (у Ren'Py есть).
16. **Per-row Lock для switches/variables**: UI не позволяет отметить конкретный переключатель/переменную как «Lock»; Save Lock Status сохраняет все ON/ненулевые (B20).
17. **Ren'Py**: нет редактора списков/словарей/объектов, нет отображения полного числа переменных и признака обрезки (200), нет фильтра по значению/типу, нет истории/undo; `get` возвращает только repr в логи.
18. **RGSS**: нет DataEdit-записи (doc.apply), MapEx, автосейва/сейва, AlwaysSpeedUp, enable кроме noclip, `lock.apply`/живого удержания switch/var, `px/py/actor_exp` в сканере; god одноразовый; `doc.get` без записи.
19. **MV/MZ**: нет «Freeze»/Lock значений переменных по отдельности (только сохранённый статус), лока предметов не сохраняется, нет отката `speed/expMult` к исходному (только ручной ввод), нет предупреждений при перезаписи слота 1.
20. **Безопасность моста**: открытые для любого Origin эндпоинты очередей (B17) — нужен per-launch nonce/токен для хуков или ограничение по Referer/Origin.

### P2 — качество и документация
21. `docs/CHEATS-PLAN.md` отсутствует; контракт снимка/act описан только в комментариях кода (B25).
22. Устаревшие комментарии про 1.5 с опрос MV (B26).
23. Нет подтверждений опасных действий (LoadRaw, doc.apply, Clear чит-файла), нет отмены длинных операций (ccLockLoad fallback, ccDocFindAll).
24. Нет валидации значений в `lock.apply`/`LockStore.save` (размер/форма), нет лимита размера файла локов.
25. UI-строки центра читов захардкожены по-русски (не через `tr()`/i18n) — при языке интерфейса en/ja/zh/hi панель остаётся русской (проверить после завершения локализации).
26. Нет индикации «хук онлайн/офлайн» в MCenter (только баннер «нет игр» и таймаут 5 с); нет отмены зависшего act.
27. В `snapshotCode` MV `mapEvents` не отдаёт `erased` — стёртые события остаются в списке/на карте MapEx (в `map.event` erased есть).

---

## 6. Покрытие тестами

Пять профильных файлов проходят. Покрытие по факту:

| Файл | Что реально проверяется | Чего нет |
|---|---|---|
| `tests/cheats.test.js` | структура `PRESETS` (≥6, движки mv/renpy/rgss), `findPreset`, `CheatStore.put/get/clear`, `keyFor` (регистр/слэши); HTTP `/api/cheats/presets|apply|clear|active` (включая 400-ветки, кастомные команды); статические проверки хуков MV/Ren'Py/RGSS (`OT_CHEAT_FILE`, `eval/exec`, Py2.7-маркеры); функциональный прогон MV-хука в vm: применение чит-файла на boot, отсутствие повтора, перечитывание изменённого файла, повтор при новом `$gameVariables` | Нет функциональных тестов Ren'Py/RGSS-хуков на чит-файл; нет проверки соответствия пресета движку; нет проверки синтаксиса команд пресетов (кроме MV-пресетов в mv-eval) |
| `tests/cheatmv.test.js` | экспорт и компиляция всех ACTS; `LiveRegistry`; `LockStore` (виды, битый JSON, атомарность, clear); фейковая MV/MZ-игра: `snapshotCode` (engine mv/mz, gold, playtime, map, player, pass, items/weapons/armors, switches, variables, actors, classes, commonEvents, maps, mapEvents, flags, speed); `actCode`: switch/var/item/gold/actor/party, map.tp/tpEvent, toggleAllSelfSwitch/Conditions, common.run, scene, fix, enable (все 11, включая клики), god (таймер/выкл), quick (боевые проверки), speed/moveSpeedAdd/expMult/fontSize/alwaysSpeedUp, saveNow/saveRaw/loadRaw/autosave, lock.apply/release (switches/variables/items nested+flat/god), doc.get/apply (циклы, `[circular]`, все which) | Нет тестов `scan.search`, `lock.scan`, `lock.scanRelease`, `map.event`, `map.eventStart`, `map.eventSelfSwitch`, `map.eventErase`, `map.eventMove`; нет HTTP-тестов `/api/cheat/*` для MV (только для RGSS); нет проверки, что `god`/`autosave` появляются в снимке (их там нет); нет проверки `snapshot.scanLocks`; нет проверки `fontSize`/`alwaysSpeedUp` на фактический эффект (тесты проверяют только возврат/флаг) |
| `tests/cheatrgss.test.js` | Ruby-баланс `begin/end`/скобок для снимка и всех act; маркеры снимка (поля, методы, ограничители 1500/800), маркеры генераторов (switch/var/item/actor/toggle/scene/fix/enable/quick/doc/not-supported); статика `ot_hook.rb` (поток eval, payload, порядок запуска, rescue); HTTP-интеграция `/api/cheat/state` и `/api/cheat/act` с подставленными результатами хука (snapshot, switch.set, ошибка): `/api/cheat/live` engine=rgss | Нет исполнения Ruby (mkxp-z) — только текстовые маркеры; нет тестов `rbLockScan`/`lock.scanRelease`, `rbScanSearch`, `doc.get` на реальных данных; нет тестов `/api/cheat/locks*`; нет UI-тестов; отсутствуют тесты того, что `not supported`-ответы не считаются успехом (баг B1 не ловится) |
| `tests/mv-eval.test.js` | `MV_PRESETS` (≥7, id, синтаксис `new Function`, toggle), `findPreset`; юнит `EvalMvQueue` (enqueue/валидация/429/maxPoll/sent/pending/results 50/обрезка/объекты/undefined→null); HTTP `/api/mv/presets|eval|result`, `/api/game/commands|result` (pending, чужая игра, 400/404); vm-прогон MV-хука: исполнение кода, результат/ошибка/побочный эффект, JSON, пустая очередь, пресеты noclip/alwaysDash, commandTick 400 мс, работа без игровых объектов | Нет тестов `/api/cheat/*`; нет тестов снимка через очередь; нет проверки таймаутов 5 с/15 с; нет проверки queue overflow сценария (B9) |
| `tests/renpy-vars.test.js` | `validateName`/`sanitizeValue`; `RenpyVars`: set/delta/get, ошибки, очередь, повторная доставка через REDELIVER_MS, result/snapshotUpdated, неизвестный id, лимит 200, фильтр dunder/невалидных/модулей; HTTP `/api/renpy/vars|vars/set|vars/get|commands|commands/result|vars/snapshot`; симуляция хука (set/inc/dec/get, очередь пустеет, повторный result → 404, ошибка не меняет снимок); статика Ren'Py-хука (Py2.7, `eval(raw, ns)`, daemon) и UI-карточки (наличие id/кнопок/функций) | Нет реального запуска Ren'Py; нет тестов `ot_apply_cheats`; нет тестов UI-логики (только строки в файлах); нет тестов нового `/api/varloc*`, `OTLoc`, вкладки «Локализация» |
| Прочее | — | Центр читов (`initCheatCenter`, `cc*`-функции), рендер вкладок, локи UI, сканер UI, DataEdit UI, MapEx canvas — тестов нет вообще. `tests/varloc.test.js` (22:13) покрывает только varloc; `tests/cheathist.test.js` появился в 22:15 и в аудит не входил. |

---

## Приложение A. Изменения, появившиеся в ходе аудита (22:09–22:14)

Эти файлы/маршруты/вкладки отсутствовали в базовом срезе 21:27 и добавлены параллельно во время аудита. Ниже — что видно в копии на 22:14; детальный аудит этих подсистем не проводился, их поведение может меняться.

### A.1 Локализация имён (`server/varloc.js`, `/api/varloc*`, вкладка «Локализация»)
- `VarLocStore`: файл `data/varloc/<sha1(normExe)>.json` (`{v:1, langs:{lang:{orig:{label,desc,src,doubtful,t,k,engine}}}}`), атомарная запись; офлайн-словарь `PHRASES` + разбор составных имён; приоритет источников `user` > `dict` > `auto`; оригиналы/ID/значения не меняются; `localize()` возвращает `{entries, unknown, changed}`, `putAuto()` не перезаписывает `user/dict`, `setUser()`/`reset()`/`exportDoc()`/`importDoc()` (импорт: `user` перекрывает, `auto/dict` только пустые места).
- Маршруты (index.js:2935-3018 в версии 3723 строк): `GET /api/varloc`, `POST /api/varloc/batch` (≤800 имён, авто-очередь перевода при `auto!==false`), `POST /api/varloc/translate` (≤8 имён, синхронно движком), `POST /api/varloc/set`, `POST /api/varloc/reset`, `GET /api/varloc/export`, `POST /api/varloc/import`. Вне `BRIDGE_OPEN_PATHS`.
- Клиент: объект `OTLoc` (app.js:32-165) — `load`, `ensure`, `label`, `title`, `setUser`, `resetUser`, `_apply/_notify`; вкладка «Локализация» (`ccLocHtml`, правка/сброс/перевод/экспорт/импорт, поиск по оригиналу/переводу); `ccLocSync()` вызывается при смене снимка; `OTLoc.onChange` перерисовывает панель; подписи в карточке Ren'Py и строках switch/var через `ccNm` (`OTLoc.label`), поиск учитывает локализованное имя.
- Тесты: `tests/varloc.test.js` (22:13, проходит).
- Остаточные замечания (на 22:14): кандидаты на локализацию ограничены 600 именами снимка; `ccLocNames`/вкладка не покрывают имена, которых нет в текущем снимке; `setUser` пишет `k` с пустым engine, `localize` для `user` это учитывает; запись файла синхронная на каждый batch с изменениями; часть таблиц (предметы/актёры/классы/карты/common) на момент фиксации могла ещё не использовать `ccNm` — проверить после завершения интеграции.

### A.2 История изменений и снимки состояния (`server/cheathist.js`, `/api/cheat/history*`, `/api/cheat/snapshot*`)
- `CheatHistoryStore`: файл `data/cheats/<sha1>.hist.json`; `entries` ≤ 500 (`{t, act, args(санитизированные: id/kind/field/name/which/mode/v/n/x/y/on/inTeam/value/erased/ch, строки ≤120–200), ok, result ≤200, error ≤200}`), `snaps` ≤ 20 (`{id:'sn-…', name ≤80, t, state}`); `READ_ONLY_ACTS = doc.get, map.event, scan.search, lock.scanRelease` (не пишутся в историю); `extractState()` сохраняет только ненулевые примитивы: `engine, variables, switches(1), gold, items, weapons, armors`; `restorePlan()` строит штатные act `switch.set/var.set/gold.set/item.set` (≤200, чанки `RESTORE_CHUNK=80`); `exportSnaps/importSnaps`.
- Маршруты (index.js:2860-2932): `GET /api/cheat/history` → `{ok, entries(свежие первыми), snaps(с counts)}`; `POST /api/cheat/history/clear`; `POST /api/cheat/snapshot {gameExe, name?}` (снимает live-снимок через `liveSnapshotFor`, `extractState`, `saveSnap`; ответ `{ok,id,name,t,counts}`); `GET /api/cheat/snapshot/get?id=` (404 если нет); `POST /api/cheat/snapshot/delete|restore|import`; `GET /api/cheat/snapshot/export`. `restore` проверяет движок снимка (mv↔mz взаимозаменяемы), применяет план через `applyActPlan` (очередь eval + ожидание результатов), пишет запись `snapshot.restore` в историю.
- `/api/cheat/state` теперь через общий `liveSnapshotFor` (index.js:499-533); `/api/cheat/act` для мутирующих act пишет запись в историю (index.js:2829-2833).
- Клиент: вкладка «История» (`ccHistoryHtml`/`ccHistLoad`, app.js:5945+ на 22:14:36) — в процессе; на 22:14 она уже есть в списке вкладок и подгружается лениво.
- Тесты: `tests/cheathist.test.js` на 22:14 отсутствовал; появился в 22:15 (не проверялся).
- Замечания по коду: восстановление снимка применяет только сохранённые ненулевые значения и не сбрасывает переменные/переключатели, ставшие ненулевыми после снимка (полное «как было» не гарантируется); в снимок не входят актёры/карта/общие события/скрипты; `add()` делает синхронное чтение+запись файла на каждое действие (I/O на каждый act); сравнения (diff) снимков нет; `restore` лимитирован 200 командами (первое, что попало в план: switch → variables → gold → items/weapons/armors).

### A.3 Прочее
- `server/index.js` вырос до 3723 строк (22:14:05), добавились `require('./cheathist')`, хелперы `liveSnapshotFor`/`applyActPlan`, маршруты истории/снимков; номера строк маршрутов читов сместились (+49 к версии на 22:13): `presets` 2759, `apply` 2765, `clear` 2783, `active` 2790, `live` 2796, `state` 2810, `act` 2817, `locks` 2839, `locks/save` 2845, `history*` 2860-2870, `snapshot*` 2872-2932, `varloc*` 2935-3018, `mv*` 3029-3060, `renpy*` 3255-3304, `hook/ping` 2337, `hook/hello` 2340; `BRIDGE_OPEN_PATHS` 326-331.
- `docs/CHEATS-PLAN.md` по-прежнему отсутствует.

---

## Итоговое резюме (для отчёта)

1. Каркас читов широкий: MCenter (11 подвкладок + «Локализация» + «История»), файловые пресеты, eval-очередь MV/MZ/RGSS, отдельный live-редактор Ren'Py, хуки для трёх движков; 40 act в MV/MZ, 38 в RGSS; пять базовых тестов и varloc проходят (cheathist-тест появился в 22:15 и не проверялся).
2. Главный системный баг базового среза: RGSS-ответы (`error: ...`, `not supported`) приходят клиенту как `ok:true` — ошибки не видны, `Load Lock Status` в RGSS не работает, но рапортует успех.
3. Локи предметов в MV/MZ сломаны: оружие/броня пишутся в `_items`, каждый `lock.apply` затирает предыдущие локи, снятие чекбокса не применяется, в LockStore предметы не сохраняются.
4. Data Lock теряет блокировки: `lock.scan` заменяет весь список, UI отправляет только отмеченное в текущих результатах; в RGSS поток-удержатель не останавливается после release, `scanLocks` не отдаётся в снимке.
5. Снимок MV/MZ не содержит `god`/`autosave`, а клиент их ждёт → состояние GodMode/AutoSave не восстанавливается после перезагрузки.
6. Три контрола MCenter — пустышки: FontSize (MV/MZ), AlwaysSpeedUp (везде), вероятно unlockEquip/unlockChoice (нестандартные поля); Param/State/Skill актёров всегда пусты.
7. Выбор карты в UI декоративен (нет mapId в map.tp/tpEvent); «Toggle All Conditions» фактически дублирует self-switch A.
8. Очередь eval без TTL: при мёртвом хуке копится до 100 команд, затем 429 на state/act; старые снимки исполнятся при запуске игры.
9. Безопасность моста: `/api/game/commands`, `/api/game/commands/result`, `/api/renpy/commands*`, `/api/renpy/vars/snapshot` открыты любому Origin — можно читать очередь и подделывать результаты/снимки.
10. Локализация имён: в базовом срезе отсутствовала; в ходе аудита (22:09–22:13) добавлена (`varloc.js`, `/api/varloc*`, `OTLoc`, вкладка «Локализация», `varloc.test.js`), интеграция ещё продолжалась на момент фиксации.
11. История/снимки: в базовом срезе отсутствовали; в ходе аудита (22:13–22:14) добавлены `cheathist.js`, маршруты `/api/cheat/history*`/`snapshot*`, вкладка «История» (в процессе); diff снимков и undo нет.
12. Чего по-прежнему нет: пользовательских пресетов, избранного, поиска по типу/диапазону, сортировки/группировки/массового редактирования, построчных локов switch/var, DataEdit/MapEx/сейвов в RGSS, сравнения снимков, подтверждений опасных действий.
13. Тесты покрывают генераторы MV и статику RGSS/Ren'Py, но не исполняют Ruby/Ren'Py, не покрывают scan/map.event-acts, UI центра читов, `/api/cheat/locks*`, HTTP `/api/cheat/*` для MV; тесты `cheathist` появились после среза и не проверялись.
14. Документация: `docs/CHEATS-PLAN.md` отсутствует; комментарии о частоте опроса MV (1.5 с) устарели (фактически 400 мс).
15. Приоритет исправлений: B1–B4 (контракт RGSS, локи предметов, Data Lock, состав снимка) → TTL очереди/безопасность моста → пустышки/недостающие данные → пробелы P1 (история diff/undo, пользовательские пресеты, поиск).
