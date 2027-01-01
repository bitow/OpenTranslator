# OpenTranslator

Local, open-source game translator for Windows. It launches a game with a small hook, translates dialogue and menus on the fly, and caches the result per game.

Version **0.90** — see [CHANGELOG.md](CHANGELOG.md).

[Русская версия](README.ru.md)

![Library](docs/screenshots/library.png)

## Features

- Game library with covers, search, sorting and drag & drop of `.exe` files
- Hardened bridge: per-game token, replay protection (nonce/timestamp), rate limiting, server-side confirmation and one-time activation plans for dangerous operations, event journal and hook diagnostics
- Dependency graph of game objects (interactive SVG), "Why is it unavailable?" map analysis with activation plans, JSON editor for complex variables, safe event preview
- Live translation through the free Google endpoint or any OpenAI-compatible server (LM Studio, Ollama, DeepSeek, …); optional fallback provider with retries
- Per-game translation cache, dictionary editor, glossary, import/export
- Batch translation of many games with queue cancel and clear
- Live cheats and variable editor for RPG Maker MV/MZ (a subset for RGSS; a separate variable editor for Ren'Py), with change history, full state snapshots, snapshot-vs-game diff and restore; user presets, favorites
- MCenter game object inspector: characters (parameters with base/equipment/state/buff breakdown, skills, states, equipment, traits, immunities, learn conditions), skills, states, items, maps and events with pages, graphics, condition analysis (switch, variable, self switch, item, actor, gold, level, skill, state), interactive dependency graph, "Why is it unavailable?" verdicts, safe condition activation with a planId, snapshot and re-check, preview and in-game event run; full support for RPG Maker MV/MZ, partial for RGSS, honest limitations for Ren'Py and NW.js
- Automatic background translation of all game text on launch (interrupted tasks resume on the next launch)
- Variable names found by the cheat tools are shown in the interface language (built-in offline dictionary for ru/en/ja/zh/hi + optional machine translation); original names, IDs and values are never changed; manual overrides, export/import
- Game file manager with automatic backups (copy, restore from `.otbak` and trash), font override, overlay, key/gamepad mapper with conflict detection and per-game profiles
- UI in English, Russian, Japanese, Chinese and Hindi
- No npm dependencies, no telemetry, no auto-updates. The server listens on `127.0.0.1` only

## Engine support

| Engine | Status |
|---|---|
| RPG Maker MV / MZ | Works, verified in a live game |
| RPG Maker XP / VX / VX Ace (RGSS, via mkxp-z) | VX Ace works, verified in a live game. XP and VX are untested in a live game; the XP message patch does not fire |
| Ren'Py | Implemented; live variables editor verified in a live game, translation results vary by game |
| NW.js / HTML | Implemented; hook and font bridge verified in a live game, results vary by game |
| Unity Mono | Partial (10 of 20 test games connected) |
| Unity IL2CPP | Weak, needs .NET 6 Runtime |
| Godot, KiriKiri, Wolf RPG, Unreal | Experimental: files are generated, live translation is not confirmed |

## Quick start

1. Install [Node.js](https://nodejs.org) 18 or newer (22.15+ recommended: zstd from Node 22.15 is needed for compiled Godot scripts and zstd-compressed Unreal packages). Edge or Chrome is used for the app window.
2. Download `OpenTranslator-<version>.zip` from **Releases** (it contains the third-party runtimes, see [docs/RUNTIME.md](docs/RUNTIME.md)).
3. Run `Start OpenTranslator.bat`.
4. Add a game in **Library**, press **Run**, then **Start translating**.

To undo all changes in one game, run `RemoveOpenTranslator.bat` in its folder.

## Privacy and safety

- With the Google engine, game text is sent to Google. Use a local model to keep it on your PC.
- The Google endpoint is unofficial and may be rate-limited or stop working.
- The tool modifies game folders and may trigger antivirus warnings because of DLL loaders. Back up your saves. Do not use it with online or anti-cheat protected games.

## Development

```
node server/index.js
node tests/run-all.js
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [CONTRIBUTING.md](CONTRIBUTING.md) and the hook protocol in [hooks/README.md](hooks/README.md). Code comments and the protocol document are in Russian.

OpenTranslator is inspired by MTool. It is an independent project and is not affiliated with its authors.

## License

[MIT](LICENSE). Third-party components keep their own licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
