'use strict';
// ============================================================
// OpenTranslator — UE4SS-шов: рантайм-перевод UE5-виджетов.
//
// Путь B (см. hooks/ue/README.md §8): UE4SS v4 (MIT) + Lua-мод
// OtHook перехватывает текст UMG-виджетов на лету и гоняет его
// через мост POST /api/game/translate. UE4SS Lua не имеет сокетов,
// поэтому канал — file-IPC (две append-onlyочки, паттерн DRGTranslate):
//   <ipcDir>/to_bridge.txt  игра -> сервер ("TR\t<текст>" / "HELLO")
//   <ipcDir>/to_game.txt    сервер -> игра ("RES\t<orig>\t<перевод>")
// Мост-вотчер живёт в процессе сервера (startUe4ssBridge) и переводит
// через собственный /api/game/translate (кэш по gameExe в data/trs).
//
// Установка (installUe4ssHook): вендор-дерево hooks/ue/ue4ss/
// (dwmapi.dll + ue4ss/) копируется в каталог shipping-exe игры
// (<proj>/Binaries/Win64/) — прокси-DLL подменяется загрузчиком
// системы. Идемпотентно: DLL копируются при размере-расхождении,
// мод + mods.txt — при каждом запуске.
//
// Ноль зависимостей: fs/path/http (+ detectUnreal из server/ue).
// ============================================================
const fs = require('fs');
const path = require('path');
const http = require('http');
const { detectUnreal } = require('./ue');

const VENDOR_DIR = path.join(__dirname, '..', 'hooks', 'ue', 'ue4ss');

// --- каталоги ----------------------------------------------------------------

// Каталог shipping-exe: рядом с ним лежат прокси-DLL и ue4ss/.
// Раскладка: <proj>/Content/Paks => <proj>/Binaries/Win64.
function findShippingDir(gameExe, det) {
  const candidates = [];
  if (det && det.paksDir) {
    const proj = path.dirname(path.dirname(det.paksDir)); // <proj>
    candidates.push(path.join(proj, 'Binaries', 'Win64'));
  }
  // BFS от каталога exe (вложенные раскладки, как в detectUnreal)
  const exeDir = path.dirname(gameExe);
  const queue = [exeDir];
  let depth = 0;
  while (queue.length && depth < 4) {
    const next = [];
    for (const d of queue) {
      candidates.push(d);
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { continue; }
      for (const e of entries) {
        if (e.isDirectory()) next.push(path.join(d, e.name));
      }
    }
    queue.length = 0;
    queue.push(...next);
    depth++;
  }
  // выбираем каталог, где уже есть shipping-exe или Content/Paks
  for (const c of candidates) {
    try {
      if (fs.readdirSync(c).some(f => /-Win64-Shipping\.exe$/i.test(f))) return c;
    } catch (e) { /* нет */ }
  }
  return candidates[0] || exeDir;
}

// file-IPC каталог игры: <gameDir>/ot-tr/ue4ss (конвенция ot-tr).
function ue4ssIpcDir(gameExe) {
  return path.join(path.dirname(gameExe), 'ot-tr', 'ue4ss');
}

// --- установка ----------------------------------------------------------------

function copyTree(src, dst, opts) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      copyTree(s, d, opts);
    } else {
      const force = opts && opts.force;
      let need = force || !fs.existsSync(d);
      if (!force && fs.existsSync(d)) {
        try { need = fs.statSync(s).size !== fs.statSync(d).size; } catch (e2) { need = true; }
      }
      if (need) fs.copyFileSync(s, d);
    }
  }
}

// Ставит UE4SS-рантайм в каталог игры. vendorDir — вендор-дерево (по умолчанию
// hooks/ue/ue4ss). Возвращает {shippingDir, ipcDir} | null.
function installUe4ssHook(gameExe, vendorDir) {
  const vendor = vendorDir || VENDOR_DIR;
  const det = detectUnreal(gameExe);
  if (!det) return null;
  const shippingDir = findShippingDir(gameExe, det);
  if (!fs.existsSync(shippingDir)) return null;
  // 1) прокси-DLL + рантайм (idempotent по размеру)
  copyTree(path.join(vendor, 'ue4ss'), path.join(shippingDir, 'ue4ss'), null);
  const proxySrc = path.join(vendor, 'dwmapi.dll');
  const proxyDst = path.join(shippingDir, 'dwmapi.dll');
  if (fs.existsSync(proxySrc) && (!fs.existsSync(proxyDst) ||
      fs.statSync(proxySrc).size !== fs.statSync(proxyDst).size)) {
    fs.copyFileSync(proxySrc, proxyDst);
  }
  // 2) мод + mods.txt — при каждом запуске (мог измениться)
  const modsDir = path.join(shippingDir, 'ue4ss', 'Mods');
  copyTree(path.join(vendor, 'ue4ss', 'Mods', 'OtHook'),
    path.join(modsDir, 'OtHook'), { force: true });
  const modsTxt = path.join(modsDir, 'mods.txt');
  try {
    let t = fs.readFileSync(modsTxt, 'utf8');
    if (!/^OtHook\s*:\s*1\s*$/m.test(t)) {
      if (!/\n$/.test(t)) t += '\n';
      t += 'OtHook : 1\n';
      fs.writeFileSync(modsTxt, t);
    }
  } catch (e) { /* нет mods.txt — не страшно */ }
  // 3) IPC-каталог
  const ipcDir = ue4ssIpcDir(gameExe);
  fs.mkdirSync(ipcDir, { recursive: true });
  return { shippingDir, ipcDir };
}

// env для запуска игры: OT_UE4SS_DIR (читает Lua-мод).
function ue4ssEnv(gameExe, vendorDir) {
  const inst = installUe4ssHook(gameExe, vendorDir);
  if (!inst) return {};
  return { OT_UE4SS_DIR: inst.ipcDir };
}

// --- мост-вотчер (в процессе сервера) ------------------------------------------

// Переводит одну строку через собственный /api/game/translate.
function bridgeTranslate(port, text, gameExe) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ text, gameExe: gameExe || null });
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/game/translate', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('error', () => resolve(null));
      res.on('end', () => {
        try { resolve(JSON.parse(data).translated || null); }
        catch (e) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(15000, () => { req.destroy(); resolve(null); });
    req.end(body);
  });
}

const esc = (s) => String(s == null ? '' : s)
  .replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
const unesc = (s) => String(s == null ? '' : s).replace(/\\(.)/g, (m, c) => {
  if (c === 't') return '\t';
  if (c === 'n') return '\n';
  if (c === 'r') return '\r';
  return c === '\\' ? '\\' : '\\' + c;
});

// Запускает вотчер IPC-каталога игры. Останавливается, когда gamePid
// умирает (проверка раз в 5с) или по maxMs (по умолчанию 6 часов).
// Возвращает {stop}.
function startUe4ssBridge(gameExe, port, gamePid, maxMs) {
  const ipcDir = ue4ssIpcDir(gameExe);
  const reqPath = path.join(ipcDir, 'to_bridge.txt');
  const resPath = path.join(ipcDir, 'to_game.txt');
  const okPath = path.join(ipcDir, 'ot_hook_ok.json');
  let offset = 0;
  let stopped = false;
  const startedAt = Date.now();
  const limit = maxMs || 6 * 3600 * 1000;

  const tick = () => {
    if (stopped) return;
    // смерть игры => стоп
    if (gamePid) {
      try {
        process.kill(gamePid, 0);
      } catch (e) {
        console.log('[ue4ss-bridge] игра умерла (pid ' + gamePid + ') — стоп');
        stopped = true;
        // Снимаем интервал: иначе вотчер-пустышка тикает каждые 400 мс вечно.
        clearInterval(timer);
        return;
      }
    }
    if (Date.now() - startedAt > limit) { stopped = true; clearInterval(timer); return; }
    let buf;
    try { buf = fs.readFileSync(reqPath); } catch (e) { return; }
    if (buf.length < offset) offset = 0; // файл пересоздан
    if (buf.length <= offset) return;
    // Обрабатываем только завершённые строки (по '\n'): мод может писать
    // файл по частям — недо-строка подождёт следующего тика.
    const chunk = buf.slice(offset).toString('utf8');
    const nl = chunk.lastIndexOf('\n');
    if (nl < 0) return;
    const complete = chunk.slice(0, nl + 1);
    offset += Buffer.byteLength(complete, 'utf8');
    for (let line of complete.split('\n')) {
      line = line.replace(/\r$/, '');
      if (!line) continue;
      if (line === 'HELLO') {
        try {
          fs.writeFileSync(okPath, JSON.stringify({
            ok: true, engine: 'ue4ss', gameExe, at: new Date().toISOString()
          }));
        } catch (e) { /* не пишем */ }
        console.log('[ue4ss-bridge] HELLO от мода (' + gameExe + ')');
        continue;
      }
      const m = line.match(/^TR\t(.*)$/);
      if (!m) continue;
      const src = unesc(m[1]);
      if (!src) continue;
      bridgeTranslate(port, src, gameExe).then((translated) => {
        if (stopped) return;
        const out = translated == null ? src : translated;
        try {
          fs.appendFileSync(resPath, 'RES\t' + esc(src) + '\t' + esc(out) + '\n');
        } catch (e) { /* не пишем */ }
      });
    }
  };

  const timer = setInterval(tick, 400);
  if (timer.unref) timer.unref(); // вотчер не должен держать процесс сервера живым
  tick();
  return {
    stop() { stopped = true; clearInterval(timer); },
    get stopped() { return stopped; }
  };
}

module.exports = { VENDOR_DIR, findShippingDir, ue4ssIpcDir, installUe4ssHook,
  ue4ssEnv, startUe4ssBridge, bridgeTranslate };
