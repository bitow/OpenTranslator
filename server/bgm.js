'use strict';
// ============================================================
// OpenTranslator — BGM-плеер (, аналог initBGMPlayer/BGMPlayer
// у оригинала). Сервер сканирует папку игры на аудиодорожки
// (ogg/mp3/wav) и отдаёт их UI-карточке «BGM» на вкладке Главная;
// играет <audio> в браузерной оболочке, а не в игре.
// ============================================================
const fs = require('fs');
const path = require('path');

// Расширение -> MIME для <audio src>.
const AUDIO_EXT = { '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };

// Папки, которые пропускаем при скане (мусор/шум).
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn']);

const MAX_DEPTH = 6;     // глубина рекурсии от папки игры
const MAX_TRACKS = 500;  // потолок плейлиста (big-паки не ломают UI)

// Рекурсивный скан папки игры (dirname(exe)) на аудиофайлы.
// Возвращает [{ name, rel, size, mime }], отсортированные по rel-пути.
// rel — путь в slashes относительно папки игры (ключ для /api/bgm/file).
function scanGameAudio(exe) {
  const dir = path.dirname(String(exe || ''));
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  (function walk(d, rel, depth) {
    if (depth > MAX_DEPTH || out.length >= MAX_TRACKS) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of ents) {
      if (out.length >= MAX_TRACKS) return;
      const full = path.join(d, ent.name);
      const relPath = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        // renpy/common содержит _silence.ogg и прочие техзаглушки — пропускаем.
        if (ent.name === 'common' && path.basename(d) === 'renpy') continue;
        walk(full, relPath, depth + 1);
      } else if (ent.isFile()) {
        const mime = AUDIO_EXT[path.extname(ent.name).toLowerCase()];
        if (!mime) continue;
        let size = 0;
        try { size = fs.statSync(full).size; } catch (e) { continue; }
        out.push({ name: ent.name, rel: relPath, size: size, mime: mime });
      }
    }
  })(dir, '', 0);
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

// Разрешить rel-путь трека внутри папки игры (защита от ../-тревела).
// null, если путь вне папки игры или файла нет.
function resolveTrack(exe, rel) {
  const dir = path.normalize(path.dirname(String(exe || '')));
  const full = path.normalize(path.join(dir, String(rel || '')));
  if (full !== dir && !full.startsWith(dir + path.sep)) return null;
  // только аудио-расширения (иначе через rel читался любой
  // файл папки игры — .exe, .json и т.д.).
  if (!AUDIO_EXT[path.extname(full).toLowerCase()]) return null;
  try {
    if (!fs.statSync(full).isFile()) return null;
    // realpath-проверка: symlink/джанкшн не должен выводить за папку игры.
    const realDir = fs.realpathSync(dir);
    const realFull = fs.realpathSync(full);
    if (!realFull.startsWith(realDir + path.sep)) return null;
  } catch (e) { return null; }
  return full;
}

module.exports = { scanGameAudio, resolveTrack, AUDIO_EXT };