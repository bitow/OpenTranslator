'use strict';
// ============================================================
// OpenTranslator — локализация названий игровых переменных,
// переключателей, предметов, персонажей и т.п. для интерфейса.
//
// Задача: всё, что находят читы/сканер/редакторы, показывать на языке
// интерфейса (uiLang), НЕ меняя оригинальные имена, ID и значения.
// Перевод — только отображение:
//   * оригинал и ID остаются в снимке игры неизменными;
//   * все игровые операции идут по оригинальному ID/имени;
//   * локализация хранится отдельно: data/varloc/<sha1(exe)>.json;
//   * ключ записи учитывает оригинальное имя, язык, движок и игру
//     (файл на игру + поле k = sha1(engine|lang|orig)); значения не
//     переводятся никогда.
//
// Источники локализации (по приоритету):
//   user — ручная правка пользователя (перекрывает всё);
//   dict — встроенный офлайн-словарь типовых имён (играет без интернета);
//   auto — машинный перевод через движок OpenTranslator (google/openai),
//          только для неизвестных словарю имён; результат помечается
//          doubtful=true (UI показывает оригинал рядом).
//
// Офлайн-словарь: точные фразы (PHRASES) + разбор составных имён
// (PlayerGold -> Золото игрока, CurrentHP -> Текущее здоровье и т.д.).
// Неизвестные имена НЕ выдумываются: при недоступности переводчика
// интерфейс показывает оригинальное имя.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function normExe(exe) {
  return String(exe || '').trim().toLowerCase().replace(/\//g, '\\');
}
function keyFor(exe) {
  return crypto.createHash('sha1').update(normExe(exe)).digest('hex');
}
function ctxKey(engine, lang, orig) {
  return crypto.createHash('sha1').update(String(engine || '') + '|' + String(lang || '') + '|' + String(orig || '')).digest('hex').slice(0, 16);
}

// Языки интерфейса приложения (public/i18n.js: en, ru, ja, zh, hi).
const UI_LANGS = ['ru', 'en', 'ja', 'zh', 'hi'];
// 0.87: язык локализации — только из UI_LANGS (иначе '__proto__' и т.п.
// попадает ключом в doc.langs и пишет в Object.prototype).
function isUiLang(l) { return typeof l === 'string' && UI_LANGS.indexOf(l) >= 0; }
// 0.86: потолок импорта локализации (недоверенный файл не должен раздувать
// хранилище игры до бесконечности).
const MAX_IMPORT_ENTRIES = 5000;
// 0.87/F-07: лимиты хранилища и опасные ключи объектов.
const MAX_ORIG_LEN = 200;
const MAX_ENTRIES_PER_LANG = 20000;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function isBadKey(k) { return BAD_KEYS.has(String(k == null ? '' : k)); }

// ============================================================
// Офлайн-словарь: точные имена (нормализованные, без регистра и
// разделителей) -> готовые метки. Покрывает частые имена переменных
// RPG Maker / Ren'Py, которые чаще всего встречаются в играх.
// ============================================================
const PHRASES = {
  playergold: { ru: 'Золото игрока', ja: 'プレイヤーのゴールド', zh: '玩家金币', hi: 'खिलाड़ी का सोना' },
  currenthp: { ru: 'Текущее здоровье', ja: '現在のHP', zh: '当前生命值', hi: 'वर्तमान स्वास्थ्य' },
  currentmp: { ru: 'Текущая мана', ja: '現在のMP', zh: '当前法力值', hi: 'वर्तमान माना' },
  questcompleted: { ru: 'Задание выполнено', ja: 'クエスト完了', zh: '任务完成', hi: 'क्वेस्ट पूरी हुई' },
  enemycount: { ru: 'Количество противников', ja: '敵の数', zh: '敌人数量', hi: 'दुश्मनों की संख्या' },
  gametime: { ru: 'Игровое время', ja: 'ゲーム時間', zh: '游戏时间', hi: 'खेल का समय' },
  playerlevel: { ru: 'Уровень игрока', ja: 'プレイヤーのレベル', zh: '玩家等级', hi: 'खिलाड़ी का स्तर' },
  playerexp: { ru: 'Опыт игрока', ja: 'プレイヤーの経験値', zh: '玩家经验', hi: 'खिलाड़ी का अनुभव' },
  playerhp: { ru: 'Здоровье игрока', ja: 'プレイヤーのHP', zh: '玩家生命值', hi: 'खिलाड़ी का स्वास्थ्य' },
  playermp: { ru: 'Мана игрока', ja: 'プレイヤーのMP', zh: '玩家法力值', hi: 'खिलाड़ी की माना' },
  maxhp: { ru: 'Максимальное здоровье', ja: '最大HP', zh: '最大生命值', hi: 'अधिकतम स्वास्थ्य' },
  maxmp: { ru: 'Максимальная мана', ja: '最大MP', zh: '最大法力值', hi: 'अधिकतम माना' },
  itemcount: { ru: 'Количество предметов', ja: 'アイテム数', zh: '物品数量', hi: 'वस्तुओं की संख्या' },
  gold: { ru: 'Золото', ja: 'ゴールド', zh: '金币', hi: 'सोना' },
  money: { ru: 'Деньги', ja: '所持金', zh: '金钱', hi: 'पैसा' },
  hp: { ru: 'Здоровье', ja: 'HP', zh: '生命值', hi: 'स्वास्थ्य' },
  mp: { ru: 'Мана', ja: 'MP', zh: '法力值', hi: 'माना' },
  tp: { ru: 'Тактический запас', ja: 'TP', zh: '战术点', hi: 'रणनीतिक बिंदु' },
  exp: { ru: 'Опыт', ja: '経験値', zh: '经验', hi: 'अनुभव' },
  level: { ru: 'Уровень', ja: 'レベル', zh: '等级', hi: 'स्तर' },
  time: { ru: 'Время', ja: '時間', zh: '时间', hi: 'समय' },
  score: { ru: 'Счёт', ja: 'スコア', zh: '得分', hi: 'अंक' },
  kills: { ru: 'Убийства', ja: '撃破数', zh: '击杀数', hi: 'हत्याएँ' },
  deaths: { ru: 'Смерти', ja: '死亡数', zh: '死亡次数', hi: 'मौतें' },
  quest: { ru: 'Задание', ja: 'クエスト', zh: '任务', hi: 'क्वेस्ट' },
  chapter: { ru: 'Глава', ja: 'チャプター', zh: '章节', hi: 'अध्याय' },
  stage: { ru: 'Этап', ja: 'ステージ', zh: '关卡', hi: 'चरण' },
  map: { ru: 'Карта', ja: 'マップ', zh: '地图', hi: 'नक्शा' },
  player: { ru: 'Игрок', ja: 'プレイヤー', zh: '玩家', hi: 'खिलाड़ी' },
  playerx: { ru: 'Координата игрока X', ja: 'プレイヤーのX座標', zh: '玩家X坐标', hi: 'खिलाड़ी का X निर्देशांक' },
  playery: { ru: 'Координата игрока Y', ja: 'プレイヤーのY座標', zh: '玩家Y坐标', hi: 'खिलाड़ी का Y निर्देशांक' },
  day: { ru: 'День', ja: '日', zh: '天数', hi: 'दिन' },
  year: { ru: 'Год', ja: '年', zh: '年份', hi: 'वर्ष' },
  month: { ru: 'Месяц', ja: '月', zh: '月份', hi: 'महीना' },
  hour: { ru: 'Час', ja: '時', zh: '小时', hi: 'घंटा' },
  minute: { ru: 'Минута', ja: '分', zh: '分钟', hi: 'मिनट' },
  difficulty: { ru: 'Сложность', ja: '難易度', zh: '难度', hi: 'कठिनाई' },
  progress: { ru: 'Прогресс', ja: '進行度', zh: '进度', hi: 'प्रगति' },
  ending: { ru: 'Концовка', ja: 'エンディング', zh: '结局', hi: 'समापन' },
  route: { ru: 'Маршрут', ja: 'ルート', zh: '路线', hi: 'मार्ग' },
  affection: { ru: 'Привязанность', ja: '好感度', zh: '好感度', hi: 'स्नेह' },
  trust: { ru: 'Доверие', ja: '信頼', zh: '信任', hi: 'विश्वास' },
  love: { ru: 'Любовь', ja: '愛情', zh: '爱情', hi: 'प्रेम' },
  fear: { ru: 'Страх', ja: '恐怖', zh: '恐惧', hi: 'डर' },
  stress: { ru: 'Стресс', ja: 'ストレス', zh: '压力', hi: 'तनाव' },
  stamina: { ru: 'Выносливость', ja: 'スタミナ', zh: '体力', hi: 'सहनशक्ति' },
  energy: { ru: 'Энергия', ja: 'エネルギー', zh: '能量', hi: 'ऊर्जा' },
  hunger: { ru: 'Голод', ja: '空腹', zh: '饥饿', hi: 'भूख' },
  thirst: { ru: 'Жажда', ja: '渇き', zh: '口渴', hi: 'प्यास' },
  fatigue: { ru: 'Усталость', ja: '疲労', zh: '疲劳', hi: 'थकान' },
  attack: { ru: 'Атака', ja: '攻撃', zh: '攻击', hi: 'हमला' },
  defense: { ru: 'Защита', ja: '防御', zh: '防御', hi: 'रक्षा' },
  speed: { ru: 'Скорость', ja: '速度', zh: '速度', hi: 'गति' },
  luck: { ru: 'Удача', ja: '運', zh: '幸运', hi: 'भाग्य' },
  agility: { ru: 'Ловкость', ja: '敏捷', zh: '敏捷', hi: 'फुर्ती' },
  magic: { ru: 'Магия', ja: '魔法', zh: '魔法', hi: 'जादू' },
  faith: { ru: 'Вера', ja: '信仰', zh: '信仰', hi: 'आस्था' },
  sin: { ru: 'Грех', ja: '罪', zh: '罪孽', hi: 'पाप' },
  lust: { ru: 'Похоть', ja: '欲情', zh: '欲望', hi: 'वासना' },
  corruption: { ru: 'Порча', ja: '堕落', zh: '堕落', hi: 'भ्रष्टता' },
  suspicion: { ru: 'Подозрение', ja: '疑念', zh: '怀疑', hi: 'संदेह' },
  crime: { ru: 'Преступление', ja: '犯罪', zh: '罪行', hi: 'अपराध' },
  bounty: { ru: 'Награда за голову', ja: '懸賞金', zh: '赏金', hi: 'इनाम' },
  reputation: { ru: 'Репутация', ja: '評判', zh: '声望', hi: 'प्रतिष्ठा' },
  fame: { ru: 'Известность', ja: '名声', zh: '名声', hi: 'प्रसिद्धि' },
  rank: { ru: 'Ранг', ja: 'ランク', zh: '排名', hi: 'रैंक' },
  points: { ru: 'Очки', ja: 'ポイント', zh: '点数', hi: 'अंक' },
  token: { ru: 'Жетон', ja: 'トークン', zh: '代币', hi: 'टोकन' },
  crystal: { ru: 'Кристалл', ja: 'クリスタル', zh: '水晶', hi: 'क्रिस्टल' },
  key: { ru: 'Ключ', ja: '鍵', zh: '钥匙', hi: 'चाबी' },
  haskey: { ru: 'Есть ключ', ja: '鍵を持っている', zh: '拥有钥匙', hi: 'चाबी है' },
  door: { ru: 'Дверь', ja: 'ドア', zh: '门', hi: 'दरवाज़ा' },
  open: { ru: 'Открыто', ja: '開いている', zh: '已打开', hi: 'खुला' },
  locked: { ru: 'Заблокировано', ja: 'ロック中', zh: '已锁定', hi: 'ताला लगा' },
  completed: { ru: 'Выполнено', ja: '完了', zh: '已完成', hi: 'पूरा हुआ' },
  finished: { ru: 'Завершено', ja: '終了', zh: '已结束', hi: 'समाप्त' },
  started: { ru: 'Начато', ja: '開始済み', zh: '已开始', hi: 'शुरू हुआ' },
  found: { ru: 'Найдено', ja: '発見済み', zh: '已找到', hi: 'मिला' },
  visited: { ru: 'Посещено', ja: '訪問済み', zh: '已访问', hi: 'देखा गया' },
  unlocked: { ru: 'Разблокировано', ja: '解放済み', zh: '已解锁', hi: 'अनलॉक' },
  count: { ru: 'Количество', ja: '数', zh: '数量', hi: 'संख्या' },
  total: { ru: 'Всего', ja: '合計', zh: '总计', hi: 'कुल' },
  current: { ru: 'Текущее', ja: '現在', zh: '当前', hi: 'वर्तमान' },
  max: { ru: 'Максимум', ja: '最大', zh: '最大', hi: 'अधिकतम' },
  min: { ru: 'Минимум', ja: '最小', zh: '最小', hi: 'न्यूनतम' },
  game: { ru: 'Игра', ja: 'ゲーム', zh: '游戏', hi: 'खेल' },
  world: { ru: 'Мир', ja: '世界', zh: '世界', hi: 'दुनिया' },
  name: { ru: 'Имя', ja: '名前', zh: '名字', hi: 'नाम' },
  playername: { ru: 'Имя игрока', ja: 'プレイヤー名', zh: '玩家名字', hi: 'खिलाड़ी का नाम' },
  status: { ru: 'Статус', ja: 'ステータス', zh: '状态', hi: 'स्थिति' },
  flag: { ru: 'Флаг', ja: 'フラグ', zh: '标志', hi: 'फ़्लैग' },
  shop: { ru: 'Магазин', ja: 'ショップ', zh: '商店', hi: 'दुकान' },
  inventory: { ru: 'Инвентарь', ja: 'インベントリ', zh: '背包', hi: 'इन्वेंटरी' },
  weapon: { ru: 'Оружие', ja: '武器', zh: '武器', hi: 'हथियार' },
  armor: { ru: 'Броня', ja: '防具', zh: '护甲', hi: 'कवच' },
  item: { ru: 'Предмет', ja: 'アイテム', zh: '物品', hi: 'वस्तु' },
  skill: { ru: 'Навык', ja: 'スキル', zh: '技能', hi: 'कौशल' },
  actor: { ru: 'Персонаж', ja: 'キャラクター', zh: '角色', hi: 'पात्र' },
  party: { ru: 'Отряд', ja: 'パーティ', zh: '队伍', hi: 'दल' },
  guild: { ru: 'Гильдия', ja: 'ギルド', zh: '公会', hi: 'गिल्ड' },
  town: { ru: 'Город', ja: '街', zh: '城镇', hi: 'शहर' },
  dungeon: { ru: 'Подземелье', ja: 'ダンジョン', zh: '地下城', hi: 'कालकोठरी' },
  forest: { ru: 'Лес', ja: '森', zh: '森林', hi: 'जंगल' },
  cave: { ru: 'Пещера', ja: '洞窟', zh: '洞穴', hi: 'गुफा' },
  castle: { ru: 'Замок', ja: '城', zh: '城堡', hi: 'महल' },
  village: { ru: 'Деревня', ja: '村', zh: '村庄', hi: 'गाँव' },
  battle: { ru: 'Бой', ja: '戦闘', zh: '战斗', hi: 'युद्ध' },
  win: { ru: 'Победа', ja: '勝利', zh: '胜利', hi: 'जीत' },
  lose: { ru: 'Поражение', ja: '敗北', zh: '失败', hi: 'हार' },
  turn: { ru: 'Ход', ja: 'ターン', zh: '回合', hi: 'बारी' },
  round: { ru: 'Раунд', ja: 'ラウンド', zh: '回合', hi: 'दौर' },
  damage: { ru: 'Урон', ja: 'ダメージ', zh: '伤害', hi: 'नुकसान' },
  heal: { ru: 'Лечение', ja: '回復', zh: '治疗', hi: 'इलाज' },
  reward: { ru: 'Награда', ja: '報酬', zh: '奖励', hi: 'पुरस्कार' },
  price: { ru: 'Цена', ja: '価格', zh: '价格', hi: 'कीमत' },
  cost: { ru: 'Стоимость', ja: 'コスト', zh: '消耗', hi: 'लागत' },
  event: { ru: 'Событие', ja: 'イベント', zh: '事件', hi: 'घटना' },
  hint: { ru: 'Подсказка', ja: 'ヒント', zh: '提示', hi: 'संकेत' },
  tutorial: { ru: 'Обучение', ja: 'チュートリアル', zh: '教程', hi: 'ट्यूटोरियल' },
  save: { ru: 'Сохранение', ja: 'セーブ', zh: '存档', hi: 'सेव' },
  load: { ru: 'Загрузка', ja: 'ロード', zh: '读取', hi: 'लोड' },
  volume: { ru: 'Громкость', ja: '音量', zh: '音量', hi: 'वॉल्यूम' },
  bgm: { ru: 'Музыка', ja: 'BGM', zh: '音乐', hi: 'संगीत' },
  fontsize: { ru: 'Размер шрифта', ja: '文字サイズ', zh: '字体大小', hi: 'फ़ॉन्ट आकार' },
  language: { ru: 'Язык', ja: '言語', zh: '语言', hi: 'भाषा' },
  debug: { ru: 'Отладка', ja: 'デバッグ', zh: '调试', hi: 'डिबग' },
  random: { ru: 'Случайно', ja: 'ランダム', zh: '随机', hi: 'यादृच्छिक' },
  version: { ru: 'Версия', ja: 'バージョン', zh: '版本', hi: 'संस्करण' },
  enabled: { ru: 'Включено', ja: '有効', zh: '已启用', hi: 'सक्षम' },
  disabled: { ru: 'Отключено', ja: '無効', zh: '已禁用', hi: 'अक्षम' },
  on: { ru: 'Вкл', ja: 'オン', zh: '开', hi: 'चालू' },
  off: { ru: 'Выкл', ja: 'オフ', zh: '关', hi: 'बंद' },
  girlfriend: { ru: 'Девушка', ja: '彼女', zh: '女友', hi: 'प्रेमिका' },
  wife: { ru: 'Жена', ja: '妻', zh: '妻子', hi: 'पत्नी' },
  mother: { ru: 'Мать', ja: '母', zh: '母亲', hi: 'माँ' },
  sister: { ru: 'Сестра', ja: '姉妹', zh: '姐妹', hi: 'बहन' },
  daughter: { ru: 'Дочь', ja: '娘', zh: '女儿', hi: 'बेटी' },
  friend: { ru: 'Друг', ja: '友達', zh: '朋友', hi: 'दोस्त' },
  relationship: { ru: 'Отношения', ja: '関係', zh: '关系', hi: 'रिश्ता' },
  pregnancy: { ru: 'Беременность', ja: '妊娠', zh: '怀孕', hi: 'गर्भावस्था' }
};

// ============================================================
// Токены для разбора составных имён (camelCase/snake_case).
// ru: { n — им. падеж, g — род. падеж, gender — род для согласования
//       прилагательного, adj — {m,f,n}, v — краткое причастие }.
// ja/zh — словоформ нет, собираем по порядку.
// ============================================================
const TOKENS = {
  player: { ru: { n: 'Игрок', g: 'игрока', gender: 'm' }, ja: 'プレイヤー', zh: '玩家', hi: 'खिलाड़ी' },
  gold: { ru: { n: 'Золото', g: 'золота', gender: 'n' }, ja: 'ゴールド', zh: '金币', hi: 'सोना' },
  money: { ru: { n: 'Деньги', g: 'денег', gender: 'pl' }, ja: '所持金', zh: '金钱', hi: 'पैसा' },
  hp: { ru: { n: 'Здоровье', g: 'здоровья', gender: 'n' }, ja: 'HP', zh: '生命值', hi: 'स्वास्थ्य' },
  mp: { ru: { n: 'Мана', g: 'маны', gender: 'f' }, ja: 'MP', zh: '法力值', hi: 'माना' },
  exp: { ru: { n: 'Опыт', g: 'опыта', gender: 'm' }, ja: '経験値', zh: '经验', hi: 'अनुभव' },
  level: { ru: { n: 'Уровень', g: 'уровня', gender: 'm' }, ja: 'レベル', zh: '等级', hi: 'स्तर' },
  quest: { ru: { n: 'Задание', g: 'задания', gender: 'n' }, ja: 'クエスト', zh: '任务', hi: 'क्वेस्ट' },
  enemy: { ru: { n: 'Противник', g: 'противников', gender: 'm' }, ja: '敵', zh: '敌人', hi: 'दुश्मन' },
  count: { ru: { n: 'Количество', g: 'количества', gender: 'n' }, ja: '数', zh: '数量', hi: 'संख्या' },
  game: { ru: { n: 'Игра', g: 'игры', gender: 'f' }, ja: 'ゲーム', zh: '游戏', hi: 'खेल' },
  time: { ru: { n: 'Время', g: 'времени', gender: 'n' }, ja: '時間', zh: '时间', hi: 'समय' },
  current: { ru: { adj: { m: 'Текущий', f: 'Текущая', n: 'Текущее', pl: 'Текущие' } }, ja: '現在', zh: '当前', hi: 'वर्तमान' },
  max: { ru: { adj: { m: 'Максимальный', f: 'Максимальная', n: 'Максимальное', pl: 'Максимальные' } }, ja: '最大', zh: '最大', hi: 'अधिकतम' },
  min: { ru: { adj: { m: 'Минимальный', f: 'Минимальная', n: 'Минимальное', pl: 'Минимальные' } }, ja: '最小', zh: '最小', hi: 'न्यूनतम' },
  completed: { ru: { v: 'выполнено' }, ja: '完了', zh: '完成', hi: 'पूर्ण' },
  finished: { ru: { v: 'завершено' }, ja: '終了', zh: '结束', hi: 'समाप्त' },
  started: { ru: { v: 'начато' }, ja: '開始', zh: '开始', hi: 'शुरू' },
  locked: { ru: { v: 'заблокировано' }, ja: 'ロック', zh: '锁定', hi: 'बंद' },
  opened: { ru: { v: 'открыто' }, ja: '開', zh: '打开', hi: 'खुला' },
  item: { ru: { n: 'Предмет', g: 'предметов', gender: 'm' }, ja: 'アイテム', zh: '物品', hi: 'वस्तु' },
  weapon: { ru: { n: 'Оружие', g: 'оружия', gender: 'n' }, ja: '武器', zh: '武器', hi: 'हथियार' },
  armor: { ru: { n: 'Броня', g: 'брони', gender: 'f' }, ja: '防具', zh: '护甲', hi: 'कवच' },
  actor: { ru: { n: 'Персонаж', g: 'персонажа', gender: 'm' }, ja: 'キャラクター', zh: '角色', hi: 'पात्र' },
  map: { ru: { n: 'Карта', g: 'карты', gender: 'f' }, ja: 'マップ', zh: '地图', hi: 'नक्शा' },
  stage: { ru: { n: 'Этап', g: 'этапа', gender: 'm' }, ja: 'ステージ', zh: '关卡', hi: 'चरण' },
  chapter: { ru: { n: 'Глава', g: 'главы', gender: 'f' }, ja: 'チャプター', zh: '章节', hi: 'अध्याय' },
  day: { ru: { n: 'День', g: 'дня', gender: 'm' }, ja: '日', zh: '天数', hi: 'दिन' },
  point: { ru: { n: 'Очко', g: 'очков', gender: 'n' }, ja: 'ポイント', zh: '点数', hi: 'अंक' },
  score: { ru: { n: 'Счёт', g: 'счёта', gender: 'm' }, ja: 'スコア', zh: '得分', hi: 'अंक' },
  total: { ru: { n: 'Итог', g: 'итога', gender: 'm' }, ja: '合計', zh: '总计', hi: 'कुल' },
  bonus: { ru: { n: 'Бонус', g: 'бонуса', gender: 'm' }, ja: 'ボーナス', zh: '奖励', hi: 'बोनस' },
  speed: { ru: { n: 'Скорость', g: 'скорости', gender: 'f' }, ja: '速度', zh: '速度', hi: 'गति' },
  skill: { ru: { n: 'Навык', g: 'навыка', gender: 'm' }, ja: 'スキル', zh: '技能', hi: 'कौशल' },
  flag: { ru: { n: 'Флаг', g: 'флага', gender: 'm' }, ja: 'フラグ', zh: '标志', hi: 'फ़्लैग' },
  name: { ru: { n: 'Имя', g: 'имени', gender: 'n' }, ja: '名前', zh: '名字', hi: 'नाम' },
  status: { ru: { n: 'Статус', g: 'статуса', gender: 'm' }, ja: 'ステータス', zh: '状态', hi: 'स्थिति' },
  boss: { ru: { n: 'Босс', g: 'босса', gender: 'm' }, ja: 'ボス', zh: '首领', hi: 'बॉस' },
  wave: { ru: { n: 'Волна', g: 'волны', gender: 'f' }, ja: 'ウェーブ', zh: '波次', hi: 'लहर' },
  round: { ru: { n: 'Раунд', g: 'раунда', gender: 'm' }, ja: 'ラウンド', zh: '回合', hi: 'दौर' },
  turn: { ru: { n: 'Ход', g: 'хода', gender: 'm' }, ja: 'ターン', zh: '回合', hi: 'बारी' },
  kill: { ru: { n: 'Убийство', g: 'убийства', gender: 'n' }, ja: '撃破', zh: '击杀', hi: 'हत्या' },
  death: { ru: { n: 'Смерть', g: 'смерти', gender: 'f' }, ja: '死亡', zh: '死亡', hi: 'मृत्यु' },
  win: { ru: { n: 'Победа', g: 'победы', gender: 'f' }, ja: '勝利', zh: '胜利', hi: 'जीत' },
  lose: { ru: { n: 'Поражение', g: 'поражения', gender: 'n' }, ja: '敗北', zh: '失败', hi: 'हार' },
  love: { ru: { n: 'Любовь', g: 'любви', gender: 'f' }, ja: '愛情', zh: '爱情', hi: 'प्रेम' },
  trust: { ru: { n: 'Доверие', g: 'доверия', gender: 'n' }, ja: '信頼', zh: '信任', hi: 'विश्वास' },
  fear: { ru: { n: 'Страх', g: 'страха', gender: 'm' }, ja: '恐怖', zh: '恐惧', hi: 'डर' },
  timeleft: { ru: { n: 'Оставшееся время', g: 'оставшегося времени', gender: 'n' }, ja: '残り時間', zh: '剩余时间', hi: 'बचा समय' },
  potion: { ru: { n: 'Зелье', g: 'зелья', gender: 'n' }, ja: 'ポーション', zh: '药水', hi: 'औषधि' },
  sword: { ru: { n: 'Меч', g: 'меча', gender: 'm' }, ja: '剣', zh: '剑', hi: 'तलवार' },
  shield: { ru: { n: 'Щит', g: 'щита', gender: 'm' }, ja: '盾', zh: '盾牌', hi: 'ढाल' },
  hero: { ru: { n: 'Герой', g: 'героя', gender: 'm' }, ja: '主人公', zh: '主角', hi: 'नायक' },
  warrior: { ru: { n: 'Воин', g: 'воина', gender: 'm' }, ja: '戦士', zh: '战士', hi: 'योद्धा' },
  guard: { ru: { n: 'Страж', g: 'стража', gender: 'm' }, ja: '衛兵', zh: '守卫', hi: 'रक्षक' },
  town: { ru: { n: 'Город', g: 'города', gender: 'm' }, ja: '街', zh: '城镇', hi: 'शहर' },
  dungeon: { ru: { n: 'Подземелье', g: 'подземелья', gender: 'n' }, ja: 'ダンジョン', zh: '地下城', hi: 'कालकोठरी' },
  tutorial: { ru: { n: 'Обучение', g: 'обучения', gender: 'n' }, ja: 'チュートリアル', zh: '教程', hi: 'ट्यूटोरियल' },
  intro: { ru: { n: 'Вступление', g: 'вступления', gender: 'n' }, ja: 'イントロ', zh: '开场', hi: 'भूमिका' },
  bronze: { ru: { adj: { m: 'Бронзовый', f: 'Бронзовая', n: 'Бронзовое', pl: 'Бронзовые' } }, ja: 'ブロンズ', zh: '青铜', hi: 'कांसा' },
  leather: { ru: { adj: { m: 'Кожаный', f: 'Кожаная', n: 'Кожаное', pl: 'Кожаные' } }, ja: '革', zh: '皮革', hi: 'चमड़ा' },
  defeated: { ru: { v: 'побеждён' }, ja: '撃破', zh: '击败', hi: 'पराजित' },
  played: { ru: { v: 'пройдено' }, ja: '済', zh: '已玩', hi: 'खेला' },
  unlocked: { ru: { v: 'разблокировано' }, ja: '解放', zh: '解锁', hi: 'अनलॉक' },
  found: { ru: { v: 'найдено' }, ja: '発見', zh: '找到', hi: 'मिला' },
  visited: { ru: { v: 'посещено' }, ja: '訪問', zh: '访问', hi: 'देखा' },
  enabled: { ru: { v: 'включено' }, ja: '有効', zh: '启用', hi: 'सक्षम' },
  disabled: { ru: { v: 'отключено' }, ja: '無効', zh: '禁用', hi: 'अक्षम' }
};

// Простые множественные числа английских токенов.
const PLURAL = { enemies: 'enemy', items: 'item', weapons: 'weapon', armors: 'armor', actors: 'actor', skills: 'skill', points: 'point', kills: 'kill', deaths: 'death', maps: 'map', waves: 'wave', rounds: 'round', turns: 'turn', stages: 'stage', chapters: 'chapter', days: 'day', flags: 'flag' };

// Разбить имя на токены: PlayerGold -> ['player','gold'],
// CurrentHP -> ['current','hp'], quest_completed -> ['quest','completed'],
// Enemy2Count -> ['enemy','count'] (цифры — разделители).
function splitName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return [];
  // Латиница с границами camelCase/акронимов.
  const parts = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z]+/)
    .map(x => x.toLowerCase())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    const mapped = PLURAL[p] || p;
    // Множественное число -s для известных токенов тоже пробуем.
    if (TOKENS[mapped]) { out.push(mapped); continue; }
    if (p.length > 3 && p.endsWith('s') && TOKENS[p.slice(0, -1)]) { out.push(p.slice(0, -1)); continue; }
    out.push(p);
  }
  return out;
}

function humanizeName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const words = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_\-.]+/)
    .filter(Boolean);
  return words.map(w => (/^[A-Z0-9]+$/.test(w) ? w : (w.charAt(0).toUpperCase() + w.slice(1)))).join(' ');
}

// Русская сборка: прилагательные согласуются с головным словом,
// существительные-модификаторы встают в родительный падеж после головы.
function composeRu(tokens) {
  const forms = tokens.map(t => (TOKENS[t] && TOKENS[t].ru) || null);
  if (!forms.every(Boolean)) return null;
  const last = forms[forms.length - 1];
  if (last.v) {
    const first = forms[0];
    if (forms.length === 2 && first.n) return first.n + ' ' + last.v;
    if (forms.length === 1) return last.v;
    return null;
  }
  if (!last.n) return null;
  const adjParts = [];
  const genParts = [];
  for (let i = 0; i < forms.length - 1; i++) {
    const f = forms[i];
    if (f.adj) {
      const g = last.gender || 'm';
      adjParts.push(f.adj[g] || f.adj.m || '');
    } else if (f.g) {
      genParts.push(f.g);
    } else {
      return null;
    }
  }
  // Прилагательное перед головным словом — голова пишется со строчной.
  let head = last.n;
  if (adjParts.length && head) head = head.charAt(0).toLowerCase() + head.slice(1);
  return adjParts.concat([head]).concat(genParts).join(' ').replace(/\s+/g, ' ').trim();
}

// Собрать метку по встроенному словарю. Возвращает { label, doubtful } или null.
function dictLabel(raw, lang) {
  const name = String(raw == null ? '' : raw).trim();
  if (!name) return null;
  const norm = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (PHRASES[norm] && PHRASES[norm][lang]) return { label: PHRASES[norm][lang], doubtful: false };
  // Имя уже на языке интерфейса — не «переводим» (ru-кириллица, ja-кана/иероглифы для ja и т.п.).
  if (lang === 'ru' && /[А-Яа-яЁё]/.test(name) && !/[A-Za-z]/.test(name)) return null;
  const tokens = splitName(name);
  if (!tokens.length) return null;
  if (lang === 'en') {
    if (!/^[A-Za-z0-9\s_\-.]+$/.test(name)) return null;
    const h = humanizeName(name);
    return h ? { label: h, doubtful: false } : null;
  }
  if (tokens.some(t => !TOKENS[t])) return null;
  if (lang === 'ru') {
    const out = composeRu(tokens);
    return out ? { label: out, doubtful: false } : null;
  }
  if (lang === 'ja') {
    const words = tokens.map(t => TOKENS[t].ja).filter(Boolean);
    if (words.length !== tokens.length) return null;
    return { label: (words.length === 1 ? words[0] : words.join('の')), doubtful: words.length > 1 };
  }
  if (lang === 'zh') {
    const words = tokens.map(t => TOKENS[t].zh).filter(Boolean);
    if (words.length !== tokens.length) return null;
    return { label: words.join(''), doubtful: false };
  }
  // 0.87/T-03: хинди — встроенный словарь (PHRASES.hi + TOKENS.hi). Составное
  // имя собирается из слов в порядке оригинала (определение перед
  // существительным), поэтому для >1 слов метка помечается doubtful: true —
  // оригинал остаётся виден рядом. Незнакомые слова — null (оригинал или
  // машинный перевод выбранного движка).
  if (lang === 'hi') {
    const words = tokens.map(t => TOKENS[t].hi).filter(Boolean);
    if (words.length !== tokens.length) return null;
    return { label: words.join(' '), doubtful: words.length > 1 };
  }
  return null;
}

// Язык исходного имени по письменности (для поля srcLang записи).
function scriptLangOfName(raw) {
  const s = String(raw == null ? '' : raw);
  if (/[\u3040-\u30ff]/.test(s)) return 'ja';
  if (/[\u4e00-\u9fff]/.test(s)) return 'zh';
  if (/[\u0400-\u04ff]/.test(s)) return 'ru';
  if (/[A-Za-z]/.test(s)) return 'en';
  return '';
}

// Пригодно ли имя для машинного перевода (не ID, не число, не значение).
function isTranslatableName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length < 2 || s.length > 80) return false;
  if (/^[\d\s+\-*/.,:=()]+$/.test(s)) return false;
  if (/^(true|false|null|undefined|none|nil)$/i.test(s)) return false;
  if (/^[A-Za-z0-9_]+$/.test(s) && !/[A-Za-z]{2}/.test(s)) return false; // только ID/цифры
  // Технические идентификаторы вида foo.bar / paths / urls — не переводим.
  if (/[\\/:]/.test(s)) return false;
  if (/\.(js|py|rb|json|png|ogg|wav)$/i.test(s)) return false;
  if (/^[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/.test(s)) return false;
  return /[A-Za-z\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF]/.test(s);
}

// Есть ли в импортируемой карте хотя бы одна корректная запись.
function imported_guard(entries) {
  if (!entries || typeof entries !== 'object') return false;
  for (const k of Object.keys(entries)) {
    if (!k || isBadKey(k)) continue;
    const v = entries[k];
    if (typeof v === 'string' && v.trim()) return true;
    if (v && typeof v === 'object' && String(v.label == null ? '' : v.label).trim()) return true;
  }
  return false;
}

// ============================================================
// Хранилище: data/varloc/<sha1(exe)>.json
// {
//   v: 1,
//   langs: {
//     ru: {
//       "PlayerGold": { label, desc, src: 'dict'|'auto'|'user', doubtful, t, k, engine }
//     }
//   }
// }
// Оригинальные имена — ключи; они никогда не меняются. Значения игры
// в этом файле не хранятся и не изменяются.
// ============================================================
class VarLocStore {
  constructor(dir) {
    this.dir = dir;
  }

  fileFor(exe) {
    if (!exe || !String(exe).trim()) return path.join(this.dir, '_global.json');
    return path.join(this.dir, keyFor(exe) + '.json');
  }

  _empty() { return { v: 1, langs: {} }; }

  read(exe) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.fileFor(exe), 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return this._empty();
      if (!raw.langs || typeof raw.langs !== 'object' || Array.isArray(raw.langs)) raw.langs = {};
      for (const lk of Object.keys(raw.langs)) {
        if (!isUiLang(lk)) { delete raw.langs[lk]; continue; }
        const m = raw.langs[lk];
        if (!m || typeof m !== 'object' || Array.isArray(m)) { raw.langs[lk] = {}; continue; }
        // 0.87/F-07: не тащим прототипные ключи из файла в карту языка.
        for (const k of Object.keys(m)) { if (isBadKey(k)) delete m[k]; }
      }
      return raw;
    } catch (e) {
      return this._empty();
    }
  }

  write(exe, doc) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.fileFor(exe);
    const tmp = file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 1), 'utf8');
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* noop */ }
      throw e;
    }
    return doc;
  }

  // Карта локализации игры на язык: { orig: entry } (копия).
  getMap(exe, lang) {
    if (!isUiLang(lang)) return {};
    const doc = this.read(exe);
    const m = (doc.langs && doc.langs[lang]) || {};
    const out = {};
    for (const k of Object.keys(m)) {
      if (!isBadKey(k)) out[k] = m[k];
    }
    return out;
  }

  // Локализовать список имён офлайн-словарём + вернуть неизвестные для
  // машинного перевода. names: [{ name, kind }]. Ничего не меняет в игре.
  // Возвращает { entries: { orig: entry }, unknown: [{name, kind}], changed }.
  localize(exe, lang, engine, names) {
    lang = String(lang || 'ru');
    if (UI_LANGS.indexOf(lang) < 0) lang = 'ru';
    const doc = this.read(exe);
    if (!doc.langs[lang]) doc.langs[lang] = {};
    const map = doc.langs[lang];
    let mapCount = Object.keys(map).length;
    const entries = {};
    const unknown = [];
    const seen = new Set();
    let changed = false;
    for (const it of (Array.isArray(names) ? names : [])) {
      const name = String(it && it.name != null ? it.name : '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      // 0.87/F-07: опасные ключи/слишком длинные имена не локализуем.
      if (isBadKey(name) || name.length > MAX_ORIG_LEN) continue;
      if (!isTranslatableName(name)) continue;
      const hadKey = Object.prototype.hasOwnProperty.call(map, name);
      let cur = hadKey ? map[name] : undefined;
      const k = ctxKey(engine || '', lang, name);
      // 0.86: тип сущности (variable/switch/item/actor/...) и язык оригинала
      // хранятся отдельно от имени — для фильтрации в UI и отчёта.
      const kind = String((it && it.kind) || '').slice(0, 24);
      const srcLang = scriptLangOfName(name);
      // Пользовательская правка неприкосновенна.
      if (cur && cur.src === 'user') { entries[name] = cur; continue; }
      if (cur && cur.label && (cur.src === 'dict' || cur.src === 'auto') && (!cur.k || cur.k === k)) {
        if ((kind && !cur.kind) || (srcLang && !cur.srcLang)) {
          if (kind && !cur.kind) cur.kind = kind;
          if (srcLang && !cur.srcLang) cur.srcLang = srcLang;
          map[name] = cur;
          changed = true;
        }
        entries[name] = cur;
        continue;
      }
      const d = dictLabel(name, lang);
      if (d) {
        if (!hadKey && mapCount >= MAX_ENTRIES_PER_LANG) continue; // лимит записей на язык
        const entry = {
          label: d.label, desc: (cur && cur.desc) || '', src: 'dict', doubtful: !!d.doubtful,
          t: Date.now(), k: k, engine: engine || '',
          kind: kind || (cur && cur.kind) || '', srcLang: srcLang
        };
        map[name] = entry;
        if (!hadKey) mapCount++;
        entries[name] = entry;
        changed = true;
      } else {
        if (cur && cur.label && cur.src === 'auto' && cur.k !== k) {
          // Контекст/движок сменился — старый машинный перевод устарел.
          delete map[name];
          if (hadKey) mapCount--;
          cur = null; // не отдаём удалённый устаревший перевод ниже
          changed = true;
        }
        unknown.push({ name: name, kind: String(it.kind || '') });
        if (cur && cur.label) entries[name] = cur;
      }
    }
    if (changed) this.write(exe, doc);
    return { entries: entries, unknown: unknown, changed: changed };
  }

  // Записать машинный перевод (src='auto'). Не перезаписывает user/dict.
  putAuto(exe, lang, engine, orig, label, desc) {
    if (!isUiLang(lang)) return null;
    const name = String(orig == null ? '' : orig).trim();
    const lbl = String(label == null ? '' : label).trim();
    if (!name || !lbl) return null;
    // 0.87/F-07: опасный ключ/слишком длинное имя — отказ.
    if (isBadKey(name) || name.length > MAX_ORIG_LEN) return null;
    const doc = this.read(exe);
    if (!doc.langs[lang]) doc.langs[lang] = {};
    const map = doc.langs[lang];
    const hadKey = Object.prototype.hasOwnProperty.call(map, name);
    const cur = hadKey ? map[name] : undefined;
    if (cur && (cur.src === 'user' || cur.src === 'dict')) return cur;
    if (!hadKey && Object.keys(map).length >= MAX_ENTRIES_PER_LANG) return null;
    const entry = {
      label: lbl.slice(0, 120), desc: String(desc == null ? '' : desc).slice(0, 300), src: 'auto', doubtful: true,
      t: Date.now(), k: ctxKey(engine || '', lang, name), engine: engine || '',
      kind: (cur && cur.kind) || '', srcLang: scriptLangOfName(name)
    };
    map[name] = entry;
    this.write(exe, doc);
    return entry;
  }

  // Ручная правка пользователя (высший приоритет). label === '' — сброс
  // на оригинал (запись удаляется).
  setUser(exe, lang, orig, label, desc) {
    if (!isUiLang(lang)) return { ok: false, error: 'неизвестный язык: ' + lang };
    const name = String(orig == null ? '' : orig).trim();
    if (!name) return { ok: false, error: 'нужен orig' };
    if (isBadKey(name)) return { ok: false, error: 'недопустимый ключ: ' + name };
    if (name.length > MAX_ORIG_LEN) return { ok: false, error: 'orig длиннее ' + MAX_ORIG_LEN + ' символов' };
    const lbl = String(label == null ? '' : label).trim().slice(0, 120);
    const doc = this.read(exe);
    if (!doc.langs[lang]) doc.langs[lang] = {};
    const map = doc.langs[lang];
    const hadKey = Object.prototype.hasOwnProperty.call(map, name);
    if (!lbl) {
      if (hadKey) { delete map[name]; this.write(exe, doc); }
      return { ok: true, orig: name, removed: true };
    }
    if (!hadKey && Object.keys(map).length >= MAX_ENTRIES_PER_LANG) {
      return { ok: false, error: 'достигнут лимит записей на язык (' + MAX_ENTRIES_PER_LANG + ')' };
    }
    const entry = {
      label: lbl,
      desc: String(desc == null ? '' : desc).trim().slice(0, 300),
      src: 'user', doubtful: false, t: Date.now(),
      k: ctxKey('', lang, name), engine: ''
    };
    map[name] = entry;
    this.write(exe, doc);
    return { ok: true, orig: name, entry: entry };
  }

  // Восстановить оригинал (удалить запись) — то же, что setUser с пустой меткой.
  reset(exe, lang, orig) {
    return this.setUser(exe, lang, orig, '');
  }

  // Экспорт: { version, game, lang, entries }.
  exportDoc(exe, lang) {
    return { version: 1, game: String(exe || ''), lang: String(lang || 'ru'), entries: this.getMap(exe, lang) };
  }

  // Импорт: { entries } или карта orig->{label,desc} / orig->строка.
  // Пользовательские записи импорта перекрывают существующие; auto/dict
  // заполняют только отсутствующие (не затирают ручные правки).
  importDoc(exe, lang, data) {
    if (!isUiLang(lang)) return { ok: false, error: 'неизвестный язык: ' + lang };
    let entries = null;
    if (data && typeof data === 'object') {
      if (data.entries && typeof data.entries === 'object' && !Array.isArray(data.entries)) entries = data.entries;
      else if (!Array.isArray(data)) entries = data;
    }
    if (!entries) return { ok: false, error: 'нет entries' };
    if (!imported_guard(entries)) return { ok: false, error: 'нет корректных записей' };
    const doc = this.read(exe);
    if (!doc.langs[lang]) doc.langs[lang] = {};
    const map = doc.langs[lang];
    let mapCount = Object.keys(map).length;
    let imported = 0, skipped = 0, limited = false, limitedTotal = false;
    for (const orig of Object.keys(entries)) {
      if (imported >= MAX_IMPORT_ENTRIES) { limited = true; skipped++; continue; }
      if (!orig || isBadKey(orig) || orig.length > MAX_ORIG_LEN) { skipped++; continue; }
      let v = entries[orig];
      if (typeof v === 'string') v = { label: v };
      if (!v || typeof v !== 'object') { skipped++; continue; }
      const label = String(v.label == null ? '' : v.label).trim().slice(0, 120);
      const desc = String(v.desc == null ? '' : v.desc).trim().slice(0, 300);
      if (!label) { skipped++; continue; }
      const src = (v.src === 'auto' || v.src === 'dict') ? v.src : 'user';
      const hadKey = Object.prototype.hasOwnProperty.call(map, orig);
      const cur = hadKey ? map[orig] : undefined;
      // 0.86: иерархия источников (7.3): ручной перевод пользователя >
      // импортированный пользовательский перевод > проверенный словарь >
      // машинный перевод > оригинал. Раньше импорт мог перезаписать ручную
      // правку (src:'user') и словарь (src:'dict') записью src:'auto'.
      const curLocalUser = !!(cur && cur.src === 'user' && !cur.imp);
      if (curLocalUser) { skipped++; continue; }                       // ручная правка неприкосновенна
      if (src === 'auto' && cur && (cur.src === 'dict' || cur.src === 'user')) { skipped++; continue; } // auto не бьёт словарь/импорт-пользователя
      // 0.87/F-07: общий лимит записей на язык (не только за один импорт).
      if (!hadKey && mapCount >= MAX_ENTRIES_PER_LANG) { limited = true; limitedTotal = true; skipped++; continue; }
      map[orig] = {
        label: label, desc: desc, src: src,
        doubtful: src === 'auto' ? true : !!v.doubtful,
        t: Date.now(), k: ctxKey(v.engine || '', lang, orig), engine: String(v.engine || '').slice(0, 24),
        kind: String(v.kind == null ? '' : v.kind).slice(0, 24) || (cur && cur.kind) || '',
        srcLang: scriptLangOfName(orig),
        imp: 1
      };
      if (!hadKey) mapCount++;
      imported++;
    }
    this.write(exe, doc);
    return limited
      ? { ok: true, imported: imported, skipped: skipped, limited: true, limit: limitedTotal && imported < MAX_IMPORT_ENTRIES ? MAX_ENTRIES_PER_LANG : MAX_IMPORT_ENTRIES }
      : { ok: true, imported: imported, skipped: skipped };
  }

  // 0.87/F-07: статистика хранилища — число записей по языкам.
  stats(exe) {
    const doc = this.read(exe);
    const out = {};
    for (const l of UI_LANGS) {
      const m = (doc.langs && doc.langs[l]) || {};
      out[l] = Object.keys(m).length;
    }
    return out;
  }

  // 0.87/F-07: удалить записи языка, чьих имён нет в keepNames.
  // Ручные правки пользователя (src:'user') не удаляются никогда.
  // Возвращает число удалённых записей.
  removeUnused(exe, lang, keepNames) {
    if (!isUiLang(lang)) return 0;
    if (!Array.isArray(keepNames) && !(keepNames instanceof Set)) return 0;
    const arr = (keepNames instanceof Set) ? Array.from(keepNames) : keepNames;
    const keep = new Set(arr.map(x => String(x)));
    const doc = this.read(exe);
    const map = doc.langs && doc.langs[lang];
    if (!map || typeof map !== 'object' || Array.isArray(map)) return 0;
    let removed = 0;
    for (const k of Object.keys(map)) {
      if (keep.has(k)) continue;
      const v = map[k];
      if (v && v.src === 'user') continue;
      delete map[k];
      removed++;
    }
    if (removed) this.write(exe, doc);
    return removed;
  }
}

module.exports = {
  VarLocStore, dictLabel, splitName, humanizeName, isTranslatableName, ctxKey, scriptLangOfName,
  keyFor, normExe, UI_LANGS, isUiLang, isBadKey, PHRASES, TOKENS, MAX_IMPORT_ENTRIES, scriptLangOfName,
  MAX_ORIG_LEN, MAX_ENTRIES_PER_LANG
};
