@echo off
setlocal
where.exe py.exe >nul 2>&1
if errorlevel 1 (
    python.exe -X utf8 -B "%~dp0check_session.py" %*
) else (
    py.exe -3 -X utf8 -B "%~dp0check_session.py" %*
)
set "check_status=%errorlevel%"
if "%~1"=="" pause
exit /b %check_status%
