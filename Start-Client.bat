@echo off
rem Starts the customer PC client. Uses CafeClient.exe if it sits next to this file, otherwise runs from the project (needs npm install).
cd /d "%~dp0"
if exist "CafeClient.exe" ( start "" "CafeClient.exe" & exit /b )
if exist "dist\CafeClient.exe" ( start "" "dist\CafeClient.exe" & exit /b )
if not exist node_modules\electron\dist\electron.exe ( echo Run "npm install" in this folder first. & pause & exit /b 1 )
start "" "node_modules\electron\dist\electron.exe" client
