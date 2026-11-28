# -*- coding: utf-8 -*-
"""生成 Windows 一键启动脚本（GBK 编码）。

为什么要用 GBK 写：中文 Windows 的 cmd 默认代码页是 936，
UTF-8 编码的中文批处理会显示成乱码，用户看到一堆问号会以为脚本坏了。
"""
import io
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

START = r'''@echo off
setlocal
cd /d "%~dp0"
title 知心 · 数据共情者 —— 一键启动

rem /autostart：开机自启时只起服务，不打开浏览器
set "AUTOSTART=0"
if /i "%~1"=="/autostart" set "AUTOSTART=1"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [x] 没有检测到 Node.js
  echo       本地服务需要 Node 18+；也可以直接用浏览器打开 index.html（走直连，无需服务）
  echo       下载： https://nodejs.org/
  echo.
  pause
  exit /b 1
)

rem 端口已在监听就不再重复启动
netstat -ano | findstr ":8000" | findstr "LISTENING" >nul
if not errorlevel 1 goto ready

echo   正在启动本地服务 ...
start "知心本地服务 · 关闭本窗口即停止" /min cmd /c "node server.js"

for /l %%i in (1,1,20) do (
  node -e "fetch('http://127.0.0.1:8000/api/health').then(function(r){process.exit(r.ok?0:1)}).catch(function(){process.exit(1)})" >nul 2>nul
  if not errorlevel 1 goto ready
  timeout /t 1 >nul
)
echo   [x] 服务启动超时。请在本目录手动执行：node server.js
echo       若 node 版本低于 18，请直接双击 index.html —— 浏览器直连同样可用，无需本地服务
pause
exit /b 1

:ready
echo   [√] 本地服务已就绪： http://localhost:8000
if "%AUTOSTART%"=="1" exit /b 0
if "%ZX_NO_OPEN%"=="1" exit /b 0
start "" "http://localhost:8000/index.html"
echo   [√] 已在浏览器打开演示页面
echo       本地服务运行在最小化的窗口里；关掉那个窗口 = 停止服务
timeout /t 3 >nul
exit /b 0
'''

INSTALL = r'''@echo off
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
'''

UNINSTALL = r'''@echo off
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
'''

FILES = [('启动演示.bat', START), ('安装开机自启.bat', INSTALL), ('取消开机自启.bat', UNINSTALL)]

for name, content in FILES:
    p = os.path.join(ROOT, name)
    with io.open(p, 'w', encoding='gbk', newline='\r\n') as f:
        f.write(content)
    print('written: %s (%d chars, gbk)' % (name, len(content)))
