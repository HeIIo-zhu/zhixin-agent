@echo off
setlocal
echo.
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "ZhixinAgentLocalService" /f >nul 2>nul
if errorlevel 1 (
  echo   [!] 没有找到自启项（可能本就没设置过）
) else (
  echo   [√] 已取消开机自启
)
echo.
pause
exit /b 0
