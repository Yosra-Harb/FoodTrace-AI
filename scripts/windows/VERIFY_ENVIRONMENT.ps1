# FoodTrace AI — Environment Verification Script (Windows PowerShell)
# Checks Node.js version (>=18), npm, node_modules dependencies, available disk space,
# .env configuration, and actual PostgreSQL database connectivity.
# Missing or failing prerequisites are never reported as PASS.

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $repoRoot

Write-Host "==================================================" -ForegroundColor Cyan
Write-Host " FoodTrace AI — Environment Verification (G3-D.1)" -ForegroundColor Cyan
Write-Host " Workspace: $repoRoot" -ForegroundColor DarkCyan
Write-Host "==================================================" -ForegroundColor Cyan

$hasError = $false

# 1. Check Node.js compatibility (>= 18)
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host "[FAIL] Node.js is not installed or not in PATH." -ForegroundColor Red
    $hasError = $true
} else {
    $nodeVersion = (& node -p "process.versions.node").Trim()
    $nodeMajor = [int]($nodeVersion.Split(".")[0])
    if ($nodeMajor -ge 18) {
        Write-Host "[PASS] Node.js v$nodeVersion (>= 18 required)." -ForegroundColor Green
    } else {
        Write-Host "[FAIL] Node.js v$nodeVersion is below minimum supported v18.x." -ForegroundColor Red
        $hasError = $true
    }
}

# 2. Check npm
$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
    Write-Host "[FAIL] npm is not installed or not in PATH." -ForegroundColor Red
    $hasError = $true
} else {
    $npmVersion = (& npm --version).Trim()
    Write-Host "[PASS] npm v$npmVersion installed." -ForegroundColor Green
}

# 3. Check workspace dependencies (node_modules + required runtime packages)
if (-not (Test-Path "node_modules")) {
    Write-Host "[FAIL] node_modules directory is missing. Run 'npm install' first." -ForegroundColor Red
    $hasError = $true
} elseif ($nodeCmd) {
    & node -e "['pg','express','vite','vitest','typescript','tsx','zod','dotenv'].forEach(p => require.resolve(p))" 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[FAIL] One or more required npm packages could not be resolved. Run 'npm install'." -ForegroundColor Red
        $hasError = $true
    } else {
        Write-Host "[PASS] Workspace dependencies installed and resolvable." -ForegroundColor Green
    }
}

# 4. Check available disk space on workspace drive (and E: if present)
try {
    $rootQualifier = [System.IO.Path]::GetPathRoot($repoRoot).Substring(0, 1)
    $driveInfo = New-Object System.IO.DriveInfo($rootQualifier)
    $freeGb = [Math]::Round($driveInfo.AvailableFreeSpace / 1GB, 2)
    $freeMb = [Math]::Round($driveInfo.AvailableFreeSpace / 1MB, 0)
    if ($freeMb -lt 256) {
        Write-Host "[FAIL] Drive $($rootQualifier): has critically low free space ($freeMb MB)." -ForegroundColor Red
        $hasError = $true
    } elseif ($freeGb -lt 1) {
        Write-Host "[WARN] Drive $($rootQualifier): free space is low ($freeGb GB)." -ForegroundColor Yellow
    } else {
        Write-Host "[PASS] Drive $($rootQualifier): available disk space = $freeGb GB." -ForegroundColor Green
    }
    if ($rootQualifier -ne "E" -and (Test-Path "E:\")) {
        $eDrive = New-Object System.IO.DriveInfo("E")
        $eFreeGb = [Math]::Round($eDrive.AvailableFreeSpace / 1GB, 2)
        Write-Host "[INFO] Drive E: available disk space = $eFreeGb GB." -ForegroundColor Cyan
    }
} catch {
    Write-Host "[FAIL] Unable to inspect disk space: $($_.Exception.Message)" -ForegroundColor Red
    $hasError = $true
}

# 5. Check .env configuration and load variables cleanly
if (-not (Test-Path ".env")) {
    Write-Host "[FAIL] .env file does not exist in $repoRoot. Copy .env.example to .env and configure PostgreSQL URLs." -ForegroundColor Red
    $hasError = $true
} else {
    Write-Host "[PASS] .env file exists." -ForegroundColor Green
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

# 6. Verify actual PostgreSQL connectivity via pg driver
function Test-PostgresConnection($label, $envVarName, $required) {
    $uri = [Environment]::GetEnvironmentVariable($envVarName, "Process")
    if ([string]::IsNullOrWhiteSpace($uri)) {
        if ($required) {
            Write-Host "[FAIL] $envVarName is not configured; cannot verify $label connectivity." -ForegroundColor Red
            $script:hasError = $true
        } else {
            Write-Host "[INFO] $envVarName is not configured ($label integration testing disabled)." -ForegroundColor Yellow
        }
        return
    }
    if (-not $nodeCmd -or -not (Test-Path "node_modules")) {
        Write-Host "[FAIL] Cannot verify $envVarName connectivity without Node.js and node_modules." -ForegroundColor Red
        $script:hasError = $true
        return
    }

    $probeScript = @"
const { Client } = require('pg');
(async () => {
  const client = new Client({ connectionString: process.env.$envVarName, connectionTimeoutMillis: 4000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
    console.log('CONNECTED');
  } catch (err) {
    console.error(err.message || 'Connection failed');
    process.exit(1);
  } finally {
    await client.end().catch(() => {});
  }
})();
"@ -replace "\r?\n", " "
    $out = & node -e $probeScript 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[PASS] $label ($envVarName) connected and responded to SELECT 1." -ForegroundColor Green
    } else {
        Write-Host "[FAIL] $label ($envVarName) connection failed: $out" -ForegroundColor Red
        $script:hasError = $true
    }
}

Test-PostgresConnection "Development PostgreSQL" "DATABASE_URL" $true
$runPgOptIn = [Environment]::GetEnvironmentVariable("RUN_PG_INTEGRATION_TESTS", "Process")
Test-PostgresConnection "Test PostgreSQL" "TEST_DATABASE_URL" ($runPgOptIn -eq "true")

Write-Host "--------------------------------------------------" -ForegroundColor Cyan
if ($hasError) {
    Write-Host " Environment verification FAILED." -ForegroundColor Red
    exit 1
} else {
    Write-Host " Environment verification PASSED." -ForegroundColor Green
    exit 0
}
