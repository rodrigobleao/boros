import { MS_PER_MINUTE, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeDisk, ROOMY_BYTES } from "../../testing/disk.ts";
import { type TestApplication, testApplication } from "../../testing/fakes.ts";
import {
  COST_OF_ANALYST_MICRO_USD,
  COST_OF_MERGED_MICRO_USD,
  COST_OF_RUN_PAST_FORECAST_MICRO_USD,
  costOfNextRun,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
} from "../../testing/past-forecast.ts";
import { historyOf, plan, statusOf, stream, tell, twoSteps, until } from "../../testing/requests.ts";
import { zodSays } from "../../testing/zod-says.ts";
import { AnalystAnswerSchema } from "../analyst-answer.ts";

const PLANNER_ROUTE = { runtime: "fake", model: "the-planner" };
const POLICY = PolicySchema.parse({
  ...POLICY_WITH_ANALYST,
  routes: { ...POLICY_WITH_ANALYST.routes, plan: PLANNER_ROUTE },
});
const REASON = "The endpoint and its page are one change.";
const REPLAN = { answer: "replan", why: REASON };
const ONE_NEW_STEP = {
  steps: [{ title: "Add the endpoint and its page", instructions: "Expose and show the books." }],
  assumptions: ["The page is in the same change."],
};
const COST_OF_PLANNER_MICRO_USD = 700;
const COST_OF_NEW_RUN_MICRO_USD = 100;
const NO_ROOM_BYTES = 1_000;
const SPENT_WHEN_PLANNED_AGAIN_MICRO_USD =
  COST_OF_MERGED_MICRO_USD +
  COST_OF_RUN_PAST_FORECAST_MICRO_USD +
  COST_OF_ANALYST_MICRO_USD +
  COST_OF_PLANNER_MICRO_USD;
const BEFORE_THE_NEW_PLAN = [
  "run stream-1 step 0 attempt 1",
  "commit stream-1 step 0",
  "run stream-1 step 1 attempt 1",
  "analyze stream-1",
  "replan stream-1",
];

async function streamWhoseAnalystAnswers(answers: unknown[], policy = POLICY) {
  const clock = handClock();
  const disk = new FakeDisk(ROOMY_BYTES);
  const app = testApplication({ policy, clock, disk });
  await mergeStreamThatGivesForecast(app);
  const { world } = app;
  world.onRun = ({ instructions }) => {
    const isStepThatFails = instructions === "Expose the books.";
    const isNew = instructions === "Expose and show the books.";
    costOfNextRun(
      world,
      isStepThatFails
        ? COST_OF_RUN_PAST_FORECAST_MICRO_USD
        : isNew
          ? COST_OF_NEW_RUN_MICRO_USD
          : COST_OF_MERGED_MICRO_USD,
    );
    return isStepThatFails
      ? { kind: "failed", why: "it does not build" }
      : { kind: "succeeded", summary: "done" };
  };
  world.onAnalyze = () => {
    costOfNextRun(world, COST_OF_ANALYST_MICRO_USD);
    return answers.shift();
  };
  world.onReplan = () => {
    costOfNextRun(world, COST_OF_PLANNER_MICRO_USD);
    return ONE_NEW_STEP;
  };
  world.log.length = 0;
  world.requests.length = 0;
  await plan(app, stream, twoSteps);
  return { app, clock, disk };
}

async function readEventsAfterAnalyst(app: TestApplication) {
  const bodies = (await historyOf(app, stream)).map(({ body }) => body);
  return bodies.slice(bodies.findIndex(({ type }) => type === "AnalystAsked") + 1);
}

function listAgentsAndCommits({ world }: TestApplication): string[] {
  return world.log.filter((line) => !line.startsWith("gates"));
}

function findRequestsToPlanner({ world }: TestApplication) {
  return world.requests.filter(({ purpose }) => purpose === "replan");
}

describe("a stream whose analyst asks for a new plan of the rest", () => {
  it("has the new steps carried out in place of those that were left, under a new forecast, and reaches the trunk", async () => {
    const { app } = await streamWhoseAnalystAnswers([REPLAN]);
    await runUntilIdle(app);

    expect(listAgentsAndCommits(app)).toEqual([
      ...BEFORE_THE_NEW_PLAN,
      "run stream-1 step 1 attempt 1",
      "commit stream-1 step 1",
      "merge stream-1",
    ]);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await readEventsAfterAnalyst(app)).slice(0, 4)).toMatchObject([
      { type: "AnalystSaidReplan", why: REASON, usage: { costMicroUsd: COST_OF_ANALYST_MICRO_USD } },
      {
        type: "ReplanningStarted",
        step: 1,
        feedback: { kind: "asked_by_analyst", why: REASON },
        route: PLANNER_ROUTE,
      },
      {
        type: "StreamReplanned",
        step: 1,
        steps: ONE_NEW_STEP.steps,
        usage: { costMicroUsd: COST_OF_PLANNER_MICRO_USD },
        forecast: {
          costMicroUsd: SPENT_WHEN_PLANNED_AGAIN_MICRO_USD + COST_OF_MERGED_MICRO_USD,
          basis: "all_streams",
          streams: 1,
        },
      },
      { type: "RunStarted", step: 1, attempt: 1 },
    ]);
  });

  it("has the planner told the sentence of the analyst and no failure, with the plan and the route of any other planning", async () => {
    const { app } = await streamWhoseAnalystAnswers([REPLAN]);
    await runUntilIdle(app);
    const [asked, ...others] = findRequestsToPlanner(app);
    expect(others).toEqual([]);
    expect(asked).toMatchObject({
      access: "read",
      route: PLANNER_ROUTE,
      step: 1,
      instructions: "Sell books",
    });
    expect(asked?.workspace).toEqual(requestsToAnalyst(app.world)[0]?.workspace);
    expect(asked?.brief.opening).toContain(
      `\n\nWhy the analyst asked for a new plan:\n${REASON}\n\nThe plan as it was:\n1. Add the model (done and committed)\n2. Add the endpoint (the work is at this step)\n`,
    );
    expect(asked?.brief.opening).not.toMatch(/fail|it does not build/);
  });

  it("has the planner told what the checks refused at the step", async () => {
    const { app } = await streamWhoseAnalystAnswers([REPLAN]);
    const { onRun } = app.world;
    app.world.onRun = (request) => {
      onRun(request);
      return { kind: "succeeded", summary: "done" };
    };
    app.world.onGates = () => {
      const isStepThatFails = app.world.requests.at(-1)?.instructions === "Expose the books.";
      return isStepThatFails
        ? { kind: "failed", gate: "tests", detail: "expected 2, got 3" }
        : { kind: "passed" };
    };
    await runUntilIdle(app);
    expect(findRequestsToPlanner(app)[0]?.brief.opening).toContain(
      "1. The check tests refused the work. The end of what it printed:\nexpected 2, got 3",
    );
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("holds a sentence that is cut to what the log holds", async () => {
    const { app } = await streamWhoseAnalystAnswers([{ ...REPLAN, why: "w".repeat(900) }]);
    await runUntilIdle(app);
    const why = `${"w".repeat(494)} [cut]`;
    expect((await readEventsAfterAnalyst(app))[0]).toMatchObject({ type: "AnalystSaidReplan", why });
    expect(findRequestsToPlanner(app)[0]?.brief.opening).toContain(`new plan:\n${why}\n`);
  });

  it("is not planned again for an answer with no reason: the analyst is asked again, and told what was wrong", async () => {
    const withoutReason = { answer: "replan", why: " " };
    const { app } = await streamWhoseAnalystAnswers([withoutReason, REPLAN]);
    await runUntilIdle(app);
    const empty = zodSays(AnalystAnswerSchema, withoutReason, "why");
    const why = `The analyst ended without the answer that was asked. What was wrong: why (${empty}).`;
    expect((await readEventsAfterAnalyst(app)).slice(0, 3)).toMatchObject([
      { type: "AnalystFailed", why },
      { type: "AnalystSaidReplan", why: REASON },
      { type: "ReplanningStarted" },
    ]);
    expect(requestsToAnalyst(app.world)[1]?.brief.opening).toContain(why);
  });
});

describe("a stream whose analyst asked for a new plan, and no plan came", () => {
  it("is parked for the planning, taken up by boros and has the planner asked the same again", async () => {
    const { app, clock } = await streamWhoseAnalystAnswers([REPLAN]);
    const { onReplan } = app.world;
    app.world.onReplan = () => ({ kind: "failed", why: "the model crashed" });
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "planning_failed",
      detail: "A new plan of what was left was asked for, and none came. the model crashed",
      at: { status: "replanning", step: 1 },
    });
    expect(listAgentsAndCommits(app)).toEqual(BEFORE_THE_NEW_PLAN);

    const wait = POLICY.revisit.afterMinutes * MS_PER_MINUTE;
    expect(await nextWake(app)).toBe(clock.now() + wait);
    app.world.onReplan = onReplan;
    clock.advance(wait);
    await runUntilIdle(app);
    const [first, second, ...others] = findRequestsToPlanner(app);
    expect(second?.brief).toEqual(first?.brief);
    expect(others).toEqual([]);
    expect(requestsToAnalyst(app.world)).toHaveLength(1);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("has its planner stopped when it is cancelled, and the planner asked again when it is taken up", async () => {
    const { app } = await streamWhoseAnalystAnswers([REPLAN]);
    const { onReplan } = app.world;
    app.world.onReplan = () => new Promise<never>(() => {});
    const working = runUntilIdle(app);
    await until(() => findRequestsToPlanner(app).length === 1);
    await tell(app, stream, { type: "CancelStream", why: "The feature was dropped." });
    await working;
    expect(app.world.stopped).toEqual([{ kind: "run", ref: findRequestsToPlanner(app)[0]?.run }]);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "cancelled",
      at: { status: "replanning", failure: { kind: "asked_by_analyst", why: REASON } },
    });

    app.world.onReplan = onReplan;
    await tell(app, stream, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(findRequestsToPlanner(app)).toHaveLength(2);
    expect((await statusOf(app, stream)).status).toBe("merged");
  });
});

describe("two streams of a project, one of which is planned again for its analyst", () => {
  it("leave each other alone: the answer changes no event, state or forecast of the other, which goes on to the trunk", async () => {
    const other = StreamIdSchema.parse("other");
    const oneAtATime = PolicySchema.parse({ ...POLICY, maxConcurrentStreams: 1 });
    const { app, disk } = await streamWhoseAnalystAnswers([REPLAN], oneAtATime);
    await plan(app, other, twoSteps);
    const readOther = async () => ({
      events: await historyOf(app, other),
      state: await statusOf(app, other),
    });
    const before = await readOther();
    expect(before.state).toMatchObject({
      status: "ready",
      forecast: { costMicroUsd: 2 * COST_OF_MERGED_MICRO_USD },
    });

    app.world.onReplan = () => {
      disk.free = NO_ROOM_BYTES;
      return ONE_NEW_STEP;
    };
    await runUntilIdle(app);
    expect((await readEventsAfterAnalyst(app)).map(({ type }) => type)).toEqual([
      "AnalystSaidReplan",
      "ReplanningStarted",
      "StreamReplanned",
    ]);
    expect(await readOther()).toEqual(before);

    disk.free = ROOMY_BYTES;
    app.world.onRun = () => {
      costOfNextRun(app.world, COST_OF_NEW_RUN_MICRO_USD);
      return { kind: "succeeded", summary: "done" };
    };
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await statusOf(app, other)).status).toBe("merged");
  });
});
