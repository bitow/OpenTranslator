'use strict';
// ============================================================
// OpenTranslator 0.88 — картинки RPG Maker для инспектора.
// Ищет файл в корне игры и в www/ (раскладка MV), в том числе
// зашифрованный: .rpgmvp (MV) и .png_ (MZ).
//
// Формат: 16 байт заголовка «RPGMV…», затем файл, у которого первые 16 байт
// ксорены ключом проекта. У любого PNG эти 16 байт одинаковы (сигнатура и
// начало IHDR), поэтому ключ не нужен.
// ============================================================
const PNG_HEAD = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const RPGMV = Buffer.from('RPGMV\0\0\0', 'latin1');

function candidates(file) {
  const names = [String(file)];
  if (/\.png$/i.test(file)) names.push(file.replace(/\.png$/i, '.rpgmvp'), file.replace(/\.png$/i, '.png_'));
  return names.concat(names.map(n => 'www/' + n));
}

function decrypt(buf) {
  if (buf.length < 32 || !buf.subarray(0, RPGMV.length).equals(RPGMV)) return null;
  return Buffer.concat([PNG_HEAD, buf.subarray(32)]);
}

module.exports = { candidates, decrypt };
