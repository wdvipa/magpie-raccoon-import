@echo off
chcp 65001 >nul
setlocal

rem 从 magpie 导出小浣熊账号
rem   导出账号.cmd                → 格式 A 打印到屏幕
rem   导出账号.cmd -o 账号.json    → 格式 A 写到文件
rem   导出账号.cmd --format b -o 完整.json

set "DIR=%~dp0"

if "%~1"=="" (
  echo 导出小浣熊账号：
  echo   导出账号.cmd -o 账号.json              格式 A（区号/账号/tk）
  echo   导出账号.cmd --format b -o 完整.json   格式 B（完整账号包）
  echo   导出账号.cmd --all                    含已失效账号
  echo.
)

node "%DIR%scripts\export.mjs" %*
echo.
pause
