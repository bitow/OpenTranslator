# OpenTranslator

[![Version](https://img.shields.io/badge/version-0.90-blue)](CHANGELOG.md)
[![Latest release](https://img.shields.io/github/v/release/bitow/OpenTranslator?display_name=tag)](https://github.com/bitow/OpenTranslator/releases/latest)
[![License](https://img.shields.io/github/license/bitow/OpenTranslator)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6)](#installation)
[![Tests](https://github.com/bitow/OpenTranslator/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/bitow/OpenTranslator/actions/workflows/ci.yml)

Local, open-source game translator for Windows. It launches a game with a small hook, translates dialogue and menus on the fly, caches translations per game, and adds an in-game data inspector for RPG Maker and part of the RGSS family.

Version **0.90** · [Releases](https://github.com/bitow/OpenTranslator/releases) · [Changelog](CHANGELOG.md) · [Documentation](#documentation) · [Русская версия](README.ru.md)

Status: active development; 0.90 is the latest release (1 January 2027), 0.91 tasks are listed in [docs/TODO-090.md](docs/TODO-090.md).

## Overview

OpenTranslator is more than a text translator. A small hook inside the running game sends text to a local server; the game shows the original immediately and receives the translation asynchronously, while results are cached per game for later runs. On top of that, MCenter inspects and edits game data: characters, skills, states, items, maps and events (conditions, availability analysis, dependency graph), plus live variables, snapshots with diff/restore and a file manager with verified backups.

The server listens on `127.0.0.1` only, has no npm dependencies, no telemetry and no auto-updates.

## Features

1. **Automatic game text translation** — free Google endpoint or any OpenAI-compatible server (LM Studio, Ollama, DeepSeek, …), optional fallback provider with retries; per-game cache, dictionary editor, glossary, import/export; batch translation of many games; automatic background translation of all game text on launch (interrupted tasks resume).
   - *Limits:* the Google endpoint is unofficial and may be rate-limited; the main translation path in hooks is asynchronous, but some startup helpers (bridge ping/hello, mapper config) still wait synchronously with short timeouts; there is no central priority scheduler between live, auto and batch translation; cache entries have no TTL or garbage collection.
2. **Game engine support** — one detector for RPG Maker MV/MZ, XP/VX/VX Ace (RGSS), Unity Mono and IL2CPP, Ren'Py, NW.js, Godot, Wolf RPG, KiriKiri and Unreal Engine; hooks for MV/MZ, RGSS (via mkxp-z), Ren'Py, NW.js and Unity; offline data/patch paths for Godot, Wolf RPG, KiriKiri and Unreal. See the [compatibility table](#engine-compatibility).
3. **MCenter and game data exploration** — characters, skills, states, items, maps and events with pages, graphics, commands, condition analysis (switch, variable, self switch, item, actor, gold, level, skill, state), preview and safe event-page launch. Full support for RPG Maker MV/MZ, partial for RGSS, store variables only for Ren'Py; NW.js and engines without an adapter return an honest "unsupported".
   - *Limits:* RGSS adapters are partially verified; no adapter exists for Unity, Godot, Wolf RPG, KiriKiri or Unreal; entity data classes currently report `game`, `calculated` and `unknown`; the `assumed`/user/pending classes are not populated yet.
4. **Character and entity inspector** — level, experience, HP/MP/TP, base and final parameters with a base / equipment / state / buff breakdown, class, skills, states, equipment slots, traits, immunities and learnable skills with learn conditions; skills, states and items with their fields and original data.
   - *Limits:* the breakdown is engine-specific for MV/MZ; RGSS relations are resolved by name and partially verified; history matching for map, class and common-event entries is incomplete; some fields are available in the API but not shown in the UI.
5. **Map and event analysis** — "Why is it unavailable?" verdicts (`available` / `blocked` / `unknown`), blockers, active/inactive pages, switch/variable/self-switch/item/actor conditions; script conditions are reported as `unknown`, never guessed; activation plan with confirmation, snapshot and re-check; event-page run with confirmation and re-check.
   - *Limits:* the event editor is read-only: adding, editing or deleting pages and commands, movement-route simulation, map transitions and undo from the card are **not implemented**; only condition activation and event-page launch change live state.
6. **Dependency graph** — interactive SVG graph (`GET /api/inspector/graph`), pan/zoom, search, filters, depth 0–4, node expansion, edge certainty (`exact` / `assumed` / `unknown`), limits of 400 nodes and 600 edges, truncation indicator, reverse search over MV/MZ data usages.
   - *Limits:* the `cycles` field is currently always `false` (cycles are prevented by the visited set); the graph is recomputed per request without caching; reverse search is MV/MZ only.
7. **Snapshots and restore** — full state snapshots with change history, snapshot-vs-game diff, restore with re-check; pre-change snapshots are created automatically before restore, preset apply, cheat apply and mass map actions; one-time `planId` (60 s TTL) is used for restore and preset apply; inspector activation has its own one-time plan.
   - *Limits:* MV/MZ snapshots include object variables and self switches; RGSS snapshots contain primitives only and no self switches; Ren'Py has a live variable snapshot but no restore; other engines have no snapshots.
8. **File manager** — sandboxed per-game browsing and editing, verified backups (sidecar size/SHA-256, atomic restore, immutable first `.otbak`, rotation), hash/verify/compare, restore from trash and batch restore, operation journal, read-only archive tools (list, search, diagnostics, verification) for XP3, RPA, Unreal PAK and Godot PCK, Wolf and KiriKiri awareness.
   - *Limits:* archives are read-only in the file manager (no packing through it); encrypted XP3/PAK/PCK and RPA 4.0 are refused; Unreal PAK supports v2–11 with zlib/gzip/zstd, Oodle and LZ4 are unsupported; Wolf modern encryption is unsupported; files larger than 64 MB cannot be backed up or overwritten; rotated backups are not pruned; a legacy `.otbak` without sidecar metadata is restored without an integrity baseline.
9. **Diagnostics** — security status and event journal (`/api/security/status`, `/api/security/events`, `data/logs/events.jsonl`), hook status and removal (`/api/hooks/status`, `/api/hooks/remove`), engine detection (`/api/engine/detect`), unified engine detector, file-manager journal, session log and error reports.
   - *Limits:* logging is synchronous and some rejection paths write two events; `/api/security/status` reports default limits rather than the effective rate rules; see the [security report](docs/SECURITY-REPORT-090.md).
10. **Security** — loopback-only server with Host/Origin checks; per-game hook token (`X-OT-Hook`) with nonce/timestamp replay protection (`X-OT-Nonce`, `X-OT-Ts`) for 0.90 hooks; compatibility mode with diagnostics for older hooks; token-bucket rate limiting (429 + `Retry-After`); server-side `confirm:true` for dangerous operations; one-time `planId` for restore and preset apply; pre-change snapshots; verified file restore; hook update manifests.
    - *Limits:* the HTTP API trusts local callers — `confirm` is a body field, not authentication against local processes; security state (nonces, plans, verified hooks) is in memory and resets on restart; the nonce cache evicts the oldest entry under flood; only restore and preset apply use `planId` (other confirmed operations can be repeated); the event journal is written synchronously; hook version from `hello` is recorded before token verification. These limitations are documented in the security report, not hidden.
11. **Localization** — interface in English, Russian, Japanese, Chinese and Hindi; variable and entity names found by the tools can be shown in the interface language (offline dictionary + optional machine translation); original names, IDs and values are never changed; manual overrides, export/import.
    - *Limits:* the name store does not yet provide the planned metadata fields (separate metadata store, original language, update date, UI columns); a key mismatch between UI and inspector can drop cached machine-translated names ([TODO-090](docs/TODO-090.md)).

## Engine compatibility

Statuses: **Fully tested** — implemented and confirmed by a live run in 0.90; **Partially tested** — implemented and covered by automated tests, while the 0.90 live run is partial or absent for some features; **Experimental** — code exists without live confirmation; **Not tested** — code exists without a live run or sufficient automated verification; **Not supported** — not implemented. The full capability matrix is in [docs/COMPATIBILITY-090.md](docs/COMPATIBILITY-090.md).

| Engine | Status | Live test 0.90 | Notes |
|---|---|---|---|
| RPG Maker MV | Fully tested | Yes (full cycle) | Launch, hook, translation, state, snapshots/restore, inspector, graph, why, event run, edits |
| RPG Maker MZ | Partially tested | Yes (limited) | Shares MV code; 0.90 live: launch, hook, state, caps; translation/snapshots/inspector not re-verified live in 0.90 |
| RPG Maker VX Ace | Partially tested | Yes (limited) | RGSS3 via mkxp-z; 0.90 live: launch, hook, state, caps; no self switches in snapshots; 11 RGSS actions explicitly unsupported |
| RPG Maker XP | Not tested | No | RGSS1 code exists; message hook seam is unconfirmed; no live run in 0.90 |
| RPG Maker VX | Not tested | No | RGSS2 code exists; known Ruby 3.1 `SyntaxError` risk (not re-verified in 0.90) |
| Unity Mono | Experimental | No | BepInEx/legacy loader and hook DLL rebuilt for 0.90; tests only; no inspector/snapshots |
| Unity IL2CPP | Experimental | No | MelonLoader 0.7.5, hook DLL rebuilt for 0.90; .NET 6 required; tests only; no inspector/snapshots |
| Ren'Py | Partially tested | Yes (limited) | 0.90 live: hook hello, 27 store variables, caps; inspector is variables-only; no restore |
| NW.js / HTML | Partially tested | Yes (limited) | 0.90 live: hook hello, caps refusal; DOM text translation hook; no data inspector |
| Godot | Experimental | No | Offline PCK patch; no runtime hook |
| Wolf RPG | Experimental | No | Offline data translation; no runtime hook; modern encryption unsupported |
| KiriKiri / KAG3 | Experimental | No | Loose script translation; encrypted XP3 entries are skipped |
| Unreal Engine 4/5 | Experimental | No | UE4SS mod (UMG TextBlock only) plus offline PAK/locres paths; no live run |

## Installation

**Requirements:** Windows, Node.js 18 or newer (CI tests Node 20 and 22; Node 22.15+ is recommended for zstd in compiled Godot scripts and zstd-compressed Unreal packages), and Edge or Chrome for the application window.

1. Download `OpenTranslator-0.90.zip` and `OpenTranslator-0.90.zip.sha256` from [Releases](https://github.com/bitow/OpenTranslator/releases/tag/v0.90). The archive includes the third-party runtimes described in [docs/RUNTIME.md](docs/RUNTIME.md); they are not stored in the git repository.
2. Verify the archive checksum (`sha256sum -c OpenTranslator-0.90.zip.sha256`).
3. Unpack the archive into a folder of your choice; the archive root is `OpenTranslator/`.
4. Run `Start OpenTranslator.bat` (console window) or `Start OpenTranslator (silent).vbs` (no console window). The launcher starts the local server and opens the app window via Edge or Chrome at `http://127.0.0.1:37883` by default; the port can be changed in Settings (a server restart is then required).
5. In **Library**, add a game (enter the `.exe` path or drop the `.exe` into the window) and press **Run**. Hooks are installed into the game folder on launch.
6. Open **Translation** and press **Start translating**; automatic background translation of all game text on launch is enabled by default and can be toggled in the UI.
7. To remove all OpenTranslator changes from one game, run `RemoveOpenTranslator.bat` in that game's folder (created by the launcher).

Settings, caches, snapshots and logs are stored in the `data/` folder next to the application.

## Upgrading from 0.89

1. Back up the `data/` folder, the game folders you use with OpenTranslator and your saves.
2. Close OpenTranslator and unpack the 0.90 archive over the existing `OpenTranslator/` folder, keeping `data/`.
3. On the next launch (or the periodic hook refresh) hooks in game folders are updated: `ot_hook_config.json` gets `version: "0.90"` and keeps `hookToken`; Unity hook DLLs are replaced with the rebuilt 0.90 ones; hook backups are rotated rather than overwritten.
4. Data formats are compatible: `data/config.json`, `library.json`, `trs/`, `varloc/`, `cheats/`, snapshots and presets are read as before. New snapshots additionally preserve object variable values; old snapshots without objects are read unchanged. There is no separate migration script.
5. API change: dangerous operations now require `confirm: true` (old clients receive `400 confirm_required` with a plan); `planId` is optional and adds stale-plan protection for restore and preset apply.
6. Verify after the update: the app starts, a game launches with the hook installed (`/api/security/status` lists the hook as 0.90 verified), translation works and the version in `package.json` and this README is 0.90. If an old hook remains, relaunch the game to refresh it.

## Documentation

| Document | Contents |
|---|---|
| [CHANGELOG.md](CHANGELOG.md) / [CHANGELOG.ru.md](CHANGELOG.ru.md) | Release history (categorised 0.90 section) |
| [docs/COMPATIBILITY-090.md](docs/COMPATIBILITY-090.md) | Engine × capability matrix and upgrade compatibility |
| [docs/TEST-REPORT-090.md](docs/TEST-REPORT-090.md) | Test categories, results, environments and live checks |
| [docs/SECURITY-REPORT-090.md](docs/SECURITY-REPORT-090.md) | Threat model, protections, residual risks |
| [docs/REPORT-090.md](docs/REPORT-090.md) | 0.90 release report |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Module map and access rules |
| [docs/TODO-090.md](docs/TODO-090.md) | Task statuses and 0.91 plan |
| [docs/RUNTIME.md](docs/RUNTIME.md) | Third-party runtime files not stored in git |
| [docs/AUDIT-090.md](docs/AUDIT-090.md) | Baseline audit of 0.89 |
| [hooks/README.md](hooks/README.md) | Hook bridge protocol (Russian) |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development and release rules |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Third-party components and licenses |

## Screenshots

![OpenTranslator — Library tab](docs/screenshots/library.png)

*Library tab (sample data). Dedicated screenshots of MCenter, the dependency graph, the file manager and diagnostics are not part of the repository yet.*

## Development

```
node server/index.js
node tests/run-all.js
```

The test suite contains 108 standalone suites (Node.js, no test framework, no npm dependencies) and runs in CI on Windows with Node 20 and 22 (`.github/workflows/ci.yml`). See [CONTRIBUTING.md](CONTRIBUTING.md) for rules, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the module map, and [hooks/README.md](hooks/README.md) for the hook protocol. Code comments and the protocol document are in Russian.

OpenTranslator is inspired by MTool. It is an independent project and is not affiliated with its authors.

## Privacy and safety

- With the Google engine, game text is sent to Google. Use a local model to keep it on your PC.
- The Google endpoint is unofficial and may be rate-limited or stop working.
- The tool modifies game folders and may trigger antivirus warnings because of DLL loaders. Back up your saves. Do not use it with online or anti-cheat protected games.
- The local HTTP API has no user login; it is protected by loopback binding, Host/Origin checks, hook tokens and server-side confirmation. This is intended to stop web pages and accidental actions, not a local process running as your user.

## License

[MIT](LICENSE). Third-party components keep their own licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
