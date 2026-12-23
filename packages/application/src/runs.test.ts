import { InstantSchema, MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { sessionsOf, usageOf } from "./history.ts";
import { ProjectConfigSchema } from "./project.ts";
import { nextWake, runUntilIdle } from "./run.ts";
import { handClock } from "./testing/clocks.ts";
import { TEST_POLICY, TEST_PROJECT, type TestApplication, testApplication } from "./testing/fakes.ts";
import { historyOf, oneStep, open, plan, statusOf, stream, twoSteps } from "./testing/requests.ts";

describe("a run", () => {
  it("is told the goal, the step, the checks and how to work, and is held to the limits of the policy", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, budget: { runUsd: 3, runMinutes: 7 } });
    const app = testApplication({ policy });
    await plan(app, stream, twoSteps);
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
      limits: { costUsd: 3, timeoutMs: 7 * MS_PER_MINUTE },
      instructions: "Create the book model.",
    });
    expect(first).not.toHaveProperty("session");
  });

  it("starts from a clean workspace the first time, and from the work that is there after a refusal", async () => {
    const app = testApplication({});
    // The gates refuse the work of the first run twice: once, and again when they are asked again.
    let gateRuns = 0;
    app.world.onGates = () =>
      gateRuns++ < 2 ? { kind: "failed", gate: "tests", detail: "expected 2, got 3" } : { kind: "passed" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const retry = app.world.requests[1];
    expect(app.world.opened).toEqual(["prepare stream-1", "reopen stream-1"]);
    expect(retry?.session).toBe(app.world.requests[0] && `session-of-${app.world.requests[0].run.id}`);
    expect(retry?.brief.followUp).toContain("The check tests refused your work.");
    expect(retry?.brief.followUp).toContain("expected 2, got 3");
    expect(retry?.brief.opening).toContain("the check tests refused it");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("keeps only the end of what a failing check printed", async () => {
    const app = testApplication({ policy: PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 }) });
    app.world.onGates = () => ({ kind: "failed", gate: "tests", detail: `${"x".repeat(5_000)}the end` });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const failed = (await historyOf(app, stream)).find((event) => event.body.type === "GatesFailed");
    expect(failed?.body).toMatchObject({
      detail: expect.stringMatching(/^\[the start of the output is not shown\]\nx+the end$/),
    });
    expect(failed?.body).toMatchObject({ detail: expect.any(String) });
    expect(JSON.stringify(failed?.body).length).toBeLessThan(2_200);
  });

  it("may never write the repository of its project, whoever does the work: a step, a review or a plan", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });
    const app = testApplication({ policy });
    await open(app, stream);
    await runUntilIdle(app);

    expect(app.world.requests.map((request) => request.purpose)).toEqual(["plan", "implement", "review"]);
    for (const request of app.world.requests) {
      expect(request.isolation.protectedPaths).toEqual(["/repositories/shop.git"]);
    }
  });

  it("is counted: the stream knows how many runs it had and what they consumed", async () => {
    const app = testApplication({});
    app.world.onRun = ({ attempt }) =>
      attempt === 1 ? { kind: "failed", why: "the agent gave up" } : { kind: "succeeded", summary: "done" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    expect(sessionsOf(history)).toBe(2);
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
    expect(await nextWake(app)).toBe(clock.now() + MS_PER_MINUTE);
  });
});

describe("a project whose workspace has to be made ready", () => {
  const project = ProjectConfigSchema.parse({
    ...TEST_PROJECT,
    setup: [{ name: "install", command: ["install-what-it-needs"] }],
    environment: { STORE_DIR: "/caches/shop" },
  });
  const commandsOf = (app: TestApplication) =>
    app.world.rounds.map((round) => round.gates.map((gate) => gate.name).join("+"));

  it("is set up before each run, and again as the first thing of every round of gates", async () => {
    const app = testApplication({ project });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(commandsOf(app)).toEqual(["install", "install+tests"]);
    expect(app.world.rounds[0]?.ref.id).toBe(`${app.world.requests[0]?.run.id}-setup`);
    expect(app.world.log).toEqual([
      "gates stream-1",
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "merge stream-1",
    ]);
  });

  it("gives its variables to the commands and to the agent, and tells the agent how the folder was made ready", async () => {
    const app = testApplication({ project });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const [request] = app.world.requests;
    expect(app.world.rounds.every((round) => round.environment["STORE_DIR"] === "/caches/shop")).toBe(true);
    expect(request?.environment).toEqual({ STORE_DIR: "/caches/shop" });
    expect(request?.brief.opening).toContain(
      "This folder was made ready with the commands below, and they run again before the checks:\n- install: `install-what-it-needs`",
    );
  });

  it("starts no run in a workspace that could not be made ready, and parks the stream saying why", async () => {
    const app = testApplication({ project });
    app.world.onGates = () => ({ kind: "failed", gate: "install", detail: "the registry is unreachable" });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.requests).toEqual([]);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "effect_failed",
      detail: "The workspace could not be made ready: install failed. the registry is unreachable",
    });
  });

  it("tells the agent what happened when the setup fails after its run, as it does for any check", async () => {
    const app = testApplication({ project });
    // The first round makes the workspace ready for the run. The next two judge its work, and refuse it.
    const refusing = new Set([2, 3]);
    let rounds = 0;
    app.world.onGates = () =>
      refusing.has(++rounds)
        ? { kind: "failed", gate: "install", detail: "the lockfile is out of date" }
        : { kind: "passed" };
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(app.world.requests[1]?.brief.followUp).toContain("The check install refused your work.");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("what a run says about itself", () => {
  it("is cut with a mark when it is longer than an event may hold", async () => {
    const app = testApplication({});
    app.world.onRun = () => ({ kind: "succeeded", summary: "y".repeat(900) });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const succeeded = (await historyOf(app, stream)).find((event) => event.body.type === "RunSucceeded");
    expect(succeeded?.body).toMatchObject({ summary: expect.stringMatching(/^y{494} \[cut\]$/) });
  });
});
