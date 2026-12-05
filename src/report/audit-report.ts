import fs from 'node:fs';
import path from 'node:path';
import type { AuditResult } from '../auditor/types.ts';
import type { LcedaRunner } from '../bridge/lceda-runner.ts';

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

  let ownSessionId: string | null = null;
  let sid = options.sessionId;
  if (!sid) {
    const openRes = runner.open(projectPathOrDir, true);
    if (!openRes.ok || !openRes.value?.sessionId) {
      throw new Error(`Failed to open JLCEDA session for visual report: ${JSON.stringify(openRes.error)}`);
    }
    sid = openRes.value.sessionId;
    ownSessionId = sid;
  }

  let schHighlighted = 0;
  let pcbHighlighted = 0;
  let schematicPngPath: string | null = null;
  let pcbPngPath: string | null = null;

  try {
    const remoteCode = `
const schShapes = ${JSON.stringify(schShapes)};
const pcbShapes = ${JSON.stringify(pcbShapes)};
const color = ${JSON.stringify(color)};
const keepMarkers = ${JSON.stringify(keepMarkers)};
const captureScreenshots = ${JSON.stringify(captureScreenshots)};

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

let schOk = false;
let schHighlighted = 0;
let schPngBase64 = null;
const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (pages && pages.length > 0) {
  const schTab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
  if (schTab) {
    await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);
    await eda.dmt_EditorControl.activateDocument(schTab);
    await eda.dmt_EditorControl.zoomToAllPrimitives(schTab);
    await eda.dmt_EditorControl.removeIndicatorMarkers(schTab);
    if (schShapes.length > 0) {
      schOk = await eda.dmt_EditorControl.generateIndicatorMarkers(schShapes, color, 3, false, schTab);
      if (schOk) schHighlighted = schShapes.length;
    } else {
      schOk = true;
    }
    await sleep(350);
    if (captureScreenshots) {
      const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(schTab);
      schPngBase64 = await blobToBase64(img);
    }
    if (!keepMarkers) {
      await eda.dmt_EditorControl.removeIndicatorMarkers(schTab);
    }
  }
}

let pcbOk = false;
let pcbHighlighted = 0;
let pcbPngBase64 = null;
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (pcbs && pcbs.length > 0) {
  const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
  if (pcbTab) {
    await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 60000);
    await eda.dmt_EditorControl.activateDocument(pcbTab);
    await eda.dmt_EditorControl.zoomToAllPrimitives(pcbTab);
    await eda.dmt_EditorControl.removeIndicatorMarkers(pcbTab);
    if (pcbShapes.length > 0) {
      pcbOk = await eda.dmt_EditorControl.generateIndicatorMarkers(pcbShapes, color, 8, false, pcbTab);
      if (pcbOk) pcbHighlighted = pcbShapes.length;
    } else {
      pcbOk = true;
    }
    await sleep(350);
    if (captureScreenshots) {
      const img = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTab);
      pcbPngBase64 = await blobToBase64(img);
    }
    if (!keepMarkers) {
      await eda.dmt_EditorControl.removeIndicatorMarkers(pcbTab);
    }
  }
}

return {
  schOk,
  schHighlighted,
  schPngBase64,
  pcbOk,
  pcbHighlighted,
  pcbPngBase64,
};
`;

    const invRes = runner.invoke<{
      schOk: boolean;
      schHighlighted: number;
      schPngBase64: string | null;
      pcbOk: boolean;
      pcbHighlighted: number;
      pcbPngBase64: string | null;
    }>(sid, remoteCode, options.timeoutMs ?? 90_000);

    if (!invRes.ok || !invRes.value) {
      throw new Error(`Visual audit capture failed: ${JSON.stringify(invRes.error)}`);
    }

    schHighlighted = invRes.value.schHighlighted;
    pcbHighlighted = invRes.value.pcbHighlighted;

    if (invRes.value.schPngBase64) {
      schematicPngPath = path.join(outDir, 'schematic_annotated.png');
      fs.writeFileSync(schematicPngPath, Buffer.from(invRes.value.schPngBase64, 'base64'));
    }
    if (invRes.value.pcbPngBase64) {
      pcbPngPath = path.join(outDir, 'pcb_annotated.png');
      fs.writeFileSync(pcbPngPath, Buffer.from(invRes.value.pcbPngBase64, 'base64'));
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
    },
  };
  const jsonPath = path.join(outDir, 'audit_report.json');
  fs.writeFileSync(jsonPath, JSON.stringify(jsonPayload, null, 2) + '\n', 'utf8');

  return {
    outDir,
    markdownPath,
    jsonPath,
    schematicPngPath,
    pcbPngPath,
    schematicMarkersHighlighted: schHighlighted,
    pcbMarkersHighlighted: pcbHighlighted,
  };
}
