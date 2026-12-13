@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [CircuitGuard] Starting local Sidecar server for JLCEDA Pro Extension...
node "%~dp0bin\circuitguard.mjs" serve
pause
