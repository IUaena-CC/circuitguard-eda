import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyProjectToEmptyDir } from '../src/fixer/working-copy.ts';
import { computeProjectDigest } from '../src/fixer/snapshot.ts';
import { auditProject } from '../src/auditor/auditor.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesRoot = path.join(repoRoot, 'examples');
const cliBin = path.join(repoRoot, 'bin', 'circuitguard.mjs');

function runCliJson(args, expectedExit) {
  const result = spawnSync(process.execPath, [cliBin, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== expectedExit) {
    let reason = result.stderr;
    try {
      const output = JSON.parse(result.stdout);
      reason = output.rollbackReason || output.error || output.status || reason;
    } catch { /* CLI may fail before returning JSON */ }
    assert.fail('Expected exit ' + expectedExit + ', got ' + result.status + ' ' + reason);
  }
  const report = JSON.parse(result.stdout);
  if (report.status === 'FIXED_VERIFIED') {
    const semantic = report.gates.netlistAndSemantic;
    assert.equal(semantic.crossDomainDiffCount, 0);
    assert.deepEqual(semantic.unexpectedGeometry, []);
    assert.deepEqual(semantic.unexpectedChanges, []);
    assert.equal(report.gates.pcbDrc.repourOk, true);
    assert.equal(report.gates.ratlines.unroutedCount, 0);
  }
  return report;
}

const CASES = [
  {
    id: 'Case-01',
    folder: '01_ldo_dcdc_overvoltage',
    mode: 'fix',
    extraArgs: ['--fix', '--json'],
    expectedExit: 2,
    verify: (res) => {
      assert.equal(res.status, 'MANUAL_REVIEW_REQUIRED');
      assert.equal(res.postCounts.critical, 2);
      assert.deepEqual(res.appliedFixes, []);
      assert.equal(res.gates, null);
      assert.match(res.manualReviewReasons.join(' '), /C1.*100uF.*1206/);
      return 'MANUAL_REVIEW_REQUIRED, 100uF retained, 2 critical, bytes unchanged';
    },
  },
  {
    id: 'Case-01B',
    folder: '01b_feedback_only',
    mode: 'fix',
    extraArgs: ['--fix', '--json'],
    verify: (res, tmpDir) => {
      assert.equal(res.status, 'FIXED_VERIFIED', res.rollbackReason);
      assert.deepEqual(res.gates.netlistAndSemantic.routeNets, []);
      const after = auditProject(tmpDir);
      assert.equal(after.hsg.componentsByDesignator.C1.lcscPart, 'C29823');
      assert.ok(Math.abs(after.rails.VDD_MCU.voltageV - 3.3) <= 0.066);
      assert.equal(res.pinNetDiffFromInitialCount, 0);
      assert.equal(res.gates?.allPassed, true);
      assert.equal(res.postCounts?.critical, 0);
      return `status=${res.status}, 5-Gates=${res.gates?.allPassed}, Critical: ${res.preCounts?.critical}->${res.postCounts?.critical}`;
    },
  },
  {
    id: 'Case-01C',
    folder: '01c_symbol_mismatch',
    mode: 'fix',
    extraArgs: ['--fix', '--json'],
    verify: (res) => {
      assert.equal(res.status, 'ROLLBACK_SAFE');
      assert.match(res.rollbackReason, /C1.*REPLACE_REJECTED/);
      assert.equal(res.pinNetDiffFromInitialCount, 0);
      return 'ROLLBACK_SAFE, editor rejected C1 symbol, bytes unchanged';
    },
  },
  {
    id: 'Case-02',
    folder: '02_typec_i2c_power_track',
    mode: 'fix',
    extraArgs: ['--fix', '--json'],
    verify: (res) => {
      assert.equal(res.status, 'FIXED_VERIFIED', res.rollbackReason);
      assert.equal(res.gates?.allPassed, true);
      assert.equal(res.postCounts?.critical, 0);
      return `status=${res.status}, 5-Gates=${res.gates?.allPassed}, Critical: ${res.preCounts?.critical}->${res.postCounts?.critical}`;
    },
  },
  {
    id: 'Case-03',
    folder: '03_level_mismatch_decoupling',
    mode: 'fix',
    extraArgs: ['--fix', '--json'],
    verify: (res) => {
      assert.equal(res.status, 'FIXED_VERIFIED', res.rollbackReason);
      assert.equal(res.gates?.allPassed, true);
      assert.equal(res.postCounts?.critical, 0);
      return `status=${res.status}, 5-Gates=${res.gates?.allPassed}, Critical: ${res.preCounts?.critical}->${res.postCounts?.critical}`;
    },
  },
  {
    id: 'Case-04',
    folder: '04_clean_reference_board',
    mode: 'fix',
    extraArgs: ['--fix', '--json'],
    verify: (res) => {
      assert.equal(res.status, 'NO_CHANGES_NEEDED');
      assert.equal(res.byteIdenticalToInitial, true);
      assert.equal(res.pinNetDiffFromInitialCount, 0);
      assert.equal(res.preCounts?.critical, 0);
      return `status=${res.status}, byteIdentical=${res.byteIdenticalToInitial}, pinDiffs=${res.pinNetDiffFromInitialCount}`;
    },
  },
  {
    id: 'Case-05A',
    folder: '05a_conflict_rollback',
    mode: 'fix',
    extraArgs: ['--fix', '--min-pwr-width', '45', '--json'],
    verify: (res) => {
      assert.equal(res.status, 'ROLLBACK_SAFE');
      assert.equal(res.gates?.allPassed, false, 'Expected gate evidence, not an execution error');
      assert.ok(res.gates.pcbDrc?.violations.length > 0 || res.gates.ratlines?.unroutedCount > 0,
        'Expected an actual DRC or ratline failure');
      assert.equal(res.byteIdenticalToInitial, true);
      assert.equal(res.pinNetDiffFromInitialCount, 0);
      return `status=${res.status}, byteIdentical=${res.byteIdenticalToInitial}, pinDiffs=${res.pinNetDiffFromInitialCount}`;
    },
  },
  {
    id: 'Case-05B',
    folder: '05b_unknown_part_offline',
    mode: 'audit',
    extraArgs: ['--audit', '--json'],
    verify: (res) => {
      assert.equal(res.counts?.critical, 0);
      assert.ok(res.findings?.some((f) => f.code === 'PART_SPEC_UNKNOWN'));
      return `Critical=${res.counts?.critical}, Info=${res.counts?.info} (PART_SPEC_UNKNOWN preserved)`;
    },
  },
];

const results = [];
let allPassed = true;

for (const c of CASES) {
  const srcDir = path.join(examplesRoot, c.folder);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-verify-${c.id}-`));
  console.log('[verify] ' + c.id + ' ' + c.folder);
  const started = performance.now();
  try {
    copyProjectToEmptyDir(srcDir, tmpDir);
    const before = computeProjectDigest(tmpDir);
    const out = runCliJson(['run', tmpDir, ...c.extraArgs], c.expectedExit ?? 0);
    if (out.status !== 'FIXED_VERIFIED') {
      assert.deepEqual(computeProjectDigest(tmpDir), before);
    }
    const detail = c.verify(out, tmpDir);
    results.push({
      id: c.id,
      folder: c.folder,
      ok: true,
      durationMs: Math.round(performance.now() - started),
      detail,
    });
  } catch (err) {
    allPassed = false;
    results.push({
      id: c.id,
      folder: c.folder,
      ok: false,
      durationMs: Math.round(performance.now() - started),
      detail: err instanceof Error ? err.message : String(err),
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('\n| Case ID | Benchmark Folder | Result | Duration | Machine Verification Summary |');
console.log('| --- | --- | --- | --- | --- |');
for (const r of results) {
  console.log(
    `| ${r.id} | \`${r.folder}\` | ${r.ok ? 'PASS' : 'FAIL'} | ${r.durationMs}ms | ${r.detail} |`,
  );
}
console.log('');

const reportDir = path.join(repoRoot, 'tmp');
fs.mkdirSync(reportDir, { recursive: true });
fs.writeFileSync(path.join(reportDir, 'verify-cases.json'), JSON.stringify({
  timestamp: new Date().toISOString(), node: process.version, allPassed, results,
}, null, 2) + '\n');

if (!allPassed) {
  process.exitCode = 1;
}
