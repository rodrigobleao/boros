import { describe, expect, it } from "vitest";
import { effectsAfter } from "../effects/effects.ts";
import { evolve } from "../evolve/evolve.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { isUnfinished, wantsPlace } from "../state/state.ts";
import { NO_REPLAN_POLICY, TEST_POLICY } from "../testing/arbitraries.ts";
import {
  passedByShortMend,
  refusedOverOneLine,
  reviewingShortMend,
  sealingShortMend,
} from "../testing/short-mends.ts";
import {
  approved,
  authorize,
  cancel,
  checkingWholeChange,
  effectsOfTurn,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  ran,
  rebasedAs,
  refusedAtOnceBy,
  refusedByGate,
  resume,
  roundOwed,
  SEALED,
  saidStop,
  sealed,
  sealedWithChecksNext,
  start,
  told,
} from "../testing/telling.ts";
import { askOf, commitNumber, instantAt } from "../testing/walk.ts";

const REBASED = commitNumber(9);
const ONLY_TEXT_ENTERS_BY_ITSELF = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
const MANY_TRIES = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 5 });
const typesOf = (events: readonly StreamEvent[]) => events.map(({ type }) => type);
const waitingForRoundOwed = (limits: Policy = TEST_POLICY) =>
  told(limits, reviewingShortMend(limits), approved, roundOwed).after;

describe("a stream that is told at the trunk that its round is owed", () => {
  const entering = told(TEST_POLICY, reviewingShortMend(), approved).after;
  const waiting = waitingForRoundOwed();

  it("waits for the checks at the remote of its whole change, under a new number", () => {
    const turn = told(TEST_POLICY, entering, roundOwed);
    expect(turn.events).toEqual([{ type: "OwedRoundAwaited" }]);
    expect(turn.after).toMatchObject({ status: "checking", head: SEALED, oncePassed: "trunk", doubts: [] });
    expect(askOf(turn.after)).toBe(askOf(entering) + 1);
    expect(effectsOfTurn(turn)).toEqual([
      { kind: "AwaitChecks", purpose: "change", roundOwed: true, ask: askOf(turn.after) },
    ]);
  });

  it("holds no place, and can be ended and taken up again to the same round", () => {
    expect(isUnfinished(waiting)).toBe(true);
    expect(wantsPlace(waiting, instantAt(0))).toBe(false);
    const cancelled = told(TEST_POLICY, waiting, cancel);
    expect(cancelled.after).toMatchObject({ status: "parked", reason: "cancelled" });
    const turn = told(TEST_POLICY, cancelled.after, resume);
    expect(turn.after).toEqual({ ...waiting, ask: askOf(waiting) + 1 });
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AwaitChecks", purpose: "change", roundOwed: true }]);
  });

  it("goes back to the trunk when the round passes, to no other assessment or review", () => {
    const turn = told(TEST_POLICY, waiting, passed);
    expect(turn.events).toEqual([{ type: "GatesPassed", purpose: "change" }]);
    expect(turn.after).toMatchObject({ status: "integrating", head: SEALED, reviewRound: 1 });
    expect(turn.after).not.toHaveProperty("oncePassed");
  });

  it("asks for the same round again when a refusal does not count yet, and says nothing of a mend", () => {
    const turn = told(TEST_POLICY, waiting, refusedByGate);
    expect(typesOf(turn.events)).toEqual(["GatesAskedAgain"]);
    expect(turn.after).toMatchObject({ status: "checking", oncePassed: "trunk" });
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AwaitChecks", purpose: "change", roundOwed: true }]);
  });

  it.each([
    ["over few lines", MANY_TRIES, refusedOverOneLine],
    ["by a check that tells no lines", MANY_TRIES, refusedAtOnceBy("static")],
    [
      "with the short way turned off since",
      PolicySchema.parse({ ...MANY_TRIES, gates: { ...TEST_POLICY.gates, shortMendLines: 0 } }),
      refusedOverOneLine,
    ],
  ])(
    "has the next run told as of a whole change when it is refused %s, and its mend goes the whole way",
    (_what, limits, refusal) => {
      const { events, after } = told(limits, waiting, refusal);
      expect(events).toMatchObject([
        { type: "GatesFailed", purpose: "change" },
        { type: "MendWent", way: { kind: "whole", why: { kind: "round_owed" } } },
        { type: "StepRetryGranted", feedback: { kind: "change_refused" } },
      ]);
      expect(events).toHaveLength(3);
      expect(after).toMatchObject({ status: "ready", openMend: undefined, owedRound: "owed" });
      const sealedAgain = told(limits, after, start, ran, passedByShortMend, sealedWithChecksNext);
      expect(typesOf(sealedAgain.events)).toEqual(["StepSealed", "ChecksAwaited"]);
    },
  );

  it("has what comes of that refusal read anew, with no word of the owner carried over", () => {
    const above = told(ONLY_TEXT_ENTERS_BY_ITSELF, reviewingShortMend(ONLY_TEXT_ENTERS_BY_ITSELF), approved);
    const paying = told(ONLY_TEXT_ENTERS_BY_ITSELF, above.after, authorize, roundOwed).after;
    expect(paying).toMatchObject({ status: "checking", reviewRound: 1, letIn: { head: SEALED } });
    const refused = told(ONLY_TEXT_ENTERS_BY_ITSELF, paying, refusedOverOneLine).after;
    expect(refused).toMatchObject({ reviewRound: 0, letIn: undefined });
  });

  it("goes back to a run when it stopped with no try left and is taken up again", () => {
    const once = PolicySchema.parse({ ...NO_REPLAN_POLICY, maxAttemptsPerStep: 2 });
    const parked = told(once, waitingForRoundOwed(once), refusedOverOneLine, saidStop).after;
    expect(parked).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      at: { status: "checking" },
    });
    const taken = told(once, parked, resume).after;
    expect(taken).toMatchObject({ status: "ready", owedRound: "owed", feedback: { kind: "change_refused" } });
  });

  it("is parked when the round could not run, and asks for it again when it is taken up", () => {
    const outcome = { kind: "could_not_run", gate: "rules", detail: "The machine was lost." };
    const parked = told(TEST_POLICY, waiting, { type: "ReportGates", ask: 0, outcome });
    expect(parked.after).toMatchObject({ status: "parked", reason: "could_not_run" });
    expect(effectsOfTurn(told(TEST_POLICY, parked.after, resume))).toMatchObject([
      { kind: "AwaitChecks", purpose: "change", roundOwed: true },
    ]);
  });
});

describe("a stream that owes its round and was put on a newer trunk", () => {
  const rebased = told(TEST_POLICY, reviewingShortMend(), approved, rebasedAs(REBASED)).after;

  it("has no gate that nothing holds begin beside the checks at the remote", () => {
    const turn = told(TEST_POLICY, rebased, passedHereWithEntryGatesNext);
    expect(turn.events).toEqual([{ type: "ChecksAwaited", purpose: "integration" }]);
    expect(effectsOfTurn(turn).map(({ kind }) => kind)).toEqual(["AwaitChecks"]);
  });

  it("has its mend go the whole way when the remote refuses it there", () => {
    const { events } = told(MANY_TRIES, rebased, passedHere, refusedOverOneLine);
    expect(events).toMatchObject([
      { type: "GatesFailed", purpose: "integration" },
      { type: "MendWent", way: { kind: "whole", why: { kind: "round_owed" } } },
      { type: "StepRetryGranted", feedback: { kind: "broken_after_rebase" } },
    ]);
  });

  it("says nothing of a mend when the gates of this machine refuse it there", () => {
    const { events } = told(MANY_TRIES, rebased, refusedAtOnceBy("types"));
    expect(typesOf(events)).toEqual(["GatesFailed", "StepRetryGranted"]);
  });
});

describe("a log written before a round could be owed", () => {
  const older = (...events: object[]) => events.map((event) => StreamEventSchema.parse(event));

  it("owes nothing, whatever its mends were, and its order into the trunk says nothing of one", () => {
    const refused = told(TEST_POLICY, checkingWholeChange(), refusedOverOneLine).after;
    const mended = told(TEST_POLICY, refused, start, ran).after;
    const events = older(
      { type: "GatesPassed", purpose: "step" },
      { type: "StepSealed", step: 0, commit: SEALED },
      { type: "ChecksAwaited", purpose: "change" },
      { type: "GatesPassed", purpose: "change" },
      { type: "ChangeAssessed", head: SEALED, tier: "T0", because: "Text.", files: 1, lines: 1 },
    );
    const { state, effects } = effectsAfter(mended, events);
    expect(state).toMatchObject({ status: "integrating", owedRound: "none" });
    expect(effects).toEqual([{ kind: "Integrate", head: SEALED, ask: askOf(state) }]);
  });

  it("makes no sense when it awaits an owed round where the trunk was not asked", () => {
    expect(evolve(waitingForRoundOwed(), { type: "OwedRoundAwaited" })).toEqual({
      status: "inconsistent",
      event: "OwedRoundAwaited",
      previous: "checking",
    });
  });
});

describe("a stream of a project that names no checks", () => {
  it("goes to its review after a short mend, as after any", () => {
    const turn = told(TEST_POLICY, sealingShortMend(), sealed);
    expect(typesOf(turn.events)).toEqual(["StepSealed"]);
    expect(turn.after.status).toBe("assessing");
  });
});
