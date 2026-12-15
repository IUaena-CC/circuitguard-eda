import type {
  HardwareSemanticGraph,
  HsgComponent,
  HsgPcbPad,
  HsgPcbTrack,
  HsgPcbVia,
} from '../parser/types.ts';
import type { EnrichedComponent } from '../specs/enricher.ts';
import type { AuditFinding } from './types.ts';

export type PcbCraftRuleId =
  | 'RT-11'
  | 'RT-11B'
  | 'RT-26'
  | 'RT-33'
  | 'RT-34'
  | 'T-JUNCTION'
  | 'L18'
  | 'DFM-01';

export interface PcbCraftIssue {
  ruleId: PcbCraftRuleId;
  severity: 'warning' | 'info';
  net: string;
  layerId: number;
  xMil: number;
  yMil: number;
  xMm: number;
  yMm: number;
  detail: string;
  primitiveId?: string;
}

export interface PcbCraftsmanshipMetrics {
  totalSegments: number;
  totalTrackLengthMm: number;
  totalVias: number;
  totalSignalVias: number;
  totalGroundVias: number;
  non45SegmentCount: number;
  rightAngleCount: number;
  acuteAngleCount: number;
  longDiagonalCount: number;
  shortStubCount: number;
  traceThroughPassiveCount: number;
  danglingStubCount: number;
  tJunctionCount: number;
  returnViaExceedCount: number;
  maxReturnViaDistanceMm: number | null;
  smdViaInPadCount: number;
  thermalPadViaCount: number;
  costScore: number;
  craftScore: number;
  grade: 'A' | 'B' | 'C' | 'D';
}

export interface PcbCraftsmanshipReport {
  metrics: PcbCraftsmanshipMetrics;
  issues: PcbCraftIssue[];
  truncatedIssueCount: number;
}

const MIL_TO_MM = 0.0254;
const MM_TO_MIL = 1 / MIL_TO_MM;
const MAX_STORED_ISSUES = 120;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function snapKey(layerId: number, net: string, xMil: number, yMil: number): string {
  const sx = Math.round(xMil * 2);
  const sy = Math.round(yMil * 2);
  return `${layerId}|${net}|${sx}|${sy}`;
}

function isGroundNet(net: string): boolean {
  return /^(GND|AGND|DGND|PGND|VSS|GROUND|0)$/i.test(net.trim());
}

function normalizeAngle180(deg: number): number {
  let a = deg % 180;
  if (a < 0) a += 180;
  return a;
}

function pointToSegmentDistAndT(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { dist: number; t: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-9) {
    return { dist: Math.hypot(px - x1, py - y1), t: 0 };
  }
  const tRaw = ((px - x1) * dx + (py - y1) * dy) / len2;
  const t = Math.max(0, Math.min(1, tRaw));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return { dist: Math.hypot(px - projX, py - projY), t: tRaw };
}

function pointNearPad(xMil: number, yMil: number, layerId: number, pad: HsgPcbPad): boolean {
  if (pad.layerId !== 12 && pad.layerId !== layerId) return false;
  const halfW = Math.max(pad.widthMil / 2, 4) + 2.5;
  const halfH = Math.max(pad.heightMil / 2, 4) + 2.5;
  return Math.abs(xMil - pad.xMil) <= halfW && Math.abs(yMil - pad.yMil) <= halfH;
}

function isPassiveTwoPinSmd(comp: HsgComponent, enriched?: EnrichedComponent): boolean {
  if (!comp.pcb || comp.pcb.pads.length !== 2) return false;
  const [p1, p2] = comp.pcb.pads;
  if ((p1.layerId !== 1 && p1.layerId !== 2) || p1.layerId !== p2.layerId) return false;
  const spacingMm = Math.hypot(p1.xMm - p2.xMm, p1.yMm - p2.yMm);
  if (spacingMm < 0.4 || spacingMm > 5.0) return false;
  if (enriched) {
    return (
      enriched.category === 'resistor' ||
      enriched.category === 'capacitor' ||
      enriched.category === 'inductor'
    );
  }
  return /^(R|C|L|FB)\d+/i.test(comp.designator.trim());
}

/**
 * Analyze PCB geometric craftsmanship and manufacturing quality directly from parsed HSG data
 * (short stubs, long diagonal traces, non-45/90/acute bends, traces crossing SMD passives,
 * T-junctions, dangling stubs, return-via distance, and via-in-pad).
 */
export function analyzePcbCraftsmanship(
  hsg: HardwareSemanticGraph,
  enrichedList?: EnrichedComponent[],
): PcbCraftsmanshipReport {
  const enrichedByDes = new Map<string, EnrichedComponent>();
  for (const e of enrichedList ?? []) {
    enrichedByDes.set(e.designator, e);
  }

  const allTracks: HsgPcbTrack[] = [];
  const allVias: HsgPcbVia[] = [];
  const padsByNet = new Map<string, HsgPcbPad[]>();
  const smdPads: Array<{ compDes: string; pad: HsgPcbPad }> = [];
  const pourLayersByNet = new Map<string, Set<number>>();

  for (const netObj of hsg.netList) {
    for (const tr of netObj.tracks) allTracks.push(tr);
    for (const v of netObj.vias) allVias.push(v);
    if (netObj.pours.length > 0) {
      const s = new Set<number>();
      for (const p of netObj.pours) s.add(p.layerId);
      pourLayersByNet.set(netObj.name, s);
    }
  }

  for (const comp of hsg.components) {
    if (!comp.pcb) continue;
    for (const pad of comp.pcb.pads) {
      const arr = padsByNet.get(pad.net) ?? [];
      arr.push(pad);
      padsByNet.set(pad.net, arr);
      if (pad.layerId === 1 || pad.layerId === 2) {
        smdPads.push({ compDes: comp.designator, pad });
      }
    }
  }

  const issues: PcbCraftIssue[] = [];
  let totalIssueCount = 0;
  const recordIssue = (issue: PcbCraftIssue) => {
    totalIssueCount++;
    if (issues.length < MAX_STORED_ISSUES) {
      issues.push(issue);
    }
  };

  let totalTrackLengthMm = 0;
  let non45SegmentCount = 0;
  let longDiagonalCount = 0;
  let shortStubCount = 0;

  interface VertexAdj {
    layerId: number;
    net: string;
    xMil: number;
    yMil: number;
    edges: Array<{
      trackId: string;
      otherXMil: number;
      otherYMil: number;
    }>;
  }
  const vertices = new Map<string, VertexAdj>();
  const tracksByLayerNet = new Map<string, HsgPcbTrack[]>();

  const addVertexEdge = (
    tr: HsgPcbTrack,
    xMil: number,
    yMil: number,
    otherXMil: number,
    otherYMil: number,
  ) => {
    const key = snapKey(tr.layerId, tr.net, xMil, yMil);
    let node = vertices.get(key);
    if (!node) {
      node = { layerId: tr.layerId, net: tr.net, xMil, yMil, edges: [] };
      vertices.set(key, node);
    }
    node.edges.push({ trackId: tr.id, otherXMil, otherYMil });
  };

  for (const tr of allTracks) {
    totalTrackLengthMm += tr.lengthMm;
    const dx = tr.endXMil - tr.startXMil;
    const dy = tr.endYMil - tr.startYMil;
    const lenMil = Math.hypot(dx, dy);

    if (lenMil > 0.05) {
      addVertexEdge(tr, tr.startXMil, tr.startYMil, tr.endXMil, tr.endYMil);
      addVertexEdge(tr, tr.endXMil, tr.endYMil, tr.startXMil, tr.startYMil);

      const lnKey = `${tr.layerId}|${tr.net}`;
      const lnArr = tracksByLayerNet.get(lnKey) ?? [];
      lnArr.push(tr);
      tracksByLayerNet.set(lnKey, lnArr);
    }

    const midXMil = round2((tr.startXMil + tr.endXMil) / 2);
    const midYMil = round2((tr.startYMil + tr.endYMil) / 2);

    if (tr.lengthMm > 0.001 && tr.lengthMm < 0.5) {
      shortStubCount++;
      recordIssue({
        ruleId: 'RT-26',
        severity: 'info',
        net: tr.net,
        layerId: tr.layerId,
        xMil: midXMil,
        yMil: midYMil,
        xMm: round2(midXMil * MIL_TO_MM),
        yMm: round2(midYMil * MIL_TO_MM),
        detail: `碎片短线段 ${round2(tr.lengthMm)}mm (<0.5mm)`,
        primitiveId: tr.id,
      });
    }

    if (lenMil >= 4) {
      const ang = normalizeAngle180((Math.atan2(dy, dx) * 180) / Math.PI);
      const nearest45 = Math.round(ang / 45) * 45;
      const dev45 = Math.abs(ang - nearest45);
      if (dev45 > 1.5) {
        non45SegmentCount++;
        recordIssue({
          ruleId: 'RT-11',
          severity: 'warning',
          net: tr.net,
          layerId: tr.layerId,
          xMil: midXMil,
          yMil: midYMil,
          xMm: round2(midXMil * MIL_TO_MM),
          yMm: round2(midYMil * MIL_TO_MM),
          detail: `非45°任意斜角走线 (${round2(ang)}°, 长 ${round2(tr.lengthMm)}mm)`,
          primitiveId: tr.id,
        });
      } else {
        const mod90 = ang % 90;
        if (Math.abs(mod90 - 45) <= 2.5 && tr.lengthMm > 3.0) {
          longDiagonalCount++;
          recordIssue({
            ruleId: 'RT-11B',
            severity: 'info',
            net: tr.net,
            layerId: tr.layerId,
            xMil: midXMil,
            yMil: midYMil,
            xMm: round2(midXMil * MIL_TO_MM),
            yMm: round2(midYMil * MIL_TO_MM),
            detail: `45°长斜线 ${round2(tr.lengthMm)}mm (>3.0mm 过渡阈值)`,
            primitiveId: tr.id,
          });
        }
      }
    }
  }

  // Helper: test whether vertex sits on a same-net pad or via
  const isAnchorPadOrVia = (layerId: number, net: string, xMil: number, yMil: number): boolean => {
    for (const v of allVias) {
      if (v.net === net && Math.hypot(xMil - v.xMil, yMil - v.yMil) <= Math.max(v.viaDiameterMil / 2, 8) + 2.5) {
        return true;
      }
    }
    const netPads = padsByNet.get(net) ?? [];
    for (const p of netPads) {
      if (pointNearPad(xMil, yMil, layerId, p)) return true;
    }
    return false;
  };

  let rightAngleCount = 0;
  let acuteAngleCount = 0;
  let danglingStubCount = 0;
  let tJunctionCount = 0;

  for (const node of vertices.values()) {
    const onAnchor = isAnchorPadOrVia(node.layerId, node.net, node.xMil, node.yMil);
    const xMm = round2(node.xMil * MIL_TO_MM);
    const yMm = round2(node.yMil * MIL_TO_MM);

    if (node.edges.length === 2 && !onAnchor) {
      const [e1, e2] = node.edges;
      const ux = e1.otherXMil - node.xMil;
      const uy = e1.otherYMil - node.yMil;
      const vx = e2.otherXMil - node.xMil;
      const vy = e2.otherYMil - node.yMil;
      const magU = Math.hypot(ux, uy);
      const magV = Math.hypot(vx, vy);
      if (magU > 1 && magV > 1) {
        const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (magU * magV)));
        const angleDeg = (Math.acos(cos) * 180) / Math.PI;
        if (angleDeg >= 88 && angleDeg <= 92) {
          rightAngleCount++;
          recordIssue({
            ruleId: 'RT-11',
            severity: 'warning',
            net: node.net,
            layerId: node.layerId,
            xMil: round2(node.xMil),
            yMil: round2(node.yMil),
            xMm,
            yMm,
            detail: `90°直角拐弯 (${round2(angleDeg)}°)`,
          });
        } else if (angleDeg < 88) {
          acuteAngleCount++;
          recordIssue({
            ruleId: 'RT-11',
            severity: 'warning',
            net: node.net,
            layerId: node.layerId,
            xMil: round2(node.xMil),
            yMil: round2(node.yMil),
            xMm,
            yMm,
            detail: `锐角折返拐弯 (${round2(angleDeg)}° < 90°)`,
          });
        }
      }
    } else if (node.edges.length >= 3 && !onAnchor) {
      tJunctionCount++;
      recordIssue({
        ruleId: 'T-JUNCTION',
        severity: 'info',
        net: node.net,
        layerId: node.layerId,
        xMil: round2(node.xMil),
        yMil: round2(node.yMil),
        xMm,
        yMm,
        detail: `走线 T 型分叉节点 (度=${node.edges.length})`,
      });
    } else if (node.edges.length === 1 && !onAnchor) {
      // Check if endpoint connects to an endpoint across snapKey boundary or T-junctions on another segment
      const sameLN = tracksByLayerNet.get(`${node.layerId}|${node.net}`) ?? [];
      let connectsAtEndpoint = false;
      let hitsTrackInterior = false;
      for (const tr of sameLN) {
        if (tr.id === node.edges[0].trackId) continue;
        const { dist, t } = pointToSegmentDistAndT(
          node.xMil,
          node.yMil,
          tr.startXMil,
          tr.startYMil,
          tr.endXMil,
          tr.endYMil,
        );
        if (dist <= 1.5 && (t <= 0.04 || t >= 0.96)) {
          connectsAtEndpoint = true;
          break;
        }
        if (dist <= 1.2 && t > 0.04 && t < 0.96) {
          hitsTrackInterior = true;
          break;
        }
      }
      if (connectsAtEndpoint) {
        // Connected across snapKey quantization boundary; not a stub or T-junction
      } else if (hitsTrackInterior) {
        tJunctionCount++;
        recordIssue({
          ruleId: 'T-JUNCTION',
          severity: 'info',
          net: node.net,
          layerId: node.layerId,
          xMil: round2(node.xMil),
          yMil: round2(node.yMil),
          xMm,
          yMm,
          detail: '导线端头搭接至主干线中间形成 T 型分叉',
        });
      } else {
        const hasPourOnLayer = pourLayersByNet.get(node.net)?.has(node.layerId) ?? false;
        if (!hasPourOnLayer) {
          danglingStubCount++;
          recordIssue({
            ruleId: 'RT-34',
            severity: 'warning',
            net: node.net,
            layerId: node.layerId,
            xMil: round2(node.xMil),
            yMil: round2(node.yMil),
            xMm,
            yMm,
            detail: '悬空死端线头（度=1且未落于同网焊盘或过孔）',
          });
        }
      }
    }
  }

  // RT-33: Trace crossing center of 2-pin SMD passives (other nets, same layer, <= 0.35mm)
  let traceThroughPassiveCount = 0;
  const maxPassiveDistMil = 0.35 * MM_TO_MIL;
  for (const comp of hsg.components) {
    const enr = enrichedByDes.get(comp.designator);
    if (!isPassiveTwoPinSmd(comp, enr) || !comp.pcb) continue;
    const [p1, p2] = comp.pcb.pads;
    const midX = (p1.xMil + p2.xMil) / 2;
    const midY = (p1.yMil + p2.yMil) / 2;
    const compNets = new Set([p1.net, p2.net]);
    for (const tr of allTracks) {
      if (tr.layerId !== p1.layerId || compNets.has(tr.net)) continue;
      const { dist } = pointToSegmentDistAndT(midX, midY, tr.startXMil, tr.startYMil, tr.endXMil, tr.endYMil);
      if (dist <= maxPassiveDistMil) {
        traceThroughPassiveCount++;
        recordIssue({
          ruleId: 'RT-33',
          severity: 'info',
          net: tr.net,
          layerId: tr.layerId,
          xMil: round2(midX),
          yMil: round2(midY),
          xMm: round2(midX * MIL_TO_MM),
          yMm: round2(midY * MIL_TO_MM),
          detail: `${tr.net} 走线穿过贴片器件 ${comp.designator} 焊盘中心 (${round2(dist * MIL_TO_MM)}mm)`,
          primitiveId: tr.id,
        });
        break;
      }
    }
  }

  // L18: Signal via to nearest ground return via > 1.0 mm
  const gndVias = allVias.filter((v) => isGroundNet(v.net));
  const sigVias = allVias.filter((v) => v.net && !isGroundNet(v.net));
  let returnViaExceedCount = 0;
  let maxReturnViaDistanceMm: number | null = null;
  if (gndVias.length > 0 && sigVias.length > 0) {
    for (const sv of sigVias) {
      let bestMm = Infinity;
      for (const gv of gndVias) {
        const d = Math.hypot(sv.xMm - gv.xMm, sv.yMm - gv.yMm);
        if (d < bestMm) bestMm = d;
      }
      if (Number.isFinite(bestMm)) {
        if (maxReturnViaDistanceMm === null || bestMm > maxReturnViaDistanceMm) {
          maxReturnViaDistanceMm = round2(bestMm);
        }
        if (bestMm > 1.0) {
          returnViaExceedCount++;
          recordIssue({
            ruleId: 'L18',
            severity: 'info',
            net: sv.net,
            layerId: 12,
            xMil: round2(sv.xMil),
            yMil: round2(sv.yMil),
            xMm: round2(sv.xMm),
            yMm: round2(sv.yMm),
            detail: `信号过孔最近回流地孔 ${round2(bestMm)}mm (>1.0mm)`,
            primitiveId: sv.id,
          });
        }
      }
    }
  }

  // DFM-01: Via inside SMD pad
  let smdViaInPadCount = 0;
  let thermalPadViaCount = 0;
  for (const v of allVias) {
    for (const { compDes, pad } of smdPads) {
      const halfW = pad.widthMil / 2;
      const halfH = pad.heightMil / 2;
      if (Math.abs(v.xMil - pad.xMil) <= halfW && Math.abs(v.yMil - pad.yMil) <= halfH) {
        const isThermal = Math.min(pad.widthMil, pad.heightMil) >= 45;
        if (isThermal) {
          thermalPadViaCount++;
        } else {
          smdViaInPadCount++;
          recordIssue({
            ruleId: 'DFM-01',
            severity: 'warning',
            net: v.net || pad.net,
            layerId: pad.layerId,
            xMil: round2(v.xMil),
            yMil: round2(v.yMil),
            xMm: round2(v.xMm),
            yMm: round2(v.yMm),
            detail: `普通 SMD 焊盘内存在非盘中孔 ${compDes}.${pad.padNumber}（无树脂塞孔易虚焊）`,
            primitiveId: v.id,
          });
        }
        break;
      }
    }
  }

  const penaltySum =
    non45SegmentCount * 12 +
    rightAngleCount * 10 +
    acuteAngleCount * 15 +
    longDiagonalCount * 6 +
    shortStubCount * 3 +
    traceThroughPassiveCount * 14 +
    danglingStubCount * 16 +
    tJunctionCount * 8 +
    returnViaExceedCount * 5 +
    smdViaInPadCount * 18;

  const denom = Math.max(20, allTracks.length * 0.4 + allVias.length);
  const craftScore = round2(100 * Math.exp(-penaltySum / (denom * 8)));
  const costScore = round2(
    totalTrackLengthMm +
      non45SegmentCount * 500 +
      rightAngleCount * 400 +
      acuteAngleCount * 600 +
      longDiagonalCount * 300 +
      shortStubCount * 200 +
      traceThroughPassiveCount * 800 +
      danglingStubCount * 700 +
      tJunctionCount * 500 +
      returnViaExceedCount * 250 +
      smdViaInPadCount * 900,
  );
  const grade: PcbCraftsmanshipMetrics['grade'] =
    craftScore >= 90 ? 'A' : craftScore >= 75 ? 'B' : craftScore >= 55 ? 'C' : 'D';

  return {
    metrics: {
      totalSegments: allTracks.length,
      totalTrackLengthMm: round2(totalTrackLengthMm),
      totalVias: allVias.length,
      totalSignalVias: sigVias.length,
      totalGroundVias: gndVias.length,
      non45SegmentCount,
      rightAngleCount,
      acuteAngleCount,
      longDiagonalCount,
      shortStubCount,
      traceThroughPassiveCount,
      danglingStubCount,
      tJunctionCount,
      returnViaExceedCount,
      maxReturnViaDistanceMm,
      smdViaInPadCount,
      thermalPadViaCount,
      costScore,
      craftScore,
      grade,
    },
    issues,
    truncatedIssueCount: Math.max(0, totalIssueCount - issues.length),
  };
}

/**
 * Convert PCB Craftsmanship issues into grouped `AuditFinding` entries when opt-in craft mode is enabled.
 */
export function buildPcbCraftFindings(
  report: PcbCraftsmanshipReport,
  startSeq: number,
): AuditFinding[] {
  const m = report.metrics;
  const out: AuditFinding[] = [];
  let seq = startSeq;
  const nextId = () => `CG-${String(seq++).padStart(3, '0')}`;

  const toMarkers = (ruleIds: PcbCraftRuleId[]) =>
    report.issues
      .filter((i) => ruleIds.includes(i.ruleId))
      .slice(0, 12)
      .map((i) => ({
        xMil: i.xMil,
        yMil: i.yMil,
        layerId: i.layerId,
        primitiveId: i.primitiveId,
        label: `${i.ruleId}: ${i.net || 'PCB'}`,
      }));

  if (m.smdViaInPadCount > 0 || m.danglingStubCount > 0) {
    const markers = toMarkers(['DFM-01', 'RT-34']);
    const nets = Array.from(
      new Set(report.issues.filter((i) => i.ruleId === 'DFM-01' || i.ruleId === 'RT-34').map((i) => i.net).filter(Boolean)),
    );
    out.push({
      id: nextId(),
      code: 'PCB_CRAFT_DFM',
      severity: 'warning',
      category: 'pcb_layout',
      title: `PCB 工艺制造隐患（普通贴片盘中孔=${m.smdViaInPadCount} · 悬空死端=${m.danglingStubCount}）`,
      message: `检测到 ${m.smdViaInPadCount} 处非散热 SMD 焊盘内过孔（无树脂塞孔易漏锡虚焊）与 ${m.danglingStubCount} 处悬空死端线头（易引入天线效应与反射）。`,
      mathEvidence: `DFM-01=${m.smdViaInPadCount}, RT-34=${m.danglingStubCount}, ThermalPadVia=${m.thermalPadViaCount}`,
      components: [],
      nets: nets.slice(0, 10),
      schematicMarkers: [],
      pcbMarkers: markers,
      autoFixable: false,
      remediation: {
        summary: '将过孔移出普通贴片焊盘外侧（Via→Cap→Pin），并清理度为 1 的悬空死端残余线段。',
      },
    });
  }

  const geomTotal =
    m.non45SegmentCount +
    m.rightAngleCount +
    m.acuteAngleCount +
    m.longDiagonalCount +
    m.shortStubCount +
    m.traceThroughPassiveCount +
    m.tJunctionCount +
    m.returnViaExceedCount;

  if (geomTotal > 0) {
    const markers = toMarkers(['RT-11', 'RT-33', 'RT-11B', 'T-JUNCTION', 'L18', 'RT-26']);
    const nets = Array.from(new Set(report.issues.map((i) => i.net).filter(Boolean)));
    out.push({
      id: nextId(),
      code: 'PCB_CRAFT_GEOMETRY',
      severity: m.rightAngleCount + m.acuteAngleCount + m.traceThroughPassiveCount > 0 ? 'warning' : 'info',
      category: 'pcb_layout',
      title: `PCB 走线几何工艺评分 Grade ${m.grade} (${m.craftScore}/100 · Cost=${m.costScore})`,
      message: `几何巡检共发现：非45°斜段=${m.non45SegmentCount}、90°直角=${m.rightAngleCount}、锐角=${m.acuteAngleCount}、>3mm长斜线=${m.longDiagonalCount}、穿阻容中心=${m.traceThroughPassiveCount}、T型分叉=${m.tJunctionCount}、<0.5mm碎线=${m.shortStubCount}、回流地孔>1mm=${m.returnViaExceedCount}。`,
      mathEvidence: `CraftScore=${m.craftScore}/100 (Grade ${m.grade}), TotalLength=${m.totalTrackLengthMm}mm, Segments=${m.totalSegments}, Vias=${m.totalVias}`,
      components: [],
      nets: nets.slice(0, 10),
      schematicMarkers: [],
      pcbMarkers: markers,
      autoFixable: false,
      remediation: {
        summary: '整理走线为横平竖直+45°短转角，避开贴片器件两焊盘中心，消除 T 型分叉及碎线段，并在高速换层过孔 1mm 内补充回流地孔。',
      },
    });
  }

  return out;
}
