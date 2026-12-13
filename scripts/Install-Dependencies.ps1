$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot
try {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Install Node.js 22+ first." }
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "npm was not found." }
  node --version
  npm --version
  npm install --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE." }
  npm run validate
  if ($LASTEXITCODE -ne 0) { throw "Validation failed with exit code $LASTEXITCODE." }
} finally { Pop-Location }
