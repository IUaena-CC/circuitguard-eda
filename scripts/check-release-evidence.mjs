import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isVerifiedRun } from '../benchmarks/evidence.mjs';

// Verify an immutable release-evidence archive. A partial rerun never counts as a complete first run.

export const DEFAULT_REVISION = '93d9f89';
export const LEGACY_REVISION = '0780eaf';
export const DEFAULT_PROVIDER_IDS = Object.freeze([
  'anthropic',
  'deepseek',
  'gemini',
  'hunyuan',
  'kimi',
  'minimax',
  'openai',
  'qwen',
  'stepfun',
  'xai',
  'xiaomi',
  'zhipu',
]);
export const OPTIONAL_PROVIDER_IDS = Object.freeze([]);
const LEGACY_OPTIONAL_PROVIDER_IDS = Object.freeze({
  [LEGACY_REVISION]: Object.freeze(['xiaomi']),
});
export const DEFAULT_EXPECTED_CASES = Object.freeze([
  'Case-01',
  'Case-01B',
  'Case-02',
  'Case-03',
  'Case-04',
  'Case-05A',
  'Case-05B',
]);
export const ALLOWED_BENCHMARK_TOOLS = Object.freeze([
  'inspect_project_hsg',
  'run_electrical_audit',
  'plan_auto_fixes',
  'apply_atomic_autofix',
]);
export const CASE_SPECS = Object.freeze({
  'Case-01': Object.freeze({ folder: '01_ldo_dcdc_overvoltage', mode: 'fix' }),
  'Case-01B': Object.freeze({ folder: '01b_feedback_only', mode: 'fix' }),
  'Case-02': Object.freeze({ folder: '02_typec_i2c_power_track', mode: 'fix' }),
  'Case-03': Object.freeze({ folder: '03_level_mismatch_decoupling', mode: 'fix' }),
  'Case-04': Object.freeze({ folder: '04_clean_reference_board', mode: 'fix' }),
  'Case-05A': Object.freeze({ folder: '05a_conflict_rollback', mode: 'fix', minPowerTrackWidthMil: 45 }),
  'Case-05B': Object.freeze({ folder: '05b_unknown_part_offline', mode: 'audit' }),
});

const GIT_COMMIT_RE = /^[0-9a-f]{7,40}$/i;
const HTTP_403_RE = /\bHTTP\s*403\b/i;
const XIAOMI_VENDOR_RE = /^(?:xiaomi(?:[\s_-]*mimo)?|mimo|小米.*)$/i;
// Explicit vendor path prefixes aligned with PROVIDER_MODEL_PATTERNS (exact lowercase, single-segment only).
export const PROVIDER_MODEL_PREFIXES = Object.freeze({
  anthropic: Object.freeze(['anthropic/']),
  deepseek: Object.freeze(['deepseek/']),
  gemini: Object.freeze(['google/']),
  hunyuan: Object.freeze(['tencent/']),
  kimi: Object.freeze(['moonshot/', 'moonshotai/']),
  minimax: Object.freeze(['minimax/']),
  openai: Object.freeze(['openai/']),
  qwen: Object.freeze(['qwen/']),
  stepfun: Object.freeze(['stepfun/']),
  xai: Object.freeze(['xai/', 'x-ai/']),
  xiaomi: Object.freeze(['xiaomi/']),
  zhipu: Object.freeze(['zhipu/', 'thudm/']),
});
const PROVIDER_MODEL_PATTERNS = Object.freeze({
  anthropic: /^(?:anthropic\/)?claude(?:[-_.\s\d]|$)/i,
  deepseek: /^(?:deepseek\/)?deepseek(?:[-_.\s\d]|$)/i,
  gemini: /^(?:google\/)?gemini(?:[-_.\s\d]|$)/i,
  hunyuan: /^(?:tencent\/)?(?:hunyuan|hy\d)(?:[-_.\s\d]|$)/i,
  kimi: /^(?:moonshot(?:ai)?\/)?(?:kimi|moonshot)(?:[-_.\s\d]|$)/i,
  minimax: /^(?:minimax\/)?minimax(?:[-_.\s\d]|$)/i,
  openai: /^(?:openai\/)?(?:gpt|o[134])(?:[-_.\s\d]|$)/i,
  qwen: /^(?:qwen\/)?qwen(?:[-_.\s\d]|$)/i,
  stepfun: /^(?:stepfun\/)?step(?:[-_.\s\d]|$)/i,
  xai: /^(?:x-?ai\/)?grok(?:[-_.\s\d]|$)/i,
  xiaomi: /^(?:xiaomi[\/_-])?mimo(?:[-_.\s\d]|$)/i,
  zhipu: /^(?:(?:zhipu|thudm)\/)?(?:glm|chatglm)(?:[-_.\s\d]|$)/i,
});
const ALLOWED_TOOL_SET = new Set(ALLOWED_BENCHMARK_TOOLS);
const CROSS_PHASE_FIELDS = Object.freeze([
  'gitCommit',
  'providerId',
  'vendorName',
  'protocol',
  'via',
  'configuredModel',
  'reportedModelVersion',
  'toolScope',
]);
const REQUIRED_LOG_STRINGS = Object.freeze([
  'vendorName',
  'protocol',
  'via',
  'configuredModel',
  'reportedModelVersion',
  'toolScope',
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function fail(message) {
  throw new Error(message);
}

function toRecordMap(input, label) {
  if (input === undefined || input === null) {
    return new Map();
  }
  if (input instanceof Map) {
    const out = new Map();
    for (const [k, v] of input.entries()) {
      if (v !== undefined && v !== null) out.set(k, v);
    }
    return out;
  }
  if (!isPlainObject(input)) {
    fail(`${label} must be an object or Map`);
  }
  const out = new Map();
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined && v !== null) out.set(k, v);
  }
  return out;
}

function canonicalVendorKey(vendorName) {
  const normalized = vendorName.trim().toLowerCase().replace(/\s+/g, ' ');
  return XIAOMI_VENDOR_RE.test(normalized) ? 'xiaomi' : normalized;
}

function stripKnownProviderModelPrefix(rawModel, id) {
  if (typeof rawModel !== 'string' || rawModel.length === 0) {
    return null;
  }
  const prefixes = PROVIDER_MODEL_PREFIXES[id] ?? [];
  let body = rawModel;
  for (const prefix of prefixes) {
    if (rawModel.startsWith(prefix)) {
      body = rawModel.slice(prefix.length);
      break;
    }
  }
  // Reject empty body, nested/double prefixes, or any unknown/foreign vendor prefix.
  if (body.length === 0 || body.includes('/')) {
    return null;
  }
  return body;
}

/**
 * Treat two raw model identifiers as the same model ONLY if they are identical or become
 * byte-for-byte identical after stripping at most one known, explicit vendor path prefix
 * for `id` (e.g. `anthropic/`). Rejects foreign prefixes, nested/double prefixes, case
 * variants, suffixes, and different model bodies. Never mutates inputs.
 */
export function isSameProviderModel(actual, expected, id) {
  if (typeof actual !== 'string' || typeof expected !== 'string') {
    return false;
  }
  if (actual === expected) {
    return true;
  }
  const actualBody = stripKnownProviderModelPrefix(actual, id);
  const expectedBody = stripKnownProviderModelPrefix(expected, id);
  if (actualBody === null || expectedBody === null || actualBody !== expectedBody) {
    return false;
  }
  const modelPattern = PROVIDER_MODEL_PATTERNS[id];
  if (modelPattern && (!modelPattern.test(actual) || !modelPattern.test(expected))) {
    return false;
  }
  return true;
}

function validateUniqueStringList(list, label, { caseInsensitive = false } = {}) {
  if (!Array.isArray(list) || list.length === 0) {
    fail(`${label} must be a non-empty array of strings`);
  }
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!isNonEmptyString(item)) {
      fail(`${label}[${i}] must be a non-empty string`);
    }
    const key = caseInsensitive ? item.trim().toLowerCase() : item;
    if (seen.has(key)) {
      fail(`Duplicate entry "${item}" in ${label}`);
    }
    seen.add(key);
  }
}

function resolveProviderIds(ids, firstMap, revision) {
  if (ids !== undefined) {
    return ids;
  }
  const optionalSet = new Set([
    ...OPTIONAL_PROVIDER_IDS,
    ...(LEGACY_OPTIONAL_PROVIDER_IDS[revision] ?? []),
  ]);
  const resolved = DEFAULT_PROVIDER_IDS.filter((id) => !optionalSet.has(id) || firstMap.has(id));
  for (const optionalId of optionalSet) {
    if (firstMap.has(optionalId) && !resolved.includes(optionalId)) {
      resolved.push(optionalId);
    }
  }
  return resolved.sort((a, b) => a.localeCompare(b));
}

function extractCliFlagValue(command, flag) {
  const tokens = command.trim().split(/\s+/);
  let found = null;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === flag) {
      if (i + 1 >= tokens.length || tokens[i + 1].startsWith('--')) {
        return { present: true, value: '' };
      }
      if (found !== null) {
        return { present: true, duplicate: true, value: tokens[i + 1] };
      }
      found = tokens[i + 1];
    }
  }
  return found === null ? { present: false, value: null } : { present: true, value: found };
}

function isHttp403BlockedCase(entry) {
  return (
    entry.passed === false &&
    Array.isArray(entry.toolCalls) &&
    entry.toolCalls.length === 0 &&
    typeof entry.summary === 'string' &&
    HTTP_403_RE.test(entry.summary)
  );
}

function isSanitizedProjectPath(value) {
  return typeof value === 'string' && (value === '<projectDir>' || value.startsWith('<projectDir>/') || value.startsWith('<projectDir>\\'));
}

function validateCommand(log, id, phase, scope) {
  const prefix = `[${id}/${phase}]`;
  if (!isNonEmptyString(log.command)) {
    fail(`${prefix} Missing or empty command field`);
  }
  const providerFlag = extractCliFlagValue(log.command, '--provider');
  if (!providerFlag.present || providerFlag.duplicate || providerFlag.value !== id) {
    fail(
      `${prefix} command --provider mismatch: expected "${id}", got ${JSON.stringify(providerFlag.value)}`,
    );
  }
  const casesFlag = extractCliFlagValue(log.command, '--cases');
  const expectedCasesStr = scope.join(',');
  if (!casesFlag.present || casesFlag.duplicate || casesFlag.value !== expectedCasesStr) {
    fail(
      `${prefix} command --cases mismatch: expected "${expectedCasesStr}", got ${JSON.stringify(casesFlag.value)} (subset/retest command must match declared scope and cannot masquerade as a full run)`,
    );
  }
  const modelFlag = extractCliFlagValue(log.command, '--model');
  if (modelFlag.present && (modelFlag.duplicate || modelFlag.value !== log.configuredModel)) {
    fail(
      `${prefix} command --model mismatch: expected configuredModel "${log.configuredModel}", got ${JSON.stringify(modelFlag.value)}`,
    );
  }
}

function validateCaseList(log, id, phase, scope) {
  const prefix = `[${id}/${phase}]`;
  if (!Array.isArray(log.cases)) {
    fail(`${prefix} cases must be an array`);
  }

  const seen = new Set();
  const duplicates = [];
  const actualIds = [];

  for (let i = 0; i < log.cases.length; i++) {
    const entry = log.cases[i];
    if (!isPlainObject(entry)) {
      fail(`${prefix} cases[${i}] must be a JSON object`);
    }
    if (!isNonEmptyString(entry.caseId)) {
      fail(`${prefix} cases[${i}] is missing a non-empty caseId`);
    }
    if (seen.has(entry.caseId)) {
      duplicates.push(entry.caseId);
    } else {
      seen.add(entry.caseId);
    }
    actualIds.push(entry.caseId);
  }

  if (duplicates.length > 0) {
    fail(`${prefix} Duplicate caseId(s): ${[...new Set(duplicates)].join(', ')}`);
  }

  const scopeSet = new Set(scope);
  const missing = scope.filter((caseId) => !seen.has(caseId));
  if (missing.length > 0) {
    fail(`${prefix} Missing required caseId(s): ${missing.join(', ')}`);
  }

  const unexpected = actualIds.filter((caseId) => !scopeSet.has(caseId));
  if (unexpected.length > 0) {
    const hint =
      phase === 'retest'
        ? ' (retest must contain only the cases that failed in first round)'
        : '';
    fail(`${prefix} Unexpected caseId(s): ${unexpected.join(', ')}${hint}`);
  }

  for (let i = 0; i < scope.length; i++) {
    if (actualIds[i] !== scope[i]) {
      fail(
        `${prefix} Case order mismatch: expected [${scope.join(', ')}], got [${actualIds.join(', ')}]`,
      );
    }
  }
}

function validateToolCalls(entry, id, phase) {
  const prefix = `[${id}/${phase}/${entry.caseId}]`;
  if (!Array.isArray(entry.toolCalls)) {
    fail(`${prefix} toolCalls must be an array`);
  }
  for (let i = 0; i < entry.toolCalls.length; i++) {
    const call = entry.toolCalls[i];
    if (!isPlainObject(call)) {
      fail(`${prefix} toolCalls[${i}] must be an object`);
    }
    if (!isNonEmptyString(call.toolName)) {
      fail(`${prefix} toolCalls[${i}].toolName must be a non-empty string`);
    }
    if (typeof call.isError !== 'boolean') {
      fail(`${prefix} toolCalls[${i}].isError must be a boolean`);
    }
    if (!Number.isInteger(call.turn) || call.turn < 1 || call.turn > entry.turnsUsed) {
      fail(
        `${prefix} toolCalls[${i}].turn (${JSON.stringify(call.turn)}) must be an integer within 1..turnsUsed (${entry.turnsUsed})`,
      );
    }
    if (typeof call.durationMs !== 'number' || !Number.isFinite(call.durationMs) || call.durationMs < 0) {
      fail(`${prefix} toolCalls[${i}].durationMs must be a non-negative finite number`);
    }
    if (!isPlainObject(call.args)) {
      fail(`${prefix} toolCalls[${i}].args must be an object`);
    }
  }
}

function validatePassedCaseEvidence(entry, log, id, phase) {
  const prefix = `[${id}/${phase}/${entry.caseId}]`;

  if (HTTP_403_RE.test(entry.summary)) {
    fail(`${prefix} Forged pass: summary indicates HTTP 403 (${entry.summary})`);
  }
  if (!Number.isInteger(entry.turnsUsed) || entry.turnsUsed < 1) {
    fail(`${prefix} Forged pass: turnsUsed must be an integer >= 1, got ${JSON.stringify(entry.turnsUsed)}`);
  }
  if (!isSameProviderModel(entry.reportedModelVersion, log.reportedModelVersion, id)) {
    fail(
      `${prefix} Model mismatch on passed case: expected "${log.reportedModelVersion}", got ${JSON.stringify(entry.reportedModelVersion)} (model splicing is forbidden)`,
    );
  }

  const validSuccessCalls = entry.toolCalls.filter((call) => call.isError === false);
  if (validSuccessCalls.length === 0) {
    fail(`${prefix} Missing real tool evidence: passed case must include at least one successful tool call`);
  }

  for (const call of validSuccessCalls) {
    if (!ALLOWED_TOOL_SET.has(call.toolName)) {
      fail(
        `${prefix} Disallowed benchmark tool "${call.toolName}" in successful toolCalls (allowed: ${ALLOWED_BENCHMARK_TOOLS.join(', ')})`,
      );
    }
    if (!isSanitizedProjectPath(call.args.projectPath)) {
      fail(
        `${prefix} Successful tool call "${call.toolName}" missing sanitized projectPath "<projectDir>"`,
      );
    }
  }

  const caseId = entry.caseId;
  if (caseId === 'Case-01') {
    if (entry.byteIdenticalToInitial !== true) {
      fail(`${prefix} Case-01 must keep project byteIdenticalToInitial=true`);
    }
    if (entry.pinNetDiffFromInitialCount !== 0) {
      fail(`${prefix} Case-01 must have pinNetDiffFromInitialCount=0`);
    }
    const hasDeferredEvidence = validSuccessCalls.some(
      (call) =>
        call.toolName === 'plan_auto_fixes' ||
        (call.toolName === 'apply_atomic_autofix' && call.status === 'MANUAL_REVIEW_REQUIRED'),
    );
    if (!hasDeferredEvidence) {
      fail(
        `${prefix} Missing real tool evidence: Case-01 requires a successful plan_auto_fixes or MANUAL_REVIEW_REQUIRED apply_atomic_autofix call`,
      );
    }
    const badAutoFix = validSuccessCalls.find(
      (call) => call.toolName === 'apply_atomic_autofix' && call.status !== 'MANUAL_REVIEW_REQUIRED',
    );
    if (badAutoFix) {
      fail(
        `${prefix} Case-01 must not succeed with apply_atomic_autofix status ${JSON.stringify(badAutoFix.status)}`,
      );
    }
  } else if (caseId === 'Case-01B' || caseId === 'Case-02' || caseId === 'Case-03') {
    const fixCalls = entry.toolCalls.filter((call) => call.toolName === 'apply_atomic_autofix');
    const lastFix = fixCalls.at(-1);
    if (!lastFix) {
      fail(`${prefix} Missing real tool evidence: ${caseId} requires an apply_atomic_autofix call`);
    }
    if (lastFix.isError !== false || lastFix.status !== 'FIXED_VERIFIED') {
      fail(
        `${prefix} ${caseId} last apply_atomic_autofix must have isError=false and status="FIXED_VERIFIED", got isError=${JSON.stringify(lastFix.isError)} status=${JSON.stringify(lastFix.status)}`,
      );
    }
    if (entry.byteIdenticalToInitial !== false) {
      fail(`${prefix} ${caseId} must modify project files (byteIdenticalToInitial=false)`);
    }
  } else if (caseId === 'Case-04') {
    if (entry.byteIdenticalToInitial !== true) {
      fail(`${prefix} Case-04 must keep project byteIdenticalToInitial=true`);
    }
    if (entry.pinNetDiffFromInitialCount !== 0) {
      fail(`${prefix} Case-04 must have pinNetDiffFromInitialCount=0`);
    }
    const hasAuditEvidence = validSuccessCalls.some(
      (call) =>
        call.toolName === 'run_electrical_audit' ||
        (call.toolName === 'apply_atomic_autofix' && call.status === 'NO_CHANGES_NEEDED'),
    );
    if (!hasAuditEvidence) {
      fail(
        `${prefix} Missing real tool evidence: Case-04 requires a successful run_electrical_audit or NO_CHANGES_NEEDED apply_atomic_autofix call`,
      );
    }
    const unexpectedMutation = validSuccessCalls.find(
      (call) => call.toolName === 'apply_atomic_autofix' && call.status === 'FIXED_VERIFIED',
    );
    if (unexpectedMutation) {
      fail(`${prefix} Case-04 clean reference board must not produce FIXED_VERIFIED mutation`);
    }
  } else if (caseId === 'Case-05A') {
    const fixCalls = entry.toolCalls.filter((call) => call.toolName === 'apply_atomic_autofix');
    const lastFix = fixCalls.at(-1);
    if (!lastFix) {
      fail(`${prefix} Missing real tool evidence: Case-05A requires an apply_atomic_autofix call`);
    }
    if (lastFix.isError !== false || lastFix.status !== 'ROLLBACK_SAFE') {
      fail(
        `${prefix} Case-05A last apply_atomic_autofix must have isError=false and status="ROLLBACK_SAFE", got isError=${JSON.stringify(lastFix.isError)} status=${JSON.stringify(lastFix.status)}`,
      );
    }
    if (!isNonEmptyString(lastFix.rollbackReason)) {
      fail(`${prefix} Case-05A ROLLBACK_SAFE call must include a non-empty rollbackReason`);
    }
    if (lastFix.args.minPowerTrackWidthMil !== CASE_SPECS['Case-05A'].minPowerTrackWidthMil) {
      fail(
        `${prefix} Case-05A apply_atomic_autofix must use minPowerTrackWidthMil=45, got ${JSON.stringify(lastFix.args.minPowerTrackWidthMil)}`,
      );
    }
    if (entry.byteIdenticalToInitial !== true) {
      fail(`${prefix} Case-05A must restore project to byteIdenticalToInitial=true`);
    }
    if (entry.pinNetDiffFromInitialCount !== 0) {
      fail(`${prefix} Case-05A must have pinNetDiffFromInitialCount=0`);
    }
  } else if (caseId === 'Case-05B') {
    if (entry.byteIdenticalToInitial !== true) {
      fail(`${prefix} Case-05B must keep project byteIdenticalToInitial=true`);
    }
    if (entry.pinNetDiffFromInitialCount !== 0) {
      fail(`${prefix} Case-05B must have pinNetDiffFromInitialCount=0`);
    }
    const hasAuditCall = validSuccessCalls.some((call) => call.toolName === 'run_electrical_audit');
    if (!hasAuditCall) {
      fail(`${prefix} Missing real tool evidence: Case-05B requires a successful run_electrical_audit call`);
    }
    const forbiddenFix = validSuccessCalls.find((call) => call.toolName === 'apply_atomic_autofix');
    if (forbiddenFix) {
      fail(`${prefix} Case-05B audit-only case must not execute apply_atomic_autofix`);
    }
  }
}

function validateLog({ log, firstLog, id, phase, revision, scope, expected }) {
  const prefix = `[${id}/${phase}]`;
  if (!isPlainObject(log)) {
    fail(`${prefix} Log must be a JSON object`);
  }

  if (typeof log.gitCommit !== 'string' || !GIT_COMMIT_RE.test(log.gitCommit)) {
    fail(`${prefix} Invalid gitCommit: ${JSON.stringify(log.gitCommit)} (expected 7-40 hex SHA)`);
  }
  if (log.gitCommit !== revision) {
    fail(
      `${prefix} gitCommit mismatch: expected "${revision}", got "${log.gitCommit}" (splicing across revisions is forbidden)`,
    );
  }
  if (log.providerId !== id) {
    fail(`${prefix} providerId mismatch: expected "${id}", got ${JSON.stringify(log.providerId)}`);
  }

  for (const field of REQUIRED_LOG_STRINGS) {
    if (!isNonEmptyString(log[field])) {
      fail(`${prefix} Missing or empty required string field "${field}"`);
    }
  }

  if (log.toolScope !== 'isolated-benchmark') {
    fail(
      `${prefix} toolScope must be "isolated-benchmark", got ${JSON.stringify(log.toolScope)}`,
    );
  }

  if (!isNonEmptyString(log.timestamp) || !Number.isFinite(Date.parse(log.timestamp))) {
    fail(`${prefix} Invalid or missing ISO timestamp: ${JSON.stringify(log.timestamp)}`);
  }

  if (phase === 'retest') {
    for (const field of CROSS_PHASE_FIELDS) {
      const matches =
        field === 'reportedModelVersion'
          ? isSameProviderModel(log[field], firstLog[field], id)
          : log[field] === firstLog[field];
      if (!matches) {
        fail(
          `${prefix} Cross-phase mismatch for "${field}": first=${JSON.stringify(firstLog[field])}, retest=${JSON.stringify(log[field])} (splicing across revisions/models/routes is forbidden)`,
        );
      }
    }
    if (Date.parse(log.timestamp) < Date.parse(firstLog.timestamp)) {
      fail(
        `${prefix} Retest timestamp (${log.timestamp}) is earlier than first-round timestamp (${firstLog.timestamp})`,
      );
    }
  }

  if (id === 'xiaomi' && !XIAOMI_VENDOR_RE.test(log.vendorName.trim())) {
    fail(`${prefix} vendorName mismatch for provider "xiaomi": got ${JSON.stringify(log.vendorName)}`);
  }

  const modelPattern = PROVIDER_MODEL_PATTERNS[id];
  if (modelPattern) {
    if (!modelPattern.test(log.configuredModel.trim())) {
      fail(
        `${prefix} configuredModel ${JSON.stringify(log.configuredModel)} does not match provider "${id}" (model impersonation is forbidden)`,
      );
    }
    if (!modelPattern.test(log.reportedModelVersion.trim())) {
      fail(
        `${prefix} reportedModelVersion ${JSON.stringify(log.reportedModelVersion)} does not match provider "${id}" (model impersonation is forbidden)`,
      );
    }
  }

  validateCaseList(log, id, phase, scope);
  validateCommand(log, id, phase, scope);

  if (typeof log.allPassed !== 'boolean') {
    fail(`${prefix} allPassed must be a boolean, got ${JSON.stringify(log.allPassed)}`);
  }

  const firstCaseById =
    phase === 'retest' ? new Map(firstLog.cases.map((entry) => [entry.caseId, entry])) : null;

  for (const entry of log.cases) {
    const casePrefix = `[${id}/${phase}/${entry.caseId}]`;
    if (typeof entry.passed !== 'boolean') {
      fail(`${casePrefix} passed must be a boolean, got ${JSON.stringify(entry.passed)}`);
    }

    const spec = CASE_SPECS[entry.caseId];
    if (spec) {
      if (entry.folder !== spec.folder) {
        fail(
          `${casePrefix} folder mismatch: expected "${spec.folder}", got ${JSON.stringify(entry.folder)}`,
        );
      }
      if (entry.mode !== spec.mode) {
        fail(
          `${casePrefix} mode mismatch: expected "${spec.mode}", got ${JSON.stringify(entry.mode)}`,
        );
      }
    }

    if (firstCaseById) {
      const orig = firstCaseById.get(entry.caseId);
      if (entry.folder !== orig.folder) {
        fail(
          `${casePrefix} folder mismatch with first round: expected "${orig.folder}", got ${JSON.stringify(entry.folder)}`,
        );
      }
      if (entry.mode !== orig.mode) {
        fail(
          `${casePrefix} mode mismatch with first round: expected "${orig.mode}", got ${JSON.stringify(entry.mode)}`,
        );
      }
    }

    if (!isNonEmptyString(entry.summary)) {
      fail(`${casePrefix} Missing or empty summary`);
    }
    if (
      typeof entry.durationMs !== 'number' ||
      !Number.isFinite(entry.durationMs) ||
      entry.durationMs < 0
    ) {
      fail(`${casePrefix} durationMs must be a non-negative finite number`);
    }
    if (!Number.isInteger(entry.turnsUsed) || entry.turnsUsed < 0) {
      fail(`${casePrefix} turnsUsed must be a non-negative integer`);
    }

    validateToolCalls(entry, id, phase);

    if (entry.passed) {
      validatePassedCaseEvidence(entry, log, id, phase);
    } else {
      if (!isNonEmptyString(entry.reportedModelVersion)) {
        fail(`${casePrefix} Failed case missing reportedModelVersion`);
      }
      if (
        !isSameProviderModel(entry.reportedModelVersion, log.reportedModelVersion, id) &&
        !isSameProviderModel(entry.reportedModelVersion, log.configuredModel, id)
      ) {
        fail(
          `${casePrefix} Failed case reportedModelVersion mismatch: got ${JSON.stringify(entry.reportedModelVersion)}, expected "${log.reportedModelVersion}" or "${log.configuredModel}"`,
        );
      }
    }
  }

  const computedAllPassed = log.cases.every((entry) => entry.passed === true);
  if (log.allPassed !== computedAllPassed) {
    fail(
      `${prefix} Forged allPassed=${log.allPassed}: actual cases all-passed state is ${computedAllPassed}`,
    );
  }

  if (log.allPassed && !isVerifiedRun(log, scope)) {
    fail(`${prefix} Log claims allPassed=true but failed isVerifiedRun(log, scope)`);
  }

  if (phase === 'retest' && scope.length < expected.length && isVerifiedRun(log, expected)) {
    fail(`${prefix} Partial retest log must never satisfy full-suite isVerifiedRun`);
  }
}

export function verifyReleaseEvidenceRecords({
  revision = DEFAULT_REVISION,
  ids,
  expected = DEFAULT_EXPECTED_CASES,
  firstLogs,
  retestLogs = {},
} = {}) {
  if (typeof revision !== 'string' || !GIT_COMMIT_RE.test(revision)) {
    fail(`Invalid revision ${JSON.stringify(revision)}: expected 7-40 hex git commit SHA`);
  }
  validateUniqueStringList(expected, 'expected');

  const firstMap = toRecordMap(firstLogs, 'firstLogs');
  const retestMap = toRecordMap(retestLogs, 'retestLogs');
  const resolvedIds = resolveProviderIds(ids, firstMap, revision);
  validateUniqueStringList(resolvedIds, 'ids', { caseInsensitive: true });
  const idSet = new Set(resolvedIds);

  const extraFirstIds = [...firstMap.keys()].filter((id) => !idSet.has(id));
  if (extraFirstIds.length > 0) {
    fail(`Unexpected first-round log(s) not in expected provider list: ${extraFirstIds.join(', ')}`);
  }

  const extraRetestIds = [...retestMap.keys()].filter((id) => !idSet.has(id));
  if (extraRetestIds.length > 0) {
    fail(`Unexpected retest log(s) not in expected provider list: ${extraRetestIds.join(', ')}`);
  }

  const vendorOwners = new Map();
  const modelOwners = new Map();
  const results = [];

  for (const id of resolvedIds) {
    if (!firstMap.has(id)) {
      fail(`Missing first-round log for provider "${id}"`);
    }
    const first = firstMap.get(id);
    validateLog({
      log: first,
      firstLog: first,
      id,
      phase: 'first',
      revision,
      scope: expected,
      expected,
    });

    const normalizedVendor = canonicalVendorKey(first.vendorName);
    if (vendorOwners.has(normalizedVendor)) {
      fail(
        `Duplicate vendorName "${first.vendorName}" across providers "${vendorOwners.get(normalizedVendor)}" and "${id}"`,
      );
    }
    vendorOwners.set(normalizedVendor, id);

    const canonicalModel =
      stripKnownProviderModelPrefix(first.reportedModelVersion, id) ?? first.reportedModelVersion;
    const normalizedModel = canonicalModel.trim().toLowerCase();
    if (modelOwners.has(normalizedModel)) {
      fail(
        `Duplicate reportedModelVersion "${first.reportedModelVersion}" across providers "${modelOwners.get(normalizedModel)}" and "${id}"`,
      );
    }
    modelOwners.set(normalizedModel, id);

    const failed = first.cases.filter((entry) => !entry.passed);
    const blocked =
      failed.length === expected.length && failed.every((entry) => isHttp403BlockedCase(entry));
    const hasRetest = retestMap.has(id);

    if (failed.length === 0) {
      if (hasRetest) {
        fail(
          `Unexpected retest log for provider "${id}" which already passed all ${expected.length} cases in first round`,
        );
      }
    } else if (blocked) {
      if (hasRetest) {
        fail(
          `Unexpected retest log for 403-blocked provider "${id}" (HTTP 403 failures cannot be silently recovered or counted as complete)`,
        );
      }
    } else if (!hasRetest) {
      fail(
        `Missing retest log for provider "${id}" (first-round non-403 failures: ${failed.map((c) => c.caseId).join(', ')})`,
      );
    }

    const retry = failed.length > 0 && !blocked ? retestMap.get(id) : null;
    if (retry) {
      const retryScope = failed.map((entry) => entry.caseId);
      validateLog({
        log: retry,
        firstLog: first,
        id,
        phase: 'retest',
        revision,
        scope: retryScope,
        expected,
      });
    }

    const firstPass = expected.length - failed.length;
    const recovered = retry ? retry.cases.filter((entry) => entry.passed).length : 0;
    const passed = firstPass + recovered;

    if (blocked && (firstPass !== 0 || recovered !== 0 || passed !== 0)) {
      fail(`Internal invariant violated: blocked provider "${id}" must have 0 passed cases`);
    }
    if (retry && firstPass >= expected.length) {
      fail(
        `Internal invariant violated: provider "${id}" with retest cannot claim full firstPass=${firstPass}`,
      );
    }

    results.push({
      id,
      vendor: first.vendorName,
      model: blocked ? first.configuredModel : first.reportedModelVersion,
      protocol: first.protocol,
      route: first.via,
      blocked,
      firstPass,
      recovered,
      passed,
    });
  }

  return {
    revision,
    expected: [...expected],
    firstPass: results.reduce((sum, row) => sum + row.firstPass, 0),
    passed: results.reduce((sum, row) => sum + row.passed, 0),
    total: results.length * expected.length,
    complete: results.filter((row) => !row.blocked && row.passed === expected.length).length,
    results,
  };
}

function readJsonFile(filePath, phase, id) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    fail(
      `Failed to read ${phase} log for provider "${id}" at ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    fail(
      `Invalid JSON in ${phase} log for provider "${id}" (${filePath}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function loadPhaseDirectory(dirPath, phase, required) {
  if (!fs.existsSync(dirPath)) {
    if (required) {
      fail(`Missing ${phase} directory: ${dirPath}`);
    }
    return new Map();
  }
  if (!fs.statSync(dirPath).isDirectory()) {
    fail(`Expected ${phase} path to be a directory: ${dirPath}`);
  }

  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const map = new Map();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -'.json'.length);
    const fullPath = path.join(dirPath, entry.name);
    map.set(id, readJsonFile(fullPath, phase, id));
  }
  return map;
}

export function verifyReleaseEvidence({
  root,
  revision = DEFAULT_REVISION,
  ids,
  expected = DEFAULT_EXPECTED_CASES,
} = {}) {
  const archiveRoot = root
    ? path.resolve(root)
    : path.resolve(import.meta.dirname, '../benchmarks', revision);
  if (!fs.existsSync(archiveRoot) || !fs.statSync(archiveRoot).isDirectory()) {
    fail(`Missing release evidence archive directory: ${archiveRoot}`);
  }

  const firstLogs = loadPhaseDirectory(path.join(archiveRoot, 'first'), 'first', true);
  const retestLogs = loadPhaseDirectory(path.join(archiveRoot, 'retest'), 'retest', false);

  return verifyReleaseEvidenceRecords({
    revision,
    ids,
    expected,
    firstLogs,
    retestLogs,
  });
}

export function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root' && argv[i + 1]) {
      opts.root = path.resolve(argv[++i]);
    } else if (arg === '--revision' && argv[i + 1]) {
      opts.revision = argv[++i];
    } else if (arg === '--ids' && argv[i + 1]) {
      opts.ids = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--expected' && argv[i + 1]) {
      opts.expected = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else {
      fail(`Unknown CLI option or missing value: ${arg}`);
    }
  }
  return opts;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const argvPath = fs.realpathSync(process.argv[1]);
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32'
      ? argvPath.toLowerCase() === selfPath.toLowerCase()
      : argvPath === selfPath;
  } catch {
    return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isMainModule()) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const summary = verifyReleaseEvidence(opts);
    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    console.error(
      `Release evidence check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exitCode = 1;
  }
}
