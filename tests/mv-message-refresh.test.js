'use strict';
// ============================================================
// Регрессия: приход перевода не должен перезапускать/опустошать
// окно сообщения (MV/MZ).
//
// Раньше в scheduleTranslate()/mapperRerender() было
// `win._textState = null; win.startMessage()`: startMessage → newPage →
// contents.clear() стирал нарисованное и перезапускал печать с нуля,
// а при активной паузе (pause=true, _textState=null) окно оставалось
// пустым до лишнего нажатия. Теперь окно обновляется НА МЕСТЕ.
//
// VM-стенд: песочница с Game_Message + Window_Message (MZ- и MV-варианты
// API), перевод приходит управляемым fetch-промисом.
// Сценарии: (1) перевод пришёл, когда текст уже показан и ждём ввода;
// (2) перевод пришёл в середине печати; (3) перевод пришёл после
// закрытия сообщения — ничего не переоткрывается.
// ============================================================
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const HOOK_SRC = fs.readFileSync(path.join(ROOT, 'hooks', 'mv', 'ot_hook.js'), 'utf8');

function makeContents(height) {
  return {
    width: 800, height: height || 72, fontSize: 28,
    _text: '',
    _clears: 0,
    clear() { this._text = ''; this._clears++; },
    drawText(t) { this._text += String(t == null ? '' : t); }
  };
}

// Window_Message, повторяющий API MV/MZ:
//  - MZ: createTextState + flushTextState (буфер), newPage(startX/y/height)
//  - MV: textState = {index,text}, processCharacter рисует сразу
function makeSandbox(mode) {
  const isMz = mode === 'mz';
  const pending = {}; // текст -> очередь резолверов fetch
  const intervals = [];
  const logs = [];

  function Game_Message() { this._texts = []; this._choices = []; }
  Game_Message.prototype.clear = function () { this._texts = []; this._choices = []; };
  Game_Message.prototype.add = function (t) { this._texts.push(t); };
  Game_Message.prototype.allText = function () { return this._texts.join('\n'); };
  Game_Message.prototype.hasText = function () { return this._texts.some(t => String(t) !== ''); };
  Game_Message.prototype.isChoice = function () { return this._choices.length > 0; };
  Game_Message.prototype.isNumberInput = function () { return false; };
  Game_Message.prototype.isItemChoice = function () { return false; };
  Game_Message.prototype.scrollMode = function () { return false; };
  Game_Message.prototype.isRTL = function () { return false; };

  const gm = new Game_Message();

  function Window_Message(gmRef) {
    this.gm = gmRef;
    this.contents = makeContents(72);
    this._textState = null;
    this.pause = false;
    this._waitCount = 0;
    this._showFast = false;
    this._lineShowFast = false;
    this._pauseSkip = false;
    this.openness = 0;
    this._opening = false;
    this._closing = false;
    this._started = 0;
    this._pages = 0;
    this._terminated = 0;
    this._faceBitmap = null;
    this._trigger = false;
    this._subActive = false;
    this._lineHeight = 36;
  }
  const WP = Window_Message.prototype;
  WP.lineHeight = function () { return this._lineHeight; };
  WP.resetFontSettings = function () {};
  WP.updateSpeakerName = function () {};
  WP.updatePlacement = function () {};
  WP.updateBackground = function () {};
  WP.clearFlags = function () { this._showFast = false; this._lineShowFast = false; this._pauseSkip = false; };
  WP.convertEscapeCharacters = function (t) { return String(t == null ? '' : t); };
  WP.isClosing = function () { return this._closing; };
  WP.isOpening = function () { return this._opening; };
  WP.isOpen = function () { return this.openness === 255; };
  WP.isClosed = function () { return this.openness === 0; };
  WP.open = function () { if (!this.isOpen()) this._opening = true; this._closing = false; };
  WP.close = function () { if (!this.isClosed()) this._closing = true; this._opening = false; };
  WP.loadMessageFace = function () { this._faceBitmap = null; };
  WP.drawMessageFace = function () {};
  WP.startWait = function (n) { this._waitCount = n; };
  WP.startPause = function () { this.startWait(10); this.pause = true; };
  WP.isWaiting = function () { return this.pause || this._waitCount > 0; };
  WP.isTriggered = function () { return !!this._trigger; };
  WP.isAnySubWindowActive = function () { return !!this._subActive; };
  WP.startInput = function () { return false; };
  WP.terminateMessage = function () { this.close(); this.gm.clear(); this._terminated++; };
  WP.canStart = function () { return this.gm.hasText() && !this.gm.scrollMode(); };
  WP.isEndOfText = function (ts) { return ts.index >= ts.text.length; };
  WP.needsNewPage = function (ts) { return !this.isEndOfText(ts) && ts.y + ts.height > this.contents.height; };
  WP.updateInput = function () {
    if (this.isAnySubWindowActive()) return true;
    if (this.pause) {
      if (this.isTriggered()) {
        this.pause = false;
        if (!this._textState) this.terminateMessage();
      }
      return true;
    }
    return false;
  };
  WP.updateShowFast = function () { if (this.isTriggered()) this._showFast = true; };
  WP.updateFrame = function () {
    if (this._opening) {
      this.openness = 255; this._opening = false; return;
    }
    if (this._closing) {
      this.openness = 0; this._closing = false; return;
    }
    if (this._waitCount > 0) { this._waitCount--; return; }
    if (this.updateInput()) return;
    if (this.updateMessage()) return;
    if (this.canStart()) this.startMessage();
    else this.startInput();
  };
  WP.onEndOfText = function () {
    if (!this.startInput()) {
      if (!this._pauseSkip) this.startPause();
      else this.terminateMessage();
    }
    this._textState = null;
  };
  // Помощники стенда (не движок): дорисовывают N символов / до конца.
  WP.typeChars = function (n) {
    const ts = this._textState;
    if (!ts) return;
    for (let i = 0; i < n && !this.isEndOfText(ts); i++) {
      if (this.needsNewPage(ts)) this.newPage(ts);
      this.processCharacter(ts);
    }
    if (typeof this.flushTextState === 'function') this.flushTextState(ts);
  };
  WP.finishTyping = function () {
    const ts = this._textState;
    if (!ts) return;
    let guard = 0;
    while (!this.isEndOfText(ts) && guard++ < 10000) {
      if (this.needsNewPage(ts)) this.newPage(ts);
      this.processCharacter(ts);
    }
    if (typeof this.flushTextState === 'function') this.flushTextState(ts);
    this.onEndOfText();
  };

  if (isMz) {
    WP.newLineX = function (ts) { return (ts && ts.rtl) ? 796 : 4; };
    WP.calcTextHeight = function () { return this._lineHeight; };
    WP.createTextState = function (text, x, y, width) {
      const ts = {};
      ts.text = this.convertEscapeCharacters(text);
      ts.index = 0; ts.x = x; ts.y = y; ts.width = width;
      ts.startX = x; ts.startY = y; ts.rtl = false;
      ts.buffer = ''; ts.drawing = true;
      ts.height = this.calcTextHeight(ts);
      return ts;
    };
    WP.processCharacter = function (ts) {
      const c = ts.text[ts.index++];
      if (c === undefined) return;
      if (c.charCodeAt(0) < 0x20) {
        this.flushTextState(ts);
        this.processControlCharacter(ts, c);
      } else {
        ts.buffer += c;
      }
    };
    WP.processControlCharacter = function (ts, c) {
      if (c === '\n') this.processNewLine(ts);
      else if (c === '\x1b') this.processEscapeCharacter(this.obtainEscapeCode(ts), ts);
    };
    WP.obtainEscapeCode = function (ts) {
      const m = /^[$.|^!><{}\\]|^[A-Z]+/i.exec(ts.text.slice(ts.index));
      if (m) { ts.index += m[0].length; return m[0].toUpperCase(); }
      return '';
    };
    WP.processEscapeCharacter = function (code) {
      if (code === '!') this.startPause();
      else if (code === '^') this._pauseSkip = true;
    };
    WP.processNewLine = function (ts) {
      this._lineShowFast = false;
      ts.x = ts.startX;
      ts.y += ts.height;
      ts.height = this.calcTextHeight(ts);
      if (this.needsNewPage(ts)) this.startPause();
    };
    WP.flushTextState = function (ts) {
      const b = ts.buffer || '';
      if (b) {
        this.contents.drawText(b, ts.x, ts.y, 800, ts.height);
        ts.x += b.length * 14;
        ts.buffer = '';
      }
    };
    WP.newPage = function (ts) {
      this.contents.clear();
      this.resetFontSettings();
      this.clearFlags();
      this.updateSpeakerName();
      this.loadMessageFace();
      ts.x = ts.startX;
      ts.y = 0;
      ts.height = this.calcTextHeight(ts);
      this._pages++;
    };
    WP.startMessage = function () {
      this._started++;
      const text = this.gm.allText();
      const ts = this.createTextState(text, 0, 0, 0);
      ts.x = this.newLineX(ts);
      ts.startX = ts.x;
      this._textState = ts;
      this.newPage(ts);
      this.updatePlacement();
      this.updateBackground();
      this.open();
    };
    WP.updateMessage = function () {
      const ts = this._textState;
      if (!ts) return false;
      while (!this.isEndOfText(ts)) {
        if (this.needsNewPage(ts)) this.newPage(ts);
        this.updateShowFast();
        this.processCharacter(ts);
        if (!this._showFast && !this._lineShowFast) break;
        if (this.pause || this._waitCount > 0) break;
      }
      this.flushTextState(ts);
      if (this.isEndOfText(ts) && !this.isWaiting()) this.onEndOfText();
      return true;
    };
  } else {
    // MV-вариант: нет createTextState/flushTextState, processCharacter рисует сразу.
    WP.newLineX = function () { return 0; };
    WP.calcTextHeight = function () { return this._lineHeight; };
    WP.processCharacter = function (ts) {
      const c = ts.text[ts.index];
      if (c === '\n') { this.processNewLine(ts); return; }
      if (c === '\x1b') { this.processEscapeCharacter(this.obtainEscapeCode(ts), ts); return; }
      ts.index++;
      this.contents.drawText(c, ts.x, ts.y, 28, ts.height);
      ts.x += 14;
    };
    WP.obtainEscapeCode = function (ts) {
      ts.index++;
      const m = /^[$.|^!><{}\\]|^[A-Z]+/i.exec(ts.text.slice(ts.index));
      if (m) { ts.index += m[0].length; return m[0].toUpperCase(); }
      return '';
    };
    WP.processEscapeCharacter = function (code) {
      if (code === '!') this.startPause();
      else if (code === '^') this._pauseSkip = true;
    };
    WP.processNewLine = function (ts) {
      this._lineShowFast = false;
      ts.x = ts.left;
      ts.y += ts.height;
      ts.height = this.calcTextHeight(ts);
      ts.index++;
      if (this.needsNewPage(ts)) this.startPause();
    };
    WP.newPage = function (ts) {
      this.contents.clear();
      this.resetFontSettings();
      this.clearFlags();
      this.loadMessageFace();
      ts.x = this.newLineX();
      ts.y = 0;
      ts.left = this.newLineX();
      ts.height = this.calcTextHeight(ts);
      this._pages++;
    };
    WP.startMessage = function () {
      this._started++;
      this._textState = { index: 0 };
      this._textState.text = this.convertEscapeCharacters(this.gm.allText());
      this.newPage(this._textState);
      this.updatePlacement();
      this.updateBackground();
      this.open();
    };
    WP.updateMessage = function () {
      const ts = this._textState;
      if (!ts) return false;
      while (!this.isEndOfText(ts)) {
        if (this.needsNewPage(ts)) this.newPage(ts);
        this.updateShowFast();
        this.processCharacter(ts);
        if (!this._showFast && !this._lineShowFast) break;
        if (this.pause || this._waitCount > 0) break;
      }
      if (this.isEndOfText(ts)) this.onEndOfText();
      return true;
    };
  }

  const win = new Window_Message(gm);
  const scene = { _messageWindow: win };

  function FakeXHR() { this.status = 0; this.responseText = ''; }
  FakeXHR.prototype.open = function (m, u) { this.method = m; this.url = String(u); };
  FakeXHR.prototype.setRequestHeader = function () {};
  FakeXHR.prototype.send = function () {
    if (this.url.indexOf('/api/mapper') >= 0) { this.status = 200; this.responseText = '{"mappings":{}}'; }
    else if (this.url.indexOf('/api/game/commands') >= 0) { this.status = 200; this.responseText = '{"commands":[]}'; }
    else { this.status = 404; this.responseText = ''; }
  };

  const sandbox = {
    Game_Message: Game_Message,
    $gameMessage: gm,
    SceneManager: { _scene: scene },
    location: { href: 'file:///g/www/index.html', search: '', pathname: '/www/index.html' },
    navigator: {},
    history: { replaceState: function () {} },
    document: { title: 't' },
    XMLHttpRequest: FakeXHR,
    setInterval: function (fn, ms) { intervals.push({ fn: fn, ms: ms }); return intervals.length; },
    clearInterval: function () {},
    setTimeout: function () { return 0; },
    console: { log: function () {} },
    fetch: function (url, opts) {
      const u = String(url || '');
      if (u.indexOf('/api/game/translate') >= 0) {
        let body = {};
        try { body = JSON.parse((opts && opts.body) || '{}'); } catch (e) { body = {}; }
        const text = String(body.text == null ? '' : body.text);
        let resolve;
        const p = new Promise(function (res) { resolve = res; });
        if (!pending[text]) pending[text] = [];
        pending[text].push(resolve);
        return p.then(function (translated) {
          return { json: function () { return Promise.resolve({ translated: translated }); } };
        });
      }
      if (u.indexOf('/api/game/font') >= 0) {
        return Promise.resolve({ json: function () { return Promise.resolve({ fontScale: 100, fontFamily: '' }); } });
      }
      return Promise.resolve({ json: function () { return Promise.resolve({}); } });
    },
    require: function (name) {
      if (name === 'process') {
        return { env: { OT_GAME_EXE: 'C:\\g\\Game.exe', OT_NODE_EXE: process.execPath, OT_FONT_SCALE: '100' } };
      }
      if (name === 'fs') {
        return {
          readFileSync: function () { throw new Error('нет файла'); },
          appendFileSync: function (p, s) { logs.push(String(s)); }
        };
      }
      if (name === 'child_process') return { execFileSync: function () { return ''; } };
      return require(name);
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(HOOK_SRC, sandbox, { filename: 'ot_hook.js' });
  assert.strictEqual(Game_Message.prototype.__otWrapped, true, mode + ': Game_Message.add обёрнут');

  return {
    gm: gm,
    win: win,
    logs: logs,
    pending: pending,
    resolve: function (text, translated) {
      const q = pending[text] || [];
      const fn = q.shift();
      assert.ok(fn, mode + ': нет отложенного запроса перевода для ' + JSON.stringify(text));
      fn(translated);
    }
  };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

async function runScenario(mode) {
  const sb = makeSandbox(mode);
  const gm = sb.gm;
  const win = sb.win;

  // ---- 1. Перевод пришёл, когда текст уже показан и окно ждёт ввода ----
  win._trigger = false;
  gm.clear();
  gm.add('テストです'); // оригинал уходит в окно сразу (перевод — фоном)
  assert.deepStrictEqual(gm._texts, ['テストです'], mode + ': оригинал в _texts до перевода');
  win.startMessage();
  win.updateFrame(); // open()
  win.finishTyping(); // текст напечатан до конца → pause=true, _textState=null
  assert.strictEqual(win._textState, null, mode + ': после печати _textState=null');
  assert.strictEqual(win.pause, true, mode + ': после печати ждём ввода (pause=true)');
  assert.ok(win.contents._text.indexOf('テストです') >= 0, mode + ': оригинал нарисован');
  win._waitCount = 0; // пауза уже устоялась (ждут нажатия)

  const started1 = win._started;
  const pages1 = win._pages;
  const openness1 = win.openness;
  const text1 = win.contents._text;

  sb.resolve('テストです', 'Привет');
  await tick();

  assert.strictEqual(win._started, started1, mode + ': startMessage НЕ перезапускается при приходе перевода');
  assert.strictEqual(gm._texts[0], 'Привет', mode + ': _texts подменён переводом');
  assert.ok(win._pages > pages1, mode + ': окно перерисовано на месте (newPage)');
  assert.strictEqual(win.contents._text, 'Привет', mode + ': в окне переведённый текст (не пусто)');
  assert.strictEqual(win._textState, null, mode + ': состояние ожидания ввода сохранено (_textState=null)');
  assert.strictEqual(win.pause, true, mode + ': pause=true (индикатор продолжения)');
  assert.strictEqual(win._waitCount, 0, mode + ': _waitCount не сброшен в новую паузу');
  assert.strictEqual(win.openness, openness1, mode + ': окно не закрылось/не переоткрылось');
  assert.ok(win.contents._text !== text1, mode + ': текст заменён (не остался оригинал)');

  // Одно нажатие (как обычно) закрывает сообщение — лишнего нажатия нет.
  win._trigger = true;
  win.updateFrame();
  win._trigger = false;
  assert.strictEqual(win._terminated, 1, mode + ': нажатие в ожидании закрывает сообщение (terminateMessage)');
  assert.strictEqual(gm._texts.length, 0, mode + ': $gameMessage очищен при закрытии');
  assert.strictEqual(win.pause, false, mode + ': pause снят нажатием');
  win.updateFrame(); // closing завершён
  assert.strictEqual(win.openness, 0, mode + ': окно закрыто за одно нажатие');

  // ---- 2. Перевод пришёл в середине печати ----
  gm.clear();
  gm.add('おはよう'); // 4 символа
  win.startMessage();
  win.updateFrame();
  win.typeChars(3);
  assert.ok(win._textState && win._textState.index === 3, mode + ': печать на позиции 3');
  assert.strictEqual(win.pause, false, mode + ': печать не на паузе');
  assert.strictEqual(win.contents._text, 'おはよ', mode + ': нарисован префикс оригинала');

  const started2 = win._started;
  const pages2 = win._pages;

  sb.resolve('おはよう', 'Доброе утро'); // 11 символов
  await tick();

  assert.strictEqual(win._started, started2, mode + ': startMessage НЕ перезапускается в середине печати');
  assert.ok(win._textState, mode + ': textState сохранён (печать продолжается)');
  assert.strictEqual(win._textState.text, 'Доброе утро', mode + ': новый текст в textState');
  assert.strictEqual(win._textState.index, 8, mode + ': позиция печати замаплена (3/4 строки → 8/11)');
  assert.strictEqual(win.pause, false, mode + ': пауза не появилась на середине');
  assert.ok(win._pages > pages2, mode + ': содержимое перерисовано');
  assert.strictEqual(win.contents._text, 'Доброе у', mode + ': уже напечатанный префикс — переведённый (окно не пустое)');

  // Допечатывание идёт с сохранённого места (не с нуля).
  win._showFast = true;
  win.updateFrame();
  assert.strictEqual(win.contents._text, 'Доброе утро', mode + ': допечатан весь перевод без дублей');
  assert.strictEqual(win._textState, null, mode + ': конец текста → _textState=null');
  assert.strictEqual(win.pause, true, mode + ': конец текста → ожидание ввода');

  // ---- 3. Перевод пришёл после закрытия сообщения ----
  win._waitCount = 0;
  win._trigger = true;
  win.updateFrame();
  win._trigger = false;
  win.updateFrame(); // закрытие
  assert.strictEqual(win.openness, 0, mode + ': сообщение закрыто');
  assert.strictEqual(gm._texts.length, 0, mode + ': _texts пуст после закрытия');

  gm.clear();
  gm.add('さようなら');
  win.startMessage();
  win.updateFrame();
  win.finishTyping();
  win._waitCount = 0;
  win._trigger = true;
  win.updateFrame(); // закрыли (terminateMessage)
  win._trigger = false;
  win.updateFrame(); // closing завершён
  assert.strictEqual(win.openness, 0, mode + ': второе сообщение закрыто');
  assert.strictEqual(gm._texts.length, 0, mode + ': _texts пуст');

  const started3 = win._started;
  const pages3 = win._pages;
  const clears3 = win.contents._clears;
  const text3 = win.contents._text;
  const term3 = win._terminated;

  sb.resolve('さようなら', 'До свидания');
  await tick();

  assert.strictEqual(win._started, started3, mode + ': после закрытия startMessage НЕ вызывается');
  assert.strictEqual(win._pages, pages3, mode + ': после закрытия окно не перерисовывается');
  assert.strictEqual(win.contents._clears, clears3, mode + ': contents не чистится');
  assert.strictEqual(win.contents._text, text3, mode + ': содержимое окна не изменилось');
  assert.strictEqual(win._textState, null, mode + ': _textState остался null');
  assert.strictEqual(win.pause, false, mode + ': pause остался false');
  assert.strictEqual(win.openness, 0, mode + ': окно не переоткрылось');
  assert.strictEqual(win._terminated, term3, mode + ': terminateMessage повторно не вызывается');
  assert.strictEqual(gm._texts.length, 0, mode + ': _texts не заполнен заново');

  // ---- 4. Выбор (подокно активно): текст подменяется, состояние выбора нетронуто ----
  gm.clear();
  gm.add('選んでください');
  win.startMessage();
  win.updateFrame();
  win.finishTyping();
  // Эмуляция onEndOfText при активном выборе: startInput() вернул true →
  // pause не выставлен, _textState=null, окно выбора активно.
  win.pause = false;
  win._waitCount = 0;
  win._textState = null;
  win._subActive = true;

  const started4 = win._started;
  const pages4 = win._pages;

  sb.resolve('選んでください', 'Выберите');
  await tick();

  assert.strictEqual(win._started, started4, mode + ': выбор — startMessage НЕ вызывается');
  assert.ok(win._pages > pages4, mode + ': выбор — текст перерисован на месте');
  assert.strictEqual(win.contents._text, 'Выберите', mode + ': выбор — переведённый текст в окне');
  assert.strictEqual(win._textState, null, mode + ': выбор — _textState остался null');
  assert.strictEqual(win.pause, false, mode + ': выбор — pause остался false (ждёт подокно)');
  assert.strictEqual(win._subActive, true, mode + ': выбор — подокно не тронуто');
}

(async () => {
  await runScenario('mz');
  await runScenario('mv');
  console.log('mv-message-refresh.test.js: ok');
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
