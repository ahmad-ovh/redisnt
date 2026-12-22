param(
    [ValidateSet("setup", "start")]
    [string]$Action = "start"
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot
try {
    node scripts/mc-server.mjs $Action
} finally {
    Pop-Location
}
