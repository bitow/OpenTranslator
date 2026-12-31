# Changelog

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
