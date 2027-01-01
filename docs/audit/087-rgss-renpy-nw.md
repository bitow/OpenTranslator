# Аудит RGSS / Ren'Py / NW.js — инспектор 0.87 и синхронные вызовы (ТЗ §13)

- **Дата:** 01.01.2027, 01:35–01:48 RTZ. Ветка `dev-087` (база `c8c13da`, 0.86).
- **Объект:** `OpenTranslator` (корень репозитория).
- **Режим:** только чтение кода; создан один файл — этот отчёт. Живые игры не запускались.
- **Прочитано:** `server/cheatrgss.js` (2096 строк), `hooks/rgss/ot_hook.rb` (1142), `server/renpyvars.js` (262), `hooks/renpy/ot_hook.rpy` (1041), `hooks/nw/ot_hook.js` (454), `server/launch.js` (1460), `server/evalmv.js`, `server/index.js` (маршруты и `cheatEngineOf`/`liveSnapshotFor`/`cheatArgError`), `server/cheathist.js`, `tests/cheatrgss.test.js`, `docs/audit/087-inspector-design.md` (версия 01:45), `docs/audit/cheats.md`, `docs/audit/engines.md`, `docs/audit/translation.md`, `docs/AUDIT-FIXES-087.md`, `docs/TODO-087.md`.
- **Срез и оговорка о параллельной правке:** `server/cheatrgss.js` — md5 `13e179d8…`, 2096 строк; `hooks/rgss/ot_hook.rb` — `0108b4bf…`; `hooks/renpy/ot_hook.rpy` — `4a904432…`; `hooks/nw/ot_hook.js` — `7eb874e3…`; `server/renpyvars.js` — `451fb3ad…`; `server/launch.js` — `126fad7b…`. `server/index.js` и `docs/audit/087-inspector-design.md` изменялись параллельно во время аудита (index.js вырос с 4274 до ~4530 строк, дизайн-контракт обновлён в 01:45: `inspectCode(engine, kind, args)`). Номера строк `server/index.js` ниже — ориентировочные, на 01:46; опора — на имена функций/маршрутов.
- **Связанный контракт:** `docs/audit/087-inspector-design.md` (далее «контракт»): `server/gameinspector/adapters/{rgss,renpy,nwjs}.js`, `inspectCode(engine, kind, args)` в `cheatmv`/`cheatrgss`, новые act из §11 контракта. В аудированном срезе `server/cheatrgss.js` (md5 `13e179d8…`, 2096 строк) `inspectCode` ещё не было (экспорт — строка 2096). **После среза, в 01:49, параллельный W-RGSS добавил `inspectCode` и новые act** (`server/cheatrgss.js` теперь md5 `c0d69693…`, 3169 строк) — см. §4.5; разделы 3–4 про `cheatrgss.js` описывают аудированный срез и остаются планом/базой для проверки новой реализации.

---

## 1. Карта возможностей движков

### 1.1. RGSS (XP/RGSS1, VX/RGSS2, VX Ace/RGSS3, mkxp-z)

Хук загружается только под mkxp-z (`mkxp.json: preloadScript`, ставит `installRgssHook`, `server/launch.js:105-206`); нативный `Game.exe` Ruby-хук не грузит. Внутри хука доступен весь Ruby и все глобальные объекты игры — через eval-мост (`eval(code, TOPLEVEL_BINDING)`, `hooks/rgss/ot_hook.rb:1019-1033`).

**Реально доступно из игры:**

| Данные | Источник в игре | В текущем снимке `cheatrgss.js` | Что нужно инспектору |
|---|---|---|---|
| Акторы (живые) | `$game_actors[id]` | id, name, nickname, class/level/exp/hp/mp/tp/mhp/mmp/max_tp, `params` (0..7), `states`/`skills` (только имена), `inParty` (`308-349`) | + equips, next_level_exp, param base/plus/buffRate, skills/states с ID и ходами |
| Акторы (БД) | `$data_actors[id]` | name/description/class_id fallback (`317-343`) | статические поля (графика, features/обучение и т.д.) — через дампер |
| Навыки | `$data_skills[id]` | нет в снимке | список/объект: name, description, icon, cost, scope, effects, learners |
| Состояния | `$data_states[id]` | нет в снимке (только имена активных у актёра) | список/объект: restriction, turns, traits/features, кто активен |
| Предметы/оружие/броня | `$data_items/$data_weapons/$data_armors` | id/name/desc/count (лимиты 1500/800/800, `253-267`) | + параметры, effects, icon, тип/слот |
| Классы | `$data_classes` | только id/name (`350-364`) | параметры, `learnings`, traits |
| Карты | `$data_mapinfos`, `$game_map`, `$data_map*` | id/name всех карт; только текущая карта: `mapW/H`, `player`, `mapEvents` (id/name/x/y, `405-441`) | ширина/высота/tileset карты, события всех карт, страницы/условия/графика/команды |
| События текущей карты | `$game_map.events[id]` → `Game_Event`; `@event` → `RPG::Event`; `pages` → `RPG::Event::Page` | в снимке только id/name/x/y; `map.event` отдаёт trigger + команды + **только `switch1Valid`** (`1837-1872`) | полные условия страницы, графика, move/priority, активная страница, команды с параметрами |
| События других карт | `Data/Map%03d.{rvdata2,rvdata,rxdata}` через `load_data` (в `$data_mapinfos` только имена) | нет | статические страницы/условия/команды (без live-состояния) |
| Общие события | `$data_common_events` | id/name/len списка (`365-385`) | триггер, switch_id, полный список команд |
| Переключатели/переменные | `$game_switches/$game_variables`, имена `$data_system.*` | до 1500 записей (`268-307`) | значения + условия использования |
| Система/партия/игрок | `$game_party`, `$game_player`, `$game_system`, `$game_temp`, `$game_screen`, `$game_message` | gold/playtime/mapId/player/flags(noclip)/speed | по необходимости (условия, золото, etc.) |

Итог: **RGSS даёт реальные данные для инспектора почти по всем сущностям** (персонажи, навыки, состояния, предметы, оружие/броня, карты, события, классы, общие события, переключатели/переменные), но текущий снимок и `map.event` покрывают только малую часть; нужен отдельный `inspectCode` и точечные читающие Ruby-фрагменты. Ограничение — только mkxp-z-запуск (без `runtime/mkxp-z` хука нет) и версионные различия XP/VX/VX Ace (ниже).

#### Версионные различия RGSS (критично для кода инспекции)

| Что | XP (RGSS1) | VX (RGSS2) | VX Ace (RGSS3) |
|---|---|---|---|
| Макс. HP/MP | `hp`/`sp`, `maxhp`/`maxsp`; **нет `mhp/mmp/mp/tp`** | `hp`/`mp`, `maxhp`/`maxmp`; **нет `mhp/mmp/tp`** | `hp`/`mp`/`tp`, `mhp`/`mmp`/`max_tp` |
| Параметры | **нет `param(i)`**; `base_maxhp`, `base_maxsp`, `base_atk`, `base_pdef`, `base_mdef`, `base_str`, `base_dex`, `base_agi`, `base_int`; база — `$data_actors[id].parameters[row, level]` (`Table`) | **нет `param(i)`**; `base_maxhp`, `base_maxmp`, `base_atk`, `base_def`, `base_spi`, `base_agi`; база — `$data_actors[id].parameters[row, level]` | `param(0..7)` = MHP, MMP, ATK, DEF, MAT, MDF, AGI, LUK; `param_base(i)`, `param_plus(i)`, `param_buff_rate(i)`; база — `$data_classes[cid].params[i, level]` |
| Навыки | `skills` — **массив ID** (`@skills`), `learn_skill(id)`, `forget_skill(id)`, `skill_learn?(id)` | `skills` — **массив `RPG::Skill`** (`@skills` — ID), `learn_skill(id)`, `forget_skill(id)` | `skills` — массив `RPG::Skill` (`(@skills | added_skills).sort...`), `learn_skill(id)`, `forget_skill(id)` |
| Состояния | `states` — массив `RPG::State`; `add_state(id)`, `remove_state(id)`; ходы — `@states_turn` | `states` — массив `RPG::State`; `add_state(id)`, `remove_state(id)` | `states` — массив `RPG::State`; `add_state(id)`, `remove_state(id)`, `state?(id)`; ходы — `@state_turns` |
| Экипировка | `weapon_id`, `armor1_id`..`armor4_id` (5 слотов), `equip(slot, id)` (0 — снять); метода `equips` нет | `equips` (5 объектов/`nil`), `change_equip_by_id(slot, item_id)`, `change_equip(slot, item)` | `equips` (объекты/`nil`, число слотов = `equip_slots.size`), `equip_slots` (0=оружие, 1=щит, 2=голова, 3=тело, 4=аксессуар), `change_equip_by_id(slot, item_id)`, `change_equip(slot, item)` |
| Опыт/след. уровень | `exp`; `next_level_exp` нет; `next_exp_s`/`next_rest_exp_s`; `@exp_list[level]` | `exp`; `next_level_exp` нет; `next_exp_s`/`next_rest_exp_s`; `@exp_list[level]` | `exp`; `next_level_exp` (есть), `current_level_exp`, `exp_for_level(level)` |
| Партия | `$game_party.actors` — объекты `Game_Actor`; `add_actor(id)`/`remove_actor(id)` | `@actors` — **ID акторов**; `members` — объекты; `add_actor(id)`/`remove_actor(id)` | `@actors` — **ID акторов**; `members`/`all_members` — объекты; `add_actor(id)`/`remove_actor(id)` |
| Смена класса | `class_id=` (нет `change_class` в списке методов) | `class_id=` | `change_class(class_id, keep_exp = false)` |
| Восстановление | `recover_all` может отсутствовать — проверять `respond_to?`/фолбэк | `recover_all` | `recover_all` |

### 1.2. Ren'Py

- **Реально доступно: только переменные store** (`renpy.store`), и только простые типы: `bool/int/long/float/str/unicode` (фильтр `ot_vars_simple`, `hooks/renpy/ot_hook.rpy:376-379`; сборка снимка — `469-490`).
- Ограничения (должны быть явно в `capabilities.notes` и UI):
  - нет сущностей «персонаж/навык/состояние/предмет/экипировка/карта/событие»; `Character(...)` и объекты игры — не данные инспектора; статистика героя доступна только если игра хранит её в простых переменных store;
  - имена переменных — Python-идентификаторы (`[A-Za-z_][A-Za-z0-9_]{0,63}`, без `__`, `server/renpyvars.js:21-37`), не локализуемы как «игровые имена»;
  - значения — только `repr()[:199]` в снимке (`hooks/renpy/ot_hook.rpy:485`), `repr()[:500]` в результате команды (`438`); объекты/списки/словари/functions/modules не отдаются;
  - сервер хранит ≤200 переменных (сортировка по имени, `server/renpyvars.js:215-233`), лишние молча отбрасываются; `MAX_VALUE_LEN=200` (`renpyvars.js:24`), длина значения в снимке 199;
  - запись — `set` (строка-значение исполняется как Python-выражение `eval(raw, ns)`, `hooks/renpy/ot_hook.rpy:411-420`), `inc/dec` (число), `get`; очередь ≤100, TTL 60 с, повторная доставка через 10 с (`renpyvars.js:25-28, 155-172`);
  - `liveSnapshotFor` (`server/index.js:553-568`) для `renpy` возвращает ошибку «читы для движка не поддерживаются: renpy» (`cheatLibFor`, `461-465`) — **снимок Ren'Py для инспектора надо брать из `renpyVars.snapshotFor(exe)` (`renpyvars.js:237-259`), а не из `snapshotFor` контракта в его нынешнем виде**;
  - `cheatEngineOf` распознаёт Ren'Py только по `game/*.rpy` (`server/index.js:449-450`), а `installRenpyHook` — по `renpy/` или `*.rpy[c|m]` (`launch.js:310-315`): сборка только с `.rpyc` получит хук, но движок в читах/инспекторе определится как `''`.
- Инспектор для Ren'Py: `canInspect` — только тип `variable` (лучше в notes: «только простые переменные store»), `canPreview:false`, `canSimulate:false`, `canActivateCondition:false`, `canEdit` — только переменные через `/api/renpy/vars/set`, `canRestore:false`, `supportedConditionTypes:[]`.

### 1.3. NW.js

- Хук `hooks/nw/ot_hook.js` — только DOM-перевод (MutationObserver, CJK-текст), шрифт/масштаб и hello (`412-442`). Нет `OT_CHEAT_FILE`, нет `/api/game/commands`, нет переменных, нет оверлея, нет инспектора.
- `cheatEngineOf` определяет `nw` только по `package.json` (`server/index.js:451`), тогда как `installNwHook` ставит хук на любой `index.html` без маркеров MV/MZ/Ren'Py (`launch.js:218-232`) — расхождение детекта.
- Инспектор для NW.js: `canInspect:false`, `canPreview:false`, `canSimulate:false`, `canActivateCondition:false`, `canEdit:false`, `canRestore:false`, `supportedConditionTypes:[]`, notes: «NW.js: инспектор сущностей не поддерживается (только перевод DOM и шрифт)». Любые действия инспектора — `unsupported`.

---

## 2. Конкретные Ruby-конструкции для RGSS-инспекции

Все фрагменты исполняются через `eval(code, TOPLEVEL_BINDING)` в потоке eval-моста (`ot_hook.rb:1019-1033`). Правила: обёртка `(lambda do ... end).call` + `rescue Exception`; только чтение для inspect; все id — целые из белого диапазона; на всё — `respond_to?`/`rescue`; строки перед JSON — в UTF-8 с заменой битых байтов; лимиты на массивы/страницы/команды. **Не выполнять `eval` пользовательских строк из запроса.**

### 2.1. Персонаж: параметры, навыки, состояния, экипировка, опыт

```ruby
# Внутри (lambda do ... end).call; _id — Integer > 0
_a  = $game_actors[_id]                      # XP/VX/VX Ace — Game_Actors#[]; nil если нет
_da = $data_actors[_id]
# --- параметры (0..7 в VX Ace; в XP/VX param(i) НЕТ) ---
_params = if _a.respond_to?(:param)          # VX Ace
  (0..7).map do |i|
    { 'id' => i,
      'value'    => (_a.param(i) rescue nil),
      'base'     => (_a.respond_to?(:param_base) ? (_a.param_base(i) rescue nil) : nil),
      'plus'     => (_a.respond_to?(:param_plus) ? (_a.param_plus(i) rescue nil) : nil),
      'buffRate' => (_a.respond_to?(:param_buff_rate) ? (_a.param_buff_rate(i) rescue nil) : nil) }
  end
elsif _a.respond_to?(:base_atk) && _a.respond_to?(:base_spi) # VX: 6 параметров
  %w[base_maxhp base_maxmp base_atk base_def base_spi base_agi].each_with_index.map do |m, i|
    { 'id' => i, 'value' => (_a.send(m) rescue nil), 'source' => 'base_' }
  end
else                                         # XP: 9 базовых (maxhp/maxsp + 7 боевых)
  %w[base_maxhp base_maxsp base_atk base_pdef base_mdef base_str base_dex base_agi base_int]
    .each_with_index.map { |m, i| { 'id' => i, 'value' => (_a.send(m) rescue nil), 'source' => 'base_' } }
end
# --- навыки: XP skills = ID, VX/Ace skills = RPG::Skill ---
_skills = (_a.skills rescue []).map { |s| s.is_a?(Integer) ? $data_skills[s] : s }.compact.map do |s|
  { 'id' => s.id, 'name' => s.name.to_s,
    'iconIndex' => (s.respond_to?(:icon_index) ? s.icon_index : nil),
    'iconName'  => (s.respond_to?(:icon_name)  ? s.icon_name.to_s : nil),
    'mpCost'    => (s.respond_to?(:mp_cost) ? s.mp_cost : (s.respond_to?(:sp_cost) ? s.sp_cost : nil)),
    'tpCost'    => (s.respond_to?(:tp_cost) ? s.tp_cost : nil) }
end
# --- состояния: объекты; ходы — @state_turns (Ace) / @states_turn (XP) ---
_turn_vars = _a.instance_variable_get(:@state_turns) || _a.instance_variable_get(:@states_turn) || {}
_states = (_a.states rescue []).compact.map do |s|
  { 'id' => s.id, 'name' => s.name.to_s,
    'turns' => (_turn_vars[s.id] rescue nil),
    'restriction' => (s.respond_to?(:restriction) ? s.restriction : nil) }
end
# --- экипировка ---
_equips = if _a.respond_to?(:equips)          # VX / VX Ace: массив объектов/ nil
  _a.equips.each_with_index.map do |e, slot|
    _kind = e.is_a?(RPG::Weapon) ? 'weapon' : (e.is_a?(RPG::Armor) ? 'armor' : '')
    { 'slot' => slot, 'kind' => _kind, 'id' => (e ? e.id : 0), 'name' => (e ? e.name.to_s : '') }
  end
else                                          # XP: только ivar-id слотов
  _slot_ids = [_a.weapon_id, _a.armor1_id, _a.armor2_id, _a.armor3_id, _a.armor4_id]
  _slot_ids.each_with_index.map do |eid, slot|
    _it = slot == 0 ? $data_weapons[eid] : $data_armors[eid]
    { 'slot' => slot, 'kind' => slot == 0 ? 'weapon' : 'armor', 'id' => eid.to_i, 'name' => (_it ? _it.name.to_s : '') }
  end
end
# --- опыт / следующий уровень ---
_exp = (_a.exp rescue 0).to_i
_next_exp = if _a.respond_to?(:next_level_exp)
  (_a.next_level_exp rescue nil)              # VX Ace
else
  _list = _a.instance_variable_get(:@exp_list) # XP/VX: массив порогов по уровням
  (_list.is_a?(Array) ? _list[_a.level.to_i + 1] : nil)
end
```

Замечания:
- В XP `mhp/mmp/mp/max_tp/tp` **не существуют**; использовать `maxhp/maxsp`, `hp/sp`. В VX — `maxhp/maxmp`, `hp/mp`. Только VX Ace — `mhp/mmp/tp/max_tp` и `param(i)`.
- `skills` в XP — ID; в VX/VX Ace — объекты. В VX Ace `skills` включает навыки из `added_skills` (features), поэтому `forget_skill` не снимет навык, добавленный способностью/экипировкой — это надо помечать в UI (`warnings`/notes).
- Состояния в VX/VX Ace могут содержать `nil`; ходы в XP лежат в `@states_turn`, в VX Ace — в `@state_turns` (проверять оба ivar).
- `exp` в VX/VX Ace — текущее значение; `next_level_exp` есть только в VX Ace; для XP/VX порог берётся из `@exp_list[level + 1]` (или `next_exp_s` — но это строка для UI).

### 2.2. Страница события: условия, графика, команды

`RPG::Event` (`@event` у `Game_Event`) содержит `pages` (Array of `RPG::Event::Page`); у страницы: `condition`, `graphic`, `trigger`, `move_type`, `move_speed`, `move_frequency`, `move_route`, `walk_anime`, `step_anime`, `direction_fix`, `through`, `priority_type` (VX/VX Ace) / `always_on_top` (XP), `list` (Array of `RPG::EventCommand`). `Game_Event#list` возвращает список активной страницы (если страница выбрана).

**Поля `RPG::Event::Page#condition`:**

| Поле | XP | VX | VX Ace | Смысл (AND для всех условий) |
|---|---|---|---|---|
| `switch1_valid`, `switch1_id` | да | да | да | `$game_switches[id]` истинно |
| `switch2_valid`, `switch2_id` | да | да | да | `$game_switches[id]` истинно |
| `variable_valid`, `variable_id`, `variable_value` | да | да | да | `$game_variables[id] >= value` (не `==`!) |
| `self_switch_valid`, `self_switch_ch` | да | да | да | `$game_self_switches[[map_id, event_id, ch]]` |
| `item_valid`, `item_id` | **нет** | да | да | `$game_party.item_number($data_items[id]) > 0` |
| `actor_valid`, `actor_id` | **нет** | да | да | `$game_actors[id]` в `$game_party.members` (в XP — `$game_party.actors`) |

В Ruby поля читаются как методы: `c.switch1_valid`, `c.switch1_id`, `c.switch2_valid`, `c.switch2_id`, `c.variable_valid`, `c.variable_id`, `c.variable_value`, `c.self_switch_valid`, `c.self_switch_ch`; в VX/VX Ace — `c.item_valid`, `c.item_id`, `c.actor_valid`, `c.actor_id` (проверять `respond_to?`).

```ruby
_ge = ($game_map && $game_map.events) ? ($game_map.events[_eid] || $game_map.events[_eid.to_s]) : nil
_ev = _ge ? (_ge.instance_variable_get(:@event) || _ge) : nil
_pages = (_ev && _ev.respond_to?(:pages) ? _ev.pages : []).to_a.each_with_index.map do |pg, _idx|
  c = pg.condition
  _cond = {
    'switch1'    => { 'valid' => !!c.switch1_valid, 'id' => c.switch1_id.to_i },
    'switch2'    => { 'valid' => !!c.switch2_valid, 'id' => c.switch2_id.to_i },
    'variable'   => { 'valid' => !!c.variable_valid, 'id' => c.variable_id.to_i, 'value' => c.variable_value.to_i },
    'selfSwitch' => { 'valid' => !!c.self_switch_valid, 'ch' => c.self_switch_ch.to_s },
    'item'       => (c.respond_to?(:item_valid) ? { 'valid' => !!c.item_valid, 'id' => c.item_id.to_i } : nil),
    'actor'      => (c.respond_to?(:actor_valid) ? { 'valid' => !!c.actor_valid, 'id' => c.actor_id.to_i } : nil)
  }
  _g = pg.graphic
  _gfx = {
    'tileId' => (_g.tile_id rescue 0),
    'characterName' => ((_g.character_name rescue '').to_s),
    'characterIndex' => (_g.respond_to?(:character_index) ? (_g.character_index rescue 0) : nil),
    'characterHue' => (_g.respond_to?(:character_hue) ? (_g.character_hue rescue 0) : nil),
    'direction' => (_g.direction rescue 0), 'pattern' => (_g.pattern rescue 0),
    'opacity' => (_g.respond_to?(:opacity) ? (_g.opacity rescue 255) : nil),
    'blendType' => (_g.respond_to?(:blend_type) ? (_g.blend_type rescue 0) : nil)
  }
  _cmds = (pg.list || []).to_a.first(1000).map do |cm|
    { 'code' => cm.code.to_i, 'indent' => cm.indent.to_i,
      'parameters' => _ot_dump.call(cm.parameters, 3) }
  end
  { 'index' => _idx, 'conditions' => _cond,
    'trigger' => pg.trigger.to_i,
    'moveType' => pg.move_type.to_i, 'moveSpeed' => pg.move_speed.to_i, 'moveFrequency' => pg.move_frequency.to_i,
    'walkAnime' => !!pg.walk_anime, 'stepAnime' => !!pg.step_anime,
    'directionFix' => !!pg.direction_fix, 'through' => !!pg.through,
    'priorityType' => (pg.respond_to?(:priority_type) ? pg.priority_type.to_i : nil),
    'alwaysOnTop' => (pg.respond_to?(:always_on_top) ? !!pg.always_on_top : nil),
    'graphic' => _gfx,
    'moveRoute' => (pg.respond_to?(:move_route) && pg.move_route ? _ot_dump.call(pg.move_route, 3) : nil),
    'commands' => _cmds }
end
```

Особенности:
- **Активная страница** в движке — последняя страница, у которой все условия истинны (перебор `pages` с конца). Для текущей карты live-состояние можно взять у `Game_Event` (`@page` / вычислением условий по `$game_switches`, `$game_variables`, `$game_self_switches`, `$game_party`); для других карт — только расчёт по серверному снимку/живым значениям, `activePageIndex = null`.
- **Команды** — `RPG::EventCommand#code/#indent/#parameters`. `parameters` — массив скаляров, но в командах вроде 509 (set move route) содержит вложенные массивы/`RPG::MoveCommand`; текущий `to_s` их теряет (`cheatrgss.js:1856`). Нужен рекурсивный дампер с лимитами.
- **Коды команд различаются между XP/VX/VX Ace** (особенно `111` conditional branch, `121/122` switch/variable, `509` move route, `101/401`, `102/402/403`, `108/408`, `117`, `201`, `355/655`). Парсер условий команд должен учитывать версию (в `inspect` отдавать сырые `code/indent/parameters`, серверный `conditions.js` — декодировать по таблице версии; неизвестный код не ломать).
- **События других карт:** в `$game_map.events` их нет. Читать `RPG::Map` через `load_data` с фиксированным форматом пути (id — только Integer, расширение — из белого списка; cwd игры = каталог игры):
  ```ruby
  _mid = _id.to_i
  _ext = %w[rvdata2 rvdata rxdata].find { |e| File.exist?("Data/Map" + format('%03d', _mid) + '.' + e) }
  _map = _ext ? load_data("Data/Map" + format('%03d', _mid) + '.' + _ext) : nil  # RPG::Map; _map.events — Hash id=>RPG::Event
  ```
  `load_data` на чужом/битом файле ловить `rescue Exception`; не читать `Data/Map*` в цикле по всем картам без лимита.
- **Графика страницы:** XP: `tile_id, character_name, character_hue, direction, pattern, opacity, blend_type`; VX/VX Ace: `tile_id, character_name, character_index, direction, pattern`. В VX/Ace `character_index` 0..7; в XP спрайт-лист 4×4 без индекса.
- **Триггеры:** `trigger` 0 действие / 1 касание игрока / 2 касание события / 3 autorun / 4 parallel (одинаково в трёх версиях). `move_type`: 0 фиксировано / 1 случайно / 2 приближение / 3 своя траектория. `priority_type` (VX/VX Ace): 0 ниже / 1 как персонажи / 2 выше; в XP — `always_on_top`.

### 2.3. Навыки, состояния, предметы, классы как объекты

Вместо жёсткого перечисления полей (они различаются) использовать общий безопасный дампер `RPG::*` объектов:

```ruby
# _ot_dump.call(value, depth) внутри lambda; лимиты 200 элементов, глубина 3, защита от циклов по object_id
_ot_dump = lambda do |v, d, seen = {}|
  return nil if v.nil?
  return true if v == true
  return false if v == false
  return v if v.is_a?(Integer)
  return v.to_s.encode('UTF-8', invalid: :replace, undef: :replace) if v.is_a?(String) || v.is_a?(Symbol)
  return v.to_s if v.is_a?(Numeric)
  return nil if d <= 0
  if v.is_a?(Array)
    v.first(200).map { |x| _ot_dump.call(x, d - 1, seen) }
  elsif v.is_a?(Hash)
    h = {}; v.each { |k, x| break if h.size >= 200; h[k.to_s] = _ot_dump.call(x, d - 1, seen) }; h
  elsif v.respond_to?(:instance_variables) && !v.instance_variables.empty?
    oid = v.object_id
    return { '__ref' => v.class.to_s } if seen[oid]
    seen[oid] = true
    h = { '__class' => v.class.to_s }
    v.instance_variables.each do |iv|
      break if h.size >= 200
      h[iv.to_s] = (_ot_dump.call(v.instance_variable_get(iv), d - 1, seen) rescue '<error>')
    end
    h
  else
    (v.respond_to?(:name) ? v.name.to_s : v.to_s)
  end
end
```

Что важно для сущностей:
- **Навык** (`$data_skills[id]`): `id, name, description, icon_index` (VX/VX Ace) / `icon_name` (XP); стоимость: `mp_cost` (VX/VX Ace) / `sp_cost` (XP; в VX — `mp_cost`), `tp_cost` (VX Ace); `scope`, `occasion`, `hit_type`, `success_rate`, `repeats`, `speed`, `tp_gain` (VX Ace); `damage` (VX Ace — `RPG::Damage`), `effects` (VX Ace — `RPG::UsableItem::Effect` code/data_id/value1/value2), `plus_state_set`/`minus_state_set` (XP/VX); `required_wtype_id1/2` (VX Ace); `common_event_id` (XP/VX). Связи «кто учит» — `$data_classes[cid].learnings` (`RPG::Class::Learning`: `level`, `skill_id`, в VX Ace ещё `note`).
- **Состояние** (`$data_states[id]`): `id, name, icon_index` (VX/VX Ace; в XP иконки состояния как `icon_name` нет — не выдумывать), `restriction`, `priority`, `min_turns`, `max_turns`, `auto_removal_timing`, `remove_at_battle_end`, `remove_by_damage`, `chance_by_damage`, `remove_by_walking`, `steps_to_remove`, `motion` (VX Ace), `features` (VX Ace, `RPG::BaseItem::Feature` code/data_id/value), в XP — другой набор (`restriction`, `magic_number`, `magic_plus`, `attack_number`, `attack_plus`, статы, `damage_rate` и т.п.). Кто активен — из `$game_actors[id].states` (объекты; в XP сравнение по id).
- **Предмет/оружие/броня**: `$data_items[id]`, `$data_weapons[id]`, `$data_armors[id]`; `icon_name` (XP) / `icon_index` (VX/VX Ace); `effects`/`plus_state_set`/`minus_state_set`; у брони XP/VX `kind` (слот), у VX Ace `etype_id`/`atype_id`; `params` (VX Ace — `RPG::BaseItem#params` массив 8).
- **Класс**: `$data_classes[id]`; `learnings`, `params`/`parameters` (`Table` в XP/VX; в VX Ace `params` — таблица `Table` 8×N), `features` (VX Ace), `exp_params` (VX Ace).
- **Общее событие**: `$data_common_events[id]`: `id, name, trigger, switch_id, list` (массив `RPG::EventCommand`).
- **Переменная/переключатель**: значение — `$game_variables[id]` / `$game_switches[id]`; имя — `$data_system.variables[id]` / `$data_system.switches[id]`; для инспектора-связей — кто читает/пишет (анализ команд и страниц).

### 2.4. Новые действия для `GENERATORS` (контракт §11)

Сигнатуры аргументов: `skill.learn`/`skill.forget` `{id: actorId, skillId}`, `state.add` `{id: actorId, stateId, turns?}`, `state.remove` `{id, stateId}`, `equip.set` `{id, slot, equipId, kind:'weapon'|'armor'|''}`, `actor.recover` `{id}`. Все id — целые > 0, `slot >= 0`, `equipId >= 0`, `kind ∈ '', 'weapon', 'armor'`; проверка в `cheatArgError` (`server/index.js:3293+`) до постановки в очередь и в Ruby (существование `$data_*`).

```ruby
# skill.learn (XP/VX/VX Ace — learn_skill принимает ID навыка)
_sk = $data_skills[_sid]
if _sk.nil? then 'error: нет навыка' else
  if _a.respond_to?(:learn_skill)
    _a.learn_skill(_sid)
  else
    _arr = _a.instance_variable_get(:@skills)
    _arr.push(_sid) if _arr.is_a?(Array) && !_arr.include?(_sid)
    (_a.refresh if _a.respond_to?(:refresh)) rescue nil
  end
  # фактическое состояние: skills -> id; VX Ace добавит и feature-навыки
  { 'ok' => true, 'id' => _id, 'skillId' => _sid,
    'skills' => (_a.skills rescue []).map { |s| s.is_a?(Integer) ? s : s.id } }
end

# skill.forget: _a.forget_skill(_sid); фолбэк @skills.delete(_sid); refresh
# состояние: @skills (ID) — в VX Ace feature-навык останется в skills, это честно вернуть в warnings

# state.add: _a.add_state(_sid); если передан turns:
_iv = _a.instance_variable_get(:@state_turns) || _a.instance_variable_get(:@states_turn)
_iv[_sid] = _turns.to_i if _iv.is_a?(Hash)
# state.remove: _a.remove_state(_sid)

# equip.set: _slot 0..4 (VX Ace — 0..equip_slots.size-1)
if _a.respond_to?(:change_equip_by_id)        # VX и VX Ace (change_equip_by_id(slot, item_id))
  _a.change_equip_by_id(_slot, _equip_id)      # _equip_id == 0 -> nil (снять)
elsif _a.respond_to?(:equip)                  # XP: equip(equip_type, id), 0 — снять
  _a.equip(_slot, _equip_id)
else
  # фолбэк: @weapon_id/(armor1..4)_id для XP; для VX/VX Ace — change_equip (item/nil)
end
(_a.refresh if _a.respond_to?(:refresh)) rescue nil
# вернуть фактический слот: id/name/kind из equips/ivar

# actor.recover: _a.recover_all если есть; иначе hp/maxhp, mp(maxmp)/sp(maxsp) и снятие состояний
```

Важно: в XP `equip(slot, id)` принимает **id** (0 — снять), в VX/VX Ace `change_equip_by_id(slot, id)` тоже id, а `change_equip(slot, item)` — объект/`nil`. Не вызывать `change_equip(slot, equip_id)` с числом в VX/VX Ace. В VX Ace `change_equip_by_id` учитывает `equip_slots` (0=оружие, иначе броня); в VX `change_equip_by_id` первый слот может быть двуручным/двухоружейным — проверять `two_swords_style` при желании. `state.add` в XP/VX может принимать необязательный `force`; вызов с одним аргументом совместим.

---

## 3. Проблемы, баги, регрессии и расхождения (file:line)

### 3.1. `server/cheatrgss.js` (снимок, map.event, действия)

| # | Место | Суть | Влияние |
|---|---|---|---|
| R1 | `server/cheatrgss.js:145-160`, `340` | `_params` вызывает только `a.param(pi)`; в **XP и VX метода `param` нет** (XP — `base_maxhp/base_maxsp/base_atk/base_pdef/base_mdef/base_str/base_dex/base_agi/base_int`, VX — `base_maxhp/base_maxmp/base_atk/base_def/base_spi/base_agi`) | В снимке XP/VX `params` — массив `nil`; кнопки Param в MCenter/инспекторе пустые |
| R2 | `server/cheatrgss.js:337-339`, `724-749` | Снимок читает `mhp`, `mmp`, `tp`, `max_tp`; в XP это `maxhp/maxsp` и `sp` (не `mp`), в VX — `maxhp/maxmp`; `mp` в XP отсутствует | У XP: `hp` есть, а `mhp/mp/mmp` = 0; у VX `mhp/mmp` = 0; `actor.set` для `mp` в XP вернёт «не поддерживается движком», cap по `mhp/mmp` не работает (R2) |
| R3 | `server/cheatrgss.js:162-168`, `341-342` | `_names_of` для навыков: в XP `Game_Actor#skills` возвращает **массив ID** (не объекты); `x.respond_to?(:name)` = false → `x.to_s` = "12" | В снимке XP навыки актёра — числа-строки вместо имён; инспектор не сможет связать навык с `$data_skills` без нормализации |
| R4 | `server/cheatrgss.js:335-343`, `308-349` | В снимке актёра нет `equips`, `next_level_exp`, ID состояний/навыков, `param_base/plus/buffRate`, `state_turns` | Требования ТЗ 0.87 (параметры, навыки, состояния, экипировка) снимком не закрываются; нужен `inspectCode` |
| R5 | `server/cheatrgss.js:1837-1872` (`1861-1866`) | `map.event` читает только `condition.switch1_valid`; не читает `switch1_id`, `switch2_*`, `variable_*`, `self_switch_*`, `item_*`, `actor_*`; страница отдаёт только `trigger/list/cond` | Инспектор не может проверить/активировать условия, показать графику/приоритет/маршрут; ТЗ по условиям страниц не выполнено |
| R6 | `server/cheatrgss.js:1852-1858` | Параметры команд: не-скаляры превращаются в `q.to_s` (`RPG::MoveCommand`/вложенные массивы → `#<...>`); нет лимита на число страниц/команд | Потеря данных команд (509 move route, сложные параметры), риск огромного ответа на длинных событиях |
| R7 | `server/cheatrgss.js:1841`, `1879`, `1956`, `1972`; снимок `405-441` | `map.event`, `eventStart`, `eventSelfSwitch`, `eventErase`, `eventMove` работают только с `$game_map.events` текущей карты; `mapEvents` снимка — только текущая карта | Нельзя инспектировать события других карт; ТЗ «карта: события, страницы…» ограничено текущей картой; для остальных нужен `load_data` |
| R8 | `server/cheatrgss.js:1875-1926` | `map.eventStart`: берёт `ge.list` (только активная страница), не проверяет, что страница активна/условия выполнены; `interp.setup(lst, _id)` вызывается из фонового eval-потока и мутирует интерпретатор параллельно игровому циклу | Запуск события может не сработать/сработать не с той страницей; гонка с главным потоком; для `run-event` инспектора нужно явно документировать и проверять |
| R9 | `server/cheatrgss.js:756-784` (`774-780`) | `rbActorParty` при неудаче `add_actor` пушит **объект `Game_Actor`** в `$game_party.@actors`; в VX и VX Ace `@actors` — массив **ID** (в XP — объекты) | При срабатывании фолбэка (кастомная партия/лимит) партия VX/VX Ace ломается: `members` пытается взять `$game_actors[<Game_Actor>]` |
| R10 | `server/cheatrgss.js:908-910` | `rbMapToggleAllConditions` = `rbToggleSelfSwitch(['A'])` — не анализирует условия страниц, а переключает self-switch A всех событий | Кнопка «Toggle All Conditions» фактически дублирует частичный self-switch-тогл; условия инспектора (план активации) будут отдельным — не использовать этот act для условий |
| R11 | `server/cheatrgss.js:1929-1949` | `map.eventSelfSwitch` не проверяет существование события на карте, ставит ключ `$game_self_switches[[map_id, id, ch]]`; только текущая карта | Можно создать ключ для несуществующего события; для других карт не работает |
| R12 | `server/cheatrgss.js:1560-1627` (`1624`) | `doc.get` возвращает уже сериализованную JSON-строку, а не объект (в отличие от MV); `/api/cheat/act` отдаёт строку | UI/инспектор получают строку вместо структуры; для инспектора не использовать `doc.get`, ввести `inspectCode` |
| R13 | `server/cheatrgss.js:442-470` | В снимке нет `scanLocks` (активные локи Data Lock), `pass: []`; `flags` — только noclip (остальные всегда false) | Известное ограничение; не относится к инспектору напрямую, но UI показывает недоступные флаги |
| R14 | `server/cheatrgss.js:1995-2034`, `2036`, `2096` (срез 13e1…; после 01:49 — 3061-3169) | В аудированном срезе в `GENERATORS`/`ACTS` не было `skill.learn/forget`, `state.add/remove`, `equip.set`, `actor.recover`; не было `inspectCode`. **После среза W-RGSS добавил их** (`c0d696…`, см. §4.5) | В срезе контракт 0.87 не был реализован; новая реализация требует проверки на XP/VX (см. §4.5) |
| R15 | `server/cheatrgss.js:405-441`, `1837-1872` | `mapEvents`/`map.event` не отдают `erased`, число страниц, активную страницу, имя через единый fallback; `map.event` ищет `events[_id]` без строкового ключа (в снимке поддерживаются Hash/Array) | Список событий неполон для UI (стёртые/страницы); в части игр ключ может быть строкой — событие «не найдено» |

### 3.2. `hooks/rgss/ot_hook.rb` (хук RGSS)

| # | Место | Суть | Влияние |
|---|---|---|---|
| RH1 | `hooks/rgss/ot_hook.rb:923-930`, `940-948` | `OpenTranslatorCheats.apply!` ловит `StandardError` вокруг `eval(cmd)`, поток — тоже `StandardError`; `SyntaxError` (ScriptError) не ловится | Одна синтаксически битая команда в файле читов убивает поток перечитывания читов навсегда (до перезапуска игры); в eval-мосте rescue Exception — там ок |
| RH2 | `hooks/rgss/ot_hook.rb:999-1078` (`1019-1033`), `904-935` | Два фоновых потока (читы и eval) исполняют `eval` в игре без общей блокировки; eval-мост — в фоновом Ruby-потоке, `Game_Message`-патчи — в главном | Гонки при одновременном изменении `$game_*`; инспекторские `inspectCode` и новые act также пойдут из фонового потока |
| RH3 | `hooks/rgss/ot_hook.rb:1004-1014`, `970-996` (`980`) | `json_safe` при ошибке JSON возвращает `v.to_s`; `bridge_request` затем `JSON.generate(payload)` может упасть на невалидном UTF-8 (Shift-JIS/битые строки) → rescue `[0,nil]` без лога | Результат (снимок/инспекция/текст ошибки) молча теряется; сервер ждёт 5 с и получает timeout |
| RH4 | `hooks/rgss/ot_hook.rb:69-97` (`76-77`, `82`) | `translate` синхронный `Net::HTTP`: `open_timeout=10`, `read_timeout=20`; вызывается из `tr` (`540`) в главном потоке (Game_Message#add, Window_Message, ChoiceList, Command, Help, `finish` probe) | Каждая новая строка/пункт меню блокирует игру до 30 с; массив строк переводится последовательно |
| RH5 | `hooks/rgss/ot_hook.rb:102-112` (`106-107`), `114-125` (`118`) | `overlay_toggle` — синхронный `Net::HTTP` 3/5 с; `copy_last` — `IO.popen('clip','wb')` без таймаута; вызываются из `mapper_run` (`166-169`) через `Input.trigger?` (`448`) в главном потоке | Нажатие клавиши маппера может подвесить игру на секунды (clip.exe/мост) |
| RH6 | `hooks/rgss/ot_hook.rb:139-155` (`144-145`), `176-194` (`180-181`), `499`, `480` | `mapper_load` (5/10 с) и `hello` (5/10 с) выполняются синхронно при загрузке preload-скрипта; `launch.js:634` всегда ставит `OT_MAPPER=1` | Запуск игры ждёт до 15 с при недоступном/медленном мосте (плюс `ensure_bridge`) |
| RH7 | `hooks/rgss/ot_hook.rb:795-809` (`803`), `811-835`, `842-853` | `finish` после патча синхронно шлёт `hello` и пробный `translate('こんにちは')` (до 30 с); первый вызов `patch!` идёт из главного потока при загрузке | Загрузка игры может встать на 30 с из-за пробного перевода |
| RH8 | `hooks/rgss/ot_hook.rb:1095-1106`, `1111-1136`, `1140` | `ensure_bridge` при `OT_BRIDGE` пустом (прямой запуск) делает `ping_bridge` (2/2 с) и `40.times { sleep 0.5; ping }`: заявлено «до 20 с», фактически каждый ping может добавить до 2 с (худший случай ~100 с); вызывается на загрузке хука | Прямой запуск игры с недоступным мостом зависает на старте на десятки секунд |
| RH9 | `hooks/rgss/ot_hook.rb:203-221` (`206`) | `overlay_push` на **каждую** строку (включая кэш-хит из `translate:94`) создаёт новый `Thread.new` (таймауты 2/3 с) | Неограниченный рост потоков при длинных сценах; очередь/воркер нужны |
| RH10 | `hooks/rgss/ot_hook.rb:359-380` (`363-364`), `382-393` | `OpenTranslatorLiveFont` опрашивает `/api/game/font` каждые 0.4 с (2/3 с таймауты) в фоне | 2,5 HTTP-запроса/с постоянно, даже без изменений; нагрузка/лог-шум |
| RH11 | `hooks/rgss/ot_hook.rb:66`, `87`, `91`; `231-237` | `CACHE`/`LAST_TEXT` без ограничения размера; кэш не чистится (кроме `translate-retry`) | Память растёт на длинных играх (не критично, но для инспектора/долгих сессий стоит LRU) |

### 3.3. `server/index.js` (детект/интеграция)

| # | Место | Суть | Влияние |
|---|---|---|---|
| I1 | `server/index.js:445-464` (`451` до `453`) | `cheatEngineOf`: проверка `package.json` → `'nw'` стоит **раньше** проверки RGSS (`Data/Scripts.*`); RGSS-папка с `package.json` определится как `nw` | RGSS-игра потеряет читы/инспектор; порядок проверок надо исправить (RGSS/renpy раньше nw или уточнять `nw` по `package.json` + `nw.dll`/`index.html`) |
| I2 | `server/index.js:449-450` vs `server/launch.js:310-315` | Детект Ren'Py в читах — только `game/*.rpy`; установщик хука — `renpy/` или `*.rpy[c|m]` | Ren'Py-сборка только с `.rpyc` получает хук, но `cheatEngineOf` вернёт `''` → инспектор/UI не увидят движок |
| I3 | `server/index.js:441-443` | `cheatEngineOf` требует абсолютный путь (`path.isAbsolute`), иначе `''`; ключи `engine-scan.json` — lower-case без `trim` | Относительный путь/пробелы в пути могут дать «движок неизвестен» |
| I4 | `server/index.js:451` vs `server/launch.js:218-232` | `nw` определяется по `package.json`, а `installNwHook` ставит хук на любой `index.html` без MV/MZ/Ren'Py | HTML-игра без `package.json` получает хук, но движок `''` (для инспектора всё равно unsupported, но UI/диагностика врут) |
| I5 | `server/index.js:553-568`, `461-465` | `liveSnapshotFor` возвращает ошибку для `renpy`/`nw` (нет `cheatLibFor`); контракт инспектора передаёт его как `snapshotFor` | Ren'Py-адаптер «только переменные» не сможет получить `ctx.snap`; нужен отдельный источник `renpyVars.snapshotFor(exe)` или ветка в `snapshotFor` для `renpy` |
| I6 | `server/index.js:3293-3320` (`cheatArgError`) | Валидация знает старые id-acts; для новых `skill.learn`, `skill.forget`, `state.add`, `state.remove`, `equip.set`, `actor.recover` нужны проверки `id/skillId/stateId/slot/equipId/kind` | Без обновления новые act могут пройти с `id:0`/`null`/отрицательным slot; контракт §11 требует |
| I7 | `server/index.js:532-547`, `553-568` | `waitEvalResult` ждёт 5000 мс, хук RGSS опрашивает очередь раз в 1.5 с, Ren'Py — раз в 1.5 с; при занятом main-thread хуке результат может прийти после таймаута, команда уже исполнена | `timeout` в UI при фактическом выполнении; для инспектора — лишние повторные запросы; стоит увеличить бюджет/учитывать poll |
| I8 | `server/index.js:3331+` (`/api/cheat/act`) | RGSS-строки `error:`/`not supported` уже конвертируются в `ok:false` (0.86+), это не баг; но новые act-результаты-объекты нужно проверять на `status` и на фактические данные | — |

### 3.4. `server/renpyvars.js` + `hooks/renpy/ot_hook.rpy`

| # | Место | Суть | Влияние |
|---|---|---|---|
| P1 | `server/renpyvars.js:61-62`, `82`; `server/index.js:4033+` | Ключ игры в `RenpyVars._game` — сырой `gameExe` (только `trim`), без нормализации регистра/слэшей (в остальных подсистемах `normExe`) | Дубли состояния для одного exe в разном регистре/слэшах; очередь/снимок расходятся |
| P2 | `server/renpyvars.js:155-172`; `hooks/renpy/ot_hook.rpy:443-467` | Повторная доставка команды через 10 с, если результат не пришёл; хук исполняет её повторно (`set/inc/dec`) | При потерянном POST результата `inc/dec` применяется дважды (не идемпотентно); нужен кэш выполненных id в хуке/идемпотентность |
| P3 | `server/renpyvars.js:215-259`; `hooks/renpy/ot_hook.rpy:469-490` | Снимок режет по 200 переменным (сортировка по имени), сервер отдаёт `count/total` только в ответе snapshot; `snapshotFor` не сообщает `total`/`truncated`; хук отдаёт `repr(v)[:199]` | Переменные после 200-й (по алфавиту) молча не видны; UI не знает об обрезке; ограничение нужно в capabilities/notes и в ответе |
| P4 | `hooks/renpy/ot_hook.rpy:394-441`, `443-467`, `955-961` | `ot_vars_exec` исполняет `eval` и меняет `renpy.store`/`setattr` из фонового daemon-потока (`ot_vars_thread`), а не в interaction-потоке Ren'Py | Гонки с главным потоком/rollback Ren'Py, возможны потерянные изменения; фоновая нить трогает store без синхронизации. Лучше: poll в фоне → очередь, исполнение в `config.periodic_callbacks` главного потока |
| P5 | `hooks/renpy/ot_hook.rpy:182-196` (`194`), `863-867` | `ot_overlay_push` — синхронный `urlopen(timeout=2)` внутри `_ot_say` (и `mapper_run:754`); комментарий утверждает «отдельный поток не нужен» | Каждая реплика может задерживать показ до 2 с (при недоступном/медленном мосте); нужна фоновая очередь |
| P6 | `hooks/renpy/ot_hook.rpy:110-115`, `117-171`, `701-720`, `772`, `774-836` (`805`, `817`), `970` | На init -100: `_ot_ensure_bridge` (до ~20 с+ ping), `ot_mapper_load` (`timeout=5`, всегда из-за `launch.js:634 OT_MAPPER=1`), `ot_selftest` (hello 5 с + probe translate 10 с) — всё синхронно в главном потоке | Запуск Ren'Py-игры может застыть на десятки секунд при недоступном мосте; `launch → init` таймауты складываются |
| P7 | `hooks/renpy/ot_hook.rpy:631-661` (`646`), `663-687`, `886-897` | `ot_translate` — синхронный `urlopen(timeout=10)` в interaction-потоке; меню переводит пункты **последовательно** через `ot_translate_menu_items` (каждый до 10 с) | Реплика блокирует игру до 10 с; меню из 10 пунктов — до 100 с при холодном кэше |
| P8 | `hooks/renpy/ot_hook.rpy:56-71` | Py2-фолбэк `urlopen` задаёт таймаут через **глобальный** `socket.setdefaulttimeout` и восстанавливает его; несколько потоков (main/translate + vars/font/cheat) могут перекрыть вызовы | Гонка глобального таймаута сокетов: чужой запрос может получить не тот таймаут/восстановление; нужен lock или per-connection timeout (в Py2.6+ `urlopen` поддерживает timeout; проверить сборку) |
| P9 | `hooks/renpy/ot_hook.rpy:644-658`, `172` | `_ot_cache` без ограничения размера; нет дедупликации in-flight (для главного потока не критично, но кэш растёт) | Память на длинных играх; при отключённом переводе кэш не чистится (кроме retry) |
| P10 | `hooks/renpy/ot_hook.rpy:848-853` | Первый диалог после старта вызывает `ot_apply_cheats(force=True)` в главном потоке: чтение файла + `exec` команд | Небольшой, но синхронный диск/исполнение в interaction; можно вынести в фоновый поток с последующим применением в periodic callback |
| P11 | `hooks/renpy/ot_hook.rpy:78-104`, `182-196` | `OT_GAME_EXE` fallback берёт самый большой `.exe` в `basedir`; при наличии нескольких exe может выбрать не тот; `ot_overlay_push`/hello шлют этот путь | Ключи кэша/читов/снимков могут уйти на неверный exe при direct launch с несколькими exe; minor |

### 3.5. `hooks/nw/ot_hook.js`

| # | Место | Суть | Влияние |
|---|---|---|---|
| N1 | `hooks/nw/ot_hook.js:40-83` (`64`, `68`, `78-82`) | Автозапуск моста при `OT_BRIDGE` пустом: `execFileSync(node, ['-e', PING…], {timeout:4000})` (строка 64), затем цикл до 20 с: `pingOnce()` (каждый до 4 с) + `execFileSync(node, ['-e','setTimeout…'], {timeout:2000})` (строка 81) | Синхронно блокирует загрузку страницы NW.js (рендерер) до ~20–24 с и порождает node-процесс на каждый ping; при прямом запуске игра «висит» до старта |
| N2 | `hooks/nw/ot_hook.js:296-317` (`300-304`) | `tr()` использует `fetch` **без таймаута/AbortController**; `pending[text]` остаётся навсегда, если промис не завершился | Не блокирует UI (async), но при зависшем мосте строка навсегда остаётся непереведённой и не повторяется; утечка `pending` |
| N3 | `hooks/nw/ot_hook.js:268-276`, `429` | `nwFontTick` — `fetch` каждые 2 с без таймаута; возможны наложения запросов | Мелкий фоновый шум/наложение при медленном мосте |
| N4 | `hooks/nw/ot_hook.js:415-419` | `fetch(...hello)` без `.catch`/await | Необработанный rejected promise в консоли при недоступном мосте (не ломает игру) |
| N5 | `hooks/nw/ot_hook.js:286`, `294` | Перевод только CJK-текста (`CJK`), `SKIP_TAGS`; нет читов/переменных/оверлея/инспектора | Явное ограничение: латиница/английский UI не переводятся; для инспектора NW.js — `unsupported` |

### 3.6. Что уже исправлено в 0.87 (не считать регрессией)

- Токен `X-OT-Hook` в RGSS/Ren'Py/NW-хуках (0.87/T-05): `hooks/rgss/ot_hook.rb:39-48, 76-81, 108, 147, 184, 214, 366, 979/983`; `hooks/renpy/ot_hook.rpy:83-90, 642, 709, 802`; `hooks/nw/ot_hook.js:27-33, 270, 302, 417`. NW-хук теперь умеет токен через `require('process').env` (`AUDIT-FIXES-087.md:17`).
- `cheatEngineOf` знает `Data/Scripts.rvdata` (VX) (`server/index.js:453`, было исправлено в 0.87).
- `expMult` в VX: `gain_exp(exp, show)` — обёртка с `*a` (`server/cheatrgss.js:1508-1518`, `AUDIT-FIXES-087.md:19`).
- RGSS/Ren'Py не кэшируют оригинал при ошибке/403/таймауте (`ot_hook.rb:85-87`, `ot_hook.rpy:655-658`); NW не кэширует оригинал при сбое (`ot_hook.js:307-309`).
- `rbInt`/`rbNum` корректно обрабатывают `null/''/boolean` (`cheatrgss.js:45-59`).

---

## 4. План новых действий и `inspectCode` для `server/cheatrgss.js`

### 4.1. Экспорт `inspectCode(kind, args)` (в паре с контрактом `inspectCode(engine, kind, args)`)

В `server/index.js` deps контракта: `inspectCode(engine, kind, args)` → для `rgss` вызывает `cheatrgss.inspectCode(kind, args)`. В `server/cheatrgss.js` добавить экспорт `inspectCode` (и, при желании, `inspectKinds`/`INSPECT_TYPES`), не ломая существующие экспорты.

Виды (`kind`) — минимальный набор под контракт:

1. **`list`** — `args = {type, mapId?, limit?}`; `type ∈ actor, skill, state, item, weapon, armor, map, class, common_event, switch, variable` (и `event` при `mapId` — список событий карты). Ruby возвращает `{ok, type, total, items:[...], truncated}`; элементы компактные: `{id, name, icon?, subtitle?}`; лимит 500 (серверный `MAX_LIST`). Источники: `$data_actors`, `$data_skills`, `$data_states`, `$data_items`, `$data_weapons`, `$data_armors`, `$data_mapinfos`, `$data_classes`, `$data_common_events`, `$data_system.switches/variables`; события — текущая карта `$game_map.events` (live) или `load_data` для `mapId` (статика).
2. **`entity`** — `args = {type, id, mapId?, eventId?}`; возвращает нормализованную сущность (сырые поля движка + вложенные подсказки), без вычисления `localizedName` (его делает адаптер/сервер):
   - `actor`: `id, name, nickname, description, classId, className, level, exp, nextExp, hp/mhp/mp/mmp/tp/mtp, params (value/base/plus/buffRate или base_*), skills:[{id,name,icon,mpCost,tpCost}], states:[{id,name,turns,restriction}], equips:[{slot,kind,id,name}], inParty, warnings` (навыки XP — через `$data_skills[id]`; XP/VX — без `tp`).
   - `skill`: поля `RPG::Skill` + `children`-подсказки: `learners` (классы с `learnings` уровня/навыка), `effects` (VX Ace), `requiredWtypes`; `currentState` можно не считать в Ruby (сервер по снимку актёров/навыков).
   - `state`: поля `RPG::State` + `features` (VX Ace)/аналог XP, `activeActors` (id актёров, у кого в `states` — можно в Ruby по `$game_actors` или сервер по снимку).
   - `item`/`weapon`/`armor`: поля объекта + `count` (`$game_party.item_number(obj)`), эффекты/статы.
   - `map`: `id, name` из `$data_mapinfos`; статические `width,height,tilesetName?,events:[{id,name,x,y,pages,activePage?}]`; для текущей карты — live `player`, `mapW/H`, `events` из `$game_map.events` (включая `erased`). Ширина/высота статической карты — из `load_data` `RPG::Map` (если доступно), иначе `null` + warning.
   - `event`: `mapId, eventId, name, x,y, isCurrentMap, erased, pageCount, activePageIndex (только текущая карта), pages:[{index, conditions:{...}, conditionsMet?, trigger, triggerName?, moveType, moveSpeed, moveFrequency, walkAnime, stepAnime, directionFix, through, priorityType/alwaysOnTop, graphic:{...}, moveRoute, commands:[{code,indent,parameters}]}]` — все поля из §2.2; лимиты: страниц ≤50, команд на страницу ≤1000, глубина параметров ≤3, строки ≤2000 символов.
   - `class`: id/name, `learnings:[{level, skillId, skillName}]`, `params` (Table→массив с лимитом), `features` (VX Ace).
   - `common_event`: id/name/trigger/switchId, `commands` (лимит).
   - `switch`/`variable`: id/name/current value; для variable — значение `$game_variables[id]` (примитив/строка безопасно); условия использования на сервере по данным карт.
3. **`caps`** (по желанию) — Ruby возвращает версию/возможности: наличие `RPG::Map`/`$game_map.events`, методы `param`, `equips`, наличие `$data_skills`, тип `@actors` (`Integer`/объект) — адаптер может использовать для `warnings`; не обязательно, но полезно для честных capabilities на XP/VX/VX Ace.

Технические требования к `inspectCode`:
- Каждый фрагмент — `rbCode(...)` (изолированная lambda + `rescue Exception`), только чтение, никаких `eval` над строками запроса; id — целые, проверяются в JS (`rbInt` + диапазон) и в Ruby (`$data_*[id]`, `nil` → `{ok:false,error}`).
- Никаких мутаций `$game_*`/`$data_*`; не вызывать `refresh`/`change_*` в inspect.
- Единый Ruby-дампер `_ot_dump` (см. §2.3): строки `encode('UTF-8', invalid: :replace, undef: :replace)`; `Table` отдельно (если объект `respond_to?(:xsize)` и `respond_to?(:ysize)` — читать `[x,y]` с лимитом); массивы 200, hash 200, глубина 3, `seen` по `object_id`; неизвестные объекты — `{ '__class'=>..., '__unsupported'=>true }`; никогда не возвращать сырой объект без конвертации.
- Для не-текущих карт: `load_data` с фиксированным именем `Data/Map%03d.<ext>`; расширение выбирать по `File.exist?` (`rvdata2→rvdata→rxdata`), только целочисленный `mapId` 1..9999; `rescue Exception` + warning; кэшировать загруженные `RPG::Map` в Ruby-переменной с TTL/лимитом (например, Hash до 8 карт) или читать по одному разу на запрос.
- Ответы — Hash с ключами-строками (JSON.generate); никаких символов/объектов; ошибки — `{ 'ok' => false, 'error' => ... }` (а не строка `error:`), чтобы `inspectCode` был единообразным; `actCode`-обёртки при этом оставить как есть для совместимости.

### 4.2. Новые действия (`GENERATORS`/`ACTS`, контракт §11)

| act | Ruby (XP/VX/VX Ace) | Ответ (фактическое состояние) |
|---|---|---|
| `skill.learn` `{id, skillId}` | `_a.learn_skill(_sid)` (все три; фолбэк `@skills << _sid` + refresh) | `{ok, id, skillId, skills:[id...]}`; если навык уже есть/feature — `hasSkill`/warning |
| `skill.forget` `{id, skillId}` | `_a.forget_skill(_sid)` (фолбэк `@skills.delete(_sid)` + refresh) | `{ok, id, skillId, skills:[...]}`; в VX Ace feature-навык не удаляется — `removed:false`/warning |
| `state.add` `{id, stateId, turns?}` | `_a.add_state(_sid)`; при `turns` — `@state_turns`/`@states_turn` (если Hash) | `{ok, id, stateId, states:[{id,name,turns}]}`; `turns` клампить 0..999 |
| `state.remove` `{id, stateId}` | `_a.remove_state(_sid)` | `{ok, id, stateId, states:[...]}` |
| `equip.set` `{id, slot, equipId, kind}` | VX/VX Ace: `_a.change_equip_by_id(_slot, _equip_id)`; XP: `_a.equip(_slot, _equip_id)`; проверка `$data_weapons/$data_armors[_equip_id]` и `kind`; 0 — снять | `{ok, id, equips:[{slot,kind,id,name}]}` (ошибка, если слот/предмет не существует) |
| `actor.recover` `{id}` | `_a.recover_all` (если есть) / фолбэк hp=maxhp, mp(maxmp)/sp(maxsp), снятие всех состояний, refresh | `{ok, id, hp, mp/sp, states:[]}` |

Дополнительно:
- Добавить в `GENERATORS` (и `ACTS` автоматически) все шесть; `UNSUPPORTED` оставить без изменений.
- В `server/index.js` `cheatArgError` (`3293+`) добавить: `skill.learn/skill.forget/state.add/state.remove/actor.recover` — `id > 0`; `skillId/stateId > 0`; `equip.set` — `id > 0`, `slot >= 0`, `equipId >= 0`, `kind ∈ '', 'weapon', 'armor'`.
- В `server/cheathist.js:sanitizeArgs` (`65`) добавить `skillId`, `stateId`, `slot`, `equipId` (сейчас их нет → в истории они не сохранятся); `isMutatingAct` по умолчанию `true` — новые act попадут в историю, это правильно.
- Валидацию «предмет существует и подходит слоту» делать в Ruby (в зависимости от версии: XP armor `kind` 0..3; VX Ace `etype_id`/`equip_slots`); при несоответствии возвращать `{ok:false,status:'execution_error',error}` — сервер покажет.
- Обновить `tests/cheatrgss.test.js` (контрактные ACTS) и добавить `tests/inspect-rgss-087.test.js` (см. §4.4).

### 4.3. Что должен вернуть адаптер для ТЗ (соответствие)

- Персонажи: параметры (Ace `param(i)`, XP/VX `base_*` — с пометкой источника), навыки (XP — через `$data_skills[id]`), состояния (id/имена/ходы), экипировка (слоты/предметы), уровень/опыт/следующий уровень, `inParty`; действия `actor.set` + новые `skill.*`, `state.*`, `equip.set`, `actor.recover`.
- Карта/события: события текущей карты (live) и других карт (static `load_data`); все страницы: условия (все 6 типов с `valid/id/value`), `conditionsMet`/`activePageIndex` (live для текущей, null/расчёт для остальных), триггер, графика, move/priority, команды `code/indent/parameters` (с учётом версии).
- Навыки/состояния как объекты: списки и карточки из `$data_skills`/`$data_states` + связи (классы-изучающие, эффекты, кто активен).
- Активация условий: план через существующие act (`switch.set`, `var.set`, `map.eventSelfSwitch`, `item.set`, `actor.party`, новые `skill.learn`/`state.remove`/`actor.set level`) с проверкой `recheck` по live-снимку; неактивируемые (script/сложные) — `skipped` с причиной. `map.eventStart` — только текущая карта, с confirm.

### 4.4. Тесты (минимальный набор для W-RGSS)

- `tests/inspect-rgss-087.test.js`: Ruby-баланс всех `inspectCode`-видов (`list`/`entity` для всех типов) и новых act; маркеры XP/VX/Ace-веток (`param`, `base_maxhp`, `maxhp/maxsp`, `@skills` vs `$data_skills`, `state_turns`, `equip`, `change_equip_by_id`, `next_level_exp`, `@exp_list`); проверка, что `inspectCode` не содержит мутирующих вызовов (`$game_* =`, `add_state`, `change_equip` и т.п. в `inspect`-коде); проверка полного набора полей условий (включая `switch1_id`, `switch2_valid`, `variable_value`, `self_switch_ch`, `item_valid`, `actor_valid`); проверка лимитов; фейковый хук через HTTP (как в `cheatrgss.test.js`) для `inspect` и новых act; `unsupported` для Ren'Py/NW.
- Расширить статические тесты `cheatrgss.test.js` на `rbMapEvent` (все поля условий) и `rbActorParty` (не пушить объект в ID-массив).

### 4.5. Что уже реализовано после среза (01:49) и что осталось

Параллельный W-RGSS уже добавил в `server/cheatrgss.js` (md5 `c0d69693…`, 3169 строк):
- новые act `rbSkillLearn`/`rbSkillForget`/`rbStateAdd`/`rbStateRemove`/`rbEquipSet`/`rbActorRecover` (`2008-2432`), зарегистрированы в `GENERATORS` (`3101-3106`), экспорт `inspectCode` (`3047-3059`, `3169`);
- `inspectCode` с видами `actor` (`2439-2679`), `catalog` (`2681-2778`), `map` (`2780-2946`), `mapLive` (`2948-3036`): актор отдаёт skills/states/equips/learnable (XP skills-ID уже нормализуются через `$data_skills` — `2537-2542`), `map` читает `RPG::Map` через `load_data` и отдаёт страницы с `switch1/2`, `variable`, `self_switch`, графикой, trigger/move_type/priority и командами (рекурсивный `_js`, глубина 4); `mapLive` — live x/y/direction/pageIndex/erased/selfSwitches. Это закрывает большую часть §4.1–4.2, но при быстром просмотре остаются разрывы для XP/VX и условий:
  1. `rbInspectActor` (`2513-2528`): параметры только `a.param(i)`; для XP/VX `params` будет пуст — нужен фолбэк `base_*`/`maxhp/maxsp` (R1).
  2. `rbInspectActor` (`2671-2672`, `2504-2512`, `2575-2593`, `2594-2621`): `mhp/mmp` только методами (XP/VX → 0), `nextLevelExp` только `next_level_exp` (XP/VX → null; нужен `@exp_list[level+1]`), состояния без `turns` (нужны `@state_turns`/`@states_turn`), экипировка только через `respond_to?(:equips)` — в XP метода `equips` нет, нужны `weapon_id`/`armor1..4_id` (R2/R4; `mp` XP = 0, `sp` не отдаётся).
  3. `rbEquipSet` (`2307-2308`, `2337`): требует `respond_to?(:change_equip)` и вызывает `change_equip(slot, item)`; в XP нет `change_equip` (есть `equip(slot, id)`) → XP-ветка вернёт «не поддерживается». Для VX/VX Ace ок (item-объект/`nil`), но `_eid=0` → `change_equip(slot, nil)` в VX стоит проверить вживую (внутри `gain_item(last_item,1)`/`lose_item(nil,1)`).
  4. `rbActorRecover` (`2402-2403`): требует `recover_all`; для XP без него вернёт unsupported — добавить фолбэк `hp=maxhp`, `sp=maxsp`, чистка состояний.
  5. `rbSkillLearn`/`rbSkillForget` фолбэк (`2040-2050`, `2113-2124`): при отсутствии `learn_skill`/`forget_skill` мутируют массив, возвращённый `skills`; в VX/VX Ace `skills` — новый массив (`collect`), поэтому `<<`/`delete` не меняет `@skills` (нужен `instance_variable_get(:@skills)`); основной путь через `learn_skill` работает.
  6. `rbStateAdd` (`2209-2215`): turns пишутся только в `@state_turns`; XP использует `@states_turn`; в XP/VX также нет `state?` — проверка `@states.include?` уже есть (`2201-2207`), надо только turns-ivar.
  7. `rbInspectMap` (`2893-2902`): ручной разбор условий не содержит `item_valid/item_id` и `actor_valid/actor_id` (есть в VX/VX Ace — ТЗ требует; в XP их нет); графика (`2903-2908`) не содержит XP-полей `character_hue/opacity/blend_type`; страница не отдаёт `move_speed/move_frequency/walk_anime/step_anime/direction_fix/through/always_on_top/move_route`; у команд нет лимита на число (только `_js` ограничивает вложенность/элементы); для отображения `always_on_top` (XP) и `priority_type` (VX/Ace) поля `priority_type` уже есть (`2911`), но в XP его нет — вернётся nil, нужно `always_on_top`.
  8. `rbInspectCatalog` (`2708-2714`): иконка только `icon_index`; в XP `icon_name` → iconIndex nil; нет списков `common_events`, `switch`, `variable` (контракт list типов включает `common_event`, `switch`, `variable`; событий нет в catalog, только в `map`/`mapLive`); карты в catalog читаются через `load_data('Data/MapInfos.*')` (`2738`), а не `$data_mapinfos` — при нестандартном имени файла карты пропадут, стоит fallback на `$data_mapinfos`.
  9. `rbInspectMap`/`mapLive` — только чтение, id валидируется; `_load`/`load_data` в `rescue Exception` — хорошо; но `_js` для строк не делает UTF-8-замену (в отличие от моего §2.3) — риск RH3 остаётся для инспекции текстов.

---

## 5. Синхронные блокирующие вызовы (ТЗ §13) и предложения для 0.87

### 5.1. Инвентарь (file:line, таймауты, где исполняется)

#### RGSS (`hooks/rgss/ot_hook.rb`)

| Вызов | file:line | Таймаут / ожидание | Где исполняется | Комментарий |
|---|---|---|---|---|
| `translate` (`Net::HTTP POST /api/game/translate`) | `69-97` (`76-77`, `82`) | `open_timeout=10`, `read_timeout=20` (до 30 с/строка) | **Главный поток** через `tr` (`531-544`, `540`) в патчах `Game_Message#add` (`626-629`), `Window_Message#start|start_message|refresh` (`657-679`), `input_choice` (`684-694`), `Window_ChoiceList#start/refresh` (`704-718`), `Window_Command#add_command|refresh|draw_item` (`728-759`), `Window_ShopCommand`/`Window_PartyCommand` (`748-760`), `Window_Help#set_text` (`769-772`); массивы — последовательно | Каждая новая строка/пункт меню/команда блокирует игру; кэш-хит не блокирует, но `overlay_push` создаёт поток на каждый вызов |
| `overlay_toggle` (`Net::HTTP POST`) | `102-112` (`106-107`) | `open=3`, `read=5` | Главный поток: `mapper_run` (`168-169`) ← `Input.trigger?` (`448`) | Нажатие привязанной клавиши блокирует игру |
| `copy_last` (`IO.popen('clip','wb')`) | `114-125` (`118`) | без таймаута | Главный поток: `mapper_run` (`166-167`) ← `Input.trigger?` (`448`) | `clip.exe`/пайп может зависнуть |
| `mapper_load` (`Net::HTTP GET /api/mapper`) | `139-155` (`144-145`) | `open=5`, `read=10` | Главный/загрузка preload: `OpenTranslatorBridge::MAPPER_TABLE.replace(...)` (`499`) | `launch.js:634` всегда ставит `OT_MAPPER=1` → выполняется при каждом запуске |
| `hello` (`Net::HTTP POST /api/hook/hello`) | `176-194` (`180-181`) | `open=5`, `read=10` | Главный/загрузка: `480`; повтор в `finish` (`801`) | До 15 с на старте при недоступном мосте |
| `finish` — probe `translate('こんにちは')` | `795-809` (`803`) | до 30 с (10/20) | Главный при первом `patch!` (`842`), иначе фоновый поток `857-869` | Блокирует загрузку игры |
| `ensure_bridge` — `ping_bridge` + spawn + ожидание | `1095-1106` (`1099-1100`), `1111-1136` (`1131-1134`), `1140` | `ping`: 2/2; `40.times { sleep 0.5; ping }` — номинал 20 с + до 2 с на ping (худший случай ~100 с) | Главный/загрузка preload (если `OT_BRIDGE` пуст, прямой запуск) | Заявленный предел 20 с не учитывает время ping |
| `overlay_push` | `203-221` (`206`, `210-211`) | `open=2`, `read=3`; `Thread.new` на каждый вызов | Главный создаёт поток; сам запрос в новом потоке | Не блокирует, но неограниченное число потоков (в т.ч. кэш-хиты из `translate:94`) |
| `bridge_request` (`GET/POST /api/game/commands*`) | `970-996` (`974-975`), `1036-1056`, `1063-1075` | `open=2`, `read=2` | Фоновый поток eval-моста, цикл 1.5 с (`1073`) | Не главный поток, но исполняет `eval` в фоне |
| `OpenTranslatorLiveFont.poll_once` (`GET /api/game/font`) | `359-380` (`363-364`), `382-393` | `open=2`, `read=3`; sleep 0.4 с | Фоновый поток | 2,5 запроса/с постоянно |
| Чтение `OT_CHEAT_FILE` + `eval` | `904-935` (`908`, `925`), `940-948` | I/O без таймаута; sleep 2 с | Фоновый поток | `SyntaxError` не ловится (RH1) |

#### Ren'Py (`hooks/renpy/ot_hook.rpy`)

| Вызов | file:line | Таймаут | Где исполняется | Комментарий |
|---|---|---|---|---|
| `_ot_bridge_ping` (`urlopen GET /api/hook/ping`) | `110-115` (`112`) | 2 с | Главный init (`_ot_ensure_bridge`) | |
| `_ot_ensure_bridge` | `117-165` (`160-165`), `167-171` | цикл до 20 с (`time.time()-t0 < 20`), внутри ping до 2 с + sleep 0.4 | Главный init -100 (если `OT_BRIDGE` пуст) | До ~20–24 с блокировки старта |
| `ot_overlay_push` (`urlopen POST /api/overlay/push`) | `182-196` (`194`) | 2 с | **Главный interaction**: `_ot_say` (`865`), `mapper_run` (`754`) | Каждая реплика может ждать до 2 с; нет потока/очереди |
| `ot_bridge_call` | `317-343` (`328`) | default 3 с | Фоновые потоки vars/font (см. ниже) | |
| `ot_vars_poll` (GET `/api/renpy/commands`, POST result) | `443-467` (`445`, `463`) | 3 с + 3 с | Фоновый daemon-поток `ot_vars_thread` (`503-522`, запуск `958-961`) | Исполняет mutating `eval` из фона (P4) |
| `ot_vars_push_snapshot` (POST snapshot) | `492-501` (`495-499`) | 4 с | Тот же фоновый поток | |
| `ot_font_poll_once` (GET `/api/game/font`) | `569-591` (`570`) | 2 с | Фоновый поток `ot_font_thread` (`612-622`) | Применение scale — в `periodic_callbacks` (главный) `593-629` |
| `ot_translate` (`urlopen POST /api/game/translate`) | `631-661` (`646`) | **10 с** | **Главный interaction**: `_ot_say` (`859`), `_ot_input` (`919/923`), `_ot_display_menu` → `ot_translate_menu_items` (`680`, `891/894`), `ot_selftest` probe (`817`) | Меню — последовательно по пунктам (663-687) |
| `ot_mapper_load` (GET `/api/mapper`) | `701-720` (`710`) | 5 с | Главный init: `772` | Всегда при `OT_MAPPER=1` (`launch.js:634`) |
| `ot_selftest` — hello + probe | `774-836` (`805` hello 5 с; `817` probe → `ot_translate` 10 с) | 5 + 10 с | Главный init: `970` | До 15 с блокировки старта |
| `ot_mapper_run`: `translate-retry` (`ot_bridge_call` 10 с), `overlay-toggle` (3 с), `copy-line` (`Popen` без таймаута `722-735`) | `737-770` (`750`, `766`), `722-735` | 10 / 3 / нет | Главный (screen `ot_mapper_keys`, `980-984`) | Нажатия клавиш |
| `ot_apply_cheats(force=True)` в первом `say` | `848-853`, `238-288` (`249-250`) | I/O без таймаута | Главный interaction | Чтение файла + `exec` |
| Py2-обёртка `urlopen` | `56-71` (`66`, `70`) | задаёт/сбрасывает **глобальный** `socket.setdefaulttimeout` | Любой поток | Гонка глобального таймаута (P8) |

#### NW.js (`hooks/nw/ot_hook.js`)

| Вызов | file:line | Таймаут | Где исполняется | Комментарий |
|---|---|---|---|---|
| `pingOnce` — `execFileSync(node, ['-e', PING…])` | `62-67` (`64`), `68` | 4000 мс на процесс | **Синхронно при загрузке скрипта** (IIFE `40-83`) | Прямой запуск: блокирует рендерер/старт страницы |
| Цикл ожидания моста: `pingOnce()` + `execFileSync(node, ['-e','setTimeout…'])` | `78-82` (`81`) | до 20 с по `Date.now()`, каждый ping до 4 с + sleep-процесс до 2 с | **Синхронно при загрузке скрипта** | До ~20–24 с + spawn node на итерацию |
| `tr` (`fetch POST /api/game/translate`) | `296-317` (`300-304`) | **нет таймаута** | Асинхронно (promise) | Не блокирует UI; зависший fetch оставляет `pending` навсегда |
| `nwFontTick` (`fetch GET /api/game/font`) | `268-276` (`270`), `429` | **нет таймаута**; setInterval 2 с | Асинхронно | Наложение запросов |
| `hello` (`fetch POST /api/hook/hello`) | `412-442` (`415-419`) | нет таймаута; нет `.catch` | Асинхронно | Unhandled rejection |
| `XMLHttpRequest` | — | **в хуке отсутствует** | — | Синхронных XHR в NW-хуке нет; единственная синхронная блокировка — `execFileSync` автозапуска |

#### Сервер (для контекста)

- `waitEvalResult(id, 5000)` (`server/index.js:532-547`), `/api/cheat/state` и `/api/cheat/act` ждут до 5 с; хук RGSS/Ren'Py опрашивает очередь раз в 1.5 с (`ot_hook.rb:1073`, `ot_hook.rpy:520`). Если хук занят синхронным переводом/боем, команда может прийти после таймаута, но уже исполниться.
- Движок перевода может отвечать дольше таймаута хука (см. `docs/audit/translation.md` §4: OpenAI до 60 с); хук возвращает оригинал, сервер продолжает перевод и кэширует — повторная реплика получит перевод, но первая блокировалась до таймаута хука.

### 5.2. Что можно исправить в 0.87 без ломки совместимости

Протокол `/api/game/*`, `/api/renpy/*`, `/api/cheat/*` и формат JSON не меняются; старые хуки/сервер 0.86 остаются совместимыми. Предложения по приоритету:

**RGSS (наибольший эффект, минимальный риск):**
1. **Убрать сеть с главного потока при загрузке:** `hello` (`480`), `mapper_load` (`499`), `finish` probe (`803`) выполнять в фоновом потоке (hello уже есть немедленный; `MAPPER_TABLE` заполнится позже — `Input.trigger?` это переживёт); `ensure_bridge` (`1140`) запускать в фоне (не блокировать preload); сократить/учесть время ping в `ensure_bridge` (сейчас комментарий «20 с» не соответствует циклу).
2. **Очередь для `overlay_push`:** один фоновый воркер (`Queue` + `Thread`), размер очереди ограничить (например, 8, старые вытеснять); не создавать `Thread.new` на каждую строку (`206`). `overlay_toggle`/`copy_last` из `Input.trigger?` — в тот же воркер (для `copy_last` захватить строку и писать в буфер; для `clip` добавить таймаут через `IO.select`/`Process.spawn`).
3. **Dedupe и бюджет `translate`:** добавить `@inflight` (Hash текст→ConditionVariable) — при одновременном одинаковом запросе ждать один HTTP-вызов, а не слать несколько; таймауты оставить управляемыми (env `OT_TRANSLATE_OPEN_TIMEOUT`/`OT_TRANSLATE_READ_TIMEOUT`, дефолты можно снизить до 3/8 с); для массивов не переводить строки, которые уже в кэше (сейчас `tr` проверяет кэш в `translate`, но всё равно последовательно).
4. **Опциональная асинхронная предзагрузка** (env `OT_ASYNC_TRANSLATE=1`, по умолчанию выкл. в 0.87): на промахе кэша ставить текст в очередь воркера и возвращать оригинал (перевод появится со следующего показа); это не меняет формат API и поведение по умолчанию. Полный переход на async-диалоги — 0.88.
5. **Исправить `rescue` в читах:** `rescue Exception` вокруг `eval(cmd)`/в потоке (`923-930`, `940-948`), чтобы `SyntaxError` не убивал поток.
6. **Безопасный JSON/UTF-8:** в `json_safe` (`1004-1014`) и `bridge_request` (`980`) принудительно приводить строки к UTF-8 с заменой (`encode('UTF-8', invalid: :replace, undef: :replace)`) либо ловить `JSON::GeneratorError` и отправлять `{ok:false,error}` — результат не будет молча теряться (важно для текстов `inspectCode`).
7. **Инспектор:** `inspectCode` только чтение, лимиты, без мутаций; `lock.scan`/eval-потоки — не смешивать с инспекцией; для `activate` использовать существующие/новые act (они идут через тот же eval-мост, что и сейчас).
8. **Фон-шрифт:** `OpenTranslatorLiveFont` — увеличить интервал 0.4→1.0–1.5 с и/или backoff при ошибках (снизит 2,5 запроса/с), не меняя поведение применения.

**Ren'Py:**
1. **Старт:** `ot_selftest` (`970`) и `_ot_ensure_bridge` (`167-171`) — в daemon-поток (или не блокировать init дольше короткого ping); `ot_mapper_load` (`772`) — либо короткий ping/таймаут 1–2 с, либо фон с заполнением таблицы (keymap можно перечитать в periodic callback); суммарно убрать 15–25 с блокировки старта.
2. **Оверлей:** `ot_overlay_push` (`182-196`) — в фоновый воркер/очередь (как RGSS); в `_ot_say` только положить текст.
3. **Vars — в главный поток:** фоновый `ot_vars_thread` только забирает команды/шлёт результаты; исполнение `ot_vars_exec` и сборку снимка перенести в `renpy.config.periodic_callbacks` (главный interaction-поток, как уже сделано для `ot_font_live_tick`); это устраняет P4 без изменения протокола.
4. **Идемпотентность redelivery:** в хуке помнить `id` уже исполненных команд (dict с TTL ≥ 60 с) и при повторе не исполнять `inc/dec` снова, а переслать сохранённый результат (P2).
5. **Py2 timeout:** обернуть вызовы `urlopen` с `socket.setdefaulttimeout` общим `threading.Lock` (или использовать per-connection opener/`urlopen(req, timeout=...)`, если сборка Python 2.7 поддерживает — проверить); убрать гонку P8.
6. **Таймаут перевода:** вынести `10` в конфигурируемую константу (env/`OT_TRANSLATE_TIMEOUT`, дефолт можно 5–10 с); для пунктов меню переводить с меньшим бюджетом/через фоновую предзагрузку (полный async — 0.88).
7. **Ключ RenpyVars:** нормализовать ключ игры в `RenpyVars._game` (как `normExe`: trim+lower+`\`) и в маршрутах `renpy/vars*` — без изменения формата API.
8. **Снимок:** отдавать в `snapshotFor` `total`/`truncated` (или хотя бы `varsTotal`), чтобы UI/инспектор видели обрезку 200; в `capabilities.notes` явно «≤200 простых переменных, значения repr ≤199».
9. **Кэш:** ограничить размер `_ot_cache` (например, 5000 строк, FIFO/LRU), чтобы длинные игры не росли бесконечно.

**NW.js:**
1. **Автозапуск без `execFileSync`:** заменить синхронный `pingOnce`/цикл (`64`, `78-82`) на асинхронный `fetch(BRIDGE + '/api/hook/ping')` с `AbortController`/таймаутом (CORS для `/api/hook/ping` открыт, `BRIDGE_OPEN_PATHS:335`), а spawn сервера — на `child_process.spawn` + опрос `setTimeout`; страница не должна замирать при загрузке.
2. **Таймауты `fetch`:** `AbortController` на 5–8 с в `tr` (`300-304`) и `nwFontTick` (`270`); при таймауте удалять `pending[text]`, чтобы строка могла повториться; добавить `.catch` на hello (`415-419`).
3. **Инспектор/читы:** не добавлять (NW.js — явный `unsupported`), но выровнять детект: либо `cheatEngineOf` считает `nw` и при `index.html` без `package.json`, либо `installNwHook` не ставит хук без признаков NW; в `capabilities.notes` — «инспектор сущностей не поддерживается».

**Сервер/интеграция (для главного агента):**
- `cheatEngineOf`: проверять RGSS до `package.json`; Ren'Py — `*.rpy` **или** `*.rpyc`/`renpy/`; `nw` — согласовать с `installNwHook` (например, `index.html` + отсутствие MV/MZ/Ren'Py маркеров, `package.json` как уточнение); нормализовать/trim путь.
- `snapshotFor` для инспектора: для `renpy` возвращать `{ok:true, engine:'renpy', snapshot: renpyVars.snapshotFor(exe)}` (или отдельный dep `renpyVars`), иначе адаптер Ren'Py не получит `ctx.snap` (I5).
- `cheatArgError`: добавить валидацию новых act (§4.2); `cheathist.sanitizeArgs` — новые поля.
- `waitEvalResult`: для инспекторских вызовов можно увеличить бюджет (например, 8000 мс) или уменьшить интервал опроса RGSS/Ren'Py (1.5→0.8 с) — но это меняет частоту запросов; безопаснее увеличить wait для `inspectCode` на стороне адаптера.

### 5.3. Что требует изменения протокола/0.88

- Полностью неблокирующий перевод диалогов/меню RGSS/Ren'Py (асинхронная очередь + обновление уже показанного окна/`restart_interaction`) — отдельный шов, в 0.87 только опциональный prefetch.
- Батч-эндпоинт перевода для хуков (сейчас `/api/game/translate` принимает одну строку; внутренний `translateBatchForGame` есть в `server/index.js:1131`, но наружу хукам не отдан) — сократит меню с N×10 с до одного запроса; потребует версии протокола/нового пути.
- Полноценный «main-thread dispatch» для мутаций из eval-моста RGSS (сейчас фоновый Ruby-поток) — без встраивания в игровой цикл можно лишь сериализовать между потоками хука; для 0.87 достаточно mutex вокруг eval/cheats и документирования.
- Инспектор для Ren'Py сверх простых переменных (списки/словари/объекты, чтение экранов) и NW.js — вне 0.87, только явные ограничения.

---

## 6. Итоговое резюме

1. **RGSS (XP/VX/VX Ace под mkxp-z)** даёт реальный доступ ко всем данным: `$data_*` (акторы, навыки, состояния, предметы, оружие/броня, классы, общие события, карты), `$game_*` (живые акторы, партия, карта, события, переключатели/переменные), страницы событий через `RPG::Event#pages` и команды `RPG::EventCommand`.
2. **Текущий снимок `cheatrgss.js` неполон для инспектора:** в XP/VX пустые `params` (нет `param(i)`), нулевые `mhp/mmp` (XP — `maxhp/maxsp`, VX — `maxhp/maxmp`), в XP `skills` — ID вместо имён; нет `equips`, `next_level_exp`, ID состояний/навыков; `map.event` читает только `switch1_valid` и не отдаёт графику/move/приоритет/полные условия/команды; события только текущей карты.
3. **Конкретные Ruby-пути:** `$game_actors[id]` + `param`/`base_*`, `skills` (XP — `$data_skills[id]`), `states` (+ `@state_turns`/`@states_turn`), `equips`/`weapon_id..armor4_id`, `next_level_exp` (Ace) или `@exp_list[level+1]` (XP/VX), `equip`/`change_equip_by_id`; страницы — `pg.condition.*` (switch1/2, variable `>=`, self_switch, item, actor), `pg.graphic`, `pg.list`; другие карты — `load_data("Data/Map%03d.{rvdata2|rvdata|rxdata}")` с валидацией id.
4. **Новые act по контракту §11:** `skill.learn`, `skill.forget`, `state.add`, `state.remove`, `equip.set`, `actor.recover`; `inspectCode(kind, args)` — `list`/`entity`/`caps` с дампером `RPG::*`, лимитами, только чтение, UTF-8-санитизацией; валидация в `cheatArgError` и история (`sanitizeArgs`). После среза W-RGSS уже добавил act и `inspectCode` (виды `actor`/`catalog`/`map`/`mapLive`, §4.5) — остались XP/VX-фолбэки и поля условий `item`/`actor`.
5. **Найденные баги:** R1–R15 (`cheatrgss.js`), RH1–RH3 (хук: `SyntaxError` убивает поток читов, гонки eval, потеря JSON при невалидном UTF-8), RH4–RH9 (синхронные вызовы на главном потоке/загрузке, `ensure_bridge` считает неверно, поток на каждую строку), P2 (Ren'Py redelivery `inc/dec`), P4 (Ren'Py store в фоновом потоке), P5–P8, N1–N2 (NW autostart `execFileSync`, fetch без таймаута), I1–I5 (детект движка, `liveSnapshotFor` не поддерживает Ren'Py, порядок `package.json` vs RGSS).
6. **Ren'Py:** инспектор — только простые переменные store (≤200, repr ≤199, без коллекций/объектов); снимок для инспектора — из `renpyVars.snapshotFor`, не из `liveSnapshotFor`; старт блокируется до ~15–25 с (`ot_selftest`, `_ot_ensure_bridge`, `ot_mapper_load`), `ot_translate` — 10 с в interaction-потоке, меню — последовательно; `ot_overlay_push` — 2 с в `_ot_say`.
7. **NW.js:** инспектор не поддерживается (только DOM-перевод/шрифт); синхронных XHR нет, но `execFileSync`-автозапуск блокирует загрузку страницы до ~20 с, `fetch` перевода/шрифта без таймаута.
8. **0.87 без ломки совместимости:** убрать сеть с главного потока на старте (RGSS/Ren'Py), очередь для overlay, dedupe/конфиг таймаутов перевода, `rescue Exception` в читах, UTF-8-санитизация JSON, Ren'Py vars в главный поток + идемпотентность redelivery, Py2 lock таймаута, NW-автозапуск async; полный async-диалог/батч-перевод и новые сущности Ren'Py — 0.88.
