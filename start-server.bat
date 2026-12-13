@echo off
cd /d "%~dp0"
echo Starting Blockhaven server...
python server.py %*
if errorlevel 1 py server.py %*
pause
