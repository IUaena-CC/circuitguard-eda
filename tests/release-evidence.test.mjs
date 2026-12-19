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
  LEGACY_REVISION,
  OPTIONAL_PROVIDER_IDS,
  parseCliArgs,
  verifyReleaseEvidence,
  verifyReleaseEvidenceRecords,
} from '../scripts/check-release-evidence.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const LEGACY_BASE_PROVIDER_IDS = Object.freeze([
  'anthropic',
  'deepseek',
  'gemini',
  'hunyuan',
  'kimi',
  'minimax',
  'openai',
  'qwen',
  'stepfun',
  'xai',
  'zhipu',
]);
const PREVIOUS_REVISION = 'b894c1d';
const PREVIOUS_ARCHIVE_DIR = path.join(REPO_ROOT, 'benchmarks', PREVIOUS_REVISION);
const LEGACY_FIRST_DIR = path.join(REPO_ROOT, 'benchmarks', LEGACY_REVISION, 'first');
const LEGACY_RETEST_DIR = path.join(REPO_ROOT, 'benchmarks', LEGACY_REVISION, 'retest');
const CHECK_SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-release-evidence.mjs');

function loadRealFirstLogs(ids = LEGACY_BASE_PROVIDER_IDS) {
  const firstLogs = {};
  for (const id of ids) {
    const filePath = path.join(LEGACY_FIRST_DIR, `${id}.json`);
    firstLogs[id] = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  return firstLogs;
}

function loadRealHistoricalBaseline(ids = LEGACY_BASE_PROVIDER_IDS) {
  const firstLogs = loadRealFirstLogs(ids);
  const retestLogs = {};
  for (const id of ids) {
    const filePath = path.join(LEGACY_RETEST_DIR, `${id}.json`);
    if (fs.existsSync(filePath)) {
      retestLogs[id] = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  }
  return { firstLogs, retestLogs };
}

function buildAllPassTwelveVendorFixture({ revision = DEFAULT_REVISION } = {}) {
  const legacyAll = loadRealFirstLogs(DEFAULT_PROVIDER_IDS);
  const passedTemplates = Object.fromEntries(
    legacyAll.deepseek.cases.map((entry) => [entry.caseId, entry]),
  );
  const firstLogs = {};

  for (const id of DEFAULT_PROVIDER_IDS) {
    const src = legacyAll[id];
    const model = src.reportedModelVersion;
    firstLogs[id] = {
      timestamp: '2026-12-19T12:00:00.000Z',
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
        const clone = structuredClone(passedTemplates[caseId]);
        clone.reportedModelVersion = model;
        return clone;
      }),
    };
  }

  return { firstLogs, retestLogs: {} };
}

function computeExpectedStats(firstLogs, retestLogs = {}, ids = Object.keys(firstLogs)) {
  const caseCount = DEFAULT_EXPECTED_CASES.length;
  let firstPass = 0;
  let passed = 0;
  let complete = 0;

  for (const id of ids) {
    const first = firstLogs[id];
    const failed = first.cases.filter((entry) => !entry.passed);
    const blocked =
      failed.length === caseCount &&
      failed.every((entry) => entry.toolCalls.length === 0 && /\bHTTP\s*403\b/i.test(entry.summary));
    const fp = caseCount - failed.length;
    const retry = !blocked && failed.length > 0 ? retestLogs[id] : null;
    const rec = retry ? retry.cases.filter((entry) => entry.passed).length : 0;
    const p = fp + rec;
    firstPass += fp;
    passed += p;
    if (!blocked && p === caseCount) complete += 1;
  }

  return {
    firstPass,
    passed,
    total: ids.length * caseCount,
    complete,
    providerCount: ids.length,
  };
}

function buildXiaomiLogs(
  firstLogs,
  { failedCaseIds = [], model = 'mimo-v2.6-pro', revision = LEGACY_REVISION } = {},
) {
  const failedSet = new Set(failedCaseIds);
  const baseCases = firstLogs.deepseek.cases.map((entry) => {
    const clone = structuredClone(entry);
    clone.reportedModelVersion = model;
    if (failedSet.has(clone.caseId)) {
      clone.passed = false;
      clone.summary = 'Transient EDA probe timeout';
      clone.toolCalls = [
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
          durationMs: 45000,
          isError: true,
        },
      ];
      clone.turnsUsed = 2;
    }
    return clone;
  });

  const first = {
    timestamp: '2026-12-18T14:00:00.000Z',
    gitCommit: revision,
    command: `node benchmarks/run_multi_model_bench.mjs --provider xiaomi --model ${model} --cases ${DEFAULT_EXPECTED_CASES.join(',')}`,
    providerId: 'xiaomi',
    toolScope: 'isolated-benchmark',
    vendorName: 'xiaomi',
    protocol: 'openai-compatible',
    via: 'direct',
    configuredModel: model,
    reportedModelVersion: model,
    allPassed: failedCaseIds.length === 0,
    cases: baseCases,
  };

  if (failedCaseIds.length === 0) {
    return { first, retest: null };
  }

  const orderedFailed = DEFAULT_EXPECTED_CASES.filter((id) => failedSet.has(id));
  const retest = {
    timestamp: '2026-12-18T14:05:00.000Z',
    gitCommit: revision,
    command: `node benchmarks/run_multi_model_bench.mjs --provider xiaomi --model ${model} --cases ${orderedFailed.join(',')}`,
    providerId: 'xiaomi',
    toolScope: 'isolated-benchmark',
    vendorName: 'xiaomi',
    protocol: 'openai-compatible',
    via: 'direct',
    configuredModel: model,
    reportedModelVersion: model,
    allPassed: true,
    cases: orderedFailed.map((caseId) => {
      const tpl = firstLogs.deepseek.cases.find((c) => c.caseId === caseId);
      const clone = structuredClone(tpl);
      clone.reportedModelVersion = model;
      return clone;
    }),
  };

  return { first, retest };
}

function buildValidRetestLogs(firstLogs) {
  const passedTemplates = Object.fromEntries(
    firstLogs.deepseek.cases.map((entry) => [entry.caseId, entry]),
  );
  const retestLogs = {};

  for (const id of LEGACY_BASE_PROVIDER_IDS) {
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
    revision: LEGACY_REVISION,
    ids: LEGACY_BASE_PROVIDER_IDS,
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
  const expectedStats = computeExpectedStats(firstLogs, retestLogs, LEGACY_BASE_PROVIDER_IDS);
  assert.equal(summary.revision, LEGACY_REVISION);
  assert.deepEqual(summary.expected, [...DEFAULT_EXPECTED_CASES]);
  assert.equal(summary.firstPass, expectedStats.firstPass);
  assert.equal(summary.passed, expectedStats.passed);
  assert.equal(summary.total, expectedStats.total);
  assert.equal(summary.complete, expectedStats.complete);
  assert.equal(summary.results.length, expectedStats.providerCount);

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
  const expectedStats = computeExpectedStats(firstLogs, retestLogs, LEGACY_BASE_PROVIDER_IDS);
  withTempArchive(firstLogs, retestLogs, (tmpDir) => {
    const summaryFromApi = verifyReleaseEvidence({
      root: tmpDir,
      revision: LEGACY_REVISION,
    });
    assert.equal(summaryFromApi.complete, expectedStats.complete);
    assert.equal(summaryFromApi.firstPass, expectedStats.firstPass);
    assert.equal(summaryFromApi.passed, expectedStats.passed);
    assert.equal(summaryFromApi.total, expectedStats.total);
    assert.equal(summaryFromApi.results.length, expectedStats.providerCount);

    const stdout = execFileSync(
      process.execPath,
      [CHECK_SCRIPT, '--root', tmpDir, '--revision', LEGACY_REVISION],
      { encoding: 'utf8' },
    );
    const summaryFromCli = JSON.parse(stdout);
    assert.deepEqual(summaryFromCli, summaryFromApi);
  });
});

test('handles honest partial retest recovery without counting incomplete provider as complete', () => {
  const { firstLogs, retestLogs } = makeFixture();
  const baseline = computeExpectedStats(firstLogs, retestLogs, LEGACY_BASE_PROVIDER_IDS);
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

  const summary = verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs });
  const hunyuan = summary.results.find((r) => r.id === 'hunyuan');
  assert.equal(hunyuan.firstPass, 6);
  assert.equal(hunyuan.recovered, 0);
  assert.equal(hunyuan.passed, 6);
  assert.equal(summary.passed, baseline.passed - 1);
  assert.equal(summary.complete, baseline.complete - 1);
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

  const baseline = computeExpectedStats(firstLogs, retestLogs, LEGACY_BASE_PROVIDER_IDS);
  const summary = verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs });
  assert.equal(summary.complete, baseline.complete);
  assert.equal(summary.passed, baseline.passed);
});

test('rejects splicing across git revisions, models, protocols, routes, timestamps, or duplicate vendors', () => {
  // Different revision in first
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.gitCommit = '8b3455d';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[deepseek\/first\] gitCommit mismatch/,
    );
  }

  // Dirty git commit
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.gitCommit = 'dirty';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[deepseek\/first\] Invalid gitCommit/,
    );
  }

  // Different revision in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.xai.gitCommit = 'deadbee';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xai\/retest\] gitCommit mismatch/,
    );
  }

  // Different configuredModel in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.openai.configuredModel = 'gpt-6.2-pro';
    retestLogs.openai.command = retestLogs.openai.command.replace('gpt-6.2-sol', 'gpt-6.2-pro');
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Cross-phase mismatch for "configuredModel"/,
    );
  }

  // Different reportedModelVersion in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.anthropic.reportedModelVersion = 'claude-opus-5-5';
    for (const c of retestLogs.anthropic.cases) c.reportedModelVersion = 'claude-opus-5-5';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Cross-phase mismatch for "reportedModelVersion"/,
    );
  }

  // Per-case model splicing inside a single log
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.zhipu.cases[0].reportedModelVersion = 'glm-5.9';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Model mismatch on passed case.*model splicing is forbidden/,
    );
  }

  // Different protocol or route in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.kimi.via = 'openrouter';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Cross-phase mismatch for "via"/,
    );
  }

  // Non-isolated toolScope
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.minimax.toolScope = 'full-agent';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /toolScope must be "isolated-benchmark"/,
    );
  }

  // Retest timestamp earlier than first-round timestamp
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.stepfun.timestamp = '2026-12-18T00:00:00.000Z';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Retest timestamp .* is earlier than first-round timestamp/,
    );
  }

  // Command --model contradicts configuredModel
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.xai.command = retestLogs.xai.command.replace('grok-4.7', 'grok-4.9');
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /command --model mismatch/,
    );
  }

  // Duplicate vendorName across two providers (case/whitespace normalized)
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.xai.vendorName = '  openai  ';
    retestLogs.xai.vendorName = '  openai  ';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[deepseek\/first\] Missing required caseId\(s\): Case-05B/,
    );
  }

  // Duplicate case replacing a missing one in first (same length 7)
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[6] = structuredClone(firstLogs.deepseek.cases[0]);
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[deepseek\/first\] Case order mismatch/,
    );
  }

  // Missing failed case in retest (does not cover all first-round failures)
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.xai.cases.pop();
    retestLogs.xai.command = 'node benchmarks/run_multi_model_bench.mjs --provider xai --cases Case-01B';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xai\/retest\] Missing required caseId\(s\): Case-02/,
    );
  }

  // Duplicate case in retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.xai.cases.push(structuredClone(retestLogs.xai.cases[0]));
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[hunyuan\/retest\] Unexpected caseId\(s\):/,
    );
  }

  // Missing retest log for provider with non-403 failures
  {
    const { firstLogs, retestLogs } = makeFixture();
    delete retestLogs.kimi;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Missing retest log for provider "kimi"/,
    );
  }

  // Unexpected retest log for provider that already passed 7/7 in first
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.deepseek = structuredClone(retestLogs.hunyuan);
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
        () => verifyReleaseEvidence({ root: tmpDir, revision: LEGACY_REVISION }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xai\/first\] Missing required caseId\(s\):/,
    );
  }

  // Splicing cases into first/ while command still reveals a subset run
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.command =
      'node benchmarks/run_multi_model_bench.mjs --provider deepseek --cases Case-01B,Case-02';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[deepseek\/first\] command --cases mismatch/,
    );
  }

  // Command --provider mismatch (swapped provider log)
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.openai.command = retestLogs.openai.command.replace('--provider openai', '--provider deepseek');
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[hunyuan\/first\] Forged allPassed=true/,
    );
  }

  // Non-boolean passed flag
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[0].passed = 'true';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /passed must be a boolean/,
    );
  }

  // Forging HTTP 403 case as passed=true (with empty toolCalls)
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.gemini.cases[0].passed = true;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[gemini\/first\/Case-01\] Forged pass: summary indicates HTTP 403/,
    );
  }

  // Unexpected retest log for 403-blocked provider
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.gemini = structuredClone(retestLogs.hunyuan);
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Unexpected retest log for 403-blocked provider "gemini"/,
    );
  }

  // Partial 403 (6 cases HTTP 403, 1 case HTTP 500) must NOT be treated as blocked; requires retest
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.gemini.cases[0].summary = 'Gemini API error HTTP 500: upstream failure';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Missing retest log for provider "gemini"/,
    );
  }

  // Partial 403 with retest that also hits HTTP 403 -> honestly recorded as incomplete (not complete)
  {
    const { firstLogs, retestLogs } = makeFixture();
    const baseline = computeExpectedStats(firstLogs, retestLogs, LEGACY_BASE_PROVIDER_IDS);
    const failingCase = retestLogs.hunyuan.cases[0];
    failingCase.passed = false;
    failingCase.toolCalls = [];
    failingCase.turnsUsed = 1;
    failingCase.summary = 'OpenAI-compatible API error HTTP 403: AccessDenied';
    retestLogs.hunyuan.allPassed = false;

    const summary = verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs });
    const hunyuan = summary.results.find((r) => r.id === 'hunyuan');
    assert.equal(hunyuan.blocked, false);
    assert.equal(hunyuan.passed, 6);
    assert.equal(summary.passed, baseline.passed - 1);
    assert.equal(summary.complete, baseline.complete - 1);
  }
});

test('enforces real tool evidence on every passed case type', () => {
  // Empty toolCalls on passed case
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[0].toolCalls = [];
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Missing real tool evidence/,
    );
  }

  // Only errored tool calls on passed case
  {
    const { firstLogs, retestLogs } = makeFixture();
    for (const call of firstLogs.deepseek.cases[4].toolCalls) call.isError = true;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Disallowed benchmark tool "fake_pass_tool"/,
    );
  }

  // Missing sanitized projectPath in tool args
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[4].toolCalls[0].args = {};
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /missing sanitized projectPath/,
    );
  }

  // Tool call turn outside 1..turnsUsed
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[4].toolCalls[0].turn = 99;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /toolCalls\[0\]\.turn \(99\) must be an integer within 1\.\.turnsUsed/,
    );
  }

  // Case-01 missing plan_auto_fixes / MANUAL_REVIEW_REQUIRED
  {
    const { firstLogs, retestLogs } = makeFixture();
    firstLogs.deepseek.cases[0].toolCalls = [firstLogs.deepseek.cases[0].toolCalls[0]];
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Case-01 requires a successful plan_auto_fixes or MANUAL_REVIEW_REQUIRED/,
    );
  }

  // Case-02 missing FIXED_VERIFIED status or falsely byteIdenticalToInitial=true
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c02 = retestLogs.hunyuan.cases[0];
    c02.toolCalls.at(-1).status = 'ROLLBACK_SAFE';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Case-02 last apply_atomic_autofix must have isError=false and status="FIXED_VERIFIED"/,
    );
  }
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.hunyuan.cases[0].byteIdenticalToInitial = true;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Case-04 requires a successful run_electrical_audit or NO_CHANGES_NEEDED/,
    );
  }

  // Case-05A missing rollbackReason or wrong minPowerTrackWidthMil or mutated files
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c05a = retestLogs.anthropic.cases.find((c) => c.caseId === 'Case-05A');
    delete c05a.toolCalls.at(-1).rollbackReason;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Case-05A ROLLBACK_SAFE call must include a non-empty rollbackReason/,
    );
  }
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c05a = retestLogs.anthropic.cases.find((c) => c.caseId === 'Case-05A');
    c05a.toolCalls.at(-1).args.minPowerTrackWidthMil = 20;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Case-05A apply_atomic_autofix must use minPowerTrackWidthMil=45/,
    );
  }
  {
    const { firstLogs, retestLogs } = makeFixture();
    const c05a = retestLogs.anthropic.cases.find((c) => c.caseId === 'Case-05A');
    c05a.byteIdenticalToInitial = false;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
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
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Case-05B audit-only case must not execute apply_atomic_autofix/,
    );
  }

  // Swapped folder or wrong mode on a case
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.hunyuan.cases[0].folder = '04_clean_reference_board';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /folder mismatch: expected "02_typec_i2c_power_track"/,
    );
  }
  {
    const { firstLogs, retestLogs } = makeFixture();
    retestLogs.hunyuan.cases[0].mode = 'audit';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /mode mismatch: expected "fix"/,
    );
  }
});

test('CLI exits non-zero with clear error on missing retest, malformed JSON, or invalid flags', () => {
  const { firstLogs } = makeFixture();

  // Missing retest directory/files in temp archive (explicit 0780eaf fixture & revision)
  withTempArchive(firstLogs, {}, (tmpDir) => {
    assert.throws(
      () =>
        execFileSync(process.execPath, [CHECK_SCRIPT, '--root', tmpDir, '--revision', LEGACY_REVISION], {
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
      () => verifyReleaseEvidence({ root: tmpDir, revision: LEGACY_REVISION }),
      /Invalid JSON in retest log for provider "anthropic"/,
    );
  });

  // Unknown CLI flag
  assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown CLI option/);
});

test('verifies real legacy 0780eaf repository archive and 11-vendor historical baseline via explicit --revision 0780eaf', () => {
  // 1. Real original 11-vendor historical baseline (real first + real retest logs, without xiaomi)
  const historical = loadRealHistoricalBaseline(LEGACY_BASE_PROVIDER_IDS);
  const historicalExpected = computeExpectedStats(
    historical.firstLogs,
    historical.retestLogs,
    LEGACY_BASE_PROVIDER_IDS,
  );
  withTempArchive(historical.firstLogs, historical.retestLogs, (tmpDir) => {
    const summary = verifyReleaseEvidence({ root: tmpDir, revision: LEGACY_REVISION });
    assert.deepEqual(
      summary.results.map((r) => r.id),
      [...LEGACY_BASE_PROVIDER_IDS],
    );
    assert.equal(summary.revision, LEGACY_REVISION);
    assert.equal(summary.firstPass, historicalExpected.firstPass);
    assert.equal(summary.passed, historicalExpected.passed);
    assert.equal(summary.total, historicalExpected.total);
    assert.equal(summary.complete, historicalExpected.complete);
  });

  // 2. Real legacy 0780eaf repository archive via API and CLI (--revision 0780eaf)
  const expectedLegacyIds = DEFAULT_PROVIDER_IDS.filter((id) =>
    fs.existsSync(path.join(LEGACY_FIRST_DIR, `${id}.json`)),
  );
  const realSummary = verifyReleaseEvidence({ revision: LEGACY_REVISION });
  assert.equal(realSummary.revision, LEGACY_REVISION);
  assert.deepEqual(realSummary.expected, [...DEFAULT_EXPECTED_CASES]);
  assert.deepEqual(
    realSummary.results.map((r) => r.id),
    expectedLegacyIds,
  );
  assert.equal(realSummary.total, realSummary.results.length * realSummary.expected.length);
  assert.equal(
    realSummary.firstPass,
    realSummary.results.reduce((sum, r) => sum + r.firstPass, 0),
  );
  assert.equal(
    realSummary.passed,
    realSummary.results.reduce((sum, r) => sum + r.passed, 0),
  );
  assert.equal(
    realSummary.complete,
    realSummary.results.filter((r) => !r.blocked && r.passed === realSummary.expected.length).length,
  );

  const cliOut = execFileSync(process.execPath, [CHECK_SCRIPT, '--revision', LEGACY_REVISION], {
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(cliOut), realSummary);
});

test('enforces 12-vendor requirement and supports clean first-pass archives on default revision 8a63201', () => {
  assert.equal(DEFAULT_REVISION, '8a63201');
  assert.equal(DEFAULT_PROVIDER_IDS.length, 12);
  assert.ok(DEFAULT_PROVIDER_IDS.includes('xiaomi'));
  assert.deepEqual([...OPTIONAL_PROVIDER_IDS], []);

  // 1. Complete 12-vendor archive at default 8a63201 with all 12 passing 7/7 in first round (no retest dir, no 403)
  {
    const { firstLogs, retestLogs } = buildAllPassTwelveVendorFixture();
    deepFreeze(firstLogs);
    deepFreeze(retestLogs);

    const summary = verifyReleaseEvidenceRecords({ firstLogs, retestLogs });
    assert.equal(summary.revision, DEFAULT_REVISION);
    assert.deepEqual(summary.expected, [...DEFAULT_EXPECTED_CASES]);
    assert.deepEqual(
      summary.results.map((r) => r.id),
      [...DEFAULT_PROVIDER_IDS],
    );
    assert.equal(summary.firstPass, DEFAULT_PROVIDER_IDS.length * DEFAULT_EXPECTED_CASES.length);
    assert.equal(summary.passed, DEFAULT_PROVIDER_IDS.length * DEFAULT_EXPECTED_CASES.length);
    assert.equal(summary.total, DEFAULT_PROVIDER_IDS.length * DEFAULT_EXPECTED_CASES.length);
    assert.equal(summary.complete, DEFAULT_PROVIDER_IDS.length);
    assert.ok(summary.results.every((r) => r.blocked === false && r.recovered === 0 && r.passed === 7));

    withTempArchive(firstLogs, {}, (tmpDir) => {
      const apiSummary = verifyReleaseEvidence({ root: tmpDir });
      assert.deepEqual(apiSummary, summary);
      const cliOut = execFileSync(process.execPath, [CHECK_SCRIPT, '--root', tmpDir], {
        encoding: 'utf8',
      });
      assert.deepEqual(JSON.parse(cliOut), summary);

      // Reverse cross-revision check: 8a63201 logs must be rejected against historical revisions
      assert.throws(
        () => verifyReleaseEvidence({ root: tmpDir, revision: PREVIOUS_REVISION }),
        /gitCommit mismatch: expected "b894c1d", got "8a63201"/,
      );
      assert.throws(
        () =>
          execFileSync(
            process.execPath,
            [CHECK_SCRIPT, '--root', tmpDir, '--revision', PREVIOUS_REVISION],
            { encoding: 'utf8', stdio: 'pipe' },
          ),
        (err) => {
          assert.equal(err.status, 1);
          assert.match(err.stderr, /gitCommit mismatch: expected "b894c1d", got "8a63201"/);
          return true;
        },
      );
      assert.throws(
        () => verifyReleaseEvidence({ root: tmpDir, revision: LEGACY_REVISION }),
        /gitCommit mismatch: expected "0780eaf", got "8a63201"/,
      );
    });
  }

  // 2. Default 8a63201 MUST reject archives missing xiaomi (only 11 vendors)
  {
    const { firstLogs } = buildAllPassTwelveVendorFixture();
    delete firstLogs.xiaomi;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs }),
      /Missing first-round log for provider "xiaomi"/,
    );
    withTempArchive(firstLogs, {}, (tmpDir) => {
      assert.throws(
        () =>
          execFileSync(process.execPath, [CHECK_SCRIPT, '--root', tmpDir], {
            encoding: 'utf8',
            stdio: 'pipe',
          }),
        (err) => {
          assert.equal(err.status, 1);
          assert.match(err.stderr, /Missing first-round log for provider "xiaomi"/);
          return true;
        },
      );
    });
  }

  // 3. Default 8a63201 MUST reject 0780eaf and b894c1d logs (cross-revision splicing forbidden)
  {
    const legacy12 = loadRealHistoricalBaseline(DEFAULT_PROVIDER_IDS);
    assert.throws(
      () =>
        verifyReleaseEvidenceRecords({
          firstLogs: legacy12.firstLogs,
          retestLogs: legacy12.retestLogs,
        }),
      /gitCommit mismatch: expected "8a63201", got "0780eaf"/,
    );
    assert.throws(
      () => verifyReleaseEvidence({ root: PREVIOUS_ARCHIVE_DIR }),
      /gitCommit mismatch: expected "8a63201", got "b894c1d"/,
    );
    assert.throws(
      () =>
        execFileSync(process.execPath, [CHECK_SCRIPT, '--root', PREVIOUS_ARCHIVE_DIR], {
          encoding: 'utf8',
          stdio: 'pipe',
        }),
      (err) => {
        assert.equal(err.status, 1);
        assert.match(err.stderr, /gitCommit mismatch: expected "8a63201", got "b894c1d"/);
        return true;
      },
    );
  }

  // 4. Default 8a63201 supports optional retest recovery when a non-403 failure occurs, and rejects missing retest
  {
    const { firstLogs } = buildAllPassTwelveVendorFixture();
    const { first, retest } = buildXiaomiLogs(firstLogs, {
      failedCaseIds: ['Case-02'],
      revision: DEFAULT_REVISION,
    });
    firstLogs.xiaomi = first;

    assert.throws(
      () => verifyReleaseEvidenceRecords({ firstLogs }),
      /Missing retest log for provider "xiaomi"/,
    );

    const summary = verifyReleaseEvidenceRecords({
      firstLogs,
      retestLogs: { xiaomi: retest },
    });
    const xiaomiRow = summary.results.find((r) => r.id === 'xiaomi');
    assert.equal(xiaomiRow.firstPass, 6);
    assert.equal(xiaomiRow.recovered, 1);
    assert.equal(xiaomiRow.passed, 7);
    assert.equal(summary.complete, DEFAULT_PROVIDER_IDS.length);
  }
});

test('verifies real historical b894c1d repository archive via explicit --revision b894c1d', () => {
  const realSummary = verifyReleaseEvidence({ revision: PREVIOUS_REVISION });
  assert.equal(realSummary.revision, PREVIOUS_REVISION);
  assert.deepEqual(realSummary.expected, [...DEFAULT_EXPECTED_CASES]);
  assert.deepEqual(
    realSummary.results.map((r) => r.id),
    [...DEFAULT_PROVIDER_IDS],
  );
  assert.equal(realSummary.total, DEFAULT_PROVIDER_IDS.length * DEFAULT_EXPECTED_CASES.length);
  assert.equal(
    realSummary.firstPass,
    realSummary.results.reduce((sum, r) => sum + r.firstPass, 0),
  );
  assert.equal(
    realSummary.passed,
    realSummary.results.reduce((sum, r) => sum + r.passed, 0),
  );
  assert.equal(
    realSummary.complete,
    realSummary.results.filter((r) => !r.blocked && r.passed === realSummary.expected.length).length,
  );

  const cliOut = execFileSync(process.execPath, [CHECK_SCRIPT, '--revision', PREVIOUS_REVISION], {
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(cliOut), realSummary);
});

test('verifies real 8a63201 repository archive without hardcoded failure or retest assumptions', () => {
  const realSummary = verifyReleaseEvidence();
  assert.equal(realSummary.revision, DEFAULT_REVISION);
  assert.deepEqual(realSummary.expected, [...DEFAULT_EXPECTED_CASES]);
  assert.deepEqual(
    realSummary.results.map((r) => r.id),
    [...DEFAULT_PROVIDER_IDS],
  );
  assert.equal(realSummary.total, DEFAULT_PROVIDER_IDS.length * DEFAULT_EXPECTED_CASES.length);
  assert.equal(
    realSummary.firstPass,
    realSummary.results.reduce((sum, r) => sum + r.firstPass, 0),
  );
  assert.equal(
    realSummary.passed,
    realSummary.results.reduce((sum, r) => sum + r.passed, 0),
  );
  assert.equal(
    realSummary.complete,
    realSummary.results.filter((r) => !r.blocked && r.passed === realSummary.expected.length).length,
  );

  const cliOut = execFileSync(process.execPath, [CHECK_SCRIPT], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(cliOut), realSummary);
});

test('auto-detects in-memory xiaomi extension on legacy 0780eaf (7/7 first pass and retest recovery) with unchanged summary schema', () => {
  // Full 7/7 first-round pass (providerId=vendorName=xiaomi, protocol=openai-compatible, via=direct)
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const baseSummary = verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs });
    const { first } = buildXiaomiLogs(firstLogs);
    firstLogs.xiaomi = first;

    const summary = verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs });
    assert.deepEqual(Object.keys(summary), Object.keys(baseSummary));
    assert.equal(summary.results.length, baseSummary.results.length + 1);
    assert.equal(summary.total, baseSummary.total + DEFAULT_EXPECTED_CASES.length);
    assert.equal(summary.firstPass, baseSummary.firstPass + DEFAULT_EXPECTED_CASES.length);
    assert.equal(summary.passed, baseSummary.passed + DEFAULT_EXPECTED_CASES.length);
    assert.equal(summary.complete, baseSummary.complete + 1);

    const xiaomiRow = summary.results.find((r) => r.id === 'xiaomi');
    assert.deepEqual(xiaomiRow, {
      id: 'xiaomi',
      vendor: 'xiaomi',
      model: 'mimo-v2.6-pro',
      protocol: 'openai-compatible',
      route: 'direct',
      blocked: false,
      firstPass: DEFAULT_EXPECTED_CASES.length,
      recovered: 0,
      passed: DEFAULT_EXPECTED_CASES.length,
    });

    // Temp archive + CLI auto-detection (explicit legacy 0780eaf revision)
    withTempArchive(firstLogs, retestLogs, (tmpDir) => {
      const apiSummary = verifyReleaseEvidence({ root: tmpDir, revision: LEGACY_REVISION });
      assert.deepEqual(apiSummary, summary);
      const cliOut = execFileSync(
        process.execPath,
        [CHECK_SCRIPT, '--root', tmpDir, '--revision', LEGACY_REVISION],
        { encoding: 'utf8' },
      );
      assert.deepEqual(JSON.parse(cliOut), summary);
    });
  }

  // Partial first-round pass + valid retest recovery for xiaomi
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const baseSummary = verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs });
    const { first, retest } = buildXiaomiLogs(firstLogs, { failedCaseIds: ['Case-02', 'Case-03'] });
    firstLogs.xiaomi = first;
    retestLogs.xiaomi = retest;

    const summary = verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs });
    const xiaomiRow = summary.results.find((r) => r.id === 'xiaomi');
    assert.equal(xiaomiRow.firstPass, DEFAULT_EXPECTED_CASES.length - 2);
    assert.equal(xiaomiRow.recovered, 2);
    assert.equal(xiaomiRow.passed, DEFAULT_EXPECTED_CASES.length);
    assert.equal(summary.firstPass, baseSummary.firstPass + DEFAULT_EXPECTED_CASES.length - 2);
    assert.equal(summary.passed, baseSummary.passed + DEFAULT_EXPECTED_CASES.length);
    assert.equal(summary.complete, baseSummary.complete + 1);
  }
});

test('rejects xiaomi duplicates, model impersonation, mixed versions, and invalid xiaomi retests', () => {
  // Duplicate xiaomi in explicit ids (exact & case variant)
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    firstLogs.xiaomi = buildXiaomiLogs(firstLogs).first;
    assert.throws(
      () =>
        verifyReleaseEvidenceRecords({
          revision: LEGACY_REVISION,
          ids: [...LEGACY_BASE_PROVIDER_IDS, 'xiaomi', 'xiaomi'],
          firstLogs,
          retestLogs,
        }),
      /Duplicate entry "xiaomi" in ids/,
    );
    assert.throws(
      () =>
        verifyReleaseEvidenceRecords({
          revision: LEGACY_REVISION,
          ids: [...LEGACY_BASE_PROVIDER_IDS, 'xiaomi', 'XIAOMI'],
          firstLogs,
          retestLogs,
        }),
      /Duplicate entry "XIAOMI" in ids/,
    );
  }

  // Extra xiaomi alias file/entry alongside xiaomi
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    firstLogs.xiaomi = buildXiaomiLogs(firstLogs).first;
    firstLogs.mimo = { ...structuredClone(firstLogs.xiaomi), providerId: 'mimo' };
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Unexpected first-round log\(s\) not in expected provider list: mimo/,
    );
  }

  // Duplicate xiaomi vendor across two providers (alias normalization)
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    firstLogs.xiaomi = buildXiaomiLogs(firstLogs).first;
    firstLogs.xai.vendorName = 'Xiaomi MiMo';
    retestLogs.xai.vendorName = 'Xiaomi MiMo';
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Duplicate vendorName/,
    );
  }

  // Model impersonation: xiaomi configured as mimo-v2.6-pro but reporting another vendor's model
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { first } = buildXiaomiLogs(firstLogs);
    first.reportedModelVersion = 'hy4';
    for (const c of first.cases) c.reportedModelVersion = 'hy4';
    firstLogs.xiaomi = first;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xiaomi\/first\] reportedModelVersion "hy4" does not match provider "xiaomi"/,
    );
  }

  // Model impersonation: xiaomi configured and reported as deepseek
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { first } = buildXiaomiLogs(firstLogs, { model: 'deepseek-chat' });
    first.reportedModelVersion = 'deepseek-flash';
    for (const c of first.cases) c.reportedModelVersion = 'deepseek-flash';
    firstLogs.xiaomi = first;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xiaomi\/first\] configuredModel "deepseek-chat" does not match provider "xiaomi"/,
    );
  }

  // Model impersonation: single case spliced to another model inside xiaomi log
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { first } = buildXiaomiLogs(firstLogs);
    first.cases[0].reportedModelVersion = 'hy4';
    firstLogs.xiaomi = first;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xiaomi\/first\/Case-01\] Model mismatch on passed case/,
    );
  }

  // Model impersonation: xiaomi vendorName spoofing another vendor
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { first } = buildXiaomiLogs(firstLogs);
    first.vendorName = 'Tencent Hunyuan';
    firstLogs.xiaomi = first;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xiaomi\/first\] vendorName mismatch for provider "xiaomi"/,
    );
  }

  // Model impersonation: xiaomi command --model contradicts configuredModel
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { first } = buildXiaomiLogs(firstLogs);
    first.command = first.command.replace('mimo-v2.6-pro', 'mimo-v2-flash');
    firstLogs.xiaomi = first;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xiaomi\/first\] command --model mismatch/,
    );
  }

  // Model impersonation: xiaomi retest switches model version
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { first, retest } = buildXiaomiLogs(firstLogs, { failedCaseIds: ['Case-02'] });
    retest.reportedModelVersion = 'mimo-v2-flash';
    for (const c of retest.cases) c.reportedModelVersion = 'mimo-v2-flash';
    firstLogs.xiaomi = first;
    retestLogs.xiaomi = retest;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xiaomi\/retest\] Cross-phase mismatch for "reportedModelVersion"/,
    );
  }

  // Mixed git revision in xiaomi first & retest
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { first } = buildXiaomiLogs(firstLogs);
    first.gitCommit = '8b3455d';
    firstLogs.xiaomi = first;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xiaomi\/first\] gitCommit mismatch/,
    );
  }
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { first, retest } = buildXiaomiLogs(firstLogs, { failedCaseIds: ['Case-02'] });
    retest.gitCommit = '8b3455d';
    firstLogs.xiaomi = first;
    retestLogs.xiaomi = retest;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /\[xiaomi\/retest\] gitCommit mismatch/,
    );
  }

  // Orphan retest/xiaomi.json without first/xiaomi.json
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    const { retest } = buildXiaomiLogs(firstLogs, { failedCaseIds: ['Case-02'] });
    retestLogs.xiaomi = retest;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Unexpected retest log\(s\) not in expected provider list: xiaomi/,
    );
  }

  // Unexpected retest when xiaomi already passed 7/7 in first
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    firstLogs.xiaomi = buildXiaomiLogs(firstLogs).first;
    retestLogs.xiaomi = buildXiaomiLogs(firstLogs, { failedCaseIds: ['Case-02'] }).retest;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Unexpected retest log for provider "xiaomi" which already passed/,
    );
  }

  // Missing retest when xiaomi has first-round non-403 failure
  {
    const { firstLogs, retestLogs } = loadRealHistoricalBaseline();
    firstLogs.xiaomi = buildXiaomiLogs(firstLogs, { failedCaseIds: ['Case-02'] }).first;
    assert.throws(
      () => verifyReleaseEvidenceRecords({ revision: LEGACY_REVISION, firstLogs, retestLogs }),
      /Missing retest log for provider "xiaomi"/,
    );
  }
});
