import { describe, expect, it } from "vitest";
import { decide } from "../../decide/decide.ts";
import { evolve } from "../../evolve/evolve.ts";
import { type ParkReason, ParkReasonSchema } from "../../plan/plan.ts";
import type { Policy } from "../../policy/policy.ts";
import { type StreamEvent, StreamEventSchema } from "../../state/events.ts";
import type { StreamState } from "../../state/state.ts";
import {
  GATE,
  IN_THE_WORK,
  ONE_ROUND,
  ONE_TRY,
  policyUnderCommit,
  RULE,
  rejectedNaming,
  withPartNamed,
} from "../../testing/naming-parts.ts";
import {
  costingMicroUsd,
  policyWithForecastOfOneDollar,
  SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD,
} from "../../testing/past-forecast.ts";
import {
  approved,
  cancel,
  effectsOfTurn,
  gaveUp,
  planned,
  rebasedAs,
  resume,
  resumeForNewVersion,
  reviewing,
  saidStop,
  start,
  told,
} from "../../testing/telling.ts";
import { apply, commitNumber } from "../../testing/walk.ts";

const STOPPED_UNDER = commitNumber(1);
const RUNS_NOW = commitNumber(2);
const RUNS_LATER = commitNumber(3);

const IN_THE_RULE = { kind: "boros", part: RULE } as const;
const TAKEN_UP = { type: "StreamResumed", newVersion: { borosCommit: RUNS_NOW, part: RULE } };
const NOT_WAITING_FOR_THIS = { ok: false, refusal: { reason: "unexpected_command", status: "parked" } };

const NAMES_THE_RULE = withPartNamed(gaveUp, RULE);

function stoppedUnder(limits: Policy, from: StreamState, ...reports: object[]): StreamState {
  return told(policyUnderCommit(limits, STOPPED_UNDER), from, ...reports).after;
}

const outOfAttempts = () => stoppedUnder(ONE_TRY, planned(ONE_TRY), start, NAMES_THE_RULE, saidStop);
const outOfRounds = () => stoppedUnder(ONE_ROUND, reviewing(ONE_ROUND), rejectedNaming(RULE));
const running = () => told(ONE_TRY, planned(ONE_TRY), start).after;

function parkedAs(said: object, from: StreamState = running()): StreamState {
  const park = { type: "StreamParked", reason: "attempts_exhausted", detail: "The gate rules failed." };
  return evolve(from, StreamEventSchema.parse({ ...park, ...said }));
}

function decidedForNewVersion(state: StreamState, limits: Policy = ONE_TRY) {
  return decide(state, resumeForNewVersion, policyUnderCommit(limits, RUNS_NOW));
}

describe("a stream that a part of boros stopped, once a new version of boros runs", () => {
  it.each([
    ["attempts_exhausted", ONE_TRY, outOfAttempts, { attempt: 1, reviewRound: 0 }],
    ["review_not_converging", ONE_ROUND, outOfRounds, { attempt: 1, reviewRound: 0 }],
  ])(
    "is taken up as its owner would take it up, and says the version and the part: %s",
    (reason, limits, stopped, fresh) => {
      const parked = stopped();
      expect(parked).toMatchObject({ status: "parked", reason, causeLiesIn: IN_THE_RULE });
      const now = policyUnderCommit(limits, RUNS_NOW);
      const turn = apply(parked, resumeForNewVersion, now);
      const byOwner = apply(parked, resume, now);
      expect(turn.events).toStrictEqual([TAKEN_UP]);
      expect(byOwner.events).toStrictEqual([{ type: "StreamResumed" }]);
      expect(turn.after).toMatchObject({ status: "ready", step: 0, ...fresh });
      expect(turn.after).toStrictEqual(byOwner.after);
      expect(effectsOfTurn(turn)).toStrictEqual(effectsOfTurn(byOwner));
    },
  );

  it("is repaired when its gates refused it on top of the trunk, as when its owner takes it up", () => {
    const onTop = told(ONE_ROUND, reviewing(ONE_ROUND), approved, rebasedAs(commitNumber(8))).after;
    expect(onTop.status).toBe("reverifying");
    const parked = parkedAs({ causeLiesIn: IN_THE_RULE, borosCommit: STOPPED_UNDER }, onTop);
    const turn = apply(parked, resumeForNewVersion, policyUnderCommit(ONE_ROUND, RUNS_NOW));
    expect(turn.events).toStrictEqual([{ ...TAKEN_UP, repair: true }]);
    expect(turn.after).toStrictEqual(apply(parked, resume, ONE_ROUND).after);
  });

  it("is taken up also past its forecast, as by its owner, and its analyst reads it before its next run", () => {
    const ofOneDollar = policyWithForecastOfOneDollar(
      { maxAttemptsPerStep: 1, replan: { times: 0 } },
      { diagnose: undefined },
    );
    const costly = costingMicroUsd(gaveUp, SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD);
    const parked = stoppedUnder(
      ofOneDollar,
      planned(ofOneDollar),
      start,
      withPartNamed(costly, RULE),
      saidStop,
    );
    expect(parked).toMatchObject({ reason: "attempts_exhausted", causeLiesIn: IN_THE_RULE });
    const now = policyUnderCommit(ofOneDollar, RUNS_NOW);
    const turn = apply(parked, resumeForNewVersion, now);
    expect(turn.events).toStrictEqual([TAKEN_UP]);
    expect(told(now, turn.after, start).after.status).toBe("analyzing");
  });

  it("is taken up also when nobody could say a path of the part: the paths are not asked here", () => {
    const parked = parkedAs({ causeLiesIn: { kind: "boros", part: GATE }, borosCommit: STOPPED_UNDER });
    expect(decidedForNewVersion(parked)).toStrictEqual({
      ok: true,
      value: [{ type: "StreamResumed", newVersion: { borosCommit: RUNS_NOW, part: GATE } }],
    });
  });
});

describe("a parked stream that a new version of boros does not take up", () => {
  const OTHER_REASONS = ParkReasonSchema.options.filter(
    (reason) => reason !== "attempts_exhausted" && reason !== "review_not_converging",
  );

  it.each<ParkReason>(OTHER_REASONS)("is one parked as %s, whatever cause its park says", (reason) => {
    const said = { causeLiesIn: IN_THE_RULE, borosCommit: STOPPED_UNDER };
    expect(decidedForNewVersion(parkedAs(said)).ok).toBe(true);
    const refusal = reason === "needs_authorization" ? reason : "unexpected_command";
    expect(decidedForNewVersion(parkedAs({ ...said, reason }))).toStrictEqual({
      ok: false,
      refusal: { reason: refusal, status: "parked" },
    });
  });

  it("is one that was cancelled after a part of boros stopped it, though its owner may take it up", () => {
    for (const [limits, parked] of [
      [ONE_TRY, outOfAttempts()],
      [ONE_ROUND, outOfRounds()],
    ] as const) {
      const cancelled = apply(parked, cancel, limits).after;
      expect(cancelled).toMatchObject({ status: "parked", reason: "cancelled" });
      expect(decidedForNewVersion(cancelled, limits)).toStrictEqual(NOT_WAITING_FOR_THIS);
      expect(decide(cancelled, resume, limits).ok).toBe(true);
    }
  });

  it("is one whose cause is in the work", () => {
    const parked = stoppedUnder(ONE_TRY, planned(ONE_TRY), start, gaveUp, saidStop);
    expect(parked).toMatchObject({ causeLiesIn: IN_THE_WORK, borosCommit: STOPPED_UNDER });
    expect(decidedForNewVersion(parked)).toStrictEqual(NOT_WAITING_FOR_THIS);
  });

  it("is one of an old log, whose park says no cause, and one whose park says no commit", () => {
    expect(decidedForNewVersion(parkedAs({}))).toStrictEqual(NOT_WAITING_FOR_THIS);
    expect(decidedForNewVersion(parkedAs({ borosCommit: STOPPED_UNDER }))).toStrictEqual(
      NOT_WAITING_FOR_THIS,
    );
    expect(decidedForNewVersion(parkedAs({ causeLiesIn: IN_THE_RULE }))).toStrictEqual(NOT_WAITING_FOR_THIS);
  });

  it("is one that stopped under the commit that runs now", () => {
    const now = policyUnderCommit(ONE_TRY, STOPPED_UNDER);
    expect(decide(outOfAttempts(), resumeForNewVersion, now)).toStrictEqual(NOT_WAITING_FOR_THIS);
  });

  it("is any while the commit that runs now is not known", () => {
    for (const limits of [ONE_TRY, policyUnderCommit(ONE_TRY, undefined)]) {
      expect(decide(outOfAttempts(), resumeForNewVersion, limits)).toStrictEqual(NOT_WAITING_FOR_THIS);
      expect(decide(parkedAs({ causeLiesIn: IN_THE_RULE }), resumeForNewVersion, limits)).toStrictEqual(
        NOT_WAITING_FOR_THIS,
      );
    }
  });
});

describe("a stream that is not parked", () => {
  it("is not taken up because a new version runs", () => {
    for (const state of [planned(ONE_TRY), running()]) {
      expect(decidedForNewVersion(state)).toStrictEqual({
        ok: false,
        refusal: { reason: "unexpected_command", status: state.status },
      });
    }
  });
});

describe("a stream that stops again for the same part under the version that took it up", () => {
  const now = policyUnderCommit(ONE_TRY, RUNS_NOW);
  const versionsOf = (events: readonly StreamEvent[]) =>
    events.map((event) => event.type === "StreamResumed" && event.newVersion?.borosCommit);

  it("stays stopped under that version, and is taken up once more under the next one", () => {
    const again = told(now, outOfAttempts(), resumeForNewVersion, start, NAMES_THE_RULE, saidStop).after;
    expect(again).toMatchObject({ causeLiesIn: IN_THE_RULE, borosCommit: RUNS_NOW });
    expect(decide(again, resumeForNewVersion, now)).toStrictEqual(NOT_WAITING_FOR_THIS);
    const later = apply(again, resumeForNewVersion, policyUnderCommit(ONE_TRY, RUNS_LATER));
    expect(versionsOf(later.events)).toEqual([RUNS_LATER]);
  });

  it("stays stopped under that version also when its owner took it up or cancelled it in between", () => {
    const again = told(now, outOfAttempts(), resumeForNewVersion, start, NAMES_THE_RULE, saidStop).after;
    for (const orders of [[resume], [cancel, resume]]) {
      const stopped = told(now, again, ...orders, start, NAMES_THE_RULE, saidStop).after;
      expect(stopped).toMatchObject({ status: "parked", causeLiesIn: IN_THE_RULE });
      expect(decide(stopped, resumeForNewVersion, now)).toStrictEqual(NOT_WAITING_FOR_THIS);
    }
  });
});
