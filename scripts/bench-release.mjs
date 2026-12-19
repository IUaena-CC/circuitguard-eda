// Reproducible 12-vendor benchmark scheduler (preview-only by default; pass --run to execute).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadDotEnv, resolveProviderConfig } from '../src/agent/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const BENCH_SCRIPT = 'benchmarks/run_multi_model_bench.mjs';
const TOKENHUB_BASE = 'https://tokenhub.tencentmaas.com/v1';
const CONCURRENCY = 2;
const HTTP_403_RE = /\bHTTP\s*403\b/i;
const EXPECTED_CASES = ['Case-01', 'Case-01B', 'Case-02', 'Case-03', 'Case-04', 'Case-05A', 'Case-05B'];

// Matches configuredModel in benchmarks/0780eaf/first/*.json.
const MODELS = {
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
};

const TOKENHUB_ENV = {
  kimi: { urls: ['KIMI_BASE_URL', 'MOONSHOT_BASE_URL'], key: 'MOONSHOT_API_KEY' },
  minimax: { urls: ['MINIMAX_BASE_URL'], key: 'MINIMAX_API_KEY' },
  xiaomi: { urls: ['XIAOMI_BASE_URL'], key: 'OPENAI_API_KEY' },
};

function fail(msg) {
  console.error(`[bench-release] ${msg}`);
  process.exit(1);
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

function readRetestCases(firstDir, id) {
  const logPath = path.join(path.resolve(firstDir), `${id}.json`);
  if (!fs.existsSync(logPath) || !fs.statSync(logPath).isFile()) {
    fail(`Missing first-round log: ${logPath}`);
  }
  const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
  if (log?.providerId !== id || !Array.isArray(log.cases)) {
    fail(`Invalid first-round log for "${id}": ${logPath}`);
  }
  if (log.configuredModel && log.configuredModel !== MODELS[id]) {
    fail(`Model mismatch in ${logPath}: got "${log.configuredModel}", expected "${MODELS[id]}"`);
  }
  const byId = new Map(log.cases.map((c) => [c?.caseId, c]));
  if (byId.size !== EXPECTED_CASES.length || EXPECTED_CASES.some((c) => !byId.has(c))) {
    fail(`First-round log for "${id}" must contain all ${EXPECTED_CASES.length} benchmark cases.`);
  }
  const failed = EXPECTED_CASES.map((c) => byId.get(c)).filter((c) => c.passed !== true);
  if (failed.length === 0) {
    console.log(`[skip] ${id}: all ${EXPECTED_CASES.length} cases passed in first round.`);
    return null;
  }
  if (failed.length === EXPECTED_CASES.length && failed.every(isHttp403)) {
    console.log(`[skip] ${id}: all ${EXPECTED_CASES.length} cases failed with HTTP 403; skipping retest.`);
    return null;
  }
  return failed.map((c) => c.caseId).join(',');
}

function resolveTokenHubKey() {
  loadDotEnv(path.join(REPO_ROOT, '.env'));
  const route = resolveProviderConfig({ provider: 'hunyuan' });
  let u;
  try {
    u = new URL(route.baseUrl);
  } catch {
    fail(`Expected Hunyuan TokenHub endpoint (${TOKENHUB_BASE}). No request sent.`);
  }
  const norm = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || norm !== TOKENHUB_BASE) {
    fail(`Expected Hunyuan TokenHub endpoint (${TOKENHUB_BASE}). No request sent.`);
  }
  if (!route.apiKey?.trim()) fail('Missing HUNYUAN_API_KEY for TokenHub providers. No request sent.');
  return route.apiKey.trim();
}

function buildChildEnv(id, tokenHubKey) {
  const map = TOKENHUB_ENV[id];
  if (!map) return { ...process.env };
  const env = { ...process.env, [map.key]: tokenHubKey };
  for (const urlVar of map.urls) env[urlVar] = TOKENHUB_BASE;
  return env;
}

function runChild(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: REPO_ROOT, env, windowsHide: true, stdio: 'inherit' });
    child.on('error', (err) => resolve({ ok: false, code: 1, error: err.message }));
    child.on('close', (code) => resolve({ ok: code === 0, code: code ?? 1 }));
  });
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        provider: { type: 'string' },
        run: { type: 'boolean', default: false },
        'retest-from': { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    fail(`${err instanceof Error ? err.message : String(err)}\nUsage: node scripts/bench-release.mjs [--provider <id>] [--retest-from <first-dir>] [--run]`);
  }

  const provider = values.provider?.trim().toLowerCase();
  const retestFrom = values['retest-from'];
  if (values.provider !== undefined && (!provider || !Object.hasOwn(MODELS, provider))) {
    fail(`Unknown --provider "${values.provider}". Expected: ${Object.keys(MODELS).join(', ')}`);
  }
  if (retestFrom !== undefined && (!provider || !retestFrom.trim())) {
    fail('--retest-from <first-dir> must be paired with --provider <id>.');
  }

  const targetIds = provider ? [provider] : Object.keys(MODELS);
  const jobs = [];
  for (const id of targetIds) {
    const casesArg = retestFrom !== undefined ? readRetestCases(retestFrom, id) : 'all';
    if (casesArg) jobs.push({ id, model: MODELS[id], casesArg });
  }
  if (jobs.length === 0) return;

  const phase = retestFrom !== undefined ? 'retest' : 'first';
  if (!values.run) {
    console.log('PREVIEW ONLY (no files written, no .env read, no API charges). Pass --run to execute.');
    console.log(`Phase: ${phase} | Max parallel: ${CONCURRENCY} | Output: tmp/bench-release-${phase}-<rand>/<provider>`);
    for (const job of jobs) {
      const route = TOKENHUB_ENV[job.id] ? `tokenhub-via-hunyuan (${TOKENHUB_BASE}, child env only)` : 'provider-default';
      console.log(`- ${job.id} (${job.model}) [${route}]`);
      console.log(`  node ${BENCH_SCRIPT} --provider ${job.id} --model ${job.model} --cases ${job.casesArg} --out-dir tmp/bench-release-${phase}-<rand>/${job.id}`);
    }
    return;
  }

  const tokenHubKey = jobs.some((j) => Object.hasOwn(TOKENHUB_ENV, j.id)) ? resolveTokenHubKey() : null;
  const tmpRoot = path.join(REPO_ROOT, 'tmp');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const runRoot = fs.mkdtempSync(path.join(tmpRoot, `bench-release-${phase}-`));
  const relRoot = path.relative(REPO_ROOT, runRoot).replace(/\\/g, '/');
  console.log(`Running ${jobs.length} provider(s) (concurrency=${Math.min(CONCURRENCY, jobs.length)}) -> ${relRoot}`);

  let cursor = 0;
  let failedCount = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      const outDir = path.join(runRoot, job.id);
      const args = [BENCH_SCRIPT, '--provider', job.id, '--model', job.model, '--cases', job.casesArg, '--out-dir', outDir];
      const res = await runChild(args, buildChildEnv(job.id, tokenHubKey));
      if (!res.ok) {
        failedCount++;
        console.error(`[bench-release] ${job.id} exited with code ${res.code}${res.error ? ` (${res.error})` : ''}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
  console.log(`Done. Output root (not auto-archived): ${relRoot}`);
  if (failedCount > 0) process.exitCode = 1;
}

await main();
