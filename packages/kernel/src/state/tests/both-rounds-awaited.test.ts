import { expect, it } from "vitest";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { awaitingBothRounds, awaitingOnly, SIDES, toldBy } from "../../testing/both-rounds.ts";
import { passed } from "../../testing/telling.ts";
import { areBothRoundsAwaited } from "../evolution.ts";

it("the checks and the unheld gates are both awaited until the first of the two passes", () => {
  const both = awaitingBothRounds();
  expect(areBothRoundsAwaited(both)).toBe(true);
  for (const side of SIDES) {
    expect(areBothRoundsAwaited(toldBy(side, TEST_POLICY, both, passed).after)).toBe(false);
    expect(areBothRoundsAwaited(awaitingOnly(side))).toBe(false);
  }
});
