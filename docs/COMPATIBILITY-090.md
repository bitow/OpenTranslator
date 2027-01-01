# OpenTranslator 0.90 — совместимость движков

Дата: 01.01.2027. Обозначения: **Ж** — живой прогон 0.90 (копии игр), **М** — автотесты,
`—` — не поддерживается/не подтверждено. Приоритет 0.90: MV → MZ → VX Ace → XP → VX →
Unity Mono → Unity IL2CPP → Ren'Py → NW.js → прочие.

| Движок | Обнаружение | Данные/инспектор | Изменение | История/снимки | Восстановление | Перевод (хук) | Тесты 0.90 | Ограничения |
|---|---|---|---|---|---|---|---|---|
| RPG Maker MV | `server/engine.js` (М) | inspector: actor (breakdown/traits/immunities), skill/state/item/map/event, graph/why (М, Ж) | 48 act, включая `var.json` (М, Ж) | история, снимки (+self-switch), автоснимки (М, Ж) | restore + verify (М, Ж) | async очередь, original-first, пул 4, nonce/токен (М, Ж) | Ж + М | — |
| RPG Maker MZ | engine.js (М) | то же (М, Ж) | то же (М) | то же (М, Ж) | то же (М) | то же (М, Ж) | Ж (launch/state/caps) + М | — |
| RPG Maker VX Ace (RGSS3, mkxp-z) | engine.js (`rvdata2`) (М) | RGSS адаптер: actor/catalog/mapLive, relations по именам (М, Ж) | 44 act + инспекторские (М) | снимки RGSS без self-switch (М, Ж) | restore (М, Ж) | async воркер+refresh (М, Ж) | Ж + М | self-switch в снимках нет |
| RPG Maker XP (RGSS1) | engine.js (`rxdata`) (М) | адаптер RGSS (М) | Ruby-генераторы (М) | как RGSS (М) | как RGSS (М) | шов сообщений не подтверждён | только М | живого прогона нет |
| RPG Maker VX (RGSS2) | engine.js (`rvdata`) (М) | адаптер RGSS (М) | Ruby-генераторы (М) | как RGSS (М) | как RGSS (М) | — | только М | живого прогона нет; Ruby 3.1 SyntaxError RGSS2 |
| Unity Mono | engine.js / unity.js (М) | нет адаптера инспектора (честный отказ) | нет | нет | uninstall | async очередь, токен из конфига, DLL пересобрана (М) | только М | живой прогон 0.90 не выполнялся |
| Unity IL2CPP | engine.js / unity-il2cpp.js (М) | нет адаптера | нет | нет | uninstall | то же (М) | только М | нужен .NET 6; живой прогон не выполнялся |
| Ren'Py | engine.js (М) | только переменные store (М, Ж) | set/inc/dec переменных (М) | live-снимок переменных (Ж) | нет (canRestore=false) | async daemon-воркер + replace_text/restart_interaction (М, Ж) | Ж + М | персонажи/карты/события/снимки недоступны |
| NW.js / HTML | engine.js (М) | честный отказ (М, Ж) | нет | нет | нет | пул/кэп/тайм-аут, async старт (М, Ж) | Ж + М | только DOM-текст/шрифт |
| Godot | engine.js (М) | нет | pck patch (М) | нет | `.otbak` (М) | экспериментально | М | живой перевод не подтверждён |
| Wolf RPG | engine.js (М) | нет | data-level (М) | нет | `.otbak` (М) | экспериментально | М | живой не подтверждён |
| KiriKiri / KAG3 | engine.js (М) | нет | loose-перевод (М) | нет | `.otbak` (М) | экспериментально | М | шифрованные xp3 пропускаются |
| Unreal 4/5 | engine.js (М) | нет | pak/locres/UE4SS (М) | нет | `.otbak` (М) | экспериментально | М | живой не подтверждён |

## Проверенные в 0.90 живые сценарии

- MV: launch → hook 0.90 verified → автоперевод 1723 строк → state (200 переменных) →
  snapshot → var.set (confirm) → restore (626 команд, verify ok, pre-snapshot) →
  inspector actor (19 параметров, breakdown, 12 traits) → skill/state/item/map → graph
  (82/81) → why/why-map → mv/eval (new game) → run-event → skill.learn/state.add/actor.set
  с перечитыванием.
- MZ: launch → hook verified → state 200 → caps.
- VX Ace: launch → hook verified → state 80 → caps.
- Ren'Py: launch → hook verified → renpy vars online 27 → caps.
- NW.js: launch → hook verified (hello) → caps (отказ).

## Совместимость данных 0.89 → 0.90

- `data/config.json`, `library.json`, `trs/`, `varloc/`, `cheats/` — формат совместим.
- Снимки: старые (только примитивы) читаются; новые сохраняют объектные значения
  (`var.json`); self-switch — только MV/MZ (как 0.88+).
- Пресеты: без изменений; импорт по-прежнему `enabled:0, source:'import'`.
- Хуки: файлы обновляются при запуске/refresh; `ot_hook_config.json` получает версию 0.90
  и сохраняет `hookToken`; Unity DLL пересобраны.
