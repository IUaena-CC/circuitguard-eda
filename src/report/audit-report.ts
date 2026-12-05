import type { AuditResult } from '../auditor/types.ts';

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
 * Generate an executable JLCEDA Pro JS snippet that highlights AuditResult markers
 * on the active Schematic or PCB canvas via `eda.dmt_EditorControl.generateIndicatorMarkers`.
 */
export function buildCanvasHighlightScript(
  result: AuditResult,
  domain: 'sch' | 'pcb',
): string {
  const markers: Array<Record<string, unknown>> = [];

  for (const f of result.findings) {
    if (f.severity === 'info') continue;
    const color = f.severity === 'critical' ? '#FF2D2D' : '#FF9900';
    if (domain === 'sch') {
      for (const m of f.schematicMarkers) {
        markers.push({
          type: 'circle',
          x: m.x,
          y: m.y,
          r: 25,
          color,
          lineWidth: 3,
          label: `${f.code}:${m.label}`,
        });
      }
    } else {
      for (const m of f.pcbMarkers) {
        markers.push({
          type: 'circle',
          x: m.xMil,
          y: m.yMil,
          r: 60,
          color,
          lineWidth: 6,
          label: `${f.code}:${m.label}`,
        });
      }
    }
  }

  return [
    `const markers = ${JSON.stringify(markers, null, 2)};`,
    'await eda.dmt_EditorControl.removeIndicatorMarkers();',
    'if (markers.length === 0) return { highlighted: 0, domain: ' + JSON.stringify(domain) + ' };',
    'const ok = await eda.dmt_EditorControl.generateIndicatorMarkers(markers, undefined, 60000, false);',
    'return { highlighted: markers.length, ok, domain: ' + JSON.stringify(domain) + ' };',
  ].join('\n');
}
