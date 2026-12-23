import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkCurrentEvidence,
  checkSecretHygiene,
  detectGitRoot,
  listArchiveFiles,
} from '../scripts/preflight-check.mjs';
import { validateStrictReport } from '../scripts/preflight-check.mjs';
import {
  DEFAULT_EXPECTED_CASES,
  DEFAULT_PROVIDER_IDS,
  DEFAULT_REVISION,
  LEGACY_REVISION,
} from '../scripts/check-release-evidence.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const PREVIOUS_REVISION = '93d9f89';
const HISTORICAL_8A63201_REVISION = '8a63201';
// Built at runtime so this test file itself never matches the secret patterns.
const FAKE_KEY = ['sk', 'abcdefghijklmnopqrstuv'].join('-');
const FAKE_HOME = ['', 'home', 'someone', 'secret'].join('/');
const tmpDirs = [];
function mkTmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-preflight-'));
  tmpDirs.push(dir);
  return dir;
}
function write(root, rel, body) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}
test.after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function hasGit() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('archive without .git scans successfully and honestly reports no Git verification', () => {
  const root = mkTmp();
  write(root, 'README.md', 'hello');
  write(root, 'src/a.ts', 'export const a = 1;');
  const detail = checkSecretHygiene(root);
  assert.match(detail, /source archive/);
  assert.match(detail, /NOT verified/);
  assert.equal(detectGitRoot(root).mode === 'archive' || hasGit(), true);
});

test('skips node_modules/tmp/build/dist/.git and never reads local .env', () => {
  const root = mkTmp();
  write(root, 'ok.md', 'fine');
  for (const d of ['node_modules/x', 'tmp', 'build', 'dist', '.git']) {
    write(root, `${d}/leak.js`, `const k = "${FAKE_KEY}";`);
  }
  write(root, '.env', `KEY=${FAKE_KEY}`);
  write(root, '.env.local', `KEY=${FAKE_KEY}`);
  write(root, '.env.example', 'KEY=');
  const listed = listArchiveFiles(root);
  assert.deepEqual(listed.files, ['.env.example', 'ok.md']);
  assert.equal(listed.envSkipped, 2);
  const detail = checkSecretHygiene(root);
  assert.match(detail, /never read/);
});

test('malicious secret in archive source fails clearly (not weakened)', () => {
  const root = mkTmp();
  write(root, 'docs/a.md', `token ${FAKE_KEY}`);
  assert.throws(() => checkSecretHygiene(root), /docs\/a\.md \(API key pattern\)/);
  const root2 = mkTmp();
  write(root2, 'x.ts', `const p = '${FAKE_HOME}';`);
  assert.throws(() => checkSecretHygiene(root2), /x\.ts \(hardcoded user home path\)/);
});

test('directory link (junction on Windows) escaping the source directory is rejected, not followed', (t) => {
  const outside = mkTmp();
  write(outside, 'secret.txt', 'outside');
  const root = mkTmp();
  write(root, 'a.md', 'x');
  try {
    // 'junction' needs no symlink privilege on Windows and is ignored on POSIX (plain dir symlink).
    fs.symlinkSync(outside, path.join(root, 'linkdir'), 'junction');
  } catch {
    t.skip('neither symlinks nor junctions can be created here');
    return;
  }
  assert.throws(() => checkSecretHygiene(root), /linkdir \(symlink escapes source directory\)/);
  assert.ok(!listArchiveFiles(root).files.some((f) => f.startsWith('linkdir')), 'link must not be followed');
});

test('archive unpacked inside an unrelated parent Git repo does not use the parent', (t) => {
  if (!hasGit()) return t.skip('git unavailable');
  const parent = mkTmp();
  execFileSync('git', ['init', '-q'], { cwd: parent });
  const root = path.join(parent, 'unpacked');
  write(root, 'README.md', 'x');
  // an untracked file in the archive must still be scanned (would be invisible to parent's ls-files)
  write(root, 'leak.md', FAKE_KEY);
  assert.equal(detectGitRoot(root).mode, 'archive');
  assert.throws(() => checkSecretHygiene(root), /leak\.md \(API key pattern\)/);
});

test('real Git root keeps tracked-file checks', (t) => {
  if (!hasGit()) return t.skip('git unavailable');
  const root = mkTmp();
  execFileSync('git', ['init', '-q'], { cwd: root });
  write(root, 'a.md', 'clean');
  write(root, 'ignored-untracked.md', FAKE_KEY);
  execFileSync('git', ['add', 'a.md'], { cwd: root });
  assert.equal(detectGitRoot(root).mode, 'git');
  assert.match(checkSecretHygiene(root), /1 tracked files .*Git work tree/);
  execFileSync('git', ['add', 'ignored-untracked.md'], { cwd: root });
  assert.throws(() => checkSecretHygiene(root), /ignored-untracked\.md \(API key pattern\)/);
});

function buildTempArchiveForRevision(revision = DEFAULT_REVISION) {
  const copy = mkTmp();
  const strictBody = fs.readFileSync(
    path.join(REPO_ROOT, 'docs/reports', `strict-${PREVIOUS_REVISION}.json`),
    'utf8',
  );
  write(copy, `docs/reports/strict-${revision}.json`, strictBody);
  const templateDir = path.join(REPO_ROOT, 'benchmarks', PREVIOUS_REVISION, 'first');
  const deepseekTemplate = JSON.parse(fs.readFileSync(path.join(templateDir, 'deepseek.json'), 'utf8'));
  const passedByCase = Object.fromEntries(deepseekTemplate.cases.map((c) => [c.caseId, c]));
  for (const id of DEFAULT_PROVIDER_IDS) {
    const src = JSON.parse(fs.readFileSync(path.join(templateDir, `${id}.json`), 'utf8'));
    const model = src.reportedModelVersion;
    const log = {
      timestamp: '2026-12-23T06:00:00.000Z',
      gitCommit: revision,
      command: `node benchmarks/run_multi_model_bench.mjs --provider ${id} --model ${src.configuredModel} --cases ${DEFAULT_EXPECTED_CASES.join(',')}`,
      providerId: src.providerId,
      toolScope: src.toolScope,
      vendorName: src.vendorName,
      protocol: src.protocol,
      via: src.via,
      configuredModel: src.configuredModel,
      reportedModelVersion: model,
      allPassed: true,
      cases: DEFAULT_EXPECTED_CASES.map((caseId) => {
        const clone = structuredClone(passedByCase[caseId]);
        clone.reportedModelVersion = model;
        return clone;
      }),
    };
    write(copy, `benchmarks/${revision}/first/${id}.json`, `${JSON.stringify(log, null, 2)}\n`);
  }
  return copy;
}

test('historical 93d9f89, 8a63201, and 0780eaf evidence still pass with explicit revision and fail when missing or tampered', () => {
  const prev93 = checkCurrentEvidence(REPO_ROOT, PREVIOUS_REVISION);
  assert.equal(prev93.summary.revision, PREVIOUS_REVISION);
  assert.match(prev93.detail, new RegExp(PREVIOUS_REVISION));
  assert.equal(prev93.summary.results.length, 12);
  assert.equal(prev93.summary.total, 84);
  assert.ok(prev93.summary.complete >= 10);

  const prev8a = checkCurrentEvidence(REPO_ROOT, HISTORICAL_8A63201_REVISION);
  assert.equal(prev8a.summary.revision, HISTORICAL_8A63201_REVISION);
  assert.match(prev8a.detail, new RegExp(HISTORICAL_8A63201_REVISION));
  assert.equal(prev8a.summary.results.length, 12);
  assert.equal(prev8a.summary.total, 84);
  assert.ok(prev8a.summary.complete >= 10);

  const legacy = checkCurrentEvidence(REPO_ROOT, LEGACY_REVISION);
  assert.equal(legacy.summary.revision, LEGACY_REVISION);
  assert.match(legacy.detail, new RegExp(LEGACY_REVISION));
  assert.ok(legacy.summary.complete > 0);

  // Isolated copy of 93d9f89 passes explicitly, rejects default 89387b4, missing vendor, and cross-revision splice
  {
    const copy = mkTmp();
    fs.cpSync(path.join(REPO_ROOT, 'benchmarks', PREVIOUS_REVISION), path.join(copy, 'benchmarks', PREVIOUS_REVISION), { recursive: true });
    const strictRel = `docs/reports/strict-${PREVIOUS_REVISION}.json`;
    write(copy, strictRel, fs.readFileSync(path.join(REPO_ROOT, strictRel), 'utf8'));
    assert.ok(checkCurrentEvidence(copy, PREVIOUS_REVISION).summary.complete >= 10);
    assert.throws(() => checkCurrentEvidence(copy), /strict report/);

    const logPath = path.join(copy, 'benchmarks', PREVIOUS_REVISION, 'first', 'deepseek.json');
    const orig = fs.readFileSync(logPath, 'utf8');
    const tampered = JSON.parse(orig);
    tampered.gitCommit = DEFAULT_REVISION;
    fs.writeFileSync(logPath, `${JSON.stringify(tampered, null, 2)}\n`, 'utf8');
    assert.throws(
      () => checkCurrentEvidence(copy, PREVIOUS_REVISION),
      /gitCommit mismatch: expected "93d9f89", got "89387b4"/,
    );
    fs.writeFileSync(logPath, orig, 'utf8');

    fs.rmSync(path.join(copy, 'benchmarks', PREVIOUS_REVISION, 'first', 'openai.json'));
    assert.throws(() => checkCurrentEvidence(copy, PREVIOUS_REVISION), /Missing first-round log/);
  }

  // Isolated copy of 8a63201 passes explicitly and fails when a vendor log is missing
  {
    const copy = mkTmp();
    fs.cpSync(path.join(REPO_ROOT, 'benchmarks', HISTORICAL_8A63201_REVISION), path.join(copy, 'benchmarks', HISTORICAL_8A63201_REVISION), { recursive: true });
    const strictRel = `docs/reports/strict-${HISTORICAL_8A63201_REVISION}.json`;
    write(copy, strictRel, fs.readFileSync(path.join(REPO_ROOT, strictRel), 'utf8'));
    assert.ok(checkCurrentEvidence(copy, HISTORICAL_8A63201_REVISION).summary.complete >= 10);
    fs.rmSync(path.join(copy, 'benchmarks', HISTORICAL_8A63201_REVISION, 'first', 'openai.json'));
    assert.throws(() => checkCurrentEvidence(copy, HISTORICAL_8A63201_REVISION), /Missing first-round log/);
  }
});

test('default 89387b4 checkCurrentEvidence passes on valid temp archive and fails when missing, tampered, mixed-vendor, dirty, or cross-revision', () => {
  assert.equal(DEFAULT_REVISION, '89387b4');

  const empty = mkTmp();
  assert.throws(() => checkCurrentEvidence(empty), /strict report/);

  // Clean synthetic temp archive passes; missing vendor log fails
  {
    const copy = buildTempArchiveForRevision(DEFAULT_REVISION);
    const res = checkCurrentEvidence(copy);
    assert.equal(res.summary.revision, DEFAULT_REVISION);
    assert.match(res.detail, new RegExp(DEFAULT_REVISION));
    assert.equal(res.summary.results.length, 12);
    assert.equal(res.summary.total, 84);
    assert.equal(res.summary.complete, 12);
    fs.rmSync(path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', 'openai.json'));
    assert.throws(() => checkCurrentEvidence(copy), /Missing first-round log/);
  }

  // Tampered passed case fails
  {
    const copy = buildTempArchiveForRevision(DEFAULT_REVISION);
    const logPath = path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', 'deepseek.json');
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    log.cases[0].toolCalls = [];
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(() => checkCurrentEvidence(copy), /Missing real tool evidence/);
  }

  // Mixed vendor fails
  {
    const copy = buildTempArchiveForRevision(DEFAULT_REVISION);
    const logPath = path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', 'deepseek.json');
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    log.configuredModel = 'gpt-6.2-sol';
    log.reportedModelVersion = 'gpt-6.2-sol';
    for (const c of log.cases) c.reportedModelVersion = 'gpt-6.2-sol';
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(() => checkCurrentEvidence(copy), /does not match provider "deepseek"/);
  }

  // Dirty gitCommit and historical revision splices (93d9f89 / 8a63201) fail
  {
    const copy = buildTempArchiveForRevision(DEFAULT_REVISION);
    const logPath = path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', 'deepseek.json');
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    log.gitCommit = 'dirty';
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(() => checkCurrentEvidence(copy), /Invalid gitCommit/);

    log.gitCommit = PREVIOUS_REVISION;
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(
      () => checkCurrentEvidence(copy),
      /gitCommit mismatch: expected "89387b4", got "93d9f89"/,
    );

    log.gitCommit = HISTORICAL_8A63201_REVISION;
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(
      () => checkCurrentEvidence(copy),
      /gitCommit mismatch: expected "89387b4", got "8a63201"/,
    );
  }
});

test('real 89387b4 repository evidence passes from source tree without hardcoded counts and rejects tampering', () => {
  assert.equal(DEFAULT_REVISION, '89387b4');
  const ok = checkCurrentEvidence(REPO_ROOT);
  assert.equal(ok.summary.revision, DEFAULT_REVISION);
  assert.match(ok.detail, new RegExp(DEFAULT_REVISION));
  assert.equal(ok.summary.results.length, 12);
  assert.equal(ok.summary.total, 84);
  assert.ok(ok.summary.complete >= 10);

  const strictRel = `docs/reports/strict-${DEFAULT_REVISION}.json`;
  const makeCopy = () => {
    const copy = mkTmp();
    fs.cpSync(path.join(REPO_ROOT, 'benchmarks', DEFAULT_REVISION), path.join(copy, 'benchmarks', DEFAULT_REVISION), { recursive: true });
    write(copy, strictRel, fs.readFileSync(path.join(REPO_ROOT, strictRel), 'utf8'));
    return copy;
  };

  // Clean copy passes; missing vendor log fails
  {
    const copy = makeCopy();
    const res = checkCurrentEvidence(copy);
    assert.equal(res.summary.results.length, 12);
    assert.equal(res.summary.total, 84);
    assert.ok(res.summary.complete >= 10);
    fs.rmSync(path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', 'openai.json'));
    assert.throws(() => checkCurrentEvidence(copy), /Missing first-round log/);
  }

  // Tampered passed case fails
  {
    const copy = makeCopy();
    const passingProvider = ok.summary.results.find((r) => r.firstPass > 0);
    assert.ok(passingProvider, 'Expected at least one provider with a first-round pass');
    const logPath = path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', `${passingProvider.id}.json`);
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    const passedCase = log.cases.find((c) => c.passed === true);
    assert.ok(passedCase);
    passedCase.toolCalls = [];
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(() => checkCurrentEvidence(copy), /Missing real tool evidence/);
  }

  // Mixed vendor fails
  {
    const copy = makeCopy();
    const logPath = path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', 'deepseek.json');
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    log.configuredModel = 'gpt-6.2-sol';
    log.reportedModelVersion = 'gpt-6.2-sol';
    for (const c of log.cases) c.reportedModelVersion = 'gpt-6.2-sol';
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(() => checkCurrentEvidence(copy), /does not match provider "deepseek"/);
  }

  // Dirty gitCommit and historical revision splice fail
  {
    const copy = makeCopy();
    const logPath = path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', 'deepseek.json');
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    log.gitCommit = 'dirty';
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(() => checkCurrentEvidence(copy), /Invalid gitCommit/);

    log.gitCommit = PREVIOUS_REVISION;
    fs.writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    assert.throws(
      () => checkCurrentEvidence(copy),
      /gitCommit mismatch: expected "89387b4", got "93d9f89"/,
    );
  }
});

test('only legacy or historical logs (no current 89387b4 archive) is not enough', () => {
  const root = mkTmp();
  const validStrictBody = fs.readFileSync(
    path.join(REPO_ROOT, 'docs/reports', `strict-${PREVIOUS_REVISION}.json`),
    'utf8',
  );
  write(root, `docs/reports/strict-${DEFAULT_REVISION}.json`, validStrictBody);
  write(root, 'benchmarks/logs/openai.json', '{}');
  fs.cpSync(
    path.join(REPO_ROOT, 'benchmarks', PREVIOUS_REVISION),
    path.join(root, 'benchmarks', PREVIOUS_REVISION),
    { recursive: true },
  );
  fs.cpSync(
    path.join(REPO_ROOT, 'benchmarks', HISTORICAL_8A63201_REVISION),
    path.join(root, 'benchmarks', HISTORICAL_8A63201_REVISION),
    { recursive: true },
  );
  assert.throws(() => checkCurrentEvidence(root), /Missing release evidence archive directory/);
});

test('strict report validation rejects {} and every tampered field', () => {
  const real = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'docs/reports', `strict-${PREVIOUS_REVISION}.json`), 'utf8'),
  );
  const clone = () => structuredClone(real);
  assert.equal(validateStrictReport(clone()).files, 24);
  assert.throws(() => validateStrictReport({}), /strict must be true/);
  const cases = {
    'strict must be true': (r) => { r.strict = false; },
    'passed must be true': (r) => { r.passed = false; },
    'expectedProjects must be 8': (r) => { r.expectedProjects = 7; },
    'checkedProjects must be 8': (r) => { r.checkedProjects = 7; },
    'checkedFiles must be 24': (r) => { r.checkedFiles = 23; },
    'totals.files must be 24': (r) => { r.totals.files = 23; },
    'totals.passedFiles must be 24': (r) => { r.totals.passedFiles = 23; },
    'totals.failedFiles must be 0': (r) => { r.totals.failedFiles = 1; },
    'totals.errors must be 0': (r) => { r.totals.errors = 1; },
    'missingFiles must be an empty array': (r) => { r.missingFiles = ['x']; },
    'files must list 24 results': (r) => { r.files.pop(); },
    'did not pass': (r) => { r.files[0].ok = false; },
    'errors must be 0': (r) => { r.files[0].errors = 1; },
    'disagrees with results': (r) => { r.totals.warnings += 1; },
    'results cover 7 projects': (r) => { const [a, b] = [r.files[0].project, r.files.find((f) => f.project !== r.files[0].project).project]; for (const f of r.files) if (f.project === a) f.project = b; },
  };
  for (const [msg, mutate] of Object.entries(cases)) {
    const r = clone();
    mutate(r);
    assert.throws(() => validateStrictReport(r), new RegExp(msg.replace(/\./g, '\\.')), msg);
  }
});

test('checkCurrentEvidence rejects tampered or empty-object strict report', () => {
  const root = mkTmp();
  const rel = `docs/reports/strict-${DEFAULT_REVISION}.json`;
  write(root, rel, '{}');
  assert.throws(() => checkCurrentEvidence(root), new RegExp(`Invalid strict-${DEFAULT_REVISION}\\.json`));
  write(root, rel, '{not json');
  assert.throws(() => checkCurrentEvidence(root), /Invalid JSON in strict report/);

  for (const rev of [PREVIOUS_REVISION, HISTORICAL_8A63201_REVISION]) {
    const histRoot = mkTmp();
    const histRel = `docs/reports/strict-${rev}.json`;
    fs.cpSync(
      path.join(REPO_ROOT, 'benchmarks', rev),
      path.join(histRoot, 'benchmarks', rev),
      { recursive: true },
    );
    write(histRoot, histRel, '{}');
    assert.throws(() => checkCurrentEvidence(histRoot, rev), new RegExp(`Invalid strict-${rev}\\.json`));
    write(histRoot, histRel, '{not json');
    assert.throws(() => checkCurrentEvidence(histRoot, rev), /Invalid JSON in strict report/);
  }
});
