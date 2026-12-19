#Requires -Version 7.0
<#
Final local judge-release packer. Run from repo root with PowerShell 7:
  pwsh scripts/pack-judge-release.ps1 [-Version 0.2.5]
Requires HEAD already committed and tracked files clean. Never overwrites outputs. Never pushes.

Output:
  tmp/CircuitGuard-<rev>/      staging dir (files == contents of the outer zip root)
  tmp/CircuitGuard-<rev>-RC.zip outer zip, files directly at zip root; source zip nested inside
#>
[CmdletBinding()]
param(
  [string]$Version = '0.2.5',
  [string]$EngineRev = '8a63201',
  [string]$OldRev = 'fc8e0d6'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Fail($m) { throw "pack-judge-release: $m" }
function Need($p) { if (-not (Test-Path -LiteralPath $p)) { Fail "missing required input: $p" } }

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
  'final-025.eext'           = "circuitguard-eda-assistant-$Version.eext"
  'demo.mp4'                 = "CircuitGuard-$Version.mp4"
  'demo.srt'                 = "CircuitGuard-$Version.srt"
  'final-full.log'           = 'final-full.log'
  'final-offline.log'        = 'final-offline.log'
  'clean-preflight-after.log' = 'clean-preflight-after.log'
}
foreach ($k in $tmpMap.Keys) { Need (Join-Path $judge $k) }
$docs = 'JUDGE_REVIEW.md','FINAL_REVIEW.md','VIDEO_DESCRIPTION.txt','reports/cases-d189f59.json','reports/judge-agent-d189f59.json','reports/strict-8a63201.json'
foreach ($f in $docs) { Need (Join-Path $root "docs/$f") }
$oldZip = Join-Path $root "tmp/CircuitGuard-$OldRev/M5-Case01-Case04.zip"
Need $oldZip
$benchDir = Join-Path $root "benchmarks/$EngineRev"
$shotDir  = Join-Path $root 'docs/assets/judge025'
Need $benchDir; Need $shotDir

$providers = 'anthropic','deepseek','gemini','hunyuan','kimi','minimax','openai','qwen','stepfun','xai','xiaomi','zhipu'

Add-Type -AssemblyName System.IO.Compression.FileSystem
function ZipNames($p) {
  $z = [IO.Compression.ZipFile]::OpenRead($p)
  try { @($z.Entries | Where-Object { $_.Name -ne '' } | ForEach-Object { $_.FullName -replace '\\','/' }) } finally { $z.Dispose() }
}

# Parse node:test summary lines ("ℹ tests N", "ℹ pass N", "ℹ fail N", "ℹ skipped N").
function Get-TestStats($path, $label) {
  $acc = @{ tests = @(); pass = @(); fail = @(); skipped = @() }
  foreach ($line in (Get-Content -LiteralPath $path -Encoding utf8)) {
    if ($line -match '^\s*ℹ\s+(tests|pass|fail|skipped)\s+(\d+)\s*$') { $acc[$Matches[1]] += [int]$Matches[2] }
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
  git archive --format=zip --prefix=circuitguard-eda/ -o $srcZip HEAD
  if ($LASTEXITCODE -ne 0) { Fail 'git archive failed' }

  foreach ($k in $tmpMap.Keys) { Copy-Item -LiteralPath (Join-Path $judge $k) -Destination (Join-Path $outDir $tmpMap[$k]) }
  foreach ($f in $docs) { Copy-Item -LiteralPath (Join-Path $root "docs/$f") -Destination $outDir }
  Copy-Item -LiteralPath $oldZip -Destination $outDir

  $benchZip = Join-Path $outDir "benchmarks-$EngineRev-evidence.zip"
  $shotZip  = Join-Path $outDir 'judge025-screenshots.zip'
  Compress-Archive -Path (Join-Path $benchDir '*') -DestinationPath $benchZip
  Compress-Archive -Path (Join-Path $shotDir '*')  -DestinationPath $shotZip

  # evidence zip: exactly 12 first/*.json matching the 12 providers
  $firstNames = @(ZipNames $benchZip | Where-Object { $_ -match '^first/[^/]+\.json$' })
  if ($firstNames.Count -ne 12) { Fail "evidence zip has $($firstNames.Count) first/*.json, expected exactly 12" }
  $ids = @($firstNames | ForEach-Object { ($_ -replace '^first/','' -replace '\.json$','') } | Sort-Object)
  if (($ids -join ',') -ne ($providers | Sort-Object | Join-String -Separator ',')) { Fail "first/*.json providers mismatch: $($ids -join ',')" }

  # evidence summary (JSON) from check-release-evidence
  $summaryPath = Join-Path $outDir 'evidence-summary.json'
  $raw = node scripts/check-release-evidence.mjs --root $benchDir --revision $EngineRev
  if ($LASTEXITCODE -ne 0) { Fail 'check-release-evidence failed' }
  $raw | Set-Content -LiteralPath $summaryPath -Encoding utf8
  $sum = ($raw -join "`n") | ConvertFrom-Json
  if ($sum.revision -ne $EngineRev) { Fail "summary revision $($sum.revision) != $EngineRev" }
  if ($sum.complete -ne 10) { Fail "summary complete=$($sum.complete), expected 10" }
  if ($sum.passed -ne 70)   { Fail "summary passed=$($sum.passed), expected 70" }
  if ($sum.total -ne 84)    { Fail "summary total=$($sum.total), expected 84" }

  # test statistics (parsed from real lines, nothing hardcoded)
  $statFull = Get-TestStats (Join-Path $outDir 'final-full.log') 'final-full.log'
  $statOff  = Get-TestStats (Join-Path $outDir 'final-offline.log') 'final-offline.log'
  $statFull, $statOff | Format-Table | Out-String | Write-Host

  # 说明.txt
  @"
CircuitGuard EDA $Version 评审包（源码版本 ${rev}）

【安装 / 使用顺序】
1. 先解压最外层的 CircuitGuard-$rev-RC.zip，得到本说明和各项材料。
2. 再解压里面的 CircuitGuard-$rev-source.zip，会得到 circuitguard-eda 文件夹。
3. 进入 circuitguard-eda 目录，执行：
     npm ci
     npm run typecheck
     npm run preflight
     node scripts/check-release-evidence.mjs
     npm run test:offline
   启动嘉立创 EDA 后可运行 npm run verify:strict 与 npm run verify-cases。
4. 在源码目录运行 npm run serve。嘉立创 EDA 专业版：高级 → 扩展管理器 → 导入，选择 circuitguard-eda-assistant-$Version.eext，已安装 → 配置 → 允许外部交互。打开样例副本图页后从 CircuitGuard 菜单打开小窗。模型和报价需自备凭据，详见源码 README。
5. 演示视频：CircuitGuard-$Version.mp4（时长 03:05），字幕 CircuitGuard-$Version.srt。

【版本与证据说明】
- 版本 ${Version}，视频 03:05。
- 引擎评测日志对应提交 ${EngineRev}：benchmarks-$EngineRev-evidence.zip（12 家 first/*.json），汇总见 evidence-summary.json 与 strict-8a63201.json。
- xAI 完整重跑的结果计入 70/84 总成绩。
- Gemini、Qwen 接口返回 HTTP 403，不计为通过。
- 独立源码 ZIP 支持预检（见 clean-preflight-after.log）。
- 此前真机记录：M5-Case01-Case04.zip（来自 ${OldRev}）。
- 测试日志：final-full.log、final-offline.log。
- 截图：judge025-screenshots.zip。
- 本包仅为本地打包，未推送到远程。
- 完整性校验：SHA256SUMS.txt。
"@ | Set-Content -LiteralPath (Join-Path $outDir '说明.txt') -Encoding utf8BOM

  # SHA256SUMS (all staged files except itself)
  $sumFile = Join-Path $outDir 'SHA256SUMS.txt'
  $staged = @(Get-ChildItem -LiteralPath $outDir -File | Where-Object { $_.Name -ne 'SHA256SUMS.txt' } | Sort-Object Name)
  $staged | ForEach-Object {
    '{0}  {1}' -f (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLower(), $_.Name
  } | Set-Content -LiteralPath $sumFile -Encoding utf8

  # inner zip checks
  $srcNames = ZipNames $srcZip
  if ($srcNames.Count -eq 0) { Fail 'source zip empty' }
  if ($srcNames | Where-Object { $_ -notlike 'circuitguard-eda/*' }) { Fail 'source zip has entries outside circuitguard-eda/' }
  foreach ($z in $srcZip, $benchZip, $shotZip, (Join-Path $outDir 'M5-Case01-Case04.zip')) {
    $names = ZipNames $z
    if ($names.Count -eq 0) { Fail "empty zip: $z" }
    if ($names | Where-Object { $_ -match '(^|/)\.env(\.|$)' -and $_ -notmatch '\.(example|sample|template)$' }) { Fail ".env found in $z" }
  }

  # final outer zip: files at root
  $items = @(Get-ChildItem -LiteralPath $outDir -File | Sort-Object Name)
  if (@(Get-ChildItem -LiteralPath $outDir -Directory).Count -ne 0) { Fail 'unexpected subdirectory in staging' }
  Compress-Archive -LiteralPath $items.FullName -DestinationPath $outZip

  # verify outer zip: entry count, per-entry SHA256 vs SHA256SUMS, no .env
  $outerNames = ZipNames $outZip
  if ($outerNames.Count -ne $items.Count) { Fail "outer zip has $($outerNames.Count) entries, expected $($items.Count)" }
  if ($outerNames | Where-Object { $_ -match '/' }) { Fail 'outer zip has nested paths; files must be at root' }
  if ($outerNames | Where-Object { $_ -match '^\.env' }) { Fail '.env in outer zip' }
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
