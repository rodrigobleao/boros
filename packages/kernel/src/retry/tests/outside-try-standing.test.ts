import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import { outsideTry, stoppedByTests } from "../../testing/outside-tries.ts";
import {
  refusedAtOnce,
  roundKeptBy,
  stoppedOutside,
  verifyingFirstStep,
  WHY_STOPPED_OUTSIDE,
} from "../../testing/refused-work.ts";
import {
  approved,
  cancel,
  changed,
  checkingWholeChange,
  effectsOfTurn,
  gatesNext,
  ONE_STEP,
  passed,
  passedHere,
  plannedAs,
  ran,
  rebasedAs,
  refusedAtOnceBy,
  refusedByGate,
  rejected,
  resume,
  reviewing,
  sealed,
  start,
  tellUpToEntryGates,
  told,
} from "../../testing/telling.ts";
import { commitNumber } from "../../testing/walk.ts";

const refusedByTypes = refusedAtOnceBy("types");
const PARKED_AGAIN = {
  status: "parked",
  reason: "blocked_outside",
  detail: WHY_STOPPED_OUTSIDE,
  outsideCause: { kind: "gate", gate: "tests", judgedBy: "gates" },
};
const couldNotRun = {
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "could_not_run", gate: "rules", detail: "The program said nothing." },
};
const trying = () => told(TEST_POLICY, stoppedByTests(), outsideTry).after;

describe("another gate that refuses during a try", () => {
  it("is asked again as a doubt first, as any refusal of the work", () => {
    const doubted = { ...refusedByGate, outcome: { ...refusedByGate.outcome, gate: "types" } };
    const turn = told(TEST_POLICY, trying(), doubted);
    expect(turn.events).toMatchObject([{ type: "GatesAskedAgain", gate: "types" }]);
  });

  it("climbs from the attempt that the refused round had", () => {
    const turn = told(TEST_POLICY, trying(), refusedByTypes);
    expect(turn.events).toMatchObject([
      { type: "GatesFailed", gate: "types" },
      { type: "StepRetryGranted", attempt: 2, feedback: { kind: "gate_failed", gate: "types" } },
    ]);
  });

  it("leaves the try standing, so the first gate parks the stream again also after a run came in between", () => {
    const { after } = told(TEST_POLICY, trying(), refusedByTypes, start, ran, refusedByGate);
    expect(after).toMatchObject(PARKED_AGAIN);
    expect(roundKeptBy(after)).toMatchObject({ gate: "tests", attempt: 2 });
    const next = told(TEST_POLICY, after, outsideTry);
    expect(next.events).toMatchObject([{ outsideTry: { number: 2, asksAgain: "gates" } }]);
    expect(next.after).toMatchObject({ status: "verifying", attempt: 2 });
  });

  it("may be stopped outside too: then both stand, each with the words of its own run", () => {
    const OTHER_WORDS = "The disk of the machine is full.";
    const stoppedForTypes = { ...stoppedOutside, outcome: { kind: "blocked_outside", why: OTHER_WORDS } };
    const both = told(TEST_POLICY, trying(), refusedByTypes, start, stoppedForTypes, outsideTry).after;
    expect(told(TEST_POLICY, both, refusedByTypes).after).toMatchObject({
      reason: "blocked_outside",
      detail: OTHER_WORDS,
      outsideCause: { gate: "types" },
    });
    expect(told(TEST_POLICY, both, refusedByGate).after).toMatchObject(PARKED_AGAIN);
  });
});

describe("the gate of the cause", () => {
  it("refuses the work when it refuses in another part of the round", () => {
    const turn = told(TEST_POLICY, trying(), passedHere, refusedAtOnce);
    expect(turn.events).toMatchObject([{ type: "GatesFailed" }, { type: "StepRetryGranted", attempt: 2 }]);
  });

  it("refuses the work again once it had passed", () => {
    const { after } = told(TEST_POLICY, trying(), passedHere, refusedByTypes, start, ran);
    expect(told(TEST_POLICY, after, refusedAtOnce).after).not.toMatchObject({ reason: "blocked_outside" });
  });

  it("refuses the work in the gates of this machine when its cause was at the checks, and may stand in both", () => {
    const atChecks = told(TEST_POLICY, verifyingFirstStep(), passedHere, refusedAtOnce, start).after;
    const tried = told(TEST_POLICY, atChecks, stoppedOutside, outsideTry, refusedByTypes, start, ran).after;
    const here = told(TEST_POLICY, tried, refusedAtOnce);
    expect(here.events).toMatchObject([{ type: "GatesFailed" }, { type: "ReplanningStarted" }]);
    const threeAttempts = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 3 });
    const both = told(threeAttempts, tried, refusedAtOnce, start, stoppedOutside, outsideTry).after;
    expect(told(TEST_POLICY, both, refusedByGate).after).toMatchObject(PARKED_AGAIN);
    expect(told(TEST_POLICY, both, passedHere, refusedByGate).after).toMatchObject({
      ...PARKED_AGAIN,
      outsideCause: { judgedBy: "checks" },
    });
  });

  it("still stands at the checks once the gates of the machine passed", () => {
    const atChecks = told(TEST_POLICY, verifyingFirstStep(), passedHere, refusedAtOnce, start).after;
    const tried = told(TEST_POLICY, atChecks, stoppedOutside, outsideTry, refusedByTypes, start, ran);
    expect(told(TEST_POLICY, tried.after, passedHere, refusedByGate).after).toMatchObject({
      ...PARKED_AGAIN,
      outsideCause: { judgedBy: "checks" },
    });
  });
});

describe("a try that stands while its gate did not pass", () => {
  it("still stands after the repair is sealed again, for the last gates before the trunk", () => {
    const entering = told(TEST_POLICY, tellUpToEntryGates(), refusedAtOnce, start, stoppedOutside).after;
    const repaired = told(TEST_POLICY, entering, outsideTry, refusedByTypes, start, ran, passed, sealed);
    const again = told(TEST_POLICY, repaired.after, changed(), approved, gatesNext, refusedByGate);
    expect(again.after).toMatchObject({ ...PARKED_AGAIN, at: { status: "proving" } });
    const next = told(TEST_POLICY, again.after, outsideTry);
    expect(next.events).toMatchObject([{ outsideTry: { number: 1, asksAgain: "gates" } }]);
  });

  it("still stands when the stream is put elsewhere while the round waits, and keeps the round of its new commit", () => {
    const onTopOfTrunk = told(TEST_POLICY, reviewing(), approved, rebasedAs(commitNumber(9))).after;
    const tried = told(TEST_POLICY, onTopOfTrunk, refusedAtOnce, start, stoppedOutside, outsideTry);
    const moved = told(TEST_POLICY, tried.after, rebasedAs(commitNumber(10)));
    expect(moved.after).toMatchObject({ status: "reverifying", head: commitNumber(10) });
    const again = told(TEST_POLICY, moved.after, refusedByGate).after;
    expect(again).toMatchObject(PARKED_AGAIN);
    expect(roundKeptBy(again)).toMatchObject({ purpose: "integration", head: commitNumber(10) });
  });

  it("still stands under a new plan of what is left", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1, replan: { times: 1 } });
    const replanned = told(limits, trying(), refusedByTypes, plannedAs(ONE_STEP), start, ran).after;
    expect(told(limits, replanned, refusedByGate).after).toMatchObject(PARKED_AGAIN);
  });
});

describe("a round that could not run during a try", () => {
  const { after: stopped } = told(TEST_POLICY, trying(), couldNotRun);

  it("parks the stream for that, and no try takes it up", () => {
    expect(stopped).toMatchObject({ status: "parked", reason: "could_not_run" });
    expect(told(TEST_POLICY, stopped, outsideTry).events).toEqual([]);
  });

  it("is asked again once the stream is taken up, with the try still standing and counted", () => {
    const again = told(TEST_POLICY, stopped, resume);
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "RunGates", purpose: "step" }]);
    const parked = told(TEST_POLICY, again.after, refusedByGate).after;
    expect(parked).toMatchObject(PARKED_AGAIN);
    expect(told(TEST_POLICY, parked, outsideTry).events).toMatchObject([{ outsideTry: { number: 2 } }]);
  });
});

describe("the owner", () => {
  const triedTwice = told(TEST_POLICY, trying(), refusedByGate, outsideTry, refusedByGate).after;

  it("takes up a stream that no try took up, and it goes to a run", () => {
    const { after } = told(TEST_POLICY, stoppedByTests(), resume);
    expect(after).toMatchObject({ status: "ready", attempt: 2 });
    expect(after).toHaveProperty("outsideTries", { made: 0, standing: [] });
  });

  it.each([
    { how: "at once", commands: [resume] },
    { how: "after a cancel on top of the park", commands: [cancel, resume] },
  ])(
    "takes up a stream after its tries, $how: the gate refuses the work again, and the count starts over",
    ({ commands }) => {
      const { after } = told(TEST_POLICY, triedTwice, ...commands);
      expect(after).toMatchObject({ status: "verifying", outsideTries: { made: 0, standing: [] } });
      const refused = told(TEST_POLICY, after, refusedAtOnce);
      expect(refused.after).toMatchObject({ status: "ready", attempt: 2 });
      const next = told(TEST_POLICY, refused.after, start, stoppedOutside, outsideTry);
      expect(next.events).toMatchObject([{ outsideTry: { number: 1 } }]);
    },
  );

  it("cancels a stream during a try: no other try follows, and taken up it asks the same round, still counted", () => {
    const cancelled = told(TEST_POLICY, trying(), cancel).after;
    expect(cancelled).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(told(TEST_POLICY, cancelled, outsideTry).events).toEqual([]);
    const again = told(TEST_POLICY, cancelled, resume);
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "RunGates", purpose: "step" }]);
    const next = told(TEST_POLICY, again.after, refusedByGate, outsideTry);
    expect(next.events).toMatchObject([{ outsideTry: { number: 2 } }]);
  });

  it("cannot take up a stream that is at a try", () => {
    expect(told(TEST_POLICY, trying(), resume).events).toEqual([]);
  });
});

describe("the count of the tries", () => {
  const numberOfNextTry = (events: readonly object[]) =>
    events.map((event) => ("outsideTry" in event ? event.outsideTry : undefined));

  it("starts over at a step sealed", () => {
    const next = told(TEST_POLICY, trying(), passed, sealed, start, stoppedOutside, outsideTry);
    expect(numberOfNextTry(next.events)).toMatchObject([{ number: 1, asksAgain: "run" }]);
  });

  it("starts over at a new plan", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1, replan: { times: 1 } });
    const replanned = told(limits, trying(), refusedByTypes, plannedAs(ONE_STEP)).after;
    expect(replanned).toMatchObject({ status: "ready", attempt: 1 });
    const next = told(limits, replanned, start, stoppedOutside, outsideTry);
    expect(numberOfNextTry(next.events)).toMatchObject([{ number: 1, asksAgain: "run" }]);
  });

  it("goes on after a pass of the gate alone, over another cause", () => {
    const parked = told(TEST_POLICY, checkingWholeChange(), refusedAtOnce, start, stoppedOutside).after;
    const sentBack = told(TEST_POLICY, parked, outsideTry, passed, changed(), rejected).after;
    expect(sentBack).toMatchObject({ status: "ready" });
    const next = told(TEST_POLICY, sentBack, start, stoppedOutside, outsideTry);
    expect(numberOfNextTry(next.events)).toMatchObject([{ number: 2, asksAgain: "run" }]);
  });
});
