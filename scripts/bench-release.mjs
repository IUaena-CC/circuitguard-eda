// Reproducible 12-vendor benchmark scheduler (preview-only by default; pass --run to execute).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isVerifiedRun } from '../benchmarks/evidence.mjs';
import { loadDotEnv, resolveProviderConfig } from '../src/agent/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const BENCH_SCRIPT = 'benchmarks/run_multi_model_bench.mjs';
const TOKENHUB_BASE = 'https://tokenhub.tencentmaas.com/v1';
export const CONCURRENCY = 2;
export const DEFAULT_RETRIES = 1;
const MAX_RETRIES = 3;
const GIT_COMMIT_RE = /^[0-9a-f]{7,40}$/i;
const HTTP_403_RE = /\bHTTP\s*403\b/i;
const SAFE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const EXPECTED_CASES = Object.freeze([
  'Case-01',
  'Case-01B',
  'Case-02',
  'Case-03',
  'Case-04',
  'Case-05A',
  'Case-05B',
]);

// Matches configuredModel in benchmarks/8a63201/first/*.json (and 0780eaf baseline).
export const MODELS = Object.freeze({
  anthropic: 'claude-sonnet-5-5',
  deepseek: 'deepseek-chat',
  gemini: 'gemini-4-carbon',
  hunyuan: 'hy4',
  kimi: 'kimi-k3.1-pro-highspeed',
  minimax: 'minimax-m4',
  openai: 'gpt-6.2-sol',
  qwen: 'qwen4-max',
  stepfun: 'step-5',
  xai: 'grok-4.7',
  xiaomi: 'mimo-v2.6-pro',
  zhipu: 'glm-5.4',
});

// Must match PROVIDER_MODEL_PATTERNS in scripts/check-release-evidence.mjs to forbid vendor mixing.
export const PROVIDER_MODEL_PATTERNS = Object.freeze({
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

const TOKENHUB_ENV = {
  kimi: { urls: ['KIMI_BASE_URL', 'MOONSHOT_BASE_URL'], key: 'MOONSHOT_API_KEY' },
  minimax: { urls: ['MINIMAX_BASE_URL'], key: 'MINIMAX_API_KEY' },
  xiaomi: { urls: ['XIAOMI_BASE_URL'], key: 'OPENAI_API_KEY' },
};

const USAGE =
  'Usage: node scripts/bench-release.mjs [--provider <id>] [--model <name>] [--retest-from <first-dir>] [--out-dir <dir>] [--retries <0-3>] [--run]';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function redactSecret(text, secret) {
  if (!secret || typeof text !== 'string') return text;
  return text.split(secret).join('[redacted]');
}

function formatPath(targetPath) {
  const resolved = path.resolve(targetPath);
  const rel = path.relative(REPO_ROOT, resolved);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return rel === '' ? '.' : resolved;
}

function formatRelativeTo(baseDir, targetPath) {
  const rel = path.relative(baseDir, targetPath);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return formatPath(targetPath);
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

function isHttp403(entry) {
  return (
    entry?.passed === false &&
    Array.isArray(entry.toolCalls) &&
    entry.toolCalls.length === 0 &&
    typeof entry.summary === 'string' &&
    HTTP_403_RE.test(entry.summary)
  );
}

function assertValidModelForProvider(id, model) {
  if (!isNonEmptyString(model) || model !== model.trim() || !SAFE_MODEL_RE.test(model)) {
    throw new Error(`Invalid --model value for "${id}". Use a plain model identifier without spaces or credentials.`);
  }
  const pattern = PROVIDER_MODEL_PATTERNS[id];
  if (!pattern || !pattern.test(model)) {
    throw new Error(`Model "${model}" does not match provider "${id}" (mixing vendors is forbidden).`);
  }
}

export function parseCliArgs(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        provider: { type: 'string' },
        model: { type: 'string' },
        run: { type: 'boolean', default: false },
        'retest-from': { type: 'string' },
        'out-dir': { type: 'string' },
        retries: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}\n${USAGE}`);
  }

  const provider = values.provider?.trim().toLowerCase();
  if (values.provider !== undefined && (!provider || !Object.hasOwn(MODELS, provider))) {
    throw new Error(`Unknown --provider "${values.provider}". Expected: ${Object.keys(MODELS).join(', ')}`);
  }

  const model = values.model !== undefined ? values.model.trim() : undefined;
  if (values.model !== undefined) {
    if (!provider) {
      throw new Error('--model <name> must be paired with --provider <id> (cannot override all 12 vendors with one model).');
    }
    if (!values.model || !model) {
      throw new Error('--model must be a non-empty model identifier.');
    }
    assertValidModelForProvider(provider, values.model);
  }

  const retestFrom = values['retest-from'];
  if (retestFrom !== undefined && (!provider || !retestFrom.trim())) {
    throw new Error('--retest-from <first-dir> must be paired with --provider <id>.');
  }

  const outDirRaw = values['out-dir'];
  if (outDirRaw !== undefined && !outDirRaw.trim()) {
    throw new Error('--out-dir must be a non-empty directory path.');
  }

  let retries = DEFAULT_RETRIES;
  if (values.retries !== undefined) {
    const raw = values.retries.trim();
    if (!/^\d+$/.test(raw)) {
      throw new Error(`Invalid --retries "${values.retries}". Expected an integer in 0..${MAX_RETRIES}.`);
    }
    retries = Number.parseInt(raw, 10);
    if (retries < 0 || retries > MAX_RETRIES) {
      throw new Error(`Invalid --retries "${values.retries}". Expected an integer in 0..${MAX_RETRIES}.`);
    }
  }

  return {
    provider,
    model,
    run: values.run,
    retestFrom: retestFrom !== undefined ? retestFrom.trim() : undefined,
    outDir: outDirRaw !== undefined ? path.resolve(outDirRaw.trim()) : undefined,
    retries,
  };
}

function readRetestCases(firstDir, id, expectedModel) {
  const logPath = path.join(path.resolve(firstDir), `${id}.json`);
  if (!fs.existsSync(logPath) || !fs.statSync(logPath).isFile()) {
    throw new Error(`Missing first-round log: ${logPath}`);
  }
  let log;
  try {
    log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
  } catch (err) {
    throw new Error(`Invalid JSON in first-round log ${logPath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isPlainObject(log) || log.providerId !== id || !Array.isArray(log.cases)) {
    throw new Error(`Invalid first-round log for "${id}": ${logPath}`);
  }
  if (!isNonEmptyString(log.configuredModel)) {
    throw new Error(`Missing configuredModel in first-round log: ${logPath}`);
  }
  if (log.configuredModel !== expectedModel) {
    throw new Error(`Model mismatch in ${logPath}: got "${log.configuredModel}", expected "${expectedModel}"`);
  }
  const byId = new Map();
  for (const entry of log.cases) {
    if (!isPlainObject(entry) || !isNonEmptyString(entry.caseId)) {
      throw new Error(`Invalid case entry in first-round log for "${id}": ${logPath}`);
    }
    if (byId.has(entry.caseId)) {
      throw new Error(`Duplicate caseId "${entry.caseId}" in first-round log for "${id}": ${logPath}`);
    }
    byId.set(entry.caseId, entry);
  }
  if (byId.size !== EXPECTED_CASES.length || EXPECTED_CASES.some((c) => !byId.has(c))) {
    throw new Error(`First-round log for "${id}" must contain all ${EXPECTED_CASES.length} benchmark cases.`);
  }
  for (const caseId of EXPECTED_CASES) {
    if (typeof byId.get(caseId).passed !== 'boolean') {
      throw new Error(`Invalid passed flag for "${caseId}" in first-round log: ${logPath}`);
    }
  }
  if (typeof log.allPassed !== 'boolean') {
    throw new Error(`Invalid allPassed flag in first-round log: ${logPath}`);
  }
  const computedAllPassed = EXPECTED_CASES.every((c) => byId.get(c).passed === true);
  if (log.allPassed !== computedAllPassed) {
    throw new Error(`Inconsistent allPassed=${log.allPassed} in first-round log: ${logPath}`);
  }
  const failed = EXPECTED_CASES.map((c) => byId.get(c)).filter((c) => c.passed !== true);
  if (failed.length === 0) {
    return { skipReason: `all ${EXPECTED_CASES.length} cases passed in first round`, expectedCases: null };
  }
  if (failed.length === EXPECTED_CASES.length && failed.every(isHttp403)) {
    return { skipReason: `all ${EXPECTED_CASES.length} cases failed with HTTP 403; skipping retest`, expectedCases: null };
  }
  return { skipReason: null, expectedCases: failed.map((c) => c.caseId) };
}

export function buildJobs({ provider, model, retestFrom }, { log = console.log } = {}) {
  const targetIds = provider ? [provider] : Object.keys(MODELS);
  const jobs = [];
  for (const id of targetIds) {
    const selectedModel = model ?? MODELS[id];
    assertValidModelForProvider(id, selectedModel);
    if (retestFrom !== undefined) {
      const res = readRetestCases(retestFrom, id, selectedModel);
      if (res.skipReason) {
        log(`[skip] ${id}: ${res.skipReason}.`);
        continue;
      }
      jobs.push({
        id,
        model: selectedModel,
        casesArg: res.expectedCases.join(','),
        expectedCases: res.expectedCases,
        phase: 'retest',
      });
    } else {
      jobs.push({
        id,
        model: selectedModel,
        casesArg: 'all',
        expectedCases: [...EXPECTED_CASES],
        phase: 'first',
      });
    }
  }
  return jobs;
}

export function getAttemptLogPath(attemptOutDir, job) {
  if (job.expectedCases.length !== EXPECTED_CASES.length) {
    return path.join(attemptOutDir, 'subsets', job.expectedCases.join('_'), 'logs', `${job.id}.json`);
  }
  return path.join(attemptOutDir, 'logs', `${job.id}.json`);
}

export function validateAttemptLog(logPath, job) {
  if (!fs.existsSync(logPath)) {
    return { complete: false, error: `Missing log file: ${logPath}` };
  }
  let stat;
  try {
    stat = fs.statSync(logPath);
  } catch (err) {
    return { complete: false, error: `Unreadable log file ${logPath}: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!stat.isFile()) {
    return { complete: false, error: `Log path is not a regular file: ${logPath}` };
  }

  let log;
  try {
    log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
  } catch (err) {
    return { complete: false, error: `Invalid JSON in ${logPath}: ${err instanceof Error ? err.message : String(err)}` };
  }

  if (!isPlainObject(log)) {
    return { complete: false, error: `Log must be a JSON object: ${logPath}` };
  }
  if (log.providerId !== job.id) {
    return { complete: false, error: `providerId mismatch: expected "${job.id}", got ${JSON.stringify(log.providerId)}` };
  }
  if (log.configuredModel !== job.model) {
    return { complete: false, error: `configuredModel mismatch: expected "${job.model}", got ${JSON.stringify(log.configuredModel)}` };
  }
  for (const field of ['vendorName', 'protocol', 'via', 'reportedModelVersion', 'toolScope', 'gitCommit']) {
    if (!isNonEmptyString(log[field])) {
      return { complete: false, error: `Missing or empty "${field}" in log` };
    }
  }
  if (log.toolScope !== 'isolated-benchmark') {
    return { complete: false, error: `toolScope must be "isolated-benchmark", got ${JSON.stringify(log.toolScope)}` };
  }
  if (!isNonEmptyString(log.timestamp) || !Number.isFinite(Date.parse(log.timestamp))) {
    return { complete: false, error: `Invalid or missing timestamp: ${JSON.stringify(log.timestamp)}` };
  }

  const modelPattern = PROVIDER_MODEL_PATTERNS[job.id];
  if (modelPattern && !modelPattern.test(log.reportedModelVersion.trim())) {
    return {
      complete: false,
      error: `reportedModelVersion ${JSON.stringify(log.reportedModelVersion)} does not match provider "${job.id}"`,
    };
  }

  if (!isNonEmptyString(log.command)) {
    return { complete: false, error: 'Missing or empty command field' };
  }
  const providerFlag = extractCliFlagValue(log.command, '--provider');
  if (!providerFlag.present || providerFlag.duplicate || providerFlag.value !== job.id) {
    return { complete: false, error: `command --provider mismatch: expected "${job.id}", got ${JSON.stringify(providerFlag.value)}` };
  }
  const expectedCasesStr = job.expectedCases.join(',');
  const casesFlag = extractCliFlagValue(log.command, '--cases');
  if (!casesFlag.present || casesFlag.duplicate || casesFlag.value !== expectedCasesStr) {
    return { complete: false, error: `command --cases mismatch: expected "${expectedCasesStr}", got ${JSON.stringify(casesFlag.value)}` };
  }
  const modelFlag = extractCliFlagValue(log.command, '--model');
  if (!modelFlag.present || modelFlag.duplicate || modelFlag.value !== job.model) {
    return { complete: false, error: `command --model mismatch: expected "${job.model}", got ${JSON.stringify(modelFlag.value)}` };
  }

  if (!Array.isArray(log.cases)) {
    return { complete: false, error: 'cases must be an array' };
  }
  const seen = new Set();
  for (let i = 0; i < log.cases.length; i++) {
    const entry = log.cases[i];
    if (!isPlainObject(entry) || !isNonEmptyString(entry.caseId)) {
      return { complete: false, error: `cases[${i}] must be an object with non-empty caseId` };
    }
    if (seen.has(entry.caseId)) {
      return { complete: false, error: `Duplicate caseId "${entry.caseId}" in log` };
    }
    seen.add(entry.caseId);
    if (typeof entry.passed !== 'boolean') {
      return { complete: false, error: `cases[${i}].passed must be a boolean` };
    }
    if (!isNonEmptyString(entry.summary)) {
      return { complete: false, error: `cases[${i}].summary must be a non-empty string` };
    }
    if (typeof entry.durationMs !== 'number' || !Number.isFinite(entry.durationMs) || entry.durationMs < 0) {
      return { complete: false, error: `cases[${i}].durationMs must be a non-negative finite number` };
    }
    if (!Number.isInteger(entry.turnsUsed) || entry.turnsUsed < 0) {
      return { complete: false, error: `cases[${i}].turnsUsed must be a non-negative integer` };
    }
    if (!Array.isArray(entry.toolCalls) || entry.toolCalls.some((c) => !isPlainObject(c))) {
      return { complete: false, error: `cases[${i}].toolCalls must be an array of objects` };
    }
    if (!isNonEmptyString(entry.reportedModelVersion)) {
      return { complete: false, error: `cases[${i}].reportedModelVersion must be a non-empty string` };
    }
  }

  const missing = job.expectedCases.filter((caseId) => !seen.has(caseId));
  if (missing.length > 0) {
    return { complete: false, error: `Missing required caseId(s): ${missing.join(', ')}` };
  }
  const expectedSet = new Set(job.expectedCases);
  const unexpected = log.cases.map((c) => c.caseId).filter((caseId) => !expectedSet.has(caseId));
  if (unexpected.length > 0) {
    return { complete: false, error: `Unexpected caseId(s): ${unexpected.join(', ')}` };
  }
  for (let i = 0; i < job.expectedCases.length; i++) {
    if (log.cases[i].caseId !== job.expectedCases[i]) {
      return {
        complete: false,
        error: `Case order mismatch: expected [${job.expectedCases.join(', ')}], got [${log.cases.map((c) => c.caseId).join(', ')}]`,
      };
    }
  }

  const computedAllPassed = log.cases.every((c) => c.passed === true);
  if (typeof log.allPassed !== 'boolean' || log.allPassed !== computedAllPassed) {
    return { complete: false, error: `allPassed (${JSON.stringify(log.allPassed)}) does not match case results (${computedAllPassed})` };
  }

  const passedCases = log.cases.filter((c) => c.passed === true).length;
  const blocked403 = log.cases.length === EXPECTED_CASES.length && log.cases.every(isHttp403);
  const verifiedFullRun =
    job.phase === 'first' &&
    job.expectedCases.length === EXPECTED_CASES.length &&
    computedAllPassed &&
    isVerifiedRun(log, EXPECTED_CASES);

  const warnings = [];
  if (!GIT_COMMIT_RE.test(log.gitCommit)) {
    warnings.push(`gitCommit "${log.gitCommit}" is not a 7-40 hex SHA (not archive-ready)`);
  }
  if (job.phase === 'first' && computedAllPassed && !verifiedFullRun) {
    warnings.push('all 7 cases passed but log failed isVerifiedRun(log, EXPECTED_CASES)');
  }

  return {
    complete: true,
    error: null,
    allPassed: computedAllPassed,
    passedCases,
    totalCases: job.expectedCases.length,
    blocked403,
    verifiedFullRun,
    gitCommit: log.gitCommit,
    reportedModelVersion: log.reportedModelVersion,
    timestamp: log.timestamp,
    warnings,
  };
}

function defaultResolveTokenHubKey() {
  loadDotEnv(path.join(REPO_ROOT, '.env'));
  const route = resolveProviderConfig({ provider: 'hunyuan' });
  let u;
  try {
    u = new URL(route.baseUrl);
  } catch {
    throw new Error(`Expected Hunyuan TokenHub endpoint (${TOKENHUB_BASE}). No request sent.`);
  }
  const norm = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || norm !== TOKENHUB_BASE) {
    throw new Error(`Expected Hunyuan TokenHub endpoint (${TOKENHUB_BASE}). No request sent.`);
  }
  if (!route.apiKey?.trim()) {
    throw new Error('Missing HUNYUAN_API_KEY for TokenHub providers. No request sent.');
  }
  return route.apiKey.trim();
}

function buildChildEnv(id, tokenHubKey) {
  const map = TOKENHUB_ENV[id];
  if (!map) return { ...process.env };
  const env = { ...process.env, [map.key]: tokenHubKey };
  for (const urlVar of map.urls) env[urlVar] = TOKENHUB_BASE;
  return env;
}

function defaultRunChild(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: REPO_ROOT, env, windowsHide: true, stdio: 'inherit' });
    child.on('error', (err) => resolve({ ok: false, code: null, signal: null, error: err.message }));
    child.on('close', (code, signal) => resolve({ ok: code === 0 && !signal, code, signal: signal ?? null, error: null }));
  });
}

function ensureNoOverwrite(runRoot, jobs) {
  if (fs.existsSync(runRoot) && !fs.statSync(runRoot).isDirectory()) {
    throw new Error(`--out-dir exists and is not a directory: ${runRoot}`);
  }
  const conflicts = [];
  for (const job of jobs) {
    const providerDir = path.join(runRoot, job.id);
    if (fs.existsSync(providerDir)) conflicts.push(providerDir);
  }
  if (jobs.length > 1) {
    const manifestPath = path.join(runRoot, 'scheduler-manifest.json');
    if (fs.existsSync(manifestPath)) conflicts.push(manifestPath);
  }
  if (conflicts.length > 0) {
    throw new Error(`Refusing to overwrite existing output path(s):\n- ${conflicts.join('\n- ')}`);
  }
}

export async function scheduleBenchRelease({
  jobs,
  outDir,
  retries = DEFAULT_RETRIES,
  phase = jobs[0]?.phase ?? 'first',
  runChild = defaultRunChild,
  resolveTokenHubKey = defaultResolveTokenHubKey,
  log = console.log,
  warn = console.error,
}) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error('No benchmark jobs to run.');
  }

  const resolvedOutDir = outDir !== undefined ? path.resolve(outDir) : undefined;
  if (resolvedOutDir !== undefined) {
    ensureNoOverwrite(resolvedOutDir, jobs);
  }

  const tokenHubKey = jobs.some((j) => Object.hasOwn(TOKENHUB_ENV, j.id)) ? resolveTokenHubKey() : null;

  let runRoot;
  if (resolvedOutDir !== undefined) {
    runRoot = resolvedOutDir;
    fs.mkdirSync(runRoot, { recursive: true });
  } else {
    const tmpRoot = path.join(REPO_ROOT, 'tmp');
    fs.mkdirSync(tmpRoot, { recursive: true });
    runRoot = fs.mkdtempSync(path.join(tmpRoot, `bench-release-${phase}-`));
  }

  const displayRoot = formatPath(runRoot);
  const concurrency = Math.min(CONCURRENCY, jobs.length);
  log(`Running ${jobs.length} provider(s) (concurrency=${concurrency}, retries=${retries}) -> ${displayRoot}`);

  const results = new Array(jobs.length);
  let cursor = 0;

  async function runOneJob(job) {
    const providerDir = path.join(runRoot, job.id);
    const maxAttempts = 1 + retries;
    const attempts = [];
    let selectedValidation = null;
    let selectedLogPath = null;
    let finalExitClean = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // Attempt 1 writes to <runRoot>/<id>; recovery attempts write to <runRoot>/<id>/recovery-<n> so nothing is overwritten.
      const attemptOutDir = attempt === 1 ? providerDir : path.join(providerDir, `recovery-${attempt - 1}`);
      fs.mkdirSync(attemptOutDir, { recursive: false });
      const logPath = getAttemptLogPath(attemptOutDir, job);
      const args = [BENCH_SCRIPT, '--provider', job.id, '--model', job.model, '--cases', job.casesArg, '--out-dir', attemptOutDir];

      const startedAt = new Date().toISOString();
      const startedMs = performance.now();
      let res;
      try {
        res = await runChild(args, buildChildEnv(job.id, tokenHubKey));
      } catch (err) {
        res = { ok: false, code: null, signal: null, error: err instanceof Error ? err.message : String(err) };
      }
      const durationMs = Math.round(performance.now() - startedMs);
      const exitCode = res?.code ?? null;
      const signal = res?.signal ?? null;
      const spawnError = res?.error ? redactSecret(String(res.error), tokenHubKey) : null;

      const validation = validateAttemptLog(logPath, job);
      const expectedExitCode = validation.complete ? (validation.allPassed ? 0 : 1) : null;
      const exitClean = validation.complete && !spawnError && !signal && exitCode === expectedExitCode;
      const warnings = [...(validation.warnings ?? [])];
      if (validation.complete && !exitClean) {
        warnings.push(
          `abnormal exit after complete log (code=${JSON.stringify(exitCode)}, signal=${JSON.stringify(signal)}${spawnError ? `, error=${spawnError}` : ''})`,
        );
      }

      attempts.push({
        attempt,
        startedAt,
        durationMs,
        outDir: formatRelativeTo(runRoot, attemptOutDir),
        logPath: fs.existsSync(logPath) ? formatRelativeTo(runRoot, logPath) : null,
        exitCode,
        signal,
        spawnError: spawnError || null,
        complete: validation.complete,
        validationError: validation.complete ? null : redactSecret(validation.error, tokenHubKey),
        allPassed: validation.complete ? validation.allPassed : false,
        passedCases: validation.complete ? validation.passedCases : null,
        totalCases: job.expectedCases.length,
        blocked403: validation.complete ? validation.blocked403 : false,
        verifiedFullRun: validation.complete ? validation.verifiedFullRun : false,
        gitCommit: validation.complete ? validation.gitCommit : null,
        reportedModelVersion: validation.complete ? validation.reportedModelVersion : null,
        exitClean,
        warnings,
      });

      if (validation.complete) {
        selectedValidation = validation;
        selectedLogPath = formatRelativeTo(runRoot, logPath);
        finalExitClean = exitClean;
        for (const w of warnings) {
          warn(`[bench-release] ${job.id} attempt ${attempt} warning: ${w}`);
        }
        break;
      }

      warn(
        `[bench-release] ${job.id} attempt ${attempt}/${maxAttempts} incomplete (code=${JSON.stringify(exitCode)}${signal ? `, signal=${signal}` : ''}): ${redactSecret(validation.error, tokenHubKey)}`,
      );
      if (attempt < maxAttempts) {
        log(`[bench-release] ${job.id}: preserving attempt ${attempt} record and retrying in ${formatRelativeTo(runRoot, path.join(providerDir, `recovery-${attempt}`))}`);
      }
    }

    let status;
    if (!selectedValidation) {
      status = 'incomplete';
    } else if (selectedValidation.blocked403) {
      status = 'complete_blocked_403';
    } else if (selectedValidation.allPassed) {
      status = 'complete_all_passed';
    } else {
      status = 'complete_partial';
    }

    const record = {
      id: job.id,
      phase: job.phase,
      model: job.model,
      casesScope: [...job.expectedCases],
      status,
      recoveredFromIncomplete: selectedValidation !== null && attempts.length > 1,
      completeLog: selectedValidation !== null,
      allPassed: selectedValidation?.allPassed ?? false,
      verifiedFullRun: selectedValidation?.verifiedFullRun ?? false,
      blocked403: selectedValidation?.blocked403 ?? false,
      passedCases: selectedValidation?.passedCases ?? null,
      totalCases: job.expectedCases.length,
      gitCommit: selectedValidation?.gitCommit ?? null,
      reportedModelVersion: selectedValidation?.reportedModelVersion ?? null,
      exitClean: finalExitClean,
      selectedLogPath,
      warnings: attempts.at(-1)?.warnings ?? [],
      attempts,
    };

    const attemptsPath = path.join(providerDir, 'attempts.json');
    fs.writeFileSync(attemptsPath, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    return record;
  }

  async function worker() {
    while (cursor < jobs.length) {
      const idx = cursor++;
      results[idx] = await runOneJob(jobs[idx]);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));

  const gitCommits = [...new Set(results.map((r) => r.gitCommit).filter(Boolean))].sort();
  if (gitCommits.length > 1) {
    warn(`[bench-release] WARNING: mixed gitCommit values across completed logs: ${gitCommits.join(', ')}`);
  }

  const manifest = {
    timestamp: new Date().toISOString(),
    phase,
    concurrency,
    maxRetries: retries,
    providerCount: results.length,
    completeProviders: results.filter((r) => r.completeLog).length,
    verifiedFullProviders: results.filter((r) => r.verifiedFullRun).length,
    blocked403Providers: results.filter((r) => r.blocked403).length,
    partialProviders: results.filter((r) => r.status === 'complete_partial').length,
    incompleteProviders: results.filter((r) => r.status === 'incomplete').length,
    totalPassedCases: results.reduce((sum, r) => sum + (typeof r.passedCases === 'number' ? r.passedCases : 0), 0),
    totalExpectedCases: results.reduce((sum, r) => sum + r.totalCases, 0),
    gitCommits,
    providers: results,
  };

  if (jobs.length > 1) {
    const manifestPath = path.join(runRoot, 'scheduler-manifest.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  }

  const allSucceeded = results.every((r) =>
    r.completeLog &&
    r.exitClean &&
    r.allPassed &&
    (r.phase !== 'first' || r.verifiedFullRun),
  );

  log(
    `Done (${displayRoot}): complete=${manifest.completeProviders}/${manifest.providerCount}, passedCases=${manifest.totalPassedCases}/${manifest.totalExpectedCases}, verifiedFull=${manifest.verifiedFullProviders}, blocked403=${manifest.blocked403Providers}, partial=${manifest.partialProviders}, incomplete=${manifest.incompleteProviders}.`,
  );
  return { runRoot, manifest, allSucceeded };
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

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const jobs = buildJobs(opts);
  if (jobs.length === 0) return;

  const phase = opts.retestFrom !== undefined ? 'retest' : 'first';
  if (!opts.run) {
    const displayRoot = opts.outDir ? formatPath(opts.outDir) : `tmp/bench-release-${phase}-<rand>`;
    console.log('PREVIEW ONLY (no files written, no .env read, no API charges). Pass --run to execute.');
    console.log(`Phase: ${phase} | Max parallel: ${Math.min(CONCURRENCY, jobs.length)} | Retries (incomplete/crash only): ${opts.retries} | Output: ${displayRoot}/<provider>`);
    if (opts.outDir) {
      const existing = jobs.filter((j) => fs.existsSync(path.join(opts.outDir, j.id))).map((j) => j.id);
      if (existing.length > 0) {
        console.log(`WARNING: existing provider output dir(s) under ${displayRoot} will refuse overwrite on --run: ${existing.join(', ')}`);
      }
      if (jobs.length > 1 && fs.existsSync(path.join(opts.outDir, 'scheduler-manifest.json'))) {
        console.log(`WARNING: existing scheduler-manifest.json under ${displayRoot} will refuse overwrite on --run.`);
      }
    }
    for (const job of jobs) {
      const route = TOKENHUB_ENV[job.id] ? `tokenhub-via-hunyuan (${TOKENHUB_BASE}, child env only)` : 'provider-default';
      console.log(`- ${job.id} (${job.model}) [${route}]`);
      console.log(`  node ${BENCH_SCRIPT} --provider ${job.id} --model ${job.model} --cases ${job.casesArg} --out-dir ${displayRoot}/${job.id}`);
    }
    return;
  }

  const { allSucceeded } = await scheduleBenchRelease({
    jobs,
    outDir: opts.outDir,
    retries: opts.retries,
    phase,
  });
  if (!allSucceeded) process.exitCode = 1;
}

if (isMainModule()) {
  try {
    await main();
  } catch (err) {
    console.error(`[bench-release] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
