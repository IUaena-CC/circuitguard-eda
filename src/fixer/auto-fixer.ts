import { getBoardTarget, liveBoardGuard, type BoardTarget } from './board-target.ts';
import { ChangeScope, checkComponents, geometryDifferences, protectedGeometry } from './change-scope.ts';
import { verifyCapacitorReplacement } from '../specs/capacitor-match.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditProject } from '../auditor/auditor.ts';
import type { AuditFinding } from '../auditor/types.ts';
import { LcedaRunner } from '../bridge/lceda-runner.ts';
import { resolveEprj3Project } from '../parser/hsg-builder.ts';
import type { HardwareSemanticGraph, HsgBoardOutline } from '../parser/types.ts';
import { computeProjectDigest, createProjectSnapshot, restoreProjectSnapshot } from './snapshot.ts';
import type { AppliedFixRecord, AutoFixOptions, AutoFixResult, FixProgressEvent } from './types.ts';
import { computeHsgPinNetDiff, runFiveGateVerification } from './verifier.ts';

interface BasicResistorSpec {
  lcsc: string;
  ohms: number;
}

const BASIC_RESISTOR_CATALOG: BasicResistorSpec[] = [
  { lcsc: 'C22975', ohms: 2000 },
  { lcsc: 'C23162', ohms: 4700 },
  { lcsc: 'C23186', ohms: 5100 },
  { lcsc: 'C25804', ohms: 10000 },
  { lcsc: 'C4184', ohms: 20000 },
  { lcsc: 'C31850', ohms: 22000 },
  { lcsc: 'C23172', ohms: 43000 },
  { lcsc: 'C25819', ohms: 47000 },
  { lcsc: 'C25803', ohms: 100000 },
];

interface BoxMil {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function boxesOverlap(a: BoxMil, b: BoxMil): boolean {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
}

function getBoardBoundsMil(hsg: HardwareSemanticGraph): HsgBoardOutline {
  if (hsg.boardOutlines.length > 0) {
    return hsg.boardOutlines[0];
  }
  const xs: number[] = [];
  const ys: number[] = [];
  for (const c of hsg.components) {
    if (c.pcb) {
      xs.push(c.pcb.xMil);
      ys.push(c.pcb.yMil);
    }
  }
  const minXMil = (xs.length ? Math.min(...xs) : 0) - 200;
  const maxXMil = (xs.length ? Math.max(...xs) : 1200) + 200;
  const minYMil = (ys.length ? Math.min(...ys) : -800) - 200;
  const maxYMil = (ys.length ? Math.max(...ys) : 0) + 200;
  return {
    id: 'synthetic',
    minXMil,
    minYMil,
    maxXMil,
    maxYMil,
    widthMil: maxXMil - minXMil,
    heightMil: maxYMil - minYMil,
    widthMm: (maxXMil - minXMil) * 0.0254,
    heightMm: (maxYMil - minYMil) * 0.0254,
  };
}

function collectObstacleBoxes(
  hsg: HardwareSemanticGraph,
  excludeDesignator?: string,
): { boxes: BoxMil[]; centers: Array<{ x: number; y: number }> } {
  const boxes: BoxMil[] = [];
  const centers: Array<{ x: number; y: number }> = [];

  for (const c of hsg.components) {
    if (!c.pcb || c.designator === excludeDesignator) continue;
    centers.push({ x: c.pcb.xMil, y: c.pcb.yMil });
    if (c.pcb.pads.length === 0) {
      boxes.push({
        minX: c.pcb.xMil - 90,
        maxX: c.pcb.xMil + 90,
        minY: c.pcb.yMil - 90,
        maxY: c.pcb.yMil + 90,
      });
      continue;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of c.pcb.pads) {
      const hw = Math.max(18, p.widthMil / 2);
      const hh = Math.max(18, p.heightMil / 2);
      minX = Math.min(minX, p.xMil - hw);
      maxX = Math.max(maxX, p.xMil + hw);
      minY = Math.min(minY, p.yMil - hh);
      maxY = Math.max(maxY, p.yMil + hh);
    }
    boxes.push({
      minX: minX - 24,
      maxX: maxX + 24,
      minY: minY - 24,
      maxY: maxY + 24,
    });
  }

  return { boxes, centers };
}

function chooseFeedbackResistors(
  rBotOhms: number,
  vrefV: number,
  targetVoutV: number,
): { rTopLcsc: string; rTopOhms: number; rBotLcsc: string | null; rBotOhms: number; expectedVoutV: number } {
  // Prefer swapping only R_top if a standard Basic Part lands within ±1.8%
  let bestSingle: { lcsc: string; ohms: number; vout: number; err: number } | null = null;
  for (const cand of BASIC_RESISTOR_CATALOG) {
    const vout = vrefV * (1 + cand.ohms / rBotOhms);
    const err = Math.abs(vout - targetVoutV) / targetVoutV;
    if (!bestSingle || err < bestSingle.err) {
      bestSingle = { lcsc: cand.lcsc, ohms: cand.ohms, vout, err };
    }
  }
  if (bestSingle && bestSingle.err <= 0.018) {
    return {
      rTopLcsc: bestSingle.lcsc,
      rTopOhms: bestSingle.ohms,
      rBotLcsc: null,
      rBotOhms,
      expectedVoutV: Math.round(bestSingle.vout * 10000) / 10000,
    };
  }

  // Otherwise choose the closest Basic Part pair (with rBot >= 4.7kΩ to avoid excessive quiescent bleed)
  let bestPair: { top: BasicResistorSpec; bot: BasicResistorSpec; vout: number; err: number } | null = null;
  for (const bot of BASIC_RESISTOR_CATALOG.filter((b) => b.ohms >= 4700)) {
    for (const top of BASIC_RESISTOR_CATALOG) {
      const vout = vrefV * (1 + top.ohms / bot.ohms);
      const err = Math.abs(vout - targetVoutV) / targetVoutV;
      if (!bestPair || err < bestPair.err) {
        bestPair = { top, bot, vout, err };
      }
    }
  }
  if (!bestPair || bestPair.err > 0.02) {
    throw new Error('No candidate divider within 2% of target. Manual review required.');
  }
  return {
    rTopLcsc: bestPair.top.lcsc,
    rTopOhms: bestPair.top.ohms,
    rBotLcsc: bestPair.bot.lcsc,
    rBotOhms: bestPair.bot.ohms,
    expectedVoutV: Math.round(bestPair.vout * 10000) / 10000,
  };
}

function allocateNextResistorIndex(hsg: HardwareSemanticGraph): number {
  let maxIdx = 0;
  for (const c of hsg.components) {
    const m = /^R(\d+)$/i.exec(c.designator.trim());
    if (m) {
      maxIdx = Math.max(maxIdx, Number(m[1]));
    }
  }
  return maxIdx + 1;
}

function findNonOverlappingDecouplingPlacement(
  hsg: HardwareSemanticGraph,
  icDes: string,
  icPadNum: string,
  capDes: string,
): { cx: number; cy: number; rotation: number; expectedDistMm: number } {
  const ic = hsg.componentsByDesignator[icDes];
  const cap = hsg.componentsByDesignator[capDes];
  if (!ic?.pcb || !cap?.pcb) {
    throw new Error(`PCB geometry missing for ${icDes} or ${capDes}`);
  }
  const icPad = ic.pcb.pads.find((p) => p.padNumber === icPadNum);
  if (!icPad) {
    throw new Error(`IC pad ${icDes}.${icPadNum} not found on PCB`);
  }
  const capRailPin = cap.schematic?.pins.find((p) => {
    const net = (p.net ?? '').trim();
    return net && !/^(GND|VSS|AGND|DGND|PGND)$/i.test(net);
  });
  const capSupplyPad =
    cap.pcb.pads.find((p) => p.padNumber === capRailPin?.pinNumber) ?? cap.pcb.pads[0];
  const capGndPad = cap.pcb.pads.find((p) => p !== capSupplyPad) ?? cap.pcb.pads[1];
  const icGndPad = ic.pcb.pads.find((p) => /^(GND|VSS|AGND|DGND|PGND)$/i.test(p.net));

  const board = getBoardBoundsMil(hsg);
  const { boxes } = collectObstacleBoxes(hsg, capDes);

  const rotateRel = (rx: number, ry: number, rot: number) => {
    const r = ((rot % 360) + 360) % 360;
    if (r === 90) return { x: -ry, y: rx };
    if (r === 180) return { x: -rx, y: -ry };
    if (r === 270) return { x: ry, y: -rx };
    return { x: rx, y: ry };
  };

  let best: { cx: number; cy: number; rotation: number; score: number; distMm: number } | null = null;
  const minX = Math.max(board.minXMil + 75, Math.floor((icPad.xMil - 165) / 20) * 20);
  const maxX = Math.min(board.maxXMil - 75, Math.ceil((icPad.xMil + 165) / 20) * 20);
  const minY = Math.max(board.minYMil + 75, Math.floor((icPad.yMil - 165) / 20) * 20);
  const maxY = Math.min(board.maxYMil - 75, Math.ceil((icPad.yMil + 165) / 20) * 20);

  for (let cx = minX; cx <= maxX; cx += 20) {
    for (let cy = minY; cy <= maxY; cy += 20) {
      for (const rot of [0, 90, 180, 270]) {
        const halfW = rot === 90 || rot === 270 ? 28 : 54;
        const halfH = rot === 90 || rot === 270 ? 54 : 28;
        const capBox: BoxMil = {
          minX: cx - halfW,
          maxX: cx + halfW,
          minY: cy - halfH,
          maxY: cy + halfH,
        };
        if (boxes.some((b) => boxesOverlap(capBox, b))) continue;

        const supRel = rotateRel(capSupplyPad.relXMil, capSupplyPad.relYMil, rot);
        const distMil = Math.hypot(cx + supRel.x - icPad.xMil, cy + supRel.y - icPad.yMil);
        const distMm = distMil * 0.0254;
        if (distMm > 3.8) continue;

        let gndPenalty = 0;
        if (capGndPad && icGndPad) {
          const gndRel = rotateRel(capGndPad.relXMil, capGndPad.relYMil, rot);
          gndPenalty = Math.hypot(cx + gndRel.x - icGndPad.xMil, cy + gndRel.y - icGndPad.yMil) * 0.15;
        }
        const score = distMil + gndPenalty;
        if (!best || score < best.score) {
          best = { cx, cy, rotation: rot, score, distMm };
        }
      }
    }
  }

  if (!best) {
    throw new Error(`No collision-free decoupling placement found within 4mm of ${icDes}.${icPadNum}`);
  }
  return {
    cx: best.cx,
    cy: best.cy,
    rotation: best.rotation,
    expectedDistMm: Math.round(best.distMm * 100) / 100,
  };
}

function computeCandidatePcbSlots(hsg: HardwareSemanticGraph, count: number): Array<{ x: number; y: number }> {
  if (count <= 0) return [];
  const board = getBoardBoundsMil(hsg);
  const { boxes, centers } = collectObstacleBoxes(hsg);
  const slots: Array<{ x: number; y: number }> = [];

  for (let y = board.minYMil + 130; y <= board.maxYMil - 130; y += 130) {
    for (let x = board.minXMil + 140; x <= board.maxXMil - 140; x += 140) {
      const box: BoxMil = { minX: x - 62, maxX: x + 62, minY: y - 42, maxY: y + 42 };
      if (boxes.some((b) => boxesOverlap(box, b))) continue;
      if (centers.some((c) => Math.hypot(x - c.x, y - c.y) < 125)) continue;
      slots.push({ x, y });
      boxes.push(box);
      centers.push({ x, y });
      if (slots.length >= count) return slots;
    }
  }
  throw new Error(`Insufficient collision-free PCB slots for ${count} newly added components`);
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Normalize filesystem paths across Windows/POSIX for comparing open GUI session paths.
 */
export function normalizeFsPath(p: string): string {
  const resolved = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Find an active JLCEDA Pro session whose project path matches `projectDir` or its `.eprj3`.
 */
export function findMatchingOpenSession(
  runner: LcedaRunner,
  projectDir: string,
  eprj3Path?: string,
  requestedSessionId?: string,
): string | null {
  const listRes = runner.sessionList();
  if (!listRes.ok || !Array.isArray(listRes.value)) return null;
  const targetDirNorm = normalizeFsPath(projectDir);
  const targetEprj3Norm = eprj3Path ? normalizeFsPath(eprj3Path) : null;

  for (const s of listRes.value) {
    if (!s || s.status === 'closed' || !s.path) continue;
    if (requestedSessionId && s.sessionId !== requestedSessionId) continue;
    const spNorm = normalizeFsPath(s.path);
    if (
      spNorm === targetDirNorm ||
      (targetEprj3Norm && spNorm === targetEprj3Norm)
    ) {
      return s.sessionId;
    }
  }
  return null;
}

function flushSessionDocumentsToDisk(runner: LcedaRunner, sessionId: string, target: BoardTarget): void {
  const response = runner.invoke<boolean>(
    sessionId,
    `
const cur = await eda.dmt_Project.getCurrentProjectInfo();
if (!cur?.uuid) return false;
${liveBoardGuard(target)}
if (!(await eda.sch_Document.save())) return false;
if (!(await eda.pcb_Document.save())) return false;
const ready = await eda.sch_SourceDocument.waitForPersistReady({ projectId: cur.uuid, timeoutMs: 20000 });
if (!ready?.ok) return false;
const synced = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 20000 });
return synced?.ok === true;
`,
    60_000,
  );
  if (!response.ok || response.value !== true) throw new Error('Could not confirm EDA save before snapshot');
}

function refreshReusedSessionAfterRestore(runner: LcedaRunner, sessionId: string): void {
  runner.invoke(
    sessionId,
    `
try {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && cur.uuid) {
    await eda.dmt_Project.waitForReady(cur.uuid, 15000);
  }
} catch {}
return true;
`,
    20_000,
  );
}

/**
 * Execute CircuitGuard's Atomic Transactional Auto-Fix Engine with 5-Gate Verification
 * and Byte-Exact Rollback Guardrail on an `.eprj3` project folder.
 */
export async function autoFixProject(
  projectPathOrDir: string,
  options: AutoFixOptions = {},
): Promise<AutoFixResult> {
  const startedAt = performance.now();
  const manifest = resolveEprj3Project(projectPathOrDir);
  const projectDir = manifest.projectDir;
  const runner = options.runner ?? new LcedaRunner({ timeoutMs: options.timeoutMs ?? 180_000 });
  const emitProgress = (
    stage: FixProgressEvent['stage'],
    message: string,
    details?: Record<string, unknown>,
  ): void => {
    try {
      options.onProgress?.({
        stage,
        message,
        timestamp: new Date().toISOString(),
        ...(details ? { details } : {}),
      });
    } catch {
      // ignore listener failures
    }
  };

  let target: BoardTarget | undefined;
  let targetError: string | undefined;
  try {
    target = getBoardTarget(manifest);
  } catch (err) {
    targetError = err instanceof Error ? err.message : String(err);
  }
  let reusedSid: string | null = target && options.reuseSessionId?.trim() || null;
  if (reusedSid && !findMatchingOpenSession(runner, projectDir, manifest.eprj3Path, reusedSid)) {
    throw new Error('The selected EDA session does not match the requested project. No documents were saved.');
  }
  if (target && !reusedSid && options.autoReuseGuiSession) {
    reusedSid = findMatchingOpenSession(runner, projectDir, manifest.eprj3Path);
  }
  if (reusedSid && target) {
    emitProgress('flushing_gui', '正在同步当前 JLCEDA GUI 窗口中的未保存修改至磁盘...', {
      sessionId: reusedSid,
    });
    flushSessionDocumentsToDisk(runner, reusedSid, target);
    sleepSync(200);
    if (JSON.stringify(getBoardTarget(resolveEprj3Project(projectDir))) !== JSON.stringify(target)) {
      throw new Error('The target board changed while saving');
    }
  }

  const preAudit = auditProject(projectDir, options.auditOptions);
  const snapshot = createProjectSnapshot(projectDir);
  const digestBefore = snapshot.digest.rootSha256;
  emitProgress('snapshot_created', `已建立修复前 SHA-256 原子快照 (${digestBefore.slice(0, 12)}...)`, {
    digestBefore,
    sessionReused: Boolean(reusedSid),
  });

  const fixableFindings = preAudit.findings.filter(
    (f) => f.autoFixable && f.severity === 'critical' && f.remediation.suggestedAction,
  );

  const manualReviewReasons = preAudit.findings
    .filter((f) => f.severity === 'critical' && !fixableFindings.includes(f))
    .map((f) => f.remediation.summary);
  if (targetError) manualReviewReasons.unshift(targetError);
  if (!target || manualReviewReasons.length || fixableFindings.length === 0) {
    const status = manualReviewReasons.length ? 'MANUAL_REVIEW_REQUIRED' : 'NO_CHANGES_NEEDED';
    emitProgress('completed', manualReviewReasons.join(' / ') || '没有待修复的致命缺陷。', { status });
    return {
      status,
      manualReviewReasons,
      projectDir,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      digestBefore,
      digestAfter: digestBefore,
      byteIdenticalToInitial: true,
      pinNetDiffFromInitialCount: 0,
      appliedFixes: [],
      gates: null,
      sessionReused: Boolean(reusedSid),
      reusedSessionId: reusedSid,
      preAudit,
      postAudit: preAudit,
    };
  }
  const hsg = preAudit.hsg;
  const scope = new ChangeScope();
  let nextRIdx = allocateNextResistorIndex(hsg);
  const minSchY = Math.min(
    ...hsg.components.map((c) => c.schematic?.y ?? 400),
    350,
  );
  let schSlotSeq = 0;
  const allocSchSlot = () => {
    const idx = schSlotSeq++;
    return {
      x: 200 + (idx % 5) * 180,
      y: minSchY - 160 - Math.floor(idx / 5) * 100,
    };
  };

  // Build declarative schematic & PCB mutation plan from deterministic audit findings
  const lcscNeeded = new Set<string>();
  const schOps: Array<Record<string, unknown>> = [];
  const pcbMoveOps: Array<Record<string, unknown>> = [];
  const pcbRuleOps: Array<Record<string, unknown>> = [];
  const plannedFixes: AppliedFixRecord[] = [];
  let addedPcbComponentsCount = 0;

  // Choose preferred 3.3V supply net for I2C pull-ups
  const pullupSupplyRail =
    Object.values(preAudit.rails).find(
      (r) => r.isSupplyRail && r.voltageV !== null && r.voltageV >= 1.8 && r.voltageV <= 3.6,
    )?.net ??
    Object.values(preAudit.rails).find((r) => r.isSupplyRail)?.net ??
    'VCC_3V3';

  for (const f of fixableFindings) {
    const act = f.remediation.suggestedAction as Record<string, unknown>;
    const actionName = String(act.action);

    if (actionName === 'replace_higher_voltage_cap') {
      const designator = String(act.designator);
      if (!act.lcscPart) throw new Error('No matched capacitor candidate');
      const candidates = [String(act.lcscPart)];
      for (const cid of candidates) lcscNeeded.add(cid);
      schOps.push({ kind: 'replace', designator, lcscCandidates: candidates });
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Replaced ${designator} in-place (Unique ID preserved) using high-voltage Basic Part (${candidates[0]})`,
        details: { designator, candidates },
      });
    } else if (actionName === 'replace_feedback_resistor') {
      const rTop = String(act.rTop);
      const rBot = String(act.rBot);
      const rBotOhms = Number(act.rBotOhms);
      const vrefV = Number(act.vrefV);
      const targetVoutV = Number(act.targetVoutV);
      const pick = chooseFeedbackResistors(rBotOhms, vrefV, targetVoutV);
      lcscNeeded.add(pick.rTopLcsc);
      schOps.push({ kind: 'replace', designator: rTop, lcscCandidates: [pick.rTopLcsc] });
      if (pick.rBotLcsc) {
        lcscNeeded.add(pick.rBotLcsc);
        schOps.push({ kind: 'replace', designator: rBot, lcscCandidates: [pick.rBotLcsc] });
      }
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Tuned ${act.regulator} divider (${rTop}=${pick.rTopOhms}Ω, ${rBot}=${pick.rBotOhms}Ω) for Vout=${pick.expectedVoutV}V`,
        details: { ...pick, rTop, rBot },
      });
    } else if (actionName === 'replace_prog_resistor') {
      const designator = String(act.resistor);
      const candidates = Array.isArray(act.lcscCandidates)
        ? act.lcscCandidates.map(String)
        : ['C22975', 'C23162'];
      for (const cid of candidates) lcscNeeded.add(cid);
      schOps.push({ kind: 'replace', designator, lcscCandidates: candidates });
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Replaced ${act.charger} PROG resistor ${designator} using safe Basic Part (${candidates[0]})`,
        details: { charger: act.charger, designator, candidates },
      });
    } else if (actionName === 'add_typec_cc_pulldowns') {
      const connector = String(act.connector);
      const missingCc1 = Boolean(act.missingCc1);
      const missingCc2 = Boolean(act.missingCc2);
      const lcsc = String(act.lcscPart ?? 'C23186');
      lcscNeeded.add(lcsc);
      const conn = hsg.componentsByDesignator[connector];
      const existingCc1 = conn?.schematic?.pins.find((p) => /^(A5|CC1)$/i.test(p.pinNumber) || /^(A5|CC1)$/i.test(p.pinName));
      const existingCc2 = conn?.schematic?.pins.find((p) => /^(B5|CC2)$/i.test(p.pinNumber) || /^(B5|CC2)$/i.test(p.pinName));
      const ccTargets: Array<{ pinPattern: string; netName: string; slot: { x: number; y: number }; rDes: string }> = [];
      if (missingCc1) {
        const netName =
          existingCc1?.net && existingCc1.net !== existingCc2?.net ? existingCc1.net : 'TYPEC_CC1';
        ccTargets.push({ pinPattern: 'CC1', netName, slot: allocSchSlot(), rDes: `R${nextRIdx++}` });
        addedPcbComponentsCount++;
      }
      if (missingCc2) {
        const netName =
          existingCc2?.net && existingCc2.net !== existingCc1?.net ? existingCc2.net : 'TYPEC_CC2';
        ccTargets.push({ pinPattern: 'CC2', netName, slot: allocSchSlot(), rDes: `R${nextRIdx++}` });
        addedPcbComponentsCount++;
      }
      for (const t of ccTargets) {
        const pin = t.pinPattern === 'CC1' ? existingCc1 : existingCc2;
        scope.connect(connector, pin?.pinNumber ?? '', t.netName);
        scope.resistor(t.rDes, lcsc, t.netName, 'GND');
      }
      schOps.push({ kind: 'typec_cc', connector, lcsc, targets: ccTargets });
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Cleared NC and added 5.1kΩ (${lcsc}) pull-downs (${ccTargets.map((t) => t.rDes).join(', ')}) on ${connector}`,
        details: { connector, targets: ccTargets },
      });
    } else if (actionName === 'add_i2c_pullups') {
      const nets = (act.nets as string[]) ?? [];
      const lcsc = String(act.lcscPart ?? 'C23162');
      lcscNeeded.add(lcsc);
      const items = nets.map((netName) => {
        addedPcbComponentsCount++;
        return {
          netName,
          supplyNet: pullupSupplyRail,
          rDes: `R${nextRIdx++}`,
          slot: allocSchSlot(),
        };
      });
      for (const item of items) scope.resistor(item.rDes, lcsc, item.supplyNet, item.netName);
      schOps.push({ kind: 'i2c_pullup', lcsc, items });
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Added 4.7kΩ (${lcsc}) I2C pull-ups (${items.map((i) => `${i.rDes}:${i.netName}->${i.supplyNet}`).join(', ')})`,
        details: { items },
      });
    } else if (actionName === 'swap_pmos_source_drain') {
      const designator = String(act.designator);
      const sourceNet = String(act.sourceNet);
      const drainNet = String(act.drainNet);
      scope.connect(designator, '2', drainNet);
      scope.connect(designator, '3', sourceNet);
      schOps.push({ kind: 'swap_pmos', designator, oldSourceNet: sourceNet, oldDrainNet: drainNet });
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Swapped ${designator} Source(2) and Drain(3) nets (${drainNet} / ${sourceNet})`,
        details: { designator, newSourceNet: drainNet, newDrainNet: sourceNet },
      });
    } else if (actionName === 'insert_level_divider') {
      const net = String(act.net);
      const receiver = String(act.receiver);
      const attenuatedNet = `${net}_3V3`;
      lcscNeeded.add('C25804'); // 10k series
      lcscNeeded.add('C4184');  // 20k shunt
      const rSeriesDes = `R${nextRIdx++}`;
      const rShuntDes = `R${nextRIdx++}`;
      addedPcbComponentsCount += 2;
      const rcvComp = hsg.componentsByDesignator[receiver];
      const rcvPinsOnNet = (rcvComp?.schematic?.pins ?? [])
        .filter((p) => p.net === net)
        .map((p) => p.pinNumber);
      for (const p of rcvPinsOnNet) scope.connect(receiver, p, attenuatedNet);
      scope.resistor(rSeriesDes, 'C25804', net, attenuatedNet);
      scope.resistor(rShuntDes, 'C4184', attenuatedNet, 'GND');
      schOps.push({
        kind: 'level_divider',
        net,
        attenuatedNet,
        receiver,
        receiverPinNumbers: rcvPinsOnNet,
        rSeriesDes,
        rSeriesLcsc: 'C25804',
        rSeriesSlot: allocSchSlot(),
        rShuntDes,
        rShuntLcsc: 'C4184',
        rShuntSlot: allocSchSlot(),
      });
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Inserted 10kΩ/20kΩ voltage divider (${rSeriesDes}, ${rShuntDes}) splitting ${net} -> ${attenuatedNet}`,
        details: { net, attenuatedNet, rSeriesDes, rShuntDes },
      });
    } else if (actionName === 'move_decoupling_cap_closer') {
      const ic = String(act.ic);
      const icPad = String(act.icPad);
      const capacitor = String(act.capacitor);
      const placement = findNonOverlappingDecouplingPlacement(hsg, ic, icPad, capacitor);
      scope.moved.set(capacitor, { xMil: placement.cx, yMil: placement.cy, angle: placement.rotation });
      for (const p of hsg.componentsByDesignator[capacitor].pcb?.pads ?? []) {
        if (p.net) scope.routes.add(p.net);
      }
      pcbMoveOps.push({
        designator: capacitor,
        x: placement.cx,
        y: placement.cy,
        rotation: placement.rotation,
      });
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Moved ${capacitor} to (${placement.cx}, ${placement.cy}) mil (~${placement.expectedDistMm}mm from ${ic}.${icPad})`,
        details: { ic, icPad, capacitor, ...placement },
      });
    } else if (actionName === 'widen_power_net_tracks') {
      const net = String(act.net);
      const requiredWidthMil = Number(act.requiredWidthMil);
      scope.routes.add(net);
      pcbRuleOps.push({ net, requiredWidthMil });
      plannedFixes.push({
        findingId: f.id,
        code: f.code,
        action: actionName,
        summary: `Enforced >= ${requiredWidthMil}mil (${Math.round(requiredWidthMil * 0.0254 * 1000) / 1000}mm) DRC track rule & rerouted ${net}`,
        details: { net, requiredWidthMil },
      });
    }
  }

  const newPcbSlots = computeCandidatePcbSlots(hsg, addedPcbComponentsCount);
  const existingPcbDesignators = hsg.components.filter((c) => c.pcb !== null).map((c) => c.designator);

  for (const op of schOps) {
    if (op.kind === 'replace') scope.replacements.set(String(op.designator), op.lcscCandidates as string[]);
  }
  const initialGeometry = protectedGeometry(manifest.pcbs[0].filePath, scope.routes);
  const ownsSession = !reusedSid;
  let sid = reusedSid ?? '';
  if (ownsSession) {
    const openRes = runner.open(projectDir, true);
    if (!openRes.ok || !openRes.value?.sessionId) {
      throw new Error(`Failed to open headless JLCEDA session: ${JSON.stringify(openRes.error)}`);
    }
    sid = openRes.value.sessionId;
  }
  let sessionClosed = false;
  let unsafeToRestore = false;
  const preserveBackup = (reason: string): never => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'circuitguard-recovery-'));
    restoreProjectSnapshot(snapshot, dir);
    throw new Error(reason + '。未确认写入已停止，未覆盖当前工程。原始快照保存在 ' + dir);
  };

  const closeOnce = () => {
    if (ownsSession && !sessionClosed) {
      sessionClosed = true;
      unsafeToRestore = true;
      if (!runner.closeSession(sid, true).ok) throw new Error('EDA session close failed');
      unsafeToRestore = false;
    }
  };

  emitProgress(
    'mutating_eda',
    `正在通过 JLCEDA Pro (${ownsSession ? '无头验证会话' : '已打开的 GUI 窗口'}) 执行 ${plannedFixes.length} 项原位原理图/PCB 修改...`,
    { sessionId: sid, sessionReused: !ownsSession, actionCount: plannedFixes.length },
  );

  try {
    const invokeTimeoutMs = options.timeoutMs ?? 240_000;
    const invokeReserveMs = Math.min(45_000, Math.floor(invokeTimeoutMs * 0.25));
    const routeBudgetMs = Math.min(160_000, Math.max(0, invokeTimeoutMs - invokeReserveMs));
    const mutateCode = `
const mutateStartedAt = Date.now();
const plan = ${JSON.stringify({
      lcscNeeded: Array.from(lcscNeeded),
      schOps,
      pcbMoveOps,
      pcbRuleOps,
      newPcbSlots,
      existingPcbDesignators,
      routeNets: [...scope.routes],
      invokeTimeoutMs,
      invokeReserveMs,
      routeBudgetMs,
    })};

const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('fx-' + Math.random(), ms, r));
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
  throw new Error('Timed out waiting for project to finish loading in session');
}
const projectId = projInfo.uuid;
${liveBoardGuard(target)}

// Resolve library devices with cold-start retry
const devMap = {};
if (plan.lcscNeeded.length > 0) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      for (const cid of plan.lcscNeeded) {
        if (devMap[cid]) continue;
        const r = await eda.lib_Device.getByLcscIds(cid);
        const it = Array.isArray(r) ? r[0] : r;
        if (!it) throw new Error('Device not found in library: ' + cid);
        devMap[cid] = { uuid: it.uuid, libraryUuid: it.libraryUuid, name: it.name };
      }
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      await sleep(attempt * 1500);
    }
  }
  if (lastErr) throw lastErr;
}

const sideOffset = (side, len) => {
  switch (side) {
    case 'left': return [-len, 0];
    case 'right': return [len, 0];
    case 'top': return [0, len];
    case 'bottom': return [0, -len];
    default: return [len, 0];
  }
};

// Phase A: Schematic Source API mutations
const identity = { projectId, schematicName: sch.name, pageName: page.name };

if (plan.schOps.length > 0) {
  const schTab = await eda.dmt_EditorControl.openDocument(page.uuid);
  if (!schTab || !(await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000))) {
    throw new Error('Schematic failed to become ready');
  }
  await eda.dmt_EditorControl.activateDocument(schTab);

  const wirePinStub = async (pin, netName, len = 20) => {
    const [dx, dy] = sideOffset(pin.side, len);
    const wr = await eda.sch_SourcePrimitiveWire.add({
      ...identity,
      line: [[pin.x, pin.y], [pin.x + dx, pin.y + dy]],
      net: netName,
    });
    if (!wr.ok) throw new Error('Wire add failed (' + netName + '): ' + wr.error?.code + ' ' + wr.error?.message);
  };

  const addTwoPinResistor = async (lcsc, designator, slot, net1, net2) => {
    const dev = devMap[lcsc];
    let ar = null;
    for (let retry = 1; retry <= 5; retry++) {
      ar = await eda.sch_SourcePrimitiveComponent.add({
        ...identity,
        libraryUuid: dev.libraryUuid,
        name: dev.name,
        x: slot.x,
        y: slot.y,
        designator,
        rotation: 0,
        mirror: false,
      });
      if (ar.ok) break;
      if (ar.error?.code && ar.error.code !== 'INTERNAL_ERROR') break;
      await sleep(retry * 1500);
    }
    if (!ar?.ok) throw new Error('Add resistor ' + designator + ' failed: ' + ar?.error?.code + ' ' + ar?.error?.message);
    const primId = ar.value.primitiveId;
    const gr = await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId: primId });
    if (!gr.ok || !gr.value || gr.value.length < 2) {
      throw new Error('getGeometry failed for ' + designator);
    }
    const p1 = gr.value.find((p) => p.pinNumber === '1') || gr.value[0];
    const p2 = gr.value.find((p) => p.pinNumber === '2') || gr.value[1];
    await wirePinStub(p1, net1);
    await wirePinStub(p2, net2);
  };

  for (const op of plan.schOps) {
    if (op.kind === 'replace') {
      const compRes = await eda.sch_SourcePrimitiveComponent.get({ ...identity, designator: op.designator });
      if (!compRes.ok || !compRes.value?.primitiveId) {
        throw new Error('Component not found in schematic: ' + op.designator);
      }
      let replacedOk = false;
      let lastErr = null;
      for (const cid of op.lcscCandidates) {
        const dev = devMap[cid];
        for (let retry = 1; retry <= 5; retry++) {
          const repRes = await eda.sch_SourcePrimitiveComponent.replace({
            ...identity,
            primitiveId: compRes.value.primitiveId,
            libraryUuid: dev.libraryUuid,
            name: dev.name,
          });
          if (repRes.ok) {
            replacedOk = true;
            break;
          }
          lastErr = cid + ': ' + repRes.error?.code + ' ' + repRes.error?.message;
          if (repRes.error?.code === 'REPLACE_REJECTED') break;
          await sleep(retry * 1500);
        }
        if (replacedOk) break;
      }
      if (!replacedOk) {
        throw new Error('Replace ' + op.designator + ' failed: ' + lastErr);
      }
    } else if (op.kind === 'typec_cc') {
      const compRes = await eda.sch_SourcePrimitiveComponent.get({ ...identity, designator: op.connector });
      if (!compRes.ok || !compRes.value?.primitiveId) {
        throw new Error('Connector not found: ' + op.connector);
      }
      const primId = compRes.value.primitiveId;
      const geomRes = await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId: primId });
      if (!geomRes.ok) throw new Error('getGeometry failed for ' + op.connector);

      for (const tgt of op.targets) {
        const pin = geomRes.value.find((p) => {
          const pn = String(p.pinNumber || '').toUpperCase();
          const pm = String(p.pinName || '').toUpperCase();
          if (tgt.pinPattern === 'CC1') return pn === 'A5' || pn === 'CC1' || pm === 'CC1' || pm === 'A5';
          return pn === 'B5' || pn === 'CC2' || pm === 'CC2' || pm === 'B5';
        });
        if (!pin) throw new Error('Missing CC pin ' + tgt.pinPattern + ' on ' + op.connector);
        const ncRes = await eda.sch_SourcePin.setNoConnect({
          ...identity,
          primitiveId: primId,
          pinId: pin.pinId,
          noConnect: false,
        });
        if (!ncRes.ok) throw new Error('setNoConnect false failed: ' + ncRes.error?.message);
        const rmRes = await eda.sch_SourcePrimitiveWire.removePinWires({
          ...identity,
          primitiveId: primId,
          pinId: pin.pinId,
        });
        if (!rmRes.ok) throw new Error('removePinWires failed: ' + rmRes.error?.message);
        await wirePinStub(pin, tgt.netName);
        await addTwoPinResistor(op.lcsc, tgt.rDes, tgt.slot, tgt.netName, 'GND');
      }
    } else if (op.kind === 'i2c_pullup') {
      for (const item of op.items) {
        await addTwoPinResistor(op.lcsc, item.rDes, item.slot, item.supplyNet, item.netName);
      }
    } else if (op.kind === 'swap_pmos') {
      const compRes = await eda.sch_SourcePrimitiveComponent.get({ ...identity, designator: op.designator });
      if (!compRes.ok || !compRes.value?.primitiveId) {
        throw new Error('MOSFET not found: ' + op.designator);
      }
      const primId = compRes.value.primitiveId;
      const geomRes = await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId: primId });
      if (!geomRes.ok) throw new Error('getGeometry failed for ' + op.designator);
      const sPin = geomRes.value.find((p) => String(p.pinNumber) === '2' || String(p.pinName).toUpperCase() === 'S');
      const dPin = geomRes.value.find((p) => String(p.pinNumber) === '3' || String(p.pinName).toUpperCase() === 'D');
      if (!sPin || !dPin) throw new Error('Missing S/D pin on ' + op.designator);

      const rmS = await eda.sch_SourcePrimitiveWire.removePinWires({ ...identity, primitiveId: primId, pinId: sPin.pinId });
      if (!rmS.ok) throw new Error('removePinWires S failed: ' + rmS.error?.message);
      const rmD = await eda.sch_SourcePrimitiveWire.removePinWires({ ...identity, primitiveId: primId, pinId: dPin.pinId });
      if (!rmD.ok) throw new Error('removePinWires D failed: ' + rmD.error?.message);

      await wirePinStub(sPin, op.oldDrainNet);
      await wirePinStub(dPin, op.oldSourceNet);
    } else if (op.kind === 'level_divider') {
      const rcvRes = await eda.sch_SourcePrimitiveComponent.get({ ...identity, designator: op.receiver });
      if (!rcvRes.ok || !rcvRes.value?.primitiveId) {
        throw new Error('Receiver IC not found: ' + op.receiver);
      }
      const rcvPrimId = rcvRes.value.primitiveId;
      const geomRes = await eda.sch_SourcePin.getGeometry({ ...identity, primitiveId: rcvPrimId });
      if (!geomRes.ok) throw new Error('getGeometry failed for ' + op.receiver);

      for (const pinNum of op.receiverPinNumbers) {
        const pin = geomRes.value.find((p) => String(p.pinNumber) === String(pinNum));
        if (!pin) continue;
        const rmRes = await eda.sch_SourcePrimitiveWire.removePinWires({ ...identity, primitiveId: rcvPrimId, pinId: pin.pinId });
        if (!rmRes.ok) throw new Error('removePinWires receiver failed: ' + rmRes.error?.message);
        await wirePinStub(pin, op.attenuatedNet);
      }
      await addTwoPinResistor(op.rSeriesLcsc, op.rSeriesDes, op.rSeriesSlot, op.net, op.attenuatedNet);
      await addTwoPinResistor(op.rShuntLcsc, op.rShuntDes, op.rShuntSlot, op.attenuatedNet, 'GND');
    }
  }

  const persistRes = await eda.sch_SourceDocument.waitForPersistReady({ projectId, timeoutMs: 60000 });
  if (!persistRes.ok) {
    throw new Error('waitForPersistReady failed: ' + persistRes.error?.code + ' ' + persistRes.error?.message);
  }
  const sync = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
  if (!sync?.ok || !(await eda.sch_Document.save())) throw new Error('Schematic save failed');
}

// Phase B: PCB synchronization, placement, DRC width rules, and auto-routing inside command group
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!pcbTab || !(await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000))) {
  throw new Error('PCB document failed to open');
}
await eda.dmt_EditorControl.activateDocument(pcbTab);

const { groupId } = await eda.pcb_Document.beginCommandGroup('CircuitGuard_AutoFix');
if (!groupId) throw new Error('Could not start PCB command group');
let committed = false;
try {

if (plan.schOps.length > 0) {
  const imported = await eda.pcb_Document.importChanges(sch.uuid, true);
  if (!imported) throw new Error('pcb_Document.importChanges returned false');

  // Place newly added components cleanly inside board outline
  const existingSet = new Set(plan.existingPcbDesignators);
  const allPcbComps = await eda.pcb_PrimitiveComponent.getAll();
  let slotIdx = 0;
  for (const pc of allPcbComps) {
    const des = pc.getState_Designator();
    if (!existingSet.has(des)) {
      const slot = plan.newPcbSlots[slotIdx++];
      if (!slot) throw new Error('Ran out of precomputed PCB placement slots for ' + des);
      await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
        x: slot.x,
        y: slot.y,
        rotation: 0,
        layer: 1,
      });
    }
  }
}

if (plan.pcbMoveOps.length > 0) {
  const allPcbComps = await eda.pcb_PrimitiveComponent.getAll();
  for (const mv of plan.pcbMoveOps) {
    const pc = allPcbComps.find((c) => c.getState_Designator() === mv.designator);
    if (!pc || pc.getState_PrimitiveLock() !== false || pc.getState_Layer() !== 1) {
      throw new Error('Cannot safely move missing, locked or bottom-side part: ' + mv.designator);
    }
    await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
      x: mv.x,
      y: mv.y,
      rotation: mv.rotation,
      layer: 1,
    });
  }
}

if (plan.pcbRuleOps.length > 0) {
  const origCfg = await eda.pcb_Drc.getCurrentRuleConfiguration();
  const newCfg = JSON.parse(JSON.stringify(origCfg.config));
  const trackTemplates = newCfg.Physics?.Track || {};
  const tplKey = trackTemplates.copperThickness1oz ? 'copperThickness1oz' : Object.keys(trackTemplates)[0];
  if (!tplKey) throw new Error('No base track rule template found in PCB_Drc config');

  // Never reassign a net out of a user-defined class or overwrite a user rule.
  const netRules = await eda.pcb_Drc.getNetRules();
  if (!Array.isArray(netRules)) throw new Error('Cannot confirm net rules');
  const targetEntries = (rules, net) => {
    const matches = [];
    for (const entry of rules) {
      if (entry.type === 'net' && entry.name === net) matches.push([entry]);
      if (entry.type !== 'netClass' || !entry.sub?.some(n => n.name === net)) continue;
      if (entry.sub.length !== 1) throw new Error('Shared net class requires review: ' + entry.name);
      matches.push([entry, entry.sub[0]]);
    }
    if (matches.length !== 1) throw new Error('Missing or ambiguous rule assignment: ' + net);
    return matches[0];
  };

  for (const rOp of plan.pcbRuleOps) {
    const safeNet = rOp.net.replace(/[^A-Za-z0-9_]/g, '_');
    const ruleName = 'CG_PWR_' + safeNet + '_' + rOp.requiredWidthMil + 'MIL';
    if (Object.hasOwn(trackTemplates, ruleName)) throw new Error('Track rule already exists: ' + ruleName);
    for (const entry of targetEntries(netRules, rOp.net)) entry.Track = ruleName;
    const widthMm = Number((rOp.requiredWidthMil * 0.0254).toFixed(4));
    const tpl = JSON.parse(JSON.stringify(trackTemplates[tplKey]));
    tpl.editName = ruleName;
    tpl.isSetDefault = false;
    for (const lk of Object.keys(tpl.form?.data || {})) {
      tpl.form.data[lk].minValue = widthMm;
      tpl.form.data[lk].defaultValue = widthMm;
      tpl.form.data[lk].maxValue = Math.max(2.54, Number((widthMm * 2).toFixed(4)));
    }
    newCfg.Physics.Track[ruleName] = tpl;
    rOp.ruleName = ruleName;
  }

  await eda.pcb_Drc.overwriteCurrentRuleConfiguration(newCfg);
  await eda.pcb_Drc.overwriteNetRules(netRules);
  const savedRules = await eda.pcb_Drc.getNetRules();
  for (const op of plan.pcbRuleOps) {
    if (targetEntries(savedRules, op.net).some(entry => entry.Track !== op.ruleName)) {
      throw new Error('Track rule update not confirmed: ' + op.net);
    }
  }
}

let routeStatus = null;
if (plan.routeNets.length) {
  const optComp = typeof EPCB_AutoRoutingOptimization !== 'undefined' ? EPCB_AutoRoutingOptimization.COMPLETION : 1;
  const modeKeep = typeof EPCB_AutoRoutingExistingPrimitiveMode !== 'undefined' ? EPCB_AutoRoutingExistingPrimitiveMode.KEEP : 'keep';
  const perPassLimitMs = 120000;
  const pollIntervalMs = 2000;
  const invokeReserveMs = Number.isFinite(plan.invokeReserveMs) && plan.invokeReserveMs >= 0 ? plan.invokeReserveMs : 45000;
  const configuredBudgetMs = Number.isFinite(plan.routeBudgetMs) && plan.routeBudgetMs > 0 ? plan.routeBudgetMs : 160000;
  const routeStartedAt = Date.now();
  const invokeRemainingMs =
    typeof mutateStartedAt === 'number' && Number.isFinite(plan.invokeTimeoutMs) && plan.invokeTimeoutMs > 0
      ? Math.max(0, plan.invokeTimeoutMs - invokeReserveMs - (routeStartedAt - mutateStartedAt))
      : Infinity;
  const totalRouteBudgetMs = Math.min(configuredBudgetMs, invokeRemainingMs);
  let virtualElapsedMs = 0;
  const routeElapsedMs = () => Math.max(Date.now() - routeStartedAt, virtualElapsedMs);
  const waitMs = async (ms) => {
    await sleep(ms);
    virtualElapsedMs += ms;
  };

  // REMOVE also tears up unrelated nets on 4.1.123, even with RoutingNets.
  const clearRouteNets = async () => {
    for (const net of plan.routeNets) {
      for (const kind of ['Line', 'Via']) {
        const api = eda['pcb_Primitive' + kind];
        const items = kind === 'Line' ? await api.getAll(net, undefined, false) : await api.getAll(net, false);
        if (!Array.isArray(items)) throw new Error('Failed to enumerate tracks: ' + net);
        const ids = items.filter(p => p.getState_Net() === net && p.getState_PrimitiveLock() === false &&
          (kind !== 'Line' || [1, 2].includes(p.getState_Layer()))).map(p => p.getState_PrimitiveId());
        if (ids.length && !(await api.delete(ids))) throw new Error('Cannot clear ' + kind + ' on ' + net);
      }
    }
  };

  const runRoutingPass = async () => {
    const passStartElapsed = routeElapsedMs();
    const passBudgetMs = Math.min(perPassLimitMs, totalRouteBudgetMs - passStartElapsed);
    if (passBudgetMs < pollIntervalMs) throw new Error('Routing deadline exceeded');
    let status = null;
    const job = await eda.pcb_Document.startAutoRouting({
      RoutingNets: plan.routeNets,
      optimization: optComp,
      existingPrimitiveMode: modeKeep,
    });
    if (!job?.jobId) throw new Error('ROUTING_STOP_UNCONFIRMED: missing routing job ID');
    try {
      while (true) {
        const remainingPassMs = passBudgetMs - (routeElapsedMs() - passStartElapsed);
        if (remainingPassMs <= 0) break;
        await waitMs(Math.min(pollIntervalMs, remainingPassMs));
        status = await eda.pcb_Document.getAutoJobStatus(job.jobId);
        if (status?.state === 'completed') break;
        if (!status || ['failed','error','cancelled','canceled'].includes(status.state)) {
          throw new Error('Routing failed: ' + JSON.stringify(status));
        }
      }
      if (status?.state !== 'completed') throw new Error('Routing deadline exceeded');
      return status;
    } catch (err) {
      if (!['failed','error','cancelled','canceled'].includes(status?.state)) {
        try {
          await eda.pcb_Document.cancelAutoJob(job.jobId);
        } catch {
          throw new Error('ROUTING_STOP_UNCONFIRMED: ' + job.jobId);
        }
        for (let attempt = 0; attempt < 20; attempt++) {
          let cancelStatus;
          try {
            cancelStatus = await eda.pcb_Document.getAutoJobStatus(job.jobId);
          } catch {
            throw new Error('ROUTING_STOP_UNCONFIRMED: ' + job.jobId);
          }
          if (['completed','failed','error','cancelled','canceled'].includes(cancelStatus?.state)) throw err;
          await sleep(500);
        }
        throw new Error('ROUTING_STOP_UNCONFIRMED: ' + job.jobId);
      }
      throw err;
    }
  };

  const hasRemainingRatlines = async () => {
    if (typeof eda.pcb_Document.getRatlines !== 'function') return false;
    let res = await eda.pcb_Document.getRatlines({ limit: 200 });
    if (Number.isSafeInteger(res?.total) && res.total > 0) {
      await waitMs(300);
      res = await eda.pcb_Document.getRatlines({ limit: 200 });
    }
    return Number.isSafeInteger(res?.total) && res.total > 0;
  };

  await clearRouteNets();
  routeStatus = await runRoutingPass();
  if ((await hasRemainingRatlines()) && totalRouteBudgetMs - routeElapsedMs() >= pollIntervalMs) {
    await clearRouteNets();
    routeStatus = await runRoutingPass();
  }

  // Ensure any power track rule width is also applied uniformly across segments
  for (const rOp of plan.pcbRuleOps) {
    for (const layer of [1, 2]) {
      const ids = (await eda.pcb_PrimitiveLine.getAllPrimitiveId(rOp.net, layer)) || [];
      for (const lid of ids) {
        const line = await eda.pcb_PrimitiveLine.get(lid);
        if (line.getState_Net() !== rOp.net || line.getState_PrimitiveLock() !== false) continue;
        if (line.getState_LineWidth() + 0.1 < rOp.requiredWidthMil) {
          await eda.pcb_PrimitiveLine.modify(lid, { lineWidth: rOp.requiredWidthMil });
        }
      }
    }
  }
}

if (!(await eda.pcb_Document.commitCommandGroup(groupId))) throw new Error('PCB command group commit failed');
committed = true;
if (!(await eda.pcb_Document.save())) throw new Error('PCB save failed');
return { groupId, routeStatus };
} catch (err) {
  if (!committed && !String(err).includes('ROUTING_STOP_UNCONFIRMED')) {
    await eda.pcb_Document.rollbackCommandGroup(groupId);
  }
  throw err;
}
`;

    unsafeToRestore = !ownsSession;
    const mutRes = runner.invoke<{ groupId: string; routeStatus: unknown }>(
      sid,
      mutateCode,
      invokeTimeoutMs,
    );

    if (!mutRes.ok || !mutRes.value?.groupId) {
      const reason = `Mutation execution error: ${JSON.stringify(mutRes.error)}`;
      unsafeToRestore = !ownsSession && (mutRes.error?.code !== 'EXECUTION_ERROR' ||
        /TIMEOUT|TIME.OUT|timed out|ROUTING_STOP_UNCONFIRMED/i.test(reason));
      throw new Error(reason);
    }
    if (scope.routes.size && (mutRes.value.routeStatus as { state?: string })?.state !== 'completed') {
      unsafeToRestore = !ownsSession;
      throw new Error('Routing completion not confirmed');
    }

    unsafeToRestore = false;
    // Allow brief filesystem flush before Gate 1 formatValidate reads disk files
    sleepSync(400);
    emitProgress('running_five_gates', '正在执行五重门禁验证 (formatValidate / SCH ERC / PCB DRC / Ratlines / HSG 网表)...');

    const confirmBoard = () => {
      if (JSON.stringify(getBoardTarget(resolveEprj3Project(projectDir))) !== JSON.stringify(target)) {
        throw new Error('Board association changed during the repair');
      }
    };
    confirmBoard();
    const { gates, postAudit } = runFiveGateVerification(
      runner,
      sid,
      projectDir,
      options.auditOptions,
    );

    const issues = checkComponents(hsg, postAudit.hsg, scope);
    const changedNets = geometryDifferences(initialGeometry, protectedGeometry(manifest.pcbs[0].filePath, scope.routes));
    gates.netlistAndSemantic.routeNets = [...scope.routes].sort();
    gates.netlistAndSemantic.unexpectedGeometry = changedNets;
    gates.netlistAndSemantic.unexpectedChanges = issues;
    if (issues.length || changedNets.length) {
      gates.netlistAndSemantic.passed = false;
      gates.allPassed = false;
    }
    const capFailures: string[] = [];
    for (const finding of fixableFindings) {
      const act = finding.remediation.suggestedAction;
      if (act?.action !== 'replace_higher_voltage_cap') continue;
      const before = preAudit.enrichedComponents.find((c) => c.designator === act.designator);
      const after = postAudit.enrichedComponents.find((c) => c.designator === act.designator);
      if (!before || !verifyCapacitorReplacement(before, after, Number(act.minRecommendedRatedV))) {
        capFailures.push(String(act.designator));
      }
    }
    if (capFailures.length) {
      gates.netlistAndSemantic.capacitorMismatches = capFailures;
      gates.netlistAndSemantic.passed = false;
      gates.allPassed = false;
    }

    if (gates.allPassed) {
      const checked = computeProjectDigest(projectDir).fileDigests;
      closeOnce();
      sleepSync(300);
      confirmBoard();
      const final = computeProjectDigest(projectDir);
      for (const file of Object.keys(checked)) {
        if (/[.](esch2|epcb2)$/i.test(file) && checked[file] !== final.fileDigests[file]) {
          throw new Error('Source changed after verification: ' + file);
        }
      }
      const digestAfter = final.rootSha256;
      emitProgress('completed', '五重门禁全部通过，已原子提交修图结果 (FIXED_VERIFIED)。', {
        digestBefore,
        digestAfter,
        gates,
      });
      return {
        status: 'FIXED_VERIFIED',
        projectDir,
        durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
        digestBefore,
        digestAfter,
        byteIdenticalToInitial: digestAfter === digestBefore,
        pinNetDiffFromInitialCount: computeHsgPinNetDiff(preAudit.hsg, postAudit.hsg).length,
        appliedFixes: plannedFixes,
        gates,
        sessionReused: !ownsSession,
        reusedSessionId: ownsSession ? null : sid,
        preAudit,
        postAudit,
      };
    }

    // Only undo in a reused window. Owned headless sessions are closed before restoring.
    if (!ownsSession) {
      runner.invoke(
        sid,
        `try { await eda.pcb_Document.undoLastCommandGroup(); } catch {} try { await eda.pcb_Document.save(); } catch {} return true;`,
        30_000,
      );
    }
    closeOnce();
    sleepSync(300);
    restoreProjectSnapshot(snapshot, projectDir);
    if (!ownsSession) {
      refreshReusedSessionAfterRestore(runner, sid);
    }
    const digestAfter = computeProjectDigest(projectDir).rootSha256;
    const restoredAudit = auditProject(projectDir, options.auditOptions);

    const failedGates: string[] = [];
    if (issues.length) failedGates.push('Gate5:' + issues.join(', '));
    if (changedNets.length) failedGates.push('Gate5:geometry(' + changedNets.join(', ') + ')');
    if (capFailures.length) failedGates.push('Gate5:capacitor(' + capFailures.join(', ') + ')');
    if (!gates.formatValidate.passed) failedGates.push('Gate1:formatValidate');
    if (!gates.schErc.passed) failedGates.push(`Gate2:schErc(${gates.schErc.errorCount} errors)`);
    if (!gates.pcbDrc.passed) failedGates.push('Gate3:pcbDrc');
    if (!gates.ratlines.passed) failedGates.push(`Gate4:ratlines(${gates.ratlines.unroutedCount} unrouted)`);
    if (!gates.netlistAndSemantic.passed) {
      failedGates.push(`Gate5:semantic(critical=${gates.netlistAndSemantic.remainingCriticalCount}, crossDomainDiff=${gates.netlistAndSemantic.crossDomainDiffCount})`);
    }
    const rollbackReason = `Verification failed at [${failedGates.join(', ')}]; project restored byte-for-byte to pre-fix snapshot.`;
    emitProgress('rolled_back', rollbackReason, {
      failedGates,
      digestBefore,
      digestAfter,
      byteIdenticalToInitial: digestAfter === digestBefore,
    });

    return {
      status: 'ROLLBACK_SAFE',
      projectDir,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      digestBefore,
      digestAfter,
      byteIdenticalToInitial: digestAfter === digestBefore,
      pinNetDiffFromInitialCount: computeHsgPinNetDiff(preAudit.hsg, restoredAudit.hsg).length,
      appliedFixes: [],
      gates,
      rollbackReason,
      sessionReused: !ownsSession,
      reusedSessionId: ownsSession ? null : sid,
      preAudit,
      postAudit: restoredAudit,
    };
  } catch (err: unknown) {
    try { closeOnce(); } catch { unsafeToRestore = true; }
    if (unsafeToRestore || !fs.existsSync(projectDir)) return preserveBackup(String(err));
    sleepSync(300);
    if (fs.existsSync(projectDir)) {
      restoreProjectSnapshot(snapshot, projectDir);
      if (!ownsSession) {
        refreshReusedSessionAfterRestore(runner, sid);
      }
    }
    const digestAfter = computeProjectDigest(projectDir).rootSha256;
    const restoredAudit = auditProject(projectDir, options.auditOptions);
    const errMsg = err instanceof Error ? err.message : String(err);
    emitProgress('rolled_back', `事务异常回滚: ${errMsg}`, { digestBefore, digestAfter });
    return {
      status: 'ROLLBACK_SAFE',
      projectDir,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      digestBefore,
      digestAfter,
      byteIdenticalToInitial: digestAfter === digestBefore,
      pinNetDiffFromInitialCount: computeHsgPinNetDiff(preAudit.hsg, restoredAudit.hsg).length,
      appliedFixes: [],
      gates: null,
      rollbackReason: errMsg,
      sessionReused: !ownsSession,
      reusedSessionId: ownsSession ? null : sid,
      preAudit,
      postAudit: restoredAudit,
    };
  } finally {
    closeOnce();
  }
}
