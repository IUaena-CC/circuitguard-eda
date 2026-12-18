import { getBoardTarget, liveBoardGuard } from './board-target.ts';
import path from 'node:path';
import { auditProject } from '../auditor/auditor.ts';
import type { AuditOptions, AuditResult } from '../auditor/types.ts';
import type { LcedaRunner } from '../bridge/lceda-runner.ts';
import { resolveEprj3Project } from '../parser/hsg-builder.ts';
import type { HardwareSemanticGraph } from '../parser/types.ts';
import type { FiveGateReport } from './types.ts';

export interface HsgPinNetDiffEntry {
  domain: 'sch' | 'pcb';
  pinKey: string;
  beforeNet: string;
  afterNet: string;
}

/**
 * Compute pin-to-net differences across two Hardware Semantic Graphs (`schematic` pins
 * and `pcb` pads), used to guarantee zero drift on `NO_CHANGES_NEEDED` and `ROLLBACK_SAFE`.
 */
export function computeHsgPinNetDiff(
  before: HardwareSemanticGraph,
  after: HardwareSemanticGraph,
): HsgPinNetDiffEntry[] {
  const diffs: HsgPinNetDiffEntry[] = [];
  const collect = (
    hsg: HardwareSemanticGraph,
    domain: 'sch' | 'pcb',
  ): Map<string, string> => {
    const map = new Map<string, string>();
    for (const c of hsg.components) {
      if (domain === 'sch') {
        for (const p of c.schematic?.pins ?? []) {
          map.set(`${c.designator}.${p.pinNumber}`, p.net ?? '');
        }
      } else {
        for (const pad of c.pcb?.pads ?? []) {
          map.set(`${c.designator}.${pad.padNumber}`, pad.net ?? '');
        }
      }
    }
    return map;
  };

  for (const domain of ['sch', 'pcb'] as const) {
    const a = collect(before, domain);
    const b = collect(after, domain);
    const keys = new Set([...a.keys(), ...b.keys()]);
    for (const key of Array.from(keys).sort()) {
      const va = a.get(key) ?? '';
      const vb = b.get(key) ?? '';
      if (va !== vb) {
        diffs.push({ domain, pinKey: key, beforeNet: va, afterNet: vb });
      }
    }
  }
  return diffs;
}

function isSchErrorEntry(v: unknown): boolean {
  if (typeof v === 'string') return true;
  if (!v || typeof v !== 'object') return true;
  const obj = v as { type?: string; severity?: string };
  if (obj.type) {
    return obj.type === 'fatalError' || obj.type === 'error';
  }
  if (obj.severity) {
    return obj.severity !== 'warn' && obj.severity !== 'warning';
  }
  return true;
}

/**
 * Execute all 5 verification gates across disk streams, live JLCEDA ERC/DRC/Ratlines APIs,
 * and post-fix offline semantic audit.
 */
export function runFiveGateVerification(
  runner: LcedaRunner,
  sessionId: string,
  projectDir: string,
  auditOptions?: AuditOptions,
): { gates: FiveGateReport; postAudit: AuditResult } {
  const manifest = resolveEprj3Project(projectDir);

  const target = getBoardTarget(manifest);

  // Gate 1: Format validation on every schematic & PCB stream
  const formatDetails: Array<{ file: string; ok: boolean; errors: number }> = [];
  for (const filePath of [...manifest.schematicPages, ...manifest.pcbs].map((item) => item.filePath)) {
    const res = runner.formatValidate(filePath, { lenient: true });
    const ok = res.ok && res.value?.ok === true && res.value.summary?.error === 0;
    const errors = res.value?.summary?.error ?? (ok ? 0 : 1);
    formatDetails.push({
      file: path.relative(projectDir, filePath).replace(/\\/g, '/'),
      ok,
      errors,
    });
  }
  const formatPassed = formatDetails.length > 0 && formatDetails.every((d) => d.ok);

  // Gates 2, 3, 4 inside live JLCEDA Pro session
  const remoteCode = `
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('vr-' + Math.random(), ms, r));
let projInfo = null;
for (let i = 0; i < 30; i++) {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && cur.uuid) {
    if (!(await eda.dmt_Project.waitForReady(cur.uuid, 30000))) throw new Error('Project not ready');
    projInfo = cur;
    break;
  }
  await sleep(1000);
}
if (!projInfo || !projInfo.uuid) {
  throw new Error('Timed out waiting for project to finish loading in verification session');
}

${liveBoardGuard(target)}
const schTab = await eda.dmt_EditorControl.openDocument(page.uuid);
if (!schTab || !(await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000))) {
  throw new Error('Schematic failed to open for ERC');
}
await eda.dmt_EditorControl.activateDocument(schTab);
const synced = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
if (synced?.ok !== true) throw new Error('Schematic is not consistent');
const schItems = await eda.sch_Drc.check(true, false, true);

const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!pcbTab || !(await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000))) {
  throw new Error('PCB failed to open for DRC');
}
await eda.dmt_EditorControl.activateDocument(pcbTab);

let repourOk = true;
let repourError = null;
try {
  const pours = await eda.pcb_PrimitivePour.rebuildAllCopperRegions();
  if (!Array.isArray(pours)) throw new Error('Missing repour result');
} catch (err) {
  repourOk = false;
  repourError = String((err && err.message) || err);
}

const pcbPassed = await eda.pcb_Drc.check(true, false, false);
const pcbViolations = pcbPassed ? [] : await eda.pcb_Drc.check(true, false, true);
const ratlinesRes = await eda.pcb_Document.getRatlines({ limit: 200 });
const unroutedCount = ratlinesRes?.total;
if (!Array.isArray(ratlinesRes?.items) || ratlinesRes.items.length > unroutedCount ||
    (!unroutedCount && ratlinesRes.hasMore)) throw new Error('Inconsistent ratline result');
return { schItems, repourOk, repourError, pcbPassed, pcbViolations, unroutedCount };
`;

  const invRes = runner.invoke<{
    schItems: unknown[];
    repourOk?: boolean;
    repourError?: string | null;
    pcbPassed: boolean;
    pcbViolations: unknown[];
    unroutedCount: number;
  }>(sessionId, remoteCode, 120_000);

  if (!invRes.ok || !invRes.value) {
    throw new Error(`Five-gate live verification failed: ${JSON.stringify(invRes.error)}`);
  }

  const result = invRes.value;
  if (!Array.isArray(result.schItems) || typeof result.pcbPassed !== 'boolean' ||
      !Array.isArray(result.pcbViolations) || !Number.isSafeInteger(result.unroutedCount) ||
      result.unroutedCount < 0 || (result.pcbPassed && result.pcbViolations.length)) {
    throw new Error('Missing or inconsistent ERC, DRC or ratlines result');
  }
  const schErrors = invRes.value.schItems.filter(isSchErrorEntry);
  const schWarningCount = Math.max(0, invRes.value.schItems.length - schErrors.length);

  // Gate 5: Re-audit disk files via HSG + electrical + physical rules
  const postAudit = auditProject(projectDir, auditOptions);

  const d = postAudit.hsg.discrepancies;
  // Match physical pads to schematic pins in both directions, including absent
  // footprints. Duplicate pad numbers are allowed on the same electrical net.
  const uncoveredPins: string[] = [];
  for (const c of postAudit.hsg.components) {
    if (!c.pcb || !c.schematic) continue;
    const pins = new Set(c.schematic.pins.map((p) => p.pinNumber));
    const pads = new Set(c.pcb.pads.map((p) => p.padNumber));
    for (const n of pins) if (!pads.has(n)) uncoveredPins.push(c.designator + '.' + n);
    for (const p of c.pcb.pads) {
      if (p.net && !pins.has(p.padNumber)) uncoveredPins.push(c.designator + '.' + p.padNumber);
    }
  }
  const crossDomainDiffCount = d.missingInPcb.length + d.extraInPcb.length +
    d.padNetMismatches.length + d.netNameConflicts.length + uncoveredPins.length;
  const gates: FiveGateReport = {
    formatValidate: {
      passed: formatPassed,
      details: formatDetails,
    },
    schErc: {
      passed: schErrors.length === 0,
      errorCount: schErrors.length,
      warningCount: schWarningCount,
      errors: schErrors,
    },
    pcbDrc: {
      passed: result.pcbPassed && result.repourOk === true,
      violations: invRes.value.pcbViolations,
      repourOk: result.repourOk === true,
      repourError: invRes.value.repourError ?? null,
    },
    ratlines: {
      passed: invRes.value.unroutedCount === 0,
      unroutedCount: invRes.value.unroutedCount,
    },
    netlistAndSemantic: {
      passed: crossDomainDiffCount === 0 && postAudit.counts.critical === 0,
      crossDomainDiffCount,
      uncoveredPins,
      netNameConflicts: d.netNameConflicts.length,
      missingInPcb: postAudit.hsg.discrepancies.missingInPcb,
      extraInPcb: postAudit.hsg.discrepancies.extraInPcb,
      padNetMismatches: postAudit.hsg.discrepancies.padNetMismatches.length,
      remainingCriticalCount: postAudit.counts.critical,
    },
    allPassed: false,
  };

  gates.allPassed =
    gates.formatValidate.passed &&
    gates.schErc.passed &&
    gates.pcbDrc.passed &&
    gates.ratlines.passed &&
    gates.netlistAndSemantic.passed;

  return { gates, postAudit };
}
