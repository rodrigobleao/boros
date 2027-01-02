import type { StreamId } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ahead,
  EVERY_CHECK,
  listEntriesByTurnInLine,
  listOrderOfEntry,
  nameStreams,
  openShopBehindOne,
} from "../testing/entries-watched.ts";
import { REFUSED_FOR_CERTAIN } from "../testing/entry-line.ts";
import { statusOf } from "../testing/requests.ts";

const LIVES_TRIED_OF_EACH_NUMBER = 8;

type Happening = "passes" | "refuses" | "trunk_moves";

const happenings = (refusals: number): fc.Arbitrary<Happening[]> =>
  fc.array(
    fc.oneof(
      { weight: 6, arbitrary: fc.constant("passes" as const) },
      { weight: refusals, arbitrary: fc.constant("refuses" as const) },
      { weight: 1, arbitrary: fc.constant("trunk_moves" as const) },
    ),
    { maxLength: 12 },
  );

const lives = fc.record({
  streams: fc.integer({ min: 2, max: 4 }),
  nextNumber: fc.integer({ min: 1, max: 4 }),
  remote: happenings(2),
  sandbox: happenings(1),
  tests: happenings(1),
  movesBeforeEntry: fc.array(fc.boolean(), { maxLength: 4 }),
});

type Life = typeof lives extends fc.Arbitrary<infer Lived> ? Lived : never;

const ALL_PASSES: Life = {
  streams: 4,
  nextNumber: 2,
  remote: [],
  sandbox: [],
  tests: [],
  movesBeforeEntry: [],
};
const REFUSED_AND_MOVED: Life = { ...ALL_PASSES, remote: ["refuses"], movesBeforeEntry: [false, true] };

async function live(
  number: number,
  life: Life,
  seen: { together: number; refusedTogether: number; movedOutside: number },
) {
  const shop = await openShopBehindOne(nameStreams(life.streams), number);
  const { app, watched, startBoros, goOn } = shop;
  const left = { remote: [...life.remote], sandbox: [...life.sandbox], tests: [...life.tests] };
  const moves = [...life.movesBeforeEntry];
  const moveTrunkFromOutside = () => {
    seen.movedOutside += 1;
    app.world.memory.repository.land(`notes-${seen.movedOutside}.txt`, "from elsewhere\n");
  };
  const isRefused = (check: keyof typeof left, holds: readonly StreamId[]): boolean => {
    const next = left[check].shift();
    if (next === "trunk_moves") moveTrunkFromOutside();
    if (next === "refuses" && holds.length > 1 && check !== "tests") seen.refusedTogether += 1;
    return next === "refuses";
  };
  watched.onRemote = (holds) => (isRefused("remote", holds) ? REFUSED_FOR_CERTAIN : { kind: "passed" });
  watched.onGate = (gate, holds) =>
    isRefused(gate === "sandbox" ? gate : "tests", holds)
      ? { kind: "refused", printed: "it does not add up" }
      : { kind: "passed" };
  watched.beforeTrunkMoves = () => {
    if (moves.shift()) moveTrunkFromOutside();
  };
  await goOn();
  await goOn(startBoros("next", life.nextNumber));
  for (const { entered } of watched.moves) if (entered.length > 1) seen.together += 1;
  return shop;
}

describe("streams that enter together as the policy says, whatever the gates, the rounds and the trunk do", () => {
  it.each([2, 3, 4])(
    "enter in the order of the line, on a trunk that only moves to what passed every check, with the number %i",
    async (number) => {
      const seen = { together: 0, refusedTogether: 0, movedOutside: 0 };
      await fc.assert(
        fc.asyncProperty(lives, async (life) => {
          const { app, watched } = await live(number, life, seen);
          const most = Math.max(number, life.nextNumber);
          for (const { entered, passed } of watched.moves) {
            expect(passed).toEqual(EVERY_CHECK);
            expect(entered.length).toBeLessThanOrEqual(most);
          }
          const order = await listOrderOfEntry(app);
          expect(order).toEqual(await listEntriesByTurnInLine(app));
          expect(watched.moves.flatMap(({ entered }) => entered).toSorted()).toEqual(order.toSorted());
          for (const stream of [ahead, ...nameStreams(life.streams)]) {
            const { status } = await statusOf(app, stream);
            expect(status).toBe(order.includes(stream) ? "merged" : "parked");
          }
        }),
        { numRuns: LIVES_TRIED_OF_EACH_NUMBER, examples: [[ALL_PASSES], [REFUSED_AND_MOVED]] },
      );
      expect(seen.together).toBeGreaterThan(0);
      expect(seen.refusedTogether).toBeGreaterThan(0);
      expect(seen.movedOutside).toBeGreaterThan(0);
    },
  );
});
