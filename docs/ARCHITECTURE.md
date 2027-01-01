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
| `server/index.js` | HTTP server, API, access guard, rate limit/confirm/planId integration, static files |
| `server/security.js` | token-bucket rate limit, replay/nonce cache, planId (HMAC+TTL), hook diagnostics, event journal |
| `server/engine.js` | unified engine detector: mv, mz, rgss (VX Ace/XP/VX), unity_mono, unity_il2cpp, renpy, nw, godot, wolf, krkr, ue |
| `server/launch.js` | hook installation/removal, manifest and backup rotation, safe uninstall, game launch |
| `server/trs.js`, `engines.js`, `glossary.js`, `collections.js` | cache, translation engines, glossary, dictionary collections |
| `server/cheatmv.js`, `cheatrgss.js`, `cheathist.js` | live cheats (incl. `var.json`), history, snapshots/diff/restore (object values preserved) |
| `server/varjson.js` | safe JSON validation/limits/diff for complex variables |
| `server/cheatpresets.js` | user cheat presets (data/cheats/presets.json) |
| `server/varloc.js` | localization of variable/item names for the UI (data/varloc/) |
| `server/gameinspector/` | inspector facade, entity model, conditions, relations, graph, why/why-map, preview, engine adapters (`adapters/`) |
| `server/gameinspector/asset.js` | inspector images: game folder and `www/`, encrypted `.rpgmvp` / `.png_` without a key |
| `server/gameinspector/graph.js` | dependency graph BFS (depth, direction, filters, limits, cycle guard) |
| `server/gameinspector/why.js` | "Why is it unavailable?" verdicts, blockers, unknown (scripts never guessed) |
| `server/autotr.js` | background translation of all game text on launch (state in `data/autotr/`) |
| `server/fm.js`, `fmjournal.js`, `xp3.js`, `rpa.js`, `wolf.js`, `ue*.js` | file manager, backup protection, journal, archive readers/writers |
| `server/batch.js`, `scn.js`, `godot*.js`, `unity*.js` | batch pre-translation and engine-specific tooling |
| `server/themes.js`, `background.js`, `bgm.js`, `covers.js`, `overlay.js`, `mapper.js`, `fonts.js`, `locale.js` | UI/view/mapper/font/overlay services |
| `server/renpyvars.js`, `evalmv.js`, `cheats.js`, `session.js` | live bridges, queues, cheat store, session stats |
| `public/inspector.js`, `public/graph.js` | MCenter inspector module (`window.OTInspector`) and SVG dependency graph (`window.OTGraph`) |
| `public/` | UI without a build step (`ui.js` is the shell, `i18n.js` dictionary en/ru/ja/zh/hi) |
| `hooks/` | in-game hooks per engine (MV/MZ, RGSS, Ren'Py, NW.js, Unity, UE4SS, ...) |
| `tests/` | standalone tests, no framework (108 suites in 0.90) |

## Access rules

The API accepts its own UI (same port) and requests without `Origin`. Game hooks may call only the bridge endpoints. Websites and other localhost ports get `403`, and a non-loopback `Host` is rejected. Hooks of version 0.90 must send `X-OT-Hook` plus `X-OT-Nonce`/`X-OT-Ts`; older hooks are allowed in compatibility mode and listed in `/api/security/status`. Dangerous operations require `confirm:true` (and optionally a one-time `planId`); rate limits answer `429` with `Retry-After`.

All user state lives in `data/`, which is ignored by git.
