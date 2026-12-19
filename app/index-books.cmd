@echo off
rem Run after adding or changing PDFs. Only new or changed files are read.
cd /d "%~dp0backend"
set PYTHONIOENCODING=utf8
.venv\Scripts\python.exe -m library.indexer
pause
