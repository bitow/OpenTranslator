'use strict';
// MZ — тот же MV-адаптер (общий JSON-формат данных и JS-хук), engine:'mz'.
const mv = require('./mv');
module.exports = mv.makeMvAdapter('mz');
