# Test results 0.89 → 0.92 (cumulative)

Scope: what was actually verified on real game copies (live runs) for versions 0.89, 0.90, 0.91 and 0.92. Game titles are intentionally omitted; only engine types, volume and what worked are listed. Unit/integration suites are counted separately per version. Live tests were run on game copies outside the release tree with a local mock translator (`OpenAI /v1/chat/completions`, reply `[RU] <text>`); original game folders were cleaned afterwards.

## Summary by version

| Version | Projects tested live | Engines (projects) | Unit/integration suites |
|---|---:|---|---|
| 0.89 | 5 | MV 1, MZ 1, RGSS3/VX Ace 1, Ren'Py 1, NW.js 1 | 98 passed |
| 0.90 | 5 | MV 1, MZ 1, RGSS3/VX Ace 1, Ren'Py 1, NW.js 1 | 108 passed |
| 0.91 | 6 | RGSS1/XP 1, RGSS2/VX 1, RGSS3/VX Ace 1, MV 1, MZ 1, Tauri/WebView2 1 | 113 passed |
| 0.92 | 8 | MV 2 (one NW.js-packaged MV), MZ 1, RGSS1/XP 1, RGSS2/VX 1, RGSS3/VX Ace 3, Ren'Py 1, Unity Mono 1 | 120 passed |
| **Total** | **24 project-runs** (unique titles are fewer: some titles repeat between versions) | 9 engine variants | — |

Notes: 0.92 counts three RGSS3 projects: on all three the hook was installed and reported `verified`; one reached no `ready` state before the process exited (engine/mkxp-z startup limitation), two stayed at boot without `ready`. They are counted as tested projects with a partial result, not as full passes. Saves were checked live on projects that had saves; the 0.92 save editor also has unit coverage for MV/MZ/RGSS/Ren'Py formats.

## 0.89 — what worked

- Unit/integration: 98 passed, 0 failed.
- Live (5 projects): MV, MZ, RGSS3/VX Ace, Ren'Py, NW.js.
  - MV/MZ/RGSS3/Ren'Py: translation pipeline and automatic background translation; cheat/state snapshot on MV/MZ/RGSS3; MV preset apply, live variable set and `mv/eval`; inspector on MV/MZ/RGSS3; Ren'Py variables endpoint.
  - NW.js: hook hello (DOM text hook); no automatic pre-translation (engine not extracted).
- Not tested live in 0.89: RGSS1/XP, RGSS2/VX, Unity Mono/IL2CPP, Unity runtime hooks, Godot, Wolf RPG, KiriKiri, Unreal.

## 0.90 — what worked

- Unit/integration: 108 passed, 0 failed.
- Live (5 projects): MV, MZ, RGSS3/VX Ace, Ren'Py, NW.js.
  - MV: hook verified; autotr 1723/1723 lines, trs cache 1724; `cheat/state` 200 variables; snapshot → `var.set` → restore verified; inspector caps/actor (19 params, params breakdown, 12 traits)/skill/state/item/map; graph 82/81 and map 3/2; why/why-map; `mv/eval` new game; run-event; `skill.learn`/`state.add`/`actor.set`.
  - MZ: launch, hook verified, live engine `mz`, `cheat/state` 200 variables, inspector caps.
  - RGSS3/VX Ace (mkxp-z): launch, hook verified, `cheat/state` 80 variables, inspector caps.
  - Ren'Py: launch, hook verified, `/api/renpy/vars` 27 variables, inspector caps.
  - NW.js: launch, hook hello verified, inspector honestly reports unsupported.
- Not tested live in 0.90: XP/VX, Unity Mono/IL2CPP, Godot, Wolf, KiriKiri, Unreal.

## 0.91 — what worked

- Unit/integration: 113 passed, 0 failed.
- Live (6 projects): RGSS1/XP, RGSS2/VX, RGSS3/VX Ace, MV, MZ, Tauri/WebView2.
  - RGSS1/XP: launch; hook verified + ready; game window without error dialog; `cheat/state` ok; inspector (actors/maps/variables/switches); `mv/eval` ok; Ruby 1.8→3.1 script copy (13 replacements) used.
  - RGSS2/VX: automatic script rewrite (615 replacements in 7 scripts); hook verified + ready; `cheat/state` ok; inspector; `mv/eval` ok; title/menu shown translated (`[RU] New Game`, single prefix).
  - RGSS3/VX Ace: hook verified + ready (Ruby 3.1.3); `cheat/state` ok; inspector actors/maps/variables/switches; title screen rendered.
  - MV: hook ready; menu translated with a single prefix; cache without `[RU] [RU]` chains.
  - MZ: legacy MTool hook disabled with backup; hook ready; `cheat/state` 0.38 s; `mv/eval` 0.31 s.
  - Tauri/WebView2: game starts, but embedded web assets ignore the HTML hook — 0.91 does not install a hook and warns; game files restored.
  - Library migration on a real 1229-entry library: 598 covers → 473 files, 125 stubs, 65.3 MB → 298 KB, backup kept.
- Not tested live in 0.91: long 20 000+ line run with a real provider, several games simultaneously, multi-hour run, server restart under load, Unity IL2CPP, Godot, Wolf, KiriKiri, Unreal.

## 0.92 — what worked

- Unit/integration: 120 passed, 0 failed (includes `textharvest-092`, `fingerprint-092`, `saveeditor-092`, `msglog-092`, `mapeditor-092`, `compat-092`, `ui-092`).
- Live (8 projects): MV 2, MZ 1, RGSS1/XP 1, RGSS2/VX 1, RGSS3/VX Ace 3, Ren'Py 1, Unity Mono 1.
  - **MV (2 projects)**: hook verified (`0.92`), ready (Scene_Title); `cheat/state` ok (up to 400 items / 18 actors on the large project); inspector entity actor with parameters (19) and children skills/states; map list/read (38–60+ maps) and event code/context; whole-game harvest (925 files, 136 508 raw strings, 2000 kept at preview cap; 17 326 raw / 2000 kept at preview cap for the smaller one); message log auto-filled with original + translation, context lookup found the event (page/command), switches (18 named) and related variables; `/api/trs/fingerprint` v2 stats; compatibility check ok.
  - **MZ**: hook verified + ready (`Scene_Title`); `cheat/state` in 0.51 s (fixes the 0.90 MZ live-state timeout); actor entity with 19 parameters and skills/states children; map list 60, one map read with events; harvest 154 files / 34 707 raw strings; msglog entries (New Game/Continue/Options); compat ok.
  - **RGSS1/XP**: hook verified + ready in ~3 s; `cheat/state` ok; message log has translated lines; harvest 67 files / 20 094 raw strings (maps/database); save list found 1 save, save editor read it; compat ok.
  - **RGSS2/VX**: hook verified + ready in ~3 s; menu lines translated (`Shutdown`/`Continue`/`New Game` in msglog); `cheat/state` timed out on this project (partial result); harvest ok; compat ok.
  - **RGSS3/VX Ace (3 projects)**: hooks installed and `verified`; on all three the game did not reach `ready` during the wait (one process exited during mkxp-z startup with a Ruby/bitmap crash, two stayed at boot black window without a scene) — translation/state via API not confirmed; maps API reports RGSS maps not decodable by the built-in Marshal decoder (read-only notice). Recorded as partial/unsupported, not counted as working.
  - **Ren'Py**: hook verified (`0.92`); screen/menu translation works (msglog: Save/Auto/Skip/History/Back, 19 lines); save list 13 saves, save editor read a Ren'Py save zip; harvest 8 files / 20 263 raw strings; `ready` was not reported within ~50 s.
  - **Unity Mono**: hook verified (hook build version 0.90, BepInEx); menu text translated via hook (msglog 12 lines: Cards/Screen Size/Exit Game/Media); `cheat/state` unsupported for Unity (honest message); compat ok.
- Live API checks in 0.92 (same clean stand): `/api/compat/readiness`, `/api/compat/check`, `/api/compat/matrix` (8 library entries), `/api/maps/read|list`, `/api/events/code|context`, `/api/msglog|context`, `/api/saves/list|read`, `/api/trs/fingerprint`, `/api/trs/invalidate` (dry-run), `/api/harvest/preview`, `/api/ui-version` (`0.92`). UI: Tools sections Saves / Translation cache / Compatibility render in English, header badge `v0.92`, no JavaScript errors on load; MCenter tabs Events / Message log / Levels / Saves are pinned by the `ui-092` static suite (live rendering requires a launched game); unit suite 120 passed.
- Not confirmed live in 0.92: RGSS3 full pass (see above), visual check of translated quest log/skills/status/save/load/settings menus in-game (implemented in hooks: RGSS `Window_Base#draw_text/_ex` + dirty refresh, MV/MZ scene refresh; checked by code and live translation stream, no screenshot of those menus), Unity IL2CPP, NW.js, Godot, Wolf RPG, KiriKiri, Unreal, real LLM provider (mock translator used), long stress run.

## Caveats

- Live percentages from parallel smoke runs are not used; all results above are from individual launches with `verified:true` and `version:0.92` checked in `/api/security/status`.
- A hook `verified:true` is not a proof of a full pass: RGSS3 shows the difference (`verified` but not `ready`).
- RGSS3 compatibility with mkxp-z depends on the individual game's scripts/graphics (one project hit a mkxp-z bitmap crash unrelated to the hook); treat RGSS3 as partial.
