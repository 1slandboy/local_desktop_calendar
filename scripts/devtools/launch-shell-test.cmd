@echo off
rem Starts the TEST build of the widget shell (refuses if it is older than the source code).
rem   launch-shell-test.cmd [glass|white|black|washi] [off]      off = pretend the glass failed
rem The window shows "test build · <commit> · built <time>" at its bottom-left corner.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-shell-test.ps1" %1 %2
