import { describe, expect, it } from "vitest";
import { effectsOf } from "../effects/effects.ts";
import { PlanSchema } from "../plan/plan.ts";
import { NO_USAGE } from "../plan/run.ts";
import { PolicySchema } from "../policy/policy.ts";
import type { ReviewOutcome } from "../state/commands.ts";
import { StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { NO_REPLAN_POLICY, TEST_POLICY } from "../testing/arbitraries.ts";
import { apply, askOf, CHANGES, commitNumber, FINDING, instantAt, usageAt } from "../testing/walk.ts";

const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
const done = { kind: "succeeded", summary: "done" } as const;
const [docs, code, manifest, secret] = CHANGES;

/** A stream of one step whose work is done and committed, waiting to hear what it changed. */
function sealedUnder(limits = TEST_POLICY, turn = 1): StreamState {
  let state = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, limits).after;
  state = apply(state, { type: "StartWork" }, limits).after;
  const ran = { type: "ReportRun", outcome: done, usage: NO_USAGE, session: "worker" } as const;
  state = apply(state, { ...ran, ask: askOf(state) }, limits).after;
  state = apply(state, { type: "ReportGates", ask: askOf(state), outcome: { kind: "passed" } }, limits).after;
  return apply(state, { type: "ReportSeal", ask: askOf(state), commit: commitNumber(turn) }, limits).after;
}

const headOf = (state: StreamState) => ("head" in state ? state.head : commitNumber(0));
const changed = (state: StreamState, change = code, limits = TEST_POLICY) =>
  apply(
    state,
    { type: "ReportChange", ask: askOf(state), change: change ?? { paths: [], lines: 0 } },
    limits,
  );
const reviewed = (state: StreamState, outcome: ReviewOutcome, limits = TEST_POLICY) =>
  apply(state, { type: "ReportReview", ask: askOf(state), outcome, usage: usageAt(1) }, limits);

const approval: ReviewOutcome = { kind: "approved" };
const rejection: ReviewOutcome = { kind: "rejected", findings: [FINDING] };

describe("a change, step by step", () => {
  it("goes straight to the trunk when its tier is below the one the policy wants reviewed", () => {
    const turn = changed(sealedUnder(), docs);
    expect(turn.events).toMatchObject([{ type: "ChangeAssessed", tier: "T0", files: 1, lines: 4 }]);
    expect(turn.events[0]).not.toHaveProperty("reviewer");
    expect(turn.after.status).toBe("integrating");
    expect(turn.events[0] && effectsOf(turn.after, turn.events[0])).toEqual([
      { kind: "Integrate", ask: askOf(turn.after), head: headOf(turn.after) },
    ]);
  });

  it("goes to a reviewer when its tier asks for one, with what the stream was for", () => {
    const turn = changed(sealedUnder(), manifest);
    expect(turn.after).toMatchObject({ status: "reviewing", tier: "T2", reviewRound: 1 });
    expect(turn.events[0] && effectsOf(turn.after, turn.events[0])).toEqual([
      {
        kind: "ReviewChange",
        ask: askOf(turn.after),
        head: headOf(turn.after),
        round: 1,
        tier: "T2",
        route: { runtime: "scripted" },
        intent: "a request",
        steps: [{ title: "Add the file", instructions: "Write it." }],
        assumptions: [],
        judges: { checks: ["package.json"], tests: [] },
      },
    ]);
  });

  it("is reviewed by the route named for reviews, when the policy names one", () => {
    const reviewer = { runtime: "scripted", model: "another-family" };
    const limits = PolicySchema.parse({
      ...TEST_POLICY,
      routes: { ...TEST_POLICY.routes, review: reviewer },
    });
    expect(changed(sealedUnder(limits), manifest, limits).after).toMatchObject({ reviewer });
  });

  it("is read first, and then ends parked, done, when its tier is above what its request lets into the trunk by itself", () => {
    const assessed = changed(sealedUnder(), secret);
    expect(assessed.events.map((event) => event.type)).toEqual(["ChangeAssessed"]);
    expect(assessed.after).toMatchObject({ status: "reviewing", tier: "T3" });

    const read = reviewed(assessed.after, approval);
    expect(read.events.map((event) => event.type)).toEqual(["ReviewPassed", "StreamParked"]);
    expect(read.after).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
      detail:
        "The change is T3, above the T2 that this request lets into the trunk by itself. .env.production is T3. Ask again with `autonomy` T3 to let it in, or let this one in with `boros authorize`.",
      at: { status: "integrating", head: headOf(assessed.after) },
    });
  });

  it("ends parked at once when its tier is above what its request lets in and the policy wants no review of it", () => {
    const limits = PolicySchema.parse({
      ...TEST_POLICY,
      risk: { autonomy: "T1" },
      review: { fromTier: "T3" },
    });
    const turn = changed(sealedUnder(limits), manifest, limits);
    expect(turn.events.map((event) => event.type)).toEqual(["ChangeAssessed", "StreamParked"]);
    expect(turn.after).toMatchObject({
      status: "parked",
      reason: "needs_authorization",
      detail:
        "The change is T2, above the T1 that this request lets into the trunk by itself. package.json is T2. Ask again with `autonomy` T2 to let it in, or let this one in with `boros authorize`.",
      at: { status: "integrating" },
    });
  });

  it("enters the trunk once the review approves it", () => {
    const approved = reviewed(changed(sealedUnder(), manifest).after, approval);
    expect(approved.events.map((event) => event.type)).toEqual(["ReviewPassed"]);
    expect(approved.after.status).toBe("integrating");
  });

  it("goes back to the one who wrote it with what the review found, and is reviewed again after the fix", () => {
    const rejected = reviewed(changed(sealedUnder(), manifest).after, rejection);
    expect(rejected.events.map((event) => event.type)).toEqual(["ReviewRejected", "StepRetryGranted"]);
    expect(rejected.after).toMatchObject({
      status: "ready",
      attempt: 1,
      reviewRound: 1,
      session: "worker",
      feedback: { kind: "review_rejected", findings: [FINDING] },
    });

    const fixing = apply(rejected.after, { type: "StartWork" }, TEST_POLICY);
    expect(fixing.events[0] && effectsOf(fixing.after, fixing.events[0])).toMatchObject([
      { kind: "ExecuteRun", continues: { session: "worker", feedback: { kind: "review_rejected" } } },
    ]);
  });

  it("is parked when the reviews keep finding problems and there is nobody stronger to hand it to", () => {
    const limits = PolicySchema.parse({ ...TEST_POLICY, review: { maxRounds: 1 } });
    const rejected = reviewed(changed(sealedUnder(limits), manifest, limits).after, rejection, limits);
    expect(rejected.after).toMatchObject({
      status: "parked",
      reason: "review_not_converging",
      detail:
        "The review still finds problems. The first one: The price is rounded before the discount is applied.",
      at: { status: "reviewing", feedback: { kind: "review_rejected", findings: [FINDING] } },
    });
  });

  it("is handed to the rescue route when the reviews keep finding problems and the policy names one", () => {
    const rescue = { runtime: "claude", model: "the-strongest" };
    const limits = PolicySchema.parse({
      ...TEST_POLICY,
      routes: { ...TEST_POLICY.routes, rescue },
      review: { maxRounds: 1 },
    });
    const rejected = reviewed(changed(sealedUnder(limits), manifest, limits).after, rejection, limits);
    expect(rejected.after).toMatchObject({ status: "ready", rescued: true });
    expect(apply(rejected.after, { type: "StartWork" }, limits).events).toMatchObject([
      { type: "RunStarted", route: rescue },
    ]);
  });

  it("waits for a reviewer that cannot take the work, and asks again at the instant it gave", () => {
    const reviewing = changed(sealedUnder(), manifest).after;
    const refusal = { kind: "postponed", until: instantAt(60), why: "out of quota" } as const;
    const postponed = reviewed(reviewing, refusal);
    expect(postponed.events).toMatchObject([{ type: "ReviewPostponed", round: 1, runtime: "scripted" }]);
    expect(postponed.events.map((event) => StreamEventSchema.parse(event))).toStrictEqual(postponed.events);
    expect(postponed.after).toMatchObject({
      status: "reviewing",
      reviewRound: 1,
      hold: { runtime: "scripted", until: instantAt(60), why: "out of quota" },
    });
    expect(postponed.events[0] && effectsOf(postponed.after, postponed.events[0])).toMatchObject([
      { kind: "ReviewChange", round: 1, notBefore: instantAt(60), ask: askOf(reviewing) + 1 },
    ]);
  });

  it("is asked again with no wait when a review that had waited for its reviewer ends without a verdict", () => {
    const reviewing = changed(sealedUnder(), manifest).after;
    const waiting = reviewed(reviewing, { kind: "postponed", until: instantAt(60), why: "out of quota" });
    const failed = reviewed(waiting.after, { kind: "failed", why: "the reviewer answered nothing" });
    expect(failed.after).toMatchObject({ status: "reviewing", failures: 1, hold: undefined });
    const [asked] = failed.events.flatMap((event) => effectsOf(failed.after, event));
    expect(asked).toMatchObject({ kind: "ReviewChange", round: 1 });
    expect(asked).not.toHaveProperty("notBefore");
  });

  it("counts a refusal of the reviewer once, however many times its report arrives", () => {
    const reviewing = changed(sealedUnder(), manifest).after;
    const refusal = { kind: "postponed", until: instantAt(60), why: "out of quota" } as const;
    const report = {
      type: "ReportReview",
      ask: askOf(reviewing),
      outcome: refusal,
      usage: usageAt(1),
    } as const;
    const once = apply(reviewing, report, TEST_POLICY);
    const twice = apply(once.after, report, TEST_POLICY);
    expect(once.events).toHaveLength(1);
    expect(twice.events).toEqual([]);
    expect(twice.after).toEqual(once.after);
  });

  it("is reviewed again when a review ends without a verdict, and waits, parked, when the next does too", () => {
    const reviewing = changed(sealedUnder(), manifest).after;
    const noVerdict: ReviewOutcome = { kind: "failed", why: "the reviewer answered nothing" };
    const first = reviewed(reviewing, noVerdict);
    expect(first.events.map((event) => event.type)).toEqual(["ReviewFailed"]);
    expect(first.after).toMatchObject({ status: "reviewing", reviewRound: 1, failures: 1 });
    expect(first.events[0] && effectsOf(first.after, first.events[0])).toMatchObject([
      { kind: "ReviewChange", round: 1, ask: askOf(reviewing) + 1 },
    ]);

    const second = reviewed(first.after, noVerdict);
    expect(second.events.map((event) => event.type)).toEqual(["ReviewFailed", "StreamParked"]);
    expect(second.after).toMatchObject({
      status: "parked",
      reason: "review_failed",
      detail: "The review ended 2 times without a verdict.",
      at: { status: "reviewing", failures: 2 },
    });
  });

  it("costs what its reviews cost: the money of a review counts against the stream like that of a run", () => {
    const reviewing = changed(sealedUnder(), manifest).after;
    const cost = usageAt(1).costMicroUsd;
    expect(cost).toBeGreaterThan(0);
    expect(reviewed(reviewing, rejection).after).toMatchObject({ status: "ready", spentMicroUsd: cost });
    const postponed = reviewed(reviewing, { kind: "postponed", until: instantAt(60), why: "out of quota" });
    expect(postponed.after).toMatchObject({ status: "reviewing", spentMicroUsd: cost });
  });

  it("refuses what was found about an earlier ask: the change of before, the review of before", () => {
    const assessing = sealedUnder();
    const reviewing = changed(assessing, manifest).after;
    const change = docs ?? { paths: [], lines: 0 };
    expect(
      apply(reviewing, { type: "ReportChange", ask: askOf(assessing), change }, TEST_POLICY).events,
    ).toEqual([]);

    const fixing = apply(reviewed(reviewing, rejection).after, { type: "StartWork" }, TEST_POLICY).after;
    const late = {
      type: "ReportReview",
      ask: askOf(reviewing),
      outcome: approval,
      usage: usageAt(1),
    } as const;
    expect(apply(fixing, late, TEST_POLICY).events).toEqual([]);
  });
});

describe("a step that keeps failing, when the policy names a rescue", () => {
  const rescue = { runtime: "claude", model: "the-strongest" };
  const limits = PolicySchema.parse({
    ...NO_REPLAN_POLICY,
    routes: { ...TEST_POLICY.routes, rescue },
    maxAttemptsPerStep: 1,
  });
  const failed = (state: StreamState) => {
    const outcome = { kind: "failed", why: "no" } as const;
    return apply(state, { type: "ReportRun", ask: askOf(state), outcome, usage: usageAt(1) }, limits);
  };
  const started = (state: StreamState) => apply(state, { type: "StartWork" }, limits);
  const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, limits).after;

  it("is handed once to the rescue route, and has its analyst asked when that fails too", () => {
    const first = failed(started(planned).after);
    expect(first.events).toMatchObject([
      { type: "RunFailed" },
      { type: "StepRetryGranted", attempt: 2, rescue: true },
    ]);

    const second = started(first.after);
    expect(second.events).toMatchObject([{ type: "RunStarted", attempt: 2, route: rescue }]);
    expect(failed(second.after).after).toMatchObject({
      status: "analyzing",
      question: "ladder_end",
      failure: { kind: "run_failed", why: "no" },
      endedAt: { status: "running", rescued: true },
    });
  });
});
