import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { type FakeEnding, TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, tell, twoSteps } from "../../testing/requests.ts";
import { reportOf } from "../report.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const strongest = { runtime: "fake", model: "the-strongest" };

/** One attempt at a step, and then whatever rungs a test names. */
const naming = (routes: object, rest: object = {}) =>
  PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    ...rest,
    routes: { ...TEST_POLICY.routes, ...routes },
  });

const done: FakeEnding = { kind: "succeeded", summary: "done" };
const gaveUp: FakeEnding = { kind: "failed", why: "it does not build" };
const NOTHING = { reached: 0, solved: 0 };

/** The ladder as the report tells it, for the streams of an application that were named. */
async function ladderOf(app: TestApplication, ...names: string[]) {
  const histories = await Promise.all(names.map((name) => historyOf(app, id(name))));
  return reportOf(histories).ladder;
}

/** A step that only the model that is named can do. */
function onlyBy(app: TestApplication, model: string | undefined): void {
  app.world.onRun = (request) => (request.route.model === model ? done : gaveUp);
}

describe("the diagnoses of the report of the ladder", () => {
  it("counts a diagnosis by itself, and no rescue under a policy that names none", async () => {
    const app = testApplication({ policy: naming({ diagnose: strongest }, { replan: { times: 0 } }) });
    onlyBy(app, "nobody");
    await plan(app, id("diagnosed"), oneStep);
    await runUntilIdle(app);
    expect(await ladderOf(app, "diagnosed")).toMatchObject({
      attempts: { reached: 1, solved: 0 },
      diagnosis: { asked: 1, answered: 1, finished: 0, replanned: 0 },
      rescue: NOTHING,
    });
  });

  it("tells a diagnosis that was asked from one that was answered, and counts as finished after one only a step that had an answer", async () => {
    const app = testApplication({ policy: naming({ diagnose: strongest, rescue: strongest }) });
    onlyBy(app, "the-strongest");
    app.world.onDiagnose = () => ({ kind: "failed", why: "the model crashed" });
    await plan(app, id("unanswered"), oneStep);
    await runUntilIdle(app);
    expect(await ladderOf(app, "unanswered")).toMatchObject({
      diagnosis: { asked: 1, answered: 0, finished: 0, replanned: 0 },
      rescue: { reached: 1, solved: 1 },
    });
  });

  it("tells apart a diagnosed step that went on to a new plan from one that was finished", async () => {
    const app = testApplication({ policy: naming({ diagnose: strongest }) });
    app.world.onRun = (request) => (request.instructions === "Expose the books." ? gaveUp : done);
    app.world.onReplan = () => ({
      steps: [{ title: "Add the route", instructions: "Only the route." }],
      assumptions: [],
    });
    await plan(app, id("sent-on"), twoSteps);
    await runUntilIdle(app);
    // The step that took its place was finished, and it was not diagnosed.
    expect(await ladderOf(app, "sent-on")).toMatchObject({
      attempts: { reached: 3, solved: 2 },
      diagnosis: { asked: 1, answered: 1, finished: 0, replanned: 1 },
      replan: { reached: 1, solved: 1 },
    });
  });

  it("counts as finished, and not as gone on to a new plan, a diagnosed step that was committed after its new plan failed", async () => {
    const app = testApplication({ policy: naming({ diagnose: strongest }) });
    app.world.onRun = () => gaveUp;
    app.world.onReplan = () => ({ kind: "failed", why: "the planner crashed" });
    await plan(app, id("taken-up"), oneStep);
    await runUntilIdle(app);
    app.world.onRun = () => done;
    await tell(app, id("taken-up"), { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(await ladderOf(app, "taken-up")).toMatchObject({
      diagnosis: { asked: 1, answered: 1, finished: 1, replanned: 0 },
      replan: { reached: 1, solved: 1 },
    });
  });

  it("counts as gone on to a new plan only a step whose diagnosis was answered", async () => {
    const app = testApplication({ policy: naming({ diagnose: strongest }) });
    app.world.onRun = () => gaveUp;
    app.world.onDiagnose = () => ({ kind: "failed", why: "the model crashed" });
    await plan(app, id("unanswered"), oneStep);
    await runUntilIdle(app);
    expect(await ladderOf(app, "unanswered")).toMatchObject({
      diagnosis: { asked: 2, answered: 0, finished: 0, replanned: 0 },
      replan: { reached: 1, solved: 0 },
    });
  });
});
