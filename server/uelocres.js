'use strict';
// ============================================================
// OpenTranslator — Unreal Engine: кодек .locres (FTextLocalizationResource,
// ). Формат сверен по исходникам UE4.27 (Engine/Source/Runtime/Core/
// Private/Internationalization/TextLocalizationResource.cpp) и живому файлу
// TestGame en/Game.locres (v3, stored в pakchunk0-Windows.pak).
//
// Раскладка (little-endian):
//   [v1+] Magic 16B = GUID 7574140E-4A67-FC03-4A15-909DC3377F1B
//         (байты: 0e 14 74 75 67 4a 03 fc 4a 15 90 9d c3 37 7f 1b)
//   [v1+] Version u8: 0=Legacy 1=Compact 2=Optimized_CRC32 3=CityHash64_UTF16
//   [v1+] stringArrayOffset i64 (абсолютный; -1 => таблицы нет)
//   [v2+] entriesCount u32
//   namespaceCount u32, затем на каждый namespace:
//     [v2+] nsHash u32 (сырые байты — копируем как есть)
//     FString name; keyCount u32; на каждый ключ:
//       [v2+] keyHash u32 (сырые); FString key; [v2+] sourceStringHash u32;
//       [v1+] stringIndex i32 (индекс в таблицу) | [v0] inline FString value
//   Таблица строк (по stringArrayOffset):
//     count u32; на строку: [v1] FString value | [v2+] FString value + i32 refCount
//
// Перевод = замена значений в таблице (v1+) или inline (v0); ключи, хэши и
// индексы сохраняются байт-в-байт => UE не требует пересчёта хэшей (они для
// быстрого поиска, а не для целостности). FString: Len>0 => ANSI (включая NUL),
// Len<0 => UTF-16LE (включая NUL) — пишем UTF-16 для не-ASCII (кириллица).
//
// Ноль зависимостей: только Buffer (+ readFString из server/ue.js).
// ============================================================
const { readFString } = require('./ue');

const LOCRES_MAGIC = Buffer.from('0e147475674a03fc4a15909dc3377f1b', 'hex');

// --- примитивы ----------------------------------------------------------------

function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v | 0, 0); return b; }

// FString: ASCII => ANSI (положительная длина, включая NUL); иначе UTF-16LE.
function writeFString(s) {
  if (/^[\x20-\x7e]*$/.test(String(s))) {
    const b = Buffer.from(String(s), 'latin1');
    const out = Buffer.alloc(4 + b.length + 1);
    out.writeInt32LE(b.length + 1, 0);
    b.copy(out, 4);
    return out;
  }
  const units = [];
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    if (cp > 0xffff) { const v = cp - 0x10000; units.push(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff)); }
    else units.push(cp);
  }
  const out = Buffer.alloc(4 + units.length * 2 + 2);
  out.writeInt32LE(-(units.length + 1), 0);
  units.forEach((u, i) => out.writeUInt16LE(u, 4 + i * 2));
  return out;
}

// --- парсинг -------------------------------------------------------------------

// Разбирает .locres в модель, пригодную для сериализации обратно:
// { version, hasMagic, entriesCount, namespaces:[{nameHash:Buffer|null, name,
//   keys:[{keyHash:Buffer|null, key, sourceStringHash:Buffer|null,
//          stringIndex:number|null, value:string|null}]}],
//   table:[{value, refCount:number|null}]|null, tableOffset }
// value у ключей v1+ подставляется из таблицы (для удобства перевода).
function parseLocres(buf) {
  const hasMagic = buf.length >= 17 && buf.slice(0, 16).equals(LOCRES_MAGIC);
  let pos = 0;
  let version = 0;
  let tableOffset = -1;
  let entriesCount = null;
  if (hasMagic) {
    version = buf[16];
    pos = 17;
    tableOffset = Number(buf.readBigInt64LE(pos)); pos += 8;
    if (version >= 2) { entriesCount = buf.readUInt32LE(pos); pos += 4; }
  }
  const nsCount = buf.readUInt32LE(pos); pos += 4;
  const namespaces = [];
  for (let i = 0; i < nsCount; i++) {
    let nameHash = null;
    if (version >= 2) { nameHash = Buffer.from(buf.slice(pos, pos + 4)); pos += 4; }
    const name = readFString(buf, pos); pos = name.pos;
    const keyCount = buf.readUInt32LE(pos); pos += 4;
    const keys = [];
    for (let j = 0; j < keyCount; j++) {
      let keyHash = null;
      if (version >= 2) { keyHash = Buffer.from(buf.slice(pos, pos + 4)); pos += 4; }
      const key = readFString(buf, pos); pos = key.pos;
      // : SourceStringHash (u32) есть во всех версиях .locres (в т.ч. v0/v1):
      // читаем всегда, иначе v0/v1 съезжают на 4 байта.
      const ssh = Buffer.from(buf.slice(pos, pos + 4)); pos += 4;
      let stringIndex = null;
      let value = null;
      if (version >= 1) { stringIndex = buf.readInt32LE(pos); pos += 4; }
      else { const v = readFString(buf, pos); pos = v.pos; value = v.value; } // v0: inline
      keys.push({ keyHash, key: key.value, sourceStringHash: ssh, stringIndex, value });
    }
    namespaces.push({ nameHash, name: name.value, keys });
  }
  // Таблица строк
  let table = null;
  if (hasMagic && version >= 1 && tableOffset >= 0 && tableOffset < buf.length) {
    table = [];
    let p = tableOffset;
    const count = buf.readUInt32LE(p); p += 4;
    for (let i = 0; i < count; i++) {
      const v = readFString(buf, p); p = v.pos;
      let refCount = null;
      if (version >= 2) { refCount = buf.readInt32LE(p); p += 4; }
      table.push({ value: v.value, refCount });
    }
  }
  // Значения ключей v1+ через таблицу
  if (table) {
    for (const ns of namespaces) {
      for (const k of ns.keys) {
        if (k.stringIndex != null && k.stringIndex >= 0 && k.stringIndex < table.length) {
          k.value = table[k.stringIndex].value;
        }
      }
    }
  }
  return { version, hasMagic, entriesCount, namespaces, table, tableOffset };
}

// --- сериализация ---------------------------------------------------------------

// Собирает .locres из модели (после замены value в таблице/ключей).
// Заголовок v1+: magic + version + placeholder offset + [entriesCount];
// offset таблицы патчится после расчёта (таблица — в конце файла).
function serializeLocres(doc) {
  const versioned = doc.hasMagic && doc.version >= 1;
  const nsParts = [];
  for (const ns of doc.namespaces) {
    if (ns.nameHash) nsParts.push(ns.nameHash);
    nsParts.push(writeFString(ns.name));
    nsParts.push(u32(ns.keys.length));
    for (const k of ns.keys) {
      if (k.keyHash) nsParts.push(k.keyHash);
      nsParts.push(writeFString(k.key));
      if (k.sourceStringHash) nsParts.push(k.sourceStringHash);
      if (versioned) nsParts.push(i32(k.stringIndex == null ? -1 : k.stringIndex));
      else nsParts.push(writeFString(k.value == null ? '' : k.value)); // v0: inline
    }
  }
  const nsBuf = Buffer.concat(nsParts);
  let tableBuf = null;
  if (doc.table) {
    const tp = [u32(doc.table.length)];
    for (const s of doc.table) {
      tp.push(writeFString(s.value));
      if (doc.version >= 2) tp.push(i32(s.refCount == null ? 1 : s.refCount));
    }
    tableBuf = Buffer.concat(tp);
  }
  if (!versioned) return Buffer.concat([nsBuf, tableBuf || Buffer.alloc(0)]);
  const head = [LOCRES_MAGIC, Buffer.from([doc.version]), Buffer.alloc(8)];
  if (doc.version >= 2) {
    const total = doc.namespaces.reduce((s, ns) => s + ns.keys.length, 0);
    head.push(u32(doc.entriesCount == null ? total : doc.entriesCount));
  }
  head.push(u32(doc.namespaces.length));
  const headBuf = Buffer.concat(head);
  const tableOffset = headBuf.length + nsBuf.length;
  headBuf.writeBigInt64LE(BigInt(tableOffset), 17); // offset таблицы (после magic+version)
  return Buffer.concat([headBuf, nsBuf, tableBuf || Buffer.alloc(0)]);
}

// --- перевод ---------------------------------------------------------------------

// Переводит .locres: trFn(text) => string|null (null/бросок => оригинал).
// Дедупликация по значению; limit — потолок переводов (дальше оригиналы).
// Возвращает { buf, changed, translated }.
async function translateLocres(buf, trFn, opts) {
  const o = opts || {};
  const limit = o.limit == null ? Infinity : Number(o.limit);
  const doc = parseLocres(buf);
  const cache = new Map();
  let translatedCount = 0;
  let changed = 0;
  const tr = async (text) => {
    if (!text) return text;
    if (cache.has(text)) return cache.get(text);
    if (translatedCount >= limit) return text; // потолок — оригинал
    let out;
    try { out = await trFn(text); } catch (e) { out = null; }
    if (out == null || out === text) { cache.set(text, text); return text; }
    translatedCount++;
    cache.set(text, out);
    return out;
  };
  if (doc.table) {
    for (const s of doc.table) {
      const nv = await tr(s.value);
      if (nv !== s.value) { s.value = nv; changed++; }
    }
  } else {
    // v0 (Legacy): inline-значения
    for (const ns of doc.namespaces) {
      for (const k of ns.keys) {
        if (k.value != null) {
          const nv = await tr(k.value);
          if (nv !== k.value) { k.value = nv; changed++; }
        }
      }
    }
  }
  if (!changed) return { buf, changed: 0, translated: 0 };
  return { buf: serializeLocres(doc), changed, translated: translatedCount };
}

module.exports = { LOCRES_MAGIC, writeFString, parseLocres, serializeLocres, translateLocres };