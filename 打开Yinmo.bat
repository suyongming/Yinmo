@echo off
REM Keep this file ASCII. cmd.exe reads .bat as GBK, so Chinese text in this file will not resolve.
cd /d "%~dp0"
start "" powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0start-panel.ps1"
