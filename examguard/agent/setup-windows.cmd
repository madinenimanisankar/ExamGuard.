@echo off
title ExamGuard Companion Agent — One-Time Setup
cd /d "%~dp0"
node setup-windows.js
echo.
echo Setup complete! The agent now runs silently in the background and supports examguard:// auto-launch.
pause
