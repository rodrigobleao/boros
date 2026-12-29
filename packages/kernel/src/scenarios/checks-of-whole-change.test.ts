import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { isInFlight, isUnfinished, type StreamState, wantsPlace } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  cancel,
  changed,
  checkingWholeChange,
  effectsOfTurn,
  ONE_STEP,
  passed,
  passedHere,
  planned,
  ran,
  refusedByGate,
  rejected,
  resume,
  SEALED,
  sealed,
  sealedWithChecksNext,
  start,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { askOf, commitNumber, instantAt } from "../testing/walk.ts";

const REFUSAL = { gate: "tests", detail: "1 failed" };
const sealing = (limits: Policy = TEST_POLICY): StreamState =>
  told(limits, planned(limits, ONE_STEP), start, ran, passed).after;

describe("the report of a seal", () => {
  it("may say that the checks of the whole change are next, and never that they are not", () => {
    const report = { type: "ReportSeal", ask: 1, commit: SEALED };
    expect(StreamCommandSchema.parse({ ...report, checksNext: true })).toEqual({
      ...report,
      checksNext: true,
    });
    expect(StreamCommandSchema.safeParse({ ...report, checksNext: false }).success).toBe(false);
  });

  it("sends the last step to the checks of the whole change when it says that they are next", () => {
    const before = sealing();
    const turn = told(TEST_POLICY, before, sealedWithChecksNext);
    expect(turn.events).toEqual([
      { type: "StepSealed", step: 0, commit: SEALED },
      { type: "ChecksAwaited", purpose: "change" },
    ]);
    expect(turn.after).toMatchObject({ status: "checking", head: SEALED, doubts: [], allSealed: true });
    expect(turn.after).not.toHaveProperty("awaits");
    expect(askOf(turn.after)).toBeGreaterThan(askOf(before));
    expect(effectsOfTurn(turn)).toEqual([{ kind: "AwaitChecks", purpose: "change", ask: askOf(turn.after) }]);
  });

  it("sends the last step to its assessment when it says nothing of them", () => {
    const turn = told(TEST_POLICY, sealing(), sealed);
    expect(turn.events).toEqual([{ type: "StepSealed", step: 0, commit: SEALED }]);
    expect(turn.after).toMatchObject({ status: "assessing", head: SEALED });
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AssessChange", head: SEALED }]);
  });

  it("changes nothing for a step that is not the last by saying that they are next", () => {
    const first = told(TEST_POLICY, planned(TEST_POLICY, TWO_STEPS), start, ran, passed).after;
    const said = told(TEST_POLICY, first, sealedWithChecksNext);
    expect(said.events).toEqual([{ type: "StepSealed", step: 0, commit: SEALED }]);
    expect(said.after).toEqual(told(TEST_POLICY, first, sealed).after);
    expect(said.after).toMatchObject({ status: "ready", step: 1 });
  });

  it("asks for the checks of the whole change again when the step answers a review", () => {
    const reviewing = told(TEST_POLICY, checkingWholeChange(), passed, changed()).after;
    expect(reviewing.status).toBe("reviewing");
    const turn = told(TEST_POLICY, reviewing, rejected, start, ran, passed, sealedWithChecksNext);
    expect(turn.after).toMatchObject({ status: "checking", head: SEALED });
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AwaitChecks", purpose: "change" }]);
  });
});

describe("a stream that waits for the checks of its whole change", () => {
  const checking = checkingWholeChange();

  it("is in flight and unfinished, and holds no place of the policy", () => {
    expect([isInFlight(checking), isUnfinished(checking)]).toEqual([true, true]);
    expect(wantsPlace(checking, instantAt(0))).toBe(false);
  });

  it("is parked at once by a cancel, and asks for the same checks when it is taken up again", () => {
    const cancelled = told(TEST_POLICY, checking, cancel);
    expect(cancelled.after).toMatchObject({ status: "parked", reason: "cancelled", at: checking });
    const turn = told(TEST_POLICY, cancelled.after, resume);
    expect(turn.events).toEqual([{ type: "StreamResumed" }]);
    expect(turn.after).toEqual({ ...checking, ask: askOf(checking) + 1 });
    expect(effectsOfTurn(turn)).toEqual([
      { kind: "AwaitChecks", purpose: "change", ask: askOf(checking) + 1 },
    ]);
  });

  it("hears no word that the gates of this machine passed", () => {
    expect(decide(checking, addressed(checking, passedHere), TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "stale_report", status: "checking" },
    });
  });

  it("is assessed once they pass, at the commit that was sealed", () => {
    const judged = { commit: commitNumber(4), gates: ["types"], remote: true };
    const turn = told(TEST_POLICY, checking, {
      type: "ReportGates",
      ask: 0,
      outcome: { kind: "passed", ...judged },
    });
    expect(turn.events).toEqual([{ type: "GatesPassed", purpose: "change", ...judged }]);
    expect(turn.after).toMatchObject({ status: "assessing", head: SEALED, flaked: undefined });
    expect(turn.after).not.toHaveProperty("doubts");
    expect(effectsOfTurn(turn)).toEqual([{ kind: "AssessChange", head: SEALED, ask: askOf(checking) + 1 }]);
  });

  it("asks only for the checks again after a refusal that is not certain, and tells the reviewer of one that did not repeat", () => {
    const again = told(TEST_POLICY, checking, refusedByGate);
    expect(again.events).toEqual([{ type: "GatesAskedAgain", purpose: "change", ...REFUSAL }]);
    expect(again.after).toEqual({ ...checking, doubts: [REFUSAL], ask: askOf(checking) + 1 });
    expect(effectsOfTurn(again)).toEqual([
      { kind: "AwaitChecks", purpose: "change", ask: askOf(checking) + 1 },
    ]);
    const review = told(TEST_POLICY, again.after, passed, changed());
    expect(review.after).toMatchObject({ status: "reviewing", flaked: REFUSAL });
    expect(effectsOfTurn(review)).toMatchObject([{ kind: "ReviewChange", flaked: REFUSAL }]);
  });

  it("keeps the refusal of a step that did not repeat when its own checks pass at once", () => {
    const doubted = told(
      TEST_POLICY,
      planned(TEST_POLICY, ONE_STEP),
      start,
      ran,
      refusedByGate,
      passed,
      sealedWithChecksNext,
    ).after;
    expect(told(TEST_POLICY, doubted, passed).after).toMatchObject({
      status: "assessing",
      flaked: REFUSAL,
    });
  });

  it("asks for them again as many times as the policy says, and no more", () => {
    const twice = PolicySchema.parse({ ...TEST_POLICY, gates: { rerunsOnFailure: 2 } });
    const second = told(twice, checkingWholeChange(twice), refusedByGate, refusedByGate);
    expect(second.after).toMatchObject({ status: "checking", doubts: [REFUSAL, REFUSAL] });
    const third = told(twice, second.after, refusedByGate);
    expect(third.events[0]).toEqual({ type: "GatesFailed", purpose: "change", ...REFUSAL });
  });

  it("is parked when they could not run, and asks for the same ones when it is taken up again", () => {
    const said = { gate: "rules", detail: "The machine of the forge was lost." };
    const doubted = told(TEST_POLICY, checking, refusedByGate).after;
    const parked = told(TEST_POLICY, doubted, {
      type: "ReportGates",
      ask: 0,
      outcome: { kind: "could_not_run", ...said },
    });
    expect(parked.events).toEqual([
      { type: "GatesCouldNotRun", purpose: "change", ...said },
      {
        type: "StreamParked",
        reason: "could_not_run",
        detail: "The gate rules could not run: The machine of the forge was lost.",
      },
    ]);
    expect(parked.after).toMatchObject({ status: "parked", at: doubted });
    const turn = told(TEST_POLICY, parked.after, resume);
    expect(turn.after).toEqual({ ...doubted, ask: askOf(doubted) + 1 });
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "AwaitChecks", purpose: "change" }]);
  });
});

describe("a log that says something of the checks of the whole change", () => {
  const RECORDED = [
    { type: "ChecksAwaited", purpose: "change" },
    { type: "GatesPassed", purpose: "change" },
    { type: "GatesFailed", purpose: "change", ...REFUSAL },
    { type: "GatesAskedAgain", purpose: "change", ...REFUSAL },
    { type: "GatesCouldNotRun", purpose: "change", ...REFUSAL },
  ] as const;

  it.each(RECORDED)(
    "is inconsistent where $type comes while a step or a rebased stream is judged",
    (event) => {
      const verifying = told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran).after;
      expect(evolve(verifying, event)).toEqual({
        status: "inconsistent",
        event: event.type,
        previous: "verifying",
      });
    },
  );

  it.each(["step", "integration"] as const)(
    "is inconsistent where a round of gates for the %s ends while the whole change is judged",
    (purpose) => {
      expect(evolve(checkingWholeChange(), { type: "GatesPassed", purpose })).toEqual({
        status: "inconsistent",
        event: "GatesPassed",
        previous: "checking",
      });
    },
  );
});
