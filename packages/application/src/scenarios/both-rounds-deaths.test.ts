import { describe, expect, it } from "vitest";
import type { PendingEffect } from "../ports.ts";
import { releaseStranded } from "../service/stranded.ts";
import { REMOTE_REFUSES, workByHand, workUntilRemoteIsAsked } from "../testing/both-rounds-by-hand.ts";
import { letWorkSettle, statusOf, stream, tell } from "../testing/requests.ts";

type Work = Awaited<ReturnType<typeof workUntilRemoteIsAsked>>;

const WAYS_TO_THE_LAST_QUESTION = [
  { asked: "for the first time", times: 1, comeToIt: async () => {} },
  {
    asked: "again after a doubt",
    times: 2,
    comeToIt: async ({ remote }: Work) => {
      remote.answer(1, REMOTE_REFUSES);
      await remote.untilAsked(2);
    },
  },
  {
    asked: "again after the stream was taken up again",
    times: 2,
    comeToIt: async ({ app, remote, lastGates, working }: Work) => {
      await tell(app, stream, { type: "CancelStream" });
      remote.answer(1, REMOTE_REFUSES);
      await working;
      await tell(app, stream, { type: "ResumeStream" });
      workByHand(app);
      await remote.untilAsked(2);
      await lastGates.untilAsked(2);
    },
  },
];

describe.each(WAYS_TO_THE_LAST_QUESTION)("the forge, asked $asked beside the unheld gates", (way) => {
  it.each([
    { meanwhile: "the unheld gates passed", isPassed: true },
    { meanwhile: "the unheld gates still ran", isPassed: false },
  ])("is asked about that same commit after a death, when $meanwhile", async ({ isPassed }) => {
    const work = await workUntilRemoteIsAsked();
    const { app, remote, lastGates, dieAndStartAgain } = work;
    await way.comeToIt(work);
    expect(remote.askedAbout).toHaveLength(way.times);
    expect(new Set(remote.askedAbout).size).toBe(way.times);
    const rounds = lastGates.askedAbout.length;
    if (isPassed) lastGates.answer(rounds);
    await letWorkSettle();

    const next = dieAndStartAgain();
    await remote.untilAsked(way.times + 1);
    expect(remote.askedAbout.at(-1)).toBe(remote.askedAbout.at(-2));
    remote.answer(way.times + 1);
    if (!isPassed) {
      await lastGates.untilAsked(rounds + 1);
      lastGates.answer(rounds + 1);
    }
    await next.working;
    expect(lastGates.askedAbout).toHaveLength(isPassed ? rounds : rounds + 1);
    expect(app.world.trunk).toBe(lastGates.askedAbout.at(-1));
  });
});

describe("a stream that waits for both sides", () => {
  it.each([
    { side: "the remote", isLost: ({ effect }: PendingEffect) => effect.kind === "AwaitChecks" },
    { side: "the unheld gates", isLost: ({ effect }: PendingEffect) => effect.kind === "RunGates" },
  ])("is parked, saying so, when nothing is going to answer for $side", async ({ isLost }) => {
    const { app } = await workUntilRemoteIsAsked();
    expect(await releaseStranded(app)).toBe(0);
    expect((await statusOf(app, stream)).status).toBe("reverifying");
    await app.store.transaction(async (tx) => {
      for (const each of await tx.pendingEffects()) if (isLost(each)) await tx.completeEffect(each.id);
    });

    expect(await releaseStranded(app)).toBe(1);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: "The stream waited for an answer that nothing was going to give.",
    });
  });
});
