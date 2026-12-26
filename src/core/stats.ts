// Small statistics helpers. Kept separate so they can be unit tested.

/** 95% Wilson score interval for a proportion. Safer than the plain ± formula on small samples. */
export function wilson(successes: number, n: number, z = 1.96): { low: number; high: number; p: number } {
  if (n <= 0) return { low: 0, high: 1, p: 0 };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin), p };
}

/**
 * z statistic for the difference between two proportions (a - b), using the
 * pooled standard error. |z| >= 1.96 is roughly "95% sure the difference is real".
 */
export function twoProportionZ(successA: number, nA: number, successB: number, nB: number): number {
  if (nA <= 0 || nB <= 0) return 0;
  const pA = successA / nA;
  const pB = successB / nB;
  const pooled = (successA + successB) / (nA + nB);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / nA + 1 / nB));
  return se === 0 ? 0 : (pA - pB) / se;
}

export const Z_95 = 1.96;
