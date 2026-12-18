import fs from 'node:fs';
import path from 'node:path';
import { parseStreamFile, parseStreamText } from './eprj3-parser.ts';
import type { StreamDocument } from './eprj3-parser.ts';
import { readZipEntries } from './zip-reader.ts';
import type {
  Eprj3ProjectManifest,
  HardwareSemanticGraph,
  HsgBoardOutline,
  HsgComponent,
  HsgDiscrepancies,
  HsgNet,
  HsgPcbPad,
  HsgPcbPour,
  HsgPcbTrack,
  HsgPcbVia,
  HsgSchematicPin,
  NetTraceWidthStats,
  PadDistanceResult,
} from './types.ts';

export const MIL_TO_MM = 0.0254;
const SCHEMATIC_EPS = 0.01;

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function ptKey(x: number, y: number): string {
  return `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
}

/**
 * Transform a local `(px, py)` point in Y-up coordinates by optional horizontal
 * mirror followed by counter-clockwise rotation around `(0, 0)` and translation
 * to `(cx, cy)`.
 */
export function transformPointYUp(
  px: number,
  py: number,
  cx: number,
  cy: number,
  angleDeg: number,
  mirrorX = false,
): { x: number; y: number } {
  const mx = mirrorX ? -px : px;
  const my = py;
  const normAngle = ((Math.round(angleDeg * 10000) / 10000) % 360 + 360) % 360;

  let cos: number;
  let sin: number;
  if (normAngle === 0) {
    cos = 1;
    sin = 0;
  } else if (normAngle === 90) {
    cos = 0;
    sin = 1;
  } else if (normAngle === 180) {
    cos = -1;
    sin = 0;
  } else if (normAngle === 270) {
    cos = 0;
    sin = -1;
  } else {
    const rad = (normAngle * Math.PI) / 180;
    cos = Math.cos(rad);
    sin = Math.sin(rad);
  }

  return {
    x: round4(cx + mx * cos - my * sin),
    y: round4(cy + mx * sin + my * cos),
  };
}

function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

class UnionFind {
  private parent = new Map<string, string>();
  private coords = new Map<string, { x: number; y: number }>();

  ensure(key: string, x: number, y: number): void {
    if (!this.parent.has(key)) {
      this.parent.set(key, key);
      this.coords.set(key, { x, y });
    }
  }

  find(x: string): string {
    let cur = x;
    while (this.parent.get(cur) !== cur) {
      cur = this.parent.get(cur)!;
    }
    let node = x;
    while (node !== cur) {
      const next = this.parent.get(node)!;
      this.parent.set(node, cur);
      node = next;
    }
    return cur;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      this.parent.set(rb, ra);
    }
  }

  getCoord(key: string): { x: number; y: number } | undefined {
    return this.coords.get(key);
  }

  roots(): Map<string, string[]> {
    const groups = new Map<string, string[]>();
    for (const k of this.parent.keys()) {
      const r = this.find(k);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r)!.push(k);
    }
    return groups;
  }
}

function walkFiles(dir: string, ext: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, ext));
    } else if (entry.name.toLowerCase().endsWith(ext)) {
      results.push(full);
    }
  }
  results.sort((a, b) => a.localeCompare(b));
  return results;
}

/**
 * Resolve an `.eprj3` project manifest and locate schematic `.esch2` sheets and PCB `.epcb2` files.
 */
export function resolveEprj3Project(projectPathOrDir: string): Eprj3ProjectManifest {
  const absTarget = path.resolve(projectPathOrDir);
  let projectDir: string;
  let eprj3Path: string;

  if (fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory()) {
    projectDir = absTarget;
    const candidates = fs
      .readdirSync(projectDir)
      .filter((f) => f.toLowerCase().endsWith('.eprj3'))
      .sort((a, b) => a.localeCompare(b));
    if (candidates.length === 0) {
      throw new Error(`No .eprj3 manifest file found in ${projectDir}`);
    }
    eprj3Path = path.join(projectDir, candidates[0]);
  } else {
    eprj3Path = absTarget;
    projectDir = path.dirname(eprj3Path);
  }

  const rawManifest = JSON.parse(fs.readFileSync(eprj3Path, 'utf8')) as Record<string, unknown>;
  const projectName = String(rawManifest.name ?? path.basename(eprj3Path, '.eprj3'));
  const profile = (rawManifest.profile ?? {}) as Record<string, unknown>;
  const schematicsMap = (profile.schematics ?? {}) as Record<string, Record<string, unknown>>;
  const sheetsMap = (profile.sheets ?? {}) as Record<string, Record<string, unknown>>;
  const pcbsMap = (profile.pcbs ?? {}) as Record<string, Record<string, unknown>>;

  const schematicPages: Eprj3ProjectManifest['schematicPages'] = [];
  const sortedSheets = Object.values(sheetsMap).sort(
    (a, b) => Number(a.zIndex ?? 0) - Number(b.zIndex ?? 0),
  );

  for (const sheet of sortedSheets) {
    const schUuid = String(sheet.schematic_uuid ?? '');
    const sch = schematicsMap[schUuid];
    const schematicName = String(sch?.name ?? 'Schematic1');
    const title = String(sheet.title ?? 'P1');
    const candidates = [
      path.join(projectDir, 'sch', schematicName, `${title.toLowerCase()}.esch2`),
      path.join(projectDir, 'sch', schematicName, `${title}.esch2`),
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (found) {
      schematicPages.push({
        uuid: String(sheet.uuid ?? ''),
        title,
        schematicName,
        filePath: found,
      });
    }
  }

  if (schematicPages.length === 0) {
    for (const filePath of walkFiles(path.join(projectDir, 'sch'), '.esch2')) {
      schematicPages.push({
        uuid: '',
        title: path.basename(filePath, '.esch2'),
        schematicName: path.basename(path.dirname(filePath)),
        filePath,
      });
    }
  }

  const pcbs: Eprj3ProjectManifest['pcbs'] = [];
  for (const pcb of Object.values(pcbsMap)) {
    const title = String(pcb.title ?? 'PCB1_1');
    const candidates = [
      path.join(projectDir, 'pcb', `${title.toLowerCase()}.epcb2`),
      path.join(projectDir, 'pcb', `${title}.epcb2`),
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (found) {
      pcbs.push({ uuid: String(pcb.uuid ?? ''), title, filePath: found });
    }
  }

  if (pcbs.length === 0) {
    for (const filePath of walkFiles(path.join(projectDir, 'pcb'), '.epcb2')) {
      pcbs.push({
        uuid: '',
        title: path.basename(filePath, '.epcb2'),
        filePath,
      });
    }
  }

  return {
    projectName,
    projectDir,
    eprj3Path,
    rawManifest,
    schematicPages,
    pcbs,
  };
}

interface SymbolPinDef {
  id: string;
  partId: string;
  x: number;
  y: number;
  rotation: number;
  pinName: string;
  pinNumber: string;
  pinType: string;
  defaultNoConnect: boolean;
}

interface SymbolDef {
  uuid: string;
  title: string;
  docType: number;
  attrs: Record<string, string>;
  pins: SymbolPinDef[];
}

interface WireLineSegment {
  lineGroup: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  wireNet: string;
}

interface ExtractedSchematicComp {
  uniqueId: string;
  designator: string;
  componentId: string;
  pageUuid: string;
  pageTitle: string;
  x: number;
  y: number;
  rotation: number;
  isMirror: boolean;
  attributes: Record<string, string>;
  pins: Array<{
    symbolPinId: string;
    pinNumber: string;
    pinName: string;
    pinType: string;
    x: number;
    y: number;
    rotation: number;
    noConnect: boolean;
    pointKey: string;
  }>;
}

interface SheetTopology {
  components: ExtractedSchematicComp[];
  pinNetByKey: Map<string, { net: string; isSynthetic: boolean }>;
  netNameConflicts: HsgDiscrepancies['netNameConflicts'];
}

function parseSymbolDoc(doc: StreamDocument): SymbolDef {
  const meta = doc.records.find((r) => r.header.type === 'META');
  const title = String(meta?.payload?.title ?? '');
  const docType = Number(meta?.payload?.docType ?? 2);
  const pinRecords = doc.records.filter((r) => r.header.type === 'PIN' && r.header.id);
  const pinAttrs = new Map<string, Record<string, string>>();
  const symAttrs: Record<string, string> = {};

  const pinIdSet = new Set(pinRecords.map((p) => p.header.id!));
  for (const r of doc.records) {
    if (r.header.type !== 'ATTR' || !r.payload) continue;
    const parentId = typeof r.payload.parentId === 'string' ? r.payload.parentId : '';
    const key = typeof r.payload.key === 'string' ? r.payload.key : '';
    const val = r.payload.value;
    if (!key || val === null || val === undefined) continue;

    if (parentId && pinIdSet.has(parentId)) {
      if (!pinAttrs.has(parentId)) pinAttrs.set(parentId, {});
      pinAttrs.get(parentId)![key] = String(val);
    } else {
      symAttrs[key] = String(val);
    }
  }

  const pins: SymbolPinDef[] = pinRecords.map((p) => {
    const id = p.header.id!;
    const a = pinAttrs.get(id) ?? {};
    return {
      id,
      partId: String(p.payload?.partId ?? ''),
      x: Number(p.payload?.x ?? 0),
      y: Number(p.payload?.y ?? 0),
      rotation: Number(p.payload?.rotation ?? 0),
      pinName: a['Pin Name'] ?? '',
      pinNumber: a['Pin Number'] ?? '',
      pinType: a['Pin Type'] ?? 'Undefined',
      defaultNoConnect: a.NO_CONNECT === 'yes',
    };
  });

  return {
    uuid: doc.uuid ?? '',
    title,
    docType,
    attrs: symAttrs,
    pins,
  };
}

function pickCanonicalNetName(names: string[]): string {
  const priority = ['GND', 'VCC', 'VBUS', 'VBAT'];
  for (const p of priority) {
    if (names.includes(p)) return p;
  }
  return [...names].sort((a, b) => a.localeCompare(b))[0];
}

function extractSchematicPageTopologyFromDocs(
  documents: StreamDocument[],
  schPage: StreamDocument,
  fallbackTitle: string,
  pageTitleOverride?: string,
  pageUuidOverride?: string,
): SheetTopology {
  const symbolsByUuid = new Map<string, SymbolDef>();
  const deviceAttrsByUuid = new Map<string, Record<string, string>>();

  for (const doc of documents) {
    if (doc.docType === 'SYMBOL' && doc.uuid) {
      symbolsByUuid.set(doc.uuid, parseSymbolDoc(doc));
    } else if (doc.docType === 'DEVICE' && doc.uuid) {
      const meta = doc.records.find((r) => r.header.type === 'META');
      const attrs = (meta?.payload?.attributes ?? {}) as Record<string, unknown>;
      const strAttrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== null && v !== undefined) strAttrs[k] = String(v);
      }
      deviceAttrsByUuid.set(doc.uuid, strAttrs);
    }
  }

  const metaRec = schPage.records.find((r) => r.header.type === 'META');
  const pageTitle = pageTitleOverride || String(metaRec?.payload?.title ?? fallbackTitle);
  const pageUuid = pageUuidOverride || (schPage.uuid ?? '');

  const attrsByParentId = new Map<string, Record<string, string>>();
  const rawComps: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const rawLines: Array<{ lineGroup: string; startX: number; startY: number; endX: number; endY: number }> = [];
  const floatingNetLabels: Array<{ x: number; y: number; net: string }> = [];

  for (const r of schPage.records) {
    if (r.header.type === 'COMPONENT' && r.header.id) {
      rawComps.push({ id: r.header.id, payload: r.payload ?? {} });
    } else if (r.header.type === 'LINE' && r.payload && typeof r.payload.lineGroup === 'string') {
      rawLines.push({
        lineGroup: r.payload.lineGroup,
        startX: Number(r.payload.startX ?? 0),
        startY: Number(r.payload.startY ?? 0),
        endX: Number(r.payload.endX ?? 0),
        endY: Number(r.payload.endY ?? 0),
      });
    } else if (r.header.type === 'ATTR' && r.payload) {
      const parentId = typeof r.payload.parentId === 'string' ? r.payload.parentId : '';
      const key = typeof r.payload.key === 'string' ? r.payload.key : '';
      const val = r.payload.value;
      if (key && val !== null && val !== undefined) {
        if ((parentId === '' || parentId === '$$root') && (key === '_NETLABEL_' || key === 'NET')) {
          if (typeof r.payload.x === 'number' && typeof r.payload.y === 'number') {
            floatingNetLabels.push({
              x: r.payload.x,
              y: r.payload.y,
              net: String(val).trim(),
            });
          }
        } else if (parentId) {
          if (!attrsByParentId.has(parentId)) attrsByParentId.set(parentId, {});
          attrsByParentId.get(parentId)![key] = String(val);
        }
      }
    } else if (r.header.type === 'NETLABEL' && r.payload) {
      const net = typeof r.payload.net === 'string' ? r.payload.net.trim() : '';
      if (net && typeof r.payload.x === 'number' && typeof r.payload.y === 'number') {
        floatingNetLabels.push({ x: r.payload.x, y: r.payload.y, net });
      }
    }
  }

  const wireSegments: WireLineSegment[] = rawLines.map((l) => ({
    ...l,
    wireNet: (attrsByParentId.get(l.lineGroup)?.NET ?? '').trim(),
  }));

  const uf = new UnionFind();
  const explicitNetAnchors = new Map<string, Set<string>>();
  const wirePoints = new Set<string>();
  const activePoints: Array<{ key: string; x: number; y: number }> = [];

  const addExplicitNet = (key: string, netName: string) => {
    const clean = netName.trim();
    if (!clean) return;
    if (!explicitNetAnchors.has(key)) explicitNetAnchors.set(key, new Set());
    explicitNetAnchors.get(key)!.add(clean);
  };

  const registerActivePoint = (x: number, y: number): string => {
    const key = ptKey(x, y);
    uf.ensure(key, x, y);
    activePoints.push({ key, x, y });
    return key;
  };

  for (const seg of wireSegments) {
    const k1 = registerActivePoint(seg.startX, seg.startY);
    const k2 = registerActivePoint(seg.endX, seg.endY);
    wirePoints.add(k1);
    wirePoints.add(k2);
    uf.union(k1, k2);
    if (seg.wireNet) {
      addExplicitNet(k1, seg.wireNet);
    }
  }

  for (const nl of floatingNetLabels) {
    const k = registerActivePoint(nl.x, nl.y);
    addExplicitNet(k, nl.net);
  }

  const extractedComps: ExtractedSchematicComp[] = [];
  const pinsAtKey = new Map<string, Array<{ uniqueId: string; designator: string; pinNumber: string }>>();

  for (const rawComp of rawComps) {
    const localAttrs = attrsByParentId.get(rawComp.id) ?? {};
    const symbolUuid = localAttrs.Symbol ?? '';
    const deviceUuid = localAttrs.Device ?? '';
    const symDef = symbolUuid ? symbolsByUuid.get(symbolUuid) : undefined;
    const devAttrs = deviceUuid ? deviceAttrsByUuid.get(deviceUuid) ?? {} : {};
    const merged: Record<string, string> = {
      ...(symDef?.attrs ?? {}),
      ...devAttrs,
      ...localAttrs,
    };

    const inferredDocType = symDef
      ? symDef.docType
      : merged.Symbol === 'Drawing-Symbol_A4' || localAttrs['Title Block'] !== undefined || (!rawComp.payload.partId && !merged['Unique ID'])
        ? 20
        : 2;

    if (inferredDocType === 20 || inferredDocType === 21) {
      continue;
    }

    const cx = Number(rawComp.payload.x ?? 0);
    const cy = Number(rawComp.payload.y ?? 0);
    const rotation = Number(rawComp.payload.rotation ?? 0);
    const isMirror = Boolean(rawComp.payload.isMirror);
    const partId = String(rawComp.payload.partId ?? '');

    let symPins = symDef?.pins ?? [];
    if (partId && partId !== '-1') {
      const matched = symPins.filter((p) => p.partId === partId);
      if (matched.length > 0) symPins = matched;
    }

    if (inferredDocType === 18 || inferredDocType === 19) {
      const flagNet = (
        merged['Global Net Name'] ||
        merged.Name ||
        merged.Value ||
        symDef?.title ||
        ''
      ).trim();
      for (const pin of symPins) {
        const w = transformPointYUp(pin.x, pin.y, cx, cy, rotation, isMirror);
        const k = registerActivePoint(w.x, w.y);
        if (flagNet) addExplicitNet(k, flagNet);
      }
      continue;
    }

    if (inferredDocType === 22) {
      let firstKey: string | null = null;
      for (const pin of symPins) {
        const w = transformPointYUp(pin.x, pin.y, cx, cy, rotation, isMirror);
        const k = registerActivePoint(w.x, w.y);
        if (firstKey === null) firstKey = k;
        else uf.union(firstKey, k);
      }
      continue;
    }

    const uniqueId = (merged['Unique ID'] ?? '').trim();
    const designator = (merged.Designator ?? '').trim();
    if (!uniqueId && !designator) continue;

    const compPins: ExtractedSchematicComp['pins'] = [];
    for (const pin of symPins) {
      const w = transformPointYUp(pin.x, pin.y, cx, cy, rotation, isMirror);
      const pinAttrsDash = attrsByParentId.get(`${rawComp.id}-${pin.id}`);
      const pinAttrsRev = attrsByParentId.get(`${pin.id}-${rawComp.id}`);
      const ncVal = pinAttrsDash?.NO_CONNECT ?? pinAttrsRev?.NO_CONNECT;
      const noConnect = ncVal !== undefined ? ncVal === 'yes' : pin.defaultNoConnect;

      const key = noConnect ? ptKey(w.x, w.y) : registerActivePoint(w.x, w.y);
      if (!noConnect) {
        if (!pinsAtKey.has(key)) pinsAtKey.set(key, []);
        pinsAtKey.get(key)!.push({
          uniqueId: uniqueId || rawComp.id,
          designator: designator || rawComp.id,
          pinNumber: pin.pinNumber,
        });
      }

      compPins.push({
        symbolPinId: pin.id,
        pinNumber: pin.pinNumber,
        pinName: pin.pinName,
        pinType: pin.pinType,
        x: w.x,
        y: w.y,
        rotation: (pin.rotation + rotation) % 360,
        noConnect,
        pointKey: key,
      });
    }

    extractedComps.push({
      uniqueId: uniqueId || rawComp.id,
      designator: designator || uniqueId || rawComp.id,
      componentId: rawComp.id,
      pageUuid,
      pageTitle,
      x: cx,
      y: cy,
      rotation,
      isMirror,
      attributes: merged,
      pins: compPins,
    });
  }

  // T-junction connectivity: any active point lying on a wire LINE segment joins that wire's group.
  const deduplicatedPoints = new Map<string, { x: number; y: number }>();
  for (const pt of activePoints) {
    if (!deduplicatedPoints.has(pt.key)) {
      deduplicatedPoints.set(pt.key, { x: pt.x, y: pt.y });
    }
  }

  for (const [key, pt] of deduplicatedPoints.entries()) {
    for (const seg of wireSegments) {
      const minX = Math.min(seg.startX, seg.endX) - SCHEMATIC_EPS;
      const maxX = Math.max(seg.startX, seg.endX) + SCHEMATIC_EPS;
      const minY = Math.min(seg.startY, seg.endY) - SCHEMATIC_EPS;
      const maxY = Math.max(seg.startY, seg.endY) + SCHEMATIC_EPS;
      if (pt.x < minX || pt.x > maxX || pt.y < minY || pt.y > maxY) continue;

      const dist = pointToSegmentDistance(pt.x, pt.y, seg.startX, seg.startY, seg.endX, seg.endY);
      if (dist <= SCHEMATIC_EPS) {
        uf.union(key, ptKey(seg.startX, seg.startY));
      }
    }
  }

  // Resolve each union-find cluster to either an explicit net name or a deterministic synthetic net.
  const pinNetByKey = new Map<string, { net: string; isSynthetic: boolean }>();
  const netNameConflicts: HsgDiscrepancies['netNameConflicts'] = [];
  const roots = uf.roots();

  for (const [root, members] of roots.entries()) {
    const explicitNames = new Set<string>();
    const groupPins: Array<{ uniqueId: string; designator: string; pinNumber: string }> = [];
    let touchesWire = false;

    for (const m of members) {
      const names = explicitNetAnchors.get(m);
      if (names) {
        for (const n of names) explicitNames.add(n);
      }
      if (wirePoints.has(m)) touchesWire = true;
      const gp = pinsAtKey.get(m);
      if (gp) groupPins.push(...gp);
    }

    let resolvedNet = '';
    let isSynthetic = false;

    if (explicitNames.size === 1) {
      resolvedNet = Array.from(explicitNames)[0];
    } else if (explicitNames.size > 1) {
      const sortedNames = Array.from(explicitNames).sort((a, b) => a.localeCompare(b));
      resolvedNet = pickCanonicalNetName(sortedNames);
      const coord = uf.getCoord(root) ?? { x: 0, y: 0 };
      netNameConflicts.push({ nets: sortedNames, point: coord });
    } else if (groupPins.length >= 2 || (groupPins.length >= 1 && touchesWire)) {
      const sortedPins = [...groupPins].sort((a, b) => {
        const d = a.designator.localeCompare(b.designator);
        return d !== 0 ? d : a.pinNumber.localeCompare(b.pinNumber);
      });
      resolvedNet = `$NET_${sortedPins[0].designator}_${sortedPins[0].pinNumber}`;
      isSynthetic = true;
    }

    if (resolvedNet) {
      for (const m of members) {
        pinNetByKey.set(m, { net: resolvedNet, isSynthetic });
      }
    }
  }

  return {
    components: extractedComps,
    pinNetByKey,
    netNameConflicts,
  };
}

function extractSchematicPageTopology(
  filePath: string,
  pageTitleOverride?: string,
  pageUuidOverride?: string,
): SheetTopology {
  const parsed = parseStreamFile(filePath, { replayTombstones: true });
  const schPage = parsed.documents.find((d) => d.docType === 'SCH_PAGE');
  if (!schPage) {
    throw new Error(`No SCH_PAGE DOCHEAD section found in ${filePath}`);
  }
  return extractSchematicPageTopologyFromDocs(
    parsed.documents,
    schPage,
    path.basename(filePath, '.esch2'),
    pageTitleOverride,
    pageUuidOverride,
  );
}

interface FootprintPadDef {
  id: string;
  num: string;
  layerId: number;
  centerX: number;
  centerY: number;
  rotation: number;
  padShape: string;
  width: number;
  height: number;
  plated: boolean;
}

interface FootprintDef {
  uuid: string;
  title: string;
  pads: FootprintPadDef[];
}

interface ExtractedPcbComp {
  pcbComponentId: string;
  uniqueId: string;
  designator: string;
  layerId: number;
  xMil: number;
  yMil: number;
  xMm: number;
  yMm: number;
  angle: number;
  footprintUuid: string | null;
  footprintTitle: string | null;
  pads: HsgPcbPad[];
}

interface PcbTopology {
  components: ExtractedPcbComp[];
  tracks: HsgPcbTrack[];
  vias: HsgPcbVia[];
  pours: HsgPcbPour[];
  boardOutlines: HsgBoardOutline[];
  declaredNets: string[];
}

function parsePolyBounds(pathArr: unknown[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} | null {
  if (!Array.isArray(pathArr) || pathArr.length < 4) return null;
  const xs: number[] = [];
  const ys: number[] = [];

  let i = 0;
  let pendingCoord: number | null = null;
  let skipNextNumber = false;

  while (i < pathArr.length) {
    const token = pathArr[i];
    if (typeof token === 'string') {
      pendingCoord = null;
      skipNextNumber = token.toUpperCase() === 'ARC';
      i++;
      continue;
    }
    if (typeof token === 'number' && Number.isFinite(token)) {
      if (skipNextNumber) {
        skipNextNumber = false;
        i++;
        continue;
      }
      if (pendingCoord === null) {
        pendingCoord = token;
      } else {
        xs.push(pendingCoord);
        ys.push(token);
        pendingCoord = null;
      }
    }
    i++;
  }

  if (xs.length === 0 || ys.length === 0) return null;
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

function isCopperLayerId(layerId: number): boolean {
  return layerId === 1 || layerId === 2 || (layerId >= 15 && layerId <= 46);
}

function extractPcbTopologyFromDocs(
  documents: StreamDocument[],
  pcbDoc: StreamDocument,
): PcbTopology {
  const footprintsByUuid = new Map<string, FootprintDef>();
  const deviceFootprints = new Map<string, string>();
  for (const doc of documents) {
    if (doc.docType !== 'DEVICE' || !doc.uuid) continue;
    const meta = doc.records.find((r) => r.header.type === 'META');
    const attrs = meta?.payload?.attributes as Record<string, unknown> | undefined;
    if (typeof attrs?.Footprint === 'string') deviceFootprints.set(doc.uuid, attrs.Footprint);
  }

  for (const doc of documents) {
    if (doc.docType !== 'FOOTPRINT' || !doc.uuid) continue;
    const meta = doc.records.find((r) => r.header.type === 'META');
    const title = String(meta?.payload?.title ?? '');
    const pads: FootprintPadDef[] = [];

    for (const r of doc.records) {
      if (r.header.type !== 'PAD' || !r.header.id || !r.payload) continue;
      const defaultPad = (r.payload.defaultPad ?? {}) as Record<string, unknown>;
      pads.push({
        id: r.header.id,
        num: String(r.payload.num ?? ''),
        layerId: Number(r.payload.layerId ?? 1),
        centerX: Number(r.payload.centerX ?? 0),
        centerY: Number(r.payload.centerY ?? 0),
        rotation: Number(r.payload.rotation ?? 0),
        padShape: String(defaultPad.padType ?? 'ROUND'),
        width: Number(defaultPad.width ?? 0),
        height: Number(defaultPad.height ?? 0),
        plated: Boolean(r.payload.plated ?? true),
      });
    }

    footprintsByUuid.set(doc.uuid, { uuid: doc.uuid, title, pads });
  }

  const attrsByParentId = new Map<string, Record<string, string>>();
  const padNetByCompPadId = new Map<string, string>();
  const padNetByCompPadNum = new Map<string, string>();
  const rawComps: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const tracks: HsgPcbTrack[] = [];
  const vias: HsgPcbVia[] = [];
  const pours: HsgPcbPour[] = [];
  const boardOutlines: HsgBoardOutline[] = [];
  const declaredNets: string[] = [];

  for (const r of pcbDoc.records) {
    const p = r.payload;
    switch (r.header.type) {
      case 'NET': {
        if (typeof r.header.id === 'string' && r.header.id.startsWith('[')) {
          try {
            const arr = JSON.parse(r.header.id) as unknown[];
            const name = String(arr[1] ?? '').trim();
            if (name) declaredNets.push(name);
          } catch {
            // ignore malformed NET id
          }
        }
        break;
      }
      case 'PAD_NET': {
        if (typeof r.header.id === 'string' && r.header.id.startsWith('[') && p) {
          try {
            const arr = JSON.parse(r.header.id) as unknown[];
            const compId = String(arr[1] ?? '');
            const padNum = String(arr[2] ?? '');
            const padId = String(arr[3] ?? '');
            const netName = String(p.padNet ?? '').trim();
            if (compId && padId) {
              padNetByCompPadId.set(`${compId}:${padId}`, netName);
            }
            if (compId && padNum) {
              padNetByCompPadNum.set(`${compId}:${padNum}`, netName);
            }
          } catch {
            // ignore malformed PAD_NET id
          }
        }
        break;
      }
      case 'ATTR': {
        if (p) {
          const parentId = typeof p.parentId === 'string' ? p.parentId : '';
          const key = typeof p.key === 'string' ? p.key : '';
          if (parentId && key && p.value !== null && p.value !== undefined) {
            if (!attrsByParentId.has(parentId)) attrsByParentId.set(parentId, {});
            attrsByParentId.get(parentId)![key] = String(p.value);
          }
        }
        break;
      }
      case 'COMPONENT': {
        if (r.header.id && p) {
          rawComps.push({ id: r.header.id, payload: p });
        }
        break;
      }
      case 'LINE': {
        if (r.header.id && p) {
          const layerId = Number(p.layerId ?? 0);
          if (!isCopperLayerId(layerId)) break;
          const startXMil = Number(p.startX ?? 0);
          const startYMil = Number(p.startY ?? 0);
          const endXMil = Number(p.endX ?? 0);
          const endYMil = Number(p.endY ?? 0);
          const widthMil = Number(p.width ?? 0);
          const lengthMil = round4(Math.hypot(endXMil - startXMil, endYMil - startYMil));
          tracks.push({
            id: r.header.id,
            net: String(p.netName ?? '').trim(),
            layerId,
            startXMil,
            startYMil,
            endXMil,
            endYMil,
            widthMil,
            widthMm: round4(widthMil * MIL_TO_MM),
            lengthMil,
            lengthMm: round4(lengthMil * MIL_TO_MM),
          });
        }
        break;
      }
      case 'VIA': {
        if (r.header.id && p) {
          const xMil = Number(p.centerX ?? p.x ?? 0);
          const yMil = Number(p.centerY ?? p.y ?? 0);
          const holeDiameterMil = Number(p.holeDiameter ?? 0);
          const viaDiameterMil = Number(p.viaDiameter ?? 0);
          vias.push({
            id: r.header.id,
            net: String(p.netName ?? '').trim(),
            xMil,
            yMil,
            xMm: round4(xMil * MIL_TO_MM),
            yMm: round4(yMil * MIL_TO_MM),
            holeDiameterMil,
            holeDiameterMm: round4(holeDiameterMil * MIL_TO_MM),
            viaDiameterMil,
            viaDiameterMm: round4(viaDiameterMil * MIL_TO_MM),
          });
        }
        break;
      }
      case 'POUR': {
        if (r.header.id && p) {
          pours.push({
            id: r.header.id,
            name: String(p.name ?? ''),
            net: String(p.netName ?? '').trim(),
            layerId: Number(p.layerId ?? 0),
          });
        }
        break;
      }
      case 'POLY': {
        if (r.header.id && p && Number(p.layerId ?? p.layer) === 11 && Array.isArray(p.path)) {
          const bounds = parsePolyBounds(p.path);
          if (bounds) {
            const widthMil = round4(bounds.maxX - bounds.minX);
            const heightMil = round4(bounds.maxY - bounds.minY);
            boardOutlines.push({
              id: r.header.id,
              minXMil: round4(bounds.minX),
              minYMil: round4(bounds.minY),
              maxXMil: round4(bounds.maxX),
              maxYMil: round4(bounds.maxY),
              widthMil,
              heightMil,
              widthMm: round4(widthMil * MIL_TO_MM),
              heightMm: round4(heightMil * MIL_TO_MM),
            });
          }
        }
        break;
      }
    }
  }

  const components: ExtractedPcbComp[] = rawComps.map(({ id, payload }) => {
    const childAttrs = attrsByParentId.get(id) ?? {};
    const compAttrs = (payload.attrs ?? {}) as Record<string, unknown>;
    const uniqueId = String(compAttrs['Unique ID'] ?? childAttrs['Unique ID'] ?? '').trim() || id;
    const designator = String(childAttrs.Designator ?? compAttrs.Designator ?? uniqueId).trim();
    const layerId = Number(payload.layerId ?? 1);
    const xMil = Number(payload.x ?? 0);
    const yMil = Number(payload.y ?? 0);
    const angle = Number(payload.angle ?? 0);
    const footprintUuid = childAttrs.Footprint ??
      (typeof compAttrs.Footprint === 'string' ? compAttrs.Footprint : undefined) ??
      deviceFootprints.get(childAttrs.Device ?? String(compAttrs.Device ?? '')) ?? null;
    const fpDef = footprintUuid ? footprintsByUuid.get(footprintUuid) : undefined;
    const mirrorBottom = layerId === 2;

    const pads: HsgPcbPad[] = (fpDef?.pads ?? []).map((pad) => {
      const world = transformPointYUp(pad.centerX, pad.centerY, xMil, yMil, angle, mirrorBottom);
      const effectiveLayerId =
        pad.layerId === 12
          ? 12
          : mirrorBottom
            ? pad.layerId === 1
              ? 2
              : pad.layerId === 2
                ? 1
                : pad.layerId
            : pad.layerId;

      const net =
        padNetByCompPadId.get(`${id}:${pad.id}`) ??
        padNetByCompPadNum.get(`${id}:${pad.num}`) ??
        '';

      const totalAngle = angle + (mirrorBottom ? -pad.rotation : pad.rotation);
      const normPadAngle = ((Math.round(totalAngle * 10000) / 10000) % 360 + 360) % 360;
      let rotWidthMil = pad.width;
      let rotHeightMil = pad.height;
      if (normPadAngle === 90 || normPadAngle === 270) {
        rotWidthMil = pad.height;
        rotHeightMil = pad.width;
      } else if (normPadAngle !== 0 && normPadAngle !== 180) {
        const rad = (normPadAngle * Math.PI) / 180;
        const absCos = Math.abs(Math.cos(rad));
        const absSin = Math.abs(Math.sin(rad));
        rotWidthMil = round4(pad.width * absCos + pad.height * absSin);
        rotHeightMil = round4(pad.width * absSin + pad.height * absCos);
      }

      return {
        padId: pad.id,
        padNumber: pad.num,
        padShape: pad.padShape,
        layerId: effectiveLayerId,
        plated: pad.plated,
        relXMil: pad.centerX,
        relYMil: pad.centerY,
        xMil: world.x,
        yMil: world.y,
        xMm: round4(world.x * MIL_TO_MM),
        yMm: round4(world.y * MIL_TO_MM),
        widthMil: rotWidthMil,
        heightMil: rotHeightMil,
        net,
      };
    });

    return {
      pcbComponentId: id,
      uniqueId,
      designator,
      layerId,
      xMil,
      yMil,
      xMm: round4(xMil * MIL_TO_MM),
      yMm: round4(yMil * MIL_TO_MM),
      angle,
      footprintUuid,
      footprintTitle: fpDef?.title ?? null,
      pads,
    };
  });

  return {
    components,
    tracks,
    vias,
    pours,
    boardOutlines,
    declaredNets,
  };
}

function extractPcbTopology(filePath: string): PcbTopology {
  const parsed = parseStreamFile(filePath, { replayTombstones: true });
  const pcbDoc = parsed.documents.find((d) => d.docType === 'PCB');
  if (!pcbDoc) {
    throw new Error(`No PCB DOCHEAD section found in ${filePath}`);
  }
  return extractPcbTopologyFromDocs(parsed.documents, pcbDoc);
}

function getOrCreateNet(
  nets: Record<string, HsgNet>,
  name: string,
  isSynthetic = false,
): HsgNet {
  if (!nets[name]) {
    nets[name] = {
      name,
      isSynthetic,
      schematicPins: [],
      pcbPads: [],
      tracks: [],
      vias: [],
      pours: [],
    };
  } else if (!isSynthetic && nets[name].isSynthetic) {
    nets[name].isSynthetic = false;
  }
  return nets[name];
}

function buildHsgFromTopologies(options: {
  sheetTopos: SheetTopology[];
  pcbTopo: PcbTopology | null;
  startedAt: number;
  projectName: string;
  projectDir: string;
  eprj3Path: string;
}): HardwareSemanticGraph {
  const { sheetTopos, pcbTopo, startedAt } = options;
  const netNameConflicts: HsgDiscrepancies['netNameConflicts'] = [];
  const floatingPins: HsgDiscrepancies['floatingPins'] = [];
  const compByUid = new Map<string, HsgComponent>();

  let totalSchematicPins = 0;
  let totalNoConnectPins = 0;

  for (const topo of sheetTopos) {
    netNameConflicts.push(...topo.netNameConflicts);

    for (const sc of topo.components) {
      const pins: HsgSchematicPin[] = sc.pins.map((p) => {
        totalSchematicPins++;
        if (p.noConnect) {
          totalNoConnectPins++;
          return {
            symbolPinId: p.symbolPinId,
            pinNumber: p.pinNumber,
            pinName: p.pinName,
            pinType: p.pinType,
            x: p.x,
            y: p.y,
            rotation: p.rotation,
            noConnect: true,
            net: '',
            floating: false,
          };
        }

        const resolved = topo.pinNetByKey.get(p.pointKey);
        const net = resolved?.net ?? '';
        const floating = net.length === 0;
        if (floating) {
          floatingPins.push({
            uniqueId: sc.uniqueId,
            designator: sc.designator,
            pinNumber: p.pinNumber,
            pinName: p.pinName,
            x: p.x,
            y: p.y,
          });
        }

        return {
          symbolPinId: p.symbolPinId,
          pinNumber: p.pinNumber,
          pinName: p.pinName,
          pinType: p.pinType,
          x: p.x,
          y: p.y,
          rotation: p.rotation,
          noConnect: false,
          net,
          floating,
        };
      });

      const existing = compByUid.get(sc.uniqueId);
      if (existing && existing.schematic) {
        existing.schematic.componentIds.push(sc.componentId);
        existing.schematic.pins.push(...pins);
        existing.attributes = { ...existing.attributes, ...sc.attributes };
      } else {
        compByUid.set(sc.uniqueId, {
          uniqueId: sc.uniqueId,
          designator: sc.designator,
          lcscPart: sc.attributes['Supplier Part'] ?? null,
          mpn: sc.attributes['Manufacturer Part'] ?? null,
          value: sc.attributes.Value ?? null,
          packageName: sc.attributes['Supplier Footprint'] ?? null,
          partClass: sc.attributes['JLCPCB Part Class'] ?? null,
          datasheetUrl: sc.attributes.Datasheet ?? null,
          attributes: sc.attributes,
          schematic: {
            pageUuid: sc.pageUuid,
            pageTitle: sc.pageTitle,
            componentIds: [sc.componentId],
            x: sc.x,
            y: sc.y,
            rotation: sc.rotation,
            isMirror: sc.isMirror,
            pins,
          },
          pcb: null,
        });
      }
    }
  }

  const missingInPcb: string[] = [];
  const extraInPcb: string[] = [];
  const padNetMismatches: HsgDiscrepancies['padNetMismatches'] = [];

  if (pcbTopo) {
    const compByDesignatorLookup = new Map<string, HsgComponent>();
    for (const c of compByUid.values()) {
      if (!compByDesignatorLookup.has(c.designator)) {
        compByDesignatorLookup.set(c.designator, c);
      }
    }

    for (const pc of pcbTopo.components) {
      let target = compByUid.get(pc.uniqueId);
      if (!target) {
        target = compByDesignatorLookup.get(pc.designator);
      }
      if (!target) {
        extraInPcb.push(pc.designator);
        target = {
          uniqueId: pc.uniqueId,
          designator: pc.designator,
          lcscPart: null,
          mpn: null,
          value: null,
          packageName: null,
          partClass: null,
          datasheetUrl: null,
          attributes: {},
          schematic: null,
          pcb: null,
        };
        compByUid.set(pc.uniqueId, target);
      }
      target.pcb = {
        pcbComponentId: pc.pcbComponentId,
        layerId: pc.layerId,
        xMil: pc.xMil,
        yMil: pc.yMil,
        xMm: pc.xMm,
        yMm: pc.yMm,
        angle: pc.angle,
        footprintUuid: pc.footprintUuid,
        footprintTitle: pc.footprintTitle,
        pads: pc.pads,
      };
    }

    for (const c of compByUid.values()) {
      if (c.schematic && !c.pcb) {
        const conv = c.attributes['Convert to PCB'];
        if (conv !== 'no') {
          missingInPcb.push(c.designator);
        }
      }
      if (c.schematic && c.pcb) {
        const schPinNet = new Map<string, string>();
        for (const sp of c.schematic.pins) {
          schPinNet.set(sp.pinNumber, sp.net);
        }
        for (const pad of c.pcb.pads) {
          if (!schPinNet.has(pad.padNumber)) continue;
          const expectedNet = schPinNet.get(pad.padNumber)!;
          if (expectedNet !== pad.net) {
            padNetMismatches.push({
              uniqueId: c.uniqueId,
              designator: c.designator,
              pinNumber: pad.padNumber,
              schematicNet: expectedNet,
              pcbNet: pad.net,
            });
          }
        }
      }
    }
  }

  const components = Array.from(compByUid.values()).sort((a, b) =>
    a.designator.localeCompare(b.designator, undefined, { numeric: true }),
  );
  const componentsByDesignator: Record<string, HsgComponent> = {};
  const componentsByUniqueId: Record<string, HsgComponent> = {};
  const nets: Record<string, HsgNet> = {};

  for (const c of components) {
    componentsByDesignator[c.designator] = c;
    componentsByUniqueId[c.uniqueId] = c;

    if (c.schematic) {
      for (const sp of c.schematic.pins) {
        if (!sp.net) continue;
        const netObj = getOrCreateNet(nets, sp.net, sp.net.startsWith('$NET_'));
        netObj.schematicPins.push({
          uniqueId: c.uniqueId,
          designator: c.designator,
          pinNumber: sp.pinNumber,
          pinName: sp.pinName,
          pinType: sp.pinType,
          x: sp.x,
          y: sp.y,
        });
      }
    }
    if (c.pcb) {
      for (const pad of c.pcb.pads) {
        if (!pad.net) continue;
        const netObj = getOrCreateNet(nets, pad.net, false);
        netObj.pcbPads.push({
          uniqueId: c.uniqueId,
          designator: c.designator,
          padNumber: pad.padNumber,
          xMil: pad.xMil,
          yMil: pad.yMil,
          xMm: pad.xMm,
          yMm: pad.yMm,
          layerId: pad.layerId,
        });
      }
    }
  }

  if (pcbTopo) {
    for (const tr of pcbTopo.tracks) {
      if (!tr.net) continue;
      getOrCreateNet(nets, tr.net, false).tracks.push(tr);
    }
    for (const via of pcbTopo.vias) {
      if (!via.net) continue;
      getOrCreateNet(nets, via.net, false).vias.push(via);
    }
    for (const pour of pcbTopo.pours) {
      if (!pour.net) continue;
      getOrCreateNet(nets, pour.net, false).pours.push(pour);
    }
  }

  const netList = Object.values(nets).sort((a, b) => a.name.localeCompare(b.name));
  const buildDurationMs = round4(performance.now() - startedAt);

  return {
    projectName: options.projectName,
    projectDir: options.projectDir,
    eprj3Path: options.eprj3Path,
    buildDurationMs,
    components,
    componentsByDesignator,
    componentsByUniqueId,
    nets,
    netList,
    boardOutlines: pcbTopo?.boardOutlines ?? [],
    summary: {
      componentCount: components.length,
      netCount: netList.length,
      schematicPinCount: totalSchematicPins,
      noConnectPinCount: totalNoConnectPins,
      floatingPinCount: floatingPins.length,
      pcbTrackCount: pcbTopo?.tracks.length ?? 0,
      pcbViaCount: pcbTopo?.vias.length ?? 0,
      pcbPourCount: pcbTopo?.pours.length ?? 0,
    },
    discrepancies: {
      missingInPcb,
      extraInPcb,
      padNetMismatches,
      netNameConflicts,
      floatingPins,
    },
  };
}

/**
 * Build a cross-domain Hardware Semantic Graph from explicit `.esch2` and optional `.epcb2` file paths.
 */
export function buildHsgFromFiles(options: {
  schFiles: string[];
  pcbFile?: string;
  projectName?: string;
  projectDir?: string;
  eprj3Path?: string;
}): HardwareSemanticGraph {
  const startedAt = performance.now();
  const sheetTopos = options.schFiles.map((schFile) => extractSchematicPageTopology(schFile));
  const pcbTopo = options.pcbFile ? extractPcbTopology(options.pcbFile) : null;
  return buildHsgFromTopologies({
    sheetTopos,
    pcbTopo,
    startedAt,
    projectName: options.projectName ?? path.basename(options.schFiles[0] ?? 'project'),
    projectDir: options.projectDir ?? path.dirname(options.schFiles[0] ?? '.'),
    eprj3Path: options.eprj3Path ?? '',
  });
}

function pickPrimaryPcbDoc(pcbDocs: StreamDocument[]): StreamDocument | undefined {
  let best: StreamDocument | undefined;
  let bestScore = -1;
  for (const d of pcbDocs) {
    let lines = 0;
    let comps = 0;
    let pads = 0;
    for (const r of d.records) {
      if (r.header.type === 'LINE') lines++;
      else if (r.header.type === 'COMPONENT') comps++;
      else if (r.header.type === 'PAD_NET') pads++;
    }
    const score = lines * 10 + comps * 100 + pads;
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

/**
 * Build a Hardware Semantic Graph directly from a JLCEDA Pro v3 `.epro2` ZIP archive
 * or unified `.epru` stream file without extracting temporary files to disk.
 */
export function buildHsgFromEpro2(archivePath: string): HardwareSemanticGraph {
  const startedAt = performance.now();
  const absPath = path.resolve(archivePath);
  const projectDir = path.dirname(absPath);
  const lower = absPath.toLowerCase();

  if (lower.endsWith('.epru')) {
    const parsed = parseStreamFile(absPath, { replayTombstones: true });
    const allSchPages = parsed.documents.filter((d) => d.docType === 'SCH_PAGE');
    const nonEmptySchPages = allSchPages.filter((d) =>
      d.records.some((r) => r.header.type === 'COMPONENT' || r.header.type === 'LINE'),
    );
    const activeSchPages = nonEmptySchPages.length > 0 ? nonEmptySchPages : allSchPages;
    if (activeSchPages.length === 0) {
      throw new Error(`No SCH_PAGE DOCHEAD section found in ${absPath}`);
    }
    const sheetTopos = activeSchPages.map((doc, idx) =>
      extractSchematicPageTopologyFromDocs(parsed.documents, doc, `P${idx + 1}`),
    );
    const pcbDoc = pickPrimaryPcbDoc(parsed.documents.filter((d) => d.docType === 'PCB'));
    const pcbTopo = pcbDoc ? extractPcbTopologyFromDocs(parsed.documents, pcbDoc) : null;
    return buildHsgFromTopologies({
      sheetTopos,
      pcbTopo,
      startedAt,
      projectName: path.basename(absPath, path.extname(absPath)),
      projectDir,
      eprj3Path: absPath,
    });
  }

  const entries = readZipEntries(absPath);
  let projectName = path.basename(absPath, path.extname(absPath));
  for (const [name, buf] of entries.entries()) {
    const base = path.posix.basename(name.replace(/\\/g, '/')).toLowerCase();
    if (base === 'project2.json' || base.endsWith('.eprj3')) {
      try {
        const meta = JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
        if (typeof meta.title === 'string' && meta.title.trim()) projectName = meta.title.trim();
        else if (typeof meta.name === 'string' && meta.name.trim()) projectName = meta.name.trim();
      } catch {
        // ignore invalid metadata json
      }
    }
  }

  const epruEntries = Array.from(entries.entries())
    .filter(([name]) => name.toLowerCase().endsWith('.epru'))
    .sort((a, b) => a[0].localeCompare(b[0]));

  if (epruEntries.length > 0) {
    const parsed = parseStreamText(epruEntries[0][1].toString('utf8'), { replayTombstones: true });
    const allSchPages = parsed.documents.filter((d) => d.docType === 'SCH_PAGE');
    const nonEmptySchPages = allSchPages.filter((d) =>
      d.records.some((r) => r.header.type === 'COMPONENT' || r.header.type === 'LINE'),
    );
    const activeSchPages = nonEmptySchPages.length > 0 ? nonEmptySchPages : allSchPages;
    if (activeSchPages.length === 0) {
      throw new Error(`No SCH_PAGE DOCHEAD sections found inside ${absPath}`);
    }
    const sheetTopos = activeSchPages.map((doc, idx) =>
      extractSchematicPageTopologyFromDocs(parsed.documents, doc, `P${idx + 1}`),
    );
    const pcbDoc = pickPrimaryPcbDoc(parsed.documents.filter((d) => d.docType === 'PCB'));
    const pcbTopo = pcbDoc ? extractPcbTopologyFromDocs(parsed.documents, pcbDoc) : null;
    return buildHsgFromTopologies({
      sheetTopos,
      pcbTopo,
      startedAt,
      projectName,
      projectDir,
      eprj3Path: absPath,
    });
  }

  // Fallback: zipped .eprj3 folder containing .esch2 / .epcb2 entries
  const eschEntries = Array.from(entries.entries())
    .filter(([name]) => name.toLowerCase().endsWith('.esch2'))
    .sort((a, b) => a[0].localeCompare(b[0]));
  if (eschEntries.length === 0) {
    throw new Error(`No .epru or .esch2 schematic entries found inside ${absPath}`);
  }
  const sheetTopos = eschEntries.map(([name, buf]) => {
    const parsed = parseStreamText(buf.toString('utf8'), { replayTombstones: true });
    const schPage = parsed.documents.find((d) => d.docType === 'SCH_PAGE');
    if (!schPage) throw new Error(`No SCH_PAGE found inside ${name}`);
    return extractSchematicPageTopologyFromDocs(
      parsed.documents,
      schPage,
      path.posix.basename(name, '.esch2'),
    );
  });
  const epcbEntry = Array.from(entries.entries())
    .filter(([name]) => name.toLowerCase().endsWith('.epcb2'))
    .sort((a, b) => a[0].localeCompare(b[0]))[0];
  let pcbTopo: PcbTopology | null = null;
  if (epcbEntry) {
    const parsed = parseStreamText(epcbEntry[1].toString('utf8'), { replayTombstones: true });
    const pcbDoc = pickPrimaryPcbDoc(parsed.documents.filter((d) => d.docType === 'PCB'));
    if (pcbDoc) pcbTopo = extractPcbTopologyFromDocs(parsed.documents, pcbDoc);
  }

  return buildHsgFromTopologies({
    sheetTopos,
    pcbTopo,
    startedAt,
    projectName,
    projectDir,
    eprj3Path: absPath,
  });
}

/**
 * Resolve an `.eprj3` project folder/manifest or `.epro2`/`.epru` archive and
 * build its complete pure-offline Hardware Semantic Graph (HSG).
 */
export function buildHardwareSemanticGraph(projectPathOrDir: string): HardwareSemanticGraph {
  const absTarget = path.resolve(projectPathOrDir);
  const lowerTarget = absTarget.toLowerCase();
  if (lowerTarget.endsWith('.epro2') || lowerTarget.endsWith('.epru')) {
    return buildHsgFromEpro2(absTarget);
  }
  if (fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory()) {
    const files = fs.readdirSync(absTarget);
    const hasEprj3 = files.some((f) => f.toLowerCase().endsWith('.eprj3'));
    if (!hasEprj3) {
      const epro2File = files
        .filter((f) => f.toLowerCase().endsWith('.epro2'))
        .sort((a, b) => a.localeCompare(b))[0];
      if (epro2File) {
        return buildHsgFromEpro2(path.join(absTarget, epro2File));
      }
    }
  }

  const manifest = resolveEprj3Project(projectPathOrDir);
  if (manifest.schematicPages.length === 0) {
    throw new Error(`No schematic .esch2 files found in ${manifest.projectDir}`);
  }
  return buildHsgFromFiles({
    schFiles: manifest.schematicPages.map((p) => p.filePath),
    pcbFile: manifest.pcbs[0]?.filePath,
    projectName: manifest.projectName,
    projectDir: manifest.projectDir,
    eprj3Path: manifest.eprj3Path,
  });
}

/**
 * Compute routed PCB copper trace width and length statistics for a given net name.
 */
export function getNetTraceWidthStats(
  hsg: HardwareSemanticGraph,
  netName: string,
): NetTraceWidthStats | null {
  const net = hsg.nets[netName];
  if (!net) return null;

  const widths = net.tracks.map((t) => t.widthMil).filter((w) => w > 0);
  const totalLengthMil = round4(net.tracks.reduce((acc, t) => acc + t.lengthMil, 0));
  const layersUsed = Array.from(new Set(net.tracks.map((t) => t.layerId))).sort((a, b) => a - b);

  const minWidthMil = widths.length > 0 ? Math.min(...widths) : null;
  const maxWidthMil = widths.length > 0 ? Math.max(...widths) : null;

  return {
    net: net.name,
    segmentCount: net.tracks.length,
    minWidthMil,
    maxWidthMil,
    minWidthMm: minWidthMil !== null ? round4(minWidthMil * MIL_TO_MM) : null,
    maxWidthMm: maxWidthMil !== null ? round4(maxWidthMil * MIL_TO_MM) : null,
    totalLengthMil,
    totalLengthMm: round4(totalLengthMil * MIL_TO_MM),
    layersUsed,
    hasCopperPour: net.pours.length > 0,
  };
}

/**
 * Compute Euclidean center-to-center distance (in both `mil` and `mm`) between two PCB pads.
 */
export function getPadDistance(
  hsg: HardwareSemanticGraph,
  a: { designator: string; padNumber: string },
  b: { designator: string; padNumber: string },
): PadDistanceResult | null {
  const compA = hsg.componentsByDesignator[a.designator];
  const compB = hsg.componentsByDesignator[b.designator];
  if (!compA?.pcb || !compB?.pcb) return null;

  const padA = compA.pcb.pads.find((p) => p.padNumber === a.padNumber);
  const padB = compB.pcb.pads.find((p) => p.padNumber === b.padNumber);
  if (!padA || !padB) return null;

  const distanceMil = round4(Math.hypot(padB.xMil - padA.xMil, padB.yMil - padA.yMil));
  return {
    from: {
      designator: compA.designator,
      padNumber: padA.padNumber,
      xMil: padA.xMil,
      yMil: padA.yMil,
      xMm: padA.xMm,
      yMm: padA.yMm,
    },
    to: {
      designator: compB.designator,
      padNumber: padB.padNumber,
      xMil: padB.xMil,
      yMil: padB.yMil,
      xMm: padB.xMm,
      yMm: padB.yMm,
    },
    distanceMil,
    distanceMm: round4(distanceMil * MIL_TO_MM),
  };
}

/**
 * Export a component-keyed (`uniqueId`) pin-to-net lookup matching EasyEDA Pro's
 * official `netlist.json` (`components[uniqueId].pinInfoMap`) shape.
 */
export function exportSimplifiedNetlistMap(
  hsg: HardwareSemanticGraph,
): Record<string, { designator: string; pins: Record<string, string> }> {
  const out: Record<string, { designator: string; pins: Record<string, string> }> = {};
  for (const c of hsg.components) {
    if (!c.schematic) continue;
    const pins: Record<string, string> = {};
    for (const sp of c.schematic.pins) {
      pins[sp.pinNumber] = sp.net;
    }
    out[c.uniqueId] = { designator: c.designator, pins };
  }
  return out;
}
