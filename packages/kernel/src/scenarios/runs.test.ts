import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsOf } from "../effects/effects.ts";
import { PlanSchema } from "../plan/plan.ts";
import { NO_USAGE } from "../plan/run.ts";
import type { Policy } from "../policy/policy.ts";
import { MICRO_USD_PER_USD } from "../shared/units.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { tellWhereOrderStands } from "../testing/order-to-go-on.ts";
import { plannedBeforeForecasts } from "../testing/past-forecast.ts";
import { apply, askOf, instantAt, type Turn, usageAt, walk, walkFrom } from "../testing/walk.ts";

const SAME_WALKS_EVERY_TIME = { numRuns: 300, seed: 1 };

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

async function walkNewAndOlderLogs(judge: (turns: readonly Turn[], limits: Policy) => void) {
  await fc.assert(
    fc.property(plan, policy, choices, (steps, limits, picks) => {
      judge(walk(steps, limits, picks, true), limits);
      judge(walkFrom(plannedBeforeForecasts(steps), steps, limits, picks, true), limits);
    }),
    SAME_WALKS_EVERY_TIME,
  );
}

function startsIn(turns: readonly Turn[], limits: Policy) {
  return tellWhereOrderStands(turns).flatMap(({ turn: { before, events }, isOrderStanding }) => {
    if (before.status !== "ready") return [];
    const { spentMicroUsd, forecast } = before;
    const mostMicroUsd = forecast?.costMicroUsd ?? limits.budget.streamUsd * MICRO_USD_PER_USD;
    const isPast = spentMicroUsd > mostMicroUsd;
    const measuredAgainst = forecast === undefined ? "no forecast" : "a forecast";
    return events
      .filter(({ type }) => type === "RunStarted" || type === "AnalystAsked")
      .map(({ type }) => ({ type, isPast, isOrderStanding, measuredAgainst }));
  });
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

  it("parks no stream for its budget", async () => {
    await walkNewAndOlderLogs((turns) => {
      const reasons = turns
        .flatMap(({ events }) => events)
        .flatMap((event) => (event.type === "StreamParked" ? [event.reason] : []));
      expect(reasons).not.toContain("budget_exhausted");
    });
  });

  it("starts no run past the forecast of the stream, which is the budget of the policy when its log has none, but the one its owner ordered after its analyst ended it", async () => {
    const started = new Set<string>();
    let orderedPastForecast = 0;
    await walkNewAndOlderLogs((turns, limits) => {
      for (const { type, isPast, isOrderStanding, measuredAgainst } of startsIn(turns, limits)) {
        expect(type).toBe(isPast && !isOrderStanding ? "AnalystAsked" : "RunStarted");
        started.add(`${type}, ${measuredAgainst}`);
        if (isPast && isOrderStanding) orderedPastForecast += 1;
      }
    });
    expect(orderedPastForecast).toBeGreaterThan(0);
    expect([...started].sort()).toEqual([
      "AnalystAsked, a forecast",
      "AnalystAsked, no forecast",
      "RunStarted, a forecast",
      "RunStarted, no forecast",
    ]);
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
