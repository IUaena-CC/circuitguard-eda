import fs from 'node:fs';
import path from 'node:path';

export interface StreamRecord {
  line: number;
  header: { type: string; ticket?: number; id?: string; [key: string]: unknown };
  payload: Record<string, unknown> | null;
}

export interface StreamDocument {
  docType: string;
  uuid?: string;
  head: Record<string, unknown> | null;
  records: StreamRecord[];
  tombstoneCount: number;
}

export interface ParsedComponent {
  id: string;
  partId: string;
  x: number;
  y: number;
  rotation: number;
  isMirror: boolean;
  designator: string | null;
  uniqueId: string | null;
  deviceUuid: string | null;
  attributes: Record<string, string>;
  isTitleBlock: boolean;
}

export interface ParsedSchematicPage {
  title: string;
  uuid: string;
  components: ParsedComponent[];
  wires: Array<{ id: string; line: unknown; net?: string }>;
  netLabels: Array<{ id: string; net?: string; x?: number; y?: number }>;
  totalLines: number;
  parseErrors: number;
}

export interface ParsedPcbDocument {
  uuid: string;
  nets: string[];
  componentsCount: number;
  padNetCount: number;
  linesCount: number;
  viasCount: number;
  poursCount: number;
  boardOutlinesCount: number;
  totalLines: number;
  parseErrors: number;
}

/**
 * Parse an EasyEDA Pro `.esch2`, `.epcb2`, or unified `.epru` text stream
 * containing one or more `DOCHEAD` sections formatted as `<headerJson>||<payloadJson>|`.
 *
 * By default (`replayTombstones = true`), event-sourced deletion tombstones
 * (`payload === null`, written as `...|||`) are replayed per `DOCHEAD` section
 * so deleted tracks/vias/pours/primitives do not remain in `doc.records`.
 */
export function parseStreamText(
  raw: string,
  options?: { replayTombstones?: boolean },
): {
  totalLines: number;
  parseErrors: number;
  documents: StreamDocument[];
} {
  const replayTombstones = options?.replayTombstones ?? true;
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const documents: StreamDocument[] = [];
  let current: StreamDocument | null = null;
  let activeMap = new Map<string, StreamRecord>();
  let parseErrors = 0;

  const flushCurrent = () => {
    if (current && replayTombstones) {
      current.records = Array.from(activeMap.values());
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sep = line.indexOf('||');
    if (sep === -1) {
      parseErrors++;
      continue;
    }
    const headerStr = line.slice(0, sep);
    let payloadStr = line.slice(sep + 2);
    if (payloadStr.endsWith('|')) payloadStr = payloadStr.slice(0, -1);

    let header: StreamRecord['header'];
    let payload: Record<string, unknown> | null;
    try {
      header = JSON.parse(headerStr) as StreamRecord['header'];
      payload = payloadStr.length > 0 ? (JSON.parse(payloadStr) as Record<string, unknown>) : null;
    } catch {
      parseErrors++;
      continue;
    }

    if (header.type === 'DOCHEAD') {
      flushCurrent();
      activeMap = new Map<string, StreamRecord>();
      current = {
        docType: String(payload?.docType ?? 'UNKNOWN'),
        uuid: typeof payload?.uuid === 'string' ? payload.uuid : undefined,
        head: payload,
        records: [],
        tombstoneCount: 0,
      };
      documents.push(current);
    } else if (current) {
      if (!replayTombstones) {
        if (payload === null) current.tombstoneCount++;
        current.records.push({ line: i + 1, header, payload });
      } else {
        const recordKey =
          typeof header.id === 'string' && header.id.length > 0
            ? `${header.type}:${header.id}`
            : `line:${i + 1}`;
        if (payload === null) {
          current.tombstoneCount++;
          activeMap.delete(recordKey);
        } else {
          activeMap.set(recordKey, { line: i + 1, header, payload });
        }
      }
    }
  }

  flushCurrent();

  return { totalLines: lines.length, parseErrors, documents };
}

/**
 * Parse a single EasyEDA Pro `.esch2`, `.epcb2`, or `.epru` file from disk.
 */
export function parseStreamFile(
  filePath: string,
  options?: { replayTombstones?: boolean },
): {
  totalLines: number;
  parseErrors: number;
  documents: StreamDocument[];
} {
  return parseStreamText(fs.readFileSync(filePath, 'utf8'), options);
}

/**
 * Decode a keyed stream ID like `["NET","GND"]` when present, returning the
 * extracted second segment, or the raw string if not JSON-array encoded.
 */
export function decodeKeyedNetId(rawId: string): string {
  if (rawId.startsWith('[')) {
    try {
      const arr = JSON.parse(rawId) as unknown[];
      if (Array.isArray(arr) && arr.length >= 2) {
        return String(arr[1] ?? '');
      }
    } catch {
      // Fall back to raw string below.
    }
  }
  return rawId;
}

/**
 * Parse a schematic page `.esch2` file, linking `ATTR` records to `COMPONENT`
 * records via `parentId` and inheriting un-overridden properties from embedded
 * `DEVICE` `DOCHEAD` blocks.
 */
export function parseSchematicPageFile(filePath: string): ParsedSchematicPage {
  const parsed = parseStreamFile(filePath);
  const deviceAttrsByUuid = new Map<string, Record<string, string>>();

  for (const doc of parsed.documents) {
    if (doc.docType === 'DEVICE' && doc.uuid) {
      const meta = doc.records.find((r) => r.header.type === 'META');
      const attrs = (meta?.payload?.attributes ?? {}) as Record<string, unknown>;
      const strAttrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== null && v !== undefined) strAttrs[k] = String(v);
      }
      deviceAttrsByUuid.set(doc.uuid, strAttrs);
    }
  }

  const schPage = parsed.documents.find((d) => d.docType === 'SCH_PAGE');
  if (!schPage) {
    throw new Error(`No SCH_PAGE DOCHEAD section found in ${filePath}`);
  }

  const metaRec = schPage.records.find((r) => r.header.type === 'META');
  const title = String(metaRec?.payload?.title ?? path.basename(filePath, '.esch2'));
  const attrsByParentId = new Map<string, Record<string, string>>();
  const rawComps: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const wires: ParsedSchematicPage['wires'] = [];
  const netLabels: ParsedSchematicPage['netLabels'] = [];

  for (const r of schPage.records) {
    if (r.header.type === 'COMPONENT' && r.header.id) {
      rawComps.push({ id: r.header.id, payload: r.payload ?? {} });
    } else if (r.header.type === 'ATTR' && r.payload) {
      const parentId = typeof r.payload.parentId === 'string' ? r.payload.parentId : '';
      const key = typeof r.payload.key === 'string' ? r.payload.key : '';
      if (parentId && key && r.payload.value !== null && r.payload.value !== undefined) {
        if (!attrsByParentId.has(parentId)) attrsByParentId.set(parentId, {});
        attrsByParentId.get(parentId)![key] = String(r.payload.value);
      }
    } else if (r.header.type === 'WIRE' && r.header.id) {
      wires.push({
        id: r.header.id,
        line: r.payload?.line,
        net: typeof r.payload?.net === 'string' ? r.payload.net : undefined,
      });
    } else if (r.header.type === 'NETLABEL' && r.header.id) {
      netLabels.push({
        id: r.header.id,
        net: typeof r.payload?.net === 'string' ? r.payload.net : undefined,
        x: typeof r.payload?.x === 'number' ? r.payload.x : undefined,
        y: typeof r.payload?.y === 'number' ? r.payload.y : undefined,
      });
    }
  }

  const components: ParsedComponent[] = rawComps.map(({ id, payload }) => {
    const localAttrs = attrsByParentId.get(id) ?? {};
    const deviceUuid = localAttrs.Device ?? null;
    const inherited = deviceUuid ? deviceAttrsByUuid.get(deviceUuid) ?? {} : {};
    const merged: Record<string, string> = { ...inherited, ...localAttrs };
    const isTitleBlock =
      !payload.partId &&
      (merged.Symbol === 'Drawing-Symbol_A4' || !merged['Unique ID']);

    return {
      id,
      partId: String(payload.partId ?? ''),
      x: Number(payload.x ?? 0),
      y: Number(payload.y ?? 0),
      rotation: Number(payload.rotation ?? 0),
      isMirror: Boolean(payload.isMirror),
      designator: merged.Designator ?? null,
      uniqueId: merged['Unique ID'] ?? null,
      deviceUuid,
      attributes: merged,
      isTitleBlock,
    };
  });

  return {
    title,
    uuid: schPage.uuid ?? '',
    components,
    wires,
    netLabels,
    totalLines: parsed.totalLines,
    parseErrors: parsed.parseErrors,
  };
}

/**
 * Parse a PCB `.epcb2` file summary for active nets, components, tracks, vias, pours, and outlines.
 */
export function parsePcbFile(filePath: string): ParsedPcbDocument {
  const parsed = parseStreamFile(filePath);
  const pcbDoc = parsed.documents.find((d) => d.docType === 'PCB');
  if (!pcbDoc) {
    throw new Error(`No PCB DOCHEAD section found in ${filePath}`);
  }

  const nets: string[] = [];
  let componentsCount = 0;
  let padNetCount = 0;
  let linesCount = 0;
  let viasCount = 0;
  let poursCount = 0;
  let boardOutlinesCount = 0;

  for (const r of pcbDoc.records) {
    switch (r.header.type) {
      case 'NET': {
        let netName = '';
        if (typeof r.header.id === 'string') {
          netName = decodeKeyedNetId(r.header.id);
        } else if (typeof r.payload?.name === 'string') {
          netName = r.payload.name;
        }
        if (netName.length > 0) nets.push(netName);
        break;
      }
      case 'COMPONENT':
        componentsCount++;
        break;
      case 'PAD_NET':
        padNetCount++;
        break;
      case 'LINE':
        linesCount++;
        break;
      case 'VIA':
        viasCount++;
        break;
      case 'POUR':
        poursCount++;
        break;
      case 'POLY':
        if (Number(r.payload?.layerId ?? r.payload?.layer) === 11) boardOutlinesCount++;
        break;
    }
  }

  return {
    uuid: pcbDoc.uuid ?? '',
    nets,
    componentsCount,
    padNetCount,
    linesCount,
    viasCount,
    poursCount,
    boardOutlinesCount,
    totalLines: parsed.totalLines,
    parseErrors: parsed.parseErrors,
  };
}
