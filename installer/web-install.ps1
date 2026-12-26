# Downloads the Saral Player portable payload from the GitHub release and extracts it.
# Called by the NSIS web installer. Exits non-zero on any failure.
param(
  [Parameter(Mandatory = $true)][string]$ZipUrl,
  [Parameter(Mandatory = $true)][string]$Zip,
  [Parameter(Mandatory = $true)][string]$Dest
)
$ErrorActionPreference = 'Stop'
try {
  Write-Output "Downloading $ZipUrl"
  Invoke-WebRequest -Uri $ZipUrl -OutFile $Zip -UseBasicParsing
  $size = (Get-Item $Zip).Length
  if ($size -lt 100MB) { throw "Downloaded payload is too small ($size bytes) - the download did not complete" }
  Write-Output "Downloaded $([math]::Round($size / 1MB)) MB - extracting..."
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  Expand-Archive -Path $Zip -DestinationPath $Dest -Force
  Remove-Item $Zip -Force
  Write-Output "Installed to $Dest"
  exit 0
} catch {
  Write-Output ("WEB-INSTALL FAILED: " + $_.Exception.Message)
  exit 1
}
