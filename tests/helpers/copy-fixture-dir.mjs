import fs from 'node:fs';

/**
 * Recursively copy a test fixture or historical evidence directory using an
 * explicit `filter` callback to avoid the Windows Node 22.24.0 `fs.cpSync` EIO
 * regression on recursive directory copies without `filter`.
 */
export function copyFixtureDir(src, dst) {
  fs.cpSync(src, dst, { recursive: true, filter: () => true });
}
