# OpenTranslator 0.90 — отчёт о релизе

Дата: 01.01.2027. База: локальный релиз 0.89 (`OpenTranslator-0.89.zip`). Итоговый релиз 0.90 опубликован в ветке `main` (тег `v0.90`, коммит `5636e0f`).
Цель 0.90 — надёжность, безопасность, устранение блокировок перевода, развитие MCenter/inspector,
интерактивный граф зависимостей, «Почему недоступно?», JSON-переменные, защита файлов и архивов.

## 1. Что обнаружено в 0.89

Полный аудит: `docs/AUDIT-090.md`, отчёты `docs/audit/090-security.md`, `090-translation.md`,
`090-inspector.md`, `090-engines.md`, `090-ui.md`, `090-fm.md`, `090-tests-docs.md`.
Кратко: 98 наборов тестов, 1448 файлов в релизном zip, 258 отслеживаемых файлов совпали с zip.
Ключевые проблемы 0.89: отсутствие серверного confirm и автоснимка для legacy-путей читов;
восстановление повреждённого `.otbak`; отсутствие rate limit / replay / строгого токена;
синхронные вызовы перевода в RGSS/Ren'Py/Unity и sync XHR в MV drawText; отсутствие графа,
«Почему недоступно?», JSON-редактора переменных, визуального редактора событий; устаревание
индекса MV; потери при обновлении игры в Unity/RGSS-бэкапах; дыры архивов (шифрованный XP3,
RPA-3.2, zip-бомбы); UI-ререндер MCenter каждые 1.5 с; 2 i18n-ключа отсутствовали.

## 2. Что изменено в 0.90

### 2.1 Безопасность (P0)
- `server/security.js`: token-bucket rate limit (по scope/key), кэш nonce + окно времени
  (replay), planId (HMAC-SHA256, TTL 60 с, одноразовый), кольцевой журнал событий + файл
  `data/logs/events.jsonl` (ротация).
- HTTP-интеграция (`server/index.js`): 429 + `Retry-After`; строгий режим для хуков 0.90
  (`X-OT-Hook` + `X-OT-Nonce` + `X-OT-Ts`); устаревшие хуки (версия < 0.90/нет версии) —
  режим совместимости с диагностикой в `/api/security/status`; `hookAuth` constant-time;
  `/api/overlay/toggle` больше не открыт без токена; `X-OT-Ts`/`X-OT-Nonce` в CORS.
- Обязательный `confirm:true` (иначе 400 `confirm_required` + план) для:
  `/api/cheat/snapshot/restore`, `/api/cheat/presets/apply`, `/api/cheat/presets/import`,
  `/api/cheats/apply`, `/api/cheats/clear`, `/api/cheat/act` (мутирующие действия),
  `/api/mv/eval`, `/api/renpy/vars/set`, `/api/fm/write|rename|mkdir|delete|copy|restore-backup|restore-trash|restore-batch`,
  `/api/collections/apply`, `/api/glossary/import`, `/api/trs/import`, `/api/hooks/remove`.
- Автоснимок «до» (`source:'pre-restore', auto:1`) перед restore, `cheats/apply`,
  `presets/apply`, массовыми действиями `map.toggleAll*`; id снимка в ответе.
- `planId` для restore/presets: dryRun выдаёт токен, confirm сверяет hash плана;
  повтор/чужой план → 409 `stale_plan` без изменений. Инспектор: planId + сверка `from`
  по свежему снимку (`server/gameinspector/index.js`), отказ `no_live_state` без живого
  снимка.
- `refreshInstalledHooks`: `writeHookConfig` всегда с `gameExe` (сохраняет `hookToken` и
  версию 0.90).
- Новые маршруты диагностики: `GET /api/security/status`, `/api/security/events`,
  `GET /api/hooks/status`, `POST /api/hooks/remove`, `GET /api/engine/detect`.

### 2.2 Асинхронный перевод (P0)
- MV/MZ (`hooks/mv/ot_hook.js`): убран sync XHR из `Bitmap.drawText`/`Window_Base.drawTextEx`;
  `syncTranslate` = кэш + негативный TTL 3 с; единая очередь `trEnqueue/trPump` (дедуп, пул 4,
  fetch + AbortController 12 с), подмена текста и refresh окон по приходу; `commandTick`,
  `mapperLoad`, `hello`, `bridgePostAsync` — async fetch с busy-guard; overlay — поколения.
- RGSS (`hooks/rgss/ot_hook.rb`): `translate` только кэш + FAIL_UNTIL; очередь под Mutex,
  1 воркер-поток, dedupe INFLIGHT, `Net::HTTP` open 1/read 2; применение перевода в
  `update`/`refresh`; `draw_item` — только кэш; Ruby 1.8-совместимо.
- Ren'Py (`hooks/renpy/ot_hook.rpy`): `ot_translate` только кэш/fail_until; daemon-воркер
  (очередь, dedupe, timeout 2 с, негативный TTL 4 с); `config.replace_text` + `restart_interaction`
  из periodic callbacks; Py2.7-совместимо.
- NW.js: пул ≤4, кэп кэша 5000, тайм-аут 15 с, негативный TTL, асинхронный автозапуск моста.
- Unity Mono/IL2CPP: сеттер текста — только кэш + очередь; 1 фоновый поток + Monitor;
  применение в Tick/OnUpdate; TTL 5 с; чтение `bridge`/`hookToken` из `ot_hook_config.json`;
  заголовки `X-OT-Hook`/`X-OT-Ts`/`X-OT-Nonce`; `SweepTexts` без HTTP (лимит 500).
- Все хуки: версия `0.90` в hello, `X-OT-Ts`/`X-OT-Nonce` во всех запросах к мосту.
- Unity-хуки пересобраны (`tools/build-unity-hook.js`, `tools/build-il2cpp-hook.js`), версия
  сборки 0.90.

### 2.3 MCenter / инспектор (P1)
- Граф зависимостей: `GET /api/inspector/graph` (BFS, visited, depth 0..4, direction
  out/in/both, kinds/types/certainty/q, лимиты 400/600, truncated, reason/vias) +
  `public/graph.js` (`window.OTGraph`: SVG, pan/zoom, поиск, фильтры, выделение связанных,
  клик → карточка, обратный поиск, разворачивание узла, индикация обрезки).
- «Почему недоступно?»: `GET /api/inspector/why`, `/why-map` (вердикты available/blocked/
  unknown, активная/неактивные страницы, условия, блокеры, unknown для скриптов) + UI-панель
  и «Подготовить план активации» (planId, последствия, confirm, перепроверка, откат снимком).
- JSON-переменные: `server/varjson.js` (валидация/лимиты 64 КБ, глубина 16, ключи 2000,
  массив 5000, строки 4000, запрет prototype, конечные числа, итеративный обход),
  act `var.json` в `cheatmv` (MV/MZ), сохранение/восстановление объектов в `cheathist`,
  маршруты `GET /api/inspector/var-json`, `POST .../preview|apply|rollback`, UI-редактор.
- Модель сущности: `originalData`, `source.fields`/`origins`/`dataClasses`, история для
  skill/state/class/map/common_event (для map/class/common_event сопоставление требует
  доработки), клиентская пагинация «Показать ещё» в MCenter, показ `truncated`;
  серверный `offset` для списка инспектора не реализован.
- Персонаж: разложение параметров `breakdown` (base/equip/state/buff/other/final, `calculated`),
  `children.traits` (актёр+класс+экипировка), `children.immunities`, TP в UI, слоты экипировки
  по `slotType`, `usable:false`, условия изучения; RGSS-связи персонаж→навык по именам
  (assumed/exact), `pageUncertain`, common_event conditions; инвалидация `mvdata.index()` по
  mtime/size карт.
- UI: TP/traits/иммунитеты/исходные данные, история по типам, reasonText, AbortController +
  тайм-аут 20 с, отмена серий запросов, очистка focusout, кэш стабильной части снимка.

### 2.4 Файловый менеджер, бэкапы, форматы (P0/P1)
- `server/fm.js`: sidecar `.otbak.otmeta.json` (size/sha256/mtime), безопасное восстановление
  (сверка, tmp+rename, контрольное чтение), `.otbak` первого оригинала неприкосновенен
  (ротация `.otbak.<ts>`), запрет операций над `.otbak`/`.trash`, `restoreTrash` при битой
  метке → `corrupt`, зарезервированные имена Windows, `backups()` с sha256/stale,
  `hash/verify/compare/journal/restoreBatch`, `archiveList` с offset/limit/q,
  `archiveSearch`, `archiveDiag`, `archiveVerify`.
- `server/fmjournal.js`: append-only JSONL `data/fm-journal/` (ротация 2000 строк), журнал
  операций ФМ, маршрут `GET /api/fm/journal`.
- Архивы: `xp3.js` — типизированные ошибки, encrypted (запись/индекс), `maxOutputLength`,
  проверки границ, adler32; `rpa.js` — RPA-3.0/3.1/3.2/2.0, lazy fd, границы, pickle-limits,
  `.rpa` в ФМ; `ue.js` — коды ошибок, проверки размеров, `verifyIndex` (SHA1 IndexHash/FDI/
  записей), v2-ограничение uepakwrite задокументировано.
- `server/launch.js`: sidecar и ротация бэкапов хуков, манифест `ot_hook_manifest.json`,
  `removeHooks(gameExe, otDir, {dryRun})`, `uninstallTool` восстанавливает только «наш» файл
  (иначе skipped) с проверкой sha256 после восстановления, `installAllHooks` возвращает
  `{installed, skipped, errors[]}` и включает UE4SS/Godot-seam, RGSS `Game.exe.otorig`
  обновляется при смене exe, Unity больше не удаляет обновлённый оригинал.
- Единый детектор движков `server/engine.js` (MV → MZ → VX Ace → XP → VX → Unity Mono →
  IL2CPP → Ren'Py → NW.js → Godot/Wolf/KiriKiri/Unreal), используется в `cheatEngineOf` и
  `batch.js`; маршрут `/api/engine/detect`.

### 2.5 UI / i18n / производительность
- MCenter: сравнение стабильной части снимка (без playtime/координат), точечное обновление
  volatile-полей, сохранение scrollTop и фокуса ввода; поиск по выбранной карте; типы
  переменных `json/bool` (объекты не затираются числом); фиксация exe/snap в пакетных
  операциях; seq-guard событий; сброс состояния при смене игры; курсор поиска локализации;
  кэш сканера; пагинация «Показать ещё»; aria/клавиатура подвкладок; confirm:true во всех
  опасных запросах UI.
- i18n: +144 ключа (en/ja/zh/hi, паритет проверен), исправлены 2 ключа и конкатенации.
- Инспектор 0.90: 135 строк инспектора влито в `public/i18n.js`; всего +144 новых ключа
  на язык (1590 ключей на en/ja/zh/hi), `graph.js` подключён в `index.html`.

## 3. Модули

Новые: `server/security.js`, `server/varjson.js`, `server/engine.js`, `server/fmjournal.js`,
`server/gameinspector/graph.js`, `server/gameinspector/why.js`, `public/graph.js`
+ 10 новых наборов тестов (`tests/*-090.test.js`).
Переработаны: `server/index.js`, `server/fm.js`, `server/xp3.js`, `server/rpa.js`,
`server/ue.js`, `server/uepakwrite.js`, `server/launch.js`, `server/cheatmv.js`,
`server/cheathist.js`, `server/batch.js`, `server/gameinspector/{index,entity,mvdata}.js`,
`server/gameinspector/adapters/{mv,rgss}.js`, `public/app.js`, `public/inspector.js`,
`public/inspector.css`, `public/style.css`, `public/index.html`, `public/i18n.js`,
`hooks/mv/ot_hook.js`, `hooks/rgss/ot_hook.rb`, `hooks/renpy/ot_hook.rpy`, `hooks/nw/ot_hook.js`,
`hooks/unity/OtHookCore.cs`, `hooks/unity/Plugin.cs`, `hooks/unity/il2cpp/OtHook.cs`,
`tools/remove-from-game.js`, `docs/ARCHITECTURE.md`.

## 4. Тесты

Полный прогон: см. `docs/TEST-REPORT-090.md`. Итог: **108 наборов, 108 passed, 0 failed**
(98 базовых + 10 новых). Новые наборы: `security-090`, `server-090` (HTTP: confirm,
planId/stale, строгий токен/replay, rate limit 429, var-json, новые маршруты),
`async-hooks-090`, `inspector-graph-why-090`, `inspector-mcenter2-090`, `varjson-090`,
`fm-protect-090`, `hooks-update-090`, `ui-app-090`, `engine-detect-090`.
Обновлены осознанно: `perf-hooks-087` (sync XHR → async), `cheathist/restore-086/
security-mod-087` (объектные значения), `fm`/`misc-086` (защита `.otbak`, журнал),
тестовые payloads опасных маршрутов (confirm:true).
CI (`.github/workflows/ci.yml`, Windows, Node 20 и 22) — зелёный после исправления
CRLF-чувствительных проверок и `.gitattributes` (коммит `5636e0f`); тесты из
распакованного релизного архива — 108 passed.

## 5. Живые проверки (01.01.2027, копии игр; оригиналы не менялись)

Сервер: `node server/index.js --port=38090 --no-browser`, движок перевода — локальный
mock OpenAI-совместимый (переводы `[RU] …`), чтобы не зависеть от сети.

| Движок | Копия | Что проверено | Результат |
|---|---|---|---|
| RPG Maker MV | qa-копия MV-игры | launch → hook 0.90 verified, strict auth; автоперевод 1723/1723 (trs 1724); `cheat/state` 200 переменных; snapshot → var.set (confirm) → restore (626 команд, verify ok, pre-snapshot); inspector caps/entity actor (19 параметров, breakdown, 12 traits), skill/state/item/map (originalData); graph actor (82 узла/81 ребро), map; why-map/why; `mv/eval` new game; run-event ok; skill.learn/state.add/actor.set с перечитыванием | PASS |
| RPG Maker MZ | qa-копия MZ-игры | launch → hook 0.90 verified; engine mz; state ok (200 переменных); inspector caps mz canInspect | PASS |
| RPG Maker VX Ace (mkxp-z) | qa-копия VX Ace | launch → hook 0.90 verified; engine rgss; state ok (80 переменных); inspector caps rgss | PASS |
| Ren'Py | qa-копия Ren'Py A | launch → hook 0.90 verified; `/api/renpy/vars` online, 27 переменных; inspector caps renpy | PASS |
| NW.js | qa-копия NW.js | launch → hook 0.90 verified (hello); inspector caps nw = честный отказ | PASS |

В живом прогоне MV `var.json` не выполнялся (только `var.set`). MZ и VX Ace в 0.90
проверены ограниченно (запуск, хук, состояние, caps); перевод/снимки/инспектор для них
не перепроверялись вживую — см. `docs/COMPATIBILITY-090.md`.

Не проверялись живьём в 0.90: XP/VX (нет подходящих копий), Unity Mono/IL2CPP (исходники
и DLL пересобраны, статические тесты; живой прогон не выполнялся), Godot/Wolf/KiriKiri/
Unreal (экспериментальные, без изменений живых проверок).

## 6. Ограничения 0.90

- JSON-редактор переменных — MV/MZ (применение `var.json`); в RGSS `GET`/`preview`
  отвечают, но `/apply` возвращает `unsupported`; `op:'patch'` — неглубокий merge
  верхнего уровня.
- Визуальный редактор событий: есть безопасный предпросмотр, условия, план активации,
  запуск страницы с подтверждением/историей; редактирование произвольных команд события
  (добавление/правка/удаление) не реализовано — перенесено в 0.91.
- RGSS-снимки не включают self-switch (как и в 0.89); XP/VX — без живых прогонов.
- Unity-адаптеров инспектора/снимков по-прежнему нет (честный отказ).
- Локализация: словарь имён использует существующий `varloc` (движок/язык/дата в
  `getMap`), расширенного отдельного хранилища метаданных и колонок в UI нет — частично.
- Публикация выполнена: релиз **v0.90** от 01.01.2027 (тег `v0.90`, коммит `5636e0f`),
  архив `OpenTranslator-0.90.zip` (1485 файлов, sha256
  `eee5a579dda7bc8d386d62190de0fd8d63ab0e574fd04acad630b505ee2894c9`), CI GitHub Actions
  (Node 20/22) зелёный; ветка `dev-090` после публикации удалена, работа идёт в `main`.
- Детальный перечень ограничений и задач — `docs/TODO-090.md`, `docs/SECURITY-REPORT-090.md`
  (включая: остаточные синхронные стартовые вызовы хуков, отсутствие серверного offset
  списка инспектора, FIFO-вытеснение nonce, синхронный журнал, лимит 64 МБ на бэкап).

## 7. Перенесено на 0.91 (`docs/TODO-090.md`)

- Полноценный визуальный редактор команд/страниц событий и симуляция маршрутов движения.
- RGSS self-switch в снимках/восстановлении; XP/VX живые прогоны; адаптеры Unity.
- Глубокий `patch` JSON и сохранение объектов переменных в RGSS-снимках.
- Отдельное хранилище метаданных локализации сущностей + UI-колонки.
- Асинхронный `TrsCache` (worker/fs.promises), серверная очередь движка (приоритеты
  live>autotr>batch и отмена по AbortSignal) — частично (дедуп/лимиты есть, общий
  планировщик не выделен).
- `installAllHooks`/`engine.js` в `launch.js` — детектор используется в `cheatEngineOf` и
  `batch.js`; полный переход `fonts.js`/`launch.js` на единый детектор — частично.

## 8. Обновление 0.89 → 0.90

1. Заменить файлы приложения (архив распаковать поверх `OpenTranslator/`, сохранив `data/`).
2. При первом запуске хуки в папках игр обновятся автоматически (`refreshInstalledHooks`),
   `ot_hook_config.json` получит `version: "0.90"` и сохранит `hookToken`.
3. Старые снимки/пресеты/настройки совместимы: объектные значения переменных теперь
   сохраняются, старые снимки без объектов читаются как раньше.
4. Новые обязательные поля API: `confirm:true` для опасных операций (старые клиенты получат
   400 `confirm_required` с планом); `planId` опционален (без него — пересчёт + перепроверка).
5. Unity-хук: DLL пересобраны под 0.90; при первом запуске игры хуки обновляются,
   `0Harmony`/`MonoMod` бэкапы ротируются, оригиналы не теряются.
