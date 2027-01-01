# OpenTranslator 0.91 — совместимость движков (статусы проверок)

Дата подготовки: 2 января 2027. Стенд live-проверок — отдельный, вне релизного пакета; mock-переводчик (OpenAI-совместимый). Реальные Google/OpenAI API в этом прогоне не проверялись.

Статусы (строгие): `SUPPORTED` — проверена заявленная функциональность; `PARTIALLY SUPPORTED` — работает часть; `EXPERIMENTAL` — есть, стабильность не подтверждена; `UNSUPPORTED` — не реализовано/не работает; `FAILED` — проверка нашла конкретную неисправность; `NOT TESTED` — не проверялось.

## Матрица по движкам (0.91)

| Движок | Запуск | Hook (verified / ready) | Перевод в окне | Инспектор | Изменения состояния | Файлы | Визуал |
|---|---|---|---|---|---|---|---|
| RPG Maker MV | SUPPORTED | SUPPORTED (verified+ready по росту кадров) | SUPPORTED (визуально: одна строка `[RU]`, без двойного префикса) | SUPPORTED (по 0.90 + регрессия) | PARTIALLY (cheat/state, правки — по 0.90) | SUPPORTED (0.90/0.91 ФМ) | SUPPORTED |
| RPG Maker MZ | SUPPORTED | SUPPORTED (ready=true; старый MTool-хук отключён автоматически) | SUPPORTED | SUPPORTED (через `/api/mv/eval`: 0.31 с под модалкой) | PARTIALLY | SUPPORTED | PARTIALLY (меню MV; MZ проверен API) |
| RGSS1 (XP) | SUPPORTED (запускается, окно 666×551 с меню) | SUPPORTED: verified+ready=true после исправлений 0.91 | PARTIALLY (хук переводит, визуального прогона диалога нет) | SUPPORTED: actors 9, maps 496, variables 200, switches 300; eval 1.52 с | PARTIALLY (cheat/state ok) | SUPPORTED | SUPPORTED (титульный экран) |
| RGSS2 (VX) | SUPPORTED (авто-копия `Scripts.ot.rvdata`, 615 замен; ошибок скриптов нет) | SUPPORTED: verified+ready=true | PARTIALLY (меню переведено: `[RU] New Game`, один префикс; диалог не снимался) | SUPPORTED: actors 26, maps 239, variables 100, switches 700; eval 1.32 с | SUPPORTED (cheat/state ok) | SUPPORTED | SUPPORTED (титульный экран) |
| RGSS3 (VX Ace) | SUPPORTED | SUPPORTED: verified+ready=true | PARTIALLY (инспектор/хук живы; визуальный прогон перевода не снят) | SUPPORTED: actors 11, maps 52, variables 100, switches 100; state 1.49 с | PARTIALLY | SUPPORTED | SUPPORTED (титульный экран) |
| Ren'Py | SUPPORTED (0.90) | SUPPORTED (0.90) | SUPPORTED (0.90, асинхронный воркер) | PARTIALLY (только store-переменные) | PARTIALLY | SUPPORTED | PARTIALLY (0.90) |
| NW.js | SUPPORTED (0.90) | SUPPORTED (0.90; 0.91: встроенный конфиг + работа без Node) | SUPPORTED (0.90) | UNSUPPORTED (нет инспектора сущностей) | UNSUPPORTED | SUPPORTED | PARTIALLY |
| Tauri / WebView2 (без package.json) | SUPPORTED (запускается) | UNSUPPORTED (ассеты встроены в exe — файловый HTML-хук не читается игрой; 0.91 не ставит хук и предупреждает) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | SUPPORTED | SUPPORTED (меню отрисовано) |
| Unity Mono | SUPPORTED (0.90) | PARTIALLY (повторная выборка 11/12; 0.90) | PARTIALLY | UNSUPPORTED (нет инспектора) | PARTIALLY | SUPPORTED | NOT TESTED |
| Unity IL2CPP | PARTIALLY | PARTIALLY (3/10 повторно; первый запуск включает Cpp2IL 20–120 с — 0.91 добавляет предупреждение) | PARTIALLY | UNSUPPORTED | UNSUPPORTED | SUPPORTED | NOT TESTED |
| Godot | SUPPORTED (запуск/офлайн-перевод) | UNSUPPORTED (live-hook отсутствует) | PARTIALLY (офлайн patch.pck) | UNSUPPORTED | UNSUPPORTED | PARTIALLY | NOT TESTED |
| Unreal Engine | PARTIALLY (часть игр завершается; диагностика в 0.91 — только честный статус) | UNSUPPORTED (live runtime-hook/инспектора нет; UE4SS-шов экспериментальный) | PARTIALLY (офлайн pak overlay) | UNSUPPORTED | UNSUPPORTED | PARTIALLY | NOT TESTED |
| KiriKiri / Wolf RPG | SUPPORTED (запуск, офлайн-перевод) | UNSUPPORTED (live-hook) | PARTIALLY (офлайн) | UNSUPPORTED | UNSUPPORTED | PARTIALLY (XP3 после B8) | PARTIALLY |
| HTML/веб-папки без EXE | UNSUPPORTED (нет исполняемого файла) | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | — | — |

## Что реально проверено live в 0.91

1. **RGSS1 (XP, mkxp-z)** — `POST /api/launch` 0.18 с; hook hello `0.91`, `verified:true`, `ready:true` после роста `$scene`/`Graphics.frame_count`; одно окно игры 666×551 без диалога ошибки; `cheat/state` 1.0 с ok; инспектор: actors 9, maps 496, variables 200, switches 300; `POST /api/mv/eval` 1.52 с ok; титульный экран с меню отрисован. Автоправка Ruby 1.8-грамматики в `Scripts.rxdata` → `Scripts.ot.rxdata` (13 замен).
   - Исправлено в 0.91: шим `OtWin32Compat` + `OtRubyCompat` (RUBY_VERSION→1.8.1 для XP/VX, `Hangup`, `Object#type/#id`, taint-заглушки, `String#each`).
2. **RGSS2 (VX)** — `server/rgssscripts.js` исправил Ruby 1.8-грамматику в `Data/Scripts.rvdata` → `Data/Scripts.ot.rvdata` (615 замен в 7 скриптах; оригинал не изменён, путь подставлен в `OtGame.ini`, копия внесена в манифест). Live: hook hello `verified:true`, `ready:true`; окно игры 570×487; `cheat/state` 0.49 с ok; инспектор: actors 26, maps 239, variables 100, switches 700; `/api/mv/eval` 1.32 с ok; титульный экран и меню `[RU] New Game` (один префикс).
3. **RGSS3 (VX Ace)** — hook 0.91, verified+ready true (метки пропатченных классов, `rversion 3.1.3`); `cheat/state` 1.49 с ok; инспектор: actors 11, maps 52, variables 100, switches 100; титульный экран полностью отрисован. Закрывает B9: чёрные скриншоты 0.90 были артефактом GDI-захвата окна; window-capture показывает реальное изображение.
4. **MV** — hook ready, визуально меню `[RU] New Game / [RU] Continue / [RU] Menu` (по одному префиксу); `/api/trs/list` — 4 записи, у `New Game` ровно один перевод `[RU] New Game`, цепочек `[RU] [RU]` нет.
5. **MZ** — старый `js/mtool_hook.js` с синхронными XHR отключён в `index.html` установщиком (бэкап оригинала); hook ready, `cheat/state` 0.38 с ok, `/api/mv/eval` 0.31 с ok (ранее — стабильные таймауты 5–8 с).
6. **Tauri / WebView2** — игра запускается и рисует меню, но изменения `www/index.html` игрой не читаются (встроенные ассеты в exe; диагностический ping не сработал). 0.91 распознаёт WebView2/Tauri, не устанавливает бесполезный хук, файлы игры восстановлены в оригинал, launch-ответ содержит предупреждение о неподдерживаемости live-перевода.
7. **B7 миграция обложек** — на копии реальной библиотеки 0.90 (1229 записей, 65 329 301 байт): 598 записей с обложками → 473 файла извлечено, 125 заглушек отсеяно, 0 invalid, library.json 298 127 байт (в ~219 раз меньше), 907 мс; повторный запуск 2 мс, записей 1229 (все сохранены), бэкап `.otbak` создан.
8. **B8** — синтетика+unit: UE `.pak` по футеру, Chromium DataPack v5 по заголовку (2 файла скрыты из `archives`), битый `.pak` скрыт; Shift-JIS `あいう` декодируется без кракозябр, байты не мутируют.

## Осознанные ограничения 0.91

- Реальные Google/OpenAI API не проверялись (только mock; ключей/разрешения в этом прогоне не было).
- Авто-патчер RGSS2 (`server/rgssscripts.js`) покрывает типовые Ruby 1.8-конструкции (вызовы `method (args)`, сеттеры, eval-строки, `self.class.constants`); в других VX-играх возможны экзотические конструкции, требующие новых правил (live проверена одна игра VX).
- Планировщик перевода (`server/sched.js`: лимиты движок 8 / игра 4, приоритет live>autotr>batch) покрыт unit-тестами `sched-091`; реальный стресс с несколькими играми одновременно в 0.91 не проводился.
- Tauri/WebView2-приложения (встроенные веб-ассеты) — live-хук не поддерживается.
- Unity IL2CPP: первый запуск требует Cpp2IL (20–120 с) — теперь есть предупреждение; стабильность 3/10 в повторной выборке 0.90 не перепроверялась в 0.91.
- UE: системный firewall не отключается и не обходится; live-инспектора нет.
- Веб-папки без EXE не запускаются (честный UNSUPPORTED).
- Некоторые RGSS1-игры с экзотическими Ruby 1.8-конструкциями могут требовать дополнительных полифиллов.
