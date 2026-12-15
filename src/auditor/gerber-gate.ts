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

const NON_FAB_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'pdf',
  'md',
  'json',
  'csv',
  'xlsx',
  'html',
  'htm',
  'zip',
]);

function classifyGerberFile(relPath: string, preview: string): string | null {
  const base = path.basename(relPath).toLowerCase();
  const ext = path.extname(base).slice(1);

  if (NON_FAB_EXTS.has(ext)) return null;

  if (ext === 'txt') {
    if (!/(?:^|\r?\n)\s*(?:M48\b|(?:METRIC|INCH)\b[\s\S]*T\d+C)/i.test(preview)) {
      return null;
    }
    if (base.includes('npth') || base.includes('non_plated')) return 'drill_npth';
    return 'drill_pth';
  }
  if (ext === 'drl' || ext === 'xln') {
    if (base.includes('npth') || base.includes('non_plated')) return 'drill_npth';
    return 'drill_pth';
  }
  if (
    ext === 'gko' ||
    ext === 'gm1' ||
    base.includes('edge_cuts') ||
    base.includes('edge.cuts') ||
    base.includes('boardoutline') ||
    (base.includes('outline') && (ext === 'gbr' || ext === 'ger' || /%FS|%MO|G04/i.test(preview)))
  ) {
    return 'outline';
  }
  if (ext === 'gtl' || base.includes('toplayer') || base.includes('f_cu') || base.includes('f.cu')) return 'top_copper';
  if (ext === 'gbl' || base.includes('bottomlayer') || base.includes('b_cu') || base.includes('b.cu')) return 'bottom_copper';
  if (/^g[1-9]\d?$/.test(ext) || /^gl\d+$/.test(ext) || base.includes('inner') || /in\d+[._]cu/.test(base)) return 'inner_copper';
  if (ext === 'gts' || base.includes('topsoldermask') || base.includes('f_mask') || base.includes('f.mask')) return 'top_mask';
  if (ext === 'gbs' || base.includes('bottomsoldermask') || base.includes('b_mask') || base.includes('b.mask')) return 'bottom_mask';
  if (ext === 'gto' || base.includes('topsilk') || base.includes('f_silk') || base.includes('f.silk')) return 'top_silk';
  if (ext === 'gbo' || base.includes('bottomsilk') || base.includes('b_silk') || base.includes('b.silk')) return 'bottom_silk';
  return null;
}

function decodeGerberCoord(
  raw: string,
  intDigits: number,
  decDigits: number,
  zeroMode: 'L' | 'T',
): number {
  const sign = raw.startsWith('-') ? -1 : 1;
  const digits = raw.replace(/^[+-]/, '');
  const normalized =
    zeroMode === 'T' ? digits.padEnd(intDigits + decDigits, '0') : digits;
  return sign * (Number(normalized) / 10 ** decDigits);
}

function parseGerberExtentsMm(text: string): { widthMm: number | null; heightMm: number | null; pointCount: number } {
  let unitFactor = 1.0; // mm default
  if (/%MOIN\*%/i.test(text)) unitFactor = 25.4;
  else if (/%MOMM\*%/i.test(text)) unitFactor = 1.0;

  let zeroMode: 'L' | 'T' = 'L';
  let coordMode: 'A' | 'I' = 'A';
  let xInt = 3;
  let xDec = 5;
  let yInt = 3;
  let yDec = 5;
  const fsMatch = text.match(/%FS([LT])([AI])X(\d)(\d)Y(\d)(\d)\*%/i);
  if (fsMatch) {
    zeroMode = fsMatch[1].toUpperCase() === 'T' ? 'T' : 'L';
    coordMode = fsMatch[2].toUpperCase() === 'I' ? 'I' : 'A';
    xInt = Number(fsMatch[3]);
    xDec = Number(fsMatch[4]);
    yInt = Number(fsMatch[5]);
    yDec = Number(fsMatch[6]);
  }

  let curX: number | null = null;
  let curY: number | null = null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let pointCount = 0;

  const stripped = text.replace(/%[^%]*%/g, '\n');
  const tokens = stripped.split('*');
  for (const rawTok of tokens) {
    const tok = rawTok.trim();
    if (!tok || tok.startsWith('G04')) continue;
    const m = tok.match(
      /^(?:G0?[123])?(?:X([+-]?\d+))?(?:Y([+-]?\d+))?(?:I[+-]?\d+)?(?:J[+-]?\d+)?(?:D0?([123]))?$/i,
    );
    if (!m) continue;
    if (m[1] === undefined && m[2] === undefined) continue;
    if (m[1] !== undefined) {
      const valMm = decodeGerberCoord(m[1], xInt, xDec, zeroMode) * unitFactor;
      curX = coordMode === 'I' ? (curX ?? 0) + valMm : valMm;
    }
    if (m[2] !== undefined) {
      const valMm = decodeGerberCoord(m[2], yInt, yDec, zeroMode) * unitFactor;
      curY = coordMode === 'I' ? (curY ?? 0) + valMm : valMm;
    }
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
      const sel = line.match(/^(T\d+)(.*)$/i);
      if (sel) {
        activeTool = sel[1].toUpperCase();
        const rest = sel[2].trim();
        if (rest && /^(?:X|Y)[+-]?\d/i.test(rest) && activeTool !== 'T0' && activeTool !== 'T00') {
          hits++;
        }
        continue;
      }
      if (/^(?:X|Y)[+-]?\d/i.test(line)) {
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
      if (pad.layerId === 12 && pad.plated) thruHolePadCount++;
    }
  }
  const viaCount = hsg.summary.pcbViaCount;
  const expectedPthHoleCount = viaCount + thruHolePadCount;

  const hsgInnerLayers = new Set<number>();
  for (const netObj of hsg.netList) {
    for (const tr of netObj.tracks) {
      if (tr.layerId >= 15 && tr.layerId <= 46) hsgInnerLayers.add(tr.layerId);
    }
    for (const p of netObj.pours) {
      if (p.layerId >= 15 && p.layerId <= 46) hsgInnerLayers.add(p.layerId);
    }
  }

  const checks: GerberCheckItem[] = [];

  const requiredKinds = ['outline', 'top_copper', 'bottom_copper', 'top_mask', 'bottom_mask'];
  if (expectedPthHoleCount > 0) requiredKinds.push('drill_pth');
  if (hsgInnerLayers.size > 0) requiredKinds.push('inner_copper');
  const missingKinds = requiredKinds.filter((k) => !classifiedFiles[k] || classifiedFiles[k].length === 0);
  const innerLayerCount = classifiedFiles.inner_copper?.length ?? 0;
  const innerInsufficient = hsgInnerLayers.size > 0 && innerLayerCount > 0 && innerLayerCount < hsgInnerLayers.size;
  const layersOk = missingKinds.length === 0 && !innerInsufficient;
  checks.push({
    name: 'fabrication_layers',
    passed: layersOk,
    expected:
      hsgInnerLayers.size > 0
        ? `${requiredKinds.join(', ')} (>=${hsgInnerLayers.size} inner layers)`
        : requiredKinds.join(', '),
    actual:
      missingKinds.length > 0
        ? `Missing: ${missingKinds.join(', ')}`
        : innerInsufficient
          ? `Only ${innerLayerCount}/${hsgInnerLayers.size} inner copper layers`
          : 'All required layers & PTH drill present',
    detail: layersOk
      ? `识别到 ${rawFiles.size} 个归档文件，外形/铜箔${hsgInnerLayers.size > 0 ? `(含${innerLayerCount}内层)` : ''}/阻焊${expectedPthHoleCount > 0 ? '/PTH 钻孔' : ''}齐备`
      : missingKinds.length > 0
        ? `缺少制造必需图层: ${missingKinds.join(', ')}`
        : `内层铜箔数量不足：Gerber=${innerLayerCount} 层 vs HSG=${hsgInnerLayers.size} 内层`,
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
