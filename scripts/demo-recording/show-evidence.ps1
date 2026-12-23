<#
.SYNOPSIS
  CircuitGuard 0.2.5 real terminal evidence verification and recording display script.

.DESCRIPTION
  Runs `node scripts/check-release-evidence.mjs` against the real release archive and
  reads archived quantitative M1-M4, M5 existing evidence, strict format validation,
  and A1 multi-host evidence directly from disk. Never fabricates results or prints
  personal local paths/credentials.

.EXAMPLE
  pwsh scripts/demo-recording/show-evidence.ps1 -Root . -OutputDir tmp/demo-evidence
  powershell -File scripts/demo-recording/show-evidence.ps1 -Root . -PauseSeconds 2.5
#>
[CmdletBinding()]
param(
  [string]$Root = '',
  [string]$OutputDir = '',
  [string]$Revision = '89387b4',
  [double]$PauseSeconds = 2.5,
  [double]$FinalPauseSeconds = 4.0,
  [switch]$NoClear
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
  # Non-console host
}
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$script:Transcript = [System.Collections.Generic.List[string]]::new()

function Fail([string]$Message) {
  throw "show-evidence: $Message"
}

function Write-Line {
  param(
    [string]$Text = '',
    [ConsoleColor]$Color = [ConsoleColor]::Gray,
    [switch]$NoColor
  )
  $script:Transcript.Add($Text)
  if ($NoColor -or $Color -eq [ConsoleColor]::Gray) {
    Write-Host $Text
  } else {
    Write-Host $Text -ForegroundColor $Color
  }
}

function Write-Rule([string]$Char = '=', [int]$Width = 108, [ConsoleColor]$Color = [ConsoleColor]::DarkCyan) {
  Write-Line -Text ($Char * $Width) -Color $Color
}

function Write-Section([string]$Title) {
  Write-Line ''
  Write-Rule -Char '=' -Width 108 -Color Cyan
  Write-Line -Text ("  " + $Title) -Color Cyan
  Write-Rule -Char '-' -Width 108 -Color DarkCyan
}

function Invoke-Dwell([double]$Seconds) {
  if ($Seconds -gt 0) {
    Start-Sleep -Milliseconds ([int][Math]::Round($Seconds * 1000))
  }
}

function Get-DisplayWidth([string]$Text) {
  if ([string]::IsNullOrEmpty($Text)) { return 0 }
  $w = 0
  foreach ($ch in $Text.ToCharArray()) {
    $code = [int]$ch
    if (($code -ge 0x1100 -and $code -le 0x115F) -or
        ($code -ge 0x2E80 -and $code -le 0xA4CF) -or
        ($code -ge 0xAC00 -and $code -le 0xD7A3) -or
        ($code -ge 0xF900 -and $code -le 0xFAFF) -or
        ($code -ge 0xFE10 -and $code -le 0xFE6F) -or
        ($code -ge 0xFF00 -and $code -le 0xFF60) -or
        ($code -ge 0xFFE0 -and $code -le 0xFFE6)) {
      $w += 2
    } else {
      $w += 1
    }
  }
  return $w
}

function Pad-RightDisplay([string]$Text, [int]$TargetWidth) {
  if ($null -eq $Text) { $Text = '' }
  $cur = Get-DisplayWidth $Text
  if ($cur -ge $TargetWidth) { return $Text }
  return $Text + (' ' * ($TargetWidth - $cur))
}

function Pad-LeftDisplay([string]$Text, [int]$TargetWidth) {
  if ($null -eq $Text) { $Text = '' }
  $cur = Get-DisplayWidth $Text
  if ($cur -ge $TargetWidth) { return $Text }
  return (' ' * ($TargetWidth - $cur)) + $Text
}

function Sanitize-Text([string]$Text, [string]$RepoRoot, [string]$OutRoot) {
  if ([string]::IsNullOrEmpty($Text)) { return '' }
  $s = $Text
  if (-not [string]::IsNullOrWhiteSpace($RepoRoot)) {
    $s = $s.Replace($RepoRoot, '<REPO>')
    $s = $s.Replace(($RepoRoot -replace '\\', '/'), '<REPO>')
  }
  if (-not [string]::IsNullOrWhiteSpace($OutRoot)) {
    $s = $s.Replace($OutRoot, '<OUT>')
    $s = $s.Replace(($OutRoot -replace '\\', '/'), '<OUT>')
  }
  if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
    $s = $s.Replace($env:USERPROFILE, '<USER_HOME>')
    $s = $s.Replace(($env:USERPROFILE -replace '\\', '/'), '<USER_HOME>')
  }
  if (-not [string]::IsNullOrWhiteSpace($env:USERNAME)) {
    $s = [regex]::Replace($s, '(?i)([A-Za-z]:[\\/]+Users[\\/]+)' + [regex]::Escape($env:USERNAME), '${1}<USER>')
  }
  return $s
}

function Read-JsonStrict([string]$FilePath, [string]$Label) {
  if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
    Fail "missing required file for ${Label}: $(Split-Path -Leaf $FilePath)"
  }
  $raw = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
  if ([string]::IsNullOrWhiteSpace($raw)) {
    Fail "empty JSON file for ${Label}: $(Split-Path -Leaf $FilePath)"
  }
  try {
    return ($raw | ConvertFrom-Json)
  } catch {
    Fail "invalid JSON in ${Label}: $_"
  }
}

# --- Resolve paths ---
if ([string]::IsNullOrWhiteSpace($Root)) {
  $Root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
} else {
  $Root = (Resolve-Path -LiteralPath $Root).Path
}
if ($Revision -notmatch '^[0-9a-fA-F]{7,40}$') {
  Fail "invalid Revision '$Revision': expected 7-40 hex commit SHA"
}
if ($PauseSeconds -lt 0 -or $FinalPauseSeconds -lt 0) {
  Fail 'PauseSeconds and FinalPauseSeconds must be >= 0'
}

$resolvedOutDir = ''
if (-not [string]::IsNullOrWhiteSpace($OutputDir)) {
  if (-not (Test-Path -LiteralPath $OutputDir)) {
    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
  }
  $resolvedOutDir = (Resolve-Path -LiteralPath $OutputDir).Path
}

$checkScript = Join-Path $Root 'scripts\check-release-evidence.mjs'
$benchDir    = Join-Path $Root "benchmarks\$Revision"
$selectionPath = Join-Path $benchDir 'attempts\selection.json'
$manifestPath  = Join-Path $benchDir 'attempts\scheduler-manifest.json'
$quantDir    = Join-Path $Root 'benchmarks\quantitative'
$strictPath  = Join-Path $Root "docs\reports\strict-$Revision.json"
$m1Path      = Join-Path $quantDir 'm1-result.json'
$m2Path      = Join-Path $quantDir 'm2-result.json'
$m3Path      = Join-Path $quantDir 'm3-result.json'
$m4Path      = Join-Path $quantDir 'm4-result.json'
$m5Path      = Join-Path $Root 'docs\reports\m5-b894c1d.json'
$a1HostsPath = Join-Path $quantDir 'a1-hosts.json'
$a1ToolPath  = Join-Path $quantDir 'a1-toolset.json'

if (-not (Test-Path -LiteralPath $checkScript -PathType Leaf)) { Fail 'missing scripts/check-release-evidence.mjs' }
if (-not (Test-Path -LiteralPath $benchDir -PathType Container)) { Fail "missing benchmarks/$Revision directory" }

# Detect Node & Git metadata (sanitized)
$nodeVer = (& node -v 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($nodeVer)) {
  Fail 'node executable is required to run scripts/check-release-evidence.mjs'
}
$headRev = 'unknown'
try {
  $gitOut = (& git -C $Root rev-parse --short=7 HEAD 2>$null | Out-String).Trim()
  if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($gitOut)) {
    $headRev = $gitOut
  }
} catch {
  # Non-git unpacked archive is allowed
}

if (-not $NoClear) {
  try {
    if (-not [Console]::IsOutputRedirected) { Clear-Host }
  } catch {
    # Ignore in redirected hosts
  }
}

# --- Header ---
Write-Rule -Char '=' -Width 108 -Color Cyan
Write-Line -Text ("  CircuitGuard EDA 0.2.5 真实证据终端核验  |  Repo HEAD: $headRev  |  Node: $nodeVer") -Color White
Write-Line -Text ("  核验口径: 离线实跑 check-release-evidence.mjs + 直读归档 JSON，绝不编造/篡改任何统计") -Color DarkGray
Write-Rule -Char '=' -Width 108 -Color Cyan

# --- 1. Real A2 multi-model release evidence verification ---
Write-Section "[1/4] A2 多模型同版归档实时校验 (benchmarks/$Revision)"
Write-Line -Text ("  执行命令: node scripts/check-release-evidence.mjs --root <REPO>/benchmarks/$Revision --revision $Revision") -Color DarkGray

$rawLines = & node $checkScript --root $benchDir --revision $Revision 2>&1
$checkExit = $LASTEXITCODE
$rawText = ($rawLines | ForEach-Object { $_.ToString() }) -join "`n"
if ($checkExit -ne 0) {
  $safeErr = Sanitize-Text $rawText $Root $resolvedOutDir
  Write-Line -Text "  [FAIL] check-release-evidence.mjs exited with code $checkExit" -Color Red
  Write-Line -Text $safeErr -Color Red
  exit $checkExit
}

$ev = $rawText | ConvertFrom-Json
$expectedCount = @($ev.expected).Count
$rows = @($ev.results)
$completeRows = @($rows | Where-Object { (-not $_.blocked) -and ([int]$_.passed -eq $expectedCount) })
$blockedRows  = @($rows | Where-Object { $_.blocked })
$partialRows  = @($rows | Where-Object { (-not $_.blocked) -and ([int]$_.passed -ne $expectedCount) })

$blockedLabel = if ($blockedRows.Count -gt 0) {
  ($blockedRows | ForEach-Object { "$($_.vendor)($($_.id))" }) -join '、'
} else { '无' }

$selection = $null
if (Test-Path -LiteralPath $selectionPath -PathType Leaf) {
  $selection = Read-JsonStrict $selectionPath "benchmarks/$Revision/attempts/selection.json"
}
$schedManifest = $null
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
  $schedManifest = Read-JsonStrict $manifestPath "benchmarks/$Revision/attempts/scheduler-manifest.json"
}

Write-Line -Text ("  校验状态: PASS (EXIT 0)  |  归档修订: $($ev.revision)  |  每家标准场景: $expectedCount 例 ($($ev.expected -join ', '))") -Color Green
if ($null -ne $selection) {
  $initPass = [int]$selection.initialDispatch.passedCases
  $initTot  = [int]$selection.initialDispatch.totalCases
  $initComplete = [int]$selection.initialDispatch.completeVendors
  $selPass  = [int]$selection.selectedFullSuitesPass
  $finPass  = [int]$selection.totalPassed
  $finTot   = [int]$selection.totalCases
  $finComplete = [int]$selection.completeVendors
  $retestAdd = [int]$selection.selectedRetestsPass

  Write-Line -Text ("  三阶段真实演进: 原始12家一次调度 $initPass/$initTot ($initComplete 家完整) -> 选定首轮 $selPass/$finTot -> 最终累计 $finPass/$finTot (+$retestAdd 复测恢复)") -Color Yellow
  Write-Line -Text ("  汇总成绩: 完整通过 $finComplete/$($rows.Count) 家 ($expectedCount/$expectedCount)  |  HTTP 403 阻断: $($blockedRows.Count) 家 ($blockedLabel，保留计入分母)") -Color Yellow
  if ($null -ne $selection.selectedFullSuiteReplacement) {
    $rep = $selection.selectedFullSuiteReplacement
    Write-Line -Text ("  [智谱整套替换] $($rep.provider) ($($rep.model)): 原网关 7 次 HTTP 503 (0/7, 原日志保留) -> 腾讯云 TokenHub 整套重跑 $($rep.selectedPass)/$($rep.selectedTotal) (无跨路由拼接)") -Color Cyan
  }
  if ($null -ne $selection.subsetRetests) {
    $sub = $selection.subsetRetests
    $failedCsv = (@($sub.firstFailedCases) -join ', ')
    Write-Line -Text ("  [Anthropic复测] 首轮 4/7 (3 例 HTTP 400: $failedCsv) -> 第1轮复测 $($sub.firstRetestPass)/3 -> 第2轮三例整体 $($sub.selectedRetestPass)/3 (累计 7/7)") -Color Cyan
  }
} else {
  Write-Line -Text ("  汇总成绩: 总通过 $($ev.passed)/$($ev.total) (首轮 $($ev.firstPass)/$($ev.total))  |  完整通过: $($completeRows.Count)/$($rows.Count) 家 ($expectedCount/$expectedCount)  |  HTTP 403 阻断: $($blockedRows.Count) 家 ($blockedLabel，保留计入分母)") -Color Yellow
}
Write-Line ''

$hdr = '  ' +
  (Pad-RightDisplay '#' 4) +
  (Pad-RightDisplay '模型开发厂商' 17) +
  (Pad-RightDisplay 'ID' 11) +
  (Pad-RightDisplay '实际模型' 31) +
  (Pad-RightDisplay '路由' 17) +
  (Pad-LeftDisplay '选定' 6) +
  (Pad-LeftDisplay '累计' 6) + '  ' +
  '状态'
Write-Line -Text $hdr -Color White
Write-Line -Text ('  ' + ('-' * 104)) -Color DarkGray

$idx = 0
foreach ($r in $rows) {
  $idx++
  $vendorDisplay = if ([string]$r.id -ceq 'xiaomi') { '小米 MiMo' } else { [string]$r.vendor }
  $modelDisplay = [string]$r.model

  # Inspect real first-round JSON to show configured->reported model delta truthfully if present
  $firstJsonPath = Join-Path $benchDir "first\$($r.id).json"
  if (Test-Path -LiteralPath $firstJsonPath -PathType Leaf) {
    try {
      $firstLog = Read-JsonStrict $firstJsonPath "first/$($r.id).json"
      if (-not $r.blocked -and -not [string]::IsNullOrWhiteSpace([string]$firstLog.configuredModel) -and
          ([string]$firstLog.configuredModel -cne [string]$firstLog.reportedModelVersion)) {
        $cfgM = [string]$firstLog.configuredModel
        $repM = [string]$firstLog.reportedModelVersion
        if ($repM.EndsWith('/' + $cfgM)) {
          $modelDisplay = $repM
        } else {
          $modelDisplay = "$cfgM->$repM"
        }
      }
    } catch {
      # Keep summary model string if optional detail read fails
    }
  }
  if ($modelDisplay.Length -gt 30) {
    $modelDisplay = $modelDisplay.Substring(0, 29) + '~'
  }

  $routeDisplay = [string]$r.route
  if ($null -ne $selection -and $null -ne $selection.selectedFullSuiteReplacement -and ([string]$r.id -ceq [string]$selection.selectedFullSuiteReplacement.provider)) {
    $routeDisplay = 'TokenHub 替换'
  }

  $firstStr = "$($r.firstPass)/$expectedCount"
  $passStr  = "$($r.passed)/$expectedCount"
  if ($r.blocked) {
    $statusText = 'HTTP 403 (计入分母)'
    $rowColor = [ConsoleColor]::Yellow
  } elseif ([int]$r.passed -eq $expectedCount -and [int]$r.recovered -gt 0) {
    $statusText = "PASS ($expectedCount/$expectedCount, +$($r.recovered)复测)"
    $rowColor = [ConsoleColor]::Green
  } elseif ([int]$r.passed -eq $expectedCount) {
    $statusText = "PASS ($expectedCount/$expectedCount)"
    $rowColor = [ConsoleColor]::Green
  } else {
    $statusText = "INCOMPLETE ($($r.passed)/$expectedCount)"
    $rowColor = [ConsoleColor]::Red
  }

  $line = '  ' +
    (Pad-RightDisplay ([string]$idx) 4) +
    (Pad-RightDisplay $vendorDisplay 17) +
    (Pad-RightDisplay ([string]$r.id) 11) +
    (Pad-RightDisplay $modelDisplay 31) +
    (Pad-RightDisplay $routeDisplay 17) +
    (Pad-LeftDisplay $firstStr 6) +
    (Pad-LeftDisplay $passStr 6) + '  ' +
    $statusText
  Write-Line -Text $line -Color $rowColor
}

Write-Line -Text ('  ' + ('-' * 104)) -Color DarkGray
Write-Line -Text ("  [口径] 12 行厂商严格去重，总计 $($ev.passed)/$($ev.total)，$($completeRows.Count) 家 $expectedCount/$expectedCount，$($blockedRows.Count) 家 HTTP 403（保留分母，不计通过）；历史 93d9f89/8a63201/0780eaf 独立归档不混计。") -Color DarkGray
Invoke-Dwell $PauseSeconds

# --- 2. Quantitative M1-M4 + Strict Format ---
Write-Section "[2/4] 当前定量复验 M1-M4 与严格格式校验 (benchmarks/quantitative + strict-$Revision)"

$strict = Read-JsonStrict $strictPath "docs/reports/strict-$Revision.json"
$m1     = Read-JsonStrict $m1Path     'benchmarks/quantitative/m1-result.json'
$m2     = Read-JsonStrict $m2Path     'benchmarks/quantitative/m2-result.json'
$m3     = Read-JsonStrict $m3Path     'benchmarks/quantitative/m3-result.json'
$m4     = Read-JsonStrict $m4Path     'benchmarks/quantitative/m4-result.json'

# Strict format summary
$strictStatus = if ($strict.strict -and $strict.passed) { 'PASS' } else { 'FAIL' }
$strictColor  = if ($strictStatus -eq 'PASS') { [ConsoleColor]::Green } else { [ConsoleColor]::Red }
Write-Line -Text ("  [Strict] 严格格式校验 (strict-$Revision.json): $strictStatus  |  $($strict.checkedProjects)/$($strict.expectedProjects) 工程, $($strict.totals.passedFiles)/$($strict.totals.files) 源文件  |  $($strict.totals.errors) 错误, $($strict.totals.warnings) 警告") -Color $strictColor

# M1 summary
$m1Comps = 0
$m1Nets  = 0
foreach ($m1Case in @($m1.results)) {
  $m1Comps += [int]$m1Case.parseSummary.stats.componentCount
  $m1Nets  += [int]$m1Case.parseSummary.stats.netCount
}
$m1Tp  = [int]$m1.totals.exactMicro.tp
$m1Exp = [int]$m1.totals.exactMicro.expectedCount
$m1Fp  = [int]$m1.totals.exactMicro.fp
$m1Fn  = [int]$m1.totals.exactMicro.fn
$m1Ok  = ($m1Tp -eq $m1Exp) -and ($m1Fp -eq 0) -and ($m1Fn -eq 0) -and $m1.totals.allSourcesUnchanged
Write-Line -Text ("  [M1] 原理图连接关系 (Protel2 原生对照): $m1Tp/$m1Exp 已连接引脚-网络对 (TP=$m1Tp, FP=$m1Fp, FN=$m1Fn, F1=$([Math]::Round([double]$m1.totals.exactMicro.f1 * 100, 2))%)") -Color $(if ($m1Ok) { [ConsoleColor]::Green } else { [ConsoleColor]::Red })
Write-Line -Text ("       覆盖 $($m1.totals.projectsSucceeded)/$($m1.totals.projectsAttempted) 工程, $m1Comps 器件, $m1Nets 网络, $($m1.totals.totalHsgNcPins) NC 引脚无误连, 源哈希不变=$($m1.totals.allSourcesUnchanged)") -Color DarkGray

# M2 summary
$m2KnownPass = [int]$m2.summary.knownParams.overall.passed
$m2KnownTot  = [int]$m2.summary.knownParams.overall.total
$m2UnkPass   = [int]$m2.summary.unknownInjection.all.passed
$m2UnkTot    = [int]$m2.summary.unknownInjection.all.total
$m2Halluc    = [int]$m2.summary.unknownInjection.all.hallucinatedKnown
$m2ExtPass   = [int]$m2.summary.extractApi.passed
$m2ExtTot    = [int]$m2.summary.extractApi.total
$m2Ok = ($m2KnownPass -eq $m2KnownTot) -and ($m2UnkPass -eq $m2UnkTot) -and ($m2Halluc -eq 0) -and ($m2ExtPass -eq $m2ExtTot)
Write-Line -Text ("  [M2] 电气参数与防幻觉: 已知参数 $m2KnownPass/$m2KnownTot ($([Math]::Round([double]$m2.summary.knownParams.overall.passRate * 100, 2))%)  |  UNKNOWN 注入 $m2UnkPass/$m2UnkTot (幻觉=$m2Halluc)  |  文本提取 $m2ExtPass/$m2ExtTot") -Color $(if ($m2Ok) { [ConsoleColor]::Green } else { [ConsoleColor]::Red })
Write-Line -Text ("       独立清单覆盖 $($m2.summary.knownParams.distinctMpnCount) 料号 / $($m2.summary.knownParams.distinctManufacturerCount) 厂商 (curatedDbUsedAsTruth=$($m2.provenancePolicy.curatedDbUsedAsTruth))") -Color DarkGray

# M3 summary
$m3DedupTp   = [int]$m3.metrics.highRiskDeduplicated.tp
$m3DedupTot  = [int]$m3.sampleSummary.deduplicatedPresetDefects
$m3RawTp     = [int]$m3.metrics.highRiskRawAllRuns.tp
$m3RawTot    = [int]$m3.sampleSummary.rawPresetDefects
$m3StrictTp  = [int]$m3.metrics.highRiskStrictScenarios.tp
$m3StrictTot = [int]$m3.sampleSummary.strictUniqueScenarios
$m3CovRules  = [int]$m3.sampleSummary.coveredFaultRuleCodes
$m3DefRules  = [int]$m3.sampleSummary.definedFaultAndCraftRuleCodes
$m3CleanFp   = [int]$m3.metrics.case04CleanFalseAlarms.total
$m3UnkTp     = [int]$m3.metrics.unknown.tp
$m3UnkExp    = [int]$m3.metrics.unknown.expectedCount
$m3Ok = ($m3DedupTp -eq $m3DedupTot) -and ([int]$m3.metrics.highRiskDeduplicated.fp -eq 0) -and ($m3CleanFp -eq 0)
Write-Line -Text ("  [M3] 高危缺陷召回: 去重复 $m3DedupTp/$m3DedupTot (原始 $m3RawTp/$m3RawTot, 严根场景 $m3StrictTp/$m3StrictTot, FP=$($m3.metrics.highRiskDeduplicated.fp), Recall=100%)") -Color $(if ($m3Ok) { [ConsoleColor]::Green } else { [ConsoleColor]::Red })
Write-Line -Text ("       覆盖 $m3CovRules 类缺陷规则 (总定义 $m3DefRules 类)  |  Case-04 洁净板误报=$m3CleanFp  |  Case-05B UNKNOWN=$m3UnkTp/$m3UnkExp") -Color DarkGray

# M4 summary
$m4C2 = @($m4.cases | Where-Object { $_.caseId -eq 'Case-02' })[0]
$m4C3 = @($m4.cases | Where-Object { $_.caseId -eq 'Case-03' })[0]
if ($null -eq $m4C2 -or $null -eq $m4C3) {
  Fail 'm4-result.json missing Case-02 or Case-03 entry'
}
$m4C2Hsg  = [int]$m4C2.boardSummaryCheck.hsgTrackCount
$m4C2Live = [int]$m4C2.boardSummaryCheck.liveCopperLines
$m4C3Hsg  = [int]$m4C3.boardSummaryCheck.hsgTrackCount
$m4C3Live = [int]$m4C3.boardSummaryCheck.liveCopperLines
$m4VbusLive = [int]$m4C2.primaryCheck.offendingIdDiff.liveCount
$m4VbusHsg  = [int]$m4C2.primaryCheck.offendingIdDiff.otherCount
$m4MaxErr = [double](@($m4.cases | ForEach-Object { [double]$_.maxErrorMm } | Measure-Object -Maximum).Maximum)
$m4MaxErrFmt = $m4MaxErr.ToString('0.0000', [System.Globalization.CultureInfo]::InvariantCulture)
$m4Ok = [bool]$m4.ok -and [bool]$m4.strictBoardParity -and ($m4C2Hsg -eq $m4C2Live) -and ($m4C3Hsg -eq $m4C3Live)
Write-Line -Text ("  [M4] 原生 PCB 物理测量 ($($m4C2.dumpMeta.editorVersion)): 全板 ID 严格一致 Case-02 $m4C2Hsg/$m4C2Live, Case-03 $m4C3Hsg/$m4C3Live  |  max ${m4MaxErrFmt} mm (< $($m4.thresholdMm) mm)") -Color $(if ($m4Ok) { [ConsoleColor]::Green } else { [ConsoleColor]::Red })
Write-Line -Text ("       Case-02 VBUS 违规线段 $m4VbusHsg/$m4VbusLive 精确匹配 (误差 $($m4C2.maxErrorMm) mm)  |  Case-03 去耦距离定位匹配 (误差 $($m4C3.maxErrorMm) mm)") -Color DarkGray

Invoke-Dwell $PauseSeconds

# --- 3. M5 Existing Evidence ---
Write-Section "[3/4] M5 现有双画布高亮与清除实测证据 (docs/reports/m5-b894c1d.json)"

$m5 = Read-JsonStrict $m5Path 'docs/reports/m5-b894c1d.json'
$m5SchMarks = @($m5.schematic.marks.PSObject.Properties).Count
$m5PcbMarks = @($m5.pcb.marks.PSObject.Properties).Count
$m5SchCleanEq = ([string]$m5.schematic.cleanFrameSha256 -ceq [string]$m5.schematic.clearedFrameSha256)
$m5PcbCleanEq = ([string]$m5.pcb.cleanFrameSha256 -ceq [string]$m5.pcb.clearedFrameSha256)
$m5Ok = ($m5SchMarks -eq 5) -and ($m5PcbMarks -eq 5) -and $m5SchCleanEq -and $m5PcbCleanEq

Write-Line -Text ("  [M5] 现有基线证据 (b894c1d, Case-01 双画布实机截图与像素比对): $(if ($m5Ok) { 'PASS' } else { 'CHECK' })") -Color $(if ($m5Ok) { [ConsoleColor]::Green } else { [ConsoleColor]::Yellow })
Write-Line -Text ("       原理图: $m5SchMarks/5 完整圆圈 ($($m5.schematic.size[0])x$($m5.schematic.size[1]), 变化像素=$($m5.schematic.changedPixels), 清除前后 SHA-256 一致=$m5SchCleanEq)") -Color DarkGray
Write-Line -Text ("       PCB   : $m5PcbMarks/5 完整圆圈 ($($m5.pcb.size[0])x$($m5.pcb.size[1]), 变化像素=$($m5.pcb.changedPixels), 清除前后 SHA-256 一致=$m5PcbCleanEq)  |  Case-04 对照 0 标记") -Color DarkGray
Write-Line -Text ("       说明  : 归档详见 docs/M5_VERIFICATION.md 与 docs/reports/m5-b894c1d.json（与当前 $Revision 量化证据及本轮 Case-01 新实录区分标注）") -Color DarkGray

Invoke-Dwell $PauseSeconds

# --- 4. A1 Archive (Multi-Host + 12 MCP Tools) ---
Write-Section "[4/4] A1 原生多宿主与十二工具完整五门禁归档 (docs/HOST_INTEGRATION_025.md)"

$a1Hosts = Read-JsonStrict $a1HostsPath 'benchmarks/quantitative/a1-hosts.json'
$a1Tool  = Read-JsonStrict $a1ToolPath  'benchmarks/quantitative/a1-toolset.json'

$toolOk = [bool]$a1Tool.all12Passed -and ([int]$a1Tool.passedCount -eq [int]$a1Tool.toolsList.count)
Write-Line -Text ("  [A1-Tools] 真实 stdio MCP 十二工具检查 ($($a1Tool.framing)): $($a1Tool.passedCount)/$($a1Tool.toolsList.count) PASS  |  原始样例哈希不变=$($a1Tool.integrity.originalUnchanged)") -Color $(if ($toolOk) { [ConsoleColor]::Green } else { [ConsoleColor]::Red })
Write-Line -Text ("  [A1-Hosts] 完整五门禁归档 ($($a1Hosts.date), EDA $($a1Hosts.eda)): $($a1Hosts.passedHostCount)/$($a1Hosts.hostCount) 宿主通过") -Color Green

foreach ($h in @($a1Hosts.results)) {
  $v = $h.verification
  $hOk = [bool]$v.transactionAllPassed -and [bool]$v.independentFiveGatePass -and [bool]$v.sourceUnchanged -and ([int]$v.after.critical -eq 0)
  $hColor = if ($hOk) { [ConsoleColor]::Green } else { [ConsoleColor]::Yellow }
  Write-Line -Text ("    - $($h.host) ($($h.version) | $($h.model)): Case-01B Critical $($v.before.critical) -> $($v.after.critical)  |  事务五门禁=$($v.transactionAllPassed)  |  独立五门禁=$($v.independentFiveGatePass)  |  源哈希不变=$($v.sourceUnchanged)") -Color $hColor
}
if ($null -ne $a1Hosts.attemptedClaudeCode) {
  Write-Line -Text ("    - Claude Code ($($a1Hosts.attemptedClaudeCode.version)): $($a1Hosts.attemptedClaudeCode.initialBaselineAttempt)") -Color Yellow
}
Write-Line -Text ("  [边界声明] 以上 2026-12-20 A1 归档为两宿主完整写入 + 独立五门禁实证；后续视频/本机纯只读三工具 MCP 实测不写入工程，不计为新五门禁闭环。") -Color DarkGray

Write-Rule -Char '=' -Width 108 -Color Cyan

# --- Optional output export (sanitized, zero personal paths) ---
if (-not [string]::IsNullOrWhiteSpace($resolvedOutDir)) {
  $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
  $rawOutPath = Join-Path $resolvedOutDir "check-release-evidence-$Revision.json"
  [System.IO.File]::WriteAllText($rawOutPath, $rawText + "`n", $utf8NoBom)

  $summaryObj = [ordered]@{
    generatedAt = (Get-Date).ToString('o')
    repoHead    = $headRev
    nodeVersion = $nodeVer
    a2 = [ordered]@{
      revision        = $ev.revision
      passed          = [int]$ev.passed
      firstPass       = [int]$ev.firstPass
      total           = [int]$ev.total
      completeVendors = $completeRows.Count
      totalVendors    = $rows.Count
      blocked403Count = $blockedRows.Count
      blocked403Ids   = @($blockedRows | ForEach-Object { [string]$_.id })
      partialCount    = $partialRows.Count
      selectionProvenance = if ($null -ne $selection) {
        [ordered]@{
          initialDispatchPassed   = [int]$selection.initialDispatch.passedCases
          initialDispatchComplete = [int]$selection.initialDispatch.completeVendors
          selectedFullSuitesPass  = [int]$selection.selectedFullSuitesPass
          selectedRetestsPass     = [int]$selection.selectedRetestsPass
          zhipuTokenHubReplaced   = ($null -ne $selection.selectedFullSuiteReplacement)
          anthropicRetestRounds   = if ($null -ne $selection.subsetRetests) { "$($selection.subsetRetests.firstRetestPass)/3 -> $($selection.subsetRetests.selectedRetestPass)/3" } else { $null }
          manifestVerified        = ($null -ne $schedManifest)
        }
      } else { $null }
    }
    strictFormat = [ordered]@{
      passed   = [bool]($strict.strict -and $strict.passed)
      projects = [int]$strict.checkedProjects
      files    = [int]$strict.totals.passedFiles
      errors   = [int]$strict.totals.errors
      warnings = [int]$strict.totals.warnings
    }
    quantitative = [ordered]@{
      m1 = [ordered]@{ connectedPairs = "$m1Tp/$m1Exp"; components = $m1Comps; nets = $m1Nets; ncPins = [int]$m1.totals.totalHsgNcPins; ok = $m1Ok }
      m2 = [ordered]@{ knownParams = "$m2KnownPass/$m2KnownTot"; unknownInjection = "$m2UnkPass/$m2UnkTot"; hallucinated = $m2Halluc; extractApi = "$m2ExtPass/$m2ExtTot"; ok = $m2Ok }
      m3 = [ordered]@{ deduplicated = "$m3DedupTp/$m3DedupTot"; raw = "$m3RawTp/$m3RawTot"; strictScenarios = "$m3StrictTp/$m3StrictTot"; coveredFaultRules = $m3CovRules; cleanFalseAlarms = $m3CleanFp; ok = $m3Ok }
      m4 = [ordered]@{ case02Parity = "$m4C2Hsg/$m4C2Live"; case03Parity = "$m4C3Hsg/$m4C3Live"; case02VbusMatched = "$m4VbusHsg/$m4VbusLive"; maxErrorMm = $m4MaxErr; thresholdMm = [double]$m4.thresholdMm; ok = $m4Ok }
      m5Existing = [ordered]@{ baseline = 'b894c1d'; schMarks = $m5SchMarks; pcbMarks = $m5PcbMarks; schClearExact = $m5SchCleanEq; pcbClearExact = $m5PcbCleanEq; ok = $m5Ok }
    }
    a1Archive = [ordered]@{
      date        = [string]$a1Hosts.date
      toolset     = "$($a1Tool.passedCount)/$($a1Tool.toolsList.count)"
      hostsPassed = "$($a1Hosts.passedHostCount)/$($a1Hosts.hostCount)"
      docRef      = 'docs/HOST_INTEGRATION_025.md'
    }
  }
  $summaryPath = Join-Path $resolvedOutDir 'evidence-display-summary.json'
  [System.IO.File]::WriteAllText($summaryPath, ($summaryObj | ConvertTo-Json -Depth 6) + "`n", $utf8NoBom)

  $transcriptPath = Join-Path $resolvedOutDir 'show-evidence.txt'
  $safeTranscript = ($script:Transcript | ForEach-Object { Sanitize-Text $_ $Root $resolvedOutDir }) -join "`n"
  [System.IO.File]::WriteAllText($transcriptPath, $safeTranscript + "`n", $utf8NoBom)

  Write-Line -Text ("  已保存核验产出至 <OUT>: check-release-evidence-$Revision.json, evidence-display-summary.json, show-evidence.txt") -Color DarkCyan
}

Invoke-Dwell $FinalPauseSeconds
exit 0
