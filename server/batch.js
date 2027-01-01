'use strict';
// ============================================================
// OpenTranslator — пакетный перевод (batch).
//
// Очередь игр: каждая обрабатывается последовательно, шагами:
//   1. backupSaves  — бэкап сохранений перед экспериментами;
//   2. хуки         — установка хуков движка (MV/RGSS/Ren'Py/NW.js);
//   3. документ     — импорт ManualTransFile*.json в кэш trs
//                     (документ уже содержит переводы — без движка);
//   4. пред-перевод — прогрев кэша trs строками сценария per engine:
//        krkr   — перевод .ks-сценария (логика /api/krkr/translate:
//                 loose data/*.ks на месте или data.xp3 → ot-tr/);
//        mv/mz  — CJK-строки из www/data/*.json → translateForGame;
//        renpy  — CJK-строки диалогов из game/*.rpy → translateForGame;
//        прочие — хук переводит на лету (документ уже импортирован);
//   5. запуск       — launchGame с env-мостом OT_BRIDGE (опция
//                     launch; RGSS — через плеер mkxp-z);
//   6. hook-hello   — ожидание «hello» от хука игры (реестр сервера +
//                     маркер-файл в папке игры; таймаут не фатален).
//
// Пред-перевод идёт ДО запуска: игра открывается с уже прогретым
// кэшем, и хук не ждёт движок на первых же репликах.
//
// deps внедряются (см. конструктор) — тесты подставляют mock translate
// и mock launch. Zero deps: только fs/path + ./scn.
// ============================================================
const fs = require('fs');
const path = require('path');
const scn = require('./scn');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Опции очереди по умолчанию: enqueue() сбрасывает их к дефолтам на
// каждый запуск — раньше opts (launch, limit, concurrency) протекали
// из одного /api/batch/start в следующий.
const DEFAULT_OPTS = { launch: true, limit: 40, maxStrings: 1000, helloTimeoutMs: 15000 };
const MAX_FINISHED_ITEMS = 100; // сколько завершённых позиций храним в статусе

// Оригинал — CJK (хирагана/катакана/канзи). Уже переведённое (кириллица)
// не шлём: фанпаки с RU в базе .ks/.json иначе «перевода» не найдут.
const CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿]/;
const CYR = /[Ѐ-ӿ]/;

function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}

// Имена движков из inventory.json → ключи стратегий пред-перевода.
function normEngine(e) {
  const s = String(e || '').toLowerCase();
  if (!s) return '';
  if (s === 'mv' || s === 'rpgmv' || s === 'rpgmz') return 'mv';
  if (s === 'krkr' || s === 'krkrz' || s === 'kag3') return 'krkr';
  if (s === 'renpy') return 'renpy';
  if (s === 'rgss' || s === 'rpgmxp' || s === 'rpgvx' || s === 'rpgvxa' || s === 'rpgmvxa') return 'rgss';
  return s;
}

// Детект движка по папке игры (маркеры те же, что в launch.js):
//   mv    — index.html + js/rmmz_objects.js (www/ или плоская MZ);
//   renpy — renpy/ или game/script.rpy;
//   rgss  — Data/*.rvdata2|rxdata;
//   krkr  — data.xp3 или data/**/*.ks;
//   other — всё остальное (хук переводит на лету).
function detectEngine(gameExe) {
  const root = path.dirname(String(gameExe || ''));
  for (const cand of [path.join(root, 'www'), root]) {
    if (fs.existsSync(path.join(cand, 'index.html')) &&
        (fs.existsSync(path.join(cand, 'js', 'rmmz_objects.js')) ||
         fs.existsSync(path.join(cand, 'js', 'rmmv_objects.js')) ||
         fs.existsSync(path.join(cand, 'js', 'rpg_objects.js')))) return 'mv';
  }
  if (fs.existsSync(path.join(root, 'renpy')) ||
      fs.existsSync(path.join(root, 'game', 'script.rpy'))) return 'renpy';
  try {
    if (fs.readdirSync(path.join(root, 'Data')).some(f => /\.(rvdata2?|rxdata)$/i.test(f))) return 'rgss';
  } catch (e) { /* нет Data/ */ }
  if (fs.existsSync(path.join(root, 'data.xp3'))) return 'krkr';
  if (scn.findKsFiles(path.join(root, 'data'), 1).length) return 'krkr';
  // Wolf RPG: Data.wolf / data-wolf + маркеры движка.
  try {
    const wolfLib = require('./wolf');
    if (wolfLib.detectWolf(gameExe)) return 'wolf';
  } catch (e) { /* wolf не читается */ }
  return 'other';
}

// 0.89 QA: строки из JS-плагинов и скриптов (журналы квестов, книги предметов,
// встроенные сообщения плагинов). Раньше экстрактор читал только data/*.json,
// поэтому plugins.js и js/plugins/*.js в автоперевод не попадали.
function collectJsStrings(text, out, seen, cap, enMode) {
  const src = String(text || '');
  const re = /'(?:[^'\\\r\n]|\\.)*'|"(?:[^"\\\r\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (out.length >= cap) return;
    let v = m[0].slice(1, -1);
    if (v.indexOf('\\') >= 0) {
      v = v.replace(/\\n/g, ' ').replace(/\\t/g, ' ').replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    const t = v.trim();
    if (t.length < 2 || t.length > 600) continue;
    if (enMode) {
      if (t.length < 4 || CJK.test(t) || CYR.test(t) || seen.has(t)) continue;
      if (!/[A-Za-z]{2,}/.test(t) || !/\s/.test(t) || /^[a-z0-9_\/.\\-]+$/i.test(t)) continue;
      if (/[{}();=<>\[\];]/.test(t)) continue; // код, а не текст интерфейса
    } else if (!CJK.test(t) || CYR.test(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
}

// Собирает CJK-строки из data-JSON MV/MZ (www/data/*.json; MZ — data/*.json).
// «Сценарий» MV лежит в JSON-данных (реплики событий, тексты команд);
// уже-переведённые (кириллица) и короткие строки пропускаем, дедупим,
// cap — лимит строк на игру (защита от гигантских сценариев).
function extractMvStrings(gameDir, cap, enMode) {
  const out = [];
  const seen = new Set();
  const dirs = [path.join(gameDir, 'www', 'data'), path.join(gameDir, 'data')];
  for (const dir of dirs) {
    if (out.length >= cap) break;
    let files;
    try { files = fs.readdirSync(dir); } catch (e) { continue; }
    for (const f of files) {
      if (out.length >= cap) break;
      if (!/\.json$/i.test(f)) continue;
      let doc;
      try { doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { continue; }
      (function walk(v) {
        if (out.length >= cap) return;
        if (typeof v === 'string') {
          const t = v.trim();
          if (enMode) {
            if (t.length < 4 || t.length > 600 || CJK.test(t) || CYR.test(t) || seen.has(t)) return;
            if (!/[A-Za-z]{2,}/.test(t) || !/\s/.test(t) || /^[a-z0-9_\/.\\-]+$/i.test(t)) return;
          } else if (t.length < 2 || !CJK.test(t) || CYR.test(t) || seen.has(t)) return;
          seen.add(t);
          out.push(t);
        } else if (Array.isArray(v)) {
          for (const x of v) walk(x);
        } else if (v && typeof v === 'object') {
          for (const k of Object.keys(v)) walk(v[k]);
        }
      })(doc);
    }
    if (out.length) break; // www/data приоритетнее (MZ-раскладка — запасной путь)
  }
  // 0.89 QA: JS-плагины и скрипты (plugins.js, js/plugins/*.js, js/*.js).
  {
    const jsDirs = [path.join(gameDir, 'www', 'js'), path.join(gameDir, 'js')];
    for (const jd of jsDirs) {
      if (out.length >= cap) break;
      let ents = [];
      try { ents = fs.readdirSync(jd, { withFileTypes: true }); } catch (e) { continue; }
      const pj = path.join(jd, 'plugins.js');
      if (fs.existsSync(pj)) {
        try { collectJsStrings(fs.readFileSync(pj, 'utf8'), out, seen, cap, enMode); } catch (e) { /* noop */ }
      }
      const files = [];
      for (const e of ents) {
        if (e.isFile() && /\.js$/i.test(e.name) && e.name !== 'plugins.js' && !/^ot_hook/i.test(e.name)) files.push(path.join(jd, e.name));
      }
      try {
        for (const f of fs.readdirSync(path.join(jd, 'plugins'))) if (/\.js$/i.test(f)) files.push(path.join(jd, 'plugins', f));
      } catch (e) { /* нет каталога plugins */ }
      for (const f of files) {
        if (out.length >= cap) break;
        try { collectJsStrings(fs.readFileSync(f, 'utf8'), out, seen, cap, enMode); } catch (e) { /* noop */ }
      }
      if (out.length) break;
    }
  }
  if (!enMode && out.length < 5) {
    // EN-фолбэк только для англоязычных игр: EN-строк должно быть на порядок больше.
    const en = extractMvStrings(gameDir, cap, true);
    if (en.length >= 10 && en.length > out.length * 8) return en;
  }
  return out;
}

// Собирает CJK-строки диалогов Ren'Py из game/*.rpy (реплики вида
//   e "текст" / "текст"). Двойные кавычки, минимальный разэкранинг
// (\\n → перевод строки). Интерполяции [name] не раскрываем — их хук
// переводит на лету; статические реплики прогреваем заранее.
function extractRenpyStrings(gameDir, cap) {
  const out = [];
  const seen = new Set();
  const files = [];
  const rpycFiles = [];
  (function walk(d, depth) {
    if (files.length >= 300 || depth > 3) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (files.length >= 300) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.rpy$/i.test(e.name) && !/^ot_hook/i.test(e.name)) files.push(p);
      else if (/\.rpyc$/i.test(e.name) && rpycFiles.length < 300) rpycFiles.push(p);
    }
  })(path.join(gameDir, 'game'), 0);
  for (const f of files) {
    if (out.length >= cap) break;
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
    for (const ln of text.split(/\r?\n/)) {
      if (out.length >= cap) break;
      const t = ln.trim();
      if (!t || t.charAt(0) === '#') continue; // пустые и комментарии
      const found = ln.match(/"((?:[^"\\]|\\.)*)"/g);
      if (!found) continue;
      for (const q of found) {
        let s = q.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        if (s.trim().length < 2 || !CJK.test(s) || CYR.test(s) || seen.has(s)) continue;
        seen.add(s);
        out.push(s);
      }
    }
  }
  if (out.length >= 5) return out; // CJK-игра — остальное не нужно
  // --- EN-фолбэк: англоязычные игры (CJK-строк нет) — текстовые строки в кавычках.
  const enOut = [];
  const seenEn = new Set();
  for (const f of files) {
    if (enOut.length >= cap) break;
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
    for (const ln of text.split(/\r?\n/)) {
      if (enOut.length >= cap) break;
      const t = ln.trim();
      if (!t || t.charAt(0) === '#') continue;
      const found = ln.match(/"((?:[^"\\]|\\.)*)"/g);
      if (!found) continue;
      for (const q of found) {
        const v = q.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
        if (v.length < 4 || v.length > 600) continue;
        if (CJK.test(v) || CYR.test(v)) continue;
        if (!/[A-Za-z]{2,}/.test(v) || !/\s/.test(v)) continue;
        if (/^[a-z0-9_\/.\\-]+$/i.test(v)) continue;
        if (seen.has(v) || seenEn.has(v)) continue;
        seenEn.add(v); enOut.push(v);
      }
    }
  }
  if (enOut.length >= 10 && enOut.length > out.length * 8) { out.length = 0; for (const x of enOut) out.push(x); }
  if (out.length >= 5) return out;
  // --- скомпилированный .rpyc на диске (исходных .rpy нет)
  try {
    const rpa0 = require('./rpa.js');
    const cjkC = [], enC = [], seenC = new Set();
    for (const f of rpycFiles) {
      let strs = [];
      try { strs = rpa0.rpycStrings(fs.readFileSync(f)); } catch (e) { continue; }
      for (const t of strs) {
        const v = String(t || '').trim();
        if (v.length < 2 || v.length > 600 || seenC.has(v)) continue;
        if (CJK.test(v)) { if (!CYR.test(v) && cjkC.length < cap) { seenC.add(v); cjkC.push(v); } }
        else if (v.length >= 4 && /[A-Za-z]{2,}/.test(v) && /\s/.test(v) && !CYR.test(v) && !/^[a-z0-9_\/.\\-]+$/i.test(v) && !/[(){};=:]/.test(v) && !/^(persistent|renpy|store|config|im|gui|audio|ui|preferences|group|layeredimage)\b/.test(v) && enC.length < cap) { enC.push(v); }
      }
    }
    if (cjkC.length >= 5) { out.length = 0; for (const x of cjkC) out.push(x); return out; }
    if (cjkC.length > out.length) { out.length = 0; for (const x of cjkC) out.push(x); }
    if (out.length < 5 && enC.length >= 10 && enC.length > out.length * 8) { out.length = 0; for (const x of enC) out.push(x); }
  } catch (e) { /* нет rpyc */ }
  if (out.length >= 5) return out;
  // --- archive.rpa (*.rpyc): сценарий лежит в архиве, а не в .rpy.
  try {
    const rpa = require('./rpa.js');
    const r1 = rpa.rpaDialogueStrings(gameDir, cap, 'cjk');
    if (r1.length > out.length) { out.length = 0; for (const x of r1) out.push(x); }
    if (out.length < 5) {
      const r2 = rpa.rpaDialogueStrings(gameDir, cap, 'en');
      if (r2.length >= 10 && r2.length > out.length * 8) { out.length = 0; for (const x of r2) out.push(x); }
    }
  } catch (e) { /* rpa нет/битый */ }
  return out;
}

// Собирает CJK-строки из .rvdata2/.rxdata (RGSS XP/VX/VXAce). Формат —
// Ruby marshal: строки лежат сырым UTF-8 (проверено на реальных играх
// inventory: Fiona — «フィーネ顔グラフィック01» и т.п.). Декодим буфер
// целиком как utf8 (lossy — бинарный мусор станет U+FFFD) и ищем в
// декодированной строке непрерывные CJK-последовательности. Без парсера
// marshal это надёжно. Кириллицу (переведённые фанпаки) пропускаем.
function extractRgssStrings(gameDir, cap) {
  const out = [];
  const seen = new Set();
  const dataDir = path.join(gameDir, 'Data');
  let files;
  try { files = fs.readdirSync(dataDir); } catch (e) { return out; }
  files.sort();
  for (const f of files) {
    if (out.length >= cap) break;
    if (!/\.(rvdata2?|rxdata)$/i.test(f)) continue;
    let buf;
    try { buf = fs.readFileSync(path.join(dataDir, f)); } catch (e) { continue; }
    const s = buf.toString('utf8');
    // Имплементация: CJK-символ + продолжение (CJK, полноширинная
    // пунктуация, печатный ASCII — имена типов вроде «…グラフィック01»).
    const re = /([\u3040-\u30ff\u4e00-\u9fff][\u3040-\u30ff\u4e00-\u9fff\u3000-\u303f\uff01-\uff5e\u0020-\u007e]{1,})/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      if (out.length >= cap) break;
      const t = m[1];
      if (t.length < 2 || CYR.test(t) || seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

class BatchRunner {
  // deps: {
  //   config,                      // Config (fromLang/toLang/engine)
  //   translateForGame(text, from, to, exe, engine),
  //   backupSaves(exe),            // → path|null
  //   installHooks(exe),           // → {mv, renpy, nw, rgss, rgssGameRoot}
  //   importTrsDoc(exe),           // → число записей документа
  //   generateBat(exe),
  //   launchGame(exe, hooksInfo),  // → pid|undefined
  // }
  constructor(deps) {
    this.deps = deps || {};
    this.items = [];          // очередь игр
    this.running = false;
    this.stopRequested = false;
    this.hellos = new Map();  // normExe → ts hook-hello (реестр сервера)
    this.opts = Object.assign({}, DEFAULT_OPTS);
  }

  // Оставить в очереди не больше MAX_FINISHED_ITEMS завершённых позиций
  // (длинные сессии с сотнями игр не копят статус без предела).
  prune() {
    const fin = this.items.filter(i => i.status !== 'queued' && i.status !== 'running');
    if (fin.length <= MAX_FINISHED_ITEMS) return 0;
    const drop = new Set(fin.slice(0, fin.length - MAX_FINISHED_ITEMS));
    this.items = this.items.filter(i => !drop.has(i));
    return drop.size;
  }

  // Отмена очереди: текущая игра доходит до ближайшей границы шага и
  // останавливается (status 'stopped'), ждущие — сразу 'cancelled'.
  stop() {
    this.stopRequested = true;
    let cancelled = 0;
    for (const it of this.items) {
      if (it.status === 'queued') { it.status = 'cancelled'; cancelled++; }
    }
    return { ok: true, stopping: this.running, cancelled: cancelled };
  }

  // Очистить завершённые/отменённые позиции из статуса.
  clear() {
    const before = this.items.length;
    this.items = this.items.filter(i => i.status === 'queued' || i.status === 'running');
    return { ok: true, removed: before - this.items.length };
  }

  // Вызывается эндпоинтом /api/hook/hello: игра поздоровалась.
  hello(exe) {
    this.hellos.set(normExe(exe), Date.now());
  }

  // Поставить игры в очередь и запустить обработку в фоне.
  // games: [exe-строка | {exe, name?, engine?}].
  enqueue(games, opts) {
    // Опции — на этот запуск: дефолты + переданные (раньше накапливались).
    this.opts = Object.assign({}, DEFAULT_OPTS);
    // 0.87-фикс (аудит): если очередь уже крутится, stopRequested не сбрасываем —
    // иначе «Стоп», нажатый перед enqueue, переставал действовать для идущего
    // цикла (новый запуск после останова — когда running уже false — сбрасывает).
    if (!this.running) this.stopRequested = false;
    if (opts) {
      for (const k of Object.keys(opts)) {
        // '__proto__'/constructor из JSON-тела не должны менять прототип opts.
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (opts[k] !== undefined && opts[k] !== null) this.opts[k] = opts[k];
      }
    }
    this.prune();
    let added = 0;
    for (const g of Array.isArray(games) ? games : []) {
      const exe = typeof g === 'string' ? g : (g && g.exe);
      if (!exe) continue;
      this.items.push({
        exe: String(exe),
        name: (g && g.name) || path.basename(String(exe)),
        engine: normEngine(g && g.engine),
        status: 'queued',
        step: '',
        steps: {},
        error: null,
        startedAt: 0,
        finishedAt: 0
      });
      added++;
    }
    this.kick();
    return { ok: true, added: added, queued: this.items.filter(i => i.status === 'queued').length };
  }

  kick() {
    if (this.running) return;
    this.running = true;
    const self = this;
    const finish = () => {
      self.running = false;
      // Гонка: пока очередь draining'илась, новый enqueue мог добавить
      // игры — перезапускаем цикл, пока есть queued.
      // 0.87-фикс: после «Стоп» не перезапускаемся (иначе loop→return→finish
      // зацикливался бы на stopRequested при наличии queued).
      if (!self.stopRequested && self.items.some(i => i.status === 'queued')) self.kick();
    };
    Promise.resolve().then(() => self.loop()).catch(() => { }).then(finish);
  }

  async loop() {
    for (; ;) {
      if (this.stopRequested) return;
      const item = this.items.find(i => i.status === 'queued');
      if (!item) return;
      await this.processItem(item);
    }
  }

  // Состояние очереди для GET /api/batch/status.
  status() {
    const cur = this.items.find(i => i.status === 'running');
    return {
      running: this.running,
      stopping: this.stopRequested,
      current: cur ? { exe: cur.exe, name: cur.name, step: cur.step } : null,
      items: this.items.map(i => ({
        exe: i.exe, name: i.name, engine: i.engine, status: i.status, step: i.step,
        steps: i.steps, error: i.error, startedAt: i.startedAt, finishedAt: i.finishedAt,
        progress: i.progress || null
      }))
    };
  }

  // Ожидание hook-hello: реестр сервера (hello вызвал /api/hook/hello)
  // или свежий маркер-файл ot_hook_ok.json в папке игры (хук мог
  // поздороваться на другой порт/раньше). Таймаут не фатален.
  async waitHello(exe, sinceTs) {
    const timeout = Number(this.opts.helloTimeoutMs) || 15000;
    const deadline = Date.now() + timeout;
    const marker = path.join(path.dirname(String(exe)), 'ot_hook_ok.json');
    while (Date.now() < deadline) {
      const t = this.hellos.get(normExe(exe));
      if (t && t >= sinceTs - 2000) return true;
      try {
        if (fs.statSync(marker).mtimeMs >= sinceTs - 2000) return true;
      } catch (e) { /* маркера нет */ }
      await sleep(250);
    }
    return false;
  }

  // Прогон строк через translateForGame (прогрев кэша trs по exe).
  // Параллельно (opts.concurrency, по умолчанию 8) — последовательный
  // прогон тысяч строк по одной тянулся часами; onProgress отдаёт
  // {done,total} для процента выполнения.
  async warmStrings(strings, exe, onProgress) {
    const from = this.deps.resolveFromLang ? this.deps.resolveFromLang(exe) : this.deps.config.get('fromLang');
    const to = this.deps.config.get('toLang');
    const conc = Math.max(1, Number(this.opts.concurrency) || 8);
    const total = strings.length;
    // Пакетный путь: google-пачки по 25 строк одним запросом (в 10-50 раз быстрее).
    if (this.deps.translateBatch && this.deps.config.get('engine') === 'google') {
      const CH = 25;
      const workers = Math.max(1, Math.min(conc, 6));
      let translated = 0, cached = 0, errors = 0, done = 0, idx0 = 0;
      const tickB = (n) => { done += n; if (onProgress) { try { onProgress({ done: done, total: total }); } catch (e) { } } };
      const workerB = async () => {
        // 0.87: кооперативная отмена — POST /api/batch/stop прерывает прогрев
        // между чанками (раньше ждали весь warmStrings до конца).
        while (idx0 < total && !this.stopRequested) {
          const start = idx0; idx0 += CH;
          const chunk = strings.slice(start, start + CH);
          if (!chunk.length) return;
          try {
            const res = await this.deps.translateBatch(chunk, from, to, exe);
            for (const r of res || []) {
              if (r && r.error) errors++; else if (r && r.cached) cached++; else translated++;
            }
          } catch (e) { errors += chunk.length; }
          tickB(chunk.length);
        }
      };
      await Promise.all(Array.from({ length: workers }, workerB));
      if (this.deps.flushBatch) { try { this.deps.flushBatch(); } catch (e) { } }
      if (!translated && !cached && errors) throw new Error('движок недоступен: ' + errors + ' ошибок');
      return { strings: total, translated: translated, cached: cached, errors: errors };
    }
    let translated = 0, cached = 0, errors = 0, done = 0, idx = 0;
    const tick = () => { done++; if (onProgress) { try { onProgress({ done: done, total: total }); } catch (e) { /* noop */ } } };
    const worker = async () => {
      while (idx < total && !this.stopRequested) {
        const s = strings[idx++];
        try {
          const r = await this.deps.translateForGame(s, from, to, exe, null);
          if (r && r.cached) cached++; else translated++;
        } catch (e) { errors++; }
        tick();
      }
    };
    // 0.87: не больше 8 параллельных запросов на не-google движок (лимиты/429).
    await Promise.all(Array.from({ length: Math.min(conc, 8, Math.max(1, total)) }, worker));
    // Движок лёг целиком (ни одного перевода/кэша) — сообщаем loudly.
    if (!translated && !cached && errors) throw new Error('движок недоступен: ' + errors + ' ошибок');
    return { strings: total, translated: translated, cached: cached, errors: errors };
  }

  // Пред-перевод строк сценария/документа per engine (прогрев кэша trs).
  async pretranslate(item) {
    const d = this.deps;
    const exe = item.exe;
    // Стартовый детект языка игры (per-game override fromLang).
    if (d.ensureGameLangForExe) { try { d.ensureGameLangForExe(exe); } catch (e) { /* noop */ } }
    const from = d.resolveFromLang ? d.resolveFromLang(exe) : d.config.get('fromLang');
    const to = d.config.get('toLang');
    const gameDir = path.dirname(exe);
    const eng = item.engine || detectEngine(exe);
    item.engine = eng;
    const trFn = async (t) => {
      const r = await d.translateForGame(t, from, to, exe, null);
      return r.translated;
    };
    if (eng === 'krkr') {
      // Логика /api/krkr/translate: loose .ks на месте или xp3 → ot-tr/.
      const res = await scn.translateKrkrGame(gameDir, trFn, { limit: this.opts.limit });
      const errs = (res.results || []).filter(r => r.error).length;
      return { engine: 'krkr', via: res.via, scanned: res.scanned, changed: res.changed, errors: errs };
    }
    const prog = (pr) => { item.progress = pr; };
    if (eng === 'mv') {
      return Object.assign({ engine: 'mv' },
        await this.warmStrings(extractMvStrings(gameDir, this.opts.maxStrings), exe, prog));
    }
    if (eng === 'rgss') {
      // RGSS (XP/VX/VXAce): строки лежат в Data/*.rvdata2|.rxdata (marshal,
      // UTF-8) — сканируем и прогреваем кэш; хук потом отвечает из кэша мгновенно.
      return Object.assign({ engine: 'rgss' },
        await this.warmStrings(extractRgssStrings(gameDir, this.opts.maxStrings), exe, prog));
    }
    if (eng === 'renpy') {
      return Object.assign({ engine: 'renpy' },
        await this.warmStrings(extractRenpyStrings(gameDir, this.opts.maxStrings), exe, prog));
    }
    // rgss/nw/other: хук переводит на лету; прогрев = документ (шаг doc).
    return { engine: eng, note: 'хук переводит на лету; документ импортирован' };
  }

  async processItem(item) {
    const d = this.deps;
    // Граница шага после stop(): текущая игра останавливается чисто
    // (status 'stopped'), а не продолжает до конца очереди.
    const cancelled = () => {
      if (!this.stopRequested) return false;
      item.status = 'stopped';
      item.step = '';
      item.finishedAt = Date.now();
      return true;
    };
    if (this.stopRequested) { item.status = 'cancelled'; item.finishedAt = Date.now(); return; }
    item.status = 'running';
    item.step = '';
    item.startedAt = Date.now();
    const exe = item.exe;
    try {
      if (!fs.existsSync(exe)) throw new Error('exe не найден: ' + exe);

      // 1. Бэкап сохранений (не фатален: игры без сейвов — null).
      item.step = 'backup';
      try {
        const dst = d.backupSaves(exe);
        item.steps.backup = dst ? { ok: true, dir: dst } : { ok: true, note: 'сейвов нет' };
      } catch (e) { item.steps.backup = { error: String(e && e.message || e) }; }
      if (cancelled()) return;

      // 2. Хуки движка (те же детекты, что в /api/launch).
      item.step = 'hooks';
      try { item.steps.hooks = d.installHooks(exe); }
      catch (e) { item.steps.hooks = { error: String(e && e.message || e) }; }
      if (cancelled()) return;

      // 3. Импорт документа ManualTransFile*.json → кэш trs (без движка).
      item.step = 'doc';
      try { item.steps.doc = { imported: d.importTrsDoc(exe) || 0 }; }
      catch (e) { item.steps.doc = { error: String(e && e.message || e) }; }
      if (cancelled()) return;

      // 4. Пред-перевод (прогрев кэша) — ДО запуска: игра откроется
      //    с готовыми переводами, хук не ждёт движок на первых репликах.
      item.step = 'translate';
      try { item.steps.translate = await this.pretranslate(item); }
      catch (e) { item.steps.translate = { error: String(e && e.message || e) }; }
      if (cancelled()) return;

      // 5. Запуск через launchGame с env-мостом (OT_BRIDGE) — опция.
      let launched = false;
      if (this.opts.launch !== false) {
        item.step = 'launch';
        try {
          try { d.generateBat(exe); } catch (e) { /* read-only диск */ }
          const pid = d.launchGame(exe, item.steps.hooks || {});
          item.steps.launch = pid ? { ok: true, pid: pid } : { ok: true, note: 'pid неизвестен' };
          launched = !!pid;
        } catch (e) { item.steps.launch = { error: String(e && e.message || e) }; }

      // 6. Ожидание hook-hello (таймаут не фатален — продолжаем).
        if (launched && !cancelled()) {
          item.step = 'hello';
          const ok = await this.waitHello(exe, item.startedAt);
          item.steps.hello = ok ? { ok: true } : { ok: false, note: 'таймаут hook-hello' };
        }
      } else {
        item.steps.launch = { skipped: true };
        item.steps.hello = { skipped: true };
      }

      item.status = 'done';
    } catch (e) {
      item.status = 'error';
      item.error = String(e && e.message || e);
    }
    item.step = '';
    item.finishedAt = Date.now();
  }
}

module.exports = { BatchRunner, detectEngine, extractMvStrings, extractRenpyStrings, extractRgssStrings, normEngine };