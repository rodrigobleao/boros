import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { NO_REPLAN_POLICY, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  approved,
  cancel,
  changed,
  effectsOfTurn,
  gaveUp,
  ONE_STEP,
  passed,
  planned,
  ran,
  refusedForGood,
  resume,
  reviewing,
  sealed,
  start,
  told,
} from "../testing/telling.ts";
import { commitNumber } from "../testing/walk.ts";
import { decide } from "./decide.ts";
import { StreamEventSchema } from "./events.ts";
import { evolve } from "./evolve.ts";
import { NO_USAGE } from "./run.ts";

describe("a stream that its gates refused on top of the trunk, taken up again", () => {
  const once = PolicySchema.parse({ ...NO_REPLAN_POLICY, maxAttemptsPerStep: 1 });

  it("repairs a stream that a rebase broke, instead of asking its gates about the same commit again", () => {
    const rebased = {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "rebased", head: commitNumber(9) },
    };
    const broken = told(once, told(once, reviewing(once), approved).after, rebased, ...refusedForGood);
    expect(broken.after).toMatchObject({ status: "parked", reason: "broken_after_rebase" });
    const turn = told(once, broken.after, resume);
    expect(turn.events).toEqual([{ type: "StreamResumed", repair: true }]);
    expect(turn.after).toMatchObject({
      status: "ready",
      attempt: 1,
      feedback: { kind: "broken_after_rebase", gate: "tests", detail: "1 failed" },
      interrupted: false,
      rescued: false,
      reviewRound: 0,
    });
    expect(turn.after).not.toHaveProperty("head");
  });

  it("is repaired as well when it was cancelled once it was parked: the cancel does not change what going on means", () => {
    const rebased = {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "rebased", head: commitNumber(9) },
    };
    const broken = told(once, told(once, reviewing(once), approved).after, rebased, ...refusedForGood);
    const cancelledThen = told(once, broken.after, cancel);
    expect(cancelledThen.after).toMatchObject({
      status: "parked",
      reason: "cancelled",
      cancelledFrom: "broken_after_rebase",
    });
    const turn = told(once, cancelledThen.after, resume);
    expect(turn.events).toEqual([{ type: "StreamResumed", repair: true }]);
    expect(turn.after).toMatchObject({
      status: "ready",
      attempt: 1,
      feedback: { kind: "broken_after_rebase", gate: "tests", detail: "1 failed" },
    });
  });

  it("is told to repair on top of the trunk only when its gates refused it there", () => {
    const exhausted = told(once, planned(once), start, gaveUp).after;
    expect(exhausted).toMatchObject({ status: "parked", reason: "attempts_exhausted" });
    const turn = told(once, exhausted, resume);
    expect(turn.events).toEqual([{ type: "StreamResumed" }]);
    expect(turn.after).toMatchObject({ status: "ready", attempt: 1 });
  });

  it("is not taken up to be repaired on top of the trunk once it spent what it may", () => {
    const tight = PolicySchema.parse({ ...once, budget: { streamUsd: 1 } });
    const costly = { ...ran, usage: { ...NO_USAGE, costMicroUsd: 1_250_000 } };
    const rebased = {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "rebased", head: commitNumber(9) },
    };
    const broken = told(
      tight,
      planned(tight, ONE_STEP),
      start,
      costly,
      passed,
      sealed,
      changed(),
      approved,
      rebased,
      ...refusedForGood,
    ).after;
    expect(broken).toMatchObject({ status: "parked", reason: "broken_after_rebase" });
    // The repair is a run, which the stream cannot pay for: going back to the same gates would cost nothing.
    expect(decide(broken, resume, tight)).toEqual({
      ok: false,
      refusal: { reason: "budget_exhausted", status: "parked" },
    });
  });

  it("asks the gates of a rebased stream again when it was stopped there for a reason that was not in its work", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    const rebased = {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "rebased", head: commitNumber(9) },
    };
    const taken = told(TEST_POLICY, integrating, rebased, cancel, resume);
    expect(taken.events).toEqual([{ type: "StreamResumed" }]);
    expect(taken.after).toMatchObject({ status: "reverifying", head: commitNumber(9) });
    expect(effectsOfTurn(taken)).toMatchObject([{ kind: "RunGates", purpose: "integration" }]);
  });

  it("reads a log written before such a stream was repaired as it was written: it went back to its gates", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    const head = commitNumber(9);
    // What boros wrote then: the stream parked at once, taken up again, and its gates asked anew.
    const written = [
      { type: "StreamRebased", head },
      { type: "GatesAskedAgain", purpose: "integration", gate: "tests", detail: "1 failed" },
      { type: "GatesFailed", purpose: "integration", gate: "tests", detail: "1 failed" },
      { type: "StreamParked", reason: "broken_after_rebase", detail: "The gate tests failed." },
      { type: "StreamResumed" },
      { type: "GatesPassed", purpose: "integration" },
    ].map((event) => StreamEventSchema.parse(event));
    const folded = written.reduce(evolve, integrating);
    expect(folded).toMatchObject({ status: "integrating", head });
    const merged = StreamEventSchema.parse({ type: "StreamMerged", commit: head });
    expect(evolve(folded, merged)).toEqual({
      status: "merged",
      commit: head,
      trunk: { kind: "asked", reading: 1 },
    });
  });
});
