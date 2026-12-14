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
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("circuitguard-skill-" + [guid]::NewGuid().ToString('N').Substring(0, 8))

try {
  Write-Host "[CircuitGuard Skill] Installing progressive SKILL.md + references/ -> $DestDir" -ForegroundColor Cyan
  New-Item -ItemType Directory -Force -Path $BaseDir | Out-Null

  if (Get-Command git -ErrorAction SilentlyContinue) {
    git clone --depth 1 --quiet $RepoUrl $TempDir
  } else {
    $ZipPath = "$TempDir.zip"
    Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/IUaena-CC/circuitguard-eda/archive/refs/heads/main.zip' -OutFile $ZipPath
    Expand-Archive -Path $ZipPath -DestinationPath $TempDir -Force
    $Extracted = Get-ChildItem -Directory $TempDir | Select-Object -First 1
    $TempDir = $Extracted.FullName
  }

  New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
  Copy-Item -Force (Join-Path $TempDir 'SKILL.md') (Join-Path $DestDir 'SKILL.md')
  $RefSrc = Join-Path $TempDir 'references'
  $RefDst = Join-Path $DestDir 'references'
  if (Test-Path $RefSrc) {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $RefDst
    Copy-Item -Recurse -Force $RefSrc $RefDst
  }

  Write-Host "[CircuitGuard Skill] Installed cleanly at: $DestDir" -ForegroundColor Green
  Write-Host "Tip: Set `$env:CIRCUITGUARD_SKILL_TARGET='codex' or 'agents' or 'local' before running to target another host."
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TempDir
}
