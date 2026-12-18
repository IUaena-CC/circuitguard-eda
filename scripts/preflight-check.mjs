import { isVerifiedRun } from '../benchmarks/evidence.mjs';
import { getBoardTarget } from '../src/fixer/board-target.ts';
import { resolveEprj3Project } from '../src/parser/index.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildHardwareSemanticGraph } from '../src/parser/hsg-builder.ts';
import { getCuratedDbStats } from '../src/specs/datasheet-db.ts';
import { CIRCUITGUARD_TOOLS } from '../src/tools/registry.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');

function checkFileNonEmpty(relPath) {
  const abs = path.join(repoRoot, relPath);
  assert.ok(fs.existsSync(abs), `Missing required deliverable: ${relPath}`);
  const stat = fs.statSync(abs);
  assert.ok(stat.size > 0, `Deliverable is empty: ${relPath}`);
}

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail });
};

// 1. Required deliverables
try {
  const required = [
    'README.md',
    'LICENSE',
    'SKILL.md',
    '.env.example',
    'package.json',
    'tsconfig.json',
    'docs/PROPOSAL.md',
    'docs/ACCEPTANCE.md',
    'docs/API_VERIFICATION_REPORT.md',
    'benchmarks/multi_model_matrix.md',
    'benchmarks/run_multi_model_bench.mjs',
    'scripts/verify-cases.mjs',
    'bin/circuitguard.mjs',
    'bin/circuitguard-mcp.mjs',
  ];
  for (const f of required) checkFileNonEmpty(f);
  record('Required deliverables', true, `${required.length}/${required.length} present & non-empty`);
} catch (err) {
  record('Required deliverables', false, err instanceof Error ? err.message : String(err));
}

// 2. Competition hashtags in README.md & docs/PROPOSAL.md
try {
  const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
  const proposal = fs.readFileSync(path.join(repoRoot, 'docs/PROPOSAL.md'), 'utf8');
  const tag1 = '#嘉立创EDA AI生态热身赛';
  const tag2 = '#嘉立创EDA CLI API AI硬件开发工具生态热身赛';
  assert.ok(readme.includes(tag1) && readme.includes(tag2), 'Missing hashtags in README.md');
  assert.ok(proposal.includes(tag1) && proposal.includes(tag2), 'Missing hashtags in docs/PROPOSAL.md');
  record('Competition hashtags', true, 'Official topic and project tag verified in README.md & PROPOSAL.md');
} catch (err) {
  record('Competition hashtags', false, err instanceof Error ? err.message : String(err));
}

// 3. Git secret & path hygiene
try {
  if (fs.existsSync(path.join(repoRoot, '.env'))) {
    execFileSync('git', ['check-ignore', '-q', '.env'], { cwd: repoRoot });
  }
  const trackedOut = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  const trackedFiles = trackedOut.split(/\r?\n/).filter(Boolean);
  assert.ok(!trackedFiles.includes('.env'), '.env must NEVER be tracked in git');

  const secretHits = [];
  for (const rel of trackedFiles) {
    if (rel.endsWith('.png') || rel.endsWith('.eprj3') || rel.endsWith('.esch2') || rel.endsWith('.epcb2') || rel.endsWith('.epan2')) {
      continue;
    }
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    if (/sk-[A-Za-z0-9]{16,}/.test(content)) {
      secretHits.push(`${rel} (API key pattern)`);
    }
    if (/(?:[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}|\/home\/|\/Users\/)[^\s"'`<>]+/i.test(content)) {
      secretHits.push(`${rel} (hardcoded user home path)`);
    }
  }
  assert.equal(secretHits.length, 0, `Potential secret key detected in: ${secretHits.join(', ')}`);
  record('Secret & gitignore hygiene', true, `${trackedFiles.length} tracked files scanned cleanly`);
} catch (err) {
  record('Secret & gitignore hygiene', false, err instanceof Error ? err.message : String(err));
}

// 4. All 6 benchmark .eprj3 projects parse cleanly
try {
  const expectedFolders = [
    '01_ldo_dcdc_overvoltage',
    '01b_feedback_only',
    '01c_symbol_mismatch',
    '02_typec_i2c_power_track',
    '03_level_mismatch_decoupling',
    '04_clean_reference_board',
    '05a_conflict_rollback',
    '05b_unknown_part_offline',
  ];
  for (const dir of expectedFolders) {
    getBoardTarget(resolveEprj3Project(path.join(repoRoot, 'examples', dir)));
    const hsg = buildHardwareSemanticGraph(path.join(repoRoot, 'examples', dir));
    assert.ok(hsg.summary.componentCount > 0, `${dir} parsed 0 components`);
  }
  record('Benchmark .eprj3 fixtures', true, `${expectedFolders.length} projects parsed cleanly`);
} catch (err) {
  record('Benchmark .eprj3 fixtures', false, err instanceof Error ? err.message : String(err));
}

// 5. Curated datasheet library & 12-tool registry invariants
try {
  const dbStats = getCuratedDbStats();
  assert.ok(dbStats.totalFamilies >= 50, `Expected >=50 IC families, got ${dbStats.totalFamilies}`);
  assert.equal(CIRCUITGUARD_TOOLS.length, 12, `Expected 12 tools, got ${CIRCUITGUARD_TOOLS.length}`);
  record('Specs DB & 12-Tool registry', true, `${dbStats.totalFamilies} datasheet families, ${CIRCUITGUARD_TOOLS.length} MCP/CLI tools`);
} catch (err) {
  record('Specs DB & 12-Tool registry', false, err instanceof Error ? err.message : String(err));
}

// 6. Multi-vendor logs commit consistency & current readiness
let verifiedVendorCount = 0;
try {
  const logsDir = path.join(repoRoot, 'benchmarks/logs');
  const logs = fs.existsSync(logsDir)
    ? fs.readdirSync(logsDir).filter((f) => f.endsWith('.json'))
    : [];
  const commits = new Set();
  const passedVendors = new Set();
  for (const file of logs) {
    const rec = JSON.parse(fs.readFileSync(path.join(logsDir, file), 'utf8'));
    const archiveIds = ['Case-01', 'Case-02', 'Case-03', 'Case-04', 'Case-05A', 'Case-05B'];
    if (rec.allPassed) {
      assert.ok(isVerifiedRun(rec, archiveIds) && rec.gitCommit === '8b3455d', 'Invalid historical evidence: ' + file);
      passedVendors.add(rec.vendorName || rec.providerId);
      if (rec.gitCommit) commits.add(rec.gitCommit);
    }
  }
  verifiedVendorCount = passedVendors.size;
  assert.ok(verifiedVendorCount > 0 && commits.size === 1, `Multi-vendor logs span multiple commits: ${Array.from(commits).join(', ')}`);
  record(
    'Historical logs (not current validation)',
    true,
    `${verifiedVendorCount} verified vendor(s) (${Array.from(passedVendors).join(', ') || 'none'}); commit=${Array.from(commits)[0] || 'N/A'}`,
  );
} catch (err) {
  record('Historical logs (not current validation)', false, err instanceof Error ? err.message : String(err));
}

console.log('\n| Check | Status | Details |');
console.log('| --- | --- | --- |');
for (const c of checks) {
  console.log(`| ${c.name} | ${c.ok ? 'PASS' : 'FAIL'} | ${c.detail} |`);
}
console.log('');

if (verifiedVendorCount < 10) {
  console.log(
    `[Notice] Freeze checklist still pending for final submission: verified vendors=${verifiedVendorCount}/10+ and demo video recording.`,
  );
}

if (checks.some((c) => !c.ok)) {
  process.exitCode = 1;
}
