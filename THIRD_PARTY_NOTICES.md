# Third-party components

These components are not part of the MIT-licensed source. They are not stored in the repository and are shipped only in release packages, with their license texts next to them. For GPL/LGPL parts a link to the matching source code is given below and in the release notes.

| Component | Where | License (file in package) | Source |
|---|---|---|---|
| mkxp-z (RGSS player) | `runtime/mkxp-z` | GPL-3.0 (`LICENSE.txt`) | https://github.com/mkxp-z/mkxp-z |
| Ruby standard library | `runtime/mkxp-z/stdlib` | Ruby / BSD-2-Clause (`runtime/mkxp-z/RUBY-COPYING.txt`) | https://github.com/ruby/ruby |
| BepInEx 5.4.23.6 | `hooks/unity/bepinex` | MIT (`LICENSE-BepInEx.txt`) | https://github.com/BepInEx/BepInEx |
| UnityDoorstop (BepInEx `winhttp*.dll`) | `hooks/unity/bepinex` | LGPL-2.1 (`LICENSE-UnityDoorstop.txt`) | https://github.com/NeighTools/UnityDoorstop |
| MelonLoader 0.7.5 | `hooks/unity/melonloader` | Apache-2.0 (`MelonLoader/Documentation/LICENSE.md`) | https://github.com/LavaGang/MelonLoader |
| UE4SS | `hooks/ue/ue4ss` | MIT (`ue4ss/LICENSE`) | https://github.com/UE4SS-RE/RE-UE4SS |
| lz-string algorithm (port in `server/lzstring.js`) | source tree | MIT (`docs/licenses/LICENSE-lz-string.txt`) | https://github.com/pieroxy/lz-string |

Dependencies bundled inside those distributions keep their own licenses; details are in `hooks/unity/bepinex/THIRD-PARTY.md` and `hooks/unity/melonloader/MelonLoader/Documentation/THIRD-PARTY.md`:

- BepInEx bundle: HarmonyX (`0Harmony*.dll`) — MIT (`LICENSE-HarmonyX.txt`), MonoMod — MIT (`LICENSE-MonoMod.txt`), Mono.Cecil — MIT (`LICENSE-Mono.Cecil.txt`).
- MelonLoader bundle: Il2CppInterop — LGPL-3.0 (`Documentation/LICENSE-Il2CppInterop-LGPL-3.0.txt`), AssetRipper.Primitives — GPL-3.0 (`Documentation/LICENSE-GPL-3.0.txt`), AsmResolver, AssetsTools.NET, Iced, HarmonyX, MonoMod, Mono.Cecil, Newtonsoft.Json, Tomlet, WebSocketDotNet, bHapticsLib, TerraFX.Interop.Windows, Microsoft .NET / Extensions libraries — MIT.

Components built from this repository: `runtime/rgss-launcher/ot_rgss_launcher.exe` (source `ot_rgss_launcher.cs`), `hooks/unity/bin/*.dll`, `hooks/unity/melonloader/Mods/OtHook.dll`, `hooks/ue/ue4ss/ue4ss/Mods/OtHook` — MIT, same as the project; build scripts are in `tools/`.

Unity engine assemblies (`hooks/unity/refs`) are proprietary. They are needed only to build the Unity hooks and **must not be redistributed**; take them from your own Unity installation. They are not included in release packages.

The lz-string port (`server/lzstring.js`) is MIT-licensed: Copyright (c) 2013 Pieroxy <pieroxy@pieroxy.net>, full text in `docs/licenses/LICENSE-lz-string.txt` (https://github.com/pieroxy/lz-string/blob/master/LICENSE.md). Full notes on inspiration and on every third-party license (including bundled components) are in `docs/INSPIRATION-AND-THIRD-PARTY.md`.
