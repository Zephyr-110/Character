@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 22.13+ first.
  pause
  exit /b 1
)
if not exist "dist\owner.html" goto build
if not exist "dist\index.html" goto build
goto ready
:build
if not exist "node_modules\vite" call npm ci
call npm run build
if errorlevel 1 goto failed
:ready
if not exist ".echo-local\owner.json" (
  node owner.mjs init
  if errorlevel 1 goto failed
)
node launch.mjs
if errorlevel 1 goto failed
exit /b 0
:failed
echo Unable to start Echo.
pause
exit /b 1
