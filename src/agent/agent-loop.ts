import crypto from 'node:crypto';
import { copyProjectToEmptyDir } from '../fixer/working-copy.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeProjectDigest } from '../fixer/snapshot.ts';
import { computeHsgPinNetDiff } from '../fixer/verifier.ts';
import { buildHardwareSemanticGraph, resolveEprj3Project } from '../parser/hsg-builder.ts';
import { CIRCUITGUARD_TOOLS, type ToolDefinition } from '../tools/registry.ts';
import { invokeLlmTurn, type LlmTokenUsage, type NormalizedTurnMessage } from './llm-client.ts';
import type { ResolvedProviderConfig } from './providers.ts';

export type AgentStreamEvent =
  | { type: 'turn_start'; turn: number; maxTurns: number; timestamp: string }
  | { type: 'assistant_message'; turn: number; text: string; toolCallCount: number; timestamp: string }
  | { type: 'tool_start'; turn: number; toolName: string; args: Record<string, unknown>; timestamp: string }
  | { type: 'tool_end'; turn: number; toolName: string; durationMs: number; isError: boolean; output: unknown; timestamp: string }
  | { type: 'done'; result: AgentRunResult; timestamp: string }
  | { type: 'error'; error: string; timestamp: string };

export interface RunAgentOptions {
  projectPath: string;
  provider: ResolvedProviderConfig;
  mode?: 'audit' | 'fix';
  prompt?: string;
  workingCopyDir?: string;
  reuseSessionId?: string;
  autoReuseGuiSession?: boolean;
  minPowerTrackWidthMil?: number;
  maxDecouplingDistanceMm?: number;
  maxTurns?: number;
  timeoutMs?: number;
  benchmark?: boolean;
  onEvent?: (event: AgentStreamEvent) => void;
}

export interface AgentToolCallTrace {
  turn: number;
  toolName: string;
  args: Record<string, unknown>;
  durationMs: number;
  isError: boolean;
  output: unknown;
}

export interface AgentRunResult {
  ok: boolean;
  mode: 'audit' | 'fix';
  providerId: string;
  vendorName: string;
  protocol: string;
  via: string;
  configuredModel: string;
  reportedModelVersion: string;
  projectDir: string;
  durationMs: number;
  turnsUsed: number;
  digestBefore: string;
  digestAfter: string;
  byteIdenticalToInitial: boolean;
  pinNetDiffFromInitialCount: number;
  toolCalls: AgentToolCallTrace[];
  finalResponse: string;
  parsedVerdict: {
    finalStatus: string | null;
    detectedCodes: string[];
    byteIdentical: boolean | null;
  };
  tokenUsage: LlmTokenUsage;
  error?: string;
}

function sanitizeToolArgs(
  toolName: string,
  rawArgs: Record<string, unknown>,
  targetDir: string,
  options: RunAgentOptions,
  reportId: string,
): Record<string, unknown> {
  const args = { ...rawArgs };
  const resolveInsideTarget = (candidate: unknown): string => {
    if (typeof candidate !== 'string' || !candidate.trim()) return targetDir;
    const trimmed = candidate.trim();
    const resolved = path.resolve(trimmed);
    if (resolved === targetDir || resolved.startsWith(targetDir + path.sep)) {
      return resolved;
    }
    const baseJoined = path.join(targetDir, path.basename(trimmed));
    if (fs.existsSync(baseJoined)) return baseJoined;
    // Pin relative or hallucinated paths to targetDir so benchmarks stay sandboxed
    return targetDir;
  };

  if (
    toolName === 'inspect_project_hsg' ||
    toolName === 'query_lcsc_specs' ||
    toolName === 'run_electrical_audit' ||
    toolName === 'plan_auto_fixes' ||
    toolName === 'apply_atomic_autofix' ||
    toolName === 'verify_five_gates' ||
    toolName === 'highlight_eda_markers' ||
    toolName === 'export_visual_audit_report'
  ) {
    args.projectPath = resolveInsideTarget(args.projectPath);
    if (toolName === 'apply_atomic_autofix') {
      // Do not let a model select a nested project (or bypass board checks).
      args.projectPath = targetDir;
      // Only the caller may choose the working copy and live session.
      delete args.workingCopyDir;
      delete args.reuseSessionId;
      delete args.autoReuseGuiSession;
      if (!options.workingCopyDir) {
        if (options.reuseSessionId) {
          args.reuseSessionId = options.reuseSessionId;
        }
        if (options.autoReuseGuiSession !== undefined) {
          args.autoReuseGuiSession = options.autoReuseGuiSession;
        }
      }
    }
  }
  if (toolName === 'export_visual_audit_report') {
    args.outDir = path.join(os.tmpdir(), 'circuitguard-agent-reports', reportId);
  }
  if (toolName === 'inspect_project_hsg') delete args.outPath;
  if (toolName === 'query_lcsc_specs' && (options.mode ?? 'audit') === 'audit') {
    args.saveCache = false;
  }
  if (toolName === 'extract_datasheet_constraints' && args.projectPath !== undefined) {
    if ((options.mode ?? 'audit') === 'audit') delete args.projectPath;
    else args.projectPath = targetDir;
  }
  if (toolName === 'diff_project_netlists') {
    args.projectPathA = resolveInsideTarget(args.projectPathA);
    if (args.projectPathB !== undefined) {
      args.projectPathB = resolveInsideTarget(args.projectPathB);
    }
  }

  if (
    toolName === 'run_electrical_audit' ||
    toolName === 'plan_auto_fixes' ||
    toolName === 'apply_atomic_autofix' ||
    toolName === 'verify_five_gates' ||
    toolName === 'export_visual_audit_report'
  ) {
    if (options.minPowerTrackWidthMil !== undefined) {
      args.minPowerTrackWidthMil = options.minPowerTrackWidthMil;
    } else {
      delete args.minPowerTrackWidthMil;
    }
  }

  if (
    toolName === 'run_electrical_audit' ||
    toolName === 'plan_auto_fixes' ||
    toolName === 'apply_atomic_autofix'
  ) {
    if (options.maxDecouplingDistanceMm !== undefined) {
      args.maxDecouplingDistanceMm = options.maxDecouplingDistanceMm;
    } else {
      delete args.maxDecouplingDistanceMm;
    }
  }

  return args;
}

function serializeToolOutputForLlm(toolName: string, output: unknown): string {
  // Strip noisy rail details if huge while keeping exact findings, counts, status, and gates
  let payload = output;
  if (toolName === 'run_electrical_audit' && output && typeof output === 'object') {
    const a = output as {
      projectName?: string;
      counts?: unknown;
      findings?: Array<{
        id: string;
        code: string;
        severity: string;
        title: string;
        message: string;
        mathEvidence?: string;
        components: string[];
        nets: string[];
        autoFixable: boolean;
        remediation: { summary: string };
      }>;
    };
    payload = {
      projectName: a.projectName,
      counts: a.counts,
      findings: (a.findings ?? []).map((f) => ({
        id: f.id,
        code: f.code,
        severity: f.severity,
        title: f.title,
        message: f.message,
        mathEvidence: f.mathEvidence,
        components: f.components,
        nets: f.nets,
        autoFixable: f.autoFixable,
        remediationSummary: f.remediation?.summary,
      })),
    };
  }
  const str = JSON.stringify(payload, null, 2);
  if (str.length <= 14_000) return str;
  return `${str.slice(0, 13_800)}\n... [truncated]`;
}

function extractParsedVerdict(
  assistantText: string,
  traces: AgentToolCallTrace[],
  byteIdentical: boolean,
): AgentRunResult['parsedVerdict'] {
  const detectedSet = new Set<string>();
  let inferredStatus: string | null = null;

  for (const t of traces) {
    if (!t.output || typeof t.output !== 'object') continue;
    const obj = t.output as Record<string, unknown>;
    if (Array.isArray(obj.findings)) {
      for (const f of obj.findings) {
        if (f && typeof f === 'object' && typeof (f as { code?: unknown }).code === 'string') {
          detectedSet.add((f as { code: string }).code);
        }
      }
    }
    if (t.toolName === 'apply_atomic_autofix') {
      inferredStatus = !t.isError && typeof obj.status === 'string' ? obj.status : 'EXECUTION_ERROR';
    } else if (!inferredStatus && obj.statusPreview === 'MANUAL_REVIEW_REQUIRED') {
      inferredStatus = 'MANUAL_REVIEW_REQUIRED';
    }
  }

  let parsedFromJson: {
    finalStatus?: unknown;
    detectedCodes?: unknown;
    byteIdentical?: unknown;
  } | null = null;
  const match = assistantText.match(/```json\s*([\s\S]*?)\s*```/i);
  if (match) {
    try {
      parsedFromJson = JSON.parse(match[1].trim());
    } catch {
      parsedFromJson = null;
    }
  }

  if (parsedFromJson && Array.isArray(parsedFromJson.detectedCodes)) {
    for (const c of parsedFromJson.detectedCodes) {
      if (typeof c === 'string' && c.trim()) detectedSet.add(c.trim());
    }
  }

  return {
    // Tool outcomes and measured digests take precedence over model claims.
    finalStatus: inferredStatus ?? (parsedFromJson?.finalStatus === 'AUDIT_COMPLETE' ? 'AUDIT_COMPLETE' : null),
    detectedCodes: Array.from(detectedSet),
    byteIdentical,
  };
}

/**
 * Execute an autonomous multi-turn LLM tool-calling session backed by CircuitGuard's
 * 12 deterministic hardware audit and transactional auto-fix tools.
 */
export async function runCircuitGuardAgent(options: RunAgentOptions): Promise<AgentRunResult> {
  const startedAt = performance.now();
  const mode = options.mode ?? 'audit';
  const reportId = crypto.randomUUID();
  const maxTurns = options.maxTurns ?? 8;

  const sourceManifest = resolveEprj3Project(options.projectPath);
  let targetDir = sourceManifest.projectDir;
  if (options.workingCopyDir !== undefined) {
    if (!options.workingCopyDir.trim()) throw new Error('Invalid workingCopyDir');
    const absCopy = path.resolve(options.workingCopyDir);
    copyProjectToEmptyDir(sourceManifest.projectDir, absCopy);
    targetDir = absCopy;
  }

  if (options.benchmark && !options.workingCopyDir) throw new Error('Benchmarks require an isolated copy');
  const preHsg = buildHardwareSemanticGraph(targetDir);
  const digestBefore = computeProjectDigest(targetDir).rootSha256;

  // In audit mode, withhold mutating `apply_atomic_autofix` so read-only checks stay strict
  const sessionTools: ToolDefinition[] = (
    mode === 'audit'
      ? CIRCUITGUARD_TOOLS.filter((t) => t.name !== 'apply_atomic_autofix')
      : CIRCUITGUARD_TOOLS
  ).filter(t => !options.benchmark || ['inspect_project_hsg', 'run_electrical_audit', 'plan_auto_fixes', 'apply_atomic_autofix'].includes(t.name)).map((t) => ({
    ...t,
    execute: async (rawArgs) => t.execute(sanitizeToolArgs(t.name, rawArgs, targetDir, options, reportId)),
  }));

  const overrideNotes: string[] = [];
  if (options.minPowerTrackWidthMil !== undefined) {
    overrideNotes.push(`minPowerTrackWidthMil=${options.minPowerTrackWidthMil}`);
  }
  if (options.maxDecouplingDistanceMm !== undefined) {
    overrideNotes.push(`maxDecouplingDistanceMm=${options.maxDecouplingDistanceMm}`);
  }

  const publicTarget = options.benchmark ? '.' : targetDir;
  const systemPrompt = [
    'You are CircuitGuard, an autonomous JLCEDA Pro / EasyEDA Pro hardware verification and transactional repair agent.',
    `Target project directory: "${publicTarget}"`,
    `Operating mode: "${mode}" (${mode === 'fix' ? 'diagnose and apply verified transactional repair when critical fixable defects exist' : 'read-only engineering audit, zero disk edits'}).`,
    overrideNotes.length > 0 ? `Audit overrides: ${overrideNotes.join(', ')}` : '',
    '',
    'Mandatory Hardware Safety Laws:',
    options.benchmark ? 'Start with run_electrical_audit. In fix mode, if any critical findings exist, call plan_auto_fixes. If the plan requires manual review stop; otherwise apply the verified repair when indicated. Keep the final answer brief.' : '',
    '1. Always inspect / audit using the provided deterministic tools before reaching any engineering conclusion.',
    '2. Zero Parameter Hallucination: if a component has specStatus="UNKNOWN" (PART_SPEC_UNKNOWN), never invent datasheet limits; report it honestly as requiring manual datasheet confirmation.',
    '3. Clean Baseline Preservation: if run_electrical_audit shows critical=0 and autoFixable=0, do NOT modify files; verify byte identity.',
    '4. Transactional Repair & Byte-Exact Rollback: in "fix" mode, when critical auto-fixable findings exist, call apply_atomic_autofix. If it returns status="ROLLBACK_SAFE", report the measured byte identity and rollbackReason. Distinguish execution failures from verified layout conflicts.',
    'If a critical finding requires manual review, report MANUAL_REVIEW_REQUIRED and the reasons. Do not retry the same fix.',
    '5. Tool Efficiency: apply_atomic_autofix already executes all 5 verification gates internally; do not call redundant verify_five_gates or export_visual_audit_report unless explicitly requested.',
    '',
    'After completing tool calls, respond concisely with engineering evidence and end with a ```json``` summary block containing:',
    '{"finalStatus": "FIXED_VERIFIED|NO_CHANGES_NEEDED|ROLLBACK_SAFE|MANUAL_REVIEW_REQUIRED|AUDIT_COMPLETE", "detectedCodes": ["..."], "byteIdentical": true|false}',
  ]
    .filter(Boolean)
    .join('\n');

  const userTask =
    options.prompt?.trim() ||
    (mode === 'fix'
      ? `Audit project "${publicTarget}"${overrideNotes.length ? ` with ${overrideNotes.join(', ')}` : ''}, apply verified auto-fixes if needed, and report final gate status and byte identity.`
      : `Perform a thorough read-only engineering audit on project "${publicTarget}"${overrideNotes.length ? ` with ${overrideNotes.join(', ')}` : ''}, check component spec confidence, and summarize every finding with mathematical evidence.`);

  const messages: NormalizedTurnMessage[] = [{ role: 'user', content: userTask }];
  const toolTraces: AgentToolCallTrace[] = [];
  const totalUsage: LlmTokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let reportedModelVersion = options.provider.model;
  let finalResponse = '';
  let turnsUsed = 0;

  const emitEvent = (event: AgentStreamEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // ignore stream listener errors
    }
  };

  try {
    for (let turn = 1; turn <= maxTurns; turn++) {
      turnsUsed = turn;
      emitEvent({ type: 'turn_start', turn, maxTurns, timestamp: new Date().toISOString() });
      const resp = await invokeLlmTurn(
        options.provider,
        systemPrompt,
        messages,
        sessionTools,
        options.timeoutMs ?? 120_000,
      );

      reportedModelVersion = resp.reportedModel || reportedModelVersion;
      totalUsage.promptTokens += resp.usage.promptTokens;
      totalUsage.completionTokens += resp.usage.completionTokens;
      totalUsage.totalTokens += resp.usage.totalTokens;

      messages.push({
        role: 'assistant',
        content: resp.assistantText,
        toolCalls: resp.toolCalls,
        rawGeminiParts: resp.rawGeminiParts,
      });

      emitEvent({
        type: 'assistant_message',
        turn,
        text: resp.assistantText,
        toolCallCount: resp.toolCalls.length,
        timestamp: new Date().toISOString(),
      });

      if (resp.toolCalls.length === 0) {
        finalResponse = resp.assistantText;
        break;
      }

      for (const tc of resp.toolCalls) {
        const tool = sessionTools.find((t) => t.name === tc.name);
        const sanitizedArgs = sanitizeToolArgs(tc.name, tc.arguments, targetDir, options, reportId);
        emitEvent({
          type: 'tool_start',
          turn,
          toolName: tc.name,
          args: sanitizedArgs,
          timestamp: new Date().toISOString(),
        });
        const tcStart = performance.now();
        let output: unknown;
        let isError = false;

        if (!tool) {
          isError = true;
          output = { error: `Tool "${tc.name}" is unavailable in "${mode}" mode or does not exist.` };
        } else {
          try {
            output = await tool.execute(tc.arguments);
          } catch (err: unknown) {
            isError = true;
            output = { error: err instanceof Error ? err.message : String(err) };
          }
        }

        const durationMs = Math.round((performance.now() - tcStart) * 100) / 100;
        toolTraces.push({
          turn,
          toolName: tc.name,
          args: sanitizedArgs,
          durationMs,
          isError,
          output,
        });

        emitEvent({
          type: 'tool_end',
          turn,
          toolName: tc.name,
          durationMs,
          isError,
          output,
          timestamp: new Date().toISOString(),
        });

        messages.push({
          role: 'tool',
          toolCallId: tc.id,
          toolName: tc.name,
          content: options.benchmark
            ? serializeToolOutputForLlm(tc.name, output).replaceAll(JSON.stringify(targetDir).slice(1, -1), '.').replaceAll(targetDir.replaceAll('\\', '/'), '.')
            : serializeToolOutputForLlm(tc.name, output),
          isError,
        });
      }

      if (turn === maxTurns) {
        finalResponse = resp.assistantText || 'Agent reached maxTurns after executing tools.';
      }
    }

    const digestAfter = computeProjectDigest(targetDir).rootSha256;
    const postHsg = buildHardwareSemanticGraph(targetDir);
    const pinNetDiffFromInitialCount = computeHsgPinNetDiff(preHsg, postHsg).length;
    const byteIdenticalToInitial = digestAfter === digestBefore;

    const finalResult: AgentRunResult = {
      ok: true,
      mode,
      providerId: options.provider.providerId,
      vendorName: options.provider.vendorName,
      protocol: options.provider.protocol,
      via: options.provider.via,
      configuredModel: options.provider.model,
      reportedModelVersion,
      projectDir: targetDir,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      turnsUsed,
      digestBefore,
      digestAfter,
      byteIdenticalToInitial,
      pinNetDiffFromInitialCount,
      toolCalls: toolTraces,
      finalResponse,
      parsedVerdict: extractParsedVerdict(finalResponse, toolTraces, byteIdenticalToInitial),
      tokenUsage: totalUsage,
    };
    emitEvent({ type: 'done', result: finalResult, timestamp: new Date().toISOString() });
    return finalResult;
  } catch (err: unknown) {
    const digestAfter = computeProjectDigest(targetDir).rootSha256;
    const postHsg = buildHardwareSemanticGraph(targetDir);
    const pinNetDiffFromInitialCount = computeHsgPinNetDiff(preHsg, postHsg).length;
    const byteIdenticalToInitial = digestAfter === digestBefore;
    const errMsg = err instanceof Error ? err.message : String(err);
    emitEvent({ type: 'error', error: errMsg, timestamp: new Date().toISOString() });
    return {
      ok: false,
      mode,
      providerId: options.provider.providerId,
      vendorName: options.provider.vendorName,
      protocol: options.provider.protocol,
      via: options.provider.via,
      configuredModel: options.provider.model,
      reportedModelVersion,
      projectDir: targetDir,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      turnsUsed,
      digestBefore,
      digestAfter,
      byteIdenticalToInitial,
      pinNetDiffFromInitialCount,
      toolCalls: toolTraces,
      finalResponse,
      parsedVerdict: extractParsedVerdict(finalResponse, toolTraces, byteIdenticalToInitial),
      tokenUsage: totalUsage,
      error: errMsg,
    };
  }
}
