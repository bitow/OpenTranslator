'use strict';
// ============================================================
// OpenTranslator — LZString (base64) для сохранений RPG Maker MV/MZ.
//
// Порт алгоритма lz-string (pieroxy/lz-string, MIT) на чистый JS без
// зависимостей: compressToBase64 / decompressFromBase64 (плюс
// compress/decompress по умолчанию, как в оригинале).
//
// Формат .rpgsave/.rmmzsave: MZ (и часть MV-плагинов) пишет
// LZString.compressToBase64(JSON.stringify(contents)); читать нужно
// ровно тем же алгоритмом, иначе JSON не распакуется.
//
// Совместимость: вывод побайтно совпадает с lz-string 1.4.4/1.5.0
// (проверено известными векторами в tests/saveeditor-092.test.js).
// ============================================================

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
const baseReverseCache = Object.create(null);

function getBaseValue(alphabet, character) {
  let map = baseReverseCache[alphabet];
  if (!map) {
    map = Object.create(null);
    for (let i = 0; i < alphabet.length; i++) map[alphabet.charAt(i)] = i;
    baseReverseCache[alphabet] = map;
  }
  const v = map[character];
  return v === undefined ? 0 : v;
}

// ------------------------------------------------------------
// Сжатие: поток кодов переменной длины (2..N бит) упаковывается
// по bitsPerChar бит в один символ через getCharFromInt.
// ------------------------------------------------------------
function _compress(uncompressed, bitsPerChar, getCharFromInt) {
  if (uncompressed == null) return '';
  const contextDictionary = Object.create(null);
  const contextDictionaryToCreate = Object.create(null);
  let contextC = '';
  let contextWc = '';
  let contextW = '';
  let contextEnlargeIn = 2;      // первый код (3) не учитываем при росте разрядности
  let contextDictSize = 3;
  let contextNumBits = 2;
  const contextData = [];
  let contextDataVal = 0;
  let contextDataPosition = 0;
  let i;
  let value;

  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  for (let ii = 0; ii < uncompressed.length; ii += 1) {
    contextC = uncompressed.charAt(ii);
    if (!has(contextDictionary, contextC)) {
      contextDictionary[contextC] = contextDictSize++;
      contextDictionaryToCreate[contextC] = true;
    }

    contextWc = contextW + contextC;
    if (has(contextDictionary, contextWc)) {
      contextW = contextWc;
    } else {
      if (has(contextDictionaryToCreate, contextW)) {
        if (contextW.charCodeAt(0) < 256) {
          for (i = 0; i < contextNumBits; i++) {
            contextDataVal = contextDataVal << 1;
            if (contextDataPosition === bitsPerChar - 1) {
              contextDataPosition = 0;
              contextData.push(getCharFromInt(contextDataVal));
              contextDataVal = 0;
            } else {
              contextDataPosition++;
            }
          }
          value = contextW.charCodeAt(0);
          for (i = 0; i < 8; i++) {
            contextDataVal = (contextDataVal << 1) | (value & 1);
            if (contextDataPosition === bitsPerChar - 1) {
              contextDataPosition = 0;
              contextData.push(getCharFromInt(contextDataVal));
              contextDataVal = 0;
            } else {
              contextDataPosition++;
            }
            value = value >> 1;
          }
        } else {
          value = 1;
          for (i = 0; i < contextNumBits; i++) {
            contextDataVal = (contextDataVal << 1) | value;
            if (contextDataPosition === bitsPerChar - 1) {
              contextDataPosition = 0;
              contextData.push(getCharFromInt(contextDataVal));
              contextDataVal = 0;
            } else {
              contextDataPosition++;
            }
            value = 0;
          }
          value = contextW.charCodeAt(0);
          for (i = 0; i < 16; i++) {
            contextDataVal = (contextDataVal << 1) | (value & 1);
            if (contextDataPosition === bitsPerChar - 1) {
              contextDataPosition = 0;
              contextData.push(getCharFromInt(contextDataVal));
              contextDataVal = 0;
            } else {
              contextDataPosition++;
            }
            value = value >> 1;
          }
        }
        contextEnlargeIn--;
        if (contextEnlargeIn === 0) {
          contextEnlargeIn = Math.pow(2, contextNumBits);
          contextNumBits++;
        }
        delete contextDictionaryToCreate[contextW];
      } else {
        value = contextDictionary[contextW];
        for (i = 0; i < contextNumBits; i++) {
          contextDataVal = (contextDataVal << 1) | (value & 1);
          if (contextDataPosition === bitsPerChar - 1) {
            contextDataPosition = 0;
            contextData.push(getCharFromInt(contextDataVal));
            contextDataVal = 0;
          } else {
            contextDataPosition++;
          }
          value = value >> 1;
        }
      }
      contextEnlargeIn--;
      if (contextEnlargeIn === 0) {
        contextEnlargeIn = Math.pow(2, contextNumBits);
        contextNumBits++;
      }
      // Добавляем wc в словарь.
      contextDictionary[contextWc] = contextDictSize++;
      contextW = String(contextC);
    }
  }

  // Код для оставшегося w.
  if (contextW !== '') {
    if (has(contextDictionaryToCreate, contextW)) {
      if (contextW.charCodeAt(0) < 256) {
        for (i = 0; i < contextNumBits; i++) {
          contextDataVal = contextDataVal << 1;
          if (contextDataPosition === bitsPerChar - 1) {
            contextDataPosition = 0;
            contextData.push(getCharFromInt(contextDataVal));
            contextDataVal = 0;
          } else {
            contextDataPosition++;
          }
        }
        value = contextW.charCodeAt(0);
        for (i = 0; i < 8; i++) {
          contextDataVal = (contextDataVal << 1) | (value & 1);
          if (contextDataPosition === bitsPerChar - 1) {
            contextDataPosition = 0;
            contextData.push(getCharFromInt(contextDataVal));
            contextDataVal = 0;
          } else {
            contextDataPosition++;
          }
          value = value >> 1;
        }
      } else {
        value = 1;
        for (i = 0; i < contextNumBits; i++) {
          contextDataVal = (contextDataVal << 1) | value;
          if (contextDataPosition === bitsPerChar - 1) {
            contextDataPosition = 0;
            contextData.push(getCharFromInt(contextDataVal));
            contextDataVal = 0;
          } else {
            contextDataPosition++;
          }
          value = 0;
        }
        value = contextW.charCodeAt(0);
        for (i = 0; i < 16; i++) {
          contextDataVal = (contextDataVal << 1) | (value & 1);
          if (contextDataPosition === bitsPerChar - 1) {
            contextDataPosition = 0;
            contextData.push(getCharFromInt(contextDataVal));
            contextDataVal = 0;
          } else {
            contextDataPosition++;
          }
          value = value >> 1;
        }
      }
      contextEnlargeIn--;
      if (contextEnlargeIn === 0) {
        contextEnlargeIn = Math.pow(2, contextNumBits);
        contextNumBits++;
      }
      delete contextDictionaryToCreate[contextW];
    } else {
      value = contextDictionary[contextW];
      for (i = 0; i < contextNumBits; i++) {
        contextDataVal = (contextDataVal << 1) | (value & 1);
        if (contextDataPosition === bitsPerChar - 1) {
          contextDataPosition = 0;
          contextData.push(getCharFromInt(contextDataVal));
          contextDataVal = 0;
        } else {
          contextDataPosition++;
        }
        value = value >> 1;
      }
    }
    contextEnlargeIn--;
    if (contextEnlargeIn === 0) {
      contextEnlargeIn = Math.pow(2, contextNumBits);
      contextNumBits++;
    }
  }

  // Маркер конца потока (код 2).
  value = 2;
  for (i = 0; i < contextNumBits; i++) {
    contextDataVal = (contextDataVal << 1) | (value & 1);
    if (contextDataPosition === bitsPerChar - 1) {
      contextDataPosition = 0;
      contextData.push(getCharFromInt(contextDataVal));
      contextDataVal = 0;
    } else {
      contextDataPosition++;
    }
    value = value >> 1;
  }

  // Дописываем последний символ.
  while (true) {
    contextDataVal = contextDataVal << 1;
    if (contextDataPosition === bitsPerChar - 1) {
      contextData.push(getCharFromInt(contextDataVal));
      break;
    } else {
      contextDataPosition++;
    }
  }
  return contextData.join('');
}

// ------------------------------------------------------------
// Распаковка. data.val — текущий символ, data.position — битовая
// маска (сдвигается вправо), data.index — номер следующего символа.
// ------------------------------------------------------------
function _decompress(length, resetValue, getNextValue) {
  const dictionary = [];
  let enlargeIn = 4;
  let dictSize = 4;
  let numBits = 3;
  let entry = '';
  const result = [];
  let i;
  let w;
  let bits;
  let resb;
  let maxpower;
  let power;
  let c;
  const data = { val: getNextValue(0), position: resetValue, index: 1 };

  const readBits = (count) => {
    let b = 0;
    let p = 1;
    const max = Math.pow(2, count);
    while (p !== max) {
      resb = data.val & data.position;
      data.position >>= 1;
      if (data.position === 0) {
        data.position = resetValue;
        data.val = getNextValue(data.index++);
      }
      b |= (resb > 0 ? 1 : 0) * p;
      p <<= 1;
    }
    return b;
  };

  bits = readBits(2);
  switch (bits) {
    case 0:
      c = String.fromCharCode(readBits(8));
      break;
    case 1:
      c = String.fromCharCode(readBits(16));
      break;
    case 2:
      return '';
    default:
      return null;
  }
  dictionary[3] = c;
  w = c;
  result.push(c);
  while (true) {
    if (data.index > length) return '';
    bits = readBits(numBits);

    switch (c = bits) {
      case 0:
        dictionary[dictSize++] = String.fromCharCode(readBits(8));
        c = dictSize - 1;
        enlargeIn--;
        break;
      case 1:
        dictionary[dictSize++] = String.fromCharCode(readBits(16));
        c = dictSize - 1;
        enlargeIn--;
        break;
      case 2:
        return result.join('');
      default:
        break;
    }

    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }

    if (dictionary[c] !== undefined) {
      entry = dictionary[c];
    } else if (c === dictSize) {
      entry = w + w.charAt(0);
    } else {
      return null;
    }
    result.push(entry);

    // Добавляем w + entry[0] в словарь.
    dictionary[dictSize++] = w + entry.charAt(0);
    enlargeIn--;
    w = entry;

    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits++;
    }
  }
}

// ------------------------------------------------------------
// Публичный API (имена как в lz-string).
// ------------------------------------------------------------
function compressToBase64(input) {
  if (input == null) return '';
  const res = _compress(input, 6, (a) => BASE64_ALPHABET.charAt(a));
  switch (res.length % 4) {
    default:
    case 0: return res;
    case 1: return res + '===';
    case 2: return res + '==';
    case 3: return res + '=';
  }
}

function decompressFromBase64(input) {
  if (input == null) return '';
  if (input === '') return null;
  return _decompress(input.length, 32, (index) => getBaseValue(BASE64_ALPHABET, input.charAt(index)));
}

function compress(input) {
  if (input == null) return '';
  return _compress(input, 16, (a) => String.fromCharCode(a));
}

function decompress(input) {
  if (input == null) return '';
  if (input === '') return null;
  return _decompress(input.length, 32768, (index) => input.charCodeAt(index));
}

module.exports = {
  compressToBase64,
  decompressFromBase64,
  compress,
  decompress,
  // Псевдонимы в стиле оригинала (LZString.compressToBase64).
  LZString: { compressToBase64, decompressFromBase64, compress, decompress }
};
