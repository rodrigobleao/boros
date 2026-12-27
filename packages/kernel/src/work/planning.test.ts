import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PolicySchema } from "../policy/policy.ts";
import { holdsOf, selectStartable } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { apply, askOf, instantAt, usageAt, walk } from "../testing/walk.ts";
import type { PlanningOutcome } from "./commands.ts";
import { effectsOf } from "./effects.ts";
import { evolve } from "./evolve.ts";
import { PlanSchema } from "./plan.ts";
import { NO_USAGE } from "./run.ts";
import { ABSENT, type StreamState } from "./state.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });
const twoSteps = PlanSchema.parse([
  { title: "Add the model", instructions: "Write it." },
  { title: "Add the endpoint", instructions: "Expose it." },
]);
const planner = { runtime: "claude", model: "the-planner" };
const withPlanner = PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, plan: planner } });

const opened = (limits = TEST_POLICY) =>
  apply(ABSENT, { type: "OpenStream", intent: "Sell books." }, limits).after;
const started = (state: StreamState, limits = TEST_POLICY) => apply(state, { type: "StartWork" }, limits);
const told = (state: StreamState, outcome: PlanningOutcome, limits = TEST_POLICY, usage = usageAt(1)) =>
  apply(state, { type: "ReportPlan", ask: askOf(state), outcome, usage }, limits);

const aPlan: PlanningOutcome = { kind: "planned", plan: twoSteps, assumptions: ["Prices are in cents."] };
const noPlan: PlanningOutcome = { kind: "failed", why: "the planner answered nothing" };

describe("a stream that is opened with an intent alone", () => {
  it("waits for the scheduler, and its planning goes to the route named for plans", () => {
    const queued = opened(withPlanner);
    expect(queued).toMatchObject({ status: "queued", intent: "Sell books.", failures: 0 });

    const planning = started(queued, withPlanner);
    expect(planning.events).toEqual([{ type: "PlanningStarted", route: planner }]);
    expect(planning.events[0] && effectsOf(planning.after, planning.events[0])).toEqual([
      { kind: "PlanWork", ask: 1, intent: "Sell books.", route: planner },
    ]);
  });

  it("starts with nothing spent, failed, asked or held, and is opened only once", () => {
    const queued = {
      status: "queued",
      intent: "Sell books.",
      spentMicroUsd: 0,
      failures: 0,
      ask: 0,
      otherHolds: [],
      hold: undefined,
    };
    expect(opened()).toStrictEqual(queued);
    expect(evolve(opened(), { type: "StreamOpened", intent: "Sell books." })).toEqual({
      status: "inconsistent",
      event: "StreamOpened",
      previous: "queued",
    });
  });

  it("is planned by the route that implements when the policy names no planner", () => {
    expect(started(opened()).events).toEqual([
      { type: "PlanningStarted", route: TEST_POLICY.routes.implement },
    ]);
  });

  it("gets its steps from the planner, with what the planner took for granted, and is then like any other", () => {
    const planning = started(opened()).after;
    const planned = told(planning, aPlan);
    expect(planned.events).toEqual([
      {
        type: "StreamPlanned",
        intent: "Sell books.",
        plan: twoSteps,
        assumptions: ["Prices are in cents."],
        usage: usageAt(1),
      },
    ]);
    expect(planned.after).toMatchObject({ status: "ready", step: 0, attempt: 1, plan: twoSteps });

    // Apart from what the planning cost, asked and took for granted, it is the stream that its author would have planned.
    const written = apply(ABSENT, { type: "PlanStream", intent: "Sell books.", plan: twoSteps }, TEST_POLICY);
    const cost = usageAt(1).costMicroUsd;
    expect(written.after).toMatchObject({ assumptions: [] });
    expect(planned.after).toEqual({
      ...written.after,
      spentMicroUsd: cost,
      ask: askOf(planning),
      assumptions: ["Prices are in cents."],
    });
  });

  it("pays for its planning out of the money of the stream", () => {
    const planned = told(started(opened()).after, aPlan);
    expect(planned.after).toMatchObject({ spentMicroUsd: usageAt(1).costMicroUsd });
    expect(usageAt(1).costMicroUsd).toBeGreaterThan(0);
  });

  it("is planned again when the planner gives no plan, and is parked when the next one gives none either", () => {
    const first = told(started(opened()).after, noPlan);
    expect(first.events.map((event) => event.type)).toEqual(["PlanningFailed"]);
    expect(first.after).toMatchObject({ status: "queued", failures: 1, hold: undefined });

    const second = told(started(first.after).after, noPlan);
    expect(second.events.map((event) => event.type)).toEqual(["PlanningFailed", "StreamParked"]);
    expect(second.after).toMatchObject({
      status: "parked",
      reason: "planning_failed",
      detail: "The planning ended 2 times without a plan.",
      at: { status: "queued", failures: 2 },
    });
  });

  it("waits for a planner that cannot take the work, and that is not a failed planning", () => {
    const refusal = { kind: "postponed", until: instantAt(60), why: "out of quota" } as const;
    const postponed = told(started(opened()).after, refusal, TEST_POLICY, NO_USAGE);
    expect(postponed.events.map((event) => event.type)).toEqual(["PlanningPostponed"]);
    expect(postponed.after).toMatchObject({
      status: "queued",
      failures: 0,
      hold: { runtime: "scripted", until: instantAt(60), why: "out of quota" },
    });

    const snapshots = [{ id: StreamIdSchema.parse("books"), state: postponed.after }];
    expect(holdsOf(snapshots).get("scripted")?.get(undefined)).toBe(instantAt(60));
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(59))).toEqual([]);
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(60))).toEqual([StreamIdSchema.parse("books")]);
  });

  it("is not taken up again to be planned with nothing left to spend, and is with a cent left", () => {
    const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
    const failedFor = (costMicroUsd: number) =>
      told(started(opened(tight), tight).after, noPlan, tight, { ...NO_USAGE, costMicroUsd }).after;
    const broke = failedFor(1_000_000);
    expect(broke).toMatchObject({ status: "parked", reason: "budget_exhausted", at: { status: "queued" } });
    expect(apply(broke, { type: "ResumeStream" }, tight).events).toEqual([]);

    const cancelled = apply(failedFor(999_999), { type: "CancelStream" }, tight).after;
    expect(cancelled).toMatchObject({ status: "parked", at: { status: "queued" } });
    expect(apply(cancelled, { type: "ResumeStream" }, tight).events).toEqual([{ type: "StreamResumed" }]);
  });

  it("is parked when its planning spent what the stream may spend", () => {
    const tight = PolicySchema.parse({ ...TEST_POLICY, budget: { streamUsd: 1 } });
    const costly = { ...NO_USAGE, costMicroUsd: 1_500_000 };
    const planned = told(started(opened(tight), tight).after, aPlan, tight, costly);
    expect(planned.events.map((event) => event.type)).toEqual(["StreamPlanned", "StreamParked"]);
    expect(planned.after).toMatchObject({ status: "parked", reason: "budget_exhausted" });
  });

  it("refuses a second opening, and a plan written by hand once it was opened", () => {
    const queued = opened();
    expect(apply(queued, { type: "OpenStream", intent: "Again." }, TEST_POLICY).events).toEqual([]);
    expect(
      apply(queued, { type: "PlanStream", intent: "Again.", plan: twoSteps }, TEST_POLICY).events,
    ).toEqual([]);
  });

  it("takes the plan once, however many times the planner reports it", () => {
    const planning = started(opened()).after;
    const report = { type: "ReportPlan", ask: askOf(planning), outcome: aPlan, usage: usageAt(1) } as const;
    const once = apply(planning, report, TEST_POLICY);
    expect(apply(once.after, report, TEST_POLICY).events).toEqual([]);
    expect(apply(started(once.after).after, report, TEST_POLICY).events).toEqual([]);
  });
});

describe("the steps of a stream, as its log brings them", () => {
  const brought = { type: "StreamPlanned", intent: "Sell books.", plan: twoSteps } as const;

  it("start a stream that did not exist, or one whose planning was under way", () => {
    expect(evolve(ABSENT, brought)).toMatchObject({ status: "ready", plan: twoSteps, spentMicroUsd: 0 });
    const planning = started(opened()).after;
    expect(evolve(planning, brought)).toMatchObject({ status: "ready", plan: twoSteps });
  });

  it("cannot follow a stream that waits to be planned or that has its steps already, and the log says which event", () => {
    const queued = opened();
    expect(evolve(queued, brought)).toEqual({
      status: "inconsistent",
      event: "StreamPlanned",
      previous: "queued",
    });
    const ready = evolve(ABSENT, brought);
    expect(evolve(ready, brought)).toEqual({
      status: "inconsistent",
      event: "StreamPlanned",
      previous: "ready",
    });
  });
});

describe("the planning of a stream, whatever is asked of it and in whatever order", () => {
  it("is tried at most as many times as a step is attempted when the planner gives no plan", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { after } of walk(steps, limits, picks, true)) {
          if (after.status === "queued" || after.status === "planning") {
            expect(after.failures).toBeLessThan(limits.maxAttemptsPerStep);
          }
        }
      }),
    );
  });

  it("ends with the steps that the planner gave, and never with others", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const { before, after } of walk(steps, limits, picks, true)) {
          if (before.status === "planning" && after.status === "ready") expect(after.plan).toEqual(steps);
        }
      }),
    );
  });
});
