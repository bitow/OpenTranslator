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
| `server/index.js` | HTTP server, API, static files |
| `server/launch.js` | hook installation and removal, game launch |
| `server/trs.js`, `engines.js`, `glossary.js` | cache, engines, glossary |
| `server/cheatmv.js`, `cheatrgss.js`, `cheathist.js` | live cheats, change history and state snapshots (full state + diff) |
| `server/cheatpresets.js` | user cheat presets (data/cheats/presets.json) |
| `server/varloc.js` | localization of variable/item names for the UI (data/varloc/) |
| `server/gameinspector/` | game object inspector: entity model, conditions, relations, preview, engine adapters (`adapters/`) |
| `server/gameinspector/asset.js` | inspector images: game folder and `www/`, encrypted `.rpgmvp` / `.png_` without a key |
| `server/autotr.js` | background translation of all game text on launch (state in `data/autotr/`) |
| `public/inspector.js` | MCenter "Inspector" tab module (`window.OTInspector`) |
| `public/` | UI without a build step (`ui.js` is the shell) |
| `hooks/` | in-game hooks per engine |
| `tests/` | standalone tests, no framework |

## Access rules

The API accepts its own UI (same port) and requests without `Origin`. Game hooks may call only the bridge endpoints. Websites and other localhost ports get `403`, and a non-loopback `Host` is rejected.

All user state lives in `data/`, which is ignored by git.
