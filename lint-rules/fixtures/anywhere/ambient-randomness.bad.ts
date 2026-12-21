export function coin(): boolean {
  const half = 1 / 2;
  return Math.random() < half; // expect: boros/no-ambient-randomness
}
