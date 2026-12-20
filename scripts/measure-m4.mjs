import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { auditProject } from '../src/auditor/auditor.ts';
import { LcedaRunner } from '../src/bridge/lceda-runner.ts';
import { getBoardTarget, liveBoardGuard } from '../src/fixer/board-target.ts';
import { computeProjectDigest } from '../src/fixer/snapshot.ts';
import { copyProjectToEmptyDir } from '../src/fixer/working-copy.ts';
import {
  getNetTraceWidthStats,
  getPadDistance,
  resolveEprj3Project,
} from '../src/parser/hsg-builder.ts';

export const MIL_TO_MM = 0.0254;
export const DEFAULT_THRESHOLD_MM = 0.1;
export const MICRO_SEGMENT_MAX_LENGTH_MM = 0.001;
export const MAX_NON_TARGET_MICRO_SEGMENTS = 1;
export const DUMP_SCHEMA_VERSION = 1;

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_OUT_PATH = path.join('tmp', 'm4-measurement.json');

export const CASE_SPECS = {
  '02': {
    key: '02',
    id: 'Case-02',
    dumpFileName: 'case02.dump.json',
    folder: '02_typec_i2c_power_track',
    primaryFindingCode: 'PCB_TRACE_CURRENT_UNDERSIZE',
    primaryNet: 'VBUS',
    expectedCurrentA: 1.5,
    tempRiseC: 10,
    copperOz: 1,
    unitSanityPair: {
      label: 'U3.4 <-> U3.5',
      from: { designator: 'U3', padNumber: '4' },
      to: { designator: 'U3', padNumber: '5' },
      minMm: 0.3,
      maxMm: 1.5,
    },
    sampleTrackQuotas: [
      { net: 'VCC_3V3', count: 4 },
      { net: 'GND', layerId: 1, count: 2 },
      { net: 'GND', layerId: 2, count: 2 },
      { net: 'I2C_SCL', count: 2 },
      { net: 'I2C_SDA', count: 2 },
    ],
    samplePads: [
      { designator: 'J1', padNumber: 'A4B9' },
      { designator: 'J1', padNumber: 'B4A9' },
      { designator: 'J1', padNumber: 'A5' },
      { designator: 'J1', padNumber: 'B5' },
      { designator: 'J2', padNumber: '1' },
      { designator: 'J2', padNumber: '2' },
      { designator: 'U1', padNumber: '3' },
      { designator: 'U3', padNumber: '4' },
      { designator: 'U3', padNumber: '5' },
      { designator: 'C4', padNumber: '1' },
    ],
    distancePairs: [
      {
        label: 'U3.4 <-> C4.1',
        from: { designator: 'U3', padNumber: '4' },
        to: { designator: 'C4', padNumber: '1' },
        net: 'VCC_3V3',
        role: 'extra_check',
      },
      {
        label: 'J1.A4B9 <-> U1.3',
        from: { designator: 'J1', padNumber: 'A4B9' },
        to: { designator: 'U1', padNumber: '3' },
        net: 'VBUS',
        role: 'extra_check',
      },
    ],
    checkAllVias: false,
  },
  '03': {
    key: '03',
    id: 'Case-03',
    dumpFileName: 'case03.dump.json',
    folder: '03_level_mismatch_decoupling',
    primaryFindingCode: 'PCB_DECOUPLING_TOO_FAR',
    primaryPair: {
      from: { designator: 'U3', padNumber: '4' },
      to: { designator: 'C3', padNumber: '1' },
      net: 'VDD_3V3',
      maxDecouplingMm: 10,
    },
    unitSanityPair: {
      label: 'U3.4 <-> U3.5',
      from: { designator: 'U3', padNumber: '4' },
      to: { designator: 'U3', padNumber: '5' },
      minMm: 0.3,
      maxMm: 1.5,
    },
    sampleTrackQuotas: [
      { net: 'VDD_3V3', layerId: 1, count: 2 },
      { net: 'VDD_3V3', layerId: 2, count: 2 },
      { net: 'VCC_5V', count: 4 },
      { net: 'VIN_RAW_5V', count: 2 },
      { net: 'GND', count: 2 },
    ],
    samplePads: [
      { designator: 'U3', padNumber: '4' },
      { designator: 'C3', padNumber: '1' },
      { designator: 'C3', padNumber: '2' },
      { designator: 'U3', padNumber: '5' },
      { designator: 'U3', padNumber: '7' },
      { designator: 'U3', padNumber: '30' },
      { designator: 'U3', padNumber: '31' },
      { designator: 'Q1', padNumber: '2' },
      { designator: 'Q1', padNumber: '3' },
      { designator: 'U2', padNumber: '16' },
    ],
    distancePairs: [
      {
        label: 'U3.4 <-> C3.1',
        from: { designator: 'U3', padNumber: '4' },
        to: { designator: 'C3', padNumber: '1' },
        net: 'VDD_3V3',
        role: 'primary_decoupling',
      },
      {
        label: 'U3.4 <-> U3.5',
        from: { designator: 'U3', padNumber: '4' },
        to: { designator: 'U3', padNumber: '5' },
        net: null,
        role: 'pitch_sanity',
      },
      {
        label: 'C3.1 <-> C3.2',
        from: { designator: 'C3', padNumber: '1' },
        to: { designator: 'C3', padNumber: '2' },
        net: null,
        role: 'cap_pad_spacing',
      },
      {
        label: 'U1.2 <-> C3.1',
        from: { designator: 'U1', padNumber: '2' },
        to: { designator: 'C3', padNumber: '1' },
        net: 'VDD_3V3',
        role: 'extra_check',
      },
    ],
    checkAllVias: true,
  },
};

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function round6(n) {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function compareCodeUnit(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function milToMm(mil) {
  return mil * MIL_TO_MM;
}

export function isCopperLayerId(layerId) {
  return layerId === 1 || layerId === 2 || (layerId >= 15 && layerId <= 44);
}

export function independentDistance(a, b) {
  const dxMil = b.x - a.x;
  const dyMil = b.y - a.y;
  const distanceMil = Math.hypot(dxMil, dyMil);
  return {
    dxMil,
    dyMil,
    dxMm: milToMm(dxMil),
    dyMm: milToMm(dyMil),
    distanceMil,
    distanceMm: milToMm(distanceMil),
  };
}

export function independentLineMetrics(line) {
  const dxMil = line.endX - line.startX;
  const dyMil = line.endY - line.startY;
  const lengthMil = Math.hypot(dxMil, dyMil);
  const midXMil = (line.startX + line.endX) / 2;
  const midYMil = (line.startY + line.endY) / 2;
  return {
    lengthMil,
    lengthMm: milToMm(lengthMil),
    midXMil,
    midYMil,
    midXMm: milToMm(midXMil),
    midYMm: milToMm(midYMil),
    widthMil: line.lineWidth,
    widthMm: milToMm(line.lineWidth),
  };
}

export function independentIpc2221OuterWidthMil(currentAmps, tempRiseC = 10, copperOz = 1) {
  if (!Number.isFinite(currentAmps) || currentAmps <= 0) {
    throw new Error(`Invalid IPC-2221 currentAmps: ${String(currentAmps)}`);
  }
  const k = 0.048;
  const b = 0.44;
  const c = 0.725;
  const thicknessMil = copperOz * 1.378;
  const areaMil2 = Math.pow(currentAmps / (k * Math.pow(tempRiseC, b)), 1 / c);
  return areaMil2 / thicknessMil;
}

/**
 * Build the read-only JavaScript snippet executed inside a headless JLCEDA Pro CLI session.
 * Verified against `lceda-pro 4.1.123.0 doc api`:
 *   - PCB_PrimitiveLine.getAll / getAllPrimitiveId / get / IPCB_PrimitiveLine.getState_*
 *   - PCB_PrimitiveArc.getAll / IPCB_PrimitiveArc.getState_*
 *   - PCB_PrimitiveVia.getAll / IPCB_PrimitiveVia.getState_*
 *   - PCB_PrimitiveComponent.getAll / getAllPinsByPrimitiveId / IPCB_PrimitiveComponent.getState_*
 *   - IPCB_PrimitiveComponentPad & IPCB_PrimitivePad.getState_*
 *   - SYS_Unit.getFrontendDataUnit / SYS_Environment.getEditorCurrentVersion
 */
export function buildLivePcbDumpCode(target, caseMeta = {}) {
  const metaJson = JSON.stringify({
    caseId: caseMeta.caseId ?? null,
    caseKey: caseMeta.caseKey ?? null,
    schemaVersion: DUMP_SCHEMA_VERSION,
  });

  return `
const meta = ${metaJson};
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('m4-' + Math.random(), ms, r));

const requireFn = (obj, method, label) => {
  if (!obj || typeof obj[method] !== 'function') {
    throw new Error('Missing required live EDA API: ' + label + '.' + method);
  }
};
const requireFinite = (value, label) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Expected finite number for ' + label + ', got ' + JSON.stringify(value));
  }
  return value;
};
const requireNonEmptyString = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Expected non-empty string for ' + label + ', got ' + JSON.stringify(value));
  }
  return value.trim();
};

let projInfo = null;
for (let i = 0; i < 30; i++) {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && typeof cur.uuid === 'string' && cur.uuid.trim()) {
    if ((await eda.dmt_Project.waitForReady(cur.uuid, 30000)) !== true) {
      throw new Error('Project not ready');
    }
    projInfo = cur;
    break;
  }
  await sleep(1000);
}
if (!projInfo || typeof projInfo.uuid !== 'string' || !projInfo.uuid.trim()) {
  throw new Error('Timed out waiting for project in live M4 measurement session');
}

const confirmCurrentProject = async (stage) => {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (!cur || cur.uuid !== projInfo.uuid) {
    throw new Error('Active project changed during ' + stage);
  }
};

${liveBoardGuard(target)}
if (typeof pcbUuid !== 'string' || !pcbUuid.trim() || pcbUuid !== expected.pcb) {
  throw new Error('Invalid or mismatched PCB UUID');
}

const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (typeof pcbTab !== 'string' || !pcbTab.trim()) {
  throw new Error('PCB failed to open (invalid tabId for ' + pcbUuid + ')');
}
if ((await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000)) !== true) {
  throw new Error('PCB document not ready: ' + pcbTab);
}
if ((await eda.dmt_EditorControl.activateDocument(pcbTab)) === false) {
  throw new Error('PCB tab failed to activate: ' + pcbTab);
}
await confirmCurrentProject('live PCB open');

requireFn(eda.pcb_PrimitiveLine, 'getAll', 'eda.pcb_PrimitiveLine');
requireFn(eda.pcb_PrimitiveArc, 'getAll', 'eda.pcb_PrimitiveArc');
requireFn(eda.pcb_PrimitiveVia, 'getAll', 'eda.pcb_PrimitiveVia');
requireFn(eda.pcb_PrimitiveComponent, 'getAll', 'eda.pcb_PrimitiveComponent');
requireFn(eda.pcb_PrimitiveComponent, 'getAllPinsByPrimitiveId', 'eda.pcb_PrimitiveComponent');

const editorVersion =
  eda.sys_Environment && typeof eda.sys_Environment.getEditorCurrentVersion === 'function'
    ? eda.sys_Environment.getEditorCurrentVersion()
    : null;
const isClient =
  eda.sys_Environment && typeof eda.sys_Environment.isClient === 'function'
    ? eda.sys_Environment.isClient()
    : null;
const frontendUnit =
  eda.sys_Unit && typeof eda.sys_Unit.getFrontendDataUnit === 'function'
    ? await eda.sys_Unit.getFrontendDataUnit()
    : null;

const rawLines = await eda.pcb_PrimitiveLine.getAll();
if (!Array.isArray(rawLines)) throw new Error('pcb_PrimitiveLine.getAll did not return an array');
const lines = rawLines.map((line, idx) => {
  const ctx = 'line[' + idx + ']';
  requireFn(line, 'getState_PrimitiveId', ctx);
  requireFn(line, 'getState_Net', ctx);
  requireFn(line, 'getState_Layer', ctx);
  requireFn(line, 'getState_StartX', ctx);
  requireFn(line, 'getState_StartY', ctx);
  requireFn(line, 'getState_EndX', ctx);
  requireFn(line, 'getState_EndY', ctx);
  requireFn(line, 'getState_LineWidth', ctx);
  const primitiveId = requireNonEmptyString(String(line.getState_PrimitiveId() ?? ''), ctx + '.primitiveId');
  return {
    primitiveId,
    primitiveType: typeof line.getState_PrimitiveType === 'function' ? String(line.getState_PrimitiveType() ?? '') : null,
    net: String(line.getState_Net() ?? '').trim(),
    layerId: requireFinite(line.getState_Layer(), ctx + '.layerId'),
    startX: requireFinite(line.getState_StartX(), ctx + '.startX'),
    startY: requireFinite(line.getState_StartY(), ctx + '.startY'),
    endX: requireFinite(line.getState_EndX(), ctx + '.endX'),
    endY: requireFinite(line.getState_EndY(), ctx + '.endY'),
    lineWidth: requireFinite(line.getState_LineWidth(), ctx + '.lineWidth'),
    locked: typeof line.getState_PrimitiveLock === 'function' ? Boolean(line.getState_PrimitiveLock()) : null,
  };
});

// Purely native cross-check comparing getAll() IDs against getAllPrimitiveId() (does not alter dump.lines).
let linePrimitiveIdsCheck = null;
const serializeProbeLine = (obj) => {
  if (!obj) return null;
  return {
    primitiveId: typeof obj.getState_PrimitiveId === 'function' ? String(obj.getState_PrimitiveId() ?? '') : null,
    net: typeof obj.getState_Net === 'function' ? String(obj.getState_Net() ?? '').trim() : null,
    layerId: typeof obj.getState_Layer === 'function' ? obj.getState_Layer() : null,
    startX: typeof obj.getState_StartX === 'function' ? obj.getState_StartX() : null,
    startY: typeof obj.getState_StartY === 'function' ? obj.getState_StartY() : null,
    endX: typeof obj.getState_EndX === 'function' ? obj.getState_EndX() : null,
    endY: typeof obj.getState_EndY === 'function' ? obj.getState_EndY() : null,
    lineWidth: typeof obj.getState_LineWidth === 'function' ? obj.getState_LineWidth() : null,
    locked: typeof obj.getState_PrimitiveLock === 'function' ? Boolean(obj.getState_PrimitiveLock()) : null,
  };
};
if (typeof eda.pcb_PrimitiveLine.getAllPrimitiveId === 'function') {
  try {
    const rawIds = await eda.pcb_PrimitiveLine.getAllPrimitiveId();
    if (!Array.isArray(rawIds)) {
      linePrimitiveIdsCheck = { available: true, ok: false, error: 'getAllPrimitiveId did not return an array' };
    } else {
      const getAllSet = new Set(lines.map((l) => l.primitiveId));
      const idList = rawIds.map((id) => String(id ?? '').trim()).filter(Boolean);
      const idSet = new Set(idList);
      const extraIdsInGetAllPrimitiveId = [...idSet].filter((id) => !getAllSet.has(id)).sort();
      const missingIdsInGetAllPrimitiveId = [...getAllSet].filter((id) => !idSet.has(id)).sort();
      const extraIdProbes = [];
      if (typeof eda.pcb_PrimitiveLine.get === 'function') {
        for (const id of extraIdsInGetAllPrimitiveId.slice(0, 50)) {
          try {
            const prim = await eda.pcb_PrimitiveLine.get(id);
            extraIdProbes.push({
              primitiveId: id,
              getReturned: Boolean(prim),
              error: null,
              primitive: serializeProbeLine(prim),
            });
          } catch (err) {
            extraIdProbes.push({
              primitiveId: id,
              getReturned: false,
              error: String((err && err.message) || err),
              primitive: null,
            });
          }
        }
      }
      linePrimitiveIdsCheck = {
        available: true,
        ok: true,
        getAllCount: getAllSet.size,
        getAllPrimitiveIdCount: idSet.size,
        extraIdsInGetAllPrimitiveId,
        missingIdsInGetAllPrimitiveId,
        extraIdProbes,
      };
    }
  } catch (err) {
    linePrimitiveIdsCheck = {
      available: true,
      ok: false,
      error: String((err && err.message) || err),
    };
  }
} else {
  linePrimitiveIdsCheck = { available: false, ok: false, error: 'Missing eda.pcb_PrimitiveLine.getAllPrimitiveId' };
}

const rawArcs = await eda.pcb_PrimitiveArc.getAll();
if (!Array.isArray(rawArcs)) throw new Error('pcb_PrimitiveArc.getAll did not return an array');
const arcs = rawArcs.map((arc, idx) => {
  const ctx = 'arc[' + idx + ']';
  requireFn(arc, 'getState_PrimitiveId', ctx);
  requireFn(arc, 'getState_Net', ctx);
  requireFn(arc, 'getState_Layer', ctx);
  requireFn(arc, 'getState_StartX', ctx);
  requireFn(arc, 'getState_StartY', ctx);
  requireFn(arc, 'getState_EndX', ctx);
  requireFn(arc, 'getState_EndY', ctx);
  requireFn(arc, 'getState_LineWidth', ctx);
  return {
    primitiveId: requireNonEmptyString(String(arc.getState_PrimitiveId() ?? ''), ctx + '.primitiveId'),
    net: String(arc.getState_Net() ?? '').trim(),
    layerId: requireFinite(arc.getState_Layer(), ctx + '.layerId'),
    startX: requireFinite(arc.getState_StartX(), ctx + '.startX'),
    startY: requireFinite(arc.getState_StartY(), ctx + '.startY'),
    endX: requireFinite(arc.getState_EndX(), ctx + '.endX'),
    endY: requireFinite(arc.getState_EndY(), ctx + '.endY'),
    arcAngle: typeof arc.getState_ArcAngle === 'function' ? requireFinite(arc.getState_ArcAngle(), ctx + '.arcAngle') : null,
    lineWidth: requireFinite(arc.getState_LineWidth(), ctx + '.lineWidth'),
    locked: typeof arc.getState_PrimitiveLock === 'function' ? Boolean(arc.getState_PrimitiveLock()) : null,
  };
});

const rawVias = await eda.pcb_PrimitiveVia.getAll();
if (!Array.isArray(rawVias)) throw new Error('pcb_PrimitiveVia.getAll did not return an array');
const vias = rawVias.map((via, idx) => {
  const ctx = 'via[' + idx + ']';
  requireFn(via, 'getState_PrimitiveId', ctx);
  requireFn(via, 'getState_Net', ctx);
  requireFn(via, 'getState_X', ctx);
  requireFn(via, 'getState_Y', ctx);
  requireFn(via, 'getState_HoleDiameter', ctx);
  requireFn(via, 'getState_Diameter', ctx);
  return {
    primitiveId: requireNonEmptyString(String(via.getState_PrimitiveId() ?? ''), ctx + '.primitiveId'),
    net: String(via.getState_Net() ?? '').trim(),
    x: requireFinite(via.getState_X(), ctx + '.x'),
    y: requireFinite(via.getState_Y(), ctx + '.y'),
    holeDiameter: requireFinite(via.getState_HoleDiameter(), ctx + '.holeDiameter'),
    viaDiameter: requireFinite(via.getState_Diameter(), ctx + '.viaDiameter'),
    locked: typeof via.getState_PrimitiveLock === 'function' ? Boolean(via.getState_PrimitiveLock()) : null,
  };
});

const rawComps = await eda.pcb_PrimitiveComponent.getAll();
if (!Array.isArray(rawComps)) throw new Error('pcb_PrimitiveComponent.getAll did not return an array');
const components = [];
const pads = [];
for (let i = 0; i < rawComps.length; i++) {
  const comp = rawComps[i];
  const ctx = 'component[' + i + ']';
  requireFn(comp, 'getState_PrimitiveId', ctx);
  requireFn(comp, 'getState_Designator', ctx);
  requireFn(comp, 'getState_Layer', ctx);
  requireFn(comp, 'getState_X', ctx);
  requireFn(comp, 'getState_Y', ctx);
  requireFn(comp, 'getState_Rotation', ctx);
  const compId = requireNonEmptyString(String(comp.getState_PrimitiveId() ?? ''), ctx + '.primitiveId');
  const designator = String(comp.getState_Designator() ?? '').trim();
  const uniqueId = typeof comp.getState_UniqueId === 'function' ? String(comp.getState_UniqueId() ?? '').trim() : null;
  const padSummaries = typeof comp.getState_Pads === 'function' ? comp.getState_Pads() : null;
  const compPins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(compId);
  if (!Array.isArray(compPins)) {
    throw new Error('getAllPinsByPrimitiveId did not return an array for ' + designator + ' (' + compId + ')');
  }

  components.push({
    primitiveId: compId,
    designator,
    uniqueId,
    layerId: requireFinite(comp.getState_Layer(), ctx + '.layerId'),
    x: requireFinite(comp.getState_X(), ctx + '.x'),
    y: requireFinite(comp.getState_Y(), ctx + '.y'),
    rotation: requireFinite(comp.getState_Rotation(), ctx + '.rotation'),
    locked: typeof comp.getState_PrimitiveLock === 'function' ? Boolean(comp.getState_PrimitiveLock()) : null,
    padCount: compPins.length,
    padSummaryCount: Array.isArray(padSummaries) ? padSummaries.length : null,
  });

  for (let j = 0; j < compPins.length; j++) {
    const pin = compPins[j];
    const pCtx = ctx + '.pad[' + j + ']';
    requireFn(pin, 'getState_PrimitiveId', pCtx);
    requireFn(pin, 'getState_ParentComponentPrimitiveId', pCtx);
    requireFn(pin, 'getState_PadNumber', pCtx);
    requireFn(pin, 'getState_Net', pCtx);
    requireFn(pin, 'getState_Layer', pCtx);
    requireFn(pin, 'getState_X', pCtx);
    requireFn(pin, 'getState_Y', pCtx);
    const parentId = requireNonEmptyString(String(pin.getState_ParentComponentPrimitiveId() ?? ''), pCtx + '.parentId');
    if (parentId !== compId) {
      throw new Error('Pad parent mismatch on ' + designator + ': expected ' + compId + ', got ' + parentId);
    }
    pads.push({
      primitiveId: requireNonEmptyString(String(pin.getState_PrimitiveId() ?? ''), pCtx + '.primitiveId'),
      parentComponentPrimitiveId: parentId,
      designator,
      padNumber: requireNonEmptyString(String(pin.getState_PadNumber() ?? ''), pCtx + '.padNumber'),
      net: String(pin.getState_Net() ?? '').trim(),
      layerId: requireFinite(pin.getState_Layer(), pCtx + '.layerId'),
      x: requireFinite(pin.getState_X(), pCtx + '.x'),
      y: requireFinite(pin.getState_Y(), pCtx + '.y'),
      rotation: typeof pin.getState_Rotation === 'function' ? pin.getState_Rotation() : null,
      padShape: typeof pin.getState_Pad === 'function' ? pin.getState_Pad() : null,
    });
  }
}

await confirmCurrentProject('live PCB dump completion');

return {
  schemaVersion: meta.schemaVersion,
  source: 'eda_live_pcb_api',
  caseId: meta.caseId,
  caseKey: meta.caseKey,
  capturedAt: new Date().toISOString(),
  projectUuid: projInfo.uuid,
  pcbUuid,
  editorVersion,
  isClient,
  frontendUnit,
  unit: 'mil',
  apisUsed: [
    'eda.pcb_PrimitiveLine.getAll',
    'eda.pcb_PrimitiveLine.getAllPrimitiveId',
    'eda.pcb_PrimitiveLine.get',
    'eda.pcb_PrimitiveArc.getAll',
    'eda.pcb_PrimitiveVia.getAll',
    'eda.pcb_PrimitiveComponent.getAll',
    'eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId',
    'eda.sys_Unit.getFrontendDataUnit',
    'eda.sys_Environment.getEditorCurrentVersion',
  ],
  counts: {
    lines: lines.length,
    arcs: arcs.length,
    vias: vias.length,
    components: components.length,
    pads: pads.length,
  },
  linePrimitiveIdsCheck,
  lines,
  arcs,
  vias,
  components,
  pads,
};
`;
}

/**
 * Build a read-only diagnostic probe snippet to inspect specific line IDs omitted by
 * `pcb_PrimitiveLine.getAll()` via `getAllPrimitiveId()` and `get(id)`.
 * Diagnostic only — never modifies `dump.lines` or strictBoardParity.
 */
export function buildDiagnosticLineProbeCode(expectedPcbUuid, probeIds) {
  const uniqueIds = [...new Set(probeIds.map((id) => String(id ?? '').trim()).filter(Boolean))].sort(compareCodeUnit);
  return `
const expectedPcbUuid = ${JSON.stringify(expectedPcbUuid)};
const probeIds = ${JSON.stringify(uniqueIds)};
const curProj = await eda.dmt_Project.getCurrentProjectInfo();
if (!curProj || typeof curProj.uuid !== 'string' || !curProj.uuid.trim()) {
  throw new Error('No active project during diagnostic line probe');
}
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (!Array.isArray(pcbs) || pcbs.length !== 1 || pcbs[0]?.uuid !== expectedPcbUuid) {
  throw new Error('Ambiguous or mismatched PCB during diagnostic line probe');
}
if (!eda.pcb_PrimitiveLine || typeof eda.pcb_PrimitiveLine.getAllPrimitiveId !== 'function') {
  throw new Error('Missing eda.pcb_PrimitiveLine.getAllPrimitiveId');
}
if (typeof eda.pcb_PrimitiveLine.get !== 'function') {
  throw new Error('Missing eda.pcb_PrimitiveLine.get');
}
const rawAllIds = await eda.pcb_PrimitiveLine.getAllPrimitiveId();
if (!Array.isArray(rawAllIds)) {
  throw new Error('pcb_PrimitiveLine.getAllPrimitiveId did not return an array');
}
const allIdSet = new Set(rawAllIds.map((id) => String(id ?? '').trim()).filter(Boolean));
const serialize = (obj) => {
  if (!obj) return null;
  return {
    primitiveId: typeof obj.getState_PrimitiveId === 'function' ? String(obj.getState_PrimitiveId() ?? '') : null,
    net: typeof obj.getState_Net === 'function' ? String(obj.getState_Net() ?? '').trim() : null,
    layerId: typeof obj.getState_Layer === 'function' ? obj.getState_Layer() : null,
    startX: typeof obj.getState_StartX === 'function' ? obj.getState_StartX() : null,
    startY: typeof obj.getState_StartY === 'function' ? obj.getState_StartY() : null,
    endX: typeof obj.getState_EndX === 'function' ? obj.getState_EndX() : null,
    endY: typeof obj.getState_EndY === 'function' ? obj.getState_EndY() : null,
    lineWidth: typeof obj.getState_LineWidth === 'function' ? obj.getState_LineWidth() : null,
    locked: typeof obj.getState_PrimitiveLock === 'function' ? Boolean(obj.getState_PrimitiveLock()) : null,
  };
};
const probes = [];
for (const id of probeIds) {
  const inGetAllPrimitiveId = allIdSet.has(id);
  try {
    const prim = await eda.pcb_PrimitiveLine.get(id);
    probes.push({
      primitiveId: id,
      inGetAllPrimitiveId,
      getReturned: Boolean(prim),
      error: null,
      primitive: serialize(prim),
    });
  } catch (err) {
    probes.push({
      primitiveId: id,
      inGetAllPrimitiveId,
      getReturned: false,
      error: String((err && err.message) || err),
      primitive: null,
    });
  }
}
return {
  schemaVersion: 1,
  diagnosticOnly: true,
  capturedAt: new Date().toISOString(),
  pcbUuid: expectedPcbUuid,
  getAllPrimitiveIdCount: allIdSet.size,
  apisUsed: ['eda.pcb_PrimitiveLine.getAllPrimitiveId', 'eda.pcb_PrimitiveLine.get'],
  probes,
};
`;
}

export function validateLiveDump(dump, expectedCaseId) {
  if (!dump || typeof dump !== 'object') {
    throw new Error('Live dump must be a JSON object');
  }
  if (dump.schemaVersion !== DUMP_SCHEMA_VERSION) {
    throw new Error(`Unsupported dump schemaVersion: ${String(dump.schemaVersion)}`);
  }
  if (dump.source !== 'eda_live_pcb_api') {
    throw new Error(`Invalid dump source (expected eda_live_pcb_api): ${String(dump.source)}`);
  }
  if (dump.unit !== 'mil') {
    throw new Error(`Invalid dump unit (expected mil): ${String(dump.unit)}`);
  }
  if (expectedCaseId && dump.caseId && dump.caseId !== expectedCaseId) {
    throw new Error(`Dump caseId mismatch: expected ${expectedCaseId}, got ${dump.caseId}`);
  }
  for (const key of ['lines', 'arcs', 'vias', 'components', 'pads']) {
    if (!Array.isArray(dump[key])) {
      throw new Error(`Dump field "${key}" must be an array`);
    }
  }
  if (dump.lines.length === 0) throw new Error('Dump contains 0 lines');
  if (dump.components.length === 0) throw new Error('Dump contains 0 components');
  if (dump.pads.length === 0) throw new Error('Dump contains 0 pads');

  const assertFinite = (val, label) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`Dump invalid finite number at ${label}: ${JSON.stringify(val)}`);
    }
  };
  const assertUniqueId = (seen, id, label) => {
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error(`Dump missing primitiveId at ${label}`);
    }
    if (seen.has(id)) {
      throw new Error(`Dump duplicate primitiveId "${id}" at ${label}`);
    }
    seen.add(id);
  };

  const lineIds = new Set();
  for (let i = 0; i < dump.lines.length; i++) {
    const l = dump.lines[i];
    const ctx = `lines[${i}]`;
    assertUniqueId(lineIds, l?.primitiveId, ctx);
    assertFinite(l.layerId, `${ctx}.layerId`);
    assertFinite(l.startX, `${ctx}.startX`);
    assertFinite(l.startY, `${ctx}.startY`);
    assertFinite(l.endX, `${ctx}.endX`);
    assertFinite(l.endY, `${ctx}.endY`);
    assertFinite(l.lineWidth, `${ctx}.lineWidth`);
    if (l.lineWidth <= 0) throw new Error(`Dump non-positive lineWidth at ${ctx}: ${l.lineWidth}`);
  }

  const arcIds = new Set();
  for (let i = 0; i < dump.arcs.length; i++) {
    const a = dump.arcs[i];
    const ctx = `arcs[${i}]`;
    assertUniqueId(arcIds, a?.primitiveId, ctx);
    assertFinite(a.layerId, `${ctx}.layerId`);
    assertFinite(a.startX, `${ctx}.startX`);
    assertFinite(a.startY, `${ctx}.startY`);
    assertFinite(a.endX, `${ctx}.endX`);
    assertFinite(a.endY, `${ctx}.endY`);
    assertFinite(a.lineWidth, `${ctx}.lineWidth`);
  }

  const viaIds = new Set();
  for (let i = 0; i < dump.vias.length; i++) {
    const v = dump.vias[i];
    const ctx = `vias[${i}]`;
    assertUniqueId(viaIds, v?.primitiveId, ctx);
    assertFinite(v.x, `${ctx}.x`);
    assertFinite(v.y, `${ctx}.y`);
    assertFinite(v.holeDiameter, `${ctx}.holeDiameter`);
    assertFinite(v.viaDiameter, `${ctx}.viaDiameter`);
  }

  const compIds = new Set();
  for (let i = 0; i < dump.components.length; i++) {
    const c = dump.components[i];
    const ctx = `components[${i}]`;
    assertUniqueId(compIds, c?.primitiveId, ctx);
    assertFinite(c.layerId, `${ctx}.layerId`);
    assertFinite(c.x, `${ctx}.x`);
    assertFinite(c.y, `${ctx}.y`);
    assertFinite(c.rotation, `${ctx}.rotation`);
    if (typeof c.designator !== 'string' || !c.designator.trim()) {
      throw new Error(`Dump missing designator at ${ctx}`);
    }
  }

  const padIds = new Set();
  for (let i = 0; i < dump.pads.length; i++) {
    const p = dump.pads[i];
    const ctx = `pads[${i}]`;
    assertUniqueId(padIds, p?.primitiveId, ctx);
    if (!compIds.has(p.parentComponentPrimitiveId)) {
      throw new Error(`Dump pad references unknown parent component ${String(p.parentComponentPrimitiveId)} at ${ctx}`);
    }
    if (typeof p.designator !== 'string' || !p.designator.trim()) {
      throw new Error(`Dump missing designator at ${ctx}`);
    }
    if (typeof p.padNumber !== 'string' || !p.padNumber.trim()) {
      throw new Error(`Dump missing padNumber at ${ctx}`);
    }
    assertFinite(p.layerId, `${ctx}.layerId`);
    assertFinite(p.x, `${ctx}.x`);
    assertFinite(p.y, `${ctx}.y`);
  }
}

export function selectDeterministicSampleTracks(liveCopperLines, quotas) {
  const selected = [];
  const seen = new Set();
  const shortfalls = [];

  for (const quota of quotas) {
    const candidates = liveCopperLines
      .filter((l) => l.net === quota.net && (quota.layerId === undefined || l.layerId === quota.layerId))
      .sort((a, b) => compareCodeUnit(a.primitiveId, b.primitiveId));

    const picked = [];
    for (const cand of candidates) {
      if (picked.length >= quota.count) break;
      if (seen.has(cand.primitiveId)) continue;
      seen.add(cand.primitiveId);
      picked.push(cand);
      selected.push(cand);
    }
    if (picked.length < quota.count) {
      shortfalls.push({
        net: quota.net,
        layerId: quota.layerId ?? null,
        requested: quota.count,
        found: picked.length,
      });
    }
  }

  return { selected, shortfalls };
}

function setDiff(liveIds, otherIds) {
  const liveSet = new Set(liveIds);
  const otherSet = new Set(otherIds);
  const missingInOther = [...liveSet].filter((id) => !otherSet.has(id)).sort(compareCodeUnit);
  const extraInOther = [...otherSet].filter((id) => !liveSet.has(id)).sort(compareCodeUnit);
  return {
    liveCount: liveSet.size,
    otherCount: otherSet.size,
    missingInOther,
    extraInOther,
    exactMatch: missingInOther.length === 0 && extraInOther.length === 0,
  };
}

function parseUndersizeMathEvidence(text) {
  if (typeof text !== 'string') return { wMinMil: null, actualMil: null, currentA: null };
  const curMatch = text.match(/I=([0-9.]+)A/i);
  const wMinMatch = text.match(/W_min=([0-9.]+)mil/i);
  const actualMatch = text.match(/actual=([0-9.]+)mil/i);
  return {
    currentA: curMatch ? Number(curMatch[1]) : null,
    wMinMil: wMinMatch ? Number(wMinMatch[1]) : null,
    actualMil: actualMatch ? Number(actualMatch[1]) : null,
  };
}

function parseDecouplingMathEvidence(text) {
  if (typeof text !== 'string') return { from: null, to: null, distanceMm: null, limitMm: null };
  const m = text.match(/dist\(([^,]+),\s*([^)]+)\)\s*=\s*([0-9.]+)\s*mm\s*>\s*([0-9.]+)\s*mm/i);
  if (!m) return { from: null, to: null, distanceMm: null, limitMm: null };
  return {
    from: m[1].trim(),
    to: m[2].trim(),
    distanceMm: Number(m[3]),
    limitMm: Number(m[4]),
  };
}

function parseDecouplingMessage(text) {
  if (typeof text !== 'string') return { distanceMm: null, distanceMil: null };
  const m = text.match(/([0-9.]+)\s*mm\s*\(([0-9.]+)\s*mil\)/i);
  if (!m) return { distanceMm: null, distanceMil: null };
  return { distanceMm: Number(m[1]), distanceMil: Number(m[2]) };
}

function compareLineAgainstHsg(liveLine, hsgTrack, thresholdMm) {
  const m = independentLineMetrics(liveLine);
  if (!hsgTrack) {
    return {
      primitiveId: liveLine.primitiveId,
      net: liveLine.net,
      layerId: liveLine.layerId,
      foundInHsg: false,
      ok: false,
      maxErrorMm: null,
    };
  }

  const directErrsMm = [
    Math.abs(milToMm(liveLine.startX - hsgTrack.startXMil)),
    Math.abs(milToMm(liveLine.startY - hsgTrack.startYMil)),
    Math.abs(milToMm(liveLine.endX - hsgTrack.endXMil)),
    Math.abs(milToMm(liveLine.endY - hsgTrack.endYMil)),
  ];
  const swappedErrsMm = [
    Math.abs(milToMm(liveLine.startX - hsgTrack.endXMil)),
    Math.abs(milToMm(liveLine.startY - hsgTrack.endYMil)),
    Math.abs(milToMm(liveLine.endX - hsgTrack.startXMil)),
    Math.abs(milToMm(liveLine.endY - hsgTrack.startYMil)),
  ];
  const directMax = Math.max(...directErrsMm);
  const swappedMax = Math.max(...swappedErrsMm);
  const endpointsReversed = swappedMax < directMax;
  const endpointMaxErrMm = endpointsReversed ? swappedMax : directMax;

  const widthErrMm = Math.abs(milToMm(liveLine.lineWidth - hsgTrack.widthMil));
  const lengthErrMm = Math.abs(m.lengthMm - milToMm(hsgTrack.lengthMil));
  const midXErrMm = Math.abs(m.midXMm - milToMm((hsgTrack.startXMil + hsgTrack.endXMil) / 2));
  const midYErrMm = Math.abs(m.midYMm - milToMm((hsgTrack.startYMil + hsgTrack.endYMil) / 2));
  const maxErrorMm = Math.max(endpointMaxErrMm, widthErrMm, lengthErrMm, midXErrMm, midYErrMm);

  const netMatch = liveLine.net === hsgTrack.net;
  const layerMatch = liveLine.layerId === hsgTrack.layerId;
  const ok = netMatch && layerMatch && Number.isFinite(maxErrorMm) && maxErrorMm < thresholdMm;

  return {
    primitiveId: liveLine.primitiveId,
    net: liveLine.net,
    layerId: liveLine.layerId,
    foundInHsg: true,
    unit: 'mil/mm',
    netMatch,
    layerMatch,
    endpointsReversed,
    live: {
      startXMil: round4(liveLine.startX),
      startYMil: round4(liveLine.startY),
      endXMil: round4(liveLine.endX),
      endYMil: round4(liveLine.endY),
      midXMil: round4(m.midXMil),
      midYMil: round4(m.midYMil),
      widthMil: round4(liveLine.lineWidth),
      widthMm: round4(m.widthMm),
      lengthMil: round4(m.lengthMil),
      lengthMm: round4(m.lengthMm),
    },
    hsg: {
      net: hsgTrack.net,
      layerId: hsgTrack.layerId,
      startXMil: round4(hsgTrack.startXMil),
      startYMil: round4(hsgTrack.startYMil),
      endXMil: round4(hsgTrack.endXMil),
      endYMil: round4(hsgTrack.endYMil),
      widthMil: round4(hsgTrack.widthMil),
      widthMm: round4(hsgTrack.widthMm),
      lengthMil: round4(hsgTrack.lengthMil),
      lengthMm: round4(hsgTrack.lengthMm),
    },
    errorMm: {
      endpointMax: round4(endpointMaxErrMm),
      width: round4(widthErrMm),
      length: round4(lengthErrMm),
      midpointMax: round4(Math.max(midXErrMm, midYErrMm)),
    },
    maxErrorMm: round4(maxErrorMm),
    rawMaxErrorMm: maxErrorMm,
    ok,
  };
}

function findLivePad(dump, designator, padNumber) {
  const matches = dump.pads.filter((p) => p.designator === designator && p.padNumber === padNumber);
  return matches.length === 1 ? matches[0] : null;
}

function findHsgPad(hsg, designator, padNumber) {
  const comp = hsg.componentsByDesignator[designator];
  if (!comp?.pcb) return { comp: null, pad: null };
  const pad = comp.pcb.pads.find((p) => p.padNumber === padNumber) ?? null;
  return { comp, pad };
}

function comparePadAgainstHsg(dump, hsg, ref, thresholdMm) {
  const livePad = findLivePad(dump, ref.designator, ref.padNumber);
  const { comp: hsgComp, pad: hsgPad } = findHsgPad(hsg, ref.designator, ref.padNumber);
  const liveComp = dump.components.find((c) => c.designator === ref.designator) ?? null;

  if (!livePad || !hsgPad || !hsgComp?.pcb || !liveComp) {
    return {
      target: `${ref.designator}.${ref.padNumber}`,
      foundLive: Boolean(livePad && liveComp),
      foundHsg: Boolean(hsgPad && hsgComp?.pcb),
      ok: false,
      rawMaxErrorMm: null,
    };
  }

  const dxMm = Math.abs(milToMm(livePad.x - hsgPad.xMil));
  const dyMm = Math.abs(milToMm(livePad.y - hsgPad.yMil));
  const distErrMm = Math.hypot(dxMm, dyMm);
  const compIdMatch = livePad.parentComponentPrimitiveId === hsgComp.pcb.pcbComponentId;
  const netMatch = livePad.net === hsgPad.net;
  const layerMatch = livePad.layerId === hsgPad.layerId;
  const maxErrMm = Math.max(dxMm, dyMm, distErrMm);

  return {
    target: `${ref.designator}.${ref.padNumber}`,
    foundLive: true,
    foundHsg: true,
    unit: 'mil/mm',
    componentPrimitiveId: {
      live: livePad.parentComponentPrimitiveId,
      hsg: hsgComp.pcb.pcbComponentId,
      match: compIdMatch,
    },
    padPrimitiveId: {
      live: livePad.primitiveId,
      hsgFootprintPadId: hsgPad.padId,
      note: 'HSG padId comes from footprint definition; finding.pcbMarkers[].primitiveId uses parent componentPrimitiveId.',
    },
    componentRotationDeg: {
      live: liveComp.rotation,
      hsg: hsgComp.pcb.angle,
    },
    net: { live: livePad.net, hsg: hsgPad.net, match: netMatch },
    layerId: { live: livePad.layerId, hsg: hsgPad.layerId, match: layerMatch },
    live: {
      xMil: round4(livePad.x),
      yMil: round4(livePad.y),
      xMm: round4(milToMm(livePad.x)),
      yMm: round4(milToMm(livePad.y)),
    },
    hsg: {
      xMil: round4(hsgPad.xMil),
      yMil: round4(hsgPad.yMil),
      xMm: round4(hsgPad.xMm),
      yMm: round4(hsgPad.yMm),
    },
    errorMm: {
      dx: round4(dxMm),
      dy: round4(dyMm),
      euclidean: round4(distErrMm),
    },
    maxErrorMm: round4(maxErrMm),
    rawMaxErrorMm: maxErrMm,
    ok: compIdMatch && netMatch && layerMatch && Number.isFinite(distErrMm) && distErrMm < thresholdMm,
  };
}

function compareDistancePair(dump, hsg, pair, thresholdMm) {
  const padA = findLivePad(dump, pair.from.designator, pair.from.padNumber);
  const padB = findLivePad(dump, pair.to.designator, pair.to.padNumber);
  const hsgDist = getPadDistance(hsg, pair.from, pair.to);

  if (!padA || !padB || !hsgDist) {
    return {
      label: pair.label,
      role: pair.role,
      foundLive: Boolean(padA && padB),
      foundHsg: Boolean(hsgDist),
      ok: false,
      rawMaxErrorMm: null,
    };
  }

  const live = independentDistance(padA, padB);
  const errMm = Math.abs(live.distanceMm - hsgDist.distanceMm);
  const errMilAsMm = Math.abs(milToMm(live.distanceMil - hsgDist.distanceMil));
  const netOk = pair.net ? padA.net === pair.net && padB.net === pair.net : true;
  const maxErrMm = Math.max(errMm, errMilAsMm);

  return {
    label: pair.label,
    role: pair.role,
    expectedNet: pair.net,
    liveNets: { from: padA.net, to: padB.net },
    netOk,
    unit: 'mil/mm',
    live: {
      fromXMil: round4(padA.x),
      fromYMil: round4(padA.y),
      toXMil: round4(padB.x),
      toYMil: round4(padB.y),
      distanceMil: round4(live.distanceMil),
      distanceMm: round4(live.distanceMm),
    },
    hsg: {
      fromXMil: round4(hsgDist.from.xMil),
      fromYMil: round4(hsgDist.from.yMil),
      toXMil: round4(hsgDist.to.xMil),
      toYMil: round4(hsgDist.to.yMil),
      distanceMil: round4(hsgDist.distanceMil),
      distanceMm: round4(hsgDist.distanceMm),
    },
    errorMm: {
      distanceMmField: round4(errMm),
      distanceMilConverted: round4(errMilAsMm),
    },
    maxErrorMm: round4(maxErrMm),
    rawMaxErrorMm: maxErrMm,
    ok: netOk && Number.isFinite(maxErrMm) && maxErrMm < thresholdMm,
  };
}

function buildDiscrepancyDiagnostics({
  boardWideTrackIds,
  hsgTracksById,
  spec,
  dump,
  diagnosticLineProbes,
  thresholdMm,
}) {
  const targetNets = new Set([spec.primaryNet, spec.primaryPair?.net].filter(Boolean));
  const probeById = new Map();
  if (diagnosticLineProbes && Array.isArray(diagnosticLineProbes.probes)) {
    for (const p of diagnosticLineProbes.probes) {
      if (p?.primitiveId) probeById.set(p.primitiveId, p);
    }
  }
  const dumpExtraIdSet = new Set(
    Array.isArray(dump.linePrimitiveIdsCheck?.extraIdsInGetAllPrimitiveId)
      ? dump.linePrimitiveIdsCheck.extraIdsInGetAllPrimitiveId
      : [],
  );
  const dumpExtraProbeById = new Map();
  if (Array.isArray(dump.linePrimitiveIdsCheck?.extraIdProbes)) {
    for (const p of dump.linePrimitiveIdsCheck.extraIdProbes) {
      if (p?.primitiveId) dumpExtraProbeById.set(p.primitiveId, p);
    }
  }

  const extraDiagnostics = boardWideTrackIds.extraInOther.map((id) => {
    const tr = hsgTracksById.get(id);
    const exactLengthMil = tr
      ? Math.hypot(tr.endXMil - tr.startXMil, tr.endYMil - tr.startYMil)
      : null;
    const exactLengthMm = exactLengthMil !== null ? milToMm(exactLengthMil) : null;
    const isTargetNet = Boolean(tr && targetNets.has(tr.net));
    const isMicroSegment = Boolean(
      exactLengthMm !== null &&
        Number.isFinite(exactLengthMm) &&
        exactLengthMm >= 0 &&
        exactLengthMm <= MICRO_SEGMENT_MAX_LENGTH_MM &&
        exactLengthMm < thresholdMm,
    );

    const probe = probeById.get(id) ?? null;
    const dumpProbe = dumpExtraProbeById.get(id) ?? null;
    const inGetAllPrimitiveId = probe
      ? Boolean(probe.inGetAllPrimitiveId)
      : dump.linePrimitiveIdsCheck?.ok
        ? dumpExtraIdSet.has(id)
        : null;
    const effectiveProbe = probe ?? dumpProbe;

    let originStatus = 'unconfirmed_no_get_probe';
    let nativePrimitiveLengthMm = null;
    let nativePrimitiveIsTargetNet = false;
    if (effectiveProbe) {
      if (effectiveProbe.error) {
        originStatus = 'unconfirmed_get_threw_error';
      } else if (effectiveProbe.getReturned && effectiveProbe.primitive) {
        originStatus =
          inGetAllPrimitiveId === true
            ? 'returned_by_get_omitted_by_getAll'
            : 'returned_by_get_omitted_by_getAll_and_getAllPrimitiveId';
        const np = effectiveProbe.primitive;
        if (
          typeof np.startX === 'number' &&
          typeof np.startY === 'number' &&
          typeof np.endX === 'number' &&
          typeof np.endY === 'number' &&
          [np.startX, np.startY, np.endX, np.endY].every(Number.isFinite)
        ) {
          nativePrimitiveLengthMm = milToMm(Math.hypot(np.endX - np.startX, np.endY - np.startY));
        }
        if (typeof np.net === 'string' && targetNets.has(np.net.trim())) {
          nativePrimitiveIsTargetNet = true;
        }
      } else if (inGetAllPrimitiveId === true) {
        originStatus = 'in_getAllPrimitiveId_but_get_returned_empty';
      } else if (inGetAllPrimitiveId === false) {
        originStatus = 'unconfirmed_absent_from_getAll_getAllPrimitiveId_and_get';
      } else {
        originStatus = 'unconfirmed_get_returned_empty';
      }
    } else if (inGetAllPrimitiveId === true) {
      originStatus = 'in_getAllPrimitiveId_no_get_probe';
    } else if (inGetAllPrimitiveId === false) {
      originStatus = 'absent_from_getAll_and_getAllPrimitiveId_no_get_probe';
    }

    const nativeExceedsMicro =
      nativePrimitiveLengthMm !== null && nativePrimitiveLengthMm > MICRO_SEGMENT_MAX_LENGTH_MM;

    return {
      primitiveId: id,
      direction: 'hsg_only_missing_from_live_getAll',
      net: tr?.net ?? null,
      layerId: tr?.layerId ?? null,
      startXMil: tr ? round4(tr.startXMil) : null,
      startYMil: tr ? round4(tr.startYMil) : null,
      endXMil: tr ? round4(tr.endXMil) : null,
      endYMil: tr ? round4(tr.endYMil) : null,
      widthMil: tr ? round4(tr.widthMil) : null,
      widthMm: tr ? round4(milToMm(tr.widthMil)) : null,
      lengthMil: exactLengthMil !== null ? round6(exactLengthMil) : null,
      lengthMm: exactLengthMm !== null ? round6(exactLengthMm) : null,
      microSegmentThresholdMm: MICRO_SEGMENT_MAX_LENGTH_MM,
      isTargetNet,
      isMicroSegment,
      inGetAllPrimitiveId,
      nativeProbe: effectiveProbe
        ? {
            getReturned: Boolean(effectiveProbe.getReturned),
            error: effectiveProbe.error ?? null,
            primitive: effectiveProbe.primitive ?? null,
            nativePrimitiveLengthMm:
              nativePrimitiveLengthMm !== null ? round6(nativePrimitiveLengthMm) : null,
          }
        : null,
      originStatus,
      note: 'Diagnostic only: strictBoardParity remains false whenever live getAll() and HSG differ.',
      eligibleAsNonBlockingMicroSegment:
        !isTargetNet && isMicroSegment && !nativePrimitiveIsTargetNet && !nativeExceedsMicro,
    };
  });

  const missingFromHsgDiagnostics = boardWideTrackIds.missingInOther.map((id) => ({
    primitiveId: id,
    direction: 'live_getAll_only_missing_from_hsg',
    eligibleAsNonBlockingMicroSegment: false,
    originStatus: 'unconfirmed_missing_in_hsg',
  }));

  const onlyAllowedMicroSegments =
    missingFromHsgDiagnostics.length === 0 &&
    extraDiagnostics.length > 0 &&
    extraDiagnostics.length <= MAX_NON_TARGET_MICRO_SEGMENTS &&
    extraDiagnostics.every((d) => d.eligibleAsNonBlockingMicroSegment);

  const nonBlockingMicroIds = new Set(
    onlyAllowedMicroSegments ? extraDiagnostics.map((d) => d.primitiveId) : [],
  );

  for (const d of extraDiagnostics) {
    d.nonBlockingForTargetM4 = nonBlockingMicroIds.has(d.primitiveId);
  }
  for (const d of missingFromHsgDiagnostics) {
    d.nonBlockingForTargetM4 = false;
  }

  return {
    items: [...extraDiagnostics, ...missingFromHsgDiagnostics],
    onlyAllowedMicroSegments,
    nonBlockingMicroIds,
    hasDiscrepancy: extraDiagnostics.length > 0 || missingFromHsgDiagnostics.length > 0,
  };
}

/**
 * Independently compute PCB geometry metrics from a live EDA dump and compare them
 * against CircuitGuard's offline HSG and audit findings.
 * Never derives truth values from HSG.
 */
export function compareCaseMeasurement({
  spec,
  dump,
  auditResult,
  thresholdMm = DEFAULT_THRESHOLD_MM,
  diagnosticLineProbes = null,
}) {
  validateLiveDump(dump, spec.id);
  if (!Number.isFinite(thresholdMm) || thresholdMm <= 0) {
    throw new Error(`Invalid thresholdMm: ${String(thresholdMm)}`);
  }

  const hsg = auditResult.hsg;
  const hsgTracksById = new Map();
  for (const netObj of hsg.netList) {
    for (const tr of netObj.tracks) {
      hsgTracksById.set(tr.id, tr);
    }
  }
  const hsgViasById = new Map();
  for (const netObj of hsg.netList) {
    for (const via of netObj.vias) {
      hsgViasById.set(via.id, via);
    }
  }

  const liveCopperLines = dump.lines.filter((l) => isCopperLayerId(l.layerId));
  const liveCopperArcs = dump.arcs.filter((a) => isCopperLayerId(a.layerId));

  let globalMaxErrorMm = 0;
  const recordErr = (errMm) => {
    if (typeof errMm === 'number' && Number.isFinite(errMm) && errMm > globalMaxErrorMm) {
      globalMaxErrorMm = errMm;
    }
  };

  // Unit sanity check on independent live pad pitch (catches mm-vs-mil scaling mistakes without HSG).
  const sanityA = findLivePad(dump, spec.unitSanityPair.from.designator, spec.unitSanityPair.from.padNumber);
  const sanityB = findLivePad(dump, spec.unitSanityPair.to.designator, spec.unitSanityPair.to.padNumber);
  const sanityDist = sanityA && sanityB ? independentDistance(sanityA, sanityB) : null;
  const unitSanity = {
    pair: spec.unitSanityPair.label,
    declaredUnit: dump.unit,
    frontendUnit: dump.frontendUnit ?? null,
    measuredMil: sanityDist ? round4(sanityDist.distanceMil) : null,
    measuredMm: sanityDist ? round4(sanityDist.distanceMm) : null,
    expectedRangeMm: [spec.unitSanityPair.minMm, spec.unitSanityPair.maxMm],
    ok: Boolean(
      sanityDist &&
        sanityDist.distanceMm >= spec.unitSanityPair.minMm &&
        sanityDist.distanceMm <= spec.unitSanityPair.maxMm,
    ),
  };

  const boardWideTrackIds = setDiff(
    liveCopperLines.map((l) => l.primitiveId),
    [...hsgTracksById.keys()],
  );
  const discrepancyDiagnostics = buildDiscrepancyDiagnostics({
    boardWideTrackIds,
    hsgTracksById,
    spec,
    dump,
    diagnosticLineProbes,
    thresholdMm,
  });
  const strictBoardParity =
    boardWideTrackIds.exactMatch &&
    liveCopperLines.length === hsg.summary.pcbTrackCount &&
    liveCopperArcs.length === 0;

  // Board-wide copper line count & per-net stats (live vs HSG)
  const liveLinesByNet = new Map();
  for (const l of liveCopperLines) {
    if (!l.net) continue;
    if (!liveLinesByNet.has(l.net)) liveLinesByNet.set(l.net, []);
    liveLinesByNet.get(l.net).push(l);
  }
  const allNetNames = [...new Set([...liveLinesByNet.keys(), ...hsg.netList.filter((n) => n.tracks.length > 0).map((n) => n.name)])]
    .sort(compareCodeUnit);

  const perNetStats = allNetNames.map((netName) => {
    const liveSegs = liveLinesByNet.get(netName) ?? [];
    const liveWidths = liveSegs.map((s) => s.lineWidth);
    const liveMinWidthMil = liveWidths.length > 0 ? Math.min(...liveWidths) : null;
    const liveMaxWidthMil = liveWidths.length > 0 ? Math.max(...liveWidths) : null;
    const liveTotalLenMil = liveSegs.reduce((acc, s) => acc + independentLineMetrics(s).lengthMil, 0);
    const liveLayers = [...new Set(liveSegs.map((s) => s.layerId))].sort((a, b) => a - b);
    const hsgStats = getNetTraceWidthStats(hsg, netName);
    const hsgSegIds = (hsg.nets[netName]?.tracks ?? []).map((t) => t.id);
    const idDiff = setDiff(liveSegs.map((s) => s.primitiveId), hsgSegIds);
    const minWidthErrMm =
      liveMinWidthMil !== null && hsgStats?.minWidthMil !== null && hsgStats?.minWidthMil !== undefined
        ? Math.abs(milToMm(liveMinWidthMil - hsgStats.minWidthMil))
        : null;
    const maxWidthErrMm =
      liveMaxWidthMil !== null && hsgStats?.maxWidthMil !== null && hsgStats?.maxWidthMil !== undefined
        ? Math.abs(milToMm(liveMaxWidthMil - hsgStats.maxWidthMil))
        : null;
    const totalLenErrMm =
      hsgStats !== null ? Math.abs(milToMm(liveTotalLenMil - hsgStats.totalLengthMil)) : null;
    recordErr(minWidthErrMm);
    recordErr(maxWidthErrMm);
    recordErr(totalLenErrMm);

    const layersMatch =
      JSON.stringify(liveLayers) === JSON.stringify(hsgStats?.layersUsed ?? []);
    const metricsWithinThreshold =
      layersMatch &&
      minWidthErrMm !== null &&
      maxWidthErrMm !== null &&
      totalLenErrMm !== null &&
      minWidthErrMm < thresholdMm &&
      maxWidthErrMm < thresholdMm &&
      totalLenErrMm < thresholdMm;
    const strictParityOk = idDiff.exactMatch && metricsWithinThreshold;
    const netDiscrepancies = discrepancyDiagnostics.items.filter((d) => d.net === netName);
    const nonBlockingForTargetM4 =
      strictParityOk ||
      (metricsWithinThreshold &&
        idDiff.missingInOther.length === 0 &&
        idDiff.extraInOther.length > 0 &&
        idDiff.extraInOther.every((id) => discrepancyDiagnostics.nonBlockingMicroIds.has(id)));

    return {
      net: netName,
      liveSegmentCount: liveSegs.length,
      hsgSegmentCount: hsgStats?.segmentCount ?? 0,
      idDiff,
      liveMinWidthMil: liveMinWidthMil !== null ? round4(liveMinWidthMil) : null,
      hsgMinWidthMil: hsgStats?.minWidthMil ?? null,
      liveMinWidthMm: liveMinWidthMil !== null ? round4(milToMm(liveMinWidthMil)) : null,
      hsgMinWidthMm: hsgStats?.minWidthMm ?? null,
      liveMaxWidthMil: liveMaxWidthMil !== null ? round4(liveMaxWidthMil) : null,
      hsgMaxWidthMil: hsgStats?.maxWidthMil ?? null,
      liveTotalLengthMil: round6(liveTotalLenMil),
      hsgTotalLengthMil: hsgStats?.totalLengthMil ?? null,
      liveTotalLengthMm: round6(milToMm(liveTotalLenMil)),
      hsgTotalLengthMm: hsgStats?.totalLengthMm ?? null,
      liveLayers,
      hsgLayers: hsgStats?.layersUsed ?? [],
      layersMatch,
      errorMm: {
        minWidth: minWidthErrMm !== null ? round4(minWidthErrMm) : null,
        maxWidth: maxWidthErrMm !== null ? round4(maxWidthErrMm) : null,
        totalLength: totalLenErrMm !== null ? round6(totalLenErrMm) : null,
      },
      strictParityOk,
      metricsWithinThreshold,
      nonBlockingForTargetM4,
      ...(netDiscrepancies.length > 0 ? { rawDiscrepancy: netDiscrepancies } : {}),
      ok: strictParityOk,
    };
  });

  const boardSummaryCheck = {
    liveTotalLinesAllLayers: dump.lines.length,
    liveCopperLines: liveCopperLines.length,
    hsgTrackCount: hsg.summary.pcbTrackCount,
    liveCopperArcs: liveCopperArcs.length,
    trackIds: boardWideTrackIds,
    strictBoardParity,
    microSegmentThresholdMm: MICRO_SEGMENT_MAX_LENGTH_MM,
    maxAllowedNonTargetMicroSegments: MAX_NON_TARGET_MICRO_SEGMENTS,
    onlyNonTargetMicroSegmentDiff: discrepancyDiagnostics.onlyAllowedMicroSegments,
    discrepancyDiagnostics: discrepancyDiagnostics.items,
    linePrimitiveIdsCheck: dump.linePrimitiveIdsCheck ?? null,
    nonBlockingForTargetM4:
      liveCopperArcs.length === 0 &&
      (strictBoardParity || discrepancyDiagnostics.onlyAllowedMicroSegments),
    ok: strictBoardParity,
  };

  // Fixed deterministic extra track samples selected strictly from live copper lines.
  const samplePick = selectDeterministicSampleTracks(liveCopperLines, spec.sampleTrackQuotas);
  const sampleTracks = samplePick.selected.map((line) => {
    const res = compareLineAgainstHsg(line, hsgTracksById.get(line.primitiveId), thresholdMm);
    recordErr(res.rawMaxErrorMm);
    return res;
  });

  // Fixed pad center samples
  const samplePads = spec.samplePads.map((ref) => {
    const res = comparePadAgainstHsg(dump, hsg, ref, thresholdMm);
    recordErr(res.rawMaxErrorMm);
    return res;
  });

  // Fixed distance pair checks
  const distancePairs = spec.distancePairs.map((pair) => {
    const res = compareDistancePair(dump, hsg, pair, thresholdMm);
    recordErr(res.rawMaxErrorMm);
    return res;
  });

  // Via checks (Case-03)
  let viaCheck = null;
  if (spec.checkAllVias) {
    const viaIdDiff = setDiff(
      dump.vias.map((v) => v.primitiveId),
      [...hsgViasById.keys()],
    );
    const items = dump.vias
      .slice()
      .sort((a, b) => compareCodeUnit(a.primitiveId, b.primitiveId))
      .map((v) => {
        const hv = hsgViasById.get(v.primitiveId);
        if (!hv) {
          return { primitiveId: v.primitiveId, net: v.net, foundInHsg: false, ok: false };
        }
        const dxMm = Math.abs(milToMm(v.x - hv.xMil));
        const dyMm = Math.abs(milToMm(v.y - hv.yMil));
        const posErrMm = Math.hypot(dxMm, dyMm);
        const holeErrMm = Math.abs(milToMm(v.holeDiameter - hv.holeDiameterMil));
        const diamErrMm = Math.abs(milToMm(v.viaDiameter - hv.viaDiameterMil));
        const maxErrMm = Math.max(posErrMm, holeErrMm, diamErrMm);
        recordErr(maxErrMm);
        const netMatch = v.net === hv.net;
        return {
          primitiveId: v.primitiveId,
          net: { live: v.net, hsg: hv.net, match: netMatch },
          live: { xMil: round4(v.x), yMil: round4(v.y), holeMil: round4(v.holeDiameter), viaMil: round4(v.viaDiameter) },
          hsg: { xMil: round4(hv.xMil), yMil: round4(hv.yMil), holeMil: round4(hv.holeDiameterMil), viaMil: round4(hv.viaDiameterMil) },
          errorMm: { position: round4(posErrMm), holeDiameter: round4(holeErrMm), viaDiameter: round4(diamErrMm) },
          maxErrorMm: round4(maxErrMm),
          ok: netMatch && maxErrMm < thresholdMm,
        };
      });
    viaCheck = {
      idDiff: viaIdDiff,
      items,
      ok: viaIdDiff.exactMatch && items.every((it) => it.ok),
    };
  }

  // Primary M4 defect comparison
  let primaryCheck = null;
  if (spec.primaryFindingCode === 'PCB_TRACE_CURRENT_UNDERSIZE') {
    const netName = spec.primaryNet;
    const liveVbusLines = liveCopperLines
      .filter((l) => l.net === netName)
      .sort((a, b) => compareCodeUnit(a.primitiveId, b.primitiveId));
    const liveVbusArcs = liveCopperArcs.filter((a) => a.net === netName);
    const hsgVbusTracks = hsg.nets[netName]?.tracks ?? [];
    const idDiff = setDiff(
      liveVbusLines.map((l) => l.primitiveId),
      hsgVbusTracks.map((t) => t.id),
    );

    const segments = liveVbusLines.map((line) => {
      const res = compareLineAgainstHsg(line, hsgTracksById.get(line.primitiveId), thresholdMm);
      recordErr(res.rawMaxErrorMm);
      return res;
    });

    const liveMinWidthMil = liveVbusLines.length > 0 ? Math.min(...liveVbusLines.map((l) => l.lineWidth)) : null;
    const liveRequiredMil = independentIpc2221OuterWidthMil(spec.expectedCurrentA, spec.tempRiseC, spec.copperOz);
    const liveOffendingIds = liveVbusLines
      .filter((l) => l.lineWidth + 0.2 < liveRequiredMil)
      .map((l) => l.primitiveId)
      .sort(compareCodeUnit);

    const finding = auditResult.findings.find(
      (f) => f.code === 'PCB_TRACE_CURRENT_UNDERSIZE' && f.nets.includes(netName),
    ) ?? null;

    const mathParsed = parseUndersizeMathEvidence(finding?.mathEvidence);
    const suggested = finding?.remediation?.suggestedAction ?? {};
    const hsgStats = getNetTraceWidthStats(hsg, netName);

    const minWidthVsFindingActionErrMm =
      liveMinWidthMil !== null && typeof suggested.currentMinWidthMil === 'number'
        ? Math.abs(milToMm(liveMinWidthMil - suggested.currentMinWidthMil))
        : null;
    const minWidthVsFindingMathErrMm =
      liveMinWidthMil !== null && typeof mathParsed.actualMil === 'number'
        ? Math.abs(milToMm(liveMinWidthMil - mathParsed.actualMil))
        : null;
    const minWidthVsHsgErrMm =
      liveMinWidthMil !== null && typeof hsgStats?.minWidthMil === 'number'
        ? Math.abs(milToMm(liveMinWidthMil - hsgStats.minWidthMil))
        : null;
    const ipcRequiredVsFindingMathErrMm =
      typeof mathParsed.wMinMil === 'number' ? Math.abs(milToMm(liveRequiredMil - mathParsed.wMinMil)) : null;

    recordErr(minWidthVsFindingActionErrMm);
    recordErr(minWidthVsFindingMathErrMm);
    recordErr(minWidthVsHsgErrMm);
    recordErr(ipcRequiredVsFindingMathErrMm);

    const offendingIdDiff = setDiff(
      liveOffendingIds,
      Array.isArray(suggested.offendingTrackIds) ? suggested.offendingTrackIds : [],
    );

    const liveLinesById = new Map(liveVbusLines.map((l) => [l.primitiveId, l]));
    const markerComparisons = (finding?.pcbMarkers ?? []).map((marker) => {
      const liveLine = marker.primitiveId ? liveLinesById.get(marker.primitiveId) : null;
      if (!liveLine) {
        return {
          primitiveId: marker.primitiveId ?? null,
          foundInLiveNet: false,
          ok: false,
        };
      }
      const m = independentLineMetrics(liveLine);
      const dxMm = Math.abs(milToMm(marker.xMil - m.midXMil));
      const dyMm = Math.abs(milToMm(marker.yMil - m.midYMil));
      const midErrMm = Math.hypot(dxMm, dyMm);
      const layerMatch = marker.layerId === liveLine.layerId;
      recordErr(midErrMm);
      return {
        primitiveId: marker.primitiveId,
        foundInLiveNet: true,
        layerMatch,
        liveMidMil: { x: round4(m.midXMil), y: round4(m.midYMil) },
        findingMarkerMil: { x: marker.xMil, y: marker.yMil },
        errorMm: { dx: round4(dxMm), dy: round4(dyMm), midpointEuclidean: round4(midErrMm) },
        ok: layerMatch && midErrMm < thresholdMm,
      };
    });

    const minWidthChecksOk =
      minWidthVsFindingActionErrMm !== null &&
      minWidthVsFindingMathErrMm !== null &&
      minWidthVsHsgErrMm !== null &&
      ipcRequiredVsFindingMathErrMm !== null &&
      minWidthVsFindingActionErrMm < thresholdMm &&
      minWidthVsFindingMathErrMm < thresholdMm &&
      minWidthVsHsgErrMm < thresholdMm &&
      ipcRequiredVsFindingMathErrMm < thresholdMm &&
      suggested.requiredWidthMil === Math.ceil(liveRequiredMil);

    primaryCheck = {
      type: 'power_trace_width',
      findingId: finding?.id ?? null,
      findingCode: spec.primaryFindingCode,
      net: netName,
      liveArcCountOnNet: liveVbusArcs.length,
      idDiff,
      liveMinWidthMil: liveMinWidthMil !== null ? round4(liveMinWidthMil) : null,
      liveMinWidthMm: liveMinWidthMil !== null ? round4(milToMm(liveMinWidthMil)) : null,
      hsgMinWidthMil: hsgStats?.minWidthMil ?? null,
      findingCurrentMinWidthMil: suggested.currentMinWidthMil ?? null,
      findingMathActualMil: mathParsed.actualMil,
      independentIpc2221: {
        currentA: spec.expectedCurrentA,
        tempRiseC: spec.tempRiseC,
        copperOz: spec.copperOz,
        requiredWidthMil: round4(liveRequiredMil),
        requiredWidthMm: round4(milToMm(liveRequiredMil)),
        ceilRequiredWidthMil: Math.ceil(liveRequiredMil),
        findingMathWMinMil: mathParsed.wMinMil,
        findingSuggestedRequiredMil: suggested.requiredWidthMil ?? null,
      },
      minWidthErrorMm: {
        vsHsg: minWidthVsHsgErrMm !== null ? round4(minWidthVsHsgErrMm) : null,
        vsFindingAction: minWidthVsFindingActionErrMm !== null ? round4(minWidthVsFindingActionErrMm) : null,
        vsFindingMath: minWidthVsFindingMathErrMm !== null ? round4(minWidthVsFindingMathErrMm) : null,
        ipcRequiredVsFindingMath:
          ipcRequiredVsFindingMathErrMm !== null ? round4(ipcRequiredVsFindingMathErrMm) : null,
      },
      offendingIdDiff,
      markerDisplayCapNote: 'auditor.ts emits badTracks.slice(0, 10) in pcbMarkers while offendingTrackIds holds all offending segments.',
      markerCount: markerComparisons.length,
      markerComparisons,
      segments,
      ok: Boolean(
        finding &&
          liveVbusLines.length > 0 &&
          liveVbusArcs.length === 0 &&
          idDiff.exactMatch &&
          offendingIdDiff.exactMatch &&
          minWidthChecksOk &&
          segments.every((s) => s.ok) &&
          markerComparisons.length > 0 &&
          markerComparisons.every((mc) => mc.ok),
      ),
    };
  } else if (spec.primaryFindingCode === 'PCB_DECOUPLING_TOO_FAR') {
    const { from, to, net: expectedNet, maxDecouplingMm } = spec.primaryPair;
    const fromLabel = `${from.designator}.${from.padNumber}`;
    const toLabel = `${to.designator}.${to.padNumber}`;
    const liveFrom = findLivePad(dump, from.designator, from.padNumber);
    const liveTo = findLivePad(dump, to.designator, to.padNumber);
    const liveDist = liveFrom && liveTo ? independentDistance(liveFrom, liveTo) : null;
    const hsgDist = getPadDistance(hsg, from, to);

    const finding = auditResult.findings.find(
      (f) =>
        f.code === 'PCB_DECOUPLING_TOO_FAR' &&
        f.components.includes(from.designator) &&
        f.components.includes(to.designator),
    ) ?? null;

    const fromMarkers = (finding?.pcbMarkers ?? []).filter((m) => m.label === fromLabel);
    const toMarkers = (finding?.pcbMarkers ?? []).filter((m) => m.label === toLabel);
    const fromMarker = fromMarkers.length === 1 ? fromMarkers[0] : null;
    const toMarker = toMarkers.length === 1 ? toMarkers[0] : null;

    const markerCheck = (marker, livePad, label) => {
      if (!marker || !livePad) {
        return { label, found: Boolean(marker && livePad), ok: false };
      }
      const dxMm = Math.abs(milToMm(marker.xMil - livePad.x));
      const dyMm = Math.abs(milToMm(marker.yMil - livePad.y));
      const posErrMm = Math.hypot(dxMm, dyMm);
      const idMatch = marker.primitiveId === livePad.parentComponentPrimitiveId;
      const layerMatch = marker.layerId === livePad.layerId;
      recordErr(posErrMm);
      return {
        label,
        found: true,
        componentPrimitiveId: {
          marker: marker.primitiveId ?? null,
          liveParentComponent: livePad.parentComponentPrimitiveId,
          match: idMatch,
        },
        livePadPrimitiveId: livePad.primitiveId,
        layerId: { marker: marker.layerId ?? null, live: livePad.layerId, match: layerMatch },
        liveMil: { x: round4(livePad.x), y: round4(livePad.y) },
        markerMil: { x: marker.xMil, y: marker.yMil },
        errorMm: { dx: round4(dxMm), dy: round4(dyMm), euclidean: round4(posErrMm) },
        ok: idMatch && layerMatch && posErrMm < thresholdMm,
      };
    };

    const fromMarkerCheck = markerCheck(fromMarker, liveFrom, fromLabel);
    const toMarkerCheck = markerCheck(toMarker, liveTo, toLabel);

    const mathParsed = parseDecouplingMathEvidence(finding?.mathEvidence);
    const msgParsed = parseDecouplingMessage(finding?.message);

    const errVsHsgMm = liveDist && hsgDist ? Math.abs(liveDist.distanceMm - hsgDist.distanceMm) : null;
    const errVsMathMm =
      liveDist && mathParsed.distanceMm !== null ? Math.abs(liveDist.distanceMm - mathParsed.distanceMm) : null;
    const errVsMsgMm =
      liveDist && msgParsed.distanceMm !== null ? Math.abs(liveDist.distanceMm - msgParsed.distanceMm) : null;
    const errVsMsgMilAsMm =
      liveDist && msgParsed.distanceMil !== null
        ? Math.abs(milToMm(liveDist.distanceMil - msgParsed.distanceMil))
        : null;

    recordErr(errVsHsgMm);
    recordErr(errVsMathMm);
    recordErr(errVsMsgMm);
    recordErr(errVsMsgMilAsMm);

    const liveExceedsLimit = Boolean(liveDist && liveDist.distanceMm > maxDecouplingMm);
    const netsMatch = Boolean(liveFrom && liveTo && liveFrom.net === expectedNet && liveTo.net === expectedNet);
    const mathLabelsMatch = mathParsed.from === fromLabel && mathParsed.to === toLabel;

    primaryCheck = {
      type: 'decoupling_distance',
      findingId: finding?.id ?? null,
      findingCode: spec.primaryFindingCode,
      net: expectedNet,
      maxDecouplingMm,
      liveExceedsLimit,
      netsMatch,
      mathLabelsMatch,
      primitiveIdNote:
        'finding.pcbMarkers[].primitiveId stores parent pcbComponentId; livePadPrimitiveId is recorded separately.',
      live: liveDist
        ? {
            from: { label: fromLabel, xMil: round4(liveFrom.x), yMil: round4(liveFrom.y), xMm: round4(milToMm(liveFrom.x)), yMm: round4(milToMm(liveFrom.y)) },
            to: { label: toLabel, xMil: round4(liveTo.x), yMil: round4(liveTo.y), xMm: round4(milToMm(liveTo.x)), yMm: round4(milToMm(liveTo.y)) },
            dxMm: round4(liveDist.dxMm),
            dyMm: round4(liveDist.dyMm),
            distanceMil: round4(liveDist.distanceMil),
            distanceMm: round4(liveDist.distanceMm),
          }
        : null,
      hsg: hsgDist
        ? {
            distanceMil: round4(hsgDist.distanceMil),
            distanceMm: round4(hsgDist.distanceMm),
          }
        : null,
      findingParsed: {
        mathEvidenceMm: mathParsed.distanceMm,
        mathEvidenceLimitMm: mathParsed.limitMm,
        messageMm: msgParsed.distanceMm,
        messageMil: msgParsed.distanceMil,
      },
      errorMm: {
        vsHsg: errVsHsgMm !== null ? round4(errVsHsgMm) : null,
        vsFindingMath: errVsMathMm !== null ? round4(errVsMathMm) : null,
        vsFindingMessageMm: errVsMsgMm !== null ? round4(errVsMsgMm) : null,
        vsFindingMessageMilConverted: errVsMsgMilAsMm !== null ? round4(errVsMsgMilAsMm) : null,
      },
      markers: [fromMarkerCheck, toMarkerCheck],
      ok: Boolean(
        finding &&
          liveDist &&
          hsgDist &&
          liveExceedsLimit &&
          netsMatch &&
          mathLabelsMatch &&
          fromMarkerCheck.ok &&
          toMarkerCheck.ok &&
          errVsHsgMm !== null &&
          errVsMathMm !== null &&
          errVsMsgMm !== null &&
          errVsMsgMilAsMm !== null &&
          errVsHsgMm < thresholdMm &&
          errVsMathMm < thresholdMm &&
          errVsMsgMm < thresholdMm &&
          errVsMsgMilAsMm < thresholdMm,
      ),
    };
  }

  const targetChecksOk = Boolean(
    unitSanity.ok &&
      boardSummaryCheck.nonBlockingForTargetM4 &&
      perNetStats.every((n) => n.nonBlockingForTargetM4) &&
      samplePick.shortfalls.length === 0 &&
      sampleTracks.every((t) => t.ok) &&
      samplePads.every((p) => p.ok) &&
      distancePairs.every((d) => d.ok) &&
      (viaCheck === null || viaCheck.ok) &&
      primaryCheck?.ok &&
      globalMaxErrorMm < thresholdMm,
  );
  const hasUnconfirmedDiscrepancies = discrepancyDiagnostics.hasDiscrepancy;

  return {
    caseId: spec.id,
    caseKey: spec.key,
    folder: spec.folder,
    dumpMeta: {
      source: dump.source,
      capturedAt: dump.capturedAt ?? null,
      editorVersion: dump.editorVersion ?? null,
      isClient: dump.isClient ?? null,
      frontendUnit: dump.frontendUnit ?? null,
      unit: dump.unit,
      apisUsed: dump.apisUsed ?? [],
      counts: dump.counts ?? {
        lines: dump.lines.length,
        arcs: dump.arcs.length,
        vias: dump.vias.length,
        components: dump.components.length,
        pads: dump.pads.length,
      },
    },
    thresholdMm,
    maxErrorMm: round4(globalMaxErrorMm),
    rawMaxErrorMm: globalMaxErrorMm,
    strictBoardParity,
    hasUnconfirmedDiscrepancies,
    targetChecksOk,
    ok: targetChecksOk,
    unitSanity,
    boardSummaryCheck,
    ...(diagnosticLineProbes ? { diagnosticLineProbes } : {}),
    perNetStats,
    primaryCheck,
    sampleTrackShortfalls: samplePick.shortfalls,
    sampleTracks,
    samplePads,
    distancePairs,
    viaCheck,
  };
}

function captureLiveDumpForCase({
  runner,
  spec,
  sourceDir,
  timeoutMs,
  createdSessionIds,
  sessionCloseResults,
  getDiagnosticProbeIds,
}) {
  const beforeSourceDigest = computeProjectDigest(sourceDir);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-m4-${spec.key}-`));
  let createdSessionId = null;
  let closedOk = false;
  let closeError = null;
  let dump = null;
  let diagnosticLineProbes = null;
  let workingCopyDigestChanged = null;
  let captureError = null;

  try {
    copyProjectToEmptyDir(sourceDir, tmpDir);
    const beforeCopyDigest = computeProjectDigest(tmpDir);
    const manifest = resolveEprj3Project(tmpDir);
    const target = getBoardTarget(manifest);

    const opened = runner.open(tmpDir, true);
    if (!opened.ok || !opened.value?.sessionId) {
      throw new Error(`Failed to open headless EDA session for ${spec.id}: ${JSON.stringify(opened.error)}`);
    }
    createdSessionId = opened.value.sessionId;
    createdSessionIds.push(createdSessionId);

    const code = buildLivePcbDumpCode(target, { caseId: spec.id, caseKey: spec.key });
    const inv = runner.invoke(createdSessionId, code, timeoutMs);
    if (!inv.ok || !inv.value) {
      throw new Error(`Live PCB dump invoke failed for ${spec.id}: ${JSON.stringify(inv.error)}`);
    }
    dump = inv.value;
    validateLiveDump(dump, spec.id);

    // Optional read-only diagnostic probe for line IDs absent from getAll() while session is still open.
    const probeIds = typeof getDiagnosticProbeIds === 'function' ? getDiagnosticProbeIds(dump) : [];
    if (Array.isArray(probeIds) && probeIds.length > 0) {
      const probeCode = buildDiagnosticLineProbeCode(target.pcb, probeIds);
      const probeInv = runner.invoke(createdSessionId, probeCode, timeoutMs);
      if (probeInv.ok && probeInv.value) {
        diagnosticLineProbes = probeInv.value;
      } else {
        diagnosticLineProbes = {
          schemaVersion: 1,
          diagnosticOnly: true,
          error: probeInv?.error ?? 'diagnostic probe invoke failed',
          probes: probeIds.map((id) => ({
            primitiveId: id,
            inGetAllPrimitiveId: null,
            getReturned: false,
            error: String(probeInv?.error?.message ?? probeInv?.error ?? 'diagnostic probe invoke failed'),
            primitive: null,
          })),
        };
      }
    }

    const afterCopyDigest = computeProjectDigest(tmpDir);
    workingCopyDigestChanged = JSON.stringify(beforeCopyDigest) !== JSON.stringify(afterCopyDigest);
  } catch (err) {
    captureError = err instanceof Error ? err.message : String(err);
  } finally {
    if (createdSessionId) {
      try {
        const closed = runner.closeSession(createdSessionId, true);
        closedOk = Boolean(closed?.ok);
        if (!closedOk) closeError = closed?.error ?? 'closeSession returned ok=false';
      } catch (err) {
        closedOk = false;
        closeError = err instanceof Error ? err.message : String(err);
      }
      sessionCloseResults.push({
        caseId: spec.id,
        sessionId: createdSessionId,
        closedOk,
        closeError,
      });
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const afterSourceDigest = computeProjectDigest(sourceDir);
  const sourceUnchanged = JSON.stringify(beforeSourceDigest) === JSON.stringify(afterSourceDigest);

  return {
    dump,
    diagnosticLineProbes,
    captureError,
    sourceUnchanged,
    workingCopyDigestChanged,
  };
}

function verifySessionCleanup(runner, createdSessionIds) {
  const listRes = runner.sessionList();
  const listOk = Boolean(listRes?.ok && Array.isArray(listRes.value));
  const createdMatches = listOk
    ? listRes.value.filter((s) => createdSessionIds.includes(s.sessionId))
    : [];
  const isClosedStatus = (s) =>
    typeof s?.status === 'string' && s.status.trim().toLowerCase() === 'closed';
  const activeRemainingSessions = createdMatches
    .filter((s) => !isClosedStatus(s))
    .map((s) => ({
      sessionId: s.sessionId,
      status: s.status ?? null,
      origin: s.origin ?? null,
    }));
  const closedHistoricalSessions = createdMatches
    .filter((s) => isClosedStatus(s))
    .map((s) => ({
      sessionId: s.sessionId,
      status: s.status,
      origin: s.origin ?? null,
    }));
  const userSessionsUntouched = listOk
    ? listRes.value.filter((s) => s.origin === 'user').length
    : null;
  return {
    createdSessionIds,
    sessionListOk: listOk,
    remainingCreatedSessionIds: activeRemainingSessions.map((s) => s.sessionId),
    activeRemainingSessions,
    closedHistoricalSessionIds: closedHistoricalSessions.map((s) => s.sessionId),
    closedHistoricalSessions,
    userSessionsUntouched,
    ok: listOk && activeRemainingSessions.length === 0,
    ...(listOk ? {} : { sessionListError: listRes?.error ?? 'sessionList failed' }),
  };
}

export function runM4Measurement(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const caseKeys = options.cases ?? ['02', '03'];
  const thresholdMm = options.thresholdMm ?? DEFAULT_THRESHOLD_MM;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const dumpOnly = Boolean(options.dumpOnly);
  const dumpDir = options.dumpDir ? path.resolve(options.dumpDir) : null;
  const dumpsByCase = options.dumpsByCase ?? null;
  const probesByCase = options.probesByCase ?? null;
  const extraProbeLineIds = Array.isArray(options.probeLineIds) ? options.probeLineIds : [];
  const mode = dumpsByCase ? 'from_dump' : dumpOnly ? 'dump_only' : 'live';

  const runner =
    mode === 'from_dump'
      ? null
      : (options.runner ?? new LcedaRunner({ executable: options.executable, timeoutMs }));

  const createdSessionIds = [];
  const sessionCloseResults = [];
  const sourceIntegrity = {};
  const savedDumps = {};
  const cases = [];

  for (const key of caseKeys) {
    const spec = CASE_SPECS[key];
    if (!spec) throw new Error(`Unknown case key: ${key}`);
    const sourceDir = path.join(repoRoot, 'examples', spec.folder);
    const auditResult = dumpOnly ? null : auditProject(sourceDir);

    let dump;
    let diagnosticLineProbes = null;
    if (dumpsByCase) {
      dump = dumpsByCase[key];
      if (!dump) throw new Error(`Missing preloaded dump for ${spec.id}`);
      validateLiveDump(dump, spec.id);
      diagnosticLineProbes = probesByCase?.[key] ?? null;
      sourceIntegrity[spec.id] = { sourceUnchanged: null, note: 'from_dump mode (EDA not invoked)' };
    } else {
      const captured = captureLiveDumpForCase({
        runner,
        spec,
        sourceDir,
        timeoutMs,
        createdSessionIds,
        sessionCloseResults,
        getDiagnosticProbeIds: (rawDump) => {
          const ids = new Set(extraProbeLineIds);
          if (auditResult) {
            const liveCopperIds = new Set(
              rawDump.lines.filter((l) => isCopperLayerId(l.layerId)).map((l) => l.primitiveId),
            );
            for (const netObj of auditResult.hsg.netList) {
              for (const tr of netObj.tracks) {
                if (!liveCopperIds.has(tr.id)) ids.add(tr.id);
              }
            }
          }
          return [...ids].sort(compareCodeUnit);
        },
      });
      sourceIntegrity[spec.id] = {
        sourceUnchanged: captured.sourceUnchanged,
        workingCopyDigestChanged: captured.workingCopyDigestChanged,
      };
      if (captured.captureError || !captured.dump) {
        cases.push({
          caseId: spec.id,
          caseKey: spec.key,
          folder: spec.folder,
          strictBoardParity: false,
          hasUnconfirmedDiscrepancies: false,
          error: captured.captureError ?? 'Missing live dump',
          ok: false,
        });
        continue;
      }
      dump = captured.dump;
      diagnosticLineProbes = captured.diagnosticLineProbes;
      if (dumpDir) {
        fs.mkdirSync(dumpDir, { recursive: true });
        const dumpPath = path.join(dumpDir, spec.dumpFileName);
        fs.writeFileSync(dumpPath, JSON.stringify(dump, null, 2) + '\n', 'utf8');
        savedDumps[spec.id] = dumpPath;
        if (diagnosticLineProbes) {
          const probePath = path.join(dumpDir, spec.dumpFileName.replace(/\.dump\.json$/, '.probes.json'));
          fs.writeFileSync(probePath, JSON.stringify(diagnosticLineProbes, null, 2) + '\n', 'utf8');
        }
      }
    }

    if (dumpOnly) {
      cases.push({
        caseId: spec.id,
        caseKey: spec.key,
        folder: spec.folder,
        dumpSavedTo: savedDumps[spec.id] ?? null,
        dumpMeta: {
          source: dump.source,
          capturedAt: dump.capturedAt ?? null,
          editorVersion: dump.editorVersion ?? null,
          frontendUnit: dump.frontendUnit ?? null,
          unit: dump.unit,
          counts: dump.counts,
        },
        ...(diagnosticLineProbes ? { diagnosticLineProbes } : {}),
        ok: true,
      });
    } else {
      const compared = compareCaseMeasurement({
        spec,
        dump,
        auditResult,
        thresholdMm,
        diagnosticLineProbes,
      });
      cases.push({
        ...compared,
        ...(savedDumps[spec.id] ? { dumpSavedTo: savedDumps[spec.id] } : {}),
      });
    }
  }

  let sessionCleanup = null;
  if (runner) {
    const check = verifySessionCleanup(runner, createdSessionIds);
    const allClosedOk = sessionCloseResults.every((r) => r.closedOk);
    sessionCleanup = {
      ...check,
      closeResults: sessionCloseResults,
      allClosedOk,
      ok: check.ok && allClosedOk,
    };
  }

  const allSourcesUnchanged = Object.values(sourceIntegrity).every(
    (s) => s.sourceUnchanged === null || s.sourceUnchanged === true,
  );
  const strictBoardParity = dumpOnly ? null : cases.length === caseKeys.length && cases.every((c) => c.strictBoardParity === true);
  const hasUnconfirmedDiscrepancies = dumpOnly ? null : cases.some((c) => Boolean(c.hasUnconfirmedDiscrepancies));
  const ok = Boolean(
    cases.length === caseKeys.length &&
      cases.every((c) => c.ok) &&
      allSourcesUnchanged &&
      (sessionCleanup === null || sessionCleanup.ok),
  );

  return {
    schemaVersion: 1,
    mode,
    timestamp: new Date().toISOString(),
    node: process.version,
    thresholdMm,
    microSegmentMaxLengthMm: MICRO_SEGMENT_MAX_LENGTH_MM,
    maxNonTargetMicroSegments: MAX_NON_TARGET_MICRO_SEGMENTS,
    strictBoardParity,
    hasUnconfirmedDiscrepancies,
    ok,
    ...(sessionCleanup ? { sessionCleanup } : {}),
    sourceIntegrity,
    cases,
  };
}

function loadDumpFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function parseCliCases(raw) {
  if (!raw || raw === 'all') return ['02', '03'];
  if (raw === '02' || raw === '03') return [raw];
  throw new Error(`Invalid --case value "${raw}" (expected 02, 03, or all)`);
}

function printHelp() {
  console.log(`Usage: node scripts/measure-m4.mjs [options]

Independent M4 live-PCB measurement and comparison against CircuitGuard HSG & findings.

Options:
  --case <02|03|all>       Target benchmark case(s) (default: all)
  --out <path>             Write JSON report to path (default: tmp/m4-measurement.json unless --json)
  --json                   Print JSON report to stdout
  --dump-dir <dir>         Save raw native live EDA dumps (case02.dump.json / case03.dump.json)
  --dump-only              Only capture native live EDA dumps without running comparison
  --from-dump <dir>        Compare offline using saved dumps in <dir> (does not launch EDA)
  --case02-dump <file>     Explicit Case-02 native dump JSON (offline)
  --case03-dump <file>     Explicit Case-03 native dump JSON (offline)
  --probe-line-ids <ids>   Comma-separated line primitiveIds to probe via getAllPrimitiveId/get(id)
  --threshold-mm <num>     Strict tolerance threshold in mm (default: 0.1, requires error < threshold)
  --executable <path>      Explicit lceda-pro / easyeda-pro binary path
  --timeout-ms <num>       Per-invoke timeout in ms (default: 120000)
  --help                   Show this help text
`);
}

function main() {
  const { values } = parseArgs({
    options: {
      case: { type: 'string', default: 'all' },
      out: { type: 'string' },
      json: { type: 'boolean', default: false },
      'dump-dir': { type: 'string' },
      'dump-only': { type: 'boolean', default: false },
      'from-dump': { type: 'string' },
      'case02-dump': { type: 'string' },
      'case03-dump': { type: 'string' },
      'probe-line-ids': { type: 'string' },
      'threshold-mm': { type: 'string', default: String(DEFAULT_THRESHOLD_MM) },
      executable: { type: 'string' },
      'timeout-ms': { type: 'string', default: '120000' },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });

  if (values.help) {
    printHelp();
    return;
  }

  const caseKeys = parseCliCases(values.case);
  const thresholdMm = Number(values['threshold-mm']);
  const timeoutMs = Number(values['timeout-ms']);
  const probeLineIds = values['probe-line-ids']
    ? values['probe-line-ids'].split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  if (!Number.isFinite(thresholdMm) || thresholdMm <= 0) {
    throw new Error(`Invalid --threshold-mm: ${values['threshold-mm']}`);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000) {
    throw new Error(`Invalid --timeout-ms: ${values['timeout-ms']}`);
  }

  let dumpsByCase = null;
  let probesByCase = null;
  if (values['from-dump'] || values['case02-dump'] || values['case03-dump']) {
    if (values['dump-only']) {
      throw new Error('Cannot combine --dump-only with --from-dump / --case02-dump / --case03-dump');
    }
    dumpsByCase = {};
    probesByCase = {};
    for (const key of caseKeys) {
      const explicit = key === '02' ? values['case02-dump'] : values['case03-dump'];
      const filePath = explicit
        ? path.resolve(explicit)
        : path.resolve(values['from-dump'], CASE_SPECS[key].dumpFileName);
      dumpsByCase[key] = loadDumpFile(filePath);
      const probePath = filePath.replace(/\.dump\.json$/, '.probes.json');
      if (probePath !== filePath && fs.existsSync(probePath)) {
        probesByCase[key] = loadDumpFile(probePath);
      }
    }
  }

  const report = runM4Measurement({
    cases: caseKeys,
    thresholdMm,
    timeoutMs,
    dumpOnly: values['dump-only'],
    dumpDir: values['dump-dir'],
    dumpsByCase,
    probesByCase,
    probeLineIds,
    executable: values.executable,
  });

  const outPath = values.out
    ? path.resolve(values.out)
    : values.json
      ? null
      : path.resolve(DEFAULT_REPO_ROOT, DEFAULT_OUT_PATH);

  const jsonText = JSON.stringify(report, null, 2) + '\n';
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, jsonText, 'utf8');
  }

  if (values.json) {
    process.stdout.write(jsonText);
  } else {
    for (const c of report.cases) {
      if (c.error) {
        console.log(`[M4 FAIL] ${c.caseId}: ${c.error}`);
      } else if (report.mode === 'dump_only') {
        console.log(`[M4 dump] ${c.caseId}: counts=${JSON.stringify(c.dumpMeta.counts)} saved=${c.dumpSavedTo ?? 'inline'}`);
      } else {
        const diagCount = c.boardSummaryCheck?.discrepancyDiagnostics?.length ?? 0;
        console.log(
          `[M4 ${c.ok ? 'PASS' : 'FAIL'}] ${c.caseId}: strictBoardParity=${c.strictBoardParity} maxError=${c.maxErrorMm}mm (< ${c.thresholdMm}mm) primary=${c.primaryCheck?.ok} diag=${diagCount} samples(tracks=${c.sampleTracks.length}, pads=${c.samplePads.length}, dists=${c.distancePairs.length})`,
        );
      }
    }
    if (report.sessionCleanup) {
      console.log(
        `[M4 cleanup] ok=${report.sessionCleanup.ok} created=${report.sessionCleanup.createdSessionIds.length} activeRemaining=${report.sessionCleanup.remainingCreatedSessionIds.length} closedHistorical=${report.sessionCleanup.closedHistoricalSessionIds.length}`,
      );
    }
    if (outPath) console.log(`[M4 report] ${outPath}`);
  }

  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main();
}
