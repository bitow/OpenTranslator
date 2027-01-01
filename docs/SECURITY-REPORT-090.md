# OpenTranslator 0.90 — отчёт о безопасности

Дата: 01.01.2027. Основание: `docs/audit/090-security.md`, реализация 0.90.

## 1. Реализовано в 0.90

### 1.1 Авторизация моста
- Токен `X-OT-Hook` (per-game, sha256(secret+`\n`+normExe)) + `X-OT-Nonce`/`X-OT-Ts`
  во всех хуках 0.90 (MV/MZ, RGSS, Ren'Py, NW.js, Unity Mono, Unity IL2CPP).
- Строгий режим для хуков 0.90: после hello с версией ≥ 0.90 запрос без валидного токена
  или без nonce/ts → 403; повтор nonce / старый ts / чужой exe → 403 (`replay`).
- Устаревшие хуки (версия < 0.90 или нет версии) — режим совместимости: допускаются, но
  фиксируются в `/api/security/status` (`legacy[]`) и журнале; после первой верификации
  токеном запросы без токена для этой игры запрещены.
- Constant-time сравнение токена; `/api/overlay/toggle` требует `hookAuthFor`;
  CORS разрешает `X-OT-Ts`/`X-OT-Nonce`; OPTIONS preflight не требует токена.
- Диагностика: `GET /api/security/status`, `/api/security/events`; события
  `hook_reject`, `replay`, `rate_limit`, `plan`.

### 1.2 Ограничение частоты
- Token-bucket по scope/key: `bridge/translate`, `game/commands`, `overlay`, `inspector`,
  `cheat/fm`, `hello/ping`, `api` (значения по умолчанию — в `server/index.js`,
  `rateRules`); 429 + `Retry-After`; `data/logs/events.jsonl` (ротация 256 КБ).

### 1.3 Подтверждение и транзакционная защита
- `confirm:true` обязателен для: `cheat/snapshot/restore`, `cheat/presets/apply`,
  `cheat/presets/import`, `cheats/apply`, `cheats/clear`, `cheat/act` (мутирующие act),
  `mv/eval`, `renpy/vars/set`, `fm/write|rename|mkdir|delete|copy|restore-backup|
  restore-trash|restore-batch`, `collections/apply`, `glossary/import`, `trs/import`,
  `hooks/remove`; без него 400 `confirm_required` с планом (объект/значения/количество/
  последствия).
- Автоснимок `pre-restore` (`source:'pre-restore', auto:1`) перед restore, `cheats/apply`,
  `presets/apply`, `map.toggleAll*`; id снимка возвращается.
- `planId` (HMAC-SHA256, TTL 60 с, одноразовый): restore/presets dryRun → confirm;
  расхождение/повтор → 409 `stale_plan`. Инспектор: planId + сверка `from` по свежему
  снимку, отказ `no_live_state` при отсутствии живого состояния.
- UI шлёт `confirm:true` после своего диалога; dryRun-пути не затронуты.

### 1.4 Файлы и бэкапы
- Sidecar `.otbak.otmeta.json` (size/sha256/mtime); восстановление только после сверки,
  запись tmp+rename + контрольное чтение; `.otbak` первого оригинала неприкосновенен
  (новые версии — `.otbak.<ts>`); запрет записи/удаления `.otbak`/`.trash` через ФМ;
  `restoreTrash` при битой метке → `corrupt`; журнал операций `data/fm-journal/*.jsonl`.
- Хуки: манифест `ot_hook_manifest.json` (файлы/бэкапы/хэши), ротация бэкапов при
  обновлении игры (MV/NW/RGSS/Unity), `uninstallTool`/`removeHooks` восстанавливают только
  «наши» файлы (иначе `skipped`), проверка sha256 после восстановления; `refreshInstalledHooks`
  передаёт `gameExe` (сохраняет `hookToken`).
- Архивы: типизированные ошибки `corrupt`/`encrypted`/`unsupported`, проверка границ и
  лимитов до аллокации, `maxOutputLength` для zlib, отказ на шифрованные XP3/PAK/PCK.

## 2. Остаточный риск

- Токен хука статичен (не ротируется по сессии); привязка к сессии ограничена версией/
  nonce; для локального контура (127.0.0.1) риск низкий.
- Хуки < 0.90 допускаются без токена в режиме совместимости (диагностика и журнал есть);
  после обновления хуков через запуск игры/refresh они становятся строгими.
- Лимиты частоты по умолчанию подобраны с запасом для тестов/локальных хуков; при
  необходимости ужесточаются `rateLimits` в `createApp`.
- `planId` хранится в памяти процесса (перезапуск сервера аннулирует планы — безопасно).
- `op:'patch'` JSON-переменных — неглубокий merge; вложенные объекты заменяются целиком.
- RGSS JSON-переменные не поддерживаются (честный `unsupported`); снимок восстанавливает
  только примитивы для RGSS.
- Unity-хуки пересобраны и шлют токен, но живой прогон в 0.90 не выполнялся.
- Подпись кода/антивирусные срабатывания DLL-загрузчиков — вне изменений 0.90.

## 3. Проверки

- `tests/security-090.test.js`, `tests/server-090.test.js` (строгий токен/replay/rate limit),
  `tests/inspector-security-087.test.js`, `tests/async-hooks-090.test.js`;
  `tests/hook-token-087.test.js` — регрессия схемы токена, проходит без изменений.
- Живой прогон MV: hook 0.90 `verified:true, legacy:false`; `security/status` показывает
  hooks/limits/events; replay/без токена отклоняются (проверено в server-090).
