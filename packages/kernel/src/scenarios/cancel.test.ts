import { describe, expect, it } from "vitest";
import { decide } from "../decide/decide.ts";
import { evolve } from "../evolve/evolve.ts";
import { revisitAt } from "../scheduling/revisit.ts";
import { InstantSchema } from "../shared/instant.ts";
import { StreamCommandSchema } from "../state/commands.ts";
import { ABSENT } from "../state/state.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  approved,
  authorize,
  cancel,
  effectsOfTurn,
  noVerdict,
  ONE_STEP,
  passed,
  planned,
  ran,
  resume,
  reviewing,
  SEALED,
  sealed,
  start,
  stoppedPlan,
  stoppedReview,
  stoppedRun,
  told,
} from "../testing/telling.ts";
import { apply, askOf, CHANGES } from "../testing/walk.ts";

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

  it("is parked at once when its integration has not begun, and asks for it again when it is taken up", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    const notBegun = { type: "CancelStream", why: "The feature was dropped.", integrationNotBegun: true };
    const turn = told(TEST_POLICY, integrating, notBegun);
    expect(turn.events).toEqual([
      { type: "StreamParked", reason: "cancelled", detail: "The feature was dropped." },
    ]);
    expect(turn.after).toMatchObject({ status: "parked", at: { status: "integrating" } });
    const takenUp = told(TEST_POLICY, turn.after, resume);
    expect(takenUp.after.status).toBe("integrating");
    expect(effectsOfTurn(takenUp)).toMatchObject([{ kind: "Integrate", ask: askOf(integrating) + 1 }]);
    expect(StreamCommandSchema.safeParse({ ...notBegun, integrationNotBegun: false }).success).toBe(false);
  });

  it("is not stopped while it enters the trunk: by then it is too late to say no", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    expect(integrating.status).toBe("integrating");
    expect(decide(integrating, cancel, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "too_late", status: "integrating" },
    });
  });

  it("is not stopped twice, and a stream that ended or was never asked for is not stopped at all", () => {
    const stopping = apply(told(TEST_POLICY, planned(), start).after, cancel, TEST_POLICY).after;
    const merged = told(TEST_POLICY, reviewing(), approved, {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "merged", commit: SEALED },
    }).after;
    expect(merged.status).toBe("merged");
    for (const state of [stopping, merged, ABSENT]) {
      expect(decide(state, cancel, TEST_POLICY)).toMatchObject({
        ok: false,
        refusal: { reason: "unexpected_command" },
      });
    }
  });
});

describe("a parked stream that is cancelled", () => {
  const dropped = { type: "CancelStream", why: "The feature was dropped." } as const;
  const failure = { type: "ReportEffectFailure", ask: 0, why: "the adapter failed" } as const;
  const failed = told(TEST_POLICY, planned(), start, failure).after;
  const [, , , secret] = CHANGES;
  const waiting = told(TEST_POLICY, reviewing(TEST_POLICY, secret), approved).after;

  it("stays where it was, cancelled, and boros never takes it up again by itself", () => {
    expect(failed).toMatchObject({ status: "parked", reason: "effect_failed", at: { status: "running" } });
    const turn = apply(failed, dropped, TEST_POLICY);
    expect(turn.events).toEqual([
      { type: "StreamParked", reason: "cancelled", detail: "The feature was dropped." },
    ]);
    if (failed.status !== "parked") throw new Error("The stream is not parked.");
    expect(turn.after).toEqual({
      status: "parked",
      reason: "cancelled",
      detail: "The feature was dropped.",
      at: failed.at,
      cancelledFrom: "effect_failed",
    });
    // Its end was announced when it was parked, and is not announced again.
    expect(effectsOfTurn(turn)).toEqual([]);
    const stopped = { reason: "cancelled", at: InstantSchema.parse(0), revisits: 0 } as const;
    expect(revisitAt({ ...stopped, reason: "effect_failed" }, TEST_POLICY)).toBeDefined();
    expect(revisitAt(stopped, TEST_POLICY)).toBeUndefined();
  });

  it("is taken up again by its owner from where it was, as one cancelled while at work", () => {
    const turn = apply(apply(failed, dropped, TEST_POLICY).after, resume, TEST_POLICY);
    expect(turn.events).toEqual([{ type: "StreamResumed" }]);
    expect(turn.after).toMatchObject({ status: "ready", step: 0, interrupted: true });
  });

  it("is taken up again as it would have been without the cancel, with every try anew", () => {
    let refused = reviewing();
    while (refused.status === "reviewing") refused = told(TEST_POLICY, refused, noVerdict).after;
    expect(refused).toMatchObject({ status: "parked", reason: "review_failed" });
    const given = apply(refused, dropped, TEST_POLICY).after;
    const direct = apply(refused, resume, TEST_POLICY).after;
    expect(apply(given, resume, TEST_POLICY).after).toStrictEqual(direct);
    expect(direct).toMatchObject({ status: "reviewing", failures: 0 });
  });

  it("is read from a log as inconsistent when it stopped for a failure and is parked again for another", () => {
    expect(evolve(failed, { type: "StreamParked", reason: "effect_failed", detail: "again" })).toEqual({
      status: "inconsistent",
      event: "StreamParked",
      previous: "parked",
    });
  });

  it("is cancelled again with nothing changed and nothing announced, and keeps the first words", () => {
    const cancelledOnce = apply(failed, dropped, TEST_POLICY).after;
    for (const again of [cancel, dropped]) {
      const turn = apply(cancelledOnce, again, TEST_POLICY);
      expect(decide(cancelledOnce, again, TEST_POLICY)).toEqual({ ok: true, value: [] });
      expect(turn.after).toStrictEqual(cancelledOnce);
      expect(effectsOfTurn(turn)).toEqual([]);
    }
  });

  it("still needs an authorization when it waited for one: resume does not let it in, and nothing authorizes it", () => {
    expect(waiting).toMatchObject({ status: "parked", reason: "needs_authorization" });
    const given = apply(waiting, cancel, TEST_POLICY).after;
    expect(given).toMatchObject({
      status: "parked",
      reason: "cancelled",
      detail: "The stream was cancelled.",
    });
    expect(decide(given, resume, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "needs_authorization", status: "parked" },
    });
    expect(decide(given, authorize, TEST_POLICY)).toEqual({
      ok: false,
      refusal: { reason: "unexpected_command", status: "parked" },
    });
    expect(evolve(given, { type: "StreamResumed" })).toMatchObject({ status: "inconsistent" });
  });
});
