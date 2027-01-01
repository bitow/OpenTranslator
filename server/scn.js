'use strict';
// ============================================================
// OpenTranslator — перевод сценариев KAG3 (Krkr/Z, движок Kirikiri).
//
// Диалоги KAG3 лежат в текстовых .ks-файлах (data/scenario/*.ks):
// строка-диалог = обычная текстовая строка; метки (*), комментарии
// (# ;), теги ([...] и @...) — служебные. Переводим только plain-фрагменты
// строк, инлайн-теги ([r], [l] и т.п.) сохраняем как есть.
// Файл перезаписывается на месте с бэкапом .otbak.
// ============================================================
const fs = require('fs');
const path = require('path');

function isDialogueLine(ln) {
  const t = ln.trim();
  if (!t) return false;
  if (/^[*#;]/.test(t)) return false;   // метка / комментарий
  // Строки с текстом выборов/имён: [link ...]текст[endlink], [ns]Имя[nse]
  // (внутри тегов бывает '=', поэтому проверяем до фильтра '=').
  if (/\[(?:end)?link\b/i.test(ln) || /\[ns\b/i.test(ln) || /\[nse\b/i.test(ln)) return true;
  if (/^\[/.test(t)) return false;      // строка-тег ([message], [iscript]...)
  if (/^@/.test(t)) return false;       // @... директивы
  if (/=/.test(t)) return false;        // строки TJS-кода (tf.opt.x = 0; и пр.)
  if (/^[A-Za-z_][A-Za-z0-9_.$]*\s*\(/.test(t)) return false;  // вызовы TJS
  return true;
}

// KAG3 .ks-файлы: UTF-16LE с BOM, utf8 или Shift-JIS (ANSI). Читаем все три;
// пишем всегда utf16le+BOM — KAG3 его читает (проверено на Goblin Burrow).
function decodeKs(raw) {
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return { text: raw.toString('utf16le').slice(1), enc: 'utf16le' };
  }
  const u = raw.toString('utf8');
  if (!u.includes('\uFFFD')) return { text: u.replace(/^\uFEFF/, ''), enc: 'utf8' };
  return { text: new TextDecoder('shift_jis').decode(raw), enc: 'sjis' };
}

// Можно ли отправлять фрагмент в переводчик (та же защита, что была
// для реплик): пустое/теги/&TJS-выражения/уже кириллица/пунктуация — нет.
function chunkNeedsTranslation(c) {
  if (!c) return false;
  if (c.startsWith('[')) return false;
  if (c.trim() === '') return false;
  if (c.trim().startsWith('&')) return false;      // TJS-выражение/макрос
  // Уже переведённые игры (фанпаки с RU в base .ks): кириллица — не шлём.
  if (/[\u0400-\u04FF]/.test(c)) return false;
  // Пунктуационные заглушки («.........») — не шлём (google режет точки).
  if (!/[\p{L}\p{N}]/u.test(c)) return false;
  return true;
}

// Перевод фрагмента; пробелы по краям сохраняем (важно для "@select n=\" はい \"").
async function translateChunk(c, trFn) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(c);
  const core = m[2];
  if (!chunkNeedsTranslation(core)) return c;
  const r = await trFn(core);
  return m[1] + (typeof r === 'string' ? r : core) + m[3];
}

// ------------------------------------------------------------
// Отображаемый текст выборов/имён/подписей лежит в тегах и атрибутах
// (а не в plain-строках), поэтому репликовый фильтр его пропускал.
// Ключ — имя тега, значение — список атрибутов с текстом для игрока.
// НЕ добавлять сюда атрибуты-идентификаторы (name= у chara_ptext,
// storage=, target=, f=/storage= у [name]) — их перевод ломает игру.
// ------------------------------------------------------------
const ATTR_TEXT_TAGS = {
  name: ['n', 'text'],                 // [name n=Заголовок] (Leane), [name text=Имя]
  '名前': ['n', 'text', 'name', 'emb'],
  select: ['n', 'text', 'txt'],        // @select n=" はい "
  choice: ['n', 'text', 'txt'],
  '選択肢': ['emb', 'n', 'text', 'txt'], // [選択肢 emb="..."] (Goblin Burrow)
  '選択': ['emb', 'n', 'text', 'txt'],
  caption: ['n', 'text'],
  link: ['hint'],                      // всплывающая подсказка выбора
  button: ['hint'],
  l: ['name', 'text', 'n'],            // расширенные движки: [l name=Имя]
  ch: ['n', 'emb', 'name'],            // кастомные [ch ...]; text= у KAG3 [ch] не трогаем
};
// sel, sel04, sel_hisout, select_* — выборы кастомных движков (Kansen5 и пр.)
const SEL_TAG_RE = /^sel(?:ect)?[a-z0-9_]*$/i;
const SEL_ATTRS = ['n', 'text', 'txt', 'emb'];

function tagName(inner) {
  const m = /^\s*([^\s=\]]+)/.exec(inner || '');
  return m ? m[1] : '';
}

function allowedAttrs(tag) {
  if (Object.prototype.hasOwnProperty.call(ATTR_TEXT_TAGS, tag)) return ATTR_TEXT_TAGS[tag];
  if (SEL_TAG_RE.test(tag)) return SEL_ATTRS;
  return null;
}

function isAttrTag(tag) {
  return !!tag && allowedAttrs(tag) !== null;
}

// Атрибуты тега: name=value | name="value" | name='value'.
const ATTR_RE = /([^\s=\[\]"'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]*))/g;

// Путь к ресурсу (картинка/звук/скрипт) — не переводить.
const ASSET_EXT_RE = /\.(png|jpe?g|bmp|gif|webp|wav|ogg|mp3|mid|midi|mps|dat|txt|ini|ttf|otf|dll|exe|json|xml|avi|mp4|webm)$/i;
function isAssetPathValue(s) {
  const t = String(s || '').trim();
  if (!t) return false;
  if (!ASSET_EXT_RE.test(t)) return false;
  return /[\\/]/.test(t) || !/\s/.test(t);
}

// Переводит текстовые атрибуты в хвосте тега (после имени тега).
// Возвращает {text, changed}. Значения &expr / %macro и пути-ассеты не трогаем.
async function translateAttrBody(inner, allowed, trFn) {
  let out = '';
  let last = 0;
  let changed = false;
  // 0.87-фикс (аудит): локальная копия /g-регэкспа — await в цикле и
  // параллельные вызовы делили lastIndex и могли пропускать совпадения.
  const reAttr = new RegExp(ATTR_RE.source, 'g');
  let m;
  while ((m = reAttr.exec(inner))) {
    const name = m[1];
    if (!allowed.includes(name)) continue;
    const dq = m[2];
    const sq = m[3];
    const bare = m[4];
    let val, quote = '';
    if (dq !== undefined) { val = dq; quote = '"'; }
    else if (sq !== undefined) { val = sq; quote = "'"; }
    else if (bare !== undefined) { val = bare; quote = ''; }
    else continue;
    if (val === '' || /^[&%]/.test(val)) continue;
    if (isAssetPathValue(val)) continue;
    if (!chunkNeedsTranslation(val)) continue;
    const tr = await translateChunk(val, trFn);
    if (tr === val) continue;
    // Заменяем только значение (кавычки исходника сохраняются).
    const valStart = m.index + m[0].length - (quote ? val.length + quote.length : val.length);
    const valEnd = valStart + val.length;
    // : экранируем кавычку/переносы перевода — иначе «"…"» от LLM ломает команду KAG3.
    let outVal = tr;
    if (quote === '"') outVal = String(tr).replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
    else if (quote === "'") outVal = String(tr).replace(/'/g, "\\'").replace(/\r?\n/g, ' ');
    out += inner.slice(last, valStart) + outVal;
    last = valEnd;
    changed = true;
  }
  if (!changed) return { text: inner, changed: false };
  out += inner.slice(last);
  return { text: out, changed: true };
}

// Переводит текстовые атрибуты во всех тегах строки (вызывается только для
// строк, начинающихся с тега/команды — чтобы не задеть реплики с инлайн-тегами).
const TAG_RE = /\[[^\]\n]*\]/g;
async function translateTagLine(ln, trFn) {
  let out = '';
  let last = 0;
  let handled = false;
  let changed = false;
  const reTag = new RegExp(TAG_RE.source, 'g'); // 0.87-фикс: свой lastIndex на вызов
  let m;
  while ((m = reTag.exec(ln))) {
    const tok = m[0];
    if (!tok.startsWith('[')) continue;
    const inner = tok.slice(1, -1);
    const tname = tagName(inner);
    const allowed = allowedAttrs(tname);
    if (!allowed) continue;
    handled = true;
    const bodyStart = inner.indexOf(tname) + tname.length;
    const head = inner.slice(0, bodyStart);
    const res = await translateAttrBody(inner.slice(bodyStart), allowed, trFn);
    if (!res.changed) continue;
    out += ln.slice(last, m.index) + '[' + head + res.text + ']';
    last = m.index + tok.length;
    changed = true;
  }
  if (!handled) return { handled: false, text: ln, changed: false };
  if (!changed) return { handled: true, text: ln, changed: false };
  out += ln.slice(last);
  return { handled: true, text: out, changed: true };
}

// Команда @select / @name / @sel... n=... (Leane: @select n=" はい " l=*gamestart).
async function translateCommandLine(ln, trFn) {
  const m = /^(\s*)@([^\s]+)([\s\S]*)$/.exec(ln);
  if (!m) return { handled: false, text: ln, changed: false };
  const allowed = allowedAttrs(m[2]);
  if (!allowed) return { handled: false, text: ln, changed: false };
  const res = await translateAttrBody(m[3], allowed, trFn);
  if (!res.changed) return { handled: true, text: ln, changed: false };
  return { handled: true, text: m[1] + '@' + m[2] + res.text, changed: true };
}

// Текст между тегами [link ...]...[endlink] и [ns]...[nse]:
// splitInline режет на теги/текст, теги не трогаем, plain-текст переводим.
async function translateInlineChunks(ln, trFn) {
  const chunks = splitInline(ln);
  let hit = false;
  const mapped = [];
  for (const c of chunks) {
    if (!c || c.startsWith('[')) { mapped.push(c); continue; }
    if (!chunkNeedsTranslation(c)) { mapped.push(c); continue; }
    const r = await translateChunk(c, trFn);
    if (r !== c) hit = true;
    mapped.push(r);
  }
  return { text: mapped.join(''), changed: hit };
}

// Состояние «внутри [link]» (текст ссылки может занимать несколько строк).
function nextLinkState(ln, state) {
  const re = /\[(\/?)(link|endlink)\b[^\]\n]*\]/gi;
  let m;
  while ((m = re.exec(ln))) {
    if (/^endlink$/i.test(m[2]) || m[1] === '/') state = false;
    else state = true;
  }
  return state;
}
function isLinkOrNameLine(ln) {
  return /\[(?:end)?link\b/i.test(ln) || /\[ns\b/i.test(ln) || /\[nse\b/i.test(ln);
}

// [eval exp="f.seltext04 = 'Текст выбора'"] / @eval exp=... — выборы Kansen5
// (текст кнопок хранится в TJS-переменных seltextNN, а не в [link]).
const SEL_EVAL_RE = /((?:[A-Za-z_$][\w$]*\.)?seltext\w*)\s*=\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g;
function unescapeTjsLiteral(quoted) {
  const body = quoted.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < body.length) { out += body[i + 1]; i++; }
    else out += ch;
  }
  return out;
}
function escapeTjsLiteral(text, q) {
  let out = '';
  for (const ch of String(text)) {
    if (ch === '\\') out += '\\\\';
    else if (ch === q) out += '\\' + q;
    else out += ch;
  }
  return q + out + q;
}
// Ищет в строке [eval exp="..."] и переводит строковые литералы seltextNN.
async function translateSelEvalLine(ln, trFn) {
  const tagM = /\[eval\b[^\]\n]*\]/i.exec(ln);
  if (!tagM) return { handled: false, text: ln, changed: false };
  const tok = tagM[0];
  const expM = /\bexp\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tok);
  if (!expM) return { handled: false, text: ln, changed: false };
  const dq = expM[1] !== undefined;
  const exp = dq ? expM[1] : expM[2];
  if (!/seltext\w*\s*=/.test(exp)) return { handled: false, text: ln, changed: false };
  let changed = false;
  const parts = [];
  let last = 0;
  const reSel = new RegExp(SEL_EVAL_RE.source, 'g'); // 0.87-фикс: свой lastIndex на вызов
  let m;
  while ((m = reSel.exec(exp))) {
    const quoted = m[2];
    const q = quoted[0];
    const raw = unescapeTjsLiteral(quoted);
    if (!chunkNeedsTranslation(raw)) continue;
    const tr = await translateChunk(raw, trFn);
    if (tr === raw) continue;
    const litStart = m.index + m[0].length - quoted.length;
    parts.push(exp.slice(last, litStart) + escapeTjsLiteral(tr, q));
    last = litStart + quoted.length;
    changed = true;
  }
  if (!changed) return { handled: true, text: ln, changed: false };
  parts.push(exp.slice(last));
  const newExp = parts.join('');
  const newLit = dq
    ? 'exp="' + newExp.replace(/"/g, '\\"') + '"'
    : "exp='" + newExp.replace(/'/g, "\\'") + "'";
  const newTok = tok.replace(expM[0], () => newLit);
  return { handled: true, text: ln.replace(tok, () => newTok), changed: true };
}

// Строка-имя #Имя (KAG-like/Tyrano): «#Имя» до конца строки. ASCII-имена
// (id персонажей Tyrano: #akane) и комментарии «# текст» не трогаем.
async function translateHashNameLine(ln, trFn) {
  const m = /^(\s*)#(\S[\s\S]*)$/.exec(ln);
  if (!m) return { text: ln, changed: false };
  const rest = m[2];
  if (!/[^\x00-\x7F]/.test(rest)) return { text: ln, changed: false }; // #id / #коммент ASCII
  if (!chunkNeedsTranslation(rest)) return { text: ln, changed: false };
  const tr = await translateChunk(rest, trFn);
  if (tr === rest) return { text: ln, changed: false };
  return { text: m[1] + '#' + tr, changed: true };
}

// Подпись метки *label|Подпись (показывается в сохранениях/«закладках»).
async function translateLabelCaption(ln, trFn) {
  const m = /^(\s*\*[^|\s]+\|)([\s\S]*)$/.exec(ln);
  if (!m) return { text: ln, changed: false };
  const cap = m[2];
  if (!cap || /^[&%]/.test(cap.trim()) || isAssetPathValue(cap)) return { text: ln, changed: false };
  if (!chunkNeedsTranslation(cap)) return { text: ln, changed: false };
  const tr = await translateChunk(cap, trFn);
  if (tr === cap) return { text: ln, changed: false };
  return { text: m[1] + tr, changed: true };
}

// Переводит текст сценария (строка-диалог → trFn). Возвращает {text, changed}.
async function translateText(text, trFn) {
  const CR = String.fromCharCode(13), LF = String.fromCharCode(10);
  const eol = text.includes(CR + LF) ? CR + LF : LF;
  const lines = text.split(LF).map(l => (l.endsWith(CR) ? l.slice(0, -1) : l));
  let changed = 0;
  const out = [];
  let inScript = false;   // внутри [iscript]…[endscript] (TJS-код)
  let inLink = false;     // внутри многострочного [link ...] ... [endlink]
  for (const ln of lines) {
    const t = ln.trim();
    // --- TJS-блоки: содержимое не трогаем (там break;, строки без '=' и т.п.) ---
    if (inScript) {
      if (/\[\/?endscript\b/i.test(ln) || /^@endscript\b/i.test(t)) inScript = false;
      out.push(ln); continue;
    }
    if (/^\[iscript\b/i.test(t) || /^@iscript\b/i.test(t)) {
      if (!/\[\/?endscript\b/i.test(t)) inScript = true;
      out.push(ln); continue;
    }
    if (!t) { out.push(ln); continue; }
    // Комментарии `;`, `//` — как есть (в т.ч. закомментированные [link]).
    if (t.startsWith(';') || t.startsWith('//')) { out.push(ln); continue; }

    // --- [link]текст[endlink], [ns]Имя[nse] (в т.ч. многострочный link) ---
    if (inLink || isLinkOrNameLine(ln)) {
      const r = await translateInlineChunks(ln, trFn);
      let txt = r.text;
      let ch = r.changed;
      if (t.startsWith('[')) {
        const a = await translateTagLine(txt, trFn);
        if (a.changed) { txt = a.text; ch = true; }
      }
      if (ch) changed++;
      out.push(txt);
      inLink = nextLinkState(ln, inLink);
      continue;
    }

    // --- метка *label|подпись ---
    if (t.startsWith('*')) {
      const r = await translateLabelCaption(ln, trFn);
      if (r.changed) changed++;
      out.push(r.text);
      continue;
    }

    // --- теги/команды с текстовыми атрибутами ---
    if (t.startsWith('[')) {
      // [eval exp="f.seltextNN = '...'"] — выборы в TJS-переменных
      if (/^\[eval\b/i.test(t)) {
        const re = await translateSelEvalLine(ln, trFn);
        if (re.changed) { changed++; out.push(re.text); continue; }
      }
      const r = await translateTagLine(ln, trFn);
      if (r.handled) {
        if (r.changed) changed++;
        out.push(r.text);
        continue;
      }
      out.push(ln); continue;
    }
    if (t.startsWith('@')) {
      const r = await translateCommandLine(ln, trFn);
      if (r.handled) {
        if (r.changed) changed++;
        out.push(r.text);
        continue;
      }
      out.push(ln); continue;
    }

    // --- строка-имя #Имя (говорящий) ---
    if (t.startsWith('#')) {
      const r = await translateHashNameLine(ln, trFn);
      if (r.changed) changed++;
      out.push(r.text);
      continue;
    }

    // --- обычная реплика/текст ---
    if (!isDialogueLine(ln)) { out.push(ln); continue; }
    const chunks = splitInline(ln);
    let hit = false;
    const mapped = [];
    for (const c of chunks) {
      if (!c || c.startsWith('[')) { mapped.push(c); continue; }
      if (!chunkNeedsTranslation(c)) { mapped.push(c); continue; }
      const r = await translateChunk(c, trFn);
      if (r !== c) hit = true;
      mapped.push(r);
    }
    if (hit) changed++;
    out.push(mapped.join(''));
  }
  return { text: out.join(eol), changed };
}

function encodeKsUtf16(text) {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
}

// Разбивает строку на части: инлайн-теги [...] отдельными кусками.
function splitInline(line) {
  return line.split(/(\[[^\]\n]*\])/g);
}

// Переводит один .ks-файл. trFn(text) => Promise<string>.
async function translateKsFile(srcPath, trFn) {
  const raw = fs.readFileSync(srcPath);
  const { text } = decodeKs(raw);
  const { text: outText, changed } = await translateText(text, trFn);
  if (changed > 0) {
    const bak = srcPath + '.otbak';
    if (!fs.existsSync(bak)) fs.writeFileSync(bak, raw);
    fs.writeFileSync(srcPath, encodeKsUtf16(outText));
  }
  return { file: srcPath, changed };
}

// Рекурсивный поиск *.ks в dataDir (до limit файлов).
function findKsFiles(dataDir, limit) {
  const out = [];
  (function walk(d, depth) {
    if (out.length >= limit || depth > 4) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (out.length >= limit) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/\.ks$/i.test(e.name)) out.push(p);
    }
  })(dataDir, 0);
  return out;
}

// Файлы-хуки приоритета перевода (init-входы билдов KAG3 — что бы ни вызвал
// билд). addAutoPath требует хвостовой '/' (иначе KAG3 бросает
// «パス名の最後には '>' または '/' を指定してください», try/catch это
// проглатывал и ot-tr молча НЕ монтировался — живой прогон Leane 2).
const KRKR_HOOK_FILES = ['AfterInit2.tjs', 'xAfterInit2.tjs', 'xAfterInit.tjs'];
const KRKR_HOOK_TEXT = '// OpenTranslator: translation priority hook (loose ot-tr)\ntry { Storages.addAutoPath("ot-tr/"); } catch (e) { }\n';

// : TJS-код установки глобального шрифта/размера KAG3. Инжектится в наш
// init-хук (AfterInit2.tjs и др.). В KAG3 есть штатные точки расширения
// <Класс>_config_override (MainWindow.tjs / MessageLayer.tjs / HistoryLayer.tjs):
// они вызываются сразу после <Класс>_config() в конструкторе слоя. Наш
// init-хук KiriKiri грузит ПОСЛЕ new KAGWindow() (проверено по Initialize.tjs:
// global.kag = new KAGWindow() до AfterInit2.tjs), поэтому override-функции
// действуют на слои, созданные позже, а уже созданные (kag.fore/back.messages,
// kag.historyLayer) правим напрямую и вызываем resetFont().
//
// Шрифт-файл: KiriKiri2 не умеет грузить .ttf без плагина addFont.dll
// (System.addFont) / krkrz Font.addFont — пробуем оба, если доступны. Если
// загрузить не удалось, face всё равно задаётся списком с системными
// фолбэками (MS UI Gothic/Arial) — GDI подставит установленный шрифт с
// кириллицей. Размер масштабируется в MessageLayer.defaultFontSize и
// HistoryLayer.fontHeight/lineHeight (явные [font size=...] в сценариях
// остаются как есть).
function krkrFontHookBlock(fontCfg) {
  let face = String((fontCfg && fontCfg.face) || 'Unifont Smooth').replace(/[^\x20-\x7e]/g, '').trim();
  if (!face) face = 'Unifont Smooth';
  face = face.replace(/\\/g, '').replace(/"/g, '');
  const scale = Math.max(50, Math.min(200, parseInt(fontCfg && fontCfg.scale, 10) || 100));
  const factor = String(scale / 100);
  return [
    '// OpenTranslator: font hook (ot-tr/font.json; face=' + face + ', scale=' + scale + '%)',
    'var otFontFile = "ot-tr/ot_cyrillic.ttf";',
    'var otFaceName = "' + face + '";',
    'var otFaceList = otFaceName + ", MS UI Gothic, MS Gothic, Arial";',
    'var otFaceApply = otFaceList;',
    'var otScale = ' + factor + ';',
    'var otFontLoaded = false;',
    'try {',
    '  if (typeof Font !== "undefined" && Font !== void && Font.addFont !== void) {',
    '    var otFaces = Font.addFont(otFontFile);',
    '    if (otFaces && otFaces.length) { otFaceName = otFaces[0]; otFaceList = otFaceName + ", MS UI Gothic, MS Gothic, Arial"; otFaceApply = otFaceList; otFontLoaded = true; }',
    '  }',
    '} catch (e) { }',
    'try {',
    '  if (!otFontLoaded && typeof System !== "undefined" && System !== void && System.addFont !== void) {',
    '    if (System.addFont(otFontFile, true)) otFontLoaded = true;',
    '  }',
    '} catch (e) { }',
    'function otScaleSize(v) {',
    '  var n = Math.round(v * otScale);',
    '  if (n < 6) n = 6;',
    '  return n;',
    '}',
    'function otApplyMessageLayer(l) {',
    '  if (l === void) return;',
    '  try { if (l.defaultFace !== void) l.defaultFace = otFaceApply; } catch (e) { }',
    '  try { if (l.defaultFontSize !== void) l.defaultFontSize = otScaleSize(l.defaultFontSize); } catch (e) { }',
    '  try { if (l.resetFont !== void) l.resetFont(); } catch (e) { }',
    '}',
    'global.MessageLayer_config_override = function () {',
    '  try { if (defaultFace !== void) defaultFace = otFaceApply; } catch (e) { }',
    '  try { if (defaultFontSize !== void) defaultFontSize = otScaleSize(defaultFontSize); } catch (e) { }',
    '};',
    'global.HistoryLayer_config_override = function () {',
    '  try { if (fontName !== void) fontName = otFaceApply; } catch (e) { }',
    '  try { if (fontHeight !== void) fontHeight = otScaleSize(fontHeight); } catch (e) { }',
    '  try { if (lineHeight !== void) lineHeight = otScaleSize(lineHeight); } catch (e) { }',
    '};',
    'try {',
    '  if (typeof global.kag !== "undefined" && global.kag !== void) {',
    '    var otK = global.kag;',
    '    try {',
    '      if (otK.fore && otK.fore.messages) {',
    '        for (var otI = 0; otI < otK.fore.messages.length; otI++) otApplyMessageLayer(otK.fore.messages[otI]);',
    '      }',
    '    } catch (e) { }',
    '    try {',
    '      if (otK.back && otK.back.messages) {',
    '        for (var otJ = 0; otJ < otK.back.messages.length; otJ++) otApplyMessageLayer(otK.back.messages[otJ]);',
    '      }',
    '    } catch (e) { }',
    '    try {',
    '      if (otK.historyLayer) {',
    '        var otH = otK.historyLayer;',
    '        try { otH.fontName = otFaceApply; } catch (e) { }',
    '        try { otH.fontHeight = otScaleSize(otH.fontHeight); } catch (e) { }',
    '        try { otH.lineHeight = otScaleSize(otH.lineHeight); } catch (e) { }',
    '        try { otH.font.face = otFaceApply; } catch (e) { }',
    '        try { otH.font.height = otH.fontHeight; } catch (e) { }',
    '      }',
    '    } catch (e) { }',
    '  }',
    '} catch (e) { }',
    ''
  ].join('\n');
}

function krkrHookText(fontCfg) {
  return KRKR_HOOK_TEXT + (fontCfg ? krkrFontHookBlock(fontCfg) : '');
}

// Конфиг шрифта Krkr из ot-tr/font.json (пишет fonts.installKrkrFont).
function readKrkrFontConfig(gameDir) {
  try {
    const p = path.join(gameDir, 'ot-tr', 'font.json');
    if (!fs.existsSync(p)) return null;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!j || typeof j !== 'object') return null;
    return { face: j.face || 'Unifont Smooth', scale: parseInt(j.scale, 10) || 100 };
  } catch (e) { return null; }
}

// fontCfg: { face, scale } — дополнить хук установкой шрифта. Если не задан,
// берётся ot-tr/font.json (чтобы повторная запись хука не теряла шрифт).
// Чужие хуки (не OpenTranslator) не трогаем; наш старый — переписываем.
function writeKrkrHooks(gameDir, fontCfg) {
  let cfg = fontCfg;
  if (cfg === undefined || cfg === null) cfg = readKrkrFontConfig(gameDir);
  const text = krkrHookText(cfg);
  const written = [];
  for (const hn of KRKR_HOOK_FILES) {
    const hp = path.join(gameDir, hn);
    let cur = null;
    try { cur = fs.existsSync(hp) ? fs.readFileSync(hp, 'utf8') : null; } catch (e) { cur = ''; }
    if (cur !== null) {
      // Чужой/игровой файл — не трогаем. Наш хук (в т.ч. старый без
      // хвостового '/' у addAutoPath или без font-блока) — приводим к
      // актуальному тексту.
      const ours = /OpenTranslator/i.test(cur) && /addAutoPath/.test(cur);
      if (!ours || cur === text) continue;
    }
    try { fs.writeFileSync(hp, text, 'utf8'); written.push(hp); } catch (e) { /* read-only диск */ }
  }
  return written;
}

// .ks-записи из ВСЕХ xp3-архивов каталога игры (data.xp3, scenario.xp3,
// patch.xp3, src.xp3, Kansen5_patch.xp3 …): у Krkr-игр сценарии часто лежат
// не в data.xp3, а в отдельном scenario.xp3/patch.xp3 (69–228 .ks), причём
// в корне архива, а не в scenario/. Дедуп по имени (patch-архивы перекрывают
// базовые — openXp3Dir отдаёт их последними), приоритет — имена со
// 'scenario' в пути. Возвращает [{ name, file, arc }] (arc открыт лениво);
// вызывающий обязан закрыть arc.close().
function collectXp3Ks(gameDir, limit) {
  const { openXp3Dir } = require('./xp3');
  const archives = openXp3Dir(gameDir);
  const map = new Map();
  for (const a of archives) {
    let names = [];
    try { names = a.arc.names(); } catch (e) {
      // Архив не отдал список — сразу закрываем его дескриптор.
      try { if (a.arc && a.arc.close) a.arc.close(); } catch (e2) { /* noop */ }
      continue;
    }
    for (const n of names) if (/\.ks$/i.test(n)) map.set(n.toLowerCase(), { name: n, file: a.file, arc: a.arc });
  }
  // Архивы, чьи .ks целиком перекрыты более поздними (patch) или не
  // содержат .ks, остаются открытыми — закрываем их, иначе утечка fd.
  const used = new Set();
  for (const v of map.values()) used.add(v.arc);
  for (const a of archives) {
    if (!used.has(a.arc)) { try { if (a.arc && a.arc.close) a.arc.close(); } catch (e) { /* noop */ } }
  }
  const list = Array.from(map.values());
  list.sort((x, y) => {
    const sx = /scenario/i.test(x.name) ? 0 : 1;
    const sy = /scenario/i.test(y.name) ? 0 : 1;
    return sx - sy;
  });
  const out = limit ? list.slice(0, limit) : list;
  // Архивы, чьи .ks целиком отсечены limit-срезом, тоже закрываем: вызывающий
  // получит только out и закроет только его дескрипторы — иначе утечка fd.
  if (out.length < list.length) {
    const kept = new Set(out.map(x => x.arc));
    for (const a of archives) {
      if (used.has(a.arc) && !kept.has(a.arc)) {
        try { if (a.arc && a.arc.close) a.arc.close(); } catch (e) { /* noop */ }
      }
    }
  }
  return out;
}
function closeXp3Arcs(list) {
  for (const k of list || []) { try { if (k.arc && k.arc.close) k.arc.close(); } catch (e) { /* noop */ } }
}

// Относительный путь .ks внутри ot-tr/ — тот же, что в архиве:
// '00_00.ks' → ot-tr/00_00.ks, 'scenario/a.ks' → ot-tr/scenario/a.ks.
// Сегменты '..'/'/' отбрасываем: имя из архива не должно вывести за ot-tr/.
function krkrLoosePath(gameDir, name) {
  const segs = String(name).replace(/\\/g, '/').replace(/^res:\/\//i, '').split('/')
    .filter(s => s && s !== '.' && s !== '..');
  return path.join(gameDir, 'ot-tr', ...segs);
}

// Перевод сценария игры Krkr/Z (общая логика для /api/krkr/translate
// и пакетного перевода):
//   1) loose .ks в data/ (приоритет scenario/) — перевод на месте,
//      с бэкапом .otbak;
//   2) иначе — .ks из ЛЮБОГО xp3-архива игры (data.xp3/scenario.xp3/
//      patch.xp3/src.xp3/…): extraction в loose ot-tr/<тот же путь> +
//      хук-приоритет addAutoPath("ot-tr/").
// trFn(text) => Promise<перевод>. Возвращает {via, scanned, changed, results}.
function looksBinary(text) {
  const s = String(text).slice(0, 4000);
  const bad = (s.match(/[\u0000-\u0008\u000e-\u001f\ufffd]/g) || []).length;
  return bad > Math.max(2, s.length * 0.05);
}

async function translateKrkrGame(gameDir, trFn, opts) {
  const o = opts || {};
  const limit = Number(o.limit) || 40;
  const dataDir = path.join(gameDir, 'data');
  const all = findKsFiles(dataDir, 500);
  // Сценарии диалогов — в data/scenario/: их в приоритете.
  all.sort((a, b) => (a.toLowerCase().includes('scenario') ? -1 : 0) - (b.toLowerCase().includes('scenario') ? -1 : 0));
  const files = all.slice(0, limit);
  // Архивные игры (.ks внутри xp3): переводим из всех архивов в loose ot-tr/.
  if (files.length === 0) {
    const arkKs = collectXp3Ks(gameDir, limit);
    if (arkKs.length) {
      const results = [];
      try {
        for (const k of arkKs) {
          try {
            const raw = k.arc.read(k.name);
            if (!raw) { results.push({ file: k.name, error: 'не читается из ' + k.file }); continue; }
            const { text } = decodeKs(raw);
            // Зашифрованный сценарий выглядит как двоичный мусор: переводить и
            // подкладывать его поверх оригинала нельзя.
            if (looksBinary(text)) { results.push({ file: k.name, error: 'зашифрован или не текст' }); continue; }
            const { text: outText, changed } = await translateText(text, trFn);
            if (changed > 0) {
              // Loose в отдельном каталоге ot-tr/ (не в data/ — иначе
              // конфликт с игровым data/); приоритет даёт хук addAutoPath.
              const loose = krkrLoosePath(gameDir, k.name);
              fs.mkdirSync(path.dirname(loose), { recursive: true });
              fs.writeFileSync(loose, encodeKsUtf16(outText));
              results.push({ file: loose, changed, from: k.file + ':' + k.name });
            } else results.push({ file: k.name, changed: 0 });
          } catch (e) {
            results.push({ file: k.name, error: String(e && e.message || e) });
          }
        }
      } finally { closeXp3Arcs(arkKs); }
      writeKrkrHooks(gameDir);
      return { via: 'xp3', scanned: arkKs.length, changed: results.filter(r => r.changed > 0).length, results };
    }
  }
  const results = [];
  for (const f of files) {
    try {
      const r = await translateKsFile(f, trFn);
      results.push(r);
    } catch (e) {
      results.push({ file: f, error: String(e && e.message || e) });
    }
  }
  return { via: 'loose', scanned: files.length, changed: results.filter(r => r.changed > 0).length, results };
}

module.exports = {
  isDialogueLine, splitInline, translateKsFile, translateText, decodeKs, encodeKsUtf16,
  findKsFiles, translateKrkrGame,
  collectXp3Ks, closeXp3Arcs, krkrLoosePath, writeKrkrHooks, KRKR_HOOK_FILES, KRKR_HOOK_TEXT,
  // помощники отображаемого текста (выборы/имена/подписи)
  chunkNeedsTranslation, translateTagLine, translateSelEvalLine, translateHashNameLine,
  ATTR_TEXT_TAGS, isAssetPathValue
};