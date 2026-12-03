# Dot-source this script: . ./scripts/use-local-tools.ps1
$delionRoot = Split-Path -Parent $PSScriptRoot
$delionNodeVersion = (Get-Content -LiteralPath (Join-Path $delionRoot '.node-version') -Raw).Trim()
$delionPackageManager = (Get-Content -LiteralPath (Join-Path $delionRoot 'package.json') -Raw | ConvertFrom-Json).packageManager
$delionNodeDir = Join-Path $delionRoot ".tools/node-v$delionNodeVersion-win-x64"
$delionPnpmDir = Join-Path $delionRoot '.tools/package-manager/node_modules/@pnpm/exe.win32-x64'
if (!(Test-Path (Join-Path $delionNodeDir 'node.exe')) -or !(Test-Path (Join-Path $delionPnpmDir 'pnpm.exe'))) {
  throw "Local tools are missing. Install Node.js $delionNodeVersion and $delionPackageManager or follow README.md."
}
$env:PATH = "$delionNodeDir;$delionPnpmDir;" + $env:PATH
$delionGoDir = Join-Path $delionRoot '.tools/go/bin'
if (Test-Path (Join-Path $delionGoDir 'go.exe')) {
  $env:PATH = "$delionGoDir;" + $env:PATH
} elseif (!(Get-Command go -ErrorAction SilentlyContinue)) {
  Write-Warning "No Go toolchain found: install Go 1.25 or newer and put go on PATH, or extract one into .tools/go."
}
