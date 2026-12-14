import fs from 'node:fs';
import path from 'node:path';
import { buildHardwareSemanticGraph } from '../parser/hsg-builder.ts';
import type { HardwareSemanticGraph } from '../parser/types.ts';
import { readZipEntries } from '../parser/zip-reader.ts';

export interface GerberCheckItem {
  name: string;
  passed: boolean;
  expected: string;
  actual: string;
  detail: string;
}

export interface GerberGateReport {
  passed: boolean;
  projectName: string;
  gerberSource: string;
  outlineToleranceMm: number;
  checks: GerberCheckItem[];
  gerberSummary: {
    fileCount: number;
    classifiedFiles: Record<string, string[]>;
    outlineWidthMm: number | null;
    outlineHeightMm: number | null;
    totalDrillHits: number;
    pthDrillHits: number;
    npthDrillHits: number;
    drillToolsMm: number[];
  };
  hsgSummary: {
    outlineWidthMm: number | null;
    outlineHeightMm: number | null;
    viaCount: number;
    thruHolePadCount: number;
    expectedPthHoleCount: number;
    componentCount: number;
  };
  warnings: string[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function loadGerberFiles(gerberZipOrDir: string): Map<string, Buffer> {
  const abs = path.resolve(gerberZipOrDir);
  if (!fs.existsSync(abs)) {
    throw new Error(`Gerber source does not exist: ${abs}`);
  }
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    return readZipEntries(abs);
  }
  const files = new Map<string, Buffer>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.set(path.relative(abs, full).replace(/\\/g, '/'), fs.readFileSync(full));
    }
  };
  walk(abs);
  return files;
}

function classifyGerberFile(relPath: string, preview: string): string | null {
  const base = path.basename(relPath).toLowerCase();
  const ext = path.extname(base).slice(1);

  if (ext === 'drl' || ext === 'xln' || (ext === 'txt' && /(?:^|\r?\n)\s*M48\b/i.test(preview))) {
    if (base.includes('npth') || base.includes('non_plated')) return 'drill_npth';
    return 'drill_pth';
  }
  if (ext === 'gko' || ext === 'gm1' || base.includes('outline') || base.includes('boardoutline')) {
    return 'outline';
  }
  if (ext === 'gtl' || base.includes('toplayer') || base.includes('f_cu')) return 'top_copper';
  if (ext === 'gbl' || base.includes('bottomlayer') || base.includes('b_cu')) return 'bottom_copper';
  if (/^g[1-9]\d?$/.test(ext) || /^gl\d+$/.test(ext) || base.includes('inner')) return 'inner_copper';
  if (ext === 'gts' || base.includes('topsoldermask')) return 'top_mask';
  if (ext === 'gbs' || base.includes('bottomsoldermask')) return 'bottom_mask';
  if (ext === 'gto' || base.includes('topsilk')) return 'top_silk';
  if (ext === 'gbo' || base.includes('bottomsilk')) return 'bottom_silk';
  return null;
}

function parseGerberExtentsMm(text: string): { widthMm: number | null; heightMm: number | null; pointCount: number } {
  let unitFactor = 1.0; // mm default
  if (/%MOIN\*%/i.test(text)) unitFactor = 25.4;
  else if (/%MOMM\*%/i.test(text)) unitFactor = 1.0;

  let xDec = 5;
  let yDec = 5;
  const fsMatch = text.match(/%FS[LT][AI]X(\d)(\d)Y(\d)(\d)\*%/i);
  if (fsMatch) {
    xDec = Number(fsMatch[2]);
    yDec = Number(fsMatch[4]);
  }
  const scaleX = 10 ** xDec;
  const scaleY = 10 ** yDec;

  let curX: number | null = null;
  let curY: number | null = null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let pointCount = 0;

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%') || line.startsWith('G04')) continue;
    const m = line.match(/^(?:X([+-]?\d+))?(?:Y([+-]?\d+))?(?:I[+-]?\d+)?(?:J[+-]?\d+)?(?:D0?([123]))?\*$/i);
    if (!m) continue;
    if (m[1] === undefined && m[2] === undefined) continue;
    if (m[1] !== undefined) curX = (Number(m[1]) / scaleX) * unitFactor;
    if (m[2] !== undefined) curY = (Number(m[2]) / scaleY) * unitFactor;
    const dCode = m[3] ? Number(m[3]) : null;
    if (curX !== null && curY !== null && (dCode === 1 || dCode === 2 || dCode === null)) {
      if (curX < minX) minX = curX;
      if (curX > maxX) maxX = curX;
      if (curY < minY) minY = curY;
      if (curY > maxY) maxY = curY;
      pointCount++;
    }
  }

  if (pointCount < 2 || !Number.isFinite(minX)) {
    return { widthMm: null, heightMm: null, pointCount };
  }
  return {
    widthMm: round2(maxX - minX),
    heightMm: round2(maxY - minY),
    pointCount,
  };
}

function parseExcellonDrill(text: string): { hits: number; toolsMm: number[] } {
  let isMetric = !/\bINCH\b/i.test(text);
  if (/\bMETRIC\b/i.test(text)) isMetric = true;

  const tools = new Map<string, number>();
  let inHeader = false;
  let activeTool: string | null = null;
  let hits = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (line === 'M48') {
      inHeader = true;
      continue;
    }
    if (line === '%' || line === 'M95') {
      inHeader = false;
      continue;
    }
    if (/\bMETRIC\b/i.test(line)) {
      isMetric = true;
      continue;
    }
    if (/\bINCH\b/i.test(line)) {
      isMetric = false;
      continue;
    }

    const toolDef = line.match(/^(T\d+)C(\d+(?:\.\d+)?)/i);
    if (toolDef) {
      const val = Number(toolDef[2]);
      tools.set(toolDef[1].toUpperCase(), round2(isMetric ? val : val * 25.4));
      continue;
    }
    if (!inHeader) {
      const sel = line.match(/^(T\d+)$/i);
      if (sel) {
        activeTool = sel[1].toUpperCase();
        continue;
      }
      if (/^X[+-]?\d+(?:\.\d+)?Y[+-]?\d+(?:\.\d+)?/i.test(line)) {
        if (activeTool !== 'T0' && activeTool !== 'T00') {
          hits++;
        }
      }
    }
  }

  return {
    hits,
    toolsMm: Array.from(new Set(tools.values())).sort((a, b) => a - b),
  };
}

/**
 * Verify exported Gerber/Excellon fabrication files against the native `.eprj3`/`.epro2` HSG
 * (fabrication file completeness, board outline dimensions, and PTH drill hole count).
 */
export function runGerberConsistencyGate(
  projectOrHsg: string | HardwareSemanticGraph,
  gerberZipOrDir: string,
  options?: { outlineToleranceMm?: number },
): GerberGateReport {
  const hsg =
    typeof projectOrHsg === 'string' ? buildHardwareSemanticGraph(projectOrHsg) : projectOrHsg;
  const tolMm = options?.outlineToleranceMm ?? 0.5;
  const rawFiles = loadGerberFiles(gerberZipOrDir);

  const classifiedFiles: Record<string, string[]> = {};
  let outlineWidthMm: number | null = null;
  let outlineHeightMm: number | null = null;
  let pthDrillHits = 0;
  let npthDrillHits = 0;
  const drillToolSet = new Set<number>();
  const warnings: string[] = [];

  for (const [relPath, buf] of rawFiles.entries()) {
    const preview = buf.subarray(0, 1024).toString('utf8');
    const kind = classifyGerberFile(relPath, preview);
    if (!kind) continue;
    classifiedFiles[kind] = classifiedFiles[kind] ?? [];
    classifiedFiles[kind].push(relPath);

    if (kind === 'outline' && outlineWidthMm === null) {
      const ext = parseGerberExtentsMm(buf.toString('utf8'));
      outlineWidthMm = ext.widthMm;
      outlineHeightMm = ext.heightMm;
    } else if (kind === 'drill_pth' || kind === 'drill_npth') {
      const parsed = parseExcellonDrill(buf.toString('utf8'));
      if (kind === 'drill_pth') pthDrillHits += parsed.hits;
      else npthDrillHits += parsed.hits;
      for (const d of parsed.toolsMm) drillToolSet.add(d);
    }
  }

  const totalDrillHits = pthDrillHits + npthDrillHits;
  const hsgOutline = hsg.boardOutlines[0] ?? null;
  const hsgW = hsgOutline ? round2(hsgOutline.widthMm) : null;
  const hsgH = hsgOutline ? round2(hsgOutline.heightMm) : null;

  let thruHolePadCount = 0;
  for (const comp of hsg.components) {
    if (!comp.pcb) continue;
    for (const pad of comp.pcb.pads) {
      if (pad.layerId === 11 && pad.plated) thruHolePadCount++;
    }
  }
  const viaCount = hsg.summary.pcbViaCount;
  const expectedPthHoleCount = viaCount + thruHolePadCount;

  const checks: GerberCheckItem[] = [];

  const requiredKinds = ['outline', 'top_copper', 'bottom_copper', 'top_mask', 'bottom_mask', 'drill_pth'];
  const missingKinds = requiredKinds.filter((k) => !classifiedFiles[k] || classifiedFiles[k].length === 0);
  checks.push({
    name: 'fabrication_layers',
    passed: missingKinds.length === 0,
    expected: requiredKinds.join(', '),
    actual: missingKinds.length === 0 ? 'All required layers & PTH drill present' : `Missing: ${missingKinds.join(', ')}`,
    detail:
      missingKinds.length === 0
        ? `识别到 ${rawFiles.size} 个归档文件，外形/双面铜箔/阻焊/PTH 钻孔齐备`
        : `缺少制造必需图层: ${missingKinds.join(', ')}`,
  });

  if (hsgW !== null && hsgH !== null && outlineWidthMm !== null && outlineHeightMm !== null) {
    const dw = round2(Math.abs(outlineWidthMm - hsgW));
    const dh = round2(Math.abs(outlineHeightMm - hsgH));
    const outlineOk = dw <= tolMm && dh <= tolMm;
    checks.push({
      name: 'board_outline_dimensions',
      passed: outlineOk,
      expected: `${hsgW} x ${hsgH} mm (±${tolMm}mm)`,
      actual: `${outlineWidthMm} x ${outlineHeightMm} mm`,
      detail: outlineOk
        ? `Gerber 板框尺寸与原生工程一致 (ΔW=${dw}mm, ΔH=${dh}mm)`
        : `Gerber 板框尺寸与原生工程存在偏差 (ΔW=${dw}mm, ΔH=${dh}mm > ±${tolMm}mm)`,
    });
  } else {
    checks.push({
      name: 'board_outline_dimensions',
      passed: false,
      expected: hsgW !== null ? `${hsgW} x ${hsgH} mm` : 'HSG BoardOutline',
      actual: outlineWidthMm !== null ? `${outlineWidthMm} x ${outlineHeightMm} mm` : 'Unparsed outline',
      detail: '未能同时解析原生板框或 Gerber 外形文件',
    });
  }

  const pthDiff = Math.abs(pthDrillHits - expectedPthHoleCount);
  const drillOk = pthDrillHits > 0 ? pthDiff === 0 : expectedPthHoleCount === 0;
  if (npthDrillHits > 0) {
    warnings.push(`检测到 ${npthDrillHits} 个 NPTH 非金属化孔（未计入 PTH 导电过孔比对）`);
  }
  checks.push({
    name: 'pth_drill_hole_count',
    passed: drillOk,
    expected: `${expectedPthHoleCount} (vias=${viaCount} + th_pads=${thruHolePadCount})`,
    actual: `${pthDrillHits} PTH hits (NPTH=${npthDrillHits})`,
    detail: drillOk
      ? `PTH 钻孔总数与原生过孔/插件孔完全一致 (${pthDrillHits})`
      : `PTH 钻孔数不一致：Gerber=${pthDrillHits} vs HSG=${expectedPthHoleCount}`,
  });

  return {
    passed: checks.every((c) => c.passed),
    projectName: hsg.projectName,
    gerberSource: path.resolve(gerberZipOrDir),
    outlineToleranceMm: tolMm,
    checks,
    gerberSummary: {
      fileCount: rawFiles.size,
      classifiedFiles,
      outlineWidthMm,
      outlineHeightMm,
      totalDrillHits,
      pthDrillHits,
      npthDrillHits,
      drillToolsMm: Array.from(drillToolSet).sort((a, b) => a - b),
    },
    hsgSummary: {
      outlineWidthMm: hsgW,
      outlineHeightMm: hsgH,
      viaCount,
      thruHolePadCount,
      expectedPthHoleCount,
      componentCount: hsg.summary.componentCount,
    },
    warnings,
  };
}
