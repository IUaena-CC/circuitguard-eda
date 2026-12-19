import fs from 'node:fs';
import path from 'node:path';
import type { AuditResult } from '../auditor/types.ts';
import type { LcedaRunner } from '../bridge/lceda-runner.ts';
import { resolveEprj3Project } from '../parser/hsg-builder.ts';
import { formatAuditReportHtml } from './html-report.ts';

export interface IndicatorCircleShape {
  type: 'circle';
  x: number;
  y: number;
  r: number;
}

export interface ExportVisualReportOptions {
  outDir: string;
  sessionId?: string;
  keepMarkers?: boolean;
  captureScreenshots?: boolean;
  timeoutMs?: number;
}

export interface VisualAuditReportOutput {
  outDir: string;
  markdownPath: string;
  htmlPath: string;
  jsonPath: string;
  schematicPngPath: string | null;
  pcbPngPath: string | null;
  schematicMarkersHighlighted: number;
  pcbMarkersHighlighted: number;
}

function collectMarkerShapes(
  result: AuditResult,
  domain: 'sch' | 'pcb',
): IndicatorCircleShape[] {
  const seen = new Set<string>();
  const shapes: IndicatorCircleShape[] = [];

  for (const f of result.findings) {
    if (f.severity === 'info') continue;
    if (domain === 'sch') {
      for (const m of f.schematicMarkers) {
        const key = `${Math.round(m.x)}:${Math.round(m.y)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        shapes.push({ type: 'circle', x: m.x, y: m.y, r: 35 });
      }
    } else {
      for (const m of f.pcbMarkers) {
        const key = `${Math.round(m.xMil)}:${Math.round(m.yMil)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        shapes.push({ type: 'circle', x: m.xMil, y: m.yMil, r: 65 });
      }
    }
  }

  return shapes;
}

function resolveMarkerColor(result: AuditResult): { r: number; g: number; b: number; alpha: number } {
  return result.counts.critical > 0
    ? { r: 255, g: 45, b: 45, alpha: 1 }
    : { r: 255, g: 153, b: 0, alpha: 1 };
}

/**
 * Render an AuditResult into a structured Chinese Markdown engineering review report.
 */
export function formatAuditReportMarkdown(result: AuditResult): string {
  const lines: string[] = [];
  lines.push(`# CircuitGuard 硬件工程审计报告：${result.projectName}`);
  lines.push('');
  lines.push('## 一、工程摘要');
  lines.push('');
  lines.push(`- **工程路径**：\`${result.projectDir}\``);
  lines.push(`- **解析与审查耗时**：\`${result.hsg.buildDurationMs} ms\` (HSG) + \`${result.auditDurationMs} ms\` (Audit)`);
  lines.push(`- **器件与网络**：\`${result.hsg.summary.componentCount}\` 颗器件，\`${result.hsg.summary.netCount}\` 条网络，\`${result.hsg.summary.pcbTrackCount}\` 段 PCB 走线`);
  lines.push(
    `- **问题统计**：Critical = **${result.counts.critical}** ｜ Warning = **${result.counts.warning}** ｜ Info = **${result.counts.info}**`,
  );
  if (result.pcbCraftsmanship) {
    const cm = result.pcbCraftsmanship.metrics;
    lines.push(
      `- **PCB 几何工艺评分**：Grade **${cm.grade}** (**${cm.craftScore}/100**, Cost=${cm.costScore}) ｜ 非45°=${cm.non45SegmentCount} · 90°直角=${cm.rightAngleCount} · 锐角=${cm.acuteAngleCount} · 长斜线=${cm.longDiagonalCount} · 碎线=${cm.shortStubCount} · 穿器件中心=${cm.traceThroughPassiveCount} · T型=${cm.tJunctionCount} · 死端=${cm.danglingStubCount} · 回流孔>1mm=${cm.returnViaExceedCount} · 贴片盘中孔=${cm.smdViaInPadCount}`,
    );
  }
  lines.push('');

  const supplyRails = Object.values(result.rails).filter((r) => r.isSupplyRail);
  if (supplyRails.length > 0) {
    lines.push('## 二、推断电源轨与载荷');
    lines.push('');
    lines.push('| 网络名 | 电压 (V) | 估算电流 (A) | 推导来源 |');
    lines.push('| --- | --- | --- | --- |');
    for (const r of supplyRails) {
      lines.push(
        `| \`${r.net}\` | ${r.voltageV ?? 'UNKNOWN'} | ${r.estimatedCurrentA ?? '-'} | ${r.sourceDescription} |`,
      );
    }
    lines.push('');
  }

  lines.push('## 三、检出问题与整改建议');
  lines.push('');
  if (result.findings.length === 0) {
    lines.push('> 未检出 Critical / Warning / Info 级语义与物理版图隐患（Zero Findings）。');
    lines.push('');
  } else {
    for (const f of result.findings) {
      lines.push(`### [${f.severity.toUpperCase()}] ${f.id} \`${f.code}\` — ${f.title}`);
      lines.push('');
      lines.push(`- **类别**：\`${f.category}\` ｜ **可自动修复**：\`${f.autoFixable}\``);
      if (f.components.length > 0) {
        lines.push(`- **涉及器件**：${f.components.map((c) => `\`${c}\``).join(', ')}`);
      }
      if (f.nets.length > 0) {
        lines.push(`- **涉及网络**：${f.nets.map((n) => `\`${n}\``).join(', ')}`);
      }
      lines.push(`- **工程描述**：${f.message}`);
      if (f.mathEvidence) {
        lines.push(`- **数学证据**：\`${f.mathEvidence}\``);
      }
      if (f.pcbMarkers.length > 0) {
        const preview = f.pcbMarkers
          .slice(0, 5)
          .map(
            (m) =>
              `${m.label} @ (${m.xMil}, ${m.yMil}) mil${m.primitiveId ? ` [id=${m.primitiveId}]` : ''}`,
          )
          .join('; ');
        lines.push(`- **PCB 定位坐标**：${preview}`);
      }
      lines.push(`- **整改建议**：${f.remediation.summary}`);
      lines.push('');
    }
  }

  return lines.join('\n');
}

/**
 * Generate an executable JLCEDA Pro JS snippet matching the verified 5-argument signature of
 * `eda.dmt_EditorControl.generateIndicatorMarkers(markers, color, lineWidth, zoom, tabId)`.
 */
export function buildCanvasHighlightScript(
  result: AuditResult,
  domain: 'sch' | 'pcb',
  tabIdExpr = 'undefined',
): string {
  const shapes = collectMarkerShapes(result, domain);
  const color = resolveMarkerColor(result);
  const lineWidth = domain === 'sch' ? 3 : 8;

  return [
    `const shapes = ${JSON.stringify(shapes, null, 2)};`,
    `const color = ${JSON.stringify(color)};`,
    `const targetTabId = ${tabIdExpr};`,
    'await eda.dmt_EditorControl.removeIndicatorMarkers(targetTabId);',
    'if (shapes.length === 0) return { highlighted: 0, ok: true, domain: ' + JSON.stringify(domain) + ' };',
    `const ok = await eda.dmt_EditorControl.generateIndicatorMarkers(shapes, color, ${lineWidth}, false, targetTabId);`,
    'return { highlighted: shapes.length, ok, domain: ' + JSON.stringify(domain) + ' };',
  ].join('\n');
}

/**
 * Highlight AuditResult findings on Schematic and PCB canvases in a JLCEDA Pro session,
 * capture rendered PNG screenshots, and write Markdown + JSON audit reports to disk.
 */
export function exportVisualAuditReport(
  runner: LcedaRunner,
  projectPathOrDir: string,
  result: AuditResult,
  options: ExportVisualReportOptions,
): VisualAuditReportOutput {
  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const captureScreenshots = options.captureScreenshots ?? true;
  const keepMarkers = options.keepMarkers ?? false;
  const schShapes = collectMarkerShapes(result, 'sch');
  const pcbShapes = collectMarkerShapes(result, 'pcb');
  const color = resolveMarkerColor(result);
  const expectPcb =
    pcbShapes.length > 0 ||
    result.hsg.boardOutlines.length > 0 ||
    result.hsg.summary.pcbTrackCount > 0 ||
    result.hsg.components.some((c) => c.pcb !== null);

  const targetPaths = resolveProjectSessionPaths(projectPathOrDir);
  const { sid, ownSessionId } = acquireProjectSession(runner, projectPathOrDir, targetPaths, {
    sessionId: options.sessionId,
    headless: true,
    purpose: 'visual report',
  });

  let schHighlighted = 0;
  let pcbHighlighted = 0;
  let schematicPngPath: string | null = null;
  let pcbPngPath: string | null = null;
  let schPngBase64: string | null = null;
  let pcbPngBase64: string | null = null;

  try {
    const remoteCode = `
const schShapes = ${JSON.stringify(schShapes)};
const pcbShapes = ${JSON.stringify(pcbShapes)};
const color = ${JSON.stringify(color)};
const keepMarkers = ${JSON.stringify(keepMarkers)};
const captureScreenshots = ${JSON.stringify(captureScreenshots)};
const expectPcb = ${JSON.stringify(expectPcb)};
const ACTIVATE_SETTLE_MS = 500;
const FRAME_INTERVAL_MS = 450;
const MAX_STABLE_ATTEMPTS = 6;

await eda.dmt_Project.getReadyState();
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('vis-' + Math.random(), ms, r));
let projInfo = null;
for (let i = 0; i < 30; i++) {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && cur.uuid) {
    await eda.dmt_Project.waitForReady(cur.uuid, 30000);
    projInfo = cur;
    break;
  }
  await sleep(1000);
}
if (!projInfo || !projInfo.uuid) {
  throw new Error('Timed out waiting for project to finish loading in session');
}

const blobToBase64 = async (blob) => {
  if (!blob) return null;
  return await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : '');
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
};

const captureFrame = async (tabId, label) => {
  const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tabId);
  const b64 = await blobToBase64(img);
  if (!b64 || typeof b64 !== 'string') {
    throw new Error('Failed to capture non-empty screenshot for ' + label);
  }
  return b64;
};

const captureStableFrame = async (tabId, label, baselineB64) => {
  await sleep(FRAME_INTERVAL_MS);
  await captureFrame(tabId, label + ' warmup');

  let prev = null;
  let sawDiffFromBaseline = baselineB64 === null;
  for (let attempt = 1; attempt <= MAX_STABLE_ATTEMPTS; attempt++) {
    await sleep(FRAME_INTERVAL_MS);
    const cur = await captureFrame(tabId, label);
    if (baselineB64 !== null && cur === baselineB64) {
      prev = null;
      continue;
    }
    sawDiffFromBaseline = true;
    if (prev !== null && cur === prev) {
      return cur;
    }
    prev = cur;
  }

  if (baselineB64 !== null && !sawDiffFromBaseline) {
    throw new Error(
      'Annotated ' + label + ' screenshot stayed identical to unmarked baseline after ' +
      MAX_STABLE_ATTEMPTS + ' attempts',
    );
  }
  throw new Error(
    'Captured ' + label + ' screenshot did not stabilize across consecutive frames within ' +
    MAX_STABLE_ATTEMPTS + ' attempts',
  );
};

const captureDomain = async ({ label, docUuid, readyTimeoutMs, shapes, lineWidth }) => {
  const tab = await eda.dmt_EditorControl.openDocument(docUuid);
  if (!tab) throw new Error('Failed to open ' + label + ' document');

  let markersAttempted = false;
  let primaryError = null;
  let cleanupError = null;
  let highlighted = 0;
  let pngBase64 = null;

  try {
    const ready = await eda.dmt_EditorControl.waitForDocumentReady(tab, readyTimeoutMs);
    if (!ready) throw new Error('Timed out waiting for ' + label + ' document ready');

    const activated = await eda.dmt_EditorControl.activateDocument(tab);
    if (activated === false) throw new Error('Failed to activate ' + label + ' document');
    await sleep(ACTIVATE_SETTLE_MS);

    const preCleared = await eda.dmt_EditorControl.removeIndicatorMarkers(tab);
    if (preCleared === false) throw new Error('Failed to clear existing indicator markers on ' + label);

    const zoomed = await eda.dmt_EditorControl.zoomToAllPrimitives(tab);
    if (zoomed === false) throw new Error('Failed to zoom ' + label + ' canvas to all primitives');

    let baselinePng = null;
    if (captureScreenshots) {
      baselinePng = await captureStableFrame(tab, label + ' baseline', null);
    }

    if (shapes.length > 0) {
      markersAttempted = true;
      const genOk = await eda.dmt_EditorControl.generateIndicatorMarkers(
        shapes,
        color,
        lineWidth,
        false,
        tab,
      );
      if (genOk !== true) {
        throw new Error('generateIndicatorMarkers failed on ' + label + ': ' + JSON.stringify(genOk));
      }
      highlighted = shapes.length;
      if (captureScreenshots) {
        pngBase64 = await captureStableFrame(tab, label + ' annotated', baselinePng);
      }
    } else if (captureScreenshots) {
      pngBase64 = baselinePng;
    }

    return { ok: true, highlighted, pngBase64 };
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    if (!keepMarkers && markersAttempted) {
      try {
        const removed = await eda.dmt_EditorControl.removeIndicatorMarkers(tab);
        if (removed === false) {
          cleanupError = new Error('Failed to remove indicator markers after capture on ' + label);
        }
      } catch (err) {
        cleanupError = err;
      }
    }
    if (!primaryError && cleanupError) {
      throw cleanupError;
    }
  }
};

const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (!Array.isArray(pages) || pages.length === 0) {
  throw new Error('No schematic page found for visual audit');
}
if (pages.length > 1) throw new Error('Ambiguous schematic page for highlighting');
const schRes = await captureDomain({
  label: 'sch',
  docUuid: pages[0].uuid,
  readyTimeoutMs: 30000,
  shapes: schShapes,
  lineWidth: 3,
});

const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (Array.isArray(pcbs) && pcbs.length > 1) throw new Error('Ambiguous PCB for highlighting');
let pcbRes = { ok: true, highlighted: 0, pngBase64: null };
if (Array.isArray(pcbs) && pcbs.length === 1) {
  pcbRes = await captureDomain({
    label: 'pcb',
    docUuid: pcbs[0].uuid,
    readyTimeoutMs: 60000,
    shapes: pcbShapes,
    lineWidth: 8,
  });
} else if (expectPcb) {
  throw new Error('No PCB document found for visual audit');
}

return {
  schOk: schRes.ok,
  schHighlighted: schRes.highlighted,
  schPngBase64: schRes.pngBase64,
  pcbOk: pcbRes.ok,
  pcbHighlighted: pcbRes.highlighted,
  pcbPngBase64: pcbRes.pngBase64,
};
`;

    const invRes = runner.invoke<{
      schOk: boolean;
      schHighlighted: number;
      schPngBase64: string | null;
      pcbOk: boolean;
      pcbHighlighted: number;
      pcbPngBase64: string | null;
    }>(sid, remoteCode, options.timeoutMs ?? 120_000);

    if (!invRes.ok || !invRes.value) {
      throw new Error(`Visual audit capture failed: ${JSON.stringify(invRes.error)}`);
    }

    if (invRes.value.schOk !== true || invRes.value.schHighlighted !== schShapes.length) {
      throw new Error(
        `Schematic highlight/capture validation failed (schOk=${String(invRes.value.schOk)}, highlighted=${String(invRes.value.schHighlighted)}, expected=${schShapes.length})`,
      );
    }
    if (expectPcb && (invRes.value.pcbOk !== true || invRes.value.pcbHighlighted !== pcbShapes.length)) {
      throw new Error(
        `PCB highlight/capture validation failed (pcbOk=${String(invRes.value.pcbOk)}, highlighted=${String(invRes.value.pcbHighlighted)}, expected=${pcbShapes.length})`,
      );
    }

    schHighlighted = invRes.value.schHighlighted;
    pcbHighlighted = invRes.value.pcbHighlighted;

    if (captureScreenshots) {
      const schBuf =
        typeof invRes.value.schPngBase64 === 'string' && invRes.value.schPngBase64.length > 0
          ? Buffer.from(invRes.value.schPngBase64, 'base64')
          : null;
      if (!schBuf || schBuf.length === 0) {
        throw new Error('Visual audit capture returned empty schematic PNG data');
      }
      schPngBase64 = invRes.value.schPngBase64;
      schematicPngPath = path.join(outDir, 'schematic_annotated.png');
      fs.writeFileSync(schematicPngPath, schBuf);

      if (expectPcb || invRes.value.pcbPngBase64) {
        const pcbBuf =
          typeof invRes.value.pcbPngBase64 === 'string' && invRes.value.pcbPngBase64.length > 0
            ? Buffer.from(invRes.value.pcbPngBase64, 'base64')
            : null;
        if (!pcbBuf || pcbBuf.length === 0) {
          throw new Error('Visual audit capture returned empty PCB PNG data');
        }
        pcbPngBase64 = invRes.value.pcbPngBase64;
        pcbPngPath = path.join(outDir, 'pcb_annotated.png');
        fs.writeFileSync(pcbPngPath, pcbBuf);
      }
    }
  } finally {
    if (ownSessionId) {
      runner.closeSession(ownSessionId, true);
    }
  }

  let markdown = formatAuditReportMarkdown(result);
  if (schematicPngPath || pcbPngPath) {
    markdown += '\n## 四、画布高亮标注截图\n\n';
    if (schematicPngPath) {
      markdown += `### 原理图缺陷高亮 (${schHighlighted} 处标注)\n\n![Schematic Annotated](./schematic_annotated.png)\n\n`;
    }
    if (pcbPngPath) {
      markdown += `### PCB 物理定位高亮 (${pcbHighlighted} 处标注)\n\n![PCB Annotated](./pcb_annotated.png)\n\n`;
    }
  }

  const markdownPath = path.join(outDir, 'audit_report.md');
  fs.writeFileSync(markdownPath, markdown, 'utf8');

  const htmlPath = path.join(outDir, 'audit_report.html');
  fs.writeFileSync(
    htmlPath,
    formatAuditReportHtml(result, {
      schematicPngBase64: schPngBase64,
      pcbPngBase64: pcbPngBase64,
    }),
    'utf8',
  );

  const jsonPayload = {
    projectName: result.projectName,
    projectDir: result.projectDir,
    auditDurationMs: result.auditDurationMs,
    hsgSummary: result.hsg.summary,
    counts: result.counts,
    rails: result.rails,
    findings: result.findings,
    visualCapture: {
      schematicMarkersHighlighted: schHighlighted,
      pcbMarkersHighlighted: pcbHighlighted,
      schematicPng: schematicPngPath ? path.basename(schematicPngPath) : null,
      pcbPng: pcbPngPath ? path.basename(pcbPngPath) : null,
      htmlReport: path.basename(htmlPath),
    },
  };
  const jsonPath = path.join(outDir, 'audit_report.json');
  fs.writeFileSync(jsonPath, JSON.stringify(jsonPayload, null, 2) + '\n', 'utf8');

  return {
    outDir,
    markdownPath,
    htmlPath,
    jsonPath,
    schematicPngPath,
    pcbPngPath,
    schematicMarkersHighlighted: schHighlighted,
    pcbMarkersHighlighted: pcbHighlighted,
  };
}

function normalizeEprj3Path(p: string | null | undefined): string {
  if (!p) return '';
  return path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function resolveProjectSessionPaths(projectPathOrDir: string): string[] {
  try {
    const manifest = resolveEprj3Project(projectPathOrDir);
    return [manifest.eprj3Path, manifest.projectDir];
  } catch {
    return [projectPathOrDir];
  }
}

function findActiveSessionForProject(runner: LcedaRunner, targetPaths: string[]): string | null {
  if (typeof runner.sessionList !== 'function') return null;
  const normalizedTargets = new Set(targetPaths.map((p) => normalizeEprj3Path(p)).filter(Boolean));
  const sessions = runner.sessionList();
  if (!sessions.ok || !Array.isArray(sessions.value)) return null;
  const hit = sessions.value.find(
    (s) => s.status !== 'closed' && normalizedTargets.has(normalizeEprj3Path(s.path)),
  );
  return hit?.sessionId ?? null;
}

function acquireProjectSession(
  runner: LcedaRunner,
  projectPathOrDir: string,
  targetPaths: string[],
  options: { sessionId?: string; headless: boolean; purpose: string },
): { sid: string; ownSessionId: string | null; reusedExistingSession: boolean } {
  const normalizedTargets = new Set(targetPaths.map((p) => normalizeEprj3Path(p)).filter(Boolean));
  if (options.sessionId) {
    if (typeof runner.sessionList === 'function') {
      const sessions = runner.sessionList();
      if (sessions.ok && Array.isArray(sessions.value)) {
        const hit = sessions.value.find((s) => s.sessionId === options.sessionId);
        if (hit && hit.path && !normalizedTargets.has(normalizeEprj3Path(hit.path))) {
          throw new Error(
            `Session ${options.sessionId} (${hit.path}) does not match project ${projectPathOrDir}`,
          );
        }
      }
    }
    return { sid: options.sessionId, ownSessionId: null, reusedExistingSession: true };
  }

  const existingSid = findActiveSessionForProject(runner, targetPaths);
  if (existingSid) {
    return { sid: existingSid, ownSessionId: null, reusedExistingSession: true };
  }

  const opened = runner.open(projectPathOrDir, options.headless);
  if (!opened.ok || !opened.value?.sessionId) {
    throw new Error(`Failed to open JLCEDA session for ${options.purpose}: ${JSON.stringify(opened.error)}`);
  }
  return {
    sid: opened.value.sessionId,
    ownSessionId: opened.value.sessionId,
    reusedExistingSession: false,
  };
}

export interface ApplyCanvasMarkersOptions {
  domain?: 'both' | 'sch' | 'pcb';
  sessionId?: string;
  headless?: boolean;
  keepTemporarySession?: boolean;
  timeoutMs?: number;
}

export interface ApplyCanvasMarkersResult {
  sessionId: string;
  reusedExistingSession: boolean;
  schHighlighted: number;
  pcbHighlighted: number;
  schOk: boolean;
  pcbOk: boolean;
}

/**
 * Highlight audit findings directly on schematic (`0.01inch`) and/or PCB (`mil`) canvases
 * using `DMT_EditorControl.generateIndicatorMarkers`. Reuses any open session for the
 * same `.eprj3` project, or opens and cleanly closes a temporary session.
 */
export function applyCanvasMarkers(
  result: AuditResult,
  runner: LcedaRunner,
  options: ApplyCanvasMarkersOptions = {},
): ApplyCanvasMarkersResult {
  const domain = options.domain ?? 'both';
  const manifest = resolveEprj3Project(result.projectDir);
  const { sid, ownSessionId, reusedExistingSession } = acquireProjectSession(
    runner,
    manifest.eprj3Path,
    [manifest.eprj3Path, manifest.projectDir],
    {
      sessionId: options.sessionId,
      headless: options.headless ?? true,
      purpose: 'canvas highlight',
    },
  );

  const schShapes = domain === 'pcb' ? [] : collectMarkerShapes(result, 'sch');
  const pcbShapes = domain === 'sch' ? [] : collectMarkerShapes(result, 'pcb');
  const color = resolveMarkerColor(result);

  try {
    const remoteCode = `
const domain = ${JSON.stringify(domain)};
const schShapes = ${JSON.stringify(schShapes)};
const pcbShapes = ${JSON.stringify(pcbShapes)};
const color = ${JSON.stringify(color)};

const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('hl-' + Math.random(), ms, r));
let projInfo = null;
for (let i = 0; i < 30; i++) {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && cur.uuid) {
    await eda.dmt_Project.waitForReady(cur.uuid, 30000);
    projInfo = cur;
    break;
  }
  await sleep(1000);
}
if (!projInfo || !projInfo.uuid) {
  throw new Error('Timed out waiting for project to finish loading in highlight session');
}

const applyDomain = async ({ label, docUuid, readyTimeoutMs, shapes, lineWidth }) => {
  const tab = await eda.dmt_EditorControl.openDocument(docUuid);
  if (!tab) throw new Error('Failed to open ' + label + ' document');
  const ready = await eda.dmt_EditorControl.waitForDocumentReady(tab, readyTimeoutMs);
  if (!ready) throw new Error('Timed out waiting for ' + label + ' document ready');
  const activated = await eda.dmt_EditorControl.activateDocument(tab);
  if (activated === false) throw new Error('Failed to activate ' + label + ' document');
  await sleep(500);
  const preCleared = await eda.dmt_EditorControl.removeIndicatorMarkers(tab);
  if (preCleared === false) throw new Error('Failed to clear existing indicator markers on ' + label);
  if (shapes.length === 0) return { ok: true, highlighted: 0 };
  const genOk = await eda.dmt_EditorControl.generateIndicatorMarkers(shapes, color, lineWidth, false, tab);
  if (genOk !== true) {
    throw new Error('generateIndicatorMarkers failed on ' + label + ': ' + JSON.stringify(genOk));
  }
  return { ok: true, highlighted: shapes.length };
};

let schOk = domain === 'pcb';
let schHighlighted = 0;
if (domain === 'both' || domain === 'sch') {
  const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('No schematic page found for highlighting');
  if (pages.length > 1) throw new Error('Ambiguous schematic page for highlighting');
  const res = await applyDomain({
    label: 'sch',
    docUuid: pages[0].uuid,
    readyTimeoutMs: 30000,
    shapes: schShapes,
    lineWidth: 3,
  });
  schOk = res.ok;
  schHighlighted = res.highlighted;
}

let pcbOk = domain === 'sch';
let pcbHighlighted = 0;
if (domain === 'both' || domain === 'pcb') {
  const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
  if (!Array.isArray(pcbs) || pcbs.length === 0) throw new Error('No PCB document found for highlighting');
  if (pcbs.length > 1) throw new Error('Ambiguous PCB for highlighting');
  const res = await applyDomain({
    label: 'pcb',
    docUuid: pcbs[0].uuid,
    readyTimeoutMs: 60000,
    shapes: pcbShapes,
    lineWidth: 8,
  });
  pcbOk = res.ok;
  pcbHighlighted = res.highlighted;
}

return { schOk, schHighlighted, pcbOk, pcbHighlighted };
`;
    const invRes = runner.invoke<{
      schOk: boolean;
      schHighlighted: number;
      pcbOk: boolean;
      pcbHighlighted: number;
    }>(sid, remoteCode, options.timeoutMs ?? 90_000);

    if (!invRes.ok || !invRes.value) {
      throw new Error(`Canvas highlight failed: ${JSON.stringify(invRes.error)}`);
    }
    if ((domain === 'both' || domain === 'sch') && (invRes.value.schOk !== true || invRes.value.schHighlighted !== schShapes.length)) {
      throw new Error(
        `Schematic highlight validation failed (schOk=${String(invRes.value.schOk)}, highlighted=${String(invRes.value.schHighlighted)}, expected=${schShapes.length})`,
      );
    }
    if ((domain === 'both' || domain === 'pcb') && (invRes.value.pcbOk !== true || invRes.value.pcbHighlighted !== pcbShapes.length)) {
      throw new Error(
        `PCB highlight validation failed (pcbOk=${String(invRes.value.pcbOk)}, highlighted=${String(invRes.value.pcbHighlighted)}, expected=${pcbShapes.length})`,
      );
    }

    return {
      sessionId: sid,
      reusedExistingSession,
      schHighlighted: invRes.value.schHighlighted,
      pcbHighlighted: invRes.value.pcbHighlighted,
      schOk: invRes.value.schOk,
      pcbOk: invRes.value.pcbOk,
    };
  } finally {
    if (ownSessionId && !options.keepTemporarySession) {
      runner.closeSession(ownSessionId, true);
    }
  }
}

/**
 * Remove indicator markers from open schematic/PCB tabs in target active session(s).
 * Does not launch new windows when no matching active session exists.
 */
export function clearCanvasMarkers(
  projectPathOrDir: string | undefined,
  runner: LcedaRunner,
  sessionId?: string,
): { clearedSessions: string[]; schCleared: boolean; pcbCleared: boolean } {
  const sessions = runner.sessionList();
  const active = sessions.ok && Array.isArray(sessions.value)
    ? sessions.value.filter((s) => s.status !== 'closed')
    : [];

  let targets = active;
  if (sessionId) {
    targets = active.filter((s) => s.sessionId === sessionId);
  } else if (projectPathOrDir) {
    const targetPaths = new Set(
      resolveProjectSessionPaths(projectPathOrDir).map((p) => normalizeEprj3Path(p)).filter(Boolean),
    );
    targets = active.filter((s) => targetPaths.has(normalizeEprj3Path(s.path)));
  }

  if (targets.length === 0) {
    return { clearedSessions: [], schCleared: true, pcbCleared: true };
  }

  const clearedSessions: string[] = [];
  let schCleared = true;
  let pcbCleared = true;

  const clearCode = `
let schCleared = true;
let pcbCleared = true;
const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (pages) {
  for (const p of pages) {
    try {
      const tab = await eda.dmt_EditorControl.openDocument(p.uuid);
      if (!tab) {
        schCleared = false;
      } else {
        const r = await eda.dmt_EditorControl.removeIndicatorMarkers(tab);
        if (r === false) schCleared = false;
      }
    } catch {
      schCleared = false;
    }
  }
}
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (pcbs) {
  for (const b of pcbs) {
    try {
      const tab = await eda.dmt_EditorControl.openDocument(b.uuid);
      if (!tab) {
        pcbCleared = false;
      } else {
        const r = await eda.dmt_EditorControl.removeIndicatorMarkers(tab);
        if (r === false) pcbCleared = false;
      }
    } catch {
      pcbCleared = false;
    }
  }
}
return { schCleared, pcbCleared };
`;

  for (const t of targets) {
    const inv = runner.invoke<{ schCleared: boolean; pcbCleared: boolean }>(t.sessionId, clearCode, 30_000);
    if (inv.ok && inv.value) {
      clearedSessions.push(t.sessionId);
      if (!inv.value.schCleared) schCleared = false;
      if (!inv.value.pcbCleared) pcbCleared = false;
    } else {
      schCleared = false;
      pcbCleared = false;
    }
  }

  return { clearedSessions, schCleared, pcbCleared };
}
