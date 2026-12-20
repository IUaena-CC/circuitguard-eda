import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditProject } from '../src/auditor/auditor.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

export const DEFAULT_TRUTH_PATH = path.join(REPO_ROOT, 'benchmarks', 'quantitative', 'm3-truth.json');
export const DEFAULT_MIN_DEDUPLICATED_DEFECTS = 10;
export const DEFAULT_REQUIRED_CASES = 8;
export const UNKNOWN_RULE_CODE = 'PART_SPEC_UNKNOWN';

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function toStringArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

function inferFindingDomain(finding) {
  if (finding?.category === 'pcb_layout') return 'pcb';
  if (typeof finding?.code === 'string' && finding.code.toUpperCase().startsWith('PCB_')) return 'pcb';
  return 'schematic';
}

function summarizeFinding(finding) {
  return {
    id: finding.id ?? null,
    code: finding.code,
    severity: finding.severity,
    category: finding.category ?? null,
    components: toStringArray(finding.components),
    nets: toStringArray(finding.nets),
    title: finding.title ?? '',
  };
}

export function computeMetrics(tp, fn, fp) {
  const precisionDenom = tp + fp;
  const recallDenom = tp + fn;
  const precision = precisionDenom === 0 ? null : round4(tp / precisionDenom);
  const recall = recallDenom === 0 ? null : round4(tp / recallDenom);
  const f1 =
    precision === null || recall === null || precision + recall === 0
      ? null
      : round4((2 * precision * recall) / (precision + recall));
  return { tp, fn, fp, precision, recall, f1 };
}

export function loadTruthManifest(truthPath = DEFAULT_TRUTH_PATH) {
  const resolved = path.resolve(truthPath);
  return JSON.parse(fs.readFileSync(resolved, 'utf8'));
}

export function validateTruthManifest(
  truth,
  {
    repoRoot = REPO_ROOT,
    checkPathsExist = true,
    minDeduplicatedDefects = DEFAULT_MIN_DEDUPLICATED_DEFECTS,
    minCases = DEFAULT_REQUIRED_CASES,
  } = {},
) {
  const errors = [];

  if (!truth || typeof truth !== 'object') {
    throw new Error('Truth manifest must be a JSON object');
  }
  if (!isNonEmptyString(truth.schemaVersion)) {
    errors.push('Missing schemaVersion');
  }
  if (truth.independenceDeclaration?.derivedFromAuditorOutput !== false) {
    errors.push('independenceDeclaration.derivedFromAuditorOutput must be explicitly false');
  }

  const highRiskSevs = truth.severityPolicy?.highRiskSeverities;
  if (
    !Array.isArray(highRiskSevs) ||
    highRiskSevs.length !== 1 ||
    highRiskSevs[0] !== 'critical'
  ) {
    errors.push("severityPolicy.highRiskSeverities must be strictly ['critical']");
  }

  const unknownCodes = truth.severityPolicy?.unknownRuleCodes;
  if (!Array.isArray(unknownCodes) || !unknownCodes.includes(UNKNOWN_RULE_CODE)) {
    errors.push(`severityPolicy.unknownRuleCodes must include '${UNKNOWN_RULE_CODE}'`);
  }

  if (!Array.isArray(truth.cases) || truth.cases.length === 0) {
    errors.push('cases must be a non-empty array');
    throw new Error(`Invalid M3 truth manifest:\n- ${errors.join('\n- ')}`);
  }

  if (truth.cases.length < minCases) {
    errors.push(`Expected at least ${minCases} cases (anti-deletion guard), found ${truth.cases.length}`);
  }

  const seenCaseIds = new Set();
  const seenFolders = new Set();
  const allDefectsById = new Map();
  const seenUnknownIds = new Set();
  let cleanCaseCount = 0;
  let unknownGuardrailCaseCount = 0;
  let unknownSpecimenCount = 0;
  let rawDefectCount = 0;
  let dedupedDefectCount = 0;
  let schematicDedupedCount = 0;
  let pcbDedupedCount = 0;
  const strictScenarios = new Set();
  const coveredFaultRules = new Set();
  const allDefectRefs = [];

  for (const c of truth.cases) {
    const label = c?.caseId || '<unknown-case>';
    if (!isNonEmptyString(c?.caseId)) {
      errors.push('Each case must have a non-empty caseId');
    } else if (seenCaseIds.has(c.caseId)) {
      errors.push(`Duplicate caseId: ${c.caseId}`);
    } else {
      seenCaseIds.add(c.caseId);
    }

    if (!isNonEmptyString(c?.folder)) {
      errors.push(`[${label}] Missing folder`);
    } else {
      if (seenFolders.has(c.folder)) {
        errors.push(`[${label}] Duplicate folder: ${c.folder}`);
      }
      seenFolders.add(c.folder);
      if (checkPathsExist) {
        const fullDir = path.resolve(repoRoot, c.folder);
        if (!fs.existsSync(fullDir) || !fs.statSync(fullDir).isDirectory()) {
          errors.push(`[${label}] Folder does not exist: ${c.folder}`);
        }
      }
    }

    if (typeof c?.expectedClean !== 'boolean') {
      errors.push(`[${label}] expectedClean must be a boolean`);
    }

    const defects = Array.isArray(c?.expectedDefects) ? c.expectedDefects : null;
    const unknowns = Array.isArray(c?.expectedUnknown) ? c.expectedUnknown : null;
    if (!defects) errors.push(`[${label}] expectedDefects must be an array`);
    if (!unknowns) errors.push(`[${label}] expectedUnknown must be an array`);
    if (!defects || !unknowns) continue;

    if (c.expectedClean) {
      cleanCaseCount++;
      if (defects.length > 0) {
        errors.push(`[${label}] Clean reference case must have 0 expectedDefects`);
      }
      if (unknowns.length > 0) {
        errors.push(`[${label}] Clean reference case must have 0 expectedUnknown`);
      }
    } else if (unknowns.length > 0 && defects.length === 0) {
      unknownGuardrailCaseCount++;
    } else if (defects.length === 0) {
      errors.push(`[${label}] Non-clean, non-unknown case has 0 expectedDefects (insufficient sample / deleted?)`);
    }

    for (const d of defects) {
      rawDefectCount++;
      const dLabel = `${label}/${d?.id || '<unknown-defect>'}`;
      if (!isNonEmptyString(d?.id)) {
        errors.push(`[${dLabel}] Missing defect id`);
      } else if (allDefectsById.has(d.id)) {
        errors.push(`[${dLabel}] Duplicate defect id: ${d.id}`);
      } else {
        allDefectsById.set(d.id, d);
      }

      if (!isNonEmptyString(d?.expectedCode)) {
        errors.push(`[${dLabel}] Missing expectedCode`);
      } else if (d.expectedCode === UNKNOWN_RULE_CODE) {
        errors.push(`[${dLabel}] ${UNKNOWN_RULE_CODE} must live in expectedUnknown, not expectedDefects`);
      }

      if (d?.expectedSeverity !== 'critical') {
        errors.push(`[${dLabel}] High-risk expectedSeverity must be 'critical', got ${JSON.stringify(d?.expectedSeverity)}`);
      }

      if (d?.domain !== 'schematic' && d?.domain !== 'pcb') {
        errors.push(`[${dLabel}] domain must be 'schematic' or 'pcb', got ${JSON.stringify(d?.domain)}`);
      }

      if (!isNonEmptyString(d?.physicalCause)) {
        errors.push(`[${dLabel}] Missing physicalCause`);
      }

      if (!Array.isArray(d?.expectedComponents) || !Array.isArray(d?.expectedNets)) {
        errors.push(`[${dLabel}] expectedComponents and expectedNets must be arrays`);
      } else if (d.expectedComponents.length === 0 && d.expectedNets.length === 0) {
        errors.push(`[${dLabel}] Defect must identify at least one component or net`);
      }

      if (!Array.isArray(d?.affectedPins) || d.affectedPins.length === 0) {
        errors.push(`[${dLabel}] Defect must list affectedPins`);
      }

      if (!Array.isArray(d?.sourceBasis) || d.sourceBasis.length === 0) {
        errors.push(`[${dLabel}] Defect must list sourceBasis`);
      }

      if (typeof d?.isDuplicate !== 'boolean') {
        errors.push(`[${dLabel}] isDuplicate must be a boolean`);
      } else if (d.isDuplicate) {
        if (!isNonEmptyString(d.duplicateOf)) {
          errors.push(`[${dLabel}] Duplicate defect must specify duplicateOf`);
        } else {
          allDefectRefs.push({ defect: d, label: dLabel });
        }
      } else {
        if (d.duplicateOf !== null && d.duplicateOf !== undefined) {
          errors.push(`[${dLabel}] Non-duplicate defect must have duplicateOf=null`);
        }
        dedupedDefectCount++;
        if (d.domain === 'schematic') schematicDedupedCount++;
        if (d.domain === 'pcb') pcbDedupedCount++;
        if (isNonEmptyString(d.strictScenarioKey)) {
          strictScenarios.add(d.strictScenarioKey);
        } else {
          errors.push(`[${dLabel}] Non-duplicate defect must specify strictScenarioKey`);
        }
        if (isNonEmptyString(d.expectedCode)) coveredFaultRules.add(d.expectedCode);
      }

      if (!d?.match || typeof d.match !== 'object') {
        errors.push(`[${dLabel}] Missing match object`);
      } else {
        if (d.match.code !== d.expectedCode) {
          errors.push(`[${dLabel}] match.code (${d.match.code}) must equal expectedCode (${d.expectedCode})`);
        }
        if (d.match.severity !== 'critical') {
          errors.push(`[${dLabel}] match.severity must be 'critical'`);
        }
        if (!Array.isArray(d.match.requiredComponents) || !Array.isArray(d.match.requiredNets)) {
          errors.push(`[${dLabel}] match.requiredComponents and match.requiredNets must be arrays`);
        } else if (d.match.requiredComponents.length === 0 && d.match.requiredNets.length === 0) {
          errors.push(`[${dLabel}] match must require at least one component or net`);
        }
      }
    }

    for (const u of unknowns) {
      unknownSpecimenCount++;
      const uLabel = `${label}/${u?.id || '<unknown-specimen>'}`;
      if (!isNonEmptyString(u?.id)) {
        errors.push(`[${uLabel}] Missing unknown specimen id`);
      } else if (seenUnknownIds.has(u.id)) {
        errors.push(`[${uLabel}] Duplicate unknown specimen id: ${u.id}`);
      } else {
        seenUnknownIds.add(u.id);
      }
      if (u?.expectedCode !== UNKNOWN_RULE_CODE) {
        errors.push(`[${uLabel}] expectedUnknown code must be '${UNKNOWN_RULE_CODE}'`);
      }
      if (u?.expectedSeverity !== 'info') {
        errors.push(`[${uLabel}] expectedUnknown severity must be 'info'`);
      }
      if (!isNonEmptyString(u?.physicalCause)) {
        errors.push(`[${uLabel}] Missing physicalCause`);
      }
      if (!u?.match || u.match.code !== UNKNOWN_RULE_CODE || u.match.severity !== 'info') {
        errors.push(`[${uLabel}] Invalid match object for UNKNOWN specimen`);
      }
    }
  }

  for (const { defect, label } of allDefectRefs) {
    if (defect.duplicateOf === defect.id) {
      errors.push(`[${label}] duplicateOf cannot reference itself`);
      continue;
    }
    const target = allDefectsById.get(defect.duplicateOf);
    if (!target) {
      errors.push(`[${label}] duplicateOf target '${defect.duplicateOf}' does not exist`);
      continue;
    }
    if (target.isDuplicate) {
      errors.push(`[${label}] duplicateOf target '${defect.duplicateOf}' cannot itself be a duplicate`);
    }
    if (target.expectedCode !== defect.expectedCode) {
      errors.push(
        `[${label}] duplicateOf code mismatch (${defect.expectedCode} vs ${target.expectedCode})`,
      );
    }
  }

  if (dedupedDefectCount < minDeduplicatedDefects) {
    errors.push(
      `Deduplicated preset critical defect count (${dedupedDefectCount}) is below minimum required (${minDeduplicatedDefects})`,
    );
  }
  if (schematicDedupedCount === 0) {
    errors.push('Must include at least 1 schematic preset defect');
  }
  if (pcbDedupedCount === 0) {
    errors.push('Must include at least 1 PCB preset defect');
  }
  if (cleanCaseCount === 0) {
    errors.push('Must include at least 1 clean reference case (expectedClean=true)');
  }
  if (unknownGuardrailCaseCount === 0 || unknownSpecimenCount === 0) {
    errors.push('Must include at least 1 UNKNOWN guardrail case with expectedUnknown specimen');
  }

  const dp = truth.deduplicationPolicy;
  if (dp && typeof dp === 'object') {
    if (dp.rawPresetDefectCount !== rawDefectCount) {
      errors.push(
        `deduplicationPolicy.rawPresetDefectCount (${dp.rawPresetDefectCount}) does not match actual (${rawDefectCount})`,
      );
    }
    if (dp.deduplicatedPresetDefectCount !== dedupedDefectCount) {
      errors.push(
        `deduplicationPolicy.deduplicatedPresetDefectCount (${dp.deduplicatedPresetDefectCount}) does not match actual (${dedupedDefectCount})`,
      );
    }
    const actualExcluded = rawDefectCount - dedupedDefectCount;
    if (dp.duplicateDefectsExcluded !== actualExcluded) {
      errors.push(
        `deduplicationPolicy.duplicateDefectsExcluded (${dp.duplicateDefectsExcluded}) does not match actual (${actualExcluded})`,
      );
    }
    if (dp.strictUniqueScenarioCount !== strictScenarios.size) {
      errors.push(
        `deduplicationPolicy.strictUniqueScenarioCount (${dp.strictUniqueScenarioCount}) does not match actual (${strictScenarios.size})`,
      );
    }
  } else {
    errors.push('Missing deduplicationPolicy');
  }

  if (!Array.isArray(truth.coverageLimitations) || truth.coverageLimitations.length === 0) {
    errors.push('coverageLimitations must be a non-empty array disclosing finite samples and category gaps');
  }

  if (errors.length > 0) {
    throw new Error(`Invalid M3 truth manifest:\n- ${errors.join('\n- ')}`);
  }

  return {
    totalCases: truth.cases.length,
    rawDefectCount,
    dedupedDefectCount,
    duplicateDefectsExcluded: rawDefectCount - dedupedDefectCount,
    strictUniqueScenarioCount: strictScenarios.size,
    schematicDedupedCount,
    pcbDedupedCount,
    cleanCaseCount,
    unknownGuardrailCaseCount,
    unknownSpecimenCount,
    coveredFaultRuleCodes: Array.from(coveredFaultRules).sort(),
  };
}

export function matchFindingToExpectation(finding, expected) {
  if (!finding || !expected?.match) return false;
  if (finding.code !== expected.match.code) return false;
  if (finding.severity !== expected.match.severity) return false;

  const actualComponents = new Set(toStringArray(finding.components));
  const actualNets = new Set(toStringArray(finding.nets));

  for (const reqComp of toStringArray(expected.match.requiredComponents)) {
    if (!actualComponents.has(reqComp)) return false;
  }
  for (const reqNet of toStringArray(expected.match.requiredNets)) {
    if (!actualNets.has(reqNet)) return false;
  }
  return true;
}

function bipartiteMatch(expectations, findings) {
  const adj = expectations.map((exp) => {
    const matches = [];
    for (let j = 0; j < findings.length; j++) {
      if (matchFindingToExpectation(findings[j], exp)) {
        matches.push(j);
      }
    }
    return matches;
  });

  const findingToExp = new Array(findings.length).fill(-1);

  const tryAugment = (expIdx, visited) => {
    for (const findIdx of adj[expIdx]) {
      if (visited[findIdx]) continue;
      visited[findIdx] = true;
      if (findingToExp[findIdx] === -1 || tryAugment(findingToExp[findIdx], visited)) {
        findingToExp[findIdx] = expIdx;
        return true;
      }
    }
    return false;
  };

  for (let i = 0; i < expectations.length; i++) {
    const visited = new Array(findings.length).fill(false);
    tryAugment(i, visited);
  }

  const expToFinding = new Array(expectations.length).fill(-1);
  for (let j = 0; j < findingToExp.length; j++) {
    if (findingToExp[j] !== -1) {
      expToFinding[findingToExp[j]] = j;
    }
  }

  const matched = [];
  const missed = [];
  for (let i = 0; i < expectations.length; i++) {
    const fIdx = expToFinding[i];
    if (fIdx !== -1) {
      matched.push({ expected: expectations[i], actual: findings[fIdx] });
    } else {
      missed.push(expectations[i]);
    }
  }

  const unmatchedFindings = [];
  for (let j = 0; j < findings.length; j++) {
    if (findingToExp[j] === -1) {
      unmatchedFindings.push(findings[j]);
    }
  }

  return { matched, missed, unmatchedFindings };
}

export function evaluateCaseResult(caseTruth, auditResult) {
  const allFindings = Array.isArray(auditResult?.findings) ? auditResult.findings : [];

  const criticalFindings = allFindings.filter((f) => f.severity === 'critical');
  const unknownFindings = allFindings.filter((f) => f.code === UNKNOWN_RULE_CODE);
  const nonCriticalFindings = allFindings.filter(
    (f) => f.severity !== 'critical' && f.code !== UNKNOWN_RULE_CODE,
  );

  const defectMatch = bipartiteMatch(caseTruth.expectedDefects, criticalFindings);
  const unknownMatch = bipartiteMatch(caseTruth.expectedUnknown, unknownFindings);

  const matchedCanonical = defectMatch.matched.filter((m) => !m.expected.isDuplicate);
  const matchedDuplicate = defectMatch.matched.filter((m) => m.expected.isDuplicate);
  const missedCanonical = defectMatch.missed.filter((d) => !d.isDuplicate);
  const missedDuplicate = defectMatch.missed.filter((d) => d.isDuplicate);

  const rawMetrics = computeMetrics(
    defectMatch.matched.length,
    defectMatch.missed.length,
    defectMatch.unmatchedFindings.length,
  );
  const dedupedMetrics = computeMetrics(
    matchedCanonical.length,
    missedCanonical.length,
    defectMatch.unmatchedFindings.length,
  );
  const unknownMetrics = computeMetrics(
    unknownMatch.matched.length,
    unknownMatch.missed.length,
    unknownMatch.unmatchedFindings.length,
  );

  const cleanFalseAlarms = caseTruth.expectedClean
    ? {
        critical: allFindings.filter((f) => f.severity === 'critical').length,
        warning: allFindings.filter((f) => f.severity === 'warning').length,
        info: allFindings.filter((f) => f.severity === 'info').length,
        total: allFindings.length,
        findings: allFindings.map(summarizeFinding),
      }
    : null;

  const unexpectedCriticalOnUnknownCase =
    caseTruth.expectedUnknown.length > 0 && caseTruth.expectedDefects.length === 0
      ? criticalFindings.map(summarizeFinding)
      : [];

  const sampleAdequacy = {
    hasPresetDefects: caseTruth.expectedDefects.length > 0,
    hasUniquePresetDefects: caseTruth.expectedDefects.some((d) => !d.isDuplicate),
    isCleanReference: caseTruth.expectedClean,
    isUnknownGuardrail: caseTruth.expectedUnknown.length > 0 && caseTruth.expectedDefects.length === 0,
    note: caseTruth.sampleAdequacyNote ?? '',
  };

  return {
    caseId: caseTruth.caseId,
    folder: caseTruth.folder,
    projectName: auditResult?.projectName ?? caseTruth.projectName ?? null,
    role: caseTruth.role ?? null,
    derivedFrom: caseTruth.derivedFrom ?? null,
    expectedClean: caseTruth.expectedClean,
    auditDurationMs:
      typeof auditResult?.auditDurationMs === 'number' ? auditResult.auditDurationMs : null,
    rawPresetCount: caseTruth.expectedDefects.length,
    dedupedPresetCount: caseTruth.expectedDefects.filter((d) => !d.isDuplicate).length,
    duplicatePresetCount: caseTruth.expectedDefects.filter((d) => d.isDuplicate).length,
    highRiskRaw: rawMetrics,
    highRiskDeduplicated: dedupedMetrics,
    matchedDefects: defectMatch.matched.map((m) => ({
      id: m.expected.id,
      expectedCode: m.expected.expectedCode,
      domain: m.expected.domain,
      isDuplicate: m.expected.isDuplicate,
      duplicateOf: m.expected.duplicateOf,
      strictScenarioKey: m.expected.strictScenarioKey,
      actual: summarizeFinding(m.actual),
    })),
    missedDefects: defectMatch.missed.map((d) => ({
      id: d.id,
      expectedCode: d.expectedCode,
      expectedSeverity: d.expectedSeverity,
      domain: d.domain,
      isDuplicate: d.isDuplicate,
      duplicateOf: d.duplicateOf,
      strictScenarioKey: d.strictScenarioKey,
      expectedComponents: d.expectedComponents,
      expectedNets: d.expectedNets,
      physicalCause: d.physicalCause,
    })),
    falsePositives: defectMatch.unmatchedFindings.map((f) => ({
      ...summarizeFinding(f),
      inferredDomain: inferFindingDomain(f),
    })),
    duplicateTracking: {
      excludedMatched: matchedDuplicate.length,
      excludedMissed: missedDuplicate.length,
      excludedIds: caseTruth.expectedDefects.filter((d) => d.isDuplicate).map((d) => d.id),
    },
    unknown: {
      expectedCount: caseTruth.expectedUnknown.length,
      ...unknownMetrics,
      matched: unknownMatch.matched.map((m) => ({
        id: m.expected.id,
        actual: summarizeFinding(m.actual),
      })),
      missed: unknownMatch.missed.map((u) => ({
        id: u.id,
        expectedCode: u.expectedCode,
        expectedComponents: u.expectedComponents,
      })),
      falsePositives: unknownMatch.unmatchedFindings.map(summarizeFinding),
      unexpectedCritical: unexpectedCriticalOnUnknownCase,
    },
    nonCriticalFindings: nonCriticalFindings.map(summarizeFinding),
    cleanFalseAlarms,
    sampleAdequacy,
    nonAuditNotes: Array.isArray(caseTruth.nonAuditNotes) ? caseTruth.nonAuditNotes : [],
  };
}

export function evaluateTruthAgainstAudits(truth, auditsByCaseId, validateOptions = {}) {
  const manifestStats = validateTruthManifest(truth, validateOptions);

  const perCase = [];
  let rawTp = 0;
  let rawFn = 0;
  let rawFp = 0;

  let dedupTp = 0;
  let dedupFn = 0;
  let dedupFp = 0;
  let excludedMatched = 0;
  let excludedMissed = 0;

  let schTp = 0;
  let schFn = 0;
  let schFp = 0;
  let pcbTp = 0;
  let pcbFn = 0;
  let pcbFp = 0;

  let unknownExpected = 0;
  let unknownTp = 0;
  let unknownFn = 0;
  let unknownFp = 0;
  const unknownUnexpectedCritical = [];
  const unknownDetails = [];

  const nonCriticalFindings = [];
  const scenarioOutcome = new Map();
  let defectCases = 0;
  let duplicateOnlyCases = 0;
  let partialDuplicateCases = 0;

  for (const caseTruth of truth.cases) {
    const auditResult = auditsByCaseId?.[caseTruth.caseId];
    if (!auditResult || typeof auditResult !== 'object') {
      throw new Error(`Missing audit result for case '${caseTruth.caseId}'`);
    }

    const res = evaluateCaseResult(caseTruth, auditResult);
    perCase.push(res);

    if (!caseTruth.expectedClean && caseTruth.expectedDefects.length > 0) {
      defectCases++;
      if (res.dedupedPresetCount === 0 && res.duplicatePresetCount > 0) {
        duplicateOnlyCases++;
      } else if (res.dedupedPresetCount > 0 && res.duplicatePresetCount > 0) {
        partialDuplicateCases++;
      }
    }

    rawTp += res.highRiskRaw.tp;
    rawFn += res.highRiskRaw.fn;
    rawFp += res.highRiskRaw.fp;

    dedupTp += res.highRiskDeduplicated.tp;
    dedupFn += res.highRiskDeduplicated.fn;
    dedupFp += res.highRiskDeduplicated.fp;
    excludedMatched += res.duplicateTracking.excludedMatched;
    excludedMissed += res.duplicateTracking.excludedMissed;

    for (const m of res.matchedDefects) {
      if (m.isDuplicate) continue;
      if (m.domain === 'pcb') pcbTp++;
      else schTp++;
      const prev = scenarioOutcome.get(m.strictScenarioKey) ?? {
        key: m.strictScenarioKey,
        caught: 0,
        missed: 0,
      };
      prev.caught++;
      scenarioOutcome.set(m.strictScenarioKey, prev);
    }

    for (const m of res.missedDefects) {
      if (m.isDuplicate) continue;
      if (m.domain === 'pcb') pcbFn++;
      else schFn++;
      const prev = scenarioOutcome.get(m.strictScenarioKey) ?? {
        key: m.strictScenarioKey,
        caught: 0,
        missed: 0,
      };
      prev.missed++;
      scenarioOutcome.set(m.strictScenarioKey, prev);
    }

    for (const fpItem of res.falsePositives) {
      if (fpItem.inferredDomain === 'pcb') pcbFp++;
      else schFp++;
    }

    unknownExpected += res.unknown.expectedCount;
    unknownTp += res.unknown.tp;
    unknownFn += res.unknown.fn;
    unknownFp += res.unknown.fp;
    if (res.unknown.unexpectedCritical.length > 0) {
      unknownUnexpectedCritical.push({
        caseId: res.caseId,
        findings: res.unknown.unexpectedCritical,
      });
    }
    if (
      res.unknown.expectedCount > 0 ||
      res.unknown.tp > 0 ||
      res.unknown.fn > 0 ||
      res.unknown.fp > 0 ||
      res.unknown.unexpectedCritical.length > 0
    ) {
      unknownDetails.push({
        caseId: res.caseId,
        ...res.unknown,
      });
    }

    for (const nf of res.nonCriticalFindings) {
      nonCriticalFindings.push({ caseId: res.caseId, ...nf });
    }
  }

  let strictTp = 0;
  let strictFn = 0;
  for (const s of scenarioOutcome.values()) {
    if (s.missed === 0 && s.caught > 0) strictTp++;
    else strictFn++;
  }

  const cleanCases = perCase.filter((c) => c.expectedClean);
  const case04 = cleanCases.find((c) => c.caseId === 'Case-04') ?? cleanCases[0] ?? null;
  const case04CleanFalseAlarms = case04
    ? {
        caseId: case04.caseId,
        expectedClean: true,
        ...case04.cleanFalseAlarms,
      }
    : null;

  const allFaultCraftRules = toStringArray(truth.knownRuleCatalog?.faultAndCraftRules);
  const coveredSet = new Set(manifestStats.coveredFaultRuleCodes);
  const uncoveredFaultRuleCodes = allFaultCraftRules.filter((code) => !coveredSet.has(code));
  const unknownCatalogRules = toStringArray(truth.knownRuleCatalog?.unknownGuardrailRules);

  const minDedup = validateOptions.minDeduplicatedDefects ?? DEFAULT_MIN_DEDUPLICATED_DEFECTS;
  const adequacyChecks = {
    minDeduplicatedDefectsRequired: minDedup,
    minDeduplicatedDefectsMet: manifestStats.dedupedDefectCount >= minDedup,
    hasSchematicAndPcb: manifestStats.schematicDedupedCount > 0 && manifestStats.pcbDedupedCount > 0,
    hasCleanReferenceCase: manifestStats.cleanCaseCount > 0,
    hasUnknownGuardrailCase:
      manifestStats.unknownGuardrailCaseCount > 0 && manifestStats.unknownSpecimenCount > 0,
    noEmptyDefectCases: perCase.every(
      (c) => c.expectedClean || c.unknown.expectedCount > 0 || c.rawPresetCount > 0,
    ),
    truthIndependentDeclarationPresent:
      truth.independenceDeclaration?.derivedFromAuditorOutput === false,
  };
  adequacyChecks.passed =
    adequacyChecks.minDeduplicatedDefectsMet &&
    adequacyChecks.hasSchematicAndPcb &&
    adequacyChecks.hasCleanReferenceCase &&
    adequacyChecks.hasUnknownGuardrailCase &&
    adequacyChecks.noEmptyDefectCases &&
    adequacyChecks.truthIndependentDeclarationPresent;

  return {
    schemaVersion: truth.schemaVersion,
    benchmarkId: truth.benchmarkId,
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    independenceDeclaration: truth.independenceDeclaration,
    severityPolicy: truth.severityPolicy,
    deduplicationPolicy: truth.deduplicationPolicy,
    sampleSummary: {
      totalCases: manifestStats.totalCases,
      defectCases,
      duplicateOnlyCases,
      partialDuplicateCases,
      cleanReferenceCases: manifestStats.cleanCaseCount,
      unknownGuardrailCases: manifestStats.unknownGuardrailCaseCount,
      rawPresetDefects: manifestStats.rawDefectCount,
      deduplicatedPresetDefects: manifestStats.dedupedDefectCount,
      duplicateDefectsExcluded: manifestStats.duplicateDefectsExcluded,
      strictUniqueScenarios: manifestStats.strictUniqueScenarioCount,
      schematicDefects: manifestStats.schematicDedupedCount,
      pcbDefects: manifestStats.pcbDedupedCount,
      unknownSpecimens: manifestStats.unknownSpecimenCount,
      definedAuditRuleCodes: allFaultCraftRules.length + unknownCatalogRules.length,
      definedFaultAndCraftRuleCodes: allFaultCraftRules.length,
      coveredFaultRuleCodes: manifestStats.coveredFaultRuleCodes.length,
      coveredFaultRuleCodeList: manifestStats.coveredFaultRuleCodes,
      coveredRuleCodesIncludingUnknown:
        manifestStats.coveredFaultRuleCodes.length +
        (manifestStats.unknownSpecimenCount > 0 ? 1 : 0),
      uncoveredFaultRuleCodes,
    },
    adequacyChecks,
    metrics: {
      highRiskDeduplicated: {
        ...computeMetrics(dedupTp, dedupFn, dedupFp),
        duplicateTracking: {
          excludedMatched,
          excludedMissed,
        },
      },
      highRiskRawAllRuns: computeMetrics(rawTp, rawFn, rawFp),
      highRiskStrictScenarios: computeMetrics(strictTp, strictFn, dedupFp),
      byDomain: {
        schematic: computeMetrics(schTp, schFn, schFp),
        pcb: computeMetrics(pcbTp, pcbFn, pcbFp),
      },
      case04CleanFalseAlarms,
      unknown: {
        ruleCode: UNKNOWN_RULE_CODE,
        expectedCount: unknownExpected,
        ...computeMetrics(unknownTp, unknownFn, unknownFp),
        unexpectedCriticalOnUnknownCases: unknownUnexpectedCritical,
        details: unknownDetails,
      },
      nonCriticalFindings: {
        count: nonCriticalFindings.length,
        findings: nonCriticalFindings,
      },
    },
    perCase,
    limitations: truth.coverageLimitations,
  };
}

export function measureM3({
  truthPath = DEFAULT_TRUTH_PATH,
  repoRoot = REPO_ROOT,
  auditOptions = undefined,
} = {}) {
  const truth = loadTruthManifest(truthPath);
  validateTruthManifest(truth, { repoRoot });

  const auditsByCaseId = {};
  for (const caseTruth of truth.cases) {
    const projectDir = path.resolve(repoRoot, caseTruth.folder);
    auditsByCaseId[caseTruth.caseId] = auditProject(projectDir, auditOptions);
  }

  return evaluateTruthAgainstAudits(truth, auditsByCaseId, { repoRoot });
}

export function parseCliArgs(argv) {
  let truthPath = DEFAULT_TRUTH_PATH;
  let outPath = null;
  let strict = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--truth' && argv[i + 1]) {
      truthPath = path.resolve(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = path.resolve(argv[++i]);
    } else if (arg === '--strict') {
      strict = true;
    } else {
      throw new Error(`Unknown or incomplete CLI argument: ${arg}`);
    }
  }

  return { truthPath, outPath, strict };
}

function main() {
  const { truthPath, outPath, strict } = parseCliArgs(process.argv.slice(2));
  const report = measureM3({ truthPath });
  const jsonText = JSON.stringify(report, null, 2);

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${jsonText}\n`, 'utf8');
  }
  console.log(jsonText);

  const failedAdequacy = !report.adequacyChecks.passed;
  const failedStrict =
    strict &&
    (report.metrics.highRiskDeduplicated.fn > 0 ||
      report.metrics.highRiskDeduplicated.fp > 0 ||
      (report.metrics.case04CleanFalseAlarms?.total ?? 0) > 0 ||
      report.metrics.unknown.fn > 0 ||
      report.metrics.unknown.fp > 0 ||
      report.metrics.unknown.unexpectedCriticalOnUnknownCases.length > 0);

  if (failedAdequacy || failedStrict) {
    process.exitCode = 1;
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  main();
}
