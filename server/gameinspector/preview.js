'use strict';
// ============================================================
// OpenTranslator 0.87 — предпросмотр событий (без исполнения).
//
// Таблица расшифровки кодов команд MV/MZ (и общих для RGSS),
// сводка страницы события и вычисление активной страницы
// (последняя страница, все условия которой выполнены, — как в движке).
// Скрипты (355/655, а также шаг маршрута 40) НИКОГДА не исполняются
// и помечаются «скрипт — не исполняется».
// ============================================================
const conditionsLib = require('./conditions');

const TRIGGER_NAMES = ['действие', 'игрок', 'касание', 'авто', 'параллельно'];
const MOVE_TYPE_NAMES = ['фиксированный', 'случайный', 'по маршруту', 'по типу'];
const PRIORITY_NAMES = ['под персонажем', 'как персонаж', 'над персонажем'];

function intOr(v, d) {
  const n = Number(v);
  return Number.isInteger(n) ? n : d;
}
function str(v) {
  return (v === null || v === undefined) ? '' : String(v);
}
function short(v, n) {
  const s = str(v).replace(/\s+/g, ' ').trim();
  const lim = n || 80;
  return s.length > lim ? s.slice(0, lim) + '…' : s;
}
function triggerName(v) { const i = intOr(v, 0); return TRIGGER_NAMES[i] || ('#' + i); }
function moveTypeName(v) { const i = intOr(v, 0); return MOVE_TYPE_NAMES[i] || ('#' + i); }
function priorityTypeName(v) { const i = intOr(v, 0); return PRIORITY_NAMES[i] || ('#' + i); }

const VAR_OPS = ['=', '+=', '-=', '*=', '/=', '%='];
const PARAM_NAMES = ['Макс. HP', 'Макс. MP', 'Атака', 'Защита', 'Мат. атака', 'Мат. защита', 'Ловкость', 'Удача'];
const DIR_NAMES = ['вниз', 'влево', 'вправо', 'вверх'];
const MOVE_CMD_NAMES = {
  0: 'конец маршрута',
  1: 'шаг вниз', 2: 'шаг влево', 3: 'шаг вправо', 4: 'шаг вверх',
  5: 'шаг вниз-влево', 6: 'шаг вниз-вправо', 7: 'шаг вверх-влево', 8: 'шаг вверх-вправо',
  9: 'случайный шаг', 10: 'шаг к игроку', 11: 'шаг от игрока', 12: 'шаг вперёд',
  13: 'повернуться вниз', 14: 'повернуться влево', 15: 'повернуться вправо', 16: 'повернуться вверх',
  17: 'поворот на 90° вправо', 18: 'поворот на 90° влево', 19: 'поворот на 180°',
  20: 'случайный поворот', 21: 'повернуться к игроку', 22: 'повернуться от игрока', 23: 'повернуться вперёд',
  24: 'переключатель ВКЛ', 25: 'переключатель ВЫКЛ', 26: 'изменить скорость', 27: 'изменить частоту',
  28: 'анимация ходьбы ВКЛ', 29: 'анимация ходьбы ВЫКЛ', 30: 'анимация шага ВКЛ', 31: 'анимация шага ВЫКЛ',
  32: 'фиксация направления ВКЛ', 33: 'фиксация направления ВЫКЛ', 34: 'сквозь ВКЛ', 35: 'сквозь ВЫКЛ',
  36: 'сменить графику', 37: 'изменить прозрачность', 38: 'режим наложения', 39: 'звук',
  40: 'скрипт — не исполняется', 41: 'сменить тип движения?', 42: 'сменить частоту?', 43: 'сменить скорость?'
};

function itemName(v) {
  if (v && typeof v === 'object') return str(v.name);
  return str(v);
}
function valueStr(type, val) {
  return (Number(type) === 1) ? ('переменная #' + str(val)) : str(val);
}
function shopGood(p) {
  const types = ['предмет', 'оружие', 'броня'];
  const t = types[Number(p[0])] || 'товар';
  return t + ' #' + str(p[1]) + (Number(p[2]) === 1 ? ', цена ' + str(p[3]) : '');
}
function condition111Text(p) {
  const t = Number(p[0]);
  switch (t) {
    case 0: return 'Если переключатель #' + str(p[1]) + ' ' + (Number(p[2]) === 0 ? 'ВКЛ' : 'ВЫКЛ');
    case 1: {
      const op = ['=', '≥', '≤', '>', '<', '≠'][Number(p[4])] || '=';
      const rhs = (Number(p[2]) === 1) ? ('переменная #' + str(p[3])) : str(p[3]);
      return 'Если переменная #' + str(p[1]) + ' ' + op + ' ' + rhs;
    }
    case 2: return 'Если самопереключатель ' + str(p[1] || 'A') + ' ' + (Number(p[2]) === 0 ? 'ВКЛ' : 'ВЫКЛ');
    // 0.87-фикс (аудит): параметры условий 111 приведены к rpg_objects.js MV/MZ.
    case 3: return 'Если таймер ' + (Number(p[2]) === 0 ? '≥ ' : '≤ ') + str(p[1]) + ' сек';
    case 4: {
      const sub = Number(p[2]);
      const n = p[3];
      const what = sub === 0 ? 'в отряде' : (sub === 1 ? ('имя = «' + short(n, 40) + '»') :
        (sub === 2 ? ('класс #' + str(n)) : (sub === 3 ? ('навык #' + str(n)) :
          (sub === 4 ? ('оружие #' + str(n)) : (sub === 5 ? ('броня #' + str(n)) :
            (sub === 6 ? ('состояние #' + str(n)) : ('условие #' + sub)))))));
      return 'Если персонаж #' + str(p[1]) + ' ' + what;
    }
    case 5: {
      const sub = Number(p[2]);
      return sub === 0 ? ('Если враг #' + str(p[1]) + ' в бою') : (sub === 1 ? ('Если враг #' + str(p[1]) + ' в состоянии #' + str(p[3])) : ('Если враг #' + str(p[1])));
    }
    case 6: return 'Если персонаж #' + str(p[1]) + ' смотрит ' + ({ 2: 'вниз', 4: 'влево', 6: 'вправо', 8: 'вверх' }[Number(p[2])] || ('направление ' + str(p[2])));
    case 7: return 'Если золото ' + (['≥ ', '≤ ', '< '][Number(p[2])] || '≥ ') + str(p[1]);
    case 8: return 'Если предмет #' + str(p[1]) + ' в наличии';
    case 9: return 'Если оружие #' + str(p[1]) + ' в наличии' + (p[2] ? ' (с экипировкой)' : '');
    case 10: return 'Если броня #' + str(p[1]) + ' в наличии' + (p[2] ? ' (с экипировкой)' : '');
    case 11: return 'Если нажата кнопка ' + str(p[1]);
    case 12: return 'Если скрипт — не исполняется';
    case 13: return 'Если транспорт #' + str(p[1]) + ' ' + (Number(p[2]) === 0 ? 'в наличии' : 'отсутствует');
    default: return 'Если условие (' + t + ')';
  }
}
function moveLineText(p) {
  const code = Number(p[0]);
  const nm = MOVE_CMD_NAMES[code] || ('команда движения #' + code);
  if (code === 36) return 'Маршрут: сменить графику «' + short(p[1], 40) + '» #' + str(p[2]);
  if (code === 26 || code === 27) return 'Маршрут: ' + nm + ' (' + str(p[1]) + ')';
  if (code === 24 || code === 25) return 'Маршрут: ' + nm + ' #' + str(p[1]);
  return 'Маршрут: ' + nm;
}

// Расшифровка одной команды события. cmd: {code, indent, parameters}.
// Возвращает {code, indent, text}; параметры намеренно не раздуваются.
function decodeCommand(cmd, opts) {
  const o = opts || {};
  const c = (cmd && typeof cmd === 'object') ? cmd : {};
  const code = Number(c.code) || 0;
  const indent = intOr(c.indent, 0);
  const p = Array.isArray(c.parameters) ? c.parameters : [];
  let text = '';
  switch (code) {
    case 101: {
      const sp = p.length > 4 ? str(p[4]) : '';
      text = 'Показать текст' + (sp ? ': ' + short(sp, 60) : '');
      break;
    }
    case 401: text = 'Текст: «' + short(p[0], 160) + '»'; break;
    case 102: {
      // MV/MZ: p[0] — массив строк вариантов.
      const arr = Array.isArray(p[0]) ? p[0] : p.filter(x => typeof x === 'string');
      const choices = arr.slice(0, 8).map(x => '«' + short(x, 40) + '»');
      text = 'Выбор: ' + (choices.length ? choices.join(' / ') : '(варианты)');
      break;
    }
    case 402: text = 'Когда «' + short(p[1] !== undefined ? p[1] : ('#' + str(p[0])), 60) + '»'; break;
    case 403: text = 'Когда отмена'; break;
    case 404: text = 'Конец выбора'; break;
    case 103: text = 'Ввод числа → переменная #' + str(p[0]) + ', до ' + str(p[1]) + ' цифр'; break;
    case 104: text = 'Выбор предмета → переменная #' + str(p[0]) + ': ' + (['', 'предмет', 'оружие', 'броня'][Number(p[1])] || ('тип ' + str(p[1]))); break;
    case 105: text = 'Показать прокручиваемый текст'; break;
    case 405: text = 'Текст (прокрутка): «' + short(p[0], 160) + '»'; break;
    case 106: text = 'Пауза: ' + str(p[1] !== undefined && p[0] === 0 ? p[1] : p[0]) + ' кадр(ов)'; break;
    case 108: text = 'Комментарий' + (short(p[0], 100) ? ': ' + short(p[0], 100) : ''); break;
    case 408: text = 'Комментарий: ' + short(p[0], 100); break;
    case 111: text = condition111Text(p); break;
    case 411: text = 'Иначе'; break;
    case 412: text = 'Конец ветвления'; break;
    case 413: text = 'Повтор выше'; break;
    case 112: text = 'Цикл'; break;
    case 113: text = 'Прервать цикл'; break;
    case 115: text = 'Выход из события'; break;
    case 116: text = 'Стереть событие'; break;
    case 117: text = 'Вызвать общее событие #' + str(p[0]); break;
    case 118: text = 'Метка: ' + short(p[0], 60); break;
    case 119: text = 'Переход к метке: ' + short(p[0], 60); break;
    case 121: text = 'Переключатели #' + str(p[0]) + '–#' + str(p[1]) + ': ' + (Number(p[2]) === 0 ? 'ВКЛ' : 'ВЫКЛ'); break;
    case 122: text = 'Переменные #' + str(p[0]) + '–#' + str(p[1]) + ': ' + (VAR_OPS[Number(p[2])] || '=') + ' ' + valueStr(p[3], p[4]); break;
    case 123: text = 'Самопереключатель ' + str(p[0] || 'A') + ': ' + (Number(p[1]) === 0 ? 'ВКЛ' : 'ВЫКЛ'); break;
    case 124: text = 'Таймер: ' + (Number(p[0]) === 0 ? ('запуск ' + str(p[1]) + ' сек') : 'остановка'); break;
    case 125: text = 'Золото: ' + (Number(p[0]) === 0 ? '+ ' : '- ') + valueStr(p[1], p[2]); break;
    case 126: text = 'Предмет #' + str(p[0]) + ': ' + (Number(p[1]) === 0 ? '+ ' : '- ') + valueStr(p[2], p[3]); break;
    case 127: text = 'Оружие #' + str(p[0]) + ': ' + (Number(p[1]) === 0 ? '+ ' : '- ') + valueStr(p[2], p[3]); break;
    case 128: text = 'Броня #' + str(p[0]) + ': ' + (Number(p[1]) === 0 ? '+ ' : '- ') + valueStr(p[2], p[3]); break;
    case 129: text = 'Участник #' + str(p[0]) + ': ' + (Number(p[1]) === 0 ? 'добавить' : 'убрать'); break;
    case 131: text = 'Сменить окно (Windowskin)'; break;
    case 132: text = 'Сменить боевую BGM: «' + short(itemName(p[0]), 50) + '»'; break;
    case 133: text = 'Сменить победную ME'; break;
    case 134: text = 'Доступ к сохранению: ' + (Number(p[0]) === 0 ? 'ВКЛ' : 'ВЫКЛ'); break;
    case 135: text = 'Доступ к меню: ' + (Number(p[0]) === 0 ? 'ВКЛ' : 'ВЫКЛ'); break;
    case 136: text = 'Случайные встречи: ' + (Number(p[0]) === 0 ? 'ВКЛ' : 'ВЫКЛ'); break;
    case 137: text = 'Доступ к строю: ' + (Number(p[0]) === 0 ? 'ВКЛ' : 'ВЫКЛ'); break;
    case 138: text = 'Сменить цвет окна'; break;
    case 139: text = 'Сменить ME поражения'; break;
    case 140: text = 'Сменить BGM транспорта'; break;
    case 141: text = 'Сменить графику персонажа #' + str(p[0]); break;
    case 201: text = Number(p[0]) === 0
      ? ('Перемещение игрока: карта #' + str(p[1]) + ' (' + str(p[2]) + ', ' + str(p[3]) + ')')
      : ('Перемещение игрока: по переменным (карта #' + str(p[1]) + ')'); break;
    case 202: text = 'Установить позицию транспорта'; break;
    case 203: text = 'Установить позицию события #' + str(p[0]); break;
    case 204: text = 'Прокрутка карты: направление ' + str(p[0]) + ', ' + str(p[1]) + ' кл.'; break;
    case 205: case 209: text = 'Маршрут движения: персонаж #' + str(p[0]); break;
    case 505: case 509: text = moveLineText(p); break;
    case 206: text = 'Сесть в транспорт / выйти'; break;
    case 211: text = 'Прозрачность: ' + (Number(p[0]) === 0 ? 'ВКЛ' : 'ВЫКЛ'); break;
    case 212: text = 'Показать анимацию #' + str(p[0]) + ' на #' + str(p[1]); break;
    case 213: text = 'Показать значок #' + str(p[0]) + ' на #' + str(p[1]); break;
    case 214: text = 'Временно стереть событие'; break;
    case 221: text = 'Затемнение экрана'; break;
    case 222: text = 'Осветление экрана'; break;
    case 223: text = 'Тонирование экрана'; break;
    case 224: text = 'Вспышка экрана'; break;
    case 225: text = 'Тряска экрана'; break;
    case 230: text = 'Ожидание: ' + str(p[0]) + ' кадр(ов)'; break;
    case 231: text = 'Показать картинку #' + str(p[0]) + ' «' + short(p[1], 40) + '»'; break;
    case 232: text = 'Движение картинки #' + str(p[0]); break;
    case 233: text = 'Вращение картинки #' + str(p[0]); break;
    case 234: text = 'Тонирование картинки #' + str(p[0]); break;
    case 235: text = 'Стереть картинку #' + str(p[0]); break;
    case 236: text = 'Погода: ' + str(p[0]); break;
    case 241: text = 'Играть BGM: «' + short(itemName(p[0]), 50) + '»'; break;
    case 242: text = 'Остановить BGM'; break;
    case 243: text = 'Запомнить BGM'; break;
    case 244: text = 'Повторить BGM'; break;
    case 245: text = 'Играть BGS: «' + short(itemName(p[0]), 50) + '»'; break;
    case 246: text = 'Остановить BGS'; break;
    case 249: text = 'Играть SE: «' + short(itemName(p[0]), 50) + '»'; break;
    case 250: text = 'Остановить SE'; break;
    case 251: text = 'Играть ME: «' + short(itemName(p[0]), 50) + '»'; break;
    case 261: text = 'Проиграть видео: «' + short(p[0], 50) + '»'; break;
    case 281: text = 'Показать имя карты: ' + (Number(p[0]) === 0 ? 'да' : 'нет'); break;
    case 282: text = 'Сменить тайлсет: #' + str(p[0]); break;
    case 283: text = 'Сменить фон боя: «' + short(p[0], 40) + '» / «' + short(p[1], 40) + '»'; break;
    case 284: text = 'Сменить параллакс: «' + short(p[0], 40) + '»'; break;
    case 285: text = 'Информация о местоположении → переменная #' + str(p[0]); break;
    case 301: text = 'Бой: отряд #' + str(p[1]) + (p[2] ? ' (побег)' : '') + (p[3] ? ' (поражение)' : ''); break;
    case 302: text = 'Магазин: ' + shopGood(p); break;
    case 303: text = 'Ввод имени: персонаж #' + str(p[0]) + ', до ' + str(p[1]) + ' симв.'; break;
    // 0.87-фикс (аудит): форматы 311+ сверены с rpg_objects.js (MV) и rmmz_objects.js (MZ):
    // iterateActorEx(mode, actorId, ...) → актёр в p[1]; враги — 331–342, в MV/MZ одинаково.
    case 311: text = 'Изменить HP: цель #' + str(p[1]) + ': ' + (Number(p[2]) === 0 ? '+ ' : '- ') + valueStr(p[3], p[4]) + (p[5] ? ' (можно нокаут)' : ''); break;
    case 312: text = 'Изменить MP: цель #' + str(p[1]) + ': ' + (Number(p[2]) === 0 ? '+ ' : '- ') + valueStr(p[3], p[4]); break;
    case 313: text = 'Изменить состояние: цель #' + str(p[1]) + ', состояние #' + str(p[3]) + (Number(p[2]) === 0 ? ' (добавить)' : ' (снять)'); break;
    case 314: text = 'Восстановить всё: цель #' + str(p[1]); break;
    case 315: text = 'Изменить опыт: персонаж #' + str(p[1]) + ': ' + (Number(p[2]) === 0 ? '+ ' : '- ') + valueStr(p[3], p[4]) + (p[5] ? ' (показать повышение)' : ''); break;
    case 316: text = 'Изменить уровень: персонаж #' + str(p[1]) + ': ' + (Number(p[2]) === 0 ? '+ ' : '- ') + valueStr(p[3], p[4]) + (p[5] ? ' (показать повышение)' : ''); break;
    case 317: text = 'Изменить параметр: персонаж #' + str(p[1]) + ', ' + (PARAM_NAMES[Number(p[2])] || ('параметр #' + str(p[2]))) + ': ' + (Number(p[3]) === 0 ? '+ ' : '- ') + valueStr(p[4], p[5]); break;
    case 318: text = 'Изменить навык: персонаж #' + str(p[1]) + ', навык #' + str(p[3]) + (Number(p[2]) === 0 ? ' (изучить)' : ' (забыть)'); break;
    case 319: text = 'Изменить экипировку: персонаж #' + str(p[0]) + ', слот #' + str(p[1]) + ', предмет #' + str(p[2]); break;
    case 320: text = 'Изменить имя: персонаж #' + str(p[0]) + ' → «' + short(p[1], 40) + '»'; break;
    case 321: text = 'Изменить класс: персонаж #' + str(p[0]) + ' → класс #' + str(p[1]); break;
    case 322: text = 'Изменить графику: персонаж #' + str(p[0]); break;
    case 323: text = 'Изменить графику транспорта #' + str(p[0]); break;
    case 324: text = 'Изменить прозвище: персонаж #' + str(p[0]) + ' → «' + short(p[1], 40) + '»'; break;
    case 325: text = 'Изменить профиль: персонаж #' + str(p[0]); break;
    case 326: text = 'Изменить TP: цель #' + str(p[1]) + ': ' + (Number(p[2]) === 0 ? '+ ' : '- ') + valueStr(p[3], p[4]); break;
    case 331: text = 'Изменить HP врага #' + str(p[0]) + ': ' + (Number(p[1]) === 0 ? '+ ' : '- ') + valueStr(p[2], p[3]); break;
    case 332: text = 'Изменить MP врага #' + str(p[0]) + ': ' + (Number(p[1]) === 0 ? '+ ' : '- ') + valueStr(p[2], p[3]); break;
    case 342: text = 'Изменить TP врага #' + str(p[0]) + ': ' + (Number(p[1]) === 0 ? '+ ' : '- ') + valueStr(p[2], p[3]); break;
    case 333: text = 'Изменить состояние врага #' + str(p[0]) + ': #' + str(p[2]) + (Number(p[1]) === 0 ? ' (добавить)' : ' (снять)'); break;
    case 334: text = 'Восстановить врага #' + str(p[0]); break;
    case 335: text = 'Появление врага #' + str(p[0]); break;
    case 336: text = 'Превращение врага #' + str(p[0]) + ' → #' + str(p[1]); break;
    case 337: text = 'Показать боевую анимацию #' + str(p[1]) + ' на враге #' + str(p[0]); break;
    case 339: text = 'Принудительное действие: цель #' + str(p[1]) + ', навык #' + str(p[2]) + ', цель навыка #' + str(p[3]); break;
    case 340: text = 'Прервать бой'; break;
    case 351: text = 'Открыть меню'; break;
    case 352: text = 'Открыть сохранение'; break;
    case 353: text = 'Game Over'; break;
    case 354: text = 'Вернуться в титульное меню'; break;
    case 355: case 655: text = 'Скрипт — не исполняется'; break;
    case 356: case 357: text = 'Плагин-команда'; break;
    case 601: text = 'Если победа'; break;
    case 602: text = 'Если побег'; break;
    case 603: text = 'Если поражение'; break;
    case 604: text = 'Конец ветвления боя'; break;
    case 605: text = 'Товар магазина: ' + shopGood(p); break;
    default:
      text = 'команда #' + code;
      break;
  }
  return { code: code, indent: indent, text: text };
}

// Сводка страницы события в модель §3.3/§8.
// page — сырая страница MV/MZ (или нормализованная RGSS-адаптером):
// {conditions|condition, trigger, moveType, priorityType, directionFix,
//  stepAnime, walkAnime, through, image|graphic, list|commands}.
function pageSummary(page, index, ctx) {
  const o = ctx || {};
  const p = (page && typeof page === 'object') ? page : {};
  const conditions = conditionsLib.parsePageConditions(p, {
    live: o.live || null,
    mapId: o.mapId,
    eventId: o.eventId,
    isCurrentMap: o.isCurrentMap,
    label: o.label,
    prefix: 'p' + index + '.'
  });
  const rawList = Array.isArray(p.list) ? p.list
    : (Array.isArray(p.commands) ? p.commands : []);
  const MAX_CMD = 500;
  const commands = [];
  for (let i = 0; i < rawList.length && i < MAX_CMD; i++) {
    commands.push(decodeCommand(rawList[i], o));
  }
  const img = (p.image && typeof p.image === 'object') ? p.image
    : ((p.graphic && typeof p.graphic === 'object') ? p.graphic : {});
  const trig = intOr(p.trigger, 0);
  const mv = intOr(p.moveType !== undefined ? p.moveType : p.move_type, 0);
  const pr = intOr(p.priorityType !== undefined ? p.priorityType : p.priority_type, 0);
  const rawCond = (p.conditions && typeof p.conditions === 'object') ? p.conditions
    : ((p.condition && typeof p.condition === 'object') ? p.condition : {});
  const ssValid = !!(rawCond.selfSwitchValid || rawCond.self_switch_valid ||
    (rawCond.selfSwitch && rawCond.selfSwitch.valid));
  const ssCh = rawCond.selfSwitchCh || rawCond.self_switch_ch ||
    (rawCond.selfSwitch && rawCond.selfSwitch.ch) || 'A';
  const out = {
    index: index,
    conditions: conditions,
    conditionsMet: (o.isCurrentMap === false) ? null : conditionsLib.conditionsMetValue(conditions),
    trigger: trig,
    triggerName: triggerName(trig),
    moveType: mv,
    moveTypeName: moveTypeName(mv),
    priorityType: pr,
    priorityTypeName: priorityTypeName(pr),
    directionFix: !!p.directionFix,
    stepAnime: !!p.stepAnime,
    walkAnime: !!p.walkAnime,
    through: !!p.through,
    image: {
      characterName: str(img.characterName !== undefined ? img.characterName : img.character_name),
      characterIndex: intOr(img.characterIndex !== undefined ? img.characterIndex : img.character_index, 0),
      direction: intOr(img.direction, 2),
      pattern: intOr(img.pattern, 0),
      tileId: intOr(img.tileId !== undefined ? img.tileId : img.tile_id, 0)
    },
    selfSwitch: ssValid ? String(ssCh).toUpperCase() : null,
    commands: commands
  };
  if (rawList.length > MAX_CMD) out.commandsTruncated = true;
  if (p.note) out.note = str(p.note);
  return out;
}

// Все условия страницы выполнены? true/false; null — есть неизвестные
// (метки met:null), страница не может быть гарантированно определена.
function pageMetValue(pg, live) {
  const conds = Array.isArray(pg && pg.conditions) ? pg.conditions : [];
  if (!conds.length) return true;
  let unknown = false;
  for (const c of conds) {
    let met;
    if (c && typeof c.met === 'boolean') met = c.met;
    else if (c) met = conditionsLib.evalCondition(c, live).met;
    if (met === null || met === undefined) unknown = true;
    else if (met !== true) return false;
  }
  return unknown ? null : true;
}

// Активная страница (как в движке: последняя подходящая; 0, если ни одна).
// liveEvaluator — функция (page, index) => bool ИЛИ живой контекст
// (тогда условия проверяются по нему). Для не-текущей карты вызывающий
// код возвращает null сам (сюда live не передаётся).
function activePageIndex(pages, liveEvaluator) {
  const arr = Array.isArray(pages) ? pages : [];
  if (typeof liveEvaluator === 'function') {
    for (let i = arr.length - 1; i >= 0; i--) {
      const pg = arr[i];
      if (!pg) continue;
      let ok = false;
      try { ok = !!liveEvaluator(pg, i); } catch (e) { ok = false; }
      if (ok) return i;
    }
    return 0;
  }
  // 0.87-фикс (аудит): было «met === true → i, иначе 0» — неизвестное условие
  // (met:null) молча считалось невыполненным. Теперь как activePageState:
  // при неопределённости — null (честно «неизвестно»).
  const st = activePageState(arr, liveEvaluator);
  return st.index === null ? null : st.index;
}

// Активная страница с честной неопределённостью: {index, uncertain}.
// Если встретилась страница с неизвестным условием (met:null) раньше,
// чем нашлась подходящая, индекс неизвестен (null, uncertain:true).
function activePageState(pages, live) {
  const arr = Array.isArray(pages) ? pages : [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const pg = arr[i];
    if (!pg) continue;
    const met = pageMetValue(pg, live);
    if (met === true) return { index: i, uncertain: false };
    if (met === null) return { index: null, uncertain: true };
  }
  return { index: 0, uncertain: false };
}

module.exports = {
  TRIGGER_NAMES, MOVE_TYPE_NAMES, PRIORITY_NAMES,
  triggerName, moveTypeName, priorityTypeName,
  decodeCommand, pageSummary, pageMetValue, activePageIndex, activePageState
};
