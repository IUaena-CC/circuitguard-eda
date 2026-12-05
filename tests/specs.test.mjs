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
  getCuratedDbStats,
  loadSpecCache,
  lookupCuratedSpec,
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

test('CURATED_DATASHEET_DB contains 68 verified families with non-colliding MPN patterns', () => {
  const stats = getCuratedDbStats();
  assert.equal(stats.totalFamilies, 68);
  assert.ok(stats.totalFamilies >= 50);

  // AMS1117 variants
  assert.equal(lookupCuratedSpec(null, 'AMS1117-5.0')?.partFamily, 'AMS1117-5.0');
  assert.equal(lookupCuratedSpec(null, 'AMS1117-3.3')?.partFamily, 'AMS1117-3.3');
  assert.equal(lookupCuratedSpec(null, 'AMS1117-1.8')?.partFamily, 'AMS1117-1.8');
  assert.equal(lookupCuratedSpec(null, 'AMS1117-ADJ')?.kind, 'regulator_adj');

  // LM2596 fixed vs adj ordering
  assert.equal(lookupCuratedSpec(null, 'LM2596S-5.0')?.kind, 'regulator_fixed');
  assert.equal(lookupCuratedSpec(null, 'LM2596S-3.3')?.kind, 'regulator_fixed');
  assert.equal(lookupCuratedSpec(null, 'LM2596S-ADJ')?.kind, 'regulator_adj');

  // CH32V003 (5V-capable) vs RP2040 / CH32V203 (3.3V-only)
  const ch32v003 = lookupCuratedSpec(null, 'CH32V003F4P6');
  assert.ok(ch32v003?.kind === 'ic' && ch32v003.vddMaxV === 5.5);
  const rp2040 = lookupCuratedSpec(null, 'RP2040');
  assert.ok(rp2040?.kind === 'ic' && rp2040.vddMaxV === 3.6 && rp2040.resetHasInternalPullup === false);

  // MAX3485 (3.3V) vs MAX485 (5V)
  const max3485 = lookupCuratedSpec(null, 'MAX3485ESA');
  assert.ok(max3485?.kind === 'ic' && max3485.vddMaxV === 3.6);
  const max485 = lookupCuratedSpec(null, 'MAX485ESA');
  assert.ok(max485?.kind === 'ic' && max485.vddMinV === 4.75 && max485.drivesRailVoltage === true);

  // MP2359 vs MP1584
  const mp2359 = lookupCuratedSpec(null, 'MP2359DJ-LF-Z');
  assert.ok(mp2359?.kind === 'regulator_adj' && mp2359.vrefV === 0.81);
  const mp1584 = lookupCuratedSpec(null, 'MP1584EN-LF-Z');
  assert.ok(mp1584?.kind === 'regulator_adj' && mp1584.vrefV === 0.8);

  // XC6206 (no EN) vs ME6211 (EN pull-up required)
  const xc6206 = lookupCuratedSpec(null, 'XC6206P332MR');
  assert.ok(xc6206?.kind === 'regulator_fixed' && !xc6206.enPins);
  const me6211 = lookupCuratedSpec(null, 'ME6211C33M5G-N');
  assert.ok(me6211?.kind === 'regulator_fixed' && me6211.enRequiresPullup === true);

  // SPI Flash
  const w25q = lookupCuratedSpec('C179171', 'W25Q64JVSSIQ');
  assert.ok(w25q?.kind === 'ic' && w25q.vddMaxV === 3.6);
});
