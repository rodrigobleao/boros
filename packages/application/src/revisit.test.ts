import { MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, revisitStopped, runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "./testing/requests.ts";

const WAIT_MS = 10 * MS_PER_MINUTE;

/** A stream whose gates cannot even be made ready, as when a registry does not answer: it stops for that. */
async function stoppedOutside(policy = TEST_POLICY) {
  const clock = handClock();
  const app = testApplication({ clock, policy });
  app.world.onIntegrate = () => {
    throw new Error("The remote did not answer.");
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
  return { app, clock };
}

const resumes = async (app: Parameters<typeof historyOf>[0]) =>
  (await historyOf(app, stream)).filter((event) => event.body.type === "StreamResumed");

describe("a stream that stopped for a reason outside its work", () => {
  it("is left alone until the wait of the policy is over, and boros says when that is", async () => {
    const { app, clock } = await stoppedOutside();
    const stopped = (await historyOf(app, stream)).at(-1)?.meta.occurredAt ?? 0;
    expect(await nextWake(app)).toBe(stopped + WAIT_MS);

    clock.advance(WAIT_MS - 1 - (clock.now() - stopped));
    await runUntilIdle(app);
    expect(await resumes(app)).toEqual([]);
  });

  it("is taken up again by boros itself once the wait is over, and gets into the trunk when the failure passed", async () => {
    const { app, clock } = await stoppedOutside();
    app.world.onIntegrate = () => undefined;
    clock.advance(WAIT_MS);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    const [resumed] = await resumes(app);
    expect(resumed?.meta.actor).toEqual({ kind: "system" });
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is taken up the moment its wait is over, also when nothing else is worked on", async () => {
    const { app, clock } = await stoppedOutside();
    await revisitStopped(app);
    expect(await resumes(app)).toEqual([]);
    clock.advance(WAIT_MS);
    await revisitStopped(app);
    expect((await statusOf(app, stream)).status).toBe("integrating");
  });

  it("is no reason to wake at the very instant its wait ends: that instant is now", async () => {
    const { app, clock } = await stoppedOutside();
    const stopped = (await historyOf(app, stream)).at(-1)?.meta.occurredAt ?? 0;
    clock.advance(stopped + WAIT_MS - clock.now());
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is taken up as many times as the policy says, and then waits for its owner", async () => {
    const { app, clock } = await stoppedOutside();
    for (let turn = 0; turn < 4; turn++) {
      clock.advance(WAIT_MS);
      await runUntilIdle(app);
    }
    expect(await resumes(app)).toHaveLength(2);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is never taken up by itself when the policy leaves every stopped stream to its owner", async () => {
    const never = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 0 } });
    const { app, clock } = await stoppedOutside(never);
    clock.advance(100 * WAIT_MS);
    await runUntilIdle(app);
    expect(await resumes(app)).toEqual([]);
    expect(await nextWake(app)).toBeUndefined();
  });
});

describe("a stream that stopped for a reason outside its work and that its owner cancelled", () => {
  it("is never taken up again by boros, and says it was cancelled", async () => {
    const { app, clock } = await stoppedOutside();
    const cancel = { type: "CancelStream", why: "The feature was dropped." } as const;
    expect(await tell(app, stream, cancel)).toMatchObject({ kind: "accepted" });
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "cancelled" });

    clock.advance(100 * WAIT_MS);
    await runUntilIdle(app);
    expect(await resumes(app)).toEqual([]);
    expect(await nextWake(app)).toBeUndefined();
  });
});

describe("a stream that stopped for what its work was judged to be", () => {
  it("is not taken up by boros, however long it waits", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: "1 failed" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });

    clock.advance(100 * WAIT_MS);
    await runUntilIdle(app);
    expect(await resumes(app)).toEqual([]);
    expect(await nextWake(app)).toBeUndefined();
  });
});
