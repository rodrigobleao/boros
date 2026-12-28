import { InstantSchema, MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import {
  CALLS_FROM_THE_TRUNK_ON,
  CALLS_OF_A_RUN,
  CALLS_OF_A_STEP,
  CALLS_OF_LOOKING_FOR_A_GUIDE,
} from "../../testing/calls.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { DIAGNOSED } from "../../testing/endings.ts";
import {
  type FakeEnding,
  FakeWorld,
  TEST_POLICY,
  type TestApplication,
  testApplication,
} from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { FORECAST_OF_TEST_POLICY } from "../../testing/projects.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, twoSteps, until } from "../../testing/requests.ts";
import { toldOfOneRun } from "../../testing/run-times.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { PlanAnswerSchema } from "../plan-answer.ts";

const planner = { runtime: "fake", model: "the-planner" };
const strongest = { runtime: "fake", model: "the-strongest" };

/** The policy as it comes, but for one attempt at a step and a planner of its own. */
const ONE_ATTEMPT = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  routes: { ...TEST_POLICY.routes, plan: planner },
});
const DIAGNOSED_FIRST = PolicySchema.parse({
  ...ONE_ATTEMPT,
  routes: { ...ONE_ATTEMPT.routes, diagnose: strongest, rescue: strongest },
});

const done: FakeEnding = { kind: "succeeded", summary: "done" };
const gaveUp: FakeEnding = { kind: "failed", why: "it does not build" };

const smaller = {
  steps: [
    { title: "Add the route", instructions: "Only the route." },
    { title: "Add the handler", instructions: "Only the handler." },
  ],
  assumptions: ["The route comes first."],
};

const openings = (app: TestApplication) =>
  app.world.opened.filter((line) => !line.startsWith("export")).map((line) => line.split(" ")[0]);

const eventsOf = async (app: TestApplication) => (await historyOf(app, stream)).map((event) => event.body);

/** Nobody can do the second step as it was first asked. The steps of a new plan are done at once. */
function hardSecondStep(world: FakeWorld): void {
  world.onRun = (request) => (request.instructions === "Expose the books." ? gaveUp : done);
  world.onReplan = () => smaller;
}

async function replanned(policy = ONE_ATTEMPT): Promise<TestApplication> {
  const app = testApplication({ policy });
  hardSecondStep(app.world);
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  return app;
}

describe("a stream whose step nothing finished", () => {
  it("has what is left planned again into smaller steps, carries them out and reaches the trunk", async () => {
    const app = await replanned();
    expect(app.world.log.filter((line) => !line.startsWith("gates"))).toEqual([
      "run stream-1 step 0 attempt 1",
      "commit stream-1 step 0",
      "run stream-1 step 1 attempt 1",
      "replan stream-1",
      "run stream-1 step 1 attempt 1",
      "commit stream-1 step 1",
      "run stream-1 step 2 attempt 1",
      "commit stream-1 step 2",
      "merge stream-1",
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    const replan = (await eventsOf(app)).find((event) => event.type === "StreamReplanned");
    expect(replan).toEqual({
      type: "StreamReplanned",
      step: 1,
      steps: smaller.steps,
      assumptions: ["The route comes first."],
      usage: app.world.usage,
      forecast: {
        ...FORECAST_OF_TEST_POLICY,
        costMicroUsd: 3 * app.world.usage.costMicroUsd + FORECAST_OF_TEST_POLICY.costMicroUsd,
      },
    });
  });

  it("asks the planner with the plan as it was, the step that failed and why, to read and to change nothing", async () => {
    const app = await replanned();
    const asked = app.world.requests[2];
    expect(asked).toMatchObject({
      purpose: "replan",
      access: "read",
      route: planner,
      step: 1,
      attempt: 1,
      instructions: "Sell books",
    });
    expect(asked?.workspace).toEqual(app.world.requests[1]?.workspace);
    expect(asked?.answer).toMatchObject({ required: ["steps", "assumptions"] });
    expect(asked?.brief).toEqual({
      opening: [
        "You are planning again what is left of a piece of work in this repository. One of its steps was tried in every way there was and never passed, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.",
        "What is wanted:\nSell books",
        "The plan as it was:\n1. Add the model (done and committed)\n2. Add the endpoint (failed)\nThe steps that are done stay as they are, and are not planned again.",
        "The step that failed was asked like this:\nAdd the endpoint\nExpose the books.",
        "The last attempt at this step stopped and said: it does not build\nThe work of the last attempt is in this folder, not committed: `git diff` shows it. It is put aside before the first of the new steps starts.",
        "When a step is done, these checks of the project run on it, and every one has to pass:\n- tests: `run-the-tests`",
        "Use as few steps as the work has.",
        toldOfOneRun("30 minutes"),
        [
          "boros makes the branch, commits each step and merges the work into the trunk by itself.",
          "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.",
          "Whoever carries out a step can do none of this, so plan no step whose only work is one of these things.",
        ].join("\n"),
        "Answer with the steps that take the place of the step that failed and of every step after it, in the order they are carried out: smaller steps, or the same work asked rightly when the step asked for the wrong thing. Say what you took for granted where the request did not say.\nThe stream has room for 19 more steps at most.",
      ].join("\n\n"),
    });
  });

  it("leaves the workspace to the planner as the last run left it, and starts the first new step from a clean one", async () => {
    const app = await replanned();
    // The two steps as they were first asked, and the two of the new plan. The planning opens nothing.
    expect(openings(app)).toEqual(["prepare", "prepare", "prepare", "prepare"]);
    const first = app.world.requests[3];
    expect(first).toMatchObject({
      purpose: "implement",
      step: 1,
      attempt: 1,
      instructions: "Only the route.",
    });
    expect(first?.session).toBeUndefined();
    expect(first?.brief.opening).toContain("Step 2 of 3: Add the route\nOnly the route.");
    expect(first?.brief.opening).not.toContain("it does not build");
  });

  it("tells the planner what the diagnosis found, when the step was diagnosed", async () => {
    const app = await replanned(DIAGNOSED_FIRST);
    const asked = app.world.requests.find((request) => request.purpose === "replan");
    expect(asked?.brief.opening).toContain(
      `\n\nSomeone who read the work of the first tries at this step, and wrote none, says why they did not pass. It was said before any later try, and knows nothing of what the checks answered since:\nThe cause: ${DIAGNOSED.cause}\n`,
    );
  });

  it.each([
    [
      "an answer that is not a plan",
      { opinion: "it is hard" },
      `The planner ended without the plan that was asked. What was wrong: steps (${zodSays(PlanAnswerSchema, { opinion: "it is hard" }, "steps")}).`,
    ],
    ["a planner that fails", { kind: "failed", why: "the model crashed" }, "the model crashed"],
    [
      "a plan that is too long for a stream",
      {
        steps: Array.from({ length: 21 }, () => ({ title: "One more", instructions: "Do it." })),
        assumptions: [],
      },
      "The plan has 21 steps, and a stream holds 20. The work is more than one stream.",
    ],
  ])(
    "is parked for the failure of its step after %s, saying that a new plan was asked for, when no analyst is to be had",
    async (_what, answer, why) => {
      const app = testApplication({ policy: ONE_ATTEMPT });
      hardSecondStep(app.world);
      app.world.onReplan = () => answer;
      app.world.onAnalyze = () => ({ kind: "failed", why: "the analyst crashed" });
      await plan(app, stream, twoSteps);
      await runUntilIdle(app);

      const events = await eventsOf(app);
      expect(events.find((event) => event.type === "ReplanningFailed")).toEqual({
        type: "ReplanningFailed",
        why,
        usage: app.world.usage,
      });
      expect(events.slice(-4).map((event) => event.type)).toEqual([
        "ReplanningFailed",
        "AnalystAskedAtLadderEnd",
        "AnalystFailed",
        "StreamParked",
      ]);
      expect(await statusOf(app, stream)).toMatchObject({
        status: "parked",
        reason: "attempts_exhausted",
        detail: "A new plan of what was left was asked for, and none came. it does not build",
      });
    },
  );

  it("waits for a planner that is out of quota, and is planned again when the planner takes work again", async () => {
    const clock = handClock();
    const app = testApplication({ policy: ONE_ATTEMPT, clock });
    const resetsAt = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
    let asked = 0;
    hardSecondStep(app.world);
    app.world.remembers = false;
    app.world.onReplan = () =>
      ++asked === 1 ? { kind: "postponed", why: "out of quota", until: resetsAt } : smaller;
    await plan(app, stream, twoSteps);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "replanning", hold: { until: resetsAt } });
    expect(asked).toBe(1);
    expect(await nextWake(app)).toBe(resetsAt);

    clock.advance(30 * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has its planner stopped when the stream is cancelled", async () => {
    const app = testApplication({ policy: ONE_ATTEMPT });
    hardSecondStep(app.world);
    app.world.onReplan = () => new Promise<never>(() => {});
    await plan(app, stream, twoSteps);
    const working = runUntilIdle(app);
    await until(() => app.world.requests.length === 3);
    await tell(app, stream, { type: "CancelStream", why: "The feature was dropped." });
    await working;

    expect(app.world.stopped).toEqual([{ kind: "run", ref: app.world.requests[2]?.run }]);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { status: "replanning" } });
  });
});

const CALLS_WITH_A_DIAGNOSIS = CALLS_OF_A_RUN + 1 + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_WITH_A_NEW_PLAN = CALLS_WITH_A_DIAGNOSIS + CALLS_OF_LOOKING_FOR_A_GUIDE;

describe.each([
  ["a step that is diagnosed and rescued", DIAGNOSED_FIRST, "diagnose", CALLS_WITH_A_DIAGNOSIS],
  ["a step that is planned again", ONE_ATTEMPT, "replan", CALLS_WITH_A_NEW_PLAN],
])("the process dying at any call, with %s", (_what, policy, asked, calls) => {
  /** The first run of the step gives up. Whoever comes after it does the work. */
  const hardAtFirst = (world: FakeWorld) => {
    world.onRun = (request) =>
      request.instructions === "Create the book model." && request.attempt === 1 ? gaveUp : done;
    world.onReplan = () => ({ steps: smaller.steps.slice(0, 1), assumptions: [] });
    return world;
  };

  it("dies at every call that the work makes: none is left out", async () => {
    const world = hardAtFirst(new FakeWorld());
    const counted = await callsIn(testApplication({ world, policy }), async (app) => {
      await plan(app, stream, oneStep);
      await runUntilIdle(app);
    });
    expect(counted).toBe(calls);
    expect(world.log.filter((line) => line.startsWith(asked))).toHaveLength(1);
  });

  it.each(everyDeath(calls))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, and asks once",
    async (death) => {
      const store = new MemoryStore();
      const world = hardAtFirst(new FakeWorld());
      const dying = mortal(testApplication({ store, world, policy, ids: sequentialIds("first") }), death);
      await plan(dying.app, stream, oneStep);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, policy, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "asked", reading: 1 },
      });
      expect(world.log.filter((line) => line.startsWith(asked))).toHaveLength(1);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );
});
