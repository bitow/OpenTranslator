# Mods/ — заготовка каталога модов MelonLoader

Сюда `installIl2CppHook` (server/launch.js) кладёт готовые моды в папку игры
(`<game>/Mods/`). MelonLoader сканирует этот каталог при старте игры.

## Содержимое
- `OtHook.dll` — наш мод-переводчик (порт hooks/unity/Plugin.cs на
  IL2CPP-API: Harmony-патчи TMPro.TMP_Text.set_text / UnityEngine.UI.Text.set_text
  → POST /api/game/translate + кэш; boot-маркер в MelonLoader/Logs/last.log
  + hello-POST → ot_hook_ok.json).
  Сборка: `node tools/build-il2cpp-hook.js` (dotnet build, SDK 6.0.404 —
  global.json пинит; ссылки на vendored-рантайм в ../melonloader/).
  Артефакт коммитится.
- `ot_hook_ok.json` — появляется в рантайме (маркер жизни мода рядом с dll).

## Замечания по рантайму MelonLoader 0.7.5
- Mod — .NET 6 dll (CoreCLR-хост IL2CPP-игр); для Mono-игр MelonLoader
  использует net35/net472-рантайм (в vendored-дереве нет — Mono покрывает
  BepInEx-хук ).
- Атрибуты мода: [assembly: MelonInfo(...)] + [assembly: MelonGame(null, null)]
  (universal — грузится в любую игру).
- Harmony: мод использует свой HarmonyInstance (MelonBase.HarmonyInstance);
  AddHarmonySupport() уже вызван загрузчиком → патчи становятся нативными
  детурами il2cpp-методов (Il2CppDetourMethodPatcher).
