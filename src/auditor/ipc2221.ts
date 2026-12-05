function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Compute minimum external-layer PCB copper trace width (mil) using IPC-2221
 * for a given DC current (Amps), allowable temperature rise (deg C, default 10C),
 * and copper weight (oz/ft^2, default 1 oz = 1.378 mil thickness).
 */
export function computeIpc2221OuterWidthMil(
  currentAmps: number,
  tempRiseC = 10,
  copperOz = 1,
): number {
  if (!Number.isFinite(currentAmps) || currentAmps <= 0) return 0;
  const k = 0.048;
  const b = 0.44;
  const c = 0.725;
  const thicknessMil = copperOz * 1.378;
  const areaMil2 = Math.pow(currentAmps / (k * Math.pow(tempRiseC, b)), 1 / c);
  return round2(areaMil2 / thicknessMil);
}

/**
 * Compute maximum safe DC current (Amps) for an external-layer PCB trace width (mil)
 * using IPC-2221 at a given temperature rise (deg C, default 10C) and copper weight.
 */
export function computeIpc2221MaxCurrentAmps(
  widthMil: number,
  tempRiseC = 10,
  copperOz = 1,
): number {
  if (!Number.isFinite(widthMil) || widthMil <= 0) return 0;
  const k = 0.048;
  const b = 0.44;
  const c = 0.725;
  const thicknessMil = copperOz * 1.378;
  const areaMil2 = widthMil * thicknessMil;
  return round2(k * Math.pow(tempRiseC, b) * Math.pow(areaMil2, c));
}
