'use strict';
// ============================================================
// 0.86 — проверка полноты релизного пакета (tools/check-release.js):
//   1) полный набор обязательных компонентов + версия -> exit 0;
//   2) data/config.json (секреты) -> exit 1;
//   3) data/fonts/* и пустая data/library.json допустимы;
//   4) удалённый обязательный runtime -> exit 1.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TOOL = path.join(ROOT, 'tools', 'check-release.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mto-chkrel-'));
const pkgRoot = path.join(tmp, 'OpenTranslator');
const req = [
  'package.json', 'server/index.js', 'public/index.html', 'public/app.js',
  'Start OpenTranslator.bat', 'hooks/mv/ot_hook.js', 'hooks/rgss/ot_hook.rb',
  'hooks/renpy/ot_hook.rpy', 'hooks/nw/ot_hook.js',
  'runtime/rgss-launcher/ot_rgss_launcher.exe',
  'hooks/unity/bepinex/winhttp.dll', 'hooks/unity/bepinex/winhttp_x86.dll',
  'hooks/unity/melonloader/winhttp.dll', 'hooks/ue/ue4ss/dwmapi.dll',
  'runtime/mkxp-z/Game.x86_64.exe', 'hooks/unity/melonloader/Mods/OtHook.dll',
  'hooks/ue/ue4ss/ue4ss/UE4SS.dll'
];
for (const f of req) {
  const p = path.join(pkgRoot, f);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, f === 'package.json' ? JSON.stringify({ name: 'opentranslator', version: '0.86' }) : 'stub');
}
function run(extra) {
  const r = spawnSync(process.execPath, [TOOL, pkgRoot, '--ver=0.86'].concat(extra || []), { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

let r = run();
assert.strictEqual(r.code, 0, 'полный пакет -> exit 0: ' + r.out);
assert.ok(/ИТОГ: пакет полный/.test(r.out), 'сообщение об успехе');
assert.ok(/version=0\.86/.test(r.out), 'версия из package.json сверена');

// Секреты/данные пользователя в релизе — ошибка.
const cfg = path.join(pkgRoot, 'data', 'config.json');
fs.mkdirSync(path.dirname(cfg), { recursive: true });
fs.writeFileSync(cfg, '{"apiKey":"secret"}');
r = run();
assert.strictEqual(r.code, 1, 'data/config.json -> exit 1: ' + r.out);
assert.ok(/data\/config\.json/.test(r.out), 'назван лишний файл');

// Шрифты и пустая библиотека в data/ допустимы.
fs.unlinkSync(cfg);
fs.mkdirSync(path.join(pkgRoot, 'data', 'fonts'), { recursive: true });
fs.writeFileSync(path.join(pkgRoot, 'data', 'fonts', 'ot_cyrillic.ttf'), 'font');
fs.writeFileSync(path.join(pkgRoot, 'data', 'library.json'), '[]');
r = run();
assert.strictEqual(r.code, 0, 'data/fonts + library.json -> exit 0: ' + r.out);

// Рабочий конфиг mkxp-z (путь к игре пользователя) в runtime — ошибка.
const mkxpCfg = path.join(pkgRoot, 'runtime', 'mkxp-z', 'mkxp.json');
fs.writeFileSync(mkxpCfg, '{"gameFolder":"C:/Games/Secret/Game"}');
r = run();
assert.strictEqual(r.code, 1, 'runtime/mkxp-z/mkxp.json -> exit 1: ' + r.out);
assert.ok(/mkxp\.json/.test(r.out), 'назван mkxp.json');
fs.unlinkSync(mkxpCfg);
r = run();
assert.strictEqual(r.code, 0, 'без mkxp.json -> exit 0: ' + r.out);

// Нет обязательного компонента (runtime rgss-launcher) — ошибка.
fs.unlinkSync(path.join(pkgRoot, 'runtime', 'rgss-launcher', 'ot_rgss_launcher.exe'));
r = run();
assert.strictEqual(r.code, 1, 'нет rgss-launcher -> exit 1: ' + r.out);
assert.ok(/ОТСУТСТВУЕТ/.test(r.out) && /ot_rgss_launcher\.exe/.test(r.out), 'назван отсутствующий файл');

// Версия не совпала — ошибка.
r = spawnSync(process.execPath, [TOOL, pkgRoot, '--ver=0.87'], { encoding: 'utf8' });
assert.strictEqual(r.status, 1, 'версия 0.86 ≠ 0.87 -> exit 1');

console.log('check-release.test.js: ok');
