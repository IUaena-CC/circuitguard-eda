import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeIpc2221MaxCurrentAmps, computeIpc2221OuterWidthMil } from '../src/auditor/ipc2221.ts';
import { buildHardwareSemanticGraph } from '../src/parser/index.ts';
import {
  createEmptySpecCache,
  enrichHsgSpecs,
  extractSpecFromDatasheetText,
  loadSpecCache,
  parseCapacitanceFarads,
  parseInductanceHenries,
  parseResistanceOhms,
  parseVoltageVolts,
  saveSpecCache,
  upsertCustomSpecInCache,
} from '../src/specs/index.ts';

const examplesDir = path.resolve(import.meta.dirname, '../examples');

test('value-parser accurately extracts resistance, capacitance, inductance, and voltage ratings', () => {
  assert.equal(parseResistanceOhms('5.1kΩ'), 5100);
  assert.equal(parseResistanceOhms('4K7'), 4700);
  assert.equal(parseResistanceOhms('100Ω'), 100);
  assert.equal(parseResistanceOhms('0R'), 0);
  assert.equal(parseResistanceOhms(null, '0603WAF5101T5E'), 5100);
  assert.equal(parseResistanceOhms(null, '0603WAF1002T5E'), 10000);

  assert.ok(Math.abs((parseCapacitanceFarads('100nF') ?? 0) - 100e-9) < 1e-15);
  assert.ok(Math.abs((parseCapacitanceFarads('10µF') ?? 0) - 10e-6) < 1e-15);
  assert.ok(Math.abs((parseInductanceHenries('4.7uH') ?? 0) - 4.7e-6) < 1e-15);

  assert.equal(parseVoltageVolts('25V'), 25);
  assert.equal(parseVoltageVolts('100uF ±20% 6.3V'), 6.3);
  assert.equal(parseVoltageVolts('容值:10uF;额定电压:50V;'), 50);
});

test('IPC-2221 calculator matches 1oz outer-layer trace width expectations', () => {
  const w15 = computeIpc2221OuterWidthMil(1.5, 10, 1);
  assert.ok(w15 > 19 && w15 < 23, `Expected ~20.7mil for 1.5A, got ${w15}`);
  const w06 = computeIpc2221OuterWidthMil(0.6, 10, 1);
  assert.ok(w06 > 5 && w06 < 7.5, `Expected ~5.9mil for 0.6A, got ${w06}`);
  assert.ok(computeIpc2221MaxCurrentAmps(20, 10, 1) > 1.4);
});

test('enrichHsgSpecs achieves >= 95% KNOWN spec coverage on Case-04 BREATH-555', () => {
  const hsg = buildHardwareSemanticGraph(path.join(examplesDir, '04_clean_reference_board'));
  const enriched = enrichHsgSpecs(hsg);
  assert.equal(enriched.length, 25);
  const known = enriched.filter((c) => c.specStatus === 'KNOWN');
  assert.equal(known.length, 25);
});

test('enrichHsgSpecs marks CUSTOM_ASIC_X1 in Case-05b as UNKNOWN with low confidence', () => {
  const hsg = buildHardwareSemanticGraph(path.join(examplesDir, '05b_unknown_part_offline'));
  const enriched = enrichHsgSpecs(hsg);
  const u1 = enriched.find((c) => c.designator === 'U1');
  assert.ok(u1);
  assert.equal(u1.mpn, 'CUSTOM_ASIC_X1');
  assert.equal(u1.specStatus, 'UNKNOWN');
  assert.equal(u1.confidence, 'low');
  assert.equal(u1.supplyRange, 'UNKNOWN');
  assert.equal(u1.ioTolerance, 'UNKNOWN');
});

test('extractSpecFromDatasheetText extracts regulator and MCU ratings cleanly without hallucination', () => {
  const regSpec = extractSpecFromDatasheetText(
    'Part Number: MP2359DJ High-Efficiency Buck Converter. Input Voltage: 4.5V to 24V. VFB = 0.81V, Output Current: 1.2A.',
  );
  assert.ok(regSpec && regSpec.kind === 'regulator_adj');
  assert.equal(regSpec.partFamily, 'MP2359DJ');
  assert.equal(regSpec.vrefV, 0.81);
  assert.equal(regSpec.vinMinV, 4.5);
  assert.equal(regSpec.vinMaxV, 24);
  assert.equal(regSpec.ioutMaxA, 1.2);

  const mcuSpec = extractSpecFromDatasheetText(
    'Model: GD32F103C8T6 ARM Cortex-M3 MCU. Operating Voltage: 2.6V to 3.6V. IO Maximum Voltage: 3.6V. 5V-tolerant pins: PA8, PA9.',
  );
  assert.ok(mcuSpec && mcuSpec.kind === 'ic');
  assert.equal(mcuSpec.vddMinV, 2.6);
  assert.equal(mcuSpec.vddMaxV, 3.6);
  assert.equal(mcuSpec.defaultIoMaxV, 3.6);
  assert.deepEqual(mcuSpec.fiveVoltTolerantPins, ['PA8', 'PA9']);

  const ambiguous = extractSpecFromDatasheetText(
    'Ultra low power aerospace processor with AI accelerator and quantum encryption.',
  );
  assert.equal(ambiguous, null);
});

test('saveSpecCache and loadSpecCache resolve custom unknown parts in enrichHsgSpecs', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-spec-cache-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const customSpec = extractSpecFromDatasheetText(
    'Part Number: CUSTOM_ASIC_X1 Controller. Supply Voltage: 1.8V to 3.6V. Max I/O Voltage: 3.6V.',
  );
  assert.ok(customSpec);

  const cache = upsertCustomSpecInCache(createEmptySpecCache(), 'CUSTOM_ASIC_X1', customSpec);
  saveSpecCache(tmpDir, cache);

  const loaded = loadSpecCache(tmpDir);
  const hsg = buildHardwareSemanticGraph(path.join(examplesDir, '05b_unknown_part_offline'));
  const enriched = enrichHsgSpecs(hsg, { specCache: loaded });
  const u1 = enriched.find((c) => c.designator === 'U1');
  assert.ok(u1);
  assert.equal(u1.specStatus, 'KNOWN');
  assert.equal(u1.confidence, 'high');
  assert.equal(u1.supplyRange, '1.8V-3.6V');
});
