import { describe, expect, it } from "vitest";
import { isOpen } from "../../scheduling/open.ts";
import { revisitAt } from "../../scheduling/revisit.ts";
import {
  PLANNER_ROUTE,
  policyWithForecastOfOneDollar,
  replanningForAnalyst,
} from "../../testing/past-forecast.ts";
import {
  cancel,
  effectsOfTurn,
  noPlan,
  ONE_STEP,
  plannedAs,
  resume,
  stoppedPlan,
  TWO_STEPS,
  told,
} from "../../testing/telling.ts";
import { askOf, instantAt, usageAt } from "../../testing/walk.ts";
import { MAX_STEPS, PlanSchema } from "../plan.ts";

const LIMITS = policyWithForecastOfOneDollar({}, { plan: PLANNER_ROUTE });
const ASKED_BY_ANALYST = {
  kind: "asked_by_analyst",
  why: "Each step left builds what the first one built.",
};
const NONE_CAME = "A new plan of what was left was asked for, and none came.";
const AS_MANY_STEPS_AS_A_STREAM_HOLDS = PlanSchema.parse(
  Array.from({ length: MAX_STEPS }, (_, place) => ({ title: `Part ${place}`, instructions: "Do it." })),
);

describe("a new plan that an analyst asked for and that does not come", () => {
  it.each([
    ["gave none", noPlan, "nothing"],
    [
      "gave one longer than a stream holds",
      plannedAs(AS_MANY_STEPS_AS_A_STREAM_HOLDS),
      "The new plan makes the stream 21 steps long, and a stream holds 20.",
    ],
  ])("parks the stream as not planned, with the reason, when the planner %s", (_what, report, why) => {
    const turn = told(LIMITS, replanningForAnalyst(LIMITS), report);
    expect(turn.events).toEqual([
      { type: "ReplanningFailed", why, usage: usageAt(1) },
      { type: "StreamParked", reason: "planning_failed", detail: `${NONE_CAME} ${why}` },
    ]);
  });

  it("has boros take the stream up by itself, and the same asked of the planner again", () => {
    const parked = told(LIMITS, replanningForAnalyst(LIMITS), noPlan).after;
    expect(isOpen(parked)).toBe(true);
    const stopped = { reason: "planning_failed", at: instantAt(1), revisits: 0 } as const;
    expect(revisitAt(stopped, LIMITS)).toBeDefined();
    const again = told(LIMITS, parked, resume);
    expect(again.after).toMatchObject({ status: "replanning", step: 1, failure: ASKED_BY_ANALYST });
    expect(effectsOfTurn(again)).toMatchObject([
      { kind: "ReplanWork", ask: askOf(again.after), step: 1, feedback: ASKED_BY_ANALYST },
    ]);
    expect(told(LIMITS, again.after, plannedAs(ONE_STEP)).after).toMatchObject({
      status: "ready",
      plan: [TWO_STEPS[0], ...ONE_STEP],
      replans: 0,
    });
  });

  it("is waited for when the planner is put off, and asked again at the instant that it gave", () => {
    const outcome = { kind: "postponed", until: instantAt(40), why: "out of quota" };
    const turn = told(LIMITS, replanningForAnalyst(LIMITS), { ...noPlan, outcome });
    expect(turn.events).toMatchObject([{ type: "ReplanningPostponed", until: instantAt(40) }]);
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "ReplanWork", notBefore: instantAt(40), feedback: ASKED_BY_ANALYST },
    ]);
    expect(told(LIMITS, turn.after, plannedAs(ONE_STEP)).after).toMatchObject({
      status: "ready",
      replans: 0,
    });
  });

  it("is asked again once a stream that was cancelled while its planner worked is taken up", () => {
    const stopping = told(LIMITS, replanningForAnalyst(LIMITS), cancel);
    expect(stopping.after).toMatchObject({ status: "stopping", at: { status: "replanning" } });
    const stopped = told(LIMITS, stopping.after, stoppedPlan);
    expect(stopped.events).toMatchObject([
      { type: "WorkStopped" },
      { type: "StreamParked", reason: "cancelled" },
    ]);
    expect(effectsOfTurn(told(LIMITS, stopped.after, resume))).toMatchObject([
      { kind: "ReplanWork", step: 1, feedback: ASKED_BY_ANALYST },
    ]);
  });
});
