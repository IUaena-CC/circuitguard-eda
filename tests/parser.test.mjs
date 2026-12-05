import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  parsePcbFile,
  parseSchematicPageFile,
  parseStreamFile,
} from '../src/parser/eprj3-parser.ts';

const refBoardDir = path.resolve(import.meta.dirname, '../examples/04_clean_reference_board');
const schPath = path.join(refBoardDir, 'sch/Schematic1/p1.esch2');
const pcbPath = path.join(refBoardDir, 'pcb/pcb1_1.epcb2');

test('parseSchematicPageFile extracts all 25 electronic parts and inherited LCSC attributes', () => {
  const sch = parseSchematicPageFile(schPath);
  assert.equal(sch.parseErrors, 0);
  const parts = sch.components.filter((c) => !c.isTitleBlock);
  assert.equal(parts.length, 25);

  const c1 = parts.find((c) => c.designator === 'C1');
  assert.ok(c1, 'C1 should exist');
  assert.equal(c1.uniqueId, 'gge4');
  assert.equal(c1.attributes['Supplier Part'], 'C15850');
  assert.equal(c1.attributes.Value, '10uF');

  const u2 = parts.find((c) => c.designator === 'U2');
  assert.ok(u2, 'U2 should exist');
  assert.equal(u2.attributes['Supplier Part'], 'C6986');
  assert.equal(u2.attributes['Manufacturer Part'], 'TLC555CDR');
});

test('parsePcbFile replays deletion tombstones and extracts active BREATH-555 PCB topology', () => {
  const rawStream = parseStreamFile(pcbPath, { replayTombstones: false });
  const rawPcbDoc = rawStream.documents.find((d) => d.docType === 'PCB');
  assert.ok(rawPcbDoc);
  assert.ok(rawPcbDoc.tombstoneCount > 400, 'raw epcb2 stream should record historical tombstones');

  const pcb = parsePcbFile(pcbPath);
  assert.equal(pcb.parseErrors, 0);
  assert.equal(pcb.componentsCount, 25);
  assert.equal(pcb.linesCount, 153);
  assert.equal(pcb.viasCount, 1);
  assert.equal(pcb.poursCount, 1);
  assert.equal(pcb.boardOutlinesCount, 1);
  assert.ok(pcb.nets.includes('GND'));
  assert.ok(pcb.nets.includes('VBUS'));
  assert.ok(pcb.nets.includes('VBAT'));
  assert.ok(pcb.nets.includes('VCC'));
});
