import type { HardwareSemanticGraph, HsgComponent } from '../parser/types.ts';
import { lookupCuratedSpec } from './datasheet-db.ts';
import type { DatasheetSpec } from './datasheet-db.ts';
import {
  extractSpecFromDatasheetText,
  loadSpecCache,
  lookupCachedSpec,
  type SpecCacheFile,
} from './spec-cache.ts';
import {
  parseCapacitanceFarads,
  parseInductanceHenries,
  parseResistanceOhms,
  parseVoltageVolts,
} from './value-parser.ts';

export interface EnrichOptions {
  specCache?: SpecCacheFile | null;
  specCachePath?: string;
  datasheetTexts?: Record<string, string>;
}

export type ComponentCategory =
  | 'resistor'
  | 'capacitor'
  | 'inductor'
  | 'ferrite_bead'
  | 'fuse'
  | 'led'
  | 'diode'
  | 'connector'
  | 'switch'
  | 'mosfet'
  | 'bjt'
  | 'ic'
  | 'other';

export interface EnrichedComponent {
  uniqueId: string;
  designator: string;
  category: ComponentCategory;
  specStatus: 'KNOWN' | 'UNKNOWN';
  confidence: 'high' | 'medium' | 'low';
  lcscPart: string | null;
  mpn: string | null;
  packageName: string | null;
  partClass: string | null;
  resistanceOhms: number | null;
  capacitanceFarads: number | null;
  inductanceHenries: number | null;
  ratedVoltageV: number | null;
  datasheetSpec: DatasheetSpec | null;
  supplyRange: string;
  ioTolerance: string;
  source: HsgComponent;
}

function classifyComponent(comp: HsgComponent, dsSpec: DatasheetSpec | null): ComponentCategory {
  if (dsSpec) {
    if (dsSpec.kind === 'usb_typec') return 'connector';
    if (dsSpec.kind === 'mosfet') return 'mosfet';
    if (dsSpec.kind === 'bjt') return 'bjt';
    if (
      dsSpec.kind === 'ic' ||
      dsSpec.kind === 'charger' ||
      dsSpec.kind === 'regulator_fixed' ||
      dsSpec.kind === 'regulator_adj'
    ) {
      return 'ic';
    }
  }

  const des = comp.designator.toUpperCase();
  const partText = `${comp.mpn ?? ''} ${comp.value ?? ''} ${comp.attributes['LCSC Part Name'] ?? ''} ${comp.attributes.Description ?? ''}`;
  if (/^FB(\d|$)/.test(des) || /^BEAD(\d|$)/.test(des)) return 'ferrite_bead';
  if (/^(F|FU|PTC)(\d|$)/.test(des) || /保险丝|自恢复|PolySwitch|PPTC|\bFuse\b/i.test(partText)) {
    return 'fuse';
  }
  if (/^R(\d|$)/.test(des)) return 'resistor';
  if (/^C(\d|$)/.test(des)) return 'capacitor';
  if (/^LED(\d|$)/.test(des) || /^D(\d|$)/.test(des)) {
    return /LED|红灯|绿灯|黄灯|蓝灯|白灯/i.test(partText) || /^LED/.test(des) ? 'led' : 'diode';
  }
  if (/^(L|B)(\d|$)/.test(des)) {
    return /磁珠|Ferrite|Bead|@\s*100\s*MHz|BLM\d|GZ\d{4}/i.test(partText)
      ? 'ferrite_bead'
      : 'inductor';
  }
  if (/^SW(\d|$)/.test(des) || /^K(\d|$)/.test(des)) return 'switch';
  if (/^(J|CN|USB|USBC|P)(\d|$)/.test(des)) return 'connector';
  if (/^Q(\d|$)/.test(des)) {
    const attrsText = `${comp.mpn ?? ''} ${comp.attributes['LCSC Part Name'] ?? ''} ${comp.attributes.Description ?? ''}`;
    return /MOS|FET|PMOS|NMOS/i.test(attrsText) ? 'mosfet' : 'bjt';
  }
  if (/^(U|IC)(\d|$)/.test(des)) return 'ic';
  return 'other';
}

function formatSpecRanges(dsSpec: DatasheetSpec | null): {
  supplyRange: string;
  ioTolerance: string;
} {
  if (!dsSpec) {
    return { supplyRange: 'UNKNOWN', ioTolerance: 'UNKNOWN' };
  }
  if (dsSpec.kind === 'regulator_fixed') {
    return {
      supplyRange: `${dsSpec.vinMinV}V-${dsSpec.vinMaxV}V (Vout=${dsSpec.voutV}V)`,
      ioTolerance: 'N/A',
    };
  }
  if (dsSpec.kind === 'regulator_adj') {
    return {
      supplyRange: `${dsSpec.vinMinV}V-${dsSpec.vinMaxV}V (Vref=${dsSpec.vrefV}V)`,
      ioTolerance: 'N/A',
    };
  }
  if (dsSpec.kind === 'charger') {
    return {
      supplyRange: `${dsSpec.vinMinV}V-${dsSpec.vinMaxV}V (Vbat=${dsSpec.vbatV}V)`,
      ioTolerance: 'N/A',
    };
  }
  if (dsSpec.kind === 'ic') {
    const io =
      dsSpec.defaultIoMaxV !== undefined
        ? `${dsSpec.defaultIoMaxV}V max${
            dsSpec.fiveVoltTolerantPins && dsSpec.fiveVoltTolerantPins.length > 0
              ? ' (some 5V-tolerant)'
              : ' (non-5V-tolerant)'
          }`
        : `${dsSpec.vddMaxV}V max`;
    return {
      supplyRange: `${dsSpec.vddMinV}V-${dsSpec.vddMaxV}V`,
      ioTolerance: io,
    };
  }
  if (dsSpec.kind === 'mosfet') {
    return {
      supplyRange: `${dsSpec.channel}-CH Vds_max=${dsSpec.vdsMaxV}V`,
      ioTolerance: 'N/A',
    };
  }
  if (dsSpec.kind === 'usb_typec') {
    return { supplyRange: `${dsSpec.vbusNominalV}V VBUS`, ioTolerance: 'N/A' };
  }
  return { supplyRange: dsSpec.partFamily, ioTolerance: 'N/A' };
}

/**
 * Enrich every component in an HSG with parsed electrical values, LCSC metadata,
 * optional local `circuitguard.specs.json` / datasheet text extracts, and curated
 * datasheet constraints, flagging unknown active ICs as `UNKNOWN` with
 * `confidence: 'low'` to prevent parameter hallucination.
 */
export function enrichHsgSpecs(
  hsg: HardwareSemanticGraph,
  options: EnrichOptions = {},
): EnrichedComponent[] {
  const cache =
    options.specCache !== undefined
      ? options.specCache
      : loadSpecCache(options.specCachePath ?? hsg.projectDir);

  return hsg.components.map((comp) => {
    const lcscPart = comp.lcscPart && comp.lcscPart.trim() ? comp.lcscPart.trim() : null;
    const cachedMeta =
      lcscPart && cache?.lcscMetadata
        ? cache.lcscMetadata[lcscPart.toUpperCase()] ?? cache.lcscMetadata[lcscPart] ?? null
        : null;
    const mpn =
      (comp.mpn && comp.mpn.trim() ? comp.mpn.trim() : null) ??
      (cachedMeta?.mpn && cachedMeta.mpn.trim() ? cachedMeta.mpn.trim() : null);
    const nameAttr = comp.attributes.Name ?? comp.attributes.DeviceName ?? null;

    let dsSpec: DatasheetSpec | null = null;
    if (options.datasheetTexts) {
      const candidates = [comp.designator, lcscPart, mpn, nameAttr].filter((s): s is string =>
        Boolean(s),
      );
      for (const k of candidates) {
        const raw = options.datasheetTexts[k] ?? options.datasheetTexts[k.toUpperCase()];
        if (raw) {
          dsSpec = extractSpecFromDatasheetText(raw, mpn ?? comp.designator);
          if (dsSpec) break;
        }
      }
    }
    if (!dsSpec) {
      dsSpec = lookupCachedSpec(cache, lcscPart, mpn, nameAttr);
    }
    if (!dsSpec) {
      dsSpec = lookupCuratedSpec(lcscPart, mpn, nameAttr);
    }

    const category = classifyComponent(comp, dsSpec);

    const valAttr = comp.value ?? comp.attributes.Value ?? cachedMeta?.value ?? null;
    const lcscName = comp.attributes['LCSC Part Name'] ?? cachedMeta?.description ?? null;
    const descAttr = comp.attributes.Description ?? cachedMeta?.description ?? null;

    const resistanceOhms =
      category === 'resistor' ? parseResistanceOhms(valAttr ?? lcscName, mpn) : null;
    const capacitanceFarads =
      category === 'capacitor' ? parseCapacitanceFarads(valAttr, lcscName ?? descAttr) : null;
    const inductanceHenries =
      category === 'inductor' ? parseInductanceHenries(valAttr, lcscName ?? descAttr) : null;
    const ratedVoltageV =
      parseVoltageVolts(
        comp.attributes['Voltage Rating'],
        comp.attributes['Voltage Rated'],
        comp.attributes['Voltage-Supply(Max)'],
        lcscName,
        descAttr,
      ) ??
      cachedMeta?.ratedVoltageV ??
      null;

    let specStatus: 'KNOWN' | 'UNKNOWN' = 'KNOWN';
    let confidence: 'high' | 'medium' | 'low' = 'high';

    if (category === 'resistor') {
      if (resistanceOhms === null) {
        specStatus = 'UNKNOWN';
        confidence = 'low';
      }
    } else if (category === 'capacitor') {
      if (capacitanceFarads === null && ratedVoltageV === null) {
        specStatus = 'UNKNOWN';
        confidence = 'low';
      } else if (ratedVoltageV === null) {
        confidence = 'medium';
      }
    } else if (category === 'inductor') {
      if (inductanceHenries === null) {
        specStatus = 'UNKNOWN';
        confidence = 'low';
      }
    } else if (category === 'ferrite_bead' || category === 'fuse') {
      specStatus = 'KNOWN';
      confidence = lcscPart || mpn || valAttr ? 'high' : 'medium';
    } else if (category === 'ic' || category === 'mosfet') {
      if (!dsSpec) {
        specStatus = 'UNKNOWN';
        confidence = 'low';
      }
    } else if (category === 'connector' && /TYPE-C|USB/i.test(`${mpn ?? ''} ${lcscName ?? ''}`)) {
      if (!dsSpec) {
        specStatus = 'UNKNOWN';
        confidence = 'low';
      }
    } else if (!lcscPart && !mpn && !valAttr) {
      specStatus = 'UNKNOWN';
      confidence = 'low';
    }

    const { supplyRange, ioTolerance } = formatSpecRanges(dsSpec);

    return {
      uniqueId: comp.uniqueId,
      designator: comp.designator,
      category,
      specStatus,
      confidence,
      lcscPart,
      mpn,
      packageName: comp.packageName ?? cachedMeta?.packageName ?? null,
      partClass: comp.partClass ?? cachedMeta?.partClass ?? null,
      resistanceOhms,
      capacitanceFarads,
      inductanceHenries,
      ratedVoltageV,
      datasheetSpec: dsSpec,
      supplyRange,
      ioTolerance,
      source: comp,
    };
  });
}
