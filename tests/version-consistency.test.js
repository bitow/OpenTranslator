'use strict';
// ============================================================
// Согласованность версии релиза 0.85 во всех файлах:
//   - package.json — 0.85;
//   - README.md (English default) / README.ru.md — версия 0.85,
//     взаимные ссылки и ссылки на свои changelog;
//   - CHANGELOG.md — английский по умолчанию, раздел 0.85 на английском,
//     ссылка на CHANGELOG.ru.md; CHANGELOG.ru.md — русский раздел 0.85;
//   - версии Unity-хуков (BepInPlugin / MelonInfo) — 0.85;
//   - документы аудита на месте.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

function read(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }

// 1. package.json.
const pkg = JSON.parse(read('package.json'));
assert.strictEqual(pkg.version, '0.85', 'package.json: version должен быть 0.85');

// 2. README (English default + Russian version).
const readme = read('README.md');
assert.ok(readme.includes('Version **0.85**'), 'README.md: нет «Version **0.85**»');
assert.ok(readme.includes('[Русская версия](README.ru.md)'), 'README.md: нет ссылки на README.ru.md');
assert.ok(readme.includes('[CHANGELOG.md](CHANGELOG.md)'), 'README.md: нет ссылки на CHANGELOG.md');
const readmeRu = read('README.ru.md');
assert.ok(readmeRu.includes('Версия **0.85**'), 'README.ru.md: нет «Версия **0.85**»');
assert.ok(readmeRu.includes('[English version](README.md)'), 'README.ru.md: нет ссылки на README.md');
assert.ok(readmeRu.includes('[CHANGELOG.ru.md](CHANGELOG.ru.md)'), 'README.ru.md: нет ссылки на CHANGELOG.ru.md');

// 3. CHANGELOG.md — английский дефолт; CHANGELOG.ru.md — русский.
const clEn = read('CHANGELOG.md');
assert.ok(/^## 0\.85\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.85');
assert.ok(/^## 0\.2\.0\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.2.0');
assert.ok(clEn.includes('[Русская версия](CHANGELOG.ru.md)'), 'CHANGELOG.md: нет ссылки на CHANGELOG.ru.md');
const en85 = clEn.split(/^## 0\.85\s*$/m)[1].split(/^## 0\.2\.0\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en85), 'CHANGELOG.md: раздел 0.85 должен быть на английском');
assert.ok(/Variable name localization/i.test(en85), 'CHANGELOG.md: раздел 0.85 не описывает локализацию имён');
assert.ok(/Snapshot vs current game state diff/i.test(en85), 'CHANGELOG.md: раздел 0.85 не описывает diff снимков');
const clRu = read('CHANGELOG.ru.md');
assert.ok(/^## 0\.85\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.85');
assert.ok(clRu.includes('[English version](CHANGELOG.md)'), 'CHANGELOG.ru.md: нет ссылки на CHANGELOG.md');
const ru85 = clRu.split(/^## 0\.85\s*$/m)[1].split(/^## 0\.2\.0\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru85), 'CHANGELOG.ru.md: раздел 0.85 должен быть на русском');
assert.ok(/Локализация названий переменных/.test(ru85), 'CHANGELOG.ru.md: раздел 0.85 не описывает локализацию имён');

// 4. Версии Unity-хуков (исходники).
assert.ok(read('hooks/unity/Plugin.cs').includes('"OpenTranslator Hook", "0.85"'), 'Plugin.cs: BepInPlugin версия не 0.85');
assert.ok(read('hooks/unity/il2cpp/OtHook.cs').includes('"OpenTranslator Hook", "0.85"'), 'il2cpp/OtHook.cs: MelonInfo версия не 0.85');

// 5. Документы аудита 0.85 на месте.
for (const f of ['docs/AUDIT-085.md', 'docs/CHEATS-085.md', 'docs/REPORT-085.md', 'docs/ARCHITECTURE.md', 'docs/RUNTIME.md']) {
  assert.ok(fs.existsSync(path.join(ROOT, f)), 'нет файла ' + f);
}

console.log('version-consistency.test.js: ok');
