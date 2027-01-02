# ============================================================
# OpenTranslator — боевой хук для Ren'Py.
#
# Установка: положить в <игра>/game/ot_hook.rpy (сервер делает это
# сам при запуске renpy-игры — см. server/launch.js installRenpyHook).
#
# Механизм: все диалоги Ren'Py идут через renpy.exports.say(who, what).
# Хук подменяет атрибут модуля — ast.py вызывает его по имени в момент
# выполнения, поэтому патч перехватывает каждую реплику, включая
# narrator и кастомные statement_name.
#
# Меню/выборы: пункты и заголовки меню идут через renpy.exports.display_menu
# (скриптовый `menu:` -> exports.menu() -> store.menu -> display_menu;
# ещё есть NVL-меню, screen 'choice' и layout.choice — все в итоге зовут
# display_menu). Хук подменяет exports.display_menu И store.menu (это
# ссылка на исходную функцию, взятая при импорте defaultstore), переводя
# строковые label синхронно, value не трогает. Плюс prompt у renpy.input.
#
# Доказательство жизни: при инициализации хук переводит служебную строку
# через мост и пишет <игра>/ot_hook_ok.json — файл появляется сам,
# когда хук действительно работает внутри процесса игры.
# ============================================================

init -999 python:
    # Ранний маркер: доказывает, что файл хука вообще загружен Ren'Py.
    # io.open (а не open) — поддержка Ren'Py-сборок на Python 2.7
    # (open с encoding= есть только в Py3).
    try:
        import io as _io, os as _os, sys as _sys, time as _time
        import renpy.config as _rc
        _dir = _rc.gamedir or _os.path.dirname(_sys.executable)
        with _io.open(_os.path.join(_dir, "ot_hook_init.txt"), "w", encoding="utf-8") as _f:
            _f.write("hook loaded t=%s exe=%s\n" % (_time.time(), _sys.executable))
    except Exception:
        pass

init -100 python:
    import os
    import sys
    import threading
    import time
    import io
    import random as _ot_random
    # ВАЖНО: init python в Ren'Py исполняется в неймспейсе, где
    # имена могут перекрываться переменными игры (store) — в этой игре
    # `dict`/`list` внутри хука резолвятся НЕ во встроенные типы, и
    # isinstance(doc, dict) давал False у нормального dict из json.loads.
    # Решение: явные ссылки на builtins и на объект модуля json.
    try:
        import builtins as _B
    except ImportError:
        import __builtin__ as _B
    import json as _json_mod
    # urllib-совместимость: эта игра — Ren'Py на Python 2.7 (lib/python2.7/,
    # urllib2.pyo): там нет urllib.request, только urllib2. Для остальных
    # сборок (Python 3) импорт идёт первым путём. Request/urlopen одинаковы.
    try:
        from urllib.request import Request, urlopen
    except ImportError:
        from urllib2 import Request
        from urllib2 import urlopen as _py2_urlopen
        def urlopen(req, timeout=None):
            # В Py2 таймаут задаётся через socket.setdefaulttimeout.
            if timeout is not None:
                import socket
                _old = socket.getdefaulttimeout()
                socket.setdefaulttimeout(timeout)
                try:
                    return _py2_urlopen(req)
                finally:
                    socket.setdefaulttimeout(_old)
            return _py2_urlopen(req)
    # quote для query-параметров: py3 — urllib.parse.quote, py2 — urllib.quote.
    try:
        from urllib.parse import quote as _ot_quote
    except ImportError:
        from urllib import quote as _ot_quote

    OT_BRIDGE = os.environ.get("OT_BRIDGE", "http://127.0.0.1:37883")
    # exe игры приходит из окружения (launch.js / StartWithTool.bat его ставят);
    # sys.executable внутри Ren'Py — это интерпретатор, не exe игры.
    OT_GAME_EXE = os.environ.get("OT_GAME_EXE") or sys.executable
    # 0.87/T-05: токен моста (env OT_HOOK_TOKEN от launch) — заголовок X-OT-Hook.
    OT_HOOK_TOKEN = os.environ.get("OT_HOOK_TOKEN") or ""

    # 0.87-фикс (аудит): прямой запуск без env — параметры из ot_hook_config.json
    # (пишет installRenpyHook): bridge (нестандартный порт) и hookToken (иначе
    # после верификации хука сервер отвечал прямому запуску 403).
    def _ot_read_cfg():
        _c = None
        _cands = []
        try:
            _gd0 = getattr(renpy.config, "gamedir", "") or ""
            if _gd0:
                _cands.append(os.path.join(_gd0, "ot_hook_config.json"))
        except Exception:
            pass
        try:
            _cands.append(os.path.join(os.path.dirname(OT_GAME_EXE), "game", "ot_hook_config.json"))
        except Exception:
            pass
        for _cp in _cands:
            try:
                with io.open(_cp, "r", encoding="utf-8") as _fc:
                    _c = _json_mod.load(_fc)
                if _c:
                    break
            except Exception:
                _c = None
        return _c

    def ot_hook_headers(base=None):
        """Заголовки к мосту: X-OT-Hook (токен), X-OT-Ts (epoch мс), X-OT-Nonce (0.90)."""
        h = _B.dict(base or {})
        if OT_HOOK_TOKEN:
            h["X-OT-Hook"] = OT_HOOK_TOKEN
        try:
            h["X-OT-Ts"] = str(int(time.time() * 1000))
        except Exception:
            h["X-OT-Ts"] = "0"
        try:
            h["X-OT-Nonce"] = "%032x" % _ot_random.getrandbits(128)
        except Exception:
            h["X-OT-Nonce"] = "0123456789abcdef0123456789abcdef"
        return h
    # Прямой запуск (ярлык, без лаунчера): env не задан, а sys.executable —
    # это интерпретатор. Берём exe игры из каталога запуска (basedir).
    if not os.environ.get("OT_GAME_EXE"):
        try:
            _ot_bd = getattr(renpy.config, "basedir", "") or ""
            _ot_exes = []
            if _ot_bd and os.path.isdir(_ot_bd):
                for _ot_f in os.listdir(_ot_bd):
                    if _ot_f.lower().endswith(".exe"):
                        _ot_exes.append(os.path.join(_ot_bd, _ot_f))
            if _ot_exes:
                OT_GAME_EXE = max(_ot_exes, key=os.path.getsize)
        except Exception:
            pass

    # ==== Автозапуск моста (прямой запуск игры, без программы) ====
    # Если мост не отвечает — поднимаем сервер OpenTranslator: ot_hook_config.json
    # (game/, пишет installRenpyHook) содержит otDir и nodeExe. Ждём до 6 с
    # (0.87: было 20 с). Через программу (OT_BRIDGE задан) не трогаем.
    def _ot_bridge_ping():
        try:
            _req = Request(OT_BRIDGE + "/api/hook/ping", headers=ot_hook_headers())
            _resp = urlopen(_req, timeout=1)
            try:
                _resp.read()
            finally:
                try:
                    _resp.close()
                except Exception:
                    pass
            return True
        except Exception:
            return False

    def _ot_ensure_bridge():
        if _ot_bridge_ping():
            return True
        cfg = None
        cands = []
        try:
            _gd0 = getattr(renpy.config, "gamedir", "") or ""
            if _gd0:
                cands.append(os.path.join(_gd0, "ot_hook_config.json"))
        except Exception:
            pass
        try:
            cands.append(os.path.join(os.path.dirname(OT_GAME_EXE), "game", "ot_hook_config.json"))
        except Exception:
            pass
        for _cp in cands:
            try:
                with io.open(_cp, "r", encoding="utf-8") as _fc:
                    cfg = _json_mod.load(_fc)
                if cfg:
                    break
            except Exception:
                cfg = None
        if not cfg or not cfg.get("otDir"):
            return False
        node = cfg.get("nodeExe") or "node"
        idx = os.path.join(cfg["otDir"], "server", "index.js")
        if not os.path.isfile(idx):
            return False
        port = "37883"
        try:
            port = OT_BRIDGE.rsplit(":", 1)[1].split("/")[0] or port
        except Exception:
            pass
        try:
            import subprocess as _sp
            _dn = open(os.devnull, "wb")
            _kw = {"cwd": cfg["otDir"], "stdout": _dn, "stderr": _dn, "stdin": _dn}
            if os.name == "nt":
                _kw["creationflags"] = 0x08000000   # CREATE_NO_WINDOW
            _sp.Popen([node, idx, "--port=" + port, "--no-browser"], **_kw)
        except Exception:
            return False
        _t0 = time.time()
        while time.time() - _t0 < 6:
            if _ot_bridge_ping():
                return True
            time.sleep(0.4)
        return False

    # 0.87-фикс (аудит): прямой запуск — адрес моста и токен из ot_hook_config.json
    # (OT_GAME_EXE к этому месту уже определён, включая basedir-фолбэк).
    if not os.environ.get("OT_BRIDGE"):
        try:
            _ot_cfg0 = _ot_read_cfg()
            if _ot_cfg0:
                _ot_b0 = str(_ot_cfg0.get("bridge") or "")
                if _ot_b0.startswith("http://127.0.0.1:") and _ot_b0[17:].isdigit():
                    OT_BRIDGE = _ot_b0
                if not OT_HOOK_TOKEN and _ot_cfg0.get("hookToken"):
                    OT_HOOK_TOKEN = str(_ot_cfg0.get("hookToken"))
        except Exception:
            pass

    try:
        if not os.environ.get("OT_BRIDGE"):
            _ot_ensure_bridge()
    except Exception:
        pass
    _ot_cache = {}                        # текст -> перевод (в памяти процесса)
    # 0.87: кэп кэша хука (P-05) — FIFO-вытеснение старых ключей (≤ 5000).
    _ot_cache_order = []
    _OT_CACHE_MAX = 5000
    # 0.92: фильтр строк для config.replace_text (общий перевод экранов).
    import re as _ot_re_mod
    _ot_re_letters = _ot_re_mod.compile(u"[A-Za-z\u00C0-\u024F\u0370-\u03FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]")
    _ot_re_cyr = _ot_re_mod.compile(u"[\u0400-\u04FF]")

    def _ot_cache_set(key, val):
        if key not in _ot_cache:
            _ot_cache_order.append(key)
            while len(_ot_cache_order) > _OT_CACHE_MAX:
                _old = _ot_cache_order.pop(0)
                _ot_cache.pop(_old, None)
        _ot_cache[key] = val

    # 0.87: cooldown неудачных строк (P-01) — чтобы та же строка не блокировала
    # interaction повторно каждую реплику после тайм-аута (3-5 с).
    _ot_fail_until = {}
    _OT_FAIL_COOLDOWN = 4.0
    _ot_last_text = [""]                  # оригинал последней реплики (маппер)
    _ot_last_dst = [""]                   # её перевод (copy-line / оверлей)
    #  — оверлей-«плашка»: env-флаг OT_OVERLAY=1 ставит сервер
    # при запуске игры. Хук шлёт последнюю переведённую строку на
    # /api/overlay/push; окно public/overlay.html опрашивает /api/overlay/last.
    # 0.87: отправка идёт через фоновый daemon-воркер (ниже), не блокируя
    # interaction; стратегия — hooks/overlay/README.md.
    _ot_overlay_on = os.environ.get("OT_OVERLAY", "") == "1"
    # 0.87 (P-02): фоновый daemon-воркер + ячейка «последняя строка».
    # ot_overlay_push больше не блокирует interaction синхронным urlopen;
    # если поток не поднялся — fallback на синхронную отправку как раньше.
    _ot_overlay_last = [None]             # последняя строка, ждущая отправки
    _ot_overlay_thread = [None]           # фоновый воркер (один)
    _ot_overlay_lock = threading.Lock()

    def _ot_overlay_send_sync(text):
        """Синхронная отправка строки в оверлей (никогда не бросает)."""
        try:
            # Request/urlopen — из импорта выше (Py2.7:
            # urllib2-фолбэк), urllib.request на Python 2.7 не существует.
            req = Request(
                OT_BRIDGE + "/api/overlay/push",
                data=_json_mod.dumps({"text": text, "gameExe": OT_GAME_EXE}).encode("utf-8"),
                headers=ot_hook_headers({"Content-Type": "application/json"}),
            )
            urlopen(req, timeout=2).read()
        except Exception:
            pass  # оверлей не критичен для диалога

    def _ot_overlay_worker():
        """Фоновый воркер: забирает последнюю строку и шлёт её в мост."""
        while True:
            text = None
            try:
                _ot_overlay_lock.acquire()
                try:
                    text = _ot_overlay_last[0]
                    _ot_overlay_last[0] = None
                finally:
                    _ot_overlay_lock.release()
            except Exception:
                text = None
            if not text:
                try:
                    time.sleep(0.05)
                except Exception:
                    pass
                continue
            _ot_overlay_send_sync(text)

    def _ot_overlay_start():
        """Поднять воркер один раз. Возвращает поток или None (fallback)."""
        try:
            th = _ot_overlay_thread[0]
            if th is not None:
                alive = th.is_alive() if hasattr(th, "is_alive") else th.isAlive()
                if alive:
                    return th
        except Exception:
            pass
        try:
            th = threading.Thread(target=_ot_overlay_worker)
            th.daemon = True
            th.start()
            _ot_overlay_thread[0] = th
            return th
        except Exception:
            return None

    def ot_overlay_push(text):
        """Последняя строка в оверлей-«плашку». Никогда не бросает."""
        if not _ot_overlay_on or not text:
            return
        th = _ot_overlay_start()
        if th is None:
            # fallback: поток не поднялся — синхронная отправка как раньше
            _ot_overlay_send_sync(text)
            return
        try:
            _ot_overlay_lock.acquire()
            try:
                _ot_overlay_last[0] = text
            finally:
                _ot_overlay_lock.release()
        except Exception:
            _ot_overlay_send_sync(text)
    #  — читы: env OT_CHEAT_FILE (ставит launch.js) — путь к
    # data/cheats/<sha1(exe)>.json. Хук применяет команды при boot,
    # перепроверяет файл раз в 2 с в фоновом потоке и повторно применяет
    # на первом диалоге после старта игры (иначе `default`-выражения
    # игры затрут чит при новой игре).
    OT_CHEAT_FILE = os.environ.get("OT_CHEAT_FILE") or ""
    _ot_cheat_last = [None]             # сырой контент последнего применения
    _ot_cheat_first = [True]            # флаг «первый диалог сессии»
    # Отчёт о применении читов — уходит в hello-маркер (сеть надёжнее
    # записи из процесса игры: AV/launcher может блокировать файл-маркеры,
    # поэтому доказательство жизни хука пишет СЕРВЕР, см. /api/hook/hello).
    # envFile/diag — диагностика: видно ли env и на чём застрял apply.
    _ot_cheat_report = {"applied": 0, "preset": "", "error": "",
                           "envFile": OT_CHEAT_FILE, "diag": []}

    # DIAGNOSTICS: фиксируем получение env-переменных — иначе
    # «тихий» провал чит-блока невидим. Пишем И в файл (для отладки на
    # диске), И в отчёт для hello-маркера (запись из процесса игры может
    # блокироваться — файл не появляется, а отчёт уезжает по сети).
    def _ot_cheat_diag(msg):
        _ot_cheat_report["diag"].append(msg)
        if len(_ot_cheat_report["diag"]) > 20:
            del _ot_cheat_report["diag"][0]
        try:
            with io.open(os.path.join(os.path.dirname(OT_GAME_EXE), "ot_hook_boot.txt"), "a", encoding="utf-8") as _f:
                _f.write("cheat-diag: " + msg + "\n")
        except Exception:
            pass
    _ot_cheat_diag("init -100 start: OT_CHEAT_FILE=%r bridge=%s exe=%s" % (OT_CHEAT_FILE, OT_BRIDGE, OT_GAME_EXE))

    def ot_gamedir():
        """Корень игры: маркеры пишем сюда, а не в lib/py3-*/."""
        try:
            import renpy.config as _cfg
            if _cfg.gamedir:
                return _cfg.gamedir
        except Exception:
            pass
        return os.path.dirname(OT_GAME_EXE)

    # --- : исполнитель читов --------------------------------
    def ot_apply_cheats(force=False):
        """Прочитать файл читов и выполнить команды в контексте store.
        Команды — python-строки («store.money = 999999»,
        «renpy.config.developer = True»). force=True — применить
        повторно, даже если файл не менялся (первый диалог после
        старта игры: `default`-выражения могли затереть значения).
        Возвращает число применённых команд (0 — нечего применять)."""
        if not OT_CHEAT_FILE:
            _ot_cheat_diag("apply: OT_CHEAT_FILE пуст — пропуск")
            return 0
        try:
            with io.open(OT_CHEAT_FILE, encoding="utf-8") as f:
                raw = f.read()
        except Exception as e:
            _ot_cheat_diag("apply: не прочитал %r: %s" % (OT_CHEAT_FILE, e))
            return 0                       # файла нет/он битый — ждём
        if not force and raw == _ot_cheat_last[0]:
            _ot_cheat_diag("apply: контент не менялся — пропуск")
            return 0                       # содержимое не менялось
        try:
            doc = _json_mod.loads(raw)
        except Exception as e:
            _ot_cheat_diag("apply: JSON не распарсился: %s raw[:80]=%r" % (e, raw[:80]))
            return 0
        if not isinstance(doc, _B.dict):
            doc = {}                       # валидный JSON, но не объект (список/число) — не падаем на .get
        cmds = (doc or {}).get("commands") or []
        if not isinstance(cmds, _B.list) or not cmds:
            _ot_cheat_diag("apply:commands пусты: doc=%s keys=%s cmds=%r raw[:60]=%r" % (
                type(doc).__name__,
                sorted(doc.keys()) if isinstance(doc, _B.dict) else '-',
                str(cmds)[:80], raw[:60]))
            return 0
        import renpy
        ns = {"store": renpy.store, "renpy": renpy}
        ok = 0
        for cmd in cmds:
            try:
                exec(cmd, ns)
                ok += 1
            except Exception:
                pass                       # команда не прошла — следующая
        _ot_cheat_last[0] = raw
        _ot_cheat_report["applied"] = ok
        _ot_cheat_report["preset"] = (doc or {}).get("preset", "")
        try:
            with io.open(os.path.join(ot_gamedir(), "ot_hook_boot.txt"), "a", encoding="utf-8") as f:
                f.write("cheat: applied %d/%d commands (preset: %s)\n" % (ok, len(cmds), (doc or {}).get("preset", "")))
        except Exception:
            pass
        return ok

    def ot_cheat_thread():
        """Фоновый поток: перепроверка файла читов раз в 2 секунды."""
        while True:
            try:
                ot_apply_cheats()
            except Exception:
                pass
            time.sleep(2)

    # ============================================================
    #  (6d) — live-редактор переменных Ren'Py.
    # Фоновый поток раз в 1.5 с забирает команды с моста
    # (GET /api/renpy/commands?gameExe=...), исполняет их в store
    # (get/set/inc/dec) и шлёт результат назад
    # (POST /api/renpy/commands/result {id, ok, value}). Раз в ~3 с
    # отправляет снимок простых переменных store
    # (POST /api/renpy/vars/snapshot). Всё в try/except и
    # Py2.7-совместимо (io.open/urllib2/json через простые строки).
    # ============================================================
    try:
        _ot_str_types = (_B.str, _B.unicode)
        _ot_int_types = (_B.int, _B.long)
    except AttributeError:
        # Python 3: unicode/long уже нет — только str/int.
        _ot_str_types = (_B.str,)
        _ot_int_types = (_B.int,)

    def ot_bridge_call(method, path, payload=None, timeout=3):
        """HTTP-вызов моста (JSON). Возвращает dict или None. Не бросает."""
        try:
            url = OT_BRIDGE + path
            data = None
            headers = ot_hook_headers()  # 0.87/T-05: X-OT-Hook
            if payload is not None:
                data = _json_mod.dumps(payload).encode("utf-8")
                headers["Content-Type"] = "application/json"
            req = Request(url, data=data, headers=headers)
            # ВАЖНО: без `with` — на Py2.7 urlopen-объект не контекст-менеджер.
            resp = urlopen(req, timeout=timeout)
            try:
                raw = resp.read()
            finally:
                try:
                    resp.close()
                except Exception:
                    pass
            if not raw:
                return {}
            try:
                return _json_mod.loads(raw.decode("utf-8"))
            except Exception:
                return None
        except Exception:
            return None

    def ot_q(s):
        """URL-кодирование query-значения (пути с пробелами/бэкслешами)."""
        try:
            if hasattr(_B, "unicode") and isinstance(s, _B.unicode):
                s = s.encode("utf-8")     # Py2: unicode -> utf-8 bytes
            return _ot_quote(s, "")
        except Exception:
            return ""

    def ot_vars_valid_name(name):
        """Идентификатор Python [A-Za-z_][A-Za-z0-9_]*, не __dunder."""
        try:
            if not isinstance(name, _ot_str_types):
                return False
            if not name or len(name) > 64:
                return False
            if name[:2] == "__":
                return False
            for i in range(len(name)):
                ch = name[i]
                if ch == "_":
                    continue
                if ("a" <= ch <= "z") or ("A" <= ch <= "Z"):
                    continue
                if i > 0 and "0" <= ch <= "9":
                    continue
                return False
            return True
        except Exception:
            return False

    def ot_vars_simple(v):
        """Только простые типы для снимка (bool/int/float/str)."""
        t = type(v).__name__
        return t in ("bool", "int", "long", "float", "str", "unicode")

    def ot_store_get(store, name):
        try:
            return getattr(store, name)
        except Exception:
            return store.__dict__[name]

    def ot_store_set(store, name, value):
        # Штатный setattr (StoreModule сам ведёт запись), фолбэк — __dict__.
        try:
            setattr(store, name, value)
        except Exception:
            store.__dict__[name] = value

    def ot_vars_exec(cmd):
        """Выполнить одну команду live-редактора. Возвращает {id, ok, ...}."""
        cid = cmd.get("id") if isinstance(cmd, _B.dict) else None
        res = {"id": cid, "ok": False}
        try:
            op = str(cmd.get("op") or "set")
            name = cmd.get("name")
            if not ot_vars_valid_name(name):
                res["error"] = "недопустимое имя переменной: %r" % (name,)
                return res
            import renpy
            store = renpy.store
            if op == "get":
                val = ot_store_get(store, name)
                res["ok"] = True
                res["value"] = repr(val)[:500]
                return res
            if op == "set":
                raw = cmd.get("value")
                if isinstance(raw, _ot_str_types):
                    # eval в контексте store: «9999», «'текст'», «True»,
                    # «store.money + 5» — как в читах 
                    ns = {"store": store, "renpy": renpy, "__builtins__": _B}
                    val = eval(raw, ns)
                else:
                    val = raw
                ot_store_set(store, name, val)
            elif op in ("inc", "dec"):
                delta = cmd.get("delta", 1)
                if not isinstance(delta, _ot_int_types + (float,)):
                    try:
                        delta = float(delta)
                    except Exception:
                        delta = 1
                cur = ot_store_get(store, name)
                if op == "inc":
                    ot_store_set(store, name, cur + delta)
                else:
                    ot_store_set(store, name, cur - delta)
            else:
                res["error"] = "неизвестная операция: %s" % op
                return res
            out = ot_store_get(store, name)
            res["ok"] = True
            res["value"] = repr(out)[:500]
        except Exception as e:
            res["error"] = str(e)[:300]
        return res

    def ot_vars_poll():
        """Забрать очередь команд с моста и вернуть результаты POST'ом."""
        data = ot_bridge_call("GET", "/api/renpy/commands?gameExe=" + ot_q(OT_GAME_EXE), timeout=3)
        if not isinstance(data, _B.dict):
            return 0
        cmds = data.get("commands")
        if not isinstance(cmds, _B.list) or not cmds:
            return 0
        done = 0
        for cmd in cmds:
            try:
                if not isinstance(cmd, _B.dict):
                    continue
                res = ot_vars_exec(cmd)
                payload = {
                    "id": res.get("id"),
                    "ok": bool(res.get("ok")),
                    "value": res.get("value", ""),
                    "error": res.get("error", ""),
                }
                ot_bridge_call("POST", "/api/renpy/commands/result", payload, timeout=3)
                done += 1
            except Exception:
                pass
        return done

    def ot_vars_collect():
        """Снимок store: name -> repr(value), только простые типы, ≤200."""
        try:
            import renpy
            d = getattr(renpy.store, "__dict__", {})
            names = sorted([k for k in d.keys() if isinstance(k, _ot_str_types)])
        except Exception:
            return {}
        out = {}
        for name in names:
            try:
                if not ot_vars_valid_name(name):
                    continue
                v = d[name]
                if not ot_vars_simple(v):
                    continue
                out[str(name)] = repr(v)[:199]
                if len(out) >= 200:
                    break
            except Exception:
                continue
        return out

    def ot_vars_push_snapshot():
        """Отправить снимок переменных на мост (никогда не бросает)."""
        try:
            ot_bridge_call(
                "POST", "/api/renpy/vars/snapshot",
                {"gameExe": OT_GAME_EXE, "vars": ot_vars_collect()},
                timeout=4,
            )
        except Exception:
            pass

    def ot_vars_thread():
        """Фоновый поток live-редактора переменных:
        раз в 1.5 с — команды с моста, раз в ~3 с — снимок store."""
        last_snap = [0]
        while True:
            try:
                ot_vars_poll()
            except Exception:
                pass
            try:
                now = time.time()
                if now - last_snap[0] >= 3.0:
                    last_snap[0] = now
                    ot_vars_push_snapshot()
            except Exception:
                pass
            try:
                time.sleep(1.5)
            except Exception:
                pass

    # ============================================================
    #  — живая смена масштаба шрифта (Ren'Py), без перезапуска.
    # Фоновый поток раз в 1.5 с опрашивает GET /api/game/font?gameExe=
    # (мост: глобальный/игровой fontScale/fontFamily). Сеть — только в
    # фоне; config.periodic_callbacks (главный поток interaction) забирает
    # готовую смену и зовёт _ot_apply_font_scale из ot_font.rpy: она
    # меняет _OT_FONT_LIVE["scale"] и пересобирает стили
    # (renpy.style.rebuild() → build_styles_callbacks + restart_interaction).
    # Смена семейства = другой TTF в game/, файл кладётся при запуске —
    # фиксируем в логе; применяется после перезапуска.
    # ============================================================
    _ot_font_applied = [None]     # текущий масштаб (%) в игре
    _ot_font_pending = [None]     # новый масштаб, ждёт главного потока
    _ot_font_family = [None]      # последнее семейство с моста
    try:
        _ot_fs = int(os.environ.get("OT_FONT_SCALE", ""))
        if 50 <= _ot_fs <= 200:
            _ot_font_applied[0] = _ot_fs
    except Exception:
        pass

    def ot_font_log(msg):
        try:
            with io.open(os.path.join(ot_gamedir(), "ot_hook_boot.txt"), "a", encoding="utf-8") as _f:
                _f.write("font-live: " + msg + "\n")
        except Exception:
            pass

    def ot_font_baseline():
        """Текущий масштаб, если env не задан: из ot_font.rpy (init 999)."""
        if _ot_font_applied[0] is not None:
            return _ot_font_applied[0]
        try:
            import renpy as _r0
            live = getattr(_r0.store, "_OT_FONT_LIVE", None)
            if isinstance(live, _B.dict):
                _sc = live.get("scale")
                if _sc:
                    _pct = int(round(float(_sc) * 100))
                    if 50 <= _pct <= 200:
                        _ot_font_applied[0] = _pct
        except Exception:
            pass
        return _ot_font_applied[0]

    def ot_font_poll_once():
        data = ot_bridge_call("GET", "/api/game/font?gameExe=" + ot_q(OT_GAME_EXE), timeout=2)
        if not isinstance(data, _B.dict):
            return
        try:
            scale = int(data.get("fontScale"))
        except Exception:
            return
        if scale < 50 or scale > 200:
            return
        fam = data.get("fontFamily")
        if not isinstance(fam, _ot_str_types):
            fam = ""
        old_fam = _ot_font_family[0]
        if old_fam is not None and fam != old_fam:
            ot_font_log("family %r -> %r (TTF в игре меняется при запуске; нужен перезапуск)" % (old_fam, fam))
        _ot_font_family[0] = fam
        cur = ot_font_baseline()
        if cur is None:
            _ot_font_applied[0] = scale       # первое наблюдение — база
            return
        if scale != cur:
            _ot_font_pending[0] = scale

    def ot_font_live_tick():
        """config.periodic_callbacks (главный поток): применить смену scale."""
        try:
            scale = _ot_font_pending[0]
            if scale is None:
                return
            _ot_font_pending[0] = None
            if scale == _ot_font_applied[0]:
                return
            import renpy as _r
            _apply = getattr(_r.store, "_ot_apply_font_scale", None)
            if _apply is None:
                return
            if _apply(scale):
                _ot_font_applied[0] = scale
                ot_font_log("scale -> %d%%" % scale)
        except Exception:
            pass

    def ot_font_thread():
        """Фоновый опрос моста раз в 1.5 с (не блокирует interaction)."""
        while True:
            try:
                ot_font_poll_once()
            except Exception:
                pass
            try:
                time.sleep(1.5)
            except Exception:
                pass

    try:
        import renpy.config as _ot_fcfg
        if ot_font_live_tick not in _ot_fcfg.periodic_callbacks:
            _ot_fcfg.periodic_callbacks.append(ot_font_live_tick)
    except Exception:
        pass

    # ============================================================
    # 0.90: асинхронная очередь перевода (F-03/F-08).
    # interaction-поток (ot_translate) читает ТОЛЬКО _ot_cache/_ot_fail_until;
    # промах → очередь (list+Lock, dedupe _ot_inflight), 1 daemon-воркер:
    # urlopen timeout=2 с, успех → _ot_cache_set + флаг refresh, ошибка →
    # _ot_fail_until = now + 4 с. Подмена — config.replace_text (только
    # чтение кэша) + renpy.restart_interaction() из periodic_callbacks
    # (главный поток interaction), не из воркера. Py2.7-совместимо.
    # ============================================================
    _ot_tr_queue = []
    _ot_tr_lock = threading.Lock()
    _ot_tr_inflight = {}
    _ot_tr_worker_thread = [None]
    _ot_tr_need_restart = [False]
    _ot_tr_restart_at = [0.0]
    _OT_TR_TIMEOUT = 2

    def _ot_translate_http(text):
        """HTTP-перевод строки (только из фонового воркера). None — ошибка."""
        try:
            req = Request(
                OT_BRIDGE + "/api/game/translate",
                data=_json_mod.dumps({"text": text, "gameExe": OT_GAME_EXE}).encode("utf-8"),
                headers=ot_hook_headers({"Content-Type": "application/json"}),
            )
            # ВАЖНО: без `with` — на Py2.7 urlopen-объект не контекст-менеджер.
            resp = urlopen(req, timeout=2)
            try:
                out = _json_mod.loads(resp.read().decode("utf-8"))
            finally:
                try:
                    resp.close()
                except Exception:
                    pass
            if not isinstance(out, _B.dict) or out.get("error"):
                return None
            dst = out.get("translated")
            if dst and isinstance(dst, _ot_str_types) and dst:
                return dst
            return None
        except Exception:
            return None

    def _ot_translate_worker():
        """Фоновый daemon-воркер: забирает строки из очереди, кэширует."""
        while True:
            text = None
            try:
                _ot_tr_lock.acquire()
                try:
                    if _ot_tr_queue:
                        text = _ot_tr_queue.pop(0)
                finally:
                    _ot_tr_lock.release()
            except Exception:
                text = None
            if not text:
                try:
                    time.sleep(0.05)
                except Exception:
                    pass
                continue
            dst = None
            try:
                dst = _ot_translate_http(text)
            except Exception:
                dst = None
            try:
                if dst:
                    _ot_cache_set(text, dst)
                    _ot_fail_until.pop(text, None)
                    _ot_tr_need_restart[0] = True
                else:
                    _ot_fail_until[text] = time.time() + _OT_FAIL_COOLDOWN
                    if len(_ot_fail_until) > 1000:
                        _ot_fail_until.clear()
            except Exception:
                pass
            try:
                _ot_tr_lock.acquire()
                try:
                    _ot_tr_inflight.pop(text, None)
                finally:
                    _ot_tr_lock.release()
            except Exception:
                pass

    def _ot_translate_worker_start():
        """Поднять фоновый воркер один раз (daemon свойством — Py2.7)."""
        try:
            th = _ot_tr_worker_thread[0]
            if th is not None:
                alive = th.is_alive() if hasattr(th, "is_alive") else th.isAlive()
                if alive:
                    return th
        except Exception:
            pass
        try:
            th = threading.Thread(target=_ot_translate_worker)
            th.daemon = True
            th.start()
            _ot_tr_worker_thread[0] = th
            return th
        except Exception:
            return None

    def _ot_translate_enqueue(text):
        """Поставить строку в фоновую очередь (dedupe по _ot_tr_inflight)."""
        if not text:
            return False
        try:
            _ot_tr_lock.acquire()
            try:
                if text in _ot_tr_inflight:
                    return False
                _ot_tr_inflight[text] = True
                _ot_tr_queue.append(text)
            finally:
                _ot_tr_lock.release()
        except Exception:
            return False
        _ot_translate_worker_start()
        return True

    def ot_translate(text):
        """Строка -> перевод. 0.90: только _ot_cache/_ot_fail_until;
        промах → фоновая очередь, сразу возвращаем оригинал."""
        if not text:
            return text
        hit = _ot_cache.get(text)
        if hit is not None:
            return hit
        try:
            if _ot_fail_until.get(text, 0) > time.time():
                return text
            _ot_translate_enqueue(text)
        except Exception:
            pass
        return text

    def ot_replace_text(text):
        """config.replace_text: перевод любого текста Ren'Py (диалоги, экраны,
        квесты, навыки, статус, сохранение/загрузка, настройки). 0.92: при
        промахе кэша ставим строку в фоновую очередь — после ответа
        ot_translate_live_tick делает restart_interaction, и экран
        перерисовывается уже с переводом (раньше промах оставался навсегда)."""
        try:
            if isinstance(text, _ot_str_types):
                hit = _ot_cache.get(text)
                if hit is not None:
                    return hit
                # уже переведённое/слишком короткое/без букв не отправляем
                if len(text) >= 2 and _ot_re_letters.search(text) and not _ot_re_cyr.search(text):
                    if _ot_fail_until.get(text, 0) <= time.time():
                        _ot_translate_enqueue(text)
        except Exception:
            pass
        return text

    def ot_translate_live_tick():
        """config.periodic_callbacks (главный поток): restart_interaction
        при появлении нового перевода (диалог/меню перерисуются через
        replace_text)."""
        try:
            if not _ot_tr_need_restart[0]:
                return
            now = time.time()
            if now - _ot_tr_restart_at[0] < 0.15:
                return
            _ot_tr_restart_at[0] = now
            _ot_tr_need_restart[0] = False
            try:
                lt = _ot_last_text[0]
                if lt:
                    hit = _ot_cache.get(lt)
                    if hit is not None and hit != _ot_last_dst[0]:
                        _ot_last_dst[0] = hit
                        ot_overlay_push(hit)
            except Exception:
                pass
            try:
                import renpy as _renpy_ri
                _renpy_ri.restart_interaction()
            except Exception:
                pass
        except Exception:
            pass

    try:
        import renpy.config as _ot_rcfg
        _ot_rcfg.replace_text = ot_replace_text
        if ot_translate_live_tick not in _ot_rcfg.periodic_callbacks:
            _ot_rcfg.periodic_callbacks.append(ot_translate_live_tick)
    except Exception:
        pass

    def ot_translate_menu_items(items):
        """Перевести подписи пунктов меню (items = [(label, value), ...]).
        В Ren'Py заголовок/ей caption — это элемент с value=None:
        (текст_заголовка, None), а пункты — (текст, значение); поэтому
        переводим ЛЮБОЙ непустой строковый label, а value не трогаем
        никогда (value — идентификатор ветки / ChoiceReturn / условие;
        его перевод сломал бы переходы и возврат выбора). Не-строковые
        label (displayable-объекты) не трогаем. Возвращает новый список,
        если что-то переведено, иначе исходный объект."""
        if not isinstance(items, (_B.list, _B.tuple)):
            return items
        out = []
        changed = False
        for it in items:
            try:
                if (isinstance(it, (_B.list, _B.tuple)) and len(it) == 2
                        and isinstance(it[0], _ot_str_types) and it[0].strip()):
                    dst = ot_translate(it[0])
                    if dst and dst != it[0]:
                        it = (dst, it[1])
                        changed = True
            except Exception:
                pass
            out.append(it)
        return out if changed else items

    # ============================================================
    #  — маппер контроллеров/клавиш (скелет, Ren'Py).
    # Включается env-флагом OT_MAPPER (ставит launch.js при
    # запуске игры). Хук тянет таблицу «действие -> клавиша/геймпад»
    # с моста (GET /api/mapper) и держит диспетчер действий.
    # Перехват клавиш в Ren'Py — TODO (screen с key-привязками,
    # доработано позже); пока работает диспетчер + флаг перевода.
    # ============================================================
    OT_MAPPER = bool(os.environ.get("OT_MAPPER"))
    _ot_mapper_on = [True]   # флаг перевода (translate-toggle); список — ячейка
    _ot_mapper_table = {}    # действие -> { key, gamepad }

    def ot_mapper_load():
        """Таблица привязок с моста. Пусто, если флаг не поставлен."""
        if not OT_MAPPER:
            return {}
        try:
            # Request/urlopen из импорта выше (Py2.7-фолбэк
            # на urllib2), без urllib.request и без with (addinfourl в Py2.7
            # не гарантирует context manager).
            req = Request(OT_BRIDGE + "/api/mapper?gameExe=" + ot_q(OT_GAME_EXE), headers=ot_hook_headers())  # 0.87/T-06 профиль игры; T-05 токен
            resp = urlopen(req, timeout=2)
            try:
                out = _json_mod.loads(resp.read().decode("utf-8"))
            finally:
                try:
                    resp.close()
                except Exception:
                    pass
            return out.get("mappings") or {}
        except Exception:
            return {}

    def ot_copy_clipboard(text):
        """Скопировать строку в буфер обмена Windows (clip.exe, UTF-16LE)."""
        if not text:
            return False
        try:
            import subprocess
            pr = subprocess.Popen(["clip"], stdin=subprocess.PIPE)
            try:
                pr.communicate(text.encode("utf-16-le"))
            except Exception:
                pr.stdin.write(text.encode("utf-16-le"))
            return True
        except Exception:
            return False

    def ot_mapper_run(name):
        """Диспетчер действия маппера. Клавиши ловит screen ot_mapper_keys
        (имена keymap задаются в init 10 ниже)."""
        if name == "translate-toggle":
            _ot_mapper_on[0] = not _ot_mapper_on[0]
            return True
        if name == "translate-retry":
            # перевести последнюю реплику заново: обход кэша сервера (refresh)
            t = _ot_last_text[0]
            if t:
                _ot_cache.pop(t, None)
                try:
                    out2 = ot_bridge_call("POST", "/api/game/translate",
                                          {"text": t, "gameExe": OT_GAME_EXE, "refresh": True}, timeout=3)
                    if isinstance(out2, _B.dict) and out2.get("translated"):
                        _ot_cache_set(t, out2["translated"])
                        _ot_last_dst[0] = out2["translated"]
                        ot_overlay_push(out2["translated"])
                except Exception:
                    pass
            return True
        if name == "copy-line":
            try:
                ot_copy_clipboard(_ot_last_dst[0])
            except Exception:
                pass
            return True
        if name == "overlay-toggle":
            try:
                ot_bridge_call("POST", "/api/overlay/toggle", {}, timeout=3)
            except Exception:
                pass
            return True
        return True

    _ot_mapper_table = ot_mapper_load()

    def ot_selftest():
        """Самотест: служебная строка через мост + маркер-файл.
        Маркер пишет СЕРВЕР (POST /api/hook/hello) — запись из процесса
        игры может блокироваться; локальная копия — как запасной путь.
        В hello-полезную нагрузку включён отчёт о применении читов
        — живое доказательство, что команды действительно исполнились."""
        info = {
            "exe": OT_GAME_EXE,
            "version": "0.93",
            "envSet": bool(os.environ.get("OT_GAME_EXE")),
            "argv0": sys.argv[0] if sys.argv else "",
            "cheat": _ot_cheat_report,
        }
        try:
            import renpy.config as _cfg
            info["gamedir"] = _cfg.gamedir
        except Exception:
            info["gamedir"] = ""
        # Доказательство установки обёрток меню/ввода — видно в hello-маркере.
        try:
            import renpy.exports as _exp
            info["menuHook"] = bool(getattr(_exp.display_menu, "_ot_wrapped", False))
            info["inputHook"] = bool(getattr(_exp.input, "_ot_wrapped", False))
        except Exception:
            pass
        try:
            req = Request(
                OT_BRIDGE + "/api/hook/hello",
                data=_json_mod.dumps({"exe": OT_GAME_EXE, "version": "0.93", "info": info}).encode("utf-8"),
                headers=ot_hook_headers({"Content-Type": "application/json"}),
            )
            # Без `with` — см. комментарий в ot_translate (Py2.7).
            # 0.87: hello timeout 5 -> 2 с (P-03).
            resp = urlopen(req, timeout=2)
            try:
                resp.read()
            finally:
                try:
                    resp.close()
                except Exception:
                    pass
        except Exception:
            pass
        try:
            probe = "こんにちは"
            # 0.90: ot_translate только кэш/очередь; для диагностического
            # маркера в init делаем один прямой запрос (timeout 2 с, не в
            # interaction-потоке) и кладём результат в кэш.
            out = probe
            try:
                _probe_dst = _ot_translate_http(probe)
                if _probe_dst:
                    out = _probe_dst
                    _ot_cache_set(probe, _probe_dst)
            except Exception:
                out = probe
            marker = {
                "t": 1,
                "bridge": OT_BRIDGE,
                "exe": OT_GAME_EXE,
                "probe": probe,
                "result": out,
                "ok": out != probe,
            }
            game_dir = ot_gamedir()
            with io.open(os.path.join(game_dir, "ot_hook_ok_local.json"), "w", encoding="utf-8") as f:
                _json_mod.dump(marker, f, ensure_ascii=False, indent=1)
        except Exception:
            # DIAGNOSTICS: пишем traceback, чтобы silent-fail не прятался
            try:
                import traceback
                with io.open(os.path.join(ot_gamedir(), "ot_hook_err.txt"), "w", encoding="utf-8") as f:
                    f.write(traceback.format_exc())
            except Exception:
                pass

    def ot_install():
        """Подменяем renpy.exports.say — единственную точку всех диалогов."""
        import renpy.exports as _exports
        orig = _exports.say
        if getattr(orig, "_ot_wrapped", False):
            return
        def _ot_say(who, what, *args, **kwargs):
            # : первый диалог после старта игры — перечитываем читы
            # заново (к этому моменту `default`-выражения игры отработали
            # и могли затереть значения, проставленные при boot).
            if _ot_cheat_first[0]:
                _ot_cheat_first[0] = False
                try:
                    ot_apply_cheats(force=True)
                except Exception:
                    pass
            _ot_last_text[0] = what
            try:
                # : при mapperOn=false (translate-toggle) реплика
                # идёт в диалог как есть — оригинал без перевода.
                if _ot_mapper_on[0]:
                    what = ot_translate(what)
            except Exception:
                pass
            _ot_last_dst[0] = what
            # : последняя переведённая строка — в оверлей-«плашку».
            try:
                ot_overlay_push(what)
            except Exception:
                pass
            return orig(who, what, *args, **kwargs)
        _ot_say._ot_wrapped = True
        _exports.say = _ot_say

    def ot_install_menu():
        """Перехват пунктов меню/выборов: renpy.exports.display_menu.
        Скриптовый `menu:` (ast.Menu) -> renpy.exports.menu() -> зовёт
        renpy.store.menu, а store.menu — ссылка на исходную функцию,
        взятая при импорте (defaultstore: menu = exports.display_menu),
        поэтому подменяем ОБА: атрибут exports.display_menu (через него
        идут прямой renpy.display_menu из скриптов и nvl_menu) и
        store.menu (через него — каждый `menu:`). Заголовок меню
        (label, None) и пункты переводятся синхронно через ot_translate
        (кэш моста); value и не-строковые label не трогаются."""
        import renpy.exports as _exports
        orig = _exports.display_menu
        if getattr(orig, "_ot_wrapped", False):
            return
        def _ot_display_menu(*args, **kwargs):
            try:
                # translate-toggle (маппер): выключен — меню как в оригинале
                if _ot_mapper_on[0]:
                    if args:
                        args = (ot_translate_menu_items(args[0]),) + args[1:]
                    elif "items" in kwargs:
                        kwargs = _B.dict(kwargs)
                        kwargs["items"] = ot_translate_menu_items(kwargs["items"])
            except Exception:
                pass
            return orig(*args, **kwargs)
        _ot_display_menu._ot_wrapped = True
        _exports.display_menu = _ot_display_menu
        try:
            import renpy as _renpy
            _renpy.store.menu = _ot_display_menu
        except Exception:
            pass

    def ot_install_input():
        """Перехват prompt у renpy.input: скрипты зовут renpy.input, а
        store.renpy — это модуль renpy.exports, поэтому подмены атрибута
        exports.input достаточно. Prompt переводим синхронно; default и
        остальные аргументы не трогаем."""
        import renpy.exports as _exports
        orig = _exports.input
        if getattr(orig, "_ot_wrapped", False):
            return
        def _ot_input(*args, **kwargs):
            try:
                if _ot_mapper_on[0]:
                    if args and isinstance(args[0], _ot_str_types) and args[0].strip():
                        args = (ot_translate(args[0]),) + args[1:]
                    elif ("prompt" in kwargs and isinstance(kwargs["prompt"], _ot_str_types)
                            and kwargs["prompt"].strip()):
                        kwargs = _B.dict(kwargs)
                        kwargs["prompt"] = ot_translate(kwargs["prompt"])
            except Exception:
                pass
            return orig(*args, **kwargs)
        _ot_input._ot_wrapped = True
        _exports.input = _ot_input

    ot_install()
    # : меню/выборы (display_menu) и prompt (renpy.input). В try/except:
    # сбой обёртки меню не должен ломать перевод диалогов/читы/маппер.
    try:
        ot_install_menu()
    except Exception:
        pass
    try:
        ot_install_input()
    except Exception:
        pass
    # : применяем читы при boot + фоновый поток перепроверки
    # файла раз в 2 с (чит подхватывается и на уже запущенной игре).
    # ВАЖНО: до selftest — чтобы отчёт о применении уехал в hello-маркер.
    if OT_CHEAT_FILE:
        try:
            ot_apply_cheats()
        except Exception:
            pass
        # ВАЖНО: daemon= как аргумент __init__ появился только в Python 3.10 —
        # старые сборки Ren'Py (7.4.x, Python 3.8/3.9) падают с TypeError.
        # Сеттер свойства .daemon работает на всём Python 3.
        _t = threading.Thread(target=ot_cheat_thread)
        _t.daemon = True
        _t.start()
    #  (6d): поток live-редактора переменных запускается ВСЕГДА
    # (независимо от OT_CHEAT_FILE) — команды get/set/inc/dec + снимок.
    try:
        _tv = threading.Thread(target=ot_vars_thread)
        _tv.daemon = True
        _tv.start()
    except Exception:
        pass
    #  — живая смена масштаба шрифта (фоновый опрос /api/game/font).
    try:
        _tf = threading.Thread(target=ot_font_thread)
        _tf.daemon = True
        _tf.start()
    except Exception:
        pass
    # 0.87: фоновый воркер оверлея стартует сразу (P-02), а не на первой реплике.
    if _ot_overlay_on:
        try:
            _ot_overlay_start()
        except Exception:
            pass
    ot_selftest()


# ============================================================
# Маппер (Ren'Py): перехват клавиш. Клавиши из таблицы привязок
# (GET /api/mapper) кладутся в config.keymap под имена ot_map_*;
# экран ot_mapper_keys (в config.overlay_screens) ловит их и зовёт
# ot_mapper_run. next-line добавляет клавишу в штатный keymap 'dismiss'
# (продвижение диалога). Всё — только при OT_MAPPER=1.
# ============================================================
screen ot_mapper_keys():
    key "ot_map_translate_toggle" action Function(ot_mapper_run, "translate-toggle")
    key "ot_map_translate_retry" action Function(ot_mapper_run, "translate-retry")
    key "ot_map_copy_line" action Function(ot_mapper_run, "copy-line")
    key "ot_map_overlay_toggle" action Function(ot_mapper_run, "overlay-toggle")

init 10 python:
    import renpy.config as _ot_cfg

    def _ot_keysym(code):
        """KeyboardEvent.code (UI) -> keysym Ren'Py ('K_z', 'K_F2'...)."""
        c = str(code or "")
        if not c or "+" in c:
            return None
        if len(c) == 4 and c.startswith("Key"):
            return "K_" + c[3].lower()
        if len(c) == 6 and c.startswith("Digit"):
            return "K_" + c[5]
        m = {"Space": "K_SPACE", "Enter": "K_RETURN", "Escape": "K_ESCAPE", "Tab": "K_TAB",
             "Backspace": "K_BACKSPACE", "ArrowUp": "K_UP", "ArrowDown": "K_DOWN",
             "ArrowLeft": "K_LEFT", "ArrowRight": "K_RIGHT", "ShiftLeft": "K_LSHIFT",
             "ShiftRight": "K_RSHIFT", "ControlLeft": "K_LCTRL", "ControlRight": "K_RCTRL",
             "AltLeft": "K_LALT", "AltRight": "K_RALT"}
        if c in m:
            return m[c]
        if c.startswith("F") and c[1:].isdigit():
            return "K_" + c
        return None

    try:
        _ot_keymap_names = [
            ("ot_map_translate_toggle", "translate-toggle"),
            ("ot_map_translate_retry", "translate-retry"),
            ("ot_map_copy_line", "copy-line"),
            ("ot_map_overlay_toggle", "overlay-toggle"),
        ]
        for _kname, _act in _ot_keymap_names:
            _ks = []
            if OT_MAPPER:
                try:
                    _b = _ot_mapper_table.get(_act) or {}
                    _k = _ot_keysym(_b.get("key"))
                    if _k:
                        _ks = [_k]
                except Exception:
                    _ks = []
            _ot_cfg.keymap[_kname] = _ks
        if OT_MAPPER:
            try:
                _b = _ot_mapper_table.get("next-line") or {}
                _k = _ot_keysym(_b.get("key"))
                if _k and "dismiss" in _ot_cfg.keymap and _k not in _ot_cfg.keymap["dismiss"]:
                    _ot_cfg.keymap["dismiss"] = _B.list(_ot_cfg.keymap["dismiss"]) + [_k]
            except Exception:
                pass
            try:
                if "ot_mapper_keys" not in _ot_cfg.overlay_screens:
                    _ot_cfg.overlay_screens.append("ot_mapper_keys")
            except Exception:
                pass
    except Exception:
        pass
