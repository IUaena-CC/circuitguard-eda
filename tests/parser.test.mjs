import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parsePcbFile, parseSchematicPageFile } from '../src/parser/eprj3-parser.ts';

const breathDir = 'C:/Users/谢佳言/Documents/LCEDA-Pro/projects/BREATH-555 呼吸灯';
const schPath = path.join(breathDir, 'sch/Schematic1/p1.esch2');
const pcbPath = path.join(breathDir, 'pcb/pcb1_1.epcb2');

test('parseSchematicPageFile extracts all 25 electronic parts and inherited LCSC attributes', { skip: !fs.existsSync(schPath) }, () => {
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

test('parsePcbFile extracts BREATH-555 PCB topology and outlines', { skip: !fs.existsSync(pcbPath) }, () => {
  const pcb = parsePcbFile(pcbPath);
  assert.equal(pcb.parseErrors, 0);
  assert.equal(pcb.componentsCount, 25);
  assert.ok(pcb.linesCount > 100);
  assert.equal(pcb.boardOutlinesCount, 1);
});
