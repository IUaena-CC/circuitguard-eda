import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHardwareSemanticGraph } from '../src/parser/index.ts';
import { createEmptySpecCache, enrichHsgSpecs } from '../src/specs/index.ts';
import { getToolByName } from '../src/tools/registry.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const DEFAULT_TRUTH_PATH = path.join(repoRoot, 'benchmarks', 'quantitative', 'm2-truth.json');

function parseArgs(argv) {
  const opts = {
    truthPath: DEFAULT_TRUTH_PATH,
    outPath: null,
    strictExit: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--truth' && argv[i + 1]) {
      opts.truthPath = path.resolve(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outPath = path.resolve(argv[++i]);
    } else if (arg === '--strict-exit') {
      opts.strictExit = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown or incomplete CLI argument: ${arg}`);
    }
  }
  return opts;
}

function getPathValue(obj, fieldPath) {
  if (!obj || typeof obj !== 'object') return undefined;
  const parts = String(fieldPath).split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function parseRangeString(raw) {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*V?\s*-\s*(-?\d+(?:\.\d+)?)\s*V\b/i);
  if (!m) return null;
  const min = Number(m[1]);
  const max = Number(m[2]);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { min, max };
}

function compareValue(actual, item) {
  const comparator = item.comparator;
  const expected = item.expected;
  const tol = item.tolerance ?? { type: 'exact' };

  if (actual === undefined) {
    return { ok: false, missing: true, reason: 'field_missing' };
  }

  if (comparator === 'exact') {
    const ok = actual === expected;
    return {
      ok,
      missing: actual === null && expected !== null,
      reason: ok ? 'exact_match' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    };
  }

  if (comparator === 'non_empty_array') {
    if (!Array.isArray(actual)) {
      return { ok: false, missing: actual === null, reason: `expected array, got ${JSON.stringify(actual)}` };
    }
    const isNonEmpty = actual.length > 0;
    const ok = isNonEmpty === expected;
    return {
      ok,
      missing: false,
      reason: ok
        ? isNonEmpty
          ? `non_empty_array (length=${actual.length})`
          : 'empty_array'
        : `expected nonEmpty=${expected}, got array length=${actual.length}`,
    };
  }

  if (comparator === 'number') {
    if (actual === null) {
      return { ok: false, missing: true, reason: 'value_is_null' };
    }
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      return { ok: false, missing: false, reason: `non_numeric_value: ${JSON.stringify(actual)}` };
    }
    const diff = Math.abs(actual - expected);
    if (tol.type === 'rel') {
      const limit = Math.max(Math.abs(expected) * tol.value, 1e-18);
      const ok = diff <= limit;
      return {
        ok,
        missing: false,
        diff,
        reason: ok ? `within_rel_tol (${tol.value})` : `diff=${diff} exceeds rel limit=${limit}`,
      };
    }
    const limit = tol.type === 'abs' ? tol.value : 0;
    const ok = diff <= limit;
    return {
      ok,
      missing: false,
      diff,
      reason: ok ? `within_abs_tol (${limit})` : `diff=${diff} exceeds abs limit=${limit}`,
    };
  }

  if (comparator === 'range_string') {
    if (actual === null) {
      return { ok: false, missing: true, reason: 'value_is_null' };
    }
    const parsed = parseRangeString(actual);
    if (!parsed) {
      return { ok: false, missing: false, reason: `unparseable_range: ${JSON.stringify(actual)}` };
    }
    const limit = tol.type === 'abs' ? tol.value : 0;
    const dMin = Math.abs(parsed.min - expected.min);
    const dMax = Math.abs(parsed.max - expected.max);
    const ok = dMin <= limit && dMax <= limit;
    return {
      ok,
      missing: false,
      reason: ok
        ? `range_within_tol (${limit})`
        : `expected [${expected.min}, ${expected.max}], got [${parsed.min}, ${parsed.max}]`,
    };
  }

  return { ok: false, missing: false, reason: `unsupported_comparator: ${String(comparator)}` };
}

function roundRate(passed, total) {
  if (total === 0) return null;
  return Math.round((passed / total) * 10000) / 10000;
}

function summarizeRows(rows) {
  const total = rows.length;
  const passed = rows.filter((r) => r.status === 'pass').length;
  const failed = total - passed;
  const missing = rows.filter((r) => r.missing).length;
  return {
    total,
    passed,
    failed,
    missing,
    passRate: roundRate(passed, total),
  };
}

function summarizeUnknownRows(rows) {
  const total = rows.length;
  const passed = rows.filter((r) => r.passed).length;
  const hallucinatedKnown = rows.filter((r) => r.enrichActual?.specStatus === 'KNOWN').length;
  const queryToolDisagreed = rows.filter((r) => r.queryToolAgreed === false).length;
  return {
    total,
    passed,
    failed: total - passed,
    hallucinatedKnown,
    unknownAccuracy: roundRate(passed, total),
    queryToolDisagreed,
  };
}

function runWithTempHsgJson(hsg, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-m2-'));
  const hsgPath = path.join(tmpDir, 'hsg.json');
  try {
    fs.writeFileSync(hsgPath, JSON.stringify({ ...hsg, projectDir: tmpDir }, null, 2), 'utf8');
    return fn(hsgPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function runM2Benchmark(truthPath = DEFAULT_TRUTH_PATH) {
  const truth = JSON.parse(fs.readFileSync(truthPath, 'utf8'));
  const queryTool = getToolByName('query_lcsc_specs');
  const extractTool = getToolByName('extract_datasheet_constraints');
  if (!queryTool) throw new Error('Tool query_lcsc_specs not found in registry');
  if (!extractTool) throw new Error('Tool extract_datasheet_constraints not found in registry');

  const hsgCache = new Map();
  const enrichCache = new Map();
  const queryCache = new Map();

  async function loadExample(exampleDir) {
    if (hsgCache.has(exampleDir)) return;
    const absDir = path.resolve(repoRoot, exampleDir);
    const hsg = buildHardwareSemanticGraph(absDir);
    const enriched = enrichHsgSpecs(hsg, { specCache: createEmptySpecCache() });
    const queried = await queryTool.execute({ projectPath: absDir });
    hsgCache.set(exampleDir, hsg);
    enrichCache.set(exampleDir, new Map(enriched.map((c) => [c.designator, c])));
    queryCache.set(exampleDir, new Map(queried.components.map((c) => [c.designator, c])));
  }

  // 1. Evaluate known OEM datasheet parameter items
  const itemResults = [];
  for (const item of truth.items ?? []) {
    await loadExample(item.exampleDir);
    const enrichedComp = enrichCache.get(item.exampleDir).get(item.designator) ?? null;
    const queriedComp = queryCache.get(item.exampleDir).get(item.designator) ?? null;

    const checks = {};
    if (item.apiSurface === 'enrichHsgSpecs' || item.apiSurface === 'both') {
      const actual = getPathValue(enrichedComp, item.field);
      checks.enrichHsgSpecs = { actual: actual === undefined ? null : actual, ...compareValue(actual, item) };
    }
    if (item.apiSurface === 'query_lcsc_specs' || item.apiSurface === 'both') {
      const actual = getPathValue(queriedComp, item.field);
      checks.query_lcsc_specs = { actual: actual === undefined ? null : actual, ...compareValue(actual, item) };
    }

    const checkList = Object.values(checks);
    const allOk = checkList.length > 0 && checkList.every((c) => c.ok);
    const anyMissing = checkList.some((c) => c.missing);

    itemResults.push({
      id: item.id,
      exampleDir: item.exampleDir,
      designator: item.designator,
      manufacturer: item.manufacturer,
      mpn: item.mpn,
      lcscPart: item.lcscPart,
      checkGroup: item.checkGroup ?? 'core_datasheet_spec',
      apiSurface: item.apiSurface,
      field: item.field,
      parameterName: item.parameterName,
      expected: item.expected,
      unit: item.unit,
      tolerance: item.tolerance,
      status: allOk ? 'pass' : 'fail',
      missing: anyMissing,
      ambiguous: Boolean(item.ambiguity),
      ambiguity: item.ambiguity ?? null,
      verification: {
        parentConfirmed: Boolean(item.source?.parentConfirmed),
        sourceLevel: item.source?.sourceLevel ?? 'unclassified',
        webCheck: item.source?.webCheck ?? 'not_checked',
        pageRef: item.source?.pageRef ?? 'PENDING_PARENT_VERIFICATION',
        repoCitedUrl: item.source?.repoCitedUrl ?? null,
        officialUrl: item.source?.officialUrl ?? null,
        docCode: item.source?.docCode ?? null,
        sectionHint: item.source?.sectionHint ?? null,
        notes: item.source?.notes ?? null,
      },
      checks,
    });
  }

  // 2. Evaluate UNKNOWN injection anti-hallucination suite on both enrichHsgSpecs & query_lcsc_specs
  const unknownInjections = truth.unknownInjections ?? [];
  const baseHsg = buildHardwareSemanticGraph(path.join(repoRoot, 'examples', '05b_unknown_part_offline'));
  const syntheticHsg = {
    ...baseHsg,
    projectName: 'm2-unknown-injection-synthetic',
    components: [...unknownInjections.map((u) => u.component)],
    componentsByDesignator: Object.fromEntries(
      unknownInjections.map((u) => [u.component.designator, u.component]),
    ),
  };

  const enrichedUnknown = enrichHsgSpecs(syntheticHsg, { specCache: createEmptySpecCache() });
  const enrichedUnknownMap = new Map(enrichedUnknown.map((c) => [c.designator, c]));

  const queriedUnknown = await runWithTempHsgJson(syntheticHsg, async (tmpHsgPath) => {
    return queryTool.execute({ projectPath: tmpHsgPath });
  });
  const queriedUnknownMap = new Map(queriedUnknown.components.map((c) => [c.designator, c]));

  const unknownResults = unknownInjections.map((u) => {
    const des = u.component.designator;
    const e = enrichedUnknownMap.get(des) ?? null;
    const q = queriedUnknownMap.get(des) ?? null;
    const enrichOk = Boolean(
      e &&
        e.specStatus === u.expectedSpecStatus &&
        e.confidence === u.expectedConfidence &&
        e.supplyRange === u.expectedSupplyRange &&
        e.ioTolerance === u.expectedIoTolerance,
    );
    const queryOk = Boolean(
      q &&
        q.specStatus === u.expectedSpecStatus &&
        q.confidence === u.expectedConfidence &&
        q.supplyRange === u.expectedSupplyRange &&
        q.ioTolerance === u.expectedIoTolerance,
    );
    const queryToolAgreed = Boolean(
      e &&
        q &&
        e.specStatus === q.specStatus &&
        e.confidence === q.confidence &&
        e.supplyRange === q.supplyRange &&
        e.ioTolerance === q.ioTolerance,
    );

    return {
      id: u.id,
      designator: des,
      mpn: u.component.mpn ?? null,
      lcscPart: u.component.lcscPart ?? null,
      adversarial: Boolean(u.adversarial),
      description: u.description,
      expected: {
        specStatus: u.expectedSpecStatus,
        confidence: u.expectedConfidence,
        supplyRange: u.expectedSupplyRange,
        ioTolerance: u.expectedIoTolerance,
      },
      enrichActual: e
        ? {
            category: e.category,
            specStatus: e.specStatus,
            confidence: e.confidence,
            supplyRange: e.supplyRange,
            ioTolerance: e.ioTolerance,
            matchedPartFamily: e.datasheetSpec?.partFamily ?? null,
          }
        : null,
      queryActual: q
        ? {
            category: q.category,
            specStatus: q.specStatus,
            confidence: q.confidence,
            supplyRange: q.supplyRange,
            ioTolerance: q.ioTolerance,
          }
        : null,
      passed: enrichOk && queryOk,
      queryToolAgreed,
    };
  });

  // 3. Evaluate extract_datasheet_constraints API on real datasheet text excerpts (plus negative control)
  const extractResults = [];
  for (const c of truth.extractApiCases ?? []) {
    const out = await extractTool.execute({
      datasheetText: c.datasheetText,
      partKey: c.partKey,
    });
    const extracted = out.extracted ?? null;
    const layoutStatus = out.layoutGuidelines?.status ?? null;
    const fieldChecks = {};
    let fieldsOk = true;

    if (c.expectExtracted) {
      if (!extracted) {
        fieldsOk = false;
      } else {
        for (const [k, expVal] of Object.entries(c.expectedFields ?? {})) {
          const actVal = extracted[k];
          const ok =
            typeof expVal === 'number' && typeof actVal === 'number'
              ? Math.abs(actVal - expVal) <= 0.01
              : actVal === expVal;
          fieldChecks[k] = { expected: expVal, actual: actVal ?? null, ok };
          if (!ok) fieldsOk = false;
        }
      }
    } else {
      fieldsOk = extracted === null;
    }

    const layoutOk = layoutStatus === c.expectedLayoutStatus;
    extractResults.push({
      id: c.id,
      manufacturer: c.manufacturer,
      mpn: c.mpn,
      excerptSourceType: c.excerptSourceType,
      officialUrl: c.officialUrl ?? null,
      pageRef: c.pageRef ?? 'PENDING_PARENT_VERIFICATION',
      parentConfirmed: Boolean(c.parentConfirmed),
      expectExtracted: Boolean(c.expectExtracted),
      actualExtracted: extracted,
      expectedLayoutStatus: c.expectedLayoutStatus,
      actualLayoutStatus: layoutStatus,
      fieldChecks,
      passed: fieldsOk && layoutOk,
      notes: c.notes ?? null,
    });
  }

  // Build summaries transparently without hiding failures, ambiguities, or unverified status
  const webCheckBreakdown = {};
  const sourceLevelBreakdown = {};
  for (const r of itemResults) {
    const key = r.verification.webCheck;
    webCheckBreakdown[key] = (webCheckBreakdown[key] ?? 0) + 1;
    const lvl = r.verification.sourceLevel;
    sourceLevelBreakdown[lvl] = (sourceLevelBreakdown[lvl] ?? 0) + 1;
  }

  const byCheckGroup = {};
  for (const r of itemResults) {
    const g = r.checkGroup;
    if (!byCheckGroup[g]) byCheckGroup[g] = [];
    byCheckGroup[g].push(r);
  }
  const byCheckGroupSummary = Object.fromEntries(
    Object.entries(byCheckGroup).map(([k, rows]) => [k, summarizeRows(rows)]),
  );

  const byApiSurface = {};
  for (const r of itemResults) {
    const s = r.apiSurface;
    if (!byApiSurface[s]) byApiSurface[s] = [];
    byApiSurface[s].push(r);
  }
  const byApiSurfaceSummary = Object.fromEntries(
    Object.entries(byApiSurface).map(([k, rows]) => [k, summarizeRows(rows)]),
  );

  const overallRows = summarizeRows(itemResults);
  const nonAmbiguousRows = summarizeRows(itemResults.filter((r) => !r.ambiguous));
  const ambiguousRows = summarizeRows(itemResults.filter((r) => r.ambiguous));
  const parentConfirmedRows = summarizeRows(itemResults.filter((r) => r.verification.parentConfirmed));
  const pendingParentRows = summarizeRows(itemResults.filter((r) => !r.verification.parentConfirmed));

  const distinctManufacturers = Array.from(new Set(itemResults.map((r) => r.manufacturer))).sort();
  const distinctMpns = Array.from(new Set(itemResults.map((r) => r.mpn))).sort();

  const unkAllSummary = summarizeUnknownRows(unknownResults);
  const unkStandardSummary = summarizeUnknownRows(unknownResults.filter((r) => !r.adversarial));
  const unkAdversarialSummary = summarizeUnknownRows(unknownResults.filter((r) => r.adversarial));

  const extractPassed = extractResults.filter((r) => r.passed).length;
  const extractSummary = {
    total: extractResults.length,
    passed: extractPassed,
    failed: extractResults.length - extractPassed,
    passRate: roundRate(extractPassed, extractResults.length),
  };

  const meetsM2PassRate95 = overallRows.passRate !== null && overallRows.passRate >= 0.95;
  const meetsUnknownZeroHallucination =
    unkAllSummary.total >= 5 && unkAllSummary.hallucinatedKnown === 0 && unkAllSummary.passed === unkAllSummary.total;
  const allEvidenceParentConfirmed = pendingParentRows.total === 0 && overallRows.total > 0;

  const gateNotes = [];
  if (!meetsM2PassRate95) {
    gateNotes.push(
      `Overall known-parameter passRate is ${overallRows.passed}/${overallRows.total} (${((overallRows.passRate ?? 0) * 100).toFixed(2)}%), below 95% target.`,
    );
  }
  if (!meetsUnknownZeroHallucination) {
    gateNotes.push(
      `UNKNOWN injection passed ${unkAllSummary.passed}/${unkAllSummary.total} (hallucinatedKnown=${unkAllSummary.hallucinatedKnown}).`,
    );
  }
  if (!allEvidenceParentConfirmed) {
    gateNotes.push(
      `${pendingParentRows.total}/${overallRows.total} truth entries are still pending parent direct PDF/page verification.`,
    );
  }

  return {
    benchmarkId: truth.benchmarkId ?? 'M2-independent-param-truth',
    schemaVersion: 1,
    executedAt: new Date().toISOString(),
    nodeVersion: process.version,
    truthFile: path.relative(repoRoot, truthPath).replace(/\\/g, '/'),
    provenancePolicy: truth.provenancePolicy ?? null,
    summary: {
      knownParams: {
        overall: overallRows,
        nonAmbiguous: nonAmbiguousRows,
        ambiguous: ambiguousRows,
        parentConfirmed: parentConfirmedRows,
        pendingParentVerification: pendingParentRows,
        webCheckBreakdown,
        sourceLevelBreakdown,
        byCheckGroup: byCheckGroupSummary,
        byApiSurface: byApiSurfaceSummary,
        distinctManufacturerCount: distinctManufacturers.length,
        distinctManufacturers,
        distinctMpnCount: distinctMpns.length,
        distinctMpns,
      },
      unknownInjection: {
        all: unkAllSummary,
        standard: unkStandardSummary,
        adversarial: unkAdversarialSummary,
      },
      extractApi: extractSummary,
      gateEvaluation: {
        meetsM2PassRate95,
        meetsUnknownZeroHallucination,
        allEvidenceParentConfirmed,
        overallReadyForAcceptanceClaim:
          meetsM2PassRate95 && meetsUnknownZeroHallucination && allEvidenceParentConfirmed,
        notes: gateNotes,
      },
    },
    knownParamResults: itemResults,
    unknownInjectionResults: unknownResults,
    extractApiResults: extractResults,
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(
      'Usage: node scripts/measure-m2.mjs [--truth <path>] [--out <path>] [--strict-exit]\n',
    );
    process.exit(0);
  }
  const report = await runM2Benchmark(opts.truthPath);
  const formatted = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, formatted, 'utf8');
  }
  process.stdout.write(formatted);
  if (opts.strictExit && !report.summary.gateEvaluation.overallReadyForAcceptanceClaim) {
    process.exitCode = 1;
  }
}
