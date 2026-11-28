@echo off
setlocal
cd /d "%~dp0"

set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if exist "%NODE_EXE%" goto run

for /f "delims=" %%N in ('where node 2^>nul') do (
  set "NODE_EXE=%%N"
  goto run
)

echo Node.js was not found. Install Node.js 18 or newer, then restart VS Code.
pause
exit /b 1

:run
"%NODE_EXE%" server.js
pause
