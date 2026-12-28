import { InstantSchema, MS_PER_MINUTE, PlanSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_PLANNING, CALLS_OF_A_STEP } from "../../testing/calls.ts";
import { handClock, sequentialIds } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { FakeWorld, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { historyOf, open, statusOf, stream } from "../../testing/requests.ts";
import { toldOfOneRun } from "../../testing/run-times.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { PlanAnswerSchema } from "../plan-answer.ts";

const planner = { runtime: "fake", model: "the-planner" };
const withPlanner = PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, plan: planner } });

const twoSteps = {
  steps: [
    { title: "Add the model", instructions: "Create the book model, with its test." },
    { title: "Add the endpoint", instructions: "Expose the books." },
  ],
  assumptions: ["Prices are in cents."],
};

describe("a request that says only what is wanted", () => {
  it("is planned by boros, carried out step by step and taken into the trunk", async () => {
    const app = testApplication({ policy: withPlanner });
    app.world.onPlan = () => twoSteps;
    await open(app, stream);
    await runUntilIdle(app);

    expect(app.world.log).toEqual([
      "plan stream-1",
      "run stream-1 step 0 attempt 1",
      "gates stream-1",
      "commit stream-1 step 0",
      "run stream-1 step 1 attempt 1",
      "gates stream-1",
      "commit stream-1 step 1",
      "merge stream-1",
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("asks the planner with the intent and the checks of the project, to read and to change nothing", async () => {
    const app = testApplication({ policy: withPlanner });
    await open(app, stream, "Let readers search the catalogue by author.");
    await runUntilIdle(app);

    const asked = app.world.requests[0];
    expect(asked).toMatchObject({ purpose: "plan", access: "read", route: planner });
    expect(asked?.answer).toMatchObject({ required: ["steps", "assumptions"] });
    expect(asked?.brief.opening).toBe(
      [
        "You are planning a piece of work in this repository before anyone starts it. You may read and run anything here, and change nothing.",
        "What is wanted:\nLet readers search the catalogue by author.",
        "When a step is done, these checks of the project run on it, and every one has to pass:\n- tests: `run-the-tests`",
        "Use as few steps as the work has.",
        [
          "A stream holds 20 steps at most: a longer plan is refused, and work that needs more is more than one stream.",
          "A reviewer is shown a plan whole up to 20000 characters of instructions in all; in a longer one the longest steps lose their end, so put early in the instructions of a step whatever must hold in review.",
          "Whoever carries out a step is shown the request, as the goal of the whole work, and that step: not the other steps of the plan.",
        ].join("\n"),
        toldOfOneRun("30 minutes"),
        [
          "boros makes the branch, commits each step and merges the work into the trunk by itself.",
          "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.",
          "Whoever carries out a step can do none of this, so plan no step whose only work is one of these things.",
        ].join("\n"),
        "Answer with the steps, in the order they are carried out, and with what you took for granted where the request did not say.",
      ].join("\n\n"),
    );
  });

  it("records what the planner took for granted, and what the planning consumed", async () => {
    const app = testApplication({});
    app.world.onPlan = () => twoSteps;
    await open(app, stream);
    await runUntilIdle(app);

    const planned = (await historyOf(app, stream)).find((event) => event.body.type === "StreamPlanned");
    expect(planned?.body).toMatchObject({
      assumptions: ["Prices are in cents."],
      usage: { costMicroUsd: 10_000 },
      plan: [{ title: "Add the model" }, { title: "Add the endpoint" }],
    });
  });

  it("starts its first step from a clean workspace, whatever the planner left there", async () => {
    const app = testApplication({});
    await open(app, stream);
    await runUntilIdle(app);
    // Before the planning, after it, and before the run of the step.
    expect(app.world.opened).toEqual(["prepare stream-1", "prepare stream-1", "prepare stream-1"]);
  });

  it("is planned again when the planner gives no plan, and is parked when the next one gives none either", async () => {
    const app = testApplication({});
    app.world.onPlan = () => ({ kind: "failed", why: "the planner crashed" });
    await open(app, stream);
    await runUntilIdle(app);

    expect(app.world.log).toEqual(["plan stream-1", "plan stream-1"]);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "planning_failed",
      detail: "The planning ended 2 times without a plan.",
    });
  });

  it.each([
    [
      "an answer that is not a plan",
      { opinion: "it is easy" },
      `steps (${zodSays(PlanAnswerSchema, { opinion: "it is easy" }, "steps")})`,
    ],
    [
      "a plan with no step",
      { steps: [], assumptions: [] },
      `steps (${zodSays(PlanAnswerSchema, { steps: [], assumptions: [] }, "steps")})`,
    ],
    [
      "a step with no instructions",
      { steps: [{ title: "Do it", instructions: "" }], assumptions: [] },
      `steps.0.instructions (${zodSays(PlanAnswerSchema, { steps: [{ title: "Do it", instructions: "" }], assumptions: [] }, "steps.0.instructions")})`,
    ],
    [
      "a step whose title is only spaces",
      { steps: [{ title: " \n ", instructions: "Do it." }], assumptions: [] },
      // The title is read on one line, and so becomes empty before it is held to the limits of a plan.
      `steps.0.title (${zodSays(PlanSchema, [{ title: "", instructions: "Do it." }], "0.title")})`,
    ],
  ])("counts %s as no plan, and says which field was wrong", async (_what, answer, wrong) => {
    const app = testApplication({});
    let asked = 0;
    app.world.onPlan = () => (++asked === 1 ? answer : twoSteps);
    await open(app, stream);
    await runUntilIdle(app);

    const failed = (await historyOf(app, stream)).find((event) => event.body.type === "PlanningFailed");
    expect(failed?.body).toMatchObject({
      why: `The planner ended without the plan that was asked. What was wrong: ${wrong}.`,
    });
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("does not cut a plan that is too long for one stream: the work is asked to be planned again", async () => {
    const app = testApplication({});
    const step = { title: "One more", instructions: "Do it." };
    app.world.onPlan = () => ({ steps: Array.from({ length: 21 }, () => step), assumptions: [] });
    await open(app, stream);
    await runUntilIdle(app);

    const failed = (await historyOf(app, stream)).find((event) => event.body.type === "PlanningFailed");
    expect(failed?.body).toMatchObject({
      why: "The plan has 21 steps, and a stream holds 20. The work is more than one stream.",
    });
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", reason: "planning_failed" });
  });

  it("fits the words of the planner to the limits of a plan, and says where it cut", async () => {
    const app = testApplication({});
    app.world.onPlan = () => ({
      steps: [{ title: `Add the model\n${"x".repeat(200)}`, instructions: "Create it." }],
      assumptions: Array.from({ length: 12 }, (_, index) => `Assumption ${index + 1}.`),
    });
    await open(app, stream);
    await runUntilIdle(app);

    const planned = (await historyOf(app, stream)).find((event) => event.body.type === "StreamPlanned");
    if (planned?.body.type !== "StreamPlanned") throw new Error("The stream was not planned.");
    expect(planned.body.plan[0]?.title).toMatch(/^Add the model x{100}x* \[cut\]$/);
    expect(planned.body.plan[0]?.title).toHaveLength(120);
    expect(planned.body.assumptions).toHaveLength(10);
  });

  it("waits for a planner that is out of quota, and is planned when the planner takes work again", async () => {
    const clock = handClock();
    const app = testApplication({ clock });
    const resetsAt = InstantSchema.parse(clock.now() + 30 * MS_PER_MINUTE);
    let asked = 0;
    app.world.remembers = false;
    app.world.onPlan = () =>
      ++asked === 1 ? { kind: "postponed", why: "out of quota", until: resetsAt } : twoSteps;
    await open(app, stream);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "queued", failures: 0 });
    expect(await nextWake(app)).toBe(resetsAt);

    clock.advance(30 * MS_PER_MINUTE);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

const CALLS_WITH_A_PLANNING = CALLS_OF_A_PLANNING + CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;

describe("the process dying at any call, with a stream that boros plans", () => {
  it("dies at every call that the work makes: none is left out", async () => {
    const calls = await callsIn(testApplication({}), async (app) => {
      await open(app, stream);
      await runUntilIdle(app);
    });
    expect(calls).toBe(CALLS_WITH_A_PLANNING);
  });

  it.each(everyDeath(CALLS_WITH_A_PLANNING))(
    "at call $atCall, $moment it took effect: a new process finishes the stream, planned once",
    async (death) => {
      const store = new MemoryStore();
      const world = new FakeWorld();
      const dying = mortal(testApplication({ store, world, ids: sequentialIds("first") }), death);
      await open(dying.app, stream);
      await Promise.race([runUntilIdle(dying.app), dying.died]);
      await dying.atRest();

      const survivor = testApplication({ store, world, ids: sequentialIds("second") });
      await runUntilIdle(survivor);

      expect(await statusOf(survivor, stream)).toEqual({
        status: "merged",
        commit: world.trunk,
        trunk: { kind: "asked", reading: 1 },
      });
      expect(world.log.filter((line) => line.startsWith("plan"))).toHaveLength(1);
      expect(world.log.filter((line) => line.startsWith("merge"))).toHaveLength(1);
    },
  );
});
