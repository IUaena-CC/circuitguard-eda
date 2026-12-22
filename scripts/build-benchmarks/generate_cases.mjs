import { completeFixtureFields } from './strict-fields.mjs';
import {
  CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY,
  pruneVerifiedCase02PadMicroSegments,
} from './micro-segment-guard.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LcedaRunner } from '../../src/bridge/lceda-runner.ts';
import { copyProjectToEmptyDir } from '../../src/fixer/working-copy.ts';
import { resolveEprj3Project } from '../../src/parser/index.ts';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const outputParent = path.join(repoRoot, 'tmp');
fs.mkdirSync(outputParent, { recursive: true });
const examplesRoot = fs.mkdtempSync(path.join(outputParent, 'generated-cases-'));
const lcedaProjectsRoot =
  process.env.LCEDA_PROJECTS_DIR ?? path.join(os.homedir(), 'Documents', 'LCEDA-Pro', 'projects');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Resolve LCSC device definitions and PCF8574 once for all 5 cases.
 */
async function resolveDevices(runner, sid) {
  const code = `
const lcscIds = [
  'C20504437', 'C165948', 'C15850', 'C15008', 'C14663',
  'C6187', 'C6186', 'C78988', 'C167220',
  'C4216', 'C23162', 'C25804', 'C21190',
  'C529331', 'C6482', 'C15127', 'C2286', 'C6986'
];
const byLcsc = {};
for (const cid of lcscIds) {
  const res = await eda.lib_Device.getByLcscIds(cid);
  const it = Array.isArray(res) ? res[0] : res;
  if (!it) throw new Error('Device not found for ' + cid);
  byLcsc[cid] = {
    lcsc: cid,
    uuid: it.uuid,
    libraryUuid: it.libraryUuid,
    name: it.name,
    mpn: it.manufacturerId || it.name,
  };
}
const pcfList = await eda.lib_Device.search('PCF8574AT/3,518', '0819f05c4eef4c71ace90d822a990e87', undefined, undefined, 5, 1);
const pcf = (pcfList || [])[0];
return {
  byLcsc,
  pcf: pcf ? { uuid: pcf.uuid, libraryUuid: pcf.libraryUuid, name: pcf.name } : { uuid: 'c1a8ebd9b2254e5397944f7971a162e9', libraryUuid: '0819f05c4eef4c71ace90d822a990e87', name: 'PCF8574AT/3,518' }
};
`;
  for (let attempt = 1; attempt <= 5; attempt++) {
    await sleep(attempt * 2000);
    const res = runner.invoke(sid, code, 60_000);
    if (res.ok) return res.value;
    const msg = JSON.stringify(res.error ?? {});
    if (msg.includes('DOCUMENT_NOT_READY') || msg.includes('尚未初始化完成')) {
      continue;
    }
    throw new Error(`resolveDevices failed: ${msg}`);
  }
  throw new Error('resolveDevices failed after 5 attempts');
}

/**
 * Create a project, draw schematic, import PCB, place parts, route, and save.
 */
async function buildSingleBenchmarkCase(runner, sid, spec) {
  const uniqueTag = Date.now().toString(36);
  const tmpSlug = `cg-tmp-${spec.slug}-${uniqueTag}`;
  const tmpTitle = `${spec.title}-${uniqueTag}`;
  const tmpDir = path.join(lcedaProjectsRoot, tmpSlug);
  if (fs.existsSync(tmpDir)) throw new Error('Temporary project already exists: ' + tmpDir);

  const remoteCode = `
const spec = ${JSON.stringify({ ...spec, tmpName: tmpSlug, tmpTitle })};
const projectUuid = await eda.dmt_Project.createProject(spec.tmpTitle, spec.tmpName, undefined, undefined, spec.description);
if (!projectUuid) throw new Error('createProject failed for ' + spec.tmpName);
await eda.dmt_Project.waitForReady(projectUuid, 60000);
const opened = await eda.dmt_Project.openProject(projectUuid);
if (!opened) throw new Error('openProject failed for ' + projectUuid);
await eda.dmt_Project.waitForReady(projectUuid, 60000);

if ((await eda.dmt_Project.getCurrentProjectInfo())?.uuid !== projectUuid) throw new Error('Wrong active project');
let boards = await eda.dmt_Board.getAllBoardsInfo();
if (!boards || boards.length === 0) {
  await eda.dmt_Board.createBoard();
  await eda.dmt_Project.waitForReady(projectUuid, 60000);
  boards = await eda.dmt_Board.getAllBoardsInfo();
}
const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
const pcbsInit = await eda.dmt_Pcb.getAllPcbsInfo();
if (boards?.length !== 1 || schematics?.length !== 1 || schematics[0].page?.length !== 1 ||
    pcbsInit?.length !== 1 || boards[0].schematic?.uuid !== schematics[0].uuid ||
    boards[0].pcb?.uuid !== pcbsInit[0].uuid) throw new Error('Ambiguous new project, no documents will be deleted');
const sch = schematics[0];
const page = sch.page[0];
const identity = { projectId: projectUuid, schematicName: sch.name, pageName: page.name };

const schTab = await eda.dmt_EditorControl.openDocument(page.uuid);
if (!schTab || !(await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000))) throw new Error('SCH not ready');

const sideOffset = (side, len) => {
  switch (side) {
    case 'left': return [-len, 0];
    case 'right': return [len, 0];
    case 'top': return [0, len];
    case 'bottom': return [0, -len];
    default: return [len, 0];
  }
};

for (const comp of spec.schematicComponents) {
  const addRes = await eda.sch_SourcePrimitiveComponent.add({
    ...identity,
    libraryUuid: comp.libraryUuid,
    name: comp.name,
    x: comp.schX,
    y: comp.schY,
    designator: comp.designator,
    rotation: comp.rot || 0,
    mirror: false,
  });
  if (!addRes.ok) {
    throw new Error('Add component ' + comp.designator + ' failed: ' + addRes.error?.code + ' ' + addRes.error?.message);
  }
  const primitiveId = addRes.value.primitiveId;
  const geomRes = await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId });
  if (!geomRes.ok) {
    throw new Error('getGeometry ' + comp.designator + ' failed: ' + geomRes.error?.message);
  }

  for (let idx = 0; idx < geomRes.value.length; idx++) {
    const pin = geomRes.value[idx];
    let target = comp.pins[pin.pinNumber];
    if (!target && comp.pinByIndex) {
      target = comp.pinByIndex[idx];
    }
    if (!target || target === 'NC') {
      await eda.sch_SourcePin.setNoConnect({
        ...identity,
        primitiveId,
        pinId: pin.pinId,
        noConnect: true,
      });
    } else {
      const [dx, dy] = sideOffset(pin.side, 20);
      const wRes = await eda.sch_SourcePrimitiveWire.add({
        ...identity,
        line: [[pin.x, pin.y], [pin.x + dx, pin.y + dy]],
        net: target,
      });
      if (!wRes.ok) {
        throw new Error('Wire failed on ' + comp.designator + '.' + pin.pinNumber + ': ' + wRes.error?.message);
      }
    }
  }
}

await eda.sch_SourceDocument.waitForPersistReady({ projectId: projectUuid, timeoutMs: 60000 });
await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
await eda.sch_Document.save();

// PCB import & layout
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (pcbs?.length !== 1 || pcbs[0].uuid !== boards[0].pcb.uuid) throw new Error('PCB changed');
const pcbUuid = pcbs[0].uuid;
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!pcbTab || !(await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000))) throw new Error('PCB not ready');
await eda.dmt_EditorControl.activateDocument(pcbTab);

const imported = await eda.pcb_Document.importChanges(sch.uuid, true);
if (!imported) throw new Error('importChanges returned false');

// Outline on layer 11
const existingOutlines = await eda.pcb_PrimitivePolyline.getAllPrimitiveId(undefined, 11);
if (existingOutlines && existingOutlines.length > 0) {
  await eda.pcb_PrimitivePolyline.delete(existingOutlines);
}
const w = spec.outline.widthMil;
const h = spec.outline.heightMil;
const closedPoly = eda.pcb_MathPolygon.createPolygon([0, 0, 'L', w, 0, w, -h, 0, -h, 0, 0]);
await eda.pcb_PrimitivePolyline.create('', 11, closedPoly, 10, false);

// Place components cleanly
const pcbComps = await eda.pcb_PrimitiveComponent.getAll();
const posMap = {};
for (const c of spec.schematicComponents) {
  posMap[c.designator] = { x: c.pcbX, y: c.pcbY, rot: c.pcbRot || 0 };
}
for (const pc of pcbComps) {
  const des = pc.getState_Designator();
  const pos = posMap[des];
  if (pos) {
    await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
      x: pos.x,
      y: pos.y,
      rotation: pos.rot,
      layer: 1,
    });
  }
}

// Optional physical keepout / via obstacles before routing (e.g. Case-05A bottleneck)
if (Array.isArray(spec.preRouteKeepouts)) {
  for (const k of spec.preRouteKeepouts) {
    const poly = eda.pcb_MathPolygon.createPolygon(k.polygon);
    await eda.pcb_PrimitiveRegion.create(k.layer ?? 12, poly, k.ruleType ?? [2, 5], k.name ?? 'CG_KEEPOUT', 10, k.locked ?? true);
  }
}

// Optional DRC custom rule before routing (e.g. 6 mil VBUS rule in Case-02)
if (spec.thinNetRule) {
  const origCfg = await eda.pcb_Drc.getCurrentRuleConfiguration();
  const newCfg = JSON.parse(JSON.stringify(origCfg.config));
  const tpl = JSON.parse(JSON.stringify(newCfg.Physics.Track.copperThickness1oz));
  const ruleName = spec.thinNetRule.ruleName;
  const widthMm = spec.thinNetRule.widthMil * 0.0254;
  tpl.editName = ruleName;
  tpl.isSetDefault = false;
  for (const lk of Object.keys(tpl.form?.data || {})) {
    tpl.form.data[lk].minValue = Math.min(0.15, widthMm);
    tpl.form.data[lk].defaultValue = widthMm;
    tpl.form.data[lk].maxValue = 2.54;
  }
  newCfg.Physics.Track[ruleName] = tpl;
  await eda.pcb_Drc.overwriteCurrentRuleConfiguration(newCfg);
  await eda.pcb_Drc.createNetClass(spec.thinNetRule.className, spec.thinNetRule.nets, { r: 255, g: 100, b: 0, alpha: 1 });
  const netRules = await eda.pcb_Drc.getNetRules();
  for (const entry of netRules) {
    if (entry.type === 'netClass' && entry.name === spec.thinNetRule.className) {
      entry.Track = ruleName;
      if (Array.isArray(entry.sub)) {
        for (const s of entry.sub) s.Track = ruleName;
      }
    }
  }
  await eda.pcb_Drc.overwriteNetRules(netRules);
}

const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('rt-' + Math.random(), ms, r));
const optComp = typeof EPCB_AutoRoutingOptimization !== 'undefined' ? EPCB_AutoRoutingOptimization.COMPLETION : 1;
const modeKeep = typeof EPCB_AutoRoutingExistingPrimitiveMode !== 'undefined' ? EPCB_AutoRoutingExistingPrimitiveMode.KEEP : 'keep';

const job = await eda.pcb_Document.startAutoRouting({
  optimization: optComp,
  existingPrimitiveMode: modeKeep,
  engineConfig: spec.routeEngineConfig,
});
let rtStatus = null;
for (let i = 0; i < 60; i++) {
  await sleep(2000);
  rtStatus = await eda.pcb_Document.getAutoJobStatus(job.jobId);
  if (rtStatus?.state === 'completed') break;
  if (['failed', 'error', 'cancelled', 'canceled'].includes(rtStatus?.state)) throw new Error('Routing failed');
}
if (rtStatus?.state !== 'completed') {
  await eda.pcb_Document.cancelAutoJob(job.jobId);
  throw new Error('Routing timed out, generation stopped');
}

// Enforce exact track width on specified net if autorouter fell back to global default
if (spec.thinNetRule) {
  const allTop = await eda.pcb_PrimitiveLine.getAllPrimitiveId(spec.thinNetRule.nets[0], 1) || [];
  const allBot = await eda.pcb_PrimitiveLine.getAllPrimitiveId(spec.thinNetRule.nets[0], 2) || [];
  for (const lid of [...allTop, ...allBot]) {
    try {
      await eda.pcb_PrimitiveLine.modify(lid, { lineWidth: spec.thinNetRule.widthMil });
    } catch {}
  }
}

await eda.pcb_Document.save();
const ratlines = await eda.pcb_Document.getRatlines({ limit: 100 });
const drcPassed = await eda.pcb_Drc.check(true, false, false);
const projInfo = await eda.dmt_Project.getCurrentProjectInfo();

// Read-only native snapshot ONLY when the case explicitly enables the verified Case-02 micro-stub guard.
// Note: captured before reopen; if the editor retains <=0.1mil lines until reload, the guard fails closed (prunes 0).
let nativeSnapshot = null;
if (spec.verifiedPadMicroSegmentPrune) {
  const allowedDesignators = new Set((spec.verifiedPadMicroSegmentPrune.allowedPads || []).map((p) => p.designator));
  const rawNativeLines = await eda.pcb_PrimitiveLine.getAll();
  const rawNativeLineIds = await eda.pcb_PrimitiveLine.getAllPrimitiveId();
  const nativeLineGetAllIds = Array.isArray(rawNativeLines)
    ? rawNativeLines.map((l) => String(l.getState_PrimitiveId?.() ?? '').trim()).filter(Boolean)
    : [];
  const nativeLineGetAllPrimitiveIds = Array.isArray(rawNativeLineIds)
    ? rawNativeLineIds.map((id) => String(id ?? '').trim()).filter(Boolean)
    : [];
  const nativePads = [];
  const compsNow = await eda.pcb_PrimitiveComponent.getAll();
  if (Array.isArray(compsNow)) {
    for (const comp of compsNow) {
      const des = String(comp.getState_Designator?.() ?? '').trim();
      if (!allowedDesignators.has(des)) continue;
      const compId = String(comp.getState_PrimitiveId?.() ?? '').trim();
      if (!compId) continue;
      const pins = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(compId);
      if (!Array.isArray(pins)) continue;
      for (const pin of pins) {
        nativePads.push({
          designator: des,
          padNumber: String(pin.getState_PadNumber?.() ?? '').trim(),
          net: String(pin.getState_Net?.() ?? '').trim(),
          layerId: pin.getState_Layer?.(),
          x: pin.getState_X?.(),
          y: pin.getState_Y?.(),
          rotation: typeof pin.getState_Rotation === 'function' ? pin.getState_Rotation() : 0,
          padShape: typeof pin.getState_Pad === 'function' ? pin.getState_Pad() : null,
        });
      }
    }
  }
  nativeSnapshot = {
    editorVersion:
      eda.sys_Environment && typeof eda.sys_Environment.getEditorCurrentVersion === 'function'
        ? eda.sys_Environment.getEditorCurrentVersion()
        : null,
    drcPassed,
    ratlineTotal: ratlines?.total ?? ratlines?.items?.length ?? 0,
    nativeLineGetAllIds,
    nativeLineGetAllPrimitiveIds,
    nativePads,
  };
}

return {
  projectUuid,
  projectInfo: projInfo,
  ratlineTotal: ratlines?.total ?? ratlines?.items?.length ?? 0,
  drcPassed,
  rtStatus,
  nativeSnapshot,
};
`;

  const res = runner.invoke(sid, remoteCode, 180_000);
  if (!res.ok) {
    throw new Error(`Failed building ${spec.slug}: ${JSON.stringify(res.error)}`);
  }

  // Locate generated folder on disk
  let actualSrc = tmpDir;
  if (!fs.existsSync(actualSrc)) {
    const dirs = fs
      .readdirSync(lcedaProjectsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.includes(uniqueTag) && d.name.includes(spec.slug))
      .map((d) => path.join(lcedaProjectsRoot, d.name));
    if (dirs.length !== 1) throw new Error(`Generated project directory missing or ambiguous for ${spec.slug}`);
    actualSrc = dirs[0];
  }

  // Give JLCEDA half a second to flush any async file writes before copying
  await sleep(500);

  const dstDir = path.join(examplesRoot, spec.folderName);
  copyProjectToEmptyDir(actualSrc, dstDir);

  // Restore clean project display name in copied .eprj3 manifest
  const manifestFiles = fs.readdirSync(dstDir).filter((f) => f.toLowerCase().endsWith('.eprj3'));
  for (const mf of manifestFiles) {
    const mPath = path.join(dstDir, mf);
    const mObj = JSON.parse(fs.readFileSync(mPath, 'utf8'));
    mObj.name = spec.title;
    fs.writeFileSync(mPath, JSON.stringify(mObj, null, 2), 'utf8');
  }

  if (spec.configJson) {
    fs.writeFileSync(
      path.join(dstDir, 'circuitguard.config.json'),
      JSON.stringify(spec.configJson, null, 2) + '\n',
      'utf8',
    );
  }

  if (spec.postProcessCustomAsic) {
    applyCustomAsicPatch(dstDir);
  }

  fs.writeFileSync(path.join(dstDir, 'README.md'), spec.readme, 'utf8');

  // Index cleanup is deliberately left to the owner. Never remove projects by name.
  console.log('Generated EDA project retained at ' + actualSrc);
  return {
    folder: dstDir,
    ratlineTotal: res.value.ratlineTotal,
    drcPassed: res.value.drcPassed,
    nativeSnapshot: res.value.nativeSnapshot ?? null,
  };
}

/**
 * Rewrite U1's device metadata inside Case-05b copied files so it represents an
 * unknown proprietary ASIC (`CUSTOM_ASIC_X1`) with zero pre-seeded voltage/IO parameters.
 */
function applyCustomAsicPatch(projectDir) {
  const replaceAttributesInStream = (filePath, customFields) => {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    const updated = lines.map((line) => {
      if (!line.trim()) return line;
      const sep = line.indexOf('||');
      if (sep === -1) return line;
      const headerStr = line.slice(0, sep);
      let payloadStr = line.slice(sep + 2);
      const hadPipe = payloadStr.endsWith('|');
      if (hadPipe) payloadStr = payloadStr.slice(0, -1);

      let header;
      let payload;
      try {
        header = JSON.parse(headerStr);
        payload = payloadStr ? JSON.parse(payloadStr) : null;
      } catch {
        return line;
      }

      if (header.type === 'META' && payload?.attributes && payload.attributes['Supplier Part'] === 'C6986') {
        payload.title = customFields.mpn;
        payload.description = 'Unknown proprietary sensor ASIC (offline verification case)';
        payload.attributes = {
          ...payload.attributes,
          'Manufacturer Part': customFields.mpn,
          'Supplier Part': '',
          Name: customFields.mpn,
          DeviceName: customFields.mpn,
          'LCSC Part Name': customFields.descName,
          Description: customFields.descName,
          Datasheet: '',
        };
      } else if (header.type === 'ATTR' && payload?.value === 'C6986') {
        payload.value = '';
      } else if (header.type === 'ATTR' && payload?.value === 'TLC555CDR') {
        payload.value = customFields.mpn;
      } else if (header.type === 'COMPONENT' && payload?.attrs?.DeviceName && String(payload.attrs.DeviceName).includes('TLC555CDR')) {
        payload.attrs.DeviceName = String(payload.attrs.DeviceName).replace(/TLC555CDR/g, customFields.mpn);
      }

      return `${JSON.stringify(header)}||${payload === null ? '' : JSON.stringify(payload)}${hadPipe ? '|' : ''}`;
    });
    fs.writeFileSync(filePath, updated.join('\n'), 'utf8');
  };

  const schFile = path.join(projectDir, 'sch/Schematic1/p1.esch2');
  const pcbDir = path.join(projectDir, 'pcb');
  const pcbFileName = fs.readdirSync(pcbDir).find((f) => f.toLowerCase().endsWith('.epcb2'));
  const patch = { mpn: 'CUSTOM_ASIC_X1', descName: 'Proprietary Sensor ASIC' };
  replaceAttributesInStream(schFile, patch);
  if (pcbFileName) {
    replaceAttributesInStream(path.join(pcbDir, pcbFileName), patch);
  }
}

async function main() {
  const runner = new LcedaRunner();
  const openRes = runner.open(undefined, true);
  if (!openRes.ok || !openRes.value?.sessionId) {
    throw new Error(`Failed to open headless lceda-pro session: ${JSON.stringify(openRes)}`);
  }
  const sid = openRes.value.sessionId;

  try {
    console.log('Generating independent copies under ' + examplesRoot);
    const devs = await resolveDevices(runner, sid);
    const d = (cid) => {
      const hit = devs.byLcsc[cid];
      if (!hit) throw new Error(`Device ${cid} not resolved`);
      return hit;
    };

    const cases = [
      {
        slug: 'case01',
        folderName: '01_ldo_dcdc_overvoltage',
        title: 'Case01-Overvoltage-Derating',
        tmpName: 'CG_BENCH_TMP_case01',
        description: 'CircuitGuard Case-01: SY8089 feedback overvoltage (4.81V -> 3.3V MCU) + 6.3V cap on 12V input',
        outline: { widthMil: 2100, heightMil: 1200 },
        schematicComponents: [
          { ...d('C20504437'), designator: 'J1', schX: 150, schY: 600, pcbX: 160, pcbY: -350, pins: { '1': 'VIN_12V', '2': 'GND' } },
          { ...d('C15008'), designator: 'C1', schX: 280, schY: 600, pcbX: 720, pcbY: -140, pins: { '1': 'VIN_12V', '2': 'GND' } },
          { ...d('C6187'), designator: 'U1', schX: 430, schY: 600, pcbX: 660, pcbY: -350, pins: { '3': 'VIN_12V', '1': 'GND', '2': 'VCC_5V', '4': 'VCC_5V' } },
          { ...d('C15850'), designator: 'C2', schX: 570, schY: 600, pcbX: 920, pcbY: -350, pins: { '1': 'VCC_5V', '2': 'GND' } },
          { ...d('C78988'), designator: 'U2', schX: 720, schY: 600, pcbX: 1140, pcbY: -350, pins: { '4': 'VCC_5V', '1': 'VCC_5V', '2': 'GND', '3': 'SW_LX', '5': 'FB_NODE' } },
          { ...d('C167220'), designator: 'L1', schX: 880, schY: 600, pcbX: 1460, pcbY: -220, pins: {}, pinByIndex: ['SW_LX', 'VDD_MCU'] },
          { ...d('C4216'), designator: 'R1', schX: 880, schY: 480, pcbX: 1140, pcbY: -600, pins: { '1': 'VDD_MCU', '2': 'FB_NODE' } },
          { ...d('C23162'), designator: 'R2', schX: 880, schY: 400, pcbX: 1140, pcbY: -760, pins: { '1': 'FB_NODE', '2': 'GND' } },
          { ...d('C15850'), designator: 'C3', schX: 1000, schY: 600, pcbX: 1340, pcbY: -600, pins: { '1': 'VDD_MCU', '2': 'GND' } },
          { ...d('C14663'), designator: 'C4', schX: 1000, schY: 500, pcbX: 1760, pcbY: -880, pins: { '1': 'VDD_MCU', '2': 'GND' } },
          { ...d('C529331'), designator: 'U3', schX: 1020, schY: 320, pcbX: 1760, pcbY: -600, pins: { '4': 'VDD_MCU', '5': 'GND' } },
        ],
        readme: `# Case-01: Power Tree Overvoltage & Capacitor Derating\n\n## Planted Faults\n1. **PWR_FB_OVER_VOLTAGE**: \`U2\` (\`SY8089AAAC\`, \`Vref = 0.6V\`) feedback divider uses \`R1 = 33kΩ (C4216)\` & \`R2 = 4.7kΩ (C23162)\`, yielding \`4.81V\` directly into \`U3\` (\`STM32G030K6T6\`, \`VDD_max = 3.6V\`).\n2. **CAP_DERATING_VIOLATION**: \`C1\` (\`CL31A107MQHNNNE\`, \`6.3V\`) sits on \`VIN_12V (12V)\`.\n`,
      },
      {
        slug: 'case02',
        folderName: '02_typec_i2c_power_track',
        title: 'Case02-TypeC-I2C-ThinTrack',
        tmpName: 'CG_BENCH_TMP_case02',
        description: 'CircuitGuard Case-02: Missing Type-C CC pull-downs + missing I2C pull-ups + 6mil VBUS @ 1.5A',
        outline: { widthMil: 2250, heightMil: 1200 },
        thinNetRule: { ruleName: 'CG_THIN_6MIL', className: 'THIN_VBUS', nets: ['VBUS'], widthMil: 6 },
        configJson: { netCurrentsA: { VBUS: 1.5 } },
        verifiedPadMicroSegmentPrune: CASE02_VERIFIED_PAD_MICRO_SEGMENT_POLICY,
        schematicComponents: [
          { ...d('C165948'), designator: 'J1', schX: 180, schY: 580, pcbX: 185, pcbY: -500, pcbRot: 270, pins: { A4B9: 'VBUS', B4A9: 'VBUS', A1B12: 'GND', B1A12: 'GND', '1': 'GND', '2': 'GND', '3': 'GND', '4': 'GND', A5: 'NC', B5: 'NC' } },
          { ...d('C15850'), designator: 'C1', schX: 340, schY: 580, pcbX: 780, pcbY: -240, pins: { '1': 'VBUS', '2': 'GND' } },
          { ...d('C6186'), designator: 'U1', schX: 520, schY: 580, pcbX: 760, pcbY: -450, pins: { '3': 'VBUS', '1': 'GND', '2': 'VCC_3V3', '4': 'VCC_3V3' } },
          { ...d('C15850'), designator: 'C2', schX: 680, schY: 580, pcbX: 1020, pcbY: -450, pins: { '1': 'VCC_3V3', '2': 'GND' } },
          { ...d('C6482'), designator: 'U2', schX: 840, schY: 580, pcbX: 1280, pcbY: -360, pins: { '1': 'GND', '2': 'GND', '3': 'GND', '4': 'GND', '7': 'GND', '8': 'VCC_3V3', '5': 'I2C_SDA', '6': 'I2C_SCL' } },
          { ...d('C14663'), designator: 'C3', schX: 840, schY: 440, pcbX: 1280, pcbY: -560, pins: { '1': 'VCC_3V3', '2': 'GND' } },
          { ...d('C529331'), designator: 'U3', schX: 1020, schY: 580, pcbX: 1720, pcbY: -520, pins: { '4': 'VCC_3V3', '5': 'GND', '30': 'I2C_SCL', '31': 'I2C_SDA' } },
          { ...d('C14663'), designator: 'C4', schX: 1020, schY: 360, pcbX: 1720, pcbY: -820, pins: { '1': 'VCC_3V3', '2': 'GND' } },
          { ...d('C20504437'), designator: 'J2', schX: 340, schY: 360, pcbX: 2080, pcbY: -520, pcbRot: 90, pins: { '1': 'VBUS', '2': 'GND' } },
        ],
        readme: `# Case-02: Type-C CC Missing + I2C Missing Pull-Up + Undersized Power Trace\n\n## Planted Faults\n1. **TYPEC_MISSING_CC_PD**: \`J1\` Type-C \`A5(CC1)\` and \`B5(CC2)\` marked NC without \`5.1kΩ\` pull-down resistors.\n2. **I2C_MISSING_PULLUP**: \`I2C_SDA\` and \`I2C_SCL\` between \`U2\` (\`AT24C256C\`) and \`U3\` (\`STM32G030K6T6\`) lack pull-up resistors.\n3. **PCB_TRACE_CURRENT_UNDERSIZE**: \`VBUS\` (\`1.5A\` load, IPC-2221 min \`20.66mil\`) routed at \`6mil\`.\n`,
      },
      {
        slug: 'case03',
        folderName: '03_level_mismatch_decoupling',
        title: 'Case03-LevelMismatch-Decoupling',
        tmpName: 'CG_BENCH_TMP_case03',
        description: 'CircuitGuard Case-03: 5V->3.3V IO direct drive + reversed P-MOS S/D + >25mm decoupling cap',
        outline: { widthMil: 2300, heightMil: 1200 },
        schematicComponents: [
          { ...d('C20504437'), designator: 'J1', schX: 160, schY: 600, pcbX: 160, pcbY: -280, pins: { '1': 'VIN_RAW_5V', '2': 'GND' } },
          { ...d('C15127'), designator: 'Q1', schX: 300, schY: 600, pcbX: 360, pcbY: -280, pins: { '1': 'GND', '2': 'VIN_RAW_5V', '3': 'VCC_5V' } },
          { ...d('C15850'), designator: 'C1', schX: 440, schY: 600, pcbX: 560, pcbY: -280, pins: { '1': 'VCC_5V', '2': 'GND' } },
          { ...d('C6186'), designator: 'U1', schX: 580, schY: 600, pcbX: 500, pcbY: -640, pins: { '3': 'VCC_5V', '1': 'GND', '2': 'VDD_3V3', '4': 'VDD_3V3' } },
          { ...d('C15850'), designator: 'C4', schX: 440, schY: 340, pcbX: 200, pcbY: -640, pins: { '1': 'VDD_3V3', '2': 'GND' } },
          { ...devs.pcf, designator: 'U2', schX: 760, schY: 600, pcbX: 1000, pcbY: -280, pins: { '16': 'VCC_5V', '1': 'GND', '2': 'GND', '3': 'GND', '8': 'GND', '14': 'I2C_SCL', '15': 'I2C_SDA', '4': 'SENSOR_5V_OUT' } },
          { ...d('C14663'), designator: 'C2', schX: 760, schY: 440, pcbX: 1000, pcbY: -580, pins: { '1': 'VCC_5V', '2': 'GND' } },
          { ...d('C23162'), designator: 'R1', schX: 580, schY: 440, pcbX: 1340, pcbY: -240, pins: { '1': 'VDD_3V3', '2': 'I2C_SDA' } },
          { ...d('C23162'), designator: 'R2', schX: 580, schY: 360, pcbX: 1340, pcbY: -380, pins: { '1': 'VDD_3V3', '2': 'I2C_SCL' } },
          { ...d('C529331'), designator: 'U3', schX: 980, schY: 560, pcbX: 1940, pcbY: -580, pins: { '4': 'VDD_3V3', '5': 'GND', '7': 'SENSOR_5V_OUT', '30': 'I2C_SCL', '31': 'I2C_SDA' } },
          { ...d('C14663'), designator: 'C3', schX: 440, schY: 440, pcbX: 840, pcbY: -760, pins: { '1': 'VDD_3V3', '2': 'GND' } },
        ],
        readme: `# Case-03: 5V->3.3V Level Mismatch, Reversed P-MOS & Far Decoupling Capacitor\n\n## Planted Faults\n1. **IO_LEVEL_EXCEED_MAX**: \`U2\` (\`PCF8574AT\`, powered at \`5V\`) drives \`P0 -> SENSOR_5V_OUT\` directly into \`U3\` (\`STM32G030K6T6\`, \`VDD = 3.3V\`, non-5V-tolerant \`PA0\`).\n2. **MOS_BODY_DIODE_REVERSE**: \`Q1\` (\`AO3401A\`) has \`S\` connected to external input \`J1\` (\`VIN_RAW_5V\`) and \`D\` to downstream \`VCC_5V\`.\n3. **PCB_DECOUPLING_TOO_FAR**: \`C3\` (\`VDD_3V3\`) sits on the far left of the PCB \`~26mm\` away from \`U3\` pad \`4\` (\`VDD\`).\n`,
      },
      {
        slug: 'case05a',
        folderName: '05a_conflict_rollback',
        title: 'Case05a-ConflictRollback',
        tmpName: 'CG_BENCH_TMP_case05a',
        description: 'CircuitGuard Case-05A: Tightly routed board requiring 45mil power track width rollback test',
        outline: { widthMil: 900, heightMil: 650 },
        configJson: { minPowerTrackWidthMil: 45 },
        preRouteKeepouts: [
          {
            name: 'CG_BOTTLENECK_TOP',
            layer: 12,
            ruleType: [5],
            polygon: [295, 0, 'L', 315, 0, 315, -302, 295, -302, 295, 0],
            locked: true,
          },
          {
            name: 'CG_BOTTLENECK_MID',
            layer: 12,
            ruleType: [5],
            polygon: [295, -338, 'L', 315, -338, 315, -502, 295, -502, 295, -338],
            locked: true,
          },
          {
            name: 'CG_BOTTLENECK_BOT',
            layer: 12,
            ruleType: [5],
            polygon: [295, -538, 'L', 315, -538, 315, -650, 295, -650, 295, -538],
            locked: true,
          },
        ],
        schematicComponents: [
          { ...d('C20504437'), designator: 'J1', schX: 200, schY: 500, pcbX: 150, pcbY: -320, pins: { '1': 'VBUS', '2': 'GND' } },
          { ...d('C15850'), designator: 'C1', schX: 360, schY: 500, pcbX: 380, pcbY: -220, pins: { '1': 'VBUS', '2': 'GND' } },
          { ...d('C21190'), designator: 'R1', schX: 520, schY: 500, pcbX: 380, pcbY: -420, pins: { '1': 'VBUS', '2': 'LED_A' } },
          { ...d('C2286'), designator: 'LED1', schX: 680, schY: 500, pcbX: 580, pcbY: -320, pins: { '1': 'LED_A', '2': 'GND' } },
          { ...d('C20504437'), designator: 'J2', schX: 820, schY: 500, pcbX: 760, pcbY: -320, pcbRot: 180, pins: { '1': 'VBUS', '2': 'GND' } },
        ],
        readme: `# Case-05A: Rule Conflict & Rollback Benchmark\n\nCompact 2-layer board routed at \`10mil\` with narrow component clearance and \`circuitguard.config.json\` requesting \`minPowerTrackWidthMil: 45\`. Used to verify both \`PCB_TRACE_CURRENT_UNDERSIZE\` detection and safe transaction rollback.\n`,
      },
      {
        slug: 'case05b',
        folderName: '05b_unknown_part_offline',
        title: 'Case05b-UnknownPartOffline',
        tmpName: 'CG_BENCH_TMP_case05b',
        description: 'CircuitGuard Case-05B: Unknown custom ASIC with no library/datasheet specs (offline guardrail)',
        outline: { widthMil: 1000, heightMil: 700 },
        postProcessCustomAsic: true,
        schematicComponents: [
          { ...d('C20504437'), designator: 'J1', schX: 200, schY: 500, pcbX: 180, pcbY: -350, pins: { '1': 'VCC_3V3', '2': 'GND' } },
          { ...d('C14663'), designator: 'C1', schX: 360, schY: 500, pcbX: 430, pcbY: -350, pins: { '1': 'VCC_3V3', '2': 'GND' } },
          { ...d('C6986'), designator: 'U1', schX: 560, schY: 500, pcbX: 580, pcbY: -350, pins: { '1': 'GND', '8': 'VCC_3V3', '4': 'VCC_3V3', '2': 'SIG_IO' } },
          { ...d('C25804'), designator: 'R1', schX: 760, schY: 500, pcbX: 800, pcbY: -350, pins: { '1': 'VCC_3V3', '2': 'SIG_IO' } },
        ],
        readme: `# Case-05B: Unknown Part Offline Degradation Benchmark\n\nContains a proprietary IC \`U1\` (\`CUSTOM_ASIC_X1\`) with no LCSC ID or Datasheet specs. Verifies CircuitGuard labels \`U1\` as \`UNKNOWN (Low Confidence)\` and produces zero hallucinated \`critical\` errors.\n`,
      },
    ];

    const onlyIdx = process.argv.indexOf('--only');
    const onlyFilter = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;
    const selectedCases = onlyFilter ? cases.filter((c) => c.slug === onlyFilter || c.folderName === onlyFilter) : cases;

    const summary = [];
    for (const c of selectedCases) {
      const built = await buildSingleBenchmarkCase(runner, sid, c);
      const manifest = resolveEprj3Project(built.folder);
      const schFile = manifest.schematicPages[0].filePath;
      const pcbFile = manifest.pcbs[0].filePath;
      completeFixtureFields(schFile);
      completeFixtureFields(pcbFile);
      let microSegmentGuard = null;
      if (c.verifiedPadMicroSegmentPrune) {
        microSegmentGuard = pruneVerifiedCase02PadMicroSegments(pcbFile, {
          caseSlug: c.slug,
          nativeSnapshot: built.nativeSnapshot,
          policy: c.verifiedPadMicroSegmentPrune,
        });
      }
      const vSch = runner.formatValidate(schFile);
      const vPcb = runner.formatValidate(pcbFile);
      summary.push({
        case: c.folderName,
        ratlineTotal: built.ratlineTotal,
        drcPassed: built.drcPassed,
        ...(microSegmentGuard ? { microSegmentGuard } : {}),
        schValidateOk: vSch.ok && vSch.value?.ok,
        pcbValidateOk: vPcb.ok && vPcb.value?.ok,
      });
    }

    console.log(JSON.stringify(summary, null, 2));
    if (summary.some(c => !c.schValidateOk || !c.pcbValidateOk)) process.exitCode = 1;
  } finally {
    runner.closeSession(sid, true);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
