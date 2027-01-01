# OpenTranslator

[![Version](https://img.shields.io/badge/version-0.90-blue)](CHANGELOG.md)
[![Latest release](https://img.shields.io/github/v/release/bitow/OpenTranslator?display_name=tag)](https://github.com/bitow/OpenTranslator/releases/latest)
[![License](https://img.shields.io/github/license/bitow/OpenTranslator)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6)](#installation)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org)

Local, open-source game translator for Windows. It launches a game with a small hook, translates dialogue and menus on the fly, caches translations per game, and adds an in-game data inspector for RPG Maker and part of the RGSS family.

Version **0.90** · [Releases](https://github.com/bitow/OpenTranslator/releases) · [Changelog](CHANGELOG.md) · [Documentation](#documentation) · [Русская версия](README.ru.md)

## Overview

OpenTranslator translates game text while you play: a small hook inside the running game sends text to a local server, the game shows the original immediately and receives the translation asynchronously, and results are cached per game for later runs. On top of that, MCenter lets you inspect and edit game data — characters, skills, states, items, maps and events, live variables, snapshots and a file manager with verified backups.

The server listens on `127.0.0.1` only. No telemetry, no auto-updates.

## Features

1. **Live translation** — dialogue, menus and UI text are translated in a running game. Engines: the free Google endpoint or any OpenAI-compatible server (LM Studio, Ollama, DeepSeek, …) with an optional fallback; per-game cache, glossary, dictionary editor, import/export; batch translation of several games; automatic background translation of all game text.
   - *Keep in mind:* the Google endpoint is unofficial and may be rate-limited or stop working; text sent through it goes to Google — use a local model to keep text on your PC.
2. **Game engine support** — in-game hooks for RPG Maker MV/MZ, RPG Maker XP/VX/VX Ace, Ren'Py, NW.js and Unity; offline data and patch translation for Godot, Wolf RPG, KiriKiri and Unreal Engine. See [Engine support](#engine-support).
3. **MCenter inspector** — browse and edit characters, skills, states, items, maps and events: condition analysis, “Why is it unavailable?” verdicts, an interactive dependency graph, preview and safe launch of event pages, plus live variables.
   - *Keep in mind:* full support for RPG Maker MV/MZ, partial for RGSS; for Ren'Py only store variables are available; other engines have no inspector; the event editor is read-only (adding, editing or deleting events and commands is not implemented yet).
4. **Snapshots and restore** — take full state snapshots, compare them with the current game state and restore; a safety snapshot is created automatically before restore, preset apply, cheats and mass map actions.
   - *Keep in mind:* MV/MZ snapshots include object variables and self switches; RGSS snapshots contain primitive values only, without self switches; Ren'Py has live variables but no restore.
5. **File manager** — browse and edit files inside a game folder, with verified backups (size and SHA-256), hash/verify/compare, trash and batch restore, an operation journal and read-only archive tools (XP3, RPA, Unreal PAK, Godot PCK).
   - *Keep in mind:* archives are read-only; encrypted archives and RPA 4.0 are refused; files larger than 64 MB cannot be backed up or overwritten.
6. **Interface localization** — interface in English, Russian, Japanese, Chinese and Hindi; variable and entity names can be shown in the interface language without changing original names, IDs or values.
7. **Diagnostics and security** — local-only server, per-game hook tokens, replay protection, rate limiting, confirmation of dangerous actions and an event journal.

## Engine support

| Engine | Status | Notes |
|---|---|---|
| RPG Maker MV | Supported | Launch, translation, snapshots, inspector, event tools |
| RPG Maker MZ | Supported | Shares MV code; main features work, some are less verified than in MV |
| RPG Maker VX Ace | Partially supported | Runs via RGSS/mkxp-z; snapshots contain primitives only; some RGSS actions are not supported |
| RPG Maker XP | Not verified | RGSS1 code exists; the message hook is unconfirmed |
| RPG Maker VX | Not verified | RGSS2 code exists; known Ruby 3.1 compatibility risk |
| Unity Mono | Experimental | BepInEx hook; no inspector or snapshots |
| Unity IL2CPP | Experimental | MelonLoader hook, .NET 6 required; no inspector or snapshots |
| Ren'Py | Partially supported | Translation hook; variable inspector only (no restore) |
| NW.js / HTML | Partially supported | DOM text translation hook; no data inspector |
| Godot | Experimental | Offline PCK patch; no runtime hook |
| Wolf RPG | Experimental | Offline data translation; modern encryption unsupported |
| KiriKiri / KAG3 | Experimental | Loose script translation; encrypted XP3 entries are skipped |
| Unreal Engine 4/5 | Experimental | UE4SS mod (UMG text only) and offline PAK/locres translation |

Detailed compatibility matrix: [docs/COMPATIBILITY-090.md](docs/COMPATIBILITY-090.md).

## Installation

**Requirements:** Windows, Node.js 18 or newer (Node 22.15+ is recommended for zstd in some Godot and Unreal data), and Edge or Chrome for the application window.

1. Download `OpenTranslator-0.90.zip` and `OpenTranslator-0.90.zip.sha256` from [Releases](https://github.com/bitow/OpenTranslator/releases/tag/v0.90).
2. Verify the archive checksum (`sha256sum -c OpenTranslator-0.90.zip.sha256`).
3. Unpack the archive into a folder of your choice; the archive root is `OpenTranslator/`.
4. Run `Start OpenTranslator.bat` (console window) or `Start OpenTranslator (silent).vbs` (no console window). The app window opens via Edge or Chrome at `http://127.0.0.1:37883`; the port can be changed in Settings (restart required).
5. In **Library**, add a game (enter the `.exe` path or drop the `.exe` into the window) and press **Run**. Hooks are installed into the game folder on launch.
6. Open **Translation** and press **Start translating**; automatic background translation of all game text on launch is enabled by default.
7. To remove all OpenTranslator changes from one game, run `RemoveOpenTranslator.bat` in that game's folder (created by the launcher).

Settings, caches, snapshots and logs are stored in the `data/` folder next to the application.

## Upgrading from 0.89

1. Back up the `data/` folder, the game folders you use with OpenTranslator and your saves.
2. Close OpenTranslator and unpack the 0.90 archive over the existing `OpenTranslator/` folder, keeping `data/`.
3. On the next launch (or the periodic hook refresh) hooks in game folders are updated: `ot_hook_config.json` gets `version: "0.90"` and keeps `hookToken`; Unity hook DLLs are replaced with the rebuilt 0.90 ones; hook backups are rotated rather than overwritten.
4. Data formats are compatible: `data/config.json`, `library.json`, `trs/`, `varloc/`, `cheats/`, snapshots and presets are read as before. New snapshots additionally preserve object variable values; old snapshots without objects are read unchanged. There is no separate migration script.
5. Verify after the update: the app starts, a game launches with the hook installed, translation works, and the version in `package.json` and this README is 0.90. If an old hook remains, relaunch the game to refresh it.

## Screenshots

![OpenTranslator — Library tab](docs/screenshots/library.png)

*Library tab (sample data).*

## Documentation

| Document | Contents |
|---|---|
| [CHANGELOG.md](CHANGELOG.md) / [CHANGELOG.ru.md](CHANGELOG.ru.md) | Release history |
| [docs/COMPATIBILITY-090.md](docs/COMPATIBILITY-090.md) | Detailed engine compatibility matrix |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Third-party components and licenses |
| [LICENSE](LICENSE) | MIT license |

## Privacy and safety

- With the Google engine, game text is sent to Google. Use a local model to keep it on your PC.
- The Google endpoint is unofficial and may be rate-limited or stop working.
- The tool modifies game folders and may trigger antivirus warnings because of DLL loaders. Back up your saves. Do not use it with online or anti-cheat protected games.
- The local HTTP API has no user login; it is protected by loopback binding, Host/Origin checks, hook tokens and confirmation of dangerous actions. This protects against web pages and accidental actions, not against a local process running as your user.

## License

[MIT](LICENSE). Third-party components keep their own licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
