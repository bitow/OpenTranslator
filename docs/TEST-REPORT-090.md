# OpenTranslator 0.90 — протокол тестирования

Дата: 01.01.2027. Версия приложения: **0.90** (`package.json`, ветка `main`, коммит `5636e0f`).

Документ разделяет три класса сведений:

- **A — автоматические тесты, запущенные в ходе этого аудита (01.01.2027):** полный
  прогон `node tests/run-all.js` на Windows 11, Node.js **v24.19.0** — 108 наборов,
  **108 passed, 0 failed, 0 skipped**.
- **B — живые игровые проверки версии 0.90 (01.01.2027):** задокументированы в этом
  отчёте и в `docs/REPORT-090.md`; **в ходе аудита документации не перезапускались**.
- **C — прочие ручные проверки** (упаковка релиза, запуск UI, ссылки, GitHub-страница),
  выполненные в разное время; место и результат указаны явно.

Общая среда для автоматических тестов: Windows 11, Node.js v24.19.0; каждый
`tests/*.test.js` запускается раннером `tests/run-all.js` отдельным процессом
(`spawnSync`, тайм-аут 60 с); способ ручного запуска — `node tests/<имя>.test.js`.
CI: GitHub Actions `.github/workflows/ci.yml`, `windows-latest`, Node 20 и 22 —
прогоны `main` и тега `v0.90` завершились успешно (run 53151663983 и 53151831939).

## 1. Итоговые цифры

| Показатель | Значение |
|---|---|
| Наборов тестов (`tests/*.test.js`) | 108 |
| Пройдено (прогон A) | 108 |
| Провалено | 0 |
| Пропущено | 0 |
| Новых наборов 0.90 (`tests/*-090.test.js`) | 10 |
| База 0.89 (тег v0.89) | 98 наборов, 98 passed (по `docs/TEST-REPORT-089.md`) |
| Строк кода/тестов | не измерялось в этом аудите |

## 2. Категории тестов

Категория определена по основной проверяемой области набора; один набор может сочетать
несколько типов проверок (например, `api.test.js` — HTTP-интеграция, `ui-app-090.test.js` —
статический UI + VM).

| Категория | Наборов | Результат | Среда / версия / способ |
|---|---|---|---|
| Unit tests | 40 | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| Integration tests | 32 | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| Security tests | 6 | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| UI tests | 16 | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| Hook tests | 14 | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| Live game tests | 5 движков | см. §4 (B, не перезапускались) | живые игры 0.90, 01.01.2027 |
| Manual tests | — | см. §5–6 | вручную, 0.90 |
| Not tested | 8 движков и др. | см. §7 | — |

## 3. Новые наборы 0.90 (детально)

| Набор | Цель | Результат | Среда / версия / запуск |
|---|---|---|---|
| `async-hooks-090.test.js` | Хуки MV/RGSS/Ren'Py/NW/Unity: отсутствие sync XHR/HTTP в переводе, очередь/дедуп/TTL/AbortController/тайм-ауты, заголовки X-OT-Hook/Ts/Nonce, версия 0.90, конфиг Unity; VM-поведение MV/NW. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `engine-detect-090.test.js` | Единый детектор движков server/engine.js: 43 фикстуры (MV/MZ, XP/VX/VX Ace, Unity Mono/IL2CPP, Ren'Py, NW.js, Godot, Wolf, KiriKiri, UE), приоритет, битые пути, согласованность с batch.detectEngine. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `fm-protect-090.test.js` | Защита бэкапов/корзины, журнал ФМ, hash/verify/compare, restoreBatch, архивы (XP3/RPA/PAK/PCK): шифрованные/битые/лимиты/бомба, поиск, диагностика, проверка. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `hooks-update-090.test.js` | Безопасные бэкапы и ротация хуков при обновлении игры, манифест ot_hook_manifest.json, uninstall/removeHooks (dryRun) с проверкой sha256, сохранение hookToken. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `inspector-graph-why-090.test.js` | Граф (BFS/visited, глубина 0..4, direction, фильтры, лимиты 400/600, truncated), why/why-map (условия, скрипт → unknown, вердикты, пагинация), planId инспектора (stale_plan, no_live_state), relations. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `inspector-mcenter2-090.test.js` | Модель сущности: originalData, source.fields/origins/dataClasses, breakdown параметров, traits, immunities, TP, слоты экипировки, RGSS-relations по именам, pageUncertain, инвалидация mvdata по mtime/size. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `security-090.test.js` | Юнит-тесты `server/security.js`: token-bucket (burst, восстановление по времени, retryAfter), replay (повтор nonce, старый ts, чужой exe), planId (issue/consume/TTL/повтор/mismatch), журнал и статистика, noteHook legacy/verified. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `server-090.test.js` | HTTP-интеграция через createApp: confirm_required для опасных маршрутов, план/planId и 409 stale_plan, автоснимок pre-restore, строгий токен хука 0.90 + legacy-режим + replay, 429 + Retry-After, var-json preview/apply/rollback, новые маршруты. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `ui-app-090.test.js` | UI-фиксы 0.90: стабильная часть снимка, volatile-обновления, поиск по выбранной карте, типы json/bool, пагинация, seq/abort-гарды, confirm:true, aria/клавиатура; VM-хелперы; i18n-ключи. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |
| `varjson-090.test.js` | JSON-переменные: валидатор (лимиты/глубина/прототипы/числа), normalize/serializeValue/diffJson, act var.json, снимок с объектами, restorePlan, round-trip. | PASS | Windows 11, Node v24.19.0, 0.90, `node tests/run-all.js` |

## 4. Полный перечень наборов (108)

Для всех строк: результат **PASS**, среда — Windows 11 / Node.js v24.19.0, версия
приложения — 0.90, способ — `node tests/run-all.js` (или `node tests/<файл>`).
Цель приведена по вводному комментарию набора (сокращённо).

### Unit tests (40)

| Набор | Цель | Результат |
|---|---|---|
| `appwindow.test.js` | окно приложения вместо вкладки браузера (server/appwindow.js). Проверяем: поиск браузера среди кандидатов, ар… | PASS |
| `audit-fixes-087.test.js` | 0.87 (01.01.2027) — регрессии по результатам аудита кода. Каждый блок — конкретный найденный баг и проверка,… | PASS |
| `autotr-087.test.js` | строки → translateForGame → completed, | PASS |
| `bgm.test.js` | Тесты BGM-плеера: скан папки игры на фикстурах + HTTP эндпоинты /api/bgm/list и /api/bgm/file (включая Range/… | PASS |
| `cheatmv.test.js` | Тесты server/cheatmv.js: 1) LiveRegistry (touch/list/prune, нормализация exe); 2) LockStore (data/cheats/<sha… | PASS |
| `config.test.js` | Тесты config.js: дефолты, слияние патча, round-trip файл. | PASS |
| `engine-detect-090.test.js` | OpenTranslator 0.90 — единый детектор движков (server/engine.js). Фикстуры во временных каталогах на каждый д… | PASS |
| `engines.test.js` | Тесты engines.js на mock fetch: google gtx-формат, openai chat/completions, резолв модели через /models, дисп… | PASS |
| `engines-fallback.test.js` | Тесты перевода с резервным провайдером (: fallbackEngine): * основной движок упал 4xx -> сразу резервный (без… | PASS |
| `font-engines.test.js` | Тесты : шрифты Godot / KiriKiri-KAG3 / Wolf RPG (синтетика). Godot: text .tscn/.tres, бинарные RSRC/RSCC (Fon… | PASS |
| `font-settings.test.js` | Тесты (часть 1): конфиг шрифта (config.font + per-game override в библиотеке) и швы per-engine (статика хука/… | PASS |
| `fonts.test.js` | Тесты : каталог шрифтов data/fonts/ + подмена per-engine. Запуск: node tests/fonts.test.js (или tests/run-all… | PASS |
| `godot.test.js` | Тест ридера .pck (server/godot.js): синтетический пак v2 собирается вручную по спеке (godot PR #105757): заго… | PASS |
| `godot-launch.test.js` | Тест интеграции шва A: godotMainPackArgs + resolveLaunchTarget дают --main-pack=<путь> только для godot-игр с… | PASS |
| `godot-text.test.js` | Тест текстовых ресурсов Godot (server/godottext.js) и швов доставки (server/godotseam.js + godotwrite: v3/v4… | PASS |
| `godotwrite.test.js` | Тесты writer'а .pck (server/godotwrite.js): round-trip через openPck, корректность заголовки v2/v1, padding и… | PASS |
| `langdetect.test.js` | Тесты: детект языка игры + per-game override fromLang. | PASS |
| `library.test.js` | Тесты library.js: add/get/update/remove, round-trip. | PASS |
| `mapper.test.js` | маппер контроллеров/клавиш. 1) CRUD привязок через API (GET/POST /api/mapper) на временном mapperFile — не тр… | PASS |
| `mapper-devices.test.js` | (6c): маппер — устройства/оси/handle-конфиги. 1) Mapper: CRUD кнопок 0..17, осей (index+sign+threshold), моди… | PASS |
| `mapper-profiles-087.test.js` | 1) юнит: профиль игры не меняет общую таблицу; сохраняется/читается из data/mappings.json (спец-ключ games);… | PASS |
| `misc-086.test.js` | kind/srcLang в записях, приоритет источников, хинди без «английского п | PASS |
| `overlay.test.js` | оверлей + захват окна: проверка эндпоинта /api/overlay/push (хранит последнюю строку), статики public/overlay… | PASS |
| `overlay-settings.test.js` | Тест : настройки оверлея (позиция/прозрачность/шрифт плашки). 1. API: GET /api/overlay/settings — дефолты из… | PASS |
| `parallax.test.js` | Тесты (6b): фоны/параллакс игрового окна. 1. config.background: дефолты + нормализация/клампы + персистентнос… | PASS |
| `perf-087.test.js` | 1) лимит результата eval-очереди поднят: снимок 20000 переменных (~0,75 МБ JSON) проходит целиком, а не обрез… | PASS |
| `scn.test.js` | KAG3 .ks: диалоговые строки переводятся, метки/комменты/теги целы, бэкап есть. | PASS |
| `trs-doc.test.js` | Документы перевода: импорт ManualTransFile-стиля JSON → кэш; экспорт обратно. | PASS |
| `trs-editor.test.js` | Тест : редактор trs-словаря (аналог «Исправления перевода» оригинала — collTypes.trs, фильтр Noun/Translation… | PASS |
| `trs-session.test.js` | Тесты trs.js (кэш переводов) и session.js (сессия). | PASS |
| `ue.test.js` | Тесты UE-ридера: синтетические .pak собираются вручную по спеке FPakFile (сверено с repak/CUE4Parse/go-unreal… | PASS |
| `ue-iostore.test.js` | Тесты IoStore-ридера: synthetic .utoc/.ucas round-trip. Собираем контейнер вручную (формат по CUE4Parse — см.… | PASS |
| `ue-pak.test.js` | Тесты : writer packPak (round-trip через readPak + хэш-валидация как у UE), locres-кодек, launch-шов uePatchA… | PASS |
| `ue4ss.test.js` | Тесты UE4SS-шва: установка рантайма в каталог игры (структура копирования) + мост-вотчер file-IPC => /api/gam… | PASS |
| `varjson-090.test.js` | 1) server/varjson.js: validateJsonText/validateValue (лимиты, глубина, прототипы, конечные числа, строки, мас… | PASS |
| `varloc.test.js` | Тесты локализации названий переменных (server/varloc.js + API): 1) офлайн-словарь: PlayerGold -> «Золото игро… | PASS |
| `version-consistency.test.js` | Согласованность версии релиза 0.90 во всех файлах: - package.json — 0.90; - README.md (English default) / REA… | PASS |
| `wolf.test.js` | Тесты Wolf RPG: детект по структуре каталога (фикстуры), примитивы DXArchive (заголовок, ключи, XOR) и скелет… | PASS |
| `wolf-read.test.js` | Тесты чтения DXArchive: synthetic DXArchive + round-trip, примитивы XOR/CRC, перевод .dat (scan + translate +… | PASS |
| `xp3write.test.js` | Round-trip тест writer'а patch.xp3 (server/xp3write.js): build -> чтение через существующий server/xp3.js ope… | PASS |

### Integration tests (32)

| Набор | Цель | Результат |
|---|---|---|
| `ai.test.js` | Тесты AI-помощника: engines.aiAsk (системный промпт «переводчик-советник», история, user-сообщение последним)… | PASS |
| `api.test.js` | Сквозной тест API: поднимаем createApp на случайном порту с mock-движком и проверяем все эндпоинты, которые и… | PASS |
| `backups.test.js` | Бэкап сохранений: копируется каталог Save и файлы сейвов; ретенция 5 снапшотов. | PASS |
| `batch.test.js` | Пакетный перевод: очередь BatchRunner на mock-translate, экстракторы строк per engine и HTTP-эндпоинты /api/b… | PASS |
| `cheat-act-086.test.js` | ok / unsupported / invalid_input / game_not_connected / timeout / execution_error. 1) юнит: cheatrgss.actStat… | PASS |
| `cheathist.test.js` | Тесты истории изменений и снимков состояния читов: server/cheathist.js (юнит) + API /api/cheat/history, /api/… | PASS |
| `cheatpresets.test.js` | Тесты пользовательских пресетов читов: server/cheatpresets.js (юнит) + API /api/cheat/presets*. Файл хранилищ… | PASS |
| `cheatrgss.test.js` | Тесты «Читов» RGSS (mkxp-z): 1) server/cheatrgss.js — экспорт, генераторы Ruby-кода snapshot/act: непустые ст… | PASS |
| `cheats.test.js` | Тесты читов: CheatStore, каталог пресетов, API-роуты /api/cheats/* через createApp, и статическая проверка ин… | PASS |
| `check-release.test.js` | 1) полный набор обязательных компонентов + версия -> exit 0; 2) data/config.json (секреты) -> exit 1; 3) data… | PASS |
| `collections.test.js` | Тесты (6e): коллекции (аналог coll оригинала: collTypes, collReplaceDetails, collReplaceAnalysis). 1. Unit: s… | PASS |
| `covers.test.js` | Тесты обложек: upload -> record -> display. Часть 1 — сервер: POST /api/library/cover пишет data URL в запись… | PASS |
| `error-report.test.js` | Тесты (часть 2): мастер отчётов об ошибках (AI). compilePrompt/saveReport — юнит; роуты /api/error-report/* и… | PASS |
| `export-text.test.js` | Тесты экспорта текста для внешнего перевода (POST /api/game/export-text) — фикстуры Ren'Py / MV / Krkr. | PASS |
| `fm.test.js` | Тесты файлового менеджера: server/fm.js + маршруты /api/fm/*. 1) list: файлы/папки, размер/mtime, скрытие .ot… | PASS |
| `fm-protect-090.test.js` | Тесты 0.90: защита бэкапов/корзины, журнал ФМ, hash/verify/compare, restoreBatch, архивы (xp3/rpa/pak/pck): ш… | PASS |
| `gameinspector-087.test.js` | временная папка с мини-игрой MV (JSON-данные карт/актёров/навыков/…), фейковый живой с | PASS |
| `glossary.test.js` | Тест : глоссарий терминов (аналог Noun Correction). Поднимаем createApp с mock-движком и временным glossaryDi… | PASS |
| `inspect-mv-087.test.js` | 1) inspectCode('actor', {id}) — полная карточка Game_Actor: характеристики/nextExp, params с base/plus/buffRa… | PASS |
| `inspect-rgss-087.test.js` | 1) 6 новых act-действий: skill.learn / skill.forget / state.add / state.remove / equip.set / actor.recover —… | PASS |
| `inspector-graph-why-090.test.js` | graph.js, why.js, index.js). Без сети и реальных игр: временный каталог с мини-игрой MV/MZ (ст | PASS |
| `inspector-matrix-087.test.js` | независимая матрица возможностей инспектора (§17.1–17.4). Реальный сервер createApp на эфемерном порту, време… | PASS |
| `inspector-mcenter2-090.test.js` | • makeEntity: originalData, source.fields/origins, dataClasses; • buildActorEntity: breakdown параметров (bas… | PASS |
| `launch.test.js` | Тесты launch.js: генерация bat, parseArgs, postLaunch, portOpen. | PASS |
| `mv-eval.test.js` | Тесты eval-моста MV/MZ: 1) каталог mvlang-пресетов (структура, toggle, синтаксис JS); 2) очередь/результаты п… | PASS |
| `release-085.test.js` | Регрессионные тесты исправлений 0.85 (найдены аудитом): 1) MV-снимок отдаёт god/autosave/params/states/skills… | PASS |
| `renpy-vars.test.js` | Тесты live-редактора переменных Ren'Py: - валидация имён/значений (unit); - REST-очередь команд + снимок чере… | PASS |
| `restore-086.test.js` | 1) юнит: restorePlan возвращает полный план (> MAX_RESTORE), restorePlanInfo (типы/пачки/обрезка), sanitizeSt… | PASS |
| `server-090.test.js` | confirm_required для опасных операций, planId/stale_plan, строгий токен хука 0.90 + legacy-режим + replay, ra… | PASS |
| `server-life.test.js` | Жизненный цикл сервера: - кнопка «Перезапустить сервер» в Настройках и POST /api/server/restart; - присутстви… | PASS |
| `uninstall.test.js` | Удаление инструмента из игры: ничего не теряется и ничего нашего не остаётся. | PASS |
| `verify-artifacts.test.js` | Артефактная верификация (tools/verify-artifacts.js) + выбор игрового exe (tools/scan-engines.js): синтетическ… | PASS |

### Security tests (6)

| Набор | Цель | Результат |
|---|---|---|
| `audit-fixes2-087.test.js` | A) hookAuth/hookAuthFor пускают same-origin UI (свой Origin) после верификации хука; чужой Origin / без Origi… | PASS |
| `hook-token-087.test.js` | 1) до первого верного токена запросы игры без заголовка разрешены (старые хуки 0.85, NW.js-страница); 2) верн… | PASS |
| `inspector-security-087.test.js` | опрашивает GET /api/game/ | PASS |
| `security.test.js` | тесты защиты API от чужих страниц. - Origin/Host-гвард: чужой Origin -> 403 на /api/config и т.п.; свой Origi… | PASS |
| `security-090.test.js` | 1) rateLimit: token-bucket, burst, восстановление по виртуальному времени, retryAfter (сек), лимиты scope по… | PASS |
| `security-mod-087.test.js` | 1) cheathist: round-trip export→import снимков (map и array форматы), лимит строки 4000 (отбрасывание, не обр… | PASS |

### UI tests (16)

| Набор | Цель | Результат |
|---|---|---|
| `finish.test.js` | Тесты доделок: правка записи игры (шрифт/локаль), поиск обложек (Steam-прокси), загрузка BGM, скачивание из Ф… | PASS |
| `fixes-088.test.js` | Регрессии: LLM-рассуждения, длинные строки Google, автоперевод, настройки. | PASS |
| `fixes-089.test.js` | правки по статическому аудиту UI, API-смоуку и живым прогонам. | PASS |
| `hotkeys.test.js` | Статическая проверка (горячие клавиши UI): по образцу theme.test.js — grep по public/app.js и public/index.ht… | PASS |
| `i18n.test.js` | i18n интерфейса — базовый английский + ru/ja/zh/hi. Проверяем: список языков, выбор языка в шапке, порядок ск… | PASS |
| `i18n-cmd-089.test.js` | шаблонный перевод описаний команд (I18N.cmd), фактический порт моста для хуков, RTP для RGSS (VX Ace), фильтр… | PASS |
| `inspector-mcenter-087.test.js` | статические проверки. Без браузера и сети: фильтр по типу значения, пакетное редактирование, переход в инспек… | PASS |
| `inspector-ui-087.test.js` | статические проверки UI-модуля. Без браузера и без сети: проверяем файлы, контракт window.OTInspector, маршру… | PASS |
| `qa2-089.test.js` | селекты игр после обновления библиотеки, иконки/мигание инспектора, экстракция плагинов MV/MZ, drawTextEx-хук. | PASS |
| `qa3-089.test.js` | массовый перевод имён игры, редактируемые условия, запуск конкретной страницы события, выбор карты/события в… | PASS |
| `theme.test.js` | Статическая проверка (фоны/скины/темы): без юнит-тестов — grep по файлам. Утверждаем, что CSS-переменные темы… | PASS |
| `themes.test.js` | Тесты (6g): галерея пользовательских тем + ИИ-дизайнер скинов. - server/themes.js: CRUD data/themes/*.json, в… | PASS |
| `trsui.test.js` | статическая проверка UI-кнопок документов перевода. Проверяем, что public/app.js дёргает /api/trs/import и /a… | PASS |
| `ui-app-090.test.js` | UI-фиксы public/app.js (F-01..F-18) + i18n-ключи приложения. Статические проверки + vm-прогон чистых helper'о… | PASS |
| `ui-finish.test.js` | Статические тесты доделок UI/хуков: модалка игры, вид «карточки», скриншот отчёта, загрузка BGM, скачивание и… | PASS |
| `ui-polish.test.js` | статическая проверка «приятного интерфейса». Grep по public/: инлайн-SVG иконки вкладок, toast-функция вместо… | PASS |

### Hook tests (14)

| Набор | Цель | Результат |
|---|---|---|
| `async-hooks-090.test.js` | асинхронный перевод в хуках (без блокировки игрового потока), токен/nonce/версия 0.90 на всех запросах к мост… | PASS |
| `hooks-update-090.test.js` | безопасные бэкапы хуков, ротация при обновлении игры, манифест ot_hook_manifest.json, безопасный uninstall/re… | PASS |
| `inspector-renpy-087.test.js` | переменная store адресуется ИМЕНЕМ (не числом). Маршрут /api/inspector/entity/relations раньше пропускал толь… | PASS |
| `krkr-xp3.test.js` | Krkr/KAG3: .ks из ЛЮБОГО xp3-архива игры (data.xp3 / scenario.xp3 / patch.xp3 / …) — сбор, дедуп (patch перек… | PASS |
| `launch-hooks.test.js` | Запуск renpy-игры: хук ставится в game/, документ перевода импортируется. | PASS |
| `locale.test.js` | эмуляция локали: проверка швов в файлах хуков и env-логики. (1) хук-файлы содержат шов (флаг OT_FORCE_LOCALE… | PASS |
| `mv-hook.test.js` | Инъектор MV/MZ-хука: файл скопирован, index.html пропатчен, бэкап есть. | PASS |
| `mv-message-refresh.test.js` | Регрессия: приход перевода не должен перезапускать/опустошать окно сообщения (MV/MZ). Раньше в scheduleTransl… | PASS |
| `nw-hook.test.js` | Инъектор NW.js-хука: detection (package.json + index.html, не MV/MZ, не renpy), копирование hook-файла и тег… | PASS |
| `perf-hooks-087.test.js` | тайм-ауты, один воркер | PASS |
| `unity.test.js` | Тесты Unity Mono-хука: детект по фикстурам каталогов + установка заготовки (doorstop_config.ini + BepInEx/plu… | PASS |
| `unity-bepinex.test.js` | Тесты живого Unity-хука: структура копирования BepInEx-дерева installUnityHook на фикстурах + целостность реп… | PASS |
| `unity-il2cpp.test.js` | Тесты Unity IL2CPP-хука: детект по фикстурам каталогов (modern/legacy-раскладки, PE machine, зашифрованные ме… | PASS |
| `unity-il2cpp-live.test.js` | Тесты живого Unity IL2CPP-хука: структура копирования vendored-рантайма MelonLoader (дерево + прокси + мод),… | PASS |

## 5. Live game tests (B, 0.90, задокументированы; в ходе аудита не перезапускались)

Стенд: `node server/index.js --port=38090 --no-browser`, копии игр (оригиналы не
изменялись), движок перевода — локальный mock OpenAI (`/v1/chat/completions`,
ответ `[RU] …`).

| Движок | Что проверено | Результат | Источник |
|---|---|---|---|
| RPG Maker MV | launch → hook 0.90 verified; автоперевод 1723/1723, trs 1724; cheat/state 200 переменных; snapshot → var.set (confirm) → restore 626 команд (verify ok, pre-restore); inspector caps/actor (19 параметров, breakdown, 12 traits), skill/state/item/map; graph actor 82/81, map 3/2; why-map/why; mv/eval new game; run-event; skill.learn/state.add/actor.set с перечитыванием | PASS | `docs/REPORT-090.md` §5, `docs/TEST-REPORT-090.md` (0.90) |
| RPG Maker MZ | launch; hook 0.90 verified; cheat/live engine mz; cheat/state 200 переменных; inspector caps mz | PASS | там же |
| RPG Maker VX Ace (mkxp-z) | launch; hook 0.90 verified; cheat/live engine rgss; cheat/state 80 переменных; inspector caps rgss | PASS | там же |
| Ren'Py | launch; hook 0.90 verified; /api/renpy/vars online, 27 переменных; inspector caps renpy | PASS | там же |
| NW.js | launch; hook 0.90 verified (hello); inspector caps nw = честный отказ | PASS | там же |

Оговорки:
- В 0.90 вживую **не проверялись**: XP, VX (нет подходящих копий), Unity Mono/IL2CPP
  (DLL пересобраны, только статические тесты), Godot, Wolf RPG, KiriKiri, Unreal.
- `var.json` в живом MV-прогоне 0.90 не выполнялся (только `var.set`); перевод/снимки/
  инспектор MZ и перевод/снимки/инспектор VX Ace в 0.90 вживую не перепроверялись.
- Результаты живых прогонов 0.89 (MV/MZ/VX Ace/Ren'Py/NW.js — 98 наборов и живые
  проверки) не считаются проверками 0.90.

## 6. Manual tests и проверка релизного пакета (C)

- Запуск UI 0.90 в ходе аудита документации: сервер `node server/index.js --port=38097
  --no-browser`, вкладка Library открывается, отображаются Library / Translation / Tools /
  Settings / Overview и форма добавления игры; интерфейс соответствует скриншоту
  `docs/screenshots/library.png` по структуре (временный `data/` удалён).
- Релизный пакет 0.90 (собран при выпуске; в ходе аудита документации не пересобирался):
  `OpenTranslator-0.90.zip`, 1485 файлов, sha256 `eee5a579dda7bc8d386d62190de0fd8d63ab0e574fd04acad630b505ee2894c9`;
  `tools/check-release.js <zip> --ver=0.90` — «ИТОГ: пакет полный»; тесты из распакованного
  пакета — 108 passed (0.90); asset digest на GitHub совпадает с sha256; `.sha256`
  совпадает. В ходе аудита документации проверено только соответствие опубликованного
  asset его digest (повторная сборка не выполнялась, релиз не изменялся).
- Скан пакета на личные данные/имена игр (0.90): совпадений нет, 7 ложных срабатываний
  (английский текст в сторонних доках MelonLoader и stdlib Ruby).
- Проверка ссылок и Markdown: см. отчёт аудита документации `docs/audit/090-docs-audit.md`.

## 7. Not tested / не покрыто

- Живые прогоны XP, VX, Wolf RPG, KiriKiri — нет подходящих копий игр (BLOCKED в TODO-090).
- Живые прогоны Unity Mono/IL2CPP, Godot, Unreal в 0.90 не выполнялись.
- Хуки RGSS (Ruby) и Ren'Py (Python) не исполняются тестами в среде Node — только
  статический контроль и живые прогоны 0.90 (частично).
- Нагрузочные/стресс-тесты: поток 429, переполнение кэша nonce, большое число планов,
  медленный движок перевода, обрыв сети — не воспроизводились в 0.90.
- Визуальная регрессия и скриншоты MCenter/графа/ФМ/диагностики — отсутствуют.
- Редактор событий (добавление/правка/удаление команд и страниц) не реализован и не тестируется.

## 8. Изменения тестового набора в 0.90

- Добавлено 10 наборов `tests/*-090.test.js`.
- Осознанно обновлены: `perf-hooks-087` (sync XHR → async-очередь), `cheathist`,
  `restore-086`, `security-mod-087` (объектные переменные), `fm`, `misc-086` (защита `.otbak`),
  payload'ы 17 файлов (`confirm:true`), `inspector-matrix-087`/`inspector-security-087`/
  `audit-fixes2-087` (MV-фикстуры с `index.html`), `qa2-089`/`i18n-cmd-089`/`ui-app-090`
  (нормализация CRLF, тест-фиксы после падения CI на Windows-раннере).
- После релиза исправлены CRLF-чувствительные проверки и `.gitattributes` (`* text=auto
  eol=lf`); CI на Node 20/22 зелёный (коммит `5636e0f`).

## 9. Недостатки тестового покрытия (из аудита 0.90)

- Большинство наборов (75 из 108 по оценке `docs/audit/090-tests-docs.md`) читают исходники
  регулярками — рефакторинг строк может ломать тесты без изменения поведения.
- Нет браузерных E2E-тестов UI (статический анализ и VM-хелперы); гонки и переключение
  игр в UI не покрыты.
- Нет исполняемых тестов хуков на Ruby/Python/C#; C#-хуки только компилируются.
- Нет тестов на нагрузку/тайм-ауты сервера и на устаревшие планы вне HTTP-сценария.

