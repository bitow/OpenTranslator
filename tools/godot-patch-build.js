'use strict';
// ============================================================
// OpenTranslator — сборка перевода для godot-игр.
//
// Конвейер:
//   1. openPck(оригинальный .pck игры) — читаем каталог пака;
//   2. выбираем текстовый ресурс: --entry (явно) ЛИБО авто по паку
//      (server/godottext.js findTextEntry: .po → .translation → .tscn →
//      .gd → .gdc → .scn/.res — в каком формате игра хранит текст);
//   3. переводим до --limit строк через мост POST /api/game/translate
//      (--bridge) или напрямую движком (engines.translate, config);
//      язык исходника определяется по строкам (ja/en/es/…);
//   4. доставка (server/godotseam.js install):
//        шов A — бинарь поддерживает --main-pack: ot-tr/patch.pck (полный
//                репак оригинала с overlay; --main-pack грузит только его);
//        шов B — бинарь с disable_path_overrides (--main-pack не принимает):
//                in-place, переписываем оригинальный .pck (оригинал .otbak),
//                маркер ot-tr/inplace.json + ot-tr/inplace.bin.
//   5. верификация: переведённый ресурс читается из артефакта, project.* на
//      месте, число записей совпадает с оригиналом.
//
// Использование:
//   node tools/godot-patch-build.js --exe "G:\...\TestGame.exe" \
//     [--entry "InternalTranslations/ja.po"] [--limit 10] [--bridge http://127.0.0.1:37931]
//
// Zero npm deps: только fs/path/http + серверные модули.
// ============================================================
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Config } = require('../server/config');
const engines = require('../server/engines');
const godot = require('../server/godot');
const godottext = require('../server/godottext');
const godotseam = require('../server/godotseam');

function parseCli(argv) {
  const out = { limit: 8, from: '', to: 'ru' };
  // Две формы: --key=value и --key value (следующий аргумент).
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = a.match(/^--([^=]+)=(.*)$/s);
    if (m) { out[m[1]] = m[2]; continue; }
    const m2 = a.match(/^--([A-Za-z0-9_-]+)$/);
    if (m2 && i + 1 < argv.length && !argv[i + 1].startsWith('--')) { out[m2[1]] = argv[++i]; }
  }
  if (out.limit) out.limit = parseInt(out.limit, 10) || 8;
  return out;
}

// Вид текстового ресурса по расширению (для явного --entry).
function kindByExt(name) {
  const n = String(name || '').toLowerCase();
  if (/\.po$/.test(n)) return 'po';
  if (/\.translation$/.test(n)) return 'translation';
  if (/\.tscn$/.test(n)) return 'tscn';
  if (/\.gd$/.test(n)) return 'gd';
  if (/\.gdc$/.test(n)) return 'gdc';
  if (/\.(scn|res)$/.test(n)) return 'scn';
  return null;
}

// --- мост / движок ------------------------------------------------------------
function bridgeTranslate(bridgeUrl, text, from, to, gameExe) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(bridgeUrl); } catch (e) { return reject(e); }
    const body = JSON.stringify({ text, from, to, gameExe });
    const req = http.request({
      hostname: u.hostname, port: u.port || 80,
      // Если в URL нет пути (или корень) — дефолтный эндпоинт моста.
      path: (u.pathname && u.pathname !== '/') ? u.pathname : '/api/game/translate',
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout: 90000
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (j && j.translated) resolve(j.translated); else reject(new Error('мост: нет translated'));
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('мост: timeout')); });
    req.end(body);
  });
}

async function main() {
  const o = parseCli(process.argv.slice(2));
  if (!o.exe) {
    console.log('использование: node tools/godot-patch-build.js --exe <путь к игре.exe> [--entry <ресурс внутри пака>] [--limit N] [--bridge <url>] [--from ja] [--to ru]');
    process.exit(1);
  }
  const gameExe = o.exe;
  const gameDir = path.dirname(gameExe);
  const limit = o.limit || 8;

  // 1. Находим оригинальный пак игры.
  const pckPath = godot.findGamePck(gameDir, path.basename(gameExe));
  if (!pckPath) { console.error('не найден .pck для ' + gameExe); process.exit(1); }
  console.log('pck: ' + pckPath + ' (' + Math.round(fs.statSync(pckPath).size / 1048576) + 'MB)');

  // 2. Текстовый ресурс: явный --entry либо авто (по формату содержимого пака).
  const pk = godot.openPck(pckPath);
  let entry = (o.entry && o.entry !== 'auto') ? o.entry : '';
  let kind = entry ? kindByExt(entry) : null;
  if (entry && !kind) {
    console.error('неизвестный тип ресурса: ' + entry + ' (ожидается .po/.translation/.tscn/.gd/.gdc/.scn/.res)');
    process.exit(1);
  }
  if (!entry) {
    const found = godottext.findTextEntry(pk);
    if (!found) { console.error('в паке не найден текстовый ресурс для перевода (.po/.translation/.tscn/.gd/.gdc/.scn)'); process.exit(1); }
    entry = found.name; kind = found.kind;
    console.log('ресурс (авто): ' + entry + ' [' + kind + ', кандидатов: ' + found.count + ', язык: ' + found.lang + ']');
  }
  const raw = pk.read(entry);
  if (!raw) { console.error('в паке нет ресурса: ' + entry); process.exit(1); }
  console.log('ресурс: ' + entry + ' [' + kind + '] (' + raw.length + 'B)');

  // 3. Переводим: мост (если задан) с фолбэком на движок напрямую.
  const config = new Config(path.join(__dirname, '..', 'data', 'config.json')).load();
  const defFrom = o.from || config.get('fromLang') || 'ja';
  let translateFn;
  if (o.bridge) {
    translateFn = (text, lang) => bridgeTranslate(o.bridge, text, lang || defFrom, o.to, gameExe);
    console.log('перевод через мост ' + o.bridge + ' (' + (o.from || 'авто') + '->' + o.to + ')');
  } else {
    translateFn = (text, lang) => engines.translate(text, lang || defFrom, o.to, config.get('engine'), config.get('engines'), {});
    console.log('перевод напрямую движком ' + config.get('engine'));
  }
  const t0 = Date.now();
  const res = await godottext.translateEntry(kind, raw, translateFn, limit);
  console.log('переведено строк: ' + res.translated.length + ' за ' + ((Date.now() - t0) / 1000).toFixed(1) + 'с (язык исходника: ' + res.lang + ', кандидатов: ' + res.candidates + ')');
  if (!res.translated.length) { console.error('ничего не переведено — артефакт не собран'); process.exit(1); }

  // 4. Доставка: шов A (patch.pck + --main-pack) или B (in-place .pck + .otbak).
  const t1 = Date.now();
  const inst = godotseam.install(gameExe, {
    entry: entry, kind: kind, lang: res.lang, translated: res.translated.length, data: res.data
  });
  console.log('шов: ' + inst.seam + ' -> ' + inst.artifact +
    (inst.seam === 'inplace-pck' ? ' (оригинал: ' + inst.backup + ')' : '') +
    ' (' + Math.round(inst.bytes / 1048576) + 'MB, ' + ((Date.now() - t1) / 1000).toFixed(1) + 'с)');

  // 5. Верификация: переведённый ресурс читается из артефакта и совпадает с data.
  let chk = null, chkEntry = null;
  try {
    chk = godot.openPck(inst.seam === 'main-pack' ? inst.artifact : pckPath);
    chkEntry = chk.read(entry);
  } catch (e) { console.error('VERIFICATION FAIL: артефакт не читается: ' + e.message); process.exit(1); }
  if (!chkEntry) { console.error('VERIFICATION FAIL: ресурс не читается из артефакта'); process.exit(1); }
  if (Buffer.isBuffer(res.data) && !chkEntry.equals(res.data)) {
    console.error('VERIFICATION FAIL: содержимое ресурса в артефакте не совпало с переведённым');
    process.exit(1);
  }
  console.log('верификация: переведённый ресурс читается из артефакта (' + chkEntry.length + 'B)');
  console.log('project.binary в паке: ' + (chk.has('project.binary') || chk.has('project.godot')));
  console.log('записей в паке: ' + chk.entries.length + ' (оригинал: ' + pk.entries.length + ')');
  if (chk.entries.length !== pk.entries.length) { console.error('VERIFICATION FAIL: число записей не совпало'); process.exit(1); }
  console.log('OK: перевод готов — ' + (inst.seam === 'main-pack'
    ? 'запуск через /api/launch подхватит его (--main-pack).'
    : 'запуск подхватит его без аргументов (оригинальный .pck переписан; откат = ' + inst.backup + ').'));
}

main().catch(e => { console.error('ошибка: ' + (e && e.message || e)); process.exit(1); });
