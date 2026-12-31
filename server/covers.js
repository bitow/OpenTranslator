'use strict';
// ============================================================
// OpenTranslator — обложки игр.
// Аналог cover + autoSearchCoverForNewGame у оригинала: обложка
// хранится в поле cover записи библиотеки как data URL
// (data:image/...;base64,...) — library.json самодостаточен,
// как пара <hash>.gljson + <hash>_pic у оригинала.
// Авто-поиск (без web): cover.jpg/png рядом с exe или в
// <ROOT>/games/<name>/cover.jpg — см. findCoverDataUrl.
// ============================================================
const fs = require('fs');
const path = require('path');

// MIME по расширению файла обложки.
const IMG_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif'
};

// Имена файлов обложки, которые ищем при авто-подстановке.
// gamLibConf_pic/gameLibConf_pic — оригинальные обложки Ot: лежат
// рядом с gameLibConf.gljson в папке игры (без расширения, PNG).
const COVER_NAMES = ['cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp', 'cover.gif',
  'gameLibConf_pic', 'gamLibConf_pic'];

// Потолок размера: ~2.5 МБ байтов => ~3.4 МБ base64 — влезает в
// 4-МБ лимит readBody (server/index.js), upload не обрывается.
const MAX_COVER_BYTES = 2.5 * 1024 * 1024;

// Magic-bytes -> MIME (для обложек без расширения: *_pic у оригинала).
function sniffMime(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 4 && buf.slice(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// Файл обложки -> data URL ('data:image/png;base64,...') или null,
// если файл не читается, не изображение или больше MAX_COVER_BYTES.
// MIME: по расширению, иначе по magic-bytes (gamLibConf_pic без расширения).
function fileToDataUrl(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_COVER_BYTES) return null;
    const buf = fs.readFileSync(file);
    const mime = IMG_MIME[path.extname(file).toLowerCase()] || sniffMime(buf);
    if (!mime) return null;
    return 'data:' + mime + ';base64,' + buf.toString('base64');
  } catch (e) {
    return null; // нет файла / нет доступа — не обложка
  }
}

// Кандидаты cover.* для записи: рядом с exe и в <root>/games/<name>/.
// Имя игры для папки sanitize-ится (те же символы, что запрещены в
// путях Windows), иначе имя с двоеточием («Demo: Special Edition») не найдётся.
function coverCandidates(rec, root) {
  const out = [];
  const exeDir = rec && rec.exe ? path.dirname(String(rec.exe)) : '';
  if (exeDir) for (const n of COVER_NAMES) out.push(path.join(exeDir, n));
  if (rec && rec.name && root) {
    let safe = String(rec.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120);
    // Имя игры '.'/'..' дало бы path.join(root,'games','..') — выход из games/.
    if (!safe || safe === '.' || safe === '..') safe = '_';
    for (const n of COVER_NAMES) out.push(path.join(root, 'games', safe, n));
  }
  return out;
}

// Авто-подстановка обложки: первый найденный cover.* -> { file, dataUrl }.
// Аналог autoSearchCoverForNewGame, но без web-поиска (решение: только
// локальные файлы — ручной upload + папка games/<name>/).
function findCoverDataUrl(rec, root) {
  for (const f of coverCandidates(rec, root)) {
    const dataUrl = fileToDataUrl(f);
    if (dataUrl) return { file: f, dataUrl: dataUrl };
  }
  return null;
}

// Расширенный локальный поиск обложки: depth ≤ 2 от папки игры, файлы
// с «обложечными» именами (cover/banner/header/box/thumb/icon/title/poster)
// с расширением картинки. Последний резерв, когда cover.* нет и Steam молчит.
const COVER_NAME_RE = /(cover|banner|header|box|thumb|icon|title|poster)/i;
const SKIP_DIRS = /^(node_modules|\.git|renpy|js|audio|bgm|movie|movies|video|videos|graphics|shader|shaders)$/i;
function scanCoverImage(gameDir) {
  if (!gameDir || !fs.existsSync(gameDir)) return null;
  let found = null;
  (function walk(d, depth) {
    if (found || depth > 2) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (found) return;
      const p2 = path.join(d, e.name);
      if (e.isDirectory()) {
        if (depth < 2 && !SKIP_DIRS.test(e.name)) walk(p2, depth + 1);
        continue;
      }
      if (!/\.(jpe?g|png|webp|gif)$/i.test(e.name)) continue;
      if (!COVER_NAME_RE.test(e.name)) continue;
      const dataUrl = fileToDataUrl(p2);
      if (dataUrl) found = dataUrl;
    }
  })(gameDir, 0);
  return found;
}

module.exports = { fileToDataUrl, coverCandidates, findCoverDataUrl, scanCoverImage, IMG_MIME, MAX_COVER_BYTES, sniffMime };