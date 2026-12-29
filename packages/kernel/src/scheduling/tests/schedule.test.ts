import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PlanSchema } from "../../plan/plan.ts";
import { NO_USAGE, type Route } from "../../plan/run.ts";
import { type Policy, PolicySchema } from "../../policy/policy.ts";
import {
  analystRoutingOf,
  planRoutingOf,
  type Routing,
  routeOf,
  runRoutingOf,
} from "../../policy/routing.ts";
import { StreamIdSchema } from "../../shared/ids.ts";
import { type Instant, InstantSchema } from "../../shared/instant.ts";
import { ABSENT, type Hold, type StreamState, wantsPlace } from "../../state/state.ts";
import { hold, plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { apply, askOf, instantAt, lastState, walk } from "../../testing/walk.ts";
import { holdsOf, nextRelease, type StreamSnapshot, selectStartable } from "../schedule.ts";

/** Streams in states that a real stream can reach, in the order they were created. */
const streams: fc.Arbitrary<StreamSnapshot[]> = fc
  .array(fc.tuple(plan, policy, fc.array(fc.nat(), { maxLength: 20 })), { maxLength: 12 })
  .map((walks) =>
    walks.map(([steps, limits, picks], index) => ({
      id: StreamIdSchema.parse(`stream-${index}`),
      state: lastState(walk(steps, limits, picks, false)),
    })),
  );

/** An instant inside the time that the walks cover, so some holds are over and some are not. */
const now = fc.nat({ max: 30 }).map(instantAt);

const holding = (snapshots: readonly StreamSnapshot[], instant: Instant) =>
  snapshots.filter((s) => wantsPlace(s.state, instant)).length;

/** Whether a stream waits for the scheduler: to plan it, or to start its next step. */
const waitsForAStart = (state: StreamState) => state.status === "ready" || state.status === "queued";

/** The routes that the next work of a waiting stream goes to: its own, and the one to use while that is held. */
function routingFor(state: StreamState, limits: Policy): Routing {
  if (state.status === "queued") return planRoutingOf(limits);
  const forecast = state.status === "ready" ? state.forecast : undefined;
  if (state.status === "ready" && forecast && state.spentMicroUsd > forecast.costMicroUsd) {
    return analystRoutingOf(limits);
  }
  return runRoutingOf(limits, state.status === "ready" ? state : { rescued: false, contender: undefined });
}

/** Every hold that the streams keep, as each stream keeps it: the one it waits for, and those it keeps aside. */
const holdsIn = (snapshots: readonly StreamSnapshot[]): Hold[] =>
  snapshots.flatMap(({ state }) => [
    ...("hold" in state && state.hold ? [state.hold] : []),
    ...((state.status === "analyzing" || state.status === "replanning") && state.holdOfRun
      ? [state.holdOfRun]
      : []),
    ...("otherHolds" in state ? state.otherHolds : []),
  ]);

/** Whether work of a role waits at an instant: its own route is held, and so is the one to use while it is. */
const bothWait = (holds: readonly Hold[], { own, whileHeld }: Routing, instant: Instant) =>
  [own, ...(whileHeld ? [whileHeld] : [])].every((route) =>
    holds.some((held) => keepsWaiting(held, route, instant)),
  );

/** The same policy, with a route that implements and names no other route to use while it is held. */
const ownOnly = (limits: Policy) =>
  PolicySchema.parse({
    ...limits,
    routes: { ...limits.routes, implement: routeOf(limits, { rescued: false, contender: undefined }) },
  });

/** Whether a hold keeps a route waiting at an instant: one of its whole runtime, or of its exact model. */
const keepsWaiting = (hold: Hold, route: Route, instant: Instant) =>
  hold.until > instant &&
  hold.runtime === route.runtime &&
  (hold.model === undefined || hold.model === route.model);

/** The instant at which each runtime, and each model of a runtime, is free of every stream that holds it. */
function latestByRoute(holds: readonly Hold[]): Map<string, number> {
  const latest = new Map<string, number>();
  for (const { runtime, model, until } of holds) {
    const key = `${runtime} ${model ?? "(every model)"}`;
    latest.set(key, Math.max(latest.get(key) ?? until, until));
  }
  return latest;
}

const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);

/** A stream whose step waits for a start, as one that was just planned does, held as told. */
function readyStream(id: string, limits: Policy, hold?: Hold): StreamSnapshot {
  const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, limits).after;
  if (planned.status !== "ready") throw new Error(`a planned stream is ${planned.status}`);
  return { id: StreamIdSchema.parse(id), state: { ...planned, hold } };
}

/** A stream that waits for a start, first in the line, and others behind it that keep the holds. */
const line = (limits: Policy, holds: readonly Hold[]) => [
  readyStream("first", limits),
  ...holds.map((held, index) => readyStream(`held-${index}`, limits, held)),
];

describe("the scheduler", () => {
  it("never starts more streams than the policy leaves room for", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const started = selectStartable(snapshots, limits, at).length;
        const room = Math.max(0, limits.maxConcurrentStreams - holding(snapshots, at));
        expect(started).toBeLessThanOrEqual(room);
      }),
    );
  });

  it("never makes the streams that hold a place pass the limit of the policy with the ones it starts", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const started = selectStartable(snapshots, limits, at);
        const after = snapshots.map(({ id, state }) => ({
          id,
          state: started.includes(id) ? apply(state, { type: "StartWork" }, limits).after : state,
        }));
        expect(holding(after, at)).toBe(holding(snapshots, at) + started.length);
        if (started.length > 0) expect(holding(after, at)).toBeLessThanOrEqual(limits.maxConcurrentStreams);
      }),
    );
  });

  it("starts only streams that are ready, in the order they were created and each one once", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const ready = snapshots.filter((s) => waitsForAStart(s.state)).map((s) => s.id);
        const started = selectStartable(snapshots, limits, at);
        expect(new Set(started).size).toBe(started.length);
        expect(ready.filter((id) => started.includes(id))).toEqual(started);
      }),
    );
  });

  it("leaves a ready stream waiting only when there is no room or its route is on hold", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const started = selectStartable(snapshots, limits, at);
        const room = Math.max(0, limits.maxConcurrentStreams - holding(snapshots, at));
        const holds = holdsIn(snapshots);
        for (const { id, state } of snapshots) {
          if (!waitsForAStart(state) || started.includes(id)) continue;
          expect(bothWait(holds, routingFor(state, limits), at) || started.length === room).toBe(true);
        }
      }),
    );
  });

  it("schedules streams that name no other as before: the oldest on a free route, up to the room left", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, instant) => {
        const holds = holdsIn(snapshots);
        const mayStart = snapshots.filter(
          ({ state }) => waitsForAStart(state) && !bothWait(holds, routingFor(state, limits), instant),
        );
        const room = Math.max(0, limits.maxConcurrentStreams - holding(snapshots, instant));
        expect(selectStartable(snapshots, limits, instant)).toEqual(
          mayStart.slice(0, room).map(({ id }) => id),
        );
      }),
    );
  });

  it("never starts a stream whose route, and the one to use while it is held, are both held", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const holds = holdsIn(snapshots);
        const byId = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot.state]));
        for (const id of selectStartable(snapshots, limits, at)) {
          expect(bothWait(holds, routingFor(byId.get(id) ?? ABSENT, limits), at)).toBe(false);
        }
      }),
    );
  });

  it("starts a stream exactly when no hold in force is of its whole runtime or of its own model", async () => {
    await fc.assert(
      fc.property(policy.map(ownOnly), fc.array(hold, { maxLength: 6 }), now, (limits, holds, at) => {
        const route = routeOf(limits, { rescued: false, contender: undefined });
        const ofItsRuntime = holds.map((held, index) =>
          index % 2 === 0 ? { ...held, runtime: route.runtime } : held,
        );
        const held = ofItsRuntime.some((each) => keepsWaiting(each, route, at));
        expect(
          selectStartable(line(limits, ofItsRuntime), limits, at).includes(StreamIdSchema.parse("first")),
        ).toBe(!held);
      }),
    );
  });

  it("lets a route start while other models of its runtime, or none of them, are held alone", async () => {
    await fc.assert(
      fc.property(policy, fc.array(hold, { maxLength: 6 }), now, (limits, holds, at) => {
        const route = routeOf(limits, { rescued: false, contender: undefined });
        const ofOtherModels = holds
          .filter((held) => held.model !== undefined && held.model !== route.model)
          .map((held) => ({ ...held, runtime: route.runtime }));
        expect(selectStartable(line(limits, ofOtherModels), limits, at)).toContain("first");
      }),
    );
  });

  it("keeps every route of a runtime waiting while the whole runtime is held", async () => {
    await fc.assert(
      fc.property(
        policy.map(ownOnly),
        hold,
        fc.array(hold, { maxLength: 6 }),
        now,
        (limits, whole, holds, at) => {
          const route = routeOf(limits, { rescued: false, contender: undefined });
          const ofTheRuntime = { runtime: route.runtime, until: whole.until, why: whole.why };
          fc.pre(ofTheRuntime.until > at);
          expect(selectStartable(line(limits, [...holds, ofTheRuntime]), limits, at)).not.toContain("first");
        },
      ),
    );
  });

  it("keeps nothing waiting once the instant of every hold has passed", async () => {
    await fc.assert(
      fc.property(policy, fc.array(hold, { maxLength: 6 }), now, (limits, holds, at) => {
        const passed = holds.map((held) => ({
          ...held,
          until: InstantSchema.parse(Math.min(held.until, at)),
        }));
        const room = Math.min(limits.maxConcurrentStreams, passed.length + 1);
        expect(selectStartable(line(limits, passed), limits, at)).toHaveLength(room);
      }),
    );
  });

  it("knows when the next hold ends, and that nothing waits after that", async () => {
    await fc.assert(
      fc.property(streams, now, (snapshots, at) => {
        const release = nextRelease(snapshots, at);
        const pending = [...latestByRoute(holdsIn(snapshots)).values()].filter((until) => until > at);
        if (release === undefined) {
          expect(pending).toEqual([]);
        } else {
          expect(release).toBe(Math.min(...pending));
        }
      }),
    );
  });

  it("starts no run on a runtime that refused a review, until the instant it gave", () => {
    const room = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 2, review: { fromTier: "T0" } });
    const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, room);
    // The first answer to each thing the stream asks: a start, a run, its gates, its commit, its change.
    const reviewing = lastState(walk(onePlan, room, [0, 0, 0, 0, 0], false));
    expect(reviewing.status).toBe("reviewing");
    const refusal = { kind: "postponed", until: instantAt(40), why: "out of quota" } as const;
    const report = {
      type: "ReportReview",
      ask: askOf(reviewing),
      outcome: refusal,
      usage: NO_USAGE,
    } as const;
    const snapshots = [
      { id: StreamIdSchema.parse("reviewed"), state: apply(reviewing, report, room).after },
      { id: StreamIdSchema.parse("waiting"), state: planned.after },
    ];

    expect(holdsOf(snapshots).get("scripted")?.get(undefined)).toBe(instantAt(40));
    expect(selectStartable(snapshots, room, instantAt(10))).toEqual([]);
    expect(selectStartable(snapshots, room, instantAt(40))).toEqual([StreamIdSchema.parse("waiting")]);
  });

  it("waits for the latest instant when the same runtime refused two streams", () => {
    const refusedUntil = (id: string, seconds: number): StreamSnapshot => {
      const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, TEST_POLICY);
      const running = apply(planned.after, { type: "StartWork" }, TEST_POLICY).after;
      const outcome = { kind: "postponed", until: instantAt(seconds), why: "out of quota" } as const;
      const report = { type: "ReportRun", ask: askOf(running), outcome, usage: NO_USAGE } as const;
      return { id: StreamIdSchema.parse(id), state: apply(running, report, TEST_POLICY).after };
    };
    const snapshots = [refusedUntil("first", 50), refusedUntil("second", 20)];

    expect(holdsOf(snapshots).get("scripted")?.get(undefined)).toBe(instantAt(50));
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(30))).toEqual([]);
    expect(nextRelease(snapshots, instantAt(30))).toBe(instantAt(50));
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(50))).toHaveLength(2);
    // A hold that ends at this very instant is over: nothing is left to wake for.
    expect(nextRelease(snapshots, instantAt(50))).toBeUndefined();
  });
});
