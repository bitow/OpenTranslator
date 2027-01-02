# Engine compatibility matrix — OpenTranslator 0.93

Date: 2 January 2027. **0.93 is an audit/hardening release: live game launches were not re-run in 0.93.** The matrix below carries the 0.92 live results (unit/integration tests 120 suites + live launches on game copies, see [TEST-HISTORY-089-092.md](TEST-HISTORY-089-092.md)); in 0.93 automated suites are 121 passed. Hook protocol is unchanged; hook version strings are 0.93. A `verified` hook is not treated as proof of a full pass. Machine-readable checks: `/api/compat/check`, `/api/compat/preflight`, `/api/compat/matrix`, `/api/compat/readiness`; CLI: `node tools/compat-check.js`.

Legend: **SUPPORTED** — verified by tests and live run; **PARTIAL** — works with listed limitations; **EXPERIMENTAL** — installed/tested but stability or coverage is limited; **UNSUPPORTED** — not implemented.

## Overall status (matches README)

| Engine | Status |
|---|---|
| RPG Maker MV | Supported |
| RPG Maker MZ | Supported |
| RPG Maker VX Ace | Partially supported |
| RPG Maker XP | Partially supported |
| RPG Maker VX | Partially supported |
| Unity Mono | Experimental |
| Unity IL2CPP | Experimental |
| Ren'Py | Partially supported |
| NW.js / HTML | Partially supported |
| Tauri / WebView2 | Partially supported |
| Godot | Experimental |
| Wolf RPG | Experimental |
| KiriKiri / KAG3 | Experimental |
| Unreal Engine 4/5 | Experimental |

The overall status combines the capability rows below; an engine can have a working hook while lacking the inspector or cheats.

| Capability / engine | MV | MZ | RGSS1 (XP) | RGSS2 (VX) | RGSS3 (VX Ace) | Ren'Py | NW.js | Unity Mono | Unity IL2CPP | Godot | Wolf RPG | KiriKiri | UE 4/5 | Other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Launch | SUPPORTED | SUPPORTED | SUPPORTED (mkxp-z, Ruby-compat shim) | SUPPORTED (mkxp-z + script rewrite) | PARTIAL (mkxp-z; some games fail to reach a scene) | SUPPORTED | SUPPORTED | SUPPORTED | EXPERIMENTAL | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED |
| Runtime hook (`verified`) | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | PARTIAL (verified; ready not guaranteed) | SUPPORTED | SUPPORTED | SUPPORTED (BepInEx, hook build 0.93) | EXPERIMENTAL (MelonLoader, .NET 6) | UNSUPPORTED | offline | offline | UE4SS (UMG) | UNSUPPORTED |
| Live translation | SUPPORTED | SUPPORTED | PARTIAL (menus/dialogues; visual dialogue run not re-captured) | PARTIAL (menu verified) | PARTIAL | SUPPORTED (dialogue + screens via `config.replace_text`) | SUPPORTED | PARTIAL (UI text) | EXPERIMENTAL | offline | offline | partial (loose scripts) | partial | UNSUPPORTED |
| Quests / skills / status / save-load / settings translation | SUPPORTED (cache + `scheduleSceneRefresh` on `drawText` windows) | SUPPORTED (same hook) | PARTIAL (`Window_Base#draw_text/_ex` cache + refresh) | PARTIAL (same) | PARTIAL | SUPPORTED (screen text via `config.replace_text`) | PARTIAL (DOM hook) | PARTIAL | EXPERIMENTAL | — | — | — | — | — |
| Whole-game harvest | SUPPORTED (data/maps/scripts; 123–925 files in live projects) | SUPPORTED (154 files live) | SUPPORTED (67 files live) | SUPPORTED | SUPPORTED (Marshal strings) | SUPPORTED (rpy/rpyc/rpa) | SUPPORTED | PARTIAL (assets/meta) | PARTIAL | PARTIAL (pck text) | PARTIAL | PARTIAL | PARTIAL (pak/locres) | fallback `.ks`/MV JSON |
| Inspector / entity model | SUPPORTED | SUPPORTED | PARTIAL | PARTIAL | PARTIAL | PARTIAL (store variables) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |
| Live cheats / state snapshot | SUPPORTED | SUPPORTED | PARTIAL | PARTIAL (state timed out on one live project) | PARTIAL | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |
| Save editor | SUPPORTED (LZString base64 / JSON) | SUPPORTED (LZString base64 / JSON) | SUPPORTED (Marshal read; write with backup) | SUPPORTED | SUPPORTED | SUPPORTED (zip bundle) | generic JSON | generic JSON | generic JSON | generic JSON | generic JSON | generic JSON | generic JSON | generic JSON |
| Level editor | SUPPORTED (read/patch with backup) | SUPPORTED (read/patch with backup) | read-only + live move/teleport | read-only + live move/teleport | read-only + live move/teleport | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED |
| Message log / event context | SUPPORTED | SUPPORTED | PARTIAL (log + text search) | PARTIAL | PARTIAL | PARTIAL (log; no event model) | PARTIAL | PARTIAL | PARTIAL | — | — | — | — | — |
| Translation cache fingerprint/invalidation | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED |
| Compatibility check | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED | SUPPORTED |

## RGSS notes (0.92)

- RGSS hooks add translation of arbitrary `Window_Base#draw_text`/`draw_text_ex` text (from cache; misses are queued) and refresh windows when translations arrive, aimed at quest logs, skills, status, save/load and settings windows.
- RGSS1/XP and RGSS2/VX rely on the Win32API/Ruby compatibility shims and (for VX) an automatically rewritten `Scripts.ot.rvdata`; originals are untouched.
- RGSS3/VX Ace remains **partial**: on live 0.92 tests hooks installed and `verified`, but none of the three RGSS3 projects reached `ready` (one exited during mkxp-z startup with a bitmap/Ruby crash, two stayed at boot). RGSS map files are not decoded by the built-in Marshal reader; the level editor is read-only with live actions there.
- RGSS2 live `cheat/state` timed out on one tested project while translations worked; treat RGSS cheats as partial.

## MV/MZ notes (0.92)

- `scheduleSceneRefresh()` re-renders scene windows that draw text via `Bitmap.drawText` after translations arrive (quests, skills, status, save/load, settings) without restarting the message window.
- Live 0.92: MV hook verified+ready, `cheat/state` ok (400 items / 18 actors on the large project), `msglog` + context found event page/command, switches and variables; MZ hook verified+ready, `cheat/state` 0.51 s; maps read/list and event code/context work; harvest covers database + maps/events.

## Ren'Py notes (0.92)

- `config.replace_text` now enqueues any untranslated screen/UI string into the live translation queue and calls `restart_interaction` when the answer arrives, so menus, save/load and preferences screens get translated. Live msglog showed main-menu strings translated (Save/Auto/Skip/History/Back).
- `ready` was not observed within ~50 s on a slow live project; the hook remained verified and translations continued.

## Unity notes (0.92)

- Unity Mono: BepInEx hook (build version 0.90) verified live, menu text translated. No inspector, cheats or snapshots.
- Unity IL2CPP: MelonLoader + .NET 6; tested by unit/integration suites only in 0.92; live runtime not confirmed. First launch is slow (Cpp2IL/Il2CppAssemblies, 20–120 s).

## Known limitations

- RGSS3 stability depends on the individual game/mkxp-z; RGSS map editing is read-only; RGSS2 cheats partial.
- Save editor writes only formats it can safely parse; unsupported/corrupt files are reported read-only and never overwritten.
- Level editor patches are applied to the map JSON file and take effect after re-entering the map/restarting the game; live actions affect the running game only.
- Generic JSON save support is best-effort (read/edit JSON only where a save is plain JSON); Ren'Py/RGSS/MV/MZ have dedicated codecs.
- Message log context relies on matching translated text to event commands (MV/MZ); engines without an event model show the log without event context.
