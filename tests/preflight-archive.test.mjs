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
import { DEFAULT_REVISION } from '../scripts/check-release-evidence.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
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

test('current 8a63201 evidence passes from source tree, fails when missing or tampered', () => {
  const ok = checkCurrentEvidence(REPO_ROOT);
  assert.match(ok.detail, new RegExp(DEFAULT_REVISION));
  assert.ok(ok.summary.complete >= 10);

  const empty = mkTmp();
  assert.throws(() => checkCurrentEvidence(empty), /strict report/);

  const copy = mkTmp();
  fs.cpSync(path.join(REPO_ROOT, 'benchmarks', DEFAULT_REVISION), path.join(copy, 'benchmarks', DEFAULT_REVISION), { recursive: true });
  const strictRel = `docs/reports/strict-${DEFAULT_REVISION}.json`;
  write(copy, strictRel, fs.readFileSync(path.join(REPO_ROOT, strictRel), 'utf8'));
  assert.ok(checkCurrentEvidence(copy).summary.complete >= 10);
  fs.rmSync(path.join(copy, 'benchmarks', DEFAULT_REVISION, 'first', 'openai.json'));
  assert.throws(() => checkCurrentEvidence(copy), /Missing first-round log/);
});

test('only legacy logs (no current archive) is not enough', () => {
  const root = mkTmp();
  write(root, `docs/reports/strict-${DEFAULT_REVISION}.json`, fs.readFileSync(path.join(REPO_ROOT, `docs/reports/strict-${DEFAULT_REVISION}.json`), 'utf8'));
  write(root, 'benchmarks/logs/openai.json', '{}');
  assert.throws(() => checkCurrentEvidence(root), /Missing release evidence archive directory/);
});

test('strict report validation rejects {} and every tampered field', () => {
  const real = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/reports', `strict-${DEFAULT_REVISION}.json`), 'utf8'));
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
  fs.cpSync(path.join(REPO_ROOT, 'benchmarks', DEFAULT_REVISION), path.join(root, 'benchmarks', DEFAULT_REVISION), { recursive: true });
  write(root, rel, '{}');
  assert.throws(() => checkCurrentEvidence(root), /Invalid strict-8a63201\.json/);
  write(root, rel, '{not json');
  assert.throws(() => checkCurrentEvidence(root), /Invalid JSON in strict report/);
});
