'use strict';
// ============================================================
// OpenTranslator 0.90 — безопасный JSON для переменных (var.json).
//
// Чистые функции без зависимостей и без сети:
//   validateJsonText(text, limits?) -> { ok, valid, errors, value, normalized, bytes, depth, valueType, limits }
//   validateValue(v, limits?)       -> { ok, valid, errors, depth, valueType, limits }
//   normalize(v)                    -> стабильная JSON-строка (сортировка ключей, компактно)
//   serializeValue(v, limits?)      -> безопасная JSON-строка любого значения (циклы/глубина/не-JSON типы)
//   valueType(v)                    -> 'object' | 'array' | 'primitive'
//   diffJson(a, b, max?)            -> [{ path, from, to }]
//
// Правила (0.90, docs/REPORT-090.md):
//   - строгий JSON.parse (никакого eval/Function/послаблений);
//   - лимиты по умолчанию: maxBytes 65536, maxDepth 16, maxKeys 2000,
//     maxArray 5000, maxString 4000;
//   - запрещены ключи __proto__ / constructor / prototype (в любом месте);
//   - только конечные числа (1e999 -> Infinity — ошибка);
//   - глубина и весь обход — итеративно (стек), без рекурсии глубже лимита.
// ============================================================

const DEFAULT_LIMITS = Object.freeze({
  maxBytes: 65536,
  maxDepth: 16,
  maxKeys: 2000,
  maxArray: 5000,
  maxString: 4000
});

const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ERRORS = 20;
const DEFAULT_DIFF_MAX = 200;
const MAX_DIFF_NODES = 20000;
const MAX_DIFF_DEPTH = 64;

// Лимиты из аргумента с проверкой (мусор/отрицательные значения -> дефолт).
function resolveLimits(limits) {
  const src = (limits && typeof limits === 'object' && !Array.isArray(limits)) ? limits : {};
  const out = {};
  for (const k of Object.keys(DEFAULT_LIMITS)) {
    const v = Number(src[k]);
    out[k] = (Number.isFinite(v) && v > 0) ? Math.floor(v) : DEFAULT_LIMITS[k];
  }
  return out;
}

// Тип значения для API/UI: object | array | primitive (null — primitive).
function valueType(v) {
  if (Array.isArray(v)) return 'array';
  if (v !== null && typeof v === 'object') return 'object';
  return 'primitive';
}

// Путь к ключу объекта: $.a / $["a.b"]; к элементу массива: $[0].
function keyPath(base, key) {
  const k = String(key);
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)) return base + '.' + k;
  return base + '[' + JSON.stringify(k) + ']';
}
function indexPath(base, i) {
  return base + '[' + i + ']';
}

// JSON-строка с защитой от исключений (одиночные суррогаты и т.п.).
function jsonString(s) {
  try {
    const out = JSON.stringify(String(s));
    return out === undefined ? '""' : out;
  } catch (e) {
    return '""';
  }
}

// ============================================================
// Итеративная проверка значения (уже разобранного JSON.parse или
// переданного из кода). Возвращает ошибки с путями, глубину и тип.
// Циклы ловятся по стеке предков (WeakSet + leave-метки), а не по
// «уже видели» — общие (не циклические) подобъекты допустимы.
// ============================================================
function validateValue(value, limits) {
  const lim = resolveLimits(limits);
  const errors = [];
  const addErr = (path, message) => {
    if (errors.length < MAX_ERRORS) errors.push({ path: path, message: message });
  };
  let depth = 0;
  let totalKeys = 0;
  const ancestors = new WeakSet();
  // Записи стека: { v, path, depth } или { leave: obj }.
  const stack = [{ v: value, path: '$', depth: 0 }];
  while (stack.length) {
    if (errors.length >= MAX_ERRORS) break;
    const cur = stack.pop();
    if (cur && cur.leave) { ancestors.delete(cur.leave); continue; }
    const v = cur.v;
    const path = cur.path;
    const d = cur.depth;
    if (v === null) continue;
    const t = typeof v;
    if (t === 'string') {
      if (v.length > lim.maxString) addErr(path, 'строка длиннее ' + lim.maxString + ' символов');
      continue;
    }
    if (t === 'number') {
      if (!Number.isFinite(v)) addErr(path, 'число должно быть конечным');
      continue;
    }
    if (t === 'boolean') continue;
    if (t !== 'object') {
      addErr(path, 'недопустимый тип значения: ' + t);
      continue;
    }
    if (ancestors.has(v)) {
      addErr(path, 'циклическая ссылка');
      continue;
    }
    const level = d + 1;
    if (level > lim.maxDepth) {
      addErr(path, 'глубина вложенности больше ' + lim.maxDepth);
      continue;
    }
    if (level > depth) depth = level;
    ancestors.add(v);
    // leave-метка снимается после всех потомков (кладём её раньше потомков).
    stack.push({ leave: v });
    if (Array.isArray(v)) {
      if (v.length > lim.maxArray) {
        addErr(path, 'массив длиннее ' + lim.maxArray + ' элементов');
        continue;
      }
      for (let i = v.length - 1; i >= 0; i--) {
        stack.push({ v: v[i], path: indexPath(path, i), depth: level });
      }
    } else {
      const keys = Object.keys(v);
      totalKeys += keys.length;
      if (totalKeys > lim.maxKeys) {
        addErr(path, 'ключей больше ' + lim.maxKeys);
        continue;
      }
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i];
        const cp = keyPath(path, k);
        if (BAD_KEYS.has(k)) {
          addErr(cp, 'запрещённый ключ: ' + k);
          continue;
        }
        if (k.length > lim.maxString) {
          addErr(cp, 'ключ длиннее ' + lim.maxString + ' символов');
          continue;
        }
        stack.push({ v: v[k], path: cp, depth: level });
      }
    }
  }
  const ok = errors.length === 0;
  return {
    ok: ok,
    valid: ok,
    errors: errors,
    depth: depth,
    valueType: valueType(value),
    limits: lim
  };
}

// ============================================================
// Итеративная стабильная сериализация в JSON:
//   - ключи объектов сортируются;
//   - прототипные ключи не выводятся;
//   - undefined/function/symbol в массиве -> null, в объекте опускаются;
//   - не-JSON значения безопасно заменяются (BigInt -> строка, не конечное
//     число -> null), цикл -> "[circular]", глубже maxDepth -> "[max-depth]".
// Результат всегда валидный JSON (строка).
// ============================================================
const TEXT_CIRCULAR = JSON.stringify('[circular]');
const TEXT_MAX_DEPTH = JSON.stringify('[max-depth]');

function stableStringify(root, maxDepth) {
  const md = (Number.isFinite(maxDepth) && maxDepth > 0) ? Math.floor(maxDepth) : DEFAULT_LIMITS.maxDepth;
  const out = [];
  const ancestors = new WeakSet();
  // { t:'v', v, depth } | { t:'s', s } (готовая строка) | { t:'leave', o }
  const stack = [{ t: 'v', v: root, depth: 0 }];
  while (stack.length) {
    const it = stack.pop();
    if (it.t === 's') { out.push(it.s); continue; }
    if (it.t === 'leave') { ancestors.delete(it.o); continue; }
    const v = it.v;
    const d = it.depth;
    if (v === null || v === undefined) { out.push('null'); continue; }
    const tv = typeof v;
    if (tv === 'string') { out.push(jsonString(v)); continue; }
    if (tv === 'number') {
      out.push(Number.isFinite(v) ? JSON.stringify(v) : 'null');
      continue;
    }
    if (tv === 'boolean') { out.push(v ? 'true' : 'false'); continue; }
    if (tv === 'bigint') { out.push(jsonString(String(v))); continue; }
    if (tv === 'function' || tv === 'symbol') { out.push('null'); continue; }
    if (tv !== 'object') { out.push('null'); continue; }
    if (ancestors.has(v)) { out.push(TEXT_CIRCULAR); continue; }
    const level = d + 1;
    if (level > md) { out.push(TEXT_MAX_DEPTH); continue; }
    ancestors.add(v);
    stack.push({ t: 'leave', o: v });
    if (Array.isArray(v)) {
      stack.push({ t: 's', s: ']' });
      for (let i = v.length - 1; i >= 0; i--) {
        const child = v[i];
        const ct = typeof child;
        if (child === undefined || ct === 'function' || ct === 'symbol') {
          stack.push({ t: 's', s: 'null' });
        } else {
          stack.push({ t: 'v', v: child, depth: level });
        }
        if (i > 0) stack.push({ t: 's', s: ',' });
      }
      stack.push({ t: 's', s: '[' });
    } else {
      const keys = Object.keys(v).sort();
      const entries = [];
      for (const k of keys) {
        if (BAD_KEYS.has(k)) continue;
        const child = v[k];
        const ct = typeof child;
        if (child === undefined || ct === 'function' || ct === 'symbol') continue;
        entries.push([k, child]);
      }
      if (entries.length === 0) {
        stack.push({ t: 's', s: '{}' });
        continue;
      }
      stack.push({ t: 's', s: '}' });
      for (let i = entries.length - 1; i >= 0; i--) {
        stack.push({ t: 'v', v: entries[i][1], depth: level });
        stack.push({ t: 's', s: ':' });
        stack.push({ t: 's', s: jsonString(entries[i][0]) });
        if (i > 0) stack.push({ t: 's', s: ',' });
      }
      stack.push({ t: 's', s: '{' });
    }
  }
  return out.join('');
}

// Стабильная нормализация JSON-значения (строка, ключи отсортированы).
function normalize(v) {
  return stableStringify(v, 1000);
}

// Безопасная JSON-строка любого значения (циклы/глубина/не-JSON типы не роняют).
function serializeValue(v, limits) {
  const lim = resolveLimits(limits);
  return stableStringify(v, lim.maxDepth);
}

// ============================================================
// Строгий разбор и проверка JSON-текста.
// Возвращает:
//   ok/valid     — прошёл ли текст проверку;
//   errors       — [{ path, message }] (до 20 штук);
//   value        — разобранное значение (только при ok);
//   normalized   — стабильная компактная JSON-строка (только при ok);
//   bytes        — размер normalized в UTF-8 байтах;
//   depth        — макс. глубина контейнеров (0 у примитива);
//   valueType    — object | array | primitive | null;
//   limits       — фактически применённые лимиты.
// ============================================================
function validateJsonText(text, limits) {
  const lim = resolveLimits(limits);
  const errors = [];
  const base = {
    ok: false, valid: false, errors: errors, value: undefined,
    normalized: '', bytes: 0, depth: 0, valueType: null, limits: lim
  };
  if (typeof text !== 'string') {
    errors.push({ path: '$', message: 'ожидалась строка JSON' });
    return base;
  }
  let textBytes = 0;
  try { textBytes = Buffer.byteLength(text, 'utf8'); } catch (e) { textBytes = text.length; }
  if (textBytes > lim.maxBytes) {
    errors.push({ path: '$', message: 'JSON больше ' + lim.maxBytes + ' байт (' + textBytes + ')' });
    base.bytes = textBytes;
    return base;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    errors.push({ path: '$', message: 'некорректный JSON: ' + String(e && e.message || e) });
    return base;
  }
  const vres = validateValue(parsed, lim);
  if (!vres.ok) {
    for (const er of vres.errors) {
      if (errors.length < MAX_ERRORS) errors.push(er);
    }
    base.depth = vres.depth;
    base.bytes = textBytes;
    return base;
  }
  const normalized = stableStringify(parsed, lim.maxDepth);
  let nbytes = 0;
  try { nbytes = Buffer.byteLength(normalized, 'utf8'); } catch (e) { nbytes = normalized.length; }
  if (nbytes > lim.maxBytes) {
    errors.push({ path: '$', message: 'JSON больше ' + lim.maxBytes + ' байт (' + nbytes + ')' });
    base.bytes = nbytes;
    base.depth = vres.depth;
    return base;
  }
  return {
    ok: true, valid: true, errors: errors, value: parsed,
    normalized: normalized, bytes: nbytes, depth: vres.depth,
    valueType: valueType(parsed), limits: lim
  };
}

// ============================================================
// Простой diff двух JSON-значений: [{ path, from, to }].
//   - добавленный ключ: from === undefined; удалённый: to === undefined;
//   - массивы сравниваются по индексам (длина учитывается);
//   - порядок детерминированный (ключи по алфавиту, индексы по возрастанию);
//   - обход итеративный, пары-циклы пропускаются (не падаем/не зависаем),
//     число узлов и глубина ограничены;
//   - max — максимум записей (по умолчанию 200).
// ============================================================
function diffJson(a, b, max) {
  const lim = (Number.isFinite(Number(max)) && Number(max) > 0) ? Math.floor(Number(max)) : DEFAULT_DIFF_MAX;
  const out = [];
  if (a === b) return out;
  const isObj = (v) => v !== null && typeof v === 'object';
  const seenPairs = new WeakMap();
  const pairSeen = (x, y) => {
    let set = seenPairs.get(x);
    if (!set) { set = new WeakSet(); seenPairs.set(x, set); }
    if (set.has(y)) return true;
    set.add(y);
    return false;
  };
  let visited = 0;
  // { a, b, path, depth }
  const stack = [{ a: a, b: b, path: '$', depth: 0 }];
  while (stack.length && out.length < lim) {
    if (++visited > MAX_DIFF_NODES) break;
    const cur = stack.pop();
    const va = cur.a;
    const vb = cur.b;
    const path = cur.path;
    if (va === vb) continue;
    const oa = isObj(va);
    const ob = isObj(vb);
    const ta = Array.isArray(va);
    const tb = Array.isArray(vb);
    if (oa && ob && ta === tb) {
      if (cur.depth >= MAX_DIFF_DEPTH) {
        out.push({ path: path, from: va, to: vb });
        continue;
      }
      if (pairSeen(va, vb)) continue;
      const level = cur.depth + 1;
      if (ta) {
        const len = Math.max(va.length, vb.length);
        for (let i = len - 1; i >= 0; i--) {
          const hasA = i < va.length;
          const hasB = i < vb.length;
          stack.push({
            a: hasA ? va[i] : undefined,
            b: hasB ? vb[i] : undefined,
            path: indexPath(path, i),
            depth: level
          });
        }
      } else {
        const keys = Array.from(new Set(Object.keys(va).concat(Object.keys(vb)))).sort();
        for (let i = keys.length - 1; i >= 0; i--) {
          const k = keys[i];
          const hasA = Object.prototype.hasOwnProperty.call(va, k);
          const hasB = Object.prototype.hasOwnProperty.call(vb, k);
          stack.push({
            a: hasA ? va[k] : undefined,
            b: hasB ? vb[k] : undefined,
            path: keyPath(path, k),
            depth: level
          });
        }
      }
      continue;
    }
    out.push({ path: path, from: va, to: vb });
  }
  return out;
}

module.exports = {
  DEFAULT_LIMITS,
  BAD_KEYS,
  DEFAULT_DIFF_MAX,
  resolveLimits,
  valueType,
  validateValue,
  validateJsonText,
  normalize,
  serializeValue,
  diffJson
};
