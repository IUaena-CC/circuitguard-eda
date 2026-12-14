import type { AuditFinding, AuditResult } from '../auditor/types.ts';
import type { SupplyChainReport } from '../jlc-open/supply-chain.ts';
import type { HardwareSemanticGraph } from '../parser/types.ts';

export interface RenderPcbSvgOptions {
  title?: string;
  highlightDesignators?: string[];
}

export interface FormatAuditReportHtmlOptions {
  title?: string;
  highlightDesignators?: string[];
  schematicPngBase64?: string | null;
  pcbPngBase64?: string | null;
  supplyChain?: SupplyChainReport | null;
}

function escapeXml(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function layerColor(layerId: number): string {
  switch (layerId) {
    case 1:
      return '#f87171';
    case 2:
      return '#60a5fa';
    case 15:
      return '#facc15';
    case 16:
      return '#34d399';
    default:
      return '#a78bfa';
  }
}

function severityColor(sev: AuditFinding['severity']): string {
  if (sev === 'critical') return '#ff3b5c';
  if (sev === 'warning') return '#f59e0b';
  return '#38bdf8';
}

function computeBoardBounds(hsg: HardwareSemanticGraph): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  widthMm: number;
  heightMm: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const o of hsg.boardOutlines) {
    minX = Math.min(minX, o.minXMil);
    minY = Math.min(minY, o.minYMil);
    maxX = Math.max(maxX, o.maxXMil);
    maxY = Math.max(maxY, o.maxYMil);
  }
  for (const n of hsg.netList) {
    for (const t of n.tracks) {
      minX = Math.min(minX, t.startXMil, t.endXMil);
      minY = Math.min(minY, t.startYMil, t.endYMil);
      maxX = Math.max(maxX, t.startXMil, t.endXMil);
      maxY = Math.max(maxY, t.startYMil, t.endYMil);
    }
  }
  for (const c of hsg.components) {
    if (!c.pcb) continue;
    minX = Math.min(minX, c.pcb.xMil);
    minY = Math.min(minY, c.pcb.yMil);
    maxX = Math.max(maxX, c.pcb.xMil);
    maxY = Math.max(maxY, c.pcb.yMil);
    for (const p of c.pcb.pads) {
      minX = Math.min(minX, p.xMil);
      minY = Math.min(minY, p.yMil);
      maxX = Math.max(maxX, p.xMil);
      maxY = Math.max(maxY, p.yMil);
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 1000, maxY: 700, widthMm: 25.4, heightMm: 17.78 };
  }
  const padMil = 80;
  const o0 = hsg.boardOutlines[0];
  return {
    minX: minX - padMil,
    minY: minY - padMil,
    maxX: maxX + padMil,
    maxY: maxY + padMil,
    widthMm: o0 ? o0.widthMm : Math.round((maxX - minX) * 0.0254 * 100) / 100,
    heightMm: o0 ? o0.heightMm : Math.round((maxY - minY) * 0.0254 * 100) / 100,
  };
}

/**
 * Render a dark-theme vector PCB SVG directly from Hardware Semantic Graph geometry
 * and AuditResult finding markers (pure offline, zero runtime dependencies).
 */
export function renderPcbSvg(
  hsg: HardwareSemanticGraph,
  result: AuditResult,
  options: RenderPcbSvgOptions = {},
): string {
  const bounds = computeBoardBounds(hsg);
  const spanX = Math.max(100, bounds.maxX - bounds.minX);
  const spanY = Math.max(100, bounds.maxY - bounds.minY);
  const canvasW = 1120;
  const headerH = 62;
  const footerH = 42;
  const margin = 44;
  const drawW = canvasW - margin * 2;
  const scale = Math.min(drawW / spanX, 620 / spanY);
  const boardPxW = spanX * scale;
  const boardPxH = spanY * scale;
  const canvasH = Math.round(headerH + margin * 2 + boardPxH + footerH);
  const offsetX = (canvasW - boardPxW) / 2;
  const offsetY = headerH + margin;

  const toX = (xMil: number) => (offsetX + (xMil - bounds.minX) * scale).toFixed(2);
  const toY = (yMil: number) => (offsetY + (bounds.maxY - yMil) * scale).toFixed(2);

  const outlinesSvg =
    hsg.boardOutlines.length > 0
      ? hsg.boardOutlines
          .map((o) => {
            const x = Number(toX(o.minXMil));
            const y = Number(toY(o.maxYMil));
            const w = ((o.maxXMil - o.minXMil) * scale).toFixed(2);
            const h = ((o.maxYMil - o.minYMil) * scale).toFixed(2);
            return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="#0d1729" stroke="#94a3b8" stroke-width="1.6" stroke-opacity="0.75" />`;
          })
          .join('\n')
      : `<rect x="${offsetX.toFixed(2)}" y="${offsetY.toFixed(2)}" width="${boardPxW.toFixed(2)}" height="${boardPxH.toFixed(2)}" rx="8" fill="#0d1729" stroke="#64748b" stroke-width="1.4" stroke-dasharray="6 4" />`;

  const trackChunks: string[] = [];
  for (const net of hsg.netList) {
    for (const t of net.tracks) {
      const sw = Math.max(0.7, Math.min(4.5, (t.widthMil || 8) * scale)).toFixed(2);
      trackChunks.push(
        `<line x1="${toX(t.startXMil)}" y1="${toY(t.startYMil)}" x2="${toX(t.endXMil)}" y2="${toY(t.endYMil)}" stroke="${layerColor(t.layerId)}" stroke-width="${sw}" stroke-linecap="round" stroke-opacity="0.52" />`,
      );
    }
  }

  const padChunks: string[] = [];
  for (const comp of hsg.components) {
    if (!comp.pcb) continue;
    for (const p of comp.pcb.pads) {
      const pw = Math.max(1.8, Math.min(28, (p.widthMil || 20) * scale));
      const ph = Math.max(1.8, Math.min(28, (p.heightMil || 20) * scale));
      const cx = Number(toX(p.xMil));
      const cy = Number(toY(p.yMil));
      const color = p.plated ? '#eab308' : p.layerId === 2 ? '#38bdf8' : '#fbbf24';
      padChunks.push(
        `<rect x="${(cx - pw / 2).toFixed(2)}" y="${(cy - ph / 2).toFixed(2)}" width="${pw.toFixed(2)}" height="${ph.toFixed(2)}" rx="1.2" fill="${color}" fill-opacity="0.72" />`,
      );
    }
  }

  const viaChunks: string[] = [];
  for (const net of hsg.netList) {
    for (const v of net.vias) {
      const rOuter = Math.max(1.4, Math.min(6, ((v.viaDiameterMil || 20) / 2) * scale));
      const rInner = Math.max(0.6, rOuter * 0.45);
      const cx = toX(v.xMil);
      const cy = toY(v.yMil);
      viaChunks.push(
        `<circle cx="${cx}" cy="${cy}" r="${rOuter.toFixed(2)}" fill="#cbd5e1" fill-opacity="0.65" />` +
          `<circle cx="${cx}" cy="${cy}" r="${rInner.toFixed(2)}" fill="#09111f" />`,
      );
    }
  }

  const labelSet = new Set(options.highlightDesignators ?? []);
  if (labelSet.size === 0) {
    for (const f of result.findings) {
      for (const des of f.components) labelSet.add(des);
    }
  }
  const inspectedLabels: string[] = [];
  for (const comp of hsg.components) {
    if (!comp.pcb || !labelSet.has(comp.designator)) continue;
    const cx = Number(toX(comp.pcb.xMil));
    const cy = Number(toY(comp.pcb.yMil));
    inspectedLabels.push(
      `<g><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.2" fill="#e2e8f0" opacity="0.85" /><text x="${(cx + 6).toFixed(1)}" y="${(cy - 6).toFixed(1)}" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="11" font-weight="600" fill="#e2e8f0" opacity="0.9">${escapeXml(comp.designator)}</text></g>`,
    );
  }

  const markerChunks: string[] = [];
  const orderedFindings = [...result.findings].sort((a, b) => {
    const rank = { info: 0, warning: 1, critical: 2 };
    return rank[a.severity] - rank[b.severity];
  });

  for (const f of orderedFindings) {
    const col = severityColor(f.severity);
    const placedPts: Array<{ x: number; y: number }> = [];
    for (const m of f.pcbMarkers) {
      const cx = Number(toX(m.xMil));
      const cy = Number(toY(m.yMil));
      if (placedPts.some((p) => Math.hypot(p.x - cx, p.y - cy) < 24)) continue;
      placedPts.push({ x: cx, y: cy });
      const r = f.severity === 'critical' ? 22 : f.severity === 'warning' ? 16 : 12;
      const boxW = Math.max(88, (f.id.length + m.label.length + 3) * 6.8);
      markerChunks.push(
        `<g>
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r + 8).toFixed(1)}" fill="${col}" fill-opacity="0.14" />
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="none" stroke="${col}" stroke-width="${f.severity === 'critical' ? 2.6 : 1.8}" />
          <rect x="${(cx + r - 2).toFixed(1)}" y="${(cy - r - 11).toFixed(1)}" width="${boxW.toFixed(0)}" height="20" rx="4" fill="#09111f" fill-opacity="0.92" stroke="${col}" stroke-width="1.2" />
          <text x="${(cx + r + 4).toFixed(1)}" y="${(cy - r + 3).toFixed(1)}" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="11" font-weight="700" fill="${col}">${escapeXml(f.id)}: ${escapeXml(m.label)}</text>
        </g>`,
      );
      if (placedPts.length >= 4) break;
    }
  }

  const badgeCol =
    result.counts.critical > 0 ? '#ff3b5c' : result.counts.warning > 0 ? '#f59e0b' : '#22c55e';
  const statusText = `${result.counts.critical} CRITICAL · ${result.counts.warning} WARNING · ${result.counts.info} INFO`;
  const heading = options.title ?? result.projectName;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasW} ${canvasH}" width="${canvasW}" height="${canvasH}">
  <defs>
    <pattern id="cg-grid" width="24" height="24" patternUnits="userSpaceOnUse">
      <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#16233a" stroke-width="1" />
    </pattern>
  </defs>
  <rect width="${canvasW}" height="${canvasH}" fill="#070d18" />
  <rect width="${canvasW}" height="${canvasH}" fill="url(#cg-grid)" />
  <rect x="0" y="0" width="${canvasW}" height="${headerH}" fill="#0c1526" />
  <line x1="0" y1="${headerH}" x2="${canvasW}" y2="${headerH}" stroke="#1e293b" stroke-width="1.5" />
  <text x="28" y="27" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="17" font-weight="700" fill="#f8fafc">${escapeXml(heading)}</text>
  <text x="28" y="48" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="12" fill="#94a3b8">${hsg.summary.componentCount} parts · ${hsg.summary.netCount} nets · ${hsg.summary.pcbTrackCount} tracks · ${hsg.summary.pcbViaCount} vias · ${bounds.widthMm}×${bounds.heightMm} mm · audited in ${result.auditDurationMs.toFixed(1)} ms</text>
  <rect x="${canvasW - 292}" y="15" width="264" height="30" rx="6" fill="#09111f" stroke="${badgeCol}" stroke-width="1.5" />
  <text x="${canvasW - 160}" y="35" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="12" font-weight="700" fill="${badgeCol}">${escapeXml(statusText)}</text>
  <g id="board-outline">${outlinesSvg}</g>
  <g id="tracks">${trackChunks.join('\n')}</g>
  <g id="pads">${padChunks.join('\n')}</g>
  <g id="vias">${viaChunks.join('\n')}</g>
  <g id="designators">${inspectedLabels.join('\n')}</g>
  <g id="findings">${markerChunks.join('\n')}</g>
  <line x1="0" y1="${canvasH - footerH}" x2="${canvasW}" y2="${canvasH - footerH}" stroke="#1e293b" stroke-width="1.2" />
  <circle cx="34" cy="${canvasH - 21}" r="5" fill="#f87171" />
  <text x="45" y="${canvasH - 17}" font-family="ui-monospace, monospace" font-size="11" fill="#cbd5e1">Top Copper</text>
  <circle cx="136" cy="${canvasH - 21}" r="5" fill="#60a5fa" />
  <text x="147" y="${canvasH - 17}" font-family="ui-monospace, monospace" font-size="11" fill="#cbd5e1">Bottom Copper</text>
  <circle cx="262" cy="${canvasH - 21}" r="5" fill="#eab308" />
  <text x="273" y="${canvasH - 17}" font-family="ui-monospace, monospace" font-size="11" fill="#cbd5e1">Pads</text>
  <circle cx="332" cy="${canvasH - 21}" r="6" fill="none" stroke="#ff3b5c" stroke-width="2" />
  <text x="344" y="${canvasH - 17}" font-family="ui-monospace, monospace" font-size="11" fill="#fca5a5">Critical Finding</text>
  <circle cx="478" cy="${canvasH - 21}" r="6" fill="none" stroke="#38bdf8" stroke-width="2" />
  <text x="490" y="${canvasH - 17}" font-family="ui-monospace, monospace" font-size="11" fill="#bae6fd">Info / Unknown Part</text>
  <text x="${canvasW - 28}" y="${canvasH - 17}" text-anchor="end" font-family="ui-monospace, monospace" font-size="11" fill="#64748b">Rendered offline from HSG by CircuitGuard</text>
</svg>
`;
}

/**
 * Render a standalone, zero-CDN, interactive single-file HTML5 engineering audit report
 * embedding vector PCB geometry, inferred supply rails, unknown-spec guardrails, and
 * severity/keyword client-side filters.
 */
export function formatAuditReportHtml(
  result: AuditResult,
  options: FormatAuditReportHtmlOptions = {},
): string {
  const title = options.title ?? `CircuitGuard 工程审查报告 — ${result.projectName}`;
  const svgMarkup = renderPcbSvg(result.hsg, result, {
    title: result.projectName,
    highlightDesignators: options.highlightDesignators,
  }).replace(/<\?xml[^>]*\?>\s*/i, '');

  const supplyRails = Object.values(result.rails).filter((r) => r.isSupplyRail);
  const unknownComps = result.enrichedComponents.filter((c) => c.specStatus === 'UNKNOWN');

  const findingsHtml =
    result.findings.length === 0
      ? `<div class="empty-ok">未检出 Critical / Warning / Info 级电气与版图违例（Zero Findings）。</div>`
      : result.findings
          .map((f) => {
            const searchBlob = escapeXml(
              `${f.id} ${f.code} ${f.severity} ${f.title} ${f.components.join(' ')} ${f.nets.join(' ')} ${f.message}`.toLowerCase(),
            );
            return `
          <article class="finding-card sev-${f.severity}" data-sev="${f.severity}" data-search="${searchBlob}">
            <div class="finding-head">
              <div>
                <span class="sev-badge ${f.severity}">${f.severity.toUpperCase()}</span>
                <span class="finding-id">${escapeXml(f.id)}</span>
                <code class="finding-code">${escapeXml(f.code)}</code>
              </div>
              <span class="meta-chip">${escapeXml(f.category)} · autoFix=${f.autoFixable ? 'true' : 'false'}</span>
            </div>
            <h3>${escapeXml(f.title)}</h3>
            <p class="finding-msg">${escapeXml(f.message)}</p>
            ${f.mathEvidence ? `<div class="math-box"><strong>量化证据</strong><code>${escapeXml(f.mathEvidence)}</code></div>` : ''}
            <div class="tag-row">
              ${f.components.map((c) => `<span class="chip comp">${escapeXml(c)}</span>`).join('')}
              ${f.nets.map((n) => `<span class="chip net">${escapeXml(n)}</span>`).join('')}
            </div>
            <div class="rem-box"><strong>修复建议：</strong>${escapeXml(f.remediation.summary)}</div>
          </article>`;
          })
          .join('\n');

  const railsRows = supplyRails
    .map(
      (r) => `<tr>
        <td><code>${escapeXml(r.net)}</code></td>
        <td><strong>${r.voltageV !== null ? `${r.voltageV} V` : 'UNKNOWN'}</strong></td>
        <td>${r.estimatedCurrentA !== null ? `${r.estimatedCurrentA} A` : '-'}</td>
        <td>${escapeXml(r.sourceDescription)}</td>
      </tr>`,
    )
    .join('\n');

  const unknownRows = unknownComps
    .map(
      (c) => `<tr>
        <td><code>${escapeXml(c.designator)}</code></td>
        <td>${escapeXml(c.mpn ?? '-')}</td>
        <td>${escapeXml(c.lcscPart ?? '-')}</td>
        <td><span class="sev-badge info">${escapeXml(c.specStatus)} (${escapeXml(c.confidence)})</span></td>
      </tr>`,
    )
    .join('\n');

  const screenshotBlocks: string[] = [];
  if (options.schematicPngBase64) {
    screenshotBlocks.push(
      `<div class="shot-card"><h4>JLCEDA 原理图原位高亮截图</h4><img src="data:image/png;base64,${options.schematicPngBase64}" alt="Schematic Highlight" /></div>`,
    );
  }
  if (options.pcbPngBase64) {
    screenshotBlocks.push(
      `<div class="shot-card"><h4>JLCEDA PCB 原位高亮截图</h4><img src="data:image/png;base64,${options.pcbPngBase64}" alt="PCB Highlight" /></div>`,
    );
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeXml(title)}</title>
  <style>
    :root {
      --bg: #070d18;
      --card: #0d1729;
      --border: #1e293b;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --crit: #ff3b5c;
      --warn: #f59e0b;
      --info: #38bdf8;
      --ok: #22c55e;
      --mono: ui-monospace, SFMono-Regular, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px 20px 60px; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; line-height: 1.55; }
    .wrap { max-width: 1180px; margin: 0 auto; }
    header { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 22px 24px; margin-bottom: 18px; }
    .kicker { font-family: var(--mono); font-size: 12px; color: var(--info); letter-spacing: 0.04em; text-transform: uppercase; }
    h1 { margin: 6px 0 10px; font-size: 24px; color: #f8fafc; }
    .sub { color: var(--muted); font-size: 13.5px; word-break: break-all; }
    .kpi-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-top: 18px; }
    .kpi { background: #09111f; border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; }
    .kpi strong { display: block; font-size: 22px; font-family: var(--mono); }
    .kpi span { font-size: 12px; color: var(--muted); }
    .panel { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 20px; margin-bottom: 18px; }
    h2 { margin: 0 0 14px; font-size: 18px; color: #f8fafc; display: flex; justify-content: space-between; align-items: center; }
    .svg-box { width: 100%; overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; background: #060b14; }
    .svg-box svg { display: block; width: 100%; height: auto; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
    .filter-btn { background: #09111f; color: var(--muted); border: 1px solid var(--border); padding: 6px 12px; border-radius: 999px; cursor: pointer; font-size: 12.5px; font-weight: 600; }
    .filter-btn.active { color: #f8fafc; border-color: var(--info); background: rgba(56, 189, 248, 0.14); }
    .search-input { margin-left: auto; min-width: 240px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border); background: #09111f; color: var(--text); font-size: 13px; }
    .finding-card { background: #09111f; border: 1px solid var(--border); border-left: 4px solid var(--info); border-radius: 10px; padding: 14px 16px; margin-bottom: 12px; }
    .finding-card.sev-critical { border-left-color: var(--crit); }
    .finding-card.sev-warning { border-left-color: var(--warn); }
    .finding-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; align-items: center; margin-bottom: 6px; }
    .sev-badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-family: var(--mono); font-size: 11px; font-weight: 700; }
    .sev-badge.critical { background: rgba(255, 59, 92, 0.18); color: #fda4af; border: 1px solid rgba(255, 59, 92, 0.4); }
    .sev-badge.warning { background: rgba(245, 158, 11, 0.18); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.4); }
    .sev-badge.info { background: rgba(56, 189, 248, 0.16); color: #bae6fd; border: 1px solid rgba(56, 189, 248, 0.4); }
    .finding-id { font-family: var(--mono); font-weight: 700; margin: 0 6px; color: #f8fafc; }
    .finding-code { font-family: var(--mono); color: #cbd5e1; background: #132038; padding: 2px 7px; border-radius: 4px; font-size: 12px; }
    .meta-chip { font-family: var(--mono); font-size: 11.5px; color: var(--muted); }
    .finding-card h3 { margin: 4px 0 6px; font-size: 15.5px; color: #f8fafc; }
    .finding-msg { margin: 0 0 8px; font-size: 13.5px; color: #cbd5e1; }
    .math-box { background: #0c172b; border: 1px solid #1e293b; border-radius: 6px; padding: 6px 10px; font-size: 12.5px; margin-bottom: 8px; }
    .math-box strong { color: var(--warn); margin-right: 8px; }
    .math-box code { font-family: var(--mono); color: #fef08a; }
    .tag-row { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
    .chip { font-family: var(--mono); font-size: 11.5px; padding: 2px 8px; border-radius: 4px; }
    .chip.comp { background: rgba(34, 197, 94, 0.12); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.3); }
    .chip.net { background: rgba(167, 139, 250, 0.14); color: #ddd6fe; border: 1px solid rgba(167, 139, 250, 0.3); }
    .rem-box { font-size: 13px; color: #cbd5e1; border-top: 1px dashed #1e293b; padding-top: 7px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; }
    code { font-family: var(--mono); }
    .shots-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; margin-top: 14px; }
    .shot-card { background: #09111f; border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
    .shot-card h4 { margin: 0 0 8px; font-size: 13.5px; color: #cbd5e1; }
    .shot-card img { width: 100%; border-radius: 6px; border: 1px solid var(--border); }
    .empty-ok { padding: 16px; border-radius: 10px; background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.35); color: #86efac; font-weight: 600; }
    footer { text-align: center; color: var(--muted); font-size: 12px; margin-top: 26px; font-family: var(--mono); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="kicker">CircuitGuard · Offline Single-File Engineering Audit Report</div>
      <h1>${escapeXml(result.projectName)}</h1>
      <div class="sub">器件数 ${result.hsg.summary.componentCount} · 网络数 ${result.hsg.summary.netCount} · 走线 ${result.hsg.summary.pcbTrackCount} · 过孔 ${result.hsg.summary.pcbViaCount} · 铺铜 ${result.hsg.summary.pcbPourCount}</div>
      <div class="kpi-row">
        <div class="kpi"><strong style="color:var(--crit)">${result.counts.critical}</strong><span>Critical 致命问题</span></div>
        <div class="kpi"><strong style="color:var(--warn)">${result.counts.warning}</strong><span>Warning 警告问题</span></div>
        <div class="kpi"><strong style="color:var(--info)">${result.counts.info}</strong><span>Info / 防幻觉降级</span></div>
        <div class="kpi"><strong>${result.hsg.buildDurationMs.toFixed(1)} ms</strong><span>HSG 语义图构建</span></div>
        <div class="kpi"><strong>${result.auditDurationMs.toFixed(1)} ms</strong><span>15 条确定性规则审计</span></div>
        ${
          result.pcbCraftsmanship
            ? `<div class="kpi"><strong style="color:${result.pcbCraftsmanship.metrics.grade === 'A' ? 'var(--ok)' : result.pcbCraftsmanship.metrics.grade === 'B' ? 'var(--info)' : 'var(--warn)'}">Grade ${result.pcbCraftsmanship.metrics.grade} (${result.pcbCraftsmanship.metrics.craftScore})</strong><span>PCB 几何工艺评分</span></div>`
            : ''
        }
      </div>
    </header>

    <section class="panel">
      <h2>一、PCB 物理定位高亮视图 <span class="meta-chip">Vector SVG (Rendered Offline from HSG)</span></h2>
      <div class="svg-box">${svgMarkup}</div>
      ${screenshotBlocks.length > 0 ? `<div class="shots-grid">${screenshotBlocks.join('\n')}</div>` : ''}
    </section>

    <section class="panel">
      <h2>二、检出问题与量化整改建议</h2>
      <div class="toolbar">
        <button class="filter-btn active" data-filter="all">全部 (${result.findings.length})</button>
        <button class="filter-btn" data-filter="critical">Critical (${result.counts.critical})</button>
        <button class="filter-btn" data-filter="warning">Warning (${result.counts.warning})</button>
        <button class="filter-btn" data-filter="info">Info (${result.counts.info})</button>
        <input id="cg-search" class="search-input" type="search" placeholder="过滤规则码 / 位号 / 网络名..." />
      </div>
      <div id="cg-findings">${findingsHtml}</div>
    </section>

    ${
      supplyRails.length > 0
        ? `<section class="panel">
            <h2>三、推导电源轨与串接器件透传链路 <span class="meta-chip">含 0Ω / 磁珠 / 保险丝 / P-MOS 透传</span></h2>
            <table>
              <thead><tr><th>网络名</th><th>额定电压</th><th>估算电流</th><th>推导来源</th></tr></thead>
              <tbody>${railsRows}</tbody>
            </table>
          </section>`
        : ''
    }

    ${
      unknownComps.length > 0
        ? `<section class="panel">
            <h2>四、防幻觉降级器件边界清单 <span class="meta-chip">${unknownComps.length} 项强制标记 UNKNOWN</span></h2>
            <table>
              <thead><tr><th>位号</th><th>型号 / MPN</th><th>LCSC 料号</th><th>状态</th></tr></thead>
              <tbody>${unknownRows}</tbody>
            </table>
          </section>`
        : ''
    }

    ${
      options.supplyChain
        ? (() => {
            const sc = options.supplyChain;
            const pcbPrice = sc.pcbQuote?.internetPayTotalMoney;
            const bomRows = sc.bomSummary.items
              .map((item) => {
                const stColor =
                  item.stockStatus === 'in_stock'
                    ? '#4ade80'
                    : item.stockStatus === 'low_stock'
                      ? '#fbbf24'
                      : '#ff3b5c';
                return `<tr>
                  <td><code>${escapeXml(item.lcscPart)}</code></td>
                  <td>${escapeXml(item.designators.join(', '))}</td>
                  <td>${item.totalRequiredQty}</td>
                  <td style="color:${stColor};font-weight:700;">${item.stockNum ?? 'N/A'} (${escapeXml(item.stockStatus)})</td>
                  <td>${item.unitPriceCny !== null ? `¥${item.unitPriceCny.toFixed(4)}` : '—'}</td>
                  <td>${escapeXml(item.componentSpecification ?? '—')}</td>
                </tr>`;
              })
              .join('\n');
            return `<section class="panel">
              <h2>五、嘉立创开放平台供应链与打样实时估价 <span class="meta-chip">open.jlc.com · ${sc.pcbTechnical.stencilLength}×${sc.pcbTechnical.stencilWidth} cm · ${sc.pcbTechnical.stencilLayer} 层 · ${sc.boardQty} 片</span></h2>
              <div class="kpi-row" style="margin-bottom:16px;">
                <div class="kpi"><strong style="color:#38bdf8">${pcbPrice !== null && pcbPrice !== undefined ? `¥${Number(pcbPrice).toFixed(2)}` : '—'}</strong><span>PCB 实付预估 (${sc.boardQty} 片)</span></div>
                <div class="kpi"><strong style="color:#4ade80">${sc.bomSummary.estimatedBomUnitPriceCny !== null ? `¥${sc.bomSummary.estimatedBomUnitPriceCny.toFixed(2)}` : '—'}</strong><span>单板 BOM 物料预估</span></div>
                <div class="kpi"><strong style="color:${sc.bomSummary.outOfStock.length > 0 ? 'var(--crit)' : '#4ade80'}">${sc.bomSummary.outOfStock.length}</strong><span>缺货 / 库存不足料号</span></div>
                <div class="kpi"><strong style="color:${sc.bomSummary.missingLcscDesignators.length > 0 ? 'var(--warn)' : '#4ade80'}">${sc.bomSummary.missingLcscDesignators.length}</strong><span>缺失立创编号器件</span></div>
              </div>
              ${
                sc.bomSummary.items.length > 0
                  ? `<table>
                      <thead><tr><th>LCSC 料号</th><th>位号</th><th>需求总量</th><th>SMT 库存状态</th><th>阶梯单价</th><th>封装</th></tr></thead>
                      <tbody>${bomRows}</tbody>
                    </table>`
                  : ''
              }
            </section>`;
          })()
        : ''
    }

    <footer>Generated by CircuitGuard-EDA · Self-contained single-file HTML report (zero external CDN requests)</footer>
  </div>

  <script>
    (function () {
      var activeFilter = 'all';
      var query = '';
      var buttons = document.querySelectorAll('.filter-btn');
      var cards = document.querySelectorAll('.finding-card');
      var search = document.getElementById('cg-search');

      function apply() {
        cards.forEach(function (card) {
          var sevOk = activeFilter === 'all' || card.getAttribute('data-sev') === activeFilter;
          var txt = card.getAttribute('data-search') || '';
          var queryOk = !query || txt.indexOf(query) !== -1;
          card.style.display = sevOk && queryOk ? '' : 'none';
        });
      }

      buttons.forEach(function (btn) {
        btn.addEventListener('click', function () {
          activeFilter = btn.getAttribute('data-filter') || 'all';
          buttons.forEach(function (b) { b.classList.remove('active'); });
          btn.classList.add('active');
          apply();
        });
      });

      if (search) {
        search.addEventListener('input', function () {
          query = (search.value || '').trim().toLowerCase();
          apply();
        });
      }
    })();
  </script>
</body>
</html>
`;
}
