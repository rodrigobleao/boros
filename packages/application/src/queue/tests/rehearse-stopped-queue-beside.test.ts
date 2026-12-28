import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { workUntilTold } from "../../service/front.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handNews } from "../../testing/beside-lasting-run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { letWorkSettle, oneStep, plan, statusOf, stream, until } from "../../testing/requests.ts";
import {
  abortGatesOf,
  BLOG,
  endStopOfQueue,
  ofBlog,
  parkByCause,
  planInBlog,
  RUN_OF_BLOG,
  readStopsOf,
  stopQueue,
  stopQueueByCause,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { handWakeTimers } from "../../testing/wake-timers.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const ONE_PLACE = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
const PASSED = { kind: "passed" } as const;

function shopBesideBlog(parts: Parameters<typeof testApplication>[0] = {}) {
  const clock = handClock();
  return { app: withBlogBesideShop(testApplication({ clock, policy: ONE_PLACE, ...parts })), clock };
}

type Shop = ReturnType<typeof shopBesideBlog>["app"];

function holdRehearsals(app: Shop) {
  const underWay: ((ended: typeof PASSED) => void)[] = [];
  app.world.onGates = ({ workspace }) => {
    if (!workspace.stream.startsWith("rehearsal-")) return PASSED;
    const { promise, resolve } = Promise.withResolvers<typeof PASSED>();
    underWay.push(resolve);
    return promise;
  };
  return underWay;
}

const isStandingIn = async (app: Shop, project = TEST_PROJECT) =>
  (await readStopsOf(app, project)).some(({ ended }) => ended === undefined);

describe("the rehearsal of a stopped queue, beside the other work", () => {
  it("takes no place and holds up no pass: a stream asked for meanwhile reaches the trunk before it ends", async () => {
    const { app, clock } = shopBesideBlog();
    await stopQueue(app);
    await plan(app, stream, oneStep);
    const rehearsals = holdRehearsals(app);
    clock.advance(PACE_MS);
    const { asked, raise } = handNews();
    const passes = { begun: 1, ended: 0 };
    const looks = { began: () => passes.begun++, ended: () => passes.ended++ };
    const working = runUntilIdle(app, asked, looks);
    await until(() => rehearsals.length === 1);
    await until(() => passes.ended === passes.begun);

    await planInBlog(app);
    raise();
    await until(async () => (await statusOf(app, ofBlog)).status === "merged");
    await letWorkSettle();
    expect(passes.ended).toBe(passes.begun);
    expect(rehearsals).toHaveLength(1);
    expect(app.rehearsalTurns.asks).toBe(1);
    expect(await isStandingIn(app)).toBe(true);
    expect((await statusOf(app, stream)).status).toBe("ready");

    rehearsals[0]?.(PASSED);
    await working;
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(app.world.log).toContain(RUN_OF_BLOG);
  });

  it("does not start while the disk is short, which is looked at again, and starts once there is room", async () => {
    const disk = new FakeDisk(0);
    const { app, clock } = shopBesideBlog({ disk });
    await stopQueue(app);
    const short = await runUntilIdle(app);
    expect(await nextWake(app, undefined, short)).toBe(5 + PACE_MS);
    clock.advance(5 + PACE_MS - clock.now());
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(0);
    expect(await nextWake(app, undefined, short)).toBe(clock.now() + MS_PER_MINUTE);

    disk.free = new FakeDisk().free;
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(1);
    expect(await isStandingIn(app)).toBe(false);
  });

  it("wakes the work each time it is due, also while another run is under way", async () => {
    const { app, clock } = shopBesideBlog();
    const timers = handWakeTimers(clock);
    const lasting = Promise.withResolvers<{ kind: "succeeded"; summary: string }>();
    app.world.onRun = () => lasting.promise;
    abortGatesOf(app, () => true);
    await planInBlog(app);
    await stopQueue(app, undefined, { since: clock.now() });
    const working = runUntilIdle(app, undefined, undefined, timers.startWakeTimer);
    await until(() => timers.startedForMs.includes(PACE_MS));
    timers.letTimePass(PACE_MS - 1);
    await letWorkSettle();
    expect(app.rehearsalTurns.asks).toBe(0);
    timers.letTimePass(1);
    await letWorkSettle();
    expect(app.rehearsalTurns.asks).toBe(1);
    abortGatesOf(app, () => false);
    timers.letTimePass(PACE_MS);
    await until(async () => !(await isStandingIn(app)));
    expect((await statusOf(app, ofBlog)).status).toBe("running");
    lasting.resolve({ kind: "succeeded", summary: "done" });
    await working;
  });

  it("comes again at the pace, with nobody asking, until the trunk passes and the streams go on", async () => {
    const { app, clock } = shopBesideBlog();
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    const waits: (number | undefined)[] = [];
    await workUntilTold(app, {
      before: () => {},
      wait: (ms) => {
        waits.push(ms);
        clock.advance(ms ?? 0);
        if (waits.length === 3) abortGatesOf(app, () => false);
        return ms !== undefined;
      },
    });
    expect(waits).toEqual([PACE_MS, PACE_MS, PACE_MS, undefined]);
    expect(app.rehearsalTurns.asks).toBe(3);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is of one project at a time, first of the one that is due the longest, and then of the next with no wait", async () => {
    const { app, clock } = shopBesideBlog();
    await stopQueue(app, TEST_PROJECT, { since: InstantSchema.parse(7) });
    await stopQueue(app, BLOG, { since: InstantSchema.parse(6) });
    const rehearsals = holdRehearsals(app);
    clock.advance(PACE_MS);
    const { asked, raise } = handNews();
    const working = runUntilIdle(app, asked);
    await until(() => rehearsals.length === 1);
    raise();
    await letWorkSettle();
    expect(rehearsals).toHaveLength(1);
    rehearsals[0]?.(PASSED);
    await until(() => rehearsals.length === 2);
    expect([await isStandingIn(app, BLOG), await isStandingIn(app)]).toEqual([false, true]);
    rehearsals[1]?.(PASSED);
    await working;
    expect(await isStandingIn(app)).toBe(false);
  });
});

describe("the rehearsal of a stopped queue that passes after the stop ended", () => {
  it("leaves the record of the stop as it is, and has nothing wrong to tell", async () => {
    const troubles = new RecordedTroubles();
    const { app, clock } = shopBesideBlog({ troubles });
    await stopQueue(app);
    const rehearsals = holdRehearsals(app);
    clock.advance(PACE_MS);
    const working = runUntilIdle(app);
    await until(() => rehearsals.length === 1);
    await endStopOfQueue(app);
    const ended = await readStopsOf(app);

    rehearsals[0]?.(PASSED);
    await working;
    expect(await readStopsOf(app)).toEqual(ended);
    expect(troubles.told).toEqual([{ about: "the rehearsal of the project shop", wrong: [] }]);
  });
});

describe("the rehearsal of a stopped queue whose turn another process holds", () => {
  it("is skipped with nothing wrong to tell, and comes at the next pace", async () => {
    const troubles = new RecordedTroubles();
    const { app, clock } = shopBesideBlog({ troubles });
    await stopQueue(app);
    app.rehearsalTurns.isHeldElsewhere = true;
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect([app.rehearsalTurns.asks, app.world.rounds.length]).toEqual([1, 0]);
    expect(app.world.opened).toEqual([]);
    expect(troubles.told).toContainEqual({ about: "the rehearsal of the project shop", wrong: [] });
    expect(await isStandingIn(app)).toBe(true);
    expect(await nextWake(app)).toBe(clock.now() + PACE_MS);

    app.rehearsalTurns.isHeldElsewhere = false;
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(2);
    expect(await isStandingIn(app)).toBe(false);
  });
});

class StoreRefusingStops extends MemoryStore {
  refusals = 0;

  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        replaceQueueStop: (stop) => {
          if (this.refusals-- > 0) throw new Error("The database is locked.");
          return tx.replaceQueueStop(stop);
        },
      }),
    );
}

describe("the rehearsal of a stopped queue whose record cannot be written", () => {
  const TOLD =
    "The queue of the project shop was stopped, so its trunk was to be rehearsed. What came of it could not be recorded. The database is locked.";

  it("is rehearsed once, and ends no work, when nothing of it can be recorded", async () => {
    const store = new StoreRefusingStops();
    const troubles = new RecordedTroubles();
    const { app, clock } = shopBesideBlog({ store, troubles });
    await stopQueue(app);
    await planInBlog(app);
    store.refusals = 2;
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(1);
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect((await readStopsOf(app))[0]?.lastRehearsalNotPassedAt).toBeUndefined();
    expect(troubles.told.at(-1)).toEqual({
      about: "the rehearsal of the project shop",
      wrong: [TOLD, TOLD],
    });
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(2);
  });

  it("takes up no stream when only its end could not be recorded, and comes at the next pace", async () => {
    const store = new StoreRefusingStops();
    const { app, clock } = shopBesideBlog({ store });
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    abortGatesOf(app, () => false);
    store.refusals = 1;
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(1);
    expect((await statusOf(app, stream)).status).toBe("parked");
    expect(await readStopsOf(app)).toMatchObject([{ lastRehearsalNotPassedAt: clock.now() }]);
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
