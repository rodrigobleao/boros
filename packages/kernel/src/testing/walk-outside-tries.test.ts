import * as fc from "fast-check";
import { expect, it } from "vitest";
import { choices, plan, policy } from "./arbitraries.ts";
import { outsideTriesSaidBy } from "./outside-tries.ts";
import { walk } from "./walk.ts";

const WALKS = { numRuns: 1_500, seed: 1 };

it("a walk tries a stream stopped from outside again, by its gates and by a run, for each reason to do so now", async () => {
  const drawn = await fc.sample(fc.tuple(plan, policy, choices), WALKS);
  const tries = drawn
    .flatMap(([steps, limits, picks]) => walk(steps, limits, picks, true))
    .flatMap(({ events }) => outsideTriesSaidBy(events));
  expect(new Set(tries.map(({ asksAgain }) => asksAgain))).toEqual(new Set(["gates", "run"]));
  expect(new Set(tries.map(({ because }) => because.kind))).toEqual(
    new Set(["wait_over", "gone_on_trunk", "gone_on_stream"]),
  );
});
