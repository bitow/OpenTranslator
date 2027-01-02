# Changelog

[Русская версия](CHANGELOG.ru.md)

## 0.93

Release date: 2 January 2027. Audit and security-hardening release. Full report: [docs/FINAL_AUDIT_REPORT.md](docs/FINAL_AUDIT_REPORT.md); release report: [docs/REPORT-093.md](docs/REPORT-093.md); security report: [docs/SECURITY-REPORT-093.md](docs/SECURITY-REPORT-093.md); compatibility matrix: [docs/COMPATIBILITY-093.md](docs/COMPATIBILITY-093.md); test report: [docs/TEST-REPORT-093.md](docs/TEST-REPORT-093.md); audit source reports: [docs/audit-093/](docs/audit-093/).

### Security

- Bridge endpoints with `Origin: null`, a foreign localhost port or a browser cross-site context now require a valid `X-OT-Hook` token (no legacy fallback); other API routes are closed for such requests. `chrome-extension://` (NW.js) remains a game bridge context.
- Confirmation plans: snapshot restore, preset apply and inspector activation require a mandatory one-time `planId` bound to operation, game, payload/target and a 60-second TTL; UI obtains it through dry-run confirmation.
- Eval Bridge (`/api/mv/eval`) is disabled by default and requires an explicit Developer Mode (`config.devMode`, checkbox in the MV cheats panel); attempts are journaled and the UI warns that code runs without a sandbox.
- `/api/inspector/var-json/rollback` requires confirmation; save editor endpoints refuse the application data/repository directory; cover download does not follow redirects; `/api/hook/ready` records `verified` only with a valid token.
- File manager atomic writes now `fsync` data before `rename`.

### Fixed

- Snapshots and restore: strict positive integer game IDs and item counts, null variables preserved, string switch values `"false"/"0"` parsed as off, foreign self-switch shapes no longer clear all self-switches, truncated snapshots and partial restores are reported honestly (`truncated`/`omitted`, `partial:true`, `ok:false`), RGSS snapshots flag truncation, game action errors (`{ok:false}`, `"error:…"`, `"not supported"`) are not counted as applied, restore verification lists self-switch mismatches, missing gold is not compared as zero.
- Translation: request timeout is separated from user cancellation (retry/fallback works); automatic background translation no longer marks the job completed on timeout/AbortError; the game language is not pinned forever from one short line; Google batch validates response length; translation cache invalidation clears the in-memory buffer.
- Scheduler: `maxQueue` limit (default 2000, fast 429 rejection), queued-task deduplication and cancellation.
- Game runtime: RGSS generic text windows refresh once per translation generation (0.25 s throttle) instead of a permanent redraw loop.
- Frontend: CSP allows loopback ports and Steam CDN covers; data panels are excluded from interface translation; save editor, map editor page selection, events map switch, and honest save/translate/name-localization statuses fixed.

### Changed

- Version 0.93 in `package.json`, server/hook version, UI header and documentation; MV, NW, RGSS and Ren'Py hooks report 0.93. Unity Mono/IL2CPP hook sources and binaries keep build version 0.90 (binaries are not rebuilt in 0.93).
- Tests: 121 suites passed; new `tests/audit-093.test.js`; existing suites updated for the new security contracts.

## 0.92

Release date: 2 January 2027. Full release report: [docs/REPORT-092.md](docs/REPORT-092.md); engine matrix: [docs/COMPATIBILITY-092.md](docs/COMPATIBILITY-092.md); test protocol: [docs/TEST-REPORT-092.md](docs/TEST-REPORT-092.md); cumulative live results 0.89–0.92: [docs/TEST-HISTORY-089-092.md](docs/TEST-HISTORY-089-092.md); inspiration and third-party licenses: [docs/INSPIRATION-AND-THIRD-PARTY.md](docs/INSPIRATION-AND-THIRD-PARTY.md).

### Added

- **Message log** (`server/msglog.js`, `server/routes/msglog.js`, `public/msglog.js`; MCenter → Message log): every translated game line is appended automatically as original + translation (`data/msglog/<sha1>.jsonl`), with polling, search, event context (`/api/msglog/context`), related and not-yet-obtained switches and variables, jump to the event and running another event variant.
- **Events tab** (`server/eventctx.js`, `server/routes/events.js`, `public/events.js`): event page and command list with translated text, conditions, related switches/variables and running a specific page variant.
- **Level editor** (`server/mapeditor.js`, `server/routes/mapeditor.js`, `public/mapeditor.js`; MCenter → Levels): MV/MZ map list/read and patch (event positions, names, pages, triggers, priority, through, conditions) with dry-run, mandatory backup, confirmation and atomic write; events/pages code and context; RGSS maps are read-only with live move/teleport actions.
- **Save editor** (`server/saveeditor.js`, `server/lzstring.js`, `server/routes/saves.js`, `public/saveeditor.js`; Tools → Saves): lists and reads MV/MZ `.rpgsave`/`.rmmzsave` (LZString base64 or JSON), RGSS Marshal saves, Ren'Py save zips and generic JSON; writing and restoring only with `confirm:true` and an automatic backup (`/api/saves/backups|restore`).
- **Cache fingerprint and invalidation** (`server/fingerprint.js`, `server/routes/trs.js`, `public/fingerprint.js`): cache records carry format version 2 and an SHA-1 fingerprint of text, languages and record version; `/api/trs/fingerprint` reports fresh/legacy/mismatch counts, `/api/trs/invalidate` removes stale/legacy/mismatch/all records with a file backup and `dryRun` preview.
- **Compatibility system** (`server/compat.js`, `server/routes/compat.js`, `public/compat.js`, `tools/compat-check.js`): `/api/compat/check`, `/api/compat/preflight`, `/api/compat/matrix`, `/api/compat/readiness`; per-engine capabilities (launch, hook, translation, inspector, cheats, saves, harvest, files, level editor) with honest partial/unsupported levels; Tools → Compatibility panel and CLI.
- **Whole-game text harvest** (`server/textharvest.js`): collects text from databases, maps/events, menus, scripts, plugins and (where applicable) saves for MV/MZ, RGSS (RXData/RVData via Marshal), Ren'Py (rpy/rpyc/rpa), NW.js, Unity, Godot, Wolf, KiriKiri and other engines; feeds automatic translation, export and language detection.
- **Version display**: header badge `v0.92` and Overview row "Version" (from `/api/ui-version`).
- **Characters tab details**: inspector entity parameters with breakdown, skills and states; learn/forget skill, add/remove state actions.
- **Graph navigation and translation**: pan from any point, arrow-key panning, Home/0 fit, zoom indicator, navigation hint, auto-fit on load, translated edge labels.
- **Modular server**: domain routes split into `server/routes/{index,trs,compat,saves,msglog,events,mapeditor}.js`; modules `textharvest`, `fingerprint`, `saveeditor`, `msglog`, `compat`, `mapeditor`, `eventctx`, `lzstring`; a failing module returns 500 without crashing the server.

### Fixed

- **Quest log/quests, skills, status, save/load menus, game settings in a live game**: RGSS hook now translates any `Window_Base#draw_text`/`draw_text_ex` text from cache (misses queued) and refreshes windows on translation (`GENERIC_DIRTY`); MV/MZ hook schedules a scene/window refresh after translations arrive; Ren'Py `config.replace_text` queues cache misses and restarts the interaction when the translation is ready.
- **AI assistant false timeout while the model loads**: AI requests and the OpenAI-compatible engine use a 300 s timeout (`config.aiTimeoutMs`, `AI_TIMEOUT_MS`), the UI shows "model is loading…" after 12 s.
- **Untranslated cheat-menu labels and new UI labels**: added missing interface dictionary keys (en/ja/zh/hi) for cheats, presets, actors, graph, events, message log, save editor, compatibility and cache panels.
- **Fingerprint stats vs invalidation mismatch** when `from`/`to` were empty strings: both paths now fall back to each record's languages.
- **Ren'Py screens/menus**: `config.replace_text` now translates any screen text (not only dialogue), fixing untranslated save/load, settings and preference screens.
- **MZ live-state**: verified in 0.92 at 0.51 s (`cheat/state`), no timeout.

### Security

- Response headers for API and UI: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy`, CORS allow-header list, and a Content-Security-Policy on the HTML shell.
- Save/map writes require `confirm:true`; map patches and cache invalidations create backups first; save paths and map ids are validated against traversal; `/api/saves/*` and `/api/maps/*` are classified in the cheat/file-manager route group.

### Changed

- Server and hooks report version `0.92`; package `package.json` version is `0.92`.
- Tests: **120 suites passed, 0 failed** (`tests/run-all.js`); new `textharvest-092`, `fingerprint-092`, `saveeditor-092`, `msglog-092`, `mapeditor-092`, `compat-092`, `ui-092`; updated hook-version tests for 0.92.
- Documentation: README (EN/RU), compatibility matrix, test report, test history 0.89→0.92 (engines/projects/volume, no game titles), inspiration and third-party license notes, changelog.
- Release package `OpenTranslator-0.92.zip` prepared; `tools/check-release.js --ver=0.92` passed; tests from the unpacked clean package passed.

## 0.91

Release date: 2 January 2027. Full release report: [docs/REPORT-091.md](docs/REPORT-091.md); engine matrix: [docs/COMPATIBILITY-091.md](docs/COMPATIBILITY-091.md); test protocol: [docs/TEST-REPORT-091.md](docs/TEST-REPORT-091.md).

### Fixed

- **RGSS1/RGSS2 startup** — Win32API compatibility shim (`OtWin32Compat`: RGSSGetRTPPath / RGSSGetPathWithRTP and legacy `Win32API.new` signatures) and Ruby version compatibility for classic scripts (`RUBY_VERSION == '1.8.1'`, `Hangup`, `Object#type/#id`, taint stubs, `String#each`), fixing the `Failed loading RGSS104E.dll` dialog and `Spriteset_Map#create_weather` NameError. For RGSS2 (VX) scripts written in Ruby 1.8 grammar (`Rect.new (0, 0, 0, 0)`, `rand (x)`, `def foo= (x)`, eval strings, `self.class.constants`) `server/rgssscripts.js` rewrites `Data/Scripts.rvdata` into `Data/Scripts.ot.rvdata` (Marshal 4.8, original untouched) and `OtGame.ini` points to it; RGSS2 games with Ruby 1.8 grammar now boot with verified+ready, inspector and eval.
- **Hook readiness is separate from verification** — `/api/hook/ready` is sent only after the game main loop actually runs (Graphics.frameCount / frame_count grows for MV/MZ and RGSS); a script error or modal dialog no longer yields `ready:true`.
- **Double translation in MV/MZ and RGSS** — hooks remember emitted translations (`trOutputs` / `TR_OUTPUTS`) so already translated strings (e.g. `[RU] New Game`) are never sent to the translator again; the server keeps a reverse `dst→src` index in the TRS buffer and returns known translations as pass-through without calling the engine; cache is no longer filled with prefix chains.
- **MZ live-state** — legacy MTool hook with synchronous XHR is disabled in `index.html` automatically (with original backup), removing main-thread stalls: `/api/mv/eval` and `cheat/state` respond in ~0.3 s under a modal state.
- **Automatic translation lifecycle (B6)** — game exit (`onExit` from `launchGame`) stops the background job (5 s grace); `stop()` aborts in-flight requests via AbortSignal; progress separates `done` (successful) from `processed`/`errors`; resume starts from cached strings; cap and dropped long strings are reported (`capped`, `note`), limit configurable (`autoTranslateMaxStrings`, default 20000, up to 200000); 429/Retry-After is honored with backoff. Translation requests go through a scheduler (`server/sched.js`): engine limit 8, per-game limit 4, priority live(0) > autotr(1) > batch(2), FIFO within priority; autotr uses the google batch path (25 strings per request) when available.
- **Library performance (B7)** — covers moved from base64 in `library.json` to `data/covers/<id>.<ext>` with `coverFile`/`coverRev` and `coverUrl`; lazy `<img loading="lazy">` only when a cover exists; bulk migration with `.otbak` backup, stub filtering (icons / 1×1 / thin banners) and rollback; `/api/library/cover/<id>` with ETag/304 and `?meta=1`.
- **File manager (B8)** — Chromium/Electron DataPack `.pak` files (locales, resources) are detected by signature and hidden from the archive list / answered `unsupported`; UE paks are detected by footer magic; XP3 text is decoded as UTF-8 / Shift-JIS / EUC-JP / GB18030 (or forced via `?encoding=`), binary entries stay raw, original bytes preserved (`mode=base64`).
- **NW.js / WebView2 (B5)** — installer embeds `window.__OT_HOOK_CONFIG__` (bridge, hook token, exe) into `index.html`; the NW hook works without Node (`require('process')` absent), covering Tauri/WebView2 shells; engine info marks `runtime: tauri-webview` vs `nwjs`.
- **Glossary API (B11)** — `term` is trimmed; empty `replacement` returns `400` (`/remove` deletes); contract documented in `docs/ARCHITECTURE.md`.
- **Unity IL2CPP diagnostics (B4)** — launch warnings explain the long first Cpp2IL/Il2CppAssemblies initialization (20–120 s) instead of treating it as a hook failure.

### Changed

- Hooks and server report version `0.91`; 0.90 security token/replay protocol is unchanged.
- Tests: 113 suites green; added `autotr-lifecycle-091`, `fixes-091`, `fixes2-091`, `rgss2-scripts-091`, `sched-091`; updated cover/library tests for file storage.
- Release package `OpenTranslator-0.91.zip` (1498 files) prepared; `tools/check-release.js --ver=0.91` passed; tests from the unpacked package: 113 passed, 0 failed.

## 0.90

Release date: 1 January 2027. Full release report: [docs/REPORT-090.md](docs/REPORT-090.md); engine matrix: [docs/COMPATIBILITY-090.md](docs/COMPATIBILITY-090.md); test protocol: [docs/TEST-REPORT-090.md](docs/TEST-REPORT-090.md).

### Added

- **Dependency graph** (`GET /api/inspector/graph` + `public/graph.js`): interactive SVG graph with pan/zoom, search, filters, depth 0-4, edge certainty (`exact`/`assumed`/`unknown`), node expansion, reverse search for MV/MZ, limits of 400 nodes and 600 edges, truncation indicator.
- **"Why is it unavailable?"** (`GET /api/inspector/why`, `/why-map`): `available`/`blocked`/`unknown` verdicts, blockers, active/inactive pages, script conditions reported as `unknown`, UI panel and activation plan (confirmation, snapshot, re-check, undo).
- **JSON variable editor** (`server/varjson.js`, act `var.json` for MV/MZ, `GET/POST /api/inspector/var-json`): validation limits (64 KB, depth 16, key/array/string limits, prototype ban), preview, diff, apply, rollback; snapshots preserve object variable values.
- **Entity model**: `originalData`, `source.fields`/`origins`/`dataClasses`, character parameter breakdown (base/equipment/state/buff/other/final, `calculated`), traits, immunities, TP, equipment slots by `slotType`, learnable skills and learn conditions, history for skill/state/class/map/common events.
- **File manager**: backup sidecar metadata (size/SHA-256/mtime), `hash`/`verify`/`compare`/`journal`/`restore-batch`, archive list pagination, `archive/search`, `archive/diag`, `archive/verify`, operation journal (`data/fm-journal`), Windows reserved names.
- **Engine detector** `server/engine.js` (MV/MZ, XP/VX/VX Ace, Unity Mono/IL2CPP, Ren'Py, NW.js, Godot, Wolf RPG, KiriKiri, Unreal) and `GET /api/engine/detect`.
- **Hook lifecycle**: `ot_hook_manifest.json`, backup rotation for MV/NW/RGSS/Unity, `removeHooks`/uninstall with SHA-256 verification, `/api/hooks/status`, `/api/hooks/remove`, `hookToken` preserved by hook refresh.
- **Diagnostics**: `GET /api/security/status`, `/api/security/events`, hook status, engine detection, file-manager journal.

### Improved

- **Asynchronous translation queues** in hooks: MV/MZ `drawText`/`drawTextEx` no longer use synchronous XHR (cache + negative TTL, background pool with dedupe and `AbortController`, window refresh on arrival; async `commandTick`/`mapperLoad`/`hello`); RGSS worker thread with queue and window refresh; Ren'Py background worker with `config.replace_text` and `restart_interaction`; Unity Mono/IL2CPP background thread applied in `Tick`/`OnUpdate`; NW.js fetch pool, cache cap and async bridge start.
- **Hook protocol**: all 0.90 hooks send `X-OT-Ts`/`X-OT-Nonce` and report version `0.90`; Unity hook DLLs rebuilt for 0.90 with token and config (`bridge`, `hookToken`) support.
- **MCenter performance and UI**: no full re-render every 1.5 s because of playtime (stable snapshot part, targeted volatile updates, focus/input protection, scroll preservation); selected-map search fix; `json`/`bool` variable types; batch operations pin the selected game; event/restore guards; localization search cursor; scanner cache; "Show more" pagination; ARIA/keyboard for MCenter tabs.
- **Inspector**: `mvdata.index()` invalidation by map file mtime/size; request cancellation and 20 s timeout; history by entity type; RGSS relations resolved by names; preview metadata.
- **File manager and archives**: XP3 encrypted/zlib limits and typed errors, RPA-3.2 support, Unreal PAK size checks and `verifyIndex` (SHA1 index/FDI/records), PCK/PAK limits, corrupt trash metadata rejected.
- **Localization**: 144 new interface keys (en/ja/zh/hi parity; 1590 total per language), two fixed keys and concatenated strings; entity/variable name localization through the existing `varloc` store.
- **Licensing**: `THIRD_PARTY_NOTICES.md` corrected (BepInEx 5.4.23.6 is MIT, mkxp-z is GPL-3.0); license texts added next to bundled third-party components (BepInEx, UnityDoorstop, Ruby stdlib, MelonLoader dependencies, UE4SS).

### Security

- **Security layer** `server/security.js`: token-bucket rate limiting (429 + `Retry-After`), nonce/timestamp replay protection, one-time `planId` (HMAC-SHA256, 60 s TTL), event ring buffer with JSONL journal (`data/logs/events.jsonl`).
- **Strict hook authorization for 0.90 hooks**: per-game token `X-OT-Hook` plus `X-OT-Nonce`/`X-OT-Ts`; constant-time token comparison; compatibility mode with diagnostics for older hooks (`legacy` list); `/api/overlay/toggle` now requires the hook token; CORS allows the nonce/timestamp headers.
- **Server-side confirmation** (`confirm:true`, otherwise `400 confirm_required` with a plan) for snapshot restore, preset apply/import, cheats apply/clear, mutating cheat actions, `mv/eval`, `renpy/vars/set`, file-manager write/rename/mkdir/delete/copy/restore routes, collection apply, glossary and trs import, hook removal.
- **Transactional protection**: dry-run `planId` for snapshot restore and preset apply (mismatch or reuse returns `409 stale_plan` without changes); pre-change snapshots (`pre-restore`) before restore, preset apply, cheats apply and mass map actions; inspector activation has its own one-time plan and re-checks `from` values against a fresh snapshot (`no_live_state` when unavailable).
- **File safety**: first original `.otbak` kept immutable with rotation (`.otbak.<ts>`), sidecar verification and atomic restore with post-restore SHA-256 check, `.otbak`/`.trash` protected from editing, corrupted trash metadata rejected, archive bounds and zlib limits, hook manifest and safe uninstall with SHA-256 verification.

### Fixed

- MCenter no longer rebuilds the active tab every 1.5 s because of playtime, preserving scroll, focus and open inputs.
- Map search now filters the selected static map instead of the live snapshot events.
- Object-valued variables are no longer overwritten by number edits or lost in snapshots (`var.json`, preserved object values).
- A truncated or empty `.otbak` can no longer overwrite a healthy game file; backup metadata is verified before restore.
- Hook refresh no longer drops `hookToken` from `ot_hook_config.json`; hook updates rotate backups instead of overwriting and do not delete updated game originals.
- RGSS character-to-skill relations use names correctly; the MV data index is invalidated when map files change.
- Missing English strings and concatenated UI messages fixed (including two missing keys and string joins).

### Compatibility

- Data formats are compatible with 0.89: `config.json`, `library.json`, `trs/`, `varloc/`, `cheats/`, snapshots and presets load as before; old snapshots without object values are read unchanged.
- Hooks in game folders are updated on launch/refresh; `ot_hook_config.json` receives `version: "0.90"` and keeps `hookToken`; Unity hook DLLs are rebuilt.
- API change for clients: dangerous operations require `confirm: true` (old clients receive `400 confirm_required` with a plan); `planId` is optional.
- Live checks in 0.90: RPG Maker MV (full cycle), MZ (launch, hook, state, caps), VX Ace via mkxp-z (launch, hook, state, caps), Ren'Py (hook hello, 27 store variables, caps), NW.js (hook hello, caps refusal). XP, VX, Unity Mono/IL2CPP, Godot, Wolf RPG, KiriKiri and Unreal were not live-tested in 0.90.

### Testing

- 108 test suites, 108 passed, 0 failed (98 base + 10 new 0.90 suites: security, server HTTP integration, async hooks, graph/why, MCenter entity model, varjson, file/archive protection, hooks update, UI, engine detector).
- Existing tests updated consciously: sync XHR requirements replaced with async queue checks, object variable expectations, `.otbak` protection and journal expectations, `confirm:true` payloads for dangerous routes, MV fixtures with `index.html` for the unified detector.
- CI (`.github/workflows/ci.yml`, Windows, Node 20 and 22) is green; CRLF-sensitive regexes were fixed and `.gitattributes` now enforces LF for text files.
- Release package `OpenTranslator-0.90.zip` (1485 files): `tools/check-release.js --ver=0.90` passed; tests from the unpacked package: 108 passed.

### Known limitations

- The event editor is read-only: adding, editing or deleting event pages/commands, movement-route simulation, map transitions and undo from the card are not implemented (0.91 plan, `docs/TODO-090.md`).
- RGSS snapshots contain primitives only and no self switches; RGSS JSON variables are rejected on apply; 11 RGSS cheat actions are explicitly unsupported; preload scripts and the shared `mkxp.json` have known limits.
- RPG Maker MZ shares MV code, but 0.90 live checks covered only launch, hook, state and caps; translation, snapshots and inspector were not re-verified live in 0.90.
- XP and VX have no live run; the XP message hook seam is unconfirmed; the RGSS2/Ruby 3.1 `SyntaxError` risk was not re-verified.
- Unity Mono/IL2CPP hooks were rebuilt but not live-tested in 0.90; there is no inspector or snapshot adapter for Unity.
- Ren'Py supports only simple store variables in the inspector and has no restore; NW.js has no data inspector; Godot, Wolf RPG, KiriKiri and Unreal are experimental offline paths without live confirmation.
- Translation: the main hook path is asynchronous, but some startup helpers still wait synchronously with short timeouts; there is no central priority scheduler or cancellation; cache entries have no TTL/GC; engine 429 responses are not retried with `Retry-After`.
- Inspector: server-side list pagination (offset) is not implemented; graph/why results are not cached; the graph `cycles` field is always `false`; object comparison in `eq`/`neq` conditions still uses string conversion; some fields/actions (`usable`, UI metadata columns) are not shown in the UI.
- Localization: the planned entity metadata store (original language, source, update date, UI columns) is not implemented; a key mismatch between the UI and inspector can drop cached machine-translated names.
- Security: the HTTP API trusts local callers (`confirm` is a body field, not authentication); security state resets on restart; the nonce cache evicts the oldest entry under flood; `planId` is used only for restore and preset apply; the event journal is written synchronously and some rejection paths write two events; `/api/security/status` reports default limits rather than the effective rules; the hook version from `hello` is recorded before token verification.
- File manager: archives are read-only; encrypted XP3/PAK/PCK and RPA 4.0 are refused; Oodle/LZ4 and Wolf modern encryption are unsupported; files over 64 MB cannot be backed up or overwritten; old `.otbak.<ts>` rotations are not pruned; a legacy `.otbak` without sidecar has no integrity baseline.

## 0.89

- Restarting the server from the UI after changing the bridge port now moves the app window to the new port instead of leaving it on the dead one ("the server did not respond", then "Failed to fetch" on the next click).
- Restart button: disabled while restarting; a page left on a port with no server probes the port from settings (reopens the UI there when it answers), otherwise shows "Server is not responding (port N). Start OpenTranslator again."
- A hidden window (minimized or behind a fullscreen game) no longer stops the server: the heartbeat idle timeout tolerates browser timer throttling, and the UI sends a heartbeat as soon as the window becomes visible again.
- QA pass on the live UI with real games (RPG Maker MV/MZ/VX Ace, Ren'Py, NW.js): Cancel button for a background snapshot restore (the cancel endpoint existed but was not wired to the UI); manual Start/Stop buttons for background auto-translation in the sidebar; Delete button for uploaded background images; `GET //` now returns 400 instead of 500; missing English strings and icon button names added; tab list gets `role=tab`/`aria-selected` and arrow-key navigation; duplicate dialog no longer stacks listeners; dead `alwaysSpeedUp` handler removed; null-guards in session refresh.
- QA pass 2 (user-reported): the game pickers in the File manager, code eval, Audio and Game font groups are refreshed whenever the library changes (previously they were filled once at page load and stayed empty after adding a game without a reload).
- Inspector: list icons (IconSet / character sprites) are now loaded; a live snapshot refresh no longer rebuilds the entity card, flashes "Loading…" or shifts rows (silent reload, history placeholder only for a newly opened entity, DOM updated only when the markup really changed).
- Translation coverage: MV/MZ full-text extraction now also scans `js/plugins.js`, `js/plugins/*.js` and `js/*.js` (quest journals, item/enemy books, plugin messages); the MV/MZ hook translates text drawn via `Window_Base.drawTextEx` (custom windows, quest logs, popups).
- i18n: about 190 more UI strings (inspector categories, capability badges, event command names, messages, inspector engine notes) translated for en/ja/zh/hi; leftover fragments such as backup/trash counters, "Search everywhere", "in stock", "Quantity", "Set quantity".
- QA pass 3 (live MV game): game object names (variables, switches, items, actors, maps, common events) are now machine-translated to the UI language in bulk — the auto queue used to take only 6 names per request while the client marked 500+ as sent (hence "4 of 500 translated"). The source language follows the name's script (kana → ja; kanji-only names use the game's language, e.g. ja with an English UI); untranslated/identical output is not saved. On the test game 460/471 names were translated.
- Cheats/Inspector: event page conditions are editable in place — toggle switches, self switches, items and party members, set variable/gold values; condition chips in the event card are clickable.
- Events: any event page can be run (buttons per page in the MCenter map card, "Run in game · Page N" in the Inspector) even when its conditions are not met; a cell with several events opens a chooser; the event panel shows only the selected event.
- Map/MapEx: a different map can be selected and loaded statically (all its events listed on the map tab / drawn on MapEx), like in the map list.
- Dropdowns and opened page sections no longer collapse on live refresh: open `<details>` stay open across snapshot re-renders, and the Inspector card is not rebuilt while a select/input is focused.
- i18n: new UI strings for the above translated for en/ja/zh/hi.
- QA pass 4: command descriptions in the event preview (and condition phrases) are now translated through placeholder templates for en/ja/zh/hi — all 7371 distinct command texts decoded from a real RPG Maker MV game translate with no leftover Russian; the static preview no longer duplicates the command name.
- Hooks (RGSS/VX Ace, Ren'Py, NW.js, direct launch) now receive the actual running server port in their bridge config (previously config.json's port was used, so a server started with --port=N left hooks pointing at the wrong port), and installed RPG Maker RTP (Common Files\Enterbrain\RGSS*) is passed to mkxp-z instead of being cleared — VX Ace games that need the RTP no longer crash when entering a map.
- Ren'Py: internal hook variables (OT_BRIDGE, OT_HOOK_TOKEN, _ot_fs, …) are hidden from the live variables list and cannot be edited from the UI.
- Live checks on all engines: MZ (all tabs, static map preview, EN commands), VX Ace/mkxp-z (snapshot, tabs, map events), Ren'Py (live variables + edit round-trip), NW.js (hook hello/font bridge).
- Release archive naming: `OpenTranslator-<version>.zip` (the `-full` suffix is no longer used; the archive still includes the third-party runtimes).

## 0.88

- Local LLM `<think>…</think>` reasoning no longer leaks into translations or the cache.
- Google: batches are limited by URL length; very long strings are sent via POST instead of being truncated.
- Auto-translate stops after 25 consecutive errors and resumes on the next launch; stop followed by start works.
- UI: session languages and music volume are saved; dropping several `.exe` files handles all of them; the duplicate dialog opens the selected game.
- UI: stale responses no longer overwrite the file manager, collections, cheat history or presets; a failed catalog load keeps the chosen font and background.
- UI: the Ren'Py log clears when the game changes; sidebar tooltips are no longer overwritten; a 404 from code execution is shown immediately.
- A broken settings branch (`null`, string) can no longer replace the defaults.
- Removing the tool after a game update no longer restores the old `index.html` or `mkxp.json`.
- MV/MZ state snapshots now capture and restore self switches; older snapshots leave them untouched.
- The inspector shows images from `www/`, including encrypted `.rpgmvp` / `.png_`.
- Batch mode installs the Unity, IL2CPP and Wolf hooks like a normal launch.
- RGSS: the actor `profile` field edits the description. KiriKiri: encrypted scripts are skipped.

## 0.87

Release 0.87: game object inspector in MCenter (characters, skills, states, maps,
events, conditions, relations, preview and safe activation), hardening of the
hook bridge token and API limits, hook latency limits, automatic background
translation of all game text on launch; plus code-audit fixes. Details:
`docs/AUDIT-087.md`, `docs/REPORT-087.md`, `docs/TEST-REPORT-087.md`,
`docs/SECURITY-REPORT-087.md`, `docs/COMPATIBILITY-087.md`, `docs/TODO-088.md`,
`docs/audit/087-inspector-design.md`.

### MCenter game object inspector
- New "Inspector" tab inside MCenter: categories (actors, skills, states, items,
  weapons, armor, maps, variables, switches, classes, common events), a
  searchable object list and a collapsible card with parameters, child objects,
  conditions, related objects, actions and change history.
- Character card: class, level, exp, HP/MP, all engine parameters with base
  value, equipment bonus, buff multiplier and final value (only what the engine
  reports — missing parts are not invented); skills (learn/forget), states
  (add/remove), equipment (slot change through the game's own `changeEquip`),
  party and recover actions. Every change goes through the engine API and the
  card is re-read afterwards.
- Skill and state cards: description, icon, MP/TP cost, effects, traits (raw
  values are shown when the final effect cannot be computed), learners and who
  the skill is taught to.
- Map and event cards: map size, tileset, events, player position; event
  pages, active page, graphics, trigger, page conditions (switch, variable,
  self switch, item, actor), command list with script commands marked "not
  executed"; visual map grid with event selection, sprite preview with
  direction and animation, page switching; preview mode never changes the game,
  "run event in game" requires confirmation.
- Conditions: switch, variable, self switch, item, actor, gold, skill, state,
  level — met/unmet state, current and required value, an activation plan that
  shows the exact changes, a plan preview without confirmation, a snapshot
  before applying and a re-check afterwards. Conditions driven by scripts or
  dynamic logic are reported as "requires the game event" and are never
  bypassed.
- Relations graph built from real game data only (page conditions, event
  commands, class learnings, skill/item effects, map reverse index); assumed
  links are always marked as assumptions.
- "Save as preset" from the selected conditions (declarative actions through
  the regular cheat API).
- Engine support: RPG Maker MV/MZ fully; RGSS (XP/VX/VX Ace) through the RGSS
  hook with honest capability notes; Ren'Py — store variables only; NW.js —
  the inspector is unavailable (honest refusal). Capabilities (`canInspect`,
  `canPreview`, `canSimulate`, `canActivateCondition`, `canEdit`, `canRestore`,
  supported condition types) are real adapter capabilities.
- New cheat actions for MV/MZ and RGSS: `skill.learn`, `skill.forget`,
  `state.add`, `state.remove`, `equip.set`, `actor.recover`.
- Inspector HTTP API: `/api/inspector/caps|list|entity|relations|preview|check|
  activate|run-event|preset|asset`.

### Bridge and API security
- `X-OT-Hook` token: once a game hook has presented its token, bridge body
  endpoints without the header (or with a foreign token) get 403; commands
  results are matched to the game the command was issued to; OPTIONS preflight
  of bridge paths is allowed and does not require the token.
- Eval queue: a result is accepted only for an issued command id (404
  otherwise) and only from the same game (409); results are capped by a 16 MB
  budget with eviction of the oldest entries.
- Strict body reading with 413 `too_large` for JSON endpoints (inspector
  256 KB, presets/cheats 512 KB, imports 4 MB); cheat batch apply is limited
  to 200 commands of 2000 characters.
- Cheat arguments are validated before queueing; snapshot strings longer than
  4000 characters are dropped (not truncated) and the snapshot budget is
  enforced; localization rejects prototype keys and caps entries.

### Translation, hooks and performance
- Automatic background translation of all game text on launch
  (`server/autotr.js`): the task state is saved per game, an interrupted task
  resumes on the next launch, `/api/autotr/start|stop|status` and a header
  progress indicator.
- Hook latency limits: MV/MZ bridge calls 3 s (was 20 s), hook auto-start 6 s,
  overlay push coalescing, hook cache limits; RGSS `Net::HTTP` timeouts 2/4 s,
  a single overlay worker and a cache cap; Ren'Py 3 s timeout with a 4 s
  cooldown and an overlay worker; NW.js fetch timeouts.
- Batch warm-up stops on request and limits non-Google concurrency.
- Translator cache key includes the game (two games with the same line no
  longer share the promise/cache); the `gameExe` alias is honoured on every
  translate path.

### Fixes
- Code-audit fixes: xp3 MZ-prefix offset, locres v0/v1 hash, RPA-3.0 prefix,
  UE pak 64 KB blocks, IoStore cycle guards, wolf ASCII UTF-8 and bounds,
  Godot RSCC block count, `.ks` escaping, `.otbak` symlink guard, i18n no
  longer translates game data nodes, RGSS `gain_exp` arity in VX, `--launch`
  hook token, OPTIONS preflight, `/api/game/font` bridge path, NW.js hook
  token, Ren'Py hook namespace-safe helpers.

## 0.86

Release 0.86: full audit, snapshot restore without silent truncation (preview,
batches, progress, verification), honest cheat action statuses, localization
metadata and filters, safer preset import, file manager restore UI, overlay
geometry persistence, mapper conflict fixes; plus Hindi dictionary, X-OT-Hook
bridge token, per-game mapper profiles, MCenter performance and code-audit
fixes. Details: `docs/AUDIT-086.md`, `docs/REPORT-086.md`,
`docs/TEST-REPORT-086.md`, `docs/SECURITY-REPORT-086.md`,
`docs/COMPATIBILITY-086.md`, `docs/AUDIT-FIXES-087.md`, `docs/TODO-087.md`.

### Cheat history and state snapshots
- Snapshot restore no longer truncates the plan at 1200 commands
  (`restorePlan` used to `.slice(0, MAX_RESTORE)` and report success after a
  partial restore). The full plan is computed, `dryRun: true` returns the
  number of commands, their kinds and batches, and the restore runs in safe
  chunks (`RESTORE_CHUNK = 80`).
- `POST /api/cheat/snapshot/restore {async:true}` starts a background job;
  `GET /api/cheat/snapshot/restore/status?job=` reports progress
  (`done`/`total`/`applied`/`failed`), `POST .../restore/cancel` cancels after
  the current chunk. After the restore the game state is re-read and compared
  with the snapshot; mismatches and partial results are reported explicitly
  (`ok:false, partial:true`), never as a full success.
- Eval queue keeps the last 200 results instead of 50 (an 80-command restore
  batch evicted early results before they were read); a lost result is now
  reported immediately instead of a 20-second timeout.
- History entries store an explicit `status` (`ok`, `failed`, `unsupported`,
  `invalid_input`, `partial`); failed actions are never recorded as applied.
- Snapshot import sanitizes the state (types, caps, primitives only).
- UI: comparison with another snapshot, diff filter by entity type, restore
  preview with command counts, progress polling and a cancel button.

### Cheats MV/MZ and RGSS
- `/api/cheat/act` returns a uniform `status`: `ok`, `unsupported`,
  `invalid_input`, `game_not_connected`, `timeout`, `execution_error`
  (the `ok` flag is kept for compatibility).
- RGSS: unsupported actions (autosave, saveNow, saveRaw, loadRaw, lock.apply,
  lock.release, doc.apply, alwaysSpeedUp, DataEdit write, MapEx, scanLocks)
  answer `status: "unsupported"` with a reason and are never queued as fake
  hook commands. The RGSS UI hides the AutoSave and SaveRaw sections and
  disables the Load Lock Status / Apply to game buttons.
- Arguments are validated before queueing (positive id, non-negative gold and
  item counts, numeric coordinates); a disconnected game is reported at once.
- Variables editor: string variables are edited as text (a number input
  turned them into 0), numeric variables got ±1 and ±10 step buttons.

### Localization of names
- Localization entries store the entity `kind` and the source language
  (`origLang` detection); the Localization tab has a type filter.
- Hindi: the interface no longer shows an English word split as if it were a
  Hindi translation; this release also adds a built-in Hindi dictionary
  (140 phrases + 68 tokens, see Additions), unknown names fall back to the
  original or machine translation.
- Import is capped at 5000 entries; user edits keep the highest priority.

### Cheat presets
- Imported presets are created disabled (`enabled: 0`, `source: "import"`);
  the import itself never applies or executes commands.
- Copy, enable/disable and bind-to-game actions (API + UI).
- Applying a preset first requests a preview (`dryRun: true`) and shows the
  name, description, engine, binding and the command list for confirmation.

### File manager
- UI for restoring a file from `.otbak` and from the trash, file copy, and a
  "Backups and trash" list (`GET /api/fm/backups`).
- Deleted files remember their original path (`.otmeta.json` in `.trash/`)
  and are restored to their folder; old trash entries still restore to the
  game root.

### Overlay
- The overlay window geometry (position and size) is saved in
  `data/overlay.json` (`geo`) and restored on the next open, clamped to the
  visible screen area; old files without `geo` keep working. Negative `x`/`y`
  (a monitor left of or above the primary one) are kept as-is; the accepted
  range is −10000..10000.

### Mapper
- Binding conflicts are listed per conflict with "Remove" buttons for each
  conflicting action (removing a binding re-runs the conflict check).
- If the conflict check fails, the interface says so instead of claiming
  there are no conflicts.

### Security
- `POST /api/hook/hello` writes `ot_hook_ok.json` only next to an existing
  `.exe` (absolute path, `.exe`, file present); the endpoint is reachable
  from game pages (`Origin: null`), so it must not be able to create files in
  arbitrary directories.

### Version
- Version 0.86 in `package.json`, README (en/ru), CHANGELOG (en/ru) and the
  version-consistency test; Unity hook sources keep the 0.85 build version
  (hook binaries are unchanged in this release).

### Release package
- `tools/check-release.js <dir|zip> [--ver=0.86]` verifies a release package:
  required runtime components (mkxp-z, rgss-launcher, BepInEx, MelonLoader,
  UE4SS), the `package.json` version, and the absence of user data, secrets,
  backups and git history; the zip is read without extracting.


### Additions

#### Variable-name localization: Hindi dictionary
- `PHRASES` (140 entries) and `TOKENS` (68 entries) now carry `hi` translations;
  `dictLabel(name, 'hi')` composes composite names from tokens (marked doubtful for
  more than one word), unknown words still fall back to the original or machine
  translation. Existing ru/en/ja/zh behaviour is unchanged.

#### Bridge hook token (X-OT-Hook)
- `data/hook-secret` (32 random bytes, created on first start) plus `sha256(secret + exe)`
  produce a per-game token passed to hooks in `OT_HOOK_TOKEN`; MV/MZ, RGSS and Ren'Py
  hooks send it as `X-OT-Hook` (CORS allows the header). Soft enforcement: requests for
  a game without the header are allowed until its hook presents a valid token; after
  that, requests without it (or with a wrong token) get 403. Legacy 0.85 hooks and the
  NW.js page keep working.

#### Per-game mapper profiles
- `data/mappings.json` gained the `games` key (`sha1(exe)` -> bindings);
- the flat top level stays the shared table. API: `GET /api/mapper?gameExe=`,
  `POST /api/mapper {gameExe, ...}`, `removeProfile`, `import`/`export`; hooks pass
  `gameExe` when reading the table; UI has a profile selector and a delete-profile
  button. Conflicts are computed inside the selected table.

#### MCenter performance on large snapshots
- Eval queue result limit raised from 400000 to 2000000 characters: a 4000-variable
  snapshot (~275 KB) and a 20000-variable snapshot (~0.75 MB) now arrive intact
  (previously a 5000-variable game could exceed the old limit and fail with
  "snapshot is not JSON (too large?)").
- Measured in Chromium on a 0.86 stand (fake MV hook): 4000 variables — variables tab
  6.6 ms (300 rows, 3600 nodes), search 4.9-6.2 ms; 20000 variables — 5.5 ms, search
  8.2-9.1 ms; 2000 switches — 6.6 ms; 500 items — 3.4 ms. Rows are capped at
  `CC_MAX_ROWS = 300` with the "shown / total" label, so no virtualization is needed.

#### Code audit fixes (details: `docs/AUDIT-FIXES-087.md`)
- Bridge token: OPTIONS preflight and `GET /api/game/font` are open for hook pages,
  `--launch` and batch launches pass `OT_HOOK_TOKEN`, the NW.js hook sends `X-OT-Hook`,
  the Ren'Py hook avoids store-shadowed `dict`/`list`.
- Cheats/validators: `null`/empty numeric arguments are rejected instead of becoming 0;
  `__proto__` guards in doc.apply/doc.get/glossary/varloc; lock timers are released;
  eval queue honours TTL; Ren'Py queue limit is enforced; RGSS `expMult` works in VX
  (2-argument `gain_exp`); snapshot ids must be integers; preset ids are stable.
- Mapper/profile `remove` with a game exe no longer touches the shared table when the game
  has no profile; overlay geometry rejects `null` coordinates.
- Formats: `.locres` v0/v1 source-string hash; XP3 archives embedded in an MZ image;
  `mergePatchXp3` no longer drops files on read errors; RPA-3.0 prefix data; RSCC block
  count matches Godot; UE pak v8A flag and 64 KB zlib blocks; UE IoStore cycle guard;
  wolf ASCII UTF-8 detection; scn value escaping; FM `.otbak` symlink guard; `.po` CRLF.
- UI: i18n no longer translates game data/logs/overlay text (data-i18n-skip), word
  boundaries are checked on every phrase occurrence, duplicate header button handler
  removed, `toggleSession`/`btnSave` error handling, favourites filter kept while
  searching, localization tab search works, restore polling timer is cleared.
- Release hygiene: `runtime/mkxp-z/mkxp.json` (per-game generated config) is no longer
  shipped; `tools/check-release.js` rejects a package containing it.

## 0.85

Release 0.85: full project audit, localization of in-game variable names,
cheat change history and state snapshots, fallback translation engine, and
fixes for the bugs found. Details: `docs/AUDIT-085.md`, `docs/CHEATS-085.md`,
`docs/REPORT-085.md`.

### Variable name localization (new)
- All names found by cheats/scanner/editors (variables, switches, items, weapons,
  armor, actors, classes, common events, maps, Ren'Py variables) are shown in the
  interface language; original names, IDs and values never change — localization
  is stored separately (`data/varloc/<sha1(exe)>.json`).
- Built-in offline dictionary of common names (PlayerGold → "Gold", CurrentHP →
  "Current HP", etc.) for ru/en/ja/zh; works without network.
- Unknown names are translated in the background through the selected
  OpenTranslator engine (dedicated prompt, cache, queue limits); when the engine is
  unavailable the original name is shown — cheats do not depend on internet.
- Manual label/description override (highest priority), reset to original,
  localization export/import; "Localization" tab in MCenter.
- Switching the interface language updates labels (Localization tab, variable /
  switch / item / actor / map rows, Data Lock scanner, Ren'Py variables).
- New API: `GET /api/varloc`, `POST /api/varloc/batch`, `/api/varloc/translate`,
  `/api/varloc/set`, `/api/varloc/reset`, `/api/varloc/export`, `/api/varloc/import`.

### Cheats
- Change history (actions of `/api/cheat/act`, last 500) and game state snapshots
  (up to 20; variables, switches, gold, items, weapons, armor) with restore
  through standard engine commands, export/import; "History" tab in MCenter.
- RGSS: `error: ...` and `not supported` hook replies are now returned as errors
  (`ok:false`) — the UI no longer shows a false "done" (including Load Lock Status).
- MV/MZ snapshot reports active GodMode/AutoSave and actor params/states/skills
  (Param/State/Skill buttons work); RGSS — params/states/skills.
- The map selected in the list is now used by teleport (`mapId` in map.tp/tpEvent).
- Removed fake controls: FontSize (MV/MZ), AlwaysSpeedUp, Unlock Equip/Choice;
  item Lock applies to items only (weapons/armor no longer write to `_items`).
- Eval command queue: 60 s TTL (stale commands no longer clog the queue).
- `/api/cheats/apply` checks that the preset matches the game engine.
- RGSS engine detection now recognizes RPG Maker VX (`Data/Scripts.rvdata`).
- GodMode LockValue input fixed (the value is applied without toggling Lock).
- User cheat presets (`server/cheatpresets.js`, `data/cheats/presets.json`):
  create/edit/delete, category, description, favorites, enable/disable, per-game
  binding, export/import; applying checks the engine and game binding and writes
  the cheat file through the standard mechanism. "Presets" tab in MCenter.
- Snapshots are now full: all variables/switches/items are stored, including
  zeros and switched-off switches (caps 4000/4000/2000, `truncated` flag);
  restore returns the whole state (up to 1200 commands); old partial snapshots
  restore as before.
- Snapshot vs current game state diff (`POST /api/cheat/snapshot/diff`,
  `stateDiff`): differences only across variables/switches/items/weapons/armor/
  gold; "Compare with game" button and diff table in the "History" tab.
- Favorites (★) in MCenter for variables, switches, items/weapons/armor and
  actors with a "favorites only" filter (localStorage per game).
- Presets API: `GET/POST /api/cheat/presets`, `/delete`, `/export`, `/import`, `/apply`.

### Translation
- Fallback engine (`config.fallbackEngine`, selector in Settings): if the primary
  engine fails, translation goes through the fallback; retries on network/5xx
  errors (4xx are not retried).
- Deduplication of concurrent identical translation requests on the server.
- Model resolution cache for the OpenAI-compatible engine (`/models` is no longer
  requested per line), reset when settings change.
- Engine `enabled:false` flag is now respected.
- MV/MZ hooks no longer cache the original text on engine error (`error` in reply).
- Cache hits are counted in the session counter; AI context reads the right field.
- Glossary: word-boundary replacement for word-like terms (term "test" no longer
  touches "testing"; CJK/punctuation — substring as before); file reads are cached
  by mtime/size; glossary export/import (`GET /api/glossary/export`,
  `POST /api/glossary/import`) and "Export glossary"/"Import glossary" UI buttons.

### Batch translation, file manager, overlay, mapper
- Batch translation: options (`launch`, `limit`, `helloTimeoutMs`…) no longer leak
  from one `/api/batch/start` into the next; queue cancel
  (`POST /api/batch/stop`: current game stops at the next step boundary, queued
  games are cancelled), clear finished (`POST /api/batch/clear`), status history
  trimmed to 100 entries; "Stop"/"Clear list" buttons.
- File manager: copy (`POST /api/fm/copy`), restore from `.otbak` backup
  (`/api/fm/restore-backup`) and from `.trash` (`/api/fm/restore-trash`); all
  operations stay in the same sandbox with the same limits.
- Overlay: last line and visibility are persisted to `data/overlay.json` (atomic,
  survive restart); settings are re-applied on resize/DPI; `/api/overlay/topmost`
  keeps one persistent topmost process instead of spawning a new one per call.
- Mapper: binding conflict detection (`Mapper.conflicts()`: key with modifiers,
  gamepad button within a device, axis); `conflicts` field in `/api/mapper`
  responses and a warning in the "Mapper" card.

### Documentation
- `docs/AUDIT-085.md` — module audit and engine matrix.
- `docs/CHEATS-085.md` — inventory of existing cheat features, API, limitations and gaps.
- `docs/REPORT-085.md` — final work report.
- `docs/audit/` — detailed audit reports by area.

### Tests
- Added `tests/varloc.test.js`, `tests/cheathist.test.js`,
  `tests/cheatpresets.test.js`, `tests/engines-fallback.test.js`,
  `tests/release-085.test.js`, `tests/version-consistency.test.js`; extended
  `glossary`, `batch`, `fm`, `overlay`, `mapper`; full run
  `node tests/run-all.js` — 73 suites, 0 failures (67 before).

## 0.2.0

### Interface
- Sidebar navigation, one section per screen, selected game and translation button always visible
- Stricter visual style; compact library rows with a single primary action
- Added "Restart server" button in Settings → Server; the server stops when the last app window is closed
- Missing English translations added
- Completed Japanese, Chinese and Hindi translations; fixed dynamic UI strings (drop & drop dialogs, file manager units, sidebar tooltips)

### Fixed
- Removing the tool from a Unity game could permanently delete renamed originals such as `0Harmony.dll`
- Mod loaders, `_OtScripts` and a generated `mkxp.json` were left behind after removal; a game's own `Plugin.cs` could be deleted
- Font markers (`*.otsrc`) and the empty `Fonts` folder stayed behind after removal
- Unity Mono hook missed text that was set before Harmony patches were installed (now existing TMP/UI texts are swept)
- `StartWithTool.bat` / `RemoveOpenTranslator.bat` failed on Japanese or Cyrillic paths
- CI: GDC/RSCC zstd tests skip cleanly on Node 20 where built-in zstd is absent; `rsrcToRscc` reports a clear error instead of crashing
- File manager size/count units (`B/KB/MB`, `items`), root breadcrumb and the interface-language tooltip were not translated
- Removed bat files reappeared within a minute
- Any localhost port had full API access; websites could call the game bridge
- A corrupted config or library file was silently overwritten (a `.corrupt` copy is now kept)
- `--launch` was ignored when the server was already running
- Save backups made in the same millisecond merged into one
- Stretched game selector in the file manager
- Stale absolute paths in the mkxp-z config

### Removed
- Unused "original version tracker"
