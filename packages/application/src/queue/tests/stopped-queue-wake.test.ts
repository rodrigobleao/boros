import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { workUntilTold } from "../../service/front.ts";
import { nextWake, runUntilIdle, startReadyStreams } from "../../service/run.ts";
import { failToReachRemote, handNews } from "../../testing/beside-lasting-run.ts";
import { type HandClock, handClock } from "../../testing/clocks.ts";
import { DONE } from "../../testing/endings.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import {
  historyOf,
  letWorkSettle,
  oneStep,
  open,
  plan,
  statusOf,
  stream,
  until,
} from "../../testing/requests.ts";
import {
  endStopOfQueue,
  ofBlog,
  planInBlog,
  readWhatIsKeptOf,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";
import { handWakeTimers } from "../../testing/wake-timers.ts";

const other = StreamIdSchema.parse("stream-2");
const REVISIT_MS = 10 * MS_PER_MINUTE;
const HOLD_MS = 5 * MS_PER_MINUTE;
const PAUSE_SECONDS = 600;
const PAUSE_MS = 10 * MS_PER_MINUTE;
const SHORT_DISK = { kind: "short", freeBytes: 0 } as const;
const LATE = InstantSchema.parse(MS_PER_DAY);
const REHEARSAL_DUE_AT = LATE + REVISIT_MS;
const COULD_NOT_RUN = { kind: "could_not_run", gate: "tests", detail: "Aborted" } as const;

function shopBesideBlog() {
  const clock = handClock();
  const effectTries = { firstPauseSeconds: PAUSE_SECONDS, maxPauseSeconds: PAUSE_SECONDS };
  const policy = PolicySchema.parse({ ...TEST_POLICY, effectTries });
  return { app: withBlogBesideShop(testApplication({ clock, policy })), clock };
}

function stopQueueLate(app: TestApplication): Promise<void> {
  return stopQueue(app, undefined, { since: LATE });
}

async function parkBothAsCouldNotRun(app: TestApplication): Promise<void> {
  const { onGates } = app.world;
  app.world.onGates = () => COULD_NOT_RUN;
  await plan(app, stream, oneStep);
  await planInBlog(app);
  await runUntilIdle(app);
  for (const id of [stream, ofBlog])
    expect(await statusOf(app, id)).toMatchObject({ status: "parked", reason: "could_not_run" });
  app.world.onGates = onGates;
}

function postponeFirstRunBy(app: TestApplication, clock: HandClock): void {
  let refused = false;
  app.world.onRun = () => {
    if (refused) return DONE;
    refused = true;
    return { kind: "postponed", why: "out of quota", until: InstantSchema.parse(clock.now() + HOLD_MS) };
  };
}

async function noteWaitsOfWork(app: TestApplication, clock: HandClock) {
  const waits: unknown[] = [];
  await workUntilTold(app, {
    before: () => {},
    wait: (ms) => {
      waits.push(ms);
      if (ms === undefined || clock.now() + ms === REHEARSAL_DUE_AT) return false;
      clock.advance(ms);
      return true;
    },
  });
  return waits;
}

describe("a stream parked because its gates could not run, while the queue of its project is stopped", () => {
  it("is not taken up by the clock nor wakes the work before the rehearsal is due, and one of another project is and does", async () => {
    const { app, clock } = shopBesideBlog();
    await parkBothAsCouldNotRun(app);
    await stopQueueLate(app);
    const kept = await readWhatIsKeptOf(app, [stream]);
    expect(await nextWake(app)).toBe(clock.now() + REVISIT_MS);

    clock.advance(REVISIT_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect(await readWhatIsKeptOf(app, [stream])).toEqual(kept);
    expect(await nextWake(app)).toBe(REHEARSAL_DUE_AT);
  });

  it("says no instant of its revisit, though it is ahead, and only the one of the rehearsal", async () => {
    const { app, clock } = shopBesideBlog();
    app.world.onGates = () => COULD_NOT_RUN;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await nextWake(app)).toBe(clock.now() + REVISIT_MS);
    await stopQueueLate(app);
    expect(await nextWake(app)).toBe(REHEARSAL_DUE_AT);
  });

  it("is taken up in the next pass once the stop is over, as the first of the turns that the policy gives it", async () => {
    const { app, clock } = shopBesideBlog();
    await parkBothAsCouldNotRun(app);
    await stopQueueLate(app);
    clock.advance(3 * REVISIT_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("parked");

    await endStopOfQueue(app);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    const resumed = (await historyOf(app, stream)).filter(({ body }) => body.type === "StreamResumed");
    expect(resumed).toHaveLength(1);
  });
});

describe("a stream parked for another reason, while the queue of its project is stopped", () => {
  it("is taken up by the clock as with no stop, and enters the trunk when only that is left", async () => {
    const { app, clock } = shopBesideBlog();
    app.world.onIntegrate = failToReachRemote;
    await plan(app, stream, oneStep);
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    app.world.onIntegrate = () => undefined;
    await stopQueueLate(app);
    expect(await nextWake(app)).toBe(clock.now() + REVISIT_MS);

    clock.advance(REVISIT_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("when the work wakes, while the queue of a project is stopped", () => {
  it("is not now for a stream that may start again since its runtime takes work, and is now once the stop is over", async () => {
    const { app, clock } = shopBesideBlog();
    postponeFirstRunBy(app, clock);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await stopQueueLate(app);
    clock.advance(HOLD_MS);
    expect(await statusOf(app, stream)).toMatchObject({ status: "ready", hold: { until: clock.now() } });
    expect(await nextWake(app)).toBe(REHEARSAL_DUE_AT);
    expect(await noteWaitsOfWork(app, clock)).toEqual([REHEARSAL_DUE_AT - clock.now()]);

    await endStopOfQueue(app);
    expect(await nextWake(app)).toBe(clock.now());
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is still the end of a hold that only a held stream knows, for a stream of another project that waits for the same runtime", async () => {
    const { app, clock } = shopBesideBlog();
    postponeFirstRunBy(app, clock);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    await stopQueueLate(app);
    await planInBlog(app);
    expect(await noteWaitsOfWork(app, clock)).toEqual([HOLD_MS, REHEARSAL_DUE_AT - clock.now()]);
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect((await statusOf(app, stream)).status).toBe("ready");
  });

  it("is not the next try of gates that wait, which count no other failure, and is once the stop is over", async () => {
    const { app, clock } = shopBesideBlog();
    let rounds = 0;
    app.world.onGates = () => {
      if (++rounds === 1) throw new Error("The runner of the gates went away.");
      return { kind: "passed" };
    };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    const nextTryAt = clock.now() + PAUSE_MS;
    expect(await nextWake(app)).toBe(nextTryAt);

    await stopQueueLate(app);
    const kept = await readWhatIsKeptOf(app, [stream]);
    expect(kept.pending).toMatchObject([{ effect: { kind: "RunGates" }, retryAt: nextTryAt }]);
    expect(await nextWake(app)).toBe(REHEARSAL_DUE_AT);
    clock.advance(PAUSE_MS);
    await runUntilIdle(app);
    expect(await readWhatIsKeptOf(app, [stream])).toEqual(kept);
    expect(rounds).toBe(1);

    await endStopOfQueue(app);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is no look at a short disk for what the stop holds, and is one for what only the disk holds back", async () => {
    const { app, clock } = shopBesideBlog();
    await plan(app, stream, oneStep);
    await startReadyStreams(app);
    await plan(app, other, oneStep);
    expect(await nextWake(app, undefined, SHORT_DISK)).toBe(clock.now() + MS_PER_MINUTE);
    await stopQueueLate(app);
    expect(await nextWake(app, undefined, SHORT_DISK)).toBe(REHEARSAL_DUE_AT);
    await open(app, StreamIdSchema.parse("without-a-plan"));
    expect(await nextWake(app, undefined, SHORT_DISK)).toBe(clock.now() + MS_PER_MINUTE);
  });

  it("is not now for a stream of another project whose place is held by a run that was under way when the queue stopped", async () => {
    const { app: withRoomForBoth, clock } = shopBesideBlog();
    const holdEndsAt = InstantSchema.parse(clock.now() + HOLD_MS);
    withRoomForBoth.world.onRun = () => ({ kind: "postponed", why: "out of quota", until: holdEndsAt });
    await plan(withRoomForBoth, stream, oneStep);
    await planInBlog(withRoomForBoth);
    await runUntilIdle(withRoomForBoth);
    clock.advance(HOLD_MS);
    const app = { ...withRoomForBoth, policy: { ...withRoomForBoth.policy, maxConcurrentStreams: 1 } };
    const runOfShop = Promise.withResolvers<typeof DONE>();
    app.world.onRun = ({ workspace }) => (workspace.stream === stream ? runOfShop.promise : DONE);
    app.world.log.length = 0;
    const timers = handWakeTimers(clock);
    const { asked, raise } = handNews();
    const working = runUntilIdle(app, asked, undefined, timers.startWakeTimer);
    await until(() => app.world.log.includes("run stream-1 step 0 attempt 1"));
    await stopQueueLate(app);
    raise();
    await letWorkSettle();
    expect(await statusOf(app, ofBlog)).toMatchObject({ status: "ready", hold: { until: clock.now() } });
    expect(timers.startedForMs).not.toContain(0);

    runOfShop.resolve(DONE);
    await working;
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect((await statusOf(app, stream)).status).toBe("verifying");
  });
});
