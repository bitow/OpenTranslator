'use strict';
// ============================================================
// OpenTranslator 0.87 — адаптер NW.js.
// Инспектор сущностей не поддерживается: NW-хук умеет только
// перевод DOM и шрифт (нет снимка, eval-моста и переменных).
// Все возможности честно false, методы возвращают unsupported.
// ============================================================

const ERROR = 'NW.js: инспектор сущностей не поддерживается (доступны только перевод DOM и шрифт)';

const nwAdapter = {
  engine: 'nw',
  capabilities: {
    canInspect: false,
    canPreview: false,
    canSimulate: false,
    canActivateCondition: false,
    canEdit: false,
    canRestore: false,
    supportedConditionTypes: [],
    notes: [
      'NW.js: инспектор сущностей не поддерживается (только перевод DOM и шрифт).',
      'Нет живого снимка, eval-моста и переменных — инспектор и действия недоступны.'
    ]
  },
  async list() { return { ok: false, status: 'unsupported', error: ERROR }; },
  async entity() { return { ok: false, status: 'unsupported', error: ERROR }; },
  async relations() { return { ok: false, status: 'unsupported', error: ERROR }; },
  async preview() { return { ok: false, status: 'unsupported', error: ERROR }; },
  async conditionsFor() { return { ok: false, status: 'unsupported', error: ERROR }; },
  async liveEvent() { return null; }
};

module.exports = nwAdapter;
