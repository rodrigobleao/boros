import { describe, expect, it } from "vitest";
import { PolicySchema } from "../../policy/policy.ts";
import { StreamCommandSchema } from "../../state/commands.ts";
import { isInFlight, type StreamState, wantsPlace } from "../../state/state.ts";
import { TEST_POLICY } from "../../testing/arbitraries.ts";
import {
  awaitingBothRounds,
  awaitingOnly,
  couldNotRun,
  HEAD_OF_BOTH_ROUNDS as HEAD,
  numberOf,
  otherSideOf,
  readBothRounds,
  reportsOfEitherSideTakenUnder,
  reverifyingOnTop,
  SIDES,
  toldBy,
  withoutNumbers,
  withoutWordOfOtherRound,
  worldFailed,
} from "../../testing/both-rounds.ts";
import { roundKeptBy } from "../../testing/refused-work.ts";
import {
  authorize,
  cancel,
  effectsOfTurn,
  gatesNext,
  letIn,
  NAMED_CHANGES,
  noAnalysis,
  ONE_STEP,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  planned,
  ran,
  rebasedAs,
  refusedAtOnceBy,
  refusedByGate,
  resume,
  start,
  told,
} from "../../testing/telling.ts";
import { askOf, instantAt } from "../../testing/walk.ts";
import { decide } from "../decide.ts";

const NOW = instantAt(0);
const REFUSAL = { gate: "tests", detail: "1 failed" };
const trying = (times: number) => PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: times });

const OF_SIDE = {
  checks: { purpose: "integration", effect: "AwaitChecks", refusedAs: "broken_after_rebase" },
  "unheld gates": { purpose: "entry", effect: "RunGates", refusedAs: "change_refused" },
} as const;

const both = awaitingBothRounds();
function expectStaleUnder(ask: number, state: StreamState): void {
  expect(reportsOfEitherSideTakenUnder(ask, state)).toEqual([]);
}

describe("the gates of this machine that passed on top of the trunk, with the unheld gates next too", () => {
  it("have the checks at the remote and the unheld gates asked at once, each under its own number", () => {
    const judged = reverifyingOnTop();
    const turn = told(TEST_POLICY, judged, passedHereWithEntryGatesNext);
    expect(turn.events).toStrictEqual([
      { type: "ChecksAwaited", purpose: "integration" },
      { type: "EntryGatesAwaited" },
    ]);
    const ask = askOf(judged);
    expect(turn.after).toMatchObject({ status: "reverifying", head: HEAD, awaits: "checks", ask: ask + 1 });
    expect(turn.after).toMatchObject({ unheld: { ask: ask + 2, doubts: [], hasPassed: false } });
    expect(effectsOfTurn(turn)).toStrictEqual([
      { kind: "AwaitChecks", purpose: "integration", ask: ask + 1 },
      { kind: "RunGates", purpose: "entry", ask: ask + 2 },
    ]);
    expect([isInFlight(turn.after), wantsPlace(turn.after, NOW)]).toEqual([true, true]);
  });

  it("have the checks alone asked when they do not say so", () => {
    const turn = told(TEST_POLICY, reverifyingOnTop(), passedHere);
    expect(turn.events).toStrictEqual([{ type: "ChecksAwaited", purpose: "integration" }]);
    expect(turn.after).not.toHaveProperty("unheld");
    expect(effectsOfTurn(turn)).toHaveLength(1);
  });

  it("say nothing of it for a step, whose checks alone are asked", () => {
    const verifying = told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran).after;
    const turn = told(TEST_POLICY, verifying, passedHereWithEntryGatesNext);
    expect(turn).toEqual({ ...told(TEST_POLICY, verifying, passedHere), command: turn.command });
  });

  it("are not heard again once both are awaited, under either number", () => {
    for (const side of SIDES) {
      for (const command of [passedHere, passedHereWithEntryGatesNext, gatesNext]) {
        const ask = numberOf(side, both);
        const decision = decide(both, StreamCommandSchema.parse({ ...command, ask }), TEST_POLICY);
        expect(decision).toMatchObject({ ok: false, refusal: { reason: "stale_report" } });
      }
    }
  });
});

describe.each(SIDES)("of the two rounds before the trunk, the %s", (side) => {
  const other = otherSideOf(side);
  const { purpose, effect, refusedAs } = OF_SIDE[side];

  it("pass first and leave the stream waiting for the other alone, which is asked nothing new", () => {
    const turn = toldBy(side, TEST_POLICY, both, passed);
    expect(turn.events).toStrictEqual([{ type: "GatesPassed", purpose }]);
    expect(effectsOfTurn(turn)).toEqual([]);
    expect(turn.after).toMatchObject({
      status: side === "checks" ? "proving" : "reverifying",
      head: HEAD,
      ask: numberOf(other, both),
    });
    expect(wantsPlace(turn.after, NOW)).toBe(side === "checks");
    expectStaleUnder(numberOf(side, both), turn.after);
  });

  it("pass last and send the stream on to the trunk with the same head", () => {
    const waiting = toldBy(other, TEST_POLICY, both, passed).after;
    const turn = toldBy(side, TEST_POLICY, waiting, passed);
    const ask = numberOf("unheld gates", both) + 1;
    expect(turn.after).toMatchObject({ status: "integrating", head: HEAD, ask });
    expect(turn.after).not.toHaveProperty("unheld");
    expect(turn.after).not.toHaveProperty("lastAsk");
    expect(effectsOfTurn(turn)).toStrictEqual([{ kind: "Integrate", head: HEAD, ask }]);
  });

  it("are asked again alone about a doubt, under a number of their own, and the other stays valid", () => {
    const turn = toldBy(side, TEST_POLICY, both, refusedByGate);
    const ask = numberOf("unheld gates", both) + 1;
    expect(turn.events).toStrictEqual([{ type: "GatesAskedAgain", purpose, ...REFUSAL }]);
    expect(effectsOfTurn(turn)).toStrictEqual([{ kind: effect, purpose, ask }]);
    const after = readBothRounds(turn.after);
    expect([numberOf(side, after), numberOf(other, after)]).toEqual([ask, numberOf(other, both)]);
    const [checksDoubts, unheldDoubts] = side === "checks" ? [[REFUSAL], []] : [[], [REFUSAL]];
    expect([after.doubts, after.unheld.doubts, after.awaits]).toEqual([checksDoubts, unheldDoubts, "checks"]);
    expectStaleUnder(numberOf(side, both), after);
    const otherPassed = toldBy(other, TEST_POLICY, after, passed).after;
    expect(otherPassed).toMatchObject({ ask, doubts: [REFUSAL] });
    const entered = toldBy(side, TEST_POLICY, otherPassed, passed);
    expect(effectsOfTurn(entered)).toStrictEqual([{ kind: "Integrate", head: HEAD, ask: ask + 1 }]);
  });

  it("are asked again alone about a doubt once the other passed, whose pass stands", () => {
    const waiting = toldBy(other, TEST_POLICY, both, passed).after;
    const turn = toldBy(side, TEST_POLICY, waiting, refusedByGate);
    const ask = numberOf("unheld gates", both) + 1;
    expect(effectsOfTurn(turn)).toStrictEqual([{ kind: effect, purpose, ask }]);
    expect(turn.after).toMatchObject({ status: waiting.status, ask, doubts: [REFUSAL] });
    expect(wantsPlace(turn.after, NOW)).toBe(side === "unheld gates");
    expect(toldBy(side, TEST_POLICY, turn.after, passed).after).toMatchObject({ status: "integrating" });
  });

  it("have their own doubts, which use up none of the other", () => {
    const doubtedByOther = toldBy(other, TEST_POLICY, both, refusedByGate).after;
    const again = toldBy(side, TEST_POLICY, doubtedByOther, refusedByGate);
    expect(again.events).toMatchObject([{ type: "GatesAskedAgain", purpose }]);
    expect(toldBy(side, TEST_POLICY, again.after, refusedByGate).events).toMatchObject([
      { type: "GatesFailed", purpose },
      { type: "StepRetryGranted", attempt: 2 },
    ]);
  });

  it("send the stream back once when they refuse, as one that they alone refused", () => {
    const refusedFirst = toldBy(side, TEST_POLICY, both, refusedAtOnceBy("tests"));
    const otherPassed = toldBy(other, TEST_POLICY, both, passed).after;
    const refusedLast = toldBy(side, TEST_POLICY, otherPassed, refusedAtOnceBy("tests"));
    const alone = told(TEST_POLICY, awaitingOnly(side), refusedAtOnceBy("tests"));
    expect(roundKeptBy(refusedFirst.after)).toHaveProperty("unheldBeside", both.unheld);
    expect(withoutNumbers(refusedLast.after)).toStrictEqual(withoutNumbers(alone.after));
    for (const turn of [refusedFirst, refusedLast]) {
      expect(turn.events).toStrictEqual(alone.events);
      expect(turn.events).toMatchObject([
        { type: "GatesFailed", purpose },
        { type: "StepRetryGranted", attempt: 2, feedback: { kind: refusedAs, ...REFUSAL } },
      ]);
      expect(withoutWordOfOtherRound(turn.after)).toStrictEqual(withoutWordOfOtherRound(alone.after));
      expect(askOf(turn.after)).toBe(numberOf("unheld gates", both));
      expect(effectsOfTurn(turn)).toEqual([]);
      for (const each of SIDES) expectStaleUnder(numberOf(each, both), turn.after);
      const running = told(TEST_POLICY, turn.after, start).after;
      for (const each of SIDES) expectStaleUnder(numberOf(each, both), running);
    }
  });

  it("end the tries of a stream, when they refuse, as one that they alone refused", () => {
    const limits = trying(1);
    const refused = toldBy(side, limits, awaitingBothRounds(limits), refusedAtOnceBy("tests"));
    const alone = told(limits, awaitingOnly(side, limits), refusedAtOnceBy("tests"));
    expect(refused.events).toStrictEqual(alone.events);
    const [parked, parkedAlone] = [refused.after, alone.after].map((state) =>
      state.status === "analyzing" ? told(limits, state, noAnalysis).after : state,
    );
    if (parked?.status !== "parked" || parkedAlone?.status !== "parked") throw new Error("It goes on.");
    expect({ ...parked, at: withoutWordOfOtherRound(parked.at) }).toStrictEqual({
      ...parkedAlone,
      at: withoutWordOfOtherRound(parkedAlone.at),
    });
    expect(withoutWordOfOtherRound(told(limits, parked, resume).after)).toStrictEqual(
      withoutWordOfOtherRound(told(limits, parkedAlone, resume).after),
    );
  });

  it.each([couldNotRun, worldFailed, cancel])(
    "park the stream on $type and are asked again, with the other",
    (stop) => {
      const doubted = toldBy(side, TEST_POLICY, both, refusedByGate).after;
      const parked = toldBy(side, TEST_POLICY, doubted, stop).after;
      expect(parked).toMatchObject({ status: "parked", at: { status: "reverifying", unheld: {} } });
      const turn = told(TEST_POLICY, parked, resume);
      const last = numberOf(side, doubted);
      expect(effectsOfTurn(turn)).toStrictEqual([
        { kind: "AwaitChecks", purpose: "integration", ask: last + 1 },
        { kind: "RunGates", purpose: "entry", ask: last + 2 },
      ]);
      const { doubts, unheld } = readBothRounds(turn.after);
      expect(side === "checks" ? doubts : unheld.doubts).toEqual([REFUSAL]);
      for (const each of SIDES) expectStaleUnder(numberOf(each, doubted), turn.after);
    },
  );

  it.each([couldNotRun, worldFailed, cancel])(
    "are alone asked again after $type once the other passed",
    (stop) => {
      const waiting = toldBy(other, TEST_POLICY, both, passed).after;
      const parked = toldBy(side, TEST_POLICY, waiting, stop).after;
      expect(parked).toMatchObject({ status: "parked", at: { status: waiting.status } });
      const turn = told(TEST_POLICY, parked, resume);
      const ask = numberOf("unheld gates", both) + 1;
      expect(turn.after).toMatchObject({ status: waiting.status, head: HEAD, ask });
      expect(effectsOfTurn(turn)).toStrictEqual([{ kind: effect, purpose, ask }]);
      expect(toldBy(side, TEST_POLICY, turn.after, passed).after).toMatchObject({ status: "integrating" });
    },
  );

  it("say why they could not run", () => {
    expect(toldBy(side, TEST_POLICY, both, couldNotRun).events).toMatchObject([
      { type: "GatesCouldNotRun", purpose, gate: "tests", detail: "It said nothing." },
      { type: "StreamParked", reason: "could_not_run" },
    ]);
  });
});

describe("a refusal by one of the two rounds before the trunk", () => {
  it("is the only one that counts when the other refuses too, whichever comes first", () => {
    for (const side of SIDES) {
      const turn = toldBy(side, TEST_POLICY, both, refusedAtOnceBy("tests"));
      const late = { ...refusedAtOnceBy("types"), ask: numberOf(otherSideOf(side), both) };
      const decision = decide(turn.after, StreamCommandSchema.parse(late), TEST_POLICY);
      expect(decision).toMatchObject({ ok: false, refusal: { reason: "stale_report", status: "ready" } });
      expect(turn.after).toMatchObject({ attempt: 2, feedback: REFUSAL });
    }
  });

  it("takes back the word of the owner and the rounds of review when it is of the unheld gates, and not of the checks", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
    const authorized = letIn(limits, NAMED_CHANGES.manifest);
    expect(told(limits, authorized, cancel).events).toEqual([]);
    const waiting = told(limits, authorized, rebasedAs(HEAD), passedHereWithEntryGatesNext).after;
    const byChecks = toldBy("checks", limits, waiting, refusedAtOnceBy("tests")).after;
    expect(byChecks).toMatchObject({ reviewRound: 0, letIn: { tier: "T2" } });
    const byUnheld = toldBy("unheld gates", limits, waiting, refusedAtOnceBy("tests")).after;
    expect(byUnheld).toMatchObject({ reviewRound: 0, letIn: undefined });
    expect(told(limits, readBothRounds(waiting), authorize).events).toEqual([]);
  });
});
