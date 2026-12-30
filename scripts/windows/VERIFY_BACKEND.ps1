# FoodTrace AI — Backend & Frontend Verification Script (Windows PowerShell)
# Executes typechecking, unit tests, production build, and real PostgreSQL integration tests.
# Requires explicit PostgreSQL integration opt-in (-RunPgIntegration or caller-set RUN_PG_INTEGRATION_TESTS=true),
# captures real exit codes, and NEVER treats skipped PostgreSQL integration tests as PASS.

param(
    [switch]$RunPgIntegration
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repoRoot

Write-Host "==================================================" -ForegroundColor Cyan
Write-Host " FoodTrace AI — Full Verification Suite (V21)" -ForegroundColor Cyan
Write-Host " Workspace: $repoRoot" -ForegroundColor DarkCyan
Write-Host "==================================================" -ForegroundColor Cyan

# Capture explicit process-level opt-in BEFORE reading .env so a .env file alone cannot silently trigger PG tests.
$callerPgOptIn = [Environment]::GetEnvironmentVariable("RUN_PG_INTEGRATION_TESTS", "Process")
$explicitPgOptIn = $RunPgIntegration.IsPresent -or ($callerPgOptIn -eq "true")

# Load .env variables into current process if present (without overwriting explicit env vars)
if (Test-Path ".env") {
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
}

if ($explicitPgOptIn) {
    [Environment]::SetEnvironmentVariable("RUN_PG_INTEGRATION_TESTS", "true", "Process")
} else {
    [Environment]::SetEnvironmentVariable("RUN_PG_INTEGRATION_TESTS", "false", "Process")
}

$script:exitCode = 0
$results = @()

function Invoke-VerificationStep([string]$name, [string]$npmScript, [bool]$disallowSkipped = $false) {
    Write-Host "`n[RUNNING] $name (npm run $npmScript)..." -ForegroundColor Yellow
    $outputLines = @()
    & npm run $npmScript 2>&1 | Tee-Object -Variable outputLines
    $stepCode = $LASTEXITCODE
    $combinedOutput = ($outputLines | Out-String)

    if ($stepCode -ne 0) {
        Write-Host "[FAIL] $name failed with exit code $stepCode." -ForegroundColor Red
        if ($script:exitCode -eq 0) { $script:exitCode = $stepCode }
        $script:results += [PSCustomObject]@{ Step = $name; Status = "FAIL"; ExitCode = $stepCode }
        return $false
    }

    if ($disallowSkipped -and ($combinedOutput -match "(?i)\bskipped\b" -or $combinedOutput -notmatch "(?i)\bpassed\b")) {
        Write-Host "[NOT_EXECUTED] $name did not execute live tests (Vitest reported skipped or zero passed tests)." -ForegroundColor Red
        if ($script:exitCode -eq 0) { $script:exitCode = 2 }
        $script:results += [PSCustomObject]@{ Step = $name; Status = "NOT_EXECUTED"; ExitCode = 2 }
        return $false
    }

    Write-Host "[PASS] $name passed (exit code 0)." -ForegroundColor Green
    $script:results += [PSCustomObject]@{ Step = $name; Status = "PASS"; ExitCode = 0 }
    return $true
}

Invoke-VerificationStep "Frontend Typecheck" "typecheck" | Out-Null
Invoke-VerificationStep "Frontend & Domain Unit Tests" "test" | Out-Null
Invoke-VerificationStep "Server Typecheck" "server:typecheck" | Out-Null
Invoke-VerificationStep "Server Unit Tests" "server:test" | Out-Null
Invoke-VerificationStep "Production Build" "build" | Out-Null

# PostgreSQL Integration Tests: require explicit caller opt-in and dedicated TEST_DATABASE_URL.
# Skipped integration tests are NOT PASS.
$testDbUrl = [Environment]::GetEnvironmentVariable("TEST_DATABASE_URL", "Process")

if (-not $explicitPgOptIn -or [string]::IsNullOrWhiteSpace($testDbUrl)) {
    Write-Host "`n[NOT_EXECUTED] PostgreSQL Integration Tests were not executed:" -ForegroundColor Red
    Write-Host "               Explicit opt-in (-RunPgIntegration or `$env:RUN_PG_INTEGRATION_TESTS = 'true') AND dedicated TEST_DATABASE_URL are required." -ForegroundColor Yellow
    Write-Host "               Skipped PostgreSQL integration tests are NOT treated as PASS." -ForegroundColor Red
    $script:results += [PSCustomObject]@{
        Step = "PostgreSQL Integration Tests"
        Status = "NOT_EXECUTED"
        ExitCode = 2
    }
    if ($script:exitCode -eq 0) { $script:exitCode = 2 }
} else {
    Invoke-VerificationStep "PostgreSQL Integration Tests" "server:test:integration" $true | Out-Null
}

Write-Host "`n==================================================" -ForegroundColor Cyan
Write-Host " Verification Summary:" -ForegroundColor Cyan
$results | Format-Table -AutoSize
Write-Host "==================================================" -ForegroundColor Cyan

if ($script:exitCode -ne 0) {
    Write-Host " VERIFICATION INCOMPLETE OR FAILED (exit code $script:exitCode)." -ForegroundColor Red
    exit $script:exitCode
}

Write-Host " ALL CHECKS INCLUDING LIVE POSTGRESQL INTEGRATION TESTS PASSED!" -ForegroundColor Green
exit 0
