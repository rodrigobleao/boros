import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing } from "../agent/closing.ts";
import { runUntilIdle } from "../service/run.ts";
import { type TestApplication, testApplication } from "../testing/fakes.ts";
import type { ScriptedRound } from "../testing/gate-rounds.ts";
import { workOnStream } from "../testing/owed-rounds.ts";
import { historyOf, statusOf, stream, tell, until } from "../testing/requests.ts";
import { roundsOfWrongChanges, shopWhereMend, waysOfMendsIn } from "../testing/shop-with-short-mend.ts";
import { isRoundOfWrongChanges, PROJECT_WITH_SHORT_MENDS } from "../testing/short-mends.ts";

function closeWith(app: TestApplication, closing: Closing): TestApplication {
  const { runtime, gates, checks } = giveUpLongWaitsOnClosing(app, closing);
  return { ...app, runtime, gates, checks, closing };
}

describe("the round that makes the wrong changes of a mend again, while it runs", () => {
  async function workUntilItRuns(closing?: Closing) {
    const shop = shopWhereMend();
    const { world } = shop;
    const app = closing ? closeWith(shop.app, closing) : shop.app;
    const { onGates } = world;
    const ended = Promise.withResolvers<ScriptedRound>();
    world.onGates = (request, isGivenUp) =>
      isRoundOfWrongChanges(request) ? ended.promise : onGates(request, isGivenUp);
    const working = workOnStream(app);
    await until(() => roundsOfWrongChanges(app).length === 1);
    world.onGates = onGates;
    const [round] = roundsOfWrongChanges(app);
    if (!round) throw new Error("The round did not start.");
    return { ...shop, app, working, work: { kind: "gates", ref: round.ref } as const };
  }

  it("is ended when the stream is told to stop, and the mend is still open when it is taken up again", async () => {
    const { world, app, working, work } = await workUntilItRuns();
    expect(await world.list()).toEqual([work]);
    await tell(app, stream, { type: "CancelStream" });
    expect(world.stopped).toContainEqual(work);
    expect(await world.list()).toEqual([]);
    await working;
    expect(waysOfMendsIn(await historyOf(app, stream))).toEqual([]);

    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(waysOfMendsIn(await historyOf(app, stream))).toEqual([{ kind: "short" }]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is not taken for one that failed when boros closes, and is asked again under its name by the next one", async () => {
    const closing = new Closing();
    const { app, working, work, ...parts } = await workUntilItRuns(closing);
    closing.beginClosing();
    await working;
    expect(waysOfMendsIn(await historyOf(app, stream))).toEqual([]);

    const { store, policy, ids } = app;
    const next = testApplication({
      ...parts,
      store,
      policy,
      ids,
      project: PROJECT_WITH_SHORT_MENDS,
    });
    await runUntilIdle(next);
    expect(roundsOfWrongChanges(next).map(({ ref }) => ref)).toEqual([work.ref, work.ref]);
    expect(waysOfMendsIn(await historyOf(next, stream))).toEqual([{ kind: "short" }]);
  });
});
