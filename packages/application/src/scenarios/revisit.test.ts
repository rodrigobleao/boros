import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, revisitStopped, runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { runPastPauses } from "../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, twoSteps } from "../testing/requests.ts";

const WAIT_MS = 10 * MS_PER_MINUTE;

/**
 * A stream that cannot enter the trunk, as when the remote does not answer: it stops for that once
 * the tries of the effect, with their pauses, are over.
 */
async function stoppedOutside(policy = TEST_POLICY) {
  const clock = handClock();
  const app = testApplication({ clock, policy });
  app.world.onIntegrate = () => {
    throw new Error("The remote did not answer.");
  };
  await plan(app, stream, oneStep);
  await runPastPauses(app, clock);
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
    await runPastPauses(app, clock);
    expect(await resumes(app)).toEqual([]);
  });

  it("is taken up again by boros itself once the wait is over, and gets into the trunk when the failure passed", async () => {
    const { app, clock } = await stoppedOutside();
    app.world.onIntegrate = () => undefined;
    clock.advance(WAIT_MS);
    await runPastPauses(app, clock);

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

  it("is a reason to work at once for whoever last looked before its wait ended, also when that instant is past", async () => {
    const { app, clock } = await stoppedOutside();
    const stopped = (await historyOf(app, stream)).at(-1)?.meta.occurredAt ?? 0;
    const due = InstantSchema.parse(stopped + WAIT_MS);
    clock.advance(due + MS_PER_MINUTE - clock.now());

    expect(await nextWake(app, InstantSchema.parse(due - 1))).toBe(due);
    expect(await nextWake(app, due)).toBeUndefined();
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
      await runPastPauses(app, clock);
    }
    expect(await resumes(app)).toHaveLength(2);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await nextWake(app)).toBeUndefined();
  });

  it("is never taken up by itself when the policy leaves every stopped stream to its owner", async () => {
    const never = PolicySchema.parse({ ...TEST_POLICY, revisit: { times: 0 } });
    const { app, clock } = await stoppedOutside(never);
    clock.advance(100 * WAIT_MS);
    await runPastPauses(app, clock);
    expect(await resumes(app)).toEqual([]);
    expect(await nextWake(app)).toBeUndefined();
  });
});

describe("a stream whose runs kept ending before their agent had a turn", () => {
  it("spends no attempt, stops for that, and is taken up again by boros itself once the wait is over", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    const { usage } = app.world;
    app.world.usage = { ...usage, turns: 0 };
    app.world.onRun = () => ({ kind: "failed", why: "The session could not start." });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(app.world.log.filter((line) => line.startsWith("run"))).toEqual(
      Array(3).fill("run stream-1 step 0 attempt 1"),
    );
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "runs_without_turn" });

    app.world.usage = usage;
    app.world.onRun = () => ({ kind: "succeeded", summary: "done" });
    clock.advance(WAIT_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await resumes(app)).map(({ meta }) => meta.actor)).toEqual([{ kind: "system" }]);
  });
});

/** Moves the clock past the wait of each revisit, more times than the policy has revisits. */
async function waitOutRevisits(
  app: Parameters<typeof runPastPauses>[0],
  clock: ReturnType<typeof handClock>,
) {
  for (let turn = 0; turn < 4; turn++) {
    clock.advance(WAIT_MS);
    await runPastPauses(app, clock);
  }
}

/** An application whose gates do not answer while the test says they are away. */
function gatesAway() {
  const clock = handClock();
  const app = testApplication({ clock });
  const gates = { away: true };
  app.world.onGates = () => {
    if (gates.away) throw new Error("The machine of the gates did not answer.");
    return { kind: "passed" };
  };
  return { app, clock, gates };
}

const resumedByItself = async (app: Parameters<typeof historyOf>[0]) =>
  (await resumes(app)).filter((event) => event.meta.actor.kind === "system");

describe("the revisits of a stream that stopped outside its work", () => {
  it("are given again once its owner took it up, and it stops outside its work again", async () => {
    const { app, clock } = await stoppedOutside();
    await waitOutRevisits(app, clock);
    expect(await resumedByItself(app)).toHaveLength(2);

    await tell(app, stream, { type: "ResumeStream" });
    await runPastPauses(app, clock);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    await waitOutRevisits(app, clock);

    expect(await resumedByItself(app)).toHaveLength(4);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await nextWake(app)).toBeUndefined();
  });

  it("are given again all of them once it sealed a step after using them", async () => {
    const { app, clock, gates } = gatesAway();
    app.world.onIntegrate = () => {
      throw new Error("The remote did not answer.");
    };
    await plan(app, stream, twoSteps);
    await runPastPauses(app, clock);
    clock.advance(WAIT_MS);
    await runPastPauses(app, clock);
    gates.away = false;
    clock.advance(WAIT_MS);
    await runPastPauses(app, clock);
    const history = await historyOf(app, stream);
    const beforeSealed = history.slice(
      0,
      history.findIndex((event) => event.body.type === "StepSealed"),
    );
    expect(beforeSealed.filter((event) => event.body.type === "StreamResumed")).toHaveLength(2);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });

    await waitOutRevisits(app, clock);
    expect(await resumedByItself(app)).toHaveLength(4);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(await nextWake(app)).toBeUndefined();
  });

  it("are not given again when it only failed again, however its revisits went", async () => {
    const { app, clock } = gatesAway();
    await plan(app, stream, twoSteps);
    await runPastPauses(app, clock);
    await waitOutRevisits(app, clock);
    expect(await resumedByItself(app)).toHaveLength(2);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "effect_failed" });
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
