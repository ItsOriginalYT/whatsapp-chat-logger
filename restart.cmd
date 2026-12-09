@echo off
setlocal
cd /d "%~dp0"
node scripts\control.js restart
