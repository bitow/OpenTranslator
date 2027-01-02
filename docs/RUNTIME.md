# Runtime files not stored in git

These files are not tracked by git. They are included in release packages (or can be copied from the upstream projects) into the same paths:

- `runtime/mkxp-z/` — RGSS player (includes `LICENSE.txt` and `RUBY-COPYING.txt`). The file `runtime/mkxp-z/mkxp.json` is a **working** config: `server/launch.js` rewrites it before each RGSS game launch (`gameFolder`, `rubyLoadpath`). It is not part of git or release packages (`tools/check-release.js` rejects a package containing it; it is created on launch; the template is `mkxp.json.zipdefault`).
- `runtime/rgss-launcher/ot_rgss_launcher.exe` — built with `node tools/build-rgss-launcher.js`; source `ot_rgss_launcher.cs` is next to it.
- `hooks/unity/bepinex/` — BepInEx 5.4.23.6, including `winhttp.dll`, `winhttp_x86.dll`, and license files (`LICENSE-BepInEx.txt`, `LICENSE-UnityDoorstop.txt`, `THIRD-PARTY.md`).
- `hooks/unity/melonloader/` — MelonLoader 0.7.5, `winhttp.dll`, the built `Mods/OtHook.dll`, and `MelonLoader/Documentation/` with license texts (`LICENSE.md`, `NOTICE.txt`, `LICENSE-Il2CppInterop-LGPL-3.0.txt`, `LICENSE-GPL-3.0.txt`, `THIRD-PARTY.md`).
- `hooks/unity/bin/` — built with `tools/build-unity-*.js` (`OtHook.dll`, `OtMonoBoot.dll`, `OtAutoPlay.dll`).
- `hooks/ue/ue4ss/` — `dwmapi.dll` and the UE4SS tree (the `OtHook` mod is already in the repository).

`hooks/unity/refs/` holds proprietary Unity engine assemblies for building only. Never publish it; it is not included in release packages.

Third-party components and their licenses are listed in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) and [INSPIRATION-AND-THIRD-PARTY.md](INSPIRATION-AND-THIRD-PARTY.md) (version **0.92**).

0.92 adds no new runtime binaries; the JavaScript lz-string port (`server/lzstring.js`, MIT) is part of the source tree.

## 0.93

0.93 adds no binaries or runtime files. Hook protocol is unchanged; hook version strings are `0.93` (MV, NW, RGSS, Ren'Py, Unity Mono/IL2CPP sources). RGSS hook change (RT-02) is pure Ruby inside `hooks/rgss/ot_hook.rb`. The Unity IL2CPP/Mono hook DLLs must be rebuilt with `tools/build-unity-*.js` when packaging if the reported version string is required to be `0.93`; the existing binary in `hooks/unity/bin/` is gitignored and is not part of git.
