# Architecture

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
| `tests/` | standalone tests, no framework (108 suites in 0.90) |

## Access rules

The API accepts its own UI (same port) and requests without `Origin`. Websites and other
localhost ports get `403`, and a non-loopback `Host` is rejected. Game hooks of version 0.90
must send `X-OT-Hook` plus `X-OT-Nonce`/`X-OT-Ts`; older hooks are allowed in compatibility
mode and listed in `/api/security/status`. Dangerous operations require `confirm:true` (and
restore/preset apply also accept a one-time `planId`); rate limits answer `429` with
`Retry-After`. The API has no user login: these checks protect against web pages and
accidental actions, not against a local process running as the same user.

All user state lives in `data/`, which is ignored by git. Known limitations and 0.91 tasks
are tracked in `docs/TODO-090.md`.
