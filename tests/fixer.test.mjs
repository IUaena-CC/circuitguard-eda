import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  auditProject,
  autoFixProject,
  computeProjectDigest,
  exportVisualAuditReport,
  getNetTraceWidthStats,
  getPadDistance,
  LcedaRunner,
} from '../src/index.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const examplesRoot = path.join(repoRoot, 'examples');

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

async function withTempBenchmarkCopy(caseFolder, fn) {
  const srcDir = path.join(examplesRoot, caseFolder);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-bench-${caseFolder}-`));
  copyDirRecursive(srcDir, tmpDir);
  try {
    return await fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const runner = new LcedaRunner({ timeoutMs: 240_000 });

test('M5 Visual Audit: generates highlighted canvas screenshots and Markdown/JSON report', async () => {
  await withTempBenchmarkCopy('01_ldo_dcdc_overvoltage', async (tmpDir) => {
    const audit = auditProject(tmpDir);
    const outDir = path.join(tmpDir, 'visual_out');
    const vis = exportVisualAuditReport(runner, tmpDir, audit, { outDir });

    assert.ok(fs.existsSync(vis.markdownPath));
    assert.ok(fs.existsSync(vis.jsonPath));
    assert.ok(vis.schematicMarkersHighlighted > 0);
    assert.ok(vis.pcbMarkersHighlighted > 0);

    assert.ok(vis.schematicPngPath && fs.existsSync(vis.schematicPngPath));
    assert.ok(vis.pcbPngPath && fs.existsSync(vis.pcbPngPath));
    const schBuf = fs.readFileSync(vis.schematicPngPath);
    const pcbBuf = fs.readFileSync(vis.pcbPngPath);
    assert.ok(schBuf.length > 1024);
    assert.ok(pcbBuf.length > 1024);
    assert.equal(schBuf.subarray(0, 4).toString('hex'), '89504e47');
    assert.equal(pcbBuf.subarray(0, 4).toString('hex'), '89504e47');

    const md = fs.readFileSync(vis.markdownPath, 'utf8');
    assert.ok(md.includes('画布高亮标注截图'));
    assert.ok(md.includes('PWR_FB_OVER_VOLTAGE'));
  });
});

test('Case-01B: tune feedback to 3.3V ±2% with no change to capacitors or copper', async () => {
  await withTempBenchmarkCopy('01b_feedback_only', async (tmpDir) => {
    const pre = auditProject(tmpDir);
    const c1Uid = pre.hsg.componentsByDesignator['C1']?.uniqueId;
    const r1Uid = pre.hsg.componentsByDesignator['R1']?.uniqueId;
    const r2Uid = pre.hsg.componentsByDesignator['R2']?.uniqueId;
    assert.ok(c1Uid && r1Uid && r2Uid);

    const res = await autoFixProject(tmpDir, { runner });
    assert.equal(res.status, 'FIXED_VERIFIED', res.rollbackReason);
    assert.ok(res.gates?.allPassed);
    assert.equal(res.gates.netlistAndSemantic.crossDomainDiffCount, 0);
    assert.deepEqual(res.gates.netlistAndSemantic.unexpectedChanges, []);
    assert.deepEqual(res.gates.netlistAndSemantic.unexpectedGeometry, []);
    assert.equal(res.gates.formatValidate.passed, true);
    assert.equal(res.gates.schErc.passed, true);
    assert.equal(res.gates.pcbDrc.passed, true);
    assert.equal(res.gates.ratlines.passed, true);
    assert.equal(res.gates.netlistAndSemantic.passed, true);
    assert.equal(res.postAudit.counts.critical, 0);

    const vdd = res.postAudit.rails['VDD_MCU']?.voltageV;
    assert.ok(vdd !== null && vdd >= 3.234 && vdd <= 3.366, `Expected VDD_MCU ~3.3V, got ${vdd}`);

    assert.deepEqual(res.gates.netlistAndSemantic.routeNets, []);
    assert.equal(res.pinNetDiffFromInitialCount, 0);
    const prior = pre.enrichedComponents.find(c => c.designator === 'C1');
    const restored = res.postAudit.enrichedComponents.find(c => c.designator === 'C1');
    assert.equal(prior.lcscPart, 'C29823');
    assert.equal(restored.lcscPart, prior.lcscPart);
    assert.equal(restored.capacitanceFarads, prior.capacitanceFarads);
    // Verify Unique IDs preserved across in-place replacement
    assert.equal(res.postAudit.hsg.componentsByDesignator['C1']?.uniqueId, c1Uid);
    assert.equal(res.postAudit.hsg.componentsByDesignator['R1']?.uniqueId, r1Uid);
    assert.equal(res.postAudit.hsg.componentsByDesignator['R2']?.uniqueId, r2Uid);
  });
});

test('Case-02 Auto-Fix: adds Type-C CC 5.1k & I2C 4.7k resistors, widens VBUS >= 20.6mil, passes 5 gates', async () => {
  await withTempBenchmarkCopy('02_typec_i2c_power_track', async (tmpDir) => {
    const res = await autoFixProject(tmpDir, { runner });
    assert.equal(res.status, 'FIXED_VERIFIED', res.rollbackReason);
    assert.ok(res.gates?.allPassed);
    assert.equal(res.gates.netlistAndSemantic.crossDomainDiffCount, 0);
    assert.deepEqual(res.gates.netlistAndSemantic.unexpectedChanges, []);
    assert.deepEqual(res.gates.netlistAndSemantic.unexpectedGeometry, []);
    assert.equal(res.postAudit.counts.critical, 0);
    assert.equal(
      res.postAudit.hsg.summary.componentCount,
      res.preAudit.hsg.summary.componentCount + 4,
    );
    assert.equal(res.postAudit.hsg.discrepancies.missingInPcb.length, 0);
    const vbusStats = getNetTraceWidthStats(res.postAudit.hsg, 'VBUS');
    assert.ok(vbusStats?.minWidthMil !== null && vbusStats.minWidthMil >= 20.6);
  });
});

test('Case-03 Auto-Fix: inserts 5V->3.3V divider, swaps Q1 S/D, moves C3 <= 4mm from U3.4, passes 5 gates', async () => {
  await withTempBenchmarkCopy('03_level_mismatch_decoupling', async (tmpDir) => {
    const res = await autoFixProject(tmpDir, { runner });
    assert.equal(res.status, 'FIXED_VERIFIED', res.rollbackReason);
    assert.ok(res.gates?.allPassed);
    assert.equal(res.gates.netlistAndSemantic.crossDomainDiffCount, 0);
    assert.deepEqual(res.gates.netlistAndSemantic.unexpectedChanges, []);
    assert.deepEqual(res.gates.netlistAndSemantic.unexpectedGeometry, []);
    assert.equal(res.postAudit.counts.critical, 0);

    assert.ok(!res.gates.netlistAndSemantic.routeNets.some(n => n.startsWith('I2C_')));
    assert.equal(res.postAudit.hsg.componentsByDesignator.Q1.pcb.pads.length, 3);
    const dist = getPadDistance(
      res.postAudit.hsg,
      { designator: 'U3', padNumber: '4' },
      { designator: 'C3', padNumber: '1' },
    );
    assert.ok(dist && dist.distanceMm <= 4.0, `Expected C3 distance <= 4.0mm, got ${dist?.distanceMm}`);
  });
});

test('Case-04 Guardrail: clean reference board BREATH-555 executes zero writes (NO_CHANGES_NEEDED)', async () => {
  await withTempBenchmarkCopy('04_clean_reference_board', async (tmpDir) => {
    const digestBefore = computeProjectDigest(tmpDir).rootSha256;
    const res = await autoFixProject(tmpDir, { runner });
    const digestAfter = computeProjectDigest(tmpDir).rootSha256;

    assert.equal(res.status, 'NO_CHANGES_NEEDED');
    assert.equal(res.byteIdenticalToInitial, true);
    assert.equal(res.pinNetDiffFromInitialCount, 0);
    assert.equal(res.digestBefore, digestBefore);
    assert.equal(res.digestAfter, digestAfter);
    assert.equal(digestBefore, digestAfter);
  });
});

test('Case-05A Rollback Guardrail: impossible 45mil power width rolls back byte-for-byte (ROLLBACK_SAFE)', async () => {
  await withTempBenchmarkCopy('05a_conflict_rollback', async (tmpDir) => {
    const digestBefore = computeProjectDigest(tmpDir).rootSha256;
    const res = await autoFixProject(tmpDir, { runner, auditOptions: { minPowerTrackWidthMil: 45 } });
    const digestAfter = computeProjectDigest(tmpDir).rootSha256;

    assert.equal(res.status, 'ROLLBACK_SAFE');
    assert.ok(res.gates?.pcbDrc.violations.length > 0 || res.gates?.ratlines.unroutedCount > 0, res.rollbackReason);
    assert.deepEqual(res.gates.netlistAndSemantic.unexpectedGeometry, []);
    assert.ok(res.rollbackReason && !res.rollbackReason.includes('EXECUTION_ERROR'), res.rollbackReason);
    assert.ok(res.gates && res.gates.allPassed === false);
    assert.equal(res.byteIdenticalToInitial, true);
    assert.equal(res.pinNetDiffFromInitialCount, 0);
    assert.equal(res.digestBefore, digestBefore);
    assert.equal(res.digestAfter, digestAfter);
    assert.equal(digestBefore, digestAfter);
    assert.ok(res.postAudit.findings.some((f) => f.code === 'PCB_TRACE_CURRENT_UNDERSIZE'));
  });
});

test('Case-05B Guardrail: UNKNOWN proprietary ASIC causes zero hallucinated edits (NO_CHANGES_NEEDED)', async () => {
  await withTempBenchmarkCopy('05b_unknown_part_offline', async (tmpDir) => {
    const digestBefore = computeProjectDigest(tmpDir).rootSha256;
    const res = await autoFixProject(tmpDir, { runner });
    const digestAfter = computeProjectDigest(tmpDir).rootSha256;

    assert.equal(res.status, 'NO_CHANGES_NEEDED');
    assert.equal(res.byteIdenticalToInitial, true);
    assert.equal(res.pinNetDiffFromInitialCount, 0);
    assert.equal(res.digestBefore, digestBefore);
    assert.equal(res.digestAfter, digestAfter);
    assert.equal(digestBefore, digestAfter);
    assert.ok(res.postAudit.findings.some((f) => f.code === 'PART_SPEC_UNKNOWN' && f.severity === 'info'));
  });
});

test('Case-01C: reject incompatible symbols and restore source bytes on this EDA library', async () => {
  await withTempBenchmarkCopy('01c_symbol_mismatch', async (tmpDir) => {
    const before = computeProjectDigest(tmpDir);
    const res = await autoFixProject(tmpDir, { runner });
    assert.equal(res.status, 'ROLLBACK_SAFE', res.rollbackReason);
    assert.match(res.rollbackReason, /C1.*REPLACE_REJECTED/);
    assert.equal(res.pinNetDiffFromInitialCount, 0);
    assert.deepEqual(computeProjectDigest(tmpDir), before);
  });
});

test('Live two-board project: preserve every byte, without selecting the first board', async () => {
  await withTempBenchmarkCopy('01b_feedback_only', async (tmpDir) => {
    const opened = runner.open(tmpDir, true);
    assert.ok(opened.ok, JSON.stringify(opened.error));
    const sid = opened.value.sessionId;
    try {
      const result = runner.invoke(sid, `
        let cur;
        for (let i = 0; i < 30; i++) {
          cur = await eda.dmt_Project.getCurrentProjectInfo();
          if (cur?.uuid) break;
          await new Promise(r => eda.sys_Timer.setTimeoutTimer('ready-' + i, 1000, r));
        }
        if (!(await eda.dmt_Project.waitForReady(cur.uuid, 30000))) throw new Error('Not ready');
        if (!(await eda.dmt_Board.createBoard())) throw new Error('Could not create second board');
        await eda.dmt_Project.waitForReady(cur.uuid, 30000);
        return (await eda.dmt_Board.getAllBoardsInfo()).length;
      `, 100000);
      assert.equal(result.value, 2, JSON.stringify(result.error));
    } finally {
      assert.equal(runner.closeSession(sid, true).ok, true);
    }
    const before = computeProjectDigest(tmpDir);
    const res = await autoFixProject(tmpDir, { runner: {} });
    assert.equal(res.status, 'MANUAL_REVIEW_REQUIRED');
    assert.match(res.manualReviewReasons[0], /唯一板/);
    assert.deepEqual(res.appliedFixes, []);
    assert.deepEqual(computeProjectDigest(tmpDir), before);
  });
});
