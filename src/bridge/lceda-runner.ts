import { execFileSync } from 'node:child_process';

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

/**
 * Wrapper around the EasyEDA Pro / JLCEDA Pro desktop CLI.
 * Uses stdin (`--code-file -`) for `invoke` to avoid Windows 32 KB command-line limits
 * and non-ASCII path quoting issues.
 */
export class LcedaRunner {
  private readonly executable: string;
  private readonly defaultTimeoutMs: number;

  constructor(options: LcedaRunnerOptions = {}) {
    this.executable = options.executable ?? 'lceda-pro';
    this.defaultTimeoutMs = options.timeoutMs ?? 60_000;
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

  open(projectPath?: string, headless = false): CliEnvelope<{
    sessionId: string;
    renderId: number;
    path: string;
    headless: boolean;
  }> {
    const args = ['open'];
    if (projectPath) args.push('--path', projectPath);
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
    const args = ['format', 'validate', '--file', filePath];
    if (options.lenient) args.push('--lenient', 'true');
    if (options.noSchema) args.push('--no-schema', 'true');
    if (options.maxProblems !== undefined) args.push('--max-problems', String(options.maxProblems));
    return this.execCli(args);
  }
}
