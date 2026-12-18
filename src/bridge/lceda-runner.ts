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
 * Probe common installation locations, Windows Uninstall registry, environment overrides,
 * and PATH commands for the JLCEDA Pro / EasyEDA Pro CLI across Windows, macOS, and Linux.
 */
export function detectLcedaExecutable(preferred?: string): string {
  const candidates: string[] = [];
  const pushUnique = (cand?: string | null) => {
    if (!cand) return;
    const norm = cand.trim();
    if (norm && !candidates.includes(norm)) candidates.push(norm);
  };

  pushUnique(preferred);
  pushUnique(process.env.LCEDA_PRO_PATH);
  pushUnique(process.env.EASYEDA_PRO_PATH);
  pushUnique('lceda-pro');
  pushUnique('easyeda-pro');

  if (process.platform === 'win32') {
    const roots = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : null,
      process.env.LOCALAPPDATA ?? null,
      process.env.ProgramFiles ?? null,
      process.env['ProgramFiles(x86)'] ?? null,
    ].filter((r): r is string => Boolean(r));

    for (const root of roots) {
      for (const dirName of ['lceda-pro', 'JLCEDA-Pro', 'easyeda-pro', 'EasyEDA-Pro']) {
        for (const exeName of ['lceda-pro.exe', 'easyeda-pro.exe']) {
          pushUnique(path.join(root, dirName, exeName).replace(/\\/g, '/'));
        }
      }
    }

    const uninstallKeys = [
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    ];
    for (const regKey of uninstallKeys) {
      try {
        const regOut = execFileSync('reg', ['query', regKey, '/s', '/v', 'InstallLocation'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        for (const line of regOut.split(/\r?\n/)) {
          const match = line.match(/InstallLocation\s+REG_SZ\s+(.+)$/i);
          if (!match) continue;
          const loc = match[1].trim();
          if (!/lceda|easyeda/i.test(loc) && !fs.existsSync(path.join(loc, 'lceda-pro.exe')) && !fs.existsSync(path.join(loc, 'easyeda-pro.exe'))) {
            continue;
          }
          pushUnique(path.join(loc, 'lceda-pro.exe').replace(/\\/g, '/'));
          pushUnique(path.join(loc, 'easyeda-pro.exe').replace(/\\/g, '/'));
        }
      } catch {
        // registry key may not exist or reg query unavailable
      }
    }
  } else if (process.platform === 'darwin') {
    pushUnique('/Applications/JLCEDA Pro.app/Contents/MacOS/lceda-pro');
    pushUnique('/Applications/EasyEDA Pro.app/Contents/MacOS/easyeda-pro');
  } else {
    pushUnique('/opt/lceda-pro/lceda-pro');
    pushUnique('/opt/easyeda-pro/easyeda-pro');
    pushUnique('/usr/local/bin/lceda-pro');
    pushUnique('/usr/local/bin/easyeda-pro');
  }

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
    const opened = this.execCli<{ sessionId: string; renderId: number; path: string; headless: boolean }>(args);
    const sid = opened.value?.sessionId;
    if (!opened.ok || !sid || !headless || !projectPath) return opened;

    // The renderer can reload during startup and discard an in-flight mutation.
    // Probe from Node so only read-only calls can race that reload.
    const deadline = Date.now() + 45_000;
    let ready = false;
    try {
      while (Date.now() < deadline) {
        const probe = this.invoke<boolean>(sid, `
          const project = await eda.dmt_Project.getCurrentProjectInfo();
          return Boolean(project?.uuid && await eda.dmt_Project.waitForReady(project.uuid, 3000));
        `, 6000);
        if (probe.ok && probe.value === true) {
          ready = true;
          return opened;
        }
        if (!probe.ok && !/TIMEOUT|NOT_READY/.test(probe.error?.code ?? '')) break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
      }
      return { ok: false, error: { code: 'PROJECT_NOT_READY', message: 'Headless EDA project readiness was not confirmed' } };
    } finally {
      // Cleanup is handled by the caller after a successful handoff.
      if (!ready) this.closeSession(sid, true);
    }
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
