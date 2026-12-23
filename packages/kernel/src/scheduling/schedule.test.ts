import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Policy, PolicySchema, plannerOf, routeOf } from "../policy/policy.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import type { Instant } from "../shared/instant.ts";
import { plan, policy, TEST_POLICY } from "../testing/arbitraries.ts";
import { apply, askOf, instantAt, lastState, walk } from "../testing/walk.ts";
import { PlanSchema } from "../work/plan.ts";
import { NO_USAGE } from "../work/run.ts";
import { ABSENT, isAtWork, isInFlight, type StreamState } from "../work/state.ts";
import { heldBack, holdsOf, nextRelease, type StreamSnapshot, selectStartable } from "./schedule.ts";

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

/** The runtime that an agent works on for a stream, or is about to ask again for it. */
function atWorkOn(state: StreamState): string | undefined {
  if (state.status === "reviewing") return state.reviewer.runtime;
  return isAtWork(state) ? state.route.runtime : undefined;
}

const holdIn = (state: StreamState) => ("hold" in state ? state.hold : undefined);

/** The runtime that the next work of a waiting stream goes to. */
function runtimeOf(state: StreamState, limits: Policy): string {
  if (state.status === "queued") return plannerOf(limits).runtime;
  return routeOf(limits, state.status === "ready" ? state : { rescued: false, contender: undefined }).runtime;
}

/** The streams that ask a runtime now: the ones that start on it, and the ones at work on it that are not held back. */
function askingNow(snapshots: readonly StreamSnapshot[], limits: Policy, at: Instant, runtime: string) {
  const started = new Set(selectStartable(snapshots, limits, at));
  const waiting = heldBack(snapshots, limits, at);
  return snapshots.filter(({ id, state }) => {
    if (started.has(id)) return runtimeOf(state, limits) === runtime;
    return atWorkOn(state) === runtime && !waiting.has(id);
  });
}

/** The streams in flight that wait for a runtime whose hold, the latest of all on that runtime, is not over. */
function waitingOnAHold(snapshots: readonly StreamSnapshot[], limits: Policy, at: Instant) {
  const holds = holdsOf(snapshots, limits);
  return snapshots.filter(({ state }) => {
    const hold = holdIn(state);
    return hold !== undefined && isInFlight(state) && (holds.get(hold.runtime) ?? hold.until) > at;
  });
}

const ONE_STEP = PlanSchema.parse([{ title: "Add the file", instructions: "Write it." }]);
const SUCCEEDED = { kind: "succeeded", summary: "done" } as const;

/** A stream whose first run its runtime refused, until the instant given in seconds. */
function refused(id: string, seconds: number, limits: Policy): StreamSnapshot {
  const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: ONE_STEP }, limits);
  const running = apply(planned.after, { type: "StartWork" }, limits).after;
  const outcome = { kind: "postponed", until: instantAt(seconds), why: "out of quota" } as const;
  const report = { type: "ReportRun", ask: askOf(running), outcome, usage: NO_USAGE } as const;
  return { id: StreamIdSchema.parse(id), state: apply(running, report, limits).after };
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

  it("leaves a ready stream waiting only when there is no room or its runtime was held", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const started = selectStartable(snapshots, limits, at);
        const room = Math.max(0, limits.maxConcurrentStreams - inFlight(snapshots));
        const holds = holdsOf(snapshots, limits);
        for (const { id, state } of snapshots) {
          if (!waitsForAStart(state) || started.includes(id)) continue;
          expect(holds.has(runtimeOf(state, limits)) || started.length === room).toBe(true);
        }
      }),
    );
  });

  it("lets one stream at a time ask again a runtime whose hold is over, while others still wait for it", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        for (const [runtime, end] of holdsOf(snapshots, limits)) {
          if (end > at) continue;
          const asking = askingNow(snapshots, limits, at, runtime);
          const busy = snapshots.some(({ state }) => atWorkOn(state) === runtime && !holdIn(state));
          expect(asking.length <= 1 || busy).toBe(true);
          if (busy) expect(asking.every(({ state }) => !holdIn(state) && !waitsForAStart(state))).toBe(true);
        }
      }),
    );
  });

  it("holds back what a stream asks of a runtime whose hold is not over", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const waiting = heldBack(snapshots, limits, at);
        for (const { id } of waitingOnAHold(snapshots, limits, at)) expect(waiting.has(id)).toBe(true);
        const held = snapshots.filter(
          ({ state }) => holdIn(state) !== undefined || state.status === "stopping",
        );
        expect(held.map(({ id }) => id)).toEqual(expect.arrayContaining([...waiting]));
      }),
    );
  });

  it("starts no stream on a runtime that refused work, until the instant it gave", async () => {
    await fc.assert(
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const holds = holdsOf(snapshots, limits);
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
      fc.property(streams, policy, now, (snapshots, limits, at) => {
        const release = nextRelease(snapshots, limits, at);
        const pending = [...holdsOf(snapshots, limits).values()].filter((until) => until > at);
        if (release === undefined) {
          expect(pending).toEqual([]);
        } else {
          expect(release).toBe(Math.min(...pending));
        }
      }),
    );
  });

  it("starts no run on a runtime that refused a review, until the review asked it again", () => {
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

    expect(holdsOf(snapshots, room).get("scripted")).toBe(instantAt(40));
    expect(selectStartable(snapshots, room, instantAt(10))).toEqual([]);
    expect([...heldBack(snapshots, room, instantAt(39))]).toEqual([StreamIdSchema.parse("reviewed")]);
    expect(selectStartable(snapshots, room, instantAt(40))).toEqual([]);
    expect([...heldBack(snapshots, room, instantAt(40))]).toEqual([]);

    // A stream that already asks that runtime is the one whose answer the review waits for.
    const running = apply(planned.after, { type: "StartWork" }, room).after;
    const busy = [...snapshots.slice(0, 1), { id: StreamIdSchema.parse("running"), state: running }];
    expect([...heldBack(busy, room, instantAt(40))]).toEqual([StreamIdSchema.parse("reviewed")]);
  });

  it("keeps the last word of a stream that was told to stop while it waited until the hold it had ends", () => {
    const room = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });
    const reviewing = lastState(walk(ONE_STEP, room, [0, 0, 0, 0, 0], false));
    const refusal = { kind: "postponed", until: instantAt(7 * 24 * 60 * 60), why: "out of quota" } as const;
    const report = {
      type: "ReportReview",
      ask: askOf(reviewing),
      outcome: refusal,
      usage: NO_USAGE,
    } as const;
    const held = apply(reviewing, report, room).after;
    const stopping = apply(held, { type: "CancelStream" }, room).after;
    expect(stopping.status).toBe("stopping");
    const id = StreamIdSchema.parse("stopped");
    const snapshots = [{ id, state: stopping, heldSince: instantAt(0) }];

    expect([...heldBack(snapshots, room, instantAt(60 * 60 - 1))]).toEqual([id]);
    expect([...heldBack(snapshots, room, instantAt(60 * 60))]).toEqual([]);
    expect(holdsOf(snapshots, room).size).toBe(0);
    expect([...heldBack([{ id, state: stopping }], room, instantAt(60 * 60))]).toEqual([id]);
  });

  it("waits for the latest instant when the same runtime refused two streams", () => {
    const snapshots = [refused("first", 50, TEST_POLICY), refused("second", 20, TEST_POLICY)];

    expect(holdsOf(snapshots, TEST_POLICY).get("scripted")).toBe(instantAt(50));
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(30))).toEqual([]);
    expect(nextRelease(snapshots, TEST_POLICY, instantAt(30))).toBe(instantAt(50));
    // Neither is in flight, so neither has an effect to hold back.
    expect([...heldBack(snapshots, TEST_POLICY, instantAt(30))]).toEqual([]);
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(50))).toEqual([StreamIdSchema.parse("first")]);
    expect(nextRelease(snapshots, TEST_POLICY, instantAt(50))).toBeUndefined();
  });

  it("asks a runtime again with the oldest stream that waits to start on it, refused before or not", () => {
    const planned = apply(ABSENT, { type: "PlanStream", intent: "a request", plan: ONE_STEP }, TEST_POLICY);
    const older = { id: StreamIdSchema.parse("older"), state: planned.after };
    const snapshots = [older, refused("refused", 50, TEST_POLICY)];

    expect(selectStartable(snapshots, TEST_POLICY, instantAt(49))).toEqual([]);
    expect(selectStartable(snapshots, TEST_POLICY, instantAt(50))).toEqual([older.id]);
  });

  it("asks a runtime again with one stream, and starts the others once that one was not refused", () => {
    const two = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 2 });
    const [first, second] = [refused("first", 50, two), refused("second", 50, two)];
    const asking = { ...first, state: apply(first.state, { type: "StartWork" }, two).after };

    expect(selectStartable([first, second], two, instantAt(50))).toEqual([first.id]);
    expect(selectStartable([asking, second], two, instantAt(50))).toEqual([]);
    const report = {
      type: "ReportRun",
      ask: askOf(asking.state),
      outcome: SUCCEEDED,
      usage: NO_USAGE,
    } as const;
    const answered = { ...asking, state: apply(asking.state, report, two).after };
    expect(selectStartable([answered, second], two, instantAt(50))).toEqual([second.id]);
  });

  it("ends a hold at the longest hold of the policy after it began, whatever instant was recorded", () => {
    const week = refused("held", 7 * 24 * 60 * 60, TEST_POLICY);
    const since = { ...week, heldSince: instantAt(0) };
    const shorter = PolicySchema.parse({ ...TEST_POLICY, quota: { longestHoldMinutes: 45 } });

    expect(holdsOf([week], TEST_POLICY).get("scripted")).toBe(instantAt(7 * 24 * 60 * 60));
    expect(holdsOf([since], TEST_POLICY).get("scripted")).toBe(instantAt(60 * 60));
    expect(nextRelease([since], shorter, instantAt(0))).toBe(instantAt(45 * 60));
    expect(selectStartable([since], shorter, instantAt(45 * 60 - 1))).toEqual([]);
    expect(selectStartable([since], shorter, instantAt(45 * 60))).toEqual([since.id]);
    const sooner = { ...refused("soon", 30, TEST_POLICY), heldSince: instantAt(0) };
    expect(holdsOf([sooner], TEST_POLICY).get("scripted")).toBe(instantAt(30));
  });
});
