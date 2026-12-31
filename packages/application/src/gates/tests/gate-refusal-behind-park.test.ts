import { NO_USAGE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../../log/history.ts";
import { runUntilIdle } from "../../service/run.ts";
import { handClock } from "../../testing/clocks.ts";
import { NO_REPLAN_POLICY, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { runPastPauses } from "../../testing/pauses.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { failed, historyOfBodies, parked, planned, refused, rejected, steps } from "../../testing/stored.ts";
import { gateRefusalBehindPark } from "../gate-refusal-behind-park.ts";

const REFUSAL = { gate: "tests", detail: "1 failed" };
const feedback = { kind: "gate_failed", ...REFUSAL };
const route = { runtime: "fake" };
const putOff = { runtime: "fake", until: 50, why: "The quota is spent.", usage: NO_USAGE };
const refusedByTests = refused(REFUSAL.gate, REFUSAL.detail);
const processesEnded = { type: "ProcessesEnded", work: "run", effect: "effect-3", count: 2 };
const wentWhole = { type: "MendWent", way: { kind: "whole", why: { kind: "not_alone" } } };
const shortMendOpened = {
  type: "ShortMendOpened",
  commit: "a".repeat(40),
  lines: [{ path: "src/a.ts", line: 3, wrong: "`<=` for `<`" }],
};
const urgencySaid = { type: "UrgencySaid" };
const parkedForTests = parked("The gate tests failed.");

function refusalBehindParkAfterPlanAnd(...bodies: unknown[]) {
  return gateRefusalBehindPark(
    historyOfBodies(
      "stream-1",
      [planned(), ...bodies].map((body, index): [number, unknown] => [index + 1, body]),
    ),
  );
}

describe("the refusal of a gate that a stream is parked for", () => {
  it("is the last one, when the stream was parked right after it", () => {
    expect(refusalBehindParkAfterPlanAnd(refused("lint", "late"), refusedByTests, parkedForTests)).toEqual(
      REFUSAL,
    );
  });

  it("is found also when it is the first event that is known", () => {
    const history = historyOfBodies("stream-1", [
      [1, refusedByTests],
      [2, parkedForTests],
    ]);
    expect(gateRefusalBehindPark(history)).toEqual(REFUSAL);
  });

  it("is the one on top of the trunk, when the stream was parked as broken after a rebase", () => {
    const broken = parked("The gate tests refused the stream.", "broken_after_rebase");
    expect(refusalBehindParkAfterPlanAnd({ ...refusedByTests, purpose: "integration" }, broken)).toEqual(
      REFUSAL,
    );
  });

  it.each([
    { type: "DiagnosisStarted", step: 0, feedback, route },
    { type: "DiagnosisPostponed", step: 0, ...putOff },
    { type: "DiagnosisFailed", step: 0, why: "It said nothing.", usage: NO_USAGE },
    {
      type: "StepDiagnosed",
      step: 0,
      cause: "A typo.",
      evidence: "Line 1.",
      advice: "Mend it.",
      usage: NO_USAGE,
    },
    { type: "ReplanningStarted", step: 0, feedback, route },
    { type: "ReplanningPostponed", ...putOff },
    { type: "ReplanningFailed", why: "It said nothing.", usage: NO_USAGE },
    { type: "AnalystAskedAtLadderEnd", step: 0, feedback, route },
    { type: "AnalystFailed", why: "It said nothing.", usage: NO_USAGE },
    { type: "AnalystPostponed", ...putOff },
    { type: "AnalystSaidGoOnAtLadderEnd", why: "One line is left.", usage: NO_USAGE },
    { type: "AnalystSaidReplan", why: "It is two steps.", usage: NO_USAGE },
    { type: "AnalystSaidStopAtLadderEnd", why: "No try would pass.", usage: NO_USAGE },
    { type: "StreamGivingPlace", work: "diagnosis", step: 0, attempt: 1 },
    { type: "PlaceGiven", work: "diagnosis", step: 0, attempt: 1, agentBegan: false },
    { type: "PlaceTakenAgain", work: "diagnosis", step: 0, attempt: 1, route },
    {
      type: "RequestCalledInvalid",
      work: "diagnosis",
      step: 0,
      attempt: 1,
      why: "No text.",
      usage: NO_USAGE,
    },
  ])("is found past $type, which tries nothing", (between) => {
    expect(refusalBehindParkAfterPlanAnd(refusedByTests, between, parkedForTests)).toEqual(REFUSAL);
  });

  it.each([
    ["between the refusal and the park", [refusedByTests, processesEnded, parkedForTests]],
    ["after the park", [refusedByTests, parkedForTests, processesEnded]],
    ["at both places", [refusedByTests, processesEnded, parkedForTests, processesEnded]],
    ["after a mend went the whole way", [refusedByTests, wentWhole, parkedForTests]],
    ["after a short mend was opened", [refusedByTests, shortMendOpened, parkedForTests]],
    ["after the park, and urgency was said", [refusedByTests, parkedForTests, processesEnded, urgencySaid]],
  ])("is found when processes that outlived the work were ended %s", (_where, bodies) => {
    expect(refusalBehindParkAfterPlanAnd(...bodies)).toEqual(REFUSAL);
  });

  it("is found in the log of a stream whose diagnosis and new plan were asked for and did not come, and whose analyst says stop", async () => {
    const strongest = { runtime: "other-family", model: "strongest" };
    const policy = PolicySchema.parse({
      ...TEST_POLICY,
      maxAttemptsPerStep: 1,
      routes: { ...TEST_POLICY.routes, diagnose: strongest },
    });
    const app = testApplication({ policy });
    app.world.onGates = () => ({ kind: "failed", ...REFUSAL });
    app.world.onDiagnose = () => ({});
    app.world.onReplan = () => ({});
    await plan(app, stream, oneStep);
    await runUntilIdle(app);

    const history = await historyOf(app, stream);
    const kinds = history.map(({ body }) => body.type);
    expect(kinds.slice(kinds.indexOf("GatesFailed"))).toEqual([
      "GatesFailed",
      "DiagnosisStarted",
      "DiagnosisFailed",
      "ReplanningStarted",
      "ReplanningFailed",
      "AnalystAskedAtLadderEnd",
      "AnalystSaidStopAtLadderEnd",
      "StreamParked",
    ]);
    expect(gateRefusalBehindPark(history)).toEqual(REFUSAL);
  });
});

describe("a stream that is not parked for the refusal of a gate", () => {
  const started = { type: "RunStarted", step: 0, attempt: 2, route };
  const succeeded = { type: "RunSucceeded", step: 0, attempt: 2, usage: NO_USAGE, summary: "Done." };
  const granted = { type: "StepRetryGranted", step: 0, attempt: 2, feedback };
  const finished = [
    started,
    succeeded,
    { type: "GatesPassed", purpose: "step" },
    { type: "StepSealed", step: 0, commit: "a".repeat(40) },
    { type: "ChangeAssessed", head: "a".repeat(40), tier: "T1", because: "Code.", files: 1, lines: 1 },
  ];
  const replanned = { type: "StreamReplanned", step: 0, steps, assumptions: [], usage: NO_USAGE };

  it.each([
    ["a run failed after the refusal", [granted, started, failed, parked("It gave up.")]],
    [
      "a run failed after the refusal, and no new plan came",
      [
        granted,
        started,
        failed,
        { type: "ReplanningStarted", step: 0, feedback: { kind: "run_failed", why: "It gave up." }, route },
        { type: "ReplanningFailed", why: "It said nothing.", usage: NO_USAGE },
        parked("It gave up."),
      ],
    ],
    [
      "a review parked it",
      [granted, ...finished, rejected("src/a.ts"), parked("It still finds.", "review_not_converging")],
    ],
    ["the trunk took the same lines first", [granted, ...finished, parked("The same lines.")]],
    ["its budget ended", [parked("The stream spent it all.", "budget_exhausted")]],
    ["a new plan came, and its budget ended", [replanned, parked("It spent it all.", "budget_exhausted")]],
    ["it was cancelled once it was parked", [parkedForTests, parked("Dropped.", "cancelled")]],
    ["it was taken up again", [parkedForTests, { type: "StreamResumed" }]],
    ["it is still at work", []],
    ["it is still at work, and processes left by a run were ended", [processesEnded]],
    [
      "a run failed after the refusal, and processes it left were ended",
      [granted, started, failed, processesEnded, parked("It gave up."), processesEnded],
    ],
  ])("has none when %s", (_why, after) => {
    expect(refusalBehindParkAfterPlanAnd(refusedByTests, ...after)).toBeUndefined();
  });

  it("has none when nothing is known of it", () => {
    expect(gateRefusalBehindPark([])).toBeUndefined();
  });

  it.each([
    ["nothing", []],
    [
      "only a new plan that was asked for",
      [{ type: "ReplanningFailed", why: "It said nothing.", usage: NO_USAGE }],
    ],
  ])("has none when its park is known with %s before it", (_what, before) => {
    const bodies = [...before, parkedForTests].map((body, index): [number, unknown] => [index + 1, body]);
    expect(gateRefusalBehindPark(historyOfBodies("stream-1", bodies))).toBeUndefined();
  });

  it("has none in its log once it is cancelled, and has the refusal until then", async () => {
    const app = testApplication({ policy: NO_REPLAN_POLICY });
    app.world.onGates = () => ({ kind: "failed", ...REFUSAL });
    await plan(app, stream, oneStep);
    await runUntilIdle(app);
    expect(gateRefusalBehindPark(await historyOf(app, stream))).toEqual(REFUSAL);

    await tell(app, stream, { type: "CancelStream", why: "Dropped." });
    expect(gateRefusalBehindPark(await historyOf(app, stream))).toBeUndefined();
  });
});

describe("the refusal of a gate behind the park of a stream that was taken up again in the middle of a rung", () => {
  const strongest = { runtime: "other-family", model: "strongest" };
  const policy = PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    replan: { times: 1 },
    routes: { ...TEST_POLICY.routes, diagnose: strongest },
  });
  const STOPPED_FOR = {
    failing: "effect_failed",
    "a cancel while it waits": "cancelled",
    "a cancel while it works": "cancelled",
  } as const;

  async function refusedAndStoppedWhile(rung: "diagnosing" | "replanning", stop: keyof typeof STOPPED_FOR) {
    const clock = handClock();
    const app = testApplication({ policy, clock });
    app.world.onGates = () => ({ kind: "failed", ...REFUSAL });
    const stopping = {
      failing: () => {
        throw new Error("The runtime did not answer.");
      },
      "a cancel while it waits": () => {
        throw new Error("The runtime did not answer.");
      },
      "a cancel while it works": async () => {
        await tell(app, stream, { type: "CancelStream", why: "Dropped." });
        return {};
      },
    }[stop];
    app.world.onDiagnose = rung === "diagnosing" ? stopping : () => ({});
    app.world.onReplan = rung === "replanning" ? stopping : () => ({});
    await plan(app, stream, oneStep);
    if (stop === "failing") await runPastPauses(app, clock);
    else await runUntilIdle(app);
    if (stop === "a cancel while it waits") {
      await tell(app, stream, { type: "CancelStream", why: "Dropped." });
      await runUntilIdle(app);
    }
    expect(await statusOf(app, stream)).toMatchObject({
      status: "parked",
      reason: STOPPED_FOR[stop],
      at: { status: rung },
    });
    app.world.onDiagnose = () => ({});
    app.world.onReplan = () => ({});
    await tell(app, stream, { type: "ResumeStream" });
    await runPastPauses(app, clock);
    return historyOf(app, stream);
  }

  it.each([
    ["diagnosing", "failing", "StreamParked"],
    ["diagnosing", "a cancel while it waits", "StreamStopping"],
    ["diagnosing", "a cancel while it works", "WorkStopped"],
    ["replanning", "failing", "StreamParked"],
    ["replanning", "a cancel while it waits", "StreamStopping"],
    ["replanning", "a cancel while it works", "WorkStopped"],
  ] as const)(
    "is found when it was %s, stopped by %s, taken up again and then parked",
    async (rung, stop, passed) => {
      const history = await refusedAndStoppedWhile(rung, stop);
      const kinds = history.map(({ body }) => body.type);
      expect(kinds.slice(kinds.indexOf("GatesFailed"))).toContain(passed);
      expect(kinds.slice(kinds.indexOf("GatesFailed"))).toContain("StreamResumed");
      expect(stateOf(history)).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
      expect(gateRefusalBehindPark(history)).toEqual(REFUSAL);
    },
  );
});
