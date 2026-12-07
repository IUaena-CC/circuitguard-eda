import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  auditHardwareGraph,
  auditProject,
  buildHardwareSemanticGraph,
  formatAuditReportHtml,
  readZipEntries,
  renderPcbSvg,
  resolveEprj3Project,
} from '../src/index.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = zlib.deflateRawSync(entry.data);
    const crc = crc32(entry.data);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(entry.data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);

    localParts.push(lfh, nameBuf, compressed);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compressed.length, 20);
    cdh.writeUInt32LE(entry.data.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeSyntheticHsg(components, netNames) {
  const byDes = {};
  const byUid = {};
  const nets = {};

  for (const n of netNames) {
    nets[n] = {
      name: n,
      isSynthetic: false,
      schematicPins: [],
      pcbPads: [],
      tracks: [],
      vias: [],
      pours: [],
    };
  }

  for (const c of components) {
    byDes[c.designator] = c;
    byUid[c.uniqueId] = c;
    for (const p of c.schematic?.pins ?? []) {
      if (!p.net) continue;
      if (!nets[p.net]) {
        nets[p.net] = {
          name: p.net,
          isSynthetic: false,
          schematicPins: [],
          pcbPads: [],
          tracks: [],
          vias: [],
          pours: [],
        };
      }
      nets[p.net].schematicPins.push({
        uniqueId: c.uniqueId,
        designator: c.designator,
        pinNumber: p.pinNumber,
        pinName: p.pinName,
        pinType: p.pinType,
        x: p.x,
        y: p.y,
      });
    }
  }

  return {
    projectName: 'SyntheticTest',
    projectDir: '',
    eprj3Path: '',
    buildDurationMs: 1,
    components,
    componentsByDesignator: byDes,
    componentsByUniqueId: byUid,
    nets,
    netList: Object.values(nets),
    boardOutlines: [],
    summary: {
      componentCount: components.length,
      netCount: Object.keys(nets).length,
      schematicPinCount: components.reduce((s, c) => s + (c.schematic?.pins.length ?? 0), 0),
      noConnectPinCount: 0,
      floatingPinCount: 0,
      pcbTrackCount: 0,
      pcbViaCount: 0,
      pcbPourCount: 0,
    },
    discrepancies: {
      missingInPcb: [],
      extraInPcb: [],
      padNetMismatches: [],
      netNameConflicts: [],
      floatingPins: [],
    },
  };
}

function makeSchComp(designator, opts) {
  return {
    uniqueId: `uid_${designator}`,
    designator,
    lcscPart: opts.lcscPart ?? null,
    mpn: opts.mpn ?? null,
    value: opts.value ?? null,
    packageName: null,
    partClass: null,
    datasheetUrl: null,
    attributes: opts.attributes ?? {},
    schematic: {
      pageUuid: 'page1',
      pageTitle: 'P1',
      componentIds: [`comp_${designator}`],
      x: 100,
      y: 100,
      rotation: 0,
      isMirror: false,
      pins: opts.pins.map((p, idx) => ({
        symbolPinId: `${designator}_p${idx}`,
        pinNumber: p.num,
        pinName: p.name,
        pinType: 'PASSIVE',
        x: 100 + idx * 10,
        y: 100,
        rotation: 0,
        noConnect: Boolean(p.noConnect),
        net: p.net,
        floating: !p.net && !p.noConnect,
      })),
    },
    pcb: null,
  };
}

test('zip-reader & .epro2 archive parser audit unified .epru stream cleanly', () => {
  const case01Dir = path.join(repoRoot, 'examples', '01_ldo_dcdc_overvoltage');
  const manifest = resolveEprj3Project(case01Dir);
  const combinedEpru = [
    ...manifest.schematicPages.map((p) => fs.readFileSync(p.filePath, 'utf8')),
    ...manifest.pcbs.map((p) => fs.readFileSync(p.filePath, 'utf8')),
  ].join('\n');

  const epro2Bytes = createZipBuffer([
    {
      name: 'project2.json',
      data: Buffer.from(JSON.stringify({ title: 'Case01_EPRO2_Test', editorVersion: '4.1.52' }), 'utf8'),
    },
    {
      name: 'Case01_EPRO2_Test.epru',
      data: Buffer.from(combinedEpru, 'utf8'),
    },
  ]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-epro2-'));
  try {
    const archivePath = path.join(tmpDir, 'Case01.epro2');
    fs.writeFileSync(archivePath, epro2Bytes);

    const entries = readZipEntries(archivePath);
    assert.ok(entries.has('project2.json'));
    assert.ok(entries.has('Case01_EPRO2_Test.epru'));

    const hsg = buildHardwareSemanticGraph(archivePath);
    assert.equal(hsg.projectName, 'Case01_EPRO2_Test');
    assert.equal(hsg.summary.componentCount, 11);
    assert.ok(hsg.summary.pcbTrackCount > 0);

    const audit = auditProject(archivePath);
    assert.equal(audit.counts.critical, 2);
    assert.ok(audit.findings.some((f) => f.code === 'PWR_FB_OVER_VOLTAGE'));
    assert.ok(audit.findings.some((f) => f.code === 'CAP_DERATING_VIOLATION'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('0-ohm jumper, ferrite bead, and fuse propagate 5V supply rail to downstream derating check', () => {
  const hsg = makeSyntheticHsg(
    [
      makeSchComp('F1', {
        mpn: 'SMD1206P050TF',
        value: '500mA',
        pins: [
          { num: '1', name: '1', net: 'VBUS' },
          { num: '2', name: '2', net: 'V_FUSED' },
        ],
      }),
      makeSchComp('FB1', {
        mpn: 'BLM18PG121SN1D',
        value: '120Ω@100MHz',
        pins: [
          { num: '1', name: '1', net: 'V_FUSED' },
          { num: '2', name: '2', net: 'V_BEAD' },
        ],
      }),
      makeSchComp('R0', {
        value: '000',
        pins: [
          { num: '1', name: '1', net: 'V_BEAD' },
          { num: '2', name: '2', net: 'VDD_FILT' },
        ],
      }),
      makeSchComp('C1', {
        value: '10uF',
        attributes: { Value: '10uF', 'LCSC Part Name': '10uF ±10% 6.3V 0603 X5R' },
        pins: [
          { num: '1', name: '1', net: 'VDD_FILT' },
          { num: '2', name: '2', net: 'GND' },
        ],
      }),
    ],
    ['VBUS', 'V_FUSED', 'V_BEAD', 'VDD_FILT', 'GND'],
  );

  const audit = auditHardwareGraph(hsg);
  assert.equal(audit.rails['VDD_FILT']?.voltageV, 5);
  assert.match(audit.rails['VDD_FILT']?.sourceDescription ?? '', /0-ohm jumper R0/i);
  assert.ok(audit.findings.some((f) => f.code === 'CAP_DERATING_VIOLATION' && f.components.includes('C1')));
  assert.equal(
    audit.findings.filter((f) => f.code === 'PART_SPEC_UNKNOWN').length,
    0,
    'Fuse and ferrite bead must not emit spurious PART_SPEC_UNKNOWN',
  );
});

test('SPI/I2C combo-pin disambiguation skips LSM6DS3TR-C in SPI mode while catching true I2C missing pullups', () => {
  const spiHsg = makeSyntheticHsg(
    [
      makeSchComp('U5', {
        mpn: 'LSM6DS3TR-C',
        lcscPart: 'C967633',
        pins: [
          { num: '1', name: 'SDO/SA0', net: 'IMU_MISO' },
          { num: '5', name: 'VDDIO', net: '3V3' },
          { num: '8', name: 'VDD', net: '3V3' },
          { num: '12', name: 'CS', net: 'IMU_CS' },
          { num: '13', name: 'SCL', net: 'IMU_SCK' },
          { num: '14', name: 'SDA', net: 'IMU_MOSI' },
          { num: '6', name: 'GND', net: 'GND' },
        ],
      }),
    ],
    ['3V3', 'GND', 'IMU_MISO', 'IMU_CS', 'IMU_SCK', 'IMU_MOSI'],
  );

  const spiAudit = auditHardwareGraph(spiHsg);
  assert.equal(
    spiAudit.findings.filter((f) => f.code === 'I2C_MISSING_PULLUP').length,
    0,
    'SPI-wired combo IMU must not trigger I2C_MISSING_PULLUP',
  );

  const i2cHsg = makeSyntheticHsg(
    [
      makeSchComp('U5', {
        mpn: 'LSM6DS3TR-C',
        lcscPart: 'C967633',
        pins: [
          { num: '5', name: 'VDDIO', net: '3V3' },
          { num: '8', name: 'VDD', net: '3V3' },
          { num: '12', name: 'CS', net: '3V3' },
          { num: '13', name: 'SCL', net: 'I2C_SCL' },
          { num: '14', name: 'SDA', net: 'I2C_SDA' },
          { num: '6', name: 'GND', net: 'GND' },
        ],
      }),
    ],
    ['3V3', 'GND', 'I2C_SCL', 'I2C_SDA'],
  );

  const i2cAudit = auditHardwareGraph(i2cHsg);
  assert.equal(
    i2cAudit.findings.filter((f) => f.code === 'I2C_MISSING_PULLUP').length,
    1,
    'True I2C-wired IMU without pullups must still trigger I2C_MISSING_PULLUP',
  );
});

test('single-file HTML report and CLI --html export zero-CDN self-contained output', () => {
  const case01Dir = path.join(repoRoot, 'examples', '01_ldo_dcdc_overvoltage');
  const audit = auditProject(case01Dir);
  const svg = renderPcbSvg(audit.hsg, audit);
  assert.ok(svg.includes('<svg') && svg.includes('CG-001'));

  const html = formatAuditReportHtml(audit);
  assert.ok(html.includes('<!DOCTYPE html>'));
  assert.ok(html.includes('<svg'));
  assert.ok(html.includes('PWR_FB_OVER_VOLTAGE'));
  assert.ok(html.includes('CAP_DERATING_VIOLATION'));
  assert.equal(/<(?:script|link)[^>]+https?:\/\//i.test(html), false, 'HTML report must have zero CDN dependencies');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-html-cli-'));
  try {
    const outHtml = path.join(tmpDir, 'report.html');
    const stdout = execFileSync(
      process.execPath,
      [path.join(repoRoot, 'bin', 'circuitguard.mjs'), 'audit', case01Dir, '--html', outHtml, '--json'],
      { cwd: repoRoot, encoding: 'utf8', timeout: 30000 },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.counts.critical, 2);
    assert.equal(path.resolve(parsed.htmlReportPath), path.resolve(outHtml));
    assert.ok(fs.existsSync(outHtml) && fs.statSync(outHtml).size > 5000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
