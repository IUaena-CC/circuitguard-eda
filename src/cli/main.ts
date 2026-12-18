import fs from 'node:fs';
import path from 'node:path';
import {
  listProviderStatuses,
  loadDotEnv,
  resolveProviderConfig,
  runCircuitGuardAgent,
  type GatewayId,
} from '../agent/index.ts';
import { auditHardwareGraph, auditProject } from '../auditor/auditor.ts';
import { runGerberConsistencyGate } from '../auditor/gerber-gate.ts';
import { detectLcedaExecutable, LcedaRunner } from '../bridge/lceda-runner.ts';
import { JlcOpenClient, resolveJlcOpenConfig, runSupplyChainCheck, type SupplyChainReport } from '../jlc-open/index.ts';
import { startStdioMcpServer } from '../mcp/server.ts';
import { startSidecarServer } from '../server/sidecar.ts';
import { buildHardwareSemanticGraph, resolveEprj3Project } from '../parser/hsg-builder.ts';
import {
  applyCanvasMarkers,
  exportVisualAuditReport,
  formatAuditReportMarkdown,
} from '../report/audit-report.ts';
import { formatAuditReportHtml } from '../report/html-report.ts';
import { enrichHsgSpecs } from '../specs/enricher.ts';
import { extractDatasheetConstraintsFromFile } from '../specs/pdf-reader.ts';
import {
  createEmptySpecCache,
  extractSpecFromDatasheetText,
  loadSpecCache,
  saveSpecCache,
  upsertCustomSpecInCache,
} from '../specs/spec-cache.ts';
import { getToolByName } from '../tools/registry.ts';

export const CLI_VERSION = '0.2.3';

interface ParsedCliArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  'out',
  'html',
  'copy-to',
  'min-pwr-width',
  'max-decouple-mm',
  'datasheet',
  'part',
  'executable',
  'provider',
  'model',
  'via',
  'base-url',
  'api-key',
  'prompt',
  'max-turns',
  'save-log',
  'qty',
  'layers',
  'color',
  'search',
  'port',
  'host',
  'token',
]);

function looksLikeEprj3Target(token: string): boolean {
  const lower = token.toLowerCase();
  if (lower.endsWith('.eprj3') || lower.endsWith('.epro2') || lower.endsWith('.epru')) return true;
  try {
    const abs = path.resolve(token);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
      return fs.readdirSync(abs).some((f) => {
        const fl = f.toLowerCase();
        return fl.endsWith('.eprj3') || fl.endsWith('.epro2');
      });
    }
  } catch {
    // ignore fs probe error
  }
  return false;
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      flags.help = true;
    } else if (token === '-v' || token === '--version') {
      flags.version = true;
    } else if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        const key = token.slice(2, eq);
        const val = token.slice(eq + 1);
        flags[key] = val;
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (key === 'export-report') {
          const hasTargetElsewhere =
            positionals.length >= 2 || argv.slice(i + 2).some((t) => !t.startsWith('-'));
          if (
            next !== undefined &&
            !next.startsWith('-') &&
            !looksLikeEprj3Target(next) &&
            hasTargetElsewhere
          ) {
            flags[key] = next;
            i++;
          } else {
            flags[key] = true;
          }
        } else if (VALUE_FLAGS.has(key) && next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }

  const command = positionals.shift() ?? '';
  return { command, positionals, flags };
}

function getHelpText(): string {
  return `CircuitGuard v${CLI_VERSION} — 嘉立创EDA跨手册语义审查与原子自动修复 Agent

用法:
  circuitguard <command> [target] [options]

核心命令:
  doctor                             检查 lceda-pro / easyeda-pro 环境、模式与活跃会话
  inspect <project>                  离线解析 .eprj3 / .epro2 构建硬件语义图 HSG (支持 --out hsg.json)
  enrich  <project|hsg.json>         器件参数提取与本地缓存补全 (支持 --online / --datasheet <pdf|txt>)
  audit   <project>                  执行五大类语义与 PCB 版图审查 (支持 --pcb-craft / --html / --quote / --highlight / --export-report)
  quote   <project>                  通过嘉立创开放平台实时查询 PCB 打样价格、SMT 库存与 BOM 估价 (支持 --qty / --layers / --color / --html / --out / --search)
  gerber-check <project> <gerber>    离线核验 Gerber/Excellon 归档与原生工程板框尺寸、钻孔数及制造图层一致性
  fix     <project>                  审查并自动修复 (默认 dry-run；加 --apply 真实改图并运行五重门禁)
  run     <project> [--fix|--audit]  一键标准工作流 (对应 ACCEPTANCE.md 测试矩阵)
  verify  <project>                  单独执行五重门禁校验 (formatValidate / ERC / DRC / Ratlines / HSG网表)
  providers                          列出 16 家支持的模型厂商及当前环境 API Key 就绪状态
  agent   <project> [--fix|--audit]  使用大模型 Tool-Calling 自主完成全闭环硬件审查或事务修复
  mcp                                启动标准 stdio MCP Server (暴露 12 个确定性硬件工具)
  serve                              启动本机 Sidecar 服务（供嘉立创 EDA 扩展小窗调用）

常用选项:
  --json                             输出结构化 JSON（供脚本与 Agent 消费）
  --pcb-craft                        在 audit 结果中包含 PCB 几何与工艺规则评分条目 (RT-11/26/33/34/L18/DFM-01)
  --port <n> / --token <str>         serve 时指定本机监听端口 (默认 18432) 与可选访问令牌
  --out <path>                       写出结果 JSON/Markdown/HTML 文件
  --html <file.html>                 离线导出零依赖单文件交互式 HTML 体检报告 (含矢量 PCB SVG)
  --quote                            audit 时顺带查询 open.jlc.com PCB 报价与 SMT 库存（需配置 JLC_OPEN_*）
  --qty <n> / --layers <n>           quote 时指定打样数量与板层数（默认自动从 HSG 推断）
  --color <name>                     quote 时指定阻焊颜色（默认 绿色）
  --search <keyword>                 quote 时按关键字检索嘉立创 SMT 可贴元器件库存/型号
  --highlight                        在 JLCEDA Pro 原理图与 PCB 画布上原位高亮缺陷
  --export-report [outDir]           导出双画布高亮 PNG + audit_report.md + audit_report.html + audit_report.json
  --copy-to <dir>                    使用独立的新目录或空目录。目标非空、路径重叠或缺少参数时拒绝写入
  --apply / --dry-run                fix 默认预览。fix / run / agent 的 --dry-run 仅在本地生成计划
  --min-pwr-width <mil>              覆盖 IPC-2221 电源线宽最小要求 (mil)
  --max-decouple-mm <mm>             覆盖去耦电容最大间距阈值 (mm，默认 10)
  --online                           enrich 时通过无头 CLI 调用 LIB_Device.getByLcscIds 在线补全
  --datasheet <file.pdf|file.txt>    从芯片手册 PDF 或文本文件抽取电气约束与带页码 Layout Guidelines 并缓存
  --executable <path>                显式指定 lceda-pro / easyeda-pro 可执行路径
  --provider <id>                    指定模型厂商 (openai/anthropic/gemini/deepseek/qwen/zhipu/ollama...)
  --model <name>                     覆盖具体模型名称或版本号
  --via <openrouter|siliconflow>     通过 OpenRouter / SiliconFlow 统一网关路由指定厂商模型
  --base-url <url>                   覆盖 OpenAI 兼容或代理端点 URL
  --prompt <text>                    追加/覆盖给大模型的自定义自然语言工程指令
  --save-log <path>                  保存完整 Tool-Calling 过程与 Token 统计日志 (不含密钥)
  -h, --help                         显示本帮助信息
  -v, --version                      显示版本号
`;
}

function writeOut(data: unknown, asJson: boolean, humanFormatter?: () => string): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else if (humanFormatter) {
    process.stdout.write(`${humanFormatter()}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  }
}

function numFlag(flags: Record<string, string | boolean>, key: string): number | undefined {
  const raw = flags[key];
  if (typeof raw !== 'string') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid numeric value for --${key}: ${raw}`);
  }
  return n;
}

function requireTarget(positionals: string[], command: string): string {
  const target = positionals[0];
  if (!target) {
    throw new Error(`Command "${command}" requires a target <project> path.`);
  }
  return target;
}

async function runAuditWorkflow(
  target: string,
  flags: Record<string, string | boolean>,
): Promise<number> {
  const asJson = Boolean(flags.json);
  const minPowerTrackWidthMil = numFlag(flags, 'min-pwr-width');
  const maxDecouplingDistanceMm = numFlag(flags, 'max-decouple-mm');
  const exe = typeof flags.executable === 'string' ? flags.executable : undefined;

  const includePcbCraftFindings = Boolean(flags['pcb-craft']);
  const audit = auditProject(target, {
    minPowerTrackWidthMil,
    maxDecouplingDistanceMm,
    includePcbCraftFindings,
  });

  const runner =
    flags['export-report'] || flags.highlight ? new LcedaRunner({ executable: exe }) : null;

  let visualReport = null;
  let highlightResult = null;
  if (flags['export-report'] && runner) {
    const reportDir =
      typeof flags['export-report'] === 'string'
        ? path.resolve(flags['export-report'])
        : path.resolve('circuitguard-reports', path.basename(audit.projectDir));
    visualReport = exportVisualAuditReport(runner, audit.projectDir, audit, {
      outDir: reportDir,
      keepMarkers: Boolean(flags.highlight),
      captureScreenshots: true,
    });
  } else if (flags.highlight && runner) {
    highlightResult = applyCanvasMarkers(audit, runner, { domain: 'both', headless: true });
  }

  let supplyChain: SupplyChainReport | null = null;
  let quoteWarning: string | null = null;
  if (flags.quote) {
    const jlcCfg = resolveJlcOpenConfig();
    if (!jlcCfg) {
      quoteWarning = '未配置 JLC_OPEN_APP_ID / JLC_OPEN_ACCESS_KEY / JLC_OPEN_SECRET_KEY，跳过 open.jlc.com 在线计价与库存查询。';
    } else {
      const client = new JlcOpenClient(jlcCfg);
      supplyChain = await runSupplyChainCheck(audit.hsg, {
        client,
        boardQty: numFlag(flags, 'qty'),
        pcbOverrides: {
          ...(numFlag(flags, 'layers') ? { stencilLayer: numFlag(flags, 'layers') } : {}),
          ...(typeof flags.color === 'string' ? { adornColor: flags.color } : {}),
        },
      });
    }
  }

  let htmlReportPath: string | null = null;
  if (typeof flags.html === 'string') {
    htmlReportPath = path.resolve(flags.html);
    fs.mkdirSync(path.dirname(htmlReportPath), { recursive: true });
    fs.writeFileSync(htmlReportPath, formatAuditReportHtml(audit, { supplyChain }), 'utf8');
  }

  if (typeof flags.out === 'string') {
    const outPath = path.resolve(flags.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (outPath.toLowerCase().endsWith('.md')) {
      fs.writeFileSync(outPath, formatAuditReportMarkdown(audit), 'utf8');
    } else if (outPath.toLowerCase().endsWith('.html') || outPath.toLowerCase().endsWith('.htm')) {
      fs.writeFileSync(outPath, formatAuditReportHtml(audit, { supplyChain }), 'utf8');
      htmlReportPath = htmlReportPath ?? outPath;
    } else {
      fs.writeFileSync(outPath, `${JSON.stringify({ audit, visualReport, highlightResult, supplyChain, quoteWarning }, null, 2)}\n`, 'utf8');
    }
  }

  const payload = {
    projectName: audit.projectName,
    projectDir: audit.projectDir,
    auditDurationMs: audit.auditDurationMs,
    counts: audit.counts,
    rails: audit.rails,
    ...(audit.pcbCraftsmanship ? { pcbCraftsmanship: audit.pcbCraftsmanship } : {}),
    findings: audit.findings,
    visualReport,
    highlightResult,
    htmlReportPath,
    ...(supplyChain ? { supplyChain } : {}),
    ...(quoteWarning ? { quoteWarning } : {}),
  };

  writeOut(payload, asJson, () => {
    const lines = [
      `[CircuitGuard Audit] ${audit.projectName} (${audit.projectDir})`,
      `Critical=${audit.counts.critical} Warning=${audit.counts.warning} Info=${audit.counts.info}`,
    ];
    for (const f of audit.findings) {
      lines.push(`  - [${f.severity.toUpperCase()}] ${f.id} ${f.code}: ${f.title}`);
    }
    if (includePcbCraftFindings && audit.pcbCraftsmanship) {
      const m = audit.pcbCraftsmanship.metrics;
      lines.push(
        `[PCB Craftsmanship] Grade ${m.grade} (${m.craftScore}/100) · segments=${m.totalSegments}, vias=${m.totalVias}, Cost=${m.costScore}`,
      );
    }
    if (supplyChain) {
      lines.push(
        `[JLC Open API] PCB(${supplyChain.pcbTechnical.stencilLength}x${supplyChain.pcbTechnical.stencilWidth}cm, ${supplyChain.pcbTechnical.stencilLayer}L, ${supplyChain.boardQty}pcs)=¥${supplyChain.pcbQuote?.internetPayTotalMoney ?? 'N/A'} | BOM(${supplyChain.boardQty}pcs)≈¥${supplyChain.bomSummary.estimatedBomTotalPriceCny ?? 'N/A'} | OutOfStock=${supplyChain.bomSummary.outOfStock.length}`,
      );
      for (const w of supplyChain.warnings) {
        lines.push(`  ! ${w}`);
      }
    } else if (quoteWarning) {
      lines.push(`[Notice] ${quoteWarning}`);
    }
    if (visualReport) {
      lines.push(`Visual report exported -> ${visualReport.outDir}`);
    }
    if (htmlReportPath) {
      lines.push(`HTML report exported -> ${htmlReportPath}`);
    }
    if (highlightResult) {
      lines.push(
        `Canvas markers -> SCH=${highlightResult.schHighlighted}, PCB=${highlightResult.pcbHighlighted}`,
      );
    }
    return lines.join('\n');
  });

  return 0;
}

async function runFixWorkflow(
  target: string,
  applyMode: boolean,
  flags: Record<string, string | boolean>,
): Promise<number> {
  const asJson = Boolean(flags.json);
  const minPowerTrackWidthMil = numFlag(flags, 'min-pwr-width');
  const maxDecouplingDistanceMm = numFlag(flags, 'max-decouple-mm');
  const workingCopyDir = typeof flags['copy-to'] === 'string' ? flags['copy-to'] : undefined;

  if (!applyMode) {
    const planTool = getToolByName('plan_auto_fixes')!;
    const plan = await planTool.execute({
      projectPath: target,
      minPowerTrackWidthMil,
      maxDecouplingDistanceMm,
    });
    writeOut(plan, asJson, () => {
      const p = plan as {
        statusPreview: string;
        manualReviewReasons: string[];
        counts: { critical: number; warning: number; info: number };
        plannedActions: Array<{ id: string; code: string; summary: string }>;
      };
      const lines = [
        `[CircuitGuard Fix Dry-Run] preview=${p.statusPreview} (Critical=${p.counts.critical}, Warning=${p.counts.warning})`,
        ...p.plannedActions.map((a) => `  - ${a.id} ${a.code}: ${a.summary}`),
        ...(p.statusPreview === 'MANUAL_REVIEW_REQUIRED'
          ? p.manualReviewReasons
          : p.plannedActions.length ? ['Add --apply to execute transactional fix + 5-gate verification.'] : []),
      ];
      return lines.join('\n');
    });
    return 0;
  }

  const fixTool = getToolByName('apply_atomic_autofix')!;
  const result = (await fixTool.execute({
    projectPath: target,
    workingCopyDir,
    minPowerTrackWidthMil,
    maxDecouplingDistanceMm,
  })) as {
    status: 'MANUAL_REVIEW_REQUIRED' | 'NO_CHANGES_NEEDED' | 'FIXED_VERIFIED' | 'ROLLBACK_SAFE';
    manualReviewReasons: string[];
    projectDir: string;
    durationMs: number;
    digestBefore: string;
    digestAfter: string;
    byteIdenticalToInitial: boolean;
    pinNetDiffFromInitialCount: number;
    appliedFixes: Array<{ code: string; summary: string }>;
    gates: { allPassed: boolean } | null;
    rollbackReason: string | null;
    preCounts: { critical: number; warning: number; info: number };
    postCounts: { critical: number; warning: number; info: number };
  };

  if (flags['export-report']) {
    const exe = typeof flags.executable === 'string' ? flags.executable : undefined;
    const runner = new LcedaRunner({ executable: exe });
    const postAudit = auditProject(result.projectDir, {
      minPowerTrackWidthMil,
      maxDecouplingDistanceMm,
    });
    const outDir =
      typeof flags['export-report'] === 'string'
        ? path.resolve(flags['export-report'])
        : path.resolve('circuitguard-reports', path.basename(result.projectDir));
    exportVisualAuditReport(runner, result.projectDir, postAudit, {
      outDir,
      keepMarkers: Boolean(flags.highlight),
      captureScreenshots: true,
    });
  }

  if (typeof flags.out === 'string') {
    const absOut = path.resolve(flags.out);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }

  writeOut(result, asJson, () => {
    const lines = [
      `[CircuitGuard Fix] status=${result.status} duration=${result.durationMs}ms`,
      `Project: ${result.projectDir}`,
      `Pre counts:  Critical=${result.preCounts.critical}, Warning=${result.preCounts.warning}`,
      `Post counts: Critical=${result.postCounts.critical}, Warning=${result.postCounts.warning}`,
      `Byte-identical to initial: ${result.byteIdenticalToInitial} | Pin-net diffs: ${result.pinNetDiffFromInitialCount}`,
      ...result.manualReviewReasons,
      ...result.appliedFixes.map((f) => `  * ${f.code}: ${f.summary}`),
    ];
    if (result.gates) {
      lines.push(`5-Gate Verification passed: ${result.gates.allPassed}`);
    }
    if (result.rollbackReason) {
      lines.push(`Rollback reason: ${result.rollbackReason}`);
    }
    return lines.join('\n');
  });

  return result.status === 'MANUAL_REVIEW_REQUIRED' ? 2 : 0;
}

/**
 * Main programmatic CLI entrypoint for `circuitguard`. Returns a Unix exit code.
 */
export async function runCli(argv: string[]): Promise<number> {
  loadDotEnv();
  const { command, positionals, flags } = parseCliArgs(argv);
  const asJson = Boolean(flags.json);

  if (flags.version && !command) {
    if (asJson) {
      process.stdout.write(`${JSON.stringify({ name: 'circuitguard', version: CLI_VERSION })}\n`);
    } else {
      process.stdout.write(`circuitguard v${CLI_VERSION}\n`);
    }
    return 0;
  }

  if (!command || (flags.help && command !== 'mcp')) {
    process.stdout.write(getHelpText());
    return 0;
  }

  try {
    if (['fix', 'run', 'agent'].includes(command)) {
      if (flags['copy-to'] !== undefined &&
          (typeof flags['copy-to'] !== 'string' || !flags['copy-to'].trim())) {
        throw new Error('--copy-to requires a new or empty directory');
      }
      for (const key of ['apply', 'fix', 'audit', 'dry-run']) {
        if (typeof flags[key] === 'string') {
          if (!['true', 'false'].includes(flags[key])) throw new Error('Invalid boolean --' + key);
          flags[key] = flags[key] === 'true';
        }
      }
      if (positionals.length > 1) throw new Error('Expected one project path. Use --flag=false for booleans.');
      if (flags['dry-run']) return await runFixWorkflow(requireTarget(positionals, command), false, flags);
      if (command === 'fix' && flags.audit) throw new Error('Use the audit command for read-only checks.');
    }
    switch (command) {
      case 'doctor': {
        const tool = getToolByName('check_eda_environment')!;
        const res = (await tool.execute({
          executable: typeof flags.executable === 'string' ? flags.executable : undefined,
        })) as {
          executable: string;
          doctor: { connected?: boolean; bridgeVersion?: string; endpoint?: string };
          mode: { mode?: string };
          activeSessionCount: number;
        };
        writeOut(res, asJson, () =>
          [
            `CLI executable: ${res.executable}`,
            `Connected:      ${res.doctor?.connected ?? false} (bridge=${res.doctor?.bridgeVersion ?? 'unknown'}, endpoint=${res.doctor?.endpoint ?? 'unknown'})`,
            `Run mode:       ${res.mode?.mode ?? 'unknown'}`,
            `Active sessions:${res.activeSessionCount}`,
          ].join('\n'),
        );
        return 0;
      }

      case 'inspect': {
        const target = requireTarget(positionals, 'inspect');
        const hsg = buildHardwareSemanticGraph(target);
        if (typeof flags.out === 'string') {
          const absOut = path.resolve(flags.out);
          fs.mkdirSync(path.dirname(absOut), { recursive: true });
          fs.writeFileSync(absOut, `${JSON.stringify(hsg, null, 2)}\n`, 'utf8');
        }
        const summaryPayload = {
          projectName: hsg.projectName,
          projectDir: hsg.projectDir,
          eprj3Path: hsg.eprj3Path,
          summary: hsg.summary,
          discrepancies: hsg.discrepancies,
          outPath: typeof flags.out === 'string' ? path.resolve(flags.out) : null,
        };
        writeOut(flags.full ? hsg : summaryPayload, asJson, () =>
          [
            `[CircuitGuard Inspect] ${hsg.projectName}`,
            `Components: ${hsg.summary.componentCount} | Nets: ${hsg.summary.netCount} | SchPins: ${hsg.summary.schematicPinCount} | Tracks: ${hsg.summary.pcbTrackCount} | Vias: ${hsg.summary.pcbViaCount}`,
            `SCH<->PCB discrepancies: missingInPcb=${hsg.discrepancies.missingInPcb.length}, extraInPcb=${hsg.discrepancies.extraInPcb.length}, padNetMismatches=${hsg.discrepancies.padNetMismatches.length}`,
            typeof flags.out === 'string' ? `HSG written -> ${path.resolve(flags.out)}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        );
        return 0;
      }

      case 'enrich': {
        const target = requireTarget(positionals, 'enrich');
        const absTarget = path.resolve(target);
        const isJsonFile =
          absTarget.toLowerCase().endsWith('.json') &&
          fs.existsSync(absTarget) &&
          fs.statSync(absTarget).isFile();

        let datasheetTexts: Record<string, string> | undefined;
        let extractedSpec: ReturnType<typeof extractSpecFromDatasheetText> = null;
        let parsedPartKey: string | undefined;
        let layoutGuidelinesOut: {
          status: 'ok' | 'blocked';
          reason: string | null;
          sourcePages: number[];
          guidelines: Array<{ pageNumber: number; sectionTitle: string; ruleText: string }>;
        } | null = null;
        if (typeof flags.datasheet === 'string') {
          const dsPath = path.resolve(flags.datasheet);
          const partKey = typeof flags.part === 'string' ? flags.part : path.basename(flags.datasheet, path.extname(flags.datasheet));
          const parsedDs = extractDatasheetConstraintsFromFile(dsPath, partKey);
          layoutGuidelinesOut = parsedDs.layoutGuidelines;
          if (parsedDs.format === 'text') {
            datasheetTexts = { [partKey]: fs.readFileSync(dsPath, 'utf8') };
          }
          extractedSpec = parsedDs.electricalSpec;
          parsedPartKey = partKey;
          if (extractedSpec && !isJsonFile) {
            const manifest = resolveEprj3Project(absTarget);
            const updated = upsertCustomSpecInCache(loadSpecCache(manifest.projectDir), partKey, extractedSpec);
            saveSpecCache(manifest.projectDir, updated);
          }
        }

        const tool = getToolByName('query_lcsc_specs')!;
        let result = (await tool.execute({
          projectPath: target,
          online: Boolean(flags.online),
          saveCache: true,
        })) as Record<string, unknown>;

        if (layoutGuidelinesOut) {
          result = { ...result, layoutGuidelines: layoutGuidelinesOut };
        }

        if (isJsonFile && (datasheetTexts || extractedSpec)) {
          const parsedHsg = JSON.parse(fs.readFileSync(absTarget, 'utf8'));
          let specCache = parsedHsg.projectDir ? loadSpecCache(parsedHsg.projectDir) : createEmptySpecCache();
          if (extractedSpec) {
            specCache = upsertCustomSpecInCache(
              specCache,
              parsedPartKey ?? extractedSpec.partFamily,
              extractedSpec,
            );
          }
          const enriched = enrichHsgSpecs(parsedHsg, {
            specCache,
            ...(datasheetTexts ? { datasheetTexts } : {}),
          });
          const knownCount = enriched.filter((c) => c.specStatus === 'KNOWN').length;
          result = {
            ...result,
            totalCount: enriched.length,
            knownCount,
            unknownCount: enriched.length - knownCount,
            components: enriched,
          };
        }

        if (typeof flags.out === 'string') {
          const absOut = path.resolve(flags.out);
          fs.mkdirSync(path.dirname(absOut), { recursive: true });
          fs.writeFileSync(absOut, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
        }

        writeOut(result, asJson, () => {
          const r = result as {
            projectName: string;
            totalCount: number;
            knownCount: number;
            unknownCount: number;
            components: Array<{ designator: string; specStatus: string; confidence: string; mpn: string | null; supplyRange: string }>;
          };
          const unknowns = r.components.filter((c) => c.specStatus === 'UNKNOWN');
          const lines = [
            `[CircuitGuard Enrich] ${r.projectName}: KNOWN=${r.knownCount}/${r.totalCount}, UNKNOWN=${r.unknownCount}`,
            ...unknowns.map(
              (u) => `  ! UNKNOWN (${u.confidence}): ${u.designator} [${u.mpn ?? 'N/A'}]`,
            ),
          ];
          if (layoutGuidelinesOut) {
            lines.push(
              `[Datasheet Layout] status=${layoutGuidelinesOut.status} pages=[${layoutGuidelinesOut.sourcePages.join(',')}] rules=${layoutGuidelinesOut.guidelines.length}${layoutGuidelinesOut.reason ? ` (${layoutGuidelinesOut.reason})` : ''}`,
            );
            for (const g of layoutGuidelinesOut.guidelines.slice(0, 3)) {
              lines.push(`  - [p.${g.pageNumber}] ${g.ruleText}`);
            }
          }
          return lines.join('\n');
        });
        return 0;
      }

      case 'audit': {
        const target = requireTarget(positionals, 'audit');
        return await runAuditWorkflow(target, flags);
      }

      case 'fix': {
        const target = requireTarget(positionals, 'fix');
        const applyMode = Boolean(flags.apply) && !Boolean(flags['dry-run']);
        return await runFixWorkflow(target, applyMode, flags);
      }

      case 'run': {
        const target = requireTarget(positionals, 'run');
        if (flags.fix && !flags.audit) {
          return await runFixWorkflow(target, true, flags);
        }
        return await runAuditWorkflow(target, flags);
      }

      case 'verify': {
        const target = requireTarget(positionals, 'verify');
        const minPowerTrackWidthMil = numFlag(flags, 'min-pwr-width');
        const tool = getToolByName('verify_five_gates')!;
        const res = (await tool.execute({
          projectPath: target,
          minPowerTrackWidthMil,
        })) as {
          projectDir: string;
          gates: {
            allPassed: boolean;
            formatValidate: { passed: boolean };
            schErc: { passed: boolean; errorCount: number };
            pcbDrc: { passed: boolean };
            ratlines: { passed: boolean; unroutedCount: number };
            netlistAndSemantic: { passed: boolean; remainingCriticalCount: number };
          };
        };
        writeOut(res, asJson, () =>
          [
            `[CircuitGuard 5-Gate Verify] ${res.projectDir}: allPassed=${res.gates.allPassed}`,
            `  1. formatValidate: ${res.gates.formatValidate.passed}`,
            `  2. schErc:         ${res.gates.schErc.passed} (errors=${res.gates.schErc.errorCount})`,
            `  3. pcbDrc:         ${res.gates.pcbDrc.passed}`,
            `  4. ratlines:       ${res.gates.ratlines.passed} (unrouted=${res.gates.ratlines.unroutedCount})`,
            `  5. netlistSemantic:${res.gates.netlistAndSemantic.passed} (critical=${res.gates.netlistAndSemantic.remainingCriticalCount})`,
          ].join('\n'),
        );
        return res.gates.allPassed ? 0 : 1;
      }

      case 'providers': {
        const statuses = listProviderStatuses();
        writeOut({ totalVendors: statuses.length, providers: statuses }, asJson, () => {
          const lines = [
            `[CircuitGuard Providers] 共内置 ${statuses.length} 家大模型厂商预设：`,
          ];
          for (const p of statuses) {
            const routes = p.readyRoutes.length > 0 ? p.readyRoutes.join(', ') : `需要 ${p.apiKeyEnvVars.join(' / ')}`;
            lines.push(`  - ${p.id.padEnd(10)} (${p.vendorName.padEnd(16)}) [${p.protocol.padEnd(17)}] ${p.status} -> ${routes}`);
          }
          return lines.join('\n');
        });
        return 0;
      }

      case 'agent': {
        const target = requireTarget(positionals, 'agent');
        const mode: 'audit' | 'fix' = flags.fix && !flags.audit ? 'fix' : 'audit';
        const viaRaw = typeof flags.via === 'string' ? flags.via.trim().toLowerCase() : undefined;
        const via: GatewayId | undefined =
          viaRaw === 'openrouter' || viaRaw === 'siliconflow' ? viaRaw : undefined;

        const provider = resolveProviderConfig({
          provider: typeof flags.provider === 'string' ? flags.provider : 'openai',
          model: typeof flags.model === 'string' ? flags.model : undefined,
          via,
          baseUrl: typeof flags['base-url'] === 'string' ? flags['base-url'] : undefined,
          apiKey: typeof flags['api-key'] === 'string' ? flags['api-key'] : undefined,
        });

        const result = await runCircuitGuardAgent({
          projectPath: target,
          provider,
          mode,
          prompt: typeof flags.prompt === 'string' ? flags.prompt : undefined,
          workingCopyDir: typeof flags['copy-to'] === 'string' ? flags['copy-to'] : undefined,
          minPowerTrackWidthMil: numFlag(flags, 'min-pwr-width'),
          maxDecouplingDistanceMm: numFlag(flags, 'max-decouple-mm'),
          maxTurns: numFlag(flags, 'max-turns'),
        });

        const logTarget =
          typeof flags['save-log'] === 'string'
            ? flags['save-log']
            : typeof flags.out === 'string'
              ? flags.out
              : undefined;
        if (logTarget) {
          const absLog = path.resolve(logTarget);
          fs.mkdirSync(path.dirname(absLog), { recursive: true });
          fs.writeFileSync(absLog, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
        }

        writeOut(result, asJson, () => {
          const lines = [
            `[CircuitGuard Agent] vendor=${result.vendorName} model=${result.reportedModelVersion} mode=${result.mode} ok=${result.ok}`,
            `Project: ${result.projectDir}`,
            `Turns=${result.turnsUsed} | ToolCalls=${result.toolCalls.length} | Duration=${result.durationMs}ms | Tokens=${result.tokenUsage.totalTokens}`,
            `ByteIdentical=${result.byteIdenticalToInitial} | PinNetDiffs=${result.pinNetDiffFromInitialCount}`,
            ...result.toolCalls.map(
              (tc) => `  [Turn ${tc.turn}] ${tc.toolName} (${tc.durationMs}ms, err=${tc.isError})`,
            ),
            '',
            result.finalResponse || result.error || '',
          ];
          return lines.join('\n');
        });
        return result.ok ? 0 : 1;
      }

      case 'mcp': {
        await startStdioMcpServer();
        return 0;
      }

      case 'serve': {
        const handle = await startSidecarServer({
          port: numFlag(flags, 'port'),
          host: typeof flags.host === 'string' ? flags.host : undefined,
          token: typeof flags.token === 'string' ? flags.token : undefined,
          quiet: asJson,
        });
        const readyProviders = listProviderStatuses()
          .filter(
            (p) =>
              p.status === 'DIRECT_READY' ||
              p.status === 'GATEWAY_OPENROUTER_READY' ||
              p.status === 'GATEWAY_SILICONFLOW_READY',
          )
          .map((p) => p.id);
        const jlcOpenReady = Boolean(resolveJlcOpenConfig());
        if (asJson) {
          process.stdout.write(
            `${JSON.stringify({
              ok: true,
              service: 'circuitguard-sidecar',
              url: handle.url,
              wsUrl: handle.wsUrl,
              previewUrl: handle.previewUrl,
              tokenRequired: handle.tokenRequired,
              readyProviders,
              jlcOpenReady,
            })}\n`,
          );
        } else {
          process.stdout.write(
            [
              `[CircuitGuard Sidecar] Running for JLCEDA Pro Extension`,
              `  HTTP API:       ${handle.url}`,
              `  WebSocket:      ${handle.wsUrl}`,
              `  Browser UI:     ${handle.previewUrl}`,
              `  Token Guard:    ${handle.tokenRequired ? 'ENABLED' : 'OFF (127.0.0.1 Origin Guard ON)'}`,
              `  Ready LLMs:     ${readyProviders.join(', ') || 'none'}`,
              `  JLC Open API:   ${jlcOpenReady ? 'READY' : 'NOT_CONFIGURED'}`,
              `Press Ctrl+C to stop.`,
              '',
            ].join('\n'),
          );
        }

        await new Promise<void>((resolve) => {
          const shutdown = async () => {
            await handle.close();
            resolve();
          };
          process.once('SIGINT', () => void shutdown());
          process.once('SIGTERM', () => void shutdown());
        });
        return 0;
      }

      case 'gerber-check': {
        const target = requireTarget(positionals, 'gerber-check');
        const gerberPath = positionals[1];
        if (!gerberPath) {
          throw new Error('Command "gerber-check" requires <project> and <gerber.zip|dir> arguments.');
        }
        const report = runGerberConsistencyGate(target, gerberPath);
        if (typeof flags.out === 'string') {
          const absOut = path.resolve(flags.out);
          fs.mkdirSync(path.dirname(absOut), { recursive: true });
          fs.writeFileSync(absOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        }
        writeOut(report, asJson, () =>
          [
            `[CircuitGuard Gerber Gate] ${report.projectName}: passed=${report.passed}`,
            ...report.checks.map((c) => `  - ${c.name}: ${c.passed ? 'PASS' : 'FAIL'} (${c.detail})`),
          ].join('\n'),
        );
        return report.passed ? 0 : 1;
      }

      case 'quote': {
        const jlcCfg = resolveJlcOpenConfig();
        const searchKeyword = typeof flags.search === 'string' ? flags.search.trim() : '';
        if (!jlcCfg) {
          const setupPayload = {
            configured: false,
            requiredEnvVars: ['JLC_OPEN_APP_ID', 'JLC_OPEN_ACCESS_KEY', 'JLC_OPEN_SECRET_KEY'],
            optionalEnvVars: ['JLC_OPEN_ENDPOINT'],
            hint: '请先在 .env 或环境变量中配置 JLC_OPEN_APP_ID、JLC_OPEN_ACCESS_KEY、JLC_OPEN_SECRET_KEY（来自 https://open.jlc.com 控制台）。',
          };
          writeOut(setupPayload, asJson, () => `[JLC Open API] 未检测到开放平台密钥：${setupPayload.hint}`);
          return 0;
        }
        const client = new JlcOpenClient(jlcCfg);
        if (searchKeyword && positionals.length === 0) {
          const res = await client.searchSmtComponents(searchKeyword, 1, 20);
          writeOut(res, asJson, () => {
            const lines = [`[JLC SMT Search] query="${searchKeyword}" totalRows=${res.totalRows}`];
            for (const row of res.data) {
              lines.push(`  - ${row.componentCode} | ${row.componentModel ?? ''} | ${row.componentSpecification ?? ''}`);
            }
            return lines.join('\n');
          });
          return 0;
        }
        const target = requireTarget(positionals, 'quote');
        const hsg = buildHardwareSemanticGraph(target);
        const report = await runSupplyChainCheck(hsg, {
          client,
          boardQty: numFlag(flags, 'qty'),
          pcbOverrides: {
            ...(numFlag(flags, 'layers') ? { stencilLayer: numFlag(flags, 'layers') } : {}),
            ...(typeof flags.color === 'string' ? { adornColor: flags.color } : {}),
          },
        });
        let htmlReportPath: string | null = null;
        if (typeof flags.html === 'string') {
          htmlReportPath = path.resolve(flags.html);
          fs.mkdirSync(path.dirname(htmlReportPath), { recursive: true });
          const audit = auditHardwareGraph(hsg);
          fs.writeFileSync(htmlReportPath, formatAuditReportHtml(audit, { supplyChain: report }), 'utf8');
        }
        if (typeof flags.out === 'string') {
          const absOut = path.resolve(flags.out);
          fs.mkdirSync(path.dirname(absOut), { recursive: true });
          if (absOut.toLowerCase().endsWith('.html') || absOut.toLowerCase().endsWith('.htm')) {
            const audit = auditHardwareGraph(hsg);
            fs.writeFileSync(absOut, formatAuditReportHtml(audit, { supplyChain: report }), 'utf8');
            htmlReportPath = htmlReportPath ?? absOut;
          } else {
            fs.writeFileSync(absOut, `${JSON.stringify({ ...report, ...(htmlReportPath ? { htmlReportPath } : {}) }, null, 2)}\n`, 'utf8');
          }
        }
        const payload = htmlReportPath ? { ...report, htmlReportPath } : report;
        writeOut(payload, asJson, () => {
          const lines = [
            `[JLC Open Quote] ${hsg.projectName} (${report.pcbTechnical.stencilLength}x${report.pcbTechnical.stencilWidth}cm, ${report.pcbTechnical.stencilLayer}L, ${report.boardQty}pcs)`,
            `PCB Pay Total: ${report.pcbQuote?.internetPayTotalMoney !== undefined && report.pcbQuote?.internetPayTotalMoney !== null ? `¥${report.pcbQuote.internetPayTotalMoney}` : 'N/A'}`,
            `BOM Parts: ${report.bomSummary.totalElectronicParts} total / ${report.bomSummary.uniqueLcscCodes} unique LCSC | Unit≈${report.bomSummary.estimatedBomUnitPriceCny !== null ? `¥${report.bomSummary.estimatedBomUnitPriceCny}` : 'N/A'}`,
            `Out of stock: ${report.bomSummary.outOfStock.length} | Low stock: ${report.bomSummary.lowStock.length} | Missing LCSC: ${report.bomSummary.missingLcscDesignators.length}`,
            ...report.warnings.map((w) => `  ! ${w}`),
          ];
          if (htmlReportPath) {
            lines.push(`HTML report exported -> ${htmlReportPath}`);
          }
          return lines.join('\n');
        });
        return 0;
      }

      default:
        process.stderr.write(`Unknown command: ${command}\n\n${getHelpText()}`);
        return 1;
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
    } else {
      process.stderr.write(`Error: ${message}\n`);
    }
    return 1;
  }
}
