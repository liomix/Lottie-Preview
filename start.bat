@echo off
chcp 65001 >nul
title Lottie Preview
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [!] Node.js not found. Install it first: https://nodejs.org
  echo.
  pause
  exit /b 1
)

node "%~dp0main\cli.mjs" %*
if errorlevel 1 pause
