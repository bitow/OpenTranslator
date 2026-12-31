# OpenTranslator 0.86 — совместимость движков и функций

Дата: 31.12.2026. Таблица заполнена **по фактическим проверкам**; предположения не
используются. Типы проверки:

- **М** — модульные тесты (`tests/*.test.js`) на генераторах кода/логике;
- **И** — интеграционные тесты с фейковым хуком по реальному HTTP-протоколу
  (`/api/game/commands`, `/api/game/commands/result`, `/api/cheat/*`);
- **UI** — живой прогон интерфейса в браузере (Chromium, временный экземпляр 0.86);
- **Ж** — живая игра (запуск игры с хуком): выполнено 31.12.2026 для MZ, VX Ace (mkxp-z),
  Ren'Py и NW.js; для VX и XP игра не стартует под mkxp-z (ограничение среды, см. §9).

Обозначения в таблице: ✅ — реализовано и проверено (тип указан); ⚠️ — реализовано,
проверено частично/не на живой игре; ❌ — не поддерживается; — — не применимо.

## 1. Сводная таблица

| Движок | Подключение (хук) | Читы (MCenter) | Локализация названий | История и снимки | Пресеты | Проверка в 0.86 |
|---|---|---|---|---|---|---|
| RPG Maker MV | ✅ хук 0.85 (без изменений в 0.86) | ✅ 40 действий (`ACTS`), снимок, все редактируемые сущности | ✅ имена из снимка (словарь ru/ja/zh + авто для остальных) | ✅ история + снимки + восстановление пачками + проверка | ✅ движок `mv` | М (cheatmv, mv-eval, mv-hook, cheatpresets), И (cheathist, restore-086, cheat-act-086, misc-086), UI (MCenter, переменные, снимок→восстановление); **Ж** 31.12.2026, «MV-игра A»: 100 перем./100 перекл./2 персонажа/24 карты; var.set/switch.set/gold.set с перечитыванием; снимок 201 команда → 3 пачки → verify 0 расхождений |
| RPG Maker MZ | ✅ тот же MV/MZ-хук | ✅ те же 40 действий (общий JS-хук) | ✅ | ✅ | ✅ (движок `mv` покрывает MZ, `compatEngine`: `mz`→`mv`) | М/И как MV; **Ж** 31.12.2026, «MZ-игра A (v1.02)»: снимок 200 перем./20 перекл./30 предм./50 ор./100 бр./8 персонажей; var.set/switch.set/gold.set/item.set с перечитыванием; снимок 401 команда → 6 пачек → verify 0 расхождений; пресет применён хуком за 1 с (gold 777, var1 5) |
| RPG Maker XP (RGSS1) | ⚠️ хук ставится, `hello` работает; патч окна сообщений XP не срабатывает (известное ограничение 0.85) | ⚠️ генераторы покрывают XP (`$game_party.actors`, резерв), но снимок/действия проверены только М | ✅ | ⚠️ протокол общий с RGSS | ✅ движок `rgss` | М, И; **Ж** — обе XP-игры библиотеки требуют `RGSS104E.dll` и под mkxp-z останавливаются на boot (`RuntimeError: Failed loading RGSS104E.dll`): чит-операции в XP живой игрой не подтверждены |
| RPG Maker VX (RGSS2) | ⚠️ `Data/Scripts.rvdata` определяется, хук ставится | ⚠️ генераторы с ветками VX (`members`, `start_message`) — М | ✅ | ⚠️ | ✅ | М; **Ж** — единственная VX-игра («VX-игра A») под mkxp-z падает на boot `Script '' line e: SyntaxError occurred` (скрипты игры не парсятся Ruby 3.1): VX живой игрой не подтверждён |
| RPG Maker VX Ace (RGSS3, mkxp-z) | ✅ хук 0.85 (`runtime/mkxp-z`) | ✅ 38 действий в `ACTS` RGSS (32 поддерживаются, 6 честно `unsupported`; всего в `UNSUPPORTED` 11) | ✅ | ✅ история + снимок + восстановление пачками + проверка | ✅ движок `rgss` | М + И; **Ж** 31.12.2026, «VX Ace-игра A (mkxp-z)» (ruby 3.1.3): снимок 100/100/200/60/60, 11 персонажей, 52 карты; var/switch/gold/item set с перечитыванием; `lock.apply`/`autosave`/`saveNow`/`doc.apply`/`alwaysSpeedUp` → `unsupported`; `invalid_input` (id 0, gold −5, map.tp null); снимок 521 команда → 7 пачек → verify 0 расхождений |
| Ren'Py | ✅ хук 0.85 (say-шов, очередь команд, снапшот простых переменных) | ⚠️ только простые переменные `store` (int/float/str/bool) через `/api/renpy/vars/*`, полного MCenter нет | ✅ (имена переменных Ren'Py в UI) | ❌ нет | ⚠️ движок `renpy` есть в пресетах; файл читов читает Ren'Py-хук (`exec` команд), в живой игре не проверялось | М + **Ж** 31.12.2026, «Ren'Py-игра A (v1.37)»: hello, снимок 11 переменных `store`, `default_energy_cost` 13→16 (прочитано 16), возврат 13 |
| NW.js / HTML | ✅ DOM-хук 0.85 | ❌ нет | ❌ нет (нет источника имён) | ❌ | ❌ | М + **Ж** 31.12.2026, «NW.js-игра A (v1.0.4)»: hello `nw-dom-hook`, `/api/cheat/state` → «читы для движка не поддерживаются: nw» |

## 2. Детали по читам (MCenter)

### RPG Maker MV/MZ — полный набор
| Раздел | Статус 0.86 | Чем проверено |
|---|---|---|
| Переменные (список, поиск, избранное, правка числа/строки, ±1/±10) | ✅ | И (`cheatmv.test.js` — actCode на фейковой игре), UI-прогон: +1 изменил значение в «игре» |
| Переключатели (список, ON/OFF, переключение) | ✅ | М/И (`cheatmv.test.js`) |
| Предметы / оружие / броня (Set, ±1/±100, Lock для предметов, 0 удаляет) | ✅ | М (`cheatmv.test.js`: клампы, delete при 0) |
| Персонажи (имя, ник, профиль, класс, уровень, опыт, HP/MP/TP, в партии, параметры/состояния/навыки) | ✅ | М (`cheatmv.test.js`, `release-085.test.js` — снимок отдаёт params/states/skills) |
| Золото (set/gain), карта (tp/tpEvent), общие события, события карты, экраны | ✅ | М (`cheatmv.test.js`) |
| GodMode / Lock / AutoSave / скорость / опыт / SaveRaw / LoadRaw / DataEdit | ✅ (MV/MZ) | М (`cheatmv.test.js`), И (release-085) |
| Eval-очередь (60 с TTL, 200 результатов, maxPoll 20) | ✅ | М (`mv-eval.test.js`) |

### RGSS (XP/VX/VX Ace) — честные ограничения
| Действие | Статус | Комментарий |
|---|---|---|
| `switch.set`, `var.set`, `gold.set/gain`, `item.set/gain`, `actor.set/party`, `map.tp/tpEvent`, `map.event*`, `common.run`, `scene.push/pop`, `fix`, `enable`, `god`, `quick`, `speed`, `moveSpeedAdd`, `expMult`, `fontSize`, `doc.get`, `scan.search`, `lock.scan`, `lock.scanRelease` | ✅ реализовано (Ruby-код), проверено М/И и **Ж** (VX Ace: `switch.set`, `var.set`, `gold.set`, `item.set` с перечитыванием состояния) | `actor.*`, `map.*`, `common.run` и прочее в живой игре 0.86 не нажимались (только М/И) |
| `autosave`, `saveNow`, `saveRaw`, `loadRaw`, `lock.apply`, `lock.release`, `doc.apply`, `alwaysSpeedUp`, `dataedit.write`, `mapEx`, `scanLocks` | ❌ `unsupported` (статус + причина, команда в очередь не ставится) | `cheat-act-086.test.js`; карта `cheatrgss.UNSUPPORTED` |
| UI RGSS | ✅ секции AutoSave и SaveRaw/LoadRaw скрыты; Load Lock Status и Apply to game отключены | `cheat-act-086.test.js` (грепы), UI-прогон — MV |

## 3. Локализация названий (`server/varloc.js`)

| Возможность | Статус | Проверка |
|---|---|---|
| Офлайн-словарь ru/en/ja/zh (фразы + токены) | ✅ | М (`varloc.test.js`), UI-прогон: `PlayerGold` → «Золото игрока» |
| Хинди (`hi`) | ✅ офлайн-словарь (140 `PHRASES.hi` + 68 `TOKENS.hi`); составные имена — из токенов с `doubtful:true`, неизвестные — оригинал/машинный перевод | М (`varloc.test.js`, `misc-086.test.js`) |
| Хранение `kind`/`srcLang`, фильтр по типу | ✅ | М + UI-прогон (селект «Все типы / Переменная / …») |
| Приоритет: ручная правка > импорт > словарь > авто > оригинал | ✅ | М (`misc-086.test.js`) |
| Машинный перевод через движок (bf-очередь, кэш, лимит 6/24) | ✅ | М (`varloc.test.js`), `release-085.test.js` |
| Экспорт/импорт, лимит импорта 5000 | ✅ | М (`misc-086.test.js`) |
| Оригинальные имена/ID/значения не меняются | ✅ | М (снимок не изменяется; запись в `data/varloc/<sha1>.json`) |

## 4. История, снимки, восстановление

| Возможность | MV/MZ | RGSS | Ren'Py | NW.js |
|---|---|---|---|---|
| История действий (`/api/cheat/act`, 500 записей, `status`) | ✅ М+И | ✅ М+И | ❌ (нет `/api/cheat/act`) | ❌ |
| Снимок состояния (переменные, переключатели, золото, предметы, оружие, броня) | ✅ И + Ж (401 команда) | ✅ Ж (521 команда) | ❌ | ❌ |
| Восстановление: полный план, `dryRun`, пачки, прогресс, отмена, проверка | ✅ И (`restore-086.test.js`) + UI-прогон + **Ж** (выполнено 401/401, verify 0 расхождений) | ✅ **Ж** (выполнено 521/521, 7 пачек, verify 0 расхождений) | ❌ | ❌ |
| Частичный результат — `ok:false, partial:true` | ✅ И | ✅ код общий | — | — |
| Импорт/экспорт снимков, санитизация импорта | ✅ И | ✅ | — | — |

## 5. Пресеты читов

| Возможность | Статус | Проверка |
|---|---|---|
| CRUD, категории, описание, избранное, привязка к игре, вкл/выкл, копия | ✅ | М (`cheatpresets.test.js`, `misc-086.test.js`), UI-прогон |
| Импорт: выключен, `source:import`, без выполнения | ✅ | М (`misc-086.test.js`) |
| Предпросмотр перед применением (`dryRun`), проверка движка/привязки | ✅ | М + И |
| Совместимость движков: `mv` (MV+MZ), `rgss`, `renpy` | ✅ проверка движка | М |
| Применение к живой игре | ✅ **Ж** (MZ): файл читов `data/cheats/<sha1>.json`, хук применил команды за 1 с (`gold` 777, `var[1]` 5), после `clear` значения возвращены. RGSS/Ren'Py — файл пишется тем же кодом, в живой игре не проверялось | И + Ж |

## 6. Переводчик и пакетный перевод (без изменений в 0.86 — регресс)

| Возможность | Статус | Проверка |
|---|---|---|
| Google, OpenAI-совместимый движок, отключение движка (`enabled:false`) | ✅ | `engines.test.js`, `engines-fallback.test.js` |
| Fallback-движок, повтор (2 попытки на сеть/5xx, без повтора на 4xx) | ✅ | `engines-fallback.test.js`, `release-085.test.js` |
| Дедупликация одинаковых одновременных запросов | ✅ | `release-085.test.js` |
| Кэш trs по игре (`from`/`to` в записи), буферизация записи | ✅ | `trs-session.test.js`, `trs-doc.test.js` |
| Пакетный перевод: stop/clear/prune, прогресс, отмена между шагами | ✅ | `batch.test.js` |

## 7. Прочие подсистемы (регресс 0.86)

| Подсистема | Статус | Проверка |
|---|---|---|
| Файловый менеджер (list/read/write/rename/mkdir/delete→trash/copy/restore-backup/restore-trash/backups) | ✅ | `fm.test.js` + `misc-086.test.js` |
| Оверлей (видимость, последняя строка, настройки position/opacity/fontSize, геометрия `geo`, отрицательные x/y для второго монитора) | ✅ | `overlay.test.js`, `overlay-settings.test.js`, `misc-086.test.js`, UI-прогон |
| Маппер (клавиши/геймпад/оси/конфликты, кнопка «Убрать», профили по играм `games` + `?gameExe=`) | ✅ | `mapper.test.js`, `mapper-devices.test.js`, `mapper-profiles-087.test.js`, UI-прогон |
| Токен моста `X-OT-Hook` (мягкая схема; `OT_HOOK_TOKEN` в env, `data/hook-secret`) | ✅ | `hook-token-087.test.js` (HTTP 403/200, body-эндпоинты, перезапуск), живой прогон MV/MZ, VX Ace, Ren'Py |
| i18n (en/ru/ja/zh/hi, паритет ключей) | ✅ | `i18n.test.js` |
| Безопасность Origin/Host, обложки, BGM, ReDoS | ✅ | `security.test.js` |

## 8. Живые прогоны 0.86 (31.12.2026, временный экземпляр сервера, порт случайный)

Стенд: `createApp` с временными каталогами данных и `publicDir = public/` 0.86; реальные
игры из библиотеки пользователя запускались `POST /api/launch` (хуки уже были
установлены в 0.85, `launch` переустановил их из этой копии 0.86 и прописал свой
`OT_BRIDGE`). После прогона процессы игр убиты (`taskkill /T /F`), значения в играх
возвращены к исходным, файл читов очищен.

| Движок | Игра | Что подтверждено |
|---|---|---|
| MV | MV-игра A | hello `chrome-extension://…/www/index.html` (locale ja-JP); снимок 100 перем./100 перекл./2 персонажа/24 карты/300 общих событий (предметов в игре нет — 0); `var.set` 1 0→7, `switch.set` 1, `gold.set` 0→13 — с перечитыванием; снимок 201 команда → 3 пачки → 201/201, `failed 0`, `verify` 0 расхождений, `var[1]=0` после восстановления |
| MZ | MZ-игра A (v1.02) | hello (`chrome-extension://…/index.html`, locale ja-JP); снимок: 200 переменных / 20 переключателей / 30 предметов / 50 оружий / 100 брони / 8 персонажей / 6 карт / 500 общих событий; `var.set` id1 0→7 (прочитано 7, возвращено 0); `switch.set` 1 `false`→`true`; `gold.set` 0→13; `item.set` 1: 0→1; снимок: 200+20+30+50+100+золото = 401 команда, `dryRun` 6 пачек, async-задание `done` 401/401, `failed 0`, `verify: расхождений 0`, повторное чтение `var[1]=0`; история: `snapshot.restore ok`, `var.set ok` ×2, `item.set ok` ×2, `gold.set ok` ×2 |
| MZ (пресет) | MZ-игра A (v1.02) | пресет `engine:mv` с командой `$gameParty._gold = 777; $gameVariables.setValue(1, 5)`; `apply dryRun` → `compatible:true, bound:true`; `apply` записал файл читов; хук применил за 1 с: `gold=777`, `var[1]=5`; `POST /api/cheats/clear`; значения возвращены `gold.set`/`var.set` → 0/0 |
| VX Ace (mkxp-z) | VX Ace-игра A (mkxp-z) | hello `rgss-ruby-hook` (ruby 3.1.3); снимок 100 перем./100 перекл./200 предм./60 ор./60 бр./11 персонажей/52 карты/39 общих событий; `var.set` 1 0→7, `switch.set` 1, `gold.set` 0→13, `item.set` 1 0→1 — все с перечитыванием; `lock.apply`, `autosave`, `saveNow`, `doc.apply`, `alwaysSpeedUp` → `{ok:false,status:'unsupported'}` (живой хук, команда не ставилась); `var.set id 0`, `gold.set −5`, `map.tp {x:null,y:null}` → `invalid_input`; снимок 521 команда → 7 пачек → 521/521, `failed 0`, `verify` 0 расхождений, `var[1]=0` после восстановления |
| Ren'Py | Ren'Py-игра A (v1.37) | hello Ren'Py-хука; `/api/renpy/vars` — 11 переменных store (`default_energy_cost`, `kitchen_minigame_*`, `_history`, …); `POST /api/renpy/vars/set` `default_energy_cost` 13→16 → снимок обновился (`"16"`), возврат 13 |
| NW.js | NW.js-игра A (v1.0.4) | hello `nw-dom-hook`; `/api/game/font` опрашивается; `/api/cheat/state` → `{ok:false, error:'читы для движка не поддерживаются: nw'}` — честный отказ |
| VX (RGSS2) | VX-игра A | хук hello `rgss-ruby-hook` отправлен, но игра под mkxp-z сразу падает: окно «Script '' line e: SyntaxError occurred» (`106:RPG::Sound_Emission` — скрипты игры не парсятся Ruby 3.1). Чит-операции в VX живой игрой **не подтверждены** |
| XP (RGSS1) | XP-игра A (v0.9) (`Game.exe`) | mkxp-z: «Script 'Audio Extra (fixed)' line 900: RuntimeError: Failed loading RGSS104E.dll» — игра требует свой RGSS-движок, mkxp-z его не заменяет. До остановки: hello, снимок 200 перем./300 перекл. (значения `null`: `$game_variables` ещё не создан), `var.set` → `execution_error` (`NoMethodError: undefined method '[]=' for nil:NilClass`) — честный статус; после остановки скрипта очередь больше не опрашивается (`timeout`, затем `game_not_connected`). Вторая XP-игра («XP-игра B») содержит тот же `RGSS104E.dll` — не проверялась |

01.01.2027 живые прогоны MV/MZ («MZ-игра A»), VX Ace («VX Ace-игра A») и Ren'Py
(«Ren'Py-игра A») повторены уже с хуками, которые шлют `X-OT-Hook`: снимок, `set`-операции,
восстановление снимка и `set` переменной Ren'Py прошли, ответов 403 нет.

Найдено живым прогоном и исправлено: `map.tp` с `{x:null,y:null}` проходил валидацию
(`Number(null)===0` — `isFinite` пропускал) и в RGSS-игре телепортировал игрока в (0,0).
Теперь `cheatArgError` использует `numArg` (не null/''/boolean) для `map.tp`,
`gold.set`, `item.set`; тест — `cheat-act-086.test.js`; повторный живой прогон VX Ace:
`invalid_input` для `map.tp {x:null,y:null}`.

## 9. Что НЕ проверялось в 0.86 живой игрой

- RGSS: `actor.*`, `map.*`, `common.run`, `scene.push/pop`, `god`, `speed`, `expMult`,
  `fontSize`, `doc.get`, `scan.search`, `lock.scan` — только М/И (в живой игре нажимались
  `var.set`, `switch.set`, `gold.set`, `item.set` и отказы).
- Ren'Py: применение пресета (файл читов + `exec`) в живой игре; изменение нечисловых типов.
- VX и XP: игра не стартует под mkxp-z (см. таблицу выше).
- Применение пресета в RGSS-игре живой игрой не проверялось (файл пишется тем же кодом,
  что и для MV/MZ).
