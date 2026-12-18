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

function writeFrame(frame: Record<string, unknown>): void {
  process.stdout.write(`${WORKER_FRAME_PREFIX}${JSON.stringify(frame)}\n`);
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

export async function runWorkerMain(): Promise<void> {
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
    writeFrame({ type: 'result', result });
    return;
  }

  if (task.kind === 'agent_chat') {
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
        writeFrame({ type: 'event', event: ev });
      },
    });
    writeFrame({ type: 'result', result });
    return;
  }

  throw new Error(`Unsupported worker task kind: ${(task as { kind?: unknown }).kind}`);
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
