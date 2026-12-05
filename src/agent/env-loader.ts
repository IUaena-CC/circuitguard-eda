import fs from 'node:fs';
import path from 'node:path';

/**
 * Load key=value pairs from a `.env` file into `process.env` without overwriting
 * existing non-empty environment variables and without ever printing secret values.
 */
export function loadDotEnv(dotEnvPath?: string): Record<string, string> {
  const resolved = path.resolve(dotEnvPath ?? path.join(process.cwd(), '.env'));
  const loaded: Record<string, string> = {};
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return loaded;
  }

  const raw = fs.readFileSync(resolved, 'utf8');
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = cleaned.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let val = cleaned.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    } else {
      const hashIdx = val.indexOf(' #');
      if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
    }

    loaded[key] = val;
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
  return loaded;
}
