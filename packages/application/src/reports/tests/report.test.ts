import { InstantSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, open, plan, twoSteps } from "../../testing/requests.ts";
import { reportOf } from "../report.ts";

const id = (name: string) => StreamIdSchema.parse(name);
const reviewed = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, rescue: { runtime: "fake", model: "the-strongest" } },
  review: { fromTier: "T1", maxRounds: 1 },
});
const finding = {
  path: "src/model.ts",
  problem: "It rounds too early.",
  evidence: "priceOf(10.05) gives 5.03.",
};

async function historiesOf(app: TestApplication, ...names: string[]) {
  return Promise.all(names.map((name) => historyOf(app, id(name))));
}

describe("the report of the work of a project", () => {
  it("is all zeros, and no median, when there was no work", () => {
    expect(reportOf([])).toMatchObject({
      streams: 0,
      merged: 0,
      mergedChangedNothing: 0,
      open: 0,
      parked: {},
    });
    expect(reportOf([]).reviewed).toBe(0);
    expect(reportOf([])).toMatchObject({
      owner: { resumed: 0, authorized: 0, cancelled: 0, streams: 0 },
      mergedWithoutOwner: 0,
    });
    expect(reportOf([]).sessionsPerMerged).toBeUndefined();
  });

  it("counts what reached the trunk, what stopped and why, and what is still under way", async () => {
    const app = testApplication({});
    app.world.onGates = ({ workspace }) =>
      workspace.stream === id("broken")
        ? { kind: "failed", gate: "tests", detail: "no" }
        : { kind: "passed" };
    await plan(app, id("good"), oneStep);
    await plan(app, id("broken"), oneStep);
    await runUntilIdle(app);
    await plan(app, id("waiting"), oneStep);

    const report = reportOf(await historiesOf(app, "good", "broken", "waiting"));
    expect(report).toMatchObject({ streams: 3, merged: 1, open: 1, parked: { attempts_exhausted: 1 } });
    expect(report).toMatchObject({ steps: 1, stepsAtFirstRun: 1, planned: 0 });
  });

  it("counts the streams that reached the trunk with a change that changed no file, by their last change", async () => {
    const app = testApplication({});
    const assessed = new Map<string, number>();
    app.world.onChange = (stream) => {
      const times = (assessed.get(stream) ?? 0) + 1;
      assessed.set(stream, times);
      const empty = stream === id("empty") || (stream === id("filled") && times === 1);
      return empty ? { paths: [], lines: 0 } : { paths: ["src/search.ts"], lines: 4 };
    };
    let reviews = 0;
    app.world.onReview = ({ workspace }) =>
      workspace.stream === id("filled") && ++reviews === 1
        ? { verdict: "reject", findings: [finding] }
        : { verdict: "approve", findings: [] };
    await plan(app, id("empty"), oneStep);
    await plan(app, id("full"), oneStep);
    await plan(app, id("filled"), oneStep);
    await runUntilIdle(app);

    const report = reportOf(await historiesOf(app, "empty", "full", "filled"));
    expect(report).toMatchObject({ merged: 3, mergedChangedNothing: 1 });
  });

  it("gives the median of the streams that reached the trunk: sessions, tokens, cost and time", async () => {
    const app = testApplication({ clock: handClock() });
    await plan(app, id("one"), oneStep);
    await plan(app, id("two"), twoSteps);
    await open(app, id("three"));
    await runUntilIdle(app);

    const report = reportOf(await historiesOf(app, "one", "two", "three"));
    // One run, two runs, and a planning with one run.
    expect(report).toMatchObject({ merged: 3, sessionsPerMerged: 2, planned: 1, planningsFailed: 0 });
    expect(report.tokensPerMerged).toBe(2 * 1_100);
    expect(report.costMicroUsdPerMerged).toBe(2 * 10_000);
    expect(report.usage.costMicroUsd).toBe(5 * 10_000);
    expect(report.msToMerge).toBe(0);
  });

  it("says how the first reading of each reviewed change ended, and what the rescue was worth", async () => {
    const app = testApplication({ policy: reviewed });
    let readings = 0;
    // The first change is approved at once. The second is rejected, rescued and then approved.
    app.world.onReview = () =>
      ++readings === 2 ? { verdict: "reject", findings: [finding] } : { verdict: "approve", findings: [] };
    await plan(app, id("clean"), oneStep);
    await runUntilIdle(app);
    await plan(app, id("fixed"), oneStep);
    await runUntilIdle(app);

    const report = reportOf(await historiesOf(app, "clean", "fixed"));
    expect(report).toMatchObject({
      merged: 2,
      reviewed: 2,
      approvedAtFirstReading: 1,
      // Both steps were committed by the hands that started them. The rescue then repaired the second.
      ladder: { attempts: { reached: 2, solved: 1 }, rescue: { reached: 1, solved: 1 } },
      steps: 2,
      stepsAtFirstRun: 1,
    });
  });

  it("counts the refusals of the gates that were asked again, and the ones that did not repeat", async () => {
    const app = testApplication({});
    const refusal = { kind: "failed", gate: "tests", detail: "no" } as const;
    // The gates refuse the first round of three streams. They refuse `wrong` a second time, and no more.
    const refusedRounds: Record<string, number> = { flaky: 1, shaky: 1, wrong: 2, good: 0 };
    const seen = new Map<string, number>();
    app.world.onGates = ({ workspace }) => {
      const round = (seen.get(workspace.stream) ?? 0) + 1;
      seen.set(workspace.stream, round);
      return round <= (refusedRounds[workspace.stream] ?? 0) ? refusal : { kind: "passed" };
    };
    await plan(app, id("flaky"), oneStep);
    await plan(app, id("shaky"), oneStep);
    await plan(app, id("wrong"), oneStep);
    await plan(app, id("good"), oneStep);
    await runUntilIdle(app);

    const report = reportOf(await historiesOf(app, "flaky", "shaky", "wrong", "good"));
    expect(report).toMatchObject({ merged: 4, gatesAskedAgain: 3, gateRefusalsNotRepeated: 2 });
    expect(reportOf(await historiesOf(app, "good"))).toMatchObject({
      gatesAskedAgain: 0,
      gateRefusalsNotRepeated: 0,
    });
  });

  it("counts every refusal before the same work passed, when the gates are asked more than once", async () => {
    const policy = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 2 } });
    const app = testApplication({ policy });
    const answers = ["tests", "lint"];
    app.world.onGates = () => {
      const gate = answers.shift();
      return gate === undefined ? { kind: "passed" } : { kind: "failed", gate, detail: "now and then" };
    };
    await plan(app, id("flaky"), oneStep);
    await runUntilIdle(app);

    const report = reportOf(await historiesOf(app, "flaky"));
    expect(report).toMatchObject({ merged: 1, gatesAskedAgain: 2, gateRefusalsNotRepeated: 2 });
  });

  it("counts the sessions that ran on another route while their own was held, and none where no route names one", async () => {
    const writer = { runtime: "fake", model: "the-writer" };
    const standIn = { runtime: "fake", model: "the-stand-in" };
    const until = InstantSchema.parse(60_000);
    const refused = { kind: "postponed", why: "You've hit your limit", until, model: writer.model } as const;
    const working = (policy: unknown) => {
      const app = testApplication({ policy: PolicySchema.parse(policy), clock: handClock(1_000) });
      // The writer is out of quota for the whole test, and any other model takes the work.
      app.world.onRun = ({ route }) =>
        route.model === writer.model ? refused : { kind: "succeeded", summary: "done" };
      return app;
    };
    const waiting = working({ ...TEST_POLICY, routes: { implement: writer } });
    await plan(waiting, id("waits"), twoSteps);
    await runUntilIdle(waiting);
    const going = working({ ...TEST_POLICY, routes: { implement: { ...writer, whileHeld: standIn } } });
    await plan(going, id("goes-on"), twoSteps);
    await runUntilIdle(going);
    const ordinary = testApplication({});
    await plan(ordinary, id("ordinary"), twoSteps);
    await runUntilIdle(ordinary);

    // Without a route to use meanwhile, the stream waits for the writer and no session runs anywhere else.
    expect(reportOf(await historiesOf(waiting, "waits"))).toMatchObject({
      merged: 0,
      sessionsOnOtherRoute: 0,
    });
    // The first step is refused by the writer, and both steps are then run by the route that stands in.
    const stoodIn = await historiesOf(going, "goes-on");
    expect(reportOf(stoodIn)).toMatchObject({ merged: 1, sessionsOnOtherRoute: 2 });
    const plain = await historiesOf(ordinary, "ordinary");
    expect(reportOf(plain)).toMatchObject({ merged: 1, sessionsOnOtherRoute: 0 });
    expect(reportOf([...stoodIn, ...plain, ...stoodIn]).sessionsOnOtherRoute).toBe(4);
    expect(reportOf([]).sessionsOnOtherRoute).toBe(0);
  });

  it("leaves out the streams that began before the time it is asked about", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    await plan(app, id("old"), oneStep);
    await runUntilIdle(app);
    clock.advance(60_000);
    await plan(app, id("new"), oneStep);
    await runUntilIdle(app);

    const histories = await historiesOf(app, "old", "new");
    expect(reportOf(histories).streams).toBe(2);
    expect(reportOf(histories, InstantSchema.parse(30_000)).streams).toBe(1);
  });
});
