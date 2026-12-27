const HALF = 2;

export function medianOf(values: readonly number[]): number | undefined {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = sorted.slice(Math.ceil(sorted.length / HALF) - 1, Math.floor(sorted.length / HALF) + 1);
  if (middle.length === 0) return undefined;
  return middle.reduce((sum, value) => sum + value) / middle.length;
}
