@echo off
setlocal DisableDelayedExpansion
set "PSModulePath="
echo Firefox - Codex MCP: AMO-Signierung
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0SIGN.ps1" %*
set "operationExit=%errorlevel%"
echo.
if "%operationExit%"=="2" echo Noch in Bearbeitung. SIGN.cmd spaeter erneut starten.
if "%operationExit%"=="1" echo Signierung fehlgeschlagen.
if /i not "%SIGN_NO_PAUSE%"=="1" choice /C 0 /N /M "Zum Schliessen 0 druecken: "
exit /b %operationExit%
