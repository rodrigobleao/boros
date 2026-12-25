import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import { holdsOf } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { TEST_POLICY } from "../testing/arbitraries.ts";
import {
  addressed,
  cancel,
  effectsOfTurn,
  gaveUp,
  noPlan,
  passed,
  planned,
  plannedAs,
  ran,
  resume,
  SEALED,
  sealed,
  start,
  stoppedDiagnosis,
  stoppedPlan,
  TWO_STEPS,
  told,
} from "../testing/telling.ts";
import { apply, askOf, instantAt, usageAt } from "../testing/walk.ts";
import { decide } from "./decide.ts";
import { StreamEventSchema } from "./events.ts";
import { evolve } from "./evolve.ts";
import { PlanSchema } from "./plan.ts";
import { NO_USAGE } from "./run.ts";
import type { StreamState } from "./state.ts";

const strongest = { runtime: "claude", model: "the-strongest" };
const planner = { runtime: "claude", model: "the-planner" };
const GAVE_UP = { kind: "run_failed", why: "it does not build" } as const;

function naming(routes: object, rest: object = {}): Policy {
  return PolicySchema.parse({
    ...TEST_POLICY,
    maxAttemptsPerStep: 1,
    ...rest,
    routes: { ...TEST_POLICY.routes, plan: planner, ...routes },
  });
}

/** The policy as it comes, but for one attempt at a step: when that fails, what is left is planned again. */
const DEFAULT = naming({});
const _WITH_DIAGNOSIS = naming({ diagnose: strongest });

const SMALLER = PlanSchema.parse([
  { title: "Add the model", instructions: "Only the model." },
  { title: "Add the endpoint", instructions: "Only the endpoint." },
]);
const _steps = (count: number) =>
  PlanSchema.parse(
    Array.from({ length: count }, (_, at) => ({ title: `Part ${at}`, instructions: "Do it." })),
  );

/** A stream of two steps whose second step nothing finished, waiting for a new plan of what is left. */
function replanning(limits: Policy = DEFAULT, plan = TWO_STEPS): StreamState {
  return told(limits, planned(limits, plan), start, ran, passed, sealed, start, gaveUp).after;
}

const postponed = {
  type: "ReportPlan",
  ask: 0,
  outcome: { kind: "postponed", until: instantAt(40), why: "out of quota" },
  usage: usageAt(1),
};

describe("a stream that waits for a new plan of what is left", () => {
  it("has everything the policy allows once more when it is taken up again, a new plan included", () => {
    const parked = told(DEFAULT, replanning(), postponed, noPlan).after;
    const again = told(DEFAULT, parked, resume);
    expect(again.after).toMatchObject({
      status: "ready",
      step: 1,
      attempt: 1,
      replans: 0,
      feedback: GAVE_UP,
    });
    expect(again.after).not.toHaveProperty("failure");
    const failed = told(DEFAULT, again.after, start, gaveUp);
    expect(failed.events.map((event) => event.type)).toEqual(["RunFailed", "ReplanningStarted"]);
    // The planner that was waited for is not waited for any more once it answered.
    expect(parked).toMatchObject({ at: { status: "replanning", hold: undefined } });
  });

  it("may be planned again once more after it was taken up, though it was planned again before", () => {
    const planned = told(DEFAULT, replanning(), plannedAs(SMALLER));
    const parked = told(DEFAULT, planned.after, start, gaveUp);
    expect(parked.after).toMatchObject({ status: "parked", at: { replans: 1 } });
    const again = told(DEFAULT, parked.after, resume);
    expect(again.after).toMatchObject({ status: "ready", replans: 0 });
    const failed = told(DEFAULT, again.after, start, gaveUp);
    expect(failed.events.map((event) => event.type)).toEqual(["RunFailed", "ReplanningStarted"]);
  });

  it("waits for the planner when it cannot take the work, and asks again not before the instant it gave", () => {
    const before = replanning();
    const turn = told(DEFAULT, before, postponed);
    expect(turn.events).toEqual([
      {
        type: "ReplanningPostponed",
        runtime: "claude",
        until: instantAt(40),
        why: "out of quota",
        usage: usageAt(1),
      },
    ]);
    const hold = { runtime: "claude", until: instantAt(40), why: "out of quota" };
    expect(turn.after).toMatchObject({ status: "replanning", hold, spentMicroUsd: usageAt(1).costMicroUsd });
    expect(askOf(turn.after)).toBe(askOf(before) + 1);
    expect(effectsOfTurn(turn)).toMatchObject([
      { kind: "ReplanWork", ask: askOf(turn.after), notBefore: instantAt(40) },
    ]);
    expect(
      holdsOf([{ id: StreamIdSchema.parse("held"), state: turn.after }])
        .get("claude")
        ?.get(undefined),
    ).toBe(instantAt(40));
  });

  it("is parked when the new plan took the last of its money, since the first of the new steps needs a run", () => {
    const tight = naming({}, { budget: { streamUsd: 0.05 } });
    const costly = { ...plannedAs(SMALLER), usage: { ...NO_USAGE, costMicroUsd: 50_000 } };
    const turn = told(tight, replanning(tight), costly);
    expect(turn.events).toMatchObject([
      { type: "StreamReplanned" },
      { type: "StreamParked", reason: "budget_exhausted" },
    ]);
    const cheaper = { ...plannedAs(SMALLER), usage: { ...NO_USAGE, costMicroUsd: 49_999 } };
    expect(told(tight, replanning(tight), cheaper).events).toMatchObject([{ type: "StreamReplanned" }]);
  });

  it("is stopped like any work of an agent, and the new plan is asked again when the stream is taken up", () => {
    const before = replanning();
    const stopping = told(DEFAULT, before, cancel);
    expect(stopping.after).toMatchObject({ status: "stopping", at: { status: "replanning" } });
    expect(apply(stopping.after, addressed(stopping.after, stoppedDiagnosis), DEFAULT).events).toEqual([]);

    const stopped = told(DEFAULT, stopping.after, stoppedPlan);
    expect(stopped.events).toMatchObject([
      { type: "WorkStopped" },
      { type: "StreamParked", reason: "cancelled" },
    ]);
    const again = told(DEFAULT, stopped.after, resume);
    expect(again.after).toMatchObject({ status: "replanning", failure: GAVE_UP, route: planner });
    expect(effectsOfTurn(again)).toMatchObject([{ kind: "ReplanWork", ask: askOf(again.after), step: 1 }]);
  });

  it("is not planned again by taking it up when it has nothing left to spend", () => {
    const tight = naming({}, { budget: { streamUsd: 0.05 } });
    const lastWord = { ...stoppedPlan, usage: { ...NO_USAGE, costMicroUsd: 50_000 } };
    const stopped = told(tight, replanning(tight), cancel, lastWord).after;
    expect(decide(stopped, { type: "ResumeStream" }, tight)).toEqual({
      ok: false,
      refusal: { reason: "budget_exhausted", status: "parked" },
    });
  });

  it("is planned again as a fact that the log takes and gives back, and only from where a new plan was asked", () => {
    const events = [
      { type: "ReplanningStarted", step: 1, feedback: GAVE_UP, route: planner },
      { type: "StreamReplanned", step: 1, steps: SMALLER, assumptions: [], usage: NO_USAGE },
      { type: "ReplanningFailed", why: "nothing", usage: NO_USAGE },
      { type: "ReplanningPostponed", runtime: "claude", until: 40, why: "quota", usage: NO_USAGE },
    ];
    for (const event of events) expect(StreamEventSchema.parse(event)).toEqual(event);

    const ready = planned();
    const started = { type: "ReplanningStarted", step: 0, feedback: GAVE_UP, route: planner } as const;
    expect(evolve(ready, started)).toMatchObject({ status: "inconsistent", previous: "ready" });
    const merged = { status: "merged", commit: SEALED, trunk: { kind: "asked", reading: 1 } } as const;
    const failed = { type: "ReplanningFailed", why: "nothing", usage: NO_USAGE } as const;
    expect(evolve(merged, failed)).toMatchObject({ status: "inconsistent", event: "ReplanningFailed" });
  });
});
