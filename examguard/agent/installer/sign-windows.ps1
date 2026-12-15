# Optional Windows Authenticode Code Signing Helper
# Usage (PowerShell):
#   $env:SIGN_PFX_PATH = "C:\path\to\codesign.pfx"
#   $env:SIGN_PFX_PASSWORD = "<certificate-password>"
#   .\sign-windows.ps1
# Or pass arguments explicitly:
#   .\sign-windows.ps1 -Target ..\dist\examguard-agent.exe -PfxPath C:\path\to\codesign.pfx

param(
  [string]$Target = (Join-Path $PSScriptRoot "..\dist\examguard-agent.exe"),
  [string]$PfxPath = $env:SIGN_PFX_PATH,
  [string]$PfxPassword = $env:SIGN_PFX_PASSWORD,
  [string]$TimestampServer = "http://timestamp.digicert.com"
)

if (-not (Test-Path $Target)) {
  Write-Error "Target executable not found: $Target (run 'npm run build:exe' first)"
  exit 1
}

if (-not $PfxPath -or -not (Test-Path $PfxPath)) {
  Write-Error "Signing certificate (.pfx) not found. Set SIGN_PFX_PATH or pass -PfxPath."
  exit 1
}

$signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
if (-not $signtool) {
  $kitRoot = "C:\Program Files (x86)\Windows Kits\10\bin"
  if (Test-Path $kitRoot) {
    $signtool = Get-ChildItem -Path $kitRoot -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\' } |
      Sort-Object FullName -Descending |
      Select-Object -First 1 -ExpandProperty FullName
  }
}

if (-not $signtool) {
  Write-Error "signtool.exe not found. Install the Windows 10/11 SDK Signing Tools."
  exit 1
}

$args = @("sign", "/fd", "SHA256", "/f", $PfxPath, "/tr", $TimestampServer, "/td", "SHA256")
if ($PfxPassword) {
  $args += @("/p", $PfxPassword)
}
$args += $Target

& $signtool @args
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
Write-Host "Successfully signed $Target"
