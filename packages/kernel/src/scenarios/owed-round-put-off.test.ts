import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import type { StreamEvent } from "../state/events.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  passedByShortMend,
  passedByWholeMend,
  refusedOverOneLine,
  reviewingShortMend,
  sealingShortMend,
} from "../testing/short-mends.ts";
import {
  approved,
  authorize,
  cancel,
  changed,
  checkingWholeChange,
  clashed,
  effectsOfTurn,
  gatesNext,
  NAMED_CHANGES,
  passed,
  passedHere,
  ran,
  rebasedAs,
  refusedByGate,
  rejected,
  resume,
  roundOwed,
  SEALED,
  sealedWithChecksNext,
  start,
  stoppedReview,
  told,
} from "../testing/telling.ts";
import { askOf, commitNumber } from "../testing/walk.ts";

const REBASED = commitNumber(9);
const ONLY_TEXT_ENTERS_BY_ITSELF = PolicySchema.parse({ ...TEST_POLICY, risk: { autonomy: "T0" } });
const MANY_TRIES = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 5 });
const mendedWhole = [start, ran, passed, sealedWithChecksNext, passed, changed()];

const typesOf = (events: readonly StreamEvent[]) => events.map(({ type }) => type);
const orderIntoTrunk = (head: string, state: StreamState) => ({
  kind: "Integrate",
  head,
  roundOwed: true,
  ask: askOf(state),
});

describe("the report that the gates of this machine passed on a short mend", () => {
  it("says so before the pass, which leaves the round owed and all else as without it", () => {
    const refused = told(TEST_POLICY, checkingWholeChange(), refusedOverOneLine).after;
    const mended = told(TEST_POLICY, refused, start, ran).after;
    const { events, after } = told(TEST_POLICY, mended, passedByShortMend);
    expect(events).toStrictEqual([
      { type: "MendWent", way: { kind: "short" } },
      { type: "GatesPassed", purpose: "step" },
    ]);
    const asWithoutIt = told(TEST_POLICY, mended, passed).after;
    expect(after).toStrictEqual({ ...asWithoutIt, owedRound: "put_off_at_next_seal" });
  });
});

describe("the seal after a mend that went the short way", () => {
  it("is followed by the assessment and the review, with no checks at the remote awaited", () => {
    const turn = told(TEST_POLICY, sealingShortMend(), sealedWithChecksNext);
    expect(turn.events).toEqual([{ type: "StepSealed", step: 0, commit: SEALED }]);
    expect(turn.after).toMatchObject({ status: "assessing", head: SEALED, owedRound: "owed" });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "AssessChange", head: SEALED, ask: askOf(turn.after) }]);
    expect(reviewingShortMend().status).toBe("reviewing");
  });

  it("is so too when the stream stopped before the commit and was taken up again", () => {
    const failed = { type: "ReportEffectFailure", ask: 0, why: "The disk is full." };
    const turn = told(TEST_POLICY, sealingShortMend(), failed, resume, sealedWithChecksNext);
    expect(typesOf(turn.events)).toEqual(["StepSealed"]);
  });

  it("is the only one: work that a review sends back has its whole round after its seal, and still owes one", () => {
    const again = told(TEST_POLICY, reviewingShortMend(), rejected, start, ran, passed, sealedWithChecksNext);
    expect(typesOf(again.events)).toEqual(["StepSealed", "ChecksAwaited"]);
    expect(again.after).toMatchObject({ status: "checking", oncePassed: "assessment", owedRound: "owed" });
    expect(effectsOfTurn(again)).toEqual([
      { kind: "AwaitChecks", purpose: "change", ask: askOf(again.after) },
    ]);
    const assessed = told(TEST_POLICY, again.after, passed);
    expect(assessed.after.status).toBe("assessing");
    const entering = told(TEST_POLICY, assessed.after, changed(), approved);
    expect(effectsOfTurn(entering)).toEqual([orderIntoTrunk(SEALED, entering.after)]);
  });

  it("may be of a short mend again, when that whole round is refused over few lines", () => {
    const again = told(TEST_POLICY, reviewingShortMend(), rejected, start, ran, passed, sealedWithChecksNext);
    const refused = told(TEST_POLICY, again.after, refusedOverOneLine);
    expect(typesOf(refused.events)).toEqual(["GatesFailed", "ShortMendOpened", "StepRetryGranted"]);
    const sealing = told(TEST_POLICY, refused.after, start, ran, passedByShortMend).after;
    expect(typesOf(told(TEST_POLICY, sealing, sealedWithChecksNext).events)).toEqual(["StepSealed"]);
  });

  it("is followed by the checks of the whole change when the mend went the whole way", () => {
    const refused = told(TEST_POLICY, checkingWholeChange(), refusedOverOneLine).after;
    const turn = told(TEST_POLICY, refused, start, ran, passedByWholeMend, sealedWithChecksNext);
    expect(typesOf(turn.events)).toEqual(["StepSealed", "ChecksAwaited"]);
    const entering = told(TEST_POLICY, turn.after, passed, changed(), approved);
    expect(entering.after).toMatchObject({ status: "integrating", owedRound: "none" });
    expect(effectsOfTurn(entering)).toEqual([
      { kind: "Integrate", head: SEALED, ask: askOf(entering.after) },
    ]);
  });
});

describe("the order into the trunk of a stream that owes its round", () => {
  const entering = told(TEST_POLICY, reviewingShortMend(), approved).after;

  const WAYS: readonly (readonly [string, StreamState, readonly object[], string])[] = [
    ["its review passed", reviewingShortMend(), [approved], SEALED],
    [
      "its review was cancelled and taken up",
      reviewingShortMend(),
      [cancel, stoppedReview, resume, approved],
      SEALED,
    ],
    [
      "it was cancelled at the trunk and taken up",
      entering,
      [{ ...cancel, integrationNotBegun: true }, resume],
      SEALED,
    ],
    ["it was rebased", entering, [rebasedAs(REBASED), passedHere, passed], REBASED],
    ["it clashed and was mended", entering, [clashed, ...mendedWhole, approved], SEALED],
    ["its last gates passed", entering, [gatesNext, passed], SEALED],
    ["the round passed", entering, [roundOwed, passed], SEALED],
    ["the round passed at its second try", entering, [roundOwed, refusedByGate, passed], SEALED],
  ];

  it.each(WAYS)("says that the round is owed once %s", (_what, from, commands, head) => {
    const turn = told(MANY_TRIES, from, ...commands);
    expect(effectsOfTurn(turn)).toEqual([orderIntoTrunk(head, turn.after)]);
  });

  it("says it once whoever answers for the work let the change in", () => {
    const above = told(ONLY_TEXT_ENTERS_BY_ITSELF, reviewingShortMend(ONLY_TEXT_ENTERS_BY_ITSELF), approved);
    expect(above.after).toMatchObject({ status: "parked", reason: "needs_authorization" });
    const turn = told(ONLY_TEXT_ENTERS_BY_ITSELF, above.after, authorize);
    expect(effectsOfTurn(turn)).toEqual([orderIntoTrunk(SEALED, turn.after)]);
  });

  it("says it once a change that needs no review was assessed", () => {
    const turn = told(TEST_POLICY, sealingShortMend(), sealedWithChecksNext, changed(NAMED_CHANGES.text));
    expect(effectsOfTurn(turn)).toEqual([orderIntoTrunk(SEALED, turn.after)]);
  });
});
