@echo off
setlocal
"%SystemRoot%\System32\chcp.com" 65001 >nul
title Open Mahjong
pushd "%~dp0" || exit /b 1

set "NODE_EXE=node.exe"
"%NODE_EXE%" -e "process.exit(Number(process.versions.node.split('.')[0]) < 24 ? 1 : 0)" >nul 2>&1
if not errorlevel 1 goto launch
set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
"%NODE_EXE%" -e "process.exit(Number(process.versions.node.split('.')[0]) < 24 ? 1 : 0)" >nul 2>&1
if errorlevel 1 (
    echo Open Mahjong requires Node.js 24 or newer.
    pause
    popd
    exit /b 1
)
:launch
"%NODE_EXE%" "%~dp0scripts\phase2-windows-dashboard.mjs" --open %*
set "LAUNCH_STATUS=%ERRORLEVEL%"
if not "%LAUNCH_STATUS%"=="0" pause
popd
exit /b %LAUNCH_STATUS%
