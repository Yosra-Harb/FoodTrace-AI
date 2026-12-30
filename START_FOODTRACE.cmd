@echo off
setlocal
cd /d "%~dp0"
title FoodTrace AI - Union Demonstration
where node.exe >nul 2>&1
if errorlevel 1 (
 echo Install Node.js 24 first, then run this file again.
 pause
 exit /b 2
)
node.exe "%~dp0launch_foodtrace.mjs"
if errorlevel 1 echo FoodTrace stopped with an error. See the message above.
pause
