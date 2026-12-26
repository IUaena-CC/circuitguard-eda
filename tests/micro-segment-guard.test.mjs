import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditProject } from '../src/auditor/auditor.ts';
import { CASE_SPECS, compareCaseMeasurement } from '../scripts/measure-m4.mjs';
import {
  CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY,
  analyzeCase02PadMicroSegments,
  isPointInPadSafeInterior,
  isVerifiedEditorVersion,
  pruneVerifiedCase02PadMicroSegments,
} from '../scripts/build-benchmarks/micro-segment-guard.mjs';
import { copyFixtureDir } from './helpers/copy-fixture-dir.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CASE02_DIR = path.join(REPO_ROOT, 'examples', '02_typec_i2c_power_track');
const CASE02_PCB_PATH = path.join(CASE02_DIR, 'pcb', 'pcb1.epcb2');
const CASE01_PCB_PATH = path.join(REPO_ROOT, 'examples', '01_ldo_dcdc_overvoltage', 'pcb', 'pcb1.epcb2');
const CASE02_DUMP_PATH = path.join(REPO_ROOT, 'benchmarks', 'quantitative', 'm4-dumps', 'case02.dump.json');

const CASE02_ANCHOR =
  '{"type":"LINE","ticket":2592,"id":"77624796c8ba4284"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1457.6463,"startY":-257.6493,"endX":1354.9966,"endY":-257.6493,"width":10,"locked":false,"zIndex":-1}|';
const CASE02_MICRO_REC =
  '{"type":"LINE","ticket":2593,"id":"9fc03f4a8f7c0b06"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1354.9966,"startY":-257.6493,"endX":1354.9966,"endY":-257.6393,"width":10,"locked":false,"zIndex":-1}|';

function loadCase02NativeSnapshot() {
  const dump = JSON.parse(fs.readFileSync(CASE02_DUMP_PATH, 'utf8'));
  const lineIds = dump.lines.map((l) => l.primitiveId);
  return {
    dump,
    snapshot: {
      editorVersion: dump.editorVersion,
      drcPassed: true,
      ratlineTotal: 0,
      nativeLineGetAllIds: lineIds,
      nativeLineGetAllPrimitiveIds: [...lineIds],
      nativePads: dump.pads.filter((p) => p.designator === 'U2'),
    },
  };
}

function makeTempPcbCopy(t, pcbText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-micro-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'pcb1.epcb2');
  fs.writeFileSync(filePath, pcbText, 'utf8');
  return filePath;
}

test('isVerifiedEditorVersion enforces verified 4.1.123 (with explicit build suffix) and rejects unknown/other versions', () => {
  for (const okVer of [
    '4.1.123',
    '4.1.123.0',
    '4.1.123.1234',
    '4.1.123-rc1',
    '4.1.123+20261220',
    '4.1.123.0+build1',
    ' 4.1.123.0 ',
  ]) {
    assert.equal(isVerifiedEditorVersion(okVer), true, `Expected ${JSON.stringify(okVer)} to be accepted`);
  }
  for (const badVer of [
    null,
    undefined,
    '',
    '   ',
    41123,
    '4.1.122',
    '4.1.124',
    '4.1.1230',
    '4.2.123',
    '5.0.0',
    '4.1.123.abc',
    'v4.1.123',
    '4.1.123 extra',
  ]) {
    assert.equal(isVerifiedEditorVersion(badVer), false, `Expected ${JSON.stringify(badVer)} to be rejected`);
  }
});

test('isPointInPadSafeInterior verifies exact OVAL/RECT/CIRCLE erosion (width/2 + 2mil) and fails closed on ELLIPSE/POLYGON', () => {
  const u2Pad5 = {
    x: 1355,
    y: -257.6,
    rotation: 0,
    padShape: ['OVAL', 23.2, 70.9],
  };
  // For 10mil track width: inward margin = 10/2 + 2 = 7.0mil (allowed radius = 11.6 - 7.0 = 4.6mil)
  assert.equal(isPointInPadSafeInterior(1354.9966, -257.6493, u2Pad5, 7.0, ['OVAL']), true);
  assert.equal(isPointInPadSafeInterior(1354.9966, -257.6393, u2Pad5, 7.0, ['OVAL']), true);
  assert.equal(isPointInPadSafeInterior(1359.6, -257.6, u2Pad5, 7.0, ['OVAL']), true);
  assert.equal(isPointInPadSafeInterior(1359.7, -257.6, u2Pad5, 7.0, ['OVAL']), false);
  // Boundary regression: endpoint is 2.0mil inside outer edge (1366.6 - 2.0 = 1364.6),
  // but 10mil track width (half-width 5.0mil) protrudes 3.0mil outside the pad -> MUST reject at margin 7.0!
  assert.equal(isPointInPadSafeInterior(1364.6, -257.6, u2Pad5, 7.0, ['OVAL']), false);
  // Outside pad completely -> rejected
  assert.equal(isPointInPadSafeInterior(1370, -257.6, u2Pad5, 7.0, ['OVAL']), false);

  // Rotated 90 deg OVAL (23.2 x 70.9 becomes wide along X, narrow along Y)
  const rotOval = { x: 100, y: 100, rotation: 90, padShape: ['OVAL', 23.2, 70.9] };
  assert.equal(isPointInPadSafeInterior(125, 100, rotOval, 7.0, ['OVAL']), true);
  assert.equal(isPointInPadSafeInterior(100, 125, rotOval, 7.0, ['OVAL']), false);

  // Exact RECT & CIRCLE erosion when explicitly allowed; rejected when restricted to ['OVAL']
  const rectPad = { x: 0, y: 0, rotation: 0, padShape: ['RECT', 20, 20] };
  assert.equal(isPointInPadSafeInterior(2.9, 2.9, rectPad, 7.0), true);
  assert.equal(isPointInPadSafeInterior(3.1, 0, rectPad, 7.0), false);
  assert.equal(isPointInPadSafeInterior(0, 0, rectPad, 7.0, ['OVAL']), false);
  assert.equal(isPointInPadSafeInterior(0, 0, { x: 0, y: 0, rotation: 0, padShape: ['CIRCLE', 20] }, 7.0), true);
  assert.equal(isPointInPadSafeInterior(3.1, 0, { x: 0, y: 0, rotation: 0, padShape: ['CIRCLE', 20] }, 7.0), false);
  assert.equal(isPointInPadSafeInterior(0, 0, { x: 0, y: 0, rotation: 0, padShape: ['CIRCLE', 20, 10] }, 2.0), false);

  // ELLIPSE (no exact elliptical inward offset), POLYGON, unknown shapes, or too-small pads MUST fail closed
  assert.equal(isPointInPadSafeInterior(0, 0, { x: 0, y: 0, rotation: 0, padShape: ['ELLIPSE', 30, 20] }, 2.0), false);
  assert.equal(isPointInPadSafeInterior(0, 0, { x: 0, y: 0, rotation: 0, padShape: ['POLYGON', [0, 0, 20, 0, 20, 20]] }, 2.0), false);
  assert.equal(isPointInPadSafeInterior(0, 0, { x: 0, y: 0, rotation: 0, padShape: ['OVAL', 13.9, 40] }, 7.0), false);
  assert.equal(isPointInPadSafeInterior(0, 0, { x: 0, y: 0, rotation: 0, padShape: null }, 2.0), false);
});

test('Case-02 verified micro-stub 9fc03f4a8f7c0b06 is pruned byte-cleanly and restores strictBoardParity=true', (t) => {
  const { dump, snapshot } = loadCase02NativeSnapshot();
  const normalizedPcb = fs.readFileSync(CASE02_PCB_PATH, 'utf8');
  const eol = normalizedPcb.includes('\r\n') ? '\r\n' : '\n';
  assert.ok(normalizedPcb.includes(CASE02_ANCHOR));
  assert.equal(normalizedPcb.includes('9fc03f4a8f7c0b06'), false);

  // 1. Already-normalized Case-02 fixture -> no-op (prunes 0)
  const cleanCopy = makeTempPcbCopy(t, normalizedPcb);
  const cleanRes = pruneVerifiedCase02PadMicroSegments(cleanCopy, {
    caseSlug: 'case02',
    nativeSnapshot: snapshot,
  });
  assert.equal(cleanRes.applied, false);
  assert.equal(cleanRes.reason, 'no_absent_copper_lines');
  assert.deepEqual(cleanRes.prunedIds, []);
  assert.equal(fs.readFileSync(cleanCopy, 'utf8'), normalizedPcb);

  // 2. Re-injected verified Case-02 micro-stub -> pruned back to exact normalized bytes
  const injectedPcb = normalizedPcb.replace(CASE02_ANCHOR, CASE02_ANCHOR + eol + CASE02_MICRO_REC);
  const tmpProjDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-case02-reinject-'));
  t.after(() => fs.rmSync(tmpProjDir, { recursive: true, force: true }));
  copyFixtureDir(CASE02_DIR, tmpProjDir);
  const tmpPcbFile = path.join(tmpProjDir, 'pcb', 'pcb1.epcb2');
  fs.writeFileSync(tmpPcbFile, injectedPcb, 'utf8');

  // Before prune: strictBoardParity is false
  const beforeCmp = compareCaseMeasurement({
    spec: CASE_SPECS['02'],
    dump,
    auditResult: auditProject(tmpProjDir),
  });
  assert.equal(beforeCmp.strictBoardParity, false);

  const pruneRes = pruneVerifiedCase02PadMicroSegments(tmpPcbFile, {
    caseSlug: 'case02',
    nativeSnapshot: {
      ...snapshot,
      nativeGetProbes: [{ primitiveId: '9fc03f4a8f7c0b06', getReturned: false, error: null }],
    },
  });
  assert.equal(pruneRes.applied, true);
  assert.equal(pruneRes.reason, 'proven_case02_pad_micro_stub');
  assert.deepEqual(pruneRes.prunedIds, ['9fc03f4a8f7c0b06']);
  assert.equal(pruneRes.eligible.length, 1);
  assert.equal(pruneRes.eligible[0].pad, 'U2.5');
  assert.equal(pruneRes.eligible[0].widthMil, 10);
  assert.equal(pruneRes.eligible[0].requiredInwardMarginMil, 7);
  assert.deepEqual(pruneRes.eligible[0].attachedActiveTraceIds, ['77624796c8ba4284']);
  assert.equal(fs.readFileSync(tmpPcbFile, 'utf8'), normalizedPcb);

  // After prune: strictBoardParity is true against real archived native dump
  const afterCmp = compareCaseMeasurement({
    spec: CASE_SPECS['02'],
    dump,
    auditResult: auditProject(tmpProjDir),
  });
  assert.equal(afterCmp.strictBoardParity, true);
  assert.equal(afterCmp.ok, true);
});

test('guard fails closed on pre-reopen live presence, non-Case-02 slugs, VBUS, length > 0.1mil, bridges, orphans, and bad states', () => {
  const { snapshot } = loadCase02NativeSnapshot();
  const normalizedPcb = fs.readFileSync(CASE02_PCB_PATH, 'utf8');
  const eol = normalizedPcb.includes('\r\n') ? '\r\n' : '\n';
  const withRecord = (rec) => normalizedPcb.replace(CASE02_ANCHOR, CASE02_ANCHOR + eol + rec);
  const injectedPcb = withRecord(CASE02_MICRO_REC);

  // 1. Pre-reopen: still present in native lists -> fail closed
  const stillLive = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: injectedPcb,
    nativeSnapshot: {
      ...snapshot,
      nativeLineGetAllIds: [...snapshot.nativeLineGetAllIds, '9fc03f4a8f7c0b06'],
      nativeLineGetAllPrimitiveIds: [...snapshot.nativeLineGetAllPrimitiveIds, '9fc03f4a8f7c0b06'],
    },
  });
  assert.deepEqual(stillLive.prunedIds, []);
  assert.equal(stillLive.reason, 'no_absent_copper_lines');

  // 2. get(id) probe returns live primitive -> fail closed
  const probeAlive = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: injectedPcb,
    nativeSnapshot: {
      ...snapshot,
      nativeGetProbes: [{ primitiveId: '9fc03f4a8f7c0b06', getReturned: true, error: null }],
    },
  });
  assert.deepEqual(probeAlive.prunedIds, []);
  assert.equal(probeAlive.skipped[0].reason, 'native_get_probe_not_absent');

  // 3. Non-Case-02 slugs (Case-01, Case-03, arbitrary user project) -> always refused
  for (const slug of ['case01', 'case03', 'case05a', 'case05b', 'user-project']) {
    const res = analyzeCase02PadMicroSegments({
      caseSlug: slug,
      pcbText: injectedPcb,
      nativeSnapshot: snapshot,
    });
    assert.deepEqual(res.prunedIds, []);
    assert.equal(res.reason, 'unsupported_case_slug');
  }

  // 4. Target defect net VBUS -> always refused
  const vbusMicro =
    '{"type":"LINE","ticket":9901,"id":"vbusmicro0000001"}||{"partitionId":"","groupId":0,"netName":"VBUS","layerId":1,"startX":1354.9966,"startY":-257.6493,"endX":1354.9966,"endY":-257.6393,"width":6,"locked":false,"zIndex":-1}|';
  const rVbus = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: withRecord(vbusMicro),
    nativeSnapshot: snapshot,
  });
  assert.deepEqual(rVbus.prunedIds, []);
  assert.equal(rVbus.skipped[0].reason, 'net_not_allowlisted');

  // 5. Length boundary: 0.1000 mil allowed; 0.1001 mil rejected
  const atLimit =
    '{"type":"LINE","ticket":9902,"id":"micro01000000001"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1354.9966,"startY":-257.6493,"endX":1354.9966,"endY":-257.5493,"width":10,"locked":false,"zIndex":-1}|';
  assert.deepEqual(
    analyzeCase02PadMicroSegments({ caseSlug: 'case02', pcbText: withRecord(atLimit), nativeSnapshot: snapshot }).prunedIds,
    ['micro01000000001'],
  );
  const overLimit =
    '{"type":"LINE","ticket":9903,"id":"micro01001000001"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1354.9966,"startY":-257.6493,"endX":1354.9966,"endY":-257.5492,"width":10,"locked":false,"zIndex":-1}|';
  const rOver = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: withRecord(overLimit),
    nativeSnapshot: snapshot,
  });
  assert.deepEqual(rOver.prunedIds, []);
  assert.equal(rOver.skipped[0].reason, 'exceeds_max_length_mil');

  // 6. Locked segment -> rejected
  const lockedRec = CASE02_MICRO_REC.replace('"locked":false', '"locked":true');
  const rLocked = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: withRecord(lockedRec),
    nativeSnapshot: snapshot,
  });
  assert.deepEqual(rLocked.prunedIds, []);
  assert.equal(rLocked.skipped[0].reason, 'locked_primitive');

  // 7. Orphan stub inside U2.5 not touching any active trace -> rejected
  const orphanStub =
    '{"type":"LINE","ticket":9904,"id":"orphanstub000001"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1355.0,"startY":-250.0,"endX":1355.0,"endY":-249.99,"width":10,"locked":false,"zIndex":-1}|';
  const rOrphan = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: withRecord(orphanStub),
    nativeSnapshot: snapshot,
  });
  assert.deepEqual(rOrphan.prunedIds, []);
  assert.equal(rOrphan.skipped[0].reason, 'no_connected_active_same_net_copper');

  // 8. Bridge stub where BOTH endpoints touch active traces -> rejected
  const secondActiveTrace =
    '{"type":"LINE","ticket":9905,"id":"activebridge0001"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1354.9966,"startY":-257.6393,"endX":1354.9966,"endY":-240.0,"width":10,"locked":false,"zIndex":-1}|';
  const rBridge = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: withRecord(CASE02_MICRO_REC + eol + secondActiveTrace),
    nativeSnapshot: {
      ...snapshot,
      nativeLineGetAllIds: [...snapshot.nativeLineGetAllIds, 'activebridge0001'],
      nativeLineGetAllPrimitiveIds: [...snapshot.nativeLineGetAllPrimitiveIds, 'activebridge0001'],
    },
  });
  assert.deepEqual(rBridge.prunedIds, []);
  assert.equal(rBridge.skipped[0].reason, 'bridges_active_traces_not_dead_end_stub');

  // 9. Outside U2.5 (at start of 77624796c8ba4284, open routing space) -> rejected
  const openSpaceStub =
    '{"type":"LINE","ticket":9906,"id":"openspacestub001"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1457.6463,"startY":-257.6493,"endX":1457.6463,"endY":-257.6393,"width":10,"locked":false,"zIndex":-1}|';
  const rOpen = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: withRecord(openSpaceStub),
    nativeSnapshot: snapshot,
  });
  assert.deepEqual(rOpen.prunedIds, []);
  assert.equal(rOpen.skipped[0].reason, 'endpoints_not_in_allowed_pad_safe_zone');

  // 10. Multiple absent lines on board -> fail closed (prune 0)
  const rTwoAbsent = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: withRecord(CASE02_MICRO_REC + eol + orphanStub),
    nativeSnapshot: snapshot,
  });
  assert.deepEqual(rTwoAbsent.prunedIds, []);
  assert.equal(rTwoAbsent.reason, 'too_many_absent_lines');

  // 11. Dirty DRC, non-zero ratlines, or inconsistent getAll vs getAllPrimitiveId -> fail closed
  assert.equal(
    analyzeCase02PadMicroSegments({
      caseSlug: 'case02',
      pcbText: injectedPcb,
      nativeSnapshot: { ...snapshot, drcPassed: false },
    }).reason,
    'generator_drc_or_ratlines_not_clean',
  );
  assert.equal(
    analyzeCase02PadMicroSegments({
      caseSlug: 'case02',
      pcbText: injectedPcb,
      nativeSnapshot: { ...snapshot, ratlineTotal: 1 },
    }).reason,
    'generator_drc_or_ratlines_not_clean',
  );
  assert.equal(
    analyzeCase02PadMicroSegments({
      caseSlug: 'case02',
      pcbText: injectedPcb,
      nativeSnapshot: {
        ...snapshot,
        nativeLineGetAllPrimitiveIds: snapshot.nativeLineGetAllPrimitiveIds.slice(1),
      },
    }).reason,
    'inconsistent_native_line_id_lists',
  );

  // 12. Editor version gate: accept 4.1.123.0 build suffix; reject missing, unknown, or other versions
  assert.deepEqual(
    analyzeCase02PadMicroSegments({
      caseSlug: 'case02',
      pcbText: injectedPcb,
      nativeSnapshot: { ...snapshot, editorVersion: '4.1.123.0' },
    }).prunedIds,
    ['9fc03f4a8f7c0b06'],
  );
  for (const badVer of [null, undefined, '', '4.1.122', '4.1.124', '4.1.1230', '5.0.0']) {
    const rVer = analyzeCase02PadMicroSegments({
      caseSlug: 'case02',
      pcbText: injectedPcb,
      nativeSnapshot: { ...snapshot, editorVersion: badVer },
    });
    assert.deepEqual(rVer.prunedIds, []);
    assert.equal(rVer.reason, 'unsupported_editor_version');
  }

  // 13. Boundary regression: 10mil-wide micro-stub whose endpoints sit 2.0mil inside U2.5 outer edge
  // (x = 1364.6 vs right edge 1366.6) protrudes 3.0mil outside the pad due to width/2 = 5.0mil -> MUST reject!
  const edgeActiveTrace =
    '{"type":"LINE","ticket":9910,"id":"edgeactive000001"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1450.0,"startY":-257.6,"endX":1364.6,"endY":-257.6,"width":10,"locked":false,"zIndex":-1}|';
  const edgeProtrudingStub =
    '{"type":"LINE","ticket":9911,"id":"edgeprotrude0001"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1364.6,"startY":-257.6,"endX":1364.6,"endY":-257.59,"width":10,"locked":false,"zIndex":-1}|';
  const rProtrude = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: withRecord(edgeActiveTrace + eol + edgeProtrudingStub),
    nativeSnapshot: {
      ...snapshot,
      nativeLineGetAllIds: [...snapshot.nativeLineGetAllIds, 'edgeactive000001'],
      nativeLineGetAllPrimitiveIds: [...snapshot.nativeLineGetAllPrimitiveIds, 'edgeactive000001'],
    },
  });
  assert.deepEqual(rProtrude.prunedIds, []);
  assert.equal(rProtrude.skipped[0].reason, 'endpoints_not_in_allowed_pad_safe_zone');

  // 14. Non-OVAL pad shapes (ELLIPSE / RECT) under default Case-02 policy MUST fail closed
  for (const padShape of [['ELLIPSE', 23.2, 70.9], ['RECT', 23.2, 70.9]]) {
    const rShape = analyzeCase02PadMicroSegments({
      caseSlug: 'case02',
      pcbText: injectedPcb,
      nativeSnapshot: {
        ...snapshot,
        nativePads: snapshot.nativePads.map((p) =>
          p.designator === 'U2' && p.padNumber === '5' ? { ...p, padShape } : p,
        ),
      },
    });
    assert.deepEqual(rShape.prunedIds, []);
    assert.equal(rShape.skipped[0].reason, 'endpoints_not_in_allowed_pad_safe_zone');
  }
});

test('Case-01 real short bridge segments (open-space 932f869c1617783e and 3-trace 6f815008c17cbd9a) are rejected even under synthetic geometric override', () => {
  const pcb01 = fs.readFileSync(CASE01_PCB_PATH, 'utf8');
  const hsg01 = auditProject(path.join(REPO_ROOT, 'examples', '01_ldo_dcdc_overvoltage')).hsg;
  const allTrackIds = hsg01.netList.flatMap((n) => n.tracks.map((t) => t.id));
  const pads01 = hsg01.components.flatMap((c) =>
    (c.pcb?.pads ?? []).map((p) => ({
      designator: c.designator,
      padNumber: p.padNumber,
      net: p.net,
      layerId: p.layerId,
      x: p.xMil,
      y: p.yMil,
      rotation: c.pcb.angle,
      padShape: ['RECT', p.widthMil, p.heightMil],
    })),
  );

  // Even if someone synthetically tried to allow VDD_MCU + all pads for 932f869c1617783e (open space),
  // it MUST fail pad safe-interior containment.
  const withoutOpenSpace = allTrackIds.filter((id) => id !== '932f869c1617783e');
  const rOpenSpace = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: pcb01,
    nativeSnapshot: {
      editorVersion: '4.1.123',
      drcPassed: true,
      ratlineTotal: 0,
      nativeLineGetAllIds: withoutOpenSpace,
      nativeLineGetAllPrimitiveIds: [...withoutOpenSpace],
      nativePads: pads01,
    },
    policy: {
      ...CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY,
      allowedNets: ['VDD_MCU'],
      allowedPads: pads01.map((p) => ({ designator: p.designator, padNumber: p.padNumber })),
      allowedPadShapes: ['OVAL', 'RECT'],
    },
  });
  assert.deepEqual(rOpenSpace.prunedIds, []);
  assert.equal(rOpenSpace.skipped[0].reason, 'endpoints_not_in_allowed_pad_safe_zone');

  // Even if someone synthetically tried to allow VIN_12V + C1.1 for 6f815008c17cbd9a,
  // it MUST fail the dead-end stub check because it bridges active traces at both start and end.
  const withoutJunction = allTrackIds.filter((id) => id !== '6f815008c17cbd9a');
  const rJunction = analyzeCase02PadMicroSegments({
    caseSlug: 'case02',
    pcbText: pcb01,
    nativeSnapshot: {
      editorVersion: '4.1.123',
      drcPassed: true,
      ratlineTotal: 0,
      nativeLineGetAllIds: withoutJunction,
      nativeLineGetAllPrimitiveIds: [...withoutJunction],
      nativePads: pads01,
    },
    policy: {
      ...CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY,
      allowedNets: ['VIN_12V'],
      allowedPads: [{ designator: 'C1', padNumber: '1' }],
      allowedPadShapes: ['OVAL', 'RECT'],
    },
  });
  assert.deepEqual(rJunction.prunedIds, []);
  assert.equal(rJunction.skipped[0].reason, 'bridges_active_traces_not_dead_end_stub');
});

test('generate_cases.mjs scopes micro-segment guard strictly to case02 only', () => {
  const genSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'scripts', 'build-benchmarks', 'generate_cases.mjs'),
    'utf8',
  );
  const optInMatches = genSrc.match(/verifiedPadMicroSegmentPrune:\s*CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY/g) ?? [];
  assert.equal(optInMatches.length, 1, 'Expected verifiedPadMicroSegmentPrune configured on Case-02 only');
  assert.match(genSrc, /pruneVerifiedCase02PadMicroSegments/);
  // Must remain absent from production src/
  const srcFiles = [
    path.join(REPO_ROOT, 'src', 'parser', 'hsg-builder.ts'),
    path.join(REPO_ROOT, 'src', 'auditor', 'auditor.ts'),
  ];
  for (const sf of srcFiles) {
    assert.doesNotMatch(fs.readFileSync(sf, 'utf8'), /micro-segment-guard|pruneVerifiedCase02PadMicroSegments/);
  }
});
