# Starts the API (port 8000) and the website (port 3000). Run from anywhere: .\site\start.ps1
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\api'; python -m uvicorn main:app --port 8000"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\web'; npm run dev"
Write-Host "API:  http://localhost:8000/docs"
Write-Host "Site: http://localhost:3000"
