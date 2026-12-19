import fs from 'node:fs';
import path from 'node:path';
import {
  loadDotEnv,
  resolveProviderConfig,
  runCircuitGuardAgent,
  type AgentStreamEvent,
} from '../agent/index.ts';
import { autoFixProject } from '../fixer/auto-fixer.ts';
import type { FixProgressEvent } from '../fixer/types.ts';

export const WORKER_FRAME_PREFIX = '__CG_WORKER__:';
export const WORKER_CANCELLED_EXIT_CODE = 130;

export type WorkerControlMessage = {
  type: 'cancel';
};

export type WorkerIpcNotification = {
  type: 'cancel_deferred';
  activeTool: string;
  waitingForEdaCleanup: true;
  timestamp: string;
};

export type SidecarWorkerTask =
  | {
      kind: 'auto_fix';
      targetDir: string;
      reuseSessionId?: string;
      autoReuseGuiSession?: boolean;
      minPowerTrackWidthMil?: number;
      maxDecouplingDistanceMm?: number;
    }
  | {
      kind: 'agent_chat';
      sourceDir: string;
      mode: 'audit' | 'fix';
      prompt: string;
      providerId: string;
      via?: 'openrouter' | 'siliconflow';
      model?: string;
      workingCopyDir?: string;
      reuseSessionId?: string;
      autoReuseGuiSession?: boolean;
      minPowerTrackWidthMil?: number;
      maxDecouplingDistanceMm?: number;
      maxTurns?: number;
    };

function isTruthyFlag(value: unknown): boolean {
  return value === true || value === 'true';
}

function isEdaSessionTool(toolName: string, args?: Record<string, unknown>): boolean {
  if (
    toolName === 'highlight_eda_markers' ||
    toolName === 'clear_eda_markers' ||
    toolName === 'export_visual_audit_report'
  ) {
    return true;
  }
  if (toolName === 'query_lcsc_specs') {
    return isTruthyFlag(args?.online);
  }
  if (toolName === 'verify_five_gates') {
    return !isTruthyFlag(args?.gerberOnly);
  }
  return false;
}

function writeFrame(frame: Record<string, unknown>): void {
  process.stdout.write(`${WORKER_FRAME_PREFIX}${JSON.stringify(frame)}\n`);
}

function writeFrameSyncIfIdle(frame: Record<string, unknown>): boolean {
  if (process.stdout.writableLength > 0) return false;
  try {
    fs.writeSync(1, `${WORKER_FRAME_PREFIX}${JSON.stringify(frame)}\n`);
    return true;
  } catch {
    return false;
  }
}

function sendIpc(msg: WorkerIpcNotification): void {
  if (process.connected && typeof process.send === 'function') {
    try {
      process.send(msg);
    } catch {
      // parent channel may already be closing
    }
  }
}

function exitCancelled(reason: string): never {
  writeFrameSyncIfIdle({
    type: 'cancelled',
    reason,
    timestamp: new Date().toISOString(),
  });
  process.exit(WORKER_CANCELLED_EXIT_CODE);
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

export async function runWorkerMain(): Promise<void> {
  let cancelRequested = false;
  let cancelAllowed = false;
  let finished = false;
  let cancelled = false;
  let activeEdaTool: string | null = null;
  let deferNotified = false;
  const cancelReason = 'Cancelled by client request';

  const notifyDeferred = (): void => {
    if (!activeEdaTool || deferNotified) return;
    deferNotified = true;
    const notice: WorkerIpcNotification = {
      type: 'cancel_deferred',
      activeTool: activeEdaTool,
      waitingForEdaCleanup: true,
      timestamp: new Date().toISOString(),
    };
    writeFrame({ type: 'event', event: notice });
    sendIpc(notice);
  };

  const onControlMessage = (msg: unknown): void => {
    if (!msg || typeof msg !== 'object') return;
    if ((msg as { type?: unknown }).type !== 'cancel') return;
    if (finished || !cancelAllowed) return;
    cancelRequested = true;
    if (activeEdaTool) {
      notifyDeferred();
      return;
    }
    cancelled = true;
    finished = true;
    exitCancelled(cancelReason);
  };

  if (typeof process.send === 'function') {
    process.on('message', onControlMessage);
  }

  try {
    loadDotEnv();
    const raw = await readStdinText();
    if (!raw) {
      throw new Error('Empty worker task payload on stdin');
    }
    const task = JSON.parse(raw) as SidecarWorkerTask;

    if (task.kind === 'auto_fix') {
      const result = await autoFixProject(task.targetDir, {
        reuseSessionId: task.reuseSessionId,
        autoReuseGuiSession: task.autoReuseGuiSession,
        auditOptions: {
          minPowerTrackWidthMil: task.minPowerTrackWidthMil,
          maxDecouplingDistanceMm: task.maxDecouplingDistanceMm,
        },
        onProgress: (ev: FixProgressEvent) => {
          writeFrame({ type: 'event', event: { type: 'fix_progress', ...ev } });
        },
      });
      finished = true;
      writeFrame({ type: 'result', result });
      return;
    }

    if (task.kind === 'agent_chat') {
      // Defense in depth: never interrupt write-mode agent tasks.
      cancelAllowed = task.mode === 'audit';
      if (cancelAllowed && cancelRequested) {
        finished = true;
        exitCancelled(cancelReason);
      }

      const provider = resolveProviderConfig({
        provider: task.providerId,
        via: task.via,
        model: task.model,
      });
      const result = await runCircuitGuardAgent({
        projectPath: task.sourceDir,
        provider,
        mode: task.mode,
        prompt: task.prompt,
        workingCopyDir: task.workingCopyDir,
        reuseSessionId: task.reuseSessionId,
        autoReuseGuiSession: task.autoReuseGuiSession,
        minPowerTrackWidthMil: task.minPowerTrackWidthMil,
        maxDecouplingDistanceMm: task.maxDecouplingDistanceMm,
        maxTurns: task.maxTurns,
        onEvent: (ev: AgentStreamEvent) => {
          if (finished) return;
          if (ev.type === 'tool_start' && isEdaSessionTool(ev.toolName, ev.args)) {
            activeEdaTool = ev.toolName;
            deferNotified = false;
            writeFrame({ type: 'event', event: ev });
            if (cancelAllowed && cancelRequested) {
              notifyDeferred();
            }
            return;
          }
          if (ev.type === 'tool_end') {
            if (activeEdaTool === ev.toolName) {
              activeEdaTool = null;
              deferNotified = false;
            }
            if (cancelAllowed && cancelRequested && !activeEdaTool) {
              cancelled = true;
              finished = true;
              writeFrameSyncIfIdle({ type: 'event', event: ev });
              exitCancelled(cancelReason);
            }
            writeFrame({ type: 'event', event: ev });
            return;
          }
          if (ev.type === 'done' || ev.type === 'error') {
            finished = true;
            writeFrame({ type: 'event', event: ev });
            return;
          }
          writeFrame({ type: 'event', event: ev });
        },
      });
      if (cancelled) return;
      finished = true;
      writeFrame({ type: 'result', result });
      return;
    }

    throw new Error(`Unsupported worker task kind: ${(task as { kind?: unknown }).kind}`);
  } finally {
    finished = true;
    process.off('message', onControlMessage);
    if (process.connected && typeof process.disconnect === 'function') {
      process.disconnect();
    }
  }
}

const isEntrypoint =
  import.meta.main ||
  (Boolean(process.argv[1]) &&
    path.resolve(process.argv[1]) === path.resolve(import.meta.filename));

if (isEntrypoint) {
  runWorkerMain().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    writeFrame({ type: 'error', error: message });
    process.exitCode = 1;
  });
}
