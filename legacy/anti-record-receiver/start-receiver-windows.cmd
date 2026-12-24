@echo off
setlocal
chcp 65001 >nul
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
cd /d "%~dp0"

set "PY_CMD="
where py >nul 2>&1
if not errorlevel 1 (
  py -3 -c "import sys; sys.exit(sys.version_info < (3, 9))" >nul 2>&1
  if not errorlevel 1 set "PY_CMD=py -3"
)

if "%PY_CMD%"=="" (
  where python >nul 2>&1
  if not errorlevel 1 (
    python -c "import sys; sys.exit(sys.version_info < (3, 9))" >nul 2>&1
    if not errorlevel 1 set "PY_CMD=python"
  )
)

if "%PY_CMD%"=="" goto missing_python

%PY_CMD% -c "import qrcode" >nul 2>&1
if not errorlevel 1 goto run_system

if not exist ".venv\Scripts\python.exe" (
  %PY_CMD% -m venv .venv >nul 2>&1
)
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -c "import qrcode" >nul 2>&1
  if errorlevel 1 (
    ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt
  )
  ".venv\Scripts\python.exe" -c "import qrcode" >nul 2>&1
  if not errorlevel 1 (
    ".venv\Scripts\python.exe" phone_receiver.py
    goto done
  )
)
echo 二维码依赖暂时不可用，可以复制终端打印的配对信息。

:run_system
%PY_CMD% phone_receiver.py

:done
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" pause
exit /b %EXIT_CODE%

:missing_python
echo 请先安装 Python 3.9 或更新版本，并在安装时勾选 Add Python to PATH。
pause
exit /b 1
