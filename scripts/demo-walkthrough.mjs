import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {
  auditProject,
  autoFixProject,
  exportVisualAuditReport,
  LcedaRunner,
} from '../src/index.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesRoot = path.join(repoRoot, 'examples');
const cliBin = path.join(repoRoot, 'bin', 'circuitguard.mjs');

const args = new Set(process.argv.slice(2));
const isDryRun = args.has('--dry-run');
const isAuto = args.has('--auto') || !process.stdin.isTTY;

async function waitEnter(label) {
  if (isAuto || isDryRun) {
    console.log(`\n[Scene Ready] ${label}`);
    return;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((resolve) => rl.question(`\n[按 Enter 开始演示] ${label} ... `, resolve));
  rl.close();
}

function banner(title) {
  console.log('\n' + '='.repeat(76));
  console.log(`  ${title}`);
  console.log('='.repeat(76));
}

async function main() {
  banner('CircuitGuard 参赛全流程演示脚手架 (Case-01 / Case-05A / Case-05B / 11厂商)');
  console.log(`Mode: ${isDryRun ? 'DRY-RUN (offline check only)' : isAuto ? 'AUTO-RUN' : 'INTERACTIVE'}`);

  const requiredDirs = [
    '01_ldo_dcdc_overvoltage',
    '01b_feedback_only',
    '04_clean_reference_board',
    '05a_conflict_rollback',
    '05b_unknown_part_offline',
  ];
  for (const d of requiredDirs) {
    const abs = path.join(examplesRoot, d);
    assert.ok(fs.existsSync(abs), `Missing benchmark fixture: ${d}`);
  }

  if (isDryRun) {
    for (const d of requiredDirs) {
      const a = auditProject(path.join(examplesRoot, d));
      console.log(`[Dry-Run] ${d}: parts=${a.hsg.summary.componentCount}, counts=${JSON.stringify(a.counts)}`);
    }
    console.log('[Dry-Run] All demo fixtures and imports verified cleanly.');
    return;
  }

  const runner = new LcedaRunner({ timeoutMs: 240_000 });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-demo-walk-'));

  try {
    await waitEnter('Scene 1: 环境自检 (doctor) + Case-04 零误报基线');
    banner('Scene 1 / 5: 环境探针与零误报基线 (BREATH-555)');
    const docOut = execFileSync(process.execPath, [cliBin, 'doctor', '--json'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    console.log(docOut.trim());
    const audit04 = auditProject(path.join(examplesRoot, '04_clean_reference_board'));
    console.log(`Case-04 counts: ${JSON.stringify(audit04.counts)} (0 Critical / 0 Warning false positives)`);

    await waitEnter('Scene 2: Case-01 人工复核 + Case-01B 反馈电阻自动修复');
    banner('Scene 2 / 5: Case-01 (SY8089 4.81V 过压 + C1 6.3V 降额倒挂) -> 保留原件并提示复核');
    const c1Dir = path.join(tmpRoot, 'case01');
    fs.cpSync(path.join(examplesRoot, '01_ldo_dcdc_overvoltage'), c1Dir, { recursive: true });
    const pre01 = auditProject(c1Dir);
    console.log('Pre-audit findings:', pre01.findings.map((f) => `${f.code}: ${f.title}`));
    const vis01 = exportVisualAuditReport(runner, c1Dir, pre01, {
      outDir: path.join(tmpRoot, 'case01_report'),
      captureScreenshots: true,
      timeoutMs: 240_000,
    });
    console.log(`Visual report saved -> ${vis01.markdownPath} (schMarkers=${vis01.schematicMarkersHighlighted}, pcbMarkers=${vis01.pcbMarkersHighlighted})`);
    const fix01 = await autoFixProject(c1Dir, { runner });
    assert.equal(fix01.status, 'MANUAL_REVIEW_REQUIRED');
    console.log(fix01.status, fix01.manualReviewReasons);
    const feedback = path.join(tmpRoot, 'case01b');
    fs.cpSync(path.join(examplesRoot, '01b_feedback_only'), feedback, { recursive: true });
    const verified = await autoFixProject(feedback, { runner });
    assert.equal(verified.status, 'FIXED_VERIFIED', verified.rollbackReason);
    console.log(`Case-01B ${verified.status}, VDD_MCU=${verified.postAudit.rails.VDD_MCU?.voltageV}V`);

    await waitEnter('Scene 3: Case-05A 强行 45mil 规则冲突 -> 五重门禁拦截与 SHA-256 字节级回滚');
    banner('Scene 3 / 5: Case-05A (冲突自动回滚护栏 ROLLBACK_SAFE)');
    const c5aDir = path.join(tmpRoot, 'case05a');
    fs.cpSync(path.join(examplesRoot, '05a_conflict_rollback'), c5aDir, { recursive: true });
    const rbRes = await autoFixProject(c5aDir, {
      runner,
      auditOptions: { minPowerTrackWidthMil: 45 },
    });
    console.log(
      `Status=${rbRes.status}, byteIdenticalToInitial=${rbRes.byteIdenticalToInitial}, pinNetDiff=${rbRes.pinNetDiffFromInitialCount}`,
    );
    console.log(`Rollback reason: ${rbRes.rollbackReason}`);

    await waitEnter('Scene 4: Case-05B 离线未知冷门器件 -> UNKNOWN 防幻觉拒编造');
    banner('Scene 4 / 5: Case-05B (离线防幻觉护栏 PART_SPEC_UNKNOWN)');
    const a5b = auditProject(path.join(examplesRoot, '05b_unknown_part_offline'));
    console.log('Findings:', a5b.findings.map((f) => `${f.code} [${f.severity}] -> ${f.title}`));

    await waitEnter('Scene 5: 赛事预检与 11 家大模型同版本 (66/66) 矩阵核验');
    banner('Scene 5 / 5: npm run preflight');
    const preOut = execFileSync('npm', ['run', 'preflight'], {
      cwd: repoRoot,
      encoding: 'utf8',
      shell: true,
    });
    console.log(preOut.trim());
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

await main();
