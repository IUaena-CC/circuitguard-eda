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
  parseLabeledVoltageVolts,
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

export type MpnSource = 'schematic_attr' | 'spec_cache' | 'footprint_and_lcsc_match' | null;

export interface EnrichedComponent {
  uniqueId: string;
  designator: string;
  category: ComponentCategory;
  specStatus: 'KNOWN' | 'UNKNOWN';
  confidence: 'high' | 'medium' | 'low';
  lcscPart: string | null;
  mpn: string | null;
  mpnSource: MpnSource;
  packageName: string | null;
  partClass: string | null;
  resistanceOhms: number | null;
  capacitanceFarads: number | null;
  inductanceHenries: number | null;
  ratedVoltageV: number | null;
  operatingVoltageMinV: number | null;
  operatingVoltageMaxV: number | null;
  absMaxVoltageV: number | null;
  voltageSemantics: string | null;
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
    const hasUncondFt = Boolean(dsSpec.fiveVoltTolerantPins && dsSpec.fiveVoltTolerantPins.length > 0);
    const hasCondFt = Boolean(
      dsSpec.conditionalFiveVoltTolerantPins && dsSpec.conditionalFiveVoltTolerantPins.length > 0,
    );
    const io =
      dsSpec.defaultIoMaxV !== undefined
        ? `${dsSpec.defaultIoMaxV}V max${
            hasUncondFt && hasCondFt
              ? ' (some 5V-tolerant; conditional FT_a/other)'
              : hasUncondFt
                ? ' (some 5V-tolerant)'
                : hasCondFt
                  ? ' (conditional 5V-tolerant only)'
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

function extractFootprintTitle(comp: HsgComponent): string | null {
  const raw = comp.attributes.FootprintName;
  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as { name?: unknown };
      if (typeof parsed?.name === 'string' && parsed.name.trim()) {
        return parsed.name.trim();
      }
    } catch {
      return raw.trim();
    }
  }
  return comp.pcb?.footprintTitle?.trim() || null;
}

/**
 * Only infer a missing MPN locally when BOTH the footprint token and the LCSC ID
 * independently corroborate the same curated datasheet family (e.g. C15127 + AO3401A_SOT-23-3).
 */
function resolveVerifiedMpnFromEvidence(
  comp: HsgComponent,
  lcscPart: string | null,
  dsSpec: DatasheetSpec | null,
): string | null {
  if (!lcscPart || !dsSpec) return null;
  const specByLcsc = lookupCuratedSpec(lcscPart, null, null);
  if (specByLcsc !== dsSpec) return null;

  const fpTitle = extractFootprintTitle(comp);
  if (!fpTitle) return null;
  const candidate = fpTitle.split(/[_\s/]+/)[0]?.trim() ?? '';
  if (
    candidate.length < 3 ||
    !/^[A-Z0-9][A-Z0-9.-]*$/i.test(candidate) ||
    /^(?:SOT|SOIC|SOP|SSOP|TSSOP|QFN|QFP|LQFP|DFN|BGA|TO|DIP|CONN|HDR|USB|LED|IND|SMD|TH|R|C|L)-?\d/i.test(
      candidate,
    )
  ) {
    return null;
  }

  const specByToken = lookupCuratedSpec(null, candidate, null);
  if (specByToken === dsSpec) {
    return candidate;
  }
  return null;
}

interface SemanticVoltages {
  ratedVoltageV: number | null;
  operatingVoltageMinV: number | null;
  operatingVoltageMaxV: number | null;
  absMaxVoltageV: number | null;
  voltageSemantics: string | null;
}

function extractSemanticVoltages(
  category: ComponentCategory,
  comp: HsgComponent,
  cachedMeta: { ratedVoltageV?: number | null } | null,
  dsSpec: DatasheetSpec | null,
  lcscName: string | null,
  descAttr: string | null,
): SemanticVoltages {
  const attrs = comp.attributes;

  if (category === 'capacitor') {
    const ratedVoltageV =
      parseVoltageVolts(
        attrs['Voltage Rating'],
        attrs['Voltage Rated'],
        attrs['Rated Voltage (Max)'],
        attrs['Rated Voltage'],
        descAttr,
        lcscName,
      ) ??
      cachedMeta?.ratedVoltageV ??
      null;
    return {
      ratedVoltageV,
      operatingVoltageMinV: null,
      operatingVoltageMaxV: null,
      absMaxVoltageV: null,
      voltageSemantics: ratedVoltageV !== null ? 'capacitor_rated_dc' : null,
    };
  }

  if (category === 'resistor') {
    // Prefer explicit max working voltage; intentionally ignore Overload Voltage (Max).
    const ratedVoltageV =
      parseVoltageVolts(
        attrs['Voltage-Supply(Max)'],
        attrs['Working Voltage (Max)'],
        attrs['Max Working Voltage'],
        attrs['Voltage Rating'],
        attrs['Rated Voltage'],
      ) ??
      parseLabeledVoltageVolts(
        [descAttr, lcscName],
        /(?:最大工作电压|最高工作电压|工作电压|额定电压)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*V(?:DC)?\b(?!\s*(?:~|to|–|—|-)\s*\d)/i,
      ) ??
      cachedMeta?.ratedVoltageV ??
      null;
    return {
      ratedVoltageV,
      operatingVoltageMinV: null,
      operatingVoltageMaxV: null,
      absMaxVoltageV: null,
      voltageSemantics: ratedVoltageV !== null ? 'resistor_max_working' : null,
    };
  }

  if (category === 'connector') {
    const ratedVoltageV =
      parseVoltageVolts(
        attrs['Rated Voltage (Max)'],
        attrs['Rated Voltage'],
        attrs['Voltage Rating'],
        attrs['Voltage Rated'],
      ) ??
      parseLabeledVoltageVolts(
        [descAttr, lcscName],
        /(?:额定电压|Rated\s+Voltage(?:\s*\(Max\))?)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*V(?:DC|AC)?\b(?!\s*(?:~|to|–|—|-)\s*\d)/i,
      ) ??
      cachedMeta?.ratedVoltageV ??
      null;
    return {
      ratedVoltageV,
      operatingVoltageMinV: null,
      operatingVoltageMaxV: null,
      absMaxVoltageV: null,
      voltageSemantics: ratedVoltageV !== null ? 'connector_rated' : null,
    };
  }

  if (category === 'led' || category === 'diode') {
    // LED/diode forward voltage (Vf) MUST NEVER be treated as rated/reverse voltage.
    const ratedVoltageV =
      parseVoltageVolts(
        attrs['Reverse Voltage (Max)'],
        attrs['Reverse Voltage'],
        attrs['VRRM'],
        attrs['VR'],
      ) ??
      parseLabeledVoltageVolts(
        [descAttr, lcscName],
        /(?:反向耐压|反向击穿电压|最大反向电压|VRRM|\bVR\b)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*V(?:DC)?\b(?!\s*(?:~|to|–|—|-)\s*\d)/i,
      ) ??
      null;
    return {
      ratedVoltageV,
      operatingVoltageMinV: null,
      operatingVoltageMaxV: null,
      absMaxVoltageV: null,
      voltageSemantics: ratedVoltageV !== null ? 'diode_reverse_rated' : 'reverse_voltage_unspecified',
    };
  }

  if (category === 'bjt') {
    const ratedVoltageV =
      parseVoltageVolts(
        attrs['Collector - Emitter Voltage VCEO'],
        attrs['VCEO'],
        attrs['Voltage Rating'],
        attrs['Rated Voltage'],
      ) ??
      parseLabeledVoltageVolts(
        [descAttr, lcscName],
        /(?:集射极击穿电压(?:\s*\(Vceo\))?|VCEO)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*V(?:DC)?\b/i,
      ) ??
      null;
    return {
      ratedVoltageV,
      operatingVoltageMinV: null,
      operatingVoltageMaxV: null,
      absMaxVoltageV: null,
      voltageSemantics: ratedVoltageV !== null ? 'bjt_vceo_max' : null,
    };
  }

  if (category === 'mosfet') {
    const ratedVoltageV =
      parseVoltageVolts(
        attrs['Drain-Source Voltage'],
        attrs['VDSS'],
        attrs['VDS'],
        attrs['Voltage Rating'],
        attrs['Rated Voltage'],
      ) ??
      parseLabeledVoltageVolts(
        [descAttr, lcscName],
        /(?:漏源电压(?:\s*\(Vdss?\))?|VDSS|VDS)\s*[:=：]?\s*-?(\d+(?:\.\d+)?)\s*V(?:DC)?\b/i,
      ) ??
      null;
    return {
      ratedVoltageV,
      operatingVoltageMinV: null,
      operatingVoltageMaxV: null,
      absMaxVoltageV: null,
      voltageSemantics: ratedVoltageV !== null ? 'mosfet_vds_max_abs' : null,
    };
  }

  if (category === 'ic') {
    // Active ICs must separate operating supply bounds from absolute maximum ratings;
    // never blindly scrape a single number into ratedVoltageV.
    if (dsSpec?.kind === 'regulator_fixed' || dsSpec?.kind === 'regulator_adj' || dsSpec?.kind === 'charger') {
      if (dsSpec.vinAbsMaxV !== undefined && dsSpec.vinOperatingMaxV === undefined) {
        return {
          ratedVoltageV: null,
          operatingVoltageMinV: null,
          operatingVoltageMaxV: null,
          absMaxVoltageV: dsSpec.vinAbsMaxV,
          voltageSemantics: 'ic_vin_abs_max',
        };
      }
      if (dsSpec.vinAbsMaxV !== undefined && dsSpec.vinOperatingMaxV !== undefined) {
        return {
          ratedVoltageV: null,
          operatingVoltageMinV: dsSpec.vinOperatingMinV ?? dsSpec.vinMinV,
          operatingVoltageMaxV: dsSpec.vinOperatingMaxV,
          absMaxVoltageV: dsSpec.vinAbsMaxV,
          voltageSemantics: 'ic_operating_and_abs_max',
        };
      }
      return {
        ratedVoltageV: null,
        operatingVoltageMinV: dsSpec.vinOperatingMinV ?? dsSpec.vinMinV,
        operatingVoltageMaxV: dsSpec.vinOperatingMaxV ?? dsSpec.vinMaxV,
        absMaxVoltageV: null,
        voltageSemantics: 'ic_operating_input',
      };
    }

    if (dsSpec?.kind === 'ic') {
      const absMaxVoltageV = dsSpec.vddAbsMaxV ?? null;
      return {
        ratedVoltageV: null,
        operatingVoltageMinV: dsSpec.vddMinV,
        operatingVoltageMaxV: dsSpec.vddMaxV,
        absMaxVoltageV,
        voltageSemantics: absMaxVoltageV !== null ? 'ic_operating_and_abs_max' : 'ic_operating_supply',
      };
    }

    return {
      ratedVoltageV: null,
      operatingVoltageMinV: null,
      operatingVoltageMaxV: null,
      absMaxVoltageV: null,
      voltageSemantics: null,
    };
  }

  const ratedVoltageV =
    parseVoltageVolts(
      attrs['Voltage Rating'],
      attrs['Voltage Rated'],
      attrs['Rated Voltage (Max)'],
      attrs['Rated Voltage'],
      attrs['Voltage-Supply(Max)'],
    ) ??
    cachedMeta?.ratedVoltageV ??
    null;
  return {
    ratedVoltageV,
    operatingVoltageMinV: null,
    operatingVoltageMaxV: null,
    absMaxVoltageV: null,
    voltageSemantics: ratedVoltageV !== null ? 'component_rated_voltage' : null,
  };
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
    const schMpn = comp.mpn && comp.mpn.trim() ? comp.mpn.trim() : null;
    const cacheMpn = cachedMeta?.mpn && cachedMeta.mpn.trim() ? cachedMeta.mpn.trim() : null;
    let mpn: string | null = schMpn ?? cacheMpn ?? null;
    let mpnSource: MpnSource = schMpn ? 'schematic_attr' : cacheMpn ? 'spec_cache' : null;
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
    if (!mpn) {
      const evidencedMpn = resolveVerifiedMpnFromEvidence(comp, lcscPart, dsSpec);
      if (evidencedMpn) {
        mpn = evidencedMpn;
        mpnSource = 'footprint_and_lcsc_match';
      }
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
    const {
      ratedVoltageV,
      operatingVoltageMinV,
      operatingVoltageMaxV,
      absMaxVoltageV,
      voltageSemantics,
    } = extractSemanticVoltages(category, comp, cachedMeta, dsSpec, lcscName, descAttr);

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
      mpnSource,
      packageName: comp.packageName ?? cachedMeta?.packageName ?? null,
      partClass: comp.partClass ?? cachedMeta?.partClass ?? null,
      resistanceOhms,
      capacitanceFarads,
      inductanceHenries,
      ratedVoltageV,
      operatingVoltageMinV,
      operatingVoltageMaxV,
      absMaxVoltageV,
      voltageSemantics,
      datasheetSpec: dsSpec,
      supplyRange,
      ioTolerance,
      source: comp,
    };
  });
}
