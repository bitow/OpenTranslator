'use strict';
// ============================================================
// OpenTranslator 0.87 — реестр адаптеров движков.
// ============================================================
const mv = require('./mv');
const mz = require('./mz');
const rgss = require('./rgss');
const renpy = require('./renpy');
const nwjs = require('./nwjs');

const REGISTRY = {
  mv: mv,
  mz: mz,
  rgss: rgss,
  renpy: renpy,
  nw: nwjs
};

function get(engine) {
  const e = String(engine || '').toLowerCase();
  return REGISTRY[e] || null;
}

function engines() {
  return Object.keys(REGISTRY);
}

module.exports = { get: get, engines: engines, REGISTRY: REGISTRY };
