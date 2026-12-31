# Runtime files not stored in git

Copy these from a release package (or the upstream projects) into the same paths:

- `runtime/mkxp-z/` — RGSS player. Файл `runtime/mkxp-z/mkxp.json` — **рабочий** конфиг:
  `server/launch.js` перезаписывает его перед каждым запуском RGSS-игры (`gameFolder`,
  `rubyLoadpath`); в релиз и git он не входит (`tools/check-release.js` отвергает пакет
  с ним, создаётся заново при запуске; эталон — `mkxp.json.zipdefault`)
- `runtime/rgss-launcher/ot_rgss_launcher.exe` — build with `node tools/build-rgss-launcher.js`
- `hooks/unity/bepinex/` — BepInEx 5.4.23.6, including `winhttp.dll` and `winhttp_x86.dll`
- `hooks/unity/melonloader/` — MelonLoader, `winhttp.dll`, and the built `Mods/OtHook.dll`
- `hooks/unity/bin/` — built with `tools/build-unity-*.js`
- `hooks/ue/ue4ss/` — `dwmapi.dll` and the UE4SS tree (the `OtHook` mod is already in the repository)

`hooks/unity/refs/` holds Unity assemblies for building only. Never publish it.
