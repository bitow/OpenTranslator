# ENDPOINTS — HTTP API OpenTranslator 0.93

Статически извлечено из `server/index.js` и `server/routes/*.js` (см. `audit/_inventory.json`). Всего путей: 200.

Общие правила (подробно в SECURITY_AUDIT.md): Host только loopback; Origin только свой либо bridge-путь; для bridge с `gameExe` — токен `X-OT-Hook` (+ `X-OT-Ts`/`X-OT-Nonce` для хуков ≥0.90); опасные мутации требуют подтверждения; с 0.93 — planId для опасных мутаций (см. FINAL_AUDIT_REPORT.md).

| Путь | Метод(ы) | Файл(ы) |
|---|---|---|
| `/api/ai/ask` | var | server/index.js |
| `/api/ai/palette` | var | server/index.js |
| `/api/autotr/start` | var | server/index.js |
| `/api/autotr/status` | var | server/index.js |
| `/api/autotr/stop` | var | server/index.js |
| `/api/backgrounds` | var | server/index.js |
| `/api/backgrounds/file` | var | server/index.js |
| `/api/backgrounds/remove` | var | server/index.js |
| `/api/backgrounds/upload` | var | server/index.js |
| `/api/batch/clear` | var | server/index.js |
| `/api/batch/start` | var | server/index.js |
| `/api/batch/status` | var | server/index.js |
| `/api/batch/stop` | var | server/index.js |
| `/api/bgm/file` | var | server/index.js |
| `/api/bgm/list` | var | server/index.js |
| `/api/bgm/upload` | var | server/index.js |
| `/api/bgm/user` | var | server/index.js |
| `/api/cheat` | var | server/index.js |
| `/api/cheat/act` | var | server/index.js |
| `/api/cheat/history` | var | server/index.js |
| `/api/cheat/history/clear` | var | server/index.js |
| `/api/cheat/live` | var | server/index.js |
| `/api/cheat/locks` | var | server/index.js |
| `/api/cheat/locks/save` | var | server/index.js |
| `/api/cheat/presets` | var | server/index.js |
| `/api/cheat/presets/apply` | var | server/index.js |
| `/api/cheat/presets/copy` | var | server/index.js |
| `/api/cheat/presets/delete` | var | server/index.js |
| `/api/cheat/presets/export` | var | server/index.js |
| `/api/cheat/presets/import` | var | server/index.js |
| `/api/cheat/snapshot` | var | server/index.js |
| `/api/cheat/snapshot/delete` | var | server/index.js |
| `/api/cheat/snapshot/diff` | var | server/index.js |
| `/api/cheat/snapshot/export` | var | server/index.js |
| `/api/cheat/snapshot/get` | var | server/index.js |
| `/api/cheat/snapshot/import` | var | server/index.js |
| `/api/cheat/snapshot/restore` | var | server/index.js |
| `/api/cheat/snapshot/restore/cancel` | var | server/index.js |
| `/api/cheat/snapshot/restore/status` | var | server/index.js |
| `/api/cheat/state` | var | server/index.js |
| `/api/cheats` | var | server/index.js |
| `/api/cheats/active` | var | server/index.js |
| `/api/cheats/apply` | var | server/index.js |
| `/api/cheats/clear` | var | server/index.js |
| `/api/cheats/presets` | var | server/index.js |
| `/api/collections` | var | server/index.js |
| `/api/collections/` | var | server/index.js |
| `/api/collections/analyze` | var | server/index.js |
| `/api/collections/apply` | var | server/index.js |
| `/api/collections/export` | var | server/index.js |
| `/api/collections/import` | var | server/index.js |
| `/api/compat/check` | GET (query) | server/routes/compat.js |
| `/api/compat/matrix` | GET | server/routes/compat.js |
| `/api/compat/preflight` | GET (query) | server/routes/compat.js |
| `/api/compat/readiness` | GET | server/routes/compat.js |
| `/api/config` | var | server/index.js |
| `/api/cover` | var | server/index.js |
| `/api/cover/search` | var | server/index.js |
| `/api/dialog/pick-exe` | var | server/index.js |
| `/api/engine/detect` | var | server/index.js |
| `/api/engines/test` | var | server/index.js |
| `/api/error-report/compile` | var | server/index.js |
| `/api/error-report/save` | var | server/index.js |
| `/api/events/code` | GET | server/routes/events.js |
| `/api/events/context` | GET | server/routes/events.js |
| `/api/fm` | var | server/index.js |
| `/api/fm/archive/diag` | var | server/index.js |
| `/api/fm/archive/list` | var | server/index.js |
| `/api/fm/archive/read` | var | server/index.js |
| `/api/fm/archive/search` | var | server/index.js |
| `/api/fm/archive/verify` | var | server/index.js |
| `/api/fm/archives` | var | server/index.js |
| `/api/fm/backups` | var | server/index.js |
| `/api/fm/compare` | var | server/index.js |
| `/api/fm/copy` | var | server/index.js |
| `/api/fm/delete` | var | server/index.js |
| `/api/fm/download` | var | server/index.js |
| `/api/fm/hash` | var | server/index.js |
| `/api/fm/journal` | var | server/index.js |
| `/api/fm/list` | var | server/index.js |
| `/api/fm/mkdir` | var | server/index.js |
| `/api/fm/read` | var | server/index.js |
| `/api/fm/rename` | var | server/index.js |
| `/api/fm/restore-backup` | var | server/index.js |
| `/api/fm/restore-batch` | var | server/index.js |
| `/api/fm/restore-trash` | var | server/index.js |
| `/api/fm/search` | var | server/index.js |
| `/api/fm/verify` | var | server/index.js |
| `/api/fm/write` | var | server/index.js |
| `/api/fonts` | var | server/index.js |
| `/api/fs/drives` | var | server/index.js |
| `/api/fs/list` | var | server/index.js |
| `/api/game/commands` | var | server/index.js |
| `/api/game/commands/result` | var | server/index.js |
| `/api/game/export-text` | var | server/index.js |
| `/api/game/font` | var | server/index.js |
| `/api/game/translate` | var | server/index.js, server/ue4ss.js |
| `/api/glossary` | var | server/index.js |
| `/api/glossary/batch` | var | server/index.js |
| `/api/glossary/export` | var | server/index.js |
| `/api/glossary/import` | var | server/index.js |
| `/api/glossary/remove` | var | server/index.js |
| `/api/godot/build` | var | server/index.js |
| `/api/harvest/preview` | GET | server/routes/compat.js |
| `/api/hook/hello` | var | server/index.js |
| `/api/hook/ping` | var | server/index.js |
| `/api/hook/ready` | var | server/index.js |
| `/api/hooks/remove` | var | server/index.js |
| `/api/hooks/status` | var | server/index.js |
| `/api/inspector` | var | server/index.js |
| `/api/inspector/` | var | server/index.js |
| `/api/inspector/activate` | var | server/index.js |
| `/api/inspector/asset` | var | server/index.js |
| `/api/inspector/caps` | var | server/index.js |
| `/api/inspector/check` | var | server/index.js |
| `/api/inspector/entity` | var | server/index.js |
| `/api/inspector/graph` | var | server/index.js |
| `/api/inspector/list` | var | server/index.js |
| `/api/inspector/preset` | var | server/index.js |
| `/api/inspector/preview` | var | server/index.js |
| `/api/inspector/relations` | var | server/index.js |
| `/api/inspector/run-event` | var | server/index.js |
| `/api/inspector/var-json` | var | server/index.js |
| `/api/inspector/var-json/apply` | var | server/index.js |
| `/api/inspector/var-json/preview` | var | server/index.js |
| `/api/inspector/var-json/rollback` | var | server/index.js |
| `/api/inspector/why` | var | server/index.js |
| `/api/inspector/why-map` | var | server/index.js |
| `/api/krkr/translate` | var | server/index.js |
| `/api/launch` | var | server/index.js, server/launch.js |
| `/api/library` | var | server/index.js |
| `/api/library/cover` | var | server/index.js |
| `/api/library/cover-url` | var | server/index.js |
| `/api/library/cover/` | var | server/library.js |
| `/api/library/locate` | var | server/index.js |
| `/api/library/remove` | var | server/index.js |
| `/api/library/update` | var | server/index.js |
| `/api/mapper` | var | server/index.js |
| `/api/maps` | var | server/index.js |
| `/api/maps/` | var | server/routes/mapeditor.js |
| `/api/maps/list` | GET | server/routes/mapeditor.js |
| `/api/maps/live-acts` | POST | server/routes/mapeditor.js |
| `/api/maps/patch` | POST | server/routes/mapeditor.js |
| `/api/maps/read` | GET | server/routes/mapeditor.js |
| `/api/msglog` | GET | server/routes/msglog.js |
| `/api/msglog/clear` | POST | server/routes/msglog.js |
| `/api/msglog/context` | GET | server/routes/msglog.js |
| `/api/msglog/stats` | GET | server/routes/msglog.js |
| `/api/mv/eval` | var | server/index.js |
| `/api/mv/presets` | var | server/index.js |
| `/api/mv/result` | var | server/index.js |
| `/api/overlay` | var | server/index.js |
| `/api/overlay/clear` | var | server/index.js |
| `/api/overlay/geometry` | var | server/index.js |
| `/api/overlay/last` | var | server/index.js |
| `/api/overlay/push` | var | server/index.js |
| `/api/overlay/settings` | var | server/index.js |
| `/api/overlay/state` | var | server/index.js |
| `/api/overlay/toggle` | var | server/index.js |
| `/api/overlay/topmost` | var | server/index.js |
| `/api/renpy/commands` | var | server/index.js |
| `/api/renpy/commands/result` | var | server/index.js |
| `/api/renpy/vars` | var | server/index.js |
| `/api/renpy/vars/get` | var | server/index.js |
| `/api/renpy/vars/set` | var | server/index.js |
| `/api/renpy/vars/snapshot` | var | server/index.js |
| `/api/saves` | var | server/index.js |
| `/api/saves/` | var | server/routes/saves.js |
| `/api/saves/backups` | GET | server/routes/saves.js |
| `/api/saves/list` | GET | server/routes/saves.js |
| `/api/saves/read` | GET | server/routes/saves.js |
| `/api/saves/restore` | POST | server/routes/saves.js |
| `/api/saves/write` | POST | server/routes/saves.js |
| `/api/security/events` | var | server/index.js |
| `/api/security/status` | var | server/index.js |
| `/api/server/restart` | var | server/index.js |
| `/api/session` | var | server/index.js |
| `/api/themes` | var | server/index.js |
| `/api/themes/` | var | server/index.js |
| `/api/trs/clear` | var | server/index.js |
| `/api/trs/export` | var | server/index.js |
| `/api/trs/fingerprint` | GET | server/routes/trs.js |
| `/api/trs/import` | var | server/index.js |
| `/api/trs/invalidate` | POST | server/routes/trs.js |
| `/api/trs/list` | var | server/index.js |
| `/api/trs/set` | var | server/index.js |
| `/api/ue/translate` | var | server/index.js |
| `/api/ui-version` | var | server/index.js |
| `/api/ui/` | var | server/index.js |
| `/api/ui/bye` | var | server/index.js |
| `/api/ui/hello` | var | server/index.js |
| `/api/ui/ping` | var | server/index.js |
| `/api/varloc` | var | server/index.js |
| `/api/varloc/batch` | var | server/index.js |
| `/api/varloc/export` | var | server/index.js |
| `/api/varloc/import` | var | server/index.js |
| `/api/varloc/reset` | var | server/index.js |
| `/api/varloc/set` | var | server/index.js |
| `/api/varloc/translate` | var | server/index.js |
| `/api/wolf/translate` | var | server/index.js |

## Маршруты 0.92-модулей (реализация)

| Файл | Пути |
|---|---|
| `server/routes/trs.js` | `/api/trs/fingerprint`, `/api/trs/invalidate` |
| `server/routes/compat.js` | `/api/compat/check`, `/preflight`, `/matrix`, `/readiness`, `/api/harvest/preview` |
| `server/routes/saves.js` | `/api/saves/list`, `/read`, `/write`, `/backups`, `/restore` |
| `server/routes/msglog.js` | `/api/msglog`, `/stats`, `/context`, `/clear` |
| `server/routes/events.js` | `/api/events/code`, `/context` |
| `server/routes/mapeditor.js` | `/api/maps/list`, `/read`, `/patch`, `/live-acts` |

> Маршруты bridge (`/api/game/*`, `/api/hook/*`, `/api/mapper`, `/api/overlay/*`, `/api/renpy/commands*`, `/api/game/font`, `/api/krkr/translate`, `/api/wolf/translate`, `/api/ue/translate`) вызываются хуками игр; остальные — UI/CLI. Детальная классификация опасности и подтверждений — в отчётах аудита.
