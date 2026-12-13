@echo off
setlocal
set "relay_script=%~dp0lcus2_test.py"
set "relay_python=%~dp0..\..\..\tmp\esp32-tools\venv\Scripts\python.exe"
if exist "%relay_python%" (
    "%relay_python%" -X utf8 -B "%relay_script%" %*
) else (
    py -3 -X utf8 -B "%relay_script%" %*
)
set "relay_status=%errorlevel%"
if "%~1"=="" pause
exit /b %relay_status%
