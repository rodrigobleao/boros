import { describe, expect, it } from "vitest";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  approved,
  cancel,
  effectsOfTurn,
  ONE_STEP,
  passed,
  planned,
  ran,
  reviewing,
  SEALED,
  sealed,
  start,
  stoppedPlan,
  stoppedReview,
  stoppedRun,
  told,
} from "../testing/telling.ts";
import { apply, askOf } from "../testing/walk.ts";
import { decide } from "./decide.ts";
import { ABSENT } from "./state.ts";

describe("a stream that is cancelled", () => {
  it("is parked at once, saying who wanted it so, when no agent is at work for it", () => {
    const before = [
      planned(),
      told(TEST_POLICY, planned(), start, ran).after,
      told(TEST_POLICY, planned(), start, ran, passed).after,
      told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran, passed, sealed).after,
    ];
    expect(before.map((state) => state.status)).toEqual(["ready", "verifying", "sealing", "assessing"]);
    for (const state of before) {
      const turn = apply(state, { type: "CancelStream", why: "The feature was dropped." }, TEST_POLICY);
      expect(turn.events).toEqual([
        { type: "StreamParked", reason: "cancelled", detail: "The feature was dropped." },
      ]);
      expect(turn.after).toMatchObject({ status: "parked", reason: "cancelled", at: state });
      expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
    }
  });

  it("is told to stop while an agent works for it, and waits for the last word of that work", () => {
    const opened = apply(ABSENT, { type: "OpenStream", intent: "a request" }, TEST_POLICY).after;
    const atWork = [
      told(TEST_POLICY, opened, start).after,
      told(TEST_POLICY, planned(), start).after,
      reviewing(),
    ];
    expect(atWork.map((state) => state.status)).toEqual(["planning", "running", "reviewing"]);
    for (const state of atWork) {
      const turn = apply(state, { type: "CancelStream", why: "The feature was dropped." }, TEST_POLICY);
      expect(turn.events).toEqual([{ type: "StreamStopping", why: "The feature was dropped." }]);
      expect(turn.after).toEqual({
        status: "stopping",
        why: "The feature was dropped.",
        at: state,
        ask: askOf(state),
      });
      // Nothing is announced yet: the stream is not over until the work said its last word.
      expect(effectsOfTurn(turn)).toEqual([]);
    }
  });

  it("is parked by the last word of the work, whatever it says, with what the work consumed and its session", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    const stopping = apply(
      running,
      { type: "CancelStream", why: "The feature was dropped." },
      TEST_POLICY,
    ).after;
    for (const word of [stoppedRun, { ...ran, usage: stoppedRun.usage, session: "stopped-session" }]) {
      const turn = told(TEST_POLICY, stopping, word);
      expect(turn.events).toEqual([
        { type: "WorkStopped", usage: stoppedRun.usage, session: "stopped-session" },
        { type: "StreamParked", reason: "cancelled", detail: "The feature was dropped." },
      ]);
      expect(turn.after).toMatchObject({
        status: "parked",
        reason: "cancelled",
        at: { status: "running", spentMicroUsd: stoppedRun.usage.costMicroUsd, session: "stopped-session" },
      });
      expect(effectsOfTurn(turn)).toEqual([{ kind: "Announce", ending: "parked" }]);
    }
  });

  it("is parked all the same when the work could not even say its last word", () => {
    const stopping = apply(reviewing(), cancel, TEST_POLICY).after;
    const turn = told(TEST_POLICY, stopping, {
      type: "ReportEffectFailure",
      ask: 0,
      why: "the process is gone",
    });
    expect(turn.events).toEqual([
      { type: "StreamParked", reason: "cancelled", detail: "The stream was cancelled." },
    ]);
    expect(turn.after).toMatchObject({ status: "parked", at: { status: "reviewing" } });
  });

  it("takes the last word once, of the work it waits for and of no other, and no report after that", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    const stopping = apply(running, cancel, TEST_POLICY).after;
    for (const other of [passed, sealed, stoppedReview, stoppedPlan]) {
      expect(decide(stopping, addressed(stopping, other), TEST_POLICY)).toMatchObject({
        ok: false,
        refusal: { reason: "stale_report" },
      });
    }
    const word = addressed(stopping, stoppedRun);
    const parked = apply(stopping, word, TEST_POLICY).after;
    expect(decide(parked, word, TEST_POLICY)).toMatchObject({
      ok: false,
      refusal: { reason: "stale_report" },
    });
  });

  it("is not stopped while it enters the trunk: by then it is too late to say no", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    expect(integrating.status).toBe("integrating");
    expect(decide(integrating, cancel, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "too_late", status: "integrating" },
    });
  });

  it("is not stopped twice, and a stream that is over or was never asked for is not stopped at all", () => {
    const parked = apply(planned(), cancel, TEST_POLICY).after;
    const stopping = apply(told(TEST_POLICY, planned(), start).after, cancel, TEST_POLICY).after;
    const merged = told(TEST_POLICY, reviewing(), approved, {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "merged", commit: SEALED },
    }).after;
    expect(merged.status).toBe("merged");
    for (const state of [parked, stopping, merged, ABSENT]) {
      expect(decide(state, cancel, TEST_POLICY)).toMatchObject({
        ok: false,
        refusal: { reason: "unexpected_command" },
      });
    }
  });
});
