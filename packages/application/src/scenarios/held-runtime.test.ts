import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { oneStep, plan, statusOf, stream } from "../testing/requests.ts";

describe("a runtime that cannot take work", () => {
  const refuseOnce = (app: TestApplication, until?: number) => {
    let refusals = 0;
    app.world.onRun = () =>
      refusals++ === 0
        ? {
            kind: "postponed",
            why: "out of quota",
            ...(until === undefined ? {} : { until: InstantSchema.parse(until) }),
          }
        : { kind: "succeeded", summary: "done" };
  };

  it("leaves its streams waiting, spends no attempt, and is asked again at the instant it gave", async () => {
    const clock = handClock();
    const oneAtATime = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1 });
    const app = testApplication({ clock, policy: oneAtATime });
    // Sooner than the longest hold of the policy, so the instant is waited for exactly.
    const resetsAt = clock.now() + 30 * MS_PER_MINUTE;
    refuseOnce(app, resetsAt);
    const other = StreamIdSchema.parse("stream-2");
    await plan(app, stream, oneStep);
    await plan(app, other, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "ready",
      attempt: 1,
      hold: { until: resetsAt },
    });
    expect((await statusOf(app, other)).status).toBe("ready");
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1"]);
    expect(await nextWake(app)).toBe(resetsAt);

    clock.advance(30 * MS_PER_MINUTE);
    await runUntilIdle(app);

    expect(await nextWake(app)).toBeUndefined();
    expect(app.world.opened).toEqual(["prepare stream-1", "reopen stream-1", "prepare stream-2"]);
    expect(app.world.requests[1]?.brief.opening).toContain("was cut short");
    expect([(await statusOf(app, stream)).status, (await statusOf(app, other)).status]).toEqual([
      "merged",
      "merged",
    ]);
  });

  it("wakes the work at once when the hold ended after the pass looked for what to start", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    const resetsAt = clock.now() + 30 * MS_PER_MINUTE;
    refuseOnce(app, resetsAt);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    clock.advance(30 * MS_PER_MINUTE);
    expect(await nextWake(app)).toBe(clock.now());
    clock.advance(1);
    expect(await nextWake(app)).toBe(clock.now());

    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is asked again after the longest hold of the policy when it names an instant days away", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    const weekFromNow = clock.now() + 7 * 24 * 60 * MS_PER_MINUTE;
    let refusals = 2;
    app.world.onRun = () =>
      refusals-- > 0
        ? { kind: "postponed", why: "weekly limit", until: InstantSchema.parse(weekFromNow) }
        : { kind: "succeeded", summary: "done" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const firstHold = clock.now() + 60 * MS_PER_MINUTE;
    expect(await statusOf(app, stream)).toMatchObject({
      status: "ready",
      attempt: 1,
      hold: { until: firstHold },
    });
    expect(await nextWake(app)).toBe(firstHold);
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1"]);

    clock.advance(60 * MS_PER_MINUTE);
    await runUntilIdle(app);

    const secondHold = clock.now() + 60 * MS_PER_MINUTE;
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1", "run stream-1 step 0 attempt 1"]);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "ready",
      attempt: 1,
      hold: { until: secondHold },
    });
    expect(await nextWake(app)).toBe(secondHold);

    clock.advance(60 * MS_PER_MINUTE);
    await runUntilIdle(app);

    expect(app.world.requests).toHaveLength(3);
    expect(await nextWake(app)).toBeUndefined();
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is held no longer than the longest hold that the policy sets", async () => {
    const clock = handClock();
    const policy = PolicySchema.parse({ ...TEST_POLICY, quota: { longestHoldMinutes: 45 } });
    const app = testApplication({ clock, policy });
    refuseOnce(app, clock.now() + 46 * MS_PER_MINUTE);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await nextWake(app)).toBe(clock.now() + 45 * MS_PER_MINUTE);
  });

  it("is asked again after the interval of the policy when it did not say until when", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    refuseOnce(app);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await nextWake(app)).toBe(clock.now() + 10 * MS_PER_MINUTE);
  });

  it("is not asked again in a loop when it says it takes work this very instant", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    refuseOnce(app, clock.now());
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.log).toHaveLength(1);
    // The hold itself, and not only the wake: a try of an effect that failed also wakes a minute later.
    expect(await statusOf(app, stream)).toMatchObject({
      status: "ready",
      attempt: 1,
      hold: { until: clock.now() + MS_PER_MINUTE },
    });
    expect(await nextWake(app)).toBe(clock.now() + MS_PER_MINUTE);
  });
});
