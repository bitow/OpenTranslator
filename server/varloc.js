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

// ============================================================
// Офлайн-словарь: точные имена (нормализованные, без регистра и
// разделителей) -> готовые метки. Покрывает частые имена переменных
// RPG Maker / Ren'Py, которые чаще всего встречаются в играх.
// ============================================================
const PHRASES = {
  playergold: { ru: 'Золото игрока', ja: 'プレイヤーのゴールド', zh: '玩家金币' },
  currenthp: { ru: 'Текущее здоровье', ja: '現在のHP', zh: '当前生命值' },
  currentmp: { ru: 'Текущая мана', ja: '現在のMP', zh: '当前法力值' },
  questcompleted: { ru: 'Задание выполнено', ja: 'クエスト完了', zh: '任务完成' },
  enemycount: { ru: 'Количество противников', ja: '敵の数', zh: '敌人数量' },
  gametime: { ru: 'Игровое время', ja: 'ゲーム時間', zh: '游戏时间' },
  playerlevel: { ru: 'Уровень игрока', ja: 'プレイヤーのレベル', zh: '玩家等级' },
  playerexp: { ru: 'Опыт игрока', ja: 'プレイヤーの経験値', zh: '玩家经验' },
  playerhp: { ru: 'Здоровье игрока', ja: 'プレイヤーのHP', zh: '玩家生命值' },
  playermp: { ru: 'Мана игрока', ja: 'プレイヤーのMP', zh: '玩家法力值' },
  maxhp: { ru: 'Максимальное здоровье', ja: '最大HP', zh: '最大生命值' },
  maxmp: { ru: 'Максимальная мана', ja: '最大MP', zh: '最大法力值' },
  itemcount: { ru: 'Количество предметов', ja: 'アイテム数', zh: '物品数量' },
  gold: { ru: 'Золото', ja: 'ゴールド', zh: '金币' },
  money: { ru: 'Деньги', ja: '所持金', zh: '金钱' },
  hp: { ru: 'Здоровье', ja: 'HP', zh: '生命值' },
  mp: { ru: 'Мана', ja: 'MP', zh: '法力值' },
  tp: { ru: 'Тактический запас', ja: 'TP', zh: '战术点' },
  exp: { ru: 'Опыт', ja: '経験値', zh: '经验' },
  level: { ru: 'Уровень', ja: 'レベル', zh: '等级' },
  time: { ru: 'Время', ja: '時間', zh: '时间' },
  score: { ru: 'Счёт', ja: 'スコア', zh: '得分' },
  kills: { ru: 'Убийства', ja: '撃破数', zh: '击杀数' },
  deaths: { ru: 'Смерти', ja: '死亡数', zh: '死亡次数' },
  quest: { ru: 'Задание', ja: 'クエスト', zh: '任务' },
  chapter: { ru: 'Глава', ja: 'チャプター', zh: '章节' },
  stage: { ru: 'Этап', ja: 'ステージ', zh: '关卡' },
  map: { ru: 'Карта', ja: 'マップ', zh: '地图' },
  player: { ru: 'Игрок', ja: 'プレイヤー', zh: '玩家' },
  playerx: { ru: 'Координата игрока X', ja: 'プレイヤーのX座標', zh: '玩家X坐标' },
  playery: { ru: 'Координата игрока Y', ja: 'プレイヤーのY座標', zh: '玩家Y坐标' },
  day: { ru: 'День', ja: '日', zh: '天数' },
  year: { ru: 'Год', ja: '年', zh: '年份' },
  month: { ru: 'Месяц', ja: '月', zh: '月份' },
  hour: { ru: 'Час', ja: '時', zh: '小时' },
  minute: { ru: 'Минута', ja: '分', zh: '分钟' },
  difficulty: { ru: 'Сложность', ja: '難易度', zh: '难度' },
  progress: { ru: 'Прогресс', ja: '進行度', zh: '进度' },
  ending: { ru: 'Концовка', ja: 'エンディング', zh: '结局' },
  route: { ru: 'Маршрут', ja: 'ルート', zh: '路线' },
  affection: { ru: 'Привязанность', ja: '好感度', zh: '好感度' },
  trust: { ru: 'Доверие', ja: '信頼', zh: '信任' },
  love: { ru: 'Любовь', ja: '愛情', zh: '爱情' },
  fear: { ru: 'Страх', ja: '恐怖', zh: '恐惧' },
  stress: { ru: 'Стресс', ja: 'ストレス', zh: '压力' },
  stamina: { ru: 'Выносливость', ja: 'スタミナ', zh: '体力' },
  energy: { ru: 'Энергия', ja: 'エネルギー', zh: '能量' },
  hunger: { ru: 'Голод', ja: '空腹', zh: '饥饿' },
  thirst: { ru: 'Жажда', ja: '渇き', zh: '口渴' },
  fatigue: { ru: 'Усталость', ja: '疲労', zh: '疲劳' },
  attack: { ru: 'Атака', ja: '攻撃', zh: '攻击' },
  defense: { ru: 'Защита', ja: '防御', zh: '防御' },
  speed: { ru: 'Скорость', ja: '速度', zh: '速度' },
  luck: { ru: 'Удача', ja: '運', zh: '幸运' },
  agility: { ru: 'Ловкость', ja: '敏捷', zh: '敏捷' },
  magic: { ru: 'Магия', ja: '魔法', zh: '魔法' },
  faith: { ru: 'Вера', ja: '信仰', zh: '信仰' },
  sin: { ru: 'Грех', ja: '罪', zh: '罪孽' },
  lust: { ru: 'Похоть', ja: '欲情', zh: '欲望' },
  corruption: { ru: 'Порча', ja: '堕落', zh: '堕落' },
  suspicion: { ru: 'Подозрение', ja: '疑念', zh: '怀疑' },
  crime: { ru: 'Преступление', ja: '犯罪', zh: '罪行' },
  bounty: { ru: 'Награда за голову', ja: '懸賞金', zh: '赏金' },
  reputation: { ru: 'Репутация', ja: '評判', zh: '声望' },
  fame: { ru: 'Известность', ja: '名声', zh: '名声' },
  rank: { ru: 'Ранг', ja: 'ランク', zh: '排名' },
  points: { ru: 'Очки', ja: 'ポイント', zh: '点数' },
  token: { ru: 'Жетон', ja: 'トークン', zh: '代币' },
  crystal: { ru: 'Кристалл', ja: 'クリスタル', zh: '水晶' },
  key: { ru: 'Ключ', ja: '鍵', zh: '钥匙' },
  haskey: { ru: 'Есть ключ', ja: '鍵を持っている', zh: '拥有钥匙' },
  door: { ru: 'Дверь', ja: 'ドア', zh: '门' },
  open: { ru: 'Открыто', ja: '開いている', zh: '已打开' },
  locked: { ru: 'Заблокировано', ja: 'ロック中', zh: '已锁定' },
  completed: { ru: 'Выполнено', ja: '完了', zh: '已完成' },
  finished: { ru: 'Завершено', ja: '終了', zh: '已结束' },
  started: { ru: 'Начато', ja: '開始済み', zh: '已开始' },
  found: { ru: 'Найдено', ja: '発見済み', zh: '已找到' },
  visited: { ru: 'Посещено', ja: '訪問済み', zh: '已访问' },
  unlocked: { ru: 'Разблокировано', ja: '解放済み', zh: '已解锁' },
  count: { ru: 'Количество', ja: '数', zh: '数量' },
  total: { ru: 'Всего', ja: '合計', zh: '总计' },
  current: { ru: 'Текущее', ja: '現在', zh: '当前' },
  max: { ru: 'Максимум', ja: '最大', zh: '最大' },
  min: { ru: 'Минимум', ja: '最小', zh: '最小' },
  game: { ru: 'Игра', ja: 'ゲーム', zh: '游戏' },
  world: { ru: 'Мир', ja: '世界', zh: '世界' },
  name: { ru: 'Имя', ja: '名前', zh: '名字' },
  playername: { ru: 'Имя игрока', ja: 'プレイヤー名', zh: '玩家名字' },
  status: { ru: 'Статус', ja: 'ステータス', zh: '状态' },
  flag: { ru: 'Флаг', ja: 'フラグ', zh: '标志' },
  shop: { ru: 'Магазин', ja: 'ショップ', zh: '商店' },
  inventory: { ru: 'Инвентарь', ja: 'インベントリ', zh: '背包' },
  weapon: { ru: 'Оружие', ja: '武器', zh: '武器' },
  armor: { ru: 'Броня', ja: '防具', zh: '护甲' },
  item: { ru: 'Предмет', ja: 'アイテム', zh: '物品' },
  skill: { ru: 'Навык', ja: 'スキル', zh: '技能' },
  actor: { ru: 'Персонаж', ja: 'キャラクター', zh: '角色' },
  party: { ru: 'Отряд', ja: 'パーティ', zh: '队伍' },
  guild: { ru: 'Гильдия', ja: 'ギルド', zh: '公会' },
  town: { ru: 'Город', ja: '街', zh: '城镇' },
  dungeon: { ru: 'Подземелье', ja: 'ダンジョン', zh: '地下城' },
  forest: { ru: 'Лес', ja: '森', zh: '森林' },
  cave: { ru: 'Пещера', ja: '洞窟', zh: '洞穴' },
  castle: { ru: 'Замок', ja: '城', zh: '城堡' },
  village: { ru: 'Деревня', ja: '村', zh: '村庄' },
  battle: { ru: 'Бой', ja: '戦闘', zh: '战斗' },
  win: { ru: 'Победа', ja: '勝利', zh: '胜利' },
  lose: { ru: 'Поражение', ja: '敗北', zh: '失败' },
  turn: { ru: 'Ход', ja: 'ターン', zh: '回合' },
  round: { ru: 'Раунд', ja: 'ラウンド', zh: '回合' },
  damage: { ru: 'Урон', ja: 'ダメージ', zh: '伤害' },
  heal: { ru: 'Лечение', ja: '回復', zh: '治疗' },
  reward: { ru: 'Награда', ja: '報酬', zh: '奖励' },
  price: { ru: 'Цена', ja: '価格', zh: '价格' },
  cost: { ru: 'Стоимость', ja: 'コスト', zh: '消耗' },
  event: { ru: 'Событие', ja: 'イベント', zh: '事件' },
  hint: { ru: 'Подсказка', ja: 'ヒント', zh: '提示' },
  tutorial: { ru: 'Обучение', ja: 'チュートリアル', zh: '教程' },
  save: { ru: 'Сохранение', ja: 'セーブ', zh: '存档' },
  load: { ru: 'Загрузка', ja: 'ロード', zh: '读取' },
  volume: { ru: 'Громкость', ja: '音量', zh: '音量' },
  bgm: { ru: 'Музыка', ja: 'BGM', zh: '音乐' },
  fontsize: { ru: 'Размер шрифта', ja: '文字サイズ', zh: '字体大小' },
  language: { ru: 'Язык', ja: '言語', zh: '语言' },
  debug: { ru: 'Отладка', ja: 'デバッグ', zh: '调试' },
  random: { ru: 'Случайно', ja: 'ランダム', zh: '随机' },
  version: { ru: 'Версия', ja: 'バージョン', zh: '版本' },
  enabled: { ru: 'Включено', ja: '有効', zh: '已启用' },
  disabled: { ru: 'Отключено', ja: '無効', zh: '已禁用' },
  on: { ru: 'Вкл', ja: 'オン', zh: '开' },
  off: { ru: 'Выкл', ja: 'オフ', zh: '关' },
  girlfriend: { ru: 'Девушка', ja: '彼女', zh: '女友' },
  wife: { ru: 'Жена', ja: '妻', zh: '妻子' },
  mother: { ru: 'Мать', ja: '母', zh: '母亲' },
  sister: { ru: 'Сестра', ja: '姉妹', zh: '姐妹' },
  daughter: { ru: 'Дочь', ja: '娘', zh: '女儿' },
  friend: { ru: 'Друг', ja: '友達', zh: '朋友' },
  relationship: { ru: 'Отношения', ja: '関係', zh: '关系' },
  pregnancy: { ru: 'Беременность', ja: '妊娠', zh: '怀孕' }
};

// ============================================================
// Токены для разбора составных имён (camelCase/snake_case).
// ru: { n — им. падеж, g — род. падеж, gender — род для согласования
//       прилагательного, adj — {m,f,n}, v — краткое причастие }.
// ja/zh — словоформ нет, собираем по порядку.
// ============================================================
const TOKENS = {
  player: { ru: { n: 'Игрок', g: 'игрока', gender: 'm' }, ja: 'プレイヤー', zh: '玩家' },
  gold: { ru: { n: 'Золото', g: 'золота', gender: 'n' }, ja: 'ゴールド', zh: '金币' },
  money: { ru: { n: 'Деньги', g: 'денег', gender: 'pl' }, ja: '所持金', zh: '金钱' },
  hp: { ru: { n: 'Здоровье', g: 'здоровья', gender: 'n' }, ja: 'HP', zh: '生命值' },
  mp: { ru: { n: 'Мана', g: 'маны', gender: 'f' }, ja: 'MP', zh: '法力值' },
  exp: { ru: { n: 'Опыт', g: 'опыта', gender: 'm' }, ja: '経験値', zh: '经验' },
  level: { ru: { n: 'Уровень', g: 'уровня', gender: 'm' }, ja: 'レベル', zh: '等级' },
  quest: { ru: { n: 'Задание', g: 'задания', gender: 'n' }, ja: 'クエスト', zh: '任务' },
  enemy: { ru: { n: 'Противник', g: 'противников', gender: 'm' }, ja: '敵', zh: '敌人' },
  count: { ru: { n: 'Количество', g: 'количества', gender: 'n' }, ja: '数', zh: '数量' },
  game: { ru: { n: 'Игра', g: 'игры', gender: 'f' }, ja: 'ゲーム', zh: '游戏' },
  time: { ru: { n: 'Время', g: 'времени', gender: 'n' }, ja: '時間', zh: '时间' },
  current: { ru: { adj: { m: 'Текущий', f: 'Текущая', n: 'Текущее', pl: 'Текущие' } }, ja: '現在', zh: '当前' },
  max: { ru: { adj: { m: 'Максимальный', f: 'Максимальная', n: 'Максимальное', pl: 'Максимальные' } }, ja: '最大', zh: '最大' },
  min: { ru: { adj: { m: 'Минимальный', f: 'Минимальная', n: 'Минимальное', pl: 'Минимальные' } }, ja: '最小', zh: '最小' },
  completed: { ru: { v: 'выполнено' }, ja: '完了', zh: '完成' },
  finished: { ru: { v: 'завершено' }, ja: '終了', zh: '结束' },
  started: { ru: { v: 'начато' }, ja: '開始', zh: '开始' },
  locked: { ru: { v: 'заблокировано' }, ja: 'ロック', zh: '锁定' },
  opened: { ru: { v: 'открыто' }, ja: '開', zh: '打开' },
  item: { ru: { n: 'Предмет', g: 'предметов', gender: 'm' }, ja: 'アイテム', zh: '物品' },
  weapon: { ru: { n: 'Оружие', g: 'оружия', gender: 'n' }, ja: '武器', zh: '武器' },
  armor: { ru: { n: 'Броня', g: 'брони', gender: 'f' }, ja: '防具', zh: '护甲' },
  actor: { ru: { n: 'Персонаж', g: 'персонажа', gender: 'm' }, ja: 'キャラクター', zh: '角色' },
  map: { ru: { n: 'Карта', g: 'карты', gender: 'f' }, ja: 'マップ', zh: '地图' },
  stage: { ru: { n: 'Этап', g: 'этапа', gender: 'm' }, ja: 'ステージ', zh: '关卡' },
  chapter: { ru: { n: 'Глава', g: 'главы', gender: 'f' }, ja: 'チャプター', zh: '章节' },
  day: { ru: { n: 'День', g: 'дня', gender: 'm' }, ja: '日', zh: '天数' },
  point: { ru: { n: 'Очко', g: 'очков', gender: 'n' }, ja: 'ポイント', zh: '点数' },
  score: { ru: { n: 'Счёт', g: 'счёта', gender: 'm' }, ja: 'スコア', zh: '得分' },
  total: { ru: { n: 'Итог', g: 'итога', gender: 'm' }, ja: '合計', zh: '总计' },
  bonus: { ru: { n: 'Бонус', g: 'бонуса', gender: 'm' }, ja: 'ボーナス', zh: '奖励' },
  speed: { ru: { n: 'Скорость', g: 'скорости', gender: 'f' }, ja: '速度', zh: '速度' },
  skill: { ru: { n: 'Навык', g: 'навыка', gender: 'm' }, ja: 'スキル', zh: '技能' },
  flag: { ru: { n: 'Флаг', g: 'флага', gender: 'm' }, ja: 'フラグ', zh: '标志' },
  name: { ru: { n: 'Имя', g: 'имени', gender: 'n' }, ja: '名前', zh: '名字' },
  status: { ru: { n: 'Статус', g: 'статуса', gender: 'm' }, ja: 'ステータス', zh: '状态' },
  boss: { ru: { n: 'Босс', g: 'босса', gender: 'm' }, ja: 'ボス', zh: '首领' },
  wave: { ru: { n: 'Волна', g: 'волны', gender: 'f' }, ja: 'ウェーブ', zh: '波次' },
  round: { ru: { n: 'Раунд', g: 'раунда', gender: 'm' }, ja: 'ラウンド', zh: '回合' },
  turn: { ru: { n: 'Ход', g: 'хода', gender: 'm' }, ja: 'ターン', zh: '回合' },
  kill: { ru: { n: 'Убийство', g: 'убийства', gender: 'n' }, ja: '撃破', zh: '击杀' },
  death: { ru: { n: 'Смерть', g: 'смерти', gender: 'f' }, ja: '死亡', zh: '死亡' },
  win: { ru: { n: 'Победа', g: 'победы', gender: 'f' }, ja: '勝利', zh: '胜利' },
  lose: { ru: { n: 'Поражение', g: 'поражения', gender: 'n' }, ja: '敗北', zh: '失败' },
  love: { ru: { n: 'Любовь', g: 'любви', gender: 'f' }, ja: '愛情', zh: '爱情' },
  trust: { ru: { n: 'Доверие', g: 'доверия', gender: 'n' }, ja: '信頼', zh: '信任' },
  fear: { ru: { n: 'Страх', g: 'страха', gender: 'm' }, ja: '恐怖', zh: '恐惧' },
  timeleft: { ru: { n: 'Оставшееся время', g: 'оставшегося времени', gender: 'n' }, ja: '残り時間', zh: '剩余时间' },
  potion: { ru: { n: 'Зелье', g: 'зелья', gender: 'n' }, ja: 'ポーション', zh: '药水' },
  sword: { ru: { n: 'Меч', g: 'меча', gender: 'm' }, ja: '剣', zh: '剑' },
  shield: { ru: { n: 'Щит', g: 'щита', gender: 'm' }, ja: '盾', zh: '盾牌' },
  hero: { ru: { n: 'Герой', g: 'героя', gender: 'm' }, ja: '主人公', zh: '主角' },
  warrior: { ru: { n: 'Воин', g: 'воина', gender: 'm' }, ja: '戦士', zh: '战士' },
  guard: { ru: { n: 'Страж', g: 'стража', gender: 'm' }, ja: '衛兵', zh: '守卫' },
  town: { ru: { n: 'Город', g: 'города', gender: 'm' }, ja: '街', zh: '城镇' },
  dungeon: { ru: { n: 'Подземелье', g: 'подземелья', gender: 'n' }, ja: 'ダンジョン', zh: '地下城' },
  tutorial: { ru: { n: 'Обучение', g: 'обучения', gender: 'n' }, ja: 'チュートリアル', zh: '教程' },
  intro: { ru: { n: 'Вступление', g: 'вступления', gender: 'n' }, ja: 'イントロ', zh: '开场' },
  bronze: { ru: { adj: { m: 'Бронзовый', f: 'Бронзовая', n: 'Бронзовое', pl: 'Бронзовые' } }, ja: 'ブロンズ', zh: '青铜' },
  leather: { ru: { adj: { m: 'Кожаный', f: 'Кожаная', n: 'Кожаное', pl: 'Кожаные' } }, ja: '革', zh: '皮革' },
  defeated: { ru: { v: 'побеждён' }, ja: '撃破', zh: '击败' },
  played: { ru: { v: 'пройдено' }, ja: '済', zh: '已玩' },
  unlocked: { ru: { v: 'разблокировано' }, ja: '解放', zh: '解锁' },
  found: { ru: { v: 'найдено' }, ja: '発見', zh: '找到' },
  visited: { ru: { v: 'посещено' }, ja: '訪問', zh: '访问' },
  enabled: { ru: { v: 'включено' }, ja: '有効', zh: '启用' },
  disabled: { ru: { v: 'отключено' }, ja: '無効', zh: '禁用' }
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
  // hi и прочие языки без встроенного словаря — только фразы/английский.
  if (lang === 'hi') {
    const en = humanizeName(name);
    return en ? { label: en, doubtful: true } : null;
  }
  return null;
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
    if (!k || k === '__proto__') continue;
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
    const doc = this.read(exe);
    const m = (doc.langs && doc.langs[lang]) || {};
    return Object.assign({}, m);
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
    const entries = {};
    const unknown = [];
    const seen = new Set();
    let changed = false;
    for (const it of (Array.isArray(names) ? names : [])) {
      const name = String(it && it.name != null ? it.name : '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      if (!isTranslatableName(name)) continue;
      const cur = map[name];
      const k = ctxKey(engine || '', lang, name);
      // Пользовательская правка неприкосновенна.
      if (cur && cur.src === 'user') { entries[name] = cur; continue; }
      if (cur && cur.label && (cur.src === 'dict' || cur.src === 'auto') && (!cur.k || cur.k === k)) {
        entries[name] = cur;
        continue;
      }
      const d = dictLabel(name, lang);
      if (d) {
        const entry = { label: d.label, desc: (cur && cur.desc) || '', src: 'dict', doubtful: !!d.doubtful, t: Date.now(), k: k, engine: engine || '' };
        map[name] = entry;
        entries[name] = entry;
        changed = true;
      } else {
        if (cur && cur.label && cur.src === 'auto' && cur.k !== k) {
          // Контекст/движок сменился — старый машинный перевод устарел.
          delete map[name];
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
    const name = String(orig == null ? '' : orig).trim();
    const lbl = String(label == null ? '' : label).trim();
    if (!name || !lbl) return null;
    const doc = this.read(exe);
    if (!doc.langs[lang]) doc.langs[lang] = {};
    const map = doc.langs[lang];
    const cur = map[name];
    if (cur && (cur.src === 'user' || cur.src === 'dict')) return cur;
    const entry = { label: lbl.slice(0, 120), desc: String(desc == null ? '' : desc).slice(0, 300), src: 'auto', doubtful: true, t: Date.now(), k: ctxKey(engine || '', lang, name), engine: engine || '' };
    map[name] = entry;
    this.write(exe, doc);
    return entry;
  }

  // Ручная правка пользователя (высший приоритет). label === '' — сброс
  // на оригинал (запись удаляется).
  setUser(exe, lang, orig, label, desc) {
    const name = String(orig == null ? '' : orig).trim();
    if (!name) return { ok: false, error: 'нужен orig' };
    const lbl = String(label == null ? '' : label).trim().slice(0, 120);
    const doc = this.read(exe);
    if (!doc.langs[lang]) doc.langs[lang] = {};
    const map = doc.langs[lang];
    if (!lbl) {
      if (map[name]) { delete map[name]; this.write(exe, doc); }
      return { ok: true, orig: name, removed: true };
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
    let imported = 0, skipped = 0;
    for (const orig of Object.keys(entries)) {
      if (!orig || orig === '__proto__') { skipped++; continue; }
      let v = entries[orig];
      if (typeof v === 'string') v = { label: v };
      if (!v || typeof v !== 'object') { skipped++; continue; }
      const label = String(v.label == null ? '' : v.label).trim().slice(0, 120);
      const desc = String(v.desc == null ? '' : v.desc).trim().slice(0, 300);
      if (!label) { skipped++; continue; }
      const src = (v.src === 'auto' || v.src === 'dict') ? v.src : 'user';
      const cur = map[orig];
      if (cur && cur.src === 'user' && src !== 'user') { skipped++; continue; }
      map[orig] = {
        label: label, desc: desc, src: src,
        doubtful: src === 'auto' ? true : !!v.doubtful,
        t: Date.now(), k: ctxKey(v.engine || '', lang, orig), engine: String(v.engine || '')
      };
      imported++;
    }
    this.write(exe, doc);
    return { ok: true, imported: imported, skipped: skipped };
  }
}

module.exports = {
  VarLocStore, dictLabel, splitName, humanizeName, isTranslatableName, ctxKey,
  keyFor, normExe, UI_LANGS, PHRASES, TOKENS
};
