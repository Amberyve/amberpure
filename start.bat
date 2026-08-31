@echo off
REM Double-click this on Windows to start the water station server.
cd /d "%~dp0"
node server\server.js
pause
