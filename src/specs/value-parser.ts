/**
 * Parse resistance values from strings like "5.1kΩ", "4K7", "100R", "10MΩ",
 * or fallback to standard 3/4-digit SMD codes inside resistor MPNs (e.g. 0603WAF5101T5E).
 */
export function parseResistanceOhms(
  valueStr?: string | null,
  mpnFallback?: string | null,
): number | null {
  const raw = (valueStr ?? '').trim();
  if (raw) {
    if (/^(NC|DNP|DO NOT POPULATE|NONE|UNPOPULATED)$/i.test(raw)) return null;
    if (/^(JUMPER|000|0000|0R0*|0Ω)$/i.test(raw)) return 0;

    // Shorthand like 4K7, 5R1, 1M2
    const shorthand = /^(\d+)[rR](\d+)$/.exec(raw);
    if (shorthand) return Number(`${shorthand[1]}.${shorthand[2]}`);

    const shorthandK = /^(\d+)[kK](\d+)$/.exec(raw);
    if (shorthandK) return Number(`${shorthandK[1]}.${shorthandK[2]}`) * 1e3;

    const shorthandM = /^(\d+)[mM](\d+)$/.exec(raw);
    if (shorthandM) return Number(`${shorthandM[1]}.${shorthandM[2]}`) * 1e6;

    const match = /(-?\d+(?:\.\d+)?)\s*(mΩ|mOhm|GΩ|G|MΩ|M|kΩ|KΩ|k|K|Ω|Ohm|ohm|R)?/i.exec(raw);
    if (match) {
      const num = Number(match[1]);
      if (Number.isFinite(num)) {
        const unit = (match[2] ?? '').trim();
        if (!unit || unit === 'R' || unit === 'r' || unit === 'Ω' || unit.toLowerCase() === 'ohm') {
          return num;
        }
        if (unit === 'mΩ' || unit === 'mOhm') return num * 1e-3;
        if (unit === 'k' || unit === 'K' || unit === 'kΩ' || unit === 'KΩ') return num * 1e3;
        if (unit === 'M' || unit === 'MΩ') return num * 1e6;
        if (unit === 'G' || unit === 'GΩ') return num * 1e9;
      }
    }
  }

  const mpn = (mpnFallback ?? '').trim();
  if (mpn) {
    // 4-digit EIA code inside Yageo/UniOhm MPNs, e.g. 0603WAF5101T5E -> 510 * 10^1 = 5100
    const eia4 = /(?:WAF|WF|RC\d{4}[FR]R-\d{2})?(\d{3})(\d)[A-Z0-9]{0,4}$/.exec(mpn);
    if (eia4 && /(?:0201|0402|0603|0805|1206|WAF|RC)/i.test(mpn)) {
      return Number(eia4[1]) * Math.pow(10, Number(eia4[2]));
    }
    const rCode = /(\d+)R(\d+)/i.exec(mpn);
    if (rCode) return Number(`${rCode[1]}.${rCode[2]}`);
    if (/(?:0201|0402|0603|0805|1206|WAF|RC).*?(?:0R[A-Z]?|0000?)\b/i.test(mpn)) return 0;
  }

  return null;
}

/**
 * Parse capacitance in Farads from strings like "100nF", "10uF", "0.1µF", "22pF".
 */
export function parseCapacitanceFarads(
  valueStr?: string | null,
  descFallback?: string | null,
): number | null {
  for (const cand of [valueStr, descFallback]) {
    const raw = (cand ?? '').trim();
    if (!raw) continue;
    const match = /(\d+(?:\.\d+)?)\s*(pF|nF|uF|µF|μF|mF|F)\b/i.exec(raw);
    if (match) {
      const num = Number(match[1]);
      if (!Number.isFinite(num)) continue;
      const u = match[2].toLowerCase().replace('µ', 'u').replace('μ', 'u');
      if (u === 'pf') return num * 1e-12;
      if (u === 'nf') return num * 1e-9;
      if (u === 'uf') return num * 1e-6;
      if (u === 'mf') return num * 1e-3;
      if (u === 'f') return num;
    }
  }
  return null;
}

const VOLTAGE_RANGE_RE =
  /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*V?\s*(?:to|~|–|—|-)\s*(\d+(?:\.\d+)?)\s*V(?:DC)?\b/i;

const NON_RATING_VOLTAGE_FRAGMENT_RE =
  /(?:Voltage\s*-\s*Forward(?:\s*\(Vf\))?|Forward\s+Voltage(?:\s*\(Vf\))?|正向压降(?:\s*\(Vf\))?|\bVf\b|Output\s+Voltage|输出电压|\bVout\b|Overload\s+Voltage(?:\s*\(Max\))?|过载电压|Voltage\s+Dropout|压差)\s*[:=：]?\s*\d+(?:\.\d+)?\s*V?(?:\s*(?:to|~|–|—|-)\s*\d+(?:\.\d+)?\s*V)?(?:\s*@\s*\([^)]*\))?/gi;

/**
 * Parse a voltage range (e.g. "2.7V~5.5V", "2V to 15V", "4V-8V") into min/max Volts.
 */
export function parseVoltageRangeVolts(
  ...candidates: Array<string | null | undefined>
): { minV: number; maxV: number } | null {
  for (const cand of candidates) {
    const raw = (cand ?? '').trim();
    if (!raw) continue;
    const m = VOLTAGE_RANGE_RE.exec(raw);
    if (!m) continue;
    const minV = Number(m[1]);
    const maxV = Number(m[2]);
    if (Number.isFinite(minV) && Number.isFinite(maxV) && maxV > minV && minV >= 0) {
      return { minV, maxV };
    }
  }
  return null;
}

/**
 * Parse a voltage value only when preceded by an explicit semantic label
 * (e.g. `Rated Voltage (Max)`, `额定电压`, `最大工作电压`, `VCEO`).
 * Rejects bare ranges like "2.7V~5.5V" so min values are never mistaken for ratings.
 */
export function parseLabeledVoltageVolts(
  candidates: Array<string | null | undefined>,
  labelPattern: RegExp,
): number | null {
  for (const cand of candidates) {
    const raw = (cand ?? '').trim();
    if (!raw) continue;
    const m = labelPattern.exec(raw);
    if (!m || !m[1]) continue;
    const num = Number(m[1]);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
}

/**
 * Extract rated DC voltage (Volts) from component attribute strings such as
 * "25V", "6.3V", "10uF ±10% 25V", or "额定电压:6.3V".
 * Refuses to scrape LED forward voltage (Vf), output voltage (Vout), overload voltage,
 * or bare supply voltage ranges (e.g. "2.7V~5.5V").
 */
export function parseVoltageVolts(...candidates: Array<string | null | undefined>): number | null {
  const labeledRatedRe =
    /(?:额定电压|Voltage\s+Rating|Voltage\s+Rated|Rated\s+Voltage(?:\s*\(Max\))?|最大工作电压|最高工作电压|工作电压|反向耐压|反向击穿电压|集射极击穿电压(?:\s*\(Vceo\))?|漏源电压(?:\s*\(Vdss?\))?|VCEO|VDC)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*V(?:DC)?\b(?!\s*(?:~|to|–|—|-)\s*\d)/i;

  for (const cand of candidates) {
    const raw = (cand ?? '').trim();
    if (!raw) continue;

    // 1. Prefer explicit semantic rating label first (excluding ranges).
    const labeled = labeledRatedRe.exec(raw);
    if (labeled) {
      const num = Number(labeled[1]);
      if (Number.isFinite(num) && num > 0) return num;
    }

    // 2. Strip known non-rating segments (Vf, Vout, overload voltage, dropout) and ranges.
    const cleaned = raw
      .replace(NON_RATING_VOLTAGE_FRAGMENT_RE, ' ')
      .replace(new RegExp(VOLTAGE_RANGE_RE.source, 'gi'), ' ')
      .trim();
    if (!cleaned) continue;

    // Avoid scraping the first voltage out of multi-voltage active-IC summaries like "3.3V 1A 15V".
    const allVolts = Array.from(cleaned.matchAll(/(\d+(?:\.\d+)?)\s*V(?:DC)?\b/gi))
      .map((m) => Number(m[1]))
      .filter((v) => Number.isFinite(v) && v > 0);
    if (allVolts.length === 1) {
      return allVolts[0];
    }
  }
  return null;
}

/**
 * Parse inductance in Henries from strings like "2.2uH", "4.7µH", "100nH".
 */
export function parseInductanceHenries(
  valueStr?: string | null,
  descFallback?: string | null,
): number | null {
  for (const cand of [valueStr, descFallback]) {
    const raw = (cand ?? '').trim();
    if (!raw) continue;
    const match = /(\d+(?:\.\d+)?)\s*(nH|uH|µH|μH|mH|H)\b/i.exec(raw);
    if (match) {
      const num = Number(match[1]);
      if (!Number.isFinite(num)) continue;
      const u = match[2].toLowerCase().replace('µ', 'u').replace('μ', 'u');
      if (u === 'nh') return num * 1e-9;
      if (u === 'uh') return num * 1e-6;
      if (u === 'mh') return num * 1e-3;
      if (u === 'h') return num;
    }
  }
  return null;
}
