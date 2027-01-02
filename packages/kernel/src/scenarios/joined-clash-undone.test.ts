import { describe, expect, it } from "vitest";
import { evolve } from "../evolve/evolve.ts";
import { PolicySchema } from "../policy/policy.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import { couldNotRun } from "../testing/both-rounds.ts";
import {
  COMMITS_OF_JOINING,
  JOINING,
  joined,
  joinedFrom,
  joiningBeingRead,
  joiningJudgedByGates,
  readyToEnter,
} from "../testing/joined-clashes.ts";
import { outsideTry } from "../testing/outside-tries.ts";
import { refusedAtOnce, stoppedOutside } from "../testing/refused-work.ts";
import {
  cancelled,
  clashed,
  effectsOfTurn,
  noVerdict,
  passed,
  passedHere,
  rebasedAs,
  refusedByGate,
  refusedForGood,
  rejected,
  resume,
  SEALED,
  saidStop,
  start,
  told,
} from "../testing/telling.ts";
import { apply, commitNumber, FINDING, usageAt } from "../testing/walk.ts";

const BY_GATE = { kind: "gate", gate: "tests", detail: "1 failed" };
const BY_REVIEW = { kind: "review", findings: [FINDING] };
const NO_VERDICT = { kind: "no_verdict", why: "nothing" };
const undone = (refusal: object) => ({ type: "JoiningUndone", ...COMMITS_OF_JOINING, refusal });
const noVerdictAsOftenAsMay = Array(TEST_POLICY.maxAttemptsPerStep).fill(noVerdict);

const REFUSALS: readonly (readonly [string, object, readonly object[], number])[] = [
  ["a gate refuses it for good", BY_GATE, [joined, ...refusedForGood], 0],
  ["its review rejects it", BY_REVIEW, [joined, passedHere, rejected], 1],
  [
    "its review ends with no verdict as often as may be",
    NO_VERDICT,
    [joined, passed, ...noVerdictAsOftenAsMay],
    TEST_POLICY.maxAttemptsPerStep,
  ],
];

function withoutWhatMayDiffer(state: StreamState): object {
  return { ...state, ask: undefined, spentMicroUsd: undefined, joiningUndone: undefined };
}

const spentIn = (state: StreamState) => ("spentMicroUsd" in state ? state.spentMicroUsd : 0);

describe("a joining that is refused", () => {
  it.each(REFUSALS)("is undone by one event when %s, which says why", (_when, refusal, reports) => {
    const turn = told(TEST_POLICY, readyToEnter(), ...reports);
    expect(turn.events.at(-1)).toStrictEqual(undone(refusal));
    expect(turn.events.filter(({ type }) => type === "JoiningUndone")).toHaveLength(1);
    expect(turn.after).toMatchObject({ status: "integrating", head: SEALED });
    expect(turn.after).toHaveProperty("joiningUndone", { ...COMMITS_OF_JOINING, refusal });
    expect(effectsOfTurn(turn)).toStrictEqual([
      { kind: "Integrate", head: SEALED, joiningUndone: COMMITS_OF_JOINING, ask: expect.any(Number) },
    ]);
  });

  it.each(REFUSALS)(
    "leaves the stream as it was but for the cost when %s",
    (_when, _refusal, reports, reviews) => {
      const before = readyToEnter();
      const { after } = told(TEST_POLICY, before, ...reports);
      expect(withoutWhatMayDiffer(after)).toEqual(withoutWhatMayDiffer(before));
      expect(spentIn(after)).toBe(spentIn(before) + reviews * usageAt(1).costMicroUsd);
    },
  );

  it("is asked again and then undone, and not parked, by a gate that an outside cause was found for before it was joined", () => {
    const head = commitNumber(8);
    const standing = told(
      TEST_POLICY,
      readyToEnter(),
      rebasedAs(head),
      refusedAtOnce,
      start,
      stoppedOutside,
      outsideTry,
    ).after;
    expect(told(TEST_POLICY, standing, refusedAtOnce).after.status).toBe("parked");
    const judged = told(TEST_POLICY, standing, joinedFrom(head)).after;
    const askedAgain = told(TEST_POLICY, judged, refusedByGate);
    expect(askedAgain.events).toMatchObject([{ type: "GatesAskedAgain", gate: "tests" }]);
    const { events, after } = told(TEST_POLICY, judged, refusedAtOnce);
    expect(events).toMatchObject([{ type: "JoiningUndone", from: head, refusal: BY_GATE }]);
    expect(after).toMatchObject({ status: "integrating", head });
  });

  it("is told by a gate with one event and no refusal of the change", () => {
    const { events } = told(TEST_POLICY, joiningJudgedByGates(), ...refusedForGood);
    expect(events).toStrictEqual([undone(BY_GATE)]);
  });

  it("is told by its review after the cost of that review", () => {
    const { events } = told(TEST_POLICY, joiningBeingRead(), rejected);
    expect(events).toStrictEqual([
      { type: "ReviewRejected", round: 2, findings: [FINDING], usage: usageAt(1) },
      undone(BY_REVIEW),
    ]);
  });

  it("is read again while the review ends with no verdict fewer times than may be, and never parked", () => {
    const once = told(TEST_POLICY, joiningBeingRead(), noVerdict);
    expect(once.events).toStrictEqual([
      { type: "ReviewFailed", round: 2, why: "nothing", usage: usageAt(1) },
    ]);
    expect(once.after).toMatchObject({ status: "reviewing", failures: 1, joined: JOINING });
    expect(effectsOfTurn(once)).toMatchObject([{ kind: "ReviewChange", joined: COMMITS_OF_JOINING }]);
    const onlyOnce = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const last = told(onlyOnce, joiningBeingRead(onlyOnce), noVerdict);
    expect(last.events.map(({ type }) => type)).toEqual(["ReviewFailed", "JoiningUndone"]);
    expect(last.after.status).toBe("integrating");
  });
});

describe("a clash that answers after a joining was undone", () => {
  it.each(REFUSALS)("takes the rung it takes today, and is told why, when %s", (_when, refusal, reports) => {
    const today = told(TEST_POLICY, readyToEnter(), clashed);
    const turn = told(TEST_POLICY, told(TEST_POLICY, readyToEnter(), ...reports).after, clashed);
    const feedback = { kind: "conflict", joiningRefused: refusal };
    expect(today.events).toHaveLength(1);
    expect(turn.events).toStrictEqual([{ ...today.events[0], feedback }]);
    expect(turn.after).toMatchObject({ status: "ready", feedback });
    expect(turn.after).not.toHaveProperty("joiningUndone");
    expect(effectsOfTurn(told(TEST_POLICY, turn.after, start))).toMatchObject([
      { kind: "ExecuteRun", continues: { feedback } },
    ]);
  });

  it("names the files that clashed beside the refusal", () => {
    const { files: clashing } = JOINING;
    const clash = { ...clashed, outcome: { kind: "conflict", clashing } };
    const { after } = told(TEST_POLICY, joiningJudgedByGates(), ...refusedForGood, clash);
    expect(after).toHaveProperty("feedback", { kind: "conflict", clashing, joiningRefused: BY_GATE });
  });

  it("says nothing of a joining when none was undone, or once the trunk took the stream anew", () => {
    expect(told(TEST_POLICY, readyToEnter(), clashed).after).toHaveProperty("feedback", { kind: "conflict" });
    const moved = told(TEST_POLICY, joiningJudgedByGates(), ...refusedForGood, rebasedAs(commitNumber(8)));
    expect(moved.after).toMatchObject({ status: "reverifying", head: commitNumber(8) });
    expect(moved.after).not.toHaveProperty("joiningUndone");
    expect(moved.after).not.toHaveProperty("joined");
  });

  it("is told to the agent too when a person takes up a stream that was parked there", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });
    const parked = told(limits, joiningJudgedByGates(limits), ...refusedForGood, clashed, saidStop).after;
    expect(parked).toMatchObject({ status: "parked", at: { status: "integrating" } });
    const resumed = told(limits, parked, resume).after;
    expect(resumed).toMatchObject({ status: "ready" });
    expect(resumed).toHaveProperty("feedback", { kind: "conflict", joiningRefused: BY_GATE });
  });
});

describe("a joining that is stopped before it is judged", () => {
  const putOff = { ...rejected, outcome: { kind: "postponed", until: 1_766_707_000_000, why: "no quota" } };

  it("is judged again by its gates when it is taken up after they could not run", () => {
    const parked = told(TEST_POLICY, joiningJudgedByGates(), couldNotRun).after;
    expect(parked.status).toBe("parked");
    const resumed = told(TEST_POLICY, parked, resume);
    expect(resumed.after).toMatchObject({ status: "reverifying", awaits: "gates", joined: JOINING });
    expect(effectsOfTurn(resumed)).toMatchObject([{ kind: "RunGates", purpose: "integration" }]);
  });

  it("is read again when its review is put off, and when it is taken up after a cancel", () => {
    const reading = joiningBeingRead();
    const later = told(TEST_POLICY, reading, putOff);
    expect(later.events).toMatchObject([{ type: "ReviewPostponed" }]);
    expect(later.after).toMatchObject({ status: "reviewing", joined: JOINING });
    const resumed = told(TEST_POLICY, cancelled(TEST_POLICY, reading), resume);
    expect(resumed.after).toMatchObject({ status: "reviewing", joined: JOINING });
    expect(effectsOfTurn(resumed)).toMatchObject([{ kind: "ReviewChange", joined: COMMITS_OF_JOINING }]);
  });
});

describe("a joining on which the trunk moves before it is judged", () => {
  it("stays under judgement as it was told when the trunk only put it elsewhere", () => {
    const turn = told(TEST_POLICY, joiningJudgedByGates(), rebasedAs(commitNumber(8)));
    expect(turn.events).toStrictEqual([{ type: "StreamRebased", head: commitNumber(8) }]);
    expect(turn.after).toMatchObject({ status: "reverifying", head: commitNumber(8), joined: JOINING });
    const asked = told(TEST_POLICY, turn.after, passed);
    expect(asked.after).toMatchObject({ status: "reviewing", head: commitNumber(8) });
  });

  it.each([
    ["clashes", clashed],
    ["is joined", joined],
  ])("is undone when it %s again, since a second joining over it would let it in unread", (_how, report) => {
    const turn = told(TEST_POLICY, joiningJudgedByGates(), report);
    expect(turn.events).toStrictEqual([undone({ kind: "clashed_again" })]);
    expect(turn.after).toMatchObject({ status: "integrating", head: SEALED });
  });
});

describe("an event of a joining in a log where it cannot be", () => {
  const logged = {
    asked: told(TEST_POLICY, joiningJudgedByGates(), passedHere).events,
    undone: told(TEST_POLICY, joiningJudgedByGates(), ...refusedForGood).events,
    joined: told(TEST_POLICY, readyToEnter(), joined).events,
  };
  const rebased = told(TEST_POLICY, readyToEnter(), rebasedAs(commitNumber(8))).after;
  const afterNotAssessed = { ...joiningJudgedByGates(), assessed: undefined };

  it.each([
    ["a review of joined places of a stream that was only rebased", logged.asked, rebased],
    ["a review of joined places that are read already", logged.asked, joiningBeingRead()],
    ["a joining undone that the stream does not have", logged.undone, rebased],
    ["a clash joined while a joining is read", logged.joined, joiningBeingRead()],
    ["a review of joined places of a change that was not assessed", logged.asked, afterNotAssessed],
  ])("is called inconsistent: %s", (_what, events, state) => {
    const [event, ...others] = events;
    expect(others).toEqual([]);
    expect(events.reduce(evolve, state)).toStrictEqual({
      status: "inconsistent",
      event: event?.type,
      previous: state.status,
    });
  });
});

function lateTold(state: StreamState, report: object): readonly object[] {
  return apply(state, StreamCommandSchema.parse(report), TEST_POLICY).events;
}

describe("a report of a joining that comes late", () => {
  it("changes nothing, whichever ask it answers", () => {
    const judged = joiningJudgedByGates();
    for (const report of [passedHere, refusedByGate, rejected, joined, clashed]) {
      const late = { ...report, ask: 1 };
      const state = told(TEST_POLICY, judged, passedHere).after;
      expect(lateTold(state, late)).toEqual([]);
      expect(lateTold(judged, late)).toEqual([]);
    }
  });
});
