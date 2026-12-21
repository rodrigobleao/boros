import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runsOf, usageOf } from "./history.ts";
import { nextWake, runUntilIdle } from "./run.ts";
import { handClock, TEST_POLICY, type TestApplication, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream, twoSteps } from "./testing/requests.ts";

describe("a run", () => {
  it("is told the goal, the step, the checks and how to work, and is held to the limits of the policy", async () => {
    const app = testApplication({});
    plan(app, stream, twoSteps);
    await runUntilIdle(app);

    const [first, second] = app.world.requests;
    expect(first?.brief.opening).toContain("Sell books");
    expect(first?.brief.opening).toContain("Step 1 of 2: Add the model\nCreate the book model.");
    expect(first?.brief.opening).toContain("- tests: `run-the-tests`");
    expect(first?.brief.opening).toContain("Leave your changes uncommitted.");
    expect(first?.brief.followUp).toBeUndefined();
    expect(second?.brief.opening).toContain("Step 2 of 2: Add the endpoint");
    expect(first).toMatchObject({
      route: { runtime: "fake" },
      limits: { costUsd: 2, timeoutMs: 30 * MS_PER_MINUTE },
      instructions: "Create the book model.",
    });
    expect(first).not.toHaveProperty("session");
  });

  it("starts from a clean workspace the first time, and from the work that is there after a refusal", async () => {
    const app = testApplication({});
    let gateRuns = 0;
    app.world.onGates = () =>
      gateRuns++ === 0 ? { kind: "failed", gate: "tests", detail: "expected 2, got 3" } : { kind: "passed" };
    plan(app, stream, oneStep);
    await runUntilIdle(app);

    const retry = app.world.requests[1];
    expect(app.world.opened).toEqual(["prepare stream-1", "reopen stream-1"]);
    expect(retry?.session).toBe(app.world.requests[0] && `session-of-${app.world.requests[0].run.id}`);
    expect(retry?.brief.followUp).toContain("The check tests refused your work.");
    expect(retry?.brief.followUp).toContain("expected 2, got 3");
    expect(retry?.brief.opening).toContain("the check tests refused it");
    expect(statusOf(app, stream).status).toBe("merged");
  });

  it("keeps only the end of what a failing check printed", async () => {
    const app = testApplication({ policy: PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 }) });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: `${"x".repeat(5_000)}the end` });
    plan(app, stream, oneStep);
    await runUntilIdle(app);

    const failed = historyOf(app, stream).find((event) => event.body.type === "GatesFailed");
    expect(failed?.body).toMatchObject({ detail: expect.stringMatching(/^x{1993}the end$/) });
  });

  it("is counted: the stream knows how many runs it had and what they consumed", async () => {
    const app = testApplication({});
    app.world.onRun = ({ attempt }) =>
      attempt === 1 ? { kind: "failed", why: "the agent gave up" } : { kind: "succeeded", summary: "done" };
    plan(app, stream, oneStep);
    await runUntilIdle(app);

    const history = historyOf(app, stream);
    expect(runsOf(history)).toBe(2);
    expect(usageOf(history)).toEqual({
      inputTokens: 2_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 200,
      costMicroUsd: 20_000,
      durationMs: 0,
      turns: 6,
    });
  });
});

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
    const resetsAt = clock.now() + 90 * MS_PER_MINUTE;
    refuseOnce(app, resetsAt);
    const other = StreamIdSchema.parse("stream-2");
    plan(app, stream, oneStep);
    plan(app, other, oneStep);
    await runUntilIdle(app);

    expect(statusOf(app, stream)).toMatchObject({ status: "ready", attempt: 1, hold: { until: resetsAt } });
    expect(statusOf(app, other).status).toBe("ready");
    expect(app.world.log).toEqual(["run stream-1 step 0 attempt 1"]);
    expect(nextWake(app)).toBe(resetsAt);

    clock.advance(90 * MS_PER_MINUTE);
    await runUntilIdle(app);

    expect(nextWake(app)).toBeUndefined();
    expect(app.world.opened).toEqual(["prepare stream-1", "reopen stream-1", "prepare stream-2"]);
    expect(app.world.requests[1]?.brief.opening).toContain("was cut short");
    expect([statusOf(app, stream).status, statusOf(app, other).status]).toEqual(["merged", "merged"]);
  });

  it("is asked again after the interval of the policy when it did not say until when", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    refuseOnce(app);
    plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(nextWake(app)).toBe(clock.now() + 10 * MS_PER_MINUTE);
  });

  it("is not asked again in a loop when it says it takes work this very instant", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    refuseOnce(app, clock.now());
    plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.log).toHaveLength(1);
    expect(nextWake(app)).toBe(clock.now() + MS_PER_MINUTE);
  });
});
