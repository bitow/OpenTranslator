# Architecture (0.93)

```mermaid
flowchart LR
  G[Game + hook] -- HTTP 127.0.0.1:37883 --> S[Node server]
  U[App window: public/] -- same origin --> S
  S --> E[Translation engine]
  S --> D[(data/*.json)]
```

| Path | Contents |
|---|---|
| `server/index.js` | HTTP server, API, access guard (Host/Origin), rate limit/confirm/planId integration, static files |
| `server/security.js` | token-bucket rate limit, replay/nonce cache, planId (HMAC+TTL), hook diagnostics, event journal |
| `server/engine.js` | unified engine detector: mv, mz, rgss (VX Ace/XP/VX), unity_mono, unity_il2cpp, renpy, nw, godot, wolf, krkr, ue |
| `server/launch.js` | hook installation/removal, manifest and backup rotation, safe uninstall, game launch |
| `server/launcher.js`, `appwindow.js` | application launcher/bootstrap, Edge/Chrome app window |
| `server/config.js`, `library.js`, `session.js`, `errorreport.js`, `langdetect.js` | settings, game library, session state, error reports, language detection |
| `server/trs.js`, `engines.js`, `glossary.js`, `collections.js` | translation cache, translation engines, glossary, dictionary collections |
| `server/cheatmv.js`, `cheatrgss.js`, `cheathist.js`, `cheatpresets.js`, `cheats.js` | live cheats (incl. `var.json`), history, snapshots/diff/restore (object values preserved), presets, cheat store |
| `server/varjson.js` | safe JSON validation/limits/diff for complex variables |
| `server/varloc.js` | localization of variable/item names for the UI (data/varloc/) |
| `server/gameinspector/` | inspector facade, entity model, conditions, relations, graph, why/why-map, preview, engine adapters (`adapters/` for mv, rgss, renpy, nwjs) |
| `server/gameinspector/asset.js` | inspector images: game folder and `www/`, encrypted `.rpgmvp` / `.png_` without a key |
| `server/gameinspector/graph.js` | dependency graph BFS (depth, direction, filters, limits, visited-set cycle guard) |
| `server/gameinspector/why.js` | "Why is it unavailable?" verdicts, blockers, unknown (scripts never guessed) |
| `server/autotr.js`, `batch.js` | background translation of all game text on launch (state in `data/autotr/`), batch translation |
| `server/fm.js`, `fmjournal.js` | file manager with backup protection and operation journal |
| `server/xp3.js`, `xp3write.js`, `rpa.js`, `wolf.js`, `ue.js`, `uepakwrite.js`, `ue4ss.js`, `ueiostore.js`, `uelocres.js` | archive readers/writers and Unreal tooling |
| `server/godot.js`, `godotseam.js`, `godottext.js`, `godotwrite.js`, `scn.js`, `unity.js`, `unity-il2cpp.js`, `fonts.js`, `locale.js` | engine-specific tooling: Godot PCK, KiriKiri scripts, Unity installers, font packs, locale seams |
| `server/themes.js`, `background.js`, `bgm.js`, `covers.js`, `overlay.js`, `mapper.js`, `evalmv.js`, `renpyvars.js` | UI/view/mapper/overlay services and live bridges |
| `public/app.js`, `public/index.html`, `public/style.css`, `public/inspector.css` | main UI without a build step (MCenter variables/cheats/maps, library, translation, tools, settings) |
| `public/inspector.js`, `public/graph.js` | MCenter inspector module (`window.OTInspector`) and SVG dependency graph (`window.OTGraph`) |
| `public/i18n.js`, `ui.js`, `overlay.html` | dictionary en/ru/ja/zh/hi, UI helpers, overlay window |
| `hooks/` | in-game hooks per engine (MV/MZ, RGSS, Ren'Py, NW.js, Unity, UE4SS, ...) |
| `tests/` | standalone tests, no framework (121 suites in 0.93) |

## Access rules

The API accepts its own UI (same port) and requests without `Origin`. Websites and other
localhost ports get `403`, and a non-loopback `Host` is rejected. Game hooks of version 0.90+
must send `X-OT-Hook` plus `X-OT-Nonce`/`X-OT-Ts`; older hooks are allowed in compatibility
mode and listed in `/api/security/status`. Dangerous operations require `confirm:true` (and
restore/preset apply also accept a one-time `planId`); rate limits answer `429` with
`Retry-After`. The API has no user login: these checks protect against web pages and
accidental actions, not against a local process running as the same user.

All user state lives in `data/`, which is ignored by git. Current limitations are listed in
`docs/REPORT-092.md` and `docs/COMPATIBILITY-092.md`; the older task list is `docs/TODO-090.md`.

## Glossary API (0.91)

Glossary terms are applied as post-processing on translated text (cache stores the raw
engine output). API records (documented as of 0.91 — B11):

| Request | Body | Meaning |
|---|---|---|
| `GET /api/glossary?gameExe=` | — | `{global, game, merged}`; without `gameExe` only `global` |
| `POST /api/glossary` | `{gameExe?, term, replacement}` | add/update a term; `term` is trimmed, empty `term` or empty `replacement` → `400` (use `/remove` to delete) |
| `POST /api/glossary/remove` | `{gameExe?, term}` | delete a term: `{ok}` |
| `POST /api/glossary/batch` | `{gameExe, find, replace}` | replace `find` with `replace` in cached translations (`dst`) of the game; `{changed}` |
| `GET /api/glossary/export?gameExe=` | — | `{version, scope, terms}` document |
| `POST /api/glossary/import` | `{confirm:true, gameExe?, terms?|data?}` | import document (`{термин: замена}` or `{version,scope,terms}`); empty keys ignored |

`gameExe` selects a per-game file (`<sha1(exe)>.json`); game terms override global ones
when merged. `replacement` is the replacement string for `term` (word-boundary aware
`apply`); it is required to be non-empty on `POST /api/glossary`.

## Game covers storage (0.91, B7)

`GET /api/library` no longer returns base64 covers: bytes live in `data/covers/<id>.<ext>`
(MIME sniffed: png/jpg/webp/gif; ≤2.5 MiB), record fields are `coverFile` and `coverRev`,
and the API projection adds `coverUrl`. Old `GET /api/cover?id=…` still works as a
compatible alias; the new endpoint is `GET /api/library/cover/<id>` (`?meta=1` returns JSON
without bytes, `ETag`/`If-None-Match` supported). Migration from the old `library.json`
runs at startup: `library.json.otbak` backup, extraction, stub filtering (icons/1×1/thin
banners), record-id verification and rollback on mismatch. `POST /api/library/cover` and
`POST /api/library/cover-url` still accept the old request bodies and store files.

## Archive text decoding (0.91, B8)

`/api/fm/archive/read` decodes text automatically: strict UTF-8, then Shift-JIS, EUC-JP,
GB18030 (with CJK/kana heuristic); `?encoding=` forces a decoder. Binary entries stay
`binary:true, text:null`; `?mode=base64` returns original bytes. `.pak` files are classified
by signature: UE Pak footer magic `0x5A6F12E1` (`'ue'`), Chromium DataPack header v5
`05 00 00 00 01 00 00 00` / locale paths (`'chromium'`, hidden from `archives` and answered
`unsupported` on explicit open), otherwise `'unknown'` (corrupt on open, hidden from list).

## Classic RGSS scripts compatibility (0.91, B1)

`server/rgssscripts.js` reads `Data/Scripts.rxdata` (RGSS1) / `Data/Scripts.rvdata` (RGSS2)
as Ruby Marshal 4.8 (`[id, name, zlib(code)]` entries), unpacks each script, rewrites Ruby
1.8 grammar that Ruby 3.1 rejects (`Foo.new (a, b)` → `Foo.new(a, b)`, `rand (x)`, `def x= (v)`,
the same inside `eval("...")` strings, and `for name in self.class.constants` → `constants`),
and writes a side-by-side copy `Data/Scripts.ot.<ext>`; the original file is never changed.
`server/launch.js` points `OtGame.ini` (`Scripts=`) at the copy when present. The transform is
idempotent (rebuilds only when the source is newer), and tested by `tests/rgss2-scripts-091.test.js`.

## Translation scheduler (0.91, B6/F2-07)

`server/sched.js` (`Scheduler`) limits simultaneous translation work: engine key (default 8,
`translateMaxConcurrent`) and per-game key (default 4, `translateMaxPerGame`); priority is
live(0) > autotr(1) > batch(2), FIFO within a priority. `translateForGame` runs the provider
call through `trSched.run(limits, fn, {signal, prio})`; `AbortSignal` cancels queued jobs
(AbortError, job never runs) and rejects an active job immediately while its slot is released
only when `fn` settles. The TRS buffer keeps a reverse index `dst→src`: a string already
emitted as a translation is returned as pass-through (`cached: true, passthrough: true`)
without calling the provider, preventing `[RU] [RU] …` chains. Autotr uses the google batch
path (`translateBatchForGame`, 25 strings per request) when the engine is google.

## 0.92 modular server and new modules

Version 0.92 keeps `server/index.js` as the HTTP entry point and moves domain routes into independent modules registered before the main `/api/` handler (`server/routes/index.js` `createRoutes(ctx)`; a module error returns JSON 500 without crashing the server):

| Route module | Endpoints |
|---|---|
| `server/routes/trs.js` | `GET /api/trs/fingerprint`, `POST /api/trs/invalidate` |
| `server/routes/compat.js` | `GET /api/compat/check`, `/preflight`, `/matrix`, `/readiness`, `/api/harvest/preview` |
| `server/routes/saves.js` | `/api/saves/list`, `/read`, `/write`, `/backups`, `/restore` |
| `server/routes/msglog.js` | `GET /api/msglog`, `/stats`, `/context`; `POST /api/msglog/clear` |
| `server/routes/events.js` | `GET /api/events/code` (with `translate=1`), `/api/events/context` |
| `server/routes/mapeditor.js` | `/api/maps/list`, `/read`, `/patch`, `/live-acts` |

Modules and UI:

- `server/textharvest.js` — whole-game text collection (MV/MZ databases/maps/events/scripts, RGSS Marshal strings, Ren'Py rpy/rpyc/rpa, other engines' fallbacks); used by automatic translation, export and language detection.
- `server/fingerprint.js` + `server/trs.js` — cache record format v2 with `v:2` and `fp` (SHA-1 of text, from, to, record version), legacy/mismatch classification, invalidation with backup.
- `server/saveeditor.js` + `server/lzstring.js` — save list/read/write for MV/MZ (`.rpgsave`/`.rmmzsave`, LZString base64/JSON), RGSS Marshal, Ren'Py zip and generic JSON, with backups and restore.
- `server/msglog.js` — per-game message log `data/msglog/<sha1>.jsonl`, appended by `/api/game/translate` (src/dst, engine, languages, optional mapId/eventId/page/cmdIndex).
- `server/eventctx.js` — event code translation/context: maps events to pages/commands, related switches/variables, message log context; `translateForGame` optional dependency.
- `server/mapeditor.js` — MV/MZ map read/patch validation, dry-run, mandatory backup, atomic write; RGSS read-only notice; live actions mapping.
- `server/compat.js` — capability matrix per engine, readiness/preflight checks, library matrix; honest `partial`/`unsupported` statuses.
- `public/msglog.js`, `public/events.js`, `public/mapeditor.js`, `public/saveeditor.js`, `public/compat.js`, `public/fingerprint.js` — UI modules mounted by MCenter/Tools.
- Security: `sendJson` and static responses add `nosniff`, `no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy` and CSP for HTML; see `docs/SECURITY-REPORT-092.md`.

## 0.92 translation of directly drawn window text

- RGSS: `hooks/rgss/ot_hook.rb` wraps `Window_Base#draw_text` / `draw_text_ex` (cache hit → translated string; miss → background queue) and marks `GENERIC_DIRTY` on translation; `Window_Base#update` refreshes windows that have `refresh` (throttled), covering quest logs, skills, status, save/load and settings windows.
- MV/MZ: `hooks/mv/ot_hook.js` calls `scheduleSceneRefresh()` after a translation arrives to re-render scene windows drawing via `Bitmap.drawText` without `refresh`.
- Ren'Py: `config.replace_text` enqueues untranslated screen text and restarts the interaction when the answer arrives.

## 0.93 audit hardening (changes over 0.92)

- **HTTP perimeter:** bridge requests with `Origin: null`, foreign localhost origin or browser `Sec-Fetch-Site: cross-site|same-site` require a valid `X-OT-Hook` (+ nonce/ts for 0.90+ hooks) and do not use the legacy no-token path; other routes are closed for them. `chrome-extension://` stays a game context.
- **Confirmation plans:** `planId` is mandatory and single-use for `POST /api/cheat/snapshot/restore`, `POST /api/cheat/presets/apply` and `POST /api/inspector/activate` (bound to op/exe/payload/target, TTL 60 s). `server/gameinspector` no longer has a no-plan activation path; the UI obtains plans via dry-run (`public/app.js`, `public/inspector.js`).
- **Eval Bridge:** `config.devMode` (default `false`) gates `POST /api/mv/eval`; attempts are written to the security journal; the UI has an explicit toggle and warning (execution is not sandboxed).
- **Data integrity:** `server/cheathist.js` uses strict game IDs (`Number.isSafeInteger`, 1..1_000_000), strict counts, boolean parsing, preserves null variables, recognizes explicit vs foreign self-switch shapes, reports `truncated`/`omitted` and partial restores; RGSS snapshots carry `truncated`; `server/index.js` classifies act results (`classifyActResult`).
- **Scheduler:** `server/sched.js` supports `maxQueue` (default 2000, 429 rejection), `dedupeKey` and cancellation.
- **TRS cache:** `trs.invalidate` flushes pending writes, then drops the in-memory buffer after removing entries.
- **File manager:** atomic write uses `fsync` before `rename`.
- **UI:** CSP allows loopback ports and Steam CDN images; data panels carry `data-i18n-skip`; save editor/map editor/events fixes.
- New test suite `tests/audit-093.test.js` covers these contracts.
