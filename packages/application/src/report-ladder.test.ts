import { PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { reportOn } from "./front.ts";
import { reportOf, WorkReportSchema } from "./report.ts";
import { runUntilIdle } from "./run.ts";
import {
  type FakeEnding,
  TEST_POLICY,
  TEST_PROJECT,
  type TestApplication,
  testApplication,
} from "./testing/fakes.ts";
import { historyOf, oneStep, plan, twoSteps } from "./testing/requests.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const strongest = { runtime: "fake", model: "the-strongest" };
const another = { runtime: "fake", model: "another" };
const third = { runtime: "fake", model: "a-third" };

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

/** The ladder as the report tells it, for the streams of an application that were named. */
async function ladderOf(app: TestApplication, ...names: string[]) {
  const histories = await Promise.all(names.map((name) => historyOf(app, id(name))));
  return reportOf(histories).ladder;
}

/** A step that only the model that is named can do. */
function onlyBy(app: TestApplication, model: string | undefined): void {
  app.world.onRun = (request) => (request.route.model === model ? done : gaveUp);
}

const NOTHING = { reached: 0, solved: 0 };
const NO_DIAGNOSIS = { asked: 0, answered: 0, finished: 0 };
const finding = {
  path: "src/model.ts",
  problem: "It rounds too early.",
  evidence: "priceOf(10.05) gives 5.03.",
};

describe("the report of the ladder", () => {
  it("is all zeros when no step was tried", () => {
    expect(reportOf([]).ladder).toEqual({
      attempts: NOTHING,
      diagnosis: NO_DIAGNOSIS,
      rescue: NOTHING,
      contenders: [],
      replan: NOTHING,
    });
  });

  it("counts a step that its own attempts finished, and nothing above them", async () => {
    const app = testApplication({});
    await plan(app, id("easy"), twoSteps);
    await runUntilIdle(app);
    expect(await ladderOf(app, "easy")).toEqual({
      attempts: { reached: 2, solved: 2 },
      diagnosis: NO_DIAGNOSIS,
      rescue: NOTHING,
      contenders: [],
      replan: NOTHING,
    });
  });

  it("says which rung finished a step: the rescue, or the contender at each place of the policy", async () => {
    const all = naming({ diagnose: strongest, rescue: strongest, compete: [another, third] });
    const app = testApplication({ policy: all });
    onlyBy(app, "the-strongest");
    await plan(app, id("rescued"), oneStep);
    await runUntilIdle(app);
    onlyBy(app, "another");
    await plan(app, id("first"), oneStep);
    await runUntilIdle(app);
    onlyBy(app, "a-third");
    await plan(app, id("second"), oneStep);
    await runUntilIdle(app);

    expect(await ladderOf(app, "rescued", "first", "second")).toEqual({
      attempts: { reached: 3, solved: 0 },
      // Each of the three was diagnosed, and each was finished by a rung after that.
      diagnosis: { asked: 3, answered: 3, finished: 3 },
      rescue: { reached: 3, solved: 1 },
      contenders: [
        { reached: 2, solved: 1 },
        { reached: 1, solved: 1 },
      ],
      replan: NOTHING,
    });
    expect(await ladderOf(app, "rescued")).toMatchObject({ contenders: [] });
  });

  it("does not count for the hands that started a step a commit that a review sent back to the rescue", async () => {
    const reviewed = naming(
      { rescue: strongest },
      { review: { fromTier: "T1", maxRounds: 1 }, replan: { times: 0 } },
    );
    const app = testApplication({ policy: reviewed });
    onlyBy(app, undefined);
    app.world.onReview = () => ({ verdict: "reject", findings: [finding] });
    await plan(app, id("sent-back"), oneStep);
    await runUntilIdle(app);
    expect(await ladderOf(app, "sent-back")).toMatchObject({
      attempts: { reached: 1, solved: 0 },
      rescue: { reached: 1, solved: 0 },
    });
  });

  it("counts for the rescue a step that it committed and then repaired for a review", async () => {
    const reviewed = naming({ rescue: strongest }, { review: { fromTier: "T1", maxRounds: 2 } });
    const app = testApplication({ policy: reviewed });
    onlyBy(app, "the-strongest");
    let readings = 0;
    app.world.onReview = () =>
      ++readings === 1 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, id("repaired"), oneStep);
    await runUntilIdle(app);
    expect(await ladderOf(app, "repaired")).toMatchObject({
      attempts: { reached: 1, solved: 0 },
      rescue: { reached: 1, solved: 1 },
    });
  });

  it("counts a diagnosis by itself, and no rescue under a policy that names none", async () => {
    const app = testApplication({ policy: naming({ diagnose: strongest }, { replan: { times: 0 } }) });
    onlyBy(app, "nobody");
    await plan(app, id("diagnosed"), oneStep);
    await runUntilIdle(app);
    expect(await ladderOf(app, "diagnosed")).toMatchObject({
      attempts: { reached: 1, solved: 0 },
      diagnosis: { asked: 1, answered: 1, finished: 0 },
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
      diagnosis: { asked: 1, answered: 0, finished: 0 },
      rescue: { reached: 1, solved: 1 },
    });
  });

  it("has a count for every contender that the policy names, at zero for one that no step reached", async () => {
    const app = testApplication({ policy: naming({ compete: [another, third] }) });
    onlyBy(app, "another");
    await plan(app, id("first"), oneStep);
    await runUntilIdle(app);
    const histories = [await historyOf(app, id("first"))];
    const reached = { reached: 1, solved: 1 };
    expect(reportOf(histories, undefined, 2).ladder.contenders).toEqual([reached, NOTHING]);
    expect(reportOf(histories, undefined, 3).ladder.contenders).toEqual([reached, NOTHING, NOTHING]);
    // A contender that a step reached is counted also when the policy no longer names it.
    expect(reportOf(histories, undefined, 0).ladder.contenders).toEqual([reached]);
    expect(reportOf([], undefined, 1).ladder.contenders).toEqual([NOTHING]);
    // The report of a project asks its policy how many there are.
    expect((await reportOn(app, TEST_PROJECT)).ladder.contenders).toEqual([reached, NOTHING]);
  });

  it("counts the step that a new plan replaced and the ones that took its place, and whether the new plan was carried out", async () => {
    const app = testApplication({ policy: naming({}) });
    app.world.onRun = (request) => (request.instructions === "Expose the books." ? gaveUp : done);
    app.world.onReplan = () => ({
      steps: [
        { title: "Add the route", instructions: "Only the route." },
        { title: "Add the handler", instructions: "Only the handler." },
      ],
      assumptions: [],
    });
    await plan(app, id("planned-again"), twoSteps);
    await runUntilIdle(app);
    app.world.onReplan = () => ({ kind: "failed", why: "the planner crashed" });
    await plan(app, id("not-planned-again"), twoSteps);
    await runUntilIdle(app);

    // The first step, the second as it was asked, and the two steps that took its place.
    expect(await ladderOf(app, "planned-again")).toMatchObject({
      attempts: { reached: 4, solved: 3 },
      replan: { reached: 1, solved: 1 },
    });
    expect(await ladderOf(app, "not-planned-again")).toMatchObject({
      attempts: { reached: 2, solved: 1 },
      replan: { reached: 1, solved: 0 },
    });
    expect(await ladderOf(app, "planned-again", "not-planned-again")).toMatchObject({
      replan: { reached: 2, solved: 1 },
    });
  });

  it("counts a new plan whose steps did not all pass as one that was not carried out", async () => {
    const app = testApplication({ policy: naming({}) });
    app.world.onRun = () => gaveUp;
    await plan(app, id("hopeless"), oneStep);
    await runUntilIdle(app);
    expect(await ladderOf(app, "hopeless")).toMatchObject({
      attempts: { reached: 2, solved: 0 },
      replan: { reached: 1, solved: 0 },
    });
  });

  it("counts the steps that were committed plan by plan: the retries of a step that was replaced say nothing of the one in its place", async () => {
    const twoAttempts = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } });
    const app = testApplication({ policy: twoAttempts });
    app.world.onRun = (request) => (request.instructions.startsWith("Only") ? done : gaveUp);
    app.world.onReplan = () => ({
      steps: [{ title: "Add the route", instructions: "Only the route." }],
      assumptions: [],
    });
    // One step that fails both its attempts, and a new plan of one step that passes at its first run.
    await plan(app, id("one"), oneStep);
    await runUntilIdle(app);
    expect(reportOf([await historyOf(app, id("one"))])).toMatchObject({
      merged: 1,
      steps: 1,
      stepsAtFirstRun: 1,
    });

    // A first step that passes, a second that fails both its attempts, and three steps in its place that all pass.
    app.world.onRun = (request) => (request.instructions === "Expose the books." ? gaveUp : done);
    const three = ["route", "handler", "page"].map((part) => ({
      title: `Add the ${part}`,
      instructions: `Only the ${part}.`,
    }));
    app.world.onReplan = () => ({ steps: three, assumptions: [] });
    await plan(app, id("four"), twoSteps);
    await runUntilIdle(app);
    expect(reportOf([await historyOf(app, id("four"))])).toMatchObject({
      merged: 1,
      steps: 4,
      stepsAtFirstRun: 4,
    });
  });

  it("still counts as repeated a step of the new plan that needed a second run", async () => {
    const twoAttempts = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } });
    const app = testApplication({ policy: twoAttempts });
    app.world.onRun = (request) =>
      request.instructions.startsWith("Only") && request.attempt === 2 ? done : gaveUp;
    app.world.onReplan = () => ({
      steps: [{ title: "Add the route", instructions: "Only the route." }],
      assumptions: [],
    });
    await plan(app, id("twice"), oneStep);
    await runUntilIdle(app);
    expect(reportOf([await historyOf(app, id("twice"))])).toMatchObject({
      merged: 1,
      steps: 1,
      stepsAtFirstRun: 0,
    });
  });

  it("is part of a report that its schema takes and gives back", async () => {
    const app = testApplication({ policy: naming({ compete: [another] }) });
    onlyBy(app, "another");
    await plan(app, id("first"), oneStep);
    await runUntilIdle(app);
    const report = reportOf([await historyOf(app, id("first"))]);
    expect(WorkReportSchema.parse(report)).toEqual(report);
    expect(report.ladder.contenders).toEqual([{ reached: 1, solved: 1 }]);
    const { reached: _, ...noReach } = report.ladder.attempts;
    expect(
      WorkReportSchema.safeParse({ ...report, ladder: { ...report.ladder, attempts: noReach } }).success,
    ).toBe(false);
  });
});
