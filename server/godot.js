'use strict';
// ============================================================
// OpenTranslator — Godot: ридер .pck-паков + детект godot-игр.
//
// Формат PCK (сверено с исходниками Godot: core/io/file_access_pack.h,
// PR #105757 «[PCK] Move directory to the end of file» и открытыми
// реализациями — pcklib.py (buckshot-roulette-nx), godot-pck-toolkit):
//   Заголовок (little-endian):
//     u32   magic 'GDPC' (0x43504447, байты 47 44 50 43)
//     u32   версия формата пака (0..4)
//     3×u32 версия движка (major/minor/patch)
//     v2+: u32 flags; u64 fileBase
//     v3+: дополнительно u64 dirOffset (каталог в конце файла)
//     16×u32 reserved (64 байта)
//     итого: v0/v1 — 84 байта, v2 — 96, v3/v4 — 104.
//   Каталог (v0..v2: сразу после заголовка; v3+: по dirOffset):
//     u32 fileCount, затем записи:
//       u32 nameLen + имя (utf8, добито нулями до кратности 4)
//       u64 offset (v2+: относительно fileBase; v0/v1: абсолютный)
//       u64 size
//       16 байт md5 содержимого
//       v2+: u32 fileFlags
//   flags пака:  bit0 PACK_DIR_ENCRYPTED (каталог зашифрован),
//                bit1 PACK_REL_FILEBASE (fileBase относительно начала пака),
//                bit2 PACK_SPARSE_BUNDLE.
//   fileFlags:   bit0 файл зашифрован, bit1 удалён (offset=0,size=0),
//                bit2 delta (патч-пак).
//   Имя пути: до Godot 4.4 с префиксом «res://», далее — относительный.
//
// Вложенный пак в exe: трейлер в конце файла — u64 size + 'GDPC';
// пак начинается на end-12-size (см. findEmbeddedPck).
//
// Шифрование без ключа из exe не читается: зашифрованный каталог —
// ошибка; зашифрованный файл — read() отдаёт сырой шифртекст
// (ключ вкомпилирован в exe; вытаскивает gdsdecomp/GDRETools).
//
// Ноль зависимостей: только fs/path.
// ============================================================
const fs = require('fs');
const path = require('path');

const MAGIC = Buffer.from('GDPC', 'ascii'); // 47 44 50 43
const PACK_DIR_ENCRYPTED = 1 << 0;
const PACK_REL_FILEBASE = 1 << 1;
const PACK_SPARSE_BUNDLE = 1 << 2;
const FILE_ENCRYPTED = 1 << 0;
const FILE_REMOVAL = 1 << 1;
const FILE_DELTA = 1 << 2;

function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; }
// u64 -> Number: игровые паки заведомо < 2^53 байт, точность не теряем
function rd64(buf, pos) { return Number(buf.readBigUInt64LE(pos)); }
function alignUp(n, a) { return Math.ceil(n / a) * a; }

// --- заголовок -------------------------------------------------------------
// Возвращает { version, engine:[maj,min,patch], flags, fileBase, dirOffset,
// headerEnd } — все позиции абсолютные (учитывают start пака в буфере).
function parseHeader(buf, start) {
  start = start || 0;
  if (buf.length < start + 20) throw new Error('godot pck: слишком короткий буфер');
  if (!buf.slice(start, start + 4).equals(MAGIC)) throw new Error('godot pck: bad magic (ожидался GDPC)');
  const version = buf.readUInt32LE(start + 4);
  const engine = [buf.readUInt32LE(start + 8), buf.readUInt32LE(start + 12), buf.readUInt32LE(start + 16)];
  let flags = 0, fileBase = 0, dirOffset = null, headerEnd;
  if (version >= 2) {
    if (buf.length < start + 32) throw new Error('godot pck: обрезан заголовок v2');
    flags = buf.readUInt32LE(start + 20);
    fileBase = rd64(buf, start + 24);
    headerEnd = start + 96;
  } else {
    headerEnd = start + 84; // v0/v1: без flags/fileBase
  }
  if (version >= 3) {
    if (buf.length < start + 40) throw new Error('godot pck: обрезан заголовок v3');
    dirOffset = rd64(buf, start + 32);
    headerEnd = start + 104;
  }
  if (version > 4) throw new Error('godot pck: неподдерживаемая версия пака ' + version);
  return { version, engine, flags, fileBase, dirOffset, headerEnd };
}

// --- каталог ----------------------------------------------------------------
// Читает fileCount + записи из pos; возвращает массив записей (без base).
function parseDirectory(buf, pos, version) {
  if (pos + 4 > buf.length) throw new Error('godot pck: обрезан каталог (нет fileCount)');
  const count = buf.readUInt32LE(pos);
  pos += 4;
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (pos + 4 > buf.length) throw new Error('godot pck: обрезан каталог (запись ' + i + ')');
    const nameLen = buf.readUInt32LE(pos);
    pos += 4;
    if (pos + nameLen > buf.length) throw new Error('godot pck: обрезано имя (запись ' + i + ')');
    // nameLen ВКЛЮЧАЕТ zero-падинг до кратности 4 (Godot pck_packer.cpp:
    // store_32(string_len + pad)), поэтому поле offset идёт сразу за nameLen
    // байтами имени — дополнительное выравнивание не нужно (и вредно: у
    // embedded-паков каталог может начинаться не с кратного 4 offset'а).
    const name = buf.slice(pos, pos + nameLen).toString('utf8').replace(/\0+$/, '');
    pos += nameLen;
    if (pos + 32 > buf.length) throw new Error('godot pck: обрезана запись (запись ' + i + ')');
    const offset = rd64(buf, pos); pos += 8;
    const size = rd64(buf, pos); pos += 8;
    const md5 = buf.slice(pos, pos + 16); pos += 16;
    let fileFlags = 0;
    if (version >= 2) {
      if (pos + 4 > buf.length) throw new Error('godot pck: обрезаны fileFlags (запись ' + i + ')');
      fileFlags = buf.readUInt32LE(pos);
      pos += 4;
    }
    entries.push({ path: name, offset, size, md5, fileFlags });
  }
  return entries;
}

// res://-префикс (Godot <= 4.3) снимаем; бэкслеши -> слеши
function normPath(p) {
  return String(p).replace(/^res:\/\//i, '').replace(/\\/g, '/');
}

// --- открытие пака -----------------------------------------------------------
// src: Buffer или путь к файлу .pck. opts.packStart — смещение пака внутри
// носителя (вложенный пак в exe; standalone — 0).
function openPck(src, opts) {
  opts = opts || {};
  const buf = typeof src === 'string' ? fs.readFileSync(src) : src;
  const packStart = opts.packStart || 0;
  const info = parseHeader(buf, packStart);
  if (info.flags & PACK_DIR_ENCRYPTED) {
    throw new Error('godot pck: каталог зашифрован (нужен ключ из exe; см. gdsdecomp)');
  }
  // v3+: каталог в конце файла по dirOffset (относительно начала пака);
  // v0..v2: каталог сразу после заголовка.
  const dirPos = info.version >= 3 ? packStart + info.dirOffset : info.headerEnd;
  const raw = parseDirectory(buf, dirPos, info.version);

  // Абсолютная база для offset записей:
  //  v2+: fileBase (при PACK_REL_FILEBASE — относительно начала пака,
  //        добавляем packStart); v0/v1: offset уже абсолютный => база 0.
  let base = 0;
  if (info.version >= 2) {
    base = info.fileBase + ((info.flags & PACK_REL_FILEBASE) ? packStart : 0);
  }

  const byPath = new Map();
  const byBase = new Map();
  for (const e of raw) {
    e.path = normPath(e.path);
    e.encrypted = (e.fileFlags & FILE_ENCRYPTED) !== 0;
    e.removed = (e.fileFlags & FILE_REMOVAL) !== 0 || (e.offset === 0 && e.size === 0);
    e.delta = (e.fileFlags & FILE_DELTA) !== 0;
    byPath.set(e.path.toLowerCase(), e);
    const b = path.posix.basename(e.path).toLowerCase();
    if (!byBase.has(b)) byBase.set(b, e); // при коллизиях приоритет у первого
  }

  function find(name) {
    const n = String(name);
    return byPath.get(n.toLowerCase()) ||
           byPath.get(normPath(n).toLowerCase()) ||
           byBase.get(path.posix.basename(n).toLowerCase()) || null;
  }

  function read(name) {
    const e = find(name);
    if (!e || e.removed) return null; // удалённые записи (offset=0) не читаются
    const off = base + e.offset;
    if (off < 0 || off + e.size > buf.length) {
      throw new Error('godot pck: файл вне границ пака: ' + e.path);
    }
    // Зашифрованные файлы — сырой шифртекст (дешифр требует ключ из exe).
    return buf.slice(off, off + e.size);
  }

  return {
    version: info.version,
    engine: info.engine.join('.'),
    flags: info.flags,
    fileBase: info.fileBase,
    dirOffset: info.dirOffset,
    entries: raw,
    names: () => raw.map(e => e.path),
    has: (n) => !!find(n),
    read,
    list: () => raw.map(e => ({
      path: e.path, size: e.size, md5: e.md5.toString('hex'),
      encrypted: e.encrypted, removed: e.removed, delta: e.delta
    })),
    // Извлечь все файлы в каталог dir (структура путей сохраняется).
    extractAll(dir) {
      fs.mkdirSync(dir, { recursive: true });
      const root = path.resolve(dir);
      let n = 0;
      for (const e of raw) {
        if (e.removed) continue;
        const data = read(e.path);
        if (!data) continue;
        // Защита от path traversal: имя из пака ('..', абсолютный путь,
        // диск) не должно вывести запись за пределы dir.
        const dst = path.resolve(root, String(e.path).replace(/^\/+/, ''));
        const rel = path.relative(root, dst);
        if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, data);
        n++;
      }
      return n;
    }
  };
}

// --- вложенный пак в exe -----------------------------------------------------
// Трейлер: последние 12 байт = u64 size + 'GDPC'. Возвращает начало пака
// или -1, если пака нет.
function findEmbeddedPck(buf) {
  if (buf.length < 16) return -1;
  const size = rd64(buf, buf.length - 12);
  if (!buf.slice(buf.length - 4).equals(MAGIC)) return -1;
  const start = buf.length - 12 - size;
  if (start < 0 || start + 4 > buf.length) return -1;
  if (!buf.slice(start, start + 4).equals(MAGIC)) return -1;
  return start;
}

// Есть ли в exe вложенный пак (дешёвая проверка по трейлеру, без чтения всего).
function hasEmbeddedPck(exePath) {
  let fd;
  try {
    fd = fs.openSync(exePath, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < 16) return false;
    const tail = Buffer.alloc(12);
    if (fs.readSync(fd, tail, 0, 12, size - 12) !== 12) return false;
    const packSize = rd64(tail, 0);
    if (!tail.slice(8, 12).equals(MAGIC)) return false;
    if (packSize <= 0 || packSize > size) return false;
    const head = Buffer.alloc(4);
    if (fs.readSync(fd, head, 0, 4, size - 12 - packSize) !== 4) return false;
    return head.equals(MAGIC);
  } catch (e) {
    return false;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) { /* ignore */ } }
  }
}

// --- детект godot-игры -------------------------------------------------------
// Маркер: *.exe в каталоге + (*.pck рядом ИЛИ пак, встроенный в exe).
// Возвращает null, если exe и .pck нет вовсе.
function detectGodotGame(gameDir) {
  let ents;
  try { ents = fs.readdirSync(gameDir, { withFileTypes: true }); } catch (e) { return null; }
  const exes = [], pcks = [];
  for (const e of ents) {
    if (!e.isFile()) continue;
    if (/\.exe$/i.test(e.name)) exes.push(e.name);
    if (/\.pck$/i.test(e.name)) pcks.push(e.name);
  }
  if (!exes.length && !pcks.length) return null;
  const embedded = exes.filter(n => hasEmbeddedPck(path.join(gameDir, n)));
  let mode = 'none';
  if (pcks.length) mode = embedded.length ? 'mixed' : 'sidecar';
  else if (embedded.length) mode = 'embedded';
  return {
    isGodot: exes.length > 0 && (pcks.length > 0 || embedded.length > 0),
    mode, // sidecar | embedded | mixed | none
    exes: exes.map(n => ({ name: n, path: path.join(gameDir, n), embeddedPck: embedded.indexOf(n) >= 0 })),
    pcks: pcks.slice(),
    gameDir
  };
}

// Найти .pck игры: приоритет — пак с именем как у exe (конвенция экспорта
// Godot), иначе самый большой *.pck в каталоге (основной пак больше патча).
function findGamePck(gameDir, exeName) {
  let ents;
  try { ents = fs.readdirSync(gameDir); } catch (e) { return null; }
  const pcks = ents.filter(f => /\.pck$/i.test(f));
  if (!pcks.length) return null;
  if (exeName) {
    const want = String(exeName).replace(/\.exe$/i, '') + '.pck';
    const hit = pcks.find(f => f.toLowerCase() === want.toLowerCase());
    if (hit) return path.join(gameDir, hit);
  }
  let best = null, bestSize = -1;
  for (const f of pcks) {
    try {
      const s = fs.statSync(path.join(gameDir, f)).size;
      if (s > bestSize) { bestSize = s; best = f; }
    } catch (e) { /* пропускаем */ }
  }
  return best ? path.join(gameDir, best) : null;
}

// --- инвентарь ----------------------------------------------------------------
// Инвентарь Ot-Translate (lists/inventory.json): массив записей
// { path, exes[], engine, ... }. Оставить только engine==='godot' и
// проверить диск: есть ли exe + .pck (sidecar или встроенный).
function scanGodotLibrary(inventoryFile) {
  const raw = JSON.parse(fs.readFileSync(inventoryFile, 'utf8'));
  const list = Array.isArray(raw) ? raw : ((raw && raw.games) || []);
  const out = [];
  for (const g of list) {
    if (!g || String(g.engine || '').toLowerCase() !== 'godot') continue;
    const dir = String(g.path || '').replace(/\\/g, '/');
    const det = detectGodotGame(dir);
    const exes = Array.isArray(g.exes) ? g.exes : [];
    out.push({
      name: g.name || '',
      dir,
      exes: exes.slice(),
      godot: det,
      pckFound: !!(det && det.isGodot),
      pck: (det && det.isGodot) ? findGamePck(dir, exes[0]) : null
    });
  }
  return out;
}

// --- CLI (отладка/живые прогоны, живой сервер не трогает) ----------------------
if (require.main === module) {
  const [cmd, arg1, arg2] = process.argv.slice(2);
  try {
    if (cmd === 'list') {
      const p = openPck(arg1);
      console.log('pck v' + p.version + ' (engine ' + p.engine + '), файлов: ' + p.entries.length);
      for (const e of p.list()) {
        console.log('  ' + e.path + '  ' + e.size +
          (e.encrypted ? '  [encrypted]' : '') + (e.removed ? '  [removed]' : '') + (e.delta ? '  [delta]' : ''));
      }
    } else if (cmd === 'extract') {
      const p = openPck(arg1);
      console.log('извлечено файлов: ' + p.extractAll(arg2));
    } else if (cmd === 'detect') {
      console.log(JSON.stringify(detectGodotGame(arg1), null, 2));
    } else if (cmd === 'scan') {
      const rows = scanGodotLibrary(arg1);
      console.log('godot-игр в инвентаре: ' + rows.length +
        ', с найденным паком: ' + rows.filter(r => r.pckFound).length);
      for (const r of rows) {
        console.log('  ' + (r.pckFound ? 'OK ' : '-- ') + r.name + '  ' + r.dir + (r.pck ? '  -> ' + r.pck : ''));
      }
    } else {
      console.log('использование:\n' +
        '  node server/godot.js list <файл.pck>\n' +
        '  node server/godot.js extract <файл.pck> <каталог>\n' +
        '  node server/godot.js detect <каталог игры>\n' +
        '  node server/godot.js scan <inventory.json>');
    }
  } catch (e) {
    console.error('ошибка: ' + e.message);
    process.exit(1);
  }
}

module.exports = {
  openPck,
  parseHeader,
  findEmbeddedPck,
  hasEmbeddedPck,
  detectGodotGame,
  findGamePck,
  scanGodotLibrary,
  MAGIC,
  PACK_DIR_ENCRYPTED,
  PACK_REL_FILEBASE,
  PACK_SPARSE_BUNDLE,
  FILE_ENCRYPTED,
  FILE_REMOVAL,
  FILE_DELTA
};
