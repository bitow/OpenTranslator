# Changelog

[Русская версия](CHANGELOG.ru.md)

## 0.85

Release 0.85: full project audit, localization of in-game variable names,
cheat change history and state snapshots, fallback translation engine, and
fixes for the bugs found. Details: `docs/AUDIT-085.md`, `docs/CHEATS-085.md`,
`docs/REPORT-085.md`.

### Variable name localization (new)
- All names found by cheats/scanner/editors (variables, switches, items, weapons,
  armor, actors, classes, common events, maps, Ren'Py variables) are shown in the
  interface language; original names, IDs and values never change — localization
  is stored separately (`data/varloc/<sha1(exe)>.json`).
- Built-in offline dictionary of common names (PlayerGold → "Gold", CurrentHP →
  "Current HP", etc.) for ru/en/ja/zh; works without network.
- Unknown names are translated in the background through the selected
  OpenTranslator engine (dedicated prompt, cache, queue limits); when the engine is
  unavailable the original name is shown — cheats do not depend on internet.
- Manual label/description override (highest priority), reset to original,
  localization export/import; "Localization" tab in MCenter.
- Switching the interface language updates labels (Localization tab, variable /
  switch / item / actor / map rows, Data Lock scanner, Ren'Py variables).
- New API: `GET /api/varloc`, `POST /api/varloc/batch`, `/api/varloc/translate`,
  `/api/varloc/set`, `/api/varloc/reset`, `/api/varloc/export`, `/api/varloc/import`.

### Cheats
- Change history (actions of `/api/cheat/act`, last 500) and game state snapshots
  (up to 20; variables, switches, gold, items, weapons, armor) with restore
  through standard engine commands, export/import; "History" tab in MCenter.
- RGSS: `error: ...` and `not supported` hook replies are now returned as errors
  (`ok:false`) — the UI no longer shows a false "done" (including Load Lock Status).
- MV/MZ snapshot reports active GodMode/AutoSave and actor params/states/skills
  (Param/State/Skill buttons work); RGSS — params/states/skills.
- The map selected in the list is now used by teleport (`mapId` in map.tp/tpEvent).
- Removed fake controls: FontSize (MV/MZ), AlwaysSpeedUp, Unlock Equip/Choice;
  item Lock applies to items only (weapons/armor no longer write to `_items`).
- Eval command queue: 60 s TTL (stale commands no longer clog the queue).
- `/api/cheats/apply` checks that the preset matches the game engine.
- RGSS engine detection now recognizes RPG Maker VX (`Data/Scripts.rvdata`).
- GodMode LockValue input fixed (the value is applied without toggling Lock).
- User cheat presets (`server/cheatpresets.js`, `data/cheats/presets.json`):
  create/edit/delete, category, description, favorites, enable/disable, per-game
  binding, export/import; applying checks the engine and game binding and writes
  the cheat file through the standard mechanism. "Presets" tab in MCenter.
- Snapshots are now full: all variables/switches/items are stored, including
  zeros and switched-off switches (caps 4000/4000/2000, `truncated` flag);
  restore returns the whole state (up to 1200 commands); old partial snapshots
  restore as before.
- Snapshot vs current game state diff (`POST /api/cheat/snapshot/diff`,
  `stateDiff`): differences only across variables/switches/items/weapons/armor/
  gold; "Compare with game" button and diff table in the "History" tab.
- Favorites (★) in MCenter for variables, switches, items/weapons/armor and
  actors with a "favorites only" filter (localStorage per game).
- Presets API: `GET/POST /api/cheat/presets`, `/delete`, `/export`, `/import`, `/apply`.

### Translation
- Fallback engine (`config.fallbackEngine`, selector in Settings): if the primary
  engine fails, translation goes through the fallback; retries on network/5xx
  errors (4xx are not retried).
- Deduplication of concurrent identical translation requests on the server.
- Model resolution cache for the OpenAI-compatible engine (`/models` is no longer
  requested per line), reset when settings change.
- Engine `enabled:false` flag is now respected.
- MV/MZ hooks no longer cache the original text on engine error (`error` in reply).
- Cache hits are counted in the session counter; AI context reads the right field.
- Glossary: word-boundary replacement for word-like terms (term "test" no longer
  touches "testing"; CJK/punctuation — substring as before); file reads are cached
  by mtime/size; glossary export/import (`GET /api/glossary/export`,
  `POST /api/glossary/import`) and "Export glossary"/"Import glossary" UI buttons.

### Batch translation, file manager, overlay, mapper
- Batch translation: options (`launch`, `limit`, `helloTimeoutMs`…) no longer leak
  from one `/api/batch/start` into the next; queue cancel
  (`POST /api/batch/stop`: current game stops at the next step boundary, queued
  games are cancelled), clear finished (`POST /api/batch/clear`), status history
  trimmed to 100 entries; "Stop"/"Clear list" buttons.
- File manager: copy (`POST /api/fm/copy`), restore from `.otbak` backup
  (`/api/fm/restore-backup`) and from `.trash` (`/api/fm/restore-trash`); all
  operations stay in the same sandbox with the same limits.
- Overlay: last line and visibility are persisted to `data/overlay.json` (atomic,
  survive restart); settings are re-applied on resize/DPI; `/api/overlay/topmost`
  keeps one persistent topmost process instead of spawning a new one per call.
- Mapper: binding conflict detection (`Mapper.conflicts()`: key with modifiers,
  gamepad button within a device, axis); `conflicts` field in `/api/mapper`
  responses and a warning in the "Mapper" card.

### Documentation
- `docs/AUDIT-085.md` — module audit and engine matrix.
- `docs/CHEATS-085.md` — inventory of existing cheat features, API, limitations and gaps.
- `docs/REPORT-085.md` — final work report.
- `docs/audit/` — detailed audit reports by area.

### Tests
- Added `tests/varloc.test.js`, `tests/cheathist.test.js`,
  `tests/cheatpresets.test.js`, `tests/engines-fallback.test.js`,
  `tests/release-085.test.js`, `tests/version-consistency.test.js`; extended
  `glossary`, `batch`, `fm`, `overlay`, `mapper`; full run
  `node tests/run-all.js` — 73 suites, 0 failures (67 before).

## 0.2.0

### Interface
- Sidebar navigation, one section per screen, selected game and translation button always visible
- Stricter visual style; compact library rows with a single primary action
- Added "Restart server" button in Settings → Server; the server stops when the last app window is closed
- Missing English translations added
- Completed Japanese, Chinese and Hindi translations; fixed dynamic UI strings (drop & drop dialogs, file manager units, sidebar tooltips)

### Fixed
- Removing the tool from a Unity game could permanently delete renamed originals such as `0Harmony.dll`
- Mod loaders, `_OtScripts` and a generated `mkxp.json` were left behind after removal; a game's own `Plugin.cs` could be deleted
- Font markers (`*.otsrc`) and the empty `Fonts` folder stayed behind after removal
- Unity Mono hook missed text that was set before Harmony patches were installed (now existing TMP/UI texts are swept)
- `StartWithTool.bat` / `RemoveOpenTranslator.bat` failed on Japanese or Cyrillic paths
- CI: GDC/RSCC zstd tests skip cleanly on Node 20 where built-in zstd is absent; `rsrcToRscc` reports a clear error instead of crashing
- File manager size/count units (`B/KB/MB`, `items`), root breadcrumb and the interface-language tooltip were not translated
- Removed bat files reappeared within a minute
- Any localhost port had full API access; websites could call the game bridge
- A corrupted config or library file was silently overwritten (a `.corrupt` copy is now kept)
- `--launch` was ignored when the server was already running
- Save backups made in the same millisecond merged into one
- Stretched game selector in the file manager
- Stale absolute paths in the mkxp-z config

### Removed
- Unused "original version tracker"
