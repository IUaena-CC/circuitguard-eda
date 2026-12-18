import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { isVerifiedRun } from '../benchmarks/evidence.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const logsDir = path.join(repoRoot, 'benchmarks', 'logs');

const EXPECTED_SIX_CASE_IDS = [
  'Case-01',
  'Case-02',
  'Case-03',
  'Case-04',
  'Case-05A',
  'Case-05B',
];

function makeValidRecord(overrides = {}) {
  return {
    timestamp: '2026-12-07T14:47:43.746Z',
    gitCommit: '8b3455d',
    providerId: 'openai',
    vendorName: 'OpenAI',
    configuredModel: 'gpt-6.2-sol',
    reportedModelVersion: 'gpt-6.2-sol',
    allPassed: true,
    cases: EXPECTED_SIX_CASE_IDS.map((caseId) => ({ caseId, passed: true })),
    ...overrides,
  };
}

test('accepts all existing 6-case historical benchmark logs', () => {
  const files = fs
    .readdirSync(logsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  assert.ok(files.length > 0, 'Expected historical benchmark JSON logs in benchmarks/logs');

  for (const file of files) {
    const rec = JSON.parse(fs.readFileSync(path.join(logsDir, file), 'utf8'));
    assert.equal(
      isVerifiedRun(rec, EXPECTED_SIX_CASE_IDS),
      true,
      `Expected historical log ${file} to be verified`,
    );
  }

  // Real historical log must fail exact-coverage checks when expectedIds differs
  const sampleRec = JSON.parse(fs.readFileSync(path.join(logsDir, files[0]), 'utf8'));
  assert.equal(isVerifiedRun(sampleRec, EXPECTED_SIX_CASE_IDS.slice(0, 5)), false);
  assert.equal(isVerifiedRun(sampleRec, [...EXPECTED_SIX_CASE_IDS, 'Case-06']), false);
});

test('accepts valid records regardless of case order, model fallback, or 7-40 hex commit length', () => {
  const reversedCases = [...EXPECTED_SIX_CASE_IDS].reverse().map((caseId) => ({ caseId, passed: true }));
  assert.equal(isVerifiedRun(makeValidRecord({ cases: reversedCases }), EXPECTED_SIX_CASE_IDS), true);

  // Only reportedModelVersion present
  assert.equal(
    isVerifiedRun(makeValidRecord({ configuredModel: '', reportedModelVersion: 'model-v1' }), EXPECTED_SIX_CASE_IDS),
    true,
  );
  // Only configuredModel present
  assert.equal(
    isVerifiedRun(makeValidRecord({ reportedModelVersion: '', configuredModel: 'model-v1' }), EXPECTED_SIX_CASE_IDS),
    true,
  );
  assert.equal(
    isVerifiedRun(makeValidRecord({ reportedModelVersion: undefined, configuredModel: 'model-v1' }), EXPECTED_SIX_CASE_IDS),
    true,
  );

  // 7-char uppercase and 40-char full SHA
  assert.equal(isVerifiedRun(makeValidRecord({ gitCommit: '8B3455D' }), EXPECTED_SIX_CASE_IDS), true);
  assert.equal(
    isVerifiedRun(
      makeValidRecord({ gitCommit: '0123456789abcdef0123456789ABCDEF01234567' }),
      EXPECTED_SIX_CASE_IDS,
    ),
    true,
  );

  // Pure function: works on deeply frozen inputs without mutating
  const frozenRec = Object.freeze({
    ...makeValidRecord(),
    cases: Object.freeze(EXPECTED_SIX_CASE_IDS.map((caseId) => Object.freeze({ caseId, passed: true }))),
  });
  const frozenExpected = Object.freeze([...EXPECTED_SIX_CASE_IDS]);
  assert.equal(isVerifiedRun(frozenRec, frozenExpected), true);
});

test('rejects missing, partial, extra, or duplicate cases', () => {
  // Missing / partial runs
  assert.equal(
    isVerifiedRun(makeValidRecord({ cases: [] }), EXPECTED_SIX_CASE_IDS),
    false,
  );
  assert.equal(
    isVerifiedRun(
      makeValidRecord({
        cases: EXPECTED_SIX_CASE_IDS.slice(0, 5).map((caseId) => ({ caseId, passed: true })),
      }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );
  assert.equal(
    isVerifiedRun(
      makeValidRecord({ cases: [{ caseId: 'Case-01', passed: true }] }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );

  // Extra unexpected case
  assert.equal(
    isVerifiedRun(
      makeValidRecord({
        cases: [
          ...EXPECTED_SIX_CASE_IDS.map((caseId) => ({ caseId, passed: true })),
          { caseId: 'Case-06', passed: true },
        ],
      }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );

  // Same count but swapped with unexpected ID
  assert.equal(
    isVerifiedRun(
      makeValidRecord({
        cases: [
          ...EXPECTED_SIX_CASE_IDS.slice(0, 5).map((caseId) => ({ caseId, passed: true })),
          { caseId: 'Case-99', passed: true },
        ],
      }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );

  // Duplicate case replacing a missing one (same length)
  assert.equal(
    isVerifiedRun(
      makeValidRecord({
        cases: [
          ...EXPECTED_SIX_CASE_IDS.slice(0, 5).map((caseId) => ({ caseId, passed: true })),
          { caseId: 'Case-01', passed: true },
        ],
      }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );

  // Duplicate case in addition to all expected cases
  assert.equal(
    isVerifiedRun(
      makeValidRecord({
        cases: [
          ...EXPECTED_SIX_CASE_IDS.map((caseId) => ({ caseId, passed: true })),
          { caseId: 'Case-01', passed: true },
        ],
      }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );
});

test('rejects failed runs or non-strict boolean passed flags', () => {
  // allPassed not strictly true
  for (const badAllPassed of [false, 1, 'true', null, undefined, {}]) {
    assert.equal(
      isVerifiedRun(makeValidRecord({ allPassed: badAllPassed }), EXPECTED_SIX_CASE_IDS),
      false,
      `Expected allPassed=${String(badAllPassed)} to fail`,
    );
  }

  // Individual case passed not strictly true
  for (const badCasePassed of [false, 1, 'true', null, undefined]) {
    const cases = EXPECTED_SIX_CASE_IDS.map((caseId) => ({ caseId, passed: true }));
    cases[2] = { caseId: 'Case-03', passed: badCasePassed };
    assert.equal(
      isVerifiedRun(makeValidRecord({ allPassed: true, cases }), EXPECTED_SIX_CASE_IDS),
      false,
      `Expected case.passed=${String(badCasePassed)} to fail`,
    );
  }
});

test('rejects missing or invalid metadata fields', () => {
  // vendorName errors
  for (const badVendor of ['', '   ', null, undefined, 42, {}]) {
    assert.equal(
      isVerifiedRun(makeValidRecord({ vendorName: badVendor }), EXPECTED_SIX_CASE_IDS),
      false,
    );
  }

  // providerId errors
  for (const badProvider of ['', '   ', null, undefined, 42, []]) {
    assert.equal(
      isVerifiedRun(makeValidRecord({ providerId: badProvider }), EXPECTED_SIX_CASE_IDS),
      false,
    );
  }

  // Both reportedModelVersion and configuredModel missing or blank
  assert.equal(
    isVerifiedRun(
      makeValidRecord({ reportedModelVersion: '', configuredModel: '' }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );
  assert.equal(
    isVerifiedRun(
      makeValidRecord({ reportedModelVersion: '   ', configuredModel: '\t\n' }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );
  assert.equal(
    isVerifiedRun(
      makeValidRecord({ reportedModelVersion: undefined, configuredModel: null }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );
  assert.equal(
    isVerifiedRun(
      makeValidRecord({ reportedModelVersion: 123, configuredModel: true }),
      EXPECTED_SIX_CASE_IDS,
    ),
    false,
  );

  // gitCommit format errors (must be 7-40 hex chars)
  const badCommits = [
    '',
    'unknown',
    '8b3455', // 6 hex chars (too short)
    '0123456789abcdef0123456789abcdef012345678', // 41 hex chars (too long)
    '8b3455g', // non-hex character
    ' 8b3455d', // leading whitespace
    '8b3455d ', // trailing whitespace
    '8b3455d\n',
    1234567,
    null,
    undefined,
  ];
  for (const badCommit of badCommits) {
    assert.equal(
      isVerifiedRun(makeValidRecord({ gitCommit: badCommit }), EXPECTED_SIX_CASE_IDS),
      false,
      `Expected gitCommit=${JSON.stringify(badCommit)} to fail`,
    );
  }

  // Malformed cases container or case entries
  assert.equal(isVerifiedRun(makeValidRecord({ cases: null }), EXPECTED_SIX_CASE_IDS), false);
  assert.equal(isVerifiedRun(makeValidRecord({ cases: {} }), EXPECTED_SIX_CASE_IDS), false);

  const casesWithNull = EXPECTED_SIX_CASE_IDS.map((caseId) => ({ caseId, passed: true }));
  casesWithNull[0] = null;
  assert.equal(isVerifiedRun(makeValidRecord({ cases: casesWithNull }), EXPECTED_SIX_CASE_IDS), false);

  const casesWithArrayEntry = EXPECTED_SIX_CASE_IDS.map((caseId) => ({ caseId, passed: true }));
  casesWithArrayEntry[0] = ['Case-01', true];
  assert.equal(isVerifiedRun(makeValidRecord({ cases: casesWithArrayEntry }), EXPECTED_SIX_CASE_IDS), false);

  const casesWithMissingId = EXPECTED_SIX_CASE_IDS.map((caseId) => ({ caseId, passed: true }));
  casesWithMissingId[0] = { passed: true };
  assert.equal(isVerifiedRun(makeValidRecord({ cases: casesWithMissingId }), EXPECTED_SIX_CASE_IDS), false);

  const casesWithWrongKey = EXPECTED_SIX_CASE_IDS.map((caseId) => ({ caseId, passed: true }));
  casesWithWrongKey[0] = { id: 'Case-01', passed: true };
  assert.equal(isVerifiedRun(makeValidRecord({ cases: casesWithWrongKey }), EXPECTED_SIX_CASE_IDS), false);

  const sparseCases = new Array(EXPECTED_SIX_CASE_IDS.length);
  assert.equal(isVerifiedRun(makeValidRecord({ cases: sparseCases }), EXPECTED_SIX_CASE_IDS), false);
});

test('returns false safely on invalid rec or expectedIds inputs', () => {
  const validRec = makeValidRecord();

  // Invalid rec values
  for (const badRec of [null, undefined, false, true, 0, 123, 'record', [], () => {}]) {
    assert.equal(isVerifiedRun(badRec, EXPECTED_SIX_CASE_IDS), false);
  }

  // Invalid expectedIds values
  const sparseIds = new Array(2);
  const badExpectedIdsList = [
    undefined,
    null,
    false,
    123,
    'Case-01',
    {},
    [],
    [''],
    ['   '],
    [null],
    [123],
    ['Case-01', ''],
    ['Case-01', 'Case-01'],
    sparseIds,
  ];
  for (const badIds of badExpectedIdsList) {
    assert.equal(isVerifiedRun(validRec, badIds), false);
  }
});
