# Third-party components

These are not part of the MIT-licensed source. They are not stored in the repository and are shipped only in release packages. Keep their license files with them and, for GPL/LGPL parts, publish a link to the matching source code next to the release.

| Component | Where | License | Source |
|---|---|---|---|
| mkxp-z | `runtime/mkxp-z` | GPL-2.0-or-later | https://github.com/mkxp-z/mkxp-z |
| Ruby standard library | `runtime/mkxp-z/stdlib` | Ruby / BSD-2-Clause | https://github.com/ruby/ruby |
| BepInEx 5.4.23.6 | `hooks/unity/bepinex` | LGPL-2.1 | https://github.com/BepInEx/BepInEx |
| UnityDoorstop | `hooks/unity/bepinex/winhttp*.dll` | LGPL-2.1 | https://github.com/NeighTools/UnityDoorstop |
| MelonLoader | `hooks/unity/melonloader` | Apache-2.0 | https://github.com/LavaGang/MelonLoader |
| UE4SS | `hooks/ue/ue4ss` | MIT | https://github.com/UE4SS-RE/RE-UE4SS |

Unity engine assemblies (`hooks/unity/refs`) are proprietary. They are needed only to build the Unity hooks and **must not be redistributed**; take them from your own Unity installation.
