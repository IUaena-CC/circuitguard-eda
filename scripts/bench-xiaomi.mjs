// Reproduce the supplemental run without changing the frozen benchmark or .env.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadDotEnv, resolveProviderConfig } from '../src/agent/index.ts';

const cwd = path.resolve(import.meta.dirname, '..');
loadDotEnv(path.join(cwd, '.env'));
const route = resolveProviderConfig({ provider: 'hunyuan' });
const base = 'https://tokenhub.tencentmaas.com/v1';
if (route.baseUrl.replace(/\/$/, '') !== base) {
  throw new Error('Expected the configured Hunyuan TokenHub /v1 endpoint. No request sent.');
}
const model = 'mimo-v2.6-pro';
// The custom-provider branch in 0780eaf takes its key from OPENAI_API_KEY.
// Pin its destination in the same child process. Never pass secrets on argv.
const env = { ...process.env, XIAOMI_BASE_URL: base, OPENAI_API_KEY: route.apiKey };
const args = ['benchmarks/run_multi_model_bench.mjs', '--provider', 'xiaomi', '--model', model, '--cases', 'all'];
if (process.argv.includes('--dry-run')) {
  console.log('TokenHub route configured. No network calls. Command: node ' + args.join(' '));
} else {
  if (process.argv.length !== 2) throw new Error('Usage: node scripts/bench-xiaomi.mjs [--dry-run]');
  fs.mkdirSync(path.join(cwd, 'tmp'), { recursive: true });
  const out = fs.mkdtempSync(path.join(cwd, 'tmp', 'xiaomi-'));
  const run = spawnSync(process.execPath, [...args, '--out-dir', out], { cwd, env, windowsHide: true, stdio: 'inherit' });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
}
