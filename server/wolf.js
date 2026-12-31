'use strict';
// ============================================================
// OpenTranslator — Wolf RPG Maker (WOLF RPGエディター).
//
// 1) Детект wolf-игры по структуре каталога (detectWolf).
// 2) Примитивы DXArchive — формата .wolf-архивов (заголовок,
//    вывод XOR-ключа, расшифровка) — фундамент для распаковки.
// 3) Скелет хука (installWolfHook) — рабочий каталог перевода
//    + маркер жизни (игра нативная, игрового хук-скрипта у Wolf нет).
//
// Шов перевода (data-level, подробнее — hooks/wolf/README.md):
//   Wolf RPG Maker — нативный C++ рантайм (DXLib). Внешнего
//   скриптового слоя нет (ни TJS, как у KAG3, ни Ruby/JS), поэтому
//   открытый шов = подмена ресурсов:
//     a) распаковать Data.wolf (DXArchive) -> Data/ loose;
//     b) перевести строки в Data/BasicData/*.dat и Data/MapData/*.mps;
//     c) переупаковать Data.wolf ЛИБО отдать loose Data/ и отложить
//        архив (Data.wolf -> Data.wolf.otbak): движок читает loose,
//        когда архива нет (так делают translation-патчи chamber-game,
//        GameUpdate/UberWolf, LinguaGacha).
//   Оригинал делает то же самое, но на рантайме: wolfHook.dll
//   (MinHook) внедряется inject.exe'ом в рантайм-копию игры и применяет
//   TrsData.bin через getStrsJson/applyTrs по WebSocket. Открытый
//   эквивалент — data-level конвейер выше (нативный DLL-хук — позже).
// ============================================================
const fs = require('fs');
const path = require('path');

// ------------------------------------------------------------
// CRC32 (стандартный, полином 0xEDB88320) — нужен для вывода
// XOR-ключа DXArchive VER8 (алгоритм KeyCreate оригинала).
// Свой, а не zlib.crc32: тот появился только в Node 20.15+,
// а проект целит в Node >= 18.
// ------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// ------------------------------------------------------------
// Ключи DXArchive (.wolf).
//
// VER5/VER6 (WOLF RPGエディター 1.x–2.2x): архив шифруется raw
// 12-байтным XOR-ключом целиком (в т.ч. заголовок — магия "DX"
// тоже зашифрована: первые байты 83 5d cc 7d ^ C7 05 CA 7D = "DX").
// VER8 (2.255+, WolfPro): ключ — строка, из неё KeyCreate выводит
// 7-байтный XOR-ключ (CRC32 чётных/нечётных байт строки).
// Источники: xentax.spektr.name (DX Archive), WolfDec main.cpp,
// popupie/wolftools. У части игр ключ свой (per-game) — таблица
// стартовая, рантайм-ридер должен перебирать варианты.
// ------------------------------------------------------------
const WOLF_KEYS = {
  // raw 12-байтные XOR-ключи (VER5/VER6):
  raw_v1xx:  Buffer.from('0F53E13E04371217600F53E1', 'hex'), // 1.01–2.02a
  raw_v210:  Buffer.from('4CD92AB7289BAC073E77EC4C', 'hex'), // 2.10
  raw_v220:  Buffer.from('C705CA7D8DE3DEF1D90C85F4', 'hex'), // 2.20–2.24 ("8P@(rO!p;s5")
  // строки ключей (VER8 -> deriveWolfKey):
  str_v2255: 'WLFRPrO!p(;s5((8P@((UFWlu$#5(=',               // 2.255+ (v8)
  str_default: 'DXLIBARC',                                    // дефолтный ключ DXLib
  str_8p: '8P@(rO!p;s5',                                      // 2.20–2.24 (строка)
};

// Режимные ключи VER8 с cryptVersion != 0 (Wolf 3.x, НЕ modern encryption).
// Источник: popupie/wolftools src/constants.mjs (DX8_MODES). Ключ — буфер,
// из него deriveWolfKey выводит 7-байтный XOR (как из строки).
// modern encryption (cryptVersion >= 331, алгоритм «wolf», AES-CTR) —
// пока не поддерживается (отдельный порт wolf-crypt).
const WOLF_MODE_KEYS = {
  // 3.00–3.139 (cryptVersion 0x12c = 300), algorithm dx8, 40 байт:
  v300: Buffer.from('0f53e13e8eb541915216 55ae34c98f79592f596b95199b1b359a2fdec97c1296c314b50f53e13e8e'.replace(/ /g, ''), 'hex'),
  // 3.14–3.30 (cryptVersion 0x13a = 314), algorithm dx8, 44 байта:
  v314: Buffer.from('31f90136a3e38d3c7bc37d25ad6328191bf78e6cc4e5e27682ea4fed61dae0445bb6463b06d5ceb67858d07c82', 'hex'),
};

// Вывод 7-байтного XOR-ключа из строки ключа (VER8, KeyCreate).
// CRC32 по байтам с чётными индексами -> 4 байта, по нечётным -> 3 байта.
// Проверено: 'WLFRPrO!p(;s5((8P@((UFWlu$#5(=' -> 56F06CA787CF0E (xentax).
function deriveWolfKey(keyString) {
  let src = Buffer.isBuffer(keyString) ? keyString : Buffer.from(String(keyString), 'latin1');
  // Оригинал (KeyCreate) и wolftools: ключ короче 4 байт допадает
  // дефолтной строкой 'DXLIBARC' — иначе CRC32 вырождается.
  if (src.length < 4) src = Buffer.concat([src, Buffer.from('DXLIBARC', 'latin1')]);
  const even = [];
  const odd = [];
  for (let i = 0; i < src.length; i++) (i % 2 === 0 ? even : odd).push(src[i]);
  const c0 = crc32(Buffer.from(even));
  const c1 = crc32(Buffer.from(odd));
  const key = Buffer.alloc(7);
  key.writeUInt32LE(c0, 0);
  key[4] = c1 & 0xFF;
  key[5] = (c1 >>> 8) & 0xFF;
  key[6] = (c1 >>> 16) & 0xFF;
  return key;
}

// XOR-расшифровка Region с циклическим ключом, старт с позиции `position`.
// Position нужен: DXArchive шифрует данные файла со сдвигом фазы ключа
// (у оригинала позиция = DataSize файла — см. KeyConvFileRead в DXArchive.cpp).
function xorWolf(buf, key, position) {
  if (!key || !key.length) return Buffer.from(buf);
  const out = Buffer.from(buf);
  const pos = (position | 0) % key.length;
  for (let i = 0; i < out.length; i++) out[i] ^= key[(pos + i) % key.length];
  return out;
}

// ------------------------------------------------------------
// Заголовок DXArchive (DARC_HEAD, pack 1, 64 байта):
//   u16 magic('DX'=0x5844) | u16 version | u32 headSize |
//   u64 dataStart | u64 fnTable | u64 fileTable(rel) | u64 dirTable(rel) |
//   u32 codePage | u32 flags | u8 huffKB | u8[15] reserve
// VER6: заголовок 48 байт (codePage — u64 на смещении 40).
// flags: bit0 = NO_KEY (без шифра), bit1 = NO_HEAD_PRESS (заголовок
// без сжатия); биты 16+ = cryptVersion (modern encryption / WolfPro).
// ------------------------------------------------------------
function readWolfHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 48) throw new Error('DX: короткий заголовок');
  if (buf.readUInt16LE(0) !== 0x5844) throw new Error('DX: не DX-архив (магия)');
  const version = buf.readUInt16LE(2);
  const head = {
    version: version,
    headSize: buf.readUInt32LE(4),
    dataStart: Number(buf.readBigUInt64LE(8)),
    fnTable: Number(buf.readBigUInt64LE(16)),
    fileTable: Number(buf.readBigUInt64LE(24)),
    dirTable: Number(buf.readBigUInt64LE(32)),
    codePage: buf.readUInt32LE(40),
    flags: 0,
    huffKB: 0,
  };
  if (version >= 8 && buf.length >= 64) {
    head.flags = buf.readUInt32LE(44);
    head.huffKB = buf.readUInt8(48);
  }
  return head;
}

// ------------------------------------------------------------
// Детект wolf-игры по структуре каталога.
// Маркеры (комбинация exe + данных):
//   exe:  Game.exe | GamePro.exe  (рантайм Wolf; GamePro.exe — WolfPro)
//   данные: Data.wolf | Data/*.wolf | GuruguruSMF4.dll
// GuruguruSMF4.dll — аудиомидлвир Wolf (сильный маркер; его нет у
// RPG Maker/Ren'Py). exe сам по себе недостаточен (Game.exe есть и у
// RPG Maker) — поэтому требуем и wolf-маркер данных.
// Понимает вложенные каталоги (inventory "nested": игра может лежать
// в подпапке — проверяем сам каталог и один уровень вложенности).
// Возвращает {gameRoot, exe, layout, archives, guruguru, dataWolf} | null.
// ------------------------------------------------------------
function detectWolf(p) {
  let dir = String(p || '');
  try { if (fs.statSync(dir).isFile()) dir = path.dirname(dir); } catch (e) { return null; }
  if (!dir || !fs.existsSync(dir)) return null;

  // Кандидаты: сам каталог + подпапки первого уровня (nested-раскладка).
  const candidates = [dir];
  try {
    for (const name of fs.readdirSync(dir)) {
      const sub = path.join(dir, name);
      try { if (fs.statSync(sub).isDirectory()) candidates.push(sub); } catch (e) { /* пропуск */ }
    }
  } catch (e) { /* не каталог */ }

  for (const cand of candidates) {
    const info = wolfMarkers(cand);
    if (info) return Object.assign({ gameRoot: cand }, info);
  }
  return null;
}

// Проверка wolf-маркеров в одном каталоге. null — не Wolf.
function wolfMarkers(dir) {
  // exe-маркер рантайма Wolf.
  let exe = null;
  for (const name of ['Game.exe', 'GamePro.exe']) {
    try { if (fs.statSync(path.join(dir, name)).isFile()) { exe = name; break; } } catch (e) { /* нет */ }
  }
  if (!exe) return null;

  // Маркеры данных Wolf.
  const dataWolfPath = path.join(dir, 'Data.wolf');
  const hasDataWolf = fs.existsSync(dataWolfPath);
  const archives = [];
  let layout = hasDataWolf ? 'data-wolf' : null;
  const dataDir = path.join(dir, 'Data');
  try {
    if (fs.statSync(dataDir).isDirectory()) {
      const wolfFiles = fs.readdirSync(dataDir).filter(f => f.toLowerCase().endsWith('.wolf'));
      if (wolfFiles.length) {
        if (!layout) layout = 'data-dir';
        for (const f of wolfFiles) archives.push(path.join('Data', f));
      }
    }
  } catch (e) { /* нет Data/ */ }
  const guruguru = (() => {
    try { return fs.statSync(path.join(dir, 'GuruguruSMF4.dll')).isFile(); } catch (e) { return false; }
  })();

  // Без wolf-данных (архивов/ DLL) — не Wolf (Game.exe+bundle RPG Maker отсев).
  if (!hasDataWolf && !archives.length && !guruguru) return null;
  return { exe: exe, layout: layout || 'loose', archives: archives, guruguru: guruguru, dataWolf: hasDataWolf ? dataWolfPath : null };
}

// Список .wolf-архивов игры (абсолютные пути). Пустой массив, если нет.
function listWolfArchives(gameDir) {
  const info = detectWolf(gameDir);
  if (!info) return [];
  return info.archives.map(rel => path.join(info.gameRoot, rel));
}

// ------------------------------------------------------------
// Скелет хука Wolf (инъекция = подмена ресурсов, data-level шов).
// Игра нативная — игрового хук-скрипта (как .rpy/.js/.rb) у Wolf нет,
// поэтому "хук" на стороне сервера:
//   1) детект wolf-игры;
//   2) рабочий каталог перевода ot-tr/wolf/ (аналог ot-tr/scenario
//      у KAG3) — сюда будущий конвейер положит loose Data/ и переpack;
//   3) маркер жизни ot_wolf.json (сервер пишет сам — как ot_hook_ok).
// Полная распаковка/repack (DXArchive reader: XOR + Huffman + LZ) —
// ; формат и ключи задокументированы в hooks/wolf/README.md.
// Возвращает {gameRoot, workspace, ...info} | null (не Wolf).
// ------------------------------------------------------------
function installWolfHook(gameExe, otDir) {
  const info = detectWolf(gameExe);
  if (!info) return null;
  const gameRoot = info.gameRoot;
  const workspace = path.join(gameRoot, 'ot-tr', 'wolf');
  try { fs.mkdirSync(workspace, { recursive: true }); } catch (e) { /* read-only диск */ }
  const marker = {
    engine: 'wolf',
    exe: gameExe,
    gameRoot: gameRoot,
    layout: info.layout,
    archives: info.archives,
    guruguru: info.guruguru,
    // Шов перевода:
    seam: 'data-level: unpack Data.wolf (DXArchive) -> Data/ loose; перевод строк .dat/.mps; repack ИЛИ loose + rename Data.wolf -> Data.wolf.otbak',
    ts: new Date().toISOString(),
  };
  try { fs.writeFileSync(path.join(workspace, 'ot_wolf.json'), JSON.stringify(marker, null, 2), 'utf8'); } catch (e) { /* без маркера */ }
  return Object.assign({ workspace: workspace }, info);
}

// ------------------------------------------------------------
//  — кодеки DXArchive: Huffman + LZ (порт popupie/wolftools,
// MIT: src/archive/huffman.mjs, src/archive/lz.mjs). Формат описан
// в hooks/wolf/README.md §2 и Hawkynt CompressionWorkbench DXA-ON-DISK.
// ------------------------------------------------------------

// Битовый ридер заголовка Huffman (MSB-first).
function huffBitReader(source) {
  let byteOffset = 0, bitOffset = 0;
  return {
    read(bitCount) {
      if (!Number.isInteger(bitCount) || bitCount < 0 || bitCount > 53) throw new Error('huff: неверное число бит');
      let value = 0;
      for (let i = 0; i < bitCount; i++) {
        if (byteOffset >= source.length) throw new Error('huff: конец потока в заголовке');
        value = value * 2 + ((source[byteOffset] >>> (7 - bitOffset)) & 1);
        bitOffset++;
        if (bitOffset === 8) { byteOffset++; bitOffset = 0; }
      }
      return value;
    },
    bytesRead() { return byteOffset + (bitOffset === 0 ? 0 : 1); },
  };
}

// Заголовок Huffman-потока: [6bit a][size в a+1 битах][6bit b][csize в b+1]
// [256 частот: 3bit w, ширина 2*(w+1), знак, дельта от предыдущей].
function huffParseHeader(source) {
  const bits = huffBitReader(source);
  const originalBits = bits.read(6) + 1;
  const originalSize = bits.read(originalBits);
  const compressedBits = bits.read(6) + 1;
  const compressedSize = bits.read(compressedBits);
  const weights = new Array(256);
  for (let i = 0; i < 256; i++) {
    const bitCount = (bits.read(3) + 1) * 2;
    const minus = bits.read(1) === 1;
    const delta = bits.read(bitCount);
    const prev = i === 0 ? 0 : weights[i - 1];
    weights[i] = (prev + (minus ? -delta : delta)) & 0xffff;
  }
  const headerSize = bits.bytesRead();
  if (headerSize + compressedSize > source.length) throw new Error('huff: поток короче объявленного');
  return { originalSize, compressedSize, weights, headerSize };
}

// Дерево Huffman: 511 узлов (256 leaf + 255 внутренних), корень = 510.
// Повторно объединяем два узла с наименьшим весом (при равенстве —
// с меньшим индексом; второй заменяется только строго более лёгким).
function huffCreateTree(weights) {
  const nodes = Array.from({ length: 511 }, (_, i) => ({
    weight: i < 256 ? weights[i] : 0, parent: -1, children: [-1, -1],
  }));
  let activeCount = 256, nextNode = 256;
  while (activeCount > 1) {
    let first = -1, second = -1, seen = 0;
    for (let i = 0; seen < activeCount; i++) {
      const node = nodes[i];
      if (!node || node.parent !== -1) continue;
      seen++;
      if (first === -1 || nodes[first].weight > node.weight) { second = first; first = i; }
      else if (second === -1 || nodes[second].weight > node.weight) { second = i; }
    }
    if (first === -1 || second === -1 || nextNode >= nodes.length) throw new Error('huff: неверное дерево');
    nodes[nextNode].weight = (nodes[first].weight + nodes[second].weight) >>> 0;
    nodes[nextNode].children = [first, second];
    nodes[first].parent = nextNode;
    nodes[second].parent = nextNode;
    nextNode++;
    activeCount--;
  }
  return nodes;
}

// Huffman-декодер: source — поток (заголовок + данные), expectedSize —
// ожидаемый размер (проверка). Возвращает Buffer.
function decodeHuffman(source, expectedSize) {
  const { originalSize, compressedSize, weights, headerSize } = huffParseHeader(source);
  if (expectedSize !== undefined && originalSize !== expectedSize) {
    throw new Error(`huff: размер ${originalSize} != ожидаемый ${expectedSize}`);
  }
  const output = Buffer.alloc(originalSize);
  if (originalSize === 0) return output;
  const nodes = huffCreateTree(weights);
  const data = source.subarray(headerSize, headerSize + compressedSize);
  let bitPos = 0;
  for (let o = 0; o < output.length; o++) {
    let node = 510; // корень
    while (node > 255) {
      if (bitPos >= data.length * 8) throw new Error('huff: данные кончились раньше срока');
      const branch = (data[bitPos >>> 3] >>> (bitPos & 7)) & 1;
      bitPos++;
      node = nodes[node].children[branch];
      if (node < 0 || node >= nodes.length) throw new Error('huff: неверный путь в дереве');
    }
    output[o] = node;
  }
  return output;
}

// Только заголовок (размеры) — для валидации перед декодом.
function inspectHuffman(source) {
  const { originalSize, compressedSize, headerSize } = huffParseHeader(source);
  return { originalSize, compressedSize, headerSize };
}

// LZ-декодер DXArchive: [u32 destSize][u32 encSize][u8 keyCode][данные].
// keyCode — литеральный байт-«escape»: kk => литерал k; kc => копия.
function decodeLz(source, expectedSize) {
  if (source.length < 9) throw new Error('lz: слишком короткий поток');
  const destinationSize = source.readUInt32LE(0);
  const encodedSize = source.readUInt32LE(4);
  if (encodedSize < 9 || encodedSize > source.length) throw new Error('lz: неверная длина');
  if (expectedSize !== undefined && destinationSize !== expectedSize) {
    throw new Error(`lz: размер ${destinationSize} != ожидаемый ${expectedSize}`);
  }
  const keyCode = source[8];
  const output = Buffer.alloc(destinationSize);
  let sp = 9, op = 0;
  while (sp < encodedSize) {
    const first = source[sp];
    if (first !== keyCode) {
      if (op >= output.length) throw new Error('lz: переполнение');
      output[op++] = first; sp++; continue;
    }
    if (sp + 1 >= encodedSize) throw new Error('lz: обрыв внутри кода копии');
    if (source[sp + 1] === keyCode) {
      if (op >= output.length) throw new Error('lz: переполнение');
      output[op++] = keyCode; sp += 2; continue;
    }
    let code = source[sp + 1];
    if (code > keyCode) code -= 1;
    sp += 2;
    let copyLength = code >>> 3;
    if ((code & 4) !== 0) {
      if (sp >= encodedSize) throw new Error('lz: обрыв внутри длины копии');
      copyLength |= source[sp] << 5; sp++;
    }
    copyLength += 4;
    const indexSize = code & 3;
    if (indexSize === 3 || sp + indexSize >= encodedSize) throw new Error('lz: неверная дистанция');
    let distance = source[sp];
    if (indexSize >= 1) distance |= source[sp + 1] << 8;
    if (indexSize === 2) distance |= source[sp + 2] << 16;
    sp += indexSize + 1;
    distance += 1;
    if (distance > op || op + copyLength > output.length) throw new Error('lz: копия вне диапазона');
    for (let i = 0; i < copyLength; i++) { output[op] = output[op - distance]; op++; }
  }
  if (op !== output.length) throw new Error('lz: поток кончился раньше срока');
  return output;
}

// ------------------------------------------------------------
// readWolfArchive(archivePath, key) — чтение DXArchive (.wolf) в память.
// key: Buffer (12 байт raw для VER5/6; 7 байт для VER8) | string
// (строка ключа для VER8 → deriveWolfKey) | undefined (авто-перебор).
// Возвращает Map<имя, Buffer>. Имя — как в таблице имён (orig-регистр).
// ------------------------------------------------------------
const WOLF_MAX_U64 = 0xFFFFFFFFFFFFFFFFn;

function wolfNormalizeKeyConfig(key) {
  if (key == null) return null;
  if (Buffer.isBuffer(key)) {
    return key.length === 12 ? { type: 'raw', key } : { type: 'str', keyMaterial: key };
  }
  const s = String(key);
  if (/^[0-9a-fA-F]{24}$/.test(s)) return { type: 'raw', key: Buffer.from(s, 'hex') };
  return { type: 'str', keyMaterial: s };
}

// Кандидаты для авто-перебора. Для VER8 выбираем по cryptVersion из
// заголовка (открытый текст): 0 — строковые ключи, 300/314 — режимные
// буферы, >=331 — modern encryption (пока не поддерживаем).
// Для VER5/6 (заголовок шифруется) — raw-ключи.
function wolfKeyCandidates(raw) {
  const configs = [];
  // Sniff: открытый VER8-заголовок?
  if (raw.length >= 64 && raw.readUInt16LE(0) === 0x5844 && raw.readUInt16LE(2) === 8) {
    const flags = raw.readUInt32LE(44);
    const cryptVersion = flags >>> 16;
    if (cryptVersion === 0) {
      configs.push({ type: 'str', keyMaterial: WOLF_KEYS.str_v2255 });
      configs.push({ type: 'str', keyMaterial: WOLF_KEYS.str_default });
      configs.push({ type: 'str', keyMaterial: WOLF_KEYS.str_8p });
    } else if (cryptVersion === 0x12c) {
      configs.push({ type: 'str', keyMaterial: WOLF_MODE_KEYS.v300 });
    } else if (cryptVersion === 0x13a) {
      configs.push({ type: 'str', keyMaterial: WOLF_MODE_KEYS.v314 });
    } else {
      throw new Error(`wolf: modern encryption (cryptVersion=${cryptVersion}, Wolf 3.31+/WolfPro) — не поддерживается`);
    }
    return configs;
  }
  // VER5/6 или зашифрованный заголовок — raw-ключи.
  configs.push({ type: 'raw', key: WOLF_KEYS.raw_v1xx });
  configs.push({ type: 'raw', key: WOLF_KEYS.raw_v210 });
  configs.push({ type: 'raw', key: WOLF_KEYS.raw_v220 });
  return configs;
}

// Чтение одного файла из архива (после decrypt index).
function wolfReadFileData(raw, h, fileKey, entry) {
  const dataPos = h.dataStart + entry.dataAddr;
  const baseSize = entry.pressSize === WOLF_MAX_U64 ? entry.dataSize : Number(entry.pressSize);
  let base;
  if (entry.huffSize !== WOLF_MAX_U64) {
    // Huffman (+ возможно LZ).
    const huffEnc = xorWolf(raw.subarray(dataPos, dataPos + Number(entry.huffSize)), fileKey, entry.dataSize);
    const edgeSize = h.huffKB * 1024;
    const partial = h.huffKB !== 0xff && baseSize > edgeSize * 2;
    if (partial) {
      // Краи (head+tail) сжаты Huffman'ом и склеены в один поток.
      const edges = decodeHuffman(huffEnc, edgeSize * 2);
      const middleSize = baseSize - edgeSize * 2;
      const middleEnc = xorWolf(
        raw.subarray(dataPos + Number(entry.huffSize), dataPos + Number(entry.huffSize) + middleSize),
        fileKey, entry.dataSize + Number(entry.huffSize));
      base = Buffer.alloc(baseSize);
      edges.copy(base, 0, 0, edgeSize);
      middleEnc.copy(base, edgeSize);
      edges.copy(base, edgeSize + middleSize, edgeSize);
    } else {
      base = decodeHuffman(huffEnc, baseSize);
    }
  } else {
    const enc = xorWolf(raw.subarray(dataPos, dataPos + baseSize), fileKey, entry.dataSize);
    base = enc;
  }
  // LZ-декод (если файл LZ-сжат).
  if (entry.pressSize !== WOLF_MAX_U64) return decodeLz(base, entry.dataSize);
  return base;
}

function readWolfArchive(archivePath, key) {
  const raw = fs.readFileSync(archivePath);
  const configs = [];
  const single = wolfNormalizeKeyConfig(key);
  if (single) configs.push(single);
  else configs.push(...wolfKeyCandidates(raw));
  let lastError = null;
  for (const cfg of configs) {
    try {
      const result = wolfReadWithKeyConfig(raw, cfg);
      if (result) return result;
    } catch (e) { lastError = e; }
  }
  throw lastError || new Error('wolf: архив не читается (ключ не подошёл)');
}

function wolfReadWithKeyConfig(raw, cfg) {
  // 1. Заголовок: VER5/6 шифруется raw-ключом; VER8 — открытым текстом
  //    (кроме modern encryption, cryptVersion != 0 — см. wolfKeyCandidates).
  let head;
  if (cfg.type === 'raw') {
    head = xorWolf(raw.subarray(0, 64), cfg.key, 0);
  } else {
    head = raw.subarray(0, 64);
  }
  if (head.readUInt16LE(0) !== 0x5844) return null; // не наш ключ
  const version = head.readUInt16LE(2);
  if (version < 5 || version > 8) return null;
  const headSize = head.readUInt32LE(4);
  const dataStart = Number(head.readBigUInt64LE(8));
  const fnTable = Number(head.readBigUInt64LE(16));
  const fileTableRel = Number(head.readBigUInt64LE(24));
  const dirTableRel = Number(head.readBigUInt64LE(32));
  const codePage = head.readUInt32LE(40);
  const flags = (version >= 8 && raw.length >= 64) ? head.readUInt32LE(44) : 0;
  const huffKB = (version >= 8 && raw.length >= 64) ? head[48] : 0;

  // 2. Индекс: XOR с позиции 0; VER8 без NO_HEAD_PRESS — Huffman+LZ.
  //    keyMaterial — строка ИЛИ буфер (режимные ключи 3.x); deriveWolfKey
  //    принимает оба. Per-file ключ = deriveWolfKey(keyMaterial + UPPERNAME).
  const keyMaterial = cfg.type === 'raw' ? cfg.key : cfg.keyMaterial;
  const archiveKey = cfg.type === 'raw' ? cfg.key : deriveWolfKey(keyMaterial);
  const idxEnc = raw.subarray(fnTable);
  const idxDec = xorWolf(idxEnc, archiveKey, 0);
  let idx;
  if (version < 8 || (flags & 2) !== 0) {
    idx = idxDec; // VER5/6 или NO_HEAD_PRESS: без сжатия
  } else {
    const h = inspectHuffman(idxDec);
    idx = decodeLz(decodeHuffman(idxDec, h.originalSize), headSize);
  }
  if (idx.length !== headSize) throw new Error(`wolf: индекс ${idx.length} != headSize ${headSize}`);
  // Валидация: первая запись fileTable — root (attrs=0x10).
  if (Number(idx.readBigUInt64LE(fileTableRel + 8)) !== 0x10) throw new Error('wolf: root не каталог');

  // 3. Чтение файлов (обход дерева каталогов; per-file ключ включает имена
  //    родительских каталогов — как CreateKeyFileString в DxLib DXArchive).
  const fileTable = idx.subarray(fileTableRel, dirTableRel);
  const dirTable = idx.subarray(dirTableRel);
  const entrySize = version >= 8 ? 72 : 64;
  const dirEntrySize = 32;
  const result = new Map();
  const decoder = codePage === 65001 ? new TextDecoder('utf-8') : new TextDecoder('shift_jis');
  const h = { dataStart, huffKB };
  const matBuf = cfg.type === 'str'
    ? (Buffer.isBuffer(keyMaterial) ? keyMaterial : Buffer.from(String(keyMaterial), 'latin1'))
    : null;

  // Имя из таблицы имён: [packs u16][parity u16][UPPER packs*4][orig packs*4].
  function nameCopies(nameAddr) {
    const packs = idx.readUInt16LE(nameAddr);
    const upperBuf = idx.subarray(nameAddr + 4, nameAddr + 4 + packs * 4);
    const origBuf = idx.subarray(nameAddr + 4 + packs * 4, nameAddr + 4 + packs * 8);
    const cut = (b) => { const n = b.indexOf(0); return b.subarray(0, n >= 0 ? n : b.length); };
    return { upper: Buffer.from(cut(upperBuf)), orig: decoder.decode(cut(origBuf)) };
  }
  function parseDir(dirOff) {
    const de = dirTable.subarray(dirOff, dirOff + dirEntrySize);
    return {
      dirAddr: Number(de.readBigUInt64LE(0)),
      fileCount: Number(de.readBigUInt64LE(16)),
      fileHeadAddr: Number(de.readBigUInt64LE(24)),
    };
  }
  function parseFile(off) {
    const e = fileTable.subarray(off, off + entrySize);
    return {
      nameAddr: Number(e.readBigUInt64LE(0)),
      attrs: Number(e.readBigUInt64LE(8)),
      dataAddr: Number(e.readBigUInt64LE(40)),
      dataSize: Number(e.readBigUInt64LE(48)),
      pressSize: e.readBigUInt64LE(56),
      huffSize: version >= 8 ? e.readBigUInt64LE(64) : WOLF_MAX_U64,
    };
  }

  // Обход дерева. keyChain — upper-имена каталогов от root вниз (keyChain[0]
  // = имя root, пустое); pathChain — orig-имена для относительных путей.
  const visited = new Set();
  function walk(dirOff, keyChain, pathChain) {
    if (visited.has(dirOff)) return;
    visited.add(dirOff);
    const dir = parseDir(dirOff);
    for (let i = 0; i < dir.fileCount; i++) {
      const off = dir.fileHeadAddr + i * entrySize;
      const f = parseFile(off);
      const { upper, orig } = nameCopies(f.nameAddr);
      if (f.attrs & 0x10) {
        // Дочерний каталог: f.dataAddr = offset его записи в dirTable.
        walk(f.dataAddr, keyChain.concat([upper]), pathChain.concat([orig]));
        continue;
      }
      // Файл: per-file ключ = keyMat + UPPERNAME + имена род. каталогов
      // (от близкого к дальнему, без root) — фаза шифра = dataSize (внутри).
      let fileKey = archiveKey;
      if (matBuf) {
        const dirParts = keyChain.slice(1).reverse();
        fileKey = deriveWolfKey(Buffer.concat([matBuf, upper, ...dirParts]));
      }
      const dirs = pathChain.filter(Boolean);
      const relPath = dirs.length ? dirs.join('/') + '/' + orig : orig;
      let data;
      try {
        data = wolfReadFileData(raw, h, fileKey, {
          dataAddr: f.dataAddr, dataSize: f.dataSize, pressSize: f.pressSize, huffSize: f.huffSize,
        });
      } catch (e) {
        data = null; // битый файл — не роняем весь архив
      }
      result.set(relPath, data);
    }
  }
  walk(0, [Buffer.alloc(0)], ['']);
  return result;
}

// ------------------------------------------------------------
//  — data-level перевод .dat/.mps Wolf.
//
// Формат текстовой записи (wolf-rpg-formats common.ksy, t_str/t_str_sjis):
//   [u32 len][байты текста + завершающий 0], где len ВКЛЮЧАЕТ нулевой
//   терминатор. Кодировка текста зависит от version_header файла:
//   v2 (байт 0x00) — Shift-JIS (Wolf2), v3 (байт 0x55) — UTF-8 (Wolf3).
//   У CommonEvent.dat magic = 00 57 00 00 4F 4C, version_header — байт 6.
//
// Для кириллицы (нет в Shift-JIS) переводный .dat конвертируется в UTF-8
// и помечается v3 — рантайм читает текст по version_header файла.
// ------------------------------------------------------------

// Магия CommonEvent.dat /(database).dat: 00 57 00 00 4F 4C ("\.W..OL").
function wolfIsDat(buf) {
  return buf.length >= 6 && buf[0] === 0x00 && buf[1] === 0x57 &&
    buf[2] === 0x00 && buf[3] === 0x00 && buf[4] === 0x4f && buf[5] === 0x4c;
}

// Текстовая кодировка Wolf: .dat с magic 00 57 00 00 4F 4C — version_header
// (байт 6): 0x00 = Shift-JIS (Wolf2/v2), 0x55 = UTF-8 (Wolf3/v3). Файлы без
// заголовка (.mps и пр.) — авто по каждой записи (строгий UTF-8, иначе SJIS).
function wolfTextMode(buf) {
  if (wolfIsDat(buf)) {
    if (buf.length > 6 && buf.readUInt8(6) === 0x55) return 'utf8';
    return 'sjis';
  }
  return 'auto';
}

// Сканирование [u32 len][текст+0] записей. Возвращает [{off, len, text}].
// Запись считается текстовой, если len правдоподобен, байты декодируются
// без replacement-символов и содержат японские иероглифы/кану или печатный
// ASCII (диалоги иногда уже латиницей).
// Печатный ASCII + \n/\r (диалоги уже латиницей). Без regex-эскейпов.
function wolfIsPlainText(s) {
  if (!s) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (!((c >= 0x20 && c <= 0x7e) || c === 0x0a || c === 0x0d)) return false;
  }
  return true;
}
function wolfScanTextRecords(buf, modeOverride) {
  const mode = modeOverride || wolfTextMode(buf);
  const tdSj = new TextDecoder('shift_jis', { fatal: false });
  const tdU8 = new TextDecoder('utf-8', { fatal: false });
  const tdU8Strict = new TextDecoder('utf-8', { fatal: true });
  const jaRe = /[぀-ヿ一-鿿]/;
  function decodeBody(body) {
    if (mode === 'utf8') return tdU8.decode(body);
    if (mode === 'sjis') return tdSj.decode(body);
    // Авто: валидный UTF-8 (Wolf3) → UTF-8, иначе Shift-JIS (Wolf2).
    try {
      const s = tdU8Strict.decode(body);
      if (s && !s.includes(String.fromCharCode(0))) return s;
    } catch (e) { /* не UTF-8 — пробуем SJIS */ }
    return tdSj.decode(body);
  }
  const out = [];
  let off = 0;
  while (off + 4 <= buf.length) {
    const len = buf.readUInt32LE(off);
    if (len >= 2 && len <= 4096 && off + 4 + len <= buf.length) {
      let body = buf.subarray(off + 4, off + 4 + len);
      // len включает завершающий 0 — отрезаем его для декодирования.
      if (body.length && body[body.length - 1] === 0) body = body.subarray(0, -1);
      if (body.length) {
        const text = decodeBody(body);
        // Ложные срабатывания (бинарные области) отсеиваются: внутренний 0
        // в тексте не встречается (0 — терминатор), а вот в случайной
        // паре u32+len -> бинарные байты — да. Плюс требование японского
        // или печатного ASCII.
        if (text && !text.includes('\uFFFD') && !text.includes(String.fromCharCode(0)) &&
            (jaRe.test(text) || wolfIsPlainText(text))) {
          out.push({ off: off, len: len, text: text });
          off += 4 + len; // переходим к следующей записи
          continue;
        }
      }
    }
    off++;
  }
  return out;
}

// Управляющие коды Wolf (\c[2], \cself[5], \self[3], \f[N], \r[..], \n и пр.) —
// не отправляем переводчику, сохраняем как есть (README §3).
const WOLF_CODE_SPLIT = /(\\[A-Za-z]+\[[^\]\n]*\]|\\.)/g;

// Путь к ресурсу (картинка/звук/скрипт) — не переводить: иначе игра
// потеряет файл ('BGM/foo.wav' → 'BGM/перевод.wav').
const WOLF_ASSET_EXT_RE = /\.(png|jpe?g|bmp|gif|webp|wav|ogg|mp3|mid|midi|mps|dat|txt|ini|ttf|otf|dll|exe|json|xml|avi|mp4|webm)$/i;
function wolfIsAssetPath(s) {
  const t = String(s || '').trim();
  if (!t) return false;
  if (!WOLF_ASSET_EXT_RE.test(t)) return false;
  return /[\\/]/.test(t) || !/\s/.test(t);
}

function wolfChunkNeedsTr(c) {
  if (!c || c.trim() === '') return false;
  if (/[\u0400-\u04FF]/.test(c)) return false; // уже переведено (кириллица)
  if (!/[\p{L}\p{N}]/u.test(c)) return false;
  return true;
}

// Перевод текста записи с сохранением управляющих кодов: переводим только
// plain-фрагменты между кодами (если фрагмент не изменился — текст как был).
async function wolfTranslateText(text, translateFn) {
  const parts = String(text).split(WOLF_CODE_SPLIT);
  let changed = false;
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (i % 2 === 1) { out.push(p); continue; } // управляющий код (захват split)
    if (!wolfChunkNeedsTr(p)) { out.push(p); continue; }
    let tr = null;
    try { tr = await translateFn(p); } catch (e) { tr = null; }
    if (typeof tr !== 'string' || !tr.trim() || tr === p) { out.push(p); continue; }
    out.push(tr);
    changed = true;
  }
  return changed ? out.join('') : text;
}

// Общий проход по текстовым записям: находит [u32 len][текст+0], переводит
// каждую (кэш по оригиналу), пишет обратно UTF-8 в том же формате.
// opts.markDatV3 — пометить version_header .dat как v3 (UTF-8).
// Возвращает {buf, changed, translated}.
async function wolfTranslateRecords(buf, translateFn, opts) {
  const o = opts || {};
  const records = wolfScanTextRecords(buf, o.encoding);
  const enc = new TextEncoder();
  const parts = [];
  let pos = 0;
  let translated = 0;
  const cache = new Map(); // оригинал -> перевод (дедупликация)
  for (const r of records) {
    if (r.off < pos) continue; // пересечение с предыдущей — пропуск
    if (r.off > pos) parts.push(buf.subarray(pos, r.off));
    let newText = r.text;
    if (wolfIsAssetPath(r.text)) {
      newText = r.text; // путь к ресурсу — не переводим
    } else if (cache.has(r.text)) {
      newText = cache.get(r.text);
    } else {
      let tr = await wolfTranslateText(r.text, translateFn);
      if (typeof tr !== 'string' || !tr.trim()) tr = r.text;
      cache.set(r.text, tr);
      newText = tr;
    }
    if (newText !== r.text) translated++;
    const encoded = enc.encode(newText); // Uint8Array (не Buffer — .copy нет)
    const rec = Buffer.alloc(4 + encoded.length + 1);
    rec.writeUInt32LE(encoded.length + 1, 0); // len включает нулевой терминатор
    rec.set(encoded, 4);
    rec[rec.length - 1] = 0;
    parts.push(rec);
    pos = r.off + 4 + r.len;
  }
  if (pos < buf.length) parts.push(buf.subarray(pos));
  const out = Buffer.concat(parts);
  // version_header v2->v3 (UTF-8) — только для .dat с верной магией.
  if (o.markDatV3 && wolfIsDat(out) && out.length > 6 && out.readUInt8(6) === 0x00) out.writeUInt8(0x55, 6);
  return { buf: out, changed: translated > 0, translated: translated };
}

// Перевод текстовых записей .dat: translateFn(text) -> Promise<string|null>.
// Все найденные записи перезаписываются в UTF-8 (согласованность v3),
// переводные — переведённым текстом; version_header помечается v3 (0x55),
// если совпала магия .dat. Null/пусто из translateFn — запись только
// конвертируется в UTF-8 (без перевода).
async function wolfTranslateDatBuffer(buf, translateFn) {
  const r = await wolfTranslateRecords(buf, translateFn, { markDatV3: true });
  return r.buf;
}

// Wolf3/WolfPro пишут текст .mps в UTF-8; Wolf2 (.mps без version_header) —
// Shift-JIS. Кириллицу в Shift-JIS не закодировать, а UTF-8 Wolf2-рантайм
// не прочитает, поэтому SJIS-карты не трогаем (ограничение data-level шва).
function wolfBufferIsUtf8(buf) {
  const recs = wolfScanTextRecords(buf);
  const tdStrict = new TextDecoder('utf-8', { fatal: true });
  let validUtf8 = 0, invalid = 0, ascii = 0;
  for (const r of recs) {
    let body = buf.subarray(r.off + 4, r.off + 4 + r.len);
    if (body.length && body[body.length - 1] === 0) body = body.subarray(0, -1);
    let hasHigh = false;
    for (let i = 0; i < body.length; i++) if (body[i] >= 0x80) { hasHigh = true; break; }
    // : чисто ASCII-запись — валидный UTF-8 (раньше пропускалась и карта с
    // английским текстом считалась НЕ-UTF8 и не переводилась).
    if (!hasHigh) { ascii++; continue; }
    try { tdStrict.decode(body); validUtf8++; } catch (e) { invalid++; }
  }
  // Wolf3-карта: реальные японские записи — валидный UTF-8; случайные
  // бинарные «записи» (ложные срабатывания сканера) могут не быть UTF-8,
  // поэтому решает большинство, а не «все записи».
  return (validUtf8 + ascii) > 0 && validUtf8 >= invalid;
}

// Перевод .mps (текст событий карт: реплики/выборы/подписи). Только UTF-8
// (Wolf3+); для SJIS-карт Wolf2 возвращает буфер без изменений.
async function wolfTranslateMpsBuffer(buf, translateFn) {
  if (!wolfBufferIsUtf8(buf)) return buf;
  const r = await wolfTranslateRecords(buf, translateFn, { encoding: 'utf8' });
  return r.buf;
}

function isInsideData(root, p) {
  const base = path.resolve(root);
  const r = path.resolve(p);
  return r === base || r.startsWith(base + path.sep);
}

// Data-level перевод Wolf-игры целиком: все .dat (CommonEvent.dat — реплики
// и выборы; DataBase.dat — имена предметов/навыков/меню; CDataBase.dat —
// команды; Game.dat/SysDatabase.dat — системные строки) + .mps (события
// карт, UTF-8/Wolf3). Loose-файлы пишутся в Data/<путь> поверх архива
// (архив остаётся на месте, копия — .otbak). trFn(text) => Promise<string>.
// opts: { files?: string[] — имена без .dat/.mps, includeMps?: bool }.
// Возвращает {gameRoot, scanned, changed, translated, results} | null.
async function translateWolf(gamePath, trFn, opts) {
  const o = opts || {};
  const info = detectWolf(gamePath);
  if (!info) return null;
  const gameRoot = info.gameRoot;
  const includeMps = o.includeMps !== false;
  const fileNames = (Array.isArray(o.files) && o.files.length)
    ? o.files.map(s => String(s).toLowerCase()) : null;
  const targets = [];
  if (info.layout === 'data-wolf' && info.dataWolf) {
    targets.push({ arch: info.dataWolf, catDir: '' });
  } else {
    for (const rel of info.archives) {
      targets.push({ arch: path.join(gameRoot, rel), catDir: path.basename(rel, '.wolf') });
    }
  }
  const results = [];
  const dataRoot = path.resolve(gameRoot, 'Data');
  let scanned = 0, changedFiles = 0, translatedAll = 0;
  for (const t of targets) {
    // Архив мог уже быть переименован предыдущим прогоном.
    const archPath = fs.existsSync(t.arch) ? t.arch
      : (fs.existsSync(t.arch + '.otbak') ? t.arch + '.otbak' : null);
    if (!archPath) { results.push({ archive: path.relative(gameRoot, t.arch), error: 'архив не найден' }); continue; }
    let map;
    try { map = readWolfArchive(archPath); }
    catch (e) { results.push({ archive: path.relative(gameRoot, t.arch), error: String(e && e.message || e) }); continue; }
    let filesScanned = 0, filesChanged = 0, stringsTranslated = 0;
    for (const [name, buf] of map) {
      if (!buf) continue;
      const base = path.posix.basename(name);
      const isDat = /\.dat$/i.test(base);
      const isMps = /\.mps$/i.test(base);
      if (!isDat && !isMps) continue;
      if (isMps && !includeMps) continue;
      if (fileNames) {
        const stem = base.replace(/\.(dat|mps)$/i, '').toLowerCase();
        if (!fileNames.includes(base.toLowerCase()) && !fileNames.includes(stem)) continue;
      }
      filesScanned++; scanned++;
      let res;
      if (isDat) {
        res = await wolfTranslateRecords(buf, trFn, { markDatV3: true });
      } else {
        if (!wolfBufferIsUtf8(buf)) continue; // SJIS-карта Wolf2: не трогаем
        res = await wolfTranslateRecords(buf, trFn, { encoding: 'utf8' });
      }
      if (!res.translated) continue;
      const looseRel = t.catDir ? (t.catDir + '/' + name) : name;
      const loosePath = path.join(gameRoot, 'Data', looseRel);
      if (!isInsideData(dataRoot, loosePath)) continue; // '..' в имени записи
      fs.mkdirSync(path.dirname(loosePath), { recursive: true });
      fs.writeFileSync(loosePath, res.buf);
      filesChanged++; stringsTranslated += res.translated; translatedAll += res.translated;
    }
    if (filesChanged > 0 && fs.existsSync(t.arch) && !fs.existsSync(t.arch + '.otbak')) {
      try { fs.copyFileSync(t.arch, t.arch + '.otbak'); } catch (e) { /* no-op */ }
    }
    changedFiles += filesChanged;
    if (filesScanned > 0) {
      results.push({
        archive: path.relative(gameRoot, t.arch).split(path.sep).join('/'),
        scanned: filesScanned, files: filesChanged, translated: stringsTranslated,
      });
    }
  }
  return { gameRoot: gameRoot, scanned: scanned, changed: changedFiles, translated: translatedAll, results: results };
}

// ------------------------------------------------------------
//  — шрифты Wolf: Game.dat (Data/BasicData/Game.dat).
// Структура (wolf-rpg-formats game_dat.ksy, проверено на живых играх):
//   [9] магия 00 57 00 00 4F 4C 00 46 4D | [1] version_header
//   | u32 u8_settings_len | u8_settings | u32 string_count |
//   string_count × t_str (u32 len ВКЛЮЧАЯ NUL + байты + NUL)
//   | u32 filesize (== размер файла - 1) | u32 unknown | u16_settings | ...
// Строки (порядок v3, 13 полей): 0 title, 1 serial, 2 encryption_key,
// 3 font_base, 4 font_sub1, 5 font_sub2, 6 font_sub3, 7 starting_hero_graphic,
// 8 game_subtitle, ... (v2 — 9 полей, порядок шрифтов тот же).
// Меняем только 3..6 на ASCII-имя шрифта (не меняя кодировку строк: имя
// Unifont Smooth ASCII, одинаково валидно для UTF-8 v3 и Shift-JIS v2);
// filesize пересчитываем, если исходное поле было корректным.
// ------------------------------------------------------------
const WOLF_GAMEDAT_MAGIC = Buffer.from('005700004f4c00464d', 'hex');

function wolfIsGameDat(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 16 && buf.slice(0, 9).equals(WOLF_GAMEDAT_MAGIC);
}

// Разбор шапки/таблицы строк Game.dat. Возвращает {versionHeader, items,
// stringsEnd} | null. item = { off, len, body }.
function wolfParseGameDat(buf) {
  if (!wolfIsGameDat(buf)) return null;
  const versionHeader = buf[9];
  let p = 10;
  if (p + 4 > buf.length) return null;
  const u8Len = buf.readUInt32LE(p); p += 4;
  if (u8Len > buf.length - p) return null;
  p += u8Len;
  if (p + 4 > buf.length) return null;
  const count = buf.readUInt32LE(p); p += 4;
  if (count < 7 || count > 64) return null;
  const items = [];
  for (let i = 0; i < count; i++) {
    if (p + 4 > buf.length) return null;
    const len = buf.readUInt32LE(p);
    if (len < 1 || p + 4 + len > buf.length) return null;
    items.push({ off: p, len: len, body: buf.slice(p + 4, p + 4 + len - 1) });
    p += 4 + len;
  }
  return { versionHeader: versionHeader, items: items, stringsEnd: p };
}

function wolfGameDatDecode(item, versionHeader) {
  return item.body.toString(versionHeader === 0x55 ? 'utf8' : 'latin1');
}

// Имена шрифтов Game.dat: [font_base, font_sub1, font_sub2, font_sub3].
function wolfGameDatFontNames(buf) {
  const gd = wolfParseGameDat(buf);
  if (!gd) return null;
  return gd.items.slice(3, 7).map((it) => wolfGameDatDecode(it, gd.versionHeader));
}

// Подмена 4 шрифтовых строк Game.dat на family (ASCII). Возвращает
// {buf, changed, names} — names: прежние имена (или null, если не Game.dat).
function wolfPatchGameDatFonts(buf, family) {
  const gd = wolfParseGameDat(buf);
  if (!gd) return { buf: buf, changed: false, names: null };
  family = String(family || '');
  if (!/^[\x20-\x7e]+$/.test(family)) return { buf: buf, changed: false, names: null };
  const enc = Buffer.from(family, 'latin1'); // ASCII == UTF-8 == Shift-JIS
  const old = [];
  const parts = [];
  let pos = 0, changed = false;
  for (let i = 0; i < gd.items.length; i++) {
    const it = gd.items[i];
    if (i < 3 || i > 6) continue;
    const cur = wolfGameDatDecode(it, gd.versionHeader).trim();
    old.push(cur);
    if (cur === family) continue;
    parts.push(buf.slice(pos, it.off));
    const rec = Buffer.alloc(4 + enc.length + 1);
    rec.writeUInt32LE(enc.length + 1, 0);
    enc.copy(rec, 4);
    rec[rec.length - 1] = 0;
    parts.push(rec);
    pos = it.off + 4 + it.len;
    changed = true;
  }
  if (!changed) return { buf: buf, changed: false, names: old };
  parts.push(buf.slice(pos));
  const out = Buffer.from(Buffer.concat(parts));
  // filesize = размер файла - 1 (поле сразу после строк); пересчитываем,
  // только если исходное поле было валидным (не у всех сборок совпадает).
  const oldFs = (gd.stringsEnd + 4 <= buf.length) ? buf.readUInt32LE(gd.stringsEnd) : -1; // : не читаем за границей усечённого Game.dat
  const newEnd = gd.stringsEnd + (out.length - buf.length);
  if (oldFs === buf.length - 1 && newEnd + 4 <= out.length) {
    out.writeUInt32LE(out.length - 1, newEnd);
  }
  return { buf: out, changed: true, names: old };
}

module.exports = {
  // детект и структура
  detectWolf: detectWolf,
  wolfMarkers: wolfMarkers,
  listWolfArchives: listWolfArchives,
  // DXArchive-примитивы
  crc32: crc32,
  deriveWolfKey: deriveWolfKey,
  xorWolf: xorWolf,
  readWolfHeader: readWolfHeader,
  WOLF_KEYS: WOLF_KEYS,
  WOLF_MODE_KEYS: WOLF_MODE_KEYS,
  // : DXArchive reader (Huffman+LZ) + чтение архивов
  decodeHuffman: decodeHuffman,
  inspectHuffman: inspectHuffman,
  decodeLz: decodeLz,
  readWolfArchive: readWolfArchive,
  // : data-level перевод .dat (текстовые записи + v3/UTF-8) и .mps
  wolfIsDat: wolfIsDat,
  wolfTextMode: wolfTextMode,
  wolfScanTextRecords: wolfScanTextRecords,
  wolfIsAssetPath: wolfIsAssetPath,
  wolfTranslateText: wolfTranslateText,
  wolfTranslateRecords: wolfTranslateRecords,
  wolfTranslateDatBuffer: wolfTranslateDatBuffer,
  wolfBufferIsUtf8: wolfBufferIsUtf8,
  wolfTranslateMpsBuffer: wolfTranslateMpsBuffer,
  translateWolf: translateWolf,
  // : шрифты Game.dat
  wolfIsGameDat: wolfIsGameDat,
  wolfParseGameDat: wolfParseGameDat,
  wolfGameDatFontNames: wolfGameDatFontNames,
  wolfPatchGameDatFonts: wolfPatchGameDatFonts,
  // скелет хука
  installWolfHook: installWolfHook,
};