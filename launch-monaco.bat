@echo off
setlocal
set "PATH=%~dp0.tools\node_modules\node\bin;%PATH%"
pushd "%~dp0monaco"
if not exist node_modules (
  call npm install
  if errorlevel 1 (popd & exit /b 1)
)
echo Open http://localhost:5173 in your browser.
call npm run dev
popd
