# Аудит поддержки игровых движков OpenTranslator

- Дата: 31.12.2026, 22:00–22:25 (RTZ), Node v24.19.0, Windows 11.
- Объект: `OpenTranslator (корень репозитория)` (рабочая копия; `.git` в каталоге отсутствует).
- Режим: только чтение кода. Единственный созданный файл — этот отчёт. Живые запуски игр не выполнялись.

## 0. Метод, границы и оговорки

**Прочитано:** `hooks/README.md`; `hooks/*/README.md` (godot, wolf, ue, unity, unity/IL2CPP-README.md, unity/melonloader/Mods/README.md, overlay, fonts); `hooks/mv/ot_hook.js`; `hooks/rgss/ot_hook.rb`; `hooks/renpy/ot_hook.rpy`; `hooks/nw/ot_hook.js`; `hooks/unity/*.cs`, `hooks/unity/il2cpp/OtHook.cs`, `hooks/unity/legacy/OtMonoBoot.cs`; `hooks/ue/ue4ss/ue4ss/Mods/OtHook/Scripts/main.lua`; `server/launch.js` (все `install*`), `server/godot.js`, `godotwrite.js`, `godottext.js`, `godotseam.js`, `scn.js`, `xp3.js`, `xp3write.js`, `wolf.js`, `ue.js`, `ue4ss.js`, `uepakwrite.js`, `uelocres.js`, `ueiostore.js`, `unity.js`, `unity-il2cpp.js`, `cheatmv.js`, `cheatrgss.js`, `cheats.js`, `renpyvars.js`, `evalmv.js`, `locale.js`, `fonts.js`, `batch.js`, `index.js` (маршруты), `tools/scan-engines.js`, `tools/verify-artifacts.js`, `tools/godot-patch-build.js`; тесты `tests/*.test.js` по движкам; `README.md`, `README.ru.md`, `docs/ARCHITECTURE.md`, `docs/RUNTIME.md`, `.gitignore`.

**Как читать статусы:**
- «модульно» — проверяется `tests/*.test.js` (синтетические фикстуры, vm-песочницы, статические ассерты по тексту хуков). В этом аудите прогнано 34 файла из 69 (перечислены в §5), все — `exit 0`.
- «заявлено live» — утверждение из `README.md` / `README.ru.md` / `hooks/README.md` / `hooks/*/README.md`. В этом аудите **не перепроверялось** и за проверенное не выдаётся.

**Оговорка о параллельной правке:** во время аудита `server/index.js` изменялся извне (3431 → 3723 строки), появились `server/varloc.js` (22:09–22:12), `tests/varloc.test.js` (22:13), `server/cheathist.js` (22:13), правки в `public/app.js`. Номера строк `server/index.js` — на 22:15 (файл продолжал расти) и могут сместиться; опора — на строковый маршрут (`'/api/...'`), он стабилен.

---

## 1. Матрица возможностей

Обозначения: **да** — код есть и (по коду) включается штатно; **частично** — работает при условиях/только часть функций; **нет** — кода нет; **эксп.** — только файловая (офлайн) доставка, без рантайм-хука.

| Движок | Перевод | Overlay | Читы (live MCenter) | Переменные/редактор | Статус проверки | Примечание |
|---|---|---|---|---|---|---|
| RPG Maker MV | да — JS-хук в странице NW.js (`hooks/mv/ot_hook.js`) | да (`OT_OVERLAY=1` → `/api/overlay/push`) | да — `cheatmv.js`, 40 act, LockStore | да — снимок + правка; имена из `$dataSystem` | модульно: `mv-hook`, `mv-eval`, `mv-message-refresh`, `cheatmv`, `cheats`, `overlay`, `locale`; **заявлено live**: README.ru.md:24, hooks/README.md:140-143 | шов `Game_Message.add/setChoices`, `Window_Command.addCommand`, `Window_Help.setText`, `Bitmap.drawText` |
| RPG Maker MZ | да — тот же хук (плоская раскладка) | да | да — тот же `cheatmv.js` (`engine:'mz'` из снимка) | да | модульно: те же + `mv-message-refresh` (MZ-стенд); **заявлено live**: README.ru.md:24 | `installMvHook` понимает `www/` и корень (launch.js:25-33); MZ-выборы через `setChoices` |
| RPG Maker XP (RGSS1) | да, через mkxp-z (Ruby-хук) | да | да — `cheatrgss.js` через eval-мост | да — имена из `$data_system` | модульно: только статические ассерты по `ot_hook.rb` (`cheatrgss`, `cheats`, `mapper`, `overlay`, `locale`); **заявлено live**: README.ru.md:25 «патч окна сообщений XP не срабатывает» | нужен `runtime/mkxp-z/Game.x86_64.exe`; нативной загрузки хука нет |
| RPG Maker VX (RGSS2) | да, через mkxp-z | да | да | да | модульно: как XP; live-статус в README не выделен (строка «VX Ace») | `cheatEngineOf` не знает `Scripts.rvdata` (см. B1) |
| RPG Maker VX Ace (RGSS3) | да, через mkxp-z | да | да | да | модульно: статика; **заявлено live**: README.ru.md:25 | `Game_Message#add` + `Window_Command#add_command` |
| Ren'Py | да — `renpy.exports.say/display_menu/input` | да | нет | да — отдельный редактор `/api/renpy/vars/*` + файл-чит | модульно: `renpy-vars`, `launch-hooks`, `cheats`, `overlay`, `mapper`; **заявлено live**: README.ru.md:26 («зависит от игры»), hooks/README.md:140-143 | Py2.7/Py3-совместимость (hooks/README.md:119-131) |
| NW.js / HTML | да — DOM MutationObserver | нет | нет | нет | модульно: `nw-hook` (инсталлер); **заявлено live**: README.ru.md:26 | canvas/SVG-текст не видит; шрифт через env `OT_FONT` |
| Unity Mono | да — BepInEx 5.4 + Harmony `TMP_Text.text`/`UI.Text.text` | нет | нет | нет | модульно: `unity`, `unity-bepinex` (фикстуры + целостность артефактов); **заявлено live**: README.ru.md:27 «10 из 20» | DLL-артефакты в `.gitignore` → только из Release |
| Unity IL2CPP | да — MelonLoader 0.7.5 + Il2CppInterop, Harmony | нет | нет | нет | модульно: `unity-il2cpp`, `unity-il2cpp-live` (структура копирования); **заявлено live**: README.ru.md:28 «слабо, нужен .NET 6» | прокси `winhttp.dll`/`version.dll`; Cpp2IL-кэш; первый запуск 20–120 с |
| Godot | эксп. — патч `.pck` (in-place, `.otbak`) | нет | нет | нет | модульно: `godot`, `godot-text`, `godotwrite`, `godot-launch`, `verify-artifacts`; **заявлено**: README.ru.md:29 «вживую не подтверждён» | рантайм-хука нет по конструкции (tools/verify-artifacts.js:5-18) |
| KiriKiri (KAG3) | эксп. — `.ks` (loose `ot-tr/` или `patch.xp3`) + init-хук `addAutoPath` | нет | нет | нет | модульно: `scn`, `krkr-xp3`, `xp3write`; **заявлено**: README.ru.md:29 | только сценарии KAG3; рантайм-хука нет |
| Wolf RPG | эксп. — data-level: распаковка DXArchive → loose `Data/` + `.dat`/`.mps` | нет | нет | нет | модульно: `wolf`, `wolf-read`; **заявлено**: README.ru.md:29 | `installWolfHook` — только маркер `ot-tr/wolf/ot_wolf.json` |
| Unreal (UE4/5) | эксп. `.locres` → pak-оверлей; есть **неподтверждённый** live-хук UE4SS Lua (UMG TextBlock) | нет | нет | нет | модульно: `ue`, `ue-pak`, `ue4ss`, `ue-iostore`; **заявлено**: README.ru.md:29 | IoStore (`.utoc/.ucas`) читается, но в конвейер не подключён (B15) |

---

## 2. Движки подробно

### 2.1 RPG Maker MV

**Установка/маршруты.** `installMvHook` (launch.js:22-65): копирует `hooks/mv/ot_hook.js` → `<web>/js/ot_hook.js`, дописывает `<script src="js/ot_hook.js">` в `index.html` (бэкап `index.html.otbak`), конфиг `ot_hook_config.json` (launch.js:300-305). Маршрут-точка входа: `POST /api/launch` (index.js:1703, установка 1712-1728), батч — `installHooksForGame` (index.js:704-712), CLI — `--launch` (index.js:3632-3670).

**Реально работает (по коду):**
- Перехват реплик: `Game_Message.prototype.add` (mv:1345-1354), выборы: `setChoices` (1360-1367), `addChoice` (1370-1392), `addChoiceText` (1397-1419).
- UI: `Window_Command.addCommand` (1532-1552), `Window_Help.setText` (1560-1579), `Bitmap.drawText` (1591-1607, синхронный перевод), обход окон сцены `sweepWindows` раз в 1200 мс (1620-1675, 1687).
- Транспорт: кэш в памяти → `POST /api/game/translate` асинхронно (`fetch`, 1455-1467); для синхронных мест — `node -e`-помощник через `execFileSync` (795-804) или синхронный XHR (806-817).
- Кэш хита → мгновенная подмена (826-835).
- Шрифт/размер: `wrapFontScale`/`wrapLineHeight` (510-572), живой опрос `GET /api/game/font` раз в 2 с (1693-1694); серверный `fonts.installMvFont`.
- Локаль: `forceLocale()` (40-66) по env `OT_FORCE_LOCALE` (ставит `launch.js` через `localeEnvForGame`, locale.js:37-44,57-59 для `mv`/`mz`).
- Оверлей: `overlayPush` (449-458) из `translate` (830) и `scheduleTranslate` (1033).
- Читы: файл-чит `OT_CHEAT_FILE` (695-721, интервал 2000 мс, переприменение при смене инстанса `$gameVariables`); eval-мост `GET /api/game/commands` (758-788, интервал 400 мс), результат — `POST /api/game/commands/result`.
- Маппер клавиш/геймпада (1110-1325).
- Фон/параллакс окна (`bg*`, 213-448) — вне ТЗ, есть только у MV/MZ.
- Читы MCenter (серверная часть): `server/cheatmv.js` — `snapshotCode()` (223-728), `actCode()` (848-2057), `ACTS` = 40 действий (2060-2101), `LockStore` (104-180), `LiveRegistry` (48-89).

**Ограничения/зависимости:**
- Нужна node-интеграция NW.js для синхронного пути (`hasNode`, 137); без неё — синхронный XHR.
- Хук ловит только перечисленные классы; текст, рисуемый плагинами напрямую в canvas/PIXI, не перехватывается.
- `commandTick` — синхронный XHR без таймаута каждые 400 мс (B3).
- При минифицированном `index.html` тег может уехать в конец файла (B2).

**Переменные:** снимок отдаёт `gold, playtime, mapId, mapName, player, mapW/H, pass, items, weapons, armors, switches, variables, actors, classes, commonEvents, maps, mapEvents, flags, speed` (cheatmv.js:239-261). Имена есть у switches/variables (`$dataSystem.switches/variables`, 425/441), items/weapons/armors (`it.name`, 409), actors (`da.name/nickname/profile`, 474-490), classes (576), commonEvents (593), maps (607), mapEvents (635, 654). Т.е. **ID + имена доступны** → локализация отображения возможна без правки игры.

**Локализация названий:** `actor.set` умеет менять `name/nickname/profile` (в т.ч. в `$dataActors`, 926-939); отдельного act на переименование `$dataSystem.switches/variables` нет — только через сырой `/api/mv/eval` (index.js:3033) или новую подсистему `varloc` (см. §2.13).

### 2.2 RPG Maker MZ

- Тот же `installMvHook` (раскладка: `index.html` в корне, маркеры `rmmz_objects.js`/`rmmz_core.js`, launch.js:28-32). `installMvHook` возвращает путь хука, `fontEngine='mv'`, `engineKind='mv'` (index.js:1713-1714, 1745).
- Хук тот же; MZ-специфика: `Game_Message.setChoices` (MZ-путь, mv:1360), окна выбора MZ — `sc._choiceListWindow` (1495-1507), оконный слой MZ — `sc._windowLayer` (1626-1627).
- Снимок сам определяет движок: `Utils.RPGMAKER_NAME` → `'mz'`/`'mv'` (cheatmv.js:264-268).
- Отдельного MZ-теста инсталлера нет; MZ-раскладка покрыта в `tests/mv-hook.test.js` (вторая часть файла), MZ-стенд окна — в `tests/mv-message-refresh.test.js`.
- Зависимости и ограничения — как у MV.

### 2.3 RPG Maker XP / VX / VX Ace (RGSS)

**Установка/маршруты.** `installRgssHook` (launch.js:105-206):
- детект: `Data/` + `.rxdata` (XP, RGSS1) / `.rvdata` (VX, RGSS2) / `.rvdata2` (VX Ace, RGSS3) → `cfgObj.rgssVersion = 1|2|3` (112-119, 146);
- копия хука в `_OtScripts/ot_hook.rb` (124-127), `mkxp.json` мержится: `preloadScript=[_OtScripts/ot_hook.rb]`, `postloadScript=[]` (156-157), `RTP=[]`, `midiSoundFont=''`, `execName='OtGame'` (150-162), `rubyLoadpath += runtime/mkxp-z/stdlib` (165-172);
- пишется `OtGame.ini` (ASCII; `Scripts=` + `Library=` по версии, 177-185);
- тот же конфиг пишется в `runtime/mkxp-z/mkxp.json` с `gameFolder` (189-201);
- `installRgssLauncher` (85-103): `Game.exe` → `Game.exe.otorig`, на его место `runtime/rgss-launcher/ot_rgss_launcher.exe` (нужен `runtime/mkxp-z`).
- Запуск: `resolveLaunchTarget` (846-873) подменяет exe на `runtime/mkxp-z/Game.x86_64.exe`, `cwd=gameRoot`, ключ кэша — исходный exe; в `/api/launch` — index.js:1747-1757.

**Реально работает (по коду):**
- Точка входа — Ruby-хук в mkxp (нативный `Game.exe` хук не грузит: ot_hook.rb:6-8).
- Патчи: `Game_Message#add` (+`add_choice`/`addChoice`, если есть) (rb:604-622); `Window_Message#start|start_message|refresh` — выбор по наличию метода: VX Ace `start` → VX `start_message` → XP `refresh` (624-679); `Window_Message#input_choice` (667-677); `Window_ChoiceList#start/#refresh` (681-702); `Window_Command#add_command` (Ace), `#refresh`, `#draw_item` (XP/VX), `Window_ShopCommand`/`Window_PartyCommand` draw_item/refresh (704-745); `Window_Help#set_text` (747-757). Поздний патчер подхватывает классы, появившиеся позже (838-852).
- Фильтр строк: кириллица/управляющие коды RGSS/числа не переводятся (rb:513-541).
- Оверлей: `overlay_push` в отдельном потоке (189-206), вызов из `translate` (82).
- Шрифт: `OpenTranslatorLiveFont` (229-383) + `fonts.installRgssFont`.
- Читы: файл-чит `OT_CHEAT_FILE` (864-935, поток раз в 2 с, `eval(cmd)`); eval-мост `GET /api/game/commands` + `POST /api/game/commands/result` (980-1059, 1.5 с), исполнение `eval(code, TOPLEVEL_BINDING)`.
- Автоподъём моста при прямом запуске игры (1074-1118, `Process.spawn` node).
- MCenter-сервер: `server/cheatrgss.js` — снимок (107-444), 38 имён в `GENERATORS` (1957-1997), из них **заглушки**: `autosave`, `saveNow`, `lock.apply`, `lock.release`, `doc.apply` (1983-1988) и `alwaysSpeedUp` (только сохраняет флаг, 1513-1522); `enable` поддерживает только `noclip`/`through` (1180-1205). Итого 31 полностью рабочее действие + `enable` (только noclip) из 38 имён.

**Ограничения/зависимости:**
- Без `runtime/mkxp-z/` (`findMkxp`, launch.js:209-212) хук не работает вообще (запуск идёт нативным `Game.exe`, preload-скрипт не исполняется). `installRgssLauncher` при отсутствии mkxp/лаунчера молча возвращает `false`.
- `runtime/mkxp-z/mkxp.json` — **один на все RGSS-игры** (перезаписывается `gameFolder` при каждом `installRgssHook`, launch.js:189-201) → два RGSS-проекта параллельно не запустятся корректно.
- `preloadScript`/`postloadScript` перезаписываются целиком (launch.js:156-157): собственные preload/postload игры (в т.ч. не mobile-специфичные) теряются; в комментарии (152-155) обосновано только для mobile-скриптов.
- XP: README.ru.md:25 заявляет «патч окна сообщений не срабатывает»; в коде ветка XP есть (`:refresh`, `$game_temp.message_text`, rb:632-658), диагностики сбоя нет.
- Lock-статусы MCenter для RGSS сохраняются (`/api/cheat/locks/save`, index.js:2845), но применить их в игре нельзя — `lock.apply`/`lock.release` = `not supported` (cheatrgss.js:1983-1984).
- Теста на `installRgssHook` нет ни одного (grep по tests: `installRgssHook` не встречается).

**Переменные:** снимок отдаёт `engine:'rgss'`, gold, mapId/mapName, player, items/weapons/armors, switches, variables, actors, classes, commonEvents, maps, mapEvents, flags, speed (cheatrgss.js:10-18, 107-444). Имена — из `$data_system.switches/variables`, лимит 1500 записей на список (239-270). `doc.get` работает (rbDocGet), `doc.apply` — заглушка (1988).

**Локализация названий:** имена есть в снимке (ID+name). Переименование в игре: `actor.set` (name/nickname/description, rbActorSet:579-620); переименования переключателей/переменных через MCenter нет — только файл-чит (`POST /api/cheats/apply {commands:["$data_system.variables[1]='…'"]}`) — это `eval` в процессе игры, т.е. меняет данные игры, а не отображение.

### 2.4 Ren'Py

**Установка.** `installRenpyHook` (launch.js:307-326): детект `renpy/` или `game/*.rpy[c|m]`; копия в `<игра>/game/ot_hook.rpy` при изменении; `ot_hook_config.json` в `game/`.

**Работает (по коду):**
- `renpy.exports.say` (rpy:827-858; `_ot_say`), `display_menu` + `renpy.store.menu` (860-892), `renpy.input` prompt (894-916). Первый диалог принудительно перечитывает чит-файл (836-841).
- Оверлей: `ot_overlay_push(what)` в `_ot_say` (851-855).
- Читы: `OT_CHEAT_FILE`, `ot_apply_cheats` + поток раз в 2 с (190-288), `exec(cmd, {"store": renpy.store, "renpy": renpy})` (262-270).
- Переменные: отдельный механизм — очередь `/api/renpy/commands` (get/set/inc/dec) и снимок `POST /api/renpy/vars/snapshot` раз в ~3 с (rpy:434-513); сервер — `server/renpyvars.js` (валидация имени `[A-Za-z_]\w{0,63}`, до 200 переменных, значение — repr ≤200 симв., TTL команд 60 с, redeliver 10 с: renpyvars.js:21-28), маршруты index.js:3255-3300.
- Шрифт: живой опрос `/api/game/font` (rpy:515-528 и далее), `fonts.installRenpyFont` пишет `ot_font.rpy`.
- Маппер (rpy:679-760, 966-1020), локаль не нужна (hooks/README.md:65).

**Ограничения:**
- Переменные — только простые типы (фильтр `ot_vars_simple`, rpy:460-481), модули/функции отбрасываются; имя — Python-идентификатор, т.е. «названия» переменных не локализуемы по определению (это имена в коде). Значения — `repr`, не редактируемые числами напрямую (кроме inc/dec/set строкой).
- MCenter (`/api/cheat/state|act`) для Ren'Py **не работает**: `cheatLibFor('renpy')` → `null` → ответ `{ok:false, error:'читы для движка не поддерживаются: renpy'}` (index.js:413-417, 2810-2815).
- Ловушки Py2.7 (rpy:48-68; hooks/README.md:119-131) — уже учтены, но это ограничивает доступный синтаксис хука.

### 2.5 NW.js / HTML

**Установка.** `installNwHook` (launch.js:218-257): `index.html` в корне или `www/`, исключая MV/MZ (маркеры js/rpg_objects.js и др.) и Ren'Py; копия `ot_hook.js` в web-каталог, тег после `<body>`, бэкап `index.html.otbak`.

**Работает (по коду):** MutationObserver по DOM (`start()`, nw:396-425; `walk` 351-388), переводит текстовые ноды (306-317), атрибуты `title/placeholder/alt/value` (320-335), `input.value` (337-345); кэш `tr()` (285-303); шрифт: CSS-инжект по env `OT_FONT` (lib `fonts.findNwWebDir`, launch.js:604-610), live-опрос `/api/game/font` (257-265); hello-маркер (399-406); автозапуск моста при прямом запуске (29-80).

**Нет:** оверлей (нет `OT_OVERLAY`/`/api/overlay/push` в `hooks/nw/ot_hook.js`), читы (нет `OT_CHEAT_FILE`, `/api/game/commands`), редактор переменных, локаль-шов (env пустой, locale.js:32).

**Ограничения:** переводится **только текст с CJK** — `CJK = /[\u3040-\u30ff\u4e00-\u9fff\u3400-\u4dbf]/` (nw:275, проверки в `trTextNode` 308, `trAttr` 321, `trInputValue` 338, `walk` 358) → английские/латинские меню не переводятся; `script/style/noscript/textarea` пропускаются (`SKIP_TAGS`, 283, 365); атрибуты — только `title, placeholder, alt, aria-label, label` (282) + `value` у кнопок (374-380); canvas/WebGL/SVG-`text`/iframe не обходятся. Дебаунс скана 120 мс (390-394). Зависимость: node-интеграция только для autostart; сам перевод — обычный `fetch` (CORS открыт), тип `text/plain` (290-291).

### 2.6 Unity Mono

**Установка.** `installUnityHook` (launch.js:932-1141), детект `server/unity.js:31-133` (папка `*_Data/Managed/*.dll`, исключение IL2CPP). Кладёт: `doorstop_config.ini` (шаблон, target_assembly = `BepInEx\core\BepInEx.Preloader.dll`, либо `OtMonoBoot.dll` для Unity ≤5.2 с `mainData`, 948-951, 957-973), `BepInEx/core/*.dll` copy-if-missing (981-988), прокси `winhttp.dll`/`winhttp_x86.dll` по архитектуре PE (1006-1028), `BepInEx/plugins/OtHook.dll` + `Plugin.cs` + `ot_hook_config.json` (1088-1099), `OtFont.ttf` из `data/fonts` (1107-1115), `BepInEx/patchers/OtAutoPlay.dll` (1127-1132). Чинит конфликт `Managed/MonoMod.Utils.dll` (старый XUnity) и убирает легаси `0Harmony.dll`/`MonoMod.RuntimeDetour.dll` в `.otbak` (1048-1083).

**Работает (по коду):** `OtHookCore` (hooks/unity/OtHookCore.cs): hello + маркер (1408, 165-180), Harmony-патчи `TMPro.TMP_Text` и `UnityEngine.UI.Text` (сеттер/геттер `text`, 302-352, 415+), масштаб шрифта через патч `fontSize` (358-403), подмена TMP-шрифта `TMP_FontAsset.CreateFontAsset(path)` (только TMP 2.1+/3.x, через рефлексию), живой опрос `/api/game/font` раз в ~2 с (784), перевод `POST /api/game/translate` (1195). Sweep уже показанных текстов (`SweepTexts`, 221+).

**Нет:** оверлей, читы, переменные, команды (в `OtHookCore.cs` только `/api/game/translate`, `/api/game/font`, `/api/hook/ping`, `/api/hook/hello`).

**Зависимости/ошибки подключения:** `hooks/unity/bin/` и `hooks/unity/bepinex/` в `.gitignore` (.gitignore:11,13) → в свежем клоне отсутствуют, `installUnityHook` молча пропускает копирование DLL (launch.js:1088-1091) и всё равно возвращает объект; в `/api/launch` результат `installUnityHook` отбрасывается (index.js:1720), предупреждений нет (в отличие от IL2CPP, index.js:1810). Риск: «ok» при неработающем хуке.

### 2.7 Unity IL2CPP

**Установка.** `installIl2CppHook` (launch.js:1339-1458), детект `server/unity-il2cpp.js:97-166` (modern/legacy `global-metadata.dat`, `packed` при отсутствии `GameAssembly.dll`, `metadataOk` по magic `0xFAB11BAF`, `arch` из PE). Копирует: `melonloader_config.ini` (copy-if-missing + mergeIni, 1348-1351), `ot-il2cpp-hook.md`, vendored `hooks/unity/melonloader/MelonLoader/**` (copyTreeIfMissing, 1365-1368), `ot-tr/il2cpp/` и кэш Cpp2IL (`data/il2cpp-cache/Cpp2IL`, 1372-1382), прокси `winhttp.dll` → при занятости `version.dll` → `proxyBlocked` (1390-1399), мод `Mods/OtHook.dll` (1404-1410), `Mods/README.md`, диагностика `ot-tr/il2cpp/install-status.json` (1421-1449). Проверка .NET 6: `hasNet6Runtime` (1257-1269) по `shared/Microsoft.NETCore.App/6.x`.

**Работает (по коду):** мод `hooks/unity/il2cpp/OtHook.cs` (MelonLoader 0.7.5, .NET 6, Harmony): hello (1215), Harmony-патчи TMP_Text/UI.Text (аналогично Mono, но с ре-сетом значения), `POST /api/game/translate` (1040), `GET /api/game/font` (253). Шрифт из TTF не подменяется (честное ограничение, OtHook.cs:42-48).

**Ошибки подключения (видны в коде):** `proxyBlocked` (чужие winhttp.dll и version.dll), нет рантайма MelonLoader (`mlRuntimeOk`), нет мода (`modInstalled`), нет .NET 6 (`dotnet6`) — все четыре дают `warnings` в `/api/launch` (index.js:1801-1812) и поля в ответе (index.js:1829-1837).

**Ограничения:** первый запуск генерирует `Il2CppAssemblies` (Cpp2IL + Il2CppInterop, 20–120 с); зашифрованные метаданные (`metadataOk=false`) — хук не заработает (стратегия расшифровки не реализована, unity-il2cpp.js:45-48); упакованные сборки (`packed`) без `GameAssembly.dll` — прокси/мод ставятся, но детект архитектуры пуст.

### 2.8 Godot

**Конвейер:** `tools/godot-patch-build.js` (--exe/--entry/--limit) → `server/godottext.js` (извлечение/замена строк: `.po`, `.translation`, `.tscn`, `.gd`, `.gdc`, `.scn/.res` — godottext.js:791-1298) → `server/godotseam.js install` → in-place патч `.pck` (`godotwrite.patchPckInPlace`, godotwrite.js:275-297, бэкап `.pck.otbak`, маркер `ot-tr/inplace.json` + `ot-tr/inplace.bin`). Маршрут `POST /api/godot/build` (index.js:1671) запускает сборку как отдельный процесс (таймаут 180 с).

**Что работает:** чтение PCK v0–v4 + встроенный пак в exe (`openPck`, `findEmbeddedPck`, godot.js:124-248), репак/патч in-place с сохранением версии формата (godotwrite:230-307), откат `restorePckInPlace`, повторное применение при запуске (`godotInplaceSeam` → `applyInplace`, launch.js:757-762), шрифт (`fonts.installGodotFont`), `verify-artifacts`. Шов A (`--main-pack`, launch.js:726-747, `mainPackSupported` 708-724) — **легаси**: `godotseam.seamMode()` теперь всегда `'inplace'` (godotseam.js:42-44), `patch.pck` больше не создаётся, но launch-код и `tests/godot-launch.test.js` его по-прежнему проверяют.

**Нет:** рантайм-хука (нет перевода в реальном времени: только один текстовый ресурс за сборку — `findTextEntry`, godottext.js:845), оверлея, читов, переменных. Зашифрованные паки не читаются (каталог/файлы), `PACK_DIR_ENCRYPTED` — ошибка (godot.js:30-33).

**Зависимости:** ничего внешнего (zero-dep). Ограничение: in-place меняет файл игры (нужен `.otbak`; откат `RemoveOpenTranslator.bat` через uninstallTool).

### 2.9 KiriKiri (KAG3, Krkr/Z)

**Конвейер:** `POST /api/krkr/translate` (index.js:1930-2066): `.ks` из `data/` (loose) или из всех `*.xp3` каталога (`scn.collectXp3Ks`), перевод plain-фрагментов (теги `[...]`, `@...`, метки, TJS-строки не трогаются: scn.js:14-38, 40-60), запись: loose-игра — на месте с `.otbak`; xp3-игра — в `ot-tr/<путь>` + init-хуки `addAutoPath("ot-tr/")` в `AfterInit2.tjs`/`xAfterInit2.tjs`/`xAfterInit.tjs` (scn.js:447-448, 558-577); либо `mode:'patch'` — `patch.xp3` (xp3write.js, merge с существующим patch.xp3, index.js:185-232). Установка при запуске: `installKrkrHook` (launch.js:816-825) — только пишет init-хуки, если уже есть `data.xp3` или `data/**/*.ks`.

**Работает:** чтение xp3 (ленивое, xp3.js:34+), перевод `.ks` (UTF-16LE/UTF-8/Shift-JIS декод, запись UTF-16LE+BOM), шрифт (`fonts.installKrkrFont` + `krkrFontHookBlock`), проверка артефактов.

**Нет:** рантайм-перехвата текста (только файловая подмена), оверлея, читов, переменных, локали.

**Ограничения:** только сценарии KAG3 (`.ks`); `.tjs`/собственные форматы не переводятся; чужие init-файлы не трогаются (только свой хук перезаписывается, scn.js:567-573); xp3 с шифрованными записями не читается (xp3.js — `encrypted` флаг без дешифровки).

### 2.10 Wolf RPG

**Конвейер:** `POST /api/wolf/translate` (index.js:2068-2166): `detectWolf` (wolf.js:161) → для data-wolf: `translateWolf` (unpack DXArchive → loose `Data/` → перевод `.dat`/`.mps` → маркер), для data-dir: чтение архивов `BasicData` (или всех), запись loose `Data/<cat>/<имя>`, `.dat` переводятся (wolfIsDat/wolfTranslateDatBuffer), архив копируется в `.otbak` и остаётся на месте (комментарий 2028-2030). `installWolfHook` (wolf.js:234-253) — только каталог `ot-tr/wolf/` + маркер `ot_wolf.json`; `launch.js` реэкспортирует его (launch.js:1460).

**Работает:** DXArchive reader (XOR + Huffman + LZ, wolf.js:262-637), таблица ключей VER5/6/8 + mode-ключи (WOLF_KEYS/WOLF_MODE_KEYS), перевод текстовых записей `.dat` (v1/v3/UTF-8), `.mps`, шрифт `Game.dat` (`wolfPatchGameDatFonts`), `verify-artifacts`.

**Нет:** рантайм-хука (нативный C++/DXLib, внешнего скриптового слоя нет — wolf.js:14-29), оверлея, читов, переменных.

**Ограничения:** ключи архивов — таблица («у части игр ключ свой», wolf.js:68-70); неподдерживаемые архивы/ключи → `readWolfArchive` бросает; `installWolfHook` ничего не переводит, только маркер.

### 2.11 Unreal (UE4/UE5)

**Два независимых пути:**
1. **Офлайн `.locres` → pak-оверлей.** `POST /api/ue/translate` (index.js:2167-2255): читает все `*.pak` из `Content/Paks` (свой оверлей `OpenTranslator_*_P.pak` пропускается), берёт `.locres` кроме `Engine/*`, декодит (stored/zlib; Oodle/прочее — `skipped`), переводит значения (uelocres.js:175+), собирает `ot-tr/ue/patch.pak` (uepakwrite.js:123); при запуске `uePatchArgs` (launch.js:774-807) копирует его в `Content/Paks/OpenTranslator_1_P.pak` (PakOrder выше базового), откат — удалить patch.pak. Детект — `detectUnreal` (ue.js:513), ридер паков v2–v11 (ue.js:351-484).
2. **Live-хук UE4SS (Lua).** `hooks/ue/ue4ss/ue4ss/Mods/OtHook/Scripts/main.lua` (230 строк): `FindAllOf("TextBlock")`, чтение `tb.Text`, `SetText(FText(...))`, кэш в `cache.txt`, file-IPC (`to_bridge.txt`/`to_game.txt`, `TR\t…` / `RES\t…`), `HELLO`. Сервер: `installUe4ssHook` (ue4ss.js:93-124) копирует вендор-дерево (`dwmapi.dll` + `ue4ss/`) в каталог shipping-exe, включает мод в `mods.txt`; `launchGame` ставит env `OT_UE4SS_DIR` и поднимает вотчер `startUe4ssBridge` (ue4ss.js:169-238), который шлёт строки в собственный `/api/game/translate` и пишет `ot_hook_ok.json` по `HELLO`.
   Статус этого пути: код есть и покрыт `tests/ue4ss.test.js` (фикстуры + вотчер), но README.ru.md:29 относит Unreal к «вживую не подтверждено».

**Нет:** оверлея, читов, переменных; IoStore (`.utoc/.ucas`, `server/ueiostore.js`) — ридер есть и тестируется (`ue-iostore.test.js`), но **нигде в конвейере не используется** (только тест требует модуль).

**Ограничения:** Oodle/шифрованные locres пропускаются; `dwmapi.dll` в `.gitignore:18` (в рабочем дереве файл есть); UE4SS-мод переводит только `TextBlock`-виджеты (не RichText/картинки/озвучку).

### 2.12 Переменные: где есть имена/ID и что можно локализовать

| Источник | Имена в снимке | ID | Можно ли менять имена из UI |
|---|---|---|---|
| `cheatmv.js` (MV/MZ) | switches/variables/items/weapons/armors/actors/classes/commonEvents/maps/mapEvents (`name`) | да | `actor.set` (name/nickname/profile); переименование `$dataSystem.*` — нет (только `/api/mv/eval` или varloc) |
| `cheatrgss.js` (RGSS) | switches/variables (`$data_system.*`), actors/items/classes/… (те же поля контракта) | да | `actor.set`; переименование `$data_system` — только файл-чит (`eval` Ruby) |
| `renpyvars.js` | ключи = Python-идентификаторы, значения `repr` | — | `set`/`inc`/`dec` значения; имён не касается |
| `varloc` (новое, в работе) | отображение: `data/varloc/<sha1>.json` (dict/auto/user), `/api/varloc/*` | — | только отображение, оригинал и ID не меняются (varloc.js:1-24) |

### 2.13 Локализация названий переменных (состояние на 22:14 31.12.2026)

В дереве параллельно добавлены `server/varloc.js` (584 строки, 22:09–22:12), маршруты `/api/varloc`, `/api/varloc/batch|translate|set|reset|export|import` (index.js:2935-3028), UI-вызовы в `public/app.js` (6 вхождений). На 22:10 тестов на varloc не было; на 22:13 появился `tests/varloc.test.js` — прогнан в этом аудите, `exit 0` (проверяет словарь, разбор имён, хранилище, API и что оригинальные имена/ID не меняются). В README/hooks-README подсистема не описана. Модуль заявляет display-only локализацию по офлайн-словарю + автоперевод (google/openai) с `doubtful=true`, ключ — `sha1(engine|lang|orig)` (varloc.js:17-39).

---

## 3. Баги и расхождения документации с кодом

| # | Где | Суть | Влияние |
|---|---|---|---|
| B1 | `server/index.js:409`; `.gitignore:1` | `cheatEngineOf` распознаёт RGSS по `Data/Scripts.rvdata2` или `Data/Scripts.rxdata`, но **не по `Data/Scripts.rvdata`** (VX). `data/` в `.gitignore`, т.е. `data/engine-scan.json` в свежей копии отсутствует | MCenter для VX-игр отвечает «читы для движка не поддерживаются», пока скан движков не построен (`tools/scan-engines.js`) |
| B2 | `server/launch.js:46-61` vs `hooks/README.md:63` | При минифицированном/однострочном `index.html` (нет строки с `js/main.js` и строки ровно `<body…>`) тег хука падает в **конец** файла, т.е. после `main.js` | Заявление «шов локали стоит ПЕРЕД main.js» перестаёт выполняться; region-гейты плагинов увидит не-JA локаль |
| B3 | `hooks/mv/ot_hook.js:770-773, 1691` vs комментарий `:725` | `commandTick` делает **синхронный XHR без таймаута** каждые 400 мс (комментарий обещает «раз в ~1.5 с»); при подвисшем мосте игра встаёт | Фризы игры/UI при занятом/медленном сервере; нагрузка 2.5 запроса/с на главном потоке |
| B4 | `server/cheatmv.js:10, 218`, `hooks/rgss/ot_hook.rb:24`, `server/launch.js:329` | Ссылки на `docs/CHEATS-PLAN.md`, `PARITY.md`, `FEATURES.md` — файлов в `docs/` нет (только `ARCHITECTURE.md`, `RUNTIME.md`) | Документация контрактов отсутствует |
| B5 | `server/ue4ss.js:9`, `server/wolf.js:230`, `server/wolf.js:10-12` | Ссылки на «hooks/ue/README.md §8», «hooks/wolf/README.md §2» — README-заглушки: `hooks/ue/README.md` 102 Б, `hooks/wolf/README.md` 121 Б, `hooks/godot/README.md` 116 Б, `hooks/unity/README.md` 178 Б, разделов нет | Описание форматов/ключей, на которое ссылается код, отсутствует в репозитории |
| B6 | `server/cheatrgss.js:1983-1988`, `:1513-1522`, `:1180-1205` | В `ACTS` (38) входят заглушки: `autosave`, `saveNow`, `lock.apply`, `lock.release`, `doc.apply` (`not supported`), `alwaysSpeedUp` (только пишет флаг), `enable` — только `noclip` | UI MCenter показывает недоступные действия; Lock-статусы RGSS (`index.js:2845`) сохраняются, но не применяются |
| B7 | `.gitignore:17` vs `hooks/unity/melonloader/Mods/README.md:13` | README мода утверждает «Артефакт коммитится», а правило `hooks/unity/melonloader/**/*.dll` игнорирует и `Mods/OtHook.dll` | В чистом клоне IL2CPP-мод отсутствует (`modInstalled=false`), предупреждение есть только в `/api/launch` |
| B8 | `server/launch.js:977-988, 1088-1091`; `server/index.js:1720, 1810` | Unity Mono: при отсутствии `hooks/unity/bin/OtHook.dll` или `hooks/unity/bepinex` установка молча «успешна»; предупреждения в `/api/launch` предусмотрены только для IL2CPP | Ложный «ok» без хука; нет диагностики в ответе API |
| B9 | `README.ru.md:15` / `README.md:15` vs `server/renpyvars.js`, `index.js:3255-3300` | README перечисляет редактор переменных только для MV/MZ и «частично RGSS», а в коде есть полноценный редактор переменных Ren'Py (`/api/renpy/vars/*`, `/api/renpy/commands`) | Недооценённая функция в документации |
| B10 | `hooks/README.md:104, 25` vs `server/cheats.js:24-30`, `server/trs.js:14,47` | «`<sha1(exe)>`» — фактически sha1 от нормализованного (lowercase, `\`) пути | Неточность, ломает ручной поиск файлов по имени |
| B11 | `hooks/overlay/README.md:38` vs `hooks/nw/ot_hook.js`, `hooks/unity/*.cs` | «работает для всех движков с хуками (… NW, Unity-хук при желании)» — ни `OT_OVERLAY`, ни `/api/overlay/push` в NW/Unity-хуках нет | Ожидание не соответствует коду |
| B12 | `server/batch.js:64` | Детект MV проверяет `js/rmmv_objects.js` — такого файла в MV нет (настоящий маркер `rpg_objects.js` тоже в списке, поэтому работает) | Мёртвая проверка; `detectEngine` в batch не знает unity/godot/ue → батч их не обработает |
| B13 | `README.ru.md:25` vs `hooks/rgss/ot_hook.rb:632-658` | «Патч окна сообщений XP не срабатывает» — в коде ветка XP (`:refresh`, `$game_temp.message_text`) есть, но диагностики, почему не срабатывает, нет | Заявленное ограничение не подкреплено ни логом, ни тестом; поведение XP — «как получится» |
| B14 | `server/godotseam.js:42-44` vs `server/launch.js:726-747`, `tests/godot-launch.test.js` | Шов A (`--main-pack`) объявлен легаси (seamMode всегда `inplace`, `patch.pck` не создаётся), но launch-код и тест продолжают его поддерживать | Мёртвый путь + расхождение теста с фактическим конвейером |
| B15 | `server/ueiostore.js` (только `tests/ue-iostore.test.js`) | Ридер IoStore (`.utoc/.ucas`) не подключён ни к `/api/ue/translate`, ни к `detectUnreal` | UE5-игры на IoStore не переводятся, хотя парсер готов |
| B16 | `server/index.js:384, 427-470, 2935-3028`; `server/varloc.js` | Новая подсистема локализации имён (`varloc`, `/api/varloc/*`) не описана ни в README, ни в hooks/README; тест `tests/varloc.test.js` появился уже в ходе аудита (22:13) и проходит | Функция есть в коде и UI, но не документирована |
| B17 | `server/launch.js:156-157, 189-201` | `installRgssHook` затирает `preloadScript`/`postloadScript` игры целиком и перезаписывает общий `runtime/mkxp-z/mkxp.json` (`gameFolder`) | Теряются собственные preload-скрипты игры; параллельный запуск двух RGSS-игр ломается |
| B18 | `hooks/rgss/ot_hook.rb:514-541` vs `:6-8` | Нативный `Game.exe` хук не грузит (это описано), но `installRgssHook` возвращает конфиг и при отсутствии mkxp/лаунчера — «хук установлен» без предупреждения | Пользователь видит «установлено», перевода нет |
| B19 | `hooks/mv/ot_hook.js:711` vs `server/cheatmv.js:17-24` | Файл-чит исполняется `(0, eval)` в глобальном scope, а не `new Function('$gameVariables,…')` (это верно только для eval-моста, mv:750) | Расхождение описания контракта исполнения; для пресетов работает |

---

## 4. Приоритеты доработки (по ТЗ)

Порядок — как в ТЗ: MV/MZ → VX Ace → XP/VX → Ren'Py → NW.js → Unity Mono → Unity IL2CPP → Godot → остальные. Внутри — конкретные шаги по найденному.

**P1. RPG Maker MV / MZ (эталон, максимальный охват)**
1. Убрать синхронный XHR из `commandTick` (B3): перевести на async `fetch` с таймаутом или увеличить интервал и добавить `timeout` (сейчас главный риск фризов).
2. Починить вставку тега при минифицированном `index.html` (B2): искать `main.js` регуляркой по всему тексту, а не по строкам; если вставка в конец — писать предупреждение в `/api/launch`.
3. Тесты: `mv-hook.test.js` — добавить однострочный HTML; `mv-eval.test.js` — сценарий недоступного моста (таймаут).
4. MZ: закрепить отдельным тестом MZ-раскладку и MZ-ветку `setChoices`/`_choiceListWindow` (сейчас только через `mv-message-refresh`).
5. Описать `varloc` в README (B16): контракт display-only, источники user/dict/auto, ограничения (ID + имена из снимка уже есть; тест `tests/varloc.test.js` есть).

**P2. VX Ace (RGSS3)**
1. Тест на `installRgssHook`: `mkxp.json` merge (rgssVersion=3, preloadScript, RTP, rubyLoadpath), `OtGame.ini`, лаунчер; сейчас ни одного (grep по tests).
2. Убрать/пометить заглушки в `ACTS` (B6) — UI не должен предлагать `lock.apply`, `doc.apply`, `saveNow`, `autosave`; либо реализовать `lock.apply` (по аналогии с MV `LOCK_APPLIER`).
3. Развести общий `runtime/mkxp-z/mkxp.json` по играм (B17) — иначе два RGSS-проекта конфликтуют.
4. Сохранять собственные preload/postload игры (B17) — фильтровать только mobile-скрипты, а не обнулять списки.

**P3. XP / VX (RGSS1/2)**
1. `cheatEngineOf`: добавить `Data/Scripts.rvdata` (B1) — иначе VX без скана не получает MCenter.
2. XP: добавить диагностику в `patch_window_message!` (какой метод выбран, есть ли `$game_temp.message_text`) и закрыть заявленное «не срабатывает» (B13) тестом/логом; либо честно отключить ветку XP в README/UI.
3. VX: проверить ветку `start_message` и `@commands` (в коде есть, тестов на XP/VX-варианты нет).

**P4. Ren'Py**
1. Документация: внести редактор переменных Ren'Py в README (B9) и описать ограничения (простые типы, ≤200, repr).
2. Решить, нужен ли Ren'Py в MCenter: либо `cheatLibFor('renpy')` через существующий `renpyvars`, либо явно писать «только файл-читы + редактор переменных».
3. Тесты: расширить `renpy-vars.test.js` на `_ot_input`/`display_menu` (сейчас статика).

**P5. NW.js / HTML**
1. Добавить overlay-шов (дёшево: `OT_OVERLAY` + `POST /api/overlay/push` в `trTextNode`) — сейчас оверлей есть у 3 движков из 5 «хуковых».
2. Зафиксировать в README ограничение «только DOM-текст; canvas/SVG не переводится».
3. Тест: `nw-hook.test.js` — добавить проверку кириллицы/латиницы/фильтров и шрифтового шва (`OT_FONT`).

**P6. Unity Mono**
1. Предупреждения в `/api/launch` при отсутствии `hooks/unity/bin/OtHook.dll`, `OtAutoPlay.dll`, `bepinex/` (B8) — по образцу IL2CPP.
2. Вернуть в ответ API `{loader, pluginInstalled, proxy, managedFixed}` (installUnityHook уже возвращает эти поля, launch.js:1134-1140, но `/api/launch` их выбрасывает, index.js:1720).
3. Расширить покрытие текста за пределы `TMP_Text`/`UI.Text` (если появятся живые кейсы) — сейчас только эти два типа.
4. Тесты: `unity-bepinex.test.js` уже проверяет целостность артефактов — добавить сценарий «артефактов нет».

**P7. Unity IL2CPP**
1. Диагностика уже есть (proxyBlocked/mlRuntimeOk/modInstalled/dotnet6) — добавить в `install-status.json` версию metadata и `packed` (частично есть) и показывать в UI.
2. Зашифрованные метаданные: явное сообщение «нужна расшифровка» (сейчас `metadataOk=false` нигде не превращается в предупреждение `/api/launch`).
3. Проверить путь `version.dll`-прокси тестом на конфликт (в `unity-il2cpp-live.test.js` есть фолбэк — расширить на «оба заняты»).

**P8. Godot**
1. Удалить/пометить легаси шов A (B14): `godotMainPackArgs`/`mainPackSupported` и `tests/godot-launch.test.js` не соответствуют новому конвейеру (`seamMode → inplace`).
2. Расширить покрытие текстовых форматов (сейчас `.po/.translation/.tscn/.gd/.gdc/.scn`), добавить выбор нескольких ресурсов за сборку (сейчас `findTextEntry` — один).
3. Оверлей/читы неприменимы по конструкции — зафиксировать в README.

**P9. Остальные**
- **KiriKiri:** документировать `mode:'patch'` и merge `patch.xp3`; рассмотреть `.tjs`/словари KAG; тест на `finalizeKrkrPatch` merge (частично в `xp3write.test.js`).
- **Wolf:** вынести таблицу ключей в документируемый файл, добавить перебор ключей при провале (`wolfKeyCandidates` уже есть); описать, что `installWolfHook` — только маркер.
- **Unreal:** подключить `ueiostore` (`.utoc/.ucas`) к `/api/ue/translate` (B15) — иначе UE5-IoStore игры не переводятся; определиться со статусом UE4SS-мода (код + тест есть, live не подтверждён); вернуть `dwmapi.dll` в контроль версий или описать в RUNTIME.md.
- **Общее:** закрыть ссылки на несуществующие документы (B4, B5); синхронизировать `README.md`/`README.ru.md` с фактическим набором функций (B9).

---

## 5. Прогон модульных тестов (этот аудит)

Команда: `node tests/<файл>.test.js` по одному, Node v24.19.0, 31.12.2026. Все `exit 0`:

`mv-hook`, `nw-hook`, `launch-hooks`, `cheatmv`, `cheatrgss`, `cheats`, `mv-eval`, `renpy-vars`, `overlay`, `locale`, `scn`, `krkr-xp3`, `xp3write`, `godot-launch`, `godot`, `godot-text`, `godotwrite`, `unity`, `unity-bepinex`, `unity-il2cpp`, `unity-il2cpp-live`, `wolf`, `wolf-read`, `ue`, `ue4ss`, `ue-pak`, `ue-iostore`, `launch`, `uninstall`, `mv-message-refresh`, `verify-artifacts`, `engines`, `security`, `varloc` — 34 файла.

ВАЖНО: эти тесты работают на синтетических фикстурах и vm-песочницах (см. шапки файлов), реальные игры не запускались. Живые утверждения README (README.ru.md:24-25; hooks/README.md:140-143 — прогоны 27.12.2026 на MV MV-игра, Ren'Py Ren'Py-игра A, RGSS RGSS-игра) в этом аудите не воспроизводились.

---

## 6. Краткое резюме (10–15 строк)

1. Реально с рантайм-хуком: MV/MZ (JS), RGSS XP/VX/VX Ace (Ruby через mkxp-z), Ren'Py (Python), NW.js (DOM), Unity Mono (BepInEx), Unity IL2CPP (MelonLoader, «слабо»).
2. Только файловая доставка без рантайм-хука: Godot (.pck in-place), KiriKiri (.ks loose/patch.xp3 + addAutoPath), Wolf (.dat/.mps + loose Data/), Unreal (.locres → pak; плюс неподтверждённый live-мод UE4SS).
3. Оверлей-«плашка» есть только у MV/MZ, Ren'Py, RGSS; у NW/Unity/остальных — нет кода.
4. Живые читы MCenter — только MV/MZ (cheatmv.js, 40 act) и RGSS (cheatrgss.js, 38 имён, из них 5 заглушек + alwaysSpeedUp-пустышка + enable только noclip); Ren'Py — отдельный редактор переменных, не MCenter; остальные — без читов.
5. Имена переменных/переключателей/предметов есть в снимках MV/MZ (`$dataSystem.*`) и RGSS (`$data_system.*`) — локализация отображения возможна; в ходе аудита появился `server/varloc.js` (display-only, /api/varloc/*) и тест `tests/varloc.test.js` (PASS), но описания в README нет.
6. Главные найденные баги: B1 (VX не распознаётся эвристикой читов), B2 (хук после main.js на минифицированном HTML), B3 (синхронный XHR каждые 400 мс), B6 (заглушки в ACTS RGSS), B8 (Unity Mono без диагностики), B17 (общий mkxp.json и затирание preload-списков), B14/B15 (легаси-шов Godot; IoStore не подключён).
7. Документация расходится с кодом: ссылки на несуществующие документы (CHEATS-PLAN/PARITY/FEATURES), README не упоминает редактор переменных Ren'Py и varloc, README хук-папок — заглушки, хотя код ссылается на их разделы.
8. Модульно покрыты почти все движки (33 теста прогнаны, все PASS; плюс `tests/varloc.test.js` — PASS), но у `installRgssHook` нет ни одного теста.
9. Приоритет №1 по ТЗ: MV/MZ — снять синхронный XHR, починить вставку тега, добавить MZ-тест.
10. Приоритет №2: VX Ace — тест инсталлера, убрать заглушки из ACTS, развести mkxp.json.
11. Приоритет №3: XP/VX — починить `cheatEngineOf` для `Scripts.rvdata`, закрыть «XP-патч не срабатывает» диагностикой.
12. Приоритет №4–5: Ren'Py — документация и решение про MCenter; NW.js — добавить overlay-шов и ограничения в README.
13. Приоритет №6–8: Unity Mono — предупреждения о недостающих DLL; IL2CPP — предупреждение о шифрованных метаданных; Godot — убрать легаси-шов A.
14. Остальные: подключить IoStore для UE5, задокументировать KiriKiri/Wolf, обновить README и RUNTIME.
