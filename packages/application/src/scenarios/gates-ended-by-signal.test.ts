import { MS_PER_MINUTE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../log/history.ts";
import { runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { TEST_POLICY, testApplication } from "../testing/fakes.ts";
import type { FakeGate } from "../testing/gate-rounds.ts";
import { historyOf, oneStep, plan, statusOf, stream } from "../testing/requests.ts";

const COST_OF_A_RUN_MICRO_USD = 10_000;
const WAIT_MS = 10 * MS_PER_MINUTE;

const RESCUE = { runtime: "other-family", model: "strongest" };
const oneAttemptThenRescue = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  gates: { rerunsOnFailure: 0 },
  routes: { ...TEST_POLICY.routes, rescue: RESCUE },
});
const twoAttempts = PolicySchema.parse({ ...oneAttemptThenRescue, maxAttemptsPerStep: 2 });

const ABORTED: FakeGate = { kind: "ended_by_signal", exitCode: 134, printed: "" };

async function streamWhoseFirstGate(ended: FakeGate, policy = oneAttemptThenRescue) {
  const clock = handClock();
  const app = testApplication({ clock, policy });
  app.world.onGate = () => (app.world.rounds.length === 1 ? ended : { kind: "passed" });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  const typesSoFar = async () => (await historyOf(app, stream)).map(({ body }) => body.type);
  return { app, clock, typesSoFar };
}

describe("a stream whose gate ends with 134 and prints nothing", () => {
  it("is parked as could_not_run, with the name of the gate and how it ended", async () => {
    const { app } = await streamWhoseFirstGate(ABORTED);
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: "could_not_run",
      detail: "The gate tests could not run: ended by a signal, with exit code 134\nIt printed nothing.",
      at: { status: "verifying", attempt: 1 },
    });
  });

  it("had one run: no retry was granted, and the rescue of the policy was not called", async () => {
    const { app, typesSoFar } = await streamWhoseFirstGate(ABORTED);
    expect(app.world.requests.map(({ purpose, attempt }) => ({ purpose, attempt }))).toEqual([
      { purpose: "implement", attempt: 1 },
    ]);
    expect((await typesSoFar()).slice(-3)).toEqual(["RunSucceeded", "GatesCouldNotRun", "StreamParked"]);
    expect(await typesSoFar()).not.toContain("StepRetryGranted");
  });

  it("has spent of its budget what it had before the round", async () => {
    const { app, typesSoFar } = await streamWhoseFirstGate(ABORTED);
    const beforeTheRound = (await typesSoFar()).indexOf("GatesCouldNotRun");
    const history = await historyOf(app, stream);
    expect(stateOf(history.slice(0, beforeTheRound))).toMatchObject({
      status: "verifying",
      spentMicroUsd: COST_OF_A_RUN_MICRO_USD,
    });
    expect(stateOf(history)).toMatchObject({
      status: "parked",
      at: { spentMicroUsd: COST_OF_A_RUN_MICRO_USD },
    });
  });

  it("goes on from its gates to the trunk with no second run, taken up again with the gate well", async () => {
    const { app, clock, typesSoFar } = await streamWhoseFirstGate(ABORTED);
    const parkedAfter = (await typesSoFar()).length;

    clock.advance(WAIT_MS);
    await runUntilIdle(app);

    expect((await statusOf(app, stream)).status).toBe("merged");
    expect((await typesSoFar()).slice(parkedAfter, parkedAfter + 3)).toEqual([
      "StreamResumed",
      "GatesPassed",
      "StepSealed",
    ]);
    expect(app.world.rounds).toHaveLength(2);
    expect(app.world.requests.filter(({ purpose }) => purpose === "implement")).toHaveLength(1);
  });
});

describe("a stream whose gate prints its findings and ends with 1", () => {
  const FINDINGS = "src/books.ts:3 expected 2, got 3";
  const REFUSED: FakeGate = { kind: "refused", printed: FINDINGS };

  it("sends the work back to a run, told those findings", async () => {
    const { app, typesSoFar } = await streamWhoseFirstGate(REFUSED, twoAttempts);
    const runs = app.world.requests.filter(({ purpose }) => purpose === "implement");
    expect(runs.map(({ attempt }) => attempt)).toEqual([1, 2]);
    expect(runs[1]?.brief.opening).toContain(FINDINGS);
    expect(await typesSoFar()).toContain("GatesFailed");
    expect(await typesSoFar()).not.toContain("GatesCouldNotRun");
    expect((await statusOf(app, stream)).status).toBe("merged");
  });

  it("is handed to the rescue when its attempts are spent", async () => {
    const { app } = await streamWhoseFirstGate(REFUSED);
    expect(app.world.requests.map(({ route }) => route)).toContainEqual(expect.objectContaining(RESCUE));
  });
});
