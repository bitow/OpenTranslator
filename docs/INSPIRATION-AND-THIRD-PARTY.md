# Inspiration and third-party components

This document is part of the OpenTranslator documentation for version **0.92**. It lists (1) external tools that inspired the project and (2) every third-party component shipped in the release package, with its license and source. OpenTranslator itself is MIT-licensed ([LICENSE](../LICENSE)).

## 1. What inspired the project

OpenTranslator is an independent, open-source (MIT) implementation. Its main reference and source of ideas is **MTool** — a closed-source game translator/cheat toolkit for visual novels: the cheat center (MCenter), value scanner (Data Lock), quick cheat box, hook model and “translation file” workflow were inspired by MTool. An analysis of MTool and of the earlier OpenTranslator prototype was used during development and is not part of the release documentation.

Other well-known tools in the same problem space (text hookers, machine-translation readers, engine mod loaders, save/cheat editors) were used as general references for user-facing workflows, not as code sources: Textractor, Translator++, XUnity.AutoTranslator, Sugoi Translator, LunaTranslator, Cheat Engine, Locale Emulator, Visual Novel Reader. Engine runtime integration relies on the open-source components listed below (mkxp-z, BepInEx, MelonLoader, UE4SS), and translation can use the public Google Translate endpoint or any OpenAI-compatible server.

## 2. Third-party components in the release package

These components are **not** part of the MIT-licensed source tree; they are shipped only inside release archives, with their license texts next to them (paths are relative to the package root `OpenTranslator/`).

| Component | Version / where | License | License text in package | Source |
|---|---|---|---|---|
| **mkxp-z** (RGSS player) | `runtime/mkxp-z/` | **GPL-3.0** | `runtime/mkxp-z/LICENSE.txt` | https://github.com/mkxp-z/mkxp-z |
| **Ruby standard library** | `runtime/mkxp-z/stdlib/` | Ruby license / BSD-2-Clause | `runtime/mkxp-z/RUBY-COPYING.txt` | https://github.com/ruby/ruby |
| **BepInEx** | 5.4.23.6, `hooks/unity/bepinex/` | **MIT** | `hooks/unity/bepinex/LICENSE-BepInEx.txt` | https://github.com/BepInEx/BepInEx |
| **UnityDoorstop** (`winhttp.dll`, `winhttp_x86.dll`) | `hooks/unity/bepinex/` | **LGPL-2.1** | `hooks/unity/bepinex/LICENSE-UnityDoorstop.txt` | https://github.com/NeighTools/UnityDoorstop |
| **HarmonyX** (`0Harmony*.dll`, `HarmonyXInterop.dll`) | in BepInEx bundle | MIT | `hooks/unity/bepinex/LICENSE-HarmonyX.txt` | https://github.com/BepInEx/HarmonyX |
| **MonoMod** (`MonoMod.RuntimeDetour`, `MonoMod.Utils`) | in BepInEx bundle | MIT | `hooks/unity/bepinex/LICENSE-MonoMod.txt` | https://github.com/MonoMod/MonoMod |
| **Mono.Cecil** (`Mono.Cecil*.dll`) | in BepInEx bundle | MIT | `hooks/unity/bepinex/LICENSE-Mono.Cecil.txt` | https://github.com/jbevain/cecil |
| **MelonLoader** | 0.7.5, `hooks/unity/melonloader/` | **Apache-2.0** | `hooks/unity/melonloader/MelonLoader/Documentation/LICENSE.md`, `NOTICE.txt` | https://github.com/LavaGang/MelonLoader |
| **Il2CppInterop** | in MelonLoader bundle | **LGPL-3.0** | `…/Documentation/LICENSE-Il2CppInterop-LGPL-3.0.txt` | https://github.com/BepInEx/Il2CppInterop |
| **AssetRipper.Primitives** | in MelonLoader bundle | **GPL-3.0** | `…/Documentation/LICENSE-GPL-3.0.txt` | https://github.com/AssetRipper/AssetRipper |
| AsmResolver, AssetsTools.NET, Iced, HarmonyX, MonoMod, Mono.Cecil, Newtonsoft.Json, Tomlet, WebSocketDotNet, bHapticsLib, TerraFX.Interop.Windows, Microsoft .NET / Extensions libraries | in MelonLoader bundle | MIT | see `hooks/unity/melonloader/MelonLoader/Documentation/THIRD-PARTY.md` | links in that file |
| **UE4SS** | `hooks/ue/ue4ss/` | **MIT** | `hooks/ue/ue4ss/ue4ss/LICENSE` | https://github.com/UE4SS-RE/RE-UE4SS |
| **lz-string algorithm** (port in `server/lzstring.js`, save files) | source tree | MIT (© pieroxy) | `docs/licenses/LICENSE-lz-string.txt` + notice below | https://github.com/pieroxy/lz-string |

Notes:
- GPL/LGPL components are distributed unmodified as separate executable/library files; their source is available at the links above. OpenTranslator's own source remains MIT.
- The BepInEx and MelonLoader distributions bundle further dependencies whose licenses are listed in `hooks/unity/bepinex/THIRD-PARTY.md` and `hooks/unity/melonloader/MelonLoader/Documentation/THIRD-PARTY.md` (MIT components, plus LGPL-3.0 Il2CppInterop and GPL-3.0 AssetRipper.Primitives as noted).
- Unity engine reference assemblies (`hooks/unity/refs`) are proprietary and are **not** included in release packages.
- `runtime/mkxp-z/stdlib/rdoc/...` includes documentation template fonts (Lato, Source Code Pro) as part of Ruby's standard library distribution; their licenses ship with that distribution.
- Google Translate is used as an online service endpoint, and OpenAI-compatible servers are user-supplied; no code from them is bundled.
- Components built from this repository (`runtime/rgss-launcher/ot_rgss_launcher.exe`, `hooks/unity/bin/*.dll`, `hooks/unity/melonloader/Mods/OtHook.dll`, `hooks/ue/ue4ss/ue4ss/Mods/OtHook`) are MIT, same as the project; build scripts are in `tools/`.

### lz-string notice

```
lz-string
Copyright (c) 2013 Pieroxy
MIT License — https://github.com/pieroxy/lz-string/blob/master/LICENSE.md
Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions: the above copyright notice and this
permission notice shall be included in all copies or substantial portions of
the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
```
