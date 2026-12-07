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

/**
 * Extract rated DC voltage (Volts) from component attribute strings such as
 * "25V", "6.3V", "10uF ±10% 25V", or "额定电压:6.3V".
 */
export function parseVoltageVolts(...candidates: Array<string | null | undefined>): number | null {
  for (const cand of candidates) {
    const raw = (cand ?? '').trim();
    if (!raw) continue;
    // Prefer explicit Vdc / rated voltage match if multiple numbers appear
    const rated = /(?:额定电压|Voltage Rating|Vdc)?[:：\s]*(\d+(?:\.\d+)?)\s*V(?:DC)?\b/i.exec(raw);
    if (rated) {
      const num = Number(rated[1]);
      if (Number.isFinite(num) && num > 0) return num;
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
