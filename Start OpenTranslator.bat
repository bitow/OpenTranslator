@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
rem OpenTranslator launcher. Port is NOT hardcoded here: server\launcher.js
rem reads it from data\config.json (default 37883) and starts the server hidden
rem (server\index.js --no-browser) if it is not running, then opens the app
rem window via server\appwindow.js. Change the port in Settings - still works.
node "server\launcher.js" %*
if errorlevel 1 pause
endlocal
