'use strict';
// ============================================================
// OpenTranslator 0.87 — модель сущности инспектора.
//
// makeEntity (§3 контракта), дочерние сводки (childSummary), очистка
// недоступных/пустых полей (не выдумываем данные), маркеры источника
// (static/live/calculated), расшифровка эффектов/особенностей движка, а
// также общие сборщики карточек персонажа и события для адаптеров MV/MZ
// и RGSS (слияние статики, снимка и ленивой инспекции inspectCode).
// ============================================================
const conditionsLib = require('./conditions');
const previewLib = require('./preview');

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function posInt(v) {
  const n = Number(v);
  return (Number.isInteger(n) && n > 0) ? n : 0;
}
function intOr(v, d) {
  const n = Number(v);
  return Number.isInteger(n) ? n : d;
}
function str(v) {
  return (v === null || v === undefined) ? '' : String(v);
}

// Рекурсивно удалить undefined-поля (недоступные данные не выдумываем,
// но и не тащим «мусорные» ключи). null остаётся, если так задан контрактом.
function pruneEmpty(v) {
  if (Array.isArray(v)) return v.map(pruneEmpty);
  if (isPlainObject(v)) {
    const out = {};
    for (const k of Object.keys(v)) {
      if (v[k] === undefined) continue;
      out[k] = pruneEmpty(v[k]);
    }
    return out;
  }
  return v;
}

// Маркеры источника данных сущности: {static:'game'|'', live:'game'|'calculated'|'', calculated}.
function sourceMarkers(src) {
  const s = (src && typeof src === 'object') ? src : {};
  const st = (s.static === 'game') ? 'game' : '';
  let live = '';
  if (s.live === 'game' || s.live === 'calculated') live = s.live;
  else if (s.live === true) live = 'game';
  return { static: st, live: live, calculated: !!s.calculated };
}

function iconOf(index) {
  const n = Number(index);
  return (Number.isInteger(n) && n > 0) ? { set: 'IconSet', index: n } : null;
}

// Имя с локализацией: name = localizedName || originalName.
function locName(ctx, originalName, fallback, description) {
  const original = (originalName !== undefined && originalName !== null && String(originalName) !== '')
    ? String(originalName)
    : String(fallback === undefined ? '' : fallback);
  let localizedName = null;
  if (ctx && typeof ctx.label === 'function' && original) {
    try {
      const l = ctx.label(original);
      if (l !== null && l !== undefined && String(l) !== '') localizedName = String(l);
    } catch (e) { /* нет перевода */ }
  }
  const out = {
    name: localizedName || original,
    originalName: original,
    localizedName: localizedName
  };
  if (description !== undefined) out.description = str(description);
  return out;
}

// Обязательные поля сущности §3.
function makeEntity(init) {
  const e = (init && typeof init === 'object') ? init : {};
  const originalName = (e.originalName !== undefined && e.originalName !== null)
    ? String(e.originalName)
    : str(e.name);
  const localizedName = (e.localizedName !== undefined && e.localizedName !== null && String(e.localizedName) !== '')
    ? String(e.localizedName)
    : null;
  const conditions = Array.isArray(e.conditions) ? e.conditions : [];
  const unlock = Array.isArray(e.unlockRequirements) ? e.unlockRequirements : [];
  const out = {
    id: Number.isInteger(Number(e.id)) ? Number(e.id) : 0,
    type: String(e.type || ''),
    engine: String(e.engine || ''),
    name: localizedName || originalName,
    originalName: originalName,
    localizedName: localizedName,
    description: str(e.description),
    icon: e.icon === undefined ? null : e.icon,
    image: e.image === undefined ? null : e.image,
    parameters: Array.isArray(e.parameters) ? e.parameters : [],
    children: isPlainObject(e.children) ? e.children : {},
    conditions: conditions,
    unlockRequirements: unlock,
    currentState: isPlainObject(e.currentState) ? e.currentState : {},
    availableActions: Array.isArray(e.availableActions) ? e.availableActions : [],
    source: sourceMarkers(e.source),
    supported: e.supported !== false,
    warnings: Array.isArray(e.warnings) ? e.warnings.map(String) : []
  };
  return pruneEmpty(out);
}

// Дочерняя сводка §3: {id, type, name, originalName, localizedName, icon,
// subtitle, supported, ...доп.поля}. Лишние поля (mpCost/learned/…)
// сохраняются — они нужны карточкам персонажа/навыка.
function childSummary(type, id, fields) {
  const f = (fields && typeof fields === 'object') ? fields : {};
  const originalName = str(f.originalName !== undefined ? f.originalName : f.name);
  const localizedName = (f.localizedName !== undefined && f.localizedName !== null && String(f.localizedName) !== '')
    ? String(f.localizedName) : null;
  const out = Object.assign({}, f, {
    id: Number.isInteger(Number(id)) ? Number(id) : 0,
    type: String(type || f.type || ''),
    name: localizedName || originalName,
    originalName: originalName,
    localizedName: localizedName,
    icon: f.icon === undefined ? null : f.icon,
    subtitle: str(f.subtitle),
    supported: f.supported !== false
  });
  return pruneEmpty(out);
}

// Параметр сущности (§3 model: parameters: [{key,label,group,value,base?,...}]).
function param(key, label, value, group, extra) {
  const p = {
    key: String(key),
    label: String(label || key),
    group: String(group || 'basic'),
    value: value === undefined ? null : value,
    source: 'game'
  };
  if (extra && typeof extra === 'object') {
    for (const k of ['base', 'plus', 'buffRate', 'final', 'source']) {
      if (extra[k] !== undefined && extra[k] !== null) p[k] = extra[k];
    }
  }
  return p;
}

// ============================================================
// Расшифровка эффектов навыков/предметов и особенностей (traits).
// ============================================================
const EFFECT_TEXTS = {
  11: 'Восстановление HP', 12: 'Восстановление MP', 13: 'Прирост TP',
  21: 'Наложить состояние', 22: 'Снять состояние',
  31: 'Усилить параметр', 32: 'Ослабить параметр',
  33: 'Снять усиление', 34: 'Снять ослабление',
  41: 'Особый эффект', 42: 'Рост параметра',
  43: 'Обучить навыку', 44: 'Вызвать общее событие'
};
function effectText(code, dataId) {
  const c = Number(code);
  const base = EFFECT_TEXTS[c] || ('эффект #' + code);
  if ([21, 22, 43, 44].indexOf(c) >= 0) return base + ' #' + str(dataId);
  if ([31, 32, 33, 34, 42].indexOf(c) >= 0) return base + ': параметр #' + str(dataId);
  return base;
}

const TRAIT_TEXTS = {
  11: 'Скорость элемента', 12: 'Скорость ослабления', 13: 'Скорость состояния',
  14: 'Иммунитет к состоянию', 21: 'Способность отряда', 22: 'Запрет экипировки',
  31: 'Атака: элемент', 32: 'Атака: наложение состояния', 33: 'Атака: скорость',
  34: 'Атака: число ударов', 41: 'Добавить тип навыков', 42: 'Запретить тип навыков',
  43: 'Добавить навык', 44: 'Запретить навык', 51: 'Экипировка: оружие',
  52: 'Экипировка: броня', 53: 'Заблокировать слот', 54: 'Запрет экипировки',
  55: 'Тип слота', 61: 'Число действий +%', 62: 'Особый флаг',
  63: 'Эффект краха', 64: 'Способность партии'
};
function traitText(code, dataId, value) {
  const c = Number(code);
  const base = TRAIT_TEXTS[c] || ('особенность #' + code);
  if ([11, 12, 13, 14, 31, 32, 51, 52].indexOf(c) >= 0) return base + ' #' + str(dataId);
  if ([43, 44].indexOf(c) >= 0) return base + ' #' + str(dataId);
  if (value !== undefined && value !== null && value !== 0) return base + ' (' + str(value) + ')';
  return base;
}

function stypeNameOf(terms, stypeId) {
  const id = Number(stypeId);
  if (!isFinite(id) || id <= 0) return '';
  const arr = terms && Array.isArray(terms.skillTypes) ? terms.skillTypes : null;
  if (arr && arr[id]) return String(arr[id]);
  return '';
}
function skillSubtitle(mpCost, tpCost, stypeName) {
  const parts = [];
  if (mpCost !== undefined && mpCost !== null && Number(mpCost) !== 0) parts.push('MP ' + mpCost);
  if (tpCost !== undefined && tpCost !== null && Number(tpCost) !== 0) parts.push('TP ' + tpCost);
  if (stypeName) parts.push(stypeName);
  return parts.join(' · ');
}

// ============================================================
// Карточка персонажа (MV/MZ и RGSS): слияние статики, снимка и
// результата inspectCode('actor'). Отсутствующие данные не выдумываются.
// ============================================================
function buildActorEntity(o) {
  const opt = (o && typeof o === 'object') ? o : {};
  const ctx = opt.ctx || {};
  const id = posInt(opt.id);
  const engine = String(opt.engine || ctx.engine || '');
  const actorData = isPlainObject(opt.actorData) ? opt.actorData : null;
  const snapActor = isPlainObject(opt.snapActor) ? opt.snapActor : null;
  const inspect = isPlainObject(opt.inspect) ? opt.inspect : null;
  const terms = isPlainObject(opt.terms) ? opt.terms : null;
  const skillsById = typeof opt.skillsById === 'function' ? opt.skillsById : () => null;
  const statesById = typeof opt.statesById === 'function' ? opt.statesById : () => null;
  const weaponsById = typeof opt.weaponsById === 'function' ? opt.weaponsById : () => null;
  const armorsById = typeof opt.armorsById === 'function' ? opt.armorsById : () => null;
  const skillsList = Array.isArray(opt.skillsList) ? opt.skillsList : null;
  const classLearnings = Array.isArray(opt.classLearnings) ? opt.classLearnings : [];
  const warnings = Array.isArray(opt.warnings) ? opt.warnings.slice() : [];

  const ins = (inspect && inspect.ok !== false) ? inspect : null;
  if (inspect && inspect.ok === false && inspect.error) {
    warnings.push('инспекция персонажа: ' + String(inspect.error));
  }
  if (ins && ins.live === false) {
    warnings.push(String(ins.warning || 'персонаж не создан в игре — живые данные недоступны'));
  }
  if (!ins) {
    warnings.push('детали персонажа (составляющие параметров, экипировка, навыки) недоступны: нет ответа inspectCode — показаны статика и снимок');
  }
  const pick = (...vs) => {
    for (const v of vs) if (v !== undefined && v !== null) return v;
    return undefined;
  };
  const numOrU = (v) => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    return isFinite(n) ? n : undefined;
  };

  // --- имя/описание/графика ---------------------------------------------
  const nameRaw = pick(ins && ins.name, snapActor && snapActor.name, actorData && actorData.name);
  const descRaw = pick(
    actorData && (actorData.profile !== undefined ? actorData.profile : actorData.description),
    snapActor && snapActor.desc, ins && ins.profile
  );
  const nm = locName(ctx, nameRaw, 'Персонаж #' + id, descRaw !== undefined ? descRaw : '');
  const classId = posInt(pick(ins && ins.classId, snapActor && snapActor.classId, actorData && actorData.classId));
  const className = str(pick(ins && ins.className, snapActor && snapActor.className, opt.className, ''));

  let icon = null;
  let image = null;
  if (actorData) {
    const chName = str(pick(actorData.characterName, actorData.character_name));
    const chIdx = numOrU(pick(actorData.characterIndex, actorData.character_index));
    if (chName) icon = { characterName: chName, characterIndex: chIdx === undefined ? 0 : chIdx, direction: 2, pattern: 1 };
    const faceName = str(pick(actorData.faceName, actorData.face_name));
    const faceIdx = numOrU(pick(actorData.faceIndex, actorData.face_index));
    const battlerName = str(pick(actorData.battlerName, actorData.battler_name));
    if (chName || faceName || battlerName) {
      image = {};
      if (faceName) { image.faceName = faceName; image.faceIndex = faceIdx === undefined ? 0 : faceIdx; }
      if (chName) { image.characterName = chName; image.characterIndex = chIdx === undefined ? 0 : chIdx; }
      if (battlerName) image.battlerName = battlerName;
    }
  }
  if (!icon && actorData && numOrU(actorData.iconIndex) !== undefined) icon = iconOf(actorData.iconIndex);

  // --- параметры (basic) -------------------------------------------------
  const parameters = [];
  const level = numOrU(pick(ins && ins.level, snapActor && snapActor.level));
  const exp = numOrU(pick(ins && ins.exp, snapActor && snapActor.exp));
  const nextExp = ins ? numOrU(ins.nextExp !== undefined ? ins.nextExp : ins.nextLevelExp) : undefined;
  const hp = numOrU(pick(ins && ins.hp, snapActor && snapActor.hp));
  const mhp = numOrU(pick(ins && ins.mhp, snapActor && snapActor.mhp));
  const mp = numOrU(pick(ins && ins.mp, snapActor && snapActor.mp));
  const mmp = numOrU(pick(ins && ins.mmp, snapActor && snapActor.mmp));
  const tp = numOrU(pick(ins && ins.tp, snapActor && snapActor.tp));
  const mtp = numOrU(pick(ins && ins.mtp, snapActor && snapActor.mtp));
  const inPartyRaw = pick(ins && ins.inParty, snapActor && snapActor.inParty);
  const inParty = (typeof inPartyRaw === 'boolean') ? inPartyRaw : undefined;

  if (level !== undefined) parameters.push(param('level', 'Уровень', level));
  if (exp !== undefined) parameters.push(param('exp', 'Опыт', exp));
  if (nextExp !== undefined) parameters.push(param('nextExp', 'Опыт до след. уровня', nextExp));
  if (hp !== undefined) parameters.push(param('hp', 'HP', hp));
  if (mhp !== undefined) parameters.push(param('mhp', 'Макс. HP', mhp));
  if (mp !== undefined) parameters.push(param('mp', 'MP', mp));
  if (mmp !== undefined) parameters.push(param('mmp', 'Макс. MP', mmp));
  if (tp !== undefined) parameters.push(param('tp', 'TP', tp));
  if (mtp !== undefined) parameters.push(param('mtp', 'Макс. TP', mtp));
  if (inParty !== undefined) parameters.push(param('inParty', 'В отряде', inParty));
  if (classId) parameters.push(param('classId', 'Класс', classId, 'basic', className ? { final: className } : null));
  if (className) parameters.push(param('className', 'Название класса', className));

  // --- параметры (group:'params', param0..param7) ------------------------
  const termParams = (terms && Array.isArray(terms.params)) ? terms.params : null;
  let pList = null;
  if (ins && Array.isArray(ins.params) && ins.params.length) pList = ins.params;
  else if (snapActor && Array.isArray(snapActor.params) && snapActor.params.some(x => x !== null && x !== undefined)) {
    pList = snapActor.params.map((v, i) => ({ i: i, value: v }));
  }
  if (pList) {
    const seen = new Set();
    for (const pe of pList) {
      if (!pe) continue;
      let idx = Number(pe.i !== undefined ? pe.i : (pe.id !== undefined ? pe.id : pe.index));
      if (!Number.isInteger(idx) || idx < 0 || idx > 7 || seen.has(idx)) continue;
      seen.add(idx);
      const label = (termParams && termParams[idx]) ? String(termParams[idx]) : ('PARAM' + idx);
      const val = numOrU(pe.value);
      const extra = {};
      const base = numOrU(pe.base);
      const plus = numOrU(pe.plus);
      const buffRate = numOrU(pe.buffRate !== undefined ? pe.buffRate : pe.buff_rate);
      if (base !== undefined) extra.base = base;
      if (plus !== undefined) extra.plus = plus;
      if (buffRate !== undefined) extra.buffRate = buffRate;
      if (val !== undefined) extra.final = val;
      const entry = param('param' + idx, label, val === undefined ? null : val, 'params', extra);
      parameters.push(entry);
    }
  }

  // --- навыки -------------------------------------------------------------
  const children = {};
  const insSkills = (ins && Array.isArray(ins.skills)) ? ins.skills : null;
  const snapSkills = (snapActor && Array.isArray(snapActor.skills)) ? snapActor.skills : null;
  const resolveSkillId = (ref) => {
    if (ref === null || ref === undefined) return 0;
    if (typeof ref === 'number' || typeof ref === 'string') {
      const n = Number(ref);
      if (Number.isInteger(n) && n > 0) return n;
      const name = String(ref);
      if (skillsList) {
        for (const s of skillsList) if (s && String(s.name) === name) return posInt(s.id);
      }
      return 0;
    }
    if (typeof ref === 'object') {
      const n = posInt(ref.id !== undefined ? ref.id : ref.skillId);
      if (n) return n;
      const name = String(ref.name || '');
      if (name && skillsList) {
        for (const s of skillsList) if (s && String(s.name) === name) return posInt(s.id);
      }
    }
    return 0;
  };
  let knownSkillIds = null;
  const skillsChildren = [];
  if (insSkills !== null) {
    knownSkillIds = new Set();
    for (const s of insSkills) {
      if (!s) continue;
      const sid = posInt(s.id !== undefined ? s.id : s.skillId);
      if (!sid) continue;
      knownSkillIds.add(sid);
      const st = skillsById(sid) || {};
      const nmS = locName(ctx, pick(s.name, st.name), 'Навык #' + sid);
      const mpCost = pick(s.mpCost, st.mpCost);
      const tpCost = pick(s.tpCost, st.tpCost);
      const stypeId = pick(s.stypeId, st.stypeId);
      const stypeName = pick(s.stypeName, stypeNameOf(terms, stypeId)) || '';
      const entry = childSummary('skill', sid, Object.assign({}, nmS, {
        icon: iconOf(pick(s.iconIndex, st.iconIndex)),
        subtitle: skillSubtitle(mpCost, tpCost, stypeName),
        description: str(st.description),
        mpCost: mpCost === undefined ? null : mpCost,
        tpCost: tpCost === undefined ? null : tpCost,
        stypeId: stypeId === undefined ? null : stypeId,
        stypeName: stypeName || null,
        learned: s.learned !== undefined ? !!s.learned : true,
        usable: (typeof s.usable === 'boolean') ? s.usable : undefined
      }));
      skillsChildren.push(entry);
    }
  } else if (snapSkills) {
    const unresolved = [];
    knownSkillIds = new Set();
    for (const ref of snapSkills) {
      const sid = resolveSkillId(ref);
      if (!sid) { if (String(ref || '') !== '') unresolved.push(String(ref)); continue; }
      if (knownSkillIds.has(sid)) continue;
      knownSkillIds.add(sid);
      const st = skillsById(sid) || {};
      const nmS = locName(ctx, st.name, 'Навык #' + sid);
      const stypeName = stypeNameOf(terms, st.stypeId);
      skillsChildren.push(childSummary('skill', sid, Object.assign({}, nmS, {
        icon: iconOf(st.iconIndex),
        subtitle: skillSubtitle(st.mpCost, st.tpCost, stypeName),
        description: str(st.description),
        mpCost: st.mpCost === undefined ? null : st.mpCost,
        tpCost: st.tpCost === undefined ? null : st.tpCost,
        stypeId: st.stypeId === undefined ? null : st.stypeId,
        stypeName: stypeName || null,
        learned: true,
        usable: undefined
      })));
    }
    if (unresolved.length) warnings.push('часть навыков персонажа не сопоставлена со статикой: ' + unresolved.slice(0, 10).join(', '));
  }
  if (skillsChildren.length || (insSkills && insSkills.length === 0)) children.skills = skillsChildren;

  // --- состояния ----------------------------------------------------------
  const insStates = (ins && Array.isArray(ins.states)) ? ins.states : null;
  const snapStates = (snapActor && Array.isArray(snapActor.states)) ? snapActor.states : null;
  const statesChildren = [];
  const stateIds = [];
  if (insStates !== null || snapStates) {
    const srcList = insStates !== null ? insStates : snapStates;
    for (const s of srcList) {
      if (!s) continue;
      const sid = posInt(s.id);
      if (!sid) continue;
      const st = statesById(sid) || {};
      const nmS = locName(ctx, pick(s.name, st.name), 'Состояние #' + sid);
      const turns = (s.turns !== undefined && s.turns !== null) ? numOrU(s.turns) : undefined;
      const active = s.active !== undefined ? !!s.active : true;
      const entry = childSummary('state', sid, Object.assign({}, nmS, {
        icon: iconOf(pick(s.iconIndex, st.iconIndex)),
        subtitle: turns !== undefined ? ('осталось ходов: ' + turns) : (active ? 'активно' : 'не активно'),
        active: active,
        turns: turns
      }));
      statesChildren.push(entry);
      stateIds.push(sid);
    }
    if (statesChildren.length || (insStates && insStates.length === 0)) children.states = statesChildren;
  }

  // --- экипировка (только из inspectCode — снимок её не содержит) --------
  if (ins && Array.isArray(ins.equips)) {
    const eqs = [];
    for (const e of ins.equips) {
      if (!e) continue;
      const slot = intOr(e.slot, 0);
      const equipId = posInt(e.equipId !== undefined ? e.equipId : (e.id !== undefined ? e.id : e.itemId));
      let kind = (e.kind === 'weapon' || e.kind === 'armor') ? e.kind : '';
      let itemData = null;
      if (equipId > 0 && !kind) {
        if (weaponsById(equipId)) { kind = 'weapon'; itemData = weaponsById(equipId); }
        else if (armorsById(equipId)) { kind = 'armor'; itemData = armorsById(equipId); }
      } else if (equipId > 0) {
        itemData = kind === 'weapon' ? weaponsById(equipId) : armorsById(equipId);
      }
      let slotName = str(pick(e.slotName, ''));
      if (!slotName && terms && Array.isArray(terms.equipTypes)) {
        // В System.json equipTypes 1-базовый (index 0 — пустой), а slot
        // в MV/MZ 0-базовый: без slotType берём slot+1 (обычный порядок).
        const st = (e.slotType !== undefined && e.slotType !== null) ? Number(e.slotType) : (slot + 1);
        if (terms.equipTypes[st]) slotName = String(terms.equipTypes[st]);
      }
      const itemName = str(pick(e.name, itemData && itemData.name, ''));
      const nmE = locName(ctx, itemName, equipId > 0 ? ('Экипировка #' + equipId) : '');
      eqs.push(childSummary(kind || 'equip', equipId, Object.assign({}, nmE, {
        slot: slot,
        slotName: slotName,
        kind: kind,
        equipId: equipId,
        icon: iconOf(pick(e.iconIndex, itemData && itemData.iconIndex)),
        subtitle: equipId > 0 ? (slotName || kind || '') : 'пусто',
        empty: equipId === 0
      })));
    }
    children.equips = eqs;
  }

  // --- изучаемые навыки и условия уровня (calculated) ---------------------
  const learnable = [];
  const levelSet = new Map(); // level -> [skillIds]
  const seenLearn = new Set();
  for (const l of classLearnings) {
    if (!l) continue;
    const lv = intOr(l.level, 0);
    const sid = posInt(l.skillId !== undefined ? l.skillId : l.id);
    if (lv <= 0 || !sid) continue;
    if (!levelSet.has(lv)) levelSet.set(lv, []);
    const arrL = levelSet.get(lv);
    if (arrL.indexOf(sid) < 0) arrL.push(sid);
    const key = lv + ':' + sid;
    if (seenLearn.has(key)) continue;
    seenLearn.add(key);
    const st = skillsById(sid) || {};
    const nmL = locName(ctx, pick(l.name, st.name), 'Навык #' + sid);
    const stypeName = stypeNameOf(terms, st.stypeId);
    const skill = childSummary('skill', sid, Object.assign({}, nmL, {
      icon: iconOf(st.iconIndex),
      subtitle: skillSubtitle(st.mpCost, st.tpCost, stypeName),
      description: str(st.description),
      mpCost: st.mpCost === undefined ? null : st.mpCost,
      tpCost: st.tpCost === undefined ? null : st.tpCost,
      stypeId: st.stypeId === undefined ? null : st.stypeId,
      stypeName: stypeName || null
    }));
    let learned = null;
    if (knownSkillIds) learned = knownSkillIds.has(sid);
    learnable.push({ id: sid, skillId: sid, level: lv, learned: learned, skill: skill, note: str(l.note) });
  }
  if (learnable.length) children.learnableSkills = learnable;

  const conditions = [];
  const levels = Array.from(levelSet.keys()).sort((a, b) => a - b);
  levels.forEach((lv, i) => {
    const sids = levelSet.get(lv);
    const nmC = 'Уровень ≥ ' + lv;
    const cond = conditionsLib.makeCondition({
      id: 'c' + (i + 1),
      type: 'level',
      idRef: id,
      name: nmC,
      originalName: nmC,
      localizedName: null,
      current: level === undefined ? null : level,
      required: { min: lv },
      operator: 'gte',
      met: level === undefined ? null : (level >= lv),
      activatable: true,
      action: { act: 'actor.set', args: { id: id, field: 'level', v: lv, level: lv } },
      reason: '',
      source: 'calculated',
      raw: { classId: classId || null, level: lv, skillIds: sids }
    });
    conditions.push(cond);
  });

  // --- текущее состояние --------------------------------------------------
  const currentState = {};
  if (level !== undefined) currentState.level = level;
  if (exp !== undefined) currentState.exp = exp;
  if (nextExp !== undefined) currentState.nextExp = nextExp;
  if (hp !== undefined) currentState.hp = hp;
  if (mhp !== undefined) currentState.mhp = mhp;
  if (mp !== undefined) currentState.mp = mp;
  if (mmp !== undefined) currentState.mmp = mmp;
  if (tp !== undefined) currentState.tp = tp;
  if (mtp !== undefined) currentState.mtp = mtp;
  if (inParty !== undefined) currentState.inParty = inParty;
  if (classId) currentState.classId = classId;
  if (className) currentState.className = className;
  if (knownSkillIds) currentState.skillIds = Array.from(knownSkillIds);
  if (stateIds.length) currentState.stateIds = stateIds;

  const availableActions = [
    { act: 'actor.set', label: 'Изменить параметры персонажа (уровень/опыт/HP/MP/TP)', argsTemplate: { id: id, field: 'level', v: 1 }, fields: ['level', 'exp', 'hp', 'mp', 'tp'], supported: true },
    { act: 'skill.learn', label: 'Изучить навык', argsTemplate: { id: id, skillId: 0 }, supported: true },
    { act: 'skill.forget', label: 'Забыть навык', argsTemplate: { id: id, skillId: 0 }, supported: true },
    { act: 'state.add', label: 'Наложить состояние', argsTemplate: { id: id, stateId: 0 }, supported: true },
    { act: 'state.remove', label: 'Снять состояние', argsTemplate: { id: id, stateId: 0 }, supported: true },
    { act: 'equip.set', label: 'Сменить экипировку', argsTemplate: { id: id, slot: 0, equipId: 0, kind: '' }, supported: true },
    { act: 'actor.party', label: 'Добавить/убрать из отряда', argsTemplate: { id: id, inTeam: true }, supported: true },
    { act: 'actor.recover', label: 'Полностью восстановить', argsTemplate: { id: id }, supported: true }
  ];

  return makeEntity({
    id: id,
    type: 'actor',
    engine: engine,
    originalName: nm.originalName,
    localizedName: nm.localizedName,
    description: nm.description,
    icon: icon,
    image: image,
    parameters: parameters,
    children: children,
    conditions: conditions,
    unlockRequirements: conditions,
    currentState: currentState,
    availableActions: availableActions,
    source: {
      static: (actorData || snapActor) ? 'game' : '',
      live: (ins || snapActor) ? 'game' : '',
      calculated: conditions.length > 0
    },
    supported: true,
    warnings: warnings
  });
}

// ============================================================
// Карточка события (MV/MZ и RGSS): все страницы, условия, команды
// (сводка preview.js), живое состояние только для текущей карты.
// o: {engine, ctx, mapId, eventId, eventData:{name,note,pages,x,y},
//     isCurrentMap, live, mapLiveIdx, liveEvent:{x,y,pageIndex,erased,
//     direction}, mapEventSnap:{x,y}, warnings}
// ============================================================
function buildEventEntity(o) {
  const opt = (o && typeof o === 'object') ? o : {};
  const ctx = opt.ctx || {};
  const engine = String(opt.engine || ctx.engine || '');
  const mapId = posInt(opt.mapId);
  const eventId = posInt(opt.eventId);
  const ev = isPlainObject(opt.eventData) ? opt.eventData : {};
  const warnings = Array.isArray(opt.warnings) ? opt.warnings.slice() : [];
  const isCurrent = !!opt.isCurrentMap;
  const live = opt.live || null;
  const pagesRaw = Array.isArray(ev.pages) ? ev.pages : [];

  const pages = [];
  const allConditions = [];
  for (let i = 0; i < pagesRaw.length; i++) {
    const sum = previewLib.pageSummary(pagesRaw[i], i, {
      live: live,
      mapId: mapId, eventId: eventId,
      isCurrentMap: isCurrent,
      label: ctx.label,
      engine: engine
    });
    if (!isCurrent) sum.conditionsMet = null;
    pages.push(sum);
    for (const c of sum.conditions) allConditions.push(c);
  }

  // Активная страница: live-данные mapLive приоритетнее расчёта.
  let activeIdx = null;
  if (isCurrent) {
    const mlEv = opt.mapLiveIdx && opt.mapLiveIdx.events ? opt.mapLiveIdx.events.get(eventId) : null;
    if (mlEv && mlEv.pageIndex !== null && mlEv.pageIndex !== undefined && mlEv.pageIndex >= 0) {
      activeIdx = mlEv.pageIndex;
      if (activeIdx >= pages.length && pages.length) activeIdx = pages.length - 1;
    } else if (pages.length) {
      const st = previewLib.activePageState(pages, live);
      activeIdx = st.uncertain ? null : st.index;
      if (activeIdx === null) warnings.push('активная страница не определена: нет данных mapLive и есть неизвестные условия');
    }
    if (pages.length && activeIdx !== null) {
      for (const pg of pages) pg.isActive = (pg.index === activeIdx);
    } else if (pages.length) {
      for (const pg of pages) pg.isActive = null;
    }
  } else {
    for (const pg of pages) { pg.isActive = null; pg.conditionsMet = null; }
    warnings.push('событие не на текущей карте — живое состояние недоступно');
  }
  if (!pages.length) warnings.push('у события нет страниц');

  // Координаты: live для текущей карты, статика иначе.
  const liveEv = isPlainObject(opt.liveEvent) ? opt.liveEvent : null;
  const snapEv = isPlainObject(opt.mapEventSnap) ? opt.mapEventSnap : null;
  let x = isFinite(Number(ev.x)) ? Number(ev.x) : null;
  let y = isFinite(Number(ev.y)) ? Number(ev.y) : null;
  if (isCurrent) {
    if (liveEv && liveEv.x !== null && liveEv.x !== undefined) x = Number(liveEv.x);
    else if (snapEv && snapEv.x !== null && snapEv.x !== undefined) x = Number(snapEv.x);
    if (liveEv && liveEv.y !== null && liveEv.y !== undefined) y = Number(liveEv.y);
    else if (snapEv && snapEv.y !== null && snapEv.y !== undefined) y = Number(snapEv.y);
  }
  let erased = null;
  if (isCurrent) {
    if (liveEv && liveEv.erased !== undefined && liveEv.erased !== null) erased = !!liveEv.erased;
    else if (snapEv && snapEv.erased !== undefined) erased = !!snapEv.erased;
  }

  const nm = locName(ctx, ev.name, 'Событие #' + eventId, ev.note || '');

  const parameters = [];
  if (x !== null) parameters.push(param('x', 'X', x, 'position'));
  if (y !== null) parameters.push(param('y', 'Y', y, 'position'));
  parameters.push(param('pageCount', 'Страниц', pagesRaw.length));
  parameters.push(param('isCurrentMap', 'Текущая карта', isCurrent));
  if (isCurrent) parameters.push(param('activePageIndex', 'Активная страница', activeIdx));

  const currentState = { isCurrentMap: isCurrent };
  if (isCurrent) {
    if (activeIdx !== null) currentState.pageIndex = activeIdx;
    if (x !== null) currentState.x = x;
    if (y !== null) currentState.y = y;
    if (erased !== null) currentState.erased = erased;
    if (reportSelfSwitches(live, eventId)) currentState.selfSwitches = reportSelfSwitches(live, eventId);
  }

  const condAction = (act, label, argsTemplate) => ({
    act: act, label: label, argsTemplate: argsTemplate,
    supported: isCurrent,
    reason: isCurrent ? undefined : 'not_current_map'
  });
  const availableActions = [
    condAction('map.eventStart', 'Запустить событие', { id: eventId }),
    condAction('map.eventSelfSwitch', 'Переключить самопереключатель (A–D)', { id: eventId, ch: 'A', v: true }),
    condAction('map.eventErase', 'Стереть событие', { id: eventId, erased: true }),
    condAction('map.eventMove', 'Переместить событие', { id: eventId, x: x === null ? 0 : x, y: y === null ? 0 : y }),
    condAction('map.tpEvent', 'Телепортировать игрока к событию', { id: eventId })
  ];

  return makeEntity({
    id: eventId,
    type: 'event',
    engine: engine,
    originalName: nm.originalName,
    localizedName: nm.localizedName,
    description: nm.description,
    icon: null,
    image: null,
    parameters: parameters,
    children: { pages: pages },
    conditions: allConditions,
    unlockRequirements: [],
    currentState: currentState,
    availableActions: availableActions,
    source: {
      static: 'game',
      live: isCurrent ? (live ? 'game' : '') : '',
      calculated: false
    },
    supported: true,
    warnings: warnings
  });
}

function reportSelfSwitches(live, eventId) {
  if (!live || !live.selfSwitches) return null;
  const ev = live.selfSwitches[eventId];
  if (!ev) return null;
  const out = {};
  for (const ch of ['A', 'B', 'C', 'D']) if (ev[ch] !== undefined) out[ch] = !!ev[ch];
  return Object.keys(out).length ? out : null;
}

module.exports = {
  makeEntity, childSummary, pruneEmpty, sourceMarkers, iconOf, locName, param,
  effectText, traitText, stypeNameOf, skillSubtitle,
  buildActorEntity, buildEventEntity, reportSelfSwitches,
  isPlainObject, posInt, intOr, str
};
