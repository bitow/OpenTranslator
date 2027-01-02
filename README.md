# OpenTranslator

[![Version](https://img.shields.io/badge/version-0.93-blue)](CHANGELOG.md)
[![Latest release](https://img.shields.io/github/v/release/bitow/OpenTranslator?display_name=tag)](https://github.com/bitow/OpenTranslator/releases/latest)
[![License](https://img.shields.io/github/license/bitow/OpenTranslator)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6)](#installation)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org)

Local, open-source game translator for Windows. It launches a game with a small hook, translates dialogue and menus on the fly, caches translations per game, and adds an in-game data inspector for RPG Maker and part of the RGSS family.

Version **0.93** · [Releases](https://github.com/bitow/OpenTranslator/releases) · [Changelog](CHANGELOG.md) · [Documentation](#documentation) · [Русская версия](README.ru.md)

## Overview

OpenTranslator translates game text while you play: a small hook inside the running game sends text to a local server, the game shows the original immediately and receives the translation asynchronously, and results are cached per game for later runs. On top of that, MCenter lets you inspect and edit game data — characters, skills, states, items, maps and events with an event-code view and context, a live message log, a level editor for MV/MZ, live variables, snapshots, a save editor and a file manager with verified backups. A compatibility check and translation-cache maintenance are included.

The server listens on `127.0.0.1` only. No telemetry, no auto-updates.

## Features

1. **Live translation** — dialogue, menus and UI text are translated in a running game. Engines: the free Google endpoint or any OpenAI-compatible server (LM Studio, Ollama, DeepSeek, …) with an optional fallback; per-game cache, glossary, dictionary editor, import/export; batch translation of several games; automatic background translation of all game text — databases, maps and events, menus and scripts for supported engines.
   - *Keep in mind:* the Google endpoint is unofficial and may be rate-limited or stop working; text sent through it goes to Google — use a local model to keep text on your PC.
2. **Game engine support** — in-game hooks for RPG Maker MV/MZ, RPG Maker XP/VX/VX Ace, Ren'Py, NW.js and Unity; offline data and patch translation for Godot, Wolf RPG, KiriKiri and Unreal Engine. See [Engine support](#engine-support).
3. **MCenter inspector** — browse and edit characters, skills, states, items, maps and events: condition analysis, “Why is it unavailable?” verdicts, an interactive dependency graph with pan/zoom/keyboard navigation, preview and safe launch of event pages, plus live variables.
   - **Events**: event pages and commands with translation, conditions, related switches/variables and running another event variant.
   - **Message log**: game lines appear as they are translated (original + translation), with search, event context, related and not-yet-obtained switches and variables, jump to the event and running a variant.
   - **Levels**: map and event editor for MV/MZ (positions, names, triggers, priorities, conditions, pages) with dry-run, backup and confirmation; RGSS maps are read-only with live move/teleport actions.
   - **Characters**: parameter breakdown, skills and states from the inspector, with learn/forget skill and add/remove state actions.
   - *Keep in mind:* full support for RPG Maker MV/MZ, partial for RGSS; for Ren'Py only store variables are available; other engines have no inspector.
4. **Snapshots and restore** — take full state snapshots, compare them with the current game state and restore; a safety snapshot is created automatically before restore, preset apply, cheats and mass map actions.
   - *Keep in mind:* MV/MZ snapshots include object variables and self switches; RGSS snapshots contain primitive values only, without self switches; Ren'Py has live variables but no restore.
5. **Save editor** — list and read saves for RPG Maker MV/MZ (`.rpgsave`/`.rmmzsave`), RGSS, Ren'Py and generic JSON saves; writing and restoring only with confirmation and an automatic backup.
   - *Keep in mind:* only supported formats can be edited; unsupported or damaged files are shown read-only.
6. **File manager** — browse and edit files inside a game folder, with verified backups (size and SHA-256), hash/verify/compare, trash and batch restore, an operation journal and read-only archive tools (XP3, RPA, Unreal PAK, Godot PCK).
   - *Keep in mind:* archives are read-only; encrypted archives and RPA 4.0 are refused; files larger than 64 MB cannot be backed up or overwritten.
7. **Interface and helpers** — interface in English, Russian, Japanese, Chinese and Hindi; variable and entity names can be shown in the interface language without changing original names, IDs or values; the current version is shown in the header and on the Overview page. **Tools → Compatibility** checks a game, component readiness and the library matrix for every engine; the **Tools → Translation cache** section shows fresh/legacy/outdated cache records and can invalidate outdated entries with a file backup.
8. **Security and diagnostics** — local-only server, per-game hook tokens, replay protection, rate limiting, confirmation of dangerous actions, an event journal and security headers.
   - *Keep in mind:* the local API has no user login; it protects against web pages and accidental actions, not against a process running with your user rights.

## Engine support

| Engine | Status | Notes |
|---|---|---|
| RPG Maker MV | Supported | Launch, translation, snapshots, inspector, event tools |
| RPG Maker MZ | Supported | Shares MV code; main features work |
| RPG Maker VX Ace | Partially supported | Launch, translation and inspector via RGSS/mkxp-z; RGSS3 boot depends on the game; snapshots contain primitives only; maps are read-only in the level editor |
| RPG Maker XP | Partially supported | Launch, translation hook and inspector verified; some RGSS actions are not supported |
| RPG Maker VX | Partially supported | Launch with automatic Ruby 1.8 script rewrite; exotic constructs may need new rules |
| Unity Mono | Experimental | BepInEx hook; text translation; no inspector, cheats or snapshots |
| Unity IL2CPP | Experimental | MelonLoader hook, .NET 6 required; no inspector or snapshots |
| Ren'Py | Partially supported | Translation hook (dialogue, screens and menus); variable inspector only (no restore) |
| NW.js / HTML | Partially supported | DOM text translation hook; no data inspector |
| Tauri / WebView2 | Partially supported | Game launch; live hook unsupported (web assets are embedded into the exe) |
| Godot | Experimental | Offline PCK patch; no runtime hook |
| Wolf RPG | Experimental | Offline data translation; modern encryption unsupported |
| KiriKiri / KAG3 | Experimental | Loose script translation; encrypted XP3 entries are skipped |
| Unreal Engine 4/5 | Experimental | UE4SS mod (UMG text only) and offline PAK/locres translation |

Detailed compatibility matrix: [docs/COMPATIBILITY-093.md](docs/COMPATIBILITY-093.md).

## Installation

**Requirements:** Windows, Node.js 18 or newer (Node 22.15+ is recommended for zstd in some Godot and Unreal data), and Edge or Chrome for the application window.

1. Download `OpenTranslator-0.93.zip` and `OpenTranslator-0.93.zip.sha256` from [Releases](https://github.com/bitow/OpenTranslator/releases/tag/v0.93).
2. Verify the archive checksum (`sha256sum -c OpenTranslator-0.93.zip.sha256`).
3. Unpack the archive into a folder of your choice; the archive root is `OpenTranslator/`.
4. Run `Start OpenTranslator.bat` (console window) or `Start OpenTranslator (silent).vbs` (no console window). The app window opens via Edge or Chrome at `http://127.0.0.1:37883`; the port can be changed in Settings (restart required).
5. In **Library**, add a game (enter the `.exe` path or drop the `.exe` into the window) and press **Run**. Hooks are installed into the game folder on launch.
6. Open **Translation** and press **Start translating**; automatic background translation of all game text on launch is enabled by default.
7. To remove all OpenTranslator changes from one game, run `RemoveOpenTranslator.bat` in that game's folder (created by the launcher).

Settings, caches, snapshots and logs are stored in the `data/` folder next to the application.

## Screenshots

![OpenTranslator — Library tab](docs/screenshots/library.png)

*Library tab (sample data).*

## Documentation

| Document | Contents |
|---|---|
| [CHANGELOG.md](CHANGELOG.md) / [CHANGELOG.ru.md](CHANGELOG.ru.md) | Release history |
| [docs/COMPATIBILITY-093.md](docs/COMPATIBILITY-093.md) | Detailed engine compatibility matrix |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Third-party components and licenses |
| [LICENSE](LICENSE) | MIT license |

## Privacy and safety

- With the Google engine, game text is sent to Google. Use a local model to keep it on your PC.
- The Google endpoint is unofficial and may be rate-limited or stop working.
- The tool modifies game folders and may trigger antivirus warnings because of DLL loaders. Back up your saves. Do not use it with online or anti-cheat protected games.
- The local HTTP API has no user login; it is protected by loopback binding, Host/Origin checks, hook tokens and confirmation of dangerous actions. This protects against web pages and accidental actions, not against a local process running as your user.

## Credits and licenses

OpenTranslator is an independent MIT implementation; its main reference and source of ideas is **MTool** (cheat center, value scanner, translation workflow). Third-party components shipped in release packages keep their own licenses (mkxp-z GPL-3.0, Ruby stdlib, BepInEx MIT, UnityDoorstop LGPL-2.1, MelonLoader Apache-2.0 with bundled LGPL/GPL components, UE4SS MIT, lz-string algorithm MIT): see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [docs/INSPIRATION-AND-THIRD-PARTY.md](docs/INSPIRATION-AND-THIRD-PARTY.md).

## License

[MIT](LICENSE).
