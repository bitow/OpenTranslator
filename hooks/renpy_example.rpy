# ============================================================
# OpenTranslator — референсный хук для Ren'Py.
#
# Что делает: подключается к мосту OpenTranslator и переводит строки
# диалогов. Кладётся в папку игры: <игра>\game\ot_hook.rpy
# и добавляется в <игра>\game\script.rpy строкой:
#     init python:
#         # (вызов не нужен — хук сам ставится через init -1 ниже)
#
# ВАЖНО: внутренние классы Ren'Py (renpy.sl2.slast.Say) отличаются
# между версиями 7/8, поэтому мост-клиент написан с защитными
# проверками и не роняет игру, если внутренности не совпали.
# Нативный хук уровня оригинала (DLL-перехват интерпретатора) —
# отдельный пример-файл.
# ============================================================

init -1 python:
    import json
    import urllib.request

    OT_BRIDGE = "http://127.0.0.1:37883"   # порт из настроек OpenTranslator
    OT_GAME_EXE = None                       # заполняется при запуске

    def ot_translate(text):
        """Отправить строку в мост, получить перевод. При ошибке — оригинал."""
        if not text:
            return text
        try:
            req = urllib.request.Request(
                OT_BRIDGE + "/api/game/translate",
                data=json.dumps({"text": text, "gameExe": OT_GAME_EXE}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                out = json.loads(resp.read().decode("utf-8"))
            return out.get("translated") or text
        except Exception:
            return text

    # Путь к exe вычисляется из расположения игры (renpy.file_root).
    try:
        import os, sys
        OT_GAME_EXE = os.path.join(os.path.dirname(sys.executable),
                                      os.path.basename(sys.executable))
    except Exception:
        pass

    # Перехват-show: подменяем текст у объекта диалога перед отрисовкой.
    # Ren'Py 7/8: класс Say живёт в renpy.sl2.slast; защищаемся hasattr.
    try:
        from renpy.sl2 import slast as _slast

        _ot_orig_execute = getattr(_slast.Say, "execute", None)
        if _ot_orig_execute is not None:
            def _ot_say_execute(self, *args, **kwargs):
                try:
                    if getattr(self, "text", None):
                        self.text = ot_translate(self.text)
                except Exception:
                    pass
                return _ot_orig_execute(self, *args, **kwargs)
            _slast.Say.execute = _ot_say_execute
    except Exception:
        pass

    # Точка проверки: label, который можно вызвать из отладки.
label ot_test:
    $ _t = ot_translate("こんにちは、世界！")
    narrator "Мост отвечает: [_t]"
    return