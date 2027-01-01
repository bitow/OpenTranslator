# Аудит ядра и безопасности OpenTranslator 0.87: читы, история/снимки, пресеты, локализация, инспектор

Дата: 01.01.2027. Ветка `dev-087` (база 0.86), документация на русском. Код не правился;
создан только этот отчёт и временные пробы вне репозитория.

## 0. Снимок и оговорки

- Файлы (sha1, строк): `server/index.js` `c4a01cc32a46` (4526, **движется — правит главный агент**),
  `server/cheathist.js` `7983b1d790bc` (410), `server/cheatpresets.js` `701d594ad311` (239),
  `server/varloc.js` `9294948f8f09` (655), `server/evalmv.js` `44b82677143a` (262),
  `server/fm.js` `b9e2626a3c38` (657), `tests/hook-token-087.test.js` `6739c91b3795`,
  `tests/security.test.js` `6c0fe3c6e72a`.
- Во время аудита в `server/index.js` уже появились маршруты `/api/inspector/*`
  (строки 3556–3700) и новые act-имена в `cheatArgError` (`skill.learn/skill.forget/state.add/state.remove/equip.set/actor.recover`,
  3290–3312), но `server/gameinspector/` ещё нет: `require` ловится (index.js:46) → маршруты отвечают 503.
  В `server/cheatmv.js`/`cheatrgss.js` этих act-имён пока нет (их `actStatus` вернёт `unsupported`).
- Номера строк `index.js` даны по снимку выше (после вставки инспектора часть строк сдвинулась
  на +90…+250); рядом с номерами — имена маршрутов/функций, они стабильны. Номера строк модулей
  `cheathist/cheatpresets/varloc/evalmv/fm` стабильны (в этих файлах изменений не было).
- `public/app.js`, `public/index.html` тоже изменены главным агентом (инспектор в UI) — вне зоны аудита.
- **Регрессия из-за параллельной правки:** `node tests/hook-token-087.test.js` падает на
  статической проверке 168: regex `/resolveFromLang, hookTokenFor \}/` больше не совпадает —
  `createApp` теперь возвращает `..., resolveFromLang, hookTokenFor, inspector }` (index.js:4262).
  Лечится либо regex `/hookTokenFor\s*[,}]/`, либо возвратом объекта; иначе CI 0.87 красный.
- Проверено запуском: `security.test.js`, `cheathist.test.js`, `cheatpresets.test.js`, `varloc.test.js`,
  `mv-eval.test.js` — проходят; `hook-token-087.test.js` — падает (см. выше). Точечные пробы —
  §2 и Приложение.

---

## 1. Инвентарь API и проверок

### 1.1 Маршруты читов / истории / пресетов / локализации / eval (index.js)

| Маршрут | Строки (снимок) | Защита/лимиты сейчас | Тесты |
|---|---|---|---|
| `GET /api/cheats/presets` | 3142 | только Origin-гвард (свой Origin или без Origin) | cheats.test.js |
| `POST /api/cheats/apply` | 3148–3170 | engine-проверка только для `preset`; для `commands:[...]` — **никаких лимитов**; `cheats.put` | cheats.test.js |
| `POST /api/cheats/clear`, `GET /api/cheats/active` | 3172–3184 | Origin-гвард | cheats.test.js |
| `GET/POST /api/cheat/presets` | 3186–3202 | `cleanPreset` (name≤80, desc≤300, category≤40, commands≤200×2000, engine∈mv/rgss/renpy); `gameExe` без лимита | cheatpresets.test.js |
| `POST /api/cheat/presets/{delete,copy,import}` | 3204–3231 | delete/copy только id; import → `importDoc` (enabled=0, source=import, ≤200 пресетов) | cheatpresets.test.js |
| `POST /api/cheat/presets/apply` | 3233–3261 | `dryRun` возвращает команды; проверка `enabled`, `compatEngine`, `boundToGame`; **confirm нет**; пишет файл читов | cheatpresets.test.js (dryRun/apply) |
| `GET /api/cheat/live` | 3263–3275 | Origin-гвард | cheatmv.test.js |
| `GET /api/cheat/state` | 3277–3285 | `liveSnapshotFor` (5 с ожидание, enqueue); Origin-гвард | cheat-act-086 / mv-eval |
| `POST /api/cheat/act` | 3325–3384 | `actStatus` (unsupported), `cheatArgError` (3287–3324): id>0 (список needId), gold.set≥0, item.set n≥0, map.tp x/y, skill/state/equip (+новые); live-проверка (`cheatLive`), история через `cheathist.add` | cheat-act-086.test.js, честные статусы |
| `GET /api/cheat/locks`, `POST /api/cheat/locks/save` | 3386–3404 | `LockStore.save` kind∈switches/variables/items/god; values — любой объект | cheatmv (LockStore) |
| `GET /api/cheat/history`, `POST /api/cheat/history/clear` | 3407–3417 | `cheathist.list/clear` (clear удаляет и снимки) | cheathist.test.js |
| `POST /api/cheat/snapshot`, `GET .../get`, `POST .../delete` | 3419–3443 | `liveSnapshotFor`→`extractState`→`saveSnap`; get/delete по exe+id | cheathist.test.js |
| `POST /api/cheat/snapshot/restore` | 3445–3497 | проверка движка снимка; `dryRun`; `RESTORE_HARD_LIMIT`; план исполняется сразу без confirm/снапшота; `async` → `restoreJobNew` | cheathist.test.js, restore-086 |
| `GET .../restore/status`, `POST .../cancel` | 3499–3515 | job id (случайный), exe не сверяется | — |
| `GET .../snapshot/export`, `POST .../snapshot/import` | 3517–3532 | `exportSnaps`/`importSnaps` (≤20, `sanitizeState`); **round-trip теряет данные** (F-05) | cheathist.test.js (частично) |
| `POST /api/cheat/snapshot/diff` | 3534–3555 | id/id2 или живой снимок | cheathist.test.js (юнит) |
| `/api/inspector/*` (новые) | 3556–3700 | не в `BRIDGE_OPEN_PATHS` → только свой Origin или без Origin; whitelist `type` для list/entity; `inspNum` (целое >0); confirm для activate/run-event; asset → `fm.resolveFile` + magic + nosniff ≤8 МБ | нет |
| `GET/POST /api/varloc*` | 3705–3797 | язык ∈ UI_LANGS; batch ≤800 имён; translate ≤8; import ≤5000 записей (`MAX_IMPORT_ENTRIES`), `imported_guard`, reject `__proto__` только в import | varloc.test.js |
| `GET /api/mv/presets`, `POST /api/mv/eval` | 3799–3811 | Origin-гвард (не bridge); `EvalMvQueue.enqueue`: code ≤200000, очередь ≤100/игра, TTL 60 с, ≤200 игр | mv-eval.test.js |
| `GET /api/game/commands` | 3813–3817 | **bridge**: `hookAuth` только если `gameExe` в query; `cheatLive.touch(exe)`; `poll` | mv-eval, hook-token-087 |
| `POST /api/game/commands/result` | 3819–3830 | `hookAuth(b.gameExe \|\| b.exe)` — **пустой exe → true** (F-01); `setResult` без проверки id∈sent (F-02) | mv-eval, hook-token-087 |
| `GET /api/mv/result` | 3832–3840 | не bridge; id без привязки к игре | mv-eval.test.js |
| `POST /api/game/translate`, `/api/hook/hello`, `/api/game/font` | 2597–2608, 2689–2692 | bridge; `hookAuth(b.exe \|\| b.gameExe)` — пустой exe → true (F-01) | security, hook-token |
| `POST /api/renpy/vars/snapshot`, `/api/renpy/commands/result` | 4051–4056, 4072–4078 | первое требует exe + hookAuth; второе — `hookAuth(b.gameExe \|\| b.exe)`, пустой exe → true (F-01) | hook-token, renpy-vars |

### 1.2 Проверки ядра (index.js)

| Проверка | Строки | Что делает | Пробел |
|---|---|---|---|
| `readBody(req,max,opts)` | 250–310 | буферы, JSON один раз, только объект; дефолт 4 МБ; `strict` → 413 | не-strict при >4 МБ: `req.destroy()` + `resolve({})` (271–281) — обрыв сокета вместо 413 |
| `sendJson` | 312–325 | ACAO: эхо своего Origin, иначе `*`; разрешает `X-OT-Hook` | нет `X-Content-Type-Options: nosniff` (у JSON не критично) |
| `BRIDGE_OPEN_PATHS` / `isBridgeOpenRequest` | 332–350 | список bridge-путей; `POST /api/mapper` закрыт | `/api/inspector/*` в список не входит — правильно |
| Host/Origin-гвард | 1250–1290 | Host только loopback; Origin свой (порт = `localPort`) либо пустой; чужой http(s) → 403; bridge-пути — для `chrome-extension://`/`null` | запрос **без Origin** (curl, `<img>`, локальный процесс) проходит везде; `Origin: null`/любое расширение — на bridge-пути |
| `hookAuth`/`hookVerified`/`hookTokenFor` | 381–410 | секрет `data/hook-secret` (32 байта hex), токен `sha256(secret+'\n'+normExe)[0:32]`; мягкая схема: нет заголовка → можно, пока игра не верифицирована; чужой заголовок → 403 | **`if (!e) return true`** (403: пустой exe → пропуск); сравнение не timing-safe; `hookVerified` in-memory (после рестарта снова мягко) |
| `waitEvalResult(id,ms)` | 536–551 | ждёт результат, `lost`/`timeout` | `rec.gameExe` не сверяется с ожидаемым exe |
| `liveSnapshotFor(exe)` | 553–568 | `mveval.enqueue(snapshotCode())` + 5 с; не-объект → ошибка | нет live-проверки до enqueue; нет per-exe rate-limit |
| `applyActPlan(exe,plan)` | 576–629 | пачки `RESTORE_CHUNK=80`, прогресс, отмена, `abortAfter=20`, ошибки ≤20 | нет блокировки «одно восстановление на игру»; план из снимка не валидируется по схеме act/args |
| `verifyRestoreState` | 633–646 | перечитывает снимок и делает diff | зависит от честности `commands/result` (F-01/F-02) |
| `restoreJobs`/`restoreJobNew` | 652–679 | ≤10 заданий, прогресс, verify, запись в историю | job не привязан к exe; нет авто-снимка «до восстановления» |

### 1.3 Модули

| Модуль | Что даёт | Ключевые строки |
|---|---|---|
| `cheathist.js` | история (≤500), снимки (≤20), `extractState` (полный, лимиты 4000/4000/2000 на вид), `stateDiff`, `restorePlan`/`restorePlanInfo` (потолок 20000, чанк 80), `sanitizeState`, экспорт/импорт | 37–51, 62–83, 89–135, 140–167, 175–234, 239–246, 284–309, 340–353, 370–401 |
| `cheatpresets.js` | пресеты (≤200): name 80/desc 300/category 40, commands ≤200×2000, engine∈3, `compatEngine`, import (`enabled:0`, `source:'import'`), copy, setEnabled, bindGame | 24–27, 35–41, 43–61, 63–89, 141–159, 179–198, 201–216, 219–236 |
| `varloc.js` | офлайн-словарь PHRASES/TOKENS (ru/en/ja/zh/hi), `dictLabel`, `isTranslatableName`, хранилище на игру/язык: `localize`, `putAuto`, `setUser`, `importDoc` (≤5000, reject `__proto__`, иерархия user>import>dict>auto) | 43–49, 56–274, 347–411, 450–474, 487–543, 546–589, 604–649 |
| `evalmv.js` | `EvalMvQueue`: code ≤200000, очередь ≤100/игра, TTL 60 с, ≤200 игр, poll ≤20, results ≤200, result ≤2 000 000 симв., error ≤2000, sent ≤500/120 с | 26–37, 68–103, 106–127, 130–147, 150–158 |
| `fm.js` | песочница ФМ: `normalizeRel` (.., абсолют, диск, `:`, NUL), `assertInside`, `safePath` (+realpath существующего предка), `rootFor` (игра из библиотеки / `allowCustomRoot`), `resolveFile` | 39–46, 57–104, 142–164, 169–178 |
| `tests/hook-token-087.test.js` | мягкая схема токена (8 сценариев + статика хуков) | 1–182 |
| `tests/security.test.js` | Origin/Host-гвард, обложки, BGM, темы, ReDoS, `no-store` | 1–165 |

---

## 2. Находки (проверены кодом и пробами)

Шкала: **High** — обходит заявленный контроль 0.87 / заметный DoS; **Medium** — нарушение ТЗ §14,
потеря данных, рост файлов; **Low** — гигиена/краевые случаи.

| ID | Сев. | Где | Суть | Проверка |
|---|---|---|---|---|
| F-01 | **High (P1)** | `index.js:402–410` (`hookAuth`), 2606, 2692, 3823, 4074 | `hookAuth('')` возвращает `true`. Все body-эндпоинты моста вызывают `hookAuth(b.gameExe \|\| b.exe, …)`, поэтому запрос **без gameExe в теле** проходит проверку токена даже после верификации игры. Прямой обход T-05. | Проба: после верификации `POST /api/game/commands/result {id}` без gameExe и без `X-OT-Hook` → **200** `{ok:true, stored:…}`; `POST /api/game/translate {text}` без exe/токена → **200**. `POST /api/renpy/commands/result {id:'nope'}` → 404 (значит hookAuth пустил). |
| F-02 | **High (P1)** | `evalmv.js:130–147` (`setResult`), 26–37; `index.js:3819–3830` | `setResult` не требует, чтобы `id` был в `sent`/очереди, не сверяет игру-отправителя и хранит до 200 результатов × 2 000 000 симв. (`maxResultLen` поднят в 0.87) без общего бюджета. Вместе с F-01 (или для неверифицированной игры) bridge-эндпоинт `POST /api/game/commands/result` даёт **неаутентифицированное заполнение памяти** (~до 400 млн симв. ≈ сотни МБ) и **подмену результата** любого eval-id (id предсказуем: `ev-<Date.now base36>-<seq>`). | Проба: `{id:'forged-1', ok:true, result:'A'.repeat(100000), gameExe:'C:\\NoSuch\\Game.exe'}` без токена → 200; `GET /api/mv/result?id=forged-1` вернул 100000 симв. Код: `clampResult` 2 МБ, `results` ≤200, `readBody` 4 МБ. |
| F-03 | Medium | `cheathist.js:89–135, 239–246, 375–401`; `index.js:3522–3532` | _Функциональная потеря данных:_ `exportSnaps` отдаёт `state` в формате **map** (`{id:val}` — результат `extractState`), а `importSnaps`→`sanitizeState`→`extractState` читает только **массивы** `[{id,v}]`. Экспорт→импорт молча теряет все переменные/переключатели/предметы/оружие/броню (остаются `engine` и `gold`), при `ok:true, imported:1`. Плюс `extractState` не ограничивает длину строкового значения: импорт 300 КБ строки проходит (файл 301 920 Б), а `restorePlan` кладёт её в код > `maxCodeLen` 200 000 → восстановление падает. | Проба round-trip: `expState.variables={1:5,2:'x'}, switches={1:1}, items={3:2}` → после импорта `variables:{}, switches:{}, items:{}`, `gold:100`. Проба импорта строки 300 000: `fileSize=301920`, план `jsonLen=300042`. |
| F-04 | Medium | `index.js:3445–3497` (restore), 3233–3261 (presets/apply), 3148–3170 (cheats/apply), 3325+ (act) | Нет серверного подтверждения опасных действий и авто-снимка перед массовой активацией (ТЗ §11/§14): restore исполняет план сразу (confirm не требуется), `presets/apply` пишет файл читов без confirm, `cheats/apply` — тоже; `map.toggleAllSelfSwitch/toggleAllConditions`/`god`/`lock.apply` — без confirm; `dryRun.needsConfirm` — только подсказка UI. Любой локальный процесс/свой-origin вызов выполняет массовое изменение без второго шага. | Код: `restore` — `if (b.dryRun === true) …` иначе сразу `applyActPlan`/`restoreJobNew`; `saveSnap` в restore не вызывается (grep `saveSnap` — только 3426 `/api/cheat/snapshot`). |
| F-05 | Medium | `index.js:3287–3324` (`cheatArgError`), `cheatmv.js:942–952, 994–1056, 1109–1132, 1865–1871`; `index.js:3148–3170` | Валидация аргументов неполная, часть значений молча искажается (ТЗ §14): `item.gain` без `n`/с `n:'abc'` проходит как **ok**, в коде `n=0`; `actor.set` `level`/`exp`/`classId` с `v:null`/`''` проходят и превращаются в уровень 1 / опыт 0 / класс 1 (`Number(null)===0`); `switch.set` с `v:'false'` даёт `!!A.v === true` (не `OT_B`); `var.set` принимает объект/массив и строку 50 КБ (код команды 51 170 симв.); `map.tp` `mapId:99999` не проверяется; нет верхних границ `gold.set`/`item.set`/`n` (1e308). `cheats/apply` принимает `commands` без ограничений: 100×10 КБ → файл читов 1 001 267 Б (у пресетов лимит 200×2000). | Пробы: все 8 действий вернули `status:'ok'`; коды команд подтверждают `var n = Math.floor(Number(A.n) || 0)`, `var v = !!A.v` (при `"false"`), `mapId:99999` в `A`; файл читов 1 МБ. |
| F-06 | Medium | `index.js:250–281` (readBody), 3221, 3522, 3783 | Для импортов/снимков/пресетов используется не-strict `readBody` (4 МБ): тело >4 МБ рвёт сокет (`req.destroy()` + `resolve({})`) вместо честного 413. Проба: 4.2 МБ на `/api/cheat/presets/import` → соединение оборвано (код 0 у клиента). | Проба probe087.js `12_oversize_default_readBody: {code:0}`. |
| F-07 | Medium | `varloc.js:568–589` (`setUser`), 546–564, 487–543 | Нет лимита длины `orig` и числа записей на язык/игру: `setUser(exe,'ru','N'×200000,'label')` принят, файл 200 205 Б; `localize` пополняет map без потолка (лимит только у `importDoc`). `orig='__proto__'` в `setUser`/`putAuto` не отвергается (в `importDoc` — отвергается, 619): присваивание `map['__proto__']=entry` меняет прототип объекта и запись **молча теряется** (`getMap` → `{}`). | Проба: fileSize 200205; `getMap` keys `[]`, own `__proto__` нет. |
| F-08 | Low-Med | `cheatpresets.js:77, 141–198, 201–216` | `gameExe` пресета без лимита (50 000 симв. приняты); верхняя граница файла пресетов = 200 × 200 × 2000 ≈ 80 МБ (в пределах 4 МБ на запрос, но копится); `copy()` превращает импортированный пресет в `enabled:1, source:'user'` — одно действие обходит «импорт выключен», если UI не покажет предупреждение; `upsert` позволяет включить `source:'import'` без confirm. | Проба: `upsert gameExe` длиной 50000 → сохранён 50000. Код 201–216 (`copy`), 79–84. |
| F-09 | Low | `index.js:3813–3817, 3263–3275` | `GET /api/game/commands?gameExe=X` без Origin/заголовка разрешён до верификации игры и делает `cheatLive.touch(X)` + `poll` (команды перемещаются в `sent`). Любой локальный процесс/расширение может: пометить произвольный exe «живым» (`/api/cheat/live` покажет его, `liveNow` в `/api/cheat/act` пройдёт), вычерпать очередь неверифицированной игры. `https`-сайт отсечён, но `Origin:null`/chrome-extension — нет. | Код 1269 (условие только при непустом `origin`), 3813–3817; mv-eval.test.js:179–189 показывает, что poll забирает команды. |
| F-10 | Low | `index.js:3499–3515` (`restore/status`, `cancel`), 3832–3840 (`mv/result`) | Задания восстановления и результаты eval не привязаны к exe: id задания/результата читаются/отменяются без проверки игры (только свой Origin/без Origin). `waitEvalResult` не сверяет `rec.gameExe`. | Код. |
| F-11 | Low | `index.js:3556–3700` (инспектор) | Маршруты инспектора уже есть, но: `relations` не проверяет `type` по `inspTypes` (только list/entity — 3585, 3593); в `check/activate/preset` проверяется лишь непустой `target.type` и `target.id>0` (модуль обязан сам); `conditionIds` — произвольные строки до 4 МБ (срез 50 шт.); `snapshot: b.snapshot !== false` (3641, 3657) — клиент может **отключить** обязательный снимок перед массовой активацией; `confirm:true` не связан с ранее показанным планом (нет confirm-token/хеша плана); `exe` не сверяется с библиотекой (только `cheatEngineOf`/`fm.rootFor`); `inspFail` (3572) отдаёт 200 на исключения. `server/gameinspector` отсутствует → сейчас 503. | Код 3556–3700; проба: чужой Origin `https://evil.example` на `/api/inspector/caps` → **403** (не bridge — верно), `chrome-extension://` на `/api/cheat/presets` → 403. |
| F-12 | Low | `index.js:3204–3231` (`presets/delete/copy`), 3407–3417, 3419–3443 | Нет привязки к игре у удаления/копирования пресета; `history/clear` удаляет и снимки (неочевидно); `restoreJobs` не ограничены per-exe; rate-limit на `/api/cheat/state` и `/api/cheat/act` нет (T-11). | Код. |

### 2.1 Что проверено и признано корректным

- **Песочница ФМ/ассетов** (`fm.js:57–104, 142–178`): `normalizeRel` отвергает `..`, абсолют, диск, `:`, NUL;
  `assertInside` через `path.relative`; `safePath` проверяет `realpathSync` ближайшего существующего предка
  (симлинк-выход за корень отсекается); `rootFor` требует игру из библиотеки, `customRoot` — только с
  `allowCustomRoot`/`OT_FM_ANY_ROOT=1`; `/api/inspector/asset` использует `fm.resolveFile`, расширение
  `png/jpg/jpeg/webp/gif`, `sniffMime` по magic, `nosniff`, ≤8 МБ — путь обхода не найден.
- **`varloc`**: язык только из `UI_LANGS` (0.87), `read()` выкидывает чужие языки, `importDoc` reject
  `__proto__`, лимит 5000, иерархия user>import>dict>auto, `localize` не отдаёт удалённый устаревший auto.
- **`cheatpresets`**: импорт всегда `enabled:0, source:'import'`; `apply` проверяет enabled/compat/bound;
  `dryRun` ничего не пишет; `cleanCommands` ограничивает 200×2000; битый JSON → пустой список.
- **`cheathist`**: атомарная запись tmp+rename; битый JSON → пустая история; дробные id снимка
  отбрасываются; `restorePlan` не режет план молча (0.86); `sanitizeState` режет объёмы (кроме строк, F-03).
- **`evalmv`**: `enqueue` проверяет exe/code/длину/переполнение (429), TTL 60 с, ≤200 игр, `sent` чистится;
  `poll` выбрасывает протухшее; `clampResult` режет результат.
- **Origin/Host**: Host только loopback; свой Origin = порт `localPort`; чужой http(s) → 403 на всё,
  включая bridge; `/api/inspector/*` в bridge не входит (проверено 403 для evil Origin).

---

## 3. Что нужно добавить в модули и какие проверки нужны инспектору

### 3.1 `/api/inspector/*` — проверки, которые надо закрепить (маршруты уже в index.js:3556–3700)

1. **Origin/токен.** Инспектор — **не bridge**: не добавлять в `BRIDGE_OPEN_PATHS`; тест: evil Origin → 403,
   `Origin: null`/`chrome-extension://` → 403; без Origin — можно (локальные клиенты/тесты).
   Для POST-мутаций (`check/activate/run-event/preset`) дополнительно требовать заголовок
   `X-OT-UI: 1` (или JSON Content-Type + Origin) — иначе простая cross-site форма/`<img>` не пройдёт;
   это же защитит от GET-мутаций (их быть не должно).
2. **Валидация.** `type` ∈ `inspTypes` во **всех** маршрутах (сейчас нет в `relations` и в `check/activate/preset`
   кроме непустоты); `id/mapId/eventId/page` — целые >0 и ≤ фактического размера данных игры (сверять с
   массивом `$data*`/`$dataMap.events.length`; `inspNum` сейчас пропускает 1e20);
   `conditionIds` — строки ≤64 симв. и ∈ выданному набору условий цели (не произвольные строки);
   `target.page` — ≤ числа страниц события; `q` — ≤120 симв.; `limit` ≤500 (есть).
3. **Принадлежность текущей игре.** Инспектор должен работать по кэшу последнего снимка/данных,
   помеченному `(normExe, engine, stateId)`; любой `entity/relations/check/activate/run-event` с
   `target.id`/`mapId`/`eventId`, которых нет в данных **этой** игры/сессии → `invalid_target`/404,
   не «пустой ответ». `stateId` меняется при каждом новом снимке/загрузке сейва; при смене игры/сейва
   старые `stateId` → `stale_state` (409). `exe` — только из библиотеки (`library.list().some(g=>g.exe===exe)`)
   либо из `cheatLive`; иначе 404 (сейчас `cheatEngineOf`/`fm.rootFor` проверяют по-разному).
4. **Предпросмотр не исполняет.** `GET /preview`, `POST /check`, `POST /activate` без `confirm:true`,
   `POST /run-event` без `confirm:true` не должны вызывать `mveval.enqueue`/`actCode`/`applyActPlan` —
   только читать кэш/статику. Тест: spy на `app.mveval.enqueue` (или очередь `app.mveval.pendingCount(exe)`)
   после preview/check/activatePlan/runEvent-dryRun = 0. `activatePlan` возвращает декларативный
   `plan:[{act,args,label,risk,from,to}]` без готового JS-кода.
5. **Подтверждение и confirm-token.** `activatePlan`/`run-event` (dryRun) выдаёт `confirmToken =
   HMAC(secret, exe+stateId+targetHash+planHash+exp)` (или хранит серверный одноразовый план в памяти,
   TTL 60 с); `activate/run-event` с `confirm:true` обязан прислать `confirmToken` (или `planHash`),
   сервер сверяет с последним preview для этого exe и выполняет **ровно** показанный план (иначе 409
   `plan_changed`). Так «подтверждение опасных действий» становится серверным, а не UI-ным.
6. **Снимок перед массовой активацией.** `snapshot` не должен отключаться клиентом: сервер сам вызывает
   `cheathist.saveSnap(exe, 'Перед инспектором: <target>', extractState(live))` при `plan.length > 0`
   (и всегда для `run-event`), возвращает `snapshotId`; `snapshot:false` из тела игнорировать или
   трактовать как «не показывать в UI», но снимок писать. Плюс жёсткий потолок плана (≤500 изменений
   на один activate, иначе 413/`too_large`).
7. **Лимиты.** `readBody(req, 256*1024, {strict:true})` для всех POST инспектора (413); paging list/relations
   (`limit` ≤500, `offset` или `cursor`), таймаут/кэш инспекторского снимка (один `liveSnapshotFor` на
   `stateId`, TTL 5–10 с), rate-limit per-exe (напр. 5 req/s на `/api/inspector/*`), ответ ≤ ~512 КБ
   (relations обрезать `truncated:true`).
8. **Ассеты.** Оставить `fm.resolveFile` + `sniffMime` + `nosniff`; добавить кэш-заголовок без `ACAO`,
   проверку `fs.realpathSync` после чтения (или читать через `fs.open`/`fstat` — TOCTOU), лимит 8 МБ
   по `fstat` до `readFileSync` (сейчас `statSync` → `readFileSync`).
9. **Ошибки.** `inspFail` должен различать `invalid_input` (400), `not_found` (404), `stale_state` (409),
   `too_large` (413), `unsupported` (200/503), а не всегда `200 ok:false`.
10. **Аудит.** Каждое `activate`/`run-event` с confirm — запись в `cheathist` (act `inspector.activate`/
    `inspector.runEvent`, args: target, planHash, applied/failed, snapshotId) и запись `source:'inspector'`
    в снимке.

### 3.2 `server/cheathist.js` (модуль — отдельная зона)

- **Починить round-trip импорта (F-03):** `sanitizeState(st)` должен принимать и `{id:val}`-map
  (формат `exportSnaps`/`saveSnap`), и `[{id,v}]`-массив (формат снимка игры). Сделать
  `normalizeStateInput()`: если `variables`/`switches` — объект, читать пары `Object.keys`; если массив —
  как сейчас. `importSnaps` использовать её; добавить round-trip тест (export→import→state равенство).
- **Лимиты значений:** `MAX_STATE_STR = 1024` (или 4000) на строку, обрезать с `truncated:1`;
  суммарный бюджет `MAX_STATE_BYTES ≈ 1.5 МБ` на снимок; `MAX_SNAPS=20` разбить: ≤15 пользовательских +
  ≤5 авто (или `auto:1` вытеснять первыми, чтобы авто-снимки инспектора/восстановления не вытесняли ручные).
- **Метаданные снимка:** `saveSnap(exe, name, state, opts)` с `{source:'user'|'pre-restore'|'inspector'|'import',
  auto:1, stateId, target, createdAt}`; `list()` отдаёт `source, auto, engine, truncated, full, v`;
  `v:2` с `hash = sha1(canonical(state))` для контроля целостности; `sanitizeState` сохраняет `v/hash`.
- **Предохранитель восстановления:** `restorePlanInfo` уже даёт `capped/batches`; добавить
  `restoreBudget(state)` (число изменений, предупреждение при >200) и `restoreWithPreSnap` — или
  оставить в index.js, а в модуле дать `preRestoreSnapName(snap)`.
- **История:** поле `source` (`user|act|restore|import|inspector`), `id` записи (для UI),
  `isMutatingAct` дополнить `inspector.*` (сейчас любое не-read-only = mutating — ок, но явный список лучше).
- **Экспорт:** `exportSnaps(exe, {version:2})` с явным `format:'map'`; `importSnaps` понимает v1/v2.

### 3.3 `server/cheatpresets.js` (модуль — отдельная зона)

- **Декларативные actions для инспектора (ТЗ §12):** добавить в пресет поле
  `actions: [{act:'state.add', args:{stateId:10, turns:3}}]` (массив ≤50) — это **не** JS-код, а
  штатные act-имена из `ACTS` движка; проверять при `cleanPreset`: `act` ∈ whitelist движка (передавать
  в store проверяльщик `opts.engineActs` или список из `cheatmv.ACTS`/`cheatrgss.ACTS`), args —
  примитивы (число/строка ≤200/бул), только whitelisted-ключи по act; `commands` остаётся для
  legacy/скриптовых пресетов с пометкой `kind:'script'`. В экспорт/импорт добавить `schema:2` и
  `actions`; импорт script-пресетов по-прежнему `enabled:0`, декларативные — тоже `enabled:0`
  (включение/применение — только с confirm на маршруте).
- **Лимиты:** `gameExe ≤ 260` (F-08), общий бюджет файла (`MAX_TOTAL_BYTES ≈ 4 МБ`, при превышении
  `upsert/import` → ошибка `too_large`), `copy()` сохраняет `source:'import'` (или требует `confirm:true`),
  `setEnabled(id, on, {confirm})` для `source:'import'` без confirm → ошибка.
- **Локализация метаданных:** `category` — ключ (`catKey`) + `titleLoc` для ru/en/ja/zh/hi или
  отображение через словарь; `kind:'actions'|'script'`, `risk:'safe'|'warn'` для UI-бейджей.
- **Для инспектора:** `upsert`/`importDoc` принимают пресеты инспектора (`target:{type,id,mapId,eventId}`,
  `conditionIds:[...]` ≤50, `gameBind`) — хранить в `cheats/presets.json` с `kind:'inspector'`.

### 3.4 `server/varloc.js` (модуль — отдельная зона)

- **Kinds и словарь:** `dictLabel(raw, lang, kind)` — поддержать kind ∈
  `actor|class|skill|state|item|weapon|armor|map|event|common_event|switch|variable|equip_type`;
  добавить в PHRASES/TOKENS термины состояний/навыков/слотов (Poison→Отравление, Blind, Silence, Confusion,
  Charm, Sleep, Paralysis, Petrify, Death, Regen, Haste, Slow, Shield, Barrier, Fire/Ice/Thunder… и
  `equipType`: Weapon/Armor/Shield/Helmet/Accessory) для ru/en/ja/zh/hi; `ctxKey(engine, lang, orig, kind)`
  (или namespace `lang:kind`) — чтобы «Fire» навыка и «Fire» предмета не делили запись; миграция старых
  ключей: при чтении принимать старый `k` без kind.
- **Лимиты и безопасность ключей:** `orig` ≤200 симв., `label` ≤120 (есть), `desc` ≤300; `MAX_ENTRIES_PER_LANG = 20000`
  на игру; reject `__proto__`/`constructor`/`prototype` в `setUser`, `putAuto`, `localize` (сейчас только
  `importDoc`, F-07); `write` атомарная (есть).
- **API-хелперы для инспектора:** `localizeKinds(exe, lang, engine, [{name,kind}])` — батч с фильтром по
  kind (словарь → unknown), `unknown` — только для kind из whitelist (не переводить технические имена
  карт/событий, если они совпадают с ID/путями — `isTranslatableName` уже отсекает пути/цифры);
  `removeUnused(exe)`/`stats(exe)` для чистки.
- **Экспорт/импорт:** v2 с `kind` в записи; импорт игнорирует `kind` вне whitelist и не затирает
  записи другого kind (ключ с kind).

---

## 4. План правок по файлам

| # | Файл | Зона | Что сделать | Приоритет |
|---|---|---|---|---|
| P-01 | `server/index.js` | **главный агент** | `hookAuth`: пустой exe → `false` для bridge-эндпоинтов (ввести `hookAuthStrict(exe,req)` и использовать в 2606, 2692, 3823, 4074; `/api/game/font` — при наличии exe; `qExe`-проверку 1277 оставить, но без `qExe` bridge-GET reject, если игра верифицирована/нужен exe); сверять `hookNormExe(m.gameExe)` с `sent[id].gameExe` в `setResult` (или отклонять при несовпадении). | P0 |
| P-02 | `server/evalmv.js` (зона модулей) + `server/index.js` | модули / главный | `setResult`: требовать `this.sent.has(id)` (или недавно выданный id той же игры), иначе 400/404; `sent` запись хранит `gameExe` → при несовпадении `m.gameExe` отклонять (409); общий бюджет `results` по байтам (напр. 8 МБ) — при превышении удалять самые старые/большие; `maxResultLen` 2 МБ оставить только для снимков (или 512 КБ для hook-результатов, 2 МБ — для `snapshot` через флаг). `getResult(id, exe)` — проверять exe. | P0 |
| P-03 | `server/cheathist.js` | **модули** | F-03: `sanitizeState`/`importSnaps` понимают map и array; round-trip экспорт→импорт; лимиты строк/байтов; `source/auto/stateId/v2/hash` в снимках; авто-снимки вытесняются первыми; `list()` — новые поля. | P1 |
| P-04 | `server/index.js` | главный | Confirm + авто-снимок: restore (`confirm:true` или `confirmToken`; перед применением `cheathist.saveSnap(exe, 'Перед восстановлением: …', extractState(live), {auto:1, source:'pre-restore'})`, вернуть `snapshotId`); `presets/apply` и `cheats/apply` — `confirm`/`dryRun`; `cheat/act` — confirm для `map.toggleAll*`, `god`, `lock.apply`, `level`/`exp`/`item.set` больших значений; `cheats/apply` — лимиты `MAX_COMMANDS/MAX_CMD_LEN` как у пресетов; `restore` — `liveNow`-проверка до плана; per-exe блокировка одного restore-job. | P1 |
| P-05 | `server/index.js` | главный | `cheatArgError` дополнить: `item.gain` `n` (целое ≥0, default 1? — явно требовать или подставлять 1), `actor.set` `field` whitelist + `v` по полю (`level` 1..9999 целое, `exp` ≥0, `name` строка ≤64, `hp/mp/tp` уже), `switch.set` `v` boolean/0/1 (в `cheatmv` — `OT_B`), `var.set` `v` только примитив (число/строка ≤4000/бул/null), `map.tp` `mapId` 1..9999, `gold.set` ≤1e9, `item.set`/`n` ≤9999, `map.eventSelfSwitch` `ch∈A..D` (серверно), `lock.apply`/`lock.scan` — лимиты объектов. Согласовать с `cheatrgss` (`rbInt` не должен молча подставлять def для обязательных полей). | P1 |
| P-06 | `server/index.js` | главный | `readBody(req, 4*1024*1024, {strict:true})` + 413 для `cheat/presets/import`, `cheat/snapshot/import`, `varloc/import`, `cheat/act`, `cheat/presets` POST, `/api/cheats/apply`, `/api/mv/eval`; в `catch` — `e.code==='too_large'` → 413 JSON. | P1 |
| P-07 | `server/varloc.js` | **модули** | Лимиты `orig`/записей, reject `__proto__/constructor/prototype` в `setUser/putAuto/localize`, `kind` в `dictLabel`/ключах, словарь состояний/навыков/слотов, `stats/removeUnused`, v2 экспорт. | P2 |
| P-08 | `server/cheatpresets.js` | **модули** | Декларативные `actions` (whitelist act + args), `schema:2/kind/risk`, `gameExe ≤260`, общий бюджет файла, `copy`/`setEnabled` для import с confirm, inspector-пресеты (`kind:'inspector'`, target/conditionIds). | P2 |
| P-09 | `server/index.js` | главный | Инспектор: `relations` — whitelist type; `check/activate/preset` — whitelist type + id в диапазоне; `conditionIds` ≤64 симв.; confirm-token/planHash; `snapshot` серверно обязателен; `readBody` 256 КБ strict; exe из библиотеки; ошибки 400/404/409/413; rate-limit; `inspFail` — коды. | P1 |
| P-10 | `tests/hook-token-087.test.js` | тесты | Починить regex 168 (`/hookTokenFor\s*[,}]/`); добавить сценарии F-01 (body без exe → 403), F-02 (result с чужим/неизвестным id → 4xx; чужой gameExe → 4xx). | P0 |
| P-11 | `server/index.js` | главный | `restore/status/cancel` и `mv/result` — сверять exe (query/тело) с заданием/результатом; `/api/cheat/state` — rate-limit и live-проверка; `/api/cheat/locks/save` — лимит размера values. | P3 |

---

## 5. Набор тестов безопасности/API для 0.87

Новый файл `tests/core-security-087.test.js` (по образцу `hook-token-087.test.js`: `createApp` на tmp-каталоге,
http-хелпер, без реальных игр; для «живой игры» — фейковый хук, который сам опрашивает `/api/game/commands`
и отвечает на `/api/game/commands/result`).

**A. Токен моста (T-05) — регрессии F-01/F-09**
1. Верифицировать игру токеном `hookTokenFor(exe)` (как в hook-token-087).
2. `POST /api/game/commands/result {id, ok:true}` **без** `gameExe` и без `X-OT-Hook` → **403** (сейчас 200).
3. То же с `gameExe: OTHER` и без токена → **403**; с токеном `OTHER` и `gameExe: OTHER` → не 403, но запись
   для `id` игры EXE не должна засчитаться (409/400).
4. `POST /api/game/translate {text}` без exe/токена → 403 (после верификации EXE; сейчас 200).
5. `POST /api/hook/hello {}` / `{exe:''}` → 400/403, файл не создаётся.
6. `POST /api/renpy/commands/result {id}` без exe/токена → 403 (сейчас проходит до 404).
7. `GET /api/game/commands?gameExe=EXE` без заголовка после верификации → 403 (есть); с `Origin: null` и без
   заголовка для **неверифицированной** игры: либо 200 (мягкая схема), либо 403 (если ужесточить) — зафиксировать
   выбранное поведение тестом.
8. Неизвестный `X-OT-Hook` → 403 на всех bridge-путях (есть частично).

**B. Eval-очередь (F-02/F-10)** — юнит `EvalMvQueue` + HTTP:
9. `setResult` с неизвестным id → ошибка (400) и запись не появляется в `getResult`.
10. `setResult` с `gameExe` другой игры → отклонено.
11. 300 результатов по 10 КБ: суммарный размер `results` ≤ бюджета (напр. 8 МБ), старые вытеснены;
    `getResult` старого → null.
12. `enqueue` code > 200000 → 400; 101-я команда → 429; TTL 60 с (существующие mv-eval тесты).
13. `GET /api/mv/result?id=` для результата другой игры (если введём exe-параметр) → 404.

**C. Валидация `cheatArgError` / `/api/cheat/act` (F-05)** — через фейковый хук (mv: tmp-игра с
`www/js/rpg_objects.js`; `GET /api/game/commands` для `touch`):
14. Таблица «акт → невалидные args → `status:'invalid_input'`, в очередь ничего не поставлено (`pendingCount({sent:0})`)»:
    - `var.set {id:1, v:{a:1}}` → invalid_input; `v` 5000 симв. → invalid_input; `v:null` → допустимо? (зафиксировать);
    - `switch.set {id:1, v:'false'}` → либо invalid_input, либо в коде `OT_B` (проверить код команды);
    - `item.gain {id:1}` (без n) и `{id:1, n:'abc'}` → invalid_input (сейчас ok);
    - `actor.set {id:1, field:'level', v:null}` / `{field:'exp', v:''}` → invalid_input; `field:'bogus'` → invalid_input;
    - `gold.set {v:1e12}` → invalid_input (верхняя граница); `item.set {id:1,n:1e9}` → invalid_input;
    - `map.tp {x:1,y:2,mapId:99999}` → invalid_input (или ограничение диапазона);
    - `map.eventSelfSwitch {id:1, ch:'Z'}` → invalid_input;
    - `lock.apply {values: huge}` → 413/invalid_input;
    - неизвестный act → `unsupported` (есть).
15. Для валидных — проверить, что сгенерированный код содержит ожидаемые значения и НЕ содержит
    лишних полей тела (args-whitelist; сейчас в `A` уезжает весь body, включая `gameExe`).

**D. История/снимки (F-03/F-04/F-06)** — юнит `cheathist` + HTTP:
16. Round-trip: `saveSnap(extractState(snapshot))` → `exportSnaps` → новый store `importSnaps` →
    `getSnap().state` глубоко равен исходному (variables/switches/items/weapons/armors/gold/engine);
    сейчас падает (F-03).
17. `importSnaps` с массивным форматом `[{id,v}]` — тоже работает; с map-форматом — работает.
18. `importSnaps` со строкой 100 000 симв. → значение усечено до лимита, `truncated:1`; файл ≤ бюджета.
19. `sanitizeState` reject `__proto__`-ключей и объектов/массивов в значениях (есть частично).
20. `saveSnap` авто-снимок (`auto:1`) не вытесняет пользовательские при 20 (или вытесняет первым).
21. HTTP `POST /api/cheat/snapshot/import` телом 4.5 МБ → **413** JSON (после strict), не обрыв.
22. HTTP `POST /api/cheat/snapshot/restore {dryRun:true}` → `needsConfirm`, `preview`, ничего не в очереди;
    без `dryRun`/`confirm` → 400 `confirm_required` (после P-04); с confirm — перед применением создан
    авто-снимок `source:'pre-restore'` (проверить `GET /api/cheat/history` — появился снимок).
23. `restore` при несовпадении `state.engine` → ok:false (есть); `restore` > `RESTORE_HARD_LIMIT` → ошибка.
24. Два одновременных restore одной игры (async) → второй 409 (после блокировки).
25. `clear` истории не удаляет? — зафиксировать поведение (сейчас удаляет и снимки) или разделить
    `clearHistory`/`clearSnaps`.

**E. Импорт пресетов (F-08, ТЗ §14)** — юнит + HTTP:
26. `importDoc` → все `enabled:0, source:'import'` (есть); `POST /api/cheat/presets/apply` по импортированному
    без `setEnabled` → 400 «пресет отключён» (есть); после `setEnabled(…, true)` без confirm → 400/403
    (после P-08).
27. `copy` импортированного → `source:'import'` (или требует confirm); `upsert` с `source:'import',
    enabled:1` без confirm → ошибка.
28. `upsert` с `gameExe` 5000 симв. → 400 (лимит 260).
29. `import` 500 пресетов × 200×2000 → либо 413/`too_large`, либо файл ≤ бюджета; сейчас 4 МБ тело
    режет, но 80 МБ за 20 запросов достижимы — проверить общий бюджет.
30. `cleanPreset` с `actions` (после P-08): неизвестный act/лишний ключ args/не примитив → 400;
    `actions` не попадают в eval-код напрямую (только через `cl.actCode`).

**F. Варлок (F-07)** — юнит + HTTP:
31. `setUser` с `orig` 5000 симв. → ошибка/усечение; 20 001 запись → лимит;
    `orig:'__proto__'`/`'constructor'` → отказ (`ok:false`), `getMap` не меняется, `Object.prototype` чист.
32. `dictLabel('Poison','ru','state')` → непустая метка; `ctxKey` с kind различает `('mv','ru','Fire','skill')`
    и `('mv','ru','Fire','item')`; `localize` с kind сохраняет `kind` в записи; старые ключи без kind читаются.
33. `POST /api/varloc/set` с `orig` 200 КБ → 400 после лимита; `POST /api/varloc/batch` 800 имён — ок
    (есть), 801-е игнорируется.
34. `POST /api/varloc/import` с `__proto__` → skip (есть); тело 4.5 МБ → 413 strict (после P-06).

**G. Инспектор (F-11 + §3.1)** — HTTP (когда `server/gameinspector` появится; до этого — 503-тест):
35. Чужой Origin на все `/api/inspector/*` → 403; `Origin: null`, `chrome-extension://` → 403
    (не bridge); без Origin — 200/400 (не 403).
36. `list/entity` с `type:'hack'` → 400 `invalid_input`; `id:'1.5'`/`'abc'`/`'-1'`/`'1e20'` → 400/404;
    `limit=10000` → ≤500.
37. `relations` с неизвестным `type` → 400 (после P-09).
38. `check`/`activate`/`preset` с `target.type:'bogus'`, `target.id` вне данных игры, `eventId` вне карты →
    400/404; `conditionIds` длиной 500 → 400; `mapId` чужой карты → `invalid_target`.
39. Предпросмотр не исполняет: после `GET preview`, `POST check`, `POST activate` без confirm,
    `POST run-event` без confirm — `app.mveval.pendingCount(exe)` не изменился; ответ содержит
    `plan[].act/args` без JS (`!/function|=>|eval\(/` в plan).
40. `activate` с `confirm:true` без `confirmToken`/после истечения/с другим планом → 409 `confirm_required`/`plan_changed`;
    с верным токеном — применено, `snapshotId` возвращён, в истории `inspector.activate`.
41. `activate` с `snapshot:false` всё равно создаёт авто-снимок (после P-09).
42. `GET /api/inspector/asset`: `file=../../secret.txt`, `file=C:/Windows/win.ini`, `file=img/a.svg`,
    `file=img/a.png` (настоящий PNG в папке игры) → 400/404/404/200 `image/png` + `nosniff`;
    файл >8 МБ → 413; `file` вне библиотеки игры → 404.
43. `POST /api/inspector/activate` телом 300 КБ → 413 strict; 50 условий — ок, 51 — срез.

**H. Статика/интеграция**
44. `hook-token-087.test.js`: regex возврата `createApp` (`hookTokenFor`, `inspector`); новые проверки F-01.
45. `security.test.js` расширить: `/api/inspector/caps` с evil Origin → 403; `/api/cheat/presets` с
    `chrome-extension://` → 403 (уже верно, закрепить); `/api/cheat/state` без Origin — 200/400 (не 403).
46. Прогон `node tests/run-all.js` — 0 падений (сейчас 1: hook-token-087).

---

## Приложение A. Пробы (вне репозитория, `node`)

`probe087.js` / `probe087b.js` / `probe_roundtrip.js` (временные скрипты-зонды вне репозитория) — `createApp` на tmp:
- `hookAuth('')`: `POST /api/game/commands/result {id}` без exe/токена → `200 {ok:true,stored}`;
  `POST /api/game/translate {text}` → `200`; `POST /api/renpy/commands/result {id:'nope'}` → 404 (не 403).
- `setResult`: `{id:'forged-1', result:'A'×100000, gameExe:'C:\\NoSuch\\Game.exe'}` → 200; `GET /api/mv/result?id=forged-1` → 100000 симв.
- `/api/cheat/act` (mv, фейковый хук): `item.gain` без n / `n:'abc'` → `status:'ok'`, код `Math.floor(Number(A.n) || 0)`;
  `actor.set level v:null` → `ok`; `actor.set exp v:''` → `ok`; `var.set v:{…}` → `ok`; `switch.set v:'false'` → код `var v = !!A.v`;
  `map.tp mapId:99999` → `ok`; `var.set v:'V'×50000` → код 51 170 симв., `ok`.
- `/api/cheats/apply` 100×10 000 симв. → 200, файл читов 1 001 267 Б.
- `CheatHistoryStore`: export→import — `variables/switches/items` потеряны (`{}`), `gold` цел;
  импорт `variables:[{id:1,v:'S'×300000}]` → файл 301 920 Б, план `jsonLen 300042`.
- `VarLocStore.setUser(orig='N'×200000)` → файл 200 205 Б; `orig='__proto__'` → `ok:true`, `getMap` `{}`.
- `CheatPresetStore.upsert(gameExe:'G'×50000)` → сохранено 50 000; `importDoc` → `enabled:0, source:'import'`.
- `/api/cheat/presets/import` тело 4.2 МБ → соединение оборвано (код 0), не 413.
- Origin: `/api/inspector/caps` с `https://evil.example` → 403; `/api/cheat/presets` с `chrome-extension://abc` → 403.
