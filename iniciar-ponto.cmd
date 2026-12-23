@echo off
rem Iniciado pelo Agendador de Tarefas do Windows de segunda a sexta.
rem O scheduler encerra sozinho em fins de semana, feriados e após a saída.
cd /d "%~dp0"
set "PATH=C:\nvm4w\nodejs;%PATH%"
if not exist logs mkdir logs
for /f %%d in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"') do set "HOJE=%%d"
node dist\scheduler.js >> "logs\scheduler-%HOJE%.log" 2>&1
