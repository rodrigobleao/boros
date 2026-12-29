import { runUntilIdle } from "@boros/application";
import {
  type FakeEnding,
  handClock,
  historyOf,
  oneStep,
  open,
  plan,
  statusOf,
  stream,
  TEST_POLICY,
  type TestApplication,
  testApplication,
} from "@boros/application/testing";
import { MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { endedOnMissingModel, init, missingModel } from "../testing/messages.ts";
import { reportOf } from "../testing/observe.ts";

const DEAD = "claude-opus-4-1";
const dead = { runtime: "fake", model: DEAD };
const alive = { runtime: "fake", model: "claude-sonnet-5-6" };
const rescuer = { runtime: "fake", model: "claude-opus-5-6" };

const policyWith = (routes: object) =>
  PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    gates: { rerunsOnFailure: 0 },
    review: { fromTier: "T0" },
    routes: { implement: alive, plan: alive, review: alive, diagnose: alive, rescue: rescuer, ...routes },
  });

function endingReadFromMessages() {
  const { ending } = reportOf([init, missingModel, endedOnMissingModel], undefined, DEAD);
  if (ending.kind !== "postponed") throw new Error(`The run ended as ${ending.kind}.`);
  return ending;
}

const failed: FakeEnding = { kind: "failed", why: "it does not build" };

function applicationOf(routes: object) {
  const clock = handClock();
  const app = testApplication({ policy: policyWith(routes), clock });
  const hold = {
    runtime: "fake",
    model: DEAD,
    until: clock.now() + TEST_POLICY.quota.retryMinutes * MS_PER_MINUTE,
    why: `The model ${DEAD} does not exist, or the account of Claude may not use it.`,
  };
  return { app, hold };
}

async function typesOfHistory(app: TestApplication): Promise<string[]> {
  return (await historyOf(app, stream)).map(({ body }) => body.type);
}

const SPENT = [
  "PlanningFailed",
  "RunFailed",
  "DiagnosisFailed",
  "ReviewFailed",
  "StepDiagnosed",
  "StreamParked",
];

describe("work that Claude Code refused because its model does not exist", () => {
  it("leaves a planning waiting for that model, and nothing failed", async () => {
    const { app, hold } = applicationOf({ plan: dead });
    app.world.onPlan = endingReadFromMessages;
    await open(app, stream);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "queued", hold });
    expect(app.world.requests.map(({ purpose }) => purpose)).toEqual(["plan"]);
    const types = await typesOfHistory(app);
    expect(types).toContain("PlanningPostponed");
    expect(types.filter((type) => SPENT.includes(type))).toEqual([]);
  });

  it("leaves a run waiting for that model with its attempt, its diagnosis and its rescue unspent", async () => {
    const { app, hold } = applicationOf({ implement: dead });
    app.world.onRun = endingReadFromMessages;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "ready",
      attempt: 1,
      rescued: false,
      diagnosis: undefined,
      hold,
    });
    expect(app.world.requests.map(({ purpose }) => purpose)).toEqual(["implement"]);
    const types = await typesOfHistory(app);
    expect(types).toContain("RunPostponed");
    expect(types.filter((type) => SPENT.includes(type))).toEqual([]);
  });

  it("leaves a review waiting for that model, and counts no review that failed", async () => {
    const { app, hold } = applicationOf({ review: dead });
    app.world.onReview = endingReadFromMessages;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({
      status: "reviewing",
      failures: 0,
      rescued: false,
      hold,
    });
    expect(app.world.requests.map(({ purpose }) => purpose)).toEqual(["implement", "review"]);
    const types = await typesOfHistory(app);
    expect(types).toContain("ReviewPostponed");
    expect(types.filter((type) => SPENT.includes(type))).toEqual([]);
  });

  it("leaves a diagnosis waiting for that model, and hands the step to no rescue without it", async () => {
    const { app, hold } = applicationOf({ diagnose: dead });
    app.world.onRun = () => failed;
    app.world.onDiagnose = endingReadFromMessages;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    expect(await statusOf(app, stream)).toMatchObject({ status: "diagnosing", rescued: false, hold });
    expect(app.world.requests.map(({ purpose }) => purpose)).toEqual(["implement", "diagnose"]);
    const types = await typesOfHistory(app);
    expect(types).toContain("DiagnosisPostponed");
    expect(types.filter((type) => SPENT.includes(type))).toEqual(["RunFailed"]);
  });

  it("writes in no event that the model is missing, but in words", async () => {
    const { app } = applicationOf({ implement: dead });
    app.world.onRun = endingReadFromMessages;
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const postponed = (await historyOf(app, stream)).filter(({ body }) => body.type === "RunPostponed");
    expect(postponed).toHaveLength(1);
    expect(JSON.stringify(postponed)).not.toContain("modelMissing");
  });
});
