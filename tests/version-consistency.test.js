'use strict';
// ============================================================
// Согласованность версии релиза 0.93 во всех файлах:
//   - package.json — 0.93;
//   - README.md (English default) / README.ru.md — версия 0.93,
//     взаимные ссылки, ссылка на архив 0.93 и матрицу 0.93;
//   - CHANGELOG.md — английский по умолчанию, разделы 0.93/0.92/0.91/0.90/0.89/0.88/0.87/0.86/0.85/0.2.0,
//     ссылка на CHANGELOG.ru.md; CHANGELOG.ru.md — русские разделы 0.93/0.92/0.91/0.90/0.89/0.88/...;
//   - версии Unity-хуков (BepInPlugin / MelonInfo) — 0.93 (исходники; DLL пересобираются tools/build-unity-*.js);
//   - документы аудита 0.85–0.87, отчёты 0.86–0.93 и доки 0.90–0.93 на месте.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

function read(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }

// 1. package.json.
const pkg = JSON.parse(read('package.json'));
assert.strictEqual(pkg.version, '0.93', 'package.json: version должен быть 0.93');

// 2. README (English default + Russian version).
const readme = read('README.md');
assert.ok(readme.includes('Version **0.93**'), 'README.md: нет «Version **0.93**»');
assert.ok(!readme.includes('Version **0.91**'), 'README.md: осталась старая версия 0.91');
assert.ok(!readme.includes('Version **0.88**'), 'README.md: осталась старая версия 0.88');
assert.ok(!readme.includes('Version **0.86**'), 'README.md: осталась старая версия 0.86');
assert.ok(readme.includes('[Русская версия](README.ru.md)'), 'README.md: нет ссылки на README.ru.md');
assert.ok(readme.includes('[CHANGELOG.md](CHANGELOG.md)'), 'README.md: нет ссылки на CHANGELOG.md');
assert.ok(readme.includes('OpenTranslator-0.93.zip'), 'README.md: нет имени архива 0.93');
assert.ok(!readme.includes('OpenTranslator-0.91.zip'), 'README.md: остался архив 0.91');
assert.ok(readme.includes('docs/COMPATIBILITY-093.md'), 'README.md: нет ссылки на матрицу 0.93');
const readmeRu = read('README.ru.md');
assert.ok(readmeRu.includes('Версия **0.93**'), 'README.ru.md: нет «Версия **0.93**»');
assert.ok(!readmeRu.includes('Версия **0.91**'), 'README.ru.md: осталась старая версия 0.91');
assert.ok(!readmeRu.includes('Версия **0.88**'), 'README.ru.md: осталась старая версия 0.88');
assert.ok(!readmeRu.includes('Версия **0.86**'), 'README.ru.md: осталась старая версия 0.86');
assert.ok(readmeRu.includes('[English version](README.md)'), 'README.ru.md: нет ссылки на README.md');
assert.ok(readmeRu.includes('[CHANGELOG.ru.md](CHANGELOG.ru.md)'), 'README.ru.md: нет ссылки на CHANGELOG.ru.md');
assert.ok(readmeRu.includes('OpenTranslator-0.93.zip'), 'README.ru.md: нет имени архива 0.93');
assert.ok(!readmeRu.includes('OpenTranslator-0.91.zip'), 'README.ru.md: остался архив 0.91');
assert.ok(readmeRu.includes('docs/COMPATIBILITY-093.md'), 'README.ru.md: нет ссылки на матрицу 0.93');

// 3. CHANGELOG.md — английский дефолт; CHANGELOG.ru.md — русский.
const clEn = read('CHANGELOG.md');
assert.ok(/^## 0\.93\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.93');
const en93 = clEn.split(/^## 0\.93\s*$/m)[1].split(/^## 0\.92\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en93), 'CHANGELOG.md: раздел 0.93 должен быть на английском');
assert.ok(/planId/.test(en93) && /Developer Mode/.test(en93) && /snapshot/i.test(en93) && /scheduler/i.test(en93) && /CSP/.test(en93), 'CHANGELOG.md: раздел 0.93 не описывает planId/Developer Mode/снимки/планировщик/CSP');
assert.ok(/^## 0\.92\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.92');
const en92 = clEn.split(/^## 0\.92\s*$/m)[1].split(/^## 0\.91\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en92), 'CHANGELOG.md: раздел 0.92 должен быть на английском');
assert.ok(/message log/i.test(en92) && /save editor/i.test(en92) && /fingerprint/i.test(en92) && /compatibility/i.test(en92), 'CHANGELOG.md: раздел 0.92 не описывает лог/редактор сохранений/fingerprint/совместимость');
assert.ok(/^## 0\.91\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.91');
const en91 = clEn.split(/^## 0\.91\s*$/m)[1].split(/^## 0\.90\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en91), 'CHANGELOG.md: раздел 0.91 должен быть на английском');
assert.ok(/RGSS1/i.test(en91) && /cover/i.test(en91) && /Shift-JIS/i.test(en91), 'CHANGELOG.md: раздел 0.91 не описывает RGSS1/обложки/Shift-JIS');
assert.ok(/^## 0\.87\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.87');
assert.ok(/^## 0\.86\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.86');
assert.ok(/^## 0\.85\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.85');
assert.ok(/^## 0\.2\.0\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.2.0');
assert.ok(clEn.includes('[Русская версия](CHANGELOG.ru.md)'), 'CHANGELOG.md: нет ссылки на CHANGELOG.ru.md');
assert.ok(/^## 0\.88\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.88');
assert.ok(/^## 0\.90\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.90');
assert.ok(/^## 0\.89\s*$/m.test(clEn), 'CHANGELOG.md: нет раздела ## 0.89');
const en90 = clEn.split(/^## 0\.90\s*$/m)[1].split(/^## 0\.89\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en90), 'CHANGELOG.md: раздел 0.90 должен быть на английском');
assert.ok(/graph/i.test(en90) && /confirm/i.test(en90) && /async/i.test(en90) && /JSON/.test(en90), 'CHANGELOG.md: раздел 0.90 не описывает граф/confirm/async/JSON');
const en89 = clEn.split(/^## 0\.89\s*$/m)[1].split(/^## 0\.88\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en89), 'CHANGELOG.md: раздел 0.89 должен быть на английском');
assert.ok(/port/i.test(en89) && /restart/i.test(en89), 'CHANGELOG.md: раздел 0.89 не описывает перезапуск сервера/порт');
assert.ok(/heartbeat|throttl/i.test(en89), 'CHANGELOG.md: раздел 0.89 не описывает heartbeat/троттлинг');
const en88 = clEn.split(/^## 0\.88\s*$/m)[1].split(/^## 0\.87\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en88), 'CHANGELOG.md: раздел 0.88 должен быть на английском');
assert.ok(/think/i.test(en88), 'CHANGELOG.md: раздел 0.88 не описывает чистку рассуждений LLM');
assert.ok(/self switch/i.test(en88), 'CHANGELOG.md: раздел 0.88 не описывает self switch');
assert.ok(/Ren'Py log/i.test(en88), 'CHANGELOG.md: раздел 0.88 не описывает журнал Ren\'Py');
const en87 = clEn.split(/^## 0\.87\s*$/m)[1].split(/^## 0\.86\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en87), 'CHANGELOG.md: раздел 0.87 должен быть на английском');
assert.ok(/inspector/i.test(en87), 'CHANGELOG.md: раздел 0.87 не описывает инспектор объектов');
assert.ok(/X-OT-Hook/.test(en87), 'CHANGELOG.md: раздел 0.87 не описывает токен моста');
assert.ok(/autotr|automatic background translation/i.test(en87), 'CHANGELOG.md: раздел 0.87 не описывает автоперевод');
const en86 = clEn.split(/^## 0\.86\s*$/m)[1].split(/^## 0\.85\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en86), 'CHANGELOG.md: раздел 0.86 должен быть на английском');
assert.ok(/Snapshot restore/i.test(en86), 'CHANGELOG.md: раздел 0.86 не описывает восстановление снимков');
assert.ok(/hook\/hello/i.test(en86), 'CHANGELOG.md: раздел 0.86 не описывает защиту /api/hook/hello');
const en85 = clEn.split(/^## 0\.85\s*$/m)[1].split(/^## 0\.2\.0\s*$/m)[0];
assert.ok(!/[А-Яа-яЁё]/.test(en85), 'CHANGELOG.md: раздел 0.85 должен быть на английском');
assert.ok(/Variable name localization/i.test(en85), 'CHANGELOG.md: раздел 0.85 не описывает локализацию имён');
assert.ok(/Snapshot vs current game state diff/i.test(en85), 'CHANGELOG.md: раздел 0.85 не описывает diff снимков');
const clRu = read('CHANGELOG.ru.md');
assert.ok(/^## 0\.93\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.93');
const ru93 = clRu.split(/^## 0\.93\s*$/m)[1].split(/^## 0\.92\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru93), 'CHANGELOG.ru.md: раздел 0.93 должен быть на русском');
assert.ok(/planId/.test(ru93) && /Developer Mode/.test(ru93) && /снимк/i.test(ru93) && /планировщик/i.test(ru93) && /CSP/.test(ru93), 'CHANGELOG.ru.md: раздел 0.93 не описывает planId/Developer Mode/снимки/планировщик/CSP');
assert.ok(/^## 0\.92\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.92');
const ru92 = clRu.split(/^## 0\.92\s*$/m)[1].split(/^## 0\.91\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru92), 'CHANGELOG.ru.md: раздел 0.92 должен быть на русском');
assert.ok(/Лог сообщений/i.test(ru92) && /Редактор сохранений/i.test(ru92) && /fingerprint/i.test(ru92) && /совместимости/i.test(ru92), 'CHANGELOG.ru.md: раздел 0.92 не описывает лог/редактор сохранений/fingerprint/совместимость');
assert.ok(/^## 0\.91\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.91');
const ru91 = clRu.split(/^## 0\.91\s*$/m)[1].split(/^## 0\.90\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru91), 'CHANGELOG.ru.md: раздел 0.91 должен быть на русском');
assert.ok(/RGSS1/.test(ru91) && /обложк/i.test(ru91) && /Shift-JIS/i.test(ru91), 'CHANGELOG.ru.md: раздел 0.91 не описывает RGSS1/обложки/Shift-JIS');
assert.ok(/^## 0\.87\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.87');
assert.ok(/^## 0\.86\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.86');
assert.ok(/^## 0\.85\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.85');
assert.ok(clRu.includes('[English version](CHANGELOG.md)'), 'CHANGELOG.ru.md: нет ссылки на CHANGELOG.md');
assert.ok(/^## 0\.88\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.88');
assert.ok(/^## 0\.90\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.90');
assert.ok(/^## 0\.89\s*$/m.test(clRu), 'CHANGELOG.ru.md: нет раздела ## 0.89');
const ru90 = clRu.split(/^## 0\.90\s*$/m)[1].split(/^## 0\.89\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru90), 'CHANGELOG.ru.md: раздел 0.90 должен быть на русском');
assert.ok(/Инспектор/i.test(ru90) && /безопас/i.test(ru90) && /JSON/.test(ru90), 'CHANGELOG.ru.md: раздел 0.90 не описывает инспектор/безопасность/JSON');
const ru89 = clRu.split(/^## 0\.89\s*$/m)[1].split(/^## 0\.88\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru89), 'CHANGELOG.ru.md: раздел 0.89 должен быть на русском');
assert.ok(/[Пп]орт/.test(ru89) && /[Пп]ерезапус/.test(ru89), 'CHANGELOG.ru.md: раздел 0.89 не описывает перезапуск сервера/порт');
const ru88 = clRu.split(/^## 0\.88\s*$/m)[1].split(/^## 0\.87\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru88), 'CHANGELOG.ru.md: раздел 0.88 должен быть на русском');
assert.ok(/self switch/i.test(ru88), 'CHANGELOG.ru.md: раздел 0.88 не описывает self switch');
const ru87 = clRu.split(/^## 0\.87\s*$/m)[1].split(/^## 0\.86\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru87), 'CHANGELOG.ru.md: раздел 0.87 должен быть на русском');
assert.ok(/Инспектор/.test(ru87), 'CHANGELOG.ru.md: раздел 0.87 не описывает инспектор объектов');
assert.ok(/X-OT-Hook/.test(ru87), 'CHANGELOG.ru.md: раздел 0.87 не описывает токен моста');
const ru86 = clRu.split(/^## 0\.86\s*$/m)[1].split(/^## 0\.85\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru86), 'CHANGELOG.ru.md: раздел 0.86 должен быть на русском');
assert.ok(/Восстановление снимка/.test(ru86), 'CHANGELOG.ru.md: раздел 0.86 не описывает восстановление снимков');
const ru85 = clRu.split(/^## 0\.85\s*$/m)[1].split(/^## 0\.2\.0\s*$/m)[0];
assert.ok(/[А-Яа-яЁё]/.test(ru85), 'CHANGELOG.ru.md: раздел 0.85 должен быть на русском');
assert.ok(/Локализация названий переменных/.test(ru85), 'CHANGELOG.ru.md: раздел 0.85 не описывает локализацию имён');

// 4. Версии Unity-хуков (исходники) — версия сборки хуков 0.85 (не менялись).
const HOOK_BUILD_VERSION = '0.93';
assert.ok(read('hooks/unity/Plugin.cs').includes('"OpenTranslator Hook", "' + HOOK_BUILD_VERSION + '"'), 'Plugin.cs: BepInPlugin версия не ' + HOOK_BUILD_VERSION);
assert.ok(read('hooks/unity/il2cpp/OtHook.cs').includes('"OpenTranslator Hook", "' + HOOK_BUILD_VERSION + '"'), 'il2cpp/OtHook.cs: MelonInfo версия не ' + HOOK_BUILD_VERSION);

// 5. Документы аудита и отчётов на месте.
for (const f of ['docs/AUDIT-085.md', 'docs/CHEATS-085.md', 'docs/REPORT-085.md', 'docs/ARCHITECTURE.md', 'docs/RUNTIME.md',
  'docs/AUDIT-086.md', 'docs/REPORT-086.md', 'docs/TEST-REPORT-086.md',
  'docs/SECURITY-REPORT-086.md', 'docs/COMPATIBILITY-086.md', 'docs/TODO-087.md',
  'docs/AUDIT-087.md', 'docs/REPORT-087.md', 'docs/TEST-REPORT-087.md',
  'docs/SECURITY-REPORT-087.md', 'docs/COMPATIBILITY-087.md', 'docs/TODO-088.md', 'docs/TEST-REPORT-088.md',
  'docs/TEST-REPORT-089.md',
  'docs/AUDIT-090.md', 'docs/REPORT-090.md', 'docs/TEST-REPORT-090.md',
  'docs/SECURITY-REPORT-090.md', 'docs/COMPATIBILITY-090.md', 'docs/TODO-090.md',
  'docs/REPORT-091.md', 'docs/TEST-REPORT-091.md', 'docs/COMPATIBILITY-091.md', 'docs/SECURITY-REPORT-091.md',
  'docs/REPORT-092.md', 'docs/TEST-REPORT-092.md', 'docs/COMPATIBILITY-092.md', 'docs/SECURITY-REPORT-092.md',
  'docs/TEST-HISTORY-089-092.md', 'docs/INSPIRATION-AND-THIRD-PARTY.md',
  'docs/FINAL_AUDIT_REPORT.md', 'docs/REPORT-093.md', 'docs/TEST-REPORT-093.md', 'docs/COMPATIBILITY-093.md',
  'docs/SECURITY-REPORT-093.md', 'docs/audit-093/SECURITY_AUDIT.md', 'docs/audit-093/INDEPENDENT_REVIEW.md']) {
  assert.ok(fs.existsSync(path.join(ROOT, f)), 'нет файла ' + f);
}

console.log('version-consistency.test.js: ok');
