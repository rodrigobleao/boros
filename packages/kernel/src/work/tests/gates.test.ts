import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { NO_REPLAN_POLICY, TEST_POLICY } from "../../testing/arbitraries.ts";
import { filled } from "../../testing/limits.ts";
import {
  addressed,
  approved,
  cancel,
  changed,
  effectsOfTurn,
  noAnalysis,
  ONE_STEP,
  passed,
  planned,
  ran,
  refusedByGate,
  refusedForGood,
  resume,
  reviewing,
  saidStop,
  sealed,
  start,
  told,
} from "../../testing/telling.ts";
import { apply, askOf, commitNumber } from "../../testing/walk.ts";
import { StreamEventSchema } from "../events.ts";
import { MAX_GATE_DETAIL_CHARS } from "../run.ts";

const REFUSAL = { gate: "tests", detail: "1 failed" };
const BY_THE_SAME_HANDS = { step: 0, attempt: 2, rescue: false, clean: false, newSession: false };

/** The refusal of a gate that answers the same whenever it is asked about the same work. */
const refusedForCertain = { ...refusedByGate, outcome: { ...refusedByGate.outcome, certain: true } };

const PRINT_WITH_KEY_AND_PATH = filled(
  `/home/ana/shop/src/pay.test.ts: ${["ghp", "a1B2".repeat(9)].join("_")} was refused`,
  MAX_GATE_DETAIL_CHARS,
);
const refusedWithKeyAndPath = {
  ...refusedForCertain,
  outcome: { ...refusedForCertain.outcome, detail: PRINT_WITH_KEY_AND_PATH },
};

const believed = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 0 } });
const patient = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 3 } });
const oneAttempt = PolicySchema.parse({ ...NO_REPLAN_POLICY, maxAttemptsPerStep: 1 });

/** A stream whose first run ended well and that waits for its gates. */
const verifying = (limits = TEST_POLICY, plan = ONE_STEP) =>
  told(limits, planned(limits, plan), start, ran).after;

const rebased = { type: "ReportIntegration", ask: 0, outcome: { kind: "rebased", head: commitNumber(9) } };

/** A stream that was reviewed, rebased on a trunk that moved, and that waits for its gates again. */
const reverifying = (limits = TEST_POLICY) => told(limits, reviewing(limits), approved, rebased).after;

describe("gates that refuse the work of a step", () => {
  it("are asked again on the same work, and the refusal does not count yet", () => {
    const before = verifying();
    const turn = told(TEST_POLICY, before, refusedByGate);
    expect(turn.events).toEqual([{ type: "GatesAskedAgain", purpose: "step", ...REFUSAL }]);
    expect(turn.after).toMatchObject({
      status: "verifying",
      attempt: 1,
      feedback: undefined,
      doubts: [REFUSAL],
      ask: askOf(before) + 1,
    });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "RunGates", purpose: "step", ask: askOf(before) + 1 }]);
  });

  it("park the stream with none of what the gate printed, which the event of the refusal holds whole", () => {
    const { events, after } = told(oneAttempt, verifying(oneAttempt), refusedWithKeyAndPath);
    expect(events[0]).toMatchObject({ type: "GatesFailed", detail: PRINT_WITH_KEY_AND_PATH });
    expect(told(oneAttempt, after, noAnalysis).after).toMatchObject({ detail: "The gate tests failed." });
  });

  it("no longer hear the report of the round that refused, once they were asked again", () => {
    const before = verifying();
    const again = told(TEST_POLICY, before, refusedByGate).after;
    expect(apply(again, addressed(before, passed), TEST_POLICY).events).toEqual([]);
    expect(apply(again, addressed(before, refusedByGate), TEST_POLICY).events).toEqual([]);
  });

  it("let the work through when they pass the second time, and the stream keeps the refusal", () => {
    const turn = told(TEST_POLICY, verifying(), refusedByGate, passed);
    expect(turn.events).toEqual([{ type: "GatesPassed", purpose: "step" }]);
    expect(turn.after).toMatchObject({ status: "sealing", attempt: 1, flaked: REFUSAL });
    expect(turn.after).not.toHaveProperty("doubts");
  });

  it("count against the work when they refuse it again", () => {
    const turn = told(TEST_POLICY, verifying(), ...refusedForGood);
    const feedback = { kind: "gate_failed", ...REFUSAL };
    expect(turn.events).toEqual([
      { type: "GatesFailed", purpose: "step", ...REFUSAL },
      { type: "StepRetryGranted", ...BY_THE_SAME_HANDS, feedback },
    ]);
    expect(turn.after).toMatchObject({ status: "ready", attempt: 2, feedback, flaked: undefined });
  });

  it("count at once when the policy asks them no second time", () => {
    const turn = told(believed, verifying(believed), refusedByGate);
    expect(turn.events.map((event) => event.type)).toEqual(["GatesFailed", "StepRetryGranted"]);
  });

  it("count at once when the gate is certain of its answer, however patient the policy is", () => {
    const turn = told(patient, verifying(patient), refusedForCertain);
    const feedback = { kind: "gate_failed", ...REFUSAL };
    expect(turn.events).toEqual([
      { type: "GatesFailed", purpose: "step", ...REFUSAL },
      { type: "StepRetryGranted", ...BY_THE_SAME_HANDS, feedback },
    ]);
  });

  it("are asked again when the gate says that it is not certain, as when it says nothing", () => {
    const unsure = { ...refusedByGate, outcome: { ...refusedByGate.outcome, certain: false } };
    const turn = told(TEST_POLICY, verifying(), unsure);
    expect(turn.events).toEqual([{ type: "GatesAskedAgain", purpose: "step", ...REFUSAL }]);
  });

  it("are asked again as many times as the policy says, and no more", () => {
    const thrice = told(patient, verifying(patient), refusedByGate, refusedByGate, refusedByGate);
    expect(thrice.events.map((event) => event.type)).toEqual(["GatesAskedAgain"]);
    expect(thrice.after).toMatchObject({ status: "verifying", doubts: [REFUSAL, REFUSAL, REFUSAL] });
    const fourth = told(patient, thrice.after, refusedByGate);
    expect(fourth.events.map((event) => event.type)).toEqual(["GatesFailed", "StepRetryGranted"]);
  });

  it("are doubted anew for the work of the next run", () => {
    const retried = told(TEST_POLICY, verifying(), ...refusedForGood, start, ran);
    expect(retried.after).toMatchObject({ status: "verifying", attempt: 2, doubts: [] });
    const turn = told(TEST_POLICY, retried.after, refusedByGate);
    expect(turn.events.map((event) => event.type)).toEqual(["GatesAskedAgain"]);
  });

  it("are not doubted anew because the stream was stopped and taken up again in between", () => {
    const again = told(TEST_POLICY, verifying(), refusedByGate, cancel, resume);
    expect(again.after).toMatchObject({ status: "verifying", doubts: [REFUSAL] });
    const turn = told(TEST_POLICY, again.after, refusedByGate);
    expect(turn.events.map((event) => event.type)).toEqual(["GatesFailed", "StepRetryGranted"]);
  });

  it("park the stream when they refuse again the work of its last attempt and its analyst says stop", () => {
    const first = told(oneAttempt, verifying(oneAttempt), refusedByGate);
    expect(first.after).toMatchObject({ status: "verifying" });
    const second = told(oneAttempt, first.after, refusedByGate, saidStop);
    expect(second.after).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
  });
});

describe("a refusal of the gates that did not repeat", () => {
  const flakedOnce = told(TEST_POLICY, verifying(), refusedByGate, passed, sealed, changed());

  it("is told to whoever reviews the change", () => {
    expect(flakedOnce.after).toMatchObject({ status: "reviewing", flaked: REFUSAL });
    expect(effectsOfTurn(flakedOnce)).toMatchObject([{ kind: "ReviewChange", flaked: REFUSAL }]);
  });

  it("is the last one, when the gates refused the same work more than once before they passed", () => {
    const refusing = (detail: string) => ({
      type: "ReportGates",
      ask: 0,
      outcome: { kind: "failed", gate: "tests", detail },
    });
    const turn = told(
      patient,
      verifying(patient),
      refusing("the first time"),
      refusing("the second time"),
      passed,
    );
    expect(turn.after).toMatchObject({
      status: "sealing",
      flaked: { gate: "tests", detail: "the second time" },
    });
  });

  it("is told to nobody when there was none", () => {
    const [review] = effectsOfTurn(told(TEST_POLICY, verifying(), passed, sealed, changed()));
    expect(review).toMatchObject({ kind: "ReviewChange" });
    expect(review).not.toHaveProperty("flaked");
  });

  it("is not one when the gates refused the same work again: that was the work", () => {
    const fixed = told(TEST_POLICY, verifying(), ...refusedForGood, start, ran, passed, sealed, changed());
    expect(fixed.after).toMatchObject({ status: "reviewing", flaked: undefined });
    expect(effectsOfTurn(fixed)[0]).not.toHaveProperty("flaked");
  });

  it("stays with the stream through its next steps, and a refusal that repeated does not replace it", () => {
    const flaked = {
      type: "ReportGates",
      ask: 0,
      outcome: { kind: "failed", gate: "lint", detail: "now and then" },
    };
    const secondStep = told(TEST_POLICY, planned(), start, ran, flaked, passed, sealed, start, ran);
    expect(secondStep.after).toMatchObject({ status: "verifying", step: 1, doubts: [] });
    const turn = told(
      TEST_POLICY,
      secondStep.after,
      ...refusedForGood,
      start,
      ran,
      passed,
      sealed,
      changed(),
    );
    expect(turn.after).toMatchObject({
      status: "reviewing",
      flaked: { gate: "lint", detail: "now and then" },
    });
  });
});

describe("gates that refuse a stream that was rebased", () => {
  it("are asked again before finished work is given up", () => {
    const before = reverifying();
    const turn = told(TEST_POLICY, before, refusedByGate);
    expect(turn.events).toEqual([{ type: "GatesAskedAgain", purpose: "integration", ...REFUSAL }]);
    expect(turn.after).toMatchObject({ status: "reverifying", head: commitNumber(9), doubts: [REFUSAL] });
    expect(effectsOfTurn(turn)).toEqual([
      { kind: "RunGates", purpose: "integration", ask: askOf(before) + 1 },
    ]);
  });

  it("let the stream into the trunk when they pass the second time", () => {
    const turn = told(TEST_POLICY, reverifying(), refusedByGate, passed);
    expect(turn.after).toMatchObject({ status: "integrating", head: commitNumber(9) });
    expect(turn.after).not.toHaveProperty("doubts");
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "Integrate", head: commitNumber(9) }]);
  });

  it("give the stream back to the same hands when they refuse it again, told that the trunk moved under it", () => {
    const inSession = { ...ran, session: "s-1" };
    const reviewed = told(
      TEST_POLICY,
      planned(TEST_POLICY, ONE_STEP),
      start,
      inSession,
      passed,
      sealed,
      changed(),
      approved,
    );
    const turn = told(TEST_POLICY, reviewed.after, rebased, ...refusedForGood);
    const feedback = { kind: "broken_after_rebase", ...REFUSAL };
    expect(turn.events).toEqual([
      { type: "GatesFailed", purpose: "integration", ...REFUSAL },
      { type: "StepRetryGranted", ...BY_THE_SAME_HANDS, feedback },
    ]);
    expect(turn.after).toMatchObject({ status: "ready", attempt: 2, feedback, reviewRound: 0 });
    expect(turn.after).not.toHaveProperty("doubts");
    const run = told(TEST_POLICY, turn.after, start);
    expect(effectsOfTurn(run)).toMatchObject([
      { kind: "ExecuteRun", attempt: 2, continues: { feedback, interrupted: false, session: "s-1" } },
    ]);
    expect(effectsOfTurn(run)[0]).not.toHaveProperty("continues.clean");
  });

  it("give it back at once when the policy asks them no second time", () => {
    const turn = told(believed, reverifying(believed), refusedByGate);
    expect(turn.events.map((event) => event.type)).toEqual(["GatesFailed", "StepRetryGranted"]);
    expect(turn.after).toMatchObject({ status: "ready", attempt: 2 });
  });

  it("park it at once when the gate is certain of its answer and the stream has no try left", () => {
    const turn = told(oneAttempt, reverifying(oneAttempt), refusedForCertain);
    expect(turn.events).toEqual([
      { type: "GatesFailed", purpose: "integration", ...REFUSAL },
      {
        type: "StreamParked",
        reason: "broken_after_rebase",
        detail: "The gate tests refused the stream once it was put on top of the trunk.",
      },
    ]);
    expect(turn.after).toMatchObject({
      status: "parked",
      at: { status: "reverifying", feedback: { kind: "broken_after_rebase", ...REFUSAL } },
    });
  });

  it("park it with none of what the gate printed, which the event of the refusal holds whole", () => {
    const turn = told(oneAttempt, reverifying(oneAttempt), refusedWithKeyAndPath);
    expect(turn.events).toEqual([
      { type: "GatesFailed", purpose: "integration", gate: "tests", detail: PRINT_WITH_KEY_AND_PATH },
      {
        type: "StreamParked",
        reason: "broken_after_rebase",
        detail: "The gate tests refused the stream once it was put on top of the trunk.",
      },
    ]);
    for (const event of turn.events) expect(StreamEventSchema.parse(event)).toEqual(event);
  });

  it("are doubted anew after each rebase", () => {
    const again = told(TEST_POLICY, reverifying(), refusedByGate, passed, rebased);
    expect(again.after).toMatchObject({ status: "reverifying", doubts: [] });
  });
});
