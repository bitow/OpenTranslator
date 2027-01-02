# FINAL_AUDIT_REPORT — OpenTranslator 0.93

Дата: 2 января 2027. Ветка аудита: `audit/0.93` (база — `main` / `049945a`, 0.92).
Коммиты: `12349e7` (код, тесты, версия 0.93), `34d03c4` (документация и отчёты аудита), `f653980` (фиксация проверки релизного пакета); ветка `audit/0.93` влита в `main` fast-forward.
Полные отчёты направлений: [docs/audit-093/](audit-093/).

## 1. Общее состояние проекта

OpenTranslator — локальный HTTP-сервер Node.js без внешних зависимостей (`server/index.js`, `createApp`), браузерный UI без сборки (`public/`), игровые хуки (`hooks/`) и рантаймы (`runtime/`, не в git). Сервер слушает только `127.0.0.1`.

По результатам аудита 0.93: **P0 не обнаружено**. Все подтверждённые P1-дефекты продукта исправлены. Один P1 из отчёта TRANSLATION (TR-04, защита управляющих кодов) независимый ревьюер переквалифицировал в P2 как архитектурный; он остаётся в техническом долге. Исторический риск RT-03 (живой прогон RGSS3) в 0.93 не перепроверялся — живые игры в рамках аудита не запускались.

Статус выпуска: версия поднята до **0.93** (`package.json`, `HOOK_VERSION`, хуки, UI, документация, тесты). Автотесты: **121 набор, 121 passed, 0 failed**. Чистый коммит собран без `data/`, игровых сохранений и секретов.

## 2. Архитектурная карта

```
public/* (UI: app.js, inspector.js, graph.js, events.js, mapeditor.js, saveeditor.js, msglog.js, compat.js, fingerprint.js, i18n.js)
        │ same-origin HTTP 127.0.0.1:37883 (CSP: self + loopback-порты + Steam CDN для обложек)
        ▼
server/index.js: createApp — единый HTTP-обработчик
  ├─ security.js        токены X-OT-Hook, nonce/ts replay, rate limit, planId (TTL 60с), журнал событий
  ├─ config.js          data/config.json (+ devMode=false по умолчанию)
  ├─ engines.js/sched.js/autotr.js/batch.js  перевод (Google / OpenAI-compatible), очередь с maxQueue/dedupe
  ├─ trs.js + буфер trsBuf (инвалидация сбрасывает буфер)
  ├─ launch.js/engine.js/engines.js  установка хуков, запуск, манифест, uninstallTool
  ├─ fm.js + routes/*   файловый менеджер (fsync+rename), saves/mapeditor/msglog/events/compat/trs
  ├─ cheathist.js/cheatmv.js/cheatrgss.js  снимки/восстановление, строгая валидация ID/чисел
  └─ gameinspector/*    инспектор, planId-активация, граф, why
        ▲ bridge (Origin null/чужой localhost → только с токеном хука)
hooks/* (mv, nw, rgss, renpy, unity, ue4ss) + рантаймы (mkxp-z, BepInEx, MelonLoader, UE4SS)
```

## 3. Количество проверенных файлов

- Инвентаризация: **1537 файлов** в рабочей копии (с gitignored рантаймами), из них **336** исходных/документационных, вне сторонних рантаймов; ~**129 570 строк**; собственный серверный JS — 85 файлов, ~51 536 строк; тесты — 120 файлов `tests/*.test.js` (121-й добавлен в 0.93 — `audit-093.test.js`).
- Семь направлений: SECURITY, GAME RUNTIME, MCENTER/DATA INTEGRITY, TRANSLATION ENGINE, FRONTEND/UX, QA/DEVOPS, INDEPENDENT REVIEWER. Отчёты — в `docs/audit-093/` (REPOSITORY_MAP, ARCHITECTURE, ENDPOINTS — 200 путей, DATA_FLOW, RISK_REGISTER, шесть аудитов и TEST_PLAN).
- Ограничение: аудит статический + юнит/HTTP-тесты; 100% живых игровых сценариев не прогонялось.

## 4. Найденные дефекты по уровням

| Направление | P0 | P1 | P2 | P3 | Всего |
|---|---:|---:|---:|---:|---:|
| SECURITY (SEC-01…14) | 0 | 1 | 6 | 7 | 14 |
| FRONTEND/UX (FE-01…20) | 0 | 1 | 6 | 13 | 20 |
| MCENTER / DATA (MC-01…25) | 0 | 4 | 12 | 9 | 25 |
| TRANSLATION (TR-01…29) | 0 | 4 | 14 | 11 | 29 |
| QA / DEVOPS (QA-01…21) | 0 | 2 | 9 | 10 | 21 |
| GAME RUNTIME (RT-01…32) | 0 | 3 | 11 | 18 | 32 |
| **Итого** | **0** | **15** | **58** | **68** | **141** |

Типы: подтверждённые проблемы, потенциальные риски и архитектурные рекомендации различаются в каждом отчёте; сводка по подтверждённым — в `docs/audit-093/INDEPENDENT_REVIEW.md` и соответствующих файлах.

## 5. Подтверждённые уязвимости (главное)

- **SEC-01 (P1)** — bridge-эндпоинты принимали `Origin: null` и любой localhost-порт как «страницу игры»; legacy-режим без токена позволял произвольному `gameExe` писать кэш/маркеры. Исправлено: для `Origin: null`, чужого localhost-порта и браузерного `Sec-Fetch-Site: cross-site/same-site` bridge доступен только с валидным `X-OT-Hook` (+nonce/ts для хуков 0.90+), без legacy; остальные API закрыты. `chrome-extension://` (NW.js) сохранён как игровой контекст.
- **SEC-03 (P2 по отчёту, фактически обход подтверждения)** — `checkPlan` возвращал `{ok:true}` без `planId`, `confirm:true` выполнял restore/preset/activate. Исправлено: `planId` обязателен и одноразовый, привязан к операции, exe, payload/цели; UI получает его через dryRun и передаёт при подтверждении; просроченный/повторный/чужой → `stale_plan`.
- **SEC-02/04/05/06/07/08/10/14** — откат var-json без confirm; произвольные каталоги в krkr/wolf/ue/godot (остаётся P2, см. §7); GET с побочными эффектами через `<img>`; запись версии хука в обход лимита и `verified` по наличию заголовка; Eval Bridge без отдельного режима; `/api/launch` и `/api/library` без проверки библиотеки (частично, §7); saves читали `data/config.json` по произвольному пути; cover-url следовал редиректам (SSRF). Закрыты: SEC-02 (confirm), SEC-05 (Sec-Fetch-Site + Origin), SEC-06 (setHookVer + verified по токену), SEC-07 (Developer Mode, журнал, 403 без него), SEC-10 (запрет каталога данных/репозитория), SEC-14 (`redirect:'error'`).
- **MC-01…04 (P1)** — усечённый снимок восстанавливался как «успех»; чужая форма self-switch выключала все self-switch; RGSS-снимок молча усечён; ошибки действий игры считались применёнными. Исправлено: `truncated/omitted`, `partial:true` и `ok:false` для неполного восстановления, строгая форма self-switch, флаг `truncated` в RGSS-снимке, единая классификация результата act (`classifyActResult`).
- **TR-01/02/03 (P1)** — таймаут выдавался за отмену пользователя (не было retry/fallback); autotr при AbortError помечал задачу завершённой и удалял строки; язык игры навсегда фиксировался по одной реплике. Исправлено: `TimeoutError` с `retryable`, различие внешней отмены и тайм-аута; autotr считает ошибкой; язык по одной строке применяется только к строке, запись `fromLang` — по выборке.
- **FE-01 (P1)** — CSP `connect-src 'self'` блокировал проверку нового порта после перезапуска сервера. Исправлено: CSP разрешает loopback-порты и Steam CDN для обложек.
- **RT-02 (P1)** — RGSS: `GENERIC_DIRTY` не сбрасывался при непустом `DONE` → бесконечная перерисовка окон. Исправлено: поколение переводов `GENERIC_GEN`, окно обновляется один раз на поколение (троттлинг 0.25 с).
- **SEC-12/13, SEC-04, SEC-08, SEC-09** остаются ограничениями/рисками (см. §7), не скрыты.

## 6. Исправленные ошибки (связь с коммитом)

Все перечисленные исправления — в коммите `12349e7` (ветка `audit/0.93`), тесты обновлены там же; документация — следующим коммитом.

| Область | Что исправлено | Файлы |
|---|---|---|
| SEC-01/05 | Origin null/чужой порт/cross-site требуют токен; legacy отключён для них; Sec-Fetch-Site | `server/index.js` (`hookAuth`, guard) |
| SEC-03 | Обязательный одноразовый planId для restore/preset/inspector activate; UI передаёт planId | `server/index.js`, `server/gameinspector/index.js`, `public/app.js`, `public/inspector.js` |
| SEC-02 | confirm для `/api/inspector/var-json/rollback` | `server/index.js` |
| SEC-06 | `setHookVer`, `verified` только по проверенному токену | `server/index.js` |
| SEC-07 | Developer Mode (`devMode:false`) для `/api/mv/eval`, 403/журнал, чекбокс в UI | `server/config.js`, `server/index.js`, `public/index.html`, `public/app.js` |
| SEC-08 | `fsync` перед `rename` в `_writeAtomic` | `server/fm.js` |
| SEC-10 | saves/list/read/backups не работают с каталогом данных и репозиторием | `server/routes/saves.js` |
| SEC-14 | `fetch(..., {redirect:'error'})` для cover-url | `server/index.js` |
| MC-01..09, 13, 16, 17 | Строгие `safeGameId`/`strictCount`/`boolVal`, null-переменные, self-switch формы, `truncated/omitted`, partial-отчёт, классификация act, sanitizeArgs, нормализация движка, self-switch в verify, gold:null в stateDiff | `server/cheathist.js`, `server/index.js`, `server/cheatrgss.js` |
| TR-01/02/03/05/06 | TimeoutError vs AbortError, autotr, язык по выборке, проверка Google batch, сброс буфера trs при инвалидации | `server/engines.js`, `server/autotr.js`, `server/index.js` |
| TR-19 (частично) | `Scheduler`: `maxQueue` (по умолчанию 2000, отказ 429), `dedupeKey`, отмена | `server/sched.js` |
| RT-02 | RGSS `GENERIC_GEN` вместо бесконечного `GENERIC_DIRTY` | `hooks/rgss/ot_hook.rb` |
| FE-01/02/03 | CSP loopback + Steam CDN; `data-i18n-skip` для ccBody, mvEvalLog, rvTable, aiChat | `server/index.js`, `public/index.html` |
| FE-04/05/06/07/12/16 | Контейнер редактора сохранений, выбор страницы карты, честные статусы сохранения/перевода, сброс selEvent при смене карты, повтор OTLoc при ошибке | `public/saveeditor.js`, `public/mapeditor.js`, `public/app.js`, `public/events.js` |
| Версия | 0.93 в package/hooks/UI/тестах; MV/NW/RGSS/Ren'Py — 0.93; Unity-хуки — сборка 0.90 (не пересобирались) | `package.json`, `server/launch.js`, `hooks/*`, `public/index.html` |
| Тесты | Обновлены контракты (planId/devMode/Origin null); новый `tests/audit-093.test.js` (снимки, planId, Origin, devMode, saves, TRS-буфер, планировщик, CSP/UI) | `tests/*` |

## 7. Неисправленные проблемы и технический долг

Полные списки — в отчётах `docs/audit-093/`. Ключевые остатки:

- **P2/P3 безопасность:** SEC-04 (krkr/wolf/ue/godot пишут по произвольному каталогу exe без привязки к библиотеке/confirm — требует UI-потока подтверждения), SEC-08 (`/api/launch` исполняет произвольный exe, `/api/library` принимает путь без проверки библиотеки), SEC-09 (часть мутирующих маршрутов без серверного confirm), SEC-12 (`hookToken` в `ot_hook_config.json` игры), SEC-13 (`apiKey` возвращается в `GET /api/config`), SEC-11 (гонка pick-exe).
- **MCENTER:** MC-11 (Data Lock 300 мс конфликтует с restore), MC-12 (нет мьютекса на параллельные restore), MC-14 (RGSS нескалярные переменные через `to_s`), MC-15 (откат актёров/экипировки не входит в снимок), MC-18/19 (лимиты экспорта/импорта и `fullTotal`), MC-20 (`why-map` шлёт eval на каждое событие), MC-21/22/24 (потеря `__proto__`-ключей без пометки, бюджет в символах, тихие обрезки `normIds`/acts), MC-25 (снимок не покрывает актёров, экипировку, навыки, параметры — отражено в UI/документации как ограничение).
- **Перевод:** TR-04 (маскировка управляющих кодов — независимый ревьюер понизил до P2; нужен контракт плейсхолдеров для провайдеров), TR-07/08/10/11/12/13/14/15/16/17/18/20…29 (пакетный Google вне лимитов/бэкоффа, частые перезаписи кэша, fuse недоступного провайдера, контекст реплик, язык в ключе кэша, очереди и отмена batch, суррогатные пары и т.д.), RT-01/04/05/06/07/08/09/10/11/12/13/14/15/16/17/18/19/20/21/22/23/24/25/26/27/28/29/30/31/32 (тайм-ауты хуков vs движка, UE4SS-канал, NW-петля, фоновые изменения, сеть в главном потоке Unity, синхронные старты, перезапись `replace_text` и т.д.).
- **UI:** FE-08…20 (кнопки без проверки ok, статическая версия при дереве 0.93 — исправлено обновлением index.html; тест движка по сохранённому значению, геометрия оверлея, доступность модалок, дефолт i18n, избыточные опросы, CSS/структура, показ API-ключа в поле).
- **QA:** QA-01/02 (частично закрыты новым `audit-093.test.js`: HTTP-маршруты saves/trs и ключевые сценарии; `eventctx.js` по-прежнему без отдельного юнит-набора), QA-03…21 (лаунчер `--port=`, CLI-тесты, приоритеты планировщика, валидация config, CI-матрица/линтеры, кросс-платформенность, раннер, regex-тесты, непокрытые эндпоинты, silent-launcher, snapshot/delete без confirm, хардкод версии в тесте — обновлён, тесты tools, check-release, пустой план/capped, RGSS без mkxp-z).
- **Заблокировано/не проверено:** RT-03 — живой прогон RGSS3 в 0.93 не выполнялся (нет запуска живых игр в этом аудите); Ren'Py-риск `verified:true` при `ready:false` — наследие 0.92, не перепроверялся; живые тесты 0.93 на реальных играх не проводились.

## 8. Производительность до и после

Замер на синтетическом состоянии 7000 записей (4000 переменных, 2000 переключателей, 1000 предметов), Node 24.19.0, модули 0.92 и 0.93 в одном процессе, 20 прогонов/операция, медиана не считалась (среднее):

| Операция | 0.92, мс/оп | 0.93, мс/оп | Изменение |
|---|---:|---:|---:|
| `normalizeStateInput` | 0,838 | 0,818 | −2,4% |
| `restorePlan` | 0,818 | 0,800 | −2,2% |
| `restorePlanInfo` | 0,721 | 0,913 | +26,6% (добавлены `truncated/omitted`) |
| `stateDiff` | 0,965 | 0,936 | −3,0% |
| `sanitizeState` | 0,603 | 0,566 | −6,1% |

RSS процесса после замеров: 76 МБ. Цена строгой валидации — в пределах долей миллисекунды на 7000 записей; `restorePlanInfo` подорожал из-за новых полей. Нагрузочные/сетевые метрики (latency HTTP, live-перевод, память под нагрузкой, граф, restore) в 0.93 не измерялись инструментально — это остаётся в QA-долге.

## 9. Результаты тестов

- `node tests/run-all.js` (рабочая копия): **121 passed, 0 failed** (включая новый `tests/audit-093.test.js`).
- Новый набор проверяет: строгие ID/количества/переключатели/self-switch/truncated/partial, `stateDiff gold:null`, planId (обязательность, привязка к payload, одноразовость, `plan_required`/`stale_plan`), Origin null/чужой порт/cross-site + токен, Developer Mode (403/400/200), saves data-dir guard, сброс буфера trs при инвалидации, `maxQueue`/дедупликацию/отмену планировщика, CSP/i18n-skip/UI-фиксы.
- Обновлены под новые контракты: `async-hooks-090`, `audit-fixes2-087`, `cheathist`, `cheatpresets`, `gameinspector-087`, `hook-token-087`, `hooks-update-090`, `inspector-graph-why-090`, `inspector-matrix-087`, `inspector-security-087`, `langdetect`, `misc-086`, `mv-eval`, `restore-086`, `security`, `server-090`.
- Ограничение: живые игры и реальные Windows-рантаймы хуков в тестах не запускались; проверка упаковки/сборки — после обновления документации (см. `docs/REPORT-093.md`).

## 10. Совместимость с игровыми движками

Матрица 0.93 ([docs/COMPATIBILITY-093.md](COMPATIBILITY-093.md)) сохраняет статусы 0.92: живых прогонов в 0.93 не было. Изменения версии затронули строки `version` в хуках (0.93) и исправление RGSS-перерисовки (RT-02); поведение протокола моста для хуков 0.90+ сохранено. Неподтверждённые живыми тестами 0.93 пункты помечены в матрице как «статус 0.92, в 0.93 не перепроверялось».

## 11. Оставшийся технический долг

См. §7; приоритет следующего релиза: SEC-04/08/09/12/13, MC-11/12/14/15/25, TR-04/10/14/18/19 (полный лимит очередей и fuse провайдера), RT-01/04/05/09/10/13/21/29, FE-08/10/11/13/15/20, QA-01/02/03/04/06/10/12/14/18/19/21.

## 12. Рекомендации следующего релиза

1. Ввести единый контракт подтверждения/плана для всех файловых и игровых мутаций (SEC-04/08/09) и закрыть выдачу `apiKey` из `GET /api/config` (SEC-13).
2. Закрыть мьютекс восстановления и конфликт Data Lock (MC-11/12), расширить снимок на актёров/экипировку или явно ограничить его в UI (MC-25).
3. Реализовать маскировку управляющих кодов на уровне провайдеров (TR-04) и fuse/глобальный backoff при недоступном движке (TR-10), лимиты очередей batch/autotr и отмену (TR-19/27).
4. Проверить RT-03 (RGSS3) и Ren'Py `ready/verified` живыми прогонами на тестовых копиях игр; добавить нагрузочные метрики HTTP/live-перевода и тесты `eventctx.js`/CLI/лаунчера (QA-01/02/03/04).
5. Расширить CI: Node 20/22 + линтер/запуск новых тестов, проверка релизного zip в CI (QA-10/19).
