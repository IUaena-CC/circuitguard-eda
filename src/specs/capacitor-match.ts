import type { EnrichedComponent } from './enricher.ts';

// Nominal LCSC data. These checks do not qualify bias derating, ESR or ripple current.
const catalog = [
  { id: 'C29823', packageName: '1206', farads: 4.7e-6, volts: 50 },
  { id: 'C15850', packageName: '0805', farads: 10e-6, volts: 25 },
  { id: 'C14663', packageName: '0603', farads: 100e-9, volts: 50 },
];

type Nominal = Pick<EnrichedComponent, 'packageName' | 'capacitanceFarads'>;

export function matchCapacitor(part: Nominal, minVolts: number) {
  const c = part.capacitanceFarads;
  if (c === null || !Number.isFinite(c) || c <= 0 || !Number.isFinite(minVolts) || minVolts <= 0) return;
  return catalog.find((item) => item.packageName === part.packageName &&
    Math.abs(c - item.farads) <= item.farads * 1e-9 && item.volts >= minVolts);
}

export function verifyCapacitorReplacement(
  before: EnrichedComponent, after: EnrichedComponent | undefined, minVolts: number,
): boolean {
  const expected = matchCapacitor(before, minVolts);
  return Boolean(expected && after && before.uniqueId && before.uniqueId === after.uniqueId &&
    before.designator === after.designator && after.lcscPart === expected.id &&
    matchCapacitor(after, minVolts)?.id === expected.id && after.ratedVoltageV === expected.volts);
}
