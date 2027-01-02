# RISK_REGISTER — OpenTranslator 0.93

Предварительная регистрация рисков на этапе инвентаризации (до подтверждения субагентами). После отчётов субагентов и Reviewer статусы/уровни обновляются; подтверждённые находки переносятся в `FINAL_AUDIT_REPORT.md`.

Обозначения: **Confirmed** — воспроизведено/доказано по коду; **Risk** — потенциальный риск, требует проверки; **Arch** — архитектурная рекомендация. P0–P3 по классификации задания.

| ID | Область | Риск (предварительно) | Файлы | Статус до аудита |
|---|---|---|---|---|
| R-01 | Security / plans | `checkPlan` в `server/index.js:772` возвращает `{ok:true}` при отсутствии `planId`; `needConfirm` фактически допускает confirm-only для restore/preset и других мутаций; во многих маршрутах planId не требуется | `server/index.js`, `server/security.js`, `server/routes/*` | Risk → SECURITY_AUDIT |
| R-02 | Security / eval | `/api/mv/eval` и `EvalMvQueue` дают произвольный JS в игре; нет отдельного Developer Mode/авторизации/журналирования; обычный UI использует eval для действий | `server/index.js`, `server/evalmv.js`, `server/cheatmv.js`, `public/app.js` | Risk → SECURITY_AUDIT |
| R-03 | Security / FS | path traversal/symlink/TOCTOU в `fm.js`, `saveeditor.js`, `mapeditor.js`, архивах; атомарность записи/восстановления; «частичный отказ» | `server/fm.js`, `server/saveeditor.js`, `server/mapeditor.js`, `server/routes/*` | Risk → SECURITY_AUDIT |
| R-04 | Security / HTTP | Host/Origin guard, CORS/CSP, rate limits, nonce/replay, утечка config/apiKey в ответах/логах | `server/index.js`, `server/security.js`, `server/config.js` | Risk → SECURITY_AUDIT |
| R-05 | Runtime | Хуки: сетевые вызовы/блокировки в игровом цикле, обработка ошибок, повторная установка/удаление, восстановление оригиналов, совместимость версий | `hooks/*`, `server/launch.js`, `server/engine.js` | Risk → GAME_RUNTIME_AUDIT |
| R-06 | Data integrity | Инспектор/снимки: дробные/отрицательные/огромные ID, `Math.floor`, прототипные ключи, глубина/размеры, частичное восстановление, полнота snapshot | `server/gameinspector/*`, `server/cheathist.js`, `server/cheatmv.js`, `server/evalmv.js` | Risk → MCENTER_AUDIT |
| R-07 | Translation | Scheduler/очереди/кэш: лимиты очередей, дедупликация, отмена, retry/backoff, race conditions, утечки памяти, повреждение кодов форматирования, Unicode/CJK | `server/sched.js`, `server/engines.js`, `server/trs.js`, `server/autotr.js`, `server/batch.js` | Risk → TRANSLATION_AUDIT |
| R-08 | Frontend | XSS/innerHTML, CSP, согласованность API, ложный успех при ошибке, big lists/performance, i18n | `public/*` | Risk → FRONTEND_AUDIT |
| R-09 | QA/DevOps | Покрытие тестами security/snapshots/scheduler/runtime, чистый git-архив без бинарников, Node/Windows/Linux/macOS | `tests/*`, `.github/workflows/ci.yml`, `tools/*` | Risk → QA_AUDIT/TEST_PLAN |
| R-10 | Architecture | Монолиты `server/index.js`/`public/app.js`, дублирование confirm/plan/backup-логики, отсутствие единой валидации ID/JSON | `server/index.js`, `public/app.js`, `server/routes/*` | Arch |
| R-11 | Docs/release | Несоответствие документации фактическому поведению после 0.93; версии hooks/package/docs; утечка пользовательских данных в релиз | `README*`, `docs/*`, `package.json`, `hooks/*` | Risk |

## Приоритеты исправлений (план)

1. P0/P1 безопасности: обязательный planId для всех опасных мутаций, отдельный Developer Eval API, закрытие path traversal/TOCTOU, защита секретов.
2. P1 целостности данных: строгая валидация ID/JSON, версионирование/лимиты/целостность снимков, частичное восстановление.
3. P1/P2 runtime и translation: стабильность хуков, лимиты/дедупликация/отмена очередей, отсутствие sync-сети в рендере.
4. P2 frontend: ошибки/успех, XSS/CSP, i18n, производительность списков.
5. P3 техдолг/документация/тесты; всё подтверждённое — с тестами и записями в `FINAL_AUDIT_REPORT.md`.
