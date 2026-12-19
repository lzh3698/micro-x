@echo off
chcp 65001 >nul
cd /d "%~dp0"
setlocal EnableExtensions

set "PORT=8765"
if not "%~1"=="" set "PORT=%~1"

echo.
echo   ============================================
echo    MICRO-X  微表情实时分析仪
echo   ============================================
echo.

rem ---------- 端口占用检查（DEP-03） ----------
netstat -ano -p tcp 2>nul | findstr /R /C:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
  echo   [错误] 端口 %PORT% 已被占用。
  echo   请关闭占用该端口的程序，或换端口启动：start.bat 8766
  echo.
  pause
  exit /b 1
)

rem ---------- 优先 Node.js（DEP-01：带 COOP/COEP、正确 MIME 与压缩缓存） ----------
where node >nul 2>nul
if errorlevel 1 goto :try_python
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)" >nul 2>nul
if errorlevel 1 (
  echo   [提示] 检测到 Node.js 版本过低（需要 18+），尝试改用 Python...
  goto :try_python
)
echo   使用 Node.js 启动本地服务器：http://localhost:%PORT%/
call :open_browser
node server.js %PORT%
goto :end

:try_python
rem ---------- 回退 Python（DEP-02：先验证是可运行的 Python，避免命中 Microsoft Store 占位程序） ----------
set "PY_CMD="
py -3 -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=py -3"
if defined PY_CMD goto :run_python
python -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=python"
if defined PY_CMD goto :run_python
goto :no_runtime

:run_python
echo   [提示] 未使用 Node.js，改用 %PY_CMD% -m http.server 启动。
echo   [提示] Python 静态服务器不发送 COOP/COEP 响应头，个别浏览器功能可能受限；建议安装 Node.js 18+。
echo   地址：http://localhost:%PORT%/
call :open_browser
%PY_CMD% -m http.server %PORT% --bind 127.0.0.1
goto :end

:no_runtime
echo   [错误] 未找到可用的 Node.js（18+）或 Python 3。
echo   请安装 Node.js 后重新运行本脚本。
echo.
pause
exit /b 1

rem ---------- 等待服务器就绪后再打开浏览器（DEP-04） ----------
:open_browser
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for ($i = 0; $i -lt 50; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://localhost:%PORT%/' -TimeoutSec 1; if ($r.StatusCode -eq 200) { Start-Process 'http://localhost:%PORT%/'; break } } catch {}; Start-Sleep -Milliseconds 300 }"
exit /b 0

:end
endlocal
