@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 goto :failed
echo Starting the private NowTrades Exchange preview...
where node >nul 2>&1
if errorlevel 1 goto :node_missing
node -e "if (process.versions.node.split('.')[0] !== '22') process.exit(1)"
if errorlevel 1 goto :node_missing
where npm >nul 2>&1
if errorlevel 1 goto :node_missing
node scripts\exchange-local-preview.cjs --check
if errorlevel 1 goto :failed
if not exist "node_modules\pg\package.json" (
  echo Installing the project's locked free dependencies. First launch only...
  call npm ci --no-audit --no-fund
  if errorlevel 1 goto :failed
)
node scripts\exchange-local-preview.cjs --setup
if errorlevel 1 goto :failed
node scripts\exchange-local-preview.cjs
if errorlevel 1 goto :failed
exit /b 0

:node_missing
echo Please install the official Node.js 22 Windows distribution ^(with npm^).
echo https://nodejs.org/en/download
echo On a Windows ARM computer use the x64 Node.js build under x64 emulation.
pause
exit /b 1

:failed
echo The local preview did not start successfully. See the error above.
pause
exit /b 1
