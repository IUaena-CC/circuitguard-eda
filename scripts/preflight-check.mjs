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
import { DEFAULT_REVISION, verifyReleaseEvidence } from './check-release-evidence.mjs';

const defaultRepoRoot = path.resolve(import.meta.dirname, '..');

// Directories never scanned in source-archive mode (dependencies, scratch output, VCS metadata).
export const ARCHIVE_SKIP_DIRS = Object.freeze(['node_modules', 'tmp', 'build', 'dist', '.git']);
const BINARY_EXTS = ['.png', '.eprj3', '.esch2', '.epcb2', '.epan2'];

const sameFile = (a, b) => {
  const norm = (p) => {
    const r = fs.realpathSync.native(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
};

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Local credential files are never read: `.env` and `.env.*` (except the public `.env.example`). */
export function isLocalEnvFile(name) {
  return name === '.env' || (name.startsWith('.env.') && name !== '.env.example');
}

/**
 * Decide whether `root` is itself the top level of a Git work tree.
 * A source archive unpacked below some unrelated (parent) repository must NOT use that repository.
 */
export function detectGitRoot(root) {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root,
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (top && sameFile(top, root)) return { mode: 'git', env };
  } catch {
    // not a Git work tree (or git unavailable) -> source archive mode
  }
  return { mode: 'archive', env };
}

/** Walk the source directory with an explicit safe scope. Symlinks are never followed. */
export function listArchiveFiles(root) {
  const realRoot = fs.realpathSync.native(root);
  const files = [];
  const problems = [];
  let envSkipped = 0;
  const stack = [''];
  while (stack.length > 0) {
    const relDir = stack.pop();
    const absDir = path.join(root, relDir);
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(root, rel);
      if (entry.isSymbolicLink()) {
        let real = null;
        try {
          real = fs.realpathSync.native(abs);
        } catch {
          // dangling link: harmless, skipped
        }
        if (real && !isInside(realRoot, real)) problems.push(`${rel} (symlink escapes source directory)`);
        continue;
      }
      if (ARCHIVE_SKIP_DIRS.includes(entry.name)) continue; // also a .git gitfile
      if (entry.isDirectory()) {
        stack.push(rel);
      } else if (entry.isFile()) {
        if (isLocalEnvFile(entry.name)) envSkipped++;
        else files.push(rel);
      }
    }
  }
  return { files: files.sort(), problems, envSkipped };
}

/** Same secret / hardcoded-home-path rules for Git mode and archive mode. */
export function scanSecrets(root, relFiles) {
  const realRoot = fs.realpathSync.native(root);
  const hits = [];
  for (const rel of relFiles) {
    if (BINARY_EXTS.some((ext) => rel.endsWith(ext))) continue;
    const abs = path.join(root, rel);
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) {
      let real = null;
      try {
        real = fs.realpathSync.native(abs);
      } catch {
        /* dangling */
      }
      if (real && !isInside(realRoot, real)) hits.push(`${rel} (symlink escapes source directory)`);
      continue;
    }
    if (!st.isFile()) continue;
    const content = fs.readFileSync(abs, 'utf8');
    if (/sk-[A-Za-z0-9]{16,}/.test(content)) hits.push(`${rel} (API key pattern)`);
    if (/(?:[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}|\/home\/|\/Users\/)[^\s"'`<>]+/i.test(content)) {
      hits.push(`${rel} (hardcoded user home path)`);
    }
  }
  return hits;
}

/** Secret & hygiene check. Returns a detail string, or throws. */
export function checkSecretHygiene(root) {
  const { mode, env } = detectGitRoot(root);
  if (mode === 'git') {
    if (fs.existsSync(path.join(root, '.env'))) {
      execFileSync('git', ['check-ignore', '-q', '.env'], { cwd: root, env, stdio: 'ignore' });
    }
    const trackedOut = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files'], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    const tracked = trackedOut.split(/\r?\n/).filter(Boolean);
    assert.ok(!tracked.includes('.env'), '.env must NEVER be tracked in git');
    const hits = scanSecrets(root, tracked);
    assert.equal(hits.length, 0, `Potential secret key detected in: ${hits.join(', ')}`);
    return `${tracked.length} tracked files scanned cleanly (Git work tree)`;
  }
  const { files, problems, envSkipped } = listArchiveFiles(root);
  const hits = [...problems, ...scanSecrets(root, files)];
  assert.equal(hits.length, 0, `Potential secret key detected in: ${hits.join(', ')}`);
  return (
    `${files.length} source files scanned cleanly (source archive, no Git metadata: Git history/tracked-state NOT verified; ` +
    `skipped ${ARCHIVE_SKIP_DIRS.join('/')}` +
    (envSkipped > 0 ? `; ${envSkipped} local .env file(s) present but never read` : '') +
    ')'
  );
}

const isCount = (v) => Number.isInteger(v) && v >= 0;

/** Validate the strict format-validation report against its schema and its own per-file results. */
export function validateStrictReport(r, label = 'strict report') {
  const bad = (msg) => {
    throw new Error(`Invalid ${label}: ${msg}`);
  };
  if (!r || typeof r !== 'object' || Array.isArray(r)) bad('not a JSON object');
  if (r.strict !== true) bad('strict must be true');
  if (r.passed !== true) bad('passed must be true');
  if (r.expectedProjects !== 8) bad(`expectedProjects must be 8, got ${JSON.stringify(r.expectedProjects)}`);
  if (r.checkedProjects !== 8) bad(`checkedProjects must be 8, got ${JSON.stringify(r.checkedProjects)}`);
  if (r.checkedFiles !== 24) bad(`checkedFiles must be 24, got ${JSON.stringify(r.checkedFiles)}`);
  for (const k of ['missingProjects', 'missingFiles', 'manifestIssues']) {
    if (!Array.isArray(r[k]) || r[k].length !== 0) bad(`${k} must be an empty array`);
  }
  const t = r.totals;
  if (!t || typeof t !== 'object') bad('missing totals');
  if (t.files !== 24) bad(`totals.files must be 24, got ${JSON.stringify(t.files)}`);
  if (t.passedFiles !== 24) bad(`totals.passedFiles must be 24, got ${JSON.stringify(t.passedFiles)}`);
  if (t.failedFiles !== 0) bad(`totals.failedFiles must be 0, got ${JSON.stringify(t.failedFiles)}`);
  if (t.errors !== 0) bad(`totals.errors must be 0, got ${JSON.stringify(t.errors)}`);
  if (!isCount(t.warnings) || !isCount(t.info)) bad('totals.warnings/info must be non-negative integers');
  if (!Array.isArray(r.files) || r.files.length !== 24) {
    bad(`files must list 24 results, got ${Array.isArray(r.files) ? r.files.length : typeof r.files}`);
  }
  const projects = new Set();
  const seen = new Set();
  let warnings = 0;
  let info = 0;
  r.files.forEach((f, i) => {
    if (!f || typeof f !== 'object') bad(`files[${i}] is not an object`);
    if (typeof f.file !== 'string' || typeof f.project !== 'string') bad(`files[${i}] missing file/project`);
    if (seen.has(f.file)) bad(`duplicate result for ${f.file}`);
    seen.add(f.file);
    projects.add(f.project);
    if (f.ok !== true || f.topOk !== true || f.nestedOk !== true) bad(`${f.file} did not pass (ok/topOk/nestedOk must be true)`);
    if (f.errors !== 0) bad(`${f.file} errors must be 0`);
    if (f.error !== null && f.error !== undefined) bad(`${f.file} has error: ${String(f.error)}`);
    if (Array.isArray(f.failureSamples) && f.failureSamples.length > 0) bad(`${f.file} has failureSamples`);
    if (!isCount(f.warnings) || !isCount(f.info)) bad(`files[${i}] warnings/info must be non-negative integers`);
    warnings += f.warnings;
    info += f.info;
  });
  if (projects.size !== 8) bad(`results cover ${projects.size} projects, expected 8`);
  if (warnings !== t.warnings) bad(`totals.warnings (${t.warnings}) disagrees with results (${warnings})`);
  if (info !== t.info) bad(`totals.info (${t.info}) disagrees with results (${info})`);
  return { files: r.files.length, projects: projects.size, warnings };
}

/** Current-revision (89387b4) release evidence archive, verified offline from the source tree. */
export function checkCurrentEvidence(root, revision = DEFAULT_REVISION) {
  const archive = path.join(root, 'benchmarks', revision);
  const report = path.join(root, 'docs', 'reports', `strict-${revision}.json`);
  assert.ok(fs.existsSync(report) && fs.statSync(report).size > 0, `Missing current strict report: docs/reports/strict-${revision}.json`);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(report, 'utf8'));
  } catch (err) {
    throw new Error(`Invalid JSON in strict report strict-${revision}.json: ${err instanceof Error ? err.message : String(err)}`);
  }
  const strict = validateStrictReport(parsed, `strict-${revision}.json`);
  const summary = verifyReleaseEvidence({ root: archive, revision });
  assert.ok(summary.complete > 0, `Current evidence ${revision} has no fully passing vendor`);
  return { summary, detail: `${revision}: firstPass=${summary.firstPass} complete=${summary.complete} passed=${summary.passed}/${summary.total}; strict ${strict.files} files/${strict.projects} projects, 0 errors, ${strict.warnings} warnings` };
}

export function runPreflight(repoRoot = defaultRepoRoot) {
  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
  };
  const errMsg = (err) => (err instanceof Error ? err.message : String(err));

  function checkFileNonEmpty(relPath) {
    const abs = path.join(repoRoot, relPath);
    assert.ok(fs.existsSync(abs), `Missing required deliverable: ${relPath}`);
    assert.ok(isInside(fs.realpathSync.native(repoRoot), fs.realpathSync.native(abs)), `Deliverable escapes source directory via symlink: ${relPath}`);
    assert.ok(fs.statSync(abs).size > 0, `Deliverable is empty: ${relPath}`);
  }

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
    record('Required deliverables', false, errMsg(err));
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
    record('Competition hashtags', false, errMsg(err));
  }

  // 3. Secret & path hygiene (Git work tree: tracked files; source archive: safe directory walk)
  try {
    record('Secret & gitignore hygiene', true, checkSecretHygiene(repoRoot));
  } catch (err) {
    record('Secret & gitignore hygiene', false, errMsg(err));
  }

  // 4. All benchmark .eprj3 projects parse cleanly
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
    record('Benchmark .eprj3 fixtures', false, errMsg(err));
  }

  // 5. Curated datasheet library & 12-tool registry invariants
  try {
    const dbStats = getCuratedDbStats();
    assert.ok(dbStats.totalFamilies >= 50, `Expected >=50 IC families, got ${dbStats.totalFamilies}`);
    assert.equal(CIRCUITGUARD_TOOLS.length, 12, `Expected 12 tools, got ${CIRCUITGUARD_TOOLS.length}`);
    record('Specs DB & 12-Tool registry', true, `${dbStats.totalFamilies} datasheet families, ${CIRCUITGUARD_TOOLS.length} MCP/CLI tools`);
  } catch (err) {
    record('Specs DB & 12-Tool registry', false, errMsg(err));
  }

  // 6. Historical (legacy) multi-vendor logs
  let verifiedVendorCount = 0; // current-revision complete vendors (set by check 7)
  let historicalVendorCount = 0;
  try {
    const logsDir = path.join(repoRoot, 'benchmarks/logs');
    const logs = fs.existsSync(logsDir) ? fs.readdirSync(logsDir).filter((f) => f.endsWith('.json')) : [];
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
    historicalVendorCount = passedVendors.size;
    assert.ok(historicalVendorCount > 0 && commits.size === 1, `Multi-vendor logs span multiple commits: ${Array.from(commits).join(', ')}`);
    record(
      'Historical logs (not current validation)',
      true,
      `${historicalVendorCount} verified vendor(s) (${Array.from(passedVendors).join(', ') || 'none'}); commit=${Array.from(commits)[0] || 'N/A'}`,
    );
  } catch (err) {
    record('Historical logs (not current validation)', false, errMsg(err));
  }

  // 7. Current-revision evidence archive (offline, no Git needed)
  try {
    const cur = checkCurrentEvidence(repoRoot);
    verifiedVendorCount = cur.summary.complete; // real current count only, never masked by legacy logs
    record(`Current evidence archive (${DEFAULT_REVISION})`, true, cur.detail);
  } catch (err) {
    record(`Current evidence archive (${DEFAULT_REVISION})`, false, errMsg(err));
  }

  return { checks, verifiedVendorCount };
}

function main() {
  const { checks, verifiedVendorCount } = runPreflight(defaultRepoRoot);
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
}

const invoked = process.argv[1] && fs.existsSync(process.argv[1]) && sameFile(process.argv[1], import.meta.filename);
if (invoked) main();
