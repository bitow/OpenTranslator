# REPOSITORY_MAP — OpenTranslator 0.93 (инвентаризация)

Дата: 2 января 2027. Ветка: `audit/0.93` (база 0.92, commit `049945a`).
Объём: 1537 файлов в рабочей копии (с извлечёнными gitignored рантаймами), из них 336
исходных/документационных (без сторонних `runtime/`, `hooks/unity/bepinex`, `hooks/unity/melonloader`, `hooks/ue/ue4ss`, `hooks/unity/bin`).
Суммарно по текстовым файлам: ~129 570 строк; собственный серверный JS: 85 файлов,
~51 536 строк; тестов: 120 файлов `tests/*.test.js`.

## 1. Языки и технологии

- Node.js ≥18 (CI: 20, 22; локально 24), CommonJS, без npm-зависимостей и сборки.
- Браузерный UI без фреймворка: HTML/CSS/vanilla JS (`public/`, ~17 файлов).
- Хуки: JavaScript (MV/MZ, NW.js), Ruby (RGSS1/2/3), Ren'Py Python (`.rpy`), C# (Unity BepInEx/MelonLoader, оболочка RGSS-лаунчера), Lua/модуль UE4SS.
- Сторонние бинарные рантаймы (не в git, только в релизном zip, `docs/RUNTIME.md`): mkxp-z (GPL-3.0), BepInEx (MIT), UnityDoorstop (LGPL-2.1), MelonLoader (Apache-2.0 + LGPL/GPL компоненты), UE4SS (MIT).
- Windows — основная платформа; в `server/appwindow.js` есть ветки open/xdg-open для не-Windows, но запуск игр и хуки Windows-ориентированы.

## 2. Точки входа

| Точка входа | Файл:строка | Назначение |
|---|---|---|
| CLI сервера | `server/index.js:393` (`createApp`), `:5663` (`listen`), `:5780` (`module.exports`) | HTTP-сервер на 127.0.0.1 (по умолчанию 37883), раздача `public/`, API |
| Запуск из bat/vbs | `Start OpenTranslator.bat`, `Start OpenTranslator (silent).vbs` | запуск `node server/index.js` / скрытый запуск |
| Оконный режим | `server/launcher.js`, `server/appwindow.js` | Edge/Chrome `--app` окно |
| Установка хуков | `server/launch.js:2602` (`launchGame`, `installAllHooks`, `uninstallTool`) | копирование хуков/бэкапы/запуск игры |
| Удаление из игры | `tools/remove-from-game.js` → `launch.uninstallTool` | откат изменений игры |
| Хуки | `hooks/mv/ot_hook.js`, `hooks/nw/ot_hook.js`, `hooks/rgss/ot_hook.rb`, `hooks/renpy/ot_hook.rpy`, `hooks/unity/OtHookCore.cs`, `hooks/unity/il2cpp/OtHook.cs`, `hooks/ue/ue4ss/ue4ss/Mods/OtHook` | перехват текста в игре |
| Сборка/проверка | `tools/build-*.js`, `tools/check-release.js`, `tools/compat-check.js`, `tools/verify-artifacts.js` | релизные и вспомогательные скрипты |
| Тесты | `tests/run-all.js` (читает `*.test.js`), `npm test` | 120 автономных тестов |

## 3. Серверные модули (server/)

- Ядро: `index.js` (5780 строк) — маршруты, guard Host/Origin, hook auth, confirm/planId, остальное API.
- Модульные маршруты 0.92: `routes/index.js:15` подключает `routes/{trs,compat,saves,msglog,events,mapeditor}.js` до основного обработчика.
- Безопасность: `security.js` (token-bucket, nonce/replay, planId, журнал событий), `guard` внутри `index.js`.
- Движки/запуск: `engine.js`, `launch.js`, `engines.js`, `sched.js`, `rgssscripts.js`, `godot*.js`, `unity*.js`, `wolf.js`, `krkr`-модули, `ue*.js`, `locale.js`, `fonts.js`.
- Перевод: `trs.js`, `glossary.js`, `collections.js`, `autotr.js`, `batch.js`, `textharvest.js`, `langdetect.js`, `fingerprint.js`, `msglog.js`, `engines.js`.
- Инспектор/MCenter: `gameinspector/` (`index.js`, `entity.js`, `conditions.js`, `relationships.js`, `graph.js`, `why.js`, `preview.js`, `asset.js`, `mvdata.js`, `adapters/*`), `cheatmv.js`, `cheatrgss.js`, `cheathist.js`, `cheatpresets.js`, `cheats.js`, `varjson.js`, `varloc.js`, `evalmv.js`.
- Файлы/сохранения: `fm.js`, `fmjournal.js`, `saveeditor.js`, `lzstring.js`, `mapeditor.js`, `eventctx.js`, `coverstore.js`, `covers.js`, `background.js`, `bgm.js`, `themes.js`, `overlay.js`, `mapper.js`.
- Совместимость: `compat.js`; редакторы/диагностика: `config.js`, `library.js`, `session.js`, `errorreport.js`.

## 4. Карта импортов (сводно)

- `server/index.js` импортирует ядро `security`, `config`, `library`, `engines`, `trs`, `autotr`, `batch`, `fm`, `gameinspector` (через adapters), `cheat*`, `launch`, `routes/index`, все доменные модули 0.92 (`textharvest`, `fingerprint`, `saveeditor`, `msglog`, `compat`, `mapeditor`, `eventctx`), `evalmv`, `varjson` и др.
- `server/routes/*` зависят от `ctx` (sendJson, config, library, и др.) и сервисов; каждый маршрут изолирован, ошибка модуля → JSON 500 без падения сервера (`routes/index.js:24-31`).
- `public/app.js` — монолитная UI-точка (8410 строк), подключает внешние модули `inspector.js`, `graph.js`, `msglog.js`, `events.js`, `mapeditor.js`, `saveeditor.js`, `compat.js`, `fingerprint.js`, `i18n.js`, `ui.js` через глобальные `window.OT*`/DOM.
- Хуки общаются с сервером только по HTTP `127.0.0.1:PORT` с заголовками `X-OT-Hook`, `X-OT-Ts`, `X-OT-Nonce`; состояние и конфиги — в `data/`.
- Полная машинная карта импортов/зависимостей: `audit/_inventory.json` и `server/` grep `require(`; циклических require в серверных модулях не выявлено при статическом обзоре (уточняется в отчётах субагентов).

## 5. HTTP endpoints

- Статически найдено **185** точных `/api/...` маршрутов в `server/index.js` + маршруты 0.92-модулей (`/api/compat/*`, `/api/trs/fingerprint|invalidate`, `/api/saves/*`, `/api/msglog*`, `/api/events/*`, `/api/maps/*`, `/api/harvest/preview`) — всего ~200 путей. Полный перечень с методами и файлами — `ENDPOINTS.md`.
- Группы: config/library/launch, hooks/security/engine, game bridge (`/api/game/*`, `/api/renpy/*`, `/api/mv/*`, `/api/cheat/*`, `/api/overlay/*`, `/api/mapper`), inspector/cheats/history/snapshots, translation/glossary/TRS/autotr/batch/AI, file manager/archives/covers/bgm/backgrounds/themes, varloc/collections, 0.92 modules (saves/maps/msglog/events/compat/fingerprint/harvest).

## 6. Динамическое выполнение кода

- `new Function`/`eval` в серверном коде не найдено (проверено grep; динамика идёт через игровой Eval Bridge: `server/evalmv.js` + `/api/mv/eval` + `server/cheatmv.js` (инлайн `(0, eval)(...)` только в строковых командах для игры, не в Node)).
- `child_process`: `server/appwindow.js` (spawn браузера/команд), `server/launch.js` (запуск игры/утилит), `tools/*` (сборка/скрипты), `server/index.js` (перезапуск?).
- `vm` не используется; `public/` — обычные DOM-операции; `eval` в браузерном коде не найден (проверка аудита фронтенда).
- Основные риски динамики: `/api/mv/eval` (произвольный JS в игре), `mv/presets`, `cheat/act` (команды действий), шаблоны команд и `new Function` в хуках игры.

## 7. Файловые операции (где)

- `server/fm.js` (чтение/запись/копирование/переименование/удаление/корзина/бэкапы/архивы), `server/fmjournal.js` — журнал.
- `server/saveeditor.js` — чтение/запись сохранений, бэкапы/восстановление; `server/mapeditor.js` — чтение/патч карт MV/MZ; `server/saveeditor`/`lzstring.js` — кодеки.
- `server/launch.js` — установка/удаление хуков, `ot_hook_manifest.json`, `.otbak`, копии скриптов RGSS.
- `server/config.js`, `library.js`, `trs.js`, `cheathist.js`, `cheatpresets.js`, `msglog.js`, `fingerprint.js`, `coverstore.js`, `covers.js`, `background.js`, `bgm.js`, `varloc.js`, `collections.js`, `glossary.js`, `autotr.js`, `batch.js` — состояние в `data/`; `server/textharvest.js` — чтение файлов игры.
- `server/launch.js` и хуки также меняют файлы в папке игры (с бэкапами/манифестом).

## 8. Внешние API и сеть

- `server/engines.js` — Google Translate endpoint и OpenAI-compatible `/chat/completions` (LM Studio/Ollama/DeepSeek и т.п.), `aiAsk`.
- `server/launch.js`/`server/engine.js` — сетевых вызовов нет (кроме локального bridge); `server/locale`/font — локально.
- `server/index.js` — локальный HTTP API для UI и хуков; bridge-эндпоинты (`/api/game/translate`, `/api/hook/hello`, `/api/mapper`, `/api/overlay/*`, `/api/game/commands*`, `/api/renpy/*`, `/api/game/font`) доступны game-Origins по токену.
- В `public/` — только fetch к своему origin (127.0.0.1); внешние запросы не обнаружены при статическом обзоре.
- Хуки: `fetch`/HTTP к `127.0.0.1` (MV/MZ/NW.js), Ruby Net/HTTP (RGSS), Python urllib/requests-подобный код (Ren'Py), Unity/UE4SS HTTP.

## 9. Фоновые задачи и очереди

- `server/autotr.js` — автоматический перевод при запуске; `server/batch.js` — пакетный перевод; `server/sched.js` — `Scheduler` (лимиты, приоритеты live > autotr > batch, AbortSignal).
- `server/evalmv.js` — `EvalMvQueue` (очередь команд/eval в игру); `server/index.js` — restore-задания (`restoreJobNew`, статус), autotr/batch jobs, UI session keepalive.
- `server/cheatmv.js`/`cheatrgss.js` — очереди live-команд через хуки; `server/msglog.js` — запись при переводах; `server/fm.js` — синхронные/асинхронные файловые операции; `server/fingerprint.js` — инвалидация.
- `server/launch.js` — ожидание bridge/хука, post-launch задачи; `server/locale.js`, `server/fonts.js` — фоновые проверки при необходимости.

## 10. Изменение игровых данных

- Запуск/установка/удаление хуков: `server/launch.js` (`installAllHooks`, `uninstallTool`, `installMvHook`, `installRgssHook`, `installRenpyHook`, `installUnityHook`, ...), `server/rgssscripts.js` (копия `Scripts.ot.*`, `OtGame.ini`).
- Live-читы/переменные/снимки: `server/cheatmv.js`, `cheatrgss.js`, `cheathist.js`, `cheatpresets.js`, `evalmv.js`, `varjson.js`, `gameinspector/*`, `server/index.js` (`/api/cheat/act`, `/api/cheat/snapshot/restore`, `/api/inspector/*`, `/api/mv/eval`, `/api/renpy/vars/*`).
- Карты/сохранения: `server/mapeditor.js`, `saveeditor.js`.
- Офлайн-патчи/архивы: `godot*.js`, `uepakwrite.js`, `xp3write.js`, `wolf.js`, `ue*.js`, `fm.js` (запись/restore).

## 11. Неиспользуемое/дублирующееся (первично)

- Дублирование логики confirm/planId: `needConfirm`/`issuePlan`/`checkPlan` живут в `server/index.js`; модульные маршруты (`routes/*`) имеют собственные проверки confirm/бэкапы (см. `routes/saves.js`, `routes/mapeditor.js`, `routes/trs.js`). Требуется единый helper/схема (0.93).
- `public/inspector.js` (3872 строки) и `public/app.js` (8410) частично дублируют логику подтверждений/форм; модули 0.92 (`saveeditor.js`, `mapeditor.js`, `events.js`, `msglog.js`) имеют собственные обработчики ошибок.
- Исторические отчёты `docs/audit/*` (18 файлов), `AUDIT-085..090`, `TODO-*`, `CHEATS-085` — не используются в рантайме; оставлены как история.
- В `server/routes/index.js` создаётся `routeCtx` с дублирующими ссылками на сервисы; фактические экспорты серверных модулей требуют сверки (см. `ENDPOINTS.md`).
- Большие монолиты (`public/app.js`, `server/index.js`, `public/inspector.js`) — технический долг; рефакторинг в 0.93 не должен ломать публичные API.

## 12. Тесты и команды запуска

- `node tests/run-all.js` — прогон всех 120 `tests/*.test.js` (автономные, без фреймворка, `spawnSync(process.execPath, [file])`); базовый прогон на ветке `audit/0.93`: **120 passed, 0 failed** (`audit/baseline-tests.txt`).
- `node tests/<name>.test.js` — отдельный тест; `npm test` = `node tests/run-all.js`.
- `node tools/check-release.js <zip> --ver=<version>`, `node tools/compat-check.js --library=<file>`, `node tools/verify-artifacts.js`.
- CI: `.github/workflows/ci.yml` — `windows-latest`, Node 20 и 22, `node tests/run-all.js`.
- Тестовое покрытие и пробелы: `QA_AUDIT.md`/`TEST_PLAN.md` (SUBAgent 6).

## 13. Ограничения инвентаризации

- Живые запуски игр в рамках этой инвентаризации не выполнялись; Windows-бинарники рантаймов присутствуют в рабочей копии 0.93 (извлечены из 0.92 zip), поэтому unit-тесты могут проверять readiness; в чистом git-чекауте (CI) их нет — тесты 0.92 учитывают это.
- Подробные подтверждённые дефекты и правки — в отчётах субагентов и итоговом `FINAL_AUDIT_REPORT.md`.
