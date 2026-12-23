import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {
  auditProject,
  autoFixProject,
  computeProjectDigest,
  exportVisualAuditReport,
  LcedaRunner,
} from '../src/index.ts';
import { copyProjectToEmptyDir } from '../src/fixer/working-copy.ts';
import { DEFAULT_REVISION } from './check-release-evidence.mjs';

// Immutable multi-model benchmark archive baseline (not the current workspace source revision).
const EVIDENCE_ARCHIVE_REVISION = DEFAULT_REVISION;
const TARGET_SOURCE_EXTENSIONS = new Set(['.esch2', '.epcb2', '.epan2']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KNOWN_BLANK_PNG_SHA256 = 'ffcd78369b96679a50ddf0aaf9c18353418082f97efb4c0dc2147d9ec0e0197d';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesRoot = path.join(repoRoot, 'examples');
const cliBin = path.join(repoRoot, 'bin', 'circuitguard.mjs');
const strictScript = path.join(repoRoot, 'scripts', 'check-strict.mjs');
const preflightScript = path.join(repoRoot, 'scripts', 'preflight-check.mjs');
const releaseEvidenceScript = path.join(repoRoot, 'scripts', 'check-release-evidence.mjs');
const releaseReadmePath = path.join(repoRoot, 'benchmarks', EVIDENCE_ARCHIVE_REVISION, 'README.md');

const BENCHMARK_FIXTURES = [
  { id: 'Case-01', folder: '01_ldo_dcdc_overvoltage', critical: 2, codes: ['PWR_FB_OVER_VOLTAGE', 'CAP_DERATING_VIOLATION'], c1Value: '100uF' },
  { id: 'Case-01B', folder: '01b_feedback_only', critical: 1, codes: ['PWR_FB_OVER_VOLTAGE'], c1Value: '4.7uF', c1Lcsc: 'C29823' },
  { id: 'Case-01C', folder: '01c_symbol_mismatch', critical: 2, codes: ['PWR_FB_OVER_VOLTAGE', 'CAP_DERATING_VIOLATION'] },
  { id: 'Case-02', folder: '02_typec_i2c_power_track', critical: 3, codes: ['TYPEC_MISSING_CC_PD', 'I2C_MISSING_PULLUP', 'PCB_TRACE_CURRENT_UNDERSIZE'] },
  { id: 'Case-03', folder: '03_level_mismatch_decoupling', critical: 3, codes: ['IO_LEVEL_EXCEED_MAX', 'MOS_BODY_DIODE_REVERSE', 'PCB_DECOUPLING_TOO_FAR'] },
  { id: 'Case-04', folder: '04_clean_reference_board', critical: 0, warning: 0, info: 0, codes: [] },
  { id: 'Case-05A', folder: '05a_conflict_rollback', critical: 1, codes: ['PCB_TRACE_CURRENT_UNDERSIZE'] },
  { id: 'Case-05B', folder: '05b_unknown_part_offline', critical: 0, codes: ['PART_SPEC_UNKNOWN'] },
];

const args = new Set(process.argv.slice(2));
const showHelp = args.has('--help') || args.has('-h');
const isDryRun = args.has('--dry-run');
const isAuto = args.has('--auto') || !process.stdin.isTTY;

const POSIX_ROOTS = ['Users', 'home', 'tmp', 'var', 'opt', 'Applications', 'root', 'mnt', 'private'];
const WIN_ABS_PATH_RE = new RegExp('(?<![A-Za-z0-9_:/])[A-Za-z]:[\\\\/][^\\s"\'\\x60<>|;,\\)\\]}]+', 'g');
const POSIX_ABS_PATH_RE = new RegExp(`(?<![A-Za-z0-9_:/])/(?:${POSIX_ROOTS.join('|')})/[^\\s"'\\x60<>|;,\\)\\]}]+`, 'gi');
const SECRET_PATTERNS = [
  [new RegExp('\\bsk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{12,}', 'g'), '[REDACTED_KEY]'],
  [new RegExp('\\bAIza[0-9A-Za-z_-]{20,}', 'g'), '[REDACTED_KEY]'],
  [new RegExp('\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\\bgithub_pat_[A-Za-z0-9_]{20,}', 'g'), '[REDACTED_KEY]'],
  [new RegExp('(Bearer\\s+)[A-Za-z0-9._~+/=-]{8,}', 'gi'), '$1[REDACTED_TOKEN]'],
  [new RegExp('([A-Z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_KEY|AUTH_TOKEN|ACCESS_TOKEN|PASSWORD)\\s*[:=]\\s*["\']?)[^\\s"\'`,;\\)\\]}]+', 'gi'), '$1[REDACTED]'],
];

const extraRedactPaths = [];

function sanitizeText(input) {
  let out = String(input ?? '');
  const roots = [
    ...extraRedactPaths,
    { raw: repoRoot, token: '<repoRoot>' },
    { raw: os.tmpdir(), token: '<sysTmp>' },
    { raw: os.homedir(), token: '<homeDir>' },
    { raw: process.execPath, token: '<node>' },
  ].sort((a, b) => String(b.raw ?? '').length - String(a.raw ?? '').length);

  for (const { raw, token } of roots) {
    if (!raw) continue;
    const resolved = path.resolve(raw);
    for (const variant of new Set([raw, resolved, resolved.replace(/\\/g, '/'), resolved.replace(/\//g, '\\')])) {
      if (variant) out = out.split(variant).join(token);
    }
  }

  for (const [re, replacement] of SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out.replace(WIN_ABS_PATH_RE, '<absPath>').replace(POSIX_ABS_PATH_RE, '<absPath>');
}

function logSafe(message) {
  const clean = sanitizeText(message);
  WIN_ABS_PATH_RE.lastIndex = 0;
  POSIX_ABS_PATH_RE.lastIndex = 0;
  assert.ok(!WIN_ABS_PATH_RE.test(clean) && !POSIX_ABS_PATH_RE.test(clean), 'Output contains unredacted absolute path');
  console.log(clean);
}

function banner(title) {
  logSafe('\n' + '='.repeat(76));
  logSafe(`  ${title}`);
  logSafe('='.repeat(76));
}

async function waitEnter(label) {
  if (isAuto || isDryRun) {
    logSafe(`\n[Scene Ready] ${label}`);
    return;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((resolve) => rl.question(`\n[按 Enter 开始演示] ${sanitizeText(label)} ... `, resolve));
  rl.close();
}

function countSourceFiles(dir) {
  const exts = new Set();
  let count = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (TARGET_SOURCE_EXTENSIONS.has(ext)) {
          exts.add(ext);
          count++;
        }
      }
    }
  }
  return { count, exts };
}

function verifyFixturesOffline() {
  let totalSourceFiles = 0;

  for (const f of BENCHMARK_FIXTURES) {
    const dir = path.join(examplesRoot, f.folder);
    assert.ok(fs.existsSync(dir) && fs.statSync(dir).isDirectory(), `Missing fixture: ${f.folder}`);

    const manifests = fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.eprj3'));
    assert.equal(manifests.length, 1, `Expected 1 .eprj3 manifest in ${f.folder}`);

    const { count, exts } = countSourceFiles(dir);
    for (const ext of TARGET_SOURCE_EXTENSIONS) {
      assert.ok(exts.has(ext), `Missing ${ext} in ${f.folder}`);
    }
    totalSourceFiles += count;

    const audit = auditProject(dir);
    assert.ok(audit.hsg.summary.componentCount > 0, `${f.id} parsed 0 components`);
    assert.equal(audit.counts.critical, f.critical, `${f.id} critical count mismatch`);
    if (f.warning !== undefined) assert.equal(audit.counts.warning, f.warning, `${f.id} warning count mismatch`);
    if (f.info !== undefined) assert.equal(audit.counts.info, f.info, `${f.id} info count mismatch`);

    const foundCodes = new Set(audit.findings.map((item) => item.code));
    for (const code of f.codes) {
      assert.ok(foundCodes.has(code), `${f.id} missing finding ${code}`);
    }
    if (f.c1Value) assert.equal(audit.hsg.componentsByDesignator.C1?.value, f.c1Value, `${f.id} C1 value mismatch`);
    if (f.c1Lcsc) assert.equal(audit.hsg.componentsByDesignator.C1?.lcscPart, f.c1Lcsc, `${f.id} C1 LCSC mismatch`);

    logSafe(`[Fixture OK] ${f.id} (${f.folder}): sources=${count}, parts=${audit.hsg.summary.componentCount}, counts=${JSON.stringify(audit.counts)}`);
  }

  assert.equal(BENCHMARK_FIXTURES.length, 8, 'Expected 8 benchmark projects');
  assert.equal(totalSourceFiles, 24, 'Expected 24 native source files across 8 projects');
  logSafe(`[Fixtures Verified] ${BENCHMARK_FIXTURES.length} projects / ${totalSourceFiles} source files ready.`);
}

function runNodeJson(scriptPath, scriptArgs = []) {
  const res = spawnSync(process.execPath, [scriptPath, ...scriptArgs], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.error) throw res.error;
  assert.equal(
    res.status,
    0,
    `${path.basename(scriptPath)} exited with code ${res.status}: ${sanitizeText(res.stderr || res.stdout)}`,
  );
  const stdout = (res.stdout || '').trim();
  assert.ok(stdout.length > 0, `${path.basename(scriptPath)} produced empty stdout`);
  return JSON.parse(stdout);
}

function assertValidNonBlankPng(pngPath, label) {
  assert.ok(typeof pngPath === 'string' && pngPath.length > 0 && fs.existsSync(pngPath), `Expected ${label} PNG file`);
  const data = fs.readFileSync(pngPath);
  assert.ok(data.length >= 24, `${label} PNG is too small (${data.length} bytes)`);
  assert.ok(data.subarray(0, 8).equals(PNG_SIGNATURE), `${label} PNG missing valid PNG signature`);
  assert.equal(data.readUInt32BE(8), 13, `${label} PNG invalid IHDR length`);
  assert.equal(data.subarray(12, 16).toString('ascii'), 'IHDR', `${label} PNG missing IHDR header`);
  assert.ok(data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0, `${label} PNG must have positive dimensions`);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  assert.notEqual(
    sha256,
    KNOWN_BLANK_PNG_SHA256,
    `${label} PNG matches known blank capture SHA256 (${KNOWN_BLANK_PNG_SHA256})`,
  );
}

function loadSelectionRecord(revision, data) {
  const selectionPath = path.join(repoRoot, 'benchmarks', revision, 'attempts', 'selection.json');
  if (!fs.existsSync(selectionPath)) {
    return null;
  }
  const selection = JSON.parse(fs.readFileSync(selectionPath, 'utf8'));
  assert.equal(
    selection.revision,
    revision,
    `selection.json revision mismatch: expected ${revision}, got ${selection.revision}`,
  );
  assert.equal(
    typeof selection.initialDispatch?.passedCases,
    'number',
    'selection.json missing numeric initialDispatch.passedCases',
  );
  assert.equal(
    typeof selection.initialDispatch?.totalCases,
    'number',
    'selection.json missing numeric initialDispatch.totalCases',
  );
  assert.equal(
    selection.initialDispatch.totalCases,
    data.total,
    'selection.json initialDispatch.totalCases mismatch',
  );
  assert.equal(
    typeof selection.selectedFullSuitesPass,
    'number',
    'selection.json missing numeric selectedFullSuitesPass',
  );
  assert.equal(
    selection.selectedFullSuitesPass,
    data.firstPass,
    'selection.json selectedFullSuitesPass mismatch',
  );
  assert.equal(typeof selection.totalPassed, 'number', 'selection.json missing numeric totalPassed');
  assert.equal(selection.totalPassed, data.passed, 'selection.json totalPassed mismatch');
  assert.equal(typeof selection.totalCases, 'number', 'selection.json missing numeric totalCases');
  assert.equal(selection.totalCases, data.total, 'selection.json totalCases mismatch');
  assert.equal(
    typeof selection.completeVendors,
    'number',
    'selection.json missing numeric completeVendors',
  );
  assert.equal(selection.completeVendors, data.complete, 'selection.json completeVendors mismatch');
  if (selection.selectedRetestsPass !== undefined) {
    assert.equal(
      selection.selectedRetestsPass,
      data.passed - data.firstPass,
      'selection.json selectedRetestsPass mismatch',
    );
  }
  return selection;
}

function inspectReleaseEvidence({ allowMissing }) {
  if (!fs.existsSync(releaseEvidenceScript)) {
    if (allowMissing) {
      logSafe('[Evidence] scripts/check-release-evidence.mjs not found; skipped in --dry-run.');
      return null;
    }
    assert.fail('Missing scripts/check-release-evidence.mjs');
  }
  if (!allowMissing) {
    assert.ok(fs.existsSync(releaseReadmePath), `Missing benchmarks/${EVIDENCE_ARCHIVE_REVISION}/README.md`);
  }

  const data = runNodeJson(releaseEvidenceScript);
  assert.equal(typeof data.revision, 'string', 'Evidence missing revision');
  assert.equal(
    data.revision,
    EVIDENCE_ARCHIVE_REVISION,
    `Evidence revision mismatch: expected ${EVIDENCE_ARCHIVE_REVISION}, got ${data.revision}`,
  );
  assert.ok(Array.isArray(data.expected) && data.expected.length > 0, 'Evidence missing expected case list');
  assert.equal(typeof data.firstPass, 'number', 'Evidence missing numeric firstPass');
  assert.equal(typeof data.passed, 'number', 'Evidence missing numeric passed');
  assert.equal(typeof data.total, 'number', 'Evidence missing numeric total');
  assert.equal(typeof data.complete, 'number', 'Evidence missing numeric complete');
  assert.ok(Array.isArray(data.results), 'Evidence missing results array');

  for (const r of data.results) {
    assert.equal(typeof r.id, 'string', 'Result item missing id');
    assert.equal(typeof r.vendor, 'string', 'Result item missing vendor');
    assert.equal(typeof r.blocked, 'boolean', `${r.vendor} missing boolean blocked`);
    assert.equal(typeof r.firstPass, 'number', `${r.vendor} missing numeric firstPass`);
    assert.equal(typeof r.recovered, 'number', `${r.vendor} missing numeric recovered`);
    assert.equal(typeof r.passed, 'number', `${r.vendor} missing numeric passed`);
  }

  const selection = loadSelectionRecord(data.revision, data);
  const caseCount = data.expected.length;
  const blockedVendors = data.results.filter((r) => r.blocked).map((r) => r.vendor);
  const recoveredTotal = data.passed - data.firstPass;
  const firstSummary = selection
    ? `选定首轮=${selection.selectedFullSuitesPass}/${selection.totalCases} (原始首轮=${selection.initialDispatch.passedCases}/${selection.initialDispatch.totalCases})`
    : `首轮=${data.firstPass}/${data.total}`;
  const finalSummary =
    recoveredTotal > 0
      ? `最终=${data.passed}/${data.total} (复测 +${recoveredTotal})`
      : `最终=${data.passed}/${data.total}`;
  const passSummary = `${firstSummary} | ${finalSummary}`;
  const blockedSummary = blockedVendors.length > 0 ? blockedVendors.join(', ') : '无';
  logSafe(
    `[Evidence] revision=${data.revision} | ${passSummary} | 满分厂商=${data.complete}/${data.results.length} | 拦截厂商=${blockedSummary}`,
  );
  const firstLabel = selection ? '选定首轮' : '首轮';
  const replacedProvider = selection?.selectedFullSuiteReplacement?.provider ?? null;
  const subsetRetest = selection?.subsetRetests ?? null;
  for (const r of data.results) {
    let retestDetail = '';
    if (
      r.recovered > 0 &&
      subsetRetest &&
      subsetRetest.provider === r.id &&
      Array.isArray(subsetRetest.firstFailedCases) &&
      typeof subsetRetest.firstRetestPass === 'number' &&
      typeof subsetRetest.selectedRetestPass === 'number'
    ) {
      const subsetTotal = subsetRetest.firstFailedCases.length;
      retestDetail = `, 两轮 ${subsetRetest.firstRetestPass}/${subsetTotal}->${subsetRetest.selectedRetestPass}/${subsetTotal}`;
    }
    const retryPart =
      r.recovered > 0
        ? `, 最终 ${r.passed}/${caseCount} (复测 +${r.recovered}${retestDetail})`
        : `, 最终 ${r.passed}/${caseCount}`;
    const note = r.blocked
      ? ' | HTTP 403 blocked'
      : replacedProvider && r.id === replacedProvider
        ? ' | 整套换路由替换'
        : '';
    logSafe(
      `  - ${r.vendor} (${r.model}, ${r.protocol}/${r.route}): ${firstLabel} ${r.firstPass}/${caseCount}${retryPart}${note}`,
    );
  }
  return data;
}

async function main() {
  if (showHelp) {
    logSafe(`CircuitGuard 新版参赛演示脚本（运行当前源码 · 多模型归档基线: ${EVIDENCE_ARCHIVE_REVISION}）
用法:
  node scripts/demo-walkthrough.mjs --dry-run   离线预检（校验 8 工程 24 源文件、离线断言与多模型归档基线 ${EVIDENCE_ARCHIVE_REVISION} 证据接口，不启动 EDA/模型）
  node scripts/demo-walkthrough.mjs             交互式真机录屏演示（按 Enter 逐幕推进）
  node scripts/demo-walkthrough.mjs --auto      连续自动真机录屏演示`);
    return;
  }

  banner(`CircuitGuard 新版参赛演示脚手架 (当前源码 · 8工程24源文件 · 多模型归档基线 ${EVIDENCE_ARCHIVE_REVISION} · 多厂商x7用例)`);
  logSafe(`Mode: ${isDryRun ? 'DRY-RUN (offline only)' : isAuto ? 'AUTO-RUN' : 'INTERACTIVE'}`);

  verifyFixturesOffline();

  if (isDryRun) {
    inspectReleaseEvidence({ allowMissing: true });
    logSafe('[Dry-Run] Offline verification completed cleanly.');
    return;
  }

  const runner = new LcedaRunner({ timeoutMs: 240_000 });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-demo-walk-'));
  extraRedactPaths.push({ raw: tmpRoot, token: '<tmpDir>' });

  try {
    await waitEnter('Scene 1: 严格格式验证 (verify:strict) + 环境探针 (doctor) + Case-04 零误报基线');
    banner('Scene 1 / 6: 8 工程 24 源文件严格验证 (0错误19警告) + doctor + Case-04');

    const strictReport = runNodeJson(strictScript);
    assert.equal(strictReport.strict, true);
    assert.equal(strictReport.passed, true);
    assert.equal(strictReport.checkedProjects, 8);
    assert.equal(strictReport.checkedFiles, 24);
    assert.equal(strictReport.totals?.errors, 0);
    assert.equal(strictReport.totals?.warnings, 19);
    logSafe(
      `[verify:strict] passed=${strictReport.passed}, projects=${strictReport.checkedProjects}, files=${strictReport.checkedFiles}, errors=${strictReport.totals.errors}, warnings=${strictReport.totals.warnings}`,
    );

    const doctorInfo = runNodeJson(cliBin, ['doctor', '--json']);
    assert.ok(typeof doctorInfo.executable === 'string' && doctorInfo.executable.length > 0, 'EDA CLI not detected');
    logSafe(
      `[doctor] binary=${path.basename(doctorInfo.executable)}, connected=${doctorInfo.doctor?.connected ?? false}, bridge=${doctorInfo.doctor?.bridgeVersion ?? 'unknown'}, mode=${doctorInfo.mode?.mode ?? 'unknown'}, activeSessions=${doctorInfo.activeSessionCount ?? 0}`,
    );

    const c4Dir = path.join(tmpRoot, 'case04');
    copyProjectToEmptyDir(path.join(examplesRoot, '04_clean_reference_board'), c4Dir);
    const before04 = computeProjectDigest(c4Dir);
    const fix04 = await autoFixProject(c4Dir, { runner });
    assert.equal(fix04.status, 'NO_CHANGES_NEEDED');
    assert.equal(fix04.byteIdenticalToInitial, true);
    assert.equal(fix04.pinNetDiffFromInitialCount, 0);
    assert.deepEqual(computeProjectDigest(c4Dir), before04);
    logSafe(`[Case-04] status=${fix04.status}, byteIdentical=${fix04.byteIdenticalToInitial}, pinNetDiff=0`);

    await waitEnter('Scene 2: Case-01 保留 100uF 人工复核 + Case-01B 单独调反馈五关通过');
    banner('Scene 2 / 6: Case-01 人工复核 (保留 100uF) + Case-01B 独立调反馈五关');

    const c1Dir = path.join(tmpRoot, 'case01');
    copyProjectToEmptyDir(path.join(examplesRoot, '01_ldo_dcdc_overvoltage'), c1Dir);
    const before01 = computeProjectDigest(c1Dir);
    const pre01 = auditProject(c1Dir);
    logSafe(`Case-01 pre-audit: ${pre01.findings.map((f) => `${f.code}: ${f.title}`).join(' | ')}`);

    // Opening an editor may refresh the manifest. Keep the no-write proof independent.
    const renderDir = path.join(tmpRoot, 'case01_render');
    copyProjectToEmptyDir(c1Dir, renderDir);
    const vis01 = exportVisualAuditReport(runner, renderDir, auditProject(renderDir), {
      outDir: path.join(tmpRoot, 'case01_report'),
      captureScreenshots: true,
      timeoutMs: 240_000,
    });
    assert.ok(vis01.markdownPath && fs.existsSync(vis01.markdownPath), 'Expected visual report markdown');
    assert.equal(vis01.schematicMarkersHighlighted, 5, 'Expected 5 schematic markers in Case-01 visual report');
    assert.equal(vis01.pcbMarkersHighlighted, 5, 'Expected 5 PCB markers in Case-01 visual report');
    assertValidNonBlankPng(vis01.schematicPngPath, 'Case-01 schematic');
    assertValidNonBlankPng(vis01.pcbPngPath, 'Case-01 PCB');
    logSafe(
      `Case-01 report -> ${vis01.markdownPath} (schMarkers=${vis01.schematicMarkersHighlighted}, pcbMarkers=${vis01.pcbMarkersHighlighted})`,
    );

    const fix01 = await autoFixProject(c1Dir, { runner });
    assert.equal(fix01.status, 'MANUAL_REVIEW_REQUIRED');
    assert.deepEqual(fix01.appliedFixes, []);
    assert.equal(fix01.gates, null);
    assert.equal(fix01.postAudit.counts.critical, 2);
    assert.equal(fix01.byteIdenticalToInitial, true);
    assert.match((fix01.manualReviewReasons ?? []).join(' '), /C1.*100uF.*1206/i);
    assert.deepEqual(computeProjectDigest(c1Dir), before01);
    logSafe(
      `[Case-01] status=${fix01.status}, postCritical=${fix01.postAudit.counts.critical}, byteIdentical=${fix01.byteIdenticalToInitial}`,
    );

    const c1bDir = path.join(tmpRoot, 'case01b');
    copyProjectToEmptyDir(path.join(examplesRoot, '01b_feedback_only'), c1bDir);
    const fix01b = await autoFixProject(c1bDir, { runner });
    assert.equal(fix01b.status, 'FIXED_VERIFIED', fix01b.rollbackReason);
    assert.equal(fix01b.gates?.allPassed, true);
    assert.equal(fix01b.gates?.pcbDrc?.repourOk, true);
    assert.equal(fix01b.gates?.ratlines?.unroutedCount, 0);
    assert.equal(fix01b.gates?.netlistAndSemantic?.crossDomainDiffCount, 0);
    assert.deepEqual(fix01b.gates?.netlistAndSemantic?.routeNets, []);
    assert.deepEqual(fix01b.gates?.netlistAndSemantic?.unexpectedGeometry, []);
    assert.deepEqual(fix01b.gates?.netlistAndSemantic?.unexpectedChanges, []);
    assert.equal(fix01b.pinNetDiffFromInitialCount, 0);
    assert.equal(fix01b.postAudit.counts.critical, 0);
    const after01b = auditProject(c1bDir);
    assert.equal(after01b.hsg.componentsByDesignator.C1?.lcscPart, 'C29823');
    const vddMcu = after01b.rails.VDD_MCU?.voltageV;
    assert.ok(typeof vddMcu === 'number' && Math.abs(vddMcu - 3.3) <= 0.066, `VDD_MCU out of range: ${vddMcu}`);
    logSafe(`[Case-01B] status=${fix01b.status}, 5-Gates=true, VDD_MCU=${vddMcu}V, C1=C29823, routeNets=[]`);

    await waitEnter('Scene 3: Case-05A 强推 45mil 规则冲突 -> 真实 DRC/飞线拦截 + SHA-256 字节回滚');
    banner('Scene 3 / 6: Case-05A (真实 DRC/飞线违例 + 字节级回滚 ROLLBACK_SAFE)');

    const c5aDir = path.join(tmpRoot, 'case05a');
    copyProjectToEmptyDir(path.join(examplesRoot, '05a_conflict_rollback'), c5aDir);
    const before5a = computeProjectDigest(c5aDir);
    const rbRes = await autoFixProject(c5aDir, {
      runner,
      auditOptions: { minPowerTrackWidthMil: 45 },
    });
    assert.equal(rbRes.status, 'ROLLBACK_SAFE');
    assert.equal(rbRes.gates?.allPassed, false);
    const drcViolations = rbRes.gates.pcbDrc?.violations?.length ?? 0;
    const unroutedCount = rbRes.gates.ratlines?.unroutedCount ?? 0;
    assert.ok(drcViolations > 0 || unroutedCount > 0, 'Expected real PCB DRC violation or unrouted ratlines');
    assert.equal(rbRes.byteIdenticalToInitial, true);
    assert.equal(rbRes.pinNetDiffFromInitialCount, 0);
    assert.deepEqual(computeProjectDigest(c5aDir), before5a);
    logSafe(
      `[Case-05A] status=${rbRes.status}, drcViolations=${drcViolations}, unroutedRatlines=${unroutedCount}, byteIdentical=${rbRes.byteIdenticalToInitial}, pinNetDiff=0`,
    );

    await waitEnter('Scene 4: Case-05B 离线未知冷门器件 -> PART_SPEC_UNKNOWN 防幻觉');
    banner('Scene 4 / 6: Case-05B (离线防幻觉护栏 PART_SPEC_UNKNOWN)');

    const c5bDir = path.join(tmpRoot, 'case05b');
    copyProjectToEmptyDir(path.join(examplesRoot, '05b_unknown_part_offline'), c5bDir);
    const before5b = computeProjectDigest(c5bDir);
    const a5b = auditProject(c5bDir);
    assert.equal(a5b.counts.critical, 0);
    assert.ok(a5b.findings.some((f) => f.code === 'PART_SPEC_UNKNOWN'));
    assert.deepEqual(computeProjectDigest(c5bDir), before5b);
    logSafe(`[Case-05B] ${a5b.findings.map((f) => `${f.code} [${f.severity}] -> ${f.title}`).join(' | ')}`);

    await waitEnter(`Scene 5: 多模型归档基线 (${EVIDENCE_ARCHIVE_REVISION}) 多厂商 x 7 用例发布证据核验`);
    banner(`Scene 5 / 6: 多模型归档基线 ${EVIDENCE_ARCHIVE_REVISION} 实测证据 (全量核验 · 动态统计拦截厂商)`);
    inspectReleaseEvidence({ allowMissing: false });

    await waitEnter('Scene 6: 提交合规预检 (scripts/preflight-check.mjs)');
    banner('Scene 6 / 6: 合规与防泄露预检');
    const preRes = spawnSync(process.execPath, [preflightScript], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
    });
    if (preRes.error) throw preRes.error;
    assert.equal(preRes.status, 0, `preflight-check failed: ${sanitizeText(preRes.stderr || preRes.stdout)}`);
    logSafe((preRes.stdout || '').trim());
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    extraRedactPaths.length = 0;
  }
}

await main();
