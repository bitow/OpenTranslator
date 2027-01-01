# OpenTranslator 0.87 — протокол тестирования

Дата прогонов: 01.01.2027. Машина: Windows 11, Node.js **v24.19.0**.
Раннер: `tests/run-all.js` — каждый `tests/*.test.js` запускается отдельным процессом
(`spawnSync`, таймаут 60 с), PASS = код выхода 0. Собственного механизма «skipped» нет:
само-пропуск тест делает через `console.log('… skip …'); process.exit(0)`; в 0.87 таких
пропусков нет.

---

## 1. Исходная точка

| Точка | Наборов | Результат |
|---|---|---|
| 0.86 (`c8c13da`, ветка main) | 81 | `81 passed, 0 failed` |
| 0.87-wip, чекпоинт `416e4d1` (ветка `dev-087`, перед волной 01.01.2027) | 88 | `88 passed, 0 failed` |
| 0.87, финал (этот протокол) | 92 | `92 passed, 0 failed` (`real 1m02s`) |
| 0.87, второй проход аудита (фиксы hookAuth/renpy-результата/форматов команд MV/UI инспектора и др., `tests/audit-fixes2-087.test.js`) | 93 | `93 passed, 0 failed` |
| 0.87, чистая копия `git archive HEAD` (эмуляция CI: без runtime-бинарников и `data/`, CRLF-экспорт) | 92 | `92 passed, 0 failed` |

Второй проход (после повторного ревью всех модулей 5 агентами-аудиторами): исправлено
14 групп находок — `hookAuth/hookAuthFor` пускают same-origin UI после верификации хука
(`POST /api/game/translate`, `GET /api/mapper?gameExe=`), `/api/renpy/commands/result`
без `gameExe` находит игру по id команды (`renpyVars.exeForId`), `switch.set`/
`map.eventSelfSwitch`/`map.eventErase` понимают `'false'`/`'0'` (OT_B), `parseCommands`
читает реальный формат команд MV/MZ 311–319/326 (`iterateActorEx` → актёр в p[1],
313/318 → `[mode, actorId, op, stateId|skillId]`), декларативные пресеты (`actions`)
применяются через `actCode` движка, снимки инспектора пишутся с `source:'inspector'`,
`varloc`-inflight считается по языку, инспектор открывает Ren'Py-переменные по
строковому id, euepak v10/v11 пишет размеры блоков (multi-block zlib), `fm.safePath`
ловит висячие симлинки, i18n «Загрузка…» → «Loading…». Полный список — в
`docs/AUDIT-FIXES-087.md` (§ «Второй проход аудита»), регрессии —
`tests/audit-fixes2-087.test.js`.

Найдено чистой копией: `tests/perf-hooks-087.test.js` (`rubyMethod`) требовал LF-концы строк
(`'\n  end\n'`) и падал на CRLF-экспорте (`git archive` с `* text=auto` + `core.autocrlf=true`);
исправлено нормализацией `\r\n → \n` в `read()` теста.

Полный прогон выполняется командой:

```
cd <папка OpenTranslator>
node tests/run-all.js
```

## 2. Итоговый прогон (финал 0.87)

```
$ node tests/run-all.js
… (93 строки PASS)
93 passed, 0 failed
EXIT=0
```

Дата: 01.01.2027. Время полного прогона ~60–65 с. Отдельные наборы, добавленные в этой
сессии (проверялись и поодиночке):

| Команда | Результат |
|---|---|
| `node tests/inspector-matrix-087.test.js` | `ok (661 проверок)` |
| `node tests/inspector-security-087.test.js` | `ok (177 проверок)` (после исправлений §4) |
| `node tests/inspector-mcenter-087.test.js` | `ok` |
| `node tests/inspector-renpy-087.test.js` | `ok` |
| `node tests/gameinspector-087.test.js` | `ok (845 проверок)` |
| `node tests/inspect-mv-087.test.js` | `ok` |
| `node tests/inspect-rgss-087.test.js` | `ok` |
| `node tests/inspector-ui-087.test.js` | `ok` |
| `node tests/perf-hooks-087.test.js` | `ok` |
| `node tests/security-mod-087.test.js` | `ok` |
| `node tests/autotr-087.test.js` | `ok` |
| `node tests/hook-token-087.test.js`, `audit-fixes-087.test.js`, `mapper-profiles-087.test.js`, `perf-087.test.js` | `ok` |
| `node tests/i18n.test.js`, `version-consistency.test.js` | `ok` |

## 3. Новые наборы 0.87 (11 штук: 7 из волны аудита + 4 из этой сессии)

| Набор | Тип | Что проверяет |
|---|---|---|
| `tests/gameinspector-087.test.js` (845 проверок) | И (фейковый хук) | модель сущности, условия, связи, предпросмотр, адаптеры MV/MZ/RGSS/Ren'Py/NW.js, `/api/inspector/*` |
| `tests/inspect-mv-087.test.js` | М/И | `inspectCode(actor/mapLive)`, 6 новых действий MV/MZ, ACTS 46, валидация аргументов |
| `tests/inspect-rgss-087.test.js` | М | RGSS: Ruby-генераторы `inspectCode`/действий (XP/VX/VX Ace-ветки), баланс `begin/end`, `respond_to?` |
| `tests/inspector-ui-087.test.js` | статика UI | контракт `window.OTInspector`, отсутствие id/class-конфликтов с `#ccBody`, `<details>`, экранирование, CSS-переменные темы |
| `tests/inspector-matrix-087.test.js` (661) | И, независимый | §17.1 персонажи, §17.2 карты/события, §17.3 условия, §17.4 связи |
| `tests/inspector-security-087.test.js` (177) | И, независимый | §17.5: скрипты в предпросмотре не исполняются; confirm; частичные ошибки; валидация id/type; лимиты (413); токен; 404/409 очереди eval |
| `tests/inspector-mcenter-087.test.js` | статика UI | фильтр типов значений, пакетное редактирование переменных, `OTInspector.select`, правка локализации, секция «История изменений», i18n-ключи (4 языка) |
| `tests/inspector-renpy-087.test.js` | И | Ren'Py: переменная store адресуется именем из HTTP (entity/relations/list), `__proto__` отклоняется, caps |
| `tests/autotr-087.test.js` | М/И | автоперевод при запуске: прогресс, продолжение, отмена, лимиты, статус |
| `tests/perf-hooks-087.test.js` | статика хуков | тайм-ауты/коалесценция MV, RGSS, Ren'Py, NW.js |
| `tests/security-mod-087.test.js` | М/И | cheathist (оба формата state, лимиты), varloc (прототипы, лимиты), cheatpresets, evalmv, renpyvars |

## 4. Независимая проверка и найденные/исправленные ошибки

Независимый агент-тестировщик (не писавший продуктовый код) создал `inspector-matrix-087`
и `inspector-security-087`. Найдено и исправлено (подробно — `docs/REPORT-087.md` §4.2):

1. **`{ok:false}`-результат act-кода считался успехом** (`applyInspectorActs`):
   настоящий MV/MZ-хук отвечает `{ok:false,error}` → инспектор писал `applied`, хотя
   игра действие не выполнила. Исправлено: `ok:false, status:'execution_error'`,
   `failed++` → `partial:true`. Тест: `result-failure` в `inspector-security-087`.
2. **`activate`/`run-event` на неподключённой игре** ждали 8-секундный таймаут →
   добавлена быстрая проверка LiveRegistry (12 с) → `{ok:false, status:'game_not_connected'}`.
3. **id > 9999** в `/api/inspector/entity` → `not_found` вместо `invalid_input`;
   диапазон 1..9999 → 400.
4. **`entity?type=event&id=1` без mapId** → HTTP 200 с `ok:false`; теперь 400
   (и для `relations`).
5. **Ren'Py (живой прогон)**: карточка переменной store недоступна из HTTP — маршрут
   пропускал только числовой id → 400. Исправлено (имя передаётся адаптеру для Ren'Py),
   тест `inspector-renpy-087`, повторный живой прогон Ren'Py — `entityVariable ok:true`.
6. **`/api/cheat/act` (B3 живого прогона MZ)**: ошибка действия объектом `{ok:false,error}`
   в `result` возвращалась как `ok:true, status:'ok'` и писалась в историю как успешная.
   Исправлено: `ok:false, status:'execution_error'`, история `ok:false`; тест `cheat/act result-failure`.
7. **RGSS `equip.set` (B2 живого прогона VX Ace)**: `change_equip` без предмета у отряда
   молча не менял экипировку, а действие отвечало `ok:true`. Исправлено: сверка
   фактического слота → `ok:false` «экипировка не применена»; тест `inspect-rgss-087`.
8. **UI автоперевода**: статус после запуска опрашивался по id библиотеки вместо exe
   (`/api/autotr/status` ищет по exe) → «нет задачи», прогресс не обновлялся. Исправлено:
   `/api/launch` отдаёт `exe`, UI берёт `r.exe`; статические проверки в `autotr-087` §7.

Сознательно не «исправлено» (документированное поведение): статическая карточка MV/MZ
доступна и без запущенной игры (данные из JSON папки игры) с предупреждением о
недоступном живом снимке — тест это и проверяет (action → `game_not_connected`).

## 5. Живые прогоны (§18 ТЗ), 01.01.2027

Стенд: временный `createApp` (temp-каталоги), `POST /api/library` → `POST /api/launch`,
MV/MZ — старт новой игры через очередь eval (`Scene_Title.commandNewGame()`), ожидание
снимка, затем шаги инспектора. Скрипты и JSON-результаты: каталог стенда (вне репозитория),
`result-{mv,mz,rgss,renpy,nw}.json`).

| Движок / игра | Шаги | Итог |
|---|---|---|
| RPG Maker MV — MV-игра A | caps; list×11 (4 актёра, 10 навыков, 10 состояний, 21 предмет, 4 оружия, 4 брони, 205 карт, 4 класса, 82 общих события, 120 переключателей, 70 переменных); actor entity (актёр #1); skill/state entity; `skill.learn/forget`; `state.add/remove`; `equip.set`; `actor.set` level 1→2→1, hp 450→440→450; карта 40 (42×31, 59 событий) + событие #1 (2 страницы, условие — переменная #1 (имя переменной из System.json) ≥ 1); preview; relations; check; activate `var.set` → recheck met; снимок; restore 220 команд / 3 пачки → verify 0 расхождений; preset save+delete; asset (`www/img/system/Window.png` → 200 image/png); history | `fails: []` |
| RPG Maker MZ — MZ-игра A | то же; 30 актёров, 500 навыков, 40 состояний, 150/150/200 предметов/оружий/броней, 340 карт, 250 переключателей, 200 переменных; `skill.learn` навык #1: [168,225]→[1,168,225]→обратно; `state.add` #2 → `state.remove`; `equip.set` слот 0: оружие #2 2→3 (с предварительным `item.gain` — предмета не было в инвентаре); level 1→2→1, hp 100→90→100; карта 117 (17×13, 5 событий), событие #5 (self-switch A, 111 команд): activate `map.eventSelfSwitch` → страница 0→1, recheck met; restore 951 команда / 12 пачек → verify 0 расхождений; preset; asset IconSet.png | 1 замечание: self-switch не входит в снимок → после отката условие осталось выполненным (`docs/TODO-088.md` T-11) |
| RPG Maker VX Ace (mkxp-z) — VX Ace-игра A | caps (rgss); list (18 актёров, карта 1 100×100 и др.); actor entity актёр #1; `equip.set` слот 0: оружие #1→оружие #2 2 и обратно; level 1→2→1, hp 50→40→50; `skill.learn/forget`, `state.add/remove`; событие #5 (41 команда, условие — предмет #18 предмет #18): activate `item.set` 0→1 → recheck met; restore 386 команд / 5 пачек → verify 0 расхождений; relations 22 узла; preview; asset (Graphics/System/IconSet.png, Graphics/Characters/Behavior4.png → 200 image/png); preset | `fails: []` |
| Ren'Py — Ren'Py-игра A | launch (`autotr start: true, total 20000`), `renpy/vars` 11 переменных; caps: `canInspect:true`, остальные false + notes; list variable 11; entity variable «_history» (значение `False`) — **после исправления §4.5**; relations variable ok; actor/list/preview/check/activate/preset → `unsupported` (честно) | `fails: []` (повторный прогон после фикса — ok) |
| NW.js — NW.js-игра A | launch (`autotr skipped: engine other`), hook hello `nw-dom-hook`; caps все false + notes; list/entity/preview/check/preset → `unsupported` | `fails: []` |
| RPG Maker XP / VX | не проверены: XP-игры требуют `RGSS104E.dll` (под mkxp-z не стартуют), VX-игра падает на boot `SyntaxError` (Ruby 3.1) | не проверено (M-тесты есть) |
| Автоперевод при запуске (реальная MV-игра, временный стенд (вне репозитория), мок-движок с задержкой 15 мс) | `POST /api/launch` → `autotr {started:true, engine:'mv', total:1168, resumed:false}`; статус `active:true done:44/1168 (4%)`; `POST /api/autotr/stop`; «перезапуск приложения» (новый `createApp`, тот же каталог состояния) → `POST /api/launch` → `autotr {started:true, resumed:true, total:1168}`; дожидание → `completed:true, done:1168/1168, errors:0, percent:100`; повторный `POST /api/autotr/start` → `{complete:true}` (строки заново не переводятся); кэш `data/trs/<sha1>.json` записан | `fails: []` |

## 6. Что НЕ проверялось

- Живой браузерный прогон вкладки «Инспектор» (Playwright/Chromium): UI проверен
  статическими тестами (`inspector-ui-087`, `inspector-mcenter-087`) и HTTP-прогонами
  всех эндпоинтов; визуальная проверка вёрстки — на пользователе.
- Запуск события в игре (`run-event`) на живой игре — проверен интеграционно
  (`inspector-matrix-087`, `gameinspector-087`), в живых прогонах шаг не выполнялся.
- XP/VX живьём (см. §5).
- Двухмониторная геометрия оверлея (как в 0.86 — headless).

## 7. Прочее

- `tests/version-consistency.test.js` обновлён на 0.87 (package.json, README(.ru),
  CHANGELOG(.ru) раздел `## 0.87`, документы `docs/*-087.md`, `docs/TODO-088.md`).
- Релизный архив проверяется `node tools/check-release.js <zip> --ver=0.87`
  (`tests/check-release.test.js` — на фикстурах).
- `docs/AUDIT-087.md` ссылается на `tests/inspector-security-087.test.js` — файл создан
  в этой сессии (ранее ссылка была на несуществующий файл).
