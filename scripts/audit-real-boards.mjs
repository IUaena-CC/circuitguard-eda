import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditProject, buildHardwareSemanticGraph } from '../src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const ASSETS_DIR = path.join(REPO_ROOT, 'docs', 'assets');

const BOARDS = [
  {
    id: 'real_badge',
    name: 'prompt-badge-4layer (easyeda/using-easyeda-cli-to-design-pcb-with-ai)',
    repoUrl: 'https://github.com/easyeda/using-easyeda-cli-to-design-pcb-with-ai.git',
    subPath: 'board/rev3-4layer',
    svgOut: path.join(ASSETS_DIR, 'real_badge_pcb.svg'),
    inspectDesignators: ['U5', 'U6', 'U2', 'U3'],
  },
  {
    id: 'real_esp32',
    name: 'esp32_s3_central_control (UnCrash-ORG/esp32_s3_central_control)',
    repoUrl: 'https://github.com/UnCrash-ORG/esp32_s3_central_control.git',
    subPath: 'lceda',
    svgOut: path.join(ASSETS_DIR, 'real_esp32_pcb.svg'),
    inspectDesignators: ['U3', 'U4', 'U5', 'U6', 'U7'],
  },
  {
    id: 'real_usbhub',
    name: 'USB-Hub-2.0 (xunjra/USB-Hub-2.0)',
    repoUrl: 'https://github.com/xunjra/USB-Hub-2.0.git',
    subPath: '.',
    svgOut: path.join(ASSETS_DIR, 'real_usbhub_pcb.svg'),
    inspectDesignators: ['USBC1', 'U1', 'U2', 'R1', 'R2'],
  },
  {
    id: 'real_ra6e2',
    name: 'RA6E2-eprj3 (easyeda/easyeda-viewer)',
    repoUrl: 'https://github.com/easyeda/easyeda-viewer.git',
    subPath: 'samples/RA6E2-eprj3',
    svgOut: null,
    inspectDesignators: ['U1'],
  },
];

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function layerColor(layerId) {
  switch (layerId) {
    case 1:
      return '#f87171'; // Top copper
    case 2:
      return '#60a5fa'; // Bottom copper
    case 15:
      return '#facc15'; // Inner 1
    case 16:
      return '#34d399'; // Inner 2
    default:
      return '#a78bfa';
  }
}

function severityColor(sev) {
  if (sev === 'critical') return '#ff3b5c';
  if (sev === 'warning') return '#f59e0b';
  return '#38bdf8';
}

function computeBoardBounds(hsg) {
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
    return { minX: 0, minY: 0, maxX: 1000, maxY: 800, widthMm: 25.4, heightMm: 20.32 };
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
 * Render an interactive-grade dark-theme vector PCB SVG directly from HSG
 * geometry and CircuitGuard AuditResult findings (pure offline, deterministic).
 */
function renderBoardSvg(board, hsg, result) {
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

  const toX = (xMil) => (offsetX + (xMil - bounds.minX) * scale).toFixed(2);
  const toY = (yMil) => (offsetY + (bounds.maxY - yMil) * scale).toFixed(2);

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

  const trackChunks = [];
  for (const net of hsg.netList) {
    for (const t of net.tracks) {
      const sw = Math.max(0.7, Math.min(4.5, (t.widthMil || 8) * scale)).toFixed(2);
      trackChunks.push(
        `<line x1="${toX(t.startXMil)}" y1="${toY(t.startYMil)}" x2="${toX(t.endXMil)}" y2="${toY(t.endYMil)}" stroke="${layerColor(t.layerId)}" stroke-width="${sw}" stroke-linecap="round" stroke-opacity="0.52" />`,
      );
    }
  }

  const padChunks = [];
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

  const viaChunks = [];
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

  const inspectedLabels = [];
  const labelSet = new Set(board.inspectDesignators);
  for (const comp of hsg.components) {
    if (!comp.pcb || !labelSet.has(comp.designator)) continue;
    const cx = Number(toX(comp.pcb.xMil));
    const cy = Number(toY(comp.pcb.yMil));
    inspectedLabels.push(
      `<g>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.2" fill="#e2e8f0" opacity="0.85" />
        <text x="${(cx + 6).toFixed(1)}" y="${(cy - 6).toFixed(1)}" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="11" font-weight="600" fill="#e2e8f0" opacity="0.9">${escapeXml(comp.designator)}</text>
      </g>`,
    );
  }

  // Group PCB markers by severity so critical markers sit cleanly on top
  const markerChunks = [];
  const orderedFindings = [...result.findings].sort((a, b) => {
    const rank = { info: 0, warning: 1, critical: 2 };
    return rank[a.severity] - rank[b.severity];
  });

  for (const f of orderedFindings) {
    const col = severityColor(f.severity);
    const placedPts = [];
    for (const m of f.pcbMarkers) {
      const cx = Number(toX(m.xMil));
      const cy = Number(toY(m.yMil));
      if (placedPts.some((p) => Math.hypot(p.x - cx, p.y - cy) < 24)) continue;
      placedPts.push({ x: cx, y: cy });
      const r = f.severity === 'critical' ? 22 : f.severity === 'warning' ? 16 : 12;
      markerChunks.push(
        `<g>
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r + 8).toFixed(1)}" fill="${col}" fill-opacity="0.14" />
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="none" stroke="${col}" stroke-width="${f.severity === 'critical' ? 2.6 : 1.8}" />
          <rect x="${(cx + r - 2).toFixed(1)}" y="${(cy - r - 11).toFixed(1)}" width="${Math.max(88, (f.id.length + m.label.length + 3) * 6.8).toFixed(0)}" height="20" rx="4" fill="#09111f" fill-opacity="0.92" stroke="${col}" stroke-width="1.2" />
          <text x="${(cx + r + 4).toFixed(1)}" y="${(cy - r + 3).toFixed(1)}" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="11" font-weight="700" fill="${col}">${escapeXml(f.id)}: ${escapeXml(m.label)}</text>
        </g>`,
      );
      if (placedPts.length >= 4) break;
    }
  }

  const badgeCol =
    result.counts.critical > 0 ? '#ff3b5c' : result.counts.warning > 0 ? '#f59e0b' : '#22c55e';
  const statusText = `${result.counts.critical} CRITICAL · ${result.counts.warning} WARNING · ${result.counts.info} INFO`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasW} ${canvasH}" width="${canvasW}" height="${canvasH}">
  <defs>
    <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
      <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#16233a" stroke-width="1" />
    </pattern>
  </defs>
  <rect width="${canvasW}" height="${canvasH}" fill="#070d18" />
  <rect width="${canvasW}" height="${canvasH}" fill="url(#grid)" />

  <rect x="0" y="0" width="${canvasW}" height="${headerH}" fill="#0c1526" />
  <line x1="0" y1="${headerH}" x2="${canvasW}" y2="${headerH}" stroke="#1e293b" stroke-width="1.5" />
  <text x="28" y="27" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="17" font-weight="700" fill="#f8fafc">${escapeXml(board.name)}</text>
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

function inspectPins(hsg, designators) {
  const details = {};
  for (const des of designators) {
    const comp = hsg.componentsByDesignator[des];
    if (!comp) continue;
    details[des] = {
      mpn: comp.mpn,
      value: comp.value,
      lcscPart: comp.lcscPart,
      pins: (comp.schematic?.pins ?? []).map((p) => ({
        pinNumber: p.pinNumber,
        pinName: p.pinName,
        net: p.net,
        noConnect: p.noConnect,
      })),
    };
  }
  return details;
}

function main() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const cacheRoot = path.join(os.tmpdir(), 'circuitguard-real-boards');
  fs.mkdirSync(cacheRoot, { recursive: true });

  const jsonMode = process.argv.includes('--json');
  const summaries = [];

  for (const board of BOARDS) {
    const repoDir = path.join(cacheRoot, board.id);
    if (!fs.existsSync(path.join(repoDir, '.git'))) {
      fs.rmSync(repoDir, { recursive: true, force: true });
      execFileSync('git', ['clone', '--depth', '1', board.repoUrl, repoDir], {
        stdio: 'pipe',
        timeout: 60000,
      });
    }

    const projectDir = path.resolve(repoDir, board.subPath);
    const hsg = buildHardwareSemanticGraph(projectDir);
    const result = auditProject(projectDir);

    assert.ok(hsg.summary.componentCount > 0, `${board.id} parsed 0 components`);

    let svgBytes = 0;
    if (board.svgOut) {
      const svg = renderBoardSvg(board, hsg, result);
      fs.writeFileSync(board.svgOut, svg, 'utf8');
      svgBytes = Buffer.byteLength(svg, 'utf8');
    }

    summaries.push({
      id: board.id,
      name: board.name,
      projectName: hsg.projectName,
      buildDurationMs: Math.round(hsg.buildDurationMs * 100) / 100,
      auditDurationMs: Math.round(result.auditDurationMs * 100) / 100,
      summary: hsg.summary,
      boardOutlineMm: hsg.boardOutlines.map((o) => `${o.widthMm}x${o.heightMm}`),
      counts: result.counts,
      findings: result.findings.map((f) => ({
        id: f.id,
        code: f.code,
        severity: f.severity,
        title: f.title,
        components: f.components,
        nets: f.nets,
        message: f.message,
      })),
      inspected: inspectPins(hsg, board.inspectDesignators),
      svgOut: board.svgOut ? path.relative(REPO_ROOT, board.svgOut).replace(/\\/g, '/') : null,
      svgBytes,
    });
  }

  if (jsonMode) {
    console.log(JSON.stringify(summaries, null, 2));
    return;
  }

  for (const s of summaries) {
    console.log(`\n=== ${s.name} ===`);
    console.log(
      `Project: ${s.projectName} | build=${s.buildDurationMs}ms | audit=${s.auditDurationMs}ms | outline=${s.boardOutlineMm.join(', ') || 'inferred'} mm`,
    );
    console.log(
      `HSG: parts=${s.summary.componentCount}, nets=${s.summary.netCount}, schPins=${s.summary.schematicPinCount}, tracks=${s.summary.pcbTrackCount}, vias=${s.summary.pcbViaCount}, pours=${s.summary.pcbPourCount}`,
    );
    console.log(
      `Counts: critical=${s.counts.critical}, warning=${s.counts.warning}, info=${s.counts.info}${s.svgOut ? ` | SVG: ${s.svgOut} (${s.svgBytes} bytes)` : ''}`,
    );
    for (const f of s.findings) {
      console.log(`  - [${f.severity.toUpperCase()}] ${f.id} ${f.code}: ${f.title} | comps=[${f.components.join(',')}] nets=[${f.nets.join(',')}]`);
      console.log(`    ${f.message}`);
    }
    console.log('Inspected components:', JSON.stringify(s.inspected));
  }
}

main();
