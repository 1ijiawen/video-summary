# Video Summary Windows 一键启动脚本
chcp 65001 | Out-Null
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $RootDir "backend"
$FrontendDir = Join-Path $RootDir "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPython)) {
    Write-Host "[1/3] 正在初始化 Python 虚拟环境并安装后端依赖..." -ForegroundColor Cyan
    python -m venv (Join-Path $BackendDir ".venv")
    & $VenvPython -m pip install -r (Join-Path $BackendDir "requirements.txt")
}

if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
    Write-Host "[2/3] 正在安装前端依赖..." -ForegroundColor Cyan
    Push-Location $FrontendDir
    npm install
    Pop-Location
}

Write-Host "[3/3] 启动 Video Summary 服务..." -ForegroundColor Green
Write-Host "  后端 API : http://127.0.0.1:8483" -ForegroundColor Gray
Write-Host "  前端界面 : http://localhost:5173  (或 http://127.0.0.1:5173)" -ForegroundColor Cyan
Write-Host "  按 Ctrl+C 可停止全部服务。" -ForegroundColor DarkGray

$backendProc = Start-Process -FilePath $VenvPython `
    -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8483" `
    -WorkingDirectory $BackendDir `
    -NoNewWindow -PassThru

try {
    Push-Location $FrontendDir
    npm run dev
} finally {
    Pop-Location
    if ($backendProc -and -not $backendProc.HasExited) {
        Write-Host "`n正在停止后端服务..." -ForegroundColor Yellow
        Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue
    }
}
