[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$e2eDir = $PSScriptRoot
$testsDir = Split-Path -Parent $e2eDir
$repoRoot = Split-Path -Parent $testsDir
$cargoToml = Join-Path $repoRoot "src-tauri\Cargo.toml"
$tauriConfPath = Join-Path $repoRoot "src-tauri\tauri.conf.json"
$bundleDir = Join-Path $repoRoot "src-tauri\target\release\bundle"

if (-not (Test-Path -LiteralPath $cargoToml)) {
    Write-Error "Cargo.toml not found at: $cargoToml"
    exit 1
}

if (-not (Test-Path -LiteralPath $tauriConfPath)) {
    Write-Error "tauri.conf.json not found at: $tauriConfPath"
    exit 1
}

function Assert-ZeroOnnxInRepo {
    param([string]$RootPath)

    $resolvedRoot = [System.IO.Path]::GetFullPath($RootPath).TrimEnd('\', '/')
    $excludePattern = "^$([regex]::Escape($resolvedRoot))[\\/](node_modules|src-tauri[\\/]target|\.git)([\\/]|$)"

    $onnxFiles = Get-ChildItem -Path $resolvedRoot -Recurse -Filter "*.onnx" -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch $excludePattern }

    if ($onnxFiles -and @($onnxFiles).Count -gt 0) {
        $paths = ($onnxFiles | ForEach-Object { $_.FullName }) -join "; "
        throw "Slim-repo violation: found committed/local .onnx files outside build/deps: $paths"
    }
    Write-Host "[OK] Zero .onnx files found in repository tree."
}

function Assert-TauriConfSlimBundle {
    param([string]$ConfPath)

    $raw = Get-Content -LiteralPath $ConfPath -Raw -Encoding UTF8
    $conf = $raw | ConvertFrom-Json

    if ($conf.bundle -and ($conf.bundle.PSObject.Properties.Name -contains "resources") -and $null -ne $conf.bundle.resources) {
        $resources = $conf.bundle.resources
        $entries = @()
        if ($resources -is [System.Array]) {
            $entries = @($resources)
        } elseif ($resources -is [string]) {
            $entries = @($resources)
        } else {
            foreach ($prop in $resources.PSObject.Properties) {
                $entries += [string]$prop.Name
                $entries += [string]$prop.Value
            }
        }

        foreach ($entry in $entries) {
            if ([string]$entry -match '\.onnx') {
                throw "Slim-bundle violation: tauri.conf.json bundle.resources references .onnx file '$entry'."
            }
        }
    }
    Write-Host "[OK] tauri.conf.json bundle.resources contains no .onnx weights."
}

function Assert-BundleInstallerSize {
    param([string]$BundleRoot)

    if (-not (Test-Path -LiteralPath $BundleRoot)) {
        Write-Host "[INFO] Release bundle directory not present ($BundleRoot); skipping installer size check."
        return
    }

    $maxBytes = 20 * 1024 * 1024
    $installers = Get-ChildItem -Path $BundleRoot -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -in @(".exe", ".msi") }

    if (-not $installers -or @($installers).Count -eq 0) {
        Write-Host "[INFO] No .exe/.msi bundle artifacts found under $BundleRoot; skipping size check."
        return
    }

    foreach ($file in $installers) {
        if ($file.Length -ge $maxBytes) {
            $mb = [math]::Round($file.Length / 1MB, 2)
            throw "Slim-installer violation: $($file.FullName) is $mb MB (must be < 20 MB)."
        }
        $mb = [math]::Round($file.Length / 1MB, 2)
        Write-Host "[OK] Installer $($file.Name) size: $mb MB (< 20 MB)."
    }
}

$previousMockOcr = $env:INKMD_MOCK_OCR
$exitCode = 0

try {
    $env:INKMD_MOCK_OCR = "1"
    Write-Host "[ENV] INKMD_MOCK_OCR=$env:INKMD_MOCK_OCR"

    Assert-ZeroOnnxInRepo -RootPath $repoRoot
    Assert-TauriConfSlimBundle -ConfPath $tauriConfPath
    Assert-BundleInstallerSize -BundleRoot $bundleDir

    $cargoCmd = "cargo test --manifest-path `"$cargoToml`""

    if ($CheckOnly) {
        Write-Host "[CHECK-ONLY] Packaging and .onnx invariants verified. Skipping cargo test."
    } elseif ($DryRun) {
        Write-Host "[DRY-RUN] Would execute: $cargoCmd"
    } else {
        Write-Host "[RUN] $cargoCmd"
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            & cargo test --manifest-path $cargoToml
            $exitCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $prevPref
        }
        if ($exitCode -ne 0) {
            Write-Error "cargo test exited with code $exitCode"
        } else {
            Write-Host "[OK] Rust E2E tests passed with INKMD_MOCK_OCR=1."
        }
    }
} finally {
    if ($null -eq $previousMockOcr) {
        Remove-Item Env:INKMD_MOCK_OCR -ErrorAction SilentlyContinue
    } else {
        $env:INKMD_MOCK_OCR = $previousMockOcr
    }
}

exit $exitCode
