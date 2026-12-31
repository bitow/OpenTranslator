'use strict';
// ============================================================
// OpenTranslator — Godot: доставка перевода в игру (швы A и B).
//
// Шов A (--main-pack): бинарь игры поддерживает path overrides (Godot <= 4.4,
//   4.5+ без disable_path_overrides) → полный репак пака игры с переведённым
//   ресурсом кладём в ot-tr/patch.pck; launch.godotMainPackArgs добавит
//   --main-pack "<patch.pck>".
//
// Шов B (in-place): экспорт-шаблон 4.5+ с disable_path_overrides=yes не
//   принимает --main-pack (main.cpp: «compiled without support for path
//   overrides» → аборт запуска, проверено на 4.7.2). Переписываем САМ
//   оригинальный .pck игры: полный репак с overlay в версии формата оригинала
//   (v1..v4), оригинал — рядом как <pck>.otbak. Аргументы запуска не нужны.
//   Маркер ot-tr/inplace.json + переведённый ресурс ot-tr/inplace.bin дают
//   re-apply при запуске (launch.godotInplaceSeam) и честный откат (restore).
// ============================================================
const fs = require('fs');
const path = require('path');
const godot = require('./godot');
const gw = require('./godotwrite');

// Пути артефактов швов для игры.
function gamePaths(gameExe) {
  const gameDir = path.dirname(gameExe);
  const otDir = path.join(gameDir, 'ot-tr');
  return {
    gameDir,
    otDir,
    patch: path.join(otDir, 'patch.pck'),
    marker: path.join(otDir, 'inplace.json'),
    bin: path.join(otDir, 'inplace.bin')
  };
}

// Какой шов доступен этому бинарю: всегда 'inplace'.
// Раньше для бинарей с path overrides выбирался 'main-pack' (--main-pack),
// но он работает ТОЛЬКО через лаунчер (аргумент запуска): прямой запуск
// exe (ярлык/двойной клик) оставался без перевода. In-place патч
// оригинального .pck (оригинал — .otbak) движок читает при любом запуске,
// поэтому все godot-игры переводятся швом B.
function seamMode(gameExe) {
  return 'inplace';
}

// Установить перевод. info: { entry, kind?, lang?, translated?, data: Buffer }.
// Возвращает { seam, artifact, backup, entry, bytes }.
function install(gameExe, info) {
  const p = gamePaths(gameExe);
  const pckPath = godot.findGamePck(p.gameDir, path.basename(gameExe));
  if (!pckPath) throw new Error('не найден .pck игры');
  if (!info || !info.entry) throw new Error('install: не задан entry');
  const data = Buffer.isBuffer(info.data) ? info.data : Buffer.from(info.data || '');
  const override = { [String(info.entry).toLowerCase()]: data };

  if (seamMode(gameExe) === 'main-pack') {
    const buf = gw.repackPck(pckPath, override);
    fs.mkdirSync(p.otDir, { recursive: true });
    fs.writeFileSync(p.patch, buf);
    return { seam: 'main-pack', artifact: p.patch, backup: null, entry: info.entry, bytes: buf.length };
  }

  // Шов B: in-place. Переведённый ресурс и маркер — в ot-tr/, затем патч пака.
  fs.mkdirSync(p.otDir, { recursive: true });
  fs.writeFileSync(p.bin, data);
  fs.writeFileSync(p.marker, JSON.stringify({
    seam: 'inplace-pck',
    pck: path.basename(pckPath),
    backup: path.basename(gw.inplaceBackupPath(pckPath)),
    entry: info.entry,
    kind: info.kind || null,
    lang: info.lang || null,
    data: path.basename(p.bin),
    translated: info.translated || null,
    at: new Date().toISOString()
  }, null, 1), 'utf8');
  const r = gw.patchPckInPlace(pckPath, override);
  return { seam: 'inplace-pck', artifact: pckPath, backup: r.backup, entry: info.entry, bytes: r.bytes };
}

// Применить in-place шов при запуске: маркер есть, а пак откатан (нет .otbak
// либо ресурс в паке совпадает с бэкапом) → переписываем пак заново из
// ot-tr/inplace.bin. Возвращает true, если патч на месте.
function applyInplace(gameExe) {
  const p = gamePaths(gameExe);
  if (!fs.existsSync(p.marker)) return false;
  let m = null;
  try { m = JSON.parse(fs.readFileSync(p.marker, 'utf8')); } catch (e) { return false; }
  if (!m || m.seam !== 'inplace-pck' || !m.pck || !m.entry) return false;
  // basename: маркер не должен увести чтение/запись за пределы gameDir/ot-tr.
  const pckPath = path.join(p.gameDir, path.basename(String(m.pck)));
  if (!fs.existsSync(pckPath)) return false;
  const otbak = gw.inplaceBackupPath(pckPath);
  if (fs.existsSync(otbak)) {
    // уже применено? (ресурс в паке отличается от бэкапа)
    try {
      const a = godot.openPck(pckPath).read(m.entry);
      const b = godot.openPck(otbak).read(m.entry);
      if (a && b && !a.equals(b)) return true;
    } catch (e) { /* переприменим ниже */ }
  }
  const dataFile = path.join(p.gameDir, 'ot-tr', path.basename(String(m.data || 'inplace.bin')));
  if (!fs.existsSync(dataFile)) return false;
  gw.patchPckInPlace(pckPath, { [String(m.entry).toLowerCase()]: fs.readFileSync(dataFile) });
  return true;
}

// Откат: вернуть оригинальный пак из .otbak, убрать артефакты перевода.
function restore(gameExe) {
  const p = gamePaths(gameExe);
  const out = { restored: false, removed: [] };
  let pckPath = null;
  try { pckPath = godot.findGamePck(p.gameDir, path.basename(gameExe)); } catch (e) { pckPath = null; }
  if (pckPath && fs.existsSync(gw.inplaceBackupPath(pckPath))) out.restored = gw.restorePckInPlace(pckPath);
  for (const f of [p.patch, p.marker, p.bin]) {
    try { if (fs.existsSync(f)) { fs.unlinkSync(f); out.removed.push(path.basename(f)); } } catch (e) { /* noop */ }
  }
  return out;
}

module.exports = { gamePaths, seamMode, install, applyInplace, restore };
