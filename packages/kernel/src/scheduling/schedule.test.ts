import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { StreamIdSchema } from "../shared/ids.ts";
import { plan, policy } from "../testing/arbitraries.ts";
import { lastState, walk } from "../testing/walk.ts";
import { isInFlight } from "../work/state.ts";
import { type StreamSnapshot, selectStartable } from "./schedule.ts";

/** Streams in states that a real stream can reach, in the order they were created. */
const streams: fc.Arbitrary<StreamSnapshot[]> = fc
  .array(fc.tuple(plan, policy, fc.array(fc.nat(), { maxLength: 20 })), { maxLength: 12 })
  .map((walks) =>
    walks.map(([steps, limits, picks], index) => ({
      id: StreamIdSchema.parse(`stream-${index}`),
      state: lastState(walk(steps, limits, picks, false)),
    })),
  );

const inFlight = (snapshots: readonly StreamSnapshot[]) =>
  snapshots.filter((s) => isInFlight(s.state)).length;

describe("the scheduler", () => {
  it("never starts more streams than the policy leaves room for", () => {
    fc.assert(
      fc.property(streams, policy, (snapshots, limits) => {
        const started = selectStartable(snapshots, limits).length;
        const room = Math.max(0, limits.maxConcurrentStreams - inFlight(snapshots));
        expect(started).toBeLessThanOrEqual(room);
      }),
    );
  });

  it("starts only streams that are ready, the oldest first and each one once", () => {
    fc.assert(
      fc.property(streams, policy, (snapshots, limits) => {
        const ready = snapshots.filter((s) => s.state.status === "ready").map((s) => s.id);
        const started = selectStartable(snapshots, limits);
        expect(started).toEqual(ready.slice(0, started.length));
      }),
    );
  });

  it("starts a stream whenever one is ready and there is room", () => {
    fc.assert(
      fc.property(streams, policy, (snapshots, limits) => {
        const hasReady = snapshots.some((s) => s.state.status === "ready");
        const hasRoom = inFlight(snapshots) < limits.maxConcurrentStreams;
        if (hasReady && hasRoom) expect(selectStartable(snapshots, limits).length).toBeGreaterThan(0);
      }),
    );
  });
});
