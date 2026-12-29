import type { Mutant } from "../mutants/mutant.ts";
import type { PreparedTest } from "../runs/outcome.ts";
import type { Wrong } from "../runs/wrong.ts";

export const CART = "packages/cart";
export const STOCK = "packages/stock";
export const PRICE = "packages/cart/src/price.ts";
export const TOTAL = "packages/cart/src/total.ts";

export function wrongChangeAt(
  file: string,
  start: number,
  scope: number,
  others: Partial<Mutant> = {},
): Wrong {
  const place = { file, line: 1, scope, start, end: start + 4, at: start };
  const mutant: Mutant = { ...place, kind: "condition", replacement: "true", shown: "made true", ...others };
  return { mutant, text: `the code of ${file}`, inPackage: CART };
}

export function passingTest(
  file: string,
  ms: number,
  reached: readonly string[],
  inPackage = CART,
): PreparedTest {
  return { kind: "passing", file, inPackage, ms, reached: new Set(reached) };
}
