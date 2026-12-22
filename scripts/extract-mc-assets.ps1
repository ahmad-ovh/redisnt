param(
    [string]$JarPath = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot
try {
    if ($JarPath -ne "") {
        node --use-system-ca scripts/extract-mc-assets.mjs --jar $JarPath
    } else {
        node --use-system-ca scripts/extract-mc-assets.mjs
    }
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}
