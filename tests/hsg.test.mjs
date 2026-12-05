import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildHardwareSemanticGraph,
  buildHsgFromFiles,
  exportSimplifiedNetlistMap,
  getNetTraceWidthStats,
  getPadDistance,
} from '../src/parser/index.ts';

const refBoardDir = path.resolve(import.meta.dirname, '../examples/04_clean_reference_board');
const expectedNetlistPath = path.join(refBoardDir, 'reference/expected_netlist.json');

test('BREATH-555 HSG achieves 100% pin-level netlist equivalence against official JLCEDA Pro netlist', () => {
  const hsg = buildHardwareSemanticGraph(refBoardDir);
  const expectedRaw = JSON.parse(fs.readFileSync(expectedNetlistPath, 'utf8'));
  const expectedComps = expectedRaw.components;

  assert.equal(hsg.projectName, 'BREATH-555 呼吸灯');
  assert.equal(hsg.summary.componentCount, 25);
  assert.equal(hsg.summary.netCount, 19);
  assert.equal(hsg.summary.noConnectPinCount, 7);
  assert.equal(hsg.summary.floatingPinCount, 0);
  assert.equal(hsg.discrepancies.netNameConflicts.length, 0);
  assert.ok(hsg.buildDurationMs < 2000, `HSG build too slow: ${hsg.buildDurationMs} ms`);

  const simplified = exportSimplifiedNetlistMap(hsg);
  assert.deepEqual(
    Object.keys(simplified).sort(),
    Object.keys(expectedComps).sort(),
    'Component uniqueIds must match official netlist',
  );

  let checkedPins = 0;
  for (const [uid, expComp] of Object.entries(expectedComps)) {
    const actual = simplified[uid];
    assert.ok(actual, `Missing component ${uid} in HSG`);
    assert.equal(actual.designator, expComp.props.Designator);

    const expPins = expComp.pinInfoMap;
    assert.deepEqual(
      Object.keys(actual.pins).sort(),
      Object.keys(expPins).sort(),
      `Pin numbers mismatch on ${actual.designator} (${uid})`,
    );

    for (const [pinNum, expPin] of Object.entries(expPins)) {
      checkedPins++;
      assert.equal(
        actual.pins[pinNum],
        expPin.net,
        `Net mismatch on ${actual.designator}.${pinNum} (${uid}): expected "${expPin.net}", got "${actual.pins[pinNum]}"`,
      );
    }
  }

  assert.equal(checkedPins, 79); // 72 connected pins + 7 NO_CONNECT pins
});

test('BREATH-555 HSG reconstructs rotated PCB pad coordinates, outline, and trace stats', () => {
  const hsg = buildHardwareSemanticGraph(refBoardDir);

  assert.equal(hsg.discrepancies.missingInPcb.length, 0);
  assert.equal(hsg.discrepancies.extraInPcb.length, 0);
  assert.equal(hsg.discrepancies.padNetMismatches.length, 0);
  assert.equal(hsg.summary.pcbTrackCount, 153);
  assert.equal(hsg.summary.pcbViaCount, 1);
  assert.equal(hsg.summary.pcbPourCount, 1);

  assert.equal(hsg.boardOutlines.length, 1);
  const outline = hsg.boardOutlines[0];
  assert.equal(outline.widthMil, 1772);
  assert.equal(outline.heightMil, 1181);
  assert.ok(Math.abs(outline.widthMm - 45.0088) < 0.02);
  assert.ok(Math.abs(outline.heightMm - 29.9974) < 0.02);

  // J1 is rotated 270 deg at (185, -590) mil
  const j1 = hsg.componentsByDesignator.J1;
  assert.ok(j1?.pcb);
  assert.equal(j1.pcb.angle, 270);
  const j1A5 = j1.pcb.pads.find((p) => p.padNumber === 'A5');
  const j1B5 = j1.pcb.pads.find((p) => p.padNumber === 'B5');
  assert.ok(j1A5 && j1B5);
  assert.equal(j1A5.net, 'CC1');
  assert.equal(j1B5.net, 'CC2');
  assert.ok(Math.abs(j1A5.xMil - 282.405) < 0.02);
  assert.ok(Math.abs(j1A5.yMil - -540.79) < 0.02);
  assert.ok(Math.abs(j1B5.xMil - 282.405) < 0.02);
  assert.ok(Math.abs(j1B5.yMil - -658.9) < 0.02);

  // R4 is rotated 90 deg at (520, -290) mil
  const r4 = hsg.componentsByDesignator.R4;
  assert.ok(r4?.pcb);
  const r4p1 = r4.pcb.pads.find((p) => p.padNumber === '1');
  const r4p2 = r4.pcb.pads.find((p) => p.padNumber === '2');
  assert.ok(r4p1 && r4p2);
  assert.equal(r4p1.net, 'CHRG_N');
  assert.equal(r4p2.net, 'CHRG_K');
  assert.ok(Math.abs(r4p2.xMil - 520) < 0.1);
  assert.ok(Math.abs(r4p2.yMil - -260.34) < 0.1);
  assert.ok(Math.abs(r4p1.xMil - 520) < 0.1);
  assert.ok(Math.abs(r4p1.yMil - -319.66) < 0.1);

  // Decoupling cap C3 placement proximity to U2 VCC pin 8
  const u2ToC3 = getPadDistance(
    hsg,
    { designator: 'U2', padNumber: '8' },
    { designator: 'C3', padNumber: '1' },
  );
  assert.ok(u2ToC3, 'Distance between U2.8 and C3.1 should resolve');
  assert.ok(u2ToC3.distanceMm > 0 && u2ToC3.distanceMm < 6, `Unexpected U2.8-C3.1 distance: ${u2ToC3.distanceMm} mm`);

  const vbusStats = getNetTraceWidthStats(hsg, 'VBUS');
  assert.ok(vbusStats);
  assert.ok(vbusStats.segmentCount > 10);
  assert.equal(vbusStats.minWidthMil, 10);
  assert.equal(vbusStats.maxWidthMil, 10);
  assert.equal(vbusStats.minWidthMm, 0.254);

  const gndStats = getNetTraceWidthStats(hsg, 'GND');
  assert.ok(gndStats);
  assert.equal(gndStats.hasCopperPour, true);
  assert.ok(gndStats.layersUsed.includes(1) && gndStats.layersUsed.includes(2));
});

test('HSG handles rotation/mirror, T-junctions, crossing wires, NETFLAG, synthetic nets, and Bottom PCB flip', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-hsg-synth-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const symPartUuid = '1111111111111111';
  const symFlagUuid = '2222222222222222';
  const fpUuid = '3333333333333333';

  const row = (h, p) => `${JSON.stringify(h)}||${p === null ? '' : JSON.stringify(p)}|`;

  const schLines = [
    // Two-pin resistor symbol: pin 1 at (-20, 0), pin 2 at (20, 0)
    row({ type: 'DOCHEAD', ticket: 1 }, { docType: 'SYMBOL', uuid: symPartUuid }),
    row({ type: 'META', ticket: 2, id: 'META' }, { title: 'RES', docType: 2 }),
    row({ type: 'PART', ticket: 3, id: 'RES.1' }, { title: 'RES.1' }),
    row({ type: 'PIN', ticket: 4, id: 'p1' }, { partId: 'RES.1', x: -20, y: 0, length: 10, rotation: 0 }),
    row({ type: 'ATTR', ticket: 5, id: 'a1' }, { parentId: 'p1', key: 'Pin Number', value: '1' }),
    row({ type: 'ATTR', ticket: 6, id: 'a2' }, { parentId: 'p1', key: 'Pin Name', value: '1' }),
    row({ type: 'PIN', ticket: 7, id: 'p2' }, { partId: 'RES.1', x: 20, y: 0, length: 10, rotation: 180 }),
    row({ type: 'ATTR', ticket: 8, id: 'a3' }, { parentId: 'p2', key: 'Pin Number', value: '2' }),
    row({ type: 'ATTR', ticket: 9, id: 'a4' }, { parentId: 'p2', key: 'Pin Name', value: '2' }),

    // Power NETFLAG symbol (docType: 18): pin at (0, 0)
    row({ type: 'DOCHEAD', ticket: 10 }, { docType: 'SYMBOL', uuid: symFlagUuid }),
    row({ type: 'META', ticket: 11, id: 'META' }, { title: '+3V3', docType: 18 }),
    row({ type: 'PART', ticket: 12, id: 'FLAG.1' }, { title: 'FLAG.1' }),
    row({ type: 'PIN', ticket: 13, id: 'fp1' }, { partId: 'FLAG.1', x: 0, y: 0, length: 10, rotation: 90 }),
    row({ type: 'ATTR', ticket: 14, id: 'fa1' }, { parentId: 'fp1', key: 'Pin Number', value: '1' }),

    // Schematic page
    row({ type: 'DOCHEAD', ticket: 20 }, { docType: 'SCH_PAGE', uuid: '4444444444444444' }),
    row({ type: 'META', ticket: 21, id: 'META' }, { title: 'SynthPage' }),

    // R1 rotated 90 deg at (100, 100): pin1 -> (100, 80), pin2 -> (100, 120)
    row({ type: 'COMPONENT', ticket: 22, id: 'c1' }, { partId: 'RES.1', x: 100, y: 100, rotation: 90, isMirror: false }),
    row({ type: 'ATTR', ticket: 23, id: 'c1a1' }, { parentId: 'c1', key: 'Symbol', value: symPartUuid }),
    row({ type: 'ATTR', ticket: 24, id: 'c1a2' }, { parentId: 'c1', key: 'Designator', value: 'R1' }),
    row({ type: 'ATTR', ticket: 25, id: 'c1a3' }, { parentId: 'c1', key: 'Unique ID', value: 'gge1' }),

    // R2 rotated 180 deg + mirrored at (200, 120):
    // pin1 (-20,0) -> mirror (20,0) -> rot 180 (-20,0) -> world (180, 120)
    // pin2 (20,0)  -> mirror (-20,0) -> rot 180 (20,0) -> world (220, 120)
    row({ type: 'COMPONENT', ticket: 26, id: 'c2' }, { partId: 'RES.1', x: 200, y: 120, rotation: 180, isMirror: true }),
    row({ type: 'ATTR', ticket: 27, id: 'c2a1' }, { parentId: 'c2', key: 'Symbol', value: symPartUuid }),
    row({ type: 'ATTR', ticket: 28, id: 'c2a2' }, { parentId: 'c2', key: 'Designator', value: 'R2' }),
    row({ type: 'ATTR', ticket: 29, id: 'c2a3' }, { parentId: 'c2', key: 'Unique ID', value: 'gge2' }),

    // R3 at (300, 150) rotation 0: pin1 -> (280, 150), pin2 -> (320, 150) (pin2 intentionally floating)
    row({ type: 'COMPONENT', ticket: 30, id: 'c3' }, { partId: 'RES.1', x: 300, y: 150, rotation: 0, isMirror: false }),
    row({ type: 'ATTR', ticket: 31, id: 'c3a1' }, { parentId: 'c3', key: 'Symbol', value: symPartUuid }),
    row({ type: 'ATTR', ticket: 32, id: 'c3a2' }, { parentId: 'c3', key: 'Designator', value: 'R3' }),
    row({ type: 'ATTR', ticket: 33, id: 'c3a3' }, { parentId: 'c3', key: 'Unique ID', value: 'gge3' }),

    // +3V3 NETFLAG placed at (140, 120) (midpoint of wire w1 from (100, 120) to (180, 120))
    row({ type: 'COMPONENT', ticket: 34, id: 'nf1' }, { partId: 'FLAG.1', x: 140, y: 120, rotation: 0, isMirror: false }),
    row({ type: 'ATTR', ticket: 35, id: 'nf1a1' }, { parentId: 'nf1', key: 'Symbol', value: symFlagUuid }),
    row({ type: 'ATTR', ticket: 36, id: 'nf1a2' }, { parentId: 'nf1', key: 'Global Net Name', value: '+3V3' }),

    // Wire w1 connecting R1.2 (100,120) to R2.1 (180,120) without ATTR NET; T-junction at (140,120) gives +3V3!
    row({ type: 'WIRE', ticket: 37, id: 'w1' }, {}),
    row({ type: 'LINE', ticket: 38, id: 'l1' }, { lineGroup: 'w1', startX: 100, startY: 120, endX: 180, endY: 120 }),

    // Orthogonal wire crossing test:
    // Horizontal unnamed wire from R2.2 (220,120) to (300,120)
    // Vertical wire from (260, 80) to (260, 150) — crosses (260, 120) WITHOUT any endpoint there, and connects to R3.1 via horizontal stub
    row({ type: 'WIRE', ticket: 39, id: 'w2' }, {}),
    row({ type: 'LINE', ticket: 40, id: 'l2' }, { lineGroup: 'w2', startX: 220, startY: 120, endX: 300, endY: 120 }),
    row({ type: 'WIRE', ticket: 41, id: 'w3' }, {}),
    row({ type: 'LINE', ticket: 42, id: 'l3' }, { lineGroup: 'w3', startX: 260, startY: 80, endX: 260, endY: 150 }),
    row({ type: 'LINE', ticket: 43, id: 'l4' }, { lineGroup: 'w3', startX: 260, startY: 150, endX: 280, endY: 150 }),
    row({ type: 'ATTR', ticket: 44, id: 'w3net' }, { parentId: 'w3', key: 'NET', value: 'SIG_CROSS' }),

    // Wire w4 on R1.1 (100, 80) to (50, 80) unnamed -> synthetic $NET_R1_1
    row({ type: 'WIRE', ticket: 45, id: 'w4' }, {}),
    row({ type: 'LINE', ticket: 46, id: 'l5' }, { lineGroup: 'w4', startX: 100, startY: 80, endX: 50, endY: 80 }),
  ];

  const pcbLines = [
    row({ type: 'DOCHEAD', ticket: 1 }, { docType: 'FOOTPRINT', uuid: fpUuid }),
    row({ type: 'META', ticket: 2, id: 'META' }, { title: 'FP_RES' }),
    row({ type: 'PAD', ticket: 3, id: 'pad1' }, { layerId: 1, num: '1', centerX: -30, centerY: 0, plated: true, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    row({ type: 'PAD', ticket: 4, id: 'pad2' }, { layerId: 1, num: '2', centerX: 30, centerY: 0, plated: true, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),

    row({ type: 'DOCHEAD', ticket: 10 }, { docType: 'PCB', uuid: '5555555555555555' }),
    // Bottom layer (layerId: 2) component at (500, -300), angle 90:
    // pad1 (-30,0) -> mirrorX (30,0) -> rot 90 (0, 30) -> (500, -270)
    // pad2 (30,0)  -> mirrorX (-30,0) -> rot 90 (0, -30) -> (500, -330)
    row({ type: 'COMPONENT', ticket: 11, id: 'pcbR1' }, { layerId: 2, x: 500, y: -300, angle: 90, attrs: { 'Unique ID': 'gge1' } }),
    row({ type: 'ATTR', ticket: 12, id: 'pa1' }, { parentId: 'pcbR1', key: 'Designator', value: 'R1' }),
    row({ type: 'ATTR', ticket: 13, id: 'pa2' }, { parentId: 'pcbR1', key: 'Footprint', value: fpUuid }),
    row({ type: 'PAD_NET', ticket: 14, id: '["PAD_NET","pcbR1","1","pad1"]' }, { padNet: '$NET_R1_1' }),
    row({ type: 'PAD_NET', ticket: 15, id: '["PAD_NET","pcbR1","2","pad2"]' }, { padNet: '+3V3' }),
  ];

  const schFile = path.join(tmpDir, 'test.esch2');
  const pcbFile = path.join(tmpDir, 'test.epcb2');
  fs.writeFileSync(schFile, schLines.join('\n'), 'utf8');
  fs.writeFileSync(pcbFile, pcbLines.join('\n'), 'utf8');

  const hsg = buildHsgFromFiles({ schFiles: [schFile], pcbFile, projectName: 'SynthTest' });

  const r1 = hsg.componentsByDesignator.R1;
  const r2 = hsg.componentsByDesignator.R2;
  const r3 = hsg.componentsByDesignator.R3;
  assert.ok(r1?.schematic && r2?.schematic && r3?.schematic);

  // T-junction NETFLAG + mirror + rotation check
  assert.equal(r1.schematic.pins.find((p) => p.pinNumber === '2')?.net, '+3V3');
  assert.equal(r2.schematic.pins.find((p) => p.pinNumber === '1')?.net, '+3V3');
  assert.equal(r1.schematic.pins.find((p) => p.pinNumber === '1')?.net, '$NET_R1_1');

  // Crossing wires without shared vertex must NOT short together
  const r2Pin2Net = r2.schematic.pins.find((p) => p.pinNumber === '2')?.net;
  const r3Pin1Net = r3.schematic.pins.find((p) => p.pinNumber === '1')?.net;
  assert.equal(r2Pin2Net, '$NET_R2_2');
  assert.equal(r3Pin1Net, 'SIG_CROSS');
  assert.notEqual(r2Pin2Net, r3Pin1Net);

  // Floating pin detection
  assert.equal(hsg.discrepancies.floatingPins.length, 1);
  assert.equal(hsg.discrepancies.floatingPins[0].designator, 'R3');
  assert.equal(hsg.discrepancies.floatingPins[0].pinNumber, '2');

  // Bottom-layer PCB pad mirror + rotation check
  assert.ok(r1.pcb);
  const pcbPad1 = r1.pcb.pads.find((p) => p.padNumber === '1');
  const pcbPad2 = r1.pcb.pads.find((p) => p.padNumber === '2');
  assert.ok(pcbPad1 && pcbPad2);
  assert.equal(pcbPad1.layerId, 2);
  assert.equal(pcbPad1.xMil, 500);
  assert.equal(pcbPad1.yMil, -270);
  assert.equal(pcbPad2.xMil, 500);
  assert.equal(pcbPad2.yMil, -330);
});
