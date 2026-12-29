import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type ParkReason, ParkReasonSchema, PlanSchema } from "../../plan/plan.ts";
import { type StreamId, StreamIdSchema } from "../../shared/ids.ts";
import { ABSENT, isInFlight, type StreamState } from "../../state/state.ts";
import { hold, plan, policy, TEST_POLICY } from "../../testing/arbitraries.ts";
import { apply, instantAt, lastState, walk } from "../../testing/walk.ts";
import { isOpen } from "../open.ts";
import { revisitAt } from "../revisit.ts";
import { holdsInForce, nextRelease, placesHeld, type StreamSnapshot, selectStartable } from "../schedule.ts";

/**
 * Streams in states that a real stream can reach, in the order they were created. The walks take
 * commands out of place too, so some of them end cancelled, stopped by a failure or in the trunk.
 */
const streams: fc.Arbitrary<StreamSnapshot[]> = fc
  .array(fc.tuple(plan, policy, fc.array(fc.nat(), { maxLength: 30 })), { maxLength: 12 })
  .map((walks) =>
    walks.map(([steps, limits, picks], index) => ({
      id: StreamIdSchema.parse(`stream-${index}`),
      state: lastState(walk(steps, limits, picks, true)),
    })),
  );

const now = fc.nat({ max: 40 }).map(instantAt);
const reasons = fc.constantFrom(...ParkReasonSchema.options);

const onePlan = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
const ready = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: onePlan }, TEST_POLICY).after;
const running = apply(ready, { type: "StartWork" }, TEST_POLICY).after;

/** A stream that ran and stopped for the reason given. */
function stoppedFor(reason: ParkReason): StreamState {
  if (running.status !== "running") throw new Error("The stream of the test did not start.");
  return { status: "parked", reason, detail: "as the test says", at: running };
}

const queued = apply(ABSENT, { type: "OpenStream", intent: "a request" }, TEST_POLICY).after;
const WAITING_FOR_A_START = [queued, ready].map((state) => ({ status: state.status, state }));

function parkedAsAfterEnded(state: StreamState): StreamState {
  const cameAfter = StreamIdSchema.parse("came-after");
  return apply(state, { type: "AfterEnded", cameAfter, how: "parked" }, TEST_POLICY).after;
}

const open = (snapshots: readonly StreamSnapshot[]) => snapshots.filter(({ state }) => isOpen(state));

describe("the streams that are open", () => {
  it("are all that the scheduler needs: it starts the same streams, and waits for the same instant", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        expect(selectStartable(open(snapshots), limits, at)).toEqual(selectStartable(snapshots, limits, at));
        expect(nextRelease(open(snapshots), at)).toBe(nextRelease(snapshots, at));
      }),
    );
  });

  it("include every stream that holds a place of the policy", async () => {
    await fc.assert(
      fc.property(streams, (snapshots) => {
        for (const { state } of snapshots) if (isInFlight(state)) expect(isOpen(state)).toBe(true);
      }),
    );
  });

  it("include every stopped stream that boros takes up again by itself", async () => {
    await fc.assert(
      fc.property(reasons, policy, fc.nat({ max: 9 }), (reason, limits, revisits) => {
        const due = revisitAt({ reason, at: instantAt(5), revisits }, limits);
        if (due !== undefined) expect(isOpen(stoppedFor(reason))).toBe(true);
      }),
    );
  });

  it("include a stream that waits for its start, and one that an agent works for", () => {
    expect(ready.status).toBe("ready");
    expect(isOpen(ready)).toBe(true);
    expect(isOpen(running)).toBe(true);
  });

  it.each([
    "effect_failed",
    "planning_failed",
    "review_failed",
    "runs_without_turn",
    "could_not_run",
    "vendor_refused_request",
  ] as const)(
    "include a stream that stopped for %s, whatever turns the policy has left: the owner may raise them",
    (reason) => {
      expect(isOpen(stoppedFor(reason))).toBe(true);
    },
  );

  it("include no stream that stopped for a reason that waiting does not change", () => {
    // With a turn left, only the reason decides whether boros takes the stream up again.
    const left = ParkReasonSchema.options.filter(
      (reason) => revisitAt({ reason, at: instantAt(5), revisits: 0 }, TEST_POLICY) === undefined,
    );
    expect(left).toContain("cancelled");
    expect(left).toContain("needs_authorization");
    expect(left).toContain("after_ended");
    expect(left).toContain("blocked_outside");
    expect(left).toContain("ended_by_analyst");
    expect(left).toHaveLength(ParkReasonSchema.options.length - 6);
    const leftToItsOwner = left.filter((reason) => reason !== "after_ended");
    expect(leftToItsOwner).toHaveLength(left.length - 1);
    for (const reason of leftToItsOwner) expect(isOpen(stoppedFor(reason))).toBe(false);
  });

  it.each(WAITING_FOR_A_START)(
    "include one parked as after_ended while $status, and no longer once its owner cancels it",
    ({ state }) => {
      const parked = parkedAsAfterEnded(state);
      expect(parked).toMatchObject({ status: "parked", reason: "after_ended" });
      expect(isOpen(parked)).toBe(true);
      expect(isOpen(apply(parked, { type: "CancelStream" }, TEST_POLICY).after)).toBe(false);
    },
  );

  it("are scheduled, with one more parked as after_ended before them, as they are without it", async () => {
    await fc.assert(
      fc.property(streams, policy, now, hold, (snapshots, limits, instant, held) => {
        if (ready.status !== "ready") throw new Error("The stream of the test does not wait for its step.");
        const state = parkedAsAfterEnded({ ...ready, hold: held, otherHolds: [held] });
        const withIt = [{ id: StreamIdSchema.parse("parked-first"), state }, ...snapshots];
        expect(isOpen(state)).toBe(true);
        expect(selectStartable(withIt, limits, instant)).toEqual(selectStartable(snapshots, limits, instant));
        expect(nextRelease(withIt, instant)).toBe(nextRelease(snapshots, instant));
        expect(holdsInForce(withIt, instant)).toEqual(holdsInForce(snapshots, instant));
        const nobody = new Set<StreamId>();
        expect(placesHeld(withIt, limits, instant, nobody)).toEqual(
          placesHeld(snapshots, limits, instant, nobody),
        );
      }),
    );
  });

  it("include no stream that is in the trunk, that has no event, or whose log does not hold together", () => {
    const merged = lastState(walk(onePlan, TEST_POLICY, [0, 0, 0, 0, 0, 0, 0, 0], false));
    expect(merged.status).toBe("merged");
    expect(isOpen(merged)).toBe(false);
    expect(isOpen(ABSENT)).toBe(false);
    expect(isOpen({ status: "inconsistent", event: "StreamMerged", previous: "ready" })).toBe(false);
  });
});
