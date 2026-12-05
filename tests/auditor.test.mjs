import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditHardwareGraph, auditProject } from '../src/auditor/index.ts';
import { buildHsgFromFiles } from '../src/parser/index.ts';
import { buildCanvasHighlightScript, formatAuditReportMarkdown } from '../src/report/audit-report.ts';

const examplesDir = path.resolve(import.meta.dirname, '../examples');

test('Case-01 (01_ldo_dcdc_overvoltage) detects PWR_FB_OVER_VOLTAGE and CAP_DERATING_VIOLATION', () => {
  const res = auditProject(path.join(examplesDir, '01_ldo_dcdc_overvoltage'));
  const codes = res.findings.map((f) => f.code);
  assert.equal(res.counts.critical, 2);
  assert.equal(res.counts.warning, 0);
  assert.ok(codes.includes('PWR_FB_OVER_VOLTAGE'));
  assert.ok(codes.includes('CAP_DERATING_VIOLATION'));

  const fbFinding = res.findings.find((f) => f.code === 'PWR_FB_OVER_VOLTAGE');
  assert.ok(fbFinding?.mathEvidence?.includes('4.8128V'));
  assert.ok(fbFinding?.components.includes('U2') && fbFinding?.components.includes('U3'));
});

test('Case-02 (02_typec_i2c_power_track) detects missing Type-C CC, missing I2C pullups, and 6mil VBUS', () => {
  const res = auditProject(path.join(examplesDir, '02_typec_i2c_power_track'));
  const codes = res.findings.map((f) => f.code);
  assert.equal(res.counts.critical, 3);
  assert.ok(codes.includes('TYPEC_MISSING_CC_PD'));
  assert.ok(codes.includes('I2C_MISSING_PULLUP'));
  assert.ok(codes.includes('PCB_TRACE_CURRENT_UNDERSIZE'));

  const traceFinding = res.findings.find((f) => f.code === 'PCB_TRACE_CURRENT_UNDERSIZE');
  assert.ok(traceFinding);
  assert.ok(traceFinding.nets.includes('VBUS'));
  assert.ok(traceFinding.pcbMarkers.length > 0 && traceFinding.pcbMarkers[0].primitiveId);
});

test('Case-03 (03_level_mismatch_decoupling) detects 5V->3.3V IO mismatch, reversed P-MOS, and >25mm decoupling cap', () => {
  const res = auditProject(path.join(examplesDir, '03_level_mismatch_decoupling'));
  const codes = res.findings.map((f) => f.code);
  assert.equal(res.counts.critical, 3);
  assert.ok(codes.includes('IO_LEVEL_EXCEED_MAX'));
  assert.ok(codes.includes('MOS_BODY_DIODE_REVERSE'));
  assert.ok(codes.includes('PCB_DECOUPLING_TOO_FAR'));

  const decFinding = res.findings.find((f) => f.code === 'PCB_DECOUPLING_TOO_FAR');
  assert.ok(decFinding?.components.includes('U3') && decFinding?.components.includes('C3'));
  assert.ok(decFinding?.pcbMarkers.length === 2);
});

test('Case-04 (04_clean_reference_board BREATH-555) yields ZERO critical and ZERO warning false positives', () => {
  const res = auditProject(path.join(examplesDir, '04_clean_reference_board'));
  assert.equal(res.counts.critical, 0, `Unexpected critical findings: ${JSON.stringify(res.findings)}`);
  assert.equal(res.counts.warning, 0, `Unexpected warning findings: ${JSON.stringify(res.findings)}`);
  assert.equal(res.findings.length, 0);
});

test('Case-05a (05a_conflict_rollback) flags undersized 10mil tracks vs 45mil rule requirement', () => {
  const res = auditProject(path.join(examplesDir, '05a_conflict_rollback'));
  assert.equal(res.counts.critical, 1);
  assert.equal(res.findings[0].code, 'PCB_TRACE_CURRENT_UNDERSIZE');
  assert.ok(res.findings[0].pcbMarkers.length > 0);
});

test('Case-05b (05b_unknown_part_offline) flags UNKNOWN IC spec safely with 0 critical hallucinations', () => {
  const res = auditProject(path.join(examplesDir, '05b_unknown_part_offline'));
  assert.equal(res.counts.critical, 0);
  assert.equal(res.counts.info, 1);
  const f = res.findings[0];
  assert.equal(f.code, 'PART_SPEC_UNKNOWN');
  assert.equal(f.autoFixable, false);
  assert.ok(f.components.includes('U1'));
});

test('Auditor covers EN floating, charger PROG overcurrent, ESP32 reset pullup, LED invalid, and report generation', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-aud-synth-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const row = (h, p) => `${JSON.stringify(h)}||${p === null ? '' : JSON.stringify(p)}|`;
  const syms = [];
  const comps = [];
  let wireIdx = 1;

  const addSymbol = (uuid, name, pins) => {
    syms.push(row({ type: 'DOCHEAD', ticket: 1 }, { docType: 'SYMBOL', uuid }));
    syms.push(row({ type: 'META', ticket: 2, id: 'META' }, { title: name, docType: 2 }));
    syms.push(row({ type: 'PART', ticket: 3, id: `${name}.1` }, { title: `${name}.1` }));
    pins.forEach((pin, idx) => {
      const pid = `p${idx + 1}`;
      syms.push(row({ type: 'PIN', ticket: 10 + idx, id: pid }, { partId: `${name}.1`, x: pin.x, y: pin.y, length: 10, rotation: 0 }));
      syms.push(row({ type: 'ATTR', ticket: 30 + idx, id: `${pid}a` }, { parentId: pid, key: 'Pin Number', value: pin.num }));
      syms.push(row({ type: 'ATTR', ticket: 50 + idx, id: `${pid}b` }, { parentId: pid, key: 'Pin Name', value: pin.name }));
    });
  };

  // U1: TP4056 with PROG=500ohm (2.4A > 1.0A) & CE floating
  addSymbol('sym_tp', 'TP4056', [
    { num: '4', name: 'VCC', x: -20, y: 20 },
    { num: '5', name: 'BAT', x: 20, y: 20 },
    { num: '3', name: 'GND', x: -20, y: 0 },
    { num: '2', name: 'PROG', x: 20, y: 0 },
    { num: '8', name: 'CE', x: -20, y: -20 },
  ]);
  // U2: ESP32-C3 with CHIP_PU floating
  addSymbol('sym_esp', 'ESP32-C3', [
    { num: '1', name: 'VDD', x: -20, y: 10 },
    { num: '2', name: 'GND', x: -20, y: 0 },
    { num: '3', name: 'EN', x: 20, y: 0 },
  ]);
  // 2-pin resistor & LED
  addSymbol('sym_res', 'RES', [
    { num: '1', name: '1', x: -20, y: 0 },
    { num: '2', name: '2', x: 20, y: 0 },
  ]);
  addSymbol('sym_led', 'LED', [
    { num: '1', name: 'A', x: -20, y: 0 },
    { num: '2', name: 'K', x: 20, y: 0 },
  ]);

  const place = (id, uid, des, symUuid, partId, mpn, val, x, y, pinNets) => {
    comps.push(row({ type: 'COMPONENT', ticket: 1, id }, { partId, x, y, rotation: 0, isMirror: false }));
    comps.push(row({ type: 'ATTR', ticket: 2, id: `${id}_s` }, { parentId: id, key: 'Symbol', value: symUuid }));
    comps.push(row({ type: 'ATTR', ticket: 3, id: `${id}_d` }, { parentId: id, key: 'Designator', value: des }));
    comps.push(row({ type: 'ATTR', ticket: 4, id: `${id}_u` }, { parentId: id, key: 'Unique ID', value: uid }));
    comps.push(row({ type: 'ATTR', ticket: 5, id: `${id}_m` }, { parentId: id, key: 'Manufacturer Part', value: mpn }));
    if (val) comps.push(row({ type: 'ATTR', ticket: 6, id: `${id}_v` }, { parentId: id, key: 'Value', value: val }));
    for (const [px, py, net] of pinNets) {
      if (!net) continue;
      const wid = `w_${wireIdx++}`;
      comps.push(row({ type: 'WIRE', ticket: 7, id: wid }, {}));
      comps.push(row({ type: 'LINE', ticket: 8, id: `${wid}_l` }, { lineGroup: wid, startX: x + px, startY: y + py, endX: x + px + 10, endY: y + py }));
      comps.push(row({ type: 'ATTR', ticket: 9, id: `${wid}_n` }, { parentId: wid, key: 'NET', value: net }));
    }
  };

  place('c_u1', 'gge1', 'U1', 'sym_tp', 'TP4056.1', 'TP4056', null, 100, 100, [
    [-20, 20, 'VBUS'],
    [20, 20, 'VBAT'],
    [-20, 0, 'GND'],
    [20, 0, 'PROG'],
  ]);
  place('c_r1', 'gge2', 'R1', 'sym_res', 'RES.1', '0603', '500Ω', 200, 100, [
    [-20, 0, 'PROG'],
    [20, 0, 'GND'],
  ]);
  place('c_u2', 'gge3', 'U2', 'sym_esp', 'ESP32-C3.1', 'ESP32-C3', null, 300, 100, [
    [-20, 10, '+3V3'],
    [-20, 0, 'GND'],
  ]);
  place('c_led1', 'gge4', 'LED1', 'sym_led', 'LED.1', 'KT-0603R', null, 400, 100, [
    [-20, 0, 'VBUS'],
    [20, 0, 'GND'],
  ]);

  const schFile = path.join(tmpDir, 'synth.esch2');
  const schContent = [
    ...syms,
    row({ type: 'DOCHEAD', ticket: 99 }, { docType: 'SCH_PAGE', uuid: 'page_1' }),
    row({ type: 'META', ticket: 100, id: 'META' }, { title: 'Synth' }),
    ...comps,
  ].join('\n');
  fs.writeFileSync(schFile, schContent, 'utf8');

  const hsg = buildHsgFromFiles({ schFiles: [schFile], projectName: 'SynthAudit' });
  const result = auditHardwareGraph(hsg);
  const codes = result.findings.map((f) => f.code);

  assert.ok(codes.includes('PWR_EN_FLOATING'));
  assert.ok(codes.includes('PWR_CHARGER_PROG_INVALID'));
  assert.ok(codes.includes('MCU_RESET_MISSING_PULLUP'));
  assert.ok(codes.includes('LED_CIRCUIT_INVALID'));

  const md = formatAuditReportMarkdown(result);
  assert.ok(md.includes('PWR_CHARGER_PROG_INVALID'));
  assert.ok(md.includes('2.4A'));

  const schHighlight = buildCanvasHighlightScript(result, 'sch');
  assert.ok(schHighlight.includes('generateIndicatorMarkers'));
  assert.ok(schHighlight.includes('"r":255'));

  const progFinding = result.findings.find((f) => f.code === 'PWR_CHARGER_PROG_INVALID');
  assert.equal(progFinding?.remediation.suggestedAction?.action, 'replace_prog_resistor');

  // Invariant: every autoFixable finding across all audit rules must provide a suggestedAction
  for (const f of result.findings) {
    if (f.autoFixable) {
      assert.ok(
        f.remediation.suggestedAction && typeof f.remediation.suggestedAction.action === 'string',
        `Finding ${f.code} marked autoFixable=true without remediation.suggestedAction`,
      );
    }
  }
});

test('Auditor triggers semantic faults out-of-the-box for expanded DB chips (W25Q64, MAX485, RP2040, DS3231)', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-aud-exp-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const row = (h, p) => `${JSON.stringify(h)}||${p === null ? '' : JSON.stringify(p)}|`;
  const syms = [];
  const comps = [];
  let wireIdx = 1;

  const addSymbol = (uuid, name, pins) => {
    syms.push(row({ type: 'DOCHEAD', ticket: 1 }, { docType: 'SYMBOL', uuid }));
    syms.push(row({ type: 'META', ticket: 2, id: 'META' }, { title: name, docType: 2 }));
    syms.push(row({ type: 'PART', ticket: 3, id: `${name}.1` }, { title: `${name}.1` }));
    pins.forEach((pin, idx) => {
      const pid = `${name}_p${idx + 1}`;
      syms.push(row({ type: 'PIN', ticket: 10 + idx, id: pid }, { partId: `${name}.1`, x: pin.x, y: pin.y, length: 10, rotation: 0 }));
      syms.push(row({ type: 'ATTR', ticket: 30 + idx, id: `${pid}a` }, { parentId: pid, key: 'Pin Number', value: pin.num }));
      syms.push(row({ type: 'ATTR', ticket: 50 + idx, id: `${pid}b` }, { parentId: pid, key: 'Pin Name', value: pin.name }));
    });
  };

  addSymbol('sym_w25q', 'W25Q64', [
    { num: '8', name: 'VCC', x: -20, y: 20 },
    { num: '4', name: 'GND', x: -20, y: 0 },
  ]);
  addSymbol('sym_m485', 'MAX485', [
    { num: '8', name: 'VCC', x: -20, y: 20 },
    { num: '5', name: 'GND', x: -20, y: 0 },
    { num: '1', name: 'RO', x: 20, y: 20 },
  ]);
  addSymbol('sym_rp', 'RP2040', [
    { num: '1', name: 'IOVDD', x: -20, y: 20 },
    { num: '2', name: 'GND', x: -20, y: 0 },
    { num: '3', name: 'RUN', x: -20, y: -20 },
    { num: '4', name: 'GPIO1', x: 20, y: 20 },
  ]);
  addSymbol('sym_rtc', 'DS3231', [
    { num: '2', name: 'VCC', x: -20, y: 20 },
    { num: '13', name: 'GND', x: -20, y: 0 },
    { num: '15', name: 'SDA', x: 20, y: 20 },
    { num: '16', name: 'SCL', x: 20, y: 0 },
  ]);

  const place = (id, uid, des, symUuid, partId, mpn, x, y, pinNets) => {
    comps.push(row({ type: 'COMPONENT', ticket: 1, id }, { partId, x, y, rotation: 0, isMirror: false }));
    comps.push(row({ type: 'ATTR', ticket: 2, id: `${id}_s` }, { parentId: id, key: 'Symbol', value: symUuid }));
    comps.push(row({ type: 'ATTR', ticket: 3, id: `${id}_d` }, { parentId: id, key: 'Designator', value: des }));
    comps.push(row({ type: 'ATTR', ticket: 4, id: `${id}_u` }, { parentId: id, key: 'Unique ID', value: uid }));
    comps.push(row({ type: 'ATTR', ticket: 5, id: `${id}_m` }, { parentId: id, key: 'Manufacturer Part', value: mpn }));
    for (const [px, py, net] of pinNets) {
      if (!net) continue;
      const wid = `w_${wireIdx++}`;
      comps.push(row({ type: 'WIRE', ticket: 7, id: wid }, {}));
      comps.push(row({ type: 'LINE', ticket: 8, id: `${wid}_l` }, { lineGroup: wid, startX: x + px, startY: y + py, endX: x + px + 10, endY: y + py }));
      comps.push(row({ type: 'ATTR', ticket: 9, id: `${wid}_n` }, { parentId: wid, key: 'NET', value: net }));
    }
  };

  place('c_f1', 'gge1', 'U1', 'sym_w25q', 'W25Q64.1', 'W25Q64JVSSIQ', 100, 100, [
    [-20, 20, 'VCC_5V'],
    [-20, 0, 'GND'],
  ]);
  place('c_rs', 'gge2', 'U2', 'sym_m485', 'MAX485.1', 'MAX485ESA', 200, 100, [
    [-20, 20, 'VCC_5V'],
    [-20, 0, 'GND'],
    [20, 20, 'RS485_RO'],
  ]);
  place('c_rp', 'gge3', 'U3', 'sym_rp', 'RP2040.1', 'RP2040', 300, 100, [
    [-20, 20, 'VCC_3V3'],
    [-20, 0, 'GND'],
    [20, 20, 'RS485_RO'],
  ]);
  place('c_rtc', 'gge4', 'U4', 'sym_rtc', 'DS3231.1', 'DS3231SN', 400, 100, [
    [-20, 20, 'VCC_3V3'],
    [-20, 0, 'GND'],
    [20, 20, 'I2C_SDA'],
    [20, 0, 'I2C_SCL'],
  ]);

  const schFile = path.join(tmpDir, 'expanded.esch2');
  fs.writeFileSync(
    schFile,
    [...syms, row({ type: 'DOCHEAD', ticket: 99 }, { docType: 'SCH_PAGE', uuid: 'page_1' }), row({ type: 'META', ticket: 100, id: 'META' }, { title: 'Expanded' }), ...comps].join('\n'),
    'utf8',
  );

  const hsg = buildHsgFromFiles({ schFiles: [schFile], projectName: 'ExpandedDbAudit' });
  const res = auditHardwareGraph(hsg);
  const codes = res.findings.map((f) => f.code);
  assert.ok(codes.includes('PWR_VIN_EXCEED_MAX'), 'W25Q64 at 5V must trigger PWR_VIN_EXCEED_MAX');
  assert.ok(codes.includes('IO_LEVEL_EXCEED_MAX'), 'MAX485 5V RO -> RP2040 must trigger IO_LEVEL_EXCEED_MAX');
  assert.ok(codes.includes('MCU_RESET_MISSING_PULLUP'), 'RP2040 floating RUN must trigger MCU_RESET_MISSING_PULLUP');
  assert.ok(codes.includes('I2C_MISSING_PULLUP'), 'DS3231 missing SDA/SCL pullups must trigger I2C_MISSING_PULLUP');
});
