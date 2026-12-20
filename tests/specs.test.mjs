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
  parseLabeledVoltageVolts,
  parseResistanceOhms,
  parseVoltageRangeVolts,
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
  // Refuse Vf, Vout, overload voltage, and bare ranges / ambiguous multi-voltage strings
  assert.equal(parseVoltageVolts('正向压降(Vf):1.8V~2.4V'), null);
  assert.equal(parseVoltageVolts('Voltage - Forward(Vf): 3.1V'), null);
  assert.equal(parseVoltageVolts('2.7V~5.5V'), null);
  assert.equal(parseVoltageVolts('4V~8V'), null);
  assert.equal(parseVoltageVolts('3.3V 1A 15V'), null);
  assert.equal(parseVoltageVolts('Output Voltage: 3.3V'), null);
  assert.equal(parseVoltageVolts('Overload Voltage (Max): 75V'), null);
  assert.equal(parseVoltageVolts('电阻类型:厚膜电阻;最大工作电压:75V;'), 75);
  assert.deepEqual(parseVoltageRangeVolts('2.7V~5.5V'), { minV: 2.7, maxV: 5.5 });
  assert.equal(
    parseLabeledVoltageVolts(['Rated Voltage (Max): 100V'], /Rated Voltage \(Max\):\s*(\d+)V/i),
    100,
  );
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

test('CURATED_DATASHEET_DB contains 69 verified families with hardened MPN boundaries', () => {
  const stats = getCuratedDbStats();
  assert.equal(stats.totalFamilies, 69);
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

test('CURATED_DATASHEET_DB rejects prefix/suffix false positives while preserving real suffixes', () => {
  // Real CH340 suffixes still match
  for (const mpn of ['CH340', 'CH340G', 'CH340C', 'CH340N', 'CH340E', 'CH340K', 'CH340B', 'CH340G-SOP16']) {
    assert.equal(lookupCuratedSpec(null, mpn)?.partFamily, 'CH340', `Expected ${mpn} to match CH340`);
  }
  // Adversarial/unlisted look-alikes must NOT false-match
  for (const mpn of [
    'CH3400-CUSTOM-IC',
    'CH3409',
    'CH340GP',
    'XCH340',
    'TPS54302',
    'LM2596S-12',
    'STM32G0300',
    'AT24C99999',
    'W25Q999999',
    'MAX4850',
    'SY80890',
    'TYPE-CUSTOM',
  ]) {
    assert.equal(lookupCuratedSpec(null, mpn), null, `Expected ${mpn} to return null`);
  }
  // Real suffixes on other families preserved
  assert.equal(lookupCuratedSpec(null, 'TPS5430DDA')?.partFamily, 'TPS5430');
  assert.equal(lookupCuratedSpec(null, 'SY8089AAAC')?.partFamily, 'SY8089');
  assert.equal(lookupCuratedSpec(null, 'SY8089A1AAC')?.partFamily, 'SY8089');
  assert.equal(lookupCuratedSpec(null, 'LM1117T-5.0')?.partFamily, 'AMS1117-5.0');
  assert.equal(lookupCuratedSpec(null, 'STC8G1K08')?.partFamily, 'ATmega/AVR');
  assert.equal(lookupCuratedSpec(null, 'TYPE-C-31-M-12')?.partFamily, 'USB-Type-C');
  assert.equal(lookupCuratedSpec(null, 'S8050 J3Y(RANGE:200-350)')?.partFamily, 'S8050/2N3904');

  // STM32G030 split cleanly from STM32G070/G4 so G030 FT pin table does not leak
  const g030 = lookupCuratedSpec(null, 'STM32G030K6T6');
  assert.ok(g030?.kind === 'ic');
  assert.ok(g030.fiveVoltTolerantPins?.includes('PA8'));
  assert.ok(g030.fiveVoltTolerantPins?.includes('PB6'));
  assert.ok(!g030.fiveVoltTolerantPins?.includes('PA0'));
  assert.ok(g030.conditionalFiveVoltTolerantPins?.includes('PA0'));
  assert.match(g030.fiveVoltTolerantConditions ?? '', /VDD \+ 4\.0V/);
  assert.match(g030.fiveVoltTolerantConditions ?? '', /4V/);
  const g431 = lookupCuratedSpec(null, 'STM32G431CBU6');
  assert.ok(g431?.kind === 'ic');
  assert.equal(g431.partFamily, 'STM32G070/G4');
  assert.deepEqual(g431.fiveVoltTolerantPins, []);
});

test('enrichHsgSpecs enforces voltage semantics and dual-evidence AO3401A MPN resolution', () => {
  const h1 = buildHardwareSemanticGraph(path.join(examplesDir, '01_ldo_dcdc_overvoltage'));
  const e1 = enrichHsgSpecs(h1, { specCache: createEmptySpecCache() });
  const by1 = new Map(e1.map((c) => [c.designator, c]));

  // JST connector rated voltage parsed
  assert.equal(by1.get('J1')?.ratedVoltageV, 100);
  assert.equal(by1.get('J1')?.voltageSemantics, 'connector_rated');
  // AMS1117-5.0: abs max 15V, operating max unknown, ratedVoltageV null
  assert.equal(by1.get('U1')?.ratedVoltageV, null);
  assert.equal(by1.get('U1')?.operatingVoltageMaxV, null);
  assert.equal(by1.get('U1')?.absMaxVoltageV, 15);
  assert.equal(by1.get('U1')?.voltageSemantics, 'ic_vin_abs_max');
  // SY8089AAAC: operating 2.7-5.5V, abs max unknown, ratedVoltageV null
  assert.equal(by1.get('U2')?.ratedVoltageV, null);
  assert.equal(by1.get('U2')?.operatingVoltageMinV, 2.7);
  assert.equal(by1.get('U2')?.operatingVoltageMaxV, 5.5);
  assert.equal(by1.get('U2')?.absMaxVoltageV, null);
  assert.equal(by1.get('U2')?.voltageSemantics, 'ic_operating_input');

  const h2 = buildHardwareSemanticGraph(path.join(examplesDir, '02_typec_i2c_power_track'));
  const e2 = enrichHsgSpecs(h2, { specCache: createEmptySpecCache() });
  const ams33 = e2.find((c) => c.designator === 'U1');
  assert.equal(ams33?.ratedVoltageV, null);
  assert.equal(ams33?.absMaxVoltageV, 15);

  const h4 = buildHardwareSemanticGraph(path.join(examplesDir, '04_clean_reference_board'));
  const e4 = enrichHsgSpecs(h4, { specCache: createEmptySpecCache() });
  const by4 = new Map(e4.map((c) => [c.designator, c]));
  // LEDs must never report Vf as ratedVoltageV
  for (const led of ['LED1', 'LED2', 'LED3']) {
    assert.equal(by4.get(led)?.ratedVoltageV, null, `${led} ratedVoltageV must be null`);
    assert.equal(by4.get(led)?.voltageSemantics, 'reverse_voltage_unspecified');
  }
  // Resistor working voltage parsed from Description, not Overload Voltage (Max)
  assert.equal(by4.get('R10')?.ratedVoltageV, 75);
  assert.equal(by4.get('R10')?.voltageSemantics, 'resistor_max_working');
  // TP4056: 8V abs max, ratedVoltageV null
  assert.equal(by4.get('U1')?.ratedVoltageV, null);
  assert.equal(by4.get('U1')?.operatingVoltageMaxV, null);
  assert.equal(by4.get('U1')?.absMaxVoltageV, 8);
  // TLC555CDR: 2-15V operating, abs max null, ratedVoltageV null
  assert.equal(by4.get('U2')?.ratedVoltageV, null);
  assert.equal(by4.get('U2')?.operatingVoltageMinV, 2);
  assert.equal(by4.get('U2')?.operatingVoltageMaxV, 15);
  assert.equal(by4.get('U2')?.absMaxVoltageV, null);
  // S8050 VCEO
  assert.equal(by4.get('Q1')?.ratedVoltageV, 25);
  assert.equal(by4.get('Q1')?.voltageSemantics, 'bjt_vceo_max');

  // AO3401A resolves with dual evidence (C15127 + AO3401A_SOT-23-3)
  const h3 = buildHardwareSemanticGraph(path.join(examplesDir, '03_level_mismatch_decoupling'));
  const e3 = enrichHsgSpecs(h3, { specCache: createEmptySpecCache() });
  const q1 = e3.find((c) => c.designator === 'Q1');
  assert.equal(q1?.mpn, 'AO3401A');
  assert.equal(q1?.mpnSource, 'footprint_and_lcsc_match');

  // Negative check: C15127 with generic SOT-23-3 footprint (no AO3401A token) must stay mpn=null
  const h3Generic = {
    ...h3,
    components: [
      {
        ...q1.source,
        attributes: {
          ...q1.source.attributes,
          FootprintName: JSON.stringify({ name: 'SOT-23-3', uuid: 'x', source: '' }),
        },
        pcb: q1.source.pcb ? { ...q1.source.pcb, footprintTitle: 'SOT-23-3' } : null,
      },
    ],
  };
  const e3Generic = enrichHsgSpecs(h3Generic, { specCache: createEmptySpecCache() });
  assert.equal(e3Generic[0]?.mpn, null);
  assert.equal(e3Generic[0]?.mpnSource, null);

  // Negative check: AO3401A_SOT-23-3 without LCSC ID corroboration must stay mpn=null
  const h3NoLcsc = {
    ...h3,
    components: [{ ...q1.source, lcscPart: null }],
  };
  const e3NoLcsc = enrichHsgSpecs(h3NoLcsc, { specCache: createEmptySpecCache() });
  assert.equal(e3NoLcsc[0]?.mpn, null);
  assert.equal(e3NoLcsc[0]?.mpnSource, null);
});
