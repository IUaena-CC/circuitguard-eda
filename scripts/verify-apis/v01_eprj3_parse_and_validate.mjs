import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectLcedaExecutable } from '../../src/bridge/lceda-runner.ts';
import { resolveEprj3Project } from '../../src/parser/index.ts';

function parseArgs(argv) {
  let targetDir = null;
  let outFile = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      outFile = path.resolve(argv[i + 1]);
      i++;
    } else if (!arg.startsWith('-') && !targetDir) {
      targetDir = path.resolve(arg);
    }
  }
  return {
    projectDir:
      targetDir ?? path.resolve(import.meta.dirname, '../../examples/04_clean_reference_board'),
    outFile,
  };
}

function parseStreamFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const documents = [];
  let current = null;
  let parseErrors = 0;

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

    let header;
    let payload;
    try {
      header = JSON.parse(headerStr);
      payload = payloadStr.length > 0 ? JSON.parse(payloadStr) : null;
    } catch {
      parseErrors++;
      continue;
    }

    if (header.type === 'DOCHEAD') {
      current = { docType: payload?.docType || 'UNKNOWN', head: payload, records: [] };
      documents.push(current);
    } else if (current) {
      current.records.push({ line: i + 1, header, payload });
    }
  }
  return { totalLines: lines.length, parseErrors, documents };
}

const { projectDir, outFile } = parseArgs(process.argv.slice(2));
const resolved = resolveEprj3Project(projectDir);
const manifestPath = resolved.eprj3Path;
const schPath = resolved.schematicPages[0]?.filePath;
const pcbPath = resolved.pcbs[0]?.filePath;

if (!schPath || !pcbPath) {
  throw new Error(`Project missing schematic or PCB stream in ${projectDir}`);
}

// 1. Parse .eprj3 manifest
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

// 2. Parse .esch2 (multi-DOCHEAD: SYMBOL, DEVICE, FOOTPRINT, SCH_PAGE)
const schParsed = parseStreamFile(schPath);
const schDocTypeCounts = {};
const deviceAttrsByUuid = new Map();
for (const doc of schParsed.documents) {
  schDocTypeCounts[doc.docType] = (schDocTypeCounts[doc.docType] || 0) + 1;
  if (doc.docType === 'DEVICE' && doc.head?.uuid) {
    const meta = doc.records.find((r) => r.header.type === 'META');
    if (meta?.payload?.attributes && typeof meta.payload.attributes === 'object') {
      deviceAttrsByUuid.set(doc.head.uuid, meta.payload.attributes);
    }
  }
}

const schPages = schParsed.documents.filter((d) => d.docType === 'SCH_PAGE');
const placedComps = [];
let wireCount = 0;
let netLabelCount = 0;
if (schPages.length > 0) {
  const pageDoc = schPages[0];
  const compMap = new Map();
  const compAttrs = new Map();
  for (const r of pageDoc.records) {
    if (r.header.type === 'COMPONENT') {
      if (r.payload === null) {
        compMap.delete(r.header.id);
      } else {
        compMap.set(r.header.id, { id: r.header.id, ...r.payload });
      }
    } else if (r.header.type === 'ATTR') {
      if (r.payload === null) continue;
      const pid = r.payload?.parentId ?? r.payload?.partId;
      if (pid) {
        if (!compAttrs.has(pid)) compAttrs.set(pid, {});
        compAttrs.get(pid)[r.payload.key] = r.payload.value;
      }
      if (r.payload?.key === 'Net') netLabelCount++;
    } else if (r.header.type === 'WIRE' && r.payload !== null) {
      wireCount++;
    } else if (r.header.type === 'NETLABEL' && r.payload !== null) {
      netLabelCount++;
    }
  }
  for (const c of compMap.values()) {
    const localAttrs = compAttrs.get(c.id) || {};
    const deviceUuid = localAttrs.Device || null;
    const inherited = deviceUuid ? deviceAttrsByUuid.get(deviceUuid) || {} : {};
    const merged = { ...inherited, ...localAttrs };
    c.designator = merged.Designator || null;
    c.uniqueId = merged['Unique ID'] || null;
    c.device = deviceUuid;
    c.supplierPart = merged['Supplier Part'] || null;
    placedComps.push(c);
  }
}

// 3. Parse .epcb2
const pcbParsed = parseStreamFile(pcbPath);
const pcbDocTypeCounts = {};
const pcbTypeCounts = {};
for (const doc of pcbParsed.documents) {
  pcbDocTypeCounts[doc.docType] = (pcbDocTypeCounts[doc.docType] || 0) + 1;
  if (doc.docType === 'PCB') {
    for (const r of doc.records) {
      if (r.payload === null) continue;
      pcbTypeCounts[r.header.type] = (pcbTypeCounts[r.header.type] || 0) + 1;
    }
  }
}

// 4. Run lceda-pro format validate on .esch2 and .epcb2
const cliExe = detectLcedaExecutable();
const runValidate = (targetPath, lenient = false) => {
  const args = ['format', 'validate', '--file', targetPath];
  if (lenient) args.push('--lenient', 'true');
  const out = execFileSync(cliExe, args, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  return JSON.parse(out);
};

const schValidate = runValidate(schPath, false);
const pcbValidate = runValidate(pcbPath, false);
const pcbLenientValidate = runValidate(pcbPath, true);

const report = {
  projectDir,
  cliExecutable: cliExe,
  manifest: {
    name: manifest.name,
    format: manifest.format,
    boards: Object.keys(manifest.profile?.boards || {}).length,
    schematics: Object.keys(manifest.profile?.schematics || {}).length,
    sheets: Object.keys(manifest.profile?.sheets || {}).length,
    pcbs: Object.keys(manifest.profile?.pcbs || {}).length,
  },
  esch2: {
    totalLines: schParsed.totalLines,
    parseErrors: schParsed.parseErrors,
    docTypeCounts: schDocTypeCounts,
    placedComponentsCount: placedComps.length,
    sampleComponents: placedComps.slice(0, 5).map((c) => ({
      id: c.id,
      designator: c.designator,
      uniqueId: c.uniqueId,
      device: c.device,
      supplierPart: c.supplierPart,
    })),
    wireCount,
    netLabelCount,
  },
  epcb2: {
    totalLines: pcbParsed.totalLines,
    parseErrors: pcbParsed.parseErrors,
    docTypeCounts: pcbDocTypeCounts,
    pcbRecordTypeCounts: pcbTypeCounts,
  },
  formatValidate: {
    esch2: {
      topOk: schValidate.ok,
      nestedOk: schValidate.value?.ok,
      summary: schValidate.value?.summary,
      problemsSample: (schValidate.value?.problems || []).slice(0, 5),
    },
    epcb2: {
      topOk: pcbValidate.ok,
      nestedOk: pcbValidate.value?.ok,
      lenientOk: Boolean(pcbLenientValidate.ok && pcbLenientValidate.value?.ok),
      summary: pcbValidate.value?.summary,
      problemsSample: (pcbValidate.value?.problems || []).slice(0, 5),
    },
  },
};

if (outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
}
console.log(JSON.stringify(report, null, 2));
