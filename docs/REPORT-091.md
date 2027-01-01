# OpenTranslator 0.91 — отчёт о выпуске

Дата подготовки: 2 января 2027. База: 0.90 (`fbda236`). Ветка 0.91 — релизный коммит; публикация: тег `v0.91`, релиз GitHub `https://github.com/bitow/OpenTranslator/releases/tag/v0.91`.

## 1. Найденные дефекты (база 0.90 + аудит 0.91)

- **B1** RGSS1/RGSS2: падение `Failed loading RGSS104E.dll` (Win32API-вызовы `RGSSGetRTPPath`/`RGSSGetPathWithRTP`), ложный `hook verified`, пустой инспектор, таймауты `cheat/state`; после исправления DLL — несовместимость Ruby 1.8-скриптов под Ruby 3.1 (`RUBY_VERSION == '1.8.1'`, `Object#type` в одном из XP-скриптов, `Hangup`); у RGSS2 (VX) — SyntaxError Ruby 3.1 на грамматике Ruby 1.8 (`Rect.new (0, 0, 0, 0)`, `rand (x)`, `def foo= (x)`, eval-строки, `self.class.constants`).
- **B2** Двойной перевод MV/MZ и RGSS: `[RU] [RU] New Game` из-за повторной отправки уже переведённой строки в хук/переводчик.
- **B3** MZ live-state: таймауты 5–8 с из-за оставшегося `js/mtool_hook.js` с синхронными XHR в главном потоке.
- **B4** Unity IL2CPP: нестабильность хука; аудит показал, что определяющий фактор — первая генерация Cpp2IL/Il2CppAssemblies (20–120 с), тестовые таймауты 40 с её обрезали; также обнаружены устаревшие DLL-загрузчики и необработанные 32-битные/упакованные сборки (не исправлялось в 0.91).
- **B5** NW.js/Tauri: игры без `package.json`, WebView2/Tauri-обёртки, веб-папки без EXE.
- **B6** Автоперевод: продолжение после закрытия игры, лимит 20 000 в четырёх местах без индикации, `done` включал ошибки, `stop()` не прерывал запросы, 429 не повторялся с паузой; не было ограничения параллельных запросов к движку/игре и приоритетов live/autotr/batch.
- **B7** `library.json` ≈65 МБ из-за base64-обложек; UI грузил все обложки; авто-заглушки.
- **B8** ФМ: Chromium `.pak` (locales) попадали в список архивов и давали 409; XP3 `.tjs` в Shift-JIS читались как UTF-8-мусор.
- **B9** RGSS3: чёрные скриншоты — артефакт GDI-захвата окна, не рендеринга.
- **B10** Unreal Engine: часть игр завершается; PickerHost/брандмауэр — системный диалог; live-hook/инспектор отсутствуют.
- **B11** Дополнительное: `tasklist` CP866 — в QA-скриптах (в коде продукта `tasklist` не используется); поле `replacement` глоссария не было документировано; пустой `replacement` и пробелы в `term` не валидировались; фоновые таймеры Chromium — флаги `--disable-background-timer-throttling` уже в launch.
- Аудит также выявил: `ready` не отделялся от `verified`; при ошибке скрипта/модалке мог приходить `ready:true`.

## 2. Исправлено в 0.91

| Дефект | Причина | Файлы | Исправление | Тесты |
|---|---|---|---|---|
| B1 RGSS1 | Win32API на несуществующих RGSS-DLL; Ruby 3.1 vs 1.8-скрипты | `hooks/rgss/ot_hook.rb` | `OtWin32Compat`, `OtRubyCompat` (RUBY_VERSION, Hangup, type/id, taint, String#each) | `fixes2-091`, live RGSS1 |
| B1 RGSS2 | грамматика Ruby 1.8 в `Data/Scripts.rvdata` не парсится Ruby 3.1 mkxp-z | `server/rgssscripts.js` (новый), `server/launch.js` | чтение/запись Marshal 4.8, правка `method (args)`, `def x= (v)`, eval-строк и `self.class.constants`; копия `Data/Scripts.ot.<ext>` подставляется в `OtGame.ini` и вносится в манифест (оригинал не изменяется) | `rgss2-scripts-091`, live RGSS2 (ready/state/инспектор/eval + титул) |
| B1 готовность | ready отправлялся по факту патча классов | `hooks/rgss/ot_hook.rb`, `hooks/mv/ot_hook.js`, `server/security.js`, `server/index.js` | `/api/hook/ready` только после реального роста кадров (`$scene`+frame_count / Graphics.frameCount); ready отдельно от verified | `fixes-091`, `fixes2-091`, live RGSS1/RGSS2/RGSS3 |
| B2 MV/MZ/RGSS | перевод уходил в `Bitmap.drawText`/хук повторно | `hooks/mv/ot_hook.js`, `hooks/rgss/ot_hook.rb`, `server/index.js` | реестр выданных переводов `trOutputs`/`TR_OUTPUTS`, на сервере обратный индекс `dst→src` в буфере TRS (pass-through без повторного запроса к движку) | `fixes-091`, live MV (скриншот + кэш), live RGSS2 (одна строка `[RU] New Game`) |
| B3 MZ live-state | синхронные XHR старого MTool-хука | `server/launch.js` | автоотключение legacy `mtool_hook.js` в `index.html` (с бэкапом), идемпотентно | `fixes-091`, live MZ (eval 0.31 с, state 0.38 с) |
| B4 IL2CPP | первый запуск Cpp2IL 20–120 с | `server/index.js` | предупреждение в `/api/launch` о долгой первой инициализации | `fixes2-091` |
| B5 NW/Tauri | нет Node/конфига; Tauri игнорирует файлы | `hooks/nw/ot_hook.js`, `server/launch.js`, `server/engine.js`, `server/index.js` | встроенный `window.__OT_HOOK_CONFIG__` для работы без Node; детект Tauri/WebView2 → хук не ставится, предупреждение, `runtime=tauri-webview` | `fixes-091`, `fixes2-091`, live Tauri/WebView2 (диагностика) |
| B6 автоперевод | нет onExit; stop не абортит; done=попытки; лимит молча | `server/launch.js`, `server/index.js`, `server/autotr.js`, `server/engines.js`, `server/sched.js` (новый) | `onExit`→`autotr.onGameExit` (grace 5 с), AbortController/AbortSignal, done/processed/errors, capped/note, настраиваемый лимит (20000 по умолчанию, до 200000), 429/Retry-After; планировщик: лимиты движок 8 / игра 4, приоритет live(0)>autotr(1)>batch(2), пакетный путь google (25 строк/запрос) | `autotr-lifecycle-091`, `sched-091`, `engines-fallback`, `autotr-087` |
| B7 обложки | base64 в library.json | `server/coverstore.js`, `server/library.js`, `server/index.js`, `public/app.js`, `tests/covers.test.js`, `tests/finish.test.js` | файлы `data/covers/<id>.<ext>`, миграция с бэкапом/заглушками/откатом, проекция `coverUrl`, `/api/library/cover/:id` (ETag/304/meta), ленивые `<img loading="lazy">` | `fixes2-091`, `covers`, live-миграция копии библиотеки 65 МБ → 298 КБ |
| B8 ФМ/архивы | `.pak` без проверки сигнатур; только utf8 | `server/ue.js`, `server/fm.js`, `server/index.js`, `tests/...` | `sniffPakKind` (UE-футер/Chromium-заголовок/unknown), фильтр `archives` + `skipped`, `_openArchive` unsupported; `decodeArchiveText` (UTF-8/Shift-JIS/EUC-JP/GB18030/`?encoding=`), raw-байты base64 | `fixes2-091`, live-проверка на реальных архивах (0.90), unit |
| B9 RGSS3 визуал | GDI-захват не берёт окно | — (код не менялся) | подтверждено window-capture: титульный экран RGSS3 полностью рисуется | visual live |
| B10 UE | системный firewall/падения игр | — | не менялось (системная безопасность не обходится); честный статус UNSUPPORTED для live-инспектора | 0.90 отчёт |
| B11 глоссарий | нет валидации/документации | `server/index.js`, `docs/ARCHITECTURE.md`, `tests/glossary.test.js` | trim term, пустой replacement → 400, документация API | `glossary` |
| Версии | 0.90 в хуках/доках | `package.json`, `server/launch.js`, хуки, README, CHANGELOG, `tests/version-consistency.test.js` | 0.91 везде; Unity DLL остаются версии 0.90 (не пересобирались) | `version-consistency` |

## 3. Остающиеся проблемы / непроверенное

- Реальные переводческие провайдеры (Google/OpenAI) в 0.91 не тестировались — только mock.
- RGSS2: авто-патчер `server/rgssscripts.js` покрывает типовые Ruby 1.8-конструкции (вызовы `method (args)`, сеттеры, eval-строки, `self.class.constants`); экзотические Ruby 1.8-конструкции в отдельных играх могут потребовать дополнительных правил/полифиллов — проверена одна игра VX.
- Tauri/WebView2 (без Node) — live-хук UNSUPPORTED (файлы не читаются игрой); запуск игры работает.
- Unity IL2CPP: стабильность хука в 0.91 не перепроверялась на выборке (только предупреждение о Cpp2IL); устаревшие загрузчики/32-бит/упаковка не исправлены.
- Unreal Engine: причины завершения части игр не устранены; live-hook/инспектор UNSUPPORTED; системный firewall не трогается.
- Веб-папки без EXE не запускаются.
- Планировщик перевода покрыт unit-тестами; реальный стресс с несколькими играми одновременно не проводился.
- Настоящий стресс-тест (20 000+ строк с реальным провайдером, несколько игр одновременно, длительная работа) в 0.91 не проводился — `NOT TESTED`; покрыт только unit/mock-путь автоперевода и миграция библиотеки.
- RGSS1/RGSS3-визуальный перевод диалога (подстановка перевода в окно сообщения) не снимался — проверены API/инспектор/титул; для RGSS2 меню переведено, диалог не снимался.

## 4. Изменённые файлы

Сервер: `server/index.js`, `server/launch.js`, `server/library.js`, `server/coverstore.js` (новый), `server/autotr.js`, `server/engines.js`, `server/fm.js`, `server/ue.js`, `server/engine.js`, `server/security.js`, `server/sched.js` (новый), `server/rgssscripts.js` (новый).
Хуки: `hooks/mv/ot_hook.js`, `hooks/nw/ot_hook.js`, `hooks/rgss/ot_hook.rb`, `hooks/renpy/ot_hook.rpy`.
UI/доки: `public/app.js`, `README.md`, `README.ru.md`, `CHANGELOG.md`, `CHANGELOG.ru.md`, `docs/ARCHITECTURE.md`, `docs/COMPATIBILITY-091.md`, `docs/REPORT-091.md`, `docs/TEST-REPORT-091.md`, `docs/SECURITY-REPORT-091.md`.
Тесты: новые `tests/fixes-091.test.js`, `tests/fixes2-091.test.js`, `tests/autotr-lifecycle-091.test.js`, `tests/sched-091.test.js`, `tests/rgss2-scripts-091.test.js`; обновлены `tests/covers.test.js`, `tests/finish.test.js`, `tests/engines-fallback.test.js`, `tests/glossary.test.js`, `tests/async-hooks-090.test.js`, `tests/hooks-update-090.test.js`, `tests/security-090.test.js`, `tests/version-consistency.test.js`.

## 5. Тесты и доказательства

См. `docs/TEST-REPORT-091.md` и `docs/COMPATIBILITY-091.md`. Артефакты live-прогона (скриншоты, лог сервера) хранятся отдельно от релизного пакета.

## 6. Установка / откат

Установка: Node.js ≥ 18, распаковать архив/каталог 0.91, запустить `node server/index.js` (или `start.bat`/ярлык), UI на `http://127.0.0.1:<порт>`. Данные — в `data/` (при первом запуске создаётся `data/covers/`, миграция старой `library.json` делает `library.json.otbak`). Хуки ставятся при добавлении/запуске игры (`ot_hook_manifest.json`, бэкапы `.otbak`). Для RGSS1/RGSS2 при запуске создаётся боковая копия `Data/Scripts.ot.<ext>` с исправленной грамматикой Ruby 1.8 (оригинальный `Scripts.<ext>` не изменяется; копия удаляется вместе с хуком через манифест).

Откат с 0.91 на 0.90: остановить сервер, восстановить каталог 0.91 из резервной копии/архива; библиотека: вернуть `data/library.json` из `data/library.json.otbak` (обложки снова будут base64; файлы `data/covers/` можно удалить); хуки в играх переустанавливаются запуском 0.90 (или `RemoveOpenTranslator.bat` + восстановление `*.otbak`). Изменённые хуки 0.90→0.91 совместимы по протоколу токена/реплея; откат сервера без отката хуков не ломает перевод, но хуки 0.91 будут слать версию 0.91 (сервер 0.90 принимает по токену).

## 7. Git и релизный пакет

Релиз подготовлен из ветки `main`; тег `v0.91`, релиз GitHub: `https://github.com/bitow/OpenTranslator/releases/tag/v0.91` (архив `OpenTranslator-0.91.zip` и `OpenTranslator-0.91.zip.sha256`).
Локальный релизный пакет собран вне репозитория: `OpenTranslator-0.91.zip` (≈44,9 МБ) и `OpenTranslator-0.91.zip.sha256`; `node tools/check-release.js OpenTranslator-0.91.zip --ver=0.91` → «ИТОГ: пакет полный» (обязательные компоненты на месте; запрещённых файлов, пользовательских данных и данных игр в пакете нет).
