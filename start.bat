@echo off
cd /d "%~dp0"
echo Starting vivo-connect-v1...
node src/server.js --open
if errorlevel 1 (
  echo.
  echo [ERROR] Server exited with error code %errorlevel%.
  pause
)
