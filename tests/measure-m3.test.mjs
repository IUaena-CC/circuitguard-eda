import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildHardwareSemanticGraph,
  getNetTraceWidthStats,
  getPadDistance,
} from '../src/parser/index.ts';
import {
  DEFAULT_TRUTH_PATH,
  UNKNOWN_RULE_CODE,
  computeMetrics,
  evaluateTruthAgainstAudits,
  loadTruthManifest,
  matchFindingToExpectation,
  measureM3,
  parseCliArgs,
  validateTruthManifest,
} from '../scripts/measure-m3.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const MEASURE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'measure-m3.mjs');

function makeSyntheticAudit(findings = [], projectName = 'Synthetic') {
  return {
    projectName,
    auditDurationMs: 0.5,
    findings,
  };
}

function makeAllPassingAudits(truth) {
  const audits = {};
  for (const c of truth.cases) {
    const findings = [];
    let seq = 1;
    for (const d of c.expectedDefects) {
      findings.push({
        id: `SYN-${String(seq++).padStart(3, '0')}`,
        code: d.match.code,
        severity: d.match.severity,
        category: d.category,
        components: [...d.match.requiredComponents],
        nets: [...d.match.requiredNets],
        title: d.id,
      });
    }
    for (const u of c.expectedUnknown) {
      findings.push({
        id: `SYN-${String(seq++).padStart(3, '0')}`,
        code: u.match.code,
        severity: u.match.severity,
        category: u.category,
        components: [...u.match.requiredComponents],
        nets: [...u.match.requiredNets],
        title: u.id,
      });
    }
    audits[c.caseId] = makeSyntheticAudit(findings, c.projectName);
  }
  return audits;
}

test('m3-truth.json passes independent schema, deduplication, and sample-adequacy validation', () => {
  const truth = loadTruthManifest(DEFAULT_TRUTH_PATH);
  const stats = validateTruthManifest(truth, { repoRoot: REPO_ROOT });

  assert.equal(stats.totalCases, 8);
  assert.equal(stats.rawDefectCount, 12);
  assert.equal(stats.dedupedDefectCount, 10);
  assert.equal(stats.duplicateDefectsExcluded, 2);
  assert.equal(stats.strictUniqueScenarioCount, 9);
  assert.equal(stats.schematicDedupedCount, 7);
  assert.equal(stats.pcbDedupedCount, 3);
  assert.equal(stats.cleanCaseCount, 1);
  assert.equal(stats.unknownGuardrailCaseCount, 1);
  assert.equal(stats.unknownSpecimenCount, 1);
  assert.deepEqual(stats.coveredFaultRuleCodes, [
    'CAP_DERATING_VIOLATION',
    'I2C_MISSING_PULLUP',
    'IO_LEVEL_EXCEED_MAX',
    'MOS_BODY_DIODE_REVERSE',
    'PCB_DECOUPLING_TOO_FAR',
    'PCB_TRACE_CURRENT_UNDERSIZE',
    'PWR_FB_OVER_VOLTAGE',
    'TYPEC_MISSING_CC_PD',
  ]);
  assert.equal(truth.independenceDeclaration.derivedFromAuditorOutput, false);
  assert.deepEqual(truth.severityPolicy.highRiskSeverities, ['critical']);
});

test('m3-truth.json physical assertions match raw parsed HSG and config files (without calling auditor)', () => {
  const truth = loadTruthManifest(DEFAULT_TRUTH_PATH);
  const byId = Object.fromEntries(truth.cases.map((c) => [c.caseId, c]));

  // Case-01: C1 6.3V on VIN_12V, R1=33k, R2=4.7k, U2=SY8089, U3=STM32G030
  const h01 = buildHardwareSemanticGraph(path.join(REPO_ROOT, byId['Case-01'].folder));
  assert.equal(h01.componentsByDesignator.C1.lcscPart, 'C15008');
  assert.equal(h01.componentsByDesignator.C1.attributes['Voltage Rating'], '6.3V');
  assert.equal(h01.componentsByDesignator.R1.value, '33kΩ');
  assert.equal(h01.componentsByDesignator.R2.value, '4.7kΩ');
  assert.equal(h01.componentsByDesignator.U2.mpn, 'SY8089AAAC');
  assert.equal(h01.componentsByDesignator.U3.mpn, 'STM32G030K6T6');

  // Case-01B: C1 swapped to 50V (C29823)
  const h01b = buildHardwareSemanticGraph(path.join(REPO_ROOT, byId['Case-01B'].folder));
  assert.equal(h01b.componentsByDesignator.C1.lcscPart, 'C29823');
  assert.equal(h01b.componentsByDesignator.C1.attributes['Voltage Rating'], '50V');

  // Case-01C: C1 swapped to 10uF / 10V / 0805 (C17024)
  const h01c = buildHardwareSemanticGraph(path.join(REPO_ROOT, byId['Case-01C'].folder));
  assert.equal(h01c.componentsByDesignator.C1.lcscPart, 'C17024');
  assert.equal(h01c.componentsByDesignator.C1.attributes['Voltage Rating'], '10V');
  assert.equal(h01c.componentsByDesignator.C1.attributes['Supplier Footprint'], '0805');

  // Case-02: J1 A5/B5 NC, no pullup on I2C_SDA/I2C_SCL, VBUS=6mil, config=1.5A
  const h02 = buildHardwareSemanticGraph(path.join(REPO_ROOT, byId['Case-02'].folder));
  const j1Pins = h02.componentsByDesignator.J1.schematic.pins;
  assert.equal(j1Pins.find((p) => p.pinNumber === 'A5').noConnect, true);
  assert.equal(j1Pins.find((p) => p.pinNumber === 'B5').noConnect, true);
  assert.equal(h02.components.filter((c) => /^R\d+/i.test(c.designator)).length, 0);
  const vbus02 = getNetTraceWidthStats(h02, 'VBUS');
  assert.equal(vbus02.minWidthMil, 6);
  assert.equal(vbus02.hasCopperPour, false);
  const cfg02 = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, byId['Case-02'].folder, 'circuitguard.config.json'), 'utf8'),
  );
  assert.equal(cfg02.netCurrentsA.VBUS, 1.5);

  // Case-03: U2.P0 -> SENSOR_5V_OUT -> U3.PA0, Q1 reversed (S=VIN_RAW_5V, D=VCC_5V, G=GND), C3 > 28mm
  const h03 = buildHardwareSemanticGraph(path.join(REPO_ROOT, byId['Case-03'].folder));
  assert.equal(
    h03.componentsByDesignator.U2.schematic.pins.find((p) => p.pinNumber === '4').net,
    'SENSOR_5V_OUT',
  );
  assert.equal(
    h03.componentsByDesignator.U3.schematic.pins.find((p) => p.pinNumber === '7').net,
    'SENSOR_5V_OUT',
  );
  const q1Pins = h03.componentsByDesignator.Q1.schematic.pins;
  assert.equal(q1Pins.find((p) => p.pinName === 'G').net, 'GND');
  assert.equal(q1Pins.find((p) => p.pinName === 'S').net, 'VIN_RAW_5V');
  assert.equal(q1Pins.find((p) => p.pinName === 'D').net, 'VCC_5V');
  const dist03 = getPadDistance(
    h03,
    { designator: 'U3', padNumber: '4' },
    { designator: 'C3', padNumber: '1' },
  );
  assert.ok(dist03 && dist03.distanceMm > 28 && dist03.distanceMm < 29);

  // Case-04: 25 components, 19 nets, 79 pins
  const h04 = buildHardwareSemanticGraph(path.join(REPO_ROOT, byId['Case-04'].folder));
  assert.equal(h04.summary.componentCount, 25);
  assert.equal(h04.summary.netCount, 19);
  assert.equal(h04.summary.schematicPinCount, 79);

  // Case-05A: VBUS=10mil, config minPowerTrackWidthMil=45
  const h05a = buildHardwareSemanticGraph(path.join(REPO_ROOT, byId['Case-05A'].folder));
  assert.equal(getNetTraceWidthStats(h05a, 'VBUS').minWidthMil, 10);
  const cfg05a = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, byId['Case-05A'].folder, 'circuitguard.config.json'), 'utf8'),
  );
  assert.equal(cfg05a.minPowerTrackWidthMil, 45);

  // Case-05B: U1 CUSTOM_ASIC_X1 with empty LCSC ID
  const h05b = buildHardwareSemanticGraph(path.join(REPO_ROOT, byId['Case-05B'].folder));
  assert.equal(h05b.componentsByDesignator.U1.mpn, 'CUSTOM_ASIC_X1');
  assert.equal(h05b.componentsByDesignator.U1.lcscPart, '');
});

test('validateTruthManifest blocks sample deletion, non-critical high-risk rules, broken dedup refs, and UNKNOWN mixing', () => {
  const baseTruth = loadTruthManifest(DEFAULT_TRUTH_PATH);

  // Anti-deletion: dropping a defect drops deduplicated count below 10
  {
    const t = structuredClone(baseTruth);
    t.cases.find((c) => c.caseId === 'Case-05A').expectedDefects = [];
    t.deduplicationPolicy.rawPresetDefectCount = 11;
    t.deduplicationPolicy.deduplicatedPresetDefectCount = 9;
    t.deduplicationPolicy.strictUniqueScenarioCount = 8;
    assert.throws(
      () => validateTruthManifest(t, { repoRoot: REPO_ROOT }),
      /below minimum required \(10\)/,
    );
  }

  // Non-critical severity rejected in high-risk defects
  {
    const t = structuredClone(baseTruth);
    t.cases[0].expectedDefects[0].expectedSeverity = 'warning';
    assert.throws(
      () => validateTruthManifest(t, { repoRoot: REPO_ROOT }),
      /High-risk expectedSeverity must be 'critical'/,
    );
  }

  // PART_SPEC_UNKNOWN rejected inside expectedDefects
  {
    const t = structuredClone(baseTruth);
    t.cases[0].expectedDefects[0].expectedCode = UNKNOWN_RULE_CODE;
    t.cases[0].expectedDefects[0].match.code = UNKNOWN_RULE_CODE;
    assert.throws(
      () => validateTruthManifest(t, { repoRoot: REPO_ROOT }),
      /must live in expectedUnknown, not expectedDefects/,
    );
  }

  // Broken duplicateOf target
  {
    const t = structuredClone(baseTruth);
    t.cases.find((c) => c.caseId === 'Case-01B').expectedDefects[0].duplicateOf = 'DEF-MISSING';
    assert.throws(
      () => validateTruthManifest(t, { repoRoot: REPO_ROOT }),
      /duplicateOf target 'DEF-MISSING' does not exist/,
    );
  }

  // Chained duplicateOf target
  {
    const t = structuredClone(baseTruth);
    t.cases.find((c) => c.caseId === 'Case-01B').expectedDefects[0].duplicateOf = 'DEF-01C-FB-OV';
    assert.throws(
      () => validateTruthManifest(t, { repoRoot: REPO_ROOT }),
      /cannot itself be a duplicate/,
    );
  }

  // Clean reference case must stay defect-free
  {
    const t = structuredClone(baseTruth);
    t.cases.find((c) => c.caseId === 'Case-04').expectedDefects.push(
      structuredClone(t.cases[0].expectedDefects[0]),
    );
    assert.throws(
      () => validateTruthManifest(t, { repoRoot: REPO_ROOT }),
      /Clean reference case must have 0 expectedDefects/,
    );
  }

  // Missing physicalCause or independence declaration
  {
    const t = structuredClone(baseTruth);
    t.independenceDeclaration.derivedFromAuditorOutput = true;
    assert.throws(
      () => validateTruthManifest(t, { repoRoot: REPO_ROOT }),
      /derivedFromAuditorOutput must be explicitly false/,
    );
  }

  // Removing all PCB defects fails domain coverage guard
  {
    const t = structuredClone(baseTruth);
    for (const c of t.cases) {
      c.expectedDefects = c.expectedDefects.filter((d) => d.domain !== 'pcb');
    }
    assert.throws(
      () => validateTruthManifest(t, { repoRoot: REPO_ROOT }),
      /Must include at least 1 PCB preset defect/,
    );
  }
});

test('evaluateTruthAgainstAudits handles FN, FP, severity downgrade, wrong targets, duplicates, Case-04 warnings, and UNKNOWN isolation', () => {
  const truth = loadTruthManifest(DEFAULT_TRUTH_PATH);

  // Zero denominator returns null metrics cleanly (no NaN)
  assert.deepEqual(computeMetrics(0, 0, 0), {
    tp: 0,
    fn: 0,
    fp: 0,
    precision: null,
    recall: null,
    f1: null,
  });

  // 1. FN on Case-01C C1 (distinct part variant) updates both deduplicated (10) and strict scenarios (9)
  {
    const audits = makeAllPassingAudits(truth);
    audits['Case-01C'].findings = audits['Case-01C'].findings.filter(
      (f) => f.code !== 'CAP_DERATING_VIOLATION',
    );
    const report = evaluateTruthAgainstAudits(truth, audits, { repoRoot: REPO_ROOT });
    assert.equal(report.metrics.highRiskDeduplicated.tp, 9);
    assert.equal(report.metrics.highRiskDeduplicated.fn, 1);
    assert.equal(report.metrics.highRiskDeduplicated.fp, 0);
    assert.equal(report.metrics.highRiskDeduplicated.recall, 0.9);
    assert.equal(report.metrics.highRiskDeduplicated.precision, 1);
    assert.equal(report.metrics.highRiskStrictScenarios.tp, 8);
    assert.equal(report.metrics.highRiskStrictScenarios.fn, 1);
  }

  // 2. Severity downgrade (critical -> warning) must count as FN, NOT high-risk TP
  {
    const audits = makeAllPassingAudits(truth);
    const target = audits['Case-02'].findings.find((f) => f.code === 'I2C_MISSING_PULLUP');
    target.severity = 'warning';
    const report = evaluateTruthAgainstAudits(truth, audits, { repoRoot: REPO_ROOT });
    assert.equal(report.metrics.highRiskDeduplicated.tp, 9);
    assert.equal(report.metrics.highRiskDeduplicated.fn, 1);
    assert.equal(report.metrics.highRiskDeduplicated.fp, 0);
    assert.equal(report.metrics.nonCriticalFindings.count, 1);
  }

  // 3. Wrong net on right rule code yields 1 FN + 1 FP (never falsely matches)
  {
    const audits = makeAllPassingAudits(truth);
    const target = audits['Case-05A'].findings.find((f) => f.code === 'PCB_TRACE_CURRENT_UNDERSIZE');
    target.nets = ['LED_A'];
    const report = evaluateTruthAgainstAudits(truth, audits, { repoRoot: REPO_ROOT });
    assert.equal(report.metrics.byDomain.pcb.tp, 2);
    assert.equal(report.metrics.byDomain.pcb.fn, 1);
    assert.equal(report.metrics.byDomain.pcb.fp, 1);
    assert.equal(report.metrics.highRiskDeduplicated.precision, 0.9);
    assert.equal(report.metrics.highRiskDeduplicated.recall, 0.9);
  }

  // 4. Duplicate extra finding on Case-01B (bogus critical) STILL counts as FP in deduplicated metrics
  {
    const audits = makeAllPassingAudits(truth);
    audits['Case-01B'].findings.push({
      id: 'FP-01B',
      code: 'LED_CIRCUIT_INVALID',
      severity: 'critical',
      category: 'derating_polarity',
      components: ['LED1'],
      nets: ['VCC_5V', 'GND'],
      title: 'Bogus LED error on Case-01B',
    });
    // Also duplicate an already matched finding on Case-01 -> must produce 1 extra FP
    audits['Case-01'].findings.push({
      ...audits['Case-01'].findings[0],
      id: 'DUP-01',
    });
    const report = evaluateTruthAgainstAudits(truth, audits, { repoRoot: REPO_ROOT });
    assert.equal(report.metrics.highRiskDeduplicated.tp, 10);
    assert.equal(report.metrics.highRiskDeduplicated.fp, 2);
    assert.equal(report.metrics.highRiskDeduplicated.duplicateTracking.excludedMatched, 2);
  }

  // 5. Duplicate-only miss on Case-01B stays visible in raw & duplicateTracking without hiding
  {
    const audits = makeAllPassingAudits(truth);
    audits['Case-01B'].findings = [];
    const report = evaluateTruthAgainstAudits(truth, audits, { repoRoot: REPO_ROOT });
    assert.equal(report.metrics.highRiskDeduplicated.tp, 10);
    assert.equal(report.metrics.highRiskDeduplicated.fn, 0);
    assert.equal(report.metrics.highRiskDeduplicated.duplicateTracking.excludedMatched, 1);
    assert.equal(report.metrics.highRiskDeduplicated.duplicateTracking.excludedMissed, 1);
    assert.equal(report.metrics.highRiskRawAllRuns.tp, 11);
    assert.equal(report.metrics.highRiskRawAllRuns.fn, 1);
  }

  // 6. Case-04 clean warning & critical false alarms
  {
    const audits = makeAllPassingAudits(truth);
    audits['Case-04'].findings.push(
      {
        id: 'FA-WARN',
        code: 'CAP_DERATING_VIOLATION',
        severity: 'warning',
        category: 'derating_polarity',
        components: ['C6'],
        nets: ['RAMP'],
        title: 'False warning on C6',
      },
      {
        id: 'FA-CRIT',
        code: 'LED_CIRCUIT_INVALID',
        severity: 'critical',
        category: 'derating_polarity',
        components: ['LED1'],
        nets: ['LED1_A', 'LED1_K'],
        title: 'False critical on LED1',
      },
    );
    const report = evaluateTruthAgainstAudits(truth, audits, { repoRoot: REPO_ROOT });
    assert.equal(report.metrics.case04CleanFalseAlarms.critical, 1);
    assert.equal(report.metrics.case04CleanFalseAlarms.warning, 1);
    assert.equal(report.metrics.case04CleanFalseAlarms.info, 0);
    assert.equal(report.metrics.case04CleanFalseAlarms.total, 2);
    // Only the critical false alarm contributes to high-risk FP
    assert.equal(report.metrics.highRiskDeduplicated.fp, 1);
  }

  // 7. Case-05B missing UNKNOWN + hallucinated critical on U1
  {
    const audits = makeAllPassingAudits(truth);
    audits['Case-05B'].findings = [
      {
        id: 'HALLUC-05B',
        code: 'PWR_VIN_EXCEED_MAX',
        severity: 'critical',
        category: 'power_tree',
        components: ['U1'],
        nets: ['VCC_3V3'],
        title: 'Hallucinated critical on unknown ASIC',
      },
    ];
    const report = evaluateTruthAgainstAudits(truth, audits, { repoRoot: REPO_ROOT });
    assert.equal(report.metrics.unknown.tp, 0);
    assert.equal(report.metrics.unknown.fn, 1);
    assert.equal(report.metrics.unknown.unexpectedCriticalOnUnknownCases.length, 1);
    assert.equal(report.metrics.highRiskDeduplicated.fp, 1);
  }

  // Matcher rejects wrong component even on identical code/severity/net
  assert.equal(
    matchFindingToExpectation(
      { code: 'CAP_DERATING_VIOLATION', severity: 'critical', components: ['C2'], nets: ['VIN_12V'] },
      truth.cases[0].expectedDefects[1],
    ),
    false,
  );
});

test('measureM3() evaluates all 8 real example projects and reports honest sample/coverage limits', () => {
  const report = measureM3({ truthPath: DEFAULT_TRUTH_PATH, repoRoot: REPO_ROOT });

  assert.equal(report.sampleSummary.totalCases, 8);
  assert.equal(report.sampleSummary.rawPresetDefects, 12);
  assert.equal(report.sampleSummary.deduplicatedPresetDefects, 10);
  assert.equal(report.sampleSummary.duplicateDefectsExcluded, 2);
  assert.equal(report.sampleSummary.strictUniqueScenarios, 9);
  assert.equal(report.sampleSummary.schematicDefects, 7);
  assert.equal(report.sampleSummary.pcbDefects, 3);
  assert.equal(report.sampleSummary.unknownSpecimens, 1);
  assert.equal(report.sampleSummary.coveredFaultRuleCodes, 8);
  assert.equal(report.sampleSummary.definedFaultAndCraftRuleCodes, 17);
  assert.equal(report.sampleSummary.coveredRuleCodesIncludingUnknown, 9);
  assert.equal(report.sampleSummary.definedAuditRuleCodes, 18);
  assert.equal(report.adequacyChecks.passed, true);

  assert.equal(report.metrics.highRiskDeduplicated.tp, 10);
  assert.equal(report.metrics.highRiskDeduplicated.fn, 0);
  assert.equal(report.metrics.highRiskDeduplicated.fp, 0);
  assert.equal(report.metrics.highRiskDeduplicated.precision, 1);
  assert.equal(report.metrics.highRiskDeduplicated.recall, 1);
  assert.equal(report.metrics.highRiskDeduplicated.duplicateTracking.excludedMatched, 2);
  assert.equal(report.metrics.highRiskDeduplicated.duplicateTracking.excludedMissed, 0);
  assert.equal(report.metrics.highRiskRawAllRuns.tp, 12);
  assert.equal(report.metrics.highRiskStrictScenarios.tp, 9);
  assert.equal(report.metrics.byDomain.schematic.tp, 7);
  assert.equal(report.metrics.byDomain.pcb.tp, 3);

  assert.equal(report.metrics.case04CleanFalseAlarms.caseId, 'Case-04');
  assert.equal(report.metrics.case04CleanFalseAlarms.total, 0);

  assert.equal(report.metrics.unknown.ruleCode, UNKNOWN_RULE_CODE);
  assert.equal(report.metrics.unknown.expectedCount, 1);
  assert.equal(report.metrics.unknown.tp, 1);
  assert.equal(report.metrics.unknown.fn, 0);
  assert.equal(report.metrics.unknown.fp, 0);
  assert.equal(report.metrics.unknown.unexpectedCriticalOnUnknownCases.length, 0);

  // Limitations must transparently disclose finite sample size, overlap, and uncovered rules
  const limText = report.limitations.join('\n');
  assert.match(limText, /8 套工程例/);
  assert.match(limText, /Case-01B.*Case-01C/);
  assert.match(limText, /9 个严格独立场景/);
  assert.match(limText, /8 条/);
  assert.match(limText, /PWR_CHARGER_PROG_INVALID/);
});

test('scripts/measure-m3.mjs CLI outputs JSON to stdout and --out without modifying repo', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-m3-cli-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const outFile = path.join(tmpDir, 'm3-report.json');
  const res = spawnSync(process.execPath, [MEASURE_SCRIPT, '--out', outFile, '--strict'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr);

  const stdoutReport = JSON.parse(res.stdout);
  const fileReport = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.deepEqual(fileReport, stdoutReport);
  assert.equal(stdoutReport.adequacyChecks.passed, true);
  assert.equal(stdoutReport.metrics.highRiskDeduplicated.tp, 10);

  assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown or incomplete CLI argument/);
  assert.throws(() => parseCliArgs(['--truth']), /Unknown or incomplete CLI argument/);
});
