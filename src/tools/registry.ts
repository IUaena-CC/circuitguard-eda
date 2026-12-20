import { getBoardTarget } from '../fixer/board-target.ts';
import { copyProjectToEmptyDir } from '../fixer/working-copy.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditProject } from '../auditor/auditor.ts';
import { runGerberConsistencyGate } from '../auditor/gerber-gate.ts';
import { detectLcedaExecutable, LcedaRunner, type LcedaSessionInfo } from '../bridge/lceda-runner.ts';
import { autoFixProject } from '../fixer/auto-fixer.ts';
import { computeProjectDigest } from '../fixer/snapshot.ts';
import { computeHsgPinNetDiff, runFiveGateVerification } from '../fixer/verifier.ts';
import { JlcOpenClient, resolveJlcOpenConfig, runSupplyChainCheck } from '../jlc-open/index.ts';
import { buildHardwareSemanticGraph, resolveEprj3Project } from '../parser/hsg-builder.ts';
import type { HardwareSemanticGraph } from '../parser/types.ts';
import {
  applyCanvasMarkers,
  clearCanvasMarkers,
  exportVisualAuditReport,
} from '../report/audit-report.ts';
import { enrichHsgSpecs } from '../specs/enricher.ts';
import { extractDatasheetConstraintsFromFile, extractLayoutGuidelinesFromPages } from '../specs/pdf-reader.ts';
import {
  enrichProjectOnlineViaCli,
  extractSpecFromDatasheetText,
  loadSpecCache,
  saveSpecCache,
  upsertCustomSpecInCache,
} from '../specs/spec-cache.ts';

export interface ToolJsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: ToolJsonSchema;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}

function requireStringArg(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Missing required string argument: ${key}`);
  }
  return val.trim();
}

function optionalStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function optionalNumberArg(args: Record<string, unknown>, key: string): number | undefined {
  const val = args[key];
  if (val === undefined || val === null || val === '') return undefined;
  const num = Number(val);
  return Number.isFinite(num) ? num : undefined;
}

function optionalBooleanArg(args: Record<string, unknown>, key: string): boolean | undefined {
  const val = args[key];
  if (typeof val === 'boolean') return val;
  if (val === 'true') return true;
  if (val === 'false') return false;
  return undefined;
}

function canonicalizeFsPath(targetPath: string): string {
  let resolved = path.resolve(targetPath);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // Stale session paths may no longer exist on disk; fall back to path.resolve.
  }
  const normalized = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function sessionMatchesProject(
  sessionPath: string | null | undefined,
  projectDir: string,
  eprj3Path: string,
): boolean {
  if (typeof sessionPath !== 'string' || !sessionPath.trim()) return false;
  const sessionNorm = canonicalizeFsPath(sessionPath);
  return (
    sessionNorm === canonicalizeFsPath(projectDir) ||
    sessionNorm === canonicalizeFsPath(eprj3Path)
  );
}

/**
 * Run five-gate verification against an isolated temporary disk copy so open GUI
 * sessions are never locked, mutated, or closed.
 */
export async function executeVerifyFiveGates(
  args: Record<string, unknown>,
  runnerOverride?: LcedaRunner,
): Promise<unknown> {
  const projectPath = requireStringArg(args, 'projectPath');
  const minPowerTrackWidthMil = optionalNumberArg(args, 'minPowerTrackWidthMil');
  const gerberPath = optionalStringArg(args, 'gerberPath');
  const gerberOnly = optionalBooleanArg(args, 'gerberOnly') ?? false;
  const manifest = resolveEprj3Project(projectPath);

  const gerberGate = gerberPath ? runGerberConsistencyGate(manifest.projectDir, gerberPath) : null;
  if (gerberOnly && gerberGate) {
    return {
      projectDir: manifest.projectDir,
      gerberGate,
    };
  }

  const sourceTarget = getBoardTarget(manifest);
  const verifyCopyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'circuitguard-verify-'));
  let activeRunner: LcedaRunner | null = null;
  let ownedSid: string | null = null;
  let preserveCopy = false;
  let hasPrimaryError = false;
  let primaryError: unknown = null;
  let result: unknown = null;
  const cleanupErrors: string[] = [];

  try {
    const sourceDigestBefore = computeProjectDigest(manifest.projectDir).rootSha256;
    copyProjectToEmptyDir(manifest.projectDir, verifyCopyDir);
    const copyDigest = computeProjectDigest(verifyCopyDir).rootSha256;
    if (copyDigest !== sourceDigestBefore) {
      throw new Error(
        'Source project changed while creating isolated verification copy; save in EDA and retry',
      );
    }

    const copyManifest = resolveEprj3Project(verifyCopyDir);
    const copyTarget = getBoardTarget(copyManifest);
    if (JSON.stringify(copyTarget) !== JSON.stringify(sourceTarget)) {
      throw new Error('Isolated verification copy board target does not match source project');
    }

    activeRunner = runnerOverride ?? new LcedaRunner({ timeoutMs: 180_000 });
    const preSessionsRes = activeRunner.sessionList();
    if (!preSessionsRes || preSessionsRes.ok !== true || !Array.isArray(preSessionsRes.value)) {
      throw new Error(
        `Failed to inspect EDA sessions before isolated 5-gate verify: ${JSON.stringify(preSessionsRes?.error ?? null)}`,
      );
    }
    const preActiveSessions = preSessionsRes.value.filter(
      (s): s is LcedaSessionInfo => Boolean(s && s.status !== 'closed'),
    );
    const preSessionIds = new Set(preActiveSessions.map((s) => s.sessionId));
    const sourceOpenSessions = preActiveSessions.filter((s) =>
      sessionMatchesProject(s.path, manifest.projectDir, manifest.eprj3Path),
    );

    const opened = activeRunner.open(copyManifest.eprj3Path, true);
    if (
      !opened ||
      opened.ok !== true ||
      !opened.value ||
      typeof opened.value.sessionId !== 'string' ||
      !opened.value.sessionId.trim()
    ) {
      const openNote =
        sourceOpenSessions.length > 0
          ? ` (source project is open in ${sourceOpenSessions.length} active EDA session(s); attempted isolated copy)`
          : '';
      throw new Error(
        `Failed to open isolated headless session for 5-gate verify${openNote}: ${JSON.stringify(opened?.error ?? null)}`,
      );
    }
    const openValue = opened.value;
    const candidateSid = openValue.sessionId.trim();
    // Once open() returns a sessionId, keep the copy until ownership and close are confirmed.
    preserveCopy = true;
    if (preSessionIds.has(candidateSid)) {
      throw new Error(`Isolated verification refused pre-existing EDA session ${candidateSid}`);
    }

    let postSessionsRes: ReturnType<LcedaRunner['sessionList']>;
    try {
      postSessionsRes = activeRunner.sessionList();
    } catch (err) {
      throw new Error(
        `Failed to verify isolated EDA session ${candidateSid}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!postSessionsRes || postSessionsRes.ok !== true || !Array.isArray(postSessionsRes.value)) {
      throw new Error(
        `Failed to verify isolated EDA session ${candidateSid}: ${JSON.stringify(postSessionsRes?.error ?? null)}`,
      );
    }
    const candidateInfo = postSessionsRes.value.find(
      (s): s is LcedaSessionInfo => Boolean(s && s.sessionId === candidateSid),
    );
    if (!candidateInfo) {
      throw new Error(
        `Isolated verification session ${candidateSid} was not reported by session list`,
      );
    }
    if (candidateInfo.origin === 'user') {
      throw new Error(`Isolated verification refused user GUI session ${candidateSid}`);
    }
    if (candidateInfo.status === 'closed') {
      throw new Error(`Isolated verification session ${candidateSid} is already closed`);
    }
    if (openValue.headless === false || candidateInfo.headless !== true) {
      throw new Error(`Isolated verification session ${candidateSid} is not headless`);
    }
    if (
      openValue.path &&
      !sessionMatchesProject(openValue.path, copyManifest.projectDir, copyManifest.eprj3Path)
    ) {
      throw new Error(
        `Isolated verification open path (${openValue.path}) does not match isolated copy`,
      );
    }
    if (!sessionMatchesProject(candidateInfo.path, copyManifest.projectDir, copyManifest.eprj3Path)) {
      throw new Error(
        `Isolated verification session ${candidateSid} path (${String(candidateInfo.path)}) does not match isolated copy`,
      );
    }
    ownedSid = candidateSid;

    const { gates, postAudit } = runFiveGateVerification(
      activeRunner,
      ownedSid,
      copyManifest.projectDir,
      { minPowerTrackWidthMil },
    );
    result = {
      projectDir: manifest.projectDir,
      gates,
      ...(gerberGate ? { gerberGate } : {}),
      verificationContext: {
        isolatedCopy: true,
        sourceOpenSessionCount: sourceOpenSessions.length,
      },
      postCounts: postAudit.counts,
      remainingFindings: postAudit.findings,
    };
  } catch (err) {
    hasPrimaryError = true;
    primaryError = err;
  } finally {
    if (ownedSid && activeRunner) {
      try {
        const closeRes = activeRunner.closeSession(ownedSid, true);
        if (!closeRes || closeRes.ok !== true) {
          cleanupErrors.push(
            `Failed to close isolated verification session ${ownedSid}: ${JSON.stringify(closeRes?.error ?? null)}`,
          );
        } else {
          preserveCopy = false;
        }
      } catch (err) {
        cleanupErrors.push(
          `Failed to close isolated verification session ${ownedSid}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (preserveCopy) {
      cleanupErrors.push(
        `Preserved isolated verification copy ${verifyCopyDir} for manual cleanup (session ownership or close was not confirmed)`,
      );
    } else {
      try {
        fs.rmSync(verifyCopyDir, { recursive: true, force: true });
      } catch (err) {
        cleanupErrors.push(
          `Failed to remove isolated verification copy ${verifyCopyDir}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  if (hasPrimaryError) {
    if (cleanupErrors.length > 0) {
      const primaryMsg = primaryError instanceof Error ? primaryError.message : String(primaryError);
      throw new Error(`${primaryMsg} | Cleanup errors: ${cleanupErrors.join('; ')}`);
    }
    throw primaryError;
  }
  if (cleanupErrors.length > 0) {
    throw new Error(`Isolated verification cleanup failed: ${cleanupErrors.join('; ')}`);
  }
  return result;
}

function loadHsgFromProjectOrJson(targetPath: string): HardwareSemanticGraph {
  const abs = path.resolve(targetPath);
  if (
    abs.toLowerCase().endsWith('.json') &&
    fs.existsSync(abs) &&
    fs.statSync(abs).isFile()
  ) {
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as HardwareSemanticGraph;
    if (!parsed || !Array.isArray(parsed.components) || !parsed.nets) {
      throw new Error(`File ${abs} is not a valid CircuitGuard HardwareSemanticGraph JSON`);
    }
    return parsed;
  }
  return buildHardwareSemanticGraph(abs);
}

/**
 * Shared 12-tool registry consumed identically by both `circuitguard` CLI and `circuitguard-mcp`.
 */
export const CIRCUITGUARD_TOOLS: ToolDefinition[] = [
  {
    name: 'check_eda_environment',
    description:
      'Detect installed JLCEDA Pro / EasyEDA Pro CLI executable, bridge doctor status, online/offline mode, and active editor sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        executable: { type: 'string', description: 'Optional explicit path to lceda-pro / easyeda-pro binary.' },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const preferred = optionalStringArg(args, 'executable');
      const executable = detectLcedaExecutable(preferred);
      const runner = new LcedaRunner({ executable });
      const doctor = runner.doctor();
      const mode = runner.modeQuery();
      const sessions = runner.sessionList();
      const allSessions = sessions.ok && Array.isArray(sessions.value) ? sessions.value : [];
      const activeSessions = allSessions.filter((s) => s.status !== 'closed');
      return {
        executable,
        doctor: doctor.ok ? doctor.value : doctor.error,
        mode: mode.ok ? mode.value : mode.error,
        activeSessionCount: activeSessions.length,
        activeSessions,
      };
    },
  },
  {
    name: 'inspect_project_hsg',
    description:
      'Parse an `.eprj3` project folder or file completely offline into a Hardware Semantic Graph (components, pin-to-net topology, PCB pads, board outlines, and SCH<->PCB discrepancies).',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to `.eprj3` file or containing project folder.' },
        includeFullGraph: { type: 'boolean', description: 'Include full raw HSG payload in response.' },
        outPath: { type: 'string', description: 'Optional file path to save the full HSG JSON.' },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
    execute: async (args) => {
      const projectPath = requireStringArg(args, 'projectPath');
      const includeFullGraph = optionalBooleanArg(args, 'includeFullGraph') ?? false;
      const outPath = optionalStringArg(args, 'outPath');
      const hsg = buildHardwareSemanticGraph(projectPath);

      if (outPath) {
        const absOut = path.resolve(outPath);
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.writeFileSync(absOut, `${JSON.stringify(hsg, null, 2)}\n`, 'utf8');
      }

      const compact = {
        projectName: hsg.projectName,
        projectDir: hsg.projectDir,
        eprj3Path: hsg.eprj3Path,
        buildDurationMs: hsg.buildDurationMs,
        summary: hsg.summary,
        boardOutlines: hsg.boardOutlines,
        discrepancies: hsg.discrepancies,
        components: hsg.components.map((c) => ({
          designator: c.designator,
          uniqueId: c.uniqueId,
          mpn: c.mpn,
          lcscPart: c.lcscPart,
          value: c.value,
          packageName: c.packageName,
          pinCount: c.schematic?.pins.length ?? 0,
          pcbPadCount: c.pcb?.pads.length ?? 0,
        })),
        nets: hsg.netList.map((n) => ({
          name: n.name,
          schematicPinCount: n.schematicPins.length,
          pcbPadCount: n.pcbPads.length,
          pcbTrackCount: n.tracks.length,
        })),
        savedOutPath: outPath ? path.resolve(outPath) : null,
      };

      return includeFullGraph ? { ...compact, hsg } : compact;
    },
  },
  {
    name: 'query_lcsc_specs',
    description:
      'Enrich components from an `.eprj3` project or exported `hsg.json` with parsed electrical parameters, local `circuitguard.specs.json` cache, curated IC specs, and optional live LCSC lookup. Unknown ICs are flagged UNKNOWN (confidence: low).',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to `.eprj3` project folder/file or exported `hsg.json`.' },
        online: { type: 'boolean', description: 'Query live `eda.lib_Device.getByLcscIds` inside a headless CLI session.' },
        saveCache: { type: 'boolean', description: 'Persist fetched LCSC metadata to `circuitguard.specs.json`.' },
        useJlcOpenApi: { type: 'boolean', description: 'Query live SMT stock, tiered price, and optional PCB quote via JLC Open Platform (requires JLC_OPEN_* env vars).' },
        includePcbQuote: { type: 'boolean', description: 'When useJlcOpenApi=true, also call /pcb/onlinePrice/get.' },
        boardQty: { type: 'number', description: 'Target board quantity for tiered pricing and PCB quote (default 5).' },
        searchQuery: { type: 'string', description: 'Optional keyword to search JLC SMT mountable parts via /smtOpenApi/order/selectComponentInfo.' },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
    execute: async (args) => {
      const target = requireStringArg(args, 'projectPath');
      const online = optionalBooleanArg(args, 'online') ?? false;
      const saveCache = optionalBooleanArg(args, 'saveCache') ?? true;
      const useJlcOpenApi = optionalBooleanArg(args, 'useJlcOpenApi') ?? false;
      const includePcbQuote = optionalBooleanArg(args, 'includePcbQuote') ?? false;
      const boardQty = optionalNumberArg(args, 'boardQty');
      const searchQuery = optionalStringArg(args, 'searchQuery');

      let cachePath: string | null = null;
      let fetchedCount = 0;
      if (online && !target.toLowerCase().endsWith('.json')) {
        const res = await enrichProjectOnlineViaCli(target, { saveToCache: saveCache });
        cachePath = res.cachePath;
        fetchedCount = res.fetchedCount;
      }

      const hsg = loadHsgFromProjectOrJson(target);
      const enriched = enrichHsgSpecs(hsg);
      const knownCount = enriched.filter((c) => c.specStatus === 'KNOWN').length;
      const unknownCount = enriched.length - knownCount;

      let jlcOpenSupplyChain: unknown = null;
      let jlcOpenSearch: unknown = null;
      if (useJlcOpenApi || searchQuery) {
        const cfg = resolveJlcOpenConfig();
        if (!cfg) {
          jlcOpenSupplyChain = {
            configured: false,
            reason: 'Missing JLC_OPEN_APP_ID / JLC_OPEN_ACCESS_KEY / JLC_OPEN_SECRET_KEY in environment.',
          };
        } else {
          const client = new JlcOpenClient(cfg);
          if (searchQuery) {
            jlcOpenSearch = await client.searchSmtComponents(searchQuery, 1, 20);
          }
          if (useJlcOpenApi) {
            jlcOpenSupplyChain = await runSupplyChainCheck(hsg, {
              client,
              boardQty,
              skipPcbPrice: !includePcbQuote,
            });
          }
        }
      }

      return {
        projectName: hsg.projectName,
        projectDir: hsg.projectDir,
        totalCount: enriched.length,
        knownCount,
        unknownCount,
        onlineFetchedCount: fetchedCount,
        savedCachePath: cachePath,
        ...(jlcOpenSupplyChain ? { jlcOpenSupplyChain } : {}),
        ...(jlcOpenSearch ? { jlcOpenSearch } : {}),
        components: enriched.map((c) => ({
          designator: c.designator,
          category: c.category,
          specStatus: c.specStatus,
          confidence: c.confidence,
          lcscPart: c.lcscPart,
          mpn: c.mpn,
          mpnSource: c.mpnSource,
          packageName: c.packageName,
          partClass: c.partClass,
          resistanceOhms: c.resistanceOhms,
          capacitanceFarads: c.capacitanceFarads,
          inductanceHenries: c.inductanceHenries,
          ratedVoltageV: c.ratedVoltageV,
          operatingVoltageMinV: c.operatingVoltageMinV,
          operatingVoltageMaxV: c.operatingVoltageMaxV,
          absMaxVoltageV: c.absMaxVoltageV,
          voltageSemantics: c.voltageSemantics,
          supplyRange: c.supplyRange,
          ioTolerance: c.ioTolerance,
        })),
      };
    },
  },
  {
    name: 'extract_datasheet_constraints',
    description:
      'Deterministically parse voltage/reference/IO/MOSFET limits and page-cited PCB layout guidelines from a `.pdf` datasheet file or raw datasheet text (zero hallucination: returns `blocked` when no layout section exists), and optionally persist into `circuitguard.specs.json`.',
    inputSchema: {
      type: 'object',
      properties: {
        datasheetText: { type: 'string', description: 'Raw datasheet text or PDF text excerpt (required unless pdfPath is supplied).' },
        pdfPath: { type: 'string', description: 'Optional path to a local `.pdf` or `.txt` datasheet file for zero-dependency extraction + layout guidelines citations.' },
        partKey: { type: 'string', description: 'Optional MPN or LCSC ID cache key (e.g., CUSTOM_ASIC_X1).' },
        projectPath: { type: 'string', description: 'Optional project dir/.eprj3 path to persist `circuitguard.specs.json`.' },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const pdfPath = optionalStringArg(args, 'pdfPath');
      const datasheetText = optionalStringArg(args, 'datasheetText');
      if (!pdfPath && !datasheetText) {
        throw new Error('Either datasheetText or pdfPath must be provided.');
      }
      const partKey = optionalStringArg(args, 'partKey');
      const projectPath = optionalStringArg(args, 'projectPath');

      let extracted = null;
      let layoutGuidelines = null;
      let pdfMeta = null;

      if (pdfPath) {
        const res = extractDatasheetConstraintsFromFile(pdfPath, partKey);
        extracted = res.electricalSpec;
        layoutGuidelines = res.layoutGuidelines;
        pdfMeta = res.pdfMeta;
      } else if (datasheetText) {
        extracted = extractSpecFromDatasheetText(datasheetText, partKey);
        layoutGuidelines = extractLayoutGuidelinesFromPages([{ pageNumber: 1, text: datasheetText }], partKey);
      }

      let savedCachePath: string | null = null;
      if (extracted && projectPath) {
        const manifest = resolveEprj3Project(projectPath);
        const cache = loadSpecCache(manifest.projectDir);
        const key = partKey ?? extracted.partFamily;
        const updated = upsertCustomSpecInCache(cache, key, extracted);
        savedCachePath = saveSpecCache(manifest.projectDir, updated);
      }

      return {
        extracted,
        layoutGuidelines,
        ...(pdfMeta ? { pdfMeta } : {}),
        savedCachePath,
      };
    },
  },
  {
    name: 'run_electrical_audit',
    description:
      'Run all 5 deterministic semantic & physical PCB audit categories plus PCB geometric craftsmanship & DFM scoring (short stubs, long diagonals, non-45/90/acute bends, traces through SMD passives, T-junctions, dangling stubs, return vias, via-in-pad).',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to `.eprj3` file or project folder.' },
        minPowerTrackWidthMil: { type: 'number', description: 'Override minimum safe power trace width in mil (e.g., 45).' },
        maxDecouplingDistanceMm: { type: 'number', description: 'Override maximum decoupling distance threshold in mm (default 10).' },
        includePcbCraftFindings: { type: 'boolean', description: 'Include grouped PCB geometric craftsmanship & DFM warning/info findings in `findings` (default false).' },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
    execute: async (args) => {
      const projectPath = requireStringArg(args, 'projectPath');
      const minPowerTrackWidthMil = optionalNumberArg(args, 'minPowerTrackWidthMil');
      const maxDecouplingDistanceMm = optionalNumberArg(args, 'maxDecouplingDistanceMm');
      const includePcbCraftFindings = optionalBooleanArg(args, 'includePcbCraftFindings');
      const res = auditProject(projectPath, {
        minPowerTrackWidthMil,
        maxDecouplingDistanceMm,
        includePcbCraftFindings,
      });
      return {
        projectName: res.projectName,
        projectDir: res.projectDir,
        auditDurationMs: res.auditDurationMs,
        counts: res.counts,
        rails: res.rails,
        ...(res.pcbCraftsmanship ? { pcbCraftsmanship: res.pcbCraftsmanship } : {}),
        findings: res.findings,
      };
    },
  },
  {
    name: 'highlight_eda_markers',
    description:
      'Render color-coded indicator markers for audited issues directly on JLCEDA Pro schematic (`0.01inch`) and/or PCB (`mil`) canvases.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to `.eprj3` file or project folder.' },
        domain: {
          type: 'string',
          enum: ['both', 'sch', 'pcb'],
          description: 'Canvas domain to highlight (`both`, `sch`, or `pcb`).',
        },
        sessionId: { type: 'string', description: 'Optional existing JLCEDA sessionId to highlight inside.' },
        headless: { type: 'boolean', description: 'Launch temporary session headlessly if none is open (default true).' },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
    execute: async (args) => {
      const projectPath = requireStringArg(args, 'projectPath');
      const domainRaw = optionalStringArg(args, 'domain') ?? 'both';
      const domain = domainRaw === 'sch' || domainRaw === 'pcb' ? domainRaw : 'both';
      const sessionId = optionalStringArg(args, 'sessionId');
      const headless = optionalBooleanArg(args, 'headless') ?? true;

      const audit = auditProject(projectPath);
      const runner = new LcedaRunner();
      return applyCanvasMarkers(audit, runner, { domain, sessionId, headless });
    },
  },
  {
    name: 'clear_eda_markers',
    description:
      'Clear indicator markers from active JLCEDA Pro schematic and PCB tabs without launching new windows.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Optional project path used to match an active JLCEDA session.' },
        sessionId: { type: 'string', description: 'Optional specific JLCEDA sessionId.' },
      },
      additionalProperties: false,
    },
    execute: async (args) => {
      const projectPath = optionalStringArg(args, 'projectPath');
      const sessionId = optionalStringArg(args, 'sessionId');
      const runner = new LcedaRunner();
      return clearCanvasMarkers(projectPath, runner, sessionId);
    },
  },
  {
    name: 'export_visual_audit_report',
    description:
      'Audit an `.eprj3` project, capture live schematic & PCB annotated PNG screenshots, and write `audit_report.md` and `audit_report.json` to `outDir`.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to `.eprj3` file or project folder.' },
        outDir: { type: 'string', description: 'Destination directory for PNGs, Markdown, and JSON reports.' },
        minPowerTrackWidthMil: { type: 'number', description: 'Optional minimum safe power trace width override in mil.' },
        keepMarkers: { type: 'boolean', description: 'Keep indicator markers on canvas after PNG capture.' },
      },
      required: ['projectPath', 'outDir'],
      additionalProperties: false,
    },
    execute: async (args) => {
      const projectPath = requireStringArg(args, 'projectPath');
      const outDir = path.resolve(requireStringArg(args, 'outDir'));
      const minPowerTrackWidthMil = optionalNumberArg(args, 'minPowerTrackWidthMil');
      const keepMarkers = optionalBooleanArg(args, 'keepMarkers') ?? false;

      const audit = auditProject(projectPath, { minPowerTrackWidthMil });
      const runner = new LcedaRunner();
      const visual = exportVisualAuditReport(runner, audit.projectDir, audit, {
        outDir,
        keepMarkers,
        captureScreenshots: true,
      });
      return {
        ...visual,
        counts: audit.counts,
      };
    },
  },
  {
    name: 'plan_auto_fixes',
    description:
      'Read-only dry-run planner: inspects an `.eprj3` project and returns which critical findings will be auto-fixed vs left for human confirmation, without modifying any file.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to `.eprj3` file or project folder.' },
        minPowerTrackWidthMil: { type: 'number', description: 'Optional minimum safe power trace width in mil.' },
        maxDecouplingDistanceMm: { type: 'number', description: 'Optional maximum decoupling distance threshold in mm.' },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
    execute: async (args) => {
      const projectPath = requireStringArg(args, 'projectPath');
      const minPowerTrackWidthMil = optionalNumberArg(args, 'minPowerTrackWidthMil');
      const maxDecouplingDistanceMm = optionalNumberArg(args, 'maxDecouplingDistanceMm');
      const audit = auditProject(projectPath, {
        minPowerTrackWidthMil,
        maxDecouplingDistanceMm,
      });

      const fixableCritical = audit.findings.filter(
        (f) => f.autoFixable && f.severity === 'critical' && f.remediation.suggestedAction,
      );
      const nonAutoFix = audit.findings.filter((f) => !fixableCritical.includes(f));
      const manualReviewReasons = nonAutoFix.filter((f) => f.severity === 'critical').map((f) => f.remediation.summary);
      try {
        getBoardTarget(resolveEprj3Project(projectPath));
      } catch (err) {
        manualReviewReasons.unshift(err instanceof Error ? err.message : String(err));
      }
      const blocked = manualReviewReasons.length > 0;

      return {
        dryRun: true,
        manualReviewReasons,
        wouldModifyFiles: !blocked && fixableCritical.length > 0,
        statusPreview: blocked ? 'MANUAL_REVIEW_REQUIRED' :
          fixableCritical.length === 0 ? 'NO_CHANGES_NEEDED' : 'WILL_APPLY_AND_VERIFY',
        counts: audit.counts,
        plannedActions: (blocked ? [] : fixableCritical).map((f) => ({
          id: f.id,
          code: f.code,
          title: f.title,
          components: f.components,
          nets: f.nets,
          suggestedAction: f.remediation.suggestedAction,
          summary: f.remediation.summary,
        })),
        manualOrInfoFindings: (blocked ? audit.findings : nonAutoFix).map((f) => ({
          id: f.id,
          code: f.code,
          severity: f.severity,
          title: f.title,
          summary: f.remediation.summary,
        })),
      };
    },
  },
  {
    name: 'apply_atomic_autofix',
    description:
      'Execute transactional schematic/PCB auto-fixes with pre-fix SHA-256 snapshot, 5-gate verification, and automatic byte-exact rollback (`ROLLBACK_SAFE`) if any gate fails.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to `.eprj3` file or project folder.' },
        workingCopyDir: {
          type: 'string',
          description: 'Optional directory to copy the project into before applying fixes, keeping source intact.',
        },
        reuseSessionId: {
          type: 'string',
          description: 'Optional existing JLCEDA Pro GUI sessionId to execute mutations and rollback checks in-place without spawning a duplicate headless session.',
        },
        autoReuseGuiSession: {
          type: 'boolean',
          description: 'When true, automatically detect and reuse an open JLCEDA Pro session matching projectPath after flushing its unsaved edits.',
        },
        minPowerTrackWidthMil: { type: 'number', description: 'Optional minimum safe power trace width in mil.' },
        maxDecouplingDistanceMm: { type: 'number', description: 'Optional maximum decoupling distance threshold in mm.' },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
    execute: async (args) => {
      const projectPath = requireStringArg(args, 'projectPath');
      const workingCopyDir = optionalStringArg(args, 'workingCopyDir');
      if (args.workingCopyDir !== undefined && !workingCopyDir) throw new Error('Invalid workingCopyDir');
      const reuseSessionId = optionalStringArg(args, 'reuseSessionId');
      const autoReuseGuiSession = optionalBooleanArg(args, 'autoReuseGuiSession');
      const minPowerTrackWidthMil = optionalNumberArg(args, 'minPowerTrackWidthMil');
      const maxDecouplingDistanceMm = optionalNumberArg(args, 'maxDecouplingDistanceMm');

      let targetDir = resolveEprj3Project(projectPath).projectDir;
      if (workingCopyDir) {
        const absCopy = path.resolve(workingCopyDir);
        copyProjectToEmptyDir(targetDir, absCopy);
        targetDir = absCopy;
      }

      const res = await autoFixProject(targetDir, {
        reuseSessionId: workingCopyDir ? undefined : reuseSessionId,
        autoReuseGuiSession: workingCopyDir ? false : autoReuseGuiSession,
        auditOptions: { minPowerTrackWidthMil, maxDecouplingDistanceMm },
      });

      return {
        status: res.status,
        projectDir: res.projectDir,
        durationMs: res.durationMs,
        digestBefore: res.digestBefore,
        digestAfter: res.digestAfter,
        byteIdenticalToInitial: res.byteIdenticalToInitial,
        pinNetDiffFromInitialCount: res.pinNetDiffFromInitialCount,
        sessionReused: res.sessionReused ?? false,
        reusedSessionId: res.reusedSessionId ?? null,
        appliedFixes: res.appliedFixes,
        gates: res.gates,
        rollbackReason: res.rollbackReason ?? null,
        manualReviewReasons: res.manualReviewReasons ?? [],
        preCounts: res.preAudit.counts,
        postCounts: res.postAudit.counts,
      };
    },
  },
  {
    name: 'verify_five_gates',
    description:
      'Run all 5 CircuitGuard verification gates on an `.eprj3` project (formatValidate, SCH ERC, PCB repour+DRC, ratlines==0, HSG equivalence), plus optional offline Gerber consistency gate (`gerberPath`).',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: 'Path to `.eprj3` file or project folder.' },
        minPowerTrackWidthMil: { type: 'number', description: 'Optional minimum safe power trace width in mil.' },
        gerberPath: { type: 'string', description: 'Optional Gerber `.zip` or directory path for outline & PTH drill consistency check.' },
        gerberOnly: { type: 'boolean', description: 'If true with gerberPath, run offline Gerber consistency gate without launching JLCEDA CLI.' },
      },
      required: ['projectPath'],
      additionalProperties: false,
    },
    execute: async (args) => executeVerifyFiveGates(args),
  },
  {
    name: 'diff_project_netlists',
    description:
      'Compute SHA-256 tree digest and SCH<->PCB discrepancies for one project, or compare pin-to-net topology diffs between two `.eprj3` projects.',
    inputSchema: {
      type: 'object',
      properties: {
        projectPathA: { type: 'string', description: 'First `.eprj3` file or project folder.' },
        projectPathB: { type: 'string', description: 'Optional second `.eprj3` file or project folder for A/B diff.' },
      },
      required: ['projectPathA'],
      additionalProperties: false,
    },
    execute: async (args) => {
      const projectPathA = requireStringArg(args, 'projectPathA');
      const projectPathB = optionalStringArg(args, 'projectPathB');
      const hsgA = buildHardwareSemanticGraph(projectPathA);
      const digestA = computeProjectDigest(hsgA.projectDir).rootSha256;

      if (!projectPathB) {
        return {
          projectDirA: hsgA.projectDir,
          digestA,
          discrepanciesA: hsgA.discrepancies,
        };
      }

      const hsgB = buildHardwareSemanticGraph(projectPathB);
      const digestB = computeProjectDigest(hsgB.projectDir).rootSha256;
      const pinNetDiffs = computeHsgPinNetDiff(hsgA, hsgB);
      return {
        projectDirA: hsgA.projectDir,
        projectDirB: hsgB.projectDir,
        digestA,
        digestB,
        byteIdentical: digestA === digestB,
        pinNetDiffCount: pinNetDiffs.length,
        pinNetDiffs,
        discrepanciesA: hsgA.discrepancies,
        discrepanciesB: hsgB.discrepancies,
      };
    },
  },
];

export function getToolByName(name: string): ToolDefinition | undefined {
  return CIRCUITGUARD_TOOLS.find((t) => t.name === name);
}
