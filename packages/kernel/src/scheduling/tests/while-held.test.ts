import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PlanSchema } from "../../plan/plan.ts";
import { NO_USAGE, type Route } from "../../plan/run.ts";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import { analystRoutingOf, runRoutingOf } from "../../policy/routing.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { type Instant, InstantSchema } from "../../shared/instant.ts";
import type { StreamEvent } from "../../state/events.ts";
import { holdsFrom } from "../../state/held.ts";
import { ABSENT, type Hold, type StreamState } from "../../state/state.ts";
import { plan, policy, route } from "../../testing/arbitraries.ts";
import { apply, lastState, walk } from "../../testing/walk.ts";
import {
  heldUntil,
  holdsInForce,
  holdsOf,
  nextRelease,
  type StreamSnapshot,
  selectStartable,
} from "../schedule.ts";

/** Streams in states that a real stream can reach, in the order they were created. */
const streams: fc.Arbitrary<StreamSnapshot[]> = fc
  .array(fc.tuple(plan, policy, fc.array(fc.nat(), { maxLength: 20 })), { maxLength: 12 })
  .map((walks) =>
    walks.map(([steps, limits, picks], index) => ({
      id: StreamIdSchema.parse(`stream-${index}`),
      state: lastState(walk(steps, limits, picks, false)),
    })),
  );

const seconds = (count: number) => InstantSchema.parse(count * 1_000);

/** An instant inside the time that the walks cover, so some holds are over and some are not. */
const now = fc.nat({ max: 30 }).map(seconds);

/** A policy whose route that implements names a route to use while it is held. */
const standingIn = fc.tuple(policy, route).map(([limits, other]) =>
  PolicySchema.parse({
    ...limits,
    routes: { ...limits.routes, implement: { ...limits.routes.implement, whileHeld: other } },
  }),
);

const FIRST = StreamIdSchema.parse("first");
const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);

/** A stream whose step waits for a start, as one that was just planned does, held as told. */
function readyStream(id: string, limits: Policy, hold?: Hold): StreamSnapshot {
  const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, limits).after;
  if (planned.status !== "ready") throw new Error(`a planned stream is ${planned.status}`);
  return { id: StreamIdSchema.parse(id), state: { ...planned, hold } };
}

/** A hold of exactly this route: of its model when it names one, and of its whole runtime when not. */
const holdOfRoute = (held: Route, until: Instant): Hold => ({
  runtime: held.runtime,
  ...(held.model === undefined ? {} : { model: held.model }),
  until,
  why: "You've hit your limit",
});

/** The go of the scheduler, with what it saw at that instant, and the event that it started the work with. */
function startedBy(
  state: StreamState,
  snapshots: readonly StreamSnapshot[],
  instant: Instant,
  limits: Policy,
) {
  const held = holdsInForce(snapshots, instant);
  const turn = apply(state, { type: "StartWork", held }, limits);
  const [started] = turn.events;
  return { turn, started };
}

function isPastForecast(state: StreamState): boolean {
  if (state.status !== "ready" || state.forecast === undefined) return false;
  return state.spentMicroUsd > state.forecast.costMicroUsd;
}

const isStart = (event: StreamEvent | undefined) =>
  event?.type === "RunStarted" || event?.type === "PlanningStarted";

describe("a route to use while the own route of a role is held", () => {
  it("never gets work started on a route held at that instant, by the scheduler and the go it gives", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const holds = holdsOf(snapshots);
        const byId = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot.state]));
        for (const id of selectStartable(snapshots, limits, at)) {
          const state = byId.get(id) ?? ABSENT;
          const { started } = startedBy(state, snapshots, at, limits);
          expect(started?.type === "AnalystAsked").toBe(isPastForecast(state));
          if (started === undefined || !("route" in started)) throw new Error("no start");
          expect(heldUntil(holds, started.route, at)).toBeUndefined();
        }
      }),
    );
  });

  it("takes the work when the own route is held and it is free, and the event says whom it stands in for", async () => {
    await fc.assert(
      fc.property(standingIn, fc.integer({ min: 1, max: 30 }), now, (limits, after, at) => {
        const { own, whileHeld } = runRoutingOf(limits, { rescued: false, contender: undefined });
        const ownHeld = holdOfRoute(own, InstantSchema.parse(at + seconds(after)));
        fc.pre(whileHeld !== undefined && heldUntil(holdsFrom([ownHeld]), whileHeld, at) === undefined);
        const snapshots = [readyStream("first", limits, ownHeld)];

        expect(selectStartable(snapshots, limits, at)).toEqual([FIRST]);
        const { turn, started } = startedBy(snapshots[0]?.state ?? ABSENT, snapshots, at, limits);
        expect(started).toStrictEqual({
          type: "RunStarted",
          step: 0,
          attempt: 1,
          route: whileHeld,
          standsInFor: own,
        });
        // At work on the other route, the stream still tells the scheduler that its own is held.
        const working = [{ id: FIRST, state: turn.after }];
        expect(heldUntil(holdsOf(working), own, at)).toBe(ownHeld.until);
        expect(nextRelease(working, at)).toBe(ownHeld.until);
      }),
    );
  });

  it("is never taken by a role that names none: such work starts on its own route or waits", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const own = runRoutingOf(limits, { rescued: false, contender: undefined }).own;
        const analyst = analystRoutingOf(limits).own;
        const routes = { ...limits.routes, implement: own, diagnose: analyst };
        const plain = PolicySchema.parse({ ...limits, routes });
        const waiting = [...snapshots, readyStream("last", plain)];
        const byId = new Map(waiting.map((snapshot) => [snapshot.id, snapshot.state]));
        for (const id of selectStartable(waiting, plain, at)) {
          const state = byId.get(id) ?? ABSENT;
          const { started } = startedBy(state, waiting, at, plain);
          if (isPastForecast(state)) {
            expect(started).toMatchObject({ type: "AnalystAsked", route: analyst });
            expect(started).not.toHaveProperty("standsInFor");
            continue;
          }
          expect(isStart(started)).toBe(true);
          if (state.status === "ready" && !state.rescued && state.contender === undefined) {
            expect(started).toStrictEqual({
              type: "RunStarted",
              step: state.step,
              attempt: state.attempt,
              route: own,
            });
          }
        }
      }),
    );
  });

  it("waits while both routes are held, until the earlier instant, and then takes the one that is free", async () => {
    const instant = fc.integer({ min: 1, max: 30 }).map(seconds);
    await fc.assert(
      fc.property(standingIn, instant, instant, (limits, ownUntil, otherUntil) => {
        const { own, whileHeld } = runRoutingOf(limits, { rescued: false, contender: undefined });
        if (whileHeld === undefined) throw new Error("the policy names no route to use while held");
        const held = [holdOfRoute(own, ownUntil), holdOfRoute(whileHeld, otherUntil)];
        const snapshots = [readyStream("first", limits, held[0]), readyStream("other", limits, held[1])];
        const holds = holdsFrom(held);
        const freedAt = (each: Route) => heldUntil(holds, each, seconds(0)) ?? seconds(0);
        const earlier = InstantSchema.parse(Math.min(freedAt(own), freedAt(whileHeld)));

        const before = InstantSchema.parse(earlier - 1);
        // The loop of boros wakes at that instant: a hold ends then.
        expect(nextRelease(snapshots, before)).toBe(earlier);
        expect(selectStartable(snapshots, limits, before)).not.toContain(FIRST);
        expect(selectStartable(snapshots, limits, earlier)).toContain(FIRST);
        const { started } = startedBy(snapshots[0]?.state ?? ABSENT, snapshots, earlier, limits);
        const ownFree = freedAt(own) <= earlier;
        expect(started).toMatchObject({ type: "RunStarted", route: ownFree ? own : whileHeld });
        expect(started).toStrictEqual(
          ownFree
            ? { type: "RunStarted", step: 0, attempt: 1, route: own }
            : { type: "RunStarted", step: 0, attempt: 1, route: whileHeld, standsInFor: own },
        );
      }),
    );
  });

  it("starts the planning of a stream on the route that stands in for the planner while it is held", () => {
    const planner = { runtime: "claude", model: "opus" };
    const other = { runtime: "claude", model: "sonnet" };
    const limits = PolicySchema.parse({
      routes: { implement: { runtime: "scripted" }, plan: { ...planner, whileHeld: other } },
    });
    const queued = apply(ABSENT, { type: "OpenStream", intent: "a request" }, limits).after;
    const waiting = [{ id: FIRST, state: { ...queued, hold: holdOfRoute(planner, seconds(60)) } }];
    const held = holdsInForce(waiting, seconds(5));

    expect(apply(queued, { type: "StartWork", held }, limits).events).toStrictEqual([
      { type: "PlanningStarted", route: other, standsInFor: planner },
    ]);
    // A go that says nothing of holds starts on the own route, as one always did.
    expect(apply(queued, { type: "StartWork" }, limits).events).toStrictEqual([
      { type: "PlanningStarted", route: planner },
    ]);
    // Once the hold is over, the own route takes the work again.
    const over = holdsInForce(waiting, seconds(60));
    expect(over).toEqual([]);
    expect(apply(queued, { type: "StartWork", held: over }, limits).events).toStrictEqual([
      { type: "PlanningStarted", route: planner },
    ]);
  });
});

describe("a stream that stood in for its own route", () => {
  it("keeps the hold of the other route once it starts on its own again, and tells the scheduler", () => {
    const own = { runtime: "claude", model: "opus" };
    const other = { runtime: "claude", model: "sonnet" };
    const limits = PolicySchema.parse({ routes: { implement: { ...own, whileHeld: other } } });
    const ownHeld = holdOfRoute(own, seconds(20));
    const ready = readyStream("first", limits, ownHeld).state;
    const held = (secondsSinceStart: number) =>
      holdsInForce([{ id: FIRST, state: ready }], seconds(secondsSinceStart));
    const standing = apply(ready, { type: "StartWork", held: held(5) }, limits).after;
    const refused = {
      kind: "postponed",
      until: seconds(40),
      why: "You've hit your limit",
      model: "sonnet",
    } as const;
    const report = { type: "ReportRun", ask: 1, outcome: refused, usage: NO_USAGE } as const;
    const waiting = apply(standing, report, limits).after;

    const back = apply(waiting, { type: "StartWork", held: held(20) }, limits);
    expect(back.events).toStrictEqual([{ type: "RunStarted", step: 0, attempt: 1, route: own }]);
    const known = holdsOf([{ id: FIRST, state: back.after }]).get("claude");
    expect([known?.get("opus"), known?.get("sonnet")]).toEqual([seconds(20), seconds(40)]);
  });
});
