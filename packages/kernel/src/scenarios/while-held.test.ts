import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { effectsAfter } from "../effects/effects.ts";
import { PlanSchema } from "../plan/plan.ts";
import { NO_USAGE, type Route } from "../plan/run.ts";
import { type Policy, PolicySchema } from "../policy/policy.ts";
import {
  analystRoutingOf,
  diagnoseRoutingOf,
  planRoutingOf,
  reviewRoutingOf,
  routingOf,
  runRoutingOf,
} from "../policy/routing.ts";
import { holdsOf } from "../scheduling/schedule.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import type { StreamCommand } from "../state/commands.ts";
import { type StreamEvent, StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { analyzing, policyWithForecastOfOneDollar } from "../testing/past-forecast.ts";
import { apply, askOf, commitNumber, instantAt, type Turn, walk } from "../testing/walk.ts";

const choices = fc.array(fc.nat(), { maxLength: 120, size: "max" });

const opus = { runtime: "claude", model: "opus" };
const sonnet = { runtime: "claude", model: "sonnet" };
const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);

/** One attempt a step, every change read, and each rung that only asks on opus, with sonnet while it is held. */
const LIMITS = PolicySchema.parse({
  maxAttemptsPerStep: 1,
  routes: { implement: { runtime: "scripted" }, review: { ...opus, whileHeld: sonnet } },
  review: { fromTier: "T0" },
});

function through(limits: Policy, commands: (state: StreamState) => StreamCommand[]): StreamState {
  let state = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, limits).after;
  for (const told of commands(state)) state = apply(state, told, limits).after;
  return state;
}

/** Each thing a stream asks again with the same route once it was put off, reached the shortest way. */
const ASKS = {
  review: {
    limits: LIMITS,
    report: "ReportReview",
    reach: (limits: Policy) => {
      let state = through(limits, () => []);
      const steps: ((ask: number) => StreamCommand)[] = [
        () => ({ type: "StartWork" }),
        (ask) => ({
          type: "ReportRun",
          ask,
          outcome: { kind: "succeeded", summary: "done" },
          usage: NO_USAGE,
        }),
        (ask) => ({ type: "ReportGates", ask, outcome: { kind: "passed" } }),
        (ask) => ({ type: "ReportSeal", ask, commit: commitNumber(1) }),
        (ask) => ({ type: "ReportChange", ask, change: { paths: ["src/a.ts"], lines: 3 } }),
      ];
      for (const step of steps) state = apply(state, step(askOf(state)), limits).after;
      return state;
    },
  },
  diagnosis: {
    limits: PolicySchema.parse({
      ...LIMITS,
      routes: { ...LIMITS.routes, diagnose: { ...opus, whileHeld: sonnet } },
    }),
    report: "ReportDiagnosis",
    reach: (limits: Policy) => failedOnce(limits),
  },
  replanning: {
    limits: PolicySchema.parse({
      ...LIMITS,
      routes: { ...LIMITS.routes, plan: { ...opus, whileHeld: sonnet } },
    }),
    report: "ReportPlan",
    reach: (limits: Policy) => failedOnce(limits),
  },
  "reading of the spending": {
    limits: PolicySchema.parse({
      ...LIMITS,
      maxAttemptsPerStep: 2,
      routes: { ...LIMITS.routes, diagnose: { ...opus, whileHeld: sonnet } },
    }),
    report: "ReportAnalysis",
    reach: (limits: Policy) => analyzing(policyWithForecastOfOneDollar(limits, limits.routes)),
  },
} as const;

function failedOnce(limits: Policy): StreamState {
  const ready = through(limits, () => []);
  const running = apply(ready, { type: "StartWork" }, limits).after;
  const outcome = { kind: "failed", why: "the agent gave up" } as const;
  const usage = { ...NO_USAGE, turns: 1 };
  return apply(running, { type: "ReportRun", ask: askOf(running), outcome, usage }, limits).after;
}

type Ask = (typeof ASKS)[keyof typeof ASKS];

/** What the model that was asked answered when it could not take the work. */
function refusedBy(ask: Ask, state: StreamState, model: string, seconds: number): Turn {
  const outcome = {
    kind: "postponed",
    until: instantAt(seconds),
    why: "You've hit your limit",
    model,
  } as const;
  const report = { type: ask.report, ask: askOf(state), outcome, usage: NO_USAGE } as const;
  return apply(state, report, ask.limits);
}

/** The route that the one effect of a turn asks, and the instant it waits for. */
function askedBy(turn: Turn) {
  const [effect] = effectsAfter(turn.before, turn.events).effects;
  if (effect === undefined || !("route" in effect)) throw new Error("the turn asked nothing of a route");
  return { route: effect.route, notBefore: "notBefore" in effect ? effect.notBefore : undefined };
}

describe.each(Object.entries(ASKS))("a %s that its model put off", (_, ask) => {
  it("goes to the other route of its role without waiting, and says whom that one stands in for", () => {
    const refused = refusedBy(ask, ask.reach(ask.limits), "opus", 60);
    const [event] = refused.events;
    expect(event).toMatchObject({
      model: "opus",
      until: instantAt(60),
      movesTo: { route: sonnet, standsInFor: opus },
    });
    expect(StreamEventSchema.parse(event)).toStrictEqual(event);
    expect(askedBy(refused)).toEqual({ route: sonnet, notBefore: undefined });
    // The stream tells the scheduler of the hold of its own model while the other route works.
    const held = holdsOf([{ id: StreamIdSchema.parse("held"), state: refused.after }]);
    expect(held.get("claude")?.get("opus")).toBe(instantAt(60));
  });

  it("refused there too, waits for the first of the two instants, and then asks the route that is free", () => {
    const moved = refusedBy(ask, ask.reach(ask.limits), "opus", 60).after;

    const later = refusedBy(ask, moved, "sonnet", 90);
    expect(later.events[0]).toMatchObject({ model: "sonnet", movesTo: { route: opus } });
    expect(later.events[0]).not.toHaveProperty("movesTo.standsInFor");
    expect(askedBy(later)).toEqual({ route: opus, notBefore: instantAt(60) });
    const both = holdsOf([{ id: StreamIdSchema.parse("held"), state: later.after }]).get("claude");
    expect([both?.get("opus"), both?.get("sonnet")]).toEqual([instantAt(60), instantAt(90)]);

    // Refused again on its own, later than the other: the other ends first now.
    const again = refusedBy(ask, later.after, "opus", 120);
    expect(again.events[0]).toMatchObject({ movesTo: { route: sonnet, standsInFor: opus } });
    expect(askedBy(again)).toEqual({ route: sonnet, notBefore: instantAt(90) });

    const sooner = refusedBy(ask, moved, "sonnet", 30);
    expect(sooner.events[0]).not.toHaveProperty("movesTo");
    expect(askedBy(sooner)).toEqual({ route: sonnet, notBefore: instantAt(30) });
  });

  it("waits for its own model when its role names no other route", () => {
    const routes = Object.fromEntries(
      Object.entries(ask.limits.routes).map(([name, held]) => [
        name,
        Array.isArray(held) ? held : held && routingOf(held).own,
      ]),
    );
    const limits = PolicySchema.parse({ ...ask.limits, routes });
    const refused = refusedBy({ ...ask, limits }, ask.reach(limits), "opus", 60);
    expect(refused.events[0]).not.toHaveProperty("movesTo");
    expect(askedBy(refused)).toEqual({ route: opus, notBefore: instantAt(60) });
  });
});

/** The routes of the role whose work an event starts or moves, as the policy names them. */
function roleOf(event: StreamEvent, before: StreamState, limits: Policy) {
  if (event.type === "PlanningStarted" || event.type === "ReplanningPostponed") return planRoutingOf(limits);
  if (event.type === "RunStarted" && before.status === "ready") return runRoutingOf(limits, before);
  if (event.type === "DiagnosisPostponed") return diagnoseRoutingOf(limits);
  if (event.type === "AnalystAsked" || event.type === "AnalystPostponed") return analystRoutingOf(limits);
  if (event.type === "ReviewPostponed") return reviewRoutingOf(limits);
  return undefined;
}

/** The route an event sends work to, and the one it says that route stands in for. */
function standingOf(event: StreamEvent): { route: Route; standsInFor: Route | undefined } | undefined {
  if (event.type === "PlanningStarted" || event.type === "RunStarted" || event.type === "AnalystAsked") {
    return { route: event.route, standsInFor: event.standsInFor };
  }
  if ("movesTo" in event && event.movesTo) return { standsInFor: undefined, ...event.movesTo };
  return undefined;
}

/** What a turn says of the routes it sends work to: each is the own route of its role, or the one the role names. */
function expectOnlyItsRole(turn: Turn, limits: Policy): void {
  for (const event of turn.events) {
    const went = standingOf(event);
    const role = roleOf(event, turn.before, limits);
    if (went === undefined || role === undefined) continue;
    expect(went.route).toStrictEqual(went.standsInFor === undefined ? role.own : role.whileHeld);
    if (went.standsInFor !== undefined) expect(went.standsInFor).toStrictEqual(role.own);
    expect(StreamEventSchema.parse(event)).toStrictEqual(event);
  }
}

const plainly = policy.map((limits) => {
  const routes = Object.fromEntries(
    Object.entries(limits.routes).map(([name, held]) => [
      name,
      Array.isArray(held) ? held.map((each) => routingOf(each).own) : held && routingOf(held).own,
    ]),
  );
  return PolicySchema.parse({ ...limits, routes });
});

const WALKS_THAT_REACH_A_NEW_PLAN_WHILE_THE_RUN_IS_HELD = { numRuns: 2_500, seed: 1 };

type Ready = Extract<StreamState, { status: "ready" }>;

function* newPlansAskedByAnalyst(turns: readonly Turn[]): Generator<{ before: Ready; after: Ready }> {
  let asked: Ready | undefined;
  for (const { before, events, after } of turns) {
    const [first] = events;
    if (before.status === "ready") asked = first?.type === "AnalystAsked" ? before : undefined;
    if (asked && first?.type === "StreamReplanned" && after.status === "ready")
      yield { before: asked, after };
  }
}

describe("the route to use while the own route of a role is held", () => {
  it("is the only one that work of a role goes to besides its own, and work on it says so", async () => {
    await fc.assert(
      fc.property(plan, policy, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) expectOnlyItsRole(turn, limits);
      }),
    );
  });

  it("is never taken by a policy that names none: nothing stands in, and no ask moves", async () => {
    await fc.assert(
      fc.property(plan, plainly, choices, (steps, limits, picks) => {
        for (const turn of walk(steps, limits, picks, true)) {
          for (const event of turn.events) {
            expect(event).not.toHaveProperty("standsInFor");
            expect(event).not.toHaveProperty("movesTo");
          }
          if ("otherHolds" in turn.after) expect(turn.after.otherHolds).toEqual([]);
        }
      }),
    );
  });

  it("leaves no hold aside when a policy names none, also once an analyst has the rest planned again while the run is held", async () => {
    const drawn = await fc.sample(
      fc.tuple(plan, plainly, choices),
      WALKS_THAT_REACH_A_NEW_PLAN_WHILE_THE_RUN_IS_HELD,
    );
    const walks = drawn.map(([steps, limits, picks]) => walk(steps, limits, picks, true));
    const aside = walks.flat().flatMap(({ after }) => ("otherHolds" in after ? after.otherHolds : []));
    expect(aside).toEqual([]);
    const plannedAgain = walks.flatMap((turns) => [...newPlansAskedByAnalyst(turns)]);
    for (const { before, after } of plannedAgain) expect(after.hold).toEqual(before.hold);
    expect(plannedAgain.filter(({ before }) => before.hold !== undefined)).not.toEqual([]);
  });
});
