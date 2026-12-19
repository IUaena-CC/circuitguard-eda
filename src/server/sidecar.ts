import { copyProjectToEmptyDir } from '../fixer/working-copy.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  listProviderStatuses,
  loadDotEnv,
  resolveProviderConfig,
  runCircuitGuardAgent,
  type AgentStreamEvent,
} from '../agent/index.ts';
import { auditProject } from '../auditor/auditor.ts';
import { runGerberConsistencyGate } from '../auditor/gerber-gate.ts';
import { LcedaRunner } from '../bridge/lceda-runner.ts';
import { autoFixProject, normalizeFsPath } from '../fixer/auto-fixer.ts';
import type { FixProgressEvent } from '../fixer/types.ts';
import { JlcOpenClient, resolveJlcOpenConfig, runSupplyChainCheck } from '../jlc-open/index.ts';
import { buildHardwareSemanticGraph, resolveEprj3Project } from '../parser/hsg-builder.ts';
import { renderPcbSvg } from '../report/html-report.ts';
import { enrichHsgSpecs } from '../specs/enricher.ts';
import { getToolByName } from '../tools/registry.ts';
import {
  WORKER_CANCELLED_EXIT_CODE,
  WORKER_FRAME_PREFIX,
  type SidecarWorkerTask,
  type WorkerControlMessage,
  type WorkerIpcNotification,
} from './job-worker.ts';
import { attachWebSocketServer, type WebSocketHub } from './ws.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const DEFAULT_SIDE_CAR_PORT = 18432;
const SIDECAR_VERSION = '0.2.5';

export interface SidecarOptions {
  port?: number;
  host?: string;
  token?: string;
  runner?: LcedaRunner;
  quiet?: boolean;
}

export type SidecarJobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface SidecarJob {
  id: string;
  kind: 'agent_chat' | 'auto_fix';
  mode: 'audit' | 'fix';
  cancellable: boolean;
  status: SidecarJobStatus;
  cancelRequested: boolean;
  cancelRequestedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
  projectDir: string;
  events: Array<Record<string, unknown>>;
  result: unknown;
  error: string | null;
}

const CANCEL_WAIT_TIMEOUT_MS = 500;

type WorkerRunOutcome<T> =
  | { outcome: 'completed'; result: T }
  | { outcome: 'cancelled'; reason: string; timestamp: string };

interface JobCancelController {
  requestCancel: () => boolean;
  settled: Promise<void>;
  markSettled: () => void;
  deferred: Promise<void>;
  waitingForEdaCleanup: boolean;
  activeTool: string | null;
  notifyDeferred: (activeTool: string) => void;
}

export interface SidecarHandle {
  host: string;
  port: number;
  url: string;
  wsUrl: string;
  previewUrl: string;
  tokenRequired: boolean;
  wsHub: WebSocketHub;
  close: () => Promise<void>;
}

const TRUSTED_WEB_ORIGINS = new Set([
  'https://pro.lceda.cn',
  'https://pro.easyeda.com',
  'https://lceda.cn',
  'https://easyeda.com',
]);

function isAllowedOrigin(origin: string | undefined): { allowed: boolean; corsOrigin: string } {
  if (!origin) {
    return { allowed: true, corsOrigin: '*' };
  }
  const trimmed = origin.trim();
  if (
    trimmed === 'null' ||
    trimmed.startsWith('file://') ||
    trimmed.startsWith('app://') ||
    trimmed.startsWith('capacitor://') ||
    trimmed.startsWith('chrome-extension://') ||
    trimmed.startsWith('vscode-webview://')
  ) {
    return { allowed: true, corsOrigin: trimmed === 'null' ? '*' : trimmed };
  }
  if (TRUSTED_WEB_ORIGINS.has(trimmed)) {
    return { allowed: true, corsOrigin: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    ) {
      return { allowed: true, corsOrigin: trimmed };
    }
  } catch {
    return { allowed: false, corsOrigin: '' };
  }
  return { allowed: false, corsOrigin: '' };
}

function isOpaqueOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  const t = origin.trim().toLowerCase();
  return (
    t === 'null' ||
    t.startsWith('file:') ||
    t.startsWith('app:') ||
    t.startsWith('capacitor:') ||
    t.startsWith('chrome-extension:') ||
    t.startsWith('vscode-webview:')
  );
}

function isLoopbackHostName(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || h === '127.0.0.1' || /^127(\.\d{1,3}){3}$/.test(h);
}

function isHostHeaderAllowed(hostHeader: string | undefined, boundHost: string, port: number): boolean {
  // Only DNS-rebinding-protect loopback binds; non-loopback binds require a token.
  if (!isLoopbackHostName(boundHost)) return true;
  if (!hostHeader) return false;
  let parsed: URL;
  try {
    parsed = new URL(`http://${hostHeader.trim()}`);
  } catch {
    return false;
  }
  if (parsed.port && Number(parsed.port) !== port) return false;
  if (!parsed.port && port !== 80) return false;
  const name = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return isLoopbackHostName(name) || name === boundHost.toLowerCase().replace(/^\[|\]$/g, '');
}

function setCorsHeaders(res: ServerResponse, corsOrigin: string): void {
  res.setHeader('Access-Control-Allow-Origin', corsOrigin || '*');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CircuitGuard-Token');
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  corsOrigin = '*',
  extraHeaders?: Record<string, string>,
): void {
  setCorsHeaders(res, corsOrigin);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(`${JSON.stringify(payload)}\n`);
}

function extractRequestToken(req: IncomingMessage, reqUrl: URL): string {
  const headerTok = req.headers['x-circuitguard-token'];
  if (typeof headerTok === 'string' && headerTok.trim()) return headerTok.trim();
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const qTok = reqUrl.searchParams.get('token');
  return qTok?.trim() ?? '';
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += b.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error('Request payload exceeds 2MB limit');
    }
    chunks.push(b);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function pickRecommendedProviderId(): string | null {
  const statuses = listProviderStatuses();
  const ready = new Set(
    statuses
      .filter(
        (s) =>
          s.status === 'DIRECT_READY' ||
          s.status === 'GATEWAY_OPENROUTER_READY' ||
          s.status === 'GATEWAY_SILICONFLOW_READY',
      )
      .map((s) => s.id),
  );
  const preferenceOrder = ['zhipu', 'kimi', 'gemini', 'openai', 'anthropic', 'hunyuan', 'stepfun', 'xai', 'minimax', 'qwen', 'deepseek'];
  for (const id of preferenceOrder) {
    if (ready.has(id)) return id;
  }
  return Array.from(ready)[0] ?? null;
}

function listDemoProjects(): Array<{ id: string; name: string; projectDir: string }> {
  const examplesDir = path.join(REPO_ROOT, 'examples');
  if (!fs.existsSync(examplesDir)) return [];
  const entries = fs.readdirSync(examplesDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  return entries
    .map((d) => {
      const dir = path.join(examplesDir, d.name);
      try {
        const m = resolveEprj3Project(dir);
        return {
          id: d.name,
          name: m.projectName || d.name,
          projectDir: m.projectDir,
        };
      } catch {
        return null;
      }
    })
    .filter((x): x is { id: string; name: string; projectDir: string } => Boolean(x));
}

function resolveSessionProjectDir(sessionPath: string | null): string | null {
  if (!sessionPath) return null;
  try {
    const abs = path.resolve(sessionPath);
    if (!fs.existsSync(abs)) return path.dirname(abs);
    const st = fs.statSync(abs);
    if (st.isDirectory()) return abs;
    return path.dirname(abs);
  } catch {
    return null;
  }
}

function optionalNum(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

function runJobInWorker<T>(
  task: SidecarWorkerTask,
  onEvent: (ev: Record<string, unknown>) => void,
  activeWorkers: Set<ChildProcess>,
  options: {
    allowCancel?: boolean;
    onCancelHandle?: (requestCancel: () => boolean) => void;
    onCancelDeferred?: (notice: WorkerIpcNotification) => void;
  } = {},
): Promise<WorkerRunOutcome<T>> {
  const workerPath = path.join(import.meta.dirname, 'job-worker.ts');
  const allowCancel = Boolean(options.allowCancel);
  return new Promise<WorkerRunOutcome<T>>((resolve, reject) => {
    const child = allowCancel
      ? spawn(process.execPath, [workerPath], {
          cwd: REPO_ROOT,
          env: process.env,
          stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
        })
      : spawn(process.execPath, [workerPath], {
          cwd: REPO_ROOT,
          env: process.env,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
    const stdout = child.stdout;
    const stderr = child.stderr;
    const stdin = child.stdin;
    if (!stdout || !stderr || !stdin) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(new Error('Worker stdio pipes unavailable'));
      return;
    }
    activeWorkers.add(child);

    let settled = false;
    let lineBuf = '';
    let stderrText = '';

    const cleanup = () => {
      activeWorkers.delete(child);
    };

    const requestCancel = (): boolean => {
      if (!allowCancel || settled || !child.connected) return false;
      const msg: WorkerControlMessage = { type: 'cancel' };
      try {
        child.send(msg);
        return true;
      } catch {
        // child may have just exited
        return false;
      }
    };
    options.onCancelHandle?.(requestCancel);

    if (allowCancel) {
      child.on('message', (rawMsg: unknown) => {
        if (settled || !rawMsg || typeof rawMsg !== 'object') return;
        const msg = rawMsg as Partial<WorkerIpcNotification>;
        if (msg.type === 'cancel_deferred' && typeof msg.activeTool === 'string') {
          options.onCancelDeferred?.({
            type: 'cancel_deferred',
            activeTool: msg.activeTool,
            waitingForEdaCleanup: true,
            timestamp: typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString(),
          });
        }
      });
    }

    const handleLine = (line: string) => {
      if (!line.startsWith(WORKER_FRAME_PREFIX)) return;
      const jsonPart = line.slice(WORKER_FRAME_PREFIX.length);
      try {
        const frame = JSON.parse(jsonPart) as {
          type?: string;
          event?: Record<string, unknown>;
          result?: T;
          error?: string;
          reason?: string;
          timestamp?: string;
        };
        if (frame.type === 'event' && frame.event) {
          onEvent(frame.event);
        } else if (frame.type === 'result' && !settled) {
          settled = true;
          cleanup();
          resolve({ outcome: 'completed', result: frame.result as T });
        } else if (frame.type === 'cancelled' && !settled) {
          settled = true;
          cleanup();
          resolve({
            outcome: 'cancelled',
            reason: frame.reason || 'Cancelled by client request',
            timestamp: frame.timestamp || new Date().toISOString(),
          });
        } else if (frame.type === 'error' && !settled) {
          settled = true;
          cleanup();
          reject(new Error(frame.error || 'Worker task failed'));
        }
      } catch {
        // ignore malformed line
      }
    };

    stdout.on('data', (chunk: Buffer) => {
      lineBuf += chunk.toString('utf8');
      let nl = lineBuf.indexOf('\n');
      while (nl !== -1) {
        const line = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (line) handleLine(line);
        nl = lineBuf.indexOf('\n');
      }
    });

    stderr.on('data', (chunk: Buffer) => {
      stderrText += chunk.toString('utf8');
      if (stderrText.length > 4000) {
        stderrText = stderrText.slice(-4000);
      }
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });

    // Wait for 'close' (not 'exit') so stdout frames finish draining before settling.
    child.on('close', (code, signal) => {
      if (lineBuf.trim()) handleLine(lineBuf.trim());
      if (!settled) {
        settled = true;
        cleanup();
        if (allowCancel && code === WORKER_CANCELLED_EXIT_CODE) {
          resolve({
            outcome: 'cancelled',
            reason: 'Cancelled by client request',
            timestamp: new Date().toISOString(),
          });
          return;
        }
        reject(
          new Error(
            `Worker exited prematurely (code=${code}, signal=${signal})${stderrText ? `: ${stderrText.trim()}` : ''}`,
          ),
        );
      }
    });

    stdin.end(`${JSON.stringify(task)}\n`);
  });
}

/**
 * Start the CircuitGuard local HTTP + RFC 6455 WebSocket sidecar bound to 127.0.0.1.
 */
export async function startSidecarServer(options: SidecarOptions = {}): Promise<SidecarHandle> {
  loadDotEnv();
  const startedAtMs = Date.now();
  const host = options.host?.trim() || '127.0.0.1';
  const requestedPort =
    options.port ??
    (process.env.CIRCUITGUARD_SIDECAR_PORT ? Number(process.env.CIRCUITGUARD_SIDECAR_PORT) : DEFAULT_SIDE_CAR_PORT);
  const expectedToken = (options.token ?? process.env.CIRCUITGUARD_SIDECAR_TOKEN ?? '').trim();
  if (!isLoopbackHostName(host) && !expectedToken) {
    throw new Error(
      `Refusing to bind CircuitGuard Sidecar to non-loopback host "${host}" without an explicit token (--token / CIRCUITGUARD_SIDECAR_TOKEN).`,
    );
  }
  let boundPort = 0;
  const useWorker = !options.runner;
  const runner = options.runner ?? new LcedaRunner({ timeoutMs: 180_000 });

  const jobs = new Map<string, SidecarJob>();
  const jobControls = new Map<string, JobCancelController>();
  const sseSubscribers = new Map<string, Set<ServerResponse>>();
  const projectLocks = new Map<string, { jobId: string; mode: string; startedAt: string }>();
  const activeWorkers = new Set<ChildProcess>();

  const createCancelController = (): JobCancelController => {
    let resolveSettled: () => void = () => {};
    let resolveDeferred: () => void = () => {};
    const settled = new Promise<void>((r) => {
      resolveSettled = r;
    });
    const deferred = new Promise<void>((r) => {
      resolveDeferred = r;
    });
    const ctrl: JobCancelController = {
      requestCancel: () => false,
      settled,
      markSettled: () => {
        resolveSettled();
        resolveDeferred();
      },
      deferred,
      waitingForEdaCleanup: false,
      activeTool: null,
      notifyDeferred: (activeTool: string) => {
        ctrl.waitingForEdaCleanup = true;
        ctrl.activeTool = activeTool;
        resolveDeferred();
      },
    };
    return ctrl;
  };

  let wsHub: WebSocketHub | null = null;

  const pushJobEvent = (job: SidecarJob, event: Record<string, unknown>): void => {
    job.updatedAt = new Date().toISOString();
    job.events.push(event);
    const subs = sseSubscribers.get(job.id);
    if (subs) {
      const payload = `data: ${JSON.stringify(event)}\n\n`;
      for (const s of subs) {
        try {
          s.write(payload);
        } catch {
          subs.delete(s);
        }
      }
    }
    wsHub?.broadcast({
      type: 'job_event',
      jobId: job.id,
      kind: job.kind,
      status: job.status,
      event,
    });
  };

  const finalizeSseStreams = (jobId: string): void => {
    const subs = sseSubscribers.get(jobId);
    if (!subs) return;
    for (const s of subs) {
      try {
        s.end();
      } catch {
        // ignore
      }
    }
    sseSubscribers.delete(jobId);
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${host}`);
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const originCheck = isAllowedOrigin(originHeader);

    if (!isHostHeaderAllowed(req.headers.host, host, boundPort)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden host for CircuitGuard Sidecar' }, '');
      return;
    }

    if (!originCheck.allowed) {
      sendJson(res, 403, { ok: false, error: 'Forbidden origin for CircuitGuard Sidecar' });
      return;
    }

    if (req.method === 'OPTIONS') {
      setCorsHeaders(res, originCheck.corsOrigin);
      res.writeHead(204);
      res.end();
      return;
    }

    const providedToken = extractRequestToken(req, reqUrl);
    // Opaque origins (null/file/app/...) are never trusted without a configured, matching token.
    const opaqueOrigin = isOpaqueOrigin(originHeader);
    const authenticated = expectedToken ? providedToken === expectedToken : !opaqueOrigin;
    const authRequired = Boolean(expectedToken) || opaqueOrigin;

    if (req.method === 'GET' && reqUrl.pathname === '/api/health') {
      if (!authenticated) {
        sendJson(
          res,
          200,
          {
            ok: true,
            service: 'circuitguard-sidecar',
            version: SIDECAR_VERSION,
            authRequired,
            authenticated: false,
          },
          originCheck.corsOrigin,
        );
        return;
      }

      const doctor = runner.doctor();
      const mode = runner.modeQuery();
      const sessions = runner.sessionList();
      const activeSessions =
        sessions.ok && Array.isArray(sessions.value)
          ? sessions.value.filter((s) => s.status !== 'closed')
          : [];
      const providers = listProviderStatuses();

      sendJson(
        res,
        200,
        {
          ok: true,
          service: 'circuitguard-sidecar',
          version: SIDECAR_VERSION,
          uptimeSec: Math.round((Date.now() - startedAtMs) / 1000),
          authRequired: Boolean(expectedToken),
          authenticated: true,
          lceda: {
            executable: runner.getExecutable(),
            connected: Boolean(doctor.ok && doctor.value?.connected),
            bridgeVersion: doctor.ok ? doctor.value?.bridgeVersion ?? null : null,
            mode: mode.ok ? mode.value?.mode ?? 'UNKNOWN' : 'UNKNOWN',
            activeSessionCount: activeSessions.length,
          },
          jlcOpenConfigured: Boolean(resolveJlcOpenConfig()),
          recommendedProvider: pickRecommendedProviderId(),
          providers: providers.map((p) => ({
            id: p.id,
            vendorName: p.vendorName,
            status: p.status,
            via: p.status === 'GATEWAY_OPENROUTER_READY' ? 'openrouter'
              : p.status === 'GATEWAY_SILICONFLOW_READY' ? 'siliconflow' : 'direct',
            defaultModel: p.defaultModel,
          })),
          activeLocks: Array.from(projectLocks.entries()).map(([dir, lock]) => ({
            projectDir: dir,
            ...lock,
          })),
        },
        originCheck.corsOrigin,
      );
      return;
    }

    if (req.method === 'GET' && (reqUrl.pathname === '/preview' || reqUrl.pathname === '/preview/')) {
      const htmlPath = path.join(REPO_ROOT, 'extensions', 'circuitguard-jlc-ext', 'iframe', 'index.html');
      if (!fs.existsSync(htmlPath)) {
        sendJson(res, 404, { ok: false, error: 'Extension iframe/index.html not found' }, originCheck.corsOrigin);
        return;
      }
      setCorsHeaders(res, originCheck.corsOrigin);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(htmlPath, 'utf8'));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/preview/logo.png') {
      const logoPath = path.join(REPO_ROOT, 'extensions', 'circuitguard-jlc-ext', 'images', 'logo.png');
      if (!fs.existsSync(logoPath)) {
        sendJson(res, 404, { ok: false, error: 'Logo not found' }, originCheck.corsOrigin);
        return;
      }
      setCorsHeaders(res, originCheck.corsOrigin);
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(fs.readFileSync(logoPath));
      return;
    }

    if (!authenticated) {
      sendJson(
        res,
        401,
        { ok: false, error: 'Unauthorized: missing or invalid X-CircuitGuard-Token' },
        originCheck.corsOrigin,
      );
      return;
    }

    try {
      if (req.method === 'GET' && reqUrl.pathname === '/api/sessions') {
        const listRes = runner.sessionList();
        const rawSessions =
          listRes.ok && Array.isArray(listRes.value)
            ? listRes.value.filter((s) => s.status !== 'closed')
            : [];
        const sessions = rawSessions.map((s) => ({
          ...s,
          projectDir: resolveSessionProjectDir(s.path),
        }));
        sendJson(
          res,
          200,
          {
            ok: true,
            sessions,
            demoProjects: listDemoProjects(),
          },
          originCheck.corsOrigin,
        );
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname.startsWith('/api/jobs/')) {
        const rest = reqUrl.pathname.slice('/api/jobs/'.length);
        if (rest.endsWith('/stream')) {
          const jobId = rest.slice(0, -'/stream'.length);
          const job = jobs.get(jobId);
          if (!job) {
            sendJson(res, 404, { ok: false, error: `Job not found: ${jobId}` }, originCheck.corsOrigin);
            return;
          }
          setCorsHeaders(res, originCheck.corsOrigin);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          });
          for (const ev of job.events) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
          }
          if (job.status === 'running') {
            let subs = sseSubscribers.get(jobId);
            if (!subs) {
              subs = new Set();
              sseSubscribers.set(jobId, subs);
            }
            subs.add(res);
            req.on('close', () => {
              subs?.delete(res);
            });
          } else {
            res.end();
          }
          return;
        }

        const job = jobs.get(rest);
        if (!job) {
          sendJson(res, 404, { ok: false, error: `Job not found: ${rest}` }, originCheck.corsOrigin);
          return;
        }
        sendJson(res, 200, { ok: true, job }, originCheck.corsOrigin, {
          'Cache-Control': 'no-store',
        });
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname.startsWith('/api/jobs/')) {
        const rest = reqUrl.pathname.slice('/api/jobs/'.length);
        const cancelMatch = /^([^/]+)\/cancel$/.exec(rest);
        if (cancelMatch) {
          req.resume();
          let jobId: string;
          try {
            jobId = decodeURIComponent(cancelMatch[1]);
          } catch {
            sendJson(res, 400, { ok: false, error: 'Invalid job id' }, originCheck.corsOrigin, {
              'Cache-Control': 'no-store',
            });
            return;
          }
          const job = jobs.get(jobId);
          if (!job) {
            sendJson(
              res,
              404,
              { ok: false, error: `Job not found: ${jobId}` },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }
          if (!job.cancellable) {
            sendJson(
              res,
              409,
              {
                ok: false,
                error: 'Only read-only audit jobs can be cancelled; write jobs cannot be interrupted.',
                jobId: job.id,
                kind: job.kind,
                mode: job.mode,
                cancellable: false,
                cancelled: false,
                status: job.status,
                job,
              },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }
          if (job.status === 'cancelled') {
            sendJson(
              res,
              200,
              {
                ok: true,
                jobId: job.id,
                kind: job.kind,
                mode: job.mode,
                cancellable: true,
                cancelRequested: true,
                cancelled: true,
                alreadyCancelled: true,
                waitingForEdaCleanup: false,
                status: job.status,
                job,
              },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }
          if (job.status !== 'running') {
            sendJson(
              res,
              409,
              {
                ok: false,
                error: `Job already ${job.status}`,
                jobId: job.id,
                kind: job.kind,
                mode: job.mode,
                cancellable: true,
                cancelRequested: job.cancelRequested,
                cancelled: false,
                status: job.status,
                job,
              },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }

          const ctrl = jobControls.get(jobId);
          if (!ctrl) {
            const latestJob = jobs.get(jobId);
            const latestStatus: SidecarJobStatus = latestJob ? latestJob.status : job.status;
            if (latestJob && latestStatus === 'cancelled') {
              sendJson(
                res,
                200,
                {
                  ok: true,
                  jobId: latestJob.id,
                  kind: latestJob.kind,
                  mode: latestJob.mode,
                  cancellable: true,
                  cancelRequested: true,
                  cancelled: true,
                  alreadyCancelled: false,
                  waitingForEdaCleanup: false,
                  status: latestStatus,
                  job: latestJob,
                },
                originCheck.corsOrigin,
                { 'Cache-Control': 'no-store' },
              );
              return;
            }
            sendJson(
              res,
              409,
              {
                ok: false,
                error:
                  latestStatus !== 'running'
                    ? `Job already ${latestStatus}`
                    : 'Job cancel handle unavailable',
                jobId: latestJob ? latestJob.id : job.id,
                kind: latestJob ? latestJob.kind : job.kind,
                mode: latestJob ? latestJob.mode : job.mode,
                cancellable: true,
                cancelRequested: latestJob ? latestJob.cancelRequested : job.cancelRequested,
                cancelled: false,
                status: latestStatus,
                job: latestJob ?? job,
              },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }

          const dispatched = ctrl.requestCancel();
          if (dispatched && !job.cancelRequested) {
            job.cancelRequested = true;
            job.cancelRequestedAt = new Date().toISOString();
            pushJobEvent(job, {
              type: 'cancel_requested',
              timestamp: job.cancelRequestedAt,
            });
          }

          let timer: NodeJS.Timeout | undefined;
          const timeoutPromise = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, CANCEL_WAIT_TIMEOUT_MS);
            timer.unref();
          });
          await Promise.race([ctrl.settled, ctrl.deferred, timeoutPromise]);
          if (timer) clearTimeout(timer);

          const latestJob = jobs.get(jobId);
          if (!latestJob) {
            sendJson(
              res,
              404,
              { ok: false, error: `Job not found: ${jobId}` },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }
          const latestStatus: SidecarJobStatus = latestJob.status;

          if (latestStatus === 'cancelled') {
            sendJson(
              res,
              200,
              {
                ok: true,
                jobId: latestJob.id,
                kind: latestJob.kind,
                mode: latestJob.mode,
                cancellable: true,
                cancelRequested: true,
                cancelled: true,
                alreadyCancelled: false,
                waitingForEdaCleanup: false,
                status: latestStatus,
                job: latestJob,
              },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }
          if (latestStatus !== 'running') {
            sendJson(
              res,
              409,
              {
                ok: false,
                error: `Job already ${latestStatus}`,
                jobId: latestJob.id,
                kind: latestJob.kind,
                mode: latestJob.mode,
                cancellable: true,
                cancelRequested: latestJob.cancelRequested,
                cancelled: false,
                status: latestStatus,
                job: latestJob,
              },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }

          if (!dispatched && !latestJob.cancelRequested && !ctrl.waitingForEdaCleanup) {
            sendJson(
              res,
              409,
              {
                ok: false,
                error: 'Cancel request could not be delivered to worker',
                jobId: latestJob.id,
                kind: latestJob.kind,
                mode: latestJob.mode,
                cancellable: true,
                cancelRequested: false,
                cancelled: false,
                status: latestStatus,
                job: latestJob,
              },
              originCheck.corsOrigin,
              { 'Cache-Control': 'no-store' },
            );
            return;
          }

          sendJson(
            res,
            202,
            {
              ok: true,
              jobId: latestJob.id,
              kind: latestJob.kind,
              mode: latestJob.mode,
              cancellable: true,
              cancelRequested: latestJob.cancelRequested,
              cancelled: false,
              alreadyCancelled: false,
              waitingForEdaCleanup: ctrl.waitingForEdaCleanup,
              activeTool: ctrl.activeTool,
              status: latestStatus,
              job: latestJob,
            },
            originCheck.corsOrigin,
            { 'Cache-Control': 'no-store' },
          );
          return;
        }
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/audit') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        if (!projectPath) {
          sendJson(res, 400, { ok: false, error: 'projectPath is required' }, originCheck.corsOrigin);
          return;
        }
        const audit = auditProject(projectPath, {
          minPowerTrackWidthMil: optionalNum(body.minPowerTrackWidthMil),
          maxDecouplingDistanceMm: optionalNum(body.maxDecouplingDistanceMm),
          includePcbCraftFindings: Boolean(body.includePcbCraftFindings),
        });
        const svg = body.includeSvg ? renderPcbSvg(audit.hsg, audit) : undefined;
        sendJson(
          res,
          200,
          {
            ok: true,
            projectName: audit.projectName,
            projectDir: audit.projectDir,
            auditDurationMs: audit.auditDurationMs,
            counts: audit.counts,
            hsgSummary: audit.hsg.summary,
            discrepancies: audit.hsg.discrepancies,
            rails: audit.rails,
            pcbCraftsmanship: audit.pcbCraftsmanship ?? null,
            findings: audit.findings,
            enrichedComponents: audit.enrichedComponents,
            ...(svg ? { svg } : {}),
          },
          originCheck.corsOrigin,
        );
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/gerber-check') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        const gerberPath = String(body.gerberPath ?? '').trim();
        if (!projectPath || !gerberPath) {
          sendJson(res, 400, { ok: false, error: 'projectPath and gerberPath are required' }, originCheck.corsOrigin);
          return;
        }
        const gerberGate = runGerberConsistencyGate(projectPath, gerberPath);
        sendJson(res, 200, { ok: true, gerberGate }, originCheck.corsOrigin);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/quote') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        if (!projectPath) {
          sendJson(res, 400, { ok: false, error: 'projectPath is required' }, originCheck.corsOrigin);
          return;
        }
        const cfg = resolveJlcOpenConfig();
        if (!cfg) {
          sendJson(
            res,
            200,
            {
              ok: false,
              configured: false,
              hint: '未检测到本地 .env 中的 JLC_OPEN_APP_ID / JLC_OPEN_ACCESS_KEY / JLC_OPEN_SECRET_KEY，请在服务端 .env 配置后重试。',
            },
            originCheck.corsOrigin,
          );
          return;
        }
        const hsg = buildHardwareSemanticGraph(projectPath);
        const client = new JlcOpenClient(cfg);
        const layers = optionalNum(body.layers);
        const color = typeof body.color === 'string' && body.color.trim() ? body.color.trim() : undefined;
        const supplyChain = await runSupplyChainCheck(hsg, {
          client,
          boardQty: optionalNum(body.boardQty) ?? 5,
          pcbOverrides: {
            ...(layers ? { stencilLayer: layers } : {}),
            ...(color ? { adornColor: color } : {}),
          },
        });
        sendJson(
          res,
          200,
          {
            ok: true,
            configured: true,
            projectName: hsg.projectName,
            projectDir: hsg.projectDir,
            supplyChain,
          },
          originCheck.corsOrigin,
        );
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/component-lookup') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        const designator = String(body.designator ?? '').trim();
        if (!projectPath || !designator) {
          sendJson(res, 400, { ok: false, error: 'projectPath and designator are required' }, originCheck.corsOrigin);
          return;
        }
        const audit = auditProject(projectPath);
        const normTarget = designator.toUpperCase();
        const comp = audit.hsg.components.find((c) => c.designator.toUpperCase() === normTarget) ?? null;
        if (!comp) {
          sendJson(res, 404, { ok: false, error: `Component not found: ${designator}` }, originCheck.corsOrigin);
          return;
        }
        const enriched = enrichHsgSpecs(audit.hsg).find((c) => c.designator === comp.designator) ?? null;
        const relatedFindings = audit.findings.filter((f) => f.components.includes(comp.designator));
        const connectedNets = Array.from(
          new Set((comp.schematic?.pins ?? []).map((p) => p.net).filter((n): n is string => Boolean(n))),
        );
        const connectedRails = connectedNets
          .map((net) => audit.rails[net])
          .filter((r) => Boolean(r && r.isSupplyRail));

        let liveSmt: unknown = null;
        if (body.includeLiveSmt && comp.lcscPart && /^C\d+$/i.test(comp.lcscPart)) {
          const cfg = resolveJlcOpenConfig();
          if (cfg) {
            try {
              const client = new JlcOpenClient(cfg);
              const items = await client.selectComponentsByCodes([comp.lcscPart.toUpperCase()]);
              liveSmt = items[0] ?? null;
            } catch {
              liveSmt = null;
            }
          }
        }

        sendJson(
          res,
          200,
          {
            ok: true,
            component: {
              designator: comp.designator,
              mpn: comp.mpn,
              value: comp.value,
              lcscPart: comp.lcscPart,
              packageName: comp.packageName,
              schematic: comp.schematic,
              pcb: comp.pcb,
            },
            spec: enriched,
            connectedNets,
            connectedRails,
            relatedFindings,
            liveSmt,
          },
          originCheck.corsOrigin,
        );
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/plan-fix') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        if (!projectPath) {
          sendJson(res, 400, { ok: false, error: 'projectPath is required' }, originCheck.corsOrigin);
          return;
        }
        const planTool = getToolByName('plan_auto_fixes')!;
        const plan = await planTool.execute({
          projectPath,
          minPowerTrackWidthMil: optionalNum(body.minPowerTrackWidthMil),
          maxDecouplingDistanceMm: optionalNum(body.maxDecouplingDistanceMm),
        });
        sendJson(res, 200, { ok: true, plan }, originCheck.corsOrigin);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/fix') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        if (!projectPath) {
          sendJson(res, 400, { ok: false, error: 'projectPath is required' }, originCheck.corsOrigin);
          return;
        }
        if (body.workingCopyDir !== undefined &&
            (typeof body.workingCopyDir !== 'string' || !body.workingCopyDir.trim())) {
          sendJson(res, 400, { ok: false, error: 'Invalid workingCopyDir' }, originCheck.corsOrigin);
          return;
        }
        const sourceDir = resolveEprj3Project(projectPath).projectDir;
        let targetDir = sourceDir;
        if (typeof body.workingCopyDir === 'string' && body.workingCopyDir.trim()) {
          targetDir = path.resolve(body.workingCopyDir.trim());
        } else if (body.safeCopyMode === true) {
          targetDir = path.join(
            os.tmpdir(),
            'circuitguard-sidecar-copies',
            `${path.basename(sourceDir)}-${Date.now()}`,
          );
        }

        const lockKey = normalizeFsPath(targetDir);
        const existingLock = projectLocks.get(lockKey);
        if (existingLock) {
          sendJson(
            res,
            409,
            {
              ok: false,
              error: `Another write operation (${existingLock.mode}, job=${existingLock.jobId}) is currently active on ${targetDir}`,
            },
            originCheck.corsOrigin,
          );
          return;
        }

        // A conflicting request must return 409 before it can touch the destination.
        if (body.workingCopyDir !== undefined || body.safeCopyMode === true) {
          copyProjectToEmptyDir(sourceDir, targetDir);
        }

        const jobId = crypto.randomUUID();
        const now = new Date().toISOString();
        const job: SidecarJob = {
          id: jobId,
          kind: 'auto_fix',
          mode: 'fix',
          cancellable: false,
          status: 'running',
          cancelRequested: false,
          cancelRequestedAt: null,
          cancelledAt: null,
          createdAt: now,
          updatedAt: now,
          projectDir: targetDir,
          events: [],
          result: null,
          error: null,
        };
        jobs.set(jobId, job);
        projectLocks.set(lockKey, { jobId, mode: 'auto_fix', startedAt: now });

        const reuseSessionId =
          typeof body.reuseSessionId === 'string' && body.reuseSessionId.trim()
            ? body.reuseSessionId.trim()
            : undefined;
        const autoReuseGuiSession =
          targetDir === sourceDir ? body.autoReuseGuiSession !== false : false;
        const minPowerTrackWidthMil = optionalNum(body.minPowerTrackWidthMil);
        const maxDecouplingDistanceMm = optionalNum(body.maxDecouplingDistanceMm);

        void (async () => {
          try {
            const resFix = useWorker
              ? await runJobInWorker(
                  {
                    kind: 'auto_fix',
                    targetDir,
                    reuseSessionId: targetDir === sourceDir ? reuseSessionId : undefined,
                    autoReuseGuiSession,
                    minPowerTrackWidthMil,
                    maxDecouplingDistanceMm,
                  },
                  (ev) => {
                    if (job.status !== 'running') return;
                    pushJobEvent(job, ev);
                  },
                  activeWorkers,
                ).then((resOutcome) => {
                  if (resOutcome.outcome !== 'completed') {
                    throw new Error('Write job cannot be cancelled');
                  }
                  return resOutcome.result;
                })
              : await autoFixProject(targetDir, {
                  runner,
                  reuseSessionId: targetDir === sourceDir ? reuseSessionId : undefined,
                  autoReuseGuiSession,
                  auditOptions: { minPowerTrackWidthMil, maxDecouplingDistanceMm },
                  onProgress: (ev: FixProgressEvent) => {
                    if (job.status !== 'running') return;
                    pushJobEvent(job, { type: 'fix_progress', ...ev });
                  },
                });
            if (job.status !== 'running') return;
            job.status = 'completed';
            job.result = resFix;
            pushJobEvent(job, {
              type: 'done',
              result: resFix,
              timestamp: new Date().toISOString(),
            });
          } catch (err: unknown) {
            if (job.status !== 'running') return;
            const msg = err instanceof Error ? err.message : String(err);
            job.status = 'failed';
            job.error = msg;
            pushJobEvent(job, {
              type: 'error',
              error: msg,
              timestamp: new Date().toISOString(),
            });
          } finally {
            projectLocks.delete(lockKey);
            finalizeSseStreams(jobId);
          }
        })();

        sendJson(
          res,
          202,
          { ok: true, jobId, status: 'running', cancellable: false, projectDir: targetDir },
          originCheck.corsOrigin,
        );
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/api/agent/chat') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        const prompt = String(body.prompt ?? '').trim();
        if (!projectPath || !prompt) {
          sendJson(
            res,
            400,
            { ok: false, error: 'projectPath and prompt are required' },
            originCheck.corsOrigin,
          );
          return;
        }
        const mode: 'audit' | 'fix' = body.mode === 'fix' ? 'fix' : 'audit';
        const requestedProvider =
          typeof body.provider === 'string' && body.provider.trim()
            ? body.provider.trim()
            : pickRecommendedProviderId() ?? 'openai';
        const via = body.via;
        if (via !== undefined && via !== 'direct' && via !== 'openrouter' && via !== 'siliconflow') {
          sendJson(res, 400, { ok: false, error: 'Invalid provider route' }, originCheck.corsOrigin);
          return;
        }
        const providerCfg = resolveProviderConfig({
          via: via === 'direct' ? undefined : via,
          provider: requestedProvider,
          model: typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined,
        });

        if (body.workingCopyDir !== undefined &&
            (typeof body.workingCopyDir !== 'string' || !body.workingCopyDir.trim())) {
          sendJson(res, 400, { ok: false, error: 'Invalid workingCopyDir' }, originCheck.corsOrigin);
          return;
        }
        const sourceDir = resolveEprj3Project(projectPath).projectDir;
        let workingCopyDir: string | undefined;
        if (typeof body.workingCopyDir === 'string' && body.workingCopyDir.trim()) {
          workingCopyDir = path.resolve(body.workingCopyDir.trim());
        } else if (mode === 'fix' && body.safeCopyMode === true) {
          workingCopyDir = path.join(
            os.tmpdir(),
            'circuitguard-sidecar-copies',
            `${path.basename(sourceDir)}-${Date.now()}`,
          );
        }

        const effectiveTargetDir = workingCopyDir ?? sourceDir;
        const lockKey = normalizeFsPath(effectiveTargetDir);
        if (mode === 'fix') {
          const existingLock = projectLocks.get(lockKey);
          if (existingLock) {
            sendJson(
              res,
              409,
              {
                ok: false,
                error: `Another write operation (${existingLock.mode}, job=${existingLock.jobId}) is currently active on ${effectiveTargetDir}`,
              },
              originCheck.corsOrigin,
            );
            return;
          }
        }

        const jobId = crypto.randomUUID();
        const now = new Date().toISOString();
        const isAuditJob = mode === 'audit';
        const job: SidecarJob = {
          id: jobId,
          kind: 'agent_chat',
          mode,
          cancellable: isAuditJob,
          status: 'running',
          cancelRequested: false,
          cancelRequestedAt: null,
          cancelledAt: null,
          createdAt: now,
          updatedAt: now,
          projectDir: effectiveTargetDir,
          events: [],
          result: null,
          error: null,
        };
        jobs.set(jobId, job);
        if (mode === 'fix') {
          projectLocks.set(lockKey, { jobId, mode: 'agent_fix', startedAt: now });
        }
        const cancelCtrl = isAuditJob ? createCancelController() : null;
        if (cancelCtrl) {
          jobControls.set(jobId, cancelCtrl);
        }
        pushJobEvent(job, {
          type: 'job_started',
          kind: job.kind,
          mode,
          provider: providerCfg.providerId,
          via: providerCfg.via,
          model: providerCfg.model,
          timestamp: now,
        });

        const reuseSessionId =
          !workingCopyDir && typeof body.reuseSessionId === 'string' && body.reuseSessionId.trim()
            ? body.reuseSessionId.trim()
            : undefined;
        const autoReuseGuiSession =
          mode === 'fix' && !workingCopyDir ? body.autoReuseGuiSession !== false : false;
        // Read-only audit jobs always execute in an isolated worker so cooperative cancel works even when a mock runner is supplied.
        const useWorkerForJob = isAuditJob ? true : useWorker;

        void (async () => {
          let pendingTerminalEvent: Record<string, unknown> | null = null;
          const handleAgentEvent = (ev: Record<string, unknown>) => {
            if (job.status !== 'running') return;
            if (ev.type === 'done' || ev.type === 'error') {
              pendingTerminalEvent = ev;
              return;
            }
            pushJobEvent(job, ev);
          };

          try {
            const outcome: WorkerRunOutcome<{ ok: boolean; error?: string }> = useWorkerForJob
              ? await runJobInWorker<{ ok: boolean; error?: string }>(
                  {
                    kind: 'agent_chat',
                    sourceDir,
                    mode,
                    prompt,
                    providerId: providerCfg.providerId,
                    via: providerCfg.via === 'direct' ? undefined : providerCfg.via,
                    model: providerCfg.model,
                    workingCopyDir,
                    reuseSessionId,
                    autoReuseGuiSession,
                    minPowerTrackWidthMil: optionalNum(body.minPowerTrackWidthMil),
                    maxDecouplingDistanceMm: optionalNum(body.maxDecouplingDistanceMm),
                    maxTurns: optionalNum(body.maxTurns),
                  },
                  handleAgentEvent,
                  activeWorkers,
                  isAuditJob && cancelCtrl
                    ? {
                        allowCancel: true,
                        onCancelHandle: (reqCancel) => {
                          cancelCtrl.requestCancel = reqCancel;
                        },
                        onCancelDeferred: (notice) => {
                          cancelCtrl.notifyDeferred(notice.activeTool);
                        },
                      }
                    : {},
                )
              : {
                  outcome: 'completed',
                  result: await runCircuitGuardAgent({
                    projectPath: sourceDir,
                    provider: providerCfg,
                    mode,
                    prompt,
                    workingCopyDir,
                    reuseSessionId,
                    autoReuseGuiSession,
                    minPowerTrackWidthMil: optionalNum(body.minPowerTrackWidthMil),
                    maxDecouplingDistanceMm: optionalNum(body.maxDecouplingDistanceMm),
                    maxTurns: optionalNum(body.maxTurns),
                    onEvent: (ev: AgentStreamEvent) => {
                      handleAgentEvent(ev as unknown as Record<string, unknown>);
                    },
                  }),
                };

            if (job.status !== 'running') return;
            if (outcome.outcome === 'cancelled') {
              if (!isAuditJob) {
                throw new Error('Write job cannot be cancelled');
              }
              job.status = 'cancelled';
              job.cancelledAt = outcome.timestamp;
              job.result = null;
              job.error = null;
              pushJobEvent(job, {
                type: 'cancelled',
                reason: outcome.reason,
                timestamp: outcome.timestamp,
              });
              return;
            }

            const agentRes = outcome.result;
            job.status = agentRes.ok ? 'completed' : 'failed';
            job.result = agentRes;
            job.error = agentRes.ok ? null : agentRes.error ?? 'Agent failed';
            pushJobEvent(
              job,
              pendingTerminalEvent ??
                (agentRes.ok
                  ? { type: 'done', result: agentRes, timestamp: new Date().toISOString() }
                  : { type: 'error', error: job.error, timestamp: new Date().toISOString() }),
            );
          } catch (err: unknown) {
            if (job.status !== 'running') return;
            const msg = err instanceof Error ? err.message : String(err);
            job.status = 'failed';
            job.error = msg;
            pushJobEvent(job, {
              type: 'error',
              error: msg,
              timestamp: new Date().toISOString(),
            });
          } finally {
            if (mode === 'fix') {
              projectLocks.delete(lockKey);
            }
            if (cancelCtrl) {
              cancelCtrl.markSettled();
              jobControls.delete(jobId);
            }
            finalizeSseStreams(jobId);
          }
        })();

        sendJson(
          res,
          202,
          {
            ok: true,
            jobId,
            status: 'running',
            cancellable: isAuditJob,
            mode,
            provider: providerCfg.providerId,
            via: providerCfg.via,
            model: providerCfg.model,
            projectDir: effectiveTargetDir,
          },
          originCheck.corsOrigin,
        );
        return;
      }

      sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${req.method} ${reqUrl.pathname}` }, originCheck.corsOrigin);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { ok: false, error: msg }, originCheck.corsOrigin);
    }
  });

  wsHub = attachWebSocketServer(server, '/ws', (req) => {
    const reqUrl = new URL(req.url ?? '/', `http://${host}`);
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!isHostHeaderAllowed(req.headers.host, host, boundPort)) {
      return { ok: false, status: 403, reason: 'Forbidden Host' };
    }
    if (!isAllowedOrigin(originHeader).allowed) {
      return { ok: false, status: 403, reason: 'Forbidden Origin' };
    }
    if (!expectedToken && isOpaqueOrigin(originHeader)) {
      return { ok: false, status: 401, reason: 'Unauthorized' };
    }
    if (expectedToken && extractRequestToken(req, reqUrl) !== expectedToken) {
      return { ok: false, status: 401, reason: 'Unauthorized' };
    }
    return { ok: true, status: 200 };
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  boundPort = actualPort;
  const baseUrl = `http://${host}:${actualPort}`;
  const wsUrl = `ws://${host}:${actualPort}/ws`;
  const previewUrl = `${baseUrl}/preview`;

  return {
    host,
    port: actualPort,
    url: baseUrl,
    wsUrl,
    previewUrl,
    tokenRequired: Boolean(expectedToken),
    wsHub,
    close: async () => {
      for (const worker of Array.from(activeWorkers)) {
        try {
          worker.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      activeWorkers.clear();
      for (const id of sseSubscribers.keys()) {
        finalizeSseStreams(id);
      }
      wsHub?.closeAll();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
