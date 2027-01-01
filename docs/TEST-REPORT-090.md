# OpenTranslator 0.90 — протокол тестирования

Дата: 01.01.2027. Машина: Windows 11, Node.js **v24.19.0**. Раннер: `tests/run-all.js`
(каждый `tests/*.test.js` — отдельный процесс, тайм-аут 60 с).

## 1. Итоговый прогон

| Точка | Наборов | Результат |
|---|---|---|
| 0.89 (база, тег v0.89) | 98 | `98 passed, 0 failed` |
| 0.90 (после волны реализации и интеграции) | **108** | **`108 passed, 0 failed`** |

Команда: `node tests/run-all.js` в корне репозитория (ветка `dev-090`).

## 2. Новые наборы 0.90

| Набор | Что проверяет |
|---|---|
| `security-090.test.js` | rate limit (burst/восстановление/retryAfter), replay (повтор nonce, старый ts, чужой exe), planId (issue/consume/TTL/повтор/mismatch), журнал/статистика, noteHook legacy/verified |
| `server-090.test.js` | HTTP-интеграция: `confirm_required` для cheats/apply, presets/apply, mv/eval, renpy/vars/set, fm/write, cheat/act, var-json apply; dryRun planId; restore по planId и 409 `stale_plan` (повтор/чужой план); автоснимок pre-restore; строгий токен хука 0.90 (hello/commands 403 без токена/nonce, 200 с ними, replay 403); legacy-хук допущен и виден в `/api/security/status`; rate limit 429 + `Retry-After`; var-json preview/apply/rollback; проводка `/api/inspector/graph|why|why-map`, `/api/engine/detect`, `/api/fm/hash|verify|journal|restore-batch`, `/api/hooks/status` |
| `async-hooks-090.test.js` | хуки MV/RGSS/Ren'Py/NW/Unity: отсутствие sync XHR/HTTP в игровом потоке перевода, очередь/дедуп/TTL/AbortController/тайм-ауты, `X-OT-Ts`/`X-OT-Nonce`/`X-OT-Hook`, версия `0.90` в hello, чтение `bridge`/`hookToken` из конфига Unity; VM-поведение MV/NW (пул, дедуп, ошибка не кэшируется) |
| `inspector-graph-why-090.test.js` | 302 проверки: граф (BFS/visited, depth 0..4, direction out/in/both, фильтры kinds/types/certainty/q, лимиты 400/600, truncated, reason/vias), why/why-map (switch/variable/self-switch/item/actor, скрипт → unknown, вердикты, mapLive, пагинация), planId (dryRun→confirm, подмена состояния → stale_plan, повтор, чужая цель/exe, TTL, no_live_state, game_not_connected), расширенные relations |
| `inspector-mcenter2-090.test.js` | модель сущности: `originalData`, `source.fields`/`origins`/`dataClasses`, breakdown параметров (base/equip/state/buff/other/final, calculated), `children.traits`, `children.immunities`, TP, слоты экипировки, RGSS relations по именам (assumed/exact), `pageUncertain`, common_event conditions, инвалидация `mvdata.index()` по mtime/size карт |
| `varjson-090.test.js` | валидатор JSON (глубина/размер/ключи/массив/строки/конечные числа/прототипы/не-объект), normalize/serializeValue/diffJson, actCode `var.json` (включая инъекции/ошибки), снимок с объектами, restorePlan (`var.json` для объектов, `var.set` для примитивов), round-trip saveSnap→restorePlan→normalize |
| `fm-protect-090.test.js` | битый/пустой `.otbak`, sidecar, ротация `.otbak.<ts>`, запрет записи `.otbak`/`.trash`, битая метка корзины → corrupt, журнал, hash/verify/compare, restoreBatch, шифрованный XP3, zip-бомба/лимиты, RPA-3.2, битый UE-pak, archiveSearch/Diag/Verify |
| `hooks-update-090.test.js` | обновление игры (MV/NW/RGSS/Unity): ротация бэкапов, неприкосновенность нового оригинала, `uninstallTool`/`removeHooks` skipped для новых файлов, манифест `ot_hook_manifest.json`, сохранение `hookToken` в `ot_hook_config.json`, dryRun |
| `ui-app-090.test.js` | статика F-01..F-18: стабильная часть снимка/volatile-поля, поиск по выбранной карте, типы переменных json/bool, пагинация, seq/abort-гарды, confirm:true, aria/клавиатура; VM-проверки `ccSnapStable`/`ccVarTypeName`/`ccPageSlice`; i18n-ключи |
| `engine-detect-090.test.js` | 43 фикстуры движков (MV/MZ www и плоская, VX Ace/XP/VX, Unity Mono/IL2CPP, Ren'Py, NW.js, Godot, Wolf, KiriKiri, UE), приоритет при конфликтах, битые пути, согласованность с `batch.detectEngine` |

## 3. Осознанно обновлённые существующие тесты

- `perf-hooks-087.test.js`: старые требования sync XHR/HTTP в переводе заменены на async
  очередь/воркер (0.90 — блокировка игрового потока устранена).
- `cheathist.test.js`, `restore-086.test.js`, `security-mod-087.test.js`: объектные
  значения переменных теперь сохраняются (var.json), обновлены ожидания.
- `fm.test.js`, `misc-086.test.js`: `.otbak` первого оригинала неприкосновенен (ротация),
  запись в `.otbak` запрещена, `restoreBackup` сохраняет бэкап по умолчанию, битая метка
  корзины → corrupt.
- `audit-fixes2-087`, `cheat-act-086`, `cheatpresets`, `cheatrgss`, `cheats`, `collections`,
  `glossary`, `mv-eval`, `release-085`, `renpy-vars`, `trs-doc`: в payload опасных
  маршрутов добавлен `confirm:true` (серверная проверка 0.90).
- `inspector-matrix-087`, `inspector-security-087`, `audit-fixes2-087`: в фикстуры MV
  добавлен `index.html` (единый детектор движков требует маркеры MV/MZ).

## 4. Живые проверки (01.01.2027)

Стенд: `node server/index.js --port=38090 --no-browser` (данные — временный `data/`,
удалён после прогона); копии игр из QA-каталога (оригиналы не изменялись); движок
перевода — локальный mock OpenAI (`/v1/chat/completions`, ответ `[RU] …`).

| Движок | Результаты |
|---|---|
| MV | `/api/launch` ok pid; hook 0.90 `verified:true, legacy:false`; автоперевод 1723/1723, trs 1724; `cheat/state` ok (200 переменных); snapshot → `var.set` (confirm) → `var1=123`; `restore` applied 626, `verify.ok:true`, `snapshot` pre-restore создан; inspector caps ok (mv, canInspect/canEdit true); actor: 19 параметров, breakdown да, 12 traits; skill/state/item/map — `originalData`; graph actor 82 узла/81 ребро; graph map 3/2; why-map total 2 available; why available; `mv/eval` confirm → `commandNewGame()` → mapId 1, 2 события; `run-event` confirm → ok; `skill.learn` (навыки 2→3), `state.add` (состояния 0→1), `actor.set exp=4242` — перечитаны из игры |
| MZ | launch ok; hook 0.90 verified; `/api/cheat/live` engine mz; `/api/cheat/state` ok (200 переменных); inspector caps mz, canInspect true |
| VX Ace (mkxp-z) | launch ok; hook 0.90 verified; cheat/live engine rgss; `/api/cheat/state` ok (80 переменных); inspector caps rgss canInspect true |
| Ren'Py | launch ok; hook 0.90 verified; `/api/renpy/vars` online:true, 27 переменных; inspector caps renpy canInspect true |
| NW.js | launch ok; hook 0.90 verified (hello); inspector caps nw canInspect:false (честный отказ) |

Не запускались живьём: XP, VX (нет подходящих копий), Unity Mono/IL2CPP (DLL пересобраны,
проверка — статические тесты; живой прогон в 0.90 не выполнялся), Godot, Wolf, KiriKiri,
Unreal (экспериментальные; живые проверки 0.90 не проводились).

## 5. Проверка релизного пакета

- Собран `OpenTranslator-0.90.zip` (+ `.sha256`, LF); `node tools/check-release.js <zip> --ver=0.90` — «ИТОГ: пакет полный» (1485 файлов).
- `sha256sum -c OpenTranslator-0.90.zip.sha256` — OK.
- Тесты из распакованного пакета (чистая копия без `data/`): **108 passed, 0 failed**
  (Node v24.19.0).
- Скан содержимого zip на личные пути/имена игр — совпадений нет (7 ложных срабатываний — английский текст в сторонних доках MelonLoader и stdlib Ruby).

## 6. Что не покрыто автоматическими тестами

- Реальное поведение async-хуков в живых играх под нагрузкой (медленный движок, обрыв сети):
  проверено статически/VM и косвенно живым запуском (автоперевод, отсутствие зависаний).
- RGSS/Ren'Py-хуки: исполняемых юнит-тестов на Ruby/Python в окружении нет (статический
  контроль + живой запуск VX Ace/Ren'Py).
- Unity-хуки: компиляция DLL проверена сборкой; живой игры — нет.
- Визуальный редактор событий (редактирование команд) — не реализован (см. TODO-090).
