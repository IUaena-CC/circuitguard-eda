import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildSnippet,
  comparePinNetPairs,
  EXPECTED_PROJECTS,
  inspectSchematicBoundaryMetadata,
  isUnnamedProtelNetName,
  parseProtel2Netlist,
  sanitizeExportText,
} from '../scripts/measure-m1.mjs';

function makeHsg(components, extra = {}) {
  return {
    summary: {
      componentCount: components.length,
      netCount: extra.netCount ?? 0,
    },
    components,
    netList: extra.netList ?? [],
    discrepancies: extra.discrepancies ?? {
      missingInPcb: [],
      extraInPcb: [],
      padNetMismatches: [],
      netNameConflicts: [],
      floatingPins: [],
    },
  };
}

test('parseProtel2Netlist parses JLCEDA Pro Protel2 header and key/value component blocks', () => {
  const raw = [
    '\uFEFFPROTEL NETLIST 2.0',
    '[',
    'DESIGNATOR',
    'J1',
    'FOOTPRINT',
    'CONN-TH_B2B-PH-K-S',
    'PARTTYPE',
    'B2B-PH-K-S',
    'Channel ID',
    '',
    'Unique ID',
    'gge1',
    'EmptyLastProp',
    '',
    '',
    '*',
    ']',
    '[',
    'DESIGNATOR',
    'U1-A',
    'FOOTPRINT',
    'SOIC-8',
    'PARTTYPE',
    'AMP',
    'Unique ID',
    'gge2',
    '',
    '*',
    ']',
    '(',
    'VCC_3V3 ',
    'J1-1 B2B-PH-K-S-1 Passive ',
    'U1-A-3 AMP-IN+ Input   ',
    ')',
    '(',
    '$1N42',
    'J1-2 B2B-PH-K-S-2 Passive',
    ')',
    '',
  ].join('\r\n');

  const parsed = parseProtel2Netlist(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.header, 'PROTEL NETLIST 2.0');
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.unparsedLines.length, 0);
  assert.equal(parsed.components.length, 2);
  assert.equal(parsed.components[0].blockStyle, 'key_value');
  assert.equal(parsed.components[0].designator, 'J1');
  assert.equal(parsed.components[0].footprint, 'CONN-TH_B2B-PH-K-S');
  assert.equal(parsed.components[0].partType, 'B2B-PH-K-S');
  assert.equal(parsed.components[0].uniqueId, 'gge1');
  assert.equal(parsed.components[0].fields['Channel ID'], '');
  assert.equal(parsed.components[0].fields.EmptyLastProp, '');
  assert.equal(parsed.pinToNet.get('J1.1'), 'VCC_3V3');
  assert.equal(parsed.pinToNet.get('U1-A.3'), 'VCC_3V3');
  assert.equal(parsed.pinToNet.get('J1.2'), '$1N42');
  assert.equal(parsed.nets[0].pins[1].partTypePinName, 'AMP-IN+');
  assert.equal(parsed.nets[0].pins[1].pinType, 'Input');
  assert.equal(parsed.nets[0].pins[1].splitStrategy, 'component_match');
  assert.deepEqual(parsed.unnamedNets, ['$1N42']);
});

test('parseProtel2Netlist parses compact positional Protel2 blocks with BOM, CRLF, and extra fields', () => {
  const raw = [
    '\uFEFF[',
    'R1',
    'R0603',
    '10k',
    'RES_EXTRA',
    ']',
    '[',
    'U10',
    'QFN-16',
    'MCU',
    ']',
    '[',
    'U1-A',
    'SOIC-8',
    'AMP',
    ']',
    '(',
    'VCC_3V3',
    'R1-1 RES-1 Passive',
    'U10-12 MCU-VDD Power',
    'U1-A-3 AMP-IN+ Input',
    ')',
    '(',
    '$1N42',
    'R1-2 RES-2 Passive',
    ')',
    '',
  ].join('\r\n');

  const parsed = parseProtel2Netlist(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.unparsedLines.length, 0);
  assert.equal(parsed.components.length, 3);
  assert.equal(parsed.components[0].blockStyle, 'positional');
  assert.deepEqual(parsed.components[0].extraFields, ['RES_EXTRA']);
  assert.equal(parsed.nets.length, 2);
  assert.equal(parsed.stats.pinAssignmentCount, 4);
  assert.equal(parsed.stats.uniquePinCount, 4);
  assert.deepEqual(parsed.unnamedNets, ['$1N42']);

  assert.equal(parsed.pinToNet.get('R1.1'), 'VCC_3V3');
  assert.equal(parsed.pinToNet.get('U10.12'), 'VCC_3V3');
  assert.equal(parsed.pinToNet.get('U1-A.3'), 'VCC_3V3');
  assert.equal(parsed.pinToNet.get('R1.2'), '$1N42');
  assert.equal(parsed.nets[0].pins[2].splitStrategy, 'component_match');
  assert.equal(parsed.nets[0].pins[2].partTypePinName, 'AMP-IN+');
  assert.equal(parsed.nets[0].pins[2].pinType, 'Input');
});

test('parseProtel2Netlist rejects odd key/value component block and trailing text after star terminator', () => {
  const raw = [
    'PROTEL NETLIST 2.0',
    '[',
    'DESIGNATOR',
    'R1',
    'DANGLING_KEY',
    '*',
    'STRAY_AFTER_STAR',
    ']',
    'PROTEL NETLIST 2.0',
  ].join('\n');

  const parsed = parseProtel2Netlist(raw);
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.some((e) => e.includes('odd number of key/value lines')));
  assert.ok(parsed.unparsedLines.some((u) => u.text === 'DANGLING_KEY'));
  assert.ok(parsed.unparsedLines.some((u) => u.text === 'STRAY_AFTER_STAR'));
  assert.ok(parsed.unparsedLines.some((u) => u.context === 'top_level' && u.text === 'PROTEL NETLIST 2.0'));
});

test('parseProtel2Netlist flags duplicate components, duplicate pins, and ambiguous hyphens', () => {
  const raw = [
    '[',
    'R1',
    'R0603',
    '10k',
    ']',
    '[',
    'R1',
    'R0603',
    '10k',
    ']',
    '(',
    'GND',
    'R1-1 RES 1 Passive',
    'R1-1 RES 1 Passive',
    'X-1-2 UNK P Passive',
    ')',
    '(',
    'VCC',
    'R1-1 RES 1 Passive',
    ')',
  ].join('\n');

  const parsed = parseProtel2Netlist(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.duplicatePinAssignments.length, 1);
  assert.equal(parsed.duplicatePinAssignments[0].pinKey, 'R1.1');
  assert.equal(parsed.duplicatePinAssignments[0].occurrences, 3);
  assert.deepEqual(parsed.duplicatePinAssignments[0].nets, ['GND', 'VCC']);
  assert.ok(parsed.warnings.some((w) => w.includes('Duplicate component block')));
  assert.ok(parsed.warnings.some((w) => w.includes('Ambiguous hyphenated pin token')));
  assert.ok(parsed.warnings.some((w) => w.includes('multiple Protel2 nets')));
  assert.equal(parsed.nets[0].pins[2].designator, 'X-1');
  assert.equal(parsed.nets[0].pins[2].pinNumber, '2');
  assert.equal(parsed.nets[0].pins[2].splitStrategy, 'last_dash_fallback');
});

test('parseProtel2Netlist rejects malformed structures and preserves unparsed lines', () => {
  assert.equal(parseProtel2Netlist(null).ok, false);
  assert.equal(parseProtel2Netlist('   \n  ').ok, false);

  const malformed = [
    'STRAY_HEADER',
    '[',
    ']',
    '(',
    'GND',
    'BADTOKEN NO_DASH 1 Passive',
    '[',
    ')',
    '[',
    'R1',
    'R0603',
  ].join('\n');

  const parsed = parseProtel2Netlist(malformed);
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.some((e) => e.includes('Empty component block')));
  assert.ok(parsed.errors.some((e) => e.includes('Unable to parse pin token')));
  assert.ok(parsed.errors.some((e) => e.includes('Unexpected block opener')));
  assert.ok(parsed.errors.some((e) => e.includes('Unclosed component block')));
  assert.ok(parsed.unparsedLines.some((u) => u.text === 'STRAY_HEADER'));
  assert.ok(parsed.unparsedLines.some((u) => u.text.includes('BADTOKEN')));
});

test('isUnnamedProtelNetName detects common auto-generated patterns without catching named rails', () => {
  assert.equal(isUnnamedProtelNetName('$1N23'), true);
  assert.equal(isUnnamedProtelNetName('$N5'), true);
  assert.equal(isUnnamedProtelNetName('$NET_R1_2'), true);
  assert.equal(isUnnamedProtelNetName('Net-(R1-Pad2)'), true);
  assert.equal(isUnnamedProtelNetName('Net-C1-1'), true);
  assert.equal(isUnnamedProtelNetName('GND'), false);
  assert.equal(isUnnamedProtelNetName('VCC_3V3'), false);
  assert.equal(isUnnamedProtelNetName('NET_ENABLE'), false);
});

test('comparePinNetPairs reports exact 100% match with NC pins documented explicitly', () => {
  const protel = parseProtel2Netlist([
    '[', 'R1', 'R0603', '10k', ']',
    '[', 'U1', 'SOIC-8', 'IC', ']',
    '(', 'VCC', 'R1-1 RES 1 P', 'U1-1 IC VDD P', ')',
    '(', 'GND', 'R1-2 RES 2 P', 'U1-2 IC GND P', ')',
  ].join('\n'));

  const hsg = makeHsg([
    {
      designator: 'R1',
      schematic: {
        pins: [
          { pinNumber: '1', pinName: '1', net: 'VCC', noConnect: false, floating: false },
          { pinNumber: '2', pinName: '2', net: 'GND', noConnect: false, floating: false },
        ],
      },
      pcb: {},
    },
    {
      designator: 'U1',
      schematic: {
        pins: [
          { pinNumber: '1', pinName: 'VDD', net: 'VCC', noConnect: false, floating: false },
          { pinNumber: '2', pinName: 'GND', net: 'GND', noConnect: false, floating: false },
          { pinNumber: '3', pinName: 'NC', net: '', noConnect: true, floating: false },
        ],
      },
      pcb: {},
    },
  ], { netCount: 2 });

  const cmp = comparePinNetPairs(protel, hsg);
  assert.equal(cmp.exactAllMatched, true);
  assert.deepEqual(cmp.metrics, {
    tp: 4,
    fp: 0,
    fn: 0,
    expectedCount: 4,
    actualCount: 4,
    precision: 1,
    recall: 1,
    f1: 1,
  });
  assert.equal(cmp.boundaries.noConnectPins.hsgCount, 1);
  assert.equal(cmp.boundaries.noConnectPins.absentFromProtelNetsCount, 1);
  assert.equal(cmp.boundaries.noConnectPins.connectedInProtelCount, 0);
  assert.equal(cmp.allPinsIncludingUnconnected.matchedPins, 5);
  assert.equal(cmp.allPinsIncludingUnconnected.totalPinsInUnion, 5);
});

test('comparePinNetPairs never hides NC, floating, duplicate, missing component, or net mismatches', () => {
  const protel = parseProtel2Netlist([
    '[', 'R1', 'R0603', '10k', ']',
    '[', 'R2', 'R0603', '10k', ']',
    '[', 'U1', 'SOIC-8', 'IC', ']',
    '(', 'VCC', 'R1-1 RES 1 P', 'R1-1 RES 1 P', 'U1-1 IC VDD P', 'U1-3 IC NC P', ')',
    '(', 'SIG', 'U1-4 IC IO P', 'R2-1 RES 1 P', ')',
  ].join('\n'));

  const hsg = makeHsg([
    {
      designator: 'R1',
      schematic: {
        pins: [
          { pinNumber: '1', net: 'VCC', noConnect: false, floating: false },
          { pinNumber: '2', net: 'EXTRA_NET', noConnect: false, floating: false },
        ],
      },
      pcb: {},
    },
    {
      designator: 'U1',
      schematic: {
        pins: [
          { pinNumber: '1', net: 'WRONG_NET', noConnect: false, floating: false },
          { pinNumber: '3', net: '', noConnect: true, floating: false },
          { pinNumber: '4', net: '', noConnect: false, floating: true },
        ],
      },
      pcb: {},
    },
    {
      designator: 'PCB_ONLY1',
      schematic: null,
      pcb: {},
    },
    {
      designator: 'EXTRA_SCH1',
      schematic: {
        pins: [
          { pinNumber: '1', net: 'ORPHAN', noConnect: false, floating: false },
        ],
      },
      pcb: null,
    },
  ], { netCount: 4 });

  const cmp = comparePinNetPairs(protel, hsg);
  assert.equal(cmp.exactAllMatched, false);
  assert.deepEqual(cmp.components.missingInHsg, ['R2']);
  assert.deepEqual(cmp.components.extraInHsg, ['EXTRA_SCH1']);
  assert.deepEqual(cmp.components.hsgPcbOnly, ['PCB_ONLY1']);

  assert.equal(cmp.metrics.tp, 1); // R1.1 -> VCC matched once
  assert.equal(cmp.metrics.expectedCount, 6);
  assert.equal(cmp.metrics.actualCount, 4);
  assert.equal(cmp.metrics.fn, 5);
  assert.equal(cmp.metrics.fp, 3);

  const fnReasons = new Map(cmp.diffs.falseNegatives.map((d) => [d.pinKey, d.reason]));
  assert.equal(fnReasons.get('R1.1'), 'duplicate_count_mismatch');
  assert.equal(fnReasons.get('U1.1'), 'net_mismatch');
  assert.equal(fnReasons.get('U1.3'), 'hsg_marked_nc_but_connected_in_protel');
  assert.equal(fnReasons.get('U1.4'), 'hsg_marked_floating_but_connected_in_protel');
  assert.equal(fnReasons.get('R2.1'), 'missing_in_hsg_pin');

  const fpReasons = new Map(cmp.diffs.falsePositives.map((d) => [d.pinKey, d.reason]));
  assert.equal(fpReasons.get('R1.2'), 'hsg_connected_but_absent_from_protel_nets');
  assert.equal(fpReasons.get('U1.1'), 'net_mismatch');
  assert.equal(fpReasons.get('EXTRA_SCH1.1'), 'component_missing_in_protel_blocks');
});

test('comparePinNetPairs separates unnamed-net bijection diagnostic and never remaps named nets', () => {
  const protel = parseProtel2Netlist([
    '[', 'R1', 'R0603', '10k', ']',
    '[', 'C1', 'C0603', '100nF', ']',
    '(', '$1N1', 'R1-1 RES 1 P', 'C1-1 CAP 1 P', ')',
    '(', 'VCC', 'R1-2 RES 2 P', ')',
  ].join('\n'));

  const hsg = makeHsg([
    {
      designator: 'R1',
      schematic: {
        pins: [
          { pinNumber: '1', net: '$NET_C1_1', noConnect: false, floating: false },
          { pinNumber: '2', net: 'VDD', noConnect: false, floating: false },
        ],
      },
      pcb: {},
    },
    {
      designator: 'C1',
      schematic: {
        pins: [
          { pinNumber: '1', net: '$NET_C1_1', noConnect: false, floating: false },
        ],
      },
      pcb: {},
    },
  ], { netCount: 2 });

  const cmp = comparePinNetPairs(protel, hsg);
  assert.equal(cmp.exactAllMatched, false);
  // Primary metrics stay strict: 0/3 matched.
  assert.equal(cmp.metrics.tp, 0);
  assert.equal(cmp.metrics.precision, 0);
  assert.equal(cmp.metrics.recall, 0);

  // Secondary diagnostic bijects ONLY $1N1 <-> $NET_C1_1; VCC vs VDD remains mismatched.
  const diag = cmp.boundaries.unnamedNets.bijectionDiagnostic;
  assert.equal(diag.matchedBijectionCount, 1);
  assert.equal(diag.matchedMappings[0].protelNet, '$1N1');
  assert.equal(diag.matchedMappings[0].hsgNet, '$NET_C1_1');
  assert.equal(diag.metrics.tp, 2);
  assert.equal(diag.metrics.fp, 1);
  assert.equal(diag.metrics.fn, 1);
});

test('comparePinNetPairs detects duplicate schematic pins in HSG', () => {
  const protel = parseProtel2Netlist([
    '[', 'U1', 'SOIC-8', 'IC', ']',
    '(', 'VCC', 'U1-1 IC VDD P', ')',
  ].join('\n'));

  const hsg = makeHsg([
    {
      designator: 'U1',
      schematic: {
        pins: [
          { pinNumber: '1', net: 'VCC', noConnect: false, floating: false },
          { pinNumber: '1', net: 'VCC', noConnect: false, floating: false },
        ],
      },
      pcb: {},
    },
  ], { netCount: 1 });

  const cmp = comparePinNetPairs(protel, hsg);
  assert.equal(cmp.exactAllMatched, false);
  assert.equal(cmp.boundaries.duplicates.hsgDuplicatePins.length, 1);
  assert.equal(cmp.metrics.fp, 1);
  assert.equal(cmp.diffs.falsePositives[0].reason, 'duplicate_count_mismatch');
});

test('sanitizeExportText redacts local user paths and emails without mutating netlist tokens', () => {
  const home = os.homedir();
  const sample = [
    '(',
    'VCC_3V3',
    'R1-1 RES 1 Passive',
    ')',
    `path=${home}\\project\\test.eprj3`,
    ['unix=', 'home', 'alice', 'work', 'board.eprj3'].join('/'),
    ['win=C:', 'Users', 'bob', 'Desktop', 'a.net'].join('/'),
    'contact=dev@example.com',
  ].join('\n');

  const clean = sanitizeExportText(sample, ['D:\\secret\\proj']);
  assert.ok(clean.includes('VCC_3V3'));
  assert.ok(clean.includes('R1-1 RES 1 Passive'));
  assert.ok(!clean.includes(home));
  assert.ok(!clean.includes('alice'));
  assert.ok(!clean.includes('bob'));
  assert.ok(!clean.includes('dev@example.com'));
  assert.ok(clean.includes('<USER_HOME>'));
  assert.ok(clean.includes('<REDACTED_EMAIL>'));
  assert.ok(sanitizeExportText('D:/secret/proj/a.eprj3', ['D:\\secret\\proj']).includes('<REDACTED_PATH>'));
});

test('buildSnippet captures focus line context windows beyond truncation limit', () => {
  const lines = Array.from({ length: 120 }, (_, i) => `L${i + 1}`);
  const snippet = buildSnippet(lines.join('\n'), 10, [50, 999]);
  assert.equal(snippet.lineCount, 120);
  assert.equal(snippet.truncated, true);
  assert.equal(snippet.preview.split('\n').length, 10);
  assert.equal(snippet.contextWindows.length, 1);
  assert.equal(snippet.contextWindows[0].focusLine, 50);
  assert.ok(snippet.contextWindows[0].text.includes('L50'));
});

test('EXPECTED_PROJECTS covers all 8 benchmark directories and metadata helper reads reference board and 05b frame', () => {
  const examplesDir = path.resolve(import.meta.dirname, '../examples');
  const actualDirs = fs
    .readdirSync(examplesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));
  assert.deepEqual([...EXPECTED_PROJECTS].sort((a, b) => a.localeCompare(b)), actualDirs);

  const meta04 = inspectSchematicBoundaryMetadata(path.join(examplesDir, '04_clean_reference_board'));
  assert.equal(meta04.sheetCount, 1);
  assert.equal(meta04.componentInstances, 25);
  assert.equal(meta04.virtualPowerFlagInstances, 0);
  assert.equal(meta04.drawingFrameInstances, 0);

  const meta05b = inspectSchematicBoundaryMetadata(path.join(examplesDir, '05b_unknown_part_offline'));
  assert.equal(meta05b.sheetCount, 1);
  assert.equal(meta05b.componentInstances, 4);
  assert.equal(meta05b.drawingFrameInstances, 1);
});

test('inspectSchematicBoundaryMetadata reports virtual power flags, net ports, frames, and multi-sheet count', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-m1-meta-'));
  try {
    const schDir = path.join(tmpRoot, 'sch', 'Schematic1');
    fs.mkdirSync(schDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'demo.eprj3'),
      JSON.stringify({
        name: 'demo',
        profile: {
          schematics: { s1: { name: 'Schematic1' } },
          sheets: {
            p1: { uuid: 'p1', title: 'P1', schematic_uuid: 's1', zIndex: 1 },
            p2: { uuid: 'p2', title: 'P2', schematic_uuid: 's1', zIndex: 2 },
          },
        },
      }),
      'utf8',
    );
    const p1 = [
      '{"type":"DOCHEAD","ticket":1}||{"docType":"SYMBOL","uuid":"sym_pwr"}|',
      '{"type":"META","ticket":2,"id":"META"}||{"docType":18,"title":"GND"}|',
      '{"type":"DOCHEAD","ticket":3}||{"docType":"SYMBOL","uuid":"sym_port"}|',
      '{"type":"META","ticket":4,"id":"META"}||{"docType":22,"title":"PORT"}|',
      '{"type":"DOCHEAD","ticket":5}||{"docType":"SYMBOL","uuid":"sym_frame"}|',
      '{"type":"META","ticket":6,"id":"META"}||{"docType":20,"title":"A4"}|',
      '{"type":"DOCHEAD","ticket":7}||{"docType":"SYMBOL","uuid":"sym_part"}|',
      '{"type":"META","ticket":8,"id":"META"}||{"docType":2,"title":"R"}|',
      '{"type":"DOCHEAD","ticket":9}||{"docType":"SCH_PAGE","uuid":"page1"}|',
      '{"type":"META","ticket":10,"id":"META"}||{"title":"P1"}|',
      '{"type":"COMPONENT","ticket":11,"id":"c1"}||{"x":0,"y":0}|',
      '{"type":"ATTR","ticket":12,"id":"a1"}||{"parentId":"c1","key":"Symbol","value":"sym_pwr"}|',
      '{"type":"ATTR","ticket":13,"id":"a2"}||{"parentId":"c1","key":"Global Net Name","value":"GND"}|',
      '{"type":"COMPONENT","ticket":14,"id":"c2"}||{"x":0,"y":0}|',
      '{"type":"ATTR","ticket":15,"id":"a3"}||{"parentId":"c2","key":"Symbol","value":"sym_port"}|',
      '{"type":"COMPONENT","ticket":16,"id":"c3"}||{"x":0,"y":0}|',
      '{"type":"ATTR","ticket":17,"id":"a4"}||{"parentId":"c3","key":"Symbol","value":"sym_frame"}|',
      '{"type":"COMPONENT","ticket":18,"id":"c4"}||{"x":0,"y":0}|',
      '{"type":"ATTR","ticket":19,"id":"a5"}||{"parentId":"c4","key":"Symbol","value":"sym_part"}|',
    ].join('\n');
    const p2 = [
      '{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"page2"}|',
      '{"type":"META","ticket":2,"id":"META"}||{"title":"P2"}|',
    ].join('\n');
    fs.writeFileSync(path.join(schDir, 'p1.esch2'), p1, 'utf8');
    fs.writeFileSync(path.join(schDir, 'p2.esch2'), p2, 'utf8');

    const meta = inspectSchematicBoundaryMetadata(tmpRoot);
    assert.equal(meta.sheetCount, 2);
    assert.equal(meta.schematicCount, 1);
    assert.equal(meta.virtualPowerFlagInstances, 1);
    assert.deepEqual(meta.virtualPowerNames, ['GND']);
    assert.equal(meta.netPortInstances, 1);
    assert.equal(meta.drawingFrameInstances, 1);
    assert.equal(meta.componentInstances, 1);
    assert.ok(meta.multiSheetBoundaryNote.includes('Multi-sheet project detected'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
