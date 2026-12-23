import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle, startReadyStreams } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "./testing/fakes.ts";
import { MemoryStore } from "./testing/memory-store.ts";
import { oneStep, plan, statusOf, stream } from "./testing/requests.ts";

const WEEK_MS = 7 * 24 * 60 * MS_PER_MINUTE;

/** A runtime that refuses every run until the instant given, a week away for a weekly limit. */
function refusesUntil(app: TestApplication, until: number) {
  app.world.onRun = () => ({ kind: "postponed", why: "weekly limit", until: InstantSchema.parse(until) });
}

const streams = ["stream-1", "stream-2", "stream-3", "stream-4"].map((id) => StreamIdSchema.parse(id));

describe("a runtime held for longer than the longest hold", () => {
  it("is asked again by one of the streams that wait for it, and not by each of them", async () => {
    const clock = handClock();
    const app = testApplication({
      clock,
      policy: PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 4 }),
    });
    refusesUntil(app, clock.now() + WEEK_MS);
    for (const id of streams) await plan(app, id, oneStep);
    await runUntilIdle(app);
    expect(app.world.requests).toHaveLength(4);

    for (const hour of [1, 2, 3]) {
      clock.advance(60 * MS_PER_MINUTE);
      await runUntilIdle(app);
      expect(app.world.requests).toHaveLength(4 + hour);
      expect(app.world.log.at(-1)).toBe("run stream-1 step 0 attempt 1");
      expect(await nextWake(app)).toBe(clock.now() + 60 * MS_PER_MINUTE);
    }

    app.world.onRun = () => ({ kind: "succeeded", summary: "done" });
    clock.advance(60 * MS_PER_MINUTE);
    await runUntilIdle(app);
    const statuses = await Promise.all(streams.map(async (id) => (await statusOf(app, id)).status));
    expect(statuses).toEqual(["merged", "merged", "merged", "merged"]);
    expect(app.world.requests).toHaveLength(4 + 3 + 4);
  });

  it("is asked again after the longest hold when it said nothing, however long the interval of the policy", async () => {
    const clock = handClock();
    const policy = PolicySchema.parse({ ...TEST_POLICY, quota: { retryMinutes: 90 } });
    const app = testApplication({ clock, policy });
    app.world.onRun = () => ({ kind: "postponed", why: "out of quota" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await nextWake(app)).toBe(clock.now() + 60 * MS_PER_MINUTE);
  });

  it("starts the stream that waited once the hold is over, and not before", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    refusesUntil(app, clock.now() + WEEK_MS);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    clock.advance(60 * MS_PER_MINUTE - 1);
    expect(await startReadyStreams(app)).toBe(0);
    clock.advance(1);
    expect(await startReadyStreams(app)).toBe(1);
    expect((await statusOf(app, stream)).status).toBe("running");
  });

  it("ends a hold recorded under a longer longest hold once the shorter one has passed since it began", async () => {
    const clock = handClock();
    const store = new MemoryStore();
    const before = PolicySchema.parse({ ...TEST_POLICY, quota: { longestHoldMinutes: 1_440 } });
    const earlier = testApplication({ clock, store, policy: before });
    const until = InstantSchema.parse(clock.now() + WEEK_MS);
    // The run takes five minutes to be refused: the hold begins at the refusal, not at the start of the run.
    earlier.world.onRun = () => {
      clock.advance(5 * MS_PER_MINUTE);
      return { kind: "postponed", why: "weekly limit", until };
    };
    await plan(earlier, stream, oneStep);
    await runUntilIdle(earlier);
    const refusedAt = clock.now();
    expect(await statusOf(earlier, stream)).toMatchObject({
      hold: { until: refusedAt + 1_440 * MS_PER_MINUTE },
    });

    const app = testApplication({ clock, store });
    expect(await nextWake(app)).toBe(refusedAt + 60 * MS_PER_MINUTE);
    clock.advance(60 * MS_PER_MINUTE - 1);
    await runUntilIdle(app);
    expect(app.world.requests).toEqual([]);

    clock.advance(1);
    await runUntilIdle(app);
    expect(app.world.requests).toHaveLength(1);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});
