import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditProject } from '../src/auditor/auditor.ts';
import { getBoardTarget } from '../src/fixer/board-target.ts';
import { computeProjectDigest } from '../src/fixer/snapshot.ts';
import { resolveEprj3Project } from '../src/parser/hsg-builder.ts';
import {
  CASE_SPECS,
  DUMP_SCHEMA_VERSION,
  MICRO_SEGMENT_MAX_LENGTH_MM,
  MIL_TO_MM,
  buildDiagnosticLineProbeCode,
  buildLivePcbDumpCode,
  compareCaseMeasurement,
  independentDistance,
  independentIpc2221OuterWidthMil,
  independentLineMetrics,
  milToMm,
  runM4Measurement,
  selectDeterministicSampleTracks,
  validateLiveDump,
} from '../scripts/measure-m4.mjs';
import { copyFixtureDir } from './helpers/copy-fixture-dir.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'measure-m4.mjs');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

/**
 * Build a SYNTHETIC unit-test fixture matching the offline board geometry purely
 * to exercise measure-m4.mjs's comparison, tolerance, error-path, and CLI logic.
 * This is NOT real JLCEDA Pro measurement evidence.
 */
function buildSyntheticDumpFixture(caseKey) {
  const spec = CASE_SPECS[caseKey];
  const projectDir = path.join(REPO_ROOT, 'examples', spec.folder);
  const manifest = resolveEprj3Project(projectDir);
  const target = getBoardTarget(manifest);
  const audit = auditProject(projectDir);
  const hsg = audit.hsg;

  const lines = [];
  for (const net of hsg.netList) {
    for (const tr of net.tracks) {
      lines.push({
        primitiveId: tr.id,
        primitiveType: 'LINE',
        net: tr.net,
        layerId: tr.layerId,
        startX: tr.startXMil,
        startY: tr.startYMil,
        endX: tr.endXMil,
        endY: tr.endYMil,
        lineWidth: tr.widthMil,
        locked: false,
      });
    }
  }
  // Include a non-copper silkscreen line to verify copper-layer filtering.
  lines.push({
    primitiveId: 'silk-dummy-1',
    primitiveType: 'LINE',
    net: '',
    layerId: 3,
    startX: 100,
    startY: -100,
    endX: 200,
    endY: -100,
    lineWidth: 5,
    locked: false,
  });

  const vias = [];
  for (const net of hsg.netList) {
    for (const via of net.vias) {
      vias.push({
        primitiveId: via.id,
        net: via.net,
        x: via.xMil,
        y: via.yMil,
        holeDiameter: via.holeDiameterMil,
        viaDiameter: via.viaDiameterMil,
        locked: false,
      });
    }
  }

  const components = [];
  const pads = [];
  for (const comp of hsg.components) {
    if (!comp.pcb) continue;
    components.push({
      primitiveId: comp.pcb.pcbComponentId,
      designator: comp.designator,
      uniqueId: comp.uniqueId,
      layerId: comp.pcb.layerId,
      x: comp.pcb.xMil,
      y: comp.pcb.yMil,
      rotation: comp.pcb.angle,
      locked: false,
      padCount: comp.pcb.pads.length,
      padSummaryCount: comp.pcb.pads.length,
    });
    for (const p of comp.pcb.pads) {
      // Deliberately use distinct canvas-instance pad primitiveIds to test that
      // measure-m4 compares finding.pcbMarkers[].primitiveId to parent pcbComponentId.
      pads.push({
        primitiveId: `synth-pad-${comp.pcb.pcbComponentId}-${p.padNumber}`,
        parentComponentPrimitiveId: comp.pcb.pcbComponentId,
        designator: comp.designator,
        padNumber: p.padNumber,
        net: p.net,
        layerId: p.layerId,
        x: p.xMil,
        y: p.yMil,
        rotation: comp.pcb.angle,
        padShape: ['RECT', p.widthMil, p.heightMil],
      });
    }
  }

  return {
    schemaVersion: DUMP_SCHEMA_VERSION,
    source: 'eda_live_pcb_api',
    caseId: spec.id,
    caseKey: spec.key,
    capturedAt: '2026-12-20T00:00:00.000Z',
    projectUuid: 'synth-project-uuid',
    pcbUuid: target.pcb,
    editorVersion: '4.1.123-synthetic-test',
    isClient: true,
    frontendUnit: 'mm',
    unit: 'mil',
    apisUsed: [
      'eda.pcb_PrimitiveLine.getAll',
      'eda.pcb_PrimitiveArc.getAll',
      'eda.pcb_PrimitiveVia.getAll',
      'eda.pcb_PrimitiveComponent.getAll',
      'eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId',
      'eda.sys_Unit.getFrontendDataUnit',
      'eda.sys_Environment.getEditorCurrentVersion',
    ],
    counts: {
      lines: lines.length,
      arcs: 0,
      vias: vias.length,
      components: components.length,
      pads: pads.length,
    },
    lines,
    arcs: [],
    vias,
    components,
    pads,
  };
}

function makeFakeEda({
  target,
  parentMismatch = false,
  omitLineApi = false,
  badCoord = false,
  extraPrimitiveIds = [],
  probeLineMap = {},
  probeThrowId = null,
}) {
  const mkLine = (id, net, layerId, sx, sy, ex, ey, w) => ({
    getState_PrimitiveId: () => id,
    getState_PrimitiveType: () => 'LINE',
    getState_Net: () => net,
    getState_Layer: () => layerId,
    getState_StartX: () => sx,
    getState_StartY: () => sy,
    getState_EndX: () => ex,
    getState_EndY: () => ey,
    getState_LineWidth: () => w,
    getState_PrimitiveLock: () => false,
  });
  const mkPad = (id, parentId, num, net, layerId, x, y) => ({
    getState_PrimitiveId: () => id,
    getState_ParentComponentPrimitiveId: () => parentId,
    getState_PadNumber: () => num,
    getState_Net: () => net,
    getState_Layer: () => layerId,
    getState_X: () => x,
    getState_Y: () => y,
    getState_Rotation: () => 0,
    getState_Pad: () => ['RECT', 20, 20],
  });
  const compId = 'comp-u3';
  const comp = {
    getState_PrimitiveId: () => compId,
    getState_Designator: () => 'U3',
    getState_UniqueId: () => 'gge-u3',
    getState_Layer: () => 1,
    getState_X: () => 1940,
    getState_Y: () => -580,
    getState_Rotation: () => 0,
    getState_PrimitiveLock: () => false,
    getState_Pads: () => [{ primitiveId: 'live-p4', padNumber: '4', net: 'VDD_3V3' }],
  };

  return {
    sys_Timer: { setTimeoutTimer: (_id, _ms, cb) => cb() },
    sys_Environment: {
      getEditorCurrentVersion: () => '4.1.123.test',
      isClient: () => true,
    },
    sys_Unit: {
      getFrontendDataUnit: async () => 'mm',
    },
    dmt_Project: {
      getCurrentProjectInfo: async () => ({ uuid: 'proj-1' }),
      waitForReady: async () => true,
    },
    dmt_Board: {
      getAllBoardsInfo: async () => [{ uuid: target.board, name: 'Board1', pcb: { uuid: target.pcb }, schematic: { uuid: target.schematic } }],
    },
    dmt_Schematic: {
      getAllSchematicsInfo: async () => [{ uuid: target.schematic, parentBoardName: 'Board1', page: [{ uuid: target.page, parentSchematicUuid: target.schematic }] }],
    },
    dmt_Pcb: {
      getAllPcbsInfo: async () => [{ uuid: target.pcb }],
    },
    dmt_EditorControl: {
      openDocument: async () => 'tab-pcb-1',
      waitForDocumentReady: async () => true,
      activateDocument: async () => true,
    },
    pcb_PrimitiveLine: omitLineApi
      ? {}
      : {
          getAll: async () => [mkLine('l1', 'VBUS', 1, 0, 0, 100, 0, 6)],
          getAllPrimitiveId: async () => ['l1', ...extraPrimitiveIds],
          get: async (id) => {
            if (id === probeThrowId) throw new Error('probe failed');
            const p = probeLineMap[id];
            if (!p) return undefined;
            return mkLine(p.id, p.net, p.layerId, p.sx, p.sy, p.ex, p.ey, p.w);
          },
        },
    pcb_PrimitiveArc: { getAll: async () => [] },
    pcb_PrimitiveVia: {
      getAll: async () => [
        {
          getState_PrimitiveId: () => 'v1',
          getState_Net: () => 'VDD_3V3',
          getState_X: () => 100,
          getState_Y: () => -200,
          getState_HoleDiameter: () => 12,
          getState_Diameter: () => 24,
          getState_PrimitiveLock: () => false,
        },
      ],
    },
    pcb_PrimitiveComponent: {
      getAll: async () => [comp],
      getAllPinsByPrimitiveId: async (id) => {
        assert.equal(id, compId);
        return [
          mkPad(
            'live-p4',
            parentMismatch ? 'wrong-parent' : compId,
            '4',
            'VDD_3V3',
            1,
            badCoord ? Number.NaN : 1924.25,
            -747.01,
          ),
        ];
      },
    },
  };
}

test('independent math helpers convert mil/mm and compute Euclidean distance, line metrics, and IPC-2221 width', () => {
  assert.equal(milToMm(100), 2.54);
  const d = independentDistance({ x: 0, y: 0 }, { x: 30, y: 40 });
  assert.equal(d.distanceMil, 50);
  assert.ok(Math.abs(d.distanceMm - 50 * MIL_TO_MM) < 1e-12);

  const lm = independentLineMetrics({ startX: 10, startY: -20, endX: 40, endY: 20, lineWidth: 6 });
  assert.equal(lm.lengthMil, 50);
  assert.equal(lm.midXMil, 25);
  assert.equal(lm.midYMil, 0);
  assert.ok(Math.abs(lm.widthMm - 0.1524) < 1e-12);

  const ipcMil = independentIpc2221OuterWidthMil(1.5, 10, 1);
  assert.ok(ipcMil > 20.6 && ipcMil < 20.8, `Unexpected IPC-2221 1.5A width: ${ipcMil}`);
});

test('buildLivePcbDumpCode compiles, calls verified EDA APIs, and fails loudly on missing/corrupt data', async () => {
  const manifest = resolveEprj3Project(path.join(REPO_ROOT, 'examples', CASE_SPECS['03'].folder));
  const target = getBoardTarget(manifest);
  const code = buildLivePcbDumpCode(target, { caseId: 'Case-03', caseKey: '03' });

  for (const snippet of [
    'eda.pcb_PrimitiveLine.getAll()',
    'eda.pcb_PrimitiveLine.getAllPrimitiveId()',
    'eda.pcb_PrimitiveLine.get(id)',
    'eda.pcb_PrimitiveArc.getAll()',
    'eda.pcb_PrimitiveVia.getAll()',
    'eda.pcb_PrimitiveComponent.getAll()',
    'eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(compId)',
    'eda.sys_Unit.getFrontendDataUnit',
  ]) {
    assert.ok(code.includes(snippet), `Expected API call missing: ${snippet}`);
  }

  const fn = new AsyncFunction('eda', code);
  const dump = await fn(
    makeFakeEda({
      target,
      extraPrimitiveIds: ['extra-micro-1'],
      probeLineMap: {
        'extra-micro-1': {
          id: 'extra-micro-1',
          net: 'I2C_SDA',
          layerId: 1,
          sx: 100,
          sy: -100,
          ex: 100,
          ey: -99.99,
          w: 10,
        },
      },
    }),
  );
  validateLiveDump(dump, 'Case-03');
  assert.equal(dump.source, 'eda_live_pcb_api');
  assert.equal(dump.unit, 'mil');
  assert.equal(dump.frontendUnit, 'mm');
  assert.equal(dump.counts.lines, 1);
  assert.equal(dump.counts.vias, 1);
  assert.equal(dump.counts.components, 1);
  assert.equal(dump.counts.pads, 1);
  assert.deepEqual(dump.linePrimitiveIdsCheck.extraIdsInGetAllPrimitiveId, ['extra-micro-1']);
  assert.equal(dump.linePrimitiveIdsCheck.extraIdProbes[0].getReturned, true);
  assert.equal(dump.linePrimitiveIdsCheck.extraIdProbes[0].primitive.net, 'I2C_SDA');

  // Verify standalone diagnostic line probe script handles found, missing, and throwing IDs.
  const probeFn = new AsyncFunction(
    'eda',
    buildDiagnosticLineProbeCode(target.pcb, ['extra-micro-1', 'missing-id', 'throw-id']),
  );
  const probeRes = await probeFn(
    makeFakeEda({
      target,
      extraPrimitiveIds: ['extra-micro-1'],
      probeLineMap: {
        'extra-micro-1': {
          id: 'extra-micro-1',
          net: 'I2C_SDA',
          layerId: 1,
          sx: 100,
          sy: -100,
          ex: 100,
          ey: -99.99,
          w: 10,
        },
      },
      probeThrowId: 'throw-id',
    }),
  );
  assert.equal(probeRes.diagnosticOnly, true);
  assert.equal(probeRes.probes.length, 3);
  const byId = Object.fromEntries(probeRes.probes.map((p) => [p.primitiveId, p]));
  assert.equal(byId['extra-micro-1'].inGetAllPrimitiveId, true);
  assert.equal(byId['extra-micro-1'].getReturned, true);
  assert.equal(byId['missing-id'].inGetAllPrimitiveId, false);
  assert.equal(byId['missing-id'].getReturned, false);
  assert.equal(byId['throw-id'].error, 'probe failed');

  await assert.rejects(() => fn(makeFakeEda({ target, parentMismatch: true })), /Pad parent mismatch/);
  await assert.rejects(() => fn(makeFakeEda({ target, omitLineApi: true })), /Missing required live EDA API/);
  await assert.rejects(() => fn(makeFakeEda({ target, badCoord: true })), /Expected finite number/);
});

test('selectDeterministicSampleTracks sorts strictly from live copper lines and reports shortfalls', () => {
  const live = [
    { primitiveId: 'z', net: 'VCC_3V3', layerId: 1 },
    { primitiveId: 'b', net: 'VCC_3V3', layerId: 1 },
    { primitiveId: 'a', net: 'VCC_3V3', layerId: 1 },
    { primitiveId: 'g1', net: 'GND', layerId: 1 },
  ];
  const pick = selectDeterministicSampleTracks(live, [
    { net: 'VCC_3V3', count: 2 },
    { net: 'GND', layerId: 2, count: 2 },
  ]);
  assert.deepEqual(pick.selected.map((l) => l.primitiveId), ['a', 'b']);
  assert.deepEqual(pick.shortfalls, [{ net: 'GND', layerId: 2, requested: 2, found: 0 }]);
});

test('Case-02 and Case-03 comparison passes with exact counts, rotated pads, parent IDs, and vias', () => {
  const dump02 = buildSyntheticDumpFixture('02');
  const audit02 = auditProject(path.join(REPO_ROOT, 'examples', CASE_SPECS['02'].folder));
  const res02 = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dump02, auditResult: audit02 });
  assert.equal(res02.ok, true, JSON.stringify(res02, null, 2));
  assert.equal(res02.strictBoardParity, true);
  assert.equal(res02.hasUnconfirmedDiscrepancies, false);
  assert.equal(res02.unitSanity.ok, true);
  assert.equal(res02.boardSummaryCheck.liveTotalLinesAllLayers, 88);
  assert.equal(res02.boardSummaryCheck.liveCopperLines, 87);
  assert.equal(res02.primaryCheck.segments.length, 14);
  assert.equal(res02.primaryCheck.markerCount, 10);
  assert.equal(res02.primaryCheck.offendingIdDiff.liveCount, 14);
  assert.equal(res02.primaryCheck.liveMinWidthMil, 6);
  assert.equal(res02.sampleTracks.length, 12);
  assert.equal(res02.samplePads.length, 10);
  assert.equal(res02.distancePairs.length, 2);
  assert.ok(res02.rawMaxErrorMm < 0.1);

  // Swapped endpoints on the same physical VBUS segment remain valid and flagged transparently.
  const dump02Swapped = structuredClone(dump02);
  const v0 = dump02Swapped.lines.find((l) => l.net === 'VBUS');
  [v0.startX, v0.endX] = [v0.endX, v0.startX];
  [v0.startY, v0.endY] = [v0.endY, v0.startY];
  const res02Swapped = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dump02Swapped, auditResult: audit02 });
  assert.equal(res02Swapped.ok, true);
  assert.equal(res02Swapped.primaryCheck.segments.some((s) => s.primitiveId === v0.primitiveId && s.endpointsReversed), true);

  const dump03 = buildSyntheticDumpFixture('03');
  const audit03 = auditProject(path.join(REPO_ROOT, 'examples', CASE_SPECS['03'].folder));
  const res03 = compareCaseMeasurement({ spec: CASE_SPECS['03'], dump: dump03, auditResult: audit03 });
  assert.equal(res03.ok, true, JSON.stringify(res03, null, 2));
  assert.equal(res03.strictBoardParity, true);
  assert.equal(res03.hasUnconfirmedDiscrepancies, false);
  assert.equal(res03.unitSanity.ok, true);
  assert.equal(res03.primaryCheck.liveExceedsLimit, true);
  assert.ok(Math.abs(res03.primaryCheck.live.distanceMm - 28.2419) < 0.001);
  assert.equal(res03.primaryCheck.markers.length, 2);
  assert.equal(res03.primaryCheck.markers[0].componentPrimitiveId.match, true);
  assert.notEqual(
    res03.primaryCheck.markers[0].livePadPrimitiveId,
    res03.primaryCheck.markers[0].componentPrimitiveId.marker,
  );
  assert.equal(res03.sampleTracks.length, 12);
  assert.equal(res03.samplePads.length, 10);
  assert.equal(res03.distancePairs.length, 4);
  assert.equal(res03.viaCheck.items.length, 4);
  assert.equal(res03.viaCheck.ok, true);
  assert.ok(res03.rawMaxErrorMm < 0.1);
});

test('comparison enforces strict < 0.1mm threshold and rejects perturbed widths, IDs, arcs, pads, and units', () => {
  const audit02 = auditProject(path.join(REPO_ROOT, 'examples', CASE_SPECS['02'].folder));
  const base02 = buildSyntheticDumpFixture('02');

  // Strict threshold boundary on line width: 0.099 mm passes; 0.100 mm fails.
  const dumpPass = structuredClone(base02);
  const segPass = dumpPass.lines.find((l) => l.net === 'VBUS');
  segPass.lineWidth += 0.099 / MIL_TO_MM;
  assert.equal(compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpPass, auditResult: audit02 }).ok, true);

  const dumpAtLimit = structuredClone(base02);
  const segLim = dumpAtLimit.lines.find((l) => l.net === 'VBUS');
  segLim.lineWidth += 0.1 / MIL_TO_MM;
  assert.equal(compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpAtLimit, auditResult: audit02 }).ok, false);

  // Wrong width (+4 mil = 0.1016 mm)
  const dumpBadWidth = structuredClone(base02);
  dumpBadWidth.lines.find((l) => l.net === 'VBUS').lineWidth = 10;
  const rBadWidth = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpBadWidth, auditResult: audit02 });
  assert.equal(rBadWidth.ok, false);
  assert.equal(rBadWidth.primaryCheck.ok, false);

  // Missing VBUS segment
  const dumpMissing = structuredClone(base02);
  const rmIdx = dumpMissing.lines.findIndex((l) => l.net === 'VBUS');
  dumpMissing.lines.splice(rmIdx, 1);
  const rMissing = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpMissing, auditResult: audit02 });
  assert.equal(rMissing.ok, false);
  assert.equal(rMissing.primaryCheck.idDiff.exactMatch, false);

  // Unexpected copper arc on VBUS
  const dumpArc = structuredClone(base02);
  dumpArc.arcs.push({
    primitiveId: 'arc-vbus-1',
    net: 'VBUS',
    layerId: 1,
    startX: 0,
    startY: 0,
    endX: 100,
    endY: 100,
    arcAngle: 90,
    lineWidth: 6,
    locked: false,
  });
  const rArc = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpArc, auditResult: audit02 });
  assert.equal(rArc.ok, false);
  assert.equal(rArc.primaryCheck.liveArcCountOnNet, 1);
  assert.equal(rArc.boardSummaryCheck.ok, false);

  // Case-03 pad shift, parent ID mismatch, duplicate pad, and mm-as-mil unit error
  const audit03 = auditProject(path.join(REPO_ROOT, 'examples', CASE_SPECS['03'].folder));
  const base03 = buildSyntheticDumpFixture('03');

  const dumpShift = structuredClone(base03);
  dumpShift.pads.find((p) => p.designator === 'C3' && p.padNumber === '1').x += 4; // 0.1016 mm
  const rShift = compareCaseMeasurement({ spec: CASE_SPECS['03'], dump: dumpShift, auditResult: audit03 });
  assert.equal(rShift.ok, false);
  assert.equal(rShift.primaryCheck.ok, false);

  const dumpWrongParent = structuredClone(base03);
  const u3Comp = dumpWrongParent.components.find((c) => c.designator === 'U3');
  const oldU3Id = u3Comp.primitiveId;
  u3Comp.primitiveId = 'wrong-u3-id';
  for (const p of dumpWrongParent.pads) {
    if (p.parentComponentPrimitiveId === oldU3Id) p.parentComponentPrimitiveId = 'wrong-u3-id';
  }
  const rParent = compareCaseMeasurement({ spec: CASE_SPECS['03'], dump: dumpWrongParent, auditResult: audit03 });
  assert.equal(rParent.ok, false);
  assert.equal(rParent.primaryCheck.markers[0].componentPrimitiveId.match, false);

  const dumpDupPad = structuredClone(base03);
  const origP4 = dumpDupPad.pads.find((p) => p.designator === 'U3' && p.padNumber === '4');
  dumpDupPad.pads.push({ ...origP4, primitiveId: 'dup-p4' });
  const rDup = compareCaseMeasurement({ spec: CASE_SPECS['03'], dump: dumpDupPad, auditResult: audit03 });
  assert.equal(rDup.ok, false);
  assert.equal(rDup.primaryCheck.ok, false);

  // Scale all coordinates to mm while still declaring unit: 'mil' -> unitSanity must catch it.
  const dumpMmAsMil = structuredClone(base03);
  for (const p of dumpMmAsMil.pads) {
    p.x *= MIL_TO_MM;
    p.y *= MIL_TO_MM;
  }
  const rUnit = compareCaseMeasurement({ spec: CASE_SPECS['03'], dump: dumpMmAsMil, auditResult: audit03 });
  assert.equal(rUnit.ok, false);
  assert.equal(rUnit.unitSanity.ok, false);
});

test('validateLiveDump rejects forged sources, non-finite numbers, bad widths, and duplicate IDs', () => {
  const base = buildSyntheticDumpFixture('02');
  assert.throws(() => validateLiveDump({ ...base, source: 'hsg_offline' }, 'Case-02'), /source/);
  assert.throws(() => validateLiveDump({ ...base, unit: 'mm' }, 'Case-02'), /unit/);
  assert.throws(() => validateLiveDump({ ...base, lines: [{ ...base.lines[0], lineWidth: 0 }] }, 'Case-02'), /non-positive/);
  assert.throws(() => validateLiveDump({ ...base, lines: [{ ...base.lines[0], startX: Number.NaN }] }, 'Case-02'), /finite/);
  assert.throws(
    () => validateLiveDump({ ...base, lines: [base.lines[0], { ...base.lines[0] }] }, 'Case-02'),
    /duplicate primitiveId/,
  );
  assert.throws(
    () => validateLiveDump({ ...base, pads: [{ ...base.pads[0], parentComponentPrimitiveId: 'ghost' }] }, 'Case-02'),
    /unknown parent/,
  );
});

test('single non-target 0.000254mm micro-segment preserves strictBoardParity=false while passing target M4', () => {
  const MICRO_ID = '9fc03f4a8f7c0b06';
  const MICRO_TRACK = {
    id: MICRO_ID,
    net: 'I2C_SDA',
    layerId: 1,
    startXMil: 1354.9966,
    startYMil: -257.6493,
    endXMil: 1354.9966,
    endYMil: -257.6393,
    widthMil: 10,
    widthMm: 0.254,
    lengthMil: 0.01,
    lengthMm: 0.0003,
  };
  const injectTrack = (auditObj, track) => {
    const cloned = structuredClone(auditObj);
    const netObj = cloned.hsg.nets[track.net];
    netObj.tracks.push(track);
    const listObj = cloned.hsg.netList.find((n) => n.name === track.net);
    if (listObj && listObj.tracks !== netObj.tracks && !listObj.tracks.some((t) => t.id === track.id)) {
      listObj.tracks.push(track);
    }
    cloned.hsg.summary.pcbTrackCount += 1;
    return cloned;
  };
  const baseAudit02 = auditProject(path.join(REPO_ROOT, 'examples', CASE_SPECS['02'].folder));
  const audit02 = injectTrack(baseAudit02, MICRO_TRACK);
  const dumpMicro = buildSyntheticDumpFixture('02');
  assert.equal(
    dumpMicro.lines.some((l) => l.primitiveId === MICRO_ID),
    false,
    'Normalized Case-02 fixture should no longer contain the degenerate 0.01mil micro-segment',
  );

  // 1. Without get() probe (existing raw dump compatibility)
  const rNoProbe = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpMicro, auditResult: audit02 });
  assert.equal(rNoProbe.ok, true);
  assert.equal(rNoProbe.targetChecksOk, true);
  assert.equal(rNoProbe.strictBoardParity, false);
  assert.equal(rNoProbe.hasUnconfirmedDiscrepancies, true);
  assert.equal(rNoProbe.boardSummaryCheck.ok, false);
  assert.equal(rNoProbe.boardSummaryCheck.strictBoardParity, false);
  assert.equal(rNoProbe.boardSummaryCheck.onlyNonTargetMicroSegmentDiff, true);
  assert.equal(rNoProbe.boardSummaryCheck.microSegmentThresholdMm, MICRO_SEGMENT_MAX_LENGTH_MM);

  const sda = rNoProbe.perNetStats.find((n) => n.net === 'I2C_SDA');
  assert.equal(sda.liveSegmentCount, 5);
  assert.equal(sda.hsgSegmentCount, 6);
  assert.equal(sda.idDiff.exactMatch, false);
  assert.deepEqual(sda.idDiff.extraInOther, [MICRO_ID]);
  assert.equal(sda.strictParityOk, false);
  assert.equal(sda.ok, false);
  assert.equal(sda.metricsWithinThreshold, true);
  assert.equal(sda.nonBlockingForTargetM4, true);
  assert.equal(sda.rawDiscrepancy.length, 1);
  assert.equal(sda.rawDiscrepancy[0].primitiveId, MICRO_ID);
  assert.equal(sda.rawDiscrepancy[0].lengthMil, 0.01);
  assert.equal(sda.rawDiscrepancy[0].lengthMm, 0.000254);
  assert.equal(sda.rawDiscrepancy[0].originStatus, 'unconfirmed_no_get_probe');

  // 2. Probe confirms absent from getAllPrimitiveId and get(id)
  const rAbsent = compareCaseMeasurement({
    spec: CASE_SPECS['02'],
    dump: dumpMicro,
    auditResult: audit02,
    diagnosticLineProbes: {
      probes: [{ primitiveId: MICRO_ID, inGetAllPrimitiveId: false, getReturned: false, error: null, primitive: null }],
    },
  });
  assert.equal(rAbsent.ok, true);
  assert.equal(rAbsent.strictBoardParity, false);
  assert.equal(
    rAbsent.boardSummaryCheck.discrepancyDiagnostics[0].originStatus,
    'unconfirmed_absent_from_getAll_getAllPrimitiveId_and_get',
  );

  // 3. Probe returns live 0.01mil I2C_SDA primitive omitted by getAll()
  const rReturned = compareCaseMeasurement({
    spec: CASE_SPECS['02'],
    dump: dumpMicro,
    auditResult: audit02,
    diagnosticLineProbes: {
      probes: [
        {
          primitiveId: MICRO_ID,
          inGetAllPrimitiveId: true,
          getReturned: true,
          error: null,
          primitive: {
            primitiveId: MICRO_ID,
            net: 'I2C_SDA',
            layerId: 1,
            startX: 1354.9966,
            startY: -257.6493,
            endX: 1354.9966,
            endY: -257.6393,
            lineWidth: 10,
          },
        },
      ],
    },
  });
  assert.equal(rReturned.ok, true);
  assert.equal(rReturned.strictBoardParity, false);
  assert.equal(
    rReturned.boardSummaryCheck.discrepancyDiagnostics[0].originStatus,
    'returned_by_get_omitted_by_getAll',
  );

  // 4. Probe returning non-micro length or target net VBUS MUST fail target acceptance
  const rProbeNonMicro = compareCaseMeasurement({
    spec: CASE_SPECS['02'],
    dump: dumpMicro,
    auditResult: audit02,
    diagnosticLineProbes: {
      probes: [
        {
          primitiveId: MICRO_ID,
          inGetAllPrimitiveId: true,
          getReturned: true,
          error: null,
          primitive: {
            primitiveId: MICRO_ID,
            net: 'I2C_SDA',
            layerId: 1,
            startX: 1354,
            startY: -257,
            endX: 1355, // 1 mil = 0.0254 mm > 0.001 mm
            endY: -257,
            lineWidth: 10,
          },
        },
      ],
    },
  });
  assert.equal(rProbeNonMicro.ok, false);
  assert.equal(rProbeNonMicro.strictBoardParity, false);

  const rProbeTargetNet = compareCaseMeasurement({
    spec: CASE_SPECS['02'],
    dump: dumpMicro,
    auditResult: audit02,
    diagnosticLineProbes: {
      probes: [
        {
          primitiveId: MICRO_ID,
          inGetAllPrimitiveId: true,
          getReturned: true,
          error: null,
          primitive: {
            primitiveId: MICRO_ID,
            net: 'VBUS',
            layerId: 1,
            startX: 1354.9966,
            startY: -257.6493,
            endX: 1354.9966,
            endY: -257.6393,
            lineWidth: 10,
          },
        },
      ],
    },
  });
  assert.equal(rProbeTargetNet.ok, false);
  assert.equal(rProbeTargetNet.strictBoardParity, false);

  // 5. Non-micro segment missing on I2C_SDA MUST fail
  const dumpNonMicro = buildSyntheticDumpFixture('02');
  const realSdaIdx = dumpNonMicro.lines.findIndex((l) => l.primitiveId === 'b424521d25291a77');
  assert.ok(realSdaIdx >= 0);
  dumpNonMicro.lines.splice(realSdaIdx, 1);
  const rNonMicro = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpNonMicro, auditResult: audit02 });
  assert.equal(rNonMicro.ok, false);
  assert.equal(rNonMicro.strictBoardParity, false);
  assert.equal(rNonMicro.boardSummaryCheck.onlyNonTargetMicroSegmentDiff, false);

  // 6. Two micro-segments missing on I2C_SDA (even both <= 0.001mm) MUST fail
  const auditTwoMicro = injectTrack(audit02, {
    id: 'synth-micro-2',
    net: 'I2C_SDA',
    layerId: 1,
    startXMil: 1000,
    startYMil: -200,
    endXMil: 1000,
    endYMil: -199.99,
    widthMil: 10,
    widthMm: 0.254,
    lengthMil: 0.01,
    lengthMm: 0.0003,
  });
  const rTwoMicro = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpMicro, auditResult: auditTwoMicro });
  assert.equal(rTwoMicro.ok, false);
  assert.equal(rTwoMicro.strictBoardParity, false);

  // 7. Micro-segment missing on target net VBUS MUST fail
  const auditVbusMicro = injectTrack(audit02, {
    id: 'synth-vbus-micro',
    net: 'VBUS',
    layerId: 1,
    startXMil: 500,
    startYMil: -300,
    endXMil: 500,
    endYMil: -299.99,
    widthMil: 6,
    widthMm: 0.1524,
    lengthMil: 0.01,
    lengthMm: 0.0003,
  });
  const rVbusMicro = compareCaseMeasurement({
    spec: CASE_SPECS['02'],
    dump: dumpMicro,
    auditResult: auditVbusMicro,
  });
  assert.equal(rVbusMicro.ok, false);
  assert.equal(rVbusMicro.primaryCheck.ok, false);
  assert.equal(rVbusMicro.strictBoardParity, false);

  // 8. Live-only copper line missing from HSG MUST fail
  const dumpLiveExtra = buildSyntheticDumpFixture('02');
  dumpLiveExtra.lines.push({
    primitiveId: 'live-only-1',
    primitiveType: 'LINE',
    net: 'I2C_SDA',
    layerId: 1,
    startX: 100,
    startY: -100,
    endX: 100,
    endY: -99.99,
    lineWidth: 10,
    locked: false,
  });
  const rLiveExtra = compareCaseMeasurement({ spec: CASE_SPECS['02'], dump: dumpLiveExtra, auditResult: audit02 });
  assert.equal(rLiveExtra.ok, false);
  assert.equal(rLiveExtra.strictBoardParity, false);
});

test('runM4Measurement manages temp copies, preserves examples, cleans up created sessions, and fails closed', () => {
  const before02 = computeProjectDigest(path.join(REPO_ROOT, 'examples', CASE_SPECS['02'].folder));
  const before03 = computeProjectDigest(path.join(REPO_ROOT, 'examples', CASE_SPECS['03'].folder));
  const openedDirs = [];
  const closedSessions = [];
  const invokeCalls = [];
  const sidToCase = new Map();
  let seq = 0;

  const makeMockRunner = ({
    failInvoke = false,
    omitMicro02 = false,
    leakSession = false,
    historicalClosed = false,
    mixedStatus = false,
    failClose = false,
    failSessionList = false,
  } = {}) => ({
    open: (dir, headless) => {
      assert.equal(headless, true);
      openedDirs.push(dir);
      const sid = `cli-m4-${++seq}`;
      sidToCase.set(sid, dir.includes('cg-m4-02-') ? '02' : '03');
      return { ok: true, value: { sessionId: sid, renderId: seq, path: dir, headless: true } };
    },
    invoke: (sid, code) => {
      invokeCalls.push({ sid, isProbe: code.includes('diagnosticOnly: true') });
      if (failInvoke) return { ok: false, error: { code: 'TEST_FAIL', message: 'invoke boom' } };
      if (code.includes('diagnosticOnly: true')) {
        return {
          ok: true,
          value: {
            schemaVersion: 1,
            diagnosticOnly: true,
            capturedAt: '2026-12-20T00:00:00.000Z',
            probes: [
              {
                primitiveId: '9fc03f4a8f7c0b06',
                inGetAllPrimitiveId: false,
                getReturned: false,
                error: null,
                primitive: null,
              },
            ],
          },
        };
      }
      const dump = buildSyntheticDumpFixture(sidToCase.get(sid));
      if (omitMicro02 && sidToCase.get(sid) === '02') {
        const idx = dump.lines.findIndex((l) => l.primitiveId === '9fc03f4a8f7c0b06');
        if (idx >= 0) dump.lines.splice(idx, 1);
      }
      return { ok: true, value: dump };
    },
    closeSession: (sid, destroy) => {
      assert.equal(destroy, true);
      closedSessions.push(sid);
      if (failClose) return { ok: false, error: { code: 'CLOSE_ERR', message: 'close failed' } };
      return { ok: true, value: { sessionId: sid, status: 'closed' } };
    },
    sessionList: () => {
      if (failSessionList) return { ok: false, error: { code: 'LIST_ERR', message: 'bridge down' } };
      const list = [{ sessionId: 'user-gui-1', origin: 'user', status: 'open', headless: false }];
      if (historicalClosed) {
        for (const sid of closedSessions) {
          list.push({ sessionId: sid, origin: 'cli', status: 'closed', headless: true });
        }
      }
      if (mixedStatus) {
        list.push({ sessionId: closedSessions[0], origin: 'cli', status: 'closed', headless: true });
        list.push({ sessionId: closedSessions[1], origin: 'cli', status: 'open', headless: true });
      }
      if (leakSession) {
        list.push({ sessionId: closedSessions[0], origin: 'cli', status: 'open', headless: true });
      }
      return { ok: true, value: list };
    },
  });

  const tmpDumpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-m4-test-dumps-'));
  const tmpMicroRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-m4-test-repo-'));
  try {
    // 1. Normalized real repo fixtures achieve strictBoardParity=true with zero probes needed.
    const strictReport = runM4Measurement({
      runner: makeMockRunner({ historicalClosed: true }),
      dumpDir: tmpDumpDir,
    });
    assert.equal(strictReport.ok, true);
    assert.equal(strictReport.strictBoardParity, true);
    assert.equal(strictReport.hasUnconfirmedDiscrepancies, false);
    assert.equal(strictReport.cases[0].strictBoardParity, true);
    assert.equal(strictReport.cases[1].strictBoardParity, true);
    assert.equal(invokeCalls.filter((c) => c.isProbe).length, 0, 'No probe needed when strict parity holds');

    // 2. Temp fixture repo with re-injected 0.01mil micro-segment verifies automatic get(id) probe & strictBoardParity=false.
    for (const folder of [CASE_SPECS['02'].folder, CASE_SPECS['03'].folder]) {
      copyFixtureDir(path.join(REPO_ROOT, 'examples', folder), path.join(tmpMicroRepo, 'examples', folder));
    }
    const microPcbPath = path.join(tmpMicroRepo, 'examples', CASE_SPECS['02'].folder, 'pcb', 'pcb1.epcb2');
    const rawMicroPcb = fs.readFileSync(microPcbPath, 'utf8');
    const eol = rawMicroPcb.includes('\r\n') ? '\r\n' : '\n';
    const anchor =
      '{"type":"LINE","ticket":2592,"id":"77624796c8ba4284"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1457.6463,"startY":-257.6493,"endX":1354.9966,"endY":-257.6493,"width":10,"locked":false,"zIndex":-1}|';
    const microRec =
      '{"type":"LINE","ticket":2593,"id":"9fc03f4a8f7c0b06"}||{"partitionId":"","groupId":0,"netName":"I2C_SDA","layerId":1,"startX":1354.9966,"startY":-257.6493,"endX":1354.9966,"endY":-257.6393,"width":10,"locked":false,"zIndex":-1}|';
    assert.ok(rawMicroPcb.includes(anchor));
    fs.writeFileSync(microPcbPath, rawMicroPcb.replace(anchor, anchor + eol + microRec), 'utf8');

    closedSessions.length = 0;
    invokeCalls.length = 0;
    openedDirs.length = 0;
    // Historical status=closed entries in sessionList MUST NOT fail cleanup, and MUST still be recorded.
    const okReport = runM4Measurement({
      repoRoot: tmpMicroRepo,
      runner: makeMockRunner({ historicalClosed: true, omitMicro02: true }),
      dumpDir: tmpDumpDir,
    });
    assert.equal(okReport.ok, true);
    assert.equal(okReport.strictBoardParity, false);
    assert.equal(okReport.hasUnconfirmedDiscrepancies, true);
    assert.equal(okReport.cases[0].strictBoardParity, false);
    assert.equal(okReport.cases[1].strictBoardParity, true);
    assert.equal(okReport.sessionCleanup.ok, true);
    assert.equal(okReport.sessionCleanup.userSessionsUntouched, 1);
    assert.deepEqual(okReport.sessionCleanup.remainingCreatedSessionIds, []);
    assert.deepEqual(okReport.sessionCleanup.closedHistoricalSessionIds, ['cli-m4-3', 'cli-m4-4']);
    assert.deepEqual(closedSessions, ['cli-m4-3', 'cli-m4-4']);
    assert.equal(invokeCalls.filter((c) => c.isProbe).length, 1, 'Expected automatic get(id) probe only for Case-02');
    for (const dir of openedDirs) {
      assert.ok(!dir.startsWith(path.join(REPO_ROOT, 'examples')), 'Must never open examples/ directly');
      assert.equal(fs.existsSync(dir), false, 'Temp working copy must be removed');
    }
    assert.equal(fs.existsSync(path.join(tmpDumpDir, 'case02.dump.json')), true);
    assert.equal(fs.existsSync(path.join(tmpDumpDir, 'case02.probes.json')), true);
    assert.equal(fs.existsSync(path.join(tmpDumpDir, 'case03.dump.json')), true);

    assert.deepEqual(computeProjectDigest(path.join(REPO_ROOT, 'examples', CASE_SPECS['02'].folder)), before02);
    assert.deepEqual(computeProjectDigest(path.join(REPO_ROOT, 'examples', CASE_SPECS['03'].folder)), before03);

    // Mixed closed + open status -> only open session counts as remaining, overall fails.
    closedSessions.length = 0;
    const mixedReport = runM4Measurement({ runner: makeMockRunner({ mixedStatus: true }) });
    assert.equal(mixedReport.ok, false);
    assert.equal(mixedReport.sessionCleanup.ok, false);
    assert.deepEqual(mixedReport.sessionCleanup.closedHistoricalSessionIds, [closedSessions[0]]);
    assert.deepEqual(mixedReport.sessionCleanup.remainingCreatedSessionIds, [closedSessions[1]]);

    // closeSession failure fails closed even if sessionList claims closed.
    closedSessions.length = 0;
    const failCloseReport = runM4Measurement({
      runner: makeMockRunner({ historicalClosed: true, failClose: true }),
      cases: ['02'],
    });
    assert.equal(failCloseReport.ok, false);
    assert.equal(failCloseReport.sessionCleanup.ok, false);
    assert.equal(failCloseReport.sessionCleanup.allClosedOk, false);

    // dump-only mode
    closedSessions.length = 0;
    const dumpOnlyReport = runM4Measurement({
      runner: makeMockRunner(),
      dumpOnly: true,
      cases: ['02'],
    });
    assert.equal(dumpOnlyReport.ok, true);
    assert.equal(dumpOnlyReport.mode, 'dump_only');
    assert.equal(dumpOnlyReport.strictBoardParity, null);
    assert.equal(closedSessions.length, 1);

    // invoke failure still closes session and records cleanup
    closedSessions.length = 0;
    const failInvReport = runM4Measurement({ runner: makeMockRunner({ failInvoke: true }), cases: ['02'] });
    assert.equal(failInvReport.ok, false);
    assert.equal(closedSessions.length, 1);
    assert.equal(failInvReport.sessionCleanup.ok, true);

    // leaked open session fails overall report
    closedSessions.length = 0;
    const leakReport = runM4Measurement({ runner: makeMockRunner({ leakSession: true }), cases: ['02'] });
    assert.equal(leakReport.ok, false);
    assert.equal(leakReport.sessionCleanup.ok, false);
    assert.equal(leakReport.sessionCleanup.remainingCreatedSessionIds.length, 1);

    // sessionList failure fails closed
    closedSessions.length = 0;
    const listFailReport = runM4Measurement({ runner: makeMockRunner({ failSessionList: true }), cases: ['02'] });
    assert.equal(listFailReport.ok, false);
    assert.equal(listFailReport.sessionCleanup.ok, false);
  } finally {
    fs.rmSync(tmpDumpDir, { recursive: true, force: true });
    fs.rmSync(tmpMicroRepo, { recursive: true, force: true });
  }
});

test('CLI supports --help and --from-dump offline JSON output with accurate exit codes', () => {
  const help = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--from-dump/);
  assert.match(help.stdout, /--probe-line-ids/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-m4-cli-'));
  try {
    const d02 = buildSyntheticDumpFixture('02');
    const d03 = buildSyntheticDumpFixture('03');
    // Normalized Case-02 and Case-03 fixtures achieve strictBoardParity=true via CLI --from-dump.
    fs.writeFileSync(path.join(tmpDir, 'case02.dump.json'), JSON.stringify(d02), 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'case03.dump.json'), JSON.stringify(d03), 'utf8');

    const pass = spawnSync(process.execPath, [SCRIPT_PATH, '--from-dump', tmpDir, '--json'], { encoding: 'utf8' });
    assert.equal(pass.status, 0, pass.stderr);
    const parsedPass = JSON.parse(pass.stdout);
    assert.equal(parsedPass.ok, true);
    assert.equal(parsedPass.mode, 'from_dump');
    assert.equal(parsedPass.strictBoardParity, true);
    assert.equal(parsedPass.hasUnconfirmedDiscrepancies, false);
    assert.equal(parsedPass.cases[0].boardSummaryCheck.strictBoardParity, true);
    assert.equal(parsedPass.cases[0].perNetStats.find((n) => n.net === 'I2C_SDA').ok, true);
    assert.equal(parsedPass.cases.length, 2);

    // Non-micro segment missing on I2C_SDA MUST exit 1.
    const d02Bad = structuredClone(d02);
    const sdaIdx = d02Bad.lines.findIndex((l) => l.primitiveId === 'b424521d25291a77');
    d02Bad.lines.splice(sdaIdx, 1);
    fs.writeFileSync(path.join(tmpDir, 'case02.dump.json'), JSON.stringify(d02Bad), 'utf8');
    const fail = spawnSync(process.execPath, [SCRIPT_PATH, '--from-dump', tmpDir, '--json'], { encoding: 'utf8' });
    assert.equal(fail.status, 1);
    const parsedFail = JSON.parse(fail.stdout);
    assert.equal(parsedFail.ok, false);
    assert.equal(parsedFail.strictBoardParity, false);
    assert.equal(parsedFail.cases[0].ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
