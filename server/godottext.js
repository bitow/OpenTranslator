"use strict";
// ============================================================
// OpenTranslator — Godot: текстовые ресурсы .pck (что переводить).
//
// Godot-игры хранят переводимый текст по-разному; модуль находит его в паке
// и умеет патчить (замена строк на перевод, остальное содержимое не трогаем):
//
//   po          — .po (gettext): msgstr с исходным текстом (ja или иной);
//   translation — .translation (OptimizedTranslation, Godot 4): hash_table /
//                 bucket_table / strings (строки smaz-сжаты, core/string/
//                 optimized_translation.cpp);
//   tscn        — .tscn (текстовая сцена, Godot 3/4): свойства text = "...";
//   gd          — .gd (текстовый GDScript): строковые литералы;
//   gdc         — .gdc (скомпилированный GDScript: GDSC + zstd, формат
//                 GDScriptTokenizerBuffer — таблица констант, вариант STRING);
//   scn         — .scn/.res (бинарный ресурс RSRC, Godot 4): STRING-свойства
//                 text / title / tooltip_text.
//
// Все бинарные форматы — последовательные: строки лежат с префиксом длины,
// абсолютных указателей на них нет, поэтому правка = сплайс (вырезать старые
// байты варианта, вставить новые). Смещения внутренних ресурсов RSRC в
// таблице обновляются (applySplices + offsetFields).
//
// Форматы сверены с исходниками Godot 4.3 (core/io/resource_format_binary.cpp,
// core/io/marshalls.cpp, modules/gdscript/gdscript_tokenizer_buffer.cpp,
// core/string/optimized_translation.cpp, thirdparty/misc/smaz.c).
// Ноль зависимостей: fs/path/zlib(встроенный zstd Node), ./langdetect.
// ============================================================
const zlib = require("zlib");
const { detectLangFromSample } = require("./langdetect");

// ------------------------------------------------------------
// 0. Текстовые эвристики
// ------------------------------------------------------------
const JA_RE = /[\u3040-\u30ff\u4e00-\u9fff]/;
const CYR_RE = /[\u0400-\u04FF]/;
const LAT_RE = /[A-Za-z\u00c0-\u024f]/;

// Короткая UI-подпись (кнопка/пункт меню): "Play", "Options", "Yes", "No",
// "New Game". Для .tscn/.translation/.po это контекстно всегда текст для
// игрока, поэтому там можно принимать и короткие строки (в .gd/.gdc —
// нельзя: там литералы-идентификаторы вроде "short"/"idioma").
function looksLikeUiText(s) {
  if (s.length < 2 || s.length > 40) return false;
  if (!/^[A-Za-z0-9\u00c0-\u024f][A-Za-z0-9\u00c0-\u024f '’.,:;!?&+\-()]*$/.test(s)) return false;
  if (!/[A-Za-z\u00c0-\u024f]{2,}/.test(s)) return false;
  if (!/^[A-Z\u00c0-\u00de]/.test(s) && !/\s/.test(s)) return false;   // строчное одиночное слово — не подпись
  return true;
}

// Похоже ли на фразу для перевода (а не на путь/идентификатор).
// ui=true — контекст UI-ресурса (.tscn text=, .translation, .po): короткие
// подписи кнопок/меню тоже кандидаты.
function looksLikeText(s, ui) {
  s = String(s == null ? "" : s).trim();
  if (s.length > 4000) return false;
  if (/^(res|user):\/\//i.test(s)) return false;         // ресурсный путь
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return false;   // URL
  if (CYR_RE.test(s)) return false;                       // уже переведено
  if (JA_RE.test(s)) return s.length >= 2;                // японский: пробелы не нужны, 2+ знака
  if (ui && looksLikeUiText(s)) return true;              // короткая UI-подпись (en/es/…)
  if (s.length < 8) return false;
  if (!/\s/.test(s)) return false;                        // иначе требуем пробел (фраза)
  if (!LAT_RE.test(s)) return false;                      // должны быть буквы
  return true;
}

// «Сильная» строка — похожа на фразу для игрока (а не debug-сообщение/имя):
// 3+ слова, либо 2+ слова длиной от 28 символов; для японского — от 6 знаков.
function strongText(s) {
  s = String(s || "").trim();
  if (JA_RE.test(s)) return s.length >= 6;
  const words = s.split(/\s+/).filter((w) => /[A-Za-z\u00c0-\u024f]{2,}/.test(w));
  return words.length >= 3 || (words.length >= 2 && s.length >= 28);
}
// Признаки предложения: длина от 20 и терминальная пунктуация.
function sentenceLike(s) {
  return s.length >= 20 && /[.!?]/.test(s);
}
// Порядок кандидатов: сначала «сильные» фразы, затем по длине (длинные тексты
// информативнее для проверки перевода, чем короткие UI-подписи).
function sortCandidates(items) {
  return items.slice().sort((a, b) => {
    const sa = strongText(a.text) ? 1 : 0, sb = strongText(b.text) ? 1 : 0;
    return (sb - sa) || (b.text.length - a.text.length);
  });
}

// Язык исходника по выборке строк (для выбора from в переводчике).
function guessLang(strings) {
  const sample = (strings || []).slice(0, 60).join("\n");
  try {
    const l = detectLangFromSample([sample]);
    if (l) return l;
  } catch (e) { /* нет langdetect — ниже фолбэк */ }
  if (JA_RE.test(sample)) return "ja";
  if (CYR_RE.test(sample)) return "ru";
  return "en";
}

// ------------------------------------------------------------
// 1. smaz (только распаковка: для записи новые строки кладём как есть —
//    ридер OptimizedTranslation при comp_size == uncomp_size читает UTF-8)
// ------------------------------------------------------------
const SMAZ_RCB = [" ", "the", "e", "t", "a", "of", "o", "and", "i", "n", "s", "e ", "r", " th", " t", "in", "he", "th", "h", "he ", "to", "\r\n", "l", "s ", "d", " a", "an", "er", "c", " o", "d ", "on", " of", "re", "of ", "t ", ", ", "is", "u", "at", "   ", "n ", "or", "which", "f", "m", "as", "it", "that", "\n", "was", "en", "  ", " w", "es", " an", " i", "\r", "f ", "g", "p", "nd", " s", "nd ", "ed ", "w", "ed", "http://", "for", "te", "ing", "y ", "The", " c", "ti", "r ", "his", "st", " in", "ar", "nt", ",", " to", "y", "ng", " h", "with", "le", "al", "to ", "b", "ou", "be", "were", " b", "se", "o ", "ent", "ha", "ng ", "their", "\"", "hi", "from", " f", "in ", "de", "ion", "me", "v", ".", "ve", "all", "re ", "ri", "ro", "is ", "co", "f t", "are", "ea", ". ", "her", " m", "er ", " p", "es ", "by", "they", "di", "ra", "ic", "not", "s, ", "d t", "at ", "ce", "la", "h ", "ne", "as ", "tio", "on ", "n t", "io", "we", " a ", "om", ", a", "s o", "ur", "li", "ll", "ch", "had", "this", "e t", "g ", "e\r\n", " wh", "ere", " co", "e o", "a ", "us", " d", "ss", "\n\r\n", "\r\n\r", "=\"", " be", " e", "s a", "ma", "one", "t t", "or ", "but", "el", "so", "l ", "e s", "s,", "no", "ter", " wa", "iv", "ho", "e a", " r", "hat", "s t", "ns", "ch ", "wh", "tr", "ut", "/", "have", "ly ", "ta", " ha", " on", "tha", "-", " l", "ati", "en ", "pe", " re", "there", "ass", "si", " fo", "wa", "ec", "our", "who", "its", "z", "fo", "rs", ">", "ot", "un", "<", "im", "th ", "nc", "ate", "><", "ver", "ad", " we", "ly", "ee", " n", "id", " cl", "ac", "il", "</", "rt", " wi", "div", "e, ", " it", "whi", " ma", "ge", "x", "e c", "men", ".com"];

function smazDecompress(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const c = buf[i];
    if (c === 254) { out.push(buf[i + 1]); i += 2; }
    else if (c === 255) { const len = buf[i + 1] + 1; for (let k = 0; k < len; k++) out.push(buf[i + 2 + k]); i += 2 + len; }
    else { const s = Buffer.from(SMAZ_RCB[c] || "", "latin1"); for (const b of s) out.push(b); i++; }
  }
  return Buffer.from(out);
}

// ------------------------------------------------------------
// 2. Бинарный ресурс RSRC (Godot 4, формат v4..v6)
//    Заголовок: "RSRC" + big_endian + use_real64 + ver_major + ver_minor +
//    ver_format + unicode(type) + u64 importmd_ofs + u32 flags + u64 uid +
//    [unicode script_class] + 11×u32 reserved + string_table + ext_resources +
//    int_resources(path + u64 offset) + тела ресурсов по offset'ам.
//    Вариант: u32 тип + payload (см. write_variant в resource_format_binary.cpp).
// ------------------------------------------------------------
const RV = {
  NIL: 1, BOOL: 2, INT: 3, FLOAT: 4, STRING: 5, VECTOR2: 10, RECT2: 11, VECTOR3: 12,
  PLANE: 13, QUATERNION: 14, AABB: 15, BASIS: 16, TRANSFORM3D: 17, TRANSFORM2D: 18,
  COLOR: 20, NODE_PATH: 22, RID: 23, OBJECT: 24, DICTIONARY: 26, ARRAY: 30,
  PACKED_BYTE_ARRAY: 31, PACKED_INT32_ARRAY: 32, PACKED_FLOAT32_ARRAY: 33,
  PACKED_STRING_ARRAY: 34, PACKED_VECTOR3_ARRAY: 35, PACKED_COLOR_ARRAY: 36,
  PACKED_VECTOR2_ARRAY: 37, INT64: 40, DOUBLE: 41, CALLABLE: 42, SIGNAL: 43,
  STRING_NAME: 44, VECTOR2I: 45, RECT2I: 46, VECTOR3I: 47, PACKED_INT64_ARRAY: 48,
  PACKED_FLOAT64_ARRAY: 49, VECTOR4: 50, VECTOR4I: 51, PROJECTION: 52,
  PACKED_VECTOR4_ARRAY: 53
};

// u32-длина (включая NUL) + байты; возвращает { str, end }.
function unicodeString(buf, pos) {
  const len = buf.readUInt32LE(pos);
  const start = pos + 4;
  let end = start + len;
  if (end > buf.length) throw new Error("rsrc: строка за границей буфера");
  let s = buf.slice(start, end).toString("utf8");
  s = s.replace(/\0+$/, "");
  return { str: s, start, end, lenPos: pos };
}

// Один вариант бинарного ресурса (типы RV.*). Возвращает { type, start, end, str? }.
function rsrcVariant(buf, pos, opt) {
  const real64 = !!(opt && opt.real64);
  const rs = real64 ? 8 : 4;
  const t = buf.readUInt32LE(pos);
  let p = pos + 4;
  const out = { type: t, start: pos };
  const need = (n) => { if (p + n > buf.length) throw new Error("rsrc: вариант за границей буфера (тип " + t + ")"); };
  switch (t) {
    case RV.NIL: break;
    case RV.BOOL: case RV.INT: p += 4; break;
    case RV.INT64: case RV.DOUBLE: p += 8; break;
    case RV.FLOAT: p += rs; break;
    case RV.STRING: case RV.STRING_NAME: {
      need(4);
      const s = unicodeString(buf, p);
      out.str = { lenPos: s.lenPos, start: s.start, end: s.end, str: s.str };
      p = s.end;
      break;
    }
    case RV.VECTOR2: p += 2 * rs; break;
    case RV.RECT2: p += 4 * rs; break;
    case RV.VECTOR3: p += 3 * rs; break;
    case RV.PLANE: case RV.QUATERNION: p += 4 * rs; break;
    case RV.AABB: p += 6 * rs; break;
    case RV.BASIS: p += 9 * rs; break;
    case RV.TRANSFORM3D: p += 12 * rs; break;
    case RV.TRANSFORM2D: p += 6 * rs; break;
    case RV.COLOR: p += 16; break;
    case RV.VECTOR2I: p += 8; break;
    case RV.RECT2I: p += 16; break;
    case RV.VECTOR3I: p += 12; break;
    case RV.VECTOR4: p += 4 * rs; break;
    case RV.VECTOR4I: p += 16; break;
    case RV.PROJECTION: p += 16 * rs; break;
    case RV.RID: p += 4; break;
    case RV.NODE_PATH: {
      const nameCount = buf.readUInt16LE(p);
      let subCount = buf.readUInt16LE(p + 2);
      subCount &= 0x7fff;
      p += 4;
      for (let i = 0; i < nameCount + subCount; i++) {
        const id = buf.readUInt32LE(p);
        p += 4;
        if (id & 0x80000000) p += (id & 0x7fffffff);
      }
      break;
    }
    case RV.OBJECT: {
      const sub = buf.readUInt32LE(p); p += 4;
      if (sub === 0) break;
      if (sub === 2 || sub === 3) { p += 4; break; }            // internal index / external index
      if (sub === 1) { const a = unicodeString(buf, p); const b = unicodeString(buf, a.end); p = b.end; break; }
      throw new Error("rsrc: неизвестный OBJECT-подтип " + sub);
    }
    case RV.DICTIONARY: {
      let len = buf.readUInt32LE(p); p += 4; len &= 0x7fffffff;
      for (let i = 0; i < len; i++) { const k = rsrcVariant(buf, p, opt); p = k.end; const v = rsrcVariant(buf, p, opt); p = v.end; }
      break;
    }
    case RV.ARRAY: {
      let len = buf.readUInt32LE(p); p += 4; len &= 0x7fffffff;
      for (let i = 0; i < len; i++) { const v = rsrcVariant(buf, p, opt); p = v.end; }
      break;
    }
    case RV.PACKED_BYTE_ARRAY: {
      const len = buf.readUInt32LE(p); p += 4 + len;
      p += (4 - (len % 4)) % 4;
      break;
    }
    case RV.PACKED_INT32_ARRAY: case RV.PACKED_FLOAT32_ARRAY: {
      const len = buf.readUInt32LE(p); p += 4 + len * 4; break;
    }
    case RV.PACKED_INT64_ARRAY: case RV.PACKED_FLOAT64_ARRAY: {
      const len = buf.readUInt32LE(p); p += 4 + len * 8; break;
    }
    case RV.PACKED_STRING_ARRAY: {
      const len = buf.readUInt32LE(p); p += 4;
      for (let i = 0; i < len; i++) { const s = unicodeString(buf, p); p = s.end; }
      break;
    }
    case RV.PACKED_VECTOR2_ARRAY: { const len = buf.readUInt32LE(p); p += 4 + len * 2 * rs; break; }
    case RV.PACKED_VECTOR3_ARRAY: { const len = buf.readUInt32LE(p); p += 4 + len * 3 * rs; break; }
    case RV.PACKED_VECTOR4_ARRAY: { const len = buf.readUInt32LE(p); p += 4 + len * 4 * rs; break; }
    case RV.PACKED_COLOR_ARRAY: { const len = buf.readUInt32LE(p); p += 4 + len * 16; break; }
    case RV.CALLABLE: case RV.SIGNAL: break;
    default: throw new Error("rsrc: неизвестный тип варианта " + t);
  }
  out.end = p;
  return out;
}

// Разбор RSRC-ресурса: шапка + таблицы + свойства всех внутренних ресурсов.
function parseRsrc(buf) {
  if (buf.length < 24 || buf.slice(0, 4).toString("latin1") !== "RSRC") throw new Error("не RSRC-ресурс");
  if (buf.readUInt32LE(4) !== 0) throw new Error("rsrc: big-endian не поддерживается");
  const useReal64 = buf.readUInt32LE(8) !== 0;
  const ver = { major: buf.readUInt32LE(12), minor: buf.readUInt32LE(16), fmt: buf.readUInt32LE(20) };
  let p = 24;
  const ty = unicodeString(buf, p); p = ty.end;
  const importmdOfs = Number(buf.readBigUInt64LE(p)); p += 8;
  const flags = buf.readUInt32LE(p); p += 4;
  const uid = Number(buf.readBigUInt64LE(p)); p += 8;
  if (flags & 8) { const sc = unicodeString(buf, p); p = sc.end; }   // FORMAT_FLAG_HAS_SCRIPT_CLASS
  p += 11 * 4;                                                       // RESERVED_FIELDS
  const opt = { real64: useReal64 || !!(flags & 4) };
  const stCount = buf.readUInt32LE(p); p += 4;
  const strings = [];
  for (let i = 0; i < stCount; i++) { const s = unicodeString(buf, p); strings.push(s.str); p = s.end; }
  const extCount = buf.readUInt32LE(p); p += 4;
  const ext = [];
  for (let i = 0; i < extCount; i++) {
    const a = unicodeString(buf, p); p = a.end;
    const b = unicodeString(buf, p); p = b.end;
    let u = 0;
    if (flags & 2) { u = Number(buf.readBigUInt64LE(p)); p += 8; }   // FORMAT_FLAG_UIDS
    ext.push({ type: a.str, path: b.str, uid: u });
  }
  const intCount = buf.readUInt32LE(p); p += 4;
  const intRes = [];
  for (let i = 0; i < intCount; i++) {
    const a = unicodeString(buf, p); p = a.end;
    const ofsPos = p;
    const ofs = Number(buf.readBigUInt64LE(p)); p += 8;
    intRes.push({ path: a.str, offset: ofs, ofsPos });
  }
  const resources = [];
  for (const ir of intRes) {
    let q = ir.offset;
    const t = unicodeString(buf, q); q = t.end;
    const pc = buf.readUInt32LE(q); q += 4;
    const props = [];
    for (let i = 0; i < pc; i++) {
      const nameIdx = buf.readUInt32LE(q); q += 4;
      const v = rsrcVariant(buf, q, opt);
      props.push({ name: strings[nameIdx], nameIdx, type: v.type, start: v.start, end: v.end, str: v.str });
      q = v.end;
    }
    resources.push({ type: t.str, offset: ir.offset, props, end: q });
  }
  return { ver, flags, uid, importmdOfs, useReal64, opt, type: ty.str, strings, ext, intRes, resources, end: p };
}

// Сплайсы ([{start,end,data}]) + правка полей-offset'ов (int_resources).
// Смещение поля в новом буфере = pos + сумма дельт сплайсов ДО pos.
function applySplices(buf, splices, offsetFields) {
  const sp = splices.slice().sort((a, b) => a.start - b.start);
  const deltaBefore = (pos) => {
    let d = 0;
    for (const s of sp) { if (s.start < pos) d += s.data.length - (s.end - s.start); else break; }
    return d;
  };
  const parts = [];
  let cur = 0;
  for (const s of sp) {
    if (s.start < cur) throw new Error("сплайсы пересекаются");
    parts.push(buf.slice(cur, s.start));
    parts.push(s.data);
    cur = s.end;
  }
  parts.push(buf.slice(cur));
  const out = Buffer.concat(parts);
  for (const f of (offsetFields || [])) {
    const np = f.pos + deltaBefore(f.pos);
    const nv = f.value + deltaBefore(f.value);
    out.writeBigUInt64LE(BigInt(nv), np);
  }
  return out;
}

// Строковый вариант RSRC (VARIANT_STRING / STRING_NAME): u32 тип + unicode-строка.
// Значение строки хранится БЕЗ завершающего NUL, длина включает NUL.
function rsrcStringVariant(str, typeCode) {
  const b = Buffer.from(String(str), "utf8");
  const out = Buffer.alloc(8 + b.length + 1);
  out.writeUInt32LE((typeCode || RV.STRING) >>> 0, 0);
  out.writeUInt32LE(b.length + 1, 4);
  b.copy(out, 8);
  out[8 + b.length] = 0;
  return out;
}

// ------------------------------------------------------------
// 3. OptimizedTranslation (.translation)
//    hash_table[i] = смещение бакета в bucket_table (в int32-элементах)
//    bucket_table: [size][func] затем size × [key][str_offset][comp_size][uncomp_size]
//    strings: склеенные smaz-сжатые (или сырые, если comp == uncomp) строки.
// ------------------------------------------------------------
function optTranslationParse(buf) {
  const rs = parseRsrc(buf);
  const res = rs.resources.find((r) => r.type === "OptimizedTranslation");
  if (!res) throw new Error("нет ресурса OptimizedTranslation");
  const prop = (n) => res.props.find((p) => p.name === n);
  const ph = prop("hash_table"), pb = prop("bucket_table"), ps = prop("strings");
  if (!ph || !pb || !ps) throw new Error("OptimizedTranslation: нет hash_table/bucket_table/strings");
  if (ph.type !== RV.PACKED_INT32_ARRAY || pb.type !== RV.PACKED_INT32_ARRAY || ps.type !== RV.PACKED_BYTE_ARRAY) {
    throw new Error("OptimizedTranslation: неожиданные типы свойств");
  }
  const int32Arr = (p) => {
    const len = buf.readUInt32LE(p.start + 4);
    const out = new Int32Array(len);
    for (let i = 0; i < len; i++) out[i] = buf.readInt32LE(p.start + 8 + i * 4);
    return out;
  };
  const bytes = (p) => {
    const len = buf.readUInt32LE(p.start + 4);
    return buf.slice(p.start + 8, p.start + 8 + len);
  };
  return {
    rs, res,
    hashTable: int32Arr(ph), bucketTable: int32Arr(pb), strings: bytes(ps),
    props: { hash_table: ph, bucket_table: pb, strings: ps }
  };
}

// Записи словаря: [{ id: абсолютный индекс элемента в bucket_table, text }]
function optTranslationEntries(t) {
  const { hashTable, bucketTable, strings } = t;
  const items = [];
  for (let hi = 0; hi < hashTable.length; hi++) {
    const off = hashTable[hi] >>> 0;
    if (off === 0xffffffff || off + 2 > bucketTable.length) continue;
    const size = bucketTable[off];
    if (size < 0 || off + 2 + size * 4 > bucketTable.length) continue;
    for (let k = 0; k < size; k++) {
      const base = off + 2 + k * 4;
      const sOff = bucketTable[base + 1] >>> 0;
      const comp = bucketTable[base + 2] >>> 0;
      const uncomp = bucketTable[base + 3] >>> 0;
      if (sOff + comp > strings.length) continue;
      let text;
      try {
        const raw = strings.slice(sOff, sOff + comp);
        text = (comp === uncomp ? raw : smazDecompress(raw)).toString("utf8");
      } catch (e) { continue; }
      items.push({ id: base, text, sOff, comp, uncomp });
    }
  }
  return items;
}

// Перезапись .translation: пересобираем strings и bucket_table (те же индексы),
// правим сплайсами оба свойства варианта.
function optTranslationApply(buf, edits) {
  const t = optTranslationParse(buf);
  const map = new Map((edits || []).map((e) => [e.id, e.text]));
  const bt = new Int32Array(t.bucketTable);
  const chunks = [];
  let cursor = 0;
  for (const it of optTranslationEntries(t)) {
    let bytes, comp, uncomp;
    if (map.has(it.id)) {
      bytes = Buffer.from(String(map.get(it.id)), "utf8");
      if (!bytes.length) bytes = Buffer.from([0]);
      comp = bytes.length; uncomp = bytes.length;    // сырой UTF-8 (comp == uncomp)
    } else {
      bytes = t.strings.slice(it.sOff, it.sOff + it.comp);
      comp = it.comp; uncomp = it.uncomp;
    }
    bt[it.id + 1] = cursor;
    bt[it.id + 2] = comp;
    bt[it.id + 3] = uncomp;
    chunks.push(bytes);
    cursor += bytes.length;
  }
  const newStrings = Buffer.concat(chunks);
  // варианты: PACKED_INT32_ARRAY (32) и PACKED_BYTE_ARRAY (31, с выравниванием до 4)
  const newBt = Buffer.alloc(8 + bt.length * 4);
  newBt.writeUInt32LE(RV.PACKED_INT32_ARRAY, 0);
  newBt.writeUInt32LE(bt.length, 4);
  for (let i = 0; i < bt.length; i++) newBt.writeInt32LE(bt[i], 8 + i * 4);
  const pad = (4 - (newStrings.length % 4)) % 4;
  const newStr = Buffer.alloc(8 + newStrings.length + pad);
  newStr.writeUInt32LE(RV.PACKED_BYTE_ARRAY, 0);
  newStr.writeUInt32LE(newStrings.length, 4);
  newStrings.copy(newStr, 8);
  const splices = [
    { start: t.props.bucket_table.start, end: t.props.bucket_table.end, data: newBt },
    { start: t.props.strings.start, end: t.props.strings.end, data: newStr }
  ];
  return applySplices(buf, splices, t.rs.intRes.map((ir) => ({ pos: ir.ofsPos, value: ir.offset })));
}

// ------------------------------------------------------------
// 4. PO (gettext)
// ------------------------------------------------------------
function poUnescape(s) {
  return String(s).replace(/\\(["\\nrt])/g, (m, c) => ({ n: "\n", r: "\r", t: "\t" }[c] || c));
}
function poEscape(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
}
function poExtract(buf) {
  const lines = buf.toString("utf8").split("\n");
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^msgstr\s+"(.*)"\r?$/);
    if (!m) continue;
    const s = poUnescape(m[1]);
    if (!looksLikeText(s, true)) continue;
    items.push({ id: i, text: s });
  }
  return { items, lang: guessLang(items.map((x) => x.text)) };
}
function poApply(buf, edits) {
  const lines = buf.toString("utf8").split("\n");
  for (const e of edits) {
    const cur = lines[e.id];
    if (cur === undefined) continue;            // id вне файла — игнор (не растим массив)
    // CRLF-файл: сохраняем '\r' у правленой строки (иначе смешанные EOL).
    lines[e.id] = "msgstr \"" + poEscape(e.text) + "\"" + (cur.endsWith("\r") ? "\r" : "");
  }
  return Buffer.from(lines.join("\n"), "utf8");
}

// ------------------------------------------------------------
// 5. TSCN (текстовая сцена)
// ------------------------------------------------------------
function tscnUnescape(s) {
  return String(s).replace(/\\(u[0-9a-fA-F]{4}|.)/g, (m, c) => {
    if (c[0] === "u") return String.fromCharCode(parseInt(c.slice(1), 16));
    return ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[c] || c);
  });
}
function tscnEscape(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
}
const TSCN_TEXT_RE = /^(\s*)(text|title|tooltip_text) = "((?:[^"\\]|\\.)*)"\s*\r?$/;
function tscnExtract(buf) {
  const lines = buf.toString("utf8").split("\n");
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(TSCN_TEXT_RE);
    if (!m) continue;
    const s = tscnUnescape(m[3]);
    if (!looksLikeText(s, true)) continue;
    items.push({ id: i, text: s });
  }
  return { items, lang: guessLang(items.map((x) => x.text)) };
}
function tscnApply(buf, edits) {
  const lines = buf.toString("utf8").split("\n");
  for (const e of edits) {
    const cur = lines[e.id];
    const m = cur && cur.match(TSCN_TEXT_RE);
    if (!m) continue;
    // CRLF-файл: сохраняем '\r' у правленой строки.
    lines[e.id] = m[1] + m[2] + " = \"" + tscnEscape(e.text) + "\"" + (cur.endsWith("\r") ? "\r" : "");
  }
  return Buffer.from(lines.join("\n"), "utf8");
}

// ------------------------------------------------------------
// 6. GD (текстовый GDScript): строковые литералы
// ------------------------------------------------------------
function gdEscape(s, quote) {
  let out = String(s).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
  out = quote === "\"" ? out.replace(/"/g, "\\\"") : out.replace(/'/g, "\\'");
  return out;
}
// Сканер строковых литералов (комментарии/тройные кавычки пропускаются).
function gdScan(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "#") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "\"" || c === "'") {
      if (src.slice(i, i + 3) === c + c + c) {           // тройные кавычки — блоком
        const end = src.indexOf(c + c + c, i + 3);
        i = end < 0 ? src.length : end + 3;
        continue;
      }
      const quote = c;
      let j = i + 1;
      let out = "";
      let ok = true;
      while (j < src.length) {
        const ch = src[j];
        if (ch === "\\") {
          const nx = src[j + 1];
          out += nx === "n" ? "\n" : nx === "t" ? "\t" : nx === "r" ? "\r"
            : (nx === "\\" || nx === quote || nx === "\"" || nx === "'") ? nx : ("\\" + nx);
          j += 2; continue;
        }
        if (ch === quote) break;
        if (ch === "\n") { ok = false; break; }
        out += ch; j++;
      }
      if (ok && j < src.length && src[j] === quote) {
        const raw = i > 0 && (src[i - 1] === "r" || src[i - 1] === "R") && !/[A-Za-z0-9_]/.test(src[i - 2] || "");
        toks.push({ start: i, end: j + 1, text: out, quote, raw });
      }
      i = j + 1;
      continue;
    }
    i++;
  }
  return toks;
}
function gdExtract(buf) {
  const toks = gdScan(buf.toString("utf8"));
  const items = [];
  for (const t of toks) {
    if (t.raw) continue;
    if (!looksLikeText(t.text)) continue;
    if (/%[sdifxXco]\b/.test(t.text)) continue;           // плейсхолдеры формата — не трогаем
    if (/\//.test(t.text) && !/\s/.test(t.text)) continue; // путь/ресурс
    items.push({ id: t.start, text: t.text, quote: t.quote });
  }
  return { items, lang: guessLang(items.map((x) => x.text)) };
}
function gdApply(buf, edits) {
  const src = buf.toString("utf8");
  const map = new Map((edits || []).map((e) => [e.id, e.text]));
  const toks = gdScan(src);
  const parts = [];
  let cur = 0;
  for (const t of toks) {
    if (!map.has(t.start)) continue;
    parts.push(src.slice(cur, t.start));
    parts.push(t.quote + gdEscape(map.get(t.start), t.quote) + t.quote);
    cur = t.end;
  }
  parts.push(src.slice(cur));
  return Buffer.from(parts.join(""), "utf8");
}

// ------------------------------------------------------------
// 7. GDC (скомпилированный GDScript): GDSC + version + size + zstd
//    Контент: 20-байтовая шапка (identifier_count, constant_count,
//    token_line_count, 0, token_count), идентификаторы (char32 ^ 0xb6),
//    затем constant_count вариантов в формате marshalls encode_variant.
// ------------------------------------------------------------
const MV = {
  NIL: 0, BOOL: 1, INT: 2, FLOAT: 3, STRING: 4, VECTOR2: 5, VECTOR2I: 6, RECT2: 7, RECT2I: 8,
  VECTOR3: 9, VECTOR3I: 10, TRANSFORM2D: 11, VECTOR4: 12, VECTOR4I: 13, PLANE: 14,
  QUATERNION: 15, AABB: 16, BASIS: 17, TRANSFORM3D: 18, PROJECTION: 19, COLOR: 20,
  STRING_NAME: 21, NODE_PATH: 22, RID: 23, OBJECT: 24, CALLABLE: 25, SIGNAL: 26,
  DICTIONARY: 27, ARRAY: 28, PACKED_BYTE_ARRAY: 29, PACKED_INT32_ARRAY: 30,
  PACKED_INT64_ARRAY: 31, PACKED_FLOAT32_ARRAY: 32, PACKED_FLOAT64_ARRAY: 33,
  PACKED_STRING_ARRAY: 34, PACKED_VECTOR3_ARRAY: 35, PACKED_COLOR_ARRAY: 36,
  PACKED_VECTOR2_ARRAY: 37, PACKED_VECTOR4_ARRAY: 38
};
const M_F64 = 0x10000;

// Вариант в формате marshalls (encode_variant/decode_variant).
function marshVariant(buf, pos) {
  const header = buf.readUInt32LE(pos);
  const type = header & 0xff;
  const f64 = (header & M_F64) !== 0;
  const rs = f64 ? 8 : 4;
  let p = pos + 4;
  const out = { type, start: pos };
  const need = (n) => { if (p + n > buf.length) throw new Error("gdc: вариант за границей буфера (тип " + type + ")"); };
  switch (type) {
    case MV.NIL: break;
    case MV.BOOL: p += 4; break;
    case MV.INT: p += f64 ? 8 : 4; break;
    case MV.FLOAT: p += rs; break;
    case MV.STRING: case MV.STRING_NAME: {
      need(4);
      const len = buf.readInt32LE(p);
      if (len < 0) throw new Error("gdc: отрицательная длина строки");
      const pad = (4 - (len % 4)) % 4;
      out.str = { lenPos: p, start: p + 4, end: p + 4 + len };
      p += 4 + len + pad;
      break;
    }
    case MV.VECTOR2: p += 2 * rs; break;
    case MV.VECTOR2I: p += 8; break;
    case MV.RECT2: p += 4 * rs; break;
    case MV.RECT2I: p += 16; break;
    case MV.VECTOR3: p += 3 * rs; break;
    case MV.VECTOR3I: p += 12; break;
    case MV.TRANSFORM2D: p += 6 * rs; break;
    case MV.VECTOR4: p += 4 * rs; break;
    case MV.VECTOR4I: p += 16; break;
    case MV.PLANE: case MV.QUATERNION: p += 4 * rs; break;
    case MV.AABB: p += 6 * rs; break;
    case MV.BASIS: p += 9 * rs; break;
    case MV.TRANSFORM3D: p += 12 * rs; break;
    case MV.PROJECTION: p += 16 * rs; break;
    case MV.COLOR: p += 16; break;
    case MV.RID: p += 8; break;
    case MV.OBJECT: {
      if (!(header & M_F64)) throw new Error("gdc: полный OBJECT в константах не поддерживается");
      p += 8;
      break;
    }
    case MV.CALLABLE: case MV.SIGNAL: break;
    case MV.DICTIONARY: {
      let n = buf.readUInt32LE(p); p += 4; n &= 0x7fffffff;
      for (let i = 0; i < n; i++) { const k = marshVariant(buf, p); p = k.end; const v = marshVariant(buf, p); p = v.end; }
      break;
    }
    case MV.ARRAY: {
      const tbits = header & 0x30000;
      if (tbits === 0x10000) p += 4;                                // builtin type id
      else if (tbits === 0x20000 || tbits === 0x30000) {             // class name / script path
        const s = marshVariant(buf, p); p = s.end;
      }
      let n = buf.readUInt32LE(p); p += 4; n &= 0x7fffffff;
      for (let i = 0; i < n; i++) { const v = marshVariant(buf, p); p = v.end; }
      break;
    }
    case MV.PACKED_BYTE_ARRAY: {
      const len = buf.readUInt32LE(p); p += 4 + len;
      p += (4 - (len % 4)) % 4;
      break;
    }
    case MV.PACKED_INT32_ARRAY: case MV.PACKED_FLOAT32_ARRAY: { const n = buf.readUInt32LE(p); p += 4 + n * 4; break; }
    case MV.PACKED_INT64_ARRAY: case MV.PACKED_FLOAT64_ARRAY: { const n = buf.readUInt32LE(p); p += 4 + n * 8; break; }
    case MV.PACKED_STRING_ARRAY: {
      const n = buf.readUInt32LE(p); p += 4;
      for (let i = 0; i < n; i++) { const s = marshVariant(buf, p); p = s.end; }
      break;
    }
    case MV.PACKED_VECTOR2_ARRAY: { const n = buf.readUInt32LE(p); p += 4 + n * 2 * rs; break; }
    case MV.PACKED_VECTOR3_ARRAY: { const n = buf.readUInt32LE(p); p += 4 + n * 3 * rs; break; }
    case MV.PACKED_VECTOR4_ARRAY: { const n = buf.readUInt32LE(p); p += 4 + n * 4 * rs; break; }
    case MV.PACKED_COLOR_ARRAY: { const n = buf.readUInt32LE(p); p += 4 + n * 16; break; }
    default: throw new Error("gdc: неизвестный тип варианта " + type);
  }
  out.end = p;
  return out;
}

function gdcDecompress(buf) {
  if (buf.length < 12 || buf.slice(0, 4).toString("latin1") !== "GDSC") throw new Error("не GDSC-скрипт");
  const version = buf.readUInt32LE(4);
  const size = buf.readUInt32LE(8);
  if (!size) return { version, size, content: buf.slice(12) };
  if (typeof zlib.zstdDecompressSync !== "function") throw new Error("zstd недоступен в Node " + process.version);
  const content = zlib.zstdDecompressSync(buf.slice(12));
  if (content.length !== size) throw new Error("gdc: распаковка дала " + content.length + " вместо " + size);
  return { version, size, content };
}
function gdcCompress(version, content) {
  if (typeof zlib.zstdCompressSync !== "function") throw new Error("zstd недоступен в Node " + process.version);
  const z = zlib.zstdCompressSync(content);
  const head = Buffer.alloc(12);
  head.write("GDSC", 0, "latin1");
  head.writeUInt32LE(version >>> 0, 4);
  head.writeUInt32LE(content.length >>> 0, 8);
  return Buffer.concat([head, z]);
}

// Разбор контента токенайзер-буфера: константы (начало/конец в content).
function gdcConstants(content) {
  const identCount = content.readUInt32LE(0);
  const constCount = content.readUInt32LE(4);
  let p = 20;
  for (let i = 0; i < identCount; i++) {
    const len = content.readUInt32LE(p); p += 4;
    p += len * 4;
    if (p > content.length) throw new Error("gdc: идентификаторы за границей буфера");
  }
  const consts = [];
  for (let i = 0; i < constCount; i++) {
    const v = marshVariant(content, p);
    consts.push(v);
    p = v.end;
  }
  return consts;
}

function gdcExtract(buf) {
  const g = gdcDecompress(buf);
  const items = [];
  for (const c of gdcConstants(g.content)) {
    if (c.type !== MV.STRING && c.type !== MV.STRING_NAME) continue;
    const text = g.content.slice(c.str.start, c.str.end).toString("utf8");
    if (!looksLikeText(text)) continue;
    items.push({ id: c.start, text });
  }
  return { items, lang: guessLang(items.map((x) => x.text)), version: g.version };
}

function gdcApply(buf, edits) {
  const g = gdcDecompress(buf);
  const map = new Map((edits || []).map((e) => [e.id, e.text]));
  const consts = gdcConstants(g.content);
  const splices = [];
  for (const c of consts) {
    if (c.type !== MV.STRING && c.type !== MV.STRING_NAME) continue;
    if (!map.has(c.start)) continue;
    const b = Buffer.from(String(map.get(c.start)), "utf8");
    const pad = (4 - (b.length % 4)) % 4;
    const data = Buffer.alloc(4 + b.length + pad);
    data.writeInt32LE(b.length, 0);
    b.copy(data, 4);
    splices.push({ start: c.str.lenPos, end: c.end, data });
  }
  const content = applySplices(g.content, splices);
  return gdcCompress(g.version, content);
}

// ------------------------------------------------------------
// 8. SCN/RES (бинарный ресурс): STRING-свойства text / title / tooltip_text
// ------------------------------------------------------------
const RSRC_TEXT_PROPS = new Set(["text", "title", "tooltip_text"]);
function scnExtract(buf) {
  const rs = parseRsrc(buf);
  const items = [];
  for (let ri = 0; ri < rs.resources.length; ri++) {
    const res = rs.resources[ri];
    for (let pi = 0; pi < res.props.length; pi++) {
      const pr = res.props[pi];
      if (!pr.str) continue;
      if (!RSRC_TEXT_PROPS.has(pr.name)) continue;
      if (!looksLikeText(pr.str.str, true)) continue;
      items.push({ id: ri + ":" + pi, text: pr.str.str });
    }
  }
  return { items, lang: guessLang(items.map((x) => x.text)) };
}
function scnApply(buf, edits) {
  const rs = parseRsrc(buf);
  const splices = [];
  for (const e of (edits || [])) {
    const [ri, pi] = String(e.id).split(":").map(Number);
    const pr = rs.resources[ri] && rs.resources[ri].props[pi];
    if (!pr || !pr.str) continue;
    splices.push({ start: pr.start, end: pr.end, data: rsrcStringVariant(e.text, pr.type) });
  }
  return applySplices(buf, splices, rs.intRes.map((ir) => ({ pos: ir.ofsPos, value: ir.offset })));
}

// ------------------------------------------------------------
// 9. Диспетчер по видам
// ------------------------------------------------------------
const KINDS = {
  po: { extract: poExtract, apply: poApply },
  translation: { extract: (b) => { const t = optTranslationParse(b); const items = optTranslationEntries(t).filter((x) => looksLikeText(x.text, true)); items.sort((a, b2) => b2.text.length - a.text.length); return { items, lang: guessLang(items.map((x) => x.text)) }; }, apply: optTranslationApply },
  tscn: { extract: tscnExtract, apply: tscnApply },
  gd: { extract: gdExtract, apply: gdApply },
  gdc: { extract: gdcExtract, apply: gdcApply },
  scn: { extract: scnExtract, apply: scnApply }
};

function extractCandidates(kind, raw) {
  const k = KINDS[kind];
  if (!k) throw new Error("неизвестный вид текстового ресурса: " + kind);
  const info = k.extract(raw);
  if (kind !== "po") info.items = sortCandidates(info.items);   // .po — порядок файла
  return info;
}
function applyEdits(kind, raw, edits) {
  const k = KINDS[kind];
  if (!k) throw new Error("неизвестный вид текстового ресурса: " + kind);
  return k.apply(raw, edits);
}

// ------------------------------------------------------------
// 10. Поиск в .pck: какой ресурс переводить
// ------------------------------------------------------------
// Приоритет видов: .po (gettext, родной для ja-игр) → .translation (Godot 4
// OptimizedTranslation) → .tscn → .gd → .gdc → .scn/.res.
// addons/* — чужие UI-строки плагинов: в первую очередь пропускаем.
const KIND_EXT = {
  po: /\.po$/i,
  translation: /\.translation$/i,
  tscn: /\.tscn$/i,
  gd: /\.gd$/i,
  gdc: /\.gdc$/i,
  scn: /\.(scn|res)$/i
};
const KIND_ORDER = ["po", "translation", "tscn", "gd", "gdc", "scn"];

// Быстрая прикидка «есть ли что переводить» без полного разбора:
function scoreEntry(kind, pk, name) {
  let raw = null;
  try { raw = pk.read(name); } catch (e) { return null; }
  if (!raw || raw.length < 16) return null;
  let info = null;
  try { info = extractCandidates(kind, raw); } catch (e) { return null; }
  const count = info.items.length;
  if (!count) return null;
  let ja = 0, strong = 0, strongLen = 0, punct = 0;
  for (const it of info.items) {
    const t = it.text;
    if (JA_RE.test(t)) ja++;
    if (strongText(t)) { strong++; strongLen += t.length; if (sentenceLike(t)) punct++; }
  }
  return {
    kind, name, count, lang: info.lang || "ja",
    ja: ja,
    // ja-строки — главный приоритет (родной ja-ресурс), затем «фразовость»
    score: ja * 10000 + punct * 1000 + strongLen * 10 + strong * 5 + count,
    size: raw.length
  };
}

// Лучший текстовый ресурс пака для перевода (или null).
function findTextEntry(pk) {
  let names = [];
  try { names = pk.names(); } catch (e) { return null; }
  const byExt = (re) => names.filter((n) => re.test(n));
  for (const pass of ["game", "addons"]) {
    const isAddon = (n) => /(^|\/)addons\//i.test(n);
    for (const kind of KIND_ORDER) {
      const files = byExt(KIND_EXT[kind]).filter((n) => (pass === "addons") ? true : !isAddon(n));
      if (!files.length) continue;
      let best = null;
      for (const n of files) {
        // .translation: дешёвый фильтр — тип ресурса в первых байтах
        if (kind === "translation") {
          let head = null;
          try { head = pk.read(n); } catch (e) { continue; }
          if (!head || head.slice(0, 4).toString("latin1") !== "RSRC") continue;
          if (head.slice(0, 96).indexOf(Buffer.from("OptimizedTranslation", "latin1")) < 0) continue;
        }
        const s = scoreEntry(kind, pk, n);
        if (!s) continue;
        // Имя вида ja.po / ja_JP.po — сильный бонус (родной ja-ресурс)
        if (kind === "po" && /(^|\/)(ja|ja_jp|ja-jp|jp)\.po$/i.test(n)) s.score += 5000000;
        if (!best || s.score > best.score) best = s;
      }
      if (best) return best;
    }
  }
  return null;
}

// ------------------------------------------------------------
// 9b. Шрифты Godot: масштаб font_size (текст + RSRC/RSCC) и подмена
//     FontFile.data в .fontdata (RSRC/RSCC, Godot 4).
//
// Текстовые .tscn/.tres: правим только строки известных свойств размера
// (theme_override_font_sizes/*, */font_sizes/*, default_font_size, font_size,
// а внутри блоков DynamicFont — size = N). Значения целые положительные,
// новые = max(6, round(v * scale/100)).
//
// Бинарные .scn/.res (RSRC формат 5/6 и RSCC-обёртка Godot 4.4+):
//   • обычные свойства ресурса с именем font_size-свойства (Theme: INT/FLOAT);
//   • PackedScene._bundled: словарь names/variants/nodes; свойства нод
//     ссылаются парой (индекс в names, индекс в variants) — правим ЧИСЛОВЫЕ
//     варианты по индексам, где имя — font_size-свойство. Variant может быть
//     общим для нескольких нод — правим один раз (scaledStarts).
// Изменения числовых вариантов — in-place (длина не меняется), сплайсы не
// нужны; RSCC распаковывается по chunk'ам и пересобирается.
//
// FontFile.data: RSRC-вариант PACKED_BYTE_ARRAY (u32 type=31 + u32 len +
// байты + паддинг до 4) заменяется на наш TTF; offsets int_resources
// обновляются через applySplices. RSCC-заголовок:
//   'RSCC' | u32 f1 (=2) | u32 chunkSize (4096) | u32 payloadSize |
//   u32 chunkSizes[] | zstd-chunks (каждый ровно chunkSize, кроме последнего)
//   | 4 байта трейлера ('RSCC')
// Внутри payload — RSRC без магии, int_resources offsets payload-относительные
// (на 4 меньше абсолютных). Проверено на .fontdata из Godot 4.1–4.7.
// ------------------------------------------------------------
const FONT_SIZE_TEXT_RE = /^(\s*)((?:theme_override_font_sizes|custom_font_sizes)\/[A-Za-z0-9_]+|[A-Za-z0-9_]+\/font_sizes\/[A-Za-z0-9_]+|font_size|default_font_size)\s*=\s*(\d+)(\s*)$/;

function isFontSizePropName(name) {
  name = String(name || "");
  return /(^|\/)[A-Za-z0-9_]*font_size$/.test(name) || /(^|\/)font_sizes\/[A-Za-z0-9_]+$/.test(name);
}
function isNumericVariantType(t) {
  return t === RV.INT || t === RV.FLOAT || t === RV.INT64 || t === RV.DOUBLE;
}

// Масштабирование размеров шрифта в текстовом .tscn/.tres. Чистая функция.
function scaleFontSizesInText(src, scalePct) {
  const scale = Number(scalePct);
  if (!(scale > 0) || scale === 100) return { text: src, changed: false, count: 0 };
  const factor = scale / 100;
  const text = String(src);
  const fileHasGdDyn = /^\[gd_resource\b[^\]]*type="DynamicFont"/m.test(text);
  const lines = text.split("\n");
  let changed = 0, inDyn = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const cr = raw.endsWith("\r") ? "\r" : "";
    const body = cr ? raw.slice(0, -1) : raw;
    const t = body.trim();
    if (t.startsWith("[")) {
      inDyn = /^\[sub_resource\b[^\]]*type="DynamicFont"/.test(t) ||
              (fileHasGdDyn && /^\[resource\]/.test(t));
    }
    const m = body.match(FONT_SIZE_TEXT_RE);
    if (m) {
      const cur = parseInt(m[3], 10);
      if (!(cur > 0)) continue;
      const next = Math.max(6, Math.round(cur * factor));
      if (next === cur) continue;
      lines[i] = m[1] + m[2] + " = " + next + m[4] + cr;
      changed++;
      continue;
    }
    if (!inDyn) continue;
    const dm = body.match(/^(\s*)size\s*=\s*(\d+)(\s*)$/);
    if (!dm) continue;
    const cur = parseInt(dm[2], 10);
    if (!(cur > 0)) continue;
    const next = Math.max(6, Math.round(cur * factor));
    if (next === cur) continue;
    lines[i] = dm[1] + "size = " + next + dm[3] + cr;
    changed++;
  }
  return changed ? { text: lines.join("\n"), changed: true, count: changed } : { text: src, changed: false, count: 0 };
}

// Godot 3 DynamicFont (text .tres/.tscn): добавляет наш TTF как per-glyph
// fallback/0 (DynamicFontData), чтобы отсутствующие в исходном шрифте
// кириллические глифы брались из Unifont. Один TTF на пак (res://<fontPath>).
function addDynamicFontFallback(src, fontPath) {
  fontPath = String(fontPath || "ot_cyrillic.ttf").replace(/^res:\/\//i, "");
  let lines = String(src).split("\n");
  if (!lines.some((l) => /type="DynamicFont"/.test(l))) return { text: src, changed: false, count: 0 };
  let fontExtId = null, maxId = 0, lastExtIdx = -1, anchorIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (anchorIdx < 0 && /^\[(?:gd_resource|gd_scene)\b/.test(t)) anchorIdx = i;
    const m = /^\[ext_resource\b([^\]]*)\]/.exec(t);
    if (!m) continue;
    lastExtIdx = i;
    const p = /\bpath="([^"]*)"/.exec(m[1]);
    const idm = /\bid=("[^"]*"|[^\s\]]+)/.exec(m[1]);
    if (idm && !String(idm[1]).startsWith("\"")) {
      const n = parseInt(idm[1], 10);
      if (Number.isFinite(n) && n > maxId) maxId = n;
    }
    if (p && (p[1] === "res://" + fontPath || p[1] === fontPath) && idm) {
      fontExtId = String(idm[1]).replace(/^"|"$/g, "");
    }
  }
  const insertAfter = lastExtIdx >= 0 ? lastExtIdx : anchorIdx;
  if (insertAfter < 0) return { text: src, changed: false, count: 0 };
  if (fontExtId === null) {
    fontExtId = String(maxId + 1);
    const cr = lines[insertAfter].endsWith("\r") ? "\r" : "";
    const extLine = '[ext_resource path="res://' + fontPath + '" type="DynamicFontData" id=' + fontExtId + ']' + cr;
    lines.splice(insertAfter + 1, 0, extLine);
  }
  // Блоки ресурсов: sub_resource DynamicFont (свойства внутри блока) и
  // gd_resource DynamicFont (свойства в отдельном блоке [resource] .tres-файла).
  const ranges = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim().startsWith("[")) continue;
    let j = i + 1;
    while (j < lines.length && !lines[j].trim().startsWith("[")) j++;
    ranges.push({ start: i, end: j, header: lines[i].trim() });
    i = j - 1;
  }
  const hasGdDyn = ranges.some((r) => /^\[gd_resource\b[^\]]*type="DynamicFont"/.test(r.header));
  const targets = ranges.filter((r) =>
    /^\[sub_resource\b[^\]]*type="DynamicFont"/.test(r.header) ||
    (hasGdDyn && /^\[resource\]/.test(r.header))
  );
  let count = 0;
  // Вставки с конца, чтобы не сбивать индексы уже обработанных диапазонов.
  for (let ri = targets.length - 1; ri >= 0; ri--) {
    const r = targets[ri];
    let fbCount = 0, hasOurs = false;
    for (let k = r.start + 1; k < r.end; k++) {
      const fm = /^\s*fallback\/(\d+)\s*=\s*ExtResource\(\s*["']?([^"'\s)]+)["']?\s*\)/.exec(lines[k]);
      if (!fm) continue;
      fbCount = Math.max(fbCount, parseInt(fm[1], 10) + 1);
      if (String(fm[2]) === String(fontExtId)) hasOurs = true;
    }
    if (hasOurs) continue;
    let ins = r.end;
    while (ins > r.start + 1 && lines[ins - 1].trim() === "") ins--;
    const cr = lines[ins - 1].endsWith("\r") ? "\r" : "";
    lines.splice(ins, 0, "fallback/" + fbCount + " = ExtResource( " + fontExtId + " )" + cr);
    count++;
  }
  if (!count) return { text: src, changed: false, count: 0 };
  return { text: lines.join("\n"), changed: true, count };
}

// Позиции u64-полей offset'ов int_resources в RSRC-заголовке (без разбора
// тел ресурсов). Нужны для RSCC: offsets внутри сжатого payload относительные.
function rsrcOffsetFieldPositions(buf) {
  let p = 24;
  const skipStr = () => { const len = buf.readUInt32LE(p); p += 4 + len; };
  skipStr();                                    // type
  p += 8;                                       // importmd_ofs
  const flags = buf.readUInt32LE(p); p += 4;
  p += 8;                                       // uid
  if (flags & 8) skipStr();                     // script_class
  p += 11 * 4;                                  // reserved
  const stCount = buf.readUInt32LE(p); p += 4;
  for (let i = 0; i < stCount; i++) skipStr();
  const extCount = buf.readUInt32LE(p); p += 4;
  for (let i = 0; i < extCount; i++) {
    skipStr(); skipStr();
    if (flags & 2) p += 8;                      // FORMAT_FLAG_UIDS
  }
  const intCount = buf.readUInt32LE(p); p += 4;
  const out = [];
  for (let i = 0; i < intCount; i++) {
    skipStr();
    out.push(p);
    p += 8;
  }
  return out;
}

function rsccDecode(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 20 || buf.slice(0, 4).toString("latin1") !== "RSCC") {
    throw new Error("rscc: не RSCC-ресурс");
  }
  const f1 = buf.readUInt32LE(4);
  const chunkSize = buf.readUInt32LE(8);
  const total = buf.readUInt32LE(12);
  if (!chunkSize || chunkSize > (1 << 24)) throw new Error("rscc: неверный chunkSize");
  // : Godot пишет/читает bc = floor(total/chunkSize) + 1 блоков (последний
  // может быть пустым при total кратно chunkSize).
  const n = Math.floor(total / chunkSize) + 1;
  const headLen = 16 + 4 * n;
  if (headLen > buf.length) throw new Error("rscc: обрезан заголовок");
  if (typeof zlib.zstdDecompressSync !== "function") throw new Error("zstd недоступен в Node " + process.version);
  let off = headLen;
  const chunks = [];
  for (let i = 0; i < n; i++) {
    const sz = buf.readUInt32LE(16 + i * 4);
    if (off + sz > buf.length) throw new Error("rscc: обрезаны данные");
    chunks.push(zlib.zstdDecompressSync(buf.slice(off, off + sz)));
    off += sz;
  }
  const payload = Buffer.concat(chunks);
  if (payload.length !== total) throw new Error("rscc: распаковано " + payload.length + " вместо " + total);
  const rsrc = Buffer.concat([Buffer.from("RSRC", "latin1"), payload]);
  for (const pos of rsrcOffsetFieldPositions(rsrc)) {
    const v = Number(rsrc.readBigUInt64LE(pos));
    rsrc.writeBigUInt64LE(BigInt(v + 4), pos);
  }
  return { rsrc: rsrc, meta: { f1: f1, chunkSize: chunkSize, trailer: buf.slice(off) } };
}

function rsccToRsrc(buf) { return rsccDecode(buf).rsrc; }

function rsrcToRscc(rsrc, meta) {
  if (typeof zlib.zstdCompressSync !== "function") throw new Error("zstd недоступен в Node " + process.version);
  const m = meta || {};
  const chunkSize = m.chunkSize || 4096;
  const f1 = (m.f1 != null) ? m.f1 : 2;
  const trailer = m.trailer || Buffer.from("RSCC", "latin1");
  const b = Buffer.from(rsrc);
  if (b.slice(0, 4).toString("latin1") !== "RSRC") throw new Error("rsrcToRscc: не RSRC");
  for (const pos of rsrcOffsetFieldPositions(b)) {
    const v = Number(b.readBigUInt64LE(pos));
    b.writeBigUInt64LE(BigInt(v - 4), pos);
  }
  const payload = b.slice(4);
  const n = Math.floor(payload.length / chunkSize) + 1; // : как FileAccessCompressed Godot
  const chunks = [];
  for (let i = 0; i < n; i++) {
    const part = payload.slice(i * chunkSize, (i + 1) * chunkSize);
    chunks.push(zlib.zstdCompressSync(part)); // пустой хвостовой блок — валидный zstd-фрейм
  }
  const head = Buffer.alloc(16 + 4 * n);
  head.write("RSCC", 0, "latin1");
  head.writeUInt32LE(f1 >>> 0, 4);
  head.writeUInt32LE(chunkSize >>> 0, 8);
  head.writeUInt32LE(payload.length >>> 0, 12);
  for (let i = 0; i < n; i++) head.writeUInt32LE(chunks[i].length >>> 0, 16 + i * 4);
  return Buffer.concat([head, ...chunks, trailer]);
}

function scaleNumericVariant(buf, start, type, opt, factor) {
  if (type === RV.INT) {
    const v = buf.readInt32LE(start + 4);
    if (!(v > 0)) return false;
    const nv = Math.max(6, Math.round(v * factor));
    if (nv === v) return false;
    buf.writeInt32LE(nv, start + 4);
    return true;
  }
  if (type === RV.INT64) {
    const v = Number(buf.readBigInt64LE(start + 4));
    if (!(v > 0)) return false;
    const nv = Math.max(6, Math.round(v * factor));
    if (nv === v) return false;
    buf.writeBigInt64LE(BigInt(nv), start + 4);
    return true;
  }
  if (type === RV.FLOAT || type === RV.DOUBLE) {
    const f64 = (type === RV.DOUBLE) || !!(opt && opt.real64);
    const v = f64 ? buf.readDoubleLE(start + 4) : buf.readFloatLE(start + 4);
    if (!(v > 0) || !Number.isFinite(v)) return false;
    const nv = Math.max(6, Math.round(v * factor * 100) / 100);
    if (nv === v) return false;
    if (f64) buf.writeDoubleLE(nv, start + 4); else buf.writeFloatLE(nv, start + 4);
    return true;
  }
  return false;
}

// Разбор PackedScene._bundled (словарь DICTIONARY): names/variants/nodes.
// Возвращает число изменённых числовых вариантов font_size.
function scaleBundledFontSizes(buf, dictProp, opt, factor, scaledStarts) {
  try {
    let p = dictProp.start + 4;
    let dn = buf.readUInt32LE(p); p += 4; dn &= 0x7fffffff;
    let namesV = null, variantsV = null, nodesV = null;
    for (let i = 0; i < dn; i++) {
      const k = rsrcVariant(buf, p, opt); p = k.end;
      const v = rsrcVariant(buf, p, opt); p = v.end;
      const key = k.str ? k.str.str : null;
      if (key === "names") namesV = v;
      else if (key === "variants") variantsV = v;
      else if (key === "nodes") nodesV = v;
    }
    if (!namesV || namesV.type !== RV.PACKED_STRING_ARRAY ||
        !variantsV || variantsV.type !== RV.ARRAY ||
        !nodesV || nodesV.type !== RV.PACKED_INT32_ARRAY) return 0;
    let q = namesV.start + 4;
    const nameCount = buf.readUInt32LE(q); q += 4;
    const names = [];
    for (let i = 0; i < nameCount; i++) {
      const s = unicodeString(buf, q);
      names.push(s.str);
      q = s.end;
    }
    let vq = variantsV.start + 4;
    let vn = buf.readUInt32LE(vq); vq += 4; vn &= 0x7fffffff;
    const variants = [];
    for (let i = 0; i < vn; i++) {
      const v = rsrcVariant(buf, vq, opt);
      variants.push(v);
      vq = v.end;
    }
    const nodesCount = buf.readUInt32LE(nodesV.start + 4);
    const nodesOff = nodesV.start + 8;
    const intAt = (i) => buf.readInt32LE(nodesOff + i * 4);
    const used = new Set();
    let idx = 0;
    while (idx + 5 <= nodesCount) {
      idx += 5;                                  // parent, owner, type, name_index, instance
      if (idx >= nodesCount) break;
      const pc = intAt(idx++);
      if (pc < 0 || idx + pc * 2 > nodesCount) break;
      for (let j = 0; j < pc; j++) {
        const ni = intAt(idx++);
        const vi = intAt(idx++);
        const nameIdx = ni & 0x3fffffff;         // FLAG_PROP_NAME_MASK
        if (nameIdx < names.length && vi >= 0 && vi < variants.length && isFontSizePropName(names[nameIdx])) {
          used.add(vi);
        }
      }
      if (idx >= nodesCount) break;
      const gc = intAt(idx++);
      if (gc < 0 || idx + gc > nodesCount) break;
      idx += gc;
    }
    let count = 0;
    for (const vi of used) {
      const v = variants[vi];
      if (!isNumericVariantType(v.type) || scaledStarts.has(v.start)) continue;
      scaledStarts.add(v.start);
      if (scaleNumericVariant(buf, v.start, v.type, opt, factor)) count++;
    }
    return count;
  } catch (e) { return 0; }
}

// Масштаб font_size в бинарном RSRC/RSCC (.scn/.res): свойства-ресурсы
// (Theme) и PackedScene._bundled. Возвращает {buf, changed, count}.
function scaleFontSizesInRsrc(buf, scalePct) {
  const scale = Number(scalePct);
  if (!(scale > 0) || scale === 100) return { buf: buf, changed: false, count: 0 };
  const factor = scale / 100;
  if (!Buffer.isBuffer(buf) || buf.length < 24) throw new Error("не RSRC/RSCC-ресурс");
  const magic = buf.slice(0, 4).toString("latin1");
  let work, meta = null;
  if (magic === "RSCC") { const d = rsccDecode(buf); work = Buffer.from(d.rsrc); meta = d.meta; }
  else if (magic === "RSRC") work = Buffer.from(buf);
  else throw new Error("не RSRC/RSCC-ресурс");
  const rs = parseRsrc(work);
  const opt = rs.opt;
  const scaledStarts = new Set();
  let count = 0;
  for (const res of rs.resources) {
    for (const pr of res.props) {
      if (isFontSizePropName(pr.name) && isNumericVariantType(pr.type)) {
        if (scaledStarts.has(pr.start)) continue;
        scaledStarts.add(pr.start);
        if (scaleNumericVariant(work, pr.start, pr.type, opt, factor)) count++;
      } else if (pr.name === "_bundled" && pr.type === RV.DICTIONARY) {
        count += scaleBundledFontSizes(work, pr, opt, factor, scaledStarts);
      }
    }
  }
  if (!count) return { buf: buf, changed: false, count: 0 };
  const out = meta ? rsrcToRscc(work, meta) : work;
  return { buf: out, changed: true, count: count };
}

// Подмена FontFile.data (PACKED_BYTE_ARRAY) на наш TTF во всех FontFile
// ресурсах RSRC/RSCC (.fontdata). Возвращает {buf, changed, count}.
function patchFontFileDataInRsrc(buf, ttf) {
  if (!Buffer.isBuffer(buf) || !Buffer.isBuffer(ttf)) throw new Error("fontdata: нужны буферы");
  const magic = buf.slice(0, 4).toString("latin1");
  let work, meta = null;
  if (magic === "RSCC") { const d = rsccDecode(buf); work = Buffer.from(d.rsrc); meta = d.meta; }
  else if (magic === "RSRC") work = Buffer.from(buf);
  else throw new Error("fontdata: не RSRC/RSCC-ресурс");
  const rs = parseRsrc(work);
  const splices = [];
  let count = 0;
  for (const res of rs.resources) {
    if (res.type !== "FontFile") continue;
    const pr = res.props.find((x) => x.name === "data");
    if (!pr || pr.type !== RV.PACKED_BYTE_ARRAY) continue;
    const curLen = work.readUInt32LE(pr.start + 4);
    if (pr.start + 8 + curLen <= work.length) {
      const cur = work.slice(pr.start + 8, pr.start + 8 + curLen);
      if (cur.length === ttf.length && cur.equals(ttf)) continue;
    }
    const pad = (4 - (ttf.length % 4)) % 4;
    const variant = Buffer.alloc(8 + ttf.length + pad);
    variant.writeUInt32LE(RV.PACKED_BYTE_ARRAY, 0);
    variant.writeUInt32LE(ttf.length, 4);
    ttf.copy(variant, 8);
    splices.push({ start: pr.start, end: pr.end, data: variant });
    count++;
  }
  if (!count) return { buf: buf, changed: false, count: 0 };
  const out = applySplices(work, splices, rs.intRes.map((ir) => ({ pos: ir.ofsPos, value: ir.offset })));
  return { buf: meta ? rsrcToRscc(out, meta) : out, changed: true, count: count };
}

module.exports = {
  // поиск/перевод
  findTextEntry, extractCandidates, applyEdits, translateEntry, // см. ниже
  KINDS, KIND_ORDER,
  // низкоуровневое (тесты/диагностика)
  looksLikeText, guessLang, smazDecompress,
  parseRsrc, applySplices, rsrcVariant, rsrcStringVariant, RV,
  optTranslationParse, optTranslationEntries, optTranslationApply,
  poExtract, poApply, poEscape, poUnescape,
  tscnExtract, tscnApply, tscnEscape, tscnUnescape,
  gdExtract, gdApply, gdScan,
  gdcDecompress, gdcCompress, gdcConstants, gdcExtract, gdcApply,
  scnExtract, scnApply,
  // шрифты: масштаб размеров и подмена FontFile.data
  isFontSizePropName,
  scaleFontSizesInText, addDynamicFontFallback,
  rsccToRsrc, rsrcToRscc,
  scaleFontSizesInRsrc, patchFontFileDataInRsrc
};


// ------------------------------------------------------------
// 11. Перевод ресурса: перевести до limit строк и вернуть новый буфер
//     translateFn(text, fromLang) -> Promise<string>
// ------------------------------------------------------------
async function translateEntry(kind, raw, translateFn, limit) {
  limit = Math.max(1, Number(limit) || 1);
  const info = extractCandidates(kind, raw);
  const lang = info.lang || "ja";
  const edits = [];
  const translated = [];
  let attempts = 0;
  let failures = 0;
  for (const it of info.items) {
    if (translated.length >= limit) break;
    if (attempts >= limit * 4 + 4) break;
    attempts++;
    let dst = null;
    try { dst = await translateFn(it.text, lang); } catch (e) { failures++; continue; }
    dst = String(dst == null ? "" : dst).trim();
    if (!dst || dst === it.text) { failures++; continue; }
    edits.push({ id: it.id, text: dst });
    translated.push({ src: it.text, dst });
  }
  if (!translated.length) return { data: null, translated: [], lang, candidates: info.items.length, failures };
  const data = applyEdits(kind, raw, edits);
  return { data, translated, lang, candidates: info.items.length, failures };
}
module.exports.translateEntry = translateEntry;
