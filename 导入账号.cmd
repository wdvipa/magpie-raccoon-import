@echo off
chcp 65001 >nul
setlocal

rem 批量导入小浣熊账号到 magpie
rem   把账号 JSON 文件拖到本文件上即可
rem   或命令行：导入账号.cmd 账号.json

set "DIR=%~dp0"

if "%~1"=="" (
  echo 把小浣熊账号 JSON 拖到本文件上，或：
  echo   导入账号.cmd 账号.json
  echo   导入账号.cmd 账号.json --dry-run    只看不导
  echo   导入账号.cmd --reset                 清空导入记录
  echo.
  pause
  exit /b 2
)

node "%DIR%scripts\import.mjs" %*
echo.
pause
