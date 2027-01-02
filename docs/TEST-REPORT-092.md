# Test report — OpenTranslator 0.92

Date: 2 January 2027. Environment: Windows 11, Node v24.19.0, tests via `node tests/run-all.js`, clean live stand outside the release tree with a local mock translator (OpenAI `/v1/chat/completions`, reply `[RU] <text>`), port 37890. Cumulative live results for 0.89–0.92: [TEST-HISTORY-089-092.md](TEST-HISTORY-089-092.md).

## 1. Automated suites

Result: **120 passed, 0 failed** (`node tests/run-all.js`).

New in 0.92:

| Suite | Covers |
|---|---|
| `textharvest-092.test.js` | Whole-game text harvest: MV/MZ databases/maps/events/scripts, RGSS map/database Marshal strings, Ren'Py rpy/rpa, NW/Unity/Godot/Wolf fallbacks, filters/dedupe/caps. |
| `fingerprint-092.test.js` | Cache format v2, SHA-1 fingerprint of text+languages, legacy/mismatch detection, stats, invalidation modes (`stale`/`legacy`/`mismatch`/`all`), dry-run, backup and atomic rewrite. |
| `saveeditor-092.test.js` | Save editor: MV/MZ `.rpgsave`/`.rmmzsave` LZString base64 and JSON, RGSS Marshal, Ren'Py zip bundle, generic JSON; list/read/write with confirmation, backups and restore; path traversal refusal. |
| `msglog-092.test.js` | Message log store: append/dedupe/count, list/limit/cursor/since/search, stats, clear with confirm, context lookup (text/map/event). |
| `mapeditor-092.test.js` | Map editor MV/MZ: list/read/patch events/pages/conditions/triggers; dry-run, mandatory backup, atomic write, invalid coordinates/ids refused; live acts mapping; RGSS read-only notice. |
| `compat-092.test.js` | Compatibility system: engine capability tables, readiness checks, preflight/matrix, honest partial/unsupported statuses, CLI contract. |
| `ui-092.test.js` | Static UI checks: Tools sections (Saves/Cache/Compatibility), MCenter tabs (Events/Message log/Levels/Saves), script includes, i18n keys for new labels, AI timeout 300 s, security headers/CSP, modular requires. |

Updated: `async-hooks-090` and `hooks-update-090` for hook version `0.92`; `inspector-ui-087` CSS split (new 0.92 styles moved to `public/style.css` so `inspector.css` keeps only `.oti-` classes); `version-consistency` for 0.92 docs/README/changelog.

## 2. Live tests (clean stand, mock translator)

The clean stand was copied from the repository without `data/`, `.git`, tests or user data; `data/config.json` was created fresh with `engine=openai`, mock endpoint, `fromLang=en`, `toLang=ru`, `forceLocaleJa=true`, `autoTranslateOnLaunch=false`. A keepalive client held `/api/ui/hello|ping`. After each launch the game process tree and the mkxp-z runtime process were terminated.

| Project (engine) | Launch/hook | Live API checks | Result |
|---|---|---|---|
| MV project A | hook 0.92 verified in 1.5 s | `cheat/state` ok (items), msglog auto-filled (9 entries incl. real UI lines); `/api/engine/detect`, `/api/compat/check`, saves list, maps list 38, map 1 read (17×13, 2 events), event code+context, `/api/harvest/preview` (123 files, 17 326 raw), fingerprint stats | Pass (translation stream, state, maps, events, harvest) |
| MV project B (large NW.js-packaged MV copy) | hook 0.92 verified+ready in 7.5 s (`Scene_Title`) | `cheat/state` ok (map 0, 400 items, 18 actors), msglog 5 lines (Continue/Options/Credits), maps list ok, harvest 925 files / 136 508 raw, compat ok | Pass |
| MZ project | hook 0.92 verified+ready (~4.7 s total) | `cheat/state` 0.51 s (45 items), inspector caps ok, entity actor id 1: 19 parameters, children skills/states/equips/traits/immunities/class; msglog 4 lines (New Game/Continue/Options); map list 60; harvest 154 files / 34 707 raw | Pass (fixes 0.90 MZ live-state timeout) |
| RGSS1/XP project | hook 0.92 verified+ready in 3 s | `cheat/state` ok (rgss); msglog translated lines; maps list shows RGSS read-only notice; saves list 1, save read; harvest 67 files / 20 094 raw | Pass |
| RGSS2/VX project | hook 0.92 verified+ready in 3 s | msglog menu lines translated (Shutdown/Continue/New Game); `cheat/state` timeout (partial); compat ok; harvest ok | Partial |
| RGSS3/VX Ace project 1 | hook installed, verified; no `ready` after 45 s; process exited | — | Partial/fail (engine startup; see compatibility) |
| RGSS3/VX Ace project 2 | hook installed, verified; no `ready` after 30 s; black window | — | Partial |
| RGSS3/VX Ace project 3 | hook installed, verified; no `ready` after 24 s; process exited during startup (mkxp-z bitmap crash backtrace) | — | Partial/fail (outside hook) |
| Ren'Py project | hook 0.92 verified in 33 s; no `ready` within 50 s | msglog 19 lines incl. Save/Auto/Skip/History/Back (screens translated); saves list 13, save zip read ok; harvest 8 files / 20 263 raw; `/api/renpy/vars` not asserted in this run | Partial (translation + saves pass; ready not observed) |
| Unity Mono project | hook verified in 10.5 s (BepInEx, hook version 0.90) | msglog 12 lines (Cards/Screen Size/Exit Game/Media); `cheat/state` returns honest unsupported; compat ok | Pass for hook translation; no cheats by design |

Additional clean-stand API checks: `/api/ui-version` → `version: 0.92`; `/api/compat/readiness` ok with runtime flags; `/api/compat/matrix` 8 library entries; `/api/msglog/context?text=<event line>` matched 1 event (map 2, event 1, page 0, cmd index 2, code 401), related switches 0 and variables 2; `/api/trs/fingerprint` v2 stats (total 9); `/api/trs/invalidate` dry-run confirm-required; `/api/maps/read` MV editable true; `/api/maps/patch` refused without confirmation (covered by unit tests).

UI check (Chromium): main page loads, header shows `v0.92`, Overview shows version `0.92`, Tools tab renders new sections Saves / Translation cache / Compatibility with English labels after language switch; no JavaScript errors on load. MCenter new tabs (Events / Message log / Levels / Saves) are checked by `ui-092` static assertions (they require an active launched game to render live).

## 3. Issues found and fixed during 0.92 verification

1. Fingerprint stats reported all records as mismatch when called without `from`/`to` while invalidation dry-run reported fresh — fixed in `server/trs.js` and `server/routes/trs.js` (empty strings fall back to record languages).
2. New Tools subnav labels remained Russian in English UI — added missing i18n keys and labelled headings.
3. `inspector-ui-087` failed because new CSS used hex fallbacks and non-`.oti-` classes in `inspector.css` — styles moved to `public/style.css` with theme variables only.
4. Test expectations for hook version stayed at 0.91 — updated to 0.92.
5. `ui-092` regex did not account for CRLF in `i18n.js` — fixed.

## 4. Not tested / limitations

- Visual confirmation of translated quest log, skills, status, save/load and settings windows in a live game was not captured by screenshots; the mechanisms are implemented (RGSS `draw_text/_ex` + dirty refresh; MV/MZ scene refresh; Ren'Py `replace_text` + restart) and translation streams were verified, but this is not a full visual pass.
- RGSS3 full pass, RGSS2 cheats, Unity IL2CPP live run, NW.js/Godot/Wolf/KiriKiri/Unreal live runs, real LLM provider and stress runs were not performed in 0.92.
- Ren'Py `ready` was not observed on the tested project within the wait window.
- All game folders used in live tests were cleaned with `tools/remove-from-game.js` and checked afterwards; the clean stand lives outside the release package and is removed after verification.
