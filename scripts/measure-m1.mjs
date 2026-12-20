import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LcedaRunner } from '../src/bridge/lceda-runner.ts';
import { parseStreamFile } from '../src/parser/eprj3-parser.ts';
import { resolveEprj3Project } from '../src/parser/hsg-builder.ts';
import { computeProjectDigest } from '../src/fixer/snapshot.ts';
import { copyProjectToEmptyDir } from '../src/fixer/working-copy.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_BIN = path.join(REPO_ROOT, 'bin', 'circuitguard.mjs');

export const EXPECTED_PROJECTS = [
  '01_ldo_dcdc_overvoltage',
  '01b_feedback_only',
  '01c_symbol_mismatch',
  '02_typec_i2c_power_track',
  '03_level_mismatch_decoupling',
  '04_clean_reference_board',
  '05a_conflict_rollback',
  '05b_unknown_part_offline',
];

const UNNAMED_PROTEL_NET_RE = /^(?:\$\d*N\d+|\$NET_\S+|Net[-(].*)$/i;
const HSG_SYNTHETIC_NET_RE = /^\$NET_/;

/**
 * Redact local user home, temp, repo paths, and email-like strings without altering netlist tokens.
 */
export function sanitizeExportText(text, extraRoots = []) {
  if (typeof text !== 'string') return '';
  let out = text;

  const replacements = [
    ...extraRoots
      .filter((r) => typeof r === 'string' && r.trim().length > 0)
      .map((r) => ({ value: r, token: '<REDACTED_PATH>' })),
    { value: REPO_ROOT, token: '<REPO_ROOT>' },
    { value: os.tmpdir(), token: '<TMP_DIR>' },
    { value: os.homedir(), token: '<USER_HOME>' },
  ];

  // Replace longer paths first and cover both backslash and forward-slash forms.
  const seen = new Set();
  const variants = [];
  for (const item of replacements) {
    const clean = item.value.replace(/[\\/]+$/, '');
    if (!clean) continue;
    for (const form of [clean.replace(/\\/g, '/'), clean.replace(/\//g, '\\')]) {
      if (form.length < 3 || seen.has(form.toLowerCase())) continue;
      seen.add(form.toLowerCase());
      variants.push({ form, token: item.token });
    }
  }
  variants.sort((a, b) => b.form.length - a.form.length);

  for (const { form, token } of variants) {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), token);
  }

  out = out.replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>|]+/gi, '<USER_HOME>');
  out = out.replace(/\/(?:Users|home)\/[^/\s"'<>|]+/g, '<USER_HOME>');
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<REDACTED_EMAIL>');
  return out;
}

/**
 * Check whether a Protel2 net name matches common EDA auto-generated unnamed net patterns.
 */
export function isUnnamedProtelNetName(netName) {
  return UNNAMED_PROTEL_NET_RE.test(String(netName ?? '').trim());
}

/**
 * Split a Protel2 net pin token such as `C1-1`, `J1-A4B9`, or `U1-A-3` into `{ designator, pinNumber }`.
 * Prefers matching against parsed component designators (longest first) to handle hyphens in designators.
 */
function splitProtelPinToken(pinToken, knownDesignatorsSorted) {
  const token = String(pinToken ?? '').trim();
  if (!token) {
    return { designator: '', pinNumber: '', strategy: 'empty', ambiguous: true };
  }

  for (const des of knownDesignatorsSorted) {
    const prefix = `${des}-`;
    if (token.startsWith(prefix) && token.length > prefix.length) {
      return {
        designator: des,
        pinNumber: token.slice(prefix.length),
        strategy: 'component_match',
        ambiguous: false,
      };
    }
  }

  const dashIndices = [];
  for (let i = 0; i < token.length; i++) {
    if (token[i] === '-') dashIndices.push(i);
  }
  if (dashIndices.length === 0) {
    return { designator: token, pinNumber: '', strategy: 'no_dash', ambiguous: true };
  }
  if (dashIndices.length === 1) {
    const idx = dashIndices[0];
    const des = token.slice(0, idx).trim();
    const pin = token.slice(idx + 1).trim();
    return {
      designator: des,
      pinNumber: pin,
      strategy: 'single_dash',
      ambiguous: !des || !pin,
    };
  }
  const idx = dashIndices[dashIndices.length - 1];
  const des = token.slice(0, idx).trim();
  const pin = token.slice(idx + 1).trim();
  return {
    designator: des,
    pinNumber: pin,
    strategy: 'last_dash_fallback',
    ambiguous: true,
  };
}

/**
 * Parse a Protel2 `[ ... ]` component block.
 * Supports JLCEDA Pro / EasyEDA Pro key-value blocks (`DESIGNATOR` / `FOOTPRINT` / `PARTTYPE` / ... / `*`)
 * as well as compact positional blocks (`designator`, `footprint`, `value`, ...).
 */
function parseProtel2ComponentBlock(blockLines, blockStartLine, errors, unparsedLines) {
  const firstUpper = blockLines[0].trim().toUpperCase();
  const hasStarTerminator = blockLines.some((l) => l.trim() === '*');
  const isKeyValue =
    firstUpper === 'DESIGNATOR' ||
    firstUpper === 'FOOTPRINT' ||
    firstUpper === 'PARTTYPE' ||
    hasStarTerminator;

  if (!isKeyValue) {
    const designator = blockLines[0].trim();
    const footprint = blockLines[1] !== undefined ? blockLines[1].trim() : '';
    const value = blockLines[2] !== undefined ? blockLines[2].trim() : '';
    const extraFields = blockLines.slice(3).map((l) => l.trim());
    if (!designator) {
      errors.push(`Component block at line ${blockStartLine} is missing designator`);
    }
    return {
      blockStyle: 'positional',
      designator,
      footprint,
      partType: value,
      value,
      uniqueId: '',
      fields: {},
      extraFields,
      rawLines: blockLines,
      startLine: blockStartLine,
    };
  }

  let endIdx = blockLines.length;
  const starIdx = blockLines.findIndex((l) => l.trim() === '*');
  if (starIdx !== -1) {
    for (let k = starIdx + 1; k < blockLines.length; k++) {
      if (blockLines[k].trim()) {
        unparsedLines.push({
          lineNumber: blockStartLine + k + 1,
          text: blockLines[k],
          context: 'component_block_after_terminator',
        });
      }
    }
    endIdx = starIdx;
  }

  // Trim trailing blank separator line(s) before `*` / `]` without dropping an empty value
  // that belongs to the final property key (e.g. `Key\n\n*` keeps even parity).
  while (endIdx > 0 && endIdx % 2 === 1 && blockLines[endIdx - 1].trim() === '') {
    endIdx--;
  }

  const kvLines = blockLines.slice(0, endIdx);
  if (kvLines.length % 2 !== 0) {
    errors.push(
      `Component block at line ${blockStartLine} has odd number of key/value lines (${kvLines.length})`,
    );
    unparsedLines.push({
      lineNumber: blockStartLine + kvLines.length,
      text: kvLines[kvLines.length - 1],
      context: 'component_block_unpaired_kv',
    });
  }

  const fields = {};
  for (let k = 0; k + 1 < kvLines.length; k += 2) {
    const key = kvLines[k].trim();
    const val = kvLines[k + 1].trim();
    if (!key) {
      errors.push(`Component block at line ${blockStartLine} has empty property key at line ${blockStartLine + k + 1}`);
      continue;
    }
    if (!(key in fields)) {
      fields[key] = val;
    }
  }

  const designator = fields.DESIGNATOR ?? fields.Designator ?? '';
  const footprint = fields.FOOTPRINT ?? fields.Footprint ?? '';
  const partType = fields.PARTTYPE ?? fields['Part Type'] ?? '';
  const value = fields.Value ?? partType;
  const uniqueId = fields['Unique ID'] ?? '';

  if (!designator) {
    errors.push(`Component block at line ${blockStartLine} is missing DESIGNATOR`);
  }

  return {
    blockStyle: 'key_value',
    designator,
    footprint,
    partType,
    value,
    uniqueId,
    fields,
    extraFields: [],
    rawLines: blockLines,
    startLine: blockStartLine,
  };
}

/**
 * Parse native Protel2 netlist text emitted by `eda.sch_Netlist.getNetlist('Protel2')`.
 * Does NOT drop or normalize away mismatches; unparsed lines and duplicates are recorded explicitly.
 */
export function parseProtel2Netlist(rawText) {
  const errors = [];
  const warnings = [];
  const unparsedLines = [];
  const components = [];
  const rawNetBlocks = [];

  if (typeof rawText !== 'string') {
    return {
      ok: false,
      format: 'Protel2',
      components: [],
      nets: [],
      pinToNet: new Map(),
      duplicatePinAssignments: [],
      unnamedNets: [],
      unparsedLines: [],
      warnings: [],
      errors: ['Protel2 netlist payload is not a string'],
      stats: {
        componentCount: 0,
        netCount: 0,
        pinAssignmentCount: 0,
        uniquePinCount: 0,
        unnamedNetCount: 0,
        unparsedLineCount: 0,
        duplicatePinCount: 0,
      },
    };
  }

  const normalized = rawText.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);

  let header = null;
  let mode = null; // null | 'component' | 'net'
  let blockStartLine = 0;
  let blockLines = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (mode === null) {
      if (!trimmed) continue;
      if (header === null && components.length === 0 && rawNetBlocks.length === 0 && /^PROTEL NETLIST 2\.0$/i.test(trimmed)) {
        header = trimmed;
        continue;
      }
      if (trimmed === '[') {
        mode = 'component';
        blockStartLine = lineNumber;
        blockLines = [];
      } else if (trimmed === '(') {
        mode = 'net';
        blockStartLine = lineNumber;
        blockLines = [];
      } else {
        unparsedLines.push({ lineNumber, text: rawLine, context: 'top_level' });
      }
      continue;
    }

    if (mode === 'component') {
      if (trimmed === ']') {
        if (blockLines.length === 0) {
          errors.push(`Empty component block at line ${blockStartLine}`);
        } else {
          const parsedComp = parseProtel2ComponentBlock(blockLines, blockStartLine, errors, unparsedLines);
          components.push(parsedComp);
        }
        mode = null;
        blockLines = [];
      } else if (trimmed === '[' || trimmed === '(') {
        errors.push(`Unexpected block opener "${trimmed}" inside component block starting at line ${blockStartLine} (line ${lineNumber})`);
        unparsedLines.push({ lineNumber, text: rawLine, context: 'component_block_nested_opener' });
      } else {
        blockLines.push(rawLine);
      }
      continue;
    }

    if (mode === 'net') {
      if (trimmed === ')') {
        if (blockLines.length === 0) {
          errors.push(`Empty net block at line ${blockStartLine}`);
        } else {
          rawNetBlocks.push({ startLine: blockStartLine, lines: blockLines });
        }
        mode = null;
        blockLines = [];
      } else if (trimmed === '[' || trimmed === '(') {
        errors.push(`Unexpected block opener "${trimmed}" inside net block starting at line ${blockStartLine} (line ${lineNumber})`);
        unparsedLines.push({ lineNumber, text: rawLine, context: 'net_block_nested_opener' });
      } else {
        blockLines.push(rawLine);
      }
    }
  }

  if (mode !== null) {
    errors.push(`Unclosed ${mode} block starting at line ${blockStartLine}`);
  }

  const seenDesignators = new Map();
  for (const comp of components) {
    if (!comp.designator) continue;
    seenDesignators.set(comp.designator, (seenDesignators.get(comp.designator) ?? 0) + 1);
  }
  for (const [des, count] of seenDesignators.entries()) {
    if (count > 1) {
      warnings.push(`Duplicate component block for designator "${des}" (${count} occurrences)`);
    }
  }

  const knownDesignatorsSorted = Array.from(seenDesignators.keys()).sort(
    (a, b) => b.length - a.length || a.localeCompare(b),
  );

  const nets = [];
  const pinToNetsMap = new Map();
  const unnamedNetsSet = new Set();
  let pinAssignmentCount = 0;

  for (const block of rawNetBlocks) {
    const netName = block.lines[0].trim();
    if (!netName) {
      errors.push(`Net block at line ${block.startLine} is missing net name`);
      continue;
    }
    const isUnnamedLike = isUnnamedProtelNetName(netName);
    if (isUnnamedLike) unnamedNetsSet.add(netName);

    const pins = [];
    for (let j = 1; j < block.lines.length; j++) {
      const entryLineNumber = block.startLine + j;
      const entryRaw = block.lines[j];
      const entryTrimmed = entryRaw.trim();
      if (!entryTrimmed) continue;

      const tokens = entryTrimmed.split(/\s+/);
      const rawPinToken = tokens[0] ?? '';
      const partTypePinName = tokens[1] ?? '';
      const pinType = tokens[2] ?? '';
      const rest = tokens.slice(3);

      const split = splitProtelPinToken(rawPinToken, knownDesignatorsSorted);
      if (!split.designator || !split.pinNumber) {
        unparsedLines.push({
          lineNumber: entryLineNumber,
          text: entryRaw,
          context: `net_pin_entry:${netName}`,
        });
        errors.push(`Unable to parse pin token "${rawPinToken}" in net "${netName}" at line ${entryLineNumber}`);
        continue;
      }
      if (split.ambiguous) {
        warnings.push(
          `Ambiguous hyphenated pin token "${rawPinToken}" in net "${netName}" at line ${entryLineNumber}; split as ${split.designator}.${split.pinNumber} (${split.strategy})`,
        );
      }

      const pinKey = `${split.designator}.${split.pinNumber}`;
      pinAssignmentCount++;
      if (!pinToNetsMap.has(pinKey)) pinToNetsMap.set(pinKey, []);
      pinToNetsMap.get(pinKey).push({ net: netName, rawLine: entryRaw, lineNumber: entryLineNumber });

      pins.push({
        designator: split.designator,
        pinNumber: split.pinNumber,
        rawPinToken,
        partTypePinName,
        pinType,
        extraTokens: rest,
        rawLine: entryRaw,
        lineNumber: entryLineNumber,
        splitStrategy: split.strategy,
      });
    }

    nets.push({
      name: netName,
      isUnnamedLike,
      pins,
      startLine: block.startLine,
    });
  }

  const pinToNet = new Map();
  const duplicatePinAssignments = [];
  for (const [pinKey, assignments] of pinToNetsMap.entries()) {
    const distinctNets = Array.from(new Set(assignments.map((a) => a.net))).sort((a, b) => a.localeCompare(b));
    if (assignments.length > 1) {
      duplicatePinAssignments.push({
        pinKey,
        nets: distinctNets,
        occurrences: assignments.length,
        rawLines: assignments.map((a) => a.rawLine),
      });
      if (distinctNets.length > 1) {
        warnings.push(`Pin ${pinKey} appears in multiple Protel2 nets: ${distinctNets.join(', ')}`);
      } else {
        warnings.push(`Pin ${pinKey} appears ${assignments.length} times in Protel2 net "${distinctNets[0]}"`);
      }
    }
    pinToNet.set(pinKey, distinctNets[0]);
  }

  if (unparsedLines.length > 0) {
    warnings.push(`Encountered ${unparsedLines.length} unparsed line(s) in Protel2 netlist`);
  }

  const unnamedNets = Array.from(unnamedNetsSet).sort((a, b) => a.localeCompare(b));
  const ok = errors.length === 0 && unparsedLines.length === 0 && (components.length > 0 || nets.length > 0);

  return {
    ok,
    format: 'Protel2',
    header,
    components,
    nets,
    pinToNet,
    duplicatePinAssignments,
    unnamedNets,
    unparsedLines,
    warnings,
    errors,
    stats: {
      componentCount: components.length,
      netCount: nets.length,
      pinAssignmentCount,
      uniquePinCount: pinToNet.size,
      unnamedNetCount: unnamedNets.length,
      unparsedLineCount: unparsedLines.length,
      duplicatePinCount: duplicatePinAssignments.length,
    },
  };
}

function round6(n) {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function computePrf(tp, expectedCount, actualCount) {
  const precision = actualCount === 0 ? (expectedCount === 0 ? 1 : 0) : tp / actualCount;
  const recall = expectedCount === 0 ? (actualCount === 0 ? 1 : 0) : tp / expectedCount;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    tp,
    fp: actualCount - tp,
    fn: expectedCount - tp,
    expectedCount,
    actualCount,
    precision: round6(precision),
    recall: round6(recall),
    f1: round6(f1),
  };
}

function pairKey(designator, pinNumber, net) {
  return JSON.stringify([designator, pinNumber, net]);
}

function formatPair(designator, pinNumber, net) {
  return `${designator}.${pinNumber} -> ${net}`;
}

/**
 * Evaluate strict 1-to-1 bijection strictly between unnamed/synthetic nets on both sides.
 * Named nets are never eligible for remapping. Returns diagnostic metrics only.
 */
function analyzeUnnamedNetBijection(expectedEntries, actualEntries, unnamedProtelSet) {
  const protelByNet = new Map();
  for (const e of expectedEntries) {
    if (!unnamedProtelSet.has(e.net)) continue;
    if (!protelByNet.has(e.net)) protelByNet.set(e.net, new Set());
    protelByNet.get(e.net).add(e.pinKey);
  }

  const hsgByNet = new Map();
  for (const a of actualEntries) {
    if (!HSG_SYNTHETIC_NET_RE.test(a.net)) continue;
    if (!hsgByNet.has(a.net)) hsgByNet.set(a.net, new Set());
    hsgByNet.get(a.net).add(a.pinKey);
  }

  const sigOf = (pinSet) => JSON.stringify(Array.from(pinSet).sort((x, y) => x.localeCompare(y)));
  const hsgBySig = new Map();
  for (const [net, pinSet] of hsgByNet.entries()) {
    const sig = sigOf(pinSet);
    if (!hsgBySig.has(sig)) hsgBySig.set(sig, []);
    hsgBySig.get(sig).push(net);
  }

  const matchedMappings = [];
  const unmatchedProtelNets = [];
  const usedHsg = new Set();

  for (const [pNet, pinSet] of protelByNet.entries()) {
    const sig = sigOf(pinSet);
    const candidates = (hsgBySig.get(sig) ?? []).filter((hn) => !usedHsg.has(hn));
    if (candidates.length === 1) {
      const hNet = candidates[0];
      usedHsg.add(hNet);
      matchedMappings.push({
        protelNet: pNet,
        hsgNet: hNet,
        pinCount: pinSet.size,
        pins: Array.from(pinSet).sort((x, y) => x.localeCompare(y)),
      });
    } else {
      unmatchedProtelNets.push({
        protelNet: pNet,
        pins: Array.from(pinSet).sort((x, y) => x.localeCompare(y)),
      });
    }
  }

  const unmatchedHsgNets = [];
  for (const [hNet, pinSet] of hsgByNet.entries()) {
    if (!usedHsg.has(hNet)) {
      unmatchedHsgNets.push({
        hsgNet: hNet,
        pins: Array.from(pinSet).sort((x, y) => x.localeCompare(y)),
      });
    }
  }

  const mappingProtelToHsg = new Map(matchedMappings.map((m) => [m.protelNet, m.hsgNet]));
  let mappedTp = 0;
  const expectedMappedSet = new Set();
  const actualSet = new Set(actualEntries.map((a) => pairKey(a.designator, a.pinNumber, a.net)));
  for (const e of expectedEntries) {
    const mappedNet = mappingProtelToHsg.get(e.net) ?? e.net;
    expectedMappedSet.add(pairKey(e.designator, e.pinNumber, mappedNet));
  }
  for (const k of expectedMappedSet) {
    if (actualSet.has(k)) mappedTp++;
  }

  return {
    protelUnnamedNetCount: protelByNet.size,
    hsgSyntheticNetCount: hsgByNet.size,
    matchedBijectionCount: matchedMappings.length,
    matchedMappings,
    unmatchedProtelNets,
    unmatchedHsgNets,
    metrics: computePrf(mappedTp, expectedMappedSet.size, actualSet.size),
  };
}

/**
 * Compare native Protel2 parsed pin-net pairs directly against an HSG object produced by `inspect`.
 * Primary metrics use strict exact matching on `(designator, pinNumber, net)` with zero exclusions.
 */
export function comparePinNetPairs(parsedProtel, hsg) {
  const protelCompSet = new Set(
    parsedProtel.components.map((c) => c.designator).filter(Boolean),
  );
  const hsgSchComps = (hsg.components ?? []).filter((c) => c.schematic);
  const hsgPcbOnlyComps = (hsg.components ?? [])
    .filter((c) => !c.schematic && c.pcb)
    .map((c) => c.designator)
    .sort((a, b) => a.localeCompare(b));
  const hsgCompSet = new Set(hsgSchComps.map((c) => c.designator));

  const missingComponentsInHsg = Array.from(protelCompSet)
    .filter((d) => !hsgCompSet.has(d))
    .sort((a, b) => a.localeCompare(b));
  const extraComponentsInHsg = Array.from(hsgCompSet)
    .filter((d) => !protelCompSet.has(d))
    .sort((a, b) => a.localeCompare(b));

  // Build expected pin-net pairs strictly from Protel2 net blocks (preserve duplicates as distinct entries in counts).
  const expectedEntries = [];
  const expectedPairCounts = new Map();
  const pairMetaByKey = new Map();
  const expectedNetsByPin = new Map();
  for (const net of parsedProtel.nets) {
    for (const p of net.pins) {
      const pinKey = `${p.designator}.${p.pinNumber}`;
      const k = pairKey(p.designator, p.pinNumber, net.name);
      expectedEntries.push({
        designator: p.designator,
        pinNumber: p.pinNumber,
        pinKey,
        net: net.name,
        key: k,
      });
      expectedPairCounts.set(k, (expectedPairCounts.get(k) ?? 0) + 1);
      if (!pairMetaByKey.has(k)) {
        pairMetaByKey.set(k, { designator: p.designator, pinNumber: p.pinNumber, net: net.name });
      }
      if (!expectedNetsByPin.has(pinKey)) expectedNetsByPin.set(pinKey, new Set());
      expectedNetsByPin.get(pinKey).add(net.name);
    }
  }

  // Build actual pin-net pairs and pin metadata from HSG schematic pins.
  const actualEntries = [];
  const actualPairCounts = new Map();
  const actualNetsByPin = new Map();
  const hsgPinMeta = new Map();
  const hsgDuplicatePins = [];
  const hsgNcPins = [];
  const hsgFloatingPins = [];
  const hsgSyntheticNetPins = [];

  for (const comp of hsgSchComps) {
    for (const sp of comp.schematic.pins ?? []) {
      const pinKey = `${comp.designator}.${sp.pinNumber}`;
      const net = String(sp.net ?? '').trim();
      const meta = {
        designator: comp.designator,
        pinNumber: sp.pinNumber,
        pinName: sp.pinName ?? '',
        noConnect: Boolean(sp.noConnect),
        floating: Boolean(sp.floating),
        net,
      };
      if (hsgPinMeta.has(pinKey)) {
        const prev = hsgPinMeta.get(pinKey);
        hsgDuplicatePins.push({
          pinKey,
          nets: Array.from(new Set([prev.net, net])).sort((a, b) => a.localeCompare(b)),
          noConnectStates: [prev.noConnect, meta.noConnect],
        });
      } else {
        hsgPinMeta.set(pinKey, meta);
      }

      if (meta.noConnect) hsgNcPins.push(pinKey);
      if (meta.floating) hsgFloatingPins.push(pinKey);
      if (net && HSG_SYNTHETIC_NET_RE.test(net)) hsgSyntheticNetPins.push({ pinKey, net });

      if (net) {
        const k = pairKey(comp.designator, sp.pinNumber, net);
        actualEntries.push({
          designator: comp.designator,
          pinNumber: sp.pinNumber,
          pinKey,
          net,
          key: k,
        });
        actualPairCounts.set(k, (actualPairCounts.get(k) ?? 0) + 1);
        if (!pairMetaByKey.has(k)) {
          pairMetaByKey.set(k, { designator: comp.designator, pinNumber: sp.pinNumber, net });
        }
        if (!actualNetsByPin.has(pinKey)) actualNetsByPin.set(pinKey, new Set());
        actualNetsByPin.get(pinKey).add(net);
      }
    }
  }

  // Exact multiset-safe pair comparison (so duplicate entries in Protel2 or HSG are never masked).
  const allPairKeys = Array.from(
    new Set([...expectedPairCounts.keys(), ...actualPairCounts.keys()]),
  ).sort((a, b) => a.localeCompare(b));

  let exactTp = 0;
  let totalExpectedPairs = 0;
  let totalActualPairs = 0;
  const falseNegatives = [];
  const falsePositives = [];

  for (const k of allPairKeys) {
    const expN = expectedPairCounts.get(k) ?? 0;
    const actN = actualPairCounts.get(k) ?? 0;
    totalExpectedPairs += expN;
    totalActualPairs += actN;
    const matched = Math.min(expN, actN);
    exactTp += matched;

    const { designator, pinNumber, net } = pairMetaByKey.get(k);
    const pinKey = `${designator}.${pinNumber}`;

    if (expN > actN) {
      const hMeta = hsgPinMeta.get(pinKey);
      let reason = 'missing_in_hsg_pin';
      if (hMeta) {
        if (hMeta.noConnect) reason = 'hsg_marked_nc_but_connected_in_protel';
        else if (hMeta.floating) reason = 'hsg_marked_floating_but_connected_in_protel';
        else if (hMeta.net && hMeta.net !== net) reason = 'net_mismatch';
        else if (hMeta.net === net) reason = 'duplicate_count_mismatch';
        else reason = 'hsg_empty_net';
      }
      for (let c = 0; c < expN - actN; c++) {
        falseNegatives.push({
          pinKey,
          designator,
          pinNumber,
          protelNet: net,
          hsgNet: hMeta?.net ?? null,
          reason,
          detail: formatPair(designator, pinNumber, net),
        });
      }
    } else if (actN > expN) {
      const pNets = expectedNetsByPin.get(pinKey);
      let reason = 'extra_in_hsg_pin';
      if (protelCompSet.has(designator)) {
        if (!pNets || pNets.size === 0) reason = 'hsg_connected_but_absent_from_protel_nets';
        else if (!pNets.has(net)) reason = 'net_mismatch';
        else reason = 'duplicate_count_mismatch';
      } else if (!pNets || pNets.size === 0) {
        reason = 'component_missing_in_protel_blocks';
      } else if (!pNets.has(net)) {
        reason = 'net_mismatch';
      } else {
        reason = 'duplicate_count_mismatch';
      }
      for (let c = 0; c < actN - expN; c++) {
        falsePositives.push({
          pinKey,
          designator,
          pinNumber,
          protelNet: pNets ? Array.from(pNets).sort((a, b) => a.localeCompare(b)).join('|') : null,
          hsgNet: net,
          reason,
          detail: formatPair(designator, pinNumber, net),
        });
      }
    }
  }

  // Pin-level breakdown including NC and floating pins (explicit, never ignored).
  const connectedPinUnion = new Set([...expectedNetsByPin.keys(), ...actualNetsByPin.keys()]);
  let connectedPinExactMatches = 0;
  for (const pk of connectedPinUnion) {
    const pSet = expectedNetsByPin.get(pk);
    const hSet = actualNetsByPin.get(pk);
    if (!pSet || !hSet) continue;
    const pStr = JSON.stringify(Array.from(pSet).sort((a, b) => a.localeCompare(b)));
    const hStr = JSON.stringify(Array.from(hSet).sort((a, b) => a.localeCompare(b)));
    if (pStr === hStr) connectedPinExactMatches++;
  }

  const allPinUnion = new Set([...hsgPinMeta.keys(), ...expectedNetsByPin.keys()]);
  let allPinEquivalentMatches = 0;
  const ncInHsgButConnectedInProtel = [];
  const ncInHsgAbsentFromProtelNets = [];
  const floatingInHsgButConnectedInProtel = [];
  const floatingInHsgAbsentFromProtelNets = [];
  for (const pk of Array.from(allPinUnion).sort((a, b) => a.localeCompare(b))) {
    const pSet = expectedNetsByPin.get(pk);
    const hSet = actualNetsByPin.get(pk);
    const hMeta = hsgPinMeta.get(pk);
    if (hMeta?.noConnect) {
      if (pSet && pSet.size > 0) ncInHsgButConnectedInProtel.push({ pinKey: pk, protelNets: Array.from(pSet).sort() });
      else ncInHsgAbsentFromProtelNets.push(pk);
    } else if (hMeta?.floating) {
      if (pSet && pSet.size > 0) floatingInHsgButConnectedInProtel.push({ pinKey: pk, protelNets: Array.from(pSet).sort() });
      else floatingInHsgAbsentFromProtelNets.push(pk);
    }
    const pStr = pSet ? JSON.stringify(Array.from(pSet).sort((a, b) => a.localeCompare(b))) : '';
    const hStr = hSet ? JSON.stringify(Array.from(hSet).sort((a, b) => a.localeCompare(b))) : '';
    if (pStr === hStr) allPinEquivalentMatches++;
  }

  const exactMetrics = computePrf(exactTp, totalExpectedPairs, totalActualPairs);
  const unnamedSet = new Set(parsedProtel.unnamedNets);
  const unnamedDiagnostic = analyzeUnnamedNetBijection(expectedEntries, actualEntries, unnamedSet);

  const exactAllMatched =
    exactMetrics.fp === 0 &&
    exactMetrics.fn === 0 &&
    missingComponentsInHsg.length === 0 &&
    extraComponentsInHsg.length === 0 &&
    hsgPcbOnlyComps.length === 0 &&
    parsedProtel.duplicatePinAssignments.length === 0 &&
    hsgDuplicatePins.length === 0 &&
    parsedProtel.unparsedLines.length === 0 &&
    parsedProtel.errors.length === 0;

  return {
    exactAllMatched,
    metrics: exactMetrics,
    connectedPinAccuracy: {
      matchedPins: connectedPinExactMatches,
      unionConnectedPins: connectedPinUnion.size,
      accuracy: connectedPinUnion.size === 0 ? 1 : round6(connectedPinExactMatches / connectedPinUnion.size),
    },
    allPinsIncludingUnconnected: {
      matchedPins: allPinEquivalentMatches,
      totalPinsInUnion: allPinUnion.size,
      accuracy: allPinUnion.size === 0 ? 1 : round6(allPinEquivalentMatches / allPinUnion.size),
    },
    components: {
      protelCount: protelCompSet.size,
      hsgSchematicCount: hsgCompSet.size,
      hsgPcbOnly: hsgPcbOnlyComps,
      missingInHsg: missingComponentsInHsg,
      extraInHsg: extraComponentsInHsg,
    },
    nets: {
      protelNetCount: parsedProtel.nets.length,
      hsgSchematicNetCount: new Set(actualEntries.map((a) => a.net)).size,
      hsgTotalNetCount: hsg.summary?.netCount ?? (hsg.netList?.length ?? 0),
      protelUnnamedNets: parsedProtel.unnamedNets,
      hsgSyntheticNets: Array.from(new Set(hsgSyntheticNetPins.map((x) => x.net))).sort((a, b) => a.localeCompare(b)),
    },
    boundaries: {
      noConnectPins: {
        hsgCount: hsgNcPins.length,
        absentFromProtelNetsCount: ncInHsgAbsentFromProtelNets.length,
        connectedInProtelCount: ncInHsgButConnectedInProtel.length,
        connectedInProtel: ncInHsgButConnectedInProtel,
        note: 'Protel2 net blocks omit unconnected/NC pins (no explicit NC block). HSG stores noConnect pins with net="". Any NC pin that appears inside a Protel2 net block is reported as FN mismatch and never suppressed.',
      },
      floatingPins: {
        hsgCount: hsgFloatingPins.length,
        absentFromProtelNetsCount: floatingInHsgAbsentFromProtelNets.length,
        connectedInProtelCount: floatingInHsgButConnectedInProtel.length,
        connectedInProtel: floatingInHsgButConnectedInProtel,
        note: 'HSG floating pins (no NC flag, empty net) have net="". If Protel2 assigns any net to them, they appear as FN mismatch.',
      },
      unnamedNets: {
        protelUnnamedCount: unnamedDiagnostic.protelUnnamedNetCount,
        hsgSyntheticCount: unnamedDiagnostic.hsgSyntheticNetCount,
        note: 'Primary precision/recall require exact net name equality. Secondary unnamedNetBijectionDiagnostic checks strict 1-to-1 pin-set bijection strictly between unnamed/synthetic nets (never remapping named nets).',
        bijectionDiagnostic: unnamedDiagnostic,
      },
      duplicates: {
        protelDuplicatePinAssignments: parsedProtel.duplicatePinAssignments,
        hsgDuplicatePins,
      },
      hsgNetNameConflicts: hsg.discrepancies?.netNameConflicts ?? [],
    },
    diffs: {
      falseNegatives,
      falsePositives,
    },
  };
}

/**
 * Inspect raw `.esch2` documents to record special symbol counts (virtual power flags, frames, net ports).
 * Strictly observational metadata; never used to suppress comparison mismatches.
 */
export function inspectSchematicBoundaryMetadata(projectDir) {
  const manifest = resolveEprj3Project(projectDir);
  const symbolDocTypes = {};
  const counts = {
    sheetCount: manifest.schematicPages.length,
    schematicCount: new Set(manifest.schematicPages.map((p) => p.schematicName)).size,
    virtualPowerFlagInstances: 0, // docType 18 or 19
    netPortInstances: 0,          // docType 22
    drawingFrameInstances: 0,     // docType 20 or 21
    componentInstances: 0,        // docType 2 / others
  };
  const virtualPowerNames = new Set();

  for (const page of manifest.schematicPages) {
    const parsed = parseStreamFile(page.filePath, { replayTombstones: true });
    const symMap = new Map();
    for (const doc of parsed.documents) {
      if (doc.docType === 'SYMBOL' && doc.uuid) {
        const meta = doc.records.find((r) => r.header.type === 'META');
        const dt = Number(meta?.payload?.docType ?? 2);
        const title = String(meta?.payload?.title ?? '');
        symMap.set(doc.uuid, { dt, title });
        symbolDocTypes[String(dt)] = (symbolDocTypes[String(dt)] ?? 0) + 1;
      }
    }
    const schPage = parsed.documents.find((d) => d.docType === 'SCH_PAGE');
    if (!schPage) continue;
    const attrs = new Map();
    for (const r of schPage.records) {
      if (r.header.type === 'ATTR' && r.payload?.parentId && r.payload.key) {
        const pid = String(r.payload.parentId);
        if (!attrs.has(pid)) attrs.set(pid, {});
        attrs.get(pid)[String(r.payload.key)] = String(r.payload.value ?? '');
      }
    }
    for (const r of schPage.records) {
      if (r.header.type !== 'COMPONENT' || !r.header.id) continue;
      const a = attrs.get(r.header.id) ?? {};
      const sym = a.Symbol ? symMap.get(a.Symbol) : undefined;
      const dt = sym ? sym.dt : (a['Title Block'] !== undefined || !a['Unique ID'] ? 20 : 2);
      if (dt === 18 || dt === 19) {
        counts.virtualPowerFlagInstances++;
        const netName = (a['Global Net Name'] || a.Name || a.Value || sym?.title || '').trim();
        if (netName) virtualPowerNames.add(netName);
      } else if (dt === 22) {
        counts.netPortInstances++;
      } else if (dt === 20 || dt === 21) {
        counts.drawingFrameInstances++;
      } else {
        counts.componentInstances++;
      }
    }
  }

  return {
    ...counts,
    symbolDocTypes,
    virtualPowerNames: Array.from(virtualPowerNames).sort((a, b) => a.localeCompare(b)),
    multiSheetBoundaryNote: counts.sheetCount > 1
      ? 'Multi-sheet project detected: verify whether HSG per-sheet UnionFind merges cross-sheet unnamed nets/netports identically to EDA SCH_Netlist (which is queried after opening allPages[0]).'
      : 'Single-sheet project: no cross-sheet stitching occurs in this sample; multi-sheet HSG currently runs per-sheet UnionFind and merges only identical explicit net names across sheets.',
  };
}

function runInspectCli(projectCopyDir) {
  const stdout = execFileSync(
    process.execPath,
    [CLI_BIN, 'inspect', projectCopyDir, '--full', '--json'],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      windowsHide: true,
    },
  );
  return JSON.parse(stdout);
}

function fetchProtel2NetlistFromEda(runner, sessionId, timeoutMs) {
  const remoteCode = `
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('m1-' + Math.random(), ms, r));
let projInfo = null;
for (let i = 0; i < 30; i++) {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && typeof cur.uuid === 'string' && cur.uuid.trim()) {
    if ((await eda.dmt_Project.waitForReady(cur.uuid, 30000)) !== true) {
      throw new Error('Project not ready');
    }
    projInfo = cur;
    break;
  }
  await sleep(1000);
}
if (!projInfo || typeof projInfo.uuid !== 'string' || !projInfo.uuid.trim()) {
  throw new Error('Timed out waiting for project to load');
}
const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
const allPages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (!Array.isArray(allPages) || allPages.length === 0) {
  throw new Error('Project has no schematic pages');
}
const firstPage = allPages[0];
const tabId = await eda.dmt_EditorControl.openDocument(firstPage.uuid);
if (typeof tabId !== 'string' || !tabId.trim()) {
  throw new Error('Failed to open schematic page ' + firstPage.uuid);
}
const ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000);
if (ready !== true) {
  throw new Error('Schematic page did not become ready: ' + String(ready));
}
if ((await eda.dmt_EditorControl.activateDocument(tabId)) === false) {
  throw new Error('Failed to activate schematic page tab ' + tabId);
}
const synced = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
if (synced?.ok !== true) {
  throw new Error('Schematic documents did not reach consistent state: ' + JSON.stringify(synced));
}
if (typeof eda.sch_Netlist?.getNetlist !== 'function') {
  throw new Error('eda.sch_Netlist.getNetlist is unavailable in this client version');
}
const rawNetlist = await eda.sch_Netlist.getNetlist('Protel2');
if (typeof rawNetlist !== 'string' || rawNetlist.trim().length === 0) {
  throw new Error('eda.sch_Netlist.getNetlist("Protel2") returned empty or non-string output');
}
const editorVersion = typeof eda.sys_Environment?.getEditorCurrentVersion === 'function'
  ? eda.sys_Environment.getEditorCurrentVersion()
  : null;
return {
  projectUuid: projInfo.uuid,
  editorVersion,
  schematicCount: Array.isArray(schematics) ? schematics.length : null,
  pageCount: allPages.length,
  pages: allPages.map((p) => ({ uuid: p.uuid ?? null, name: p.name ?? null, title: p.title ?? null })),
  activeTabId: tabId,
  rawNetlist,
};
`;
  const res = runner.invoke(sessionId, remoteCode, timeoutMs);
  if (!res.ok || !res.value || typeof res.value.rawNetlist !== 'string') {
    throw new Error(`SCH_Netlist.getNetlist('Protel2') failed: ${JSON.stringify(res.error ?? res)}`);
  }
  return res.value;
}

export function buildSnippet(text, maxLines = 60, focusLineNumbers = []) {
  const lines = String(text ?? '').split(/\r?\n/);
  const truncated = lines.length > maxLines;
  const preview = lines.slice(0, maxLines).join('\n');
  const outOfRange = Array.from(
    new Set(focusLineNumbers.filter((n) => Number.isInteger(n) && n > maxLines && n <= lines.length)),
  ).sort((a, b) => a - b);

  const contextWindows = [];
  for (const ln of outOfRange.slice(0, 5)) {
    const start = Math.max(1, ln - 3);
    const end = Math.min(lines.length, ln + 3);
    contextWindows.push({
      focusLine: ln,
      startLine: start,
      endLine: end,
      text: lines.slice(start - 1, end).join('\n'),
    });
  }

  return {
    lineCount: lines.length,
    truncated,
    preview,
    ...(contextWindows.length > 0 ? { contextWindows } : {}),
  };
}

function parseCliArgs(argv) {
  let examplesDir = path.join(REPO_ROOT, 'examples');
  let outFile = null;
  let archiveDir = null;
  let executable = null;
  let timeoutMs = 90_000;
  let asJson = false;
  let reportOnly = false;
  const projects = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--examples' && argv[i + 1]) {
      examplesDir = path.resolve(argv[++i]);
    } else if (arg === '--project' && argv[i + 1]) {
      projects.push(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      outFile = path.resolve(argv[++i]);
    } else if (arg === '--archive-dir' && argv[i + 1]) {
      archiveDir = path.resolve(argv[++i]);
    } else if (arg === '--executable' && argv[i + 1]) {
      executable = argv[++i];
    } else if (arg === '--timeout-ms' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (!Number.isInteger(parsed) || parsed < 1000) {
        throw new Error(`Invalid --timeout-ms value: ${argv[i]}`);
      }
      timeoutMs = parsed;
    } else if (arg === '--json') {
      asJson = true;
    } else if (arg === '--report-only') {
      reportOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    help: false,
    examplesDir,
    projects: projects.length > 0 ? projects : EXPECTED_PROJECTS,
    outFile,
    archiveDir,
    executable,
    timeoutMs,
    asJson,
    reportOnly,
  };
}

function getHelp() {
  return [
    'Usage: node scripts/measure-m1.mjs [options]',
    '',
    'Independent M1 quantification: opens isolated copies of benchmark .eprj3 projects via',
    'LcedaRunner (headless), invokes eda.sch_Netlist.getNetlist("Protel2"), parses native',
    'Protel2 pin-net pairs, and compares them strictly against `circuitguard inspect` HSG.',
    '',
    'Options:',
    '  --examples <dir>     Benchmark examples root (default: examples)',
    '  --project <folder>   Measure specific project folder (repeatable; default: all 8)',
    '  --out <file.json>    Write full JSON report to file',
    '  --archive-dir <dir>  Archive sanitized raw Protel2 netlists (<project>.protel2.net)',
    '  --executable <path>  Explicit lceda-pro / easyeda-pro binary path',
    '  --timeout-ms <ms>    Per-project invoke timeout in ms (default: 90000)',
    '  --json               Print full JSON report to stdout',
    '  --report-only        Exit 0 even if mismatches are found (still fails on EDA/parse/integrity errors)',
    '  -h, --help           Show help',
  ].join('\n');
}

function formatMarkdownSummary(report) {
  const lines = [];
  lines.push('# M1 Independent Quantification Report');
  lines.push('');
  lines.push(`- Timestamp: ${report.timestamp}`);
  lines.push(`- Node: ${report.node}`);
  lines.push(`- EDA Executable: ${report.environment.executable}`);
  lines.push(`- EDA Bridge Version: ${report.environment.bridgeVersion ?? 'unknown'} (versionMatch=${report.environment.versionMatch})`);
  lines.push(`- EDA Mode: ${report.environment.mode ?? 'unknown'}`);
  lines.push("- Ground Truth API: `eda.sch_Netlist.getNetlist('Protel2')` (note: deprecated in client doc in favor of `SCH_ManufactureData.getNetlistFile`, queried explicitly per assignment)");
  lines.push(`- Projects Checked: ${report.totals.projectsSucceeded}/${report.totals.projectsAttempted} | Source Unchanged: ${report.totals.allSourcesUnchanged} | Created Sessions Closed: ${report.totals.allCreatedSessionsClosed} | Final Session Check OK: ${report.finalSessionCheckOk}`);
  lines.push(`- Exact Pin-Net Micro Metrics: TP=${report.totals.exactMicro.tp}, FP=${report.totals.exactMicro.fp}, FN=${report.totals.exactMicro.fn}, Precision=${report.totals.exactMicro.precision}, Recall=${report.totals.exactMicro.recall}, F1=${report.totals.exactMicro.f1}`);
  lines.push(`- Exact Pin-Net Macro Average: Precision=${report.totals.exactMacro.precision}, Recall=${report.totals.exactMacro.recall}, F1=${report.totals.exactMacro.f1}`);
  lines.push('');
  lines.push('| Project | Status | Sheets | Comps (P/H) | Nets (P/Hsch/Htot) | Pairs (P/H) | TP/FP/FN | Precision | Recall | NC (H) | Unnamed (P/H) | SrcUnchanged |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const r of report.results) {
    if (!r.ok) {
      lines.push(`| \`${r.project}\` | ERROR | - | - | - | - | - | - | - | - | - | ${r.sourceUnchanged} |`);
      continue;
    }
    const c = r.comparison;
    const m = c.metrics;
    lines.push(
      `| \`${r.project}\` | ${c.exactAllMatched ? 'EXACT_MATCH' : 'MISMATCH'} | ${r.boundaryMetadata.sheetCount} | ${c.components.protelCount}/${c.components.hsgSchematicCount} | ${c.nets.protelNetCount}/${c.nets.hsgSchematicNetCount}/${c.nets.hsgTotalNetCount} | ${m.expectedCount}/${m.actualCount} | ${m.tp}/${m.fp}/${m.fn} | ${m.precision} | ${m.recall} | ${c.boundaries.noConnectPins.hsgCount} | ${c.boundaries.unnamedNets.protelUnnamedCount}/${c.boundaries.unnamedNets.hsgSyntheticCount} | ${r.sourceUnchanged} |`,
    );
  }
  lines.push('');
  lines.push('## Explicit Boundaries');
  lines.push('- **NC pins**: Protel2 net blocks omit unconnected/NC pins; HSG records `noConnect: true` with `net: ""`. Any NC pin appearing inside a Protel2 net block is counted as FN mismatch and never ignored.');
  lines.push('- **Unnamed nets**: Primary metrics require exact net name equality. A secondary `bijectionDiagnostic` checks strict 1-to-1 pin-set equality only between Protel2 auto-generated unnamed nets and HSG `$NET_*` synthetic nets.');
  lines.push('- **Virtual power symbols**: Power/ground flag symbols (`docType` 18/19) and drawing frames (`docType` 20/21) are excluded as components by both Protel2 netlists and HSG; flag net names propagate onto connected pins. Counts are recorded purely as metadata.');
  lines.push('- **Multi-sheet boundaries**: All 8 benchmark projects are inspected for sheet count; HSG runs per-sheet UnionFind and merges only identical explicit net names across sheets.');

  const snippets = report.results.filter((r) => r.rawSanitizedSnippet);
  if (snippets.length > 0) {
    lines.push('');
    lines.push('## Sanitized Raw Protel2 Snippets (Parse Uncertainty)');
    for (const r of snippets) {
      lines.push(`### ${r.project}`);
      lines.push('```text');
      lines.push(r.rawSanitizedSnippet.preview);
      lines.push('```');
      if (r.rawSanitizedSnippet.contextWindows) {
        for (const win of r.rawSanitizedSnippet.contextWindows) {
          lines.push(`Lines ${win.startLine}-${win.endLine} (focus line ${win.focusLine}):`);
          lines.push('```text');
          lines.push(win.text);
          lines.push('```');
        }
      }
    }
  }
  return lines.join('\n');
}

function summarizeTotals(results) {
  const succeeded = results.filter((r) => r.ok && r.comparison);
  let tp = 0;
  let expected = 0;
  let actual = 0;
  let sumP = 0;
  let sumR = 0;
  let sumF1 = 0;
  let exactProjects = 0;
  let diagTp = 0;
  let diagExpected = 0;
  let diagActual = 0;
  let totalHsgNcPins = 0;
  let totalHsgFloatingPins = 0;
  let totalProtelUnnamedNets = 0;
  let totalHsgSyntheticNets = 0;
  let totalMissingComponents = 0;
  let totalExtraComponents = 0;

  for (const r of succeeded) {
    const c = r.comparison;
    const m = c.metrics;
    tp += m.tp;
    expected += m.expectedCount;
    actual += m.actualCount;
    sumP += m.precision;
    sumR += m.recall;
    sumF1 += m.f1;
    if (c.exactAllMatched) exactProjects++;

    const dm = c.boundaries.unnamedNets.bijectionDiagnostic.metrics;
    diagTp += dm.tp;
    diagExpected += dm.expectedCount;
    diagActual += dm.actualCount;

    totalHsgNcPins += c.boundaries.noConnectPins.hsgCount;
    totalHsgFloatingPins += c.boundaries.floatingPins.hsgCount;
    totalProtelUnnamedNets += c.boundaries.unnamedNets.protelUnnamedCount;
    totalHsgSyntheticNets += c.boundaries.unnamedNets.hsgSyntheticCount;
    totalMissingComponents += c.components.missingInHsg.length;
    totalExtraComponents += c.components.extraInHsg.length;
  }

  const n = succeeded.length;
  return {
    projectsAttempted: results.length,
    projectsSucceeded: n,
    projectsFailed: results.length - n,
    exactMatchProjects: exactProjects,
    allSourcesUnchanged: results.every((r) => r.sourceUnchanged === true),
    allCreatedSessionsClosed: results.every((r) => r.sessionClosed === true),
    totalHsgNcPins,
    totalHsgFloatingPins,
    totalProtelUnnamedNets,
    totalHsgSyntheticNets,
    totalMissingComponents,
    totalExtraComponents,
    exactMicro: computePrf(tp, expected, actual),
    exactMacro: {
      sampleProjects: n,
      precision: n === 0 ? 0 : round6(sumP / n),
      recall: n === 0 ? 0 : round6(sumR / n),
      f1: n === 0 ? 0 : round6(sumF1 / n),
    },
    unnamedBijectionDiagnosticMicro: computePrf(diagTp, diagExpected, diagActual),
  };
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(`${getHelp()}\n`);
    return 0;
  }

  const runner = new LcedaRunner(opts.executable ? { executable: opts.executable } : {});
  const doctorRes = runner.doctor();
  if (!doctorRes.ok || !doctorRes.value?.connected) {
    throw new Error(`EDA bridge not connected: ${JSON.stringify(doctorRes)}`);
  }
  const modeRes = runner.modeQuery();
  const initialSessionsRes = runner.sessionList();
  if (!initialSessionsRes.ok || !Array.isArray(initialSessionsRes.value)) {
    throw new Error(`Failed to list existing EDA sessions before opening copies: ${JSON.stringify(initialSessionsRes)}`);
  }
  const preExistingSessionIds = new Set(initialSessionsRes.value.map((s) => s.sessionId));

  if (opts.archiveDir) {
    fs.mkdirSync(opts.archiveDir, { recursive: true });
  }

  const createdSessionIds = [];
  const results = [];

  for (const project of opts.projects) {
    const srcDir = path.join(opts.examplesDir, project);
    if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
      results.push({
        project,
        ok: false,
        sourceUnchanged: null,
        sessionClosed: true,
        error: `Project directory not found: ${sanitizeExportText(srcDir)}`,
      });
      continue;
    }

    const startedAt = performance.now();
    const beforeDigest = computeProjectDigest(srcDir);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `cg-m1-${project}-`));
    let sessionId = null;
    let sessionClosed = true;
    let closeError = null;
    let cleanupError = null;
    let archivedPath = null;

    try {
      copyProjectToEmptyDir(srcDir, tmpDir);
      const hsg = runInspectCli(tmpDir);
      const boundaryMetadata = inspectSchematicBoundaryMetadata(tmpDir);

      const opened = runner.open(tmpDir, true);
      if (!opened.ok || !opened.value?.sessionId) {
        throw new Error(`Failed to open headless EDA session: ${JSON.stringify(opened.error ?? opened)}`);
      }
      sessionId = opened.value.sessionId;
      if (!preExistingSessionIds.has(sessionId)) {
        createdSessionIds.push(sessionId);
      }
      sessionClosed = false;

      const edaOut = fetchProtel2NetlistFromEda(runner, sessionId, opts.timeoutMs);
      const sanitizedRaw = sanitizeExportText(edaOut.rawNetlist, [tmpDir, srcDir]);

      if (opts.archiveDir) {
        const dest = path.join(opts.archiveDir, `${project}.protel2.net`);
        fs.writeFileSync(dest, sanitizedRaw, 'utf8');
        archivedPath = path.relative(REPO_ROOT, dest).replace(/\\/g, '/');
        if (archivedPath.startsWith('..')) archivedPath = sanitizeExportText(dest);
      }

      const parsed = parseProtel2Netlist(edaOut.rawNetlist);
      const comparison = comparePinNetPairs(parsed, hsg);
      const needsSnippet = !parsed.ok || parsed.warnings.length > 0 || parsed.unparsedLines.length > 0 || !comparison.exactAllMatched;
      const focusLines = parsed.unparsedLines.map((u) => u.lineNumber);

      results.push({
        project,
        ok: true,
        durationMs: Math.round(performance.now() - startedAt),
        editorVersion: edaOut.editorVersion,
        edaPages: edaOut.pages,
        edaSchematicCount: edaOut.schematicCount,
        edaPageCount: edaOut.pageCount,
        archivedProtel2Path: archivedPath,
        boundaryMetadata,
        parseSummary: {
          ok: parsed.ok,
          stats: parsed.stats,
          warnings: parsed.warnings.map((w) => sanitizeExportText(w, [tmpDir, srcDir])),
          errors: parsed.errors.map((e) => sanitizeExportText(e, [tmpDir, srcDir])),
          unparsedLines: parsed.unparsedLines.map((u) => ({
            lineNumber: u.lineNumber,
            context: u.context,
            text: sanitizeExportText(u.text, [tmpDir, srcDir]),
          })),
        },
        comparison,
        rawSanitizedSnippet: needsSnippet ? buildSnippet(sanitizedRaw, 60, focusLines) : null,
        sessionIdCreated: sessionId,
        sessionClosed: false,
        closeError: null,
        cleanupError: null,
        sourceDigestBefore: beforeDigest.rootSha256,
        sourceDigestAfter: null,
        sourceUnchanged: null,
      });
    } catch (err) {
      results.push({
        project,
        ok: false,
        durationMs: Math.round(performance.now() - startedAt),
        error: sanitizeExportText(err instanceof Error ? err.message : String(err), [tmpDir, srcDir]),
        sessionIdCreated: sessionId,
        sessionClosed: sessionId === null,
        closeError: null,
        cleanupError: null,
        sourceDigestBefore: beforeDigest.rootSha256,
        sourceDigestAfter: null,
        sourceUnchanged: null,
      });
    } finally {
      const entry = results[results.length - 1];
      if (sessionId && !preExistingSessionIds.has(sessionId)) {
        try {
          const closed = runner.closeSession(sessionId, true);
          if (closed.ok) {
            sessionClosed = true;
          } else {
            closeError = sanitizeExportText(JSON.stringify(closed.error ?? closed), [tmpDir, srcDir]);
          }
        } catch (err) {
          closeError = sanitizeExportText(err instanceof Error ? err.message : String(err), [tmpDir, srcDir]);
        }
        if (entry && entry.project === project) {
          entry.sessionClosed = sessionClosed;
          entry.closeError = closeError;
        }
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (err) {
        cleanupError = sanitizeExportText(err instanceof Error ? err.message : String(err), [tmpDir, srcDir]);
      }
      if (entry && entry.project === project) {
        entry.cleanupError = cleanupError;
      }
      try {
        const afterDigest = computeProjectDigest(srcDir);
        const unchanged = afterDigest.rootSha256 === beforeDigest.rootSha256;
        if (entry && entry.project === project) {
          entry.sourceDigestAfter = afterDigest.rootSha256;
          entry.sourceUnchanged = unchanged;
        }
      } catch (err) {
        if (entry && entry.project === project) {
          entry.sourceUnchanged = false;
          entry.sourceDigestError = sanitizeExportText(err instanceof Error ? err.message : String(err), [tmpDir, srcDir]);
        }
      }
    }
  }

  // Final check: confirm none of our created sessions remain active/open.
  const finalSessionsRes = runner.sessionList();
  const finalSessionCheckOk = Boolean(finalSessionsRes.ok && Array.isArray(finalSessionsRes.value));
  const stillOpenCreatedSessions = finalSessionCheckOk
    ? finalSessionsRes.value
        .filter((s) => createdSessionIds.includes(s.sessionId) && s.status !== 'closed')
        .map((s) => ({ sessionId: s.sessionId, status: s.status }))
    : [];

  const totals = summarizeTotals(results);
  const report = {
    timestamp: new Date().toISOString(),
    node: process.version,
    environment: {
      executable: runner.getExecutable(),
      bridgeVersion: doctorRes.value.bridgeVersion ?? null,
      versionMatch: doctorRes.value.versionMatch ?? null,
      mode: modeRes.ok ? modeRes.value?.mode ?? null : null,
    },
    apiNote: 'Uses eda.sch_Netlist.getNetlist("Protel2") confirmed via local doc api (deprecated in favor of SCH_ManufactureData.getNetlistFile; both share the same netlist bus per client doc).',
    finalSessionCheckOk,
    finalSessionCheckError: finalSessionCheckOk ? null : sanitizeExportText(JSON.stringify(finalSessionsRes.error ?? finalSessionsRes)),
    stillOpenCreatedSessions,
    totals,
    results,
  };

  if (opts.outFile) {
    fs.mkdirSync(path.dirname(opts.outFile), { recursive: true });
    fs.writeFileSync(opts.outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  if (opts.asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatMarkdownSummary(report)}\n`);
    if (opts.outFile) {
      process.stdout.write(`\nFull JSON report written -> ${opts.outFile}\n`);
    }
  }

  const hasHardFailure =
    totals.projectsFailed > 0 ||
    !totals.allSourcesUnchanged ||
    !totals.allCreatedSessionsClosed ||
    !finalSessionCheckOk ||
    stillOpenCreatedSessions.length > 0 ||
    results.some((r) => r.ok && !r.parseSummary.ok);

  if (hasHardFailure) return 1;
  if (!opts.reportOnly && totals.exactMatchProjects !== totals.projectsSucceeded) return 1;
  return 0;
}

const isDirectMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectMain) {
  try {
    process.exitCode = main();
  } catch (err) {
    process.stderr.write(`[measure-m1] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
