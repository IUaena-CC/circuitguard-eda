import fs from 'node:fs';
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
  if (!bestPair) {
    throw new Error('Failed to pick feedback resistor pair from Basic Part catalog');
  }
  return {
    rTopLcsc: bestPair.top.lcsc,
    rTopOhms: bestPair.top.ohms,
    rBotLcsc: bestPair.bot.lcsc,
    rBotOhms: bestPair.bot.ohms,
    expectedVoutV: Math.round(bestPair.vout * 10000) / 10000,
  };
}

function chooseSafeCapCandidates(
  hsg: HardwareSemanticGraph,
  designator: string,
  railVoltageV: number,
): string[] {
  const comp = hsg.componentsByDesignator[designator];
  const pkg = (comp?.packageName ?? '').toUpperCase();
  const val = (comp?.value ?? '').toLowerCase();
  const isMicroF = val.includes('u') || val.includes('µ');
  if (pkg.includes('1206')) {
    return railVoltageV <= 16.5 ? ['C29823', 'C15850', 'C14663'] : ['C29823', 'C14663'];
  }
  if (isMicroF && railVoltageV <= 16.5) {
    return ['C15850', 'C29823', 'C14663'];
  }
  return ['C14663', 'C29823'];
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
): string | null {
  const listRes = runner.sessionList();
  if (!listRes.ok || !Array.isArray(listRes.value)) return null;
  const targetDirNorm = normalizeFsPath(projectDir);
  const targetEprj3Norm = eprj3Path ? normalizeFsPath(eprj3Path) : null;

  for (const s of listRes.value) {
    if (!s || s.status === 'closed' || !s.path) continue;
    const spNorm = normalizeFsPath(s.path);
    const parentNorm = normalizeFsPath(path.dirname(s.path));
    if (
      spNorm === targetDirNorm ||
      (targetEprj3Norm && spNorm === targetEprj3Norm) ||
      parentNorm === targetDirNorm
    ) {
      return s.sessionId;
    }
  }
  return null;
}

function flushSessionDocumentsToDisk(runner: LcedaRunner, sessionId: string): void {
  runner.invoke(
    sessionId,
    `
try { await eda.sch_Document.save(); } catch {}
try { await eda.pcb_Document.save(); } catch {}
try {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && cur.uuid) {
    await eda.sch_SourceDocument.waitForPersistReady({ projectId: cur.uuid, timeoutMs: 20000 });
  }
} catch {}
try { await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 20000 }); } catch {}
return true;
`,
    30_000,
  );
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

  let reusedSid: string | null = options.reuseSessionId?.trim() || null;
  if (!reusedSid && options.autoReuseGuiSession) {
    reusedSid = findMatchingOpenSession(runner, projectDir, manifest.eprj3Path);
  }
  if (reusedSid) {
    emitProgress('flushing_gui', '正在同步当前 JLCEDA GUI 窗口中的未保存修改至磁盘...', {
      sessionId: reusedSid,
    });
    flushSessionDocumentsToDisk(runner, reusedSid);
    sleepSync(200);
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

  // Fast-path guardrail: clean boards & non-fixable / unknown specs touch zero files
  if (fixableFindings.length === 0) {
    emitProgress('completed', '未检测到可自动修复的致命缺陷，保持原工程零修改。', {
      status: 'NO_CHANGES_NEEDED',
    });
    return {
      status: 'NO_CHANGES_NEEDED',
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
      const railVoltageV = Number(act.railVoltageV ?? 12);
      const candidates = chooseSafeCapCandidates(hsg, designator, railVoltageV);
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

  const closeOnce = () => {
    if (ownsSession && !sessionClosed) {
      sessionClosed = true;
      runner.closeSession(sid, true);
    }
  };

  emitProgress(
    'mutating_eda',
    `正在通过 JLCEDA Pro (${ownsSession ? '无头验证会话' : '已打开的 GUI 窗口'}) 执行 ${plannedFixes.length} 项原位原理图/PCB 修改...`,
    { sessionId: sid, sessionReused: !ownsSession, actionCount: plannedFixes.length },
  );

  try {
    const mutateCode = `
const plan = ${JSON.stringify({
      lcscNeeded: Array.from(lcscNeeded),
      schOps,
      pcbMoveOps,
      pcbRuleOps,
      newPcbSlots,
      existingPcbDesignators,
    })};

const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('fx-' + Math.random(), ms, r));
let projInfo = null;
for (let i = 0; i < 30; i++) {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && cur.uuid) {
    await eda.dmt_Project.waitForReady(cur.uuid, 30000);
    projInfo = cur;
    break;
  }
  await sleep(1000);
}
if (!projInfo || !projInfo.uuid) {
  throw new Error('Timed out waiting for project to finish loading in session');
}
const projectId = projInfo.uuid;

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
const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
if (!schematics || schematics.length === 0 || !schematics[0].page?.length) {
  throw new Error('No schematic page found');
}
const sch = schematics[0];
const page = sch.page[0];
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
  await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
  await eda.sch_Document.save();
}

// Phase B: PCB synchronization, placement, DRC width rules, and auto-routing inside command group
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (!pcbs || pcbs.length === 0) throw new Error('No PCB document found');
const pcbUuid = pcbs[0].uuid;

if (plan.schOps.length > 0) {
  const boards = await eda.dmt_Board.getAllBoardsInfo();
  if (!boards?.[0]?.schematic) {
    for (const b of (boards || [])) {
      try { await eda.dmt_Board.deleteBoard(b.name); } catch {}
    }
    await eda.dmt_Project.waitForReady(projectId, 30000);
    await eda.dmt_Board.createBoard(sch.uuid, pcbUuid);
    await eda.dmt_Project.waitForReady(projectId, 30000);
  }
}

const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (!pcbTab || !(await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000))) {
  throw new Error('PCB document failed to open');
}
await eda.dmt_EditorControl.activateDocument(pcbTab);

const { groupId } = await eda.pcb_Document.beginCommandGroup('CircuitGuard_AutoFix');
let needsReroute = false;

if (plan.schOps.length > 0) {
  const imported = await eda.pcb_Document.importChanges(undefined, true);
  if (!imported) throw new Error('pcb_Document.importChanges returned false');
  needsReroute = true;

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
    if (!pc) throw new Error('PCB component not found for move: ' + mv.designator);
    await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
      x: mv.x,
      y: mv.y,
      rotation: mv.rotation,
      layer: 1,
    });
    needsReroute = true;
  }
}

if (plan.pcbRuleOps.length > 0) {
  const origCfg = await eda.pcb_Drc.getCurrentRuleConfiguration();
  const newCfg = JSON.parse(JSON.stringify(origCfg.config));
  const trackTemplates = newCfg.Physics?.Track || {};
  const tplKey = trackTemplates.copperThickness1oz ? 'copperThickness1oz' : Object.keys(trackTemplates)[0];
  if (!tplKey) throw new Error('No base track rule template found in PCB_Drc config');

  // Remove target nets from any existing net classes first
  const existingClasses = (await eda.pcb_Drc.getAllNetClasses()) || [];
  const targetNetSet = new Set(plan.pcbRuleOps.map((r) => r.net));
  for (const clsName of existingClasses) {
    for (const n of targetNetSet) {
      try {
        await eda.pcb_Drc.removeNetFromNetClass(clsName, n);
      } catch {}
    }
  }

  for (const rOp of plan.pcbRuleOps) {
    const safeNet = rOp.net.replace(/[^A-Za-z0-9_]/g, '_');
    const ruleName = 'CG_PWR_' + safeNet + '_' + rOp.requiredWidthMil + 'MIL';
    const className = 'CG_CLASS_' + safeNet;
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
    rOp.className = className;
  }

  await eda.pcb_Drc.overwriteCurrentRuleConfiguration(newCfg);

  for (const rOp of plan.pcbRuleOps) {
    await eda.pcb_Drc.createNetClass(rOp.className, [rOp.net], { r: 255, g: 120, b: 0, alpha: 1 });
  }

  const netRules = await eda.pcb_Drc.getNetRules();
  for (const rOp of plan.pcbRuleOps) {
    for (const entry of netRules) {
      if (entry.type === 'netClass' && entry.name === rOp.className) {
        entry.Track = rOp.ruleName;
        if (Array.isArray(entry.sub)) {
          for (const s of entry.sub) s.Track = rOp.ruleName;
        }
      }
    }
  }
  await eda.pcb_Drc.overwriteNetRules(netRules);
  needsReroute = true;
}

let routeStatus = null;
if (needsReroute) {
  const optComp = typeof EPCB_AutoRoutingOptimization !== 'undefined' ? EPCB_AutoRoutingOptimization.COMPLETION : 1;
  const modeRemove = typeof EPCB_AutoRoutingExistingPrimitiveMode !== 'undefined' ? EPCB_AutoRoutingExistingPrimitiveMode.REMOVE : 'remove';
  const job = await eda.pcb_Document.startAutoRouting({
    optimization: optComp,
    existingPrimitiveMode: modeRemove,
  });
  for (let i = 0; i < 60; i++) {
    await sleep(2000);
    routeStatus = await eda.pcb_Document.getAutoJobStatus(job.jobId);
    const st = String(routeStatus?.status || routeStatus?.state || '').toLowerCase();
    if (st === 'completed' || st === 'done' || st === 'finished' || st === 'failed' || st === 'error' || st === 'cancelled' || routeStatus?.finished === true) {
      break;
    }
  }

  // Ensure any power track rule width is also applied uniformly across segments
  for (const rOp of plan.pcbRuleOps) {
    for (const layer of [1, 2]) {
      const ids = (await eda.pcb_PrimitiveLine.getAllPrimitiveId(rOp.net, layer)) || [];
      for (const lid of ids) {
        try {
          const lineObj = await eda.pcb_PrimitiveLine.get(lid);
          const curW = lineObj?.getState_LineWidth?.() ?? 0;
          if (curW + 0.1 < rOp.requiredWidthMil) {
            await eda.pcb_PrimitiveLine.modify(lid, { lineWidth: rOp.requiredWidthMil });
          }
        } catch {}
      }
    }
  }
}

await eda.pcb_Document.commitCommandGroup(groupId);
await eda.pcb_Document.save();
return { groupId, routeStatus };
`;

    const mutRes = runner.invoke<{ groupId: string; routeStatus: unknown }>(
      sid,
      mutateCode,
      options.timeoutMs ?? 240_000,
    );

    if (!mutRes.ok || !mutRes.value) {
      const errMsg = `Mutation execution error: ${JSON.stringify(mutRes.error)}`;
      closeOnce();
      sleepSync(300);
      restoreProjectSnapshot(snapshot, projectDir);
      if (!ownsSession) {
        refreshReusedSessionAfterRestore(runner, sid);
      }
      const digestAfter = computeProjectDigest(projectDir).rootSha256;
      const postAudit = auditProject(projectDir, options.auditOptions);
      emitProgress('rolled_back', `修改阶段异常，已字节级回滚至修复前快照 (${errMsg})`, {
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
        pinNetDiffFromInitialCount: computeHsgPinNetDiff(preAudit.hsg, postAudit.hsg).length,
        appliedFixes: plannedFixes,
        gates: null,
        rollbackReason: errMsg,
        sessionReused: !ownsSession,
        reusedSessionId: ownsSession ? null : sid,
        preAudit,
        postAudit,
      };
    }

    // Allow brief filesystem flush before Gate 1 formatValidate reads disk files
    sleepSync(400);
    emitProgress('running_five_gates', '正在执行五重门禁验证 (formatValidate / SCH ERC / PCB DRC / Ratlines / HSG 网表)...');

    const { gates, postAudit } = runFiveGateVerification(
      runner,
      sid,
      projectDir,
      options.auditOptions,
    );

    if (gates.allPassed) {
      sleepSync(300);
      closeOnce();
      const digestAfter = computeProjectDigest(projectDir).rootSha256;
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

    // One or more verification gates failed: undo last committed group + close owned session + byte-exact restore
    try {
      runner.invoke(
        sid,
        `try { await eda.pcb_Document.undoLastCommandGroup(); } catch {} try { await eda.pcb_Document.save(); } catch {} return true;`,
        30_000,
      );
    } catch {
      // ignore if session already torn down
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
    if (!gates.formatValidate.passed) failedGates.push('Gate1:formatValidate');
    if (!gates.schErc.passed) failedGates.push(`Gate2:schErc(${gates.schErc.errorCount} errors)`);
    if (!gates.pcbDrc.passed) failedGates.push('Gate3:pcbDrc');
    if (!gates.ratlines.passed) failedGates.push(`Gate4:ratlines(${gates.ratlines.unroutedCount} unrouted)`);
    if (!gates.netlistAndSemantic.passed) {
      failedGates.push(`Gate5:semantic(critical=${gates.netlistAndSemantic.remainingCriticalCount}, selfDiff=${gates.netlistAndSemantic.netlistSelfDiffCount})`);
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
      appliedFixes: plannedFixes,
      gates,
      rollbackReason,
      sessionReused: !ownsSession,
      reusedSessionId: ownsSession ? null : sid,
      preAudit,
      postAudit: restoredAudit,
    };
  } catch (err: unknown) {
    closeOnce();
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
      appliedFixes: plannedFixes,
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
