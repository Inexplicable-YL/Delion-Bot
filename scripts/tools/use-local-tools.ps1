# Dot-source this script: . ./scripts/tools/use-local-tools.ps1
$nisyroRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$nisyroNodeVersion = (Get-Content -LiteralPath (Join-Path $nisyroRoot '.node-version') -Raw).Trim()
$nisyroPackageManager = (Get-Content -LiteralPath (Join-Path $nisyroRoot 'package.json') -Raw | ConvertFrom-Json).packageManager
$nisyroNodeDir = Join-Path $nisyroRoot ".tools/node-v$nisyroNodeVersion-win-x64"
$nisyroPnpmDir = Join-Path $nisyroRoot '.tools/package-manager/node_modules/@pnpm/exe.win32-x64'
if (!(Test-Path (Join-Path $nisyroNodeDir 'node.exe')) -or !(Test-Path (Join-Path $nisyroPnpmDir 'pnpm.exe'))) {
  throw "Local tools are missing. Install Node.js $nisyroNodeVersion and $nisyroPackageManager or follow README.md."
}
$env:PATH = "$nisyroNodeDir;$nisyroPnpmDir;" + $env:PATH
$nisyroGoDir = Join-Path $nisyroRoot '.tools/go/bin'
if (Test-Path (Join-Path $nisyroGoDir 'go.exe')) {
  $env:PATH = "$nisyroGoDir;" + $env:PATH
} elseif (!(Get-Command go -ErrorAction SilentlyContinue)) {
  Write-Warning "No Go toolchain found: install Go 1.25 or newer and put go on PATH, or extract one into .tools/go."
}
