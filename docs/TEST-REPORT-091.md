# OpenTranslator 0.91 — протокол тестирования

Дата подготовки: 2 января 2027. Все тесты — `tests/run-all.js` (113 наборов, Node v24.19.0, Windows 11), плюс live/visual проверки на отдельном стенде вне релизного пакета с mock-переводчиком.

## Уровень 1–2. Unit / API

- 113 наборов в `tests/`; новые в 0.91:
  - `tests/fixes-091.test.js` — отключение legacy MTool-хука в MV/NW (бэкап = оригинал, идемпотентность), двойной перевод MV (VM-стенд хука: `New Game` не уходит повторно при `drawText`, кэш без цепочек), `/api/hook/ready` отдельно от verified (без токена 403, версия не подменяется, ready=true только после роста кадров), хук-готовность RGSS (`$scene`+frame_count), встроенный конфиг NW.
  - `tests/fixes2-091.test.js` — B7 миграция (бэкап, отсев заглушек, сохранение записей/полей, идемпотентность, проекция без base64), B8 (`sniffPakKind`, фильтр `archives`, `decodeArchiveText` Shift-JIS/UTF-8/байты, unsupported на Chromium-пак), B5 Tauri (хук не ставится, `runtime=tauri-webview`, предупреждение в launch), B4 (диагностика Cpp2IL), B1/B2 (наличие полифиллов/`trOutputs`).
  - `tests/autotr-lifecycle-091.test.js` — честный прогресс при ошибке (3/4, 75%, note), лимит/длинные строки (`capped`/`note`), `stop()` прерывает in-flight через AbortSignal, `onGameExit` после grace, продолжение из кэша без сброса `done`, `launchGame onExit` ровно один раз (нормальный выход и ошибка спавна).
  - `tests/rgss2-scripts-091.test.js` — Marshal 4.8 roundtrip байт-в-байт, правка Ruby 1.8-грамматики (`Rect.new (a,b)`, `rand (x)`, `def x= (v)`, eval-строки, `self.class.constants`), строки/комментарии/regex не тронуты, `patchScriptsFile` не меняет оригинал.
  - `tests/sched-091.test.js` — приоритет live>autotr>batch и FIFO, лимиты движок/игра, отмена из очереди (AbortError, fn не вызывается), отмена активной (AbortError сразу, слот освобождается после завершения fn).
- Обновлены под 0.91: `covers` (файловое хранилище + `/api/library/cover/:id` + meta), `finish` (cover-url → coverFile), `engines-fallback` (429 повтор с паузой), `glossary` (trim term, пустой replacement → 400), `async-hooks-090`/`hooks-update-090` (версия хуков 0.91), `security-090` (nonce-кэш fail-closed: `cache_full` вместо вытеснения живого nonce), `version-consistency` (0.91 + новые доки).
- Итог прогона: **113 passed, 0 failed** (`node tests/run-all.js`).

## Уровень 3–4. Интеграция и live (стенд вне релизного пакета, mock-переводчик)

| Сценарий | Результат |
|---|---|
| RGSS1 (XP) | launch 0.18 с; hook 0.91 verified, ready=true; окно игры 666×551 без диалога ошибки; `cheat/state` 1.0 с ok; инспектор actors 9 / maps 496 / variables 200 / switches 300; `POST /api/mv/eval` 1.52 с ok; скрипты исправлены (13 замен, `Scripts.ot.rxdata`) |
| RGSS2 (VX) | `Scripts.ot.rvdata` (615 замен в 7 скриптах) подставлен в `OtGame.ini`; launch ok, hook verified+ready=true, `cheat/state` 0.49 с ok, инспектор actors 26 / maps 239 / variables 100 / switches 700; `POST /api/mv/eval` 1.32 с ok; титульный экран отрисован, меню `[RU] New Game` (один префикс) |
| RGSS3 (VX Ace) | hook 0.91 verified, ready=true (rversion 3.1.3); `cheat/state` 1.49 с ok; инспектор actors 11 / maps 52 / variables 100 / switches 100; титульный экран отрисован (window-capture) |
| MV | hook ready; меню `[RU] New Game/[RU] Continue/[RU] Menu` (один префикс); `/api/trs/list` — 4 записи, цепочек `[RU] [RU]` нет |
| MZ | legacy `mtool_hook.js` отключён (index.html, бэкап); hook ready; `cheat/state` 0.38 с ok; `/api/mv/eval` 0.31 с ok |
| Tauri / WebView2 | игра стартует (меню отрисовано), но правки `www/index.html` игрой не читаются (встроенные ассеты; диагностический ping не дошёл). 0.91 не ставит хук, предупреждает в `/api/launch`, файлы игры восстановлены |
| B7 миграция (копия реальной библиотеки 0.90) | 1229 записей; 598 обложек → 473 файла, 125 заглушек, 0 invalid; 65 329 301 → 298 127 байт; 907 мс; повтор 2 мс, 0 обложек к миграции, записи сохранены; бэкап `.otbak` |

## Уровень 5. Визуальные проверки

Скриншоты live-прогона (window-capture) сохранены в отдельном отчёте вне релизного пакета: титульные экраны RGSS1/RGSS2/RGSS3, меню MV с одним префиксом `[RU]`, меню Tauri-приложения.
Вывод B9: окно RGSS3 рисует полноценное изображение; чёрные кадры 0.90 были артефактом GDI/PrintWindow-захвата.

## Уровень 6. Стресс-тесты

`NOT TESTED` в 0.91: длительный прогон 20 000+ строк с реальным провайдером, несколько игр одновременно, многочасовая работа, перезапуск сервера под нагрузкой не выполнялись. Покрыты только unit/mock-сценарии автоперевода (включая лимит/обрезку, отмену, 429), планировщик (`sched-091`) и миграция библиотеки на реальном файле.

## Уровень 7. Регрессия

- Все 113 наборов проходят; 5 новых наборов 0.91 и обновлённые тесты 0.90 зелёные.
- Проверены соседние функции: запуск игр (RGSS1/2/3, MV/MZ, Tauri), инспектор RGSS/MV, кэш TRS, глоссарий, обложки/библиотека, ФМ-архивы, автоперевод.

## Что не проверено / ограничения

- Реальные Google/OpenAI API (ключи/разрешение не предоставлялись) — только mock. Соответственно «реальный перевод» не подтверждён.
- Авто-патчер RGSS2 покрывает типовые Ruby 1.8-конструкции; экзотические конструкции в других VX-играх могут потребовать новых правил (проверена одна игра VX).
- Unity IL2CPP/стресс/UE — см. `docs/COMPATIBILITY-091.md`.
