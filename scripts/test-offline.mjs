import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const cwd = path.resolve(import.meta.dirname, '..');
const files = readdirSync(path.join(cwd, 'tests'))
  .filter(name => name.endsWith('.test.mjs') && !['fixer.test.mjs', 'cli-mcp.test.mjs'].includes(name))
  .map(name => 'tests/' + name);
for (const args of [files, ['--test-name-pattern=CLI inspect|circuitguard-mcp', 'tests/cli-mcp.test.mjs']]) {
  execFileSync(process.execPath, ['--test', '--test-concurrency=1', ...args], { cwd, stdio: 'inherit' });
}
