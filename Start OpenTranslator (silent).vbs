' OpenTranslator - silent launcher (no console window at all).
' Double-click = server starts hidden + browser opens via the bat.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Run """" & dir & "\Start OpenTranslator.bat""", 0, False