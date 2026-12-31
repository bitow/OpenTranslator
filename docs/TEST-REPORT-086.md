# OpenTranslator 0.86 — протокол тестирования

Дата прогонов: 31.12.2026. Машина: Windows 11, Node.js **v24.19.0** (npm 11.17.0).
Раннер: `tests/run-all.js` — каждый `tests/*.test.js` запускается отдельным процессом
(`spawnSync`, таймаут 60 с), PASS = код выхода 0. Собственного механизма «skipped» у
раннера нет: само-пропуск тест делает через `console.log('… skip …'); process.exit(0)`.
В 0.86 таких само-пропусков **нет** (проверено: `ue4ss.test.js`, `unity-bepinex.test.js`
и `unity-il2cpp-live.test.js` реально выполняются — бинарники сторонних компонентов на
диске присутствуют).

---

## 1. Исходная точка (до изменений)

```
$ cd OpenTranslator
$ git rev-parse --short HEAD
1f7336e            (ветка main, рабочая директория чистая)
$ node -v
v24.19.0
$ node tests/run-all.js
… (73 строки PASS)
73 passed, 0 failed
EXIT=0
```

Дата запуска: 31.12.2026, 23:19–23:20. Наборов: 73 (73 `*.test.js` в `tests/`).

## 2. Итоговый прогон (после изменений)

```
$ cd OpenTranslator
$ node tests/run-all.js
… (81 строка PASS)
81 passed, 0 failed
EXIT=0
```

Дата запуска: 01.01.2027 (после T-03/T-05/T-06/T-07 и аудита кода). Наборов: **81**
(73 существующих + 8 новых: `restore-086`, `cheat-act-086`, `misc-086`, `check-release`,
`mapper-profiles-087`, `hook-token-087`, `perf-087`, `audit-fixes-087`). Промежуточные полные
прогоны: 76/76 (23:39–23:58), 77/77 (00:02), 80/80 (после задач 0.87), 81/81 (после аудита кода).

- Пройдено: **81**
- Упало: **0**
- Пропущено (само-пропуск): **0**
- Предупреждения раннера: **0**
- Код выхода: **0**

Изменённые существующие наборы:

| Набор | Что добавлено | Результат |
|---|---|---|
| `tests/mv-eval.test.js` | дефолт `maxResults = 200`; вытеснение на явном `maxResults: 50`; пачка из 80 команд не теряет первый результат | PASS |
| `tests/version-consistency.test.js` | версия 0.86 (package.json, README en/ru), разделы CHANGELOG 0.86 и 0.85, версия сборки Unity-хуков 0.85, наличие документов 0.86 | PASS |

Расширены `varloc.test.js` (hi: PlayerGold/CurrentHP/Gold/BossWave/неизвестное, все записи имеют `hi`) и `misc-086.test.js` (hi-ветка словаря).

Новые наборы (запускались и отдельно):

| Набор | Что проверяет | Отдельный запуск |
|---|---|---|
| `tests/restore-086.test.js` | `restorePlan` > MAX_RESTORE (1704 команды), `restorePlanInfo`, `sanitizeState`; HTTP: `dryRun` (7 команд, 0 выполненных), синхронное восстановление + `verify.ok`, частичное восстановление (`ok:false, partial:true`, расхождение по var#2), async-задание с прогрессом (`state:done`, `applied 7`), отмена, 404 на неизвестное задание, история (`status: ok` и `partial`), пустой снимок, `getResult` неизвестного id → null | `restore-086.test.js: ok` |
| `tests/cheat-act-086.test.js` | `cheatrgss.actStatus`/`UNSUPPORTED` (11 действий), `cheatmv.actStatus`; HTTP с фейковыми RGSS и MV хуками: `lock.apply`/`autosave` → `status:'unsupported'` и **0 команд** в очереди; `invalid_input` (id 0, gold −5, item −1, map.tp без координат); `game_not_connected` < 1500 мс; `execution_error` (RGSS `error: …`); `timeout` (~5 с, команда ушла в очередь); `ok`; история со `status`; статические проверки UI (var-gain, data-str, RGSS-секции, ccUnsupAttr, i18n) | `cheat-act-086.test.js: ok` |
| `tests/misc-086.test.js` | `varloc`: `dictLabel` ru/ja/hi (hi → null), `kind`/`srcLang`, приоритет user > импорт > dict > auto, лимит импорта 5000 (`limited:true`); пресеты: импорт `enabled:0`/`source:import`, `copy`, `setEnabled`, `bindGame`; ФМ: `.otbak` → `backups()` → `restoreBackup`, `copy` без перезаписи, корзина с `.otmeta.json` → возврат в `sub/…`, старая запись корзины → в корень; `OverlayStore`: старый файл без `geo`, `setGeo`/`getGeo` переживают перезапуск, невалидная геометрия отклоняется, отрицательные x/y (−1920/−120) приняты, −20000 отклонён; HTTP: `POST/GET /api/overlay/geometry` (200/400; `{x:-1}` → 200), `/api/hook/hello` (несуществующий каталог / `.txt` / относительный путь / существующий `.exe` + `Origin: null` / чужой Origin → 403), `fm/write` → `backups` → `restore-backup` через HTTP; UI-грепы (кнопки ФМ, пресеты, снимки, локализация, маппер, overlay, i18n-ключи) | `misc-086.test.js: ok` |
| `tests/check-release.test.js` | `tools/check-release.js`: полный набор обязательных компонентов + `--ver=0.86` → exit 0; `data/config.json` → exit 1; `data/fonts/*` и `data/library.json=[]` допустимы; удалённый `ot_rgss_launcher.exe` → exit 1; несовпадение версии 0.86 ≠ 0.87 → exit 1 | `check-release.test.js: ok` |
| `tests/mapper-profiles-087.test.js` | T-06: профиль игры не меняет общую таблицу; `games` в файле (`sha1(exe)`), старый плоский файл, битые записи; `removeProfile`/`reset(exe)`/`importProfile` (лимит 100, `__proto__`/невалидные пропущены)/`exportProfile`; конфликты в таблице игры; `forgetDevice` чистит и профили; HTTP: `GET/POST /api/mapper` с `gameExe`, `profiles[]` с именем из библиотеки, `import`/`removeProfile` без exe → 400; хуки передают `gameExe`; UI `#mapProfile`/`#btnMapProfileDel`/`mapperReqBody` | `mapper-profiles-087.test.js: ok` |
| `tests/hook-token-087.test.js` | T-05: до токена запросы без `X-OT-Hook` разрешены; чужой токен → 403; верный → 200 и включает проверку (дальше без заголовка 403); другая игра не затронута; `commands/result`, `translate`, `hook/hello`, `overlay/push`, `renpy/*` → 403 без токена / ок с токеном; `data/hook-secret` 64 hex; токен переживает перезапуск; CORS `Content-Type, X-OT-Hook`; статика хуков и launch env | `hook-token-087.test.js: ok` |
| `tests/perf-087.test.js` | T-07: `DEFAULTS.maxResultLen >= 1e6`; снимок 20000 переменных (~0,75 МБ) проходит объектом, сверх лимита — строка-обрезка с «…»; UI-потолок `CC_MAX_ROWS = 300`, `.slice(0, CC_MAX_ROWS)`, подпись «показано / всего», `ccRefreshList` | `perf-087.test.js: ok` |

## 3. Статические проверки

- `node --check` по всем изменённым JS (`server/*.js`, `public/app.js`, `public/i18n.js`,
  тесты) — без синтаксических ошибок.
- Скан id: все `$('#id')`/`getElementById('id')`/`querySelector('#id')` из `public/app.js`
  (309 уникальных id) присутствуют в `index.html`/`app.js`/`overlay.html`; в `index.html`
  87 кнопок с `id`, из них **0** без упоминания в `app.js` (до 0.86 было 1 — `#sideSession`).
- `git diff --stat`: 20 изменённых файлов, +1262/−135 строк; 3 новых теста, 6 новых документов.

## 4. UI-проверка (живой браузер, Chromium, browser_exec)

Стенд: временный экземпляр приложения (`createApp` с временными каталогами данных,
`publicDir = public/`), порт 37986, фейковая MV-игра (хук опрашивает `/api/game/commands`
и отвечает фикстурой снимка/значений), язык интерфейса `ru`. Консоль: `window.__errs`
(перехват `error`/`unhandledrejection` через `Page.addScriptToEvaluateOnNewDocument`) —
**пусто на всех шагах**.

| Шаг | Что сделано | Результат |
|---|---|---|
| 1 | Открыт `http://127.0.0.1:37986/`, заголовок, 5 вкладок (`library/translate/tools/settings/main`), статус соединения | ✓ «подключено», вкладки на месте |
| 2 | Смена языка `en` → `ru` через `#langSelect` | ✓ `#sideGame`/`#sideState` переведены обратно на русский |
| 3 | Вкладка «Инструменты», ожидание опроса живой игры (1 с) | ✓ `OTCheatCenter.state`: exe найден, `engine:'mv'`, `games:1`, снимок получен (`variables:3`) |
| 4 | MCenter отрисован | ✓ значения: золото 1234, карта «Деревня», кнопки меню/сцен |
| 5 | Подвкладка «Переменные» | ✓ строки «1: Золото игрока», «2: Имя игрока», «3: Zero» (офлайн-словарь); типы полей: number/text/text (строковая переменная — текстом) |
| 6 | Клик «+1» у переменной 1 | ✓ значение в фейковой игре 500 → 501 (через `/api/cheat/act` → хук) |
| 7 | Подвкладка «История», ввод имени, «Сохранить снимок» | ✓ `snaps:1`, сообщение «Снимок сохранён: UI-снимок» |
| 8 | Переменная 1: «+10» | ✓ 501 → 511 |
| 9 | «Восстановить» (confirm подменён на true) | ✓ предпросмотр (`dryRun`) → async-задание → сообщение «Восстановлено команд: 10 / 10 · проверка пройдена», значение вернулось 501 |
| 10 | Подвкладка «Локализация» | ✓ селект «Все типы / Переменная / Переключатель / Предмет / Оружие / Броня / Персонаж / Класс / Общее событие / Карта»; фильтр `variable` → 3 строки; колонки: оригинал, отображение (локализовано), источник |
| 11 | Подвкладка «Пресеты»: создание «Тест-пресет», «Копия», переключатель вкл/выкл | ✓ 1 → 2 пресета («Тест-пресет (копия)»), `enabled` копии сброшен в 0 кнопкой «Выкл» |
| 12 | Файловый менеджер (вкладка «Инструменты» → «Файлы игры») | ✓ кнопки `btnFmCopy`, `btnFmRestoreBackup`, блок «Бэкапы и корзина»: «бэкапов: 0 · в корзине: 0» → «бэкапов и записей корзины нет» |
| 13 | Маппер (вкладка «Настройки»): два действия на `KeyK` | ✓ «Конфликты привязок: клавиша KeyK → translate-toggle, translate-retry» + 2 кнопки «Убрать: …»; клик «Убрать» → конфликт исчез (`conflicts:0`, привязка очищена) |
| 14 | `overlay.html` в отдельной вкладке | ✓ загрузился, `#plate`/`#dst` на месте, `fetch('/api/overlay/geometry')` → `{ok:true, geo:null}`; `POST /api/overlay/push` → через 1.2 с `#dst` = «Привет из игры», `#src` = «Demo» |
| 15 | Геометрия оверлея со страницы оверлея | ⚠️ в headless-окне `window.outerWidth/outerHeight = 0`, поэтому `curGeo()` возвращает null и геометрия не отправляется (защита от мусорных значений). Логика сохранения/валидации/восстановления проверена юнит- и HTTP-тестами (`misc-086.test.js`) |

Найденная и исправленная в ходе UI-прогона ошибка: кнопки «Убрать» у конфликтов маппера
не срабатывали, т.к. обработчик `data-mapclear` был навешен только на `#mapperTable`
(блок конфликтов лежит вне таблицы). Делегирование перенесено на `document`, добавлен
статический тест (`misc-086.test.js`), UI-прогон повторён — конфликт снимается.

## 5. Интеграционные проверки (HTTP, фейковые хуки)

- Восстановление снимка: `restore-086.test.js` — полный цикл через реальный HTTP
  (снимок → изменение → `dryRun` → восстановление → `verify` → частичный случай →
  async-задание → отмена).
- Статусы действий: `cheat-act-086.test.js` — два фейковых хука (MV и RGSS) одновременно.
- Пресеты/ФМ/оверлей/`hook/hello`: `misc-086.test.js` — HTTP-часть с реальным сервером
  на случайном порту и временными каталогами данных.
- Регресс существующих интеграционных наборов: `cheathist`, `cheatrgss`, `cheatmv`,
  `cheatpresets`, `varloc`, `fm`, `overlay`, `overlay-settings`, `mapper`, `security`,
  `release-085`, `mv-hook`, `mv-message-refresh`, `nw-hook`, `renpy-vars`, `engines-fallback`,
  `batch`, `trs-*`, `i18n`, `version-consistency` — PASS.

## 6. Реальные игры (живые прогоны 0.86, 31.12.2026)

Стенд: временный экземпляр `createApp` (свои временные каталоги данных, `publicDir` 0.86),
реальные игры из библиотеки пользователя (хуки в них уже были установлены в 0.85;
`POST /api/launch` переустановил их из копии 0.86 и прописал `OT_BRIDGE` на порт стенда).
Скрипты стенда — временные, вне репозитория. После каждого прогона процесс игры убит `taskkill /T /F`, изменённые значения
возвращены, файл читов очищен; живых процессов игр после прогонов не осталось.

| Движок | Игра | Результат |
|---|---|---|
| MV | MV-игра A | ✅ hello; снимок 100 перем./100 перекл./2 персонажа/24 карты/300 общих событий; var.set 0→7, switch.set, gold 0→13 (перечитано); снимок 201 команда → 3 пачки → 201/201, verify 0 расхождений, var[1]=0 |
| MZ | MZ-игра A (v1.02) | ✅ hello; 200/20/30/50/100, 8 персонажей, 6 карт; var.set 0→7, switch false→true, gold 0→13, item 1: 0→1 (перечитано); снимок 401 команда → 6 пачек → 401/401, failed 0, verify 0 расхождений |
| MZ, пресет | MZ-игра A (v1.02) | ✅ пресет `engine:mv` применён живым хуком через файл читов за 1 с (gold 777, var1 5); `clear` + возврат значений |
| VX Ace (mkxp-z) | VX Ace-игра A (mkxp-z) | ✅ hello `rgss-ruby-hook` (ruby 3.1.3); 100/100/200/60/60, 11 персонажей, 52 карты; var/switch/gold/item set с перечитыванием; `unsupported` для lock.apply/autosave/saveNow/doc.apply/alwaysSpeedUp; `invalid_input` для id 0 / gold −5 / map.tp null; снимок 521 команда → 7 пачек → 521/521, verify 0 расхождений |
| Ren'Py | Ren'Py-игра A (v1.37) | ✅ hello; 11 store-переменных; set `default_energy_cost` 13→16 (прочитано 16), возврат 13 |
| NW.js | NW.js-игра A (v1.0.4) | ✅ hello `nw-dom-hook`; читы честно `unsupported` («читы для движка не поддерживаются: nw») |
| VX (RGSS2) | VX-игра A | ❌ игра под mkxp-z падает на boot: `Script '' line e: SyntaxError occurred` (скрипты не парсятся Ruby 3.1); хук hello успел отправить. Чит-операции не подтверждены |
| XP (RGSS1) | XP-игра A (v0.9) | ❌ игра требует `RGSS104E.dll` → `RuntimeError: Failed loading RGSS104E.dll`; до остановки: hello, снимок (200 перем./300 перекл., значения null), `var.set` → `execution_error`; после остановки скрипта очередь не опрашивается |

Найдено живым прогоном: `map.tp` с `{x:null,y:null}` проходил валидацию (`Number(null)===0`)
и в VX Ace-игре телепортировал игрока (0,0). Исправлено: `numArg` в `cheatArgError`
(gold.set, item.set, map.tp), тест в `cheat-act-086.test.js`; повторный живой прогон VX Ace
подтвердил `invalid_input`. После исправления — полные прогоны 76/76 (23:58) и 77/77
(01.01.2027 00:02, добавлен `check-release.test.js`).

Подробности по каждой игре — `docs/COMPATIBILITY-086.md` §8–9.

## 7. Ограничения протокола

- `tests/run-all.js` считает PASS/FAIL по коду выхода; отличить «тест прошёл» от
  «тест сам пропустился» раннер не умеет — для 0.86 проверено вручную, что само-пропусков
  нет.
- Таймаут набора 60 с: `cheat-act-086.test.js` включает ~5-секундную проверку `timeout`
  и укладывается в лимит (полный прогон набора ~6–7 с).
- UI-прогон выполнялся в headless-браузере: `outerWidth/outerHeight = 0`, окна оверлея
  и `window.open` не позиционируются — эти места проверены только логически/тестами.

## 8. Релизный пакет 0.86

Собран полный архив (31.12.2026, Python `zipfile`, deflate-6):

```
OpenTranslator-0.86-full.zip
  ~1398 файлов, 108 МБ исходно → ~44 МБ архивом
  sha256 — в файле OpenTranslator-0.86-full.zip.sha256 рядом с архивом
```

В корне архива — `OpenTranslator/`. Исключено: `.git/`, `data/` (данные пользователя),
`node_modules/`, `.trash/`, `hooks/unity/refs/`, `hooks/unity/il2cpp/bin|obj`, `*.otbak`,
`*.log`, `.env`. Включены runtime-компоненты, которые не хранятся в git
(`runtime/mkxp-z/`, `runtime/rgss-launcher/ot_rgss_launcher.exe`, `hooks/unity/bepinex/`,
`hooks/unity/melonloader/`, `hooks/unity/bin/`, `hooks/ue/ue4ss/`).

Проверка полноты пакета (новый инструмент):

```
$ node tools/check-release.js "…/0.86/OpenTranslator-0.86-full.zip" --ver=0.86
Пакет: …/OpenTranslator-0.86-full.zip (zip)
Корень: OpenTranslator; файлов: 1397; package.json version=0.86
Обязательные компоненты: все на месте (14 файлов, 3 каталогов)
ИТОГ: пакет полный
exit=0
```

Тест инструмента — `tests/check-release.test.js` (полный набор → 0; `data/config.json` → 1;
`data/fonts` + пустая `library.json` допустимы; нет `ot_rgss_launcher.exe` → 1; версия ≠ →
1). Публичная чистая копия (`OpenTranslator-Public`, отдельный README) в этом раунде
не собиралась — см. `docs/TODO-087.md` (T-08).


## 9. Замер производительности MCenter (T-07, Chromium, стенд с фейковым MV-хуком)

Стенд: `perf-stand.js` (временный `createApp`, фейковый MV-хук отвечает снимком с N
переменными, 2000 переключателями, 500 предметами, 200 оружий/брони), UI открыт в
Chromium, замер — `performance.now()` вокруг синхронного `click()`/`input`.

| Снимок | Операция | Время | DOM |
|---|---|---|---|
| 4000 перем. | вкладка «Переменные» | 6.6 мс (повтор 5.5–5.6 мс) | 300 строк, 3600 узлов, 260 КБ html |
| 4000 | поиск «3999» | 4.9 мс | 1 строка («1 / 4000») |
| 4000 | поиск «var 1» | 6.2 мс | 300 строк («300 / 4000») |
| 4000 | очистка поиска | 5.1 мс | 300 строк |
| 20000 перем. | вкладка «Переменные» | 5.5 мс | 300 строк («300 / 20000») |
| 20000 | поиск «19999» / «PlayerGold» | 8.2 / 9.1 мс | 1 строка / 300 строк |
| 2000 перекл. | вкладка «Переключатели» | 6.6 мс | 300 строк («300 / 2000») |
| 500 предметов | вкладка «Предметы» | 3.4 мс | 300 карточек, 1500 узлов |

До правки: снимок 20000 переменных (~0,75 МБ) не приходил — `EvalMvQueue.maxResultLen`
400000 обрезал результат, API отвечал «снимок игры не JSON (слишком большой?)»
(воспроизведено на стенде: `stateErr` = эта строка). После подъёма лимита до 2000000
снимок 20000 переменных приходит целиком (5.5 мс на рендер). Виртуализация не нужна:
список режется `CC_MAX_ROWS = 300`, подпись «показано / всего».


## 10. Аудит кода 01.01.2027 и «чистая» копия (как CI)

- Аудит: 5 параллельных статических ревью; найдено 109 замечаний, исправлено ~50 (все high,
  большинство medium), отложенные — `docs/TODO-087.md`; подробно — `docs/AUDIT-FIXES-087.md`.
  Регрессии: `tests/audit-fixes-087.test.js` (13 блоков), `tests/hook-token-087.test.js`
  расширен (preflight OPTIONS, `/api/game/font`, `POST /api/mapper` с чужого Origin, batch-токен,
  NW-хук).
- «Чистая» копия: `git ls-files` (210 отслеживаемых файлов, без `data/` и игнорируемых
  runtime-бинарников — ровно то, что получает CI `.github/workflows/ci.yml` на windows-latest)
  → `node tests/run-all.js`: **81 passed, 0 failed**, exit 0; `node server/index.js --no-browser`
  из этой копии поднимается и отдаёт `GET /` → 200 (создаёт `data/hook-secret`).
