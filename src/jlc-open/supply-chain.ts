import type { HardwareSemanticGraph, HsgComponent } from '../parser/types.ts';
import {
  parseCapacitanceFarads,
  parseResistanceOhms,
  parseVoltageVolts,
} from '../specs/value-parser.ts';
import type {
  JlcOpenClient,
  PcbOnlinePriceData,
  PcbOrderTechnical,
  SmtComponentInfoItem,
  SmtComponentPriceTier,
} from './client.ts';

export interface ParsedSmtParams {
  rawMap: Record<string, string>;
  maxVoltageV: number | null;
  resistanceOhms: number | null;
  capacitanceF: number | null;
  powerRating: string | null;
  tempRange: string | null;
}

export type StockStatus = 'in_stock' | 'low_stock' | 'out_of_stock' | 'not_found';

export interface BomSupplyItem {
  lcscPart: string;
  designators: string[];
  quantityPerBoard: number;
  totalRequiredQty: number;
  stockNum: number | null;
  stockStatus: StockStatus;
  unitPriceCny: number | null;
  lineTotalCny: number | null;
  componentName: string | null;
  componentModel: string | null;
  componentSpecification: string | null;
  componentBrand: string | null;
  paramTextAll: string | null;
  parsedParams: ParsedSmtParams | null;
}

export interface SupplyChainReport {
  boardQty: number;
  pcbTechnical: PcbOrderTechnical;
  pcbQuote: PcbOnlinePriceData | null;
  bomSummary: {
    totalElectronicParts: number;
    uniqueLcscCodes: number;
    missingLcscDesignators: string[];
    outOfStock: BomSupplyItem[];
    lowStock: BomSupplyItem[];
    notFound: BomSupplyItem[];
    estimatedBomUnitPriceCny: number | null;
    estimatedBomTotalPriceCny: number | null;
    items: BomSupplyItem[];
  };
  warnings: string[];
}

export interface RunSupplyChainOptions {
  client: JlcOpenClient;
  boardQty?: number;
  pcbOverrides?: Partial<PcbOrderTechnical>;
  skipPcbPrice?: boolean;
  skipSmtLookup?: boolean;
  lowStockThreshold?: number;
}

const NON_BOM_DESIGNATOR_RE = /^(?:H|MH|FID|MARK|TP|LOGO|MECH)\d*$/i;

function isBomComponent(comp: HsgComponent): boolean {
  const des = (comp.designator ?? '').trim();
  if (!des || NON_BOM_DESIGNATOR_RE.test(des)) return false;
  const val = (comp.value ?? '').trim().toUpperCase();
  if (val === 'DNP' || val === 'NC' || val === 'DO NOT POPULATE') return false;
  // Treat components without schematic footprint AND without lcscPart/mpn as non-BOM graphics
  if (!comp.schematic && !comp.lcscPart && !comp.mpn) return false;
  return true;
}

/**
 * Infer PCB dimensions (cm, 2 decimals) and layer count from HSG geometry & copper tracks.
 */
export function inferBoardQuoteParamsFromHsg(
  hsg: HardwareSemanticGraph,
  overrides: Partial<PcbOrderTechnical> = {},
): PcbOrderTechnical {
  let widthMm = 0;
  let heightMm = 0;

  if (hsg.boardOutlines.length > 0) {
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
    if (Number.isFinite(minX) && Number.isFinite(maxX)) {
      widthMm = (maxX - minX) * 0.0254;
      heightMm = (maxY - minY) * 0.0254;
    }
  }

  if (widthMm <= 0 || heightMm <= 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of hsg.netList) {
      for (const tr of n.tracks) {
        minX = Math.min(minX, tr.startXMil, tr.endXMil);
        minY = Math.min(minY, tr.startYMil, tr.endYMil);
        maxX = Math.max(maxX, tr.startXMil, tr.endXMil);
        maxY = Math.max(maxY, tr.startYMil, tr.endYMil);
      }
    }
    for (const c of hsg.components) {
      if (!c.pcb) continue;
      minX = Math.min(minX, c.pcb.xMil);
      minY = Math.min(minY, c.pcb.yMil);
      maxX = Math.max(maxX, c.pcb.xMil);
      maxY = Math.max(maxY, c.pcb.yMil);
    }
    if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
      widthMm = (maxX - minX) * 0.0254;
      heightMm = (maxY - minY) * 0.0254;
    }
  }

  const lengthCm = Math.max(1.0, Number(((Math.max(widthMm, heightMm) || 50) / 10).toFixed(2)));
  const widthCm = Math.max(1.0, Number(((Math.min(widthMm, heightMm) || 50) / 10).toFixed(2)));

  // EasyEDA Pro copper layers: 1=Top, 2=Bottom, 15..46=Inner1..Inner32
  const innerLayers = new Set<number>();
  for (const n of hsg.netList) {
    for (const tr of n.tracks) {
      if (tr.layerId >= 15 && tr.layerId <= 46) innerLayers.add(tr.layerId);
    }
    for (const p of n.pours) {
      if (p.layerId >= 15 && p.layerId <= 46) innerLayers.add(p.layerId);
    }
  }
  const inferredLayers = innerLayers.size > 2 ? 6 : innerLayers.size > 0 ? 4 : 2;
  const finalLayers = Number(overrides.stencilLayer ?? inferredLayers);

  return {
    plateType: 1,
    stencilLayer: finalLayers,
    stencilLength: lengthCm,
    stencilWidth: widthCm,
    stencilCounts: 5,
    stencilPly: 1.6,
    cuprumThickness: 1,
    ...(finalLayers >= 4 ? { insideCuprumThickness: 0.5 } : {}),
    stencilNumber: 1,
    stencilType: 'stencilOne',
    adornColor: '绿色',
    charFontColor: '白色',
    adornPut: '有铅喷锡',
    minHoleServiceCode: 1,
    adornBestrow: '过孔盖油',
    testProduct: '全部测试',
    packType: 'jlc_pack',
    testCodeOutside: 'yes',
    acheiveTimeType: finalLayers >= 6 ? 'normal_four' : finalLayers >= 4 ? 'normal_two' : 'normal_one',
    ...overrides,
  };
}

/**
 * Deterministically parse structured specs from JLC Open API `paramTextAll`
 * (e.g. "阻值:10kΩ,最大工作电压:150v,工作温度范围:-55℃~+155℃,功率:1/8w").
 */
export function parseSmtParamTextAll(paramTextAll?: string | null): ParsedSmtParams {
  const raw = (paramTextAll ?? '').trim();
  const rawMap: Record<string, string> = {};
  if (raw) {
    for (const segment of raw.split(/[,，;；]/)) {
      const idx = segment.indexOf(':');
      const idxCn = idx === -1 ? segment.indexOf('：') : idx;
      if (idxCn > 0) {
        const k = segment.slice(0, idxCn).trim();
        const v = segment.slice(idxCn + 1).trim();
        if (k && v && !rawMap[k]) {
          rawMap[k] = v;
        }
      }
    }
  }

  const voltageCand =
    rawMap['最大工作电压'] ??
    rawMap['额定电压'] ??
    rawMap['耐压'] ??
    rawMap['最高工作电压'] ??
    rawMap['反向耐压'] ??
    rawMap['反向击穿电压'] ??
    rawMap['漏源电压'] ??
    rawMap['漏源电压(Vdss)'] ??
    rawMap['耐压值'] ??
    rawMap['Voltage Rating'] ??
    rawMap['Rated Voltage'] ??
    null;
  const maxVoltageV = voltageCand ? parseVoltageVolts(voltageCand) : null;
  const resistanceOhms = rawMap['阻值'] ? parseResistanceOhms(rawMap['阻值']) : null;
  const capacitanceF = rawMap['容值'] ? parseCapacitanceFarads(rawMap['容值']) : null;

  return {
    rawMap,
    maxVoltageV,
    resistanceOhms,
    capacitanceF,
    powerRating: rawMap['功率'] ?? rawMap['额定功率'] ?? null,
    tempRange: rawMap['工作温度范围'] ?? rawMap['工作温度'] ?? null,
  };
}

/**
 * Select the applicable tiered unit price from `smtComponentPriceInfoVOList`.
 * Note JLC uses endNumber === -1 for open-ended upper tier.
 */
export function pickTierUnitPrice(
  tiers: SmtComponentPriceTier[] | null | undefined,
  requiredQty: number,
): number | null {
  if (!Array.isArray(tiers) || tiers.length === 0) return null;
  const qty = Math.max(1, requiredQty);
  const sorted = [...tiers].sort((a, b) => a.startNumber - b.startNumber);
  for (const tier of sorted) {
    const withinLo = qty >= tier.startNumber;
    const withinHi = tier.endNumber < 0 || qty <= tier.endNumber;
    if (withinLo && withinHi && Number.isFinite(Number(tier.productPrice))) {
      return Number(tier.productPrice);
    }
  }
  const first = Number(sorted[0].productPrice);
  return Number.isFinite(first) ? first : null;
}

/**
 * Query live PCB prototyping quote + batch SMT BOM stock & tiered cost via JLC Open Platform.
 */
export async function runSupplyChainCheck(
  hsg: HardwareSemanticGraph,
  options: RunSupplyChainOptions,
): Promise<SupplyChainReport> {
  const boardQty = Math.max(1, Math.round(options.boardQty ?? options.pcbOverrides?.stencilCounts ?? 5));
  const pcbTechnical = inferBoardQuoteParamsFromHsg(hsg, {
    ...options.pcbOverrides,
    stencilCounts: boardQty,
  });

  const codeMap = new Map<string, string[]>();
  const missingLcscDesignators: string[] = [];
  let totalElectronicParts = 0;

  for (const comp of hsg.components) {
    if (!isBomComponent(comp)) continue;
    totalElectronicParts++;
    const code = (comp.lcscPart ?? '').trim().toUpperCase();
    if (/^C\d+$/.test(code)) {
      const list = codeMap.get(code) ?? [];
      list.push(comp.designator);
      codeMap.set(code, list);
    } else {
      missingLcscDesignators.push(comp.designator);
    }
  }

  const warnings: string[] = [];
  if (missingLcscDesignators.length > 0) {
    warnings.push(
      `${missingLcscDesignators.length} 颗器件缺少立创编号 (LCSC Part): ${missingLcscDesignators.slice(0, 8).join(', ')}${missingLcscDesignators.length > 8 ? ' ...' : ''}`,
    );
  }

  const lowThreshold = options.lowStockThreshold ?? 100;
  const smtByCode = new Map<string, SmtComponentInfoItem>();
  if (!options.skipSmtLookup && codeMap.size > 0) {
    try {
      const res = await options.client.selectComponentsByCodes(Array.from(codeMap.keys()));
      for (const item of res) {
        if (item?.componentCode) {
          smtByCode.set(item.componentCode.trim().toUpperCase(), item);
        }
      }
    } catch (err) {
      warnings.push(`SMT 物料批量查询失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const items: BomSupplyItem[] = [];
  const outOfStock: BomSupplyItem[] = [];
  const lowStock: BomSupplyItem[] = [];
  const notFound: BomSupplyItem[] = [];
  let bomTotalSum = 0;
  let hasAnyPrice = false;

  for (const [code, designators] of codeMap.entries()) {
    const info = smtByCode.get(code);
    const qtyPerBoard = designators.length;
    const totalReq = qtyPerBoard * boardQty;

    if (!info) {
      const missingItem: BomSupplyItem = {
        lcscPart: code,
        designators,
        quantityPerBoard: qtyPerBoard,
        totalRequiredQty: totalReq,
        stockNum: null,
        stockStatus: 'not_found',
        unitPriceCny: null,
        lineTotalCny: null,
        componentName: null,
        componentModel: null,
        componentSpecification: null,
        componentBrand: null,
        paramTextAll: null,
        parsedParams: null,
      };
      items.push(missingItem);
      notFound.push(missingItem);
      continue;
    }

    const stockNum = typeof info.stockNum === 'number' ? info.stockNum : Number(info.stockNum ?? 0);
    const stockStatus: StockStatus =
      stockNum <= 0 || stockNum < totalReq
        ? 'out_of_stock'
        : stockNum < lowThreshold
          ? 'low_stock'
          : 'in_stock';
    const unitPriceCny = pickTierUnitPrice(info.smtComponentPriceInfoVOList, totalReq);
    const lineTotalCny = unitPriceCny !== null ? Number((unitPriceCny * totalReq).toFixed(4)) : null;
    if (lineTotalCny !== null) {
      bomTotalSum += lineTotalCny;
      hasAnyPrice = true;
    }

    const supplyItem: BomSupplyItem = {
      lcscPart: code,
      designators,
      quantityPerBoard: qtyPerBoard,
      totalRequiredQty: totalReq,
      stockNum,
      stockStatus,
      unitPriceCny,
      lineTotalCny,
      componentName: info.componentName ?? null,
      componentModel: info.componentModel ?? null,
      componentSpecification: info.componentSpecification ?? null,
      componentBrand: info.componentBrand ?? null,
      paramTextAll: info.paramTextAll ?? null,
      parsedParams: info.paramTextAll ? parseSmtParamTextAll(info.paramTextAll) : null,
    };

    items.push(supplyItem);
    if (stockStatus === 'out_of_stock') outOfStock.push(supplyItem);
    else if (stockStatus === 'low_stock') lowStock.push(supplyItem);
  }

  let pcbQuote: PcbOnlinePriceData | null = null;
  if (!options.skipPcbPrice) {
    try {
      pcbQuote = await options.client.getPcbOnlinePrice({
        invoice: '增值税发票',
        receiptDelivery: '电子收据/送货单',
        orderTechnical: pcbTechnical,
      });
    } catch (err) {
      warnings.push(`PCB 在线计价失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (outOfStock.length > 0) {
    warnings.push(`发现 ${outOfStock.length} 种物料 SMT 库存不足/无库存: ${outOfStock.map((x) => x.lcscPart).join(', ')}`);
  }

  return {
    boardQty,
    pcbTechnical,
    pcbQuote,
    bomSummary: {
      totalElectronicParts,
      uniqueLcscCodes: codeMap.size,
      missingLcscDesignators,
      outOfStock,
      lowStock,
      notFound,
      estimatedBomUnitPriceCny: hasAnyPrice ? Number((bomTotalSum / boardQty).toFixed(4)) : null,
      estimatedBomTotalPriceCny: hasAnyPrice ? Number(bomTotalSum.toFixed(4)) : null,
      items,
    },
    warnings,
  };
}
