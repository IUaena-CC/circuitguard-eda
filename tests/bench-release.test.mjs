import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CONCURRENCY,
  DEFAULT_RETRIES,
  EXPECTED_CASES,
  MODELS,
  PROVIDER_MODEL_PATTERNS,
  buildJobs,
  getAttemptLogPath,
  parseCliArgs,
  scheduleBenchRelease,
  validateAttemptLog,
} from '../scripts/bench-release.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const BENCH_RELEASE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'bench-release.mjs');
const ARCHIVE_8A63201_FIRST = path.join(REPO_ROOT, 'benchmarks', '8a63201', 'first');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-bench-release-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-bench-release-test-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readRealFirst(id) {
  return JSON.parse(fs.readFileSync(path.join(ARCHIVE_8A63201_FIRST, `${id}.json`), 'utf8'));
}

function buildLogFromTemplate(id, {
  model = MODELS[id],
  reportedModelVersion = model,
  gitCommit = '8a63201',
  casesScope = [...EXPECTED_CASES],
  passedIds = casesScope,
  http403 = false,
} = {}) {
  const tpl = readRealFirst('deepseek');
  const passedSet = new Set(passedIds);
  const cases = casesScope.map((caseId) => {
    const base = structuredClone(tpl.cases.find((c) => c.caseId === caseId));
    base.reportedModelVersion = reportedModelVersion;
    if (http403) {
      base.passed = false;
      base.turnsUsed = 1;
      base.toolCalls = [];
      base.byteIdenticalToInitial = true;
      base.pinNetDiffFromInitialCount = 0;
      base.summary = 'API error HTTP 403: AccessDenied';
    } else if (!passedSet.has(caseId)) {
      base.passed = false;
      base.turnsUsed = 2;
      base.toolCalls = [
        {
          turn: 1,
          toolName: 'run_electrical_audit',
          args: { projectPath: '<projectDir>' },
          durationMs: 10,
          isError: false,
        },
      ];
      base.summary = 'AssertionError: expected FIXED_VERIFIED';
    }
    return base;
  });
  return {
    timestamp: '2026-12-20T12:00:00.000Z',
    gitCommit,
    command: `node benchmarks/run_multi_model_bench.mjs --provider ${id} --model ${model} --cases ${casesScope.join(',')}`,
    providerId: id,
    toolScope: 'isolated-benchmark',
    vendorName: readRealFirst(id).vendorName,
    protocol: readRealFirst(id).protocol,
    via: readRealFirst(id).via,
    configuredModel: model,
    reportedModelVersion,
    allPassed: cases.every((c) => c.passed === true),
    cases,
  };
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

test('covers all 12 vendors with concurrency cap 2 and matching model patterns', () => {
  const ids = Object.keys(MODELS);
  assert.equal(ids.length, 12);
  assert.equal(CONCURRENCY, 2);
  assert.equal(DEFAULT_RETRIES, 1);
  assert.equal(EXPECTED_CASES.length, 7);
  for (const id of ids) {
    assert.ok(PROVIDER_MODEL_PATTERNS[id].test(MODELS[id]), `Default model for ${id} should match pattern`);
  }

  const opts = parseCliArgs([]);
  assert.equal(opts.run, false);
  assert.equal(opts.retries, DEFAULT_RETRIES);
  const jobs = buildJobs(opts);
  assert.equal(jobs.length, 12);
  assert.deepEqual(jobs.map((j) => j.id), ids);
  assert.ok(jobs.every((j) => j.casesArg === 'all' && j.expectedCases.length === 7 && j.phase === 'first'));
});

test('validates explicit --provider/--model, --retries, --out-dir, and prevents vendor mixing', () => {
  const single = parseCliArgs(['--provider', 'XAI', '--model', 'grok-4.8-beta', '--out-dir', 'tmp/xai-test', '--retries', '2']);
  assert.equal(single.provider, 'xai');
  assert.equal(single.model, 'grok-4.8-beta');
  assert.equal(single.retries, 2);
  assert.equal(single.outDir, path.resolve('tmp/xai-test'));
  const [job] = buildJobs(single);
  assert.equal(job.id, 'xai');
  assert.equal(job.model, 'grok-4.8-beta');
  assert.equal(job.casesArg, 'all');

  assert.throws(() => parseCliArgs(['--model', 'gpt-6.2-sol']), /must be paired with --provider/);
  assert.throws(() => parseCliArgs(['--provider', 'deepseek', '--model', 'gpt-6.2-sol']), /mixing vendors is forbidden/);
  assert.throws(() => parseCliArgs(['--provider', 'xiaomi', '--model', 'hy4']), /mixing vendors is forbidden/);
  assert.throws(() => parseCliArgs(['--provider', 'openai', '--model', 'sk-secret-key-123']), /mixing vendors is forbidden/);
  assert.throws(() => parseCliArgs(['--provider', 'openai', '--model', 'gpt-6.2-sol bad']), /plain model identifier/);
  assert.throws(() => parseCliArgs(['--provider', 'openai', '--model', '  ']), /non-empty model identifier/);
  assert.throws(() => parseCliArgs(['--retries', '-1']), /ambiguous|Invalid --retries/);
  assert.throws(() => parseCliArgs(['--retries=-1']), /Invalid --retries/);
  assert.throws(() => parseCliArgs(['--retries', '4']), /Invalid --retries/);
  assert.throws(() => parseCliArgs(['--retries', '1.5']), /Invalid --retries/);
  assert.throws(() => parseCliArgs(['--out-dir', '   ']), /non-empty directory path/);
  assert.throws(() => parseCliArgs(['--retest-from', 'tmp/first']), /must be paired with --provider/);
});

test('validateAttemptLog accepts real 8a63201 logs and rejects incomplete, corrupt, or mismatched logs', () => {
  const deepseekJob = { id: 'deepseek', model: MODELS.deepseek, casesArg: 'all', expectedCases: [...EXPECTED_CASES], phase: 'first' };
  const deepseekRes = validateAttemptLog(path.join(ARCHIVE_8A63201_FIRST, 'deepseek.json'), deepseekJob);
  assert.equal(deepseekRes.complete, true);
  assert.equal(deepseekRes.allPassed, true);
  assert.equal(deepseekRes.verifiedFullRun, true);
  assert.equal(deepseekRes.blocked403, false);
  assert.equal(deepseekRes.reportedModelVersion, 'deepseek-flash');

  const geminiJob = { id: 'gemini', model: MODELS.gemini, casesArg: 'all', expectedCases: [...EXPECTED_CASES], phase: 'first' };
  const geminiRes = validateAttemptLog(path.join(ARCHIVE_8A63201_FIRST, 'gemini.json'), geminiJob);
  assert.equal(geminiRes.complete, true);
  assert.equal(geminiRes.allPassed, false);
  assert.equal(geminiRes.blocked403, true);
  assert.equal(geminiRes.verifiedFullRun, false);
  assert.equal(geminiRes.passedCases, 0);

  withTempDir((tmp) => {
    const missing = validateAttemptLog(path.join(tmp, 'missing.json'), deepseekJob);
    assert.equal(missing.complete, false);
    assert.match(missing.error, /Missing log file/);

    const badJson = path.join(tmp, 'bad.json');
    fs.writeFileSync(badJson, '{broken', 'utf8');
    assert.equal(validateAttemptLog(badJson, deepseekJob).complete, false);

    const partial = buildLogFromTemplate('deepseek', { casesScope: EXPECTED_CASES.slice(0, 3) });
    const partialPath = path.join(tmp, 'partial.json');
    writeJson(partialPath, partial);
    const partialRes = validateAttemptLog(partialPath, deepseekJob);
    assert.equal(partialRes.complete, false);
    assert.match(partialRes.error, /command --cases mismatch/);

    const wrongProvider = buildLogFromTemplate('openai');
    const wpPath = path.join(tmp, 'wp.json');
    writeJson(wpPath, wrongProvider);
    assert.match(validateAttemptLog(wpPath, deepseekJob).error, /providerId mismatch/);

    const wrongReported = buildLogFromTemplate('deepseek', { reportedModelVersion: 'gpt-6.2-sol' });
    const wrPath = path.join(tmp, 'wr.json');
    writeJson(wrPath, wrongReported);
    assert.match(validateAttemptLog(wrPath, deepseekJob).error, /does not match provider "deepseek"/);

    const dupCase = buildLogFromTemplate('deepseek');
    dupCase.cases[6] = structuredClone(dupCase.cases[0]);
    const dupPath = path.join(tmp, 'dup.json');
    writeJson(dupPath, dupCase);
    assert.match(validateAttemptLog(dupPath, deepseekJob).error, /Duplicate caseId/);

    const dirtyLog = buildLogFromTemplate('deepseek', { gitCommit: 'dirty' });
    const dirtyPath = path.join(tmp, 'dirty.json');
    writeJson(dirtyPath, dirtyLog);
    const dirtyRes = validateAttemptLog(dirtyPath, deepseekJob);
    assert.equal(dirtyRes.complete, true);
    assert.equal(dirtyRes.allPassed, true);
    assert.equal(dirtyRes.verifiedFullRun, false);
    assert.match(dirtyRes.warnings[0], /not a 7-40 hex SHA/);
  });
});

test('scheduleBenchRelease caps concurrency at 2, retries crashes/partial logs, and preserves originals', async () => {
  await withTempDirAsync(async (tmp) => {
    const outDir = path.join(tmp, 'round2');
    const jobs = buildJobs(parseCliArgs([]));
    let active = 0;
    let peak = 0;
    const seenCounts = new Map();
    const tokenHubEnvChecks = [];

    const runChild = async (args, env) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      try {
        const id = getArgValue(args, '--provider');
        const model = getArgValue(args, '--model');
        const attemptOutDir = getArgValue(args, '--out-dir');
        assert.equal(args.includes('--api-key'), false);

        if (['kimi', 'minimax', 'xiaomi'].includes(id)) {
          tokenHubEnvChecks.push({ id, envKey: env.MOONSHOT_API_KEY || env.MINIMAX_API_KEY || env.OPENAI_API_KEY });
        } else {
          assert.notEqual(env.MOONSHOT_API_KEY, 'fake-tokenhub-secret');
          assert.notEqual(env.MINIMAX_API_KEY, 'fake-tokenhub-secret');
        }

        const n = (seenCounts.get(id) ?? 0) + 1;
        seenCounts.set(id, n);
        const logPath = getAttemptLogPath(attemptOutDir, jobs.find((j) => j.id === id));

        // xai crashes on attempt 1 (like 3221226505, no log) and succeeds on attempt 2.
        if (id === 'xai' && n === 1) {
          return { ok: false, code: 3221226505, signal: null, error: null };
        }
        // anthropic writes a corrupt partial log on attempt 1 and succeeds on attempt 2.
        if (id === 'anthropic' && n === 1) {
          fs.mkdirSync(path.dirname(logPath), { recursive: true });
          fs.writeFileSync(logPath, '{"partial":true', 'utf8');
          return { ok: false, code: 1, signal: null, error: null };
        }
        // gemini returns complete 7-case HTTP 403 -> must NOT retry and must NOT count as pass.
        if (id === 'gemini') {
          writeJson(logPath, buildLogFromTemplate(id, { model, http403: true }));
          return { ok: false, code: 1, signal: null, error: null };
        }
        // qwen returns complete 7-case partial 5/7 -> must NOT retry and must NOT count as pass.
        if (id === 'qwen') {
          writeJson(logPath, buildLogFromTemplate(id, { model, passedIds: EXPECTED_CASES.slice(0, 5) }));
          return { ok: false, code: 1, signal: null, error: null };
        }
        // stepfun crashes both attempts -> stays incomplete.
        if (id === 'stepfun') {
          return { ok: false, code: 137, signal: 'SIGKILL', error: 'killed fake-tokenhub-secret' };
        }

        writeJson(logPath, buildLogFromTemplate(id, { model }));
        return { ok: true, code: 0, signal: null, error: null };
      } finally {
        active--;
      }
    };

    const { manifest, allSucceeded } = await scheduleBenchRelease({
      jobs,
      outDir,
      retries: 1,
      runChild,
      resolveTokenHubKey: () => 'fake-tokenhub-secret',
      log: () => {},
      warn: () => {},
    });

    assert.equal(peak, 2);
    assert.equal(allSucceeded, false);
    assert.equal(manifest.providerCount, 12);
    assert.equal(manifest.completeProviders, 11);
    assert.equal(manifest.verifiedFullProviders, 9);
    assert.equal(manifest.blocked403Providers, 1);
    assert.equal(manifest.partialProviders, 1);
    assert.equal(manifest.incompleteProviders, 1);
    assert.equal(manifest.totalPassedCases, 9 * 7 + 5);
    assert.equal(manifest.totalExpectedCases, 84);
    assert.equal(tokenHubEnvChecks.length, 3);
    assert.ok(tokenHubEnvChecks.every((c) => c.envKey === 'fake-tokenhub-secret'));

    const byId = Object.fromEntries(manifest.providers.map((p) => [p.id, p]));
    assert.equal(seenCounts.get('xai'), 2);
    assert.equal(byId.xai.recoveredFromIncomplete, true);
    assert.equal(byId.xai.selectedLogPath, 'xai/recovery-1/logs/xai.json');
    assert.equal(byId.xai.attempts[0].exitCode, 3221226505);
    assert.equal(byId.xai.attempts[0].complete, false);
    assert.equal(byId.xai.attempts[0].exitClean, false);

    // Original corrupt failure record for anthropic is preserved untouched.
    assert.equal(seenCounts.get('anthropic'), 2);
    assert.equal(byId.anthropic.recoveredFromIncomplete, true);
    assert.equal(byId.anthropic.selectedLogPath, 'anthropic/recovery-1/logs/anthropic.json');
    assert.equal(fs.readFileSync(path.join(outDir, 'anthropic', 'logs', 'anthropic.json'), 'utf8'), '{"partial":true');

    // Complete 403 and partial logs are NOT retried.
    assert.equal(seenCounts.get('gemini'), 1);
    assert.equal(byId.gemini.status, 'complete_blocked_403');
    assert.equal(seenCounts.get('qwen'), 1);
    assert.equal(byId.qwen.status, 'complete_partial');
    assert.equal(byId.qwen.passedCases, 5);

    // Secret redacted in recorded error string.
    assert.equal(seenCounts.get('stepfun'), 2);
    assert.equal(byId.stepfun.status, 'incomplete');
    assert.equal(byId.stepfun.selectedLogPath, null);
    assert.match(byId.stepfun.attempts[0].spawnError, /\[redacted\]/);
    assert.doesNotMatch(fs.readFileSync(path.join(outDir, 'scheduler-manifest.json'), 'utf8'), /fake-tokenhub-secret/);

    // Refuses to overwrite existing output directory BEFORE calling resolveTokenHubKey or runChild.
    let keyCalled = false;
    let childCalled = false;
    await assert.rejects(
      () =>
        scheduleBenchRelease({
          jobs,
          outDir,
          runChild: async () => { childCalled = true; },
          resolveTokenHubKey: () => { keyCalled = true; return 'x'; },
          log: () => {},
          warn: () => {},
        }),
      /Refusing to overwrite existing output path/,
    );
    assert.equal(keyCalled, false);
    assert.equal(childCalled, false);
  });
});

test('supports single-provider full 7-case rerun with explicit model, dirty-commit gating, and abnormal-exit warning', async () => {
  await withTempDirAsync(async (tmp) => {
    const outDir = path.join(tmp, 'single-rerun');
    const [job] = buildJobs(parseCliArgs(['--provider', 'openai', '--model', 'gpt-6.2-pro']));
    const res1 = await scheduleBenchRelease({
      jobs: [job],
      outDir,
      retries: 1,
      runChild: async (args) => {
        assert.equal(getArgValue(args, '--provider'), 'openai');
        assert.equal(getArgValue(args, '--model'), 'gpt-6.2-pro');
        assert.equal(getArgValue(args, '--cases'), 'all');
        const logPath = getAttemptLogPath(getArgValue(args, '--out-dir'), job);
        writeJson(logPath, buildLogFromTemplate('openai', { model: 'gpt-6.2-pro', gitCommit: 'c215586' }));
        return { ok: true, code: 0, signal: null, error: null };
      },
      log: () => {},
      warn: () => {},
    });
    assert.equal(res1.allSucceeded, true);
    assert.equal(res1.manifest.verifiedFullProviders, 1);
    assert.equal(fs.existsSync(path.join(outDir, 'openai', 'attempts.json')), true);
    assert.equal(fs.existsSync(path.join(outDir, 'scheduler-manifest.json')), false);

    // Dirty commit is complete (not retried) but must NOT count as verifiedFullRun / allSucceeded.
    let dirtyCalls = 0;
    const [dirtyJob] = buildJobs(parseCliArgs(['--provider', 'deepseek']));
    const resDirty = await scheduleBenchRelease({
      jobs: [dirtyJob],
      outDir,
      retries: 1,
      runChild: async (args) => {
        dirtyCalls++;
        const logPath = getAttemptLogPath(getArgValue(args, '--out-dir'), dirtyJob);
        writeJson(logPath, buildLogFromTemplate('deepseek', { gitCommit: 'dirty' }));
        return { ok: true, code: 0, signal: null, error: null };
      },
      log: () => {},
      warn: () => {},
    });
    assert.equal(dirtyCalls, 1);
    assert.equal(resDirty.allSucceeded, false);
    assert.equal(resDirty.manifest.providers[0].verifiedFullRun, false);

    // Abnormal exit code after complete valid log is NOT retried blindly, flagged exitClean=false.
    let oddExitCalls = 0;
    const [oddJob] = buildJobs(parseCliArgs(['--provider', 'zhipu']));
    const resOdd = await scheduleBenchRelease({
      jobs: [oddJob],
      outDir,
      retries: 1,
      runChild: async (args) => {
        oddExitCalls++;
        const logPath = getAttemptLogPath(getArgValue(args, '--out-dir'), oddJob);
        writeJson(logPath, buildLogFromTemplate('zhipu', { gitCommit: 'c215586' }));
        return { ok: false, code: 137, signal: null, error: null };
      },
      log: () => {},
      warn: () => {},
    });
    assert.equal(oddExitCalls, 1);
    assert.equal(resOdd.allSucceeded, false);
    assert.equal(resOdd.manifest.providers[0].exitClean, false);
  });
});

test('handles --retest-from subset paths cleanly and never counts subset retest as full verified run', async () => {
  await withTempDirAsync(async (tmp) => {
    const firstDir = path.join(tmp, 'first');
    writeJson(path.join(firstDir, 'xai.json'), buildLogFromTemplate('xai', { passedIds: EXPECTED_CASES.slice(0, 5) }));
    writeJson(path.join(firstDir, 'deepseek.json'), buildLogFromTemplate('deepseek'));
    writeJson(path.join(firstDir, 'gemini.json'), buildLogFromTemplate('gemini', { http403: true }));

    assert.equal(buildJobs(parseCliArgs(['--provider', 'deepseek', '--retest-from', firstDir]), { log: () => {} }).length, 0);
    assert.equal(buildJobs(parseCliArgs(['--provider', 'gemini', '--retest-from', firstDir]), { log: () => {} }).length, 0);
    assert.throws(
      () => buildJobs(parseCliArgs(['--provider', 'xai', '--model', 'grok-4.8', '--retest-from', firstDir])),
      /Model mismatch/,
    );

    const dupFirst = buildLogFromTemplate('xai');
    dupFirst.cases[6] = structuredClone(dupFirst.cases[0]);
    const badDir = path.join(tmp, 'first-bad');
    writeJson(path.join(badDir, 'xai.json'), dupFirst);
    assert.throws(
      () => buildJobs(parseCliArgs(['--provider', 'xai', '--retest-from', badDir])),
      /Duplicate caseId/,
    );

    const [retestJob] = buildJobs(parseCliArgs(['--provider', 'xai', '--retest-from', firstDir]));
    assert.equal(retestJob.phase, 'retest');
    assert.equal(retestJob.casesArg, 'Case-05A,Case-05B');
    const outDir = path.join(tmp, 'retest-out');
    const { manifest, allSucceeded } = await scheduleBenchRelease({
      jobs: [retestJob],
      outDir,
      runChild: async (args) => {
        const logPath = getAttemptLogPath(getArgValue(args, '--out-dir'), retestJob);
        assert.match(logPath.replace(/\\/g, '/'), /\/subsets\/Case-05A_Case-05B\/logs\/xai\.json$/);
        writeJson(logPath, buildLogFromTemplate('xai', { casesScope: ['Case-05A', 'Case-05B'] }));
        return { ok: true, code: 0, signal: null, error: null };
      },
      log: () => {},
      warn: () => {},
    });
    assert.equal(allSucceeded, true);
    assert.equal(manifest.providers[0].verifiedFullRun, false);
    assert.equal(manifest.providers[0].selectedLogPath, 'xai/subsets/Case-05A_Case-05B/logs/xai.json');
  });
});

test('CLI preview mode writes no files and rejects cross-vendor --model overrides', () => {
  withTempDir((tmp) => {
    const targetOut = path.join(tmp, 'preview-out');
    const stdout = execFileSync(
      process.execPath,
      [BENCH_RELEASE_SCRIPT, '--out-dir', targetOut, '--retries', '2'],
      { encoding: 'utf8' },
    );
    assert.match(stdout, /PREVIEW ONLY \(no files written, no \.env read, no API charges\)/);
    assert.match(stdout, /Max parallel: 2 \| Retries \(incomplete\/crash only\): 2/);
    assert.equal((stdout.match(/--cases all/g) ?? []).length, 12);
    assert.equal(fs.existsSync(targetOut), false);

    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [BENCH_RELEASE_SCRIPT, '--provider', 'openai', '--model', 'claude-sonnet-5-5'],
          { encoding: 'utf8', stdio: 'pipe' },
        ),
      (err) => {
        assert.equal(err.status, 1);
        assert.match(err.stderr, /mixing vendors is forbidden/);
        return true;
      },
    );
  });
});
