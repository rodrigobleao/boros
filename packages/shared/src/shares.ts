/**
 * Linked "mixer" sliders: shares always sum to 100.
 * Setting one slider redistributes the difference across the others proportionally to their current values
 * (or evenly when all others are zero).
 */
export function rebalanceShares(
  shares: Record<string, number>,
  changed: string,
  value: number,
): Record<string, number> {
  const keys = Object.keys(shares);
  if (!keys.includes(changed)) throw new Error(`unknown share: ${changed}`);
  const target = clamp(value, 0, 100);
  if (keys.length === 1) return { [changed]: 100 };

  const others = keys.filter((k) => k !== changed);
  const remaining = 100 - target;
  const othersTotal = others.reduce((sum, k) => sum + (shares[k] ?? 0), 0);

  const result: Record<string, number> = { [changed]: target };
  for (const k of others) {
    result[k] = othersTotal > 0 ? ((shares[k] ?? 0) / othersTotal) * remaining : remaining / others.length;
  }
  return roundToHundred(result, changed);
}

/** Normalize arbitrary non-negative weights to integers summing to 100. */
export function normalizeShares(shares: Record<string, number>): Record<string, number> {
  const keys = Object.keys(shares);
  if (keys.length === 0) return {};
  const total = keys.reduce((s, k) => s + Math.max(0, shares[k] ?? 0), 0);
  const raw: Record<string, number> = {};
  for (const k of keys) raw[k] = total > 0 ? (Math.max(0, shares[k] ?? 0) / total) * 100 : 100 / keys.length;
  return roundToHundred(raw);
}

function roundToHundred(values: Record<string, number>, keep?: string): Record<string, number> {
  const keys = Object.keys(values);
  const floored: Record<string, number> = {};
  let sum = 0;
  for (const k of keys) {
    floored[k] = Math.floor(values[k] ?? 0);
    sum += floored[k];
  }
  // Largest remainder method; never adjust the slider the user is holding when possible.
  const order = keys
    .filter((k) => k !== keep)
    .sort((a, b) => ((values[b] ?? 0) % 1) - ((values[a] ?? 0) % 1));
  let i = 0;
  while (sum < 100 && order.length > 0) {
    const k = order[i % order.length] as string;
    floored[k] = (floored[k] ?? 0) + 1;
    sum++;
    i++;
  }
  if (sum < 100 && keep) floored[keep] = (floored[keep] ?? 0) + (100 - sum);
  return floored;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}
