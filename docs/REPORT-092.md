# OpenTranslator 0.92 — release report

Date: 2 January 2027. Previous release: 0.91. This report summarizes what changed in 0.92, how it was verified, and what remains limited. Detailed documents: [COMPATIBILITY-092.md](COMPATIBILITY-092.md), [TEST-REPORT-092.md](TEST-REPORT-092.md), [TEST-HISTORY-089-092.md](TEST-HISTORY-089-092.md), [SECURITY-REPORT-092.md](SECURITY-REPORT-092.md), [INSPIRATION-AND-THIRD-PARTY.md](INSPIRATION-AND-THIRD-PARTY.md).

## 1. Goals of 0.92

1. Fix live translation gaps: quest log/quests, some skills, status elements, save/load menu values, game settings; AI assistant false timeout while a model loads; untranslated cheat-menu labels; graph navigation and translation; variable names/data localization in UI.
2. Add missing tools: character parameters/states/skills in the app with actions; event code/events view with translation; game message log (original + translation, event context, related/non-obtained switches and variables, run variant); whole-game text collection for all engines; full level editor in MCenter; save editor for all games/engines; version number in the UI.
3. Engineering: cache fingerprint and invalidation; modular server; thorough tests; engine compatibility check system; security improvements; documentation (test results 0.89→0.92 without game titles, inspiration, third-party licenses, version references); clean live tests and release preparation.

## 2. Implemented

### Live translation

- **RGSS**: `hooks/rgss/ot_hook.rb` wraps `Window_Base#draw_text` / `draw_text_ex`, translates String arguments from the cache and queues misses; a dirty flag (`GENERIC_DIRTY`) makes `Window_Base#update` refresh windows when translations arrive. Targets quest logs, skills, status, save/load values and settings drawn directly through window primitives.
- **MV/MZ**: `hooks/mv/ot_hook.js` calls `scheduleSceneRefresh()` after a received translation to re-render scene windows that draw text via `Bitmap.drawText` and have no `refresh`.
- **Ren'Py**: `hooks/renpy/ot_hook.rpy` `config.replace_text` now queues untranslated screen strings and restarts the interaction after translation, so screens/menus/save/load/settings translate, not only dialogue.
- **Whole game**: `server/textharvest.js` collects text from databases, maps/events, scripts/plugins, menus and saves across engines; integrated into automatic translation, export and language detection (default cap raised to 60 000 strings, configurable).
- **AI assistant**: timeout raised to 300 s (`config.aiTimeoutMs`, `AI_TIMEOUT_MS`); UI shows "model is loading…" after 12 s instead of failing with a 25 s timeout.
- **UI dictionary**: added missing keys (en/ja/zh/hi) for cheats, presets, actors, graph, events, message log, save editor, compatibility, cache and the new Tools subnav; hidden-literal audit of `app.js` and new modules shows no untranslated interface strings.

### New modules and UI

- **MCenter → Message log** (`public/msglog.js`, `server/msglog.js`, `server/routes/msglog.js`): auto-appended original+translation pairs, polling, search, per-line context (events, variables, switches with current on/off), run another variant, toggle switches with confirmation.
- **MCenter → Events** (`public/events.js`, `server/eventctx.js`, `server/routes/events.js`): event pages/commands with translated text, conditions, related switches/variables and running a page variant.
- **MCenter → Levels** (`public/mapeditor.js`, `server/mapeditor.js`, `server/routes/mapeditor.js`): MV/MZ maps — event list, edit coordinates/name/page triggers/priority/through/conditions, apply to map file with dry-run + backup + confirm, live move/teleport; RGSS read-only notice + live actions.
- **Tools/Сохранения → Save editor** (`public/saveeditor.js`, `server/saveeditor.js`, `server/lzstring.js`, `server/routes/saves.js`): MV/MZ LZString base64 or JSON, RGSS Marshal, Ren'Py zip, generic JSON; list/read/write/backups/restore.
- **Tools → Cache** (`public/fingerprint.js`, `server/fingerprint.js`, `server/routes/trs.js`): v2 cache entries with SHA-1 fingerprint; stats fresh/legacy/mismatch; invalidation modes with dry-run/confirm/backup.
- **Tools → Compatibility** (`public/compat.js`, `server/compat.js`, `server/routes/compat.js`, `tools/compat-check.js`): per-game check/preflight, component readiness, library matrix; honest capability table.
- **Version**: `v0.92` badge in the header and a version row on Overview (`/api/ui-version`).
- **Characters tab**: inspector parameters breakdown, skills/states lists and actions learn/forget skill, add/remove state.
- **Graph**: panning from any point, arrow keys pan, Home/0 fit, zoom indicator, hint, auto-fit, translated edge labels.
- **Modular server**: `server/routes/{index,trs,compat,saves,msglog,events,mapeditor}.js` plus `textharvest`, `fingerprint`, `saveeditor`, `msglog`, `compat`, `mapeditor`, `eventctx`, `lzstring`; a failing route module returns 500 without killing the server.

### Security

- `sendJson`/static security headers, CORS header allow-list, `Permissions-Policy`, CSP for HTML.
- Save/map writes require `confirm:true`, create backups; path traversal and id validation; route classification for new endpoints.
- Detailed in [SECURITY-REPORT-092.md](SECURITY-REPORT-092.md).

## 3. Verification

- Automated: **120 suites passed, 0 failed** (`node tests/run-all.js`), including seven new 0.92 suites (`textharvest`, `fingerprint`, `saveeditor`, `msglog`, `mapeditor`, `compat`, `ui`). Hook-version and version-consistency tests updated for 0.92.
- Clean live stand (outside the repo, no `data/`/user data, mock translator): 8 projects launched — MV 2, MZ 1, RGSS1 1, RGSS2 1, RGSS3 3, Ren'Py 1, Unity Mono 1. Passes: MV (state, inspector entity, maps/events, harvest, msglog+context), MZ (state in 0.51 s, entity 19 params/skills/states, maps, harvest), RGSS1 (state, msglog, save read, harvest), Unity Mono (hook + menu translation); partial: RGSS2 (hook ready + menu translation, `cheat/state` timeout), Ren'Py (hook verified, screens translated, saves read; `ready` not observed), RGSS3 (hook verified on all three, none reached `ready`; one mkxp-z bitmap crash). Details and volumes: [TEST-HISTORY-089-092.md](TEST-HISTORY-089-092.md).
- UI check in Chromium: header `v0.92`, new Tools sections visible (Saves / Translation cache / Compatibility), English labels render after switching language, no JavaScript errors on load. MCenter new tabs are covered by `ui-092` static assertions (live rendering needs a launched game).
- Bugs found and fixed during verification: fingerprint stats vs invalidation mismatch with empty from/to; missing i18n keys for new subnav/headings; CSS lint violation in `inspector.css`; outdated hook-version expectations in tests.

## 4. Migration and compatibility

- Existing 0.91 caches remain readable: records without `fp` are reported as legacy and can be invalidated from Tools → Cache (backup created) or left as-is. New entries are written as v2.
- Config is compatible; new `aiTimeoutMs` defaults to 300000 and `autoTranslateMaxStrings` to 60000 (within the 200000 hard cap).
- Hooks report 0.92; the 0.90+ token/replay protocol is unchanged. Unity Mono hook binaries remain build 0.90 (not rebuilt) and are reported as such by security status.
- RGSS3 games that fail in mkxp-z remain a game-specific limitation; RGSS map files are read-only in the level editor.

## 5. Known limitations

- RGSS3 full pass not confirmed live; RGSS2 cheats partial; RGSS map files not decoded/edited by the level editor.
- Visual screenshots of translated quest/skills/status/save-load/settings menus were not captured; mechanisms are implemented and translation streams verified.
- Ren'Py `ready` not observed on a slow project; variable inspector only, no restore.
- Unity IL2CPP, NW.js, Godot, Wolf, KiriKiri and Unreal were not live-tested in 0.92; generic JSON save editing is best-effort.
- Real LLM provider, multi-hour/stress runs and concurrent multi-game runs were not part of 0.92 live tests (mock translator used).
- CSP keeps `'unsafe-inline'` for scripts/styles by design.

## 6. Release preparation checklist

- [x] Version 0.92 in `package.json`, server, hooks, UI header/Overview, docs, README (EN/RU), changelogs (EN/RU).
- [x] Tests: 120 passed, 0 failed.
- [x] Documentation: compatibility, test report, cumulative test history 0.89→0.92 (no game titles), security report, inspiration and third-party licenses (mkxp-z GPL-3.0, BepInEx MIT, UnityDoorstop LGPL-2.1, HarmonyX/MonoMod/Mono.Cecil MIT, MelonLoader Apache-2.0 + bundled LGPL/GPL, UE4SS MIT, lz-string MIT).
- [x] Release package assembled without `data/`, user data, game files or secrets; `tools/check-release.js --ver=0.92` passed; tests from the unpacked package passed.
- [x] Live test game folders cleaned and verified; test stand removed.
- [x] GitHub publication: commit to `main`, annotated tag `v0.92`, release `OpenTranslator 0.92` with `OpenTranslator-0.92.zip` and `OpenTranslator-0.92.zip.sha256`; remote page, assets, README and CI verified after publication.
