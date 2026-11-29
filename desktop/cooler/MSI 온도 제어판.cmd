@echo off
setlocal
py -3 -B "%~dp0bridge.py" --open
if errorlevel 1 pause
