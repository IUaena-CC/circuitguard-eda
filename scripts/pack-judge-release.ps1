#Requires -Version 5.1
<#
Final local judge-release packer. Run from repo root with PowerShell 5.1+ / 7+:
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/pack-judge-release.ps1 [-Version 0.2.5] [-EngineRev 89387b4] [-VideoDuration <MM:SS>] [-DemoVideoPath <mp4>] [-DemoSrtPath <srt>] [-DemoManifestPath <json>] [-QuantZipName benchmarks-quantitative-evidence.zip]
  (or pwsh scripts/pack-judge-release.ps1 ...)
Requires HEAD already committed and tracked files clean. Never overwrites outputs. Never pushes.

Output:
  tmp/CircuitGuard-<rev>/      staging dir (files == contents of the outer zip root)
  tmp/CircuitGuard-<rev>-RC.zip outer zip, files directly at zip root; source zip nested inside
#>
[CmdletBinding()]
param(
  [string]$Version = '0.2.5',
  [string]$EngineRev = '89387b4',
  [string]$OldRev = 'fc8e0d6',
  [string]$QuantZipName = 'benchmarks-quantitative-evidence.zip',
  [string]$VideoDuration = '',
  [string]$DemoVideoPath = '',
  [string]$DemoSrtPath = '',
  [string]$DemoManifestPath = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Write-Utf8File([string]$path, [string]$text, [bool]$bom) {
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($bom)))
}

function Fail($m) { throw "pack-judge-release: $m" }
function Need($p) { if (-not (Test-Path -LiteralPath $p)) { Fail "missing required input: $p" } }

function Test-WholeNumber($v) {
  return ($v -is [byte] -or $v -is [int16] -or $v -is [int32] -or $v -is [int64] -or $v -is [uint16] -or $v -is [uint32] -or $v -is [uint64])
}

function Assert-VideoDurationFormat([string]$raw, [string]$sourceLabel) {
  if ([string]::IsNullOrWhiteSpace($raw)) { Fail "${sourceLabel}: video duration must not be empty" }
  $trimmed = $raw.Trim()
  if ($trimmed -match '^(\d{2}):(\d{2})$') {
    $mm = [int]$Matches[1]
    $ss = [int]$Matches[2]
    if ($ss -ge 60) { Fail "${sourceLabel}: invalid video duration '$trimmed' (seconds must be < 60)" }
    if ($mm -eq 0 -and $ss -eq 0) { Fail "${sourceLabel}: video duration must be > 00:00" }
    return $trimmed
  }
  if ($trimmed -match '^(\d{2}):(\d{2}):(\d{2})$') {
    $hh = [int]$Matches[1]
    $mm = [int]$Matches[2]
    $ss = [int]$Matches[3]
    if ($mm -ge 60 -or $ss -ge 60) { Fail "${sourceLabel}: invalid video duration '$trimmed' (minutes/seconds must be < 60)" }
    if ($hh -eq 0 -and $mm -eq 0 -and $ss -eq 0) { Fail "${sourceLabel}: video duration must be > 00:00:00" }
    return $trimmed
  }
  Fail "${sourceLabel}: invalid video duration '$trimmed' (expected MM:SS or HH:MM:SS)"
}

function Format-DurationSeconds([double]$seconds, [string]$sourceLabel) {
  if ([double]::IsNaN($seconds) -or [double]::IsInfinity($seconds) -or $seconds -le 0) {
    Fail "${sourceLabel}: numeric durationSeconds must be > 0, got '$seconds'"
  }
  $totalSec = [int][Math]::Round($seconds)
  if ($totalSec -lt 1) { $totalSec = 1 }
  $hh = [int][Math]::Floor($totalSec / 3600)
  $rem = $totalSec % 3600
  $mm = [int][Math]::Floor($rem / 60)
  $ss = $rem % 60
  if ($hh -gt 0) {
    return ('{0:D2}:{1:D2}:{2:D2}' -f $hh, $mm, $ss)
  }
  return ('{0:D2}:{1:D2}' -f $mm, $ss)
}

function Resolve-ManifestDuration($manifestObj, [string]$manifestPath) {
  if ($null -eq $manifestObj) { return $null }
  $propNames = @($manifestObj.PSObject.Properties.Name)
  foreach ($key in 'durationDisplay','durationFormatted','durationText','videoDuration','duration') {
    if ($propNames -contains $key) {
      $val = $manifestObj.$key
      if ($val -is [string] -and -not [string]::IsNullOrWhiteSpace($val)) {
        return (Assert-VideoDurationFormat $val "demo manifest ($manifestPath).$key")
      }
      if ($val -is [int] -or $val -is [int64] -or $val -is [double] -or $val -is [decimal]) {
        return (Format-DurationSeconds ([double]$val) "demo manifest ($manifestPath).$key")
      }
    }
  }
  foreach ($numKey in 'durationSeconds','totalDurationSeconds','measuredDurationSeconds') {
    if ($propNames -contains $numKey -and $null -ne $manifestObj.$numKey) {
      return (Format-DurationSeconds ([double]$manifestObj.$numKey) "demo manifest ($manifestPath).$numKey")
    }
  }
  return $null
}

function Assert-StrictReport($path, $label) {
  try {
    $report = Get-Content -LiteralPath $path -Raw -Encoding utf8 | ConvertFrom-Json
  } catch {
    Fail "${label}: invalid JSON ($path): $_"
  }
  if (-not ($report.strict -is [bool]) -or -not $report.strict) { Fail "${label}: expected boolean strict=true ($path)" }
  if (-not ($report.passed -is [bool]) -or -not $report.passed) { Fail "${label}: expected boolean passed=true ($path)" }
}

function Assert-EvidenceSummary($sum, $engineRev, $providers) {
  if ($null -eq $sum) { Fail 'evidence summary is null' }
  if ($sum.revision -cne $engineRev) { Fail "summary revision '$($sum.revision)' != '$engineRev'" }

  $expectedCases = @($sum.expected)
  if ($expectedCases.Count -ne 7) { Fail "summary expected cases count=$($expectedCases.Count), expected 7" }
  $expectedUnique = @($expectedCases | Select-Object -Unique)
  if ($expectedUnique.Count -ne $expectedCases.Count) { Fail 'summary expected cases contain duplicates' }

  $rows = @($sum.results)
  if ($rows.Count -ne $providers.Count) { Fail "summary results count=$($rows.Count), expected $($providers.Count)" }
  $rowIds = @($rows | ForEach-Object { [string]$_.id } | Sort-Object)
  $expectedProviderIds = @($providers | Sort-Object)
  if (($rowIds -join ',') -cne ($expectedProviderIds -join ',')) {
    Fail "summary results providers mismatch: $($rowIds -join ',')"
  }

  $expectedTotal = $providers.Count * $expectedCases.Count
  if (-not (Test-WholeNumber $sum.total) -or [int64]$sum.total -ne $expectedTotal) {
    Fail "summary total=$($sum.total), expected $expectedTotal"
  }
  foreach ($field in 'firstPass','passed','complete') {
    if (-not (Test-WholeNumber $sum.$field)) { Fail "summary $field must be an integer, got '$($sum.$field)'" }
  }

  [int64]$computedFirstPass = 0
  [int64]$computedPassed = 0
  [int64]$computedComplete = 0
  foreach ($row in $rows) {
    if (-not ($row.blocked -is [bool])) { Fail "summary row '$($row.id)' blocked must be boolean" }
    foreach ($f in 'firstPass','recovered','passed') {
      if (-not (Test-WholeNumber $row.$f)) { Fail "summary row '$($row.id)' $f must be an integer" }
    }
    if ([int64]$row.firstPass -lt 0 -or [int64]$row.recovered -lt 0) {
      Fail "summary row '$($row.id)' has negative case count"
    }
    if ([int64]$row.passed -ne ([int64]$row.firstPass + [int64]$row.recovered)) {
      Fail "summary row '$($row.id)' passed=$($row.passed) != firstPass($($row.firstPass)) + recovered($($row.recovered))"
    }
    if ([int64]$row.passed -gt $expectedCases.Count) {
      Fail "summary row '$($row.id)' passed=$($row.passed) exceeds $($expectedCases.Count)"
    }
    if ($row.blocked) {
      if ([int64]$row.firstPass -ne 0 -or [int64]$row.recovered -ne 0 -or [int64]$row.passed -ne 0) {
        Fail "summary row '$($row.id)' is blocked and must have 0/0/0 counts"
      }
    }
    $computedFirstPass += [int64]$row.firstPass
    $computedPassed += [int64]$row.passed
    if (-not $row.blocked -and [int64]$row.passed -eq $expectedCases.Count) {
      $computedComplete += 1
    }
  }

  if ([int64]$sum.firstPass -ne $computedFirstPass) {
    Fail "summary firstPass=$($sum.firstPass) != computed $computedFirstPass from results"
  }
  if ([int64]$sum.passed -ne $computedPassed) {
    Fail "summary passed=$($sum.passed) != computed $computedPassed from results"
  }
  if ([int64]$sum.complete -ne $computedComplete) {
    Fail "summary complete=$($sum.complete) != computed $computedComplete from results"
  }
  if ([int64]$sum.complete -lt 10) {
    Fail "summary complete=$($sum.complete), expected at least 10 complete vendors (passed=$($sum.passed)/$($sum.total))"
  }
  if ([int64]$sum.passed -lt ([int64]$sum.complete * $expectedCases.Count) -or [int64]$sum.passed -gt [int64]$sum.total) {
    Fail "summary passed=$($sum.passed) out of valid range [$($sum.complete * $expectedCases.Count), $($sum.total)]"
  }
}

if ($EngineRev -notmatch '^[0-9a-fA-F]{7,40}$') { Fail "invalid EngineRev '$EngineRev': expected 7-40 hex git commit SHA" }
if ($OldRev -notmatch '^[0-9a-fA-F]{7,40}$') { Fail "invalid OldRev '$OldRev': expected 7-40 hex git commit SHA" }

$root = (Get-Location).Path
Need (Join-Path $root '.git')
Need (Join-Path $root 'scripts/check-release-evidence.mjs')

# --- git state ---
$dirty = git status --porcelain --untracked-files=no
if ($LASTEXITCODE -ne 0) { Fail 'git status failed' }
if ($dirty) { Fail "tracked files not clean:`n$($dirty -join "`n")" }
$rev = (git rev-parse --short=7 HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or -not $rev) { Fail 'cannot resolve HEAD' }

$outDir = Join-Path $root "tmp/CircuitGuard-$rev"
$outZip = "$outDir-RC.zip"
if (Test-Path -LiteralPath $outDir) { Fail "output dir exists, refusing to overwrite: $outDir" }
if (Test-Path -LiteralPath $outZip) { Fail "output zip exists, refusing to overwrite: $outZip" }

# --- inputs ---
$judge = Join-Path $root 'tmp/judge'
$tmpMap = [ordered]@{
  'final-025.eext'            = "circuitguard-eda-assistant-$Version.eext"
  'final-full.log'            = 'final-full.log'
  'final-offline.log'         = 'final-offline.log'
  'clean-preflight-after.log' = 'clean-preflight-after.log'
}
foreach ($k in $tmpMap.Keys) { Need (Join-Path $judge $k) }

$demoVideoLeaf    = "CircuitGuard-$Version.mp4"
$demoSrtLeaf      = "CircuitGuard-$Version.srt"
$demoManifestLeaf = "CircuitGuard-$Version-demo-manifest.json"

$demoVideoSrc = if ([string]::IsNullOrWhiteSpace($DemoVideoPath)) { Join-Path $judge 'demo.mp4' } else { $DemoVideoPath }
$demoSrtSrc   = if ([string]::IsNullOrWhiteSpace($DemoSrtPath))   { Join-Path $judge 'demo.srt' } else { $DemoSrtPath }
Need $demoVideoSrc; Need $demoSrtSrc
if (-not (Test-Path -LiteralPath $demoVideoSrc -PathType Leaf) -or (Get-Item -LiteralPath $demoVideoSrc).Length -le 0) {
  Fail "demo video missing or empty: $demoVideoSrc"
}
if (-not (Test-Path -LiteralPath $demoSrtSrc -PathType Leaf) -or (Get-Item -LiteralPath $demoSrtSrc).Length -le 0) {
  Fail "demo subtitle missing or empty: $demoSrtSrc"
}

$committedMediaPath = Join-Path $root 'docs/reports/demo-025-media.json'
Need $committedMediaPath
$demoManifestSrc = if ([string]::IsNullOrWhiteSpace($DemoManifestPath)) { $committedMediaPath } else { $DemoManifestPath }
Need $demoManifestSrc
try {
  $demoManifestObj = Get-Content -LiteralPath $demoManifestSrc -Raw -Encoding utf8 | ConvertFrom-Json
  $committedMediaObj = Get-Content -LiteralPath $committedMediaPath -Raw -Encoding utf8 | ConvertFrom-Json
} catch {
  Fail "invalid media manifest: $_"
}

$resolvedVideoDuration = Resolve-ManifestDuration $demoManifestObj $demoManifestSrc
if ([string]::IsNullOrWhiteSpace($resolvedVideoDuration)) { Fail 'demo manifest requires the measured duration' }
$committedDuration = Resolve-ManifestDuration $committedMediaObj $committedMediaPath
if ($resolvedVideoDuration -cne $committedDuration) { Fail 'demo manifest duration differs from committed media evidence' }
if ($PSBoundParameters.ContainsKey('VideoDuration')) {
  $explicitDuration = Assert-VideoDurationFormat $VideoDuration '-VideoDuration'
  if ($explicitDuration -cne $resolvedVideoDuration) { Fail 'explicit video duration differs from the measured manifest duration' }
}

foreach ($artifact in @(
  @{ Label = 'video'; Path = $demoVideoSrc; Actual = $demoManifestObj.output.video; Committed = $committedMediaObj.output.video },
  @{ Label = 'subtitle'; Path = $demoSrtSrc; Actual = $demoManifestObj.output.subtitlesSrt; Committed = $committedMediaObj.output.subtitlesSrt }
)) {
  $hash = (Get-FileHash -LiteralPath $artifact.Path -Algorithm SHA256).Hash.ToLowerInvariant()
  $size = (Get-Item -LiteralPath $artifact.Path).Length
  if ($hash -cne $artifact.Actual.sha256 -or $size -ne $artifact.Actual.bytes) {
    Fail "demo $($artifact.Label) does not match the supplied media manifest"
  }
  if ($artifact.Actual.sha256 -cne $artifact.Committed.sha256 -or $artifact.Actual.bytes -ne $artifact.Committed.bytes) {
    Fail "demo $($artifact.Label) does not match the committed media evidence"
  }
}
if ($demoManifestObj.verification.outputDecodeVerified -ne $true -or $demoManifestObj.verification.blackScreenCheck.passed -ne $true) {
  Fail 'demo manifest must record successful decode and black-screen verification'
}

$extensionEvidencePath = Join-Path $root 'docs/reports/eext-repro-evidence.json'
Need $extensionEvidencePath
$extensionEvidence = Get-Content -LiteralPath $extensionEvidencePath -Raw -Encoding utf8 | ConvertFrom-Json
$extensionHash = (Get-FileHash -LiteralPath (Join-Path $judge 'final-025.eext') -Algorithm SHA256).Hash.ToLowerInvariant()
if ($extensionHash -cne $extensionEvidence.canonicalSha256 -or $extensionEvidence.canonicalEqualsIndependentUnpacked -ne $true) {
  Fail 'packaged extension does not match the reproducible-build evidence'
}

Write-Host "Demo media: video=$demoVideoLeaf, srt=$demoSrtLeaf, duration=$resolvedVideoDuration, manifest=$(if ($demoManifestSrc) { $demoManifestLeaf } else { 'none' })"
$rootDocs = @('README.md')
$activeStrictRel = "reports/strict-$EngineRev.json"
$docs = @(
  'JUDGE_REVIEW.md',
  'FINAL_REVIEW.md',
  'FINAL_JUDGE_ACCEPTANCE.md',
  'VIDEO_DESCRIPTION.txt',
  'DEMO_VIDEO_SCRIPT.md',
  'DEMO_RECORDING_025.md',
  'reports/demo-025-live.json',
  'reports/demo-025-media.json',
  'reports/eext-repro-evidence.json',
  'QUANTITATIVE_VALIDATION.md',
  'M4_MICRO_TRACE.md',
  'HOST_INTEGRATION_025.md',
  'ACCEPTANCE.md',
  'STABILITY_025.md',
  'reports/cases-d189f59.json',
  'reports/judge-agent-d189f59.json',
  'reports/strict-93d9f89.json',
  'reports/strict-8a63201.json',
  'reports/strict-025-quant.json'
)
$historicalStrictRevs = @('93d9f89', '8a63201')
if ($historicalStrictRevs -inotcontains $EngineRev) {
  $docs += $activeStrictRel
}
foreach ($f in $rootDocs) {
  $p = Join-Path $root $f
  Need $p
  if (-not (Test-Path -LiteralPath $p -PathType Leaf) -or (Get-Item -LiteralPath $p).Length -le 0) { Fail "required file missing or empty: $p" }
}
foreach ($f in $docs) {
  $p = Join-Path $root "docs/$f"
  Need $p
  if (-not (Test-Path -LiteralPath $p -PathType Leaf) -or (Get-Item -LiteralPath $p).Length -le 0) { Fail "required doc missing or empty: $p" }
}
$docLeafNames = @($rootDocs | ForEach-Object { Split-Path -Leaf $_ }) + @($docs | ForEach-Object { Split-Path -Leaf $_ })
$dupDocs = @($docLeafNames | Group-Object | Where-Object { $_.Count -gt 1 })
if ($dupDocs.Count -gt 0) { Fail "duplicate staged doc filename: $($dupDocs[0].Name)" }

$oldZip = Join-Path $root "tmp/CircuitGuard-$OldRev/M5-Case01-Case04.zip"
Need $oldZip
$oldZipName = Split-Path -Leaf $oldZip

# Validate quantitative evidence zip filename and directory (never overwrite existing release zips)
if ([string]::IsNullOrWhiteSpace($QuantZipName)) { Fail 'QuantZipName must not be empty' }
if ($QuantZipName -ne $QuantZipName.Trim()) { Fail "QuantZipName must not have leading or trailing whitespace: '$QuantZipName'" }
if ($QuantZipName -ne [IO.Path]::GetFileName($QuantZipName) -or $QuantZipName -match '[\\/]' -or $QuantZipName -in '.','..' -or $QuantZipName.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0) {
  Fail "QuantZipName must be a plain file name without path separators or invalid characters: $QuantZipName"
}
if ($QuantZipName -notmatch '\.zip$') { Fail "QuantZipName must end with .zip: $QuantZipName" }
$reservedNames = @(
  $tmpMap.Values
  $demoVideoLeaf
  $demoSrtLeaf
  $demoManifestLeaf
  $docLeafNames
  $oldZipName
  "CircuitGuard-$rev-source.zip"
  "benchmarks-$EngineRev-evidence.zip"
  'judge025-screenshots.zip'
  'evidence-summary.json'
  '说明.txt'
  'SHA256SUMS.txt'
)
if ($reservedNames -contains $QuantZipName) {
  Fail "QuantZipName collides with an existing release file (refusing to overwrite): $QuantZipName"
}

$benchDir = Join-Path $root "benchmarks/$EngineRev"
$quantDir = Join-Path $root 'benchmarks/quantitative'
$shotDir  = Join-Path $root 'docs/assets/judge025'
Need $benchDir; Need $quantDir; Need $shotDir
if (-not (Test-Path -LiteralPath $quantDir -PathType Container)) { Fail "quantitative evidence path is not a directory: $quantDir" }
$quantFiles = @(Get-ChildItem -LiteralPath $quantDir -Recurse -File -Force)
if ($quantFiles.Count -eq 0) { Fail "quantitative evidence directory is empty: $quantDir" }
$quantEnv = @($quantFiles | Where-Object { $_.Name -match '^\.env(\.|$)' -and $_.Name -notmatch '\.(example|sample|template)$' })
if ($quantEnv.Count -gt 0) { Fail ".env found in quantitative evidence directory: $($quantEnv[0].FullName)" }
$quantRequired = 'm1-result.json','m2-result.json','m3-result.json','m4-result.json','a1-toolset.json','a1-hosts.json'

$providers = 'anthropic','deepseek','gemini','hunyuan','kimi','minimax','openai','qwen','stepfun','xai','xiaomi','zhipu'

# Validate strict report for the target EngineRev and real release evidence BEFORE creating staging output.
Assert-StrictReport (Join-Path $root "docs/$activeStrictRel") "docs/$activeStrictRel"
$rawSummary = node scripts/check-release-evidence.mjs --root $benchDir --revision $EngineRev
if ($LASTEXITCODE -ne 0) { Fail 'check-release-evidence failed' }
$sum = ($rawSummary -join "`n") | ConvertFrom-Json
Assert-EvidenceSummary -Sum $sum -EngineRev $EngineRev -Providers $providers
$blockedVendors = @($sum.results | Where-Object { $_.blocked } | ForEach-Object { [string]$_.id })
Write-Host "Evidence summary ($EngineRev): firstPass=$($sum.firstPass)/$($sum.total), passed=$($sum.passed)/$($sum.total), complete=$($sum.complete)/$($sum.results.Count), blocked=$($blockedVendors.Count)"

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
function ZipEntries($p) {
  $z = [IO.Compression.ZipFile]::OpenRead($p)
  try {
    @($z.Entries | Where-Object { $_.Name -ne '' } | ForEach-Object {
      [pscustomobject]@{
        Path   = ($_.FullName -replace '\\','/')
        Name   = $_.Name
        Length = $_.Length
      }
    })
  } finally { $z.Dispose() }
}
function ZipNames($p) {
  @(ZipEntries $p | ForEach-Object { $_.Path })
}

# Parse node:test summary lines ("ℹ tests N", "ℹ pass N", "ℹ fail N", "ℹ skipped N").
function Get-TestStats($path, $label) {
  $acc = @{ tests = @(); pass = @(); fail = @(); skipped = @() }
  $infoChar = [char]0x2139
  foreach ($line in (Get-Content -LiteralPath $path -Encoding utf8)) {
    if ($line -match "^\s*$infoChar\s+(tests|pass|fail|skipped)\s+(\d+)\s*$") { $acc[$Matches[1]] += [int]$Matches[2] }
  }
  $n = $acc.tests.Count
  if ($n -lt 1) { Fail "$label has no 'ℹ tests N' summary line" }
  foreach ($k in 'pass','fail','skipped') {
    if ($acc[$k].Count -ne $n) { Fail "${label}: '$k' lines ($($acc[$k].Count)) != 'tests' lines ($n)" }
  }
  $t = ($acc.tests | Measure-Object -Sum).Sum
  $p = ($acc.pass | Measure-Object -Sum).Sum
  $f = ($acc.fail | Measure-Object -Sum).Sum
  $s = ($acc.skipped | Measure-Object -Sum).Sum
  if ($t -lt 1) { Fail "${label}: tests total is 0" }
  if ($p -ne $t) { Fail "${label}: pass ($p) != tests ($t)" }
  if ($f -ne 0) { Fail "${label}: fail = $f" }
  if ($s -ne 0) { Fail "${label}: skipped = $s" }
  [pscustomobject]@{ Label = $label; Groups = $n; Tests = $t; Pass = $p; Fail = $f; Skipped = $s }
}

New-Item -ItemType Directory -Path $outDir | Out-Null
try {
  # source archive (nested)
  $srcZip = Join-Path $outDir "CircuitGuard-$rev-source.zip"
  if (Test-Path -LiteralPath $srcZip) { Fail "output zip exists, refusing to overwrite: $srcZip" }
  git archive --format=zip --prefix=circuitguard-eda/ -o $srcZip HEAD
  if ($LASTEXITCODE -ne 0) { Fail 'git archive failed' }

  # verify source archive itself contains all required docs/reports (catches untracked or export-ignored files)
  $srcNames = @(ZipNames $srcZip)
  if ($srcNames.Count -eq 0) { Fail 'source zip empty' }
  if ($srcNames | Where-Object { $_ -notlike 'circuitguard-eda/*' }) { Fail 'source zip has entries outside circuitguard-eda/' }
  $srcRequired = @($rootDocs | ForEach-Object { "circuitguard-eda/$_" }) + @($docs | ForEach-Object { "circuitguard-eda/docs/$_" })
  foreach ($reqPath in $srcRequired) {
    if ($srcNames -cnotcontains $reqPath) { Fail "source zip missing required report/doc (ensure committed in HEAD): $reqPath" }
  }
  if (@($srcNames | Where-Object { $_ -like 'circuitguard-eda/benchmarks/quantitative/*' }).Count -eq 0) {
    Write-Warning "source zip does not contain benchmarks/quantitative/; quantitative evidence is packaged in $QuantZipName"
  }

  foreach ($k in $tmpMap.Keys) { Copy-Item -LiteralPath (Join-Path $judge $k) -Destination (Join-Path $outDir $tmpMap[$k]) }
  Copy-Item -LiteralPath $demoVideoSrc -Destination (Join-Path $outDir $demoVideoLeaf)
  Copy-Item -LiteralPath $demoSrtSrc   -Destination (Join-Path $outDir $demoSrtLeaf)
  if (-not [string]::IsNullOrWhiteSpace($demoManifestSrc)) {
    Copy-Item -LiteralPath $demoManifestSrc -Destination (Join-Path $outDir $demoManifestLeaf)
  }
  foreach ($f in $rootDocs) { Copy-Item -LiteralPath (Join-Path $root $f) -Destination $outDir }
  foreach ($f in $docs) { Copy-Item -LiteralPath (Join-Path $root "docs/$f") -Destination $outDir }
  $oldZipOut = Join-Path $outDir $oldZipName
  if (Test-Path -LiteralPath $oldZipOut) { Fail "output zip exists, refusing to overwrite: $oldZipOut" }
  Copy-Item -LiteralPath $oldZip -Destination $oldZipOut

  $benchZip = Join-Path $outDir "benchmarks-$EngineRev-evidence.zip"
  $quantZip = Join-Path $outDir $QuantZipName
  $shotZip  = Join-Path $outDir 'judge025-screenshots.zip'
  foreach ($outCandidate in $benchZip, $quantZip, $shotZip) {
    if (Test-Path -LiteralPath $outCandidate) { Fail "output zip exists, refusing to overwrite: $outCandidate" }
  }
  Compress-Archive -Path (Join-Path $benchDir '*') -DestinationPath $benchZip
  Compress-Archive -Path (Join-Path $quantDir '*') -DestinationPath $quantZip
  Compress-Archive -Path (Join-Path $shotDir '*')  -DestinationPath $shotZip

  # quantitative evidence zip: non-empty and must contain all required result/host/toolset JSON files
  if (-not (Test-Path -LiteralPath $quantZip -PathType Leaf) -or (Get-Item -LiteralPath $quantZip).Length -le 0) {
    Fail "quantitative evidence zip missing or empty: $quantZip"
  }
  $quantZipEntries = @(ZipEntries $quantZip)
  if ($quantZipEntries.Count -eq 0) { Fail "quantitative evidence zip has no file entries: $quantZip" }
  foreach ($req in $quantRequired) {
    $found = @($quantZipEntries | Where-Object { $_.Name -ceq $req })
    if ($found.Count -eq 0) { Fail "quantitative evidence zip missing required file: $req" }
    if (@($found | Where-Object { $_.Length -le 0 }).Count -gt 0) { Fail "quantitative evidence zip has empty required file: $req" }
  }
  Write-Host "Quantitative zip: $QuantZipName ($($quantZipEntries.Count) files, required JSON verified)"

  # evidence zip: exactly 12 first/*.json matching the 12 providers
  $firstNames = @(ZipNames $benchZip | Where-Object { $_ -match '^first/[^/]+\.json$' })
  if ($firstNames.Count -ne 12) { Fail "evidence zip has $($firstNames.Count) first/*.json, expected exactly 12" }
  $ids = @($firstNames | ForEach-Object { ($_ -replace '^first/','' -replace '\.json$','') } | Sort-Object)
  if (($ids -join ',') -ne (($providers | Sort-Object) -join ',')) { Fail "first/*.json providers mismatch: $($ids -join ',')" }

  # evidence summary (JSON) already verified from check-release-evidence before staging
  $summaryPath = Join-Path $outDir 'evidence-summary.json'
  Write-Utf8File $summaryPath ((@($rawSummary) -join "`n") + "`n") $false
  $retestNames = @(ZipNames $benchZip | Where-Object { $_ -match '^retest/[^/]+\.json$' })
  $phaseText = if ($retestNames.Count -gt 0) { "12 家 first/*.json + $($retestNames.Count) 家 retest/*.json" } else { '12 家 first/*.json（无 retest/*.json）' }
  $blockedText = if ($blockedVendors.Count -gt 0) { "被 HTTP 403 阻断（不计为通过）：$($blockedVendors -join '、')" } else { '无 HTTP 403 阻断厂商' }
  $isHistoricalRev = ($historicalStrictRevs -icontains $EngineRev)
  $benchLabel = if ($isHistoricalRev) { '历史多模型评测证据' } else { '本轮多模型评测证据' }
  $strictListText = if (-not $isHistoricalRev) {
    "strict-$EngineRev.json（本轮）、strict-93d9f89.json（历史基线）、strict-8a63201.json（早期历史基线）、strict-025-quant.json（量化证据）"
  } elseif ($EngineRev -ieq '93d9f89') {
    'strict-93d9f89.json（所选历史基线）、strict-8a63201.json（早期历史基线）、strict-025-quant.json（量化证据）'
  } else {
    'strict-8a63201.json（所选历史基线）、strict-93d9f89.json（历史基线）、strict-025-quant.json（量化证据）'
  }
  $otherReportsText = if (-not $isHistoricalRev) {
    "strict-$EngineRev.json、strict-93d9f89.json、strict-8a63201.json、strict-025-quant.json"
  } else {
    'strict-93d9f89.json、strict-8a63201.json、strict-025-quant.json'
  }
  $releaseRevProp = $committedMediaObj.PSObject.Properties['releaseRevision']
  $demoReleaseRev = if ($null -ne $releaseRevProp -and $null -ne $releaseRevProp.Value -and -not [string]::IsNullOrWhiteSpace([string]$releaseRevProp.Value)) {
    ([string]$releaseRevProp.Value).Trim()
  } else {
    '93d9f89'
  }
  $engineEvidenceRevProp = $committedMediaObj.PSObject.Properties['engineEvidenceRevision']
  $demoEngineEvidenceRev = if ($null -ne $engineEvidenceRevProp -and $null -ne $engineEvidenceRevProp.Value -and -not [string]::IsNullOrWhiteSpace([string]$engineEvidenceRevProp.Value)) {
    ([string]$engineEvidenceRevProp.Value).Trim()
  } else {
    '93d9f89'
  }
  $demoDiffersFromEngineRev = ($demoEngineEvidenceRev -ine $EngineRev)
  $demoProvenanceText = if ($demoDiffersFromEngineRev) {
    "演示视频 $demoVideoLeaf 实录版本为 ${demoReleaseRev}（片内模型证据版本 ${demoEngineEvidenceRev}，与本包所选模型证据 ${EngineRev} 不同，不跨版本混计）"
  } else {
    "演示视频 $demoVideoLeaf 实录版本为 ${demoReleaseRev}（片内模型证据版本 ${demoEngineEvidenceRev}，与本包所选模型证据 ${EngineRev} 一致）"
  }
  $provenanceNote = if ($EngineRev -ieq '8a63201') {
    "- xAI 完整重跑的结果计入 $($sum.passed)/$($sum.total) 总成绩；${demoProvenanceText}。"
  } elseif ($EngineRev -ieq '93d9f89') {
    "- 本包所选 93d9f89 评测来源与调度记录以 benchmarks-93d9f89-evidence.zip 内说明及 evidence-summary.json 为准；${demoProvenanceText}；历史 8a63201（70/84、10 家完整）及旧包 $oldZipName 均保留未覆盖。"
  } else {
    "- 本轮评测来源与重试记录以 benchmarks-$EngineRev-evidence.zip 内说明及 evidence-summary.json 为准；${demoProvenanceText}；历史 93d9f89（70/84、10 家完整）、历史 8a63201（70/84、10 家完整）及旧包 $oldZipName 均单独保留未覆盖、不跨版本混计。"
  }
  $videoScopeNote = if ($demoDiffersFromEngineRev) {
    "（演示版本 ${demoReleaseRev}，片内模型证据 ${demoEngineEvidenceRev}；本包所选模型证据为 ${EngineRev}，两者版本不同）"
  } else {
    "（演示版本 ${demoReleaseRev}，片内模型证据 ${demoEngineEvidenceRev}）"
  }

  # test statistics (parsed from real lines, nothing hardcoded)
  $statFull = Get-TestStats (Join-Path $outDir 'final-full.log') 'final-full.log'
  $statOff  = Get-TestStats (Join-Path $outDir 'final-offline.log') 'final-offline.log'
  $statFull, $statOff | Format-Table | Out-String | Write-Host

  $demoManifestNote = if (-not [string]::IsNullOrWhiteSpace($demoManifestSrc)) { "，录制清单 $demoManifestLeaf" } else { '' }

  # 说明.txt
  $readmeText = @"
CircuitGuard EDA $Version 评审包（源码版本 ${rev}）

【安装 / 使用顺序】
1. 先解压最外层的 CircuitGuard-$rev-RC.zip，得到本说明和各项材料。
2. 再解压里面的 CircuitGuard-$rev-source.zip，会得到 circuitguard-eda 文件夹。
3. 进入 circuitguard-eda 目录，执行纯离线自检与三例无密钥审计（无需 EDA 或模型密钥；PowerShell 5.1 / cmd / bash 均请逐行执行）：
     npm ci
     npm run typecheck
     npm run preflight
     node scripts/check-release-evidence.mjs
     npm run test:offline
     node bin/circuitguard.mjs audit examples/01_ldo_dcdc_overvoltage --json
     node bin/circuitguard.mjs audit examples/04_clean_reference_board --json
     node bin/circuitguard.mjs audit examples/05b_unknown_part_offline --json
     node bin/circuitguard.mjs fix examples/01_ldo_dcdc_overvoltage --dry-run
   启动嘉立创 EDA 后可运行 npm run verify:strict 与 npm run verify-cases。
4. 在源码目录运行 npm run serve。嘉立创 EDA 专业版：高级 → 扩展管理器 → 导入，选择外层根目录的 circuitguard-eda-assistant-$Version.eext（也可在源码目录运行 npm run build:ext 从源码重建），已安装 → 配置 → 允许外部交互。将 examples/ 下样例复制到临时目录（勿原位修改 examples/）并打开副本图页后，从 CircuitGuard 菜单打开小窗。模型和报价需自备凭据，详见源码 README.md。
5. 演示视频：$demoVideoLeaf（实测时长 $resolvedVideoDuration）${videoScopeNote}，字幕 $demoSrtLeaf${demoManifestNote}；完整分镜与媒体清单见 DEMO_RECORDING_025.md、DEMO_VIDEO_SCRIPT.md、demo-025-live.json、demo-025-media.json。

【版本与证据说明】
- 版本 ${Version}，视频 ${resolvedVideoDuration}${demoManifestNote}。
- 核心文档与验收报告（外层根目录所附 Markdown 为平铺快速预览副本；如需点击文内相对链接、查看附图或跳转原始 JSON/基准日志，请打开已解压源码目录 circuitguard-eda/ 下的对应文件）：
  - README.md（对应源码根目录 circuitguard-eda/README.md）
  - ACCEPTANCE.md（对应源码 circuitguard-eda/docs/ACCEPTANCE.md）
  - STABILITY_025.md（对应源码 circuitguard-eda/docs/STABILITY_025.md，含 6fae197 封版覆盖安装后的小窗 DeepSeek 只读在线对话、嘉立创开放平台绿油/白油对照实时询价与 SMT 库存核验、Case-01 四文件 SHA-256 一致及 26/26 专项回归；金额与库存为实测当时返回值，在线对话与报价需自备凭据，仅查询未下单）
  - DEMO_RECORDING_025.md、DEMO_VIDEO_SCRIPT.md、VIDEO_DESCRIPTION.txt、demo-025-live.json、demo-025-media.json（对应源码 circuitguard-eda/docs/ 及 docs/reports/）
  - eext-repro-evidence.json（本次规范换行后可复现扩展 SHA-256 与旧实装逐条等价对照）
  - QUANTITATIVE_VALIDATION.md（对应源码 circuitguard-eda/docs/QUANTITATIVE_VALIDATION.md）
  - M4_MICRO_TRACE.md（对应源码 circuitguard-eda/docs/M4_MICRO_TRACE.md）
  - HOST_INTEGRATION_025.md（对应源码 circuitguard-eda/docs/HOST_INTEGRATION_025.md）
  - 其他随包文档与报告：JUDGE_REVIEW.md、FINAL_REVIEW.md、FINAL_JUDGE_ACCEPTANCE.md、cases-d189f59.json、judge-agent-d189f59.json、$otherReportsText。
- 本轮独立量化与多宿主复验证据：$QuantZipName（来自 benchmarks/quantitative/ 整目录，打包已校验非空且包含 m1-result.json、m2-result.json、m3-result.json、m4-result.json、a1-toolset.json、a1-hosts.json）。
- 重要口径：本轮复验证据的实际状态、通过/未通过/阻断项及适用边界，请以 QUANTITATIVE_VALIDATION.md 与 HOST_INTEGRATION_025.md 两个新增报告为准；本说明不预设通过。
- ${benchLabel}：benchmarks-$EngineRev-evidence.zip（对应提交 ${EngineRev}，${phaseText}），首轮 $($sum.firstPass)/$($sum.total)、总计 $($sum.passed)/$($sum.total)、完整通过 $($sum.complete)/$($sum.results.Count) 家（门禁要求总数 84 且至少 10 家完整）；汇总见 evidence-summary.json 与 ${strictListText}。
$provenanceNote
- ${blockedText}。
- 独立源码 ZIP 支持预检（见 clean-preflight-after.log）。
- 此前真机记录：$oldZipName（来自 ${OldRev}，已保留未覆盖）。
- 测试日志：final-full.log、final-offline.log。
- 截图：judge025-screenshots.zip（d189f59 0.2.5 小窗验收截图）；最新实录双画布 PNG 位于源码包 circuitguard-eda/docs/assets/demo025/。
- 本包仅为本地打包，未推送到远程。
- 完整性校验：SHA256SUMS.txt。
"@
  Write-Utf8File (Join-Path $outDir '说明.txt') ($readmeText + "`r`n") $true

  # SHA256SUMS (all staged files except itself)
  $sumFile = Join-Path $outDir 'SHA256SUMS.txt'
  $staged = @(Get-ChildItem -LiteralPath $outDir -File | Where-Object { $_.Name -ne 'SHA256SUMS.txt' } | Sort-Object Name)
  $sumLines = @($staged | ForEach-Object {
    '{0}  {1}' -f (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLower(), $_.Name
  })
  Write-Utf8File $sumFile (($sumLines -join "`r`n") + "`r`n") $false

  # inner zip checks
  foreach ($z in $srcZip, $benchZip, $shotZip, $quantZip, $oldZipOut) {
    $names = @(ZipNames $z)
    if ($names.Count -eq 0) { Fail "empty zip: $z" }
    if ($names | Where-Object { $_ -match '(^|/)\.env(\.|$)' -and $_ -notmatch '\.(example|sample|template)$' }) { Fail ".env found in $z" }
  }

  # final outer zip: files at root
  $items = @(Get-ChildItem -LiteralPath $outDir -File | Sort-Object Name)
  if (@(Get-ChildItem -LiteralPath $outDir -Directory).Count -ne 0) { Fail 'unexpected subdirectory in staging' }
  $zfOut = [IO.Compression.ZipFile]::Open($outZip, [IO.Compression.ZipArchiveMode]::Create, [System.Text.Encoding]::UTF8)
  try {
    foreach ($item in $items) {
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zfOut, $item.FullName, $item.Name, [IO.Compression.CompressionLevel]::Optimal)
    }
  } finally {
    $zfOut.Dispose()
  }

  # verify outer zip: entry count, required files directly at root, per-entry SHA256 vs SHA256SUMS, no .env
  $outerNames = @(ZipNames $outZip)
  if ($outerNames.Count -ne $items.Count) { Fail "outer zip has $($outerNames.Count) entries, expected $($items.Count)" }
  if ($outerNames | Where-Object { $_ -match '/' }) { Fail 'outer zip has nested paths; files must be at root' }
  if ($outerNames | Where-Object { $_ -match '^\.env' }) { Fail '.env in outer zip' }
  $outerRequired = @(
    $tmpMap.Values
    $demoVideoLeaf
    $demoSrtLeaf
    $docLeafNames
    $QuantZipName
    $oldZipName
    "benchmarks-$EngineRev-evidence.zip"
    'judge025-screenshots.zip'
    "CircuitGuard-$rev-source.zip"
    'evidence-summary.json'
    '说明.txt'
    'SHA256SUMS.txt'
  )
  if (-not [string]::IsNullOrWhiteSpace($demoManifestSrc)) {
    $outerRequired += $demoManifestLeaf
  }
  foreach ($reqName in $outerRequired) {
    if ($outerNames -cnotcontains $reqName) { Fail "outer zip missing required entry: $reqName" }
  }
  $expect = @{}
  foreach ($l in (Get-Content -LiteralPath $sumFile -Encoding utf8)) { $h, $n = $l -split '  ', 2; $expect[$n] = $h }
  if ($expect.Count -ne $items.Count - 1) { Fail "SHA256SUMS lists $($expect.Count) files, expected $($items.Count - 1)" }
  $zf = [IO.Compression.ZipFile]::OpenRead($outZip)
  try {
    foreach ($e in $zf.Entries) {
      if ($e.Name -eq 'SHA256SUMS.txt') { continue }
      if (-not $expect.ContainsKey($e.Name)) { Fail "outer zip entry not in SHA256SUMS: $($e.Name)" }
      $s = $e.Open()
      try { $h = (Get-FileHash -InputStream $s -Algorithm SHA256).Hash.ToLower() } finally { $s.Dispose() }
      if ($h -ne $expect[$e.Name]) { Fail "outer zip SHA256 mismatch: $($e.Name)" }
    }
  } finally { $zf.Dispose() }

  Write-Host "OK ($($outerNames.Count) files, all SHA256 verified, no .env)"
  Write-Host "  $outDir"
  Write-Host "  $outZip"
}
catch {
  Write-Error $_
  Write-Warning "Partial output left at $outDir (and possibly $outZip) for inspection; script never deletes."
  exit 1
}
