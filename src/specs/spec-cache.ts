import fs from 'node:fs';
import path from 'node:path';
import { LcedaRunner } from '../bridge/lceda-runner.ts';
import { buildHardwareSemanticGraph } from '../parser/hsg-builder.ts';
import type { DatasheetSpec } from './datasheet-db.ts';
import { parseVoltageVolts } from './value-parser.ts';

export const SPEC_CACHE_FILENAME = 'circuitguard.specs.json';

export interface LcscDeviceMetadata {
  lcscPart: string;
  mpn?: string | null;
  manufacturer?: string | null;
  packageName?: string | null;
  partClass?: string | null;
  value?: string | null;
  ratedVoltageV?: number | null;
  voltageRatingRaw?: string | null;
  datasheetUrl?: string | null;
  description?: string | null;
  deviceUuid?: string | null;
  libraryUuid?: string | null;
}

export interface SpecCacheFile {
  version: 1;
  updatedAt: string;
  lcscMetadata: Record<string, LcscDeviceMetadata>;
  customSpecs: Record<string, DatasheetSpec>;
}

export function createEmptySpecCache(): SpecCacheFile {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    lcscMetadata: {},
    customSpecs: {},
  };
}

function resolveCacheFilePath(projectOrFilePath: string): string {
  const abs = path.resolve(projectOrFilePath);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    return path.join(abs, SPEC_CACHE_FILENAME);
  }
  if (abs.toLowerCase().endsWith('.eprj3')) {
    return path.join(path.dirname(abs), SPEC_CACHE_FILENAME);
  }
  return abs;
}

/**
 * Load a project's local JSON spec cache (`circuitguard.specs.json`) if present.
 */
export function loadSpecCache(projectOrFilePath?: string | null): SpecCacheFile {
  if (!projectOrFilePath || !projectOrFilePath.trim()) {
    return createEmptySpecCache();
  }
  const cachePath = resolveCacheFilePath(projectOrFilePath);
  if (!fs.existsSync(cachePath)) {
    return createEmptySpecCache();
  }
  try {
    const raw = fs.readFileSync(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<SpecCacheFile>;
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      lcscMetadata:
        parsed.lcscMetadata && typeof parsed.lcscMetadata === 'object' ? parsed.lcscMetadata : {},
      customSpecs:
        parsed.customSpecs && typeof parsed.customSpecs === 'object' ? parsed.customSpecs : {},
    };
  } catch {
    return createEmptySpecCache();
  }
}

/**
 * Persist a `SpecCacheFile` as formatted JSON in the target project directory or explicit path.
 */
export function saveSpecCache(projectOrFilePath: string, cache: SpecCacheFile): string {
  const cachePath = resolveCacheFilePath(projectOrFilePath);
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  const payload: SpecCacheFile = {
    version: 1,
    updatedAt: new Date().toISOString(),
    lcscMetadata: cache.lcscMetadata ?? {},
    customSpecs: cache.customSpecs ?? {},
  };
  fs.writeFileSync(cachePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return cachePath;
}

export function upsertCustomSpecInCache(
  cache: SpecCacheFile,
  key: string,
  spec: DatasheetSpec,
): SpecCacheFile {
  return {
    ...cache,
    updatedAt: new Date().toISOString(),
    customSpecs: {
      ...cache.customSpecs,
      [key.trim().toUpperCase()]: spec,
    },
  };
}

/**
 * Look up a component's datasheet constraints in a loaded `SpecCacheFile`.
 */
export function lookupCachedSpec(
  cache: SpecCacheFile | null | undefined,
  lcscPart?: string | null,
  mpn?: string | null,
  deviceTitle?: string | null,
): DatasheetSpec | null {
  if (!cache || !cache.customSpecs) return null;
  const entries = Object.entries(cache.customSpecs);
  if (entries.length === 0) return null;

  const lcscNorm = (lcscPart ?? '').trim().toUpperCase();
  if (lcscNorm && cache.customSpecs[lcscNorm]) {
    return cache.customSpecs[lcscNorm];
  }

  const haystacks = [mpn, deviceTitle, lcscPart]
    .filter((s): s is string => Boolean(s && s.trim()))
    .map((s) => s.trim().toUpperCase());

  for (const [k, spec] of entries) {
    const keyNorm = k.trim().toUpperCase();
    for (const h of haystacks) {
      if (h === keyNorm || h.includes(keyNorm)) {
        return spec;
      }
    }
  }
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseVoltageRangeFromMatches(text: string, labelPattern: string): { minV: number; maxV: number } | null {
  const re = new RegExp(
    `(?:${labelPattern})[^\\d\\r\\n]{0,40}(\\d+(?:\\.\\d+)?)\\s*V?\\s*(?:to|~|-|–|—)\\s*(\\d+(?:\\.\\d+)?)\\s*V`,
    'i',
  );
  const m = text.match(re);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
  return { minV: a, maxV: b };
}

function parseMaxVoltageFromText(text: string, labelPattern: string): number | null {
  const re = new RegExp(`(?:${labelPattern})[^\\d\\r\\n]{0,30}(\\d+(?:\\.\\d+)?)\\s*V`, 'i');
  const m = text.match(re);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Deterministic, zero-hallucination parser that extracts electrical limits from
 * datasheet text snippets or converted PDF text. Returns `null` when required
 * ratings are ambiguous or absent.
 */
export function extractSpecFromDatasheetText(
  rawText: string,
  partHint?: string,
): DatasheetSpec | null {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const partFromText =
    text.match(/(?:Part\s*(?:Number|No\.?|Family)|Model)\s*[:：]\s*([A-Z0-9_-]{3,32})/i)?.[1] ??
    partHint?.trim() ??
    'CUSTOM_DATASHEET_PART';

  // 1. Adjustable DC-DC / LDO regulator: requires explicit Vref/VFB AND Vin max
  const vrefVMatch = text.match(
    /(?:V[_\s]?REF|V[_\s]?FB|Reference\s+Voltage|Feedback\s+Voltage)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*(mV|V)\b/i,
  );
  if (vrefVMatch) {
    const rawVal = Number(vrefVMatch[1]);
    const vrefV = vrefVMatch[2].toLowerCase() === 'mv' ? rawVal / 1000 : rawVal;
    const vinRange = parseVoltageRangeFromMatches(text, 'Input\\s+Voltage|V[INin]{2}|Supply\\s+Input');
    const vinMax = vinRange?.maxV ?? parseMaxVoltageFromText(text, 'Vin[\\s_]*max|Max(?:imum)?\\s+Input\\s+Voltage');
    const vinMin = vinRange?.minV ?? 2.5;
    if (Number.isFinite(vrefV) && vrefV > 0.2 && vrefV < 3.0 && vinMax !== null && vinMax > vinMin) {
      const ioutMatch = text.match(/(?:Output\s+Current|I[_\s]?OUT(?:max)?)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*(A|mA)\b/i);
      const ioutMaxA = ioutMatch
        ? ioutMatch[2].toLowerCase() === 'ma'
          ? Number(ioutMatch[1]) / 1000
          : Number(ioutMatch[1])
        : 1.0;
      const isLdo = /\bLDO\b|low[-\s]?dropout/i.test(text);
      return {
        kind: 'regulator_adj',
        partFamily: partFromText,
        topology: isLdo ? 'ldo' : 'buck',
        vrefV,
        vinMinV: vinMin,
        vinMaxV: vinMax,
        ioutMaxA,
        vinPins: ['VIN', 'IN', 'PVIN'],
        voutPins: ['VOUT', 'OUT'],
        lxPins: isLdo ? undefined : ['LX', 'SW'],
        fbPins: ['FB', 'ADJ'],
        gndPins: ['GND', 'VSS'],
        enPins: ['EN', 'CE', 'SHDN'],
        requiresDecoupling: true,
        notes: 'Extracted from datasheet text',
      };
    }
  }

  // 2. Fixed regulator: explicit Vout AND Vin max (without Vref/Vfb)
  const fixedVout = parseMaxVoltageFromText(text, 'Fixed\\s+Output\\s+Voltage|V[_\s]?OUT\\s*[:=：]');
  if (fixedVout !== null && /regulator|ldo/i.test(text)) {
    const vinRange = parseVoltageRangeFromMatches(text, 'Input\\s+Voltage|V[INin]{2}');
    const vinMax = vinRange?.maxV ?? parseMaxVoltageFromText(text, 'Vin[\\s_]*max|Max(?:imum)?\\s+Input\\s+Voltage');
    const vinMin = vinRange?.minV ?? round2(fixedVout + 0.5);
    if (vinMax !== null && vinMax >= fixedVout) {
      return {
        kind: 'regulator_fixed',
        partFamily: partFromText,
        voutV: fixedVout,
        vinMinV: vinMin,
        vinMaxV: vinMax,
        ioutMaxA: 1.0,
        vinPins: ['VIN', 'IN'],
        voutPins: ['VOUT', 'OUT'],
        gndPins: ['GND'],
        requiresDecoupling: true,
        notes: 'Extracted from datasheet text',
      };
    }
  }

  // 3. MOSFET: explicit channel + VDS max
  if (/\b(?:P-Channel|N-Channel)\b/i.test(text) && /\bMOSFET\b/i.test(text)) {
    const vdsMaxV = parseMaxVoltageFromText(text, 'V[_\\s]?DS(?:S)?|Drain-Source\\s+Voltage');
    if (vdsMaxV !== null) {
      const channel: 'P' | 'N' = /P-Channel/i.test(text) ? 'P' : 'N';
      return {
        kind: 'mosfet',
        partFamily: partFromText,
        channel,
        vdsMaxV,
        gatePin: 'G',
        sourcePin: 'S',
        drainPin: 'D',
        notes: 'Extracted from datasheet text',
      };
    }
  }

  // 4. Digital / MCU / Interface IC: requires explicit supply voltage range (VDD/VCC/Supply)
  const vddRange = parseVoltageRangeFromMatches(
    text,
    'Supply\\s+Voltage|Operating\\s+Voltage|V[_\\s]?DD|V[_\\s]?CC',
  );
  if (vddRange) {
    const explicitIoMax = parseMaxVoltageFromText(
      text,
      'V[_\\s]?IO[_\\s]?max|IO\\s+Max(?:imum)?\\s+Voltage|Max(?:imum)?\\s+I\\/O\\s+Voltage',
    );
    const tolPinsMatch = text.match(/5V[-\s]*tolerant\s+pins?\s*[:：]\s*([A-Z0-9_,\s/]+)/i);
    const fiveVoltTolerantPins = tolPinsMatch
      ? tolPinsMatch[1]
          .split(/[,/\s]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    const defaultIoMaxV =
      explicitIoMax ??
      (/VDD\s*\+\s*0\.3\s*V/i.test(text) ? round2(vddRange.maxV + 0.3) : vddRange.maxV);

    return {
      kind: 'ic',
      partFamily: partFromText,
      vddMinV: vddRange.minV,
      vddMaxV: vddRange.maxV,
      nominalVddV: vddRange.maxV <= 3.6 ? 3.3 : vddRange.maxV >= 4.8 ? 5.0 : vddRange.maxV,
      defaultIoMaxV,
      fiveVoltTolerantPins,
      vddPins: ['VDD', 'VCC', '3V3', '5V'],
      gndPins: ['GND', 'VSS'],
      requiresDecoupling: true,
      notes: 'Extracted from datasheet text',
    };
  }

  return null;
}

export interface OnlineEnrichOptions {
  runner?: LcedaRunner;
  saveToCache?: boolean;
  timeoutMs?: number;
}

/**
 * Query JLCEDA Pro `LIB_Device.getByLcscIds` / `search` in a headless CLI session
 * to populate `lcscMetadata` inside `circuitguard.specs.json`.
 */
export async function enrichProjectOnlineViaCli(
  projectPathOrDir: string,
  options: OnlineEnrichOptions = {},
): Promise<{ cache: SpecCacheFile; cachePath: string | null; fetchedCount: number }> {
  const hsg = buildHardwareSemanticGraph(projectPathOrDir);
  const existingCache = loadSpecCache(hsg.projectDir);

  const lcscIds = Array.from(
    new Set(
      hsg.components
        .map((c) => c.lcscPart?.trim().toUpperCase())
        .filter((id): id is string => Boolean(id && /^C\d+$/i.test(id))),
    ),
  );

  const mpnFallbacks = Array.from(
    new Set(
      hsg.components
        .filter((c) => !c.lcscPart && c.mpn && c.mpn.trim().length >= 3)
        .map((c) => c.mpn!.trim())
        .filter((mpn) => !/^(R|C|L)?\d+(?:R|K|M|uF|nF|pF)?$/i.test(mpn)),
    ),
  ).slice(0, 10);

  if (lcscIds.length === 0 && mpnFallbacks.length === 0) {
    const cachePath = options.saveToCache ? saveSpecCache(hsg.projectDir, existingCache) : null;
    return { cache: existingCache, cachePath, fetchedCount: 0 };
  }

  const runner = options.runner ?? new LcedaRunner({ timeoutMs: options.timeoutMs ?? 120_000 });
  const opened = runner.open(hsg.eprj3Path, true);
  if (!opened.ok || !opened.value?.sessionId) {
    throw new Error(`Failed to open headless CLI session for LIB_Device enrichment: ${JSON.stringify(opened.error)}`);
  }

  const sessionId = opened.value.sessionId;
  let fetchedCount = 0;
  try {
    const code = `
const sleep = (ms) => new Promise((r) => eda.sys_Timer.setTimeoutTimer('enr-' + Math.random(), ms, r));
for (let i = 0; i < 30; i++) {
  const cur = await eda.dmt_Project.getCurrentProjectInfo();
  if (cur && cur.uuid) {
    await eda.dmt_Project.waitForReady(cur.uuid, 30000);
    break;
  }
  await sleep(500);
}

const mapDevice = (fallbackCid, item) => {
  const prop = item.otherProperty && typeof item.otherProperty === 'object' ? item.otherProperty : {};
  return {
    lcscPart: String(prop['Supplier Part'] || item.supplierId || fallbackCid).toUpperCase(),
    mpn: prop['Manufacturer Part'] || item.mpn || item.manufacturerPartNumber || item.name || null,
    manufacturer: prop['Manufacturer'] || item.manufacturer || item.brand || null,
    packageName: prop['Supplier Footprint'] || item.footprintName || item.package || null,
    partClass: prop['JLCPCB Part Class'] || item.partClass || (item.isBasic ? 'Basic Part' : null),
    value: prop['Value'] || prop['LCSC Part Name'] || item.value || null,
    voltageRatingRaw: prop['Voltage Rating'] || prop['Voltage Rated'] || null,
    datasheetUrl: prop['Datasheet'] || null,
    description: item.description || prop['LCSC Part Name'] || item.title || null,
    deviceUuid: item.uuid || null,
    libraryUuid: item.libraryUuid || null,
  };
};

const lcscIds = ${JSON.stringify(lcscIds)};
const mpnFallbacks = ${JSON.stringify(mpnFallbacks)};
const out = {};

for (const cid of lcscIds) {
  try {
    const res = await eda.lib_Device.getByLcscIds(cid);
    const item = Array.isArray(res) ? res[0] : res;
    if (item && typeof item === 'object') {
      out[cid] = mapDevice(cid, item);
    }
  } catch {
    // ignore offline/miss per part to keep non-hallucination fallback intact
  }
}

for (const mpn of mpnFallbacks) {
  try {
    const list = await eda.lib_Device.search(mpn, undefined, undefined, undefined, 3, 1);
    const match = Array.isArray(list)
      ? list.find((it) => {
          const sid = String(it?.supplierId || '');
          const name = String(it?.name || '');
          return /^C\\d+$/i.test(sid) && name.toUpperCase().includes(mpn.toUpperCase());
        })
      : null;
    if (match?.supplierId) {
      const cid = String(match.supplierId).toUpperCase();
      if (!out[cid]) {
        const res = await eda.lib_Device.getByLcscIds(cid);
        const item = Array.isArray(res) ? res[0] : res;
        if (item && typeof item === 'object') {
          out[cid] = mapDevice(cid, item);
        }
      }
    }
  } catch {
    // ignore search miss/offline
  }
}

return out;
`;
    const inv = runner.invoke<Record<string, LcscDeviceMetadata>>(sessionId, code, options.timeoutMs ?? 90_000);
    if (inv.ok && inv.value) {
      for (const [cid, meta] of Object.entries(inv.value)) {
        const descText = `${meta.value ?? ''} ${meta.description ?? ''} ${meta.mpn ?? ''}`;
        const parsedV = parseVoltageVolts(meta.voltageRatingRaw, descText);
        existingCache.lcscMetadata[cid.toUpperCase()] = {
          ...meta,
          lcscPart: cid.toUpperCase(),
          ratedVoltageV: meta.ratedVoltageV ?? parsedV,
        };
        fetchedCount++;
      }
    }
  } finally {
    runner.closeSession(sessionId, true);
  }

  existingCache.updatedAt = new Date().toISOString();
  const cachePath = options.saveToCache !== false ? saveSpecCache(hsg.projectDir, existingCache) : null;
  return { cache: existingCache, cachePath, fetchedCount };
}
