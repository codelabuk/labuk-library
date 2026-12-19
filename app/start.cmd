@echo off
rem Starts Labuk Library on this computer only and opens it in the browser.
cd /d "%~dp0backend"
set PYTHONIOENCODING=utf8
start "" /min cmd /c "timeout /t 4 >nul & start http://127.0.0.1:8321"
.venv\Scripts\python.exe -m uvicorn library.main:app --host 127.0.0.1 --port 8321
