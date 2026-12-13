@echo off
setlocal
where.exe py.exe >nul 2>&1
if errorlevel 1 (
    python.exe -B "%~dp0bridge.py" --open
) else (
    py.exe -3 -B "%~dp0bridge.py" --open
)
if errorlevel 1 pause
