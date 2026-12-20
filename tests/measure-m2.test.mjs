import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runM2Benchmark } from '../scripts/measure-m2.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const scriptPath = path.join(repoRoot, 'scripts', 'measure-m2.mjs');
const truthPath = path.join(repoRoot, 'benchmarks', 'quantitative', 'm2-truth.json');

test('m2-truth.json satisfies provenance, diversity, and schema requirements', () => {
  const truth = JSON.parse(fs.readFileSync(truthPath, 'utf8'));
  assert.equal(truth.schemaVersion, 1);
  assert.equal(truth.provenancePolicy.curatedDbUsedAsTruth, false);

  const manufacturers = new Set(truth.items.map((item) => item.manufacturer));
  const mpns = new Set(truth.items.map((item) => item.mpn));
  assert.ok(manufacturers.size >= 10, `Expected >=10 manufacturers, got ${manufacturers.size}`);
  assert.ok(mpns.size >= 10, `Expected >=10 distinct MPNs, got ${mpns.size}`);

  const allowedSourceLevels = new Set([
    'oem_datasheet_pdf',
    'oem_product_page',
    'oem_mirrored_datasheet',
    'distributor_hosted_oem_pdf',
    'distributor_hosted_pdf',
    'distributor_product_page',
    'standards_document_pdf',
    'repo_cited_unverified',
  ]);
  const allowedWebChecks = new Set([
    'search_web_summary_only',
    'not_checked',
    'official_pdf_verified',
    'official_product_page_verified',
    'distributor_product_page_verified',
    'standards_document_verified',
  ]);

  for (const item of truth.items) {
    assert.ok(item.id && item.mpn && item.field && item.unit && item.tolerance);
    assert.ok('expected' in item);
    assert.equal(typeof item.source?.parentConfirmed, 'boolean');
    assert.ok(allowedSourceLevels.has(item.source.sourceLevel), `Unexpected sourceLevel: ${item.source.sourceLevel}`);
    assert.ok(allowedWebChecks.has(item.source.webCheck), `Unexpected webCheck: ${item.source.webCheck}`);
    // Ensure every entry has a traceable URL and distributor pages are never mislabeled as OEM PDFs
    const traceableUrl = item.source.officialUrl ?? item.source.repoCitedUrl;
    assert.match(traceableUrl ?? '', /^https?:\/\//, `Missing traceable URL for ${item.id}`);
    if (item.source.webCheck === 'distributor_product_page_verified') {
      assert.equal(item.source.sourceLevel, 'distributor_product_page');
    }
    if (item.source.webCheck === 'standards_document_verified') {
      assert.equal(item.source.sourceLevel, 'standards_document_pdf');
    }
    if (!item.source.parentConfirmed) {
      assert.match(item.source.pageRef, /PENDING|confirm|pending/i);
    }
  }

  assert.ok(truth.unknownInjections.length >= 5, `Expected >=5 UNKNOWN injections, got ${truth.unknownInjections.length}`);
  assert.ok(truth.extractApiCases.length >= 2);
  let paraphrasedCount = 0;
  for (const c of truth.extractApiCases) {
    assert.ok(c.excerptSourceType);
    assert.ok(c.expectedLayoutStatus);
    if (c.expectExtracted) {
      assert.match(c.excerptSourceType, /^paraphrased_/, `Extract case ${c.id} must honestly declare paraphrased excerpt`);
      assert.match(c.officialUrl ?? '', /^https?:\/\//, `Missing traceable URL for extract case ${c.id}`);
      paraphrasedCount++;
    } else {
      assert.equal(c.excerptSourceType, 'synthetic_negative_control');
    }
  }
  assert.equal(paraphrasedCount, 4);
});

test('runM2Benchmark preserves original 46/8/5 denominator and reflects fixes honestly', async () => {
  const truth = JSON.parse(fs.readFileSync(truthPath, 'utf8'));
  const expectedConfirmed = truth.items.filter((i) => i.source?.parentConfirmed).length;
  const expectedPending = truth.items.length - expectedConfirmed;
  const expectedSourceLevels = {};
  for (const i of truth.items) {
    const lvl = i.source?.sourceLevel ?? 'unclassified';
    expectedSourceLevels[lvl] = (expectedSourceLevels[lvl] ?? 0) + 1;
  }

  const report = await runM2Benchmark(truthPath);
  const { knownParams, unknownInjection, extractApi, gateEvaluation } = report.summary;

  assert.equal(knownParams.overall.total, 46);
  assert.equal(knownParams.overall.total, report.knownParamResults.length);
  assert.equal(knownParams.overall.passed + knownParams.overall.failed, knownParams.overall.total);
  assert.equal(knownParams.overall.passed, 46);
  assert.equal(knownParams.overall.failed, 0);
  assert.equal(knownParams.overall.missing, 0);
  assert.equal(knownParams.nonAmbiguous.total + knownParams.ambiguous.total, knownParams.overall.total);
  assert.equal(
    knownParams.parentConfirmed.total + knownParams.pendingParentVerification.total,
    knownParams.overall.total,
  );
  assert.ok(knownParams.distinctManufacturerCount >= 10);
  assert.ok(knownParams.distinctMpnCount >= 10);
  // Assert confirmation counts derived directly from truth AND confirm all 46 items are now confirmed
  assert.equal(knownParams.parentConfirmed.total, expectedConfirmed);
  assert.equal(knownParams.pendingParentVerification.total, expectedPending);
  assert.equal(knownParams.parentConfirmed.total, 46);
  assert.equal(knownParams.pendingParentVerification.total, 0);
  assert.deepEqual(knownParams.sourceLevelBreakdown, expectedSourceLevels);
  assert.ok((knownParams.sourceLevelBreakdown.repo_cited_unverified ?? 0) === 0);
  assert.ok(knownParams.sourceLevelBreakdown.oem_datasheet_pdf > 0);
  assert.ok(knownParams.sourceLevelBreakdown.oem_mirrored_datasheet > 0);
  assert.ok(knownParams.sourceLevelBreakdown.distributor_product_page > 0);
  assert.ok(knownParams.sourceLevelBreakdown.standards_document_pdf > 0);
  assert.equal(knownParams.webCheckBreakdown.distributor_product_page_verified, 6);
  assert.equal(knownParams.webCheckBreakdown.standards_document_verified, 1);

  // Verify semantic separation of operating vs abs max & null ratedVoltageV on active ICs
  const byId = new Map(report.knownParamResults.map((r) => [r.id, r]));
  assert.equal(byId.get('sy8089-query-rated-voltage')?.checks.query_lcsc_specs.actual, 5.5);
  assert.equal(byId.get('ams1117-3v3-query-rated-voltage')?.checks.query_lcsc_specs.actual, 15);
  assert.equal(byId.get('tp4056-query-rated-voltage')?.checks.query_lcsc_specs.actual, 8);
  assert.equal(byId.get('jst-b2b-ph-vrated')?.checks.query_lcsc_specs.actual, 100);
  assert.equal(byId.get('aos-ao3401a-mpn-resolved')?.checks.query_lcsc_specs.actual, 'AO3401A');
  assert.equal(byId.get('kento-kt0603r-not-wrong-vrated')?.checks.query_lcsc_specs.actual, null);
  assert.ok((byId.get('stm32g030-has-5v-tolerant-io')?.checks.enrichHsgSpecs.actual ?? []).length > 0);

  assert.equal(unknownInjection.all.total, 8);
  assert.equal(unknownInjection.all.passed, 8);
  assert.equal(unknownInjection.all.queryToolDisagreed, 0);
  assert.equal(unknownInjection.standard.hallucinatedKnown, 0);
  assert.equal(unknownInjection.adversarial.hallucinatedKnown, 0);
  const ch3400Trap = report.unknownInjectionResults.find((u) => u.id === 'unk-08-adversarial-ch3400-prefix-trap');
  assert.equal(ch3400Trap?.passed, true);
  assert.equal(ch3400Trap?.enrichActual?.matchedPartFamily, null);

  assert.equal(extractApi.total, 5);
  assert.equal(extractApi.passed, 5);
  assert.equal(extractApi.failed, 0);

  assert.equal(gateEvaluation.meetsM2PassRate95, true);
  assert.equal(gateEvaluation.meetsUnknownZeroHallucination, true);
  assert.equal(gateEvaluation.allEvidenceParentConfirmed, true);
  assert.equal(gateEvaluation.overallReadyForAcceptanceClaim, true);
});

test('measure-m2 CLI handles --out and --strict-exit on custom truth fixtures', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-m2-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const outFile = path.join(tmpDir, 'm2-out.json');
  const stdout = execFileSync(process.execPath, [scriptPath, '--out', outFile], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
  });
  const parsedStdout = JSON.parse(stdout);
  const parsedFile = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.equal(parsedStdout.benchmarkId, 'M2-independent-param-truth');
  assert.deepEqual(parsedStdout.summary, parsedFile.summary);

  // Fixture 1: 1 pass, 1 fail, 1 missing -> passRate=0.3333, strict-exit returns 1
  const failTruth = path.join(tmpDir, 'fail-truth.json');
  fs.writeFileSync(
    failTruth,
    JSON.stringify({
      schemaVersion: 1,
      benchmarkId: 'fixture-fail',
      items: [
        {
          id: 'p1',
          exampleDir: 'examples/04_clean_reference_board',
          designator: 'U2',
          manufacturer: 'TI',
          mpn: 'TLC555CDR',
          lcscPart: 'C6986',
          apiSurface: 'enrichHsgSpecs',
          field: 'datasheetSpec.vddMinV',
          parameterName: 'VDD min',
          comparator: 'number',
          expected: 2.0,
          unit: 'V',
          tolerance: { type: 'abs', value: 0.01 },
          source: { parentConfirmed: true, webCheck: 'official_pdf_verified', pageRef: 'p.1' },
        },
        {
          id: 'f1',
          exampleDir: 'examples/04_clean_reference_board',
          designator: 'U2',
          manufacturer: 'TI',
          mpn: 'TLC555CDR',
          lcscPart: 'C6986',
          apiSurface: 'enrichHsgSpecs',
          field: 'datasheetSpec.vddMaxV',
          parameterName: 'VDD max wrong expected',
          comparator: 'number',
          expected: 5.0,
          unit: 'V',
          tolerance: { type: 'abs', value: 0.01 },
          source: { parentConfirmed: true, webCheck: 'official_pdf_verified', pageRef: 'p.1' },
        },
        {
          id: 'm1',
          exampleDir: 'examples/04_clean_reference_board',
          designator: 'LED2',
          manufacturer: 'KENTO',
          mpn: 'KT-0603R',
          lcscPart: 'C2286',
          apiSurface: 'query_lcsc_specs',
          field: 'ratedVoltageV',
          parameterName: 'LED reverse rated voltage missing',
          comparator: 'number',
          expected: 5.0,
          unit: 'V',
          tolerance: { type: 'abs', value: 0.01 },
          source: { parentConfirmed: true, webCheck: 'official_pdf_verified', pageRef: 'p.4' },
        },
      ],
      unknownInjections: [],
      extractApiCases: [],
    }),
    'utf8',
  );

  const failRun = spawnSync(process.execPath, [scriptPath, '--truth', failTruth, '--strict-exit'], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(failRun.status, 1);
  const failReport = JSON.parse(failRun.stdout);
  assert.equal(failReport.summary.knownParams.overall.total, 3);
  assert.equal(failReport.summary.knownParams.overall.passed, 1);
  assert.equal(failReport.summary.knownParams.overall.failed, 2);
  assert.equal(failReport.summary.knownParams.overall.missing, 1);
  assert.equal(failReport.summary.knownParams.overall.passRate, 0.3333);

  // Fixture 2: all confirmed + 5 clean UNKNOWN injections -> strict-exit returns 0
  const passTruth = path.join(tmpDir, 'pass-truth.json');
  const cleanUnknowns = [1, 2, 3, 4, 5].map((i) => ({
    id: `u-${i}`,
    description: `Clean unknown ${i}`,
    adversarial: false,
    component: {
      uniqueId: `uid-${i}`,
      designator: `U9${i}`,
      lcscPart: null,
      mpn: `UNLISTED_PART_${i}`,
      value: null,
      packageName: 'SOIC-8',
      partClass: null,
      datasheetUrl: null,
      attributes: { 'Manufacturer Part': `UNLISTED_PART_${i}` },
      schematic: null,
      pcb: null,
    },
    expectedSpecStatus: 'UNKNOWN',
    expectedConfidence: 'low',
    expectedSupplyRange: 'UNKNOWN',
    expectedIoTolerance: 'UNKNOWN',
  }));
  fs.writeFileSync(
    passTruth,
    JSON.stringify({
      schemaVersion: 1,
      benchmarkId: 'fixture-pass',
      items: [
        {
          id: 'ok1',
          exampleDir: 'examples/04_clean_reference_board',
          designator: 'U2',
          manufacturer: 'TI',
          mpn: 'TLC555CDR',
          lcscPart: 'C6986',
          apiSurface: 'enrichHsgSpecs',
          field: 'datasheetSpec.vddMinV',
          parameterName: 'VDD min',
          comparator: 'number',
          expected: 2.0,
          unit: 'V',
          tolerance: { type: 'abs', value: 0.01 },
          source: { parentConfirmed: true, webCheck: 'official_pdf_verified', pageRef: 'p.1' },
        },
      ],
      unknownInjections: cleanUnknowns,
      extractApiCases: [],
    }),
    'utf8',
  );

  const passRun = spawnSync(process.execPath, [scriptPath, '--truth', passTruth, '--strict-exit'], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(passRun.status, 0);
  const passReport = JSON.parse(passRun.stdout);
  assert.equal(passReport.summary.gateEvaluation.overallReadyForAcceptanceClaim, true);
});
