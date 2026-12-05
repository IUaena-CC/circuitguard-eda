import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveEprj3Project } from '../parser/hsg-builder.ts';

export interface CliEnvelope<T = unknown> {
  ok: boolean;
  value?: T;
  error?: { code: string; message: string; cause?: unknown };
  logs?: unknown[];
  durationMs?: number;
}

export interface LcedaRunnerOptions {
  executable?: string;
  timeoutMs?: number;
}

export interface LcedaSessionInfo {
  sessionId: string;
  renderId: number;
  status: string;
  headless: boolean;
  origin: 'cli' | 'user' | string;
  path: string | null;
  title: string | null;
}

/**
 * Probe common installation locations and PATH commands for the JLCEDA Pro / EasyEDA Pro CLI.
 */
export function detectLcedaExecutable(preferred?: string): string {
  const candidates: string[] = [];
  if (preferred) candidates.push(preferred);
  candidates.push('lceda-pro');
  candidates.push('D:/jialicchuang/lceda-pro/lceda-pro.exe');
  if (process.env.LOCALAPPDATA) {
    candidates.push(
      path.join(process.env.LOCALAPPDATA, 'Programs', 'JLCEDA-Pro', 'lceda-pro.exe').replace(/\\/g, '/'),
    );
  }
  candidates.push('easyeda-pro');

  for (const cand of candidates) {
    try {
      if (cand.includes('/') || cand.includes('\\')) {
        if (!fs.existsSync(cand)) continue;
      }
      execFileSync(cand, ['--help'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return cand;
    } catch {
      // try next candidate
    }
  }
  return preferred ?? 'lceda-pro';
}

/**
 * Wrapper around the EasyEDA Pro / JLCEDA Pro desktop CLI.
 * Uses stdin (`--code-file -`) for `invoke` to avoid Windows 32 KB command-line limits
 * and non-ASCII path quoting issues.
 */
export class LcedaRunner {
  private readonly executable: string;
  private readonly defaultTimeoutMs: number;

  constructor(options: LcedaRunnerOptions = {}) {
    this.executable = detectLcedaExecutable(options.executable);
    this.defaultTimeoutMs = options.timeoutMs ?? 60_000;
  }

  getExecutable(): string {
    return this.executable;
  }

  private execCli<T = unknown>(args: string[], input?: string): CliEnvelope<T> {
    let raw = '';
    try {
      raw = execFileSync(this.executable, args, {
        input,
        encoding: 'utf8',
        maxBuffer: 50 * 1024 * 1024,
      });
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      raw = e.stdout || e.stderr || '';
      if (!raw.trim()) {
        return {
          ok: false,
          error: { code: 'CLI_SPAWN_ERROR', message: e.message ?? String(err) },
        };
      }
    }
    const jsonLine = raw.trim();
    return JSON.parse(jsonLine) as CliEnvelope<T>;
  }

  doctor(): CliEnvelope<{
    endpoint: string;
    connected: boolean;
    bridgeVersion: string | null;
    versionMatch: boolean | null;
  }> {
    return this.execCli(['doctor']);
  }

  modeQuery(): CliEnvelope<{ mode: 'ONLINE' | 'HALF_OFFLINE' | 'OFFLINE' }> {
    return this.execCli(['mode', 'query']);
  }

  sessionList(): CliEnvelope<LcedaSessionInfo[]> {
    return this.execCli(['session', 'list']);
  }

  open(projectPath?: string, headless = false): CliEnvelope<{
    sessionId: string;
    renderId: number;
    path: string;
    headless: boolean;
  }> {
    const args = ['open'];
    if (projectPath) {
      let resolved = projectPath;
      if (fs.existsSync(projectPath) && fs.statSync(projectPath).isDirectory()) {
        resolved = resolveEprj3Project(projectPath).eprj3Path;
      }
      args.push('--path', resolved.replace(/\\/g, '/'));
    }
    if (headless) args.push('--headless', 'true');
    return this.execCli(args);
  }

  closeSession(sessionId: string, destroy = false): CliEnvelope<{
    sessionId: string;
    status: string;
  }> {
    const args = ['session', 'close', '--session', sessionId];
    if (destroy) args.push('--destroy');
    return this.execCli(args);
  }

  invoke<T = unknown>(sessionId: string, code: string, timeoutMs?: number): CliEnvelope<T> {
    const budget = String(timeoutMs ?? this.defaultTimeoutMs);
    return this.execCli<T>(
      ['invoke', '--session', sessionId, '--code-file', '-', '--timeout', budget],
      code,
    );
  }

  formatValidate(
    filePath: string,
    options: { lenient?: boolean; noSchema?: boolean; maxProblems?: number } = {},
  ): CliEnvelope<{
    ok: boolean;
    summary: { error: number; warning: number; info: number; byCode: Record<string, number> };
    problems: unknown[];
  }> {
    const args = ['format', 'validate', '--file', filePath.replace(/\\/g, '/')];
    if (options.lenient) args.push('--lenient', 'true');
    if (options.noSchema) args.push('--no-schema', 'true');
    if (options.maxProblems !== undefined) args.push('--max-problems', String(options.maxProblems));
    return this.execCli(args);
  }
}
