import { describe, expect, it } from "vitest";
import { evolve } from "../../evolve/evolve.ts";
import { PolicySchema } from "../../policy/policy.ts";
import { isWhereLadderEnds, type StreamState } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  reportsOfEitherSideTakenUnder,
  reverifyingOnTop,
  withoutNumbers,
  worldFailed,
} from "../../testing/both-rounds.ts";
import { reviewingShortMend } from "../../testing/short-mends.ts";
import {
  addressed,
  approved,
  checkingWholeChange,
  clashed,
  effectsOfTurn,
  gatesNext,
  noAnalysis,
  passed,
  passedHere,
  planned,
  refusedAtOnceBy,
  refusedByGate,
  resume,
  reviewing,
  roundOwed,
  saidGoOnAnew,
  saidStop,
  told,
} from "../../testing/telling.ts";
import { askOf, commitNumber } from "../../testing/walk.ts";
import { decide } from "../decide.ts";

const HEAD = commitNumber(12);
const ONTO = commitNumber(11);
const CLASHING = { count: 1, paths: ["src/a.ts"] };
const rebased = { type: "ReportIntegration", ask: 0, outcome: { kind: "rebased", head: HEAD, onto: ONTO } };
const clashedInPath = { ...clashed, outcome: { kind: "conflict", clashing: CLASHING } };
const merged = { type: "ReportIntegration", ask: 0, outcome: { kind: "merged", commit: HEAD } };
const trying = (times: number) => PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: times });

const integrating = (limits = TEST_POLICY) =>
  told(limits, reverifyingOnTop(limits), passedHere, passed).after;

const WAITS = [
  { awaited: "gates of this machine", awaits: "gates", upTo: [] },
  { awaited: "checks at the remote", awaits: "checks", upTo: [passedHere] },
] as const;

describe.each(WAITS)("a stream on top of another that waits for the $awaited", ({ awaits, upTo }) => {
  const waiting = (limits = TEST_POLICY) => told(limits, reverifyingOnTop(limits), ...upTo).after;

  it("is put elsewhere with its new head, asks for the gates again and spends no attempt", () => {
    const doubted = told(trying(1), waiting(trying(1)), refusedByGate, ...upTo).after;
    expect(doubted).toMatchObject({ status: "reverifying", awaits, attempt: 1, doubts: [{ gate: "tests" }] });
    const turn = told(trying(1), doubted, rebased);
    const ask = askOf(doubted) + 1;
    expect(turn.events).toStrictEqual([{ type: "StreamRebased", head: HEAD, onto: ONTO }]);
    expect(turn.after).toMatchObject({
      status: "reverifying",
      head: HEAD,
      awaits: "gates",
      doubts: [],
      attempt: 1,
      ask,
    });
    expect(effectsOfTurn(turn)).toStrictEqual([{ kind: "RunGates", purpose: "integration", ask }]);
    const back = told(trying(1), turn.after, ...upTo, rebased, passedHere, passed).after;
    expect(back).toMatchObject({ status: "integrating", head: HEAD, attempt: 1 });
  });

  it("hears nothing more of the round that ended", () => {
    const before = waiting();
    for (const answer of [rebased, clashed]) {
      const { after } = told(TEST_POLICY, before, answer);
      expect(reportsOfEitherSideTakenUnder(askOf(before), after)).toEqual([]);
    }
  });

  it("is never answered as an entry or as one that has its last gates next", () => {
    const before = waiting();
    for (const answer of [merged, gatesNext]) {
      expect(decide(before, addressed(before, answer), TEST_POLICY)).toStrictEqual({
        ok: false,
        refusal: { reason: "stale_report", status: "reverifying" },
      });
    }
  });

  it("gets for a clash the try of one that clashed when the trunk was asked to take it", () => {
    const turn = told(TEST_POLICY, waiting(), clashedInPath);
    const atTrunk = told(TEST_POLICY, integrating(), clashedInPath);
    expect(turn.events).toMatchObject([
      { type: "StepRetryGranted", step: 0, attempt: 2, feedback: { kind: "conflict", clashing: CLASHING } },
    ]);
    expect(turn.events).toStrictEqual(atTrunk.events);
    expect(withoutNumbers(turn.after)).toStrictEqual(withoutNumbers(atTrunk.after));
    expect(turn.after).toMatchObject({ status: "ready", reviewRound: 0 });
  });

  it("gets for a clash that ends its tries the question, the words, the park and the way back of that one", () => {
    const limits = trying(1);
    expect(isWhereLadderEnds(waiting(limits))).toBe(true);
    const asked = told(limits, waiting(limits), clashed);
    const atTrunk = told(limits, integrating(limits), clashed);
    expect(asked.events).toMatchObject([{ type: "AnalystAskedAtLadderEnd", step: 0 }]);
    expect(asked.events).toStrictEqual(atTrunk.events);
    for (const answers of [[noAnalysis], [saidStop], [saidStop, resume], [saidGoOnAnew]]) {
      const turn = told(limits, asked.after, ...answers);
      const turnAtTrunk = told(limits, atTrunk.after, ...answers);
      expect(turn.events).toStrictEqual(turnAtTrunk.events);
      expect(readWithoutNumbers(turn.after)).toStrictEqual(readWithoutNumbers(turnAtTrunk.after));
    }
    expect(told(limits, asked.after, noAnalysis).after).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      detail: "The stream changes the same lines as a commit that entered the trunk first.",
    });
    expect(told(limits, asked.after, saidStop, resume).after).toMatchObject({
      status: "ready",
      attempt: 1,
      feedback: { kind: "conflict" },
    });
  });

  it("is told of the clash, and not of an older refusal, when an older log took it back to its gates", () => {
    const limits = trying(1);
    const parked = told(limits, reverifyingOnTop(limits), refusedAtOnceBy("lint")).after;
    expect(parked).toMatchObject({ status: "parked", reason: "broken_after_rebase" });
    const backAtGates = told(limits, evolve(parked, { type: "StreamResumed" }), ...upTo).after;
    expect(backAtGates).toMatchObject({ status: "reverifying", awaits, refusedRound: { gate: "lint" } });
    const goneOn = told(limits, backAtGates, clashed, saidGoOnAnew).after;
    expect(goneOn).toMatchObject({ status: "ready", feedback: { kind: "conflict" } });
  });

  it("is ended by what could not be done, and asks for the same again once it is taken up", () => {
    const parked = told(TEST_POLICY, waiting(), rebased, ...upTo, worldFailed).after;
    expect(parked).toMatchObject({ status: "parked", reason: "effect_failed" });
    expect(told(TEST_POLICY, parked, resume).after).toMatchObject({
      status: "reverifying",
      head: HEAD,
      awaits,
    });
  });
});

describe("a stream that waits at the trunk for the round it owes", () => {
  const owing = (limits = TEST_POLICY) => told(limits, reviewingShortMend(limits), approved, roundOwed).after;

  it("is put elsewhere with its new head, has its gates run there and spends no attempt", () => {
    const before = owing();
    expect(before).toMatchObject({ status: "checking", oncePassed: "trunk" });
    const turn = told(TEST_POLICY, before, rebased);
    const ask = askOf(before) + 1;
    expect(turn.events).toStrictEqual([{ type: "StreamRebased", head: HEAD, onto: ONTO }]);
    expect(turn.after).toMatchObject({ status: "reverifying", head: HEAD, awaits: "gates", ask });
    expect(turn.after).toMatchObject({ owedRound: "owed", attempt: 2 });
    expect(effectsOfTurn(turn)).toStrictEqual([{ kind: "RunGates", purpose: "integration", ask }]);
  });

  it("gets for a clash what one that clashed when the trunk was asked to take it gets", () => {
    const limits = trying(5);
    const entering = told(limits, reviewingShortMend(limits), approved).after;
    const turn = told(limits, owing(limits), clashedInPath);
    expect(turn.events).toMatchObject([{ type: "StepRetryGranted", feedback: { kind: "conflict" } }]);
    expect(turn.events).toStrictEqual(told(limits, entering, clashedInPath).events);
  });
});

describe("a stream whose whole change is checked before it is read", () => {
  it("is not put elsewhere, since it is not at the trunk yet", () => {
    const before = checkingWholeChange();
    for (const answer of [rebased, clashed]) {
      expect(decide(before, addressed(before, answer), TEST_POLICY)).toStrictEqual({
        ok: false,
        refusal: { reason: "stale_report", status: "checking" },
      });
    }
  });
});

it("makes a log inconsistent that puts elsewhere a stream that is not on its way into the trunk", () => {
  const event = { type: "StreamRebased", head: HEAD } as const;
  for (const state of [reviewing(), planned(), checkingWholeChange()]) {
    expect(evolve(state, event)).toMatchObject({ status: "inconsistent", event: "StreamRebased" });
  }
});

function readWithoutNumbers(state: StreamState): object {
  return state.status === "parked" ? { ...state, at: withoutNumbers(state.at) } : withoutNumbers(state);
}
