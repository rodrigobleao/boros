import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { routeOf } from "../policy/policy.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { apply, instantAt, lastState, walk } from "../testing/walk.ts";
import { PlanSchema } from "../work/plan.ts";
import { NO_USAGE } from "../work/run.ts";
import { ABSENT, isInFlight } from "../work/state.ts";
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

  it("starts only streams that are ready, the oldest first and each one once", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const ready = snapshots.filter((s) => s.state.status === "ready").map((s) => s.id);
        const started = selectStartable(snapshots, limits, at);
        expect(started).toEqual(ready.slice(0, started.length));
      }),
    );
  });

  it("starts a stream whenever one is ready, there is room and its runtime takes work", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const hasReady = snapshots.some((s) => s.state.status === "ready");
        const hasRoom = inFlight(snapshots) < limits.maxConcurrentStreams;
        const heldUntil = holdsOf(snapshots).get(routeOf(limits).runtime);
        const takesWork = heldUntil === undefined || heldUntil <= at;
        if (hasReady && hasRoom && takesWork) {
          expect(selectStartable(snapshots, limits, at).length).toBeGreaterThan(0);
        }
      }),
    );
  });

  it("starts nothing on a runtime that refused work, until the instant it gave", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const heldUntil = holdsOf(snapshots).get(routeOf(limits).runtime);
        if (heldUntil !== undefined && heldUntil > at) {
          expect(selectStartable(snapshots, limits, at)).toEqual([]);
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

  it("waits for the latest instant when the same runtime refused two streams", () => {
    const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
    const refusedUntil = (id: string, seconds: number): StreamSnapshot => {
      const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, TEST_POLICY);
      const running = apply(planned.after, { type: "StartStep" }, TEST_POLICY).after;
      const outcome = { kind: "postponed", until: instantAt(seconds), why: "out of quota" } as const;
      const report = { type: "ReportRun", step: 0, attempt: 1, outcome, usage: NO_USAGE } as const;
      return { id: StreamIdSchema.parse(id), state: apply(running, report, TEST_POLICY).after };
    };
    const snapshots = [refusedUntil("first", 50), refusedUntil("second", 20)];

    expect(holdsOf(snapshots).get("scripted")).toBe(instantAt(50));
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(30))).toEqual([]);
    expect(nextRelease(snapshots, instantAt(30))).toBe(instantAt(50));
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(50))).toHaveLength(2);
  });
});
