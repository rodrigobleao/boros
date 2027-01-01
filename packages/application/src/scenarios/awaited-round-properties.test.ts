import { MS_PER_MINUTE } from "@boros/kernel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ForgeGaveNoAnswer } from "../gates/remote-checks.ts";
import type { PendingEffect } from "../ports.ts";
import { runUntilIdle } from "../service/run.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";
import { type FateOfPush, recordRoundsReceived } from "../testing/rounds-received.ts";
import {
  CALL_WITHOUT_ANSWER,
  readOnlyPendingEffect,
  shopSilentAt,
  WAITS_FOR_FORGE,
} from "../testing/silent-forge.ts";

const LONGEST_PAUSE_MS = 5 * MS_PER_MINUTE;
const LIVES = 40;

type Try = {
  readonly isLookAnswered: boolean;
  readonly push: FateOfPush;
  readonly doesTrunkMove: boolean;
  readonly isNewBoros: boolean;
};

const ALL_ANSWERED: Try = {
  isLookAnswered: true,
  push: "answered",
  doesTrunkMove: false,
  isNewBoros: false,
};

const tries = fc.array(
  fc.record({
    isLookAnswered: fc.boolean(),
    push: fc.constantFrom<FateOfPush>("answered", "lost_on_the_way", "taken_without_answer"),
    doesTrunkMove: fc.boolean(),
    isNewBoros: fc.boolean(),
  }),
  { minLength: 1, maxLength: 8 },
);

const LOST_AND_MOVED: Try[] = [
  { ...ALL_ANSWERED, push: "lost_on_the_way", doesTrunkMove: true },
  { ...ALL_ANSWERED, push: "taken_without_answer", doesTrunkMove: true },
  { ...ALL_ANSWERED, isLookAnswered: false, doesTrunkMove: true, isNewBoros: true },
  { ...ALL_ANSWERED, doesTrunkMove: true },
];

const waitsForChecks = WAITS_FOR_FORGE.filter(({ effect }) => effect.kind === "AwaitChecks");

type Waited = (typeof WAITS_FOR_FORGE)[number];

function isWaitOf(waited: Waited, { effect }: PendingEffect): boolean {
  return (
    effect.kind === "AwaitChecks" && "purpose" in waited.effect && effect.purpose === waited.effect.purpose
  );
}

function shopWithTriesOf(waited: Waited, opening: Try) {
  const shop = shopSilentAt(waited);
  const { world } = shop;
  const underWay = { now: opening };
  const received = recordRoundsReceived(shop, (wait) =>
    isWaitOf(waited, wait) ? underWay.now.push : "answered",
  );
  const { findOfferedRound } = world;
  world.findOfferedRound = async (...asked) => {
    if (!underWay.now.isLookAnswered && isWaitOf(waited, await readOnlyPendingEffect(shop)))
      throw new ForgeGaveNoAnswer(CALL_WITHOUT_ANSWER);
    return findOfferedRound(...asked);
  };
  return { ...shop, underWay, received };
}

describe.each(waitsForChecks)("any tries of $wait at a forge that gives no answer", (waited) => {
  it("give the forge one commit for the round, whatever was lost and however the trunk moved, and that is the one judged", async () => {
    await fc.assert(
      fc.asyncProperty(tries, async ([opening = ALL_ANSWERED, ...others]) => {
        const shop = shopWithTriesOf(waited, opening);
        const { world, clock, checks, underWay, received } = shop;
        const { repository } = world.memory;
        let boros = shop.app;
        await plan(boros, stream, oneStep);
        await runUntilIdle(boros);
        const { id } = await readOnlyPendingEffect(boros);

        for (const [index, next] of [...others, ALL_ANSWERED].entries()) {
          if (underWay.now.doesTrunkMove) repository.land(`notes-${index}.txt`, "from elsewhere\n");
          if (next.isNewBoros) boros = shop.startBoros(`boros-${index}`);
          underWay.now = next;
          clock.advance(LONGEST_PAUSE_MS);
          await runUntilIdle(boros);
          expect((await readOnlyPendingEffect(boros)).id).toBe(id);
        }

        const round = received.get(id);
        expect(round?.size).toBe(1);
        expect(new Set(checks.failedReads.map(({ commit }) => commit))).toEqual(round);
        checks.answerAgain();
        await runPastPauses(boros, clock);
        expect((await statusOf(boros, stream)).status).toBe("merged");
        const rounds = [...received.values()].map((commits) => [...commits]);
        for (const commits of rounds) expect(commits).toHaveLength(1);
        expect(rounds.flat().some((commit) => repository.holdSameFiles(commit, world.trunk))).toBe(true);
      }),
      { numRuns: LIVES, examples: [[LOST_AND_MOVED]] },
    );
  });
});
