import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesRoot = path.join(repoRoot, 'examples');
const cliBin = path.join(repoRoot, 'bin', 'circuitguard.mjs');

function copyDirClean(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function runCliJson(args) {
  const stdout = execFileSync(process.execPath, [cliBin, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

const CASES = [
  {
    id: 'Case-01',
    folder: '01_ldo_dcdc_overvoltage',
    mode: 'fix',
    extraArgs: ['--fix', '--json'],
    verify: (res) => {
      assert.equal(res.status, 'FIXED_VERIFIED');
      assert.equal(res.gates?.allPassed, true);
      assert.equal(res.postCounts?.critical, 0);
      return `status=${res.status}, 5-Gates=${res.gates?.allPassed}, Critical: ${res.preCounts?.critical}->${res.postCounts?.critical}`;
    },
  },
  {
    id: 'Case-02',
    folder: '02_typec_i2c_power_track',
    mode: 'fix',
    extraArgs: ['--fix', '--json'],
    verify: (res) => {
      assert.equal(res.status, 'FIXED_VERIFIED');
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
      assert.equal(res.status, 'FIXED_VERIFIED');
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
  const started = performance.now();
  try {
    copyDirClean(srcDir, tmpDir);
    const out = runCliJson(['run', tmpDir, ...c.extraArgs]);
    const detail = c.verify(out);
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

if (!allPassed) {
  process.exitCode = 1;
}
