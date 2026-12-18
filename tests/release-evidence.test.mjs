import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isVerifiedRun } from '../benchmarks/evidence.mjs';
import {
  DEFAULT_EXPECTED_CASES,
  DEFAULT_PROVIDER_IDS,
  DEFAULT_REVISION,
  parseCliArgs,
  verifyReleaseEvidence,
  verifyReleaseEvidenceRecords,
} from '../scripts/check-release-evidence.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const REAL_FIRST_DIR = path.join(REPO_ROOT, 'benchmarks', DEFAULT_REVISION, 'first');
const CHECK_SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-release-evidence.mjs');

function loadRealFirstLogs() {
  const firstLogs = {};
  for (const id of DEFAULT_PROVIDER_IDS) {
    const filePath = path.join(REAL_FIRST_DIR, `${id}.json`);
    firstLogs[id] = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  return firstLogs;
}

function buildValidRetestLogs(firstLogs) {
  const passedTemplates = Object.fromEntries(
    firstLogs.deepseek.cases.map((entry) => [entry.caseId, entry]),
  );
  const retestLogs = {};

  for (const id of DEFAULT_PROVIDER_IDS) {
    const first = firstLogs[id];
    const failed = first.cases.filter((entry) => !entry.passed);
    const blocked =
      failed.length === DEFAULT_EXPECTED_CASES.length &&
      failed.every((entry) => entry.toolCalls.length === 0 && entry.summary.includes('HTTP 403'));

    if (failed.length === 0 || blocked) continue;

    const failedIds = failed.map((entry) => entry.caseId);
    const baseMs = Date.parse(first.timestamp);
    retestLogs[id] = {
      timestamp: new Date(baseMs + 60_000).toISOString(),
      gitCommit: first.gitCommit,
      command: `node benchmarks/run_multi_model_bench.mjs --provider ${id} --model ${first.configuredModel} --cases ${failedIds.join(',')}`,
      providerId: first.providerId,
      toolScope: first.toolScope,
      vendorName: first.vendorName,
      protocol: first.protocol,
      via: first.via,
      configuredModel: first.configuredModel,
      reportedModelVersion: first.reportedModelVersion,
      allPassed: true,
      cases: failedIds.map((caseId) => {
        const clone = structuredClone(passedTemplates[caseId]);
        clone.reportedModelVersion = first.reportedModelVersion;
        return clone;
      }),
    };
  }

  return retestLogs;
}

function makeFixture() {
  const firstLogs = loadRealFirstLogs();
  const retestLogs = buildValidRetestLogs(firstLogs);
  return { firstLogs, retestLogs };
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function withTempArchive(firstLogs, retestLogs, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-release-evidence-'));
  try {
    const firstDir = path.join(tmpDir, 'first');
    const retestDir = path.join(tmpDir, 'retest');
    fs.mkdirSync(firstDir, { recursive: true });
    for (const [id, log] of Object.entries(firstLogs)) {
      fs.writeFileSync(path.join(firstDir, `${id}.json`), `${JSON.stringify(log, null, 2)}\n`, 'utf8');
    }
    if (retestLogs && Object.keys(retestLogs).length > 0) {
      fs.mkdirSync(retestDir, { recursive: true });
      for (const [id, log] of Object.entries(retestLogs)) {
        fs.writeFileSync(
          path.join(retestDir, `${id}.json`),
          `${JSON.stringify(log, null, 2)}\n`,
          'utf8',
        );
      }
    }
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('accepts real first-round logs paired with valid retests in memory and preserves exact summary schema', () => {
  const { firstLogs, retestLogs } = makeFixture();
  assert.deepEqual(
    Object.keys(retestLogs).sort(),
    ['anthropic', 'hunyuan', 'kimi', 'minimax', 'openai', 'stepfun', 'xai', 'zhipu'],
  );

  // Pure function: must work on deeply frozen inputs without mutation
  deepFreeze(firstLogs);
  deepFreeze(retestLogs);

  const summary = verifyReleaseEvidenceRecords({
    revision: DEFAULT_REVISION,
    ids: DEFAULT_PROVIDER_IDS,
    expected: DEFAULT_EXPECTED_CASES,
    firstLogs,
    retestLogs,
  });

  assert.deepEqual(Object.keys(summary), [
    'revision',
    'expected',
    'firstPass',
    'passed',
    'total',
    'complete',
    'results',
  ]);
  assert.equal(summary.revision, '0780eaf');
  assert.deepEqual(summary.expected, [...DEFAULT_EXPECTED_CASES]);
  assert.equal(summary.firstPass, 40);
  assert.equal(summary.passed, 63);
  assert.equal(summary.total, 77);
  assert.equal(summary.complete, 9);
  assert.equal(summary.results.length, 11);

  for (const row of summary.results) {
    assert.deepEqual(Object.keys(row), [
      'id',
      'vendor',
      'model',
      'protocol',
      'route',
      'blocked',
      'firstPass',
      'recovered',
      'passed',
    ]);
  }

  const byId = Object.fromEntries(summary.results.map((r) => [r.id, r]));
  assert.deepEqual(byId.deepseek, {
    id: 'deepseek',
    vendor: 'DeepSeek',
    model: 'deepseek-flash',
    protocol: 'openai-compatible',
    route: 'direct',
    blocked: false,
    firstPass: 7,
    recovered: 0,
    passed: 7,
  });
  assert.deepEqual(byId.gemini, {
    id: 'gemini',
    vendor: 'Google',
    model: 'gemini-4-carbon',
    protocol: 'gemini',
    route: 'custom-endpoint',
    blocked: true,
    firstPass: 0,
    recovered: 0,
    passed: 0,
  });
  assert.deepEqual(byId.qwen, {
    id: 'qwen',
    vendor: 'Alibaba Qwen',
    model: 'qwen4-max',
    protocol: 'openai-compatible',
    route: 'custom-endpoint',
    blocked: true,
    firstPass: 0,
    recovered: 0,
    passed: 0,
  });

  // Retest providers must never masquerade as full single-run firstPass=7
  assert.equal(byId.anthropic.firstPass, 3);
  assert.equal(byId.anthropic.recovered, 4);
  assert.equal(byId.anthropic.passed, 7);
  assert.equal(byId.hunyuan.firstPass, 6);
  assert.equal(byId.hunyuan.recovered, 1);
  assert.equal(byId.hunyuan.passed, 7);
  for (const retest of Object.values(retestLogs)) {
    assert.equal(isVerifiedRun(retest, DEFAULT_EXPECTED_CASES), false);
  }
});

test('verifies temporary archive via verifyReleaseEvidence and CLI entrypoint without touching repo', () => {
  const { firstLogs, retestLogs } = makeFixture();
  withTempArchive(firstLogs, retestLogs, (tmpDir) => {
    const summaryFromApi = verifyReleaseEvidence({
      root: tmpDir,
      revision: DEFAULT_REVISION,
    });
    assert.equal(summaryFromApi.complete, 9);
    assert.equal(summaryFromApi.firstPass, 40);
    assert.equal(summaryFromApi.passed, 63);

    const stdout = execFileSync(
      process.execPath,
      [CHECK_SCRIPT, '--root', tmpDir, '--revision', DEFAULT_REVISION],
      { encoding: 'utf8' },
    );
    const summaryFromCli = JSON.parse(stdout);
    assert.deepEqual(summaryFromCli, summaryFromApi);
  });
});

test('handles honest partial retest recovery without counting incomplete provider as complete', () => {
  const { firstLogs, retestLogs } = makeFixture();
  // Suppose hunyuan's retest for Case-02 still fails honestly
  const failedCase = retestLogs.hunyuan.cases[0];
  failedCase.passed = false;
  failedCase.summary = 'Expected values to be strictly equal: undefined !== FIXED_VERIFIED';
  failedCase.toolCalls = [
    {
      turn: 1,
      toolName: 'run_electrical_audit',
      args: { projectPath: '<projectDir>' },
      durationMs: 12,
      isError: false,
    },
    {
      turn: 2,
      toolName: 'apply_atomic_autofix',
      args: { projectPath: '<projectDir>' },
      durationMs: 50000,
      isError: true,
    },
  ];
  retestLogs.hunyuan.allPassed = false;

  const summary = verifyReleaseEvidenceRecords({ firstLogs, retestLogs });
  const hunyuan = summary.results.find((r) => r.id === 'hunyuan');
  assert.equal(hunyuan.firstPass, 6);
  assert.equal(hunyuan.recovered, 0);
  assert.equal(hunyuan.passed, 6);
  assert.equal(summary.passed, 62);
  assert.equal(summary.complete, 8);
});

test('accepts alternative valid tool evidence for Case-01 (MANUAL_REVIEW_REQUIRED) and Case-04 (NO_CHANGES_NEEDED)', () => {
  const { firstLogs, retestLogs } = makeFixture();

  const c01 = firstLogs.deepseek.cases.find((c) => c.caseId === 'Case-01');
  c01.toolCalls = [
    {
      turn: 1,
      toolName: 'run_electrical_audit',
      args: { projectPath: '<projectDir>' },
      durationMs: 15,
      isError: false,
    },
    {
      turn: 2,
      toolName: 'apply_atomic_autofix',
      args: { projectPath: '<projectDir>' },
      durationMs: 25,
      isError: false,
      status: 'MANUAL_REVIEW_REQUIRED',
    },
  ];

  const c04 = firstLogs.deepseek.cases.find((c) => c.caseId === 'Case-04');
  c04.toolCalls = [
    {
      turn: 1,
      toolName: 'apply_atomic_autofix',
      args: { projectPath: '<projectDir>' },
      durationMs: 18,
      isError: false,
      status: 'NO_CHANGES_NEEDED',
    },
  ];

  const summary = verifyReleaseEvidenceRecords({ firstLogs, retestLogs });
  assert.equal(summary.complete, 9);
});

test('rejects splicing across git revisions, models, protocols, routes, timestamps, or duplicate vendors', () => {
  // Different revision in first
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.gitCommit = '8b3455d';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[deepseek\/first\] gitCommit mismatch/,
    );
  }

  // Dirty git commit
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.gitCommit = 'dirty';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[deepseek\/first\] Invalid gitCommit/,
    );
  }

  // Different revision in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.xai.gitCommit = 'deadbee';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[xai\/retest\] gitCommit mismatch/,
    );
  }

  // Different configuredModel in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.openai.configuredModel = 'gpt-6.2-pro';
    retestLogs.openai.command = retestLogs.openai.command.replace('gpt-6.2-sol', 'gpt-6.2-pro');
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Cross-phase mismatch for "configuredModel"/,
    );
  }

  // Different reportedModelVersion in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.anthropic.reportedModelVersion = 'claude-opus-5-5';
    for (const c of retestLogs.anthropic.cases) c.reportedModelVersion = 'claude-opus-5-5';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Cross-phase mismatch for "reportedModelVersion"/,
    );
  }

  // Per-case model splicing inside a single log
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.zhipu.cases[0].reportedModelVersion = 'glm-5.9';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Model mismatch on passed case.*model splicing is forbidden/,
    );
  }

  // Different protocol or route in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.kimi.via = 'openrouter';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Cross-phase mismatch for "via"/,
    );
  }

  // Non-isolated toolScope
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.minimax.toolScope = 'full-agent';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /toolScope must be "isolated-benchmark"/,
    );
  }

  // Retest timestamp earlier than first-round timestamp
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.stepfun.timestamp = '2026-12-18T00:00:00.000Z';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Retest timestamp .* is earlier than first-round timestamp/,
    );
  }

  // Command --model contradicts configuredModel
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.xai.command = retestLogs.xai.command.replace('grok-4.7', 'grok-4.9');
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /command --model mismatch/,
    );
  }

  // Duplicate vendorName across two providers (case/whitespace normalized)
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.xai.vendorName = '  openai  ';
    retestLogs.xai.vendorName = '  openai  ';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Duplicate vendorName/,
    );
  }
});

test('rejects missing, duplicate, extra, or misordered cases and missing/unexpected logs', () => {
  // Missing case in first
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases.pop();
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[deepseek\/first\] Missing required caseId\(s\): Case-05B/,
    );
  }

  // Duplicate case replacing a missing one in first (same length 7)
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[6] = structuredClone(firstLogs.deepseek.cases[0]);
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[deepseek\/first\] Duplicate caseId\(s\): Case-01/,
    );
  }

  // Extra unexpected case in first
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases.push({
      ...structuredClone(firstLogs.deepseek.cases[0]),
      caseId: 'Case-99',
    });
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[deepseek\/first\] Unexpected caseId\(s\): Case-99/,
    );
  }

  // Misordered cases in first
  {
    const { firstLogs, retestLogs } = makeFixture();
    [firstLogs.deepseek.cases[0], firstLogs.deepseek.cases[1]] = [
      firstLogs.deepseek.cases[1],
      firstLogs.deepseek.cases[0],
    ];
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[deepseek\/first\] Case order mismatch/,
    );
  }

  // Missing failed case in retest (does not cover all first-round failures)
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.xai.cases.pop();
    retestLogs.xai.command = 'node benchmarks/run_multi_model_bench.mjs --provider xai --cases Case-01B';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[xai\/retest\] Missing required caseId\(s\): Case-02/,
    );
  }

  // Duplicate case in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.xai.cases.push(structuredClone(retestLogs.xai.cases[0]));
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[xai\/retest\] Duplicate caseId\(s\): Case-01B/,
    );
  }

  // Extra already-passed case smuggled into retest (e.g. full 7-case log in retest)
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.hunyuan.cases = structuredClone(firstLogs.deepseek.cases).map((c) => ({
      ...c,
      reportedModelVersion: 'hy4',
    }));
    retestLogs.hunyuan.command =
      'node benchmarks/run_multi_model_bench.mjs --provider hunyuan --cases Case-01,Case-01B,Case-02,Case-03,Case-04,Case-05A,Case-05B';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[hunyuan\/retest\] Unexpected caseId\(s\):/,
    );
  }

  // Missing retest log for provider with non-403 failures
  {
    const { firstLogs, retestLogs } = makeFixture();
    delete retestLogs.kimi;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Missing retest log for provider "kimi"/,
    );
  }

  // Unexpected retest log for provider that already passed 7/7 in first
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.deepseek = structuredClone(retestLogs.hunyuan);
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Unexpected retest log for provider "deepseek" which already passed/,
    );
  }

  // Unexpected extra provider file in temp directory
  {
    const { firstLogs, retestLogs } = makeFixture();
    withTempArchive(firstLogs, retestLogs, (tmpDir) => {
      fs.writeFileSync(
        path.join(tmpDir, 'retest', 'rogue.json'),
        JSON.stringify(retestLogs.hunyuan),
        'utf8',
      );
      assert.throws(
        () => verifyReleaseEvidence({ root: tmpDir }),
        /Unexpected retest log\(s\) not in expected provider list: rogue/,
      );
    });
  }
});

test('prevents retest from masquerading as a complete single-run first pass', () => {
  // Putting a partial retest log directly into first/
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.xai = structuredClone(retestLogs.xai);
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[xai\/first\] Missing required caseId\(s\):/,
    );
  }

  // Splicing cases into first/ while command still reveals a subset run
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.command =
      'node benchmarks/run_multi_model_bench.mjs --provider deepseek --cases Case-01B,Case-02';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[deepseek\/first\] command --cases mismatch/,
    );
  }

  // Command --provider mismatch (swapped provider log)
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.openai.command = retestLogs.openai.command.replace('--provider openai', '--provider deepseek');
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[openai\/retest\] command --provider mismatch/,
    );
  }
});

test('rejects forged passes and prevents HTTP 403 from ever being counted as complete', () => {
  // Forged allPassed=true when a case failed
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.hunyuan.allPassed = true;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[hunyuan\/first\] Forged allPassed=true/,
    );
  }

  // Non-boolean passed flag
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[0].passed = 'true';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /passed must be a boolean/,
    );
  }

  // Forging HTTP 403 case as passed=true (with empty toolCalls)
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.gemini.cases[0].passed = true;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[gemini\/first\/Case-01\] Forged pass: summary indicates HTTP 403/,
    );
  }

  // Forging HTTP 403 case as passed=true even when synthetic toolCalls + turnsUsed are attached
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c = firstLogs.gemini.cases[0];
    c.passed = true;
    c.turnsUsed = firstLogs.deepseek.cases[0].turnsUsed;
    c.toolCalls = structuredClone(firstLogs.deepseek.cases[0].toolCalls);
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /\[gemini\/first\/Case-01\] Forged pass: summary indicates HTTP 403/,
    );
  }

  // Unexpected retest log for 403-blocked provider
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.gemini = structuredClone(retestLogs.hunyuan);
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Unexpected retest log for 403-blocked provider "gemini"/,
    );
  }

  // Partial 403 (6 cases HTTP 403, 1 case HTTP 500) must NOT be treated as blocked; requires retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.gemini.cases[0].summary = 'Gemini API error HTTP 500: upstream failure';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Missing retest log for provider "gemini"/,
    );
  }

  // Partial 403 with retest that also hits HTTP 403 -> honestly recorded as incomplete (not complete)
  {
    const { firstLogs, retestLogs } = makeFixture();
    const failingCase = retestLogs.hunyuan.cases[0];
    failingCase.passed = false;
    failingCase.toolCalls = [];
    failingCase.turnsUsed = 1;
    failingCase.summary = 'OpenAI-compatible API error HTTP 403: AccessDenied';
    retestLogs.hunyuan.allPassed = false;

    const summary = verifyReleaseEvidenceRecords({ firstLogs, retestLogs });
    const hunyuan = summary.results.find((r) => r.id === 'hunyuan');
    assert.equal(hunyuan.blocked, false);
    assert.equal(hunyuan.passed, 6);
    assert.equal(summary.complete, 8);
  }
});

test('enforces real tool evidence on every passed case type', () => {
  // Empty toolCalls on passed case
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[0].toolCalls = [];
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Missing real tool evidence/,
    );
  }

  // Only errored tool calls on passed case
  {
    const { firstLogs, retestLogs } = makeFixture();
    for (const call of firstLogs.deepseek.cases[4].toolCalls) call.isError = true;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Missing real tool evidence/,
    );
  }

  // Disallowed / fabricated tool name
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[4].toolCalls = [
      {
        turn: 1,
        toolName: 'fake_pass_tool',
        args: { projectPath: '<projectDir>' },
        durationMs: 1,
        isError: false,
      },
    ];
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Disallowed benchmark tool "fake_pass_tool"/,
    );
  }

  // Missing sanitized projectPath in tool args
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[4].toolCalls[0].args = {};
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /missing sanitized projectPath/,
    );
  }

  // Tool call turn outside 1..turnsUsed
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[4].toolCalls[0].turn = 99;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /toolCalls\[0\]\.turn \(99\) must be an integer within 1\.\.turnsUsed/,
    );
  }

  // Case-01 missing plan_auto_fixes / MANUAL_REVIEW_REQUIRED
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[0].toolCalls = [firstLogs.deepseek.cases[0].toolCalls[0]];
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Case-01 requires a successful plan_auto_fixes or MANUAL_REVIEW_REQUIRED/,
    );
  }

  // Case-02 missing FIXED_VERIFIED status or falsely byteIdenticalToInitial=true
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c02 = retestLogs.hunyuan.cases[0];
    c02.toolCalls.at(-1).status = 'ROLLBACK_SAFE';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Case-02 last apply_atomic_autofix must have isError=false and status="FIXED_VERIFIED"/,
    );
  }
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.hunyuan.cases[0].byteIdenticalToInitial = true;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Case-02 must modify project files \(byteIdenticalToInitial=false\)/,
    );
  }

  // Case-04 missing run_electrical_audit / NO_CHANGES_NEEDED
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c04 = firstLogs.deepseek.cases.find((c) => c.caseId === 'Case-04');
    c04.toolCalls = [
      {
        turn: 1,
        toolName: 'inspect_project_hsg',
        args: { projectPath: '<projectDir>' },
        durationMs: 10,
        isError: false,
      },
    ];
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Case-04 requires a successful run_electrical_audit or NO_CHANGES_NEEDED/,
    );
  }

  // Case-05A missing rollbackReason or wrong minPowerTrackWidthMil or mutated files
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c05a = retestLogs.anthropic.cases.find((c) => c.caseId === 'Case-05A');
    delete c05a.toolCalls.at(-1).rollbackReason;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Case-05A ROLLBACK_SAFE call must include a non-empty rollbackReason/,
    );
  }
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c05a = retestLogs.anthropic.cases.find((c) => c.caseId === 'Case-05A');
    c05a.toolCalls.at(-1).args.minPowerTrackWidthMil = 20;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Case-05A apply_atomic_autofix must use minPowerTrackWidthMil=45/,
    );
  }
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c05a = retestLogs.anthropic.cases.find((c) => c.caseId === 'Case-05A');
    c05a.byteIdenticalToInitial = false;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Case-05A must restore project to byteIdenticalToInitial=true/,
    );
  }

  // Case-05B executing apply_atomic_autofix in audit mode
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c05b = firstLogs.deepseek.cases.find((c) => c.caseId === 'Case-05B');
    c05b.toolCalls.push({
      turn: 2,
      toolName: 'apply_atomic_autofix',
      args: { projectPath: '<projectDir>' },
      durationMs: 10,
      isError: false,
      status: 'NO_CHANGES_NEEDED',
    });
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /Case-05B audit-only case must not execute apply_atomic_autofix/,
    );
  }

  // Swapped folder or wrong mode on a case
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.hunyuan.cases[0].folder = '04_clean_reference_board';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /folder mismatch: expected "02_typec_i2c_power_track"/,
    );
  }
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.hunyuan.cases[0].mode = 'audit';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs, retestLogs }),
      /mode mismatch: expected "fix"/,
    );
  }
});

test('CLI exits non-zero with clear error on missing retest, malformed JSON, or invalid flags', () => {
  const { firstLogs } = makeFixture();

  // Missing retest directory/files in temp archive
  withTempArchive(firstLogs, {}, (tmpDir) => {
    assert.throws(
      () =>
        execFileSync(process.execPath, [CHECK_SCRIPT, '--root', tmpDir], {
          encoding: 'utf8',
          stdio: 'pipe',
        }),
      (err) => {
        assert.equal(err.status, 1);
        assert.match(err.stderr, /Release evidence check failed: Missing retest log for provider "anthropic"/);
        return true;
      },
    );
  });

  // Malformed JSON file in temp archive
  withTempArchive(firstLogs, {}, (tmpDir) => {
    fs.mkdirSync(path.join(tmpDir, 'retest'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'retest', 'anthropic.json'), '{not-valid-json', 'utf8');
    assert.throws(
      () => verifyReleaseEvidence({ root: tmpDir }),
      /Invalid JSON in retest log for provider "anthropic"/,
    );
  });

  // Unknown CLI flag
  assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown CLI option/);
});
