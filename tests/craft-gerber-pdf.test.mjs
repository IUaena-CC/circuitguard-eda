import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  analyzePcbCraftsmanship,
  auditProject,
  extractDatasheetConstraintsFromFile,
  extractLayoutGuidelinesFromPages,
  extractPdfPagesText,
  runFiveGateVerification,
  runGerberConsistencyGate,
} from '../src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function makeSyntheticZipBuffer(files) {
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c >>> 0;
    }
    return t;
  })();
  const crc32 = (b) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nb = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    locals.push(lh, nb, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nb.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nb);
    offset += lh.length + nb.length + comp.length;
  }
  const cSize = centrals.reduce((a, b) => a + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function makeCompressedPdfBuffer(pageTexts) {
  // Build valid minimal PDF 1.4 with FlateDecode streams for each page
  const objects = [];
  const pageObjNums = [];
  const totalPages = pageTexts.length;
  // Obj 1: Catalog, Obj 2: Pages
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  const firstPageObj = 3;
  for (let i = 0; i < totalPages; i++) {
    pageObjNums.push(firstPageObj + i * 2);
  }
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`,
  );

  for (let i = 0; i < totalPages; i++) {
    const pObj = firstPageObj + i * 2;
    const cObj = pObj + 1;
    const escLines = pageTexts[i]
      .split(/\r?\n/)
      .map((line) => `(${line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')}) Tj T*`)
      .join('\n');
    const contentStream = `BT\n/F1 10 Tf\n72 720 Td\n14 TL\n${escLines}\nET\n`;
    const compressed = zlib.deflateSync(Buffer.from(contentStream, 'latin1'));
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${cObj} 0 R >>`,
    );
    objects[objects.length - 1] = `${pObj} 0 obj\n${objects[objects.length - 1]}\nendobj\n`;
    const hdr = Buffer.from(
      `${cObj} 0 obj\n<< /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
      'latin1',
    );
    const ftr = Buffer.from(`\nendstream\nendobj\n`, 'latin1');
    objects.push(Buffer.concat([hdr, compressed, ftr]));
  }

  const parts = [Buffer.from('%PDF-1.4\n', 'latin1')];
  for (const o of objects) {
    parts.push(Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'));
  }
  parts.push(Buffer.from('%%EOF\n', 'latin1'));
  return Buffer.concat(parts);
}

test('PCB craftsmanship analyzer catches all 8 rules cleanly and Case-04 default stays 0 findings', () => {
  // 1. Default Case-04 clean reference remains zero findings while still populating pcbCraftsmanship
  const case04 = auditProject(path.join(REPO_ROOT, 'examples', '04_clean_reference_board'));
  assert.equal(case04.counts.critical, 0);
  assert.equal(case04.counts.warning, 0);
  assert.equal(case04.findings.length, 0);
  assert.ok(case04.pcbCraftsmanship);
  assert.ok(case04.pcbCraftsmanship.metrics.totalSegments > 0);

  // 2. Opt-in craft mode on Case-02 emits PCB_CRAFT_GEOMETRY + PCB_CRAFT_DFM cleanly
  const case02Craft = auditProject(path.join(REPO_ROOT, 'examples', '02_typec_i2c_power_track'), {
    includePcbCraftFindings: true,
  });
  assert.ok(case02Craft.findings.some((f) => f.code === 'PCB_CRAFT_GEOMETRY'));
  assert.ok(case02Craft.pcbCraftsmanship.metrics.craftScore > 0);

  // 3. Synthetic HSG testing every single rule (RT-11 non45/90/acute, RT-11B, RT-26, RT-33, RT-34, T-JUNCTION, L18, DFM-01)
  const mkTrack = (id, net, x1, y1, x2, y2, layerId = 1, widthMil = 8) => {
    const lengthMil = Math.hypot(x2 - x1, y2 - y1);
    return {
      id,
      net,
      layerId,
      startXMil: x1,
      startYMil: y1,
      endXMil: x2,
      endYMil: y2,
      widthMil,
      widthMm: widthMil * 0.0254,
      lengthMil,
      lengthMm: lengthMil * 0.0254,
    };
  };
  const mkVia = (id, net, xMil, yMil) => ({
    id,
    net,
    xMil,
    yMil,
    xMm: xMil * 0.0254,
    yMm: yMil * 0.0254,
    holeDiameterMil: 12,
    holeDiameterMm: 0.3048,
    viaDiameterMil: 24,
    viaDiameterMm: 0.6096,
  });

  const synthHsg = {
    projectName: 'synth_craft',
    projectDir: '',
    eprj3Path: '',
    buildDurationMs: 0,
    summary: {
      componentCount: 2,
      netCount: 6,
      schematicPinCount: 0,
      pcbPadCount: 4,
      pcbTrackCount: 8,
      pcbViaCount: 3,
      pcbPourCount: 0,
      boardOutlineCount: 0,
    },
    boardOutlines: [],
    componentsByDesignator: {},
    components: [
      {
        uniqueId: 'u-r1',
        designator: 'R1',
        lcscPart: null,
        mpn: '10k',
        value: '10k',
        packageName: '0603',
        partClass: 'resistor',
        datasheetUrl: null,
        attributes: {},
        schematic: null,
        pcb: {
          pcbComponentId: 'c1',
          layerId: 1,
          xMil: 0,
          yMil: 0,
          xMm: 0,
          yMm: 0,
          angle: 0,
          footprintUuid: null,
          footprintTitle: '0603',
          pads: [
            { padId: 'p1', padNumber: '1', padShape: 'RECT', layerId: 1, plated: true, relXMil: -30, relYMil: 0, xMil: -30, yMil: 0, xMm: -0.762, yMm: 0, widthMil: 28, heightMil: 28, net: 'N1' },
            { padId: 'p2', padNumber: '2', padShape: 'RECT', layerId: 1, plated: true, relXMil: 30, relYMil: 0, xMil: 30, yMil: 0, xMm: 0.762, yMm: 0, widthMil: 28, heightMil: 28, net: 'GND' },
          ],
        },
      },
      {
        uniqueId: 'u-u1',
        designator: 'U1',
        lcscPart: null,
        mpn: 'REG',
        value: 'REG',
        packageName: 'QFN',
        partClass: 'ic',
        datasheetUrl: null,
        attributes: {},
        schematic: null,
        pcb: {
          pcbComponentId: 'c2',
          layerId: 1,
          xMil: 500,
          yMil: 0,
          xMm: 12.7,
          yMm: 0,
          angle: 0,
          footprintUuid: null,
          footprintTitle: 'QFN',
          pads: [
            { padId: 'p3', padNumber: '1', padShape: 'RECT', layerId: 1, plated: true, relXMil: -40, relYMil: 0, xMil: 460, yMil: 0, xMm: 11.684, yMm: 0, widthMil: 20, heightMil: 30, net: 'SIG' },
            { padId: 'p4', padNumber: 'EP', padShape: 'RECT', layerId: 1, plated: true, relXMil: 0, relYMil: 0, xMil: 500, yMil: 0, xMm: 12.7, yMm: 0, widthMil: 90, heightMil: 90, net: 'GND' },
          ],
        },
      },
    ],
    nets: {},
    netList: [
      {
        name: 'SIG',
        isSynthetic: false,
        schematicPins: [],
        pcbPads: [],
        tracks: [mkTrack('t_pass', 'SIG', 0, -100, 0, 100)],
        vias: [mkVia('v_smd', 'SIG', 460, 0), mkVia('v_far', 'SIG', 800, 0)],
        pours: [],
      },
      {
        name: 'SIG2',
        isSynthetic: false,
        schematicPins: [],
        pcbPads: [],
        tracks: [
          mkTrack('t_90a', 'SIG2', 100, 100, 200, 100),
          mkTrack('t_90b', 'SIG2', 200, 100, 200, 200),
        ],
        vias: [],
        pours: [],
      },
      {
        name: 'SIG3',
        isSynthetic: false,
        schematicPins: [],
        pcbPads: [],
        tracks: [
          mkTrack('t_aca', 'SIG3', 300, 200, 300, 100),
          mkTrack('t_acb', 'SIG3', 300, 100, 350, 150),
        ],
        vias: [],
        pours: [],
      },
      {
        name: 'SIG4',
        isSynthetic: false,
        schematicPins: [],
        pcbPads: [],
        tracks: [mkTrack('t_non45', 'SIG4', 100, 300, 240, 340)],
        vias: [],
        pours: [],
      },
      {
        name: 'SIG5',
        isSynthetic: false,
        schematicPins: [],
        pcbPads: [],
        tracks: [
          mkTrack('t_diag', 'SIG5', 0, 400, 200, 600),
          mkTrack('t_stub', 'SIG5', 100, 500, 110, 500),
        ],
        vias: [],
        pours: [],
      },
      {
        name: 'GND',
        isSynthetic: false,
        schematicPins: [],
        pcbPads: [],
        tracks: [],
        vias: [mkVia('v_ep', 'GND', 500, 0)],
        pours: [],
      },
    ],
    discrepancies: {
      missingInPcb: [],
      extraInPcb: [],
      padNetMismatches: [],
      netNameConflicts: [],
      floatingPins: [],
    },
  };

  const craft = analyzePcbCraftsmanship(synthHsg);
  const m = craft.metrics;
  assert.ok(m.rightAngleCount >= 1, `Expected rightAngleCount >= 1, got ${m.rightAngleCount}`);
  assert.ok(m.acuteAngleCount >= 1, `Expected acuteAngleCount >= 1, got ${m.acuteAngleCount}`);
  assert.ok(m.non45SegmentCount >= 1, `Expected non45SegmentCount >= 1, got ${m.non45SegmentCount}`);
  assert.ok(m.longDiagonalCount >= 1, `Expected longDiagonalCount >= 1, got ${m.longDiagonalCount}`);
  assert.ok(m.shortStubCount >= 1, `Expected shortStubCount >= 1, got ${m.shortStubCount}`);
  assert.ok(m.traceThroughPassiveCount >= 1, `Expected traceThroughPassiveCount >= 1, got ${m.traceThroughPassiveCount}`);
  assert.ok(m.tJunctionCount >= 1, `Expected tJunctionCount >= 1, got ${m.tJunctionCount}`);
  assert.ok(m.danglingStubCount >= 1, `Expected danglingStubCount >= 1, got ${m.danglingStubCount}`);
  assert.ok(m.returnViaExceedCount >= 1, `Expected returnViaExceedCount >= 1, got ${m.returnViaExceedCount}`);
  assert.equal(m.smdViaInPadCount, 1);
  assert.equal(m.thermalPadViaCount, 1);
});

test('Gerber consistency gate validates matching archive and rejects outline/drill/layer mismatches', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-gerber-gate-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const case02Dir = path.join(REPO_ROOT, 'examples', '02_typec_i2c_power_track');
  const hsg = auditProject(case02Dir).hsg;
  const outline = hsg.boardOutlines[0];
  let expectedPth = hsg.summary.pcbViaCount;
  for (const c of hsg.components) {
    for (const p of c.pcb?.pads ?? []) {
      if (p.layerId === 11 && p.plated) expectedPth++;
    }
  }

  // Generate exact matching RS-274X outline & Excellon PTH drill file
  const wU = Math.round(outline.widthMm * 10000);
  const hU = Math.round(outline.heightMm * 10000);
  const gko = [
    '%FSLAX34Y34*%',
    '%MOMM*%',
    '%ADD10C,0.2000*%',
    'D10*',
    'X0Y0D02*',
    `X${wU}Y0D01*`,
    `X${wU}Y${hU}D01*`,
    `X0Y${hU}D01*`,
    'X0Y0D01*',
    'M02*',
  ].join('\n');

  const drillHits = Array.from({ length: expectedPth }, (_, i) => `X${(i + 1) * 100}Y100`).join('\n');
  const drl = [
    'M48',
    'METRIC,TZ',
    'T01C0.3000',
    '%',
    'T01',
    drillHits,
    'M30',
  ].join('\n');

  const goodZip = path.join(tmpDir, 'good_gerber.zip');
  fs.writeFileSync(
    goodZip,
    makeSyntheticZipBuffer([
      { name: 'Gerber_BoardOutlineLayer.GKO', data: gko },
      { name: 'Gerber_TopLayer.GTL', data: 'G04 top*\nM02*\n' },
      { name: 'Gerber_BottomLayer.GBL', data: 'G04 bottom*\nM02*\n' },
      { name: 'Gerber_TopSolderMaskLayer.GTS', data: 'G04 top mask*\nM02*\n' },
      { name: 'Gerber_BottomSolderMaskLayer.GBS', data: 'G04 bottom mask*\nM02*\n' },
      { name: 'Drill_PTH_Through.DRL', data: drl },
    ]),
  );

  const passRes = runGerberConsistencyGate(case02Dir, goodZip);
  assert.equal(passRes.passed, true, `Expected Gerber gate PASS, got ${JSON.stringify(passRes.checks)}`);

  // Mismatched Gerber: wrong outline, missing bottom mask, extra drill hit
  const badZip = path.join(tmpDir, 'bad_gerber.zip');
  fs.writeFileSync(
    badZip,
    makeSyntheticZipBuffer([
      { name: 'Gerber_BoardOutlineLayer.GKO', data: gko.replace(String(wU), String(wU + 50000)) },
      { name: 'Gerber_TopLayer.GTL', data: 'G04 top*\nM02*\n' },
      { name: 'Gerber_BottomLayer.GBL', data: 'G04 bottom*\nM02*\n' },
      { name: 'Gerber_TopSolderMaskLayer.GTS', data: 'G04 top mask*\nM02*\n' },
      { name: 'Drill_PTH_Through.DRL', data: `${drl.replace('M30', 'X9999Y9999\nM30')}` },
    ]),
  );
  const failRes = runGerberConsistencyGate(case02Dir, badZip);
  assert.equal(failRes.passed, false);
  assert.equal(failRes.checks.find((c) => c.name === 'fabrication_layers')?.passed, false);
  assert.equal(failRes.checks.find((c) => c.name === 'board_outline_dimensions')?.passed, false);
  assert.equal(failRes.checks.find((c) => c.name === 'pth_drill_hole_count')?.passed, false);
});

test('Zero-dependency PDF reader extracts specs + page-cited layout guidelines and blocks fabrication when absent', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-pdf-read-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Valid multi-page FlateDecode PDF with electrical specs on Page 1 & Layout Guidelines on Page 2
  const pdfWithLayout = path.join(tmpDir, 'sy8089_sample.pdf');
  fs.writeFileSync(
    pdfWithLayout,
    makeCompressedPdfBuffer([
      'TPS54302 Synchronous Step-Down Converter SLVSD12B\nRecommended Operating Conditions: Input Voltage Range 4.5V to 28V\nInternal Voltage Reference Vref = 0.596V',
      '10.1 PCB Layout Guidelines\n1. Keep the input decoupling capacitor within 2.5 mm of VIN and GND pins.\n2. Keep SW node copper area <= 100 mm2 to minimize EMI.\n3. Route FB trace away from the inductor and SW copper polygon; place 4 thermal vias.',
    ]),
  );

  const pdfParsed = extractPdfPagesText(pdfWithLayout);
  assert.equal(pdfParsed.pageCount, 2);
  assert.equal(pdfParsed.docCode, 'SLVSD12B');
  const dsOut = extractDatasheetConstraintsFromFile(pdfWithLayout, 'TPS54302');
  assert.equal(dsOut.format, 'pdf');
  assert.ok(dsOut.electricalSpec);
  assert.equal(dsOut.electricalSpec.vinMaxV, 28);
  assert.equal(dsOut.electricalSpec.vrefV, 0.596);
  assert.equal(dsOut.layoutGuidelines.status, 'ok');
  assert.deepEqual(dsOut.layoutGuidelines.sourcePages, [2]);
  assert.ok(dsOut.layoutGuidelines.guidelines.length >= 2);

  // 2. Datasheet PDF WITHOUT a layout guidelines section must strictly return blocked (no hallucination)
  const pdfNoLayout = path.join(tmpDir, 'drv8313_nolayout.pdf');
  fs.writeFileSync(
    pdfNoLayout,
    makeCompressedPdfBuffer([
      'Motor Driver Datasheet DS-991\nOperating Supply Voltage 8V to 60V.',
      'Mechanical Package Information: HTSSOP-28 dimensions 9.7 mm x 4.4 mm.',
    ]),
  );
  const blockedOut = extractDatasheetConstraintsFromFile(pdfNoLayout, 'DRV8313');
  assert.equal(blockedOut.layoutGuidelines.status, 'blocked');
  assert.equal(blockedOut.layoutGuidelines.guidelines.length, 0);

  // 3. Direct pages check
  const emptyCheck = extractLayoutGuidelinesFromPages([{ pageNumber: 1, text: '' }], 'EMPTY');
  assert.equal(emptyCheck.status, 'blocked');
});

test('Gate 3 rebuilds copper pours fault-tolerantly before DRC and progressive SKILL/references/installers stay intact', () => {
  // 1. Throwing rebuildAllCopperRegions() must NOT fail Gate 3 when pcb_Drc.check returns true
  const case04 = path.join(REPO_ROOT, 'examples', '04_clean_reference_board');
  let repourCalls = 0;
  const mockRunnerThrowRepour = {
    formatValidate: () => ({ ok: true, value: { ok: true, summary: { error: 0 } } }),
    invoke: (_sid, code) => {
      assert.ok(code.includes('rebuildAllCopperRegions'), 'Gate 3 must invoke rebuildAllCopperRegions');
      repourCalls++;
      return {
        ok: true,
        value: {
          schItems: [],
          repourOk: false,
          repourError: 'Simulated BETA pour issue',
          pcbPassed: true,
          pcbViolations: [],
          unroutedCount: 0,
          netlistSelfDiffCount: 0,
        },
      };
    },
  };
  const res = runFiveGateVerification(mockRunnerThrowRepour, 'sid-mock', case04);
  assert.equal(repourCalls, 1);
  assert.equal(res.gates.pcbDrc.passed, true);
  assert.equal(res.gates.pcbDrc.repourOk, false);
  assert.equal(res.gates.allPassed, true);

  // 2. Verify progressive SKILL.md, 5 references/*.md, and cross-platform install scripts
  const skillMd = fs.readFileSync(path.join(REPO_ROOT, 'SKILL.md'), 'utf8');
  assert.ok(skillMd.includes('references/pcb_craft_and_jlc_dfm.md'));
  assert.ok(skillMd.includes('P0'));
  for (const refName of [
    'power_and_stackup.md',
    'interfaces_and_esd.md',
    'pcb_craft_and_jlc_dfm.md',
    'high_speed_rf_analog.md',
    'cli_and_extension_ops.md',
  ]) {
    const p = path.join(REPO_ROOT, 'references', refName);
    assert.ok(fs.existsSync(p) && fs.statSync(p).size > 200, `Missing/empty reference: ${refName}`);
  }
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'scripts', 'install-skill.ps1')));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'scripts', 'install-skill.sh')));
});
