export function total(prices: readonly number[]): number {
  const sum = prices.reduce((left, right) => left + right, 0);
  return sum;
}

export function count(prices: readonly number[]): number {
  let seen = 0;
  for (const _ of prices) seen += 1;
  return seen;
}
