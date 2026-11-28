@echo off
setlocal
cd /d "%~dp0"
echo.
echo   正在把「知心 · 数据共情者」本地服务设为开机自动启动 ...
reg add "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "ZhixinAgentLocalService" /t REG_SZ /d "\"%CD%\启动演示.bat\" /autostart" /f >nul
if errorlevel 1 (
  echo   [x] 写入失败。可手动把「启动演示.bat」的快捷方式放进自启目录：
  echo       Win+R 输入 shell:startup 回车，把快捷方式拖进去
  echo.
  pause
  exit /b 1
)
echo   [√] 已设置开机自启（登录后自动起服务，不会弹浏览器）
echo       取消：双击「取消开机自启.bat」
echo.
pause
exit /b 0
