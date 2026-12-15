param(
  [ValidateSet('claude', 'codex', 'agents', 'local')]
  [string]$Target = $(if ($env:CIRCUITGUARD_SKILL_TARGET) { $env:CIRCUITGUARD_SKILL_TARGET } else { 'claude' })
)

$ErrorActionPreference = 'Stop'
$RepoUrl = 'https://github.com/IUaena-CC/circuitguard-eda.git'

switch ($Target) {
  'claude' { $BaseDir = Join-Path $env:USERPROFILE '.claude\skills' }
  'codex'  { $BaseDir = Join-Path $env:USERPROFILE '.codex\skills' }
  'agents' { $BaseDir = Join-Path $env:USERPROFILE '.agents\skills' }
  'local'  { $BaseDir = Join-Path (Get-Location).Path '.agents\skills' }
}

$DestDir = Join-Path $BaseDir 'circuitguard'
$TempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("circuitguard-skill-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$SourceDir = $TempRoot
$ZipPath = $null

try {
  Write-Host "[CircuitGuard Skill] Installing progressive SKILL.md + references/ -> $DestDir" -ForegroundColor Cyan
  New-Item -ItemType Directory -Force -Path $BaseDir | Out-Null

  if (Get-Command git -ErrorAction SilentlyContinue) {
    git clone --depth 1 --quiet $RepoUrl $TempRoot
    if ($LASTEXITCODE -ne 0) {
      throw "git clone failed with exit code $LASTEXITCODE"
    }
  } else {
    $ZipPath = "$TempRoot.zip"
    Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/IUaena-CC/circuitguard-eda/archive/refs/heads/main.zip' -OutFile $ZipPath
    Expand-Archive -Path $ZipPath -DestinationPath $TempRoot -Force
    $Extracted = Get-ChildItem -Directory $TempRoot | Select-Object -First 1
    if (-not $Extracted) {
      throw 'Failed to extract archive contents for CircuitGuard Skill'
    }
    $SourceDir = $Extracted.FullName
  }

  New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
  Copy-Item -Force (Join-Path $SourceDir 'SKILL.md') (Join-Path $DestDir 'SKILL.md')
  $RefSrc = Join-Path $SourceDir 'references'
  $RefDst = Join-Path $DestDir 'references'
  if (Test-Path $RefSrc) {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $RefDst
    Copy-Item -Recurse -Force $RefSrc $RefDst
  }

  Write-Host "[CircuitGuard Skill] Installed cleanly at: $DestDir" -ForegroundColor Green
  Write-Host "Tip: Set `$env:CIRCUITGUARD_SKILL_TARGET='codex' or 'agents' or 'local' before running to target another host."
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TempRoot
  if ($ZipPath) {
    Remove-Item -Force -ErrorAction SilentlyContinue $ZipPath
  }
}
