import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema, plannerOf, routeOf } from "../policy/policy.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { apply, askOf, instantAt, lastState, walk } from "../testing/walk.ts";
import { PlanSchema } from "../work/plan.ts";
import { NO_USAGE } from "../work/run.ts";
import { ABSENT, isInFlight, type StreamState } from "../work/state.ts";
import { holdsOf, nextRelease, type StreamSnapshot, selectStartable } from "./schedule.ts";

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

const inFlight = (snapshots: readonly StreamSnapshot[]) =>
  snapshots.filter((s) => isInFlight(s.state)).length;

/** Whether a stream waits for the scheduler: to plan it, or to start its next step. */
const waitsForAStart = (state: StreamState) => state.status === "ready" || state.status === "queued";

/** The runtime that the next work of a waiting stream goes to. */
function runtimeOf(state: StreamState, limits: Policy): string {
  if (state.status === "queued") return plannerOf(limits).runtime;
  return routeOf(limits, state.status === "ready" && state.rescued).runtime;
}

describe("the scheduler", () => {
  it("never starts more streams than the policy leaves room for", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const started = selectStartable(snapshots, limits, at).length;
        const room = Math.max(0, limits.maxConcurrentStreams - inFlight(snapshots));
        expect(started).toBeLessThanOrEqual(room);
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

  it("leaves a ready stream waiting only when there is no room or its runtime is on hold", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const started = selectStartable(snapshots, limits, at);
        const room = Math.max(0, limits.maxConcurrentStreams - inFlight(snapshots));
        const holds = holdsOf(snapshots);
        for (const { id, state } of snapshots) {
          if (!waitsForAStart(state) || started.includes(id)) continue;
          const heldUntil = holds.get(runtimeOf(state, limits));
          const onHold = heldUntil !== undefined && heldUntil > at;
          expect(onHold || started.length === room).toBe(true);
        }
      }),
    );
  });

  it("starts no stream on a runtime that refused work, until the instant it gave", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const holds = holdsOf(snapshots);
        const byId = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot.state]));
        for (const id of selectStartable(snapshots, limits, at)) {
          const heldUntil = holds.get(runtimeOf(byId.get(id) ?? ABSENT, limits));
          expect(heldUntil === undefined || heldUntil <= at).toBe(true);
        }
      }),
    );
  });

  it("knows when the next runtime on hold takes work again, and that nothing waits after that", async () => {
    await fc.assert(
      fc.property(streams, now, (snapshots, at) => {
        const release = nextRelease(snapshots, at);
        const pending = [...holdsOf(snapshots).values()].filter((until) => until > at);
        if (release === undefined) {
          expect(pending).toEqual([]);
        } else {
          expect(release).toBe(Math.min(...pending));
        }
      }),
    );
  });

  it("never starts a stream that is held back, and gives its place to the next one", async () => {
    await fc.assert(
      fc.property(streams, policy, now, fc.array(fc.nat({ max: 11 })), (snapshots, limits, at, picks) => {
        const heldBack = new Set(picks.flatMap((pick) => snapshots[pick]?.id ?? []));
        const started = selectStartable(snapshots, limits, at, heldBack);
        expect(started.filter((id) => heldBack.has(id))).toEqual([]);
        // Everything that could start if there were room for all, in order. A stream that is held
        // back still holds its runtime when that runtime refused it, so it stays in this picture.
        const roomForAll = PolicySchema.parse({ ...limits, maxConcurrentStreams: 16 });
        const couldStart = selectStartable(snapshots, roomForAll, at);
        const room = Math.max(0, limits.maxConcurrentStreams - inFlight(snapshots));
        expect(started).toEqual(couldStart.filter((id) => !heldBack.has(id)).slice(0, room));
      }),
    );
  });

  it("starts no run on a runtime that refused a review, until the instant it gave", () => {
    const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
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

    expect(holdsOf(snapshots).get("scripted")).toBe(instantAt(40));
    expect(selectStartable(snapshots, room, instantAt(10))).toEqual([]);
    expect(selectStartable(snapshots, room, instantAt(40))).toEqual([StreamIdSchema.parse("waiting")]);
  });

  it("waits for the latest instant when the same runtime refused two streams", () => {
    const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
    const refusedUntil = (id: string, seconds: number): StreamSnapshot => {
      const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, TEST_POLICY);
      const running = apply(planned.after, { type: "StartWork" }, TEST_POLICY).after;
      const outcome = { kind: "postponed", until: instantAt(seconds), why: "out of quota" } as const;
      const report = { type: "ReportRun", ask: askOf(running), outcome, usage: NO_USAGE } as const;
      return { id: StreamIdSchema.parse(id), state: apply(running, report, TEST_POLICY).after };
    };
    const snapshots = [refusedUntil("first", 50), refusedUntil("second", 20)];

    expect(holdsOf(snapshots).get("scripted")).toBe(instantAt(50));
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(30))).toEqual([]);
    expect(nextRelease(snapshots, instantAt(30))).toBe(instantAt(50));
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(50))).toHaveLength(2);
  });
});
