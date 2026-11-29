@echo off
setlocal
set "flight_python=%~dp0..\..\..\tmp\esp32-tools\venv\Scripts\python.exe"
if exist "%flight_python%" (
    "%flight_python%" "%~dp0setup_board.py" %*
) else (
    where py.exe >nul 2>&1
    if errorlevel 1 (
        python "%~dp0setup_board.py" %*
    ) else (
        py -3 "%~dp0setup_board.py" %*
    )
)
pause
