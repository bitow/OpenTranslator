# Аудит OpenTranslator 0.85

Дата: 31.12.2026. Объект: `OpenTranslator (корень репозитория)`.
Исходный срез — версия 0.2.0 (package.json), 67 наборов тестов, 67 passed / 0 failed.

> Git-репозитория в каталоге нет (`.git` отсутствует), поэтому `git status`/ветки
> недоступны; аудит выполнен по файлам на диске. Подробные отчёты по направлениям:
> `docs/audit/translation.md`, `docs/audit/engines.md`, `docs/audit/security-fm.md`,
> `docs/audit/cheats.md`.

## 1. Методика

1. Изучено дерево каталогов, `package.json`, README/README.ru, CHANGELOG, `docs/ARCHITECTURE.md`.
2. Прочитаны серверные модули (`server/*.js`), интерфейс (`public/*`), хуки (`hooks/*`), тесты (`tests/*`).
3. Запущены исходные тесты: `node tests/run-all.js` → **67 passed, 0 failed**.
4. Поиск TODO/FIXME/заглушек: 4 пометки TODO в хуках Ren'Py/RGSS (перехват клавиш
   в них закрыт маппером позже), остальные «заглушки» — комментарии и фикстуры тестов;
   фиктивные кнопки UI выявлены отдельно (см. §5).
5. Параллельный аудит вёлся четырьмя субагентами (перевод, движки, безопасность/ФМ/UI-сервисы, читы);
   их отчёты лежат в `docs/audit/` и использованы при составлении этого документа.
6. После исправлений: `node tests/run-all.js` → **71 passed, 0 failed** (+4 новых набора).

Статусы: **WORKING** — подтверждено тестами; **PARTIAL** — частично; **EXPERIMENTAL** —
экспериментально; **BROKEN** — найдены ошибки; **NOT IMPLEMENTED** — отсутствует;
**UNVERIFIED** — код есть, работоспособность не подтверждена.

## 2. Сводная таблица модулей (срез до работ)

| Модуль | Статус | Реализовано | Проблемы (до 0.85) | План/статус исправления |
|---|---|---|---|---|
| `server/index.js` (HTTP/API) | WORKING | ~90 маршрутов `/api/*`, статика, Host/Origin-гвард, bridge, лимиты тела, запуск игры | Нет fallback/повтора перевода, нет дедупликации; `sess.count` (несуществующее поле) в AI-контексте; пресеты без проверки движка; RGSS-ошибки как успех | Исправлено в 0.85 (fallback+retry, dedupe, поле, проверка пресета, RGSS ok:false) |
| `server/engines.js` | WORKING | google single/batch, openai `/chat/completions`, таймауты, `/models`, AI-помощник | Нет retry/fallback; `enabled` игнорировался; `/models` на каждый запрос; нет перевода имён | Исправлено: fallback в index.js, проверка `enabled`, кэш модели, `translateVarName` добавлен |
| `server/trs.js` (кэш) | WORKING | `data/trs/<sha1>.json`, `{from,to,dst,t}`, атомарная запись, `putMany/update/merge/clear` | Нет полей provider/model/контекста; синхронная запись | Принято как ограничение (совместимость формата сохранена) |
| `server/glossary.js` | PARTIAL | global + per-game, `set/remove/apply` | Нет импорта/экспорта, нет границ слов, чтение диска на каждый перевод | Не менялось в 0.85; зафиксировано в ограничениях |
| `server/batch.js` | PARTIAL | BatchRunner (backup→hooks→doc→перевод→launch), экстракторы MV/Ren'Py/RGSS/KrKr/Wolf, пул прогрева | `opts` протекают между вызовами; нет stop/clear | Не менялось; зафиксировано |
| `server/langdetect.js` | PARTIAL | Определение письменностью (ja/ko/ru/zh/en) | Детект по одной строке в живом роуте | Не менялось |
| `server/session.js` | WORKING | Счётчик и лог сессии | Не учитывал кэш-хиты | Исправлено (record на кэш-хите) |
| `server/cheats.js` | WORKING | Каталог пресетов, `CheatStore` (файл читов) | Пресет не сверялся с движком | Проверка движка добавлена в `/api/cheats/apply` |
| `server/cheatmv.js` | WORKING | Снимок + 40 actions MV/MZ, LiveRegistry, LockStore | Нет `god/autosave` в снимке; нет params/states/skills актёров; телепорт игнорирует выбранную карту; фиктивные FontSize/AlwaysSpeedUp/unlockEquip/unlockChoice | Исправлено: поля снимка, param/state/skill, `mapId` в map.tp/tpEvent; фиктивные контролы убраны из UI |
| `server/cheatrgss.js` | PARTIAL | Снимок + actions RGSS через eval-мост; `not supported` для части действий | Ошибки/`not supported` приходили как успех; нет params/states/skills; `lock.apply` не поддержан | Исправлено: ошибки → `ok:false` (сервер), param/state/skill добавлены |
| `server/evalmv.js` | WORKING | Очередь команд, лимиты, результаты | Очередь без TTL — протухшие снимки забивали её | Исправлено: TTL 60 с |
| `server/renpyvars.js` | WORKING | Live-переменные Ren'Py (очередь/снимок/правка) | Ключ по сырому exe; UI показывает оригинальные имена | Показ имён локализован в UI (`OTLoc`); ключ не трогали |
| **`server/varloc.js` (новый)** | WORKING (новое) | Офлайн-словарь имён, кэш по игре/языку/движку, ручные правки, импорт/экспорт | — | Добавлено в 0.85; тесты `tests/varloc.test.js` |
| **`server/cheathist.js` (новый)** | WORKING (новое) | История действий (500), снимки состояния (20), восстановление, экспорт/импорт | — | Добавлено в 0.85; тесты `tests/cheathist.test.js` |
| `server/fm.js` | PARTIAL | Песочница игры, list/read/write/rename/mkdir/delete→trash/search, архивы xp3/pak/pck/wolf (чтение) | Нет восстановления из `.trash`/копирования; запись не атомарна; «висячий» симлинк | Не менялось в 0.85; ограничения задокументированы |
| `server/mapper.js` | WORKING | 5 действий, клавиши+модификаторы, геймпад/оси, профиль устройств | Нет конфликт-детекта и профилей per-game | Не менялось |
| `server/overlay.js` + `overlay.html` | PARTIAL | Хранилище строки, настройки, toggle, topmost | Состояние в памяти (теряется при рестарте), нет пересчёта при смене разрешения | Не менялось |
| `server/library.js`, `config.js` | WORKING | Библиотека/конфиг, атомарная запись, `.corrupt` | Нет валидации схемы config/library | Не менялось |
| `server/covers.js`, `bgm.js`, `background.js`, `themes.js`, `errorreport.js` | WORKING | Обложки, BGM, фоны, темы, отчёты об ошибках | Мелкие замечания (симлинки, неатомарная запись upload) | Не менялось |
| `server/launch.js`, `fonts.js`, `locale.js` | WORKING | Установка хуков/шрифтов/локали, запуск, бэкапы сейвов | Нет восстановления из бэкапа сейвов | Не менялось |
| `server/scn.js`, `xp3.js`, `xp3write.js`, `wolf.js`, `godot*.js`, `unity*.js`, `ue*.js` | PARTIAL/EXPERIMENTAL | Ридеры/райтеры движков, KrKr/Wolf/Godot/Unity/UE | См. `docs/audit/engines.md` | Не менялось |
| `public/app.js`, `index.html`, `i18n.js`, `style.css` | WORKING | Библиотека, перевод, инструменты, читы, ФМ, настройки, i18n (5 языков) | Нет локализации имён переменных; нет истории/снимков; фиктивные контролы; нет i18n новых строк | Добавлены вкладки «Локализация», «История», `OTLoc`, переводы новых строк (404 значения), фиктивные контролы убраны |
| `hooks/mv/ot_hook.js` | WORKING | Асинхронный перевод, кэш-подмена drawText, очередь команд, маппер | Кэшировал оригинал при ошибке движка; синхронный XHR в отдельных местах | Исправлено: ошибка движка не кэшируется; синхронные места задокументированы |
| `hooks/rgss/ot_hook.rb` | PARTIAL | Патчи сообщений/выборов/команд, eval-поток, читы | Синхронный HTTP в игровом цикле (до 10–20 с на строку) | Не менялось в 0.85 (риск для совместимости; см. ограничения) |
| `hooks/renpy/ot_hook.rpy` | PARTIAL | Патч `renpy.exports.say`, меню, ввод, eval-поток | Синхронный HTTP (timeout 10 с) в interaction | Не менялось в 0.85 |
| `hooks/nw/ot_hook.js` | WORKING | DOM MutationObserver + fetch | Canvas/SVG-текст не видит | Не менялось |
| `hooks/unity/*`, `hooks/godot/*`, `hooks/wolf/*`, `hooks/ue/*` | EXPERIMENTAL/PARTIAL | Инсталляторы и хуки движков | См. матрицу ниже | Не менялось |

## 3. Матрица движков (состояние 0.85)

| Движок | Перевод | Overlay | Читы (MCenter) | Переменные/редактор | Локализация имён | Статус |
|---|---|---|---|---|---|---|
| RPG Maker MV | да (JS-хук) | да | да (40 act + история/снимки) | да | да | WORKING (модульно; live — заявлено ранее) |
| RPG Maker MZ | да (тот же хук) | да | да | да | да | WORKING (модульно) |
| RPG Maker XP (RGSS1) | да (mkxp-z) | да | да, часть действий `not supported` | да | да | PARTIAL (патч окна сообщений XP не срабатывает — заявлено ранее) |
| RPG Maker VX (RGSS2) | да (mkxp-z) | да | да | да | да | PARTIAL |
| RPG Maker VX Ace (RGSS3) | да (mkxp-z) | да | да | да | да | WORKING (модульно; live — заявлено ранее) |
| Ren'Py | да | да | нет (нет MCenter; есть live-переменные) | да (`/api/renpy/vars`) | да (имена в таблице) | WORKING (зависит от игры) |
| NW.js / HTML | да (DOM) | нет | нет | нет | нет | WORKING (ограничения canvas) |
| Unity Mono | да (BepInEx/Harmony) | нет | нет | нет | нет | PARTIAL |
| Unity IL2CPP | да (MelonLoader) | нет | нет | нет | нет | PARTIAL/EXPERIMENTAL |
| Godot | файловый патч .pck | нет | нет | нет | нет | EXPERIMENTAL |
| KiriKiri (KAG3) | файловый перевод .ks / patch.xp3 | нет | нет | нет | нет | EXPERIMENTAL |
| Wolf RPG | data-level распаковка + .dat | нет | нет | нет | нет | EXPERIMENTAL |
| Unreal (UE4/5) | locres-патч .pak + UE4SS-модуль (заявлен) | нет | нет | нет | нет | EXPERIMENTAL |

Живые прогоны игр в рамках этой сессии не проводились (только модульные тесты,
HTTP-интеграция с фейковыми хуками и браузерная проверка UI на тестовом инстансе).

## 4. Отдельные проверки (по ТЗ)

- **Библиотека игр** — WORKING: добавление/удаление/поиск/сортировка/обложки/drag&drop exe;
  удаление из библиотеки не трогает файлы игры.
- **Система перевода** — WORKING после 0.85: провайдеры google/openai, fallback, повторы,
  дедупликация, `enabled`, кэш модели; узкие места — синхронные хуки RGSS/Ren'Py
  (описаны в `docs/audit/translation.md`), глоссарий без импорта/экспорта.
- **Игровые хуки** — MV/NW/Ren'Py/RGSS работают (модульно); в 0.85 исправлено
  кэширование ошибок в MV-хуке.
- **Cheat Center / MCenter** — WORKING для MV/MZ, PARTIAL для RGSS; см. `docs/CHEATS-085.md`.
- **Data Lock** — сканер значений (`scan.search/lock.scan/lock.scanRelease`) работает в MV/MZ
  и RGSS; сохранённые локи switches/variables (`LockStore`) — MV/MZ; ограничения — в CHEATS-085.
- **Редакторы переменных** — переменные/переключатели/предметы/оружие/броня/персонажи/карта/
  общие события/DataEdit/MapEx: WORKING (MV/MZ), PARTIAL (RGSS: без DataEdit/MapEx).
- **Сканер значений** — WORKING (точное совпадение по значению; без диапазонов/regex).
- **Ren'Py Live Variables** — WORKING (`/api/renpy/vars*`), имена локализуются в UI.
- **Файловый менеджер** — PARTIAL: песочница/чтение/запись/поиск/архивы (чтение);
  нет восстановления из `.trash`, копирования, записи в архивы.
- **Overlay** — PARTIAL (настройки/позиция/прозрачность/шрифт; состояние в памяти).
- **Mapper** — WORKING (клавиши/комбинации/геймпад/оси/устройства; без конфликт-детекта).
- **Batch translation** — PARTIAL (очередь и прогрев есть; нет stop/clear).
- **Глоссарии** — PARTIAL (global/per-game, применение; нет импорта/экспорта/границ слов).
- **Кэш** — WORKING (`data/trs/<sha1>.json`, инкрементальная запись, редактирование).
- **Настройки** — WORKING (`data/config.json`, атомарная запись, `.corrupt`).

## 5. TODO/FIXME/заглушки/фиктивные элементы (исходный срез)

- `hooks/renpy/ot_hook.rpy:682`, `hooks/rgss/ot_hook.rb:120` — TODO «перехват клавиш»
  (закрыто маппером, кнопки `ot_map_*`/`Input.trigger?`).
- Фиктивные контролы MCenter (убраны в 0.85): FontSize в MV/MZ, AlwaysSpeedUp,
  Unlock Equip/Unlock Choice; Lock-чекбокс оружия/брони (писал в `_items`).
- Кнопки Param/State/Skill в MCenter выводили пустоту (исправлено добавлением полей в снимок).
- Выбор карты в списке карт не влиял на телепорт (исправлено параметром `mapId`).
- Поле LockValue GodMode не имело обработчика изменения (исправлено).
- Ошибки RGSS (`error: …`, `not supported`) показывались как успешные (исправлено).

## 6. Итог аудита

Критичных для запуска дефектов не найдено: сервер стартует, 67/67 тестов проходили.
Основные пробелы относительно ТЗ 0.85: отсутствие локализации имён переменных,
отсутствие истории/снимков состояния читов, отсутствие резервного провайдера перевода,
ложный успех RGSS-действий, ряд фиктивных контролов. Все перечисленные пункты закрыты
в 0.85; оставшиеся ограничения (синхронные хуки RGSS/Ren'Py, безопасность bridge без токена,
ФМ без восстановления из корзины, batch без stop) зафиксированы в `docs/REPORT-085.md`.
