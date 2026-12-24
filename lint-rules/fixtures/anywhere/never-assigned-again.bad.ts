export function total(prices: readonly number[]): number {
  let sum = prices.reduce((left, right) => left + right, 0); // expect: lint/style/useConst
  return sum;
}
