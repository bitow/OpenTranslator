'use strict';
// ============================================================
// OpenTranslator 0.87 — адаптер Ren'Py (только простые переменные store).
//
// Доступно: список/карточка переменных из renpySnapshot(exe).vars
// (простые bool/int/float/str, значения — краткий repr из хука, ≤200 имён).
// Нет сущностей персонаж/навык/состояние/предмет/карта/событие, нет
// предпросмотра событий, симуляции и активации условий — честно false.
// ============================================================
const conditionsLib = require('../conditions');
const rel = require('../relationships');

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function isValidName(name) {
  const s = String(name || '');
  return NAME_RE.test(s) && s.indexOf('__') !== 0;
}
function posInt(v) {
  const n = Number(v);
  return (Number.isInteger(n) && n > 0) ? n : 0;
}
function varsOf(ctx) {
  // Фасад кладёт результат deps.renpySnapshot(exe) в ctx.snap (для renpy).
  const s = ctx && ctx.snap;
  const vars = (s && typeof s === 'object' && s.vars && typeof s.vars === 'object' && !Array.isArray(s.vars)) ? s.vars : {};
  const out = [];
  for (const name of Object.keys(vars).sort()) {
    if (!isValidName(name)) continue;
    const v = vars[name];
    if (v === null || v === undefined) continue;
    out.push({ id: name, name: name, value: v });
  }
  return out;
}
function fmtValue(v) {
  if (typeof v === 'string') return v;
  return String(v);
}

const renpyAdapter = {
  engine: 'renpy',
  capabilities: {
    canInspect: true,
    canPreview: false,
    canSimulate: false,
    canActivateCondition: false,
    canEdit: false,
    canRestore: false,
    supportedConditionTypes: [],
    notes: [
      "Ren'Py: инспектор доступен только для простых переменных store (list/entity типа variable).",
      'Нет сущностей персонаж/навык/состояние/предмет/экипировка/карта/событие — это не данные инспектора.',
      'Значения переменных — краткий repr из хука (≤199 символов); объекты/списки/словари не отдаются, хранится ≤200 имён.',
      'Предпросмотр событий, симуляция, активация условий и откат снимков для Ren\'Py не поддерживаются.'
    ]
  },

  async list(ctx, type) {
    const t = String(type || '');
    if (t !== 'variable') {
      return { ok: false, status: 'unsupported', error: "Ren'Py: поддерживаются только переменные (type=variable)" };
    }
    const all = varsOf(ctx);
    const items = all.map(v => ({
      id: v.id,
      type: 'variable',
      name: v.name,
      originalName: v.name,
      localizedName: null,
      icon: null,
      subtitle: '= ' + fmtValue(v.value),
      supported: true
    }));
    return { ok: true, type: 'variable', total: items.length, items: items, truncated: false };
  },

  async entity(ctx, params) {
    const p = params || {};
    const type = String(p.type || '');
    if (type !== 'variable') {
      return { ok: false, status: 'unsupported', error: "Ren'Py: поддерживаются только переменные (type=variable)" };
    }
    const name = String(p.id === undefined || p.id === null ? '' : p.id);
    if (!isValidName(name)) {
      return { ok: false, status: 'invalid_input', error: 'недопустимое имя переменной Ren\'Py' };
    }
    const all = varsOf(ctx);
    const found = all.find(v => v.name === name);
    if (!found) return null;
    const value = found.value;
    const e = {
      id: name,
      type: 'variable',
      engine: 'renpy',
      name: name,
      originalName: name,
      localizedName: null,
      description: '',
      icon: null,
      image: null,
      parameters: [
        { key: 'value', label: 'Значение', group: 'basic', value: value, source: 'game' }
      ],
      children: {},
      conditions: [],
      unlockRequirements: [],
      currentState: { value: value, valueType: typeof value },
      availableActions: [],
      source: { static: '', live: 'game', calculated: false },
      supported: true,
      warnings: [
        "Ren'Py: доступны только простые переменные store; типы/объекты игры не инспектируются."
      ]
    };
    return e;
  },

  async relations(ctx, params) {
    const p = params || {};
    const type = String(p.type || '');
    if (type !== 'variable') {
      return { ok: false, status: 'unsupported', error: "Ren'Py: связи доступны только для переменных" };
    }
    const name = String(p.id === undefined || p.id === null ? '' : p.id);
    if (!isValidName(name)) return { ok: false, status: 'invalid_input', error: 'недопустимое имя переменной' };
    const key = rel.nodeKey('variable', 0).replace('0', name);
    return {
      ok: true,
      root: key,
      nodes: [{ key: key, type: 'variable', id: name, name: name, status: '' }],
      edges: []
    };
  },

  async preview() {
    return { ok: false, status: 'unsupported', error: "Ren'Py: предпросмотр событий не поддерживается" };
  },

  async conditionsFor() {
    return { ok: false, status: 'unsupported', error: "Ren'Py: условия и их активация не поддерживаются" };
  },

  async liveEvent() { return null; }
};

module.exports = renpyAdapter;
