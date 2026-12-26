import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema, streamBudgetMicroUsd } from "../policy/policy.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { apply, askOf, instantAt, type Turn, usageAt, walk } from "../testing/walk.ts";
import { effectsOf } from "./effects.ts";
import { CommitIdSchema, PlanSchema } from "./plan.ts";
import { NO_USAGE } from "./run.ts";
import { ABSENT, type StreamState } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);

const runEffectOf = (state: StreamState, event: Turn["events"][number]) =>
  effectsOf(state, event).find((effect) => effect.kind === "ExecuteRun");

/** A stream with one step, planned and with its first run started. */
function runningUnder(limits = TEST_POLICY): StreamState {
  const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, limits).after;
  return apply(planned, { type: "StartWork" }, limits).after;
}

/**
 * What the run asked for after `before` must go on from: nothing the first time, everything left
 * otherwise. A run that starts the step again after others is told so, whatever else it is told.
 */
function expectContinuation(before: Extract<StreamState, { status: "ready" }>, run: unknown): void {
  const { feedback, interrupted, faultOutside, session, startsClean } = before;
  if (!feedback && !interrupted && !faultOutside && !startsClean) {
    expect(run).not.toHaveProperty("continues");
    return;
  }
  expect(run).toMatchObject({ continues: startsClean ? { clean: true } : {} });
  expect(run).toMatchObject({ continues: { interrupted } });
  expect(run).toMatchObject({ continues: faultOutside === undefined ? {} : { faultOutside } });
  expect(run).toMatchObject({ continues: feedback ? { feedback } : {} });
  expect(run).toMatchObject({ continues: session === undefined ? {} : { session } });
}

describe("the money of a stream", () => {
  it("is what its runs reported, added up, but for a run stopped by something outside its folder", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        let reported = 0;
        for (const turn of walk(steps, limits, picks, true)) {
          const consumed = "usage" in turn.command;
          const isCounted = turn.events.length > 0 && turn.events[0]?.type !== "RunBlockedOutside";
          if (consumed && isCounted) reported += turn.command.usage.costMicroUsd;
          if ("spentMicroUsd" in turn.after) expect(turn.after.spentMicroUsd).toBe(reported);
        }
      }),
    );
  });

  it("is never spent past the budget on one more run", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after } of walk(steps, limits, picks, true)) {
          if (after.status === "ready" || after.status === "queued") {
            expect(after.spentMicroUsd).toBeLessThan(streamBudgetMicroUsd(limits));
          }
        }
      }),
    );
  });

  it("does not stop a stream whose last step is done", () => {
    const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
    const costly = { ...NO_USAGE, costMicroUsd: 3_000_000 };
    const commit = CommitIdSchema.parse("b".repeat(40));
    let state = runningUnder(tight);
    const done = { kind: "succeeded", summary: "done" } as const;
    state = apply(state, { type: "ReportRun", ask: askOf(state), outcome: done, usage: costly }, tight).after;
    state = apply(
      state,
      { type: "ReportGates", ask: askOf(state), outcome: { kind: "passed" } },
      tight,
    ).after;
    expect(apply(state, { type: "ReportSeal", ask: askOf(state), commit }, tight).after.status).toBe(
      "assessing",
    );
  });

  it("parks the stream after a sealed step when the next step would need a run it cannot pay for", () => {
    const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
    const twoSteps = PlanSchema.parse([...onePlan, { title: "Use the file", instructions: "Read it." }]);
    const costly = { ...NO_USAGE, costMicroUsd: 1_000_000 };
    const done = { kind: "succeeded", summary: "done" } as const;
    let state = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: twoSteps }, tight).after;
    state = apply(state, { type: "StartWork" }, tight).after;
    state = apply(state, { type: "ReportRun", ask: askOf(state), outcome: done, usage: costly }, tight).after;
    state = apply(
      state,
      { type: "ReportGates", ask: askOf(state), outcome: { kind: "passed" } },
      tight,
    ).after;
    const sealed = apply(
      state,
      { type: "ReportSeal", ask: askOf(state), commit: CommitIdSchema.parse("c".repeat(40)) },
      tight,
    );

    expect(sealed.events.map((event) => event.type)).toEqual(["StepSealed", "StreamParked"]);
    expect(sealed.after).toMatchObject({ status: "parked", reason: "budget_exhausted" });
  });

  it("parks the stream, saying what was spent, when a failed run used it up", () => {
    const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
    const costly = { ...NO_USAGE, turns: 1, costMicroUsd: 1_250_000 };
    const state = runningUnder(tight);
    const failed = { kind: "failed", why: "no" } as const;
    const turn = apply(
      state,
      { type: "ReportRun", ask: askOf(state), outcome: failed, usage: costly },
      tight,
    );
    expect(turn.events.map((event) => event.type)).toEqual(["RunFailed", "StreamParked"]);
    expect(turn.after).toMatchObject({
      status: "parked",
      reason: "budget_exhausted",
      detail: "The stream spent $1.25 of the $1.00 it may spend.",
      at: { status: "running", spentMicroUsd: 1_250_000 },
    });
  });
});

describe("a run that the runtime could not take", () => {
  it("is not an attempt: the stream waits for the runtime and tries the same one again", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          const postponed = turn.events.find((event) => event.type === "RunPostponed");
          if (!postponed || turn.before.status !== "running" || turn.after.status !== "ready") continue;
          expect(turn.after.attempt).toBe(turn.before.attempt);
          expect(turn.after.interrupted).toBe(true);
          expect(turn.after.hold).toEqual({
            runtime: turn.before.route.runtime,
            ...(postponed.model === undefined ? {} : { model: postponed.model }),
            until: postponed.until,
            why: postponed.why,
          });
        }
      }),
    );
  });
});

describe("the run that a stream asks for", () => {
  it("starts clean the first time, and otherwise goes on from what the last run left", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          const started = turn.events.find((event) => event.type === "RunStarted");
          if (!started || turn.before.status !== "ready") continue;
          expectContinuation(turn.before, runEffectOf(turn.after, started));
        }
      }),
    );
  });

  it("carries the gate that failed, and the session of the run it judged, into the retry", () => {
    let state = runningUnder();
    const done = { kind: "succeeded", summary: "done" } as const;
    const report = { type: "ReportRun", ask: askOf(state), outcome: done, usage: usageAt(1) } as const;
    state = apply(state, { ...report, session: "session-a" }, TEST_POLICY).after;
    const gate = { kind: "failed", gate: "tests", detail: "expected 2, got 3" } as const;
    // Twice: the gates are asked again before their refusal counts.
    state = apply(state, { type: "ReportGates", ask: askOf(state), outcome: gate }, TEST_POLICY).after;
    state = apply(state, { type: "ReportGates", ask: askOf(state), outcome: gate }, TEST_POLICY).after;
    const retry = apply(state, { type: "StartWork" }, TEST_POLICY);

    expect(retry.events[0] && runEffectOf(retry.after, retry.events[0])).toMatchObject({
      attempt: 2,
      continues: {
        interrupted: false,
        session: "session-a",
        feedback: { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" },
      },
    });
  });

  it("forgets the session and the feedback when the step is sealed and the next one starts", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          const sealed = turn.events.some((event) => event.type === "StepSealed");
          if (!sealed || turn.after.status !== "ready") continue;
          expect(turn.after).toMatchObject({ attempt: 1, session: undefined, feedback: undefined });
          expect(turn.after.interrupted).toBe(false);
        }
      }),
    );
  });
});

describe("a postponed run, step by step", () => {
  it("waits until the instant the runtime gave, and then asks for the same attempt", () => {
    const state = runningUnder();
    const outcome = { kind: "postponed", until: instantAt(60), why: "out of quota" } as const;
    const postponed = apply(
      state,
      { type: "ReportRun", ask: askOf(state), outcome, usage: NO_USAGE, session: "session-a" },
      TEST_POLICY,
    );
    expect(postponed.events.map((event) => event.type)).toEqual(["RunPostponed"]);
    expect(postponed.after).toMatchObject({
      status: "ready",
      attempt: 1,
      hold: { runtime: "scripted", until: instantAt(60), why: "out of quota" },
    });

    const again = apply(postponed.after, { type: "StartWork" }, TEST_POLICY);
    expect(again.events[0] && runEffectOf(again.after, again.events[0])).toMatchObject({
      attempt: 1,
      continues: { interrupted: true, session: "session-a" },
    });
  });
});
