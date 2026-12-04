@echo off
rem Opens the client in a normal window (not full screen, not locked) for testing. Close it with the X.
cd /d "%~dp0"
if exist "CafeClient.exe" ( start "" "CafeClient.exe" --dev & exit /b )
if exist "dist\CafeClient.exe" ( start "" "dist\CafeClient.exe" --dev & exit /b )
if not exist node_modules\electron\dist\electron.exe ( echo Run "npm install" in this folder first. & pause & exit /b 1 )
start "" "node_modules\electron\dist\electron.exe" client --dev
