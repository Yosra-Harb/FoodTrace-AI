# FoodTrace AI — Local Startup Script (Windows PowerShell)
# Starts both the Express backend and Vite frontend on localhost,
# waits for /api/v1/health, /api/v1/ready, and the frontend dev server,
# and reports actual startup results or failures.

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repoRoot

Write-Host "==================================================" -ForegroundColor Cyan
Write-Host " FoodTrace AI — Local Startup (Express + Vite)" -ForegroundColor Cyan
Write-Host " Workspace: $repoRoot" -ForegroundColor DarkCyan
Write-Host "==================================================" -ForegroundColor Cyan

# 1. Verify .env exists and load environment variables
if (-not (Test-Path ".env")) {
    Write-Host "[ERROR] .env file not found in $repoRoot." -ForegroundColor Red
    Write-Host "        Copy .env.example to .env and configure DATABASE_URL first." -ForegroundColor Yellow
    exit 1
}

Get-Content ".env" | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) { return }
    $idx = $line.IndexOf("=")
    if ($idx -lt 1) { return }
    $key = $line.Substring(0, $idx).Trim()
    $val = $line.Substring($idx + 1).Trim()
    if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
        $val = $val.Substring(1, $val.Length - 2)
    }
    if ([string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($key, "Process"))) {
        [Environment]::SetEnvironmentVariable($key, $val, "Process")
    }
}

$dbUrl = [Environment]::GetEnvironmentVariable("DATABASE_URL", "Process")
if ([string]::IsNullOrWhiteSpace($dbUrl)) {
    Write-Host "[ERROR] DATABASE_URL is empty in .env. Configure a local PostgreSQL URI before starting the backend." -ForegroundColor Red
    exit 1
}

$serverHostRaw = [Environment]::GetEnvironmentVariable("SERVER_HOST", "Process")
if (-not [string]::IsNullOrWhiteSpace($serverHostRaw) -and ($serverHostRaw -notin @("127.0.0.1", "localhost"))) {
    Write-Host "[ERROR] START_LOCAL.ps1 only permits loopback SERVER_HOST ('127.0.0.1' or 'localhost'). Found '$serverHostRaw'." -ForegroundColor Red
    exit 1
}
$serverHost = "127.0.0.1"
[Environment]::SetEnvironmentVariable("SERVER_HOST", $serverHost, "Process")

$serverPortRaw = [Environment]::GetEnvironmentVariable("SERVER_PORT", "Process")
$serverPort = if ([string]::IsNullOrWhiteSpace($serverPortRaw)) { "3001" } else { $serverPortRaw }
$parsedServerPort = 0
if (-not [int]::TryParse($serverPort, [ref]$parsedServerPort) -or $parsedServerPort -lt 1 -or $parsedServerPort -gt 65535) {
    Write-Host "[ERROR] SERVER_PORT '$serverPort' is invalid. Expected integer 1..65535." -ForegroundColor Red
    exit 1
}

$frontendHost = "127.0.0.1"
$frontendPort = 3000

$healthUrl = "http://$serverHost`:$serverPort/api/v1/health"
$readyUrl = "http://$serverHost`:$serverPort/api/v1/ready"
$frontendUrl = "http://$frontendHost`:$frontendPort"

function Test-LocalPortBusy([string]$targetHost, [int]$port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($targetHost, $port, $null, $null)
        if ($async.AsyncWaitHandle.WaitOne(250, $false)) {
            $client.EndConnect($async)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

if (Test-LocalPortBusy $serverHost $parsedServerPort) {
    Write-Host "[ERROR] Port $parsedServerPort on $serverHost is already in use. Stop the existing backend process first." -ForegroundColor Red
    exit 1
}
if (Test-LocalPortBusy $frontendHost $frontendPort) {
    Write-Host "[ERROR] Port $frontendPort on $frontendHost is already in use. Stop the existing frontend process first." -ForegroundColor Red
    exit 1
}

# 2. Run Database Migrations
Write-Host "`n[RUNNING] Executing database migrations (npm run server:migrate)..." -ForegroundColor Yellow
& npm run server:migrate
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] Database migration failed (exit code $LASTEXITCODE)." -ForegroundColor Red
    exit $LASTEXITCODE
}
Write-Host "[PASSED] Database migrations applied cleanly." -ForegroundColor Green

$backendProc = $null
$frontendProc = $null

function Stop-ChildProcessSafe($proc, $label) {
    if ($null -ne $proc -and -not $proc.HasExited) {
        Write-Host "[STOPPING] Terminating $label process tree (PID $($proc.Id))..." -ForegroundColor Yellow
        try {
            $tk = Get-Command taskkill.exe -ErrorAction SilentlyContinue
            if ($tk) {
                & taskkill.exe /PID $proc.Id /T /F 2>$null | Out-Null
            } else {
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
            }
        } catch {
            # Ignore cleanup errors
        }
    }
}

function Wait-HttpEndpoint($url, $proc, $label, $timeoutSec = 30) {
    $deadline = (Get-Date).AddSeconds($timeoutSec)
    while ((Get-Date) -lt $deadline) {
        if ($proc.HasExited) {
            throw "$label exited prematurely with exit code $($proc.ExitCode)."
        }
        try {
            $resp = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3
            return $resp
        } catch [System.Net.WebException] {
            if ($null -ne $_.Exception.Response) {
                $statusCode = [int]$_.Exception.Response.StatusCode
                $stream = $_.Exception.Response.GetResponseStream()
                $reader = New-Object System.IO.StreamReader($stream)
                $body = $reader.ReadToEnd()
                return [PSCustomObject]@{ StatusCode = $statusCode; Content = $body }
            }
        } catch {
            # Retry until timeout
        }
        Start-Sleep -Milliseconds 500
    }
    throw "Timed out after $timeoutSec seconds waiting for $label at $url."
}

try {
    # 3. Launch Express backend and Vite frontend strictly bound to 127.0.0.1
    Write-Host "`n[STARTING] Launching Express backend strictly on $serverHost`:$serverPort ($healthUrl)..." -ForegroundColor Cyan
    $backendProc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", "npm run server:dev" -WorkingDirectory $repoRoot -PassThru -NoNewWindow

    Write-Host "[STARTING] Launching Vite frontend strictly on $frontendHost`:$frontendPort (--strictPort)..." -ForegroundColor Cyan
    $frontendProc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", "npx --no-install vite --host $frontendHost --port $frontendPort --strictPort" -WorkingDirectory $repoRoot -PassThru -NoNewWindow

    # 4. Verify backend /api/v1/health and /api/v1/ready
    $healthResp = Wait-HttpEndpoint -url $healthUrl -proc $backendProc -label "Express backend" -timeoutSec 30
    if ($healthResp.StatusCode -ne 200) {
        throw "Backend /api/v1/health returned HTTP $($healthResp.StatusCode): $($healthResp.Content)"
    }
    Write-Host "[OK] /api/v1/health -> HTTP $($healthResp.StatusCode) $($healthResp.Content)" -ForegroundColor Green

    $readyResp = Wait-HttpEndpoint -url $readyUrl -proc $backendProc -label "Express readiness" -timeoutSec 20
    if ($readyResp.StatusCode -ne 200) {
        throw "Backend /api/v1/ready returned HTTP $($readyResp.StatusCode): $($readyResp.Content)"
    }
    Write-Host "[OK] /api/v1/ready  -> HTTP $($readyResp.StatusCode) $($readyResp.Content)" -ForegroundColor Green

    # 5. Verify Vite frontend on 127.0.0.1:3000
    $viteResp = Wait-HttpEndpoint -url $frontendUrl -proc $frontendProc -label "Vite frontend" -timeoutSec 30
    if ($viteResp.StatusCode -ne 200) {
        throw "Vite frontend returned HTTP $($viteResp.StatusCode)"
    }
    Write-Host "[OK] Vite frontend  -> HTTP $($viteResp.StatusCode) at $frontendUrl" -ForegroundColor Green

    Write-Host "`n==================================================" -ForegroundColor Green
    Write-Host " FoodTrace AI local stack is RUNNING (127.0.0.1 only):" -ForegroundColor Green
    Write-Host "   Frontend (Vite)   : $frontendUrl" -ForegroundColor White
    Write-Host "   Backend Health    : $healthUrl" -ForegroundColor White
    Write-Host "   Backend Readiness : $readyUrl" -ForegroundColor White
    Write-Host " Press Ctrl+C to stop both services." -ForegroundColor Yellow
    Write-Host "==================================================" -ForegroundColor Green

    while ($true) {
        if ($backendProc.HasExited) {
            throw "Express backend terminated unexpectedly with exit code $($backendProc.ExitCode)."
        }
        if ($frontendProc.HasExited) {
            throw "Vite frontend terminated unexpectedly with exit code $($frontendProc.ExitCode)."
        }
        Start-Sleep -Seconds 2
    }
} catch {
    Write-Host "`n[FAILED] Local startup check failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    Stop-ChildProcessSafe $frontendProc "Vite frontend"
    Stop-ChildProcessSafe $backendProc "Express backend"
}
