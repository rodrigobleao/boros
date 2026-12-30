import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { workUntilTold } from "../../service/front.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { eventTypesOf } from "../../testing/after.ts";
import { type HandClock, handClock } from "../../testing/clocks.ts";
import { DONE } from "../../testing/endings.ts";
import { entriesInOrder } from "../../testing/entry-line.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { drainOn, liftDrainOn, ON_INSTALLATION, ON_SHOP } from "../../testing/orders-to-hold-back.ts";
import { oneStep, open, plan, statusOf, stream } from "../../testing/requests.ts";
import {
  abortGatesOf,
  endStopOfQueue,
  leaveRunAskedByDeadProcess,
  ofBlog,
  parkByCause,
  planInBlog,
  readStopsOf,
  stopQueue,
  stopQueueByCause,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";

const [held, second] = [StreamIdSchema.parse("held-back"), StreamIdSchema.parse("stream-2")];
const PACE_MS = 10 * MS_PER_MINUTE;
const HOLD_MS = 5 * MS_PER_MINUTE;
const SHORT_DISK = { kind: "short", freeBytes: 0 } as const;
const LATE = InstantSchema.parse(MS_PER_DAY);
const NO_REVISITS = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 0 } });

function shopBesideBlog(policy = TEST_POLICY) {
  const clock = handClock();
  return { app: withBlogBesideShop(testApplication({ clock, policy })), clock };
}

async function expectNoRehearsalAfterPace(app: TestApplication, clock: HandClock): Promise<void> {
  clock.advance(PACE_MS);
  expect(await nextWake(app)).toBeUndefined();
  expect(await nextWake(app, undefined, SHORT_DISK)).toBeUndefined();
  await runUntilIdle(app);
  expect(app.rehearsalTurns.asks).toBe(0);
}

describe("a stopped queue beside a drain", () => {
  it("goes on holding what it holds when the drain is lifted first", async () => {
    const { app } = shopBesideBlog();
    await stopQueue(app, undefined, { since: LATE });
    await plan(app, stream, oneStep);
    await open(app, held);
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(await eventTypesOf(app, held)).toEqual(["StreamOpened"]);

    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(await eventTypesOf(app, stream)).toEqual(["StreamPlanned"]);
    expect(await eventTypesOf(app, held)).toEqual(["StreamOpened", "PlanningStarted", "StreamPlanned"]);

    await endStopOfQueue(app);
    await runUntilIdle(app);
    expect(entriesInOrder(app).toSorted()).toEqual([held, stream]);
  });

  it("leaves the drain as it is when the stop ends first: what had started goes on, and nothing else", async () => {
    const { app } = shopBesideBlog();
    await leaveRunAskedByDeadProcess(app);
    await plan(app, held, oneStep);
    await stopQueue(app, undefined, { since: LATE });
    await drainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(app.world.log).toEqual([]);

    await endStopOfQueue(app);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([stream]);
    expect(await eventTypesOf(app, held)).toEqual(["StreamPlanned"]);

    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([stream, held]);
  });
});

describe("the rehearsal of a stopped queue, under a drain", () => {
  it("does not start and wakes nobody once no stream goes on, and starts when the drain is lifted", async () => {
    const { app, clock } = shopBesideBlog();
    await stopQueue(app, undefined, { since: clock.now() });
    await plan(app, held, oneStep);
    await drainOn(app, ON_SHOP);
    await expectNoRehearsalAfterPace(app, clock);

    await liftDrainOn(app, ON_SHOP);
    await runUntilIdle(app);
    expect(app.rehearsalTurns.asks).toBe(1);
    expect(entriesInOrder(app)).toEqual([held]);
  });

  it("does not start for a stream that goes on in another project", async () => {
    const { app, clock } = shopBesideBlog();
    await planInBlog(app);
    app.world.onRun = () => {
      const until = InstantSchema.parse(clock.now() + MS_PER_DAY);
      return { kind: "postponed", why: "out of quota", until };
    };
    await runUntilIdle(app);
    await stopQueue(app, undefined, { since: clock.now() });
    await drainOn(app, ON_INSTALLATION);
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, ofBlog)).status).toBe("ready");
    expect(app.rehearsalTurns.asks).toBe(0);
  });

  it("starts for a named stream that waits for the stop to be over, which then enters the trunk", async () => {
    const { app, clock } = shopBesideBlog();
    await stopQueue(app, undefined, { since: clock.now() });
    await plan(app, held, oneStep);
    await plan(app, stream, oneStep);
    await drainOn(app, ON_SHOP, stream);
    expect(await nextWake(app)).toBe(clock.now() + PACE_MS);
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect((await readStopsOf(app))[0]?.ended).toBeDefined();
    expect(entriesInOrder(app)).toEqual([stream]);
    expect(await nextWake(app)).toBeUndefined();
  });

  it("starts while a stream that the cause parked has a turn left, which it takes up", async () => {
    const { app, clock } = shopBesideBlog();
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    await plan(app, held, oneStep);
    await drainOn(app, ON_SHOP);
    abortGatesOf(app, () => false);
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(entriesInOrder(app)).toEqual([stream]);
    expect(await eventTypesOf(app, held)).toEqual(["StreamPlanned"]);
  });

  it("does not start for a stream with no turn left alone, and does beside one that goes on", async () => {
    const { app, clock } = shopBesideBlog(NO_REVISITS);
    await parkByCause(app, [stream]);
    await stopQueueByCause(app);
    abortGatesOf(app, () => false);
    await drainOn(app, ON_SHOP);
    await expectNoRehearsalAfterPace(app, clock);

    await liftDrainOn(app, ON_SHOP);
    await plan(app, second, oneStep);
    await drainOn(app, ON_SHOP, second);
    await runUntilIdle(app);
    expect(entriesInOrder(app).toSorted()).toEqual([stream, second]);
  });
});

describe("when the work wakes, under a drain", () => {
  it("is for the end of a hold that a stream that goes on waits for, once, and for no stream held back", async () => {
    const { app, clock } = shopBesideBlog();
    const until = InstantSchema.parse(clock.now() + HOLD_MS);
    app.world.onRun = () => (clock.now() < until ? { kind: "postponed", why: "out of quota", until } : DONE);
    await planInBlog(app);
    await runUntilIdle(app);
    await plan(app, held, oneStep);
    await drainOn(app, ON_SHOP);
    const waits: unknown[] = [];
    await workUntilTold(app, {
      before: () => {},
      wait: (ms) => {
        waits.push(ms);
        clock.advance(ms ?? 0);
        return ms !== undefined;
      },
    });
    expect(waits).toEqual([HOLD_MS, undefined]);
    expect(entriesInOrder(app)).toEqual([ofBlog]);
    expect(await eventTypesOf(app, held)).toEqual(["StreamPlanned"]);
  });

  it("is no look at a short disk for what the drain holds back, and is one once it is lifted", async () => {
    const { app, clock } = shopBesideBlog();
    await plan(app, held, oneStep);
    await drainOn(app, ON_SHOP);
    expect(await nextWake(app, undefined, SHORT_DISK)).toBeUndefined();
    await liftDrainOn(app, ON_SHOP);
    expect(await nextWake(app, undefined, SHORT_DISK)).toBe(clock.now() + MS_PER_MINUTE);
  });
});
