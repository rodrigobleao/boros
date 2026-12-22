import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  approved,
  cancel,
  cancelled,
  changed,
  effectsOfTurn,
  gaveUp,
  noVerdict,
  ONE_STEP,
  passed,
  planned,
  ran,
  refusedForGood,
  rejected,
  resume,
  reviewing,
  SEALED,
  sealed,
  start,
  stoppedRun,
  told,
} from "../testing/telling.ts";
import { apply, askOf, commitNumber, FINDING } from "../testing/walk.ts";
import { decide } from "./decide.ts";
import { NO_USAGE } from "./run.ts";
import { ABSENT } from "./state.ts";

describe("a stream that is taken up again", () => {
  const once = PolicySchema.parse({ ...TEST_POLICY, maxAttemptsPerStep: 1 });

  it("goes on from the work of a run that was stopped midway, with the attempts it had left", () => {
    const second = told(TEST_POLICY, planned(), start, gaveUp, start).after;
    expect(second).toMatchObject({ status: "running", attempt: 2 });
    const turn = told(TEST_POLICY, second, cancel, stoppedRun, resume);
    expect(turn.events).toEqual([{ type: "StreamResumed" }]);
    expect(turn.after).toMatchObject({ status: "ready", step: 0, attempt: 2, interrupted: true });

    // The next run picks up the session that the stopped one left.
    const again = apply(turn.after, start, TEST_POLICY);
    expect(effectsOfTurn(again)).toMatchObject([
      {
        kind: "ExecuteRun",
        attempt: 2,
        continues: { interrupted: true, session: "stopped-session", feedback: { kind: "run_failed" } },
      },
    ]);
    expect(askOf(again.after)).toBeGreaterThan(askOf(second));
  });

  it("does again a step whose runs all gave up, with every attempt anew and what the last one said", () => {
    const parked = told(TEST_POLICY, planned(), start, gaveUp, start, gaveUp).after;
    expect(parked).toMatchObject({ status: "parked", reason: "attempts_exhausted", at: { attempt: 2 } });
    const turn = apply(parked, resume, TEST_POLICY);
    expect(turn.after).toMatchObject({
      status: "ready",
      step: 0,
      attempt: 1,
      interrupted: false,
      feedback: { kind: "run_failed", why: "it does not build" },
    });
    expect(effectsOfTurn(turn)).toEqual([]);
  });

  it("tells the next run what the only run of the step said when it gave up", () => {
    const parked = told(once, planned(once), start, gaveUp).after;
    expect(apply(parked, resume, once).after).toMatchObject({
      status: "ready",
      attempt: 1,
      feedback: { kind: "run_failed", why: "it does not build" },
    });
  });

  it("goes on with the attempts it had left when it was only stopped while it waited for a start", () => {
    const retrying = told(TEST_POLICY, planned(), start, gaveUp).after;
    expect(retrying).toMatchObject({ status: "ready", attempt: 2 });
    expect(told(TEST_POLICY, retrying, cancel, resume).after).toEqual(retrying);
  });

  it("does again a step that the gates refused, with what the gate printed", () => {
    const parked = told(once, planned(once), start, ran, ...refusedForGood).after;
    expect(parked).toMatchObject({
      status: "parked",
      reason: "attempts_exhausted",
      at: { status: "verifying" },
    });
    expect(apply(parked, resume, once).after).toMatchObject({
      status: "ready",
      attempt: 1,
      feedback: { kind: "gate_failed", gate: "tests", detail: "1 failed" },
    });
  });

  it("asks again for the gates that were stopped, under a number that the old report does not have", () => {
    const verifying = told(TEST_POLICY, planned(), start, ran).after;
    const turn = told(TEST_POLICY, verifying, cancel, resume);
    expect(turn.after).toMatchObject({ status: "verifying", ask: askOf(verifying) + 1 });
    expect(effectsOfTurn(turn)).toEqual([{ kind: "RunGates", purpose: "step", ask: askOf(verifying) + 1 }]);
    const late = addressed(verifying, passed);
    expect(apply(turn.after, late, TEST_POLICY).events).toEqual([]);
  });

  it("asks again for the commit, the look at the change and the review that were stopped", () => {
    const sealing = told(TEST_POLICY, planned(), start, ran, passed).after;
    const assessing = told(TEST_POLICY, planned(TEST_POLICY, ONE_STEP), start, ran, passed, sealed).after;
    const kinds = [sealing, assessing, reviewing()].map((state) =>
      effectsOfTurn(apply(cancelled(TEST_POLICY, state), resume, TEST_POLICY)).map((effect) => effect.kind),
    );
    expect(kinds).toEqual([["SealStep"], ["AssessChange"], ["ReviewChange"]]);
  });

  it("goes back to the step with what the reviews found, and with its rounds and its rescue anew", () => {
    const rescue = { runtime: "claude", model: "the-strongest" };
    const limits = PolicySchema.parse({
      ...TEST_POLICY,
      routes: { ...TEST_POLICY.routes, rescue },
      review: { maxRounds: 1 },
    });
    // Refused, handed to the rescue, done again, read again and refused again.
    const parked = told(
      limits,
      reviewing(limits),
      rejected,
      start,
      ran,
      passed,
      sealed,
      changed(),
      rejected,
    ).after;
    expect(parked).toMatchObject({
      status: "parked",
      reason: "review_not_converging",
      at: { reviewRound: 2, rescued: true },
    });
    expect(apply(parked, resume, limits).after).toMatchObject({
      status: "ready",
      step: 0,
      attempt: 1,
      reviewRound: 0,
      rescued: false,
      feedback: { kind: "review_rejected", findings: [FINDING] },
    });
  });

  it("is read again when its reviews gave no verdict, as many times as before", () => {
    const parked = told(TEST_POLICY, reviewing(), noVerdict, noVerdict).after;
    expect(parked).toMatchObject({ status: "parked", reason: "review_failed" });
    const turn = apply(parked, resume, TEST_POLICY);
    expect(turn.after).toMatchObject({ status: "reviewing", failures: 0, reviewRound: 1 });
    expect(effectsOfTurn(turn)).toMatchObject([{ kind: "ReviewChange", round: 1 }]);
  });

  it("is planned again when its plannings gave no plan", () => {
    const noPlan = {
      type: "ReportPlan",
      ask: 0,
      outcome: { kind: "failed", why: "nothing" },
      usage: NO_USAGE,
    };
    const opened = apply(ABSENT, { type: "OpenStream", intent: "a request" }, TEST_POLICY).after;
    const parked = told(TEST_POLICY, opened, start, noPlan, start, noPlan).after;
    expect(parked).toMatchObject({ status: "parked", reason: "planning_failed" });
    expect(apply(parked, resume, TEST_POLICY).after).toMatchObject({ status: "queued", failures: 0 });
  });

  it("is planned again with the tries it had left when its planning was only stopped", () => {
    const noPlan = {
      type: "ReportPlan",
      ask: 0,
      outcome: { kind: "failed", why: "nothing" },
      usage: NO_USAGE,
    };
    const opened = apply(ABSENT, { type: "OpenStream", intent: "a request" }, TEST_POLICY).after;
    const planning = told(TEST_POLICY, opened, start, noPlan, start).after;
    expect(planning).toMatchObject({ status: "planning", failures: 1 });
    expect(apply(cancelled(TEST_POLICY, planning), resume, TEST_POLICY).after).toMatchObject({
      status: "queued",
      failures: 1,
    });
  });

  it("tries the trunk again after a conflict, and the gates again after a rebase that broke them", () => {
    const integrating = told(TEST_POLICY, reviewing(), approved).after;
    const conflict = { type: "ReportIntegration", ask: 0, outcome: { kind: "conflict" } };
    const rebased = {
      type: "ReportIntegration",
      ask: 0,
      outcome: { kind: "rebased", head: commitNumber(9) },
    };
    const afterConflict = told(TEST_POLICY, integrating, conflict, resume);
    expect(effectsOfTurn(afterConflict)).toMatchObject([{ kind: "Integrate", head: SEALED }]);
    const afterBreak = told(TEST_POLICY, integrating, rebased, ...refusedForGood, resume);
    expect(afterBreak.after).toMatchObject({ status: "reverifying", head: commitNumber(9) });
    expect(effectsOfTurn(afterBreak)).toMatchObject([{ kind: "RunGates", purpose: "integration" }]);
  });

  it("spends nothing more while its budget is spent, and goes on once the policy gives it more", () => {
    const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
    const costly = { ...gaveUp, usage: { ...NO_USAGE, costMicroUsd: 1_250_000 } };
    const parked = told(tight, planned(tight), start, costly).after;
    expect(parked).toMatchObject({ status: "parked", reason: "budget_exhausted" });
    expect(decide(parked, resume, tight)).toEqual({
      ok: false,
      refusal: { reason: "budget_exhausted", status: "parked" },
    });
    // A stream that spent exactly what it may has nothing left either.
    const exact = { ...gaveUp, usage: { ...NO_USAGE, costMicroUsd: 1_000_000 } };
    expect(decide(told(tight, planned(tight), start, exact).after, resume, tight).ok).toBe(false);
    const raised = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 5 } });
    expect(apply(parked, resume, raised).after).toMatchObject({ status: "ready", spentMicroUsd: 1_250_000 });
  });

  it("is not read again while its budget is spent: a review is a session like a run", () => {
    const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
    const costly = { ...ran, usage: { ...NO_USAGE, costMicroUsd: 1_250_000 } };
    const waitingForReview = told(
      tight,
      planned(tight, ONE_STEP),
      start,
      costly,
      passed,
      sealed,
      changed(),
    ).after;
    expect(waitingForReview.status).toBe("reviewing");
    const parked = cancelled(tight, waitingForReview);
    expect(decide(parked, resume, tight)).toMatchObject({
      ok: false,
      refusal: { reason: "budget_exhausted" },
    });
  });

  it("goes on with what costs nothing though its budget is spent", () => {
    const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
    const costly = { ...ran, usage: { ...NO_USAGE, costMicroUsd: 1_250_000 } };
    const verifying = told(tight, planned(tight), start, costly).after;
    expect(told(tight, verifying, cancel, resume).after.status).toBe("verifying");
  });

  it("is not taken up when it is not parked, and not twice", () => {
    const running = told(TEST_POLICY, planned(), start).after;
    expect(decide(running, resume, TEST_POLICY).ok).toBe(false);
    expect(decide(apply(running, cancel, TEST_POLICY).after, resume, TEST_POLICY).ok).toBe(false);
    const takenUp = apply(cancelled(TEST_POLICY, running), resume, TEST_POLICY).after;
    expect(decide(takenUp, resume, TEST_POLICY)).toMatchObject({
      ok: false,
      refusal: { reason: "unexpected_command" },
    });
  });
});
