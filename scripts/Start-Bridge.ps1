[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)]
  [string]$WorkspacePath
)
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$workspace = (Resolve-Path -LiteralPath $WorkspacePath).Path
if (-not (Test-Path -LiteralPath (Join-Path $repoRoot "package.json"))) {
  throw "The Bridge repository root could not be verified."
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js is required." }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "npm is required." }
$env:BRIDGE_WORKSPACE_ROOT = $workspace
Write-Host "Starting The Bridge MCP server for: $workspace"
Push-Location $repoRoot
try { npm run start --workspace=@the-bridge/server }
finally { Pop-Location }
