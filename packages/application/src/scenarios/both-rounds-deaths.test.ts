import { describe, expect, it } from "vitest";
import { workOf } from "../agent/work.ts";
import type { PendingEffect } from "../ports.ts";
import { workUntilTold } from "../service/front.ts";
import { releaseStranded } from "../service/stranded.ts";
import {
  holdRunsFromNowOn,
  letStreamEnter,
  REMOTE_REFUSES,
  REMOTE_REFUSES_FOR_GOOD,
  workByHand,
  workUntilRemoteIsAsked,
} from "../testing/both-rounds-by-hand.ts";
import { historyOf, letWorkSettle, statusOf, stream, tell, until } from "../testing/requests.ts";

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

    const left = (await app.store.transaction((tx) => tx.pendingEffects())).flatMap(workOf);
    expect(await releaseStranded(app)).toBe(1);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: "The stream waited for an answer that nothing was going to give.",
    });
    const pending = await app.store.transaction((tx) => tx.pendingEffects());
    expect(pending.map(({ effect }) => effect.kind)).toEqual(["Announce"]);
    expect(app.world.stopped).toEqual(left);
  });
});

describe("a boros that dies after a refusal is recorded and before the side that is left is told to stop", () => {
  it("leaves a round that nobody waits for, which the next boros ends before anything else", async () => {
    const work = await workUntilRemoteIsAsked();
    const { app, remote, lastGates, dieAndLeaveNext } = work;
    const { listRunsHeld, letRunsGoOn } = holdRunsFromNowOn(app);
    const [round] = await app.world.list();
    const stop = app.world.stop.bind(app.world);
    const died = Promise.withResolvers<void>();
    app.world.stop = () => {
      died.resolve();
      return new Promise(() => {});
    };
    remote.answer(1, REMOTE_REFUSES_FOR_GOOD);
    await died.promise;
    const next = dieAndLeaveNext();
    app.world.stop = stop;
    const pending = await next.store.transaction((tx) => tx.pendingEffects());
    expect(pending).toEqual([]);
    expect(await app.world.list()).toEqual([round]);

    const working = workUntilTold(next, {
      before: async () => {
        expect(app.world.stopped).toEqual([round]);
        expect(await app.world.list()).toEqual([]);
        expect(listRunsHeld()).toEqual([]);
      },
      wait: () => false,
    });
    await until(() => listRunsHeld().length === 1);
    letRunsGoOn();
    await letStreamEnter({ app: next, remote, lastGates }, { remote: 2, lastGates: 2 });
    await working;
    const refusals = (await historyOf(next, stream)).filter(({ body }) => body.type === "GatesFailed");
    expect(refusals).toHaveLength(1);
  });
});
