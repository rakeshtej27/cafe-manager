@echo off
rem Asks 3 questions and writes the client's config.json. Run it once on each customer PC.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\setup-client.ps1"
pause
