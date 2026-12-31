# OpenTranslator 0.87 — аудит кода 01.01.2027: найдено и исправлено

Пять параллельных статических ревью всего кода (ядро сервера, читы/перевод/локализация,
клиент, игровые хуки, форматно-движковые модули и tools). Находки проверялись чтением кода
и точечными пробами в node; критичные — живыми прогонами. Ниже — что исправлено, что
осознанно отложено (`docs/TODO-087.md`).

## Критичное (исправлено)

| Что | Файл | Суть |
|---|---|---|
| `--launch` падал `ReferenceError: hookTokenFor is not defined` | `server/index.js` | `hookTokenFor` объявлена внутри `createApp`; теперь `createApp` возвращает её, `main()` зовёт `app.hookTokenFor(args.launch)` |
| OPTIONS-preflight bridge-путей получал 403 после первого токена | `server/index.js` | `hookAuth` применялся к OPTIONS (в preflight нет заголовков); теперь OPTIONS пропускает проверку токена и открыт для bridge-путей по URL (`bridgePreflight`) |
| `OPTIONS /api/mapper?gameExe=` → 403 «запрещённый Origin» (хук MV/MZ с `X-OT-Hook` перестал получать таблицу маппера) | `server/index.js` | `isBridgeOpenPath` для preflight (метод GET-условие `isBridgeOpenRequest` для OPTIONS не срабатывало) |
| `GET /api/game/font` не был в `BRIDGE_OPEN_PATHS` — живая смена шрифта из страницы игры всегда 403 (MV/MZ, NW.js) | `server/index.js` | путь добавлен в `BRIDGE_OPEN_PATHS` |
| Batch-запуск (`launchGame` в очереди) не передавал `OT_HOOK_TOKEN` | `server/index.js` | добавлен в env (как в `/api/launch` и `--launch`) |
| NW.js-хук не слал `X-OT-Hook` (env доступен через `require('process')`) | `hooks/nw/ot_hook.js` | `OT_HOOK_TOKEN` + `nwHookHeaders()` во всех fetch (translate, hello, font) |
| Ren'Py-хук: `dict(base or {})` в `ot_hook_headers()` — в store игры `dict` может быть переменной | `hooks/renpy/ot_hook.rpy` | `_B.dict(...)`; также `kwargs = _B.dict(kwargs)` и `_B.list(...)` |
| RGSS `expMult`: обёртка `gain_exp(n)` падала в VX (RGSS2 зовёт `gain_exp(exp, show)`) | `server/cheatrgss.js` | `define_method(:gain_exp) do |*a|` + проброс `*a[1..-1]` |
| `.locres` v0/v1: `SourceStringHash` (u32) читался только с v2 → съезд на 4 байта | `server/uelocres.js` | hash читается во всех версиях, пишется как раньше |
| `mergePatchXp3`: ошибка чтения базовой записи молча теряла файлы игрового `patch.xp3` | `server/xp3write.js` | читаем `openXp3` отдельно (нечитаемый архив → только новые записи), ошибку `arc.read()` не глотаем |
| i18n переводила текстовые узлы данных игры/перевода (лог сессии, trs-словарь, ручной перевод, оверлей) | `public/i18n.js`, `index.html`, `overlay.html` | `data-i18n-skip` на контейнерах + observer учитывает skip-предков для characterData/текстовых узлов; стартовая подсказка оверлея переводится через `I18N.t` один раз |

## Средние (исправлено)

- **Читы MV/MZ (`server/cheatmv.js`)**: `doc.apply`/`doc.get` — только own-ключи `DOC_TARGETS`,
  `mergeDeep` пропускает `__proto__/constructor/prototype`; `scene.push` — `hasOwnProperty`;
  `actor.set` hp/mp/tp и `map.eventMove` отвергают `null/''/boolean` (раньше `Number(null)===0`);
  `expMult` — число > 0; `autosave` min ≤ 1440 (переполнение `setInterval`); булевы аргументы через
  `OT_B()` (строка `"false"` больше не включает флажок); `LiveRegistry.touch` чистит протухшие и
  ограничен 1000 записей; таймеры `lock.release`/`lock.scanRelease` гасятся по своему условию.
- **Читы RGSS (`server/cheatrgss.js`)**: `rbInt`/`rbNum` — `null/''/boolean` → def, не 0;
  `rbStr` — переносы строк через `"\\n"` (rbCode не искажает многострочные значения);
  `scan.search` находит нулевые HP/MP/TP/level; `rbLockScan` не создаёт поток для пустого списка,
  `rbLockScanRelease` его завершает; `pg.condition` вместо `pg.conditions`.
- **varloc**: язык только из `UI_LANGS` (сохранение `__proto__` больше не пишет в
  `Object.prototype`), неизвестные языки из файла выкидываются в `read()`;
  `localize()` не возвращает удалённый устаревший автоперевод.
- **glossary**: `get()` сохраняет термин `__proto__` own-свойством; `importDoc` пишет файл один
  раз (было O(n²) I/O).
- **evalmv**: `poll()` выбрасывает команды старше TTL (раньше исполнялись после таймаута); число
  очередей ограничено (пустые/протухшие чистятся).
- **renpyvars**: `delta` не `''/boolean`, ровно одно из `value`/`delta`; `MAX_QUEUE` соблюдается
  (ошибка переполнения вместо молчаливого вытеснения); `GET`/`poll` незнакомой игры не создают
  запись и не вытесняют чужие очереди (сначала вытесняются игры без очереди).
- **cheathist**: дробные id в снимке отбрасываются (`1.5` больше не восстанавливается в id 1).
- **cheatpresets**: пресет без id получает стабильный id (list/get/setEnabled по id работают).
- **mapper**: `remove(action, exe)` без созданного профиля не трогает общую таблицу.
- **overlay**: `sanitizeGeo` отвергает `null/''/boolean` (раньше `{x:null}` → x:0).
- **xp3**: MZ-префикс — `infoOffset` и cushion-переход считаются от `base` (архив-вложение
  открывается; раньше `bad table type`).
- **xp3/rpa/ueiostore/uepakwrite/wolf/godottext/scn/fm**:
  - `rpa`: RPA-3.0 prefix — данные = prefix + `buf[off .. off+len-prefixLen]`;
  - `uepakwrite`: zlib-записи режутся на блоки по 64 КБ (как UE), `isV8A` передаётся из `/api/ue/translate`;
  - `ueiostore`: защита от циклов в дереве каталогов/цепочке файлов и от битых индексов;
  - `wolf`: ASCII-записи считаются валидным UTF-8 (`.mps` с английским текстом переводятся);
    не читаем `Game.dat` за границей;
  - `godottext`: RSCC — число блоков `floor(total/chunk)+1` (как Godot) в обе стороны;
  - `scn`: экранирование кавычек/переносов в переводе значения;
  - `fm`: `.otbak` не может быть симлинком наружу (write/restoreBackup);
  - `tools/verify-artifacts.js`: `.po` с CRLF разбираются (`\r?$`).
- **UI (`public/app.js`, `ui.js`)**: убран дублирующий обработчик `#sideSession` (ui.js);
  `toggleSession` — защита от двойного клика и try/catch; `#btnSave` — try/catch и проверка
  `CFG`; `libClick` — `CFG` может быть null; `ccRefreshList` применяет «★ только избранное» и
  фильтрует вкладку «Локализация»; `ccHistPollJob` гасит интервал при смене job;
  `translatePhrases` проверяет границы слов у каждого вхождения.
- **Хуки**: RGSS и Ren'Py не кэшируют оригинал при ошибке/403/таймауте перевода; MV-хук
  `uiSeen` сбрасывается при пустом/равном оригиналу ответе; NW.js не кэширует оригинал при сбое.

## Отложено (осознанно, в `docs/TODO-087.md`)

Синхронные XHR/Net::HTTP/urlopen в хуках (заморозка игры на медленном движке — архитектурное
решение 0.85), `bridgePost` через `execFileSync` (20 с), типы вариантов GDC
(PackedStringArray/typed arrays/NodePath/Signal), `wolf` NO_KEY и Shift-JIS в `.dat`, большие
`.pck`/`.wolf` в ФМ (`archiveList` читает файл целиком), `translateInflight` без `gameExe`,
селекты `#trFrom/#trTo` в тулбаре без обработчика, гонки быстрых переключений в UI
(`collOpen`/`fmLoad`/`fmArchive*`/`ccHistLoad`), «залипание» настроек шрифта/фона при сбое
каталогов, `bgmVolume` не применяется при старте, `mirror()` затирает `title`, `dupModal` не
учитывает выбранную строку, `dropAddFiles` обрабатывает только первый файл, `clip.exe` без BOM.

## Проверка

- `tests/audit-fixes-087.test.js` — регрессии по 13 блокам (sanitizeGeo, varloc, glossary,
  mapper, evalmv TTL, renpyvars, cheathist, cheatpresets, xp3 MZ-префикс, uelocres v1,
  RSCC 4096, RPA-3.0 prefix, статика batch/background).
- `tests/hook-token-087.test.js` расширен: preflight OPTIONS после верификации (commands,
  mapper, font) → 204, `GET /api/game/font` с токеном 200 / без 403, `POST /api/mapper`
  с чужого Origin 403, статика `app.hookTokenFor`, batch-токен, NW-хук, `/api/game/font`.
- Полный прогон: **81 passed, 0 failed** (exit 0); «чистая» копия из отслеживаемых файлов
  (как CI, без runtime-бинарников и `data/`): **81 passed, 0 failed**.

## Данные пользователя в публикации (проверка 01.01.2027)

- `runtime/mkxp-z/mkxp.json` — рабочий конфиг mkxp-z, который `launch.js` пишет перед каждым
  запуском RGSS-игры (`gameFolder`, `rubyLoadpath`): содержал путь к игре и каталог программы.
  Удалён из дерева (создаётся заново при запуске), исключён из релизного архива,
  `tools/check-release.js` теперь отвергает пакет с ним (правило + тест), `docs/RUNTIME.md`
  дополнен. Эталон — `mkxp.json.zipdefault`.
- `hooks/unity/il2cpp/obj/` (артефакты сборки с путями) удалён; в архив и git не входил.
- Полный скан рабочего дерева и всех записей архива по личным маркерам (имя пользователя,
  пути к библиотеке игр и каталогу программы, названия игр из библиотеки) — совпадений нет;
  строки вида `C:\Users\<сборщик>` в DLL UE4SS/AssetsTools.NET — пути сборочных машин
  сторонних библиотек, не пользователя.
- `docs/screenshots/library.png` — проверен визуально: «Sample Adventure / Sample RPG /
  Sample Visual Novel», учебные пути, без личных данных.
- Git-история: tip — один очищенный коммит `OpenTranslator 0.86`; в старом коммите 0.2.0
  в `origin/main` (уже опубликован ранее) остаются учебно-примерные пути.
