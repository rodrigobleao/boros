import {
  EffectIdSchema,
  EffectSchema,
  type GateOutcome,
  MAX_GATE_DETAIL_CHARS,
  MS_PER_MINUTE,
  PolicySchema,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { failedAttempts } from "../../log/history.ts";
import { refusalsNotRepeated } from "../../log/refused-change.ts";
import type { PendingEffect } from "../../ports.ts";
import { ProjectConfigSchema } from "../../project/project.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { FakeChecks } from "../../testing/checks.ts";
import { handClock } from "../../testing/clocks.ts";
import { FakeWorld, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../../testing/requests.ts";
import { historyOfBodies, parked, planned, refused } from "../../testing/stored.ts";
import { timesOfFakeGates } from "../../testing/times-of-gates.ts";
import { carryOutChecks, carryOutGates } from "../carry-out-gates.ts";

const SAID = { gate: "tests", detail: "The program ended before it said anything." };
const COULD_NOT_RUN = { kind: "could_not_run", ...SAID } as const;
const WAIT_MS = 10 * MS_PER_MINUTE;

const certainProject = ProjectConfigSchema.parse({
  ...TEST_PROJECT,
  gates: [{ name: "tests", command: ["run-the-tests"], certain: true }],
});
const certainProjectWithChecks = ProjectConfigSchema.parse({
  ...certainProject,
  remote: { url: "https://github.com/acme/shop.git", credentials: ["hand-it-over"] },
  checks: { repository: "acme/shop", certain: ["tests"] },
});

const OF_A_STEP = { purpose: "step", ask: 5 } as const;

const pendingOf = (kind: "RunGates" | "AwaitChecks"): PendingEffect => ({
  id: EffectIdSchema.parse("round-of-the-step"),
  stream,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: EffectSchema.parse({ kind, ask: 4, purpose: "step" }),
});

async function answeredByGates(outcome: GateOutcome) {
  const app = testApplication({ project: certainProject });
  app.world.onGates = () => outcome;
  await app.workspaces.prepare(certainProject, stream);
  return carryOutGates(app, certainProject, pendingOf("RunGates"), OF_A_STEP);
}

async function answeredByChecks(outcome: GateOutcome) {
  const checks = new FakeChecks();
  checks.onChecks = () => outcome;
  const app = testApplication({ project: certainProjectWithChecks, checks });
  await app.workspaces.prepare(certainProjectWithChecks, stream);
  await carryOutGates(app, certainProjectWithChecks, pendingOf("RunGates"), OF_A_STEP);
  return carryOutChecks(app, certainProjectWithChecks, pendingOf("AwaitChecks"), OF_A_STEP);
}

describe.each([
  { of: "a gate of this machine", answered: answeredByGates, measured: { times: timesOfFakeGates("tests") } },
  { of: "a check at the remote", answered: answeredByChecks, measured: {} },
])("the report of $of that could not run", ({ answered, measured }) => {
  const CUT_MARK = "\n[the end of the output is not shown]";

  it("is passed on as it was said, and is not certain though the project says that the gate is", async () => {
    expect(await answered(COULD_NOT_RUN)).toStrictEqual({
      type: "ReportGates",
      outcome: { ...COULD_NOT_RUN, ...measured },
    });
    expect(await answered({ ...COULD_NOT_RUN, kind: "failed" })).toMatchObject({
      outcome: { kind: "failed", certain: true },
    });
  });

  it("is whole when it is as long as a report may be", async () => {
    const detail = `first\n${"x".repeat(MAX_GATE_DETAIL_CHARS - 10)}last`;
    expect(detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(await answered({ ...COULD_NOT_RUN, detail })).toStrictEqual({
      type: "ReportGates",
      outcome: { ...COULD_NOT_RUN, detail, ...measured },
    });
  });

  it("keeps its beginning when it is longer than that, and says that its end is not shown", async () => {
    const detail = `first\n${"x".repeat(MAX_GATE_DETAIL_CHARS)}last`;
    const kept = `first\n${"x".repeat(MAX_GATE_DETAIL_CHARS - 6 - CUT_MARK.length)}${CUT_MARK}`;
    expect(kept).toHaveLength(MAX_GATE_DETAIL_CHARS);
    expect(await answered({ ...COULD_NOT_RUN, detail })).toStrictEqual({
      type: "ReportGates",
      outcome: { ...COULD_NOT_RUN, detail: kept, ...measured },
    });
  });
});

const everyRung = PolicySchema.parse({
  ...TEST_POLICY,
  gates: { rerunsOnFailure: 2 },
  replan: { times: 1 },
  routes: {
    ...TEST_POLICY.routes,
    diagnose: { runtime: "other-family", model: "reader" },
    rescue: { runtime: "other-family", model: "strongest" },
  },
});

function streamWithGates(onGates: (round: number) => GateOutcome, moves = false) {
  const clock = handClock();
  const app = testApplication({ clock, policy: everyRung });
  app.world.onGates = () => onGates(app.world.rounds.length);
  let offered = 0;
  app.world.onIntegrate = () =>
    moves && offered++ === 0 ? { kind: "rebased", head: FakeWorld.commit(99) } : undefined;
  const typesSoFar = async () => (await historyOf(app, stream)).map(({ body }) => body.type);
  const runsSoFar = () => app.world.requests.filter(({ purpose }) => purpose === "implement");
  return { app, clock, typesSoFar, runsSoFar };
}

describe("a stream whose gates could not run", () => {
  it("is parked for that after its one run, and enters the trunk with that run once boros took it up and they pass", async () => {
    const { app, clock, typesSoFar, runsSoFar } = streamWithGates((round) =>
      round === 1 ? COULD_NOT_RUN : { kind: "passed" },
    );
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "could_not_run",
      detail: "The gate tests could not run: The program ended before it said anything.",
    });
    expect((await typesSoFar()).slice(-3)).toEqual(["RunSucceeded", "GatesCouldNotRun", "StreamParked"]);
    expect(app.world.requests).toHaveLength(1);

    clock.advance(WAIT_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(runsSoFar()).toHaveLength(1);
    const resumes = (await historyOf(app, stream)).filter(({ body }) => body.type === "StreamResumed");
    expect(resumes.map(({ body, meta }) => ({ body, actor: meta.actor }))).toEqual([
      { body: { type: "StreamResumed" }, actor: { kind: "system" } },
    ]);
  });

  it("is taken up by boros as many times as the policy says, each time for the gates alone, and then left to its owner", async () => {
    const { app, clock, typesSoFar } = streamWithGates(() => COULD_NOT_RUN);
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    for (let wait = 0; wait < 4; wait++) {
      clock.advance(WAIT_MS);
      await runUntilIdle(app);
    }
    const tookUp = ["StreamResumed", "GatesCouldNotRun", "StreamParked"];
    expect((await typesSoFar()).slice(-9)).toEqual([
      "RunSucceeded",
      "GatesCouldNotRun",
      "StreamParked",
      ...tookUp,
      ...tookUp,
    ]);
    expect(app.world.rounds).toHaveLength(3);
    expect(app.world.requests).toHaveLength(1);
    expect(await statusOf(app, stream)).toMatchObject({ status: "parked", at: { attempt: 1 } });
    expect(await nextWake(app)).toBeUndefined();
  });

  it("goes on to the trunk with the commit it was rebased to, with no other run, when they could not run there", async () => {
    const { app, clock, typesSoFar, runsSoFar } = streamWithGates(
      (round) => (round === 2 ? COULD_NOT_RUN : { kind: "passed" }),
      true,
    );
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "could_not_run",
      at: { status: "reverifying", head: FakeWorld.commit(99) },
    });
    clock.advance(WAIT_MS);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(runsSoFar()).toHaveLength(1);
    expect((await typesSoFar()).filter((type) => type === "StepRetryGranted")).toEqual([]);
  });

  it("still has the refusal of a gate that ran climb the ladder", async () => {
    const { app, typesSoFar, runsSoFar } = streamWithGates((round) =>
      round <= 3 ? { ...SAID, kind: "failed" } : { kind: "passed" },
    );
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, stream)).status).toBe("merged");
    expect(runsSoFar().map(({ attempt }) => attempt)).toEqual([1, 2]);
    expect(await typesSoFar()).toContain("GatesFailed");
    expect(await typesSoFar()).not.toContain("GatesCouldNotRun");
  });
});

describe("what the log says of gates that could not run", () => {
  const doubted = { type: "GatesAskedAgain", purpose: "step", gate: "lint", detail: "now and then" };
  const couldNotRun = { type: "GatesCouldNotRun", purpose: "step", ...SAID };
  const parkedForIt = parked("The gate tests could not run.", "could_not_run");
  const passed = { type: "GatesPassed", purpose: "step" };
  const started = { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } };
  const logOf = (...bodies: unknown[]) =>
    historyOfBodies(
      "stream-1",
      bodies.map((body, index): [number, unknown] => [index + 1, body]),
    );

  it("leaves a refusal before them one that did not repeat, when the gates then pass", () => {
    const log = logOf(planned(), doubted, couldNotRun, parkedForIt, { type: "StreamResumed" }, passed);
    expect(refusalsNotRepeated(log).map(({ body }) => body)).toEqual([doubted]);
  });

  it("leaves a refusal before them one that repeated, when the gates then refuse the work", () => {
    const again = [couldNotRun, parkedForIt, { type: "StreamResumed" }, refused("lint"), passed];
    expect(refusalsNotRepeated(logOf(planned(), doubted, ...again))).toEqual([]);
  });

  it("is no refusal that did not repeat, and no attempt that failed", () => {
    const log = logOf(planned(), started, couldNotRun, parkedForIt, { type: "StreamResumed" }, passed);
    expect(refusalsNotRepeated(log)).toEqual([]);
    expect(failedAttempts(log, 0)).toEqual([]);
  });
});
