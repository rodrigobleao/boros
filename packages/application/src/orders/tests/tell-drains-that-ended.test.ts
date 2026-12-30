import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { failToReachRemote, handNews } from "../../testing/beside-lasting-run.ts";
import { PROJECT_CHECKED_ONCE_WHOLE } from "../../testing/checked-projects.ts";
import { shopThatIsDrained } from "../../testing/drains-told.ts";
import { DONE } from "../../testing/endings.ts";
import { ChecksAnsweredByHand } from "../../testing/entry-line.ts";
import { TEST_POLICY } from "../../testing/fakes.ts";
import { drainOn, ON_SHOP, readOrdersIn } from "../../testing/orders-to-hold-back.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream, tell, until } from "../../testing/requests.ts";

const [held, second] = [StreamIdSchema.parse("held-back"), StreamIdSchema.parse("stream-2")];
const HOLD_MS = 5 * MS_PER_MINUTE;
const REVISIT_MS = 10 * MS_PER_MINUTE;
const START_MS = 1_000;

const SCOPE_OF_SHOP = { kind: "project", organization: "acme", project: "shop" };

describe("a drain that has ended its work", () => {
  it("is told once over many passes and to a boros that starts again, whole, with when the last work ended", async () => {
    const { app, clock } = shopThatIsDrained();
    await plan(app, stream, oneStep);
    app.world.onRun = async () => {
      if ((await readOrdersIn(app.store, ON_SHOP)).length === 0) {
        for (const id of [held, second]) await plan(app, id, oneStep);
        clock.advance(5);
        await drainOn(app, ON_SHOP);
        clock.advance(20);
      }
      return DONE;
    };
    await runUntilIdle(app);
    const [order] = await readOrdersIn(app.store, ON_SHOP);
    const notice = {
      kind: "drain_ended",
      id: order?.id,
      scope: SCOPE_OF_SHOP,
      since: START_MS + 5,
      endedAt: START_MS + 25,
      streamsWaiting: 2,
      goOnWith: "boros go",
    };
    expect(app.world.noticesOfDrains).toStrictEqual([notice]);
    expect(order?.ownerToldAt).toBe(clock.now());

    clock.advance(REVISIT_MS);
    for (const boros of [app, { ...app }]) await runUntilIdle(boros);
    expect(app.world.noticesOfDrains).toHaveLength(1);
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is told when nothing was under way as it was given, as over since then, with older work and held work left out", async () => {
    const { app, clock } = shopThatIsDrained();
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    clock.advance(5);
    await drainOn(app, ON_SHOP);
    clock.advance(5);
    await plan(app, held, oneStep);
    clock.advance(5);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toMatchObject([
      { since: START_MS + 5, endedAt: START_MS + 5, streamsWaiting: 1 },
    ]);
  });

  it("is not told again when a stream is taken up by hand later and ends", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 0 } });
    const { app, clock } = shopThatIsDrained({ policy });
    app.world.onIntegrate = failToReachRemote;
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect((await statusOf(app, stream)).status).toBe("parked");
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toHaveLength(1);

    app.world.onIntegrate = () => undefined;
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.noticesOfDrains).toHaveLength(1);
  });

  it("is told on its own when it takes the place of another that was told", async () => {
    const { app } = shopThatIsDrained();
    await plan(app, stream, oneStep);
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    await drainOn(app, ON_SHOP, stream);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    const ids = (await readOrdersIn(app.store, ON_SHOP)).map(({ id }) => id);
    expect(ids).toHaveLength(2);
    expect(app.world.noticesOfDrains.map(({ id }) => id)).toEqual(ids);
  });
});

describe("a drain with work left that goes on", () => {
  it("is not told while a stream waits for its remote", async () => {
    const checks = new ChecksAnsweredByHand();
    const { app } = shopThatIsDrained({ project: PROJECT_CHECKED_ONCE_WHOLE, checks });
    await plan(app, stream, oneStep);
    const { asked, raise } = handNews();
    let passesEnded = 0;
    const working = runUntilIdle(app, asked, { began: () => {}, ended: () => passesEnded++ });
    await checks.untilAsked(1);
    await drainOn(app, ON_SHOP);
    await letWorkSettle();
    const passesBefore = passesEnded;
    raise();
    await until(() => passesEnded > passesBefore);
    expect(app.world.noticesOfDrains).toEqual([]);
    checks.passAllFromNowOn();
    await working;
    expect(app.world.noticesOfDrains).toHaveLength(1);
  });

  it("is not told while a stream waits for a runtime on hold", async () => {
    const { app, clock } = shopThatIsDrained();
    const heldUntil = InstantSchema.parse(clock.now() + HOLD_MS);
    app.world.onRun = () =>
      clock.now() < heldUntil ? { kind: "postponed", why: "out of quota", until: heldUntil } : DONE;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toEqual([]);
    clock.advance(HOLD_MS);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toMatchObject([{ endedAt: heldUntil }]);
  });

  it("is not told while a stream is stopped and will be taken up again by boros itself", async () => {
    const { app, clock } = shopThatIsDrained();
    app.world.onIntegrate = failToReachRemote;
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect((await statusOf(app, stream)).status).toBe("parked");
    app.world.onIntegrate = () => undefined;
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toEqual([]);
    clock.advance(REVISIT_MS);
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toHaveLength(1);
  });

  it("is not told while a stream waits for its turn into the trunk", async () => {
    const { app } = shopThatIsDrained();
    const integrate = app.world.integrate.bind(app.world);
    const toldAtEachEntry: number[] = [];
    app.world.integrate = async (project, id, verified) => {
      if (id === stream) {
        await until(async () => (await statusOf(app, second)).status === "integrating");
        await drainOn(app, ON_SHOP);
      }
      await letWorkSettle();
      toldAtEachEntry.push(app.world.noticesOfDrains.length);
      return integrate(project, id, verified);
    };
    for (const id of [stream, second]) await plan(app, id, oneStep);
    await runUntilIdle(app);
    expect(toldAtEachEntry).toEqual([0, 0, 0]);
    expect(app.world.noticesOfDrains).toHaveLength(1);
  });

  it("is not told while a named stream that has not started has not ended", async () => {
    const { app } = shopThatIsDrained();
    for (const id of [stream, held]) await plan(app, id, oneStep);
    await drainOn(app, ON_SHOP, stream);
    const toldAtRuns: number[] = [];
    app.world.onRun = async () => {
      await letWorkSettle();
      toldAtRuns.push(app.world.noticesOfDrains.length);
      return DONE;
    };
    await runUntilIdle(app);
    expect(toldAtRuns).toEqual([0]);
    expect(app.world.noticesOfDrains).toMatchObject([{ streamsWaiting: 1 }]);
  });

  it("counts a named stream that was cancelled before it started as work that ended", async () => {
    const { app, clock } = shopThatIsDrained();
    await plan(app, stream, oneStep);
    await drainOn(app, ON_SHOP, stream);
    clock.advance(7);
    await tell(app, stream, { type: "CancelStream", why: "Not needed." });
    await runUntilIdle(app);
    expect(app.world.noticesOfDrains).toMatchObject([{ since: START_MS, endedAt: START_MS + 7 }]);
  });
});
