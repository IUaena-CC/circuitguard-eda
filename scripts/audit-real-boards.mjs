import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  auditProject,
  buildHardwareSemanticGraph,
  formatAuditReportHtml,
  renderPcbSvg,
} from '../src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const ASSETS_DIR = path.join(REPO_ROOT, 'docs', 'assets');
const REPORTS_DIR = path.join(REPO_ROOT, 'docs', 'reports');

const BOARDS = [
  {
    id: 'real_badge',
    name: 'prompt-badge-4layer (easyeda/using-easyeda-cli-to-design-pcb-with-ai)',
    repoUrl: 'https://github.com/easyeda/using-easyeda-cli-to-design-pcb-with-ai.git',
    subPath: 'board/rev3-4layer',
    format: 'eprj3',
    svgOut: path.join(ASSETS_DIR, 'real_badge_pcb.svg'),
    htmlOut: null,
    inspectDesignators: ['U5', 'U6', 'U2', 'U3'],
  },
  {
    id: 'real_esp32',
    name: 'esp32_s3_central_control (UnCrash-ORG/esp32_s3_central_control)',
    repoUrl: 'https://github.com/UnCrash-ORG/esp32_s3_central_control.git',
    subPath: 'lceda',
    format: 'eprj3',
    svgOut: path.join(ASSETS_DIR, 'real_esp32_pcb.svg'),
    htmlOut: null,
    inspectDesignators: ['U3', 'U4', 'U5', 'U6', 'U7'],
  },
  {
    id: 'real_usbhub',
    name: 'USB-Hub-2.0 (xunjra/USB-Hub-2.0)',
    repoUrl: 'https://github.com/xunjra/USB-Hub-2.0.git',
    subPath: '.',
    format: 'eprj3',
    svgOut: path.join(ASSETS_DIR, 'real_usbhub_pcb.svg'),
    htmlOut: path.join(REPORTS_DIR, 'usbhub_audit.html'),
    inspectDesignators: ['USBC1', 'U1', 'U2', 'R1', 'R2'],
  },
  {
    id: 'real_ra6e2',
    name: 'RA6E2-eprj3 (easyeda/easyeda-viewer)',
    repoUrl: 'https://github.com/easyeda/easyeda-viewer.git',
    subPath: 'samples/RA6E2-eprj3',
    format: 'eprj3',
    svgOut: null,
    htmlOut: null,
    inspectDesignators: ['U1'],
  },
  {
    id: 'real_esp32s31_epro2',
    name: 'Candis-ESP32S31.epro2 (easyeda/easyeda-viewer)',
    repoUrl: 'https://github.com/easyeda/easyeda-viewer.git',
    subPath: 'samples/ESP32S31-epro2/ESP32S31.epro2',
    format: 'epro2',
    cacheRepoKey: 'real_ra6e2',
    svgOut: path.join(ASSETS_DIR, 'real_esp32s31_epro2_pcb.svg'),
    htmlOut: null,
    inspectDesignators: ['U1', 'U2', 'U3'],
  },
  {
    id: 'real_ra6e2_epro2',
    name: 'RA6E2.epro2 (easyeda/easyeda-viewer)',
    repoUrl: 'https://github.com/easyeda/easyeda-viewer.git',
    subPath: 'samples/RA6E2-epro2/RA6E2.epro2',
    format: 'epro2',
    cacheRepoKey: 'real_ra6e2',
    svgOut: null,
    htmlOut: null,
    inspectDesignators: ['U1'],
  },
];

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
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const cacheRoot = path.join(os.tmpdir(), 'circuitguard-real-boards');
  fs.mkdirSync(cacheRoot, { recursive: true });

  const jsonMode = process.argv.includes('--json');
  const summaries = [];

  for (const board of BOARDS) {
    const repoKey = board.cacheRepoKey ?? board.id;
    const repoDir = path.join(cacheRoot, repoKey);
    if (!fs.existsSync(path.join(repoDir, '.git'))) {
      fs.rmSync(repoDir, { recursive: true, force: true });
      execFileSync('git', ['clone', '--depth', '1', board.repoUrl, repoDir], {
        stdio: 'pipe',
        timeout: 60000,
      });
    }

    const projectTarget = path.resolve(repoDir, board.subPath);
    const hsg = buildHardwareSemanticGraph(projectTarget);
    const result = auditProject(projectTarget);

    assert.ok(hsg.summary.componentCount > 0, `${board.id} parsed 0 components`);

    let svgBytes = 0;
    if (board.svgOut) {
      const svg = renderPcbSvg(hsg, result, {
        title: board.name,
        highlightDesignators: board.inspectDesignators,
      });
      fs.writeFileSync(board.svgOut, svg, 'utf8');
      svgBytes = Buffer.byteLength(svg, 'utf8');
    }

    let htmlBytes = 0;
    if (board.htmlOut) {
      const html = formatAuditReportHtml(result, {
        title: `${board.name} — CircuitGuard 工程审计报告`,
        highlightDesignators: board.inspectDesignators,
      });
      fs.writeFileSync(board.htmlOut, html, 'utf8');
      htmlBytes = Buffer.byteLength(html, 'utf8');
    }

    summaries.push({
      id: board.id,
      format: board.format,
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
      htmlOut: board.htmlOut ? path.relative(REPO_ROOT, board.htmlOut).replace(/\\/g, '/') : null,
      htmlBytes,
    });
  }

  if (jsonMode) {
    console.log(JSON.stringify(summaries, null, 2));
    return;
  }

  for (const s of summaries) {
    console.log(`\n=== ${s.name} [${s.format}] ===`);
    console.log(
      `Project: ${s.projectName} | build=${s.buildDurationMs}ms | audit=${s.auditDurationMs}ms | outline=${s.boardOutlineMm.join(', ') || 'inferred'} mm`,
    );
    console.log(
      `HSG: parts=${s.summary.componentCount}, nets=${s.summary.netCount}, schPins=${s.summary.schematicPinCount}, tracks=${s.summary.pcbTrackCount}, vias=${s.summary.pcbViaCount}, pours=${s.summary.pcbPourCount}`,
    );
    console.log(
      `Counts: critical=${s.counts.critical}, warning=${s.counts.warning}, info=${s.counts.info}${s.svgOut ? ` | SVG: ${s.svgOut} (${s.svgBytes} bytes)` : ''}${s.htmlOut ? ` | HTML: ${s.htmlOut} (${s.htmlBytes} bytes)` : ''}`,
    );
    for (const f of s.findings) {
      console.log(`  - [${f.severity.toUpperCase()}] ${f.id} ${f.code}: ${f.title} | comps=[${f.components.join(',')}] nets=[${f.nets.join(',')}]`);
      console.log(`    ${f.message}`);
    }
  }
}

main();
