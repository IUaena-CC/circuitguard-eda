import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const projectDir = 'C:/Users/谢佳言/Documents/LCEDA-Pro/projects/BREATH-555 呼吸灯';
const manifestPath = path.join(projectDir, 'breath-555 呼吸灯.eprj3');
const schPath = path.join(projectDir, 'sch/Schematic1/p1.esch2');
const pcbPath = path.join(projectDir, 'pcb/pcb1_1.epcb2');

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

    let header, payload;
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

// 1. Parse .eprj3 manifest
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

// 2. Parse .esch2 (multi-DOCHEAD: SYMBOL, DEVICE, FOOTPRINT, SCH_PAGE)
const schParsed = parseStreamFile(schPath);
const schDocTypeCounts = {};
for (const doc of schParsed.documents) {
  schDocTypeCounts[doc.docType] = (schDocTypeCounts[doc.docType] || 0) + 1;
}
const schPages = schParsed.documents.filter((d) => d.docType === 'SCH_PAGE');
const placedComps = [];
let wireCount = 0;
let netLabelCount = 0;
if (schPages.length > 0) {
  const pageDoc = schPages[0];
  const compAttrs = new Map();
  for (const r of pageDoc.records) {
    if (r.header.type === 'COMPONENT') {
      placedComps.push({ id: r.header.id, ...r.payload });
    } else if (r.header.type === 'ATTR') {
      const pid = r.payload?.partId;
      if (pid) {
        if (!compAttrs.has(pid)) compAttrs.set(pid, {});
        compAttrs.get(pid)[r.payload.key] = r.payload.value;
      }
      if (r.payload?.key === 'Net') netLabelCount++;
    } else if (r.header.type === 'WIRE') {
      wireCount++;
    } else if (r.header.type === 'NETLABEL') {
      netLabelCount++;
    }
  }
  for (const c of placedComps) {
    const attrs = compAttrs.get(c.id) || {};
    c.designator = attrs.Designator || null;
    c.uniqueId = attrs['Unique ID'] || null;
    c.device = attrs.Device || null;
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
      pcbTypeCounts[r.header.type] = (pcbTypeCounts[r.header.type] || 0) + 1;
    }
  }
}

// 4. Run lceda-pro format validate on .esch2 and .epcb2
const runValidate = (targetPath) => {
  const out = execFileSync('lceda-pro', ['format', 'validate', '--file', targetPath], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  return JSON.parse(out);
};

const schValidate = runValidate(schPath);
const pcbValidate = runValidate(pcbPath);

const report = {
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
      summary: pcbValidate.value?.summary,
      problemsSample: (pcbValidate.value?.problems || []).slice(0, 5),
    },
  },
};

fs.writeFileSync(
  'c:/Users/谢佳言/Desktop/嘉立创AI Agent赛道/cli-practice/api-verify/logs/v01_eprj3_parse_and_validate.json',
  JSON.stringify(report, null, 2),
  'utf8',
);
console.log(JSON.stringify(report, null, 2));
