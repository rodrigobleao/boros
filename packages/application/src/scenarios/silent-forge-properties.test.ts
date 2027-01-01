import { MINUTES_PER_HOUR, MS_PER_MINUTE } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { positionsInEntryLine } from "../merge/entry-line.ts";
import { streamsOf } from "../service/front.ts";
import { runUntilIdle } from "../service/run.ts";
import { entriesInOrder, first, second } from "../testing/entry-line.ts";
import type { TestApplication } from "../testing/fakes.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf } from "../testing/requests.ts";
import { readPendingEffects, shopSilentAt, WAITS_FOR_FORGE } from "../testing/silent-forge.ts";

const streams = [first, second];
const LONGEST_SLEEP_MS = MINUTES_PER_HOUR * MS_PER_MINUTE;
const LIVES = 15;

const looks = fc.array(
  fc.record({
    sleptMs: fc.oneof(fc.integer({ min: 0, max: 20_000 }), fc.integer({ min: 0, max: LONGEST_SLEEP_MS })),
    isNewBoros: fc.boolean(),
  }),
  { minLength: 1, maxLength: 12 },
);

describe.each(WAITS_FOR_FORGE)("any sequence of reads without an answer, in $wait", (waited) => {
  const readWhatMayNotChange = async (app: TestApplication) => ({
    logs: [await historyOf(app, first), await historyOf(app, second)],
    line: [...(await positionsInEntryLine(app, await streamsOf(app, waited.project)))],
    effects: (await readPendingEffects(app)).map(({ id, effect }) => ({ id, effect })),
    entered: entriesInOrder(app),
  });

  it("parks no stream, changes no line, writes no event and asks for no second round", async () => {
    await fc.assert(
      fc.asyncProperty(looks, async (sequence) => {
        const shop = shopSilentAt(waited);
        const { clock, checks } = shop;
        let boros = shop.app;
        for (const id of streams) await plan(boros, id, oneStep);
        await runUntilIdle(boros);
        const before = await readWhatMayNotChange(boros);
        const asked = new Set(checks.judged);
        expect(checks.failedReads.length).toBeGreaterThan(0);

        for (const [index, { sleptMs, isNewBoros }] of sequence.entries()) {
          clock.advance(sleptMs);
          if (isNewBoros) boros = shop.startBoros(`boros-${index}`);
          await runUntilIdle(boros);
          expect(await readWhatMayNotChange(boros)).toEqual(before);
          expect(new Set(checks.judged)).toEqual(asked);
        }

        checks.answerAgain();
        await runPastPauses(boros, clock);
        for (const id of streams)
          expect(await statusOf(boros, id)).toMatchObject({
            status: "merged",
            trunk: { verdict: "green" },
          });
      }),
      { numRuns: LIVES },
    );
  });
});
